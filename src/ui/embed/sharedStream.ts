// One office stream per browser partition and URL, shared by every tab and frame of the office's origin that follows
// it: the office's change stream (/api/events) and its team panel's comments in each office tab, and the page widget and
// thread view in each tab of a hosting page. A browser opens at most six HTTP/1.1 connections to one host, and every open stream holds one
// for good. With a few office tabs and a few page tabs each holding their own, the office's own fetches (the list
// after a verdict, a thread after a reply) waited behind them and never ran, so a verdict given on the page showed
// there but not in the office (DESIGN "One stream per browser").
//
// One subscriber in the partition holds the stream: whoever holds the Web Lock named after the URL. It passes every
// event to the others on a BroadcastChannel of the same name, and replays the latest event of each comment it has
// heard to a subscriber that joins later, so a follower hears what the stream's own catch-up would have told it. When
// the holder closes (its tab, its frame, or it stops following), the lock passes to the next subscriber, which opens
// the stream again; its catch-up comes to everyone, and every subscriber is told `open`, to fetch what it may have
// missed. A stream the browser gave up on (an error that closes it) is opened again. Without Web Locks or
// BroadcastChannel (an insecure context), each subscriber opens its own stream, as before.

/** The parts of EventSource used here. */
export interface SourceLike {
  addEventListener(type: string, listener: (event: { data: string }) => void): void;
  onopen: (() => void) | null;
  onerror: (() => void) | null;
  readonly readyState: number;
  close(): void;
}
/** The parts of BroadcastChannel used here. */
export interface ChannelLike {
  postMessage(message: unknown): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  close(): void;
}
export interface StreamEnv {
  /** navigator.locks, or null where there is none. */
  locks: { request(name: string, options: { signal: AbortSignal }, callback: () => Promise<void>): Promise<unknown> } | null;
  channel: ((name: string) => ChannelLike) | null;
  open: (url: string) => SourceLike;
  /** How long a closed stream waits before it is opened again (ms). */
  retryMs: number;
}
export interface StreamListener {
  /** The stream's event type followed: `comment` (the default) on the page-comment streams, `changed` on /api/events. */
  type?: string;
  /** One such event's data, from the stream or another subscriber's. */
  event(data: string): void;
  /** A stream (re)opened: events may have been missed since the last one, so catch up. */
  open?(): void;
}

/** The most comments the holder remembers to replay to a subscriber that joins later. */
const REPLAY_MAX = 500;
const CLOSED = 2;

type Said = { kind: "event"; data: string } | { kind: "open" } | { kind: "hello"; from: string } | { kind: "replay"; to: string; events: string[] };

export function browserStreamEnv(): StreamEnv {
  const locks = typeof navigator !== "undefined" ? (navigator as Navigator & { locks?: StreamEnv["locks"] }).locks ?? null : null;
  return {
    locks,
    channel: typeof BroadcastChannel === "function" ? (name) => new BroadcastChannel(name) as unknown as ChannelLike : null,
    open: (url) => new EventSource(url) as unknown as SourceLike,
    retryMs: 3000,
  };
}

/**
 * The stream of a host origin's comments (or only some ids). The widget and the thread view of one page build it the
 * same way, so they share it.
 */
export function originStreamUrl(origin: string, ids: readonly string[] | null = null): string {
  const q = new URLSearchParams({ origin });
  if (ids?.length) q.set("ids", ids.join(","));
  return `/api/page-comments/events?${q}`;
}

/** Follows `url`'s events of `listener.type`, sharing one stream in the partition. Returns the function that stops following. */
export function sharedStream(url: string, listener: StreamListener, env: StreamEnv = browserStreamEnv()): () => void {
  let stopped = false;
  let source: SourceLike | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  /** Opens the stream, again whenever the browser gives up on it, and passes what it says to `heard`. */
  const connect = (heard: (data: string) => void, opened: () => void) => {
    if (stopped) return;
    const s = source = env.open(url);
    s.addEventListener(listener.type ?? "comment", (e) => heard(e.data));
    s.onopen = opened;
    s.onerror = () => {
      if (s.readyState !== CLOSED || stopped || source !== s) return;
      s.close();
      retry = setTimeout(() => connect(heard, opened), env.retryMs);
    };
  };
  const disconnect = () => {
    if (retry) clearTimeout(retry);
    retry = null;
    source?.close();
    source = null;
  };

  if (!env.locks || !env.channel) {
    connect((data) => listener.event(data), () => listener.open?.());
    return () => { stopped = true; disconnect(); };
  }

  const name = `office-stream:${url}`;
  const me = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const channel = env.channel(name);
  const quit = new AbortController();
  let leading = false;
  let stopLeading: (() => void) | null = null;
  /** The latest event of each comment the stream told, oldest first, while this subscriber holds it (events without an id, such as /api/events' change reasons, are not replayed). */
  const heard = new Map<string, string>();
  const say = (message: Said) => { try { channel.postMessage(message); } catch { /* a closed channel says nothing */ } };

  channel.onmessage = ({ data }) => {
    if (stopped) return;
    const m = data as Said;
    if (m?.kind === "event") listener.event(m.data);
    else if (m?.kind === "open") listener.open?.();
    else if (m?.kind === "hello" && leading) say({ kind: "replay", to: m.from, events: [...heard.values()] });
    else if (m?.kind === "replay" && m.to === me) for (const e of m.events) listener.event(e);
  };

  void env.locks.request(name, { signal: quit.signal }, () => new Promise<void>((release) => {
    if (stopped) return release();
    leading = true;
    connect((data) => {
      const id = idOf(data);
      if (id) {
        heard.delete(id);
        heard.set(id, data);
        if (heard.size > REPLAY_MAX) heard.delete(heard.keys().next().value!);
      }
      say({ kind: "event", data });
      listener.event(data);
    }, () => { say({ kind: "open" }); listener.open?.(); });
    stopLeading = () => { leading = false; disconnect(); release(); };
  })).catch(() => { /* aborted: stopped before it held the stream */ });
  // Whoever holds the stream now replays what it heard: the catch-up this subscriber's own stream would have sent.
  say({ kind: "hello", from: me });

  return () => {
    if (stopped) return;
    stopped = true;
    quit.abort();
    channel.onmessage = null;
    channel.close();
    stopLeading?.();
  };
}

function idOf(data: string): string | null {
  try {
    const id = (JSON.parse(data) as { id?: unknown })?.id;
    return typeof id === "string" ? id : null;
  } catch { return null; }
}
