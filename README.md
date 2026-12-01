# PDF2Word OCR — Web chuyển PDF & PDF Scan sang Word (.docx)

Ứng dụng web tĩnh **100% chạy trên trình duyệt** (không cần server/backend) giúp chuyển đổi file PDF thường và PDF dạng ảnh scan sang file Word (`.docx`) với công nghệ OCR đa ngôn ngữ.

## Tính năng nổi bật

- **100% bảo mật trên trình duyệt**: File PDF không bao giờ được tải lên máy chủ; toàn bộ quá trình đọc PDF, OCR và tạo `.docx` diễn ra cục bộ trong trình duyệt người dùng.
- **3 chế độ xử lý linh hoạt**:
  - **Tự động (Hybrid)**: Tự kiểm tra từng trang — trang văn bản gốc sẽ trích xuất trực tiếp (giữ tiêu đề, in đậm/nghiêng, căn lề); trang ảnh scan sẽ tự động chạy OCR.
  - **Bắt buộc OCR**: Ép chạy OCR toàn bộ trang (rất hữu ích cho PDF scan hoặc PDF tiếng Việt cũ bị lỗi font TCVN3/VNI).
  - **Chỉ văn bản gốc**: Trích xuất nhanh không tải mô hình OCR.
- **OCR đa ngôn ngữ (10 ngôn ngữ)**: Tiếng Việt (`vie`), Tiếng Anh (`eng`), Nhật (`jpn`), Hàn (`kor`), Trung Giản thể (`chi_sim`), Trung Phồn thể (`chi_tra`), Pháp (`fra`), Đức (`deu`), Tây Ban Nha (`spa`), Thái (`tha`) — hỗ trợ kết hợp nhiều ngôn ngữ cùng lúc.
- **Tiền xử lý ảnh scan cho tiếng Việt**: Tự động chuyển thang xám & cân bằng tương phản mềm để tăng độ chính xác nhận diện dấu tiếng Việt mà không làm mất nét mảnh.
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
