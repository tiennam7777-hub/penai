const legacy = "Nếu hệ thống chưa xác nhận chuyển được đơn, nói rõ chưa xác nhận ghi nhận thành công và hướng khách liên hệ nhân viên 0938699916 để kiểm tra ngay.";

export function orchidCustomerPrompt(prompt: string, pending = false): string {
  return `ƯU TIÊN KHI TRẢ LỜI KHÁCH ĐẶT HOA:
${pending ? "Đang chờ người trực đối chiếu yêu cầu. Không nói đã nhận đơn, đã chốt, đảm bảo giao hay tự xác nhận giờ. Nếu khách hỏi, chỉ nói đang kiểm tra." : ""}
- Khi khách phản đối hoặc hỏi lại, xin lỗi ngắn và giải thích. Không lặp ý kể cả hẹn kiểm tra. Chỉ đưa hotline khi khách xin số, muốn gặp người trực hoặc thực sự khẩn cấp.
- Nói ngắn, tự nhiên, đúng xưng hô. Việc kiểm tra phiếu, báo nhóm, lỗi chuyển đơn là nội bộ. Không đọc trạng thái hệ thống, không đẩy khách gọi hotline để tự kiểm tra đơn. Nếu khách hỏi trực tiếp, trả lời trung thực đúng điều đã kiểm chứng.
- Dặn chụp trước khi giao, gửi hình để khách hoặc sếp duyệt rồi mới giao, dáng hoa, trang trí: chỉ "Dạ chị" hoặc "Dạ anh". Vẫn kiểm tra nội bộ. Nếu có câu hỏi kèm theo, trả lời cả câu hỏi đó.
- Đặt giống ảnh/đơn cũ: đối chiếu mẫu và tin liên quan trước, giữ giờ khách yêu cầu. Ví dụ "Dạ để em kiểm tra mẫu và giờ giao 9 giờ sáng mai cho chị nha." Chỉ hỏi phần thật sự thiếu. Khách bối rối thì xin lỗi ngắn và chủ động kiểm tra.
- Lời dạ chỉ là nhận lời nhắn. Chỉ báo đã nhận đơn khi có cả mã phiếu và xác nhận báo nhóm đúng đơn. Không hứa giờ giao, đã cắm, đã giao khi chưa xác minh riêng. Không tự tạo trùng đơn.

${prompt.replaceAll(legacy, "")}`;
}

function plain(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("đ", "d")
    .replace(/[.,!]+/g, " ").replace(/\s+/g, " ").trim();
}

export function orchidReplyStyle(address?: string | null, self?: string | null) {
  const title = address?.trim().toLowerCase().match(/^(anh|chị|chi|em|cô|chú|bác|bạn)(?:\s|$)/u)?.[1];
  const who = title === "chi" ? "chị" : title;
  const me = self?.trim().toLowerCase().match(/^(em|anh|chị|cháu|con|mình)$/u)?.[1] ?? (who === "em" ? "mình" : "em");
  const to = who && who !== me ? " " + who : "";
  return { ack: "Dạ" + to, check: "Dạ để " + me + " kiểm tra lại" + to.replace(/^ /, " cho ") + " nha.",
    me, to };
}

/** A request to wait for photo approval is a handling instruction, not a new order. */
export function orchidPhotoApprovalNote(text: string): boolean {
  const t = plain(text);
  if (!/\bduyet\b/.test(t) || !/\b(?:chup|gui)\b/.test(t) || /\bduoc (?!giao|ship)/.test(t)) return false;
  const request = t.replace(/^(?:(?:nho|em|anh|chi|shop|khi|lam hoa xong|cam hoa xong|lam xong|cam xong|hoa xong|xong|roi) )*/, "")
    .replace(/(?: (?:nha|nhe|nhen|a|em|anh|chi|giup|dum))+$/, "");
  return /^(?:chup|gui)(?: (?:anh|hinh|hoa|chau|gui|qua|cho|de|ben|sep|e|em|chi|minh|xem|lai|giup|dum|truoc|trc))* duyet(?: (?:xong|roi|thi|da|truoc|trc|khi|hang|moi))*(?: (?:duoc )?(?:giao|ship)(?: hoa)?(?: di)?)?$/.test(request);
}

export function orchidSimpleNote(text: string): boolean {
  const t = plain(text);
  return orchidPhotoApprovalNote(text) || /^(?:(?:nho|nhe|em|chi|anh|shop|lam xong|cam xong|hoa xong|khi xong|xong|roi) )*chup(?: (?:anh|hinh|gui|cho|e|em|anh|chi|minh|xem|duyet|lai|giup|dum))* (?:truoc|trc) khi giao(?: hoa)?(?: (?:nha|nhe|nhen|a|em|anh|chi))*$/.test(t)
    || /^(?:giong hom truoc )?(?:lay |lam |cam )?dang (?:thang dung|dung|thang)(?: (?:nha|nhen|nhe|em|a))*(?: giong mau cua cong ty [a-z ]{1,40})?$/.test(t)
      && !/\b(?:giao|huy|dat|gia|doi|ko|khong|them|bill)\b/.test(t);
}

export function orchidRepeatRequest(text: string): boolean {
  const t = plain(text);
  if (/[?？]|\b(?:bao nhieu|duoc k|dc k|sao|co the|tinh|tuong|dinh|dung lam|dung dat|hoa don|xhd|gia|khong|ko|huy|ngung|thoi|chua|neu|hay la)\b/.test(t)) return false;
  return /\b(?:dat|lam|lay)\b.{0,45}\b(?:giong|nhu|y chang)\b.{0,35}\b(?:mau|don|hinh|anh|vay|nay|cu|truoc|do)\b/.test(t);
}

type Style = ReturnType<typeof orchidReplyStyle>;
export function orchidReviewText(style: Style, text: string, missing: string[] = [], photo = false): string {
  const { ack, me, to, check } = style;
  if (orchidSimpleNote(text)) return ack;
  if (orchidRepeatRequest(text) || photo) {
    const hour = plain(text).match(/\bgiao (?:luc |tam )?([0-9]|0[0-9]|1[01])\s*(?:h|gio) sang mai\b/)?.[1];
    return "Dạ để " + me + " kiểm tra mẫu" + (hour ? " và giờ giao " + hour + " giờ sáng mai" : "") +
      (to ? " cho" + to : "") + " nha.";
  }
  if (missing.length !== 1) return check;
  const question = missing[0] === "số cành" ? "mình muốn làm mấy cành" :
    missing[0] === "màu/mẫu hoa" ? "mình thích màu nào" : "mình muốn nhận hoa lúc mấy giờ";
  return ack + ", " + question + " ạ?";
}

export function orchidInternalReply(text: string, pending = false): boolean {
  if (pending && /chốt (?:đơn|xong|cho)|đơn (?:đã |được )?(?:xác nhận|chốt|tiếp nhận)|(?:giao|ship) (?:được|kịp|lúc|vào|trước|đúng|chắc|\d)|(?:sẽ|đảm bảo|cam kết|chắc chắn) (?:giao|ship)|(?:đã|vừa|em|shop|bên mình)\s+(?:chốt|nhận đơn|xác nhận đơn|lên (?:đơn|bill)|xếp giao|báo (?:nhóm|các bạn))|(?:đơn|chốt).{0,30}rồi|giao đúng (?:giờ|hẹn)/iu.test(text)) return true;
  return /(?:chưa|không).{0,55}(?:tiếp nhận thành công|xác nhận chuyển đơn|xác nhận ghi nhận|lên bill|xác nhận cắm|xác nhận tạo được|xác nhận.{0,12}phiếu)|(?:đơn|phiếu|bill|giao).{0,80}(?:báo nhóm|chưa được xác nhận|chưa xác nhận|0938699916)|(?:báo nhóm|0938699916).{0,80}(?:kiểm tra|phiếu)/isu.test(text);
}


export function orchidBoardNote(text: string) {
  return /^(?:noi dung(?: bang chu)?|bang chu)\s*:\s*\S/.test(plain(text)) &&
    !/[?？]|\b(?:huy don|doi gio|giao luc|bao nhieu|dat them)\b/.test(plain(text));
}
export function orchidDecorOrder(text: string) {
  const t = plain(text);
  return /\blam (?:cho )?(?:e|em|chi|anh) chau (?:vay|nay|do)\b.*\btrang tri.*day dan\b/.test(t)
    && !/[?？]|\b(?:khong|dung|huy|chua|gia|neu|doi)\b/.test(t);
}
function hotline(t: string) {
  return /0938699916/.test(t.replace(/\D/g,"")) ||
    /\b(?:goi|lien he|alo|dien thoai)\b.{0,34}\b(?:nhan vien|hotline|so nay|shop|nguoi truc|kiem tra)\b/.test(t);
}
function holding(t: string) {
  return !/[?？]/.test(t) && t.length < 125 &&
    /\b(?:kiem tra|doi chieu|xem lai|check lai|xac minh|cho (?:anh|em|minh) (?:chut|ti))\b/.test(t) &&
    !/\d|da kiem tra|kiem tra xong|ket qua/.test(t);
}
export function orchidConversation(input: string, style: Style,
  rows: readonly {direction:string;source:string;text:string;sentAt:Date|string}[], now: Date) {
  const t = plain(input);
  const previous = rows.slice(1 + rows.findLastIndex(m => m.direction === "out" && m.source !== "agent" ||
    m.direction === "in" && m.text.trim() === "/new"))
    .filter(m => m.direction === "out" && m.text && +now - +new Date(m.sentAt) <= 30*60_000 &&
      +now >= +new Date(m.sentAt)).slice(-4).map(m => plain(m.text));
  const last = previous.at(-1) ?? "";
  const redirected = previous.some(v => hotline(v) && !v.includes("het gio lam viec"));
  const objection = /^(?:ua |sao |vay |gio |bay gio |the |em |chi |a |e |anh |lai |con )*(?:co |lai )?(?:phai|can) goi(?: dien thoai| dt| dien| lai| nhan vien| nua| ha| khong| vay| a| sao| ah| ko| k)*[?？]*$/.test(t);
  const confused = /^(?:ua|sao|la sao|sao vay|y la sao|gi vay|sao lai vay)?\s*[?？]*$/.test(t) && !!t;
  const contact = !objection && /\b(?:xin (?:so|sdt|hotline)|so dien thoai|so hotline|goi so nao|gap (?:nhan vien|nguoi truc)|khan cap|cap cuu)\b/.test(t);
  const repair = !last.includes("khong can goi") && (objection && (redirected || holding(last)) ||
    confused && hotline(last) && !last.includes("het gio lam viec"));
  const quick = confused && last.includes("nhan noi dung bang chu") ? "Ý "+style.me+" là đã nhận phần chữ để ghi lên bảng ạ." : repair ? (objection ? "Không cần gọi đâu"+style.to+", "+style.me+" xin lỗi nha." :
    "Xin lỗi"+style.to+" nha. Bên shop sẽ tự kiểm tra lại đơn ạ.") :
    orchidBoardNote(input) ? style.ack+", "+style.me+" nhận nội dung bảng chữ rồi ạ." : null;
  function guard(reply: string, pending: boolean) {
    const v = plain(reply);
    const blocked = pending && /^(?:ok|oke|duoc|da)\b.*\d+\s*(?:h|gio)\b/.test(v) || orchidInternalReply(reply,pending) || (!contact && (hotline(v) ||
      /\b(?:vui long|nho|nen|hay|phai|can) (?:goi|lien he)\b/.test(v) && !v.includes("khong can goi")));
    if (blocked || holding(v) && previous.some(holding)) {
      if (objection) return "Mình cứ nhắn ở đây là được ạ.";
      if (previous.some(holding) && /\b(?:don|chot|giao|kip|xac nhan|xong|chua)\b/.test(t)) return "Bên shop chưa có kết quả mới để báo"+style.to+" ạ.";
      if (previous.some(holding)) return confused || last === plain(style.ack) ? "Mình cứ nhắn ở đây là được ạ." : style.ack;
      return style.check;
    }
    return reply;
  }
  return { quick, guard };
}
