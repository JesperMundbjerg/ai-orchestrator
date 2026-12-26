// What is typed: `npm run release`. It makes objects and moves one branch, main-pr. It never pushes main, never merges a PR
// and never touches a branch or a checkout here: merging is the founder's. The agent writes the text; everything that has to
// be exact is done here.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { gitIn, short, Stop, type Git } from "../land/git.ts";
import { failedLog, openPr, said, writePr, type Pr } from "./github.ts";
import { commitsIn, DEV, fetchBranches, filesIn, MAIN, nothingNew, PR_BRANCH, rangeOf, treeOf, type Range } from "./range.ts";

export const USAGE = `npm run release                shows what dev has that main does not, and the open PR with its checks; changes nothing
npm run release -- open --body FILE --title "TEXT" [--dev SHA]
    opens the release PR to main, or updates the open one. --dev: the dev commit the text was written for (dev's head without it)
npm run release -- checks      waits until the PR's checks have finished; exit code 0 only when all are green
It never pushes main and never merges: that is the founder's.`;

/** GitHub takes no longer text. */
const BODY_LIMIT = 65_536;
const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
const env = (name: string, fallback: number) => Number(process.env[name] ?? fallback);

export async function release(cwd: string, argv: readonly string[], print: (line: string) => void = console.log): Promise<number> {
  try {
    const { values, positionals } = parse(argv);
    const [word, ...rest] = positionals;
    const given = values.body !== undefined || values.title !== undefined || values.dev !== undefined;
    if (values.help) { print(USAGE); return 0; }
    if (rest.length || (word !== "open" && given) || ![undefined, "open", "checks"].includes(word)) { print(USAGE); return 2; }
    const top = gitIn(cwd)(["rev-parse", "--show-toplevel"]).out;
    const git = gitIn(top);
    if (word === "checks") return await checks(git, top, print);
    if (word === undefined) return show(git, top, print);
    if (!values.body || !values.title) { print(`open needs --body and --title.\n\n${USAGE}`); return 2; }
    return open(git, top, { body: resolve(cwd, values.body), title: values.title, dev: values.dev }, print);
  } catch (err) {
    if (!(err instanceof Stop)) throw err;
    print(`STOPPED: ${err.message}`);
    return 1;
  }
}

function parse(argv: readonly string[]) {
  try {
    return parseArgs({ args: [...argv], allowPositionals: true, strict: true, options: { body: { type: "string" }, title: { type: "string" }, dev: { type: "string" }, help: { type: "boolean" } } });
  } catch (err) { throw new Stop(`${(err as Error).message}\n\n${USAGE}`); }
}

/** The repository's page on GitHub, without whatever the remote's address holds besides it. */
function webOf(git: Git): string | null {
  const m = /github\.com[:/]([^/]+)\/(.+?)(?:\.git)?\/?$/.exec(git(["config", "--get", "remote.origin.url"], { ok: [0, 1] }).out);
  return m ? `https://github.com/${m[1]}/${m[2]}` : null;
}

function show(git: Git, top: string, print: (line: string) => void): number {
  const at = fetchBranches(git);
  let code = 0;
  try {
    const r = rangeOf(git, at);
    if (nothingNew(git, r)) print(`Nothing to release: main (${short(r.main)}) has everything dev (${short(r.ship)}) has.`);
    else sayRange(git, r, print);
  } catch (err) { if (!(err instanceof Stop)) throw err; print(`Cannot be released now: ${err.message}`); code = 1; }
  const pr = openPr(top);
  print(`\n${pr ? said(pr) : "No release PR is open."}`);
  if (pr) for (const c of pr.checks) print(`  ${c.state}: ${c.name} ${c.url}`);
  if (pr && treeOf(git, at.dev) !== treeOf(git, at.pr ?? at.main)) print("  It does not hold everything dev has now.");
  return code;
}

function sayRange(git: Git, r: Range, print: (line: string) => void): void {
  const commits = commitsIn(git, r); const files = filesIn(git, r); const web = webOf(git);
  print(`dev:  ${r.ship}\nmain: ${r.main}\nNew on dev since ${short(r.base)}: ${plural(commits.length, "commit")}, ${plural(files.length, "file")}, +${files.reduce((n, f) => n + f.added, 0)} -${files.reduce((n, f) => n + f.removed, 0)}\n`);
  for (const c of commits) print(`  ${short(c.sha)} ${c.subject.slice(0, 160)}`);
  const areas = new Map<string, typeof files>();
  for (const f of files) { const area = f.path.split("/").slice(0, -1).slice(0, 3).join("/") || "(top folder)"; areas.set(area, [...(areas.get(area) ?? []), f]); }
  print("\nBy area:");
  for (const [area, list] of [...areas].sort(([, a], [, b]) => b.reduce((n, f) => n + f.added + f.removed, 0) - a.reduce((n, f) => n + f.added + f.removed, 0))) print(`  ${area}: ${plural(list.length, "file")}, +${list.reduce((n, f) => n + f.added, 0)} -${list.reduce((n, f) => n + f.removed, 0)}`);
  const gone = files.filter((f) => f.status === "D");
  if (gone.length) print(`\nDeleted: ${gone.map((f) => f.path).join(", ")}`);
  print(`\nRead on: git log ${short(r.base)}..${short(r.ship)}, git diff ${short(r.main)} ${short(r.ship)} -- PATH`);
  if (web) print(`Link a file: ${web}/blob/${r.ship}/PATH#L10`);
  print(`Then: npm run release -- open --dev ${r.ship.slice(0, 12)} --title "…" --body FILE`);
}

/** The text as it is sent. A link to a file must be to one the release has, at the released commit. */
function readBody(git: Git, file: string, r: Range): string {
  let body: string;
  try { body = readFileSync(file, "utf8"); } catch { throw new Stop(`there is no text in ${file}`); }
  if (!body.trim()) throw new Stop(`${file} is empty`);
  if (body.length > BODY_LIMIT) throw new Stop(`${file} has ${body.length} characters, and GitHub takes at most ${BODY_LIMIT}`);
  const web = webOf(git);
  const wrong: string[] = [];
  if (web) for (const m of body.matchAll(new RegExp(`${web.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/blob/([^/\\s)]+)/([^\\s)#?>"]+)`, "gi"))) {
    let path = m[2]!;
    try { path = decodeURIComponent(path); } catch { /* as it is written */ }
    if (m[1] !== r.ship) wrong.push(`${path} is linked at ${m[1]!.slice(0, 12)}, not at ${r.ship}`);
    else if (git(["cat-file", "-e", `${r.ship}:${path}`], { ok: [0, 1, 128] }).code !== 0) wrong.push(`${path} is not in ${short(r.ship)}`);
  }
  if (wrong.length) throw new Stop(`the text links to what the release does not have: ${wrong.slice(0, 10).join("; ")}`);
  return body;
}

/** Whether main-pr holds this release already: the same tree on the same main. Then its checks count, and nothing is pushed. */
const holds = (git: Git, pr: string | null, r: Range): boolean =>
  !!pr && treeOf(git, pr) === treeOf(git, r.ship) && git(["log", "-1", "--format=%P", pr]).out === r.main;

function open(git: Git, top: string, o: { body: string; title: string; dev?: string }, print: (line: string) => void): number {
  const title = o.title.trim();
  if (!title || /[\r\n]/.test(title) || title.length > 200) throw new Stop("the title is one line of at most 200 characters");
  const at = fetchBranches(git);
  const r = rangeOf(git, at, o.dev);
  if (nothingNew(git, r)) throw new Stop(`nothing to release: main (${short(r.main)}) has everything ${short(r.ship)} has`);
  readBody(git, o.body, r);
  // Asked before anything is pushed, so a gh that is not signed in stops it with nothing changed.
  const before = openPr(top);
  let commit = at.pr;
  if (holds(git, at.pr, r)) print(`${PR_BRANCH} has this release already (${short(at.pr!)}): only the text is updated`);
  else {
    const made = git(["commit-tree", treeOf(git, r.ship), "-p", r.main, "-F", "-"], { input: `${title}\n\nReleases ${DEV} at ${r.ship}.\n` }).out;
    // The lease is what origin had a moment ago: another release's push meanwhile is not overwritten.
    git(["push", "-q", `--force-with-lease=refs/heads/${PR_BRANCH}:${at.pr ?? ""}`, "origin", `${made}:refs/heads/${PR_BRANCH}`], { timeout: 180_000 });
    commit = made;
    print(`${PR_BRANCH} is ${short(made)}: the tree of ${DEV} ${short(r.ship)} on ${MAIN} ${short(r.main)}`);
  }
  try { writePr(top, before, title, o.body); } catch (err) { throw new Stop(`${(err as Error).message}\n${PR_BRANCH} is at ${short(commit!)}, but the PR's text is not ${before ? "updated" : "there"}. The same command goes on from here.`); }
  const pr = openPr(top);
  if (!pr) throw new Stop("gh reported no error, but no release PR is open");
  print(`${before ? "Updated" : "Opened"} ${said(pr)}`);
  const newer = commitsIn(git, { ...r, base: r.ship, ship: r.dev }).length;
  if (newer) print(`${plural(newer, "newer commit")} on ${DEV} ${newer === 1 ? "is" : "are"} not in it`);
  print("Now: npm run release -- checks (run it in the background: it waits for them). Merging is the founder's.");
  return 0;
}

async function checks(git: Git, top: string, print: (line: string) => void): Promise<number> {
  const every = env("RELEASE_POLL_MS", 20_000); const none = env("RELEASE_NO_CHECKS_MS", 5 * 60_000); const limit = env("RELEASE_CHECKS_MS", 90 * 60_000);
  const from = Date.now(); let last = ""; let faults = 0;
  for (;;) {
    let pr: Pr | null = null;
    // GitHub not answering once is no result; three times in a row is.
    try { pr = openPr(top); faults = 0; } catch (err) { if (++faults === 3) throw err; await sleep(every); continue; }
    if (!pr) throw new Stop("no release PR is open");
    const head = git(["ls-remote", "origin", `refs/heads/${PR_BRANCH}`], { timeout: 60_000 }).out.split(/\s/)[0];
    // Right after a push GitHub may still show the commit before it, with that one's checks.
    const known = pr.head === head ? pr.checks : [];
    if (said(pr) !== last) { last = said(pr); print(last); }
    if (known.length && known.every((c) => c.state !== "pending")) {
      const failed = known.filter((c) => c.state === "fail");
      for (const c of known) print(`  ${c.state}: ${c.name} ${c.url}`);
      for (const c of failed) { const log = failedLog(top, c); print(`\nFAILED: ${c.name} ${c.url}${log ? `\n${log}` : ""}`); }
      print(failed.length ? `\n${failed.length} of ${known.length} checks failed.` : `\nAll ${plural(known.length, "check")} green. Merging is the founder's.`);
      return failed.length ? 1 : 0;
    }
    if (!known.length && Date.now() - from >= none) throw new Stop(`no check has started for ${short(head ?? "")} in ${Math.round(none / 60_000)} minutes`);
    if (Date.now() - from >= limit) throw new Stop(`the checks have not finished in ${Math.round(limit / 60_000)} minutes`);
    await sleep(every);
  }
}
