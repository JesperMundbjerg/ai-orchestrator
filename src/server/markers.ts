// Milestones that present page comments (markers). A lead names the comments a milestone presents (`inbox milestone
// --marker pc-…`, the milestone tool's `markers`), each its own team's; once the founder has verified every one, from his
// page, the office or the backend, the milestone leaves his queue on its own, settled by those verdicts
// (Inbox.settleByMarkers), so he never judges the same fix twice. Authority comes only from the office's own records:
// the links its team gave and the founder's verdict rows the comments stand on (PageComments.verifiedBy). A still-wrong
// verdict leaves the milestone waiting; one the founder answered first is never touched, and nothing here changes a marker.

import type { DatabaseSync } from "node:sqlite";
import { InboxError } from "./errors.ts";
import type { Inbox } from "./inbox.ts";
import type { PageComments } from "./pagecomments.ts";
import type { PageComment } from "../shared/pagecomments.ts";
import type { Reply, SubmitInput } from "../shared/types.ts";

type Row = Record<string, unknown>;

export class MarkerMilestones {
  private db: DatabaseSync;
  private inbox: Pick<Inbox, "settleByMarkers">;
  private comments: Pick<PageComments, "get" | "verifiedBy">;

  constructor(db: DatabaseSync, inbox: Pick<Inbox, "settleByMarkers">, comments: Pick<PageComments, "get" | "verifiedBy"> & { listeners?: PageComments["listeners"] }) {
    this.db = db;
    this.inbox = inbox;
    this.comments = comments;
    // Every verdict reaches the page comments' listeners once it is committed: a verified one may settle a milestone.
    comments.listeners?.add((_event, comment) => this.verdict(comment));
  }

  /**
   * The markers a submission names, refused before anything is stored unless each is a page comment of the submitting
   * session's team, on a milestone. `teamId` is that team (null: the session is on no team).
   */
  check(teamId: string | null, item: Pick<SubmitInput["item"], "type" | "markers">): string[] {
    const markers = [...new Set(item.markers ?? [])];
    if (!markers.length) return [];
    if (item.type !== "milestone") throw new InboxError(400, `only a milestone names the markers it presents; a ${item.type} takes no --marker`);
    if (!teamId) throw new InboxError(409, "only a team's milestone names markers: this session is on no team", "marker_not_yours");
    for (const id of markers) {
      if (this.comments.get(id).teamId !== teamId) throw new InboxError(409, `${id} is another team's page comment: a milestone names only its own team's markers`, "marker_not_yours");
    }
    return markers;
  }

  /**
   * Inside the submission's transaction: the item's links become the markers this submission names (none: none), and it
   * is settled at once when the founder has already verified every one.
   */
  link(itemId: string, revision: number, markers: readonly string[]): Reply | null {
    this.db.prepare("DELETE FROM item_markers WHERE item_id = ?").run(itemId);
    const insert = this.db.prepare("INSERT INTO item_markers (item_id, comment_id, revision) VALUES (?, ?, ?)");
    for (const id of new Set(markers)) insert.run(itemId, id, revision);
    return this.settle(itemId);
  }

  /** The markers an item presents, as its links hold them, oldest name first. */
  of(itemId: string): string[] {
    return (this.db.prepare("SELECT comment_id FROM item_markers WHERE item_id = ? ORDER BY rowid").all(itemId) as Row[]).map((r) => String(r.comment_id));
  }

  /** Settles the item when every marker it presents stands verified by the founder; null when it does not, or it is not waiting. */
  settle(itemId: string): Reply | null {
    const rows = this.db.prepare(`SELECT m.comment_id, i.revision FROM item_markers m JOIN items i ON i.id = m.item_id
      WHERE m.item_id = ? AND i.type = 'milestone' AND i.state IN ('needs_attention', 'snoozed') ORDER BY m.rowid`).all(itemId) as Row[];
    if (!rows.length) return null;
    const ids = rows.map((r) => String(r.comment_id));
    if (!ids.every((id) => this.comments.verifiedBy(id))) return null;
    return this.inbox.settleByMarkers(itemId, Number(rows[0]!.revision), ids);
  }

  /** A comment changed: when the founder has verified it, each milestone presenting it may now be settled. */
  verdict(comment: Pick<PageComment, "id" | "verification">): void {
    if (comment.verification !== "verified") return;
    for (const row of this.db.prepare("SELECT item_id FROM item_markers WHERE comment_id = ?").all(comment.id) as Row[]) this.settle(String(row.item_id));
  }

  /** Every linked milestone still waiting is looked at again (the office's sweep): one a missed event left is settled. */
  sweep(): number {
    const items = this.db.prepare(`SELECT DISTINCT m.item_id FROM item_markers m JOIN items i ON i.id = m.item_id
      WHERE i.type = 'milestone' AND i.state IN ('needs_attention', 'snoozed')`).all() as Row[];
    return items.filter((r) => this.settle(String(r.item_id))).length;
  }
}
