// What a claude in a terminal still runs while it waits for a prompt: a command it started in the background would stop with
// its pane. Read from the machine's process list, as claude's direct children. What claude keeps for itself is left out by
// name; anything else counts, since a child the office does not know may be work. Not seen: a subagent, a loop or a wake-up
// inside claude itself, which has no process of its own, and a program that has cut itself loose from claude.

import { basename } from "node:path";

/** Claude Code's own children, by command line: its keep-awake, the office's hook, status line and tools, its look at Terminal's theme, its git reader. */
const CLAUDES_OWN = [
  /^(?:\S*\/)?caffeinate /,
  /\/bin\/inbox (?:hook|statusline|mcp)\b/,
  /^(?:\S*\/)?osascript -e tell application "Terminal" /,
  /^\/bin\/sh -c exec 3<&0; "\$@" & watcher=.*\/git -c protocol\.ext\.allow=never /s,
];

/** The commands running under the claude with this pid, as program and pid, never the command line; `table`: `ps -axo pid=,ppid=,command=`. */
export function backgroundWork(table: string, claude: number): string[] {
  return table.split("\n").flatMap((line) => {
    const [, pid, parent, command] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? [];
    if (!command || Number(parent) !== claude || CLAUDES_OWN.some((own) => own.test(command))) return [];
    // Claude runs a command through a shell of its own; a bare name says which program took its place.
    const program = basename(command.split(" ")[0]!).replace(/^-/, "");
    return [`${/^(?:ba|z|da)?sh$/.test(program) ? "a shell command" : program} (pid ${pid})`];
  });
}
