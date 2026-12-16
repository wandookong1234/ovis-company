param([Parameter(Mandatory = $true)][string]$Directory)

$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run Ovis from a non-elevated PowerShell window.'
}
$sid = $identity.User
$state = [IO.DirectoryInfo]::new($Directory)

function Assert-PrivateAcl($Item, [bool]$RequireProtected) {
    if (($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw 'The company state cannot use a reparse point.'
    }
    $acl = $Item.GetAccessControl()
    $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or
        ($RequireProtected -and -not $acl.AreAccessRulesProtected) -or
        $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid.Value -or
        $rules[0].AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or
        $rules[0].FileSystemRights -ne [Security.AccessControl.FileSystemRights]::FullControl) {
        throw 'The company state or its credential does not have a private ACL.'
    }
}

if (-not $state.Exists) {
    if (-not $state.Parent.Exists) { throw 'The parent directory must already exist.' }
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetOwner($sid)
    $acl.SetAccessRuleProtection($true, $false)
    $rule = [Security.AccessControl.FileSystemAccessRule]::new(
        $sid, [Security.AccessControl.FileSystemRights]::FullControl,
        [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit',
        [Security.AccessControl.PropagationFlags]::None,
        [Security.AccessControl.AccessControlType]::Allow)
    $acl.AddAccessRule($rule)
    $state.Create($acl)
    $state.Refresh()
}
Assert-PrivateAcl $state $true
$stateRule = @($state.GetAccessControl().GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))[0]
if ($stateRule.InheritanceFlags -ne [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit' -or
    $stateRule.PropagationFlags -ne [Security.AccessControl.PropagationFlags]::None) {
    throw 'Company state files must inherit the private ACL.'
}
$credential = [IO.FileInfo]::new([IO.Path]::Combine($state.FullName, 'company-token'))
if ($credential.Exists) { Assert-PrivateAcl $credential $false }
