import { z } from 'zod';
export const DM_GROUP='Đặt Hoa DLOG - Orchids World';
export const DM_BUDGET=4500000;
const short=z.string().trim().min(1).max(300);
const amount=z.number().int().min(0).max(100000000000);
const url=z.url().refine(s=>new URL(s).protocol==='https:','Cần đường dẫn HTTPS');
export function radarUrl(s:string){
 const u=new URL(s);u.hash='';u.search='';u.hostname=u.hostname.toLowerCase().replace(/^www\./,'');
 if(!(['facebook.com','m.facebook.com','zalo.me'].includes(u.hostname)))throw new Error('DLOG_GROUP_URL_INVALID');
 if(u.hostname==='m.facebook.com')u.hostname='facebook.com';
 if(u.hostname==='facebook.com'&&!/^\/groups\/[^/]+\/?$/.test(u.pathname))throw new Error('DLOG_GROUP_URL_INVALID');
 if(u.hostname==='zalo.me'&&!/^\/g\/[^/]+\/?$/.test(u.pathname))throw new Error('DLOG_GROUP_URL_INVALID');
 u.pathname=u.pathname.replace(/\/$/,'');return u.toString();
}
export const DmData={
 asset:z.object({title:short,media_id:z.uuid(),clearance:z.enum(['internal','public']).default('internal'),permission_evidence:z.string().max(2000).default(''),source:z.string().max(500),color:z.string().max(120).default(''),quantity:z.number().int().min(0).nullable().default(null),shipping_date:z.string().max(100).default('')}).strict().refine(d=>d.clearance!=='public'||d.permission_evidence.trim().length>0,'Cần bằng chứng cho phép công khai'),
 radar:z.object({name:short,url:url.transform(radarUrl),region:short,members:z.number().int().min(0).nullable().default(null),rules:z.string().max(6000).default(''),activity:z.enum(['unknown','low','medium','high']).default('unknown'),posting:z.enum(['unknown','forbidden','manual']).default('unknown'),verified_on:z.iso.date().nullable().default(null),evidence:z.string().max(2000).default('')}).strict().refine(d=>!d.verified_on||d.evidence.trim().length>0,'Cần bằng chứng xác minh'),
 lead:z.object({name:short,contact:z.string().max(300),source:short,region:z.string().max(300).default(''),stage:z.enum(['new','qualified','handed_to_duy','ordered','lost']).default('new'),quantity:z.number().int().min(0).default(0),revenue:amount.default(0),note:z.string().max(3000).default('')}).strict(),
 post:z.object({title:short,text:z.string().trim().min(1).max(10000),channel:short,assets:z.array(z.uuid()).max(20).default([]),due_at:z.iso.datetime({offset:true}),mode:z.enum(['fanpage','group_manual']),public_info_confirmed:z.boolean().default(false),private_note:z.string().max(3000).default('')}).strict(),
 ad:z.object({title:short,month:z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),amount:amount.refine(n=>n<=DM_BUDGET),channel:short,private_note:z.string().max(3000).default('')}).strict(),
};
export type DmKind=keyof typeof DmData;
export function dmParse(kind:DmKind,data:unknown){return DmData[kind].parse(data) as Record<string,unknown>;}
export function dmNext(status:string,action:string){
 if(action==='edit'&&!['published','unknown'].includes(status))return 'draft';
 if(action==='approve'&&status==='draft')return 'approved';
 if(action==='skip'&&['draft','approved','manual','failed'].includes(status))return 'skipped';
 if(action==='manual'&&status==='approved')return 'manual';
 if(action==='published'&&status==='manual')return 'published';
 if(['failed','unknown'].includes(action)&&status==='manual')return action;
 throw new Error('DLOG_INVALID_TRANSITION');
}
