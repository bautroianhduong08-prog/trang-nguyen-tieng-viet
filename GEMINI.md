# Quy tắc làm việc của dự án Trạng Nguyên Tiếng Việt

## 1. Bắt buộc lên PLAN REVIEW trước khi thực hiện
- Với **mọi yêu cầu mới** từ người dùng, luôn khảo sát hiện trạng (chỉ đọc) và trình bày **PLAN REVIEW** rõ ràng để người dùng duyệt trước khi sửa/tạo file, cài đặt công cụ, hoặc commit/push Git.
- Chỉ bắt đầu thực hiện các thay đổi sau khi người dùng xác nhận đồng ý phương án.

## 2. Quy chuẩn OCR & kiểm tra đề, đáp án
- Khi đối soát đề và đáp án từ PDF/ảnh gốc (`PHẦN ĐỀ` và `PHẦN ĐÁP`), **bắt buộc phân biệt rõ chữ in đậm (`**...**`), chữ in nghiêng (`*...*`), chữ gạch chân (`<u>...</u>`) và chữ thường** ở cả phần đề bài lẫn phần đáp án.
- Tách bạch rõ:
  - Định dạng có sẵn trong `PHẦN ĐỀ` là thuộc **nội dung đề bài / phương án** và phải được giữ nguyên trong dữ liệu (`passage`, `template`, `prompt`, `subprompt`, `options`,...).
  - Định dạng **in đậm / gạch chân / tô màu / điền sẵn / mũi tên** xuất hiện thêm ở `PHẦN ĐÁP` so với `PHẦN ĐỀ` là **đáp án đúng**.
- Kiểm tra toàn bộ ảnh cắt (`assets/crops/*.jpg`) để đảm bảo không cắt thiếu dòng, không lẫn đề khác và không làm lộ đáp án in đậm từ đề gốc.
- Nếu phát hiện tài liệu PDF gốc in sai kiến thức Tiếng Việt, ưu tiên sửa theo đáp án Tiếng Việt chuẩn, ghi chú rõ trong `explain` và liệt kê riêng trong báo cáo nghiệm thu.

## 3. Bảo toàn dữ liệu học tập của bé & đưa lên Git
- Không tự ý thay đổi `STORAGE_KEY` (`tntv_progress_v3`), `DRAFTS_KEY` (`tntv_drafts_v1`), `exam.id`, `stage.id` hoặc các `question.id` đang hợp lệ để giữ nguyên tiến độ làm bài trên trình duyệt.
- Duy trì tương thích với cơ chế sao lưu/khôi phục tiến độ (`data/progress_backup.js` và nút `💾 Sao lưu`).

## 4. Kiểm thử trước khi hoàn tất
- Chạy kiểm tra tự động cú pháp JS (`node -c`), nạp dữ liệu bằng Node VM cho cả Lớp 1 và Lớp 4, và kiểm tra tính hợp lệ của toàn bộ JSON, đáp án, ảnh minh họa, thẻ định dạng trước khi commit/push lên Git.
