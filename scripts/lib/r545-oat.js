'use strict';
// scripts/lib/r545-oat.js — R54.4／MBV2-HF1-C6.2 PAYMENT_AUTH_CONVERSION_ASYNC_SCOPE_FIX：既有測試的「本人憑證」輔助
//   新規格：第一次付款、繼續付款、重新付款都必須出示本人證明。既有測試原本只帶 order_uuid（依賴已移除的 30 分鐘免驗），
//   改為帶上與建立訂單回應相同的本人操作憑證（以受測程式自己的 utils/orderActionToken 計算：店別＋訂單 uuid 的 HMAC，
//   與伺服器同一個 JWT_SECRET 設定），模擬正式前端「建立訂單取得憑證 → 發起付款」。這些測試的斷言本身不變。
const path = require('path');
let _mod = null;
function oat(orderUuid, storeId) {
  if (!_mod) {
    const root = process.env.R545_OAT_ROOT || path.resolve(__dirname, '..', '..');
    _mod = require(path.join(root, 'utils', 'orderActionToken.js'));
  }
  return _mod.issue(storeId || 'store_001', String(orderUuid)) || undefined;
}
module.exports = { oat };
