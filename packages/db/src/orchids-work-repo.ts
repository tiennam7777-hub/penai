import { sql, type SQL } from 'drizzle-orm';
import type { WorkspaceContext } from '@penai/shared';
import type { Db } from './client.js';
import { withWorkspace } from './context.js';

export type OwPerson={id:string;user_id:string;name:string;level:'owner'|'supervisor'|'manager'|'employee';manager_id:string|null;zalo_uid:string;active:boolean;mcp_read:boolean};
export type OwTask={id:string;template_id:string;version_id:string;person_id:string;branch_id:string;reviewer_id:string|null;work_date:string;snapshot:Record<string,any>;starts_at:Date;due_at:Date;review_due_at:Date|null;status:string;round:number;revision:number;submitted_at:Date|null;completed_at:Date|null;ever_late:boolean};
export type OwQuery={from?:string;to?:string;person_id?:string;branch_id?:string;title?:string;status?:string;late?:string;after?:string;limit:number};
export type OwActor={person:OwPerson|null;level:OwPerson['level'];mcp_read:boolean};
const fail=(message:string):never=>{throw new Error(message);};
// Drizzle's raw execute deliberately returns PostgreSQL timestamps as strings.
function taskRow(row:Record<string,unknown>):OwTask{
 const result={...row};for(const k of ['starts_at','due_at','review_due_at','submitted_at','completed_at'])if(result[k])result[k]=new Date(String(result[k]));return result as OwTask;
}
export async function owActor(db:Db,ctx:WorkspaceContext,mcp=false):Promise<OwActor>{
 return withWorkspace(db,ctx,async tx=>{
  const identity=(await tx.execute(sql`SELECT u.is_active,m.role FROM users u JOIN workspace_members m ON m.user_id=u.id WHERE u.id=${ctx.userId}`)).rows[0];
  if(!identity?.is_active)throw new Error('WORK_ACCESS_DENIED');
  const p=(await tx.execute(sql`SELECT * FROM ow_people WHERE user_id=${ctx.userId}`)).rows[0] as OwPerson|undefined;
  if(p&&!p.active)fail('WORK_ACCOUNT_LOCKED');
  // Current membership, never a stale API-key role. Existing admins can bootstrap.
  const level=p?.level??(identity.role==='ws_admin'&&ctx.role==='ws_admin'?'owner':null);
  if(!level||mcp&&!p?.mcp_read)throw new Error('WORK_ACCESS_DENIED');
  return {person:p??null,level,mcp_read:!!p?.mcp_read};
 });
}
export function owRequire(actor:OwActor,levels:OwPerson['level'][]){if(!levels.includes(actor.level))fail('WORK_ACCESS_DENIED');}
function scope(a:OwActor,alias='t'):SQL{
 const t=sql.raw(alias);
 if(a.level==='owner'||a.level==='supervisor')return sql`true`;
 if(!a.person)return sql`false`;
 if(a.level==='employee')return sql`${t}.person_id=${a.person.id}`;
 return sql`(${t}.person_id=${a.person.id} OR ${t}.reviewer_id=${a.person.id} OR EXISTS(SELECT 1 FROM ow_people p WHERE p.id=${t}.person_id AND p.manager_id=${a.person.id}) OR EXISTS(SELECT 1 FROM ow_assignments a WHERE a.person_id=${a.person.id} AND a.branch_id=${t}.branch_id))`;
}
async function event(tx:Db,ctx:WorkspaceContext,kind:string,data:unknown,task:string|null=null){
 await tx.execute(sql`INSERT INTO ow_events(workspace_id,task_id,actor_id,kind,data) VALUES(${ctx.workspaceId},${task},${ctx.userId},${kind},${JSON.stringify(data)}::jsonb)`);
}
export async function owMetadata(db:Db,ctx:WorkspaceContext){
 const actor=await owActor(db,ctx);
 return withWorkspace(db,ctx,async tx=>({actor,settings:(await tx.execute(sql`SELECT enabled,reminders_enabled,channel_id,generated_through FROM ow_settings`)).rows[0]??{enabled:false,reminders_enabled:false},
  branches:(await tx.execute(sql`SELECT * FROM ow_branches ORDER BY name`)).rows,
  people:(await tx.execute(actor.level==='employee'?sql`SELECT id,name,level,manager_id FROM ow_people WHERE id=${actor.person!.id} OR id=${actor.person!.manager_id}`:actor.level==='manager'?sql`SELECT id,name,level,manager_id FROM ow_people WHERE id=${actor.person!.id} OR manager_id=${actor.person!.id} OR id IN(SELECT a.person_id FROM ow_assignments a JOIN ow_assignments b ON a.branch_id=b.branch_id WHERE b.person_id=${actor.person!.id})`:sql`SELECT * FROM ow_people ORDER BY name`)).rows,
  assignments:(await tx.execute(actor.level==='employee'?sql`SELECT * FROM ow_assignments WHERE person_id=${actor.person!.id}`:actor.level==='manager'?sql`SELECT * FROM ow_assignments WHERE branch_id IN(SELECT branch_id FROM ow_assignments WHERE person_id=${actor.person!.id}) OR person_id IN(SELECT id FROM ow_people WHERE manager_id=${actor.person!.id})`:sql`SELECT * FROM ow_assignments`)).rows,
 }));
}
export async function owSaveSettings(db:Db,ctx:WorkspaceContext,input:{enabled:boolean;reminders_enabled:boolean;channel_id:string|null}){
 owRequire(await owActor(db,ctx),['owner']);
 await withWorkspace(db,ctx,async tx=>{
  if(input.channel_id&&!(await tx.execute(sql`SELECT id FROM channels WHERE id=${input.channel_id} AND kind='zalo_personal'`)).rows.length)fail('WORK_INVALID_CHANNEL');
  if(input.reminders_enabled&&!input.channel_id)fail('WORK_CHANNEL_REQUIRED');
  await tx.execute(sql`INSERT INTO ow_settings(workspace_id,enabled,reminders_enabled,channel_id) VALUES(${ctx.workspaceId},${input.enabled},${input.reminders_enabled},${input.channel_id}) ON CONFLICT(workspace_id) DO UPDATE SET enabled=excluded.enabled,reminders_enabled=excluded.reminders_enabled,channel_id=excluded.channel_id,updated_at=now()`);
  await event(tx,ctx,'settings.update',input);
 });
}
export async function owSaveBranch(db:Db,ctx:WorkspaceContext,id:string|null,name:string,active:boolean){
 owRequire(await owActor(db,ctx),['owner']);
 return withWorkspace(db,ctx,async tx=>{
  const r=id?await tx.execute(sql`UPDATE ow_branches SET name=${name},active=${active} WHERE id=${id} RETURNING id`):await tx.execute(sql`INSERT INTO ow_branches(workspace_id,name,active) VALUES(${ctx.workspaceId},${name},${active}) RETURNING id`);
  if(!r.rows[0])fail('WORK_NOT_FOUND'); await event(tx,ctx,'branch.save',{id:r.rows[0]!.id,name,active});return r.rows[0];
 });
}
export async function owSavePerson(db:Db,ctx:WorkspaceContext,id:string|null,p:Omit<OwPerson,'id'>&{assignments:{branch_id:string;title:string}[]}){
 owRequire(await owActor(db,ctx),['owner']);
 return withWorkspace(db,ctx,async tx=>{
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${ctx.workspaceId+':ow-admin'}))`);
  if(!(await tx.execute(sql`SELECT user_id FROM workspace_members WHERE user_id=${p.user_id}`)).rows.length)fail('WORK_USER_NOT_MEMBER');
  if(id){const old=(await tx.execute(sql`SELECT * FROM ow_people WHERE id=${id} FOR UPDATE`)).rows[0];if(!old)fail('WORK_NOT_FOUND');if(old!.user_id!==p.user_id)fail('WORK_USER_IMMUTABLE');}
  if(id&&p.manager_id===id)fail('WORK_INVALID_MANAGER');
  if(p.manager_id){const manager=(await tx.execute(sql`SELECT level,active FROM ow_people WHERE id=${p.manager_id}`)).rows[0];if(!manager?.active||manager.level==='employee')fail('WORK_INVALID_MANAGER');
   if(id&&(await tx.execute(sql`WITH RECURSIVE chain AS(SELECT id,manager_id FROM ow_people WHERE id=${p.manager_id} UNION SELECT p.id,p.manager_id FROM ow_people p JOIN chain c ON p.id=c.manager_id) SELECT id FROM chain WHERE id=${id}`)).rows.length)fail('WORK_MANAGER_CYCLE');}
  if(id&&p.user_id===ctx.userId&&(!p.active||p.level!=='owner'))fail('WORK_CANNOT_LOCK_SELF');
  const r=id?await tx.execute(sql`UPDATE ow_people SET name=${p.name},level=${p.level},manager_id=${p.manager_id},zalo_uid=${p.zalo_uid},active=${p.active},mcp_read=${p.mcp_read} WHERE id=${id} RETURNING id`):await tx.execute(sql`INSERT INTO ow_people(workspace_id,user_id,name,level,manager_id,zalo_uid,active,mcp_read) VALUES(${ctx.workspaceId},${p.user_id},${p.name},${p.level},${p.manager_id},${p.zalo_uid},${p.active},${p.mcp_read}) RETURNING id`);
  const person=String(r.rows[0]!.id);
  // Assignments are current routing, historic tasks retain person/branch/snapshot.
  // No DELETE permission needed on evidence, templates or reports.
  await tx.execute(sql`DELETE FROM ow_assignments WHERE person_id=${person}`);
  for(const a of p.assignments)await tx.execute(sql`INSERT INTO ow_assignments(workspace_id,person_id,branch_id,title) VALUES(${ctx.workspaceId},${person},${a.branch_id},${a.title}) ON CONFLICT DO NOTHING`);
  await event(tx,ctx,'person.save',{id:person,...p});return {id:person};
 });
}
export async function owTemplates(db:Db,ctx:WorkspaceContext,after?:string,limit=100){
 owRequire(await owActor(db,ctx),['owner','supervisor','manager']);
 return withWorkspace(db,ctx,async tx=>{
  const r=await tx.execute(sql`SELECT t.*,v.id AS version_id,v.version,v.effective_from,v.data FROM ow_templates t JOIN LATERAL(SELECT * FROM ow_versions WHERE template_id=t.id ORDER BY effective_from DESC LIMIT 1)v ON true WHERE (${after??null}::uuid IS NULL OR t.id>${after??null}::uuid) ORDER BY t.id LIMIT ${limit+1}`);
  return page(r.rows,limit);
 });
}
function jsonRow(row:Record<string,unknown>){const r={...row};for(const [k,v] of Object.entries(r))if(k.endsWith('_at')&&v){const d=new Date(String(v));if(!Number.isNaN(d.getTime()))r[k]=d.toISOString();}return r;}
function page(rows:Record<string,unknown>[],limit:number){const more=rows.length>limit;const items=rows.slice(0,limit).map(jsonRow);return {items,has_more:more,next_after:more?String(items.at(-1)!.id):null};}
export async function owSaveTemplate(db:Db,ctx:WorkspaceContext,id:string|null,data:unknown,effective:string){
 owRequire(await owActor(db,ctx),['owner']);
 return withWorkspace(db,ctx,async tx=>{
  const d=data as Record<string,any>;
  if(d.reviewer_id&&!(await tx.execute(sql`SELECT id FROM ow_people WHERE id=${d.reviewer_id} AND active AND level<>'employee'`)).rows.length)fail('WORK_INVALID_REVIEWER');
  for(const [key,table] of [['person_ids','ow_people'],['branch_ids','ow_branches']] as const){const ids=d[key] as string[];if(ids?.length){const found=await tx.execute(sql`SELECT id FROM ${sql.raw(table)} WHERE id IN(SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)::uuid)`);if(found.rows.length!==new Set(ids).size)fail('WORK_INVALID_ASSIGNMENT');}}
  let template=id;
  if(id){if(!(await tx.execute(sql`SELECT id FROM ow_templates WHERE id=${id} FOR UPDATE`)).rows.length)fail('WORK_NOT_FOUND');}
  else template=String((await tx.execute(sql`INSERT INTO ow_templates(workspace_id) VALUES(${ctx.workspaceId}) RETURNING id`)).rows[0]!.id);
  const existing=(await tx.execute(sql`SELECT max(version)::int AS v,max(effective_from)::text AS d FROM ow_versions WHERE template_id=${template}`)).rows[0]!;
  if(existing.d&&effective<=String(existing.d))fail('WORK_VERSION_DATE_MUST_INCREASE');
  const r=await tx.execute(sql`INSERT INTO ow_versions(workspace_id,template_id,version,effective_from,data,created_by) VALUES(${ctx.workspaceId},${template},${Number(existing.v??0)+1},${effective},${JSON.stringify(data)}::jsonb,${ctx.userId}) RETURNING *`);
  await event(tx,ctx,'template.version',{template_id:template,version_id:r.rows[0]!.id,effective_from:effective});return r.rows[0];
 });
}
export async function owTemplateActive(db:Db,ctx:WorkspaceContext,id:string,active:boolean){
 owRequire(await owActor(db,ctx),['owner']);await withWorkspace(db,ctx,async tx=>{const r=await tx.execute(sql`UPDATE ow_templates SET active=${active} WHERE id=${id} RETURNING id`);if(!r.rows.length)fail('WORK_NOT_FOUND');await event(tx,ctx,'template.active',{id,active});});
}
export async function owVersions(db:Db,ctx:WorkspaceContext,id:string){owRequire(await owActor(db,ctx),['owner','supervisor','manager']);return withWorkspace(db,ctx,async tx=>(await tx.execute(sql`SELECT * FROM ow_versions WHERE template_id=${id} ORDER BY version`)).rows);}
export async function owSaveException(db:Db,ctx:WorkspaceContext,data:Record<string,any>){
 owRequire(await owActor(db,ctx),['owner']);
 return withWorkspace(db,ctx,async tx=>{
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${ctx.workspaceId+':ow-exception:'+data.person_id}))`);
  if((await tx.execute(sql`SELECT x.id FROM ow_exceptions x WHERE person_id=${data.person_id} AND (branch_id IS NULL OR ${data.branch_id}::uuid IS NULL OR branch_id=${data.branch_id}) AND from_date<=${data.to_date}::date AND to_date>=${data.from_date}::date AND NOT EXISTS(SELECT 1 FROM ow_events e WHERE e.kind='exception.cancel' AND e.data->>'id'=x.id::text)`)).rows.length)fail('WORK_OVERLAPPING_EXCEPTION');
  const r=await tx.execute(sql`INSERT INTO ow_exceptions(workspace_id,person_id,branch_id,from_date,to_date,kind,substitute_id,start_time,due_time,reason,created_by) VALUES(${ctx.workspaceId},${data.person_id},${data.branch_id},${data.from_date},${data.to_date},${data.kind},${data.substitute_id},${data.start_time},${data.due_time},${data.reason},${ctx.userId}) RETURNING id`);
  // Same-day changes affect only still-open reports. Submitted and completed
  // reports remain intact. A substitute gets a new task, never somebody's photo.
  const current=(await tx.execute(sql`SELECT * FROM ow_tasks WHERE person_id=${data.person_id} AND (${data.branch_id}::uuid IS NULL OR branch_id=${data.branch_id}) AND work_date=(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AND work_date>=${data.from_date}::date AND work_date<=${data.to_date}::date AND status IN('pending','in_progress','rework') FOR UPDATE`)).rows;
  for(const row of current){
   const task=taskRow(row);
   if(data.kind==='shift'){
    const day=String(task.work_date).slice(0,10),start=new Date(day+'T'+data.start_time+':00+07:00'),due=new Date(day+'T'+data.due_time+':00+07:00');
    await tx.execute(sql`UPDATE ow_tasks SET starts_at=${start},due_at=${due},ever_late=ever_late OR due_at<now(),revision=revision+1 WHERE id=${task.id}`);
    await event(tx,ctx,'schedule.shift',{reason:data.reason,exception_id:r.rows[0]!.id,previous_start:task.starts_at,previous_due:task.due_at,start,due},task.id);
   }else{
    if(data.kind==='substitute'){
     const p=(await tx.execute(sql`SELECT p.* FROM ow_people p JOIN users u ON u.id=p.user_id WHERE p.id=${data.substitute_id} AND p.active AND u.is_active`)).rows[0];if(!p||p.id===task.person_id)fail('WORK_INVALID_SUBSTITUTE');
     const snapshot={...task.snapshot,original_person_id:task.person_id,exception:data};
     await tx.execute(sql`INSERT INTO ow_tasks(workspace_id,template_id,version_id,person_id,branch_id,reviewer_id,work_date,snapshot,starts_at,due_at,occurrence_key) VALUES(${ctx.workspaceId},${task.template_id},${task.version_id},${p!.id},${task.branch_id},${p!.manager_id},${task.work_date},${JSON.stringify(snapshot)}::jsonb,${task.starts_at},${task.due_at},${String(row.occurrence_key)}) ON CONFLICT DO NOTHING`);
    }
    await tx.execute(sql`UPDATE ow_tasks SET status='exempt',ever_late=ever_late OR due_at<now(),revision=revision+1 WHERE id=${task.id}`);
    await event(tx,ctx,'exempt',{note:data.reason,exception_id:r.rows[0]!.id,substitute_id:data.substitute_id,previous_status:task.status},task.id);
   }
  }
  await event(tx,ctx,'exception.create',data);return r.rows[0];
 });
}
export async function owExceptions(db:Db,ctx:WorkspaceContext,after?:string,limit=100){const a=await owActor(db,ctx);owRequire(a,['owner','supervisor','manager']);return withWorkspace(db,ctx,async tx=>page((await tx.execute(sql`SELECT e.*,EXISTS(SELECT 1 FROM ow_events c WHERE c.kind='exception.cancel' AND c.data->>'id'=e.id::text) AS cancelled FROM ow_exceptions e WHERE (${after??null}::uuid IS NULL OR e.id>${after??null}::uuid) AND (${a.level!=='manager'} OR e.person_id IN(SELECT id FROM ow_people WHERE manager_id=${a.person?.id??null}) OR e.person_id=${a.person?.id??null}) ORDER BY e.id LIMIT ${limit+1}`)).rows,limit));}
export async function owCancelException(db:Db,ctx:WorkspaceContext,id:string,reason:string){
 owRequire(await owActor(db,ctx),['owner']);
 await withWorkspace(db,ctx,async tx=>{
  const row=(await tx.execute(sql`SELECT id,person_id FROM ow_exceptions WHERE id=${id}`)).rows[0];if(!row)fail('WORK_NOT_FOUND');
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${ctx.workspaceId+':ow-exception:'+row!.person_id}))`);
  if(!(await tx.execute(sql`SELECT id FROM ow_events WHERE kind='exception.cancel' AND data->>'id'=${id}`)).rows.length)await event(tx,ctx,'exception.cancel',{id,reason});
 });return {success:true,existing_tasks_unchanged:true};
}
function filters(a:OwActor,q:OwQuery):SQL{return sql`${scope(a)} AND (${q.from??null}::date IS NULL OR t.work_date>=${q.from??null}::date) AND (${q.to??null}::date IS NULL OR t.work_date<=${q.to??null}::date)
 AND (${q.person_id??null}::uuid IS NULL OR t.person_id=${q.person_id??null}::uuid) AND (${q.branch_id??null}::uuid IS NULL OR t.branch_id=${q.branch_id??null}::uuid)
 AND (${q.title??null}::text IS NULL OR t.snapshot->'assigned_titles' ? ${q.title??null})
 AND (${q.status??null}::text IS NULL OR (${q.status==='overdue'} AND t.status IN('pending','in_progress','rework') AND t.due_at<now()) OR t.status=${q.status??null})
 AND (${q.late??null}::text IS NULL OR (t.ever_late OR t.status IN('pending','in_progress','rework') AND t.due_at<now())=${q.late==='true'})`;}
export async function owTasks(db:Db,ctx:WorkspaceContext,q:OwQuery,mcp=false){
 const a=await owActor(db,ctx,mcp);return withWorkspace(db,ctx,async tx=>page((await tx.execute(sql`SELECT t.*,p.name AS person_name,b.name AS branch_name,rp.name AS reviewer_name, (t.ever_late OR t.status IN('pending','in_progress','rework') AND t.due_at<now()) AS late FROM ow_tasks t JOIN ow_people p ON p.id=t.person_id JOIN ow_branches b ON b.id=t.branch_id LEFT JOIN ow_people rp ON rp.id=t.reviewer_id WHERE ${filters(a,q)} AND (${q.after??null}::uuid IS NULL OR t.id>${q.after??null}::uuid) ORDER BY t.id LIMIT ${q.limit+1}`)).rows,q.limit));
}
export async function owTaskDetail(db:Db,ctx:WorkspaceContext,id:string,mcp=false){
 const a=await owActor(db,ctx,mcp);return withWorkspace(db,ctx,async tx=>{
  const task=(await tx.execute(sql`SELECT t.* FROM ow_tasks t WHERE t.id=${id} AND ${scope(a)}`)).rows[0];if(!task)fail('WORK_NOT_FOUND');
  return {task:taskRow(task!),events:(await tx.execute(sql`SELECT id,actor_id,kind,data,created_at FROM ow_events WHERE task_id=${id} ORDER BY created_at,id`)).rows.map(jsonRow),
   evidence:(await tx.execute(sql`SELECT id,round,kind,actor_id,mime,sha256,created_at FROM ow_evidence WHERE task_id=${id} ORDER BY created_at,id`)).rows.map(jsonRow),
   reminders:(await tx.execute(sql`SELECT * FROM ow_reminders WHERE task_id=${id} ORDER BY created_at,id`)).rows.map(jsonRow)};
 });
}
export async function owDashboard(db:Db,ctx:WorkspaceContext,q:OwQuery,mcp=false){
 const a=await owActor(db,ctx,mcp);return withWorkspace(db,ctx,async tx=>{
  const rows=(await tx.execute(sql`SELECT t.person_id,t.branch_id,p.name AS person_name,b.name AS branch_name,count(*)::int AS total,
   count(*) FILTER(WHERE t.status<>'exempt')::int AS applicable,
   count(*) FILTER(WHERE t.status='complete')::int AS completed,
   count(*) FILTER(WHERE t.status='complete' AND NOT t.ever_late)::int AS on_time,
   count(*) FILTER(WHERE t.status IN('pending','in_progress','rework') AND t.due_at<now())::int AS overdue,
   count(*) FILTER(WHERE t.status NOT IN('complete','exempt'))::int AS unfinished,
   count(*) FILTER(WHERE t.status='rework')::int AS rework,
   count(*) FILTER(WHERE t.status='submitted')::int AS unchecked,
   sum((SELECT count(*) FROM ow_events e WHERE e.task_id=t.id AND e.kind='rework'))::int AS rework_rounds,
   sum((SELECT count(*) FROM ow_reminders r WHERE r.task_id=t.id AND r.status='sent'))::int AS reminders,
   sum((t.snapshot->>'weight')::numeric) FILTER(WHERE t.status<>'exempt') AS weight,
   sum((t.snapshot->>'weight')::numeric) FILTER(WHERE t.status='complete' AND NOT t.ever_late) AS on_time_weight
   FROM ow_tasks t JOIN ow_people p ON p.id=t.person_id JOIN ow_branches b ON b.id=t.branch_id WHERE ${filters(a,q)} GROUP BY t.person_id,t.branch_id,p.name,b.name ORDER BY b.name,p.name`)).rows;
  const sums:Record<string,number>={};for(const r of rows)for(const k of ['total','applicable','completed','on_time','overdue','unfinished','rework','unchecked','rework_rounds','reminders','weight','on_time_weight'])sums[k]=(sums[k]??0)+Number(r[k]??0);
  const branches:Record<string,Record<string,unknown>>={};
  for(const r of rows){const key=String(r.branch_id);const b=branches[key]??={branch_id:r.branch_id,branch_name:r.branch_name};for(const k of Object.keys(sums))b[k]=Number(b[k]??0)+Number(r[k]??0);}
  return {totals:{...sums,on_time_rate:sums.applicable?sums.on_time!/sums.applicable:null,weighted_rate:sums.weight?sums.on_time_weight!/sums.weight:null},groups:rows,branches:Object.values(branches),definition:'Mẫu số loại việc được miễn; đúng hạn = hoàn thành và chưa từng trễ. Thời gian duyệt không làm nhân viên trễ nếu đã báo cáo đúng hạn. KPI không tự điều chỉnh lương thưởng.'};
 });
}
export async function owAction(db:Db,ctx:WorkspaceContext,id:string,input:{action:string;revision:number;note?:string;due_at?:string}){
 const a=await owActor(db,ctx);
 return withWorkspace(db,ctx,async tx=>{
  const t=(await tx.execute(sql`SELECT t.* FROM ow_tasks t WHERE t.id=${id} AND ${scope(a)} FOR UPDATE`)).rows[0] as OwTask|undefined;if(!t)fail('WORK_NOT_FOUND');
  const task=taskRow(t!);if(task.revision!==input.revision)fail('WORK_CONFLICT_REFRESH');
  const own=a.person?.id===task.person_id;const review=['owner','supervisor','manager'].includes(a.level)&&!own;
  const now=new Date();const late=task.ever_late||(['pending','in_progress','rework'].includes(task.status)&&task.due_at<now);
  let status=task.status,round=task.round,due=task.due_at,reviewDue=task.review_due_at,submitted=task.submitted_at,completed=task.completed_at;
  switch(input.action){
   case 'note':if(!input.note?.trim())fail('WORK_NOTE_REQUIRED');break;
   case 'start':if(!own||task.status!=='pending')fail('WORK_INVALID_TRANSITION');status='in_progress';break;
   case 'submit':{
    if(!own||!['pending','in_progress','rework'].includes(task.status))fail('WORK_INVALID_TRANSITION');
    if(task.starts_at>now)fail('WORK_NOT_STARTED');
    const kind=task.round===0?'initial':'correction';
    if(task.snapshot.photo_required&&!(await tx.execute(sql`SELECT id FROM ow_evidence WHERE task_id=${id} AND round=${task.round} AND kind=${kind} LIMIT 1`)).rows.length)fail('WORK_PHOTO_REQUIRED');
    submitted=now;status=task.snapshot.approval_required?'submitted':'complete';completed=status==='complete'?now:null;reviewDue=task.snapshot.approval_required?new Date(now.getTime()+Number(task.snapshot.review_minutes)*60000):null;break;
   }
   case 'approve':if(!review||task.status!=='submitted')fail('WORK_INVALID_TRANSITION');status='complete';completed=now;break;
   case 'rework':if(!review||task.status!=='submitted'||!input.note?.trim()||!input.due_at||Date.parse(input.due_at)<=now.getTime())fail('WORK_REWORK_REASON_AND_FUTURE_DEADLINE_REQUIRED');status='rework';round++;due=new Date(input.due_at!);reviewDue=null;break;
   case 'exempt':owRequire(a,['owner','supervisor']);if(!input.note?.trim()||['complete','exempt'].includes(task.status))fail('WORK_REASON_REQUIRED');status='exempt';break;
   default:fail('WORK_INVALID_ACTION');
  }
  await tx.execute(sql`UPDATE ow_tasks SET status=${status},round=${round},due_at=${due},review_due_at=${reviewDue},submitted_at=${submitted},completed_at=${completed},ever_late=${late},revision=revision+1 WHERE id=${id}`);
  await event(tx,ctx,input.action,{note:input.note??'',previous_status:task.status,round,due_at:due,original_due_at:task.due_at},id);
  return {success:true,status,round,revision:task.revision+1};
 });
}
export async function owAddEvidence(db:Db,ctx:WorkspaceContext,id:string,kind:string,round:number,mime:string,bytes:Buffer,hash:string){
 const a=await owActor(db,ctx);
 return withWorkspace(db,ctx,async tx=>{
  const task=(await tx.execute(sql`SELECT t.* FROM ow_tasks t WHERE t.id=${id} AND ${scope(a)} FOR UPDATE`)).rows[0] as OwTask|undefined;if(!task)fail('WORK_NOT_FOUND');
  const t=task!;const own=t.person_id===a.person?.id;
  if(t.round!==round)fail('WORK_CONFLICT_REFRESH');
  if(kind==='inspection'){if(own||a.level==='employee'||t.status!=='submitted')fail('WORK_INVALID_TRANSITION');}
  else if(!own||!['pending','in_progress','rework'].includes(t.status)||kind!==(t.round===0?'initial':'correction'))fail('WORK_INVALID_TRANSITION');
  const count=(await tx.execute(sql`SELECT count(*)::int AS n FROM ow_evidence WHERE task_id=${id} AND round=${round} AND kind=${kind}`)).rows[0]!;
  if(Number(count.n)>=20)fail('WORK_PHOTO_LIMIT');
  const r=await tx.execute(sql`INSERT INTO ow_evidence(workspace_id,task_id,round,kind,actor_id,mime,bytes,sha256) VALUES(${ctx.workspaceId},${id},${round},${kind},${ctx.userId},${mime},${bytes},${hash}) ON CONFLICT DO NOTHING RETURNING id`);
  if(r.rows.length)await event(tx,ctx,'evidence.add',{id:r.rows[0]!.id,kind,round,sha256:hash},id);
  return {success:true,duplicate:!r.rows.length,id:r.rows[0]?.id};
 });
}
export async function owEvidence(db:Db,ctx:WorkspaceContext,id:string,mcp=false){const a=await owActor(db,ctx,mcp);return withWorkspace(db,ctx,async tx=>{const r=(await tx.execute(sql`SELECT e.mime,e.bytes FROM ow_evidence e JOIN ow_tasks t ON t.id=e.task_id WHERE e.id=${id} AND ${scope(a)}`)).rows[0];if(!r)fail('WORK_NOT_FOUND');return r as {mime:string;bytes:Buffer};});}

// Worker queries operate only on the module's own tables in known workspaces.
export async function owWorkerWorkspaces(db:Db){return (await db.execute(sql`SELECT id FROM workspaces`)).rows.map(r=>String(r.id));}
export async function owGenerateDay(db:Db,ctx:WorkspaceContext,day:string,build:(data:Record<string,any>,effective:string)=>{start:Date;due:Date}|null){
 return withWorkspace(db,ctx,async tx=>{
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${ctx.workspaceId+':ow-generate'}))`);
  const settings=(await tx.execute(sql`SELECT * FROM ow_settings WHERE enabled=true`)).rows[0];if(!settings)return 0;
  const versions=(await tx.execute(sql`SELECT v.* FROM ow_templates t JOIN LATERAL(SELECT * FROM ow_versions WHERE template_id=t.id AND effective_from<=${day}::date ORDER BY effective_from DESC LIMIT 1)v ON true WHERE t.active=true`)).rows;
  let count=0;
  for(const v of versions){const data=v.data as Record<string,any>;const times=build(data,String(v.effective_from).slice(0,10));if(!times)continue;
   const assignments=(await tx.execute(sql`SELECT a.person_id,a.branch_id,jsonb_agg(DISTINCT a.title) AS titles FROM ow_assignments a JOIN ow_people p ON p.id=a.person_id JOIN users u ON u.id=p.user_id JOIN ow_branches b ON b.id=a.branch_id WHERE p.active AND u.is_active AND b.active
    AND (${data.person_ids.length===0} OR a.person_id IN(SELECT jsonb_array_elements_text(${JSON.stringify(data.person_ids)}::jsonb)::uuid))
    AND (${data.branch_ids.length===0} OR a.branch_id IN(SELECT jsonb_array_elements_text(${JSON.stringify(data.branch_ids)}::jsonb)::uuid))
    AND (${data.titles.length===0} OR a.title IN(SELECT jsonb_array_elements_text(${JSON.stringify(data.titles)}::jsonb))) GROUP BY a.person_id,a.branch_id`)).rows;
   for(const assignment of assignments){
    const original=String(assignment.person_id),branch=String(assignment.branch_id);
    const exception=(await tx.execute(sql`SELECT x.* FROM ow_exceptions x WHERE person_id=${original} AND (branch_id IS NULL OR branch_id=${branch}) AND from_date<=${day}::date AND to_date>=${day}::date AND NOT EXISTS(SELECT 1 FROM ow_events e WHERE e.kind='exception.cancel' AND e.data->>'id'=x.id::text) ORDER BY created_at DESC LIMIT 1`)).rows[0];
    let person=original,start=times.start,due=times.due,status='pending';
    if(exception?.kind==='substitute')person=String(exception.substitute_id);
    if(exception?.kind==='shift'){start=new Date(day+'T'+exception.start_time+':00+07:00');due=new Date(day+'T'+exception.due_time+':00+07:00');}
    if(exception?.kind==='off'||exception?.kind==='leave')status='exempt';
    const p=(await tx.execute(sql`SELECT p.*,u.is_active AS login_active FROM ow_people p JOIN users u ON u.id=p.user_id WHERE p.id=${person}`)).rows[0];if(!p?.active||!p.login_active)continue;
    const reviewer=data.reviewer_id??p.manager_id;
    const snap={...data,assigned_titles:assignment.titles,original_person_id:original,exception:exception??null,original_due_at:due.toISOString()};
    const inserted=await tx.execute(sql`INSERT INTO ow_tasks(workspace_id,template_id,version_id,person_id,branch_id,reviewer_id,work_date,snapshot,starts_at,due_at,status) VALUES(${ctx.workspaceId},${v.template_id},${v.id},${person},${branch},${reviewer},${day},${JSON.stringify(snap)}::jsonb,${start},${due},${status}) ON CONFLICT DO NOTHING RETURNING id`);
    count+=inserted.rows.length;
   }
  }
  await tx.execute(sql`UPDATE ow_settings SET generated_through=greatest(coalesce(generated_through,${day}::date),${day}::date) WHERE workspace_id=${ctx.workspaceId}`);return count;
 });
}
export async function owGenerationStart(db:Db,ctx:WorkspaceContext){return withWorkspace(db,ctx,async tx=>{const r=(await tx.execute(sql`SELECT s.generated_through::text,(SELECT min(effective_from)::text FROM ow_versions) AS earliest FROM ow_settings s WHERE s.enabled=true`)).rows[0];return r as {generated_through:string|null;earliest:string|null}|undefined;});}
export async function owReminderCandidates(db:Db,ctx:WorkspaceContext,after:string|null){return withWorkspace(db,ctx,async tx=>{
 await tx.execute(sql`UPDATE ow_reminders SET status='unknown',error='Tiến trình dừng sau khi giữ lượt gửi; không tự gửi lại để tránh trùng' WHERE status='claimed' AND created_at<now()-interval '10 minutes'`);
 return (await tx.execute(sql`SELECT t.* FROM ow_tasks t WHERE t.status IN('pending','in_progress','rework','submitted') AND coalesce(CASE WHEN t.status='submitted' THEN t.review_due_at ELSE t.due_at END,t.due_at)<=now() AND (${after}::uuid IS NULL OR t.id>${after}::uuid) ORDER BY t.id LIMIT 100`)).rows.map(taskRow);
});}
export async function owClaimReminder(db:Db,ctx:WorkspaceContext,id:string,round:number,phase:string,level:number,minutes:number){return withWorkspace(db,ctx,async tx=>{
 const s=(await tx.execute(sql`SELECT * FROM ow_settings WHERE enabled AND reminders_enabled`)).rows[0];if(!s)return [];
 const raw=(await tx.execute(sql`SELECT * FROM ow_tasks WHERE id=${id} FOR UPDATE`)).rows[0];const t=raw?taskRow(raw):null;if(!t||t.round!==round||!['pending','in_progress','rework','submitted'].includes(t.status)||(phase==='review')!==(t.status==='submitted'))return [];
 const due=phase==='review'?t.review_due_at:t.due_at;if(!due||Date.now()<due.getTime()+minutes*60000)return [];
 const person=(await tx.execute(sql`SELECT * FROM ow_people WHERE id=${phase==='review'?t.reviewer_id:t.person_id}`)).rows[0];
 let recipients:Record<string,unknown>[]=[];
 if(level<=2&&person)recipients=[person];
 else if(level===3&&person&&t.snapshot.escalation!=='supervisor')recipients=(await tx.execute(sql`SELECT * FROM ow_people WHERE id=${person.manager_id} AND active`)).rows;
 else recipients=(await tx.execute(sql`SELECT * FROM ow_people WHERE level IN('supervisor','owner') AND active`)).rows;
 const results=[];
 for(const recipient of recipients){
  const message=`[Orchids World – Công việc] ${phase==='review'?'Chưa kiểm tra':'Chưa báo cáo đầy đủ'}: ${String(t.snapshot.name)}. Hạn: ${due.toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'})}. Lần ${level}. Mã ${id}.`;
  const r=await tx.execute(sql`INSERT INTO ow_reminders(workspace_id,task_id,round,phase,level,recipient_id,channel_id,uid,message) VALUES(${ctx.workspaceId},${id},${round},${phase},${level},${recipient.id},${s.channel_id},${recipient.zalo_uid},${message}) ON CONFLICT DO NOTHING RETURNING *`);
  if(r.rows[0])results.push(r.rows[0]);
 }
 return results;
});}
export async function owFinishReminder(db:Db,ctx:WorkspaceContext,id:string,status:string,error:string|null,ids:string[]=[]){await withWorkspace(db,ctx,tx=>tx.execute(sql`UPDATE ow_reminders SET status=${status},error=${error},message_ids=${JSON.stringify(ids)}::jsonb,sent_at=CASE WHEN ${status}='sent' THEN now() ELSE NULL END WHERE id=${id} AND status='claimed'`));}
export async function owReminderStillNeeded(db:Db,ctx:WorkspaceContext,id:string,round:number,phase:string){return withWorkspace(db,ctx,async tx=>!!(await tx.execute(sql`SELECT t.id FROM ow_tasks t JOIN ow_settings s USING(workspace_id) JOIN ow_people p ON p.id=t.person_id WHERE t.id=${id} AND t.round=${round} AND s.enabled AND s.reminders_enabled AND p.active AND ((${phase}='review' AND t.status='submitted') OR (${phase}='report' AND t.status IN('pending','in_progress','rework')))`)).rows.length);}

export async function owImportSeed(db:Db,ctx:WorkspaceContext,branches:string[],templates:Record<string,any>[],day:string){
 owRequire(await owActor(db,ctx),['owner']);
 return withWorkspace(db,ctx,async tx=>{
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${ctx.workspaceId+':ow-seed'}))`);
  await tx.execute(sql`INSERT INTO ow_settings(workspace_id) VALUES(${ctx.workspaceId}) ON CONFLICT DO NOTHING`);
  for(const name of branches)await tx.execute(sql`INSERT INTO ow_branches(workspace_id,name) SELECT ${ctx.workspaceId},${name} WHERE NOT EXISTS(SELECT 1 FROM ow_branches WHERE name=${name})`);
  let imported=0;
  for(const data of templates){
   const sourceKey='checklist-v1:'+String(data.source.code);
   const inserted=await tx.execute(sql`INSERT INTO ow_templates(workspace_id,active,source_key) VALUES(${ctx.workspaceId},false,${sourceKey}) ON CONFLICT(workspace_id,source_key) DO NOTHING RETURNING id`);
   if(!inserted.rows[0])continue;
   await tx.execute(sql`INSERT INTO ow_versions(workspace_id,template_id,version,effective_from,data,created_by) VALUES(${ctx.workspaceId},${inserted.rows[0]!.id},1,${day},${JSON.stringify(data)}::jsonb,${ctx.userId})`);imported++;
  }
  await event(tx,ctx,'seed.import',{count:imported,source:'Orchids_World_Checklist_V1.xlsx',sha256:templates[0]?.source.file_sha256});
  return {imported,unchanged:templates.length-imported,active:false};
 });
}
/** Deployment bootstrap: discover an existing active workspace admin; no new user or grant. */
export async function owBootstrapOwner(db:Db,workspaceId:string):Promise<WorkspaceContext>{
 const provisional:WorkspaceContext={workspaceId,userId:'00000000-0000-0000-0000-000000000000',role:'ws_admin'};
 const row=await withWorkspace(db,provisional,async tx=>(await tx.execute(sql`SELECT m.user_id FROM workspace_members m JOIN users u ON u.id=m.user_id WHERE m.role='ws_admin' AND u.is_active ORDER BY m.created_at LIMIT 1`)).rows[0]);
 if(!row)throw new Error('WORK_ACTIVE_WORKSPACE_ADMIN_REQUIRED');return {workspaceId,userId:String(row.user_id),role:'ws_admin'};
}
export async function owCreateManual(db:Db,ctx:WorkspaceContext,input:{template_id:string;person_id:string;branch_id:string;reviewer_id:string|null;reference:string;starts_at:string;due_at:string;work_date:string}){
 const a=await owActor(db,ctx);owRequire(a,['owner','supervisor','manager']);
 return withWorkspace(db,ctx,async tx=>{
  if(a.level==='manager'&&!(await tx.execute(sql`SELECT 1 FROM ow_assignments WHERE person_id=${a.person!.id} AND branch_id=${input.branch_id} UNION ALL SELECT 1 FROM ow_people WHERE id=${input.person_id} AND manager_id=${a.person!.id}`)).rows.length)fail('WORK_ACCESS_DENIED');
  const p=(await tx.execute(sql`SELECT * FROM ow_people WHERE id=${input.person_id} AND active`)).rows[0];if(!p)throw new Error('WORK_INVALID_ASSIGNEE');
  const v=(await tx.execute(sql`SELECT v.* FROM ow_templates t JOIN LATERAL(SELECT * FROM ow_versions WHERE template_id=t.id AND effective_from<=${input.work_date}::date ORDER BY effective_from DESC LIMIT 1)v ON true WHERE t.id=${input.template_id} AND t.active`)).rows[0];if(!v)throw new Error('WORK_ACTIVE_TEMPLATE_REQUIRED');
  const titles=(await tx.execute(sql`SELECT title FROM ow_assignments WHERE person_id=${input.person_id} AND branch_id=${input.branch_id}`)).rows.map(r=>r.title);if(!titles.length)fail('WORK_INVALID_ASSIGNEE');
  const reviewer=input.reviewer_id??p.manager_id;if(reviewer===input.person_id)fail('WORK_SELF_REVIEW_FORBIDDEN');
  if(reviewer&&!(await tx.execute(sql`SELECT id FROM ow_people WHERE id=${reviewer} AND active AND level<>'employee'`)).rows.length)fail('WORK_INVALID_REVIEWER');
  const snapshot={...(v.data as Record<string,unknown>),assigned_titles:titles,reference:input.reference,original_due_at:input.due_at,manual:true};
  const r=await tx.execute(sql`INSERT INTO ow_tasks(workspace_id,template_id,version_id,person_id,branch_id,reviewer_id,work_date,snapshot,starts_at,due_at,occurrence_key) VALUES(${ctx.workspaceId},${v.template_id},${v.id},${input.person_id},${input.branch_id},${reviewer},${input.work_date},${JSON.stringify(snapshot)}::jsonb,${input.starts_at},${input.due_at},${'manual:'+input.reference}) ON CONFLICT DO NOTHING RETURNING id`);
  if(r.rows[0])await event(tx,ctx,'manual.create',{...input},String(r.rows[0]!.id));
  return {created:!!r.rows.length,id:r.rows[0]?.id??null,duplicate:!r.rows.length};
 });
}
