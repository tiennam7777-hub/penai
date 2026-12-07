/** Explicit operator smoke test against a running server. Creates and revokes its own narrow test grant.
 * Does not send Zalo messages, fetch Zalo history, join groups, or change the source/reader policy.
 * Run with the service environment: tsx ... <origin> <workspace-id> <email>
 */
import { randomBytes,createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { createDb } from './client.js';
import { findUserByEmail } from './users-repo.js';
import { lookupMcpGrantPrincipal,insertMcpOauthPending,approveMcpOauthPending,peekMcpOauthCode,revokeMcpOauthGrant } from './mcp-oauth-repo.js';
const [origin,workspaceId,email]=process.argv.slice(2);
if(!origin||!workspaceId||!email||!process.env.DATABASE_URL)throw new Error('Usage: <origin> <workspace-id> <email>; DATABASE_URL required');
const path='/mcp/orchid-reports',scope='orchid-reports:read';
const dbh=createDb(process.env.DATABASE_URL);let grantId:string|undefined,access:string|undefined,clientId:string|undefined;
const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
async function request(pathname:string,body:unknown,token?:string) {
  return fetch(origin+pathname,{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream',...(token?{authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
}
async function rpc(method:string,params:unknown={}) {
  const r=await request(path,{jsonrpc:'2.0',id:1,method,params},access);assert.equal(r.status,200);
  const data=await r.json() as {result:{isError?:boolean;structuredContent?:Record<string,any>;tools?:Array<{name:string;annotations:{readOnlyHint:boolean}}>;content?:Array<{type:string;data?:string}>}};
  return data.result;
}
try {
  const metadata=await fetch(origin+'/.well-known/oauth-protected-resource'+path);assert.equal(metadata.status,200);
  assert.deepEqual((await metadata.json() as {scopes_supported:string[]}).scopes_supported,[scope]);
  assert.equal((await request(path,{})).status,401);
  const user=await findUserByEmail(dbh.db,email);assert(user);
  const principal=await lookupMcpGrantPrincipal(dbh.db,user.id,workspaceId);assert(principal?.isActive);
  const registered=await request('/oauth/register',{client_name:'Orchid reports controlled smoke (revoked after test)',redirect_uris:[origin+'/report-smoke-callback'],token_endpoint_auth_method:'none'});assert.equal(registered.status,201);
  clientId=(await registered.json() as {client_id:string}).client_id;
  const verifier=randomBytes(48).toString('base64url'),challenge=createHash('sha256').update(verifier).digest('base64url'),code=randomBytes(32).toString('base64url'),pending=randomBytes(24).toString('base64url');
  await insertMcpOauthPending(dbh.db,{id:pending,clientId,params:{resourcePath:path,scopes:[scope]},csrfHash:hash(randomBytes(32).toString('hex')),expiresAt:new Date(Date.now()+60_000)});
  assert(await approveMcpOauthPending(dbh.db,{pendingId:pending,clientId,userId:user.id,workspaceId,scopes:[scope],passwordVersion:principal.passwordVersion,codeHash:hash(code),challenge,redirectUri:origin+'/report-smoke-callback',resourcePath:path}));
  grantId=(await peekMcpOauthCode(dbh.db,hash(code)))!.grantId;
  const issued=await request('/oauth/token',{grant_type:'authorization_code',client_id:clientId,code,code_verifier:verifier,resource:origin+path,redirect_uri:origin+'/report-smoke-callback'});assert.equal(issued.status,200);
  const tokens=await issued.json() as {access_token:string;refresh_token:string;scope:string};access=tokens.access_token;assert.equal(tokens.scope,scope);
  const tools=await rpc('tools/list');assert.deepEqual(tools.tools!.map(t=>t.name),['orchid_report_sources','orchid_report_messages','orchid_report_image']);assert(tools.tools!.every(t=>t.annotations.readOnlyHint));
  assert.equal((await request('/mcp',{jsonrpc:'2.0',id:1,method:'tools/list'},access)).status,403);
  const sources=await rpc('tools/call',{name:'orchid_report_sources',arguments:{}});assert(!sources.isError);console.log(JSON.stringify({check:'sources',...sources.structuredContent}));
  let photo:{group:string;message_id:string}|undefined;
  for(const sample of [{group:'work',day:'2026-12-06',message:'8566458158984'},{group:'five_minute',day:'2026-12-07',message:'8572818493343'}]) {
    let cursor:string|undefined,pages=0,total=0;const ids=new Set<string>();let report:Record<string,unknown>|undefined;
    do {
      const response=await rpc('tools/call',{name:'orchid_report_messages',arguments:{group:sample.group,from:sample.day,to:sample.day,limit:5,...(cursor?{cursor}:{})}});
      assert(!response.isError,JSON.stringify(response.structuredContent));const data=response.structuredContent!;
      total=data.total as number;
      for(const m of data.messages as Array<Record<string,any>>) {
        assert(m.message_id,'Missing Zalo message ID');assert(!ids.has(m.message_id),'Duplicate message ID');ids.add(m.message_id as string);
        if(m.message_id===sample.message)report=m;
        if(!photo&&m.attachment?.local_image_available)photo={group:sample.group,message_id:m.message_id as string};
      }
      pages++;assert(pages<1000,'Pagination loop');cursor=data.next_cursor as string|undefined;
      if(!cursor)assert.equal(data.archive_complete,true);
    }while(cursor);
    assert(report,'Expected real report not found');assert.equal(ids.size,total);
    console.log(JSON.stringify({check:'real_report',group:sample.group,day:sample.day,pages,total,unique_ids:ids.size,archive_complete:true,report}));
  }
  if(photo){const image=await rpc('tools/call',{name:'orchid_report_image',arguments:photo});assert(!image.isError,JSON.stringify(image.structuredContent));assert(image.content?.some(c=>c.type==='image'&&c.data&&c.data.length>20));console.log(JSON.stringify({check:'archived_image',...photo,success:true}));}
  const bad=await rpc('tools/call',{name:'orchid_report_messages',arguments:{group:'unapproved',from:'2026-12-07',to:'2026-12-07'}});assert.equal(bad.isError,true);
  const refresh=await request('/oauth/token',{grant_type:'refresh_token',client_id:clientId,refresh_token:tokens.refresh_token,scope:scope+' zalo:send',resource:origin+path});assert.equal(refresh.status,200);const refreshed=await refresh.json() as {access_token:string;scope:string};assert.equal(refreshed.scope,scope);access=refreshed.access_token;
  const revoked=await request('/oauth/revoke',{client_id:clientId,token:access});assert.equal(revoked.status,200);assert.equal((await request(path,{jsonrpc:'2.0',id:1,method:'tools/list'},access)).status,401);
  console.log(JSON.stringify({check:'security',read_only_tools:true,wrong_audience_denied:true,unapproved_group_denied:true,refresh_scope_narrow:true,test_grant_revoked:true,grant_id:grantId}));
}finally {
  if(grantId)await revokeMcpOauthGrant(dbh.db,grantId);
  await dbh.close();
}
