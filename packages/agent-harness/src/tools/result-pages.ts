import { randomUUID } from "node:crypto";

import type { RuntimeToolContext } from "./tool-registry";

export const MAX_PAGED_CHARACTERS = 128_000;
const maxStored = 512_000;
const pageSize = 8_000;

type Snapshot = { text: string; context: RuntimeToolContext; firstEnd: number };

function boundary(text: string, end: number) {
  const last = text.charCodeAt(end - 1);
  return last >= 0xd800 && last <= 0xdbff ? end - 1 : end;
}

function sameContext(left: RuntimeToolContext, right: RuntimeToolContext) {
  return left.ownerId === right.ownerId && left.sessionId === right.sessionId &&
    left.conversationId === right.conversationId;
}

function marker(cursor: string) {
  return "\n[read_tool_result cursor=" + cursor + "]";
}

// Only bounded plain text is retained, in the live registry for this run.
// Cursors identify precomputed slices. Reading the same page never dispatches
// the original tool or consumes another reader's position.
export class ResultPages {
  private readonly snapshots = new Map<string, Snapshot>();
  private stored = 0;

  first(text: string, limit: number, context: RuntimeToolContext) {
    if (text.length > MAX_PAGED_CHARACTERS || limit < 128) return;
    // An identical response must not look like progress merely because
    // a new cursor was minted. Reuse its immutable snapshot within the run.
    const key = randomUUID();
    const firstEnd = boundary(text, limit - marker(key + ".0").length);
    const firstPage = (key: string) => {
      const nextCursor = key + ".0";
      return { text: text.slice(0, firstEnd) + marker(nextCursor), nextCursor };
    };
    for (const [key, saved] of this.snapshots) {
      if (saved.firstEnd === firstEnd && saved.text === text && sameContext(saved.context, context)) return firstPage(key);
    }
    while (this.stored + text.length > maxStored || this.snapshots.size >= 64) {
      const oldest = this.snapshots.entries().next().value;
      if (!oldest) break;
      this.stored -= oldest[1].text.length;
      this.snapshots.delete(oldest[0]);
    }
    this.snapshots.set(key, { text, firstEnd, context: { ...context } });
    this.stored += text.length;
    return firstPage(key);
  }

  read(cursor: string, context: RuntimeToolContext) {
    const match = /^([0-9a-f-]{36})\.(0|[1-9]\d?)$/.exec(cursor);
    if (!match) return;
    const key = match[1]!;
    const snapshot = this.snapshots.get(key);
    if (!snapshot || !sameContext(snapshot.context, context)) return;
    const { firstEnd, text } = snapshot;
    const index = Number(match[2]);
    const start = boundary(text, firstEnd + index * pageSize);
    if (start >= text.length) return;
    const end = boundary(text, Math.min(text.length, firstEnd + (index + 1) * pageSize));
    const nextCursor = end < text.length ? key + "." + (index + 1) : undefined;
    return { text: text.slice(start, end) + (nextCursor ? marker(nextCursor) : ""), nextCursor };
  }
}
