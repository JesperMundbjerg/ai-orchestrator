// Claude sessions in the office, as a preview the founder turns on in Settings (off by default). Until it is on, nothing
// offers to run a session there: no agent can be moved into the office, and the office starts none. Turning it off stops
// nothing that runs, and an agent can always be moved back to its terminal.

import type { DatabaseSync } from "node:sqlite";
import type { SdkPreviewState, SessionHookSet } from "../../shared/types.ts";

const KEY = "sdk.preview";

export class SdkPreview {
  private db: DatabaseSync;
  private now: () => Date;
  /** Called when the founder turns it on or off. */
  onChange: () => void = () => {};
  /** The project hooks each live session in the office runs (sdk-source.ts `hookSets`), shown beside the switch. */
  hookSets: () => SessionHookSet[] = () => [];

  constructor(db: DatabaseSync, opts: { now?: () => Date } = {}) {
    this.db = db;
    this.now = opts.now ?? (() => new Date());
  }

  enabled(): boolean {
    const row = this.db.prepare("SELECT value FROM office_settings WHERE key = ?").get(KEY) as { value: string } | undefined;
    return row ? JSON.parse(row.value) === true : false;
  }

  state(): SdkPreviewState {
    const hookSets = this.hookSets();
    return { enabled: this.enabled(), ...(hookSets.length ? { hookSets } : {}) };
  }

  set(enabled: boolean): SdkPreviewState {
    this.db.prepare("INSERT INTO office_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .run(KEY, JSON.stringify(enabled), this.now().toISOString());
    this.onChange();
    return this.state();
  }
}
