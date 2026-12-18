import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { allowsFilesystemPath, localOnly } from "./local-only.ts";

/** Every path-taking operation here checks before handing names to the filesystem. */
export function assertCompanyPath(path: unknown): void {
  if (process.platform !== "win32" || !localOnly()) return;
  if (typeof path === "string" && allowsFilesystemPath(path, true)) return;
  throw Object.assign(new Error("Company mode requires a direct local filesystem path"), { code: "EACCES" });
}

function checked<T extends (...args: never[]) => unknown>(operation: T, paths = 1): T {
  return ((...args: unknown[]) => {
    for (const path of args.slice(0, paths)) {
      // A numeric descriptor came from an open that checked the original path.
      if (typeof path !== "number") assertCompanyPath(path);
    }
    return Reflect.apply(operation, undefined, args);
  }) as unknown as T;
}

function checkedAsync<T extends (...args: never[]) => Promise<unknown>>(operation: T): T {
  return (async (...args: unknown[]) => {
    assertCompanyPath(args[0]);
    return await Reflect.apply(operation, undefined, args);
  }) as unknown as T;
}

export const existsSync: typeof fs.existsSync = (path) => {
  try { assertCompanyPath(path); return fs.existsSync(path); } catch { return false; }
};
export const mkdirSync = checked(fs.mkdirSync);
export const linkSync = checked(fs.linkSync, 2);
export const lstatSync = checked(fs.lstatSync);
export const openSync = checked(fs.openSync);
export const readdirSync = checked(fs.readdirSync);
export const opendirSync = checked(fs.opendirSync);
export const readFileSync = checked(fs.readFileSync);
export const readlinkSync = checked(fs.readlinkSync);
export const realpathSync = Object.assign(checked(fs.realpathSync), { native: checked(fs.realpathSync.native) });
export const renameSync = checked(fs.renameSync, 2);
export const statSync = checked(fs.statSync);
export const unlinkSync = checked(fs.unlinkSync);
export const writeFileSync = checked(fs.writeFileSync);
export const createReadStream = checked(fs.createReadStream);
export const open = checkedAsync(fsp.open);
export const readFile = checkedAsync(fsp.readFile);
export const readdir = checkedAsync(fsp.readdir);
export const stat = checkedAsync(fsp.stat);
export const localFile = checked(Bun.file);

export function checkedSqlitePath(path: string): string {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) assertCompanyPath(path + suffix);
  return path;
}
