export function localOnly(): boolean {
  return typeof document !== "undefined" && typeof document.querySelector === "function" && document.querySelector('meta[name="herdr-local-only"][content="1"]') !== null;
}

export function externalHref(href: string): string | undefined {
  return localOnly() ? undefined : href;
}
