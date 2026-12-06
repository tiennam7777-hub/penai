import {createHash,randomUUID} from 'node:crypto';
import Fastify from 'fastify';
import {beforeAll,afterAll,describe,it,expect,vi} from 'vitest';
import {PenaiConfigSchema,hashPassword,encryptSecret} from '@penai/shared';
import {createDb,saveKiotVietCredentials,kvReadSavePermission,kvReadClaimJob,type DbHandle} from '@penai/db';
import {setupTestDatabase,createTestFixtures,TEST_APP_URL,adminQuery,type TestFixtures} from '../../../packages/db/src/testing.js';
vi.mock('../src/kiotviet-read.js',async original=>({...await original<typeof import('../src/kiotviet-read.js')>(),kvGet:vi.fn(async()=>({total:2,data:[
  {id:1,code:'SP1',inventories:[{branchId:1,onHand:3,cost:100},{branchId:2,onHand:9,cost:200}]},
  {id:2,code:'SP2',inventories:[{branchId:1,onHand:7,cost:150}]},
]}))}));
import {registerMcpServerRoutes} from '../src/mcp-server.js';
import {kvWorkerPage} from '../src/kiotviet-read-service.js';
let dbh:DbHandle,fx:TestFixtures,app:ReturnType<typeof Fastify>;
const origin='https://mcp.test';const password='Test-only!2026';
const context=()=>({workspaceId:fx.wsA,userId:fx.userId,role:'ws_admin' as const});
beforeAll(async()=>{
  vi.stubEnv('PENAI_PUBLIC_URL',origin);vi.stubEnv('PENAI_MASTER_KEY',Buffer.alloc(32,3).toString('base64'));
  await setupTestDatabase();fx=await createTestFixtures();dbh=createDb(TEST_APP_URL);
  await adminQuery('UPDATE users SET password_hash=$1 WHERE id=$2',[hashPassword(password),fx.userId]);
  await adminQuery('INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,$3)',[fx.wsA,fx.userId,'ws_admin']);
  await saveKiotVietCredentials(dbh.db,context(),{retailer:'test',branchName:'test',branchId:1,clientIdEncrypted:encryptSecret('id'),clientSecretEncrypted:encryptSecret('secret')});
  app=Fastify();registerMcpServerRoutes(app,{db:dbh.db,dataDir:'.',config:PenaiConfigSchema.parse({})});
});
afterAll(async()=>{await app?.close();await dbh?.close();vi.unstubAllEnvs();});
async function connect(resource='/mcp/kiotviet'){
  const client=await app.inject({method:'POST',url:'/oauth/register',payload:{client_name:'Test fixture',redirect_uris:[origin+'/callback'],token_endpoint_auth_method:'none'}});expect(client.statusCode).toBe(201);
  const clientId=client.json().client_id;const verifier='a'.repeat(64);const challenge=createHash('sha256').update(verifier).digest('base64url');
  const start=await app.inject({method:'GET',url:'/oauth/authorize?'+new URLSearchParams({client_id:clientId,response_type:'code',redirect_uri:origin+'/callback',resource:origin+resource,code_challenge:challenge,code_challenge_method:'S256',state:'test-state'})});expect(start.statusCode).toBe(303);
  const cookie=String(start.headers['set-cookie']).split(';')[0]!;const csrf=cookie.split('=')[1]!;const pendingId=new URL(String(start.headers.location),origin).searchParams.get('id')!;
  const html=await app.inject({method:'GET',url:String(start.headers.location),headers:{cookie}});expect(html.statusCode).toBe(200);
  if(resource==='/mcp/kiotviet'){expect(html.body).toContain('Cho phép đọc dữ liệu KiotViet');expect(html.body).not.toContain('value="zalo:send"');}
  const consent=await app.inject({method:'POST',url:'/oauth/consent',headers:{origin,cookie,'content-type':'application/x-www-form-urlencoded'},payload:new URLSearchParams({id:pendingId,csrf,email:'test@test.local',password,decision:'allow',scopes:resource==='/mcp/kiotviet'?'kiotviet:read':'zalo:read'}).toString()});
  expect(consent.statusCode).toBe(303);const cb=new URL(String(consent.headers.location));expect(cb.searchParams.get('state')).toBe('test-state');
  const token=await app.inject({method:'POST',url:'/oauth/token',payload:{grant_type:'authorization_code',client_id:clientId,code:cb.searchParams.get('code'),redirect_uri:origin+'/callback',code_verifier:verifier,resource:origin+resource}});expect(token.statusCode).toBe(200);
  return {clientId,...token.json()};
}
async function rpc(token:string,method:string,params:unknown={},url='/mcp/kiotviet'){
  return app.inject({method:'POST',url,headers:{authorization:'Bearer '+token,accept:'application/json, text/event-stream','mcp-protocol-version':'2025-03-26'},payload:{jsonrpc:'2.0',id:1,method,params}});
}
describe('KiotViet OAuth + MCP HTTP + persistent queries',()=>{
  it('exposes authenticated discovery, refuses missing credentials and separates old/new audiences',async()=>{
    const discovery=await app.inject({method:'GET',url:'/.well-known/oauth-protected-resource/mcp/kiotviet'});expect(discovery.json().scopes_supported).toEqual(['kiotviet:read']);
    const unauth=await app.inject({method:'POST',url:'/mcp/kiotviet',payload:{}});expect(unauth.statusCode).toBe(401);expect(unauth.headers['www-authenticate']).toContain('/mcp/kiotviet');
    const t=await connect();const tools=await rpc(t.access_token,'tools/list');expect(tools.statusCode).toBe(200);expect(tools.json().result.tools).toHaveLength(6);
    for(const tool of tools.json().result.tools){expect(tool.name).toMatch(/^kiotviet_/);expect(tool.annotations.readOnlyHint).toBe(true);expect(tool.annotations.destructiveHint).toBe(false);}
    expect((await rpc(t.access_token,'tools/list',{},'/mcp')).statusCode).toBe(403);
    const legacy=await connect('/mcp');expect((await rpc(legacy.access_token,'tools/list')).statusCode).toBe(403);
    expect((await rpc(legacy.access_token,'tools/list',{},'/mcp')).json().result.tools.some((x:{name:string})=>x.name.startsWith('kiotviet_'))).toBe(false);
  });
  it('round-trips complete paged queries, blocks premature reads and applies current branch/financial permission',async()=>{
    const t=await connect();
    await adminQuery("UPDATE workspace_members SET role='operator' WHERE workspace_id=$1 AND user_id=$2",[fx.wsA,fx.userId]);
    expect((await rpc(t.access_token,'tools/list')).statusCode).toBe(403);
    await kvReadSavePermission(dbh.db,context(),fx.userId,[1],false);
    const start=(await rpc(t.access_token,'tools/call',{name:'kiotviet_query',arguments:{kind:'inventory'}})).json().result;
    expect(start.isError).not.toBe(true);const id=start.structuredContent.job_id;
    const call=(name:string,args:unknown)=>rpc(t.access_token,'tools/call',{name,arguments:args});
    expect((await call('kiotviet_query_rows',{job_id:id})).json().result.structuredContent.error.code).toBe('QUERY_NOT_COMPLETE');
    for(let pass=0;pass<2;pass++){const job=await kvReadClaimJob(dbh.db,context(),randomUUID());expect(job).not.toBeNull();await kvWorkerPage(dbh.db,job!);}
    expect((await call('kiotviet_query_status',{job_id:id})).json().result.structuredContent.complete).toBe(true);
    const first=(await call('kiotviet_query_rows',{job_id:id,limit:1})).json().result.structuredContent;
    expect(first.rows).toEqual([{id:1,code:'SP1',inventories:[{branchId:1,onHand:3}]}]);expect(first.has_more).toBe(true);
    const second=(await call('kiotviet_query_rows',{job_id:id,after_id:first.next_after_id,limit:1})).json().result.structuredContent;expect(second.rows[0].id).toBe(2);expect(second.has_more).toBe(false);
    await kvReadSavePermission(dbh.db,context(),fx.userId,[2],false);
    expect((await call('kiotviet_query_rows',{job_id:id})).json().result.structuredContent.error.code).toBe('PERMISSION_CHANGED_REQUERY');
    await adminQuery("UPDATE workspace_members SET role='ws_admin' WHERE workspace_id=$1 AND user_id=$2",[fx.wsA,fx.userId]);
  });
  it('refreshes tokens without widening scopes and revokes immediately',async()=>{
    const t=await connect();
    const wrong=await app.inject({method:'POST',url:'/oauth/token',payload:{grant_type:'refresh_token',client_id:t.clientId,refresh_token:t.refresh_token,resource:origin+'/mcp'}});expect(wrong.statusCode).toBe(400);
    const refreshed=await app.inject({method:'POST',url:'/oauth/token',payload:{grant_type:'refresh_token',client_id:t.clientId,refresh_token:t.refresh_token,scope:'kiotviet:read zalo:send',resource:origin+'/mcp/kiotviet'}});expect(refreshed.statusCode).toBe(200);expect(refreshed.json().scope).toBe('kiotviet:read');
    expect((await rpc(refreshed.json().access_token,'tools/list')).statusCode).toBe(200);
    const revoke=await app.inject({method:'POST',url:'/oauth/revoke',payload:{client_id:t.clientId,token:refreshed.json().access_token}});expect(revoke.statusCode).toBe(200);expect((await rpc(refreshed.json().access_token,'tools/list')).statusCode).toBe(401);
  });
});
