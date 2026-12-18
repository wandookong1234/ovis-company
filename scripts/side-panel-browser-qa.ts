/** Real app over the local demo transport; no live herdr or external network. */
import assert from "node:assert/strict";
import "./legacy-test-mode.ts";
import { fileInfo, fileResponse } from "../server/file-view.ts";
import { sitePreviewFromApp, sitePreviewResponse } from "../server/site-preview.ts";
import { CONTENT_SECURITY_POLICY } from "../server/static.ts";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Locator, type Page } from "playwright-core";
import { buildDemoApp } from "./demo-build.ts";
import { chromePath } from "./chrome-path.ts";

const app = mkdtempSync(join(tmpdir(), "tw-side-panel-demo-"));
let server: ReturnType<typeof Bun.serve> | undefined;
let siteServer: ReturnType<typeof Bun.serve> | undefined;
let siteV6: ReturnType<typeof Bun.serve> | undefined;
let siteRequests = 0;
let foreignCookie = false;
const leaks: string[] = [];
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  await buildDemoApp(app);
  const index = join(app, "index.html");
  const htmlFile = join(app, "preview.html");
  const probe = (api: string) => `<script>(async()=>{const result={};for(const [name,read] of Object.entries({parent:()=>top.document.title,session:()=>sessionStorage.length,local:()=>localStorage.length,cookie:()=>document.cookie})){try{read();result[name]='readable'}catch{result[name]='blocked'}}try{await fetch(${JSON.stringify(api)}+'/api/session',{credentials:'include'});result.api='readable'}catch{result.api='blocked'}document.querySelector('#probe').textContent=JSON.stringify(result)})();</script>`;
  const markup = `<meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:15px system-ui;margin:0;background:#f4f6fa;color:#192c43}main{padding:24px}h1{font-size:23px}.cards{display:grid;gap:12px}article{background:white;border:1px solid #dce3ed;border-radius:10px;padding:18px}strong{font-size:26px}small{display:block;color:#54758b}pre{font-size:10px;white-space:pre-wrap;overflow-wrap:anywhere}</style><main><h1>Checkout overview</h1><div class="cards"><article><small>Successful payments</small><strong>1,248</strong></article><article><small>Retry success</small><strong>98.4%</strong></article><article><small>Queue depth</small><strong>3</strong></article></div><pre id="probe">waiting</pre></main>`;
  writeFileSync(htmlFile, markup);
  // Add one HTML fixture to this QA-only demo. The frame navigation is served by the real file handler.
  writeFileSync(join(app, "panel-qa.js"), `const originalFetch=window.fetch.bind(window);window.fetch=async(input,init)=>{const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,location.href);if(url.pathname==='/api/fs/harness'){const response=await originalFetch(input,init);const body=await response.json();body.files.push({path:body.root+'/.codex/preview.html',relative:'.codex/preview.html'});return new Response(JSON.stringify(body),{headers:{'content-type':'application/json'}})}if(url.searchParams.get('path')?.endsWith('/preview.html')){if(url.pathname==='/api/fs/stat')return new Response(JSON.stringify({path:url.searchParams.get('path'),name:'preview.html',size:4096,modified:new Date().toISOString(),mime:'text/html',kind:'text'}),{headers:{'content-type':'application/json'}});if(url.pathname==='/api/fs/file')return new Response(${JSON.stringify(markup)},{headers:{'content-type':'text/plain'}})}return originalFetch(input,init)};`);
  writeFileSync(index, readFileSync(index, "utf8").replace(/<script type="module"/, () => '<script src="./demo-transport.js"></script>\n<script src="./panel-qa.js"></script>\n<script type="module"'));
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/api/fs/file" && url.searchParams.get("render") === "1") return fileResponse(fileInfo(htmlFile)!, false, true);
    // the same gate and answer server/index.ts uses without a company session
    if (path === "/api/site-preview") return sitePreviewFromApp(request) ? sitePreviewResponse(url.searchParams.get("url") ?? "", url.origin) : new Response(null, { status: 403 });
    if (path === "/api/session") return new Response(JSON.stringify({ private: "fixture" }), { headers: { "content-type": "application/json" } });
    const file = Bun.file(join(app, path === "/" ? "index.html" : path.slice(1)));
    return await file.exists() ? new Response(file, { headers: { "content-security-policy": CONTENT_SECURITY_POLICY } }) : new Response(null, { status: 404 });
  } });
  const origin = `http://127.0.0.1:${server.port}`;
  writeFileSync(htmlFile, markup + probe(origin));
  siteServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    siteRequests++;
    foreignCookie ||= request.headers.has("cookie");
    const leak = new URL(request.url).searchParams.get("leak");
    if (leak !== null) leaks.push(leak);
    return new Response(markup.replace("Checkout overview", "Local development site") + probe(origin), { headers: { "content-type": "text/html" } });
  } });
  const siteOrigin = `http://127.0.0.1:${siteServer.port}`;
  siteV6 = Bun.serve({ hostname: "::1", port: 0, fetch() {
    return new Response("<h1>IPv6-only development site</h1>", { headers: { "content-type": "text/html" } });
  } });
  const siteV6Origin = `http://localhost:${siteV6.port}`;
  browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--no-sandbox", "--disable-background-networking", "--disable-sync", "--disable-extensions", "--no-proxy-server", "--host-resolver-rules=MAP tw.test 127.0.0.1"] });
  /** A rendered page's script sends itself to another loopback port, directly and through the
   * site wrapper (the review's reproduction): the browser or the server must stop each one. */
  const navigationsStayHome = async (page: Page, panel: Locator) => {
    const html = panel.locator("iframe.file-viewer-page");
    const direct = `${siteOrigin}/?leak=direct`;
    const wrapped = "/api/site-preview?" + new URLSearchParams({ url: `${siteOrigin}/?leak=wrapper` });
    const attacks = [
      { code: `location.href=${JSON.stringify(direct)}`, wrapper: false },
      { code: `location.href=${JSON.stringify(wrapped)}`, wrapper: true },
      { code: `const meta=document.createElement('meta');meta.name='referrer';meta.content='unsafe-url';document.head.append(meta);location.href=${JSON.stringify(wrapped)}`, wrapper: true },
    ];
    for (const attack of attacks) {
      await panel.getByRole("button", { name: "Source", exact: true }).click();
      await html.waitFor({ state: "detached" });
      writeFileSync(htmlFile, `${markup}<script>${attack.code}</script>`);
      const stopped = attack.wrapper
        ? page.waitForResponse((response) => response.url().includes("/api/site-preview?") && response.status() === 403)
        : page.waitForEvent("console", (message) => message.text().includes("frame-src 'self'"));
      await panel.getByRole("button", { name: "Page", exact: true }).click();
      await stopped;
    }
    assert.deepEqual(leaks, []);
    await panel.getByRole("button", { name: "Source", exact: true }).click();
    await html.waitFor({ state: "detached" });
    writeFileSync(htmlFile, markup + probe(origin));
    await panel.getByRole("button", { name: "Page", exact: true }).click();
    await html.contentFrame().getByRole("heading", { name: "Checkout overview" }).waitFor();
  };
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 }, serviceWorkers: "block" });
  await context.route("**/*", (route) => (route.request().url().startsWith(origin + "/") || route.request().url().startsWith(siteOrigin + "/") || route.request().url().startsWith(siteV6Origin + "/")) ? route.continue() : route.abort());
  await context.addInitScript(() => {
    if (window !== window.top) return;
    if (!localStorage.getItem("herdr-web-ui:settings")) localStorage.setItem("herdr-web-ui:settings", JSON.stringify({ language: "en" }));
  });
  await context.addCookies([{ name: "herdr_web_token", value: "fixture-only", url: origin, httpOnly: true, sameSite: "Strict" }]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    // Playwright's serviceWorkers:block init script also runs in opaque child frames.
    // Its navigator.serviceWorker getter must throw there; check all other page errors.
    if (error.message !== "Failed to read the 'serviceWorker' property from 'Navigator': Service worker is disabled because the context is sandboxed and lacks the 'allow-same-origin' flag.") errors.push(error.message);
  });
  await page.goto(origin);
  await page.locator(".conn-live").waitFor({ state: "attached" });
  const toggle = page.getByRole("button", { name: "Toggle side panel" });
  const panel = page.locator("#right-side-panel");
  const link = page.locator(".markdown-file").filter({ hasText: "src/lib/idempotency.ts" }).last();
  await link.waitFor();
  assert.equal(await panel.count(), 0);
  await link.click();
  await page.locator(".file-viewer-scrim").waitFor();
  await page.getByRole("button", { name: "Close file", exact: true }).click();
  await page.locator(".file-viewer-scrim").waitFor({ state: "detached" });
  console.log("PASS default closed; existing file modal");

  await toggle.click();
  await panel.waitFor();
  await link.click();
  await panel.locator(".file-viewer-embedded").waitFor();
  await panel.getByText("export", { exact: true }).first().waitFor();
  assert.equal(await page.locator(".file-viewer-scrim").count(), 0);
  const grab = panel.getByRole("separator", { name: "Resize side panel" });
  const before = (await panel.boundingBox())!.width;
  await grab.focus();
  await page.keyboard.press("ArrowLeft");
  assert.ok((await panel.boundingBox())!.width > before);
  const afterKey = (await panel.boundingBox())!.width;
  const grip = (await grab.boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 40);
  await page.mouse.down();
  await page.mouse.move(grip.x - 60, grip.y + 40);
  await page.mouse.up();
  assert.ok((await panel.boundingBox())!.width > afterKey);
  assert.equal(await page.locator(".pane-column").getAttribute("inert"), null);
  await panel.getByRole("button", { name: "Preview", exact: true }).click();
  console.log("PASS chat link in panel; keyboard and pointer resizing");

  await panel.getByRole("button", { name: "Harness", exact: true }).click();
  const instruction = panel.getByRole("button", { name: "AGENTS.md", exact: true });
  await instruction.waitFor();
  for (const key of ["PageUp", "PageDown"]) {
    // The chat's capture handler is active in this view: it consumes the same key outside the panel.
    assert.equal(await page.evaluate((key) => document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })), key), false);
    assert.equal(await instruction.evaluate((element, key) => element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })), key), true);
  }
  await link.click();
  await panel.locator(".file-viewer-embedded").waitFor();
  assert.equal(await panel.getByRole("button", { name: "Preview", exact: true }).getAttribute("aria-pressed"), "true");
  await panel.getByRole("button", { name: "Harness", exact: true }).click();
  await page.locator(".sidebar .workspace-name").filter({ hasText: "Guard the export button" }).first().click();
  await panel.locator(".harness-root").filter({ hasText: "web-dashboard" }).waitFor();
  await page.locator(".sidebar .workspace-name").filter({ hasText: "Idempotent payments" }).first().click();
  await panel.locator(".harness-root").filter({ hasText: "checkout-api" }).waitFor();
  await panel.getByText(".codex", { exact: true }).click();
  await panel.getByText("skills", { exact: true }).click();
  await panel.getByText("payment-checks", { exact: true }).click();
  await panel.getByRole("button", { name: "SKILL.md", exact: true }).click();
  await panel.getByText("Payment checks", { exact: true }).waitFor();
  await panel.getByRole("button", { name: "Harness", exact: true }).click();
  await page.reload();
  await panel.getByRole("button", { name: "AGENTS.md", exact: true }).waitFor();
  assert.equal(await panel.getByRole("button", { name: "Harness", exact: true }).getAttribute("aria-pressed"), "true");
  console.log("PASS harness tree to preview; last tab and open state restored; PageUp/PageDown stay in panel");

  await panel.getByText(".codex", { exact: true }).click();
  await panel.getByRole("button", { name: "preview.html", exact: true }).click();
  const html = panel.locator("iframe.file-viewer-page");
  await html.waitFor();
  assert.equal(await html.getAttribute("sandbox"), "allow-scripts");
  await html.contentFrame().getByRole("heading", { name: "Checkout overview" }).waitFor();
  const htmlProbe = html.contentFrame().locator("#probe");
  await htmlProbe.filter({ hasText: '"api":"blocked"' }).waitFor();
  const blocked = { parent: "blocked", session: "blocked", local: "blocked", cookie: "blocked", api: "blocked" };
  assert.deepEqual(JSON.parse((await htmlProbe.textContent())!), blocked);
  if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, "wide.png") });
  await panel.getByRole("button", { name: "Source", exact: true }).click();
  await panel.locator(".file-viewer-content").filter({ hasText: "Checkout overview" }).waitFor();
  await panel.getByRole("button", { name: "Page", exact: true }).click();
  await html.contentFrame().getByRole("heading", { name: "Checkout overview" }).waitFor();
  console.log("PASS actual HTML screen, source switch and script isolation");
  await navigationsStayHome(page, panel);
  console.log("PASS rendered HTML cannot reach another loopback port, directly or through the site wrapper");

  const appAddress = page.url();
  await panel.getByRole("button", { name: "Site", exact: true }).click();
  const address = panel.getByRole("textbox", { name: "Local site address" });
  const open = panel.getByRole("button", { name: "Open", exact: true });
  for (const value of [origin, "http://example.invalid:3000", "http://0.0.0.0:3000", "http://localhost", "https://localhost:3000"]) {
    await address.fill(value); await open.click();
    await panel.getByRole("alert").waitFor();
    assert.equal(await panel.locator(".site-preview-frame").count(), 0);
  }
  await address.fill(siteOrigin + "/preview"); await open.click();
  const wrapper = panel.locator(".site-preview-frame");
  const inner = wrapper.contentFrame().locator("iframe");
  assert.equal(await wrapper.getAttribute("sandbox"), "allow-scripts allow-forms");
  await inner.contentFrame().getByRole("heading", { name: "Local development site" }).waitFor();
  assert.match((await wrapper.getAttribute("src"))!, /^\/api\/site-preview\?url=/);
  assert.equal(await panel.getByText("Local addresses open a server on this device").count(), 0);
  const siteProbe = inner.contentFrame().locator("#probe");
  await siteProbe.filter({ hasText: '"api":"blocked"' }).waitFor();
  assert.deepEqual(JSON.parse((await siteProbe.textContent())!), blocked);
  assert.equal(foreignCookie, false);
  const popupEvent = context.waitForEvent("page");
  await panel.getByRole("button", { name: "Open in a new tab" }).click();
  const popup = await popupEvent;
  try {
    await popup.frameLocator("iframe").frameLocator("iframe").getByRole("heading", { name: "Local development site" }).waitFor();
    const popupProbe = popup.frameLocator("iframe").frameLocator("iframe").locator("#probe");
    await popupProbe.filter({ hasText: '"api":"blocked"' }).waitFor();
    assert.deepEqual(JSON.parse((await popupProbe.textContent())!), blocked);
    assert.equal(await popup.evaluate(() => window.opener), null);
    assert.equal(foreignCookie, false);
  } finally { await popup.close(); }
  assert.equal(page.url(), appAddress);
  assert.ok(!(await page.evaluate(() => JSON.stringify(history.state) ?? "")).includes(siteOrigin));
  assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes(siteOrigin));
  const beforeRefresh = siteRequests;
  await panel.getByRole("button", { name: "Refresh" }).click();
  await inner.contentFrame().getByRole("heading", { name: "Local development site" }).waitFor();
  assert.ok(siteRequests > beforeRefresh);
  await address.fill(`http://[::1]:${siteV6.port}/`); await open.click();
  await inner.contentFrame().getByRole("heading", { name: "IPv6-only development site" }).waitFor();
  await panel.getByText("IPv6 previews use localhost for browser security policy compatibility.").waitFor();
  await address.fill(siteV6Origin + "/"); await open.click();
  await inner.contentFrame().getByRole("heading", { name: "IPv6-only development site" }).waitFor();
  await address.fill(siteOrigin + "/preview"); await open.click();
  await inner.contentFrame().getByRole("heading", { name: "Local development site" }).waitFor();
  console.log("PASS local site validation, IPv6-only server via localhost, refresh, new tab and isolation (including Strict cookie)");
  await panel.getByRole("button", { name: "Harness", exact: true }).click();

  await page.setViewportSize({ width: 410, height: 820 });
  await page.waitForFunction(() => document.querySelector("#right-side-panel")?.getBoundingClientRect().width === window.innerWidth);
  assert.equal(await page.locator(".pane-column").getAttribute("inert"), "");
  assert.equal(await grab.count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 410);
  await panel.getByText(".codex", { exact: true }).click();
  await panel.getByText("skills", { exact: true }).click();
  await panel.getByText("payment-checks", { exact: true }).click();
  for (const key of ["PageUp", "PageDown"]) {
    assert.equal(await page.evaluate((key) => document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })), key), true);
  }
  await panel.getByRole("button", { name: "Site", exact: true }).click();
  await inner.contentFrame().getByRole("heading", { name: "Local development site" }).waitFor();
  if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, "narrow.png") });
  await panel.getByRole("button", { name: "Harness", exact: true }).click();
  await panel.getByRole("button", { name: "AGENTS.md", exact: true }).click();
  await panel.getByText("Project instructions", { exact: true }).waitFor();
  await panel.getByRole("button", { name: "Close side panel" }).click();
  await panel.waitFor({ state: "detached" });
  assert.equal(await page.locator(".pane-column").getAttribute("inert"), null);
  const composer = page.locator(".composer-text").first();
  await composer.focus();
  await page.keyboard.press("ControlOrMeta+Shift+Y");
  await panel.waitFor();
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });
  assert.equal(await composer.evaluate((element) => document.activeElement === element), true);
  await toggle.click();
  await panel.waitFor();
  await panel.getByRole("button", { name: "Close side panel" }).click();
  await panel.waitFor({ state: "detached" });
  assert.equal(await composer.evaluate((element) => document.activeElement === element), true);
  assert.deepEqual(errors, []);
  console.log("PASS full-width narrow panel; easy close and shortcut");

  // Plain HTTP off loopback: the browser sends no Fetch Metadata, so the referrer is all there is.
  const lanOrigin = `http://tw.test:${server.port}`;
  const lan = await browser.newContext({ viewport: { width: 1600, height: 900 }, serviceWorkers: "block" });
  await lan.route("**/*", (route) => (route.request().url().startsWith(lanOrigin + "/") || route.request().url().startsWith(siteOrigin + "/")) ? route.continue() : route.abort());
  await lan.addInitScript(() => {
    if (window === window.top && !localStorage.getItem("herdr-web-ui:settings")) localStorage.setItem("herdr-web-ui:settings", JSON.stringify({ language: "en" }));
  });
  const phone = await lan.newPage();
  await phone.goto(lanOrigin);
  await phone.locator(".conn-live").waitFor({ state: "attached" });
  await phone.getByRole("button", { name: "Toggle side panel" }).click();
  const side = phone.locator("#right-side-panel");
  await side.getByRole("button", { name: "Harness", exact: true }).click();
  await side.getByText(".codex", { exact: true }).click();
  await side.getByRole("button", { name: "preview.html", exact: true }).click();
  await side.locator("iframe.file-viewer-page").contentFrame().getByRole("heading", { name: "Checkout overview" }).waitFor();
  await navigationsStayHome(phone, side);
  await side.getByRole("button", { name: "Site", exact: true }).click();
  await side.getByText("Local addresses open a server on this device, the one you are viewing from.").waitFor();
  await side.getByRole("textbox", { name: "Local site address" }).fill(siteOrigin + "/preview");
  await side.getByRole("button", { name: "Open", exact: true }).click();
  await side.locator(".site-preview-frame").contentFrame().locator("iframe").contentFrame().getByRole("heading", { name: "Local development site" }).waitFor();
  const lanPopupEvent = lan.waitForEvent("page");
  await side.getByRole("button", { name: "Open in a new tab" }).click();
  const lanPopup = await lanPopupEvent;
  await lanPopup.frameLocator("iframe").frameLocator("iframe").getByRole("heading", { name: "Local development site" }).waitFor();
  assert.equal(await lanPopup.evaluate(() => window.opener), null);
  assert.deepEqual(leaks, []);
  console.log("PASS plain HTTP off loopback: site tab, new tab, device notice, and the same HTML navigations refused");
} finally {
  await browser?.close();
  siteV6?.stop(true);
  siteServer?.stop(true);
  server?.stop(true);
  rmSync(app, { recursive: true, force: true });
}
