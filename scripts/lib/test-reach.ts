// Which tests a change can affect, for `npm run test:changed`. A test reaches a file when its own code, or code it
// reaches, imports it or names it by path: tests spawn the CLI and the server, and read docs, scripts and fixtures, so
// imports alone miss some. Names are the string literals of the parsed source (never comments): one literal, or the
// literals side by side in a call (`join(dir, "..", "bin", "inbox")`), read against the file's folder and the root. A
// folder named that way reaches every file in it, for a test that reads them all; those files are read, not run, so
// what they import is not followed. Naming too much only runs a test too many.

import { posix } from "node:path";
import ts from "typescript";

/** The files one source file reaches directly: run or read (`files`), folders read whole, and imports of types alone. */
export interface Reach { files: string[]; folders: string[]; types: string[] }

/** A change these files make can reach any test, or no import or path says which. */
const EVERYTHING = [/^package(-lock)?\.json$/, /^tsconfig[^/]*\.json$/, /^\.nvmrc$/, /^scripts\/(test-[\w-]+|lib\/test-[\w-]+)\.ts$/];

const CODE = /\.(?:[cm]?[jt]s|tsx|jsx)$/;
const isTest = (file: string) => /^test\/(?:.*\/)?[^/]+\.test\.ts$/.test(file);
/** Calls whose literal argument is a path even when it is one plain word ("docs"). */
const PATH_CALL = /^(?:join|resolve|URL|readdir(?:Sync)?|opendir(?:Sync)?)$/;

/** The files of a repository as the resolver sees them: every path, and every folder holding one. */
export class Files {
  readonly all: ReadonlySet<string>;
  private readonly folders = new Set<string>();
  constructor(files: Iterable<string>) {
    this.all = new Set(files);
    for (const file of this.all) for (let d = posix.dirname(file); d !== "."; d = posix.dirname(d)) this.folders.add(d);
  }
  isFolder(path: string): boolean { return this.folders.has(path); }
  /** An import specifier's file: as written, or with an extension left out as Vite allows. */
  module(from: string, specifier: string): string | null {
    if (!specifier.startsWith(".")) return null;
    const path = posix.join(posix.dirname(from), specifier.replace(/[?#].*$/, ""));
    return [path, `${path}.ts`, `${path}.tsx`, `${path}/index.ts`].find((p) => this.all.has(p)) ?? null;
  }
}

/** What one source file names, from its text. */
export function reachOf(file: string, text: string, files: Files): Reach {
  // A plain word ("src") is often a folder a test makes for itself: it counts beside the file (`join(import.meta.dirname,
  // "fixtures")`), or in an array of a test that lists folders. Such a test may also list the folder it is in.
  const lists = /\b(?:readdir|opendir|glob)(?:Sync)?\(/.test(text) && !file.startsWith("src/");
  const run = new Set<string>(); const folders = new Set<string>(); const types = new Set<string>();
  /** `whole`: no further literal follows, so a folder is what the call names and not a step on the way to a file. */
  const name = (words: readonly string[], inPathCall: boolean, inList = false, whole = true) => {
    const path = words.join("/").replace(/^file:\/\//, "").replace(/[?#].*$/, "");
    // Dots and slashes alone name no file: a working folder ("..") is where a test runs something, not what it reads.
    if (!/\w/.test(path) || path.length > 300 || /[\n\0]/.test(path)) return;
    for (const base of [posix.dirname(file), "."]) {
      const at = posix.normalize(posix.join(base, path)).replace(/\/$/, "");
      // The app's own code names other projects' files from their root (AGENTS.md, .claude, package.json), not ours.
      if (base === "." && file.startsWith("src/") && !/^(?:src|bin|integrations)\//.test(at)) continue;
      if (files.all.has(at)) run.add(at);
      else if (whole && files.isFolder(at) && (inList || (inPathCall && base !== ".") || words.length > 1 || path.includes("/"))) folders.add(at);
    }
  };
  if (lists && /URL\("\.\/?", import\.meta\.url\)|import\.meta\.dirname\s*[);]/.test(text)) folders.add(posix.dirname(file));
  const literal = (node: ts.Node | undefined): string | null => (node && ts.isStringLiteralLike(node) ? node.text : null);
  if (!CODE.test(file)) {
    // A page or a stylesheet: what its attributes and url()s name. Prose and data name files without running them.
    if (/\.(?:html|css)$/.test(file)) for (const m of text.matchAll(/["'(]([^"'()\s]+)["')]/g)) name([m[1]!.replace(/^\//, "")], false);
    return { files: [...run], folders: [...folders], types: [] };
  }
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, /x$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const specifier = literal(node.moduleSpecifier);
      const target = specifier === null ? null : files.module(file, specifier);
      const typeOnly = ts.isImportDeclaration(node) ? node.importClause?.isTypeOnly === true : node.isTypeOnly;
      if (target) (typeOnly ? types : run).add(target);
      if (specifier !== null) return;
    }
    if (ts.isImportTypeNode(node)) {
      const specifier = ts.isLiteralTypeNode(node.argument) ? literal(node.argument.literal) : null;
      const target = specifier === null ? null : files.module(file, specifier);
      if (target) types.add(target);
      return;
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = node.expression;
      const called = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
      const args = [...(node.arguments ?? [])].map(literal);
      const target = args[0] ? files.module(file, args[0]) : null;
      if (target) run.add(target);
      args.forEach((_, i) => {
        for (let j = i, words: string[] = []; j < args.length && args[j] !== null; j++) { words = [...words, args[j]!]; name(words, PATH_CALL.test(called), false, j + 1 === args.length || args[j + 1] === null); }
      });
    } else if (lists && ts.isArrayLiteralExpression(node)) {
      for (const word of node.elements.map(literal)) if (word !== null) name([word], false, true);
    } else if (ts.isStringLiteralLike(node)) name([node.text], false);
    else if (ts.isTemplateExpression(node)) for (const part of [node.head, ...node.templateSpans.map((s) => s.literal)])
      for (const word of part.text.split(/\s+/)) if (word.includes("/")) name([word.replace(/^\/+/, "")], false);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { files: [...run], folders: [...folders], types: [...types] };
}

export interface Selection {
  /** The tests to run, or null: run the full suite. */
  tests: string[] | null;
  /** Why the full suite, when it is. */
  full: string[];
  /** Per changed file: how many tests it can affect, or why it needs none. */
  why: { file: string; tests: number; note?: string }[];
  total: number;
}

/** Every file each test can reach: the test itself, what it names, and what that names in turn. */
export function testReach(files: Files, read: (file: string) => string | null): { tests: Map<string, Set<string>>; typesOnly: Set<string> } {
  const known = new Map<string, Reach>();
  const reach = (file: string): Reach => {
    let r = known.get(file);
    if (!r) {
      const text = CODE.test(file) || /\.(?:html|css)$/.test(file) || file.startsWith("bin/") ? read(file) : null;
      known.set(file, r = text === null ? { files: [], folders: [], types: [] } : reachOf(file.startsWith("bin/") ? `${file}.mjs` : file, text, files));
    }
    return r;
  };
  const inFolder = new Map<string, string[]>();
  const under = (folder: string) => {
    let list = inFolder.get(folder);
    if (!list) inFolder.set(folder, list = [...files.all].filter((f) => f.startsWith(`${folder}/`)));
    return list;
  };
  const tests = new Map<string, Set<string>>();
  for (const test of [...files.all].filter(isTest).sort()) {
    const followed = new Set<string>([test]); const read = new Set<string>();
    for (const file of followed) {
      const r = reach(file);
      for (const f of r.files) followed.add(f);
      for (const folder of r.folders) for (const f of under(folder)) read.add(f);
    }
    tests.set(test, new Set([...followed, ...read]));
  }
  for (const file of files.all) reach(file);
  return { tests, typesOnly: new Set([...known.values()].flatMap((r) => r.types)) };
}

/** The tests `changed` can affect. A file no test reaches, and no rule explains, means the full suite: its reach is unknown. */
export function selectTests(files: Files, read: (file: string) => string | null, changed: readonly string[]): Selection {
  const { tests, typesOnly } = testReach(files, read);
  const picked = new Set<string>(); const full: string[] = [];
  const why = changed.map((file): Selection["why"][number] => {
    if (EVERYTHING.some((p) => p.test(file))) { full.push(`${file} can affect every test`); return { file, tests: tests.size }; }
    const reached = [...tests].filter(([, reach]) => reach.has(file)).map(([test]) => test);
    for (const test of reached) picked.add(test);
    if (reached.length) return { file, tests: reached.length };
    if (/\.md$|^LICENSE$/.test(file)) return { file, tests: 0, note: "prose no test names" };
    if (typesOnly.has(file)) return { file, tests: 0, note: "imported for its types alone: npm run typecheck covers it" };
    full.push(`no import or path says which tests ${file} can affect`);
    return { file, tests: 0, note: "reach unknown" };
  });
  return { tests: full.length ? null : [...picked].sort(), full, why, total: tests.size };
}
