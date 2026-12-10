import { z } from 'zod';
export const WORK_RESOURCE='/mcp/orchids-work';
export const WORK_SCOPE='orchids-work:read';
export const WorkLevel=z.enum(['owner','supervisor','manager','employee']);
export const workDay=(date=new Date())=>new Date(date.getTime()+7*3600000).toISOString().slice(0,10);
export const Day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>!Number.isNaN(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s,'Ngày không hợp lệ');
export const Time=z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
export const TemplateData=z.object({
 name:z.string().trim().min(1).max(200), content:z.string().max(6000).default(''), standard:z.string().trim().min(1).max(6000),
 person_ids:z.array(z.string().uuid()).max(1000).default([]), branch_ids:z.array(z.string().uuid()).max(1000).default([]),
 titles:z.array(z.string().trim().min(1).max(120)).max(100).default([]), reviewer_id:z.string().uuid().nullable().default(null),
 cycle:z.enum(['daily','weekly','monthly','once']), weekdays:z.array(z.number().int().min(0).max(6)).default([1]),
 manual_only:z.boolean().default(false),
 source:z.object({code:z.string(),sheet:z.string(),row:z.number().int(),file_sha256:z.string(),cycle:z.string(),deadline:z.string(),evidence:z.string(),reviewer:z.string(),basis:z.string()}).optional(),
 month_day:z.number().int().min(1).max(31).default(1), start_time:Time.default('08:00'),due_time:Time.default('17:00'),
 due_day_offset:z.number().int().min(0).max(31).default(0), photo_required:z.boolean().default(false), approval_required:z.boolean().default(true),
 review_minutes:z.number().int().min(1).max(43200).default(60),
 reminder_minutes:z.array(z.number().int().min(0).max(43200)).length(4).default([0,60,120,180]),
 escalation:z.enum(['direct','supervisor']).default('direct'),weight:z.number().min(0).max(1000).default(1),
}).strict().refine(v=>v.due_day_offset>0||v.due_time>=v.start_time,'Hạn phải sau giờ bắt đầu')
 .refine(v=>v.reminder_minutes.every((n,i)=>i===0||n>v.reminder_minutes[i-1]!),'Các mốc nhắc phải tăng dần')
 .refine(v=>v.cycle!=='weekly'||v.weekdays.length>0,'Cần chọn ngày trong tuần');
export type WorkTemplate=z.infer<typeof TemplateData>;
export const TaskQuery=z.object({from:Day.optional(),to:Day.optional(),person_id:z.string().uuid().optional(),branch_id:z.string().uuid().optional(),
 title:z.string().max(120).optional(),status:z.enum(['pending','in_progress','submitted','rework','complete','overdue','exempt']).optional(),
 late:z.enum(['true','false']).optional(),after:z.string().uuid().optional(),limit:z.coerce.number().int().min(1).max(100).default(50),
}).strict().refine(v=>!v.from||!v.to||v.from<=v.to,'Khoảng ngày không hợp lệ');
export function scheduledOn(t:WorkTemplate,date:string,effective:string){
 if(date<effective)return false;
 const d=new Date(date+'T00:00:00Z');
 if(t.cycle==='once')return date===effective;
 if(t.cycle==='daily')return true;
 if(t.cycle==='weekly')return t.weekdays.includes(d.getUTCDay());
 // A schedule for the 31st runs on the last day of shorter months.
 const last=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();
 return d.getUTCDate()===Math.min(t.month_day,last);
}
export function workInstant(day:string,time:string,offset=0){return new Date(Date.parse(day+'T'+time+':00+07:00')+offset*86400000);}
export const PersonInput=z.object({user_id:z.string().uuid(),name:z.string().trim().min(1).max(200),level:WorkLevel,
 manager_id:z.string().uuid().nullable().default(null),zalo_uid:z.string().regex(/^\d{1,30}$|^$/).default(''),active:z.boolean().default(true),
 mcp_read:z.boolean().default(false),assignments:z.array(z.object({branch_id:z.string().uuid(),title:z.string().trim().min(1).max(120)}).strict()).max(200).default([])}).strict();
export const ExceptionInput=z.object({person_id:z.string().uuid(),branch_id:z.string().uuid().nullable().default(null),from_date:Day,to_date:Day,
 kind:z.enum(['off','leave','substitute','shift']),substitute_id:z.string().uuid().nullable().default(null),start_time:Time.nullable().default(null),due_time:Time.nullable().default(null),reason:z.string().trim().min(1).max(2000)})
 .strict().refine(v=>v.to_date>=v.from_date).refine(v=>v.kind!=='substitute'||!!v.substitute_id).refine(v=>v.kind!=='shift'||!!v.start_time&&!!v.due_time&&v.due_time>=v.start_time);
