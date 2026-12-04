#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-android-open-timing-upgrade-rollback.js
// R54.4／MBV2-HF1-C6.2 ALR5「Android 補貨通知開啟耗時與加速」：同一資料庫＋同一瀏覽器來源（同一埠、同一分頁、保留分頁狀態）
//   基準 ALR4（RESTOCK_NOTICE_REUSE_STALE_HANDLER_CLEANUP_FIX）→ 候選 ALR5 → 回退 ALR4 → 再升級 ALR5（每一步真實停機與啟動）
//   每一步都做：
//     (r) 上一步（另一版）最後一次登入回呼原樣重送 → 依紀錄去重：不重開、不計數（兩版互讀開啟紀錄）
//     (a) 正常開啟：LIFF 一次導向網址 → SDK 替身二次導向 → 最終頁開購物車 1 次（4 份不變；點擊、開啟請求、view_cart 各 +1）
//     (c) 取消：商品對照暫停中顧客自行開關清單 → 紀錄 cancelled、不開窗、不計數
//     (b) 新的登入回呼開啟（外層通知參數＋code/state）→ 開購物車 1 次；同一回呼重送 → 不重開、不計數（最後做：留給下一步 (r) 重送）
//   另核對：資料表結構不變；資料差異只有本腳本刻意產生的 restock_notify_clicks；登記 7 份、購物車 4 份與格式不變；未新增儲存鍵；
//   兩版互讀對方寫入的紀錄與診斷（檢視頁同時顯示兩版）；前台無 JavaScript 錯誤；外部呼叫 0 次。LINE SDK 替身；不是真機。
//   R602U_OLD_ROOT=<未修改基準程式根目錄>：必填。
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
const OLD = process.env.R602U_OLD_ROOT || '';
if (!OLD || !fs.existsSync(path.join(OLD, 'server.js'))) { console.log('❌ 需要 R602U_OLD_ROOT（未修改基準程式根目錄）'); process.exit(2); }
const NEW = H.ROOT;
const LIB = path.join(__dirname, 'lib');
const dir = H.tmpDir('r602u');
const dbf = path.join(dir, 'pos.db');
const mf = C45.lineMockFiles('r602u');
const MSPATH = path.join(NEW, 'utils', 'lineMemberSession.js');
const S = (u) => execFileSync(process.execPath, ['-r', path.join(LIB, 'c4-test-clock.js'), '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString();
const d1 = C45.twDate(1);
const PRODUCTS = [[991, '升級豬心', 0, 'available', { quota: 100, price: 80 }], [993, '升級毛豆', 1, 'available', { quota: 200, price: 40 }]];
const RT = 'r602uTrack000000001';
const LIFFID = C45.LIFF;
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
  console.log('══════════ R54.4／MBV2-HF1-C6.2 ALR5 Android 補貨通知開啟耗時與加速 升級／回退／再升級（同一資料庫、同一瀏覽器來源）══════════');
  console.log('候選版：' + NEW + '\n基準：' + OLD);
  let srv = null; let browser = null; let ctx = null; let page = null;
  const CKEY = 'line_order_cart_' + STORE, SKEY = 'line_member_session_' + STORE, OKEY = 'restock_link_opened_' + STORE;
  const u1 = U(1);
  const sessVal = JSON.stringify({ member_session: S(u1), display_name: 'U1', is_friend: true, expires_at: RealDate.now() + OFF + 6 * 3600e3 });
  const errs = []; let ext = 0; const track = []; const vc = [];
  try {
    if (!chromium) throw new Error('playwright 不可用');
    browser = await chromium.launch(C45.launchOpts());
    srv = await start(OLD, true); await srv.stop();
    await fx((db) => { Seed.seedStore001(db); C45.seedStore(db, { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '0', line_payment_linepay_enabled: '0' } });
      const now = new RealDate(RealDate.now() + OFF).toISOString().replace('T', ' ').slice(0, 19);
      db.run(`INSERT INTO restock_notify_batches (batch_uuid, store_id, product_id, product_uuid, product_name_snapshot, fulfillment_mode, supply_date, notice_kind, message_text, link_url, message_hash, status, confirmed_at, completed_at, tracking_id)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ['00000000-0000-4000-9602-000000000991', STORE, 991, C45.puuid(991), 'snap', 'takeout', d1, 'restock', 'msg', 'https://example.invalid/', 'h602u', 'completed', now, now, RT]); });
    ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await ctx.addInitScript((off) => { if (!off) return; const RD = Date; class Dd extends RD { constructor(...a) { if (a.length === 0) super(RD.now() + off); else super(...a); } static now() { return RD.now() + off; } } window.Date = Dd; }, OFF);
    await ctx.addInitScript(() => { window.__C45_LIFF = { mode: 'resolve_then_redirect', loggedIn: false }; });
    page = await ctx.newPage(); page.on('pageerror', (e) => errs.push(e.message)); page.on('dialog', (d) => d.accept());
    page.on('request', (r) => { const u = r.url(); if (/\/api\/product-demand\/track\/open/.test(u) && r.method() === 'POST') track.push(1);
      if (/\/api\/analytics\/events/.test(u) && r.method() === 'POST') { try { const b = JSON.parse(r.postData() || '{}'); if (b.event_name === 'view_cart') vc.push(1); } catch (e) {} } });
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)(?!static\.line-scdn\.net)/, (route) => { ext++; return route.abort(); });
    await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
    let holdRef = false; const held = [];
    await page.route(/product-demand\/product-ref/, (route) => { if (holdRef) { held.push(route); return; } return route.continue(); });
    const inner = `?store_id=${STORE}&product_ref=${C45.puuid(991)}&src=restock&m=takeout&d=${d1}&rt=${RT}`;
    const pageUrl = () => `${srv.base}/line-order.html?store_id=${STORE}`;
    const primaryUrl = () => `${srv.base}/line-order.html?liff.state=${encodeURIComponent(inner)}`;
    const outer = () => `${srv.base}/line-order.html${inner}`;
    const cbUrl = (c, s) => `${srv.base}/line-order.html${inner}&code=${c}&state=${encodeURIComponent(s)}&liffClientId=${LIFFID}&liffRedirectUri=x`;
    const ready = async () => { await page.waitForFunction(() => typeof openCartSheet === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {}); };
    const scr = () => page.evaluate(() => { const o = document.getElementById('demandOverlay'); const c = document.getElementById('cartSheet');
      return { list: !!(o && o.classList.contains('show')), cart: !!(c && c.classList.contains('show')), qty: Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])) }; }).catch(() => ({ list: false, cart: false, qty: {} }));
    const watch = async (ms) => { const t0 = RealDate.now(); const ever = { cart: false, list: false }; let last = null; while (RealDate.now() - t0 < ms) { const v = await scr(); last = v; if (v.cart) ever.cart = true; if (v.list) ever.list = true; await sleep(150); } return { ever, last }; };
    const recObj = () => page.evaluate((k) => { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch (e) { return 'bad'; } }, OKEY);
    const keys = () => page.evaluate(() => ({ ls: Object.keys(localStorage).sort(), ss: Object.keys(sessionStorage).filter((k) => !k.startsWith('__')).sort() }));
    const cartNow = () => page.evaluate((k) => { const st = JSON.parse(localStorage.getItem(k) || 'null') || {}; return { cart: JSON.stringify(st.cart || {}), fmt: Object.keys(st).sort().join(',') }; }, CKEY);
    const viewer = async () => { await page.goto(`${srv.base}/line-order.html?store_id=${STORE}&restock_diag=1`, { waitUntil: 'domcontentloaded' }); await sleep(1500); return page.evaluate(() => ((document.getElementById('restockDiagText') || {}).textContent || '')); };
    const closeCart = () => page.evaluate(() => { try { closeSheet('cartSheet'); } catch (e) {} }).catch(() => {});
    const snapC = async () => ({ c: await count('restock_notify_clicks'), t: track.length, v: vc.length });
    const dlt = (a, b) => ({ dClicks: b.c - a.c, dTrack: b.t - a.t, dVc: b.v - a.v });
    const go = async (url) => { await page.goto(url, { waitUntil: 'domcontentloaded' }); await ready(); };
    let cbn = 0; let lastCb = null;
    const step = async (ver) => {
      const out = {};
      // (r) 上一步（另一版）最後一次回呼原樣重送
      if (lastCb) { const s0 = await snapC(); await go(cbUrl(lastCb.c, lastCb.s)); const w = await watch(3000); out.r = { ever: w.ever, ...dlt(s0, await snapC()) }; await closeCart();
        out.v = await viewer(); } // 檢視頁：此時最近 6 筆同時含上一版與本版的紀錄
      // (a) 一次導向 → 最終頁
      { const s0 = await snapC(); await go(pageUrl()); await page.goto(primaryUrl(), { waitUntil: 'commit' }); await sleep(800); await ready(); const w = await watch(3500); const r = await recObj();
        out.a = { ever: w.ever, qty: w.last.qty, st: r && r.st, ...dlt(s0, await snapC()) }; await closeCart(); }
      // (c) 取消
      { const s0 = await snapC(); holdRef = true; await go(outer()); for (let i = 0; i < 80 && !held.length; i++) await sleep(100); await sleep(500);
        await page.evaluate(() => { openMyDemandsSheet(); }); await sleep(500); await page.evaluate(() => { try { closeDemandSheet(); } catch (e) {} }); await sleep(300);
        holdRef = false; for (const h of held.splice(0)) { try { await h.continue(); } catch (e) {} }
        const w = await watch(3000); const r = await recObj(); out.c = { ever: w.ever, st: r && r.st, ...dlt(s0, await snapC()) }; }
      // (b) 新的登入回呼 → 開 1 次；同一回呼重送 → 不重開
      { cbn++; const c = 'UPGCODE' + cbn + 'x' + ver, s = 'upgstate' + cbn; const s0 = await snapC(); await go(cbUrl(c, s)); const w1 = await watch(3500); await closeCart();
        const s1 = await snapC(); await go(cbUrl(c, s)); const w2 = await watch(3000); await closeCart();
        out.b = { first: { ever: w1.ever, ...dlt(s0, s1) }, resend: { ever: w2.ever, ...dlt(s1, await snapC()) } }; lastCb = { c, s }; }
      return out;
    };
    const okStep = (o, first) => (first || (o.r && !o.r.ever.cart && !o.r.ever.list && o.r.dClicks === 0 && o.r.dTrack === 0))
      && o.a.ever.cart && o.a.qty['991'] === 4 && o.a.st === 'shown' && o.a.dClicks === 1 && o.a.dTrack === 1 && o.a.dVc === 1
      && o.b.first.ever.cart && o.b.first.dClicks === 1 && !o.b.resend.ever.cart && !o.b.resend.ever.list && o.b.resend.dClicks === 0 && o.b.resend.dTrack === 0
      && !o.c.ever.cart && !o.c.ever.list && o.c.st === 'cancelled' && o.c.dClicks === 0 && o.c.dTrack === 0;
    const CART = { 991: 4, 993: 1 };
    // ── U0 基準 ALR4 ──
    srv = await start(OLD, true);
    const r1 = await C45.pub(srv.base, 'POST', '/api/product-demand/register', { member_session: S(u1), product_id: 991, desired_qty: 7, fulfillment_pref: 'any' });
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' });
    await page.evaluate(([k, c, sk, sv]) => { localStorage.setItem(k, JSON.stringify({ version: 1, store_id: 'store_001', cart: c, order_mode: 'takeout', pickup_date: '', pickup_time: '', cart_created_at: Date.now(), cart_updated_at: Date.now() })); localStorage.setItem(sk, sv); }, [CKEY, CART, SKEY, sessVal]);
    const o0 = await step('alr4');
    const keys0 = await keys(); const cart0 = await cartNow();
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); await srv.stop();
    const pre = await snap(); srv = await start(OLD, true); await srv.stop();
    const h0 = await schemaHash(); const b0 = await snap(); const reg0 = await regRows(); const norm = diffSnap(pre, b0);
    assert(r1.status < 300 && okStep(o0, true) && cart0.cart === JSON.stringify(CART),
      'U0 [BOOT][BR][DB][ST][EV] 基準 ALR4：一次導向後開購物車 1 次（4 份）；新的回呼開 1 次、同一回呼重送不重開；等待中取消記為 cancelled、不計數', JSON.stringify({ o0, norm }));
    // ── U1 升級 ALR5 ──
    srv = await start(NEW, true);
    const o1 = await step('alr5a');
    const keys1 = await keys(); const cart1 = await cartNow(); const v1 = o1.v || '';
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); await srv.stop();
    const h1 = await schemaHash(); const b1s = await snap(); const d1x = diffSnap(b0, b1s); const reg1 = await regRows();
    const newKeys = (k) => k.ls.filter((x) => !keys0.ls.includes(x)).concat(k.ss.filter((x) => !keys0.ss.includes(x)));
    assert(h1 === h0 && d1x.every((t) => t === 'restock_notify_clicks') && JSON.stringify(reg1) === JSON.stringify(reg0) && cart1.cart === JSON.stringify(CART) && cart1.fmt === cart0.fmt
      && okStep(o1) && newKeys(keys1).length === 0 && /R54\.4-C6\.2-ALR5/.test(v1) && /R54\.4-C6\.2-ALR4/.test(v1) && /計時 /.test(v1),
      'U1 [BOOT][BR][DB][ST][EV] 升級 ALR5：ALR4 留下的回呼紀錄被讀取（重送不重開、不計數）；一次導向開購物車 1 次；新回呼開 1 次、重送不重開；取消記為 cancelled；結構、登記、購物車與格式不變；未新增儲存鍵；檢視頁同時顯示 ALR4／ALR5 紀錄（ALR5 含計時）',
      JSON.stringify({ o1: { ...o1, v: undefined }, v: v1.slice(0, 900), d: d1x, newKeys: newKeys(keys1) }));
    // ── U2 回退 ALR4 ──
    srv = await start(OLD, true);
    const o2 = await step('alr4b'); const v2 = o2.v || ''; const keys2 = await keys(); const cart2 = await cartNow();
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); await srv.stop();
    const h2 = await schemaHash(); const b2s = await snap(); const d2x = diffSnap(b1s, b2s);
    assert(h2 === h0 && d2x.every((t) => t === 'restock_notify_clicks') && okStep(o2) && /R54\.4-C6\.2-ALR5/.test(v2) && /R54\.4-C6\.2-ALR4/.test(v2) && cart2.cart === JSON.stringify(CART) && newKeys(keys2).length === 0,
      'U2 [BOOT][BR][DB][EV] 回退 ALR4：讀取 ALR5 寫入的開啟紀錄與診斷不出錯（重送不重開、檢視頁顯示兩版）；開啟、去重、取消正常；購物車不變', JSON.stringify({ o2: { ...o2, v: undefined }, v: v2.slice(0, 900), d: d2x }));
    // ── U3 再升級 ALR5 ──
    srv = await start(NEW, true);
    const o3 = await step('alr5b'); const cart3 = await cartNow();
    await srv.stop();
    const h3 = await schemaHash(); const b3s = await snap(); const d3x = diffSnap(b2s, b3s); const reg3 = await regRows();
    assert(h3 === h0 && d3x.every((t) => t === 'restock_notify_clicks') && JSON.stringify(reg3) === JSON.stringify(reg0) && okStep(o3) && cart3.cart === JSON.stringify(CART),
      'U3 [BOOT][BR][DB][EV] 再升級 ALR5：讀取回退版紀錄；開啟、去重、取消正常；登記與購物車不變', JSON.stringify({ o3: { ...o3, v: undefined }, d: d3x }));
    srv = null;
  } catch (e) { assert(false, '（升級回退例外）', String(e && e.stack || e).split('\n').slice(0, 5).join(' | ')); }
  finally { try { if (srv) await srv.stop(); } catch {} try { if (browser) await browser.close(); } catch {} }
  assert(errs.length === 0, 'UZ [BR] 各版本前台沒有 JavaScript 錯誤', JSON.stringify(errs.slice(0, 5)));
  assert(mf.real() === 0, 'UX 外部呼叫：真實 LINE 0 次（外部主機皆被攔截：' + ext + ' 次）', JSON.stringify({ line: mf.real(), ext }));
  const sm = H.summary();
  const out = { pass: sm.passCount, fail: sm.failCount, results: sm.results.map((r) => ({ ok: r.ok, name: r.name, detail: String(r.detail || '').slice(0, 6000) })) };
  if (process.env.R602U_RESULT_FILE) fs.writeFileSync(process.env.R602U_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R602U_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
