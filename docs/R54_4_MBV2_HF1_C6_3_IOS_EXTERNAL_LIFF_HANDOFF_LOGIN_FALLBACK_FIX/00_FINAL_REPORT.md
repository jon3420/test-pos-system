# R54.4｜iPhone 外部瀏覽器開啟 LINE 修正與登入備援 — 交付審核報告

日期：2026-12-17（台灣時間）
狀態：**停在交付審核。** 未部署、未修改正式設定或資料、未修改 Google 商家檔案、未發送真實 LINE 訊息、未呼叫 LINE Pay／Sandbox，Android／iPhone 實機驗收也還沒做。本報告的「通過」都是本機隔離環境（暫存資料庫、LIFF SDK 與 LINE 平台替身、本機 Chrome）的結果。

## 0. 摘要

- **網站可控制的缺口已確認並修正**：外部瀏覽器（非 LINE App）＋強制好友模式時，「請使用 LINE 開啟點餐」的按鈕原本自行拼出不帶店別的裸 LIFF 網址，按下後若系統沒有把連結交給 LINE，LIFF 依官方「一次導向」把同一個瀏覽器送回點餐頁，畫面又是同一顆按鈕——這就是使用者看到的「重新載入→同一提示」循環，程式沒有任何下一步。
- **修正後**（只改 `public/js/line-member-gate.js`＋三個頁面的快取版本）：
  - 「使用 LINE 開啟」保留為主按鈕，改用共用 `buildLiffOpenUrl()`（目前店別 LIFF ID、store_id、白名單參數、經驗證的補貨定位參數），仍只在使用者點擊時導向。
  - 回到點餐頁時顯示中性「尚未在 LINE App 中開啟點餐」＋**「使用 LINE 登入繼續」**（官方 `liff.login()`，留在同一個瀏覽器，購物車不變）＋折疊的 Safari／Chrome 說明與「複製點餐連結」。
  - 外部瀏覽器的好友放行只接受**後端**確認（不再接受本機快取或前端 `getFriendship()`）。
- **同一份定稿新驗收**（40 個斷言）：候選 **40／0**（N 24／0，G 16／0）；未修改基準 **17／18**（N 1／18，G 16／0）。基準唯一通過的 N（N6b）不具鑑別力（§6）。
- **既有回歸**：32 支成對重跑，失敗集合全部相同；3 支既有測試因本輪需求更新夾具／斷言（逐條列於 §7.2）。
- **升級／回退**：同一資料庫「基準→候選→基準→候選」實際開機 **8／0**；72 張表在四次開機中內容與結構都沒有變動。
- **仍無法從現有證據定論**：iOS 為何沒有把 LIFF 網址交給 LINE（系統／來源 App 的 Universal Link 決策），需真機確認（§3、§9）。

## 1. 基準與附件

| 項目 | 結果 |
|---|---|
| 基準 ZIP | `P3CD_DEPLOY_R54_4_MBV2_HF1_C6_3_BATCH_SALE_STATUS_NOTIFY_MODE_R1_APP_ROOT.zip`，SHA-256 `36bd231e8112385c9c69beef6ee1179ec727df566ef6362c46fe361a349f46dc`，54,011,327 bytes ✔ |
| 項目數 | 1,713 檔、1,824 ZIP 項目（111 目錄）✔；重複路徑 0、不安全路徑 0、符號連結 0 |
| Manifest | 1,710 筆逐檔大小與 SHA-256 全部相符；manifest 外只有 R1 的 3 份自我參照文件 ✔ |
| 基準文件 | 已閱讀 R1 的 FINAL_REPORT、TEST_RESULTS、FILE_MANIFEST、OPS_ROLLBACK_GUIDE；A1 修補、回退工具與已知限制全部保留（本輪沒有觸及後端） |
| 實際收到的附件 | 只有本輪指令文件與上述基準 ZIP。**沒有收到**錄影 `819172522.155957.mp4`、`fc5ce37d-…mp4` 與截圖；§2 的影片內容取自指令文字，我沒有親閱，案例依文字重建 |

## 2. 呼叫關係與稽核

```
頁面 init()
 └ _initLineMemberGateFromShopData(shopData)          line-order.html／line-shipping.html（快閃 /popup-order 在 initPopup() 先返回，不經過）
    ├ initLineMemberGate()  → loadLiffSdk → liff.init({liffId: 商店設定})
    │    └ handleLineMemberLoginCallback()  （登入返回：已登入且無 session → /verify 建立 member_session；同分頁只自動一次）
    ├ triggerHistoricalFriendSync()  → 後端 /authoritative-friend-sync（以 access token 向 LINE 驗證）
    ├ refreshAuthoritativeFriendState()
    └ requireFriendOnEntryNoLogin() ／ 結帳時 requireFriendBeforeCheckoutNoLogin()
         └ _requireFriendGateCore()
              ├ 好友狀態判定 → friend：放行
              ├ _isSafeLiffEnvironmentForRequiredGate()=false（非 LINE App 且未登入）→ 外部 Modal「使用 LINE 開啟」
              └ 其他 → 「加入官方 LINE」Modal；返回時 attemptRequiredFriendGateResume()（visibilitychange／pageshow／focus）
```

| 稽核項 | 結果 |
|---|---|
| 共用載入點 | `line-member-gate.js` 由 `line-order.html`（一般外帶／外送）、`line-shipping.html`（冷藏宅配）、後台 `index.html`（診斷用 `loadLiffSdk`）載入；三處皆更新快取版本 |
| 受影響入口 | 一般點餐與冷藏宅配的 `friend_entry_required`／`friend_checkout_required`，且只在非 LINE App 的瀏覽器。快閃 `/popup-order` 不經過會員 Gate（`initPopup()` 在 Gate 前返回），不受影響 |
| SDK 慢／失敗 | Gate 在 `liff.init()` 結束（成功或失敗）後才判定，不會提早出現外部畫面；失敗時原本走外部 Modal（新驗收 G4 兩版皆通過） |
| init／callback 重複 | 每頁一次 init；登入返回驗證受同分頁旗標保護（既有）。新驗收各案記錄 init 次數，沒有額外初始化 |
| UA 判斷 | `detectBrowserEnvironment()` 只把 Facebook／Instagram 視為內建瀏覽器；Google 地圖、ChatGPT 等 App 開出的瀏覽器歸為一般瀏覽器 → 走外部 Modal。本輪沿用，不新增 UA 規則 |
| 既有機制 | `buildLiffOpenUrl()`＋`SAFE_FORWARD_PARAMS`（FB／IG 引導用）、`loginWithLine()`（含 FB／IG 保護）、`buildReturnUrl()`（同源驗證）、`handleLineMemberLoginCallback()`、Historical Sync —— 本輪全部重用，沒有新增後端或身分機制 |
| 補貨通知參數 | 點餐頁在 Gate 初始化後整理網址，只等待登入 Gate（`#lineMemberGate`），Required Gate 顯示時網址可能已整理（產品缺口，見 §4.2） |
| 宅配 LIFF ID | `/api/line-shipping` 不提供 `line_shipping_liff_id`，宅配頁實際使用店家 `line_member_liff_id`（既有行為，本輪不改；見 §4.3） |

## 3. 根因：觀察、原始碼、重現與待確認分開

| 層次 | 內容 |
|---|---|
| 影片觀察（依指令文字，未親閱） | iPhone 從 Google 地圖與 ChatGPT App 開出的瀏覽器：按「使用 LINE 開啟」後留在瀏覽器、反覆出現同一提示；網址貼到 LINE 聊天室可正常開啟。Android（同一 Google 地圖取餐路徑）按下後約 23 秒切到「LINE 點餐」 |
| 原始碼缺口（已確認） | 基準 `_renderExternalBrowserRequiredModal()`：(1) 自行拼 `https://liff.line.me/`＋`config.liff_id`，不帶店別與點餐參數；(2) click 只做 `location.href`；(3) 沒有任何返回狀態、登入備援或其他方式；(4) 外部瀏覽器的好友判定在後端查不到時會用本機快取放行 |
| 本機重現（基準） | 新驗收 N1：iOS 外部按下後依官方一次導向回到點餐頁 → 畫面與第一次完全相同（只有一顆按鈕、無狀態訊息）；LIFF 網址是裸網址 `https://liff.line.me/<LIFF>`。N5b：未登入外部瀏覽器只要本機寫入 `is_friend=true`、後端驗證失敗即被放行 |
| 仍需真機確認 | 為何 iOS 系統或來源 App 沒有把 `liff.line.me` 交給 LINE。LINE 官方明確表示不保證 LIFF 網址在哪個環境開啟（§9）。本輪不能、也沒有宣稱網站可以強制跳出 App |

## 4. 產品變更

| 檔案 | 變更 | 為何必要 |
|---|---|---|
| `public/js/line-member-gate.js`（195,962 → 218,777 bytes） | 改寫 `_renderExternalBrowserRequiredModal()`；新增 `buildRequiredGateLiffUrl()`、開啟／登入嘗試紀錄、`_resolveRequiredFriendStatusBackendOnly()`；`_requireFriendGateCore()` 與 `attemptRequiredFriendGateResume()` 依環境選擇判定方式；匯出 2 個新函式（不改既有 API） | §4.1～§4.4 |
| `public/line-order.html`、`public/line-shipping.html`、`public/index.html` | `line-member-gate.js?v=h1-4-10-backend-reconcile-1` → `?v=r54-4-ios-ext-liff-1`（各 1 行） | 依原專案方式更新快取；沒有更換全站診斷版本 |

沒有修改：後端路由、資料表、設定鍵、通知／補貨／付款／購物車程式、`loginWithLine()`、`buildLiffOpenUrl()`、`SAFE_FORWARD_PARAMS`、FB／IG 引導、LIFF 瀏覽器內的好友判定。

### 4.1 「使用 LINE 開啟」

- 網址：`buildLiffOpenUrl(店別, 設定)` 為基礎 → 移除 `line_gate_return`（新入口不是登入返回）→ 補貨通知連結時加上格式驗證通過的 `product_ref`（UUID）、`src=restock`、`m`、`d`、`rt`、`mg`（與點餐頁 `_parseRestockLinkParams` 相同規則）。不帶 token、`code`、`state`、`redirect_uri`、`session`、`cart_token`、`recovery_token`（N1a、N9a～c）。
- 只在點擊事件內同步設定 `location.href`；4 秒防連點，期間過後可再明確重試（N6b、N6e）。不自動重導、不加計時重開（N1c、N6a）。
- 按下後頁面若 2.5 秒仍可見，只顯示「LINE 沒有開啟嗎？」與展開其他方式；頁面轉為 hidden 就取消計時。失焦、hidden、計時都不當成已開啟 LINE 或已是好友（N6c）。

### 4.2 返回狀態（中止循環）

- `sessionStorage.line_required_gate_ext_attempt`：`{店別, 階段 entry/checkout, 種類 open/login, 時間}`，15 分鐘有效；過期、換店、換階段即清除；通過、取消、進入可驗證環境時清除（N13）。不含個資或憑證，不送分析。
- 儲存空間不可用：只存在記憶體，整頁重載後不存在 → 回到初始畫面；初始畫面本來就有登入備援與其他方式，所以不會變成死路，也沒有任何自動導向（N7）。
- 從背景回來（含 bfcache）只更新畫面文字，不導向、不登入（N6a）。舊店別／舊 Gate 的晚到回應不改新 Gate（G12；外部畫面以世代號碼判定）。
- 補貨定位參數：模組載入當下讀取一次（網址整理之前），只存在記憶體，只用於產生 LIFF 網址與複製連結。

### 4.3 「使用 LINE 登入繼續」

- 沿用 `loginWithLine()`：已登入不再呼叫；FB／IG 內建瀏覽器不顯示按鈕（既有保護，G3）；`liff.login({redirectUri: 同源安全網址＋line_gate_return})`。沒有開啟 `withLoginOnExternalBrowser`。
- 只由點擊觸發，8 秒內防重複（N6d）。返回由既有 callback → `/verify` → Historical Sync 完成（N2a、N4）。
- LIFF 初始化失敗或登入取消（官方：取消時 `liff.init()` 進入錯誤）→ 顯示「LINE 登入尚未完成」與「重新載入」，重新載入會移除 `code`／`state`／`liffClientId`／`liffRedirectUri`，不帶用過的 code 再初始化（N3）。
- **登入返回網址必須在 LIFF Endpoint URL 之下**（官方 `liff.login` 規則）。以 `liff.permanentLink.createUrlBy()` 預先確認：明確回報不在 Endpoint 之下時隱藏登入按鈕、改提示其他方式；方法不存在或 1.5 秒內沒有結果時照常顯示（N10）。這對冷藏宅配頁最重要（見 §2 宅配 LIFF ID）。

### 4.4 好友權威（收緊）

- 非 LINE App 瀏覽器（含外部登入後）只接受：`/friend-state`（後端以簽章 member_session 查 DB）為好友，或 Historical Sync `friend_verified=true`（後端以 access token 向 LINE 驗證 client_id 與好友關係）。
- 不接受：本機快取 `is_friend=true`、前端 `liff.getFriendship()`、單純 `isLoggedIn()`。非好友、封鎖、未知、逾時都維持 Gate（N4a、N5a、N5b）。
- LINE App 內（`isInClient()`）沿用既有 `_resolveRequiredFriendStatus()`，不變（G1、G2）。
- 影響：後端或 LINE 平台暫時異常時，外部瀏覽器顧客會被擋而不是被本機快取放行。這是指令 §4.3 的要求；既有測試因此更新 2 處夾具（§7.2）。

### 4.5 Android 成功路徑如何保護

- 仍是同一個主按鈕、同一個點擊內 `location.href` 到 `https://liff.line.me/<LIFF ID>`，只多了查詢參數；App Link 依主機名稱比對，與查詢參數無關。
- 新增的計時只在頁面仍可見時顯示說明；成功交給 LINE 時頁面變 hidden，計時取消。
- 本機只能驗證「網站把使用者點擊直接導向正確 LIFF 網址」（G5）；Android 原生 App Link 是否仍成功必須真機確認（OPS §7 第 5 步）。

## 5. 顧客畫面與可走的下一步

| 情境 | 畫面 | 下一步 |
|---|---|---|
| 外部瀏覽器第一次進入 | 「請使用 LINE 開啟點餐」＋使用 LINE 開啟＋使用 LINE 登入繼續＋「LINE 沒有開啟？其他方式」 | 任一按鈕 |
| 按了但又回到網站（iOS 循環） | 「尚未在 LINE App 中開啟點餐（點餐頁仍在這個瀏覽器開啟）。可以再試一次，或改按『使用 LINE 登入繼續』」，自動展開其他方式 | 登入繼續、Safari／Chrome、複製連結貼到 LINE |
| 按了沒有反應 | 2.5 秒後「LINE 沒有開啟嗎？…」 | 同上 |
| 登入取消／失敗 | 「LINE 登入尚未完成（可能已取消或未同意）」＋重新載入 | 重新載入後再試，或改用 LINE 開啟 |
| 登入後是好友 | Gate 關閉 | 繼續點餐 |
| 登入後非好友／封鎖 | 原有「加入官方 LINE」Gate | 加入後回到頁面自動重新核對 |
| 結帳階段 | 另顯示：「改用 LINE App 開啟時，這個瀏覽器裡的購物車不會自動帶過去；改按『使用 LINE 登入繼續』會留在本頁，購物車保持不變」＋返回購物車 | 登入繼續後再按結帳 |
| FB／IG 內建瀏覽器 | 沒有登入按鈕；說明改用 Safari／Chrome | 改用瀏覽器 |
| 店家缺 LIFF ID | 「目前無法使用 LINE 好友驗證，請聯絡店家」（不變） | 聯絡店家 |

畫面截圖：`n1_ios_returned_fallback.png`、`n6_ios_stalled_fallback.png`、`n11_checkout_external.png`、`n14_narrow_zoom.png`（候選），以及 `baseline_n1_ios_returned.png`（基準同一時點：只有一顆按鈕）。窄螢幕截圖頂端的「最早可選 13:00」是點餐頁既有的短暫提示，與本輪無關。

### 5.1～5.4 四項實證分開列

| 項目 | 實證 | 範圍 |
|---|---|---|
| 5.1 瀏覽器登入 | N2a：點擊一次 → `liff.login()` 一次、返回網址同源；真正的 `/verify` 以測試 token 驗證後建立 member_session；N3 取消不自動重登；N6d 連點只登入一次 | LIFF SDK 為替身；真實 LINE 登入畫面與 iOS 行為待真機 |
| 5.2 可信好友核對 | N2a／N4b：後端 `/authoritative-friend-sync` 向 LINE 平台替身驗證後放行；N4a 前端 `getFriendship()=true` 但後端非好友 → 擋；N5a／N5b 偽造本機資料 → 擋 | 後端路由與資料庫為實際執行 |
| 5.3 返回 | N1b、N3、N6c、N7、N13：整頁返回、同頁停留、取消、儲存空間不可用、過期／換店／換階段 | 瀏覽器實際整頁導向（Playwright） |
| 5.4 跨瀏覽器購物車還原 | **本輪沒有新增或改接線**。同一瀏覽器登入往返：購物車 701×3、702×1（N2b）與 701×2、702×5（N11a）完全保留。「使用 LINE 開啟」進入 LINE 時不帶購物車（與基準及 Android 現況相同），畫面已明確告知。既有跨裝置機制（Messenger 結帳代碼交接、會員綁定的購物車找回）沒有改動，成對重跑 durable cart recovery 49／0、phase4a 89／0 兩版相同 | 未把「LINE 端剛好有同樣商品」當成搬移成功 |

## 6. 新驗收（同一份定稿腳本，兩版）

腳本：`scripts/smoke-r54-4-mbv2-hf1-c6-3-ios-external-liff-login-fallback.js`（SHA-256 `4972ac1c119c216e13475ee4190eee46c298ae0919285762a395712d95d1e995`）；伺服器端 LINE 平台替身 `scripts/lib/r544-ios-line-auth-mock.js`（`c174c98c…eca17c`）。

| 案例 | 內容 | 類 | 基準 | 候選 |
|---|---|---|---|---|
| N1a | LIFF 網址：店別 LIFF ID＋store_id／取餐方式／utm，無 token／redirect_uri／session | N | ✗（裸網址） | ✓ |
| N1b | 整頁回來：「尚未」訊息＋登入備援＋其他方式 | N | ✗ | ✓ |
| N1c、N1d | 不自動重開；明確重試可再開 | G | ✓ | ✓ |
| N2a～c | 外部登入 → 後端驗證好友 → 放行；購物車不變；code／state 移除 | N | ✗ | ✓ |
| N3a、N3b | 登入取消：未完成訊息、不自動重登；重新載入為乾淨網址 | N | ✗ | ✓ |
| N4a、N4b | 登入後非好友（前端 getFriendship=true 也擋）；加入後返回重新核對放行 | N | ✗ | ✓ |
| N5a、N5b | 偽造本機好友（已登入／未登入）不放行 | N | ✗（被放行） | ✓ |
| N6a、N6e | Modal 重建／事件重複不重導；防重期間過後可重試 | G | ✓ | ✓ |
| N6b | 連點三次只導向一次 | N | ✓（不具鑑別力） | ✓ |
| N6c、N6d | 停留本頁顯示備援；登入連點只一次 | N | ✗ | ✓ |
| N7 | 儲存空間不可用仍非死路 | N | ✗ | ✓ |
| N8a、N8b | 複製連結內容安全；失敗不假成功、可手動選取 | N | ✗ | ✓ |
| N9a～c | 補貨定位參數保留；兩店各自 LIFF ID／店別；惡意參數不轉傳 | N | ✗ | ✓ |
| N10 | 宅配頁：store_id；Endpoint 不涵蓋時不給登入、涵蓋時給 | N | ✗ | ✓ |
| N11a | 結帳階段：提示、登入返回購物車不變、再結帳通過 | N | ✗ | ✓ |
| N13 | 嘗試紀錄有效／過期／換店／換階段 | N | ✗ | ✓ |
| N14 | 320px 寬 150% 放大＋公告：三個按鈕都點得到 | N | ✗ | ✓ |
| G1～G12 | LINE App 內好友／非好友、FB／IG、SDK 慢且失敗、Android 導向、宅配、結帳取消、缺 LIFF ID、Gate 關閉、柔性模式、晚到回應、JS 錯誤 0／真實 LINE 0 | G | ✓ 16／16 | ✓ 16／16 |
| **合計** | | | **17／18**（N 1／18、G 16／0） | **40／0**（N 24／0、G 16／0） |

基準缺少登入按鈕時，N2／N3／N4／N8／N11 在第一個斷言即失敗並結束，所以基準 N 斷言數較少。N6b 在基準也通過（Chrome 會把同一事件迴圈內三次 `location.href` 合併為一次導向），不作為本輪證據。

## 7. 既有回歸與資料保留

### 7.1 成對回歸（同一份腳本、同一環境；基準先、候選後）

| 套件 | 基準 | 候選 | 失敗集合 |
|---|---|---|---|
| run-h1-4-10-required-friend-gate（更新後） | 97／1 | 98／0 | 不同：基準只失敗 REQ-9（更新後斷言要求帶 store_id，預期） |
| run-h1-4-10-asset-cache-bust（更新後） | 30／0 | 30／0 | 相同 |
| friend-live／historical-friend-first-touch／historical-backend-reconcile／phase1-liff-identity／phase2-line-friend-guide | 24／37／35／68／114 全過 | 同 | 相同 |
| friend-sec-mig／phase4a-cart-recovery-state／durable-cart-recovery | 25／89／49 全過 | 同 | 相同 |
| smoke-hotfix25、26-f3、26-i | 27／0、70／0、23／0 | 同 | 相同 |
| smoke-hotfix26-b、26-d、26-f2、26-f8-b、26-verify-debug、27-cd、27、29-b、29-c、29 | 30／1、20／1、44／6、50／2、35／3、50／1、43／3、91／5、55／4、29／6 | 同 | 相同（既有失敗；26-d／verify-debug 失敗文字只差執行目錄） |
| static-audit-r48-popup-order-ui | 25／12 | 25／12 | 相同（S01 比對舊輪凍結雜湊，兩版皆失敗） |
| ALR4 android-lifecycle-resume | 30／0 | 30／0 | 相同 |
| ALR5 android-open-timing | 29／1 | 29／1 | 相同（DG3 既有：斷言寫死舊版本 ALR5） |
| detail-cart-qty-sync-restock-liff-resume | 41／0 | 41／0 | 相同 |
| unified-add-mode-shipping-popup | 49／0 | 49／0 | 相同 |
| C6.3 restock-merged-auto-notify／merged-link-browser | 61／0、19／0 | 同 | 相同 |
| C6.3 batch-sale-status-notify-mode／batch-sale-status-ui | 49／0、14／0 | 同 | 相同 |

環境：`TZ=Asia/Taipei`；ALR4／ALR5 以 `R597_EXPECT_VER`／`R602_EXPECT_VER=R54.4-C6.3-MG1` 指定（沿用前輪做法）。

### 7.2 既有測試的更新（逐條）

| 檔案／案例 | 舊 | 新 | 理由 |
|---|---|---|---|
| required-friend-gate REQ-1（夾具） | 本機 `is_friend=true`；`/friend-state` 替身 `{success:false}` | 加一行：`/friend-state` 回 `{success:true, member_exists:true, is_friend:true}`；斷言不變 | 本案標題是「backend authoritative friend=true」，原夾具其實是後端未確認。外部瀏覽器不再以本機快取放行（§4.4）；原情境改由 N5b 驗證應擋下 |
| required-friend-gate REQ-9（斷言） | `location.href === 'https://liff.line.me/' + liff_id` | origin 為 liff.line.me、路徑為店家 LIFF ID、`store_id=store_001` | 指令 §4.1 要求不再用裸網址；「用店家設定、不寫死」的原意不變 |
| asset-cache-bust REQ-ASSET-1（夾具） | 同 REQ-1 | 同 REQ-1；斷言不變 | 同上 |

首輪（更新前）這兩支在候選停在 REQ-1／REQ-ASSET-1：Gate 不放行，Promise 不結束，Node 以 exit 0 靜默結束（0 個與 28 個斷言），紀錄保留在 TEST_RESULTS `regression_draft_before_fixture_update`。

### 7.3 升級／回退（同一隔離資料庫，實際啟動兩版服務）

`scripts/smoke-r54-4-mbv2-hf1-c6-3-ios-external-liff-upgrade-rollback.js`：以基準建立資料庫，經基準服務的正式 API 建立補貨登記與同意、購物車交接 token、宅配圖片設定，夾具含好友／非好友／未知會員；之後依序「基準 B1 → 候選 C1 → 基準 B2 → 候選 C2」開機。

- 四次 health 200；店家 Gate 設定讀回不變；各自提供對應版本的 Gate 程式與快取版本。
- 受保護資料（會員、好友事件、會員歷程、設定、商品、補貨登記與同意、購物車交接、購物車找回、通知批次／傳送／事件、批次操作、合併群組）內容雜湊不變。
- 72 張表在四次開機中**沒有任何一張**內容或結構變動；兩版開機造成的變更相同（皆無）。
- 真實 LINE 呼叫 0。**8／0**。
- 限制：此夾具的補貨通知批次／事件表沒有資料列；這些表的行為由 C6.3 三支通知套件成對重跑覆蓋（§7.1）。本輪沒有後端變更。

## 8. 首次失敗與修正（未刪除）

| # | 對象 | 首次結果 | 原因 | 處理 | 類型 |
|---|---|---|---|---|---|
| 1 | 新驗收草稿 1（基準）G1 | 失敗 | 伺服器端 LINE 替身預設「非好友」，真正的 `/verify` 因而把夾具好友改成非好友 | 替身預設與夾具一致 | 測試 |
| 2 | 草稿 1 G6 | 失敗 | 預期錯誤：宅配頁實際用店家 LIFF ID | 改預期；因此發現宅配登入返回網址問題 → 產品加 Endpoint 確認（N10） | 測試＋產品 |
| 3 | 候選草稿 2 N9a | 失敗 | 點餐頁整理補貨網址只等登入 Gate | 模組載入時讀取定位參數 | **產品** |
| 4 | 草稿 2 N10 | 失敗 | `step()` 重設 `EVID[name]` 蓋掉證據 | 改用獨立變數 | 測試 |
| 5 | N14 草稿 | 失敗 | 以 CSS zoom 模擬放大字體不正確 | 改以 CSS 視窗 214×379 模擬 | 測試 |
| 6 | 既有回歸首輪 | 候選 0／28 個斷言 | 夾具只靠本機快取 | §7.2 | 既有測試 |

產品程式最後一次修改（#3）在定稿新驗收與全部回歸之前；之後只改測試腳本與文件。

## 9. 真機邊界、官方限制、待店家確認

- **已驗（本機）**：網站產生的網址、點擊行為、返回畫面、登入呼叫次數、後端好友核對、購物車保存。
- **未驗（必須真機）**：iOS Universal Link／Android App Link 的系統決策；Google 地圖與 ChatGPT App 的內建瀏覽器實際行為；真實 LINE 登入畫面；`liff.permanentLink.createUrlBy()` 在外部瀏覽器的實際結果。步驟與記錄欄見 OPS §7。既有 Android 成功影片只是基準對照，不算候選真機通過。
- **官方文件（2026-12-17 查閱）**：
  - <https://developers.line.biz/en/docs/liff/opening-liff-app/>：LIFF 網址依 Universal Link／App Link 嘗試開 LINE，但不保證開啟環境；`line://app/…`、`line.me/R/app/…` 已棄用（本輪未使用）。
  - <https://developers.line.biz/en/docs/liff/developing-liff-apps/>：外部瀏覽器以 `liff.login()` 登入、返回後再 `liff.init()`；取消授權時 init 進入錯誤；`liff.init()` 完成前不得改網址或 `liff.*` 參數（本輪的網址整理只在使用者點「重新載入」時發生）。
  - <https://developers.line.biz/en/tips/2026/08/06/between-liff-browser-and-external-browser/>：以 `isInClient()` 分辨 LIFF 瀏覽器；LINE 的一般內建瀏覽器也不是 LIFF 瀏覽器。
  - <https://developers.line.biz/en/reference/liff/>：`liff.login()` 的 redirectUri 必須在 Endpoint URL 之下；`permanentLink.createUrlBy()` 不在 Endpoint 之下時拒絕。
  - Google 點餐行動連結規範（<https://support.google.com/business/answer/13769188?hl=zh-Hant>）：本輪未改 Google 連結，也不保證改成 LIFF 或聊天連結就能解決。
- **驗收承諾**：成功時正常進入 LINE；受阻時有可用備援且不循環。**不是**「所有 iPhone 已修好」或「保證直接開 LINE」。
- **請店家確認**：(1) LINE Developers 中 LIFF `2010718887-jtVUEHJZ` 的 Endpoint URL（決定點餐頁與宅配頁能否用登入備援）；(2) Google 商家「取餐」「外送」兩個按鈕各自的完整原始連結（本輪無法取得，未核對）；(3) 店家可接受外部瀏覽器在後端暫時異常時被擋（§4.4）。本輪沒有把任何 LIFF ID、store_001 或正式網域寫進程式。

## 10. 交付

| 檔案 | 說明 |
|---|---|
| `P3CD_DEPLOY_R54_4_MBV2_HF1_C6_3_IOS_EXTERNAL_LIFF_HANDOFF_LOGIN_FALLBACK_FIX_APP_ROOT.zip` | APP_ROOT：從基準 ZIP 重新取出＋明確變更清單（產品 4、既有測試 2、新增測試 3、本輪文件與截圖）；原項目順序不變；不含 node_modules、測試資料庫、日誌、秘密 |
| `FINAL_REPORT.md` | 本報告（ZIP 外版本另有 §10.2 最終雜湊） |
| `TEST_RESULTS.json` | 全部結果、草稿、夾具更新、未跑項；ZIP 外版本另有 `delivery` |
| `FILE_MANIFEST.json` | 逐檔大小與 SHA-256（排除 3 份自我參照） |
| `OPS_ROLLBACK_GUIDE.md` | 升級、顧客畫面、好友規則收緊、回退、真機步驟 |

### 10.1 全新解壓驗證（候選 ZIP，2026-12-17）

- 候選 ZIP：SHA-256 `213b17943c003d7b78a3b3eec24b9ce00c87457a9be029cbc329e2493d4461c3`，54,443,496 bytes；1,725 個檔案、1,837 個 ZIP 項目（基準＋12 檔＋1 目錄）。
- 重複項目 0、不安全路徑 0、符號連結 0；manifest 1,722 筆大小與 SHA-256 全部相符，manifest 外只有本輪 3 份自我參照文件。
- 與基準解壓逐檔比較：只有 §4 的 4 個產品檔與 2 支既有測試不同；新增 3 支測試與本輪文件目錄；沒有刪除。產品與測試位元組與工作樹完全相同。
- 變更／新增 JS 全部 `node --check` 通過；`npm ci` 成功；空資料庫連續開機兩次 health 200、兩個 boot recovery done、日誌無錯誤。
- 在這份解壓目錄上：新驗收 **40／0**（N 24／0、G 16／0）；升級／回退（基準服務 ↔ 解壓目錄服務、既有資料庫升級開機）**8／0**；更新後的 required-friend-gate **98／0**、asset-cache-bust **30／0**。結束後沒有殘留的受測服務程序。

### 10.2 最終 ZIP

由同一個組裝工具、同一個基準與同一份變更清單產生，只換入本節更新後的自我參照文件（00、01）。最終雜湊與逐檔比對寫在 ZIP 外報告 §10.3 與 TEST_RESULTS `delivery`。

**停在交付審核。** 不是已部署、不是已完成真機驗收，也不保證每個 App 都能直接開啟 LINE。
