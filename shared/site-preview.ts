const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** Require an explicit decimal port and literal loopback host before URL normalization. */
export function sitePreviewUrl(input: string, appOrigin: string): URL | null {
  const value = input.trim();
  const address = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):([0-9]{1,5})(?=[/?#]|$)/i.exec(value);
  if (!address || /[\\\x00-\x20\x7f]/.test(value) || Number(address[2]) < 1 || Number(address[2]) > 65535) return null;
  let url: URL, app: URL;
  try { url = new URL(value); app = new URL(appOrigin); } catch { return null; }
  if (url.protocol !== "http:" || url.username || url.password || !LOOPBACK.has(url.hostname)) return null;
  // Reject aliases of the app's loopback listener too, including its other protocol.
  const port = url.port || "80";
  const appPort = app.port || (app.protocol === "https:" ? "443" : "80");
  if (LOOPBACK.has(app.hostname) && port === appPort) return null;
  return url;
}

/** CSP host sources do not support IPv6 literals. Use the browser's loopback localhost
 * resolution for an IPv6 entry while retaining the original address in the input. */
export function siteFrameUrl(url: URL): URL {
  const frame = new URL(url.href);
  if (frame.hostname === "[::1]") frame.hostname = "localhost";
  return frame;
}

/** A scriptless, opaque outer frame keeps the app's cookies out of the initial site navigation. */
export function sitePreviewDocument(site: URL): string {
  const url = siteFrameUrl(site);
  const href = url.href.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; frame-src ${url.origin}; base-uri 'none'; form-action 'none'"><style>html,body,iframe{width:100%;height:100%;margin:0;border:0;display:block}</style></head><body><iframe title="Site" src="${href}" sandbox="allow-scripts allow-forms" credentialless referrerpolicy="no-referrer"></iframe></body></html>`;
}
