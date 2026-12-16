// The input side of a Claude SDK session. The office pushes (a delivery, a steer) whenever it likes while the SDK pulls an
// async iterable, so a small queue sits between; closing it ends the session's input, after which claude exits once its
// turn is over. Each message is stamped with the office's uuid, so claude's replay of it is the delivery's receipt.
// Adapted from infinitary src/core/claude/claudeQueryCore.ts (MessageQueue, userMessage): see THIRD_PARTY_NOTICES.md.

import type { UUID } from "node:crypto";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Said } from "../../shared/envelope.ts";

export type Priority = NonNullable<SDKUserMessage["priority"]>;
export type Origin = NonNullable<SDKUserMessage["origin"]>;

export interface SessionImage {
  mimeType: string;
  /** Base64. */
  data: string;
}

export class MessageQueue implements AsyncIterable<SDKUserMessage> {
  private readonly buffered: SDKUserMessage[] = [];
  /** Readers awaiting a message: a list, so an overlapped read is not lost. */
  private readonly waiting: ((value: IteratorResult<SDKUserMessage>) => void)[] = [];
  private ended = false;

  get closed(): boolean {
    return this.ended;
  }

  push(message: SDKUserMessage): boolean {
    if (this.ended) return false;
    const waiting = this.waiting.shift();
    if (waiting) waiting({ value: message, done: false });
    else this.buffered.push(message);
    return true;
  }

  close(): void {
    this.ended = true;
    while (this.waiting.length > 0) this.waiting.shift()?.({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const buffered = this.buffered.shift();
        if (buffered) return Promise.resolve({ value: buffered, done: false });
        if (this.ended) return Promise.resolve({ value: undefined, done: true });
        return new Promise<IteratorResult<SDKUserMessage>>((resolve) => this.waiting.push(resolve));
      },
    };
  }
}

/**
 * Who said it, for Claude Code's own trust gates (the model does not see it; it reads the office tag in the text). The
 * founder is the person at the keyboard and must be stamped so explicitly: a missing origin fails closed at strict
 * human checks. An agent is a peer, so those gates treat its words as untrusted; the office itself is a channel.
 */
export function originOf(said: Said, name?: string): Origin {
  if (said.by === "founder") return { kind: "human" };
  if (said.by === "agent") return { kind: "peer", from: `office:${said.agentId}`, ...(name ? { name } : {}), fromMode: "prompting" };
  return { kind: "channel", server: "office" };
}

/** The founder's words steer into a running turn; everything else waits for the turn's end. */
export function priorityOf(said: Said): Priority {
  return said.by === "founder" ? "next" : "later";
}

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
type ImageType = (typeof IMAGE_TYPES)[number];

export interface UserInput {
  /** The delivery's own id: claude replays the message with it, which is the receipt. */
  uuid: UUID;
  text: string;
  said: Said;
  /** The sender's office name, for an agent's origin. */
  name?: string;
  priority?: Priority;
  /** False for a notice that needs no action: kept for the next turn that does query. */
  shouldQuery?: boolean;
  images?: readonly SessionImage[];
}

export function userMessage(input: UserInput): SDKUserMessage {
  const images = (input.images ?? []).flatMap((image) =>
    (IMAGE_TYPES as readonly string[]).includes(image.mimeType)
      ? [{ type: "image" as const, source: { type: "base64" as const, media_type: image.mimeType as ImageType, data: image.data } }]
      : [],
  );
  const content: SDKUserMessage["message"]["content"] = images.length === 0 ? input.text : [{ type: "text", text: input.text }, ...images];
  return {
    type: "user",
    message: { role: "user", content },
    parent_tool_use_id: null,
    uuid: input.uuid,
    priority: input.priority ?? priorityOf(input.said),
    origin: originOf(input.said, input.name),
    ...(input.shouldQuery === false ? { shouldQuery: false } : {}),
  };
}
