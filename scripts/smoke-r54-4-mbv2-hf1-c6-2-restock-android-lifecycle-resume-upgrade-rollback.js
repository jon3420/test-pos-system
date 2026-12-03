#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-android-lifecycle-resume-upgrade-rollback.js
// R54.4／MBV2-HF1-C6.2 Android 補貨通知頁面生命週期與自動開啟接續：同一資料庫＋同一瀏覽器來源（同一埠、同一分頁）
//   基準（RESTOCK_CALLBACK_IDENTITY_TIMEOUT_FALLBACK_DEDUPE_FIX）→ 候選版 → 回退 → 再升級（每一步真實停機與啟動）
//   情境：已登記 7 份、購物車已有 4 份的會員，以 Android 真機紀錄的入口（外層通知參數、一般 navigate）點同一則通知；
//         「生命週期」開啟＝首屏 /api/line-menu 等待中派送 pagehide → pageshow 後才放行首屏。
//   核對：資料表結構不變；訂單、付款、補貨登記、通知資料不遺失、不重複（只多本腳本刻意產生的開啟紀錄）；
//         購物車保存格式與內容不變（4 份不會變成 7／8 或遺失）；瀏覽器儲存鍵不新增；開啟去重紀錄與診斷紀錄在兩版之間可互讀；
//         缺口在基準存在、候選版消失、回退後恢復、再升級後消失；前台無 JavaScript 錯誤；外部呼叫 0 次。
//   LINE SDK 為測試替身（不導向）；不是真機。
//   R597U_OLD_ROOT=<未修改基準程式根目錄>：必填。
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
const OLD = process.env.R597U_OLD_ROOT || '';
if (!OLD || !fs.existsSync(path.join(OLD, 'server.js'))) { console.log('❌ 需要 R597U_OLD_ROOT（未修改基準程式根目錄）'); process.exit(2); }
const NEW = H.ROOT;
const LIB = path.join(__dirname, 'lib');
const dir = H.tmpDir('r597u');
const dbf = path.join(dir, 'pos.db');
const mf = C45.lineMockFiles('r597u');
const MSPATH = path.join(NEW, 'utils', 'lineMemberSession.js');
const S = (u) => execFileSync(process.execPath, ['-r', path.join(LIB, 'c4-test-clock.js'), '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString();
const d1 = C45.twDate(1);
const PRODUCTS = [[991, '升級豬心', 0, 'available', { quota: 100, price: 80 }], [993, '升級毛豆', 1, 'available', { quota: 200, price: 40 }]];
const RT = 'r597uTrack000000001';
const SDK = `(function(){ window.liff={ init:function(){ return new Promise(function(r){ setTimeout(r,30); }); },
    ready:Promise.resolve(), isLoggedIn:function(){ return false; }, isInClient:function(){ return true; }, getIDToken:function(){ return null; }, getAccessToken:function(){ return null; },
    getProfile:async function(){ return {}; }, getFriendship:async function(){ return { friendFlag:true }; }, requestFriendship:async function(){ return {}; },
    login:function(){}, logout:function(){}, openWindow:function(){}, getOS:function(){ return 'web'; }, getLanguage:function(){ return 'zh-TW'; }, getContext:function(){ return {}; }, isApiAvailable:function(){ return true; } }; })();`;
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
  return { proc, base, tok, root, stop: () => new Promise((res) => { if (proc.exitCode != null || proc.signalCode) return res(); proc.once('exit', () => res()); proc.kill('SIGTERM'); setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} }, 5000); }) };
}
const fx = async (fn) => { const db = await H.openDbFile(dbf); try { fn(db); H.saveDbFile(db, dbf); } finally { db.close(); } };
const schemaHash = async () => { const db = await H.openDbFile(dbf); try { return H.sha(JSON.stringify(H.q(db, "SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name"))); } finally { db.close(); } };
const WATCH = /^(orders|order_|payment|line_pay|linepay|product_demand|restock_|idempot|retry|notification|line_notify|member|products$|settings$)/i;
const snap = async () => { const db = await H.openDbFile(dbf); try {
  const tabs = H.q(db, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((r) => r.name);
  const out = {}; for (const t of tabs) { if (!WATCH.test(t) || t === 'product_demand_sweep_cursors') continue; let rows = H.q(db, `SELECT * FROM "${t}"`); if (t === 'products') rows = rows.filter((r) => r.store_id === STORE && (r.id === 991 || r.id === 993)).map((r) => ({ id: r.id, sale_status: r.sale_status })); if (t === 'settings') rows = rows.filter((r) => r.store_id === STORE).map((r) => [r.key, r.value]); out[t] = { n: rows.length, h: H.sha(JSON.stringify(rows)) }; }
  return out; } finally { db.close(); } };
const diffSnap = (a, b) => Object.keys({ ...a, ...b }).filter((k) => !a[k] || !b[k] || a[k].n !== b[k].n || a[k].h !== b[k].h);
const count = async (t) => { const db = await H.openDbFile(dbf); try { return H.q1(db, `SELECT COUNT(*) AS n FROM "${t}"`).n; } finally { db.close(); } };
const regRows = async () => { const db = await H.openDbFile(dbf); try { return H.q(db, 'SELECT product_id, desired_qty, status FROM product_demand_requests ORDER BY id'); } finally { db.close(); } };

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 Android 補貨通知生命週期接續 升級／回退／再升級（同一資料庫、同一瀏覽器來源）══════════');
  console.log('候選版：' + NEW + '\n基準：' + OLD);
  let srv = null; let browser = null; let ctx = null; let page = null;
  const CKEY = 'line_order_cart_' + STORE, SKEY = 'line_member_session_' + STORE, OKEY = 'restock_link_opened_' + STORE, DKEY = 'restock_link_diag_hist_' + STORE;
  const u1 = U(1);
  const sessVal = JSON.stringify({ member_session: S(u1), display_name: 'U1', is_friend: true, expires_at: RealDate.now() + OFF + 6 * 3600e3 });
  const errs = []; let ext = 0;
  const held = []; let holdMenu = false;
  try {
    if (!chromium) throw new Error('playwright 不可用');
    browser = await chromium.launch(C45.launchOpts());
    srv = await start(OLD, true); await srv.stop();
    await fx((db) => { Seed.seedStore001(db); C45.seedStore(db, { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout', line_payment_linepay_enabled: '0' } });
      const now = new RealDate(RealDate.now() + OFF).toISOString().replace('T', ' ').slice(0, 19);
      db.run(`INSERT INTO restock_notify_batches (batch_uuid, store_id, product_id, product_uuid, product_name_snapshot, fulfillment_mode, supply_date, notice_kind, message_text, link_url, message_hash, status, confirmed_at, completed_at, tracking_id)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ['00000000-0000-4000-9597-000000000991', STORE, 991, C45.puuid(991), 'snap', 'takeout', d1, 'restock', 'msg', 'https://example.invalid/', 'h597u', 'completed', now, now, RT]); });
    ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await ctx.addInitScript((off) => { if (!off) return; const RD = Date; class Dd extends RD { constructor(...a) { if (a.length === 0) super(RD.now() + off); else super(...a); } static now() { return RD.now() + off; } } window.Date = Dd; }, OFF);
    page = await ctx.newPage(); page.on('pageerror', (e) => errs.push(e.message)); page.on('dialog', (d) => d.accept());
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => { ext++; return route.abort(); });
    await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: SDK }));
    await page.route(/\/api\/line-menu/, (route) => { if (holdMenu) { held.push(route); return; } return route.continue(); });
    const qs = `?store_id=${STORE}&product_ref=${C45.puuid(991)}&src=restock&m=takeout&d=${d1}&rt=${RT}`;
    const pageUrl = () => `${srv.base}/line-order.html?store_id=${STORE}`;
    const outer = () => `${srv.base}/line-order.html${qs}`;
    const ready = async () => { await page.waitForFunction(() => typeof openCartSheet === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {}); };
    const scr = () => page.evaluate(() => { const o = document.getElementById('demandOverlay'); const c = document.getElementById('cartSheet');
      return { list: !!(o && o.classList.contains('show')), cart: !!(c && c.classList.contains('show')) }; });
    const settleScr = async (ms) => { const t0 = RealDate.now(); let v = null; while (RealDate.now() - t0 < ms) { v = await scr(); if (v.cart || v.list) break; await sleep(200); } await sleep(1500); v = await scr(); return v.cart ? 'cart' : (v.list ? 'list' : 'none'); };
    const visit = async () => { await page.goto(outer(), { waitUntil: 'domcontentloaded' }); await ready(); return settleScr(9000); };
    // 首屏等待中 pagehide → pageshow（同一文件恢復），之後才放行首屏
    const visitLc = async () => {
      holdMenu = true; await page.goto(outer(), { waitUntil: 'domcontentloaded' });
      for (let i = 0; i < 100 && !held.length; i++) await sleep(100);
      await page.evaluate(() => { window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false })); });
      await sleep(300); await page.evaluate(() => { window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); });
      holdMenu = false; for (const h of held.splice(0)) { try { await h.continue(); } catch (e) {} }
      await ready(); return settleScr(9000); };
    const reload = async () => { await page.reload({ waitUntil: 'domcontentloaded' }); await ready(); await sleep(5000); const v = await scr(); return v.cart ? 'cart' : (v.list ? 'list' : 'none'); };
    const closeCart = () => page.evaluate(() => { try { closeSheet('cartSheet'); } catch (e) {} });
    const keys = () => page.evaluate(() => ({ ls: Object.keys(localStorage).sort(), ss: Object.keys(sessionStorage).sort() }));
    const cartNow = () => page.evaluate((k) => { const st = JSON.parse(localStorage.getItem(k) || 'null') || {}; return { cart: JSON.stringify(st.cart || {}), fmt: Object.keys(st).sort().join(',') }; }, CKEY);
    const rec = () => page.evaluate((k) => { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch (e) { return 'bad'; } }, OKEY);
    const hist = () => page.evaluate((k) => { try { return JSON.parse(localStorage.getItem(k) || '[]'); } catch (e) { return 'bad'; } }, DKEY);
    const viewer = async () => { await page.goto(`${srv.base}/line-order.html?store_id=${STORE}&restock_diag=1`, { waitUntil: 'domcontentloaded' }); await sleep(1500); return page.evaluate(() => ((document.getElementById('restockDiagText') || {}).textContent || '')); };
    const CART = { 991: 4, 993: 1 };

    // ── U0 基準：缺口重現 ──
    srv = await start(OLD);
    const r1 = await C45.pub(srv.base, 'POST', '/api/product-demand/register', { member_session: S(u1), product_id: 991, desired_qty: 7, fulfillment_pref: 'any' });
    const o1 = await C45.pub(srv.base, 'POST', '/api/line-orders', { customer_name: '升級驗收', customer_phone: '0939597100', order_type: 'takeout', pickup_date: d1, pickup_time: '12:00', payment_method: 'cash', items: [{ product_id: 993, qty: 1 }], member_session: S(u1) });
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' });
    await page.evaluate(([k, c, sk, sv]) => { localStorage.setItem(k, JSON.stringify({ version: 1, store_id: 'store_001', cart: c, order_mode: 'takeout', pickup_date: '', pickup_time: '', cart_created_at: Date.now(), cart_updated_at: Date.now() })); localStorage.setItem(sk, sv); }, [CKEY, CART, SKEY, sessVal]);
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); await sleep(1000);
    const cA = await count('restock_notify_clicks');
    const a1 = await visitLc(); const cA1 = await count('restock_notify_clicks'); const recA1 = await rec();
    const a2 = await visit(); const cA2 = await count('restock_notify_clicks'); await closeCart();
    const a3 = await reload(); const cA3 = await count('restock_notify_clicks');
    const keys0 = await keys(); const cart0 = await cartNow();
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); await srv.stop();
    // 基準快照取在「基準再啟動一次」之後（伺服器啟動時既有的資料整理不算本輪變更；與前輪升級腳本相同做法）
    const pre = await snap(); srv = await start(OLD, true); await srv.stop();
    const h0 = await schemaHash(); const b0 = await snap(); const reg0 = await regRows(); const norm = diffSnap(pre, b0);
    assert(r1.status < 300 && o1.status < 300 && a1 === 'none' && cA1 === cA && recA1 && recA1.st === 'pending' && a2 === 'cart' && cA2 === cA1 + 1 && a3 === 'none' && cA3 === cA2 && cart0.cart === JSON.stringify(CART),
      'U0 [BOOT][BR][DB] 基準：首屏等待中 pagehide → pageshow 後通知停在 pending、不開（缺口重現）；一般開啟開購物車並計 1 次；重新整理不重開', JSON.stringify({ a: [a1, a2, a3], c: [cA, cA1, cA2, cA3], recA1: recA1 && recA1.st, norm }));

    // ── U1 升級：候選版 ──
    srv = await start(NEW);
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); await sleep(600);
    const b1 = await reload(); const c1a = await count('restock_notify_clicks'); // 基準留下的 shown 紀錄（非導向重新整理頁）
    const b2 = await visitLc(); const c1b = await count('restock_notify_clicks'); const recB2 = await rec(); await closeCart();
    const b3 = await reload(); const c1c = await count('restock_notify_clicks');
    const keys1 = await keys(); const cart1 = await cartNow(); const hist1 = await hist();
    const v1 = await viewer();
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); await srv.stop();
    const h1 = await schemaHash(); const b1s = await snap(); const d1x = diffSnap(b0, b1s); const reg1 = await regRows();
    const newKeys = (k) => k.ls.filter((x) => !keys0.ls.includes(x)).concat(k.ss.filter((x) => !keys0.ss.includes(x)));
    assert(h1 === h0 && d1x.every((t) => t === 'restock_notify_clicks') && JSON.stringify(reg1) === JSON.stringify(reg0) && cart1.cart === JSON.stringify(CART) && cart1.fmt === cart0.fmt
      && b1 === 'none' && c1a === cA3 && b2 === 'cart' && c1b === c1a + 1 && recB2 && recB2.st === 'shown' && b3 === 'none' && c1c === c1b && newKeys(keys1).length === 0
      && Array.isArray(hist1) && hist1.some((x) => !x.ver) && hist1.some((x) => x.ver) && /舊版（無標記）/.test(v1) && /R54\.4-C6\.2-ALR1/.test(v1),
      'U1 [BOOT][BR][DB][ST] 升級：基準留下的開啟／診斷紀錄存在時載入不出錯、不自動開啟；首屏等待中 pagehide → pageshow 後接續開購物車（4 份）、計 1 次；重新整理不重開；結構、登記、購物車與格式不變、未新增儲存鍵；診斷可同時顯示舊版（無標記）與新版紀錄',
      JSON.stringify({ b: [b1, b2, b3], c: [cA3, c1a, c1b, c1c], d: d1x, newKeys: newKeys(keys1), histVer: Array.isArray(hist1) ? hist1.map((x) => x.ver || '-') : hist1 }));

    // ── U2 回退：基準讀取候選版紀錄 ──
    srv = await start(OLD);
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); await sleep(600);
    const e1 = await reload(); const c2a = await count('restock_notify_clicks');
    const e2 = await visitLc(); const c2b = await count('restock_notify_clicks');
    const e3 = await visit(); const c2c = await count('restock_notify_clicks'); await closeCart();
    const v2 = await viewer(); const keys2 = await keys(); const cart2 = await cartNow();
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); await srv.stop();
    const h2 = await schemaHash(); const b2s = await snap(); const d2x = diffSnap(b1s, b2s);
    assert(h2 === h0 && d2x.every((t) => t === 'restock_notify_clicks') && e1 === 'none' && c2a === c1c && e2 === 'none' && c2b === c2a && e3 === 'cart' && c2c === c2b + 1 && v2.length > 0 && cart2.cart === JSON.stringify(CART) && newKeys(keys2).length === 0,
      'U2 [BOOT][BR][DB] 回退：候選版的開啟紀錄與診斷（含新增欄位）在基準可讀、不出錯（載入不自動開啟、檢視頁正常）；生命週期缺口恢復（停在 pending）；一般開啟正常、購物車不變', JSON.stringify({ e: [e1, e2, e3], c: [c1c, c2a, c2b, c2c], d: d2x, viewerLen: v2.length }));

    // ── U3 再升級 ──
    srv = await start(NEW);
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); await sleep(600);
    const f1 = await reload(); const c3a = await count('restock_notify_clicks');
    const f2 = await visitLc(); const c3b = await count('restock_notify_clicks'); await closeCart();
    const f3 = await reload(); const c3c = await count('restock_notify_clicks'); const cart3 = await cartNow();
    await srv.stop();
    const h3 = await schemaHash(); const b3s = await snap(); const d3x = diffSnap(b2s, b3s); const reg3 = await regRows();
    assert(h3 === h0 && d3x.every((t) => t === 'restock_notify_clicks') && JSON.stringify(reg3) === JSON.stringify(reg0) && f1 === 'none' && c3a === c2c && f2 === 'cart' && c3b === c3a + 1 && f3 === 'none' && c3c === c3b && cart3.cart === JSON.stringify(CART),
      'U3 [BOOT][BR][DB] 再升級：讀取基準紀錄不出錯、不自動開啟；生命週期後接續開購物車並計 1 次；重新整理不重開；登記與購物車不變', JSON.stringify({ f: [f1, f2, f3], c: [c2c, c3a, c3b, c3c], d: d3x }));
    srv = null;
  } catch (e) { assert(false, '（升級回退例外）', String(e && e.stack || e).split('\n').slice(0, 5).join(' | ')); }
  finally { try { if (srv) await srv.stop(); } catch {} try { if (browser) await browser.close(); } catch {} }
  assert(errs.length === 0, 'UZ [BR] 各版本前台沒有 JavaScript 錯誤', JSON.stringify(errs.slice(0, 5)));
  assert(mf.real() === 0, 'UX 外部呼叫：真實 LINE 0 次（外部主機皆被攔截：' + ext + ' 次）', JSON.stringify({ line: mf.real(), ext }));
  const sm = H.summary();
  const out = { pass: sm.passCount, fail: sm.failCount, results: sm.results.map((r) => ({ ok: r.ok, name: r.name, detail: String(r.detail || '').slice(0, 4000) })) };
  if (process.env.R597U_RESULT_FILE) fs.writeFileSync(process.env.R597U_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R597U_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
