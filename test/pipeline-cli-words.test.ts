import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { pipelineCommand } from "../src/cli/pipeline.ts";
import { tempDir } from "./helpers.ts";

// Run 5a66bc07's visual step (2026-12-21): a crew member built `S="$S --screenshot $f"` in a loop and ran
// `inbox pipeline report RUN visual --report R $S`. The Bash tool's zsh never splits an unquoted $S, so the seven pairs
// reached the CLI as one word, which it took as a positional and dropped: the report went in with no screenshots, and
// every done after it was refused for a missing artifact. A word past what the operation takes is now refused, unsent.

const ZSH = "/bin/zsh";
const INBOX = resolve("bin/inbox");

/** A stand-in office that only counts what reaches it (never the real one on 4870). */
async function stub(t: { after: (fn: () => unknown) => void }) {
  let requests = 0;
  const server = createServer((req, res) => { requests++; req.resume(); res.writeHead(500, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "stub" })); });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  t.after(() => new Promise<void>(done => server.close(() => done())));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests: () => requests };
}

test("a report whose --screenshot flags arrive as one unsplit zsh word is refused with nothing sent; an array reaches the office", { skip: existsSync(ZSH) ? false : "no zsh here" }, async t => {
  const dir = tempDir(t, "pipeline-cli-words");
  for (const name of ["report.md", "a.png", "b.png"]) writeFileSync(join(dir, name), "x\n");
  const office = await stub(t);
  // Asynchronously, so the stand-in office in this process can answer while the CLI runs.
  const run = (line: string) => new Promise<{ status: number | null; stderr: string }>(done => {
    const child = spawn(ZSH, ["-f", "-c", line], { cwd: dir, stdio: ["ignore", "ignore", "pipe"],
      env: { PATH: process.env.PATH, INBOX_URL: office.url, NODE: process.execPath, INBOX, HERDR_SOCKET_PATH: "/nonexistent", HERDR_BIN_PATH: "/usr/bin/false" } });
    let stderr = ""; child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
    child.on("close", status => done({ status, stderr }));
  });
  const flags = `--report report.md --notes "7 frames" --harness manual --session crew`;

  const unsplit = await run(`S=""; for f in *.png; do S="$S --screenshot $f"; done; "$NODE" "$INBOX" pipeline report RUN visual ${flags} $S`);
  assert.notEqual(unsplit.status, 0, "refused");
  assert.match(unsplit.stderr, /pipeline report takes RUN NODE; nothing was sent, since " --screenshot a\.png --screenshot b\.png" would not be read/);
  assert.match(unsplit.stderr, /pass each flag and its value as its own word/);
  assert.equal(office.requests(), 0, "nothing reached the office");

  const array = await run(`a=(); for f in *.png; do a+=(--screenshot "$f"); done; "$NODE" "$INBOX" pipeline report RUN visual ${flags} "\${a[@]}"`);
  assert.doesNotMatch(array.stderr, /would not be read/);
  assert.ok(office.requests() > 0, `the array form is read and goes to the office: ${array.stderr}`);
});

test("each pipeline operation refuses a word past what it takes, before anything is sent", async () => {
  const session = { harness: "manual" as const, sessionId: "crew", cwd: "/nonexistent" };
  const before = process.env.INBOX_URL; process.env.INBOX_URL = "http://127.0.0.1:9";
  try {
    for (const [args, takes] of [[["done", "RUN", "visual", "extra"], "RUN NODE"], [["assign", "RUN", "visual", "omar", "extra"], "RUN NODE AGENT"],
      [["branch", "RUN", "--select x=y"], "RUN"], [["status", "RUN", "visual"], "RUN"], [["reopen", "RUN", "visual", "x"], "RUN NODE"]] as const) {
      await assert.rejects(pipelineCommand([...args], { notes: "n" }, session), (err: Error) => {
        assert.match(err.message, new RegExp(`pipeline ${args[0]} takes ${takes}; nothing was sent, since "${args.at(-1)}" would not be read`)); return true;
      }, args.join(" "));
    }
  } finally { if (before === undefined) delete process.env.INBOX_URL; else process.env.INBOX_URL = before; }
});
