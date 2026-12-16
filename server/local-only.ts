import { dlopen } from "bun:ffi";
import { lstatSync } from "node:fs";
import { delimiter, win32 } from "node:path";

let legacyTestFixtures = false;

/** Only the test preloader enables upstream fixtures; process configuration cannot opt out. */
export function enableLegacyTestFixtures(): void {
  legacyTestFixtures = true;
}

export function localOnly(value = process.env["HERDR_WEB_LOCAL_ONLY"]): boolean {
  if (value === "1") return true;
  if (value === undefined) return !legacyTestFixtures;
  throw new Error("HERDR_WEB_LOCAL_ONLY must be unset or 1");
}

export function requireLocalBind(hostname: string): void {
  if (hostname !== "127.0.0.1" && hostname !== "::1") {
    throw new Error("HERDR_WEB_LOCAL_ONLY requires HOST=127.0.0.1 or HOST=::1");
  }
}

export function httpHost(hostname: string): string {
  return hostname.includes(":") && !hostname.startsWith("[") ? `[${hostname}]` : hostname;
}

export function companyRequestAllowed(request: Request, host: string, loopback: boolean): boolean {
  if (!loopback || request.headers.get("host") !== host) return false;
  for (const name of request.headers.keys()) {
    if (/^(?:x-forwarded(?:-|$)|x-original-(?:forwarded-|host$|url$)|tailscale-|cf-|x-envoy-|forwarded$|via$|true-client-ip$|x-real-ip$|x-client-ip$|x-cluster-client-ip$)/.test(name)) return false;
  }
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  if ((origin !== null && origin !== `http://${host}`) || (site !== null && site !== "same-origin" && site !== "none")) return false;
  const needsOrigin = new URL(request.url).pathname === "/ws" || !["GET", "HEAD", "OPTIONS"].includes(request.method);
  return !needsOrigin || origin === `http://${host}`;
}

const CHILD_ENV = new Set(["PATH", "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "USERPROFILE", "HOME",
  "LOCALAPPDATA", "APPDATA", "TEMP", "TMP", "TMPDIR", "LANG", "LC_ALL", "COMSPEC", "PATHEXT", "PSEXECUTIONPOLICYPREFERENCE"]);

export function companyChildEnvironment(env = process.env): Record<string, string | undefined> {
  if (!localOnly()) return { ...env };
  const result: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    const name = key.toUpperCase();
    if (!CHILD_ENV.has(name) || value === undefined) continue;
    if (process.platform === "win32" && name === "PATH") {
      result.PATH = value.split(delimiter).filter((path) => allowsFilesystemPath(path)).join(delimiter);
    } else if (process.platform !== "win32" || !/^(?:SYSTEMROOT|WINDIR|USERPROFILE|HOME|LOCALAPPDATA|APPDATA|TEMP|TMP|TMPDIR|COMSPEC)$/.test(name) || allowsFilesystemPath(value, true)) {
      result[key] = value;
    }
  }
  return result;
}

export function localGitEnvironment(): Record<string, string> {
  if (!localOnly()) return {};
  return {
    GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: ":", GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_CONFIG_COUNT: "3",
    GIT_CONFIG_KEY_0: "protocol.allow", GIT_CONFIG_VALUE_0: "never",
    GIT_CONFIG_KEY_1: "core.fsmonitor", GIT_CONFIG_VALUE_1: "false",
    GIT_CONFIG_KEY_2: "core.hooksPath", GIT_CONFIG_VALUE_2: process.platform === "win32" ? "NUL" : "/dev/null",
  };
}

const LOCAL_PIPE = /^\\\\\.\\pipe\\/i;

export function socketAddressOnWindows(path: string): string {
  return LOCAL_PIPE.test(path) ? path : `\\\\.\\pipe\\${path}`;
}

export function validWindowsSocket(path: string): boolean {
  const explicit = LOCAL_PIPE.test(path);
  const name = explicit ? path.replace(LOCAL_PIPE, "") : path;
  if (explicit && /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/i.test(name)) return true;
  return !name.includes("/") && windowsPathParts(name) !== null && /\.sock$/i.test(name);
}

export function requireLocalSocket(path: string): void {
  if (process.platform === "win32" ? !validWindowsSocket(path) : !path.startsWith("/") || path.startsWith("//")) {
    throw new Error("HERDR_WEB_LOCAL_ONLY requires a local herdr socket");
  }
}

/** Validate the spelling before consulting the filesystem or Win32's device namespace. */
export function windowsPathParts(path: string): { root: string; parts: string[] } | null {
  const native = path.replaceAll("/", "\\");
  if (!/^[a-z]:\\/i.test(native)) return null;
  const parts = native.slice(3).split(/\\+/).filter(Boolean);
  if (parts.some((part) => /[<>:"|?*\x00-\x1f]|[ .]$|^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])(?:\.|$)/i.test(part))) return null;
  return { root: native.slice(0, 3), parts };
}

let kernel: ReturnType<typeof openKernel> | undefined;
function openKernel() {
  return dlopen("kernel32.dll", {
    QueryDosDeviceW: { args: ["ptr", "ptr", "u32"], returns: "u32" },
    GetFileAttributesW: { args: ["ptr"], returns: "u32" },
  }).symbols;
}

function wide(value: string): Buffer {
  return Buffer.from(value + "\0", "utf16le");
}

export function safeWindowsPath(
  path: string,
  drive: (root: string) => boolean,
  attributes: (path: string) => number,
  allowMissing = false,
): boolean {
  const parsed = windowsPathParts(path);
  if (parsed === null || !drive(parsed.root)) return false;
  let current = parsed.root;
  // Inspect each component before opening the next one. Resolving the whole path first
  // would already cross a junction or cause Windows to contact its remote target.
  for (const part of parsed.parts) {
    current = win32.join(current, part);
    const flags = attributes(current);
    if (flags === -1) return allowMissing;
    if (flags < 0 || (flags & 0x400) !== 0) return false; // FILE_ATTRIBUTE_REPARSE_POINT
  }
  return true;
}

export function allowsFilesystemPath(path: string, allowMissing = false): boolean {
  if (!localOnly() || process.platform !== "win32") return true;
  kernel ??= openKernel();
  const api = kernel;
  return safeWindowsPath(path, (root) => {
    const target = Buffer.alloc(4096);
    const length = api.QueryDosDeviceW(wide(root.slice(0, 2)), target, target.length / 2);
    // Direct local volumes only. Reject mapped network drives and SUBST aliases.
    return length !== 0 && /^\\Device\\HarddiskVolume\d+$/i.test(target.toString("utf16le").split("\0", 1)[0] ?? "");
  }, (component) => {
    const flags = api.GetFileAttributesW(wide(component));
    if (flags !== 0xffffffff) return flags;
    if (!allowMissing) return -2;
    // Node's lstat does not follow the final component. Distinguish a new name from
    // a component whose attributes could not be read (for example, access denied).
    try { return lstatSync(component, { throwIfNoEntry: false }) === undefined ? -1 : -2; }
    catch { return -2; }
  }, allowMissing);
}


export function panePathsAllowed(pane: { cwd?: string | null; foreground_cwd?: string | null }): boolean {
  if (!localOnly()) return true;
  return !!pane.cwd && allowsFilesystemPath(pane.cwd) && (!pane.foreground_cwd || allowsFilesystemPath(pane.foreground_cwd));
}
