#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-preorder-cutoff.js
// R54.4／MBV2-HF1-C6.2 PREORDER_CUTOFF —— 預訂制收單截止（依取餐日期決定最晚下單時間）驗收。
// 同一份腳本執行「未修改 ALR5」與「候選版」：受測程式＝本腳本所在的程式樹（H.ROOT）。
// 標籤：N＝本輪新增的業務行為（基準預期失敗，以實測決定）｜G＝既有行為保護（兩版都必須通過）｜
//       DG＝診斷／設定異常呈現｜UI＝後台／前台介面存在性｜V＝版本／欄位存在性
// 「新函式不存在」「版本欄位不同」只計入 V／UI，不作為業務缺口證據；業務缺口只看 N 的實際 API／畫面結果。
//
// 安全：暫存 SQLite（os.tmpdir，POS_DB_PATH）、本機埠；LINE Messaging 由 c4-line-mock 程序內攔截（真實呼叫必須 0），
//       LINE Pay 由 c51-linepay-mock 攔截（真實呼叫必須 0），其他外部網路由 hf1c3-net-mock 拒絕。不讀取正式憑證。
// 時間：scripts/lib/pc-test-clock.js（伺服器）＋ 瀏覽器頁面同一位移；會員 session 由同一時鐘的子程序簽發。
'use strict';
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const H = require('./lib/mbv2-harness');
const C45 = require('./lib/c45-common');
let chromium = null; try { ({ chromium } = require('playwright')); } catch {}

const LIB = path.join(__dirname, 'lib');
const PC_CLOCK = path.join(LIB, 'pc-test-clock.js');
const RealDate = Date;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STORE = 'store_001';
const ONLY = process.env.PC_ONLY ? new RegExp(process.env.PC_ONLY) : null;
const OUT = process.env.PC_RESULT_FILE || '';

// ── 時鐘 ───────────────────────────────────────────────────────────────
const CDIR = H.tmpDir('pc-clock');
const CF = path.join(CDIR, 'clock.json');
const at = (iso) => { const t = Date.parse(iso); if (!Number.isFinite(t)) throw new Error('bad iso ' + iso); return t; };
let CLOCK = { offset_ms: 0 };
function writeClock(o) { CLOCK = o; fs.writeFileSync(CF, JSON.stringify(o)); }
async function freeze(iso) { writeClock({ frozen_ms: at(iso) }); await sleep(40); }
async function flow(iso) { writeClock({ offset_ms: at(iso) - RealDate.now() }); await sleep(40); }
const fakeNow = () => (Number.isFinite(CLOCK.frozen_ms) ? CLOCK.frozen_ms : RealDate.now() + (CLOCK.offset_ms || 0));
writeClock({ offset_ms: 0 });

// ── LINE Pay 替身檔案 ───────────────────────────────────────────────────
const LPD = H.tmpDir('pc-lp');
const LP = { ctrl: path.join(LPD, 'ctrl.json'), state: path.join(LPD, 'state.json'), log: path.join(LPD, 'calls.jsonl'), real: path.join(LPD, 'real.txt') };
fs.writeFileSync(LP.ctrl, '{}'); fs.writeFileSync(LP.state, JSON.stringify({ tx: {} })); fs.writeFileSync(LP.log, ''); fs.writeFileSync(LP.real, '');
const lpCalls = () => fs.readFileSync(LP.log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const lpReal = () => fs.readFileSync(LP.real, 'utf8').split('\n').filter(Boolean).length;
const SECRETS = { 'test-channel-pc': 'test-secret-pc' };

// ── 結果 ────────────────────────────────────────────────────────────────
const RESULTS = [];
function rec(id, label, ok, name, detail) {
  RESULTS.push({ id, label, ok: !!ok, name, detail: detail === undefined ? '' : (typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 1500) });
  console.log(`  ${ok ? '✅' : '❌'} [${label}] ${id} ${name}${ok ? '' : '\n       ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 600)}`);
}
async function step(id, label, name, fn) {
  if (ONLY && !ONLY.test(id)) return;
  try { const r = await fn(); if (r && typeof r === 'object' && 'ok' in r) rec(id, label, r.ok, name, r.detail); else rec(id, label, !!r, name, ''); }
  catch (e) { rec(id, label, false, name + '（例外）', String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); }
}

// ── 種子 ────────────────────────────────────────────────────────────────
const P_MAIN = 701, P_SOUP = 702, P_PAUSED = 704, P_PREFULL = 705;
const PRODUCTS = [[P_MAIN, '測試脆豬腰', 0, 'available', { quota: 50, price: 200 }], [P_SOUP, '測試對照湯', 1, 'available', { quota: 50, price: 60 }],
  [P_PAUSED, '測試暫停品', 2, 'paused', { quota: 50 }], [P_PREFULL, '測試預購滿', 3, 'available', { quota: 50 }]];
const seed = (db) => {
  db.run('UPDATE products SET line_preorder_sold=20 WHERE id=? AND store_id=?', [P_PREFULL, STORE]);
  // 主要測試商品的預購額度放大：既有行為保護（G）案例不受「基準版沒有截止、較多訂單成立」影響
  db.run('UPDATE products SET line_preorder_daily=1000, line_quota_daily=1000 WHERE id IN (?,?) AND store_id=?', [P_MAIN, P_SOUP, STORE]);
  db.run("INSERT OR REPLACE INTO payment_gateways (store_id,name,code,is_active,mode,merchant_id,secret_key) VALUES ('store_001','LINE Pay','linepay',1,'test','test-channel-pc','test-secret-pc')");
  db.run("INSERT OR REPLACE INTO settings (store_id,key,value) VALUES ('store_001','line_payment_linepay_enabled','1')");
  db.run("INSERT OR REPLACE INTO settings (store_id,key,value) VALUES ('store_001','line_preorder_days_limit','14')");
  db.run("INSERT OR REPLACE INTO settings (store_id,key,value) VALUES ('store_001','restock_notify_enabled','1')");
  const rr = db.exec("SELECT features FROM licenses WHERE store_id='store_001'");
  if (rr[0] && rr[0].values[0]) { const f = JSON.parse(rr[0].values[0][0] || '{}'); Object.assign(f, { line_order: true, payment_api: true, reports: true }); db.run("UPDATE licenses SET features=? WHERE store_id='store_001'", [JSON.stringify(f)]); }
};
const srvEnv = (tz) => ({
  __nodeArgs: ['-r', PC_CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), '-r', path.join(LIB, 'c51-linepay-mock.js')],
  PC_CLOCK_FILE: CF, TZ: tz || 'Asia/Taipei',
  C51_LINEPAY_CTRL: LP.ctrl, C51_LINEPAY_STATE: LP.state, C51_LINEPAY_LOG: LP.log, C51_LINEPAY_REAL: LP.real, C51_LINEPAY_SECRETS: JSON.stringify(SECRETS),
});
const MSPATH = path.join(H.ROOT, 'utils', 'lineMemberSession.js');
function sess(u) {
  return execFileSync(process.execPath, ['-r', PC_CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`],
    { env: { ...process.env, PC_CLOCK_FILE: CF } }).toString();
}

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 預訂制收單截止 驗收 ══════════');
  console.log('受測程式：' + H.ROOT);
  const started = new RealDate().toISOString();
  await flow('2026-12-07T20:00:00+08:00');
  const C = await C45.boot('pc', { products: PRODUCTS, members: 6, seed, env: srvEnv('Asia/Taipei') });
  let tz = 'Asia/Taipei';
  const restart = async (newTz) => { tz = newTz || tz; await C.restart(srvEnv(tz)); C.tok = await H.login(C.s.base, STORE, 'pw001'); };
  const relogin = async () => { C.tok = await H.login(C.s.base, STORE, 'pw001'); };
  await restart('Asia/Taipei');
  const pub = (m, p, b) => C45.pub(C.s.base, m, p, b);
  const adm = (m, p, b) => H.api(C.s.base, C.tok, m, p, b);
  const dbq = async (sql, params) => { await sleep(120); const db = await H.openDbFile(C.dbf); try { return H.q(db, sql, params); } finally { db.close(); } };
  const putSettings = (body) => adm('PUT', '/api/settings', body);
  const getSettings = async () => { const r = await adm('GET', '/api/settings'); return (r.json && r.json.data) || {}; };
  const shop = async () => (await pub('GET', '/api/line-shop')).json.data;
  const menuP = async (pid) => ((await pub('GET', '/api/line-menu')).json.data.products || []).find((p) => p.id === pid);
  const slots = async (mode, date) => (await pub('GET', `/api/line-orders/timeslots?mode=${mode}&date=${date}`)).json;
  const vcart = async (mode, date, pids = [P_MAIN]) => (await pub('GET', `/api/line-orders/validate-cart?mode=${mode}&date=${date}&product_ids=${pids.join(',')}`)).json;
  let phoneSeq = 0;
  const order = (date, o = {}) => pub('POST', '/api/line-orders', {
    customer_name: o.name || '預訂測試', customer_phone: '0912' + String(345600 + (phoneSeq++ % 99)).padStart(6, '0'), order_type: o.mode || 'takeout',
    pickup_date: date, pickup_time: o.time || '12:00', payment_method: o.pay || 'cash', items: o.items || [{ product_id: P_MAIN, qty: o.qty || 1 }],
    ...(o.member ? { member_session: sess(o.member) } : {}), ...(o.extra || {}),
  });
  const counts = async () => (await dbq(`SELECT (SELECT COUNT(*) FROM orders WHERE store_id='${STORE}') AS orders,
    (SELECT line_preorder_sold FROM products WHERE id=${P_MAIN}) AS pre, (SELECT line_quota_sold FROM products WHERE id=${P_MAIN}) AS quota`))[0];
  const ruleOn = (mode, days, time) => putSettings({ [`${mode}_preorder_cutoff_enabled`]: '1', [`${mode}_preorder_cutoff_days_before`]: String(days), [`${mode}_preorder_cutoff_time`]: time });
  const ruleOff = (mode) => putSettings({ [`${mode}_preorder_cutoff_enabled`]: '0' });
  const U1 = C45.U(1), U2 = C45.U(2), U3 = C45.U(3);

  try {
    // ══════════ A：新功能關閉（預設）＝既有行為不變 ══════════
    await step('A1', 'G', '預設關閉：12/7 23:59:59 下 12/8 外帶、12/7 22:30 下今日外帶都成立（無新限制）', async () => {
      await freeze('2026-12-07T22:30:00+08:00'); await relogin();
      const t = await order('2026-12-07', { time: '23:30' });
      await freeze('2026-12-07T23:59:59.999+08:00');
      const f = await order('2026-12-08');
      return { ok: t.status === 200 && f.status === 200, detail: { t: t.status, tm: t.json && t.json.message, f: f.status, fm: f.json && f.json.message } };
    });
    await step('A2', 'G', '預設關閉：舊欄位（隔日最短預訂時間／當日最短備餐時間／next_day_min_hours）設成很大也不參與判斷（行為不變、只保存）', async () => {
      await freeze('2026-12-07T21:00:00+08:00'); await relogin();
      const p = await putSettings({ next_day_preorder_hours: '48', same_day_preorder_minutes: '600' });
      const before = await dbq("SELECT value FROM settings WHERE store_id=? AND key='next_day_min_hours'", [STORE]);
      const o1 = await order('2026-12-08'); const o2 = await order('2026-12-07', { time: '21:30' });
      const s = await slots('takeout', '2026-12-08');
      await putSettings({ next_day_preorder_hours: '2', same_day_preorder_minutes: '30' });
      return { ok: p.status === 200 && o1.status === 200 && o2.status === 200 && s.slots.length > 0, detail: { put: p.status, o1: o1.status, o2: o2.status, slots: s.slots.length, ndmh: before } };
    });
    await step('A3', 'V', '/api/line-shop 回傳外帶／外送預訂截止欄位（預設 enabled=false）', async () => {
      const s = await shop();
      return { ok: !!(s.takeout_preorder_cutoff && s.takeout_preorder_cutoff.enabled === false && s.delivery_preorder_cutoff && s.delivery_preorder_cutoff.enabled === false && Number.isFinite(s.server_now_ms)),
        detail: { t: s.takeout_preorder_cutoff, d: s.delivery_preorder_cutoff } };
    });

    // ══════════ B：設定、驗證 ══════════
    await step('B1', 'N', '後台儲存外帶規則（前 1 日 22:00）：寫入正規化值；外送仍未設定', async () => {
      await freeze('2026-12-07T21:00:00+08:00'); await relogin();
      const r = await putSettings({ takeout_preorder_cutoff_enabled: true, takeout_preorder_cutoff_days_before: 1, takeout_preorder_cutoff_time: ' 22:00 ' });
      const s = await getSettings();
      return { ok: r.status === 200 && s.takeout_preorder_cutoff_enabled === '1' && s.takeout_preorder_cutoff_days_before === '1' && s.takeout_preorder_cutoff_time === '22:00' && s.delivery_preorder_cutoff_enabled === undefined,
        detail: { st: r.status, en: s.takeout_preorder_cutoff_enabled, d: s.takeout_preorder_cutoff_days_before, t: s.takeout_preorder_cutoff_time, de: s.delivery_preorder_cutoff_enabled } };
    });
    await step('B2', 'N', '後端格式與範圍驗證：天數 61／-1／1.5／abc、時間 24:00／9:00／22:00:00、開關 2、啟用卻缺時間 → 400 且不寫入任何設定', async () => {
      const snap = async () => JSON.stringify(await dbq("SELECT key,value FROM settings WHERE store_id=? AND (key LIKE '%preorder_cutoff%' OR key='shop_name') ORDER BY key", [STORE]));
      const s0 = await snap();
      const cases = [
        { takeout_preorder_cutoff_days_before: '61' }, { takeout_preorder_cutoff_days_before: '-1' }, { takeout_preorder_cutoff_days_before: '1.5' }, { takeout_preorder_cutoff_days_before: 'abc' },
        { takeout_preorder_cutoff_time: '24:00' }, { takeout_preorder_cutoff_time: '9:00' }, { takeout_preorder_cutoff_time: '22:00:00' }, { takeout_preorder_cutoff_enabled: '2' },
        { delivery_preorder_cutoff_enabled: '1', delivery_preorder_cutoff_days_before: '1' },
        { delivery_preorder_cutoff_enabled: '1', delivery_preorder_cutoff_time: '22:00', shop_name: '不應寫入' },
      ];
      const st = [];
      for (const c of cases) st.push((await putSettings(c)).status);
      const s1 = await snap();
      return { ok: st.every((x) => x === 400) && s0 === s1, detail: { st, same: s0 === s1 } };
    });

    // ══════════ C：邊界（截止前一刻／截止當下／截止後）══════════
    await step('C1', 'N', '前 1 日 22:00：12/7 21:59:59.999 下 12/8 外帶 → 成立', async () => {
      await freeze('2026-12-07T21:59:59.999+08:00');
      const r = await order('2026-12-08');
      return { ok: r.status === 200 && r.json.success, detail: { st: r.status, m: r.json && r.json.message } };
    });
    await step('C2', 'N', '12/7 22:00:00.000 下 12/8 外帶 → 403 preorder_cutoff_passed；不建立訂單、不扣預購額度', async () => {
      const c0 = await counts();
      await freeze('2026-12-07T22:00:00.000+08:00');
      const r = await order('2026-12-08');
      const c1 = await counts();
      return { ok: r.status === 403 && r.json.reason === 'preorder_cutoff_passed' && /12\/7 22:00/.test(r.json.message || '') && c1.orders === c0.orders && c1.pre === c0.pre && c1.quota === c0.quota,
        detail: { st: r.status, reason: r.json && r.json.reason, m: r.json && r.json.message, c0, c1 } };
    });
    await step('C3', 'N', '12/7 22:00:00.001、22:00:01、23:59 下 12/8 → 都拒絕；同時下 12/9 → 成立', async () => {
      const st = [];
      for (const t of ['2026-12-07T22:00:00.001+08:00', '2026-12-07T22:00:01+08:00', '2026-12-07T23:59:00+08:00']) { await freeze(t); st.push((await order('2026-12-08')).status); }
      const ok9 = await order('2026-12-09');
      return { ok: st.every((x) => x === 403) && ok9.status === 200, detail: { st, d9: ok9.status, m: ok9.json && ok9.json.message } };
    });
    await step('C4', 'N', '時段 API：21:00 時 12/8 有時段並附截止「12/7 22:00」；22:00 起 12/8 無時段 reason=preorder_cutoff_passed；12/9 仍有時段', async () => {
      await freeze('2026-12-07T21:00:00+08:00');
      const a = await slots('takeout', '2026-12-08');
      await freeze('2026-12-07T22:00:00+08:00');
      const b = await slots('takeout', '2026-12-08'); const c = await slots('takeout', '2026-12-09');
      return { ok: a.slots.length > 0 && a.preorder_cutoff && a.preorder_cutoff.deadline_label === '12/7 22:00' && b.slots.length === 0 && b.reason === 'preorder_cutoff_passed' && c.slots.length > 0,
        detail: { a: [a.slots.length, a.preorder_cutoff], b: [b.slots.length, b.reason], c: c.slots.length } };
    });
    await step('C5', 'N', '/api/line-shop：12/8 截止時刻、22:00 後 next_dates 排除 12/8；前 1 日規則下今日狀態為「今日已截止」；/menu 今日截止且可預約下個營業日', async () => {
      await freeze('2026-12-07T21:00:00+08:00');
      const s1 = await shop();
      await freeze('2026-12-07T22:00:00+08:00');
      const s2 = await shop(); const m = await menuP(P_MAIN);
      const d8a = s1.takeout_preorder_cutoff.dates['2026-12-08'], d8b = s2.takeout_preorder_cutoff.dates['2026-12-08'];
      return { ok: d8a && d8a.deadline_label === '12/7 22:00' && d8a.passed === false && s1.takeout_next_dates[0] === '2026-12-08'
          && d8b.passed === true && !s2.takeout_next_dates.includes('2026-12-08') && s2.takeout_next_dates[0] === '2026-12-09'
          && s2.takeout_status.today_state === 'cutoff' && s2.takeout_status.today_reason === 'preorder_cutoff' && s2.delivery_status.today_state === 'open'
          && m.takeout_sold_out_reason === 'cutoff_sold_out' && m.takeout_can_next_day === true && m.delivery_sold_out_reason === null,
        detail: { d8a, d8b, n1: s1.takeout_next_dates, n2: s2.takeout_next_dates, st: s2.takeout_status.today_state, rs: s2.takeout_status.today_reason, dl: s2.delivery_status.today_state, m: [m.takeout_sold_out_reason, m.takeout_can_next_day, m.delivery_sold_out_reason] } };
    });
    await step('C6', 'N', '外帶、外送互不污染：外帶已截止時，外送 12/8 的購物車驗證、時段、/shop 都不受影響', async () => {
      await freeze('2026-12-07T22:00:00+08:00');
      const vt = await vcart('takeout', '2026-12-08'), vd = await vcart('delivery', '2026-12-08');
      const sd = await slots('delivery', '2026-12-08'); const s = await shop();
      return { ok: vt.mode_ok === false && vt.mode_reason === 'preorder_cutoff_passed' && vd.mode_ok === true && sd.slots.length > 0 && s.delivery_preorder_cutoff.enabled === false,
        detail: { vt: [vt.mode_ok, vt.mode_reason], vd: [vd.mode_ok, vd.mode_reason], sd: sd.slots.length } };
    });
    await step('C7', 'N', '外送獨立規則（當日 11:00）：外帶規則不變；外送 12/8 10:59:59.999 可、11:00 起拒絕；外帶 12/8 已截止的判斷不受外送影響', async () => {
      await freeze('2026-12-07T21:00:00+08:00'); await relogin();
      const p = await ruleOn('delivery', 0, '11:00');
      await freeze('2026-12-08T10:59:59.999+08:00'); const a = await vcart('delivery', '2026-12-08'); const ta = await vcart('takeout', '2026-12-08');
      await freeze('2026-12-08T11:00:00+08:00'); const b = await vcart('delivery', '2026-12-08'); const b9 = await vcart('delivery', '2026-12-09');
      const s = await shop();
      await freeze('2026-12-07T21:00:00+08:00'); await relogin(); const off = await ruleOff('delivery');
      return { ok: p.status === 200 && a.mode_ok === true && b.mode_ok === false && b.mode_reason === 'preorder_cutoff_passed' && b9.mode_ok === true && ta.mode_ok === false
          && s.takeout_preorder_cutoff.days_before === 1 && s.takeout_preorder_cutoff.time === '22:00' && s.delivery_preorder_cutoff.days_before === 0 && off.status === 200,
        detail: { p: p.status, a: a.mode_ok, ta: ta.mode_ok, b: [b.mode_ok, b.mode_reason], b9: b9.mode_ok } };
    });

    // ══════════ D：提前 0／多天、跨月跨年 ══════════
    await step('D1', 'N', '提前 0 天（取餐當日 10:00）：12/8 09:59:59.999 下當日 → 成立；10:00 起當日拒絕、隔日成立', async () => {
      await freeze('2026-12-07T21:00:00+08:00'); await relogin(); await ruleOn('takeout', 0, '10:00');
      await freeze('2026-12-08T09:59:59.999+08:00'); const a = await order('2026-12-08', { time: '12:00' });
      await freeze('2026-12-08T10:00:00+08:00'); const b = await order('2026-12-08', { time: '12:00' }); const c = await order('2026-12-09');
      return { ok: a.status === 200 && b.status === 403 && b.json.reason === 'preorder_cutoff_passed' && c.status === 200, detail: { a: [a.status, a.json && a.json.message], b: [b.status, b.json && b.json.reason], c: c.status } };
    });
    await step('D2', 'N', '提前 3 天 18:00：取餐 12/10 的截止是 12/7 18:00（17:59:59.999 可、18:00 拒絕）；12/11 仍可', async () => {
      await freeze('2026-12-07T12:00:00+08:00'); await relogin(); await ruleOn('takeout', 3, '18:00');
      await freeze('2026-12-07T17:59:59.999+08:00'); const a = await order('2026-12-10');
      await freeze('2026-12-07T18:00:00+08:00'); const b = await order('2026-12-10'); const c = await order('2026-12-11');
      const s = await shop();
      return { ok: a.status === 200 && b.status === 403 && c.status === 200 && s.takeout_preorder_cutoff.dates['2026-12-10'].deadline_label === '12/7 18:00',
        detail: { a: a.status, b: [b.status, b.json && b.json.reason], c: c.status, lbl: s.takeout_preorder_cutoff.dates['2026-12-10'] } };
    });
    await step('D3', 'N', '跨年：前 1 日 22:00，2026/12/31 21:59:59.999 下 2027/1/1 可、22:00 拒絕；跨月：11/30 22:00 下 12/1 拒絕、21:59:59.999 可', async () => {
      await freeze('2026-12-31T12:00:00+08:00'); await relogin(); await ruleOn('takeout', 1, '22:00');
      await freeze('2026-12-31T21:59:59.999+08:00'); const y1 = await order('2027-01-01');
      await freeze('2026-12-31T22:00:00+08:00'); const y2 = await order('2027-01-01');
      await freeze('2026-11-30T12:00:00+08:00'); await relogin();
      await freeze('2026-11-30T21:59:59.999+08:00'); const m1 = await order('2026-12-01');
      await freeze('2026-11-30T22:00:00+08:00'); const m2 = await order('2026-12-01'); const s = await shop();
      return { ok: y1.status === 200 && y2.status === 403 && m1.status === 200 && m2.status === 403 && s.takeout_preorder_cutoff.dates['2026-12-01'].deadline_label === '11/30 22:00',
        detail: { y1: [y1.status, y1.json && y1.json.message], y2: y2.status, m1: m1.status, m2: m2.status } };
    });
    await step('D4', 'N', '跨月多天：提前 2 天 20:00，取餐 12/1 的截止是 11/29 20:00（11/29 19:59:59.999 可、20:00 拒絕）', async () => {
      await freeze('2026-11-29T12:00:00+08:00'); await relogin(); await ruleOn('takeout', 2, '20:00');
      await freeze('2026-11-29T19:59:59.999+08:00'); const a = await order('2026-12-01');
      await freeze('2026-11-29T20:00:00+08:00'); const b = await order('2026-12-01');
      return { ok: a.status === 200 && b.status === 403, detail: { a: a.status, b: b.status } };
    });
    for (const z of ['UTC', 'America/Los_Angeles', 'Pacific/Kiritimati']) {
      await step('D5-' + z, 'N', `主機時區 TZ=${z}：前 1 日 22:00 的邊界與台北時間一致（21:59:59.999 可、22:00 拒絕；/shop 顯示 12/7 22:00）`, async () => {
        await freeze('2026-12-07T21:00:00+08:00'); await restart(z); await ruleOn('takeout', 1, '22:00');
        await freeze('2026-12-07T21:59:59.999+08:00'); const a = await order('2026-12-08'); const v1 = await vcart('takeout', '2026-12-08');
        await freeze('2026-12-07T22:00:00+08:00'); const b = await order('2026-12-08'); const v2 = await vcart('takeout', '2026-12-08'); const s = await shop();
        return { ok: a.status === 200 && b.status === 403 && v1.mode_ok === true && v2.mode_ok === false && s.takeout_preorder_cutoff.dates['2026-12-08'].deadline_label === '12/7 22:00' && s.today === '2026-12-07',
          detail: { tz: z, a: [a.status, a.json && a.json.message], b: b.status, v: [v1.mode_ok, v2.mode_ok], today: s.today, lbl: s.takeout_preorder_cutoff.dates['2026-12-08'] } };
      });
    }
    await freeze('2026-12-07T21:00:00+08:00'); await restart('Asia/Taipei'); await ruleOn('takeout', 1, '22:00');

    // ══════════ E：與既有限制同時成立 ══════════
    await step('E1', 'G', '規則啟用且未截止時，店休日、停售、預購額度滿、可預訂天數、今日備餐時間仍然有效（新功能不放寬）', async () => {
      await freeze('2026-12-07T09:00:00+08:00'); await relogin();
      await putSettings({ line_closed_dates: JSON.stringify(['2026-12-09']), takeout_prep_minutes: '60' });
      await ruleOn('takeout', 0, '23:00');
      const closed = await order('2026-12-09');
      const paused = await order('2026-12-08', { items: [{ product_id: P_PAUSED, qty: 1 }] });
      const full = await order('2026-12-08', { items: [{ product_id: P_PREFULL, qty: 1 }] });
      await putSettings({ line_preorder_days_limit: '3' }); const lim = await order('2026-12-12');
      const prep = await order('2026-12-07', { time: '09:30' });
      const okToday = await order('2026-12-07', { time: '10:30' });
      await putSettings({ line_closed_dates: '[]', takeout_prep_minutes: '0', line_preorder_days_limit: '14' });
      await ruleOn('takeout', 1, '22:00');
      return { ok: closed.status === 403 && closed.json.reason === 'closed_day' && paused.status === 400 && paused.json.reason === 'product_paused' && full.status === 400 && full.json.reason === 'preorder_full'
          && lim.status === 403 && lim.json.reason === 'preorder_limit_exceeded' && prep.status === 403 && prep.json.reason === 'time_too_early' && okToday.status === 200,
        detail: { closed: [closed.status, closed.json && closed.json.reason], paused: [paused.status, paused.json && paused.json.reason], full: [full.status, full.json && full.json.reason], lim: [lim.status, lim.json && lim.json.reason], prep: [prep.status, prep.json && prep.json.reason], okToday: okToday.status } };
    });

    // ══════════ F：購物車跨過截止、直接 API、設定變更 ══════════
    await step('F1', 'N', '購物車在截止前驗證通過（21:59:59）→ 跨過截止後直接呼叫送單 API → 後端攔截；之後送出其他日期仍可', async () => {
      await freeze('2026-12-07T21:59:59+08:00'); const v = await vcart('takeout', '2026-12-08');
      await freeze('2026-12-07T22:00:00.500+08:00'); const r = await order('2026-12-08'); const r9 = await order('2026-12-09');
      return { ok: v.mode_ok === true && r.status === 403 && r.json.reason === 'preorder_cutoff_passed' && r9.status === 200, detail: { v: v.mode_ok, r: [r.status, r.json && r.json.reason], r9: r9.status } };
    });
    await step('F2', 'N', '店家修改設定後依最新規則：21:00 可下 12/8 → 改成 20:00 截止 → 拒絕 → 關閉規則 → 可下 → 恢復 22:00 → 可下', async () => {
      await freeze('2026-12-07T21:00:00+08:00'); await relogin();
      const a = await order('2026-12-08');
      await putSettings({ takeout_preorder_cutoff_time: '20:00' }); const b = await order('2026-12-08');
      await ruleOff('takeout'); const c = await order('2026-12-08');
      await ruleOn('takeout', 1, '22:00'); const d = await order('2026-12-08');
      return { ok: a.status === 200 && b.status === 403 && c.status === 200 && d.status === 200, detail: [a.status, b.status, c.status, d.status] };
    });
    await step('F3', 'N', '截止拒絕時不扣登記：會員登記 3 份 → 22:00 以 12/8 送單（帶會員）被拒 → 登記份數、訂單關聯、預購額度、訂單數都不變，日期不被改寫', async () => {
      await freeze('2026-12-07T21:00:00+08:00'); await relogin();
      const reg = await pub('POST', '/api/product-demand/register', { member_session: sess(U1), product_id: P_MAIN, desired_qty: 3, fulfillment_pref: 'any' });
      const r0 = (await dbq('SELECT desired_qty, settled_qty, status FROM product_demand_requests WHERE line_user_id=? AND product_id=? ORDER BY id DESC LIMIT 1', [U1, P_MAIN]))[0];
      const l0 = (await dbq('SELECT COUNT(*) AS c FROM product_demand_order_links'))[0].c; const c0 = await counts();
      await freeze('2026-12-07T22:00:00+08:00');
      const r = await order('2026-12-08', { member: U1, qty: 2 });
      const r1 = (await dbq('SELECT desired_qty, settled_qty, status FROM product_demand_requests WHERE line_user_id=? AND product_id=? ORDER BY id DESC LIMIT 1', [U1, P_MAIN]))[0];
      const l1 = (await dbq('SELECT COUNT(*) AS c FROM product_demand_order_links'))[0].c; const c1 = await counts();
      return { ok: reg.json && reg.json.success && r.status === 403 && r.json.reason === 'preorder_cutoff_passed' && JSON.stringify(r0) === JSON.stringify(r1) && l0 === l1 && JSON.stringify(c0) === JSON.stringify(c1) && !r.json.data,
        detail: { reg: reg.json && (reg.json.success || reg.json.message), r: [r.status, r.json && r.json.reason], r0, r1, l0, l1, c0, c1 } };
    });

    // ══════════ G：已成立訂單的付款確認、重試、取消、登記結算 ══════════
    await step('G1', 'G', '截止前成立的 LINE Pay 訂單（12/8、帶會員登記）→ 跨過截止後：付款請求、付款確認、重複確認回呼、訂單查詢都正常；不新增訂單；登記結算依原規則', async () => {
      await freeze('2026-12-07T21:59:00+08:00'); await relogin();
      await pub('POST', '/api/product-demand/register', { member_session: sess(U2), product_id: P_MAIN, desired_qty: 2, fulfillment_pref: 'any' });
      const o = await order('2026-12-08', { pay: 'linepay', member: U2, qty: 2 });
      if (o.status !== 200) return { ok: false, detail: { o: o.status, m: o.json && o.json.message } };
      const od = o.json.data;
      await flow('2026-12-07T22:05:00+08:00');
      const nOrders0 = (await counts()).orders;
      const rq = await pub('POST', '/api/linepay/request', { order_uuid: od.uuid, action_token: od.order_action_token, order_number: od.order_number, redirect_url: `${C.s.base}/api/linepay/confirm?store_id=${STORE}` });
      const call = lpCalls().filter((c) => /request$/.test(c.uri)).pop();
      const cb = async () => { const r = await fetch(`${C.s.base}/api/linepay/confirm?${new URL(call.confirmUrl).search.slice(1)}&transactionId=${call.tx}&orderId=${encodeURIComponent(call.orderId)}`, { redirect: 'manual' }); return r.headers.get('location') || ''; };
      const loc1 = call ? await cb() : ''; const loc2 = call ? await cb() : '';
      const row = (await dbq('SELECT payment_status, order_status FROM orders WHERE uuid=?', [od.uuid]))[0];
      const st = await pub('GET', `/api/line-orders/status/${encodeURIComponent(od.order_number)}`);
      const links = await dbq('SELECT state, applied_qty FROM product_demand_order_links WHERE order_uuid=?', [od.uuid]);
      const req2 = (await dbq('SELECT settled_qty FROM product_demand_requests WHERE line_user_id=? AND product_id=? ORDER BY id DESC LIMIT 1', [U2, P_MAIN]))[0];
      const nOrders1 = (await counts()).orders;
      return { ok: rq.status === 200 && rq.json.success && !!call && row.payment_status === 'paid' && st.status === 200 && !/linepay=error/.test(loc2) && nOrders1 === nOrders0
          && links.length >= 1 && links.every((l) => l.state === 'settled') && Number(req2.settled_qty) === 2,
        detail: { rq: [rq.status, rq.json && rq.json.message], row, st: st.status, loc1: loc1.replace(/token=[^&]+/, 'token=***').slice(0, 120), loc2: loc2.replace(/token=[^&]+/, 'token=***').slice(0, 120), links, req2, n: [nOrders0, nOrders1] } };
    });
    await step('G2', 'G', '截止前成立的現金訂單 → 跨過截止後店家取消、LINE Pay 取消返回頁都正常（不因截止被擋）', async () => {
      await freeze('2026-12-07T21:59:30+08:00'); await relogin();
      const o = await order('2026-12-08');
      await flow('2026-12-07T22:06:00+08:00'); await relogin();
      const c = await adm('PATCH', `/api/line-orders/online/${o.json.data.uuid}/status`, { status: 'cancelled' });
      const row = (await dbq('SELECT order_status FROM orders WHERE uuid=?', [o.json.data.uuid]))[0];
      const lc = await fetch(`${C.s.base}/api/linepay/cancel?store_id=${STORE}&orderId=${encodeURIComponent(o.json.data.order_number)}`, { redirect: 'manual' });
      return { ok: o.status === 200 && c.status === 200 && row.order_status === 'cancelled' && lc.status === 302, detail: { o: o.status, c: [c.status, c.json && c.json.message], row, lc: lc.status } };
    });

    // ══════════ H：補貨通知可供應日期、預覽 ══════════
    await step('H1', 'N', '補貨通知日期檢查：21:00 時 12/8 可通知；22:00 起 12/8 不可（原因 preorder_cutoff_passed）、12/9 可；外送不受影響', async () => {
      await freeze('2026-12-07T21:00:00+08:00'); await relogin();
      const a = await adm('GET', `/api/product-demand-admin/restock/date-options?product_id=${P_MAIN}&fulfillment_mode=takeout&date=2026-12-08`);
      await freeze('2026-12-07T22:00:00+08:00');
      const b = await adm('GET', `/api/product-demand-admin/restock/date-options?product_id=${P_MAIN}&fulfillment_mode=takeout&date=2026-12-08`);
      const d = await adm('GET', `/api/product-demand-admin/restock/date-options?product_id=${P_MAIN}&fulfillment_mode=delivery&date=2026-12-08`);
      const A = a.json && a.json.data, B = b.json && b.json.data, D = d.json && d.json.data;
      const day = (X, ds) => X && X.dates.find((x) => x.date === ds);
      return { ok: !!A && A.checked.ok === true && B.checked.ok === false && B.checked.reason === 'preorder_cutoff_passed' && day(B, '2026-12-09').ok === true && B.first_available === '2026-12-09' && D.checked.ok === true,
        detail: { a: A && A.checked, b: B && B.checked, b9: B && day(B, '2026-12-09'), fa: B && B.first_available, d: D && D.checked, st: [a.status, b.status, d.status] } };
    });
    await step('H2', 'N', '補貨通知預覽：22:00 起以 12/8 外帶預覽 → 被擋（product_not_orderable），不建立批次；12/9 不因截止被擋', async () => {
      await freeze('2026-12-07T22:00:00+08:00');
      const b0 = (await dbq('SELECT COUNT(*) AS c FROM restock_notify_batches'))[0].c;
      const p8 = await adm('POST', '/api/product-demand-admin/restock/preview', { product_id: P_MAIN, fulfillment_mode: 'takeout', supply_date: '2026-12-08' });
      const p9 = await adm('POST', '/api/product-demand-admin/restock/preview', { product_id: P_MAIN, fulfillment_mode: 'takeout', supply_date: '2026-12-09' });
      const b1 = (await dbq("SELECT COUNT(*) AS c FROM restock_notify_batches WHERE supply_date='2026-12-08'"))[0].c;
      const bl8 = (p8.json && p8.json.data && p8.json.data.blockers) || [], bl9 = (p9.json && p9.json.data && p9.json.data.blockers) || [];
      return { ok: bl8.includes('product_not_orderable') && !bl9.includes('product_not_orderable') && b1 === 0, detail: { bl8, bl9, b0, b1, s: [p8.status, p9.status] } };
    });

    // ══════════ I：設定異常（例如以不合法備份直接匯入）══════════
    await step('I1', 'DG', '資料庫中規則已啟用但天數不合法 → /shop 標示 config_invalid、規則不套用（不放寬既有限制、也不擋單）', async () => {
      await freeze('2026-12-07T22:00:00+08:00');
      await C.s.stop(); { const db = await H.openDbFile(C.dbf); db.run("UPDATE settings SET value='abc' WHERE store_id=? AND key='takeout_preorder_cutoff_days_before'", [STORE]); H.saveDbFile(db, C.dbf); db.close(); }
      await restart();
      const s = await shop(); const r = await order('2026-12-08');
      await putSettings({ takeout_preorder_cutoff_days_before: '1' });
      return { ok: s.takeout_preorder_cutoff.config_invalid === true && r.status === 200, detail: { ci: s.takeout_preorder_cutoff.config_invalid, r: r.status } };
    });

    // ══════════ BR：前台（真實 Chrome）══════════
    if (chromium) {
      const browser = await chromium.launch(C45.launchOpts());
      const SKEY = 'line_member_session_' + STORE, CKEY = 'line_order_cart_' + STORE;
      const openPage = async (opts = {}) => {
        const context = await browser.newContext({ viewport: { width: 390, height: 860 } });
        await context.addInitScript(([cf]) => {
          window.__C45_LIFF = {};
          const RD = Date; window.__pcClock = cf;
          const cur = () => { const c = window.__pcClock || {}; return Number.isFinite(c.frozen_ms) ? c.frozen_ms : RD.now() + (Number(c.offset_ms) || 0); };
          class D extends RD { constructor(...a) { if (a.length === 0) super(cur()); else super(...a); } static now() { return cur(); } }
          window.Date = D;
        }, [{ offset_ms: fakeNow() - RealDate.now() }]);
        if (opts.cart) await context.addInitScript(([k, v]) => { if (!sessionStorage.getItem('__pcseed')) { sessionStorage.setItem('__pcseed', '1'); localStorage.setItem(k, v); } }, [CKEY, JSON.stringify(opts.cart)]);
        const page = await context.newPage();
        const st = { posts: [], errs: [] };
        await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
        page.on('pageerror', (e) => st.errs.push(e.message));
        page.on('dialog', (d) => d.accept());
        page.on('request', (r) => { if (r.method() === 'POST' && /\/api\/line-orders(\?|$)/.test(r.url())) st.posts.push(r.url()); });
        await page.goto(`${C.s.base}/line-order.html?store_id=${STORE}`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => typeof buildDateSelector === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 });
        await sleep(1200);
        return { context, page, st };
      };
      const setBrowserClock = (page) => page.evaluate((c) => { window.__pcClock = c; }, { offset_ms: fakeNow() - RealDate.now() });
      const dateState = (page) => page.evaluate(() => {
        const sel = document.getElementById('pDate'); const hint = document.getElementById('pDateCutoffHint');
        return { value: sel ? sel.value : null, opts: sel ? Array.from(sel.options).map((o) => ({ v: o.value, d: o.disabled, t: o.textContent })) : [],
          hint: hint ? hint.textContent : null, hintShown: !!(hint && hint.style.display !== 'none'), time: (document.getElementById('pTime') || {}).value,
          timeOpts: Array.from((document.getElementById('pTime') || { options: [] }).options).map((o) => o.textContent),
          cart: Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])) };
      });
      const baseCart = (date) => ({ version: 1, store_id: STORE, cart_created_at: fakeNow() - 600e3, cart_updated_at: fakeNow() - 600e3, cart: { [P_MAIN]: 2 }, order_mode: 'takeout',
        customer: { name: '預訂顧客', phone: '0912345678' }, coupon_code: '', pickup_date: date, pickup_time: '12:00', payment_method: 'cash', order_note: '' });
      const openCart = async (page) => { await page.evaluate(() => { try { openCartSheet(); } catch (e) {} }); await sleep(900); try { await page.evaluate(() => { try { openCheckoutStep(); } catch (e) {} }); } catch {} await sleep(900); };

      await step('BR1', 'N', '前台 21:58：購物車日期選 12/8 → 日期選項可選，下方提示「選 12/8 取餐，最晚 12/7 22:00 前完成下單」', async () => {
        await flow('2026-12-07T21:58:00+08:00');
        const P = await openPage({ cart: baseCart('2026-12-08') });
        try {
          await openCart(P.page);
          await P.page.evaluate(() => { const s = document.getElementById('pDate'); if (s && Array.from(s.options).some((o) => o.value === '2026-12-08' && !o.disabled)) { s.value = '2026-12-08'; onDateChange(); } });
          await sleep(600);
          const d = await dateState(P.page);
          const o8 = d.opts.find((o) => o.v === '2026-12-08');
          return { ok: !!o8 && !o8.d && d.value === '2026-12-08' && d.hintShown && /12\/8.*最晚 12\/7 22:00/.test(d.hint || '') && P.st.errs.length === 0, detail: { o8, v: d.value, hint: d.hint, errs: P.st.errs } };
        } finally { await P.context.close(); }
      });
      await step('BR2', 'N', '前台停留跨過 22:00：重新整理狀態後 12/8 停用並標示已截止；原選 12/8 不被改成其他日期（空白待選）、購物車 2 份保留、時段要求先選日期', async () => {
        await flow('2026-12-07T21:59:30+08:00');
        const P = await openPage({ cart: baseCart('2026-12-08') });
        try {
          await openCart(P.page);
          await P.page.evaluate(() => { const s = document.getElementById('pDate'); if (s) { s.value = '2026-12-08'; onDateChange(); } });
          await sleep(500);
          await flow('2026-12-07T22:00:05+08:00'); await setBrowserClock(P.page);
          await P.page.evaluate(async () => { try { await refreshShopStatus(); } catch (e) {} try { buildDateSelector(); } catch (e) {} });
          await sleep(800);
          const d = await dateState(P.page);
          const o8 = d.opts.find((o) => o.v === '2026-12-08');
          return { ok: !!o8 && o8.d && /已截止/.test(o8.t) && d.value === '' && /已於 12\/7 22:00 截止/.test(d.hint || '') && d.cart[P_MAIN] === 2 && /請先選擇取餐日期/.test(d.timeOpts.join('|')) && P.st.errs.length === 0,
            detail: { o8, v: d.value, hint: d.hint, cart: d.cart, time: d.timeOpts, errs: P.st.errs } };
        } finally { await P.context.close(); }
      });
      await step('BR3', 'N', '前台舊畫面（瀏覽器仍在 21:59）送出、伺服器已過 22:00：後端擋下、不建立訂單、不改日期、購物車保留、日期選單更新為待選', async () => {
        await flow('2026-12-07T21:59:00+08:00');
        const P = await openPage({ cart: baseCart('2026-12-08') });
        try {
          await openCart(P.page);
          await P.page.evaluate(() => { const s = document.getElementById('pDate'); if (s) { s.value = '2026-12-08'; onDateChange(); } });
          await P.page.waitForFunction(() => { const t = document.getElementById('pTime'); return !!(t && t.value); }, null, { timeout: 8000 }).catch(() => null); // 時段載入完成才送出
          await sleep(400);
          const pre = await dateState(P.page);
          const n0 = (await counts()).orders;
          await flow('2026-12-07T22:00:02+08:00'); // 只移動伺服器時鐘；瀏覽器維持舊時刻（模擬停留舊畫面／本機時鐘落後）
          const resP = P.page.waitForResponse((r) => /\/api\/line-orders(\?|$)/.test(r.url()) && r.request().method() === 'POST', { timeout: 8000 }).catch(() => null);
          await P.page.evaluate(() => { const b = document.getElementById('subBtn'); if (b) { b.disabled = false; b.click(); } });
          const resp = await resP; const body = resp ? await resp.json().catch(() => null) : null;
          await sleep(1500);
          const d = await dateState(P.page); const n1 = (await counts()).orders;
          const toastTxt = await P.page.evaluate(() => (document.getElementById('toast') || {}).textContent || '');
          return { ok: pre.value === '2026-12-08' && !!resp && resp.status() === 403 && body && body.reason === 'preorder_cutoff_passed' && n1 === n0 && d.cart[P_MAIN] === 2 && d.value === '' && P.st.errs.length === 0,
            detail: { pre: pre.value, toast: toastTxt, pt: pre.time, st: resp && resp.status(), body, n: [n0, n1], v: d.value, cart: d.cart, hint: d.hint, posts: P.st.posts.length, errs: P.st.errs } };
        } finally { await P.context.close(); }
      });
      await step('BR4', 'N', '前台共用判斷：22:00 後下一個可預約日為 12/9、12/8 不可選；補貨通知 12/8 外帶提示保留參考並說明已截止（不改日期）', async () => {
        await flow('2026-12-07T22:01:00+08:00');
        const P = await openPage({});
        try {
          const r = await P.page.evaluate(() => ({
            next: findNextAvailableDate('takeout'), next_d: findNextAvailableDate('delivery'),
            sel8: _dateSelectableForMode('2026-12-08', 'takeout'), sel8d: _dateSelectableForMode('2026-12-08', 'delivery'),
            md: (() => { const p = allProducts.find((x) => x.id === 701); return p ? _pdModeDate(p, 'takeout') : null; })(),
            hint: _restockHintTextFor({ date: '2026-12-08', mode: 'takeout' }), hint9: _restockHintTextFor({ date: '2026-12-09', mode: 'takeout' }),
          }));
          return { ok: r.next === '2026-12-09' && r.sel8 === false && r.sel8d === true && r.md === '2026-12-09' && /12\/8 外帶自取/.test(r.hint) && /已於 12\/7 22:00 截止/.test(r.hint) && !/截止/.test(r.hint9), detail: r };
        } catch (e) { return { ok: false, detail: String(e.message || e).slice(0, 300) }; } finally { await P.context.close(); }
      });
      await step('BR5', 'G', '前台規則關閉時（外送）：日期選單與提示不變（無截止提示、12/8 可選）', async () => {
        await flow('2026-12-07T22:01:00+08:00');
        const P = await openPage({ cart: { ...baseCart('2026-12-08'), order_mode: 'delivery' } });
        try {
          await openCart(P.page);
          const d = await P.page.evaluate(() => { try { if (currentMode !== 'delivery') applyFulfillmentMode('delivery'); } catch (e) {} const s = document.getElementById('pDate'); const h = document.getElementById('pDateCutoffHint');
            return { opts: s ? Array.from(s.options).map((o) => ({ v: o.value, d: o.disabled })) : [], hint: h ? (h.style.display === 'none' ? '' : h.textContent) : '', mode: currentMode }; });
          const o8 = d.opts.find((o) => o.v === '2026-12-08');
          return { ok: d.mode === 'delivery' && !!o8 && !o8.d && !d.hint, detail: d };
        } finally { await P.context.close(); }
      });

      // ── 後台 ──
      await step('UI1', 'UI', '後台外帶／外送接單規則卡片有預訂截止規則欄位、預覽說明；儲存走後端驗證（缺時間時不送出）', async () => {
        await flow('2026-12-07T21:00:00+08:00'); await relogin();
        const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
        try {
          await context.addInitScript(([tok, off]) => { localStorage.setItem('pos_store_token', tok); localStorage.setItem('pos_store_info', JSON.stringify({ store_id: 'store_001' }));
            const RD = Date; class D extends RD { constructor(...a) { if (a.length === 0) super(RD.now() + off); else super(...a); } static now() { return RD.now() + off; } } window.Date = D; }, [C.tok, fakeNow() - RealDate.now()]);
          const page = await context.newPage(); const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('dialog', (d) => d.accept());
          await page.goto(`${C.s.base}/index.html`, { waitUntil: 'domcontentloaded' });
          await page.waitForFunction(() => typeof loadLineBizStatus === 'function', null, { timeout: 20000 }); await sleep(1500);
          await page.evaluate(async () => { try { await loadLineBizStatus(); } catch (e) {} }); await sleep(800);
          const r = await page.evaluate(() => {
            const g = (id) => document.getElementById(id);
            const en = g('set-takeout_preorder_cutoff_enabled'), d = g('set-takeout_preorder_cutoff_days_before'), t = g('set-takeout_preorder_cutoff_time');
            const out = { has: !!(en && d && t && g('set-delivery_preorder_cutoff_enabled') && g('delivery-preorder-cutoff-preview')), en: en && en.checked, d: d && d.value, t: t && t.value,
              pv: (g('takeout-preorder-cutoff-preview') || {}).innerText || '', legacy: (document.body.textContent.match(/隔日最短預訂時間[\s\S]{0,400}/) || [''])[0] };
            return out;
          });
          await page.evaluate(() => { document.getElementById('set-delivery_preorder_cutoff_enabled').checked = true; document.getElementById('set-delivery_preorder_cutoff_days_before').value = '2'; document.getElementById('set-delivery_preorder_cutoff_time').value = ''; });
          await page.evaluate(async () => { await savePreorderCutoffRule('delivery'); }); await sleep(500);
          const s1 = await getSettings();
          await page.evaluate(() => { document.getElementById('set-delivery_preorder_cutoff_time').value = '18:30'; renderPreorderCutoffPreview('delivery'); });
          const pv2 = await page.evaluate(() => document.getElementById('delivery-preorder-cutoff-preview').innerText);
          await page.evaluate(async () => { await savePreorderCutoffRule('delivery'); }); await sleep(600);
          const s2 = await getSettings();
          await ruleOff('delivery');
          return { ok: r.has && r.en === true && r.d === '1' && r.t === '22:00' && /12\/8.*最晚.*12\/7.*22:00/.test(r.pv.replace(/\s+/g, ' ')) && /未參與下單判斷/.test(r.legacy)
              && s1.delivery_preorder_cutoff_enabled !== '1' && /最晚.*18:30/.test(pv2) && s2.delivery_preorder_cutoff_enabled === '1' && s2.delivery_preorder_cutoff_days_before === '2' && s2.delivery_preorder_cutoff_time === '18:30' && errs.length === 0,
            detail: { r, s1: s1.delivery_preorder_cutoff_enabled, pv2, s2: [s2.delivery_preorder_cutoff_enabled, s2.delivery_preorder_cutoff_days_before, s2.delivery_preorder_cutoff_time], errs } };
        } finally { await context.close(); }
      });
      await browser.close();
    } else {
      rec('BR', 'N', false, '瀏覽器驗收未執行（找不到 playwright）', '');
    }

    await step('Z1', 'G', '外部呼叫：真實 LINE 訊息 0、真實 LINE Pay 0', async () => ({ ok: C.mf.real() === 0 && lpReal() === 0, detail: { line: C.mf.real(), lp: lpReal() } }));
  } finally {
    try { await C.s.stop(); } catch {}
  }
  const by = (lbl) => RESULTS.filter((r) => r.label === lbl);
  const sum = { total: RESULTS.length, pass: RESULTS.filter((r) => r.ok).length, fail: RESULTS.filter((r) => !r.ok).length,
    by_label: Object.fromEntries(['N', 'G', 'DG', 'UI', 'V'].map((l) => [l, { pass: by(l).filter((r) => r.ok).length, fail: by(l).filter((r) => !r.ok).length }])) };
  console.log(`\n合計 ${sum.pass}／${sum.total} 通過；` + Object.entries(sum.by_label).map(([k, v]) => `${k} ${v.pass}/${v.pass + v.fail}`).join('、'));
  if (OUT) fs.writeFileSync(OUT, JSON.stringify({ root: H.ROOT, started, finished: new RealDate().toISOString(), summary: sum, results: RESULTS }, null, 1));
  process.exit(sum.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
