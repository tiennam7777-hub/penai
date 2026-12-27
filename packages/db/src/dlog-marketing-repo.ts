import { sql } from 'drizzle-orm';
import type { WorkspaceContext } from '@penai/shared';
import type { Db } from './client.js';
import { withWorkspace } from './context.js';
type Item={id:string;kind:string;data:Record<string,any>;revision:number;status:string;approved_snapshot:unknown};
// Single source pin verified from live membership on 2026-12-27; never expand the report collections.
const sourceChannel='d75ea0f7-7cac-434f-9d70-4efc62ca919d';
const sourceThread='4028699200352753137';
async function sourceReady(tx:Db){return !!(await tx.execute(sql`SELECT t.id FROM inbox_threads t JOIN channels c ON c.id=t.channel_id WHERE t.channel_id=${sourceChannel} AND t.thread_id=${sourceThread} AND t.kind='group' AND t.name='Đặt Hoa DLOG - Orchids World' AND t.is_contact AND c.enabled AND c.kind='zalo_personal'`)).rows[0];}
async function actor(tx:Db,ctx:WorkspaceContext){
 const r=(await tx.execute(sql`SELECT m.role,u.is_active FROM workspace_members m JOIN users u ON u.id=m.user_id WHERE m.user_id=${ctx.userId}`)).rows[0];
 if(ctx.role!=='ws_admin'||r?.role!=='ws_admin'||!r.is_active)throw new Error('DLOG_ACCESS_DENIED');
}
async function event(tx:Db,ctx:WorkspaceContext,id:string|null,action:string,details:unknown={}){
 await tx.execute(sql`INSERT INTO dm_events(workspace_id,item_id,actor_id,action,details) VALUES(${ctx.workspaceId},${id},${ctx.userId},${action},${JSON.stringify(details)}::jsonb)`);
}
export async function dmList(db:Db,ctx:WorkspaceContext,kind:string,after?:string){return withWorkspace(db,ctx,async tx=>{
 await actor(tx,ctx);const rows=(await tx.execute(sql`SELECT * FROM dm_items WHERE kind=${kind} AND (${after??null}::uuid IS NULL OR id>${after??null}::uuid) ORDER BY id LIMIT 101`)).rows;
 return {items:rows.slice(0,100),next_after:rows.length>100?rows[99]!.id:null};
});}
export async function dmSave(db:Db,ctx:WorkspaceContext,kind:string,data:Record<string,any>,key:string,id?:string,revision?:number){return withWorkspace(db,ctx,async tx=>{
 await actor(tx,ctx);
 if(kind==='asset'&&!(await tx.execute(sql`SELECT id FROM dm_media WHERE id=${data.media_id}`)).rows.length)throw new Error('DLOG_MEDIA_NOT_FOUND');
 if(id){const old=(await tx.execute(sql`SELECT * FROM dm_items WHERE id=${id} FOR UPDATE`)).rows[0] as Item|undefined;
  if(!old||old.kind!==kind)throw new Error('DLOG_NOT_FOUND');
  if(old.revision!==revision)throw new Error('DLOG_CONFLICT_REFRESH');
  if(['published','unknown'].includes(old.status))throw new Error('DLOG_IMMUTABLE_RESULT');
  await tx.execute(sql`UPDATE dm_items SET data=${JSON.stringify(data)}::jsonb,dedup_key=${key},revision=revision+1,status='draft',approved_snapshot=NULL,approved_by=NULL,approved_at=NULL,updated_at=now() WHERE id=${id}`);
 }else{
  const r=(await tx.execute(sql`INSERT INTO dm_items(workspace_id,kind,dedup_key,data) VALUES(${ctx.workspaceId},${kind},${key},${JSON.stringify(data)}::jsonb) ON CONFLICT(workspace_id,kind,dedup_key) DO NOTHING RETURNING id`)).rows[0];
  if(!r)throw new Error('DLOG_DUPLICATE_USE_EDIT');id=String(r.id);
 }
 await event(tx,ctx,id!,'save',{kind});return {id};
});}
export async function dmAction(db:Db,ctx:WorkspaceContext,id:string,revision:number,action:string,result?:string){return withWorkspace(db,ctx,async tx=>{
 await actor(tx,ctx);await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${ctx.workspaceId+':dlog'}))`);
 const item=(await tx.execute(sql`SELECT * FROM dm_items WHERE id=${id} FOR UPDATE`)).rows[0] as Item|undefined;
 if(!item)throw new Error('DLOG_NOT_FOUND');if(item.revision!==revision)throw new Error('DLOG_CONFLICT_REFRESH');
 const transitions:Record<string,string[]>={approve:['draft'],skip:['draft','approved','manual','failed'],manual:['approved'],published:['manual'],failed:['manual'],unknown:['manual']};
 if(!transitions[action]?.includes(item.status))throw new Error('DLOG_INVALID_TRANSITION');
 let snapshot:unknown=item.approved_snapshot;
 if(action==='approve'){
  if(!['post','ad'].includes(item.kind))throw new Error('DLOG_INVALID_TRANSITION');
  if(item.kind==='ad'){
   const sum=(await tx.execute(sql`SELECT COALESCE(sum((data->>'amount')::bigint),0) AS total FROM dm_items WHERE kind='ad' AND status IN ('approved','manual','published','unknown') AND data->>'month'=${item.data.month}`)).rows[0];
   if(Number(sum?.total??0)+Number(item.data.amount)>4500000)throw new Error('DLOG_MONTHLY_BUDGET_EXCEEDED');
  }
  const media=[];
  if(item.kind==='post'){
   if(!item.data.public_info_confirmed)throw new Error('DLOG_PUBLIC_REVIEW_REQUIRED');
   for(const assetId of item.data.assets as string[]){
    const a=(await tx.execute(sql`SELECT i.id,i.data,m.sha256,m.mime FROM dm_items i JOIN dm_media m ON m.id=(i.data->>'media_id')::uuid WHERE i.id=${assetId} AND i.kind='asset' FOR SHARE OF i`)).rows[0];
    if(!a||(a.data as any).clearance!=='public')throw new Error('DLOG_ASSET_NOT_PUBLIC');
    media.push({asset_id:a.id,media_id:(a.data as any).media_id,sha256:a.sha256,mime:a.mime});
   }
  }
  snapshot=item.kind==='post'?{title:item.data.title,text:item.data.text,channel:item.data.channel,due_at:item.data.due_at,mode:item.data.mode,media}:{title:item.data.title,month:item.data.month,amount:item.data.amount,channel:item.data.channel};
 }
 // Always recheck clearance when handing an approved post to a human publisher.
 if(action==='manual'&&item.kind==='post'){
  for(const assetId of item.data.assets as string[]){const a=(await tx.execute(sql`SELECT data FROM dm_items WHERE id=${assetId} AND kind='asset' FOR SHARE`)).rows[0];if(!a||(a.data as any).clearance!=='public')throw new Error('DLOG_ASSET_NOT_PUBLIC');
   const approved=(item.approved_snapshot as {media?:{asset_id:string;media_id:string}[]})?.media?.find(m=>m.asset_id===assetId);
   if(!approved||approved.media_id!==(a.data as any).media_id)throw new Error('DLOG_MEDIA_CHANGED_REVIEW_AGAIN');
  }
 }
 if(item.kind==='ad'&&action!=='approve'&&action!=='skip')throw new Error('DLOG_AD_ACTIVATION_DISABLED');
 if(action==='published'&&!result)throw new Error('DLOG_POST_URL_REQUIRED');
 const status=action==='approve'?'approved':action==='skip'?'skipped':action;
 await tx.execute(sql`UPDATE dm_items SET status=${status},revision=revision+1,approved_snapshot=${JSON.stringify(snapshot)}::jsonb,approved_by=CASE WHEN ${action}='approve' THEN ${ctx.userId}::uuid ELSE approved_by END,approved_at=CASE WHEN ${action}='approve' THEN now() ELSE approved_at END,updated_at=now() WHERE id=${id}`);
 await event(tx,ctx,id,action,{revision,result:result??null});return {status};
});}
export async function dmPutMedia(db:Db,ctx:WorkspaceContext,mime:string,bytes:Buffer,sha:string){return withWorkspace(db,ctx,async tx=>{
 await actor(tx,ctx);const r=(await tx.execute(sql`INSERT INTO dm_media(workspace_id,mime,bytes,sha256) VALUES(${ctx.workspaceId},${mime},${bytes},${sha}) ON CONFLICT(workspace_id,sha256) DO NOTHING RETURNING id`)).rows[0]??(await tx.execute(sql`SELECT id FROM dm_media WHERE sha256=${sha}`)).rows[0]!;
 await event(tx,ctx,null,'media.archive',{id:r.id,sha256:sha});return r;
});}
export async function dmGetMedia(db:Db,ctx:WorkspaceContext,id:string){return withWorkspace(db,ctx,async tx=>{await actor(tx,ctx);return (await tx.execute(sql`SELECT mime,bytes FROM dm_media WHERE id=${id}`)).rows[0];});}
export async function dmReport(db:Db,ctx:WorkspaceContext){return withWorkspace(db,ctx,async tx=>{
 await actor(tx,ctx);
 return {target_plants:85000,monthly_budget_vnd:4500000,ad_activation_enabled:false,automatic_publishing_enabled:false,source_status:await sourceReady(tx)?'PINNED_ARCHIVE_ONLY':'SOURCE_UNAVAILABLE_OR_CHANGED',
 queue:(await tx.execute(sql`SELECT id,data->>'title' AS title,status,data->>'due_at' AS due_at FROM dm_items WHERE kind='post' AND status IN ('draft','approved','manual') AND (data->>'due_at')::timestamptz<=now() ORDER BY data->>'due_at' LIMIT 100`)).rows,
 funnel:(await tx.execute(sql`SELECT data->>'stage' AS stage,count(*)::int AS leads,sum((data->>'quantity')::bigint) AS quantity,sum((data->>'revenue')::bigint) AS revenue FROM dm_items WHERE kind='lead' GROUP BY data->>'stage'`)).rows,
 sources:(await tx.execute(sql`SELECT data->>'source' AS source,count(*)::int AS leads,count(*) FILTER(WHERE data->>'stage'='ordered')::int AS orders,sum(CASE WHEN data->>'stage'='ordered' THEN (data->>'revenue')::bigint ELSE 0 END) AS revenue FROM dm_items WHERE kind='lead' GROUP BY data->>'source'`)).rows,
 ad_reservations:(await tx.execute(sql`SELECT data->>'month' AS month,sum((data->>'amount')::bigint) AS reserved FROM dm_items WHERE kind='ad' AND status='approved' GROUP BY data->>'month'`)).rows,
 events:(await tx.execute(sql`SELECT id,item_id,action,details,created_at FROM dm_events ORDER BY created_at DESC,id LIMIT 100`)).rows};
});}
export async function dmSource(db:Db,ctx:WorkspaceContext,after=0){return withWorkspace(db,ctx,async tx=>{
 await actor(tx,ctx);if(!await sourceReady(tx))throw new Error('DLOG_SOURCE_UNAVAILABLE_OR_CHANGED');
 const rows=(await tx.execute(sql`SELECT id,msg_id,sender_id,sender_name,content_type,text,sent_at,(media->>'localPath' IS NOT NULL) AS file_archived FROM inbox_messages WHERE channel_id=${sourceChannel} AND thread_id=${sourceThread} AND direction='in' AND id>${after} ORDER BY id LIMIT 101`)).rows;
 return {name:'Đặt Hoa DLOG - Orchids World',source_complete:false,items:rows.slice(0,100),next_after:rows.length>100?Number(rows[99]!.id):null};
});}
export async function dmSourceFile(db:Db,ctx:WorkspaceContext,id:number){return withWorkspace(db,ctx,async tx=>{
 await actor(tx,ctx);if(!await sourceReady(tx))throw new Error('DLOG_SOURCE_UNAVAILABLE_OR_CHANGED');
 return (await tx.execute(sql`SELECT content_type,media->>'localPath' AS path FROM inbox_messages WHERE id=${id} AND channel_id=${sourceChannel} AND thread_id=${sourceThread} AND direction='in' AND content_type IN ('photo','video')`)).rows[0];
});}
