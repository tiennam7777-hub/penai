import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import type { Db } from "@penai/db";
import { ORCHID_SALES_AGENT_ID, ORCHID_SALES_CHANNEL_IDS } from "../src/orchid-staff-delegation.js";
import { channelHandlers } from "../src/channels-runtime.js";
import { delegateOrchidStaffPromise, inboxHooks, sendInbox } from "../src/inbox.js";

const fake = vi.hoisted(()=>({ history:vi.fn(), thread:vi.fn(), channel:vi.fn() }));
vi.mock("@penai/db",async importOriginal=>({
  ...await importOriginal<typeof import("@penai/db")>(),
  getChannelById:fake.channel, getInboxThread:fake.thread, listInboxMessages:fake.history,
}));
const ctx={workspaceId:"synthetic",userId:"staff",role:"operator" as const};
const db={} as Db;
const id=Array.from(ORCHID_SALES_CHANNEL_IDS)[0]!;
const channel={id,kind:"zalo_personal",workspaceId:ctx.workspaceId,config:{},agentId:ORCHID_SALES_AGENT_ID};
const sendManual=vi.fn(),handler=vi.fn();
let root:string,folder:string;
const promise={id:"msg1",source:"app",direction:"out",text:"A gui màu hoa đang có",sentAt:"2026-12-28T11:31:27Z"};
const run=(thread:string)=>delegateOrchidStaffPromise(db,ctx,root,id,thread);
beforeEach(async()=>{
  vi.resetAllMocks();
  root=await mkdtemp(join(tmpdir(),"penai-ld-test-"));
  folder=join(root,ctx.workspaceId,"shared","hinh-hoa-dang-co-42dbp");
  await mkdir(folder,{recursive:true});
  fake.channel.mockResolvedValue(channel);
  fake.thread.mockResolvedValue({kind:"group",name:"Nhóm thử"});
  fake.history.mockResolvedValue([promise]);
  sendManual.mockResolvedValue(["mock-photo-id"]);
  channelHandlers.set(id,{workspaceId:ctx.workspaceId,handler,channel:{kind:channel.kind,isConnected:()=>true,sendManual} as never});
});
afterEach(async()=>{
  channelHandlers.delete(id);
  if(root.startsWith(join(tmpdir(),"penai-ld-test-"))) await rm(root,{force:true,recursive:true});
});
describe("synthetic Hot group handoff",()=>{
  it("phone sends the current unique images to the exact group and suppresses a second command",async()=>{
    for(const file of ["one.jpg","duplicate.jpg","ignored.json"]) await writeFile(join(folder,file),"fake-image");
    await writeFile(join(folder,"two.png"),"second");
    const hook=inboxHooks(db,channel,root);
    await hook.onSelfCommand!("8001","-ld","group",Date.parse("2026-12-28T11:31:30Z"));
    expect(sendManual).toHaveBeenCalledTimes(1);
    expect(sendManual.mock.calls[0]![0]).toMatchObject({peerKind:"group",threadId:"8001",source:"agent"});
    expect(sendManual.mock.calls[0]![0].filePaths).toHaveLength(2);
    expect(handler).not.toHaveBeenCalled();
    await expect(run("8001")).rejects.toThrow("đã thực hiện");
    expect(sendManual).toHaveBeenCalledTimes(1);
  });
  it("web reads the current directory again, not a prior album",async()=>{
    await expect(run("8002")).rejects.toThrow("Chưa có ảnh");
    await writeFile(join(folder,"fresh.jpg"),"new");
    await run("8002");
    expect(sendManual).toHaveBeenCalledWith({peerKind:"group",threadId:"8002",source:"agent",filePaths:[join(folder,"fresh.jpg")]});
  });
  it("stops if the customer interjects during preparation",async()=>{
    await writeFile(join(folder,"a.jpg"),"one");
    fake.history.mockResolvedValueOnce([promise]).mockResolvedValueOnce([promise,{source:"zalo",direction:"in",text:"Thôi"}]);
    await expect(run("8003")).rejects.toThrow("tin mới");
    expect(sendManual).not.toHaveBeenCalled();
  });
  it("checks phone destination kind and time and never sends a raw command",async()=>{
    await expect(delegateOrchidStaffPromise(db,ctx,root,id,"8004",undefined,{peerKind:"direct",sentAt:Date.now()})).rejects.toThrow();
    await expect(delegateOrchidStaffPromise(db,ctx,root,id,"8004",undefined,{peerKind:"group",sentAt:1})).rejects.toThrow("tin mới");
    await expect(sendInbox(root,{channelId:id,workspaceId:ctx.workspaceId,threadId:"8004",peerKind:"group",source:"agent",text:"-ld"})).rejects.toThrow("Lệnh nội bộ");
    expect(sendManual).not.toHaveBeenCalled();
  });
  it("preserves group session and destination for a different delegated task",async()=>{
    fake.history.mockResolvedValue([{...promise,text:"Anh kiểm tra giá cho em"}]);
    handler.mockResolvedValue({kind:"reply",text:"Kết quả giả"});
    await run("8005");
    expect(handler.mock.calls[0]![0]).toMatchObject({chatKey:"group:8005",peerKind:"group"});
    expect(sendManual).toHaveBeenCalledWith({threadId:"8005",peerKind:"group",source:"agent",text:"Kết quả giả"});
  });
  it("keeps private chat routing and blocks replay after an interrupted upload",async()=>{
    fake.thread.mockResolvedValue({kind:"direct"});
    await writeFile(join(folder,"a.jpg"),"one");
    sendManual.mockRejectedValueOnce(new Error("interrupted"));
    await expect(run("8006")).rejects.toThrow("interrupted");
    await expect(run("8006")).rejects.toThrow("đã thực hiện");
    expect(sendManual.mock.calls[0]![0].peerKind).toBe("direct");
    expect(sendManual).toHaveBeenCalledTimes(1);
  });
});
