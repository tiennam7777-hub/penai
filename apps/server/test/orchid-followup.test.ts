import { describe,expect,it } from "vitest";
import { orchidFollowItem,requestedOrchidTime } from "../src/orchid-followup.js";
import { ORCHID_FOLLOWUP_UI } from "../src/orchid-followup-ui.js";

describe("Inbox follow-up",()=>{
  const now=new Date("2026-12-31T17:03:00Z"); // 00:03 on Jan 1 in Vietnam
  it.each(["Đặt một đơn giống vậy và giao 9 giờ sáng mai","Em đặt giống mẫu này, giao 9h sáng mai"])("records the requested local time across midnight: %s",text=>{
    const task=orchidFollowItem(text,"z1",now);
    expect(task).toMatchObject({kind:"order",key:"z1",text});
    expect(task?.requested?.toISOString()).toBe("2027-01-02T02:00:00.000Z");
  });
  it("retains the exact approval condition for next shift even if a classifier suggests order review",()=>{
    const text="Làm xong chụp hình qua sếp em duyệt rồi hẵng giao nhé";
    expect(orchidFollowItem(text,"approval",now,"order")).toMatchObject({text,kind:"note",requested:null});
  });
  it("retains separate reminders and scheduling questions",()=>{
    expect(orchidFollowItem("Làm xong chụp e trc khi giao nhen","z2",now)?.kind).toBe("note");
    expect(orchidFollowItem("Là sáng mai giao dc ko á c","z3",now)?.kind).toBe("time");
    expect(orchidFollowItem("Em đặt giống đơn này ạ","z4",now)?.kind).toBe("order");
    expect(orchidFollowItem("Cảm ơn em","z5",now)).toBeNull();
    expect(orchidFollowItem("Dạ làm giúp em","z6",now,"order")?.kind).toBe("order");
    expect(requestedOrchidTime("Giao khoảng 9h sáng mai",now)).toBeNull();
  });
  it("does not send messages from the work queue",()=>{
    expect(ORCHID_FOLLOWUP_UI).not.toMatch(/sendManual|\/send|\/delegate/);
    expect(ORCHID_FOLLOWUP_UI).toContain("openThread(");
  });
});
