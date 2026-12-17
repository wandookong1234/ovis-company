/** Run after building. Uses a fake herdr socket and isolated Chromium contexts. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { chromium } from "playwright-core";
import { CompanyAuth } from "../server/company-auth.ts";
import { createServer } from "../server/index.ts";

const state = mkdtempSync(join(tmpdir(), "ovis-local-only-"));
const socket = join(state, "herdr.sock");
const fixtureInputs: unknown[] = [];
const panes: object[] = [];
const workspaces: object[] = [];
const tabs: object[] = [];
const replies: Record<string, object> = {
  ping: { type: "pong", version: "0.9.4-offline", protocol: 1, capabilities: { direct_terminal_attach: false } },
  "session.snapshot": { snapshot: { workspaces, panes, tabs, agents: [], layouts: [], protocol: 1, version: "0.9.4-offline" } },
  "pane.get": { pane: { pane_id: "fixture-pane", cwd: state } },
  "pane.send_text": {},
  "server.agent_manifests": { manifests: [] },
};
const fixture = Bun.listen({
  unix: socket,
  socket: {
    data(peer, chunk) {
      const request = JSON.parse(chunk.toString()) as { id: string; method: string; params: unknown };
      if (request.method === "pane.send_text") fixtureInputs.push(request.params);
      const subscription = request.method.startsWith("events.");
      const result = subscription ? { type: "subscription_started" } : replies[request.method];
      const line = JSON.stringify({ id: request.id, ...(result ? { result } : { error: { code: "unsupported" } }) }) + "\n";
      if (subscription) peer.write(line);
      else peer.end(line);
    },
  },
});
process.env["HERDR_SOCKET"] = socket;
delete process.env["HERDR_WEB_TOKEN"];
delete process.env["HERDR_WEB_LOCAL_ONLY"];

let observedForeignCookie = false;
const other = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  fetch(request) { observedForeignCookie ||= request.headers.has("cookie"); return new Response("other local port"); },
});
const servers: ReturnType<typeof createServer>[] = [];
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const options = { hostname: "127.0.0.1", port: 0, stateDir: state, sidecar: false };
const start = (extra: Parameters<typeof createServer>[0] = {}) => {
  const instance = createServer({ ...options, ...extra });
  servers.push(instance);
  return `http://${instance.hostname === "::1" ? "[::1]" : instance.hostname}:${instance.port}`;
};
const launch = randomBytes(32).toString("hex");
let passed = 0;
async function check(description: string, run: () => void | Promise<void>): Promise<void> {
  await run();
  passed++;
  console.log(`PASS ${description}`);
}
function deadline<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Fixture timed out")), 5000); })])
    .finally(() => clearTimeout(timer));
}
async function login(at: string, secret: string): Promise<Response> {
  return fetch(at + "/api/auth", { method: "POST", headers: { origin: at }, body: JSON.stringify({ token: secret }) });
}
const authorized = (origin: string, session: string) => ({ origin, authorization: `Bearer ${session}` });
function connect(at: string, session?: string): { opened: Promise<boolean>; closed: Promise<number>; ws: WebSocket } {
  const ws = new WebSocket(at.replace("http:", "ws:") + "/ws", {
    headers: { origin: at },
    protocols: session ? ["ovis-company", session] : [],
  });
  const opened = new Promise<boolean>((resolve) => { ws.onopen = () => resolve(true); ws.onerror = () => resolve(false); });
  const closed = new Promise<number>((resolve) => { ws.onclose = (event) => resolve(event.code); });
  return { opened: deadline(opened), closed, ws };
}
const file = (path: string) => "/api/fs/file?path=" + encodeURIComponent(path);
const legacyCookie = "herdr_web_company=fixture; herdr_web_device=fixture";

try {
  await check("default fixed company mode, invalid overrides, bind, port and IPv6", async () => {
    for (const value of ["", "0", "true", " 1", "1 "]) {
      process.env["HERDR_WEB_LOCAL_ONLY"] = value;
      assert.throws(() => createServer(options), /must be unset or 1/);
    }
    delete process.env["HERDR_WEB_LOCAL_ONLY"];
    for (const hostname of ["0.0.0.0", "::", "localhost", "127.0.0.2"]) {
      assert.throws(() => createServer({ ...options, hostname }), /requires HOST/);
    }
    assert.throws(() => createServer({ ...options, port: other.port }), { code: "EADDRINUSE" });
    assert.equal((await (await fetch(start({ hostname: "::1" }) + "/api/health")).json()).local_only, true);
  });
  await check("plugin entry refuses before reading configuration", async () => {
    const directory = join(state, "plugin");
    mkdirSync(directory);
    writeFileSync(join(directory, ".env"), "HERDR_WEB_LOCAL_ONLY=0\nHOST=example.invalid\n");
    for (const action of ["start", "status", "install"]) {
      const child = Bun.spawn([process.execPath, "--no-env-file", "scripts/plugin.ts", action], {
        env: { PATH: process.env["PATH"], HOME: state, HERDR_PLUGIN_CONFIG_DIR: directory }, stdout: "ignore", stderr: "pipe",
      });
      const [status, diagnostic] = await Promise.all([child.exited, new Response(child.stderr).text()]);
      assert.equal(status, 1);
      assert.match(diagnostic, /requires standalone startup/);
    }
  });
  const credential = join(state, "company-token");
  process.env["HERDR_WEB_TOKEN"] = randomBytes(32).toString("hex");
  const origin = start({ companyLaunchToken: launch });
  const token = readFileSync(credential, "utf8");
  const testFile = join(state, "sample.pdf");
  writeFileSync(testFile, "%PDF-1.7\n");
  await check("generated owner-only token and unauthenticated data denial", async () => {
    assert.match(token, /^[a-f0-9]{64}$/);
    assert.equal(statSync(credential).mode & 0o777, 0o600);
    assert.equal((await login(origin, process.env["HERDR_WEB_TOKEN"]!)).status, 401);
    const health = await (await fetch(origin + "/api/health")).json();
    assert.equal(health.auth.required, true);
    assert.equal(health.herdr, undefined);
    for (const path of ["/api/session", "/api/machines/events", file(testFile), "/api/pane/conversation/image"]) {
      assert.equal((await fetch(origin + path, { headers: { cookie: legacyCookie } })).status, 401);
    }
    assert.equal(await connect(origin).opened, false);
    assert.deepEqual(fixtureInputs, []);
  });
  const loginA = await login(origin, token);
  const first = (await loginA.json()).session as string;
  const second = (await (await login(origin, token)).json()).session as string;
  const headers = authorized(origin, first);
  await check("login isolation, strict Host, proxy and source rules", async () => {
    assert.match(first, /^[a-f0-9]{64}$/);
    assert.notEqual(first, token);
    assert.notEqual(first, second);
    assert.equal(loginA.headers.get("set-cookie"), null);
    for (const host of ["example.invalid", "127.0.0.1", "[::1]:1"]) {
      assert.equal((await fetch(origin + "/api/health", { headers: { host } })).status, 403);
    }
    for (const extra of [{ via: "fixture" }, { "x-forwarded-for": "fixture" }, { "sec-fetch-site": "same-site" }, { origin: other.url.origin }]) {
      assert.equal((await fetch(origin + "/api/session", { headers: { ...headers, ...extra } })).status, 403);
    }
    assert.equal((await fetch(origin + "/api/session", { headers })).status, 200);
    assert.equal((await fetch(origin + "/api/session", { headers: authorized(origin, token) })).status, 401);
    for (const path of ["/api/usage", "/api/voice", "/api/updates", "/api/machines/setup", "/api/worktree/list", "/api/workspace/diff/files", "/api/plugins/actions"]) {
      assert.equal((await fetch(origin + path, { headers })).status, 404, path);
    }
  });
  await check("authentication backoff stays on the failing connection", async () => {
    const auth = new CompanyAuth(token);
    const post = (value: string) => new Request(origin + "/api/auth", { method: "POST", body: JSON.stringify({ token: value }) });
    try {
      for (let i = 0; i < 5; i++) assert.equal((await auth.auth(post("wrong"), 1000, undefined)).status, 401);
      assert.equal((await auth.auth(post(token), 1000, undefined)).status, 429);
      assert.equal((await auth.auth(post(token), 1001, undefined)).status, 200);
    } finally { auth.stop(); }
  });
  await check("authenticated input, attachments, signed PDF ticket and scope", async () => {
    const input = await fetch(origin + "/api/pane/input", {
      method: "POST", headers, body: JSON.stringify({ pane_id: "fixture-pane", text: "fixture input" }),
    });
    assert.equal(input.status, 200);
    assert.deepEqual(fixtureInputs, [{ pane_id: "fixture-pane", text: "fixture input" }]);
    const attachment = await fetch(origin + "/api/pane/image", {
      method: "POST", headers, body: JSON.stringify({ pane_id: "fixture-pane", content_type: "text/plain", name: "fixture.txt", data_base64: "Zml4dHVyZQ==" }),
    });
    assert.equal(attachment.status, 200);
    assert.equal(readFileSync((await attachment.json()).path, "utf8"), "fixture");
    const issue = (path: string) => fetch(origin + "/api/auth/ticket", { method: "POST", headers, body: JSON.stringify({ path }) });
    assert.equal((await issue("/api/session")).status, 400);
    const { url } = await (await issue(file(testFile))).json();
    assert.equal(url.includes("sample.pdf"), false);
    const ticketResponse = await fetch(origin + url, { headers: { "sec-fetch-site": "same-origin" } });
    assert.equal(ticketResponse.status, 200);
    assert.match(ticketResponse.headers.get("content-disposition") ?? "", /^attachment/);
    assert.equal(ticketResponse.headers.get("referrer-policy"), "no-referrer");
    assert.equal((await fetch(origin + url)).status, 401);
  });
  async function revokeCheck(at: string, id: string, expire: boolean) {
    const socketClient = connect(at, id);
    assert.equal(await socketClient.opened, true);
    const h = authorized(at, id);
    const stream = await deadline(fetch(at + "/api/machines/events", { headers: h }));
    assert.equal(stream.status, 200);
    const reader = stream.body!.getReader();
    assert.equal((await deadline(reader.read())).done, false);
    if (!expire) assert.equal((await fetch(at + "/api/auth", { headers: h, method: "DELETE" })).status, 204);
    assert.equal(await deadline(socketClient.closed), 1008);
    await deadline((async () => { while (!(await reader.read()).done) { /* drain already queued frames */ } })());
    assert.equal((await fetch(at + "/api/session", { headers: h })).status, 401);
  }
  await check("logout revokes one login and closes WebSocket and SSE", async () => {
    await revokeCheck(origin, first, false);
    assert.equal((await fetch(origin + "/api/session", { headers: authorized(origin, second) })).status, 200);
  });
  await check("expiry revokes HTTP, WebSocket and SSE", async () => {
    const at = start({ companySessionMs: 600 });
    await revokeCheck(at, (await (await login(at, token)).json()).session, true);
  });
  await check("static shell policy and disabled service-worker endpoint", async () => {
    for (const path of ["/", "/INDEX.HTML", "/index.html."]) {
      const response = await fetch(origin + path);
      const html = await response.text();
      assert.equal(response.status, 200);
      assert.match(html, /<html spellcheck="false" translate="no"/);
      assert.match(html, /name="google" content="notranslate"/);
      assert.equal(response.headers.get("cross-origin-resource-policy"), "same-origin");
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      assert.equal(response.headers.get("cache-control"), "no-store");
    }
    for (const path of ["/sw.js", "/SW.JS"]) assert.equal((await fetch(origin + path)).status, 404);
  });
  const executablePath = process.env["CHROMIUM_PATH"] ?? Bun.which("google-chrome") ?? Bun.which("chromium") ?? undefined;
  browser = await chromium.launch({ executablePath, args: ["--disable-background-networking", "--disable-sync", "--disable-extensions", "--no-proxy-server"] });
  const context = await browser.newContext();
  context.setDefaultTimeout(8000);
  await context.route("**/*", (route) => /^http:\/\/127\.0\.0\.1:\d+\//.test(route.request().url()) ? route.continue() : route.abort());
  await check("locked Chromium tab does not request the machine roster before sign-in", async () => {
    const page = await context.newPage();
    try {
      const rosterRequests: string[] = [];
      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/machines") rosterRequests.push(request.url());
      });
      await page.goto(origin);
      await page.getByTestId("token-gate").waitFor();
      assert.deepEqual(rosterRequests, []);
    } finally {
      await page.close();
    }
  });
  await check("one-time fragment in Chromium, same-origin session, zero cookies at another port", async () => {
    const page = await context.newPage();
    await page.goto(origin + "/?file=fixture-private-path#auth=" + launch);
    await page.waitForFunction(() => sessionStorage.getItem("ovis-company-session") !== null);
    assert.equal(page.url(), origin + "/");
    assert.deepEqual(await context.cookies(), []);
    assert.equal(await page.locator("html").getAttribute("translate"), "no");
    const excluded = ["/api/updates", "/api/telemetry", "/api/usage", "/api/plugins/actions"];
    const sessionRequests: string[] = [];
    page.on("request", (request) => { sessionRequests.push(new URL(request.url()).pathname); });
    assert.equal(await page.evaluate(async () => {
      const token = sessionStorage.getItem("ovis-company-session");
      return (await fetch("/api/session", { headers: { authorization: `Bearer ${token}` } })).status;
    }), 200);
    const ticket = await page.evaluate(async (path) => {
      const token = sessionStorage.getItem("ovis-company-session");
      const response = await fetch("/api/auth/ticket", {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ path }),
      });
      return (await response.json()).url as string;
    }, file(testFile));
    const downloaded = page.waitForEvent("download");
    await page.evaluate((href) => {
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = "";
      anchor.click();
    }, ticket);
    assert.equal((await downloaded).suggestedFilename(), "sample.pdf");
    await page.reload();
    await page.getByTestId("token-gate").waitFor({ state: "hidden" });
    assert.equal(excluded.some((path) => sessionRequests.includes(path)), false);
    assert.equal((await login(origin, launch)).status, 401);
    const secondPage = await context.newPage();
    await secondPage.goto(other.url.href);
    assert.equal(await secondPage.evaluate(() => sessionStorage.getItem("ovis-company-session")), null);
    assert.equal(observedForeignCookie, false);
    await secondPage.goto(origin + "/?file=fixture-private-path#auth=bad");
    await secondPage.getByTestId("token-gate").waitFor();
    assert.equal(secondPage.url(), origin + "/");
  });
  await check("Chromium tab keeps the TW Chat brand after selecting a pane", async () => {
    const workspaceId = "fixture-workspace";
    const tabId = "fixture-tab";
    const paneId = "fixture-pane";
    workspaces.push({ workspace_id: workspaceId, label: "QA", active_tab_id: tabId, focused: true, pane_count: 1, tab_count: 1, number: 1 });
    tabs.push({ tab_id: tabId, workspace_id: workspaceId, label: "QA", focused: true, pane_count: 1, number: 1 });
    panes.push({ pane_id: paneId, tab_id: tabId, workspace_id: workspaceId, label: "OpenCode", cwd: state, focused: true, agent: "opencode", agent_status: "idle" });
    const page = await context.newPage();
    try {
      const code = randomBytes(32).toString("hex");
      const at = start({ companyLaunchToken: code });
      await page.goto(at + "/#auth=" + code);
      await page.waitForFunction(() => document.title.startsWith("OpenCode · "));
      assert.equal(await page.title(), "OpenCode · TW Chat");
    } finally {
      await page.close();
      workspaces.length = 0;
      tabs.length = 0;
      panes.length = 0;
    }
  });
  await check("old service worker is unregistered, its cache erased, sign-in stopped", async () => {
    const old = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch(request) {
        if (new URL(request.url).pathname === "/old.js") {
          return new Response("self.addEventListener('install', () => self.skipWaiting()); self.addEventListener('activate', e => e.waitUntil(clients.claim()));",
            { headers: { "content-type": "text/javascript" } });
        }
        return new Response("old site", { headers: { "cache-control": "no-store" } });
      },
    });
    const port = old.port;
    const page = await context.newPage();
    try {
      await page.goto(old.url.href);
      await page.evaluate(async () => {
        await navigator.serviceWorker.register("/old.js");
        await navigator.serviceWorker.ready;
        await caches.open("ovis-old-fixture");
      });
      await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    } finally { old.stop(true); }
    const code = randomBytes(32).toString("hex");
    const at = start({ port, companyLaunchToken: code });
    await page.goto(at + "/?fixture=reload#auth=" + code, { waitUntil: "load" });
    await page.getByText("이 페이지의 서비스 워커와 캐시를 검사했습니다.", { exact: false }).waitFor();
    assert.equal(page.url(), at + "/");
    assert.deepEqual(await page.evaluate(() => caches.keys()), []);
    assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), 0);
    assert.equal(await page.evaluate(() => sessionStorage.getItem("ovis-company-session")), null);
    assert.equal((await login(at, code)).status, 200);
  });
  await check("OpenCode conversation reads a local default store and OPENCODE_DB with usage disabled", async () => {
    const data = join(state, ".local", "share", "opencode");
    mkdirSync(data, { recursive: true });
    const selected = join(state, "alternate.db");
    for (const [path, value] of [[join(data, "opencode.db"), "default record"], [selected, "override record"]] as const) {
      using db = new Database(path);
      db.exec("CREATE TABLE session_v2 (id text, revert text); CREATE TABLE session_message (id text, session_id text, type text, seq integer, time_created integer, time_updated integer, data text);");
      db.exec("INSERT INTO session_v2 VALUES ('ses_fixture', NULL)");
      db.query("INSERT INTO session_message VALUES ('msg_fixture', 'ses_fixture', 'user', 1, 1, 1, ?)").run(JSON.stringify({ text: value }));
    }
    panes.push({ pane_id: "fixture-pane", cwd: state, agent: "opencode", agent_status: "idle",
      agent_session: { agent: "opencode", source: "herdr:opencode", kind: "id", value: "ses_fixture" } });
    process.env["XDG_DATA_HOME"] = join(state, ".local", "share");
    try {
      for (const [path, value] of [[undefined, "default record"], [selected, "override record"]] as const) {
        if (path) process.env["OPENCODE_DB"] = path;
        else delete process.env["OPENCODE_DB"];
        const h = authorized(origin, second);
        const response = await fetch(origin + "/api/pane/conversation?pane_id=fixture-pane", { headers: h });
        assert.equal(response.status, 200);
        const transcript = await response.json();
        assert.equal(transcript.source, "opencode-transcript");
        assert.equal(transcript.turns[0]?.parts[0]?.text, value);
        assert.equal((await fetch(origin + "/api/usage?refresh=1", { headers: h })).status, 404);
      }
    } finally { panes.length = 0; }
  });
  console.log(`Company mode regression: ${passed} groups passed`);
} finally {
  await browser?.close();
  for (const server of servers.reverse()) server.stop();
  other.stop(true);
  fixture.stop(true);
  rmSync(state, { recursive: true, force: true });
}
