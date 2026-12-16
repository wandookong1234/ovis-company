import { randomBytes } from "node:crypto";
import { linkSync, lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "./company-fs.ts";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { allowsFilesystemPath, companyChildEnvironment } from "./local-only.ts";

export function companyStateDir(): string {
  const base = process.platform === "win32" ? process.env["LOCALAPPDATA"] : homedir();
  if (!base) throw new Error("A local company state directory is required");
  return process.env["HERDR_WEB_STATE_DIR"] || join(base, process.platform === "win32" ? "OvisCompany" : ".ovis-company");
}

export function windowsPowerShell(): string {
  return join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

function privateState(directory: string): void {
  if (!isAbsolute(directory) || !allowsFilesystemPath(directory, true)) throw new Error("Company state needs a local absolute path");
  if (process.platform === "win32") {
    const shell = windowsPowerShell();
    const script = join(import.meta.dir, "..", "scripts", "company-state-acl.ps1");
    if (!allowsFilesystemPath(shell) || !allowsFilesystemPath(script) || !allowsFilesystemPath(join(directory, "company-token"), true)) {
      throw new Error("Company ACL setup requires direct local paths");
    }
    const result = Bun.spawnSync([shell, "-NoProfile", "-NonInteractive", "-File", script, "-Directory", directory],
      { env: companyChildEnvironment(), stdout: "ignore", stderr: "ignore" });
    if (result.exitCode !== 0 || !allowsFilesystemPath(directory)) {
      throw new Error(`Company ACL setup failed (exit ${result.exitCode}). Use non-elevated PowerShell and verify the approved execution policy and private state ACL.`);
    }
    return;
  }
  try { mkdirSync(directory, { mode: 0o700 }); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const info = lstatSync(directory);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) {
    throw new Error("Company state must be an owner-only directory");
  }
}

export function companyToken(directory: string, configured: string): string {
  privateState(directory);
  if (configured !== "") {
    if (!/^[!-~]{32,256}$/.test(configured)) throw new Error("HERDR_WEB_TOKEN must be 32–256 non-space ASCII characters in company mode");
    return configured;
  }
  const path = join(directory, "company-token");
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (existing === undefined) {
    const temporary = join(directory, `.token-${randomBytes(16).toString("hex")}`);
    // Publish a complete credential atomically. Concurrent starts use the same winner.
    writeFileSync(temporary, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 });
    try {
      try { linkSync(temporary, path); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    } finally { unlinkSync(temporary); }
  }
  const info = lstatSync(path);
  if (!info.isFile() || !allowsFilesystemPath(path) ||
    (process.platform !== "win32" && (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0))) {
    throw new Error("Company credential must be an owner-only regular file");
  }
  const token = readFileSync(path, "utf8");
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error("Company credential is invalid");
  return token;
}
