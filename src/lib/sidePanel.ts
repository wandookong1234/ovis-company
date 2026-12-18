import { browserStorage } from "./companySession.ts";

export type SidePanelTab = "preview" | "harness" | "site";
export interface SidePanelPreference {
  open: boolean;
  tab: SidePanelTab;
  width: number;
}

const KEY = "herdr-web-ui:side-panel";
export const SIDE_PANEL_NARROW = "(max-width: 1200px)";
export const SIDE_PANEL_MIN = 300;
export const SIDE_PANEL_MAX = 650;
export const SIDE_PANEL_DEFAULT: SidePanelPreference = { open: false, tab: "preview", width: 400 };

export function clampSidePanelWidth(width: number, max = SIDE_PANEL_MAX): number {
  return Math.max(SIDE_PANEL_MIN, Math.min(max, Math.round(width)));
}

export function storedSidePanel(): SidePanelPreference {
  try {
    const value = JSON.parse(browserStorage().getItem(KEY) ?? "null");
    return {
      open: value?.open === true,
      tab: value?.tab === "harness" || value?.tab === "site" ? value.tab : "preview",
      width: typeof value?.width === "number" && Number.isFinite(value.width) ? clampSidePanelWidth(value.width) : SIDE_PANEL_DEFAULT.width,
    };
  } catch { return SIDE_PANEL_DEFAULT; }
}

export function storeSidePanel(value: SidePanelPreference): void {
  try { browserStorage().setItem(KEY, JSON.stringify(value)); } catch { /* private mode */ }
}
