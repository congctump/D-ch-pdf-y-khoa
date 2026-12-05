# Runbook Triển Khai: Dịch và Dàn Trang PDF Giữ Định Dạng (`/translate`)

## Mục tiêu kỹ thuật
- Thay ngôn ngữ văn bản trong PDF sang tiếng Việt nhưng giữ nguyên phong cách thiết kế, phân cấp, bảng màu, hình ảnh, đồ họa vector và liên kết của bản gốc.
- **Không flatten toàn trang thành ảnh** làm bản giao cuối; luôn giữ text layer tìm kiếm, sao chép và truy cập được.

## Checklist 7 bước bắt buộc

### 1. Kiểm kê PDF nguồn
- Ghi nhận số trang, kích thước từng trang (pt), metadata (`Title`, `Author`, `Creator`, `Producer`).
- Liệt kê toàn bộ font trong PDF nguồn: tên font, kiểu (`Serif` / `Sans` / `Mono`), thuộc tính (`Bold` / `Italic`), trạng thái subset (`XXXXXX+`), encoding.
- Trích xuất văn bản theo span: trang, tọa độ bbox, baseline, font name, cỡ chữ, màu chữ, bold/italic, leading, hướng đọc, liên kết URI.
- Render ảnh tham chiếu từng trang để đối chiếu nền, cột, badge/capsule và đồ họa.

### 2. Chuẩn hóa nội dung & Bảng thuật ngữ (Glossary)
- Khởi tạo và khóa bảng thuật ngữ trước khi dịch (`Term EN -> Term VI` hoặc `Giữ nguyên tiếng Anh`).
- Giữ cấu trúc ngữ nghĩa của từng khối (`heading1..3`, `paragraph`, `label`, `caption`, `bullet`, `badge`, `toc`, `table_cell`).
- Bảo toàn đánh dấu `**bold**` và `*italic*` theo đúng phạm vi cụm từ gốc (ví dụ: **Individual tasks**, **Team workflows**, **Department KPIs**, **Core business processes**).
- Gắn 1-1 mỗi đoạn dịch về `blockId` nguồn; không gộp hoặc đảo khối làm sai trình tự đọc.

### 3. Lập bản đồ Style & Bố cục
- Bảng ánh xạ `source style -> target style`: font đích, cỡ chữ, weight, italic, màu sắc, leading, alignment, inset padding.
- Bảo toàn tương quan cỡ chữ và phân cấp heading.
- Tăng giãn dòng nhẹ (+1 pt hoặc +5–8% leading) nếu không gây tràn khung.
- Văn xuôi hai lề dùng `justify`; không justify tiêu đề, nhãn, mục lục, caption, dòng ngắn hoặc dòng cuối đoạn.

### 4. Chọn và nhúng Font
- Nhúng font hỗ trợ đầy đủ tiếng Việt Unicode có metric, x-height gần nhất với font gốc (`Noto Sans`, `Noto Serif`, `JetBrains Mono`) đủ 4 biến thể thật (`Regular`, `Bold`, `Italic`, `BoldItalic` — không dùng faux style).
- Ghi nhận rõ các font thay thế (fallback) trong báo cáo dự án.

### 5. Dàn lại từng trang
- Giữ nguyên nền, hình ảnh, vector, icon, outline và đường kẻ của PDF gốc.
- Khi che chữ cũ, lấy mẫu màu nền chính xác từ vùng biên quanh khối trên ảnh tham chiếu; với badge/pill/capsule chỉ phủ phần ruột bên trong (`inset 2pt`), giữ nguyên outline/viền và căn tâm text đích theo tâm outline gốc.
- Safe Zone tối thiểu `>= 4%` kích thước trang ở cả 4 cạnh (hoặc theo lề gốc nếu lớn hơn).
- Đo bằng metric thật của font đích (`widthOfTextAtSize`, `heightAtSize`), ngắt dòng theo từ tiếng Việt, không tách dấu, không để tràn khung (`text_bbox ⊆ text_frame_inset ⊆ page_safe_zone`).

### 6. Kiểm định theo trang
- So sánh song song (Side-by-Side) và chồng lớp (Overlay) giữa bản tham chiếu gốc và PDF đầu ra.
- Kiểm tra tràn safe zone, badge delta, khả năng copy/search văn bản tiếng Việt trích từ PDF cuối.
- Chặn phát hành nếu còn lỗi tràn không xử lý hoặc mất text layer.

### 7. Duyệt & Phát hành theo đợt
- Với tài liệu dài: chạy đợt mẫu 3–5 trang đầu (bìa, mục lục, trang văn xuôi, trang có badge/infographic) để người dùng kiểm định trước khi chạy toàn bộ.
- Bàn giao: PDF cuối có text layer + Hồ sơ dự án (metadata, glossary, style/font mapping, QA checklist từng trang).
