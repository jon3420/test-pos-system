# R54.4／MBV2-HF1-C6.2 商品編輯目標份數保留與補貨通知回呼去重補修 — 最終報告

命名：`R54_4_MBV2_HF1_C6_2_DETAIL_EDIT_TARGET_PRESERVE_RESTOCK_CALLBACK_DEDUPE_FIX`
狀態：**停在交付審核。未部署；尚未真機驗收；未做真實 LINE 登入；未發送真實 LINE 通知；未呼叫真實 LINE Pay／Sandbox；未操作正式資料；未進行 C6.3。**

## 0. 摘要

- **缺口 A（已修）**：調整購物車份數時，最新額度或販售條件更新會把顧客選好的目標份數截短。原因：共用元件 `_clampQty()` 在調整模式為 `Math.min(目標, _editUpper())`，`update()` 與 `_onEditClick()` 失敗回呼都會呼叫它。上一輪報告寫「驗證失敗會保留顧客選的數量」，**實際未做到**，本輪已更正。
- **缺口 B（已修）**：回呼識別只取 `liffClientId｜state`。缺少或空白 `state` 時等於只剩固定的 `liffClientId`，同一分頁中不同的登入回呼被判成 `already_opened`。改為 `liffClientId｜state｜code` 的 SHA-256 單向摘要（Web Crypto），只存 `v2:`＋前 32 個十六進位字元；不保存授權碼。**這是本機已重現的程式分支；尚未證明真實 LINE 手機當次漏開就是這個原因。**
- **驗收**：本輪新驗收 29 項（N 8、G 21）——基準 21／8（失敗恰為 8 個 N），修正版 29／0。上一輪 41 項驗收兩版皆 41／0。升級／回退 6／0。受影響回歸 43 支成對執行，全部兩版相同。**未改寫任何既有斷言。**
- **修改**：只改 `public/js/product-detail-modal.js`、`public/line-order.html`。後端、資料表、環境變數、購物車保存欄位：無變更。

## 1. 基準與文件核對

本輪沒有重新上傳基準 ZIP；使用上一輪交付、保存在工作區的同一檔案，並逐項核對：

| 項目 | 指定 | 實際 |
|---|---|---|
| SHA-256 | `87e3b4af…a8bbfb8ce` | 相同 |
| 大小 | 37,847,572 bytes | 相同 |
| 檔案數／ZIP 項目數 | 1,466／1,551 | 相同 |
| Manifest | 1,463＋3 份自我參照 | 1,463 筆大小與 SHA-256 全部相符；無不安全路徑、符號連結、`.env`、資料庫、`node_modules`、log、`uploads` |

已重讀上一版 `FINAL_REPORT.md`、`TEST_RESULTS.json`、`FILE_MANIFEST.json`、`OPS_ROLLBACK_GUIDE.md`。程式核對後發現兩處宣稱不成立：

- 「驗證未通過（保留顧客選的數量並顯示原因）」：元件失敗回呼之後仍執行 `cur.qty = _clampQty(cur.qty)`，會截短成上限（缺口 A）。
- 「同一個登入回呼重複到達（回呼識別相同）→ 延續」：沒有 `state` 時，不同回呼的識別也相同（缺口 B）。

上一輪的 41 項驗收沒有涵蓋這兩條路徑，所以兩版都 41／0。

## 2. 缺口 A

### 2.1 基準重現（全新解壓基準，本輪新驗收）

| 案例 | 基準實際 |
|---|---|
| EA1 購物車 3、調為 4、按更新時最新菜單上限 3 | 購物車正確維持 3、無事件；但詳情**變回 3**、按鈕「購物車已有 3 份」（只在錯誤訊息裡寫無法更新為 4 份） |
| EA2 購物車 3、選好 4，背景刷新（最新菜單 → 本人資料 → `_pdDetailRefresh`）上限 3 | 詳情**自行變回 3**，沒有任何說明 |
| EA3 購物車 3、選好 5，背景刷新上限 4 | 詳情**直接跳成 4**；按 − 變 3 |
| EA5 購物車 3、選好 4，商品改為暫停販售 | 詳情**變回 3** |

### 2.2 修正

把三種資料分開：

| 資料 | 位置 |
|---|---|
| 購物車實際份數 | `_state.base`（只在開啟時，或偵測到購物車被其他入口改變時更新） |
| 顧客未確認的目標份數 | `_state.qty`（調整模式下 `_clampQty` 只保證 ≥ 0，不再以上限截短） |
| 最新上限與增加限制 | `product.editCart`（`maxTotal`、`incBlocked`、原因）；`_editUpper()` 只用來限制「＋」與判斷能否提交 |

- `_changeQty`（調整模式）：＋ 在目標 ≥ 可選上限時不動作；− 每次只減 1（目標 5、上限 4 → 按 − 變 4，不會跳到其他數字）。
- `_editTargetBlocked()`：目標 ＞ 購物車份數且 ＞ 可選上限（含不能增加）→ 按鈕顯示「無法更新為 N 份」並停用；數量列說明「<最新限制>；你選的 N 份目前無法更新，購物車維持 M 份（可按 − 調整）」。`_onEditClick` 也會再檢查一次，不提交、不改數量。
- 減少／移除不受上限影響（已超量的 5 → 4 可以更新，不自動截成上限）。
- `_applyEditCart`：購物車實際份數改變時，維持上一輪的衝突處理（以新份數為準並說明）；只有上限改變時不碰目標份數。
- 送出時（`_pdEditSubmit`）沿用上一輪的流程：最新菜單 → 重新讀取購物車 → `checkCartIncrement`；拒絕時元件保留目標並套用最新上限。
- 關閉未確認的詳情不改購物車；重新開啟時讀實際購物車份數（EA9）。
- 新增模式（購物車沒有該商品）與宅配頁（未啟用調整模式）的路徑沒有修改（EA9、EA10，以及既有 C1／C3／結算／付款套件）。

修正後實測：EA1 詳情 4、「無法更新為 4 份」停用、購物車 3、無事件；EA2 保留 4 並說明；EA3 保留 5、＋停用，− 一次變 4、確認後購物車 4、事件 +1（EA4）；EA5 保留 4、說明暫停、無法提交，重開後仍可 3→2（EA5b）。截圖：`screenshots/ea1_*.png`、`ea5_*.png`（`baseline_` 開頭為基準）。

## 3. 缺口 B

### 3.1 基準重現

| 案例 | 基準實際 |
|---|---|
| EB2-missing：外層 `code`＋`liffClientId`、**沒有** `state`；第一個回呼開清單後，同分頁不同 `code` 的新回呼 | 不開清單；診斷 `entry_liff_state_cb > product_ref_fetch > already_opened`；開啟紀錄只有 1 筆 |
| EB2-empty：`state=`（空字串） | 同上 |
| EB4：分頁內有基準格式紀錄（已顯示、固定識別）＋新回呼 | 不開清單、0 筆 |
| EB2-present：`state` 正常（每次不同） | 基準正常（列為 G） |

### 3.2 修正（`public/line-order.html`）

- `_restockLiffCb`：`code` 或 `state` 任一非空時，以 Web Crypto `crypto.subtle.digest('SHA-256', 'r54cb2|'+liffClientId+'|'+state+'|'+code)` 計算摘要，結果為 `v2:`＋前 16 位元組（32 個十六進位字元）。固定的 `liffClientId` 不再單獨作為識別；`code`、`state` 都沒有時不建立識別。Web Crypto 不可用（非安全連線）時退回 64 位元 FNV 摘要（`f2:`）；LIFF 在 HTTPS 下不會走到這條。
- `_initRestockDeepLink`：判斷導覽種類前先取得摘要（最多等 1.5 秒；Web Crypto 通常不到 1 毫秒）。
- `_restockCbHashNow()` 改讀已取得的摘要；`_restockLiffStateNavKind()`、`_restockBeginAttempt()`、`_restockMarkState()` 的規則沿用上一輪：
  - 重新整理／返回 → 延續（同一次，不重開不重算）
  - 一次導向頁剛建立的等待中 attempt（10 分鐘內，尚無回呼識別）→ 承接，不另開第二次
  - 回呼識別相同（同一回呼重送）→ 延續
  - 其他 → 新的一次開啟（新 attempt、新 `open_key`）
- 保存：只存在本分頁 `sessionStorage` 既有鍵 `restock_link_opened_<店別>` 的 `cb` 欄位；30 分鐘後不再採用，分頁關閉即清除。不保存授權碼、回呼網址、權杖或會員憑證（EB3 檢查兩種儲存空間）。
- 舊格式相容：舊版 16 個十六進位字元的識別永遠不等於 `v2:` 摘要，因此舊紀錄不會擋住新回呼（EB4）；重新整理／返回仍以瀏覽器導覽種類去重。
- 診斷：新增階段 `cbid_v2`／`cbid_f2`／`cbid_none`，只記種類，不記摘要或授權碼（EB9）。
- 沒有省略 SDK 或會員驗證；清單仍以後端驗證的本人工作階段讀取；匿名登入入口不計開啟（EB6）。

### 3.3 仍待真機確認

本機替身證明了「缺少或空白 `state` 的不同回呼被錯誤去重」這條程式分支存在，並已修正。真實 LINE App 的回呼是否確實缺少 `state`、使用者那次漏開是否就是這個原因，**都尚未證實**。部署後請用 `restock_diag=1` 取得診斷碼：若出現 `cbid_v2 … already_opened`，代表同一回呼重送（正常去重）；若是新點擊卻出現 `already_opened`，請回報。

## 4. 修改檔案

| 檔案 | 範圍 |
|---|---|
| `public/js/product-detail-modal.js` | `_clampQty`（調整模式不截短）、`_changeQty`（＋到上限停止、− 每次 1）、新增 `_editTargetBlocked`、`_renderEditQtyRow`（說明）、`_renderEditFooter`（「無法更新為 N 份」停用）、`_onEditClick`（不提交） |
| `public/line-order.html` | `_restockLiffCb`（SHA-256 回呼識別）、`_restockCbHash`／`_restockCbHashNow`、`_initRestockDeepLink`（取得摘要、`cbid_*` 診斷）、詳情元件版本參數 `?v=…-detp` |
| `scripts/smoke-…-detail-edit-target-preserve-restock-callback-dedupe-fix.js` | 新驗收 29 項 |
| `scripts/smoke-…-detail-edit-target-preserve-restock-callback-dedupe-upgrade-rollback.js` | 升級／回退 6 項 |

`_pdDetailRefresh()`、`_pdEditSubmit()` 的接線經稽核後不需修改：它們已傳入最新上限，問題出在元件把上限套用到目標份數。

## 5. 驗收

### 5.1 本輪新驗收（同一腳本：基準 21／8，修正版 29／0）

| 項目 | 分類 | 內容 | 基準 | 修正版 |
|---|---|---|---|---|
| EA1 | N | 送出時最新額度降為 3：拒絕、保留 4、停用並說明、購物車 3、無事件 | ✗ | ✓ |
| EA2 | N | 背景刷新上限降為 3：保留 4、說明、＋停用 | ✗ | ✓ |
| EA3 | N | 目標 5、上限 4：保留 5、＋無效、− 只減 1 到 4、4 可更新 | ✗ | ✓ |
| EA4 | G | 自行減到 4 後確認：購物車 4、事件 +1 | ✓ | ✓ |
| EA5 | N | 改為暫停販售：保留 4、說明、不能提交 | ✗ | ✓ |
| EA5b | G | 暫停販售仍可減少：重開 3→2、事件 −1 | ✓ | ✓ |
| EA6 | G | 購物車被其他入口改變：不覆蓋、重新確認 | ✓ | ✓ |
| EA7 | G | 已超量 5（上限 2）：− 後 4、可更新為 4（不截成 2） | ✓ | ✓ |
| EA8 | G | 慢回應期間關閉／換商品／換會員／登出 | ✓ | ✓ |
| EA9 | G | 關閉後重開讀實際份數；一般新增流程 | ✓ | ✓ |
| EA10 | G | 宅配頁未啟用調整模式 | ✓ | ✓ |
| EB1-present／missing／empty | G | 第一次開清單 1 次；同一回呼重送、重新整理、返回不重開不重算 | ✓ | ✓ |
| EB2-present | G | 不同新回呼再次開啟、新 open_key | ✓ | ✓ |
| EB2-missing、EB2-empty | N | 同上（缺少／空白 state） | ✗ | ✓ |
| EB3-present／missing／empty | G | 保存資料不含授權碼、回呼網址或權杖 | ✓ | ✓ |
| EB4 | N | 舊格式紀錄不永久擋住新回呼 | ✗ | ✓ |
| EB5-missing／empty | G | 一次導向→回呼只算 1 次；再點同一通知為新開啟 | ✓ | ✓ |
| EB6 | G | 未登入 → 登入返回接續；匿名入口不計 | ✓ | ✓ |
| EB7 | G | 不同通知批次各自開啟 | ✓ | ✓ |
| EB8 | G | 換會員、登出、主動開購物車後的晚到回應不開不記 | ✓ | ✓ |
| EB9 | N | 診斷顯示 `cbid_v2`，不含授權碼或摘要 | ✗ | ✓ |
| BZ、Z1 | G | 無 JS 錯誤；真實 LINE／LINE Pay／Sandbox 0 次 | ✓ | ✓ |

規格第四節要求逐項對照：「新一次開啟具有正確的新 `open_key`」在 EB2／EB5；「一次導向 → 回呼 → 最終頁只算一次」在 EB5（並沿用上一輪 B3c／B3d）；「未登入 → 登入返回」在 EB6；「不同批次」在 EB7；「晚到回應」在 EB8；「舊格式升級」在 EB4；「保存與診斷不含授權碼」在 EB3、EB9。

模擬範圍：LINE SDK 替身（回呼頁不導向；一次導向頁模擬 LINE 登入帶回呼參數返回，`state` 正常／缺少／空字串）；菜單回應替身（以真實 `/api/line-menu` 回應為底，只改指定商品的 `line_quota.remaining` 或 `sale_status`）；背景刷新走實際函式 `_c62RefreshMenuForAdd → _pdReloadMine → _pdDetailRefresh`，未替換任何待測函式。

### 5.2 上一輪 41 項驗收

兩版皆 41／0（同一腳本成對執行；最終解壓版重跑見第 7 節）。

### 5.3 升級／回退（同一資料庫、同一瀏覽器來源、同一分頁，真實停機／啟動）

| 步驟 | 結果 |
|---|---|
| U0 基準 | 背景刷新把草稿 4 改回 3（缺口 A）；缺少 state 時第一個回呼開清單、第二個不同回呼不開（缺口 B） |
| U1 修正版 | 結構不變；基準格式紀錄不擋新回呼（多 1 筆開啟）、重新整理不重開；草稿 4 在上限 3 時保留、不可提交；購物車仍 3 |
| U2 回退 | 結構與業務資料不變；購物車仍 3／1（未確認的 4 未提交）；修正版格式紀錄不擋基準第一個回呼，但基準的固定識別缺口恢復 |
| U3 再升級 | 基準格式紀錄不擋新回呼；3→4 確認後購物車 4（不是 6／7），通知歸因加購數量為差額 1 |

6／0。U0 前後 `orders` 表的差異是基準本身啟動時的既有正規化（前兩輪已記錄），已在快照前吸收。

### 5.4 受影響回歸（成對執行，08:47–10:20 台北，避開午夜時段）

| 套件 | 基準 | 修正版 |
|---|---|---|
| cart-date-intent-quota-context-fix | 22／0 | 22／0 |
| demand-cart-order-settlement | 44／0 | 44／0 |
| c1-preorder-status | 93／0 | 93／0 |
| c3-sale-status-demand | 332／0 | 332／0 |
| payment-auth-conversion-async-scope-fix | 50／0 | 50／0 |
| payment-return-cart-flow-analytics-fix | 42／2 | 42／2（B10、B11b 兩版相同，既有時鐘相依） |
| restock-detail-notify-qty-capsule-bundle-fix | 第一次 15／11 逾時中斷；重跑 26／0 | 26／0；重跑 26／0 |
| restock-entry-card-detail-ui-fix | 34／0 | 34／0 |
| restock-bundle-mine-refresh-reconfirm-fix | 18／0 | 18／0 |
| restock-bundle-live-snapshot-reconfirm-fix | 18／0 | 18／0 |
| restock-reopen-login-attempt-fix | 11／0 | 11／0 |
| restock-link-demand-list-defer-fulfillment-fix | 26／0 | 26／0 |
| restock-date-intent-lifecycle-fix | 27／0 | 27／0 |
| first-login-async-scope-fix | 16／0 | 16／0 |
| c4-5-restock-link | 42／0 | 42／0 |
| c5-restock-conversion | 42／0 | 42／0 |
| run-g1-6-ga4-h1-4-6-runtime | 37／0 | 37／0 |
| hotfix25 | 26／0 | 26／0 |
| 靜態稽核 25 支 | 逐行輸出相同 | `r48-popup-order-ui` 只差凍結雜湊數值（兩版同為 FAIL，既有） |

**既有斷言異動：無。**

## 6. 未測與已知限制

- 真機（LINE App 內建瀏覽器）、真實 LINE SDK／登入／通知、真實 LINE Pay／Sandbox、正式環境：**未進行**。
- 回退限制：回退後基準的固定識別缺口恢復（缺少或空白 `state` 時，同分頁第二個不同回呼會被擋）。
- Web Crypto 不可用時以 FNV 摘要退回（非安全連線才會發生）；未在實際非安全連線環境測試。
- 「日期失效」的增加限制更新沒有獨立的背景刷新案例；它和暫停販售、額度降低走同一條「不能增加」路徑（`incBlocked`），由 EA5 代表；開啟時日期失效的情形沿用上一輪 A14。
- 多支既有回歸使用真實時鐘，建議避開 23:00–24:00 重跑。

## 7. 最終套件

見交付版 `FINAL_REPORT.md` 第 7 節（套件內此文件為打包時快照，不含自身 ZIP 的雜湊）。

## 8. 手機 LINE 驗收步驟（部署測試環境後）

1. 商品加入 3 份 → 重開詳情 → 按 ＋ 到 4（先不要按更新）。由後台把該商品今日額度調低到 3 → 等頁面刷新或按「更新購物車為 4 份」→ 詳情應仍顯示 4、按鈕「無法更新為 4 份」、說明最多 3 份；購物車仍 3。按 − 一次 → 3 →「購物車已有 3 份」。
2. 點補貨通知 → 自動打開「我的補貨登記」。不關閉 LINE，回到聊天室**再點同一則通知** → 應再次打開清單（新的開啟）。在清單畫面下拉重新整理 → 不會再彈出。
3. 若第 2 步第二次沒有打開：同一支手機開 `https://liff.line.me/<LIFF ID>?store_id=store_001&restock_diag=1` → 複製診斷碼回傳。
