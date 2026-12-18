# R54.4｜iPhone 外部瀏覽器開啟 LINE 修正與登入備援（R1）— 運維與回退指引

適用版本：`P3CD_DEPLOY_R54_4_MBV2_HF1_C6_3_IOS_EXTERNAL_LIFF_HANDOFF_LOGIN_FALLBACK_FIX_R1_APP_ROOT.zip`

取代上一版（未部署）`…_LOGIN_FALLBACK_FIX_APP_ROOT.zip`（SHA-256 `16b5326b…`；獨立複核發現補貨通知登入接續缺口，不應部署）。

組裝與部署／回退基準（不變）：`P3CD_DEPLOY_R54_4_MBV2_HF1_C6_3_BATCH_SALE_STATUS_NOTIFY_MODE_R1_APP_ROOT.zip`（SHA-256 `36bd231e8112385c9c69beef6ee1179ec727df566ef6362c46fe361a349f46dc`，54,011,327 bytes；店家已回報補貨通知實際成功的版本）。

> 本版本尚未部署，也還沒做真機驗收。下列步驟沒有在正式環境執行過；依據是本機隔離環境（暫存資料庫、LIFF SDK 與 LINE 平台替身、本機 Chrome）的結果（FINAL_REPORT §6～§8）。

## 0. 本輪改了什麼（運維角度）

- **只改前端**：`public/js/line-member-gate.js`，以及載入它的三個頁面（`line-order.html`、`line-shipping.html`、後台 `index.html`）的快取版本 `?v=r54-4-ios-ext-liff-2`（R1 batch 為 `h1-4-10-backend-reconcile-1`；上一版未部署的候選為 `…-1`）。
- R1 另在 `line-order.html` 登記補貨通知登入接續與購物車提醒掛勾、在 `line-shipping.html` 登記購物車提醒掛勾（各為頁面內幾行程式，見 FINAL_REPORT §3）。
- **沒有**資料表、欄位、索引、後端路由、環境變數、排程或通知邏輯的變更；開機程序與 R1 相同。
- 部署形態不變：sql.js 記憶體資料庫＋檔案持久化，只能單一服務程序寫同一個資料庫檔；Zeabur 架構、`POS_DB_PATH`、`public/uploads/` 都不變。
- 只影響店家把 LINE 會員 Gate 設為「進站要求加入官方 LINE（`friend_entry_required`）」或「結帳前要求加入官方 LINE（`friend_checkout_required`）」時，顧客在 **LINE App 以外**（Safari、Chrome、Google 地圖／ChatGPT 等 App 開出的瀏覽器）看到的畫面與好友核對方式。LINE App 內（LIFF 瀏覽器）行為不變。

## 1. 升級（R1 → 本版）

1. 照平常流程備份資料庫檔與 `public/uploads/`。
2. 停止服務，換成本版 ZIP；`.env`、資料庫、`public/uploads/` 沿用原本的。
3. 啟動。沒有任何資料遷移。
4. 確認：
   - `GET /api/health` 回 200。
   - 開 `/line-order.html?store_id=<店別>`，檢視原始碼應看到 `line-member-gate.js?v=r54-4-ios-ext-liff-2`。頁面本身是 no-store；JS 以版本參數更新快取，不需要顧客清快取。
5. 本輪不需要改任何店家設定、LINE Developers 設定或 Google 商家設定。

## 2. 顧客畫面（外部瀏覽器＋強制好友模式）

「請使用 LINE 開啟點餐」畫面現在有：

| 項目 | 說明 |
|---|---|
| 使用 LINE 開啟（主按鈕） | 導向 `https://liff.line.me/<目前店別 LIFF ID>?store_id=<店別>&…`（只帶白名單參數：店別、取餐方式、來源 utm、經格式驗證的補貨通知定位參數）。不帶 token、登入回呼參數、cart_token、redirect_uri。只在顧客點擊時導向，不自動重開。 |
| 使用 LINE 登入繼續 | 在目前瀏覽器用 LINE 帳號登入（官方 `liff.login()`），登入後回到同一頁；購物車留在本頁不變。登入後是否為好友一律由後端向 LINE 核對。Facebook／Instagram 內建瀏覽器不顯示（沿用既有保護）。 |
| LINE 沒有開啟？其他方式（折疊） | iPhone：用「在 Safari 開啟」；Android：用「在 Chrome 中開啟」；也可「複製點餐連結」貼到 LINE 聊天室再點開。複製失敗時顯示可手動選取的連結，不顯示假成功。 |
| 狀態訊息 | 15 分鐘內同一店別、同一階段剛按過「使用 LINE 開啟」又回到這頁 →「尚未在 LINE App 中開啟點餐…」；登入取消 →「LINE 登入尚未完成…」並提供「重新載入」。 |
| 購物車提醒 | 結帳階段一律顯示；**進站階段在已有購物車時也顯示**（R1）：「改用 LINE App 開啟時，這個瀏覽器裡的購物車不會自動帶過去；改按『使用 LINE 登入繼續』會留在本頁，購物車保持不變。」沒有購物車時不顯示。 |
| 補貨通知連結 | 從通知連結進入、在這個畫面按「使用 LINE 登入繼續」：登入返回後接續開啟本人「我的補貨登記」並標示本次通知（R1）。 |
| 返回購物車（只在結帳階段） | 與原本相同：取消這次結帳，不等於通過好友驗證，購物車不變。 |

紀錄只存在瀏覽器分頁的 `sessionStorage`（鍵 `line_required_gate_ext_attempt`：店別、階段、種類、時間，不含個資或憑證）；不寫資料庫、不送分析事件。補貨通知的登入接續沿用既有鍵 `restock_list_pending_<店別>`（公開商品／群組識別、取餐方式、日期、追蹤碼、attempt；10 分鐘），與清單內原有登入入口相同。

**本輪範圍縮限（請留意）**：跨瀏覽器購物車搬移（外部瀏覽器 → LINE App）**沒有實作**。「使用 LINE 開啟」不會帶購物車，畫面已提醒；要保留購物車請用「使用 LINE 登入繼續」（同一瀏覽器）。若需要跨瀏覽器搬移，需另立一輪接妥既有安全交接機制並以不共享儲存的兩個環境驗收。

## 3. 好友核對規則的一項收緊（請留意）

- **LINE App 以外**的瀏覽器，強制好友 Gate 只接受**後端**確認的好友：`/api/line-member/friend-state`（以簽章 member_session 查資料庫）或 `/api/line-member/authoritative-friend-sync`（後端以 access token 向 LINE 驗證）。
- 不再接受：瀏覽器本機快取的 `is_friend=true`、前端 `liff.getFriendship()`、單純「已登入」。原本當後端暫時查不到時，舊版會用本機快取放行；本機快取可以被偽造（新驗收 N5a／N5b），本輪改為維持 Gate 並顯示「目前無法確認」。
- 影響：後端或 LINE 平台暫時異常時，外部瀏覽器的顧客會被擋住而不是放行；恢復後重新整理或回到頁面即可。LINE App 內行為不變。

## 4. 回退到 R1

1. 停止本版服務。
2. 換回 R1 ZIP（`36bd231e…`），啟動。**不需要**任何回退前處理工具（本輪沒有資料或結構變更）。R1 的 `scripts/restock-batch-op-rollback-prepare.js` 只在回退到更早的 C6.3 R1（`4bef2398…`）時才需要，規則與 R1 指引相同。
3. 頁面會改載 `line-member-gate.js?v=h1-4-10-backend-reconcile-1`，瀏覽器會重新取得舊版 JS。
4. 回退後的已知行為：補貨通知連結＋外部登入不再接續本人清單（R1 batch 沒有外部登入備援）；iPhone 外部瀏覽器又回到「按『使用 LINE 開啟』→ 回到同一畫面」的原狀；外部瀏覽器又可用本機快取放行（上面第 3 節的收緊取消）。顧客分頁裡的 `line_required_gate_ext_attempt` 舊版不讀取，15 分鐘內自然失效，無害。
5. 再升級：直接換回本版即可，無額外步驟。

本機已用同一個資料庫實際啟動「基準 → 候選 → 基準 → 候選」驗證：四次開機成功、資料表結構相同、會員／好友、補貨登記與同意、購物車交接、通知批次／事件、宅配圖片設定等內容雜湊不變（FINAL_REPORT §7）。

## 5. 搬家（MBV2）

本輪沒有新增需要搬移或清除的資料；MBV2 匯出／匯入規則與 R1 相同。

## 6. 監控重點

- 外部瀏覽器顧客回報「一直跳回同一頁」：請確認他們看到的是新畫面（有「使用 LINE 登入繼續」與「LINE 沒有開啟？」）；若仍是舊畫面，檢查頁面原始碼的版本參數。
- 顧客回報「登入後 LINE 顯示錯誤畫面」：多半是登入返回網址不在 LINE Developers 的 LIFF Endpoint URL 之下。點餐頁（`/line-order.html`）預期在 Endpoint 之下；冷藏宅配頁（`/line-shipping.html`）目前沿用點餐 LIFF ID，若 Endpoint 只設到 `/line-order.html`，程式會在能確認時隱藏登入按鈕（見 FINAL_REPORT §4.3），無法確認時仍會顯示。請店家提供 LINE Developers 的 Endpoint URL 以確認。
- 後端 `/api/line-member/friend-state`、`/authoritative-friend-sync` 錯誤率：在外部瀏覽器，這兩個端點是好友放行的唯一依據。

## 7. 真機驗收步驟（尚未執行，請店家測試）

每一步請記錄：手機系統版本、LINE 版本、來源 App 與版本、瀏覽器、入口網址（遮蔽 `code`／`state`／token）、是否切換到 LINE App、是否登入、最終店別與畫面；必要時錄影並記下時間點。**不要送單、不要付款。**

| # | 步驟 | 預期 | 結果 |
|---|---|---|---|
| 1 | iPhone Google 地圖：搜尋店家 →「線上點餐」→ 取餐，按「使用 LINE 開啟」；外送再做一次 | 成功時進 LINE 點餐；沒切換時回到網站，顯示「尚未在 LINE App 中開啟點餐」＋「使用 LINE 登入繼續」＋其他方式，不會自動重複跳轉 | |
| 2 | iPhone ChatGPT App：重做錄影 `819172522.155957.mp4` 的步驟 | 看得到上一步的備援；按「使用 LINE 登入繼續」可完成登入或看到清楚的錯誤／重試 | |
| 3 | iPhone 獨立 Safari：乾淨分頁分別開 LIFF 連結與網站連結 | 記錄實際走哪條路（直接開 LINE／停在 Safari）；「使用 LINE 登入繼續」可登入並回到同頁 | |
| 4 | iPhone／Android 的 LINE 聊天室點 LIFF 連結 | 直接進入、好友辨識、補貨通知連結路由與原本相同（不出現外部瀏覽器畫面） | |
| 5 | Android 同一台、同一 Google 地圖取餐流程（錄影 `fc5ce37d…` 的路徑）；再補外送與 Chrome | 仍成功切換到「LINE 點餐」 | |
| 6 | 已登入好友／未登入／非好友／封鎖／登入時按取消 | 好友：放行；非好友或封鎖：顯示加入官方 LINE；取消：顯示「LINE 登入尚未完成」可重試。不可用假好友或改正式資料製造通過 | |
| 7a | 補貨通知（單品、合併各一）：用通知連結在外部瀏覽器開啟 →「使用 LINE 登入繼續」| 登入回來後直接看到本人「我的補貨登記」，本次通知商品有標示；購物車內容與份數不變；不自動加購 | |
| 7b | 進站模式：外部瀏覽器先放入可辨識的商品與份數 → 重新進站 | Gate 上看到購物車提醒；按「使用 LINE 登入繼續」回來購物車不變 | |
| 7 | 結帳前模式：在外部瀏覽器放入明確可辨識的商品與份數（例：A×3、B×1）→ 按結帳 →「使用 LINE 登入繼續」 | 回來後購物車仍是 A×3、B×1，再按結帳可通過；另外記錄 LINE 端原本的購物車內容（「使用 LINE 開啟」不會把瀏覽器購物車帶過去） | |
| 8 | 背景再回來、返回鍵、關閉再開、連點、網路暫斷 | 可恢復、不自動重導、不重複加購 | |
| 9 | 冷藏宅配頁外部開啟 | 若顯示「使用 LINE 登入繼續」，登入應回到宅配頁；若 LINE 顯示錯誤畫面，請截圖並提供 LIFF Endpoint URL | |
