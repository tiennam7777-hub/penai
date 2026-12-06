import { createPrivateKey, createSign, randomInt } from 'node:crypto';
import { z } from 'zod';
import { decryptSecret, type WorkspaceContext } from '@penai/shared';
import { kvReadSheets, type Db } from '@penai/db';
import { KvReadError, kvExportColumns, kvFlatten, type KvKind } from './kiotviet-read.js';
import { kvAuthorizedJob, kvPolicy, kvQueryRows } from './kiotviet-read-service.js';

export const KvGoogleCredential=z.object({
  client_email:z.string().email().endsWith('.gserviceaccount.com'),
  private_key:z.string().min(100).max(20000),
}).strip().superRefine((v,ctx)=>{
  try {const key=createPrivateKey(v.private_key);if(key.asymmetricKeyType!=='rsa'||(key.asymmetricKeyDetails?.modulusLength??0)<2048)throw 0;}
  catch{ctx.addIssue({code:'custom',message:'Khóa service account không hợp lệ'});}
});
export async function kvPublishSheets(db:Db,ctx:WorkspaceContext,jobId:string) {
  // Publishing is a separate explicit admin operation, never an MCP tool.
  if(ctx.role!=='ws_admin')throw new KvReadError('ADMIN_REQUIRED');
  const job=await kvAuthorizedJob(db,ctx,jobId);if(job.status!=='complete')throw new KvReadError('QUERY_NOT_COMPLETE');
  const saved=await kvReadSheets(db,ctx);if(!saved)throw new KvReadError('SHEETS_NOT_CONFIGURED');
  const cred=KvGoogleCredential.parse(JSON.parse(decryptSecret(saved.credentials_encrypted)));
  const enc=(v:unknown)=>Buffer.from(JSON.stringify(v)).toString('base64url');const now=Math.floor(Date.now()/1000);
  const unsigned=enc({alg:'RS256',typ:'JWT'})+'.'+enc({iss:cred.client_email,scope:'https://www.googleapis.com/auth/spreadsheets',aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+3600});
  const assertion=unsigned+'.'+createSign('RSA-SHA256').update(unsigned).sign(cred.private_key,'base64url');
  const auth=await fetch('https://oauth2.googleapis.com/token',{method:'POST',redirect:'error',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion}),signal:AbortSignal.timeout(15000)});
  const payload=await auth.json() as {access_token?:string};if(!auth.ok||!payload.access_token)throw new KvReadError('SHEETS_AUTH_FAILED');
  const headers={Authorization:'Bearer '+payload.access_token,'Content-Type':'application/json'};
  const base='https://sheets.googleapis.com/v4/spreadsheets/'+saved.spreadsheet_id;
  async function request(path:string,method:string,body:unknown){
    let r:Response;try{r=await fetch(base+path,{method,redirect:'error',headers,body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});}catch{throw new KvReadError('SHEETS_REQUEST_UNKNOWN');}
    if(!r.ok)throw new KvReadError('SHEETS_HTTP_'+r.status);
  }
  const suffix=randomInt(1_000_000,9_999_999),sheetId=suffix;
  const title='PenAI_'+jobId.slice(0,8)+'_'+suffix;
  const columns=kvExportColumns(job.query.kind as KvKind,(await kvPolicy(db,ctx)).financial);
  // Create a separate tab. A failure is visible as _INCOMPLETE; old exports are untouched.
  await request(':batchUpdate','POST',{requests:[{addSheet:{properties:{sheetId,title:title+'_INCOMPLETE',gridProperties:{rowCount:1000,columnCount:columns.length,frozenRowCount:3}}}}]});
  let after=0,rowNumber=1,flatCount=0;
  const write=async(values:unknown[][])=>{
    // Append within the newly created tab only. RAW prevents formula injection.
    await request('/values/'+encodeURIComponent("'"+title+'_INCOMPLETE'+"'!A"+rowNumber)+':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS','POST',{values});rowNumber+=values.length;
  };
  await write([['PenAI KiotViet; job '+jobId+'; source read at '+String(job.updated_at)],['Two matching scans; transaction date Asia/Ho_Chi_Minh; one row per line/inventory branch'],columns]);
  while(true){
    // Revalidate current permissions and connection before every batch.
    const page=await kvQueryRows(db,ctx,jobId,after,100);
    const flat=page.rows.flatMap(kvFlatten);flatCount+=flat.length;
    if(flat.length)await write(flat.map(r=>columns.map(k=>r[k]??'')));
    if(!page.has_more)break;after=page.next_after_id!;
  }
  await kvAuthorizedJob(db,ctx,jobId);
  await request(':batchUpdate','POST',{requests:[{updateSheetProperties:{properties:{sheetId,title},fields:'title'}}]});
  return {url:'https://docs.google.com/spreadsheets/d/'+saved.spreadsheet_id+'/edit#gid='+sheetId,records:job.matched_count,rows:flatCount,tab:title};
}
