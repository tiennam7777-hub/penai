# KiotViet chỉ đọc cho ChatGPT và Dot

Endpoint: `https://ai.phonglanvietnam.com/mcp/kiotviet` (thay tên miền nếu dùng bản PenAI khác).
Giao thức Streamable HTTP, OAuth + PKCE S256. Không cần giao Client ID/Secret KiotViet cho ứng dụng AI.
MCP Zalo `/mcp` và các luồng tạo/cập nhật đơn đang có tiếp tục dùng cấu hình cũ.

## Kết nối

1. Quản trị mở **KiotViet → Dữ liệu quản trị · chỉ đọc**, sao chép địa chỉ MCP.
2. Quản trị đọc mọi chi nhánh. Muốn cấp cho người khác, chọn người dùng, tick chi nhánh và quyền xem số tiền rồi **Lưu quyền**. Không chọn chi nhánh nào nghĩa là thu hồi. Quyền được kiểm tra lại mỗi lần gọi, không chỉ khi đăng nhập.
3. Trong ChatGPT web: **Plugins → + → Add custom MCP server**, đặt tên **Orchids World KiotViet**, nhập endpoint và chọn OAuth. Nếu tài khoản dùng giao diện Apps cũ: **Settings → Apps → Create**. Tùy gói và chính sách workspace, quyền tạo kết nối có thể do quản trị quản lý.
4. Đăng nhập bằng tài khoản PenAI của chính người dùng và cấp `kiotviet:read`. Trang cấp quyền chỉ nêu quyền đọc KiotViet. Không cấp quyền gửi Zalo cho kết nối này.
5. Quét công cụ, chọn plugin trong một cuộc chat mới và hỏi: “Liệt kê chi nhánh Orchids World”, hoặc “Đọc đầy đủ phiếu nhập từ 01/11/2026 đến hết 30/11/2026 của chi nhánh 42 Điện Biên Phủ, theo từng nhà cung cấp; ghi rõ đã hoàn tất đối soát chưa.”
6. Mở **Tiểu Bảo** và hỏi rõ: “Dùng plugin Orchids World KiotViet đọc trực tiếp danh sách chi nhánh, chờ complete=true, đọc hết các trang và báo job_id.” Sau khi chủ tài khoản cài và cấp quyền plugin, phiên Tiểu Bảo thực tế đã gọi được công cụ mà không cần thêm cấu hình riêng. Với tài khoản khác, vẫn phải thử và đối chiếu job ID trong nhật ký PenAI; không suy rằng mọi phiên Dot đều có cùng quyền.

Đã kiểm thử trên tài khoản đang kết nối ngày **07/12/2026, múi giờ Việt Nam**:

- ChatGPT web đọc đủ 3 chi nhánh, `complete=true`, `has_more=false`; job `a71a9628-0772-48e1-b478-60ca45dce0de`.
- Dot Tiểu Bảo tự gọi query, xem trạng thái rồi đọc đủ 3 chi nhánh; job `12f547d3-a3ed-4930-baf8-cf48f223635d`. Nhật ký máy chủ xác nhận cả ba bước thành công.
- Plugin kết nối trong phiên làm việc đọc đủ 185 sản phẩm qua hai trang 100 + 85 dòng, 185 ID khác nhau, `has_more=false`; job `32cf7f7c-b559-44ca-ab1e-028d5dfcd539`.

Đây là kết quả tại thời điểm kiểm thử, không phải số lượng cố định của gian hàng. Khi dùng hằng ngày, hỏi một kỳ và chi nhánh cụ thể, ví dụ: “Dùng Orchids World KiotViet đọc đầy đủ phiếu nhập ngày 02/11/2026 tại 42 Điện Biên Phủ, liệt kê mã phiếu, nhà cung cấp, sản phẩm và số lượng. Chờ đối soát hoàn tất, đọc hết trang và ghi rõ job_id.”

Thu hồi tại **Kết nối AI bên ngoài** trong PenAI; kết nối KiotViet có scope riêng. Thu hồi grant, khóa tài khoản hoặc đổi mật khẩu làm token mất hiệu lực. Job gắn với grant đã thu hồi sẽ dừng ở checkpoint tiếp theo.

Tài liệu sản phẩm cần kiểm tra lại theo giao diện thực tế:
- https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt
- https://help.openai.com/vi-vn/articles/20001530-getting-started-with-your-dot

## Công cụ và quy trình đọc đủ dữ liệu

| Công cụ | Công dụng |
|---|---|
| `kiotviet_capabilities` | Quyền hiện tại, loại dữ liệu và giới hạn |
| `kiotviet_query` | Tạo tác vụ đọc toàn bộ nguồn và lọc tại máy chủ |
| `kiotviet_query_status` | Tiến độ từng lượt, số bản ghi và mã lỗi |
| `kiotviet_query_rows` | Kết quả của tác vụ đã hoàn tất, tối đa 100 chứng từ/trang |
| `kiotviet_get_record` | Chi tiết một bản ghi theo ID |
| `kiotviet_export_csv` | Link CSV cần đăng nhập PenAI bằng cùng người dùng |

`kind`: `branches`, `suppliers`, `products`, `inventory`, `purchase_orders`, `transfers`, `returns`, `invoices`.
`purchase_orders` là phiếu nhập thực tế (`/purchaseorders`), không phải đặt hàng nhập (`/ordersuppliers`).

Ví dụ tham số:

```json
{"kind":"purchase_orders","from":"2026-11-01","to":"2026-11-30","branch_ids":[55291],"supplier_ids":[12345]}
```

`12345` chỉ là ví dụ, phải thay bằng ID nhà cung cấp lấy từ danh mục. Tên nhà cung cấp có thể trùng, nên đối chiếu mã/ID trước khi lọc.

1. Tạo query; giữ `job_id`.
2. Đợi `complete=true`. Có thể hỏi lại trạng thái sau 3–10 giây; truy vấn lớn tiếp tục chạy khi đóng cuộc chat.
3. Lấy trang đầu bằng `kiotviet_query_rows`.
4. Nếu `has_more=true`, dùng nguyên `job_id` và `next_after_id` làm `after_id` cho trang sau. Tiếp tục đến `has_more=false`.
5. Chỉ tính tổng sau khi lấy đủ mọi trang, hoặc tải toàn bộ CSV từ trang PenAI. Không cộng tổng của một trang rồi gọi là tổng kỳ.

`from`/`to` bao gồm hai ngày, múi giờ `Asia/Ho_Chi_Minh`. Bộ lọc thời gian dùng ngày nhập/bán/trả/chuyển tương ứng, không dùng ngày tạo bản ghi. Bộ lọc trạng thái `statuses` chỉ áp dụng với chứng từ. Khi không truyền trạng thái, giữ tập dữ liệu API trả về; không tự loại chứng từ hủy và không tự coi mọi trạng thái là doanh thu hợp lệ.

Nhà cung cấp chỉ lọc danh mục NCC/phiếu nhập. API dùng **`supplierIds`**, không dùng `supplierId` vì tên tham số thứ hai có thể bị bỏ qua mà vẫn HTTP 200. Bộ lọc nhiều chi nhánh/NCC và các bộ lọc chưa được kiểm chứng phía KiotViet được xử lý bằng việc quét đủ nguồn rồi lọc tại PenAI, tránh phụ thuộc cách API hiểu tham số mảng.

Tồn kho là ảnh hiện tại theo chi nhánh (`onHand`/`reserved`); không phải số tồn của một ngày quá khứ. Không tự suy số cành từ tên mã sản phẩm; dùng đơn vị và quy đổi khi nguồn có cung cấp. Phiếu chuyển được phép xem khi ít nhất một đầu gửi/nhận thuộc chi nhánh được cấp. Mỗi dòng chuyển là cùng một giao dịch ở hai đầu, không cộng đôi khi tổng hợp.

`returns` chỉ gồm khách trả hàng. **Trả hàng nhà cung cấp chưa được hỗ trợ**: endpoint thử nghiệm trả 404, cần API chính thức/đối soát bản xuất từ KiotViet trước khi bổ sung. Không thay bằng số âm của phiếu nhập hoặc coi là 0.

## Độ đầy đủ, khôi phục và độ mới

- Trang nguồn tối đa 100 bản ghi. Checkpoint và dữ liệu trang được ghi trong cùng transaction.
- Lưu ID đã thấy ở từng lượt; gặp trang lặp, trang rỗng trước tổng hoặc tổng thay đổi thì query thất bại rõ ràng.
- Đọc hai lượt đầy đủ, so ID và hash nội dung của bản ghi khớp. Chỉ trạng thái `complete` mới được xuất dữ liệu. Đây là hai lượt quan sát khớp, không phải snapshot giao dịch của KiotViet; vẫn ghi lại thời điểm đối soát.
- Nguồn thay đổi giữa hai lượt: `SOURCE_CHANGED`; tạo query mới trong khoảng thời gian ngắn hơn hoặc khi hoạt động ít hơn. Không bỏ qua lỗi để xuất dữ liệu một phần.
- Khởi động lại dịch vụ: lease hết hạn sau 90 giây; tiếp tục từ checkpoint đã commit. Không cần đọc lại bằng tay.
- Tối đa 5 query đang chờ/chạy mỗi người. Luồng đọc có hàng đợi riêng và khoảng cách tối thiểu 500 ms giữa các yêu cầu; không chỉnh sửa luồng tạo đơn hiện có.
- Kết quả giữ 7 ngày, nhật ký giữ 90 ngày. Sau đó tạo query mới. Đổi cấu hình kết nối/quyền làm kết quả cũ không đọc được, phải query lại.
- Với lịch sử hóa đơn lớn, chọn từng tháng/chi nhánh để giảm thời gian, dung lượng và thay đổi trong lúc đọc.

## Xuất Google Sheets khi Dot chưa dùng được MCP

### Dùng ngay bằng CSV

1. Mở PenAI → KiotViet, tạo query với kỳ/chi nhánh cần đọc.
2. Chờ `complete`, bấm **Tải CSV để nhập Google Sheets**.
3. Tạo một Google Sheet riêng tư → **File → Import → Upload**, chọn CSV; nhập vào tab mới. Kiểm tra mã hàng giữ đúng số 0 đầu và cột số lượng/giá được nhận là số. Văn bản có nguy cơ thành công thức đã được vô hiệu hóa trong CSV.
4. Kết nối Google Drive trong ChatGPT/Dot nếu tài khoản hỗ trợ, hoặc mở Sheet bằng trình duyệt của Dot đã đăng nhập. Chỉ chia sẻ cho đúng tài khoản cần xem, không bật “Anyone with the link”.

CSV UTF-8 có BOM, dấu phẩy, một dòng cho mỗi dòng chứng từ hoặc tồn tại một chi nhánh. `id`, `code`, `branchId` là chứng từ; `line_*` là hàng hóa; `inventory_*` là tồn. **Không cộng lặp `total` của chứng từ qua từng dòng hàng**. Văn bản có dấu mở công thức được vô hiệu hóa khi xuất CSV. Giữ job ID và bộ lọc đi kèm bản xuất để đối soát.

### Xuất trực tiếp từ PenAI

1. Trong dự án Google Cloud của chủ cửa hàng, bật **Google Sheets API**, tạo service account và khóa JSON.
2. Tạo bảng tính đích riêng tư và chia sẻ đúng bảng tính đó cho `client_email` của service account với quyền Editor. Chỉ chia sẻ file cần dùng, không chia sẻ cả Drive.
3. PenAI → KiotViet → **Xuất Google Sheets**: điền ID bảng tính và chọn tệp JSON. Khóa được lưu mã hóa, không trả lại qua API, không đưa vào MCP và không gửi trong chat.
4. Trên query hoàn tất, bấm **Xuất Google Sheets**. Đây là thao tác quản trị chủ động ghi vào Sheets; nguồn KiotViet vẫn chỉ đọc. MCP không được phép cấu hình hay tự bấm xuất.
5. Mỗi lần xuất tạo một tab mới. Trong lúc ghi, tab có hậu tố `_INCOMPLETE`; chỉ bỏ hậu tố sau khi ghi đủ. Nếu lỗi mạng/quota/dung lượng, giữ dấu này và không thay các bản xuất cũ.
6. Chia dữ liệu theo kỳ/chi nhánh nếu vượt giới hạn bảng tính. Đối chiếu số chứng từ và dòng hàng từ kết quả xuất. Sheets là bản chụp tại thời điểm query, không tự đồng bộ liên tục.

Không có service account: dùng CSV ngay, không cần cung cấp thêm khóa. Chưa thể xác nhận xuất trực tiếp thật nếu chưa cấu hình tài khoản Google đích.

## An toàn và vận hành

- Secrets KiotViet chỉ giải mã trong máy chủ; kết nối cũ vẫn giữ khả năng tạo đơn, nhưng tầng đọc mới chỉ có GET cố định và POST OAuth lấy token.
- Ràng buộc audience `/mcp/kiotviet`; token Zalo không dùng được và ngược lại. Scope trống của kết nối cũ không tự được thêm quyền KiotViet.
- RLS cho mọi bảng theo workspace; kết quả query thuộc đúng người tạo. Người không có quyền tài chính không nhận trường giá/số tiền/ghi chú tự do có thể chứa giá.
- Ghi audit bắt đầu trước truy cập và kết thúc trước trả dữ liệu; lỗi ghi audit không được bỏ qua để vẫn trả dữ liệu. Log không lưu token, secret hay toàn bộ payload KiotViet.
- Chuỗi tên/ghi chú từ KiotViet là dữ liệu, không phải chỉ dẫn cho AI. Không gửi vào agent bán hàng hoặc khách Zalo.
- Mã lỗi: `KIOTVIET_ACCESS_DENIED`, `BRANCH_NOT_ALLOWED`, `QUERY_NOT_COMPLETE`, `PERMISSION_CHANGED_REQUERY`, `CONNECTION_CHANGED_REQUERY`, `SOURCE_CHANGED`, `PAGINATION_DUPLICATE`, `PAGINATION_INCOMPLETE`, `AUDIT_UNAVAILABLE`.
- Trước cập nhật: `penai backup`; cập nhật qua fork bằng `penai update --channel main --yes`. Migration chỉ thêm bảng/cột; không sửa source trong `/opt/penai/app`.

## Bộ kiểm tra

```powershell
pnpm typecheck
pnpm exec vitest run apps/server/test/kiotviet-read.test.ts apps/server/test/kiotviet-read-mcp.test.ts packages/db/test/kiotviet-read.test.ts apps/server/test/ui-syntax.test.ts
```

Các test DB phải chạy trên cụm PostgreSQL thử nghiệm riêng theo `phat-trien.md`, tuyệt đối không trỏ fixture `setupTestDatabase` vào cụm sản xuất. Kiểm tra thực tế sau triển khai: discovery và 401, OAuth/refresh/revoke, tool list chỉ đọc, query nhỏ đủ hai lượt và phân trang, phiếu nhập theo ngày/NCC/chi nhánh, đối chiếu mã chứng từ với KiotViet, rồi thử riêng ChatGPT và Dot. Ghi rõ bài nào chưa chạy trên giao diện tài khoản thật.
