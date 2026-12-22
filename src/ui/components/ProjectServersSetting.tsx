import { useCallback, useEffect, useState } from "react";
import type { MainServer, ProjectServerState } from "../../shared/types.ts";
import { api } from "../api.ts";

type Action = "install" | "remove" | "restart";
const STATUS = { off: "Not installed", stopped: "Stopped", starting: "Starting", running: "Running", failing: "Failing" } as const;
const BUSY = { install: "Installing…", remove: "Removing…", restart: "Restarting…" } as const;
const UNDER_WAY = {
  install: "It is being installed and started. The first time can take a moment.",
  remove: "It is being stopped and removed.",
  restart: "It is stopped and starts again. This can take up to 30 seconds.",
} as const;

function Runs({ server }: { server: MainServer }) {
  return (
    <dl className="server-runs">
      <dt>Runs</dt><dd><code>{server.command}</code></dd>
      <dt>In</dt><dd><code>{server.folder}</code></dd>
      <dt>Port</dt><dd>{server.port}, passed as <code>{server.env}</code></dd>
    </dl>
  );
}

function ProjectServer({ state, act, acting }: { state: ProjectServerState; act: (action: Action) => void; acting: Action | null }) {
  const { declared, installed, status } = state;
  const busy = acting ?? state.busy;
  const wait = !!busy || !!state.refused;
  const remove = () => {
    const pages = `Whatever is open from port ${(installed ?? declared)?.port ?? "its port"} stops working`;
    if (window.confirm(`Stop ${state.project}’s server and remove it?\n\n${pages}, and it does not start again, at login either, until you install it here again. Its log stays.`)) act("remove");
  };
  const held = status === "off" && state.heldBy;
  return (
    <article className="project-server" aria-label={`${state.project}'s server`}>
      <div className="row">
        <h3>{state.project}</h3>
        <span className={`server-status is-${busy ? "busy" : status}`} role="status">{busy ? BUSY[busy] : STATUS[status]}</span>
      </div>
      {busy ? <p className="small-note">{UNDER_WAY[busy]}</p> : state.why ? <p className={status === "failing" ? "warn" : "small-note"}>{state.why}</p> : null}
      {state.error ? <p className="warn">{state.error}</p> : null}
      {(installed ?? declared) ? <Runs server={(installed ?? declared)!} /> : null}
      {state.differs.length ? (
        <div className="server-differs">
          <p>The project has changed this since you installed it. What you installed goes on running until you install again.</p>
          <ul>{state.differs.map((line) => <li key={line}>{line}</li>)}</ul>
        </div>
      ) : null}
      {installed && !declared ? <p className="small-note">The project no longer declares a server. Remove it if it should not run any more.</p> : null}
      <div className="row">
        {declared && (!installed || state.differs.length > 0) ? <button type="button" className="primary small" disabled={wait || !!held} onClick={() => act("install")}>{installed ? "Install again" : "Install"}</button> : null}
        {installed ? <button type="button" className="ghost small" disabled={wait} onClick={() => act("restart")}>Restart</button> : null}
        {status !== "off" ? <button type="button" className="ghost small" disabled={wait} onClick={remove}>Remove</button> : null}
        {held ? <span className="warn">Port {declared?.port} is in use, so it cannot be installed yet: {held.command || "a program"} (pid {held.pid}){held.folder ? ` in ${held.folder}` : ""} has it. Stop that first; the office stops nothing it did not start.</span>
          : installed ? <span className="small-note">A restart can take up to 30 seconds; the pages are gone until then.</span> : null}
      </div>
      {state.plist ? (
        <details>
          <summary>{!installed ? "The file installing would write" : state.differs.length ? "The file installing again would write" : "The installed file"}</summary>
          <p className="small-note"><code>{state.file}</code></p>
          <pre>{state.plist}</pre>
        </details>
      ) : null}
      {status === "failing" && state.log.length ? (
        <><p className="small-note">The last lines of its log, <code>{state.logFile}</code>:</p><pre className="server-log">{state.log.join("\n")}</pre></>
      ) : status !== "off" ? <details><summary>Last lines of its log</summary><p className="small-note"><code>{state.logFile}</code></p><pre className="server-log">{state.log.join("\n") || "Nothing yet."}</pre></details> : null}
      {state.refused ? <p className="small-note">Not offered here: {state.refused}.</p> : null}
    </article>
  );
}

/**
 * The servers projects declare for their main checkout (orchestrator.json `mainServer`), which the Mac runs once the founder
 * installs them here, whether the office runs or not. Nothing is shown when no project declares one and none is installed.
 */
export function ProjectServersSetting({ tick }: { tick: number }) {
  const [servers, setServers] = useState<ProjectServerState[] | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [acting, setActing] = useState<{ project: string; action: Action } | null>(null);
  const read = useCallback(() => api.projectServers().then(setServers, () => {}), []);
  useEffect(() => { void read(); }, [tick, read]);
  // launchd tells the office nothing, so an installed server's state, and a port that is in the way, are asked for, only while
  // this page is open and seen.
  const watched = servers?.some((s) => s.status !== "off" || s.busy || s.heldBy);
  useEffect(() => {
    if (!watched) return;
    const look = () => { if (document.visibilityState === "visible") void read(); };
    const timer = setInterval(look, 3000);
    document.addEventListener("visibilitychange", look);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", look); };
  }, [watched, read]);
  if (!servers?.length) return null;
  const act = (project: string, action: Action) => {
    setActing({ project, action });
    setErrors((e) => ({ ...e, [project]: "" }));
    api.projectServer(project, action).catch((e: Error) => setErrors((all) => ({ ...all, [project]: e.message }))).finally(() => { setActing(null); void read(); });
  };
  return (
    <section className="settings-section project-servers">
      <h2>Projects’ own servers <span className="muted small-note">macOS</span></h2>
      <p className="muted">
        A project can declare the server its pages come from. Installed here, the Mac runs it itself: it starts now, at every
        login, and again when it stops, at most every 30 seconds, whether the office runs or not. Restarting the office does not
        touch it. macOS says “Background Items Added” the first time. Removing stops it and deletes its file.
      </p>
      {servers.map((s) => <div key={s.project}><ProjectServer state={s} acting={acting?.project === s.project ? acting.action : null} act={(action) => act(s.project, action)} />{errors[s.project] && errors[s.project] !== s.error ? <p className="warn">{errors[s.project]}</p> : null}</div>)}
    </section>
  );
}
