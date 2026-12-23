# HK 研究

中長線研究的手機檢視 App（PWA）。研究與計算都在作者自己的電腦上執行，結果存在私人試算表，App 以密碼讀取。本 repo 只有程式碼，沒有任何資料。

- `index.html`、`app.js`：畫面與讀取
- `lock.js`：Face ID／密碼解鎖與本機加密快取
- `sw.js`：離線快取與推播
- `apps-script/`：後端（Apps Script）；`KEY` 為佔位字，部署時才填入
