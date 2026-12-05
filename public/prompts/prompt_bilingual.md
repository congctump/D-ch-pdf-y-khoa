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
   * Hiển thị tiêu đề tiếng Việt nổi bật, kèm phụ đề tiếng Anh gốc bên dưới. **Tôn trọng tuyệt đối màu sắc chữ (`color`) và độ đậm (`font-weight: 700` / `<strong>`) của tiêu đề trong tài liệu gốc**, không làm mất màu hoặc mất in đậm khi dịch sang tiếng Việt.
3. **Thanh công cụ tương tác (Toolbar Script & Markup):**
   * Nhúng sẵn một thanh toolbar tiện ích cố định hoặc ở đầu trang với các nút:
     - Chế độ: `Song ngữ`, `Chỉ Tiếng Việt`, `Chỉ Tiếng Anh`
     - Tăng / Giảm cỡ chữ
   * JavaScript xử lý đơn giản bằng cách thêm/xóa class (ví dụ `mode-bilingual`, `mode-vi-only`, `mode-en-only` trên thẻ `<body>`).
</bilingual_formatting_rules>

<technical_checklist>
**[B] CHECKLIST KỸ THUẬT & BẢO TOÀN BỐ CỤC:**
* **Bảo toàn Bố cục & Khoảng cách Cột:** Tái hiện trung thực bố cục tài liệu gốc (2 cột, grid, callout boxes, cards, danh sách). Các bố cục 2 cột (`.grid-2col`, `.flex-columns`, `.bilingual-block`) phải có khoảng cách cột rộng thoáng (`column-gap: 2rem` trở lên) để 2 cột không dính sát vào nhau.
* **Bảng biểu:** Bọc mọi `<table>` trong `<div class="table-wrapper">`.
* **Hình ảnh (100% Retention):** Giữ lại toàn bộ hình ảnh, sơ đồ, biểu đồ tại đúng vị trí bằng thẻ `<figure class="document-figure"><img src="[ID_ẢNH]" alt="Mô tả song ngữ"><figcaption>Hình X: [Chú thích song ngữ]</figcaption></figure>`.
* **Xử lý ngắt dòng:** Ghép nối các câu bị gãy do ngắt dòng PDF thành câu hoàn chỉnh.
* **Độc lập:** Đảm bảo toàn bộ CSS và JavaScript nằm trọn vẹn trong file HTML, không bị phụ thuộc tài nguyên ngoài.
</technical_checklist>

<completeness_guarantee>
**[C] QUY TẮC BẮT BUỘC: DỊCH ĐẦY ĐỦ 100% TỪ ĐẦU ĐẾN HẾT TRANG CUỐI CÙNG (KHÔNG TÓM TẮT, KHÔNG BỎ SÓT):**
* BẮT BUỘC dịch đầy đủ, chi tiết từng câu từng chữ của toàn bộ tài liệu từ trang/dòng đầu tiên đến trang/dòng cuối cùng theo định dạng song ngữ.
* TUYỆT ĐỐI KHÔNG TÓM TẮT, KHÔNG CẮT XÉN, KHÔNG BỎ QUA bất kỳ đoạn văn, đề mục, bảng biểu hay nội dung nào của tài liệu gốc.
* Mã HTML trả về BẮT BUỘC phải hoàn chỉnh từ `<!DOCTYPE html>` cho đến khi đóng toàn bộ thẻ `</body></html>`.
</completeness_guarantee>

<output_constraints>
**[D] ĐỊNH DẠNG ĐẦU RA BẮT BUỘC:**
* Chỉ trả về MÃ HTML THÔ.
* Bắt đầu chính xác bằng `<!DOCTYPE html>` và kết thúc bằng `</html>`.
</output_constraints>
