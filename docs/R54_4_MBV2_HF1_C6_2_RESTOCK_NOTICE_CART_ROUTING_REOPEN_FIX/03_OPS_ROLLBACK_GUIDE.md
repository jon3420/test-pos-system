# R54.4／MBV2-HF1-C6.2 補貨通知依購物車狀態分流與再次開啟補修 — 營運部署／回退指引

版本識別：`R54_4_MBV2_HF1_C6_2_RESTOCK_NOTICE_CART_ROUTING_REOPEN_FIX`
基準：`P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_RESTOCK_MEMBER_CHANGE_SYNC_INVALIDATION_FIX_APP_ROOT.zip`（SHA-256 `ead2398d…2295ff960`）

> 本輪停在交付審核，**尚未部署、尚未真機驗收**。

## 1. 變更範圍

| 類型 | 檔案 |
|---|---|
| 產品（前台） | `public/line-order.html`：補貨通知目的畫面依「本次通知商品」是否在購物車分流（購物車摘要／我的補貨登記）；購物車「本次通知商品已在購物車」提示；外層通知參數＋LIFF 登入回呼頁以回呼識別區分「新的明確點擊」與「同一次的延續」；等待期間顧客自行開購物車或商品詳情後改顯示入口 |
| 測試（新增） | `scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-notice-cart-routing-reopen-fix.js`、`…-upgrade-rollback.js` |
| 文件 | `docs/R54_4_MBV2_HF1_C6_2_RESTOCK_NOTICE_CART_ROUTING_REOPEN_FIX/` |

- 後端、資料表、環境變數、店家設定、購物車保存格式、瀏覽器儲存鍵：**皆未變更**（升級回退實測：未新增任何 localStorage／sessionStorage 鍵）。
- 既有開啟去重紀錄（`restock_link_opened_<店別>`，分頁 sessionStorage）格式不變；外層登入回呼頁現在也會寫入既有的 `cb` 欄位（單向摘要，前 32 個十六進位字元），基準版本讀得到也會忽略此欄位。

## 2. 部署

1. 備份正式資料庫（依既有 SOP；本輪不改資料）。
2. 以完整 APP_ROOT ZIP 取代程式目錄（保留 `.env`、資料庫、`uploads/`）。
3. `npm ci`（依賴未變更）。
4. 重新啟動；確認 `GET /api/health` 與點餐頁正常。
5. 依 FINAL_REPORT 第 9 節做手機 LINE 驗收。

## 3. 回退

以基準 ZIP 取代程式目錄並重新啟動；不需資料庫還原、不需清除顧客瀏覽器資料。

實測（同一資料庫、同一瀏覽器來源、同一分頁：基準 → 候選版 → 回退 → 再升級）：結構不變；訂單、補貨登記資料不變（只多實際開啟產生的 `restock_notify_clicks`）；購物車內容與保存格式不變；候選版留下的開啟紀錄在基準可讀、重新整理不重開。

### 回退後恢復的限制

- 點通知又一律開「我的補貨登記」（購物車已有該商品也不開購物車）。
- 同一分頁 30 分鐘內第二次點同一則通知、且 LINE 以「外層通知參數＋登入回呼（code／liffClientId）」送達時，又會被前一次的「已顯示」紀錄擋住，畫面不開任何視窗、不計開啟（實測 U2 重現）。
- 等待期間顧客自行開關購物車或商品詳情後，晚到的回應又會自動開清單。

## 4. 部署後觀察

- `restock_notify_clicks`：清單或購物車**實際顯示**後才增加；同一次開啟的重新整理、同一回呼重送、返回不增加；新的明確點擊各計一次。
- 前台事件：由通知開啟購物車只送一次 `view_cart`（既有規則）與 `fulfillment_method_view`；不送 `add_to_cart`／`remove_from_cart`／`checkout_click`。
- 手機診斷：同一支手機在 LINE 開 `https://liff.line.me/<LIFF ID>?store_id=<店別>&restock_diag=1` 並複製診斷碼。本輪新增階段：
  - `dest_cart`／`dest_list`：目的畫面判斷結果；`cart_open`／`cart_attach`、`cart_shown`：購物車實際顯示。
  - `reopen_new_click`：外層登入回呼頁判定為新的明確點擊。
  - `user_acted`：等待期間顧客自行開購物車／詳情，改顯示入口；`entry_dest_cart`／`entry_dest_list`：按入口當下的目的地。
  - 若仍出現 `entry_outer` ＋ `already_opened`，請一併回傳診斷碼中的 `flags`（只列參數名稱，不含值）。
