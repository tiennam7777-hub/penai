import { sql } from 'drizzle-orm';
import type { WorkspaceContext } from '@penai/shared';
import type { Db } from './client.js';

export type ReportCollection = 'orchids' | 'dlog';
export type ReportGroup = 'work' | 'five_minute' | 'attendance' | 'transfers' | 'hanoi_work' | 'issues' | 'damaged_plants' | 'receiving';
export type ReportSource = {
  collection: ReportCollection; group_key: ReportGroup; channel_id: string | null; thread_id: string | null; expected_name: string;
  allow_media: boolean; valid: boolean; oldest_at: string | null; latest_at: string | null;
};
export type ReportMessage = {
  id: string; msg_id: string; sender_id: string; sender_name: string; sent_at: string;
  content_type: string; text: string; media: Record<string,unknown> | null; meta: Record<string,unknown> | null;
};
const iso = (v: unknown) => v == null ? null : new Date(String(v)).toISOString();

/** One consistent authorization/data view, with SQL writes forbidden even accidentally. */
async function reportRead<T>(db:Db,ctx:WorkspaceContext,fn:(tx:Db)=>Promise<T>):Promise<T> {
  return db.transaction(async tx=>{
    await tx.execute(sql`SELECT set_config('app.workspace_id',${ctx.workspaceId},true)`);
    return fn(tx as unknown as Db);
  },{isolationLevel:'repeatable read',accessMode:'read only'});
}

export async function orchidReportSources(db:Db,ctx:WorkspaceContext,collection:ReportCollection='orchids'):Promise<ReportSource[]> {
  return reportRead(db,ctx,async tx=>{
    const r=await tx.execute(sql`SELECT s.*,r.allow_media,
      (c.enabled AND c.kind='zalo_personal' AND c.config->'inbox' IS DISTINCT FROM 'false'::jsonb
        AND t.kind='group' AND t.is_contact AND t.name=s.expected_name) IS TRUE AS valid,
      (SELECT min(sent_at) FROM inbox_messages m WHERE m.channel_id=s.channel_id AND m.thread_id=s.thread_id AND m.direction='in') AS oldest_at,
      (SELECT max(sent_at) FROM inbox_messages m WHERE m.channel_id=s.channel_id AND m.thread_id=s.thread_id AND m.direction='in') AS latest_at
      FROM report_read_sources s JOIN report_readers r USING(workspace_id,collection)
      LEFT JOIN channels c ON c.id=s.channel_id AND c.workspace_id=s.workspace_id
      LEFT JOIN inbox_threads t ON t.channel_id=s.channel_id AND t.thread_id=s.thread_id
      WHERE r.user_id=${ctx.userId} AND s.collection=${collection} ORDER BY s.group_key`);
    return r.rows.map(row=>({...row,oldest_at:iso(row.oldest_at),latest_at:iso(row.latest_at)})) as ReportSource[];
  });
}

/** Rechecks reader and pinned source in the same transaction as each read. */
export async function orchidReportPage(db:Db,ctx:WorkspaceContext,q:{
  collection?:ReportCollection; group:ReportGroup; from:string; to:string; after:string; snapshot?:string; limit:number; messageId?:string;
}):Promise<{snapshot:string;total:number;rows:ReportMessage[]}> {
  return reportRead(db,ctx,async tx=>{
    const auth=await tx.execute(sql`SELECT s.channel_id,s.thread_id FROM report_read_sources s
      JOIN report_readers r USING(workspace_id,collection) JOIN channels c ON c.id=s.channel_id
      JOIN inbox_threads t ON t.channel_id=s.channel_id AND t.thread_id=s.thread_id
      WHERE r.user_id=${ctx.userId} AND s.collection=${q.collection??'orchids'} AND s.group_key=${q.group} AND c.enabled AND c.kind='zalo_personal'
      AND c.config->'inbox' IS DISTINCT FROM 'false'::jsonb AND t.kind='group' AND t.is_contact AND t.name=s.expected_name
      ${q.messageId ? sql`AND r.allow_media` : sql``}`);
    const source=auth.rows[0]; if(!source)throw new Error('REPORT_ACCESS_DENIED');
    const high=await tx.execute(sql`SELECT coalesce(max(id),0)::text AS id FROM inbox_messages
      WHERE channel_id=${source.channel_id}::uuid AND thread_id=${source.thread_id}`);
    const snapshot=q.snapshot??String(high.rows[0]!.id);
    const result=await tx.execute(sql`WITH unique_messages AS (
      SELECT DISTINCT ON (coalesce(nullif(msg_id,''),'local:'||id::text))
        id,msg_id,sender_id,sender_name,sent_at,content_type,text,media,meta
      FROM inbox_messages WHERE channel_id=${source.channel_id}::uuid AND thread_id=${source.thread_id}
        AND direction='in' AND sent_at>=${q.from}::timestamptz AND sent_at<${q.to}::timestamptz
        AND id<=${snapshot}::bigint
      ORDER BY coalesce(nullif(msg_id,''),'local:'||id::text),id
    ) SELECT id::text AS id,msg_id,sender_id,sender_name,sent_at,content_type,text,media,meta,
        (SELECT count(*)::int FROM unique_messages) AS total
      FROM unique_messages WHERE id>${q.after}::bigint ${q.messageId ? sql`AND msg_id=${q.messageId}` : sql``}
      ORDER BY unique_messages.id LIMIT ${q.limit+1}`);
    const rows=result.rows.map(row=>({...row,sent_at:iso(row.sent_at)!})) as ReportMessage[];
    // An empty final page is valid; total remains accurate even after the last row.
    let total=Number(result.rows[0]?.total??0);
    if(!rows.length && q.after!=='0') {
      const count=await tx.execute(sql`SELECT count(DISTINCT coalesce(nullif(msg_id,''),'local:'||id::text))::int AS total
        FROM inbox_messages WHERE channel_id=${source.channel_id}::uuid AND thread_id=${source.thread_id}
        AND direction='in' AND sent_at>=${q.from}::timestamptz AND sent_at<${q.to}::timestamptz AND id<=${snapshot}::bigint`);
      total=Number(count.rows[0]?.total??0);
    }
    return {snapshot,total,rows};
  });
}
