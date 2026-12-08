import { createHash } from 'node:crypto';
import Fastify from 'fastify';
import { beforeAll,afterAll,describe,it,expect,vi } from 'vitest';
import { PenaiConfigSchema,hashPassword } from '@penai/shared';
import { createDb,orchidReportSources,orchidReportPage,type DbHandle } from '@penai/db';
import { setupTestDatabase,createTestFixtures,adminQuery,TEST_APP_URL,type TestFixtures } from '../../../packages/db/src/testing.js';
vi.mock('../src/inbox.js',async original=>({...await original<typeof import('../src/inbox.js')>(),inboxRuntimeFor:()=>({isConnected:()=>true})}));
import { registerMcpServerRoutes } from '../src/mcp-server.js';

let dbh:DbHandle,fx:TestFixtures,channel:string,app:ReturnType<typeof Fastify>;
const origin='https://report.test',password='Test-only-report-2026!';
const ctx=()=>({workspaceId:fx.wsA,userId:fx.userId,role:'ws_admin' as const});
beforeAll(async()=>{
  vi.stubEnv('PENAI_PUBLIC_URL',origin);
  await setupTestDatabase();fx=await createTestFixtures();dbh=createDb(TEST_APP_URL);
  await adminQuery('UPDATE users SET password_hash=$1 WHERE id=$2',[hashPassword(password),fx.userId]);
  await adminQuery("INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'ws_admin')",[fx.wsA,fx.userId]);
  const cs=await adminQuery<{id:string}>("INSERT INTO channels(workspace_id,kind,name,agent_id,config) VALUES($1,'zalo_personal','test',$2,'{}') RETURNING id",[fx.wsA,fx.agentA]);channel=cs[0]!.id;
  for(const [id,name] of [['123','Bao Cao Cong Viec HCM'],['456','Kế Hoạch 5 phút Làm Việc'],['789','Unrelated group']])await adminQuery("INSERT INTO inbox_threads(workspace_id,channel_id,thread_id,kind,name,is_contact) VALUES($1,$2,$3,'group',$4,true)",[fx.wsA,channel,id,name]);
  await adminQuery("INSERT INTO orchid_report_sources VALUES($1,'work',$2,'123','Bao Cao Cong Viec HCM'),($1,'five_minute',$2,'456','Kế Hoạch 5 phút Làm Việc')",[fx.wsA,channel]);
  await adminQuery('INSERT INTO orchid_report_readers VALUES($1,$2,true)',[fx.wsA,fx.userId]);
  await adminQuery("INSERT INTO report_read_sources SELECT workspace_id,'orchids',group_key,channel_id,thread_id,expected_name FROM orchid_report_sources");
  await adminQuery("INSERT INTO report_readers SELECT workspace_id,'orchids',user_id,allow_media FROM orchid_report_readers");
  await adminQuery("INSERT INTO inbox_threads(workspace_id,channel_id,thread_id,kind,name,is_contact) VALUES($1,$2,'890','group','DLOG-Báo Cáo Công Việc',true)",[fx.wsA,channel]);
  await adminQuery("INSERT INTO report_read_sources VALUES($1,'dlog','work',$2,'890','DLOG-Báo Cáo Công Việc'),($1,'dlog','attendance',NULL,NULL,'DLOG-Off-Đi Trễ')",[fx.wsA,channel]);
  await adminQuery("INSERT INTO inbox_messages(workspace_id,channel_id,thread_id,msg_id,direction,text,sent_at) VALUES($1,$2,'890','dlog-only','in','DLOG content','2026-12-07T13:00:00Z')",[fx.wsA,channel]);
  // Legacy duplicates are intentionally injected only in the isolated fixture DB.
  await adminQuery('DROP INDEX inbox_messages_msgid_uq');
  for(const [group,msg,time] of [['123','before','2026-12-06T16:59:59Z'],['123','one','2026-12-06T17:00:00Z'],['123','two','2026-12-07T12:00:00Z'],['123','two','2026-12-07T12:00:00Z'],['123','end','2026-12-07T17:00:00Z'],['789','secret','2026-12-07T12:00:00Z']])await adminQuery("INSERT INTO inbox_messages(workspace_id,channel_id,thread_id,msg_id,direction,sender_id,sender_name,text,sent_at) VALUES($1,$2,$3,$4,'in','person','Employee',$4,$5)",[fx.wsA,channel,group,msg,time]);
  app=Fastify();registerMcpServerRoutes(app,{db:dbh.db,dataDir:'.',config:PenaiConfigSchema.parse({})});
});
afterAll(async()=>{await app?.close();await dbh?.close();vi.unstubAllEnvs();});
async function connect(resource='/mcp/orchid-reports'){
  const scope=resource==='/mcp'?'zalo:read':resource==='/mcp/dlog-reports'?'dlog-reports:read':'orchid-reports:read';
  const client=await app.inject({method:'POST',url:'/oauth/register',payload:{client_name:'Report fixture',redirect_uris:[origin+'/callback'],token_endpoint_auth_method:'none'}});expect(client.statusCode).toBe(201);const clientId=client.json().client_id;
  const verifier='x'.repeat(64),challenge=createHash('sha256').update(verifier).digest('base64url');
  const start=await app.inject({method:'GET',url:'/oauth/authorize?'+new URLSearchParams({client_id:clientId,response_type:'code',redirect_uri:origin+'/callback',resource:origin+resource,code_challenge:challenge,code_challenge_method:'S256',state:'test'})});expect(start.statusCode).toBe(303);
  const cookie=String(start.headers['set-cookie']).split(';')[0]!,csrf=cookie.split('=')[1]!,id=new URL(String(start.headers.location),origin).searchParams.get('id')!;
  const html=await app.inject({method:'GET',url:String(start.headers.location),headers:{cookie}});expect(html.statusCode).toBe(200);
  if(resource!=='/mcp'){expect(html.body).toContain('Cho phép chỉ đọc '+(resource==='/mcp/dlog-reports'?'DLOG Báo Cáo':'Orchids World Báo Cáo'));expect(html.body).not.toContain('value="zalo:send"');}
  const consent=await app.inject({method:'POST',url:'/oauth/consent',headers:{origin,cookie,'content-type':'application/x-www-form-urlencoded'},payload:new URLSearchParams({id,csrf,email:'test@test.local',password,decision:'allow',scopes:scope}).toString()});expect(consent.statusCode).toBe(303);
  const code=new URL(String(consent.headers.location)).searchParams.get('code');
  const tokens=await app.inject({method:'POST',url:'/oauth/token',payload:{grant_type:'authorization_code',client_id:clientId,code,redirect_uri:origin+'/callback',code_verifier:verifier,resource:origin+resource}});expect(tokens.statusCode).toBe(200);
  return {clientId,...tokens.json()};
}
async function rpc(token:string,method:string,params:unknown={},path='/mcp/orchid-reports') {
  return app.inject({method:'POST',url:path,headers:{authorization:'Bearer '+token,accept:'application/json, text/event-stream'},payload:{jsonrpc:'2.0',id:1,method,params}});
}
describe('report repository isolation and real HTTP OAuth',()=>{
  it('fails closed by workspace and user, allows only pinned names, and forbids MCP policy edits',async()=>{
    expect(await orchidReportSources(dbh.db,{...ctx(),workspaceId:fx.wsB})).toEqual([]);
    expect(await orchidReportSources(dbh.db,{...ctx(),userId:fx.agentA})).toEqual([]);
    expect((await orchidReportSources(dbh.db,ctx())).map(s=>s.group_key)).toEqual(['five_minute','work']);
    await expect(dbh.pool.query('UPDATE report_read_sources SET thread_id=$1',['789'])).rejects.toThrow(/permission denied/);
    await adminQuery("UPDATE inbox_threads SET name='renamed' WHERE channel_id=$1 AND thread_id='123'",[channel]);
    expect((await orchidReportSources(dbh.db,ctx())).find(s=>s.group_key==='work')?.valid).toBe(false);
    await adminQuery("UPDATE inbox_threads SET name='Bao Cao Cong Viec HCM' WHERE channel_id=$1 AND thread_id='123'",[channel]);
  });
  it('filters Vietnam bounds, deduplicates before paging, and excludes later inserts from watermark',async()=>{
    const q={group:'work' as const,from:'2026-12-06T17:00:00Z',to:'2026-12-07T17:00:00Z',after:'0',limit:1};
    const first=await orchidReportPage(dbh.db,ctx(),q);expect(first.total).toBe(2);expect(first.rows.map(m=>m.msg_id)).toEqual(['one','two']);
    await adminQuery("INSERT INTO inbox_messages(workspace_id,channel_id,thread_id,msg_id,direction,text,sent_at) VALUES($1,$2,'123','new','in','new','2026-12-07T13:00:00Z')",[fx.wsA,channel]);
    const second=await orchidReportPage(dbh.db,ctx(),{...q,snapshot:first.snapshot,after:first.rows[0]!.id});expect(second.rows.map(m=>m.msg_id)).toEqual(['two']);expect(second.total).toBe(2);
    await expect(orchidReportPage(dbh.db,{...ctx(),workspaceId:fx.wsB},q)).rejects.toThrow('REPORT_ACCESS_DENIED');
  });
  it('authorizes dedicated read scope, pages through HTTP, and refuses wrong audiences or third groups',async()=>{
    expect((await app.inject({method:'POST',url:'/mcp/orchid-reports',payload:{}})).statusCode).toBe(401);
    const metadata=await app.inject({method:'GET',url:'/.well-known/oauth-protected-resource/mcp/orchid-reports'});expect(metadata.json().scopes_supported).toEqual(['orchid-reports:read']);
    const t=await connect();const list=await rpc(t.access_token,'tools/list');expect(list.statusCode).toBe(200);expect(list.json().result.tools).toHaveLength(3);
    expect((await rpc(t.access_token,'tools/list',{},'/mcp')).statusCode).toBe(403);
    const old=await connect('/mcp');expect((await rpc(old.access_token,'tools/list')).statusCode).toBe(403);
    const ids=new Set<string>();let cursor:string|undefined;let pages=0;
    do{const read=await rpc(t.access_token,'tools/call',{name:'orchid_report_messages',arguments:{group:'work',from:'2026-12-07',to:'2026-12-07',limit:1,...(cursor?{cursor}:{})}});const r=read.json().result;expect(r.isError).not.toBe(true);for(const m of r.structuredContent.messages){expect(ids.has(m.message_id)).toBe(false);ids.add(m.message_id);}cursor=r.structuredContent.next_cursor??undefined;pages++;if(pages>10)throw new Error('pagination loop');}while(cursor);
    expect(pages).toBe(3);expect([...ids]).toEqual(['one','two','new']);expect(ids.has('secret')).toBe(false);
    const denied=await rpc(t.access_token,'tools/call',{name:'orchid_report_messages',arguments:{group:'other',from:'2026-12-07',to:'2026-12-07'}});expect(denied.json().result.isError).toBe(true);
    const refreshed=await app.inject({method:'POST',url:'/oauth/token',payload:{grant_type:'refresh_token',client_id:t.clientId,refresh_token:t.refresh_token,scope:'orchid-reports:read zalo:send'}});expect(refreshed.json().scope).toBe('orchid-reports:read');
    await adminQuery("DELETE FROM report_readers WHERE workspace_id=$1 AND user_id=$2 AND collection='orchids'",[fx.wsA,fx.userId]);expect((await rpc(refreshed.json().access_token,'tools/list')).statusCode).toBe(403);
    await adminQuery("INSERT INTO report_readers VALUES($1,'orchids',$2,true)",[fx.wsA,fx.userId]);
    const revoke=await app.inject({method:'POST',url:'/oauth/revoke',payload:{client_id:t.clientId,token:refreshed.json().access_token}});expect(revoke.statusCode).toBe(200);expect((await rpc(refreshed.json().access_token,'tools/list')).statusCode).toBe(401);
  });
  it('keeps DLOG pins and readers independent even when both collections use group work',async()=>{
    expect(await orchidReportSources(dbh.db,ctx(),'dlog')).toEqual([]);
    await adminQuery("INSERT INTO report_readers VALUES($1,'dlog',$2,true)",[fx.wsA,fx.userId]);
    const dlog=await connect('/mcp/dlog-reports'),orchids=await connect();
    expect((await rpc(dlog.access_token,'tools/list')).statusCode).toBe(403);
    expect((await rpc(orchids.access_token,'tools/list',{},'/mcp/dlog-reports')).statusCode).toBe(403);
    const list=await rpc(dlog.access_token,'tools/list',{},'/mcp/dlog-reports');expect(list.json().result.tools.map((t:{name:string})=>t.name)).toEqual(['dlog_report_sources','dlog_report_messages','dlog_report_image']);
    const read=await rpc(dlog.access_token,'tools/call',{name:'dlog_report_messages',arguments:{group:'work',from:'2026-12-07',to:'2026-12-07'}},'/mcp/dlog-reports');
    expect(read.json().result.structuredContent.messages.map((m:{message_id:string})=>m.message_id)).toEqual(['dlog-only']);
    const pending=await rpc(dlog.access_token,'tools/call',{name:'dlog_report_messages',arguments:{group:'attendance',from:'2026-12-07',to:'2026-12-07'}},'/mcp/dlog-reports');expect(pending.json().result.structuredContent.error.code).toBe('SOURCE_NOT_CONFIGURED');
    const foreign=await rpc(dlog.access_token,'tools/call',{name:'dlog_report_messages',arguments:{group:'transfers',from:'2026-12-07',to:'2026-12-07'}},'/mcp/dlog-reports');expect(foreign.json().result.isError).toBe(true);
    await adminQuery("DELETE FROM report_readers WHERE collection='dlog' AND workspace_id=$1",[fx.wsA]);
    expect((await rpc(dlog.access_token,'tools/list',{},'/mcp/dlog-reports')).statusCode).toBe(403);expect((await rpc(orchids.access_token,'tools/list')).statusCode).toBe(200);
  });
  it('reads receiving only after an exact pin and restricts its DB catalog to Orchids',async()=>{
    const token=await connect(),args={group:'receiving',from:'2026-12-08',to:'2026-12-08'};
    const unpinned=await rpc(token.access_token,'tools/call',{name:'orchid_report_messages',arguments:args});
    expect(unpinned.json().result.structuredContent.error.code).toBe('GROUP_NOT_ALLOWED');
    await adminQuery("INSERT INTO inbox_threads(workspace_id,channel_id,thread_id,kind,name,is_contact) VALUES($1,$2,'901','group','Nhan hang - lay hang - lay hoa',true)",[fx.wsA,channel]);
    await expect(adminQuery("INSERT INTO report_read_sources VALUES($1,'dlog','receiving',$2,'901','Nhan hang - lay hang - lay hoa')",[fx.wsA,channel])).rejects.toThrow();
    await adminQuery("INSERT INTO report_read_sources VALUES($1,'orchids','receiving',$2,'901','Nhan hang - lay hang - lay hoa')",[fx.wsA,channel]);
    await adminQuery("INSERT INTO inbox_messages(workspace_id,channel_id,thread_id,msg_id,direction,text,sent_at) VALUES($1,$2,'901','receiving-only','in','Về kho 12t','2026-12-08T01:54:42Z')",[fx.wsA,channel]);
    const read=await rpc(token.access_token,'tools/call',{name:'orchid_report_messages',arguments:args});
    expect(read.json().result.structuredContent.messages.map((m:{message_id:string})=>m.message_id)).toEqual(['receiving-only']);
    expect(read.json().result.structuredContent.archive_complete).toBe(true);
  });
});
