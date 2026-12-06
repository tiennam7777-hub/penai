import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '@penai/shared';
import {
  getKiotVietCredentials, getMcpOauthGrant, lookupMcpGrantPrincipal,
  kvReadPermission, kvReadCreateJob, kvReadGetJob, kvReadClaimJob, kvReadCommitPage, kvReadFailJob,
  kvReadRows, kvReadWorkspaceIds, kvReadCleanup, kvReadStartAudit, kvReadFinishAudit,
  type Db, type KvReadJob,
} from '@penai/db';
import {
  KvQuery, KvReadError, KV_RESOURCE, applyKvPolicy, kvHash, kvPolicyHash, kvConnectionHash,
  kvGet, kvPagePath, kvParsePage, kvNormalize, kvReadRecord, type KvPolicy,
} from './kiotviet-read.js';

export const kvErrorCode=(e:unknown)=>e instanceof KvReadError?e.code:e instanceof Error&&e.message==='TOO_MANY_QUERIES'?'TOO_MANY_QUERIES':'READ_OPERATION_FAILED';
export async function kvPolicy(db:Db,ctx:WorkspaceContext):Promise<KvPolicy> {
  const identity=await lookupMcpGrantPrincipal(db,ctx.userId,ctx.workspaceId);
  if(!identity?.isActive)throw new KvReadError('KIOTVIET_ACCESS_DENIED');
  if(ctx.role==='ws_admin'&&identity.role==='ws_admin')return {branches:null,financial:true};
  const p=await kvReadPermission(db,ctx);if(!p?.branches.length)throw new KvReadError('KIOTVIET_ACCESS_DENIED');return p;
}
export async function kvConnection(db:Db,ctx:WorkspaceContext) {
  const c=await getKiotVietCredentials(db,ctx);if(!c)throw new KvReadError('KIOTVIET_NOT_CONNECTED');return c;
}
/** Durable audit before reading any business data, including rejected requests. */
export async function kvAudited<T>(db:Db,ctx:WorkspaceContext,client:string,tool:string,filters:unknown,fn:()=>Promise<T>):Promise<T> {
  let id:string;
  try{id=await kvReadStartAudit(db,ctx,client,tool,filters);}catch{throw new KvReadError('AUDIT_UNAVAILABLE');}
  try {
    const result=await fn();const data=result as {rows?:unknown};const count=Array.isArray(result)?result.length:Array.isArray(data?.rows)?data.rows.length:typeof data?.rows==='number'?data.rows:0;
    try{await kvReadFinishAudit(db,ctx,id,'success',count);}catch{throw new KvReadError('AUDIT_UNAVAILABLE');}
    return result;
  }catch(e){try{await kvReadFinishAudit(db,ctx,id,'failed',0,kvErrorCode(e));}catch{/* Keep durable started record. Do not return data. */}throw e;}
}
export function kvJobSummary(j:KvReadJob) {
  return {job_id:j.id,status:j.status,complete:j.status==='complete',pass:j.pass,scanned_in_pass:j.offset_count,
    source_total:j.source_total,matched_records:j.matched_count,query:j.query,created_at:j.created_at,updated_at:j.updated_at,expires_at:j.expires_at,
    ...(j.error_code?{error_code:j.error_code}:{}),
    consistency:'Two matching full scans; not a transactional snapshot of KiotViet.',
    ...(j.status!=='complete'?{next_action:j.status==='failed'?'Correct error and start a new query.':'Poll kiotviet_query_status after 3–10 seconds. Do not total partial rows.'}:{})};
}
export async function kvStartQuery(db:Db,ctx:WorkspaceContext,client:string,input:unknown,grant?:string) {
  const parsed=KvQuery.safeParse(input);if(!parsed.success)throw new KvReadError('QUERY_INVALID');
  const p=await kvPolicy(db,ctx);const q=applyKvPolicy(parsed.data,p);const c=await kvConnection(db,ctx);
  const j=await kvReadCreateJob(db,ctx,{client,grant,query:q,policy:kvPolicyHash(p),connection:kvConnectionHash(c)});
  return kvJobSummary(j);
}
export async function kvAuthorizedJob(db:Db,ctx:WorkspaceContext,id:string):Promise<KvReadJob> {
  const p=await kvPolicy(db,ctx);const c=await kvConnection(db,ctx);const j=await kvReadGetJob(db,ctx,id);
  if(!j)throw new KvReadError('JOB_NOT_FOUND');
  if(j.policy_hash!==kvPolicyHash(p))throw new KvReadError('PERMISSION_CHANGED_REQUERY');
  if(j.connection_hash!==kvConnectionHash(c))throw new KvReadError('CONNECTION_CHANGED_REQUERY');
  return j;
}
export async function kvQueryRows(db:Db,ctx:WorkspaceContext,id:string,after=0,limit=100) {
  const j=await kvAuthorizedJob(db,ctx,id);if(j.status!=='complete')throw new KvReadError('QUERY_NOT_COMPLETE');
  const rows=await kvReadRows(db,ctx,id,after,limit+1);const hasMore=rows.length>limit;const page=rows.slice(0,limit);
  return {job_id:id,rows:page.map(r=>r.data),total:j.matched_count,has_more:hasMore,next_after_id:hasMore?Number(page.at(-1)!.source_id):null,complete:true};
}
export async function kvGetRecord(db:Db,ctx:WorkspaceContext,input:{kind:KvQuery['kind'];id:number;branch_ids?:number[]}) {
  const p=await kvPolicy(db,ctx);const q=applyKvPolicy(KvQuery.parse({kind:input.kind,branch_ids:input.branch_ids}),p);
  if(q.kind==='branches')throw new KvReadError('USE_BRANCHES_QUERY');
  return kvReadRecord(await kvConnection(db,ctx),q,p,input.id);
}
/** Process one checkpoint per tick. A lease permits recovery after service restart. */
export async function kvWorkerPage(db:Db,job:KvReadJob):Promise<void> {
  const identity=await lookupMcpGrantPrincipal(db,job.user_id,job.workspace_id);
  const ctx:WorkspaceContext={workspaceId:job.workspace_id,userId:job.user_id,role:identity?.role??'member'};
  try {
    if(!identity?.isActive)throw new KvReadError('USER_REVOKED');
    if(job.grant_id){const g=await getMcpOauthGrant(db,job.grant_id);if(!g||g.revokedAt||g.resourcePath!==KV_RESOURCE||g.passwordVersion!==identity.passwordVersion)throw new KvReadError('GRANT_REVOKED');}
    await kvAudited(db,ctx,job.client_id,'query.page',{job_id:job.id,pass:job.pass,offset:job.offset_count},async()=>{
      const policy=await kvPolicy(db,ctx);if(kvPolicyHash(policy)!==job.policy_hash)throw new KvReadError('PERMISSION_CHANGED_REQUERY');
      const c=await kvConnection(db,ctx);if(kvConnectionHash(c)!==job.connection_hash)throw new KvReadError('CONNECTION_CHANGED_REQUERY');
      const q=applyKvPolicy(KvQuery.parse(job.query),policy);
      const page=kvParsePage(await kvGet(c,kvPagePath(q,job.offset_count)));
      const rows=page.rows.flatMap(raw=>{const data=kvNormalize(raw,q,policy);return data?[{id:Number(raw.id),data,hash:kvHash(data)}]:[];});
      await kvReadCommitPage(db,ctx,job,{total:page.total,sourceIds:page.rows.map(r=>Number(r.id)),rows});
      return {rows};
    });
  }catch(e){
    const safeCodes=new Set(['SOURCE_CHANGED','PAGINATION_DUPLICATE','PAGINATION_INCOMPLETE','LEASE_LOST']);
    await kvReadFailJob(db,ctx,job,e instanceof Error&&safeCodes.has(e.message)?e.message:kvErrorCode(e));
  }
}
export function startKvWorker(db:Db) {
  let busy=false,stopped=false,lastCleanup=0;
  const tick=async()=>{
    if(busy||stopped)return;busy=true;
    try {
      const ids=await kvReadWorkspaceIds(db);
      for(const workspaceId of ids){
        if(stopped)break;
        const ctx:WorkspaceContext={workspaceId,userId:'00000000-0000-0000-0000-000000000000',role:'ws_admin'};
        if(Date.now()-lastCleanup>3600_000)await kvReadCleanup(db,ctx);
        const job=await kvReadClaimJob(db,ctx,randomUUID());if(job){await kvWorkerPage(db,job);break;}
      }
      if(Date.now()-lastCleanup>3600_000)lastCleanup=Date.now();
    }catch{/* Do not log raw DB/API errors. Leased work becomes eligible again. */}
    finally{busy=false;}
  };
  const timer=setInterval(()=>void tick(),1000);timer.unref();
  return ()=>{stopped=true;clearInterval(timer);};
}
