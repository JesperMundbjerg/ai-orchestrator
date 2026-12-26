// One office's hold on an SDK session behind a real keeper, against the fake claude CLI (fake-claude.mjs): shared by the
// reattach tests and by sdk-office.ts, which runs an office in a process of its own so that a test can end it for real.

import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import type { HookCallback, PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import type { KeeperRecord } from "../src/keeper/protocol.ts";
import { ClaudeDriver, type DriverEvent } from "../src/server/sdk/claude-driver.ts";
import type { ClaudeSessionSpec } from "../src/server/sdk/claude-options.ts";
import { KeeperLink } from "../src/server/sdk/keeper-client.ts";
import type { Said } from "../src/shared/envelope.ts";

export const FAKE_CLAUDE = join(import.meta.dirname, "fake-claude.mjs");
export const SESSION = "5e551011-0000-4000-8000-000000000001";
const FOUNDER: Said = { by: "founder" };
export const say = (text: string) => ({ uuid: randomUUID(), text, said: FOUNDER });

/** A person's home and project, and where the fake claude logs what it ran and read. */
export interface Where {
  home: string;
  cwd: string;
  log: string;
}

export function spec(p: Where, session: ClaudeSessionSpec["session"]): ClaudeSessionSpec {
  return {
    shape: { seat: "crew", systemPrompt: { preset: "claude_code", append: "You are crew." } },
    cwd: p.cwd,
    executable: FAKE_CLAUDE,
    env: { HOME: p.home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, FAKE_CLAUDE_LOG: p.log },
    rules: { defaultMode: null, allow: [], ask: [], deny: [], notes: [] },
    instructions: null,
    session,
  };
}

/** One office's hold on a session: a driver whose claude runs behind the keeper, as an office opens it after a restart. */
export async function hold(p: Where, record: KeeperRecord, how: "start" | "attach", opts: { session?: ClaudeSessionSpec["session"]; answers?: Map<string, PermissionResult>; guard?: HookCallback } = {}) {
  const events: DriverEvent[] = [];
  let driver: ClaudeDriver | null = null;
  const link = new KeeperLink(record, how, { gap: (through) => driver?.gap(through) }, { graceMs: 2000 });
  driver = new ClaudeDriver({ ...spec(p, opts.session ?? { id: SESSION }), ...(opts.guard ? { guard: opts.guard } : {}), spawn: link.spawn }, (e) => events.push(e), {
    reattach: how === "attach",
    answers: opts.answers,
    handled: (uuid) => link.ackFor(uuid),
    wedgeMs: 3000,
    graceMs: 3000,
  });
  await driver.open();
  const of = <T extends DriverEvent["type"]>(type: T) => events.filter((e): e is Extract<DriverEvent, { type: T }> => e.type === type);
  return {
    driver,
    link,
    events,
    receipts: () => of("receipt").map((e) => e.uuid),
    permissions: () => of("permission").map((e) => e.request),
    texts: () =>
      of("message").flatMap(({ message }) =>
        message.type === "assistant" ? (message.message.content as { type: string; text?: string }[]).flatMap((b) => (b.type === "text" && b.text ? [b.text] : [])) : [],
      ),
  };
}
