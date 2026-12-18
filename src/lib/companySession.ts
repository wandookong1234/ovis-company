import { localOnly } from "./localOnly.ts";

const SESSION_KEY = "ovis-company-session";
const DRAFT_PREFIX = "ovis-company-draft:";
// The dedicated company origin keeps no persistent application keys.
const companyLocalStorageKeys: ReadonlySet<string> = new Set();

function cleanCompanyLocalStorage(): void {
  const storage = window.localStorage;
  for (const key of Object.keys(storage)) if (!companyLocalStorageKeys.has(key)) storage.removeItem(key);
}

export function browserStorage(): Storage {
  return localOnly() ? window.sessionStorage : window.localStorage;
}

export function companySession(): string | null {
  try { return window.sessionStorage.getItem(SESSION_KEY); } catch { return null; }
}

export function saveCompanySession(value: string): void {
  window.sessionStorage.setItem(SESSION_KEY, value);
}

export function clearCompanySession(): void {
  try { window.sessionStorage.clear(); } catch { /* browser storage is unavailable */ }
  try { cleanCompanyLocalStorage(); } catch { /* browser storage is unavailable */ }
}

export function draftStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> {
  if (!localOnly()) return browserStorage();
  return {
    getItem: (key) => window.sessionStorage.getItem(DRAFT_PREFIX + key),
    setItem: (key, value) => window.sessionStorage.setItem(DRAFT_PREFIX + key, value),
    removeItem: (key) => window.sessionStorage.removeItem(DRAFT_PREFIX + key),
  };
}

/** Abort sign-in when an old worker controlled this document, including after unregister(). */
export async function prepareCompanyBrowser(): Promise<boolean> {
  try {
    cleanCompanyLocalStorage();
    const worker = navigator.serviceWorker;
    const controlled = !!worker?.controller;
    if (worker) for (const registration of await worker.getRegistrations()) await registration.unregister();
    if ("caches" in window) for (const name of await caches.keys()) await caches.delete(name);
    if (!controlled && !worker?.controller) return true;
  } catch { /* storage could not be cleaned */ }
  clearCompanySession();
  return false;
}

/** Keep credentials on this app's exact origin and out of redirected requests. */
export async function appFetch(input: string, init?: RequestInit): Promise<Response> {
  if (!localOnly()) return fetch(input, init);
  const url = new URL(input, window.location.href);
  if (url.origin !== window.location.origin) throw new Error("Company requests must stay on this origin");
  const headers = new Headers(init?.headers);
  const session = companySession();
  if (session) headers.set("authorization", `Bearer ${session}`);
  const response = await fetch(url, { ...init, headers, credentials: "omit", redirect: "error" });
  if (response.status === 401 && url.pathname !== "/api/auth" && session && companySession() === session) clearCompanySession();
  return response;
}

export function machineEvents(receive: (data: string) => void): () => void {
  if (!localOnly()) {
    const events = new EventSource("/api/machines/events");
    events.onmessage = (event) => receive(event.data);
    return () => events.close();
  }
  const controller = new AbortController();
  void (async () => {
    while (!controller.signal.aborted && companySession()) {
      try {
        const response = await appFetch("/api/machines/events", { signal: controller.signal });
        if (response.status === 401) return;
        if (response.ok && response.body) {
          const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
          let buffer = "";
          try {
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              buffer += value;
              const events = buffer.split("\n\n");
              buffer = events.pop()!;
              for (const event of events) if (event.startsWith("data: ")) receive(event.slice(6));
            }
          } finally { reader.releaseLock(); }
        }
      } catch { /* detached stream reconnects while the session is active */ }
      // fixed wait: bound the retry rate when an SSE connection immediately fails
      if (!controller.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  })();
  return () => controller.abort();
}

export function protectedResource(path: string | null): path is string {
  return localOnly() && !!path && /^\/api\/(?:fs\/file|pane\/conversation\/image|site-preview)\?/.test(path);
}

export async function ticketUrl(path: string, signal?: AbortSignal, media = false): Promise<string> {
  const response = await appFetch("/api/auth/ticket", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(media ? { path, media } : { path }), signal,
  });
  if (!response.ok) throw new Error("Could not authorize this file");
  return (await response.json() as { url: string }).url;
}
