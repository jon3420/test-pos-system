# R54.4／MBV2-HF1-C6.3 延伸：今日販售管理「批次販售狀態」與「本次通知方式」— 交付審核報告

日期：2026-12-15（台灣時間）
狀態：**停在交付審核。** 未部署、未操作正式資料、未發送真實 LINE 訊息、未呼叫 LINE Pay／Sandbox，Android／iPhone 實機驗收也還沒做。本報告所有「通過」都是本機隔離環境（暫存資料庫、LINE 傳輸替身、可控時鐘）的結果；本機模擬傳輸成功只證明本機受測流程，不代表正式環境或顧客手機已收到。

## 0. 摘要

- **新增功能**：後台「LINE 商品 → LINE 商品管理 → 今日販售管理」在既有單項按鈕列下方新增「批次販售狀態」：沿用商品列勾選框、顯示本次選取數量、四種互斥狀態（正常販售／今日完售／暫停販售／長期下架）、三種本次通知方式（沿用現有設定〔預設〕／本批次合併通知／本批次逐品通知），確認清單後才提交。
- **一次後端請求、一個 durable 交易**：商品狀態、操作紀錄、應有的通知事件同時寫入或同時不寫（取代前端逐品 PATCH 迴圈）；交易中途故障整批回滾（已實測）。
- **操作隔離不是只加 batch_id**：本批次合併使用 R1 不認得的專屬狀態（群組 `op_collecting`、事件 `op_merge_queued`），入組查詢與唯一索引都含操作識別；一般自動事件與其他操作即使在同一分鐘也不會混入（M2 實測：X、Y、一般 E 三則互不混入）。本批次逐品使用 `op_queued`，不進任何合併群組、不等 60 秒，並記錄發送總開關世代，在逐筆 claim 交易內核對（M8b 實測：等待重試期間總開關關→開不自動重試）。
- **防重**：持久化操作鍵＋內容雜湊（同鍵同內容重送只取回第一次結果；同鍵異內容 409）；確認後衝突以「相關欄位指紋」判斷（不是秒級 updated_at；S4 實測只改「參與自動通知」而 updated_at 不變時仍能偵測）。
- **「沒有收到通知」查核**：以真實顧客頁（Chrome）＋實際請求本文＋資料庫核對，兩種訂閱方式在未修改 R1 與候選版**結果完全相同（13／13）**。截圖二的組合（有效登記 1 人／4 份、已同意 0、符合資格 0、排除未同意通知 1）可由「發送總開關關閉（或必要設定不完整）時登記」完整重現，之後打開總開關也不會補寫同意；opt_in 未勾選、既有登記從未按訂閱、新週期未勾選也會產生同樣的「未同意」。依程式與重現，這是既有規格，**沒有找到同意未保存或綁錯週期的產品缺陷，沒有修改同意流程**。無法確認正式環境該筆屬於哪一種原因（見 §3）。後台把 `none` 由「—」改顯示為「未訂閱」（只依後端 notify_consent）。
- **驗收**：同一份定稿腳本兩版：後端 候選 **44／0**、未修改 R1 **5／33**（R1 通過的 5 項全是 G；N 類全數失敗，無空成立）；後台介面 候選 **14／0**、R1 **2／8**（G 全通過）；同意查核 兩版皆 **13／0**（全 G）。升級／回退（實際 R1 服務 ↔ 本版，同一資料庫）**18／0**。成對回歸 28 支：失敗集合 27 支完全相同，1 支為未修改 R1 上的時序不穩（重跑兩次兩版皆 30／0，原結果保留）。
- **回退**：直接回退 R1 已實測安全（不混組、不改走逐品、不換 key、保留已受理證據），但收集中的本批次群組會一直占用名額，所以回退到 R1 **必須**先執行新的回退前處理工具 `scripts/restock-batch-op-rollback-prepare.js`（乾跑／實際／冪等，已以實際 R1 服務驗證）。

## 1. 實際基準與附件

| 項目 | 結果 |
|---|---|
| 基準 ZIP | `P3CD_DEPLOY_R54_4_MBV2_HF1_C6_3_RESTOCK_MERGED_AUTO_NOTIFY_R1_APP_ROOT.zip` |
| SHA-256／大小 | `4bef2398473a2644612f0ac87da81390343358872491640b2cde1f12d338436b`／52,601,849 bytes（相符） |
| 檔案／ZIP 項目 | 1,687／1,795（相符） |
| 路徑安全 | 無絕對路徑、上層路徑、反斜線、重複項目、符號連結 |
| Manifest | 1,684 筆大小與 SHA-256 全部相符；manifest 外只有 3 份自我參照文件 |
| 已閱讀 | R1 的 00_FINAL_REPORT、01_TEST_RESULTS、02_FILE_MANIFEST、03_OPS_ROLLBACK_GUIDE；專案文件中的 R1 報告 |
| **未收到** | 四張參考圖（`image(20261215-012423).webp`、`image(20261215-012431).webp`、`image(20261215-012505).png`、`image(20261215-012558).webp`）——本報告沒有看過任何一張，畫面位置依指令文字描述（圖三紅框＝今日販售管理操作列）與現有程式判定；R1 的獨立複核報告；R2 ZIP；原 C6.3 ZIP |

建立未修改基準樹（只讀）、R1 執行樹（基準＋`npm ci`＋本輪測試腳本副本）與候選工作樹；組裝一律從基準 ZIP 重新解壓，再套用 §4 的明確變更清單。

## 2. 現況稽核結論（修改前）

| 位置 | 現況 | 對本輪的意義 |
|---|---|---|
| `public/index.html` 今日販售管理 | 勾選框 `.lpm-chk`、主按鈕與單項按鈕列 | 新區塊放在單項按鈕列下方（圖三紅框依文字描述） |
| `app.js` `lpmGetSelected`／`lpmBatch`／`_lpmBatchSend` | **前端逐品 PATCH 迴圈**（每次 5 個並行），部分成功／部分失敗都可能發生 | 不能用來做原子整批；新功能改走單一後端請求 |
| `routes/products.js` `_c6Write`／`line-status`／`line-settings` | 單品寫入時以前後快照建立恢復事件，同一 durable 交易 | 批次沿用同一套 `captureBefore`／`recordAfterInTx` |
| `utils/restockAuto.js` | 事件 `queued`（逐商品）／`merge_queued`（一般合併）；逐商品批次每筆 claim 前 `staleReasonRaw` 核對 epoch／參與版本，**不讀發送總開關世代** | 本批次逐品若直接繞回一般逐品佇列，會恢復 R1 審核的 A／A2／A3 缺口 → 新增世代核對 |
| `utils/restockMerge.js` | 收集中查詢與唯一索引 `idx_rmg_collecting` 鍵＝店／會員／供應日／方式／合併世代／epoch，**沒有操作邊界** | 只在訊息或欄位多寫 batch_id 仍會被一般事件找到並併入 → 改用專屬狀態＋專屬索引 |
| `utils/restockNotify.js`／`productDemand.js` | 同意只綁本週期 `request_uuid`；只有通知可用時才建立 | 見 §3 |
| `utils/migrationV2.js` | 合併群組隨補貨通知紀錄匯出，未完成者匯入轉為歷史；`restock_auto_events` 不匯出 | 新狀態 `op_collecting` 需納入「未完成轉歷史」 |

## 3. 「沒有收到通知」查核

### 3.1 方法

腳本 `smoke-r54-4-mbv2-hf1-c6-3-batch-consent-diagnosis.js`：真實 Chrome 開啟顧客點餐頁 `line-order.html`（LIFF SDK 替身），點商品卡的補貨登記、勾選或按鈕送出；攔截實際請求本文（`notify_consent`、`consent_mode`、`consent_text_version`、`consent_action`、`request_uuid`）；再讀資料庫核對 `product_demand_requests`／`product_demand_consents`（狀態、來源、文案版本、綁定週期）；後台「登記明細」與「預覽」走正式 API。同一份腳本跑兩版。

### 3.2 結果（兩版皆 13／13 通過，全為 G）

| 案例 | 實測 |
|---|---|
| C1 opt_in 勾選 | 表單預設未勾；送出 `notify_consent=true`、`consent_mode=opt_in`、版本 `restock-notify-c4-v1`；資料庫 granted（`customer_checkbox`），綁定本週期 |
| C2 opt_in 未勾 | 請求本文沒有 `notify_consent`；資料庫無同意紀錄；預覽排除「未同意通知」 |
| C3 登記即訂閱、通知可用 | 表單揭露「送出即訂閱…」，按「登記並通知我」送出 `consent_action=register_subscribe`；granted（`register_submit`），綁定本週期 |
| **C4 登記即訂閱、總開關關閉時登記 4 份** | 顧客頁**不顯示任何訂閱說明**、不送同意；之後打開總開關**不補寫**。後台明細 1 人／4 份、同意 none；預覽 有效 1 人／4 份、已同意 0、符合資格 0、排除未同意通知 1——**與截圖二相同的組合** |
| C5 既有未訂閱登記 | 顯示「訂閱補貨通知」按鈕，按下只新增本週期同意（`customer_subscribe`），預覽不再排除 |
| C6 撤回 | revoked；預覽排除「已撤回同意」 |
| C7 匯入後待重新確認［FX］ | 預覽排除「同意需重新確認」；顧客頁顯示「重新訂閱」 |
| C8 切換訂閱方式／新週期 | 切換 opt_in→登記即訂閱→opt_in，既有同意不變；取消後重新登記（未勾）不沿用舊週期同意 |
| C9 正常→正常、重新開啟自動通知 | 只有真正恢復時推播 1 則；重複儲存與新基線不建立事件、不補發 |

### 3.3 結論（區分證據等級）

- **截圖證明**：該筆目前被「未同意通知」排除（指令轉述；圖片本身未收到）。
- **本機重現**：此組合可由「總開關關閉或必要設定不完整時登記」、「opt_in 未勾選」、「既有登記從未按訂閱」、「取消後新週期未勾選」產生；全部是既有規格。兩版行為相同。沒有重現到「顧客在正確揭露下確認訂閱，卻沒有保存或綁錯週期」，因此**沒有修改同意流程**，沒有替舊登記補寫 granted、沒有恢復撤回、沒有略過收件人資格。
- **尚無法確認**：正式環境那一筆屬於哪一種原因（需要該筆的登記時間與當時總開關／設定狀態）。可由店家在後台「登記明細」看到「未訂閱」，再請顧客按「訂閱補貨通知」（OPS §3、§7 第 19 步）。不需要提供權杖、密碼或完整會員識別碼。
- 另外：即使同意有效，只重複儲存「正常販售」、商品原本就是正常、只打開參與或自動通知（新基線）都沒有恢復事件，不會推播。
- **呈現改善**：後台登記明細的 `none` 顯示由「—」改為「未訂閱」（`public/js/app.js`，值仍只來自後端 `notify_consent`）。批次結果畫面也會以後端實際事件狀態顯示「排除：未同意通知 N」。

## 4. 實際修改

### 4.1 變更清單（相對 R1）

| 檔案 | 類別 | ＋／− 行 | 內容 |
|---|---|---|---|
| `utils/restockBatchOps.js` | 新增 | 315 | 預覽、原子提交、操作明細、回退到 R1 前處理、migrate |
| `utils/restockAuto.js` | 修改 | +38／−12 | `recordAfterInTx(opts)`：本次方式決定事件狀態（`op_merge_queued`／`op_queued`）並記錄 `batch_op_uuid`、`notify_mode`、`send_gen`；`processQueued` 原子領取四種排隊狀態；`processEvent` 與 `staleReasonRaw` 對本批次逐品核對總開關世代；自動開關關閉取消 `op_*`；開機恢復 `op_processing→op_queued`；查詢欄位 |
| `utils/restockMerge.js` | 修改 | +35／−22 | migrate 呼叫批次 migrate；入組依本次方式分流（`op_collecting`＋操作識別 vs `collecting`＋無操作識別）；到期關閉、排程、開機恢復、掃描、合併關閉／總開關關閉作廢、店家取消、回退到 R2 前處理都納入 `op_collecting`／`op_*`；匯出 `_cancelUnattemptedRaw` |
| `utils/migrationV2.js` | 修改 | +2／−1 | 匯入時 `op_collecting` 與其他未完成群組一樣轉為歷史 |
| `routes/products.js` | 修改 | +23 | `POST /batch-sale-status/preview`、`POST /batch-sale-status`、`GET /batch-sale-status/:op`（固定路徑，在 `/:id` 前；`requireFeature('line_order')`；店別取 `req.storeId`） |
| `public/js/app.js` | 修改 | +235／−3 | 區塊邏輯、確認視窗、舊回應丟棄、重試、結果分項與後端事件明細；登記明細 `none`→「未訂閱」；合併紀錄新狀態標籤 |
| `public/index.html` | 修改 | +20／−1 | 區塊標記；`app.js?v=r54-4-mbv2-hf1-c6-3-bss1` |
| `scripts/restock-batch-op-rollback-prepare.js` | 新增（運維工具） | 38 | 回退到 R1 前處理 |
| `scripts/lib/bss-common.js` 與 4 支 `smoke-…-c6-3-batch-*.js` | 新增（測試） | — | §7 |

沒有修改：顧客頁、`server.js`、`utils/db.js`、`restockNotify.js`、`productDemand.js`、R1 的 `restock-merge-rollback-prepare.js`、任何既有測試；外帶／外送下單日期、預訂截止、庫存算法、宅配圖片、三通路加購、LINE Pay、快閃場次、購物車保存格式；Android POS、License API、Android License Sync、Android Feature Gate、Zeabur 部署架構。

### 4.2 資料結構／索引（additive、可重複執行）

| 新增 | 理由 | 遷移／預設 |
|---|---|---|
| 表 `restock_batch_ops`（op_uuid、store_id、op_key、request_hash、target_status、notify_mode、product_ids、result_json、actor、created_at、import_source） | 持久化操作邊界與防重送；重啟後仍能回放結果 | `CREATE TABLE IF NOT EXISTS` |
| `UNIQUE idx_rbo_key(store_id, op_key)` | 同店同鍵只能一筆（前端 disabled 不是唯一防護） | — |
| `UNIQUE idx_rbo_uuid(op_uuid)` | 操作識別 | — |
| `restock_auto_events.batch_op_uuid`、`notify_mode` ＋索引 | 事件來源與本次方式；重啟後仍可判斷 | 既有列 NULL＝與 R1 相同 |
| `restock_merge_groups.batch_op_uuid` | 群組屬於哪一次操作 | 既有列 NULL＝一般群組 |
| `UNIQUE idx_rmg_op_collecting(store_id, batch_op_uuid, line_user_id, supply_date, fulfillment_mode, merge_gen, auto_epoch) WHERE status='op_collecting'` | 本批次收集中群組的唯一性；一般群組的 `idx_rmg_collecting` 只看 `status='collecting'`，兩者互不干擾 | — |

## 5. 模式規則與操作隔離

### 5.1 優先順序（後端以提交當下規則判定，不換另一種方式）

1. 輸入驗證（空選取、重複、非法狀態／方式、未經預覽）→ 400；本店找不到（含跨店）→ 404；未登入 401；未開通 LINE 點餐 403。整批不寫入。
2. 同店同操作鍵：同內容回放、異內容 409。
3. 指紋衝突 → 409，整批不寫入。
4. 只寫入狀態真的改變的商品（`sale_status`；不動 show_on_line、份數、已售、時段、日期、auto_restore_next_day）。
5. 通知：
   - 目標狀態不是「正常販售」→ 不發恢復通知。
   - 沿用：與 R1 完全相同（含總開關關閉時照建事件、處理時以 `send_disabled` 略過；回應不列為待處理通知而是顯示原因，M6c）。
   - 本批次合併／逐品：總開關、必要設定、自動通知（合併另需合併開關）任一不成立 → 不建立事件、回報原因，不改走另一方式。
   - 其餘沿用正式快照、triggerFields 與最近可訂日期：只有參與且真正恢復（或可訂日提早）的商品建立事件。

### 5.2 本批次合併

事件 `op_merge_queued` → 入組時只找 `status='op_collecting' AND batch_op_uuid=本次`；一般事件只找 `status='collecting' AND batch_op_uuid IS NULL`。分組鍵＝店／收件人／供應日／取餐方式／本次操作（＋合併世代、epoch）。窗口固定 60 秒（第一個成員入組起算，其他操作不會延長）。到期後與一般群組共用同一個送出流程（重新核對成員、凍結訊息、單一 retry key、名額、點擊與歸因），不另做捷徑。合併開關關閉、合併世代、總開關世代、自動通知開關的作廢規則與 R1 相同。

### 5.3 本批次逐品

事件 `op_queued` → 既有逐商品自動批次（預覽→確認→逐筆送出）；不入任何合併群組；不等 60 秒。共用登記週期名額、內容快照、retry key 與結果不明保護。新增：事件記錄 `send_gen`，`processEvent` 開頭與每筆 claim 交易內的 `staleReasonRaw` 核對；不同或沒有 → `send_gen_stale`／`send_gen_unproven`。店家明確續送（接手）之後依 R1 既有規則視為人工授權。

## 6. 通知計數證據（本機替身）

- M1：同會員訂閱 A、B → 1 則含 A、B；只訂閱 A 的會員 → 1 則只含 A。
- M2：同會員、同日同方式、同一分鐘：批次 X（A、B）、批次 Y（C、D）、一般事件 E → 3 個群組、3 則，互不混入。
- M3／M4：全域合併開／關，本批次逐品 → 各 2 則，0 個合併群組，未推進時鐘。
- M5：勾兩項、一項本來就正常 → 只通知恢復的那一項；未同意 → 0 推播，明細列「未同意通知」。
- M6：合併在確認後被關／總開關關 → 狀態照套用、0 推播、不改走逐品；沿用＋總開關關 → 事件 `send_disabled` 略過、回應顯示原因。
- M8：本批次合併收集中總開關關→開 → 作廢、釋放名額、0 推播；本批次逐品等待重試期間關→開 → 各 1 次嘗試、不自動重試、key／名額保留。
- M9：逐品已預覽未確認時關→開 → 0 推播。M10：收集中重啟 → 同一群組、原截止時間、1 則。
- M11：手動通知已取得名額 → 逐品排除、共 1 則。M12：偏好「都可以」→ 1 則。M13：不同取餐方式 → 2 組 2 則。M14：合併關閉作廢不改逐品；自動通知關閉只改狀態。
- 計數口徑分開核對：商品寫入、事件、群組與成員、LINE 替身實際呼叫、accepted／unknown、DB 對應列；不以 API 請求數推算手機收到則數。真實 LINE 呼叫一律 0。

## 7. 驗收

### 7.1 層級與替身

`[API]` 正式路由（`node server.js` 子程序＋檔案型暫存 SQLite）；`[UI]` 真實 Chrome 操作後台與顧客頁；`[NET]` 攔截／延遲／中斷實際請求；`[DB]` 讀暫存資料庫檔；`[TX]` LINE 替身的實際呼叫紀錄；`[RS]` 以指定程式根目錄重新啟動；`[FX]` 故障注入或離線寫入（只用在交易中途故障、預覽後停住、送出中停住、停機時已排隊事件、匯入後待重新確認）；`[TOOL]` 執行回退前處理工具。替身：LINE Messaging API（有狀態）、送達後暫停閘門、可控時鐘、外部網路阻擋、LIFF SDK。資格、防重、可訂判斷、合併與提交函式都沒有替換。

### 7.2 同一份定稿腳本兩版

| 腳本 | 候選 | 未修改 R1 | 說明 |
|---|---|---|---|
| `…-batch-sale-status-notify-mode.js`（後端） | **44／0** | **5／33** | R1 通過的 5 項＝S0、G1～G4（全 G）；N 類 33 項全數失敗（API 不存在） |
| `…-batch-sale-status-ui.js`（後台介面） | **14／0** | **2／8** | R1 通過＝G0（既有按鈕與單品四狀態）、U8；N 類在 R1 因沒有區塊而例外失敗 |
| `…-batch-consent-diagnosis.js`（同意查核） | **13／0** | **13／0** | 全 G：兩版相同 |
| `…-batch-upgrade-rollback.js`（R1 ↔ 本版） | **18／0** | — | 需要兩個根目錄；以實際 R1 服務執行 |

升級／回退案例：P0 R1 基準；P1 升級（結構、既有群組不變、建立 X 收集中／Y 待重試／Z 已受理／S 送出中／W 逐品待重試／V 已排隊［FX］）；P2 直接回退 R1（X 不被一般事件併入、Y 同 key 同內容重試、S 轉結果待確認、V 不處理、W 不改合併不換 key 不續送）；P3 再升級（X 依原截止送 1 則只含 A、B；V 入專屬群組送 1 則；Y／Z 不重送；S 不重送；W 不續送）；P4 工具乾跑不改資料、實際執行剩餘 0、再執行 0、名額與 key 規則；P5 處理後 R1 不發送、名額可手動重新取得、再升級不復活；P6 MBV2 匯出含本批次群組、不含操作表與世代；本版與 R1 跨店匯入都只作歷史、0 推播。

### 7.3 成對回歸（未修改 R1 vs 候選，同一份腳本、同一時段，2026-12-15 02:15～03:17 UTC）

| 套件 | R1 | 候選 | 失敗集合 |
|---|---|---|---|
| c6-3 restock-merged-auto-notify | 61／0 | 61／0 | 相同 |
| c6-3 merged-link-browser | 19／0 | 19／0 | 相同 |
| c6-3 r1-send-master-switch-invalidation（不含 G8、R7） | 26／0 | 26／0 | 相同 |
| c4-restock-notify | 94／0 | 94／0 | 相同 |
| c4-1-dedupe-resume | 40／0 | 40／0 | 相同 |
| c4-5-restock-link | 42／0 | 42／0 | 相同 |
| c4-5-date-consent | 55／0 | 55／0 | 相同 |
| c3-sale-status-demand | 332／0 | 332／0 | 相同 |
| c5-restock-conversion | 42／0 | 42／0 | 相同（R1 報告時為 38／4，時段相依） |
| c5-1-consistency | 61／0 | 61／0 | 相同 |
| c6-auto-restock | 24／0 | 24／0 | 相同 |
| c6-1-auto-guard-recovery | 29／0 | 29／0 | 相同 |
| c6-1-pause-claim-release | 29／0 | 29／0 | 相同 |
| c6-1-restock-list-auto-toggle-ui | 40／0 | 40／0 | 相同 |
| c6-2-demand-cart-order-settlement | 43／1 | 43／1 | 相同（B3，R1 既有） |
| c6-2-unified-add-mode-shipping-popup | 49／0 | 49／0 | 相同 |
| c6-2-business-status-light-shipping-image | 42／0 | 42／0 | 相同 |
| c6-2-preorder-cutoff | 35／0 | 35／0 | 相同 |
| c6-2-preorder-cutoff-date-selection-guard | 18／0 | 18／0 | 相同 |
| c6-2-restock-notice-cart-routing-reopen-fix | 44／0 | 44／0 | 相同 |
| c6-2-restock-callback-identity-timeout-fallback-dedupe-fix | 37／0 | 37／0 | 相同 |
| c6-2-restock-member-change-sync-invalidation-fix | 17／0 | 17／0 | 相同 |
| **c6-2-restock-android-lifecycle-resume-fix** | **29／1（L11b）** | 30／0 | **不同**：失敗在未修改 R1；重跑兩次兩版皆 30／0 → 未修改基準上的時序不穩，原結果保留 |
| c6-2-restock-late-identity-supersession-guard-fix | 32／1 | 32／1 | 相同（DG：診斷版本字串 ALR2，R1 既有） |
| c6-2-restock-deferred-entry-supersession-guard-fix | 33／1 | 33／1 | 相同（VER：首輪未設定預期診斷版本 `R599_EXPECT_VER`）；補設 `R54.4-C6.3-MG1` 成對重跑：34／0、34／0 |
| c6-2-restock-notice-reuse-stale-handler-cleanup-fix | 18／1 | 18／1 | 相同（VER：首輪未設定 `R600_EXPECT_VER`）；補設後成對重跑：19／0、19／0 |
| c6-2-restock-android-open-timing-optimization-fix | 28／2 | 28／2 | 相同（DG3＋VER；VER 為首輪未設定 `R602_EXPECT_VER`）；補設後成對重跑：29／1、29／1（只剩 DG3，R1 報告所列 ALR5 DG3） |
| mbv2-migration | 121／0 | 121／0 | 相同 |

結論：沒有候選版造成的退步；既有失敗兩版相同。首輪三支因我沒有設定預期診斷版本環境變數而多出 VER 失敗（兩版相同），補設 `R54.4-C6.3-MG1`（本輪未改顧客頁，診斷標記仍是 R1 的值）後成對重跑，結果與 R1 報告所列一致。表中首輪數字保留不改。

### 7.4 既有斷言

沒有修改、刪除或相容化任何既有測試腳本；沒有改任何業務斷言。R1 的 K16（審核方腳本）與 U4d（C6.3 升級／回退，需 R2）本輪沒有對應檔案／基準可重跑，原結果與說明以 R1 報告為準，未報成新缺陷。

### 7.5 未執行

- `smoke-…-c6-3-restock-merged-upgrade-rollback.js`、`smoke-…-c6-2-preorder-cutoff-data-preservation.js`：需要未修改 R2 解壓樹，本輪未收到 R2 ZIP。因此「本版 → R2」回退路徑（含本輪對 `prepareRollback` 的擴充）**沒有以實際 R2 服務驗證**。
- `smoke-…-c6-3-r1-send-master-switch-invalidation.js` 的 G8、R7：需要原 C6.3 程式目錄，未收到；其餘 14 個案例已成對執行。
- 審核方重現腳本：未收到。

## 8. 首次失敗與修正歷史（未刪除）

| # | 對象 | 首次結果 | 原因 | 處理 |
|---|---|---|---|---|
| 1 | 後端腳本草稿 1（候選） | 42／1（M8b） | 腳本時序：退避 300ms，重試在切換總開關前已完成 | M8b 以 4 秒退避重啟服務（不是產品缺陷） |
| 2 | 後端腳本草稿 1（R1） | 12／26 | S2a／S2c／S2e／S6 在 R1 因路由 404 空成立 | 加「API 確實回應」前置 |
| 3 | 後端腳本草稿 2（R1） | 7／31 | M3b／M4b 在 R1 沒有事件時 `every()` 空成立 | 要求恰好兩個事件；定稿 R1 5／33 只有 G 通過 |
| 4 | 介面腳本草稿 1 | 14／0 | U5c 空成立（C 原本就是暫停）；結果畫面同一原因重複列出、語意不清 | 腳本改套用長期下架；**產品** app.js 改逐取餐方式呈現（凍結前） |
| 5 | 升級／回退草稿 1 | 17／1（P6a） | 夾具誤用已通知會員，備份沒有未完成本批次群組 | 改用新會員並加前置斷言 |
| 6 | 同意查核草稿 1 | 13／0（台北 10:0x）→ 重跑 1／9（台北 11:4x，兩版相同） | localStorage 會員工作階段 `expires_at` 用了平移後時鐘，瀏覽器以真實時鐘判為過期 | 改用真實時鐘；定稿兩版 13／0 |
| 7 | **產品** `restockBatchOps.apply()` | 成對回歸之後發現 | 沿用＋總開關關閉：R1 規則照建事件（處理時略過），回應卻列為「待處理通知」 | 改為 `scheduled:false`＋原因；新增 M6c；重跑本輪四支、C6.3 後端 61／0、MBV2 121／0 |

## 9. 替身與未驗證範圍

- 全部在本機隔離環境；沒有真實 LINE／LINE Pay、正式站、Android／iPhone。
- 沒有驗證跨程序或多服務實例；部署必須是單一服務程序。並發只驗證同一服務的同鍵連按（`Promise.all` 兩個 HTTP 請求）。
- 本版 → R2 回退沒有實際 R2 服務驗證（§7.5）。
- 本批次逐品被店家明確續送（接手）後，依 R1 既有人工規則不再受總開關世代限制（與手動批次相同語意）。
- R1 期間（直接回退、未做處理）本批次群組 `op_collecting` 不會到期處理、名額持續占用；這是要求先執行回退前處理的原因。

## 10. 升級、回退、搬家、環境

見 `OPS_ROLLBACK_GUIDE.md`：升級新增結構（§1）、使用方式（§2）、查核「沒有收到」（§3）、回退到 R1 的必要處理（§4.1）、搬家（§5）、監控（§6）。本輪沒有新增必要的環境變數；持久化路徑（`POS_DB_PATH`、`public/uploads/`）不變；主圖與宅配圖保存方式不變；程式覆蓋不包含刪除正式資料庫或上傳目錄。

## 11. Android／iPhone 真機步驟

見 `OPS_ROLLBACK_GUIDE.md` §7（第 14～20 步，尚未執行）。

## 12. 交付

| 檔案 | 說明 |
|---|---|
| `P3CD_DEPLOY_R54_4_MBV2_HF1_C6_3_BATCH_SALE_STATUS_NOTIFY_MODE_APP_ROOT.zip` | APP_ROOT（從基準 ZIP 重新解壓＋§4 變更清單組裝；不含 node_modules、測試資料庫、測試會員、日誌、上傳暫存、秘密） |
| `FINAL_REPORT.md` | 本報告（ZIP 外版本另有 §12.1 最終雜湊與全新解壓驗證） |
| `TEST_RESULTS.json` | 全部結果、逐斷言、草稿與首次失敗、回歸逐套件 |
| `FILE_MANIFEST.json` | 逐檔大小與 SHA-256（排除 3 份自我參照文件） |
| `OPS_ROLLBACK_GUIDE.md` | 升級、使用、查核、回退、搬家、真機步驟 |

### 12.1 候選 ZIP 全新解壓驗證（2026-12-15 04:3x～05:1x UTC）

- 候選 ZIP：SHA-256 `fe6105ac7a7a2e55943cf0e6ead50dbc250e3fa7724a77d549190232177fb203`，53,888,302 bytes；1,709 個檔案、1,819 個 ZIP 項目。（組裝工具第一次產生的候選 ZIP 漏掉 `02_FILE_MANIFEST.json`——清單在寫入 manifest 之前收集——已修正工具後重建，本節數字都是重建後的結果。）
- 無絕對路徑、上層路徑、反斜線、磁碟代號、重複項目或符號連結；manifest 1,706 筆大小與 SHA-256 全部相符，manifest 外只有 3 份自我參照文件。
- 與基準 R1 解壓樹逐檔比較：只有 §4 的 6 個修改檔不同；新增 22 個檔案（2 個產品、5 個測試、本輪文件 3 份＋截圖 11 張＋manifest 1 份）；沒有刪除。產品與測試檔與工作樹位元組相同。
- `npm ci` 成功；變更的 JS 全部 `node --check` 通過；空資料庫連續啟動兩次 health 200、`[restock_auto]`／`[restock_merge] boot recovery done`，新表、新欄位、新索引都建立。
- 在這份解壓目錄上：後端 **44／0**、後台介面 **14／0**、同意查核 **13／0**、升級／回退（R1 服務）**18／0**；結束後沒有殘留的受測服務程序。

### 12.2 最終 ZIP

最終 ZIP 由同一個組裝工具，從同一個基準 ZIP 與同一份變更清單產生，只換入本節更新後的文件。最終雜湊與最終解壓驗證寫在 ZIP 外的報告 §12.3 與 TEST_RESULTS `delivery`。

ZIP 內本輪文件目錄：`docs/R54_4_MBV2_HF1_C6_3_BATCH_SALE_STATUS_NOTIFY_MODE/`（00～03＋`screenshots/`：新區塊、合併受限、確認視窗、結果與未同意原因、原單品設定保留、窄畫面、顧客頁同意畫面）。ZIP 內報告無法寫入自身雜湊。

**停在交付審核。** 不是已部署、不是已完成 C6.3 真機驗收、不是已修好正式環境那一筆通知、也不是已確認手機收到。
