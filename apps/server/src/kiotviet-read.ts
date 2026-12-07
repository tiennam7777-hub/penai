import { createHash } from 'node:crypto';
import { z } from 'zod';
import { decryptSecret } from '@penai/shared';
import { accessToken } from './kiotviet-api.js';

export const KV_RESOURCE = '/mcp/kiotviet';
export const KV_SCOPE = 'kiotviet:read';
export const KvKind = z.enum(['branches','suppliers','products','inventory','purchase_orders','transfers','returns','invoices']);
export type KvKind = z.infer<typeof KvKind>;
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày phải có dạng YYYY-MM-DD').refine(v => {const d=new Date(v+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===v;},'Ngày không hợp lệ');
export const KvQuery = z.object({
  kind: KvKind,
  branch_ids: z.array(z.number().int().positive().max(Number.MAX_SAFE_INTEGER)).min(1).max(100).optional(),
  supplier_ids: z.array(z.number().int().positive().max(Number.MAX_SAFE_INTEGER)).min(1).max(100).optional(),
  from: date.optional().describe('Ngày giao dịch bắt đầu, bao gồm ngày này, múi giờ Việt Nam.'),
  to: date.optional().describe('Ngày giao dịch kết thúc, bao gồm ngày này, múi giờ Việt Nam.'),
  search: z.string().trim().min(1).max(120).optional(),
  statuses: z.array(z.number().int().min(0).max(100)).min(1).max(20).optional(),
}).strict().superRefine((v,ctx)=>{
  if(v.from && v.to && v.from>v.to)ctx.addIssue({code:'custom',message:'Ngày bắt đầu phải trước ngày kết thúc'});
  if(v.supplier_ids && v.kind!=='purchase_orders' && v.kind!=='suppliers')ctx.addIssue({code:'custom',message:'Chỉ lọc nhà cung cấp trên phiếu nhập và danh mục nhà cung cấp; không suy nguồn hàng bán.'});
  if((v.from||v.to) && !['purchase_orders','invoices','returns','transfers'].includes(v.kind))ctx.addIssue({code:'custom',message:'Danh mục và tồn kho là dữ liệu hiện tại, không phải tồn lịch sử.'});
  if(v.statuses && !['purchase_orders','invoices','returns','transfers'].includes(v.kind))ctx.addIssue({code:'custom',message:'Loại dữ liệu này không có bộ lọc trạng thái chứng từ.'});
});
export type KvQuery = z.infer<typeof KvQuery>;
export type KvPolicy = { branches:number[]|null; financial:boolean };
export type KvConnection = {retailer:string;clientIdEncrypted:string;clientSecretEncrypted:string;updatedAt:Date};
export class KvReadError extends Error { constructor(public code:string) {super(code);} }
function canonical(value:unknown):unknown {
  if(Array.isArray(value))return value.map(canonical);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b,'en')).map(([k,v])=>[k,canonical(v)]));
  return value;
}
export const kvHash = (value:unknown) => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const stableRows=(a:Record<string,unknown>,b:Record<string,unknown>)=>JSON.stringify(canonical(a)).localeCompare(JSON.stringify(canonical(b)),'en');
export const kvPolicyHash = (p:KvPolicy) => kvHash({branches:p.branches?[...p.branches].sort((a,b)=>a-b):null,financial:p.financial});
export const kvConnectionHash = (c:KvConnection) => kvHash([c.retailer,c.clientIdEncrypted,c.clientSecretEncrypted]);
export function applyKvPolicy(query:KvQuery,policy:KvPolicy):KvQuery {
  const branches=query.branch_ids?[...new Set(query.branch_ids)].sort((a,b)=>a-b):policy.branches;
  if(policy.branches && (!policy.branches.length || branches?.some(id=>!policy.branches!.includes(id))))throw new KvReadError('BRANCH_NOT_ALLOWED');
  return {...query,...(branches?{branch_ids:branches}:{}),...(query.supplier_ids?{supplier_ids:[...new Set(query.supplier_ids)].sort((a,b)=>a-b)}:{})};
}
const paths:Record<KvKind,string>={branches:'branches',suppliers:'suppliers',products:'products',inventory:'products',purchase_orders:'purchaseorders',transfers:'transfers',returns:'returns',invoices:'invoices'};
/** Read only URLs, not arbitrary paths. The KiotViet token never leaves this module. */
export function kvPagePath(q:KvQuery,offset:number):string {
  const p=new URLSearchParams({pageSize:'100',currentItem:String(offset),orderBy:'id',orderDirection:'ASC'});
  if(q.kind==='products'||q.kind==='inventory')p.set('includeInventory','true');
  // These filters were verified against the live Retail API. Others are applied after a full scan.
  if(q.kind==='purchase_orders'||q.kind==='invoices') {
    if(q.branch_ids?.length===1)p.set('branchIds',String(q.branch_ids[0]));
    if(q.from)p.set('fromPurchaseDate',q.from+'T00:00:00');
    if(q.to)p.set('toPurchaseDate',q.to+'T23:59:59.999');
  }
  if(q.kind==='purchase_orders'&&q.supplier_ids?.length===1)p.set('supplierIds',String(q.supplier_ids[0]));
  return '/'+paths[q.kind]+'?'+p;
}
const queues=new Map<string,Promise<unknown>>();
const tokens=new Map<string,{value:string;until:number}>();
async function serial<T>(key:string,fn:()=>Promise<T>):Promise<T> {
  const before=queues.get(key)??Promise.resolve();
  const task=before.catch(()=>{}).then(fn);
  const tail=task.then(()=>new Promise<void>(r=>setTimeout(r,500)),()=>new Promise<void>(r=>setTimeout(r,500)));
  queues.set(key,tail);void tail.finally(()=>{if(queues.get(key)===tail)queues.delete(key);});return task;
}
export async function kvGet(c:KvConnection,path:string):Promise<Record<string,unknown>> {
  if(!/^\/(?:branches|suppliers|products|purchaseorders|transfers|returns|invoices)(?:\?|\/\d+(?:\?[^#]*)?$)/.test(path))throw new KvReadError('PATH_NOT_ALLOWED');
  const key=kvConnectionHash(c);
  return serial(c.retailer,async()=>{
    for(let attempt=0;attempt<3;attempt++) {
      try {
        let cached=tokens.get(key);
        if(!cached||cached.until<Date.now()) {
          const value=await accessToken(decryptSecret(c.clientIdEncrypted),decryptSecret(c.clientSecretEncrypted),AbortSignal.timeout(15000));
          cached={value,until:Date.now()+50*60_000};tokens.set(key,cached);
        }
        const r=await fetch('https://public.kiotapi.com'+path,{method:'GET',redirect:'error',headers:{Retailer:c.retailer,Authorization:'Bearer '+cached.value},signal:AbortSignal.timeout(20000)});
        if(r.status===401){tokens.delete(key);if(attempt<2)continue;}
        if(r.status===429||r.status>=500){
          if(attempt<2){const wait=Math.min(5000,Math.max(500,Number(r.headers.get('retry-after')??0)*1000||1000*(attempt+1)));await new Promise(r=>setTimeout(r,wait));continue;}
        }
        if(!r.ok)throw new KvReadError('KIOT_HTTP_'+r.status);
        const body=await r.json();if(!body||typeof body!=='object'||Array.isArray(body))throw new KvReadError('KIOT_SCHEMA');
        return body as Record<string,unknown>;
      }catch(e){if(e instanceof KvReadError)throw e;if(attempt===2)throw new KvReadError('KIOT_UNAVAILABLE');}
    }
    throw new KvReadError('KIOT_UNAVAILABLE');
  });
}
export function kvParsePage(body:Record<string,unknown>) {
  if(!Number.isSafeInteger(body.total)||Number(body.total)<0||!Array.isArray(body.data)||body.data.length>100)throw new KvReadError('KIOT_SCHEMA');
  const rows=body.data as Record<string,unknown>[];
  if(rows.some(r=>!r||!Number.isSafeInteger(r.id)||Number(r.id)<=0))throw new KvReadError('KIOT_SCHEMA');
  return {total:Number(body.total),rows};
}
const fields=['id','code','name','fullName','unit','masterUnitId','masterCode','conversionValue','categoryId','categoryName','isActive','allowsSale','type','branchId','branchName','supplierId','supplierName','supplierCode','status','statusValue','purchaseDate','returnDate','dispatchedDate','receivedDate','modifiedDate','createdDate','fromBranchId','fromBranchName','toBranchId','toBranchName','invoiceId','orderId','orderCode','customerId','customerCode','customerName','description','noteBySource','noteByDestination','productId','productCode','productName','quantity','sendQuantity','recieveQuantity','recivedQuantity','transferredQuantity','receivedQuantity','reserved','onHand','onhand'];
const moneyFields=['basePrice','price','cost','total','totalPayment','discount','discountRatio','returnTotal','debt','totalInvoiced','totalInvoicedWithoutReturn','totalTax','priceAfterTax','discountAfterTax','totalTransfer','totalReceive','sendPrice','receivePrice','subTotal','taxAmount'];
function pick(raw:Record<string,unknown>,financial:boolean):Record<string,unknown> {
  const out:Record<string,unknown>={};
  for(const key of [...fields,...(financial?moneyFields:[])]){
    const value=raw[key];if(typeof value==='string')out[key]=value.slice(0,4000);else if(typeof value==='number'||typeof value==='boolean'||value===null)out[key]=value;
  }return out;
}
const detailFields:Partial<Record<KvKind,string>>={purchase_orders:'purchaseOrderDetails',transfers:'transferDetails',returns:'returnDetails',invoices:'invoiceDetails'};
function day(value:unknown):string|null {
  if(typeof value!=='string')return null;
  if(!/[zZ]$|[+-]\d\d:\d\d$/.test(value))return /^\d{4}-\d{2}-\d{2}/.test(value)?value.slice(0,10):null;
  const n=Date.parse(value);return Number.isFinite(n)?new Date(n+7*3600_000).toISOString().slice(0,10):null;
}
/** Authorize at the row level even when upstream silently ignores a filter. */
export function kvNormalize(raw:Record<string,unknown>,q:KvQuery,policy:KvPolicy):Record<string,unknown>|null {
  const branches=q.branch_ids;
  if(q.kind==='branches' && branches&&!branches.includes(Number(raw.id)))return null;
  if(['purchase_orders','invoices','returns','suppliers'].includes(q.kind)&&branches&&!branches.includes(Number(raw.branchId)))return null;
  if(q.kind==='transfers'&&branches && !branches.includes(Number(raw.fromBranchId)) && !branches.includes(Number(raw.toBranchId)))return null;
  // A transfer belongs to both endpoints; a user authorized at either endpoint may inspect that transfer.
  if(q.kind==='transfers'&&policy.branches && !policy.branches.includes(Number(raw.fromBranchId))&&!policy.branches.includes(Number(raw.toBranchId)))return null;
  if(q.supplier_ids&&!q.supplier_ids.includes(Number(q.kind==='suppliers'?raw.id:raw.supplierId)))return null;
  if(q.statuses&&!q.statuses.includes(Number(raw.status)))return null;
  if(q.from||q.to){const d=day(raw[q.kind==='transfers'?'dispatchedDate':q.kind==='returns'?'returnDate':'purchaseDate']);if(!d)throw new KvReadError('TRANSACTION_DATE_MISSING');if(q.from&&d<q.from||q.to&&d>q.to)return null;}
  const out=pick(raw,policy.financial);
  if(!policy.financial){delete out.description;delete out.noteBySource;delete out.noteByDestination;}
  if(q.kind==='products'||q.kind==='inventory'){
    if(!Array.isArray(raw.inventories))throw new KvReadError('INVENTORY_MISSING');
    out.inventories=(raw.inventories as Record<string,unknown>[]).filter(i=>!branches||branches.includes(Number(i.branchId))).map(i=>pick(i,policy.financial)).sort(stableRows);
    if(branches&&!(out.inventories as unknown[]).length)return null;
  }
  const dk=detailFields[q.kind];if(dk){const lines=raw[dk]??(q.kind==='transfers'?raw.details:undefined);if(!Array.isArray(lines))throw new KvReadError('DETAIL_LINES_MISSING');out.lines=lines.map(line=>pick(line as Record<string,unknown>,policy.financial)).sort(stableRows);}
  if(q.search){const needle=q.search.normalize('NFC').toLocaleLowerCase('vi-VN');if(!JSON.stringify(out).normalize('NFC').toLocaleLowerCase('vi-VN').includes(needle))return null;}
  return out;
}
export async function kvReadRecord(c:KvConnection,q:KvQuery,policy:KvPolicy,id:number) {
  const body=await kvGet(c,'/'+paths[q.kind]+'/'+id+(q.kind==='products'||q.kind==='inventory'?'?includeInventory=true':''));
  const raw=body.data&&typeof body.data==='object'&&!Array.isArray(body.data)?body.data as Record<string,unknown>:body;
  if(raw.id!==id)throw new KvReadError('KIOT_SCHEMA');
  const row=kvNormalize(raw,q,policy);if(!row)throw new KvReadError('RECORD_NOT_FOUND_OR_NOT_ALLOWED');return row;
}
export function kvFlatten(row:Record<string,unknown>):Record<string,unknown>[] {
  const {lines,inventories,...base}=row;
  if(Array.isArray(lines))return lines.map((line,i)=>({...base,line_number:i+1,...Object.fromEntries(Object.entries(line).map(([k,v])=>['line_'+k,v]))}));
  if(Array.isArray(inventories))return inventories.map((line,i)=>({...base,inventory_number:i+1,...Object.fromEntries(Object.entries(line).map(([k,v])=>['inventory_'+k,v]))}));
  return [base];
}
/** Prefix untrusted spreadsheet formula text, including text hidden behind whitespace. */
export function kvCsvCell(v:unknown):string {
  let s=v==null?'':String(v);if(typeof v==='string'&&/^[\s]*[=+@-]/.test(s))s="'"+s;
  return '"'+s.replace(/"/g,'""')+'"';
}
export function kvCsv(rows:Record<string,unknown>[]):string {
  const flat=rows.flatMap(kvFlatten);const columns=[...new Set(flat.flatMap(Object.keys))];
  return '\uFEFF'+[columns.map(kvCsvCell).join(','),...flat.map(r=>columns.map(c=>kvCsvCell(r[c])).join(','))].join('\r\n');
}
export function kvExportColumns(kind:KvKind,financial:boolean):string[] {
  const dates=['createdDate','modifiedDate'];
  const base:Record<KvKind,string[]>={
    branches:['id','branchName',...dates],
    suppliers:['id','code','name','branchId','isActive',...dates],
    products:['id','code','name','fullName','unit','masterUnitId','conversionValue','categoryId','categoryName','isActive','allowsSale',...dates],
    inventory:['id','code','name','fullName','unit','masterUnitId','conversionValue','isActive',...dates],
    purchase_orders:['id','code','branchId','branchName','supplierId','supplierCode','supplierName','purchaseDate','status','statusValue',...dates],
    transfers:['id','code','fromBranchId','fromBranchName','toBranchId','toBranchName','dispatchedDate','receivedDate','status',...dates],
    returns:['id','code','branchId','branchName','invoiceId','customerId','customerCode','customerName','returnDate','status','statusValue',...dates],
    invoices:['id','code','branchId','branchName','customerId','customerCode','customerName','orderId','orderCode','purchaseDate','status','statusValue',...dates],
  };
  const money:Partial<Record<KvKind,string[]>>={suppliers:['debt','totalInvoiced','totalInvoicedWithoutReturn'],products:['basePrice','price','priceAfterTax'],purchase_orders:['total','totalPayment','discount','discountRatio'],returns:['returnTotal','totalPayment'],invoices:['total','totalPayment','totalTax','discount','discountAfterTax']};
  const columns=[...base[kind],...(financial?money[kind]??[]:[])];
  if(kind==='products'||kind==='inventory')return [...columns,'inventory_number',...['branchId','branchName','onHand','onhand','reserved',...(financial?['cost']:[])].map(k=>'inventory_'+k)];
  if(detailFields[kind])return [...columns,...(financial?['description']:[]),'line_number',...['id','productId','productCode','productName','unit','quantity',...(kind==='transfers'?['sendQuantity','recieveQuantity','recivedQuantity','receivedQuantity','transferredQuantity']:[]),...(financial?['price','cost','discount','subTotal','taxAmount','sendPrice','receivePrice','totalTransfer','totalReceive']:[])].map(k=>'line_'+k)];
  return columns;
}
