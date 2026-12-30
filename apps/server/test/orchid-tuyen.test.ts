import { describe, expect, it } from "vitest";
import { orchidConversation, orchidReplyStyle, orchidDecorOrder } from "../src/orchid-order-reply.js";
import { orchidFollowItem } from "../src/orchid-followup.js";
import { explicitOrchidOrderCommitment } from "../src/orchid-order-dispatch.js";
const now = new Date("2026-12-30T19:02:39+07:00");
const row = (text:string,source="agent") => ({direction:"out",source,text,sentAt:now});
const style = orchidReplyStyle("em","anh");
const old = row("Đơn chưa được xác nhận tiếp nhận thành công; em liên hệ nhân viên 0938699916 để kiểm tra giúp anh nhé.");
const turn = (input:string,...rows:ReturnType<typeof row>[]) => orchidConversation(input,style,rows,now);
describe("Thanh Tuyền • fake Inbox",()=>{
  it("keeps the order and decoration, then acknowledges board text separately",()=>{
    const order = "Dạ vậy làm e chậu vậy nha. Trang trí nhìn đầy đặn cho e nha";
    expect(orchidDecorOrder(order)).toBe(true);
    expect(explicitOrchidOrderCommitment(order,[{contentType:"photo"} as never])).toBe(true);
    expect(orchidFollowItem(order,"fake1",now)?.kind).toBe("order");
    const board = "Nội dung:\nCông ty mẫu\nChúc mừng sinh nhật";
    expect(orchidFollowItem(board,"fake2",now)?.kind).toBe("note");
    expect(turn(board).quick).toBe("Dạ em, anh nhận nội dung bảng chữ rồi ạ.");
    expect(turn("Nội dung: đổi giờ giao được không?").quick).toBeNull();
  });
  it("repairs a legacy redirect and answers objections without another check or call",()=>{
    const first = turn("?",old).quick!;
    expect(first).toContain("Xin lỗi");
    expect(first).not.toContain("0938");
    for(const text of ["Ủa giờ phải gọi đt nữa hả","Ủa giờ phải gọi điện thoại nữa hả?"]) {
      expect(turn(text,old,row(first)).quick).toBe("Không cần gọi đâu em, anh xin lỗi nha.");
      expect(turn(text,old,row("Ý anh là em liên hệ 0938699916 nhé")).quick).toContain("Không cần gọi");
    }
  });
  it("filters old replies, paraphrases, spaced numbers and promises",()=>{
    for (const text of [old.text,"Em gọi 0938 699 916 nhé","Liên hệ nhân viên giúp anh","Ok em, 8h sáng mai nhé."])
      expect(turn("8h sáng mai").guard(text,true)).not.toBe(text);
    expect(turn("?",row(style.check)).guard("Anh xem lại cho em nha",true)).not.toMatch(/xem lại|kiểm tra/);
    expect(turn("Cho em xin số hotline").guard("0938699916",true)).toBe("0938699916");
  });
  it("resets after staff reply, stale context and unrelated questions",()=>{
    expect(turn("?",old,row("Ok e","app")).quick).toBeNull();
    expect(turn("?",{...old,sentAt:new Date(+now-3600000)}).quick).toBeNull();
    expect(turn("?",row("Hiện đã hết giờ làm việc, liên hệ 0938699916")).quick).toBeNull();
    expect(turn("Giá bao nhiêu?",old).quick).toBeNull();
  });
});
