# R54.4／MBV2-HF1-C6.2 補貨通知穩定開啟與商品登記介面簡化補修 — 最終報告

命名：`R54_4_MBV2_HF1_C6_2_RESTOCK_ENTRY_CARD_DETAIL_UI_FIX`
狀態：**停在交付審核階段。未部署；未做真機驗收；未發送真實 LINE 通知；未呼叫真實 LINE Pay／Sandbox；未操作正式資料；未進行 C6.3。**

## 0. 摘要

- **需求 1（通知穩定開啟）**：在未修改基準以**實際瀏覽器流程**重現兩條漏開路徑，並找到第三個無聲停住的情況：
  - 路徑 A（已重現）：「進站即需登入」店家、LIFF 初始化較慢（替身延遲 9 秒）時，登入視窗在通知流程的 8 秒等待上限之後才出現；基準在判斷「畫面忙碌」**之前**就寫入「已開啟」紀錄，於是把通知降級成提示入口；顧客完成 LINE 登入返回後被去重紀錄擋下，**只剩點餐頁**（R2，基準 ✗）。顧客先打開購物車時同樣會留下錯誤紀錄（R5）。
  - 路徑 B（已重現）：通知連結需要身分／購物車還原時，基準設定完成旗標後直接 return，還原結束後**永遠不再接續**（R4，基準 ✗）。
  - 其他：本人資料查詢沒有回應時，清單永遠停在「載入中…」、沒有重試（R9f，基準 ✗）。
  - 修正：去重紀錄改為只在**結果確定**時寫入（已顯示／已呈現登入入口／顧客取消）；登入／好友 Gate 與還原結果提示改為「等它關閉後接續」；還原結束後接續；逾時顯示提示與重新載入。換會員、登出、晚到回應、顧客關閉／自行開清單的既有防護全部保留。新增非敏感診斷原因碼供真機回報。
  - **未證明**手機上的每一次漏開都只有這些原因（見 2.5）。
- **需求 2**：「先看商品再加購」商品卡改為只顯示數字（購物車實際份數）與＋；快速點餐維持「−、數字、＋」。初次渲染與局部更新共用同一函式。
- **需求 3**：已登記商品卡底部整列移除（高度 0、無留白），改為照片右上角 🔔（36px，點擊範圍外擴到約 48px），點擊開啟該商品既有登記管理；頁首改為「🔔 我的補貨登記」。未登記且符合條件的商品仍保留新登記按鈕。
- **需求 4**：「一起加入」候選改為 `_pdNeedFor(pid).need > 0`（尚待購買 − 購物車已有，最低 0；尚待購買沿用後端已購買／訂購中扣除）。三個入口同步；按下前重新計算；購物車加減、清空、還原與本人資料更新後即時同步；完整本人登記清單不受影響。
- **需求 5**：已登記商品詳情不再傳入管理按鈕；共用詳情元件只新增兩個**選用**的呼叫端選項（未提供時行為不變，宅配頁未使用）。
- **只改 2 個產品檔**：`public/line-order.html`、`public/js/product-detail-modal.js`。後端、資料表、設定、環境變數、購物車保存格式都未變更；瀏覽器分頁狀態只有去重紀錄多一個欄位（兩方向相容，已實測）。
- **驗收**：新驗收 34 項（N 20、G 14）。全新解壓基準 14／20（失敗恰為 20 個 N、G 全過）；全新解壓候選版 34／0。前三輪 22、27、26 項於候選版全過。升級→回退→再升級 6／0。回歸見第 9 節。

## 1. 基準與附件

| 項目 | 指定值 | 實際 |
|---|---|---|
| 檔名 | `P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_CART_DATE_INTENT_QUOTA_CONTEXT_FIX_APP_ROOT.zip` | 相同（附件上傳檔名前綴為上傳系統自動加上） |
| SHA-256 | `c9fad861…1f27dfdd` | 相同 |
| 大小 | 26,049,131 bytes | 相同 |
| 檔案數／ZIP 項目數 | 1,271／1,345 | 相同 |
| Manifest | 1,268 筆＋3 份自我參照 | 逐筆大小與 SHA-256 相符；ZIP 內沒有 manifest 以外的檔案；沒有不安全路徑；沒有 `.env`、資料庫、`node_modules`、log、上傳資料 |

基準解壓後設為唯讀，另建工作樹；所有基準重現都在**全新解壓**的基準樹上執行。

**截圖未收到**：本次訊息只附上需求文字與基準 ZIP，`910_0.jpg`、`911_0.jpg`、`912.jpg`、`913.jpg`、`914.jpg`、`915.jpg`、`916.jpg`、`920.jpg` 都**沒有**隨附。本報告依需求文字與實際程式判斷畫面（911＝`openMyDemandsSheet()`、912／914＝點餐頁、913＝商品卡數量列與 `demand-row`、915／920＝商品詳情的一起加入與管理按鈕、916＝`openDemandBundleSheet()` 全部不可勾選），沒有聲稱看過任何截圖。

## 2. 需求 1：補貨通知穩定開啟「我的補貨登記」

### 2.1 稽核的完整流程

LIFF 一次導向頁（`_restockLiffPrimary`／`_restockLiffPrimaryRedirect`）→ 最終頁擷取連結（`_captureRestockLinkFromUrl`）→ 首屏 → `_beginIdentityRestoreLock()`（Recovery／Handoff）→ `_initRestockDeepLink()`：等待會員 Gate（有界 8 秒）與登入畫面、背景會員辨識（有界 4 秒）、商品對照（有界 6 秒）→ 忙碌判斷 → `openMyDemandsSheet({restock})` → 清單以有效本人資料顯示時 `_restockListShown()` 記錄開啟成效。網址整理（`_restockCleanupUrl`）在 Gate 與登入畫面結束後才執行，所以登入返回網址仍帶通知參數。導覽種類 `_restockNavKind`：`navigate`（新的一次開啟）、`reload`、`back_forward`、`continue`（`line_gate_return` 或 LIFF 登入回呼 `code`＋`liffClientId`）。

### 2.2 重現（未修改基準、實際瀏覽器流程）

| 項目 | 情境（受控） | 基準實際結果 |
|---|---|---|
| R2 | 店家「進站即需登入」；LIFF SDK 替身實際載入、`liff.init()` 延遲 9 秒 | 約第 10 秒登入視窗出現，診斷階段 `["product_ref_fetch","wait_gate","list_deferred"]`；已寫入 `restock_link_opened_*`（無狀態）；只有「你有一則補貨通知」提示。按 LINE 登入 → 以 `line_gate_return=entry` 返回（網址仍含通知參數）→ **沒有開清單、沒有開啟紀錄**（只停在點餐頁） |
| R3 | 同上，但顧客按「略過」 | 登入視窗關閉後**沒有開清單**，只剩提示 |
| R5 | 等待商品對照時顧客打開購物車；之後以登入返回接續同一通知網址 | 提示入口正確，但已寫入「已開啟」；接續進入時**被略過** |
| R4 | 通知連結同時帶 `recovery_token` | 還原結束（含顧客按「知道了」）後**永遠不開清單** |
| R9f | 清單已開、本人資料查詢不回應 | 17 秒後仍只有「載入中…」，沒有重試 |

重現時另發現：既有測試替身因 Playwright 路由順序，LIFF SDK 實際上從未載入（`window.liff` 未定義，所以登入視窗立即出現）；這也是過去驗收沒有涵蓋「LIFF 初始化較慢」的原因。本輪新驗收的 R2／R3 讓 SDK 替身實際載入；其他既有測試未改動。

### 2.3 根因（程式位置為基準版）

1. **把「開始處理」當成「已完成」**：`_initRestockDeepLink()` 在 `_restockScreenBusy()` 判斷之前呼叫 `_restockMarkOpened()`。只要畫面忙碌（登入視窗、購物車、詳情、其他登記視窗），清單沒有顯示也已被記為開啟；同一通知以 `continue`／`reload`／`back_forward` 再進入時，`_restockAlreadyOpened()` 直接略過。
2. **必要流程與顧客操作混為一談**：`_restockScreenBusy()` 把 `#lineMemberGate`（登入／好友 Gate）當成「顧客正在操作」而降級成提示，不會在登入完成後接續。8 秒等待上限之後才出現的 Gate（LIFF 較慢、好友確認）因此必然漏開。
3. **還原優先 = 永久略過**：`_restockDeepLinkDone=true` 之後 `if(_pageNeedsIdentityRestore()) return;`，還原結束後沒有任何接續呼叫；`_restockStartRefFetch()` 也因同一判斷不讀取商品對照。
4. **本人資料無逾時**：`_loadMyDemands()` 沒有逾時；清單只有失敗才顯示重新載入。

### 2.4 修正（本輪版）

| 位置 | 內容 |
|---|---|
| `_restockKeyOf()`／`_restockAlreadyOpened()`／`_restockMarkState()`（約 9888–9905 行） | 去重紀錄只在結果確定時寫入並記錄狀態：`shown`（有效本人資料已顯示）、`displayed`（清單已呈現登入入口）、`cancelled`（顧客關閉清單或通知入口、等待中自行開清單）。等待、延後、讀取失敗、逾時**不寫入**。重新整理／返回：三種狀態都不再自動開啟；登入返回：只有 `shown` 才不開啟。舊紀錄（無狀態）視為 `shown`。狀態不降級（`shown` > `cancelled` > `displayed`） |
| `_initRestockDeepLink()`（約 10034 行） | 階段化：`wait_restore` → `wait_gate` → `wait_ref` → `wait_overlay` → `deferred`／`showing`；每個非同步等待後都重新確認意圖仍有效（沿用既有 `_restockIntentAlive`：換會員／登出／顧客關閉或自行開清單即失效）。同一頁重複初始化仍只執行一次 |
| `_restockWaitIdentityRestore()`、`_endIdentityRestoreLock()` 設 `ended` | 還原進行中等待，結束後接續；商品對照改在還原結束後讀取（`_restockStartRefFetch`） |
| `_restockSystemOverlay()`／`_restockWaitSystemOverlay()` | 登入／好友 Gate、還原結果提示仍在畫面上：等它關閉後接續；顧客按登入離開本頁 → 不寫任何紀錄，返回後接續。等待期間不另顯示「正在開啟」 |
| `_restockScreenBusy()` | 只保留顧客自己的畫面（購物車、商品詳情、其他登記視窗）→ 不搶畫面、顯示通知入口（不寫紀錄）；關閉通知入口 ✕ 記為 `cancelled` |
| `closeDemandSheet()`、`_restockIntentCancel()` | 顧客主動關閉尚未以有效資料顯示的通知清單、或等待中自行開清單 → `cancelled`（身分改變不寫） |
| `_restockListShown()` | 有效本人資料實際顯示 → `shown` 與開啟成效（沿用既有 `open_key` 去重） |
| `_renderMyDemandsList()`／`openMyDemandsSheet()`／`_pdForceReloadMine()` | 通知開啟的清單 12 秒仍無本人資料 → 「讀取你的補貨登記逾時…」＋重新載入；重新載入不沿用卡住的查詢（舊查詢晚到依既有世代檢查視為過期） |
| `_rlDiag()` | 非敏感診斷：sessionStorage `restock_link_diag_<店>` 只存 `nav`、`phase`、`ref_fail`、最近 15 個階段代碼與時間；不含網址、權杖、會員或追蹤識別 |

診斷代碼：`wait_restore`、`wait_gate`、`wait_ref`、`wait_overlay`、`deferred`、`showing`、`list_shown`、`list_login_entry`、`list_timeout`、`already_opened`、`intent_cancelled`、`notice_dismissed`、`bundle_stale`，以及既有的 `product_ref_fetch`、`url_cleanup`、`list_resume` 等。

成效口徑不變：只在本人清單以有效資料實際顯示後記錄；等待、延後、取消、載入失敗、登入入口都不算；開清單不產生 `view_item`／`add_to_cart`（R1、R1b、R9）。

### 2.5 未能證明的部分

- 真機上偶發漏開是否**全部**來自上述路徑，無法在本環境證明。可能的其他觸發（未驗證）：LINE App 是否沿用同一個 LIFF 分頁與 sessionStorage；再次點同一則通知時，若網址帶 `code`＋`liffClientId` 會被判為 `continue`，而 30 分鐘內已 `shown` 的同一通知會依去重規則不再自動開啟（這是既有規則，本輪保留，因為它同時保護「登入返回不重複開窗」）。
- 已加入診斷代碼；真機若仍漏開，請依 `03_OPS_ROLLBACK_GUIDE.md` 第 5 節讀取並回報，不要直接歸因於網路或快取。

## 3. 需求 2：商品卡數量只顯示數字

`_cardFooterHtml()`（約 7846 行）是 `buildCard()` 初次渲染與 `updateProductCard()` 局部更新的唯一來源：

| 模式 | 數量 0 | 數量 > 0 |
|---|---|---|
| `quick_add` | ＋ | −、數字、＋（未改） |
| `detail_first` | ＋（開詳情） | `<span class="card-in-cart qnum">N</span>`＋（開詳情）；無障礙名稱「購物車已有 N 份」 |

數字只來自 `cart[id].qty`。停售、份額不足、日期失效、超量防護、部分加入提示（toast）都未改（C1、C2、前一輪 22 項）。

## 4. 需求 3：照片右上角鈴鐺

- `_demandEntryModel()`：本人仍有有效登記（`_pdMine`，後端確認、屬於目前會員）→ `kind:'bell'`；未登記且符合條件 → 原新登記按鈕。
- 鈴鐺是 `<button class="demand-btn is-registered demand-bell">`，圖示由 CSS 呈現，按鈕文字「已登記 N 份・管理登記」改為**只供螢幕閱讀器的無障礙名稱**（`demand-vh`，不佔版面）。入口列加上 `is-bell`：`height:0; margin:0`（不是透明或隱藏後佔同樣高度）。
- 位置：入口列改為 `position:static`，鈴鐺以商品卡為定位基準放在照片右上角（照片與卡片頂端重合）；卡片加 `has-demand-bell` 時右上行銷膠囊下移到 48px，左上緞帶、右下「僅外帶／僅外送」不動（C3 在 320／360／390／414 與字級 ×1.3 實測不重疊）。
- 點擊：沿用 `onDemandBtnClick()`（`stopPropagation`），`onProdCardClick`／`onProdCardKeydown` 已排除 `.demand-row` → 不開詳情、不加購、不產生事件（C4）。
- 同步：沿用 `_refreshDemandRow()` 局部更新（不重建商品卡，C5 以元素標記驗證）。換會員時立即作廢上一位會員的鈴鐺（`_pdWireIdentityWatch` 補上 `_refreshAllDemandRows()`；基準在新資料回來前會留著上一位的入口，C6）。
- 頁首：「🔔 我的補貨登記」。

## 5. 需求 4：一起加入只在仍有未放足的需求時顯示

| 位置 | 內容 |
|---|---|
| `_pdBundleCandidates()`（約 8963 行） | `_pdNeedFor(pid).need > 0`（＝ max(0, `_pdQty().toBuy` − 購物車)） |
| `_pdBundleLabel()` | 入口數字＝候選商品種類數 |
| `_pdBundleGuard()`、`_pdListBundleClick()`、詳情 `bundleGuard` | 按下前重新計算；已全部補足 → 不開一起加入畫面、留在原畫面、隱藏入口 |
| `_pdBundleEntriesSync()`／`_pdBundleSyncListBtn()`／`_pdBundleSyncDetail()` | 經 `updateBar()`（購物車加減、清空、還原都會經過）與本人資料更新後同步；清單只改按鈕、詳情只更新同一次開啟（已加入後不更新） |
| `_pdBundleItems()` | 候選在前；尚待購買已在購物車／訂購中的登記照舊列出原因（不可勾選） |
| `_renderDemandBundle()` | 開啟後若伺服器資料顯示已沒有候選 → 說明「都已在購物車或訂購中」，不顯示全部不可勾選的清單 |

完整本人清單（`_pdMineList`）、登記份數、通知都不受影響；日期不同或需選日期的需求仍是候選（由既有一起加入處理）；商品詳情排除當前商品的設計保留；成功一起加入後直接開購物車保留（B2）。

## 6. 需求 5：商品詳情移除重複管理按鈕

- `openProductDetail()` 改用 `_pdDetailDemand()`：已登記 → 不傳 `demand`；未登記、不能加入、符合條件 → 保留新登記入口（C8、C9）。
- `_pdDetailRefresh()`：晚到的本人資料確認已登記時一併移除新登記入口。
- `public/js/product-detail-modal.js`：`update()` 白名單加入 `demand`；新增選用 `bundleGuard`（回傳 false 時不關閉、不呼叫 `onBundle`）。未提供時行為與基準完全相同；`line-shipping.html` 未傳這兩個選項。

## 7. 新驗收（`scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-entry-card-detail-ui-fix.js`）

測試層級：[BR] 本機 Chrome（Playwright）實際點擊；[DB] 直接讀資料庫檔。受控回應：暫停／放行／502／非 JSON／不回應。模擬邊界：LINE 登入以測試替身（假 LIFF SDK＋測試簽發的會員工作階段）；「LIFF 初始化較慢」以替身 `initDelay` 重現；Recovery 以無效權杖走真實後端拒絕路徑；LINE Pay 未啟用；較大文字以「所有元素字級 ×1.3」模擬（不是作業系統設定）。**不是真機驗收。**

| 項目 | 分類 | 內容 | 基準（全新解壓） | 候選版（全新解壓） |
|---|---|---|---|---|
| R1 | G | 一般有效通知：開啟「我的補貨登記」並置頂本次通知商品，記錄 1 次開啟；不改購物車、不送單、不扣登記；不產生商品詳情瀏覽或加購事件 | ✓ | ✓ |
| R1b | G | 開清單後再開商品詳情與加入：view_item 1 次、add_to_cart 1 次，通知開啟仍為 1 次（不重複、不混算） | ✓ | ✓ |
| R12 | G | 正常直接瀏覽點餐頁（本人有登記）：不自行跳出通知清單或通知提示 | ✓ | ✓ |
| R5 | N | 顧客正在看購物車：不搶畫面、顯示通知入口、不留下「已開啟」紀錄；之後同一通知以登入返回接續進入時正常開啟並記錄 1 次 | ✗ | ✓ |
| R5b | G | 商品詳情開啟中：保留通知入口；按入口才開清單並記錄 1 次；之後重新整理不重複開啟、不重複計數 | ✓ | ✓ |
| R6 | G | 去重：清單顯示後重新整理、返回都不重複開啟，開啟只記錄 1 次 | ✓ | ✓ |
| R7 | G | 顧客關閉尚未載入完成的清單：舊回應不重開、重新整理不自動重開；顧客明確再點通知：正常開啟並記錄 1 次 | ✓ | ✓ |
| R8 | G | 等待中顧客手動開關清單／登出／換會員：舊回應不再開清單、不顯示舊入口、不記錄開啟 | ✓ | ✓ |
| R9 | G | 商品對照失敗／非 JSON／逾時：仍開啟本人清單並說明；本人資料失敗或非 JSON：顯示錯誤與重新載入、失敗時不記錄開啟，重試成功後才顯示；皆無瀏覽／加購事件 | ✓ | ✓ |
| R9f | N | 本人資料逾時：顯示「讀取逾時」與重新載入（不無聲停在載入中、不記錄開啟）；重試成功後顯示並記錄 1 次 | ✗ | ✓ |
| R4 | N | 身分／購物車還原進行中不開清單（還原優先）；還原結束後接續開啟本人清單並記錄 1 次（不再永久略過） | ✗ | ✓ |
| R2 | N | 進站登入視窗暫擋（LIFF 初始化較慢）：登入前不開清單、不留下「已開啟」紀錄；LINE 登入返回後接續開啟本人清單並記錄 1 次；重新整理不重複 | ✗ | ✓ |
| R3 | N | 進站登入視窗暫擋、顧客選擇略過：登入視窗關閉後接續開啟清單，未登入只顯示登入入口（不顯示任何本人資料） | ✗ | ✓ |
| C1 | G | 快速點餐：數量 0 只有＋；大於 0 為「−、數字、＋」（數字＝購物車實際份數）；重新整理（初次渲染）一致 | ✓ | ✓ |
| C2 | N | 先看商品再加購：數量 0 只有＋；大於 0 為「純數字＋」（不再顯示「已加入 N 份」）；＋仍開詳情、不直接增加；重新整理一致 | ✗ | ✓ |
| C3 | N | 已登記商品卡（320／360／390／414 寬與較大文字）：底部管理整列與留白移除；照片右上角鈴鐺（≥32px、點擊範圍外擴）不遮住名稱、熱銷／優惠標記與「僅外帶」標示 | ✗ | ✓ |
| C4 | N | 點鈴鐺：開啟該商品的既有登記管理（4 份）；不開商品詳情、不加入購物車、不產生事件；頁首入口為「🔔 我的補貨登記」 | ✗ | ✓ |
| C5 | N | 登記商品已放足購物車（4 份）：鈴鐺保留（加入購物車不等於登記完成）、數量列為「−、4、＋」；局部更新、不重建商品卡 | ✗ | ✓ |
| C6 | N | 鈴鐺依後端確認的本人資料同步：換會員確認前不顯示上一位的鈴鐺、確認後只顯示本人；取消登記後移除；登出後移除 | ✗ | ✓ |
| C7 | G | 尚未登記、符合登記條件的商品：仍保留可見的新登記入口，點擊開啟登記表單 | ✓ | ✓ |
| C7b | N | 新登記成功後：該商品卡改為照片右上角鈴鐺（局部更新、無管理整列） | ✗ | ✓ |
| C8 | N | 已登記商品詳情：移除「已登記 N 份・管理登記」按鈕；保留登記預選 4 份、提示與加入購物車 | ✗ | ✓ |
| C9 | G | 尚未登記商品（暫停販售）的詳情：新登記入口仍可用並開啟登記表單 | ✓ | ✓ |
| B1 | N | 登記 4＋2 份都已放足購物車：非登記商品詳情、已登記商品詳情、我的補貨登記清單都不顯示「一起加入」；本人清單仍列出兩筆登記 | ✗ | ✓ |
| B8 | N | 重新整理、購物車還原後結果一致（入口仍隱藏、份數不變、登記保留） | ✗ | ✓ |
| B4 | N | 購物車減少 1 份後入口恢復且只計 1 款；清空後恢復計 2 款（商品詳情排除當前商品：已登記商品詳情計 1） | ✗ | ✓ |
| B2/B9 | G | 登記 4、購物車 2：入口保留（1 款）、可補 2 份；一起加入成功後直接開購物車（購物車 4 份、加購事件 2 份） | ✓ | ✓ |
| B3 | N | 兩款登記只有一款未放足：入口數字只計該款（1）；已登記商品詳情排除當前商品後不顯示；一起加入畫面該款可勾選 | ✗ | ✓ |
| B4b | N | 詳情開啟中購物車份數改變：「一起加入」入口即時出現／隱藏，畫面維持在詳情 | ✗ | ✓ |
| B5 | N | 按下舊的「一起加入」前重新計算：已全部補足 → 不進入全不可勾選畫面，維持在原畫面並隱藏入口（詳情、清單皆同） | ✗ | ✓ |
| B7 | N | 購物車份數超過登記（6＞4）：不顯示入口、不減少購物車份數、登記保留 | ✗ | ✓ |
| B6 | N | 已購買 1、訂購中 1、購物車並存：尚待購買沿用後端（3）；購物車 3 不顯示入口；購物車 2 顯示入口、可補 1 份 | ✗ | ✓ |
| BZ | G | 前台沒有 JavaScript 錯誤（外部主機皆被攔截：https://static.line-scdn.net） | ✓ | ✓ |
| Z1 | G | 外部呼叫：真實 LINE／LINE Pay／Sandbox 0 次 | ✓ | ✓ |

結果：全新解壓基準 14 通過／20 失敗（失敗恰為 20 個 N；14 個 G 全過）；全新解壓候選版 34／0。截圖：`screenshots/`（`baseline_` 開頭為基準）。

## 8. 既有測試與斷言異動

原則：只改本輪規格明確改變的介面斷言；份數、權限、日期、事件、送單斷言不變；每處在腳本內以註解寫明舊斷言、新斷言與理由。修改前的腳本保留在基準套件中。

| 腳本（項目） | 需求 | 舊斷言 | 新斷言 | 第一次回歸（原腳本）基準／修正版 | 最終回歸（新腳本）基準／候選版 |
|---|---|---|---|---|---|
| `lib/r544p-part3.js`（由 `…payment-return-cart-flow-analytics-fix.js` 執行，B7） | 2 | 先看商品再加購商品卡 `/已加入 2 份/` | 商品卡只顯示數字 `2`（購物車份數 2、＋開詳情、不顯示減少、預選與事件斷言不變） | 44／0；43／1（B7） | 43／1（B7）；44／0 |
| `…c3-sale-status-demand.js` U10、U11 | 5、3 | 詳情 `.pdm-demand-btn` 為「已登記 2 份・管理登記」，並由詳情按鈕進入管理 | 詳情加入停用（暫停販售）且**沒有**管理按鈕、商品卡有鈴鐺；由鈴鐺進入管理，表單帶入 2 份、可取消（份數與取消斷言不變） | 328／4；298／6（U10 失敗後 `page.click` 逾時，其餘 30 項未執行） | 327／5（4 項既有時段失敗＋U10）；328／4（同一組 4 項既有時段失敗：O1、O6×2、O9） |
| `…c3-1-backup-manage-login.js` M1-2 | 5 | 恢復販售時詳情提供「已登記 2 份・管理登記」 | 詳情可加入、**不**顯示管理按鈕；商品卡有鈴鐺（M1-3 仍由商品卡入口改份數，份數斷言不變） | 54／0；53／1 | 53／1；54／0 |
| `…c4-2-demand-ui-refresh.js` P3-4 | 3 | 一般入口→已登記入口，商品卡高度變化 ≤2px | 入口列最終高度 0；商品卡位置變化 ≤2px；數量列只隨整列移除變動**一次**，幅度不超過移除的列高＋間距（規格衝突：舊斷言與「刪除整列及留白」不能同時成立） | 80／0；77／3 | 77／3；80／0 |
| `…c4-2-demand-ui-refresh.js` P3-5、P11-1 | 3 | 頁首 `📋 我的補貨登記` | 頁首 `🔔 我的補貨登記`（位置穩定與其餘文案斷言不變） | 同上 | 同上 |

說明：大量既有測試讀取 `#dr-<id> .demand-btn` 的文字「已登記 N 份・管理登記」做份數與會員隔離斷言。鈴鐺沿用同一按鈕類別，該文字保留為螢幕閱讀器用的無障礙名稱（畫面上不顯示、不佔高度），所以這些份數／隔離斷言**未修改且仍嚴格檢查**；「整列已移除」改由新驗收 C3、C5、C7b 以實際尺寸驗證。

另有一項由回歸發現、**修正產品而不是改測試**：`smoke-r54-4-mbv2-hf1-c4-5-restock-link.js` L3-4（未登入開啟通知清單後，網址仍含參數時重新整理不得重複開啟）。初版只記錄 `shown`，未登入時會重開；加入 `displayed` 狀態後通過，且不影響登入返回接續（前一輪 27 項 B8）。

## 9. 回歸

清單：前一輪所用 87 個既有套件＋前三輪驗收與其升級／回退腳本（共 93 個；不含本輪兩支新腳本）。執行器記錄每支的結束碼、✅／❌ 行數與失敗名稱（`01_TEST_RESULTS.json` → `regression.rows`）。

**第一次（修正版、原腳本）**：未修改基準樹與修正版同時、同一時段執行（12:37–14:07）。88 支兩版逐支相同；5 支不同：4 支是第 8 節的介面斷言，1 支是 `c4-5-restock-link` L3-4（產品問題，已修正產品，見第 8 節末）。

**最終（全新解壓候選版、新腳本）**：全新解壓基準＋相同測試檔 vs 全新解壓候選版，同時、同一時段執行（14:47–16:20）。兩邊只有 2 個產品檔不同。

| 結果 | 數量 |
|---|---|
| 兩版逐支相同 | **89** |
| 兩版不同（全部是第 8 節更新的斷言：基準只失敗那些項目，候選版全過或與原始既有結果相同） | 4 |
| 兩版皆全過 | 54 |
| 兩版相同的既有失敗／既有輸出 | 21 |
| 未執行（需要歷史版本根目錄 `*_OLD_ROOT`／`*_NEW_ROOT`，本環境沒有那些歷史套件；兩版相同，不算通過） | 15 |
| 兩版不同且候選版較差 | **0** |

兩版相同的既有失敗／既有輸出（與上一輪報告列出的既有問題一致；與本輪無關）：
- `smoke-r54-4-mbv2-hf1-c6-1-pause-claim-release-upgrade-rollback.js`：結束碼 1，✅ 0／❌ 1（兩版相同）
- `smoke-r54-4-mbv2-hf1-c6-1-restock-list-ui-timing-fix.js`：結束碼 1，✅ 14／❌ 0（兩版相同）
- `smoke-r54-4-mbv2-hf1-c6-1-upgrade-rollback.js`：結束碼 1，✅ 0／❌ 1（兩版相同）
- `smoke-r54-4-mbv2-hf1-c5-restock-conversion.js`：結束碼 1，✅ 38／❌ 4（兩版相同）
- `smoke-r48-popup-order-ui-browser.js`：結束碼 1，✅ 0／❌ 0（兩版相同）
- `static-audit-r48-popup-order-ui.js`：結束碼 1，✅ 0／❌ 0（兩版相同）
- `smoke-h1-4-12-popup-real-browser.js`：結束碼 1，✅ 1／❌ 0（兩版相同）
- `smoke-h1-4-11-line-order-page-mode.js`：結束碼 0，✅ 1／❌ 1（兩版相同）
- `smoke-h1-4-11-1-fixes.js`：結束碼 0，✅ 1／❌ 1（兩版相同）
- `smoke-h1-4-11-2-fixes.js`：結束碼 0，✅ 1／❌ 1（兩版相同）
- `smoke-h1-4-11-4-product-mode-visibility.js`：結束碼 0，✅ 1／❌ 1（兩版相同）
- `smoke-h1-4-11-4-1-both-disabled-product-filter.js`：結束碼 0，✅ 1／❌ 1（兩版相同）
- `smoke-cart-delivery-live-refresh.js`：結束碼 1，✅ 0／❌ 0（兩版相同）
- `smoke-hotfix26-f2.js`：結束碼 1，✅ 22／❌ 3（兩版相同）
- `static-audit-g1-6-ga4-h1-4-5.js`：結束碼 0，✅ 41／❌ 1（兩版相同）
- `static-audit-g1-6-ga4-h1-4-6.js`：結束碼 1，✅ 70／❌ 4（兩版相同）
- `static-audit-g1-6-ga4-h1-4-7.js`：結束碼 1，✅ 37／❌ 5（兩版相同）
- `run-g1-6-ga4-h1-4-4-view-item-runtime.js`：結束碼 1，✅ 0／❌ 0（兩版相同）
- `run-g1-6-ga4-h1-4-5-exposure-runtime.js`：結束碼 0，✅ 32／❌ 1（兩版相同）
- `run-g1-6-ga4-h1-4-6-runtime.js`：結束碼 0，✅ 38／❌ 1（兩版相同）

備註：`smoke-h1-4-11*`、`static-audit-g1-6-ga4-h1-4-5`、`run-g1-6-ga4-h1-4-5/6` 結束碼 0，❌ 計數來自摘要列（例如 `FAIL: 0`）的文字比對，實際全過；`c3-sale-status-demand` O1／O6／O9 與 `c5-restock-conversion` 4 項是上一輪已記錄的執行時段相依失敗（兩版同條件相同）；`smoke-cart-delivery-live-refresh`、`run-g1-6-ga4-h1-4-4-view-item-runtime`、`smoke-r48-popup-*`、`static-audit-r48`、`smoke-hotfix26-f2`、`static-audit-g1-6-ga4-h1-4-6/7` 為既有靜態比對或腳本錯誤；`c6-1-restock-list-ui-timing-fix` 為既有腳本例外（Response has been disposed），兩版相同。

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

指定驗收（全新解壓候選版）：上一輪 22 項 22／0、前一輪 27 項 27／0（B9「Recovery 還原優先」在其 2.5 秒檢查點仍成立：還原結果提示仍在畫面上時不開清單；還原結束後接續由本輪 R4 驗證）、前前一輪 26 項 26／0。這三輪的業務規則（供應日期意圖、今日／預購額度、部分加入、送單前阻擋、通知清單置頂、登入接續、晚到回應防護、付款返回等）因此維持。

空資料庫啟動（全新解壓候選版與基準）：健康檢查 200、點餐頁 200、246 個資料庫物件、結構雜湊 `a8fe3e31656f91ff`，兩版相同。

## 10. 升級／回退（`scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-entry-card-detail-ui-upgrade-rollback.js`）

同一資料庫、同一埠（同一瀏覽器來源）、同一瀏覽器分頁；每一步真實停機與啟動；基準為全新解壓。

| 步驟 | 結果 |
|---|---|
| U0 基準 | 建立現金訂單與補貨登記（4 份），購物車放足 4 份；點通知開清單、寫入舊格式紀錄（無 `st`）；重新整理不重開；商品卡為管理整列；已放足仍顯示一起加入（基準缺口）。基準自己重新啟動一次後，既有後端把外帶訂單 `pickup_type` 由 `''` 補為 `'store'`——兩版後端程式相同，之後各步驟都與這份快照比對 |
| U1 升級 | 結構雜湊相同；訂單／付款／登記／通知資料表內容相同；舊格式紀錄被視為已顯示（重新整理不重開）；購物車保留；鈴鐺、無整列、已放足不顯示一起加入；再點通知開啟並寫入新格式 `st:"shown"` |
| U2 回退 | 結構與資料相同；基準讀取新格式紀錄不出錯、重新整理不重開；基準畫面與缺口回來 |
| U3 再升級 | 結構與資料仍與最初相同；鈴鐺回來；減到 2 份後一起加入恢復（1）；無頁面錯誤 |

結果 6／0（全新解壓候選版）。回退會恢復的舊行為見 `03_OPS_ROLLBACK_GUIDE.md` 第 4 節。

## 11. 修改檔案

| 檔案 | 類型 | 說明 |
|---|---|---|
| `public/line-order.html` | 產品 | 第 2～6 節 |
| `public/js/product-detail-modal.js` | 產品（共用元件） | `update()` 允許 `demand`；選用 `bundleGuard` |
| `scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-entry-card-detail-ui-fix.js` | 新測試 | 本輪驗收 |
| `scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-entry-card-detail-ui-upgrade-rollback.js` | 新測試 | 升級／回退 |
| `scripts/lib/r544p-part3.js`、`scripts/smoke-r54-4-mbv2-hf1-c3-sale-status-demand.js`、`scripts/smoke-r54-4-mbv2-hf1-c3-1-backup-manage-login.js`、`scripts/smoke-r54-4-mbv2-hf1-c4-2-demand-ui-refresh.js` | 既有測試 | 第 8 節 |

| 檔案 | 基準 SHA-256 | 本輪 SHA-256 |
|---|---|---|
| `public/line-order.html` | `98bc65f9da6d4280e62c29cc4850f3d4e7f9531aefc0c030ee7eb79abfbb0d3c` | `e277d1ecf1ea8e681f34abb6008014f08aeb034b2e11a4c94e172f3508cda502` |
| `public/js/product-detail-modal.js` | `d36410fb7d6b35bf295ce0e8eb59a64cabe09073eaee79a2c885c92c7463a791` | `82ebc5012b6c3c00de0d796ba54251a6295e477a830e47a8786fddaaf0878dfe` |

`server.js`、`package.json`、`package-lock.json`、`routes/`、`utils/`、`middleware/`、`services/`、`public/`（除上列 2 檔）共 **237 個檔案**與基準逐檔 SHA-256 相同。付款授權與狀態機、通知發送引擎、登記份數結算、統計口徑、MBV2、`line-member-gate.js`、`line-shipping.html` 都未修改。

## 12. 未測或不適用

- 真機（LINE App 內）、真實 LINE 通知、真實 LINE Pay／Sandbox、正式環境：**未進行**。
- 圖片附件：未收到（第 1 節）。
- 需要歷史版本根目錄（`*_OLD_ROOT`／`*_NEW_ROOT`）的舊升級／回退腳本：本環境沒有那些歷史套件 → **未執行**，不算通過（第 9 節列出）。
- 多分頁同時操作同一購物車、iOS Safari 實機字級設定：未測。
- 一般流程手動改日期後重開購物車（另案）：未修改；本輪測試未受其影響。

## 13. 真機驗收步驟

見 `03_OPS_ROLLBACK_GUIDE.md` 第 5 節（10 步，含進站登入返回、顧客操作中、鈴鐺、放足購物車、詳情、換帳號與診斷代碼讀取）。

## 14. 套件與交付

- 套件組成：全新解壓基準 → 覆蓋 2 個產品檔 → 加入 2 支新腳本、覆蓋 4 個更新的測試檔 → 加入本文件資料夾 `docs/R54_4_MBV2_HF1_C6_2_RESTOCK_ENTRY_CARD_DETAIL_UI_FIX/`（00～03 與 `screenshots/`）。
- 產品程式凍結後才建立候選版；候選版（只含程式與測試）全新解壓後執行：新驗收 34／0、升級／回退 6／0、前三輪驗收 22／27／26 全過、93 支成對回歸、空資料庫啟動。最終 ZIP 只多了本文件資料夾，全新解壓後逐位元組核對產品與測試檔與測過的候選版相同。
- 排除：`.env`（保留 `.env.example`）、資料庫、`node_modules`、`.git`、上傳資料、log、測試暫存（`scripts/qa-screenshots/`、`data/pos.db` 等）、憑證。
- 自我參照規則：`02_FILE_MANIFEST.json` 列出套件內所有檔案的大小與 SHA-256，**排除 `00_FINAL_REPORT.md`、`01_TEST_RESULTS.json`、`02_FILE_MANIFEST.json` 三份**（03 與截圖有列入）。ZIP 自身的 SHA-256、大小、檔案數、項目數記錄在套件外同名的最終報告與交付訊息。

## 15. 結論

本輪修正補貨通知在「必要登入／還原／Gate 晚出現」時被錯誤記為已開啟或永久略過的問題，並完成商品卡數字、照片鈴鐺、一起加入候選與詳情按鈕四項介面調整；後端、資料庫、付款、通知發送、結算與統計口徑都未變動。**尚未部署，尚未完成真機與真實付款驗收**，停在交付審核。
