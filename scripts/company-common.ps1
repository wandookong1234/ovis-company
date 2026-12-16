$ErrorActionPreference = 'Stop'

function Assert-CompanyLocalPath([string]$Path) {
    $Path = $Path.Replace('/', '\')
    if ($Path -notmatch '^[A-Za-z]:\\' -or $Path.Substring(3) -match '[:*?"<>|]|(?:^|\\)\.{1,2}(?:\\|$)') {
        throw 'Use a direct local drive path.'
    }
    $drive = [IO.DriveInfo]::new($Path.Substring(0, 3))
    if ($drive.DriveType -ne [IO.DriveType]::Fixed) { throw 'Use a fixed local disk.' }
    $current = $drive.RootDirectory.FullName
    foreach ($part in $Path.Substring(3).Split('\')) {
        if (-not $part) { continue }
        $current = Join-Path $current $part
        $item = Get-Item -LiteralPath $current -Force
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw 'The installation path contains a junction or another reparse point.'
        }
    }
}

function Assert-CompanyUser {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Use non-elevated PowerShell.'
    }
}

function Assert-CompanyWriteAcl([string]$Path, [Security.AccessControl.FileSystemRights]$Mask) {
    $trusted = @(
        [Security.Principal.WindowsIdentity]::GetCurrent().User.Value,
        'S-1-5-18', 'S-1-5-32-544',
        'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464' # TrustedInstaller
    )
    $acl = Get-Acl -LiteralPath $Path
    $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
    if ($owner -notin $trusted) { throw "The company installation path has an untrusted owner: $Path" }
    $unsafe = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | Where-Object {
        $_.AccessControlType -eq 'Allow' -and
        -not ($_.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -and
        ($_.FileSystemRights -band $Mask) -and $_.IdentityReference.Value -notin $trusted
    }
    if ($unsafe) { throw "Other accounts can write to or replace a company installation path: $Path" }
}

$CompanyWriteRights = [Security.AccessControl.FileSystemRights]'WriteData, AppendData, WriteExtendedAttributes, WriteAttributes, DeleteSubdirectoriesAndFiles, Delete, ChangePermissions, TakeOwnership'
$CompanyReplaceRights = [Security.AccessControl.FileSystemRights]'DeleteSubdirectoriesAndFiles, Delete, ChangePermissions, TakeOwnership'

function Assert-CompanyExecutable([string]$Path) {
    Assert-CompanyLocalPath $Path
    Assert-CompanyWriteAcl $Path $CompanyWriteRights
    $parent = Split-Path -Parent $Path
    # Creation rights on ancestors do not let another account replace an existing directory.
    Assert-CompanyWriteAcl $parent $CompanyWriteRights
    while ($parent.Length -gt 3) {
        $parent = Split-Path -Parent $parent
        Assert-CompanyWriteAcl $parent $CompanyReplaceRights
    }
}

function Get-CompanyTool([string]$Name) {
    foreach ($directory in ($env:PATH -split ';')) {
        if (-not $directory) { continue }
        try { Assert-CompanyLocalPath $directory }
        catch { continue }
        $path = Join-Path $directory $Name
        try { Assert-CompanyLocalPath $path }
        catch [System.Management.Automation.ItemNotFoundException] { continue }
        if ([IO.File]::Exists($path)) {
            Assert-CompanyExecutable $path
            return $path
        }
    }
    throw "Install the company-approved $Name on a direct local PATH."
}

function Assert-CompanyGitLayout([string]$Root) {
    $gitDir = Join-Path $Root '.git'
    Assert-CompanyLocalPath $gitDir
    if (-not (Test-Path -LiteralPath $gitDir -PathType Container)) { throw 'Use a standalone company clone.' }
    $config = Join-Path $gitDir 'config'
    Assert-CompanyLocalPath $config
    if (Select-String -LiteralPath $config -Quiet -Pattern '^\s*\[(?:include(?:If)?|filter|extensions)(?:[\s.\]])') {
        throw 'Use the configuration of a fresh company clone.'
    }
    foreach ($child in @('commondir', 'config.worktree', 'objects\info\alternates', 'objects\info\http-alternates')) {
        if (Test-Path -LiteralPath (Join-Path $gitDir $child)) { throw 'Linked Git storage is unavailable for a company build.' }
    }
}

function Invoke-CompanyGitEnvironment([scriptblock]$Action) {
    $gitConfig = [ordered]@{
        'protocol.allow' = 'never'
        'core.fsmonitor' = 'false'
        'core.hooksPath' = 'NUL'
        'core.attributesFile' = 'NUL'
        'http.followRedirects' = 'false'
    }
    $settings = @{
        GIT_CONFIG_NOSYSTEM = '1'
        GIT_CONFIG_GLOBAL = 'NUL'
        GIT_ATTR_NOSYSTEM = '1'
        GIT_ALLOW_PROTOCOL = ':'
        GIT_NO_LAZY_FETCH = '1'
        GIT_OPTIONAL_LOCKS = '0'
        GIT_TERMINAL_PROMPT = '0'
        GIT_CONFIG_COUNT = [string]$gitConfig.Count
    }
    $index = 0
    foreach ($key in $gitConfig.Keys) {
        $settings["GIT_CONFIG_KEY_$index"] = $key
        $settings["GIT_CONFIG_VALUE_$index"] = $gitConfig[$key]
        $index++
    }

    $previous = @{}
    try {
        foreach ($item in Get-ChildItem Env:GIT_*) {
            $previous[$item.Name] = $item.Value
            [Environment]::SetEnvironmentVariable($item.Name, $null, 'Process')
        }
        foreach ($name in $settings.Keys) {
            [Environment]::SetEnvironmentVariable($name, $settings[$name], 'Process')
        }
        & $Action
    } finally {
        foreach ($name in $settings.Keys) { [Environment]::SetEnvironmentVariable($name, $null, 'Process') }
        foreach ($name in $previous.Keys) { [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process') }
    }
}

function Invoke-CompanyGit([string]$Git, [string[]]$Arguments) {
    & $Git @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Company Git command failed (exit $LASTEXITCODE)." }
}

function Get-CompanyGitTlsOptions([string]$Git) {
    # An explicit system lookup works with GIT_CONFIG_NOSYSTEM still set for ordinary Git commands.
    foreach ($key in @('http.sslBackend', 'http.sslCAInfo', 'http.sslCAPath')) {
        $lookup = @('config', '--system', '--no-includes')
        if ($key -ne 'http.sslBackend') { $lookup += '--type=path' }
        $value = & $Git @lookup --get $key 2>$null
        if ($LASTEXITCODE -eq 1) { continue }
        if ($LASTEXITCODE -ne 0 -or $value -is [array] -or $value -match '["\x00-\x1f\x7f]') {
            throw 'Could not read the system Git TLS settings.'
        }
        '-c'
        "$key=$value"
    }
}

function Get-CompanyBuildFiles([string]$Root, [string]$Directory) {
    Assert-CompanyLocalPath (Join-Path $Root $Directory)
    foreach ($item in Get-ChildItem -LiteralPath (Join-Path $Root $Directory) -Force) {
        $relative = "$Directory/$($item.Name)"
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "The company installation contains a reparse point: $relative"
        }
        if ($item.PSIsContainer) {
            Get-CompanyBuildFiles $Root $relative
        } elseif ($relative -cne 'dist/company-build-complete.json') {
            $relative
        }
    }
}

function Get-CompanyBuildHashes([string]$Root) {
    $hashes = @{}
    foreach ($dir in @('server', 'shared', 'scripts', 'dist')) {
        foreach ($name in Get-CompanyBuildFiles $Root $dir) {
            $hashes.Add($name, (Get-FileHash -LiteralPath (Join-Path $Root $name) -Algorithm SHA256).Hash)
        }
    }
    return $hashes
}

function Assert-CompanyBuildOutputs([string]$Root, [string]$Revision, [hashtable]$Hashes) {
    foreach ($file in @('server/index.ts', 'dist/index.html', 'dist/build.json', 'dist/sw.js', 'dist/manifest.webmanifest', 'dist/THIRD_PARTY_NOTICES.md')) {
        if (-not $Hashes.ContainsKey($file)) { throw "The company build is missing $file." }
    }
    $assets = @($Hashes.Keys | Where-Object { $_ -match '^dist/assets/.*\.(?:js|css)$' })
    if (-not ($assets -match '\.js$')) { throw 'The company build is missing its JavaScript bundle.' }
    foreach ($asset in $assets) {
        if (-not ($Hashes.ContainsKey("$asset.br") -and $Hashes.ContainsKey("$asset.gz"))) {
            throw "The company build is missing compressed copies of $asset."
        }
    }
    $build = Get-Content -LiteralPath (Join-Path $Root 'dist/build.json') -Raw | ConvertFrom-Json
    if ($build.revision -ne $Revision -or $build.company -ne $true) {
        throw 'The build did not record the approved company revision.'
    }
}

function Write-CompanyBuildManifest([string]$Root, [string]$Revision, [hashtable]$Hashes) {
    $stamp = Join-Path $Root 'dist/company-build-complete.json'
    $temp = "$stamp.$([Guid]::NewGuid().ToString('N')).tmp"
    try {
        $manifest = @{ revision = $Revision; files = $Hashes } | ConvertTo-Json -Depth 3 -Compress
        [IO.File]::WriteAllText($temp, $manifest)
        [IO.File]::Move($temp, $stamp)
    } finally {
        if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
    }
}

function Assert-CompanyBuildManifest([string]$Root, [string]$Revision) {
    $stamp = Join-Path $Root 'dist/company-build-complete.json'
    Assert-CompanyLocalPath $stamp
    $manifest = Get-Content -LiteralPath $stamp -Raw | ConvertFrom-Json
    if ($manifest.revision -ne $Revision -or $null -eq $manifest.files) {
        throw 'The build completion manifest differs from the approved revision.'
    }
    $hashes = Get-CompanyBuildHashes $Root
    Assert-CompanyBuildOutputs $Root $Revision $hashes
    $entries = @($manifest.files.PSObject.Properties)
    if ($entries.Count -ne $hashes.Count) { throw 'The company build file inventory changed.' }
    foreach ($entry in $entries) {
        if ($hashes[$entry.Name] -cne $entry.Value) { throw "The company build file changed: $($entry.Name)" }
    }
}
