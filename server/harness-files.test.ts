import { afterEach, expect, test, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as os from "node:os";
import { dirname, join } from "node:path";
import { configRootKey, harnessFiles } from "./harness-files.ts";

const fixtures: string[] = [];
function fixture() {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), "tw-harness-")));
  fixtures.push(parent);
  const root = join(parent, "repo");
  const cwd = join(root, "src", "feature");
  mkdirSync(cwd, { recursive: true });
  return { parent, root, cwd };
}
function file(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "fixture");
}
afterEach(() => {
  for (const parent of fixtures.splice(0)) rmSync(parent, { recursive: true, force: true });
});

test("lists ancestor instructions only up to the nearest repository and local harness files", () => {
  const { parent, root, cwd } = fixture();
  // A worktree's .git marker is a regular file.
  file(join(root, ".git"));
  file(join(parent, "AGENTS.md"));
  file(join(root, "AGENTS.md"));
  file(join(root, "src", "CLAUDE.local.md"));
  file(join(cwd, "GEMINI.md"));
  file(join(root, "other", "CLAUDE.md"));
  for (const folder of [".claude", ".codex", ".agents", ".gemini", ".opencode", "shared/harness"]) {
    file(join(root, folder, "config.md"));
  }
  file(join(root, "skills", "example", "SKILL.md"));
  file(join(root, "node_modules", "package", "SKILL.md"));
  const result = harnessFiles(cwd)!;
  expect(result.root).toBe(root);
  expect(result.files.map((entry) => entry.relative).sort()).toEqual([
    ".agents/config.md", ".claude/config.md", ".codex/config.md", ".gemini/config.md",
    ".opencode/config.md", "AGENTS.md", "shared/harness/config.md", "skills/example/SKILL.md",
    "src/CLAUDE.local.md", "src/feature/GEMINI.md",
  ].sort());
  expect(result.truncated).toBe(false);
});

test("without a repository only the pane folder is searched", () => {
  const { parent, root, cwd } = fixture();
  file(join(parent, "CLAUDE.md"));
  file(join(root, "AGENTS.md"));
  file(join(cwd, "AGENTS.md"));
  file(join(cwd, ".claude", "settings.json"));
  expect(harnessFiles(cwd)?.files.map((entry) => entry.relative).sort()).toEqual([".claude/settings.json", "AGENTS.md"]);
  expect(harnessFiles(join(cwd, "missing"))).toBeNull();
  expect(harnessFiles("relative")).toBeNull();
});

test.skipIf(process.platform === "win32")("does not follow symlinks to instructions, configuration, skills or cwd", () => {
  const { parent, root, cwd } = fixture();
  mkdirSync(join(root, ".git"));
  file(join(parent, "outside", "SKILL.md"));
  file(join(parent, "outside", "harness", "config.md"));
  symlinkSync(join(parent, "outside"), join(root, ".claude"), "dir");
  symlinkSync(join(parent, "outside"), join(root, "skills"), "dir");
  symlinkSync(join(parent, "outside"), join(root, "shared"), "dir");
  symlinkSync(join(parent, "outside", "SKILL.md"), join(cwd, "AGENTS.md"));
  file(join(root, ".git", "SKILL.md"));
  expect(harnessFiles(cwd)?.files).toEqual([]);
  expect(harnessFiles(join(root, "skills"))).toBeNull();
});

test("does not inventory global user settings even when the repository is the home folder", () => {
  const { root, cwd } = fixture();
  mkdirSync(join(root, ".git"));
  file(join(root, ".codex", "skills", "SKILL.md"));
  file(join(root, ".config", "opencode", "SKILL.md"));
  file(join(root, "skills", "SKILL.md"));
  file(join(root, "AGENTS.md"));
  const home = spyOn(os, "homedir").mockReturnValue(root);
  try {
    expect(harnessFiles(cwd)?.files.map((entry) => entry.relative).sort()).toEqual(["AGENTS.md", "skills/SKILL.md"]);
    expect(harnessFiles(join(root, ".codex"))).toBeNull();
  } finally { home.mockRestore(); }
});

test("omits credential file names and secret directories", () => {
  const { root, cwd } = fixture();
  mkdirSync(join(root, ".git"));
  for (const name of [".env", ".env.production", "development.env", "AUTH.JSON", "auth.json.bak", "my-credentials.yaml", "server.key", "secrets", "client.pem", "access_token.json", "oauth_creds.json", "my-creds.txt", "oauth.json", "settings.local.json", "history.jsonl", "cache.sqlite", "cache.sqlite-wal", "cache.db"]) {
    file(name === "secrets" ? join(root, ".codex", name, "nested.md") : join(root, ".codex", name));
  }
  file(join(root, ".codex", "config.toml"));
  file(join(root, ".codex", ".secrets", "nested.md"));
  file(join(root, ".codex", "tokens", "guide.md"));
  file(join(root, "password-reset", "SKILL.md"));
  file(join(root, "password-reset", "AGENTS.md"));
  file(join(root, "tokens", "SKILL.md"));
  expect(harnessFiles(cwd)?.files.map((entry) => entry.relative)).toEqual([".codex/config.toml", ".codex/tokens/guide.md", "password-reset/SKILL.md", "tokens/SKILL.md"]);
  expect(harnessFiles(join(root, "password-reset"))?.files.map((entry) => entry.relative)).toContain("password-reset/AGENTS.md");
});

test("bounded result and recursion", () => {
  const { root, cwd } = fixture();
  mkdirSync(join(root, ".git"));
  for (let i = 0; i < 510; i++) file(join(root, ".agents", `file-${i}.md`));
  const listing = harnessFiles(cwd)!;
  expect(listing.files.length).toBeLessThanOrEqual(500);
  expect(listing.truncated).toBe(true);
  rmSync(join(root, ".agents"), { recursive: true });
  file(join(root, "a", "b", "c", "d", "e", "f", "g", "SKILL.md"));
  expect(harnessFiles(cwd, true)?.files).toEqual([]);
  expect(harnessFiles(cwd)?.truncated).toBe(true);
});

test("stops at the traversal deadline", () => {
  const { root, cwd } = fixture();
  mkdirSync(join(root, ".git"));
  for (let i = 0; i < 60; i++) file(join(root, ".codex", `file-${i}.md`));
  let calls = 0;
  const now = spyOn(performance, "now").mockImplementation(() => ++calls > 40 ? 600 : 0);
  try {
    const listing = harnessFiles(cwd)!;
    expect(listing.truncated).toBe(true);
    expect(listing.files.length).toBeLessThan(60);
  } finally { now.mockRestore(); }
});

test("Windows compares config roots regardless of case", () => {
  expect(configRootKey("C:\\repo\\.Claude", "win32")).toBe(configRootKey("c:\\repo\\.claude", "win32"));
  expect(configRootKey("/repo/.Claude", "linux")).not.toBe(configRootKey("/repo/.claude", "linux"));
});

test("caches root-wide scans briefly but reads cwd instructions and explicit refresh", () => {
  const { root, cwd } = fixture();
  mkdirSync(join(root, ".git"));
  file(join(root, ".codex", "first.md"));
  file(join(cwd, "AGENTS.md"));
  expect(harnessFiles(root)?.files.map((entry) => entry.relative)).toEqual([".codex/first.md"]);
  file(join(root, ".codex", "new.md"));
  expect(harnessFiles(cwd)?.files.map((entry) => entry.relative)).toEqual([".codex/first.md", "src/feature/AGENTS.md"]);
  expect(harnessFiles(cwd, true)?.files.map((entry) => entry.relative)).toEqual([".codex/first.md", ".codex/new.md", "src/feature/AGENTS.md"]);
  file(join(root, ".codex", "expired.md"));
  const now = Date.now();
  const fakeClock = spyOn(Date, "now").mockReturnValue(now + 5_001);
  try { expect(harnessFiles(cwd)?.files.map((entry) => entry.relative)).toContain(".codex/expired.md"); }
  finally { fakeClock.mockRestore(); }
});

test.skipIf(process.platform !== "win32")("mixed-case config directories are traversed once on Windows", () => {
  const { root, cwd } = fixture();
  mkdirSync(join(root, ".git"));
  file(join(root, ".Claude", "skills", "SKILL.md"));
  const files = harnessFiles(cwd)!.files;
  expect(files.map((item) => item.relative.toLowerCase())).toEqual([".claude/skills/skill.md"]);
});
