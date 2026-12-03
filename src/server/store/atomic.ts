import type { DatabaseSync } from "node:sqlite";

/**
 * The one way the service writes in a transaction.
 *
 * - Outermost call: `BEGIN IMMEDIATE` … `COMMIT`, or `ROLLBACK` on a throw.
 * - Nested call (inside another `atomic`, or inside a transaction someone else opened): a SAVEPOINT,
 *   so a throw rolls back only its own level and then propagates; the caller may catch it and go on.
 * - `onCommit` runs only after the outermost COMMIT, in registration order. A level that rolls back
 *   drops the callbacks registered inside it, so nothing announces a change that never happened.
 *   The same function registered more than once in one transaction runs once: pass a stable
 *   function (not a fresh arrow) for an observer that nested calls of one module all register.
 * - Inside a transaction this module did not open (the migration runner, a test's raw BEGIN), its
 *   commit cannot be seen: callbacks are dropped, never run early for a change that may still roll back.
 *
 * `fn` must be synchronous: an await would let other work run inside the open transaction.
 */
export interface AtomicOptions {
  onCommit?: () => void;
}

interface Level {
  onCommit: Array<() => void>;
}

interface Open {
  levels: Level[];
  next: number;
}

const open = new WeakMap<DatabaseSync, Open>();

export function atomic<T>(db: DatabaseSync, fn: () => T, opts: AtomicOptions = {}): T {
  return run(db, fn, opts, false);
}

/** Runs `fn` in a savepoint that is always rolled back: what-if reads over writes that must never stay. */
export function speculate<T>(db: DatabaseSync, fn: () => T): T {
  return run(db, fn, {}, true);
}

/** Registers `fn` to run after the current outermost commit, or now when no transaction is open. */
export function afterCommit(db: DatabaseSync, fn: () => void): void {
  const state = open.get(db);
  if (state) add(state.levels.at(-1)!, [fn]);
  else if (!db.isTransaction) fn();
}

function run<T>(db: DatabaseSync, fn: () => T, opts: AtomicOptions, discard: boolean): T {
  const known = open.get(db);
  const outer = !known && !db.isTransaction && !discard;
  const state = known ?? { levels: [], next: 0 };
  const level: Level = { onCommit: opts.onCommit ? [opts.onCommit] : [] };
  const name = `atomic_${state.next++}`;
  // A busy BEGIN throws before anything is recorded as open.
  db.exec(outer ? "BEGIN IMMEDIATE" : `SAVEPOINT ${name}`);
  if (!known) open.set(db, state);
  state.levels.push(level);
  const leave = () => {
    state.levels.pop();
    if (!state.levels.length) open.delete(db);
  };
  let out: T;
  try {
    out = fn();
    if (out instanceof Promise) throw new Error("atomic: the function must be synchronous");
  } catch (err) {
    leave();
    // SQLite may already have rolled the whole transaction back (SQLITE_FULL and the like).
    if (db.isTransaction) db.exec(outer ? "ROLLBACK" : `ROLLBACK TO ${name}; RELEASE ${name}`);
    throw err;
  }
  if (discard) {
    leave();
    db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`);
    return out;
  }
  try {
    db.exec(outer ? "COMMIT" : `RELEASE ${name}`);
  } catch (err) {
    leave();
    if (db.isTransaction) db.exec(outer ? "ROLLBACK" : `ROLLBACK TO ${name}; RELEASE ${name}`);
    throw err;
  }
  leave();
  const parent = state.levels.at(-1);
  if (parent) {
    add(parent, level.onCommit);
    return out;
  }
  // Outermost of ours. Released into a transaction we did not open: its commit is not ours to announce.
  if (!outer) return out;
  notify(level.onCommit);
  return out;
}

function add(level: Level, callbacks: Array<() => void>): void {
  for (const cb of callbacks) if (!level.onCommit.includes(cb)) level.onCommit.push(cb);
}

function notify(callbacks: Array<() => void>): void {
  const failed: unknown[] = [];
  for (const cb of callbacks) {
    try {
      cb();
    } catch (err) {
      failed.push(err);
    }
  }
  if (failed.length) throw failed[0];
}
