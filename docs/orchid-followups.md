# Bàn giao đơn cần báo lại trên Hot 1, 4, 6

Dùng migration 0062. Không nhập hồi tố các tin cũ.

## Người trực Inbox

1. Mở **Cần báo lại** trong Inbox. Trên màn hình nhỏ, mở **Thêm**. Chọn kênh có việc. Bộ đếm tổng cập nhật mỗi 30 giây khi Inbox hiển thị. Mốc 15 phút là ngưỡng nhắc tạm chọn, không phải cam kết với khách. Bấm **Tải lại** để cập nhật danh sách đang mở.
2. **Nhận việc** rồi **Mở hội thoại**. Đối chiếu ảnh, mẫu, số cành, màu, địa chỉ, lời dặn, ngày và giờ theo giờ Việt Nam. Dòng “Khách muốn giao” chỉ ghi yêu cầu. Xem lại tin gốc kể cả khi hệ thống không tách được giờ.
3. Hỏi người phụ trách cắm hoa về mẫu, hoa sẵn và giờ hoàn thành. Kiểm tra địa chỉ, phí, thời gian di chuyển và giờ nhận với người phụ trách giao. Ghi rõ ai xác nhận, thời điểm và phương án. Nếu khác yêu cầu, trao đổi và được khách đồng ý trước khi đánh dấu làm được. Lưu kiểm tra trước khi báo kết quả.
4. Với đơn đặt, kiểm tra phiếu trên KiotViet và thông báo **Phan Don Cam Hoa**. Ảnh trong **Đã lên bill** không thay cho thông báo phân đơn. Khi lỗi không rõ đã tạo chưa, tra phiếu trước, tránh tạo lại. Nếu thiếu dữ kiện như phí giao, xác minh rồi dùng quy trình nhân viên hiện có. Bảng không tạo đơn, sửa phiếu hay gửi tin.
5. Bấm **Đối chiếu phiếu và báo nhóm**. Cần phiếu có mã, ID và trạng thái thành công trong PenAI, đúng kênh và hội thoại, cùng bản ghi phân đơn thành công của lượt đó. Nếu phải báo nhóm thủ công, dùng mã bàn giao hiện trong bảng kèm nội dung đơn thực tế ở đúng nhóm, qua tài khoản của kênh. Không báo lại máy móc nếu nhóm đã nhận. Nếu thiếu liên kết, giữ việc mở và chuyển quản trị đối chiếu. Không dùng mã phiếu khác để đóng việc.
6. Sau khi đối chiếu thành công, nhân viên trả lời trong hội thoại đúng khách. Ví dụ khi đã kiểm tra đủ “Dạ chị, bên em đã chốt mẫu chị gửi, giao lúc 9 giờ sáng mai ạ.” Quay lại bảng, tải lại và chọn tin báo kết quả vừa gửi rồi ghi đã chốt. Khi sửa kết quả kiểm tra phải đối chiếu và báo lại theo kết quả mới. Nếu không làm được, báo khách, chọn tin đó và ghi lý do không chốt. Với lời dặn hoặc câu hỏi giờ giao, ghi đã báo lại sau khi xử lý, không tạo đơn mới chỉ để đóng việc.
7. Cuối ca rà soát việc đang mở. Người nhận có thể trả việc về hàng chờ cho ca sau. Quản trị workspace cũng có quyền trả việc. Ca sau cần nhận việc và đọc ghi chú trước khi tiếp tục. Kiểm tra mục **Đã xử lý** để tra kết quả và mã tin.

Hàng chờ nhắc người có quyền đang mở Inbox. Không gửi cảnh báo riêng, không tự phân nhân viên, không kiểm tra lịch xe hoặc tồn kho theo mẫu, không tự báo kết quả thay người trực. Tin lưu trên Inbox có mã là bằng chứng ghi nhận gửi, không chứng minh khách đã đọc. Nội dung kiểm tra do nhân viên chịu trách nhiệm xác minh. Bảng chỉ đối chiếu bản ghi nội bộ, không tra trực tiếp trạng thái mới nhất bên KiotViet. Một việc ứng với một tin nguồn, nên nhiều tin bổ sung có thể tạo các việc riêng.

## Thử tích hợp an toàn trước khi triển khai

- Chỉ dùng môi trường thử riêng có PostgreSQL và các extension cần thiết. Không dùng VPS đang phục vụ, dữ liệu sao chép, thông tin đăng nhập, phiên Zalo, OAuth, token hay khóa thật. Không chạy trình khởi tạo có thể xóa database dùng chung. Kiểm tra địa chỉ DB chỉ trỏ tới instance thử dùng một lần. Chặn mạng đi trừ DB thử và dịch vụ giả nội bộ.
- Dùng kho dữ liệu mới, áp dụng migrations đến 0062. Tạo hai workspace giả, người trực được và không được gán kênh, quản trị, hai phiên trình duyệt. Tạo kênh giả theo ID trong cấu hình thử ở DB riêng, tuyệt đối không kết nối adapter thật. Tắt listener bên ngoài, cron, MISA và mọi gửi thật. Thay Zalo, KiotViet, bộ phân loại, ảnh mẫu và tuyến đường bằng đối tượng giả có nhật ký. Chặn mọi lời gọi không có trong kịch bản.
- Bơm ảnh giả rồi tin “Đặt một đơn giống vậy và giao 9 giờ sáng mai”. Thử tin ảnh và giờ gửi tách, tin lặp cùng ID, sát nửa đêm, AI tạm dừng, lỗi tải ảnh và thiếu cấu hình. Kiểm tra một việc cho mỗi mã tin, đúng kênh, đúng ngày, đúng hội thoại. Gửi lại cùng ID sau khi đóng không được tạo việc mới. Không chạy lại lịch sử thật.
- Thử hai nhân viên nhận cùng lúc, điều hướng từ kênh khác, mở lại sau khởi động, đổi ca, mất kết nối, cập nhật bộ đếm và mốc nhắc. Kiểm tra RLS và API từ workspace/kênh khác, tài khoản xem, yêu cầu sửa phiên bản cũ. Thử cả điện thoại và máy tính.
- Lần lượt giả lập báo nhóm lỗi, thiếu phí, KiotViet timeout, mã sai, phiếu cũ, thông báo sai nhóm, lệnh gửi lại và tin thu hồi. Việc phải còn mở. Lời dạ, tin AI, tin khác khách hoặc trước khi đối chiếu không được đóng đơn. Chỉ khi đủ hai bằng chứng, nhân viên đã xác minh và đã gửi kết quả qua adapter giả mới ghi đã chốt. Thử riêng nhánh không chốt có lý do và nhánh chỉ dặn chụp ảnh.
- Kiểm tra lịch sử thao tác, số lần gọi các adapter giả, không có kết nối ra ngoài và không có gửi trùng. Dừng thử nếu thấy đích thật. Ghi lại kết quả kiểm thử.
