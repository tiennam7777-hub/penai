import { sql } from "drizzle-orm";
import type { WorkspaceContext } from "@penai/shared";
import type { Db } from "./client.js";
import { withWorkspace } from "./context.js";

export type FollowKind = "order" | "note" | "time";
export type FollowAction = {
  id: string; revision: number; action: "verify" | "claim" | "release" | "check" | "confirmed" | "declined" | "handled";
  feasible?: boolean | undefined; sample?: string | undefined; time?: string | undefined; code?: string | undefined;
  reply?: string | undefined; reason?: string | undefined;
};

export async function queueOrchidFollowup(db: Db, ctx: WorkspaceContext, channel: string, thread: string,
  item: { key: string; text: string; kind: FollowKind; received: Date; requested: Date | null }) {
  return withWorkspace(db, ctx, async tx => {
    const result = await tx.execute(sql`
      INSERT INTO orchid_followups(workspace_id, channel_id, thread_id, source_msg, request, kind, received_at, requested_at)
      VALUES (${ctx.workspaceId},${channel},${thread},${item.key},${item.text},${item.kind},${item.received},${item.requested})
      ON CONFLICT(workspace_id, channel_id, thread_id, source_msg)
      DO UPDATE SET source_msg=excluded.source_msg RETURNING id`);
    return String(result.rows[0]!.id);
  });
}

export async function orchidFollowupOpen(db: Db, ctx: WorkspaceContext, channel: string, thread: string) {
  return withWorkspace(db, ctx, async tx => (await tx.execute(sql`
    SELECT 1 FROM orchid_followups WHERE workspace_id=${ctx.workspaceId} AND channel_id=${channel}
    AND thread_id=${thread} AND outcome IS NULL LIMIT 1`)).rows.length > 0);
}

// Pair only receipts produced for the same inbound turn. Never infer a match by proximity.
export async function linkOrchidReceipts(db: Db, ctx: WorkspaceContext, id: string, dispatch: string | null, draft: string | null) {
  await withWorkspace(db, ctx, tx => tx.execute(sql`
    UPDATE orchid_followups SET dispatch_id=coalesce(dispatch_id,${dispatch}::uuid), draft_id=coalesce(draft_id,${draft}::uuid)
    WHERE workspace_id=${ctx.workspaceId} AND id=${id} AND outcome IS NULL`));
}

export async function countOrchidFollowups(db: Db, ctx: WorkspaceContext, channel: string) {
  return withWorkspace(db, ctx, async tx => {
    const result = await tx.execute(sql`SELECT count(*)::int AS total,
      count(*) FILTER (WHERE received_at < now()-interval '15 minutes' OR requested_at <= now())::int AS waiting
      FROM orchid_followups WHERE workspace_id=${ctx.workspaceId} AND channel_id=${channel} AND outcome IS NULL`);
    return result.rows[0];
  });
}

export async function listOrchidFollowups(db: Db, ctx: WorkspaceContext, channel: string, done: boolean, offset: number) {
  return withWorkspace(db, ctx, async tx => {
    const rows = await tx.execute(sql`
      SELECT f.id,f.thread_id,f.request,f.kind,f.received_at,f.requested_at,f.revision,f.checked_at,
        f.verified_at,f.verified_code,f.feasible,f.sample_check,f.time_check,f.outcome,f.final_code,f.reason,f.updated_at,f.reply_id::text,
        coalesce(nullif(t.contact_alias,''),t.name,f.thread_id) AS customer,u.name AS owner,
        f.owner_id=${ctx.userId} AS mine, f.owner_id IS NOT NULL AS assigned,
        CASE WHEN d.status='sent' THEN d.kiot_order_code END AS suggested_code,
        CASE WHEN d.status='failed' AND d.error LIKE 'Phí ship%' THEN 'Cần xác minh số tiền phí giao'
          WHEN d.status='failed' THEN 'Tạo phiếu lỗi, đối chiếu trước khi thử lại'
          WHEN d.status='sent' AND d.kiot_order_id IS NOT NULL THEN 'Có phiếu'
          ELSE 'Cần đối chiếu phiếu' END AS slip_status,
        CASE WHEN p.status='sent' AND coalesce(p.zalo_message_id,'')<>'' THEN 'Đã báo phân đơn'
          WHEN p.status='failed' THEN 'Báo phân đơn lỗi' ELSE 'Cần đối chiếu báo phân đơn' END AS group_status,
        count(*) OVER()::int AS total,
        CASE WHEN f.owner_id=${ctx.userId} AND f.checked_at IS NOT NULL AND f.outcome IS NULL THEN
          (SELECT json_agg(x) FROM (SELECT m.id::text AS id,left(m.text,240) AS text,m.sent_at FROM inbox_messages m
           WHERE m.workspace_id=f.workspace_id AND m.channel_id=f.channel_id AND m.thread_id=f.thread_id
           AND m.direction='out' AND m.source IN ('web','app') AND m.sent_at>=f.checked_at
           AND m.msg_id<>'' AND coalesce(m.meta->>'removed','')='' AND btrim(m.text)<>''
           ORDER BY m.sent_at DESC LIMIT 20) x) END AS replies
      FROM orchid_followups f LEFT JOIN users u ON u.id=f.owner_id
      LEFT JOIN inbox_threads t ON t.channel_id=f.channel_id AND t.thread_id=f.thread_id AND t.workspace_id=f.workspace_id
      LEFT JOIN kiotviet_order_drafts d ON d.id=f.draft_id AND d.workspace_id=f.workspace_id
      LEFT JOIN orchid_order_dispatches p ON p.id=f.dispatch_id AND p.workspace_id=f.workspace_id
      WHERE f.workspace_id=${ctx.workspaceId} AND f.channel_id=${channel} AND (f.outcome IS NOT NULL)=${done}
      ORDER BY CASE WHEN f.outcome IS NULL THEN f.received_at END ASC, f.updated_at DESC, f.id LIMIT 40 OFFSET ${offset}`);
    return { rows: rows.rows, total: Number(rows.rows[0]?.total ?? 0) };
  });
}

export function followupError(task: { revision: number; owner_id: string | null; outcome: string | null;
  kind: FollowKind; verified_code?: string | null; feasible: boolean; checked_at: unknown }, user: string, input: FollowAction, admin: boolean) {
  if (task.outcome || task.revision !== input.revision) return "Việc đã thay đổi. Vui lòng tải lại.";
  if (input.action === "claim") return task.owner_id ? "Đã có người nhận." : null;
  if (task.owner_id !== user && !(admin && input.action === "release")) return "Cần nhận việc trước.";
  if (input.action === "release") return null;
  if (input.action === "check") return input.sample?.trim() && input.time?.trim() ? null : "Ghi kết quả kiểm tra mẫu và giờ giao.";
  if (input.action === "verify") return task.kind === "order" && task.checked_at && task.feasible && input.code?.trim()
    ? null : "Cần kiểm tra mẫu, giờ giao và nhập mã phiếu.";
  if (input.action === "confirmed" && (!task.verified_code || task.verified_code !== input.code)) return "Đối chiếu đúng mã phiếu trước khi báo khách.";
  if (!task.checked_at || !input.reply) return "Cần kiểm tra và chọn tin đã báo lại khách.";
  if (input.action === "confirmed" && (!task.feasible || task.kind !== "order" || !input.code?.trim())) return "Cần xác minh mẫu, khả năng giao và mã phiếu.";
  if (input.action === "handled" && task.kind === "order") return "Đơn đặt cần kết quả chốt hoặc lý do không chốt.";
  if (input.action === "declined" && !input.reason?.trim()) return "Cần ghi lý do không chốt.";
  return null;
}

export async function changeOrchidFollowup(db: Db, ctx: WorkspaceContext, channel: string, input: FollowAction) {
  return withWorkspace(db, ctx, async tx => {
    const task = (await tx.execute(sql`SELECT * FROM orchid_followups WHERE workspace_id=${ctx.workspaceId}
      AND channel_id=${channel} AND id=${input.id} FOR UPDATE`)).rows[0];
    if (!task) return "Không tìm thấy việc.";
    const error = followupError({ revision: Number(task.revision), owner_id: task.owner_id as string | null,
      outcome: task.outcome as string | null, kind: task.kind as FollowKind, verified_code: task.verified_code as string | null, feasible: task.feasible === true, checked_at: task.checked_at },
      ctx.userId,input,ctx.role === "ws_admin");
    if (error) return error;
    const action = input.action;
    const closing = ["confirmed","declined","handled"].includes(action);
    const code = action === "confirmed" || action === "verify" ? input.code!.trim() : null;
    if (action === "confirmed" && !task.verified_at) return "Chưa có mốc xác minh phiếu.";
    if (closing) {
      const reply = (await tx.execute(sql`SELECT m.text FROM inbox_messages m
        WHERE m.workspace_id=${ctx.workspaceId} AND m.channel_id=${channel} AND m.thread_id=${task.thread_id}
        AND m.id=${input.reply} AND m.direction='out' AND m.source IN ('web','app') AND m.msg_id<>''
        AND m.sent_at>=${action === "confirmed" ? task.verified_at : task.checked_at} AND coalesce(m.meta->>'removed','')='' FOR SHARE`)).rows[0];
      if (!reply || !usableFollowupReply(String(reply.text), action === "confirmed")) return "Chọn tin nhân viên đã báo kết quả sau khi kiểm tra, chưa bị thu hồi.";
    }
    if (code) {
      // Manual recovery requires a staff group message containing both the exact code and this task's reference.
      const verified = await tx.execute(sql`SELECT d.id FROM kiotviet_order_drafts d
        JOIN channels c ON c.id=d.source_channel_id AND c.workspace_id=d.workspace_id
        WHERE d.workspace_id=${ctx.workspaceId} AND d.source_channel_id=${channel} AND d.source_thread_id=${task.thread_id}
          AND d.created_at>=${task.received_at} AND d.status='sent' AND d.kiot_order_id IS NOT NULL AND d.kiot_order_code=${code}
          AND ((d.id=${task.draft_id} AND EXISTS (SELECT 1 FROM orchid_order_dispatches p
            WHERE p.id=${task.dispatch_id} AND p.workspace_id=d.workspace_id AND p.source_channel_id=d.source_channel_id
              AND p.source_thread_id=d.source_thread_id AND p.target_thread_id=c.config->>'orchid_order_dispatch_group'
              AND p.status='sent' AND coalesce(p.zalo_message_id,'')<>'' AND p.order_fingerprint LIKE 'order-session:%'))
          OR EXISTS (SELECT 1 FROM inbox_messages g WHERE g.workspace_id=d.workspace_id AND g.channel_id=d.source_channel_id
            AND g.thread_id=c.config->>'orchid_order_dispatch_group' AND g.direction='out' AND g.source IN ('web','app')
            AND g.sent_at>=${task.received_at} AND g.msg_id<>'' AND coalesce(g.meta->>'removed','')=''
            AND strpos(g.text,${"[BG " + input.id + " " + code + "]"})>0)) FOR SHARE OF d`);
      if (!verified.rows.length) return "Chưa đối chiếu được mã phiếu và báo nhóm Phan Don Cam Hoa của chính việc này.";
    }
    const patch = action === "claim" ? sql`owner_id=${ctx.userId}`
      : action === "release" ? sql`owner_id=NULL`
      : action === "verify" ? sql`verified_at=now(),verified_code=${code}`
      : action === "check" ? sql`verified_at=NULL,verified_code=NULL,feasible=${input.feasible === true},sample_check=${input.sample},time_check=${input.time},checked_at=now()`
      : sql`outcome=${action},reply_id=${input.reply},final_code=${code},reason=${input.reason ?? null}`;
    await tx.execute(sql`UPDATE orchid_followups SET ${patch}, revision=revision+1, updated_at=now(),
      history=history || jsonb_build_array(${JSON.stringify({ ...input, user:ctx.userId, at:new Date().toISOString() })}::jsonb)
      WHERE workspace_id=${ctx.workspaceId} AND channel_id=${channel} AND id=${input.id}`);
    return null;
  });
}

export function usableFollowupReply(text: string, confirmed = false) {
  if (confirmed && (/(?:chưa|không|hủy|huỷ|đợi|chờ|[?？])/iu.test(text) ||
      !/(?:chốt|nhận đơn|xác nhận|giao|làm được|đặt thành công)/iu.test(text))) return false;
  return text.trim().length >= 8 && !/^(?:dạ|vâng|ok)(?:\s+(?:anh|chị|em|ạ|nha|nhé))*[.! ]*$/iu.test(text.trim())
    && !/(?:để|sẽ|đang|chờ).{0,18}kiểm tra|sẽ báo lại/iu.test(text);
}
