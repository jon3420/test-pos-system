# R54.4／MBV2-HF1-C6.2 選定供應日期保留與通知開啟生命週期補修 — 最終報告

> 本輪只在隔離測試環境作業：沒有部署、沒有操作正式資料、沒有真實 LINE／LINE Pay／Sandbox 請求（各驗收的外部呼叫斷言皆為 0），沒有讀取正式憑證或更換 `JWT_SECRET`，沒有進行 C6.3。本輪基準本身也尚未獲准部署。
> **沒有真機與真實 LINE 登入驗收，不能視為已完成上線驗證**（第 10 節）。

## 1. 結論摘要

- **缺口 A（選定日期沒有保留）已修正**：一起加入實際採用的供應日期成為購物車的日期意圖，購物車摘要、結帳、關閉再開、繼續選購、重新整理都保留；目前方式在該日不可用時保留日期並提示「改為外送／改選其他日期」，不默默換日或換方式；日期失效時提示重新確認並擋下送單；今日／預購額度改依本次實際日期判定。
- **缺口 B（關閉後舊通知查詢重新開啟）已修正**：通知自動開啟改為可取消的意圖；顧客關閉清單、自行開清單或等待期間換會員後，舊的商品對照回應（成功／502／非 JSON／逾時）都不再開清單、不顯示舊入口、不標記已開啟、不記錄開啟。
- **只改一個產品檔** `public/line-order.html`；其餘 238 個核心檔案與基準逐檔 SHA-256 相同；沒有資料表、設定或環境變數變更（空資料庫 246 物件、結構雜湊 `a8fe3e31656f91ff`）。購物車保存資料新增選用欄位 `date_intent`（舊版忽略）。
- **新驗收**（同一份腳本）：修正版 **27／0**；基準 12／15——15 個 N 項全部以實際日期或畫面行為失敗（沒有例外）；12 個 G 項兩版都通過。候選版全新解壓重跑 27／0。
- **上一輪 26 項驗收**：基準與修正版都 26／0（候選版全新解壓也 26／0）。
- **升級／回退**：本輪腳本（同一資料庫＋同一瀏覽器來源）5／0；上一輪升級腳本在兩版各 5／0。
- **87 個既有套件成對回歸**：85 個兩版逐項相同；2 個是執行時段／暫存檔造成，同時段或清除暫存後兩版相同。第一次成對執行時發現我改寫的 `onDateChange()` 觸發一條既有靜態比對失敗，已改回原樣（不修改既有斷言）並重跑全部 87 套件。**本輪沒有修改任何既有斷言。**

## 2. 基準核對

| 項目 | 預期 | 實測 |
|---|---|---|
| 檔案 | `P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_RESTOCK_LINK_DEMAND_LIST_DEFER_FULFILLMENT_FIX_APP_ROOT.zip` | 本次訊息沒有附 ZIP；使用工作區留存的上一輪交付檔（雜湊等全部相符） |
| SHA-256 | `20a7eef4c03450233d432e46bd10bcb9cdfbecf2c4eb1d0e9a02bedfb4747506` | 相同 |
| 大小 | 21,027,058 bytes | 21,027,058 |
| 檔案數／ZIP 項目數 | 1,217／1,287 | 1,217／1,287 |
| ZIP 安全路徑 | — | 無絕對路徑、`..`、反斜線、符號連結 |
| 排除項目 | — | 無 `.env`、資料庫、`node_modules`、`.git`、log、測試暫存 |
| Manifest | 1,214 筆＋3 份自我參照 | 1,214 筆逐筆大小與 SHA-256 相符；未列入者恰為上一輪 00／01／02 |
| 空資料庫啟動 | — | health 200、顧客頁 200、246 物件、結構雜湊 `a8fe3e31656f91ff` |

從同一份 ZIP 分別解壓未修改基準樹與工作樹並各自 `npm ci`。基準樹只加入本輪新驗收腳本（測試檔）。

## 3. 缺口 A：根因與修正

### 3.1 根因（實際追查）

| 環節 | 基準行為 |
|---|---|
| `_pdBundleModel()` | 依每種方式算出實際日期並分組，`model.sel` 是顧客選的日期——**只用來篩選可勾選的列** |
| `_pdBundleSubmit()` → `_pdAddQty()` | 只傳估算用代表方式 `mode`；額度桶（今日／預購）由 `checkCartIncrement()` → `_isCartFutureDateSelected()` 依**頁面 `#pDate` 目前的值**判斷，不是本次日期 |
| 加入後 `openCartSheet()` → `refreshDateSelectorForCart()` | 以**目前方式**判斷 `needsNextDay`，`buildDateSelector(true, mode)` 重建日期清單後強制選 `findNextAvailableDate(currentMode)` |
| `buildDateSelector()` | 只認 `fulfillmentFormState[mode].date` 或第一個可選日；外帶在 D＋1 公休時，D＋1 是 disabled 選項 |
| `persistCart()`／`restoreCart()` | 只保存 `pickup_date`；還原時日期若不是目前方式的可選日，就改成第一個可選日 |

所以選定日期沒有任何地方一路帶到購物車：外帶模式選 D＋1 → 購物車變 D＋2；外送模式選 D＋2 → 變 D＋1。另一個連帶問題：日期選單停在未來日時，一起加入「今日」供應的商品會以預購額度驗證（A11 重現：今日額度 3、登記 5；日期選單停在 D＋3 時，基準以預購額度驗證並加入 5 份，購物車日期卻是今日——今日訂單超過今日額度）。

### 3.2 修正（`public/line-order.html`）

| 位置 | 修改 |
|---|---|
| `_isCartFutureDateSelected()`、`_pdWithMode(mode, fn, date)`、`_pdPolicyRow(…, date)`、`_pdAddQty(opts.date)` | 估算與加入時以**本次實際日期**決定今日／預購額度（`_cartPolicyDate` 只在回呼內有效、隨即還原） |
| `_pdBundleSubmit()` | 加入成功後把實際日期記為購物車日期意圖 `_cartDateIntent`（附該日期可用的方式，只作提示，**不是取餐方式的選擇**）；購物車原本已有選定的未來日期時，保留那個日期 |
| `buildDateSelector()` | 有意圖時優先採用；目前方式在該日不可用 → 保留意圖、日期欄顯示「M/D（請調整取餐方式或日期）」且不提供可送出的值、時段清空並作廢舊時段回應，顯示提示框 |
| `refreshDateSelectorForCart()` | 有意圖時不再強制改成目前方式的下一個可用日 |
| `persistCart()`／`restoreCart()`／`clearCartStorage()` | 保存選用欄位 `date_intent`；還原時驗證格式與是否已過；清空、成立訂單即清除 |
| `onDateChange()` | 顧客手動改日期 → 以顧客選擇為準並清除意圖 |
| `submitOrder()` | 意圖不相容或失效時擋下並說明（另有既有「請選擇日期」與後端驗證） |
| 新增 `#cartDateIntentBox`（購物車摘要）、`#dateIntentBox`（結帳日期欄下方） | 「你選的 M/D 外帶自取不提供／已無法取餐」＋「改為外送」「改選其他日期／重新選擇日期」 |
| 新增 `_dateSelectableForMode()`、`_cartDateModeOk()` | 與 `buildDateSelector()` 相同的日期規則（每週公休、指定店休、營業時間、營業行事曆、可預約天數、今日是否仍可服務）＋每項商品在該方式的支援與今日／預購可售 |

### 3.3 最終行為

1. 一起加入採用的實際日期（顧客明確選的，或唯一可用日期）成為購物車日期，購物車摘要、結帳、關閉再開、繼續選購返回、重新整理都保留。
2. 目前方式在該日不可用：保留日期、提示這天可用哪些方式，提供「改為 X」與「改選其他日期」；不默默改日、改方式、移除商品或減量；未調整前沒有可送出的日期，送出也會被擋下。
3. 切換取餐方式：同日期可用就保留並重新載入時段；不可用就提示調整。舊的時段回應不覆蓋較新的選擇（既有 render token，加上不相容時主動作廢）。
4. 日期真正失效（店休、超出範圍、商品不再可預約）：提示重新確認、不默默換日；後端同樣拒絕以失效日期送單。
5. 額度：依本次實際日期驗證今日或預購額度；部分加入、登記差額、加購事件份數沿用既有規則。
6. 已有購物車：沿用購物車的方式與日期，原本選定的未來日期不被需預約商品改寫。沒有經過一起加入的一般流程不變。

## 4. 缺口 B：根因與修正

### 4.1 根因

`_initRestockDeepLink()` 依序等待 Gate、會員辨識（最多 4 秒）、商品對照（`product-ref`，最多 6 秒），等完後只檢查 `_pageLeaving`，然後 `_restockMarkOpened()` → 若畫面不忙就 `openMyDemandsSheet({restock})`。顧客在等待期間自己開清單並關閉後，畫面已不忙，所以舊回應（成功、失敗或逾時都一樣）會把清單再開一次，並在清單顯示後記錄通知開啟。上一輪的 A8 保護的是**清單已開啟後**的本人登記讀取，沒有涵蓋這個更早的等待階段；等待期間換會員也會替新會員開清單並記錄。

### 4.2 修正

| 位置 | 修改 |
|---|---|
| `_initRestockDeepLink()` | 開始時建立開啟意圖 `{gen, ms0}`（`_restockOpenIntent`）；每個 await 後以 `_restockIntentAlive()` 重新確認；失效即結束，只移除自己顯示的「正在開啟…」提示 |
| `_restockIntentAlive()` | 意圖被取消、被新意圖取代、離頁、或等待期間換成另一位會員／登出 → 失效；未登入 → 首次辨識屬同一次開啟 |
| `closeDemandSheet()` | 顧客主動關閉 → 取消較早尚未完成的自動開啟 |
| `openMyDemandsSheet()`（非通知入口） | 顧客自行開清單 → 取消較早的自動開啟（不再搶這個畫面） |
| 副作用順序 | `_restockListCtx`、`_restockMarkOpened()`、`_restockNoticeWithList()`、開清單、`_restockListShown()`／開啟紀錄，全部移到意圖確認有效之後 |

取消只作用在那一次較早的意圖；沒有永久旗標。登入接續（`restock_list_pending_<店別>`）只由清單實際顯示或顧客關閉時清除，失效流程不會碰。Recovery／Handoff 仍最先判斷。

## 5. 新驗收（同一份腳本、同一組業務斷言）

腳本：`scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-date-intent-lifecycle-fix.js`。修正版 **27／0**；基準 12／15；候選版全新解壓、`npm ci` 後 27／0。

- 時鐘：瀏覽器、伺服器、資料庫同一真實時鐘（`C4_CLOCK_OFFSET_MS=0`）。所有日期由測試日 D 推導：外帶公休日＝D＋1 的星期，因此外帶下一個可供應日 D＋2、外送 D＋1；訂單用 D＋2 的 12:00，不依賴執行時刻（本次 D＝2026-11-25）。
- 層級：[BR] 本機 Chrome 實際點擊、受控回應（暫停、放行、502、`text/html` 非 JSON、不回應逾時）；[API] 正式下單路由（現金、隔離資料庫）；[DB] 讀資料庫檔。沒有替換範圍判定函式、沒有直接設定「失效」、沒有只檢查停用按鈕。
- 如實歸類：A7a（外帶 D＋2）在基準因外帶第一個可用日恰為 D＋2 而通過 → 歸 G；A10 原先混入缺口 A 的日期，改用今日商品使其只驗證既有的時段競態防護（G）。
- N 項都核對實際結果：購物車 `#pDate` 實際值、`localStorage` 保存資料（`pickup_date`／`order_mode`／`date_intent`）、提示是否可見與按鈕、正式下單 API 成立訂單的方式／日期／時段／商品／份數、通知開啟資料表與網路事件。

| 項目 | 類型 | 修正版 | 基準 |
|---|---|---|---|
| A1 [BR] 原模式外帶、選外送可用的較早日期 D＋1（2026-11-26）：加入後購物車保留 D＋1（不改成 D＋2、不偷改成外送），並提示此日期可用外送、提供調整入口 | N | PASS | FAIL |
| A1b [BR] 按「改為外送」：取餐方式改為外送、日期維持 D＋1、時段可選，提示消失；保存資料同步 | N | PASS | FAIL |
| A7b [BR] 切換取餐方式、同日期不可用（外帶 D＋1 公休）：保留 D＋1 並提示調整，不默默換成 D＋2；未調整前沒有可送出的日期 | N | PASS | FAIL |
| A7c [BR] 按「改選日期」：由顧客明確改用外帶可用日期（D＋2），提示消失、日期意圖清除 | N | PASS | FAIL |
| A2 [BR] 原模式外送、選較晚日期 D＋2（2026-11-27）：加入後購物車保留 D＋2（不改成 D＋1），外送該日可用、時段可選 | N | PASS | FAIL |
| A5 [BR] 關閉再開購物車、繼續選購（再加一般品）後返回、前往結帳：日期一律 D＋2、方式外送 | N | PASS | FAIL |
| A6 [BR] 重新整理還原購物車：日期仍 D＋2、方式外送、商品與份數正確（不無提示改日） | N | PASS | FAIL |
| A7a [BR] 切換取餐方式、同日期可用（外帶 D＋2）：日期保留 D＋2，時段重新載入 | G | PASS | PASS |
| A9 [BR][API] 店家把所選日期設為店休：重新整理後提示重新確認日期並提供入口、不默默改成其他日期；後端拒絕以失效日期送單 | N | PASS | FAIL |
| A3 [BR][API][DB] 選定日期與原模式相容（外帶 D＋2）：正常加入；實際畫面結帳送出後，成立訂單的方式、日期、時段、商品與份數與顧客最後確認內容一致；訂單成立後沒有殘留日期意圖 | G | PASS | PASS |
| A4 [BR] 只有一個供應日期（今日）：不出現日期選擇、直接加入；購物車日期為今日、方式不變 | G | PASS | PASS |
| A8 [BR] 已有商品、已選日期（D＋3）的購物車：一起加入需預約的登記商品後，購物車日期仍是 D＋3、既有商品與方式不變 | N | PASS | FAIL |
| A10 [BR] 切到外帶的時段回應被延遲、顧客又切回外送：晚到的外帶回應不覆蓋，最後仍是外送（今日） | G | PASS | PASS |
| A11 [BR] 額度依實際供應日期：今日供應的限量品以今日額度驗證（只加入 3、其餘 2 保留），購物車日期為今日；加購事件只記 3 份（不以預購額度加入再只改日期） | N | PASS | FAIL |
| B1 [BR][DB] 商品對照回應暫停→顧客自行開清單→關閉→舊回應（成功）：不再開啟清單、不顯示舊通知入口、不記錄通知開啟；沒有瀏覽、加購或下單事件 | N | PASS | FAIL |
| B2a [BR][DB] 商品對照回應暫停→顧客自行開清單→關閉→舊回應（失敗（502））：不再開啟清單、不顯示舊通知入口、不記錄通知開啟；沒有瀏覽、加購或下單事件 | N | PASS | FAIL |
| B2b [BR][DB] 商品對照回應暫停→顧客自行開清單→關閉→舊回應（非 JSON）：不再開啟清單、不顯示舊通知入口、不記錄通知開啟；沒有瀏覽、加購或下單事件 | N | PASS | FAIL |
| B2c [BR][DB] 商品對照回應暫停→顧客自行開清單→關閉→舊回應（逾時（不回應））：不再開啟清單、不顯示舊通知入口、不記錄通知開啟；沒有瀏覽、加購或下單事件 | N | PASS | FAIL |
| B3 [BR][DB] 沒有取消操作：有效通知直接開啟清單（本次通知置頂），記錄 1 次開啟 | G | PASS | PASS |
| B4 [BR] 清單已開啟、本人登記仍在等待時關閉：晚到回應不重新開啟（原 A8 防護維持） | G | PASS | PASS |
| B5 [BR] 舊通知失效後，顧客主動按頁首「我的補貨登記」：清單正常開啟並顯示本人登記 | G | PASS | PASS |
| B6 [BR] 顧客自行開啟的清單仍開著、舊通知回應晚到：不覆蓋目前畫面、不記錄舊通知開啟，也不清除較新的登入接續紀錄 | G | PASS | PASS |
| B7 [BR][DB] 等待商品對照期間開購物車／商品詳情／切換會員：舊流程不搶畫面；不在身分切換後替新會員開啟或記錄舊通知 | N | PASS | FAIL |
| B8 [BR][DB] 未登入點通知 → LINE 登入返回：開啟本人清單並記錄 1 次；重新整理不重複 | G | PASS | PASS |
| B9 [BR] Recovery 還原優先：通知不開啟清單 | G | PASS | PASS |
| BZ [BR] 前台沒有 JavaScript 錯誤（外部主機皆被攔截：https://static.line-scdn.net） | G | PASS | PASS |
| Z1 [G] 外部呼叫：真實 LINE／LINE Pay／Sandbox 0 次 | G | PASS | PASS |

### 5.1 日期選擇 → 購物車 → 還原 → 結帳 → 訂單的完整證據（修正版實際值，D＝2026-11-25）

| 步驟 | 方式 | `#pDate` | 保存 `pickup_date`／`date_intent` | 畫面 |
|---|---|---|---|---|
| A1 外帶模式選 D＋1（11/26）加入 | 外帶（未被偷改） | `''`（顯示「11/26（請調整取餐方式或日期）」） | `''`／`2026-11-26` | 「你選的 明日 11/26 外帶自取不提供」＋「改為外送」「改選其他日期」 |
| A1b 按「改為外送」 | 外送 | `2026-11-26`、時段可選 | `2026-11-26`／`2026-11-26` | 提示消失 |
| A7b 切回外帶 | 外帶 | `''` | 意圖仍 `2026-11-26` | 再次提示，未默默改為 11/27 |
| A7c 按「改選其他日期」 | 外帶 | `2026-11-27` | 意圖清除 | 由顧客明確改日 |
| A2 外送模式選 D＋2（11/27）加入 | 外送 | `2026-11-27`（基準：11/26） | `2026-11-27` | — |
| A5 關閉再開／繼續選購加一般品後返回／前往結帳 | 外送 | 三次皆 `2026-11-27` | 同 | 進入結帳階段 |
| A6 重新整理還原 | 外送 | `2026-11-27`、商品 961×1＋965×1 | 同 | — |
| A9 店家把 11/27 設店休後重新整理 | 外帶 | `''` | 意圖保留 | 「你選的 11/27 已無法取餐」＋「重新選擇日期」；正式 API 以 11/27 送單被拒（基準：默默改成 11/28、無提示） |
| A3 外帶選 D＋2 → 實際畫面結帳（現金） | 外帶 | `2026-11-27`、12:00 | — | 成立訂單：外帶、`2026-11-27 12:00`、商品 962×2；訂單成立後沒有殘留日期意圖（兩版相同，G） |
| A8 已有一般品、顧客選 D＋3 → 一起加入需預約商品 | 外送 | 仍 `2026-11-28`（基準被改成 11/26） | `2026-11-28` | — |
| A11 日期選單停在 D＋3、一起加入今日供應的限量品（今日額度 3、登記 5） | 外帶 | `2026-11-25` | — | 本次可加入 3、其餘 2 保留；加購事件 3 份（基準：以預購額度驗證加入 5 份，購物車日期為今日） |

### 5.2 通知取消後舊回應的證據（修正版）

| 項目 | 時序 | 結果 |
|---|---|---|
| B1 | 暫停 `product-ref` → 頁首開清單 → ✕ 關閉 → 放行**成功**回應 | 清單不再開啟、無「查看我的補貨登記」入口、開啟紀錄 0、`track/open` 請求 0、無瀏覽／加購／下單事件（基準：重新開啟並記錄 1 次） |
| B2a | 同上，回應改為 **502** | 同上 |
| B2b | 同上，回應改為 **200 `text/html`（非 JSON）** | 同上 |
| B2c | 同上，**永不回應**（等過 6 秒上限） | 同上 |
| B7 | 等待期間開購物車／開商品詳情／**換成另一位會員** | 不搶畫面；換會員時不替新會員開清單、開啟紀錄 0（基準：替新會員開啟並記錄 1 次） |
| B3／B4／B5／B6／B8／B9 | 未取消的正常通知、原 A8、取消後主動重開、新開啟中舊回應先到（不覆蓋、不清掉較新的登入接續紀錄）、未登入→登入返回＋重新整理防重、Recovery 優先 | 兩版都通過 |

### 5.3 上一輪驗收與升級／回退

- 上一輪 `…restock-link-demand-list-defer-fulfillment-fix.js`（26 項，含原 B6、A8）：基準 26／0、修正版 26／0、候選版 26／0。
- 本輪 `…restock-date-intent-lifecycle-upgrade-rollback.js`（`R548U_OLD_ROOT`＝本輪基準；同一資料庫、同一埠＝同一 localStorage）：**5／0**（候選版 5／0）。

| 步驟 | 結果 |
|---|---|
| U0 基準：舊格式購物車（無 `date_intent`）還原為外帶 D＋2 | PASS |
| U1 升級：結構不變；舊格式照常還原；含 `date_intent` 的購物車重新載入保留 D＋1 並提示，改外送後 D＋1、保存同步 | PASS |
| U2 回退：購物車商品與方式保留；舊版忽略並在重新保存時移除 `date_intent` | PASS |
| U3 再升級：結構與最初相同；被舊版改寫的購物車**不會**恢復意圖（限制）；清空後新購物車不帶舊意圖；無頁面錯誤 | PASS |
| Z 真實 LINE 0 | PASS |

- 上一輪 `…restock-link-demand-list-defer-fulfillment-upgrade-rollback.js`（`R547U_OLD_ROOT`＝FIRST_LOGIN_ASYNC_SCOPE_FIX）：基準 5／0、修正版 5／0。

## 6. 修改前後畫面（ZIP 內 `docs/…/screenshots/`；`baseline_` 前綴為未修改基準同一步驟；桌面 Chrome 以 390×844 模擬）

| 檔名 | 修正版內容 | 基準對照 |
|---|---|---|
| `a1_takeout_pick_d1_cart.png` | 外帶模式選 11/26：保留日期、提示可外送、兩個調整按鈕 | 日期被改成 11/27、無提示 |
| `a1_after_switch_delivery.png` | 改為外送後 11/26、時段可選 | — |
| `a7_switch_back_takeout_conflict.png` | 切回外帶：再次提示，不默默換日 | — |
| `a2_delivery_pick_d2_cart.png` | 外送模式選 11/27：保留 11/27 | 被改成 11/26 |
| `a6_reload_restore.png` | 重新整理後仍 11/27 | 11/26 |
| `a9_date_invalidated.png` | 店休後「已無法取餐」＋「重新選擇日期」 | 默默改日 |
| `a3_checkout_submitted.png` | 結帳完成（外帶 11/27 12:00） | 相同（G） |
| `b1_after_late_ref_success.png` | 關閉後舊回應到達：畫面維持關閉 | 清單被重新打開 |

## 7. 回歸逐項結果

### 7.1 87 個既有套件成對比較

基準＝未修改基準樹；修正版＝最終產品程式（`public/line-order.html` SHA-256 `2d041a2b1b1fab3a89f2247b97a07903b6980a5394b7fd31d1d24561332b0c41`）。本輪沒有修改任何既有測試或斷言。

| 套件 | 修正版（最終產品）通過／失敗（結束碼） | 基準 通過／失敗（結束碼） | 逐項相同 | 說明 |
|---|---|---|---|---|
| `smoke-r54-4-mbv2-hf1-c6-2-first-login-async-scope-fix.js` | 16／0（0） | 16／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-first-login-async-scope-upgrade-rollback.js` | —（2） | —（2） | 是 | 未執行：需要歷史版本目錄（兩版同樣以結束碼停止） |
| `smoke-r54-4-mbv2-hf1-c6-2-payment-auth-conversion-async-scope-fix.js` | 50／0（0） | 50／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-payment-auth-conversion-async-scope-upgrade-rollback.js` | —（2） | —（2） | 是 | 未執行：需要歷史版本目錄（兩版同樣以結束碼停止） |
| `smoke-r54-4-mbv2-hf1-c6-2-payment-return-cart-flow-analytics-fix.js` | 37／6（1） | 44／0（0） | 否 | 時鐘相依（既有）：第一次成對執行兩版都 44／0；候選版重跑時已過時段，兩版同時段都是 37／6（B4～B7、B10、B11 相同）；以 C4_CLOCK_OFFSET_MS=0 成對重跑兩版都 44／0 |
| `smoke-r54-4-mbv2-hf1-c6-2-payment-return-cart-flow-analytics-upgrade-rollback.js` | —（2） | —（2） | 是 | 未執行：需要歷史版本目錄（兩版同樣以結束碼停止） |
| `smoke-r54-4-mbv2-hf1-c6-2-demand-cart-order-settlement.js` | 44／0（0） | 44／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-upgrade-rollback.js` | —（2） | —（2） | 是 | 未執行：需要歷史版本目錄（兩版同樣以結束碼停止） |
| `smoke-r54-4-mbv2-hf1-c6-2-durable-recovery-fix.js` | 22／0（0） | 22／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-durable-recovery-upgrade-rollback.js` | —（2） | —（2） | 是 | 未執行：需要歷史版本目錄（兩版同樣以結束碼停止） |
| `smoke-r54-4-mbv2-hf1-c6-2-state-edge-fix.js` | 31／0（0） | 31／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-state-edge-upgrade-rollback.js` | —（2） | —（2） | 是 | 未執行：需要歷史版本目錄（兩版同樣以結束碼停止） |
| `smoke-r54-4-mbv2-hf1-c6-2-legacy-review-scan-fix.js` | 11／0（0） | 11／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-legacy-review-scan-upgrade-rollback.js` | —（2） | —（2） | 是 | 未執行：需要歷史版本目錄（兩版同樣以結束碼停止） |
| `smoke-r54-4-mbv2-hf1-c6-auto-restock.js` | 24／0（0） | 24／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-upgrade-rollback.js` | 0／1（1） | 0／1（1） | 是 | 未執行：需要歷史版本目錄（兩版同樣以結束碼停止） |
| `smoke-r54-4-mbv2-hf1-c6-1-auto-guard-recovery.js` | 29／0（0） | 29／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-1-pause-claim-release.js` | 29／0（0） | 29／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-1-pause-claim-release-upgrade-rollback.js` | 0／1（1） | 0／1（1） | 是 | 未執行：需要歷史版本目錄（兩版同樣以結束碼停止） |
| `smoke-r54-4-mbv2-hf1-c6-1-restock-list-auto-toggle-ui.js` | 40／0（0） | 40／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-1-restock-list-ui-timing-fix.js` | 28／0（0） | 28／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-1-upgrade-rollback.js` | 0／1（1） | 0／1（1） | 是 | 未執行：需要歷史版本目錄（兩版同樣以結束碼停止） |
| `smoke-r54-4-mbv2-hf1-c5-1-consistency.js` | 61／0（0） | 61／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-2-payment-recovery.js` | 33／0（0） | 33／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-3-payment-guard.js` | 25／0（0） | 25／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-3-upgrade.js` | 0／1（1） | 0／1（1） | 是 | 未執行：需要歷史版本目錄（兩版同樣以結束碼停止） |
| `smoke-r54-4-mbv2-hf1-c5-4-payment-ui-popup.js` | 27／0（0） | 27／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-4-1-popup-payment-status-refresh.js` | 19／0（0） | 19／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-4-1-timing-fix.js` | 11／0（0） | 11／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-4-2-payment-guard-time-merge.js` | 22／0（0） | 22／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-4-2-payment-response-timing.js` | 18／0（0） | 18／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-4-2-popup-establishment-taipei-time.js` | 29／0（0） | 29／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-4-2-payment-guard-upgrade-rollback.js` | 0／1（1） | 0／1（1） | 是 | 未執行：需要歷史版本目錄（兩版同樣以結束碼停止） |
| `smoke-r54-4-mbv2-hf1-c5-4-2-upgrade-rollback.js` | 0／1（1） | 0／1（1） | 是 | 未執行：需要歷史版本目錄（兩版同樣以結束碼停止） |
| `smoke-r54-4-mbv2-hf1-c5-4-upgrade-rollback.js` | 0／1（1） | 0／1（1） | 是 | 未執行：需要歷史版本目錄（兩版同樣以結束碼停止） |
| `smoke-r54-4-mbv2-hf1-c5-restock-conversion.js` | 38／4（1） | 38／4（1） | 是 | 時鐘相依（既有，見上一輪 8.3）：兩版同時段結果相同 |
| `smoke-r54-4-mbv2-hf1-c1-preorder-status.js` | 93／0（0） | 93／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c3-sale-status-demand.js` | 328／4（1） | 328／4（1） | 是 | 時段相依（既有）：兩版同時段結果相同 |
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
| `smoke-r54-4-mbv2-system-regression.js` | —（0） | —（0） | 是 | 兩版結果相同（不輸出計數，結束碼 0） |
| `run-r54-4-mbv2-ui.js` | 19／0（0） | 19／0（0） | 是 | 兩版結果相同 |
| `smoke-r48-popup-order-ui-browser.js` | —（1） | —（1） | 是 | 兩版相同：R_FATAL（既有） |
| `static-audit-r48-popup-order-ui.js` | 24／13（1） | 25／12（1） | 否 | 既有 12 失敗。候選版重跑時多出 S36（回歸期間其他套件寫入工作樹的暫存 data/pos.db，不在套件內）；移除後兩版都是 25／12、失敗項相同 |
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
| `smoke-cart-delivery-live-refresh.js` | 60／0（1） | 60／0（1） | 是 | 兩版相同：60 通過後模組載入錯誤（既有） |
| `smoke-hotfix30-b5-r5-cart-order-hours.js` | 55／0（0） | 55／0（0） | 是 | 兩版結果相同 |
| `smoke-hotfix26-f2.js` | 22／3（1） | 22／3（1） | 是 | 既有 3 失敗。第一次成對執行時修正版多 1 項（onDateChange 一行式靜態比對）→ 改回原樣後重跑：兩版都 22／3、失敗項相同（見 7.3） |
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

### 7.2 補充成對執行

| 套件 | 情況 | 基準 | 修正版 |
|---|---|---|---|
| PAYMENT_RETURN_CART_FLOW_ANALYTICS_FIX | 第一次成對執行（同時段） | 44／0 | 44／0（當時產品版本 `fe016d38…`，與最終版只差 7.3 的一行） |
| 同上 | 18:18 同時段重跑（既有時鐘相依） | 37／6 | 37／6（相同 6 項） |
| 同上 | `C4_CLOCK_OFFSET_MS=0` | 44／0 | 44／0 |
| static-audit-r48 | 移除回歸期間寫入工作樹的暫存 `data/pos.db` 後 | 25／12 | 25／12 |

### 7.3 回歸中發現並處理的問題

第一次成對執行（產品 `fe016d38…`）只有 `smoke-hotfix26-f2.js` 不同：它以正規式比對 `onDateChange()` 必須是原本的一行式，我在函式內加入「清除日期意圖」使比對失敗（基準 22／3、修正版 21／4）。處理方式：**不改既有斷言**，把 `onDateChange()` 還原為逐字原樣，改以 document 捕獲階段的 `change` 監聽（只對 `#pDate` 的使用者變更）清除意圖。之後以最終產品重跑全部 87 套件、新驗收、上一輪驗收與兩個升級腳本，結果如上。

## 8. 未修改的重要模組（逐檔雜湊證據）

`server.js`、`package.json`、`package-lock.json`、`routes/`、`utils/`、`middleware/`、`services/`、`public/`（除 `public/line-order.html`）共 **238 個檔案**兩版 SHA-256 相同（逐檔清單在 `TEST_RESULTS.json` 的 `unchanged_module_hashes`）。重點：

| 模組 | 用途 | SHA-256（兩版相同） |
|---|---|---|
| `utils/orderActionToken.js` | 本人付款憑證 | `dd732dbd6e03bade026f94f16931c26eb46c145c2705832da9f53daa9223c0b8` |
| `routes/linepay.js` | LINE Pay 付款／返回 | `0db7c6eb9bdc7ea3799b57835560b97fc89b8e6d66812468adcdc24ccb8b082f` |
| `utils/linePayService.js` | LINE Pay 呼叫 | `8abc32f7aab16a5671e13a89ab17332328ecaed8ba257959c2bab8e21092943d` |
| `utils/productDemand.js` | 補貨登記 | `677f7540eb2bd125026d0b26efd31d17f53ab6c64a5252edbbace7913de97e60` |
| `utils/demandSettlement.js` | 登記份數結算 | `d54f892edcde1725fe8992b894643b5fc706122590143630e6431d1e720161c5` |
| `utils/restockNotify.js` | 通知發送引擎 | `61f0b68fc9b4150485a440b913ac4b090235ff876fdf4455166284b5d343ff48` |
| `utils/restockTracking.js` | 通知開啟／加購／成交歸因 | `08c4933139c347d4a084fa68e93a836a1c2b3de4448a57521946e564c1639040` |
| `routes/product-demand.js` | 登記與追蹤路由（product-ref、track/open） | `7d041763b178a3f988152ed8dcafe0a2b1fec8c05416a3e7df5564bf9415997f` |
| `routes/line-orders.js` | 下單驗證（日期、時段、方式、額度） | `eb3a3c221e791a4112911058806ea74885f09ac25a2a9fea8dce1f1c43238b9a` |
| `utils/conversionMetricsV2.js` | 統計口徑 | `4e4cb356414a0e7257ced71a13ce8d96650bd644956fe057661128f35ba70180` |
| `routes/analytics.js` | 分析事件 | `1f3576d39ba4c81eb86002d43d12587ce3dac0dda6ddabd52540755414f7e61d` |
| `utils/db.js` | 資料庫 | `56516a178dea128a215bc16c76d4f4aa48b1e69266cc57ec79245bb8f8bf65fd` |
| `utils/popupPayment.js` | 快閃付款 | `3e833c939c68f04a9c851e2b5a9d3d1bcebdf867c3f8144a5434b0323482e559` |
| `public/line-shipping.html` | 宅配頁 | `b2309cc99aa1bf2b6c9d7f084a25ec67186f1695decf3675ceb3402f1132a416` |
| `public/js/product-detail-modal.js` | 商品詳情元件 | `d36410fb7d6b35bf295ce0e8eb59a64cabe09073eaee79a2c885c92c7463a791` |
| `public/js/line-member-gate.js` | LINE 會員 Gate | `eff9b8fa50050f6c8744f8e17f4ee99c46ce5dd63efd161b42d76448c59804ec` |

## 9. 升級、回退與真機驗收

見 `OPS_ROLLBACK_GUIDE.md`（套件內 `03_OPS_ROLLBACK_GUIDE.md` 相同）：升級不需資料遷移；回退換回基準程式即可。**回退會恢復缺口 A 與 B**；舊版會忽略並在重新保存時移除 `date_intent`，再升級不會恢復原選日期。第 5 節為 8 步真機驗收。

## 10. 未執行與限制

- 真機（LINE 內建瀏覽器）、真實 LINE 登入與 LIFF：未執行（以 LIFF 替身＋實際登入返回網址模擬）。真實 LINE Pay／Sandbox：未執行。
- 需要歷史版本目錄的 14 個升級腳本未執行（7.1 說明欄）；本輪與上一輪的升級腳本都已實際執行。
- 外送情境的實際畫面送單需要地址定位與運費計算，本輪以外帶完成實際畫面送單（A3），外送日期以畫面與保存資料核對（A1b、A2、A5、A6）。
- 日期失效以「指定店休日」重現（A9）；停售、額度改變走同一判斷（`_cartDateModeOk` 檢查商品可售狀態），未逐一做瀏覽器案例。
- 等待期間有其他畫面開啟（購物車、詳情）時，通知流程維持上一輪行為：不搶畫面、改顯示「查看我的補貨登記」提示（並視為已送達，重新整理不再彈出）。
- 回歸套件中 `payment-return-cart-flow`、`c5-restock-conversion`、`c3-sale-status-demand` 有既有的時鐘／時段相依，已以同時段或零偏移成對補足。

## 11. 真實外部呼叫數

| 驗收 | 真實 LINE | 真實 LINE Pay | Sandbox |
|---|---|---|---|
| 本輪新驗收（修正版、基準、候選版） | 0 | 0 | 0 |
| 本輪／上一輪升級回退 | 0 | 0（未啟用） | 0 |
| 上一輪 26 項驗收（三棵樹） | 0 | 0 | 0 |
| 87 套件回歸（兩版） | 0（程序內替身） | 0 | 0 |

## 12. 套件與 manifest

- 最終套件：`P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_RESTOCK_DATE_INTENT_LIFECYCLE_FIX_APP_ROOT.zip`（APP ROOT 結構）。
- 內容：全新解壓的基準全部檔案＋`public/line-order.html`＋新增 2 個測試腳本＋本輪文件資料夾 `docs/R54_4_MBV2_HF1_C6_2_RESTOCK_DATE_INTENT_LIFECYCLE_FIX/`（`00_FINAL_REPORT.md`、`01_TEST_RESULTS.json`、`02_FILE_MANIFEST.json`、`03_OPS_ROLLBACK_GUIDE.md`、`screenshots/` 修正版 8 張＋基準對照 8 張）。沒有修改任何既有測試檔。
- 排除：`.env`（保留 `.env.example`）、任何資料庫檔、`node_modules`、`.git`、log、上傳資料、測試暫存（含回歸時寫入工作樹的 `scripts/qa-screenshots/`、`data/pos.db`）與憑證。
- 候選版：`0853eca3…a69a`（21,050,092 bytes，1,219 檔、1,289 項）：由全新解壓的基準組成、`npm ci`、空資料庫啟動 246 物件／結構雜湊相同、新驗收 27／0、本輪升級回退 5／0、上一輪 26 項 26／0；逐檔與工作樹位元組相同。最終套件＝候選版同一組來源加上本文件資料夾；全新解壓後逐檔核對與候選版位元組相同（套件外報告記錄結果）。
- 自我參照排除規則：`02_FILE_MANIFEST.json` 列出套件內所有檔案的大小與 SHA-256，**排除 `00_FINAL_REPORT.md`、`01_TEST_RESULTS.json`、`02_FILE_MANIFEST.json` 三份**（03 與截圖有列入）。ZIP 自身雜湊只記錄在套件外的同名最終報告與交付訊息。
