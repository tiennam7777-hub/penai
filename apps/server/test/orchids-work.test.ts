import {createHash} from 'node:crypto';
import {beforeAll,afterAll,describe,it,expect,vi} from 'vitest';
import Fastify,{type FastifyRequest,type FastifyReply} from 'fastify';
import {hashPassword,PenaiConfigSchema,type WorkspaceContext} from '@penai/shared';
import {createDb,owActor,owSaveBranch,owSavePerson,owSaveTemplate,owSaveSettings,owGenerateDay,owTasks,owAction,owAddEvidence,owTaskDetail,owDashboard,owEvidence,owSaveException,owClaimReminder,owFinishReminder,owReminderCandidates,owVersions,type DbHandle} from '@penai/db';
import {setupTestDatabase,createTestFixtures,TEST_APP_URL,adminQuery,type TestFixtures} from '../../../packages/db/src/testing.js';
import {TemplateData,workDay,workInstant,WORK_RESOURCE} from '../../../apps/server/src/orchids-work-schema.js';
import {registerOrchidsWork} from '../../../apps/server/src/orchids-work-routes.js';
import {registerMcpServerRoutes,isMcpPublicPath} from '../../../apps/server/src/mcp-server.js';
import {resolveRequestAuth} from '../../../apps/server/src/web-auth.js';
import {owImportSeed,owCreateManual,owTemplateActive,createWebSession,owCancelException} from '@penai/db';
import seed from '../src/orchids-work-seed.json' with {type:'json'};
import {owTick} from '../src/orchids-work-worker.js';
let h:DbHandle,fx:TestFixtures,owner:WorkspaceContext,employee:WorkspaceContext,manager:WorkspaceContext,outsider:WorkspaceContext,branch:string,person:string,reviewer:string,template:string,task:string;
let app:ReturnType<typeof Fastify>;
let ownerCookie:string;
const today=workDay();const data=TemplateData.parse({name:'Kiểm tra vệ sinh',standard:'Sạch, có ảnh rõ vị trí',cycle:'daily',photo_required:true});
const generate=()=>owGenerateDay(h.db,owner,today,()=>({start:new Date(Date.now()-7200000),due:new Date(Date.now()+3600000)}));
beforeAll(async()=>{
 await setupTestDatabase();fx=await createTestFixtures();h=createDb(TEST_APP_URL);owner={workspaceId:fx.wsA,userId:fx.userId,role:'ws_admin'};
 await adminQuery('INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,$3)',[fx.wsA,fx.userId,'ws_admin']);
 ownerCookie='penai_session='+(await createWebSession(h.db,{userId:fx.userId,workspaceId:fx.wsA})).token;
 async function user(name:string){const id=(await adminQuery<{id:string}>('INSERT INTO users(email,name,password_hash) VALUES($1,$2,$3) RETURNING id',[name.toLowerCase()+'@test.local',name,hashPassword('Fixture-password-2026')]))[0]!.id;await adminQuery('INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,$3)',[fx.wsA,id,'member']);return {workspaceId:fx.wsA,userId:id,role:'member' as const};}
 employee=await user('Employee');manager=await user('Manager');outsider=await user('Other');
 branch=String((await owSaveBranch(h.db,owner,null,'Chi nhánh thử',true))!.id);
 reviewer=(await owSavePerson(h.db,owner,null,{user_id:manager.userId,name:'Quản lý thử',level:'manager',manager_id:null,zalo_uid:'22',active:true,mcp_read:true,assignments:[{branch_id:branch,title:'Quản lý'}]})).id;
 person=(await owSavePerson(h.db,owner,null,{user_id:employee.userId,name:'Nhân viên thử',level:'employee',manager_id:reviewer,zalo_uid:'11',active:true,mcp_read:true,assignments:[{branch_id:branch,title:'Bán hàng'},{branch_id:branch,title:'Kho'}]})).id;
 const v=await owSaveTemplate(h.db,owner,null,{...data,person_ids:[person]},today);template=String(v!.template_id);
 await owSaveSettings(h.db,owner,{enabled:true,reminders_enabled:false,channel_id:null});
 app=Fastify();app.addHook('onRequest',async(req:FastifyRequest,reply:FastifyReply)=>{if(req.url==='/work'||isMcpPublicPath(req.url.split('?')[0]!))return;const a=await resolveRequestAuth(h.db,req);if(!a.ok)return reply.code(a.status).send({error:a.error});req.authCtx=a.auth.ctx;req.authInfo=a.auth;});
 registerOrchidsWork(app,h.db,'.',false);registerMcpServerRoutes(app,{db:h.db,dataDir:'.',config:PenaiConfigSchema.parse({})});
 vi.stubEnv('PENAI_PUBLIC_URL','https://work.test');
},120000);
afterAll(async()=>{await app?.close();await h?.close();vi.unstubAllEnvs();});
describe('Orchids work real PostgreSQL, scopes and reporting lifecycle',()=>{
 it('fails closed for missing/inactive profiles and across workspaces',async()=>{
  await expect(owActor(h.db,outsider)).rejects.toThrow('WORK_ACCESS_DENIED');
  await expect(owActor(h.db,{...employee,workspaceId:fx.wsB})).rejects.toThrow('WORK_ACCESS_DENIED');
  expect((await h.db.execute('SELECT * FROM ow_people')).rows).toHaveLength(0);
  await expect(owSaveBranch(h.db,employee,null,'Unauthorized',true)).rejects.toThrow('WORK_ACCESS_DENIED');
 });
 it('deduplicates multiple job titles, restart and concurrent generators',async()=>{
  const n=await Promise.all([generate(),generate(),generate()]);expect(n.reduce((a,b)=>a+b,0)).toBe(1);
  const p=await owTasks(h.db,employee,{limit:1});expect(p.items).toHaveLength(1);task=String(p.items[0]!.id);expect(p.items[0]!.snapshot).toMatchObject({assigned_titles:expect.arrayContaining(['Bán hàng','Kho'])});
  expect((await owTasks(h.db,manager,{limit:100})).items).toHaveLength(1);
 });
 it('requires the current round photo and server timestamp; rejects stale double submit',async()=>{
  await expect(owAction(h.db,employee,task,{action:'submit',revision:0})).rejects.toThrow('WORK_PHOTO_REQUIRED');
  const bytes=Buffer.from('image-fixture');await owAddEvidence(h.db,employee,task,'initial',0,'image/jpeg',bytes,'h0');
  expect((await owAddEvidence(h.db,employee,task,'initial',0,'image/jpeg',bytes,'h0')).duplicate).toBe(true);
  const results=await Promise.allSettled([owAction(h.db,employee,task,{action:'submit',revision:0}),owAction(h.db,employee,task,{action:'submit',revision:0})]);
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect(results.filter(r=>r.status==='rejected')).toHaveLength(1);
  const d=await owTaskDetail(h.db,employee,task);expect(d.task!.status).toBe('submitted');expect(d.task!.submitted_at).toBeInstanceOf(Date);
  await expect(owAction(h.db,employee,task,{action:'approve',revision:1})).rejects.toThrow('WORK_INVALID_TRANSITION');
 });
 it('keeps initial/inspection/correction evidence across repeated rework and overdue completion',async()=>{
  await owAddEvidence(h.db,manager,task,'inspection',0,'image/jpeg',Buffer.from('inspect'),'h1');
  await expect(owAction(h.db,manager,task,{action:'rework',revision:1,note:''})).rejects.toThrow('WORK_REWORK_REASON');
  await owAction(h.db,manager,task,{action:'rework',revision:1,note:'Vệ sinh lại góc kho',due_at:new Date(Date.now()+3600000).toISOString()});
  await expect(owAction(h.db,employee,task,{action:'submit',revision:2})).rejects.toThrow('WORK_PHOTO_REQUIRED');
  await owAddEvidence(h.db,employee,task,'correction',1,'image/jpeg',Buffer.from('correction'),'h2');
  await owAction(h.db,employee,task,{action:'submit',revision:2});
  await owAction(h.db,manager,task,{action:'rework',revision:3,note:'Sửa thêm một chỗ',due_at:new Date(Date.now()+3600000).toISOString()});
  await owAddEvidence(h.db,employee,task,'correction',2,'image/jpeg',Buffer.from('correction2'),'h3');
  await adminQuery("UPDATE ow_tasks SET due_at=now()-interval '1 minute',starts_at=now()-interval '2 hours' WHERE id=$1",[task]);
  await owAction(h.db,employee,task,{action:'submit',revision:4});await owAction(h.db,manager,task,{action:'approve',revision:5});
  const d=await owTaskDetail(h.db,employee,task);expect(d.task).toMatchObject({status:'complete',ever_late:true,round:2});expect(d.evidence).toHaveLength(4);
  const k=await owDashboard(h.db,owner,{limit:100});expect(k.totals).toMatchObject({total:1,completed:1,on_time:0,rework_rounds:2});
  await expect(owAddEvidence(h.db,employee,task,'initial',0,'image/jpeg',Buffer.from('bad'),'hx')).rejects.toThrow();
 });
 it('does not rewrite historic snapshots and forbids evidence/version mutation at DB role',async()=>{
  await owSaveTemplate(h.db,owner,template,{...data,name:'New version'},new Date(Date.parse(today)+86400000).toISOString().slice(0,10));
  expect((await owTaskDetail(h.db,owner,task)).task!.snapshot).toMatchObject({name:'Kiểm tra vệ sinh'});
  expect(await owVersions(h.db,owner,template)).toHaveLength(2);
  await expect(h.db.execute('DELETE FROM ow_evidence')).rejects.toMatchObject({cause:{code:'42501'}});
  await expect(h.db.execute("UPDATE ow_versions SET data='{}'::jsonb")).rejects.toMatchObject({cause:{code:'42501'}});
 });
 it('paginates completely and honors person, title, branch, status and time filters',async()=>{
  for(let i=0;i<3;i++)await owSaveTemplate(h.db,owner,null,{...data,name:'Extra '+i,person_ids:[person]},today);await generate();
  let after:string|undefined,ids:string[]=[];do{const p=await owTasks(h.db,employee,{limit:2,after,title:'Kho',branch_id:branch,person_id:person,from:today,to:today});ids.push(...p.items.map(t=>String(t.id)));after=p.next_after??undefined;}while(after);
  expect(ids).toHaveLength(4);expect(new Set(ids).size).toBe(4);
  expect((await owTasks(h.db,employee,{limit:100,title:'Không có'})).items).toHaveLength(0);
  expect((await owTasks(h.db,employee,{limit:100,status:'complete',late:'true'})).items).toHaveLength(1);
 });
 it('checks image authorization at each read; blocks spoofed report timestamps and readonly MCP writes',async()=>{
  const d=await owTaskDetail(h.db,owner,task);const id=String(d.evidence[0]!.id);expect((await owEvidence(h.db,employee,id)).bytes).toBeInstanceOf(Buffer);
  await expect(owEvidence(h.db,outsider,id)).rejects.toThrow('WORK_ACCESS_DENIED');
  const response=await app.inject({method:'POST',url:'/v1/orchids-work/tasks/'+task+'/actions',headers:{cookie:ownerCookie},payload:{action:'approve',revision:6,submitted_at:'2000-01-01'}});expect(response.statusCode).toBe(400);
  expect((await app.inject({method:'GET',url:'/v1/orchids-work/meta',headers:{authorization:'Bearer '+fx.keys.aAdmin}})).statusCode).toBe(403);
  expect((await app.inject({method:'DELETE',url:'/v1/orchids-work/evidence/'+id,headers:{authorization:'Bearer '+fx.keys.aAdmin}})).statusCode).toBe(404);
  expect((await app.inject({method:'POST',url:WORK_RESOURCE,payload:{jsonrpc:'2.0',id:1,method:'tools/list'}})).statusCode).toBe(401);
  expect((await app.inject({method:'GET',url:'/.well-known/oauth-protected-resource'+WORK_RESOURCE})).json().scopes_supported).toEqual(['orchids-work:read']);
 });
 it('claims each reminder only once, records ambiguous sends, and stops completed/exempt tasks',async()=>{
  const pending=(await owTasks(h.db,employee,{limit:100,status:'pending'})).items[0]!;const id=String(pending.id);
  const channel=(await adminQuery<{id:string}>("INSERT INTO channels(workspace_id,agent_id,name,kind,config) VALUES($1,$2,'Isolated fake Zalo','zalo_personal','{}') RETURNING id",[fx.wsA,fx.agentA]))[0]!.id;
  await owSaveSettings(h.db,owner,{enabled:true,reminders_enabled:true,channel_id:channel});
  await adminQuery("UPDATE ow_tasks SET due_at=now()-interval '1 minute',starts_at=now()-interval '2 hours' WHERE id=$1",[id]);
  const claims=await Promise.all([owClaimReminder(h.db,owner,id,0,'report',1,0),owClaimReminder(h.db,owner,id,0,'report',1,0)]);expect(claims.flat()).toHaveLength(1);
  const reminder=claims.flat()[0]!;await owFinishReminder(h.db,owner,String(reminder.id),'unknown','timeout');expect(await owClaimReminder(h.db,owner,id,0,'report',1,0)).toHaveLength(0);
  expect(await owClaimReminder(h.db,owner,id,0,'report',2,60)).toHaveLength(0);
  await owAction(h.db,owner,id,{action:'exempt',revision:0,note:'Nghỉ phép hợp lệ'});expect(await owClaimReminder(h.db,owner,id,0,'report',3,0)).toHaveLength(0);
  expect(await owClaimReminder(h.db,owner,task,2,'report',4,0)).toHaveLength(0);
  const detail=await owTaskDetail(h.db,owner,id);expect(detail.reminders[0]).toMatchObject({status:'unknown',sent_at:null});
 });
 it('applies leave and substitutes only to scheduled work and keeps source reason',async()=>{
  const tomorrow=new Date(Date.parse(today)+86400000).toISOString().slice(0,10);
  await owSaveException(h.db,owner,{person_id:person,branch_id:null,from_date:tomorrow,to_date:tomorrow,kind:'leave',substitute_id:null,start_time:null,due_time:null,reason:'Nghỉ phép đã duyệt'});
  await owGenerateDay(h.db,owner,tomorrow,()=>({start:workInstant(tomorrow,'08:00'),due:workInstant(tomorrow,'17:00')}));
  const p=await owTasks(h.db,employee,{limit:100,from:tomorrow,to:tomorrow});expect(p.items.length).toBeGreaterThan(0);expect(p.items.every(t=>t.status==='exempt')).toBe(true);
 });
 it('serves 23 simultaneous scoped readers and Excel without touching legacy data',async()=>{
  const hash=hashPassword('Concurrent-test-password');
  const users=await adminQuery<{id:string;name:string}>("INSERT INTO users(email,name,password_hash) SELECT 'concurrent-'||n||'@test.local','Concurrent '||n,$1 FROM generate_series(1,23)n RETURNING id,name",[hash]);
  await adminQuery("INSERT INTO workspace_members(workspace_id,user_id,role) SELECT $1,id,'member' FROM users WHERE email LIKE 'concurrent-%@test.local'",[fx.wsA]);
  await adminQuery("INSERT INTO ow_people(workspace_id,user_id,name,level) SELECT $1,id,name,'employee' FROM users WHERE email LIKE 'concurrent-%@test.local'",[fx.wsA]);
  const sessions=await Promise.all(users.map(u=>createWebSession(h.db,{userId:u.id,workspaceId:fx.wsA})));
  const reads=await Promise.all(sessions.map(s=>app.inject({method:'GET',url:'/v1/orchids-work/meta',headers:{cookie:'penai_session='+s.token}})));
  expect(reads.every(r=>r.statusCode===200)).toBe(true);expect(new Set(reads.map(r=>r.json().actor.person.id)).size).toBe(23);expect(reads.every(r=>r.json().actor.level==='employee'&&r.json().people.length===1)).toBe(true);
  const response=await app.inject({method:'GET',url:'/v1/orchids-work/export.xlsx',headers:{cookie:ownerCookie}});expect(response.statusCode).toBe(200);expect(response.rawPayload.subarray(0,2).toString()).toBe('PK');
  expect((await adminQuery('SELECT id FROM agents')).length).toBe(2);
 });
 it('imports all 53 source rows exactly once, inactive, with source provenance and no employees',async()=>{
  const before=await adminQuery<{n:number}>('SELECT count(*)::int AS n FROM ow_people');
  const rows=seed.templates.map(t=>TemplateData.parse(t));expect(rows).toHaveLength(53);expect(seed.titles).toHaveLength(11);
  expect(await owImportSeed(h.db,owner,seed.branches,rows,today)).toMatchObject({imported:53,active:false});
  expect(await owImportSeed(h.db,owner,seed.branches,rows,today)).toMatchObject({imported:0,unchanged:53});
  const counts=await adminQuery<{n:number}>('SELECT count(*)::int AS n FROM ow_people');expect(counts[0]!.n).toBe(before[0]!.n);
  const versions=await adminQuery<{data:Record<string,any>;active:boolean}>('SELECT v.data,t.active FROM ow_templates t JOIN ow_versions v ON v.template_id=t.id WHERE t.source_key IS NOT NULL');
  expect(versions).toHaveLength(53);expect(versions.every(v=>!v.active&&v.data.source.file_sha256===seed.source_sha256)).toBe(true);
 });
 it('supports several ad hoc orders per day while deduplicating a repeated reference',async()=>{
  const input={template_id:template,person_id:person,branch_id:branch,reviewer_id:reviewer,reference:'ORDER-A',work_date:today,starts_at:new Date(Date.now()-3600000).toISOString(),due_at:new Date(Date.now()+3600000).toISOString()};
  const a=await owCreateManual(h.db,owner,input);expect(a.created).toBe(true);expect((await owCreateManual(h.db,owner,input)).duplicate).toBe(true);
  expect((await owCreateManual(h.db,owner,{...input,reference:'ORDER-B'})).created).toBe(true);
  await expect(owCreateManual(h.db,employee,{...input,reference:'FORBIDDEN'})).rejects.toThrow('WORK_ACCESS_DENIED');
 });
 it('persists real worker success, failure and uncertain delivery without retrying the same claim',async()=>{
  const input={template_id:template,person_id:person,branch_id:branch,reviewer_id:reviewer,reference:'REMINDER-TEST',work_date:today,starts_at:new Date(Date.now()-3600000).toISOString(),due_at:new Date(Date.now()+3600000).toISOString()};
  const a=await owCreateManual(h.db,owner,input);const id=String(a.id);
  await adminQuery("UPDATE ow_tasks SET due_at=now()-interval '1 minute',starts_at=now()-interval '2 hours' WHERE id=$1",[id]);
  const send=vi.fn(async()=>({msgIds:['fixture-msg-1']}));await owTick(h.db,'.',send);await owTick(h.db,'.',send);expect(send).toHaveBeenCalledTimes(1);
  expect((await owTaskDetail(h.db,owner,id)).reminders[0]).toMatchObject({status:'sent',message_ids:['fixture-msg-1']});
  await adminQuery("UPDATE ow_tasks SET due_at=now()-interval '61 minutes' WHERE id=$1",[id]);
  const failed=vi.fn(async()=>{throw Object.assign(new Error('fixture disconnected'),{code:'NOT_CONNECTED'});});await owTick(h.db,'.',failed);await owTick(h.db,'.',failed);expect(failed).toHaveBeenCalledTimes(1);
  const history=(await owTaskDetail(h.db,owner,id)).reminders;expect(history.find(r=>r.level===2)).toMatchObject({status:'failed',sent_at:null});
  await adminQuery("UPDATE ow_tasks SET starts_at=now()-interval '3 hours',due_at=now()-interval '121 minutes' WHERE id=$1",[id]);
  const timeout=vi.fn(async()=>{throw new Error('fixture timeout: platform may have accepted');});await owTick(h.db,'.',timeout);await owTick(h.db,'.',timeout);expect(timeout).toHaveBeenCalledTimes(1);
  expect((await owTaskDetail(h.db,owner,id)).reminders.find(r=>r.level===3)).toMatchObject({status:'unknown',sent_at:null});
  await owAction(h.db,owner,id,{action:'exempt',revision:0,note:'Kết thúc bài thử nội bộ'});await owTick(h.db,'.',send);expect(send).toHaveBeenCalledTimes(1);
 });
 it('reminds the responsible reviewer separately without marking an on-time employee report late',async()=>{
  const a=await owCreateManual(h.db,owner,{template_id:template,person_id:person,branch_id:branch,reviewer_id:reviewer,reference:'REVIEW-REMINDER',work_date:today,starts_at:new Date(Date.now()-3600000).toISOString(),due_at:new Date(Date.now()+3600000).toISOString()});const id=String(a.id);
  await owAddEvidence(h.db,employee,id,'initial',0,'image/jpeg',Buffer.from('fixture'),'review-fixture');await owAction(h.db,employee,id,{action:'submit',revision:0});
  await adminQuery("UPDATE ow_tasks SET review_due_at=now()-interval '1 minute' WHERE id=$1",[id]);
  const send=vi.fn(async(_dir:string,_req:{threadId:string})=>({msgIds:['fixture-review-msg']}));await owTick(h.db,'.',send);expect(send).toHaveBeenCalledTimes(1);expect(send.mock.calls[0]![1]).toMatchObject({threadId:'22'});
  expect((await owTaskDetail(h.db,owner,id)).reminders[0]).toMatchObject({phase:'review',status:'sent',recipient_id:reviewer});
  await owAction(h.db,manager,id,{action:'approve',revision:1});expect((await owTaskDetail(h.db,owner,id)).task.ever_late).toBe(false);
 });
 it('completes OAuth PKCE, exposes only read tools and enforces live MCP scope revocation',async()=>{
  const origin='https://work.test',verifier='a'.repeat(64),challenge=createHash('sha256').update(verifier).digest('base64url');
  const client=await app.inject({method:'POST',url:'/oauth/register',payload:{client_name:'Work test',redirect_uris:[origin+'/callback'],token_endpoint_auth_method:'none'}});expect(client.statusCode).toBe(201);const clientId=client.json().client_id;
  const start=await app.inject({method:'GET',url:'/oauth/authorize?'+new URLSearchParams({client_id:clientId,response_type:'code',redirect_uri:origin+'/callback',resource:origin+WORK_RESOURCE,code_challenge:challenge,code_challenge_method:'S256',state:'work-test'})});expect(start.statusCode).toBe(303);
  const cookie=String(start.headers['set-cookie']).split(';')[0]!,csrf=cookie.split('=')[1]!,pendingId=new URL(String(start.headers.location),origin).searchParams.get('id')!;
  const html=await app.inject({method:'GET',url:String(start.headers.location),headers:{cookie}});expect(html.body).toContain('chỉ đọc Quản trị công việc');expect(html.body).not.toContain('value="zalo:send"');
  const consent=await app.inject({method:'POST',url:'/oauth/consent',headers:{origin,cookie,'content-type':'application/x-www-form-urlencoded'},payload:new URLSearchParams({id:pendingId,csrf,email:'Employee@test.local',password:'Fixture-password-2026',decision:'allow',scopes:'orchids-work:read'}).toString()});expect(consent.statusCode).toBe(303);
  const code=new URL(String(consent.headers.location)).searchParams.get('code');const token=await app.inject({method:'POST',url:'/oauth/token',payload:{grant_type:'authorization_code',client_id:clientId,code,redirect_uri:origin+'/callback',code_verifier:verifier,resource:origin+WORK_RESOURCE}});expect(token.statusCode).toBe(200);
  const headers={authorization:'Bearer '+token.json().access_token,accept:'application/json, text/event-stream','mcp-protocol-version':'2025-03-26'};
  const rpc=(url:string,method:string,params:unknown={})=>app.inject({method:'POST',url,headers,payload:{jsonrpc:'2.0',id:1,method,params}});
  const list=await rpc(WORK_RESOURCE,'tools/list');expect(list.statusCode).toBe(200);expect(list.json().result.tools).toHaveLength(8);expect(list.json().result.tools.every((t:{annotations:{readOnlyHint:boolean}})=>t.annotations.readOnlyHint)).toBe(true);
  expect((await rpc('/mcp','tools/list')).statusCode).toBe(403);
  const tasks=await rpc(WORK_RESOURCE,'tools/call',{name:'work_tasks',arguments:{limit:1}});expect(tasks.json().result.isError).not.toBe(true);
  expect((await rpc(WORK_RESOURCE,'tools/call',{name:'work_approve',arguments:{id:task}})).json().result.isError).toBe(true);
  await adminQuery('UPDATE ow_people SET mcp_read=false WHERE id=$1',[person]);expect((await rpc(WORK_RESOURCE,'tools/list')).statusCode).toBe(403);
 });
 it('applies a same-day approved leave to open tasks without changing completed history',async()=>{
  await owSaveException(h.db,owner,{person_id:person,branch_id:null,from_date:today,to_date:today,kind:'leave',substitute_id:null,start_time:null,due_time:null,reason:'Được duyệt nghỉ trong ngày'});
  const p=await owTasks(h.db,employee,{from:today,to:today,limit:100});expect(p.items.every(t=>t.status==='exempt'||t.status==='complete')).toBe(true);
  expect((await owTaskDetail(h.db,employee,task)).task).toMatchObject({status:'complete',ever_late:true});
 });
 it('cancels and replaces a future schedule while retaining an immutable cancellation event',async()=>{
  const day=new Date(Date.parse(today)+3*86400000).toISOString().slice(0,10);
  const input={person_id:person,branch_id:null,from_date:day,to_date:day,kind:'leave',substitute_id:null,start_time:null,due_time:null,reason:'Lịch nghỉ thử'};
  const a=await owSaveException(h.db,owner,input);await owCancelException(h.db,owner,String(a!.id),'Thay đổi lịch nghỉ');
  await expect(owSaveException(h.db,owner,{...input,reason:'Lịch mới sau hủy'})).resolves.toBeDefined();
  const rows=await adminQuery<{n:number}>("SELECT count(*)::int AS n FROM ow_events WHERE kind='exception.cancel'");expect(rows[0]!.n).toBe(1);
 });
});
