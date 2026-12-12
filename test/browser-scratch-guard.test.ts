// Every browser script starts its office through scripts/lib/scratch-office.ts (a tracked child group
// with reverified identity) or in-process, and always with the machine integrations explicitly off.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const OPT_INS = ["INBOX_CODEX_ACCOUNT_POLLING", "INBOX_PRESENCE_DISCOVERY", "INBOX_BROWSER_CLEANUP"];
const HERDR: [string, string][] = [["HERDR_SOCKET_PATH", "/nonexistent"], ["HERDR_BIN_PATH", "/usr/bin/false"]];

// The argument list of each call to `name(`, skipping string contents so quoted parens do not count.
function callArguments(source: string, name: string): string[] {
  const calls: string[] = [];
  for (let at = source.indexOf(`${name}(`); at !== -1; at = source.indexOf(`${name}(`, at + 1)) {
    let depth = 0, quote = "", i = at + name.length;
    for (; i < source.length; i++) {
      const c = source[i];
      if (quote) { if (c === "\\") i++; else if (c === quote) quote = ""; continue; }
      if (c === '"' || c === "'" || c === "`") quote = c;
      else if (c === "(") depth++;
      else if (c === ")" && --depth === 0) break;
    }
    calls.push(source.slice(at + name.length + 1, i));
  }
  return calls;
}
const setsTo = (text: string, key: string, value: string) => new RegExp(`\\b${key}\\s*[:=]\\s*(["'])${value.replace(/\//g, "\\/")}\\1`).test(text);
function missingIsolation(text: string): string[] {
  return [...OPT_INS.filter((key) => !setsTo(text, key, "0")).map((key) => `${key}="0"`),
    ...HERDR.filter(([key, value]) => !setsTo(text, key, value)).map(([key, value]) => `${key}=${value}`)];
}

/** Problems with how one browser script starts its office; empty when it is isolated. */
export function scratchProblems(source: string): string[] {
  const problems: string[] = [];
  for (const line of source.split("\n").filter((l) => /child_process/.test(l))) {
    if (!/^import \{ execFileSync \} from (["'])node:child_process\1;$/.test(line.trim())) problems.push(`only execFileSync may come from node:child_process: ${line.trim()}`);
  }
  if (callArguments(source, "execFileSync").some((args) => /^\s*process\.execPath\b/.test(args))) problems.push("execFileSync must not run node");
  const launches = callArguments(source, "spawnScratchOffice");
  const inProcess = /\bcreateInboxServer\(/.test(source);
  if (launches.length && !/import \{[^}]*\bspawnScratchOffice\b[^}]*\} from (["'])\.\.\/scripts\/lib\/scratch-office\.ts\1/.test(source)) problems.push("spawnScratchOffice must come from ../scripts/lib/scratch-office.ts");
  if (!launches.length && !inProcess) problems.push("starts no office through spawnScratchOffice or in-process");
  launches.forEach((args, i) => { for (const m of missingIsolation(args)) problems.push(`spawnScratchOffice call ${i + 1} lacks ${m}`); });
  if (inProcess) for (const m of missingIsolation(source)) problems.push(`in-process office lacks ${m}`);
  if (/\bhomedir\(/.test(source) && /\.review-inbox\b/.test(source)) problems.push("writes under the real ~/.review-inbox by default");
  return problems;
}

const ISOLATED = `{ HOME: home, INBOX_PORT: String(port), HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false", INBOX_CODEX_ACCOUNT_POLLING: "0", INBOX_PRESENCE_DISCOVERY: "0", INBOX_BROWSER_CLEANUP: "0" }`;
const LAUNCHER = `import { spawnScratchOffice } from "../scripts/lib/scratch-office.ts";\n`;

test("the guard refuses a bare spawn, a missing opt-in and an unlaunched office", () => {
  assert.deepEqual(scratchProblems(`${LAUNCHER}const office = await spawnScratchOffice(process.execPath, ["src/server/main.ts"], { env: ${ISOLATED}, stdio: ["ignore", "pipe", "pipe"] });`), []);
  assert.match(scratchProblems(`import { spawn } from "node:child_process";\nconst office = spawn(process.execPath, ["src/server/main.ts"], { env: ${ISOLATED} });`).join("\n"), /only execFileSync/);
  assert.match(scratchProblems(`import { execFileSync, spawn } from "node:child_process";\n${LAUNCHER}await spawnScratchOffice(process.execPath, [], { env: ${ISOLATED} });`).join("\n"), /only execFileSync/);
  assert.match(scratchProblems(`import { execFileSync } from "node:child_process";\n${LAUNCHER}execFileSync(process.execPath, ["src/server/main.ts"]); await spawnScratchOffice(process.execPath, [], { env: ${ISOLATED} });`).join("\n"), /must not run node/);
  const missing = scratchProblems(`${LAUNCHER}await spawnScratchOffice(process.execPath, ["src/server/main.ts"], { env: { HOME: home, HERDR_SOCKET_PATH: '/nonexistent', HERDR_BIN_PATH: '/usr/bin/false', INBOX_PRESENCE_DISCOVERY: '0', INBOX_BROWSER_CLEANUP: '1' } });`);
  assert.deepEqual(missing, ['spawnScratchOffice call 1 lacks INBOX_CODEX_ACCOUNT_POLLING="0"', 'spawnScratchOffice call 1 lacks INBOX_BROWSER_CLEANUP="0"']);
  assert.match(scratchProblems(`import { spawnScratchOffice } from "./elsewhere.ts";\nawait spawnScratchOffice(process.execPath, [], { env: ${ISOLATED} });`).join("\n"), /must come from/);
  assert.match(scratchProblems(`const response = await fetch("http://localhost:4871/api/state");`).join("\n"), /starts no office/);
  assert.match(scratchProblems(`${LAUNCHER}await spawnScratchOffice(process.execPath, [], { env: ${ISOLATED} });\nconst out = process.env.OUT ?? join(homedir(), ".review-inbox/handoffs/x");`).join("\n"), /real ~\/\.review-inbox/);
  assert.match(scratchProblems(`process.env.HOME = home; process.env.HERDR_SOCKET_PATH = '/nonexistent'; process.env.HERDR_BIN_PATH = '/usr/bin/false';\ncreateInboxServer(inbox, null, { port }).listen(port);`).join("\n"), /in-process office lacks INBOX_CODEX_ACCOUNT_POLLING/);
});

// Still default their screenshots into the real ~/.review-inbox; each leaves this list when it moves to a temp dir.
const HOME_OUTPUT_PENDING = ["credits.browser.mjs", "gym-pingpong.browser.mjs", "gym.browser.mjs", "regulars.browser.mjs", "wilds.browser.mjs"];
const HOME_OUTPUT = "writes under the real ~/.review-inbox by default";

test("every test/*.browser.mjs starts its office isolated through the scratch launcher or in-process", () => {
  const dir = import.meta.dirname;
  const scripts = readdirSync(dir).filter((f) => f.endsWith(".browser.mjs"));
  assert.ok(scripts.length > 0);
  const found = scripts.map((f) => [f, scratchProblems(readFileSync(join(dir, f), "utf8"))] as const);
  const problems = found.flatMap(([f, ps]) => ps.filter((p) => !(p === HOME_OUTPUT && HOME_OUTPUT_PENDING.includes(f))).map((p) => `${f}: ${p}`));
  assert.deepEqual(problems, []);
  const pending = found.filter(([, ps]) => ps.includes(HOME_OUTPUT)).map(([f]) => f);
  assert.deepEqual(pending, HOME_OUTPUT_PENDING, "a script that no longer writes into ~/.review-inbox leaves HOME_OUTPUT_PENDING");
});
