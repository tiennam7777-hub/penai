# Hai bộ nguồn báo cáo qua MCP

Orchids World Báo Cáo: `https://ai.phonglanvietnam.com/mcp/orchid-reports`, scope `orchid-reports:read`.
DLOG Báo Cáo: `https://ai.phonglanvietnam.com/mcp/dlog-reports`, scope `dlog-reports:read`.
OAuth + PKCE; hai audience và hai quyền độc lập. Token của bộ này không đọc bộ kia; token Zalo/KiotViet cũng không đọc được.

| Bộ nguồn | group | Tên nhóm | Mã nguồn đã xác minh |
|---|---|---|---|
| Orchids World | `work` | Bao Cao Cong Viec HCM | Hot 1 · 2452659039206000446 |
| Orchids World | `five_minute` | Kế Hoạch 5 phút Làm Việc | Hot 1 · 143336074901852362 |
| Orchids World | `attendance` | Quản Lý Giờ Làm ( Đi Trễ ) | Hot 1 · 7714644029979559992 |
| Orchids World | `transfers` | Chuyen Hang Qua Lai Giua Cac CN | Hot 1 · 408707135382373787 |
| Orchids World | `hanoi_work` | Báo Cáo Công Việc Hà Nội | Hot 1 · 3796829152600549766 |
| Orchids World | `issues` | Các Vấn Đề Tồn tại phải xử lý | Hot 1 · 5512208674221678408 |
| DLOG | `five_minute` | DLOG - Kế Hoạch 5 Phút | Trợ Lý Sửa Ảnh · 713658318715430142 |
| DLOG | `damaged_plants` | DLOG - Hủy cây hư | Trợ Lý Sửa Ảnh · 612468670890655078 |
| DLOG | `work` | DLOG-Báo Cáo Công Việc | Chưa ghim mã |
| DLOG | `attendance` | DLOG-Off-Đi Trễ | Chưa ghim mã |
| DLOG | `issues` | DLOG - Các vấn đề Tồn Tại phải xử lý | Chưa ghim mã |

Mỗi bộ có ba công cụ chỉ đọc. Orchids dùng tiền tố `orchid_report_`, DLOG dùng `dlog_report_`:

- `orchid_report_sources`: tên, mã nguồn, trạng thái kết nối, khoảng tin đã lưu, quyền ảnh.
- `orchid_report_messages`: `group`, `from`, `to`, `limit` (1–200), `cursor`.
- `orchid_report_image`: `group`, `message_id`; trả ảnh đã lưu của đúng tin nếu được cấp quyền ảnh.

DLOG có `dlog_report_sources`, `dlog_report_messages`, `dlog_report_image` cùng cách dùng. Danh sách nhóm trong schema riêng theo bộ. Mã `work` hoặc `five_minute` ở hai bộ không trỏ cùng nguồn. Ba nhóm DLOG chưa có trong danh bạ PenAI giữ mã null và trạng thái `SOURCE_NOT_CONFIGURED`; gọi đọc trả lỗi này, không trả kết quả rỗng. Không tự tham gia nhóm hoặc ghim nhóm gần giống. Khi chủ tài khoản xác định đúng tài khoản đang tham gia và mã nhóm, quản trị mới ghim nguồn sau đối chiếu tên/quyền/thành viên.

Ví dụ: `{"group":"five_minute","from":"2026-12-07","to":"2026-12-07"}`.
Ngày tính theo Việt Nam và bao gồm toàn bộ ngày cuối. Nếu truyền ngày giờ, mốc `to` không bao gồm thời điểm cuối; giờ không có múi giờ được hiểu là +07:00. Chấp nhận ISO có Z hoặc +07:00. Khoảng tối đa 366 ngày.

Lặp `next_cursor` đến khi `archive_complete=true`, kiểm tra không có lỗi ở bất kỳ trang nào. Cursor gắn với người dùng, kết nối OAuth, nhóm, bộ lọc và quyền; dùng mã tin làm khóa khử trùng. Chỉ đọc một tài khoản Hot 1 để không lặp các bản nhận qua Hot 4/6. Cursor giữ mức ID tối đa lúc bắt đầu; không phải bản chụp nội dung bất biến nếu nhân viên xóa/sửa tin. Khởi động lại máy chủ làm cursor cũ hết hiệu lực, cần đọc lại từ đầu.

Mỗi tin trả `message_id` (mã Zalo), `archive_id`, người gửi, thời gian UTC và +07:00, loại tin, văn bản và ảnh được phép. Mã tin rỗng được giữ bằng ID nội bộ và đánh dấu `dedup_verified=false`, không bịa mã Zalo. URL ảnh có thể hết hạn và luôn ghi `url_verified=false`. `orchid_report_image` chỉ đọc tệp lưu trong workspace, không tải URL ngoài; ảnh không lưu được trả `IMAGE_NOT_ARCHIVED`, không coi như không có ảnh. Không trả đường dẫn nội bộ.

`archive_complete` chỉ xác nhận đã đọc hết **kho PenAI** trong bộ lọc. PenAI chưa có bằng chứng nhận tin liên tục cho mọi khoảng quá khứ; `source_complete=false`. `NO_MESSAGES_STORED` chỉ có nghĩa không có tin đã lưu. Lỗi mất kết nối (`ZALO_NOT_CONNECTED`), thiếu quyền (`REPORT_ACCESS_DENIED`, `INSUFFICIENT_SCOPE`), nguồn đổi tên/mất quyền (`SOURCE_UNAVAILABLE_OR_CHANGED`) và lỗi DB (`REPORT_READ_FAILED`) là lỗi rõ ràng, không phải báo cáo rỗng. Không kết luận ai chưa nộp dựa vào kho rỗng hoặc thiếu trang.

Theo phạm vi thử hiện tại: chỉ đọc báo cáo gốc, chưa đối chiếu nhân viên trong ca, hạn nộp, đủ/trễ/thiếu; không tự nhắn kết quả cho ai.

Migration `0058` thêm `report_read_sources` và `report_readers`, giữ nguyên các bảng pilot `0057` để hỗ trợ rollback. Chỉ chuyển hai nguồn và quyền Orchids cũ sang bảng mới; DLOG không tự có quyền. Bảng nguồn chỉ nhận 6 khóa Orchids và 5 khóa DLOG. Bảng người đọc cho phép riêng từng người, từng bộ; quyền ảnh mặc định tắt, quản trị cũng cần được cấp. Mỗi lượt đọc kiểm tra lại người dùng, workspace, nguồn đã ghim, tên nhóm, trạng thái thành viên và lưu Inbox. App chỉ có SELECT trên các bảng quyền, không tự mở thêm phạm vi.

Triển khai bằng Git + `penai update --channel main --yes`, sao lưu trước. Sau migration, thử `packages/db/scripts/configure-report-collections-20261208.sql` trong giao dịch ROLLBACK rồi mới COMMIT. Script chỉ cấp người đọc đã chỉ định, ghim 8 nguồn có sẵn, để 3 nguồn chưa xác định ở trạng thái chờ; không bật quyền MCP đọc toàn kênh. Các endpoint không có gửi tin, thả cảm xúc hoặc tham gia nhóm. Cập nhật mô tả/schema của plugin Orchids đang có và tạo plugin DLOG với endpoint/scope riêng; thử trực tiếp trong Tiểu Bảo trước khi khẳng định plugin đã dùng được.

Kiểm tra:

```powershell
pnpm typecheck
pnpm exec vitest run apps/server/test/orchid-report-read.test.ts apps/server/test/orchid-report-read-http.test.ts apps/server/test/mcp-server-unit.test.ts apps/server/test/ui-syntax.test.ts
```

Test HTTP cần PostgreSQL thử nghiệm **tách cụm sản xuất** theo `phat-trien.md`.
CLI `packages/db/src/cli-orchid-report-smoke.ts` nhận bộ nguồn `orchids` hoặc `dlog` ở tham số cuối: tạo grant hẹp tạm thời, đọc hết trang ngày có tin mới nhất của mỗi nguồn sẵn sàng, trả mẫu tin thật, thử ảnh lưu, audience/scope, kiểm tra nguồn chờ trả đúng lỗi, rồi thu hồi grant trong `finally`. Không thay việc người dùng cấp OAuth cho plugin/Tiểu Bảo thật. Không in token, mật khẩu hoặc dữ liệu ảnh base64 ra log.
