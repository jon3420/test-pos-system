# R54.4／MBV2-HF1-C6.3 R1 合併補貨通知：發送總開關失效保護補修 — 交付審核報告

日期：2026-12-14（台灣時間）
狀態：**停在交付審核。** 未部署、未操作正式資料、未發送真實 LINE 訊息、未呼叫 LINE Pay／Sandbox，Android／iPhone 實機驗收也還沒做。本報告的「通過」都是本機隔離環境（隔離資料庫、可控時鐘、LINE 傳輸替身）的結果，不是 LINE 真機驗收。

依據：獨立審核報告 `POS_C6_3_RESTOCK_MERGED_AUTO_NOTIFY_INDEPENDENT_REVIEW_20261214.md` 與重現檔 `POS_C6_3_RESTOCK_MERGED_AUTO_NOTIFY_REVIEW_EVIDENCE_20261214.zip`（審核對象 C6.3 ZIP `91b580c6…8c938`）。

## 0. 摘要

- **補修內容**：新增「補貨通知發送」總開關的世代 `restock_notify_send_gen`，按店別保存。總開關的值真正改變時，在同一個 durable 交易內遞增世代。合併事件與合併群組都記錄建立當時的世代，世代不同就是舊工作，即使總開關已重新打開也不復活。關閉當下的處理：從未嘗試的合併群組立即作廢並釋放名額；尚未入組的合併事件取消；曾交給 LINE、待重試的群組暫停，凍結內容、retry key、嘗試次數與名額全部保留，之後只能由店家明確續送。
- **寫入入口**：總開關有兩個合法寫入入口，後台 `PATCH /restock/settings` 與 MBV2 匯入，兩者都已接上。其他設定路由都是白名單，不含這個鍵。
- **審核三個階段**：A（收集中）、A2（已領取事件）、A3（待重試，含送出中）都已補上，並各有跨重啟版本的驗收。
- **N8a 範圍更正**：N8a 只證明同一程序內的重入與多個入口，不是跨程序、多服務實例的防重。C6.3 報告「兩個 worker」的用詞與程式註解「跨程序」都會誤導，本報告 §6 更正，註解同步修正。本輪沒有另做跨程序實驗。
- **驗收**：新定稿腳本 `smoke-r54-4-mbv2-hf1-c6-3-r1-send-master-switch-invalidation.js`（v1）同一份跑兩版。原 C6.3 19／11，修正版 R1 30／0。原 C6.3 的失敗全部是本輪補修項目（N 類）。
- **審核方重現腳本**（未修改）：原 C6.3 重現審核成績 16／3、2／1、10／0；R1 為 18／1（K16）、3／0、10／0。後端唯一未通過的 K16，是腳本的前置輔助函式預設「關閉後到期時仍有收集中群組」，與本輪「關閉當下立即作廢」的要求衝突；兩版的結束狀態完全相同（§5.4）。
- **C6.3 既有三支驗收**在 R1 重跑：後端 61／0、瀏覽器 19／0、升級／回退 19／1（U4d）。升級／回退那支的唯一失敗 U4d，是測試夾具直接插入一筆沒有新欄位的事件；只補夾具欄位的診斷變體 20／0（§5.3）。這支驗收另外抓到一個真實的產品錯誤（MBV2 匯入的筆數核對），已修正並重跑通過（§5.5）。
- **回歸**：24 個套件，原 C6.3 與 R1 同一時段成對執行，失敗集合 24／24 相同（原 C6.3 已有的失敗在 R1 完全相同，R1 沒有新增失敗）。
- **交付 ZIP**：`P3CD_DEPLOY_R54_4_MBV2_HF1_C6_3_RESTOCK_MERGED_AUTO_NOTIFY_R1_APP_ROOT.zip`。ZIP 內的報告無法寫入自身雜湊；最終雜湊與最終解壓驗證，記錄在 ZIP 外的 FINAL_REPORT §11.3 與 TEST_RESULTS `delivery`。

## 1. 審核意見與處理

| 審核項目 | 處理 | 證據 |
|---|---|---|
| §2 A：收集中群組，總開關關→開後仍發送 | 關閉當下作廢（`send_disabled`），釋放名額；群組記錄世代，重新開啟後也不復活 | R1a／R1b／R1c、R2（跨重啟）；審核 GAP A、API-A |
| §2 A2：已是 `merge_processing` 的事件，重新開啟後仍入組 | 事件記錄世代；入組前比對，世代不同或沒有世代一律略過；程序中斷後恢復排隊者同樣略過 | R5（跨重啟）；審核 GAP A2 |
| §2 A3：`retry_wait` 群組，關→開後自動重試 | 關閉當下暫停（含店家先前已接手的自動重試），保留凍結內容、key、嘗試與名額；重試前另比對世代（涵蓋送出中切換）；店家明確續送時以當下世代重新授權 | R3a／R3b（跨重啟）／R3c、R4（送出中）；審核 GAP A3 |
| §2.4-1 durable 證據 | 世代存在 `settings`，在總開關寫入的同一個 `runDurableTransaction` 內遞增 | R2、R3b、R5 皆為重啟後判定 |
| §2.4-2 作廢未嘗試群組與待入組工作；已領取事件也不能繼續 | 見上；只清 `merge_queued` 不夠，所以事件另以世代判定 | R1a、R5 |
| §2.4-3 已可能交給 LINE 者保留證據、停止自動續送 | 不改為未發送、不釋放名額、不換 key | R3a、R4 |
| §2.4-4 稽核所有寫入入口；相同值不誤傷；不同店不誤傷；單品／手動不變 | 兩個合法入口都已接上（§4.3）；相同值不遞增；按店別保存 | G1、G3、G6、G7、R6a |
| §2.4-5 加入 A／A2／A3 與跨重啟驗收，保留對照 | 新定稿腳本 30 項：N 類 12 項、G 類 18 項（含前置） | §5.2、§5.3 |
| §3 N8a 範圍 | 報告更正：只證明同一程序；程式註解同步修正；不另做跨程序實驗 | §6 |
| §5 C4 清單與 ALR5 DG3 不列業務缺口 | 本輪未修改顧客頁，診斷標記仍為 `R54.4-C6.3-MG1`；ALR5 DG3 結果與 C6.3 相同 | §7 |

## 2. 基準與範圍

- 組裝基準：已交付的 C6.3 ZIP `P3CD_DEPLOY_R54_4_MBV2_HF1_C6_3_RESTOCK_MERGED_AUTO_NOTIFY_APP_ROOT.zip`，SHA-256 `91b580c6d1d7c0dbbd02b6a4e62f832c8afad3c2f5e57c2bdecbf6f34348c938`（組裝工具先核對雜湊才解壓）。
- 部署回退基準仍為 R2：`bf460f73af043052a035145684bec45b783dc89723ecdb04900ca872257c641e`。
- 相對 C6.3：修改 6 個產品檔、新增 1 個測試檔、新增本輪文件目錄 `docs/R54_4_MBV2_HF1_C6_3_RESTOCK_MERGED_AUTO_NOTIFY_R1/`；沒有刪除任何檔案。C6.3 輪次的文件目錄原樣保留（歷史紀錄；其中 N8a 的說法以本報告 §6 為準）。
- 沒有修改：顧客頁 `line-order.html`、路由、`server.js`、`db.js`、`restockTracking.js`、回退前處理工具、C6.3 的三支驗收與時鐘、任何既有測試。Android POS、License API、Android License Sync、Android Feature Gate、Zeabur 部署架構都沒有修改。

## 3. 實際修改

| 檔案 | 行數（+／−） | 內容 |
|---|---|---|
| `utils/restockNotify.js` | +19／−2 | `SEND_GEN_KEY`、`sendGenRaw`、`applySendSwitchChangeRaw`（遞增世代並呼叫合併模組失效處理）；`setSendEnabled` 在同一交易內比對舊值，只有真正改變才套用 |
| `utils/restockMerge.js` | +48／−7 | 遷移：`restock_merge_groups.send_gen`、`restock_auto_events.send_gen`，第一次加入時以各店目前世代回填既有列；`eventStaleReason`、`groupStaleReason` 比對世代（沒有世代＝`send_gen_unproven`，不同＝`send_gen_stale`），群組的比對放在「店家已接手」豁免之前；入組時若同鍵的收集中群組屬舊世代，先作廢再另開新群組；新增 `onSendSwitchChangedRaw`（關閉時的處理，見 §4.2）；`resumeGroup` 續送時寫入當下世代；規則說明新增一條；worker 註解更正（§6） |
| `utils/restockAuto.js` | +5／−3 | 合併事件寫入建立當時的世代（逐商品事件不寫，維持既有規格） |
| `utils/migrationV2.js` | +8／−1 | `restock_notify_send_gen` 列入受保護設定（不匯出、不匯入、不清除）；匯入前後比對本店總開關值，改變時在筆數核對之後、同一交易內套用世代遞增與失效處理 |
| `public/js/app.js` | +1／−1 | 新原因代碼的後台說明：`send_gen_stale`、`send_gen_unproven` |
| `public/index.html` | +1／−1 | `app.js` 快取參數 `?v=r54-4-mbv2-hf1-c6-3-merge1-r1` |
| `scripts/smoke-r54-4-mbv2-hf1-c6-3-r1-send-master-switch-invalidation.js` | 新增 | 本輪驗收（§5.2） |

## 4. 失效規則

### 4.1 世代

- 鍵 `restock_notify_send_gen`，按店別保存，預設 0。總開關的值真正改變時加 1，開→關、關→開都算。重複保存相同的值不加。
- 合併事件在建立時記錄世代（`restockAuto.recordAfterInTx`）。合併群組在建立時沿用該事件的世代；店家明確續送時，改寫為當下世代。
- 判定時只讀資料庫，不靠記憶體或下一次輪詢時看到的開關值，所以快速往返和重啟都不影響判定。

### 4.2 總開關變更時

| 狀態 | 關閉時（同一交易） | 之後處理時 |
|---|---|---|
| 收集中／已到期、從未嘗試 | 作廢（`send_disabled`），對應列 cancelled、`claim=NULL` | — |
| 尚未入組的合併事件（`merge_queued`） | 取消（`send_disabled`） | — |
| 入組中的事件（`merge_processing`；正常執行下是同步的，只有程序中斷後才會留在資料庫） | 不動 | 恢復排隊後入組前比對世代 → 略過（`send_gen_stale`），不建立群組 |
| 待重試（`retry_wait`，含 `taken_over_by` 不為空者） | 暫停（`paused`、`send_disabled`），對應列 held；保留 claim、key、嘗試與凍結內容 | 不自動續送 |
| 送出中（`sending`） | 不中斷該次呼叫 | 回應寫回後，下一次重試前比對世代 → 暫停（`send_gen_stale`） |
| 已受理、失敗、結果不明、暫停、已取消、匯入歷史 | 不動 | — |

重新開啟時只遞增世代，不追發任何舊工作。關閉期間沒有新的合併群組會被建立，既有判斷 `send_disabled` 仍在。

### 4.3 寫入入口稽核

| 入口 | 會寫 `restock_notify_enabled`？ | 處理 |
|---|---|---|
| 後台 `PATCH /api/product-demand-admin/restock/settings` → `RN.setSendEnabled` | 是 | 已接上 |
| MBV2 匯入（`executeImport` 的設定步驟；合併補值只補不存在的鍵，完整取代先清除再寫入） | 是 | 已接上：比對匯入前後的值；預覽（交易後回滾）與正式匯入相同 |
| `routes/settings.js` 的 `PUT /api/settings`、取餐點、門市座標、地圖設定、批次寫入 | 否：全部是白名單鍵，不含此鍵 | 不需處理 |
| `routes/superAdmin.js` 建店預設值、`routes/shipping.js`、`utils/productDemand.js` 的設定寫入、`server.js`、`utils/db.js` 遷移 | 否：只寫自己的鍵 | 不需處理 |
| 既有測試以離線方式直接改資料庫 | 測試夾具，不是產品入口 | 不需處理 |

檢查方式：在全部 `routes/`、`utils/`、`server.js` 中，逐一檢視所有 `INSERT … INTO settings` 與白名單。

### 4.4 升級與回退相容

- 原 C6.3 → R1：欄位第一次加入時，以各店目前世代回填既有列，升級當下等待中的工作照常處理，不被誤作廢（G8）。
- R1 → 原 C6.3 → R1：原 C6.3 期間建立的合併工作沒有世代，無法證明期間總開關沒被切換，一律視為舊工作（`send_gen_unproven`）。未嘗試者作廢並釋放名額，曾嘗試者暫停待續送（R7）。
- R1 → R2 → R1：R2 不建立合併群組或合併事件，不會留下沒有世代的合併工作。R2 期間總開關的切換無法追蹤，影響範圍與 C6.3 回退設計相同，建議回退前執行回退前處理工具（OPS_ROLLBACK_GUIDE §4.3、§4.5）。

## 5. 驗收

### 5.1 層級與替身

- `[API]`：正式路由，以 `node server.js` 子程序搭配檔案型暫存 SQLite；員工 JWT、會員 session、商品恢復販售、登記與後台開關都走正式 HTTP API。
- `[RS]`：以同一資料庫檔重新啟動受測服務。`[DB]`：直接讀暫存資料庫檔。`[TX]`：模擬 LINE 的實際 HTTP 呼叫紀錄。
- `[FN]`：只有 R5 的前置使用。以受測程式的正式模組製造「事件已原子領取、尚未入組時程序中斷」這一個時點：正式觸發函式建立事件，與 `processQueued` 相同的條件 UPDATE 領取，再由正式 `setSendEnabled` 關→開。沒有呼叫入組函式，之後由重啟後的正式服務處理。
- 替身只在外部 I/O、時鐘與故障注入點：模擬 LINE（有狀態，retry key 已受理再送回 409）、送達後暫停回應的閘門、可控時鐘、外部網路阻擋。資格、防重、校正、提交等受測函式都沒有替換。真實 LINE 呼叫一律為 0（G9）。

### 5.2 新定稿腳本（v1）

`scripts/smoke-r54-4-mbv2-hf1-c6-3-r1-send-master-switch-invalidation.js`，SHA-256 `da225fe52fa58c455132da6995ca7a728ca3416f6f904dfcbdb787416f97fa3b`。同一份腳本放進兩版程式目錄執行。原 C6.3 那一份，是原 C6.3 解壓目錄只加入這支腳本的副本。G8、R7 需要 `C63R1_ORIG_ROOT` 指向原 C6.3。

| 案例 | 類別 | 內容 |
|---|---|---|
| R1a／R1b／R1c | N | 收集中群組，總開關以 API 關→開：關閉當下作廢；到期後 0 推播、名額釋放；重新開啟後的新事件只通知新商品 |
| R2 | N | 同上，關→開後重啟服務再到期 |
| R3a／R3b／R3c | N | 待重試群組（第一次 500）關→開：不自動重試、證據保留；重啟後仍不重試；店家續送沿用同一把 key 與同一則內容 |
| R4 | N | 送出中（回應暫停）切換關→開，回應 500：不自動重試 |
| R5 | N | 事件已領取為 `merge_processing` 時中斷、期間關→開；重啟恢復排隊後不入組 |
| R6a | N | MBV2 完整取代匯入把總開關改為關閉：收集中群組在匯入交易內作廢 |
| R6x | N | 世代不隨備份匯出（原 C6.3 沒有此鍵，在原版為空成立） |
| R7 | N | 原 C6.3 期間建立、期間關→開的群組，再升級 R1 不發送 |
| R6b | G | 匯入後重新開啟、到期 0 推播（兩版都成立；原 C6.3 是因為完整取代重設商品參與，見 §5.5） |
| G1～G9 | G | 相同值重複保存、一直關閉到到期、其他店切換、關→開後的新事件、合併／自動開關往返、手動預覽確認、逐商品自動通知、由原 C6.3 乾淨升級、真實 LINE 0 次與 store_002 設定不變 |
| 前置 | G | S0、R1pre、R3pre、R4pre、R5pre、R6pre、G8pre、R7pre：確認情境確實成立，避免空成立 |

### 5.3 結果

**新腳本 v1（同一份）**

| 程式 | 結果 | 失敗 |
|---|---|---|
| 原 C6.3 | 19／11 | R1a、R1b、R1c、R2、R3a、R3b、R3c、R4、R5、R7、R6a（11 項，全部為 N 類；G 類與前置全部通過；R6x 在原版為空成立） |
| R1（候選 ZIP 全新解壓，§11.1） | 30／0 | — |

原 C6.3 的失敗證據（摘錄）：R1 舊群組到期後 `accepted`，推播 1 次；R3 自動重試，API 嘗試 2 次後 `accepted`；R4 同樣嘗試 2 次；R5 事件 `completed` 並送出 1 則；R7 再升級後送出 1 則；R6a 匯入後群組仍為 `collecting`。

**C6.3 既有三支驗收（v4，未修改）在 R1 重跑**

| 腳本 | 原 C6.3（C6.3 交付時） | R1（候選 ZIP 全新解壓，§11.1） |
|---|---|---|
| 後端 `…-restock-merged-auto-notify.js` | 61／0 | 61／0 |
| 瀏覽器 `…-merged-link-browser.js` | 19／0 | 19／0 |
| 升級／回退 `…-restock-merged-upgrade-rollback.js`（R2 實際執行） | 20／0 | 19／1（U4d） |

**U4d（升級／回退）**：該腳本在 R2 回退前，以離線方式直接 `INSERT` 一筆合併事件當夾具。它的欄位清單是為 C6.3 寫的，沒有 `send_gen`。R1 把沒有世代的合併事件視為無法證明（`send_gen_unproven`），在事件層級就略過，所以看不到斷言要的成員層級原因 `already_notified`。結果的安全面不變：事件 `skipped`、沒有群組、推播 0 次。正式程式產生的合併事件一定帶世代；只有原 C6.3 執行期間建立的事件才會沒有（R7 的設計）。
我沒有修改這支已定稿的 C6.3 驗收，另做了診斷變體（不交付、不計入成績）：唯一差異是夾具補寫目前世代，與 R1 正式觸發函式寫入的欄位相同。結果 **20／0**，U4d 通過，事件明細出現 `already_notified`。

### 5.4 審核方重現腳本（未修改，同一份跑兩版）

| 腳本 | 原 C6.3（本機重現） | R1（候選 ZIP 全新解壓） |
|---|---|---|
| `review-backend.cjs` | 16／3（GAP A、A2、A3） | 18／1（K16） |
| `review-api.cjs` | 2／1（API-A） | 3／0 |
| `review-frontend.cjs` | 10／0 | 10／0 |

**K16**（`master remaining off through due time cancels instead of sending`）在 R1 失敗，訊息是 `group exists`。它斷言失敗的位置是輔助函式 `due()` 的前置：找「收集中或已到期」的群組，再推進到截止時間。R1 依審核 §2.4-2 在關閉當下就作廢群組，所以找不到。審核 §2.1 末段指出，總開關一直關閉到到期時，應正確取消、不發送；這是兩版都要成立的結束狀態。我另寫了只觀察、不經過 `due()` 的工具，以相同的建立方式核對兩版：

| | 關閉前 | 關閉後 | 到期後 | 對應列 | 推播 |
|---|---|---|---|---|---|
| 原 C6.3 | collecting | collecting | cancelled（send_disabled） | 兩列 cancelled、claim NULL | 0 |
| R1 | collecting | **cancelled（send_disabled）** | cancelled（send_disabled） | 兩列 cancelled、claim NULL | 0 |

結束狀態相同，差別只在作廢的時間點。這是審核要求的行為，不是退步。審核方腳本保持原樣，結果照實列出。

### 5.5 首次失敗、草稿與修正紀錄（未刪除）

1. **新腳本草稿 1（修正版 23／3）**：
   - R1pre：腳本在關閉之後才計算成員數（關閉已移除成員），屬腳本錯誤，改成先計再關。
   - G3：store_002 沒有授權列，後台 API 回 403，對照落空。測試夾具改為複製 store_001 的授權列給 store_002；這不是受測行為。
   - G8：用了已被修正版遷移過的資料庫，實際測到的是「R1→原 C6.3→R1」。原 C6.3 期間建立的群組沒有世代，被作廢。這個結果是安全的，但我認為應該有明確的原因代碼，所以產品新增 `send_gen_unproven`。G8 改為由原 C6.3 建立的乾淨資料庫，另立 R7 測回退再升級。
2. **新腳本草稿 2**：修正版 29／0；原 C6.3 18／11。檢查原版的 R6 證據，發現它到期也不發送，原因卻是完整取代匯入會依備份重建商品，而自動通知參與欄位不在備份內，成員以 `auto_product_not_participating` 被剔除。因此「之後不發送」不能區分兩版。R6 拆成 R6a（N：匯入交易內作廢）與 R6b（G：兩版到期都不發送）。草稿 3 定稿為 v1。
3. **v1 在 R1 的第一次結果**：原 C6.3 19／11，修正版 30／0。
4. **C6.3 升級／回退驗收在 R1 首次執行：16／4**（U4d、U6a、U6b、U6c）。
   - U6a～c：**真實產品錯誤**。我在 MBV2 匯入中套用世代遞增的位置，放在筆數核對之前。目標店原本沒有世代鍵時，會多插入一列 `settings`，造成核對不一致，整批匯入回滾（job `error`）。新腳本的 R6 沒抓到，是因為 store_001 早已有世代鍵（只是更新）。修正：移到筆數核對之後，仍在同一交易內。重跑 19／1，U6a～c 通過。
   - U4d：夾具欄位問題，見 §5.3。
5. 修正 U6 之後，新腳本 v1、審核方三支與 C6.3 三支，都在候選 ZIP 的全新解壓目錄上重跑（§11.1），表中數字都是修正後的結果。候選 ZIP 的產品檔與最終 ZIP 位元組相同（§11.2）。

## 6. N8a 範圍更正（審核 §3）

C6.3 報告 §5 以「兩個 worker」為標題描述 N8a，N8a 的測試標題也寫成「兩個以上 worker 同時處理同一到期群組（繞過記憶體鎖）」；`utils/restockMerge.js` 的註解則寫「跨程序／重入以資料庫原子條件 UPDATE 把關」。C6.3 報告 §12 雖然已把「多個服務程序同時寫同一個資料庫」列為未驗證，但前面這些用詞容易被讀成已驗證跨程序，這是誤導。N8a 的實際做法是：停止受測服務，另起**一個**子程序，只呼叫一次 `initDb()`，再對同一個資料庫物件以 `Promise.all` 呼叫 `sendGroup` 三次及其他 worker 入口。它驗證的是：

- 同一程序內，繞過記憶體鎖 `_running` 之後，多個入口並行，只由資料庫的原子條件 UPDATE 決定，只送一則。

它**沒有**驗證：兩個同時存活的服務程序各自載入資料庫、競爭同一個磁碟檔。本系統以 sql.js 記憶體資料庫搭配檔案持久化，兩個程序同時寫同一個檔案時，會互相覆寫對方的變更，這是架構本身的限制。所以本輪不宣稱跨程序或多服務實例的防重，也沒有另做這類實驗；部署必須是單一服務程序（OPS_ROLLBACK_GUIDE §0）。`utils/restockMerge.js` 中寫成「跨程序／重入」的註解已同步更正。N8a 腳本與其標題文字沒有修改（定稿腳本不改），以本節為準。

## 7. 回歸（原 C6.3 vs R1，同一份腳本、同一時段成對執行）

原 C6.3 端是原 C6.3 解壓目錄的副本；R1 端是工作樹，產品檔與最終 ZIP 位元組相同。兩端的診斷版本期望值都是 `R54.4-C6.3-MG1`，`preorder-cutoff-data-preservation` 以 R2 為 `PC_BASE_ROOT`。

執行時段：2026-12-14 05:17～06:10 UTC（每對兩端並行）；c5 單獨重跑 06:10～06:15 UTC。

| 套件 | 原 C6.3 | R1 | 失敗集合 | 說明 |
|---|---|---|---|---|
| `mbv2-hf1-c4-restock-notify` | 94／0 | 94／0 | 相同 | 含 C6.3 已修改的 MBV2 精確清單（本輪未再修改） |
| `mbv2-hf1-c4-1-dedupe-resume` | 40／0 | 40／0 | 相同 |  |
| `mbv2-hf1-c4-5-restock-link` | 42／0 | 42／0 | 相同 |  |
| `mbv2-hf1-c5-restock-conversion` | 38／4 | 38／4 | 相同 | B1～B4 三版（含 R2）單獨重跑都相同失敗；C6.3 交付時（台灣 09:3x）R2 與 C6.3 皆 42／0。R1 未修改顧客頁與點擊追蹤，判定非本輪造成，根因未查明 |
| `mbv2-hf1-c5-1-consistency` | 61／0 | 61／0 | 相同 |  |
| `mbv2-hf1-c6-auto-restock` | 24／0 | 24／0 | 相同 |  |
| `mbv2-hf1-c6-1-auto-guard-recovery` | 29／0 | 29／0 | 相同 |  |
| `mbv2-hf1-c6-1-pause-claim-release` | 29／0 | 29／0 | 相同 |  |
| `mbv2-hf1-c6-1-restock-list-auto-toggle-ui` | 40／0 | 40／0 | 相同 |  |
| `mbv2-hf1-c6-2-demand-cart-order-settlement` | 43／1 | 43／1 | 相同 | B3，C6.3 交付時 R2 與 C6.3 相同 |
| `mbv2-hf1-c6-2-unified-add-mode-shipping-popup` | 49／0 | 49／0 | 相同 |  |
| `mbv2-hf1-c6-2-business-status-light-shipping-image` | 42／0 | 42／0 | 相同 |  |
| `mbv2-hf1-c6-2-preorder-cutoff` | 35／0 | 35／0 | 相同 |  |
| `mbv2-hf1-c6-2-preorder-cutoff-data-preservation` | 15／0 | 15／0 | 相同 | PC_BASE_ROOT＝R2 |
| `mbv2-hf1-c6-2-restock-notice-cart-routing-reopen-fix` | 44／0 | 44／0 | 相同 |  |
| `mbv2-hf1-c6-2-restock-callback-identity-timeout-fallback-dedupe-fix` | 37／0 | 37／0 | 相同 |  |
| `mbv2-hf1-c6-2-restock-member-change-sync-invalidation-fix` | 17／0 | 17／0 | 相同 |  |
| `mbv2-hf1-c6-2-restock-android-lifecycle-resume-fix` | 30／0 | 30／0 | 相同 |  |
| `mbv2-hf1-c6-2-restock-late-identity-supersession-guard-fix` | 32／1 | 32／1 | 相同 | ALR2，C6.3 交付時 R2 與 C6.3 相同 |
| `mbv2-hf1-c6-2-restock-deferred-entry-supersession-guard-fix` | 33／1 | 33／1 | 相同 | ALR3，C6.3 交付時 R2 與 C6.3 相同 |
| `mbv2-hf1-c6-2-restock-notice-reuse-stale-handler-cleanup-fix` | 18／1 | 18／1 | 相同 | ALR4，C6.3 交付時 R2 與 C6.3 相同 |
| `mbv2-hf1-c6-2-restock-android-open-timing-optimization-fix` | 29／1 | 29／1 | 相同 | ALR5 DG3：寫死舊診斷版本字串，C6.3 起即如此（審核 §5 不列缺口） |
| `mbv2-migration` | 121／0 | 121／0 | 相同 |  |
| `mbv2-hf1-c6-2-preorder-cutoff-date-selection-guard` | 18／0 | 18／0 | 相同 |  |

結論：所有失敗在原 C6.3 與 R1 完全相同，沒有 R1 造成的退步。

## 8. 替身與未驗證範圍

- 全部在本機隔離環境：暫存資料庫、測試會員、模擬 LINE、可控時鐘。沒有真實 LINE／LINE Pay、正式站，也沒有 Android／iPhone。
- 沒有驗證跨程序或多服務實例的防重（§6）。
- 沒有驗證「R2 期間切換總開關後再升級 R1」的路徑（OPS §4.5；建議回退前執行處理工具）。
- 逐商品自動通知（合併關閉時）在總開關快速往返下的行為，維持 C6 的既有規格，本輪沒有修改，也沒有另做快速往返測試。G7 只確認關→開之後的新事件照常。
- 審核 §2.4 沒有涵蓋「必要設定不完整」（權杖或 LIFF 被清除後再補回）的往返。合併工作在處理當下仍以既有的 `config_incomplete` 判斷，本輪沒有為它加世代。

## 9. 已知限制

- K16（審核方腳本）在 R1 不通過，原因見 §5.4。
- U4d（C6.3 升級／回退驗收）在 R1 不通過，原因見 §5.3。
- 回退到原 C6.3 後再升級，原 C6.3 期間建立的合併工作不會自動發送（`send_gen_unproven`），需店家檢視後明確續送。
- C6.3 已揭露的限制不變：回退 R2 後，舊合併連結只顯示一般說明；未做回退前處理時，待送名額在 R2 期間持續占用。

## 10. Android／iPhone 實機驗收步驟

見 OPS_ROLLBACK_GUIDE §7。C6.3 的 1～10 不變，R1 加做 11～13（收集中切換總開關、重新開啟後只通知新商品）。

## 11. 交付

### 11.1 候選 ZIP 全新解壓驗證（2026-12-14 06:14～06:28 UTC）

候選 ZIP 與最終 ZIP 的差別只在本輪文件目錄：候選 ZIP 的報告與測試結果是暫置內容。其餘檔案位元組相同，見 11.2。

- 候選 ZIP：SHA-256 `5c7461e65e1fc528e7e0900d6a296a9278973b1ff2ba9297d07bb689005e877b`，52,578,405 bytes；1,687 個檔案、1,795 個 ZIP 項目。
- 安全路徑：沒有絕對路徑、上層路徑、反斜線、磁碟代號、重複項目或符號連結。manifest 1,684 筆的大小與 SHA-256 全部相符，manifest 外只有 3 份自我參照文件。
- 與原 C6.3 解壓目錄逐檔比較：只有 §3 的 6 個產品檔、1 個新測試與本輪文件目錄不同。
- `npm ci`（交付 lockfile）成功。變更的 JS 檔全部通過 `node --check`。空資料庫連續啟動兩次：health 200，`[restock_merge] boot recovery done`，兩個 `send_gen` 欄位都已建立。
- 在這份解壓目錄上的結果：新腳本 v1 **30／0**；C6.3 後端 **61／0**、瀏覽器 **19／0**（兩次）、升級／回退 **19／1**（U4d）；審核方 **18／1**（K16）、**3／0**、**10／0**。
- 執行結束後，沒有殘留的測試服務程序。

### 11.2 最終 ZIP

- 最終 ZIP 由同一個組裝工具，從同一個 C6.3 ZIP 與同一份變更清單產生，只換入本輪的最終文件。
- 最終 ZIP 全新解壓後，本輪文件目錄以外的每個檔案，都與候選 ZIP 的 manifest 逐筆核對。最終雜湊、核對結果與最終解壓上的重跑結果，見 ZIP 外的報告 §11.3。

### 11.3 最終 ZIP 雜湊與最終解壓驗證

ZIP 內的報告無法包含自身雜湊，本節內容只在 ZIP 外的 FINAL_REPORT.md。

### 11.4 交付檔

| 檔案 | 說明 |
|---|---|
| `P3CD_DEPLOY_R54_4_MBV2_HF1_C6_3_RESTOCK_MERGED_AUTO_NOTIFY_R1_APP_ROOT.zip` | 程式（不含相依套件、測試資料庫、憑證、`.env`、測試上傳、暫存紀錄） |
| `FINAL_REPORT.md` | 本報告（ZIP 外版本多 §11.3） |
| `TEST_RESULTS.json` | 全部結果，含草稿、首次失敗、審核方腳本、回歸逐套件失敗清單 |
| `FILE_MANIFEST.json` | 逐檔大小與 SHA-256 |
| `OPS_ROLLBACK_GUIDE.md` | 升級、開關規則、回退（R2／原 C6.3）、搬家、實機步驟 |

停在交付審核。之後的測試部署與實機驗收，由審核通過後另行安排。
