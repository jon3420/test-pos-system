# R54.4／MBV2-HF1-C6.2 商品編輯目標份數保留與補貨通知回呼去重補修 — 營運部署／回退指引

版本識別：`R54_4_MBV2_HF1_C6_2_DETAIL_EDIT_TARGET_PRESERVE_RESTOCK_CALLBACK_DEDUPE_FIX`
基準：`P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_DETAIL_CART_QTY_SYNC_RESTOCK_LIFF_RESUME_FIX_APP_ROOT.zip`（SHA-256 `87e3b4af…a8bbfb8ce`）

> 本輪停在交付審核，**尚未部署、尚未真機驗收**。

## 1. 變更範圍

| 類型 | 檔案 |
|---|---|
| 產品（前台） | `public/js/product-detail-modal.js`（調整模式的目標份數與上限分離）、`public/line-order.html`（回呼識別、詳情元件版本參數 `?v=r54-4-mbv2-hf1-c6-2-detp`） |
| 測試（新增） | `scripts/smoke-r54-4-mbv2-hf1-c6-2-detail-edit-target-preserve-restock-callback-dedupe-fix.js`、`…-upgrade-rollback.js` |
| 文件 | `docs/R54_4_MBV2_HF1_C6_2_DETAIL_EDIT_TARGET_PRESERVE_RESTOCK_CALLBACK_DEDUPE_FIX/` |

- 後端、資料表、環境變數、店家設定、購物車保存格式、localStorage 鍵：**皆未變更**。
- 瀏覽器保存的唯一格式變更：本分頁 `sessionStorage` 既有鍵 `restock_link_opened_<店別>` 的 `cb` 欄位，改存 `v2:`＋SHA-256 摘要前 32 個十六進位字元（輸入 `liffClientId｜state｜code`）；舊版為 16 個十六進位字元的固定識別。紀錄 30 分鐘後不再採用、分頁關閉即清除；不保存授權碼、回呼網址、權杖或會員憑證。

## 2. 部署

1. 備份正式資料庫（依既有 SOP；本輪不改資料）。
2. 以完整 APP_ROOT ZIP 取代程式目錄（保留 `.env`、資料庫、`uploads/`）。
3. `npm ci`（依賴未變更）。
4. 重新啟動；確認 `GET /api/health` 與點餐頁正常。
5. 依 FINAL_REPORT 最後一節做手機 LINE 驗收。

## 3. 回退

以基準 ZIP 取代程式目錄並重新啟動，不需資料庫還原、不需清除顧客瀏覽器資料。

實測（同一資料庫、同一瀏覽器來源、同一分頁：基準 → 修正版 → 回退 → 再升級）：資料表結構不變；訂單、付款、補貨登記與通知資料不遺失、不重複（只多出刻意點開的通知開啟紀錄，再升級的加購歸因數量為差額 1）；購物車 3 份未變成 6 或遺失；修正版「調整但未確認」的目標份數換版本後不存在、不會被提交。

### 新舊回呼識別相容

- 升級：分頁內留有舊格式（16 位元）紀錄時，修正版的新摘要不會與之相同 → 新回呼正常開啟，不會被舊紀錄永久擋住；重新整理／返回仍以瀏覽器導覽種類去重。
- 回退：修正版寫入的 `v2:` 紀錄不會與基準的識別相同 → 回退後第一個新回呼仍會開啟；**但基準的固定識別缺口恢復**——缺少或空白 `state` 時，同一分頁的第二個不同回呼會被判成已開啟（實測 U2）。

### 回退後恢復的舊行為

- 調整模式中，最新額度或販售條件更新（背景刷新或按下更新時）會把顧客選的目標份數截短為上限，按鈕改為「購物車已有 N 份」。
- 缺少或空白 `state` 的 LIFF 登入回呼，同一分頁中不同回呼被錯誤去重。

## 4. 部署後觀察

- `restock_notify_clicks` 是否隨顧客點通知增加。
- 仍有漏開時：同一支手機在 LINE 開 `https://liff.line.me/<LIFF ID>?store_id=<店別>&restock_diag=1` 並複製診斷碼。新階段 `cbid_v2`／`cbid_f2`／`cbid_none` 表示回呼識別的種類（不含摘要或授權碼）。
