# Đảo Mèo Extension — Lưu Theo Dõi & Load Nhanh

Chrome Manifest V3 extension dành riêng cho `https://daomeoden.net`, tập trung đúng 2 chức năng:

1. **Tự động lưu trữ truyện đã theo dõi**
   - Tự động đồng bộ danh sách truyện đã theo dõi từ `https://daomeoden.net/user/bookmarks` (cả khi mở trực tiếp lẫn chạy nền định kỳ), API (`api.daomeoden.net` / `/api/`), và nút **Theo dõi** trên trang chi tiết truyện (`/truyen-tranh/...`).
   - Tự động cập nhật tiến độ chương đang đọc khi mở `/doc-truyen-tranh/...`.
   - Không tự xóa truyện đã lưu khi chưa đăng nhập (chỉ xóa khi chủ động bỏ theo dõi hoặc bấm xóa trong popup).
   - Popup hiển thị danh sách truyện đã lưu (ảnh bìa, link mở truyện, link **Đọc tiếp**, chương mới nhất) kèm **Xuất JSON / Nhập JSON** để sao lưu và khôi phục.

2. **Load full truyện nhanh**
   - Bỏ giới hạn chỉ tải ảnh gần màn hình trên `daomeoden.net`: kích hoạt toàn bộ placeholder và ép `loading="eager"` cho 100% ảnh của chương hiện tại theo đúng thứ tự DOM.
   - Sau khi chương hiện tại tải xong, tự động preload ngầm liên tiếp tất cả các chương sau cho tới chương mới nhất vào HTTP cache (giải phóng tham chiếu `Image` sau khi tải xong để tránh tốn RAM, bỏ qua chương đã preload trong phiên, dừng ngay khi gặp lỗi HTTP `403`/`429`/`>=500` hoặc khi đổi trang).

## Cấu trúc tệp

- `manifest.json` — Cấu hình Manifest V3 (chỉ xin quyền `storage` và host `https://daomeoden.net/*`).
- `page-hook.js` — Script chạy ở `MAIN` world (`document_start`) để theo dõi điều hướng SPA Next.js, kích hoạt nhanh `IntersectionObserver`, và quan sát thụ động API theo dõi/tiến độ đọc.
- `content.js` — Script chạy ở `ISOLATED` world (`document_idle`) xử lý lưu trữ truyện theo dõi, ép `loading="eager"`, và vòng lặp preload liên tiếp toàn bộ truyện.
- `popup.html`, `popup.css`, `popup.js` — Giao diện popup xem danh sách truyện đã lưu, xóa, **Xuất JSON / Nhập JSON**.
- `icons/` — Biểu tượng extension (`16x16`, `48x48`, `128x128`).

## Cách cài đặt

1. Tải hoặc clone repository này về máy.
2. Mở Chrome / Brave và truy cập `chrome://extensions` (hoặc `brave://extensions`).
3. Bật **Developer mode** (Chế độ dành cho nhà phát triển).
4. Bấm **Load unpacked** (Tải tiện ích đã giải nén) và chọn thư mục `DaomeodenExtension`.
5. Mở `https://daomeoden.net` và tải lại trang để sử dụng.
