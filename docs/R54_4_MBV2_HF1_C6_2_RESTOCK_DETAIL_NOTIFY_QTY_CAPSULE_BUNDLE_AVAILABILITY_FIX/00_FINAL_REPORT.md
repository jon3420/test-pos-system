# R54.4／MBV2-HF1-C6.2 商品詳情補貨通知入口、數量膠囊與一起加入可用性補修 — 最終報告

命名：`R54_4_MBV2_HF1_C6_2_RESTOCK_DETAIL_NOTIFY_QTY_CAPSULE_BUNDLE_AVAILABILITY_FIX`
狀態：**停在交付審核階段。未部署；未做真機驗收；未做真實 LINE 登入；未發送真實 LINE 通知；未呼叫真實 LINE Pay／Sandbox；未操作正式資料；未進行 C6.3。**

## 0. 摘要

- **A 通知入口**：已登記商品（正常販售與暫停販售）的詳情綠色登記說明框底部新增通知入口。文案依後端本週期狀態：已有效訂閱 →「🔔 管理補貨通知」；可訂閱而未訂閱（含已取消、需重新確認）→「🔔 補貨通知我」；通知不可用、設定未知、本週期已通知或表單不可操作 →「管理補貨登記」（不顯示訂閱承諾）。點擊只開啟該商品既有的登記／通知表單，不送出任何異動。商品列表維持現況。
- **B 數量膠囊**：商品卡有份數時，數字與＋（快速模式為−、數字、＋）整合成一個連續的圓角膠囊；數字區不加份數、不冒泡開詳情。detail_first／quick_add 語意、停用條件不變。
- **C 一起加入**：入口、種類數、點擊檢查改用與一起加入畫面「同一份模型」判斷「實際可加入」（任一有效供應日期 can＞0），不再只看 need＞0。豬心放足＋鳳爪暫停時各入口都隱藏；點擊後最新資料顯示全部不可加入時，改為簡短原因＋返回／繼續選購。
- **驗收**：新驗收 26 項（N 15、G 11）——全新解壓基準 11／15（失敗恰為 15 個 N、11 個 G 全過），全新解壓候選版 26／0。升級／回退 6／0。成對回歸 98 支：兩版相同 96 支（全過 67、相同既有失敗 10、未執行 19），2 支差異皆為預期（本輪新驗收、依新規格修改斷言的 B9），候選版較差 0。
- **範圍**：只改 `public/line-order.html` 與共用 `public/js/product-detail-modal.js`（新增選用參數）。後端、資料表、設定、購物車保存格式、瀏覽器儲存鍵都沒有變。

## 1. 基準核對

| 項目 | 指定值 | 實際 |
|---|---|---|
| 檔名 | `P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_RESTOCK_REOPEN_LOGIN_ATTEMPT_FIX_APP_ROOT(1).zip` | 本次附件 `cbc76f23-P3CD_DEPLOY_…_RESTOCK_REOPEN_LOGIN_ATTEMPT_FIX_APP_ROOT.zip`（上傳時加了前綴；內容以下列數值核對） |
| SHA-256 | `d4806e1e…27617c0e2f4` | 相同 |
| 大小 | 30,357,487 bytes | 相同 |
| 檔案數／ZIP 項目數 | 1,341／1,419 | 相同 |
| Manifest | 1,338 筆＋3 份自我參照 | 1,338 筆大小與 SHA-256 全部相符；清單外只有 3 份自我參照；無不安全路徑；無 `.env`、資料庫、`node_modules`、log、上傳資料 |

基準樹（未修改）與工作樹分別解壓；正式比較使用另外全新解壓的基準與候選版。

**截圖**：本次訊息只附 ZIP 與需求文字，**未附任何截圖**。缺少：`945_0.jpg`、`946_0.jpg`、`946_0(1).jpg`、`947_0.jpg`、`948_0.jpg`、`951.jpg`、`951(1).jpg`、`953.jpg`、`953(1).jpg`。我沒有看過這些圖；圖中情境依需求文字描述在新驗收重建（A1 列表、A2／A3 詳情、C1 圖 948、C5、A7 圖 953）。

## 2. 修改 A：已登記商品詳情的通知入口

### 2.1 稽核結果（後端既有欄位，未修改）

| 來源 | 欄位 | 值 |
|---|---|---|
| `/api/product-demand/mine`（`utils/productDemand.js` `listMine`） | `notify_consent` | `consentStatusFor()`：只看**綁定本週期 `request_uuid`** 的同意 → `granted`／`revoked`／`reconfirm_required`（舊版未綁週期的同意一律顯示為需重新確認）／`none` |
| 同上 | `restock_notify` | `requestNotifyState()`：本週期 `accepted`（已交 LINE 受理）／`in_progress`／`none` |
| `/api/product-demand/config` | `notify_available`、`subscribe_mode` | 通知是否可用（開關＋權杖＋LIFF 設定完整，後端判定）、訂閱方式 |

基準問題：詳情只有說明文字，沒有入口；鈴鐺只代表「有本人有效登記」，前台也沒有任何地方以本週期狀態決定通知文案（只在表單內處理）。

### 2.2 變更（`public/line-order.html`，候選版行號）

| 位置 | 內容 |
|---|---|
| `_pdNotifyEntryState`、`_pdDetailNotifyAction`（9084–9097） | 狀態判斷：通知不可用／設定未知 → `manage`；本週期 `restock_notify='accepted'` → `manage`；`notify_consent='granted'` → `subscribed`；`_demandCanModify` 成立（表單會出現訂閱按鈕或勾選框）→ `can_subscribe`；其餘 → `manage` |
| `_pdDetailModel`（9110） | 只有綠色說明框存在（本人有效登記、remaining＞0）時才產生 `noteAction`，正常販售與暫停販售都適用 |
| `_pdDetailOpenProps`（9082）、`openProductDetail` 的 `onDemandNoteAction`（8052） | 傳給共用元件；點擊 → `openDemandSheet(pid, 'detail_notify')`（既有的該商品表單） |
| `_pdDetailRefresh`（9139） | 本人資料晚到、換會員：同一次開啟的詳情一起更新入口（既有範圍保護：token、會員；顧客已調整數量時不改數量） |
| `_pdDetailNoteActionSync`（9098）＋`_pdStartConfigFetch`（8667） | 公開設定晚到：只更新入口文案，不改數量、不重開已關閉的詳情；會員已改變時交給 `_pdDetailRefresh` |
| CSS `.pdm-demand-note-btn`（374） | 綠框內的次要按鈕（白底綠框、寬度隨框、最小高度 40px）；不在固定底部 |

`public/js/product-detail-modal.js`：新增選用 `product.demandNoteAction`、`opts.onDemandNoteAction`；只在 `demandNote` 顯示時於框內底部渲染；點擊先關閉詳情再交給呼叫端（與既有 `onDemand` 相同模式）；`update()` 白名單加入 `demandNoteAction`。未提供時畫面與行為與基準完全相同（宅配頁未修改）。

**資料保護**：開啟表單不送出 `register`／`subscribe`／`consent`／`cancel`，不改份數、偏好、同意、通知紀錄，不改購物車、不產生加購事件（A5 實測，資料庫前後相同）。訂閱、取消通知仍需表單內既有的明確操作；同一次登記只通知一次、同意綁定登記週期、取消通知保留登記等規則都在後端，未改。不恢復獨立整條「已登記 N 份・管理登記」按鈕。

## 3. 修改 B：商品卡數量膠囊

**根因**：`_cardFooterHtml()`（基準 7846）的 detail_first 以 `.card-act`（`gap:6px`）並排數字與圓形＋；quick_add 以 `.qty-ctrl`（`gap:6px`、三個圓形按鈕）。數字點擊在 detail_first 會冒泡成開啟詳情（`onProdCardClick` 只排除 `.qty-ctrl, .add-btn`）。

**變更**：
- `_cardFooterHtml()`（7861）：有份數時外層加 `qty-capsule`；detail_first 不可加購時只顯示數字（`qty-capsule-solo`），**不為外觀放上可用的＋**；quick_add 停用狀態仍為 `disabled` 的＋。沒有份數時維持單一＋。
- CSS（162–172，只作用在 `.prod-footer`，購物車列不變）：外框連續 `#04a046`、左右圓角 999px；數字區 `#e7f7ed` 底、`#0f3d22` 字；＋區 `#04a046` 底、白字；−區白底。`.prod-footer` 允許換行（價格過長時整組換到下一行，不重疊）。
- `onProdCardClick`／`onProdCardKeydown`（7889／7941）：保留原 `closest('.qty-ctrl, .add-btn')`，另加 `closest('.qty-capsule')`，數字區不冒泡開詳情。
- 點擊處理（`onCardPlus`、`chgQty`）未改：detail_first 的＋仍開詳情；quick_add 的＋仍沿用登記快速補足／加 1；−照舊。

## 4. 修改 C：一起加入可用性

### 4.1 重現（未修改基準，新驗收 C1／C2／C5，實際瀏覽器）

豬心登記 5、購物車 5；鳳爪登記 7、暫停販售：未登記商品詳情、豬心詳情與「我的補貨登記」清單都顯示「一起加入（1）」，點進去只有鳳爪一列且無法勾選（C1、C2 基準失敗）。另外豬心可加入＋鳳爪暫停＋額度滿時基準計為（3）（C5）。

### 4.2 根因

- `_pdBundleCandidates()`（基準 8963）只檢查 `need>0`（`_pdNeedFor`：尚待購買 − 購物車）。
- 一起加入畫面的 `_pdBundleModel()`（基準 9138）另外檢查商品是否提供、方式、實際供應日期、購物車情境與共用加購驗證（`checkCartIncrement`：販售狀態、今日／預購額度），算出兩列 `can` 都是 0。
- 入口顯示（`_pdBundleSyncListBtn`、`_pdBundleSyncDetail`、`_pdDetailModel`、清單內按鈕）、計數與點擊檢查（`_pdBundleGuard`）都只用前者 → 與後者不一致。

### 4.3 變更（候選版行號）

| 位置 | 內容 |
|---|---|
| `_pdBundleNeedList`（8991） | 原本的 need＞0 清單（保留，供原因說明） |
| `_pdBundleRowAddable`、`_pdBundleAddableRows`、`_pdBundleCandidates`（8998–9015） | 候選＝need＞0 **且**在 `_pdBundleModel` 中任一有效供應日期 `can>0`（多日期待選時不要求先選日期；購物車已有商品時沿用購物車的方式與日期）。估算以暫用狀態物件計算；`_pdWithMode` 只在同步計算期間暫換方式／日期並立即還原 → 不改購物車、取餐方式、日期意圖、登記，不記錄事件（C7、C8、C10 實測） |
| `_pdBundleGuard`（9021） | 從詳情按下時，排除該次開啟的商品（與詳情入口顯示、計數同一規則）；清單按下時不排除 |
| `_pdBundleEntriesSync`（9031）＋`_pdBundleAddKey`（9016） | 一起加入畫面已開啟時，可加入集合改變（購物車、販售狀態、額度、本人資料）→ 重畫同一張畫面（保留勾選；送出中不重畫） |
| `renderMenu`（7655 結尾）、`_c62RefreshMenuForAdd`（8122） | 菜單重新整理後同步入口（販售狀態、供應日期、額度） |
| `_renderDemandBundle`（9340） | 仍有需求但全部不可加入 → `#dbNoneAddable`：簡短說明、購物車情境（若有）、各商品原因、「繼續選購」與（從清單進入時）「返回我的補貨登記」；不顯示整張無法勾選的清單。全部已放足仍為原本的 `#dbEmpty` 文字 |

數字括號＝該入口範圍內可加入的**商品種類數**。完整「我的補貨登記」清單不受影響：隱藏入口不刪登記、不扣需求、不標記完成（C1、C10）。沒有「加過一次就永久隱藏」的旗標：每次都依目前購物車與資料重算（C3：放足 → 隱藏，減少 → 恢復）。

## 5. 驗收結果

### 5.1 新驗收（`scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-detail-notify-qty-capsule-bundle-fix.js`）

模擬邊界：本機 Chrome（Playwright）**桌面行動裝置模擬**，非真機；LINE 登入為測試替身；「本週期已通知」以資料庫 fixture；C9 以受控改寫本人資料回應；較大文字以字級 ×1.3 模擬；LINE Pay 未啟用。同一份腳本、相同測試檔，全新解壓基準與候選版同時執行（同一時鐘）。

| 項目 | 分類 | 內容 | 基準 | 候選版 |
|---|---|---|---|---|
| A1 | G | 列表：已登記（正常／暫停）只有鈴鐺、卡片下方無整列或可見的「已登記・管理登記」；未登記暫停商品維持「🔔 補貨通知我」；頁首維持 | ✓ | ✓ |
| A2 | N | 正常販售已登記：綠框底部「🔔 補貨通知我」（框內、不在固定底部、不壓數量列）；加入購物車仍主要 | ✗ | ✓ |
| A3 | N | 暫停販售已登記：綠框（含無法加入說明）底部入口；加入仍停用 | ✗ | ✓ |
| A4 | N | 已訂閱 →「🔔 管理補貨通知」；已取消 →「🔔 補貨通知我」；本週期已通知、通知關閉 → 無通知承諾；點擊仍可管理／取消 | ✗ | ✓ |
| A5 | N | 點擊只開啟該商品表單（份數、偏好照舊、未預勾）；無登記異動請求；資料庫、購物車、事件不變；暫停仍不能加購 | ✗ | ✓ |
| A6 | N | 本人資料晚到不重設手動數量；設定晚到只改文案；已關閉詳情不重開；換會員確認前後不顯示上一位的資料；B→A 恢復 | ✗ | ✓ |
| A7 | G | 未登記暫停商品：沿用既有新登記入口，不自動送出 | ✓ | ✓ |
| B1 | N | detail_first：連續膠囊（顏色、圓角、實際數量、無「已加入」）；未加入維持單一＋ | ✗ | ✓ |
| B2 | G | detail_first：＋開詳情、不直接加一 | ✓ | ✓ |
| B2b | N | detail_first：點數字不加份數、不開詳情 | ✗ | ✓ |
| B3 | N | quick_add：−數字＋同一膠囊；數字不加份、不開詳情；＋加 1、−減 1 | ✗ | ✓ |
| B4 | G | quick_add：登記快速補足 5 份；暫停商品＋停用、−可減 | ✓ | ✓ |
| B5 | N | 320／360／390／414 × 一般／較大文字 × 兩種模式：$1,280 與 128 份膠囊不重疊、不溢出、可點 | ✗ | ✓ |
| C1 | N | 豬心放足＋鳳爪暫停：四個入口都隱藏；清單兩筆登記保留 | ✗ | ✓ |
| C2 | N | 舊按鈕（清單、詳情）按下時重新檢查，不開出全不可勾選畫面 | ✗ | ✓ |
| C3 | G | 全部放足隱藏；減少一份恢復（1）；清空恢復（2）；詳情排除當前商品 | ✓ | ✓ |
| C4 | G | 登記 3、購物車 1：只補 2 份 | ✓ | ✓ |
| C5 | N | 可加入＋暫停＋額度滿：種類數只計 1；畫面只有可加入者可勾選，其他保留原因 | ✗ | ✓ |
| C6 | G | 已購買 1、待付款 1：尚待購買沿用後端，不重複帶入 | ✓ | ✓ |
| C7 | G | 空購物車、兩個供應日期：入口（2）可進入、不強制先選方式；估算不改方式／日期／購物車、無事件 | ✓ | ✓ |
| C8 | N | 只能預約下個營業日的商品：空購物車顯示；購物車已有今日商品 → 隱藏，不切換 | ✗ | ✓ |
| C9 | N | 點擊後最新資料全部不可加入 → 簡短原因＋返回／繼續選購；購物車不變 | ✗ | ✓ |
| C10 | G | 入口顯示或隱藏不刪登記、不扣需求、不送異動 | ✓ | ✓ |
| C11 | N | 暫停 → 隱藏；恢復販售並取得最新菜單 → 出現；再暫停 → 已開啟詳情即時隱藏；重新整理後依最新狀態 | ✗ | ✓ |
| BZ | G | 前台無 JavaScript 錯誤 | ✓ | ✓ |
| Z1 | G | 真實 LINE／LINE Pay／Sandbox 0 次 | ✓ | ✓ |

結果：**基準 11／15（失敗恰為 15 個 N；11 個 G 全過）；候選版 26／0。**

C11 的「取得最新菜單」使用頁面既有路徑（重新整理頁面；商品詳情加入前的 `_c62RefreshMenuForAdd`）。頁面的 60 秒輪詢只在店家營業狀態改變時才重抓菜單（既有行為，未改），所以單純改商品販售狀態時，入口會在下次取得菜單（加入前、開購物車、重新整理）時同步；按下入口時的重新檢查仍以當下資料為準，最終由送單時後端驗證。

### 5.2 既有指定驗收（全新解壓候選版）

| 套件 | 結果 |
|---|---|
| 上一輪 `restock-reopen-login-attempt-fix`（11） | 11／0（兩版相同） |
| `restock-entry-card-detail-ui-fix`（34） | 34／0 |
| `cart-date-intent-quota-context-fix`（22） | 22／0 |
| `restock-date-intent-lifecycle-fix`（27） | 27／0 |
| `restock-link-demand-list-defer-fulfillment-fix`（26） | 26／0 |
| `first-login-async-scope-fix`（16） | 16／0 |
| `demand-cart-order-settlement`（44，B9 依新規格修改） | 44／0（基準 43／1，失敗為 B9） |

第六節 D 要求保留的行為：再次點擊→登入返回、重複回呼不重複開窗與計數（上一輪 11 項）；換會員、首次登入、晚到回應（first-login 16 項＋本輪 A6）；日期意圖、額度、後端超量拒絕（22＋27 項）——全部通過且兩版相同。

## 6. 既有斷言異動

只有一處：`scripts/smoke-r54-4-mbv2-hf1-c6-2-demand-cart-order-settlement.js` B9（基準檔 SHA-256 `021bd057…6121a050`）。

| | 內容 |
|---|---|
| 舊斷言 | 直接開啟一起加入畫面（購物車已有商品、鳳爪已在購物車、豬耳需預約下個營業日）：以 `.db-row` 的停用勾選框列出兩列，`by(P.claw).dis` 為真 |
| 新斷言 | 兩款都不可加入 → `#dbNoneAddable`＋原因清單 `#dbNoneList`（勾選框數 0）＋「繼續選購」；**保留**：情境說明含「依購物車」「外帶自取・今日」、鳳爪「已在購物車」、豬耳「需預約下個營業日」；**新增**：購物車份數前後相同 |
| 原因 | 本輪規格 C5：全部不可加入時不讓顧客停在整張無法勾選的清單 |

沒有放寬份數、權限、日期、送單或事件去重斷言。

## 7. 升級／回退（`…-restock-detail-notify-qty-capsule-bundle-upgrade-rollback.js`）

同一資料庫、同一埠、同一瀏覽器分頁；全新解壓基準 → 候選版 → 回退 → 再升級，每步真實停機與啟動。

| 步驟 | 結果 |
|---|---|
| U0 基準 | 現金訂單、登記豬心 5／鳳爪 7；購物車豬心 5 → 仍顯示一起加入（缺口）、詳情無入口、無膠囊 |
| U1 修正版 | 結構雜湊與業務資料相同；購物車（商品、份數、方式、日期）相同；三項修正生效；**不新增 localStorage／sessionStorage 鍵**；點餐頁載入新快取參數 `dnqb` |
| U2 回退 | 結構、業務資料、購物車相同；基準正常讀取修正版留下的狀態、無頁面錯誤；三項缺口恢復（回退限制） |
| U3 再升級 | 仍與最初相同；修正行為恢復 |

結果 6／0。開發期間有一次執行為 4／2（U2、U3，當時輸出未保存細節）；之後以同一指令再執行 3 次（含正式執行）皆 6／0，未能重現，列為可能的不穩定，未放寬斷言。

## 8. 成對回歸

清單：上一輪的 95 支＋上一輪新增 2 支＋本輪新驗收，共 98 支。全新解壓基準（加上相同測試檔）與全新解壓候選版**同時**執行（11:10–12:50，同一時鐘）。比對結束碼、✅／❌ 行數與名稱，另比對正規化後的所有判定行（PASS／FAIL／✓／✗ 等）。

| 結果 | 數量 |
|---|---|
| 兩版相同且全過 | **67** |
| 兩版相同的既有失敗／既有輸出 | **10** |
| 未執行（需要 `*_ROOT` 歷史版本根目錄，兩版相同，不算通過） | **19** |
| 預期差異（本輪新驗收；B9 依新規格修改） | **2** |
| 候選版較差 | **0** |

既有失敗（兩版逐行相同）：
- `smoke-r54-4-mbv2-hf1-c5-restock-conversion.js`：結束碼 1，✅ 38／❌ 4（B1–B4，上一輪已記錄）
- `smoke-r54-4-mbv2-hf1-c3-sale-status-demand.js`：結束碼 1，✅ 328／❌ 4
- `run-r54-4-mbv2-ui.js`：結束碼 0，✅ 19／❌ 1
- `smoke-r48-popup-order-ui-browser.js`：結束碼 1
- `static-audit-r48-popup-order-ui.js`：結束碼 1，PASS 25／FAIL 12
- `smoke-cart-delivery-live-refresh.js`：結束碼 1（腳本錯誤）
- `smoke-hotfix26-f2.js`：結束碼 1，PASS 22／FAIL 3
- `static-audit-g1-6-ga4-h1-4-6.js`：結束碼 1，PASS 69／FAIL 3
- `static-audit-g1-6-ga4-h1-4-7.js`：結束碼 1，PASS 36／FAIL 4
- `run-g1-6-ga4-h1-4-4-view-item-runtime.js`：結束碼 1（jsdom 腳本錯誤，同一行；只有一行堆疊順序因時序不同）

與上一輪報告的差異（兩版仍相同，不算改善）：`payment-return-cart-flow-analytics-fix` 本次 44／0（上一輪在 18:40 執行時為時鐘相依失敗）；`smoke-h1-4-11*`、`static-audit-g1-6-ga4-h1-4-5`、`run-g1-6-ga4-h1-4-5/6` 本次無 ❌；`c6-1-restock-list-ui-timing-fix` 本次 28／0。兩支 `c6-1-*-upgrade-rollback`（以「❌ 需要 …_ROOT」結束）本輪歸為未執行（上一輪列在既有輸出）。

未執行清單（19）：`c6-2-first-login-async-scope`、`c6-2-payment-auth-conversion-async-scope`、`c6-2-payment-return-cart-flow-analytics`、`c6-2`、`c6-2-durable-recovery`、`c6-2-state-edge`、`c6-2-legacy-review-scan`、`c6`、`c5-4-2-payment-guard`、`c5-4-2`、`c5-4`、`c6-2-restock-link-demand-list-defer-fulfillment`、`c6-2-restock-date-intent-lifecycle`、`c6-2-cart-date-intent-quota-context`、`c6-2-restock-entry-card-detail-ui`、`c6-2-restock-reopen-login-attempt`、`c6-1-pause-claim-release`、`c6-1` 的 upgrade-rollback，以及 `c5-3-upgrade`（完整檔名見 `01_TEST_RESULTS.json`）。

靜態稽核另以逐支比對：25 支兩版 PASS／FAIL 相同。開發中曾因新增註解超出 `static-audit-g1-6-ga4-h1-4-6` 一條 4000 字元的正規式範圍而多 1 項失敗；已改為把新程式放在該範圍外（不修改稽核、不改基準註解），最終兩版同為 69／3。

**測試環境限制（如實記錄）**：測試庫在重新啟動伺服器時沿用同一埠；兩版同時執行時，另一邊可能在空檔取得該埠。本輪第一次成對執行的新驗收基準側因此出現 2 項登入錯誤與連帶失敗（候選版未受影響）；那次也是在 B9 調整之前的候選版，已中止並以最終候選版重跑全部 98 支。正式結果中新驗收基準側的失敗恰為 15 個 N，未見該現象。

## 9. 資料庫與啟動

資料庫結構無變更。全新空資料庫啟動：基準與候選版皆健康檢查 200、點餐頁 200、共用元件 200、246 個物件、結構雜湊 `a8fe3e31656f91ff`（與上一輪相同）。同一資料庫第二次啟動兩版都是 247 個物件（既有行為）。

## 10. 修改檔案

| 檔案 | 類型 | 基準 SHA-256 | 本輪 SHA-256 |
|---|---|---|---|
| `public/line-order.html` | 產品 | `142fed9a4da17baf7d04e1051ba7eeb40e4091027c0e65eef609eec2ae6d0384` | 見 `02_FILE_MANIFEST.json` |
| `public/js/product-detail-modal.js` | 產品（共用，新增選用參數） | `82ebc5012b6c3c00de0d796ba54251a6295e477a830e47a8786fddaaf0878dfe` | 見 `02_FILE_MANIFEST.json` |
| `scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-detail-notify-qty-capsule-bundle-fix.js` | 新測試 | — | — |
| `scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-detail-notify-qty-capsule-bundle-upgrade-rollback.js` | 新測試 | — | — |
| `scripts/smoke-r54-4-mbv2-hf1-c6-2-demand-cart-order-settlement.js` | 修改既有測試（B9） | `021bd05730355af3671f3e204f385efb239c0bf6b2db75d734dead966121a050` | 見 `02_FILE_MANIFEST.json` |

其餘檔案（含 `server.js`、`routes/`、`utils/`、`line-shipping.html`、`line-member-gate.js`、`css/product-detail-modal.css`）與基準逐位元組相同。付款授權、訂單成立判斷、通知發送引擎、登記份數結算、Analytics 定義都未修改。

## 11. 截圖（`screenshots/`）

- 候選版：`a1_…`～`c9_…`（新驗收各案例）；`b5_{quick_add|detail_first}_{320|414}[_big].png`（商品卡膠囊）。
- 基準：`baseline_` 開頭（同一案例在基準的畫面）。
- 補充（套件外腳本，不是驗收）：`cap_cards_{320|360|390|414}[_big].png`、`cap_detail_{available|paused}_{寬}[_big].png`；16 組量測皆為入口在綠框內、不與數量列重疊。
- 全部為桌面 Chrome 行動裝置模擬，**不是真機截圖**。

## 12. 未執行或不適用

- 真機（LINE App 內建瀏覽器、iOS／Android 系統大字體）、真實 LINE 登入、真實 LINE 通知、真實 LINE Pay／Sandbox、正式環境：**未進行**。
- 「本週期已通知」只以資料庫 fixture 重現，沒有走真實通知發送。
- 需要歷史版本根目錄的舊升級／回退腳本：19 支未執行，不算通過（第 8 節）。
- 頁面在店家營業狀態不變時不會自行定時重抓菜單（既有設計）；單純改販售狀態後的入口同步，依賴下次取得菜單（第 5.1 節）。

## 13. 真機驗收步驟

見 `03_OPS_ROLLBACK_GUIDE.md` 第 5 節。

## 14. 套件

- 組成：全新解壓基準 → 覆蓋 2 個產品檔與 1 個修改測試 → 加入 2 支新腳本 → 加入本文件資料夾。
- 候選版（只含程式與測試）全新解壓後執行所有驗收、升級回退與成對回歸；最終 ZIP 只多文件資料夾，全新解壓後逐位元組核對產品與測試檔，並重跑本輪主要驗收。
- 排除：`.env`（保留 `.env.example`）、資料庫、`node_modules`、`.git`、上傳資料、log、測試暫存、憑證。
- `02_FILE_MANIFEST.json` 不列 00／01／02 三份自我參照；ZIP 自身數值記錄在套件外同名報告附錄。

## 15. 結論

詳情綠框內有依本週期狀態的通知入口；商品卡數量改為連續膠囊；一起加入入口、數字、點擊與畫面改用同一份「實際可加入」判斷。後端與資料未變，回退只需覆蓋兩個前台檔。**尚未部署，尚未完成真機與真實付款驗收**，停在交付審核。
