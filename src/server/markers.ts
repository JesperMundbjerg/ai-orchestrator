// A fix that belongs to a page comment (marker) is shown in one place, the comment. A milestone that names the comments it
// presents (`inbox milestone --marker pc-…`, the milestone tool's `markers`), each its own team's, makes no card: it is
// kept whole, closed (Inbox.shownByComments), and the founder judges the comments. One that also shows work no comment
// covers says what (`--also`, `also`): that is a card for that work, linked to no comment, so no verdict closes it. A text
// that holds a comment's id with neither is refused, never guessed at. A revision a pipeline run presents keeps its card.
// Cards linked before this rule, and still waiting, leave once the founder has verified every comment they present
// (Inbox.settleByMarkers, by the verdict rows of PageComments.verifiedBy). Nothing here changes a marker.

import type { DatabaseSync } from "node:sqlite";
import { InboxError } from "./errors.ts";
import type { Inbox } from "./inbox.ts";
import type { PageComments } from "./pagecomments.ts";
import { CLOSED_COMMENT_STATUSES, type PageComment } from "../shared/pagecomments.ts";
import type { Reply, ShownByComments, SubmitInput } from "../shared/types.ts";

type Row = Record<string, unknown>;

/** The whole page comment ids a milestone's own words hold. */
export function idsInText(item: Pick<SubmitInput["item"], "title" | "request" | "context" | "fixed">): string[] {
  return [...new Set([item.title, item.request, item.context, item.fixed].join("\n").match(/(?<![\w-])pc-[0-9a-f]{10}(?![\w-])/g) ?? [])];
}

export class MarkerMilestones {
  private db: DatabaseSync;
  private inbox: Pick<Inbox, "settleByMarkers" | "shownByComments">;
  private comments: Pick<PageComments, "get" | "verifiedBy">;

  constructor(db: DatabaseSync, inbox: Pick<Inbox, "settleByMarkers" | "shownByComments">, comments: Pick<PageComments, "get" | "verifiedBy"> & { listeners?: PageComments["listeners"] }) {
    this.db = db;
    this.inbox = inbox;
    this.comments = comments;
    // Every verdict reaches the page comments' listeners once it is committed: a verified one may settle a milestone.
    comments.listeners?.add((_event, comment) => this.verdict(comment));
  }

  /**
   * The markers a submission names, refused before anything is stored unless each is a page comment of the submitting
   * session's team, on a milestone. `teamId` is that team (null: the session is on no team). Words that hold the id of a
   * comment of the team's, with neither markers nor `also`, are refused too: whether the milestone presents that comment
   * or only mentions it is the lead's to say. A pipeline's (`run`) always has a card, so nothing is asked of it.
   */
  check(teamId: string | null, item: Pick<SubmitInput["item"], "type" | "markers" | "also" | "title" | "request" | "context" | "fixed">, run = false): string[] {
    const markers = [...new Set(item.markers ?? [])];
    if (item.also?.trim() && item.type !== "milestone") throw new InboxError(400, `only a milestone says what else it shows; a ${item.type} takes no --also`);
    if (!markers.length) {
      if (item.type !== "milestone" || item.also?.trim() || run || !teamId) return [];
      const named = idsInText(item).filter((id) => this.db.prepare("SELECT 1 FROM page_comments WHERE id = ? AND team_id = ?").get(id, teamId));
      if (named.length) throw new InboxError(409, `it names ${named.join(", ")}: give --marker (markers) for each comment it presents, and the comment shows it without a card; or say in --also (also) what it shows that no comment covers, and it gets a card`, "marker_or_also");
      return [];
    }
    if (item.type !== "milestone") throw new InboxError(400, `only a milestone names the markers it presents; a ${item.type} takes no --marker`);
    if (!teamId) throw new InboxError(409, "only a team's milestone names markers: this session is on no team", "marker_not_yours");
    for (const id of markers) {
      if (this.comments.get(id).teamId !== teamId) throw new InboxError(409, `${id} is another team's page comment: a milestone names only its own team's markers`, "marker_not_yours");
    }
    return markers;
  }

  /**
   * Inside the submission's transaction: the item's links become the markers this submission names (none: none), and one
   * that names any is closed there and then, since the comments show it. Null when it has a card.
   */
  link(itemId: string, revision: number, markers: readonly string[]): ShownByComments | null {
    this.db.prepare("DELETE FROM item_markers WHERE item_id = ?").run(itemId);
    const insert = this.db.prepare("INSERT INTO item_markers (item_id, comment_id, revision) VALUES (?, ?, ?)");
    const ids = [...new Set(markers)];
    for (const id of ids) insert.run(itemId, id, revision);
    if (!ids.length || !this.inbox.shownByComments(itemId, revision, ids)) return null;
    const pictures = Number(this.db.prepare("SELECT COUNT(*) AS n FROM evidence WHERE item_id = ? AND revision = ? AND kind IN ('image', 'video')").get(itemId, revision)!.n);
    return { comments: ids, pictures, notFixed: ids.filter((id) => !CLOSED_COMMENT_STATUSES.includes(this.comments.get(id).status)) };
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
