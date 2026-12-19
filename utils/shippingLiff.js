// utils/shippingLiff.js — R54.4 冷藏宅配專用 LIFF ID 決策（唯一來源）
//
// 冷藏宅配頁（line-shipping.html）與一般點餐（line-order.html）在同一個 LINE Login Channel 下各有自己的 LIFF App；
// 會員身分共用，但 liff.init() 必須使用「Endpoint 涵蓋目前頁面」的那個 LIFF ID（LINE 官方 liff.init 文件）。
//
// 決策規則（後端公開設定、購物車找回連結、前台初始化共用同一規則）：
//   1. line_shipping_liff_id 有值且可用 → 使用它（source='shipping'）
//   2. line_shipping_liff_id 有值但不可用（含網址、空白、斜線等 LIFF ID 不可能有的字元）→ 不使用任何 LIFF（source='shipping_invalid'），
//      明確回報，不暗中換成一般點餐 LIFF，避免店家以為專用設定已生效。
//   3. 未設定 → 相容回退一般點餐 line_member_liff_id（source='member_fallback'）。注意：回退的 LIFF 若 Endpoint 不涵蓋
//      line-shipping.html，在 LINE App 內初始化仍可能失敗——這是 LINE 平台規則，程式無法保證回退一定可登入。
//   4. 都沒有 → source='none'。
//
// 可用性檢查刻意寬鬆（只排除 LIFF ID 不可能出現的字元），完整格式（{channelId}-{id}）與 Channel 一致性由後台儲存時嚴格驗證
// （routes/settings.js），避免既有資料因格式微差在前台突然失效。
'use strict';

const USABLE_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
// LINE LIFF ID：{LINE Login Channel ID}-{識別碼}；與 routes/line-integration.js 既有格式檢查同一規則。
const STRICT_RE = /^(\d{7,})-[A-Za-z0-9]{8,}$/;

function _str(v) { return v === undefined || v === null ? '' : String(v).trim(); }

function isUsableLiffId(v) { return USABLE_RE.test(_str(v)); }

function checkStrictLiffId(v, loginChannelId) {
  const id = _str(v);
  if (!id) return { ok: true, empty: true };
  if (/^https?:\/\//i.test(id) || id.includes('/')) return { ok: false, code: 'LIFF_ID_IS_URL', message: '請只填 LIFF ID（例如 1234567890-AbCdEfGh），不要貼上完整網址' };
  const m = STRICT_RE.exec(id);
  if (!m) return { ok: false, code: 'LIFF_ID_FORMAT', message: 'LIFF ID 格式錯誤（應為「Channel ID-識別碼」，例如 1234567890-AbCdEfGh）' };
  const ch = _str(loginChannelId);
  if (ch && m[1] !== ch) return { ok: false, code: 'LIFF_CHANNEL_MISMATCH', message: `LIFF ID 開頭（${m[1]}）與 LINE Login Channel ID（${ch}）不同；冷藏宅配 LIFF 必須建立在同一個 LINE Login Channel 下` };
  return { ok: true };
}

// getter(key) → 該店設定值（字串）。回傳 { liff_id, source, status, shipping_raw_set }
function resolveShippingLiff(getter) {
  const ship = _str(getter('line_shipping_liff_id'));
  const member = _str(getter('line_member_liff_id'));
  if (ship) {
    if (isUsableLiffId(ship)) return { liff_id: ship, source: 'shipping', status: 'configured' };
    return { liff_id: '', source: 'shipping_invalid', status: 'invalid' };
  }
  // 既有行為：一般點餐 ID 原樣沿用（本輪不改一般點餐 ID 的讀取與驗證）
  if (member) return { liff_id: member, source: 'member_fallback', status: 'not_set' };
  return { liff_id: '', source: 'none', status: 'not_set' };
}

module.exports = { resolveShippingLiff, isUsableLiffId, checkStrictLiffId, STRICT_RE };
