// utils/preorderCutoff.js — R54.4／MBV2-HF1-C6.2 PREORDER_CUTOFF：依「取餐日期」決定最晚下單時間（外帶／外送各自設定）
//
// 單一共用判斷（後端唯一來源）：GET /shop、GET /menu、GET /timeslots、GET /validate-cart、POST /（送單前與交易內重驗）、
// 補貨通知的可訂判斷（evaluateProductOrderability → validateOrderConditions）都經過這裡；前台只讀取後端算好的截止時刻，
// 不另外推算規則。
//
// 設定（settings key-value；未設定＝關閉，既有店家升級後行為不變）：
//   <mode>_preorder_cutoff_enabled      '1' 啟用；其他值（含未設定）＝關閉
//   <mode>_preorder_cutoff_days_before  取餐日前幾個「日曆日」截止，整數 0～60（0＝取餐當日）
//   <mode>_preorder_cutoff_time         截止時間 HH:mm（00:00～23:59）
//   mode：takeout（外帶）／delivery（外送）。宅配、快閃不使用本規則。
//
// 語意：截止時刻＝（取餐日 − N 個日曆日）的 HH:mm（Asia/Taipei，固定 UTC+8，無日光節約）。
//       到達截止時刻即停止接受新訂單：now < 截止時刻 → 可訂；now >= 截止時刻 → 不可訂（22:00 截止：21:59:59 可、22:00:00 起不可）。
//       計算只用 epoch 毫秒與 Date.UTC，不使用伺服器本地時區。
'use strict';

const MODES = ['takeout', 'delivery'];
const DAYS_MIN = 0;
const DAYS_MAX = 60;
const TZ_OFFSET_MS = 8 * 3600 * 1000; // Asia/Taipei 固定 +08:00
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function keysFor(mode) {
  return {
    enabled: `${mode}_preorder_cutoff_enabled`,
    days: `${mode}_preorder_cutoff_days_before`,
    time: `${mode}_preorder_cutoff_time`,
  };
}
const ALL_KEYS = MODES.flatMap((m) => Object.values(keysFor(m)));

// 設定值驗證（後台 PUT 與執行時讀取共用）。回傳 { ok, value, message }。
function validateEnabled(raw) {
  if (raw === true || raw === 1 || raw === '1') return { ok: true, value: '1' };
  if (raw === false || raw === 0 || raw === '0') return { ok: true, value: '0' };
  return { ok: false, message: '預訂截止規則開關只接受 0／1' };
}
function validateDays(raw) {
  const s = typeof raw === 'number' ? String(raw) : (typeof raw === 'string' ? raw.trim() : null);
  if (s === null || !/^\d{1,2}$/.test(s)) return { ok: false, message: `截止天數必須是 ${DAYS_MIN}～${DAYS_MAX} 的整數` };
  const n = Number(s);
  if (n < DAYS_MIN || n > DAYS_MAX) return { ok: false, message: `截止天數必須是 ${DAYS_MIN}～${DAYS_MAX} 的整數` };
  return { ok: true, value: String(n) };
}
function validateTime(raw) {
  const s = typeof raw === 'string' ? raw.trim() : null;
  if (!s || !TIME_RE.test(s)) return { ok: false, message: '截止時間格式必須是 HH:mm（00:00～23:59）' };
  return { ok: true, value: s };
}

// PUT /api/settings 用：只檢查本次送出的 key；啟用時與既有值合併後必須完整有效。
// 回傳 { ok, normalized:{key:value}, message }。不合法 → 呼叫端回 400 且不寫入任何設定。
function validateSettingsPatch(body, existing) {
  const normalized = {};
  for (const mode of MODES) {
    const K = keysFor(mode);
    const touched = [K.enabled, K.days, K.time].some((k) => Object.prototype.hasOwnProperty.call(body, k));
    if (!touched) continue;
    const label = mode === 'delivery' ? '外送' : '外帶';
    if (Object.prototype.hasOwnProperty.call(body, K.enabled)) {
      const v = validateEnabled(body[K.enabled]); if (!v.ok) return { ok: false, message: `${label}${v.message}` };
      normalized[K.enabled] = v.value;
    }
    if (Object.prototype.hasOwnProperty.call(body, K.days)) {
      const v = validateDays(body[K.days]); if (!v.ok) return { ok: false, message: `${label}${v.message}` };
      normalized[K.days] = v.value;
    }
    if (Object.prototype.hasOwnProperty.call(body, K.time)) {
      const v = validateTime(body[K.time]); if (!v.ok) return { ok: false, message: `${label}${v.message}` };
      normalized[K.time] = v.value;
    }
    const merged = { ...(existing || {}), ...normalized };
    if (merged[K.enabled] === '1') {
      if (!validateDays(merged[K.days]).ok || !validateTime(merged[K.time]).ok) {
        return { ok: false, message: `${label}預訂截止規則啟用時，必須同時設定截止天數（${DAYS_MIN}～${DAYS_MAX}）與截止時間（HH:mm）` };
      }
    }
  }
  return { ok: true, normalized };
}

// 執行時讀取。getSetting(key, def) 由呼叫端提供（避免本模組依賴資料庫）。
// 回傳 { mode, enabled, valid, days_before, time }：
//   enabled=false → 規則不套用（與升級前相同）
//   enabled=true 且 valid=false → 設定值不完整（例如以舊備份直接匯入不合法值）：規則不套用，後台與 /shop 顯示 config_invalid 供店家修正
function readRule(getSetting, mode) {
  const K = keysFor(mode);
  const enabledRaw = getSetting(K.enabled, '');
  const enabled = enabledRaw === '1';
  const d = validateDays(getSetting(K.days, ''));
  const t = validateTime(getSetting(K.time, ''));
  const valid = enabled && d.ok && t.ok;
  return { mode, enabled, valid, days_before: d.ok ? Number(d.value) : null, time: t.ok ? t.value : null };
}

// 取餐日 dateStr（YYYY-MM-DD）的截止時刻（epoch 毫秒）。不使用伺服器時區。
function deadlineMs(dateStr, daysBefore, hhmm) {
  const m = DATE_RE.exec(String(dateStr || ''));
  const t = TIME_RE.exec(String(hhmm || ''));
  if (!m || !t) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const utc = Date.UTC(y, mo - 1, d - Number(daysBefore || 0), Number(t[1]), Number(t[2]), 0, 0);
  if (!Number.isFinite(utc)) return null;
  return utc - TZ_OFFSET_MS;
}
// epoch 毫秒 → 台北牆上時間 { date:'YYYY-MM-DD', time:'HH:mm', md:'M/D' }
function taipeiParts(ms) {
  const x = new Date(ms + TZ_OFFSET_MS);
  const y = x.getUTCFullYear(), mo = x.getUTCMonth() + 1, d = x.getUTCDate();
  const p2 = (n) => String(n).padStart(2, '0');
  return { date: `${y}-${p2(mo)}-${p2(d)}`, time: `${p2(x.getUTCHours())}:${p2(x.getUTCMinutes())}`, md: `${mo}/${d}` };
}
function deadlineLabel(ms) { const p = taipeiParts(ms); return `${p.md} ${p.time}`; }
function pickupLabel(dateStr) { const m = DATE_RE.exec(String(dateStr || '')); return m ? `${Number(m[2])}/${Number(m[3])}` : String(dateStr || ''); }

// 單一判斷：rule＋取餐日＋目前時刻（epoch 毫秒）→ 是否仍可下新訂單。
// 回傳 { applies, ok, reason, message, deadline_ms, deadline_iso, deadline_label }
//   applies=false：規則未啟用或設定不完整 → 不限制（ok=true）
function evaluate(rule, dateStr, nowMs) {
  if (!rule || !rule.enabled || !rule.valid) return { applies: false, ok: true, reason: null, config_invalid: !!(rule && rule.enabled && !rule.valid) };
  const dl = deadlineMs(dateStr, rule.days_before, rule.time);
  if (dl == null) return { applies: false, ok: true, reason: null };
  const label = deadlineLabel(dl);
  const modeLabel = rule.mode === 'delivery' ? '外送' : '外帶';
  const base = { applies: true, deadline_ms: dl, deadline_iso: new Date(dl).toISOString(), deadline_label: label, days_before: rule.days_before, time: rule.time };
  if (nowMs < dl) return { ...base, ok: true, reason: null };
  return {
    ...base, ok: false, reason: 'preorder_cutoff_passed',
    message: `${pickupLabel(dateStr)} ${modeLabel}已於 ${label} 截止接受訂單，請改選其他日期`,
  };
}

module.exports = {
  MODES, DAYS_MIN, DAYS_MAX, ALL_KEYS, keysFor,
  validateEnabled, validateDays, validateTime, validateSettingsPatch,
  readRule, deadlineMs, deadlineLabel, taipeiParts, evaluate,
};
