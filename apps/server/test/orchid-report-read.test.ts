import { mkdtemp,writeFile,mkdir,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { describe,it,expect,vi,beforeEach } from 'vitest';
import { WebStandardStreamableHTTPServerTransport } from '@penai/mcp';
import type { Db,ReportSource,ReportCollection } from '@penai/db';
import type { McpPrincipal } from '../src/mcp-server.js';
const mocks=vi.hoisted(()=>({sources:vi.fn(),page:vi.fn(),connected:true}));
vi.mock('@penai/db',()=>({orchidReportSources:mocks.sources,orchidReportPage:mocks.page}));
vi.mock('../src/inbox.js',()=>({inboxRuntimeFor:()=>({isConnected:()=>mocks.connected}),sniffImage:(b:Buffer)=>b.subarray(1,4).toString()==='PNG'?{mime:'image/png'}:null}));
import { buildOrchidReportMcpServer,reportRange,reportCursorEncode,reportCursorDecode,reportLocalImage,REPORT_SCOPE,DLOG_REPORT_SCOPE } from '../src/orchid-report-read.js';

const source:ReportSource={collection:'orchids',group_key:'work',channel_id:'c',thread_id:'123',expected_name:'Bao Cao Cong Viec HCM',allow_media:true,valid:true,oldest_at:null,latest_at:null};
const principal={ctx:{workspaceId:'w',userId:'u',role:'ws_admin'},grant:{id:'g'},scopes:[REPORT_SCOPE]} as McpPrincipal;
const message=(id:string)=>({id,msg_id:'z'+id,sender_id:'person',sender_name:'Employee',sent_at:'2026-12-07T17:00:00Z',content_type:'text',text:'Bccv',media:null,meta:null});
async function rpc(method:string,params:unknown={},p=principal,collection:ReportCollection='orchids') {
  const server=buildOrchidReportMcpServer({} as Db,p,'.',collection);
  const transport=new WebStandardStreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
  await server.connect(transport);
  try {
    const r=await transport.handleRequest(new Request('https://test/mcp/orchid-reports',{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}));
    return (await r.json() as {result:any}).result;
  }finally{await transport.close();await server.close();}
}
const call=(args:unknown,p=principal)=>rpc('tools/call',{name:'orchid_report_messages',arguments:args},p);
beforeEach(()=>{mocks.connected=true;mocks.sources.mockReset().mockResolvedValue([source]);mocks.page.mockReset().mockResolvedValue({snapshot:'9',total:1,rows:[message('1')]});});

describe('scoped report MCP',()=>{
  it('separates the two collection schemas, permissions, and unresolved sources',async()=>{
    const orchids=await rpc('tools/list');expect(orchids.tools[1].inputSchema.properties.group.enum).toEqual(['work','five_minute','attendance','transfers','hanoi_work','issues','receiving']);
    const p={...principal,scopes:[DLOG_REPORT_SCOPE]};
    const dlog=await rpc('tools/list',{},p,'dlog');expect(dlog.tools.map((t:any)=>t.name)).toEqual(['dlog_report_sources','dlog_report_messages','dlog_report_image']);
    expect(dlog.tools[1].inputSchema.properties.group.enum).toEqual(['work','five_minute','damaged_plants','attendance','issues']);
    mocks.sources.mockResolvedValue([{...source,collection:'dlog',channel_id:null,thread_id:null,valid:false}]);
    const pending=await rpc('tools/call',{name:'dlog_report_messages',arguments:{group:'work',from:'2026-12-07',to:'2026-12-07'}},p,'dlog');
    expect(pending.structuredContent.error.code).toBe('SOURCE_NOT_CONFIGURED');expect(mocks.page).not.toHaveBeenCalled();
    const list=await rpc('tools/call',{name:'dlog_report_sources',arguments:{}},p,'dlog');expect(list.structuredContent.sources[0].status).toBe('SOURCE_NOT_CONFIGURED');
    expect((await rpc('tools/call',{name:'dlog_report_sources',arguments:{}},principal,'dlog')).structuredContent.error.code).toBe('INSUFFICIENT_SCOPE');
  });
  it('exports exactly three read-only tools and refuses arbitrary groups before reading',async()=>{
    const list=await rpc('tools/list');expect(list.tools.map((t:any)=>t.name)).toEqual(['orchid_report_sources','orchid_report_messages','orchid_report_image']);
    expect(list.tools.every((t:any)=>t.annotations.readOnlyHint&&!t.annotations.destructiveHint)).toBe(true);
    const r=await call({group:'other',from:'2026-12-07',to:'2026-12-07'});expect(r.isError).toBe(true);expect(mocks.page).not.toHaveBeenCalled();
  });
  it('requires an explicit receiving pin and never exposes it to DLOG',async()=>{
    const args={group:'receiving',from:'2026-12-08',to:'2026-12-08'};
    expect((await call(args)).structuredContent.error.code).toBe('GROUP_NOT_ALLOWED');expect(mocks.page).not.toHaveBeenCalled();
    mocks.sources.mockResolvedValue([{...source,group_key:'receiving',thread_id:'456',expected_name:'Nhan hang - lay hang - lay hoa'}]);
    expect((await call(args)).structuredContent.group_id).toBe('456');
    mocks.page.mockClear();
    const dlog=await rpc('tools/call',{name:'dlog_report_messages',arguments:args},{...principal,scopes:[DLOG_REPORT_SCOPE]},'dlog');
    expect(dlog.isError).toBe(true);expect(mocks.page).not.toHaveBeenCalled();
  });
  it('separates missing permission, changed source and disconnected listener from empty archive',async()=>{
    const args={group:'work',from:'2026-12-07',to:'2026-12-07'};
    expect((await call(args,{...principal,scopes:[]})).structuredContent.error.code).toBe('INSUFFICIENT_SCOPE');
    mocks.sources.mockResolvedValue([]);expect((await call(args)).structuredContent.error.code).toBe('REPORT_ACCESS_DENIED');
    mocks.sources.mockResolvedValue([{...source,valid:false}]);expect((await call(args)).structuredContent.error.code).toBe('SOURCE_UNAVAILABLE_OR_CHANGED');
    mocks.sources.mockResolvedValue([source]);mocks.connected=false;expect((await call(args)).structuredContent.error.code).toBe('ZALO_NOT_CONNECTED');
    expect(mocks.page).not.toHaveBeenCalled();mocks.connected=true;mocks.page.mockResolvedValue({snapshot:'0',total:0,rows:[]});
    const empty=(await call(args)).structuredContent;expect(empty.status).toBe('NO_MESSAGES_STORED');expect(empty.report_status).toBe('UNVERIFIED');expect(empty.source_complete).toBe(false);
  });
  it('paginates at a stable watermark, binds cursor to scope, and completes on the exact final page',async()=>{
    const args={group:'work',from:'2026-12-07',to:'2026-12-07',limit:1};
    mocks.page.mockResolvedValueOnce({snapshot:'9',total:2,rows:[message('1'),message('2')]}).mockResolvedValueOnce({snapshot:'9',total:2,rows:[message('2')]});
    const first=(await call(args)).structuredContent;expect(first.archive_complete).toBe(false);expect(first.messages[0].sent_at_vietnam).toBe('2026-12-08T00:00:00.000+07:00');
    // A new inbound timestamp must not invalidate a cursor bound to unchanged permissions.
    mocks.sources.mockResolvedValue([{...source,latest_at:'2026-12-09T00:00:00Z'}]);
    const last=(await call({...args,cursor:first.next_cursor})).structuredContent;
    expect(last.archive_complete).toBe(true);expect(last.next_cursor).toBeNull();
    expect(mocks.page.mock.calls[1]![2]).toMatchObject({snapshot:'9',after:'1'});
    expect((await call({...args,to:'2026-12-08',cursor:first.next_cursor})).structuredContent.error.code).toBe('CURSOR_INVALID_RESTART_QUERY');
  });
  it('does not expose media when permission is off and reports DB errors as errors',async()=>{
    mocks.sources.mockResolvedValue([{...source,allow_media:false}]);mocks.page.mockResolvedValue({snapshot:'1',total:1,rows:[{...message('1'),media:{url:'https://cdn.test/photo',localPath:'private.png'}}]});
    const r=(await call({group:'work',from:'2026-12-07',to:'2026-12-07'})).structuredContent;
    expect(r.messages[0].attachment).toEqual({status:'MEDIA_NOT_ALLOWED'});expect(JSON.stringify(r)).not.toContain('private.png');
    mocks.page.mockRejectedValue(new Error('connection refused with private detail'));
    const e=await call({group:'work',from:'2026-12-07',to:'2026-12-07'});expect(e.isError).toBe(true);expect(e.structuredContent.error.code).toBe('REPORT_READ_FAILED');expect(JSON.stringify(e)).not.toContain('private detail');
  });
});
describe('Vietnam dates, cursors and local images',()=>{
  it('includes whole Vietnam date, accepts precise bounds and rejects impossible dates/times',()=>{
    expect(reportRange('2026-12-07','2026-12-07')).toEqual({from:'2026-12-06T17:00:00.000Z',to:'2026-12-07T17:00:00.000Z'});
    expect(reportRange('2026-12-07T08:00','2026-12-07T09:30+07:00')).toEqual({from:'2026-12-07T01:00:00.000Z',to:'2026-12-07T02:30:00.000Z'});
    for(const bad of ['2026-02-30','2026-13-01','2026-12-07T24:00','2026-12-07T24:00Z','2026-12-07T08:00+08:00'])expect(()=>reportRange(bad,'2026-12-08')).toThrow();
    expect(()=>reportRange('2026-12-08','2026-12-07T09:00')).toThrow('INVALID_DATE_RANGE');
  });
  it('rejects modified or cross-query cursors',()=>{
    const c=reportCursorEncode({binding:'scope1',after:'1',snapshot:'9'});expect(reportCursorDecode(c,'scope1')).toEqual({after:'1',snapshot:'9'});
    expect(()=>reportCursorDecode(c,'scope2')).toThrow();expect(()=>reportCursorDecode(c.slice(0,-3)+'xxx','scope1')).toThrow();
  });
  it('serves archived image bytes and refuses traversal or missing files',async()=>{
    const dir=await mkdtemp(join(tmpdir(),'report-image-'));await mkdir(join(dir,'w'));await writeFile(join(dir,'w','photo.png'),Buffer.from([137,80,78,71,13]));await writeFile(join(dir,'outside.png'),Buffer.from([137,80,78,71,13]));
    try{expect((await reportLocalImage(dir,'w','photo.png')).mimeType).toBe('image/png');await expect(reportLocalImage(dir,'w','../outside.png')).rejects.toThrow('IMAGE_PATH_DENIED');await expect(reportLocalImage(dir,'w','missing.png')).rejects.toThrow('IMAGE_NOT_ARCHIVED');}
    finally{await rm(dir,{recursive:true,force:true});}
  });
});
