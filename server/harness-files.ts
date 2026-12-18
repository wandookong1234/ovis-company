import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { lstatSync, opendirSync } from "./company-fs.ts";
import { allowsFilesystemPath } from "./local-only.ts";
import type { HarnessListing } from "../shared/protocol.ts";

const INSTRUCTIONS = ["AGENTS.md", "CLAUDE.md", "GEMINI.md", "CLAUDE.local.md"];
const CONFIG = [".claude", ".codex", ".agents", ".gemini", ".opencode"];
const SKIP = new Set([".git", "node_modules", "dist", "target", ".venv"]);
const MAX_DEPTH = 6;
const MAX_FILES = 500;
const MAX_VISITED = 5_000;
const MAX_ANCESTORS = 64;
const TIME_MS = 500;
const SCAN_TTL_MS = 5_000;
const rootScans = new Map<string, { until: number; listing: HarnessListing }>();

function excludedDirectory(name: string): boolean {
  return SKIP.has(name.toLowerCase()) || /^\.?secrets?$/i.test(name);
}

export function configRootKey(path: string, platform = process.platform): string {
  return platform === "win32" ? path.toLowerCase() : path;
}

function excludedFile(name: string): boolean {
  const lower = name.toLowerCase();
  return excludedDirectory(lower) || /^\.env/.test(lower) ||
    /credentials|creds|oauth|secret|password|api[._-]?key|(?:^|[.\-_])tokens?(?:$|[.\-_])/.test(lower) ||
    /^(?:auth\.json|settings\.local\.json|\.npmrc|\.netrc|id_rsa|id_ed25519|id_ecdsa|id_dsa)(?:$|[.])|\.(?:env|key|pem|p12|pfx|ppk|kdbx)(?:$|[.])/.test(lower) || /\.(?:jsonl|sqlite[^/]*|db)$/.test(lower);
}

function metadata(path: string) {
  if (!allowsFilesystemPath(path)) return null;
  try {
    const stat = lstatSync(path);
    return stat.isSymbolicLink() ? null : stat;
  } catch { return null; }
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
}

/**
 * Names only. Never enter .git, follow a symlink or read a configuration file to discover it.
 * The traversal budget counts all encountered entries, including skipped ones; opendir avoids
 * allocating an entire listing for a directory with millions of names.
 */
export function harnessFiles(cwd: string, refresh = false): HarnessListing | null {
  if (!isAbsolute(cwd)) return null;
  const start = resolve(cwd);
  const home = resolve(homedir());
  const globals = [...CONFIG, ".config", ".local/share", ".cache"].map((folder) => join(home, folder));
  if (globals.some((folder) => inside(folder, start))) return null;

  const deadline = performance.now() + TIME_MS;
  const ancestors = [start];
  while (dirname(ancestors.at(-1)!) !== ancestors.at(-1)) {
    if (ancestors.length >= MAX_ANCESTORS) return null;
    ancestors.push(dirname(ancestors.at(-1)!));
  }
  // Check components from the volume root before touching children.
  for (const directory of [...ancestors].reverse()) {
    if (performance.now() >= deadline || !metadata(directory)?.isDirectory()) return null;
  }
  let root = start;
  for (const directory of ancestors) {
    if (performance.now() >= deadline) return null;
    const git = metadata(join(directory, ".git"));
    if (git?.isDirectory() || git?.isFile()) { root = directory; break; }
  }
  const found = new Map<string, string>();
  let visited = 0;
  let truncated = false;
  const exhausted = (): boolean => {
    const done = visited >= MAX_VISITED || found.size >= MAX_FILES || performance.now() >= deadline;
    if (done) truncated = true;
    return done;
  };
  const allowed = (path: string): boolean => inside(root, path) &&
    !globals.some((folder) => inside(folder, path)) &&
    !relative(root, path).split(sep).some(excludedDirectory);
  const add = (path: string): void => {
    if (!exhausted() && allowed(path) && !excludedFile(path.split(sep).at(-1)!) && metadata(path)?.isFile()) {
      found.set(path, relative(root, path).split(sep).join("/"));
    }
  };

  for (const directory of ancestors) {
    if (!inside(root, directory)) break;
    for (const name of INSTRUCTIONS) add(join(directory, name));
    if (directory === root) break;
  }

  // The ancestor instructions depend on cwd; cache only the root-wide portion of the scan.
  const instructions = new Map(found);
  found.clear();
  const scanKey = configRootKey(root);
  const cached = rootScans.get(scanKey);
  if (!refresh && cached && cached.until > Date.now()) {
    const files = new Map(instructions);
    for (const item of cached.listing.files) files.set(item.path, item.relative);
    return { root, files: [...files].slice(0, MAX_FILES).map(([path, relative]) => ({ path, relative })).sort((a, b) => a.relative.localeCompare(b.relative)), truncated: truncated || cached.listing.truncated || files.size > MAX_FILES };
  }
  const configRoots = new Set([...CONFIG, "shared/harness"].map((directory) => configRootKey(join(root, directory))));
  function walk(directory: string, depth: number, config: boolean): void {
    if (!config && configRoots.has(configRootKey(directory))) return;
    if (exhausted() || !allowed(directory) || !metadata(directory)?.isDirectory()) return;
    if (depth > MAX_DEPTH) { truncated = true; return; }
    try {
      const listing = opendirSync(directory);
      try {
        while (!exhausted()) {
          const entry = listing.readSync();
          if (entry === null) break;
          visited += 1;
          if (entry.isSymbolicLink()) continue;
          if (entry.isDirectory() ? excludedDirectory(entry.name) : excludedFile(entry.name)) continue;
          const path = join(directory, entry.name);
          if (entry.isDirectory()) walk(path, depth + 1, config);
          else if (entry.isFile() && (config || entry.name === "SKILL.md")) add(path);
        }
      } finally { listing.closeSync(); }
    } catch { /* unreadable directory: omit it */ }
  }

  // Prioritize instruction/config files before the general skill search can use the budget.
  for (const directory of [...CONFIG, "shared/harness"]) {
    const path = join(root, directory);
    // shared may itself be a symlink.
    if (directory === "shared/harness" && !metadata(join(root, "shared"))?.isDirectory()) continue;
    walk(path, directory.split("/").length, true);
  }
  walk(root, 0, false);

  const listing = { root, files: [...found].map(([path, relative]) => ({ path, relative })), truncated };
  rootScans.delete(scanKey);
  if (rootScans.size >= 64) rootScans.delete(rootScans.keys().next().value!);
  rootScans.set(scanKey, { until: Date.now() + SCAN_TTL_MS, listing });
  for (const [path, relative] of found) instructions.set(path, relative);
  return {
    root,
    files: [...instructions].slice(0, MAX_FILES).map(([path, relative]) => ({ path, relative })).sort((a, b) => a.relative.localeCompare(b.relative)),
    truncated: truncated || instructions.size > MAX_FILES,
  };
}
