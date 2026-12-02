# R54.4／MBV2-HF1-C6.2 補貨通知回呼識別逾時與備援摘要去重補修 — 最終報告

命名：`R54_4_MBV2_HF1_C6_2_RESTOCK_CALLBACK_IDENTITY_TIMEOUT_FALLBACK_DEDUPE_FIX`
狀態：**停在交付審核。未部署；未做真機驗收；未做真實 LINE 登入；未發送真實 LINE 通知；未呼叫 LINE Pay／Sandbox；未操作正式資料；未進行 C6.3。** 本機瀏覽器與替身結果不代表 LINE 真機已修復。

## 0. 摘要

- **根因（已在基準實測證實）**：登入回呼的識別取決於 Web Crypto 這一次的結果——原生成功得 `v2:`、失敗退回 `f2:`、超過 1.5 秒得到空值。只要舊紀錄是 `shown`、而這次識別與舊識別「字串不相等」，就被當成新的點擊（`navigate`）。同一個回呼因此會因 Web Crypto 狀態不同而重開購物車、建立新 attempt／`open_key`、再記一次開啟。外層回呼頁（上一輪新增）與 liff.state 回呼頁兩條路徑都有此缺口。
- **修正**：只改 `public/line-order.html`。每個回呼頁同步算出**確定性識別**（與既有 `f2:` 完全相同的算法與輸入 liffClientId｜state｜code），寫入既有開啟紀錄的新欄位 `cf`，比對一律以它為準——與原生摘要成功、失敗、逾時、恢復無關，也不需要等待。比對結果分成**同一／不同／無法確認**三種；「無法確認」只會發生在上一版留下的紀錄上，處理方式是不自動開啟、不建 attempt、不改寫紀錄、不計數，改顯示可操作的「重新開啟」提示，原生摘要晚到時先確認原操作仍有效再處理。
- **驗收**：新驗收 37 項（同一腳本）——基準 15／22（22 個失敗恰為全部 N 類），候選版 37／0。升級→回退→再升級 6／0。受影響回歸 11 支成對執行：10 支逐項結果兩版相同；`detail-edit-target` 只差調整後的 EB4（候選 29／0）。既有斷言調整 2 項（第 7 節逐項列出）。

## 1. 基準核對

本輪**未重新附 ZIP**；使用上一輪交付、仍在工作環境內的同一檔案（`/home/claude/out/…REOPEN_FIX_APP_ROOT.zip`），依內容核對，不依檔名：

| 項目 | 指定 | 實際 |
|---|---|---|
| SHA-256 | `a6ca1bcf20cc50885f3f4841ad81ddac03824a8ff117feba4cd97cebf151d870` | 相同 |
| 大小 | 38,764,666 bytes | 相同 |
| 檔案數／ZIP 項目數 | 1,496／1,587 | 相同 |
| 路徑安全 | — | 無絕對路徑、`..`、反斜線、符號連結 |
| Manifest | 1,493 筆＋3 份自我參照 | 逐檔大小與 SHA-256 全部相符；無未列檔案 |

建立互相獨立的三份樹：未修改基準（只讀；升級回退的回退目標）、基準執行樹（基準＋本輪新測試與調整後的既有測試）、工作樹。依賴放在上層目錄，不進入任何一份樹。

外部獨立審核的「31 通過／3 失敗」**未引用為本輪結果**；本輪證據全部來自下列自行執行的瀏覽器驗收。

## 2. 三個缺口的基準重現

同一分頁、完全相同的回呼網址（code、state、liffClientId、商品、批次、店別都相同），第一次開啟後紀錄為 `shown`（購物車 4 份）、關閉購物車，再以一般導航重新到達同一網址。只在 `crypto.subtle.digest()` 邊界控制結果。

| 案例 | 路徑 | 第一次／第二次 | 基準第二次（診斷階段） | 基準結果 | 候選版第二次 |
|---|---|---|---|---|---|
| A1O | 外層回呼 | 原生／**超過 1.5 秒** | `wait_digest cbid_none reopen_new_click attempt_new wait_ref dest_cart showing cart_open cart_shown` | 重開購物車；開啟 1→2；attempt 改變；多 1 次 `view_cart` | `cbid_f2 cbcmp_same already_opened`：不開、1 次、attempt 不變、無 `view_cart` |
| A2O | 外層回呼 | 原生／**備援** | `wait_digest cbid_f2 reopen_new_click attempt_new …cart_shown` | 同上 | 同上 |
| A3O | 外層回呼 | **備援**／原生 | `wait_digest cbid_v2 reopen_new_click attempt_new …cart_shown` | 同上 | 同上 |
| A1S | liff.state 回呼 | 原生／超過 1.5 秒 | `cbid_none attempt_new wait_sdk sdk_no_redirect wait_ref …cart_shown` | 同上 | `cbid_f2 cbcmp_same already_opened` |
| A2S | liff.state 回呼 | 原生／備援 | `cbid_f2 attempt_new …cart_shown` | 同上 | 同上 |
| A3S | liff.state 回呼 | 備援／原生 | `cbid_v2 attempt_new …cart_shown` | 同上 | 同上 |

每案同時檢查：第二次不自動重開、沒有新 attempt／`open_key`、通知開啟紀錄不增加、沒有額外 `view_cart` 或加減購事件、購物車與登記份數不變、既有紀錄未被改寫（逾時案另在摘要晚到後再檢查一次）。基準六案全部失敗，候選版全部通過。

另外：B6（原生／備援／逾時之間切換 6 次重送）、B8a～c（缺少或空白 state 的同一回呼）、B9 的「重複登入回呼」一步，在基準也因同一缺口重開（實測歸 N）。

## 3. 識別如何保持穩定

| 情況 | 舊做法 | 本輪 |
|---|---|---|
| 原生摘要成功 | `v2:…` | 識別＝`f2:`（同步）；`cb` 另存 `v2:` 供回退相容 |
| 原生摘要失敗 | 退回 `f2:` | 識別＝`f2:`（同一個值） |
| 原生摘要逾時 | 空值 | 識別＝`f2:`（不等待） |
| 失敗後恢復 | 從 `f2:` 變成 `v2:` | 識別不變 |

取捨：
- 採用既有的 64 位元 FNV（`f2:`）作為唯一判斷依據，而不是只在比對時把 v2／f2 互相換算：SHA-256 是非同步、可能失敗或卡住，用它做判斷就一定會遇到「拿不到」；FNV 同步、確定性，同一組 liffClientId／state／code 永遠得到同一個值。
- FNV 不是密碼學雜湊，但這裡只用來在**同一分頁**辨認「是否同一次回呼」，不是安全邊界。輸入含一次性的授權 code，無法由 64 位元結果還原 code。紀錄只存在分頁 sessionStorage、30 分鐘內有效，碰撞只會讓兩個不同回呼被當成同一個（不開第二次），不會洩漏資料。
- 只有在比對**上一版留下、只有 `v2:` 的紀錄**時才需要原生摘要（最多等 1.5 秒），其他情況完全不等待；原本無條件的 1.5 秒摘要等待因此移除。
- 不採用「同一通知 30 分鐘內只開一次」，也不採用「每次載入都建立新識別」。

## 4. 「同一／不同／無法確認」的處理

| 比對結果 | 判定來源 | 處理 |
|---|---|---|
| 同一 | `cf` 相同；或舊紀錄 `cb` 為 f2 且相同；或舊紀錄 v2 與本頁原生摘要相同 | 延續：已顯示就不再開（既有去重） |
| 不同 | `cf` 不同；`cf` 為 `-`（上一次不是從回呼開始）；舊紀錄 f2／v2 經確認不同 | 外層回呼頁：上一次已顯示 → 新的一次明確開啟（新 attempt、依最新購物車分流、計 1 次）。liff.state 回呼頁沿用既有規則 |
| 無法確認 | 舊紀錄只有 v2 而本頁拿不到原生摘要（失敗或逾時）；舊紀錄沒有任何識別（只有 k／at、或只有 st／a）；更早的固定識別格式 | 不自動開、不建 attempt、不改寫既有紀錄、不計數；顯示「這則補貨通知可能剛才已開啟過，暫時無法確認。［重新開啟］✕」 |

「無法確認」之後：
- **重新開啟**＝顧客明確的新開啟：結束舊操作，以新的 attempt 重新執行、依最新購物車分流、計 1 次；連按只處理第一次（C10d～f 連按 3 次只開一次、`view_cart` 1 次）。
- **✕**：放棄本次，不寫紀錄；摘要晚到也不開（C10a）。
- **原生摘要晚到**：先確認本次仍有效（未取消、未換會員、提示仍在、未按重新開啟），再比對——同一回呼 → 收起提示（C10b）；不同 → 等同新的點擊（C10c）；顧客已自行開購物車或詳情 → 不搶畫面、保留提示；仍無法比對 → 保留提示。
- **換會員／登出／A→B→A／clear／頁面離開／顧客自行開清單** → 本次失效、提示移除，晚到結果不處理（C11a～c）。按「重新開啟」後舊摘要才晚到 → 不覆蓋新操作的紀錄、不再開一次（C12）。
- 仍需原生摘要的 1.5 秒等待中顧客自行開關清單 → 本次取消，不建 attempt、不改寫紀錄（C10i；這條路徑原本會在「無法確認」時誤建 attempt 改寫紀錄，於本輪自測發現並修正）。

## 5. 真正的新點擊如何保持可用

- 不同 code 一律可判定為不同（識別包含 code），不受 Web Crypto 影響：B7（原生／卡住／失敗各一次）三次都開購物車 4 份、各計 1 次、各有新 attempt 與 `open_key`。
- 缺少或空白 state：同一 code → 同一；不同 code → 不同（B8a～c、B8ad～cd）。缺少與空白 state 在算法上相同（state 取值為空字串）。
- 唯一需要顧客多按一下的情況是升級當下的舊紀錄（第 8 節）。

## 6. 舊紀錄相容

| 紀錄 | 本輪處理 | 驗收 |
|---|---|---|
| 只有 k／at | 無法確認 → 提示 → 重新開啟 | C10d |
| 有 st | 同上 | C10e |
| 有 st 與 a、沒有 cb | 同上 | C10f |
| cb 為 v2（同一回呼）＋原生正常 | 同一 → 不重開 | C10h |
| cb 為 v2＋原生逾時 | 無法確認 → 晚到後依結果處理 | C10a、C10b、C10c |
| cb 為 f2（同一回呼）＋原生正常 | 同一算法直接確認 → 不重開、不等待 | C10g |
| 更早的固定識別格式（liffClientId｜state） | 無法確認 → 重新開啟 | EB4（調整後） |
| 本版寫入（cf） | 確定性比對 | A、B 全部 |

新欄位 `cf`：放在既有鍵 `restock_link_opened_<店別>` 內；原因、讀寫規則與回退行為見 `OPS_ROLLBACK_GUIDE.md`。未新增任何儲存鍵（升級回退 U1 實測）。未清除顧客紀錄。

授權資料：原始 code、state、會員憑證、ID Token、Access Token 都不寫入儲存、診斷或事件。D20 以本檔 43 個測試授權碼與一個 state 原值，檢查所有 localStorage、sessionStorage、`__RESTOCK_LINK_DIAG__` 與本檔所有送出的 API 內容，皆未出現。

## 7. 既有測試調整（逐項）

| 套件／案例 | 舊斷言 | 新斷言 | 理由 |
|---|---|---|---|
| `detail-edit-target-preserve-restock-callback-dedupe-fix` EB4 | 分頁留有更早的固定識別紀錄（已顯示）＋新回呼 → **自動**開清單並計 1 次 | 不自動開啟、顯示「重新開啟」（開啟前 0 次）；按下後開清單、置頂並計 1 次 | 固定識別只有 liffClientId｜state，無法區分回呼；本輪規則「無法確認不得當成已確認不同」。業務保護「不被永久擋住、只計 1 次」保留 |
| 同上 EB9 | 診斷顯示 `cbid_v2` | 顯示 `cbid_v2` 或 `cbid_f2`；「不含授權碼或摘要內容」另加 `f2:` 摘要內容檢查 | 判斷識別一律改用確定性 f2，診斷種類隨之改變；隱私檢查只增不減 |

兩項調整後的斷言同時在基準與候選版執行：基準 28／1（只有 EB4 失敗：基準自動開清單，不符新斷言；EB9 通過），候選版 29／0。未調整前的原斷言在候選版第一次執行為 27／2（EB4、EB9），紀錄保留在 TEST_RESULTS.json。

**等待點不再存在的既有測試**：`restock-callback-digest-intent-lifecycle-fix`（17）與 `restock-member-change-sync-invalidation-fix`（17）、上一輪 44 項中的 C14b／C15，原本以「回呼摘要等待中」作為顧客操作的時間點。候選版移除了無條件的摘要等待，這些測試的「已進入摘要等待」前提仍成立（頁面載入時的 digest 呼叫仍被測試暫停），但流程實際停在之後仍存在的真實等待：SDK 初始化（`wait_sdk`）與商品對照（測試原本就同時暫停）。實測例：DI1 操作當下階段為 `… cbid_f2 attempt_new wait_sdk`。所有業務斷言未修改且兩版皆通過；只有「摘要等待中」這個情境名稱在候選版已不精確，本報告據實說明。

## 8. 回退與升級限制

- 回退後（U2 實測）：同一回呼在原生摘要正常時仍去重；走備援或逾時時又會重開並計數（缺口恢復）。
- 升級當下，上一版留下**沒有任何識別**的紀錄（例如上一版遇到逾時後寫入的紀錄）：同一則通知的**所有**回呼在該分頁都「無法確認」，直到顧客按一次「重新開啟」（U1 實測）。影響範圍限同一分頁、30 分鐘內。
- 上一版只有 `v2:` 的紀錄＋原生摘要不可用：顯示提示，摘要晚到再處理；若一直拿不到，靠「重新開啟」。

## 9. 新驗收（同一腳本；基準 2026-12-02 10:11–10:17、候選版 10:17–10:23 台北）

| 群組 | 項目 | 分類 | 基準 | 候選 |
|---|---|---|---|---|
| A 必要缺口 | A1O～A3O、A1S～A3S | N | ✗×6 | ✓×6 |
| B 同一／不同 | B4 原生連續、B5 備援連續 | G | ✓ | ✓ |
| | B6 多次切換 | N | ✗ | ✓ |
| | B7／D15 不同 code（原生／卡住／失敗） | G | ✓ | ✓ |
| | B8a、B8b、B8c 缺少／空白 state 的同一回呼 | N | ✗ | ✓ |
| | B8ad、B8bd、B8cd 缺少／空白 state 的不同 code | G | ✓ | ✓ |
| | B9 重新整理、返回、重複回呼（Web Crypto 卡住） | N | ✗（只在重複回呼一步） | ✓ |
| C 相容／非同步 | C10a、C10b、C10d、C10e、C10f（含 C13 連按）、C10g、C10i | N | ✗ | ✓ |
| | C10c 舊 v2 屬另一回呼、C10h 舊 v2 同一回呼＋原生 | G | ✓ | ✓ |
| | C11a～c 等待／提示期間 A→B→A、登出、clear | N | ✗ | ✓ |
| | C12 重新開啟後舊結果晚到 | N | ✗ | ✓ |
| | C14 匿名首次辨識（商品對照等待中） | G | ✓ | ✓ |
| D 分流 | D16 未加入／4 份／移除、D17 只有其他商品、D18 對照失敗與還原未完成 | G | ✓ | ✓ |
| | D20 授權碼與 state 不外洩 | G | ✓ | ✓ |
| | BZ、Z1 | G | ✓ | ✓ |

合計：基準 15／22，候選版 37／0。分類以基準實測為準：B9 原預估 G，基準在「重複登入回呼」一步因缺口 A 失敗 → 改列 N。

替身與範圍：Web Crypto（依本分頁模式 native／reject／hold）；LINE SDK 替身（回呼頁不導向）；商品對照、本人資料、購物車還原 API 以路由暫停或替換回應；上一版紀錄以 sessionStorage 寫入（v2 以 Node SHA-256 依相同輸入計算）。未替換識別、導航判斷、去重、取消、分流與開啟紀錄函式。C13b／D16 的購物車變動以頁面既有購物車函式執行。時鐘：伺服器、資料庫、瀏覽器同一測試時鐘，固定台北 D 11:00。

## 10. 回歸（成對執行；同一腳本、先基準後候選，依序）

2026-12-02 10:23–11:36 台北。

| 套件 | 基準 | 候選 | 逐項比較 |
|---|---|---|---|
| c4-5-restock-link（通知連結／診斷） | 42／0 | 42／0 | 相同 |
| c5-restock-conversion（開啟紀錄／事件） | 42／0 | 42／0 | 相同 |
| detail-cart-qty-sync-restock-liff-resume-fix（商品數量同步／通知接續 41） | 41／0 | 41／0 | 相同 |
| detail-edit-target-preserve-restock-callback-dedupe-fix（編輯目標保留／回呼識別 29） | 28／1 | 29／0 | 只差 EB4（第 7 節調整後的斷言：基準自動開清單→不符新規則；候選通過） |
| restock-callback-digest-intent-lifecycle-fix（摘要等待期間取消 17） | 17／0 | 17／0 | 相同 |
| restock-date-intent-lifecycle-fix（日期意圖） | 27／0 | 27／0 | 相同 |
| restock-entry-card-detail-ui-fix（通知入口／延後） | 34／0 | 34／0 | 相同 |
| restock-link-demand-list-defer-fulfillment-fix（通知清單） | 26／0 | 26／0 | 相同 |
| restock-member-change-sync-invalidation-fix（會員變動同步失效 17） | 17／0 | 17／0 | 相同 |
| restock-notice-cart-routing-reopen-fix（上一輪購物車分流 44） | 44／0 | 44／0 | 相同 |
| restock-reopen-login-attempt-fix（再次開啟／登入返回） | 11／0 | 11／0 | 相同 |
| 同上 edit-target（調整前原斷言，第一次執行） | 29／0 | 27／2（EB4、EB9） | 調整原因見第 7 節 |

靜態稽核 25 支：24 支兩版輸出逐行相同；`r48-popup-order-ui` 只差凍結雜湊值（兩版同為 FAIL，既有）；`g1-6-ga4-h1`、`h1-4-6`、`h1-4-7` 兩版同為既有失敗。

未執行：`payment-return-cart-flow-analytics-fix`、`cart-date-intent-quota-context-fix`、`first-login-async-scope-fix`、`restock-bundle-*`、`c3-3-restore-cancel`（本輪未改到購物車、付款或還原流程；上一輪成對結果兩版相同）；前兩輪的升級回退腳本（由本輪升級回退取代）。

## 11. 升級→回退→再升級（同一資料庫、同一瀏覽器來源、同一分頁，真實停機／啟動）

| 步驟 | 結果 |
|---|---|
| U0 基準 | 同一回呼第一次開購物車；備援、逾時重送又各重開並各計 1 次（缺口重現）；最後一筆紀錄沒有識別 |
| U1 候選 | 基準的無識別紀錄 → 同一則通知的回呼「無法確認」（不開、不計數）；按「重新開啟」（連按）開購物車計 1 次並寫入 `cf`；之後同一回呼在備援／原生／逾時重送與重新整理都不重開；新回呼正常開；結構、登記、購物車不變；未新增儲存鍵 |
| U2 回退 | 候選版紀錄可讀；重新整理與原生摘要下的同一回呼不重開；同一回呼走備援又重開並計數（缺口恢復）；新回呼正常 |
| U3 再升級 | 基準只有 v2 的紀錄＋逾時 → 「無法確認」提示；重新開啟（連按）只計 1 次；新回呼（備援）正常開；之後同一回呼（恢復原生）不重開——不被舊紀錄永久擋住 |

6／0；訂單、付款、補貨登記資料不變（只多實際開啟產生的 `restock_notify_clicks`）。U0 的 `orders` 差異為基準本身啟動時的既有正規化，已在快照前吸收。

## 12. 修改檔案

| 檔案 | 範圍 |
|---|---|
| `public/line-order.html` | 新增 `_restockCbF2`、`_restockCbFNow`、`_restockIsCbPage`、`_restockCbCompare`、`_restockHasCbId`；`_restockLiffCb` 與 `_restockOuterCbP` 同步算出識別；`_restockCbHashNow` 改為 v2（已完成）或 f2；`_restockOuterCbNavKind`、`_restockLiffStateNavKind` 改以三種比對結果判斷；開啟紀錄寫入 `cf`；`_initRestockDeepLink` 只在需要時等待原生摘要，新增「無法確認」分支；新增 `_restockIdUnknown`、`_restockRetryOpen`、`_restockIdLate`；`finishEarlyCancel` 在無法確認時不建 attempt |
| `scripts/smoke-…-restock-callback-identity-timeout-fallback-dedupe-fix.js` | 新驗收 37 項 |
| `scripts/smoke-…-restock-callback-identity-timeout-fallback-dedupe-upgrade-rollback.js` | 升級回退 6 項 |
| `scripts/smoke-r54-4-mbv2-hf1-c6-2-detail-edit-target-preserve-restock-callback-dedupe-fix.js` | EB4、EB9 調整（第 7 節） |
| `docs/R54_4_MBV2_HF1_C6_2_RESTOCK_CALLBACK_IDENTITY_TIMEOUT_FALLBACK_DEDUPE_FIX/` | 報告、測試結果、檔案清單、營運指引 |

後端、資料表、環境變數、購物車保存格式、其他前台共用元件：未變更。上一輪的購物車分流、提示、數量同步、還原後分流、等待期間不搶畫面、日期與取餐方式不覆寫、不產生加減購／結帳事件，均由上一輪 44 項（兩版 44／0）與本輪 D 群組保護。

## 13. 手機驗收步驟（部署測試環境後）

1. 購物車放入豬心 4 份 → 點補貨通知 → 開購物車（4 份＋「本次通知商品已在購物車」）。
2. 關閉購物車；在 LINE 再點**新的**一次通知 → 仍開購物車並維持 4 份。
3. 移除豬心 → 再點通知 → 開「我的補貨登記」並置頂。
4. 在同一 LIFF 視窗按重新整理／返回 → 不重複開啟。
5. 升級後 30 分鐘內若看到「這則補貨通知可能剛才已開啟過，暫時無法確認」，按「重新開啟」應正常開啟一次。
6. 異常時：同一支手機開 `https://liff.line.me/<LIFF ID>?store_id=store_001&restock_diag=1` 回傳診斷碼（看 `cbcmp_*`、`id_*`）。

「同一回呼重送」在真機何時發生（LINE 重新載入同一回呼網址的條件）未經真機證實。

## 14. 最終套件

| 項目 | 值 |
|---|---|
| 檔名 | `P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_RESTOCK_CALLBACK_IDENTITY_TIMEOUT_FALLBACK_DEDUPE_FIX_APP_ROOT.zip` |
| SHA-256 | 見交付版 FINAL_REPORT.md（套件不能包含自身雜湊） |
| 大小 | 見交付版 |
| 檔案數／ZIP 項目數 | 見交付版 |
| Manifest | 見 02_FILE_MANIFEST.json＋3 份自我參照（`00_FINAL_REPORT.md`、`01_TEST_RESULTS.json`、`02_FILE_MANIFEST.json`） |

組裝：從基準 ZIP 全新解壓，只放入第 12 節的檔案。全新解壓後核對：見交付版。在全新解壓樹重跑：見交付版。

套件內 `00_FINAL_REPORT.md` 為打包時快照；本節數值以這份交付報告為準。
