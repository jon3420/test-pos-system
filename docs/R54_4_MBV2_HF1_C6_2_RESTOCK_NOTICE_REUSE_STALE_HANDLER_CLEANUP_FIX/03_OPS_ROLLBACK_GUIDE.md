# R54.4／MBV2-HF1-C6.2 提示容器重用後的舊事件清理（ALR4）— 營運部署／回退指引

版本識別：`R54_4_MBV2_HF1_C6_2_RESTOCK_NOTICE_REUSE_STALE_HANDLER_CLEANUP_FIX`（前台診斷版本標記 `R54.4-C6.2-ALR4`）
基準：`P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_RESTOCK_DEFERRED_ENTRY_SUPERSESSION_GUARD_FIX_APP_ROOT.zip`（ALR3，SHA-256 `a17aa52c…c9b93685`）

> 本輪停在交付審核，**尚未部署、尚未真機驗收**。本輪不證實、也不解決 Android 真機原始漏開原因。

## 1. 變更範圍

| 類型 | 檔案 |
|---|---|
| 產品（前台） | `public/line-order.html`：通知提示（`#restockNotice`）被下一則提示重用後，保留的舊控制（延後入口的「查看」「✕」、「無法確認」的「重新開啟」「✕」、「暫時無法開啟」的「重新開啟」「✕」）不再刪除或操作較新的提示；診斷版本 ALR4 |
| 測試（新增） | `scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-notice-reuse-stale-handler-cleanup-fix.js`、`…-upgrade-rollback.js` |
| 文件 | `docs/R54_4_MBV2_HF1_C6_2_RESTOCK_NOTICE_REUSE_STALE_HANDLER_CLEANUP_FIX/` |

後端、資料表、API、付款、環境變數、店家設定、購物車保存格式：**未變更**。
瀏覽器儲存鍵：**未新增**；開啟去重紀錄格式：**未變更**。
診斷紀錄：欄位不變，`ver` 改為 `R54.4-C6.2-ALR4`，新增階段名稱 `notice_stale_*`。

## 2. 部署

1. 備份正式資料庫（本輪不改資料）。
2. 以完整 APP_ROOT ZIP 取代程式目錄（保留 `.env`、資料庫、`uploads/`）。
3. `npm ci`（依賴未變更），重新啟動，確認 `GET /api/health` 與點餐頁正常。
4. 依 FINAL_REPORT「手機驗收」步驟測試（Android 與 iPhone 都要做）。

## 3. 確認手機實際執行的版本

點過通知之後開 `https://liff.line.me/<LIFF ID>?store_id=<店別>&restock_diag=1`，最新一筆診斷第二行應為 `版本 R54.4-C6.2-ALR4`。顯示 ALR3 或更早＝手機沒有執行本版。

## 4. 新的診斷階段

| 階段 | 意義 |
|---|---|
| `notice_stale_entry_view`／`notice_stale_entry_dismiss` | 延後入口的舊「查看」／「✕」在提示已被重用後觸發；無副作用 |
| `notice_stale_id_retry`／`notice_stale_id_dismiss` | 「無法確認」提示的舊「重新開啟」／「✕」；無副作用 |
| `notice_stale_err_retry`／`notice_stale_err_dismiss` | 「暫時無法開啟」提示的舊「重新開啟」／「✕」；無副作用 |

這些都是正常保護結果，不需要處理。

## 5. 回退

以 ALR3 基準 ZIP 取代程式目錄並重新啟動；不需資料庫還原、不需清除顧客瀏覽器資料（實測 U2：ALR3 可讀 ALR4 寫入的紀錄與診斷）。

回退後恢復的限制（實測 U2 與報告第 3 節基準結果）：
- 提示容器被較新的提示重用後，保留的舊「查看」或「✕」會刪除較新的提示。
- 若舊入口當下仍有效（開啟紀錄尚未改變），舊「查看」除了刪除較新提示，還會開出購物車並計 1 次開啟。
- 「暫時無法開啟」提示被重用後，舊「重新開啟」同樣會刪除較新提示並承接開啟。
- 延後後會員變動、提示被重用時，舊「✕」仍可能把紀錄改寫為 cancelled。

ALR3 的延後入口保護、ALR2 的晚到摘要與紀錄保護、ALR1 的生命週期接續都不受回退影響。

## 6. 部署後觀察

- `restock_notify_clicks`：同一則通知只增加一次；失效的舊控制不再增加。
- 合法的「查看」照常開啟一次；合法的「✕」只取消本入口並移除自己的提示。
