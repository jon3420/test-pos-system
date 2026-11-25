#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-link-demand-list-defer-fulfillment-upgrade-rollback.js
// R54.4／MBV2-HF1-C6.2 補貨通知直達登記清單與取餐方式延後選擇：同一資料庫檔
//   FIRST_LOGIN_ASYNC_SCOPE_FIX（本輪基準）→ 本輪 → 回退基準 → 再升級本輪（每一步真實停機與啟動）
//   本輪只改顧客點餐頁（public/line-order.html），沒有資料庫、設定或後端變更；本腳本核對：
//     - 結構雜湊每一步相同；登記（份數／已購買／狀態）、訂單、訂單關聯、通知批次、開啟紀錄、加購紀錄不遺失、不重複
//     - 本輪：通知連結開啟「我的補貨登記」、一起加入不需先選方式；回退：恢復基準行為（通知開商品詳情）；再升級：本輪行為恢復
//   R547U_OLD_ROOT=<未修改 FIRST_LOGIN_ASYNC_SCOPE_FIX 程式根目錄>：必填。
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const RealDate = Date;
if (process.env.C4_CLOCK_OFFSET_MS === undefined) process.env.C4_CLOCK_OFFSET_MS = '0';
require('./lib/c4-test-clock');
const C45 = require('./lib/c45-common');
const Seed = require('./lib/mbv2-seed');
const { H, STORE, U, sleep } = C45;
const { assert } = H;
let chromium = null; try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }

const OLD = process.env.R547U_OLD_ROOT || '';
if (!OLD || !fs.existsSync(path.join(OLD, 'server.js'))) { console.log('需要 R547U_OLD_ROOT（未修改 FIRST_LOGIN_ASYNC_SCOPE_FIX 程式根目錄）'); process.exit(2); }
const NEW = H.ROOT;
const LIB = path.join(__dirname, 'lib');
const dir = H.tmpDir('r547u');
const dbf = path.join(dir, 'pos.db');
const mf = C45.lineMockFiles('r547u');
const MSPATH = path.join(NEW, 'utils', 'lineMemberSession.js');
const SESS = new Map();
const S = (u) => { if (!SESS.has(u)) SESS.set(u, execFileSync(process.execPath, ['-r', path.join(LIB, 'c4-test-clock.js'), '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString()); return SESS.get(u); };
const PRODUCTS = Array.from({ length: 4 }, (_, i) => [881 + i, '升級品' + (881 + i), i, 'available', { quota: 200, price: 60 + i }]);
const RT = 'r547uTrack0000000001';
let port = 0;
async function start(root, noLogin) {
  if (!port) { const net = require('net'); port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); }); }
  const args = ['-r', path.join(LIB, 'c4-test-clock.js'), '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), 'server.js'];
  const env = { ...process.env, PORT: String(port), POS_DB_PATH: dbf, MIGRATION_TMP_DIR: path.join(dir, 'uploads'), C4_CLOCK_OFFSET_MS: '0', GOOGLE_MAPS_SERVER_KEY: 'test-only-key', TZ: 'Asia/Taipei',
    HF1C3_PUSH_COUNT_FILE: mf.push, C4_LINE_MOCK_CTRL: mf.ctrl, C4_LINE_MOCK_STATE: mf.state, C4_LINE_MOCK_LOG: mf.log };
  delete env.DB_PATH;
  const proc = spawn(process.execPath, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) { try { const r = await fetch(base + '/api/health'); if (r.ok) break; } catch {} if (proc.exitCode != null) throw new Error('exited: ' + log.slice(-1500)); if (i > 400) throw new Error('start timeout'); await sleep(150); }
  const tok = noLogin ? null : await H.login(base, STORE, 'pw001');
  return { proc, base, tok, stop: () => new Promise((res) => { if (proc.exitCode != null || proc.signalCode) return res(); proc.once('exit', () => res()); proc.kill('SIGTERM'); setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} }, 5000); }) };
}
const q = async (sql, params) => { for (let i = 0; ; i++) { await sleep(100 + i * 250); let db = null; try { db = await H.openDbFile(dbf); return H.q(db, sql, params); } catch (e) { if (i >= 6) throw e; } finally { try { if (db) db.close(); } catch {} } } };
const fx = async (fn) => { const db = await H.openDbFile(dbf); try { fn(db); H.saveDbFile(db, dbf); } finally { db.close(); } };
const schemaHash = async () => { const db = await H.openDbFile(dbf); try { return H.sha(JSON.stringify(H.q(db, "SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name"))); } finally { db.close(); } };
const snapshot = async () => ({
  req: await q('SELECT request_uuid, product_id, line_user_id, desired_qty, COALESCE(settled_qty,0) AS s, status FROM product_demand_requests ORDER BY id'),
  orders: await q('SELECT uuid, status, total FROM orders ORDER BY id'),
  links: await q('SELECT order_uuid, request_uuid, state, applied_qty FROM product_demand_order_links ORDER BY id'),
  batches: await q('SELECT batch_uuid, status, tracking_id FROM restock_notify_batches ORDER BY id'),
  clicks: await q('SELECT open_key, line_user_id FROM restock_notify_clicks ORDER BY id'),
  adds: await q('SELECT COUNT(*) AS c FROM restock_notify_cart_adds'),
});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 補貨通知直達登記清單 升級／回退／再升級 驗收 ══════════');
  console.log('本輪：' + NEW + '\n基準（FIRST_LOGIN_ASYNC_SCOPE_FIX）：' + OLD);
  let srv = null; let browser = null;
  const today = C45.twDate(0);
  const link = () => `${srv.base}/line-order.html?store_id=${STORE}&product_ref=${C45.puuid(881)}&src=restock&m=takeout&d=${today}&rt=${RT}`;
  async function probe(tag) {
    // 瀏覽器：開啟通知連結（會員 U1）→ 記錄畫面；再由頁首清單開啟「一起加入」並記錄是否需要先選方式
    if (!browser) return null;
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.addInitScript(([k, v]) => { window.__C45_LIFF = {}; if (!sessionStorage.getItem('__u')) { sessionStorage.setItem('__u', '1'); localStorage.setItem(k, v); } }, ['line_member_session_' + STORE, JSON.stringify({ member_session: S(U(1)), display_name: 'U1', is_friend: true, expires_at: RealDate.now() + 3600e3 })]);
    const pg = await ctx.newPage(); const errs = []; pg.on('pageerror', (e) => errs.push(e.message));
    await pg.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
    await pg.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
    await pg.goto(link(), { waitUntil: 'domcontentloaded' }); await sleep(5000);
    const v = await pg.evaluate(() => ({ list: !!(document.getElementById('demandOverlay') && document.getElementById('demandOverlay').classList.contains('show') && typeof _demandSheetState !== 'undefined' && _demandSheetState && _demandSheetState.view === 'list'),
      detail: !!document.querySelector('.pdm-overlay.pdm-open'), pin: !!document.getElementById('dmRestockBadge') }));
    await pg.evaluate(() => { try { ProductDetailModal.close(); } catch (e) {} try { closeDemandSheet(); } catch (e) {} openDemandBundleSheet('test'); }); await sleep(2000);
    const b = await pg.evaluate(() => ({ modeBtns: document.querySelectorAll('.db-ctx-btn[data-mode]').length, enabled: Array.from(document.querySelectorAll('.db-chk')).filter((c) => !c.disabled).length }));
    await ctx.close();
    console.log(`  · ${tag}：`, JSON.stringify({ v, b, errs: errs.length }));
    return { ...v, ...b, errs: errs.length };
  }
  try {
    if (chromium) browser = await chromium.launch(C45.launchOpts());
    // ── U0 基準：建立資料 ──
    srv = await start(OLD, true); await srv.stop();
    await fx((db) => { Seed.seedStore001(db); C45.seedStore(db, { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout' } }); });
    srv = await start(OLD);
    let pub = (m, p, b) => C45.pub(srv.base, m, p, b);
    const reg = async (u, pid, qty) => { const r = await pub('POST', '/api/product-demand/register', { member_session: S(u), product_id: pid, desired_qty: qty, fulfillment_pref: 'any' }); if (!r.json || !r.json.success) throw new Error('reg ' + r.text.slice(0, 200)); };
    let ph = 500;
    const order = async (u, items) => { await sleep(1050); const r = await pub('POST', '/api/line-orders', { customer_name: '升級', customer_phone: '0944' + String(ph++).padStart(6, '0'), order_type: 'takeout', pickup_date: C45.twDate(1), pickup_time: '12:00', payment_method: 'cash', items: items.map(([p, n]) => ({ product_id: p, qty: n })), member_session: S(u) }); if (!r.json || !r.json.success) throw new Error('order ' + r.text.slice(0, 200)); return r.json.data; };
    const nOrders0 = (await (async () => { await srv.stop(); const r = await q('SELECT COUNT(*) AS c FROM orders'); srv = await start(OLD); pub = (m, p, b) => C45.pub(srv.base, m, p, b); return r; })())[0].c; // 共用種子既有訂單
    await reg(U(1), 881, 3); await reg(U(1), 882, 2); await reg(U(2), 881, 4);
    await order(U(1), [[882, 1]]);
    await srv.stop();
    await fx((db) => { const now = new RealDate().toISOString().replace('T', ' ').slice(0, 19);
      db.run(`INSERT INTO restock_notify_batches (batch_uuid, store_id, product_id, product_uuid, product_name_snapshot, fulfillment_mode, supply_date, notice_kind, message_text, link_url, message_hash, status, confirmed_at, completed_at, tracking_id)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ['00000000-0000-4000-9000-000000000881', STORE, 881, C45.puuid(881), 'snap', 'takeout', today, 'restock', 'msg', 'https://example.invalid/', 'h881', 'completed', now, now, RT]); });
    srv = await start(OLD);
    const p0 = await probe('U0 基準');
    const h0 = await (async () => { await srv.stop(); const h = await schemaHash(); return h; })();
    const s0 = await snapshot();
    assert(p0 && p0.detail && !p0.list && p0.modeBtns >= 2 && p0.enabled === 0 && s0.req.length === 3 && s0.orders.length === nOrders0 + 1 && s0.clicks.length === 1 && s0.clicks[0].line_user_id === U(1),
      'U0 [BOOT][BR][DB] 基準：通知連結開商品詳情、一起加入需先選方式（重現）；登記 3 筆、新訂單 1 筆、開啟紀錄 1 筆', JSON.stringify({ p0, req: s0.req.length, orders: [nOrders0, s0.orders.length], clicks: s0.clicks }));
    // ── U1 升級本輪 ──
    srv = await start(NEW);
    const p1 = await probe('U1 升級本輪');
    await srv.stop();
    const h1 = await schemaHash(); const s1 = await snapshot();
    assert(h1 === h0 && same(s1.req, s0.req) && same(s1.orders, s0.orders) && same(s1.links, s0.links) && same(s1.batches, s0.batches)
      && s1.clicks.length === 2 && same(s1.clicks.slice(0, 1), s0.clicks) && s1.clicks[1].line_user_id === U(1)
      && p1 && p1.list && !p1.detail && p1.pin && p1.modeBtns === 0 && p1.enabled >= 1 && p1.errs === 0,
    'U1 [BOOT][BR][DB] 升級本輪：沒有結構變更；登記、訂單、關聯、通知批次不變；通知連結改開「我的補貨登記」（置頂本次通知）並新增 1 筆開啟紀錄；一起加入不需先選方式', JSON.stringify({ schema: h1 === h0, p1, clicks: s1.clicks.length }));
    // ── U2 回退基準 ──
    srv = await start(OLD);
    pub = (m, p, b) => C45.pub(srv.base, m, p, b);
    const p2 = await probe('U2 回退基準');
    const o2 = await order(U(1), [[881, 1]]);
    await srv.stop();
    const h2 = await schemaHash(); const s2 = await snapshot();
    const r881 = s2.req.find((r) => r.line_user_id === U(1) && r.product_id === 881);
    assert(h2 === h0 && same(s2.batches, s0.batches) && same(s2.clicks.slice(0, 2), s1.clicks) && s2.clicks.length === 3 && o2 && s2.orders.length === s0.orders.length + 1 && r881 && r881.s === 1
      && p2 && p2.detail && !p2.list && p2.modeBtns >= 2,
    'U2 [BOOT][BR][DB] 回退基準：沒有結構變更；本輪資料保留且舊版照常下單（登記扣減 1 次）；通知連結恢復開商品詳情、一起加入恢復需先選方式（本輪行為隨回退消失，不代表基準可部署）', JSON.stringify({ schema: h2 === h0, p2, orders: s2.orders.length, r881 }));
    // ── U3 再升級 ──
    srv = await start(NEW);
    const p3 = await probe('U3 再升級');
    await srv.stop();
    const h3 = await schemaHash(); const s3 = await snapshot();
    assert(h3 === h0 && same(s3.req, s2.req) && same(s3.orders, s2.orders) && same(s3.links, s2.links) && same(s3.batches, s2.batches) && s3.clicks.length === 4 && same(s3.clicks.slice(0, 3), s2.clicks)
      && p3 && p3.list && p3.pin && p3.modeBtns === 0,
    'U3 [BOOT][BR][DB] 再升級：結構與最初相同；登記、訂單、關聯不重複套用；本輪行為恢復', JSON.stringify({ schema: h3 === h0, p3, clicks: s3.clicks.length }));
    assert(mf.real() === 0, 'Z [G] 真實 LINE 呼叫 0（LINE Pay 未啟用）', String(mf.real()));
  } catch (e) {
    console.error(e); H.fail('測試例外', String(e && e.stack || e).slice(0, 800));
  } finally { try { if (srv) await srv.stop(); } catch {} try { if (browser) await browser.close(); } catch {} }
  const s = H.summary();
  console.log(`\n結果：${s.passCount} 通過、${s.failCount} 失敗`);
  process.exit(s.failCount ? 1 : 0);
})();
