#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-unified-add-mode-upgrade-rollback.js
// R54.4／MBV2-HF1-C6.2 UNIFIED_ADD_MODE_SHIPPING_POPUP —— 同一隔離資料庫、同一瀏覽器來源（同一連接埠）：
//   R2（基準）→ 候選 → 回退 R2 → 再升級候選。
// 核對：line_order_add_mode 設定值、三種購物車（一般 LINE、冷藏宅配、快閃場次；瀏覽器 localStorage）、快閃場次店別歸屬、
//       宅配專用圖片欄位、補貨登記；升級／回退本身不寫入任何資料（逐表雜湊比對）；兩版各自的行為（R2：宅配／快閃沿用直接加購；
//       候選：宅配／快閃依同一設定先看商品）。
// 用法：UAM_BASE_ROOT=<R2 程式樹> UAM_CAND_ROOT=<候選程式樹> node scripts/smoke-r54-4-mbv2-hf1-c6-2-unified-add-mode-upgrade-rollback.js
// 替身：LIFF SDK、LINE Messaging（c4-line-mock，真實呼叫 0）、外部網路攔截。不替換任何受測函式。
'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');
const H = require('./lib/mbv2-harness');
const C45 = require('./lib/c45-common');
const Seed = require('./lib/mbv2-seed');
let chromium = null; try { ({ chromium } = require('playwright')); } catch {}

const LIB = path.join(__dirname, 'lib');
const OLD = path.resolve(process.env.UAM_BASE_ROOT || '');
const NEW = path.resolve(process.env.UAM_CAND_ROOT || H.ROOT);
const OUT = process.env.UAM_RESULT_FILE || '';
const STORE = 'store_001';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const P1 = 711, P2 = 712, P5 = 715;
const RESULTS = [];
function rec(id, ok, name, detail) { const d = typeof detail === 'string' ? detail : JSON.stringify(detail); RESULTS.push({ id, ok: !!ok, name, detail: (d || '').slice(0, 3000) }); console.log(`  ${ok ? '✅' : '❌'} ${id} ${name}${ok ? '' : '\n       ' + (d || '').slice(0, 1400)}`); }

const mf = C45.lineMockFiles('uamur');
const dir = H.tmpDir('uamur'); const dbf = path.join(dir, 'pos.db');
async function start(root, port) {
  const env = { ...process.env, PORT: String(port), POS_DB_PATH: dbf, MIGRATION_TMP_DIR: path.join(dir, 'uploads'), TZ: 'Asia/Taipei', GOOGLE_MAPS_SERVER_KEY: 'test-only-key',
    HF1C3_PUSH_COUNT_FILE: mf.push, C4_LINE_MOCK_CTRL: mf.ctrl, C4_LINE_MOCK_STATE: mf.state, C4_LINE_MOCK_LOG: mf.log };
  delete env.DB_PATH;
  const proc = spawn(process.execPath, ['-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), 'server.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`; const t0 = Date.now();
  for (;;) { try { const r = await fetch(base + '/api/health'); if (r.ok) break; } catch {} if (proc.exitCode != null) throw new Error('server exited ' + log.slice(-2000)); if (Date.now() - t0 > 30000) throw new Error('timeout'); await sleep(150); }
  return { root, base, port, stop: () => new Promise((res) => { if (proc.exitCode != null) return res(); proc.once('exit', () => res()); proc.kill('SIGTERM'); setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} }, 4000); }) };
}
const WATCH = /^(settings|products|popup_|product_demand|orders$|line_members$|stores$|licenses$)/i;
async function snap() {
  await sleep(300); const db = await H.openDbFile(dbf);
  try {
    const tabs = H.q(db, "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").map((r) => r.name).filter((t) => WATCH.test(t));
    const out = {};
    for (const t of tabs) { const rows = H.q(db, `SELECT * FROM "${t}"`); out[t] = { n: rows.length, h: H.sha(JSON.stringify(rows)) }; }
    const schema = H.sha(JSON.stringify(H.q(db, "SELECT name, sql FROM sqlite_master ORDER BY name")));
    const mode = H.q(db, "SELECT store_id, value FROM settings WHERE key='line_order_add_mode' ORDER BY store_id");
    const ship = H.q(db, 'SELECT id, shipping_image_url FROM products WHERE store_id=? AND id IN (?,?) ORDER BY id', [STORE, P1, P2]).map((r) => ({ id: r.id, img: H.sha(r.shipping_image_url || '') }));
    const sess = H.q(db, 'SELECT public_code, store_id FROM popup_sessions ORDER BY public_code');
    const dem = H.q(db, 'SELECT product_id, desired_qty, status FROM product_demand_requests ORDER BY id');
    return { out, schema, mode, ship, sess, dem };
  } finally { db.close(); }
}
const diffSnap = (a, b) => Object.keys({ ...a.out, ...b.out }).filter((k) => !a.out[k] || !b.out[k] || a.out[k].n !== b.out[k].n || a.out[k].h !== b.out[k].h);

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 統一商品加購方式 升級／回退／再升級（同一資料庫、同一瀏覽器來源）══════════');
  console.log('基準：' + OLD + '\n候選：' + NEW);
  if (!process.env.UAM_BASE_ROOT || !fs.existsSync(path.join(OLD, 'server.js'))) throw new Error('UAM_BASE_ROOT 未指定');
  const started = new Date().toISOString();
  const port = await new Promise((r) => { const s = require('net').createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
  let srv = await start(OLD, port); await srv.stop();
  { const db = await H.openDbFile(dbf); Seed.seedStore001(db);
    C45.seedStore(db, { products: [[P1, '測試脆豬腰', 0, 'available', { quota: 50, price: 150 }], [P2, '測試鳳爪', 1, 'available', { quota: 50, price: 120 }], [P5, '補貨測試品', 2, 'sold_out_today', { quota: 0 }]],
      members: 3, settings: { restock_notify_enabled: '1', shipping_enabled: '1', shipping_payment_methods: '["cash"]', popup_pickup_enabled: '1' } });
    db.run('UPDATE products SET shipping_enabled=1 WHERE store_id=? AND id IN (?,?)', [STORE, P1, P2]);
    db.run('UPDATE products SET shipping_image_url=? WHERE store_id=? AND id=?', ['/uploads/uam-ship-custom.png', STORE, P1]);
    H.saveDbFile(db, dbf); db.close(); }
  let browser = null, ctx = null;
  const errs = [];
  try {
    if (!chromium) throw new Error('playwright 不可用');
    browser = await chromium.launch(C45.launchOpts());
    // ── R2 上建立資料 ──
    srv = await start(OLD, port);
    const tok = await H.login(srv.base, STORE, 'pw001'); const adm = (m, p, b) => H.api(srv.base, tok, m, p, b);
    await adm('PUT', '/api/settings', { line_order_add_mode: 'detail_first' });
    const camp = await adm('POST', '/api/popup-pickup/campaigns', { name: 'UR 快閃', status: 'published' });
    const loc = await adm('POST', '/api/popup-pickup/locations', { name: 'UR 地點', address: '台北市中正區測試路1號', lat: 25.04, lng: 121.51 });
    const dp = (n) => new Date(Date.now() + 8 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
    const s1 = await adm('POST', '/api/popup-pickup/sessions', { campaign_id: camp.json.data.id, name: 'UR 場次', status: 'published', pickup_date: dp(3), pickup_start_time: '17:00', pickup_end_time: '19:00',
      order_open_at: '2026-01-01T00:00', order_cutoff_at: dp(2) + 'T23:00', location_id: loc.json.data.id, product_scope: 'selected', max_orders: 100, products: [{ product_id: P1, enabled: true, quota_qty: 50 }, { product_id: P2, enabled: true, quota_qty: 50 }] });
    const SC = s1.json.data.public_code;
    const reg = await C45.pub(srv.base, 'POST', '/api/product-demand/register', { member_session: C45.session(C45.U(1)), product_id: P5, desired_qty: 4, fulfillment_pref: 'any' });
    console.log('  補貨登記建立：', reg.status, reg.json && reg.json.success);

    ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await ctx.addInitScript(() => { window.__C45_LIFF = {}; window.__C54_POLL_MS = 600000; });
    const page = await ctx.newPage(); page.on('pageerror', (e) => errs.push(e.message)); page.on('dialog', (d) => d.accept());
    await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
    const isOpen = () => page.evaluate(() => { const o = document.querySelector('.pdm-overlay'); return !!(o && o.classList.contains('pdm-open')); });
    const closeD = async () => { if (await isOpen()) { await page.keyboard.press('Escape'); await sleep(300); } };
    const goLine = async () => { await page.goto(`${srv.base}/line-order.html?store_id=${STORE}`, { waitUntil: 'domcontentloaded' }); await page.waitForFunction(() => typeof allProducts !== 'undefined' && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }); await sleep(900); };
    const goShip = async () => { await page.goto(`${srv.base}/line-shipping.html?store_id=${STORE}`, { waitUntil: 'domcontentloaded' }); await page.waitForFunction(() => typeof SHOP_DATA !== 'undefined' && SHOP_DATA && document.querySelectorAll('#prodGrid .prod-card').length > 0 && document.getElementById('content').style.display === 'block', null, { timeout: 20000 }); await sleep(600); };
    const goPop = async () => { await page.goto(`${srv.base}/popup-order?session=${SC}`, { waitUntil: 'domcontentloaded' }); await page.waitForFunction(() => document.querySelectorAll('li.popup-order-product').length > 0, null, { timeout: 20000 }); await sleep(600); };
    const carts = () => page.evaluate(([s, sc]) => { const j = (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
      const l = j('line_order_cart_' + s), sh = j('line_shipping_cart_' + s), p = j('line_popup_cart_v1_' + encodeURIComponent(sc));
      return { line: l && l.cart ? l.cart : null, ship: sh && sh.cart ? sh.cart : null, popup: p && p.items ? Object.fromEntries(p.items.map((x) => [x.product_id, x.qty])) : null }; }, [STORE, SC]);
    // 每一版：三通路「＋」的行為
    const behave = async () => {
      const r = {};
      await goLine(); await page.click(`#ab-${P1}`); await sleep(400); r.lineDetail = await isOpen(); await closeD();
      await goShip(); const s0 = await page.evaluate((id) => (cart[id] ? cart[id].qty : 0), P2);
      await page.click(`#prodGrid .prod-card[data-pid="${P2}"] .prod-footer button:last-of-type`); await sleep(400);
      r.shipDetail = await isOpen(); r.shipAdded = (await page.evaluate((id) => (cart[id] ? cart[id].qty : 0), P2)) - s0; await closeD();
      await goPop(); const p0 = await page.evaluate((id) => { const x = (popupCart.items || []).find((i) => i.product_id === id); return x ? x.qty : 0; }, P2);
      await page.click(`li.popup-order-product[data-product-id="${P2}"] .popup-order-qty button:last-of-type`); await sleep(400);
      r.popDetail = await isOpen(); r.popAdded = (await page.evaluate((id) => { const x = (popupCart.items || []).find((i) => i.product_id === id); return x ? x.qty : 0; }, P2)) - p0; await closeD();
      return r;
    };
    // R2：建立三種購物車（一般：詳情加入 1；宅配、快閃：R2 直接加 1）
    await goLine(); await page.click(`#ab-${P1}`); await sleep(400); await page.click('.pdm-add-btn'); await sleep(1500);
    const b0 = await behave();
    const c0 = await carts(); const S0 = await snap();
    rec('U1', b0.lineDetail && !b0.shipDetail && b0.shipAdded === 1 && !b0.popDetail && b0.popAdded === 1 && c0.line && Number(c0.line[P1]) === 1 && Number(c0.ship[P2]) === 1 && c0.popup[P2] === 1 && S0.mode.length === 1 && S0.mode[0].value === 'detail_first',
      'R2：設定 detail_first 只作用一般 LINE 點餐；宅配、快閃「＋」直接加 1（舊行為）；三種購物車建立', { b0, c0, mode: S0.mode, reg: reg.status });
    await srv.stop();

    // ── 升級候選 ──
    srv = await start(NEW, port); await sleep(300);
    const S1 = await snap(); const c1 = await carts();
    const b1 = await behave(); const c1b = await carts(); const S1b = await snap();
    rec('U2', diffSnap(S0, S1).length === 0 && S1.schema === S0.schema && JSON.stringify(c1) === JSON.stringify(c0) && b1.lineDetail && b1.shipDetail && b1.shipAdded === 0 && b1.popDetail && b1.popAdded === 0
      && JSON.stringify(c1b) === JSON.stringify(c0) && diffSnap(S0, S1b).length === 0,
      '升級候選：啟動不改任何資料（設定、商品／宅配圖片、快閃場次與店別、補貨登記、結構）；三種購物車保留；既有 detail_first 立即套用到宅配與快閃（＋只開詳情、不加份數）', { changed: diffSnap(S0, S1), b1, c1, c1b, sess: S1.sess, dem: S1.dem, ship: S1.ship });
    // 候選上經詳情加入：宅配 +2、快閃 +1
    await goShip(); await page.click(`#prodGrid .prod-card[data-pid="${P2}"] .prod-footer button:last-of-type`); await sleep(400); await page.click('.pdm-plus'); await sleep(100); await page.click('.pdm-plus'); await sleep(100); await page.click('.pdm-add-btn'); await sleep(1500);
    await goPop(); await page.click(`li.popup-order-product[data-product-id="${P2}"] .popup-order-qty button:last-of-type`); await sleep(400); await page.click('.pdm-plus'); await sleep(100); await page.click('.pdm-add-btn'); await sleep(1500);
    const c2 = await carts(); const S2 = await snap();
    rec('U3', Number(c2.ship[P2]) === 3 && c2.popup[P2] === 2 && Number(c2.line[P1]) === 1 && diffSnap(S0, S2).length === 0,
      '候選：宅配調整為 3、快閃調整為 2（調整購物車總份數），一般購物車不變；資料庫不變', { c2, changed: diffSnap(S0, S2) });
    await srv.stop();

    // ── 回退 R2 ──
    srv = await start(OLD, port); await sleep(300);
    const S3 = await snap(); const c3 = await carts(); const b3 = await behave(); const c3b = await carts(); const S3b = await snap();
    rec('U4', diffSnap(S0, S3).length === 0 && S3.mode[0].value === 'detail_first' && JSON.stringify(c3) === JSON.stringify(c2) && b3.lineDetail && !b3.shipDetail && b3.shipAdded === 1 && !b3.popDetail && b3.popAdded === 1
      && Number(c3b.ship[P2]) === 4 && c3b.popup[P2] === 3 && diffSnap(S0, S3b).length === 0,
      '回退 R2：不需清資料；設定值仍為 detail_first（舊版只作用一般 LINE 點餐）；宅配、快閃回到直接加購；購物車保留並可繼續使用', { changed: diffSnap(S0, S3), b3, c3, c3b });
    await srv.stop();

    // ── 再升級候選 ──
    srv = await start(NEW, port); await sleep(300);
    const S4 = await snap(); const c4 = await carts(); const b4 = await behave(); const c4b = await carts();
    rec('U5', diffSnap(S0, S4).length === 0 && S4.schema === S0.schema && JSON.stringify(c4) === JSON.stringify(c3b) && JSON.stringify(c4b) === JSON.stringify(c3b) && b4.shipDetail && b4.popDetail && b4.lineDetail
      && JSON.stringify(S4.sess) === JSON.stringify(S0.sess) && JSON.stringify(S4.dem) === JSON.stringify(S0.dem) && JSON.stringify(S4.ship) === JSON.stringify(S0.ship),
      '再升級候選：設定、快閃場次店別、宅配專用圖片欄位、補貨登記逐列相同；三種購物車保留；宅配與快閃再次依 detail_first 先看商品', { changed: diffSnap(S0, S4), b4, c4, sess: S4.sess, dem: S4.dem });
    await srv.stop();
    rec('U6', errs.length === 0 && mf.real() === 0, '全程沒有 JavaScript 錯誤；真實 LINE 呼叫 0', { errs: errs.slice(0, 6), real: mf.real() });
  } catch (e) {
    rec('UX', false, '例外', String(e && e.stack || e).split('\n').slice(0, 6).join(' | '));
    try { await srv.stop(); } catch {}
  } finally { try { if (browser) await browser.close(); } catch {} }
  const sum = { total: RESULTS.length, pass: RESULTS.filter((r) => r.ok).length, fail: RESULTS.filter((r) => !r.ok).length };
  console.log('\n結果：' + JSON.stringify(sum));
  if (OUT) fs.writeFileSync(OUT, JSON.stringify({ base_root: OLD, cand_root: NEW, script_sha256: crypto.createHash('sha256').update(fs.readFileSync(__filename)).digest('hex'), started, finished: new Date().toISOString(), summary: sum, results: RESULTS }, null, 2));
  process.exit(sum.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
