import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { companyChatInputVisible, shellPromptRow } from "./company-chat.ts";

// Real OpenCode 1.19.6 screens (tmux capture, fake local model): a session with no context limit
// and a cost under the sidebar of a 200-column window, a working turn after one Esc, a 60-column
// pane that wraps the hints, the home screen with its tip and version, a 100-column session with
// a limit, and shell mode.
const fixture = (name: string) => readFileSync(join(import.meta.dir, "fixtures", `opencode-1.19.6-${name}.txt`), "utf8");
const session = fixture("session-limit");
const rule = "─".repeat(40);

for (const [name, visible] of [
  ["session-cost-sidebar", true], ["working-interrupt", true], ["narrow-wrapped", true],
  ["home-tip", true], ["session-limit", true], ["shell-mode", false],
] as const) {
  test(`company chat reads the OpenCode ${name} screen as ${visible ? "an input box" : "no input box"}`, () => {
    expect(companyChatInputVisible("opencode", fixture(name))).toBe(visible);
  });
}

const openCode: Record<string, [string, boolean]> = {
  "a context without a limit": [session.replace("12.3K (10%)", "12.3K     "), true],
  "a context and a cost": [session.replace("12.3K (10%)", "12.3K (5%) · $0.12"), true],
  "a cost alone": [session.replace("12.3K (10%)", "$0.12      "), true],
  "billions of tokens": [session.replace("12.3K (10%)", "1.2B (5%)  "), true],
  "a v-prefixed version": [fixture("home-tip").replace(/1\.19\.6$/m, "v1.19.6"), true],
  "a status bar under the hints": [`${session.trimEnd()}\n   • 1 MCP  • 2 LSP\n`, true],
  "a model row without separators": [session.replace("Build · GLM Limit TW QA local", "Build  glm-4.5  Samsung     "), true],
  "a sidebar on every row": [session.split("\n").map((row) => row && `${row.padEnd(100)}   Context`).join("\n"), true],
  "a prompt drawn over the input row of a frame left behind": [session.replace(/ {2}┃\n {2}┃\n {2}┃\n {2}┃ {2}Build/, "  ┃\n  ┃\nPS C:\\Users\\x> \n  ┃  Build"), false],
  "a prompt drawn over the top of a frame left behind": [session.replace(/ {2}┃\n {2}┃\n {2}┃\n {2}┃ {2}Build/, "PS C:\\Users\\x> \n  ┃\n  ┃\n  ┃  Build"), false],
  "a PowerShell prompt under the hints": [`${session.trimEnd()}\nPS C:\\Users\\x> `, false],
  "a bash prompt under the hints": [`${session.trimEnd()}\nfixture@host:~$ `, false],
  "output from the first column under the hints": [`${session.trimEnd()}\nSegmentation fault\n`, false],
  "a shell": ["fixture@host:~$ ", false],
  "the loading screen": ["Loading OpenCode…\n  tab agents  ctrl+p commands\n", false],
};
for (const [label, [screen, visible]] of Object.entries(openCode)) {
  test(`company chat reads an OpenCode screen with ${label} as ${visible ? "an input box" : "no input box"}`, () => {
    expect(companyChatInputVisible("opencode", screen)).toBe(visible);
  });
}

const claude: Record<string, [string, boolean, boolean?]> = {
  "an empty box and its footer": [`x\n${rule}\n❯ \n${rule}\n  ? for shortcuts\n`, true],
  "a draft, a status line and a mode": [`x\n${rule}\n❯ hi\n${rule}\n  [Haiku 4.5] │ project\n  ⏵⏵ accept edits on\n`, true],
  "no footer (hidden while text is in the box)": [`x\n${rule}\n❯ two\n  lines\n${rule}\n`, true],
  "a PowerShell prompt under an old box": [`${rule}\n❯ \n${rule}\nPS C:\\Users\\dev> `, false],
  "a bash prompt under the footer": [`${rule}\n❯ \n${rule}\n  ? for shortcuts\nuser@host:~/x$ `, false],
  "exit output under the footer": [`${rule}\n❯ \n${rule}\n  ? for shortcuts\nResume this session with: claude --resume x\n`, false],
  "a box taller than the pane, before the paste": [`  line 3\n  line 4\n${rule}\n  ? for shortcuts\n`, false],
  "a box taller than the pane, after the chat's paste": [`  line 3\n  line 4\n${rule}\n`, true, true],
  "a box taller than the pane over a prompt, after the paste": [`  line 3\n  line 4\n${rule}\nPS C:\\> `, false, true],
};
for (const [label, [screen, visible, afterPaste]] of Object.entries(claude)) {
  test(`company chat reads a Claude screen with ${label} as ${visible ? "an input box" : "no input box"}`, () => {
    expect(companyChatInputVisible("claude", screen, { afterPaste })).toBe(visible);
  });
}

const codex: Record<string, [string, boolean]> = {
  "an empty composer": ["• hi\n\n› Ask Codex to do anything\n\n  gpt-5.1 high · 100% context left · ~/x\n", true],
  "a pasted block on several rows": ["› line 1\n  line 2\n  line 3\n\n  gpt-5.1 high · 100% context left\n", true],
  "a wrapped line and a model without an effort": ["› a long line that\n  wraps here\n\n  gpt-5.1-codex · ~/project\n  ? for shortcuts\n", true],
  "a home folder row": ["› \n\n  ~/project\n  100% context left\n", true],
  "a numbered menu": ["› 1. Yes\n  2. No\n\n  gpt-5.1 high · 100% context left\n", false],
  "a cmd prompt under the footer": ["› \n\n  gpt-5.1 high · 100% context left\nC:\\Users\\dev>", false],
  "exit output and a prompt": ["› \n  gpt-5.1 high · 100% context left\nToken usage: total=1\nuser@host:~$ ", false],
  "no footer": ["› hello\n", false],
};
for (const [label, [screen, visible]] of Object.entries(codex)) {
  test(`company chat reads a Codex screen with ${label} as ${visible ? "an input box" : "no input box"}`, () => {
    expect(companyChatInputVisible("codex", screen)).toBe(visible);
  });
}

test("shell prompts are told from agent footers", () => {
  for (const row of ["PS C:\\Users\\dev> ", "PS C:\\x> git status", "C:\\Users\\dev>", "user@host:~/x$ ", "[root@host ~]# ",
    "bash-5.2$", "user@host ~ %", "~/x %", "$", "❯ "]) expect([row, shellPromptRow(row)]).toEqual([row, true]);
  for (const row of ["  ? for shortcuts", "100% context left", "gpt-5.1 high · ~/x", "12.3K · $12.60  ctrl+p commands",
    "  [Haiku 4.5] │ project", "• OpenCode 1.19.6", "$0.12 spent"]) expect([row, shellPromptRow(row)]).toEqual([row, false]);
});
