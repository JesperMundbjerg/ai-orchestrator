import { useEffect, useState } from "react";
import type { SdkPreviewState } from "../../shared/types.ts";
import { api } from "../api.ts";

/**
 * Claude sessions in the office, a preview the founder turns on (off by default). On, a crew member's Claude session can be
 * moved from its terminal into the office, where its conversation, its questions and Stop are the office's own; off, nothing
 * new goes there, and what runs there stays and can be moved back.
 */
export function SdkPreviewSetting({ tick }: { tick: number }) {
  const [state, setState] = useState<SdkPreviewState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api.sdkPreview().then((s) => { if (live) { setState(s); setError(null); } }, (e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [tick]);
  const toggle = () => {
    if (!state) return;
    setBusy(true);
    api.setSdkPreview(!state.enabled).then((next) => (setState(next), setError(null)), (e: Error) => setError(e.message)).finally(() => setBusy(false));
  };
  return (
    <section className="settings-section sdk-preview">
      <h2>Claude sessions in the office <span className="muted small-note">preview</span></h2>
      <p className="muted">
        A crew member’s Claude session can move from its terminal into the office: the same conversation goes on, read and
        answered here, with what it asks before a tool call in Needs you and Stop beside it. Moving is offered on the agent,
        while it is idle, and a crew guide choice marked “Runs in the office” starts its members here; leads stay in their
        terminals. Turning this off moves nothing: a session in the office stays, and can be moved back to its terminal, and
        new members start in terminals again.
      </p>
      <div className="row">
        <button type="button" className={`auto-approve-toggle small${state?.enabled ? " is-on" : ""}`} role="switch" aria-checked={state?.enabled ?? false}
          aria-label="Claude sessions in the office" disabled={!state || busy} onClick={toggle}>
          <span className="auto-approve-dot" aria-hidden="true" /> {state?.enabled ? "On" : "Off"}
        </button>
      </div>
      {error ? <p className="warn">{error}</p> : null}
    </section>
  );
}
