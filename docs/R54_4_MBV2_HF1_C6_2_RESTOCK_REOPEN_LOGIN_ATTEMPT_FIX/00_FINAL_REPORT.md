# R54.4／MBV2-HF1-C6.2 補貨通知再次開啟與登入接續補修 — 最終報告

命名：`R54_4_MBV2_HF1_C6_2_RESTOCK_REOPEN_LOGIN_ATTEMPT_FIX`
狀態：**停在交付審核階段。未部署；未做真機驗收；未發送真實 LINE 通知；未呼叫真實 LINE Pay／Sandbox；未操作正式資料；未進行 C6.3。**

## 0. 摘要

- 在未修改基準以**實際瀏覽器流程**重現了指定的漏開情境：第一次正式開啟（產生真實的 `st:"shown"`）→ 登出 → 30 分鐘內明確再點同一通知 → 進站 LINE 登入 → 帶通知參數返回（`continue`）→ 診斷階段 `product_ref_fetch → already_opened`，清單未顯示，後端開啟紀錄仍只有 1 筆。LIFF 初始化較慢、改由另一位會員登入、舊格式紀錄三種變化也同樣漏開。
- 根因有兩層：(1) 去重紀錄以「通知」為範圍，新的一次明確點擊沒有開始新的範圍，登入返回被當成前一次的延續；(2) 開啟成效的 `open_key` 也以「通知＋延續」決定，即使畫面打開，本次開啟也會沿用前一次識別而被後端去重吞掉。
- 修正：引入「本次開啟（attempt）」識別 `a`。新的一次明確點擊（含 LIFF 一次導向頁）建立新的 `a`，同一筆紀錄改寫為 `st:"pending"`；必要導向、登入返回、重新整理、返回承接紀錄中的 `a`。本次的完成／登入入口／取消、登入接續資料與 `open_key` 都以同一個 `a` 為範圍。只改 `public/line-order.html`；後端、資料表、設定、購物車格式、共用詳情元件都未變。
- 驗收：新驗收 11 項（N 4、G 7）——全新解壓基準 7／4（失敗恰為 4 個 N）、全新解壓候選版 11／0。上一輪 34 項、前輪 22／27／26 項全過。本輪與上一輪的升級／回退各 6／0。回歸見第 7 節。

## 1. 基準

| 項目 | 指定值 | 實際 |
|---|---|---|
| 檔名 | `P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_RESTOCK_ENTRY_CARD_DETAIL_UI_FIX_APP_ROOT.zip` | 相同 |
| 來源 | — | 本次訊息未附 ZIP；使用工作區上一輪交付的同名檔，五項數值逐項相符（沒有使用更早版本） |
| SHA-256 | `c950742a…4e23cda80` | 相同 |
| 大小／檔案數／ZIP 項目數 | 30,050,927／1,333／1,409 | 相同 |
| Manifest | 1,330 筆＋3 份自我參照 | 逐筆大小與 SHA-256 相符；無清單外檔案；無不安全路徑；無排除項目 |

## 2. 重現與根因

### 2.1 實際瀏覽器重現（未修改基準，全新解壓）

設定：店家「進站即需登入」；LIFF SDK 替身實際載入；同一店別、同一瀏覽器分頁、同一通知（相同 `rt`、`product_ref`、方式、日期）。伺服器、瀏覽器、資料庫使用同一真實時鐘；腳本另斷言兩次開啟間隔 < 30 分鐘。

| 階段 | 基準實際結果（A1） |
|---|---|
| 第一次點通知（已登入、navigate） | 清單顯示；sessionStorage `{k, at, st:"shown"}`；後端 `restock_notify_clicks` 1 筆 |
| 登出 → 明確再點同一通知 | 進站登入視窗出現；診斷階段 `wait_gate`；紀錄仍是上一次的 `st:"shown"`（時間也未變） |
| 按 LINE 登入（離開本頁）→ 返回網址 | `…&product_ref=…&rt=…&line_gate_return=entry`，導覽判定 `continue` |
| 返回後 | 階段 `product_ref_fetch → already_opened → url_cleanup`；清單未顯示；後端仍 1 筆 |
| 對照：沒有舊紀錄（A4） | 登入返回正常開清單（基準也通過） |
| 對照：已有紀錄但不需登入（A3） | navigate 正常新開啟、後端第 2 筆（基準也通過） |

A2（LIFF 初始化延遲 9 秒）、A9（再點時改由另一位會員登入）、A6（fixture 舊格式 `{k,at}`）在基準同樣漏開。重現證據與截圖：`01_TEST_RESULTS.json`、`screenshots/baseline_*`。

### 2.2 呼叫鏈與根因位置（基準版行號）

1. `_restockNavKind`（9872）：網址有 `line_gate_return`（或 `code`＋`liffClientId`）→ `continue`。登入返回網址由 Gate 以目前網址組成，網址整理（`_restockCleanupUrl`）要等登入畫面結束才執行，所以返回時仍帶完整通知參數。
2. `_initRestockDeepLink()`（10040）：`_restockLink` 取自網址，`resumed=false` → `_restockAlreadyOpened()`。
3. `_restockAlreadyOpened()`（9891）：以 `_restockLinkKey()`（`rt|ref|mode|date`）比對 `restock_link_opened_<店>`；`continue` 且 `st==="shown"` → 略過。**這筆 `shown` 屬於前一次開啟**：新的一次點擊（`navigate`）只是「不檢查」紀錄，並沒有把紀錄改成屬於本次，所以本次唯一一次登入返回被前一次的完成擋住。
4. `_restockMarkState()`（9900）：只寫結果狀態，沒有區分是哪一次開啟。
5. `_restockTrackOpen()`（10149）：`continue` 時沿用 `restock_open_<店>_<rt>` 的 `k` 作為 `open_key`。即使畫面能打開，本次開啟也會帶前一次的 `open_key`，後端 `recordOpen()` 以 `(store, batch, open_key)` 去重 → 本次開啟不記錄。
6. `_restockLiffPrimaryRedirect()`（9827）：一次導向頁不寫任何狀態；若最終頁以 LIFF 登入回呼（`code`＋`liffClientId`）到達，同樣被判為延續。

結論：問題是「前一次已完成」與「本次正在登入」共用同一個範圍，不是某個條件判斷錯；所以修正是補上範圍，而不是改去重條件。

## 3. 修正：如何區分前一次與本次

| 位置（本輪行號） | 內容 |
|---|---|
| `let _restockAttemptId`、`_restockBeginAttempt()`（9912–9921） | 新的一次明確開啟建立 `a`（`_rtUuid()`，32 字元隨機），把同一筆紀錄改寫為 `{k, at, st:"pending", a}`。前一次的 `shown`／`displayed`／`cancelled` 因此只屬於前一次 |
| `_restockInheritAttempt()`（9922） | 延續頁承接紀錄中的 `a`（同 `k`、30 分鐘內）；沒有 `a` 的舊紀錄 → 沿用舊規則 |
| `_initRestockDeepLink()`（10081–10093） | navigate → 新 attempt；continue／reload／back_forward → 承接；登入接續（`resumed`）→ 承接接續資料中的 `a`；延續頁但完全找不到本通知紀錄 → 視為本次開始 |
| `_restockAlreadyOpened()`（未改） | 規則不變：重新整理／返回 → `shown`／`displayed`／`cancelled` 不再開；登入返回 → 只有 `shown` 不再開。`pending` 不擋任何延續。因為紀錄現在屬於本次，「本次已顯示後的重複登入回呼、重新整理」仍被擋住 |
| `_restockMarkState()`（9927） | 寫入時帶 `a`；同一次開啟內的優先順序 `shown > cancelled > displayed > pending`（不降級）；紀錄屬於另一次開啟時不沿用其狀態 |
| `_restockListPendingSet()`（9971） | 清單內「LINE 登入」的接續資料帶 `a`，返回後承接同一次 |
| `_restockTrackOpen()`（10190） | `open_key` 以 attempt 為範圍：有 `a` → 同一次沿用同一個識別（首次為 `a` 本身），新的一次一定是新識別；沒有 `a` 的舊延續頁沿用舊規則。開啟紀錄 `restock_open_<店>_<rt>` 帶 `a` |
| `_restockLiffPrimaryRedirect()`（9827） | 一次導向頁先建立本次 attempt，最終頁即使以 LIFF 登入回呼到達也承接本次 |

### 3.1 同一操作範圍

- **完成**：`_restockListShown()` → `st:"shown"`＋同一 `a`；開啟成效以同一 `a` 的 `open_key` 送出（成功顯示有效本人資料後才記錄，定義不變）。
- **登入入口**（未登入看到清單）→ `displayed`；**取消**（關閉清單、關閉通知入口、等待中自行開清單）→ `cancelled`；都帶本次 `a`。
- **等待**（還原、Gate、商品對照、登入視窗）→ `pending`，不擋必要接續。
- **登入接續**：登入返回網址仍帶參數 → 承接紀錄 `a`；網址已整理 → 承接接續資料 `a`。
- **身分**：換會員／登出時意圖失效、追蹤擁有者隔離等既有防護未改；A9 實測：再點後以 B 登入，只顯示 B 的登記，本次開啟以新 `open_key` 歸屬 B，未沿用 A 的識別或歸因。
- 通知歸因與會員身分仍只由後端驗證的 `member_session` 決定；`a` 不是身分，也不送往第三方 Analytics。

### 3.2 狀態格式與相容

| 紀錄 | 格式 | 本輪讀取 | 回退後基準讀取 |
|---|---|---|---|
| 舊格式 | `{k, at}` | 視為前一次 `shown`；同一次延續不重開；新的一次點擊建立 attempt 後正常接續（A6） | — |
| 上一輪格式 | `{k, at, st}` | 同上（依 `st`） | 照舊 |
| 本輪格式 | `{k, at, st, a}`，`st` 可為 `pending` | — | 忽略 `a`；`pending` 不是 `shown`，登入返回照常開清單 |
| 登入接續資料 | `restock_list_pending_<店>` 增加選用 `a`（TTL 沿用 10 分鐘） | 承接 | 忽略 `a` |
| 開啟識別 | `restock_open_<店>_<rt>` 增加選用 `a` | 只沿用同一 `a` 的 `k` | 照舊沿用 `k` |

店別隔離：所有鍵都含店別（A7 以另一店別鍵放入相同 `k` 的 `shown` 紀錄，不影響本店）。期限：承接 30 分鐘（與既有去重期限相同）。回退限制見 `03_OPS_ROLLBACK_GUIDE.md` 第 4 節。

## 4. 新驗收（`scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-reopen-login-attempt-fix.js`）

模擬邊界：LINE 登入以測試替身（假 LIFF SDK 實際載入；按登入只記錄返回網址，由測試帶回並放入測試簽發的會員工作階段）；LIFF 較慢以替身延遲；fixture 案例在名稱標示；LINE Pay 未啟用。**不是真機驗收。** 核心案例都先以正式流程完成第一次開啟、產生真實紀錄後才開始第二次。開啟成效以資料庫 `restock_notify_clicks`（後端去重後）核對。

| 項目 | 分類 | 內容 | 基準（全新解壓） | 候選版（全新解壓） |
|---|---|---|---|---|
| A1 | N | 同一通知已開過，30 分鐘內明確再點、需進站 LINE 登入、返回仍帶通知參數（continue）：本次正常開清單；後端以本次新的 open_key 記錄 1 次（共 2 次、識別不同、歸屬本人）；登入回呼重複到達與重新整理不重複開窗、不重複計數；無瀏覽／加購／訂單 | ✗ | ✓ |
| A2 | N | 同上且 LIFF 初始化較慢（替身延遲 9 秒）：登入返回後正常接續開清單，本次開啟記錄 1 次 | ✗ | ✓ |
| A9 | N | 同一分頁 U 已開過、再點時改以另一位會員 V 登入：只顯示 V 的登記（1 份），本次開啟以新 open_key 歸屬 V，不沿用 U 的開啟識別或歸因 | ✗ | ✓ |
| A3 | G | 同一通知已開過、新一次點擊不需登入：正常新開啟，後端記錄第 2 次（新識別） | ✓ | ✓ |
| A4 | G | 沒有舊紀錄：第一次點通知 → 進站登入 → 返回正常開清單、記錄 1 次；登入回呼重複到達不重複開窗、不重複計數 | ✓ | ✓ |
| A5 | G | 前一次為 displayed 或 cancelled，顧客明確再點並登入：正常開始新一次操作、開清單、記錄 1 次 | ✓ | ✓ |
| A6 | N | （fixture：舊格式 {k,at}）升級後：明確再點＋登入返回正常開清單、記錄 1 次；同一次開啟的重新整理仍沿用舊紀錄不重開 | ✗ | ✓ |
| A7 | G | 不同通知批次（同商品）＋另一店別鍵已有相同 k 的紀錄（fixture）：互不阻擋，各記錄 1 次 | ✓ | ✓ |
| A8 | G | 普通點餐網址（本人有登記、已登入）：不自行跳出通知清單 | ✓ | ✓ |
| BZ | G | 前台沒有 JavaScript 錯誤（外部主機皆被攔截：無） | ✓ | ✓ |
| Z1 | G | 外部呼叫：真實 LINE／LINE Pay／Sandbox 0 次 | ✓ | ✓ |

結果：全新解壓基準 7 通過／4 失敗（失敗恰為 4 個 N；7 個 G 全過）；全新解壓候選版 11／0。截圖：`screenshots/`（`baseline_` 開頭為基準）。

需求表格中其他案例由既有驗收涵蓋並已在候選版重跑：本次等待中主動關閉或自行開清單（上一輪 34 項 R7、R8）、等待中登出或換會員（R8、C6）、登入略過（R3、A5）、商品對照失敗與本人資料逾時（R9、R9f）、清單不產生瀏覽／加購（R1、R1b；本輪 A1 另核對無瀏覽、加購、訂單）。

## 5. 保留的介面與業務成果

上一輪 34 項驗收（數字顯示、鈴鐺、詳情、一起加入、通知流程）在候選版 34／0；前輪 22 項（日期意圖、額度）、27 項、26 項全過；共用詳情元件未修改。本輪沒有修改任何既有測試或斷言。

## 6. 升級／回退

**本輪**（`…restock-reopen-login-attempt-upgrade-rollback.js`；同一資料庫、同一埠、同一分頁；全新解壓基準）：

| 步驟 | 結果 |
|---|---|
| U0 基準 | 現金訂單、登記；購物車 `{991:2, 992:1}`；第一次開啟 `st:shown`（無 `a`）；登出後再點＋登入返回 → 清單未開、開啟仍 1 筆（缺口） |
| U1 修正版 | 結構與業務資料不變；舊紀錄同一次延續不重開；再點＋登入返回開清單、`shown` 與 `pending` 同一 `a`、後端新增 1 筆（新 `open_key`）；重新整理不重開；再一次點擊停在登入視窗時為 `pending`（新 `a`） |
| U2 回退基準 | 結構與資料不變；基準讀取 `pending`＋`a` 的紀錄，登入返回照常開清單、無頁面錯誤；但基準在延續頁沿用前一次 `open_key`，這次開啟被後端去重（**回退限制**）；之後再點＋登入又只剩點餐頁（缺口恢復） |
| U3 再升級 | 結構與資料仍與最初相同；再點＋登入返回開清單、後端新增 1 筆（3 筆識別皆不同）；同一登入回呼重複到達不重開、不重複計數 |

每一步購物車商品、份數、日期、方式都不變；訂單、付款、登記、通知、retry 相關資料表無遺失或重複（通知開啟紀錄依規則增加，另行核對）。結果 6／0。
**上一輪**（`…restock-entry-card-detail-ui-upgrade-rollback.js`，以上一輪基準為 OLD、本輪候選版為 NEW）：6／0。

## 7. 回歸

清單：上一輪的 93 個套件（前一輪所用 87 個既有套件＋前三輪驗收與升級回退）＋上一輪 34 項驗收與其升級回退，共 95 個。全新解壓基準＋本輪相同測試檔 vs 全新解壓候選版，同時、同一時段執行（18:31–20:05）；兩邊只有 `public/line-order.html` 不同。比對結束碼、✅／❌ 行數與每個失敗名稱。

| 結果 | 數量 |
|---|---|
| 兩版逐支相同（含失敗名稱） | **95** |
| 兩版皆全過 | 58 |
| 兩版相同的既有失敗／既有輸出 | 21 |
| 未執行（需要 `*_OLD_ROOT`／`*_NEW_ROOT` 歷史版本根目錄，兩版相同，不算通過） | 16 |
| 候選版較差 | **0** |

兩版相同的既有失敗／既有輸出：
- `smoke-r54-4-mbv2-hf1-c6-2-payment-return-cart-flow-analytics-fix.js`：結束碼 1，✅ 37／❌ 6
- `smoke-r54-4-mbv2-hf1-c6-1-pause-claim-release-upgrade-rollback.js`：結束碼 1，✅ 0／❌ 1
- `smoke-r54-4-mbv2-hf1-c6-1-upgrade-rollback.js`：結束碼 1，✅ 0／❌ 1
- `smoke-r54-4-mbv2-hf1-c5-restock-conversion.js`：結束碼 1，✅ 38／❌ 4
- `smoke-r54-4-mbv2-hf1-c3-sale-status-demand.js`：結束碼 1，✅ 328／❌ 4
- `smoke-r48-popup-order-ui-browser.js`：結束碼 1，✅ 0／❌ 0
- `static-audit-r48-popup-order-ui.js`：結束碼 1，✅ 0／❌ 0
- `smoke-h1-4-12-popup-real-browser.js`：結束碼 1，✅ 1／❌ 0
- `smoke-h1-4-11-line-order-page-mode.js`：結束碼 0，✅ 1／❌ 1
- `smoke-h1-4-11-1-fixes.js`：結束碼 0，✅ 1／❌ 1
- `smoke-h1-4-11-2-fixes.js`：結束碼 0，✅ 1／❌ 1
- `smoke-h1-4-11-4-product-mode-visibility.js`：結束碼 0，✅ 1／❌ 1
- `smoke-h1-4-11-4-1-both-disabled-product-filter.js`：結束碼 0，✅ 1／❌ 1
- `smoke-cart-delivery-live-refresh.js`：結束碼 1，✅ 0／❌ 0
- `smoke-hotfix26-f2.js`：結束碼 1，✅ 22／❌ 3
- `static-audit-g1-6-ga4-h1-4-5.js`：結束碼 0，✅ 41／❌ 1
- `static-audit-g1-6-ga4-h1-4-6.js`：結束碼 1，✅ 70／❌ 4
- `static-audit-g1-6-ga4-h1-4-7.js`：結束碼 1，✅ 37／❌ 5
- `run-g1-6-ga4-h1-4-4-view-item-runtime.js`：結束碼 1，✅ 0／❌ 0
- `run-g1-6-ga4-h1-4-5-exposure-runtime.js`：結束碼 0，✅ 32／❌ 1
- `run-g1-6-ga4-h1-4-6-runtime.js`：結束碼 0，✅ 38／❌ 1

說明：
- `smoke-r54-4-mbv2-hf1-c6-2-payment-return-cart-flow-analytics-fix.js`：與上一輪（44／0）不同，但兩版相同。腳本預設把測試時鐘設為「今天 10:30」；本次在 18:40 左右執行時 B4～B6、B7、B10、B11 失敗（例如出現「最早可選 11:00」）。同條件成對重跑：時鐘 10:30（預設）兩版 37／6、時鐘 14:00 兩版 37／6、時鐘＝真實時間（`C4_CLOCK_OFFSET_MS=0`，約 20:20）兩版 **44／0**。屬時鐘相依、兩版一致，與本輪修改無關；紀錄見 `01_TEST_RESULTS.json`。
- `c3-sale-status-demand` O1／O6／O9、`c5-restock-conversion` 4 項：上一輪已記錄的執行時段相依失敗。
- `smoke-h1-4-11*`、`static-audit-g1-6-ga4-h1-4-5`、`run-g1-6-ga4-h1-4-5/6`：結束碼 0，❌ 計數來自摘要列文字；其餘為既有靜態比對或腳本錯誤（`c6-1-restock-list-ui-timing-fix` 為既有 Response has been disposed）。
- `c6-1-pause-claim-release-upgrade-rollback`、`c6-1-upgrade-rollback`：需要歷史根目錄（以「❌ 需要 …」結束），實際未執行。

未執行清單：
- `smoke-r54-4-mbv2-hf1-c6-2-first-login-async-scope-upgrade-rollback.js`
- `smoke-r54-4-mbv2-hf1-c6-2-payment-auth-conversion-async-scope-upgrade-rollback.js`
- `smoke-r54-4-mbv2-hf1-c6-2-payment-return-cart-flow-analytics-upgrade-rollback.js`
- `smoke-r54-4-mbv2-hf1-c6-2-upgrade-rollback.js`
- `smoke-r54-4-mbv2-hf1-c6-2-durable-recovery-upgrade-rollback.js`
- `smoke-r54-4-mbv2-hf1-c6-2-state-edge-upgrade-rollback.js`
- `smoke-r54-4-mbv2-hf1-c6-2-legacy-review-scan-upgrade-rollback.js`
- `smoke-r54-4-mbv2-hf1-c6-upgrade-rollback.js`
- `smoke-r54-4-mbv2-hf1-c5-3-upgrade.js`
- `smoke-r54-4-mbv2-hf1-c5-4-2-payment-guard-upgrade-rollback.js`
- `smoke-r54-4-mbv2-hf1-c5-4-2-upgrade-rollback.js`
- `smoke-r54-4-mbv2-hf1-c5-4-upgrade-rollback.js`
- `smoke-r54-4-mbv2-hf1-c6-2-restock-link-demand-list-defer-fulfillment-upgrade-rollback.js`
- `smoke-r54-4-mbv2-hf1-c6-2-restock-date-intent-lifecycle-upgrade-rollback.js`
- `smoke-r54-4-mbv2-hf1-c6-2-cart-date-intent-quota-context-upgrade-rollback.js`
- `smoke-r54-4-mbv2-hf1-c6-2-restock-entry-card-detail-ui-upgrade-rollback.js`

指定驗收（全新解壓候選版）：上一輪 34 項 34／0；前輪 22 項 22／0、27 項 27／0、26 項 26／0。升級回退：本輪 6／0、上一輪 6／0。空資料庫啟動：候選版與基準皆健康檢查 200、點餐頁 200、246 個物件、結構雜湊 `a8fe3e31656f91ff`。

## 8. 修改檔案

| 檔案 | 類型 | 基準 SHA-256 | 本輪 SHA-256 |
|---|---|---|---|
| `public/line-order.html` | 產品 | `e277d1ecf1ea8e681f34abb6008014f08aeb034b2e11a4c94e172f3508cda502` | `142fed9a4da17baf7d04e1051ba7eeb40e4091027c0e65eef609eec2ae6d0384` |
| `scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-reopen-login-attempt-fix.js` | 新測試 | — | — |
| `scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-reopen-login-attempt-upgrade-rollback.js` | 新測試 | — | — |

其餘檔案（含 `server.js`、`routes/`、`utils/`、`public/js/product-detail-modal.js`、`line-member-gate.js`）與基準逐位元組相同。

## 9. 未測或不適用

- 真機（LINE App）、真實 LINE 通知、真實 LINE Pay／Sandbox、正式環境：**未進行**。
- LINE App 是否在再次點擊時沿用同一分頁 sessionStorage：無法在本環境驗證；修正對兩種情況都成立（新分頁沒有紀錄、同分頁有前一次紀錄）。
- LIFF 一次導向頁 → 最終頁以 `code`＋`liffClientId` 到達的路徑：程式已處理（一次導向頁建立 attempt），但本環境的 LIFF 替身不會產生真實的一次／二次導向，**未以瀏覽器實測**。
- 需要歷史版本根目錄的舊升級／回退腳本：未執行，不算通過（第 7 節列出）。

## 10. 真機驗收步驟

見 `03_OPS_ROLLBACK_GUIDE.md` 第 5 節。

## 11. 套件

- 組成：全新解壓基準 → 覆蓋 `public/line-order.html` → 加入 2 支新腳本 → 加入本文件資料夾 `docs/R54_4_MBV2_HF1_C6_2_RESTOCK_REOPEN_LOGIN_ATTEMPT_FIX/`。
- 候選版（只含程式與測試）全新解壓後執行所有驗收、升級回退與成對回歸；最終 ZIP 只多文件資料夾，全新解壓後逐位元組核對產品與測試檔。
- 排除：`.env`（保留 `.env.example`）、資料庫、`node_modules`、`.git`、上傳資料、log、測試暫存、憑證。
- `02_FILE_MANIFEST.json` 不列 00／01／02 三份自我參照；ZIP 自身數值記錄在套件外同名報告附錄。

## 12. 結論

同一通知「前一次已完成」與「本次正在登入」現在以 attempt 識別分開；登入返回、取消、完成與開啟成效都在本次範圍內，既有去重與身分防護保留。**尚未部署，尚未完成真機與真實付款驗收**，停在交付審核。
