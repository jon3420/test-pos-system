#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-bundle-live-snapshot-reconfirm-upgrade-rollback.js
// R54.4／MBV2-HF1-C6.2 一起加入畫面同步與送出前重新確認：同一資料庫＋同一瀏覽器來源（同一埠、同一分頁）
//   基準（RESTOCK_DETAIL_NOTIFY_QTY_CAPSULE_BUNDLE_AVAILABILITY_FIX）→ 修正版 → 回退基準 → 再升級修正版（每一步真實停機與啟動）
//   本輪只改前台 public/line-order.html；不改資料表、設定、購物車保存格式，不新增瀏覽器儲存鍵。
//   核對：資料表結構與業務資料不變；購物車（商品、份數、方式、日期）不被升級／回退改動；
//         修正版「待確認」狀態只存在於該次開啟的畫面，換版本重新載入後不殘留、不能被下一張畫面沿用；
//         缺口在基準存在、修正版消失、回退後恢復、再升級後消失；前台無 JavaScript 錯誤；外部呼叫 0 次。
//   R570U_OLD_ROOT=<未修改基準程式根目錄>：必填。
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const RealDate = Date;
const TP = (h, m) => { const now = RealDate.now(); const tp = new Date(now + 8 * 3600e3); const cur = tp.getUTCHours() * 3600e3 + tp.getUTCMinutes() * 60e3 + tp.getUTCSeconds() * 1e3 + tp.getUTCMilliseconds(); return String(h * 3600e3 + m * 60e3 - cur); };
if (process.env.C4_CLOCK_OFFSET_MS === undefined) process.env.C4_CLOCK_OFFSET_MS = TP(11, 0);
const OFF = Number(process.env.C4_CLOCK_OFFSET_MS || 0);
require('./lib/c4-test-clock');
const C45 = require('./lib/c45-common');
const Seed = require('./lib/mbv2-seed');
const { H, STORE, U, sleep } = C45;
const { assert } = H;
let chromium = null; try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }
const OLD = process.env.R570U_OLD_ROOT || '';
if (!OLD || !fs.existsSync(path.join(OLD, 'server.js'))) { console.log('❌ 需要 R570U_OLD_ROOT（未修改基準程式根目錄）'); process.exit(2); }
const NEW = H.ROOT;
const LIB = path.join(__dirname, 'lib');
const dir = H.tmpDir('r570u');
const dbf = path.join(dir, 'pos.db');
const mf = C45.lineMockFiles('r570u');
const MSPATH = path.join(NEW, 'utils', 'lineMemberSession.js');
const S = (u) => execFileSync(process.execPath, ['-r', path.join(LIB, 'c4-test-clock.js'), '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString();
const d1 = C45.twDate(1);
const PRODUCTS = [[991, '升級豬心', 0, 'available', { quota: 100, price: 80 }], [993, '升級毛豆', 1, 'available', { quota: 200, price: 40 }]];
let port = 0;
async function start(root, noLogin) {
  if (!port) { const net = require('net'); port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); }); }
  const args = ['-r', path.join(LIB, 'c4-test-clock.js'), '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), 'server.js'];
  const env = { ...process.env, PORT: String(port), POS_DB_PATH: dbf, MIGRATION_TMP_DIR: path.join(dir, 'uploads'), C4_CLOCK_OFFSET_MS: String(OFF), GOOGLE_MAPS_SERVER_KEY: 'test-only-key', TZ: 'Asia/Taipei',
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
// 業務資料（商品只比對販售狀態；額度是本腳本刻意調整的測試條件）
const WATCH = /^(orders|order_|payment|line_pay|linepay|product_demand|restock_|idempot|retry|notification|line_notify|member|products$|settings$)/i;
const snap = async () => { const db = await H.openDbFile(dbf); try {
  const tabs = H.q(db, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((r) => r.name);
  const out = {}; for (const t of tabs) { if (!WATCH.test(t)) continue; let rows = H.q(db, `SELECT * FROM "${t}"`); if (t === 'products') rows = rows.filter((r) => r.store_id === STORE && (r.id === 991 || r.id === 993)).map((r) => ({ id: r.id, sale_status: r.sale_status })); if (t === 'settings') rows = rows.filter((r) => r.store_id === STORE).map((r) => [r.key, r.value]).sort(); out[t] = { n: rows.length, h: H.sha(JSON.stringify(rows)) }; }
  return out; } finally { db.close(); } };
const diffSnap = (a, b) => Object.keys({ ...a, ...b }).filter((k) => !a[k] || !b[k] || a[k].n !== b[k].n || a[k].h !== b[k].h);
const setRemain = (n) => fx((db) => db.run("UPDATE products SET line_quota_daily=100, line_quota_sold=? WHERE store_id='store_001' AND id=991", [100 - n]));

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 一起加入畫面同步與送出前重新確認 升級／回退／再升級（同一資料庫、同一瀏覽器來源）══════════');
  console.log('修正版：' + NEW + '\n基準：' + OLD);
  let srv = null; let browser = null; let ctx = null; let page = null;
  const CKEY = 'line_order_cart_' + STORE, SKEY = 'line_member_session_' + STORE;
  const u1 = U(1);
  const sessVal = JSON.stringify({ member_session: S(u1), display_name: 'U1', is_friend: true, expires_at: RealDate.now() + OFF + 6 * 3600e3 }) // R54.4 RBMR：與瀏覽器測試時鐘一致（夜間執行時位移為正）;
  const errs = []; let ext = 0;
  try {
    if (!chromium) throw new Error('playwright 不可用');
    browser = await chromium.launch(C45.launchOpts());
    srv = await start(OLD, true); await srv.stop();
    await fx((db) => { Seed.seedStore001(db); C45.seedStore(db, { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout', line_payment_linepay_enabled: '0', line_order_add_mode: 'detail_first' } });
      db.run("UPDATE products SET line_preorder_enabled=0, line_preorder_daily=0 WHERE store_id='store_001' AND id IN (991,993)"); });
    ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await ctx.addInitScript((off) => { if (!off) return; const RD = Date; class Dd extends RD { constructor(...a) { if (a.length === 0) super(RD.now() + off); else super(...a); } static now() { return RD.now() + off; } } window.Date = Dd; }, OFF);
    page = await ctx.newPage(); page.on('pageerror', (e) => errs.push(e.message)); page.on('dialog', (d) => d.accept());
    await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => { ext++; return route.abort(); });
    const pageUrl = () => `${srv.base}/line-order.html?store_id=${STORE}`;
    const ready = async () => { await page.waitForFunction(() => typeof openDemandBundleSheet === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {}); await sleep(2500);
      await page.waitForFunction(() => typeof _pdMineValid === 'function' && _pdMineValid(), null, { timeout: 10000 }).catch(() => {}); await sleep(500); };
    const go = async () => { await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); };
    const sheet = () => page.evaluate(() => { const ov = document.getElementById('demandOverlay'); const rows = Array.from(document.querySelectorAll('#demandOverlay .db-row')).map((r) => { const m = r.innerText.match(/本次可加入 (\d+) 份/); return { pid: Number(r.dataset.pid), can: m ? Number(m[1]) : 0 }; });
      return { shown: !!(ov && ov.classList.contains('show')), rows, update: ((document.getElementById('dbUpdate') || {}).innerText || '').replace(/\s+/g, ' '), submit: ((document.getElementById('dbSubmit') || {}).textContent || '').trim() }; });
    const openB = async () => { await page.evaluate(() => openDemandBundleSheet('my_list')); await sleep(1800); return sheet(); };
    const menu = async () => { await page.evaluate(async () => { try { await _c62RefreshMenuForAdd(991, 5000); } catch (e) {} }); await sleep(1000); };
    const state = async () => {
      const st = await page.evaluate((k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return 'bad'; } }, CKEY);
      const keys = await page.evaluate(() => ({ ls: Object.keys(localStorage).sort(), ss: Object.keys(sessionStorage).sort() }));
      return { stored: st && st !== 'bad' ? { cart: st.cart, mode: st.order_mode, date: st.pickup_date, time: st.pickup_time, di: st.date_intent || null } : st, keys };
    };
    const can = (v) => (v.rows.find((r) => r.pid === 991) || {}).can;
    const CART = { 993: 1 };

    // ── U0 基準：業務資料、購物車（毛豆 1）；一起加入開啟中額度 5→2 → 基準仍顯示 5（缺口；不送出） ──
    await setRemain(5);
    srv = await start(OLD);
    const o1 = await C45.pub(srv.base, 'POST', '/api/line-orders', { customer_name: '升級驗收', customer_phone: '0939570100', order_type: 'takeout', pickup_date: d1, pickup_time: '12:00', payment_method: 'cash', items: [{ product_id: 993, qty: 1 }], member_session: S(u1) });
    const r1 = await C45.pub(srv.base, 'POST', '/api/product-demand/register', { member_session: S(u1), product_id: 991, desired_qty: 5, fulfillment_pref: 'any' });
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' });
    await page.evaluate(([k, c, sk, sv]) => { localStorage.setItem(k, JSON.stringify({ version: 1, store_id: 'store_001', cart: c, order_mode: 'takeout', pickup_date: '', pickup_time: '', cart_created_at: Date.now(), cart_updated_at: Date.now() })); localStorage.setItem(sk, sv); }, [CKEY, CART, SKEY, sessVal]);
    await go(); const s0 = await state();
    const v0a = await openB();
    await srv.stop(); await setRemain(2); srv = await start(OLD); await menu();
    const v0b = await sheet();
    await srv.stop();
    const pre = await snap(); srv = await start(OLD); await srv.stop(); // 基準自己的啟動正規化（既有）
    const h0 = await schemaHash(); const b0 = await snap(); const norm = diffSnap(pre, b0);
    assert(o1.status < 300 && r1.status < 300 && JSON.stringify(s0.stored.cart) === JSON.stringify(CART) && can(v0a) === 5 && can(v0b) === 5 && !v0b.update,
      'U0 [BOOT][BR][DB] 基準：一起加入開啟中額度 5→2、頁面取得最新菜單 → 畫面仍顯示 5 份（缺口；未送出）；購物車毛豆 1', JSON.stringify({ o1: o1.status, r1: r1.status, norm, s0, v0a, v0b }));

    // ── U1 修正版：重新載入；購物車不變；開啟顯示 2；額度 2→1 → 同步顯示 1 與更新提示（保持未確認） ──
    srv = await start(NEW); await go(); const s1 = await state();
    const v1a = await openB();
    await srv.stop(); await setRemain(1); srv = await start(NEW); await menu();
    const v1b = await sheet(); const s1b = await state();
    await srv.stop();
    const h1 = await schemaHash(); const b1 = await snap();
    const newKeys = (a, b) => ({ ls: b.ls.filter((k) => !a.ls.includes(k)), ss: b.ss.filter((k) => !a.ss.includes(k)) });
    const nk1 = newKeys(s0.keys, s1b.keys);
    assert(h1 === h0 && diffSnap(b0, b1).length === 0 && JSON.stringify(s1.stored) === JSON.stringify(s0.stored) && JSON.stringify(s1b.stored) === JSON.stringify(s0.stored)
      && can(v1a) === 2 && !v1a.update && can(v1b) === 1 && /可加入 2 份 → 1 份/.test(v1b.update) && /確認更新後加入/.test(v1b.submit) && !nk1.ls.length && !nk1.ss.length,
      'U1 [BOOT][BR][DB] 修正版：結構與業務資料不變；購物車不變；額度 2→1 同步顯示 1 份與更新提示（未確認，購物車仍不變）；不新增瀏覽器儲存鍵', JSON.stringify({ h0, h1, d: diffSnap(b0, b1), s1, v1a, v1b, nk1 }));

    // ── U2 回退：重新載入（修正版的未確認狀態不殘留）；購物車不變；額度 1→2 → 基準又不同步（缺口恢復） ──
    srv = await start(OLD); await go(); const s2 = await state();
    const v2a = await openB();
    await srv.stop(); await setRemain(2); srv = await start(OLD); await menu();
    const v2b = await sheet();
    await srv.stop();
    const h2 = await schemaHash(); const b2 = await snap();
    assert(h2 === h0 && diffSnap(b0, b2).length === 0 && JSON.stringify(s2.stored) === JSON.stringify(s0.stored) && can(v2a) === 1 && !v2a.update && can(v2b) === 1 && !v2b.update,
      'U2 [BOOT][BR][DB] 回退基準：結構、業務資料、購物車不變；修正版留下的未確認畫面不殘留；缺口恢復（額度 1→2 後畫面仍顯示 1）', JSON.stringify({ h2, d: diffSnap(b0, b2), s2, v2a, v2b }));

    // ── U3 再升級：重新載入；新畫面沒有上一張畫面的確認狀態；一次點擊依畫面加入 ──
    srv = await start(NEW); await go(); const s3 = await state();
    const v3a = await openB();
    await page.click('#dbSubmit').catch(() => {}); await sleep(1500);
    const s3b = await page.evaluate(() => Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])));
    await srv.stop();
    const h3 = await schemaHash(); const b3 = await snap();
    assert(h3 === h0 && diffSnap(b0, b3).length === 0 && JSON.stringify(s3.stored) === JSON.stringify(s0.stored) && can(v3a) === 2 && !v3a.update && /^將勾選商品加入購物車/.test(v3a.submit) && s3b[991] === 2 && s3b[993] === 1,
      'U3 [BOOT][BR][DB] 再升級：結構、業務資料、購物車仍與最初相同；新畫面無遺留確認，一次點擊加入畫面顯示的 2 份（原商品不變）', JSON.stringify({ h3, d: diffSnap(b0, b3), s3, v3a, s3b }));
    srv = null;
  } catch (e) { assert(false, '（升級回退例外）', String(e && e.stack || e).split('\n').slice(0, 5).join(' | ')); }
  finally { try { if (srv) await srv.stop(); } catch {} try { if (browser) await browser.close(); } catch {} }
  assert(errs.length === 0, 'UZ [BR] 各版本前台沒有 JavaScript 錯誤', JSON.stringify(errs.slice(0, 5)));
  assert(mf.real() === 0, 'UX 外部呼叫：真實 LINE 0 次（外部主機皆被攔截：' + ext + ' 次）', JSON.stringify({ line: mf.real(), ext }));
  const sm = H.summary();
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R570U_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
