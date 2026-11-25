#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-cart-date-intent-quota-context-upgrade-rollback.js
// R54.4／MBV2-HF1-C6.2 購物車日期意圖與加購額度一致性：同一資料庫＋同一瀏覽器來源（同一埠、同一 localStorage）
//   本輪基準（RESTOCK_DATE_INTENT_LIFECYCLE_FIX）→ 本輪 → 回退基準 → 再升級本輪（每一步真實停機與啟動）
//   本輪只改 public/line-order.html（前台判斷）；不改資料表、不改購物車保存格式。本腳本核對：
//     - 結構雜湊每一步相同；各資料表筆數（訂單、付款、登記、通知、重試鍵等）每一步不遺失、不重複
//     - 購物車商品／份數／方式／date_intent 每一步保留；不默默減少份數
//     - 本輪：保留 D＋1、#pDate 空白時依 D＋1 預購額度（超過者提示調整、＋不增加）
//     - 回退：基準缺口回來（以今日額度判斷、沒有超量提示），如實記錄
//   R549U_OLD_ROOT=<未修改基準程式根目錄>：必填。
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
const OLD = process.env.R549U_OLD_ROOT || '';
if (!OLD || !fs.existsSync(path.join(OLD, 'server.js'))) { console.log('需要 R549U_OLD_ROOT（未修改基準程式根目錄）'); process.exit(2); }
const NEW = H.ROOT;
const LIB = path.join(__dirname, 'lib');
const dir = H.tmpDir('r549u');
const dbf = path.join(dir, 'pos.db');
const mf = C45.lineMockFiles('r549u');
const MSPATH = path.join(NEW, 'utils', 'lineMemberSession.js');
const S = (u) => execFileSync(process.execPath, ['-r', path.join(LIB, 'c4-test-clock.js'), '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString();
const WK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const d0 = C45.twDate(0), d1 = C45.twDate(1), d2 = C45.twDate(2);
const dow = (ds) => new RealDate(Date.parse(ds + 'T12:00:00+08:00')).getUTCDay();
const allDay = {}; WK.forEach((k) => { allDay[k] = { enabled: true, open: '00:00', close: '23:59' }; });
const tko = JSON.parse(JSON.stringify(allDay)); tko[WK[dow(d1)]] = { enabled: false, open: '00:00', close: '23:59' };
// 891：今日售完可預約；893：今日 20／預購 3；894：今日 3／預購 20
const PRODUCTS = [[891, '升級預約品', 0, 'sold_out_today', { quota: 200, price: 60 }], [893, '升級今多預少', 1, 'available', { quota: 20, price: 40 }], [894, '升級今少預多', 2, 'available', { quota: 3, price: 30 }]];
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
const fx = async (fn) => { const db = await H.openDbFile(dbf); try { fn(db); H.saveDbFile(db, dbf); } finally { db.close(); } };
const schemaHash = async () => { const db = await H.openDbFile(dbf); try { return H.sha(JSON.stringify(H.q(db, "SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name"))); } finally { db.close(); } };
// 業務資料快照：每張資料表的筆數，加上訂單／付款／登記／通知／重試鍵相關資料表的內容雜湊（排除 log／事件類資料表的筆數變動不影響判斷時另列）
const WATCH = /^(orders|order_|payment|line_pay|linepay|product_demand|restock_|idempot|retry|notification|line_notify|member)/i;
const snap = async () => { const db = await H.openDbFile(dbf); try {
  const tabs = H.q(db, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((r) => r.name);
  const out = {}; for (const t of tabs) { if (!WATCH.test(t)) continue; const rows = H.q(db, `SELECT * FROM "${t}"`); out[t] = { n: rows.length, h: H.sha(JSON.stringify(rows)) }; }
  return out; } finally { db.close(); } };
const diffSnap = (a, b) => Object.keys({ ...a, ...b }).filter((k) => !a[k] || !b[k] || a[k].n !== b[k].n || a[k].h !== b[k].h);

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 購物車日期意圖與加購額度 升級／回退／再升級（同一資料庫、同一瀏覽器來源）══════════');
  console.log('本輪：' + NEW + '\n基準：' + OLD + `\nD=${d0}，外帶公休＝D＋1`);
  let srv = null; let browser = null; let ctx = null; let page = null;
  const CKEY = 'line_order_cart_' + STORE;
  const stored = () => page.evaluate((k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }, CKEY);
  const state = () => page.evaluate(() => { const box = document.getElementById('cartQtyLimitBox');
    return { mode: currentMode, date: (document.getElementById('pDate') || {}).value || '', cart: Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])),
      intent: (typeof _cartDateIntent !== 'undefined' && _cartDateIntent) ? _cartDateIntent.date : null, over: !!(box && box.offsetParent !== null) ? box.innerText.replace(/\s+/g, ' ') : '' }; });
  const load = async () => { await page.goto(`${srv.base}/line-order.html?store_id=${STORE}`, { waitUntil: 'domcontentloaded' }); await page.waitForFunction(() => typeof openCartSheet === 'function' && Array.isArray(allProducts) && allProducts.length > 0, null, { timeout: 20000 }).catch(() => {}); await sleep(3000); };
  const openCart = async () => { await page.evaluate(() => openCartSheet()); await sleep(2500); };
  // 以真實商品卡＋（onCardPlus 經按鈕觸發）加購 n 次
  const plus = async (pid, n) => { await page.evaluate(() => { try { closeSheet('cartSheet'); } catch (e) {} }); await sleep(300);
    for (let i = 0; i < n; i++) { const h = await page.$(`.prod-card button[onclick^="onCardPlus(${pid},"]:not([disabled])`); if (!h) break; await h.scrollIntoViewIfNeeded().catch(() => {}); await h.click({ timeout: 2500 }).catch(() => {}); await sleep(400); } };
  const qty = (pid) => page.evaluate((id) => (cart[id] ? cart[id].qty : 0), pid);
  try {
    if (!chromium) throw new Error('playwright 不可用');
    browser = await chromium.launch(C45.launchOpts());
    srv = await start(OLD, true); await srv.stop();
    await fx((db) => { Seed.seedStore001(db); C45.seedStore(db, { products: PRODUCTS, takeoutHours: tko, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout', line_payment_linepay_enabled: '0' } });
      db.run("UPDATE products SET line_preorder_daily=2000 WHERE store_id='store_001' AND id=891");
      db.run("UPDATE products SET line_preorder_daily=3 WHERE store_id='store_001' AND id=893");
      db.run("UPDATE products SET line_preorder_daily=20 WHERE store_id='store_001' AND id=894"); });
    ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.addInitScript(([k, v]) => { window.__C45_LIFF = {}; if (!localStorage.getItem('__seeded')) { localStorage.setItem('__seeded', '1'); localStorage.setItem(k, v); } }, ['line_member_session_' + STORE, JSON.stringify({ member_session: S(U(1)), display_name: 'U1', is_friend: true, expires_at: RealDate.now() + 6 * 3600e3 })]);
    page = await ctx.newPage(); const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('dialog', (d) => d.accept());
    await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
    // ── U0 基準：建立既有業務資料（現金訂單、補貨登記），購物車為一起加入保留 D＋1（外帶不提供、#pDate 空白） ──
    srv = await start(OLD);
    const o1 = await C45.pub(srv.base, 'POST', '/api/line-orders', { customer_name: '升級驗收', customer_phone: '0939549100', order_type: 'delivery', pickup_date: d1, pickup_time: '12:00', payment_method: 'cash', items: [{ product_id: 894, qty: 1 }], member_session: S(U(1)),
      delivery_address: '台北市信義區市府路1號', delivery_lat: 25.0375, delivery_lng: 121.5637 });
    const r1 = await C45.pub(srv.base, 'POST', '/api/product-demand/register', { member_session: S(U(1)), product_id: 891, desired_qty: 2, fulfillment_pref: 'any' });
    await load();
    await page.evaluate(([k, ds]) => localStorage.setItem(k, JSON.stringify({ version: 1, store_id: 'store_001', cart: { 891: 1, 893: 1 }, order_mode: 'takeout', pickup_date: '', pickup_time: '', date_intent: { date: ds, modes: ['delivery'], src: 'bundle' }, cart_created_at: Date.now(), cart_updated_at: Date.now() })), [CKEY, d1]);
    await load();
    await plus(893, 4); await plus(894, 5);
    await openCart();
    const s0 = await state(); const st0 = await stored();
    await srv.stop();
    const h0 = await schemaHash(); const b0 = await snap();
    assert(s0.mode === 'takeout' && s0.date === '' && s0.intent === d1 && s0.cart[891] === 1 && s0.cart[893] === 5 && s0.cart[894] === 3 && !s0.over && st0.date_intent && st0.date_intent.date === d1,
      'U0 [BOOT][BR] 基準（缺口重現）：保留 D＋1、#pDate 空白時以今日額度判斷——今日 20／預購 3 的商品加到 5 份、今日 3／預購 20 的商品停在 3 份；沒有超量提示', JSON.stringify({ s0, o1: o1.status, r1: r1.status }));
    // ── U1 升級本輪：份數不默默減少；依 D＋1 預購額度提示超量、＋不增加；另一商品可依預購加到 5 ──
    srv = await start(NEW);
    await load(); await openCart();
    const s1 = await state();
    await plus(893, 1); await plus(894, 2);
    await openCart();
    const s1b = await state(); const st1 = await stored();
    await srv.stop();
    const h1 = await schemaHash(); const b1 = await snap();
    assert(h1 === h0 && diffSnap(b0, b1).length === 0 && s1.cart[891] === 1 && s1.cart[893] === 5 && s1.cart[894] === 3 && s1.intent === d1 && s1.date === '' && /最多可訂 3 份/.test(s1.over)
      && s1b.cart[893] === 5 && s1b.cart[894] === 5 && st1.date_intent && st1.date_intent.date === d1 && st1.cart[893] === 5,
    'U1 [BOOT][BR][DB] 升級本輪：結構與業務資料不變；購物車商品／份數／方式／date_intent 保留（不默默減少）；依 D＋1 預購額度提示超量、＋不增加；今日 3／預購 20 的商品可加到 5', JSON.stringify({ schema: h1 === h0, diff: diffSnap(b0, b1), s1, s1b }));
    // ── U2 回退基準：購物車照常還原；缺口回來（以今日額度判斷、沒有超量提示） ──
    srv = await start(OLD);
    await load(); await openCart();
    const s2 = await state();
    await plus(893, 1);
    await openCart();
    const s2b = await state(); const st2 = await stored();
    await srv.stop();
    const h2 = await schemaHash(); const b2 = await snap();
    assert(h2 === h0 && diffSnap(b0, b2).length === 0 && s2.cart[893] === 5 && s2.cart[894] === 5 && s2.intent === d1 && !s2.over && s2b.cart[893] === 6 && st2.date_intent && st2.date_intent.date === d1,
      'U2 [BOOT][BR][DB] 回退基準：結構與業務資料不變；購物車與 date_intent 照常還原；基準缺口回來（今日 20／預購 3 的商品又可加到 6 份、沒有超量提示——後端送單時仍會以預購額度拒絕）', JSON.stringify({ schema: h2 === h0, diff: diffSnap(b0, b2), s2, s2b }));
    // ── U3 再升級：提示回來；顧客減少到可訂份數後提示消失；清空購物車後不帶舊意圖 ──
    srv = await start(NEW);
    await load(); await openCart();
    const s3 = await state();
    for (let i = 0; i < 3; i++) { await page.click('#cartItems button[onclick="chgQty(893,-1)"]').catch(() => {}); await sleep(400); }
    const s3b = await state();
    await page.evaluate(() => clearCartByUser()); await sleep(1200);
    const st3 = await stored();
    await srv.stop();
    const h3 = await schemaHash(); const b3 = await snap();
    assert(h3 === h0 && diffSnap(b0, b3).length === 0 && s3.cart[893] === 6 && s3.intent === d1 && /最多可訂 3 份/.test(s3.over) && s3b.cart[893] === 3 && !s3b.over && !(st3 && st3.date_intent) && errs.length === 0,
      'U3 [BOOT][BR][DB] 再升級：結構與業務資料仍與最初相同；超量提示回來、減到 3 份後消失；清空購物車後不帶舊日期意圖；沒有頁面錯誤', JSON.stringify({ schema: h3 === h0, diff: diffSnap(b0, b3), s3, s3b, st3: st3 && st3.date_intent, errs }));
    assert(Object.keys(b0).some((k) => /^orders$/.test(k) && b0[k].n >= 1) && Object.keys(b0).some((k) => /^product_demand/.test(k) && b0[k].n >= 1), 'U4 [DB] 比對範圍包含實際資料（訂單 ≥1、補貨登記 ≥1）', JSON.stringify(Object.fromEntries(Object.entries(b0).map(([k, v]) => [k, v.n]))));
    assert(mf.real() === 0, 'Z [G] 真實 LINE 呼叫 0（LINE Pay 未啟用）', String(mf.real()));
  } catch (e) { console.error(e); H.fail('測試例外', String(e && e.stack || e).slice(0, 800)); }
  finally { try { if (srv) await srv.stop(); } catch {} try { if (browser) await browser.close(); } catch {} }
  const s = H.summary();
  console.log(`\n結果：${s.passCount} 通過、${s.failCount} 失敗`);
  process.exit(s.failCount ? 1 : 0);
})();
