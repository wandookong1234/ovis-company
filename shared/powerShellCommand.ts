/** Omit PowerShell's UTF-8 console setup from the label when a command follows it. */
export function powerShellCommandLabel(command: string): string {
  const trimmed = command.trim();
  const body = trimmed.replace(/^\[console\]::outputencoding\s*=\s*\[(?:system\.)?text\.encoding\]::utf8[ \t]*(?:;|\r?\n)\s*/i, "");
  if (body === trimmed) return trimmed;
  if (!/^\$progresspreference\b/i.test(body)) return body || trimmed;
  const commandOnly = body.replace(/^\$progresspreference\s*=\s*(['"])silentlycontinue\1[ \t]*(?:;|\r?\n)\s*/i, "");
  return commandOnly && commandOnly !== body ? commandOnly : trimmed;
}
