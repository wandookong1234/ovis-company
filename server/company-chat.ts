import { stripVTControlCharacters } from "node:util";
import { claudeInputBoxContent } from "./prompt.ts";
import { codexComposerFooter } from "./codex-steering.ts";

/** The live composer needs both its input row and the controls drawn below it. */
export function companyChatInputVisible(agent: string, screen: string): boolean {
  if (agent === "claude") return /^❯(?:\s|$)/.test(claudeInputBoxContent(screen) ?? "");

  const rows = stripVTControlCharacters(screen).trimEnd().split(/\r?\n/);
  if (agent === "codex") {
    const lines = rows.map((row) => row.trim()).filter(Boolean);
    const input = lines.slice(-5).reverse().findIndex((row) => /^›(?:\s|$)/.test(row));
    if (input < 1) return false;
    const footer = lines.slice(-input);
    return !/^›\s+\d+\./.test(lines[lines.length - input - 1]!) && footer.every(codexComposerFooter)
      && footer.some((row) => /context left\b|\?\s*for shortcuts\b|^\S+\s+\S+\s*·/.test(row));
  }
  if (agent !== "opencode") return false;

  // OpenCode 1.x draws the mode/model inside the input box and its own key hints below.
  // The home screen may have a tip and a directory/version footer after the hints.
  return rows.some((row, index) => {
    const rule = /^(\s*)╹▀{3,}\s*$/.exec(row);
    if (!rule) return false;
    const border = `${rule[1]}┃`;
    const model = rows[index - 1] ?? "";
    const tail = rows.slice(index + 2).filter((line) => line.trim());
    return model.startsWith(border) && /^\s+\S.*\s·\s+\S/.test(model.slice(border.length))
      && rows[index - 2]?.startsWith(border) === true
      && /(?:\btab agents|[\d.,KM]+ \(\d+%\))\s+\S+ commands\s*$/.test(rows[index + 1] ?? "")
      && (tail.length === 0 || (tail.length <= 3 && /\s{2,}\d+\.\d+\.\d+(?:[-\w.]*)$/.test(tail.at(-1)!)));
  });
}
