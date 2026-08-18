# NG Signal Form Inspector

Chrome extension (MV3) để detect toàn bộ field của **Angular Signal Forms** trên bất kỳ màn hình nào.

Đã test thực tế với Angular **22.1.2** (`@angular/forms/signals`, directive `[formField]`).

![Panel](docs/panel.png)

## Cài đặt

1. `chrome://extensions` → bật **Developer mode**
2. **Load unpacked** → chọn thư mục này
3. Mở app Angular (dev build), bấm **Alt+Shift+F** hoặc click icon extension

## Nó làm được gì

| | |
|---|---|
| **Full path** | `f.profile.email`, `f.items[0].sku` — dựng từ chính cây FieldTree, không phải đoán từ DOM |
| **Field chưa render** | Field trong `@if` / tab đang đóng vẫn hiện, gắn badge `ghost` — **DOM scan không bao giờ thấy** |
| **State realtime** | `required`, `disabled`, `hidden`, `touched`, `dirty`, `errors` của từng field |
| **Filter "đang lỗi"** | Đúng case "submit không được mà không biết field nào lỗi", kể cả field đang ẩn |
| **Click 1 dòng** | scroll + highlight + focus đúng control, đồng thời log `state`/`tree`/`el` ra console |
| **auto-fill** | Sinh fake data theo type + constraint (`min`, `minLength`, `type=email`…), bỏ qua field `disabled`/`readonly`/`hidden` |
| **Copy** | `paths` (list dot-path), `JSON` (kèm state), `TS` (sinh interface model từ form đang chạy) |

## Dùng trong console

```js
__NG_SIGNAL_FORM_INSPECTOR__.scan()   // console.table toàn bộ field
__NG_SIGNAL_FORM_INSPECTOR__.paths()  // ['f.profile.email', ...]
__NG_SIGNAL_FORM_INSPECTOR__.ts()     // sinh interface TypeScript
__NG_SIGNAL_FORM_INSPECTOR__.fill()   // auto-fill
__NG_SIGNAL_FORM_INSPECTOR__.toggle() // bật/tắt panel
```

## Cấu trúc repo

```
manifest.json              MV3 manifest (2 content script: MAIN + ISOLATED world)
src/service-worker.js      background: toolbar click / phím tắt → gửi message
src/content/bridge.js      ISOLATED world: relay message vào page
src/content/inspector.js   MAIN world: toàn bộ logic detect + panel UI
demo/                      app Angular 22 mẫu để test (xem demo/README.md)
```

## Cách hoạt động

```
src/service-worker.js      (background)        click icon / Alt+Shift+F
      │  chrome.tabs.sendMessage
src/content/bridge.js      (ISOLATED world)    không đụng được window.ng, chỉ relay
      │  window.postMessage
src/content/inspector.js   (MAIN world)        toàn bộ logic + panel UI (shadow DOM)
```

Content script phải chạy ở `world: "MAIN"` mới thấy `window.ng`; mà MAIN world lại không gọi được `chrome.*` → cần `src/content/bridge.js` ở ISOLATED world làm trung gian. Panel render trong shadow DOM nên không dính CSS của app.

### Tìm form như thế nào

1. Duyệt DOM 1 lượt, `ng.getComponent(el)` để lấy component instance, `ng.getDirectives(el)` để lấy các control đang bind.
2. Trong mỗi component instance, tìm property nào là `FieldTree` (quét thêm 1 cấp cho kiểu `this.vm.form`).
3. Từ root FieldTree, **đệ quy theo shape của `value()`**: object → duyệt key, array → duyệt index. Đây là lý do thấy được cả field chưa render.
4. Field nào bind qua `[formField]` nhưng không nằm trong root nào tìm được (form nằm trong service, tạo inline trong template…) thì list riêng ở cuối, lấy path từ `state.name()`.

### Nhận diện FieldTree an toàn

`FieldTree` là một `Proxy` bọc function, Angular đánh dấu bằng `Symbol('FIELD_TREE')` nhưng symbol đó là module-private và **không** lộ qua `getOwnPropertySymbols`. Extension nhận diện bằng: proxy `get` trap nuốt hết member của `Function`, nên `typeof tree.call !== 'function'` — trong khi mọi function thật đều có `call`/`apply`.

Điều này quan trọng: nhờ vậy inspector **không bao giờ gọi bừa** một method của component (arrow-function class field có thể có side effect). Chỉ FieldTree và Angular signal (`Symbol('SIGNAL')`) mới được invoke.

> Lưu ý: đừng dùng `tree.length` để nhận diện — array field trả về `length` là number thật.

## Giới hạn

- **Chỉ chạy trên dev build.** Production build strip `window.ng`. Nếu cần chạy trên staging/prod-like: build với `optimization: false`, hoặc dùng hướng B (directive dev-only tự gắn `data-field` lên element).
- Chỉ quét frame chính (`all_frames: false`) — sửa trong `manifest.json` nếu app dùng iframe.
- `matches: ["<all_urls>"]` cho tiện; nên đổi thành `["http://localhost:*/*", "https://*.your-company.dev/*"]` để đỡ chạy trên mọi tab.
- Component tạo form trong constructor local variable (không gán vào property) sẽ không tìm được root → chỉ list được các field đang render.
- API Signal Forms còn mới; toàn bộ chỗ chạm vào Angular internals nằm trong ~40 dòng đầu `src/content/inspector.js` (`isFieldTree`, `readState`, `boundElement`, `focusField`) — đổi version chỉ cần sửa ở đó.

## Đã verify

Test trên app Angular 22 với form lồng nhau + `applyEach` array + block `@if`:

- 14 leaf field, 7 group node, path đúng kể cả `f.items[0].sku`
- 4 field trong `@if` đang đóng → `rendered=false`, vẫn đọc được `required` + `errors`
- auto-fill: 13 filled / 1 skipped (đúng field `disabled`), form từ 6 lỗi về 0 lỗi
- load thật bằng `--load-extension`, đường đi background → bridge → MAIN world hoạt động
