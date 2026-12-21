// A browser seed's call to its scratch office (test/thread-office.browser.mjs): JSON in and out, and the office's own
// error in what it throws. A 503 `git_pending` (the office is still reading the checkout from Git, gitcache.ts) decided
// and wrote nothing, so it is asked again, a write too, as the agent client does (agent-client.ts); a loaded machine
// answers it for a few seconds. Test-only.
import { setTimeout as delay } from "node:timers/promises";

/**
 * `call(method, path, body)` against `url`: the answer's JSON, or an Error saying the method, path, status, code and
 * the office's error, with `status` and `code` on it. A `git_pending` answer is asked again up to `retries` times,
 * `waitMs` apart, and is thrown as such past them.
 */
export function officeCall(url: string, { retries = 6, waitMs = 2_000 }: { retries?: number; waitMs?: number } = {}) {
  return async (method: string, path: string, body?: unknown): Promise<any> => {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(url + path, { method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
      const text = await res.text();
      let out: { error?: string; code?: string } | undefined;
      try { out = JSON.parse(text); } catch { out = undefined; }
      if (res.ok && out !== undefined) return out;
      const code = out?.code ?? null;
      if (res.status === 503 && code === "git_pending" && attempt < retries) { await delay(waitMs); continue; }
      const error = out?.error ?? (text.trim().slice(0, 200) || res.statusText);
      const tried = code === "git_pending" ? ` (still git_pending after ${attempt} ${attempt === 1 ? "retry" : "retries"}, ${waitMs} ms apart)` : "";
      throw Object.assign(new Error(`${method} ${path}: ${res.status}${code ? ` ${code}` : ""}: ${error}${tried}`), { status: res.status, code });
    }
  };
}
