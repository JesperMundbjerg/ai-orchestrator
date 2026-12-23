// The live half of `npm run land`: whether the running office is the branch's code, server and pages both, whether now is
// a quiet moment to restart it, and the checked database backup before a restart that brings a migration.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import type { WorldAgent, WorldTeam } from "../../../src/shared/types.ts";
import { differs, short, Stop, tipAt, type Git } from "./git.ts";

/** What a running server has read, and what the pages are built from. A shared file is in both. */
export const SERVER_PATHS = ["src", ":(exclude)src/ui", "package-lock.json"] as const;
export const PAGE_PATHS = ["src/ui", "src/shared", "vite.config.ts", "tsconfig.json", "package-lock.json"] as const;

/** Written into dist by restart-office after its build (`{sha, clean}`); any other build empties dist and it is gone. */
export const BUILT_FROM = "built-from.json";

export interface Live { live: boolean; down: boolean; why: string }

export function builtFrom(dist: string): string | null {
  try {
    const kept = JSON.parse(readFileSync(join(dist, BUILT_FROM), "utf8")) as { sha?: unknown; clean?: unknown };
    return typeof kept.sha === "string" && kept.clean === true ? kept.sha : null;
  } catch { return null; }
}

/**
 * Whether the office runs `tip`: the server is what the branch held when its process started, by the reflog, whoever
 * started it; the pages are what dist says it was built from. Commits that change neither leave it live.
 */
export async function liveness(git: Git, o: { main: string; branch: string; tip: string; office: () => { pid: number; start: number | null } | null; answers: () => Promise<boolean> }): Promise<Live> {
  const now = o.office();
  if (!now) return { live: false, down: true, why: "no office is running" };
  const known = (sha: string | null) => sha !== null && git(["cat-file", "-e", `${sha}^{commit}`], { ok: [0, 1, 128] }).code === 0;
  const server = now.start === null ? null : tipAt(git, o.branch, now.start);
  const pages = builtFrom(join(o.main, "dist"));
  const old: string[] = [];
  if (!known(server)) old.push("which commit its server runs cannot be told");
  else if (differs(git, server!, o.tip, SERVER_PATHS)) old.push(`its server runs ${short(server!)}`);
  if (!known(pages)) old.push("which commit its pages were built from is not recorded");
  else if (differs(git, pages!, o.tip, PAGE_PATHS)) old.push(`its pages were built from ${short(pages!)}`);
  if (old.length) return { live: false, down: false, why: old.join(", and ") };
  if (!(await o.answers())) return { live: false, down: false, why: `the office (pid ${now.pid}) does not answer` };
  return { live: true, down: false, why: `server and pages of the office (pid ${now.pid}) are at ${short(o.tip)}` };
}

/**
 * Who hears of a restart beforehand: whoever leads a team that is working. Not the one who lands (`me`, null when that is
 * no agent), who knows, and nobody can write to themself.
 */
export function leadsToWarn(world: { teams: Pick<WorldTeam, "id" | "status">[]; agents: Pick<WorldAgent, "id" | "name" | "teamId" | "role" | "status">[] }, me: string | null): string[] {
  const working = new Set(world.teams.filter((t) => t.status === "working").map((t) => t.id));
  return world.agents.filter((a) => a.teamId !== null && working.has(a.teamId) && a.role === "lead" && a.status !== "offline" && a.id !== me).map((a) => a.name);
}

export type Quiet = { quiet: true } | { quiet: false; tell: boolean; why: string };

/** Quiet: no pipeline moved for `quietMs` and nobody holds a land slot. `tell` false when it cannot be told, which is never quiet. */
export function quietNow(database: string, quietMs: number, now = Date.now()): Quiet {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(database, { readOnly: true });
    db.exec("PRAGMA busy_timeout = 5000");
    const times = (db.prepare("SELECT json_extract(snapshot, '$.updatedAt') AS at FROM pipeline_runs UNION ALL SELECT at FROM pipeline_land_reports").all() as { at: string | null }[]).map((r) => Date.parse(r.at ?? ""));
    if (times.some(Number.isNaN)) return { quiet: false, tell: false, why: "a pipeline's time cannot be read" };
    const held = (db.prepare("SELECT agent_name, expires_at FROM capture_lease_holders WHERE resource = 'land'").all() as { agent_name: string; expires_at: string }[])
      .filter((h) => !(Date.parse(h.expires_at) <= now)).map((h) => h.agent_name);
    if (held.length) return { quiet: false, tell: true, why: `${held.join(", ")} holds a land slot` };
    const age = now - times.reduce((a, b) => Math.max(a, b), 0);
    return age > quietMs ? { quiet: true } : { quiet: false, tell: true, why: `a pipeline moved ${Math.max(0, Math.round(age / 1000))} s ago` };
  } catch (err) {
    return { quiet: false, tell: false, why: (err as Error).message };
  } finally { db?.close(); }
}

/** The schema version the code in `dir` brings a database to; null when it has none. */
export function schemaOf(dir: string): number | null {
  const file = join(dir, "src/server/schema/migrations.ts");
  if (!existsSync(file)) return null;
  const r = spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", "const m = await import(process.argv[1]); console.log(m.MIGRATIONS.length)", file], { encoding: "utf8", cwd: dir });
  const n = Number(r.stdout.trim());
  if (r.status !== 0 || !Number.isInteger(n) || n < 1) throw new Stop(`the schema version of ${file} cannot be read: ${r.stderr.trim().slice(0, 300)}`);
  return n;
}

const versionOf = (db: DatabaseSync) => Number(db.prepare("PRAGMA user_version").get()!.user_version);

/**
 * When the code in `dir` would migrate the database: a backup in `folder`, opened and checked. Null when it would not.
 * It throws when the backup is not good, and leaves no file that looks like one. The newest three are kept.
 */
export async function backupIfMigrating(database: string, dir: string, folder: string): Promise<string | null> {
  const to = schemaOf(dir);
  if (to === null || !existsSync(database)) return null;
  const source = new DatabaseSync(database, { readOnly: true });
  try {
    source.exec("PRAGMA busy_timeout = 10000");
    const version = versionOf(source);
    if (version === to) return null;
    if (version > to) throw new Stop(`the database is at schema ${version}, newer than this code's ${to}: the office would not start`);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const good = join(folder, `schema-${version}-${new Date().toISOString().replace(/[:.]/g, "-")}.sqlite`);
    const part = `${good}.part`;
    try {
      await backup(source, part);
      const copy = new DatabaseSync(part);
      try {
        // In one file of its own, so nothing beside it is needed to read it.
        copy.exec("PRAGMA journal_mode = DELETE");
        const check = Object.values(copy.prepare("PRAGMA quick_check").get()!)[0];
        if (check !== "ok") throw new Error(`quick_check says ${String(check).slice(0, 200)}`);
        if (versionOf(copy) !== version) throw new Error(`it is at schema ${versionOf(copy)}, not ${version}`);
      } finally { copy.close(); }
      renameSync(part, good);
    } catch (err) {
      for (const end of ["", "-wal", "-shm", "-journal"]) rmSync(`${part}${end}`, { force: true });
      throw new Stop(`the database backup before the migration from schema ${version} to ${to} failed: ${(err as Error).message}`);
    }
    const kept = readdirSync(folder).filter((f) => /^schema-\d+-.*\.sqlite$/.test(f)).sort((a, b) => statSync(join(folder, b)).mtimeMs - statSync(join(folder, a)).mtimeMs);
    for (const old of kept.slice(3)) rmSync(join(folder, old), { force: true });
    return good;
  } finally { source.close(); }
}
