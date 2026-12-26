// Compiles the small window's Mac program (panel.swift) into the office's own data folder, once per version of its source.
// Nothing is installed: without Apple's compiler on the Mac the office keeps the browser's small window.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SOURCE = fileURLToPath(new URL("./panel.swift", import.meta.url));

/**
 * Apple's Swift compiler, or null. /usr/bin/swiftc is always there and offers to install the tools when they are not, so
 * it is never asked: only a compiler that is really in the chosen developer folder counts.
 */
export function swiftCompiler(): Promise<string | null> {
  if (process.platform !== "darwin") return Promise.resolve(null);
  return new Promise((resolve) => execFile("/usr/bin/xcode-select", ["-p"], { timeout: 5_000 }, (err, out) => {
    const dir = out.trim();
    if (err || !dir) return resolve(null);
    resolve([join(dir, "usr/bin/swiftc"), join(dir, "Toolchains/XcodeDefault.xctoolchain/usr/bin/swiftc")].some((p) => existsSync(p)) ? "/usr/bin/xcrun" : null);
  }));
}

/** The program for this source, compiled when it is not there yet; it rejects with the compiler's first error. */
export async function buildPanel(dir: string, compiler: string): Promise<string> {
  const version = createHash("sha256").update(readFileSync(SOURCE)).digest("hex").slice(0, 12);
  const program = join(dir, `small-window-${version}`);
  if (existsSync(program)) return program;
  mkdirSync(dir, { recursive: true });
  const aside = `${program}.${process.pid}.tmp`;
  await new Promise<void>((resolve, reject) => execFile(compiler, ["swiftc", "-O", SOURCE, "-o", aside], { timeout: 180_000 }, (err, _out, said) => {
    if (!err) return resolve();
    rmSync(aside, { force: true });
    reject(new Error(/error: (.*)/.exec(said)?.[1] ?? err.message.split("\n")[0]));
  }));
  renameSync(aside, program);
  for (const old of readdirSync(dir)) if (/^small-window-[0-9a-f]{12}$/.test(old) && join(dir, old) !== program) rmSync(join(dir, old), { force: true });
  return program;
}
