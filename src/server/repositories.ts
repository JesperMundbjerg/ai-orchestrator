// What git and the adapter files say about the folders agents work in: the checkout of a folder, the branch its work lands
// on, the repositories a new project can be made in, and the repository a team works in. Reads only; it keeps two caches.
// Neither holds "not a checkout" for good: a folder that went away and came back (moved to the Trash and back) is one again.

import { existsSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import type { DevServer, Repository, Team, WorldAgent } from "../shared/types.ts";
import { Adapters } from "./adapter.ts";
import { checkoutOf, checkoutsIn, currentBranch, isProjectsFolder, landingRef, type Checkout } from "./worktrees.ts";

/** How long the folders beside known repositories are trusted before they are read again. */
const SCAN_CACHE_MS = 3000;
/**
 * How long "git knows nothing of this folder" is trusted for a folder that is there, before git is asked again (a
 * `git init`, or a git read that failed for a moment). One git process per such folder per period, never one per call.
 */
export const NOT_A_CHECKOUT_MS = 30_000;

/** What git said about a folder: its checkout, or none; and whether the folder was there when asked, which costs only a stat to check again. */
interface Known { checkout: Checkout | null; at: number; present: boolean }

export class Repositories {
  private now: () => Date;
  private checkouts = new Map<string, Known>();
  private scanned = new Map<string, { at: number; found: ReturnType<typeof checkoutsIn> }>();
  private adapters = new Adapters();
  private read: (cwd: string) => Checkout | null;

  /** `read` asks git about a folder (worktrees.ts checkoutOf); tests count its calls. */
  constructor(now: () => Date, read: (cwd: string) => Checkout | null = checkoutOf) {
    this.now = now;
    this.read = read;
  }

  /** The top of the checkout a folder is in, or the folder itself when git knows nothing of it. */
  top(cwd: string): string {
    return this.checkout(cwd)?.top ?? cwd;
  }

  /**
   * What git says about a folder; its branch is read fresh, as a checkout can switch. Asked again once the worktree it
   * was in is removed, once a folder that was gone is back (a stat per call while it is gone, no git), and every
   * NOT_A_CHECKOUT_MS for a folder that is there but in no checkout.
   */
  checkout(cwd: string): Checkout | null {
    let known = this.checkouts.get(cwd);
    if (!known || this.stale(cwd, known)) {
      const at = this.now().getTime();
      const present = existsSync(cwd);
      known = { checkout: present ? this.read(cwd) : null, at, present };
      this.checkouts.set(cwd, known);
    }
    const checkout = known.checkout;
    return checkout && { ...checkout, branch: currentBranch(checkout) };
  }

  private stale(cwd: string, known: Known): boolean {
    if (known.checkout) return !existsSync(known.checkout.top);
    if (!known.present) return existsSync(cwd);
    const age = this.now().getTime() - known.at;
    return age < 0 || age >= NOT_A_CHECKOUT_MS;
  }

  /** The branch a checkout's work lands on: its repository's integration branch, else the main checkout's. */
  landing(checkout: Checkout): { ref: string; name: string } {
    return landingRef(checkout.repoRoot, this.adapters.read(checkout.repoRoot, checkout.repoName).adapter?.integrationBranch ?? null);
  }

  /**
   * How the checkout's repository runs a dev server for each crew worktree (orchestrator.json `devServer`), with the
   * address its pages are served at (`preview.base`); null when the file names none, or cannot be used.
   */
  devServer(checkout: Checkout): (DevServer & { previewBase: string | null }) | null {
    const adapter = this.adapters.read(checkout.repoRoot, checkout.repoName).adapter;
    return adapter?.devServer ? { ...adapter.devServer, previewBase: adapter.preview?.base ?? null } : null;
  }

  /**
   * The repositories a new project can be made in: those agents work in, then the other main
   * checkouts beside them, so a repository made today shows without anyone working in it yet.
   */
  list(world: WorldAgent[], teams: Team[]): Repository[] {
    const known = new Map<string, Repository>();
    for (const cwd of [...world.map((a) => a.cwd), ...teams.flatMap((t) => [t.path, ...t.worktrees])]) {
      const checkout = cwd ? this.checkout(cwd) : null;
      if (checkout && !known.has(checkout.repoRoot)) known.set(checkout.repoRoot, this.repository(checkout.repoName, checkout.repoRoot, this.checkout(checkout.repoRoot)?.branch ?? null));
    }
    const beside = new Map<string, Repository>();
    for (const parent of new Set([...known.keys()].map((root) => dirname(root)))) {
      for (const found of this.siblings(parent)) if (!known.has(found.root)) beside.set(found.root, this.repository(found.name, found.root, found.branch));
    }
    const byName = (a: Repository, b: Repository) => a.name.localeCompare(b.name);
    return [...[...known.values()].sort(byName), ...[...beside.values()].sort(byName)];
  }

  /** The main checkouts in a folder, scanned at most once per few seconds: one level, never a walk. */
  private siblings(parent: string): ReturnType<typeof checkoutsIn> {
    const now = this.now().getTime();
    const cached = this.scanned.get(parent);
    if (cached && now - cached.at < SCAN_CACHE_MS) return cached.found;
    const found = isProjectsFolder(parent) ? checkoutsIn(parent) : [];
    this.scanned.set(parent, { at: now, found });
    return found;
  }

  private repository(name: string, root: string, base: string | null): Repository {
    const { adapter, problems } = this.adapters.read(root, name);
    return { name, root, base, adapter, adapterProblems: problems };
  }

  /** A repository nobody works in yet, named by the path of its main checkout. */
  mainCheckout(path: string | undefined): Repository | undefined {
    const checkout = path && isAbsolute(path) ? checkoutOf(path) : null;
    if (!checkout || checkout.linked || checkout.top !== path) return undefined;
    return this.repository(checkout.repoName, checkout.repoRoot, checkout.branch);
  }

  /** The repository a team works in, from its worktree or its lanes; null for a standing team without lanes. */
  repoOf(team: Team): string | null {
    for (const p of [team.path, ...team.worktrees]) {
      const checkout = p ? this.checkout(p) : null;
      if (checkout) return checkout.repoRoot;
    }
    return null;
  }
}
