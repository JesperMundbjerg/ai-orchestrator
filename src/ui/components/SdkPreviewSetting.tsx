import { useEffect, useState } from "react";
import type { HookNotRunWhy, SdkPreviewState, SessionHookSet } from "../../shared/types.ts";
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
      {state?.hookSets?.length ? <HookSets sets={state.hookSets} /> : null}
    </section>
  );
}

const NOT_RUN: Record<HookNotRunWhy, string> = {
  event: "an event the office does not run: only before and after a call, after a failed call, at a prompt, at a stop, at a child agent’s stop, at a failed turn and at the session’s end",
  type: "not a command hook",
  "no-command": "no command",
  "office-guard": "the pipeline guard's entry: the office runs that guard itself",
  "long-command": "a command over 8,192 characters",
  matcher: "its matcher is not a regular expression",
  timeout: "its time limit is not between 1 second and 10 minutes",
  "too-many": "more than 64 hooks",
  "large-file": "it names a file over 1 MiB",
  "working-copy": "it names a project file the commit does not hold, so it would run the worktree's",
  import: "it imports a file the commit does not hold, or one outside the project",
  package: "it imports a package its kept copy cannot reach",
};

/** When a kept hook runs, in the founder's words. */
function hookWhen(hook: SessionHookSet["runs"][number]): string {
  if (hook.event === "PreToolUse") return `Before ${hook.matcher || "every call"}`;
  if (hook.event === "PostToolUse") return `After ${hook.matcher || "every call"}`;
  if (hook.event === "PostToolUseFailure") return `After ${hook.matcher || "every call"} fails`;
  if (hook.event === "UserPromptSubmit") return "At each prompt";
  if (hook.event === "Stop") return "At each stop";
  if (hook.event === "SubagentStop") return `At each child agent’s stop${hook.matcher ? ` (${hook.matcher})` : ""}`;
  if (hook.event === "StopFailure") return `When a turn fails${hook.matcher ? ` (${hook.matcher})` : ""}`;
  if (hook.event === "SessionEnd") return `At the session’s end${hook.matcher ? ` (${hook.matcher})` : ""}`;
  return hook.event;
}

/** Which project hooks each session in the office runs: the commit they were kept from, each hook, each kept file. */
function HookSets({ sets }: { sets: SessionHookSet[] }) {
  return (
    <div className="sdk-hook-sets">
      <h3>Project hooks in these sessions</h3>
      <p className="muted small-note">
        A session here runs the hooks committed in its project’s .claude/settings.json at the main checkout’s commit (before
        and after each call, after a failed call, at each prompt and stop, at a child agent’s stop, at a failed turn and at
        its end), as a terminal there would, from a copy kept when it started: an edit in its worktree changes none.
      </p>
      {sets.map((set, i) => (
        <details key={`${set.agent}-${set.fingerprint}-${i}`}>
          <summary>
            {set.agent} · {set.project} at {set.commit.slice(0, 8)}: {set.runs.length} {set.runs.length === 1 ? "hook runs" : "hooks run"}
            {set.notRun.length ? `, ${set.notRun.length} not run` : ""}{set.pipelineGuard ? " · pipeline guard" : ""}
          </summary>
          {set.error ? <p className="warn">Every call it makes is refused: {set.error}.</p> : null}
          <ul className="sdk-hook-list">
            {set.runs.map((hook, n) => (
              <li key={`run-${n}`}>
                <span className="muted">{hookWhen(hook)}, {hook.timeout} s:</span> <code>{hook.command}</code>
              </li>
            ))}
            {set.files.map((file) => (
              <li key={`file-${file.path}`} className="muted">Kept: <code>{file.path}</code> {file.sha256}</li>
            ))}
            {set.notRun.map((hook, n) => (
              <li key={`not-${n}`} className="muted">
                Not run ({NOT_RUN[hook.why] ?? hook.why}{hook.detail ? `: ${hook.detail}` : ""}): {hook.event} <code>{hook.command}</code>
              </li>
            ))}
          </ul>
          <p className="muted small-note">Fingerprint {set.fingerprint}</p>
        </details>
      ))}
    </div>
  );
}
