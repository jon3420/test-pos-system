# R54.4／MBV2-HF1-C6.2 晚到回呼識別與被取代操作保護（ALR2）— 營運部署／回退指引

版本識別：`R54_4_MBV2_HF1_C6_2_RESTOCK_LATE_IDENTITY_SUPERSESSION_GUARD_FIX`（前台診斷版本標記 `R54.4-C6.2-ALR2`）
基準：`P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_RESTOCK_ANDROID_LIFECYCLE_RESUME_FIX_APP_ROOT.zip`（ALR1，SHA-256 `3246e4af…5584c8ac4`）

> 本輪停在交付審核，**尚未部署、尚未真機驗收**。本機通過只證明程式修正與保護成立，不代表 Android 真機問題已解決。

## 1. 變更範圍

| 類型 | 檔案 |
|---|---|
| 產品（前台） | `public/line-order.html`：同一次通知操作的「歸屬」檢查（主流程、晚到摘要、「無法確認」的重新開啟、初始化失敗的重新開啟、取消與 shown／displayed 寫入）；診斷版本 ALR2 |
| 測試（新增） | `scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-late-identity-supersession-guard-fix.js`、`…-upgrade-rollback.js` |
| 文件 | `docs/R54_4_MBV2_HF1_C6_2_RESTOCK_LATE_IDENTITY_SUPERSESSION_GUARD_FIX/` |

後端、資料表、API、付款、環境變數、店家設定、購物車保存格式：**未變更**。
瀏覽器儲存鍵：**未新增**；開啟去重紀錄 `restock_link_opened_<店別>` 的格式：**未變更**（歸屬只在記憶體比對紀錄的完整內容）。
診斷紀錄 `restock_link_diag_hist_<店別>`：欄位與 ALR1 相同，只有 `ver` 改為 `R54.4-C6.2-ALR2`，並新增階段名稱 `superseded_*`。

## 2. 部署

1. 備份正式資料庫（本輪不改資料）。
2. 以完整 APP_ROOT ZIP 取代程式目錄（保留 `.env`、資料庫、`uploads/`）。
3. `npm ci`（依賴未變更），重新啟動，確認 `GET /api/health` 與點餐頁正常。
4. 依 FINAL_REPORT「手機驗收」步驟測試（Android 與 iPhone 都要做）。

## 3. 確認手機實際執行的版本

點過通知之後開 `https://liff.line.me/<LIFF ID>?store_id=<店別>&restock_diag=1`，最新一筆診斷第二行應為 `版本 R54.4-C6.2-ALR2`。顯示 `R54.4-C6.2-ALR1` 或「舊版（無標記）」＝手機沒有執行本版。

## 4. 新的停止原因

| 診斷 | 意義 |
|---|---|
| `停止 superseded` ＋ 階段 `superseded_main` | 主流程等待中，本通知的開啟紀錄已被同一分頁較新的操作改寫 |
| `superseded_late` | 「無法確認」等待中、晚到摘要處理前發現被取代 |
| `superseded_retry` | 顧客（或保留的舊事件）按「無法確認」提示的「重新開啟」時發現被取代 |
| `superseded_err_retry` | 按「補貨通知暫時無法開啟」的「重新開啟」時發現被取代（不承接、不新建 attempt） |
| `superseded_err` | 初始化例外時已被取代，因此不顯示重新開啟 |
| `superseded_cancel`／`superseded_shown`／`superseded_displayed` | 被取代後不寫取消／已顯示／登入入口紀錄，也不送開啟請求 |

這些都是正常的保護結果，不需要處理。若真機上同一則通知出現「沒有開啟」且停止原因是 `superseded_*`，代表同一分頁已有較新的通知或頁面處理了這次開啟。

## 5. 回退

以 ALR1 基準 ZIP 取代程式目錄並重新啟動；不需資料庫還原、不需清除顧客瀏覽器資料（實測 U2：ALR1 可讀 ALR2 寫入的紀錄與診斷）。

回退後恢復的限制（實測 U2）：舊通知處於「無法確認／重新開啟」等待時，若同一分頁已有較新的通知完成開啟，舊通知的晚到摘要或舊的「重新開啟」仍可能重新開啟購物車／清單、覆寫較新的紀錄並多送一次開啟請求；初始化失敗後的重新開啟也可能新建 attempt。ALR1 的生命週期暫停與接續能力不受回退影響。

## 6. 部署後觀察

- `restock_notify_clicks`：同一次通知只增加一次；被取代的舊操作不再增加。
- 已知限制：
  - 「較新的操作」以本分頁開啟紀錄的內容是否改變判斷。同一分頁其他頁面寫回**完全相同**的紀錄內容（逐位元組相同，含時間戳）不會被當成取代——實際上新的寫入一定帶新的時間與 attempt，不會發生。
  - 同一分頁以外（其他分頁、其他裝置）的開啟不在這個保護範圍；那些各自有自己的分頁紀錄，原本就互不覆寫。
