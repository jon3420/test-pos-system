# R54.4｜冷藏宅配專用 LIFF 接線、好友驗證復原與快閃影響查核：交付審核報告

日期：2026-12-18（台灣時間）　狀態：**停在交付審核**。未部署、未做 iPhone／Android 真機驗收、未改正式資料或 LINE Developers 設定、未發送真實 LINE 訊息、未呼叫 LINE Pay／Sandbox。

交付 ZIP：`P3CD_DEPLOY_R54_4_MBV2_HF1_C6_3_SHIPPING_LIFF_BINDING_FRIEND_GATE_RECOVERY_APP_ROOT.zip`（最終雜湊見 ZIP 外報告 §9.3）

## 0. 摘要

- **原因（本機已重現，程式面）**：R1 的宅配頁拿不到宅配專用 LIFF ID（後端公開設定沒回傳、前台退回一般點餐 ID、後台沒有欄位），在 LINE App 內用一般點餐 ID 初始化；初始化失敗時 Gate 仍把 `isInClient()=true` 當成可驗證環境，畫面只剩「加入官方 LINE」，返回後仍無法驗證。本機替身重現的畫面與錄影描述一致（`r1_s8_line_inapp_shipping_stuck.png`）。
- **修正**：宅配 LIFF 從後台儲存 → 公開設定 → 前台初始化／開啟 LINE／登入／找回連結，全部走同一規則（`utils/shippingLiff.js`）；設定有誤時明確回報、不暗中改用一般點餐 ID。Gate 區分初始化失敗、未登入、暫時無法確認、確定非好友、已是好友，提供使用者主動的重新連線、重新開啟正確 LIFF、重新確認好友狀態，並在 LINE 內也不再接受只有本機快取的好友結果。
- **驗收**：同一份定稿腳本（31 項斷言、30 個案例）—— R1：N 0／21、G 9／0；本版（從候選 ZIP 重新解壓）：N 21／0、G 9／0。R1 原有 40 項（必要更新 2 處後）40／0、15 項 15／0；升級→回退→再升級 8／0。
- **快閃**：一般場次仍在 `init()` 最前面分流，不受好友 Gate 影響（本機驗證）；找回連結的 LIFF 決策不會落到宅配。發現一項既有的設定不一致（§7），本輪未改動。
- **仍待真機確認**：iPhone／Android LINE App 內的實際初始化結果、Linked Official Account 設定。本報告的瀏覽器結果都是本機 Chrome＋LIFF 替身，不是真機實測。

## 1. 基準與證據邊界

| 類別 | 內容 | 來源 |
|---|---|---|
| 開發基準 | `…_LOGIN_FALLBACK_FIX_R1_APP_ROOT.zip`：SHA-256 `18948bc4…f8433`、54,967,458 bytes、1,736 檔／1,849 項；manifest 1,733 筆逐檔相符，另 3 份自我參照；無不安全路徑 | 本次實算 |
| 使用者截圖的設定 | 宅配 LIFF `2010718887-K37rXUUs`、Endpoint `…/line-shipping.html?store_id=store_001`、Scopes `openid, profile`、Add friend option On (aggressive)；一般點餐 LIFF `2010718887-jtVUEHJZ`；同一 LINE Login Channel | **只引用指令文件文字**。截圖與兩支錄影（共 6 份附件）本次對話**沒有收到、未看過** |
| 正式站當次快照 | `/api/line-shipping/shop` 的 `data.settings` 沒有 `line_shipping_liff_id`；Gate 版本 `h1-4-10-backend-reconcile-1`（SHA-256 `eff9b8fa…`），與 R1 的 `r54-4-ios-ext-liff-2` 不同 | **只引用指令文件**；本輪沒有存取正式站。由此可知 R1 尚未部署，部署本版會一併帶入 R1 及更早已交付未上線的內容 |
| 截圖未證明的設定 | Linked LINE Official Account 等 Channel 設定 | 列為待確認（OPS 指引 §2） |
| LINE 官方規則 | `liff.init()` 完成前只可用 `ready／getOS／getAppLanguage／getLanguage／getVersion／getLineVersion／isInClient／closeWindow／use／i18n.setLang`；`liff.init()` 只保證在 Endpoint URL 本身或其下層可用 | 本次讀取 developers.line.biz LIFF reference（網頁快取副本） |

## 2. 本機已重現的程式缺口（R1）

同一份定稿腳本在未修改 R1 上的結果（`01_TEST_RESULTS.json` → `acceptance_same_script.r1_untouched`）：

1. **API 不回傳宅配 ID**（S4）：資料庫已有 `line_shipping_liff_id`，`/api/line-shipping/shop` 仍不回傳；`getShippingSettings()` 的白名單沒有這個鍵。
2. **前台用一般點餐 ID 初始化**（S6、S8、S17、S24）：`d.line_shipping_liff_id || d.line_member_liff_id` 的前一項永遠拿不到值。換到 store_002 也一樣。
3. **初始化失敗只剩加入好友**（S8、S9）：LIFF 替身令宅配 Endpoint 只接受宅配 ID，R1 初始化失敗後畫面只有「加入官方 LINE」＋「目前無法確認 LINE 好友狀態，請點選下方按鈕重新確認」（按鈕其實是去加好友）；且初始化前仍呼叫 `getFriendship()` 等需初始化的 API。
4. **未知狀態不可手動重試、逾時不收斂**（S12～S14、S21）：沒有重新確認入口；LINE 延遲時不會在合理時間內顯示可重試狀態。
5. **LINE 內可被本機快取放行**（S15b）：初始化失敗或後端不認得該 session 時，偽造的本機 `member_session`（`is_friend=true`）會讓 Required Gate 放行（R1 只對外部瀏覽器做了收緊）。
6. **晚到的初始化覆寫較新狀態**（S23）：舊的 `liff.init()` 結果寫入新的狀態物件。
7. **後台**（S1～S3）：沒有宅配 LIFF 欄位；任何格式（含整段網址、跨 Channel `2000000001-…`）都可存入；**載入失敗時按儲存會把一般點餐 LIFF ID 清空**——R1 上實際發生（腳本在後台案例後記錄 `memberBefore:""`、`shipBefore:"2000000001-OtherChan1"`，隨後以資料庫還原再測其餘案例）。
8. **找回連結**（S27）：宅配 ID 有誤時仍組出該 ID 的 LIFF 連結。

**初始化失敗是替身前提**（`validLiffIds`／`sdkInitFail`），不是從使用者手機擷取到的實際 SDK 例外；已證明接線缺口與不可復原路徑，但不能宣稱所有真機失敗原因都已排除。

## 3. 產品變更（相對 R1）

| 檔案 | 變更 |
|---|---|
| `utils/shippingLiff.js`（新增） | 唯一決策規則：可用的宅配 ID → 宅配；有填但不可用 → 不使用任何 LIFF（`shipping_invalid`）；未設定 → 相容回退一般點餐（`member_fallback`）；嚴格格式＋Channel 前綴檢查（後台儲存用） |
| `routes/line-shipping.js` | 公開設定回傳 `line_shipping_liff_id`（只在可用時）與 `line_shipping_liff_status`；不含 Secret／Token |
| `routes/settings.js` | 有送 `line_shipping_liff_id` 時驗證（空白＝清除）；整段網址、格式錯誤、Channel 前綴不同 → 400 `INVALID_SHIPPING_LIFF_ID` 且不寫入任何設定 |
| `routes/line-integration.js` | 設定彙整新增 `shipping_liff`（狀態、宅配 Endpoint 建議值 `…/line-shipping.html?store_id=<店別>`）；Health 新增「冷藏宅配 LIFF」；LIFF 測試回 `kind:'format_check'`，同時檢查兩個 ID，文字標明「格式檢查」 |
| `utils/cartRecoveryDelivery.js` | 宅配找回連結（資格判斷與組網址兩處）改用同一規則；一般點餐、快閃分支不變 |
| `public/line-shipping.html` | `_resolveShippingLiffConfig()`：`liff_id`／`liff_source`／`liff_config_error`；初始化、「使用 LINE 開啟」、同瀏覽器登入、Gate 復原全部取用同一 `liff_id` |
| `public/js/line-member-gate.js` | 見下表 |
| `public/index.html`、`public/js/app.js` | LINE 整合中心「一般點餐 LIFF ID」／「冷藏宅配 LIFF ID」、兩組 Endpoint 說明、狀態列；載入序號＋店別防護（晚到不覆蓋、未成功載入或已換店不可儲存）；「LIFF ID 格式檢查」按鈕與提示；LINE 會員設定頁改正「同一組 LIFF ID」說明並唯讀顯示宅配 ID |
| `public/line-order.html` | 只更新快取版本 |

`line-member-gate.js`：

- `initLineMemberGate()`：每次初始化只寫自己的狀態物件；記錄 `initAttempted／initFailed／initLiffId`；15 秒逾時視同失敗；新增 `getLiffInitInfo()`。
- `_requiredGateEnv()`：`liff_init_failed`（LINE App 內＋本店初始化未成功）／`liff`／`external`。`_isSafeLiffEnvironmentForRequiredGate(storeId)` 在本店初始化未成功時回 false。
- 新畫面「LINE 連線尚未完成」：重新連線（乾淨網址重新載入）、重新開啟 LINE 頁面（`buildRequiredGateLiffUrl`，宅配頁即宅配 LIFF）、前往加入好友、結帳階段的返回購物車；只由使用者點擊、4 秒防連點、15 分鐘內次數提示；回到前景只更新文字。
- LIFF 可用時的 Gate：新增「重新確認好友狀態」（每個 Gate 單一進行中核對，與回到前景的自動核對共用）、LINE 內未登入時的「使用 LINE 登入以確認好友狀態」；未知與確定非好友分開說明；好友狀態查詢 12 秒逾時＝未知。
- 本店初始化未成功時不呼叫 `isLoggedIn／getFriendship／openWindow`（`refreshAuthoritativeFriendState` 第二步、兩處開加好友頁）。
- Required Gate 放行來源：後端 `/friend-state`、後端 `/authoritative-friend-sync`、已初始化 LIFF 的 `getFriendship()`；**只有本機 session 快取宣稱 friend → 視為未知**。`refreshAuthoritativeFriendState()` 對柔性引導的回傳值不變。
- 快取版本：`line-member-gate.js?v=r54-4-ship-liff-1`（三頁一致）、`app.js?v=r54-4-ship-liff-1`。

沒有新增資料表、欄位或設定鍵（`line_shipping_liff_id` 是 R1 白名單既有鍵）。

## 4. 新增驗收（同一份定稿腳本，兩棵樹）

腳本 `scripts/smoke-r54-4-shipping-liff-binding-friend-gate-recovery.js`（SHA-256 見 TEST_RESULTS）。真實本機伺服器＋隔離暫存資料庫＋本機 Chrome；只替身 LIFF SDK、`liff.line.me`、`lin.ee`、伺服器端 LINE 平台。`/api/line-shipping/shop` 不攔截。後台案例後以資料庫寫入建立「兩個不同 LIFF ID 已存在」的共同前提（與獨立查核 routing-probe 相同），不計入任何案例。

| 案例 | 類 | 層級 | 內容 | R1 | 本版 |
|---|---|---|---|---|---|
| S1 | N | BR API | 正式後台儲存宅配 ID、重新整理回讀；一般點餐 ID、Token、Secret、Channel、Gate 不變；顯示宅配 Endpoint | 失敗 | 通過 |
| S2 | N | BR API | 整段網址／格式錯誤／跨 Channel：明確錯誤、400、不寫入 | 失敗 | 通過 |
| S3 | N | BR API | 載入失敗不可儲存（一般點餐 ID 不被清空）；換店後晚到不覆蓋、不可儲存、兩店不互寫 | 失敗 | 通過 |
| S4 | N | API | 公開設定回傳該店自己的宅配 ID 與狀態；兩店不串值；無 Secret／Token | 失敗 | 通過 |
| S5 | N | API | 不可用 → `invalid`（不回傳、不換一般點餐）；未設定 → `not_set` | 失敗 | 通過 |
| S6 | N | BR API | 宅配頁以宅配 ID 初始化，LINE 內好友通過 | 失敗 | 通過 |
| S7 | G | BR API | 一般點餐頁仍以一般點餐 ID 初始化（同 Channel 夾具） | 通過 | 通過 |
| S8 | N | BR | 錄影情境（宅配 Endpoint 只接受宅配 ID）：不再卡在無法確認 | 失敗 | 通過 |
| S9 | N | BR | 初始化失敗：重新連線／重新開啟 LINE 頁面（不只加入好友）、初始化前不呼叫需初始化 API、前景事件不導向；重新開啟導向宅配 LIFF（帶店別、不帶 token／code） | 失敗 | 通過 |
| S10 | N | BR API | 重新連線：連按只導一次、乾淨網址同店別、仍失敗提示下一步、不自動重試、修好後通過 | 失敗 | 通過 |
| S11 | G | BR API | 確定非好友維持攔截並保留加入好友 | 通過 | 通過 |
| S12 | N | BR API | 非好友加入後按「重新確認」由後端驗證通過 | 失敗 | 通過 |
| S13 | N | BR API | LINE 暫時失敗：可重試、連按 3 次只核對一次、恢復後通過 | 失敗 | 通過 |
| S14 | N | BR API | LINE 延遲 20 秒：重新確認約 12 秒收斂為無法確認、不放行 | 失敗 | 通過 |
| S15 | G | BR ST | 外部瀏覽器偽造本機好友快取不放行 | 通過 | 通過 |
| S15b | N | BR ST | LINE 內偽造本機好友快取（初始化失敗／後端不認 session）不放行 | 失敗 | 通過 |
| S16 | G | BR API ST | 宅配外部登入返回宅配原店（通用 `line_member_return_url` 設為一般點餐也不被拉走），商品、份數、收件資料保留 | 通過 | 通過 |
| S17 | N | BR | 宅配同瀏覽器登入使用宅配 LIFF | 失敗 | 通過 |
| S18 | G | BR ST | 取消登入：購物車保留、無自動再登入；按「重新載入」得乾淨網址後才再次登入 | 通過 | 通過 |
| S19 | N | BR API | 未設定：回退一般點餐 ID，初始化失敗時如實說明並可復原 | 失敗 | 通過 |
| S20 | N | BR API | 格式有誤：不初始化任何 LIFF、顯示設定有誤請聯絡店家 | 失敗 | 通過 |
| S21 | N | BR API | 好友查詢權限不足（scope／LINE API 拒絕）：無法確認、可重試、不放行 | 失敗 | 通過 |
| S22 | N | BR | 無 token（LINE 內未登入）：不自動登入；按鈕連按只呼叫一次 `liff.login`，返回宅配原店 | 失敗 | 通過 |
| S23 | N | BR | 晚到的舊初始化不覆蓋新結果 | 失敗 | 通過 |
| S24 | N | BR API | 換店：store_002 用自己的宅配 ID | 失敗 | 通過 |
| S25 | G | BR | 一般快閃場次：非好友＋強制好友仍走快閃分流、無 Gate、不以宅配 LIFF 初始化 | 通過 | 通過 |
| S26 | G | UNIT | 找回連結：快閃用快閃 LIFF（未設定沿用一般點餐、帶場次），一般點餐用一般點餐，宅配用宅配 | 通過 | 通過 |
| S27 | N | UNIT | 宅配找回連結與前台同一規則（有誤不回退、未設定回退） | 失敗 | 通過 |
| S28 | G | BR ST | R1 保護：宅配外部瀏覽器已有購物車時的提醒 | 通過 | 通過 |
| S29 | G | BR | 全程無頁面錯誤；無任何 LINE 訊息／推播呼叫 | 通過 | 通過 |

合計：R1 斷言 9／22（N 0／21、G 9／0）；本版 31／0（N 21／0、G 9／0）。S9 含 S9／S9b 兩項斷言。

S29 說明：後台 LINE 整合中心載入時的健康檢查會嘗試 `GET https://api.line.me/v2/bot/info`（唯讀），被網路替身攔下、未連外；兩版皆然。沒有任何訊息、推播類呼叫。

截圖（同一腳本、同一情境）：`r1_s8_line_inapp_shipping_stuck.png`（R1）、`fix_s8_line_inapp_shipping_passed.png`、`fix_s9_liff_init_failed_recovery.png`、`fix_s13_unknown_recheck.png`。

## 5. R1 既有驗收與必要更新

| 套件 | 結果 |
|---|---|
| 40 項外部 LIFF（`…-login-fallback.js`） | 原腳本：R1 40／0；本版**中止**——G6 失敗，之後 `setMode` 送出跨 Channel 宅配 ID 被本輪後台 400 拒絕。更新後腳本：R1 39／1（只有 G6）、本版 40／0（工作樹與解壓 ZIP 各一次） |
| 15 項通知接續（`…-restock-login-resume.js`，未改） | R1 15／0、本版 15／0（工作樹與解壓 ZIP 各一次） |
| `run-h1-4-10-phase1-liff-identity-runtime.js` | 原腳本 R1 68／0；更新後 R1 67／1（T24/T25）、本版 68／0 |

逐條更新（原始結果保留在 TEST_RESULTS `r1_suites`）：

1. **SHIP_LIFF 夾具**：`2000000001-TestShipLiff` → `2000000000-TestShipLiff`。原值 Channel 前綴與 Login Channel `2000000000` 不同，不符合正式設定（兩個 LIFF 在同一 Login Channel）；本輪後台拒絕跨 Channel。後端 ID Token 的 Channel 驗證沒有放寬。（15 項套件也宣告了同名常數但未使用，未改。）
2. **G6**：舊斷言「宅配頁導向一般點餐 LIFF（API 不提供宅配 ID，既有行為）」正是本輪缺口；改為導向宅配 LIFF，其餘斷言不變。
3. **phase1 T24/T25**：原為比對單行字串；改為實際執行頁面中的 `_resolveShippingLiffConfig()`，驗證宅配優先、未設定回退、設定有誤不回退（比原本更嚴格）。

## 6. 回歸、升級與回退

- **47 支回歸**在本版工作樹執行：31 支通過；16 支非零結束。其中 15 支以相同腳本位元組在 R1 重跑，失敗集合逐行相同（`hotfix26-b／d／f2／f8-b／i／verify-debug`、`hotfix27`、`hotfix27-cd`、`hotfix29／29-b／29-c`、`popup-frontend`、`popup-real-browser`、`static-audit-r48`、`restock-android-open-timing`）。`static-audit-r48` 唯一文字差異是 `line-order.html` 與舊輪凍結雜湊比對時的實際雜湊（本輪只改快取版本字串，R1 本來就不符）。`business-light-shipping-image-data-preservation` 需要更早的 R3 程式樹（本輪輸入沒有），**未執行**、不計通過。
- 通過的包含：required-friend-gate 98／0、historical-backend-reconcile 35／0、asset-cache-bust 30／0、phase2 friend guide 114／0、phase4a／4b 找回（89、168、92、50）、checkout 系列、popup recovery 系列（51、31、78、83、67）、durable cart recovery 48／0、unified-add-mode-shipping-popup 48／0、宅配圖片 R2、補貨通知系列（41、30、49、14、19、61）。
- **從解壓 ZIP 重跑**：定稿驗收 31／0（R1 同腳本 9／22）、40 項 40／0、15 項 15／0、升級回退 8／0、required-friend-gate、historical-backend-reconcile、asset-cache-bust、phase1、phase2、phase4b full／resume、popup identity-bridge／landing 全部通過；hotfix27-cd 與 R1 同一項既有失敗。
- **升級→回退→再升級**（`scripts/smoke-r54-4-shipping-liff-upgrade-rollback.js`，同一隔離資料庫 R1→本版→R1→本版）8／0：四次開機 health 200；一般點餐 LIFF 與 Gate 設定不變；只有本版公開設定回傳已存的宅配 LIFF；會員／好友、settings（含一般點餐／宅配／快閃 LIFF、宅配圖片）、商品、補貨登記與同意（名額／世代）、購物車交接、找回、通知批次／事件逐表雜湊不變；開機造成的變更與 R1 相同；結構相同；真實 LINE 呼叫 0。

## 7. 快閃查核

- **一般場次**：`line-order.html` 的 `init()` 第一件事是 `POPUP_ENTRY_CONTEXT.entryContext==='popup'` → `initPopup()`，不進一般好友 Gate。本輪只改這頁的快取版本。S25 在「強制好友＋非好友＋LINE 內」下驗證：走快閃分流、停在原場次、沒有 Gate、沒有用宅配 LIFF 初始化。
- **找回連結**（`buildRecoveryUrl`）：`popup_order` → `line_popup_liff_id || line_member_liff_id`，並帶 `popup_session`；宅配規則的變更不影響快閃分支（S26）。
- **既有不一致（未修改，請確認）**：`buildRecoveryUrl` 在未設定快閃 LIFF 時回退一般點餐 LIFF，但快閃身分還原頁的 `/api/cart-recovery/liff-config`（`resolveLiffIdForRecoveryToken`）**要求** `line_popup_liff_id`、缺少即 fail closed。也就是說若店家沒設快閃 LIFF，這條快閃找回連結會開到一般點餐 LIFF 的 Endpoint，而不是快閃還原頁。另外，推播處理器的 `resolvePageType()` 只會產生 `line_shipping`／`line_order`。是否實際有快閃找回推播送出、以及快閃 LIFF 的 Endpoint 是否設定為 `/popup-order`，需店家確認；本輪依指令不擴大範圍。
- 既有快閃套件（identity-bridge、bootstrap、rc2-security、landing、recovery-cart-frontend）全部通過；`popup-frontend`（內嵌 script 區塊數）與 `popup-real-browser` 的失敗在 R1 相同。

## 8. 範圍、真機邊界與待確認

- **本輪不做**：餐具、商品可選項目、加點、包裝方式；跨瀏覽器購物車搬移（外部瀏覽器 → LINE App）**仍未完成**，畫面仍只提醒購物車不會帶過去。
- **未能在本機證明**：iPhone／Android LINE App 內 `liff.init()` 的實際結果、Universal Link／App Link 行為、Linked Official Account 是否正確、`Add friend option`（aggressive）在真機上的互動。真機步驟見 OPS 指引 §7。
- **相容回退**：宅配 ID 未設定時仍回退一般點餐 LIFF，但其 Endpoint 若不涵蓋宅配頁，LINE 平台會拒絕初始化——畫面如實說明，不保證可登入。部署後請店家填入宅配 LIFF ID。
- **收緊的影響**：後端與 LINE 都暫時查不到時，LINE 內顧客會看到「無法確認」並可重試，不再被本機快取放行（OPS §4）。

## 9. 交付

| 檔案 | 說明 |
|---|---|
| `P3CD_DEPLOY_R54_4_MBV2_HF1_C6_3_SHIPPING_LIFF_BINDING_FRIEND_GATE_RECOVERY_APP_ROOT.zip` | 由 R1 ZIP 加明確變更清單組裝：產品 9 改＋1 新增、既有測試 2 改、新增測試 2、本輪文件目錄（00～03 與 4 張截圖）；R1 原項目順序不變，新項目附加在後 |
| `FINAL_REPORT.md`、`TEST_RESULTS.json`、`FILE_MANIFEST.json`、`OPS_ROLLBACK_GUIDE.md` | ZIP 外版本另含最終雜湊（§9.3）與 `delivery` |

### 9.1 全新解壓驗證（候選 ZIP）

- 候選 ZIP：SHA-256 `c84a4e37079819d592118e730e7068d947a9b7e1c8ce4e58e0749d096e40575b`，55,304,566 bytes；1,747 檔、1,861 項（R1＋11 檔＋1 目錄）。重複項目 0、不安全路徑 0、符號連結 0；manifest 1,744 筆全部相符，manifest 外只有本輪 3 份自我參照文件。
- 與 R1 解壓逐檔比較：差異恰為變更清單（產品 9＋1、測試 2＋2、本輪文件目錄），沒有刪除。（R1 工作樹中的空 `public/uploads/` 是第一次執行測試時伺服器建立的空目錄，不在 R1 ZIP 內。）
- 變更的 JS `node --check` 全部通過；三個頁面的內嵌程式區塊語法檢查結果與 R1 相同。
- `npm ci` 成功；空資料庫連續開機兩次 health 200，日誌無 error／exception。
- 解壓目錄上的重跑結果見 §6。結束後無殘留受測服務程序。

### 9.2 最終 ZIP

以同一組裝工具、同一 R1 基準與同一變更清單產生，只換入本節更新後的自我參照文件（00、01）。最終雜湊寫在 ZIP 外報告 §9.3 與 TEST_RESULTS `delivery`。

**停在交付審核。** 這不代表已部署、已完成真機驗收或已完成跨瀏覽器購物車搬移。
