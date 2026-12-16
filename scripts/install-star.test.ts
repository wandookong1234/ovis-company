import { expect, test } from "bun:test";
import { join } from "node:path";

test.skipIf(process.platform === "win32")("the company shell installer refuses the upstream workflow", async () => {
  const child = Bun.spawn(["sh", join(import.meta.dir, "..", "install.sh")], { stdout: "pipe", stderr: "pipe" });
  const [code, output, error] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect(code).toBe(1);
  expect(output).toBe("");
  expect(error).toContain("COMPANY-MODE.ko.md");
});
