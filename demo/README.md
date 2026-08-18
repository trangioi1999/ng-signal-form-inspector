# Demo app dùng để test extension

App Angular 22 tối thiểu có đủ các case khó: form lồng nhau, array qua `applyEach`,
field nằm trong `@if` (để test detect field **chưa render**), và một field `disabled`.

```bash
npx @angular/cli@22 new ngdemo --defaults --style=css --ssr=false --skip-tests
cd ngdemo
# copy 2 file trong thư mục này đè lên src/app/app.ts và src/app/app.html
npx ng serve
```

Mở `http://localhost:4200`, bấm `Alt+Shift+F`. Kết quả mong đợi:

- 14 leaf field, 7 group node
- `f.items[0].sku` — path array đúng dạng index
- 4 field `f.address.*` có badge `ghost` khi chưa bấm "Toggle advanced"
- auto-fill: 13 filled / 1 skipped (`f.prefs.theme` đang disabled)
