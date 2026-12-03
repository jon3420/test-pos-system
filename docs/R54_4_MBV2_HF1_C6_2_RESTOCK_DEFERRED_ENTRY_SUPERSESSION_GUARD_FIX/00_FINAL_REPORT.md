# R54.4／MBV2-HF1-C6.2 延後開啟入口的被取代保護（ALR3）— 最終報告

命名：`R54_4_MBV2_HF1_C6_2_RESTOCK_DEFERRED_ENTRY_SUPERSESSION_GUARD_FIX`（前台診斷版本標記 `R54.4-C6.2-ALR3`）
狀態：**停在交付審核。未部署；未做 Android／iPhone 真機驗收；未做兩個真實 LINE 文件的驗收；未發送真實 LINE 通知；未呼叫 LINE Pay／Sandbox；未操作正式資料；未進行 C6.3。** 本輪驗收只證明延後入口的防護成立，**不代表 Android 真機原始漏開原因已獲證實**。

## 0. 摘要

- **基準重現**（未修改 ALR2，同一份腳本）：審核指定的三個情境都重現。
  - A（E1）：較新紀錄寫入後按舊入口 → 開出購物車，`view_cart` +1，之後才留下 `superseded_shown`。
  - B（E2）：購物車有 4 份，還原等待中被取代 → 還原結束後仍開購物車，`view_cart` +1。
  - C（E3）：購物車只有其他商品，同樣情況 → 仍開「我的補貨登記」。
  - 三項的較新紀錄、開啟請求、資料庫點擊都已由 ALR2 保住（不變、增量 0）——缺口是「先開畫面」與購物車路徑的 `view_cart`。這條缺口在 ALR1 也存在：`_restockEntryClick()` 在 ALR1 與 ALR2 逐字相同（比對確認），ALR1 連紀錄與追蹤都沒有 ALR2 的寫入保護；因此不是 ALR2 新增的回歸。本輪沒有在 ALR1 上執行新腳本。
- **根因**：主流程轉為延後入口時 intent 已 `done`，之後只有 `ctx` 代表這次通知；`_restockEntryClick(ctx)` 進入時、還原等待後都沒有檢查有效性或歸屬，`_restockCtxMark()` 是在畫面已開啟後才攔住紀錄與追蹤寫入。
- **修正**（只改 `public/line-order.html`，+66／−11 行）：延後入口有自己的有效性 `_restockEntryValid(ctx)`——歸屬沿用 ALR2 的 `ctx.sig`、會員沿用意圖的首次辨識規則；在入口開始、還原等待的每次檢查、等待結束後、開購物車／清單之前各檢查一次；失效後永久失效（`ctx.entryDead`），已開啟（`ctx.entryDone`）與處理中（`ctx.entryBusy`）的舊事件都不再開啟；停止時只移除仍是本入口按鈕的提示。
- **驗收**（新腳本 34 項）：基準 13 過／21 失敗，候選 34／0。基準失敗中，19 項是業務缺口、1 項是診斷停止原因（DG）、1 項是版本檢查（VER，不當成業務缺口）。升級→回退→再升級 6／0。回歸 11 支成對執行，兩版都是 320／0，逐項結果相同（第 8 節）。既有斷言**未修改**。

## 1. 基準核對

本輪**沒有重新附 ZIP**，使用工作區同名檔（上一輪交付的 `P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_RESTOCK_LATE_IDENTITY_SUPERSESSION_GUARD_FIX_APP_ROOT.zip`），依內容全部核對：

| 項目 | 指定 | 實際 |
|---|---|---|
| SHA-256 | `cfb1c89c516d02766c44e04ce70006d18df68b6fb758bf40dea6367e3fa8c875` | 相同 |
| 大小 | 39,143,910 bytes | 相同 |
| 檔案數／ZIP 項目數 | 1,514／1,608 | 相同 |
| 路徑安全 | — | 無絕對路徑、`..`、反斜線、符號連結 |
| Manifest | 1,511 筆＋3 份自我參照 | 逐檔大小與 SHA-256 全部相符；無未列檔案 |

已閱讀 ALR2 的 FINAL_REPORT、TEST_RESULTS、FILE_MANIFEST、OPS_ROLLBACK_GUIDE（交付的 manifest 與營運指引與套件內逐位元組相同）。建立唯讀的未修改基準樹、基準執行樹（基準＋本輪新測試）與工作樹；依賴放在樹外，以符號連結供執行樹使用。

不混算：獨立 Node VM 審核（既有保護 63／0、生命週期 20／0、補充驗收 10 過／3 失敗）與上一輪交付者的 33 項是不同測試，本報告不引用、不加總，也都不是真機結果。

## 2. 三項基準重現（未修改 ALR2）

共同前置（與審核相同）：通知初始化停在商品對照等待 → 顧客自行開關購物車 → 放行商品對照 → 實際流程轉為 `deferred`、顯示延後入口按鈕 → 保留實際按鈕與事件處理器。

| 情境 | 基準結果 | 基準階段（結尾） |
|---|---|---|
| A（E1）較新紀錄（相同 key、不同 attempt／回呼識別、`shown`）寫入後立即按舊按鈕 | 開出購物車；`view_cart` +1；較新紀錄不變、開啟請求／DB 點擊 +0 | `deferred > user_acted > entry_dest_cart > cart_open > superseded_shown` |
| B（E2）購物車 4 份；還原等待中按入口、等待期間被取代、結束還原 | 開出購物車；`view_cart` +1；紀錄與追蹤不變 | `… entry_dest_cart > cart_open > superseded_shown` |
| C（E3）購物車只有其他商品；同 B | 開出「我的補貨登記」；紀錄與追蹤不變 | `… entry_dest_list > superseded_shown` |

三項在候選版都是：不開畫面、較新紀錄與 open_key 逐位元組不變、attempt／開啟請求／DB 點擊／`view_cart` 增量 0、購物車與登記份數不變，停止原因在任何開窗之前留下（`superseded_entry`、`superseded_entry_wait`）。

## 3. 根因與修改位置（`public/line-order.html`）

| 位置 | ALR2 | ALR3 |
|---|---|---|
| `RESTOCK_DIAG_VER` | `R54.4-C6.2-ALR2` | `R54.4-C6.2-ALR3` |
| `_restockNoticeWithList(text, ctx)`（主流程轉為延後入口時的唯一呼叫點） | 建立按鈕，按下即 `_restockEntryClick(ctx)` | 建立按鈕時 `_restockEntryArm(ctx, btn)`：記下本入口按鈕、註冊本店會員鍵的同步監聽；✕ 關閉時 `ctx.entryDead='cancelled'` |
| 新增 `_restockEntryArm()`、`_restockEntryKill()`、`_restockEntryValid()` | — | 入口自己的有效性：未失效（`entryDead`）、未完成（`entryDone`）、仍擁有開啟紀錄（ALR2 `_restockCtxOwns(ctx)`）、會員未變（只允許一次「未登入 → 登入」首次辨識） |
| `_restockEntryClick(ctx)` | 進入不檢查；還原等待只看「按下當下的會員」；等待後直接開啟 | 處理中（`entryBusy`）不重入；入口開始檢查（`superseded_entry`）；還原等待的每次檢查都用 `_restockEntryValid`（含離頁暫停中，`superseded_entry_wait`）；等待結束後再檢查；依當下最新購物車決定目的地後、開窗前最後一次檢查（`superseded_entry_open`）；通過才設 `entryDone` 並開啟 |

「初始化已交棒給入口」與「入口已取消／被取代／完成」的區分：intent 的 `done` 只表示主流程已交棒；入口不使用 `_restockIntentValid()`，而是看 `ctx.entryDead`／`ctx.entryDone`。因此有效的延後入口照常開啟（V1～V11），失效的入口永久停止（E1～E12、M、U1）。

清理範圍：`_restockEntryKill()` 只在畫面上的提示仍包含本入口按鈕時才移除；不動較新的提示、其他 context、`_restockListCtx` 或登入接續紀錄（K1 驗證）。

會員規則沿用意圖：延後時記下的會員（`ctx.ms`）＋同步監聽；未登入時允許一次首次辨識（V9），其他任何變動（換會員、登出、A→B→A、清空後寫回）＝入口失效（M1～M5）。

未修改：主流程、晚到摘要、兩種重試入口、`_restockCtxMark()`（shown／displayed／cancelled 寫入保護）、分流、份數、去重、會員同步、詳情數量同步與編輯目標。儲存鍵與紀錄格式不變。

## 4. 新驗收（同一腳本；基準 09:53–09:56、候選 09:56–09:59 台北）

`scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-deferred-entry-supersession-guard-fix.js`。標籤：[R] 審核要求重現的 A／B／C；[P] 本輪延伸保護；[C] 有效控制組／既有保護；[V] 版本檢查。N／G 依基準實測。

每個被取代案例分別記錄：畫面開啟（購物車／清單）、`attempt_new` 增量、較新紀錄與 open_key 逐位元組比對、[REQ] 開啟請求增量、[DB] 測試資料庫點擊增量、[EV] `view_cart` 增量、購物車份數、登記份數。

| 案例 | 內容 | 標籤 | 基準 | 候選 |
|---|---|---|---|---|
| E1 | 情境 A：較新 shown 寫入後按舊按鈕 | R | ❌ | ✅ |
| E2 | 情境 B：購物車 4 份，還原等待中被取代 | R | ❌ | ✅ |
| E3 | 情境 C：只有其他商品，還原等待中被取代（清單） | R | ❌ | ✅ |
| E4／E5 | 較新紀錄 pending／cancelled | P | ❌ | ✅ |
| E6 | 較新的是不同通知 key（清單） | P | ❌ | ✅ |
| E7／E8 | 同一執行回合寫入後立即按（購物車／清單），不依賴輪詢 | P | ❌ | ✅ |
| E9 | 還原等待中被較新 pending 取代 | P | ❌ | ✅ |
| E10 | 提示移除後呼叫保留的舊處理器、點已脫離畫面的按鈕、連點 | P | ❌ | ✅ |
| E11 | 還原等待中離頁（隱藏＋pagehide）、被取代、結束還原、恢復 | P | ❌ | ✅ |
| E12 | liff.state 入口：較新 cancelled 後按舊按鈕 | P | ❌ | ✅ |
| V1 | 有效購物車入口（登記 7、購物車 4）→ 購物車維持 4 份 | C | ✅ | ✅ |
| V2／V3 | 有效清單入口（購物車空／只有其他商品）→ 清單置頂 | C | ✅ | ✅ |
| V10／V11 | 延後後、按下前加入 4 份／移除 → 購物車／清單 | C | ✅ | ✅ |
| V4／V5 | 還原等待中購物車變為有 4 份／移除 → 購物車／清單 | C | ✅ | ✅ |
| V6 | 還原等待中離頁、未被取代，恢復後接續一次 | C | ✅ | ✅ |
| V7 | 有效入口連點＋之後呼叫保留的舊處理器 → 只開一次 | C | ❌ | ✅ |
| V8 | liff.state 入口的有效延後入口 | C | ✅ | ✅ |
| V9 | 匿名延後後首次登入，入口仍有效 | C | ✅ | ✅ |
| M1／M2／M3／M5 | 按下前換會員／登出／快速 A→B→A／清空後寫回 A | C | ❌ | ✅ |
| M4 | 還原等待中換會員 | C | ✅ | ✅ |
| U1 | 按 ✕ 後呼叫保留的舊處理器、離頁再恢復 | C | ❌ | ✅ |
| K1 | 舊入口失效時只清理自己的入口，不移除較新的提示 | C | ❌ | ✅ |
| DG | 停止原因可辨認入口進入時／還原等待後被取代，且在開窗前留下 | C | ❌ | ✅ |
| VER | 版本檢查：診斷版本為 ALR3（不是業務缺口） | V | ❌ | ✅ |
| BZ／Z1 | 無 JavaScript 錯誤；真實 LINE／LINE Pay／Sandbox 0 次 | C | ✅ | ✅ |
| **合計** | 34 項 | | **13／21** | **34／0** |

基準失敗的 21 項：業務缺口 19 項（E1～E12、V7、M1、M2、M3、M5、U1、K1）、診斷停止原因 1 項（DG）、版本檢查 1 項（VER）。基準的業務缺口細節：

- E 類：全部「先開畫面」；購物車路徑 `view_cart` +1；ALR2 已保住紀錄與追蹤（增量 0）。
- V7：連點與保留的處理器使購物車重複開啟（`view_cart` 4 次），開啟請求與點擊仍為 1。
- M1／M2／M3／M5、U1：舊入口在會員變動或關閉後仍開啟，並計 1 次開啟（ALR2 的紀錄仍屬於本操作，所以會寫入）。
- K1：在基準是舊入口開出購物車而失敗（不是清錯提示）。

**首次紀錄保留**：本腳本較早的草稿第一次跑基準為 8 過／24 失敗（32 項）。差異是測試前置的缺陷：(1) 購物車空時 `openCartSheet()` 不算顧客操作，V2／V4（以及 E6／E8）沒有進入延後狀態，改為開關一般商品詳情；(2) V5 在還原等待中使用 `chgQty`，依既有規則被鎖定，改為直接設定購物車狀態，並新增 V10／V11（延後後以頁面函式改變購物車）。兩者在任何候選版執行前修正；最終腳本在基準完整重跑（13／21），再跑候選（34／0）。不是不穩定結果。

**測試層級與受控範圍**：瀏覽器實測、點實際的延後入口按鈕（不是 Node VM）。受控邊界：
- 「同一分頁較新的通知」：直接寫入 sessionStorage 的較新開啟紀錄，**不是兩個真實 LINE 文件**。
- 購物車還原狀態：直接設定 `_identityRestore.pending`（代表 Recovery／Handoff 還原進行中）；V4／V5 在還原期間直接設定頁面購物車內容（`chgQty` 依既有規則在還原中鎖定）。
- 生命週期：派送 pagehide／pageshow／visibilitychange，覆寫 `document.visibilityState`（事件模擬）。
- 商品對照 API 以路由暫停後放行；LINE SDK 替身不導向。
- 「顧客自行操作」以頁面既有 `openCartSheet`／`closeSheet` 或 `openProductDetail`／`ProductDetailModal.close` 執行。
- 未替換延後入口、有效性、歸屬、分流、取消、開啟紀錄等待測函式。
- [REQ] 是瀏覽器送出的請求數；[DB] 是測試資料庫實際列數；[EV] 是瀏覽器送出的 `view_cart` 事件數（不是資料庫數）。

## 5. 診斷

`ver=R54.4-C6.2-ALR3`。延後入口新增階段：`superseded_entry`（入口進入時）、`entry_wait_restore` → `superseded_entry_wait`（還原等待中／後）、`superseded_entry_open`（開窗前）、`entry_member_changed`、`entry_busy`、`entry_ignored_done`；停止原因沿用 `superseded`／`member_changed`。DG 驗證：E1、E2 的停止原因出現在任何 `cart_open`／`list_open`／`*_shown` 之前。不記錄網址、授權碼、state 或會員憑證。

## 6. 升級→回退→再升級（同一資料庫、同一來源、同一分頁並保留分頁狀態）

`scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-deferred-entry-supersession-guard-upgrade-rollback.js`：6／0（10:00）。每一步：(a) 失效入口、(b) 有效入口、(c) 還原等待中的入口被取代。

| 步驟 | 結果 |
|---|---|
| U0 ALR2 | (a)(c) 開出購物車、`view_cart` +1（缺口存在；紀錄與追蹤由 ALR2 保住）；(b) 開 1 次 |
| U1 ALR3 | 讀取 ALR2 留下的紀錄；(a)(c) 不開、紀錄不變、請求／點擊／`view_cart` +0；(b) 開 1 次；結構、登記、購物車與格式不變；未新增儲存鍵；檢視頁同時顯示 ALR2／ALR3 紀錄 |
| U2 回退 ALR2 | 讀取 ALR3 紀錄與診斷不出錯；(a)(c) 缺口恢復；(b) 正常 |
| U3 再升級 ALR3 | (a)(c) 受保護；(b) 開 1 次；登記與購物車不變 |
| UZ／UX | 無 JavaScript 錯誤；真實 LINE 0 次 |

每一步資料庫差異只有本腳本刻意產生的 `restock_notify_clicks`（基準快照取在基準再啟動一次之後，排除伺服器啟動時既有的 `orders` 整理）。

回退限制：回退 ALR2 後，延後入口被取代時會先開畫面（購物車路徑多送 `view_cart`），延後後換會員、按 ✕ 後再觸發保留的舊事件、連點入口也可能開啟或重複開啟；ALR2 的紀錄與追蹤保護、ALR1 的生命週期接續不受影響；不需清除資料或瀏覽器狀態。

## 7. 必須保留的行為（對照）

| 要求 | 驗證 |
|---|---|
| 有效延後入口正常開啟、不增加確認步驟 | V1～V3、V8、V9 |
| 等待期間加入／移除 → 購物車／清單 | V4、V5、V10、V11 |
| 通知商品在購物車（含部分 4／7）→ 購物車；只有其他商品／已移除 → 清單 | V1、V3、通知分流 44 項 |
| 不補足差額、不改份數、不進結帳 | 本輪每案核對 4 份／7 份；通知分流 44 項 |
| Android 離頁暫停與恢復接續；`pageshow`／恢復可見不建 attempt | V6、E11、ALR1 生命週期 30 項 |
| ALR2 晚到摘要、兩種重試、shown／displayed／cancelled 寫入保護 | ALR2 取代防護 33 項 |
| 同一回呼去重、不同新回呼、會員變動與 A→B→A | 回呼識別 37 項、會員同步、M1～M5 |
| 詳情數量同步、編輯目標、一起加入重新確認 | 數量同步、編輯目標套件 |

## 8. 回歸（候選依序；基準成對）

候選 10:01–10:41、基準 10:42–11:22（台北，同一腳本依序執行）。

| 腳本 | 基準 ALR2 | 候選 ALR3 |
|---|---|---|
| ALR2 取代防護 `restock-late-identity-supersession-guard-fix` | 33／0 | 33／0 |
| ALR1 生命週期 `restock-android-lifecycle-resume-fix` | 30／0 | 30／0 |
| 回呼識別 `restock-callback-identity-timeout-fallback-dedupe-fix` | 37／0 | 37／0 |
| 通知分流 `restock-notice-cart-routing-reopen-fix` | 44／0 | 44／0 |
| 會員同步失效 `restock-member-change-sync-invalidation-fix` | 17／0 | 17／0 |
| 回呼摘要與取消保護 `restock-callback-digest-intent-lifecycle-fix` | 17／0 | 17／0 |
| 重新整理／返回／登入接續與重試 `restock-reopen-login-attempt-fix` | 11／0 | 11／0 |
| 詳情數量同步與通知接續 `detail-cart-qty-sync-restock-liff-resume-fix` | 41／0 | 41／0 |
| 編輯目標保留與回呼去重 `detail-edit-target-preserve-restock-callback-dedupe-fix` | 29／0 | 29／0 |
| 日期與通知意圖 `restock-date-intent-lifecycle-fix` | 27／0 | 27／0 |
| 通知入口與事件 `restock-entry-card-detail-ui-fix` | 34／0 | 34／0 |
| **合計** | **320／0** | **320／0** |

11 支逐項結果兩版相同。唯一的文字差異在回呼識別 D20 的項目名稱：它列出本次掃描的送出請求筆數（基準 493 筆、候選 494 筆），兩版都通過。本輪沒有不穩定結果，未重跑。

既有業務斷言：**未修改任何一項**。未執行：與延後入口無相依的付款、LINE Pay、結算、後台、POS、多店套件。

## 9. 修改檔案與相容性

| 檔案 | 說明 |
|---|---|
| `public/line-order.html` | 唯一產品變更（+66／−11 行，3 個區塊） |
| `scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-deferred-entry-supersession-guard-fix.js` | 新驗收（34 項） |
| `scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-deferred-entry-supersession-guard-upgrade-rollback.js` | 升級回退（6 項） |
| `docs/R54_4_MBV2_HF1_C6_2_RESTOCK_DEFERRED_ENTRY_SUPERSESSION_GUARD_FIX/` | 本報告、測試結果、檔案清單、營運指引 |

後端、資料表、付款、環境變數、購物車保存格式：未變更。儲存鍵與紀錄格式未調整；入口狀態只在記憶體，ALR2／ALR3 可互讀（第 6 節）。

## 10. 手機驗收步驟（部署測試環境後；Android 主要、iPhone 對照）

1. 開 `…?store_id=<店別>&restock_diag=1`，確認最新紀錄顯示 `版本 R54.4-C6.2-ALR3`。
2. 購物車沒有通知商品 → 點通知 → 開「我的補貨登記」且該商品置頂。
3. 加入 4 份 → 關閉 → 再次點通知 → 直接開購物車，**維持 4 份**（不補成 7）。
4. 移除該商品 → 再次點通知 → 回到「我的補貨登記」。
5. 延後入口被取代：點通知後在畫面載入期間先自行打開再關閉購物車，讓頁面出現「你有一則補貨通知。［查看…］」；不要按，改點一則較新的通知（或同一則再點一次）並讓它開啟完成；返回舊頁面再按舊的「查看…」→ **舊畫面不再跳出**，計數只增加較新的那一次；診斷可能出現 `superseded_entry`（正常）。
6. 每一步後複製診斷碼，記錄「版本」「離頁」「停止」「錯誤」「生命週期」。

## 11. 未執行與限制

- 未做：Android／iPhone 真機、真實 LINE 內建瀏覽器與 SDK、兩個真實 LINE 文件、本腳本內的真實 Recovery／Handoff 還原流程（以受控還原狀態代替）、真實往返快取凍結、LINE Pay／Sandbox、正式資料、部署、C6.3。
- 較新的操作以本分頁開啟紀錄的內容是否改變判斷（沿用 ALR2）；其他分頁、其他裝置不在保護範圍。
- 延後入口的會員規則比 ALR2 嚴格：延後後任何會員變動（首次辨識除外）都使入口失效，顧客可從頁首或購物車手動進入。
- 本輪缺口在本機以受控邊界重現，不能據此斷言 Android 真機漏開的原因。

## 12. 最終套件

| 項目 | 值 |
|---|---|
| ZIP | `P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_RESTOCK_DEFERRED_ENTRY_SUPERSESSION_GUARD_FIX_APP_ROOT.zip` |
| SHA-256／大小／檔案數／ZIP 項目數 | 見交付版 FINAL_REPORT.md（套件不能包含自身雜湊） |
| Manifest | 1,517 筆＋3 份自我參照（本輪 `00_FINAL_REPORT.md`、`01_TEST_RESULTS.json`、`02_FILE_MANIFEST.json`；ALR2 那三份在本版是一般檔案，列入 manifest） |
