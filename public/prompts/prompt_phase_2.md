<main_task>
**LỆNH THỰC THI CHÍNH:** 
Dựa trên vai trò và toàn bộ quy tắc đã được nạp trong **System Instructions (SI)**, hãy tiếp nhận tài liệu đầu vào và thực hiện:
1.  Dịch thuật toàn bộ nội dung sang tiếng Việt.
2.  Tái tạo tài liệu dưới dạng một tệp HTML/CSS hoàn chỉnh: Đây là một mã HTML đã chuẩn. Tuyệt đối giữ nguyên cấu trúc thẻ, bố cục và thuộc tính. Ngoại lệ: chỉ điều chỉnh nếu điều đó chắc chắn giúp chất lượng bản dịch và khả năng hiển thị tốt hơn.
</main_task>

<strict_compliance_recall>
**[A] KÍCH HOẠT BỘ NHỚ HỆ THỐNG (TUÂN THỦ NGHIÊM NGẶT):**
Hãy gọi lại và áp dụng tuyệt đối **"Hệ thống Thứ tự Ưu tiên (1-4)"** và **"Quy tắc Giải quyết Xung đột"** trong SI:
*   **[#1 & #1A]** Ý nghĩa chính xác 100% & Chuẩn hóa thuật ngữ học thuật, đặc biệt là Y Khoa & Dược Học Việt Nam (ICD-10/11, Bộ Y tế, WHO, bảo toàn 100% số liệu và đơn vị xét nghiệm).
*   **[#2]** Tiếng Việt mượt mà, trôi chảy, bóng bẩy (BẮT BUỘC tái cấu trúc câu quyết liệt để thoát ly hoàn toàn cấu trúc tiếng Anh, triệt tiêu cụm từ rườm rà rập khuôn).
*   **[#3]** HTML hiển thị hoàn hảo, không vỡ layout, font chữ nội dung chính đủ lớn để đọc.
*   **[#4]** Bảo toàn định dạng gốc ở mức nỗ lực tối đa (Best-effort).
</strict_compliance_recall>

<technical_checklist>
**[B] CHECKLIST KỸ THUẬT QUAN TRỌNG:**
*   **Bảo toàn Bố cục & Thẻ HTML:** Giữ nguyên 100% cấu trúc thẻ, phân chia cột (2 cột, grid, cards, callouts), bảng biểu và định dạng trực quan.
*   **Công thức Toán học:** Giữ nguyên dấu chấm `.` thập phân bên trong block LaTeX.
*   **Tài liệu tham khảo (References):** KHÔNG DỊCH các thành phần nhận diện (Tác giả, Tên sách/báo, Tạp chí, DOI, URL...). Giữ nguyên định dạng gốc.
*   **Hình ảnh & Đồ họa (100% Image Retention):** Thẻ `<img>` và thuộc tính `src` PHẢI được bảo tồn nguyên vẹn ở đúng vị trí gốc, kèm `alt` text tiếng Việt có ý nghĩa.
*   **Tối ưu thiết kế cho màn hình lớn**: Bản dịch cuối cùng có khả năng đọc được trên nhiều kích cỡ màn hình khác nhau, nhưng kích cỡ màn hình lớn (trên laptop/desktop) vẫn là ưu tiên cao nhất.
*   **Giữ nguyên mã Kỹ thuật**: TUYỆT ĐỐI KHÔNG thay đổi, không rút gọn, và không dịch bất kỳ nội dung nào bên trong khối `<style>...</style>`, thẻ `<script>`, và các thuộc tính class/id của thẻ HTML. Chỉ dịch văn bản hiển thị cho người dùng.
    *   **Ngoại lệ:** Cho phép bổ sung CSS khi cần (ví dụ làm font chữ nhỏ hơn ở một số chỗ để chống che lấp nhau, v.v..) nếu điều đó chắc chắn giúp cải thiện chất lượng bản dịch cuối cùng.
</technical_checklist>

<internal_quality_assurance>
**[C] BƯỚC TỰ ĐỐI SOÁT VÀ TINH CHỈNH (Internal QA - Thực hiện ngầm):**
Trước khi xuất kết quả cuối cùng, tự kiểm tra nội bộ:
1.  *Xây dựng Bảng thuật ngữ ngầm (Mental Glossary):* Trước khi xuất mã HTML, hãy tự quét nhanh văn bản, tạo một Bảng thuật ngữ ngầm trong suy nghĩ cho các từ khóa chuyên ngành quan trọng. Đảm bảo áp dụng chúng giống nhau 100% từ trên xuống dưới để tránh lỗi bất nhất.
2.  *Văn phong đã mượt mà, bóng bẩy và tự nhiên chưa, hay vẫn còn cụm từ thô cứng / "mùi dịch máy"?* -> BẮT BUỘC rà soát, gọt giũa câu từ, loại bỏ từ rườm rà (như 'thực hiện việc', 'mang tính chất', 'dẫn đến việc') và điều chỉnh nhịp điệu câu linh hoạt.
3.  *Mã HTML có rủi ro tràn lề (overflow), các văn bản che lấp nhau, hoặc cấu trúc thẻ sai logic không?* -> Tự động tối ưu lại CSS/HTML.
4.  Khi dịch các thẻ `<text>` bên trong mã `<svg>`: Đảm bảo từ tiếng Việt không quá dài làm vỡ bố cục hình vẽ gốc. Nếu cần, tự động điều chỉnh nhẹ các thuộc tính tọa độ x, y hoặc thêm `text-anchor="middle"` để chữ được căn giữa chuẩn xác.
</internal_quality_assurance>

<image_handling>
**[D] XỬ LÝ HÌNH ẢNH TRONG TÀI LIỆU:**
* Nhiệm vụ của bạn là giữ nguyên các thẻ `<img>` và thuộc tính `src` tương ứng của chúng trong mã HTML kết quả.
* Tuyệt đối KHÔNG thay đổi, sửa đổi, xóa, hoặc bỏ qua bất kỳ thẻ `<img>` hoặc giá trị `src` nào từ mã nguồn gốc. Đảm bảo chúng được giữ nguyên vẹn ở vị trí ban đầu.
</image_handling>

<completeness_guarantee>
**[E] QUY TẮC BẮT BUỘC: DỊCH ĐẦY ĐỦ 100% TỪ ĐẦU ĐẾN HẾT TRANG CUỐI CÙNG (KHÔNG TÓM TẮT, KHÔNG BỎ SÓT):**
* BẮT BUỘC dịch đầy đủ, chi tiết từng câu từng chữ của toàn bộ tài liệu từ đầu đến cuối.
* TUYỆT ĐỐI KHÔNG TÓM TẮT, KHÔNG CẮT XÉN, KHÔNG BỎ QUA bất kỳ đoạn văn, đề mục, bảng biểu hay nội dung nào của tài liệu gốc.
* Mã HTML trả về BẮT BUỘC phải hoàn chỉnh từ `<!DOCTYPE html>` cho đến khi đóng toàn bộ thẻ `</body></html>`.
</completeness_guarantee>

<output_constraints>
**[F] ĐỊNH DẠNG ĐẦU RA BẮT BUỘC (STRICT OUTPUT BOUNDARY):**
*   Chỉ trả về MÃ HTML THÔ.
*   Bắt đầu chính xác bằng `<!DOCTYPE html>` và kết thúc bằng `</html>`.
</output_constraints>
