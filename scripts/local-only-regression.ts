/** Run after building. Uses a fake herdr socket and isolated Chromium contexts. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { chromium } from "playwright-core";
import { openSettingsPage } from "./settings-page.ts";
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
// Until a test supplies its own store, there is no file to read.
process.env["OPENCODE_DB"] = ":memory:";

let observedForeignCookie = false;
const other = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  fetch(request) {
    observedForeignCookie ||= request.headers.has("cookie");
    const url = new URL(request.url);
    if (url.pathname === "/site") {
      const app = JSON.stringify(url.searchParams.get("app") ?? "");
      return new Response(`<h1>Local development site</h1><pre id="probe">waiting</pre><script>
      (async()=>{const result={};for(const [name,read] of Object.entries({parent:()=>top.document.title,session:()=>sessionStorage.length,local:()=>localStorage.length,cookie:()=>document.cookie})){try{read();result[name]='readable'}catch{result[name]='blocked'}}try{await fetch(${app}+'/api/session',{credentials:'include'});result.api='readable'}catch{result.api='blocked'}document.querySelector('#probe').textContent=JSON.stringify(result)})();</script>`, { headers: { "content-type": "text/html" } });
    }
    return new Response("other local port");
  },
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
  await check("company side panel renders static HTML, gates loopback sites and clears tab preferences on sign-out", async () => {
    const workspaceId = "fixture-workspace", tabId = "fixture-tab", paneId = "fixture-pane";
    const project = join(state, "panel-project");
    mkdirSync(join(project, ".git"), { recursive: true });
    mkdirSync(join(project, ".codex"));
    writeFileSync(join(project, "AGENTS.md"), "# Fixture project\nLocal harness instructions.");
    writeFileSync(join(project, ".codex", "example.html"), '<h1>HTML source fixture</h1><script>document.body.dataset.scriptRan="yes";fetch("/api/session")</script>');
    writeFileSync(join(project, ".codex", "auth.json"), "fixture-only");
    writeFileSync(join(project, ".codex", "large.html"), "<h1>large HTML fixture</h1>\n" + "<p>row</p>\n".repeat(800_000));
    const priorPane = replies["pane.get"]!;
    const pane = { pane_id: paneId, tab_id: tabId, workspace_id: workspaceId, label: "OpenCode", cwd: project, foreground_cwd: project, focused: true, agent: "opencode", agent_status: "idle" };
    replies["pane.get"] = { pane };
    workspaces.push({ workspace_id: workspaceId, label: "QA", active_tab_id: tabId, focused: true, pane_count: 1, tab_count: 1, number: 1 });
    tabs.push({ tab_id: tabId, workspace_id: workspaceId, label: "QA", focused: true, pane_count: 1, number: 1 });
    panes.push(pane);
    const page = await context.newPage();
    const preference = "herdr-web-ui:side-panel";
    try {
      await page.setViewportSize({ width: 410, height: 820 });
      await page.addInitScript(() => {
        if (!sessionStorage.getItem("herdr-web-ui:settings")) sessionStorage.setItem("herdr-web-ui:settings", JSON.stringify({ language: "en" }));
      });
      const code = randomBytes(32).toString("hex");
      const at = start({ companyLaunchToken: code });
      await page.goto(at + "/#auth=" + code);
      const panel = page.locator("#right-side-panel");
      await page.getByRole("button", { name: "Toggle side panel" }).click();
      await panel.getByRole("button", { name: "Harness", exact: true }).click();
      await panel.getByRole("button", { name: "AGENTS.md", exact: true }).waitFor();
      await panel.getByText(".codex", { exact: true }).click();
      assert.equal(await panel.getByRole("button", { name: "auth.json" }).count(), 0);
      await panel.getByRole("button", { name: "example.html" }).click();
      const htmlFrame = panel.locator("iframe.file-viewer-page");
      await htmlFrame.waitFor();
      assert.equal(await htmlFrame.getAttribute("sandbox"), "");
      const content = htmlFrame.contentFrame();
      await content.getByRole("heading", { name: "HTML source fixture" }).waitFor();
      assert.equal(await content.locator("body").getAttribute("data-script-ran"), null);
      const frame = await (await htmlFrame.elementHandle())!.contentFrame();
      const isolation = await frame!.evaluate(async (app) => {
        const blocked = (read: () => unknown) => { try { read(); return false; } catch { return true; } };
        let api = false;
        try { await fetch(app + "/api/session", { credentials: "include" }); } catch { api = true; }
        return { parent: blocked(() => top!.document.title), session: blocked(() => sessionStorage.length), local: blocked(() => localStorage.length), cookie: blocked(() => document.cookie), api };
      }, at);
      assert.deepEqual(isolation, { parent: true, session: true, local: true, cookie: true, api: true });
      await panel.getByRole("button", { name: "Source", exact: true }).click();
      await panel.locator(".file-viewer-content").filter({ hasText: "HTML source fixture" }).waitFor();
      assert.equal(await htmlFrame.count(), 0);
      await panel.getByRole("button", { name: "Page", exact: true }).click();
      await htmlFrame.contentFrame().getByRole("heading", { name: "HTML source fixture" }).waitFor();
      // past the page limit company mode shows the source, not a frame
      await panel.getByRole("button", { name: "Harness", exact: true }).click();
      const large = panel.getByRole("button", { name: "large.html" });
      if (!await large.isVisible()) await panel.getByText(".codex", { exact: true }).click();
      await large.click();
      await panel.getByText(/Company mode shows HTML files over .+ as source\./).waitFor();
      await panel.locator(".file-viewer-content").filter({ hasText: "large HTML fixture" }).waitFor();
      assert.equal(await htmlFrame.count(), 0);
      assert.equal(await panel.getByRole("button", { name: "Page", exact: true }).count(), 0);
      assert.equal(page.url(), at + "/");
      assert.ok(!(await page.evaluate(() => JSON.stringify(history.state) ?? "")).includes(project));
      assert.equal(await page.evaluate((key) => localStorage.getItem(key), preference), null);
      assert.equal(await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key)!).tab, preference), "preview");
      assert.equal(await panel.getByRole("button", { name: "Site", exact: true }).count(), 0);
      const siteAddress = other.url.href + "site?app=" + encodeURIComponent(at);
      const sitePath = "/api/site-preview?" + new URLSearchParams({ url: siteAddress });
      const activeId = await page.evaluate(() => sessionStorage.getItem("ovis-company-session")!);
      const activeHeaders = authorized(at, activeId);
      const issue = () => fetch(at + "/api/auth/ticket", { method: "POST", headers: activeHeaders, body: JSON.stringify({ path: sitePath }) });
      assert.equal((await issue()).status, 403);
      assert.equal((await fetch(at + sitePath, { headers: activeHeaders })).status, 403);
      const shell = await fetch(at);
      assert.match(shell.headers.get("content-security-policy")!, /frame-src 'self';/);
      await panel.getByRole("button", { name: "Close side panel" }).click();
      await page.keyboard.press("ControlOrMeta+Shift+Comma");
      await openSettingsPage(page, "Chat");
      const enable = page.getByRole("switch", { name: "Site preview" });
      await enable.click();
      await page.waitForFunction(() => JSON.parse(sessionStorage.getItem("herdr-web-ui:settings")!).companySitePreview === true);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Toggle side panel" }).click();
      await panel.getByRole("button", { name: "Site", exact: true }).click();
      const input = panel.getByRole("textbox", { name: "Local site address" });
      const open = panel.getByRole("button", { name: "Open", exact: true });
      for (const invalid of [at, "http://example.invalid:3000", "http://0.0.0.0:3000", "https://127.0.0.1:3000", "http://user@localhost:3000"]) {
        await input.fill(invalid); await open.click();
        await panel.getByRole("alert").waitFor();
        assert.equal(await panel.locator(".site-preview-frame").count(), 0);
      }
      await input.fill(siteAddress); await open.click();
      const siteFrame = panel.locator(".site-preview-frame");
      await siteFrame.waitFor();
      assert.equal(await siteFrame.getAttribute("sandbox"), "allow-scripts allow-forms");
      const inner = siteFrame.contentFrame().locator("iframe");
      assert.equal(await inner.getAttribute("sandbox"), "allow-scripts allow-forms");
      await inner.contentFrame().getByRole("heading", { name: "Local development site" }).waitFor();
      const result = inner.contentFrame().locator("#probe");
      await result.filter({ hasText: '"api":"blocked"' }).waitFor();
      assert.deepEqual(JSON.parse((await result.textContent())!), { parent: "blocked", session: "blocked", local: "blocked", cookie: "blocked", api: "blocked" });
      assert.equal(await panel.getByRole("button", { name: "Open in a new tab" }).count(), 0);
      assert.equal(page.url(), at + "/");
      assert.ok(!(await page.evaluate(() => JSON.stringify(history.state) ?? "")).includes(siteAddress));
      assert.ok(!(await page.evaluate(() => JSON.stringify(sessionStorage))).includes(siteAddress));
      assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes(siteAddress));
      const firstFrame = await siteFrame.getAttribute("src");
      await panel.getByRole("button", { name: "Refresh" }).click();
      await page.waitForFunction((initial) => document.querySelector(".site-preview-frame")?.getAttribute("src") !== initial, firstFrame);
      await inner.contentFrame().getByRole("heading", { name: "Local development site" }).waitFor();
      await panel.getByRole("button", { name: "Close side panel" }).click();
      await page.keyboard.press("ControlOrMeta+Shift+Comma");
      await openSettingsPage(page, "Chat");
      await page.getByRole("switch", { name: "Site preview" }).click();
      await page.waitForFunction(() => JSON.parse(sessionStorage.getItem("herdr-web-ui:settings")!).companySitePreview === false);
      assert.equal((await issue()).status, 403);
      // Disabling the setting revokes issued wrapper tickets as well.
      assert.equal((await fetch(at + firstFrame!, { headers: { "sec-fetch-site": "same-origin" } })).status, 401);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Toggle side panel" }).click();
      assert.equal(await panel.getByRole("button", { name: "Site", exact: true }).count(), 0);
      await panel.getByRole("button", { name: "Harness", exact: true }).click();
      await page.reload();
      await panel.getByRole("button", { name: "AGENTS.md", exact: true }).waitFor();
      await panel.getByRole("button", { name: "Close side panel" }).click();
      await page.keyboard.press("ControlOrMeta+Shift+Comma");
      await openSettingsPage(page, "About");
      await page.getByRole("button", { name: "Sign out", exact: true }).click();
      await page.getByRole("alertdialog", { name: "Sign out of this browser?" }).getByRole("button", { name: "Sign out", exact: true }).click();
      await page.getByTestId("token-gate").waitFor();
      assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), preference), null);
      assert.equal(await page.evaluate((key) => localStorage.getItem(key), preference), null);
    } finally {
      await page.close();
      replies["pane.get"] = priorPane;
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
  await check("OpenCode company chip shows child activity and todos, then updates on completion", async () => {
    const path = join(state, "background-fixture.db");
    using db = new Database(path);
    db.exec(`PRAGMA journal_mode = WAL;
      CREATE TABLE session (id text PRIMARY KEY, parent_id text, title text, time_created integer, time_updated integer, revert text);
      CREATE TABLE message (id text PRIMARY KEY, session_id text, time_created integer, time_updated integer, data text);
      CREATE TABLE part (id text PRIMARY KEY, message_id text, session_id text, time_created integer, time_updated integer, data text);
      CREATE TABLE todo (session_id text, content text, status text, priority text, position integer, time_created integer, time_updated integer, PRIMARY KEY(session_id, position));`);
    const now = Date.now();
    const addSession = db.query("INSERT INTO session VALUES (?, ?, ?, ?, ?, NULL)");
    addSession.run("ses_parent", null, "Project checks", now - 90_000, now);
    addSession.run("ses_inspect", "ses_parent", "Inspect API integration", now - 48_000, now);
    addSession.run("ses_review", "ses_parent", "Review test results", now - 25_000, now);
    const addMessage = db.query("INSERT INTO message VALUES (?, ?, ?, ?, ?)");
    addMessage.run("msg_prompt", "ses_parent", now - 60_000, now - 60_000, JSON.stringify({ role: "user", time: { created: now - 60_000 } }));
    db.query("INSERT INTO part VALUES ('prt_prompt', 'msg_prompt', 'ses_parent', ?, ?, ?)").run(now - 60_000, now - 60_000, JSON.stringify({ type: "text", text: "Review the project and run the checks." }));
    addMessage.run("msg_inspect", "ses_inspect", now - 48_000, now, JSON.stringify({ role: "assistant", time: { created: now - 48_000 }, PRIVATE_MESSAGE: true }));
    addMessage.run("msg_review", "ses_review", now - 25_000, now, JSON.stringify({ role: "assistant", time: { created: now - 25_000 }, PRIVATE_MESSAGE: true }));
    const writeCall = (child: string, started: number, status: string) => db.query("INSERT OR REPLACE INTO part VALUES (?, 'msg_parent', 'ses_parent', ?, ?, ?)").run(`prt_${child}`, started, Date.now(), JSON.stringify({ type: "tool", tool: "task", state: { status, metadata: { sessionId: child }, time: { start: started, end: status === "completed" ? Date.now() : undefined }, output: "PRIVATE_CHILD_OUTPUT" } }));
    writeCall("ses_inspect", now - 48_000, "running");
    writeCall("ses_review", now - 25_000, "running");
    const addTodo = db.query("INSERT INTO todo VALUES ('ses_parent', ?, ?, 'medium', ?, ?, ?)");
    addTodo.run("Inspect existing implementation", "completed", 0, now, now);
    addTodo.run("Run integration tests", "in_progress", 1, now, now);
    addTodo.run("Summarize findings", "pending", 2, now, now);

    const paneId = "fixture-pane", workspaceId = "fixture-workspace", tabId = "fixture-tab";
    const pane = { pane_id: paneId, terminal_id: "fixture-terminal", tab_id: tabId, workspace_id: workspaceId, label: "OpenCode", cwd: state, foreground_cwd: state, focused: true, agent: "opencode", agent_status: "working", agent_session: { agent: "opencode", source: "herdr:opencode", kind: "id", value: "ses_parent" } };
    const priorPane = replies["pane.get"]!;
    replies["pane.get"] = { pane };
    replies["pane.read"] = { read: { text: "OpenCode fixture\n  Working on the project…" } };
    replies["pane.process_info"] = { process_info: { foreground_processes: [] } };
    workspaces.push({ workspace_id: workspaceId, label: "QA", active_tab_id: tabId, focused: true, pane_count: 1, tab_count: 1, number: 1 });
    tabs.push({ tab_id: tabId, workspace_id: workspaceId, label: "QA", focused: true, pane_count: 1, number: 1 });
    panes.push(pane);
    const page = await context.newPage();
    try {
      await page.setViewportSize({ width: 1280, height: 850 });
      await page.addInitScript(() => {
        if (!sessionStorage.getItem("herdr-web-ui:settings")) sessionStorage.setItem("herdr-web-ui:settings", JSON.stringify({ language: "en" }));
      });
      const code = randomBytes(32).toString("hex");
      const at = start({ companyLaunchToken: code, opencodeDb: path });
      const tasksPath = `/api/pane/omo-tasks?pane_id=${paneId}`;
      const planPath = `/api/pane/plan?pane_id=${paneId}`;
      assert.equal((await fetch(at + tasksPath)).status, 401);
      assert.equal((await fetch(at + planPath)).status, 401);
      await page.goto(at + "/#auth=" + code);
      await page.getByRole("group", { name: "Pane view" }).getByRole("button", { name: "Chat", exact: true }).click();
      const chip = page.locator(".bg-tasks-toggle");
      await chip.filter({ hasText: "1/3" }).waitFor();
      assert.equal(await chip.getAttribute("aria-label"), "Plan: 1 of 3 done · 2 background tasks");
      const agentRow = page.locator(".agent-row-status");
      assert.equal(await agentRow.getByTestId("background-tasks").getAttribute("aria-label"), "Background tasks running: 2");
      assert.equal(await agentRow.getByTestId("plan-progress").getAttribute("aria-label"), "Plan: 1 of 3 done");
      await chip.click();
      const list = page.getByRole("dialog", { name: "Plan and background tasks" });
      await list.getByText("Inspect API integration", { exact: false }).waitFor();
      await list.getByText("Review test results", { exact: false }).waitFor();
      await list.getByText("Run integration tests", { exact: true }).waitFor();
      assert.equal(await list.locator(".bg-step.is-completed").count(), 1);
      assert.equal(await list.locator(".bg-task.is-running").count(), 2);
      const activity = await page.evaluate(async (path) => {
        const token = sessionStorage.getItem("ovis-company-session");
        return await (await fetch(path, { headers: { authorization: `Bearer ${token}` } })).json();
      }, tasksPath);
      assert.equal(activity.tasks.length, 2);
      assert.ok(!JSON.stringify(activity).includes("PRIVATE_"));
      assert.equal(activity.runs.length, 0);
      if (process.env["UI_EVIDENCE_DIR"]) await page.screenshot({ path: join(process.env["UI_EVIDENCE_DIR"], "bg.png") });
      writeCall("ses_inspect", now - 48_000, "completed");
      db.exec("UPDATE todo SET status = 'completed' WHERE position = 1");
      await page.waitForFunction(() => document.querySelector(".bg-tasks-toggle")?.getAttribute("aria-label") === "Plan: 2 of 3 done · 1 background task");
      assert.equal(await agentRow.getByTestId("background-tasks").getAttribute("aria-label"), "Background tasks running: 1");
      assert.equal(await agentRow.getByTestId("plan-progress").getAttribute("aria-label"), "Plan: 2 of 3 done");
      await list.getByText("1 recently ended", { exact: true }).waitFor();
      await list.getByText("1 recently ended", { exact: true }).click();
      assert.equal(await list.locator(".bg-task.is-completed").filter({ hasText: "Inspect API integration" }).count(), 1);
      await list.locator(".bg-step.is-completed").filter({ hasText: "Run integration tests" }).waitFor();
    } finally {
      await page.close();
      replies["pane.get"] = priorPane;
      delete replies["pane.read"];
      delete replies["pane.process_info"];
      panes.length = 0;
      workspaces.length = 0;
      tabs.length = 0;
    }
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
