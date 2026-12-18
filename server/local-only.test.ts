import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowsFilesystemPath, companyChildEnvironment, localGitEnvironment, safeWindowsPath, socketAddressOnWindows, validWindowsSocket, windowsPathParts } from "./local-only.ts";

test("Windows file paths use direct drive paths without device names or data streams", () => {
  expect(windowsPathParts(String.raw`C:\Projects\report.pdf`)).toEqual({ root: "C:\\", parts: ["Projects", "report.pdf"] });
  for (const path of [
    String.raw`\\fixture.invalid\share\report.pdf`,
    String.raw`\\?\UNC\fixture.invalid\share\report.pdf`,
    String.raw`\\.\C:\report.pdf`,
    String.raw`\\?\C:\report.pdf`,
    String.raw`C:\folder\report.pdf:stream`,
    String.raw`C:\folder\aux.txt`,
    String.raw`C:\folder\alias. `,
    String.raw`C:\folder\..\report.pdf`,
  ]) expect(windowsPathParts(path)).toBeNull();
});

test("Windows path validation stops before following a reparse point or mapped drive", () => {
  const visited: string[] = [];
  const attributes = (path: string) => {
    visited.push(path);
    return path.endsWith("redirect") ? 0x410 : 0x10;
  };
  const localDrive = (root: string) => root === "C:\\";
  expect(safeWindowsPath(String.raw`Z:\child\report.pdf`, localDrive, attributes)).toBe(false);
  expect(visited).toEqual([]);
  expect(safeWindowsPath(String.raw`C:\redirect\report.pdf`, localDrive, attributes, true)).toBe(false);
  expect(visited).toEqual([String.raw`C:\redirect`]);
  expect(safeWindowsPath(String.raw`C:\local\report.pdf`, localDrive, attributes)).toBe(true);
});

test("Windows file creation permits missing names only", () => {
  const path = String.raw`C:\folder\new.txt`;
  expect(safeWindowsPath(path, () => true, () => -1)).toBe(false);
  expect(safeWindowsPath(path, () => true, () => -1, true)).toBe(true);
  expect(safeWindowsPath(path, () => true, () => -2, true)).toBe(false);
});

test("Windows socket validation and transport agree on case and reject non-local names", () => {
  const pipe = String.raw`\\.\PIPE\herdr`;
  const marker = String.raw`C:\Users\Fixture\herdr.sock`;
  expect(validWindowsSocket(pipe)).toBe(true);
  expect(socketAddressOnWindows(pipe)).toBe(pipe);
  expect(validWindowsSocket(marker)).toBe(true);
  expect(validWindowsSocket(socketAddressOnWindows(marker))).toBe(true);
  expect(validWindowsSocket(String.raw`\\fixture.invalid\pipe\herdr`)).toBe(false);
  expect(validWindowsSocket(String.raw`\\.\pipe\..\UNC\fixture.invalid\herdr.sock`)).toBe(false);
});

test.skipIf(process.platform !== "win32")("Windows native filesystem checks refuse a junction before reaching its child", () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-local-path-"));
  const previous = process.env["HERDR_WEB_LOCAL_ONLY"];
  process.env["HERDR_WEB_LOCAL_ONLY"] = "1";
  try {
    const actual = join(root, "folder");
    const junction = join(root, "junction");
    mkdirSync(actual);
    symlinkSync(actual, junction, "junction");
    expect(allowsFilesystemPath(actual)).toBe(true);
    expect(allowsFilesystemPath(join(actual, "new.txt"), true)).toBe(true);
    expect(allowsFilesystemPath(join(junction, "new.txt"), true)).toBe(false);
  } finally {
    if (previous === undefined) delete process.env["HERDR_WEB_LOCAL_ONLY"];
    else process.env["HERDR_WEB_LOCAL_ONLY"] = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test("company child and Git environments only expose allowed settings", () => {
  const previous = process.env["HERDR_WEB_LOCAL_ONLY"];
  process.env["HERDR_WEB_LOCAL_ONLY"] = "1";
  try {
    const env = companyChildEnvironment({ LANG: "C", HERDR_WEB_TOKEN: "fixture", HERDR_WEB_LOCAL_ONLY: "1", OPENCODE_API_KEY: "fixture", GIT_CONFIG_GLOBAL: "fixture" });
    expect(env).toEqual({ LANG: "C" });
    expect(localGitEnvironment()).toMatchObject({
      GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: ":", GIT_CONFIG_VALUE_0: "never", GIT_CONFIG_VALUE_1: "false",
    });
  } finally {
    if (previous === undefined) delete process.env["HERDR_WEB_LOCAL_ONLY"];
    else process.env["HERDR_WEB_LOCAL_ONLY"] = previous;
  }
});

test("company file readers use the checked path operations", async () => {
  const inventory: Record<string, string[]> = {
    "commands.ts": ["existsSync", "readdirSync", "readFileSync", "realpathSync", "statSync"],
    "claude-plan.ts": ["open", "readFile"],
    "claude-store.ts": ["open", "readFile", "readdir", "stat"],
    "claude-subagents.ts": ["lstatSync", "openSync", "readdirSync", "readFileSync"],
    "codex.ts": ["checkedSqlitePath", "localFile", "openSync", "readdirSync", "readFile", "readFileSync", "readlinkSync", "realpathSync", "stat", "statSync"],
    "codex-images.ts": ["createReadStream", "open"],
    "completion.ts": ["mkdirSync", "readFileSync", "renameSync", "statSync", "writeFileSync"],
    "company-token.ts": ["linkSync", "lstatSync", "mkdirSync", "readFileSync", "unlinkSync", "writeFileSync"],
    "conversation.ts": ["openSync", "readFileSync", "realpathSync", "statSync"],
    "conversation-monitor.ts": ["statSync"],
    "directories.ts": ["mkdirSync", "readdirSync", "statSync"],
    "file-view.ts": ["localFile", "openSync", "readFileSync", "realpathSync", "statSync"],
    "files.ts": ["readdirSync"],
    "index.ts": ["readFileSync", "statSync"],
    "omo.ts": ["openSync", "readdirSync", "readFileSync", "readlinkSync", "realpathSync"],
    "omo-ask.ts": ["openSync"],
    "omo-records.ts": [],
    "prompt.ts": [],
    "opencode.ts": ["checkedSqlitePath"],
    "opencode-activity.ts": ["checkedSqlitePath", "statSync"],
    "paste.ts": ["mkdirSync", "writeFileSync"],
    "preferences.ts": ["mkdirSync", "readFileSync", "renameSync", "writeFileSync"],
    "static.ts": ["existsSync", "localFile"],
  };
  const raw = new Set(["constants", "closeSync", "fstatSync", "readSync"]); // constants and already-open descriptors
  for (const [file, calls] of Object.entries(inventory)) {
    const source = await Bun.file(join(import.meta.dir, file)).text();
    const checked = [...source.matchAll(/import \{ ([^\n]+) \} from "\.\/company-fs\.ts";/g)].flatMap((match) => match[1]!.split(", "));
    expect(checked.sort()).toEqual(calls.sort());
    for (const match of source.matchAll(/from "node:fs(?:\/promises)?"|\b(?:Bun\.(?:file|write)|new Database)\s*\(/g)) {
      const beforeCall = source.slice(0, match.index);
      if (match[0].startsWith("from")) {
        const names = /import \{ ([^\n]+) \} $/.exec(beforeCall)?.[1]?.split(", ");
        expect(names?.every((name) => raw.has(name))).toBe(true);
      } else {
        expect(match[0]).toMatch(/^new Database/);
        expect(source.slice(match.index! + match[0].length)).toMatch(/^checkedSqlitePath\(/);
      }
    }
  }
});
