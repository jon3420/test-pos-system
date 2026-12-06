#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-preorder-cutoff-data-preservation.js
// R54.4／MBV2-HF1-C6.2 PREORDER_CUTOFF —— 升級／回退與 MBV2 搬家的資料保留驗收（跨版本，同一個隔離資料庫）。
//   PC_BASE_ROOT：未修改 ALR5 程式樹（必填）；PC_CAND_ROOT：候選版程式樹（預設＝本腳本所在程式樹）
//   A. 原資料庫不變、只換程式：ALR5 → 候選 → ALR5 → 候選（同一個資料庫檔），登記、同意、份數關聯、補貨通知紀錄逐列比對
//   B. MBV2 邏輯匯出／匯入：完整搬家到空資料庫、選擇性匯入、重複合併、撤回不復活、同意重新確認、未完成工作暫停、份數關聯歷史化
//   C. 預訂設定依「系統設定」分類搬移（受既有合併規則限制）；預覽不落地、拒絕不寫入、匯出不改動來源的業務資料
// 標籤：N＝本輪新增（新設定的保存／搬移）｜G＝既有資料保留與搬家語意（兩版都必須維持）
// 安全：暫存 SQLite、本機埠；LINE 由 c4-line-mock 程序內攔截（真實呼叫必須 0）；不讀取正式憑證、不部署。
'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const H = require('./lib/mbv2-harness');
const C45 = require('./lib/c45-common');
const Seed = require('./lib/mbv2-seed');

const LIB = path.join(__dirname, 'lib');
const PC_CLOCK = path.join(LIB, 'pc-test-clock.js');
const BASE = process.env.PC_BASE_ROOT ? path.resolve(process.env.PC_BASE_ROOT) : null;
const CAND = path.resolve(process.env.PC_CAND_ROOT || H.ROOT);
const OUT = process.env.PC_RESULT_FILE || '';
if (!BASE || !fs.existsSync(path.join(BASE, 'server.js'))) { console.error('PC_BASE_ROOT 必須指向未修改 ALR5 程式樹'); process.exit(2); }
const RealDate = Date;
const freePort = () => new Promise((resolve) => { const sv = require('net').createServer(); sv.listen(0, () => { const p = sv.address().port; sv.close(() => resolve(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STORE = 'store_001';
const CF = path.join(H.tmpDir('pcdp-clock'), 'clock.json');
fs.writeFileSync(CF, JSON.stringify({ offset_ms: Date.parse('2026-12-07T15:00:00+08:00') - RealDate.now() }));
const fakeNow = () => RealDate.now() + JSON.parse(fs.readFileSync(CF, 'utf8')).offset_ms;
const tw = (d) => new Date(fakeNow() + 8 * 3600e3 + d * 86400e3).toISOString().slice(0, 10);
const TODAY = tw(0), TOMORROW = tw(1);
const mf = C45.lineMockFiles('pcdp');

const RESULTS = [];
function rec(id, label, ok, name, detail) {
  RESULTS.push({ id, label, ok: !!ok, name, detail: detail === undefined ? '' : (typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 2000) });
  console.log(`  ${ok ? '✅' : '❌'} [${label}] ${id} ${name}${ok ? '' : '\n       ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 900)}`);
}
async function step(id, label, name, fn) {
  try { const r = await fn(); rec(id, label, r && r.ok, name, r && r.detail); }
  catch (e) { rec(id, label, false, name + '（例外）', String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); }
}

function env(extra = {}) {
  return { ...process.env, TZ: 'Asia/Taipei', PC_CLOCK_FILE: CF, GOOGLE_MAPS_SERVER_KEY: 'test-only-key',
    HF1C3_PUSH_COUNT_FILE: mf.push, C4_LINE_MOCK_CTRL: mf.ctrl, C4_LINE_MOCK_STATE: mf.state, C4_LINE_MOCK_LOG: mf.log, ...extra };
}
async function startAt(root, dbf, port, noLogin) {
  const e = env({ PORT: String(port), POS_DB_PATH: dbf, MIGRATION_TMP_DIR: path.join(path.dirname(dbf), 'uploads') }); delete e.DB_PATH;
  const proc = spawn(process.execPath, ['-r', PC_CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), 'server.js'], { cwd: root, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 300; i++) { try { const r = await fetch(base + '/api/health'); if (r.ok) break; } catch {} if (proc.exitCode != null) throw new Error('server exited ' + log.slice(-2000)); await sleep(100); }
  const S = { proc, base, root, port, dbf, log: () => log, stop: () => new Promise((res) => { if (proc.exitCode != null || proc.signalCode != null) return res(); proc.once('exit', res); proc.kill('SIGTERM'); setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} }, 4000); }) };
  if (!noLogin) S.tok = await H.login(base, STORE, 'pw001');
  return S;
}
async function freshDb(tag, seedFn) {
  const dir = H.tmpDir(tag); const dbf = path.join(dir, 'pos.db');
  const port = await freePort();
  const s = await startAt(BASE, dbf, port, true); // 以 ALR5 建立結構（與正式升級順序相同）
  await s.stop();
  const db = await H.openDbFile(dbf); Seed.seedStore001(db); if (seedFn) seedFn(db); H.saveDbFile(db, dbf); db.close();
  return { dbf, port };
}
const SESS_MS = path.join(CAND, 'utils', 'lineMemberSession.js');
const sess = (u) => execFileSync(process.execPath, ['-r', PC_CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(SESS_MS)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: env() }).toString();
const pub = (S, m, p, b) => C45.pub(S.base, m, p, b);
const adm = (S, m, p, b) => H.api(S.base, S.tok, m, p, b);
async function dbq(dbf, sql, params) { await sleep(150); const db = await H.openDbFile(dbf); try { return H.q(db, sql, params); } finally { db.close(); } }

// 資料保留比對的資料表（MBV2 product_demand／restock_notify 分類＋相關主檔）
const TABLES = ['product_demand_requests', 'product_demand_consents', 'product_demand_order_links', 'restock_notify_batches', 'restock_notify_deliveries',
  'restock_notify_clicks', 'restock_notify_cart_adds', 'restock_notify_order_attributions', 'line_members', 'products', 'orders'];
async function snapshot(dbf, tables = TABLES) {
  const db = await H.openDbFile(dbf);
  try {
    const out = {};
    for (const t of tables) {
      let rows = []; try { rows = H.q(db, `SELECT * FROM ${t} ORDER BY rowid`); } catch { rows = null; }
      out[t] = rows == null ? null : { n: rows.length, h: crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex').slice(0, 16) };
      if (rows) Object.defineProperty(out[t], 'rows', { value: rows, enumerable: false });
    }
    return out;
  } finally { db.close(); }
}
const diffSnap = (a, b) => Object.keys(a).filter((t) => JSON.stringify(a[t]) !== JSON.stringify(b[t]));
// 欄位層級差異（診斷用）：{ table: [[rowIndex, column, before, after], ...] }
function colDiff(a, b, tables) {
  const out = {};
  for (const t of tables) {
    const A = (a[t] && a[t].rows) || [], B = (b[t] && b[t].rows) || [];
    const L = []; const n = Math.max(A.length, B.length);
    for (let i = 0; i < n; i++) { const x = A[i] || {}, y = B[i] || {}; for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) if (JSON.stringify(x[k]) !== JSON.stringify(y[k])) L.push([i, k, x[k], y[k]]); }
    out[t] = L.slice(0, 12);
  }
  return out;
}

// 同版本重新啟動（對照組）：既有的啟動補齊（例如舊訂單 pickup_type 補值、發送中的補貨批次因重啟改為暫停）在任何重啟都會發生，
// 不屬於版本差異。每次切換版本前先以「目前版本」重啟一次，切換後的比對以對照組為基準，只留下真正由版本造成的差異。
async function controlRestart(root, D) { const s = await startAt(root, D.dbf, D.port, true); await sleep(2500); await s.stop(); }
const P_A = 701, P_B = 702;
const PRODUCTS = [[P_A, '測試脆豬腰', 0, 'available', { quota: 50 }], [P_B, '測試對照湯', 1, 'available', { quota: 50 }]];
const U = C45.U;

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 預訂截止：升級／回退與搬家資料保留 ══════════');
  console.log('ALR5：' + BASE + '\n候選：' + CAND);
  const started = new RealDate().toISOString();
  const running = [];
  const stopAll = async () => { for (const s of running.splice(0)) { try { await s.stop(); } catch {} } };
  try {
    // ── 來源資料庫：以 ALR5 建立資料 ──
    const SRC = await freshDb('pcdp-src', (db) => C45.seedStore(db, { products: PRODUCTS, members: 12, settings: { restock_notify_enabled: '1', line_preorder_days_limit: '14' } }));
    let S = await startAt(BASE, SRC.dbf, SRC.port); running.push(S);
    const cfg = (await pub(S, 'GET', '/api/product-demand/config')).json.data;
    const reg = async (S2, u, pid, qty) => { const r = await pub(S2, 'POST', '/api/product-demand/register', { member_session: sess(u), product_id: pid, desired_qty: qty, fulfillment_pref: 'any', notify_consent: true, consent_mode: cfg.subscribe_mode, consent_text_version: cfg.consent_text_version }); if (!r.json || !r.json.success) throw new Error('register ' + r.text.slice(0, 200)); };
    for (let i = 1; i <= 6; i++) await reg(S, U(i), P_A, i);
    await reg(S, U(7), P_B, 2);
    await pub(S, 'POST', '/api/product-demand/consent/revoke', { member_session: sess(U(5)), product_id: P_A });
    await pub(S, 'POST', '/api/product-demand/cancel', { member_session: sess(U(6)), product_id: P_A });
    // 補貨通知：批次 A 全部受理；批次 B（U7）LINE 回應 500 → 待重試（未完成工作）
    const sendBatch = async (S2, pid, mode, date) => {
      const pv = await adm(S2, 'POST', '/api/product-demand-admin/restock/preview', { product_id: pid, fulfillment_mode: mode, supply_date: date });
      if (!pv.json.success || !pv.json.data.can_send) throw new Error('preview ' + pv.text.slice(0, 300));
      const cf = await adm(S2, 'POST', `/api/product-demand-admin/restock/batches/${pv.json.data.batch_uuid}/confirm`, {});
      if (!cf.json.success) throw new Error('confirm ' + cf.text.slice(0, 200));
      for (let i = 0; i < 60; i++) { const d = await adm(S2, 'GET', `/api/product-demand-admin/restock/batches/${pv.json.data.batch_uuid}`); if (['completed', 'paused', 'sending'].includes(d.json.data.status) && (d.json.data.status !== 'sending' || i > 20)) return pv.json.data; await sleep(150); }
      return pv.json.data;
    };
    fs.writeFileSync(mf.ctrl, JSON.stringify({ default: '200' }));
    const bA = await sendBatch(S, P_A, 'takeout', TOMORROW);
    fs.writeFileSync(mf.ctrl, JSON.stringify({ default: '500' }));
    const bB = await sendBatch(S, P_B, 'takeout', TOMORROW);
    await sleep(800); fs.writeFileSync(mf.ctrl, JSON.stringify({ default: '200' }));
    const rt = new URL(bA.link_url).searchParams.get('rt');
    await pub(S, 'POST', '/api/product-demand/track/open', { rt, product_id: P_A, open_key: 'openkey0001', visitor_id: 'v_k1', session_id: 's_k1', member_session: sess(U(1)) });
    await pub(S, 'POST', '/api/analytics/events', { visitor_id: 'v_k1', session_id: 's_k1', event_name: 'add_to_cart', product_id: P_A, quantity: 1, metadata: { restock: { rt, open_key: 'openkey0001', event_key: 'evkey00001' } }, member_session: sess(U(1)) });
    const mkOrder = async (S2, u, pid, qty, pay) => { await sleep(1100); const r = await pub(S2, 'POST', '/api/line-orders', { customer_name: '搬家測試', customer_phone: '0912345678', order_type: 'takeout', pickup_date: TOMORROW, pickup_time: '12:00', payment_method: pay || 'cash', items: [{ product_id: pid, qty }], member_session: sess(u), analytics: { visitor_id: 'v_k1', session_id: 's_k1' } }); return r; };
    const o1 = await mkOrder(S, U(1), P_A, 1, 'cash');
    await adm(S, 'PATCH', `/api/line-orders/online/${o1.json.data.uuid}/status`, { status: 'completed' }).catch(() => null);
    const o2 = await mkOrder(S, U(2), P_A, 2, 'linepay'); // 訂購中（未付款）
    const mineOf = async (S2, u) => { const r = await pub(S2, 'POST', '/api/product-demand/mine', { member_session: sess(u) }); return (r.json && r.json.data || []).map((m) => ({ pid: m.product_id, q: m.desired_qty, st: m.status, cs: m.consent_status || m.consent_state || null, rc: m.reconfirm_required || null, settled: m.settled_qty, reserved: m.reserved_qty, exp: m.expires_at })); };
    const mineAll = async (S2) => { const o = {}; for (const i of [1, 2, 3, 4, 5, 6, 7]) o[i] = await mineOf(S2, U(i)); return o; };
    await sleep(500);
    const M0 = await mineAll(S);
    await S.stop(); running.length = 0;
    const SNAP0raw = await snapshot(SRC.dbf);
    await controlRestart(BASE, SRC); // 對照組：ALR5 → ALR5
    const SNAP0 = await snapshot(SRC.dbf);
    const CTRL0 = diffSnap(SNAP0raw, SNAP0); const CTRL0cols = colDiff(SNAP0raw, SNAP0, CTRL0);
    const consentsSrc = await dbq(SRC.dbf, 'SELECT line_user_id, product_id, status, reconfirm_required FROM product_demand_consents ORDER BY id');
    const linksSrc = await dbq(SRC.dbf, 'SELECT order_uuid, state, applied_qty FROM product_demand_order_links ORDER BY id');
    const deliveriesSrc = await dbq(SRC.dbf, 'SELECT status FROM restock_notify_deliveries ORDER BY id');
    await step('A0', 'G', 'ALR5 建立測試資料：登記 7 筆（含撤回同意、取消）、補貨批次 2 個（含未完成）、點擊／加購／訂單歸因、份數關聯（已完成＋訂購中）', async () => ({
      ok: SNAP0.product_demand_requests.n >= 7 && SNAP0.restock_notify_batches.n === 2 && SNAP0.restock_notify_clicks.n >= 1 && SNAP0.product_demand_order_links.n >= 2
        && consentsSrc.some((c) => c.status === 'revoked') && deliveriesSrc.some((d) => d.status !== 'accepted') && o1.status === 200 && o2.status === 200,
      detail: { SNAP0, control_restart_changes: CTRL0cols, cons: consentsSrc.map((c) => c.status), links: linksSrc.map((l) => l.state), dl: deliveriesSrc.map((d) => d.status), batches: [bA.batch_uuid && 'A', bB.batch_uuid && 'B'] } }));

    // ══════════ A：同一個資料庫 ALR5 → 候選 → ALR5 → 候選 ══════════
    S = await startAt(CAND, SRC.dbf, SRC.port); running.push(S); await sleep(2500);
    const M1 = await mineAll(S);
    const shop1 = (await pub(S, 'GET', '/api/line-shop')).json.data;
    await S.stop(); running.length = 0;
    const SNAP1 = await snapshot(SRC.dbf);
    await step('A1', 'G', 'ALR5 → 候選（只換程式）：登記人數／份數／有效期／會員／商品對應、同意（含撤回、不要求重新確認）、份數關聯、補貨通知全部紀錄逐列不變；本人清單相同；新規則預設關閉', async () => {
      const d = diffSnap(SNAP0, SNAP1);
      const cons1 = await dbq(SRC.dbf, 'SELECT line_user_id, product_id, status, reconfirm_required FROM product_demand_consents ORDER BY id');
      return { ok: d.length === 0 && JSON.stringify(M0) === JSON.stringify(M1) && JSON.stringify(cons1) === JSON.stringify(consentsSrc) && shop1.takeout_preorder_cutoff && shop1.takeout_preorder_cutoff.enabled === false,
        detail: { diff: d, cols: colDiff(SNAP0, SNAP1, d), mineSame: JSON.stringify(M0) === JSON.stringify(M1), rc: cons1.map((c) => c.reconfirm_required), pc: shop1.takeout_preorder_cutoff } };
    });
    S = await startAt(CAND, SRC.dbf, SRC.port); running.push(S);
    const put = await adm(S, 'PUT', '/api/settings', { takeout_preorder_cutoff_enabled: '1', takeout_preorder_cutoff_days_before: '1', takeout_preorder_cutoff_time: '22:00' });
    const o3 = await mkOrder(S, U(3), P_A, 1, 'cash');
    await sleep(400);
    const M2 = await mineAll(S);
    await S.stop(); running.length = 0;
    await controlRestart(CAND, SRC); // 對照組：候選 → 候選
    const SNAP2 = await snapshot(SRC.dbf);
    await step('A2', 'N', '候選版儲存外帶預訂截止（前 1 日 22:00）並在截止前成立新訂單', async () => ({ ok: put.status === 200 && o3.status === 200, detail: { put: put.status, o3: [o3.status, o3.json && o3.json.message] } }));

    S = await startAt(BASE, SRC.dbf, SRC.port); running.push(S); await sleep(2500);
    const SNAP3a = await snapshot(SRC.dbf); // 回退後、尚未有新操作
    const M3 = await mineAll(S);
    const o4 = await mkOrder(S, U(4), P_A, 1, 'cash');
    await sleep(400);
    const M3b = await mineAll(S); // 回退期間 ALR5 成立新訂單後的狀態（再升級時的比對基準）
    const set3 = await adm(S, 'GET', '/api/settings');
    await S.stop(); running.length = 0;
    await controlRestart(BASE, SRC); // 對照組：ALR5 → ALR5
    const SNAP3 = await snapshot(SRC.dbf);
    const pcRows = await dbq(SRC.dbf, "SELECT key, value FROM settings WHERE store_id=? AND key LIKE 'takeout_preorder_cutoff%' ORDER BY key", [STORE]);
    await step('A3', 'G', '候選 → 回退 ALR5（同一資料庫）：啟動正常、資料逐列不變、本人清單與升級前一致；ALR5 忽略新設定但不刪除（3 筆保留）；ALR5 可正常成立訂單', async () => {
      const d = diffSnap(SNAP2, SNAP3a);
      return { ok: d.length === 0 && JSON.stringify(M2) === JSON.stringify(M3) && o4.status === 200 && pcRows.length === 3 && set3.status === 200,
        detail: { diff: d, cols: colDiff(SNAP2, SNAP3a, d), mineSame: JSON.stringify(M2) === JSON.stringify(M3), o4: [o4.status, o4.json && o4.json.message], pcRows } };
    });
    await step('A3b', 'G', '回退後未被新訂單影響的登記（U5 撤回、U6 取消、U7 另一商品）與升級前完全相同', async () => {
      const pick = (M) => JSON.stringify([M[5], M[6], M[7]]);
      return { ok: pick(M0) === pick(M3), detail: { m0: pick(M0).slice(0, 300), m3: pick(M3).slice(0, 300) } };
    });
    S = await startAt(CAND, SRC.dbf, SRC.port); running.push(S); await sleep(2500);
    const shop4 = (await pub(S, 'GET', '/api/line-shop')).json.data;
    const M4 = await mineAll(S);
    await S.stop(); running.length = 0;
    const SNAP4 = await snapshot(SRC.dbf);
    await step('A4', 'G', '再升級候選版：資料逐列不變、本人清單與回退時相同；保存的預訂設定再次生效', async () => {
      const d = diffSnap(SNAP3, SNAP4);
      return { ok: d.length === 0 && JSON.stringify(M3b) === JSON.stringify(M4) && shop4.takeout_preorder_cutoff.enabled === true && shop4.takeout_preorder_cutoff.days_before === 1 && shop4.takeout_preorder_cutoff.time === '22:00',
        detail: { diff: d, cols: colDiff(SNAP3, SNAP4, d), pc: shop4.takeout_preorder_cutoff && [shop4.takeout_preorder_cutoff.enabled, shop4.takeout_preorder_cutoff.days_before, shop4.takeout_preorder_cutoff.time] } };
    });
    const linePushes0 = mf.calls().length;

    // ══════════ B：MBV2 匯出／匯入 ══════════
    S = await startAt(CAND, SRC.dbf, SRC.port); running.push(S);
    const srcBefore = await snapshot(SRC.dbf, [...TABLES, 'settings']);
    const cats = (await adm(S, 'GET', '/api/migration/v2/config')).json.categories.map((c) => c.key);
    const fullExp = await H.download(S.base, S.tok, '/api/migration/v2/export?mode=full');
    const selExp = await H.download(S.base, S.tok, '/api/migration/v2/export?categories=product_demand,restock_notify');
    const setExp = await H.download(S.base, S.tok, '/api/migration/v2/export?categories=settings');
    await S.stop(); running.length = 0;
    const srcAfter = await snapshot(SRC.dbf, [...TABLES, 'settings']);
    const fullDoc = JSON.parse(fullExp.buf.toString('utf8'));
    const tablesOf = (doc) => doc.tables || doc.data || {};
    await step('B0', 'G', '完整匯出與選擇性匯出都包含登記、同意、份數關聯與補貨通知（批次、逐筆、點擊、加購、歸因）；匯出不改動來源的業務資料', async () => {
      const T = tablesOf(fullDoc), Ts = tablesOf(JSON.parse(selExp.buf.toString('utf8')));
      const need = ['product_demand_requests', 'product_demand_consents', 'product_demand_order_links', 'restock_notify_batches', 'restock_notify_deliveries', 'restock_notify_clicks', 'restock_notify_cart_adds', 'restock_notify_order_attributions'];
      const okFull = need.every((t) => Array.isArray(T[t]) && T[t].length === SNAP4[t].n);
      const okSel = need.every((t) => Array.isArray(Ts[t]) && Ts[t].length === SNAP4[t].n);
      return { ok: fullExp.status === 200 && okFull && okSel && diffSnap(srcBefore, srcAfter).length === 0, detail: { full: need.map((t) => [t, (T[t] || []).length, SNAP4[t].n]), sel: need.map((t) => (Ts[t] || []).length), srcDiff: diffSnap(srcBefore, srcAfter), cats } };
    });
    await step('B0s', 'N', '「系統設定」分類匯出包含新預訂設定（3 個 key）；受保護設定（登入密碼、自動補貨通知開關）不匯出', async () => {
      const st = tablesOf(JSON.parse(setExp.buf.toString('utf8'))).settings || [];
      const keys = st.map((r) => r.key);
      return { ok: ['takeout_preorder_cutoff_enabled', 'takeout_preorder_cutoff_days_before', 'takeout_preorder_cutoff_time'].every((k) => keys.includes(k)) && !keys.includes('pos_password') && !keys.includes('restock_auto_notify_enabled'),
        detail: st.filter((r) => /preorder_cutoff/.test(r.key)) };
    });

    // B1：完整搬家到空資料庫（取代）
    const DST = await freshDb('pcdp-dst', null);
    let T = await startAt(CAND, DST.dbf, DST.port); running.push(T);
    const pushes1 = mf.calls().length;
    const up = await H.uploadRaw(T.base, T.tok, fullExp.buf, { name: 'full.json' });
    const pvOnly = await H.previewAndImport(T.base, T.tok, up.json.upload_id, { mode: 'replace', categories: cats, confirm_text: STORE, password: 'pw001', previewOnly: true });
    await sleep(300);
    const dstAfterPreview = await snapshot(DST.dbf, [...TABLES, 'settings']);
    const dstEmpty = await snapshot(DST.dbf, [...TABLES, 'settings']);
    const bad = await H.previewAndImport(T.base, T.tok, up.json.upload_id, { mode: 'replace', categories: cats, confirm_text: STORE, password: 'wrong-password' });
    await sleep(300);
    const dstAfterBad = await snapshot(DST.dbf, [...TABLES, 'settings']);
    const im = await H.previewAndImport(T.base, T.tok, up.json.upload_id, { mode: 'replace', categories: cats, confirm_text: STORE, password: 'pw001' });
    await T.stop(); running.length = 0;
    await step('B1p', 'G', '預覽不落地；密碼錯誤的取代匯入被拒且不寫入', async () => ({
      ok: !!pvOnly.preview && pvOnly.preview.status === 'done' && diffSnap(dstEmpty, dstAfterPreview).length === 0 && !(bad.import && bad.import.status === 'done') && diffSnap(dstEmpty, dstAfterBad).length === 0,
      detail: { pv: pvOnly.preview && pvOnly.preview.status, bad: bad.import ? bad.import.status : (bad.importResp && bad.importResp.status), d1: diffSnap(dstEmpty, dstAfterPreview), d2: diffSnap(dstEmpty, dstAfterBad) } }));
    const dReq = await dbq(DST.dbf, 'SELECT r.request_uuid, r.line_user_id, r.desired_qty, r.status, r.expires_at, r.settled_qty, p.product_uuid FROM product_demand_requests r LEFT JOIN products p ON p.id=r.product_id AND p.store_id=r.store_id ORDER BY r.request_uuid');
    const sReq = await dbq(SRC.dbf, 'SELECT r.request_uuid, r.line_user_id, r.desired_qty, r.status, r.expires_at, r.settled_qty, p.product_uuid FROM product_demand_requests r LEFT JOIN products p ON p.id=r.product_id AND p.store_id=r.store_id ORDER BY r.request_uuid');
    const dCons = await dbq(DST.dbf, 'SELECT line_user_id, product_id, status, reconfirm_required FROM product_demand_consents ORDER BY id');
    const dLinks = await dbq(DST.dbf, 'SELECT l.order_uuid, l.state, l.note, l.import_source, (SELECT COUNT(*) FROM orders o WHERE o.uuid=l.order_uuid) AS has_order FROM product_demand_order_links l ORDER BY l.id');
    const dDel = await dbq(DST.dbf, 'SELECT d.status, b.status AS bstatus FROM restock_notify_deliveries d JOIN restock_notify_batches b ON b.batch_uuid=d.batch_uuid ORDER BY d.id');
    const dMemb = await dbq(DST.dbf, 'SELECT COUNT(*) AS c FROM product_demand_requests r WHERE NOT EXISTS (SELECT 1 FROM line_members m WHERE m.store_id=r.store_id AND m.line_user_id=r.line_user_id)');
    const dSet = await dbq(DST.dbf, "SELECT key, value FROM settings WHERE store_id=? AND key LIKE 'takeout_preorder_cutoff%' ORDER BY key", [STORE]);
    const dCnt = await snapshot(DST.dbf);
    await step('B1', 'G', '完整搬家到空資料庫：登記（份數、有效期、狀態、已完成份數）逐筆相同，商品以穩定識別對應、會員都存在；補貨通知各表筆數相同', async () => ({
      ok: im.import && im.import.status === 'done' && JSON.stringify(dReq) === JSON.stringify(sReq) && dReq.every((r) => !!r.product_uuid) && dMemb[0].c === 0
        && ['restock_notify_batches', 'restock_notify_deliveries', 'restock_notify_clicks', 'restock_notify_cart_adds', 'restock_notify_order_attributions', 'product_demand_consents', 'product_demand_order_links'].every((t) => dCnt[t].n === SNAP4[t].n),
      detail: { st: im.import && im.import.status, err: im.import && im.import.error, same: JSON.stringify(dReq) === JSON.stringify(sReq), n: [dReq.length, sReq.length], memb: dMemb[0].c, cnt: Object.fromEntries(Object.entries(dCnt).map(([k, v]) => [k, [v && v.n, SNAP4[k] && SNAP4[k].n]])) } }));
    await step('B2', 'G', '搬家語意：匯入的有效同意一律要求重新確認（不直接可發送）、撤回仍為撤回；未完成的通知工作暫停且匯入／重啟後不發送；份數關聯保留歷史（訂購中改待核對、標記匯入來源、對應訂單存在）', async () => {
      T = await startAt(CAND, DST.dbf, DST.port); running.push(T); await sleep(3500); await T.stop(); running.length = 0;
      const pushes2 = mf.calls().length;
      const granted = dCons.filter((c) => c.status === 'granted');
      return { ok: granted.length > 0 && granted.every((c) => Number(c.reconfirm_required) === 1) && dCons.some((c) => c.status === 'revoked')
          && dDel.filter((d) => !['accepted', 'failed'].includes(d.status)).every((d) => d.bstatus === 'paused' || /paused|held|unknown/.test(d.status)) && pushes2 === pushes1
          && dLinks.length === SNAP4.product_demand_order_links.n && dLinks.every((l) => /^import:/.test(l.import_source || '') && l.has_order === 1) && !dLinks.some((l) => l.state === 'reserved') && dLinks.some((l) => l.state === 'review' && l.note === 'imported_reserved'),
        detail: { cons: dCons.map((c) => `${c.status}/${c.reconfirm_required}`), del: dDel, pushes: [pushes1, pushes2], links: dLinks.map((l) => [l.state, l.note, (l.import_source || '').slice(0, 7), l.has_order]) } };
    });
    await step('B3', 'N', '新預訂設定隨「系統設定」分類搬到空資料庫（取代模式），值與來源相同', async () => ({
      ok: dSet.length === 3 && dSet.find((r) => r.key === 'takeout_preorder_cutoff_time').value === '22:00' && dSet.find((r) => r.key === 'takeout_preorder_cutoff_enabled').value === '1', detail: dSet }));

    // B4：選擇性匯入到已有資料的店（合併）＋重複合併＋撤回不復活
    const MRG = await freshDb('pcdp-mrg', (db) => C45.seedStore(db, { products: PRODUCTS, members: 12, settings: { restock_notify_enabled: '1', takeout_preorder_cutoff_enabled: '1', takeout_preorder_cutoff_days_before: '2', takeout_preorder_cutoff_time: '18:00' } }));
    T = await startAt(CAND, MRG.dbf, MRG.port); running.push(T);
    const cfgT = (await pub(T, 'GET', '/api/product-demand/config')).json.data;
    const own = await pub(T, 'POST', '/api/product-demand/register', { member_session: sess(U(9)), product_id: P_A, desired_qty: 4, fulfillment_pref: 'any', notify_consent: true, consent_mode: cfgT.subscribe_mode, consent_text_version: cfgT.consent_text_version });
    const ownU1 = await pub(T, 'POST', '/api/product-demand/register', { member_session: sess(U(1)), product_id: P_A, desired_qty: 9, fulfillment_pref: 'any' });
    await sleep(300);
    const ownRow0 = (await dbq(MRG.dbf, 'SELECT desired_qty, status FROM product_demand_requests WHERE line_user_id=? AND product_id=?', [U(9), P_A]))[0];
    const ownU1Row0 = (await dbq(MRG.dbf, 'SELECT request_uuid, desired_qty, status FROM product_demand_requests WHERE line_user_id=? AND product_id=? AND status=?', [U(1), P_A, 'active']))[0];
    const upS = await H.uploadRaw(T.base, T.tok, selExp.buf, { name: 'sel.json' });
    const m1 = await H.previewAndImport(T.base, T.tok, upS.json.upload_id, { mode: 'merge', categories: ['product_demand', 'restock_notify'] });
    const after1 = await snapshot(MRG.dbf);
    // 匯入後，目標店撤回 U3 的同意；再匯入同一份檔案
    await pub(T, 'POST', '/api/product-demand/consent/revoke', { member_session: sess(U(3)), product_id: P_A });
    await sleep(300);
    const u3c1 = await dbq(MRG.dbf, 'SELECT status FROM product_demand_consents WHERE line_user_id=? AND product_id=? ORDER BY id DESC LIMIT 1', [U(3), P_A]);
    const upS2 = await H.uploadRaw(T.base, T.tok, selExp.buf, { name: 'sel2.json' });
    const m2 = await H.previewAndImport(T.base, T.tok, upS2.json.upload_id, { mode: 'merge', categories: ['product_demand', 'restock_notify'] });
    await T.stop(); running.length = 0;
    const after2 = await snapshot(MRG.dbf);
    const u3c2 = await dbq(MRG.dbf, 'SELECT status FROM product_demand_consents WHERE line_user_id=? AND product_id=? ORDER BY id DESC LIMIT 1', [U(3), P_A]);
    const ownRow1 = (await dbq(MRG.dbf, 'SELECT desired_qty, status FROM product_demand_requests WHERE line_user_id=? AND product_id=?', [U(9), P_A]))[0];
    const ownU1Row1 = (await dbq(MRG.dbf, 'SELECT request_uuid, desired_qty, status FROM product_demand_requests WHERE request_uuid=?', [ownU1Row0 && ownU1Row0.request_uuid]))[0];
    await step('B4', 'G', '選擇性合併匯入：保護目標店原有有效登記（U9、同一會員 U1 的目前登記都不被覆蓋）；重複匯入不新增重複資料；目標店撤回的同意不因再次匯入而復活', async () => {
      const keys = ['product_demand_requests', 'product_demand_consents', 'product_demand_order_links', 'restock_notify_batches', 'restock_notify_deliveries', 'restock_notify_clicks', 'restock_notify_cart_adds'];
      const dup = keys.filter((k) => k !== 'product_demand_consents' && after1[k].n !== after2[k].n);
      return { ok: own.json && own.json.success && m1.import && m1.import.status === 'done' && m2.import && m2.import.status === 'done' && JSON.stringify(ownRow0) === JSON.stringify(ownRow1)
          && JSON.stringify(ownU1Row0) === JSON.stringify(ownU1Row1) && dup.length === 0 && u3c1[0] && u3c1[0].status === 'revoked' && u3c2[0].status === 'revoked',
        detail: { m1: m1.import && [m1.import.status, m1.import.error], m2: m2.import && [m2.import.status, m2.import.error], own: [ownRow0, ownRow1], u1: [ownU1Row0, ownU1Row1], dup, cnt: keys.map((k) => [k, after1[k].n, after2[k].n]), u3: [u3c1[0], u3c2[0]] } };
    });

    // B5：系統設定分類的合併規則（既有規則：合併只補目標店沒有的 key、既有值不覆蓋；完整取代需完整備份＋全部分類，見 B3）
    T = await startAt(CAND, MRG.dbf, MRG.port); running.push(T);
    const upT = await H.uploadRaw(T.base, T.tok, setExp.buf, { name: 'set.json' });
    const sm = await H.previewAndImport(T.base, T.tok, upT.json.upload_id, { mode: 'merge', categories: ['settings'] });
    await T.stop(); running.length = 0;
    const afterMerge = await dbq(MRG.dbf, "SELECT key, value FROM settings WHERE store_id=? AND key LIKE 'takeout_preorder_cutoff%' ORDER BY key", [STORE]);
    const NEWT = await freshDb('pcdp-set', (db) => C45.seedStore(db, { products: PRODUCTS, members: 2 }));
    T = await startAt(CAND, NEWT.dbf, NEWT.port); running.push(T);
    const pw0 = await dbq(NEWT.dbf, "SELECT value FROM settings WHERE store_id=? AND key='pos_password'", [STORE]);
    const upN = await H.uploadRaw(T.base, T.tok, setExp.buf, { name: 'set-new.json' });
    const sn = await H.previewAndImport(T.base, T.tok, upN.json.upload_id, { mode: 'merge', categories: ['settings'] });
    await sleep(300);
    const shopN = (await pub(T, 'GET', '/api/line-shop')).json.data;
    await T.stop(); running.length = 0;
    const afterNew = await dbq(NEWT.dbf, "SELECT key, value FROM settings WHERE store_id=? AND key LIKE 'takeout_preorder_cutoff%' ORDER BY key", [STORE]);
    const pw1 = await dbq(NEWT.dbf, "SELECT value FROM settings WHERE store_id=? AND key='pos_password'", [STORE]);
    await step('B5', 'N', '預訂設定依既有「系統設定」合併規則搬移：目標店已有值（前 2 日 18:00）→ 不被覆蓋；目標店沒有 → 補上來源值（前 1 日 22:00）並立即生效；登入密碼不受影響', async () => {
      const v = (rows, k) => (rows.find((r) => r.key === k) || {}).value;
      return { ok: sm.import && sm.import.status === 'done' && sn.import && sn.import.status === 'done'
          && v(afterMerge, 'takeout_preorder_cutoff_days_before') === '2' && v(afterMerge, 'takeout_preorder_cutoff_time') === '18:00'
          && v(afterNew, 'takeout_preorder_cutoff_enabled') === '1' && v(afterNew, 'takeout_preorder_cutoff_days_before') === '1' && v(afterNew, 'takeout_preorder_cutoff_time') === '22:00'
          && shopN.takeout_preorder_cutoff.enabled === true && shopN.takeout_preorder_cutoff.time === '22:00' && JSON.stringify(pw0) === JSON.stringify(pw1),
        detail: { merge: afterMerge, added: afterNew, st: [sm.import && sm.import.status, sn.import && sn.import.status], pwSame: JSON.stringify(pw0) === JSON.stringify(pw1) } };
    });
    await step('Z1', 'G', '真實 LINE 呼叫 0；匯入、重啟過程沒有新的（替身）推播', async () => ({ ok: mf.real() === 0 && mf.calls().length === pushes1, detail: { real: mf.real(), calls: [linePushes0, pushes1, mf.calls().length] } }));
  } finally { await stopAll(); }
  const sum = { total: RESULTS.length, pass: RESULTS.filter((r) => r.ok).length, fail: RESULTS.filter((r) => !r.ok).length };
  console.log(`\n合計 ${sum.pass}／${sum.total} 通過`);
  if (OUT) fs.writeFileSync(OUT, JSON.stringify({ base: BASE, cand: CAND, started, finished: new RealDate().toISOString(), summary: sum, results: RESULTS }, null, 1));
  process.exit(sum.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
