import { expect, test } from "bun:test";
import { join } from "node:path";
import { browserStorage, clearCompanySession, companySession, draftStorage, prepareCompanyBrowser, saveCompanySession } from "./companySession.ts";
import { RecentDirectoryStore } from "./recent-directories.ts";

function storage(): Storage {
  const data = Object.create(null);
  return Object.defineProperties(data, {
    getItem: { value: (key: string) => data[key] ?? null },
    setItem: { value: (key: string, value: string) => { data[key] = value; } },
    removeItem: { value: (key: string) => { delete data[key]; } },
    clear: { value: () => { for (const key of Object.keys(data)) delete data[key]; } },
  });
}

test("the company origin has an empty localStorage key allowlist on start and logout", async () => {
  const localStorage = storage();
  const sessionStorage = storage();
  const names = ["window", "document"] as const;
  const descriptors = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage, sessionStorage } });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { querySelector: () => ({}) } });
  try {
    const draftKey = "herdr-web-ui:terminal-draft:fixture";
    const legacy = [draftKey, "herdr-web-ui:recent-directories:local", "herdr-web-ui:selection", "unknown-key"];
    for (const key of legacy) localStorage.setItem(key, "old fixture");
    expect(await prepareCompanyBrowser()).toBe(true);
    expect(Object.keys(localStorage)).toEqual([]);
    expect(draftStorage().getItem(draftKey)).toBeNull();
    saveCompanySession("fixture-session");
    draftStorage().setItem(draftKey, "new fixture");
    new RecentDirectoryStore().remember("local", ["/fixture"]);
    browserStorage().setItem("herdr-web-ui:selection", "pane-1");
    expect(Object.keys(localStorage)).toEqual([]);
    expect(draftStorage().getItem(draftKey)).toBe("new fixture");
    expect(new RecentDirectoryStore().read("local")).toEqual(["/fixture"]);

    for (const key of legacy) localStorage.setItem(key, "stale fixture");
    clearCompanySession();
    expect(Object.keys(localStorage)).toEqual([]);
    expect(Object.keys(sessionStorage)).toEqual([]);
    expect(companySession()).toBeNull();
    expect(draftStorage().getItem(draftKey)).toBeNull();
    expect(new RecentDirectoryStore().read("local")).toEqual([]);
  } finally {
    for (const [index, name] of names.entries()) {
      const descriptor = descriptors[index];
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});

test("production browser code accesses localStorage only through the company storage policy", async () => {
  const src = join(import.meta.dir, "..");
  for (const file of new Bun.Glob("**/*.{ts,tsx}").scanSync({ cwd: src })) {
    if (file.includes(".test.") || file === "lib/companySession.ts" || file.endsWith(".d.ts")) continue;
    const source = await Bun.file(join(src, file)).text();
    expect(source, file).not.toMatch(/\.\s*localStorage\b|\[\s*["']localStorage["']|\blocalStorage\s*\?*\./);
  }
});
