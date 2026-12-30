// In-memory relational fixture only. Does not load test DB URLs, create a pool, or contact a channel.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Db } from "../src/client.js";
import { changeOrchidFollowup, queueOrchidFollowup, linkOrchidReceipts, orchidFollowupOpen,
  usableFollowupReply, type FollowAction } from "../src/orchid-followups.js";

function fixture() {
  const memory = new DatabaseSync(":memory:");
  const ddl = readFileSync(new URL("../migrations/0062_orchid_followups.sql",import.meta.url),"utf8")
    .split("ALTER TABLE")[0]!.replace("DEFAULT gen_random_uuid()","DEFAULT (lower(hex(randomblob(16))))")
    .replace(/ REFERENCES \w+\(id\) ON DELETE (CASCADE|SET NULL)/g,"").replace("::jsonb","").replace("DEFAULT now()","DEFAULT CURRENT_TIMESTAMP");
  memory.exec(ddl);
  memory.exec("CREATE TABLE channels(id,workspace_id,config); CREATE TABLE inbox_messages(id TEXT,workspace_id,channel_id,thread_id,direction,source,msg_id,sent_at,meta,text);"+
    "CREATE TABLE kiotviet_order_drafts(id,workspace_id,source_channel_id,source_thread_id,created_at,status,kiot_order_id,kiot_order_code);"+
    "CREATE TABLE orchid_order_dispatches(id,workspace_id,source_channel_id,source_thread_id,target_thread_id,status,zalo_message_id,order_fingerprint);");
  memory.prepare("INSERT INTO channels VALUES (?,?,?)").run("hot","w",JSON.stringify({orchid_order_dispatch_group:"flowers"}));
  memory.function("now",()=>"2026-12-28T11:01:00.000Z");
  memory.function("jsonb_build_array",v=>JSON.stringify([v]));
  memory.function("strpos",(a,b)=>String(a).indexOf(String(b))+1);
  const dialect = new PgDialect();
  const db = {
    transaction: async (call: (tx:unknown)=>unknown) => call(db),
    execute(query: SQL) {
      const q=dialect.sqlToQuery(query);
      if(q.sql.includes("set_config"))return {rows:[]};
      const sql=q.sql.replace(/::uuid|::jsonb| FOR UPDATE| FOR SHARE(?: OF d)?/g,"").replace(/\$\d+/g,"?");
      const rows=memory.prepare(sql).all(...q.params.map(p=>p===null?null:p instanceof Date?p.toISOString():
        typeof p==="boolean"?Number(p):typeof p==="number"?p:String(p)));
      for(const row of rows) if ("feasible" in row) Object.assign(row,{feasible:!!row.feasible});
      return {rows};
    },
  } as unknown as Db;
  return {db,memory};
}
const ctx={workspaceId:"w",userId:"staff",role:"operator" as const};
const item={key:"z1",text:"Đặt giống mẫu này, giao 9 giờ sáng mai",received:new Date("2026-12-28T11:00Z"),
  requested:new Date("2026-12-29T02:00Z"),kind:"order" as const};

describe("isolated follow-up repository / synthetic messages",()=>{
  it("requires an owner, checks, exact paired receipts, then a real staff reply in the right thread",async()=>{
    const {db,memory:m}=fixture();
    const id=await queueOrchidFollowup(db,ctx,"hot","customer",item);
    expect(await queueOrchidFollowup(db,ctx,"hot","customer",item)).toBe(id);
    const change=(revision:number,action:FollowAction["action"],extra:Partial<FollowAction>={})=>
      changeOrchidFollowup(db,ctx,"hot",{id,revision,action,...extra});
    expect(await change(0,"claim")).toBeNull();
    expect(await change(0,"claim")).toBeTruthy();
    expect(await changeOrchidFollowup(db,{...ctx,userId:"other"},"hot",{id,revision:1,action:"check"})).toBeTruthy();
    expect(await change(1,"check",{sample:"6 cành trắng"})).toBeTruthy();
    expect(await change(1,"check",{sample:"6 cành trắng",time:"Đã hỏi giao nhận 09:00",feasible:true})).toBeNull();
    const code="DH01";
    expect(await change(2,"handled",{reply:"7"})).toBeTruthy();
    expect(await change(2,"confirmed",{reply:"7",code})).toBeTruthy();
    expect(await change(2,"verify",{code})).toBeTruthy();
    m.exec("INSERT INTO kiotviet_order_drafts VALUES('k','w','hot','customer','2026-12-28T11:01:00.000Z','sent',9,'DH01')");
    await linkOrchidReceipts(db,ctx,id,"p","k");
    expect(await change(2,"verify",{code})).toBeTruthy();
    m.exec("INSERT INTO orchid_order_dispatches VALUES('p','w','hot','customer','flowers','failed','g1','order-session:fake')");
    expect(await change(2,"verify",{code})).toBeTruthy();
    m.exec("UPDATE orchid_order_dispatches SET status='sent'");
    expect(await change(2,"verify",{code:"DH99"})).toBeTruthy();
    expect(await change(2,"verify",{code})).toBeNull();
    const finish=()=>change(3,"confirmed",{reply:"7",code});
    expect(await finish()).toBeTruthy();
    m.exec("INSERT INTO inbox_messages VALUES('7','w','hot','other','out','web','m7','2026-12-28T11:02:00.000Z','{}','Dạ em xác nhận đơn giao 9 giờ sáng mai ạ')");
    expect(await finish()).toBeTruthy();
    m.exec("UPDATE inbox_messages SET thread_id='customer',source='agent'");
    expect(await finish()).toBeTruthy();
    m.exec("UPDATE inbox_messages SET source='app',meta='{\"removed\":\"recalled\"}'");
    expect(await finish()).toBeTruthy();
    m.exec("UPDATE inbox_messages SET meta='{}',sent_at='2026-12-28T11:00:30.000Z'");
    expect(await finish()).toBeTruthy();
    m.exec("UPDATE inbox_messages SET sent_at='2026-12-28T11:02:00.000Z'; UPDATE kiotviet_order_drafts SET status='failed'");
    expect(await finish()).toBeTruthy();
    expect(await orchidFollowupOpen(db,ctx,"hot","customer")).toBe(true);
    m.exec("UPDATE kiotviet_order_drafts SET status='sent'");
    expect(await finish()).toBeNull();
    expect(await orchidFollowupOpen(db,ctx,"hot","customer")).toBe(false);
    expect(await finish()).toBeTruthy();
    expect(m.prepare("SELECT outcome,final_code FROM orchid_followups").get()).toMatchObject({outcome:"confirmed",final_code:"DH01"});
    m.close();
  });
  it("allows a staff recovery only for the configured group and exact handoff + order code",async()=>{
    const {db,memory:m}=fixture();
    const id=await queueOrchidFollowup(db,ctx,"hot","customer",item);
    const change=(revision:number,action:FollowAction["action"],extra:Partial<FollowAction>={})=>
      changeOrchidFollowup(db,ctx,"hot",{id,revision,action,...extra});
    expect(await change(0,"claim")).toBeNull();
    expect(await change(1,"check",{sample:"Đủ 6 cành",time:"Chưa rõ",feasible:false})).toBeNull();
    expect(await change(2,"verify",{code:"DH01"})).toBeTruthy();
    expect(await change(2,"check",{sample:"Đủ 6 cành",time:"Giao nhận xác nhận 09h",feasible:true})).toBeNull();
    m.exec("INSERT INTO kiotviet_order_drafts VALUES('k','w','hot','customer','2026-12-28T11:01:00.000Z','sent',9,'DH01')");
    m.prepare("INSERT INTO inbox_messages VALUES('8','w','hot','wrong','out','web','m8','2026-12-28T11:02:00.000Z','{}',?)").run("[BG "+id+" DH01]");
    expect(await change(3,"verify",{code:"DH01"})).toBeTruthy();
    m.exec("UPDATE inbox_messages SET thread_id='flowers', text='[BG wrong DH01]'");
    expect(await change(3,"verify",{code:"DH01"})).toBeTruthy();
    m.prepare("UPDATE inbox_messages SET text=?").run("[BG "+id+" DH01]");
    expect(await change(3,"verify",{code:"DH01"})).toBeNull();
    expect(await change(4,"check",{sample:"Mẫu mới",time:"Phải xác nhận lại"})).toBeNull();
    expect(await change(5,"confirmed",{code:"DH01",reply:"8"})).toBeTruthy();
    m.close();
  });
  it("keeps a declined order open until the customer was told and the reason recorded",async()=>{
    const {db,memory:m}=fixture();
    const id=await queueOrchidFollowup(db,ctx,"hot","customer",item);
    const change=(revision:number,action:FollowAction["action"],extra:Partial<FollowAction>={})=>
      changeOrchidFollowup(db,ctx,"hot",{id,revision,action,...extra});
    expect(await change(0,"claim")).toBeNull();
    expect(await change(1,"release")).toBeNull();
    expect(await change(2,"claim")).toBeNull();
    expect(await change(3,"check",{sample:"Hết màu",time:"Không kịp 9h"})).toBeNull();
    expect(await change(4,"declined",{reply:"7",reason:"Hết màu"})).toBeTruthy();
    m.exec("INSERT INTO inbox_messages VALUES('7','w','hot','customer','out','app','m7','2026-12-28T11:02:00.000Z','{}','Dạ chị, màu này bên em đã hết rồi ạ')");
    expect(await change(4,"declined",{reply:"7"})).toBeTruthy();
    expect(await change(4,"declined",{reply:"7",reason:"Hết màu"})).toBeNull();
    expect(m.prepare("SELECT outcome FROM orchid_followups").get()).toMatchObject({outcome:"declined"});
    m.close();
  });
  it.each(["Dạ chị","Dạ chị ạ.","Dạ để em kiểm tra mẫu cho chị nha.","Chưa giao được chị ạ","Cảm ơn chị nhé"])
    ("rejects non-confirmation %s",text=>expect(usableFollowupReply(text,true)).toBe(false));
});
