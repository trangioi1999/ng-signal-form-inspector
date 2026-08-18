# Demo app dùng để test extension

App Angular 22 tối thiểu có đủ các case khó, gồm **cả 3 loại form** trên cùng 1 trang:

- **Signal Forms** — form lồng nhau, array qua `applyEach`, field trong `@if` (test detect field **chưa render**), 1 field `disabled`.
- **Reactive Forms** — `FormGroup` lồng nhau, `FormArray` (nút "Thêm dòng" để test auto-scan), `<select multiple>`, radio group.
- **Template-driven** — `ngModel` trong `<form>`.

```bash
npx @angular/cli@22 new ngdemo --defaults --style=css --ssr=false --skip-tests
cd ngdemo
# copy 2 file trong thư mục này đè lên src/app/app.ts và src/app/app.html
npx ng serve
```

Mở `http://localhost:4200`, click badge **ngfi** ở góc phải dưới (hoặc `Alt+Shift+F` cho panel).
Kết quả mong đợi:

- **24 leaf field**: 14 signal forms + 8 reactive + 2 ngModel
- path đúng dạng index: `f.items[0].sku`, `rf.lines[0].code`
- x-ray bật: 19 label trên trang, hộp góc phải trên ghi `CHƯA RENDER · 5`
  (4 field `f.address.*` + `rf.account.channels` chưa có control nào bind)
- bấm **Thêm dòng** → label `rf.lines[1].code` tự hiện trong ~1s, không cần bấm lại badge
- auto-fill: 22 filled / 2 skipped (`f.prefs.theme` disabled + field chưa render), form về 0 lỗi
