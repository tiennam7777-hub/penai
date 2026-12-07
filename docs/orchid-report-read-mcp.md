# Đọc thử hai nhóm báo cáo qua MCP

Endpoint riêng: `https://ai.phonglanvietnam.com/mcp/orchid-reports`.
OAuth + PKCE; scope duy nhất `orchid-reports:read`. Kết nối Zalo cũ không tự có quyền này.

| group | Tên nhóm đã xác nhận | Nguồn Hot 1 |
|---|---|---|
| `work` | Bao Cao Cong Viec HCM | 2452659039206000446 |
| `five_minute` | Kế Hoạch 5 phút Làm Việc | 143336074901852362 |

Ba công cụ chỉ đọc:

- `orchid_report_sources`: tên, mã nguồn, trạng thái kết nối, khoảng tin đã lưu, quyền ảnh.
- `orchid_report_messages`: `group`, `from`, `to`, `limit` (1–200), `cursor`.
- `orchid_report_image`: `group`, `message_id`; trả ảnh đã lưu của đúng tin nếu được cấp quyền ảnh.

Ví dụ: `{"group":"five_minute","from":"2026-12-07","to":"2026-12-07"}`.
Ngày tính theo Việt Nam và bao gồm toàn bộ ngày cuối. Nếu truyền ngày giờ, mốc `to` không bao gồm thời điểm cuối; giờ không có múi giờ được hiểu là +07:00. Chấp nhận ISO có Z hoặc +07:00. Khoảng tối đa 366 ngày.

Lặp `next_cursor` đến khi `archive_complete=true`, kiểm tra không có lỗi ở bất kỳ trang nào. Cursor gắn với người dùng, kết nối OAuth, nhóm, bộ lọc và quyền; dùng mã tin làm khóa khử trùng. Chỉ đọc một tài khoản Hot 1 để không lặp các bản nhận qua Hot 4/6. Cursor giữ mức ID tối đa lúc bắt đầu; không phải bản chụp nội dung bất biến nếu nhân viên xóa/sửa tin. Khởi động lại máy chủ làm cursor cũ hết hiệu lực, cần đọc lại từ đầu.

Mỗi tin trả `message_id` (mã Zalo), `archive_id`, người gửi, thời gian UTC và +07:00, loại tin, văn bản và ảnh được phép. Mã tin rỗng được giữ bằng ID nội bộ và đánh dấu `dedup_verified=false`, không bịa mã Zalo. URL ảnh có thể hết hạn và luôn ghi `url_verified=false`. `orchid_report_image` chỉ đọc tệp lưu trong workspace, không tải URL ngoài; ảnh không lưu được trả `IMAGE_NOT_ARCHIVED`, không coi như không có ảnh. Không trả đường dẫn nội bộ.

`archive_complete` chỉ xác nhận đã đọc hết **kho PenAI** trong bộ lọc. PenAI chưa có bằng chứng nhận tin liên tục cho mọi khoảng quá khứ; `source_complete=false`. `NO_MESSAGES_STORED` chỉ có nghĩa không có tin đã lưu. Lỗi mất kết nối (`ZALO_NOT_CONNECTED`), thiếu quyền (`REPORT_ACCESS_DENIED`, `INSUFFICIENT_SCOPE`), nguồn đổi tên/mất quyền (`SOURCE_UNAVAILABLE_OR_CHANGED`) và lỗi DB (`REPORT_READ_FAILED`) là lỗi rõ ràng, không phải báo cáo rỗng. Không kết luận ai chưa nộp dựa vào kho rỗng hoặc thiếu trang.

Theo phạm vi thử hiện tại: chỉ đọc báo cáo gốc, chưa đối chiếu nhân viên trong ca, hạn nộp, đủ/trễ/thiếu; không tự nhắn kết quả cho ai.

Migration `0057` mặc định không cấp ai quyền. Bảng nguồn chỉ chứa hai khóa cố định và hai tên đã xác nhận. Bảng người đọc cho phép riêng từng người, quyền ảnh mặc định tắt; role quản trị cũng cần được cấp. Mỗi lượt đọc kiểm tra lại người dùng, workspace, nguồn đã ghim, tên nhóm, trạng thái thành viên và lưu Inbox. App chỉ có SELECT trên hai bảng quyền, không tự mở thêm phạm vi.

Triển khai bằng Git + `penai update --channel main --yes`, sao lưu trước. Sau migration, thử script `packages/db/scripts/configure-orchid-report-read-20261208.sql` trong giao dịch ROLLBACK rồi mới COMMIT. Script chỉ cấp người đọc đã chỉ định và ghim hai ID Hot 1; không bật quyền MCP đọc toàn kênh. OAuth audience độc lập với `/mcp` và `/mcp/kiotviet`; không có gửi tin, thả cảm xúc hoặc tham gia nhóm trong endpoint này.

Kiểm tra:

```powershell
pnpm typecheck
pnpm exec vitest run apps/server/test/orchid-report-read.test.ts apps/server/test/orchid-report-read-http.test.ts apps/server/test/mcp-server-unit.test.ts apps/server/test/ui-syntax.test.ts
```

Test HTTP cần PostgreSQL thử nghiệm **tách cụm sản xuất** theo `phat-trien.md`.
CLI `packages/db/src/cli-orchid-report-smoke.ts` là phép thử quản trị chủ động: tạo một grant hẹp tạm thời, đọc hết trang trong hai ngày mẫu đã xác định, đối chiếu hai mã báo cáo thật, thử ảnh lưu, audience, scope, rồi thu hồi grant trong `finally`. Không thay việc người dùng cấp OAuth cho plugin/Tiểu Bảo thật. Không in token, mật khẩu hoặc dữ liệu ảnh base64 ra log.
