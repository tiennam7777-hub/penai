# Orchids World – Quản trị công việc

## Kiến trúc và phạm vi

Khảo sát từ commit `0d20de9c`: PenAI là Fastify/Node.js 24, PostgreSQL với RLS theo workspace, xác thực scrypt/cookie httpOnly, SPA JavaScript thuần, MCP Streamable HTTP/OAuth PKCE và adapter Zalo đang kết nối. Module tái sử dụng các thành phần này; không thêm dịch vụ trả phí, không gọi mô hình AI trong bộ lập lịch.

Module có trang `/work`, menu **Quản trị công việc**, API `/v1/orchids-work/*`, MCP `/mcp/orchids-work`, migration thêm các bảng `ow_*`. Không thay dữ liệu hoặc API Inbox, KiotViet, MISA, agent hay các nhóm báo cáo. Chỉ bổ sung đường dẫn module vào allowlist thành viên, và một OAuth resource độc lập vào máy chủ MCP.

REST API của module chỉ nhận phiên web đã đăng nhập. API key dịch vụ cũ không tự có quyền đọc nhân sự/ảnh hoặc sửa công việc. Tích hợp ngoài dùng MCP OAuth riêng với quyền chỉ đọc được cấp rõ ràng.

Mặc định: tự sinh việc **tắt**, nhắc Zalo **tắt**, không có nhân sự giả. Không giới hạn cố định 23 tài khoản hay ba chi nhánh. Các giới hạn 100 bản ghi/trang, 20 ảnh/loại/vòng, 5 MB/ảnh là giới hạn tải từng yêu cầu, không phải giới hạn nhân sự.

## Bắt đầu

1. Quản trị PenAI mở **Quản trị công việc** hoặc `/work` bằng tài khoản hiện có.
2. **Quản trị → Nhập / đối chiếu Checklist V1**. Ba chi nhánh HCM, Khâm Thiên, Hòa Bình và 53 mẫu được nhập, không tạo trùng khi nhập lại. Tất cả mẫu ở trạng thái ngưng áp dụng để rà soát.
3. **Tạo tài khoản đăng nhập** cho người chưa có email trong PenAI, rồi **Thêm hồ sơ nhân sự**. Tài khoản mới có quyền PenAI `member`, không tự có quyền Inbox, MCP Zalo hoặc KiotViet. Mật khẩu tạm tối thiểu 12 ký tự; lần đầu phải đổi trong PenAI. Tài khoản đã có: chọn từ danh sách, không tạo hoặc đổi mật khẩu của tài khoản đó.
4. Gán họ tên, cấp quyền module, quản lý trực tiếp, chức danh và chi nhánh. **Thêm chức danh tại chi nhánh** nhiều lần nếu kiêm nhiệm. UID Zalo có thể để trống khi chưa đối chiếu.
5. Sửa từng checklist: nội dung, tiêu chuẩn, đối tượng, chu kỳ, giờ Việt Nam, ảnh bắt buộc, người duyệt, hạn duyệt, bốn mốc nhắc và trọng số. Đối chiếu trường **Nguồn V1** trước khi kích hoạt.
6. Bật áp dụng các mẫu đã duyệt. Bật **tự sinh checklist**. Bộ lập lịch kiểm tra mỗi phút, sinh việc trong ngày; sau ngừng dịch vụ sẽ tiếp tục từ mốc đã lưu. Không sinh trùng người kiêm nhiều chức danh trên cùng mẫu/chi nhánh/ngày.
7. Chỉ bật **gửi nhắc Zalo** khi đúng kênh và UID người nhận đã được xác minh. Trong triển khai ban đầu, giữ chức năng này tắt theo yêu cầu chủ doanh nghiệp.

File V1 là bản dự thảo. Sheet Hướng dẫn PenAI nêu các giờ ngoài 08:00, 09:00, 10:00 và nhiều phân công là đề xuất. Không tự coi mọi dòng là quy chế đã phê duyệt. Khi nhập, bảo toàn mã việc, sheet/dòng, nội dung gốc, chu kỳ/hạn gốc, yêu cầu minh chứng, vai trò kiểm tra, căn cứ và SHA-256 tệp nguồn. Chưa tự đặt người kiểm tra hoặc kết luận ảnh bắt buộc nếu chủ doanh nghiệp chưa rà soát. Các mẫu theo đơn/lô/lỗi/sự việc được đánh dấu **chỉ giao khi phát sinh**; giờ mặc định trong biểu mẫu phải được thay bằng hạn thực tế khi giao.

## Bốn cấp quyền module

| Cấp | Phạm vi |
|---|---|
| Chủ doanh nghiệp | Cấu hình, nhân sự, checklist, lịch nghỉ, mọi công việc và báo cáo |
| Giám sát nội bộ | Toàn chuỗi; kiểm tra, yêu cầu sửa, miễn có lý do và đọc báo cáo |
| Quản lý | Việc của mình, nhân viên trực thuộc, việc được chỉ định kiểm tra, và phạm vi chi nhánh được gán |
| Nhân viên | Công việc và minh chứng của chính mình |

Quyền module độc lập với vai trò PenAI. Quản trị PenAI đang có quyền hiện tại có thể khởi tạo module. Hồ sơ nhân sự bị khóa sẽ mất quyền module và MCP ngay; khóa module không sửa các quyền PenAI cũ. Quản lý không được tự duyệt việc của mình. Tài khoản owner không được tự khóa hoặc tự hạ cấp qua module. Danh sách quản lý phải không tạo vòng lặp.

Đối với tài khoản PenAI cũ, đổi thông tin đăng nhập hoặc khóa toàn nền tảng tại **Người dùng** theo quyền quản trị hiện có. Không dùng module để tự hạ quyền của người đang vận hành Inbox hay các kết nối cũ.

## Nhân viên

- Chọn Hôm nay / Tuần này / Tháng này / Quá hạn / Cần làm lại, hoặc lọc khoảng ngày.
- Mở việc để xem tiêu chuẩn, hạn và người kiểm tra.
- Có thể bắt đầu, ghi chú, chụp trực tiếp hoặc chọn nhiều ảnh. Trình duyệt tối ưu ảnh trước khi gửi; cơ sở dữ liệu lưu bản đã gửi, mã SHA-256, người gửi và thời gian nhận.
- **HOÀN THÀNH** gửi báo cáo, không phải tự xác nhận đạt khi mẫu yêu cầu quản lý duyệt. Thiếu ảnh bắt buộc ở vòng hiện tại sẽ bị chặn.
- Việc bị yêu cầu sửa giữ nguyên ảnh cũ. Thêm ảnh sau sửa và bấm **GỬI KIỂM TRA LẠI**.

Thời gian báo cáo lấy trên máy chủ; API không chấp nhận thời gian tự khai thay thế. Hai lần gửi đồng thời được khóa theo phiên bản trạng thái, chỉ một lần được chấp nhận.

## Quản lý

Lọc **Đã báo cáo, chờ duyệt**. Xem ảnh ban đầu, ảnh sau sửa và lịch sử. Thêm ảnh kiểm tra trước khi quyết định. **YÊU CẦU SỬA** bắt buộc nội dung và một thời hạn mới trong tương lai. Mỗi lần yêu cầu sửa tăng một vòng; không giới hạn cứng số vòng. **XÁC NHẬN ĐẠT** đóng việc. Miễn thực hiện yêu cầu lý do và cấp chủ doanh nghiệp/giám sát.

Trạng thái quá hạn được suy ra từ hạn và trạng thái mở; dấu `ever_late` được lưu khi xử lý. Việc hoàn thành sau hạn vẫn giữ dấu trễ. Chờ quản lý duyệt không làm nhân viên trễ nếu đã báo cáo đúng hạn; quản lý có hạn kiểm tra riêng và nhận nhắc riêng.

## Lịch nghỉ và việc phát sinh

Lịch nghỉ, nghỉ phép, đổi ca hoặc người làm thay có thể áp dụng từ hôm nay, không áp dụng ngược quá khứ. Lịch chồng lấn bị từ chối để tránh phân công mơ hồ. Trong ngày, việc đang mở được miễn có lý do, thay hạn ca hoặc tạo việc riêng cho người thay; giữ lịch sử và ảnh của người gốc. Việc đã báo cáo hoặc hoàn thành không bị thay đổi. Người làm thay nhận việc tại chi nhánh gốc; snapshot giữ người gốc và lý do.

Có thể hủy lịch kèm lý do và tạo lịch thay thế. Việc đã sinh hoặc đã miễn giữ nguyên, không tự đảo lại lịch sử; nếu cần giao bổ sung, dùng công việc phát sinh. Lịch đã hủy và dấu hủy vẫn được lưu để đối chiếu.

**Giao việc phát sinh** chọn mẫu đang áp dụng, người, chi nhánh, ngày/giờ thực tế và mã đơn/lô/sự việc. Khóa chống trùng gồm mẫu + người + chi nhánh + ngày + mã tham chiếu. Không tự lấy đơn KiotViet và không tự tạo/đổi chứng từ bên đó.

Checklist được sinh theo ngày đến hiện tại. Bộ lọc tuần/tháng bao gồm các việc đã sinh trong kỳ; không phải dự báo mọi công việc tương lai. Không tự suy ca làm việc khi chưa có phân công hoặc lịch được khai báo.

## Dashboard và Excel

Dashboard lọc ngày/tuần/tháng, chi nhánh, người, chức danh, trạng thái. Hiển thị đúng hạn, chưa hoàn thành, quá hạn, làm lại, chờ kiểm tra, số nhắc đã có mã tin và đánh giá theo người/chi nhánh. Bấm chỉ số hoặc dòng người để mở danh sách việc, rồi mở ảnh. Lần nhắc lỗi/không rõ nằm ở chi tiết, không tính là đã gửi.

Đúng hạn = công việc hoàn thành, chưa từng trễ / công việc áp dụng. Mẫu số loại việc được miễn. KPI theo trọng số dùng cùng điều kiện; trọng số 0 không đóng góp điểm. Không có dữ liệu áp dụng thì tỷ lệ là không xác định. Không tự trừ lương, phạt hoặc trả thưởng.

**Xuất Excel** trả tệp `.xlsx` có chi tiết việc, KPI và định nghĩa. Lấy đủ các trang, tối đa 50.000 việc/lần; cần thu hẹp khoảng ngày khi vượt giới hạn. Không tạo link ảnh công khai.

## Bộ lập lịch và nhắc Zalo

Mỗi phút, tiến trình máy chủ xét workspace đã bật. Việc phát sinh không chạy tự động. Catch-up tối đa 32 ngày mỗi lượt và lưu mốc để tiếp tục. Sinh việc dùng khóa giao dịch và ràng buộc duy nhất; chạy nhiều tiến trình cũng không tạo lặp.

Mặc định nhắc sau hạn 0, 60, 120, 180 phút. Lần 1/2 tới người chịu trách nhiệm (người làm hoặc quản lý đang chờ duyệt), lần 3 tới quản lý trực tiếp hoặc cấp giám sát đã chọn, lần 4 tới giám sát/chủ doanh nghiệp. Chủ doanh nghiệp đổi các mốc theo mẫu. Mỗi lượt chỉ gửi tối đa một cấp cho một việc để tránh dồn bốn cấp sau khi máy chủ vừa hoạt động lại.

Nhật ký lưu người nhận, UID, kênh, nội dung, thời gian giữ lượt gửi, kết quả, thời gian có mã tin và mã tin. `sent` chỉ khi adapter trả mã; mất kết nối hoặc bị Zalo từ chối là `failed`; timeout hoặc tiến trình bị ngắt khi gửi là `unknown`. Không tự thử lại cùng dấu gửi vì Zalo không cung cấp bảo đảm gửi đúng một lần. Cần người trực đối chiếu `unknown`. Kiểm tra trạng thái lần nữa trước gửi và dừng khi việc đã đủ yêu cầu hoặc được miễn. Vẫn có một cửa sổ rất nhỏ khi người dùng hoàn thành đúng lúc lời gọi Zalo đang diễn ra; không thể thu hồi một tin mà nền tảng đã nhận.

Mẫu mới cần thay đổi quy tắc: tạo phiên bản với ngày áp dụng mới. Phiên bản không cập nhật việc đã sinh. Ảnh và lịch sử được bảo vệ khỏi UPDATE/DELETE bằng quyền database của ứng dụng. Không tự xóa bằng chứng theo lịch dọn dữ liệu.

## MCP cho Tiểu Bảo

URL: `https://ai.phonglanvietnam.com/mcp/orchids-work`.

1. Chủ doanh nghiệp cấp **Cho phép MCP chỉ đọc theo phạm vi** trong hồ sơ nhân sự của tài khoản dùng kết nối.
2. Kết nối bằng OAuth của PenAI, xác nhận quyền riêng `orchids-work:read`. Token Zalo/KiotViet cũ không dùng được cho endpoint này; token module không dùng được ở endpoint cũ.
3. Quyền và trạng thái tài khoản được kiểm tra lại mỗi yêu cầu; thu hồi quyền có hiệu lực với token đang có.

| Công cụ | Chức năng |
|---|---|
| `work_capabilities` | Phạm vi và giới hạn |
| `work_people` | Danh mục trong phạm vi tài khoản |
| `work_tasks` | Lọc from/to, person_id, title, branch_id, status, late; after/limit |
| `work_task` | Snapshot, đầy đủ lịch sử, metadata ảnh từng vòng và kết quả nhắc |
| `work_dashboard` | Tổng hợp KPI có định nghĩa |
| `work_templates` | Mẫu checklist, after/limit |
| `work_template_versions` | Các phiên bản của mẫu |
| `work_evidence` | Ảnh thật có kiểm tra quyền theo việc |

`work_tasks` trả `items`, `has_more`, `next_after`. Luôn lấy đủ trang trước khi cộng tổng; `limit` tối đa 100. Các ngày from/to tính theo Việt Nam và bao gồm hai đầu. Không có công cụ sửa, duyệt, xóa, gửi tin hoặc đổi kết quả. AI phân tích dấu hiệu và nêu bất thường để người có trách nhiệm kiểm tra; không tự kết luận vi phạm dựa trên nguồn chưa đủ.

## Triển khai, sao lưu, khôi phục

Chỉ cập nhật qua GitHub và lệnh PenAI; không chép mã lên `/opt/penai/app`.

1. Kiểm thử migration, RLS, nhiều vòng sửa, ảnh bắt buộc, đồng thời, lịch Việt Nam, nhắc chống trùng, lỗi Zalo và OAuth trên database/cụm thử riêng. Tuyệt đối không trỏ `PENAI_TEST_*` vào PostgreSQL chính: test helper xóa `penai_test`.
2. Trước cập nhật: `penai backup --with-data`. Lưu đường dẫn và commit đang chạy ở nhật ký triển khai.
3. Cập nhật bằng `penai update --ref <commit-đã-kiểm-thử> --yes`. Migration chỉ thêm bảng. Kiểm `/healthz`, `penai doctor`, cổng các kết nối và API cũ.
4. Nhập seed bằng giao diện; giữ sinh việc và nhắc tắt khi chưa có nhân sự. Thử bằng tài khoản/nhân sự riêng, không dùng khách thật hoặc nhóm thật.
5. Nếu lỗi riêng module: tắt tự sinh/nhắc trong Quản trị; giữ nguyên dữ liệu để điều tra.
6. Nếu lỗi ứng dụng: `penai rollback --yes` đưa mã về bản trước. Các bảng `ow_*` còn nguyên, không xóa khi rollback. Bản cũ bỏ qua chúng; phục hồi bản mới sẽ thấy lại dữ liệu.
7. Chỉ chạy `penai restore <backup> --yes` khi chủ doanh nghiệp yêu cầu rõ ràng. Restore toàn bộ DB làm mất thay đổi sau thời điểm backup, có thể ảnh hưởng cả Inbox/KiotViet; không phải bước rollback mặc định.

Ảnh nằm trong PostgreSQL dạng bytea, được bao gồm trong `db.dump` của sao lưu PenAI. API ảnh kiểm tra phiên, workspace và phạm vi công việc, trả `private, no-store` và `nosniff`. Không đặt ảnh trong thư mục public/shared. Ảnh tăng dung lượng DB theo sử dụng; cần theo dõi dung lượng và sao lưu thực tế trước khi mở rộng số lượng lớn.

## Kiểm thử và giới hạn nghiệm thu

`pnpm typecheck`; `pnpm test apps/server/test/orchids-work-unit.test.ts apps/server/test/orchids-work.test.ts apps/server/test/ui-syntax.test.ts`, rồi bộ hồi quy thích hợp và toàn repo trên môi trường riêng. Kết quả thực tế và các lỗi cũ được ghi riêng trong biên bản triển khai; tài liệu này không thay thế kết quả kiểm thử.

Cần nghiệm thu thực tế: camera trên điện thoại iOS/Android của nhân viên, 23 tài khoản thật, quyền quản lý theo phân công đã xác nhận, một tin nhắc Zalo tới UID nội bộ được đối chiếu, và Tiểu Bảo đăng nhập OAuth bằng tài khoản được cấp quyền. Việc chưa có dữ liệu/UID không được ghi nhận là đã nghiệm thu.
