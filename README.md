# NG Signal Form Inspector

Chrome extension (MV3) để detect toàn bộ field của form Angular trên bất kỳ màn hình nào — **Signal Forms**, **Reactive Forms** và **template-driven (ngModel)**.

Đã test thực tế với Angular **22.1.2** (`@angular/forms/signals` + `@angular/forms`).

Hai cách dùng:

- **x-ray** — badge nhỏ ở góc phải dưới, click 1 phát là dot-path của **mọi field đang render** hiện ngay dưới control của nó; field **chưa render** (trong `@if` / `*ngIf` đang đóng) gom thành hộp ở góc phải trên. Tự quét lại khi đổi route hoặc app render thêm field.
- **panel** — `Alt+Shift+F` mở bảng đầy đủ: filter, copy paths/JSON/TS, auto-fill.

![X-ray](docs/xray.png)

![Panel](docs/panel.png)

## Cài đặt

1. `chrome://extensions` → bật **Developer mode**
2. **Load unpacked** → chọn thư mục này
3. Mở app Angular (dev build) → click badge **ngfi** ở góc phải dưới, hoặc bấm **Alt+Shift+F** cho panel

## Nó làm được gì

| | |
|---|---|
| **x-ray 1 click** | Badge ở góc → path của mọi field hiện đè lên trang, ngay dưới control tương ứng; kèm `*` nếu required và tên lỗi nếu đang lỗi |
| **3 loại form** | Signal Forms (`[formField]`), Reactive (`formControlName`/`FormArray`), template-driven (`ngModel`) — chung một danh sách, path cùng một dạng |
| **Full path** | `f.profile.email`, `rf.lines[0].code`, `form.nickname` — dựng từ chính cây form, không phải đoán từ DOM |
| **Field chưa render** | Field trong `@if` / tab đang đóng vẫn hiện: hộp riêng ở góc phải trên khi bật x-ray, badge `ghost` trong panel — **DOM scan không bao giờ thấy** |
| **Tự quét lại** | Đổi route SPA hoặc app render thêm field (bấm "thêm dòng"…) thì label tự cập nhật, không phải bấm lại badge |
| **State realtime** | `required`, `disabled`, `hidden`, `touched`, `dirty`, `errors` của từng field |
| **Filter "đang lỗi"** | Đúng case "submit không được mà không biết field nào lỗi", kể cả field đang ẩn |
| **Click 1 dòng** | scroll + highlight + focus đúng control, đồng thời log `state`/`tree`/`el` ra console |
| **auto-fill** | Sinh data **ngẫu nhiên** theo type + constraint (`min`, `minLength`, `type=email`…): text, number, date, dropdown, **multi-select**, **radio**, checkbox. Bỏ qua field `disabled`/`readonly`/`hidden`. Truyền seed để lặp lại y hệt: `fill(42)` |
| **Copy** | `paths` (list dot-path), `JSON` (kèm state), `TS` (sinh interface model từ form đang chạy) |

## Dùng trong console

```js
__NG_SIGNAL_FORM_INSPECTOR__.scan()   // console.table toàn bộ field
__NG_SIGNAL_FORM_INSPECTOR__.paths()  // ['f.profile.email', ...]
__NG_SIGNAL_FORM_INSPECTOR__.ts()     // sinh interface TypeScript
__NG_SIGNAL_FORM_INSPECTOR__.fill()   // auto-fill ngẫu nhiên
__NG_SIGNAL_FORM_INSPECTOR__.fill(42) // ...với seed cố định, lặp lại được
__NG_SIGNAL_FORM_INSPECTOR__.toggle() // bật/tắt panel
__NG_SIGNAL_FORM_INSPECTOR__.xray()   // bật/tắt label path trên trang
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

### x-ray hoạt động thế nào

Badge chỉ được tạo khi trang có `window.ng` (poll tối đa 10s để đợi app bootstrap xong), nên tab thường không thấy gì. Click badge → quét lại → mỗi leaf field đang render sinh 1 label `position:fixed` trong shadow DOM, đặt ngay dưới `getBoundingClientRect()` của control.

Label **không đụng vào DOM của app**: layout không xê dịch, Angular không re-render, và `pointer-events:none` nên vẫn click/gõ vào input bình thường. Label bám theo `scroll`/`resize` qua listener passive + `requestAnimationFrame`; field nào rời khỏi DOM hoặc ra ngoài viewport thì label tự ẩn. Field nằm sát nhau bị đè label thì label sau được đẩy xuống cho tới khi hết chạm (tối đa 4 nấc). Giới hạn 300 label / lần cho trang lớn — phần dư hiện ở badge dạng `10/14 field`.

Badge và panel độc lập: bật cả hai cùng lúc cũng được, và mỗi lần panel quét lại (nút ↻ hoặc sau auto-fill) thì label cũng vẽ lại theo.

### Tìm form như thế nào

1. Duyệt DOM 1 lượt, `ng.getComponent(el)` để lấy component instance, `ng.getDirectives(el)` để lấy các control đang bind.
2. Trong mỗi component instance, tìm property nào là `FieldTree` (quét thêm 1 cấp cho kiểu `this.vm.form`).
3. Từ root FieldTree, **đệ quy theo shape của `value()`**: object → duyệt key, array → duyệt index. Đây là lý do thấy được cả field chưa render.
4. Field nào bind qua `[formField]` nhưng không nằm trong root nào tìm được (form nằm trong service, tạo inline trong template…) thì list riêng ở cuối, lấy path từ `state.name()`.

### Reactive & template-driven

Cùng một lượt duyệt DOM: directive nào có `.control` (hoặc `.form`) là `AbstractControl` thì được ghi lại kèm element, rồi đi ngược `.parent` để lấy root. Ngoài ra property `this.form = new FormGroup(...)` trên component cũng được nhận — nhờ vậy field **chưa render** của reactive form vẫn hiện.

Nhận diện `AbstractControl` bằng duck-typing (`setValue` + `markAsDirty` + `status` + `value`) vì extension không import được `@angular/forms` của app. Signal Forms `FieldTree` là **Proxy bọc function** nên `typeof === 'object'` đã đủ tách hai thế giới.

Duyệt xuống theo `.controls`: object → key, array → index. Ra đúng shape node của signal forms nên panel và x-ray dùng chung, không phải sửa UI.

### auto-fill

Giá trị sinh ngẫu nhiên qua PRNG có seed (`fill(42)` lặp lại y hệt — tiện khi một giá trị random làm lộ bug và cần dựng lại).

Chỗ dễ sai nhất là `<select>`: với `<select multiple>` (và `[ngValue]`), Angular **ghi đè value của `<option>` thành `"<id>: <value>"`** và giữ giá trị thật trong directive (`_value` / `_optionMap`). Đọc `option.value` là nhét rác vào form — extension đọc từ directive trước, chỉ fallback về `option.value` khi không có.

Radio và checkbox group gom theo `name` trong DOM rồi chọn ngẫu nhiên; ghi giá trị qua `control.setValue()` cho reactive/ngModel và `state.value.set()` cho signal forms.

### Nhận diện FieldTree an toàn

`FieldTree` là một `Proxy` bọc function, Angular đánh dấu bằng `Symbol('FIELD_TREE')` nhưng symbol đó là module-private và **không** lộ qua `getOwnPropertySymbols`. Extension nhận diện bằng: proxy `get` trap nuốt hết member của `Function`, nên `typeof tree.call !== 'function'` — trong khi mọi function thật đều có `call`/`apply`.

Điều này quan trọng: nhờ vậy inspector **không bao giờ gọi bừa** một method của component (arrow-function class field có thể có side effect). Chỉ FieldTree và Angular signal (`Symbol('SIGNAL')`) mới được invoke.

> Lưu ý: đừng dùng `tree.length` để nhận diện — array field trả về `length` là number thật.

## Giới hạn

- **Chỉ chạy trên dev build.** Production build strip `window.ng`. Nếu cần chạy trên staging/prod-like: build với `optimization: false`, hoặc dùng hướng B (directive dev-only tự gắn `data-field` lên element).
- Chỉ quét frame chính (`all_frames: false`) — sửa trong `manifest.json` nếu app dùng iframe.
- `matches: ["<all_urls>"]` cho tiện; nên đổi thành `["http://localhost:*/*", "https://*.your-company.dev/*"]` để đỡ chạy trên mọi tab.
- Component tạo form trong constructor local variable (không gán vào property) sẽ không tìm được root → chỉ list được các field đang render.
- **`required` của reactive form không đọc chính xác được**: validator là closure, extension không có `Validators` để so sánh. Đang lấy từ attribute `required` trên element hoặc từ `errors.required` — field chỉ required qua `Validators.required` trong TS mà template không ghi `required` thì có thể bị bỏ sót.
- auto-fill bỏ qua field chưa render (không biết `<option>` nào hợp lệ) và field có `pattern` regex.
- x-ray bật thì có 1 `MutationObserver` chạy trên `document`: app render cực nhiều có thể tốn thêm CPU — tắt badge là gỡ observer.
- API Signal Forms còn mới; toàn bộ chỗ chạm vào Angular internals nằm trong ~40 dòng đầu `src/content/inspector.js` (`isFieldTree`, `readState`, `boundElement`, `focusField`) — đổi version chỉ cần sửa ở đó.

## Đã verify

Test trên app Angular 22 với form lồng nhau + `applyEach` array + block `@if`:

- 14 leaf field, 7 group node, path đúng kể cả `f.items[0].sku`
- 4 field trong `@if` đang đóng → `rendered=false`, vẫn đọc được `required` + `errors`
- auto-fill: 13 filled / 1 skipped (đúng field `disabled`), form từ 6 lỗi về 0 lỗi
- load thật bằng `--load-extension`, đường đi background → bridge → MAIN world hoạt động
- x-ray: 10/14 label khi đóng `@if`, 14/14 sau khi mở, 0 cặp label chồng nhau, label bám đúng khi scroll (input 145→81px thì label 147→83px)
- đóng `@if` khi x-ray đang bật → 0 label treo lại (trước khi fix là 4); field `visibility:hidden` → label ẩn theo
- reactive + ngModel trên cùng trang: 24 leaf field, path đúng `rf.account.username`, `rf.lines[0].code`, `form.nickname`
- auto-scan: bấm "Thêm dòng" → 19 → 21 label tự cập nhật trong ~1s, không đụng vào badge
- auto-fill: 22 filled / 2 skipped (`disabled` + field chưa render), form về 0 lỗi; multi-select chọn đúng option thật; `fill(42)` hai lần ra kết quả giống hệt, `fill(7)` ra khác
