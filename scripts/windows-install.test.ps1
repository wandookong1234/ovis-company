$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

function Assert-Refusal([scriptblock]$Action, [string]$Pattern) {
    try { & $Action } catch {
        if ($_.Exception.Message -match $Pattern) { return }
        throw
    }
    throw 'Company entry point should have refused startup.'
}

Assert-Refusal { & (Join-Path $root 'install.ps1') } 'COMPANY-MODE\.ko\.md'
foreach ($action in @('start', 'status', 'install')) {
    Assert-Refusal { & (Join-Path $PSScriptRoot 'plugin.ps1') $action } 'standalone startup'
}
Assert-Refusal { & (Join-Path $PSScriptRoot 'company-start.ps1') -Revision 'short' } 'Revision'
Write-Output 'Company Windows entry points rejected invalid startup.'
