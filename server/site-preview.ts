import { siteFrameUrl, sitePreviewDocument, sitePreviewUrl } from "../shared/site-preview.ts";
import { badRequest } from "./http.ts";
import { sameOrigin } from "./machine-security.ts";

/**
 * Whether the app's own document asked for the wrapper, which normal mode serves without a ticket.
 * The shell allows same-origin frames, so a sandboxed HTML page can navigate itself here and reach
 * any loopback port through the wrapper. Its origin is opaque: the browser calls that cross-site,
 * or, on plain HTTP off loopback where no Fetch Metadata is sent, gives it no referrer at all.
 */
export function sitePreviewFromApp(request: Request): boolean {
  if (!sameOrigin(request)) return false;
  const site = request.headers.get("sec-fetch-site");
  if (site !== null) return site === "same-origin";
  try {
    const from = new URL(request.headers.get("referer") ?? "");
    return from.host === new URL(request.url).host && !from.pathname.startsWith("/api/");
  } catch { return false; }
}

/** An opaque wrapper also isolates the initial navigation from the app's Strict cookies.
 * The nested site has its own sandbox and can never acquire the app's origin on a redirect. */
export function sitePreviewResponse(input: string, origin: string): Response {
  const url = sitePreviewUrl(input, origin);
  if (!url) return badRequest("invalid_site", "An explicit loopback HTTP port other than this app is required");
  return new Response(sitePreviewDocument(url), { headers: {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": `sandbox allow-scripts allow-forms; default-src 'none'; style-src 'unsafe-inline'; frame-src ${siteFrameUrl(url).origin}; frame-ancestors 'self'; base-uri 'none'; form-action 'none'`,
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "permissions-policy": "camera=(), microphone=(), geolocation=()",
  } });
}
