import { sql } from 'drizzle-orm';
import type { WorkspaceContext } from '@penai/shared';
import type { Db } from './client.js';
import { withWorkspace } from './context.js';

export type KvReadJob = {
  id: string; workspace_id: string; user_id: string; client_id: string; grant_id: string | null;
  query: Record<string, unknown>; policy_hash: string; connection_hash: string;
  status: string; pass: number; offset_count: number; source_total: number | null; matched_count: number;
  lease_id: string | null; error_code: string | null; created_at: string; updated_at: string; expires_at: string;
};
export async function kvReadPermission(db: Db, ctx: WorkspaceContext) {
  return withWorkspace(db, ctx, async tx => {
    const r = await tx.execute(sql`SELECT branch_ids, financial FROM kiotviet_read_permissions WHERE user_id=${ctx.userId}`);
    const row = r.rows[0] as { branch_ids: Array<string | number>; financial: boolean } | undefined;
    return row ? { branches: row.branch_ids.map(Number), financial: row.financial } : null;
  });
}
export async function kvReadSavePermission(db: Db, ctx: WorkspaceContext, userId: string, branches: number[], financial: boolean) {
  return withWorkspace(db, ctx, async tx => {
    const member = await tx.execute(sql`SELECT user_id FROM workspace_members WHERE user_id=${userId}`);
    if (!member.rows.length) throw new Error('USER_NOT_IN_WORKSPACE');
    await tx.execute(sql`INSERT INTO kiotviet_read_permissions(workspace_id,user_id,branch_ids,financial)
      VALUES(${ctx.workspaceId},${userId},ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(branches)}::jsonb)::bigint),${financial})
      ON CONFLICT(workspace_id,user_id) DO UPDATE SET branch_ids=excluded.branch_ids,financial=excluded.financial,updated_at=now()`);
  });
}
export async function kvReadPermissions(db: Db, ctx: WorkspaceContext) {
  return withWorkspace(db,ctx,async tx => (await tx.execute(sql`SELECT user_id,branch_ids,financial,updated_at FROM kiotviet_read_permissions`)).rows);
}
export async function kvReadStartAudit(db: Db, ctx: WorkspaceContext, client: string, tool: string, filters: unknown): Promise<string> {
  return withWorkspace(db,ctx,async tx => {
    const r=await tx.execute(sql`INSERT INTO kiotviet_read_audit(workspace_id,user_id,client_id,tool,filters)
      VALUES(${ctx.workspaceId},${ctx.userId},${client},${tool},${JSON.stringify(filters)}::jsonb) RETURNING id`);
    return String(r.rows[0]!.id);
  });
}
export async function kvReadFinishAudit(db: Db, ctx: WorkspaceContext, id: string, status: string, count=0, error: string|null=null) {
  await withWorkspace(db,ctx,tx => tx.execute(sql`UPDATE kiotviet_read_audit SET status=${status},row_count=${count},error_code=${error},finished_at=now() WHERE id=${id}`));
}
export async function kvReadAudit(db: Db, ctx: WorkspaceContext) {
  return withWorkspace(db,ctx,async tx => (await tx.execute(sql`SELECT * FROM kiotviet_read_audit ORDER BY created_at DESC LIMIT 100`)).rows);
}
export async function kvReadCreateJob(db: Db, ctx: WorkspaceContext, input: {client:string;grant?:string;query:unknown;policy:string;connection:string}):Promise<KvReadJob> {
  return withWorkspace(db,ctx,async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${ctx.workspaceId+':'+ctx.userId}))`);
    const active=await tx.execute(sql`SELECT count(*)::int AS n FROM kiotviet_read_jobs WHERE user_id=${ctx.userId} AND status IN ('queued','running') AND expires_at>now()`);
    if(Number(active.rows[0]!.n)>=5)throw new Error('TOO_MANY_QUERIES');
    const r=await tx.execute(sql`INSERT INTO kiotviet_read_jobs(workspace_id,user_id,client_id,grant_id,query,policy_hash,connection_hash)
      VALUES(${ctx.workspaceId},${ctx.userId},${input.client},${input.grant??null},${JSON.stringify(input.query)}::jsonb,${input.policy},${input.connection}) RETURNING *`);
    return r.rows[0] as KvReadJob;
  });
}
export async function kvReadGetJob(db: Db,ctx: WorkspaceContext,id:string):Promise<KvReadJob|null> {
  return withWorkspace(db,ctx,async tx => (await tx.execute(sql`SELECT * FROM kiotviet_read_jobs WHERE id=${id} AND user_id=${ctx.userId} AND expires_at>now()`)).rows[0] as KvReadJob??null);
}
export async function kvReadRecentJobs(db:Db,ctx:WorkspaceContext) {
  return withWorkspace(db,ctx,async tx=>(await tx.execute(sql`SELECT id,query,status,pass,offset_count,source_total,matched_count,error_code,created_at,updated_at FROM kiotviet_read_jobs WHERE user_id=${ctx.userId} AND expires_at>now() ORDER BY created_at DESC LIMIT 30`)).rows);
}
/** Discover work only inside known workspaces. RLS is never bypassed by the worker. */
export async function kvReadClaimJob(db:Db,ctx:WorkspaceContext,lease:string):Promise<KvReadJob|null> {
  return withWorkspace(db,ctx,async tx => {
    const r=await tx.execute(sql`UPDATE kiotviet_read_jobs SET status='running',lease_id=${lease},lease_until=now()+interval '90 seconds',updated_at=now()
      WHERE id=(SELECT id FROM kiotviet_read_jobs WHERE status IN ('queued','running') AND expires_at>now()
        AND (lease_until IS NULL OR lease_until<now()) ORDER BY updated_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`);
    return r.rows[0] as KvReadJob??null;
  });
}
export async function kvReadFailJob(db:Db,ctx:WorkspaceContext,job:KvReadJob,error:string) {
  await withWorkspace(db,ctx,tx=>tx.execute(sql`UPDATE kiotviet_read_jobs SET status='failed',error_code=${error},lease_until=NULL,updated_at=now() WHERE id=${job.id} AND lease_id=${job.lease_id}`));
}
/** One API page and its checkpoint commit together: restart can never skip an uncommitted page. */
export async function kvReadCommitPage(db:Db,ctx:WorkspaceContext,job:KvReadJob,input:{total:number;sourceIds:number[];rows:Array<{id:number;data:unknown;hash:string}>}) {
  return withWorkspace(db,ctx,async tx=>{
    const locked=await tx.execute(sql`SELECT id FROM kiotviet_read_jobs WHERE id=${job.id} AND lease_id=${job.lease_id} FOR UPDATE`);
    if(!locked.rows.length) throw new Error('LEASE_LOST');
    if(job.source_total!==null && job.source_total!==input.total) throw new Error('SOURCE_CHANGED');
    const seen=await tx.execute(sql`INSERT INTO kiotviet_read_seen(workspace_id,job_id,pass,source_id)
      SELECT ${ctx.workspaceId},${job.id},${job.pass},value::bigint FROM jsonb_array_elements_text(${JSON.stringify(input.sourceIds)}::jsonb)
      ON CONFLICT DO NOTHING RETURNING source_id`);
    if(seen.rows.length!==input.sourceIds.length) throw new Error('PAGINATION_DUPLICATE');
    if(job.pass===1) {
      await tx.execute(sql`INSERT INTO kiotviet_read_items(workspace_id,job_id,source_id,data,row_hash)
        SELECT ${ctx.workspaceId},${job.id},r.id,r.data,r.hash FROM jsonb_to_recordset(${JSON.stringify(input.rows)}::jsonb) AS r(id bigint,data jsonb,hash text)`);
    } else {
      const verified=await tx.execute(sql`UPDATE kiotviet_read_items i SET verified=true
        FROM jsonb_to_recordset(${JSON.stringify(input.rows)}::jsonb) AS r(id bigint,data jsonb,hash text)
        WHERE i.job_id=${job.id} AND i.source_id=r.id AND i.row_hash=r.hash RETURNING i.source_id`);
      if(verified.rows.length!==input.rows.length) throw new Error('SOURCE_CHANGED');
    }
    const offset=job.offset_count+input.sourceIds.length;
    if(offset>input.total || (!input.sourceIds.length && offset<input.total)) throw new Error('PAGINATION_INCOMPLETE');
    const end=offset===input.total;
    if(end && job.pass===2) {
      const counts=await tx.execute(sql`SELECT count(*)::int AS n,count(*) FILTER(WHERE NOT verified)::int AS unverified FROM kiotviet_read_items WHERE job_id=${job.id}`);
      if(Number(counts.rows[0]!.unverified)!==0) throw new Error('SOURCE_CHANGED');
      await tx.execute(sql`UPDATE kiotviet_read_jobs SET status='complete',offset_count=${offset},source_total=${input.total},matched_count=${Number(counts.rows[0]!.n)},lease_until=NULL,updated_at=now() WHERE id=${job.id}`);
    } else {
      await tx.execute(sql`UPDATE kiotviet_read_jobs SET pass=${end?2:job.pass},offset_count=${end?0:offset},source_total=${input.total},
        matched_count=(SELECT count(*) FROM kiotviet_read_items WHERE job_id=${job.id}),lease_until=NULL,updated_at=now() WHERE id=${job.id}`);
    }
  });
}
export async function kvReadRows(db:Db,ctx:WorkspaceContext,id:string,after:number,limit:number) {
  return withWorkspace(db,ctx,async tx=>(await tx.execute(sql`SELECT source_id,data FROM kiotviet_read_items WHERE job_id=${id} AND source_id>${after} ORDER BY source_id LIMIT ${limit}`)).rows as Array<{source_id:string;data:Record<string,unknown>}>);
}
export async function kvReadCleanup(db:Db,ctx:WorkspaceContext) {
  await withWorkspace(db,ctx,async tx=>{
    await tx.execute(sql`DELETE FROM kiotviet_read_jobs WHERE expires_at<now()`);
    await tx.execute(sql`DELETE FROM kiotviet_read_audit WHERE created_at<now()-interval '90 days'`);
  });
}
export async function kvReadSheets(db:Db,ctx:WorkspaceContext) {
  return withWorkspace(db,ctx,async tx=>(await tx.execute(sql`SELECT spreadsheet_id,credentials_encrypted FROM kiotviet_read_sheets WHERE workspace_id=${ctx.workspaceId}`)).rows[0] as {spreadsheet_id:string;credentials_encrypted:string}|undefined??null);
}
export async function kvReadSaveSheets(db:Db,ctx:WorkspaceContext,id:string,encrypted:string) {
  await withWorkspace(db,ctx,tx=>tx.execute(sql`INSERT INTO kiotviet_read_sheets(workspace_id,spreadsheet_id,credentials_encrypted) VALUES(${ctx.workspaceId},${id},${encrypted})
    ON CONFLICT(workspace_id) DO UPDATE SET spreadsheet_id=excluded.spreadsheet_id,credentials_encrypted=excluded.credentials_encrypted,updated_at=now()`));
}
export async function kvReadWorkspaceIds(db:Db):Promise<string[]> {
  return (await db.execute(sql`SELECT id FROM workspaces`)).rows.map(r=>String(r.id));
}
