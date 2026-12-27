# DLOG AI Marketing — pilot 27/12/2026

**Cập nhật 18:55 +07:** Sau cập nhật và đồng bộ danh bạ, đã xác minh đúng nhóm `Đặt Hoa DLOG - Orchids World`, 8 thành viên, qua `Trợ Lý Sửa Ảnh / Nội Bộ Orchids World`: channel `d75ea0f7-7cac-434f-9d70-4efc62ca919d`, thread `4028699200352753137`. Mã ghim riêng trong repository DLOG; không đổi năm nguồn DLOG Báo Cáo. Route `/v1/dlog/source` và `/v1/dlog/source-media/:id` chỉ quản trị web, kiểm tra lại tên/thành viên/kênh đang bật, trả ảnh lưu thuộc đúng nhóm và giới hạn đường dẫn bằng realpath. Thiếu nguồn trả lỗi; `source_complete=false` luôn giữ vì chưa chứng minh lịch sử đầy đủ. Có 14 ảnh gốc từ Tiến Nam được lưu trong Inbox lúc 18:35. Chưa có bằng chứng sender UID anh Duy hoặc lịch xuất/số lượng từ anh Duy. Hot 1/4/6 và Nội Bộ listener ready sau cập nhật; Hot 3 báo đăng nhập thất bại, cần QR của chủ tài khoản. Connector Zalo Hot 1 vẫn Internal error.

Bộ ảnh bàn giao cục bộ: `server/dlog-assets-20261227/` (ngoài Git), 14 ảnh gốc gồm logo và 13 ảnh vườn. Imagegen tích hợp đã chỉnh 13 ảnh, tạo ảnh bìa từ ảnh nhà vườn; logo giữ nguyên SHA-256. Gallery `DUYET-ANH.html` có gốc/đã chỉnh. Ba bài mẫu `BAI-VIET-CHO-DUYET.md` viết sau chỉnh ảnh, tất cả chưa duyệt/chưa đăng. Chưa tự nhập bản chỉnh vào kho DLOG, chưa có job chỉnh nền tự động. Mục "chưa có ảnh" bên dưới là trạng thái khảo sát ban đầu, đã được cập nhật bởi đoạn này.

Trang riêng `/dlog`, API `/v1/dlog/*`. Dùng phiên đăng nhập web PenAI, chỉ quản trị workspace đang hoạt động. Không cấp quyền mới cho API key, MCP, agent hay các nhóm báo cáo cũ. Bảng mới `dm_items`, `dm_media`, `dm_events` có RLS; media và sự kiện không được sửa/xóa bởi role ứng dụng. Không sửa dữ liệu vận hành Orchids World.

## Đã triển khai trong mã

- Kho ảnh/video JPEG, PNG, WebP, MP4 tối đa 12 MB/tệp, lưu byte gốc và SHA-256. Mặc định nội bộ; công khai phải có căn cứ cho phép. Không tự gán ảnh mới thành ảnh công khai.
- Radar nhập các nhóm được tìm thấy qua giao diện chính thức hoặc thông tin công khai: tên, URL, khu vực, thành viên chưa biết giữ null, nội quy, hoạt động, quyền đăng, ngày và bằng chứng xác minh. Chuẩn hóa URL và chặn trùng. Không quét nền, tham gia nhóm, kết bạn hoặc nhắn quảng cáo.
- Khách tiềm năng: nguồn, liên hệ, khu vực, trạng thái chuyển anh Duy, số cây đặt, doanh thu xác nhận, ghi chú nội bộ. Báo cáo chuyển đổi tính số bản ghi `ordered` / tổng khách theo nguồn; đây là dữ liệu nhập, không phải số liệu Meta tự đồng bộ.
- Bài: chọn nội dung, kênh, ảnh, giờ duyệt. DUYỆT ghi bản nội dung và mã băm media; SỬA hủy duyệt; BỎ giữ lịch sử. Ghi chú nội bộ không nằm trong bản công khai được duyệt. Ảnh bị đổi/thu hồi công khai phải duyệt lại. Hàng đến hạn hiển thị trong Tổng quan.
- Đầu việc đăng thủ công, ghi URL kết quả, lỗi hoặc chưa rõ kết quả; trạng thái chưa rõ không tự thử lại. Không có mã gửi bài ra Facebook/Metricool trong pilot này.
- Đề xuất quảng cáo tối đa 4.500.000đ/tháng, cộng dồn các đề xuất đã duyệt dưới khóa giao dịch để chặn duyệt đồng thời vượt trần. Duyệt chỉ giữ ngân sách nội bộ; không kích hoạt quảng cáo, không thay giới hạn chi tiêu tài khoản Meta.
- Đích sản lượng dự kiến Tết 2027 là 85.000 cây, hotline 0901300313 — Anh Duy. Đây là kế hoạch người dùng cung cấp, chưa xác minh tồn kho.
- Sửa lưu ảnh Inbox: thử lại tối đa ba lần khi CDN Zalo trả HTTP thành công nhưng thân rỗng; mỗi lần vẫn kiểm tra CDN, chuyển hướng và dung lượng. Không bảo đảm phục hồi URL hết hạn hoặc lịch sử thất lạc.

## Chưa hoàn thành / cần kết nối thật

1. Fanpage đã điền trong giao diện Facebook: `DLOG – Nhà Vườn Lan Hồ Điệp Đà Lạt`, hạng mục `Cửa hàng vườn ươm & làm vườn`. Chưa xác nhận tạo Trang, chưa có Page ID, địa chỉ doanh nghiệp hoặc quản trị viên bổ sung. Không đoán các thông tin này.
2. Metricool hiện ở bước `Connectez vos réseaux sociaux`, Facebook yêu cầu quyền liên tục dưới tên Tiến. Chưa có bằng chứng Fanpage được nối hay connector ChatGPT dùng được. Cần chủ tài khoản xác thực, chọn riêng DLOG và rà quyền. Không mua gói API/thuê bao hoặc tạo quyền quảng cáo.
3. Đúng nhóm `Đặt Hoa DLOG - Orchids World` chưa có trong danh bạ PenAI đã lưu. Chưa ghim channel/thread/sender UID anh Duy; không đọc thay bằng năm nhóm DLOG Báo Cáo. Cần xác định tài khoản thành viên và mã nhóm, đối chiếu tên/thành viên rồi mới thêm nguồn riêng. Mã Zalo thay đổi theo tài khoản.
4. Chưa có ảnh/logo gốc cho DLOG. Người dùng sẽ gửi vào nhóm; giữ gốc, chỉnh bản sao, dọn hậu cảnh rối, giữ đúng sản phẩm/màu và logo. Sau chỉnh cần duyệt ảnh và bài. Chưa gọi dịch vụ sửa ảnh hoặc AI có phí.
5. Chưa có tác vụ nền lấy tư liệu, phân tích màu/số lượng/lịch xuất, AI tạo bài, tự làm mới Radar hoặc thông báo đến giờ. Hiện nhập nội bộ, xem danh sách đến hạn và duyệt bằng tay.
6. Tiểu Bảo chưa được cấp endpoint/OAuth riêng; chưa cấu hình báo cáo hằng ngày hoặc người nhận/giờ gửi. `/v1/dlog/report` chỉ cho quản trị dùng phiên web, không dùng cookie của chủ doanh nghiệp cho agent. Bước tiếp theo là dedicated MCP chỉ đọc với audience/scope riêng và cấp quyền người dùng cụ thể.
7. Chưa có tích hợp ghi thực tế Metricool. Trước khi thêm phải ràng buộc bản duyệt, ảnh, kênh, thời điểm, quyền công khai hiện hành; lưu ID yêu cầu trước gửi; timeout giữ unknown không tự gửi lại; đối chiếu URL thật sau đăng. Không đưa bài chưa duyệt vào lịch có autoPublish.

Metricool xác nhận không đăng trực tiếp vào nhóm Facebook: https://help.metricool.com/api-limitations-per-social-network-n7zlr . Dùng đầu việc thủ công. API HTTP của Metricool phụ thuộc gói Advanced/Custom; MCP có quy trình OAuth riêng: https://help.metricool.com/faqs-about-the-metricool-mcp-1i3w0 . Không tự nâng gói.

## Kiểm thử và bàn giao

`pnpm typecheck`

`pnpm exec vitest run apps/server/test/dlog-marketing-policy.test.ts apps/server/test/ui-syntax.test.ts packages/channels/test/zalo-inbox-empty-retry.test.ts packages/channels/test/zalo-personal.test.ts`

`pnpm exec vitest run apps/server/test/dlog-marketing-db.test.ts` với cụm PostgreSQL test độc lập, tuyệt đối không trỏ vào cụm sản xuất. Các bài kiểm thử dùng ảnh/khách/đề xuất mẫu và không gửi ra mạng xã hội.

Triển khai theo AGENTS.md: Git fork, `penai backup`, `penai update --channel main --yes`, kiểm tra health, `/dlog`, API không đăng nhập bị từ chối, migration/RLS và số bản ghi ban đầu. Không chép mã trực tiếp vào `/opt/penai`.

Giấy phép PenAI yêu cầu tác giả cho phép bằng văn bản khi đưa vào vận hành thương mại; xem LICENSE. Pilot kiểm thử không chứng minh đã có giấy phép hoặc hoàn tất nghiệm thu.
