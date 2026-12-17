/** Real chat and xterm UI over intercepted HTTP and WebSocket fixtures. */
import assert from "node:assert/strict";
import { basename } from "node:path";
import { chromium, type Browser, type Locator, type Page, type WebSocketRoute } from "playwright-core";
import type { ClientMessage, ConversationTurn, ServerMessage } from "../shared/protocol.ts";
import { chromePath } from "./chrome-path.ts";
import type {} from "./mirror-live-work-fixture.tsx";

const origin = "http://mirror-live-work.invalid";
const html = `<!doctype html><html lang="en"><head>
  <meta name="herdr-local-only" content="1">
  <link rel="stylesheet" href="/mirror-live-work-fixture.css">
</head><body><div id="root"></div><script type="module" src="/mirror-live-work-fixture.js"></script></body></html>`;
const build = await Bun.build({
  entrypoints: ["scripts/mirror-live-work-fixture.tsx"], target: "browser",
  define: { "process.env.NODE_ENV": '"development"' },
});
assert.ok(build.success, String(build.logs));
const assets = new Map(build.outputs.map((asset) => ["/" + basename(asset.path), asset]));

function workTurn(count: number): ConversationTurn {
  return {
    role: "assistant", ts: "2026-12-16T00:00:00Z",
    parts: Array.from({ length: count }, (_, index) => {
      const command = `Get-Item fixture-${index + 1}`;
      return { kind: "tool", name: "shell", summary: command, input: JSON.stringify({ command }), output: "" };
    }),
  };
}

async function fixture(browser: Browser, chat = false) {
  const context = await browser.newContext({
    offline: true, serviceWorkers: "block", reducedMotion: "reduce", hasTouch: true,
    locale: "en-US", viewport: { width: 920, height: 640 },
  });
  let turns = [workTurn(5)];
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: html });
    if (url.pathname === "/api/pane/conversation") return route.fulfill({ json: {
      source: "opencode-transcript", history_id: "fixture", cursor: null, turns,
    } });
    if (url.pathname === "/api/pane/commands") return route.fulfill({ json: { commands: [] } });
    if (url.pathname === "/api/pane/omo-tasks") return route.fulfill({ json: { tasks: [], runs: [] } });
    const asset = assets.get(url.pathname);
    if (asset) return route.fulfill({ contentType: asset.type, body: Buffer.from(await asset.arrayBuffer()) });
    return route.fulfill({ json: {} });
  });
  await context.addInitScript(() => {
    sessionStorage.setItem("ovis-company-session", "fixture-session");
    sessionStorage.setItem("herdr-web-ui:settings", JSON.stringify({ language: "en", terminalFontSize: 14 }));
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  const sent: ClientMessage[] = [];
  page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
  const connection = Promise.withResolvers<WebSocketRoute>();
  await page.routeWebSocket("**/ws?machine_id=*", (socket) => {
    socket.onMessage((data) => {
      const message = JSON.parse(String(data)) as ClientMessage;
      sent.push(message);
      if (message.type === "attach") connection.resolve(socket);
    });
  });
  await page.goto(origin + (chat ? "/?chat" : "/"));
  const timer = setTimeout(() => connection.reject(new Error("Fixture did not attach")), 8000);
  const socket = await connection.promise.finally(() => clearTimeout(timer));
  const frame = (message: ServerMessage) => socket.send(JSON.stringify(message));
  return { page, sent, errors, frame, update(next: ConversationTurn[]) {
    turns = next;
    frame({ type: "conversation-changed", pane_id: "first", signature: `${next.length}:${next[0]?.parts.length}` });
  } };
}

async function checkWork(browser: Browser) {
  const { page, errors, update } = await fixture(browser, true);
  const rows = page.locator(".work-row-head");
  const row = (number: number) => page.locator(".work-row").filter({ has: page.getByRole("button", { name: `Ran Get-Item fixture-${number}`, exact: true }) });
  await rows.first().waitFor().catch(async (error) => {
    throw new Error(`Chat rows did not render: ${await page.locator("body").innerText()}; ${errors.join(", ")}`, { cause: error });
  });
  assert.equal(await row(5).count(), 1, await rows.allTextContents().then((items) => items.join(", ")));
  assert.equal(await rows.count(), 5);
  await row(1).locator(".work-row-head").click();
  const focused = row(2).locator(".work-row-head");
  await focused.focus();
  update([workTurn(8)]);
  await row(8).waitFor();
  assert.equal(await rows.count(), 7);
  assert.equal(await row(1).locator(".work-row-detail pre").textContent(), "Get-Item fixture-1");
  assert.equal(await focused.evaluate((node) => node === document.activeElement), true);
  assert.equal(await focused.getAttribute("aria-expanded"), "false");
  const earlier = page.getByRole("button", { name: "Earlier work (1)", exact: true });
  await earlier.click();
  assert.equal(await rows.count(), 8);
  const fold = page.getByRole("button", { name: "Earlier work (2)", exact: true });
  await fold.click();
  assert.equal(await rows.count(), 6);
  assert.equal(await row(2).count(), 0);
  assert.equal(await row(1).locator(".work-row-detail").count(), 1);

  const done: ConversationTurn = {
    ...workTurn(1), ts: "2026-12-16T00:01:00Z", completed: true,
    parts: [...workTurn(1).parts, { kind: "text", text: "Fixture answer is complete." }],
  };
  update([workTurn(8), done]);
  await page.getByText("Fixture answer is complete.", { exact: true }).waitFor();
  assert.equal(await page.locator(".work-block > .work-block-head").last().getAttribute("aria-expanded"), "false");
  assert.deepEqual(errors, []);
  await page.context().close();
  console.log("PASS live rows stay expanded or focused as work arrives, earlier work toggles, completed work folds");
}

type Finger = [id: number, x: number, y: number];
const pair = (distance: number): Finger[] => [[1, 40, 60], [2, 40 + distance, 60]];
const touch = (screen: Locator, type: string, fingers: Finger[]) => screen.evaluate((node, { type, fingers }) => {
  const touches = fingers.map(([identifier, clientX, clientY]) => new Touch({ identifier, clientX, clientY, target: node }));
  node.dispatchEvent(new TouchEvent(type, { touches, bubbles: true, cancelable: true }));
}, { type, fingers });
const fontSize = (page: Page, size: number) => page.waitForFunction((size) => {
  const rows = document.querySelector(".xterm-rows");
  return rows && parseFloat(getComputedStyle(rows).fontSize) === size;
}, size);

async function checkMirror(browser: Browser) {
  const { page, sent, errors, frame } = await fixture(browser);
  const screen = page.locator(".pane-terminal .xterm-screen");
  const badge = page.locator(".terminal-font-size");
  const geometry = (pane_id: string, cols = 110, rows = 28) => frame({ type: "pane-geometry", pane_id, fixed: true, cols, rows });
  const waitRows = (count: number) => page.waitForFunction((count) => document.querySelector(".xterm-rows")?.childElementCount === count, count);
  const grid = () => screen.evaluate((node) => {
    const host = node.closest(".pane-terminal")!;
    const rows = node.querySelector(".xterm-rows")!;
    return { font: parseFloat(getComputedStyle(rows).fontSize), rows: rows.children.length,
      screen: node.clientWidth, viewport: host.clientWidth, scroll: host.scrollLeft };
  });
  await fontSize(page, 14);
  geometry("first");
  await waitRows(28);
  const fitted = await grid();
  assert.ok(fitted.font < 22 && fitted.screen <= fitted.viewport, JSON.stringify(fitted));
  const resizes = () => sent.filter((message) => message.type === "resize").length;
  const before = resizes();
  await touch(screen, "touchstart", pair(80));
  await touch(screen, "touchmove", pair(200));
  await fontSize(page, 22);
  assert.equal(await badge.textContent(), "22px");
  assert.equal((await grid()).rows, 28);
  assert.ok((await grid()).screen > fitted.viewport);
  await touch(screen, "touchend", [[1, 40, 60]]);
  await badge.waitFor({ state: "hidden" });
  await touch(screen, "touchmove", [[1, 10, 60]]);
  await touch(screen, "touchend", []);
  assert.equal((await grid()).font, 22);
  assert.equal((await grid()).scroll, 0);
  await touch(screen, "touchstart", [[1, 160, 60]]);
  await touch(screen, "touchmove", [[1, 40, 60]]);
  await touch(screen, "touchend", []);
  assert.ok((await grid()).scroll > 0, "a new one-finger stroke pans the enlarged mirror");

  await touch(screen, "touchstart", pair(100));
  await touch(screen, "touchmove", pair(50));
  await fontSize(page, 11);
  await touch(screen, "touchcancel", []);
  await fontSize(page, 22);
  await touch(screen, "touchstart", pair(100));
  await touch(screen, "touchmove", pair(50));
  await fontSize(page, 11);
  frame({ type: "role-ack", mode: "observe" });
  await fontSize(page, 14);
  await badge.waitFor({ state: "hidden" });
  await touch(screen, "touchend", []);
  geometry("first", 120, 29);
  await waitRows(29);
  assert.equal((await grid()).font, 14);
  frame({ type: "role-ack", mode: "interact" });
  await fontSize(page, 22);
  assert.equal(resizes(), before, "mirror zoom and role changes never resize the pane");

  await touch(screen, "touchstart", pair(100));
  await touch(screen, "touchmove", pair(50));
  await fontSize(page, 11);
  await page.evaluate(() => window.selectFixturePane("second"));
  await page.locator('[data-fixture-pane="second"]').waitFor();
  await fontSize(page, 14);
  await badge.waitFor({ state: "hidden" });
  geometry("second");
  await fontSize(page, fitted.font);
  await touch(screen, "touchcancel", []);
  assert.deepEqual(await grid(), fitted);

  frame({ type: "role-ack", mode: "observe" });
  await fontSize(page, 14);
  await page.evaluate(() => window.selectFixturePane("third"));
  await page.locator('[data-fixture-pane="third"]').waitFor();
  geometry("third", 110, 30);
  await waitRows(30);
  assert.equal((await grid()).font, 14);
  assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem("herdr-web-ui:settings")!).terminalFontSize), 14);
  assert.deepEqual(errors, []);
  await page.context().close();
  console.log("PASS mirror fits, zooms and pans without a grid resize, cancels, restores observing font and resets on pane change");
}

const browser = await chromium.launch({
  executablePath: chromePath(), headless: true,
  args: ["--no-sandbox", "--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND"],
});
try {
  await checkWork(browser);
  await checkMirror(browser);
} finally {
  await browser.close();
}
