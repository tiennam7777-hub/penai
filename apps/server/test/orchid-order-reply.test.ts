import { describe, expect, it } from "vitest";
import { orchidCustomerPrompt, orchidInternalReply, orchidRepeatRequest,
  orchidReplyStyle, orchidReviewText, orchidSimpleNote } from "../src/orchid-order-reply.js";
import { explicitOrchidOrderCommitment, parseOrchidOrderDecision } from "../src/orchid-order-dispatch.js";
import type { InboxMessageRow } from "@penai/db";

const style = orchidReplyStyle("Chị Kha", "em");
describe("Orchids customer replies", () => {
  it.each(["Làm xong chụp hình qua sếp em duyệt rồi hẵng giao nhé",
    "Làm hoa xong gửi hình qua sếp duyệt", "Làm xong gửi ảnh cho sếp chị duyệt rồi mới giao nha",
    "Cam hoa xong chup hinh gui qua sep em duyet roi hang giao nhe",
    "Chụp gửi chị duyệt trước khi giao", "Chụp hình gửi em để sếp em duyệt nhé"])("acknowledges approval instructions with the contact alias %s",text=>{
    expect(orchidSimpleNote(text)).toBe(true);
    expect(orchidReviewText(orchidReplyStyle("Chi Nguyen"),text,["số cành"])).toBe("Dạ chị");
    expect(orchidReviewText(orchidReplyStyle("Anh Nam"),text)).toBe("Dạ anh");
  });
  it.each(["Làm xong chụp e trc khi giao nhen", "Làm xong chụp ảnh trước khi giao nha",
    "Chụp hình gửi chị xem trước khi giao nhé", "Giống hôm trước lấy dáng thẳng đứng nha em, giống mẫu của công ty Thạch Anh"])("acknowledges %s", text => {
    expect(orchidSimpleNote(text)).toBe(true);
    expect(orchidReviewText(style, text, ["số cành"])).toBe("Dạ chị");
  });
  it.each(["Chụp gửi sếp duyệt rồi giao kịp 9h không?", "Đặt 8 cành gửi sếp duyệt rồi giao", "Chụp gửi sếp duyệt rồi giao, phí bao nhiêu", "Hủy đơn, khỏi gửi ảnh qua sếp duyệt",
    "Chụp ảnh trước khi giao nha, giá bao nhiêu?", "Là sáng mai giao dc ko á c",
    "Hủy đơn giúp chị", "Đặt 8 cành, chụp trước khi giao", "Dáng đứng giá sao", "Em tưởng đặt như vậy là xong rồi", "Đặt giống mẫu này được ko", "Đừng đặt giống mẫu này", "Hủy đơn đặt giống mẫu này"])("keeps %s for normal handling", text => {
    expect(orchidSimpleNote(text)).toBe(false);
    expect(orchidRepeatRequest(text)).toBe(false);
  });
  it("keeps the time as a request and keeps photo orders for review on classifier failure", () => {
    const text = "Đặt một đơn giống vậy và giao 9 giờ sáng mai";
    expect(orchidRepeatRequest(text)).toBe(true);
    expect(orchidReviewText(style, text)).toBe("Dạ để em kiểm tra mẫu và giờ giao 9 giờ sáng mai cho chị nha.");
    expect(explicitOrchidOrderCommitment("Em đặt giống đơn này ạ", [{ contentType: "photo" } as InboxMessageRow])).toBe(true);
    expect(orchidReviewText(style, "Em đặt giống đơn này ạ")).toBe("Dạ để em kiểm tra mẫu cho chị nha.");
    expect(parseOrchidOrderDecision('{"confirmed":true,"stems":6,"color":"trắng","delivery":"09:00 29/12/2026"}')).toMatchObject({kind:"ready", order:{delivery:"09:00 29/12/2026"}});
  });
  it("does not turn the receipt pair into a delivery promise", () => {
    expect(orchidCustomerPrompt("test", true)).toContain("Không nói đã nhận đơn");
  });
  it("only asks for missing details without a reference", () => {
    expect(orchidReviewText(style, "Làm giúp chị", ["số cành"])).toBe("Dạ chị, mình muốn làm mấy cành ạ?");
    expect(orchidReviewText(style, "Làm giúp chị", ["số cành"], true)).toBe("Dạ để em kiểm tra mẫu cho chị nha.");
    expect(orchidReplyStyle("Anh Nam").ack).toBe("Dạ anh");
    expect(orchidReplyStyle().ack).toBe("Dạ");
  });
  it.each(["Em chưa xác nhận chuyển đơn đến nhân viên được.", "Đơn chưa lên bill và chưa xác nhận cắm/giao hoa ạ.",
    "Dạ chị, đơn chưa được xác nhận tiếp nhận thành công, chị liên hệ nhân viên 0938699916 để kiểm tra giúp em nhé.",
    "Yêu cầu đặt hoa của chị đã được báo nhóm nhưng phiếu đơn chưa được xác nhận.",
    "Dạ, đơn chưa được xác nhận tiếp nhận thành công nên em chưa dám hẹn giờ giao."])("blocks %s", text => {
    expect(orchidInternalReply(text)).toBe(true);
  });
  it.each(["Dạ em chốt rồi chị nha", "Shop đã nhận đơn", "Em giao đúng giờ hẹn", "Đơn đã được chốt cho chị", "Dạ em sẽ giao 9 giờ sáng mai nha"])("blocks unverified commitments %s", text => {
    expect(orchidInternalReply(text, true)).toBe(true);
    expect(orchidInternalReply(text, false)).toBe(false);
  });
  it("preserves unrelated instructions", () => {
    const prompt = orchidCustomerPrompt("Giữ quy tắc VAT. Nếu hệ thống chưa xác nhận chuyển được đơn, nói rõ chưa xác nhận ghi nhận thành công và hướng khách liên hệ nhân viên 0938699916 để kiểm tra ngay.");
    expect(prompt).not.toContain("0938699916");
    expect(prompt).toContain("Giữ quy tắc VAT");
    expect(orchidInternalReply("Dạ số điện thoại cửa hàng là 0938699916.")).toBe(false);
  });
});
