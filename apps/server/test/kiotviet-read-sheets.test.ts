import {generateKeyPairSync} from 'node:crypto';
import {afterEach,describe,it,expect,vi} from 'vitest';
import {encryptSecret} from '@penai/shared';
import type {Db} from '@penai/db';
const state=vi.hoisted(()=>({job:{id:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',status:'complete',query:{kind:'products'},matched_count:2,updated_at:'2026-12-06T00:00:00Z'},key:'',rowsCall:0}));
vi.mock('@penai/db',async original=>({...await original<typeof import('@penai/db')>(),kvReadSheets:async()=>({spreadsheet_id:'sheet_12345678901234567890123',credentials_encrypted:state.key})}));
vi.mock('../src/kiotviet-read-service.js',async original=>({...await original<typeof import('../src/kiotviet-read-service.js')>(),kvAuthorizedJob:async()=>state.job,kvPolicy:async()=>({branches:null,financial:true}),kvQueryRows:async()=>{
  state.rowsCall++;return state.rowsCall===1?{rows:[{id:1,code:'=malicious',inventories:[{branchId:1,onHand:2}]}],has_more:true,next_after_id:1}:{rows:[{id:2,code:'SP2',inventories:[{branchId:2,onHand:3}]}],has_more:false,next_after_id:null};
}}));
import {kvPublishSheets,KvGoogleCredential} from '../src/kiotviet-read-sheets.js';
const ctx={workspaceId:'ws',userId:'user',role:'ws_admin' as const};
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();state.rowsCall=0;});
describe('KiotViet Sheets export isolation',()=>{
  it('requires an explicit admin operation and RSA service account credentials',async()=>{
    expect(KvGoogleCredential.safeParse({client_email:'user@gmail.com',private_key:'x'.repeat(200)}).success).toBe(false);
    await expect(kvPublishSheets({} as Db,{...ctx,role:'operator'},state.job.id)).rejects.toThrow('ADMIN_REQUIRED');
  });
  it('exports every page as RAW into a new incomplete tab and marks complete only after the final write',async()=>{
    vi.stubEnv('PENAI_MASTER_KEY',Buffer.alloc(32,4).toString('base64'));
    const key=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({format:'pem',type:'pkcs8'}).toString();
    state.key=encryptSecret(JSON.stringify({client_email:'export@project.iam.gserviceaccount.com',private_key:key}));
    const calls:Array<{url:string;method:string;body:Record<string,unknown>}>=[];
    vi.stubGlobal('fetch',vi.fn(async(url:string,options:{method:string;body:string})=>{calls.push({url,method:options.method,body:url.includes('oauth2.googleapis.com')?{}:JSON.parse(options.body)});return new Response(JSON.stringify(url.includes('oauth2.googleapis.com')?{access_token:'test-token'}:{}),{status:200});}));
    const result=await kvPublishSheets({} as Db,ctx,state.job.id);expect(result.records).toBe(2);expect(result.rows).toBe(2);expect(state.rowsCall).toBe(2);
    expect(JSON.stringify(calls[1]!.body)).toContain('_INCOMPLETE');
    const writes=calls.filter(c=>c.url.includes(':append'));expect(writes).toHaveLength(3);expect(writes.every(c=>c.url.includes('valueInputOption=RAW'))).toBe(true);
    expect(JSON.stringify(writes)).toContain('=malicious'); // RAW, never parsed as a formula.
    expect(JSON.stringify(calls.at(-1)!.body)).toContain('updateSheetProperties');expect(JSON.stringify(calls.at(-1)!.body)).not.toContain('_INCOMPLETE');
    expect(calls.every(c=>c.url.startsWith('https://oauth2.googleapis.com/')||c.url.startsWith('https://sheets.googleapis.com/v4/spreadsheets/sheet_12345678901234567890123'))).toBe(true);
  });
});
