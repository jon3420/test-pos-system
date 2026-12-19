# R54.4｜冷藏宅配專用 LIFF 接線與好友驗證復原 — 運維與回退指引

適用版本：`P3CD_DEPLOY_R54_4_MBV2_HF1_C6_3_SHIPPING_LIFF_BINDING_FRIEND_GATE_RECOVERY_APP_ROOT.zip`（最終雜湊、大小與項目數見 ZIP 外 FINAL_REPORT §9.3 與 TEST_RESULTS `delivery`）

組裝與回退基準：`P3CD_DEPLOY_R54_4_MBV2_HF1_C6_3_IOS_EXTERNAL_LIFF_HANDOFF_LOGIN_FALLBACK_FIX_R1_APP_ROOT.zip`（SHA-256 `18948bc498e2d9f5069a32ec563709668b23b63e7fa1acef8f010fe1eb9f8433`，54,967,458 bytes；以下稱 R1）。

> 本版本**尚未部署**，也**沒有做 iPhone／Android 真機驗收**。下列內容依據本機隔離環境（暫存資料庫、LIFF SDK 與 LINE 平台替身、本機 Chrome）的結果。LIFF 初始化失敗是替身設定的前提，不是從使用者手機擷取到的實際 SDK 例外。
>
> 另請注意：2026-12-18 當次查核時，正式站宅配頁引用的 Gate 版本是 `h1-4-10-backend-reconcile-1`，與 R1（`r54-4-ios-ext-liff-2`）不同，也就是 **R1 尚未部署到正式站**。本版以 R1 為基準，部署時會同時帶入 R1 與更早已交付、尚未上線的內容（見 FINAL_REPORT §1）。

## 0. 本輪改了什麼（運維角度）

| 範圍 | 變更 |
|---|---|
| 後端 | `routes/line-shipping.js`：公開宅配設定新增回傳 `line_shipping_liff_id` 與 `line_shipping_liff_status`（`configured`／`not_set`／`invalid`），不含任何 Secret／Token。`routes/settings.js`：儲存 `line_shipping_liff_id` 時驗證格式與 LINE Login Channel 前綴，錯誤回 400 且不寫入任何設定。`routes/line-integration.js`：LINE 整合中心回報宅配 LIFF 狀態與宅配 Endpoint 建議值；LIFF 測試標示為「格式檢查」。`utils/cartRecoveryDelivery.js`：宅配找回連結與前台採同一規則。新增 `utils/shippingLiff.js`（唯一決策規則）。 |
| 前端 | `public/line-shipping.html`：宅配頁改用宅配專用 LIFF（`_resolveShippingLiffConfig`）。`public/js/line-member-gate.js`：LINE App 內初始化失敗時顯示可復原畫面、好友未知時可手動重新確認、好友查詢逾時、Required Gate 不接受僅本機快取的好友結果。`public/index.html`＋`public/js/app.js`：LINE 整合中心新增「冷藏宅配 LIFF ID」欄位與載入／儲存防護。 |
| 快取版本 | `line-member-gate.js?v=r54-4-ship-liff-1`（三個頁面一致）、`app.js?v=r54-4-ship-liff-1`。 |
| 資料 | **沒有**新增資料表、欄位、索引；沿用既有設定鍵 `line_shipping_liff_id`（R1 已在白名單內）。沒有環境變數、排程、通知邏輯變更。 |

部署形態不變：sql.js 記憶體資料庫＋檔案持久化、單一服務程序寫同一個資料庫檔；Zeabur 架構、`POS_DB_PATH`、`public/uploads/` 不變。

## 1. 升級（R1 或正式站目前版本 → 本版）

1. 照平常流程備份資料庫檔與 `public/uploads/`。
2. 停止服務，換成本版 ZIP；`.env`、資料庫、`public/uploads/` 沿用原本的。
3. 啟動。沒有資料遷移。
4. 確認：
   - `GET /api/health` 回 200。
   - `/line-shipping.html?store_id=<店別>` 原始碼看到 `line-member-gate.js?v=r54-4-ship-liff-1`。
   - `GET /api/line-shipping/shop?store_id=<店別>` 的 `data.settings` 出現 `line_shipping_liff_status`（尚未填宅配 ID 時為 `not_set`）。

## 2. 部署後店家需要自己做的設定

1. 後台 → 設定 → **LINE 整合中心 → LIFF**：
   - 「一般點餐 LIFF ID」維持原值（截圖中的 `2010718887-jtVUEHJZ`）。**不要**為了宅配去改一般點餐 LIFF 的 Endpoint。
   - 「冷藏宅配 LIFF ID」填入 LINE Developers「脆豬腰冷藏宅配」的 LIFF ID（截圖中的 `2010718887-K37rXUUs`），按「儲存 LINE 整合設定」。
   - 儲存後重新整理，確認欄位回讀正確、狀態顯示 🟢「冷藏宅配頁使用專用 LIFF ID」。
2. LINE Developers（系統無法讀取，請人工確認）：
   - 冷藏宅配 LIFF 的 Endpoint URL：`https://<正式網域>/line-shipping.html?store_id=<店別>`（截圖目前為 `https://pop-system-v13.zeabur.app/line-shipping.html?store_id=store_001`，符合）。
   - Scopes 含 `openid`、`profile`（截圖符合）。
   - 兩個 LIFF 在同一個 LINE Login Channel（截圖符合；後台也會拒絕 Channel 前綴不同的宅配 ID）。
   - **Linked LINE Official Account** 是否已連結到「脆豬腰」官方帳號：截圖沒有完整證明，請另外確認（好友查詢依賴它）。
3. 「LIFF ID 格式檢查」按鈕只檢查文字格式與 Channel 前綴，**不代表**登入成功；請以第 7 節真機步驟確認。

## 3. 顧客畫面（LINE App 內，強制好友模式）

| 狀況 | 畫面 |
|---|---|
| 已是好友 | 不顯示 Gate（不變）。 |
| 確定非好友 | 「加入官方 LINE」＋新的「重新確認好友狀態」。加入後回到頁面會自動再核對一次；沒有自動核對時可按「重新確認」。 |
| LINE／網路暫時無法回應、逾時（約 12 秒） | 「目前無法確認 LINE 好友狀態…」＋「重新確認好友狀態」（連按只送一次）。不放行。 |
| 本頁 LINE 連線（LIFF 初始化）失敗 | 新畫面「LINE 連線尚未完成」：**重新連線**（以乾淨網址重新載入本頁）、**重新開啟 LINE 頁面**（導向本頁對應的 LIFF，宅配頁為宅配 LIFF）、「還沒加入官方 LINE？前往加入」。全部由顧客點擊才動作，不自動重導、不自動登入；重新連線兩次仍失敗會提示聯絡店家。 |
| LINE 內已連線但未登入（取不到 token） | 額外顯示「使用 LINE 登入以確認好友狀態」（顧客點擊才登入，返回同一頁）。 |
| 宅配 ID 未填（相容回退一般點餐 LIFF） | 若初始化失敗，畫面加註「此店家尚未設定冷藏宅配專用的 LINE 入口…可能無法完成連線」。**不保證**回退一定可登入（一般點餐 LIFF 的 Endpoint 不涵蓋宅配頁時，LINE 平台會拒絕）。 |
| 宅配 ID 格式有誤（資料庫內舊值） | 不初始化任何 LIFF、不改用一般點餐 LIFF；顯示「這個頁面的 LINE 設定有誤（LIFF ID 不正確）…請聯絡店家」。 |

紀錄只存在瀏覽器分頁的 `sessionStorage`（鍵 `line_required_gate_reconnect`：店別、階段、次數、時間；15 分鐘），不寫資料庫、不送分析事件。

## 4. 好友核對規則的一項收緊（請留意）

強制好友 Gate（`friend_entry_required`／`friend_checkout_required`）在 **LINE App 內**也不再接受「只有瀏覽器本機 member_session 快取宣稱是好友」的結果；放行只接受後端 `/friend-state`、後端向 LINE 驗證的 `/authoritative-friend-sync`，或已初始化成功之 LIFF 的 `getFriendship()`。R1 只對外部瀏覽器做了這項收緊；本輪新驗收證明 LINE App 內初始化失敗時，偽造的本機快取在 R1 可以放行（S15b）。

影響：後端暫時查不到、且 LINE 也查不到時，LINE App 內的顧客會看到「無法確認」並可重試，而不是被本機快取放行。柔性引導模式（`friend_entry`／`friend_checkout`）沿用原規則。

## 5. 回退到 R1

1. 停止本版服務。
2. 換回 R1 ZIP（`18948bc4…`），啟動。**不需要**回退前處理（本輪沒有資料或結構變更）。
3. 已填的 `line_shipping_liff_id` 會保留在資料庫；R1 不讀取它（宅配頁回到使用一般點餐 LIFF，即目前的真機症狀），再升級時會直接生效。
4. 回退後的已知行為：LINE App 內宅配頁又可能卡在「目前無法確認 LINE 好友狀態」；Gate 沒有重新連線／重新確認按鈕；LINE 內可被本機快取放行。顧客分頁內的 `line_required_gate_reconnect` R1 不讀取，無害。
5. 若要回到 R1 之前、正式站目前的版本，請依該版自己的回退指引（R1 的 `03_OPS_ROLLBACK_GUIDE.md`）。

本機已用同一個資料庫實際啟動「R1 → 本版 → R1 → 本版」：四次開機成功、資料表結構相同、會員／好友、店家設定（含一般點餐／宅配／快閃 LIFF）、補貨登記與同意（名額、世代）、購物車交接、通知批次／事件、宅配圖片設定等內容雜湊不變（FINAL_REPORT §6）。

## 6. 搬家（MBV2）與監控

- MBV2：沒有新增需要搬移或清除的資料；`line_shipping_liff_id` 是一般設定鍵，隨 settings 一起搬移。
- 監控：LINE 整合中心「LINE Integration Health」新增「冷藏宅配 LIFF」項目（🔴 設定有誤／🟡 未設定沿用一般點餐／🟢 已設定）。顧客回報「LINE 連線尚未完成」時，先確認宅配 LIFF ID 與 Endpoint；回報「無法確認好友狀態」時，檢查 `/api/line-member/authoritative-friend-sync`、`/friend-state` 錯誤率與 Linked Official Account 設定。

## 7. 真機驗收步驟（尚未執行，請店家測試）

每一步請記錄：手機系統版本、LINE 版本、入口、最終畫面與店別；必要時錄影並記下時間點。**不要送單、不要付款。** 先完成第 2 節設定。

| # | 步驟 | 預期 | 結果 |
|---|---|---|---|
| 1 | iPhone：官方帳號圖文選單／訊息開啟冷藏宅配（重做 `819272590.710783.mp4`） | 已是好友：直接進宅配頁，不出現「無法確認好友狀態」 | |
| 2 | Android：同上（重做 `7fd45295-….mp4`） | 同上 | |
| 3 | 用尚未加入好友（或已封鎖）的帳號重做 1／2 | 顯示「加入官方 LINE」；加入後回到宅配頁自動解除，或按「重新確認好友狀態」後解除 | |
| 4 | 宅配頁加入商品、填收件資料後關閉，再從官方帳號重新開啟 | 商品、份數、收件資料仍在（同一 LINE 內瀏覽器） | |
| 5 | 一般點餐（外帶／外送）入口從官方帳號開啟 | 行為與部署前相同 | |
| 6 | 快閃場次連結開啟 | 正常顯示場次，不出現好友 Gate | |
| 7 | （選做）後台暫時清空宅配 LIFF ID 後重做 1 | 可能出現「LINE 連線尚未完成」與「沿用一般點餐設定」說明（預期，證明需填專用 ID）；測完請填回 | |
| 8 | iPhone Safari／Android Chrome 直接開宅配網址 | 顯示「請使用 LINE 開啟點餐」，「使用 LINE 開啟」導向宅配 LIFF（`liff.line.me/2010718887-K37rXUUs?...`） | |

若第 1／2 步仍失敗，請截圖畫面（含是否出現「LINE 連線尚未完成」）並提供 LINE Developers 中 Linked Official Account 設定畫面。
