import {describe,it,expect} from 'vitest';
import vm from 'node:vm';
import {TemplateData,TaskQuery,scheduledOn,workDay,workInstant,ExceptionInput} from '../src/orchids-work-schema.js';
import {orchidsWorkHtml} from '../src/orchids-work-ui.js';
import {mcpResourceRequest,mcpTokenResourceMatches} from '../src/mcp-server.js';
import {memberAllowed,moderatorAllowed} from '../src/web-auth.js';
const base=TemplateData.parse({name:'Kiểm kho',standard:'Đủ số lượng',cycle:'daily'});
describe('Orchids work scheduling, UI and isolated OAuth resource',()=>{
 it('uses Vietnam midnight independent of machine timezone',()=>{expect(workDay(new Date('2026-12-10T17:00:00Z'))).toBe('2026-12-11');expect(workInstant('2026-12-11','08:00').toISOString()).toBe('2026-12-11T01:00:00.000Z');});
 it('schedules daily, weekly, monthly including leap/month ends and one-off',()=>{
  expect(scheduledOn(base,'2026-12-11','2026-12-12')).toBe(false);expect(scheduledOn(base,'2026-12-11','2026-12-10')).toBe(true);
  expect(scheduledOn({...base,cycle:'weekly',weekdays:[5]},'2026-12-11','2026-12-01')).toBe(true);
  expect(scheduledOn({...base,cycle:'weekly',weekdays:[1]},'2026-12-11','2026-12-01')).toBe(false);
  expect(scheduledOn({...base,cycle:'monthly',month_day:31},'2028-02-29','2026-01-01')).toBe(true);
  expect(scheduledOn({...base,cycle:'monthly',month_day:31},'2027-02-28','2026-01-01')).toBe(true);
  expect(scheduledOn({...base,cycle:'once'},'2026-12-11','2026-12-10')).toBe(false);
 });
 it('rejects invalid dates, deadlines, reminder order and ambiguous exceptions',()=>{
  expect(TaskQuery.safeParse({from:'2026-02-30'}).success).toBe(false);
  expect(TaskQuery.safeParse({from:'2026-12-11',to:'2026-12-01'}).success).toBe(false);
  expect(TemplateData.safeParse({...base,start_time:'19:00',due_time:'18:00'}).success).toBe(false);
  expect(TemplateData.safeParse({...base,reminder_minutes:[0,60,30,180]}).success).toBe(false);
  expect(ExceptionInput.safeParse({kind:'substitute',person_id:'bad',reason:''}).success).toBe(false);
 });
 it('compiles all standalone UI JavaScript and exposes camera, multi image and review actions',()=>{
  for(const m of orchidsWorkHtml.matchAll(/<script>([\s\S]*?)<\/script>/g))expect(()=>new vm.Script(m[1]!)).not.toThrow();
  for(const s of ['capture','multiple=true','GỬI KIỂM TRA LẠI','XÁC NHẬN ĐẠT','YÊU CẦU SỬA'])expect(orchidsWorkHtml).toContain(s);
 });
 it('never adds module read access to legacy scopes or mixes write scopes',()=>{
  const o='https://example.test';expect(mcpResourceRequest(o,o+'/mcp/orchids-work',undefined)).toEqual({path:'/mcp/orchids-work',scopes:['orchids-work:read']});
  expect(mcpResourceRequest(o,undefined,'orchids-work:read zalo:send')).toBeNull();
  expect(mcpResourceRequest(o,o+'/mcp','orchids-work:read')).toBeNull();
  expect(mcpResourceRequest(o,undefined,undefined)?.scopes).not.toContain('orchids-work:read');
  expect(mcpTokenResourceMatches(o,'/mcp/orchids-work',o+'/mcp')).toBe(false);
 });
 it('admits module routes to their own guard without opening legacy administration',()=>{
  expect(memberAllowed('POST','/v1/orchids-work/tasks/abc/actions')).toBe(true);expect(moderatorAllowed('PUT','/v1/orchids-work/settings')).toBe(true);
  expect(memberAllowed('PUT','/v1/channels/abc')).toBe(false);expect(memberAllowed('DELETE','/v1/orchids-work/evidence/abc')).toBe(false);
 });
});
