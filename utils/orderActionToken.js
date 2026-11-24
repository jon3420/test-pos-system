// utils/orderActionToken.js — R54.4／MBV2-HF1-C6.2 付款返回／付款恢復：一般 LINE 與宅配訂單的「本人訂單操作憑證」
//
// 背景（稽核結果）
//   - 訂單唯一識別（orders.uuid，對外稱 order_ref）不是秘密：查詢訂單（電話後三碼＋今日）、宅配單號查詢等
//     既有公開查詢都會回傳 order_ref。若只憑 order_ref 就能對舊訂單重新發起付款，等於任何查得到訂單的人
//     都能操作他人的付款。
//   - 本模組提供「只有下單者持有」的操作憑證：以伺服器 JWT_SECRET 對「店別＋訂單 uuid」做 HMAC。
//     只在兩個地方發出：建立訂單的回應（下單者本人）、LINE Pay 付款返回導向——且只限以付款嘗試識別（attempt_uuid，
//     只存在於本人發起付款時交給金流的 confirmUrl）定位的返回；舊流程（以公開單號定位）的返回不發憑證。
//     不存資料庫（無資料表變更），不含個資，不能由 order_ref 推得。
//   - 另接受「已驗證的 LINE 會員 session，且與訂單保存的 line_user_id 相同」作為本人證明（沿用既有 member_session）。
//   - 匿名顧客：在下單的同一裝置保存憑證即可繼續操作，不強迫註冊會員。
'use strict';
const crypto = require('crypto');
const { verifyMemberSession } = require('./lineMemberSession');

const SECRET = process.env.JWT_SECRET || 'pos-saas-secret-2024';
const PREFIX = 'oa1.';
// R54.4／MBV2-HF1-C6.2 PAYMENT_AUTH_CONVERSION_ASYNC_SCOPE_FIX：
//   移除上一輪的「建立訂單 30 分鐘內免本人驗證」寬限。訂單建立時間、uuid、單號、網址參數都不是下單者證明；
//   第一次付款、繼續付款、重新付款一律需要（1）綁定店別＋訂單的有效操作憑證，或（2）後端驗證、且與訂單下單會員相同的 LINE 會員 session。
//   沒有憑證的匿名舊訂單 → 拒絕，由前端顯示店家協助說明（不以任何免驗條件補回相容性）。

function b64url(buf) { return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function issue(storeId, orderUuid) {
  if (!storeId || !orderUuid) return null;
  const mac = crypto.createHmac('sha256', SECRET).update(`order-action:v1|${String(storeId)}|${String(orderUuid)}`).digest();
  return PREFIX + b64url(mac);
}
function verify(storeId, orderUuid, token) {
  try {
    if (typeof token !== 'string' || !token.startsWith(PREFIX) || token.length > 80) return false;
    const want = issue(storeId, orderUuid);
    if (!want) return false;
    const a = Buffer.from(token); const b = Buffer.from(want);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch { return false; }
}
// 回傳 { ok, basis }：basis = 'token'｜'member'；ok=false 時 basis=null，reason 說明缺少何種證明（不含秘密）
// 第四個參數保留相容（上一輪呼叫端傳 { allowCheckoutGrace }），但已不再有任何作用。
function authorize(order, storeId, body, _ignoredOpts) {
  const b = body || {};
  if (!order) return { ok: false, basis: null };
  if (verify(storeId, order.uuid, b.action_token)) return { ok: true, basis: 'token' };
  if (b.member_session && order.line_user_id) {
    const uid = verifyMemberSession(String(b.member_session), storeId);
    if (uid && String(uid) === String(order.line_user_id)) return { ok: true, basis: 'member' };
  }
  void _ignoredOpts;
  const hadToken = typeof b.action_token === 'string' && b.action_token.length > 0;
  const hadMember = typeof b.member_session === 'string' && b.member_session.length > 0;
  return { ok: false, basis: null, reason: hadToken ? 'token_invalid' : (hadMember ? 'member_mismatch' : 'no_proof') };
}

module.exports = { issue, verify, authorize };
