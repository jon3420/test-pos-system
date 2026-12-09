# R54.4／MBV2-HF1-C6.2 統一商品加購方式（LINE 點餐／冷藏宅配／快閃取餐）R2 — 獨立審核補修報告

命名：`R54_4_MBV2_HF1_C6_2_UNIFIED_ADD_MODE_SHIPPING_POPUP`（R2）
狀態：**停在交付審核。未部署；未操作正式資料；未發送真實 LINE 訊息；未呼叫 LINE Pay／Sandbox；未做真機驗收；未開始 C6.3。**

> 本 R2 只補獨立審核（`POS_UNIFIED_ADD_MODE_SHIPPING_POPUP_INDEPENDENT_REVIEW_20261208.md`）指出的兩個數量問題。使用者決定不變：同一組設定畫面、兩個選項、一顆儲存按鈕，儲存一次三通路一起採用；沒有新增設定鍵、沒有通路或場次覆寫、沒有重開已取消的日期議題、沒有擴大為 C6.3。

## 0. 摘要

| 項目 | 結果 |
|---|---|
| 問題 A：快閃詳情的驗證讀取會先改寫購物車 | **已修**。驗證改讀同一公開 API 的「只讀快照」，不經 `loadPopupDirectSession()` 的自動校正與儲存；核對通過後只寫入該商品的目標份數，不經 `popupAdjustCartQty()` 的截量 |
| 問題 B：新增模式超量後按「−」直接跳到新上限 | **已修**。保留的份數高於上限時，「−」每次只減 1、「＋」停用、加入按鈕停用且不可送出 |
| 修改檔案（相對於第一版 446e…） | 產品 3 個：`public/line-order.html`（快閃詳情）、`public/js/product-detail-modal.js`（共用詳情）、`public/line-shipping.html`（只改共用詳情的 `?v=`）；測試 1 支（本輪驗收腳本新增 R1～R6、P8 斷言調整）；後端、後台、資料、設定鍵都沒變 |
| 本輪驗收（同一份定稿腳本、三棵樹） | 候選 R2 **48／48**；第一版 446e… **43／48**（失敗正好是審核重現的 R1～R5）；部署基準 BUSINESS_STATUS_LIGHT R2 **8／48** |
| 升級 → 回退 → 再升級 | **6／6** |
| 成對回歸（BUSINESS_STATUS_LIGHT R2 vs 候選 R2） | 23 支，**23 支逐項相同** |

## 1. 基準核對

| 項目 | 值 |
|---|---|
| 補修基準 | 本輪第一版 `P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_UNIFIED_ADD_MODE_SHIPPING_POPUP_APP_ROOT.zip`：SHA-256 `446e99074e355e2dcb87b31d7e06efa6bdabb1c5d5ad46dcf7b5d3d75575d599`、50,187,676 bytes、1,645 檔／1,750 項目；工作區保留的原檔，與審核報告列出的雜湊、大小、項目數相同；以全新解壓（唯讀）作為組裝基準 |
| 部署／回退基準 | `P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_BUSINESS_STATUS_LIGHT_SHIPPING_IMAGE_UPLOAD_R2_APP_ROOT.zip`（`e85f306b…d098fd307`；第一版從未部署） |
| 審核報告 | 已閱讀；附件只有審核 Markdown，**沒有**收到審核證據目錄 `audit/unified-add-mode-independent-20261208/`（`review.cjs` 等），因此沒有執行審核方的腳本；以審核文字描述的情境在真實 Chrome 重建（R1～R5） |
| 圖片 | 本輪沒有收到任何圖片 |

審核方的 29／4（Node VM）是另一套檢查，**沒有**加總進本報告任何數字。

## 2. 審核發現與成因（在第一版程式上確認）

**問題 A**：第一版 `_popupRefreshForAdd()` 直接呼叫既有 `loadPopupDirectSession()`；後者在資料變動時會執行 `loadPopupCart → reconcilePopupCartWithFreshProducts → popupCart = cart → savePopupCart` 並顯示「部分商品已異動，購物車已自動更新」。因此詳情尚未判斷有效性與目標，就可能把**同一商品或其他商品**的份數截短、把售完商品移除，並寫入 localStorage；詳情隨後還會把自己刷新造成的變動誤報為「在其他地方變更」。另外 `popupAdjustCartQty()` 會依頁面資料截量，存在「回報失敗但已留下部分變動」的可能。自動校正是 R2 既有開頁／背景刷新的行為，問題在於第一版把它當成詳情的驗證入口。

**問題 B**：第一版收到 `{ok:false, patch}` 時保留了顧客的份數（例如 5，新上限 3），但新增模式的 `_changeQty()` 仍經 `_clampQty()`，按一次「−」得到 `min(5−1, 3) = 3`，直接跳到上限。第一版的 S9（4 → 上限 3）與 P5（3 → 上限 2）都只差一份，無法分辨。

## 3. 補修內容

### 3.1 快閃詳情（`public/line-order.html`）
- 新 `_popupFetchSnapshot(scope)`：用同一個 `popupApiFetch('/api/line-orders/popup-session/<代碼>')`，只回傳 `{session, products}`；回應的 `public_code` 必須等於詳情開啟時的場次。**不**改 `popupSession`／`popupProducts`／`popupCart`／localStorage／畫面，也不顯示 toast。讀取失敗回傳 null，沿用目前頁面資料核對（與第一版相同；伺服器結帳仍為權威）。
- `_popupDetailAdd()`／`_popupEditSubmit()`：讀快照 → 核對詳情 token、場次代碼、場次世代、還原狀態、購物車份數是否仍是開啟時的份數 → 依快照核對 `can_order`、售完、`remaining_qty`、`per_order_limit`（購物車既有＋本次）→ 只對顧客明確提出的目標寫入。
- 新 `_popupCommitExact(pid, target)`：只改這一個商品的總份數；同一個場次購物車 key、同一個 `savePopupCart()` 與既有就地更新 `popupRefreshCartViews()`；不截量，因此不會出現「失敗卻已部分寫入」。
- 一般開頁、背景刷新、quick_add 的 `popupAdjustCartQty()`、既有自動校正與 toast：**完全沒動**。
- 移除第一版的 `_popupRefreshForAdd()` 與已不使用的 `_popupNotOrderableMsg()`。

### 3.2 共用詳情（`public/js/product-detail-modal.js`）
- 新增模式：`−` 改為每次只減 1（最小 1），不再經上限截短；`＋` 在「達到或高於上限」時不動作且停用；份數高於上限時加入按鈕停用，`_onAddClick()` 也再擋一次。
- 份數在上限內的一般情況、最小值、零可新增量（blocked）、調整模式（editCart）邏輯都不變；一般點餐的 `ProductDetailModal.update()` 仍按原方式截短（其呼叫端從不保留超量份數）。
- 兩頁的 `?v=` 由 `…-uam1` 改為 `…-uam2`，避免舊快取。

### 3.3 宅配
宅配的驗證讀取本來就只更新該商品的剩餘份數與畫面，不改購物車（第一版審核也未列為問題）；問題 B 經共用詳情一併修正，宅配程式只改 `?v=`。

## 4. 本輪驗收（同一份定稿腳本、三棵樹）

`scripts/smoke-r54-4-mbv2-hf1-c6-2-unified-add-mode-shipping-popup.js`（三棵樹 SHA-256 相同 `ba31bec3…a12040`）。候選 2026-12-08T14:23:51.876Z～2026-12-08T14:26:35.501Z；第一版 2026-12-08T14:26:35.808Z～2026-12-08T14:29:48.490Z；部署基準 2026-12-08T14:29:48.807Z～2026-12-08T14:47:00.520Z（UTC）。
層級與替身同第一版（真實 Chrome＋真實後端＋每次新建的隔離 SQLite；伺服器時鐘、LIFF、LINE Messaging＝真實呼叫 0、外部網路、回應暫停、還原中狀態旗標）；沒有替換任何受測函式。

### 4.1 本輪新增案例（審核情境）

| 案例 | 標籤 | 內容 | 部署基準 R2 | 第一版 446e | 候選 R2 |
|---|---|---|---|---|---|
| R1 | N | 快閃被拒絕的調整不改購物車：P1 購物車 4 份 → 詳情更新為 5 → 送出前剩餘量降為 2 → 拒絕；記憶體與 localStorage 都仍是 4（驗證讀取不經自動校正） | ❌ | ❌ | ✅ |
| R2 | N | 快閃加入甲被拒絕時不影響其他商品：乙（P1）購物車 4 份；開甲（P2）詳情後伺服器變為甲售完、乙剩 2 → 甲未加入，乙在記憶體與 localStorage 仍是 4 | ❌ | ❌ | ✅ |
| R3 | N | 快閃舊詳情晚到回應不改其他商品：乙 4 份；伺服器乙降為剩 2 → 甲的加入讀取暫停（回應帶有乙剩 2）→ 關閉詳情 → 放行：乙在記憶體與 localStorage 仍是 4 | ❌ | ❌ | ✅ |
| R4 | N | 宅配新增模式超量後逐一減少：選 5 份 → 最新剩餘降為 3 → 拒絕並保留 5（加入停用）→ 按一次「−」為 4（仍停用、顯示上限）→ 再按為 3（可加入）→ 加入 3 份 | ❌ | ❌ | ✅ |
| R5 | N | 快閃新增模式超量後逐一減少：場次B P1 選 5 份 → 剩餘降為 3 → 拒絕並保留 5 → 「−」為 4（不可加入）→ 「−」為 3 → 加入 3 份 | ❌ | ❌ | ✅ |
| R6 | G | 詳情數量的一般情況保護：上限內「＋」「−」各一份；最小 1 份時「−」停用；達上限時「＋」停用且可加入（宅配、場次A 限購 3） | ❌ | ✅ | ✅ |

R1～R3 對應審核的 P1～P3（非空購物車被拒絕、無關商品、關閉後晚到回應）；R4／R5 對應審核 M1（5 → 上限 3 → 「−」為 4 → 再「−」為 3，相差兩份），宅配與快閃各一次；R6 保護上限內的一般增減、最小值與達上限可加入。R1、R2 另核對沒有出現「已自動更新」toast；R3 核對暫停的回應確實帶有「乙剩 2」。
R6 標為 G 是相對於第一版的保護（第一版通過）；部署基準 R2 沒有宅配／快閃詳情，因此在 R2 不適用而顯示失敗。

### 4.2 調整的既有斷言

| 案例 | 舊斷言 | 新斷言 | 原因 |
|---|---|---|---|
| P8 | `popupSession.can_order === false`（頁面狀態被驗證讀取改寫） | 伺服器 `GET /popup-session` 的 `can_order === false`，並維持「不加入、說明場次狀態、購物車不變」 | 補修後驗證讀取是只讀快照，刻意不改寫頁面 `popupSession`；業務限制沒有放寬 |

### 4.3 全部案例合計

| 樹 | 合計（不含 D） | N | G | 失敗案例 |
|---|---|---|---|---|
| 部署基準 R2（e85f306b…） | **8／48** | 0/39 | 8/9 | 40 項（全部 N 案例＋R6；R2 沒有宅配／快閃詳情與統一設定） |
| 第一版（446e…） | **43／48** | 34/39 | 9/9 | R1、R2、R3、R4、R5 |
| 候選 R2 | **48／48** | 39/39 | 9/9 | — |

截圖（`screenshots/`，前綴 `cand_`＝候選 R2、`prev_`＝第一版、`base_`＝部署基準 R2）：新增 `ship_detail_first_overcap_minus_to_3`（5 → 上限 3 → 減到 3、可加入）；其餘同第一版名稱。`*_ship_quick_add_list` 為第一版補充截圖（快速點餐路徑本輪未改）。

## 5. 回歸（成對：BUSINESS_STATUS_LIGHT R2 → 候選 R2；同一份腳本）

| 套件 | 部署基準 R2 通過／失敗 | 候選 R2 通過／失敗 | 逐項比對 |
|---|---|---|---|
| `smoke-hotfix26-f2.js` | 22／3 | 22／3 | 相同 |
| `static-audit-r48-popup-order-ui.js` | 25／12 | 25／12 | 相同 |
| `run-g1-6-ga4-h1-4-6-runtime.js` | 37／0 | 37／0 | 相同 |
| `smoke-h1-4-12-popup-frontend.js` | 293／1 | 293／1 | 相同 |
| `smoke-h1-4-12-popup-recovery-cart-frontend.js` | 67／0 | 67／0 | 相同 |
| `smoke-h1-4-11-line-order-page-mode.js` | 66／0 | 66／0 | 相同 |
| `smoke-h1-4-12-popup-real-browser.js` | 36／0 | 36／0 | 相同 |
| `smoke-r54-4-mbv2-hf1-c5-4-payment-ui-popup.js` | 27／0 | 27／0 | 相同 |
| `smoke-r54-4-mbv2-hf1-c5-4-2-payment-response-timing.js` | 18／0 | 18／0 | 相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-business-status-light-shipping-image.js` | 42／0 | 42／0 | 相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-payment-return-cart-flow-analytics-fix.js` | 37／6 | 37／6 | 相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-restock-entry-card-detail-ui-fix.js` | 34／0 | 34／0 | 相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-restock-detail-notify-qty-capsule-bundle-fix.js` | 26／0 | 26／0 | 相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-detail-cart-qty-sync-restock-liff-resume-fix.js` | 41／0 | 41／0 | 相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-detail-edit-target-preserve-restock-callback-dedupe-fix.js` | 29／0 | 29／0 | 相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-restock-notice-cart-routing-reopen-fix.js` | 44／0 | 44／0 | 相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-preorder-cutoff.js` | 35／0 | 35／0 | 相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-preorder-cutoff-date-selection-guard.js` | 18／0 | 18／0 | 相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-cart-date-intent-quota-context-fix.js` | 22／0 | 22／0 | 相同 |
| `smoke-r54-4-mbv2-hf1-c1-preorder-status.js` | 93／0 | 93／0 | 相同 |
| `smoke-r54-4-mbv2-hf1-c5-2-payment-recovery.js` | 33／0 | 33／0 | 相同 |
| `smoke-r54-4-mbv2-hf1-c6-2-restock-android-open-timing-optimization-fix.js` | 30／0 | 30／0 | 相同 |
| `smoke-r48-popup-order-ui-browser.js` | 9／4 | 9／4 | 相同（console 包裝器執行；4 項都是既有失敗，其中 R_FIXTURE_STATES 依執行時段而定，見 §7） |

既有測試檔沒有修改。失敗項目都是部署基準 R2 本來就失敗的項目，兩邊逐項相同。
本輪未重跑 `run-regression-g1-6-ga4-h1-4-6.js`（76 支 × 3 輪，單側約 35 分鐘）：其中與共用詳情有關的 H1.4.4／H1.4.6 子套件在 R2 已是既有崩潰；共用詳情的 JSDOM 執行期檢查以 `run-g1-6-ga4-h1-4-6-runtime.js` 成對重跑。第一版的 3 輪結果見第一版報告。

## 6. 升級 → 回退 → 再升級

`scripts/smoke-r54-4-mbv2-hf1-c6-2-unified-add-mode-upgrade-rollback.js`（未修改；2026-12-08T14:49:08.051Z～2026-12-08T14:49:47.316Z UTC），部署基準 R2 ↔ 候選 R2，同一資料庫、同一瀏覽器來源：**6／6**。

| 案例 | 內容 | 結果 |
|---|---|---|
| U1 | R2：設定 detail_first 只作用一般 LINE 點餐；宅配、快閃「＋」直接加 1（舊行為）；三種購物車建立 | ✅ |
| U2 | 升級候選：啟動不改任何資料（設定、商品／宅配圖片、快閃場次與店別、補貨登記、結構）；三種購物車保留；既有 detail_first 立即套用到宅配與快閃（＋只開詳情、不加份數） | ✅ |
| U3 | 候選：宅配調整為 3、快閃調整為 2（調整購物車總份數），一般購物車不變；資料庫不變 | ✅ |
| U4 | 回退 R2：不需清資料；設定值仍為 detail_first（舊版只作用一般 LINE 點餐）；宅配、快閃回到直接加購；購物車保留並可繼續使用 | ✅ |
| U5 | 再升級候選：設定、快閃場次店別、宅配專用圖片欄位、補貨登記逐列相同；三種購物車保留；宅配與快閃再次依 detail_first 先看商品 | ✅ |
| U6 | 全程沒有 JavaScript 錯誤；真實 LINE 呼叫 0 | ✅ |

## 7. 首次失敗、重跑與修正紀錄

| 執行 | 結果 | 原因 | 處理 |
|---|---|---|---|
| 新案例草稿（候選，只跑 P8、R1～R6） | 7／7 | — | — |
| 第一次定稿（腳本 011fc4d6…；候選、第一版；部署基準執行中途停止） | 候選 48／48；第一版 44／48（R1、R2、R4、R5 失敗，**R3 通過**） | R3 測試順序錯誤：伺服器把乙降為剩 2 的動作在暫停回應「取得之後」才做，晚到的回應不含乙剩 2，因此無法重現審核 P3 | 只改測試：先改伺服器、再按加入並暫停回應，另外斷言暫停的回應確實帶有乙剩 2；停止進行中的部署基準執行；第一次的候選／第一版紀錄保留於 out/fix_first |
| 修正後 R3 單獨在第一版執行 | 失敗（乙 記憶體 2、localStorage 2） | 重現審核 P3 | 重新定稿（腳本 ba31bec3…） |
| 最終定稿（三棵樹） | 候選 48／48；第一版 43／48（R1～R5）；部署基準 8／48 | 部署基準沒有統一設定與宅配／快閃詳情 | — |
| R6 標籤 | 部署基準 R2 失敗 | R6 標為 G（相對於第一版的保護）；R2 沒有宅配／快閃詳情 | 照實列出，不在執行後改標籤 |
| 升級／回退／再升級（候選 R2） | 6／6（第一次執行） | — | — |
| 回歸環境（沿用第一版做法） | — | Playwright headless shell 版本、R48 套件 console 導向、ALR5 版本環境變數 | /opt/pw-browsers 符號連結沿用；R48 以外部 console 包裝器兩側執行；ALR5 兩側設定 R602_EXPECT_VER=R54.4-C6.2-ALR5 |
| 回歸 payment-return-cart-flow、R48 browser（兩側） | 兩側逐項相同：payment-return 37／6（12/08 23:06～23:12 台北）；R48 9／4（12/09 00:36）。同一套件在其他時段：payment-return 42／2（第一版那輪白天、本輪解壓樹 12/09 00:44），R48 10／3（第一版那輪白天） | 既有測試夾具依執行當下時段而定：payment-return 的補貨登記／營業時段夾具在 23 點前後（B4～B11）、R48 的場次時段夾具在午夜後（pickupActive → ended） | 不重跑、不改測試；以同時段兩側逐項相同作為比對依據，照實列出 |

**未驗證**：審核方 Node VM 檢查（證據目錄未提供）；Android／iPhone 真機與真實 LINE／LIFF；正式資料、部署；完整 LIFF 登入還原流程中開啟詳情（S13、P11 以狀態旗標替身）；run-regression-g1-6-ga4-h1-4-6.js（本輪未重跑；見 §5）；第一版清單以外的其他回歸套件（相關程式未修改）；系統大字級（以 320px 視窗代替）。

## 8. 限制與未驗證
- 審核證據目錄沒有一起提供，沒有重跑審核方的 Node VM 檢查；本報告數字全部來自本機真實 Chrome＋真實後端＋隔離資料庫。
- 快閃與宅配的「最新資料」讀取失敗時沿用頁面資料（與第一版相同）；送單／結帳時伺服器仍會擋超量。
- 「登入還原進行中」仍只以狀態旗標替身驗證（S13、P11）；完整 LIFF 還原流程未重跑。
- 真機（Android／iPhone LINE 內建瀏覽器）未執行；步驟見 `03_OPS_ROLLBACK_GUIDE.md` §7.2（新增 R2 補修步驟 10、11）。
- 宅配頁已開著時需重新整理才採最新加購方式（第一版已列明，未變）。
- 第一版的完整功能說明（三通路接線、「原有 2 份再選 3 份」語意、分析事件）不變，見第一版報告（專案文件 `claude/R54_4_MBV2_HF1_C6_2_UNIFIED_ADD_MODE_SHIPPING_POPUP_FINAL_REPORT.md`）；本 R2 套件包含第一版全部功能。

## 9. 套件
| 項目 | 值 |
|---|---|
| ZIP | `P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_UNIFIED_ADD_MODE_SHIPPING_POPUP_R2_APP_ROOT.zip` |
| SHA-256／大小／檔案數／ZIP 項目數 | 見 ZIP 外的 FINAL_REPORT.md（套件不能包含自身雜湊） |
| 組裝 | 第一版 446e… 的乾淨解壓樹＋明確列出的 3 個產品檔、1 支測試、本輪文件夾（整個替換） |
| Manifest | 逐檔清單＋3 份自我參照（`00_FINAL_REPORT.md`、`01_TEST_RESULTS.json`、`02_FILE_MANIFEST.json`） |
| 排除 | `node_modules`、測試資料庫、`.env*`（`.env.example` 除外）、`public/uploads`、`scripts/qa-screenshots`（測試產生）、紀錄檔、暫存量測輸出 |

本輪停在交付審核，不部署、不接續 C6.3。
