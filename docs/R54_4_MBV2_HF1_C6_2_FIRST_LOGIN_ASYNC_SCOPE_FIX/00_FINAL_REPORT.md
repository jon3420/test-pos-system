# R54.4／MBV2-HF1-C6.2 首次登入非同步操作防護補修 — 最終報告

> 本輪只在隔離測試環境作業：沒有部署、沒有操作正式資料、沒有開啟正式通知，沒有發出任何真實 LINE／LINE Pay／Sandbox 請求（新驗收 Z1：真實呼叫 0），沒有讀取正式憑證、沒有更換 `JWT_SECRET`，也沒有進行 C6.3。
> **沒有真機與真實付款驗收，不能視為已完成上線驗證**（第 10 節）。

## 1. 結論摘要

- 共用根因：`_c62MemObserve()` 第一次看到某個會員儲存鍵時，只記下目前值就返回、不遞增身分版本。原先沒有會員鍵的裝置在等待期間首次登入，版本仍為 0，舊操作被判為有效。
- 修正：兩個顧客頁的同一段身分觀察程式，把「頁面啟動時的初始化快照」與「之後的變更」分開；從未見過的鍵，上次值一律視為未登入，因此首次登入必定遞增。只改這兩個檔案（各 +9／−3 行）。
- 新驗收（同一份腳本、同一組斷言）：修正版 **16／0**；基準 9／7——標 N 的 7 項在基準全部以實際行為失敗（加入 5 份、導向付款頁、寫入過時結果），沒有例外或函式不存在；標 G 的 9 項兩版都通過。
- 三個主要入口（全新儲存空間、完全沒有會員鍵）：

| 入口 | 基準（等待期間首次登入後，舊回應） | 修正版 |
|---|---|---|
| 商品詳情加入 5 份（手動選量） | 加入 5 份、加購事件 5 筆 | 加入 0、事件 0、不顯示成功；新身分重開詳情可正常加入 5 份 |
| 一般點餐重新付款（匿名、持有本人憑證） | 導向舊訂單付款頁 | 不導向、不改畫面、不觸發過時查詢；付款嘗試保留（requested），不補送；重新進入可再付款 |
| 宅配重新付款 | 導向舊訂單付款頁 | 不導向；付款嘗試保留，不補送、不 Confirm |

- 上一輪四類補修新驗收 50 項、前一輪 44 項、87 個套件成對回歸、同一資料庫升級／回退：見第 6～8 節。
- 沒有資料庫變更：空資料庫兩版都是 246 個物件、結構雜湊 `a8fe3e31656f91ff`。

## 2. 基準核對

| 項目 | 預期 | 實測 |
|---|---|---|
| 檔名 | `P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_PAYMENT_AUTH_CONVERSION_ASYNC_SCOPE_FIX_APP_ROOT.zip` | 附件沒有 ZIP；使用工作區上一輪交付的同名檔，以下全部相符 |
| SHA-256 | `d602e0cd…117c` | `d602e0cde4b43d1f9186170934165bfc8fcf096c10e7273dabcb67bbd977117c` |
| 大小 | 16,428,002 | 16,428,002 |
| 檔案數／ZIP 項目數 | 1,160／1,226 | 1,160／1,226 |
| ZIP 安全路徑 | — | 無絕對路徑、無 `..`、無反斜線 |
| Manifest | 1,157＋3 份自我參照 | 1,157 筆逐筆大小與 SHA-256 相符；未列入者恰為 00／01／02 |
| 空資料庫啟動 | — | health 200、顧客頁 200、246 個物件、雜湊 `a8fe3e31656f91ff` |

基準樹只加入本輪新驗收檔案（主腳本、`scripts/lib/r546-browser.js`、升級／回退腳本），產品程式未修改。

## 3. 修正位置與判定方式

**位置**：`public/line-order.html` 與 `public/line-shipping.html` 中同一段（逐字相同）身分觀察程式：

| 函式 | 修改前 | 修改後 |
|---|---|---|
| `_c62MemSeed(k, raw)`（新增） | — | 只在安裝時記下頁面啟動當下已存在的會員資料，不遞增 |
| `_c62MemObserve(k, raw)` | 未見過的鍵：記下值後返回（不遞增） | 未見過的鍵：上次值視為未登入 `''`；與上次值不同就遞增 |
| `_c62InstallMemberEpoch` 初始掃描 | 呼叫 `_c62MemObserve` | 呼叫 `_c62MemSeed` |

Storage 掛勾（`setItem`／`removeItem`／`clear`）、其他分頁 `storage` 事件、`_c62MemEpochNow()` 提交前掃描都沿用 `_c62MemObserve`，因此三條路徑同時修正；兩頁判定一致。

**判定規則**
- 比較的是 `member_session` 字串（沒有鍵、空值、JSON 錯誤、沒有 `member_session` 都視為未登入 `''`）。
- 未登入 → 有效會員：遞增（含啟動時鍵存在但為空值的情況）。
- 啟動時已登入：只建立快照，反覆讀取不遞增（F13：連續三次讀取版本相同）。
- 同一 `member_session` 重新保存（只改到期時間、顯示名稱）：不遞增，合法操作不失效（F13）。
- 未登入 → A → 未登入、A → B → A：經過兩次變更，版本不同，舊操作不會因最後身分相同而恢復資格（F7、F12）。
- 店別：身分版本只是本頁操作防護，不是本人證明；後端仍只接受本店本人憑證或本店相同會員（F14：他店會員 session → 403）。他店會員鍵的變更也會使本頁進行中的操作保守失效。
- 不新增資料表、持久化版本或設定。

**副作用前的範圍確認（沿用上一輪位置，未改動）**：詳情加入在 `onAddToCart` 開始、最新菜單返回後、`addCart()`／`_pdAddQty()`（含加購事件）前；重新付款在回應到達後、解析本文後、導向付款頁前；重新查詢在回應到達後、改寫付款操作區前。

## 4. 舊操作失效後的結果（修正版實測）

| 項目 | 結果 |
|---|---|
| 購物車 | 不加入；已合法加入的內容不動（F1、F5、F6、F9、F10） |
| 加購事件 | 0 筆 |
| 畫面 | 不顯示加入成功；新詳情不被關閉、「確認中」不被舊回應解除（F8）；付款頁不導向；失敗回應不寫入新畫面、不觸發過時查詢（F10） |
| 付款嘗試 | 後端已建立的保留為 requested，不視為撤銷；不自動補送 Request／Confirm；重新進入依伺服器狀態顯示可再付款（F2、F3） |
| 訂單／名額／登記 | 不取消、不釋放、不回復 |
| 資源清理 | 只清理該舊操作自己的在途登記與按鈕 |

## 5. 新驗收（同一份腳本）

腳本：`scripts/smoke-r54-4-mbv2-hf1-c6-2-first-login-async-scope-fix.js`；修正版 **16／0**，基準 9／7。N 項在基準全部以實際行為失敗（無例外）；G 項兩版都通過。

首次登入方式：`setItem`＝頁面內 `localStorage.setItem`；其他分頁＝同一瀏覽器另一分頁寫入，本頁只收到 `storage` 事件；直接指定＝`localStorage[key]=value`（不經 Storage 方法，只能由提交前掃描發現）。受控回應：暫停／放行、502 非 JSON、中斷、headers 已到但 body 未完成（頁內串流）。

| 項目 | 類型 | 修正版 | 基準 |
|---|---|---|---|
| F1 [BR] 商品詳情：全新儲存空間（沒有任何會員鍵）的匿名顧客手動選 5 份、按加入並暫停最新菜單，等待期間以 localStorage.setItem 首次登入 → 舊操作加入 0、加購事件 0、不顯示加入成功；新身分重新開啟可選 5 份並正常加入一次 [N] | N | PASS | FAIL |
| F2 [BR] 一般點餐重新付款：匿名下單者（沒有會員鍵、持有本人憑證）按重新付款並暫停 Request，等待期間首次登入 → 舊成功回應不導向付款頁、不改畫面、不觸發過時查詢；後端付款嘗試保留（requested）、不自動補送 Request 或 Confirm；重新進入依伺服器狀態可再付款 [N] | N | PASS | FAIL |
| F3 [BR] 宅配重新付款：匿名下單者（沒有會員鍵、持有本人憑證）按重新付款並暫停 Request，等待期間首次登入 → 舊成功回應不導向付款頁、不改畫面；後端付款嘗試保留、不自動補送或 Confirm [N] | N | PASS | FAIL |
| F4 [BR] 啟動時會員鍵存在但沒有有效 member_session（空值）→ 等待期間登入：舊操作加入 0、加購事件 0 [G] | G | PASS | PASS |
| F5 [BR] 其他分頁首次登入（本頁只收到 storage 事件）→ 舊操作加入 0、加購事件 0 [N] | N | PASS | FAIL |
| F6 [BR] 首次登入不經 Storage 方法（localStorage[key]=value 直接指定，只能由提交前掃描發現）：詳情舊操作加入 0；一般重新付款舊成功回應不導向 [N] | N | PASS | FAIL |
| F7 [BR] 未登入 → 首次登入 → 登出（回到未登入）：詳情舊操作仍加入 0；一般重新付款舊回應仍不導向 [G] | G | PASS | PASS |
| F8 [BR] 首次登入後開始新操作，舊操作回應先到：不加入、不解除新詳情的「確認中」；新操作回應到達後正常加入 5 份、加購事件合計 5 份 [G] | G | PASS | PASS |
| F9 [BR] 最新菜單 headers 已到、body 未完成時首次登入：有界等待（2.5 秒）結束後舊操作加入 0、加購事件 0；詳情按鈕恢復可用（不自動重送） [N] | N | PASS | FAIL |
| F10 [BR] 首次登入後才到的失敗回應：詳情最新菜單失敗 → 不加入；一般與宅配重新付款 502（非 JSON）→ 不寫到新畫面、不觸發過時查詢、不導向 [N] | N | PASS | FAIL |
| F11 [BR] 沒有身分變更（未登入全程）：延遲最新菜單後正常加入 5 份一次；一般與宅配重新付款延遲成功後各導向付款頁、Request 各 1 次 [G] | G | PASS | PASS |
| F12 [BR] 已登入會員 A 開始操作：換成 B、登出、換 B 再切回 A（同一字串）→ 舊操作都加入 0（既有防護不退化） [G] | G | PASS | PASS |
| F13 [BR] 啟動時已登入：反覆讀取身分版本不變；等待期間同一 member_session 重新保存（只改到期時間與顯示名稱）→ 合法操作照常加入 5 份一次 [G] | G | PASS | PASS |
| F14 [API] 他店的會員 session 不是本店訂單的本人證明（403，金流 0 次） [G] | G | PASS | PASS |
| BZ [BR] 前台沒有 JavaScript 錯誤（外部主機皆被攔截：static.line-scdn.net、example.invalid） [G] | G | PASS | PASS |
| Z1 [G] 外部呼叫：真實 LINE／LINE Pay／Sandbox 0 次；未知 LINE Pay 路徑 0 次 | G | PASS | PASS |

F8 原本標為 N，基準實測已通過（舊操作因關閉詳情就已失效），如實改為 G。

截圖（ZIP 內 `screenshots/`）：`f1_first_login_detail_no_add.png`、`f2_first_login_repay_no_nav.png`、`f3_first_login_ship_no_nav.png`，以及基準同一步驟的 `baseline_*`。

## 6. 上一輪與前一輪驗收

| 驗收 | 修正版 | 基準 | 說明 |
|---|---|---|---|
| 上一輪四類補修 50 項（`smoke-…-payment-auth-conversion-async-scope-fix.js`） | 50／0 | 50／0 | 第一次回歸兩版同樣 48／2（K1、KB1）；原因是測試把情境放在「今天往前 40～51 天」，2026-11-24 起落到共用測試種子固定日期 2026-10-15 的既有訂單。測試前置改為往前 400～411 天（斷言不變）後兩版都 50／0 |
| 前一輪付款返回／加購／分析 44 項 | 44／0 | 44／0 | 回歸清單內（預設時鐘）兩版 44／0；另以 `C4_CLOCK_OFFSET_MS=0` 重跑兩版也 44／0 |

修改的既有測試只有 `scripts/lib/r545-conv.js` 的情境日期（上述理由）；沒有修改或放寬任何斷言。

## 7. 同一資料庫升級／回退

腳本：`scripts/smoke-r54-4-mbv2-hf1-c6-2-first-login-async-scope-upgrade-rollback.js`（舊版＝未修改的本輪基準）：**4／0**。

| 項目 | 結果 |
|---|---|
| U0 [API][BOOT] 基準：通知逐筆 2 筆（retry key）、LINE Pay 付款嘗試 2 筆（已付款 1、確定失敗 1）、快閃付款失敗保留名額 | PASS |
| U1 [BOOT][API][DB] 升級本輪：啟動不改任何既有資料、沒有結構變更；升級前的未付款訂單無證明 403、同一會員可重新付款（新增 1 筆付款嘗試；登記關聯依既有規則回到訂購中、不新增關聯）；剛建立的訂單只有 order_uuid 也 403；分析改用 v2（建立紀錄／有效成立分開）；份數、待辦、游標、訂單、通知與 retry key 不變 | PASS |
| U2 [BOOT][API][DB] 回退基準：本輪建立的付款嘗試可由舊版完成（Confirm 1 次，重複 callback 不重複）、登記已完成 3 只扣一次；新設定鍵保留；舊版照常下單；通知與 retry key 不變、游標只前進不倒退；沒有結構變更；回退基準仍保留付款授權修正（剛建立訂單只有 order_uuid → 403）；回退後首次登入的前端缺口恢復（新驗收基準結果） | PASS |
| U3 [BOOT][RS][DB] 再升級並重啟：付款嘗試、待辦、通知、retry key、游標與回退後完全相同（不重複套用；訂單只多出本步驟新建的一張）；已付款訂單不再提供付款；份數 3 不重複扣減；授權修正恢復（剛建立訂單只有 order_uuid → 403）；結構與最初相同；真實 LINE／LINE Pay 0 | PASS |

- 每一步結構雜湊相同；沒有資料庫變更、沒有新持久化資料。
- 上一輪的升級／回退腳本（舊版＝上一輪基準目錄）與前一輪的（舊版＝LEGACY_REVIEW_SCAN_FIX 目錄）也在回歸中兩版 4／0。
- **回退到本輪基準後，首次登入的缺口會恢復**（新驗收基準結果）。

## 8. 回歸逐項比較

87 個套件（上一輪清單 85＋本輪 2）在候選版 v1 與基準成對完整執行。**既有 85 個套件兩版結束碼、通過／失敗數與失敗項目名稱逐項相同**；兩版都失敗的項目為既有問題、測試日期碰撞（已說明並重跑），或需要找不到的歷史版本目錄（不適用／未執行，不算通過）。

| 套件 | 修正版 通過／失敗 | 基準 通過／失敗 | 失敗項目相同 | 說明 |
|---|---|---|---|---|
| `smoke-r54-4-mbv2-hf1-c6-2-first-login-async-scope-fix.js` | 16／0（0） | 9／7（1） | 否 | 本輪新驗收（第 5 節） |
| `smoke-r54-4-mbv2-hf1-c6-2-first-login-async-scope-upgrade-rollback.js` | 4／0（0） | 4／0（0） | 是 | 本輪新增；基準欄為「基準→基準」不適用 |
| `smoke-r54-4-mbv2-hf1-c6-2-payment-auth-conversion-async-scope-fix.js` | 48／2（1） | 48／2（1） | 是 | 上一輪新驗收。兩版同樣 K1、KB1 失敗：2026-11-24 起「今天往前 40 天」落在共用測試種子固定日期 2026-10-15，混入種子訂單（與產品無關）；修正測試日期後重跑兩版都 50／0（第 6 節） |
| `smoke-r54-4-mbv2-hf1-c6-2-payment-auth-conversion-async-scope-upgrade-rollback.js` | 4／0（0） | 4／0（0） | 是 | 上一輪升級／回退，以上一輪基準目錄（PAYMENT_RETURN_CART_FLOW_ANALYTICS_FIX）為舊版實際執行 |
| `smoke-r54-4-mbv2-hf1-c6-2-payment-return-cart-flow-analytics-fix.js` | 44／0（0） | 44／0（0） | 是 | 前一輪新驗收（本次執行時刻兩版都 44／0；另以 C4_CLOCK_OFFSET_MS=0 重跑兩版也 44／0） |
| `smoke-r54-4-mbv2-hf1-c6-2-payment-return-cart-flow-analytics-upgrade-rollback.js` | 4／0（0） | 4／0（0） | 是 | 以 LEGACY_REVIEW_SCAN_FIX 目錄為舊版實際執行 |
| `smoke-r54-4-mbv2-hf1-c6-2-demand-cart-order-settlement.js` | 44／0（0） | 44／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-upgrade-rollback.js` | 3／6（1） | 3／6（1） | 是 | 不適用：需要 C6.1 版本目錄（找不到），兩版相同；不算通過 |
| `smoke-r54-4-mbv2-hf1-c6-2-durable-recovery-fix.js` | 22／0（0） | 22／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-durable-recovery-upgrade-rollback.js` | 3／3（1） | 3／3（1） | 是 | 不適用：需要原 C6.2 版本目錄，兩版相同；不算通過 |
| `smoke-r54-4-mbv2-hf1-c6-2-state-edge-fix.js` | 31／0（0） | 31／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-state-edge-upgrade-rollback.js` | 1／5（1） | 1／5（1） | 是 | 不適用：需要 DURABLE_RECOVERY_FIX 目錄，兩版相同；不算通過 |
| `smoke-r54-4-mbv2-hf1-c6-2-legacy-review-scan-fix.js` | 11／0（0） | 11／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-legacy-review-scan-upgrade-rollback.js` | 3／1（1） | 3／1（1） | 是 | 不適用：需要 STATE_EDGE_FIX 目錄，兩版相同；不算通過 |
| `smoke-r54-4-mbv2-hf1-c6-auto-restock.js` | 24／0（0） | 24／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-upgrade-rollback.js` | 3／1（1） | 3／1（1） | 是 | 不適用：需要更早版本目錄，兩版相同；不算通過 |
| `smoke-r54-4-mbv2-hf1-c6-1-auto-guard-recovery.js` | 29／0（0） | 29／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-1-pause-claim-release.js` | 29／0（0） | 29／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-1-pause-claim-release-upgrade-rollback.js` | 0／1（1） | 0／1（1） | 是 | 未執行：需要 C61P_BASE_ROOT 歷史目錄（找不到） |
| `smoke-r54-4-mbv2-hf1-c6-1-restock-list-auto-toggle-ui.js` | 40／0（0） | 40／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-1-restock-list-ui-timing-fix.js` | 28／0（0） | 28／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-1-upgrade-rollback.js` | 0／1（1） | 0／1（1） | 是 | 未執行：需要 C61_C542_ROOT／C61_C6_ROOT 歷史目錄（找不到） |
| `smoke-r54-4-mbv2-hf1-c5-1-consistency.js` | 61／0（0） | 61／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-2-payment-recovery.js` | 33／0（0） | 33／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-3-payment-guard.js` | 25／0（0） | 25／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-3-upgrade.js` | 0／1（1） | 0／1（1） | 是 | 未執行：需要 C53_NEW_ROOT 歷史目錄（找不到） |
| `smoke-r54-4-mbv2-hf1-c5-4-payment-ui-popup.js` | 27／0（0） | 27／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-4-1-popup-payment-status-refresh.js` | 19／0（0） | 19／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-4-1-timing-fix.js` | 11／0（0） | 11／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-4-2-payment-guard-time-merge.js` | 22／0（0） | 22／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-4-2-payment-response-timing.js` | 18／0（0） | 18／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-4-2-popup-establishment-taipei-time.js` | 29／0（0） | 29／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-4-2-payment-guard-upgrade-rollback.js` | 5／0（0） | 5／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-4-2-upgrade-rollback.js` | 3／3（1） | 3／3（1） | 是 | 不適用：同上 |
| `smoke-r54-4-mbv2-hf1-c5-4-upgrade-rollback.js` | 2／2（1） | 2／2（1） | 是 | 不適用：同上 |
| `smoke-r54-4-mbv2-hf1-c5-restock-conversion.js` | 44／3（1） | 44／3（1） | 是 | 兩版相同：3 失敗（既有） |
| `smoke-r54-4-mbv2-hf1-c1-preorder-status.js` | 93／0（0） | 93／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c3-sale-status-demand.js` | 332／0（0） | 332／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c3-1-backup-manage-login.js` | 54／0（0） | 54／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c3-2-firstpaint-remap.js` | 32／0（0） | 32／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c3-3-restore-cancel.js` | 30／0（0） | 30／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c4-1-dedupe-resume.js` | 40／0（0） | 40／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c4-2-demand-ui-refresh.js` | 80／0（0） | 80／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c4-3-async-consistency.js` | 34／0（0） | 34／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c4-4-mutation-response.js` | 20／0（0） | 20／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c4-5-date-consent.js` | 55／0（0） | 55／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c4-5-restock-link.js` | 42／0（0） | 42／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c4-linepush-compat.js` | 12／0（0） | 12／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c4-restock-notify.js` | 94／0（0） | 94／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-migration.js` | 121／0（0） | 121／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-large-upload.js` | 25／0（0） | 25／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-system-regression.js` | —（0） | —（0） | 是 | 兩版結果相同 |
| `run-r54-4-mbv2-ui.js` | 19／0（0） | 19／0（0） | 是 | 兩版結果相同 |
| `smoke-r48-popup-order-ui-browser.js` | —（1） | —（1） | 是 | 兩版相同：R_FATAL（既有） |
| `static-audit-r48-popup-order-ui.js` | 25／12（1） | 25／12（1） | 是 | 兩版相同：12 失敗（既有） |
| `smoke-h1-4-12-popup-public-checkout.js` | 1447／0（0） | 1447／0（0） | 是 | 兩版結果相同 |
| `smoke-h1-4-12-popup-frontend.js` | 293／0（0） | 293／0（0） | 是 | 兩版結果相同 |
| `smoke-h1-4-12-popup-real-browser.js` | 36／0（0） | 36／0（0） | 是 | 兩版結果相同 |
| `smoke-h1-4-12-popup-state.js` | 94／0（0） | 94／0（0） | 是 | 兩版結果相同 |
| `smoke-h1-4-12-popup-checkout-integration.js` | 20／0（0） | 20／0（0） | 是 | 兩版結果相同 |
| `smoke-h1-4-11-line-order-page-mode.js` | 66／0（0） | 66／0（0） | 是 | 兩版結果相同 |
| `smoke-h1-4-11-1-fixes.js` | 80／0（0） | 80／0（0） | 是 | 兩版結果相同 |
| `smoke-h1-4-11-2-fixes.js` | 84／0（0） | 84／0（0） | 是 | 兩版結果相同 |
| `smoke-h1-4-11-4-product-mode-visibility.js` | 75／0（0） | 75／0（0） | 是 | 兩版結果相同 |
| `smoke-h1-4-11-4-1-both-disabled-product-filter.js` | 60／0（0） | 60／0（0） | 是 | 兩版結果相同 |
| `smoke-cart-delivery-live-refresh.js` | 60／0（1） | 60／0（1） | 是 | 兩版相同：模組載入錯誤（既有） |
| `smoke-hotfix30-b5-r5-cart-order-hours.js` | 55／0（0） | 55／0（0） | 是 | 兩版結果相同 |
| `smoke-hotfix26-f2.js` | 22／3（1） | 22／3（1） | 是 | 兩版相同：3 失敗（既有） |
| `smoke-hotfix26-f4.js` | 32／0（0） | 32／0（0） | 是 | 兩版結果相同 |
| `run-h1-4-10-phase3-checkout-submit-payment-runtime.js` | 111／0（0） | 111／0（0） | 是 | 兩版結果相同 |
| `run-h1-4-10-phase4b-recovery-resume-targeted.js` | 92／0（0） | 92／0（0） | 是 | 兩版結果相同 |
| `run-h1-4-10-phase4b-recovery-frontend-targeted.js` | 50／0（0） | 50／0（0） | 是 | 兩版結果相同 |
| `static-audit-g1-6-ga4-h1-4-4.js` | 23／0（0） | 23／0（0） | 是 | 兩版結果相同 |
| `static-audit-g1-6-ga4-h1-4-5.js` | 40／0（0） | 40／0（0） | 是 | 兩版結果相同 |
| `static-audit-g1-6-ga4-h1-4-6.js` | 69／3（1） | 69／3（1） | 是 | 兩版相同：3 失敗（既有） |
| `static-audit-g1-6-ga4-h1-4-7.js` | 36／4（1） | 36／4（1） | 是 | 兩版相同：4 失敗（既有） |
| `run-g1-6-ga4-h1-4-4-view-item-runtime.js` | —（1） | —（1） | 是 | 兩版相同：jsdom 環境錯誤（既有） |
| `run-g1-6-ga4-h1-4-5-exposure-runtime.js` | 31／0（0） | 31／0（0） | 是 | 兩版結果相同 |
| `run-g1-6-ga4-h1-4-6-runtime.js` | 37／0（0） | 37／0（0） | 是 | 兩版結果相同 |
| `run-g1-6-ga4-h1-4-7-two-stage-checkout-runtime.js` | 113／0（0） | 113／0（0） | 是 | 兩版結果相同 |
| `run-h1-4-7-analytics-contract-runtime.js` | 61／0（0） | 61／0（0） | 是 | 兩版結果相同 |
| `smoke-hotfix31-r1-backend.js` | 32／0（0） | 32／0（0） | 是 | 兩版結果相同 |
| `smoke-hotfix31-r2-hardening.js` | 40／0（0） | 40／0（0） | 是 | 兩版結果相同 |
| `smoke-hotfix31-r3-frontend.js` | 97／0（0） | 97／0（0） | 是 | 兩版結果相同 |
| `smoke-hotfix31-r4-channel-visitor360.js` | 118／0（0） | 118／0（0） | 是 | 兩版結果相同 |
| `smoke-hotfix31-r4-visitor360-ui.js` | 73／0（0） | 73／0（0） | 是 | 兩版結果相同 |
| `smoke-hotfix31-r4-1-ui-fixes.js` | 80／0（0） | 80／0（0） | 是 | 兩版結果相同 |

## 9. 逐檔差異與未修改模組雜湊證據

| 檔案 | 變更 | 內容 |
|---|---|---|
| `public/line-order.html` | +9／−3 | `_c62MemSeed` 新增；`_c62MemObserve` 未見過的鍵以未登入比較；安裝時改用 `_c62MemSeed` |
| `public/line-shipping.html` | +9／−3 | 同上（逐字相同） |
| `scripts/smoke-r54-4-mbv2-hf1-c6-2-first-login-async-scope-fix.js` | 新增 | 本輪新驗收主腳本 |
| `scripts/lib/r546-browser.js` | 新增 | 本輪新驗收瀏覽器案例 |
| `scripts/smoke-r54-4-mbv2-hf1-c6-2-first-login-async-scope-upgrade-rollback.js` | 新增 | 同一資料庫升級／回退 |
| `scripts/lib/r545-conv.js` | +4／−1 | 測試情境日期避開共用種子（第 6 節） |

**未修改模組雜湊證據**：`server.js`、`package.json`、`package-lock.json`、`routes/`、`utils/`、`public/js/`、`public/css/` 下共 205 個檔案，修正版與基準的 SHA-256 全部相同（逐檔清單在 `01_TEST_RESULTS.json` 的 `unchanged_module_hashes`）。包含：付款授權 `utils/orderActionToken.js`、`routes/linepay.js`、`routes/cart-recovery.js`；統計 `utils/conversionMetricsV2.js`、`routes/analytics.js`；付款判定 `utils/paymentDisplay.js`、`utils/linePayRecovery.js`、`utils/linePayService.js`；快閃 `utils/popupPayment.js`、`routes/popup-public.js`；資料庫 `utils/db.js`；登記份數 `utils/productDemand.js`；詳情元件 `public/js/product-detail-modal.js`。

## 10. 未執行與限制

- 真機（LINE 內建瀏覽器）操作
- 真實 LINE Pay（含 Sandbox）付款與返回
- 真實 LINE 登入（首次登入以頁面實際 Storage API、其他分頁 storage 事件、直接屬性指定模擬）
- 需要歷史版本目錄的升級腳本：c5-3-upgrade、c6-1-upgrade-rollback、c6-1-pause-claim-release-upgrade-rollback（未執行）；另 7 個以基準代替（不適用）
- 手機排版與操作只以桌面 Chrome 的手機尺寸模擬
- 重新付款與菜單晚到以受控回應重現；真實網路下的時序沒有實測

## 11. 真機驗收步驟

見 `03_OPS_ROLLBACK_GUIDE.md` 第 4 節（6 項）。回退到本輪基準後，首次登入的缺口會恢復。

## 12. 套件

- 最終套件：`P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_FIRST_LOGIN_ASYNC_SCOPE_FIX_APP_ROOT.zip`（APP ROOT 結構）。
- 內容：基準全部檔案＋第 9 節的變更＋本輪文件資料夾 `docs/R54_4_MBV2_HF1_C6_2_FIRST_LOGIN_ASYNC_SCOPE_FIX/`（`00_FINAL_REPORT.md`、`01_TEST_RESULTS.json`、`02_FILE_MANIFEST.json`、`03_OPS_ROLLBACK_GUIDE.md`、`screenshots/` 修正版 3 張＋基準對照 3 張）。
- 排除：`.env`、任何 `.db`、`node_modules`、`.git`、log、測試暫存與憑證；沒有使用者上傳資料。
- 候選版：v1 `4ebd8499…53b9`（全新解壓、`npm ci`、空資料庫啟動 → 新驗收、87 套件回歸）；v2 `41b332e8…dce`（16,451,639 bytes，1,163 檔、1,229 項；與 v1 只差 `scripts/lib/r545-conv.js`——把該檔換回基準版本重建可得到 v1 相同雜湊；全新解壓、`npm ci`、空資料庫啟動 health 200、246 物件、雜湊相同，重跑上一輪 50 項）。最終套件＝候選版 v2 的同一工作樹加上本文件資料夾；全新解壓逐檔比對產品與測試檔與 v2 位元組相同。
- 自我參照排除規則：`02_FILE_MANIFEST.json` 列出套件內所有檔案的大小與 SHA-256，**排除 `00_FINAL_REPORT.md`、`01_TEST_RESULTS.json`、`02_FILE_MANIFEST.json` 三份**（03 與截圖有列入）。ZIP 自身雜湊記錄在套件外的同名最終報告與交付訊息。
