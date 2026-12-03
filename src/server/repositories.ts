// What git and the adapter files say about the folders agents work in: the checkout of a folder, the branch its work lands
// on, the repositories a new project can be made in, and the repository a team works in. Reads only; it keeps two caches.

import { existsSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import type { Repository, Team, WorldAgent } from "../shared/types.ts";
import { Adapters } from "./adapter.ts";
import { checkoutOf, checkoutsIn, currentBranch, isProjectsFolder, landingRef, type Checkout } from "./worktrees.ts";

/** How long the folders beside known repositories are trusted before they are read again. */
const SCAN_CACHE_MS = 3000;

export class Repositories {
  private now: () => Date;
  private checkouts = new Map<string, Checkout | null>();
  private scanned = new Map<string, { at: number; found: ReturnType<typeof checkoutsIn> }>();
  private adapters = new Adapters();

  constructor(now: () => Date) {
    this.now = now;
  }

  /** The top of the checkout a folder is in, or the folder itself when git knows nothing of it. */
  top(cwd: string): string {
    return this.checkout(cwd)?.top ?? cwd;
  }

  /** What git says about a folder, asked again once a worktree it was in is removed; its branch is read fresh, as a checkout can switch. */
  checkout(cwd: string): Checkout | null {
    const known = this.checkouts.get(cwd);
    if (known === undefined || (known && !existsSync(known.top))) this.checkouts.set(cwd, checkoutOf(cwd));
    const checkout = this.checkouts.get(cwd)!;
    return checkout && { ...checkout, branch: currentBranch(checkout) };
  }

  /** The branch a checkout's work lands on: its repository's integration branch, else the main checkout's. */
  landing(checkout: Checkout): { ref: string; name: string } {
    return landingRef(checkout.repoRoot, this.adapters.read(checkout.repoRoot, checkout.repoName).adapter?.integrationBranch ?? null);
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
