import { useEffect, useState } from "react";
import type { LaunchAgentState } from "../../shared/types.ts";
import { api } from "../api.ts";

/** What the LaunchAgent does now, in one sentence. */
function now(state: LaunchAgentState): string {
  if (state.installed && state.runsThis) return state.awake ? "On: launchd runs this office, and it keeps the Mac awake while an agent works." : "On: launchd runs this office.";
  if (state.installed && state.switchedOff) return "Installed, but switched off in Login Items, so it starts nothing. Switch it on there, or remove it here.";
  if (state.installed && state.loaded) return "On: launchd holds it, but this office was started another way. The next restart of the office hands it to launchd.";
  if (state.installed) return "Installed: it starts the office at your next login. Until then this office runs as it was started; the next restart of the office hands it to launchd.";
  if (state.runsThis) return "Removed: no login starts the office now. This office still runs under launchd until it restarts.";
  return "Off: the office runs as it was started, and nothing starts it at login.";
}

/**
 * The office's LaunchAgent (macOS), off until the founder installs it: launchd starts the office at login and again after it
 * fails, and the office it runs keeps the Mac from idle sleep while an agent works. Shown only on a Mac; an office that does
 * not offer it (a scratch office, one without the opt-in) says why.
 */
export function LaunchAgentSetting({ tick }: { tick: number }) {
  const [state, setState] = useState<LaunchAgentState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api.launchAgent().then((s) => { if (live) { setState(s); setError(null); } }, (e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [tick]);
  if (!state?.mac) return null;
  const set = (on: boolean) => {
    setBusy(true);
    api.setLaunchAgent(on).then((next) => (setState(next), setError(null)), (e: Error) => setError(e.message)).finally(() => setBusy(false));
  };
  return (
    <section className="settings-section launch-agent">
      <h2>Start the office at login <span className="muted small-note">macOS</span></h2>
      <p className="muted">
        launchd starts the office when you log in and again if it stops on a failure, and while it runs the office the Mac does
        not go to sleep on its own while an agent works (closing the lid still sleeps it). Sessions in the office keep running
        through a restart of the office either way. A logout or a reboot cuts them; the office launchd starts at login starts
        them again, each on its conversation, tells one cut during its turn to check what it finished and carry on, and tells
        you what it did.
      </p>
      <p className="muted">
        Installing writes one file, <code>{state.file}</code>, and starts nothing now. macOS then says “Background Items Added”
        and lists it under System Settings › General › Login Items &amp; Extensions, where it can be switched off. Removing
        deletes the file.
      </p>
      <div className="row">
        <button type="button" className={`auto-approve-toggle small${state.installed ? " is-on" : ""}`} role="switch" aria-checked={state.installed}
          aria-label="Start the office at login" disabled={busy || !state.offered} onClick={() => set(!state.installed)}>
          <span className="auto-approve-dot" aria-hidden="true" /> {state.installed ? "Installed" : "Off"}
        </button>
      </div>
      <p className="small-note">{state.offered ? now(state) : `Not offered here: ${state.refused}.`}</p>
      {state.older ? (
        <div className="row">
          <p className="warn">This is an older form: {state.older}. Install again writes the file over; it takes effect at the office's next restart or your next login, and the running office and its sessions are not touched.</p>
          <button type="button" className="ghost small" disabled={busy || !state.offered} onClick={() => set(true)}>Install again</button>
        </div>
      ) : null}
      {error ? <p className="warn">{error}</p> : null}
    </section>
  );
}
