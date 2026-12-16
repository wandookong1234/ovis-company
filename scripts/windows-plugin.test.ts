import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

it("waits for every snapshotted Windows tree member after termination returns", async () => {
  const root = join(import.meta.dir, "..");
  const scratch = mkdtempSync(join(tmpdir(), "herdr windows stop tree "));
  const state = join(scratch, "plugin-state");
  mkdirSync(state);
  const rootPid = process.pid;
  const childPid = process.pid + 100_000_000;
  const previousRoot = process.env["HERDR_PLUGIN_ROOT"];
  const previousStateDir = process.env["HERDR_PLUGIN_STATE_DIR"];
  const previousConfigDir = process.env["HERDR_PLUGIN_CONFIG_DIR"];
  process.env["HERDR_PLUGIN_ROOT"] = root;
  process.env["HERDR_PLUGIN_STATE_DIR"] = state;
  process.env["HERDR_PLUGIN_CONFIG_DIR"] = join(scratch, "config");
  mkdirSync(join(scratch, "config"));
  writeFileSync(join(state, "server.pid"), `${rootPid}\n`);
  let terminated = false;
  let childAlive = true;
  let polls = 0;
  try {
    const { stop } = await import("./plugin.ts");
    const rootRow = {
      pid: rootPid,
      parent: 0,
      path: process.execPath,
      commandLine: `"${process.execPath}" "${join(root, "server", "managed.ts")}"`,
      started: 1,
    };
    const childRow = {
      pid: childPid,
      parent: rootPid,
      path: process.execPath,
      commandLine: `"${process.execPath}" -e child`,
      started: 2,
    };
    const result = await stop({
      isWindows: true,
      isAlive: pid => pid === rootPid ? !terminated : pid === childPid && childAlive,
      processTable: async () => {
        if (!terminated) return [rootRow, childRow];
        polls += 1;
        if (polls === 4) childAlive = false;
        return childAlive ? [childRow] : [];
      },
      terminateTree: pid => {
        expect(pid, "control: termination targets the recorded root process").toBe(rootPid);
        terminated = true;
        return { status: 0, error: undefined, stderr: "" };
      },
    });
    expect(result, "control: stop returns success after the original tree is gone").toBe(0);
    expect(childAlive, "regression (fails on main): stop must wait until every snapshotted member reports dead").toBe(false);
    expect(polls, "control: process liveness was rechecked through the delayed exit").toBe(4);
  } finally {
    for (const [key, value] of [
      ["HERDR_PLUGIN_ROOT", previousRoot],
      ["HERDR_PLUGIN_STATE_DIR", previousStateDir],
      ["HERDR_PLUGIN_CONFIG_DIR", previousConfigDir],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(scratch, { recursive: true, force: true });
  }
}, 15_000);

it.skipIf(process.platform !== "win32")("Windows plugin manifest blocks installation, startup and status", async () => {
  const root = join(import.meta.dir, "..");
  const manifest = Bun.TOML.parse(readFileSync(join(root, "herdr-plugin.toml"), "utf8")) as Record<string, { command: string[] }[]>;
  for (const entry of [...manifest.build!, ...manifest.startup!, ...manifest.actions!]) {
    const child = Bun.spawn([process.execPath, ...entry.command.slice(1)], { cwd: root, windowsHide: true, stdout: "ignore", stderr: "pipe" });
    const [code, message] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect(code).toBe(1);
    expect(message).toContain("requires standalone startup");
  }
});
