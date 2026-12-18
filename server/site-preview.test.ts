import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createServer } from "./index.ts";
import { CONTENT_SECURITY_POLICY } from "./static.ts";

const root = mkdtempSync(join(tmpdir(), "herdr-site-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("the site preview wrapper without a company session", () => {
  let server: ReturnType<typeof createServer>;
  let base: string;
  beforeAll(() => {
    server = createServer({ port: 0, stateDir: root });
    base = `http://127.0.0.1:${server.port}`;
  });
  afterAll(() => server.stop());

  const site = "http://127.0.0.1:3999/app";
  const wrapper = (headers: Record<string, string>, url = site, path = "/api/site-preview") =>
    fetch(`${base}${path}?${new URLSearchParams({ url })}`, { headers });

  it("leaves the shell framing only itself", () => {
    expect(CONTENT_SECURITY_POLICY).toContain("frame-src 'self';");
    expect(CONTENT_SECURITY_POLICY).not.toContain("http:");
  });

  it("answers the app's own frame, allowing the one checked origin", async () => {
    // a browser with Fetch Metadata, then plain HTTP off loopback where only the referrer is sent
    const fromApp: Record<string, string>[] = [{ "sec-fetch-site": "same-origin" }, { referer: `${base}/?pane=w1%3Ap1` }];
    for (const headers of fromApp) {
      const response = await wrapper(headers);
      expect(response.status).toBe(200);
      const policy = response.headers.get("content-security-policy")!;
      expect(policy).toContain("frame-src http://127.0.0.1:3999;");
      expect(policy).toStartWith("sandbox allow-scripts allow-forms;");
      expect(policy).not.toContain("allow-same-origin");
    }
  });

  it("refuses what a sandboxed HTML page sends by navigating itself here", async () => {
    const refused: Record<string, string>[] = [
      { "sec-fetch-site": "cross-site" },
      // an opaque origin sends no referrer over plain HTTP, whatever policy the page asks for
      {},
      // nor would one naming the rendered page itself be the app's
      { referer: `${base}/api/fs/file?path=page.html&render=1` },
      { referer: "http://127.0.0.1:1/" },
      { "sec-fetch-site": "cross-site", referer: `${base}/` },
      { "sec-fetch-site": "same-site", referer: `${base}/` },
      { "sec-fetch-site": "none" },
    ];
    for (const headers of refused) expect([headers, (await wrapper(headers)).status]).toEqual([headers, 403]);
  });

  it("checks the address, has no setting to write and no remote-PC route", async () => {
    const app = { "sec-fetch-site": "same-origin" };
    expect((await wrapper(app, "http://example.invalid:3000")).status).toBe(400);
    expect((await wrapper(app, `${base}/`)).status).toBe(400);
    expect((await fetch(`${base}/api/site-preview`, { method: "POST", headers: { origin: base } })).status).toBe(400);
    for (const id of ["local", "elsewhere"]) expect((await wrapper(app, site, `/api/machines/${id}/site-preview`)).status).not.toBe(200);
  });
});
