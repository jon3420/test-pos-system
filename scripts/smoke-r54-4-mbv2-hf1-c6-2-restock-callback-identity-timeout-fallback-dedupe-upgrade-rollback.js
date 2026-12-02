#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-callback-identity-timeout-fallback-dedupe-upgrade-rollback.js
// R54.4／MBV2-HF1-C6.2 補貨通知回呼識別逾時與備援摘要去重：同一資料庫＋同一瀏覽器來源（同一埠、同一分頁）
//   基準（RESTOCK_NOTICE_CART_ROUTING_REOPEN_FIX）→ 候選版 → 回退 → 再升級（每一步真實停機與啟動）
//   Web Crypto 邊界：init script 依本分頁 sessionStorage「__dg_mode」（native／reject／hold）決定每次 digest 結果。
//   情境：已登記 7 份、購物車已有 4 份的會員，以「外層通知參數＋LIFF 登入回呼」（outer_cb）與一般外層連結（outer）反覆點同一則通知。
//   核對：資料表結構不變；訂單、付款、補貨登記、通知資料不遺失、不重複（只多本腳本刻意產生的開啟紀錄）；
//         購物車保存格式與內容不變（4 份不會變成 7／8 或遺失）；瀏覽器儲存鍵不新增；
//         各版本互相留下的開啟去重紀錄可讀、不出錯；缺口在基準存在、候選版消失、回退後恢復、再升級後消失；
//         前台無 JavaScript 錯誤；外部呼叫 0 次。
//   LINE SDK 為測試替身（回呼頁不導向）；不是真機。
//   R596U_OLD_ROOT=<未修改基準程式根目錄>：必填。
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
const OLD = process.env.R596U_OLD_ROOT || '';
if (!OLD || !fs.existsSync(path.join(OLD, 'server.js'))) { console.log('❌ 需要 R596U_OLD_ROOT（未修改基準程式根目錄）'); process.exit(2); }
const NEW = H.ROOT;
const LIB = path.join(__dirname, 'lib');
const dir = H.tmpDir('r596u');
const dbf = path.join(dir, 'pos.db');
const mf = C45.lineMockFiles('r596u');
const MSPATH = path.join(NEW, 'utils', 'lineMemberSession.js');
const S = (u) => execFileSync(process.execPath, ['-r', path.join(LIB, 'c4-test-clock.js'), '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString();
const d1 = C45.twDate(1);
const PRODUCTS = [[991, '升級豬心', 0, 'available', { quota: 100, price: 80 }], [993, '升級毛豆', 1, 'available', { quota: 200, price: 40 }]];
const RT = 'r596uTrack000000001';
const SDK2 = `(function(){
  window.liff={ init:function(){ var u=new URL(location.href); var st=u.searchParams.get('liff.state'); var cb=u.searchParams.has('code')||u.searchParams.has('liffClientId');
      if(st!==null && !cb){ u.searchParams.delete('liff.state'); var qi=st.indexOf('?'); if(qi>=0){ new URLSearchParams(st.slice(qi+1)).forEach(function(v,k){ if(!u.searchParams.has(k)) u.searchParams.append(k,v); }); } var t=u.toString(); return new Promise(function(r){ r(); setTimeout(function(){ location.replace(t); },40); }); }
      return Promise.resolve(); },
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
  const out = {}; for (const t of tabs) { if (!WATCH.test(t) || t === 'product_demand_sweep_cursors') continue; let rows = H.q(db, `SELECT * FROM "${t}"`); if (t === 'products') rows = rows.filter((r) => r.store_id === STORE && (r.id === 991 || r.id === 993)).map((r) => ({ id: r.id, sale_status: r.sale_status })); if (t === 'settings') rows = rows.filter((r) => r.store_id === STORE).map((r) => [r.key, r.value]).sort(); out[t] = { n: rows.length, h: H.sha(JSON.stringify(rows)) }; }
  return out; } finally { db.close(); } };
const diffSnap = (a, b) => Object.keys({ ...a, ...b }).filter((k) => !a[k] || !b[k] || a[k].n !== b[k].n || a[k].h !== b[k].h);
const count = async (t) => { const db = await H.openDbFile(dbf); try { return H.q1(db, `SELECT COUNT(*) AS n FROM "${t}"`).n; } finally { db.close(); } };
const regRows = async () => { const db = await H.openDbFile(dbf); try { return H.q(db, 'SELECT product_id, desired_qty, status FROM product_demand_requests ORDER BY id'); } finally { db.close(); } };

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 補貨通知依購物車分流與再次開啟 升級／回退／再升級（同一資料庫、同一瀏覽器來源）══════════');
  console.log('候選版：' + NEW + '\n基準：' + OLD);
  let srv = null; let browser = null; let ctx = null; let page = null;
  const CKEY = 'line_order_cart_' + STORE, SKEY = 'line_member_session_' + STORE, OKEY = 'restock_link_opened_' + STORE;
  const u1 = U(1);
  const sessVal = JSON.stringify({ member_session: S(u1), display_name: 'U1', is_friend: true, expires_at: RealDate.now() + OFF + 6 * 3600e3 });
  const errs = []; let ext = 0; let cbN = 0;
  try {
    if (!chromium) throw new Error('playwright 不可用');
    browser = await chromium.launch(C45.launchOpts());
    srv = await start(OLD, true); await srv.stop();
    await fx((db) => { Seed.seedStore001(db); C45.seedStore(db, { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout', line_payment_linepay_enabled: '0' } });
      const now = new RealDate(RealDate.now() + OFF).toISOString().replace('T', ' ').slice(0, 19);
      db.run(`INSERT INTO restock_notify_batches (batch_uuid, store_id, product_id, product_uuid, product_name_snapshot, fulfillment_mode, supply_date, notice_kind, message_text, link_url, message_hash, status, confirmed_at, completed_at, tracking_id)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ['00000000-0000-4000-9596-000000000991', STORE, 991, C45.puuid(991), 'snap', 'takeout', d1, 'restock', 'msg', 'https://example.invalid/', 'h596u', 'completed', now, now, RT]); });
    ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await ctx.addInitScript((off) => { if (!off) return; const RD = Date; class Dd extends RD { constructor(...a) { if (a.length === 0) super(RD.now() + off); else super(...a); } static now() { return RD.now() + off; } } window.Date = Dd; }, OFF);
    await ctx.addInitScript(() => { try { const sub = crypto.subtle; const orig = sub.digest.bind(sub);
      sub.digest = function (a, d) { let m = 'native'; try { m = sessionStorage.getItem('__dg_mode') || 'native'; } catch (e) {}
        if (m === 'reject') return Promise.reject(new Error('digest rejected (test boundary)'));
        if (m === 'hold') return new Promise((res, rej) => { (window.__dgQ = window.__dgQ || []).push(() => orig(a, d).then(res, rej)); });
        return orig(a, d); }; } catch (e) {} });
    page = await ctx.newPage(); page.on('pageerror', (e) => errs.push(e.message)); page.on('dialog', (d) => d.accept());
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => { ext++; return route.abort(); });
    await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: SDK2 }));
    const qs = `?store_id=${STORE}&product_ref=${C45.puuid(991)}&src=restock&m=takeout&d=${d1}&rt=${RT}`;
    const pageUrl = () => `${srv.base}/line-order.html?store_id=${STORE}`;
    const outer = () => `${srv.base}/line-order.html${qs}`;
    const outerCb = (code) => `${srv.base}/line-order.html${qs}&code=${code || ('UPGOCB' + (++cbN) + 'x')}&state=ust${cbN}abc&liffClientId=2000000000&liffRedirectUri=x`;
    const ready = async () => { await page.waitForFunction(() => typeof openCartSheet === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {}); };
    const scr = () => page.evaluate(() => { const o = document.getElementById('demandOverlay'); const c = document.getElementById('cartSheet');
      return { list: !!(o && o.classList.contains('show')), cart: !!(c && c.classList.contains('show')), cn: ((document.getElementById('restockCartNoticeText') || {}).innerText || '').trim() }; });
    const visit = async (url, ms = 9000) => { await page.goto(url, { waitUntil: 'domcontentloaded' }); await ready();
      const t0 = RealDate.now(); let v = null; while (RealDate.now() - t0 < ms) { v = await scr(); if (v.cart || v.list) break; await sleep(200); } await sleep(1800); v = await scr();
      return v.cart ? 'cart' : (v.list ? 'list' : 'none'); };
    const reload = async () => { await page.reload({ waitUntil: 'domcontentloaded' }); await ready(); await sleep(5000); const v = await scr(); return v.cart ? 'cart' : (v.list ? 'list' : 'none'); };
    const state = async () => {
      const st = await page.evaluate((k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return 'bad'; } }, CKEY);
      const keys = await page.evaluate(() => ({ ls: Object.keys(localStorage).sort(), ss: Object.keys(sessionStorage).sort() }));
      const rec = await page.evaluate((k) => sessionStorage.getItem(k), OKEY);
      return { cart: st && st !== 'bad' ? st.cart : st, cartKeys: st && st !== 'bad' ? Object.keys(st).sort() : [], keys, rec };
    };
    const clicksN = () => count('restock_notify_clicks');
    const CART = { 991: 4, 993: 1 };

    const setMode = (m) => page.evaluate((m) => sessionStorage.setItem('__dg_mode', m), m);
    const cb = (code) => `${srv.base}/line-order.html${qs}&code=${code}&state=ustate596&liffClientId=2000000000&liffRedirectUri=x`;
    const rec = () => page.evaluate((k) => { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch (e) { return 'bad'; } }, OKEY);
    const notice = () => page.evaluate(() => ({ retry: !!document.getElementById('restockRetryOpenBtn'), text: ((document.getElementById('restockNoticeText') || {}).innerText || '') }));
    const visitN = async (url) => { const s = await visit(url, 6000); const n = await notice(); return n.retry ? 'retry_notice' : s; };
    const closeCart = () => page.evaluate(() => { try { closeSheet('cartSheet'); } catch (e) {} });
    const recShort = (r) => r && r !== 'bad' ? { st: r.st || '(legacy)', a: r.a ? 'y' : 'n', cb: (r.cb || '').slice(0, 3), cf: (r.cf || '').slice(0, 3) } : r;

    // ── U0 基準：同一回呼重送在備援／逾時下被當成新點擊（缺口重現）──
    srv = await start(OLD);
    const r1 = await C45.pub(srv.base, 'POST', '/api/product-demand/register', { member_session: S(u1), product_id: 991, desired_qty: 7, fulfillment_pref: 'any' });
    const o1 = await C45.pub(srv.base, 'POST', '/api/line-orders', { customer_name: '升級驗收', customer_phone: '0939596100', order_type: 'takeout', pickup_date: d1, pickup_time: '12:00', payment_method: 'cash', items: [{ product_id: 993, qty: 1 }], member_session: S(u1) });
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' });
    await page.evaluate(([k, c, sk, sv]) => { localStorage.setItem(k, JSON.stringify({ version: 1, store_id: 'store_001', cart: c, order_mode: 'takeout', pickup_date: '', pickup_time: '', cart_created_at: Date.now(), cart_updated_at: Date.now() })); localStorage.setItem(sk, sv); }, [CKEY, CART, SKEY, sessVal]);
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); await sleep(1200);
    const X = 'UPGCODEX596q';
    const cA = await clicksN();
    await setMode('native'); const a1 = await visitN(cb(X)); const cA1 = await clicksN(); await closeCart();
    await setMode('reject'); const a2 = await visitN(cb(X)); const cA2 = await clicksN(); await closeCart();
    await setMode('hold'); const a3 = await visitN(cb(X)); const cA3 = await clicksN(); await closeCart();
    const recU0 = await rec();
    const keys0 = await page.evaluate(() => ({ ls: Object.keys(localStorage).sort(), ss: Object.keys(sessionStorage).sort() }));
    await setMode('native'); await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); await srv.stop();
    const pre = await snap(); srv = await start(OLD); await srv.stop();
    const h0 = await schemaHash(); const b0 = await snap(); const reg0 = await regRows(); const c0 = await count('restock_notify_clicks'); const norm = diffSnap(pre, b0);
    assert(r1.status < 300 && o1.status < 300 && a1 === 'cart' && a2 === 'cart' && a3 === 'cart' && cA1 === cA + 1 && cA2 === cA1 + 1 && cA3 === cA2 + 1,
      'U0 [BOOT][BR][DB] 基準：同一回呼第一次開購物車；備援、逾時重送又各重開一次並各計 1 次（缺口重現）', JSON.stringify({ a: [a1, a2, a3], c: [cA, cA1, cA2, cA3], rec: recShort(recU0), norm }));

    // ── U1 候選版：讀取基準留下的紀錄（逾時重送後沒有 cb）──
    srv = await start(NEW);
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); await sleep(800);
    const dismiss = () => page.evaluate(() => { const x = document.querySelector('#restockNotice button[aria-label="關閉"]'); if (x) x.click(); });
    const retryNow = async () => { const ok = await page.evaluate(() => { const b = document.getElementById('restockRetryOpenBtn'); if (b) { b.click(); b.click(); return true; } return false; }); await sleep(6000); return ok && await page.evaluate(() => !!document.getElementById('cartSheet')?.classList.contains('show')); };
    // 基準最後一筆紀錄沒有任何回呼識別 → 同一則通知的任何回呼都「無法確認」，直到顧客按一次「重新開啟」
    await setMode('native'); const b1 = await visitN(cb(X)); const c1a = await clicksN(); const recB1 = await rec(); await dismiss();
    const Y = 'UPGCODEY596q';
    await setMode('hold'); const b2 = await visitN(cb(Y)); const b2r = await retryNow(); const c1b = await clicksN(); await closeCart();
    await setMode('reject'); const b3 = await visitN(cb(Y)); const c1c = await clicksN();
    await setMode('native'); const b4 = await visitN(cb(Y)); const c1d = await clicksN();
    const V = 'UPGCODEV596q';
    await setMode('native'); const b6 = await visitN(cb(V)); const c1f = await clicksN(); await closeCart();
    await setMode('hold'); const b7 = await visitN(cb(V)); const c1g = await clicksN();
    await setMode('native'); const b5 = await reload(); const c1e = await clicksN();
    const recU1 = await rec(); const keys1 = await page.evaluate(() => ({ ls: Object.keys(localStorage).sort(), ss: Object.keys(sessionStorage).sort() }));
    const cart1 = await page.evaluate((k) => JSON.stringify((JSON.parse(localStorage.getItem(k) || 'null') || {}).cart || {}), CKEY);
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); await srv.stop();
    const h1 = await schemaHash(); const b1s = await snap(); const d1x = diffSnap(b0, b1s); const reg1 = await regRows();
    const newKeys = keys1.ls.filter((k) => !keys0.ls.includes(k) && k !== '__dg_mode').concat(keys1.ss.filter((k) => !keys0.ss.includes(k) && k !== '__dg_mode'));
    assert(h1 === h0 && d1x.every((t) => t === 'restock_notify_clicks') && JSON.stringify(reg1) === JSON.stringify(reg0) && cart1 === JSON.stringify(CART)
      && b1 === 'retry_notice' && c1a === c0 && b2 === 'retry_notice' && b2r && c1b === c1a + 1 && b3 === 'none' && b4 === 'none' && c1d === c1b
      && b6 === 'cart' && c1f === c1d + 1 && b7 === 'none' && b5 === 'none' && c1e === c1f
      && recU1 && recU1.st === 'shown' && /^f2:/.test(recU1.cf || '') && /^v2:/.test(recU1.cb || '') && newKeys.length === 0,
      'U1 [BOOT][BR][DB][ST] 候選版：基準留下的無識別紀錄 → 同一則通知的回呼都「無法確認」（不自動開、不計數）；按「重新開啟」（連按）開購物車計 1 次並寫入 cf；之後同一回呼在備援／原生／逾時重送與重新整理都不重開，新回呼正常開；結構、登記、購物車不變；未新增儲存鍵',
      JSON.stringify({ b: [b1, b2, b2r, b3, b4, b6, b7, b5], c: [c0, c1a, c1b, c1c, c1d, c1f, c1g, c1e], recB1: recShort(recB1), recU1: recShort(recU1), d: d1x, newKeys }));

    // ── U2 回退：候選版留下的紀錄（cb v2＋cf）在基準可讀；基準以 cb 去重，備援時缺口恢復 ──
    srv = await start(OLD);
    await setMode('native'); const e1 = await reload(); const c2a = await clicksN();
    await setMode('native'); const e2 = await visitN(cb(V)); const c2b = await clicksN();
    await setMode('reject'); const e3 = await visitN(cb(V)); const c2c = await clicksN(); await closeCart();
    const Z = 'UPGCODEZ596q';
    await setMode('native'); const e4 = await visitN(cb(Z)); const c2d = await clicksN(); await closeCart();
    const recU2 = await rec();
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); await srv.stop();
    const h2 = await schemaHash(); const b2s = await snap(); const d2x = diffSnap(b1s, b2s);
    assert(h2 === h0 && d2x.every((t) => t === 'restock_notify_clicks') && e1 === 'none' && c2a === c1e && e2 === 'none' && c2b === c2a && e3 === 'cart' && c2c === c2b + 1 && e4 === 'cart' && c2d === c2c + 1,
      'U2 [BOOT][BR][DB] 回退：候選版紀錄可讀，重新整理與原生摘要下的同一回呼都不重開；同一回呼走備援又重開並計數（缺口恢復）；新回呼正常', JSON.stringify({ e: [e1, e2, e3, e4], c: [c1e, c2a, c2b, c2c, c2d], rec: recShort(recU2), d: d2x }));

    // ── U3 再升級：讀取基準紀錄（只有 v2）；同一回呼在逾時下為「無法確認」而非重開；新回呼不被舊紀錄擋住 ──
    srv = await start(NEW);
    await setMode('hold'); const f1 = await visitN(cb(Z)); const c3a = await clicksN();
    const ret = await page.evaluate(() => { const b = document.getElementById('restockRetryOpenBtn'); if (b) { b.click(); b.click(); return true; } return false; });
    await sleep(6000); const f2s = await page.evaluate(() => !!document.getElementById('cartSheet')?.classList.contains('show')); const c3b = await clicksN(); await closeCart();
    const W = 'UPGCODEW596q';
    await setMode('reject'); const f3 = await visitN(cb(W)); const c3c = await clicksN(); await closeCart();
    await setMode('native'); const f4 = await visitN(cb(W)); const c3d = await clicksN();
    await srv.stop();
    const h3 = await schemaHash(); const b3s = await snap(); const d3x = diffSnap(b2s, b3s);
    assert(h3 === h0 && d3x.every((t) => t === 'restock_notify_clicks') && f1 === 'retry_notice' && c3a === c2d && ret && f2s && c3b === c3a + 1 && f3 === 'cart' && c3c === c3b + 1 && f4 === 'none' && c3d === c3c,
      'U3 [BOOT][BR][DB] 再升級：基準只有 v2 的紀錄＋逾時 → 「無法確認」提示（不重開）；按「重新開啟」（連按）開購物車只計 1 次；新回呼（備援）正常開啟；之後同一回呼（恢復原生）不重開',
      JSON.stringify({ f: [f1, ret, f2s, f3, f4], c: [c2d, c3a, c3b, c3c, c3d], d: d3x }));
    srv = null;
  } catch (e) { assert(false, '（升級回退例外）', String(e && e.stack || e).split('\n').slice(0, 5).join(' | ')); }
  finally { try { if (srv) await srv.stop(); } catch {} try { if (browser) await browser.close(); } catch {} }
  assert(errs.length === 0, 'UZ [BR] 各版本前台沒有 JavaScript 錯誤', JSON.stringify(errs.slice(0, 5)));
  assert(mf.real() === 0, 'UX 外部呼叫：真實 LINE 0 次（外部主機皆被攔截：' + ext + ' 次）', JSON.stringify({ line: mf.real(), ext }));
  const sm = H.summary();
  const out = { pass: sm.passCount, fail: sm.failCount, results: sm.results.map((r) => ({ ok: r.ok, name: r.name, detail: String(r.detail || '').slice(0, 4000) })) };
  if (process.env.R596U_RESULT_FILE) fs.writeFileSync(process.env.R596U_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R596U_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
