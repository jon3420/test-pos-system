# R54.4／MBV2-HF1-C6.2 Android 補貨通知頁面生命週期與自動開啟接續補修 — 最終報告

命名：`R54_4_MBV2_HF1_C6_2_RESTOCK_ANDROID_LIFECYCLE_RESUME_FIX`（前台診斷版本標記 `R54.4-C6.2-ALR1`）
狀態：**停在交付審核。未部署；未做 Android／iPhone 真機驗收；未做真實 LINE 登入；未發送真實 LINE 通知；未呼叫 LINE Pay／Sandbox；未操作正式資料；未進行 C6.3。** 本機通過只能證明程式修正與保護成立，**不能宣稱 Android 真機已修復**。

## 0. 摘要

- **Android 紀錄能確定的**：最終頁有收到通知參數、判定為 `navigate`、已建立 `attempt_new`，之後沒有任何階段（`phase -`），也**沒有 `url_cleanup`**。
- **本機重現**：基準的 `_pageLeaving` 一旦被 `pagehide`／`beforeunload` 設為 true 就永遠不重設；`settleAttempt()` 之後的 `dead()` 因此把仍有效的通知操作無聲取消。在首屏或會員 Gate 尚未完成時收到 `pagehide → pageshow`（或 `beforeunload` 但文件沒有離開），基準留下的紀錄與 Android 完全同形：`entry_outer > product_ref_fetch > attempt_new`、階段 `-`、沒有 `url_cleanup`、不開清單也不開購物車；手動清單與購物車仍正常（L3a／L3b／L5a、L16）。
- **仍只是可能原因**：Android 當時是否真的收到這些事件，紀錄沒有記下，本輪無法證明（見第 4 節）。新診斷會記下來。
- **修正**（只改 `public/line-order.html`）：`_pageLeaving` 改為「目前正在離開」，可由 `pageshow` 或「離頁訊號後文件仍可見且仍在執行」清除；通知流程在離頁中**暫停**而不是取消，同一文件恢復後只對仍有效的那一次接續一次；已取消、已完成、換會員、被同一分頁較新的操作取代都不復活。初始化改以 `_restockRunDeepLink()` 啟動並接住非同步例外，留下原因碼並顯示可操作的「重新開啟」（承接同一 attempt，不另計）。
- **驗收**：新驗收 30 項同一腳本——基準 15／15（15 個失敗恰為 N 類），候選版 30／0。升級→回退→再升級 6／0。受影響回歸 9 支成對執行：兩版逐項結果完全相同，候選版 257／0。既有斷言**未調整**。

## 1. 基準核對

本輪**有重新附 ZIP**（`/mnt/user-data/uploads/…CALLBACK_IDENTITY_TIMEOUT_FALLBACK_DEDUPE_FIX_APP_ROOT.zip`），依內容核對：

| 項目 | 指定 | 實際 |
|---|---|---|
| SHA-256 | `b10fa998f1c959afbc4ad45ede80f23a7752dcea6735045ddf48e19bee85e828` | 相同 |
| 大小 | 38,892,673 bytes | 相同 |
| 檔案數／ZIP 項目數 | 1,502／1,594 | 相同 |
| 路徑安全 | — | 無絕對路徑、`..`、反斜線 |
| Manifest | 1,499 筆＋3 份自我參照 | 逐檔大小與 SHA-256 全部相符；無未列檔案 |

建立互相獨立的樹：未修改基準（唯讀）、基準執行樹（基準＋本輪新測試）、工作樹；依賴（`npm ci`）放在上層目錄，以符號連結供執行樹使用，不進入任何一份交付樹。

真機附件 `1260.webp`：**本輪工作環境沒有收到這張圖片**（上傳區只有基準 ZIP 與任務說明），本報告沒有看過它，也沒有引用它的內容。

## 2. Android 真機紀錄已證明什麼

三組紀錄（15:22:13／15:22:50／15:43:43 一次導向頁＋2～3 秒後的最終頁）同一模式：

| 可以確定 | 依據 |
|---|---|
| 一次導向頁執行到 `liff_init` | `entry_primary > primary_start > attempt_new > liff_init` |
| 最終頁收到通知參數 | `參數 store_id,product_ref,rt`、`入口 outer` |
| 判定為新的點擊 | `導覽 navigate`（`_restockLinkDiag.nav` 在初始化函式內才寫入，證明 `_initRestockDeepLink()` 有執行） |
| 已建立本次 attempt | 最後一筆階段 `attempt_new` |
| 沒有被去重擋下 | 沒有 `already_opened` |
| 之後沒有任何有紀錄的等待或結果 | 沒有 `wait_restore`、`wait_gate`、`wait_ref`、`dest_*`、`showing`；`phase -` |
| **網址整理沒有發生** | 沒有 `url_cleanup`（基準只在 Gate 結束、且 `!_pageLeaving` 時整理網址） |

不能確定：Android 是否收到 `pagehide`／`beforeunload`／`pageshow`、頁面當時是否可見、手機實際執行的版本（舊紀錄沒有版本欄位）、`product_ref_fetch` 是否完成。

## 3. 本機成功重現的失敗路徑

全部在基準以本機 Chrome 實際載入 Android 同形的網址（外層通知參數、一般 navigate），只在網路、SDK、生命週期事件邊界控制：

| 案例 | 事件時機 | 基準結果 | 基準階段序列 |
|---|---|---|---|
| L3a／L3b | 首屏 `/api/line-menu` 等待中 `pagehide → pageshow` | 不開清單／購物車，紀錄停在 `pending`，0 次開啟 | `entry_outer > product_ref_fetch > attempt_new`（**無 `url_cleanup`**） |
| L5a | 首屏等待中 `beforeunload`，文件沒有離開 | 同上 | 同上（**無 `url_cleanup`**） |
| L3c | SDK（`liff.init`）等待中 `pagehide → pageshow`（匿名） | 同上，網址也沒有整理 | 同上 |
| L3d／L3e／L5b | 商品對照等待中 `pagehide→pageshow`／只有 `pagehide`／`beforeunload` | 同上 | `… attempt_new > wait_ref > url_cleanup` |
| L10／L12a／L12b | 多個事件、等待中購物車改變 | 同上 | 同上 |
| L13 | 初始化中 DOM 邊界拋出 `TypeError` | 無聲停在 pending、沒有提示；**未處理的 Promise rejection** | `… attempt_new > url_cleanup` |
| L14 | 外層通知＋登入回呼，等待中 `pagehide → pageshow` | 不開；之後同一回呼重送也不開（已有 pending） | — |
| L15 | 上一版紀錄「無法確認」提示期間 `pagehide → pageshow` | 提示被移除，「重新開啟」消失 | — |

結論：**只有「事件發生在首屏／Gate 完成之前」的路徑，能同時重現 Android 的三個特徵**（停在 `attempt_new`、`phase -`、**沒有 `url_cleanup`**）。事件發生在較晚（`wait_ref`）時，基準會先留下 `wait_ref` 與 `url_cleanup`，與 Android 紀錄不同。

## 4. `attempt_new` 之後的其他提前返回與例外（逐項查核）

| 位置（基準） | 行為 | 會留下紀錄嗎 | 能解釋 Android 紀錄嗎 |
|---|---|---|---|
| `settleAttempt()` 後 `if(dead()) return;` | `_pageLeaving` 為 true → `_restockIntentAlive()` false → `it.cancelled=true` | **不會** | **能**（加上 Gate 期間 `_pageLeaving` 為 true 才會沒有 `url_cleanup`） |
| 等待背景會員辨識（未登入、最多 4 秒）後的 `dead()` | 同上 | 不會（這段沒有 `setPhase`） | 只有在已登入以外的情況；Android 若為已登入會員則不經過 |
| 會員變動 | `member_changed`／`intent_cancelled` | 會 | 不能（紀錄沒有） |
| 顧客自行開清單 | `intent_cancelled` | 會 | 不能 |
| `wait_gate`／`wait_restore` | `setPhase` 會留下階段 | 會 | 不能（紀錄沒有） |
| `showWaiting()`、`_restockStartRefFetch()` 等同步程式拋出例外 | 以同步 try/catch 呼叫 async 函式，例外變成未處理的 Promise rejection | **不會** | 部分：能解釋停在 `attempt_new`，但**不能解釋沒有 `url_cleanup`**（Gate 仍會照常整理網址，L13 基準實測有 `url_cleanup`）；本輪逐行查核也沒有找到在正常資料下會拋出的程式 |
| `wait_sdk` 期間偵測到離頁 | `return` 但沒有取消，操作永遠 pending | 會（`sdk_redirected`） | 不適用（只在 liff.state 回呼頁） |
| `_restockWaitGateOverlay()` 遇到離頁 | resolve(false)，網址整理被跳過 | 不會 | **能解釋沒有 `url_cleanup`** |
| `_restockIdLate()` 遇到離頁 | 移除「無法確認」提示並結束 | 會 | 不適用 |
| `_restockRetryOpen()` 遇到離頁 | 拒絕顧客的「重新開啟」 | 不會 | 不適用 |

**仍只是可能原因**（本輪無法證明）：Android LINE 內建瀏覽器在 LIFF 二次導向後，最終頁於首屏／Gate 完成前收到 `pagehide` 或 `beforeunload`，而文件沒有被卸載（例如 SDK 或原生橋接觸發的導覽被取消、自訂 scheme、或 WebView 的 pagehide／pageshow 行為）。另一個較低可能是 Gate（`liff.init`）在 Android 上一直沒有完成、且同時有未記錄的例外。新診斷的 `lc`、`leave`、`stop`、`err`、`env` 欄位能分辨這幾種情況（第 7 節）。

## 5. 修正：如何接續有效通知

**頁面生命週期**（`_pageLife`）：

1. `pagehide`（記錄 persisted）、`beforeunload` → 進入「離頁中」，`_pageLeaving=true`。
2. `pageshow` → 同一份文件被保留後恢復：清除離頁中。
3. 離頁訊號之後，計時器仍在執行且頁面可見（`pagehide` 1.5 秒、`beforeunload` 4 秒）→ 這份文件沒有離開：清除離頁中。真正卸載或凍結的文件計時器不會執行，所以這不會讓已離開的文件復活；頁面不可見時也不清除（L6b）。
4. 不在每次 `focus`／`pageshow`／`visibilitychange` 開新的操作；`pageshow` 只負責「清除離頁中」，接續的是原本已在等待中的那一次。

**通知流程**（`_initRestockDeepLink`）：`settleAttempt()` 之後每個等待（還原、SDK、Gate、會員辨識、商品對照、必要畫面、購物車還原）的檢查改為 `gone(檢查點)`：

- 離頁中且操作仍有效 → 暫停（`suspend_<檢查點>`），等恢復（`resume_<檢查點>`）後再檢查一次。
- 文件真的離開 → 永遠不恢復，舊結果不開窗、不寫 `shown`、不計數（L6a 實際導向、L6b 隱藏後離頁）。
- 恢復後才依**最新**購物車分流（L12a 等待中加入 4 份 → 購物車；L12b 等待中移除 → 清單）。
- 等待中的 `_restockWaitGateOverlay`／`_restockWaitSystemOverlay`／`_restockWaitIdentityRestore` 離頁時改為暫停，不再回傳失敗；網址整理因此在恢復後照常完成（L3a／L3b／L3c 檢查網址已整理）。
- `wait_sdk` 偵測到離頁後若文件沒有真的導向，恢復後本頁接續（不再永久 pending）。
- 「無法確認」提示在離頁中保留、暫不處理晚到結果（L15）；顧客按「重新開啟」不因離頁訊號被拒絕。

**只接續一次、不重複建立 attempt／`open_key`**：流程只有一條（`_restockDeepLinkDone` 不重設），恢復只是讓同一個 `await` 繼續；多次 `pagehide`／`pageshow`／`beforeunload`／`visibilitychange` 只會讓它暫停／繼續，不會另起流程（L10：`attempt_new` 1 次、開啟 1 次、計 1 次；之後再有事件不重開）。

## 6. 修正：如何阻止舊操作復活

| 舊操作 | 判斷 | 實測 |
|---|---|---|
| 顧客已關閉或自行開清單 | `it.cancelled`（既有），紀錄 `cancelled` | L8a（離頁中取消）、L8b（先取消後事件） |
| 換會員、登出、A→B→A、clear | 既有同步監聽（會員版本）＋恢復時再比對目前會員 | L9a～L9d |
| 同一分頁較新的通知／登入接續已改寫本通知的開啟紀錄 | **新增**：檢查點之間若發生過離頁（`_pageLife.cycles` 改變），比對開啟紀錄是否被其他文件改寫；本流程自己的寫入只在兩個檢查點之間的同步程式，所以每個檢查點後更新比對基準 → 被改寫即 `superseded` | L11（恢復時尚未到檢查點）、L11b（已在檢查點暫停） |
| 已經顯示並完成 | `it.done`（既有） | L7 |
| 真正離頁後才晚到的請求 | 文件已卸載／不會恢復 | L6a、L6b |
| 新的一次明確點擊 | 新文件、新 attempt（既有規則不變） | L14、回歸 37 項 |

開發中發現並修正：第一版只在「暫停於檢查點」時比對紀錄，恢復若發生在兩個檢查點之間（L11）舊操作仍會開啟並覆寫新紀錄。改為以離頁次數判斷後 L11、L11b 都通過。

## 7. 初始化例外與新診斷

**例外**：`_restockRunDeepLink()` 取代兩處 `try{ _initRestockDeepLink(...) }catch(e){}`，接住同步例外與 Promise rejection：

- 診斷：`err=<錯誤類型>@<最後階段>`（只有 `e.name`，例如 `TypeError@attempt_new`；不記 message／stack）、`stop=init_exception`、階段 `init_error`。
- 本次仍有效、尚未顯示、會員未變 → 顯示「補貨通知暫時無法開啟。［重新開啟］」。按下（連點只處理第一次）＝同一次開啟的必要接續：`attempt_resume` 承接原 attempt 與 `open_key`，不新建、不另計（L13：`attempt_new` 1 次、按後開清單、計 1 次、attempt 相同）。✕＝取消本次（紀錄 `cancelled`）。

**診斷補強**（沿用 `restock_link_diag_hist_<店別>` 與 `restock_diag=1` 檢視頁，不新增儲存鍵）：

| 欄位 | 內容 |
|---|---|
| `ver` | 固定版本標記 `R54.4-C6.2-ALR1`；舊版紀錄沒有 → 檢視頁顯示「舊版（無標記）」 |
| `plat` | `android`／`ios`／`other`／`unknown`（只供診斷，不參與任何判斷） |
| `env` | `line_ua`／`web_ua` ＋ `liff_client`／`liff_external`／`liff_none`；SDK 初始化完成前 `liff_unknown` |
| `lc` | `pagehide:p0:hidden@+ms`、`beforeunload:visible@+ms`、`pageshow:p1:visible@+ms`、`vis:hidden@+ms`、`leave:<原因>`、`resume:<原因>`（最近 14 筆） |
| `leave` | 目前離頁狀態與最近一次變動原因 |
| `stop` | `done`／`cancelled`／`superseded`／`member_changed`／`already_opened`／`id_unknown`／`invalid_link`／`init_exception`／`leaving` |
| `err` | 未處理初始化錯誤的類型與發生階段 |
| 階段 | 新增 `init_start`、`suspend_*`、`resume_*`、`stop_*`、`attempt_resume`、`init_error`、`init_retry` |

L17 檢查：上列欄位齊全、檢視頁可讀「版本」；本檔所有測試授權碼、state 原值、商品 UUID、`member_session` 都不在 localStorage／sessionStorage／診斷／送出的 API 內容。

**部署後如何確認 Android 的實際中斷原因**：

| 新診斷看到 | 代表 |
|---|---|
| 沒有 `版本 R54.4-C6.2-ALR1` | 手機沒有執行本版（快取或未部署），不能用來判斷 |
| `lc` 有 `pagehide`／`beforeunload`，之後 `resume:…`、`stop done` | 本輪重現的路徑就是 Android 的原因，且已接續成功 |
| `lc` 有離頁事件、`stop leaving`、之後沒有 `resume` | 文件確實離開或一直不可見；需要再看下一頁（同一時間的另一筆）紀錄 |
| `err TypeError@…`、`stop init_exception` | 是初始化例外，不是生命週期；依錯誤類型與階段追查 |
| 沒有任何離頁事件、停在某個 `phase` | 卡在該等待（例如 `wait_ref` 逾時應會有 `ref_fail`） |
| 完全沒有新紀錄 | 也可能是參數沒有接到、執行舊版或初始化更早失敗，**不能據此斷言頁面沒有重新載入** |

## 8. 新驗收（同一腳本；基準 16:26–16:31、候選版 16:23–16:26 台北，最終套件另重跑）

`scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-android-lifecycle-resume-fix.js`。分類依基準實測：基準失敗＝N，基準通過＝G。

| 案例 | 內容 | 類 | 基準 | 候選 |
|---|---|---|---|---|
| L1 | 全新文件、購物車空 → 清單置頂、計 1 次 | G | ✅ | ✅ |
| L2 | 全新文件、已有 4 份（登記 7）→ 購物車、維持 4 份、無加減購事件 | G | ✅ | ✅ |
| L3a／L3b | 首屏等待中 pagehide→pageshow → 清單／購物車 4 份，attempt 1 個，網址已整理 | N | ❌ | ✅ |
| L3c | SDK 等待中 pagehide→pageshow（匿名）→ 購物車、網址整理 | N | ❌ | ✅ |
| L3d | 商品對照等待中 pagehide→pageshow → 購物車、開 1 次 | N | ❌ | ✅ |
| L3e | 只有 pagehide、文件仍可見（Android 類型）→ 購物車 | N | ❌ | ✅ |
| L5a／L5b | beforeunload 後文件仍存在 → 不永久誤判，開清單 | N | ❌ | ✅ |
| L6a | 實際導向其他文件後舊請求完成 → 不開、不寫 shown、不計數 | G | ✅ | ✅ |
| L6b | 已隱藏並 pagehide、沒有恢復 → 不開、不記錄 | G | ✅ | ✅ |
| L7 | 已顯示後多次恢復 → 不重開、不重複計數、紀錄不變 | G | ✅ | ✅ |
| L8a／L8b | 取消後恢復 → 不復活、紀錄 cancelled | G | ✅ | ✅ |
| L9a～L9d | 離頁等待中 A→B／登出／A→B→A／clear 後恢復 → 失效、不計數 | G | ✅ | ✅ |
| L10 | 多個生命週期事件接連 → 只接續 1 次、attempt 1、計 1；之後不重開 | N | ❌ | ✅ |
| L11／L11b | 同一分頁較新的通知改寫紀錄 → 恢復後不開、不覆寫、不計數 | G | ✅ | ✅ |
| L12a／L12b | 等待中加入 4 份／移除 → 依最新購物車開購物車／清單 | N | ❌ | ✅ |
| L13 | 初始化例外 → 原因碼＋「重新開啟」、承接同一 attempt、計 1 | N | ❌ | ✅ |
| L14 | 外層通知＋登入回呼在生命週期後開 1 次；同一回呼在逾時／原生／備援重送不重開、attempt 不變 | N | ❌ | ✅ |
| L15 | 舊紀錄「無法確認」提示在 pagehide→pageshow 後仍可操作，重新開啟計 1 | N | ❌ | ✅ |
| L16 | 生命週期事件後：手動清單、查看購物車、商品詳情正常 | G | ✅ | ✅ |
| L17 | 診斷含版本／平台／環境／生命週期／停止原因，且不含敏感資料 | N | ❌ | ✅ |
| BZ | 前台沒有 JavaScript 錯誤（含未處理 rejection） | N＊ | ❌ | ✅ |
| Z1 | 真實 LINE／LINE Pay／Sandbox 0 次 | G | ✅ | ✅ |
| **合計** | 30 項 | | **15／15** | **30／0** |

＊BZ 原預定為 G；基準實測只因 L13 的未處理 Promise rejection 失敗，依實測改列 N。

替身與範圍：生命週期事件以 `PageTransitionEvent`／`Event` 在頁面上派送；頁面可見狀態以覆寫 `document.visibilityState` 表示；首屏與商品對照 API 以路由暫停後放行；LINE SDK 替身（不導向，可暫停 `liff.init`）；Web Crypto 沿用前輪模式；L13 只在該案例讓 `document.getElementById('restockNotice')` 第一次呼叫拋出 `TypeError`（DOM 邊界）。**未替換**存續判斷、通知初始化、分流、取消、開啟紀錄等待測函式；購物車變動用頁面既有函式。時鐘：伺服器、資料庫、瀏覽器同一測試時鐘，固定台北 D 11:00。完整初始化時序：L3a／L3b（首屏）、L3c（SDK）、L3d（API）都是在實際等待邊界派送事件後讓原流程自行完成，不是直接改 `_pageLeaving` 呼叫單一函式。

## 9. 回歸

候選版 16:32–17:05、基準 17:05–17:36（台北，同一腳本依序執行）。**9 支逐項結果兩版完全相同**（每一項名稱與通過／失敗一致）：

| 腳本 | 基準 | 候選 |
|---|---|---|
| 回呼識別（上一輪）`restock-callback-identity-timeout-fallback-dedupe-fix` | 37／0 | 37／0 |
| 通知購物車分流 `restock-notice-cart-routing-reopen-fix` | 44／0 | 44／0 |
| 會員同步失效 `restock-member-change-sync-invalidation-fix` | 17／0 | 17／0 |
| 商品數量同步與通知接續 `detail-cart-qty-sync-restock-liff-resume-fix` | 41／0 | 41／0 |
| 回呼摘要與取消保護 `restock-callback-digest-intent-lifecycle-fix` | 17／0 | 17／0 |
| 重新整理／返回／登入接續 attempt `restock-reopen-login-attempt-fix` | 11／0 | 11／0 |
| 編輯目標保留與回呼去重 `detail-edit-target-preserve-restock-callback-dedupe-fix` | 29／0 | 29／0 |
| 日期與通知意圖 `restock-date-intent-lifecycle-fix` | 27／0 | 27／0 |
| 通知入口與事件 `restock-entry-card-detail-ui-fix` | 34／0 | 34／0 |
| **合計** | **257／0** | **257／0** |

既有斷言：**未調整任何一項**。未擴大成無關的全面回歸。

## 10. 升級→回退→再升級（同一資料庫、同一瀏覽器來源、同一分頁，真實停機／啟動）

`scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-android-lifecycle-resume-upgrade-rollback.js`：6／0。

| 步驟 | 結果 |
|---|---|
| U0 基準 | 首屏等待中 pagehide→pageshow → 停在 pending、不開（缺口重現）；一般開啟開購物車計 1；重新整理不重開 |
| U1 升級 | 基準留下的開啟／診斷紀錄存在時載入不出錯、不自動開啟；生命週期後接續開購物車（4 份）計 1；重新整理不重開；資料表結構、補貨登記、購物車與保存格式不變；未新增儲存鍵；檢視頁同時顯示舊版（無標記）與新版紀錄 |
| U2 回退 | 候選版開啟紀錄與診斷（含新欄位）在基準可讀、不出錯；生命週期缺口恢復；一般開啟正常、購物車不變 |
| U3 再升級 | 讀取基準紀錄不出錯；生命週期後接續開購物車計 1；重新整理不重開；登記與購物車不變 |
| UZ／UX | 各版本無 JavaScript 錯誤；真實 LINE 0 次 |

每一步的資料庫差異只有本腳本刻意產生的 `restock_notify_clicks`（基準快照取在基準再啟動一次之後，排除伺服器啟動時既有的 `orders` 整理）。訂單、付款、補貨登記、通知資料不遺失、不重複；購物車 4 份不變成 7／8。

回退限制：回退後生命週期缺口恢復（見 OPS_ROLLBACK_GUIDE 第 5 節）；本版診斷新欄位在上一版不顯示。

## 11. 修改檔案

| 檔案 | 說明 |
|---|---|
| `public/line-order.html` | 唯一產品變更（約 230 行增刪，集中在生命週期、通知初始化、診斷三處） |
| `scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-android-lifecycle-resume-fix.js` | 新驗收（30 項） |
| `scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-android-lifecycle-resume-upgrade-rollback.js` | 升級回退（6 項） |
| `docs/R54_4_MBV2_HF1_C6_2_RESTOCK_ANDROID_LIFECYCLE_RESUME_FIX/` | 本報告、測試結果、檔案清單、營運指引 |

後端、資料表、API、購物車保存格式、開啟去重紀錄格式、`cf` 回呼識別、會員同步、取餐方式與日期處理：**未變更**。不產生額外加減購、結帳、送單或付款事件（L2、L14 與回歸檢查）。

## 12. 手機驗收步驟（部署測試環境後）

先在每支手機開 `…?store_id=<店別>&restock_diag=1` 確認最新紀錄顯示 `版本 R54.4-C6.2-ALR1`。

**Android（主要）與 iPhone（對照）都做**，同一位會員、同一則通知（登記 7 份）：

1. 購物車沒有該商品 → 點通知 → 開「我的補貨登記」且該商品置頂。
2. 加入 4 份 → 關閉 → 再次點通知 → 直接開購物車，顯示「本次通知商品已在購物車」，**維持 4 份**（不補成 7）。
3. 移除該商品 → 再次點通知 → 回到「我的補貨登記」。
4. 每一步後開 `restock_diag=1`，複製診斷碼。Android 請特別記錄：「離頁」「停止」「錯誤」與「生命週期」四項。
5. 額外：點通知後立刻把 LINE 切到背景再切回、或按返回再前進，確認不會重複開啟或重複計數。

若 Android 仍異常，回報整段診斷碼即可依第 7 節判斷原因。

## 13. 未執行與限制

- 未做：Android／iPhone 真機、真實 LINE SDK 與 LINE 內建瀏覽器、真實 LINE 登入與通知、LINE Pay／Sandbox、正式資料、部署、C6.3。
- 本機 Chrome 不會自然產生「事件後文件仍存在」的 Android 行為，所以以派送事件模擬；這證明程式在這些事件下的行為，**不證明** Android 當時確實收到這些事件。
- 往返快取（bfcache）的真實凍結／恢復沒有在瀏覽器中自動化（Playwright 環境預設不使用）；以 `persisted` 事件與不可見狀態模擬。
- 已知取捨：`beforeunload` 後 4 秒文件仍可見且仍執行才判定沒有離開——若真正的導向超過 4 秒才換頁，舊頁可能先開出畫面並記錄一次顯示（畫面確實顯示過）。凍結期間在其他頁面把會員換成 B 再換回**完全相同**的 A 憑證，恢復時無法察覺（重新登入會取得新憑證，可以察覺）。

## 14. 最終套件

| 項目 | 值 |
|---|---|
| ZIP | `P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_RESTOCK_ANDROID_LIFECYCLE_RESUME_FIX_APP_ROOT.zip` |
| SHA-256／大小／檔案數／ZIP 項目數 | 見交付版 FINAL_REPORT.md（套件不能包含自身雜湊） |
| Manifest | 1,505 筆＋3 份自我參照（本報告、測試結果、檔案清單） |
