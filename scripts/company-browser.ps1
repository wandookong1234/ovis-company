param([Parameter(Mandatory = $true)][string]$ProfileDirectory)

. (Join-Path $PSScriptRoot 'company-common.ps1')
$url = [Console]::In.ReadLine()
if ($url -notmatch '^http://(?:127\.0\.0\.1|\[::1\]):\d{1,5}/#auth=[0-9a-f]{64}$') {
    throw 'The company browser requires a local, one-time sign-in URL.'
}

$roots = @([Environment]::GetFolderPath('ProgramFilesX86'), [Environment]::GetFolderPath('ProgramFiles')) |
    Where-Object { $_ } | Select-Object -Unique
$edge = $roots | ForEach-Object { Join-Path $_ 'Microsoft\Edge\Application\msedge.exe' }
$chrome = $roots | ForEach-Object { Join-Path $_ 'Google\Chrome\Application\chrome.exe' }
$browser = $null
foreach ($candidate in @($edge) + @($chrome)) {
    try { Assert-CompanyLocalPath $candidate }
    catch [System.Management.Automation.ItemNotFoundException] { continue }
    if ([IO.File]::Exists($candidate)) {
        Assert-CompanyExecutable $candidate
        $browser = $candidate
        break
    }
}
if (-not $browser) { throw 'Install the company-approved Edge or Chrome before starting Ovis.' }

# Configure only the dedicated profile, before Chromium reads its preferences.
Assert-CompanyLocalPath (Split-Path -Parent $ProfileDirectory)
if (-not (Test-Path -LiteralPath $ProfileDirectory)) {
    New-Item -ItemType Directory -Path $ProfileDirectory | Out-Null
}
Assert-CompanyLocalPath $ProfileDirectory
Assert-CompanyWriteAcl $ProfileDirectory $CompanyWriteRights
$lock = Join-Path $ProfileDirectory 'lockfile'
if (Test-Path -LiteralPath $lock) {
    Assert-CompanyLocalPath $lock
    try { [IO.File]::Open($lock, 'Open', 'ReadWrite', 'None').Dispose() }
    catch { throw 'Close the existing Ovis browser window before starting Ovis again.' }
}
$profile = Join-Path $ProfileDirectory 'Default'
if (-not (Test-Path -LiteralPath $profile)) { New-Item -ItemType Directory -Path $profile | Out-Null }
Assert-CompanyLocalPath $profile
Assert-CompanyWriteAcl $profile $CompanyWriteRights
$preferences = Join-Path $profile 'Preferences'
$exists = Test-Path -LiteralPath $preferences
if ($exists) {
    Assert-CompanyLocalPath $preferences
    Assert-CompanyWriteAcl $preferences $CompanyWriteRights
    $prefs = Get-Content -LiteralPath $preferences -Encoding UTF8 -Raw | ConvertFrom-Json
} else {
    $prefs = [pscustomobject]@{}
}
if ($null -eq $prefs.download) {
    $prefs | Add-Member -MemberType NoteProperty -Name download -Value ([pscustomobject]@{}) -Force
}
$prefs.download | Add-Member -MemberType NoteProperty -Name prompt_for_download -Value $true -Force
$temp = "$preferences.$([Guid]::NewGuid().ToString('N')).tmp"
try {
    [IO.File]::WriteAllText($temp, ($prefs | ConvertTo-Json -Depth 100 -Compress))
    if ($exists) { [IO.File]::Replace($temp, $preferences, $null) }
    else { [IO.File]::Move($temp, $preferences) }
} finally {
    if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
}

$browserArguments = @(
    ('--user-data-dir="{0}"' -f $ProfileDirectory),
    '--profile-directory=Default', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-sync', '--disable-translate', '--disable-background-networking',
    '--disable-component-update', '--disable-background-mode', '--disable-breakpad',
    '--disable-features=Translate,msTranslate,msEditorProofing,msTextPrediction,SpellingService,UseSpellingService,AutofillServerCommunication',
    ('--app="{0}"' -f $url)
)
# A narrow window on the right of the main screen, so the chat sits beside the work browser like a sidebar.
# If the screen cannot be read, the browser keeps its own size and place.
try {
    Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop
    $area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    if ($area.Width -ge 1000 -and $area.Height -ge 600) {
        $width = [Math]::Min(560, [int][Math]::Floor($area.Width * 0.35))
        $browserArguments += ('--window-size={0},{1}' -f $width, $area.Height)
        $browserArguments += ('--window-position={0},{1}' -f ($area.Right - $width), $area.Top)
    }
} catch {
    Write-Verbose 'Screen size unavailable; using the browser default window.'
}
Start-Process -FilePath $browser -ArgumentList $browserArguments -ErrorAction Stop
