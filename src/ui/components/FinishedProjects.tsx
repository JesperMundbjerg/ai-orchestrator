import { useEffect, useState } from "react";
import type { FinishedProjectView } from "../../shared/types.ts";
import { api } from "../api.ts";
import { ago } from "../format.ts";

/**
 * Finished projects, below the board's columns: what each was and who ran it, and Revive where the office says it can
 * (`capabilities.revive`): a worktree from the landing branch's head, its lead's conversation back when it was kept, and
 * the crew left to that lead. Folded away until opened; read again on each office change.
 */
export function FinishedProjects({ tick, run, onNote }: { tick: number; run: (p: Promise<unknown>) => void; onNote: (note: string) => void }) {
  const [open, setOpen] = useState(false);
  const [projects, setProjects] = useState<FinishedProjectView[] | null>(null);
  const [reviving, setReviving] = useState<string | null>(null);
  const [read, setRead] = useState(0);
  useEffect(() => {
    let live = true;
    api.finished().then((p) => live && setProjects(p), () => live && setProjects([]));
    return () => void (live = false);
  }, [tick, read]);
  if (!projects?.length) return null;

  const revive = (p: FinishedProjectView) => {
    setReviving(p.teamId);
    run(api.revive(p.teamId).then((r) => onNote(r.note)).finally(() => (setReviving(null), setRead((n) => n + 1))));
  };
  const who = (p: FinishedProjectView) => {
    if (!p.lead) return "no lead recorded";
    const crew = p.crew.length ? ` and ${p.crew.length} crew` : "";
    return `${p.lead.name} led${crew}; ${p.lead.conversation ? "its conversation is kept" : "its conversation is gone, so a fresh lead gets a handoff"}`;
  };

  return (
    <section className="finished-projects">
      <button type="button" className="ghost small" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "▾" : "▸"} Finished projects · {projects.length}
      </button>
      {open ? (
        <ul className="order-list">
          {projects.map((p) => (
            <li key={p.teamId} className="row finished-project">
              <span>
                <strong>{p.name}</strong>{" "}
                <span className="muted small-note">finished {ago(p.finishedAt)}{p.landing ? ` · landed on ${p.landing}` : ""}</span>
                {p.purpose ? <><br /><span className="small-note">{p.purpose}</span></> : null}
                <br />
                <span className="muted small-note">{p.revivedAs ? `Revived as ${p.revivedAs.name}.` : who(p)}</span>
              </span>
              <span className="spacer" />
              {p.revivedAs ? null : p.capabilities.revive ? (
                <button type="button" className="ghost small" disabled={reviving !== null} onClick={() => revive(p)}
                  title="A new worktree from the landing branch's head, with its lead back; the lead starts the crew it wants">
                  {reviving === p.teamId ? "Reviving…" : "Revive"}
                </button>
              ) : (
                <span className="muted small-note">{p.capabilities.reviveUnavailable}</span>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
