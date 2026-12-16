param(
    [Parameter(Mandatory = $true)][ValidatePattern('^[0-9a-fA-F]{40}$')][string]$Revision,
    [ValidateSet('127.0.0.1', '::1')][string]$BindAddress = '127.0.0.1',
    [ValidateRange(1024, 65535)][int]$Port = 17317,
    [string]$HerdrSocket
)

if ($env:OS -ne 'Windows_NT') { throw 'Company launcher requires native Windows.' }
. (Join-Path $PSScriptRoot 'company-common.ps1')
Assert-CompanyUser
if ($null -ne [Environment]::GetEnvironmentVariable('HERDR_WEB_LOCAL_ONLY', 'Process') -and $env:HERDR_WEB_LOCAL_ONLY -ne '1') {
    throw 'HERDR_WEB_LOCAL_ONLY must be unset or 1.'
}
$root = Split-Path -Parent $PSScriptRoot
Assert-CompanyLocalPath $root
Assert-CompanyGitLayout $root
foreach ($path in @($root, (Join-Path $root 'dist'), (Join-Path $root 'node_modules'))) {
    Assert-CompanyLocalPath $path
    Assert-CompanyWriteAcl $path $CompanyWriteRights
}
$git = Get-CompanyTool 'git.exe'
$bun = Get-CompanyTool 'bun.exe'
Invoke-CompanyGitEnvironment {
    $head = Invoke-CompanyGit $git @('-C', $root, 'rev-parse', '--verify', 'HEAD')
    if ($head -ne $Revision) { throw 'Checkout differs from the approved revision.' }
    $status = Invoke-CompanyGit $git @('-C', $root, 'status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=all')
    if ($status) { throw 'The approved company checkout changed. Use a fresh installation.' }
}
Assert-CompanyBuildManifest $root $Revision
$occupied = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() |
    Where-Object { $_.Port -eq $Port -and $_.Address.ToString() -in @($BindAddress, '0.0.0.0', '::') }
if ($occupied) { throw 'Company mode refused to start: PORT is already in use.' }
$settings = @{
    HERDR_WEB_LOCAL_ONLY = '1'
    HOST = $BindAddress
    PORT = [string]$Port
    HERDR_WEB_STATE_DIR = Join-Path $env:LOCALAPPDATA 'OvisCompany'
    HERDR_WEB_TELEMETRY = '0'
    HERDR_WEB_AUTO_UPDATE = '0'
    DO_NOT_TRACK = '1'
    BUN_ENABLE_CRASH_REPORTING = '0'
}
$settings.HERDR_SOCKET = $HerdrSocket
$settings.HERDR_WEB_TOKEN = $null
$settings.HERDR_WEB_HERDR_BIN = $null
$settings.HERDR_WEB_PASTE_DIR = Join-Path $settings.HERDR_WEB_STATE_DIR 'attachments'
$previous = @{}
Push-Location -LiteralPath $root
try {
    foreach ($name in $settings.Keys) {
        $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
        [Environment]::SetEnvironmentVariable($name, $settings[$name], 'Process')
    }
    # The bridge establishes the token and ACL, binds the port, and opens the browser only
    # after it owns the listener. The sign-in fragment contains a short-lived, one-use token.
    & $bun --no-env-file --no-install ./server/index.ts --open-company-browser
    if ($LASTEXITCODE -ne 0) { throw "Ovis stopped with exit code $LASTEXITCODE." }
} finally {
    foreach ($name in $previous.Keys) {
        [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process')
    }
    Pop-Location
}
