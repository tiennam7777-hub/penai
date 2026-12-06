import {randomUUID} from 'node:crypto';
import {beforeAll,afterAll,describe,it,expect} from 'vitest';
import {createDb,kvReadCreateJob,kvReadClaimJob,kvReadCommitPage,kvReadGetJob,kvReadRows,kvReadFailJob,kvReadSavePermission,kvReadPermission,kvReadStartAudit,kvReadFinishAudit,kvReadAudit,withWorkspace,type DbHandle} from '../src/index.js';
import {setupTestDatabase,createTestFixtures,TEST_APP_URL,adminQuery,type TestFixtures} from '../src/testing.js';
import type {WorkspaceContext} from '@penai/shared';
import {sql} from 'drizzle-orm';
let dbh:DbHandle,fx:TestFixtures;
const ctx=(ws:string):WorkspaceContext=>({workspaceId:ws,userId:fx.userId,role:'ws_admin'});
beforeAll(async()=>{await setupTestDatabase();fx=await createTestFixtures();dbh=createDb(TEST_APP_URL);await adminQuery('INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,$3),($4,$2,$3)',[fx.wsA,fx.userId,'ws_admin',fx.wsB]);});
afterAll(async()=>{await dbh?.close();});
const create=()=>kvReadCreateJob(dbh.db,ctx(fx.wsA),{client:'test',query:{kind:'products'},policy:'policy',connection:'conn'});
const claim=()=>kvReadClaimJob(dbh.db,ctx(fx.wsA),randomUUID());
const rows=[{id:1,data:{id:1,name:'one'},hash:'h1'},{id:2,data:{id:2,name:'two'},hash:'h2'}];
describe('KiotViet persistent read jobs / RLS / durable audit',()=>{
  it('adds an audience with safe default for legacy grants',async()=>{
    const r=await adminQuery<{column_default:string}>("SELECT column_default FROM information_schema.columns WHERE table_name='mcp_oauth_grants' AND column_name='resource_path'");expect(r[0]!.column_default).toContain('/mcp');
  });
  it('stores branch/financial permissions inside the current workspace only',async()=>{
    await kvReadSavePermission(dbh.db,ctx(fx.wsA),fx.userId,[1,2],false);
    expect(await kvReadPermission(dbh.db,ctx(fx.wsA))).toEqual({branches:[1,2],financial:false});expect(await kvReadPermission(dbh.db,ctx(fx.wsB))).toBeNull();
    await expect(kvReadSavePermission(dbh.db,ctx(fx.wsA),randomUUID(),[1],true)).rejects.toThrow('USER_NOT_IN_WORKSPACE');
    await kvReadSavePermission(dbh.db,ctx(fx.wsA),fx.userId,[],false);expect((await kvReadPermission(dbh.db,ctx(fx.wsA)))?.branches).toEqual([]);
  });
  it('checkpoints each page atomically, requires two matching full scans and does not expose another workspace/user',async()=>{
    const j=await create();expect(await kvReadGetJob(dbh.db,ctx(fx.wsB),j.id)).toBeNull();
    expect(await kvReadGetJob(dbh.db,{...ctx(fx.wsA),userId:randomUUID()},j.id)).toBeNull();
    const a=(await claim())!;await kvReadCommitPage(dbh.db,ctx(fx.wsA),a,{total:2,sourceIds:[1],rows:rows.slice(0,1)});
    const b=(await claim())!;expect(b.offset_count).toBe(1);await kvReadCommitPage(dbh.db,ctx(fx.wsA),b,{total:2,sourceIds:[2],rows:rows.slice(1)});
    const c=(await claim())!;expect(c.pass).toBe(2);expect(c.offset_count).toBe(0);expect((await kvReadGetJob(dbh.db,ctx(fx.wsA),j.id))!.status).not.toBe('complete');
    await kvReadCommitPage(dbh.db,ctx(fx.wsA),c,{total:2,sourceIds:[1,2],rows});
    expect((await kvReadGetJob(dbh.db,ctx(fx.wsA),j.id))!.status).toBe('complete');expect((await kvReadRows(dbh.db,ctx(fx.wsA),j.id,1,100)).map(x=>x.data.id)).toEqual([2]);
    expect((await dbh.db.execute(sql`SELECT id FROM kiotviet_read_jobs`)).rows).toHaveLength(0);
  });
  it('rolls back duplicate or empty pages so a retry cannot skip records',async()=>{
    const j=await create();let a=(await claim())!;await kvReadCommitPage(dbh.db,ctx(fx.wsA),a,{total:3,sourceIds:[1],rows:rows.slice(0,1)});
    a=(await claim())!;await expect(kvReadCommitPage(dbh.db,ctx(fx.wsA),a,{total:3,sourceIds:[1],rows:rows.slice(0,1)})).rejects.toThrow('PAGINATION_DUPLICATE');
    expect((await kvReadGetJob(dbh.db,ctx(fx.wsA),j.id))!.offset_count).toBe(1);
    await expect(kvReadCommitPage(dbh.db,ctx(fx.wsA),a,{total:3,sourceIds:[],rows:[]})).rejects.toThrow('PAGINATION_INCOMPLETE');await kvReadFailJob(dbh.db,ctx(fx.wsA),a,'test');
  });
  it('refuses changed totals or changed second-pass contents and records failure',async()=>{
    const j=await create();const a=(await claim())!;await kvReadCommitPage(dbh.db,ctx(fx.wsA),a,{total:2,sourceIds:[1,2],rows});
    const b=(await claim())!;await expect(kvReadCommitPage(dbh.db,ctx(fx.wsA),b,{total:3,sourceIds:[1,2],rows})).rejects.toThrow('SOURCE_CHANGED');
    await expect(kvReadCommitPage(dbh.db,ctx(fx.wsA),b,{total:2,sourceIds:[1,2],rows:[rows[0]!,{...rows[1]!,hash:'changed'}]})).rejects.toThrow('SOURCE_CHANGED');
    await kvReadFailJob(dbh.db,ctx(fx.wsA),b,'SOURCE_CHANGED');expect((await kvReadGetJob(dbh.db,ctx(fx.wsA),j.id))!.error_code).toBe('SOURCE_CHANGED');
  });
  it('does not complete a snapshot if a previously matched record disappears',async()=>{
    await create();const a=(await claim())!;await kvReadCommitPage(dbh.db,ctx(fx.wsA),a,{total:2,sourceIds:[1,2],rows});
    const b=(await claim())!;await expect(kvReadCommitPage(dbh.db,ctx(fx.wsA),b,{total:2,sourceIds:[1,3],rows:[rows[0]!]})).rejects.toThrow('SOURCE_CHANGED');await kvReadFailJob(dbh.db,ctx(fx.wsA),b,'SOURCE_CHANGED');
  });
  it('persists started audits and completion; audits remain isolated by RLS',async()=>{
    const id=await kvReadStartAudit(dbh.db,ctx(fx.wsA),'test','products',{branch_ids:[1]});expect((await kvReadAudit(dbh.db,ctx(fx.wsA)))[0]).toMatchObject({status:'started'});
    await kvReadFinishAudit(dbh.db,ctx(fx.wsA),id,'success',185);expect((await kvReadAudit(dbh.db,ctx(fx.wsA)))[0]).toMatchObject({status:'success',row_count:185});expect(await kvReadAudit(dbh.db,ctx(fx.wsB))).toHaveLength(0);
    expect((await dbh.db.execute(sql`SELECT * FROM kiotviet_read_audit`)).rows).toHaveLength(0);
  });
});
