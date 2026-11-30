# R54.4／MBV2-HF1-C6.2 商品詳情購物車數量同步與補貨通知入口接續補修 — 營運部署／回退指引

版本識別：`R54_4_MBV2_HF1_C6_2_DETAIL_CART_QTY_SYNC_RESTOCK_LIFF_RESUME_FIX`
基準：`P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_RESTOCK_BUNDLE_MINE_REFRESH_RECONFIRM_FIX_APP_ROOT.zip`（SHA-256 `51c0ffcc…ffa42a7`）

> 本輪停在交付審核，**尚未部署**。以下是審核通過後的操作建議。

## 1. 變更範圍

| 類型 | 檔案 |
|---|---|
| 產品（前台） | `public/line-order.html`、`public/js/product-detail-modal.js` |
| 測試（新增） | `scripts/smoke-r54-4-mbv2-hf1-c6-2-detail-cart-qty-sync-restock-liff-resume-fix.js`、`scripts/smoke-r54-4-mbv2-hf1-c6-2-detail-cart-qty-sync-restock-liff-resume-upgrade-rollback.js` |
| 文件 | `docs/R54_4_MBV2_HF1_C6_2_DETAIL_CART_QTY_SYNC_RESTOCK_LIFF_RESUME_FIX/` |

- 後端、`server.js`、`routes/`、`utils/`、`services/`、資料表、環境變數、店家設定、購物車保存格式：**皆未變更**。
- `public/line-shipping.html`（宅配頁）未修改；共用詳情元件的新模式只有呼叫端明確提供 `editCart` 才啟用，宅配頁不提供 → 行為不變。
- `line-order.html` 引用詳情元件的版本參數改為 `?v=r54-4-mbv2-hf1-c6-2-dcqs`，避免手機沿用舊快取的元件。
- 唯一新增的瀏覽器儲存：`localStorage` 鍵 `restock_link_diag_hist_<store_id>`（補貨通知開啟診斷，只有原因碼，最多 6 筆、24 小時自動捨棄）。只在與補貨通知有關的頁面寫入；基準版會忽略此鍵。

## 2. 部署

1. 備份正式資料庫（依既有 SOP；本輪不改資料，但仍建議）。
2. 以完整 APP_ROOT ZIP 取代程式目錄（保留既有 `.env`、資料庫、`uploads/`；ZIP 不含這些項目）。
3. `npm ci`（依賴未變更；如部署平台自動安裝可略）。
4. 重新啟動服務。
5. 確認 `GET /api/health` 正常、點餐頁可開啟。
6. 依「手機 LINE 驗收步驟」（FINAL_REPORT 最後一節）進行真機驗收。

## 3. 回退

1. 以基準 ZIP（`…RESTOCK_BUNDLE_MINE_REFRESH_RECONFIRM_FIX_APP_ROOT.zip`）取代程式目錄，重新啟動。
2. 不需資料庫還原、不需清除顧客瀏覽器資料。

實測（同一資料庫、同一瀏覽器來源，基準 → 修正版 → 回退 → 再升級）：

- 資料表結構雜湊四個階段相同。
- 訂單、付款、補貨登記、通知資料不遺失、不重複；修正版只多出「本次刻意點開的通知」1 筆開啟紀錄，再升級後的加購只多 1 筆通知歸因（數量為差額 1）。
- 購物車 3 份在各階段都沒有變成 6 份或遺失。
- 修正版中「調整但未確認」的份數只存在於該次開啟的詳情畫面，換版本重新載入後不存在、不會被提交。

### 回退後會恢復的舊行為

- 購物車已有商品時，詳情又顯示「本次額外加入幾份」（一般商品 1、已登記商品可能預選剩餘份數），按加入會在原有份數上再累加。
- 詳情無法把份數減少或移除；暫停販售、額度已滿、日期失效的商品在詳情只顯示停用按鈕。
- 補貨通知參數仍包在 `liff.state`、外層同時帶 LINE 登入回呼參數（`code`／`state`／`liffClientId`）且 SDK 沒有再導向時，不會自動開啟「我的補貨登記」，停在點餐頁。
- `restock_diag=1` 診斷檢視不存在（已保存的診斷鍵會被忽略）。

## 4. 部署後觀察

- 補貨通知開啟紀錄（`restock_notify_clicks`）是否在顧客點通知後增加。
- 若顧客回報仍停在點餐頁：請顧客在**同一支手機**於 LINE 開啟 `https://liff.line.me/<LIFF ID>?store_id=<店別>&restock_diag=1`，按「複製」把診斷碼傳回（內容只有原因碼，不含個資或憑證）。判讀方式見 FINAL_REPORT「真機待確認」一節。
