/** Explicit operator smoke test against a running server. Creates and revokes its own narrow test grant.
 * Does not send Zalo messages, fetch Zalo history, join groups, or change the source/reader policy.
 * Run with the service environment: tsx ... <origin> <workspace-id> <email> [orchids|dlog]
 */
import { randomBytes,createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { createDb } from './client.js';
import { findUserByEmail } from './users-repo.js';
import { lookupMcpGrantPrincipal,insertMcpOauthPending,approveMcpOauthPending,peekMcpOauthCode,revokeMcpOauthGrant } from './mcp-oauth-repo.js';
const [origin,workspaceId,email,collection='orchids']=process.argv.slice(2);
if(!origin||!workspaceId||!email||!process.env.DATABASE_URL)throw new Error('Usage: <origin> <workspace-id> <email>; DATABASE_URL required');
if(collection!=='orchids'&&collection!=='dlog')throw new Error('Unknown report collection');
const path=collection==='dlog'?'/mcp/dlog-reports':'/mcp/orchid-reports',scope=collection==='dlog'?'dlog-reports:read':'orchid-reports:read',prefix=collection==='dlog'?'dlog_report':'orchid_report';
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
  const registered=await request('/oauth/register',{client_name:collection+' reports controlled smoke (revoked after test)',redirect_uris:[origin+'/report-smoke-callback'],token_endpoint_auth_method:'none'});assert.equal(registered.status,201);
  clientId=(await registered.json() as {client_id:string}).client_id;
  const verifier=randomBytes(48).toString('base64url'),challenge=createHash('sha256').update(verifier).digest('base64url'),code=randomBytes(32).toString('base64url'),pending=randomBytes(24).toString('base64url');
  await insertMcpOauthPending(dbh.db,{id:pending,clientId,params:{resourcePath:path,scopes:[scope]},csrfHash:hash(randomBytes(32).toString('hex')),expiresAt:new Date(Date.now()+60_000)});
  assert(await approveMcpOauthPending(dbh.db,{pendingId:pending,clientId,userId:user.id,workspaceId,scopes:[scope],passwordVersion:principal.passwordVersion,codeHash:hash(code),challenge,redirectUri:origin+'/report-smoke-callback',resourcePath:path}));
  grantId=(await peekMcpOauthCode(dbh.db,hash(code)))!.grantId;
  const issued=await request('/oauth/token',{grant_type:'authorization_code',client_id:clientId,code,code_verifier:verifier,resource:origin+path,redirect_uri:origin+'/report-smoke-callback'});assert.equal(issued.status,200);
  const tokens=await issued.json() as {access_token:string;refresh_token:string;scope:string};access=tokens.access_token;assert.equal(tokens.scope,scope);
  const tools=await rpc('tools/list');assert.deepEqual(tools.tools!.map(t=>t.name),[prefix+'_sources',prefix+'_messages',prefix+'_image']);assert(tools.tools!.every(t=>t.annotations.readOnlyHint));
  assert.equal((await request('/mcp',{jsonrpc:'2.0',id:1,method:'tools/list'},access)).status,403);
  assert.equal((await request(collection==='dlog'?'/mcp/orchid-reports':'/mcp/dlog-reports',{jsonrpc:'2.0',id:1,method:'tools/list'},access)).status,403);
  const sources=await rpc('tools/call',{name:prefix+'_sources',arguments:{}});assert(!sources.isError);console.log(JSON.stringify({check:'sources',...sources.structuredContent}));
  let photo:{group:string;message_id:string}|undefined;
  for(const source of sources.structuredContent!.sources as Array<Record<string,any>>) {
    const sample={group:source.group as string,day:source.latest_stored_at?new Date(new Date(source.latest_stored_at as string).getTime()+7*3600_000).toISOString().slice(0,10):'2026-12-07'};
    if(source.status==='SOURCE_NOT_CONFIGURED') {
      const pending=await rpc('tools/call',{name:prefix+'_messages',arguments:{group:sample.group,from:sample.day,to:sample.day}});
      assert.equal(pending.isError,true);assert.equal(pending.structuredContent!.error.code,'SOURCE_NOT_CONFIGURED');
      console.log(JSON.stringify({check:'pending_source',collection,group:sample.group,name:source.name,error:'SOURCE_NOT_CONFIGURED'}));continue;
    }
    assert.equal(source.status,'READY');
    let cursor:string|undefined,pages=0,total=0;const ids=new Set<string>();let report:Record<string,unknown>|undefined;
    do {
      const response=await rpc('tools/call',{name:prefix+'_messages',arguments:{group:sample.group,from:sample.day,to:sample.day,limit:10,...(cursor?{cursor}:{})}});
      assert(!response.isError,JSON.stringify(response.structuredContent));const data=response.structuredContent!;
      total=data.total as number;
      for(const m of data.messages as Array<Record<string,any>>) {
        assert(m.message_id,'Missing Zalo message ID');assert(!ids.has(m.message_id),'Duplicate message ID');ids.add(m.message_id as string);
        if(!report||(typeof m.text==='string'&&m.text.length>60&&String(report.text??'').length<=60))report=m;
        if(!photo&&m.attachment?.local_image_available)photo={group:sample.group,message_id:m.message_id as string};
      }
      pages++;assert(pages<1000,'Pagination loop');cursor=data.next_cursor as string|undefined;
      if(!cursor)assert.equal(data.archive_complete,true);
    }while(cursor);
    assert.equal(ids.size,total);
    console.log(JSON.stringify({check:'real_report',collection,group:sample.group,name:source.name,day:sample.day,pages,total,unique_ids:ids.size,archive_complete:true,
      report:report?{message_id:report.message_id,sender_name:report.sender_name,sent_at_vietnam:report.sent_at_vietnam,type:report.type,text:String(report.text??'').slice(0,1000)}:null}));
  }
  if(photo){const image=await rpc('tools/call',{name:prefix+'_image',arguments:photo});assert(!image.isError,JSON.stringify(image.structuredContent));assert(image.content?.some(c=>c.type==='image'&&c.data&&c.data.length>20));console.log(JSON.stringify({check:'archived_image',collection,...photo,success:true}));}
  const bad=await rpc('tools/call',{name:prefix+'_messages',arguments:{group:'unapproved',from:'2026-12-07',to:'2026-12-07'}});assert.equal(bad.isError,true);
  const refresh=await request('/oauth/token',{grant_type:'refresh_token',client_id:clientId,refresh_token:tokens.refresh_token,scope:scope+' zalo:send',resource:origin+path});assert.equal(refresh.status,200);const refreshed=await refresh.json() as {access_token:string;scope:string};assert.equal(refreshed.scope,scope);access=refreshed.access_token;
  const revoked=await request('/oauth/revoke',{client_id:clientId,token:access});assert.equal(revoked.status,200);assert.equal((await request(path,{jsonrpc:'2.0',id:1,method:'tools/list'},access)).status,401);
  console.log(JSON.stringify({check:'security',read_only_tools:true,wrong_audience_denied:true,unapproved_group_denied:true,refresh_scope_narrow:true,test_grant_revoked:true,grant_id:grantId}));
}finally {
  if(grantId)await revokeMcpOauthGrant(dbh.db,grantId);
  await dbh.close();
}
