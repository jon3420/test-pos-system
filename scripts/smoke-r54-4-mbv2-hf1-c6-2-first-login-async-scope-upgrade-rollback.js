#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-first-login-async-scope-upgrade-rollback.js
// R54.4／MBV2-HF1-C6.2 首次登入非同步操作防護補修：同一資料庫檔
//   PAYMENT_AUTH_CONVERSION_ASYNC_SCOPE_FIX（本輪基準）→ 本輪 → 回退基準 → 再升級本輪（每一步真實停機與啟動）
//   由上一輪升級／回退腳本改寫：本輪只改兩個顧客頁的前端身分觀察，基準本身已有付款授權修正，
//   因此回退步驟改為確認「授權修正仍在（剛建立訂單只有 order_uuid → 403）」；首次登入缺口是前端行為，回退後會恢復（見新驗收的基準結果）。
//   R546U_OLD_ROOT=<未修改 PAYMENT_AUTH_CONVERSION_ASYNC_SCOPE_FIX 程式根目錄>：必填。
//   核對：訂單、付款嘗試、交易識別、登記週期與份數、待辦、游標、通知紀錄與 retry key 沒有遺失或重複套用；本輪沒有結構變更；
//         本輪建立的付款嘗試回退後仍能由舊版完成且只扣減一次；回退後基準的 30 分鐘免驗缺口重新出現（如實記錄，不代表基準可部署）。
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const RealDate = Date;
const TP = (h, m) => { const now = RealDate.now(); const tp = new Date(now + 8 * 3600e3); const cur = tp.getUTCHours() * 3600e3 + tp.getUTCMinutes() * 60e3 + tp.getUTCSeconds() * 1e3 + tp.getUTCMilliseconds(); return String(h * 3600e3 + m * 60e3 - cur); };
if (process.env.C4_CLOCK_OFFSET_MS === undefined) process.env.C4_CLOCK_OFFSET_MS = '0'; void TP;
require('./lib/c4-test-clock');
const C45 = require('./lib/c45-common');
const Seed = require('./lib/mbv2-seed');
const { H, STORE, U, sleep } = C45;
const { assert } = H;

const OLD = process.env.R546U_OLD_ROOT || '';
if (!OLD || !fs.existsSync(path.join(OLD, 'server.js'))) { console.log('需要 R546U_OLD_ROOT（未修改 PAYMENT_AUTH_CONVERSION_ASYNC_SCOPE_FIX 程式根目錄）'); process.exit(2); }
const NEW = H.ROOT;
const OFF = process.env.C4_CLOCK_OFFSET_MS;
const LIB = path.join(__dirname, 'lib');
const dir = H.tmpDir('r546u');
const dbf = path.join(dir, 'pos.db');
const mf = C45.lineMockFiles('r546u');
const LP = { ctrl: path.join(dir, 'lp.json'), state: path.join(dir, 'lps.json'), log: path.join(dir, 'lp.jsonl'), real: path.join(dir, 'real.txt'), unexpected: path.join(dir, 'unx.txt') };
fs.writeFileSync(LP.ctrl, '{}'); fs.writeFileSync(LP.state, JSON.stringify({ tx: {} })); fs.writeFileSync(LP.log, ''); fs.writeFileSync(LP.real, ''); fs.writeFileSync(LP.unexpected, '');
const lpCtrl = (o) => fs.writeFileSync(LP.ctrl, JSON.stringify(o || {}));
const lpCalls = () => fs.readFileSync(LP.log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const MSPATH = path.join(NEW, 'utils', 'lineMemberSession.js');
const SESS = new Map();
const S = (u) => { if (!SESS.has(u)) SESS.set(u, execFileSync(process.execPath, ['-r', path.join(LIB, 'c4-test-clock.js'), '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`],
  { env: { ...process.env, C4_CLOCK_OFFSET_MS: String(OFF) } }).toString()); return SESS.get(u); };
const PRODUCTS = Array.from({ length: 6 }, (_, i) => [801 + i, '測試品' + (801 + i), i, 'available', { quota: 200, price: 60 + i }]);
const POPUP_SETTINGS = { version: 1, methods: { cash: { enabled: true, description: '' }, linepay: { enabled: true, description: '' }, transfer: { enabled: false, description: '' }, credit_card: { enabled: false, description: '' }, platform: { enabled: false, description: '' } },
  customer_choice: true, online_only: false, default_method: 'linepay', timeout_minutes: 60, allow_fallback_cash: true, expire_cancel_release: true };
let port = 0;
async function start(root, noLogin) {
  if (!port) { const net = require('net'); port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); }); }
  const args = ['-r', path.join(LIB, 'c4-test-clock.js'), '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), '-r', path.join(LIB, 'c54-linepay-mock.js'), 'server.js'];
  const env = { ...process.env, PORT: String(port), POS_DB_PATH: dbf, MIGRATION_TMP_DIR: path.join(dir, 'uploads'), C4_CLOCK_OFFSET_MS: String(OFF), GOOGLE_MAPS_SERVER_KEY: 'test-only-key', TZ: 'Asia/Taipei',
    HF1C3_PUSH_COUNT_FILE: mf.push, C4_LINE_MOCK_CTRL: mf.ctrl, C4_LINE_MOCK_STATE: mf.state, C4_LINE_MOCK_LOG: mf.log,
    C51_LINEPAY_CTRL: LP.ctrl, C51_LINEPAY_STATE: LP.state, C51_LINEPAY_LOG: LP.log, C51_LINEPAY_REAL: LP.real, C53_LINEPAY_UNEXPECTED: LP.unexpected, PD_SETTLE_SWEEP_MS: '1500' };
  delete env.DB_PATH;
  // 舊版樹沒有本輪測試替身時，使用本輪 scripts/lib（只是測試 preload，不是受測程式）
  const proc = spawn(process.execPath, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) { try { const r = await fetch(base + '/api/health'); if (r.ok) break; } catch {} if (proc.exitCode != null) throw new Error('exited: ' + log.slice(-1500)); if (i > 400) throw new Error('start timeout'); await sleep(150); }
  const tok = noLogin ? null : await H.login(base, STORE, 'pw001');
  return { proc, base, tok, getLog: () => log, stop: () => new Promise((res) => { if (proc.exitCode != null || proc.signalCode) return res(); proc.once('exit', () => res()); proc.kill('SIGTERM'); setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} }, 5000); }) };
}
const q = async (sql, params) => { for (let i = 0; ; i++) { await sleep(100 + i * 250); let db = null; try { db = await H.openDbFile(dbf); return H.q(db, sql, params); } catch (e) { if (i >= 6) throw e; } finally { try { if (db) db.close(); } catch {} } } };
const fx = async (fn) => { const db = await H.openDbFile(dbf); try { fn(db); H.saveDbFile(db, dbf); } finally { db.close(); } };
const schemaHash = async () => { const db = await H.openDbFile(dbf); try { return H.sha(JSON.stringify(H.q(db, "SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name"))); } finally { db.close(); } };

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 首次登入非同步操作防護 升級／回退／再升級 驗收 ══════════');
  console.log('本輪：' + NEW + '\n基準（PAYMENT_AUTH_CONVERSION_ASYNC_SCOPE_FIX）：' + OLD);
  let srv = null;
  try {
    srv = await start(OLD, true); await srv.stop();
    await fx((db) => { Seed.seedStore001(db); C45.seedStore(db, { products: PRODUCTS, settings: { restock_notify_enabled: '1' } });
      db.run("INSERT OR REPLACE INTO payment_gateways (store_id,name,code,is_active,mode,merchant_id,secret_key) VALUES ('store_001','LINE Pay','linepay',1,'test','test-channel-r546u','test-secret-r546u')");
      db.run("INSERT OR REPLACE INTO settings (store_id,key,value) VALUES ('store_001','line_payment_linepay_enabled','1'),('store_001','popup_pickup_enabled','1')");
      db.run("INSERT OR REPLACE INTO settings (store_id,key,value) VALUES ('store_001','popup_payment_settings',?)", [JSON.stringify(POPUP_SETTINGS)]);
      const rr = db.exec("SELECT features FROM licenses WHERE store_id='store_001'");
      if (rr[0] && rr[0].values[0]) { const f = JSON.parse(rr[0].values[0][0] || '{}'); Object.assign(f, { line_order: true, payment_api: true }); db.run("UPDATE licenses SET features=? WHERE store_id='store_001'", [JSON.stringify(f)]); } });
    srv = await start(OLD);
    let pub = (m, p, b) => C45.pub(srv.base, m, p, b);
    let adm = (m, p, b) => H.api(srv.base, srv.tok, m, p, b);
    const tomorrow = new Date(Date.now() + 8 * 3600e3 + 86400e3).toISOString().slice(0, 10);
    const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
    const dayPlus = (n) => new Date(Date.now() + 8 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
    const reg = async (u, pid, qty, extra = {}) => { const r = await pub('POST', '/api/product-demand/register', { member_session: S(u), product_id: pid, desired_qty: qty, fulfillment_pref: 'any', ...extra }); if (!r.json || !r.json.success) throw new Error('reg ' + r.text); return r.json.data.request; };
    const order = async (u, items, pay = 'cash') => { await sleep(1100); const r = await pub('POST', '/api/line-orders', { customer_name: '測試', customer_phone: '0912345678', order_type: 'takeout', pickup_date: tomorrow, pickup_time: '12:00', payment_method: pay, items: items.map(([pid, qty]) => ({ product_id: pid, qty })), member_session: S(u) }); if (!r.json || !r.json.success) throw new Error('order ' + r.text.slice(0, 200)); return r.json.data; };
    const lpReq = async (uuid, body = {}) => { const before = lpCalls().length; const r = await pub('POST', '/api/linepay/request', { order_uuid: uuid, ...body }); return { status: r.status, call: lpCalls().slice(before).filter((c) => /\/request$/.test(c.uri)).pop() }; };
    const cb = async (call) => { const u = new URL(call.confirmUrl); const r = await fetch(`${srv.base}${u.pathname}?${u.searchParams.toString()}&transactionId=${call.tx}&orderId=${encodeURIComponent(call.orderId)}`, { redirect: 'manual' }); return r.headers.get('location') || ''; };
    // 基準資料：登記＋現金訂單、LINE Pay 已付款、LINE Pay 確定失敗（尚未付款、有登記訂購中）、通知批次（逐筆與 retry key）、快閃付款失敗（保留名額）
    await reg(U(1), 802, 5); await order(U(1), [[802, 2]]);
    const oPaid = await order(U(2), [[803, 3]], 'linepay'); { const r = await lpReq(oPaid.uuid, { action_token: oPaid.order_action_token }); await cb(r.call); }
    await reg(U(4), 804, 5);
    const oFail = await order(U(4), [[804, 3]], 'linepay'); { lpCtrl({ confirm: '1142' }); const r = await lpReq(oFail.uuid, { action_token: oFail.order_action_token }); await cb(r.call); lpCtrl({}); }
    for (const i of [11, 12]) await reg(U(i), 805, 1, { notify_consent: true, consent_mode: 'opt_in', consent_text_version: 'restock-notify-c4-v1' });
    const pv = await adm('POST', '/api/product-demand-admin/restock/preview', { product_id: 805, fulfillment_mode: 'takeout', supply_date: today });
    if (pv.json && pv.json.success && pv.json.data.can_send) { await adm('POST', `/api/product-demand-admin/restock/batches/${pv.json.data.batch_uuid}/confirm`, {}); await sleep(2500); }
    const camp = await adm('POST', '/api/popup-pickup/campaigns', { name: 'U 快閃', status: 'published' });
    const loc = await adm('POST', '/api/popup-pickup/locations', { name: 'U 地點', address: '台北市中正區測試路1號', lat: 25.04, lng: 121.51 });
    const sess = await adm('POST', '/api/popup-pickup/sessions', { campaign_id: camp.json.data.id, name: 'U 場次', status: 'published', pickup_date: dayPlus(2), pickup_start_time: '17:00', pickup_end_time: '19:00',
      order_open_at: '2026-01-01T00:00', order_cutoff_at: dayPlus(1) + 'T23:00', location_id: loc.json.data.id, product_scope: 'all_takeout', max_orders: 500 });
    const pr = await fetch(`${srv.base}/api/line-orders/popup-checkout`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'u' + Date.now() }, body: JSON.stringify({ popup_session_public_code: sess.json.data.public_code, customer_name: '快閃', customer_phone: '0911000999', payment_method: 'linepay', items: [{ product_id: 801, qty: 1 }] }) });
    const pop = (await pr.json()).data;
    { const before = lpCalls().length; await fetch(`${srv.base}/api/line-orders/popup-payment/linepay-request`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: pop.payment.token }) }); const call = lpCalls().slice(before).filter((c) => /request$/.test(c.uri)).pop(); lpCtrl({ confirm: '1142' }); await cb(call); lpCtrl({}); }
    await sleep(2500); await srv.stop();
    let MAXROW = 0;
    const mine = async (u, pid) => { const r = await pub('POST', '/api/product-demand/mine', { member_session: S(u) }); const list = (r.json && r.json.success && r.json.data && (r.json.data.items || r.json.data.requests || r.json.data)) || []; const arr = Array.isArray(list) ? list : Object.values(list); return arr.find((m) => Number(m.product_id) === Number(pid)) || null; };
    const snap = async () => ({
      req: H.sha(JSON.stringify(await q('SELECT request_uuid, status, settled_qty, expires_at, cycle_no FROM product_demand_requests ORDER BY id'))),
      links: H.sha(JSON.stringify(await q('SELECT id, state, applied_qty, order_qty, request_uuid FROM product_demand_order_links ORDER BY id'))),
      tasks: H.sha(JSON.stringify(await q('SELECT id, kind, state, prior_order_status, attempts, result FROM product_demand_settle_tasks ORDER BY id'))),
      orders: H.sha(JSON.stringify(await q('SELECT id, uuid, order_number, payment_method, payment_status, order_status, status, total FROM orders WHERE rowid <= ? ORDER BY id', [MAXROW]))),
      attempts: JSON.stringify(await q('SELECT id, attempt_uuid, order_uuid, status, transaction_id FROM linepay_payment_attempts ORDER BY id')),
      // 游標：比對位置（name、last_id）；updated_at 是每次掃描的心跳時間，不是資料
      cursors: JSON.stringify(await q('SELECT name, last_id FROM product_demand_sweep_cursors ORDER BY name')),
      popup: H.sha(JSON.stringify(await q('SELECT attempt_id, status, failure_basis FROM popup_payment_attempts ORDER BY attempt_id'))),
      batches: H.sha(JSON.stringify(await q('SELECT * FROM restock_notify_batches ORDER BY id'))),
      deliveries: JSON.stringify(await q('SELECT delivery_uuid, status, retry_key FROM restock_notify_deliveries ORDER BY delivery_uuid')),
    });
    const KEYS = ['req', 'links', 'tasks', 'orders', 'attempts', 'popup', 'batches', 'deliveries', 'cursors'];
    const diff = (a, b) => KEYS.filter((k) => a[k] !== b[k]);
    // 游標只能前進（處理了新資料），不得倒退或遺失
    const curOk = (a, b) => { const A = JSON.parse(a.cursors); const B = JSON.parse(b.cursors); return A.every((x) => { const y = B.find((z) => z.name === x.name); return y && Number(y.last_id) >= Number(x.last_id); }); };
    srv = await start(OLD, true); await sleep(3500); await srv.stop();
    MAXROW = (await q('SELECT MAX(rowid) AS m FROM orders'))[0].m; // 升級前既有訂單（之後新建的訂單另計）
    const S0 = await snap(); const h0 = await schemaHash();
    const nd = JSON.parse(S0.deliveries).length;
    assert(nd === 2 && JSON.parse(S0.attempts).length === 2, 'U0 [API][BOOT] 基準：通知逐筆 2 筆（retry key）、LINE Pay 付款嘗試 2 筆（已付款 1、確定失敗 1）、快閃付款失敗保留名額', JSON.stringify({ nd, att: JSON.parse(S0.attempts).map((a) => a.status) }));

    // ── 升級：本輪 ──
    srv = await start(NEW); pub = (m, p, b) => C45.pub(srv.base, m, p, b); adm = (m, p, b) => H.api(srv.base, srv.tok, m, p, b);
    await sleep(3500);
    const S1a = await snap(); const h1 = await schemaHash();
    const shop0 = await pub('GET', '/api/line-shop');
    const put = await adm('PUT', '/api/settings', { line_order_add_mode: 'detail_first' });
    const shop1 = await pub('GET', '/api/line-shop');
    const noCred = await pub('POST', '/api/linepay/request', { order_uuid: oFail.uuid });
    const repay = await lpReq(oFail.uuid, { member_session: S(U(4)) }); // 升級前建立的訂單：以同一會員授權
    // 本輪：剛建立的訂單只有 order_uuid → 403（基準的 30 分鐘免驗已移除）；持有下單憑證 → 200
    const oFresh = await order(U(6), [[801, 1]], 'linepay');
    const freshBare = await pub('POST', '/api/linepay/request', { order_uuid: oFresh.uuid });
    const dash = await adm('GET', `/api/analytics/dashboard?preset=single&date=${today}`);
    await sleep(1500); await srv.stop();
    const S1 = await snap();
    const a1 = JSON.parse(S1.attempts);
    // 既有 C6.2 規則：重新發起付款時，原訂單的登記關聯回到「訂購中」（不新增關聯、份數不重複）
    const lk1 = await q('SELECT state, applied_qty, order_qty FROM product_demand_order_links WHERE order_uuid=?', [oFail.uuid]);
    const nLinks0 = (await q('SELECT COUNT(*) AS c FROM product_demand_order_links'))[0].c;
    assert(diff(S0, S1a).length === 0 && h1 === h0 && shop0.json.data.line_order_add_mode === 'quick_add' && put.status === 200 && shop1.json.data.line_order_add_mode === 'detail_first'
      && noCred.status === 403 && repay.status === 200 && freshBare.status === 403 && a1.length === 3 && a1[2].status === 'requested' && dash.json && dash.json.conversion_v2 && dash.json.conversion_v2.global
      && dash.json.conversion_v2.meta.version === 'r54-4-c6-2-v2' && dash.json.conversion_v2.global.records && dash.json.conversion_v2.global.records.count >= 3
      && ['req', 'tasks', 'orders', 'popup', 'batches', 'deliveries'].every((k) => S1[k] === S0[k]) && lk1.length === 1 && Number(lk1[0].order_qty) === 3,
    'U1 [BOOT][API][DB] 升級本輪：啟動不改任何既有資料、沒有結構變更；升級前的未付款訂單無證明 403、同一會員可重新付款（新增 1 筆付款嘗試；登記關聯依既有規則回到訂購中、不新增關聯）；剛建立的訂單只有 order_uuid 也 403；分析改用 v2（建立紀錄／有效成立分開）；份數、待辦、游標、訂單、通知與 retry key 不變',
    JSON.stringify({ startDiff: diff(S0, S1a), schema: h1 === h0, d0: shop0.json && shop0.json.data.line_order_add_mode, put: put.status, d1: shop1.json && shop1.json.data.line_order_add_mode, noCred: noCred.status, repay: repay.status, freshBare: freshBare.status, ver: dash.json && dash.json.conversion_v2 && dash.json.conversion_v2.meta.version, rec: dash.json && dash.json.conversion_v2 && dash.json.conversion_v2.global.records, att: a1.map((a) => a.status), changed: diff(S0, S1), lk1, nLinks0 }));

    // ── 回退：基準 ──
    srv = await start(OLD); pub = (m, p, b) => C45.pub(srv.base, m, p, b); adm = (m, p, b) => H.api(srv.base, srv.tok, m, p, b);
    await sleep(2500);
    const shopR = await pub('GET', '/api/line-shop');
    const keyRow = await q("SELECT value FROM settings WHERE store_id='store_001' AND key='line_order_add_mode'");
    const locR = await cb(repay.call); // 本輪建立的付款嘗試，在回退版本完成付款
    const locR2 = await cb(repay.call); // 重複 callback
    await sleep(3500);
    const mR = await mine(U(4), 804);
    const oNew = await order(U(5), [[801, 1]]); // 回退版本照常下單
    // 本輪基準已有付款授權修正：回退後剛建立的 LINE Pay 訂單只有 order_uuid 仍 403（首次登入缺口是前端行為，不在此驗證）
    const oGap = await order(U(7), [[801, 1]], 'linepay');
    const gap = await pub('POST', '/api/linepay/request', { order_uuid: oGap.uuid });
    await sleep(1500); await srv.stop();
    const S2 = await snap(); const h2 = await schemaHash();
    const x = (await q('SELECT payment_status FROM orders WHERE uuid=?', [oFail.uuid]))[0];
    const confirms = lpCalls().filter((c) => /\/confirm$/.test(c.uri) && c.uri.includes(String(repay.call.tx))).length;
    assert(/linepay=success/.test(locR) && x.payment_status === 'paid' && confirms === 1 && mR && Number(mR.settled_qty) === 3 && keyRow.length === 1 && keyRow[0].value === 'detail_first'
      && shopR.json && shopR.json.success && h2 === h0 && S2.deliveries === S0.deliveries && S2.batches === S0.batches && curOk(S1, S2) && !!oNew.uuid && gap.status === 403,
    'U2 [BOOT][API][DB] 回退基準：本輪建立的付款嘗試可由舊版完成（Confirm 1 次，重複 callback 不重複）、登記已完成 3 只扣一次；新設定鍵保留；舊版照常下單；通知與 retry key 不變、游標只前進不倒退；沒有結構變更；回退基準仍保留付款授權修正（剛建立訂單只有 order_uuid → 403）；回退後首次登入的前端缺口恢復（新驗收基準結果）',
    JSON.stringify({ gap: gap.status, d20: diff(S0, S2), cur: [S1.cursors, S2.cursors], locR: locR.slice(0, 60), locR2: locR2.slice(0, 60), pay: x.payment_status, confirms, mR: mR && { s: mR.settled_qty, r: mR.reserved_qty }, keyRow, oldShopHasKey: !!(shopR.json && shopR.json.data && 'line_order_add_mode' in shopR.json.data) }));

    // ── 再升級：本輪 ──
    srv = await start(NEW, true); await sleep(3500); await srv.stop();
    srv = await start(NEW); pub = (m, p, b) => C45.pub(srv.base, m, p, b);
    await sleep(3000);
    const shop3 = await pub('GET', '/api/line-shop');
    const q3 = await pub('POST', '/api/line-orders/query', { order_ref: oFail.uuid });
    const m3 = await mine(U(4), 804);
    const oFresh3 = await order(U(8), [[801, 1]], 'linepay');
    const fresh3 = await pub('POST', '/api/linepay/request', { order_uuid: oFresh3.uuid });
    await srv.stop();
    const S3 = await snap(); const h3 = await schemaHash();
    const dupLinks = Number((await q('SELECT COUNT(*) AS c FROM (SELECT order_uuid, request_uuid, COUNT(*) AS n FROM product_demand_order_links GROUP BY order_uuid, request_uuid HAVING n > 1)'))[0].c);
    assert(fresh3.status === 403 && diff(S2, S3).filter((k) => k !== 'orders' && k !== 'links' && k !== 'req').length === 0 && h3 === h0 && shop3.json.data.line_order_add_mode === 'detail_first' && q3.json && q3.json.orders[0].payment_display.state === 'paid' && q3.json.orders[0].payment_display.can_repay === false
      && m3 && Number(m3.settled_qty) === 3 && dupLinks === 0 && JSON.parse(S3.deliveries).every((d, i) => d.retry_key === JSON.parse(S0.deliveries)[i].retry_key) && mf.real() === 0
      && fs.readFileSync(LP.real, 'utf8').trim() === '' && fs.readFileSync(LP.unexpected, 'utf8').trim() === '',
    'U3 [BOOT][RS][DB] 再升級並重啟：付款嘗試、待辦、通知、retry key、游標與回退後完全相同（不重複套用；訂單只多出本步驟新建的一張）；已付款訂單不再提供付款；份數 3 不重複扣減；授權修正恢復（剛建立訂單只有 order_uuid → 403）；結構與最初相同；真實 LINE／LINE Pay 0',
    JSON.stringify({ fresh3: fresh3.status, changed: diff(S2, S3), schema: h3 === h0, d3: shop3.json && shop3.json.data.line_order_add_mode, pd: q3.json && q3.json.orders[0].payment_display.state, m3: m3 && m3.settled_qty, dupLinks, real: mf.real() }));
  } catch (e) { assert(false, '例外', String(e && e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  finally { try { if (srv) await srv.stop(); } catch {} }
  const s = H.summary();
  process.stdout.write(`\n結果：${s.passCount} 通過、${s.failCount} 失敗\n`, () => process.exit(s.failCount ? 1 : 0));
})();
