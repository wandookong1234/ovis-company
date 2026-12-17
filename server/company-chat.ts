import { stripVTControlCharacters } from "node:util";
import { claudeInputBoxLayout } from "./prompt.ts";
import { codexComposerFooter } from "./codex-steering.ts";

export interface CompanyChatScreenOptions {
  /**
   * The check right before Enter, after the chat's own paste on a screen already checked whole:
   * a Claude draft taller than the pane leaves only the box's bottom rule on screen then.
   */
  afterPaste?: boolean;
}

/**
 * A shell's prompt as a whole trimmed row, or one with a command typed after it: PowerShell
 * (`PS C:\x>`), cmd (`C:\x>`), `user@host:~/x$`, `[root@host ~]#`, `bash-5.2$`, `~/x %` (never `100% context left`), or a
 * bare prompt character (`$`, `#`, `>`, starship's `❯`). Never part of a live agent's composer.
 */
const SHELL_PROMPT_RE = /^(?:PS [^>]*>|[A-Za-z]:\\[^>]*>|\S+@\S+[:\s]\S*\s?[$#%](?:\s|$)|[\w.~/[\]()-]*[\w~\])/-][$#](?:\s|$)|[~/]\S*\s%(?:\s|$)|[$#%>❯➜λ»](?:\s|$))/;
export const shellPromptRow = (row: string): boolean => SHELL_PROMPT_RE.test(row.trim());

/** Rows Claude draws under its input box at most: the footer, a status line, a suggestion list. */
const CLAUDE_BELOW_ROWS = 12;
/** Rows OpenCode draws under its key hints at most: the home screen's tip and folder/version, a status bar. */
const OPENCODE_TAIL_ROWS = 4;
/** Codex draft rows under the `›` row (a pasted block, a wrapped line) the check looks past at most. */
const CODEX_DRAFT_ROWS = 12;

/**
 * Codex's rows under the composer, for the company check only: codexComposerFooter's, a `~/`
 * folder, and a model row that names no effort (`gpt-5.1-codex · ~/x`).
 */
const codexFooterRow = (row: string): boolean => !shellPromptRow(row)
  && (codexComposerFooter(row) || /^~[/\\]/.test(row) || /^\S+\s*·\s+\S/.test(row));

/** The live composer needs both its input row and the controls drawn below it. */
export function companyChatInputVisible(agent: string, screen: string, options: CompanyChatScreenOptions = {}): boolean {
  if (agent === "claude") {
    const layout = claudeInputBoxLayout(screen);
    if (!layout) return false;
    const box = layout.box === "clipped" ? null : layout.box.map((row) => row.replace(/\u00a0/g, " ").trimEnd()).join("\n").trim();
    if (!(box !== null ? /^❯(?:\s|$)/.test(box) : options.afterPaste === true)) return false;
    // Claude's own rows under the box are indented; a shell (Claude Code exited on the main buffer,
    // herdr still naming it) prints its prompt and output from the first column, under the old box.
    const below = layout.below.filter((row) => row.trim());
    return below.length <= CLAUDE_BELOW_ROWS && below.every((row) => /^\s/.test(row) && !shellPromptRow(row));
  }

  const rows = stripVTControlCharacters(screen).trimEnd().split(/\r?\n/).map((row) => row.trimEnd());
  if (agent === "codex") {
    const lines = rows.map((row) => row.trim()).filter(Boolean);
    let composer = -1;
    for (let index = lines.length - 1; index >= Math.max(0, lines.length - CODEX_DRAFT_ROWS - 5); index--) {
      if (/^›(?:\s|$)/.test(lines[index]!)) { composer = index; break; }
    }
    if (composer < 0 || /^›\s+\d+\./.test(lines[composer]!)) return false;
    const after = lines.slice(composer + 1);
    let footer = after.length;
    while (footer > 0 && codexFooterRow(after[footer - 1]!)) footer--;
    const controls = after.slice(footer);
    // what lies between is the draft's own rows: a pasted block or a long line Codex wrapped
    return controls.length > 0 && controls.length <= 5 && footer <= CODEX_DRAFT_ROWS
      && !after.some(shellPromptRow)
      && controls.some((row) => /context left\b|\?\s*for shortcuts\b|^\S+\s*·/.test(row));
  }
  if (agent !== "opencode") return false;

  // OpenCode draws its input box with a left border (`┃`): padding, the input rows, and the
  // agent/model row, closed by `╹▀▀▀`. Under it come its key hints, ending in `<key> commands` in
  // the normal mode (shell mode shows `esc exit shell mode` instead). A wide session window puts
  // the sidebar to the right of every row, so no row is anchored at its end.
  for (let index = rows.length - 1; index >= 0; index--) {
    const rule = /^(\s*)╹▀{3,}/.exec(rows[index]!);
    if (!rule) continue;
    const border = `${rule[1]}┃`;
    let top = index;
    while (top > 0 && rows[top - 1]!.startsWith(border)) top--;
    // the box's own rows end at the first row that is not the box: never a shell's prompt
    // (a frame left behind by an OpenCode that ended, a prompt drawn over it)
    if (index - top < 3 || (top > 0 && shellPromptRow(rows[top - 1]!))) return false;
    const model = rows[index - 1]!.slice(border.length).trim();
    if (!model || /^Shell\b/.test(model)) return false;
    // the context (`12.3K`, `12.3K (5%)`, a cost after it) or `<key> agents`, then `<key> commands`;
    // a narrow pane wraps the hints, under a long folder, onto a second row that ends in `commands`
    const hint = rows[index + 1] ?? "";
    const wrapped = !/\bcommands(?:\s|$)/.test(hint) && /^\s+\S.*\scommands$/.test(rows[index + 2] ?? "");
    if (wrapped ? !/\s\S+$/.test(hint)
      : !/(?:\S+ agents|[\d.,]+[KMB]?(?: \(\d+%\))?(?: · \$[\d.,]+)?|\$[\d.,]+)\s+\S+ commands(?:\s|$)/.test(hint)) return false;
    const tail = rows.slice(index + (wrapped ? 3 : 2)).filter((row) => row.trim());
    return tail.length <= OPENCODE_TAIL_ROWS && tail.every((row) => /^\s/.test(row) && !shellPromptRow(row));
  }
  return false;
}
