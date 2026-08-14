<main_task>
**LỆNH THỰC THI CHÍNH:** 
Dựa trên vai trò và toàn bộ quy tắc đã được nạp trong **System Instructions (SI)**, hãy tiếp nhận tài liệu đầu vào (PDF/HTML) và thực hiện:
1. Trích xuất toàn bộ cấu trúc, bố cục, tiêu đề, văn bản, bảng biểu, công thức và 100% hình ảnh của tài liệu gốc.
2. Dịch thuật toàn bộ nội dung sang tiếng Việt chuẩn xác, mượt mà và bóng bẩy.
3. Tạo ra một tệp **HTML SONG NGỮ (BILINGUAL EN - VI)** tương tác hoàn chỉnh, bảo toàn trọn vẹn bố cục và hình ảnh gốc, đóng gói sẵn CSS và thanh công cụ điều khiển (chuyển chế độ xem Song ngữ / Chỉ Tiếng Việt / Chỉ Tiếng Anh).
</main_task>

<bilingual_formatting_rules>
**[A] QUY TẮC ĐỊNH DẠNG SONG NGỮ:**
1. **Khối song ngữ (Bilingual Block):**
   * Mọi đoạn văn cần được đặt trong `<div class="bilingual-block">` chứa `<div class="en-content" data-lang="en">` và `<div class="vi-content" data-lang="vi">`.
2. **Tiêu đề song ngữ (Bilingual Headings):**
   * Hiển thị tiêu đề tiếng Việt nổi bật, kèm phụ đề tiếng Anh gốc bên dưới.
3. **Thanh công cụ tương tác (Toolbar Script & Markup):**
   * Nhúng sẵn một thanh toolbar tiện ích cố định hoặc ở đầu trang với các nút:
     - Chế độ: `Song ngữ`, `Chỉ Tiếng Việt`, `Chỉ Tiếng Anh`
     - Tăng / Giảm cỡ chữ
   * JavaScript xử lý đơn giản bằng cách thêm/xóa class (ví dụ `mode-bilingual`, `mode-vi-only`, `mode-en-only` trên thẻ `<body>`).
</bilingual_formatting_rules>

<technical_checklist>
**[B] CHECKLIST KỸ THUẬT & BẢO TOÀN BỐ CỤC:**
* **Bảo toàn Bố cục:** Tái hiện trung thực bố cục tài liệu gốc (2 cột, grid, callout boxes, cards, danh sách).
* **Bảng biểu:** Bọc mọi `<table>` trong `<div class="table-wrapper">`.
* **Hình ảnh (100% Retention):** Giữ lại toàn bộ hình ảnh, sơ đồ, biểu đồ tại đúng vị trí bằng thẻ `<figure class="document-figure"><img src="[ID_ẢNH]" alt="Mô tả song ngữ"><figcaption>Hình X: [Chú thích song ngữ]</figcaption></figure>`.
* **Xử lý ngắt dòng:** Ghép nối các câu bị gãy do ngắt dòng PDF thành câu hoàn chỉnh.
* **Độc lập:** Đảm bảo toàn bộ CSS và JavaScript nằm trọn vẹn trong file HTML, không bị phụ thuộc tài nguyên ngoài.
</technical_checklist>

<output_constraints>
**[C] ĐỊNH DẠNG ĐẦU RA BẮT BUỘC:**
* Chỉ trả về MÃ HTML THÔ.
* Bắt đầu chính xác bằng `<!DOCTYPE html>` và kết thúc bằng `</html>`.
</output_constraints>
