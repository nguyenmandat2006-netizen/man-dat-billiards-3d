# Triển khai chế độ chơi online

GitHub Pages phục vụ giao diện tĩnh. Cloudflare Workers phục vụ HTTPS và WebSocket. Mỗi phòng là một Durable Object có SQLite riêng. Sau khi cả hai dịch vụ đã được triển khai công khai, điện thoại và máy tính ở các mạng khác nhau chơi qua Cloudflare, kể cả khi laptop của chủ dự án đã tắt.

Cloudflare Workers Free hỗ trợ Durable Objects dùng SQLite trong giới hạn của gói. Số kết nối và tần suất gửi lệnh thực tế quyết định dung lượng sử dụng. Xem [giá và hạn mức](https://developers.cloudflare.com/workers/platform/pricing/) và [WebSocket Hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/).

## 1. Chạy và kiểm tra trên máy

Dùng Node.js 24 trở lên. Mở hai terminal tại thư mục dự án.

```powershell
npm ci
npm exec -- wrangler dev --port 8787
```

```powershell
$env:VITE_ONLINE_URL = 'http://127.0.0.1:8787'
npm run dev
```

Mở địa chỉ Vite tại `http://127.0.0.1:5173` ở hai cửa sổ. Tạo phòng ở cửa sổ thứ nhất, nhập mã hoặc mở liên kết mời ở cửa sổ thứ hai. Hai người bấm **Sẵn sàng**, rồi chủ phòng bấm **Bắt đầu**. Mỗi tab lưu phiên riêng trong `sessionStorage` để tải lại trang vẫn quay lại đúng ghế. Có thể dùng cửa sổ riêng tư để thử như một người chơi khác.

Trong terminal thứ ba, chạy kiểm thử giao thức khi Wrangler đang chạy.

```powershell
npm test
npm run build
node tests/online-ws.mjs
node tests/online-browser.mjs
npm exec -- wrangler deploy --dry-run --outdir .wrangler/build
```

## 2. Triển khai backend lên Cloudflare

Đăng nhập vào tài khoản Cloudflare của bạn. Trong trang Workers & Pages, tạo hoặc kích hoạt tên miền phụ `workers.dev` cho tài khoản nếu chưa có. Từ thư mục dự án, chạy các lệnh sau, thay `TEN.github.io` bằng origin thực tế của GitHub Pages. Origin chỉ gồm giao thức và tên miền, bỏ phần đường dẫn như `/billiards/`.

```powershell
npm ci
npm exec -- wrangler login
npm exec -- wrangler whoami
npm exec -- wrangler deploy --var "ALLOWED_ORIGINS:https://TEN.github.io"
```

Ghi lại URL HTTPS do lệnh deploy in ra. Mở `https://TEN-WORKER.TEN-MIEN-PHU.workers.dev/health` và kiểm tra phản hồi `{"ok":true,"protocol":1}`. Có thể cấu hình nhiều origin, phân tách bằng dấu phẩy. Chỉ thêm các origin bạn quản lý.

Nếu triển khai qua GitHub Actions, đặt repository secrets `CLOUDFLARE_API_TOKEN` và `CLOUDFLARE_ACCOUNT_ID`, và repository variable `ONLINE_ALLOWED_ORIGINS` bằng origin nêu trên. Dùng API token riêng cho Workers và giới hạn nó vào đúng tài khoản. Chạy thủ công workflow **Deploy online server**. Không đặt token vào mã frontend hoặc biến có tiền tố `VITE_`. [Hướng dẫn quyền và thông tin xác thực Wrangler](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/).

## 3. Nối GitHub Pages với máy chủ

### Nếu dự án chưa có kho GitHub

Vào [New repository](https://github.com/new), chọn tài khoản của bạn và đặt tên `man-dat-billiards-3d`. Dùng **Public** để GitHub Pages hoạt động trên GitHub Free. Nếu muốn giữ mã nguồn **Private** với GitHub Free, tạo thêm kho public riêng chỉ để chứa nội dung frontend đã build, rồi bật Pages ở kho public đó. Có thể dùng GitHub Pro nếu muốn chạy Pages trực tiếp từ kho private. [Điều kiện GitHub Pages theo gói](https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-github-pages-site).

Khi tạo kho trống để nhận dự án hiện tại, bỏ chọn tạo README, giấy phép và .gitignore. Sau đó chạy ở thư mục game nếu máy chưa có checkout Git cho dự án. Thay `TEN_GITHUB` bằng tên tài khoản thực tế.

```powershell
git init -b main
git add .
git status --short
git commit -m "Add Mẫn Đạt Billiards 3D"
git remote add origin "https://github.com/TEN_GITHUB/man-dat-billiards-3d.git"
git push -u origin main
```

### Bật GitHub Pages

1. Đưa mã dự án vào kho GitHub đang phục vụ game. Trong **Settings → Pages**, nguồn triển khai là **GitHub Actions**.
2. Trong **Settings → Secrets and variables → Actions → Variables**, đặt `VITE_ONLINE_URL` bằng URL HTTPS Worker đã triển khai, ví dụ `https://man-dat-billiards-online.example.workers.dev`. Frontend chuyển địa chỉ đó sang `wss://` khi mở kết nối.
3. Chạy lại workflow **GitHub Pages** từ nhánh `main`. Vite lưu URL trong bản build, nên thay biến yêu cầu build lại.
4. Mở URL GitHub Pages từ hai mạng, ví dụ Wi-Fi và 4G. Tạo phòng, chơi một cú, tải lại một phía và kiểm tra kết nối lại. Sau đó tắt laptop và lặp lại bằng hai thiết bị khác để xác nhận triển khai độc lập.

Nếu dùng kho public chỉ chứa bản build, đặt `VITE_ONLINE_URL` khi chạy `npm run build` ở kho mã nguồn rồi chuyển **nội dung** của `dist/` sang gốc kho public, thêm file rỗng `.nojekyll` và đặt Pages xuất bản từ `main / (root)`. Dùng origin của kho Pages public cho Cloudflare.

Trong phòng, chủ phòng có thể chỉnh chế độ và số ván thắng đối với pool hoặc điểm đích với carom. Trận online dùng cùng quy tắc vật lý như chế độ offline. Máy chủ xác thực lượt, vị trí đặt bi, lực và hướng cú đánh, rồi gửi dãy khung hình chính thức cho cả hai máy. Hai máy tự chọn camera riêng. Máy chủ khóa cú đánh mới khi đang phát lại hoặc đang chờ đối thủ kết nối lại. Một cú đã được máy chủ chấp nhận sẽ được tính trọn vẹn. Sau 60 giây mất kết nối, người còn lại có thể yêu cầu xử thắng. Phòng hết hạn sau hai giờ không có thao tác trận/phòng.

Khi URL chưa được cấu hình hoặc máy chủ không truy cập được, người chơi vẫn có thể chọn AI hoặc luyện tập. Nếu HTTPS health hoạt động nhưng WSS bị từ chối, kiểm tra chính xác GitHub Pages origin trong `ALLOWED_ORIGINS`, URL trong repository variable và bản build hiện được phục vụ.
