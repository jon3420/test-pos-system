# R54.4／MBV2-HF1-C6.2 Android 補貨通知開啟耗時分析與加速（ALR5）— 營運部署／回退指引

版本識別：`R54_4_MBV2_HF1_C6_2_RESTOCK_ANDROID_OPEN_TIMING_OPTIMIZATION_FIX`（前台診斷版本標記 `R54.4-C6.2-ALR5`）
基準：`P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_RESTOCK_NOTICE_REUSE_STALE_HANDLER_CLEANUP_FIX_APP_ROOT.zip`（ALR4，SHA-256 `4954890193598e70…1bf5e4`）

> 本輪停在交付審核，**尚未部署、尚未真機驗收**。本機加速數據是受控延遲的實驗室結果，不是 Android／iPhone 真機結果；
> 未經真機計時，不承諾 Android 已降到 5 秒內。

## 1. 變更範圍

| 類型 | 檔案 |
|---|---|
| 產品（前台） | `public/line-order.html`（唯一產品變更）：補貨通知頁的公開讀取提前併行、一次導向頁店家設定與 LIFF SDK 併行、會員身分確定後即接續（不等歷史好友同步）、本人資料同樣只等身分確定、本次文件載入自己的第一個 `pageshow` 不重讀店家設定、階段計時診斷、版本 ALR5 |
| 測試（新增） | `scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-android-open-timing-optimization-fix.js`、`…-upgrade-rollback.js`、`scripts/perf-r54-4-mbv2-hf1-c6-2-restock-android-open-timing.js`、`scripts/lib/alr5-open-timing.js` |
| 文件 | `docs/R54_4_MBV2_HF1_C6_2_RESTOCK_ANDROID_OPEN_TIMING_OPTIMIZATION_FIX/` |

後端、資料表、API、付款、環境變數、店家設定、購物車保存格式、共用模組 `public/js/line-member-gate.js`：**未變更**。
瀏覽器儲存鍵：**未新增**；開啟去重紀錄格式：**未變更**。
診斷紀錄（`restock_link_diag_hist_<店別>`，最多 6 筆、24 小時）：既有欄位不變，`ver` 改為 `R54.4-C6.2-ALR5`，新增兩個非敏感欄位 `tm`（階段計時）、`nv`（文件載入摘要）。

## 2. 部署

1. 備份正式資料庫（本輪不改資料）。
2. 以完整 APP_ROOT ZIP 取代程式目錄（保留 `.env`、資料庫、`uploads/`）。
3. `npm ci`（依賴未變更），重新啟動，確認 `GET /api/health` 與點餐頁正常。
4. 依 FINAL_REPORT 第 12 節「真機計時與診斷複製」在 Android 與 iPhone 各測至少 3 次。

## 3. 確認手機實際執行的版本

點過通知之後開 `https://liff.line.me/<LIFF ID>?store_id=<店別>&restock_diag=1`：
- 每筆紀錄第二行應為 `版本 R54.4-C6.2-ALR5`。顯示 ALR4 或更早＝手機沒有執行本版。
- ALR5 的紀錄多出「文件 …」與「計時 …」兩行。

## 4. 新的診斷欄位怎麼讀

計時都是**同一頁自本頁開始載入起算的毫秒**（`performance.now()`，單調時鐘）。一次導向頁（`liff_primary`）與最終頁（`page`）分開記錄；
**不含 LINE 開啟視窗之前、也不含上一頁的時間**，兩頁的數字不能直接相加成總耗時。

| 欄位 | 意義 |
|---|---|
| `文件 rs= re= sc= di=` | 伺服器開始回應、文件下載完成、主程式開始執行、文件解析完成 |
| `tz= ez= dz=` | 文件傳輸位元組、壓縮後大小、解壓後大小（`ez` 遠小於 `dz` 代表有壓縮；相同代表未壓縮） |
| `sdk=開始+耗時` | LIFF SDK 檔案的下載時間（瀏覽器資源計時） |
| `e_shop`／`e_menu`／`e_cal`／`e_ref`／`e_sdk` | 文件開頭提前送出的讀取：店家設定、菜單、行事曆、商品對照、SDK |
| `shop`／`sdk`／`liffinit`／`redirect` | 一次導向頁：取得店家設定、SDK 可用、`liff.init()`、導向離開（`redirect` 在文件很快卸載時可能來不及記下） |
| `first`／`cart_rst`／`vis` | 最終頁：首屏資料齊全、一般購物車還原、商品頁開始顯示 |
| `gate_id`／`gate` | 會員身分已確定、整個會員 Gate 結束（開始＝Gate 開始） |
| `dl_start`／`w_digest`／`w_restore`／`w_sdk`／`w_sdk_obs`／`w_gate`／`w_gate_ov`／`w_member`／`w_ref`／`w_overlay`／`w_restore2` | 通知流程各個等待的實際耗時與結果（`timeout`＝到達上限） |
| `susp_<位置>` | 離頁暫停的實際時間（ALR1 的離頁中暫停） |
| `dest`／`open`／`shown`／`deferred` | 決定目的地、目的畫面開始顯示、**必要資料已就緒**（購物車摘要已顯示，或本人清單已以有效資料顯示）、改顯示入口 |

## 5. 回退

以 ALR4 基準 ZIP 取代程式目錄並重新啟動；不需資料庫還原、不需清除顧客瀏覽器資料（實測 U2：ALR4 可讀 ALR5 寫入的開啟紀錄與診斷，
診斷檢視同時顯示兩版紀錄，ALR4 只是不顯示 `tm`／`nv`）。

回退後恢復的情況（本機實測，見報告第 7、8 節）：
- 一次導向頁恢復「主程式開始後才讀店家設定、讀完才載入 SDK」的串行等待。
- 最終頁首屏讀取恢復在文件解析完成後才送出。
- Gate entry 模式、session 過期時，補貨通知與本人資料恢復等整段會員 Gate（含歷史好友同步，最多 8 秒）。
- 初始化早於 load 事件完成時，第一個 `pageshow` 會多讀一次店家設定。
ALR1～ALR4 的分流、生命週期接續、去重、會員隔離、還原與舊事件防護不受回退影響。

## 6. 部署後觀察

- `restock_notify_clicks`：每次真正的新點擊只增加 1；重送、重新整理、返回不增加（與 ALR4 相同）。
- 診斷 `w_gate`／`w_member` 若常見 `timeout`，或 `susp_*` 常見數秒，請把診斷碼回傳（見報告第 12 節），這些是本輪本機無法證實的真機候選原因。
