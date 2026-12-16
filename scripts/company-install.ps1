param(
    [Parameter(Mandatory = $true)][uri]$Repository,
    [Parameter(Mandatory = $true)][uri]$Registry,
    [Parameter(Mandatory = $true)][ValidatePattern('^[0-9a-fA-F]{40}$')][string]$Revision,
    [Parameter(Mandatory = $true)][string]$Target
)

if ($env:OS -ne 'Windows_NT') { throw 'Company installation requires native Windows.' }
. (Join-Path $PSScriptRoot 'company-common.ps1')
Assert-CompanyUser
foreach ($uri in @($Repository, $Registry)) {
    if (-not $uri.IsAbsoluteUri -or $uri.Scheme -ne 'https' -or $uri.UserInfo -or $uri.Query -or $uri.Fragment) {
        throw 'Use approved HTTPS mirror URLs without credentials, query strings or fragments.'
    }
}
if ($Target -notmatch '^[A-Za-z]:\\' -or $Target -ne [IO.Path]::GetFullPath($Target) -or $Target -match '[\\/]$') {
    throw 'Specify a new, absolute company installation path.'
}
$parent = Split-Path -Parent $Target
Assert-CompanyLocalPath $parent
Assert-CompanyWriteAcl $parent $CompanyWriteRights
if (Test-Path -LiteralPath $Target) { throw 'Use a new installation directory.' }
$git = Get-CompanyTool 'git.exe'
$bun = Get-CompanyTool 'bun.exe'
$Revision = $Revision.ToLowerInvariant()
New-Item -ItemType Directory -Path $Target | Out-Null
Assert-CompanyLocalPath $Target
Assert-CompanyWriteAcl $Target $CompanyWriteRights

Invoke-CompanyGitEnvironment {
    # Only this initial fetch may use HTTPS. Start with an empty Git template.
    Push-Location -LiteralPath $parent
    try {
        $tlsOptions = @(Get-CompanyGitTlsOptions $git)
        $env:GIT_ALLOW_PROTOCOL = 'https'
        Invoke-CompanyGit $git ($tlsOptions + @('clone', '--no-checkout', '--template=', '--', $Repository.AbsoluteUri, $Target))
    } finally {
        $env:GIT_ALLOW_PROTOCOL = ':'
        Pop-Location
    }

    Assert-CompanyLocalPath $Target
    Assert-CompanyGitLayout $Target
    Push-Location -LiteralPath $Target
    try {
        $approved = Invoke-CompanyGit $git @('rev-parse', '--verify', "$Revision^{commit}")
        if ($approved -ne $Revision) { throw 'The approved commit is unavailable.' }
        Invoke-CompanyGit $git @('switch', '--detach', $Revision)
        $head = Invoke-CompanyGit $git @('rev-parse', '--verify', 'HEAD')
        if ($head -ne $Revision) { throw 'HEAD differs from the approved revision.' }

        $settings = @{
            OVIS_COMPANY_REVISION = $Revision
            OVIS_COMPANY_GIT = $git
            BUN_ENABLE_CRASH_REPORTING = '0'
            DO_NOT_TRACK = '1'
        }
        $previous = @{}
        try {
            foreach ($name in $settings.Keys) {
                $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
                [Environment]::SetEnvironmentVariable($name, $settings[$name], 'Process')
            }
            & $bun --no-env-file install --frozen-lockfile --registry $Registry.AbsoluteUri
            if ($LASTEXITCODE -ne 0) { throw "Frozen dependency install failed (exit $LASTEXITCODE)." }
            & $bun --no-env-file --no-install run build
            if ($LASTEXITCODE -ne 0) { throw "Company build failed (exit $LASTEXITCODE)." }

            $status = Invoke-CompanyGit $git @('status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=all')
            if ($status) { throw 'Installation changed the approved checkout.' }
            $hashes = Get-CompanyBuildHashes $Target
            Assert-CompanyBuildOutputs $Target $Revision $hashes
            Write-CompanyBuildManifest $Target $Revision $hashes
        } finally {
            foreach ($name in $previous.Keys) {
                [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process')
            }
        }
        Write-Host "Company build ready: $Revision"
    } finally {
        Pop-Location
    }
}
