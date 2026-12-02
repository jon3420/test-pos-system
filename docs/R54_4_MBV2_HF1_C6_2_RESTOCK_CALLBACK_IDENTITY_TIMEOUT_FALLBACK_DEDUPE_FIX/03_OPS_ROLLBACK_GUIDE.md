# R54.4／MBV2-HF1-C6.2 補貨通知回呼識別逾時與備援摘要去重補修 — 營運部署／回退指引

版本識別：`R54_4_MBV2_HF1_C6_2_RESTOCK_CALLBACK_IDENTITY_TIMEOUT_FALLBACK_DEDUPE_FIX`
基準：`P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_RESTOCK_NOTICE_CART_ROUTING_REOPEN_FIX_APP_ROOT.zip`（SHA-256 `a6ca1bcf…cbf151d870`）

> 本輪停在交付審核，**尚未部署、尚未真機驗收**。

## 1. 變更範圍

| 類型 | 檔案 |
|---|---|
| 產品（前台） | `public/line-order.html`：登入回呼識別改以同步、確定性的 FNV 識別（與既有「f2:」同算法同輸入）判斷同一／不同回呼；無法確認時改顯示「重新開啟」提示；原生摘要只在比對上一版只有 v2 的紀錄時才等待 |
| 測試（新增） | `scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-callback-identity-timeout-fallback-dedupe-fix.js`、`…-upgrade-rollback.js` |
| 文件 | `docs/R54_4_MBV2_HF1_C6_2_RESTOCK_CALLBACK_IDENTITY_TIMEOUT_FALLBACK_DEDUPE_FIX/` |

後端、資料表、環境變數、店家設定、購物車保存格式：**未變更**。瀏覽器儲存鍵：**未新增**（升級回退實測）。

### 唯一的格式變動：既有開啟紀錄新增欄位 `cf`

- 位置：既有鍵 `restock_link_opened_<店別>`（分頁 sessionStorage，30 分鐘內有效、分頁關閉即清除）。
- 寫入：本版每次寫入開啟紀錄時寫 `cf`——登入回呼頁為 `f2:`＋16 個十六進位字元（單向摘要，輸入 liffClientId｜state｜code）；該次開啟不是從登入回呼開始時為 `-`。不含 code、state、權杖或會員憑證。
- 讀取：有 `cf` → 以 `cf` 判斷同一／不同；沒有 `cf`（上一版或更早的紀錄）→ `cb` 為 `f2:` 直接比對；`cb` 為 `v2:` → 等原生摘要最多 1.5 秒比對；仍無法比對或沒有任何識別 → 「無法確認」。
- 既有 `cb` 照舊寫入（原生摘要已完成時為 v2，否則 f2），回退後的上一版仍以 `cb` 去重。
- 回退：上一版讀紀錄時忽略 `cf`，行為回到上一版。

## 2. 部署

1. 備份正式資料庫（本輪不改資料）。
2. 以完整 APP_ROOT ZIP 取代程式目錄（保留 `.env`、資料庫、`uploads/`）。
3. `npm ci`（依賴未變更），重新啟動，確認 `GET /api/health` 與點餐頁正常。
4. 依 FINAL_REPORT「手機驗收」步驟測試。

## 3. 回退

以基準 ZIP 取代程式目錄並重新啟動；不需資料庫還原、不需清除顧客瀏覽器資料。

回退後恢復的限制（實測 U2）：同一個登入回呼重送時，若該次 Web Crypto 失敗（備援）或超過 1.5 秒，又會被當成新的點擊：重開購物車／清單、新 attempt、再記一次通知開啟。原生摘要正常時仍正確去重。

## 4. 升級當下（30 分鐘內、同一分頁）的過渡行為

- 上一版留下、**沒有任何回呼識別**的紀錄（例如上一版遇到逾時後寫入的紀錄、只有 k／at 的舊紀錄）：同一則通知的任何登入回呼都「無法確認」，顯示「這則補貨通知可能剛才已開啟過，暫時無法確認。［重新開啟］」。顧客按一次「重新開啟」後即改用本版紀錄，之後正常判斷。
- 上一版留下只有 `v2:` 的紀錄：原生摘要正常 → 正確判斷；原生摘要失敗或逾時 → 同上「無法確認」提示，原生摘要晚到後自動處理（同一回呼 → 收起提示；不同 → 開啟）。

## 5. 部署後觀察

- `restock_notify_clicks`：同一回呼重送不應再增加；不同回呼各增加一次；按「重新開啟」增加一次（連按只算一次）。
- 手機診斷（`https://liff.line.me/<LIFF ID>?store_id=<店別>&restock_diag=1`）新增原因碼：`cbcmp_same`／`cbcmp_diff`／`cbcmp_unknown`、`id_unknown`、`id_retry`、`id_retry_new`、`id_late_same`、`id_late_diff`、`id_late_unknown`、`id_unknown_dismissed`、`id_unknown_invalidated`；`cbid_` 只記識別種類。
