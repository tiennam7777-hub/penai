import { createHash } from "node:crypto";
import type { FollowKind } from "@penai/db";
import { orchidBoardNote, orchidDecorOrder, orchidRepeatRequest, orchidSimpleNote } from "./orchid-order-reply.js";

export function requestedOrchidTime(text: string, received: Date): Date | null {
  const t = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (/[?？]|\b(?:tam|khoang|hoac|den|truoc|sau|tu|hay)\b/.test(t)) return null;
  const match = t.match(/\b(0?[1-9]|1[01])\s*(?:h|gio|:)\s*([0-5]\d)?\s*sang mai\b/) ??
    t.match(/\bsang mai\s+(?:giao\s+)?(?:luc\s+)?(0?[1-9]|1[01])\s*(?:h|gio|:)\s*([0-5]\d)?\b/);
  if (!match) return null;
  const local = new Date(received.getTime() + 7 * 3600_000);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()+1,
    Number(match[1])-7, Number(match[2] ?? 0)));
}

export function orchidFollowItem(text: string, msgId: string | undefined, received: Date, fallback?: FollowKind) {
  const kind = orchidSimpleNote(text) || orchidBoardNote(text) ? "note" : orchidDecorOrder(text) || orchidRepeatRequest(text) ? "order" :
    /(?:giao.{0,32}(?:sáng mai|mai|giờ|\d+h)|sáng mai.{0,20}giao)/iu.test(text) &&
      !/(?:hủy|huỷ|ngừng|đừng giao|phí giao)/iu.test(text) ? "time" : fallback;
  if (!kind) return null;
  return { text, key: msgId || createHash("sha256").update(received.toISOString()+text).digest("hex"),
    kind, received, requested: requestedOrchidTime(text,received) };
}
