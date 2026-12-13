# Mẫn Đạt · Billiards 3D

Game bida chơi trên trình duyệt bằng Three.js/WebGL 2, TypeScript, Vite và Web Audio. AI chạy trong trình duyệt qua Web Worker. Game lưu tên, tùy chọn và tối đa 100 ván đã hoàn tất bằng LocalStorage. Khi chơi không cần máy chủ xử lý, tài khoản hay API key.

## Chạy game

Dùng Node.js 24 LTS hoặc mới hơn. Tại thư mục chứa tệp này, chạy:

```sh
npm ci
npm run dev
```

Mở địa chỉ Vite in ra, mặc định là `http://127.0.0.1:5173/`. Bản phát hành nằm trong `dist/`. Có thể phục vụ thư mục đó qua một máy chủ HTTP tĩnh hoặc dùng:

```sh
npm run build
npm run preview
```

Bản preview mặc định ở `http://127.0.0.1:4173/`. WebGL và Worker được tải qua HTTP hoặc HTTPS.

## Điều khiển

- **Ngắm** bằng cách kéo ngang trên bàn. Có thể dùng phím trái/phải khi bàn có tiêu điểm. Chụm hai ngón hoặc cuộn chuột để đổi khoảng cách.
- **Đánh** bằng cách kéo thanh lực dọc bên phải xuống rồi thả. Gậy lùi theo lực và lao tới ngay khi thả. Kéo về vị trí bắt đầu rồi thả để hủy. Mất thao tác, chuyển tab hoặc mất tiêu điểm sẽ xóa lực. Kéo thanh lực bị khóa khi bi chạy, AI đánh hoặc trận tạm dừng.
- **Bàn phím** cũng dùng được với thanh lực. Giữ phím mũi tên xuống rồi thả để đánh. Phím mũi tên lên giảm lực và Escape hủy thao tác.
- **Ép phê** chọn vị trí đầu cơ chạm bi, từ trô đến cu-lê, và góc nâng cơ. Khi bi chủ sát băng, thân cơ và tay cầu mờ dần để giữ tầm nhìn dọc theo hướng đánh. **Góc ngắm** chuyển giữa sau bi chủ, toàn bàn và theo bi. Có thể bật/tắt đường ngắm và chỉnh độ cao trong Cài đặt.
- **Ván mới** cho phép đổi môn, chọn một trong năm cấp AI hoặc vào luyện tập. Luyện tập có thể đặt bi chủ hoặc xếp lại bàn. Trên điện thoại nên xoay ngang.
- **Đặt bi cái** trong bida lỗ ở góc toàn bàn. Cú đề ba giới hạn trong vùng sáng sau vạch. Sau lỗi, phạm vi đặt phụ thuộc luật ván. Kéo bi bằng chuột hoặc ngón tay, kiểm tra viền xanh rồi bấm **Xác nhận vị trí** để mở thanh lực.

## Luật chơi trong game

| Chế độ | Luật và điều kiện thắng |
| --- | --- |
| Bida lỗ 8 bi | Xếp tam giác, bàn vẫn mở sau cú phá. Cú vào bi đã gọi hợp lệ chia nhóm trơn/sọc. Có gọi lỗ, đánh an toàn, xử lý phá bi và bi chủ trong tay. Thắng bằng cách dọn hết nhóm rồi đưa bi 8 vào đúng lỗ đã gọi. |
| Bida lỗ 9 bi | Xếp hình thoi với bi 9 ở giữa trên điểm đặt bi. Chạm bi có số thấp nhất trước. Có push-out và quyền trả lượt, cảnh báo hai lỗi và thua sau ba lỗi liên tiếp. Bi 9 vào hợp lệ thắng ván. |
| Bida Libre | Bàn carom không lỗ. Chạm cả hai bi mục tiêu trong một cú để ghi 1 điểm. Có vùng giới hạn ở bốn góc và đặt lại bi khi văng bàn. Chạm 10 điểm thắng. |
| Bida 3 băng | Bi chủ phải chạm ít nhất ba băng trước khi chạm bi mục tiêu thứ hai. Xếp lại từng bi văng. Chạm 5 điểm thắng. |

Bida lỗ dùng bàn 2,54 × 1,27 m và bi 57,15 mm. Carom dùng bàn 2,84 × 1,42 m và bi 61,5 mm. Tài liệu tham chiếu gồm [luật WPA](https://www.wpapool.com/wp-content/uploads/2026/01/2026.01.02-WPA-Rules.pdf) và [luật carom UMB](https://files.umb-carom.org/Public/Rules/CAROM%20BILLIARD%20RULES.pdf).

## Mô phỏng và kiểm thử

- `src/physics.ts` tính theo bước 1/240 giây, chia nhỏ khi bi chạy nhanh và dò va chạm sượt giữa hai bước. Ma sát trượt triệt tiêu chênh lệch giữa vận tốc tịnh tiến và vận tốc bề mặt. Lực cản lăn làm bi giảm tốc về 0. Khi qua miệng lỗ, bi mất điểm tựa và rơi theo trọng lực. Mô hình băng và giới hạn tạch cơ tham khảo [Mathavan và cộng sự](https://drdavepoolinfo.com/physics_articles/Mathavan_IMechE_2010.pdf) và [Alciatore](https://drdavepoolinfo.com/bd_articles/2011/sept11.pdf).
- `src/rules.ts` áp dụng luật từ sự kiện mô phỏng. Hiển thị và mô phỏng dùng cùng hệ tọa độ theo mét.
- `src/ai.ts` thử các cú trực tiếp, cú băng và các biến thể lực/ép phê bằng chính mô phỏng trên. Hai cấp cao nhất thử thêm lượt tiếp theo. Độ khó khác nhau ở số phương án, mức sai số và điểm ưu tiên cho thế bi, phòng thủ và gom bi.
- Ba mức đồ họa kiểm soát bóng, vật liệu, phản chiếu và độ phân giải. Renderer tự giảm tỷ lệ điểm ảnh khi FPS thấp. Âm thanh Web Audio dùng cường độ va chạm và vị trí trên màn hình.

### Bàn và bi 3D

Bàn pool giữ vùng chơi `2,54 × 1,27 m` của bàn 9 feet. Gỗ đỏ, vải xanh ngọc, băng có tiết diện nghiêng và sáu lỗ âm dùng chung tọa độ với mô phỏng va chạm. Libre và 3 băng dùng bàn carom gỗ tối, vải xanh dương và băng liền. Giao diện lấy màu trơn và sọc từ cùng bảng màu với bi 3D. [Thông số bàn của WPA](https://www.wpapool.com/wp-content/uploads/2024/01/RECOMMENDED-EQUIPMENT-SPECIFICATIONS.pdf)

Để lưu lại các góc nhìn từ bản production và cận cảnh mô hình WebGL, chạy các lệnh sau trong PowerShell.

```powershell
npm run build
$env:BILLIARDS_SCREENSHOTS_DIR = 'screenshots/premium-3d'
npm run test:browser
```

### Âm thanh

Các mẫu thu được đóng gói cùng game theo giấy phép [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Bản MP3 được lấy từ [trang ghi công của Amarnepal](https://amarnepal.com/games/credits).

- Chạm bi do [Za-Games](https://freesound.org/people/Za-Games/sounds/539854/) và [Hankof](https://freesound.org/people/Hankof/sounds/655629/) thu.
- Chạm băng do [mccarthy@bedmas.com](https://freesound.org/people/mccarthy@bedmas.com/sounds/42364/) thu.
- Rơi lỗ do [Yarmonics](https://freesound.org/people/Yarmonics/sounds/441857/) thu.
- Đầu cơ chạm bi do [ChloePieterse](https://freesound.org/people/ChloePieterse/sounds/763603/) thu.

Game chỉ phát hiệu ứng ngắn khi cơ chạm bi, bi va nhau, chạm băng hoặc rơi lỗ. Bi lăn giữa các va chạm trong im lặng. Mẫu thu được cắt và lọc nhiễu nhẹ. Bộ tổng hợp âm va chạm dự phòng dùng các dao động tắt dần.

```sh
npm test
npm run build
npm run test:browser
```

Kiểm thử trình duyệt dùng Microsoft Edge cài sẵn trên Windows. Đặt biến môi trường `CHROME_PATH` nếu chạy bằng Chrome hoặc Edge ở vị trí khác. Bài kiểm thử phục vụ `dist/` dưới đường dẫn con `/billiards/` rồi thử chuột, sự kiện cảm ứng mô phỏng và Worker của bản production.

### Giới hạn

- Đây là mô hình vật lý theo hệ số gần đúng, chưa hiệu chỉnh bằng số đo thực nghiệm. Độ cong của cú masse và độ vênh vải/băng chưa mô phỏng riêng. Mô hình bàn tay là hình học tĩnh có chuyển vị theo gậy.
- Game dùng luật ván ngắn. Chưa có tranh quyền phá, hòa bế tắc, thủ tục trọng tài đối với bi dính, hoặc quy định ba bi qua vạch cho cú phá 9 bi ở giải.
- Đã thiết kế cho Chrome và Safari có WebGL 2. Cảm ứng kiểm tra bằng mô phỏng trên Edge. Chưa đo FPS hoặc xác nhận trên iPhone Safari và Android Chrome thật.

## Đưa lên GitHub Pages

1. Tạo một repository GitHub mới và đưa **nội dung của thư mục game** lên gốc repository, gồm `.github/workflows/pages.yml`. Bản workflow dùng nhánh `main`.
2. Trong **Settings → Pages → Build and deployment → Source**, chọn **GitHub Actions**.
3. Push lên `main` hoặc chạy **GitHub Pages** thủ công trong thẻ **Actions**. Workflow cài dependencies, chạy kiểm thử, build và xuất bản `dist/`.
4. Mở đường dẫn trong kết quả của job **Deploy**. Vite dùng `base: './'` để tải được tài nguyên tại cả tên miền gốc và dưới đường dẫn repository.

[Hướng dẫn GitHub Pages với GitHub Actions](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)
