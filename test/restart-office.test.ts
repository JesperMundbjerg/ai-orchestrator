import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseSettings, envFromPs, isOffice, officeEnv, parseEnvFile, stopKeptAwake, type AwakeDeps } from "../scripts/restart-office.ts";

test("office.env is KEY=VALUE lines; comments, export and quotes are allowed", () => {
  const vars = parseEnvFile(`# herdr for the live office
export HERDR_BIN_PATH=/opt/homebrew/bin/herdr

HERDR_SOCKET_PATH="/Users/me/.config/herdr/sessions/a b/herdr.sock"
not a line
=nokey
`);
  assert.deepEqual(vars, { HERDR_BIN_PATH: "/opt/homebrew/bin/herdr", HERDR_SOCKET_PATH: "/Users/me/.config/herdr/sessions/a b/herdr.sock" });
});

test("each herdr setting comes from the environment, else office.env, else the running office", () => {
  const running = envFromPs("node src/server/main.ts TERM=xterm HERDR_BIN_PATH=/run/herdr HERDR_SOCKET_PATH=/run/herdr.sock PWD=/x", ["HERDR_BIN_PATH", "HERDR_SOCKET_PATH"]);
  assert.deepEqual(running, { HERDR_BIN_PATH: "/run/herdr", HERDR_SOCKET_PATH: "/run/herdr.sock" });
  assert.deepEqual(chooseSettings({ env: { HERDR_BIN_PATH: "/env/herdr" }, file: { HERDR_BIN_PATH: "/file/herdr", HERDR_SOCKET_PATH: "/file.sock" }, running }), {
    settings: { HERDR_BIN_PATH: "/env/herdr", HERDR_SOCKET_PATH: "/file.sock" },
    missing: [],
  });
  assert.deepEqual(chooseSettings({ env: {}, file: {}, running }).settings, running);
});

test("a setting nobody has is named, rather than guessed", () => {
  const { missing } = chooseSettings({ env: { HERDR_BIN_PATH: "" }, file: { HERDR_SOCKET_PATH: "/s.sock" }, running: {} });
  assert.deepEqual(missing, ["HERDR_BIN_PATH"]);
});

test("only node running src/server/main.ts is taken for the office", () => {
  assert.equal(isOffice("node src/server/main.ts"), true);
  assert.equal(isOffice("/opt/homebrew/bin/node --watch /Users/me/review-inbox/src/server/main.ts"), true);
  assert.equal(isOffice("node node_modules/vite/bin/vite.js"), false);
  assert.equal(isOffice("python3 -m http.server 4870"), false);
  assert.equal(isOffice("node src/server/main.ts.bak"), false);
  assert.equal(isOffice(""), false);
});

test("an office restarted from an agent's shell gets the office's settings and nothing of that session", () => {
  const shell = {
    HOME: "/Users/me", PATH: "/usr/bin", INBOX_PORT: "4999", INBOX_DATA_DIR: "/data", INBOX_BROWSER_CLEANUP: "0", CLAUDE_CONFIG_DIR: "/claude",
    CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "s", CLAUDE_CODE_MESSAGING_TOKEN: "t", CLAUDE_EFFORT: "medium", HERDR_PANE_ID: "w1:p1", CODEX_THREAD_ID: "c",
    PI_SESSION_FILE: "/pi", INBOX_URL: "http://127.0.0.1:1", INBOX_LAUNCHAGENT_RUN: "x", REVIEW_INBOX_TEST_SLOT_TOKEN: "q", ANTHROPIC_API_KEY: "k", NODE_OPTIONS: "--inspect",
  };
  assert.deepEqual(officeEnv(shell, { HTTPS_PROXY: "http://proxy", INBOX_PRESENCE_DISCOVERY: "0" }, { HERDR_BIN_PATH: "/herdr", HERDR_SOCKET_PATH: "/s.sock" }), {
    HOME: "/Users/me", PATH: "/usr/bin", INBOX_PORT: "4999", INBOX_DATA_DIR: "/data", INBOX_BROWSER_CLEANUP: "0", CLAUDE_CONFIG_DIR: "/claude",
    HTTPS_PROXY: "http://proxy", INBOX_PRESENCE_DISCOVERY: "0", INBOX_CODEX_ACCOUNT_POLLING: "1", INBOX_LAUNCHAGENT: "1",
    HERDR_BIN_PATH: "/herdr", HERDR_SOCKET_PATH: "/s.sock",
  });
});

/** A stand-in for ps and caffeinate: no test starts the real one. */
function awake(commands: string | null, start?: () => void) {
  const did: string[] = [];
  const deps: AwakeDeps = { commands: () => commands, start: (args) => { did.push(args.join(" ")); start?.(); } };
  return { did, deps, stop: async () => { did.push("stop"); } };
}

test("a restart holds on to what the old office kept the Mac awake with, from before it stops", async () => {
  const mains = awake("/sbin/launchd\n/usr/bin/caffeinate -i -s -w 4321\nnode src/server/main.ts\n");
  await stopKeptAwake(4321, mains.stop, mains.deps);
  assert.deepEqual(mains.did, ["-i -s -t 60", "stop"]);
  const battery = awake("/usr/bin/caffeinate -i -w 4321\n");
  await stopKeptAwake(4321, battery.stop, battery.deps);
  assert.deepEqual(battery.did, ["-i -t 60", "stop"]);
  const unread = awake(null);
  await stopKeptAwake(4321, unread.stop, unread.deps);
  assert.deepEqual(unread.did, ["-i -s -t 60", "stop"], "ps said nothing: held anyway");
});

test("an office that held nothing, another program's keep-awake, and a scratch or missing office leave the Mac as it was", async () => {
  for (const [office, commands] of [[4321, "node src/server/main.ts\n"], [4321, "/usr/bin/caffeinate -i -s -w 43210\ncaffeinate -i\n"], [null, "/usr/bin/caffeinate -i -s -w 4321\n"], [null, null]] as const) {
    const mac = awake(commands);
    await stopKeptAwake(office, mac.stop, mac.deps);
    assert.deepEqual(mac.did, ["stop"]);
  }
});

test("a keep-awake that cannot start never stops a restart; a stop that fails is still said", async () => {
  const mac = awake("/usr/bin/caffeinate -i -s -w 4321\n", () => { throw new Error("spawn EAGAIN"); });
  await stopKeptAwake(4321, mac.stop, mac.deps);
  assert.deepEqual(mac.did, ["-i -s -t 60", "stop"]);
  await assert.rejects(stopKeptAwake(4321, async () => { throw new Error("would not stop"); }, awake("").deps), /would not stop/);
});
