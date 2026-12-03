# R54.4／MBV2-HF1-C6.2 延後開啟入口的被取代保護（ALR3）— 營運部署／回退指引

版本識別：`R54_4_MBV2_HF1_C6_2_RESTOCK_DEFERRED_ENTRY_SUPERSESSION_GUARD_FIX`（前台診斷版本標記 `R54.4-C6.2-ALR3`）
基準：`P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_RESTOCK_LATE_IDENTITY_SUPERSESSION_GUARD_FIX_APP_ROOT.zip`（ALR2，SHA-256 `cfb1c89c…3fa8c875`）

> 本輪停在交付審核，**尚未部署、尚未真機驗收**。本機通過只證明延後入口的防護成立，不代表 Android 真機原始漏開原因已獲證實。

## 1. 變更範圍

| 類型 | 檔案 |
|---|---|
| 產品（前台） | `public/line-order.html`：延後開啟入口（「你有一則補貨通知。［查看購物車／查看我的補貨登記］」）在開窗之前檢查有效性與歸屬；診斷版本 ALR3 |
| 測試（新增） | `scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-deferred-entry-supersession-guard-fix.js`、`…-upgrade-rollback.js` |
| 文件 | `docs/R54_4_MBV2_HF1_C6_2_RESTOCK_DEFERRED_ENTRY_SUPERSESSION_GUARD_FIX/` |

後端、資料表、API、付款、環境變數、店家設定、購物車保存格式：**未變更**。
瀏覽器儲存鍵：**未新增**；開啟去重紀錄 `restock_link_opened_<店別>` 格式：**未變更**；入口狀態只在記憶體。
診斷紀錄 `restock_link_diag_hist_<店別>`：欄位不變，`ver` 改為 `R54.4-C6.2-ALR3`，新增階段名稱（見第 4 節）。

## 2. 部署

1. 備份正式資料庫（本輪不改資料）。
2. 以完整 APP_ROOT ZIP 取代程式目錄（保留 `.env`、資料庫、`uploads/`）。
3. `npm ci`（依賴未變更），重新啟動，確認 `GET /api/health` 與點餐頁正常。
4. 依 FINAL_REPORT「手機驗收」步驟測試（Android 與 iPhone 都要做）。

## 3. 確認手機實際執行的版本

點過通知之後開 `https://liff.line.me/<LIFF ID>?store_id=<店別>&restock_diag=1`，最新一筆診斷第二行應為 `版本 R54.4-C6.2-ALR3`。顯示 ALR2、ALR1 或「舊版（無標記）」＝手機沒有執行本版。

## 4. 新的診斷階段與停止原因

| 階段 | 停止 | 意義 |
|---|---|---|
| `superseded_entry` | `superseded` | 按下延後入口時，本通知的開啟紀錄已被同一分頁較新的操作改寫；沒有開畫面 |
| `entry_wait_restore` → `superseded_entry_wait` | `superseded` | 入口等待購物車還原期間被取代；沒有開畫面 |
| `superseded_entry_open` | `superseded` | 還原結束、開啟前最後一次檢查發現被取代；沒有開畫面 |
| `entry_member_changed` | `member_changed` | 延後後換會員、登出、A→B→A 或清空後寫回；入口失效 |
| `entry_busy` | — | 同一入口正在處理中（連點），第二次不另外開啟 |
| `entry_ignored_done` | — | 入口已開啟過，保留的舊事件再觸發不重開 |

以上階段都出現在任何 `cart_open`／`list_open` 之前，屬於正常保護結果。

## 5. 回退

以 ALR2 基準 ZIP 取代程式目錄並重新啟動；不需資料庫還原、不需清除顧客瀏覽器資料（實測 U2：ALR2 可讀 ALR3 寫入的紀錄與診斷）。

回退後恢復的限制（實測 U2）：通知轉成延後入口後，若同一分頁較新的通知已完成，舊入口（含等待購物車還原中的入口）仍會先開出購物車或「我的補貨登記」，購物車路徑多送一次 `view_cart`。ALR2 的保護仍在：較新的開啟紀錄不被覆寫、不多送補貨開啟請求、不多計點擊。另外延後後換會員、關閉入口後再觸發保留的舊事件、連點入口，在 ALR2 仍可能開啟或重複開啟（見報告第 4 節基準結果）。ALR1 的生命週期暫停與接續、ALR2 的晚到摘要與重試保護不受回退影響。

## 6. 部署後觀察

- `restock_notify_clicks`：同一則通知只增加一次；失效的延後入口不再增加，也不再多送 `view_cart`。
- 已知限制：
  - 「較新的操作」以本分頁開啟紀錄的內容是否改變判斷（沿用 ALR2）；其他分頁、其他裝置不在保護範圍。
  - 延後入口的會員規則沿用通知意圖：只允許一次「未登入 → 登入」的首次辨識，其他會員變動都使入口失效（顧客可從頁首「我的補貨登記」或購物車手動進入）。
