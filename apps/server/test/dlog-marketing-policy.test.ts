import { Script } from 'node:vm';
import { describe,it,expect } from 'vitest';
import { dmParse,dmNext,radarUrl } from '../src/dlog-marketing-policy.js';
import { dlogMarketingHtml } from '../src/dlog-marketing-ui.js';
describe('DLOG pilot policy',()=>{
 it('normalizes group URLs and rejects unrelated destinations',()=>{
  expect(radarUrl('https://www.facebook.com/groups/123/?ref=share#x')).toBe(radarUrl('https://m.facebook.com/groups/123'));
  expect(()=>radarUrl('https://evil.test/groups/123')).toThrow();
  expect(()=>radarUrl('https://facebook.com/profile.php?id=1')).toThrow();
 });
 it('requires evidence before marking media public',()=>{
  expect(()=>dmParse('asset',{title:'Ảnh',source:'Anh Duy',media_id:'11111111-1111-4111-8111-111111111111',clearance:'public'})).toThrow();
 });
 it('requires explicit verification evidence for radar',()=>{
  expect(()=>dmParse('radar',{name:'Nhóm',url:'https://facebook.com/groups/123',region:'Toàn quốc',verified_on:'2026-12-27'})).toThrow();
 });
 it('rejects overbudget and malformed monthly ad proposals',()=>{
  for(const d of [{month:'2027-01',amount:4500001},{month:'2027-13',amount:1}])expect(()=>dmParse('ad',{title:'Tết',channel:'DLOG',...d})).toThrow();
 });
 it('does not allow publishing from draft or retrying unknown outcomes',()=>{
  expect(()=>dmNext('draft','published')).toThrow();expect(()=>dmNext('unknown','manual')).toThrow();expect(()=>dmNext('unknown','edit')).toThrow();
  expect(dmNext('approved','edit')).toBe('draft');expect(dmNext('approved','manual')).toBe('manual');
 });
 it('requires an exact channel and timezone for content',()=>{
  expect(()=>dmParse('post',{title:'Bài',text:'Lan đẹp',channel:'',due_at:'2027-01-01T08:00',mode:'fanpage'})).toThrow();
 });
 it('mobile UI scripts parse',()=>{
  for(const m of dlogMarketingHtml.matchAll(/<script>([\s\S]*?)<\/script>/g))expect(()=>new Script(m[1]!)).not.toThrow();
 });
});
