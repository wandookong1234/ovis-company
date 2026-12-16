import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const read = (name: string) => Bun.file(join(import.meta.dir, name)).text();

test("company installer keeps Git isolation from clone through Vite and writes completion last", async () => {
  const [install, common, start, vite] = await Promise.all([
    read("company-install.ps1"), read("company-common.ps1"), read("company-start.ps1"), read("../vite.config.ts"),
  ]);
  const stages = [
    "Invoke-CompanyGitEnvironment {", "@(Get-CompanyGitTlsOptions $git)", "GIT_ALLOW_PROTOCOL = 'https'", "($tlsOptions + @('clone', '--no-checkout', '--template='",
    "GIT_ALLOW_PROTOCOL = ':'", "'switch', '--detach', $Revision", "OVIS_COMPANY_GIT = $git",
    "install --frozen-lockfile --registry", "run build", "if ($LASTEXITCODE -ne 0)", "Assert-CompanyBuildOutputs",
    "Write-CompanyBuildManifest",
  ];
  let offset = 0;
  for (const stage of stages) {
    const next = install.indexOf(stage, offset);
    expect(next, stage).toBeGreaterThanOrEqual(offset);
    offset = next + stage.length;
  }
  for (const source of [common, vite]) {
    for (const isolated of ["GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_GLOBAL", "GIT_ATTR_NOSYSTEM", "core.attributesFile", "core.fsmonitor", "core.hooksPath", "protocol.allow"]) {
      expect(source).toContain(isolated);
    }
  }
  expect(common).toContain("[IO.File]::Move($temp, $stamp)");
  expect(common).toContain("@('http.sslBackend', 'http.sslCAInfo', 'http.sslCAPath')");
  expect(common).toContain("@('config', '--system', '--no-includes')");
  expect(install.match(/\$tlsOptions\b/g)).toHaveLength(2);
  expect(vite).not.toContain("company-build-complete.json");
  expect(start.indexOf("Assert-CompanyBuildManifest")).toBeGreaterThan(-1);
  expect(start.indexOf("Assert-CompanyBuildManifest")).toBeLessThan(start.indexOf("./server/index.ts"));
});

function windowsFixture(command: string, root: string) {
  const result = Bun.spawnSync(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", command], {
    env: { ...process.env, OVIS_FIXTURE_ROOT: root, OVIS_FIXTURE_SCRIPTS: import.meta.dir },
    stdin: "ignore", stdout: "pipe", stderr: "pipe",
  });
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode, result.stdout.toString()).toBe(0);
}

test.skipIf(process.platform !== "win32")("company clone accepts only its three system Git TLS options", () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-company-git-"));
  try {
    writeFileSync(join(root, "system"), [
      "[http]", "sslBackend = schannel", "sslCAInfo = C:/Company CA/cert.pem", "sslCAPath = C:/Company CA/certs",
      "sslVerify = false", "proxy = fixture", "[include]", "path = included", "",
    ].join("\n"));
    writeFileSync(join(root, "included"), "[http]\nsslBackend = openssl\n");
    windowsFixture([
      ". (Join-Path $env:OVIS_FIXTURE_SCRIPTS 'company-common.ps1')",
      "$git = (Get-Command git.exe -CommandType Application | Select-Object -First 1).Source",
      "Push-Location -LiteralPath $env:OVIS_FIXTURE_ROOT",
      "try { Invoke-CompanyGitEnvironment {",
      "  $env:GIT_CONFIG_SYSTEM = Join-Path $env:OVIS_FIXTURE_ROOT 'system'",
      "  $tls = @(Get-CompanyGitTlsOptions $git)",
      "  if (($tls -join '|') -cne '-c|http.sslBackend=schannel|-c|http.sslCAInfo=C:/Company CA/cert.pem|-c|http.sslCAPath=C:/Company CA/certs') { throw 'Unexpected TLS arguments' }",
      "  $value = Invoke-CompanyGit $git ($tls + @('config', '--get', 'http.sslCAInfo'))",
      "  if ($value -cne 'C:/Company CA/cert.pem') { throw 'The CA path changed as a Git argument' }",
      "  & $git @tls config --get http.sslVerify",
      "  if ($LASTEXITCODE -ne 1) { throw 'An unrelated system Git option reached the command' }",
      "  $env:GIT_CONFIG_SYSTEM = Join-Path $env:OVIS_FIXTURE_ROOT 'missing'",
      "  if (@(Get-CompanyGitTlsOptions $git).Count -ne 0) { throw 'Unexpected options for a missing system file' }",
      "} } finally { Pop-Location }",
    ].join("\n"), root);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test.skipIf(process.platform !== "win32")("company manifest refuses incomplete builds and changed server and dist files", () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-company-build-"));
  const revision = "1111111111111111111111111111111111111111";
  try {
    for (const dir of ["server", "shared", "scripts", "dist", "dist/assets"]) mkdirSync(join(root, dir));
    for (const file of [
      "server/index.ts", "dist/index.html", "dist/sw.js", "dist/manifest.webmanifest", "dist/THIRD_PARTY_NOTICES.md",
      "dist/assets/main.js", "dist/assets/main.js.br", "dist/assets/main.js.gz",
    ]) writeFileSync(join(root, file), "fixture");
    writeFileSync(join(root, "dist/build.json"), JSON.stringify({ revision, company: true }));
    windowsFixture([
      ". (Join-Path $env:OVIS_FIXTURE_SCRIPTS 'company-common.ps1')",
      "$root = $env:OVIS_FIXTURE_ROOT",
      "$revision = '" + revision + "'",
      "function Must-Fail([scriptblock]$action) { try { & $action } catch { return }; throw 'Unexpected success' }",
      "Must-Fail { Assert-CompanyBuildManifest $root $revision }",
      "$asset = Join-Path $root 'dist/assets/main.js.gz'",
      "Remove-Item -LiteralPath $asset",
      "Must-Fail { Assert-CompanyBuildOutputs $root $revision (Get-CompanyBuildHashes $root) }",
      "Set-Content -LiteralPath $asset -Value 'complete'",
      "$hashes = Get-CompanyBuildHashes $root",
      "Assert-CompanyBuildOutputs $root $revision $hashes",
      "Write-CompanyBuildManifest $root $revision $hashes",
      "Assert-CompanyBuildManifest $root $revision",
      "$server = Join-Path $root 'server/index.ts'",
      "Set-Content -LiteralPath $server -Value 'changed'",
      "Must-Fail { Assert-CompanyBuildManifest $root $revision }",
      "[IO.File]::WriteAllText($server, 'fixture')",
      "Set-Content -LiteralPath $asset -Value 'changed'",
      "Must-Fail { Assert-CompanyBuildManifest $root $revision }",
    ].join("\n"), root);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test.skipIf(process.platform !== "win32")("company executable validation refuses a junction before checking the executable", () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-company-executable-"));
  try {
    const actual = join(root, "actual");
    mkdirSync(actual);
    writeFileSync(join(actual, "fixture.exe"), "fixture");
    symlinkSync(actual, join(root, "junction"), "junction");
    windowsFixture([
      ". (Join-Path $env:OVIS_FIXTURE_SCRIPTS 'company-common.ps1')",
      "try { Assert-CompanyExecutable (Join-Path $env:OVIS_FIXTURE_ROOT 'junction\\fixture.exe') }",
      "catch { if ($_.Exception.Message -like '*reparse point*') { exit 0 }; throw }",
      "throw 'A junction was accepted'",
    ].join("\n"), root);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
