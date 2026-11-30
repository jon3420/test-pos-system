# R54.4／MBV2-HF1-C6.2 補貨通知回呼摘要等待期間的開啟意圖生命週期補修 — 營運部署／回退指引

版本識別：`R54_4_MBV2_HF1_C6_2_RESTOCK_CALLBACK_DIGEST_INTENT_LIFECYCLE_FIX`
基準：`P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_DETAIL_EDIT_TARGET_PRESERVE_RESTOCK_CALLBACK_DEDUPE_FIX_APP_ROOT.zip`（SHA-256 `c299c5a6…5769ab7b`）

> 本輪停在交付審核，**尚未部署、尚未真機驗收**。

## 1. 變更範圍

| 類型 | 檔案 |
|---|---|
| 產品（前台） | `public/line-order.html`（只改補貨通知開啟意圖的建立時機、會員變動觀察與取消紀錄歸屬） |
| 測試（新增） | `scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-callback-digest-intent-lifecycle-fix.js`、`…-upgrade-rollback.js` |
| 文件 | `docs/R54_4_MBV2_HF1_C6_2_RESTOCK_CALLBACK_DIGEST_INTENT_LIFECYCLE_FIX/` |

- 後端、`public/js/product-detail-modal.js`、資料表、環境變數、店家設定、購物車保存格式：**皆未變更**。
- 瀏覽器儲存：**無新增鍵、無格式變更**。仍使用本分頁 `sessionStorage` 既有鍵 `restock_link_opened_<店別>`（狀態 `pending`／`displayed`／`cancelled`／`shown`）與上一輪的 `v2:` 回呼識別。
- 詳情元件版本參數不變（元件未修改）。

## 2. 部署

1. 備份正式資料庫（依既有 SOP；本輪不改資料）。
2. 以完整 APP_ROOT ZIP 取代程式目錄（保留 `.env`、資料庫、`uploads/`）。
3. `npm ci`（依賴未變更）。
4. 重新啟動；確認 `GET /api/health` 與點餐頁正常。
5. 依 FINAL_REPORT 最後一節做手機 LINE 驗收。

## 3. 回退

以基準 ZIP 取代程式目錄並重新啟動；不需資料庫還原、不需清除顧客瀏覽器資料。

實測（同一資料庫、同一瀏覽器來源、同一分頁：基準 → 修正版 → 回退 → 再升級）：結構不變；訂單、付款、補貨登記、通知資料不遺失、不重複；修正版中已取消的那次開啟，回退後重新整理也不會被基準重新開啟或記錄（紀錄為 `cancelled`，基準在重新整理時同樣尊重）。

### 回退後恢復的舊行為（限制）

- 回呼摘要等待期間（通知參數在 `liff.state` 的登入回呼頁），顧客自行開清單／關閉、登出或換會員**不會**取消該次自動開啟：摘要完成後舊通知可能重新打開清單並記錄一次開啟，或替換後的會員開清單（實測 U2 重現）。
- 其他行為（商品編輯目標份數保留、缺少／空白 `state` 的回呼去重）與上一輪相同，不受回退影響（都在上一版之內）。

## 4. 部署後觀察

- `restock_notify_clicks` 是否只在顧客實際看到本人清單時增加。
- 仍有漏開或誤開時：同一支手機在 LINE 開 `https://liff.line.me/<LIFF ID>?store_id=<店別>&restock_diag=1` 並複製診斷碼。本輪新增的階段：`wait_digest`（等待回呼摘要）、`cancelled_during_digest`（等待期間被取消）、`cancel_recorded`（取消紀錄已歸屬本次）。
