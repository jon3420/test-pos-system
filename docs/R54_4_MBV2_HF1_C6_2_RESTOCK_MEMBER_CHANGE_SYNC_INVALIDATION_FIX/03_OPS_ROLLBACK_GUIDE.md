# R54.4／MBV2-HF1-C6.2 補貨通知會員變動同步失效補修 — 營運部署／回退指引

版本識別：`R54_4_MBV2_HF1_C6_2_RESTOCK_MEMBER_CHANGE_SYNC_INVALIDATION_FIX`
基準：`P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_RESTOCK_CALLBACK_DIGEST_INTENT_LIFECYCLE_FIX_APP_ROOT.zip`（SHA-256 `cd1450e9…a6a2eb6c`）

> 本輪停在交付審核，**尚未部署、尚未真機驗收**。

## 1. 變更範圍

| 類型 | 檔案 |
|---|---|
| 產品（前台） | `public/line-order.html`：會員版本觀察點新增同步監聽清單；跨分頁 `clear` 事件逐筆處理；補貨通知開啟意圖改由同步監聽判定失效（輪詢保留為補強） |
| 測試（新增） | `scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-member-change-sync-invalidation-fix.js`、`…-upgrade-rollback.js` |
| 文件 | `docs/R54_4_MBV2_HF1_C6_2_RESTOCK_MEMBER_CHANGE_SYNC_INVALIDATION_FIX/` |

- 後端、詳情元件、資料表、環境變數、店家設定、購物車保存格式、瀏覽器儲存鍵與格式：**皆未變更**。
- 會員版本 `_c62MemEpoch` 的語意不變（`member_session` 改變才 +1；同一 member_session 重存不變）。唯一行為差異：其他分頁執行 `localStorage.clear()` 時，本頁改以「當時已清除」計入（原本讀取目前值，若其他分頁隨即寫回同一會員則不計）。依賴版本的詳情加購、付款與重新查詢因此在這種「清除後立刻寫回」的情況下會視為身分曾變動（更保守）。

## 2. 部署

1. 備份正式資料庫（依既有 SOP；本輪不改資料）。
2. 以完整 APP_ROOT ZIP 取代程式目錄（保留 `.env`、資料庫、`uploads/`）。
3. `npm ci`（依賴未變更）。
4. 重新啟動；確認 `GET /api/health` 與點餐頁正常。
5. 依 FINAL_REPORT 最後一節做手機 LINE 驗收。

## 3. 回退

以基準 ZIP 取代程式目錄並重新啟動；不需資料庫還原、不需清除顧客瀏覽器資料。

實測（同一資料庫、同一瀏覽器來源、同一分頁：基準 → 修正版 → 回退 → 再升級）：結構不變；訂單、付款、補貨登記、通知資料不遺失、不重複；修正版中已失效的那次，回退後重新整理也不會被基準開啟或記錄。

### 回退後恢復的限制

- 補貨通知開啟意圖又只靠每 100ms 輪詢觀察會員：同一頁內兩次輪詢之間完成的 A→B→A、A→登出→A、`clear()`→A、匿名→A→B 觀察不到，舊通知可能仍開清單並記錄（實測 U2 重現）。
- 其他分頁的 `clear()` 事件又改回讀取目前值。

## 4. 部署後觀察

- `restock_notify_clicks` 只在顧客實際看到本人清單時增加。
- 異常時：同一支手機在 LINE 開 `https://liff.line.me/<LIFF ID>?store_id=<店別>&restock_diag=1` 並複製診斷碼。本輪新增階段：`member_first_id`（首次辨識，接續）、`member_changed`（會員改變，本次失效）。
