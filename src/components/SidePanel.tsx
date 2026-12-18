import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { FileText, Folder, RefreshCw, X } from "lucide-react";
import type { HarnessListing } from "../../shared/protocol.ts";
import { SitePreview } from "./SitePreview.tsx";
import { useSettings } from "../lib/settings.ts";
import { localOnly } from "../lib/localOnly.ts";
import { fetchHarness } from "../lib/api.ts";
import { useT } from "../lib/i18n.ts";
import { clampSidePanelWidth, SIDE_PANEL_DEFAULT, SIDE_PANEL_MIN, type SidePanelPreference, type SidePanelTab } from "../lib/sidePanel.ts";
import "./SidePanel.css";

interface TreeFolder {
  folders: Map<string, TreeFolder>;
  files: { name: string; path: string }[];
}

function harnessTree(files: HarnessListing["files"]): TreeFolder {
  const root: TreeFolder = { folders: new Map(), files: [] };
  for (const file of files) {
    const parts = file.relative.split("/");
    const name = parts.pop()!;
    let folder = root;
    for (const part of parts) {
      let child = folder.folders.get(part);
      if (!child) {
        child = { folders: new Map(), files: [] };
        folder.folders.set(part, child);
      }
      folder = child;
    }
    folder.files.push({ name, path: file.path });
  }
  return root;
}

function HarnessTree({ folder, onOpen }: { folder: TreeFolder; onOpen: (path: string) => void }) {
  return <ul className="harness-tree">
    {[...folder.folders].map(([name, child]) => <li key={name}>
      <details>
        <summary title={name}><Folder aria-hidden="true" /> <span>{name}</span></summary>
        <HarnessTree folder={child} onOpen={onOpen} />
      </details>
    </li>)}
    {folder.files.map((file) => <li key={file.path}>
      <button type="button" title={file.path} onClick={() => onOpen(file.path)}><FileText aria-hidden="true" /><span>{file.name}</span></button>
    </li>)}
  </ul>;
}

function HarnessFiles({ paneId, machineId, cwd, onOpen }: { paneId: string; machineId: string; cwd: string | null; onOpen: (path: string) => void }) {
  const t = useT();
  const [listing, setListing] = useState<HarnessListing | null>(null);
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const last = useRef<{ root: string; refresh: number } | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    const forced = refresh !== (last.current?.refresh ?? 0);
    // Windows paths may change spelling without changing the checkout.
    const normalize = (path: string) => {
      const slashes = path.replaceAll("\\", "/").replace(/\/$/, "");
      return /^[a-z]:\//i.test(slashes) ? slashes.toLowerCase() : slashes;
    };
    const root = last.current && normalize(last.current.root);
    const current = cwd && normalize(cwd);
    const sameRoot = root && (current === root || current?.startsWith(root + "/"));
    const load = () => {
      setFailed(false);
      void fetchHarness(paneId, machineId, abort.signal, forced).then((result) => {
        if (!abort.signal.aborted) { last.current = { root: result.root, refresh }; setListing(result); }
      }, () => {
        if (!abort.signal.aborted) { setListing(null); setFailed(true); }
      });
    };
    // A cwd move inside the known root can reuse its display briefly; coalesce rapid cd events.
    const timer = sameRoot && !forced ? setTimeout(load, 300) : undefined;
    if (timer === undefined) { setListing(null); load(); }
    return () => { abort.abort(); clearTimeout(timer); };
  }, [paneId, machineId, cwd, refresh]);
  const tree = useMemo(() => listing && harnessTree(listing.files), [listing]);
  return <div className="harness-files">
    <div className="harness-root">
      <span title={listing?.root}>{listing?.root}</span>
      <button type="button" className="icon-button" aria-label={t("Refresh")} title={t("Refresh")} onClick={() => setRefresh((value) => value + 1)}><RefreshCw aria-hidden="true" /></button>
    </div>
    {failed ? <p className="side-panel-note" role="alert">{t("Harness files could not be listed.")}</p>
      : listing === null ? <p className="side-panel-note" role="status">{t("Opening…")}</p>
      : listing.files.length === 0 ? <p className="side-panel-note">{t("No harness files found.")}</p>
      : tree !== null && <HarnessTree folder={tree} onOpen={onOpen} />}
    {listing?.truncated && <p className="side-panel-note" role="status">{t("Only part of the harness files is listed.")}</p>}
  </div>;
}

interface Props {
  preference: SidePanelPreference;
  narrow: boolean;
  paneId: string | null;
  machineId: string;
  cwd: string | null;
  rootHint: string | null;
  preview: ReactNode;
  onTab: (tab: SidePanelTab) => void;
  onWidth: (width: number) => void;
  onClose: () => void;
  onOpen: (path: string) => void;
}

export function SidePanel({ preference, narrow, paneId, machineId, cwd, rootHint, preview, onTab, onWidth, onClose, onOpen }: Props) {
  const t = useT();
  const { settings } = useSettings();
  const siteEnabled = !localOnly() || settings.companySitePreview;
  const tab = preference.tab === "site" && !siteEnabled ? "preview" : preference.tab;
  const panel = useRef<HTMLElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const [measured, setMeasured] = useState(preference.width);
  const maxWidth = (): number => {
    const body = panel.current?.parentElement;
    const available = body?.clientWidth ?? window.innerWidth;
    const sidebar = body?.querySelector(".sidebar")?.getBoundingClientRect().width ?? 0;
    // Leave room for the chat beside the panel.
    return clampSidePanelWidth(available - sidebar - 360);
  };

  useEffect(() => {
    const element = panel.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setMeasured(Math.round(element.getBoundingClientRect().width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (narrow && !document.querySelector('[aria-modal="true"]')) close.current?.focus({ preventScroll: true });
  }, [narrow]);

  return <aside id="right-side-panel" ref={panel} className="side-panel" aria-label={t("Side panel")}
    style={{ "--side-panel-width": `${preference.width}px` } as CSSProperties}>
    {!narrow && <div className="side-panel-resizer" role="separator" tabIndex={0} aria-orientation="vertical"
      aria-label={t("Resize side panel")} aria-valuemin={SIDE_PANEL_MIN} aria-valuemax={maxWidth()} aria-valuenow={measured}
      title={t("Drag to resize · double-click to reset")}
      onPointerDown={(event) => {
        if (event.button !== 0 || !panel.current) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, width: panel.current.getBoundingClientRect().width };
      }}
      onPointerMove={(event) => {
        if (drag.current) onWidth(clampSidePanelWidth(drag.current.width + drag.current.x - event.clientX, maxWidth()));
      }}
      onLostPointerCapture={() => { drag.current = null; }}
      onDoubleClick={() => onWidth(SIDE_PANEL_DEFAULT.width)}
      onKeyDown={(event) => {
        const width = panel.current?.getBoundingClientRect().width ?? preference.width;
        const next = event.key === "ArrowLeft" ? width + 16 : event.key === "ArrowRight" ? width - 16 : event.key === "Home" ? SIDE_PANEL_MIN : event.key === "End" ? maxWidth() : null;
        if (next === null) return;
        event.preventDefault();
        onWidth(clampSidePanelWidth(next, maxWidth()));
      }} />}
    <header className="side-panel-header">
      <div className="segmented" role="group" aria-label={t("Side panel")}>
        <button type="button" aria-pressed={tab === "preview"} onClick={() => onTab("preview")}>{t("Preview")}</button>
        <button type="button" aria-pressed={tab === "harness"} onClick={() => onTab("harness")}>{t("Harness")}</button>
        {siteEnabled && <button type="button" aria-pressed={tab === "site"} onClick={() => onTab("site")}>{t("Site")}</button>}
      </div>
      <button ref={close} type="button" className="icon-button" aria-label={t("Close side panel")} title={t("Close side panel")} onClick={onClose}><X aria-hidden="true" /></button>
    </header>
    {tab === "site" ? null : tab === "preview" ? preview ?? <p className="side-panel-note">{t("Open a file from chat or Harness.")}</p>
      : paneId === null ? <p className="side-panel-note">{t("Select a pane to list its harness files.")}</p>
      : <HarnessFiles key={JSON.stringify([machineId, paneId, rootHint])} paneId={paneId} machineId={machineId} cwd={cwd} onOpen={onOpen} />}
    {siteEnabled && <div className="site-preview-slot" hidden={tab !== "site"}><SitePreview /></div>}
  </aside>;
}
