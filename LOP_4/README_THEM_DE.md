# Tài liệu Trạng Nguyên Tiếng Việt Lớp 4

Thư mục này đã được nạp đầy đủ **14 Bộ Đề Thi Hương + 200 Câu Tổng Hợp (620 câu hỏi)** kèm **136 hình ảnh minh họa** cắt từ tài liệu gốc:
- `data/data_init.js`: Khởi tạo dữ liệu Lớp 4.
- `data/de_01_05.js`: Đề số 1 → Đề số 5.
- `data/de_06_10.js`: Đề số 6 → Đề số 10.
- `data/de_11_14.js`: Đề số 11 → Đề số 14.
- `data/tong_hop_200.js`: 10 chặng ôn tổng hợp (Câu 1–200).
- `assets/crops/`: Toàn bộ hình minh họa & đoạn văn/thơ cắt từ đề gốc.

## Khi muốn bổ sung thêm đề mới (ví dụ Thi Hội, Thi Đình)
1. Tạo file `.js` mới trong `LOP_4/data/` (ví dụ `thi_hoi_01.js`) với `window.TNTV_DATA.exams.push(...[ ... ]);` (đặt `id` câu hỏi không trùng, ví dụ `l4-hoi1-q1`).
2. Thêm đường dẫn `"data/thi_hoi_01.js"` vào mảng `dataFiles` của khối `"lop4"` trong `data/grades.js` ở thư mục gốc.

## Khi muốn bật giọng đọc cô Hoài My offline cho Lớp 4
1. Chạy `python tao_giong_hoai_my.py --grade lop4` ở thư mục gốc để sinh file `.mp3` vào `LOP_4/assets/audio/`.
2. Đổi `hasOfflineAudio: true` và `voiceLabel: "Hoài My"` trong `data/grades.js` (mục `lop4`).
