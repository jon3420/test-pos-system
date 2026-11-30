# R54.4／MBV2-HF1-C6.2 補貨通知回呼摘要等待期間的開啟意圖生命週期補修 — 最終報告

命名：`R54_4_MBV2_HF1_C6_2_RESTOCK_CALLBACK_DIGEST_INTENT_LIFECYCLE_FIX`
狀態：**停在交付審核。未部署；尚未真機驗收；未做真實 LINE 登入；未發送真實 LINE 通知；未呼叫真實 LINE Pay／Sandbox；未操作正式資料；未進行 C6.3。**

## 0. 摘要

- **問題（上一輪新增等待造成的回歸）**：上一輪在 `_initRestockDeepLink()` 加入「等待回呼摘要（最多 1.5 秒）」，但本次開啟意圖 `_restockOpenIntent` 與開始時的會員要等摘要之後才建立。等待期間顧客開／關清單、登出或換會員都取消不到；摘要完成後舊通知仍會開清單並記錄。
- **修正**：在第一個非同步等待（摘要）**之前**建立可取消範圍，記下開始時的會員；意圖存續期間觀察每一次會員變動（含 A→B→A）；每個等待結束後先確認仍有效；等待中被顧客取消的紀錄，只寫給「這一次」自己的 attempt。
- **驗收**：本輪新驗收 17 項（N 6、G 11）——基準 11／6（失敗恰為 6 個 N），修正版 17／0。上一輪 29 項、前一輪 41 項：兩版皆通過。升級／回退 6／0。受影響回歸 40 支成對執行，兩版相同（1 支測試工具在並行負載下不穩定，見 5.4）。**未改寫任何既有業務斷言。**
- **修改**：只改 `public/line-order.html`。後端、詳情元件、資料表、環境變數、瀏覽器儲存鍵與格式：無變更。
- 本機重現以「刻意延遲摘要」完成；**尚未確認真機發生頻率，不是使用者手機漏開的已證實原因。**

## 1. 基準核對

本輪沒有重新上傳基準 ZIP；使用上一輪交付、保存在工作區的同一檔案，並逐項核對：

| 項目 | 指定 | 實際 |
|---|---|---|
| SHA-256 | `c299c5a6…5769ab7b` | 相同 |
| 大小 | 38,223,214 bytes | 相同 |
| 檔案數／ZIP 項目數 | 1,476／1,563 | 相同 |
| Manifest | 1,473＋3 份自我參照 | 1,473 筆大小與 SHA-256 全部相符；無不安全路徑、符號連結、`.env`、資料庫、`node_modules`、log、`uploads` |

已重讀上一輪四份交付文件；上一輪兩項修正（保留編輯目標份數、缺少／空白 `state` 的回呼去重）本輪保留不動，上一輪 29 項驗收兩版皆 29／0。

## 2. 基準重現（全新解壓基準，本輪新驗收）

做法：Web Crypto 邊界的摘要先暫停 → 確認頁面已進入摘要等待（`digest` 等待中且 `_restockDeepLinkDone===true`；基準此時 `_restockOpenIntent` 不存在）→ 實際介面操作 → 放行摘要 → 放行商品對照。

| 案例 | 基準實際 |
|---|---|
| DI1 頁首開清單 → ✕ 關閉 | 舊通知**重新打開**清單、本次通知置頂；去重紀錄 `shown`；記錄 1 次開啟 |
| DI2 A → B | 替 **B** 開清單並記錄 1 次（B 不是點通知的人） |
| DI3 A → 登出 | 改以匿名開清單、顯示登入入口（紀錄 `displayed`） |
| DI4 A → B → A | 因結束時又是 A，原操作「恢復」，開清單並替 A 記錄 1 次 |
| DI6 取消後摘要逾時 | 同 DI1，重新打開並記錄 |
| DI12 取消後重新整理 | 去重紀錄為 `shown`（不是本次的 `cancelled`），且已記 1 次 |

截圖：`screenshots/baseline_di1_closed_reopened.png`（基準：關閉後被重新打開）、`screenshots/di1_closed_not_reopened.png`（修正版）。

## 3. 修正（`public/line-order.html`）

### 3.1 新的順序

```
_initRestockDeepLink()
  1. 建立 it（gen、ms0＝開始時會員、lastMs、attemptSet:false），設為 _restockOpenIntent；開始觀察會員
  2. [liff.state] 等待回呼摘要（wait_digest，最多 1.5 秒）→ 判斷導覽種類
       └ 已失效 → 若是顧客取消：確定「本次」attempt 後記 cancelled（cancel_recorded）；結束
  3. 無效連結／同一次早已顯示 → it.done；結束
  4. 確定 attempt（settleAttempt：新開啟／承接一次導向／登入返回）→ 再確認仍有效
  5. 身分與購物車還原 → 確認
  6. 顯示「正在開啟…」、開始商品對照
  7. SDK 導向觀察、會員 Gate → 確認
  8. 商品對照 → 確認 → 本人資料 → 確認 → 開清單；本人清單以有效資料實際顯示後才記 shown 與開啟
```

第 5 步以後沿用既有程式（每個等待後原本就有 `dead()` 檢查），本輪讓同一個意圖從第 1 步就存在。

### 3.2 取消來源（既有入口，現在在摘要等待期間也有效）

| 來源 | 處理 |
|---|---|
| 顧客自行從頁首開清單（`manual_open`） | 意圖取消；清單維持一般清單，不置頂、不記錄 |
| 顧客關閉清單（`closed`） | 意圖取消；不重開、不顯示舊入口 |
| 已登入會員登出或換會員（`identity`） | 意圖取消；不記取消紀錄（不替另一位會員做決定） |
| 頁面離開（`_pageLeaving`） | 失效；交給新頁面 |
| 較新的通知 | 新通知是新的頁面載入；舊頁離開即失效（DI11） |

### 3.3 會員變動：觀察每一次改變，不只比對結束時的值

- `_restockObserveMember(it)`：意圖存續期間每 100 毫秒、每次有效性檢查、以及其他分頁的 `storage` 事件時，比對目前會員與上次觀察值。
- 已辨識為會員後，**任何**改變都標記 `memberChanged` → 失效；之後切回原會員也不會恢復（DI4）。
- 尚未辨識（匿名）→ 第一次辨識為會員屬於同一次開啟（DI7）。
- 限制：同一頁內 100 毫秒內完成的 A→B→A 可能觀察不到；實際的 LINE 登入切換需要導覽與網路往返，遠超過這個間隔。

### 3.4 取消與 attempt 歸屬

- `_restockIntentCancel()`：若本次 attempt 已確定，照舊記 `cancelled`；若尚未確定（摘要等待中），只標記 `pendingCancelMark`，不借用分頁裡上一次的 attempt。
- 摘要等待結束後（`finishEarlyCancel`）：依「新開啟／承接」規則確定本次 attempt，再寫 `cancelled`；若同一次早已顯示，沿用原紀錄不改。
- 結果：重新整理、返回不會再自動開啟（DI12、升級回退 U1），之後不同的新回呼仍可開啟並計 1 次（DI6b、U3）。
- 舊回應晚到時，不寫 `shown`、不記開啟、不改其他操作的 context、attempt 或 `open_key`；只移除自己顯示的「正在開啟…」提示。

## 4. 修改檔案

| 檔案 | 範圍 |
|---|---|
| `public/line-order.html` | `_initRestockDeepLink`（意圖提前建立、`settleAttempt`、`finishEarlyCancel`、`wait_digest` 與 `cancelled_during_digest`／`cancel_recorded` 診斷）、`_restockIntentCancel`（取消紀錄歸屬）、新增 `_restockObserveMember`／`_restockWatchMember`、`_restockIntentAlive`（以觀察到的變動判斷） |
| `scripts/smoke-…-restock-callback-digest-intent-lifecycle-fix.js` | 新驗收 17 項 |
| `scripts/smoke-…-restock-callback-digest-intent-lifecycle-upgrade-rollback.js` | 升級／回退 6 項 |

## 5. 驗收

### 5.1 本輪新驗收（同一腳本：基準 11／6，修正版 17／0）

| 項目 | 分類 | 內容 | 基準 | 修正版 |
|---|---|---|---|---|
| DI1 | N | 等待中開清單 → 關閉 → 放行：不重開、無舊入口、非 shown、不記錄 | ✗ | ✓ |
| DI1b | G | 購物車、取餐方式、日期意圖、本人登記不變 | ✓ | ✓ |
| DI2 | N | A → B：不開、不寫 shown、A 與 B 都不記錄 | ✗ | ✓ |
| DI2b | G | 之後 B 自行開清單正常（一般清單、不計通知開啟） | ✓ | ✓ |
| DI3 | N | A → 登出：不開、不記錄 | ✗ | ✓ |
| DI4 | N | A → B → A：不因切回而恢復 | ✗ | ✓ |
| DI5 | G | 等待中開清單不關：不搶畫面、不補記 | ✓ | ✓ |
| DI6 | N | 取消後摘要逾時：不重開、不記錄 | ✗ | ✓ |
| DI6b | G | 取消後，新的通知回呼仍開啟並記 1 次 | ✓ | ✓ |
| DI7 | G | 初始匿名 → 等待中首次辨識：正常接續、記 1 次 | ✓ | ✓ |
| DI8／DI9／DI10 | G | 摘要正常完成／被拒絕（退回 FNV，`cbid_f2`）／逾時（`cbid_none`）：照常開啟、記 1 次 | ✓ | ✓ |
| DI11 | G | 舊摘要未完成即改開新通知：只記新批次 1 次，去重紀錄屬於新操作 | ✓ | ✓ |
| DI12 | N | 等待中取消 → 紀錄為本次的 `cancelled`（有本次 attempt）；重新整理不重開不記錄 | ✗ | ✓ |
| BZ、Z1 | G | 無 JS 錯誤；真實 LINE／LINE Pay／Sandbox 0 次 | ✓ | ✓ |

分類調整（依「基準也通過不得列為缺口」）：DI5 原列 N，基準本來就把已開啟的一般清單延後為入口、不搶畫面，因此改為 G；DI2b 原寫法在基準因 DI2 已誤記而連帶失敗，改為量測 B 在手動開清單前後的差額。兩次調整都沒有放寬判定條件。

規格要求的「缺少、空白及正常 state 的首次開啟、不同回呼與重複回呼」與「重新整理、返回及一次導向承接」由上一輪 29 項驗收（EB1–EB5）完整重跑涵蓋；「一次導向、回呼、最終頁只算一次」另由前一輪 41 項（B2、B3c、B3d）涵蓋。

模擬範圍：Web Crypto 邊界以 init script 包住 `crypto.subtle.digest`（可控制放行／拒絕／不放行）；商品對照以路由暫停後放行；會員切換以直接寫入會員工作階段模擬（同一頁不觸發 `storage` 事件，由 100 毫秒觀察偵測）；LINE SDK 替身（回呼頁不導向）。開／關清單走實際按鈕。未替換任何待測函式。

### 5.2 上一輪與前一輪驗收

| 腳本 | 基準 | 修正版 | 最終解壓版 |
|---|---|---|---|
| 上一輪 29 項（編輯目標份數、回呼去重） | 29／0 | 29／0 | 見第 7 節 |
| 前一輪 41 項（總份數同步、LIFF 接續） | 41／0 | 41／0 | 見第 7 節 |

### 5.3 升級／回退（同一資料庫、同一瀏覽器來源、同一分頁，真實停機／啟動）

| 步驟 | 結果 |
|---|---|
| U0 基準 | 摘要等待中開清單再關閉 → 舊通知重開並記錄 1 次（缺口） |
| U1 修正版 | 同情境不重開、不記錄（紀錄 `cancelled`）；重新整理不重開；結構與業務資料不變；購物車不變 |
| U2 回退 | 修正版已取消的那次，基準重新整理也不重開不記錄；但同情境在基準再發生時又會重開並記錄（缺口恢復） |
| U3 再升級 | 同情境不重開不記錄；新的通知回呼正常開啟並記 1 次；3→4 確認後購物車 4（不是 6／7），歸因加購數量為差額 1 |

6／0。U0 前後 `orders` 表的差異是基準本身啟動時的既有正規化（前幾輪已記錄），已在快照前吸收。

### 5.4 受影響回歸（成對執行，10:55–12:30 台北）

選擇範圍：通知接續、取消、會員隔離、首次登入、回呼去重與非同步操作範圍相關套件，加上數量／日期意圖與結算，以及 25 支靜態稽核。

| 套件 | 基準 | 修正版 |
|---|---|---|
| restock-reopen-login-attempt-fix | 11／0 | 11／0 |
| restock-entry-card-detail-ui-fix | 34／0 | 34／0 |
| restock-link-demand-list-defer-fulfillment-fix | 26／0 | 26／0 |
| restock-date-intent-lifecycle-fix | 27／0 | 27／0 |
| first-login-async-scope-fix | 16／0 | 16／0 |
| payment-auth-conversion-async-scope-fix | 50／0 | 50／0 |
| c4-5-restock-link | 42／0 | 42／0 |
| c5-restock-conversion | 42／0 | 42／0 |
| restock-bundle-mine-refresh-reconfirm-fix | 18／0 | 18／0 |
| restock-bundle-live-snapshot-reconfirm-fix | 18／0 | 18／0 |
| c6-1-restock-list-auto-toggle-ui | 40／0 | 40／0 |
| cart-date-intent-quota-context-fix | 22／0 | 22／0 |
| demand-cart-order-settlement | 44／0 | 44／0 |
| hotfix25 | 26／0 | 26／0 |
| restock-detail-notify-qty-capsule-bundle-fix | 見下 | 見下 |
| 靜態稽核 25 支 | 逐行輸出相同 | `r48-popup-order-ui` 只差凍結雜湊數值（兩版同為 FAIL，既有） |

`restock-detail-notify-qty-capsule-bundle-fix` 在兩個瀏覽器同時執行（2 CPU）時不穩定：上一輪第一次基準 15／11、重跑兩版 26／0；本輪第一次基準 15／11、修正版 26／0，重跑則基準 26／0、修正版 15／11。失敗都是 B5 例外後連鎖逾時（約 663–667 秒），兩側都發生過。單獨執行修正版 2 次皆 26／0。判定為測試工具在並行負載下不穩定，不是產品差異；建議審核時單獨執行此支。

**既有業務斷言異動：無。**

## 6. 未測與已知限制

- 真機（LINE App 內建瀏覽器）、真實 LINE SDK／登入／通知、真實 Web Crypto 在 LINE WebView 的實際耗時、真實 LINE Pay／Sandbox、正式環境：**未進行**。
- 摘要等待通常不到 1 毫秒；本輪問題以刻意延遲重現，真機發生頻率未知。
- 同一頁內 100 毫秒內完成的 A→B→A 可能觀察不到（見 3.3）。
- 回退限制：回退後本輪缺口恢復（見 5.3 U2、OPS 指引）。

## 7. 最終套件

見交付版 `FINAL_REPORT.md` 第 7 節（套件內此文件為打包時快照，不含自身 ZIP 的雜湊）。

## 8. 手機 LINE 驗收步驟（部署測試環境後）

1. 點補貨通知 → 自動打開「我的補貨登記」，本次通知置頂。（確認正常流程不受影響）
2. 再點一次同一則通知，畫面一出現就立刻按頁首「我的補貨登記」，再按 ✕ 關閉 → 之後不應自己又打開清單。
3. 已登入會員點通知後立刻在 LINE 切換帳號或登出 → 不應替另一個身分打開清單。
4. 有異常時：同一支手機開 `https://liff.line.me/<LIFF ID>?store_id=store_001&restock_diag=1` 並複製診斷碼回傳（看是否出現 `wait_digest`、`cancelled_during_digest`、`cancel_recorded`）。
