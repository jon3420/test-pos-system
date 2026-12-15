# R54.4／MBV2-HF1-C6.3 同一波補貨多商品合併通知 — 交付審核報告

命名：`R54_4_MBV2_HF1_C6_3_RESTOCK_MERGED_AUTO_NOTIFY`
狀態：**停在交付審核。** 未部署；未操作正式資料；未發送真實 LINE 訊息；未呼叫 LINE Pay／Sandbox；Android／iPhone 實機驗收**未執行**（步驟見 OPS_ROLLBACK_GUIDE.md §7）。
開發與回退基準：`P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_UNIFIED_ADD_MODE_SHIPPING_POPUP_R2_APP_ROOT.zip`（C6.2 統一加購 R2）。

## 0. 摘要

| 項目 | 結果 |
|---|---|
| 功能 | 後台新增開關「同一位顧客的補貨通知合併發送（等候約 60 秒）」（設定鍵 `restock_auto_merge_enabled`，按店別，預設關閉，升級不自動開啟）。開啟後，同一位會員在 60 秒內、同一供應日期與取餐方式恢復販售的多項商品，合併成**一則** LINE 訊息，只推播一次 |
| 共用防重 | 合併成員與手動、逐商品自動通知競爭**同一套**登記週期名額，沿用既有部分唯一索引 `restock_notify_deliveries (store_id, request_uuid) WHERE claim=1`，在 durable 交易內原子取得 |
| 回退安全 | 每個商品對應都寫成既有表的一筆對應列：`claim=1`、`retry_key=NULL`，所屬批次 `status='merged'`。R2 的 worker、續送、開機恢復都不會把它當成單品工作送出，R2 的預覽也看得到證據。這一點以**實際執行 R2 原本的程式**證明（§7） |
| 本輪驗收（同一份定稿腳本、兩版） | 後端：候選 **61／61**，R2 8／43。瀏覽器：候選 **19／19**，R2 4／18。升級→回退→再升級＋MBV2：**20／20**（同一次執行同時使用兩版程式） |
| 定稿後失敗 | 3 次，都是測試腳本的讀檔競態或時序問題，不是產品缺陷；已保留紀錄並重新定稿到 v4（§10.4） |
| 回歸（成對，R2 vs 候選，同時段並行） | 24 個套件、26 次成對執行。失敗項目集合逐項相同：22 個套件（其中 4 個兩邊有相同的既有失敗）。有差異的 2 個都已查明：C4 的 MBV2 精確清單（已依規則修改並兩版重跑）、ALR5 的 DG3 寫死舊診斷版本字串（未改測試，照實列出）。見 §11 |
| 修改 | 產品 13 個檔案（修改 11、新增 2：合併模組與回退前處理工具）；測試新增 4 個、修改 1 個（MBV2 精確清單斷言，§11.2） |

## 1. 基準核對

| 項目 | 期望 | 實測 |
|---|---|---|
| SHA-256 | `bf460f73…257c641e` | 相同 |
| 大小 | 51,246,755 bytes | 相同 |
| 檔案／ZIP 項目 | 1,665／1,770 | 1,665／1,770 |
| 安全路徑 | 無絕對路徑、無 `..` | 0 筆不安全 |
| 逐檔 manifest | 1,662 筆＋3 份自我參照 | 1,662 筆大小與 SHA-256 全部相符，0 筆遺失；manifest 以外只有 3 份自我參照文件（`docs/R54_4_MBV2_HF1_C6_2_UNIFIED_ADD_MODE_SHIPPING_POPUP/00_FINAL_REPORT.md`、`01_TEST_RESULTS.json`、`02_FILE_MANIFEST.json`） |

建立了兩棵樹：未修改的基準樹（只用來比對；依賴另裝在 `node_modules`，不列入比對），以及工作樹。回歸與成對驗收用的 R2 程式，是基準樹的另一份副本：只另外放入本輪新增的 4 個測試檔，以及 §11.2 修改後的 C4 測試，產品程式完全未動。
已閱讀基準內 R2 的 FINAL_REPORT、TEST_RESULTS、FILE_MANIFEST、OPS_ROLLBACK_GUIDE，以及 C6.2 登記結算報告（基準內 `docs/R54_4_MBV2_HF1_C6_2_DEMAND_CART_ORDER_SETTLEMENT/00_FINAL_REPORT.md`；專案文件中也有同名報告）。尚待購買、訂購中的定義沿用 `demandSettlement.qtyView`／`reservedMap`。

## 2. 現況稽核：現有行為 → 實際函式／表格／路由 → 新接線位置

| 範圍 | 現有行為（基準 R2） | 實際函式／表格／路由 | C6.3 接線 |
|---|---|---|---|
| 事件觸發 | 商品明確恢復販售或增加額度時，在商品寫入的同一個 durable 交易內建立事件 | `routes/products.js _c6Write` → `restockAuto.captureBefore`／`recordAfterInTx` → `restock_auto_events(status='queued')` | `recordAfterInTx`：合併開關開啟時，事件改記 `status='merge_queued'`＋`merge_gen`（當時的合併世代）；關閉時與基準完全相同 |
| 最近可訂日期／取餐方式 | 各方式最近可訂日（台北時間、截止、行事曆、額度） | `restockAuto.nearestDates`、`routes/line-orders.evaluateProductOrderability` | 沿用（事件的 `modes_json`） |
| 全店 epoch／商品版本 | 開關 epoch＋商品參與版本；逐筆送出前核對 | `restockAuto.staleReasonRaw`、`products.restock_auto_version` | 群組記錄 `auto_epoch`；成員記錄 `product_auto_version`；送出前以同樣的規則核對 |
| 事件處理 | `processQueued` 原子領取 `queued → processing` → `processEvent` 預覽／確認 | `restockAuto.processQueued` | 同一迴圈另外原子領取 `merge_queued → merge_processing` → `restockMerge.ingestEvent`（入組） |
| 啟停／重啟恢復 | 關閉取消排隊事件；開機 `processing → queued` | `restockAuto.setEnabled`／`bootRecover`／`sweep` | 關閉時也取消 `merge_queued`；開關真正改變時，尚未送出的合併群組作廢（`invalidatePendingRaw`）；`merge_processing → merge_queued` 在 db 初始化時處理 |
| 名單資格 | 最新登記週期、有效同意、未撤回、未過期、取餐偏好、好友、本週期證據與名額 | `restockNotify.evaluateRecipient`、`cycleEvidence`、`claimFor` | 入組與首次送出前都直接呼叫同一個函式（帶 `ownBatch`／`ownDelivery`） |
| 份數 | 尚待購買＝原登記－已完成－訂購中 | `demandSettlement.qtyView`、`reservedMap` | 尚待購買 ≤ 0 → 排除（`ordering_in_progress`） |
| 同一週期唯一名額 | `restock_notify_deliveries` 部分唯一索引 `(store_id, request_uuid) WHERE claim=1`（手動、自動共用） | `restockNotify.migrate`、`confirmBatch` | 合併成員的對應列在入組交易內 `INSERT … claim=1`；遇到 UNIQUE 衝突 → `in_other_batch` |
| 逐筆送出／暫停／續送／取消／不明結果 | `runBatch`：durable claim → 交易後呼叫 LINE → `applyResult` | `restockNotify.runBatch`／`applyResult`／`resumeBatch`／`cancelBatch`／`recoverInterruptedOnBoot` | 合併另寫 `restockMerge.sendGroup`／`applyGroupResult`，結果分類與 `applyResult` 相同；`resumeBatch`／`cancelBatch`／`confirmBatch` 拒絕 `source='merged'`（409） |
| 傳輸 | 既有 `linePush.sendLinePush`（retry key、逾時、結果分類） | `utils/linePush.js` | 沿用，未修改，沒有另寫推播捷徑 |
| 名額共用的證據 | `cycleEvidence`：已受理／曾嘗試（不分批次） | 同上 | 對應列的狀態與嘗試次數跟群組同步，所以所有版本都看得到合併通知的證據 |
| 連結開啟與追蹤 | `product_ref`（商品 UUID）＋`rt`；`/product-ref`；`/track/open`（open_key 去重、本人收件核對） | `public/line-order.html _initRestockDeepLink` 等；`restockTracking.recordOpen` | 合併連結沿用同一外框，`product_ref`＝**群組公開識別**、`mg=1`；新增 `/merge-ref`、`/track/merge-open`；分流與清單在既有函式內加分支 |
| 後台設定／紀錄 | 自動通知開關、參與商品、事件紀錄、批次清單 | `routes/product-demand.js`、`public/index.html`、`public/js/app.js` | 新增合併開關、合併通知紀錄（續送／取消） |
| 遷移 | additive、idempotent | `utils/db.js` 依序呼叫各模組 `migrate` | 在 `restockAuto.migrate` 之後呼叫 `restockMerge.migrate` 與 `recoverInterruptedOnBoot` |
| 啟動 worker | `server.js` 開機恢復＋每分鐘 sweep | `server.js` | 新增合併開機恢復（2.1 秒）與定期檢查（預設 10 秒；`RESTOCK_MERGE_SWEEP_MS`） |
| MBV2 | 「補貨通知紀錄」分類只合併、不清除；未完成工作匯入後暫停 | `utils/migrationV2.js stepRestockNotify`、`snapshotPreservedRestock` | 新增 3 張表；匯入只作歷史；商品重新對應；合併世代列入保護鍵 |

稽核時特別確認：基準沒有任何只在群組內防重的機制可以沿用。C6.3 沒有另建一套跟手動或逐商品通知互不相通的發送系統，名額、證據、資格判斷與傳輸全部共用。

## 3. 實際修改

| 檔案 | 類型 | 內容 |
|---|---|---|
| `utils/restockMerge.js` | 新增 | 合併模組：遷移、設定與世代、入組、worker、首次送出／重試、結果寫回、開機恢復、續送／取消、後台查詢、顧客端對照與開啟紀錄、成效口徑、回退前處理 |
| `utils/restockAuto.js` | 修改 | 事件依合併開關記 `merge_queued`＋`merge_gen`；`processQueued` 分別原子領取兩種事件；關閉時也取消 `merge_queued`；開關改變時作廢尚未送出的合併群組；開機恢復與 sweep 納入 `merge_queued`；事件清單加 `merged` 欄位 |
| `utils/restockNotify.js` | 修改 | `confirmBatch`／`resumeBatch`／`cancelBatch` 拒絕合併對應批次；`listBatches` 不列出合併對應批次；新增唯讀匯出 `_internal`（供合併模組沿用同一套函式與參數） |
| `utils/restockTracking.js` | 修改 | `batchByTracking`：合併對應批次在該對應「LINE 已受理」後可供加購歸因（沒有確認步驟） |
| `utils/migrationV2.js` | 修改 | 「補貨通知紀錄」分類加入 3 張表（匯出、匯入）；匯入時未完成者轉為已取消或結果待確認；從未嘗試的對應列不占名額；商品重新對應；`restock_auto_merge_gen` 列入保護鍵 |
| `utils/db.js` | 修改 | 遷移與開機「送出中 → 結果待確認」 |
| `server.js` | 修改 | 合併開機恢復與定期檢查 |
| `routes/product-demand.js` | 修改 | 後台：`GET/PATCH /restock/auto/merge`、`GET /restock/merge/groups[/:uuid]`、`POST …/resume`、`POST …/cancel`；`/snapshot` 加入 `merge_enabled`。顧客端：`POST /merge-ref`、`POST /track/merge-open`。成效 `/summary` 加入 `merged` 區塊 |
| `public/line-order.html` | 修改 | 合併連結（`mg=1`）解析、會員確定後才讀取本人對照、全部在車 → 購物車／其餘 → 清單、逐項標示、全部失效說明、非收件人說明、換會員重新讀取、群組開啟紀錄與加購歸因；診斷版本 `R54.4-C6.3-MG1` |
| `public/js/app.js`、`public/index.html` | 修改 | 後台合併開關、狀態、規則、合併通知紀錄（續送／取消）；`?v=` 換新 |
| `public/js/analytics-v2.js` | 修改 | 成效頁下方另列「合併通知」（訊息口徑與商品對應口徑分開） |
| `scripts/restock-merge-rollback-prepare.js` | 新增（運維工具） | 回退前安全處理（乾跑／套用，冪等） |

既有登記、同意、份數結算、訂單關聯、三通路購物車、宅配圖片與設定的程式都沒有修改。

## 4. 狀態機與資料關聯

### 4.1 新資料表

- `restock_merge_groups`：群組識別、公開識別 `public_id`（UUID v4）、店別、會員、供應日期、取餐方式、`merge_gen`、`auto_epoch`、`window_start_ms`（t0）、`due_at_ms`（t0＋60,000）、狀態、原因、凍結訊息／連結／hash、凍結成員、retry key、嘗試次數與時間、下次嘗試時間、HTTP 結果、LINE 請求識別、接手者、匯入來源。
  - 唯一索引：`group_uuid`、`(store_id, public_id)`、`retry_key`；以及「同一分組鍵同時最多一個 collecting 群組」。
- `restock_merge_members`：群組 → 商品（穩定 `product_uuid`）→ 登記週期 `request_uuid`／`cycle_no` → 同意 `consent_uuid` → 來源事件 → 對應批次與對應列 → `joined_at_ms`、`notice_kind`、商品參與版本、狀態、排除原因。唯一索引 `(group_uuid, request_uuid)`。
- `restock_merge_opens`：群組層級開啟紀錄，唯一索引 `(store_id, group_uuid, open_key)`。
- `restock_auto_events.merge_gen`：NULL 表示基準事件。

### 4.2 群組狀態

```
collecting ──(now ≥ due_at：入組交易或 worker 關閉)──> due
due ──(首次送出交易：設定／版本／成員核對)──> cancelled（設定失效、截止後超過 12h）
                                           └─> empty（沒有合格成員，不呼叫 LINE）
                                           └─> sending（凍結＋retry key＋attempt=1）
sending ──LINE 結果──> accepted｜retry_wait｜held｜unknown｜failed
retry_wait ──重試前核對──> sending（同 key、同內容）｜paused（資格或設定已改變；保留證據）｜unknown（上限或期限）
unknown／held／paused ──店家續送（全部成員仍合格）──> retry_wait → sending
任一未送出狀態 ──店家取消──> cancelled（未送出者釋放名額；曾送出者保留名額並標成結果待確認）
開機：sending → unknown（interrupted）；merge_processing → merge_queued
```

### 4.3 對應列（`restock_notify_deliveries`）隨群組同步

| 群組 | 對應列 status | claim | retry_key | attempt_count |
|---|---|---|---|---|
| collecting／due | pending | 1 | NULL | 0 |
| 成員被剔除（未送出） | blocked（原因）；已受理或可能已通知時保留 claim | NULL 或 1 | NULL | 0 |
| sending | sending | 1 | NULL | 與群組相同 |
| retry_wait | retry_wait | 1 | NULL | 同上 |
| paused／held | held | 1 | NULL | 同上 |
| accepted | accepted（含 `accepted_at`；登記 `notified_at`） | 1 | NULL | 同上 |
| unknown／failed | unknown／failed | 1 | NULL | 同上 |
| 作廢（未送出） | cancelled | NULL | NULL | 0 |

對應批次（`restock_notify_batches`）：`source='merged'`、`status='merged'`，沒有 `confirmed_at`，每個商品對應各有一個 `tracking_id`。凍結後寫入與群組相同的訊息文字、連結與 hash，只作為歷史紀錄。

## 5. 共享 claim 與 retry key

- **入組**（durable 交易）：`evaluateRecipient`（含本週期已受理或曾嘗試的證據、他批名額）→ 尚待購買 > 0 → `INSERT` 對應列 `claim=1`（UNIQUE 衝突時排除為 `in_other_batch`）→ 建立或加入群組 → 建立對應批次與成員。同一筆交易內完成，沒有「先查再寫」的空檔。
- **首次送出**（durable 交易）：群組條件更新 `due → sending`；重新核對每位成員（對應列仍是 pending／claim=1、商品參與與版本、`evaluateRecipient`（ownBatch／ownDelivery）、尚待購買、`productGate`）；剔除失效者；凍結訊息、連結、hash 與成員；產生 retry key 並保存；`attempt_count=1`。**交易提交後**才呼叫 `linePush`。
- **重試**：沿用同一收件人、同一凍結內容、同一 retry key。重試前若任一成員失去資格，或合併／自動設定已改變，群組改為 `paused`（`member_changed:<原因>`、`merge_disabled`…），保留證據與 key，不會重新組成另一則訊息。
- **兩個 worker**：首次送出與重試的領取都是條件更新（`WHERE status='due' AND attempt_count=0`、`WHERE status='retry_wait'`），由資料庫保證只有一方成功，不依賴記憶體鎖。實測另起一個程序，對同一資料庫同時呼叫 `sendGroup` 3 次＋`processStore`＋`kick`＋`sweep`：只有 1 次 `sent:true`，實體推播 1 次（N8a）。
- **手動與合併競爭**：合併先取得名額 → 手動預覽顯示「已在其他批次處理」（N8b）。手動先取得並已交給 LINE → 之後的合併事件以 `possibly_notified` 排除，不建立成員（N8c）。
- **系統可保證的範圍**：同店同一登記週期最多一份有效名額；一個群組只有一把 retry key、一份凍結內容；已可能交給 LINE 的工作，不會因關閉設定、取消、重啟或逾時而被當成未發送（不釋放名額、不換 key、不改走單品）。LINE 回應遺失時，以同一把 key 續送會得到 409（已受理），因此不會重複推播。**但這不是端到端 exactly-once**：外部 API 結果不明時，以 LINE retry key 的 24 小時語意為界（本系統以 23 小時為界）；過了期限，系統拒絕續送，不換 key 補送。

## 6. 設定切換

| 動作 | 行為 |
|---|---|
| 合併 關 → 開 | 世代＋1；不追發已可售商品與既有事件（N2a）；開啟前排隊或處理中的事件照原本逐商品處理 |
| 重複保存相同值 | 不改世代、不重設窗口（N2b） |
| 合併 開 → 關 | 世代＋1；collecting／due 群組作廢並釋放名額（`merge_disabled`），**不拆成逐商品**（N7a、N7b）；retry_wait 群組暫停保留證據（N11c）；`merge_queued` 事件取消；之後的新事件照基準逐商品、立即處理（G1） |
| 關 → 開 快速往返＋重啟 | 舊群組不復活：世代與 epoch 存在資料庫，重啟後照樣核對（N7a） |
| 自動通知 關／開（epoch） | 同上，尚未送出的群組作廢；送出前也會依 epoch 核對（N7d） |
| 發送總開關關閉 | 到期時不發送，群組作廢並記錄 `send_disabled`（N7e） |
| 商品參與退出再加入（版本改變） | 該商品成員以 `auto_product_version_stale` 剔除，其他商品照常（N7c） |
| 合併開啟但其他開關未開 | 畫面顯示「已開啟，但尚未生效——原因」；不會打開其他開關（N1e） |

## 7. 故障、回退與匯入

### 7.1 中斷（皆為實際 SIGKILL 受測程序後，以同一資料庫檔重新啟動）

| 時點 | 結果 | 案例 |
|---|---|---|
| 收集中 | 重啟後截止時間不變（不重算 60 秒）；重啟後加入的商品仍在同一則 | N9a |
| 已凍結、已領取、尚未呼叫 LINE | 重啟後為結果待確認（`interrupted`），名額保留，retry key 與 hash 不變，不自動重送；店家續送時以同一把 key 送出一次 | N9b、N9c |
| LINE 已受理、回應遺失 | 重啟後為結果待確認；續送以同一把 key 得到 409 → 已受理（`retry_key_already_accepted`），兩次請求的內容雜湊相同 | N9d |

### 7.2 回退（R2 的程式實際執行）

同一個資料庫檔、同一個連接埠：R2 → C6.3 → R2 → C6.3。在 C6.3 建立了已受理、待重試（已嘗試 1 次）、送出中被中斷（未呼叫 LINE）、收集中、排隊中合併事件等狀態後，直接換回 R2。R2 依序執行**自己的**開機恢復、worker、定期檢查，再重啟一次，然後操作預覽、確認、續送與取消：

- 合併成員在 R2 期間的新訊息數：0（U3a）。
- R2 的預覽：收集中 → `in_other_batch`；待重試或中斷 → `possibly_notified`；已受理 → `already_notified`（U3b）。
- R2 開機把送出中的對應列改為 `unknown`（interrupted），名額保留；R2 對合併對應批次續送或取消，一律回 409（U3c）。
- R2 不處理 `merge_queued` 事件（U3d）。
- 再升級後：所有紀錄都在，所有 retry key 不變（U4a）。待重試群組以原 key 送出一次，送出中被中斷者維持結果待確認（U4b）。R2 期間到期的收集中群組依原截止處理，只送一則（U4c）。R2 期間已手動通知過的週期，排隊中的合併事件看見證據後排除（U4d）。
- 另一條路徑：先執行回退前處理工具（乾跑 → 套用 → 再套用為 0），不刪任何列、不改任何 key（U5a、U5b）。回退 R2 後，名額已釋放的週期可以在 R2 合法地手動補發一則單品，曾送出者仍顯示可能已通知（U5c）。再升級後不復活（U5d）。

### 7.3 MBV2

- 匯出：3 張表隨「補貨通知紀錄」分類匯出，合併世代不匯出（U6a）。
- 新環境跨店匯入（含商品）：全部保留為歷史，未完成的轉為已取消或結果待確認，目標店不續發（U6a）。商品重新對應到目標店的同名商品；匯入的對應列沒有可發送狀態，從未嘗試的不占名額（U6b）。合併開關搬移、世代不搬移；匯入群組的連結在目標店開不起來（U6c）。
- R2 匯入 C6.3 備份：成功、不發送，也沒有可被舊 worker 送出的列（U6d）。
- 同一資料庫內跨店匯入時，uuid 已屬於其他店別的群組不會被複製。這與既有批次的規則相同。

## 8. 訊息、連結與顧客操作

- 訊息內容：店名、標題（恢復供應／開放預購）、日期、取餐方式、「商品（共 N 項）」、最多 8 項（每項最多 30 字）、超過時附「…等 N 項（完整清單請點下方連結查看）」、「查看我的登記商品：連結」、既有提醒（數量有限、不保留商品、不代表訂單成立）、取消說明。
  - 長度自我限制 1,000 字（LINE 文字訊息上限 5,000 字）。9 項長名稱的實測長度為 532 字（N5e）。成員不會被默默漏掉：凍結成員完整保存，完整清單由連結呈現。
- 連結：`https://liff.line.me/{LIFF}?store_id=…&product_ref=<群組公開識別>&src=restock&mg=1&m=…&d=…`。不含會員 ID、電話、憑證或登記內容。公開識別本身不是會員授權。
- 伺服器端對照（`/merge-ref`，依「現在」的資料判斷）：
  - 未登入：只回日期與取餐方式。
  - 非收件人：不揭露任何商品。
  - 收件人：只回仍公開、且本人仍有有效登記的通知商品 ID。
  - 匯入群組或不存在：`found:false`。
- 分流：本次通知中仍有效的商品**全部**在購物車且份數都大於 0 → 購物車摘要，提示各項目前份數；否則開「我的補貨登記」，置頂本次通知商品，逐項標示「已在購物車 N 份／尚未加入購物車」。不補足差額、不改原份數。全部失效 → 「通知內容已變更」，不換日期、會員或商品。
- 沿用既有保護：callback 身分去重、登入接續（登入接續紀錄加記 `mg`）、會員同步失效、取消、離頁恢復、被新通知取代、延後入口、舊提示處理器。在會員確定之後才讀取本人對照；會員改變（含 A→B→A）就重新讀取。
- 點通知不加購、不扣登記、不自動結帳。「一起加入」沿用 C6.2 的勾選、份數與重確認（BN9）。

## 9. 成效口徑

- 後台合併紀錄與成效頁的「合併通知」區塊分開呈現：實際訊息數（有嘗試的群組數）／API 嘗試數／收件人數／商品對應數。一則訊息含兩項商品，算 1 則、2 項對應（N15c）。
- 群組開啟：同一 `open_key` 只記一次（重送 3 次 → 1 筆，N15b）。如果開啟者是 LINE 已受理的本人，另在既有點擊表為每個商品對應寫一筆（同一 open_key），讓既有的「本人收件判定、商品歸因、訂單規則」原樣沿用；同一訂單同一商品只歸因一次。這是**商品對應口徑**，不能加總成訊息數。
- 合併對應批次沒有 `confirmed_at`，不計入 C5 以批次為群體的總計（C5 批次數前後相同，N15b），R2 的總計也不會被灌大。
- 加購歸因：只有伺服器確認的收件人會拿到各商品對應的追蹤識別；只有實際加入的通知商品會記錄（BN9b）。
- 收到通知或只點擊，都不扣登記份數、不產生訂單轉換。匯入的歷史不計入合併統計。

## 10. 驗收

### 10.1 層級與替身

- [API] 正式路由＋檔案型暫存 SQLite（`node server.js` 子程序）；[DB] 直接讀暫存資料庫檔；[TX] 模擬 LINE 的實際 HTTP 呼叫紀錄；[RS] 實際 SIGKILL 後重啟；[FN] 另一個程序直接呼叫模組函式；[BR] 本機 Chrome（Playwright）操作正式頁面。
- 替身只用在外部 I/O、時鐘與故障注入點：
  - 模擬 LINE（`c4-line-mock`，有狀態，retry key 已受理後再送回 409），以及 `c61-line-gate`（送達後暫停回應）。
  - 可控時鐘 `scripts/lib/c63-step-clock.js`：測試程序、受測伺服器（含重啟後的新程序）與 sql.js 的 `datetime('now')` 共用同一個控制檔；邊界案例使用凍結模式。秒數窗口不靠真實 sleep，重啟使用真實程序與同一個資料庫檔。
  - 測試掛勾 `merge_worker`、`merge_after_claim`：只在 `RESTOCK_AUTO_TEST_HOOKS=1`＋`GATE_DIR`＋非 production 時生效。
  - LINE SDK（一次導向、登入回呼）；外部網路一律阻擋。
- 沒有替換受測的資格、防重、校正或提交函式。真實 LINE 呼叫：0。

### 10.2 定稿腳本（同一份腳本跑兩版）

| 腳本 | SHA-256（最終定稿） |
|---|---|
| `scripts/smoke-r54-4-mbv2-hf1-c6-3-restock-merged-auto-notify.js` | v3 `58974656…bbbd4f` → **v4 `39597c74f03e50a1dd61d7794ea44cd82af1d9fe57be01ad73156fb0b402022f`** |
| `scripts/smoke-r54-4-mbv2-hf1-c6-3-merged-link-browser.js` | v3 `91afacad…41eb` → **v4 `aabb023dbb2ff153b5fb8770cac2f7e968c10972e69cd7658114516497b0643f`** |
| `scripts/smoke-r54-4-mbv2-hf1-c6-3-restock-merged-upgrade-rollback.js` | v3 `ec24ee27…bdf5` → **v4 `a373d1550d5a9e1fbccf54419137614e10441e4a19ccbef81c05444fb65331db`** |

v4 只改三支腳本的「直接讀資料庫檔」輔助函式（見 §10.4 最後兩列），斷言、案例與夾具都沒有改。
| `scripts/lib/c63-step-clock.js` | `2061ee4b1b5f2032b2e091c77bf42512c93486ed934012d7e3d41caf49a8126c` |

### 10.3 結果（工作樹與 R2 副本；最終定稿）

| 腳本 | 候選 C6.3 | 基準 R2 |
|---|---|---|
| 後端 | **61／61** | 8／43（N 全部未實作；G1、G1b、G2、G3、G4 通過） |
| 瀏覽器 | **19／19** | 4／18（BG1、BG2 通過） |
| 升級→回退→再升級＋MBV2 | **20／20**（同一次執行使用兩版程式） | — |

**R2 上「形式通過」的 N 案例**（照實列出，不算 R2 具備此功能）：
- 後端 N2a（R2 本來就不會追發）、N5d（R2 以逐商品方式送出 1 則；第二次恢復因本週期已受理而排除，這是既有防重，不是合併）、N5f（沒有合併訊息時，逐項檢查空集合成立）。
- 瀏覽器 BN7b（沒有群組時，條件空成立）、BN10（R2 沒有合併對照請求，畫面本來就不會開）。

以上 5 項在 R2 上的通過不具意義；其他 N 案例在 R2 失敗，原因是**尚未實作**，不是 R2 的業務錯誤。

主要 N／G 案例（完整斷言與證據見 TEST_RESULTS.json）：

| 規格項 | 案例 |
|---|---|
| 1 預設關閉、非法值、店別權限；關閉時不延遲、不改訊息／key | N1a–N1e、G1、G1b、G2 |
| 2 開啟不追發；重複保存 | N2a、N2b |
| 3 一次推播；不同會員／日期／方式分開；「都可以」只一次 | N3a–N3g |
| 4 0／59,999／60,000ms；不延長；到期未派送不收 | N4a–N4e |
| 5 一項、零項、重複、大量長名稱 | N5a–N5f |
| 6 等待中撤回／取消／停售／訂購中 | N6a–N6c（過期、完成、截止、休假、份數不足走同一個 `evaluateRecipient`／`productGate` 路徑，以停售與訂購中為代表，見 §12） |
| 7 開關往返、重啟、版本 | N7a–N7e |
| 8 兩個 worker、重複 kick／sweep、手動 vs 合併 | N8a–N8c |
| 9 中斷 | N9a–N9d |
| 10 結果分類、上限、期限、續送／取消 | N10a–N10i |
| 11 發送前剔除；首次嘗試後不改內容 | N6、N11a–N11c |
| 12 連結分流、轉傳、匿名、換會員 | BG1、BN1–BN7b |
| 13 LIFF primary／outer／callback、刷新、再次點擊、晚到回應 | BN8a–BN8d、BN10 |
| 14 一起加入、加購歸因、不扣登記 | BN9、BN9b |
| 15 成效不灌大 | N15a–N15d |
| 16 升級回退、MBV2 | U1–U7 |
| 後台畫面 | BN11、BN11b |

### 10.4 首次失敗、腳本修正與重新定稿紀錄（未刪除）

| 階段 | 結果 | 原因 | 處理 |
|---|---|---|---|
| 後端草稿 1（候選） | 59／2 | N8c 只接受 `in_other_batch`，實際是手動已交給 LINE → `possibly_notified`（基準的判斷順序）；N10f 時鐘前進 24h 使員工 JWT 過期（401） | N8c 接受兩種「手動占用」原因並加查「沒有建立合併成員」；N10f 重新登入 |
| 後端草稿（N8a 初版） | 假通過 | 子程序因樣板換行語法錯誤當掉，重啟後的伺服器代為送出，斷言照樣通過 | 改為必須取得子程序的 3 個結果，且恰有 1 個 `sent:true` |
| 瀏覽器草稿 1 | 3／14 | 夾具會員不存在（`member_not_found`），沒有產生群組 | 改用已種好的會員 |
| 瀏覽器草稿 2 | 17／0 | 審查發現 BN7b 斷言恆真 | 加強斷言；產品修改：換會員重新讀取的條件改以 session 判斷（A→B→A） |
| 升級草稿 1 | 16／2 | U1：R2 對未知路由回 200 HTML（非 JSON）；U6a：同一資料庫跨店匯入時，uuid 已存在則不複製（既有規則），U6b 因此形同空測 | U1 改判「沒有合併設定 JSON」；U6 改為新環境匯入 |
| 升級草稿 2 | 18／1 | U6c：store_002 未開通 LINE 點餐 → 403；審查發現 U4c 對 e5 的斷言恆真（R2 期間已手動通知 e5，正確結果是排除） | U6c 改判「拒絕或 found:false＋匯入來源」；U4c 拆成 U4c（c1）與 U4d（e5 排除） |
| **定稿 v1 執行**（後端，兩版同時） | 候選 60／1；R2 7／36 | N8 例外 `no such table`：測試直接讀資料庫檔時，伺服器正以非 durable 的 `save()` 寫檔（讀到不完整的檔案）＝測試讀檔競態 | 後端與升級腳本的讀檔 helper 加上重試（與 C6.2 套件的 `dbq` 相同；斷言不變）→ 定稿 v2 |
| **定稿 v2 執行**（後端，兩版同時） | 候選 60／1；R2 8／35 | G1b：推播已到、但第二個基準事件仍是 processing（基準 worker 在事件寫回 completed 之前就送出）＝時序競態，兩版共用同一段基準程式；R2 那次剛好通過 | G1 讀事件前先等事件處理完畢（斷言不變）→ 定稿 v3 |
| 定稿 v2：瀏覽器／升級 | 候選 19／0、R2 4／14；升級 20／0 | — | 瀏覽器與升級腳本在 v3 未再修改 |
| **定稿 v3 執行**（工作樹，後端，兩版同時） | 候選 61／0；R2 8／35 | — | — |
| **定稿 v3：第一版 ZIP 解壓樹重跑**（`a1959d9c…`） | 後端候選 56／1、R2 8／35；瀏覽器候選 19／0、R2 4／14；升級 20／0 | 後端 N7 例外：讀檔時伺服器的非 durable `save()` 正好截斷檔案，sql.js 把它開成「沒有任何資料表的空資料庫」而**不拋錯**，v2 只在拋錯時重試，所以沒擋到＝與 v1 同類的測試讀檔競態 | 三支腳本的讀檔 helper 在「檔案過短或沒有資料表」時也重試（斷言不變）→ 定稿 v4；重建 ZIP（產品程式位元組不變）；在新 ZIP 的全新解壓樹重跑三支驗收（§15） |

定稿 v1 之後的產品程式只修改過一次：`utils/restockMerge.js` `groupOut` 的兩行時間格式（後台等候窗口的顯示，見 §11 說明），修改時間在回歸之後、建 ZIP 之前。第一版與最終 ZIP 的所有產品程式位元組相同。

## 11. 回歸（成對執行：R2 副本 vs 候選；同一份腳本、同一時段並行）

數字為 ✅／❌ 個數。逐項比對方式：取兩邊失敗項目名稱的集合，判斷是否相同。

| 套件 | 版本變體 | R2 通過／失敗 | 候選 通過／失敗 | 失敗項目逐項比對 | 說明 |
|---|---|---|---|---|---|
| `hf1-c4-restock-notify.js`（C4 通知資格／重試／MBV2） | 原版 | 94／0 | 93／1 | 不同 | 見 §11.2（原版：候選 B2 因 MBV2 精確清單失敗；修改後兩版重跑） |
| `hf1-c4-1-dedupe-resume.js`（C4.1 防重／續送／匯入） | 原版 | 40／0 | 40／0 | 相同 |  |
| `hf1-c4-5-restock-link.js`（C4.5 通知連結） | 原版 | 42／0 | 42／0 | 相同 |  |
| `hf1-c5-restock-conversion.js`（C5 成效） | 原版 | 42／0 | 42／0 | 相同 |  |
| `hf1-c5-1-consistency.js`（C5.1 成效一致性／MBV2） | 原版 | 61／0 | 61／0 | 相同 |  |
| `hf1-c6-auto-restock.js`（C6 自動通知） | 原版 | 24／0 | 24／0 | 相同 |  |
| `hf1-c6-1-auto-guard-recovery.js`（C6.1 版本防護／恢復） | 原版 | 29／0 | 29／0 | 相同 |  |
| `hf1-c6-1-pause-claim-release.js`（C6.1 名額釋放） | 原版 | 29／0 | 29／0 | 相同 |  |
| `hf1-c6-1-restock-list-auto-toggle-ui.js`（C6.1 後台參與勾選 UI） | 原版 | 40／0 | 40／0 | 相同 |  |
| `hf1-c6-2-demand-cart-order-settlement.js`（C6.2 登記結算） | 原版 | 43／1 | 43／1 | 相同 | 既有失敗 B3（後續輪次已把通知目的地改為購物車），兩邊相同 |
| `hf1-c6-2-unified-add-mode-shipping-popup.js`（R2 統一加購） | 原版 | 49／0 | 49／0 | 相同 |  |
| `hf1-c6-2-business-status-light-shipping-image.js`（三通路／宅配圖片） | 原版 | 42／0 | 42／0 | 相同 |  |
| `hf1-c6-2-preorder-cutoff.js`（預訂截止） | 原版 | 35／0 | 35／0 | 相同 |  |
| `hf1-c6-2-preorder-cutoff-data-preservation.js`（預訂截止資料保存（升級）） | 原版 | 0／0 | 0／0 | 相同 | 此套件需 PC_BASE_ROOT；未設定時兩邊皆 exit 2、0 項（第一次照實列出），以 PC_BASE_ROOT=R2 重跑 |
| `hf1-c6-2-restock-notice-cart-routing-reopen-fix.js`（通知分流） | 原版 | 44／0 | 44／0 | 相同 |  |
| `hf1-c6-2-restock-callback-identity-timeout-fallback-dedupe-fix.js`（回呼識別） | 原版 | 37／0 | 37／0 | 相同 |  |
| `hf1-c6-2-restock-member-change-sync-invalidation-fix.js`（會員同步失效） | 原版 | 17／0 | 17／0 | 相同 |  |
| `hf1-c6-2-restock-android-lifecycle-resume-fix.js`（ALR1） | 原版 | 30／0 | 30／0 | 相同 |  |
| `hf1-c6-2-restock-late-identity-supersession-guard-fix.js`（ALR2） | 原版 | 32／1 | 32／1 | 相同 | 既有失敗 DG（寫死 ALR2 版本字串），兩邊相同 |
| `hf1-c6-2-restock-deferred-entry-supersession-guard-fix.js`（ALR3） | 原版 | 33／1 | 33／1 | 相同 | 既有失敗 VER（未指定預期版本），兩邊相同 |
| `hf1-c6-2-restock-notice-reuse-stale-handler-cleanup-fix.js`（ALR4） | 原版 | 18／1 | 18／1 | 相同 | 既有失敗 VER（未指定預期版本），兩邊相同 |
| `hf1-c6-2-restock-android-open-timing-optimization-fix.js`（ALR5） | 原版 | 30／0 | 29／1 | 不同 | ALR5；候選只有 DG3 失敗：斷言寫死「版本 R54.4-C6.2-ALR5」，本輪診斷版本改為 R54.4-C6.3-MG1（同一段診斷文字其餘相同）。VER 以 R602_EXPECT_VER 兩邊各自指定、皆通過 |
| `migration.js`（MBV2 搬家） | 原版 | 121／0 | 121／0 | 相同 |  |
| `hf1-c4-restock-notify.js`（C4 通知資格／重試／MBV2） | 修改後（§11.2） | 93／1 | 94／0 | 不同 | 修改後兩版重跑：R2 只有 B2 失敗（R2 不匯出新表，屬預期差異） |
| `hf1-c6-2-preorder-cutoff-data-preservation.js`（預訂截止資料保存（升級）） | PC_BASE_ROOT=R2 | 15／0 | 15／0 | 相同 | R2→R2 與 R2→候選 的資料保存比對 |
| `hf1-c6-2-preorder-cutoff-date-selection-guard.js`（日期保留（選日防護）） | 原版 | 18／0 | 18／0 | 相同 |  |

執行時段：2026-12-14 01:27～02:29（UTC），每個套件兩邊同時並行（相同時段，時段相依的既有夾具可直接比較）。沙箱拒絕外部主機（unpkg.com、fonts.googleapis.com、static.line-scdn.net、example.invalid），兩邊相同；LINE Messaging API 由程序內替身攔截，真實呼叫 0。

**位元組一致性說明**：上表回歸執行時的 `utils/restockMerge.js` 是 §10.4 之後、最後一次 UI 修正之前的版本。最終版只修改 `groupOut` 兩行時間格式（後台「等候窗口」原本顯示 UTC ISO 字串，改為資料庫 UTC 格式，交給 `fmtDemandTime` 轉成台北時間）。修正前的 SHA-256 是以還原那兩行重建得到的 `aa793406…62bc`；最終版為 `af03f030…c223`。本輪三個驗收與回歸子集已在最終 ZIP 的全新解壓樹重跑（§15，ZIP 外部報告）。

### 11.2 修改的既有測試

| 檔案 | 位置 | 舊文 | 新文 | 必要性 |
|---|---|---|---|---|
| `scripts/smoke-r54-4-mbv2-hf1-c4-restock-notify.js` | 第 760 行（B2） | 精確清單：`product_demand_consents,product_demand_order_links,product_demand_requests,restock_notify_batches,restock_notify_cart_adds,restock_notify_clicks,restock_notify_deliveries,restock_notify_order_attributions` | 同一清單，依字母順序加入 `restock_merge_groups,restock_merge_members,restock_merge_opens`（另加一行註解） | 「補貨通知紀錄」分類新增合併通知三張表後，選擇性備份的資料表清單必然多出這三張；其他斷言都不變。與 C5、C6.2 的同類調整相同 |

兩版都用修改後的腳本重跑：候選 94／0；R2 93／1（只有 B2 失敗，因為 R2 不匯出新表，屬預期差異）。原版的兩版結果照實保留在上表（候選 93／1、R2 94／0）。
**沒有修改**其他既有測試。ALR5 的 DG3 版本字串照舊保留，並如上表說明。

## 12. 替身與未驗證範圍

- **未驗證**：Android／iPhone 實機、真實 LINE／LIFF（含一次導向與登入回呼在真機上的實際形式）、正式資料、部署環境（Zeabur）、多個服務程序同時寫同一個資料庫（sql.js 只由單一程序持有檔案；「兩個 worker」是以另一個程序在服務停止後對同一個檔案並行呼叫來驗證）。
- 規格 6 列出的「過期、完成、截止、休假、份數不足」在合併流程中走同一個共用函式（`evaluateRecipient` 的 expired／not_active／cancelled、`productGate` 的可訂判斷）。本輪以撤回同意、取消登記、停售、訂購中四種情況實測剔除；沒有分別為過期、完成、截止、休假、份數不足建立合併專屬的夾具。
- LINE 文字上限 5,000 字依 LINE 官方文件；本輪沒有連網查核，以模組內 1,000 字的自我上限為準。
- 回退後，已發出的合併連結在 R2 會顯示「商品未在 LINE 點餐頁提供」的一般說明（不精確但安全；OPS §4.4）。
- 合併連結的「全部失效」判斷依顧客本人的有效登記與商品是否公開；不另外判斷當日是否已售完（清單內各項狀態仍依既有 `_restockPinStatus` 顯示）。

## 13. 已知限制

1. 窗口固定 60 秒，沒有可調整的秒數；不做排程行銷、歷史補發或促銷群發（依規格）。
2. 手動「預覽 → 確認發送」不合併（依規格）。
3. 同一資料庫內跨店 MBV2 匯入時，uuid 已屬於其他店別的合併群組不會被複製（與既有批次規則一致）。
4. 群組的開機恢復與定期檢查間隔：開機 2.1 秒、定期 10 秒（`RESTOCK_MERGE_SWEEP_MS`）；收集中群組另外以計時器在截止時處理（最長每 5 秒重新檢查，`RESTOCK_MERGE_POLL_MAX_MS`）。截止後的實際送出時間會受這些間隔影響。
5. R2 的後台批次清單看得到 `merged` 狀態的對應批次（顯示原始英文狀態），只是歷史，不能操作。
6. 診斷版本標記改為 `R54.4-C6.3-MG1`，ALR5 套件需以 `R602_EXPECT_VER` 指定（回歸已分別指定）。

## 14. Android／iPhone 實機驗收步驟

見 OPS_ROLLBACK_GUIDE.md §7。**尚未執行**，不得視為已驗收。

## 15. 交付

### 15.1 第一版 ZIP（`a1959d9c…`，v3 腳本）全新解壓驗證

- manifest：1,679 筆大小與 SHA-256 全部相符；manifest 以外只有 3 份自我參照文件；不安全路徑 0；不應包含的檔案（node_modules、*.db、.env、public/uploads）0。
- 語法：所有 `utils`／`routes`／`middleware`／`services`、`server.js`、本輪新增與修改的腳本、`app.js`、`analytics-v2.js`、`line-order.html` 的內嵌程式碼都通過 `node --check`。
- 依賴：`npm ci` 兩棵樹都成功。
- 空資料庫啟動兩次：三張新表與 `merge_gen` 欄位都已建立，沒有合併設定（＝關閉），沒有警告。
- 三支驗收：後端候選 56／1（N7 讀檔競態，見 §10.4）、R2 8／35；瀏覽器候選 19／0、R2 4／14；升級→回退→再升級＋MBV2 20／0。
- 回歸子集（解壓樹，兩版同時並行；2026-12-14 02:50～03:07 UTC）：

| 套件 | R2 | 候選 | 失敗集合 |
|---|---|---|---|
| `hf1-c4-restock-notify.js` | 93/1 | 94/0 | 預期差異（R2 B2，§11.2） |
| `hf1-c4-1-dedupe-resume.js` | 40/0 | 40/0 | 相同 |
| `hf1-c5-1-consistency.js` | 61/0 | 61/0 | 相同 |
| `hf1-c6-auto-restock.js` | 24/0 | 24/0 | 相同 |
| `hf1-c6-1-auto-guard-recovery.js` | 29/0 | 29/0 | 相同 |
| `hf1-c6-1-pause-claim-release.js` | 29/0 | 29/0 | 相同 |
| `hf1-c6-1-restock-list-auto-toggle-ui.js` | 40/0 | 40/0 | 相同 |
| `hf1-c6-2-restock-notice-cart-routing-reopen-fix.js` | 44/0 | 44/0 | 相同 |
| `hf1-c6-2-unified-add-mode-shipping-popup.js` | 49/0 | 49/0 | 相同 |
| `migration.js` | 121/0 | 121/0 | 相同 |

ZIP 內這份報告不含「最終 ZIP 的 SHA-256／bytes／項目數」，也不含「最終 ZIP 全新解壓後的重跑結果」：這兩項依賴 ZIP 本身，寫進 ZIP 會形成循環。請以 ZIP **外部**的 `FINAL_REPORT.md` 與 `TEST_RESULTS.json` 為準。ZIP 內外報告的其餘內容相同。
