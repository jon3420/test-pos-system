#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-detail-notify-qty-capsule-bundle-upgrade-rollback.js
// R54.4／MBV2-HF1-C6.2 商品詳情補貨通知入口、數量膠囊與一起加入可用性：同一資料庫＋同一瀏覽器來源（同一埠、同一分頁）
//   基準（RESTOCK_REOPEN_LOGIN_ATTEMPT_FIX）→ 修正版 → 回退基準 → 再升級修正版（每一步真實停機與啟動）
//   本輪只改前台 public/line-order.html 與共用 public/js/product-detail-modal.js（新增選用參數；快取參數只在點餐頁更新）；
//   不改資料表、設定、購物車保存格式，不新增瀏覽器儲存鍵。
//   核對：資料表結構與業務資料不變；購物車（商品、份數、方式、日期）不變；本輪三個缺口在基準存在、修正版消失、回退後恢復、
//         再升級後消失；瀏覽器儲存鍵集合不因修正版增加；各版本前台無 JavaScript 錯誤；外部呼叫 0 次。
//   R560U_OLD_ROOT=<未修改基準程式根目錄>：必填。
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
const OLD = process.env.R560U_OLD_ROOT || '';
if (!OLD || !fs.existsSync(path.join(OLD, 'server.js'))) { console.log('❌ 需要 R560U_OLD_ROOT（未修改基準程式根目錄）'); process.exit(2); }
const NEW = H.ROOT;
const LIB = path.join(__dirname, 'lib');
const dir = H.tmpDir('r560u');
const dbf = path.join(dir, 'pos.db');
const mf = C45.lineMockFiles('r560u');
const MSPATH = path.join(NEW, 'utils', 'lineMemberSession.js');
const S = (u) => execFileSync(process.execPath, ['-r', path.join(LIB, 'c4-test-clock.js'), '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString();
const d1 = C45.twDate(1);
const PRODUCTS = [[991, '升級豬心', 0, 'available', { quota: 200, price: 80 }], [992, '升級鳳爪', 1, 'paused', { quota: 50, price: 70 }], [993, '升級毛豆', 2, 'available', { quota: 200, price: 40 }]];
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
const WATCH = /^(orders|order_|payment|line_pay|linepay|product_demand|restock_|idempot|retry|notification|line_notify|member|products$|settings$)/i;
const snap = async () => { const db = await H.openDbFile(dbf); try {
  const tabs = H.q(db, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((r) => r.name);
  const out = {}; for (const t of tabs) { if (!WATCH.test(t)) continue; let rows = H.q(db, `SELECT * FROM "${t}"`); if (t === 'products') rows = rows.filter((r) => r.store_id === STORE && r.id >= 991 && r.id <= 993).map((r) => ({ id: r.id, sale_status: r.sale_status, q: r.line_quota_sold, p: r.line_preorder_sold })); if (t === 'settings') rows = rows.filter((r) => r.store_id === STORE).map((r) => [r.key, r.value]).sort(); out[t] = { n: rows.length, h: H.sha(JSON.stringify(rows)) }; }
  return out; } finally { db.close(); } };
const diffSnap = (a, b) => Object.keys({ ...a, ...b }).filter((k) => !a[k] || !b[k] || a[k].n !== b[k].n || a[k].h !== b[k].h);

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 商品詳情通知入口／數量膠囊／一起加入可用性 升級／回退／再升級（同一資料庫、同一瀏覽器來源）══════════');
  console.log('修正版：' + NEW + '\n基準：' + OLD);
  let srv = null; let browser = null; let ctx = null; let page = null;
  const CKEY = 'line_order_cart_' + STORE, SKEY = 'line_member_session_' + STORE;
  const u1 = U(1);
  const sessVal = JSON.stringify({ member_session: S(u1), display_name: 'U1', is_friend: true, expires_at: RealDate.now() + 6 * 3600e3 });
  const errs = []; let ext = 0;
  try {
    if (!chromium) throw new Error('playwright 不可用');
    browser = await chromium.launch(C45.launchOpts());
    srv = await start(OLD, true); await srv.stop();
    await fx((db) => { Seed.seedStore001(db); C45.seedStore(db, { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout', line_payment_linepay_enabled: '0', line_order_add_mode: 'detail_first' } });
      db.run("UPDATE products SET line_preorder_daily=2000 WHERE store_id='store_001' AND id IN (991,992,993)"); });
    ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    page = await ctx.newPage(); page.on('pageerror', (e) => errs.push(e.message)); page.on('dialog', (d) => d.accept());
    await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => { ext++; return route.abort(); });
    const pageUrl = () => `${srv.base}/line-order.html?store_id=${STORE}`;
    const ready = async () => { await page.waitForFunction(() => typeof openProductDetail === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {}); await sleep(3000);
      await page.waitForFunction(() => typeof _pdMineValid === 'function' && _pdMineValid(), null, { timeout: 10000 }).catch(() => {}); await sleep(500); };
    const go = async () => { await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); };
    const pdm = () => page.evaluate(() => { const ov = document.querySelector('.pdm-overlay.pdm-open'); if (!ov) return { open: false }; const n = ov.querySelector('.pdm-demand-note');
      return { open: true, bundle: ((ov.querySelector('.pdm-bundle-btn') || {}).textContent || '').trim(), noteBtn: n ? Array.from(n.querySelectorAll('button')).map((b) => b.textContent.trim()) : [], note: n ? n.innerText.replace(/\s+/g, ' ') : '' }; });
    const detail = async (pid) => { await page.evaluate(() => { try { ProductDetailModal.close(); } catch (e) {} }); await sleep(300); await page.evaluate((id) => openProductDetail(id, { entry: 'card' }), pid); await sleep(700); const d = await pdm(); await page.evaluate(() => { try { ProductDetailModal.close(); } catch (e) {} }); await sleep(200); return d; };
    const view = async () => {
      const st = await page.evaluate((k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return 'bad'; } }, CKEY);
      const keys = await page.evaluate(() => ({ ls: Object.keys(localStorage).sort(), ss: Object.keys(sessionStorage).sort() }));
      const mod = await page.evaluate(() => { const s = Array.from(document.scripts).map((x) => x.src).find((x) => /product-detail-modal\.js/.test(x)); return s ? s.replace(/^.*\?v=/, '') : ''; });
      const capsule = await page.evaluate(() => { const c = document.querySelector('#pc-991 .prod-footer'); const last = c && c.lastElementChild !== c.firstElementChild ? c.lastElementChild : null; return last ? last.className : ''; });
      const list = await page.evaluate(async () => { try { openMyDemandsSheet(); } catch (e) {} await new Promise((r) => setTimeout(r, 1200)); const b = ((document.getElementById('dmBundleBtn') || {}).textContent || '').trim(); const rows = Array.from(document.querySelectorAll('#dmList .dm-list-item')).map((r) => Number(r.dataset.pid)); try { closeDemandSheet(); } catch (e) {} return { b, rows }; });
      return { stored: st && st !== 'bad' ? { cart: st.cart, mode: st.order_mode, date: st.pickup_date, time: st.pickup_time } : st, keys, mod, capsule, list,
        plain: await detail(993), heart: await detail(991), feet: await detail(992) };
    };
    const gap = (v) => !!(/一起加入/.test(v.plain.bundle) && /一起加入/.test(v.list.b) && v.heart.noteBtn.length === 0 && v.feet.noteBtn.length === 0 && !/qty-capsule/.test(v.capsule));
    const fixed = (v) => !!(!v.plain.bundle && !v.feet.bundle && !v.list.b && v.heart.noteBtn.join() === '🔔 補貨通知我' && v.feet.noteBtn.join() === '🔔 補貨通知我' && /qty-capsule/.test(v.capsule));
    const CART = { 991: 5 };

    // ── U0 基準：業務資料（現金訂單、登記豬心 5／鳳爪 7）、購物車豬心 5 → 基準缺口 ──
    srv = await start(OLD);
    const o1 = await C45.pub(srv.base, 'POST', '/api/line-orders', { customer_name: '升級驗收', customer_phone: '0939560100', order_type: 'takeout', pickup_date: d1, pickup_time: '12:00', payment_method: 'cash', items: [{ product_id: 993, qty: 1 }], member_session: S(u1) });
    const r1 = await C45.pub(srv.base, 'POST', '/api/product-demand/register', { member_session: S(u1), product_id: 991, desired_qty: 5, fulfillment_pref: 'any' });
    const r2 = await C45.pub(srv.base, 'POST', '/api/product-demand/register', { member_session: S(u1), product_id: 992, desired_qty: 7, fulfillment_pref: 'any' });
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' });
    await page.evaluate(([k, c, sk, sv]) => { localStorage.setItem(k, JSON.stringify({ version: 1, store_id: 'store_001', cart: c, order_mode: 'takeout', pickup_date: '', pickup_time: '', cart_created_at: Date.now(), cart_updated_at: Date.now() })); localStorage.setItem(sk, sv); }, [CKEY, CART, SKEY, sessVal]);
    await go(); const v0 = await view();
    await srv.stop();
    const pre = await snap(); srv = await start(OLD); await srv.stop(); // 基準自己的啟動正規化（既有：訂單表在重新啟動時補齊欄位值），與本輪無關
    const h0 = await schemaHash(); const b0 = await snap(); const norm = diffSnap(pre, b0);
    assert(o1.status < 300 && r1.status < 300 && r2.status < 300 && JSON.stringify(v0.stored.cart) === JSON.stringify(CART) && gap(v0) && v0.list.rows.join() === '991,992' && v0.mod === 'r54-4-mbv2-hf1-c6-2-pcaf',
      'U0 [BOOT][BR][DB] 基準：購物車豬心 5＋鳳爪暫停 → 仍顯示一起加入（缺口）；詳情登記說明框無通知入口；商品卡無數量膠囊；清單兩筆登記', JSON.stringify({ o1: o1.status, r1: r1.status, r2: r2.status, norm, v0 }));

    // ── U1 修正版 ──
    srv = await start(NEW); await go(); const v1 = await view(); await srv.stop();
    const h1 = await schemaHash(); const b1 = await snap();
    const newKeys = (a, b) => ({ ls: b.ls.filter((k) => !a.ls.includes(k)), ss: b.ss.filter((k) => !a.ss.includes(k)) });
    const nk1 = newKeys(v0.keys, v1.keys);
    assert(h1 === h0 && diffSnap(b0, b1).length === 0 && JSON.stringify(v1.stored) === JSON.stringify(v0.stored) && fixed(v1) && v1.list.rows.join() === '991,992' && v1.mod === 'r54-4-mbv2-hf1-c6-2-dnqb' && !nk1.ls.length && !nk1.ss.length,
      'U1 [BOOT][BR][DB] 修正版：結構與業務資料不變；購物車（商品、份數、方式、日期）不變；一起加入隱藏、詳情通知入口出現、數量膠囊；登記保留；不新增瀏覽器儲存鍵；共用元件快取參數已更新', JSON.stringify({ h0, h1, d: diffSnap(b0, b1), v1, nk1 }));

    // ── U2 回退基準 ──
    srv = await start(OLD); await go(); const v2 = await view(); await srv.stop();
    const h2 = await schemaHash(); const b2 = await snap();
    assert(h2 === h0 && diffSnap(b0, b2).length === 0 && JSON.stringify(v2.stored) === JSON.stringify(v0.stored) && gap(v2) && v2.list.rows.join() === '991,992' && v2.mod === 'r54-4-mbv2-hf1-c6-2-pcaf',
      'U2 [BOOT][BR][DB] 回退基準：結構、業務資料、購物車不變；基準可正常讀取修正版留下的瀏覽器狀態；三個缺口恢復（回退限制）', JSON.stringify({ h2, d: diffSnap(b0, b2), v2 }));

    // ── U3 再升級 ──
    srv = await start(NEW); await go(); const v3 = await view(); await srv.stop();
    const h3 = await schemaHash(); const b3 = await snap();
    assert(h3 === h0 && diffSnap(b0, b3).length === 0 && JSON.stringify(v3.stored) === JSON.stringify(v0.stored) && fixed(v3),
      'U3 [BOOT][BR][DB] 再升級：結構、業務資料、購物車仍與最初相同；修正行為恢復', JSON.stringify({ h3, d: diffSnap(b0, b3), v3 }));
    srv = null;
  } catch (e) { assert(false, '（升級回退例外）', String(e && e.stack || e).split('\n').slice(0, 5).join(' | ')); }
  finally { try { if (srv) await srv.stop(); } catch {} try { if (browser) await browser.close(); } catch {} }
  assert(errs.length === 0, 'UZ [BR] 各版本前台沒有 JavaScript 錯誤', JSON.stringify(errs.slice(0, 5)));
  assert(mf.real() === 0, 'UX 外部呼叫：真實 LINE 0 次（外部主機皆被攔截：' + ext + ' 次）', JSON.stringify({ line: mf.real(), ext }));
  const sm = H.summary();
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R560U_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
