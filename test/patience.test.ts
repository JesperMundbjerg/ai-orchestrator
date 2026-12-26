// The product's short limits in a test process (src/shared/patience.ts, test/patient.ts): nothing but a test can lengthen them.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { limit } from "../src/shared/patience.ts";
import { PATIENT_MS } from "./patient.ts";

const root = join(import.meta.dirname, "..");

test("an office or a command has the limits as written, whatever its environment says; a test process is patient, never less so", () => {
  const script = `import { limit } from ${JSON.stringify(join(root, "src/shared/patience.ts"))}; console.log(limit(5000));`;
  const env = { ...process.env, INBOX_PATIENCE: "120000", PATIENT_MS: "120000", NODE_ENV: "test" };
  assert.equal(execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env }).trim(), "5000");
  assert.equal(limit(5000), PATIENT_MS);
  assert.equal(limit(PATIENT_MS * 2), PATIENT_MS * 2);
});

test("nothing the office, its commands, its page or its scripts run asks for a test's patience", () => {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules") continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else files.push(path);
    }
  };
  for (const dir of ["src", "bin", "scripts", "integrations"]) walk(join(root, dir));
  const naming = files.filter((path) => /testPatience|test\/patient/.test(readFileSync(path, "utf8"))).map((path) => path.slice(root.length + 1));
  assert.deepEqual(naming, ["src/shared/patience.ts"]);
});
