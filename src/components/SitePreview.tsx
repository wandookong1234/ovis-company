import { useState } from "react";
import { ExternalLink, RefreshCw } from "lucide-react";
import { sitePreviewUrl } from "../../shared/site-preview.ts";
import { useT } from "../lib/i18n.ts";
import { localOnly } from "../lib/localOnly.ts";
import { isLoopbackHost } from "../lib/phone.ts";
import { useResourceUrl } from "./CompanyResource.tsx";

const previewWindows = new Set<Window>();

export function closeSitePreviewWindows(): void {
  for (const preview of previewWindows) if (!preview.closed) preview.close();
  previewWindows.clear();
}

/** The server's wrapper around the site: its answer alone allows that one loopback origin to be framed. */
function wrapperPath(site: string, refresh: number): string {
  return `/api/site-preview?${new URLSearchParams({ url: site, refresh: String(refresh) })}`;
}

function openSiteWindow(path: string, title: string): boolean {
  for (const preview of previewWindows) if (preview.closed) previewWindows.delete(preview);
  const preview = window.open("about:blank", "_blank");
  if (!preview) return false;
  preview.opener = null;
  // gives the blank window this document's URL: over plain HTTP the server knows the app by its referrer
  preview.document.open();
  preview.document.close();
  preview.document.title = title;
  const frame = preview.document.createElement("iframe");
  frame.title = title;
  frame.setAttribute("sandbox", "allow-scripts allow-forms");
  frame.referrerPolicy = "same-origin";
  frame.src = new URL(path, window.location.origin).href;
  frame.style.cssText = "display:block;width:100vw;height:100vh;border:0";
  preview.document.body.style.margin = "0";
  preview.document.body.replaceChildren(frame);
  previewWindows.add(preview);
  return true;
}

export function SitePreview() {
  const t = useT();
  const [address, setAddress] = useState("");
  const [site, setSite] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [invalid, setInvalid] = useState(false);
  const [popupBlocked, setPopupBlocked] = useState(false);
  const company = localOnly();
  const url = site === null ? null : sitePreviewUrl(site, window.location.origin);
  const path = site === null ? null : wrapperPath(site, refresh);
  const frameUrl = useResourceUrl(path);
  return <div className="site-preview">
    <form className="site-preview-controls" onSubmit={(event) => {
      event.preventDefault();
      if (!sitePreviewUrl(address, window.location.origin)) { setInvalid(true); return; }
      setInvalid(false);
      setPopupBlocked(false);
      setSite(address.trim());
      setRefresh((value) => value + 1);
    }}>
      <input className="input" type="text" inputMode="url" autoComplete="off" spellCheck={false} aria-label={t("Local site address")}
        placeholder="http://127.0.0.1:3000" value={address} onChange={(event) => { setAddress(event.target.value); setInvalid(false); }} />
      <button className="btn" type="submit">{t("Open")}</button>
      <button className="icon-button" type="button" disabled={!site} aria-label={t("Refresh")} title={t("Refresh")} onClick={() => setRefresh((value) => value + 1)}><RefreshCw aria-hidden="true" /></button>
      {!company && path && <button className="icon-button" type="button" onClick={() => setPopupBlocked(!openSiteWindow(path, t("Site preview")))} aria-label={t("Open in a new tab")} title={t("Open in a new tab")}><ExternalLink aria-hidden="true" /></button>}
    </form>
    {!isLoopbackHost(window.location.hostname) && <p className="side-panel-note">{t("Local addresses open a server on this device, the one you are viewing from.")}</p>}
    {url?.hostname === "[::1]" && <p className="side-panel-note">{t("IPv6 previews use localhost for browser security policy compatibility.")}</p>}
    {popupBlocked && <p className="side-panel-note" role="alert">{t("The browser blocked the new preview window.")}</p>}
    {invalid && <p className="side-panel-note" role="alert">{t("Enter a loopback HTTP address with a port other than this app.")}</p>}
    {url === null ? <p className="side-panel-note">{t("Enter a local development server address.")}</p>
      : frameUrl && <iframe key={refresh} className="site-preview-frame" src={frameUrl} title={t("Site preview")} sandbox="allow-scripts allow-forms" referrerPolicy={company ? "no-referrer" : "same-origin"} />}
  </div>;
}
