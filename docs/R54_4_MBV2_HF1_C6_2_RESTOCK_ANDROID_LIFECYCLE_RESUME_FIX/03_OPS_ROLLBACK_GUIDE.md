# R54.4／MBV2-HF1-C6.2 Android 補貨通知頁面生命週期與自動開啟接續補修 — 營運部署／回退指引

版本識別：`R54_4_MBV2_HF1_C6_2_RESTOCK_ANDROID_LIFECYCLE_RESUME_FIX`（前台診斷版本標記 `R54.4-C6.2-ALR1`）
基準：`P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_RESTOCK_CALLBACK_IDENTITY_TIMEOUT_FALLBACK_DEDUPE_FIX_APP_ROOT.zip`（SHA-256 `b10fa998…bee85e828`）

> 本輪停在交付審核，**尚未部署、尚未真機驗收**。本機通過只證明程式修正與保護成立，不代表 Android 真機已修復。

## 1. 變更範圍

| 類型 | 檔案 |
|---|---|
| 產品（前台） | `public/line-order.html`：頁面生命週期（離頁中／恢復）改為可恢復；通知自動開啟在離頁中「暫停」而不是無聲結束；初始化非同步例外改為可見、可重試；補強手機診斷 |
| 測試（新增） | `scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-android-lifecycle-resume-fix.js`、`…-upgrade-rollback.js` |
| 文件 | `docs/R54_4_MBV2_HF1_C6_2_RESTOCK_ANDROID_LIFECYCLE_RESUME_FIX/` |

後端、資料表、API、環境變數、店家設定、購物車保存格式、開啟去重紀錄格式（`restock_link_opened_<店別>`）：**未變更**。瀏覽器儲存鍵：**未新增**（升級回退實測 U1／U2）。

唯一的格式變動：既有診斷鍵 `restock_link_diag_hist_<店別>`（localStorage，最多 6 筆、24 小時）每筆新增欄位 `ver`、`plat`、`env`、`leave`、`stop`、`err`、`lc`。只有原因碼，不含網址、商品識別、授權碼、state、權杖或會員憑證。上一版讀取時忽略新欄位（實測 U2：檢視頁正常）。

## 2. 部署

1. 備份正式資料庫（本輪不改資料）。
2. 以完整 APP_ROOT ZIP 取代程式目錄（保留 `.env`、資料庫、`uploads/`）。
3. `npm ci`（依賴未變更），重新啟動，確認 `GET /api/health` 與點餐頁正常。
4. 依 FINAL_REPORT「手機驗收」步驟測試（Android 與 iPhone 都要做）。

## 3. 確認手機實際執行的版本

開啟 `https://liff.line.me/<LIFF ID>?store_id=<店別>&restock_diag=1`（點過通知之後再開），頁面底部「補貨通知開啟診斷碼」每筆第二行：

- `版本 R54.4-C6.2-ALR1` → 手機執行的是本版。
- `版本 舊版（無標記）` → 該筆紀錄由舊版產生（快取、未部署或尚未重新載入）；這種紀錄不能用來判斷本版是否修好。

## 4. 新診斷欄位怎麼讀

| 欄位 | 意義 |
|---|---|
| 平台 | `android`／`ios`／`other`／`unknown`（只供診斷，不影響任何判斷） |
| 環境 | `line_ua`／`web_ua` ＋ `/liff_client`／`liff_external`／`liff_none`；SDK 初始化完成前為 `liff_unknown` |
| 離頁 | `y:<原因>`＝目前判定正在離開；`n:<原因>`＝最近一次由什麼恢復（`pageshow`、`pageshow_bfcache`、`alive_pagehide`、`alive_beforeunload`）；`n`＝從未離頁 |
| 停止 | `done` 已完成顯示；`cancelled` 顧客取消；`superseded` 被較新的操作取代；`member_changed` 會員變動；`already_opened` 同一次已開過；`id_unknown` 無法確認是否同一回呼；`invalid_link`；`init_exception` 初始化例外；`leaving` 正在離頁中暫停（之後沒有其他紀錄＝文件確實離開或一直沒有恢復） |
| 錯誤 | `<錯誤類型>@<最後階段>`，例如 `TypeError@attempt_new`（不含錯誤訊息或堆疊） |
| 生命週期 | `pagehide:p0:hidden@+3200`（事件:persisted:可見狀態@頁面載入後毫秒）、`beforeunload`、`pageshow:p1`、`vis:hidden`、`leave:<原因>`、`resume:<原因>` |
| 階段 | 新增 `init_start`、`suspend_<檢查點>`、`resume_<檢查點>`、`stop_<原因>`、`attempt_resume`、`init_error`、`init_retry`、`init_error_dismissed` |

Android 若仍異常，請把整段診斷碼複製回報；重點看「版本」「離頁」「停止」「錯誤」與「生命週期」五項。

## 5. 回退

以基準 ZIP 取代程式目錄並重新啟動；不需資料庫還原、不需清除顧客瀏覽器資料。

回退後恢復的限制（實測 U2）：首屏、SDK 或商品對照等待中若收到 pagehide／beforeunload（之後文件仍存在），通知自動開啟會再次停在 pending、不開清單也不開購物車；手動「我的補貨登記」與「查看購物車」仍正常。本版寫入的診斷新欄位在上一版不顯示。

## 6. 部署後觀察

- `restock_notify_clicks`：每次通知點擊（新的 navigate）只增加一次；恢復接續、多次生命週期事件、初始化例外後按「重新開啟」都不另外增加。
- 本版的已知取捨：
  - `beforeunload` 之後 4 秒、文件仍可見且仍在執行，才判定「沒有離開」。若真正的導向在網路很慢、超過 4 秒才換頁，舊頁可能在換頁前先開出清單／購物車並記錄一次顯示（畫面確實顯示過）。
  - 頁面放進往返快取（bfcache）凍結期間，若在同一分頁的其他頁面把會員換成 B 再換回與原本**完全相同**的 A 會員憑證，恢復時無法察覺（換成不同會員、登出、或 A 重新登入取得新憑證都會察覺並使舊操作失效）。
