// The model a Claude session the office runs is really on, as the office shows it (`WorldAgent.model`): the one claude says it
// begins a turn on, and the one its latest reply came from. Never claude's alias (`opus` names whatever version claude maps it
// to), and never claude's own list of what its aliases run: that list said 5.5 for `opus` while sessions started on `opus` were
// answered by 5.6 (2026-12-21).

/** A model named by its id, so it says its version; an alias (`opus`) does not. */
const NAMED = /^claude-.*\d/;

/** The same model: a reply may date its id ("-20251001") and leaves off the "[1m]" its session's model is named with. */
const same = (a: string | null, b: string): boolean => a !== null && bare(a) === bare(b);
const bare = (id: string): string => id.replace(/\[1m\]$/, "").replace(/-\d{8}$/, "");

export class RunningModel {
  /** The model's id; null until claude says it, for a session on an alias. */
  id: string | null;
  /** Changed since: the model before, and the reply that was being written on it as it changed, once seen. */
  private from: { id: string | null; reply: string | null } | null = null;

  /** `asked`: the model it was started on or changed to. `last`: the model its latest recorded reply came from. */
  constructor(asked: string | null, last: string | null) {
    this.id = asked && NAMED.test(asked) ? asked : last;
  }

  /** Claude took a change of model: shown at once when it is named by id; an alias once claude says what it runs. */
  changed(model: string): void {
    this.from = { id: this.id, reply: null };
    this.id = NAMED.test(model) ? model : null;
  }

  /** Claude begins a turn, naming the model it runs (an alias resolved): true when that is another than the one shown. */
  begins(model: string | null | undefined): boolean {
    if (!model || !NAMED.test(model)) return false;
    this.from = null;
    if (same(this.id, model)) return false;
    this.id = model;
    return true;
  }

  /** A line of claude's stream: true when it says the session runs another model than the one shown. */
  read(message: { type: string; parent_tool_use_id?: string | null; message?: unknown }): boolean {
    // A subagent has its own model, and claude signs what it makes up itself "<synthetic>".
    if (message.type !== "assistant" || message.parent_tool_use_id) return false;
    const { id, model } = (message.message ?? {}) as { id?: string; model?: string };
    if (!model || model.startsWith("<")) return false;
    if (this.from) {
      // The one reply being written as the model changed is still the old one's; a second one says claude did not change.
      if (same(this.from.id, model) && (this.from.reply === null || this.from.reply === id)) {
        this.from.reply = id ?? "";
        return false;
      }
      this.from = null;
    }
    if (same(this.id, model)) return false;
    this.id = model;
    return true;
  }
}
