import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { logger } from '@penai/shared';
import { owActor,owRequire,owMetadata,owSaveSettings,owSaveBranch,owSavePerson,owTemplates,owSaveTemplate,owTemplateActive,owVersions,
 owSaveException,owExceptions,owTasks,owTaskDetail,owDashboard,owAction,owAddEvidence,owEvidence,
 listWorkspaceUsers,createWorkspaceUser,findUserByEmail,listChannels,recordAudit,type Db } from '@penai/db';
import { owImportSeed,owCreateManual,owCancelException } from '@penai/db';
import seed from './orchids-work-seed.json' with {type:'json'};
import { TemplateData,Day,TaskQuery,PersonInput,ExceptionInput,workDay } from './orchids-work-schema.js';
import { startOwWorker } from './orchids-work-worker.js';
import { buildXlsx } from './xlsx.js';
import { orchidsWorkHtml } from './orchids-work-ui.js';

export function registerOrchidsWork(app:FastifyInstance,db:Db,dataDir:string,worker=true){
 const prefix='/v1/orchids-work';
 // Encapsulated errors never change legacy route handling.
 app.register(async mod=>{
  // Existing service API keys do not silently gain access to personnel or photos.
  // Humans use their own web sessions; external AI uses the dedicated OAuth MCP.
  mod.addHook('preHandler',async(req,reply)=>{
   if(req.authInfo?.kind!=='web')return reply.code(403).send({error:'WORK_WEB_SESSION_REQUIRED_USE_MCP_FOR_AI'});
  });
  mod.setErrorHandler((e,req,reply)=>{const err=e as Error&{cause?:{code?:string}};const message=err instanceof z.ZodError?err.issues.map(i=>i.path.join('.')+': '+i.message).join('; '):err.message;
   if(!message.startsWith('WORK_')&&!(err instanceof z.ZodError))logger.error(`orchids_work.api method=${req.method} route=${req.routeOptions.url} user=${req.authCtx?.userId} code=${err.cause?.code??'INTERNAL'}`);
   return reply.code(/ACCESS_DENIED|ACCOUNT_LOCKED/.test(message)?403:/NOT_FOUND/.test(message)?404:/CONFLICT/.test(message)?409:400).send({error:message.startsWith('WORK_')||err instanceof z.ZodError?message:'Không thể lưu dữ liệu. Kiểm tra các mã chi nhánh, nhân sự và lịch áp dụng.'});});
  const uuid=(p:unknown)=>z.object({id:z.string().uuid()}).parse(p).id;
  const owner=async(ctx:Parameters<typeof owActor>[1])=>owRequire(await owActor(db,ctx),['owner']);
  mod.get(prefix+'/meta',req=>owMetadata(db,req.authCtx));
  mod.get(prefix+'/seed',async req=>{await owner(req.authCtx);return seed;});
  mod.post(prefix+'/seed',async req=>{await owner(req.authCtx);return owImportSeed(db,req.authCtx,seed.branches,seed.templates.map(t=>TemplateData.parse(t)),workDay());});
  mod.post(prefix+'/tasks',async req=>{
   const b=z.object({template_id:z.string().uuid(),person_id:z.string().uuid(),branch_id:z.string().uuid(),reviewer_id:z.string().uuid().nullable(),reference:z.string().trim().min(1).max(120),starts_at:z.iso.datetime({offset:true}),due_at:z.iso.datetime({offset:true}),work_date:Day}).strict().refine(b=>Date.parse(b.due_at)>=Date.parse(b.starts_at)).parse(req.body);
   if(b.work_date<workDay())throw new Error('WORK_CANNOT_BACKDATE_TASK');return owCreateManual(db,req.authCtx,b);
  });
  mod.get(prefix+'/admin',async req=>{await owner(req.authCtx);return {users:(await listWorkspaceUsers(db,req.authCtx)).map(({id,name,email,isActive})=>({id,name,email,isActive})),channels:(await listChannels(db,req.authCtx)).filter(c=>c.kind==='zalo_personal').map(c=>({id:c.id,name:c.name})),mcp_endpoint:'/mcp/orchids-work'};});
  mod.put(prefix+'/settings',async req=>{await owSaveSettings(db,req.authCtx,z.object({enabled:z.boolean(),reminders_enabled:z.boolean(),channel_id:z.string().uuid().nullable()}).strict().parse(req.body));return {success:true};});
  mod.post(prefix+'/accounts',async req=>{
   await owner(req.authCtx);const b=z.object({email:z.email(),name:z.string().trim().min(1).max(200),password:z.string().min(12).max(200)}).strict().parse(req.body);
   // Never reset an existing PenAI account or alter its legacy permissions.
   if(await findUserByEmail(db,b.email))throw new Error('WORK_EMAIL_ALREADY_EXISTS_USE_EXISTING_USER');
   const u=await createWorkspaceUser(db,req.authCtx,{...b,role:'member',mustChangePassword:true});await recordAudit(db,req.authCtx,'orchids_work.account.create',{id:u.id,email:b.email});return u;
  });
  for(const method of ['POST','PUT'] as const){
   const suffix=method==='POST'?'':'/:id';
   mod.route({method,url:prefix+'/branches'+suffix,handler:async req=>{const b=z.object({name:z.string().trim().min(1).max(200),active:z.boolean().default(true)}).strict().parse(req.body);return owSaveBranch(db,req.authCtx,method==='POST'?null:uuid(req.params),b.name,b.active);}});
   mod.route({method,url:prefix+'/people'+suffix,handler:req=>owSavePerson(db,req.authCtx,method==='POST'?null:uuid(req.params),PersonInput.parse(req.body))});
   mod.route({method,url:prefix+'/templates'+suffix,handler:async req=>{const b=z.object({data:TemplateData,effective_from:Day}).strict().parse(req.body);if(b.effective_from<workDay())throw new Error('WORK_CANNOT_BACKDATE_TEMPLATE');return owSaveTemplate(db,req.authCtx,method==='POST'?null:uuid(req.params),b.data,b.effective_from);}});
  }
  const paging=z.object({after:z.string().uuid().optional(),limit:z.coerce.number().int().min(1).max(100).default(100)}).strict();
  mod.get(prefix+'/templates',req=>{const q=paging.parse(req.query);return owTemplates(db,req.authCtx,q.after,q.limit);});
  mod.get(prefix+'/templates/:id/versions',async req=>({items:await owVersions(db,req.authCtx,uuid(req.params))}));
  mod.put(prefix+'/templates/:id/active',async req=>{await owTemplateActive(db,req.authCtx,uuid(req.params),z.object({active:z.boolean()}).strict().parse(req.body).active);return {success:true};});
  mod.get(prefix+'/exceptions',req=>{const q=paging.parse(req.query);return owExceptions(db,req.authCtx,q.after,q.limit);});
  mod.post(prefix+'/exceptions/:id/cancel',req=>owCancelException(db,req.authCtx,uuid(req.params),z.object({reason:z.string().trim().min(1).max(2000)}).strict().parse(req.body).reason));
  mod.post(prefix+'/exceptions',async req=>{const b=ExceptionInput.parse(req.body);if(b.from_date<workDay())throw new Error('WORK_CANNOT_BACKDATE_EXCEPTION');return owSaveException(db,req.authCtx,b);});
  mod.get(prefix+'/tasks',req=>owTasks(db,req.authCtx,TaskQuery.parse(req.query)));
  mod.get(prefix+'/dashboard',req=>owDashboard(db,req.authCtx,TaskQuery.parse(req.query)));
  mod.get(prefix+'/tasks/:id',req=>owTaskDetail(db,req.authCtx,uuid(req.params)));
  mod.post(prefix+'/tasks/:id/actions',req=>owAction(db,req.authCtx,uuid(req.params),z.object({action:z.enum(['note','start','submit','approve','rework','exempt']),revision:z.number().int().min(0),note:z.string().max(6000).optional(),due_at:z.iso.datetime({offset:true}).optional()}).strict().parse(req.body)));
  mod.post(prefix+'/tasks/:id/evidence',{bodyLimit:8*1024*1024},async req=>{
   const b=z.object({kind:z.enum(['initial','inspection','correction']),round:z.number().int().min(0),data_url:z.string().max(7500000)}).strict().parse(req.body);
   const match=/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(b.data_url);if(!match)throw new Error('WORK_IMAGE_INVALID');
   const bytes=Buffer.from(match[2]!,'base64');if(!bytes.length||bytes.length>5*1024*1024)throw new Error('WORK_IMAGE_MAX_5MB');
   const mime=match[1]!;const valid=mime==='image/jpeg'?bytes[0]===255&&bytes[1]===216&&bytes[2]===255:mime==='image/png'?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP';
   if(!valid)throw new Error('WORK_IMAGE_INVALID');
   return owAddEvidence(db,req.authCtx,uuid(req.params),b.kind,b.round,mime,bytes,createHash('sha256').update(bytes).digest('hex'));
  });
  mod.get(prefix+'/evidence/:id',async(req,reply)=>{const e=await owEvidence(db,req.authCtx,uuid(req.params));return reply.headers({'cache-control':'private, no-store','x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; sandbox"}).type(e.mime).send(e.bytes);});
  mod.get(prefix+'/export.xlsx',async(req,reply)=>{
   const a=await owActor(db,req.authCtx);owRequire(a,['owner','supervisor','manager']);const q=TaskQuery.parse(req.query);
   const rows=[];let after:string|undefined;do{const p=await owTasks(db,req.authCtx,{...q,after,limit:100});rows.push(...p.items);after=p.next_after??undefined;if(rows.length>50000)throw new Error('WORK_EXPORT_TOO_LARGE_NARROW_DATE_FILTER');}while(after);
   const dashboard=await owDashboard(db,req.authCtx,q);
   return reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('content-disposition','attachment; filename="orchids-work.xlsx"').header('cache-control','no-store').send(buildXlsx([
    {name:'Cong viec',rows:[['Mã việc','Ngày','Nhân viên','Chi nhánh','Công việc','Trạng thái','Đã trễ','Hạn hiện tại','Báo cáo','Hoàn thành','Vòng sửa','Trọng số','Người kiểm tra','Hạn kiểm tra'],...rows.map(t=>[String(t.id),String(t.work_date),String(t.person_name),String(t.branch_name),String((t.snapshot as Record<string,unknown>).name),String(t.status),t.late?'Có':'Không',new Date(String(t.due_at)),t.submitted_at?new Date(String(t.submitted_at)):null,t.completed_at?new Date(String(t.completed_at)):null,Number(t.round),Number((t.snapshot as Record<string,unknown>).weight),String(t.reviewer_name??''),t.review_due_at?new Date(String(t.review_due_at)):null])]},
    {name:'KPI',rows:[['Nhân viên','Chi nhánh','Áp dụng','Hoàn thành','Đúng hạn','Quá hạn','Làm lại','Chờ duyệt','Số nhắc','Trọng số','Điểm đúng hạn'],...dashboard.groups.map(g=>[String(g.person_name),String(g.branch_name),Number(g.applicable),Number(g.completed),Number(g.on_time),Number(g.overdue),Number(g.rework),Number(g.unchecked),Number(g.reminders),Number(g.weight??0),Number(g.on_time_weight??0)])]},
    {name:'Dinh nghia',rows:[['Quy tắc'],[dashboard.definition],['Ảnh và lịch sử: mở chi tiết công việc trong PenAI theo mã. Không có đường dẫn ảnh công khai.']]},
   ]));
  });
 });
 app.get('/work',async(_req,reply)=>reply.type('text/html').header('cache-control','no-store').send(orchidsWorkHtml));
 if(worker){let stop:(()=>Promise<void>)|undefined;app.addHook('onReady',async()=>{stop=startOwWorker(db,dataDir);});app.addHook('onClose',async()=>{await stop?.();});}
}
