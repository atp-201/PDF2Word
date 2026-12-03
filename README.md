# PDF2Word Suite — Bộ công cụ PDF & OCR miễn phí 100% trên trình duyệt

Ứng dụng web tĩnh **100% chạy trên trình duyệt** (không cần server/backend, không giới hạn lượt) gồm **7 công cụ xử lý PDF hoàn chỉnh**:

1. **PDF → Word (`.docx`)**: Chuyển PDF thường & PDF scan sang Word chuẩn thể thức A4 Nghị định 30 (lề Trên 2cm / Dưới 2cm / Trái 3cm / Phải 1,5cm, Times New Roman 14pt, đánh số trang trên giữa trống trang 1 & giữ số trang không liên tục, Footnote, OCR 10 ngôn ngữ, nhận diện bảng biểu & khổ ngang, lọc dấu đỏ).
2. **Gộp PDF & Word (`.docx`)**: Ghép nhiều file PDF và Word (`.docx`) thành 1 file PDF hoàn chỉnh, tự động chuyển trang Word sang khổ A4 (dọc/ngang), kéo thả hoặc bấm ↑/↓ để đổi thứ tự ghép và xem trước trước khi tải.
3. **Tách PDF**: Tách theo nhiều nhóm trang (`1-2; 3-5; 6`), trích xuất 1 khoảng trang, hoặc tách lẻ từng trang ra file `.zip`.
4. **Xóa trang PDF**: Chọn trực quan các trang cần xóa trên lưới xem trước hoặc nhập khoảng trang.
5. **Xoay trang PDF**: Xoay riêng từng trang ±90° hoặc xoay đồng loạt toàn bộ tài liệu với xem trước trực tiếp.
6. **Sắp xếp trang PDF**: Kéo thả hoặc bấm ←/→ để đổi vị trí trang, đảo ngược thứ tự.
7. **Ký PDF**: Vẽ chữ ký bằng chuột/cảm ứng (mực xanh/đen/đỏ) hoặc tải ảnh chữ ký/con dấu PNG trong suốt, kéo thả chỉnh kích thước trực tiếp trên từng trang PDF và xuất file đã ký.

## Tính năng nổi bật (PDF → Word OCR)

- **100% bảo mật trên trình duyệt**: File PDF không bao giờ được tải lên máy chủ; toàn bộ quá trình đọc PDF, OCR và tạo `.docx` diễn ra cục bộ trong trình duyệt người dùng.
- **3 chế độ xử lý linh hoạt**:
  - **Tự động (Hybrid)**: Tự kiểm tra từng trang — trích xuất trực tiếp trang văn bản gốc; tự động phát hiện trang ảnh scan **và cả các PDF scan có sẵn lớp OCR ẩn bị lỗi dấu tiếng Việt** để tự OCR lại.
  - **Bắt buộc OCR**: Ép chạy OCR toàn bộ trang (rất hữu ích cho PDF scan hoặc PDF tiếng Việt cũ bị lỗi font TCVN3/VNI).
  - **Chỉ văn bản gốc**: Trích xuất nhanh không tải mô hình OCR.
- **Nhận diện bảng biểu & trang khổ ngang (Landscape)**: Tự phát hiện khung bảng kẻ ô trên PDF scan, OCR riêng từng ô, hiển thị bảng chỉnh sửa trực tiếp trên trình duyệt và xuất thành bảng Word chuẩn (`docx.Table`) kèm tự động xoay khổ giấy ngang/dọc theo từng trang PDF gốc.
- **Lọc con dấu đỏ & tiền xử lý ảnh scan**: Tự động xóa dấu mộc đỏ che chữ trước khi OCR (vẫn giữ nguyên chữ đen và chữ ký bút xanh), đồng thời cân bằng tương phản mềm để tăng độ chính xác nhận diện dấu tiếng Việt.
- **OCR đa ngôn ngữ (10 ngôn ngữ)**: Tiếng Việt (`vie` — mặc định cho độ chính xác dấu cao nhất), Tiếng Anh (`eng`), Nhật (`jpn`), Hàn (`kor`), Trung Giản thể (`chi_sim`), Trung Phồn thể (`chi_tra`), Pháp (`fra`), Đức (`deu`), Tây Ban Nha (`spa`), Thái (`tha`).
- **Xem trước & chỉnh sửa trực tiếp**: Xem ảnh thu nhỏ từng trang (nhấn để phóng to), kiểm tra độ tin cậy OCR, sửa nhanh lỗi chính tả ngay trên trình duyệt trước khi xuất `.docx`.
- **Tùy biến Word đầu ra**: Chọn phạm vi trang (VD: `1-3, 5, 8-10`), độ phân giải OCR (150–260 DPI), font chữ (`Times New Roman`, `Arial`, `Calibri`, `Segoe UI`), cỡ chữ, ngắt trang, và tùy chọn đính kèm ảnh trang gốc để đối chiếu.

## Cấu trúc thư mục

```text
pdf-to-word-web/
├── index.html                           # Giao diện chính
├── styles.css                           # Giao diện sáng/tối responsive
├── js/
│   ├── converter.js                     # PDF.js + tiền xử lý ảnh + Tesseract.js v5 OCR
│   ├── docx-builder.js                  # Tạo file Word (.docx) chuẩn OOXML với docx v9
│   └── app.js                           # Điều khiển UI, xem trước, chỉnh sửa & tải về
├── vercel.json                          # Cấu hình deploy Vercel
├── netlify.toml                         # Cấu hình deploy Netlify
├── _headers                             # Header bảo mật & cache cho Cloudflare Pages
└── .github/workflows/deploy-pages.yml   # Tự động deploy GitHub Pages
```

## Hướng dẫn Deploy Web miễn phí (không cần build)

Dự án là Static Web thuần HTML/CSS/JS, không cần `npm build`, bạn có thể deploy ngay bằng 1 trong 4 cách sau:

### Cách 1: Netlify Drop (Nhanh nhất — 30 giây, không cần Git)
1. Truy cập https://app.netlify.com/drop
2. Kéo thả toàn bộ thư mục `pdf-to-word-web` vào trình duyệt.
3. Nhận ngay đường link HTTPS công khai!

### Cách 2: Cloudflare Pages
1. Vào Cloudflare Dashboard → **Workers & Pages** → **Create** → **Pages** → **Direct Upload** (hoặc kết nối GitHub repo).
2. Tải lên thư mục `pdf-to-word-web` (nếu dùng Git: Build command để trống, Output directory là `.`).
3. Nhấn **Deploy**.

### Cách 3: Vercel
1. Đẩy thư mục lên GitHub (hoặc dùng `vercel` CLI).
2. Vào https://vercel.com/new → Import repo.
3. Framework Preset: **Other**, Build Command: *(để trống)*, Output Directory: `.` → **Deploy**.

### Cách 4: GitHub Pages (Tự động qua Actions)
1. Tạo repo mới trên GitHub và đẩy mã nguồn lên nhánh `main`:
   ```bash
   git init
   git add .
   git commit -m "Initial commit: PDF2Word OCR web app"
   git branch -M main
   git remote add origin https://github.com/<ten-cua-ban>/pdf-to-word-web.git
   git push -u origin main
   ```
2. Vào **Settings → Pages → Build and deployment → Source** → chọn **GitHub Actions**.
3. Workflow `.github/workflows/deploy-pages.yml` sẽ tự động triển khai trang web.

## Chạy thử trên máy tính

- **Cách nhanh**: Mở thư mục trong VS Code và dùng tiện ích **Live Server** mở `index.html`.
- **Hoặc mở trực tiếp** file `index.html` trên Chrome/Edge (khuyên dùng qua HTTP server cục bộ để tối ưu cache WebAssembly của Tesseract.js).
