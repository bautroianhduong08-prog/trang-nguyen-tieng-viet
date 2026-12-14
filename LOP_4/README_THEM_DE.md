# Hướng dẫn thêm đề Trạng Nguyên Tiếng Việt Lớp 4

## 1. Thêm file dữ liệu đề mới
Đặt file `.js` mới vào thư mục `LOP_4/data/` (ví dụ `de_01_05.js`), sử dụng cấu trúc:

```js
window.TNTV_DATA.exams.push(...[
  {
    "id": "lop4-de-1",
    "title": "Đề số 1",
    "subtitle": "30 câu hỏi • Vòng Thi Hương",
    "durationMinutes": 30,
    "questions": [
      // Danh sách câu hỏi (mcq, fill_blank, matching, categorize, order, highlight)
    ]
  }
]);
```

Nếu có phần **chuyên đề / tổng hợp** (hiển thị ở tab thứ 2), dùng `window.TNTV_DATA.stages.push(...[ ... ])`.

> Lưu ý: Đặt `id` câu hỏi không trùng với Lớp 1 (nên đặt tiền tố `l4-`, ví dụ `l4-d1-q1`).

## 2. Khai báo file trong `data/grades.js`
Mở file `data/grades.js` ở thư mục gốc, tìm mục `"id": "lop4"` và thêm đường dẫn file vào mảng `dataFiles`:

```js
dataFiles: [
  "data/data_init.js",
  "data/de_01_05.js"
]
```

## 3. Hình ảnh & Âm thanh (tuỳ chọn)
- Hình ảnh câu hỏi đặt tại `LOP_4/assets/crops/...` và khai báo trong dữ liệu là `"img": "assets/crops/ten_anh.jpg"`.
- Nếu tạo file đọc đề `.mp3` đặt tại `LOP_4/assets/audio/<question_id>.mp3` và bật `hasOfflineAudio: true` trong `data/grades.js`. Khi chưa có `.mp3`, web tự dùng giọng đọc tiếng Việt của trình duyệt.
