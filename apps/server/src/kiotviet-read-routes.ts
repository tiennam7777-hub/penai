import { Readable } from 'node:stream';
import { z } from 'zod';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { encryptSecret } from '@penai/shared';
import {
  kvReadAudit, kvReadPermissions, kvReadSavePermission, kvReadRecentJobs, kvReadSheets, kvReadSaveSheets,
  lookupMcpGrantPrincipal, type Db,
} from '@penai/db';
import { KV_RESOURCE, KvQuery, KvReadError, kvExportColumns, kvFlatten, kvCsvCell, type KvKind } from './kiotviet-read.js';
import { kvAudited, kvErrorCode, kvPolicy, kvStartQuery, kvAuthorizedJob, kvJobSummary, kvQueryRows, startKvWorker } from './kiotviet-read-service.js';
import { KvGoogleCredential, kvPublishSheets } from './kiotviet-read-sheets.js';

export function registerKiotvietReadRoutes(app:FastifyInstance,db:Db) {
  app.addHook('preHandler',async(req,reply)=>{
    if(!req.routeOptions.url?.startsWith('/v1/kiotviet/read/'))return;
    const identity=await lookupMcpGrantPrincipal(db,req.authCtx.userId,req.authCtx.workspaceId);
    if(!identity?.isActive)return reply.code(403).send({error:'KIOTVIET_ACCESS_DENIED'});
    // A previously issued admin API key cannot outlive its user's current admin role.
    if(req.authCtx.role==='ws_admin'&&identity.role!=='ws_admin')req.authCtx={...req.authCtx,role:identity.role};
  });
  let stop:(()=>void)|undefined;
  app.addHook('onReady',async()=>{stop=startKvWorker(db);});
  app.addHook('onClose',async()=>{stop?.();});
  const guard=(req:FastifyRequest,reply:FastifyReply)=>{
    if(req.authCtx.role!=='ws_admin'){void reply.code(403).send({error:'ADMIN_REQUIRED'});return false;}return true;
  };
  const safe=async(req:FastifyRequest,reply:FastifyReply,name:string,filters:unknown,fn:()=>Promise<unknown>)=>{
    try{return await kvAudited(db,req.authCtx,'dashboard',name,filters,fn);}
    catch(e){return reply.code(e instanceof KvReadError&&/DENIED|NOT_ALLOWED|ADMIN/.test(e.code)?403:400).send({error:kvErrorCode(e)});}
  };
  app.get('/v1/kiotviet/read/config',async(req,reply)=>{
    if(!guard(req,reply))return;
    return safe(req,reply,'admin.config',{},async()=>({
      endpoint:new URL(KV_RESOURCE,process.env.PENAI_PUBLIC_URL).href,
      permissions:await kvReadPermissions(db,req.authCtx),
      sheets_configured:!!await kvReadSheets(db,req.authCtx),
      jobs:await kvReadRecentJobs(db,req.authCtx),
      audit:await kvReadAudit(db,req.authCtx),
      unsupported:['supplier_returns','historical_stock'],
    }));
  });
  app.put('/v1/kiotviet/read/permissions/:userId',async(req,reply)=>{
    if(!guard(req,reply))return;
    const id=z.string().uuid().safeParse((req.params as {userId:string}).userId);
    const body=z.object({branch_ids:z.array(z.number().int().positive().max(Number.MAX_SAFE_INTEGER)).max(100),financial:z.boolean()}).strict().safeParse(req.body);
    if(!id.success||!body.success)return reply.code(400).send({error:'INVALID_PERMISSION'});
    return safe(req,reply,'admin.permission',{user_id:id.data,...body.data},async()=>{
      await kvReadSavePermission(db,req.authCtx,id.data,[...new Set(body.data.branch_ids)],body.data.financial);return {success:true};
    });
  });
  app.post('/v1/kiotviet/read/jobs',async(req,reply)=>{
    const q=KvQuery.safeParse(req.body);if(!q.success)return reply.code(400).send({error:'QUERY_INVALID',message:q.error.issues.map(i=>i.message).join('; ')});
    return safe(req,reply,'query.start',q.data,()=>kvStartQuery(db,req.authCtx,'dashboard',q.data));
  });
  app.get('/v1/kiotviet/read/jobs',async(req,reply)=>safe(req,reply,'query.list',{},async()=>{await kvPolicy(db,req.authCtx);return {jobs:await kvReadRecentJobs(db,req.authCtx)};}));
  app.get('/v1/kiotviet/read/jobs/:id',async(req,reply)=>{
    const id=z.string().uuid().safeParse((req.params as {id:string}).id);if(!id.success)return reply.code(400).send({error:'INVALID_JOB_ID'});
    return safe(req,reply,'query.status',{job_id:id.data},async()=>kvJobSummary(await kvAuthorizedJob(db,req.authCtx,id.data)));
  });
  app.get('/v1/kiotviet/read/jobs/:id/rows',async(req,reply)=>{
    const id=z.string().uuid().safeParse((req.params as {id:string}).id);
    const q=z.object({after_id:z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),limit:z.coerce.number().int().min(1).max(100).default(100)}).strict().safeParse(req.query);
    if(!id.success||!q.success)return reply.code(400).send({error:'INVALID_PAGE'});
    return safe(req,reply,'query.rows',{job_id:id.data,...q.data},()=>kvQueryRows(db,req.authCtx,id.data,q.data.after_id,q.data.limit));
  });
  app.get('/v1/kiotviet/read/jobs/:id/csv',async(req,reply)=>{
    const parsed=z.string().uuid().safeParse((req.params as {id:string}).id);if(!parsed.success)return reply.code(400).send({error:'INVALID_JOB_ID'});
    const id=parsed.data;
    // Fetch all source rows under audit before streaming, retaining only 100 records in memory.
    const result=await safe(req,reply,'query.csv',{job_id:id},async()=>{
      const job=await kvAuthorizedJob(db,req.authCtx,id);if(job.status!=='complete')throw new KvReadError('QUERY_NOT_COMPLETE');
      return {columns:kvExportColumns(job.query.kind as KvKind,(await kvPolicy(db,req.authCtx)).financial)};
    });
    if(reply.sent)return;const columns=(result as {columns:string[]}).columns;
    async function* generate(){
      yield '\uFEFF'+columns.map(kvCsvCell).join(',')+'\r\n';let after=0;
      while(true){
        const page=await kvAudited(db,req.authCtx,'dashboard','query.csv_page',{job_id:id,after_id:after},()=>kvQueryRows(db,req.authCtx,id,after,100));
        for(const row of page.rows.flatMap(kvFlatten))yield columns.map(c=>kvCsvCell(row[c])).join(',')+'\r\n';
        if(!page.has_more)break;after=page.next_after_id!;
      }
    }
    return reply.header('cache-control','no-store').header('content-disposition','attachment; filename="kiotviet-'+id+'.csv"').type('text/csv; charset=utf-8').send(Readable.from(generate()));
  });
  app.put('/v1/kiotviet/read/sheets',async(req,reply)=>{
    if(!guard(req,reply))return;
    const body=z.object({spreadsheet_id:z.string().regex(/^[A-Za-z0-9_-]{20,150}$/),service_account:KvGoogleCredential}).strict().safeParse(req.body);
    if(!body.success)return reply.code(400).send({error:'INVALID_SHEETS_CONFIGURATION'});
    return safe(req,reply,'admin.sheets.save',{spreadsheet_id:body.data.spreadsheet_id},async()=>{
      await kvReadSaveSheets(db,req.authCtx,body.data.spreadsheet_id,encryptSecret(JSON.stringify(body.data.service_account)));return {success:true};
    });
  });
  app.post('/v1/kiotviet/read/jobs/:id/sheets',async(req,reply)=>{
    if(!guard(req,reply))return;
    const id=z.string().uuid().safeParse((req.params as {id:string}).id);if(!id.success)return reply.code(400).send({error:'INVALID_JOB_ID'});
    return safe(req,reply,'query.sheets.publish',{job_id:id.data},()=>kvPublishSheets(db,req.authCtx,id.data));
  });
}
