# 重建 `dist/` 操作筆記

每次修改根目錄原始碼（例如 `worker.js`、`Options.vue`、`page.iife.js`、`capture.iife.js`、`manifest.json` 等）後，需重新建置 `dist/` 並在 Chrome 重新載入外掛才會生效。

> 請勿直接編輯 `dist/` 內的產出檔，重建時會被覆蓋。

## 1. 切換到專案資料夾

```powershell
cd D:\Projects\python_dev\shopee\shopee_order_tracking_extension\競品追蹤
```

## 2. 清除舊 `dist/` 並重新建置

依使用的終端機環境擇一執行：

### PowerShell（Windows / VS Code 預設）
```powershell
Remove-Item -Recurse -Force dist -ErrorAction SilentlyContinue; npm run build
```

### 命令提示字元（CMD）
```cmd
if exist dist rmdir /s /q dist && npm run build
```

### Git Bash
```bash
rm -rf dist && npm run build
```

> 補充：Vite 的 `npm run build` 預設就會清空 `dist/`（`emptyOutDir: true`），平常也可直接執行 `npm run build`；先手動刪除 `dist/` 可確保不殘留任何舊產出。

## 3. 首次建置或套件更新時

如果是剛換電腦、剛刪除 `node_modules/`，或更新了 `package.json`／`package-lock.json`，先安裝相依套件再建置：

```powershell
npm ci
npm run build
```

如果有修改 `icons/tracking.svg`，再補跑一次圖示轉換：

```powershell
npm run icons
```

## 4. 建置成功確認與套用到 Chrome

1. 終端機出現 `✓ built in ...` 且沒有錯誤訊息，代表 `dist/` 已重建完成。
   - 主要產出包含：`dist/manifest.json`、`dist/options.html`、`dist/service-worker-loader.js`、`dist/capture.iife.js`、`dist/page.iife.js`、`dist/assets/*`、`dist/icons/*`。
2. 開啟 Chrome 網址列前往 `chrome://extensions`。
3. 確認已開啟右上角「開發人員模式」：
   - **已載入過 `dist/`**：點擊「蝦皮競品價格追蹤」卡片右下角的 **重新載入（↻）**。
   - **首次載入**：點擊左上角「載入未封裝項目」，選擇本專案的 `dist` 資料夾。
4. 重新整理已開啟的蝦皮商品頁，讓新版內容腳本生效。
