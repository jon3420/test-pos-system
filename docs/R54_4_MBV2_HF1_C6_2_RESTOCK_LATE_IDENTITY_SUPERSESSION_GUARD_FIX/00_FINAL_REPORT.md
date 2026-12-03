# R54.4／MBV2-HF1-C6.2 晚到回呼識別與被取代操作保護（ALR2）— 最終報告

命名：`R54_4_MBV2_HF1_C6_2_RESTOCK_LATE_IDENTITY_SUPERSESSION_GUARD_FIX`（前台診斷版本標記 `R54.4-C6.2-ALR2`）
狀態：**停在交付審核。未部署；未做 Android／iPhone 真機驗收；未做兩個真實 LINE 文件的驗收；未做真實 LINE 登入；未發送真實 LINE 通知；未呼叫 LINE Pay／Sandbox；未操作正式資料；未進行 C6.3。** 本機通過只證明程式修正與保護成立；**本輪本機缺口不是 Android 真機漏開的已證實原因**。

## 0. 摘要

- **基準重現**：在未修改的 ALR1 上，以審核描述的六個步驟（上一版只含 `v2:` 的紀錄 → 摘要暫停進入「無法確認／重新開啟」→ 隱藏＋`pagehide` → 受控儲存邊界寫入較新紀錄（相同 key、不同 attempt、不同回呼識別、`shown`）→ 放行摘要 → 恢復可見＋`pageshow`）重現：舊通知走到 `id_late_diff`，重新初始化、`attempt_new`、開購物車、覆寫較新紀錄，瀏覽器多送 1 次開啟請求、資料庫多 1 筆點擊（A1 外層、A2 liff.state）。
- **根因**：ALR1 的「被取代」檢查只在主流程 `gone()` 的檢查點、且只在發生過離頁時比對；「無法確認」分支提前返回後，`_restockIdLate()`、`_restockRetryOpen()`、`_restockErrRetry()` 都沒有同等檢查，而且晚到摘要是拿**目前的紀錄**（已是較新的那一筆）重新比對，把較新的紀錄當成自己的起點。
- **修正**（只改 `public/line-order.html`，+62／−20 行）：每個通知操作記住開啟紀錄的完整內容 `it.sig`，只在自己合法寫入後更新；內容不同＝被取代、永久失效。這個檢查放進共用的 `_restockIntentValid()`，主流程、晚到摘要、兩種重新開啟、取消寫入都經過它；已決定開啟之後的 `shown`／`displayed`／`cancelled` 寫入與開啟請求以 `ctx.sig` 再核對一次。不新增儲存鍵、不改紀錄格式。
- **驗收**（同一腳本，33 項）：基準 19 過／14 失敗，候選 33／0。升級→回退→再升級 6／0。回歸 10 支成對執行，候選 287／0；基準 287／0（日期與通知意圖首次跨午夜不穩定，重跑後相同，見第 8 節）。既有斷言**未修改**。

## 1. 基準核對

本輪**沒有重新附 ZIP**，使用工作區同名檔（上一輪交付的 `P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_RESTOCK_ANDROID_LIFECYCLE_RESUME_FIX_APP_ROOT.zip`），依內容全部核對：

| 項目 | 指定 | 實際 |
|---|---|---|
| SHA-256 | `3246e4afef2a87f671666a92e731b5ea8fad47609ca3ee2f11f67ab5584c8ac4` | 相同 |
| 大小 | 39,020,885 bytes | 相同 |
| 檔案數／ZIP 項目數 | 1,508／1,601 | 相同 |
| 路徑安全 | — | 無絕對路徑、`..`、反斜線、符號連結 |
| Manifest | 1,505 筆＋3 份自我參照 | 逐檔大小與 SHA-256 全部相符；無未列檔案 |

已閱讀本版 FINAL_REPORT、TEST_RESULTS、FILE_MANIFEST、OPS_ROLLBACK_GUIDE（交付版與套件內 manifest 逐位元組相同）。建立唯讀的未修改基準樹、基準執行樹（基準＋本輪新測試）與工作樹；依賴放在樹外，以符號連結供執行樹使用。

不混算：上一輪交付者的新驗收 30／0；獨立 Node VM 審核（既有保護 63／0、生命週期 19 過／1 失敗）是不同的測試，本報告不引用、不加總，也都不是真機驗收。

## 2. 基準重現與根因

**重現**（A1，基準實測）：階段序列 `… id_unknown > id_late_diff > init_start > attempt_new > wait_ref > dest_cart > showing > cart_open > cart_shown`；較新紀錄被改寫、open_key 紀錄改變、開啟請求 +1、資料庫點擊 +1、`view_cart` +1。liff.state 入口（A2）相同。

**根因**（逐條路徑審查）：

| 路徑（ALR1） | 問題 |
|---|---|
| 主流程 `gone()` | 只有在 `_pageLife.cycles` 改變時才比對紀錄，且只存在於 `_initRestockDeepLink()` 的檢查點 |
| 「無法確認」分支 `_restockIdUnknown()` | 主流程在此 `return`，之後不再經過 `gone()` |
| `_restockIdLate()` | 只檢查取消／完成／是否最新操作／會員；離頁中直接 `continue`；恢復後以 `_restockOuterCbNavKind()`／`_restockLiffStateNavKind()` 讀**目前**紀錄——較新紀錄的 `cf` 與本頁不同且為 `shown` → `diff` → `navigate` |
| `_restockRetryOpen()` | 同樣沒有歸屬檢查；強制 `navigate` → `_restockBeginAttempt()` 改寫較新紀錄、開畫面、`_restockTrackOpen()` 產生新 open_key 並送出請求 |
| `_restockErrRetry()` | 承接 `_restockContinueA` 時紀錄已不是原 attempt → `settleAttempt()` 落到「新的一次開啟」→ 新建 attempt 並改寫（C2） |
| `_restockIntentCancel()`、`closeDemandSheet()`、通知入口 ✕、`_restockListShown()`／`_restockCartShown()`、登入入口 `displayed` | 無條件 `_restockMarkState()`；attempt 不同時會改寫成舊操作的紀錄（X1、X2） |

## 3. 修改位置與做法（`public/line-order.html`）

| 位置 | 修改 |
|---|---|
| `RESTOCK_DIAG_VER` | `R54.4-C6.2-ALR2` |
| `_restockIntentValid()` 之前 | 新增 `_restockRecSig()`、`_restockOwns()`、`_restockOwnSync()`、`_restockSupersede()`、`_restockCtxOwns()`、`_restockCtxMark()` |
| `_restockIntentValid(it, where)` | 先檢查歸屬（`it.sig` 與目前紀錄逐字相同）；不同 → `_restockSupersede()`：`cancelled`、`reason='superseded'`、移除本操作的提示、診斷 `stop=superseded` 與 `superseded_<來源>` |
| `_initRestockDeepLink()` | `gone()` 改為一律經過 `_restockIntentValid()`（移除「只在離頁次數改變時比對」與每個檢查點更新基準的做法）；建立 attempt 前再驗一次；`settleAttempt()` 自己寫入 `pending` 後 `_restockOwnSync()`；承接原 attempt 時核對紀錄仍是原操作的那一筆，否則 `superseded_err_retry`、不新建；`finishEarlyCancel()` 被取代時不建 attempt、不寫取消；決定開啟時 `ctx.sig=it.sig` |
| `_restockIdLate()` | 每次迴圈（含離頁中）以 `_restockIntentValid(it,'late')` 檢查；被取代即移除提示並結束，不再讀目前紀錄做比對 |
| `_restockRetryOpen()` | `_restockIntentValid(it,'retry'／'late')`；被取代後按鈕、連點、保留的舊事件處理器都回傳 false 並移除提示 |
| `_restockErrRetry()`／`_restockInitFailed()` | 被取代 → 不提供／不執行重新開啟（`superseded_err_retry`／`superseded_err`）；有效時承接原 attempt 並記下預期紀錄 `_restockContinueSig` |
| `_restockIntentCancel()`、初始化錯誤提示 ✕ | 被取代時不寫取消；自己寫入後 `_restockOwnSync()` |
| `_restockCartShown()`、`_restockListShown()`、`closeDemandSheet()`、通知入口 ✕、登入入口 `displayed` | 改用 `_restockCtxMark()`：紀錄仍屬於本次才寫入；被取代時不寫 shown、不送開啟請求、不消耗登入接續紀錄 |

「本操作合法寫入」與「其他操作改寫」的區分：比對基準只在本操作自己寫入（建立 `pending`、記下取消、寫入 `shown`／`displayed`）後更新；兩次自己的寫入之間只要紀錄被改寫，就一定是其他操作。這也避免自己建立 `pending` 或完成 `shown` 時誤取消自己（V1～V5、C1 驗證）。

保留：ALR1 的離頁暫停與恢復接續；`_pageLeaving` 不恢復為永久取消；`pageshow`／focus／恢復可見不建立 attempt；分流、份數、去重、會員防護、匿名首次辨識、詳情數量同步與編輯目標都未修改（第 7、8 節）。

儲存格式：沿用既有鍵，不新增；`restock_link_opened_<店別>` 格式不變。比對只在記憶體進行，回退無相容性風險（第 9 節實測）。

## 4. 新驗收（同一腳本；候選 22:37–22:41、基準 22:41–22:45 台北）

`scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-late-identity-supersession-guard-fix.js`。標籤：[R] 審核已重現；[P] 本輪新增延伸保護；[C] 控制組／既有保護。N／G 依基準實測（基準失敗＝N）。

| 案例 | 內容 | 標籤 | 基準 | 候選 |
|---|---|---|---|---|
| A1 | 外層：較新 shown、相同 key、不同 attempt／回呼識別；摘要在恢復前完成 | R | ❌ | ✅ |
| A2 | 同上，liff.state 入口 | R | ❌ | ✅ |
| A3／A4 | 外層：較新 pending／cancelled | P | ✅ | ✅ |
| A5／A6 | liff.state：較新 pending／cancelled | P | ❌ | ✅ |
| A7 | 外層：較新的是不同通知 key | P | ✅ | ✅ |
| A8 | liff.state：較新的是不同通知 key | P | ❌ | ✅ |
| A9／A10 | 外層／liff.state：摘要在恢復後才完成 | P | ❌ | ✅ |
| B1 | 外層：被取代的同一刻點舊「重新開啟」 | P | ❌ | ✅ |
| B2 | liff.state：被取代後連點舊按鈕＋連續呼叫保留的處理器 | P | ❌ | ✅ |
| B3 | 外層：提示移除後呼叫保留的處理器、點已脫離畫面的按鈕 | P | ❌ | ✅ |
| C1 | 初始化例外、生命週期後按重新開啟：承接原 attempt、開 1 次 | C | ✅ | ✅ |
| C2 | 初始化例外後被較新 attempt 取代：重新開啟不承接、不新建、不偷用 | P | ❌ | ✅ |
| D1／D2 | 主流程外層：恢復時尚未到檢查點／已在檢查點暫停（較新 shown） | C | ✅ | ✅ |
| D3 | 主流程 liff.state：較新 cancelled | C | ✅ | ✅ |
| X1 | 清單已開、本人資料載入中被取代：不寫 shown、不送請求 | P | ❌ | ✅ |
| X2 | 被取代後顧客自行開關清單：取消紀錄不覆寫較新紀錄 | P | ❌ | ✅ |
| V1～V4 | 有效控制組（無較新操作）：摘要恢復前／後完成、等待中加入 4 份／移除 → 開購物車／清單 1 次 | C | ✅ | ✅ |
| V5 | 有效控制組（主流程）：暫停後恢復開 1 次 | C | ✅ | ✅ |
| U1／U2 | 顧客按 ✕／自行開關清單後，晚到摘要與恢復不重開 | C | ✅ | ✅ |
| M1～M3 | 「無法確認」等待中換會員／登出／快速 A→B→A 後不復活 | C | ✅ | ✅ |
| DG | 診斷 ALR2；superseded 可區分主流程／晚到摘要／重新開啟／初始化重試；不含授權碼 | C | ❌ | ✅ |
| BZ／Z1 | 無 JavaScript 錯誤；真實 LINE／LINE Pay／Sandbox 0 次 | C | ✅ | ✅ |
| **合計** | 33 項 | | **19／14** | **33／0** |

每個被取代案例逐位元組核對較新紀錄與 open_key 紀錄（`restock_open_<店別>_<rt>`）不變，並分別計算增量：畫面開啟、`attempt_new`、瀏覽器開啟請求（[REQ]）、資料庫點擊（[DB]）、`view_cart`；同時確認購物車 4 份、登記 7 份不變。基準失敗的案例全部是「重開＋覆寫＋請求 +1＋點擊 +1」（X2 是覆寫但沒有重開）。

**首次紀錄保留**：本腳本較早的草稿第一次跑基準為 20 過／13 失敗。差異是測試本身的缺陷：X1 的路由暫停樣式（`/product-demand\/mine$/`）沒有匹配帶查詢字串的網址，沒有走到受測路徑而「通過」；B1 寫入與點擊分兩次往返。兩者在任何候選版執行前修正，最終腳本在基準完整重跑（19／14）。不是不穩定結果。

**替身與範圍**：瀏覽器實測（不是 Node VM）。「同一分頁較新的文件／通知」以受控儲存邊界直接寫入 sessionStorage 表示，**不是兩個真實 LINE 文件**；生命週期為事件模擬；頁面可見狀態以覆寫 `document.visibilityState` 表示；Web Crypto 摘要可暫停／放行；商品對照、本人清單 API 以路由暫停；LINE SDK 替身不導向；C1／C2 以 DOM 邊界拋出 `TypeError`。未替換任何受測判斷函式。[REQ] 是瀏覽器送出的請求數，[DB] 是測試資料庫的點擊列數，兩者分開報告。

## 5. 診斷

`ver=R54.4-C6.2-ALR2`；被取代時 `stop=superseded`，階段名稱標明來源：`superseded_main`（主流程）、`superseded_late`（晚到摘要）、`superseded_retry`（「無法確認」的重新開啟）、`superseded_err_retry`（初始化失敗的重新開啟）、`superseded_err`、`superseded_cancel`、`superseded_shown`、`superseded_displayed`。不記錄網址、授權碼、state、商品識別或會員憑證（DG 檢查測試授權碼不在診斷中）。

## 6. 升級→回退→再升級（同一資料庫、同一來源、同一分頁並保留瀏覽器狀態）

`scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-late-identity-supersession-guard-upgrade-rollback.js`：6／0（22:46–22:47）。每一步都跑：(a) 上一版 v2 舊格式紀錄＋等待中的「無法確認」通知＋較新紀錄＋保留的舊重試處理器；(b) 沒有較新紀錄的有效控制組。

| 步驟 | 結果 |
|---|---|
| U0 ALR1 | (a) 重開並覆寫、點擊 +1（缺口存在）；(b) 開 1 次 |
| U1 ALR2 | (a) 不開、較新紀錄不變、舊處理器無效、請求／點擊 +0；(b) 開 1 次；資料表結構、登記、購物車與格式不變；未新增儲存鍵；檢視頁同時顯示 ALR1／ALR2 紀錄 |
| U2 回退 ALR1 | 讀取 ALR2 紀錄與診斷不出錯；(a) 缺口恢復；(b) 正常 |
| U3 再升級 ALR2 | (a) 受保護；(b) 開 1 次；登記與購物車不變 |
| UZ／UX | 無 JavaScript 錯誤；真實 LINE 0 次 |

每一步資料庫差異只有本腳本刻意產生的 `restock_notify_clicks`（基準快照取在基準再啟動一次之後，排除伺服器啟動時既有的 `orders` 整理）。

回退限制：回退後 (a) 的缺口恢復；ALR1 的生命週期暫停與接續不受影響；不需清除資料或瀏覽器狀態。

## 7. 必須保留的行為（對照）

| 要求 | 驗證 |
|---|---|
| Android 離頁暫停、同一頁恢復接續；`_pageLeaving` 不恢復為永久取消 | ALR1 生命週期 30／0、V5 |
| `pageshow`／恢復可見不建立 attempt | ALR1 L7／L10、本輪所有被取代案例 `attempt_new` 增量 0 |
| 未加入 → 清單置頂；購物車有通知商品（含部分 4／7）→ 購物車；只有其他商品／已移除 → 清單 | 通知分流 44／0、V1～V4 |
| 不補足差額、不改份數、不進結帳 | 通知分流 44／0、本輪每案核對 4 份／7 份 |
| 同一回呼重送、重新整理、返回去重；不同新回呼仍開啟 | 回呼識別 37／0 |
| 取消、完成、換會員、登出、A→B→A、清空後寫回 | 會員同步 17／0、回呼摘要與取消 17／0、ALR1 L8／L9、U1／U2、M1～M3 |
| 匿名首次登入接續 | 會員同步 17／0、ALR1 L3c |
| 詳情數量同步、編輯目標、一起加入的變更提示與重新確認 | 數量同步 41／0、編輯目標 29／0 |

## 8. 回歸（候選 22:48–23:23 台北，依序；基準成對）

| 腳本 | 基準 | 候選 |
|---|---|---|
| 上一輪生命週期 `restock-android-lifecycle-resume-fix` | 30／0 | 30／0 |
| 回呼識別 `restock-callback-identity-timeout-fallback-dedupe-fix` | 37／0 | 37／0 |
| 通知分流 `restock-notice-cart-routing-reopen-fix` | 44／0 | 44／0 |
| 會員同步失效 `restock-member-change-sync-invalidation-fix` | 17／0 | 17／0 |
| 回呼摘要與取消保護 `restock-callback-digest-intent-lifecycle-fix` | 17／0 | 17／0 |
| 重新整理／返回／登入接續與重試 `restock-reopen-login-attempt-fix` | 11／0 | 11／0 |
| 詳情數量同步與通知接續 `detail-cart-qty-sync-restock-liff-resume-fix` | 41／0 | 41／0 |
| 編輯目標保留與回呼去重 `detail-edit-target-preserve-restock-callback-dedupe-fix` | 29／0 | 29／0 |
| 日期與通知意圖 `restock-date-intent-lifecycle-fix` | 首次 26／1 → 重跑 23／4 → 27／0（見下） | 27／0 |
| 通知入口與事件 `restock-entry-card-detail-ui-fix` | 34／0 | 34／0 |
| **合計** | 首次 286／1 | **287／0** |

基準 23:26–23:54 台北依序執行。除日期與通知意圖外，9 支逐項結果與候選完全相同。

**日期與通知意圖（首次紀錄保留）**：基準首次（23:51 開始）26 過／1 失敗（A10：延遲的外帶時段回應與切回外送）；第一次重跑（約 00:00 開始）23 過／4 失敗（A2、A4、A10、A11，都是以「今日」推導的日期／額度）；第二次重跑（00:03 後）27／0。這支腳本使用**真實時鐘**（`C4_CLOCK_OFFSET_MS=0`），兩次失敗都跨越台北午夜，屬於日期邊界造成的不穩定，與受測程式無關（失敗發生在未修改的基準，且不經過補貨通知路徑）。候選首次（約 23:17）27／0；午夜後再跑候選一次（00:06）27／0，與基準第二次重跑逐項相同。

既有業務斷言：**未修改任何一項**。未執行：與本次變更路徑無相依的付款、LINE Pay、結算、後台、POS、多店套件。

## 9. 修改檔案與相容性

| 檔案 | 說明 |
|---|---|
| `public/line-order.html` | 唯一產品變更（+62／−20 行，19 個區塊） |
| `scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-late-identity-supersession-guard-fix.js` | 新驗收（33 項） |
| `scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-late-identity-supersession-guard-upgrade-rollback.js` | 升級回退（6 項） |
| `docs/R54_4_MBV2_HF1_C6_2_RESTOCK_LATE_IDENTITY_SUPERSESSION_GUARD_FIX/` | 本報告、測試結果、檔案清單、營運指引 |

後端、資料表、付款、環境變數、購物車保存格式：未變更。儲存鍵未新增、格式未調整，因此不需要額外的相容性遷移；ALR1 與 ALR2 可互讀（第 6 節）。

## 10. 手機驗收步驟（部署測試環境後）

先在每支手機開 `…?store_id=<店別>&restock_diag=1`，確認最新紀錄顯示 `版本 R54.4-C6.2-ALR2`。

**Android（主要）與 iPhone（對照）都做**，同一位會員、同一則通知（登記 7 份）：

1. 購物車沒有該商品 → 點通知 → 開「我的補貨登記」且該商品置頂。
2. 加入 4 份 → 關閉 → 再次點通知 → 直接開購物車，**維持 4 份**（不補成 7）。
3. 移除該商品 → 再次點通知 → 回到「我的補貨登記」。
4. 每一步後開 `restock_diag=1` 複製診斷碼，記錄「版本」「離頁」「停止」「錯誤」「生命週期」。
5. 額外：點舊通知後立刻點另一則較新的通知（或同一則再點一次），再返回舊頁面，確認舊通知不會再開畫面、計數只增加較新的那一次；診斷可能出現 `superseded_*`（正常）。

## 11. 未執行與限制

- 未做：Android／iPhone 真機、真實 LINE 內建瀏覽器與 SDK、兩個真實 LINE 文件、真實登入與通知、真實往返快取凍結、LINE Pay／Sandbox、正式資料、部署、C6.3。
- 較新的操作以「本分頁開啟紀錄的內容是否改變」判斷；其他文件寫回逐位元組相同的內容不會被視為取代（實際寫入都帶新的時間戳與 attempt）。其他分頁、其他裝置各自有分頁紀錄，原本就不互相覆寫，不在本保護範圍。
- 本輪缺口在本機以受控邊界重現，不能據此斷言 Android 真機漏開的原因。

## 12. 最終套件

| 項目 | 值 |
|---|---|
| ZIP | `P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_RESTOCK_LATE_IDENTITY_SUPERSESSION_GUARD_FIX_APP_ROOT.zip` |
| SHA-256／大小／檔案數／ZIP 項目數 | 見交付版 FINAL_REPORT.md（套件不能包含自身雜湊） |
| Manifest | 1,511 筆＋3 份自我參照（本輪 `00_FINAL_REPORT.md`、`01_TEST_RESULTS.json`、`02_FILE_MANIFEST.json`；ALR1 那三份在本版是一般檔案，列入 manifest） |
