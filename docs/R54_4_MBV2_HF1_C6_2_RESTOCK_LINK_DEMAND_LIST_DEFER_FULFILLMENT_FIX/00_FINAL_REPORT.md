# R54.4／MBV2-HF1-C6.2 補貨通知直達登記清單與取餐方式延後選擇 — 最終報告

> 本輪只在隔離測試環境作業：沒有部署、沒有操作正式資料、沒有發出任何真實 LINE／LINE Pay／Sandbox 請求（新驗收 Z1、升級回退 Z：真實呼叫 0），沒有讀取正式憑證、沒有更換 `JWT_SECRET`，也沒有進行 C6.3。
> **沒有真機與真實 LINE 登入驗收，不能視為已完成上線驗證**（第 11 節）。

## 1. 結論摘要

- **功能 A（通知直達清單）**：有效補貨通知連結在必要初始化（LIFF 導向、會員 Gate、網址整理）後，直接開啟 875「我的補貨登記」，不再自動開商品詳情；本次通知商品若在本人有效登記中置頂並標示「本次通知」（只標示來源，狀態依最新商品資料）。未登入時清單顯示 LINE 登入，登入返回後接續開啟本人清單。既有通知網址不需重發。
- **功能 B（一起加入延後選方式）**：876「我的登記商品，一起加入」不再要求先選外帶／外送；改依**實際供應日期**分組（只有一個日期就直接顯示），商品直接可勾選、可加入後繼續選購，到結帳才確認方式、日期、時段與外送資料。內部移除了 `ctx.mode` 的硬性依賴與 `applyFulfillmentMode()` 切換，不只是拿掉畫面。
- **只改一個產品檔**：`public/line-order.html`。後端、付款核心、通知發送、登記份數結算、統計、資料庫與 MBV2 共 238 檔與基準逐檔 SHA-256 相同；沒有資料表、設定或環境變數變更（空資料庫兩版都是 246 物件、結構雜湊 `a8fe3e31656f91ff`）。
- **新驗收**（同一份腳本、同一組斷言）：修正版 **26／0**；基準 9／17——標 N 的 17 項在基準全部以實際畫面或資料行為失敗（沒有例外或函式不存在）；標 G 的 9 項兩版都通過。候選版全新解壓後重跑同為 26／0。
- **同一資料庫升級／回退／再升級**：5／0；回退後恢復基準行為（通知開詳情、一起加入需先選方式）。
- **回歸**：87 個既有套件兩版成對執行。81 個未改斷言的套件：79 個兩版結束碼、通過／失敗數與失敗項目名稱逐項相同，2 個因執行時段／暫存檔不同，在同一時段或清除暫存檔後重跑兩版完全相同（8.1 說明欄）；其餘 6 個是舊斷言精確要求「通知自動開商品詳情」或「先選取餐方式組合」，已依本輪規格更新（第 8 節列出逐條舊／新斷言、修改前結果與基準證明）。

## 2. 基準核對

| 項目 | 預期 | 實測 |
|---|---|---|
| 檔案 | `P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_FIRST_LOGIN_ASYNC_SCOPE_FIX_APP_ROOT.zip` | 附件提供（檔名前綴 `66bef104-`，內容如下全部相符） |
| SHA-256 | `5e34b138ac50ea9d662736c7f651a84ade62e24015b8b51b5c674baf8c82f235` | 相同 |
| 大小 | 17,030,536 bytes | 17,030,536 |
| 檔案數／ZIP 項目數 | 1,173／1,241 | 1,173／1,241（目錄項目 68） |
| ZIP 安全路徑 | — | 無絕對路徑、無 `..`、無反斜線、無符號連結 |
| 排除項目 | — | 無 `.env`（只有 `.env.example`）、無資料庫、`node_modules`、`.git`、log、上傳資料 |
| Manifest | 1,170 筆＋3 份自我參照 | 1,170 筆逐筆大小與 SHA-256 相符；未列入者恰為上一輪 00／01／02 |
| 空資料庫啟動 | — | health 200、顧客頁 200、246 個物件、結構雜湊 `a8fe3e31656f91ff` |

從同一份 ZIP 分別解壓「未修改基準樹」與「工作樹」，各自 `npm ci`。基準樹只加入本輪新驗收檔（測試檔），產品程式未修改。

附件提到的 `875_0.jpg`、`876_0.jpg` 與改版示意圖**沒有隨本次訊息上傳**；畫面依指令文字描述與實際程式判斷（875＝`openMyDemandsSheet()` 的「我的補貨登記」、876＝`openDemandBundleSheet()` 的「我的登記商品，一起加入」）。

## 3. 現況稽核與基準重現

### 3.1 原流程（基準程式）

| 環節 | 基準行為 |
|---|---|
| 連結解析 | `_captureRestockLinkFromUrl()` 讀 `product_ref／src／m／d／rt`；LIFF 一次導向頁不初始化；網址在會員 Gate（含 `liff.init()`）結束後才整理 |
| 入口 | `_initRestockDeepLink()`：等 Gate（進站登入模式）→ `product-ref` 取得公開商品 ID → 已登入時最多等 2.5 秒本人登記 → **`openProductDetail(p.id,{entry:'restock_link'})`** → `_restockTrackOpen()` |
| 分析 | 開詳情即送 `view_item`（`detail_entry=restock_link`）；開啟紀錄在詳情開啟後送出（**匿名也記錄**，之後會員辨識再補認） |
| 一起加入 | `_pdBundleCtxOptions()` 以「外帶／外送 × 今日／預約下個營業日」產生組合；購物車為空且組合 ≥2 → `ctx=null`，`_pdBundleRow()` 每列 `can=0`「請先選擇共同的取餐方式與日期」；送出時 `!ctx` 直接擋下，並以 `applyFulfillmentMode(ctx.mode)` 切換方式 |
| 一般商品 | `addCart()`／`checkCartIncrement()` 已「不要求先選外帶／外送，任一方式可買即放行」（`_representativeMode`），結帳才選——一起加入比一般商品多了一道前置選擇 |

### 3.2 基準重現（新驗收在基準的實際結果）

- 通知連結（已登入）→ **開啟商品詳情**、`view_item` 1 次、清單沒有開啟（A1：`{"shown":false,"detail":true,"vi":1}`）。截圖 `baseline_a1_link_opens_my_demands.png`。
- 同一供應日期、兩項都支援外帶／外送 → 出現「外帶自取・今日（2 項）」「外送・今日（2 項）」兩個組合，**兩列都停用**、送出鈕停用（B1：`modeBtns:2, rows dis:true`）。截圖 `baseline_b1_bundle_no_mode_preselect.png`。
- 一般商品可以直接加入、結帳再選；一起加入不行（3.1 最後一列）。

## 4. 修改位置（只有 `public/line-order.html`）

| 區塊 | 修改 |
|---|---|
| `_initRestockDeepLink()` | 改為開啟 `openMyDemandsSheet({restock:ctx})`；保留既有的身分還原優先、LIFF 導向、Gate 等待、重新整理防重；未登入時先有界等待背景辨識（4 秒）；其他畫面（購物車、詳情、其他登記視窗、Gate）已開啟時不搶畫面，改顯示「查看我的補貨登記」提示 |
| 新增 `restock_list_pending_<店別>`（sessionStorage） | 從通知清單按 LINE 登入時記下本次入口（只含公開商品識別、通知日期／方式、批次追蹤識別；10 分鐘失效）；登入返回（`line_gate_return` 或 LIFF 回呼）時接續開啟；顧客主動關閉、清單以本人資料顯示後即清除 |
| `openMyDemandsSheet(opts)`／`_renderMyDemandsList()` | 本次通知置頂＋「本次通知」標示＋最新狀態；不在清單時依最新資料說明（已購足／已取消或過期／未在點餐頁提供／暫時無法確認）；通知的日期／方式只作來源資訊；「繼續選購」；重試保留通知入口；晚到回應只重畫同一次開啟（`_demandSheetState===st`） |
| `_restockListShown()` | 清單以目前會員的有效資料顯示後才記錄一次開啟（沿用 `_restockTrackOpen`／open_key 去重） |
| `_demandLogin()`／`closeDemandSheet()` | 記下／清除登入接續 |
| 一起加入（`_pdBundleModel`、`_pdModeDate`、`_pdCartCtx`、`_pdPolicyRow`、`_renderDemandBundle`、`_pdBundleSubmit`） | 取代 `_pdBundleCtxOptions／_pdBundleCtx／_pdBundleRow`：依每種有效方式估算實際供應日期，同日期合併（不把兩邊額度相加）；送出時重新計算、不切換方式或日期 |
| `_pdAddQty(id, qty, opts)` | 新增 `opts.mode`：只決定共用驗證使用哪個方式的今日／預購額度（`_pdWithMode` 驗證後立即還原），不寫入顧客選擇 |
| `renderModeConflict()` | 同一份衝突清單同步顯示在購物車摘要（新增 `#cartModeConflictBox`），「前往結帳」停用時直接看到原因與「移除」 |

## 5. 最終規則

### 5.1 通知入口
1. 有效連結 → 完成 LIFF 導向／會員 Gate／網址整理後開啟「我的補貨登記」。不開商品詳情、不開一起加入、不開購物車、不改購物車／方式／日期。
2. 已登入：依目前會員讀取後顯示；本次通知商品在有效登記中 → 置頂、標示「本次通知」，並依最新商品資料附註停售／售完／可預約等（不宣稱仍有貨）。
3. 未登入／登入過期：顯示登入入口；登入返回接續開啟本人清單。連結內容（商品、批次）不是本人證明，清單只依目前 member_session 讀取。
4. 等待期間換帳號、登出、首次登入、換人再換回：清單只顯示目前會員的資料；顧客主動關閉後晚到回應不重新開啟。
5. 沒有有效登記：空狀態＋「繼續選購」；讀取失敗：錯誤＋重試（不誤稱沒有登記）；已購足／取消／過期／隱藏下架：依最新資料說明，不自動新增或恢復登記。
6. 重新整理（同一次開啟的延續）不重複彈出；再次點通知（新的一次開啟）照常開啟。Recovery／Handoff 還原、進站登入 Gate、其他開啟中的畫面優先。
7. 通知的 `m`、`d` 只作來源提示，不改顧客的購物車與結帳選擇。

### 5.2 選購（一起加入）
1. 不需先選外帶／外送；顯示「外帶或外送，結帳時再決定」「可先加入商品，繼續選購」。打開清單不會自動加入。
2. 可購買判定沿用一般商品的 `checkCartIncrement()`（停售、今日／預購額度、限購、日期）；只要至少一種有效方式可供應即可勾選。內部估算用代表方式（優先顧客目前方式），不等於顧客已選。
3. 只能用一種方式的商品標示「僅外帶／僅外送」（或「此日期僅外帶」），可勾選但**不預設勾選**（避免默默限制整車方式）；勾選的商品沒有共同方式時先提示，加入後購物車摘要列出不相容商品（不刪除、不減量、不換方式、不拆單）。
4. 份數沿用既有規則：尚待購買 5、車已有 2 → 補 3；原登記 7、已購買 2 → 5；額度不足只加允許份數、其餘保留；已在購物車／訂購中份數不重複；不減少顧客自行加入的較大數量；送出時重新計算。
5. 至少一項成功 → 關閉視窗、直接開購物車並列出已加入／未加入原因（保留「繼續選購」「前往結帳」）；全部失敗 → 留在原畫面說明原因。加入購物車不扣減登記。
6. 購物車已有商品：沿用購物車目前的方式與日期（不覆蓋）；只能用另一種方式的商品保留登記並說明可在購物車改方式後再加入。
7. 取餐切換頁面模式（`fulfillment_switcher`）：沿用頁面已選的方式（維持該模式「依頁面方式購買」的原契約），不再要求選擇組合、不切換頁面方式。

### 5.3 供應日期
1. 依每種有效方式計算**實際日期**（今日可下單／今日稍後可預約 → 今日；需預約或今日已無服務 → 該方式下一個可預約日 `findNextAvailableDate(mode)`），不以「下個營業日」字樣判斷。
2. 只有一個共同日期：以資訊顯示（不需再按確認）。確實不同：依日期分組，由顧客選擇要加入哪一天（未選前不能送出、不代選）；不同日期不混入同一次加入。
3. 不擅自更改既有購物車日期；同一商品在兩種方式日期不同時，會出現在對應的兩個日期中。

### 5.4 結帳
沿用既有結帳頁與後端驗證（未修改）：有效方式、合法日期與時段、外送地址／範圍／運費／門檻、商品支援方式、最新價格、停售與今日／預購額度；切換外帶／外送時整車重新核對（`applyFulfillmentMode` → `refreshDateSelectorForCart` → `reconcileFulfillmentMode`）。沒有新增第二次確認步驟。

## 6. 通知成效與 Analytics（事件語意變更與驗證）

| 事件 | 基準 | 本輪 | 驗證 |
|---|---|---|---|
| 通知「開啟」（`/track/open` → `restock_notify_clicks`） | 開商品詳情後送出；**匿名也記錄**，會員辨識後補認 | 清單以**目前會員的有效資料**實際顯示後才送出；網址預覽、GET、product-ref、等待登入、讀取失敗都不算；沿用 open_key 與重新整理防重 | A3、A4、A5（登入前 0、登入後 1 且屬於該會員）、B12；C5.1 R3-7 依新語意更新 |
| 商品詳情瀏覽（`view_item`） | 通知開啟即 1 次（`detail_entry=restock_link`） | 開啟清單 0 次；顧客真正點開詳情才記錄 | A1、A4、B12（view_item 0） |
| 加購（`add_to_cart`） | 詳情加入 | 一起加入每項只記實際成功份數；未勾選、失敗、被身分防護取消不記 | B2、B12 |
| 通知加購歸因（`metadata.restock` → `restock_notify_cart_adds`） | 只有原通知商品 | 不變：只有原通知商品帶歸因；其他登記商品一起加入不冒算 | B12（通知商品帶歸因、其他商品 0 筆） |
| 診斷 `__RESTOCK_LINK_DIAG__` | `product_open` | 新增 `list_open`、`list_tracked`（只有次數） | C4.5 L12 |

沒有灌入任何假瀏覽事件。上線後營運分析中依 `detail_entry` 分組的 `restock_link` 會變成 0；開啟數只包含已登入會員的實際開啟（不再有匿名開啟），與舊期間比較時需註明口徑變更。

## 7. 新驗收與升級／回退

### 7.1 新驗收（同一份腳本、同一組業務斷言）

腳本：`scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-link-demand-list-defer-fulfillment-fix.js`。修正版 **26／0**；基準 9／17；候選版全新解壓、`npm ci` 後重跑 **26／0**。
- N（本輪新規格）17 項：基準全部以實際畫面或資料行為失敗（開了商品詳情、`view_item` 1 次、組合按鈕使列停用、匿名點擊等），沒有例外或函式不存在。
- G（既有行為）9 項：兩版都通過。A3 原標 N，基準實測同樣「實際開啟後記錄 1 次且屬於本人」（基準是開詳情時記錄）→ 如實改為 G。
- 沒有修正版專屬的函式或欄位檢查項（F 類 0 項）。
- 測試層級：[BR] 本機 Chrome（Playwright）實際點擊、受控回應（暫停／放行／502）重現晚到與失敗；[API] 正式路由；[DB] 讀資料庫檔；[FX] 停機寫入已確認的通知批次（只為取得追蹤識別 rt，不發送）。不改身分版本或範圍判定函式；伺服器、資料庫、瀏覽器同一真實時鐘。

| 項目 | 類型 | 修正版 | 基準 |
|---|---|---|---|
| A1 [BR] 已登入點補貨通知：直接開啟「我的補貨登記」清單（保留「我的登記商品，一起加入」按鈕）；不開商品詳情、不開一起加入或購物車；不記錄商品詳情瀏覽；購物車不變 | N | PASS | FAIL |
| A2 [BR] 本次通知商品置頂並標示「本次通知」（只標示來源，不宣稱仍有貨）；本人其他有效登記仍可查看 | N | PASS | FAIL |
| A3 [BR][DB] 通知開啟紀錄：實際開啟後記錄 1 次（屬於目前會員；修正版的開啟＝清單以本人資料顯示） | G | PASS | PASS |
| A4 [BR][DB] 重新整理：不重複彈出清單或商品詳情、不重複記錄開啟 | N | PASS | FAIL |
| A5 [BR][DB] 未登入點通知：清單顯示登入入口（等待登入不算開啟）；LINE 登入返回後接續開啟本人清單並置頂本次通知；只記錄 1 次開啟且屬於登入會員 | N | PASS | FAIL |
| A6 [BR][DB] 特殊狀況：已購足、取消登記（不自動恢復）、隱藏下架、暫停販售（置頂並依最新資料提示）、沒有登記（空狀態＋繼續選購）；都可查看本人其他登記、不開詳情、不改購物車 | N | PASS | FAIL |
| A7 [BR] 讀取失敗：顯示錯誤與重試（不誤稱沒有登記）；重試成功後顯示本人登記並仍置頂本次通知 | N | PASS | FAIL |
| A8 [BR] 等待本人登記時顧客關閉清單：晚到回應不重新開啟清單、不開商品詳情 | N | PASS | FAIL |
| A9 [BR] 等待本人登記期間換會員／登出／首次登入／換人再換回：清單只顯示目前會員的資料（不顯示前一身分）、不開詳情、不改購物車 | N | PASS | FAIL |
| A10 [BR] 已有購物車：通知連結不改購物車商品、份數與取餐方式（通知的方式／日期只作提示） | G | PASS | PASS |
| B1 [BR] 一起加入（同一供應日期、兩種方式都可）：不需先選外帶／外送，商品直接可勾選；顯示「外帶或外送，結帳時再決定」「可先加入商品，繼續選購」 | N | PASS | FAIL |
| B2 [BR][DB] 加入（含連點）：只加入一次（2＋3 份）、立即開啟購物車（保留繼續選購／前往結帳）；加購事件只記實際份數；不切換取餐方式或日期；不扣減登記 | N | PASS | FAIL |
| B3 [BR] 有效方式只有一種的商品：標示「僅外帶」「僅外送」，可勾選（不預設勾選，避免默默限制取餐方式）；兩種方式都可的商品照常預選 | N | PASS | FAIL |
| B4 [BR] 勾選的商品沒有共同取餐方式：先提示；加入後購物車摘要畫面直接列出不相容商品並說明無法前往結帳的原因（不刪除、不減量、不換方式、不拆單） | N | PASS | FAIL |
| B5 [BR] 不同實際供應日期：以實際日期分組（今日／明日），由顧客選擇要加入哪一天；選定日期只加入該日期的商品（不混成同一張） | N | PASS | FAIL |
| B6 [BR] 兩種方式的「下個營業日」實際日期不同（外帶明日公休）：分成兩個實際日期供選擇，不因字樣相同而合併 | N | PASS | FAIL |
| B7 [BR] 購物車已有商品：依購物車目前的方式與日期，只加入可共用的商品；不改變購物車的取餐方式與日期、不移除既有商品 | G | PASS | PASS |
| B8 [BR] 份數：登記 5／車已有 2 只補 3；額度剩 3 只加入 3、其餘保留；原登記 7 已購買 2 → 本次 5；顧客自行加入的較大數量（4＞登記 2）不減少 | G | PASS | PASS |
| B9 [BR] 全部失敗留在原畫面並說明原因；部分成功立即開啟購物車並列出未加入原因 | G | PASS | PASS |
| B10 [API] 結帳依實際選擇重新核對：不支援的方式、外送缺地址、停售、超過今日額度都拒絕；正常外帶成立 | G | PASS | PASS |
| B11 [BR][DB] 加購不扣減登記（仍 0）；現金訂單成立後才扣 3 份並完成 | G | PASS | PASS |
| B12 [BR][DB] 成效：開啟清單不產生詳情瀏覽；加購事件只記實際加入（未勾選的不記）；只有原通知商品帶通知歸因（其他登記商品不冒算），通知開啟 1 次 | N | PASS | FAIL |
| B13 [BR] 手機 320／360／390／414 與放大文字：清單與一起加入不需橫向捲動，勾選框與加入按鈕可操作（桌面模擬） | N | PASS | FAIL |
| B14 [BR] 取餐切換頁面模式：一起加入沿用頁面已選的外帶自取（不再要求選擇組合、不切換頁面方式）；不支援的商品保留登記並說明 | N | PASS | FAIL |
| BZ [BR] 前台沒有 JavaScript 錯誤（外部主機皆被攔截：https://static.line-scdn.net） | G | PASS | PASS |
| Z1 [G] 外部呼叫：真實 LINE／LINE Pay／Sandbox 0 次；未知 LINE Pay 路徑 0 次 | G | PASS | PASS |

### 7.2 同一資料庫升級／回退／再升級

腳本：`scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-link-demand-list-defer-fulfillment-upgrade-rollback.js`（`R547U_OLD_ROOT`＝未修改基準）：**5／0**（候選版全新解壓重跑也是 5／0）。
| 步驟 | 結果 |
|---|---|
| U0 基準：通知連結開商品詳情、一起加入需先選方式（重現）；登記 3、新訂單 1、開啟紀錄 1 | PASS |
| U1 升級本輪：結構雜湊相同；登記、訂單、關聯、通知批次不變；通知改開「我的補貨登記」（本次通知置頂）並新增 1 筆開啟紀錄；一起加入不需先選方式 | PASS |
| U2 回退基準：結構相同；本輪資料保留、舊版照常下單（登記扣減 1 次）；恢復基準行為 | PASS |
| U3 再升級：結構與最初相同；不重複套用；本輪行為恢復 | PASS |
| Z 真實 LINE 0 | PASS |

## 8. 回歸逐項結果

### 8.1 87 個套件成對比較

上一輪清單 87 個套件。基準＝未修改基準樹（上午執行）；修正版＝最終產品程式（`public/line-order.html` SHA-256 `12c4aa18…6110`），6 個斷言更新的套件以新版執行、修改前版本另行執行並列在說明欄。基準在 6 個更新套件上執行的是**更新後**的腳本（證明新規格在基準尚未具備）。

| 套件 | 修正版 通過／失敗（結束碼） | 基準 通過／失敗（結束碼） | 失敗項目相同 | 說明 |
|---|---|---|---|---|
| `smoke-r54-4-mbv2-hf1-c6-2-first-login-async-scope-fix.js` | 16／0（0） | 16／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-first-login-async-scope-upgrade-rollback.js` | —（2） | —（2） | 是 | 未執行：需要 R546U_OLD_ROOT（PAYMENT_AUTH_CONVERSION_ASYNC_SCOPE_FIX 版本目錄，本輪沒有），兩版同樣以結束碼 2 停止 |
| `smoke-r54-4-mbv2-hf1-c6-2-payment-auth-conversion-async-scope-fix.js` | 50／0（0） | 50／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-payment-auth-conversion-async-scope-upgrade-rollback.js` | —（2） | —（2） | 是 | 未執行：需要上一輪基準目錄 |
| `smoke-r54-4-mbv2-hf1-c6-2-payment-return-cart-flow-analytics-fix.js` | 44／0（0） | 44／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-payment-return-cart-flow-analytics-upgrade-rollback.js` | —（2） | —（2） | 是 | 未執行：需要 LEGACY_REVIEW_SCAN_FIX 目錄 |
| `smoke-r54-4-mbv2-hf1-c6-2-demand-cart-order-settlement.js` | 44／0（0） | 37／7（1） | — | 斷言依本輪規格更新（第 8.2 節）。修改前：修正版 36／8、基準 44／0；修改後：修正版 44／0、基準 37／7 |
| `smoke-r54-4-mbv2-hf1-c6-2-upgrade-rollback.js` | —（2） | —（2） | 是 | 未執行：需要 C6.1 版本目錄 |
| `smoke-r54-4-mbv2-hf1-c6-2-durable-recovery-fix.js` | 22／0（0） | 22／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-durable-recovery-upgrade-rollback.js` | —（2） | —（2） | 是 | 未執行：需要原 C6.2 版本目錄 |
| `smoke-r54-4-mbv2-hf1-c6-2-state-edge-fix.js` | 31／0（0） | 31／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-state-edge-upgrade-rollback.js` | —（2） | —（2） | 是 | 未執行：需要 DURABLE_RECOVERY_FIX 目錄 |
| `smoke-r54-4-mbv2-hf1-c6-2-legacy-review-scan-fix.js` | 11／0（0） | 11／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-legacy-review-scan-upgrade-rollback.js` | —（2） | —（2） | 是 | 未執行：需要 STATE_EDGE_FIX 目錄 |
| `smoke-r54-4-mbv2-hf1-c6-auto-restock.js` | 24／0（0） | 24／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-upgrade-rollback.js` | 0／1（1） | 0／1（1） | 是 | 未執行：需要更早版本目錄（兩版相同 0／1） |
| `smoke-r54-4-mbv2-hf1-c6-1-auto-guard-recovery.js` | 29／0（0） | 29／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-1-pause-claim-release.js` | 29／0（0） | 29／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-1-pause-claim-release-upgrade-rollback.js` | 0／1（1） | 0／1（1） | 是 | 未執行：需要 C61P_BASE_ROOT |
| `smoke-r54-4-mbv2-hf1-c6-1-restock-list-auto-toggle-ui.js` | 40／0（0） | 40／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-1-restock-list-ui-timing-fix.js` | 28／0（0） | 28／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c6-1-upgrade-rollback.js` | 0／1（1） | 0／1（1） | 是 | 未執行：需要 C61_C542_ROOT／C61_C6_ROOT |
| `smoke-r54-4-mbv2-hf1-c5-1-consistency.js` | 61／0（0） | 58／3（1） | — | 斷言依本輪規格更新（第 8.2 節）。修改前：修正版 58／3、基準 61／0；修改後：修正版 61／0、基準 58／3 |
| `smoke-r54-4-mbv2-hf1-c5-2-payment-recovery.js` | 33／0（0） | 33／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-3-payment-guard.js` | 25／0（0） | 25／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-3-upgrade.js` | 0／1（1） | 0／1（1） | 是 | 未執行：需要 C53_NEW_ROOT |
| `smoke-r54-4-mbv2-hf1-c5-4-payment-ui-popup.js` | 27／0（0） | 27／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-4-1-popup-payment-status-refresh.js` | 19／0（0） | 19／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-4-1-timing-fix.js` | 11／0（0） | 11／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-4-2-payment-guard-time-merge.js` | 22／0（0） | 22／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-4-2-payment-response-timing.js` | 18／0（0） | 18／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-4-2-popup-establishment-taipei-time.js` | 29／0（0） | 29／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c5-4-2-payment-guard-upgrade-rollback.js` | 0／1（1） | 0／1（1） | 是 | 未執行：需要歷史版本目錄（兩版相同） |
| `smoke-r54-4-mbv2-hf1-c5-4-2-upgrade-rollback.js` | 0／1（1） | 0／1（1） | 是 | 未執行：需要歷史版本目錄（兩版相同） |
| `smoke-r54-4-mbv2-hf1-c5-4-upgrade-rollback.js` | 0／1（1） | 0／1（1） | 是 | 未執行：需要歷史版本目錄（兩版相同） |
| `smoke-r54-4-mbv2-hf1-c5-restock-conversion.js` | 38／4（1） | 40／2（1） | — | 斷言依本輪規格更新（第 8.2 節）。修改前：修正版 37／5、基準 42／0；修改後：修正版 38／4、基準 40／2（時鐘相依，另以 C4_CLOCK_OFFSET_MS=0 成對執行，見 8.3） |
| `smoke-r54-4-mbv2-hf1-c1-preorder-status.js` | 93／0（0） | 93／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c3-sale-status-demand.js` | 328／4（1） | 332／0（0） | 否 | 時段相依（既有）：O1／O6／O9 以固定的當日取餐時段下單，午後觸發後端「時段太近」。上午兩版都 332／0；午後同一時段基準重跑也是 328／4（相同 4 項），兩版一致 |
| `smoke-r54-4-mbv2-hf1-c3-1-backup-manage-login.js` | 54／0（0） | 54／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c3-2-firstpaint-remap.js` | 32／0（0） | 32／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c3-3-restore-cancel.js` | 30／0（0） | 30／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c4-1-dedupe-resume.js` | 40／0（0） | 39／1（1） | — | 斷言依本輪規格更新（第 8.2 節）。修改前：修正版 39／1、基準 40／0；修改後：修正版 40／0、基準 39／1 |
| `smoke-r54-4-mbv2-hf1-c4-2-demand-ui-refresh.js` | 80／0（0） | 80／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c4-3-async-consistency.js` | 34／0（0） | 34／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c4-4-mutation-response.js` | 20／0（0） | 20／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c4-5-date-consent.js` | 55／0（0） | 55／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c4-5-restock-link.js` | 42／0（0） | 31／11（1） | — | 斷言依本輪規格更新（第 8.2 節）。修改前：修正版 27／15、基準 42／0；修改後：修正版 42／0、基準 31／11 |
| `smoke-r54-4-mbv2-hf1-c4-linepush-compat.js` | 12／0（0） | 12／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-hf1-c4-restock-notify.js` | 94／0（0） | 92／2（1） | — | 斷言依本輪規格更新（第 8.2 節）。修改前：修正版 90／4、基準 94／0；修改後：修正版 94／0、基準 92／2 |
| `smoke-r54-4-mbv2-migration.js` | 121／0（0） | 121／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-large-upload.js` | 25／0（0） | 25／0（0） | 是 | 兩版結果相同 |
| `smoke-r54-4-mbv2-system-regression.js` | —（0） | —（0） | 是 | 兩版結果相同（腳本不輸出計數，結束碼 0） |
| `run-r54-4-mbv2-ui.js` | 19／0（0） | 19／0（0） | 是 | 兩版結果相同 |
| `smoke-r48-popup-order-ui-browser.js` | —（1） | —（1） | 是 | 兩版相同：R_FATAL（既有） |
| `static-audit-r48-popup-order-ui.js` | 24／13（1） | 25／12（1） | 否 | 既有 12 失敗。修正版那次多出 S36（樹內有 DB 檔）：是前面套件在工作樹寫入的暫存 data/pos.db（不在套件內）；移除後兩版重跑都是 25／12、失敗項相同 |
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

### 8.2 既有斷言變更（6 個套件；只改精確要求舊規格的斷言）

共同原則：只改「通知自動開商品詳情」「先選取餐方式組合」「匿名開啟即算開啟」這三類精確要求；份數、授權、庫存、狀態、身分隔離、網址整理、憑證不外洩等斷言一律不變。每條修改處都在腳本內以註解寫明舊斷言、新斷言與理由。修改前的腳本仍保留在基準套件中（同名檔），新版在本輪套件。

| 套件／斷言 | 舊斷言 | 新斷言 | 理由 |
|---|---|---|---|
| C6.2 主驗收 B1 | 連結自動開詳情並預選 5 份 | 連結開啟清單（本次通知置頂、不自動開詳情）；顧客點開詳情仍預選 5 份 | 第四節入口改變；預選份數斷言不變 |
| C6.2 主驗收 B3 | 再次點通知 → 自動開詳情顯示「已在購物車」 | 再次點通知 → 開清單；點開詳情顯示「已在購物車、不累加」；重新整理不重複開清單或詳情 | 同上 |
| C6.2 主驗收 B6 | 列出「方式×日期」組合（`.db-ctx-btn`） | 依實際日期分組（`.db-date-btn`，值為實際日期）、不出現方式選擇；未選前不能送出、不代選 | 第五節不需先選方式 |
| C6.2 主驗收 B7 | 選「外帶自取・今日」；只外送商品停用「不支援外帶自取」；列上「未完成 N 份」 | 選「今日」；只外送商品標示「僅外送」、可勾選但不預設勾選；列上「尚待購買 N 份」 | 第五節（份數、停售、額度、不同日期斷言不變） |
| C6.2 主驗收 B11 | 轉傳連結自動開詳情、從 1 份開始 | 清單只顯示開啟者本人的資料；點開詳情從 1 份開始 | 入口改變；隔離斷言不變 |
| C6.2 主驗收 B7／B8 點擊 | 直接點按（沒有按鈕時例外中止） | 有日期按鈕才點；送出鈕停用時以畫面結果判定 | 讓基準以實際行為失敗，而不是例外 |
| C4.5 直達 L1-4、L2、L3-1、L4-2、L5-1、L6、L7-3、L7-4、L9 | `view_item` 合計 1 次、最後一頁 1 次、詳情開啟 | 最終頁清單開啟 1 次（診斷 `list_open`）、清單顯示中、`view_item` 0 次 | 入口改變（導向次數、菜單讀取、網址整理、憑證斷言不變） |
| C4.5 直達 L3-3、L3-4、L7-1、L10 | 不開詳情（`view_item` 0） | 另加「也不開清單」 | 同上，條件更嚴 |
| C4.5 直達 L8 | 頁面提示列「未在 LINE 點餐頁提供」 | 提示改在清單內；按「繼續選購」後照常加入其他商品 | 同上 |
| C4.5 直達 L12 | 診斷 `product_open===1` | 診斷 `list_open===1` | 同上（仍只有階段與次數） |
| C4 通知 L1、L5 | 讀取自動開啟的詳情名稱 | 清單開啟、未自動開詳情，本次通知對應的商品（穩定識別→最新商品）為指定商品 | 入口改變 |
| C4 通知 L4、L6 | 讀頁面提示列 | 同時讀頁面提示列與清單內提示；L6 另加「不開清單」 | 提示位置改變 |
| C5 成效 B6 | 舊連結（無 rt）自動開詳情 | 舊連結開啟清單、不開詳情 | 入口改變 |
| C5.1 一致性 R3-3、R3-6 | 「商品照常開啟」（詳情） | 「照常開啟（我的補貨登記）」；點擊斷言不變 | 入口改變 |
| C5.1 一致性 R3-7 | 匿名開啟詳情即記錄匿名點擊；會員辨識只補認（點擊數不變） | 匿名（等待登入）不記錄；會員辨識後清單以本人資料顯示才記錄 1 次、屬於該會員、不重複 | 第六節「等待登入不算實際開啟」 |
| C4.1 去重 X10 | 讀取自動開啟的詳情名稱 | 目標店清單開啟、未自動開詳情、本次通知對應正確商品；不改購物車／姓名／日期／方式、不下單 | 入口改變 |

**新斷言在未修改基準上證明新規格尚未具備**（基準執行更新後的腳本）：
- C6.2 主驗收：基準 37／7，失敗 B1、B3、B6、B7、B8、B9、B11——B1／B3／B6／B7／B11 是本表變更；B8、B9 未修改，是基準無法不選方式就加入所造成的連帶失敗。修正版 44／0。
- C4.5 直達：基準 31／11，失敗恰為上表 11 條（L1-4、L1b-4、L2、L3-1、L4-2、L5-1、L6、L7-3、L7-4、L9、L12）。修正版 42／0。
- C4 通知：基準 92／2（L1、L5）。修正版 94／0。
- C5.1 一致性：基準 58／3（R3-3、R3-6、R3-7）。修正版 61／0。
- C4.1 去重：基準 39／1（X10）。修正版 40／0。
- C5 成效：見 8.3。

### 8.3 時鐘相依套件（C5 成效）

`smoke-r54-4-mbv2-hf1-c5-restock-conversion.js` 預設把測試程序時鐘設為台北 10:30，但瀏覽器的會員資料到期時間是用這個時鐘加 1 小時寫入、再與瀏覽器真實時間比較；實際時間超過約 11:30 後，測試用會員在瀏覽器中已過期（上一輪報告此套件「兩版相同 3 失敗（既有）」也是這個原因）。這時基準會記錄一筆**匿名**點擊（舊規則），修正版不記錄（新規則：等待登入不算開啟），所以 B1～B4 在午後兩版結果不同，屬測試時鐘問題而非產品差異。為取得與時段無關的成對結果，四種組合都以 `C4_CLOCK_OFFSET_MS=0` 執行：

| 組合 | 結果 | 失敗 |
|---|---|---|
| 基準 × 修改前腳本 | 42／0 | — |
| 修正版 × 修改前腳本 | 41／1 | B6（舊斷言要求自動開詳情） |
| 修正版 × 修改後腳本 | 42／0 | — |
| 基準 × 修改後腳本 | 41／1 | B6（新規格尚未具備） |

預設時鐘下（上午時段）的 87 套件成對執行：基準 42／0、修正版（修改前腳本）41／1（B6）。

## 9. 未修改的重要模組（逐檔雜湊證據）

`server.js`、`package.json`、`package-lock.json`、`routes/`、`utils/`、`middleware/`、`services/`、`public/`（除 `public/line-order.html`）共 **238 個檔案**，修正版與基準 SHA-256 全部相同（逐檔清單在 `TEST_RESULTS.json` 的 `unchanged_module_hashes`）。重點：

| 模組 | 用途 | SHA-256（兩版相同） |
|---|---|---|
| `utils/orderActionToken.js` | 本人付款憑證 | `dd732dbd6e03bade026f94f16931c26eb46c145c2705832da9f53daa9223c0b8` |
| `routes/linepay.js` | LINE Pay 付款／返回 | `0db7c6eb9bdc7ea3799b57835560b97fc89b8e6d66812468adcdc24ccb8b082f` |
| `utils/linePayService.js` | LINE Pay 呼叫 | `8abc32f7aab16a5671e13a89ab17332328ecaed8ba257959c2bab8e21092943d` |
| `utils/productDemand.js` | 補貨登記 | `677f7540eb2bd125026d0b26efd31d17f53ab6c64a5252edbbace7913de97e60` |
| `utils/demandSettlement.js` | 登記份數結算 | `d54f892edcde1725fe8992b894643b5fc706122590143630e6431d1e720161c5` |
| `utils/restockNotify.js` | 通知發送引擎 | `61f0b68fc9b4150485a440b913ac4b090235ff876fdf4455166284b5d343ff48` |
| `utils/restockTracking.js` | 通知開啟／加購／成交歸因 | `08c4933139c347d4a084fa68e93a836a1c2b3de4448a57521946e564c1639040` |
| `routes/product-demand.js` | 登記與追蹤路由 | `7d041763b178a3f988152ed8dcafe0a2b1fec8c05416a3e7df5564bf9415997f` |
| `routes/line-orders.js` | 下單驗證 | `eb3a3c221e791a4112911058806ea74885f09ac25a2a9fea8dce1f1c43238b9a` |
| `utils/conversionMetricsV2.js` | 統計口徑 | `4e4cb356414a0e7257ced71a13ce8d96650bd644956fe057661128f35ba70180` |
| `routes/analytics.js` | 分析事件 | `1f3576d39ba4c81eb86002d43d12587ce3dac0dda6ddabd52540755414f7e61d` |
| `utils/db.js` | 資料庫 | `56516a178dea128a215bc16c76d4f4aa48b1e69266cc57ec79245bb8f8bf65fd` |
| `utils/popupPayment.js` | 快閃付款 | `3e833c939c68f04a9c851e2b5a9d3d1bcebdf867c3f8144a5434b0323482e559` |
| `public/line-shipping.html` | 宅配頁 | `b2309cc99aa1bf2b6c9d7f084a25ec67186f1695decf3675ceb3402f1132a416` |
| `public/js/product-detail-modal.js` | 商品詳情元件 | `d36410fb7d6b35bf295ce0e8eb59a64cabe09073eaee79a2c885c92c7463a791` |
| `public/js/line-member-gate.js` | LINE 會員 Gate | `eff9b8fa50050f6c8744f8e17f4ee99c46ce5dd63efd161b42d76448c59804ec` |

## 10. 截圖（ZIP 內 `docs/…/screenshots/`；修正版與基準同一步驟對照，桌面 Chrome 以 390×844 手機尺寸模擬）

| 檔名（修正版）| 內容 | 基準對照 |
|---|---|---|
| `a1_link_opens_my_demands.png` | 點通知 → 我的補貨登記、本次通知置頂 | `baseline_a1_…`：自動開商品詳情 |
| `a5_link_not_logged_in.png`／`a5_login_return_list.png` | 未登入顯示登入入口／登入返回後本人清單 | `baseline_a5_…`：直接開詳情 |
| `a6_pinned_paused_status.png`、`a6_no_demands_empty.png`、`a7_read_fail_retry.png` | 停售置頂說明、沒有登記、讀取失敗重試 | `baseline_a6_…`／`baseline_a7_…` |
| `b1_bundle_no_mode_preselect.png`、`b1_cart_after_bundle.png` | 一起加入不需選方式、加入後開購物車 | `baseline_b1_…`：「外帶自取・今日／外送・今日」兩組合、全部停用 |
| `b3_no_common_mode_warning.png`、`b3_cart_conflict.png` | 僅外帶／僅外送提示、購物車摘要列出衝突 | `baseline_b3_…` |
| `b5_bundle_dates.png`、`b6_bundle_next_dates_differ.png` | 依實際日期分組；兩種方式下個營業日不同 | `baseline_b5_…`／`baseline_b6_…`：依「方式×下個營業日」字樣分組 |
| `b8_bundle_quantities.png` | 份數規則 | `baseline_b8_…` |
| `b13_bundle_320／360／390／414／360_zoom.png` | 手機寬度與放大文字（`#demandPanel` zoom 1.3） | `baseline_b13_…`：勾選框全部停用 |
| `b14_switcher_bundle.png` | 取餐切換頁面模式 | `baseline_b14_…` |

## 11. 未執行與限制

- **真機**（LINE 內建瀏覽器）操作、**真實 LINE 登入與 LIFF 導向**：以 LIFF SDK 替身（官方一次／二次導向流程）與頁面實際 Storage API 模擬；登入返回以替身記錄的 `redirectUri` 實際導回。
- 手機排版只以桌面 Chrome 的手機尺寸與 CSS zoom 模擬（不是系統字級設定）；**桌面模擬與真機驗收分開標示，本輪只有桌面模擬**。
- 需要歷史版本目錄的升級腳本 14 個未執行（見 8.1 說明欄）；本輪自己的升級／回退腳本以本輪基準實際執行。
- 本次通知商品在「隱藏／下架」時，`product-ref` 不回傳商品 ID（既有設計，避免揭露未公開商品），因此本人登記中的該商品**不會置頂**，只顯示「目前未在 LINE 點餐頁提供」說明；其餘登記照常顯示。
- 「已取消」與「已過期」都不在本人有效登記中，清單以「可能已取消或已過期」合併說明（沒有為此新增後端欄位）。
- 開啟清單後顧客若從清單點「管理」，開啟的是登記表單（不是商品詳情），因此不產生 `view_item`；顧客由商品卡點開詳情時照常記錄。
- 購物車已有商品時，一起加入沿用購物車目前的取餐方式（系統沒有「顧客是否明確選過方式」的紀錄，本輪不新增設定，採保守規則避免覆蓋）。
- C5 成效套件有既有的時鐘相依（8.3），已以 `C4_CLOCK_OFFSET_MS=0` 成對補足。

## 12. 升級、回退與手機驗收

見 `OPS_ROLLBACK_GUIDE.md`（套件內 `03_OPS_ROLLBACK_GUIDE.md` 相同）：升級不需資料遷移或重發通知；回退換回基準程式即可，資料不需修正；第 5 節為 9 項真機驗收步驟。

## 13. 真實外部呼叫數

| 驗收 | 真實 LINE | 真實 LINE Pay | Sandbox |
|---|---|---|---|
| 本輪新驗收（修正版、基準、候選版全新解壓） | 0 | 0 | 0 |
| 本輪升級／回退 | 0 | 0（未啟用） | 0 |
| 87 套件回歸（兩版） | 0（全部程序內替身攔截；各套件自身的 Z 斷言） | 0 | 0 |

## 14. 套件與 manifest

- 最終套件：`P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_RESTOCK_LINK_DEMAND_LIST_DEFER_FULFILLMENT_FIX_APP_ROOT.zip`（APP ROOT 結構）。
- 內容：全新解壓的基準全部檔案＋`public/line-order.html`＋新增 2 個測試腳本＋更新 6 個測試腳本＋本輪文件資料夾 `docs/R54_4_MBV2_HF1_C6_2_RESTOCK_LINK_DEMAND_LIST_DEFER_FULFILLMENT_FIX/`（`00_FINAL_REPORT.md`、`01_TEST_RESULTS.json`、`02_FILE_MANIFEST.json`、`03_OPS_ROLLBACK_GUIDE.md`、`screenshots/` 修正版 19 張＋基準對照 19 張）。
- 排除：`.env`（保留 `.env.example`）、任何 `.db／.sqlite`、`node_modules`、`.git`、log、上傳資料、測試暫存（含回歸時寫入工作樹的 `scripts/qa-screenshots/`、`data/pos.db`）與憑證檔。
- 候選版：v1 `e0c5baa8…960c`（之後為了在購物車摘要列出衝突商品又修改產品程式，因此作廢並全部重跑）；v2 `b85f766a…b446`（17,061,547 bytes，1,175 檔、1,243 項）：全新解壓、`npm ci`、空資料庫啟動 246 物件／結構雜湊相同、新驗收 26／0、升級回退 5／0。最終套件＝候選版 v2 的同一組來源加上本文件資料夾；全新解壓後逐檔核對產品與測試檔與 v2 位元組相同（套件外報告記錄核對結果）。
- 自我參照排除規則：`02_FILE_MANIFEST.json` 列出套件內所有檔案的大小與 SHA-256，**排除 `00_FINAL_REPORT.md`、`01_TEST_RESULTS.json`、`02_FILE_MANIFEST.json` 三份**（03 與截圖有列入）。ZIP 自身雜湊只記錄在套件外的同名最終報告與交付訊息。
