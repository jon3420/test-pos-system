#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-notice-cart-routing-reopen-upgrade-rollback.js
// R54.4／MBV2-HF1-C6.2 補貨通知依購物車狀態分流與再次開啟：同一資料庫＋同一瀏覽器來源（同一埠、同一分頁）
//   基準（RESTOCK_MEMBER_CHANGE_SYNC_INVALIDATION_FIX）→ 候選版 → 回退 → 再升級（每一步真實停機與啟動）
//   情境：已登記 7 份、購物車已有 4 份的會員，以「外層通知參數＋LIFF 登入回呼」（outer_cb）與一般外層連結（outer）反覆點同一則通知。
//   核對：資料表結構不變；訂單、付款、補貨登記、通知資料不遺失、不重複（只多本腳本刻意產生的開啟紀錄）；
//         購物車保存格式與內容不變（4 份不會變成 7／8 或遺失）；瀏覽器儲存鍵不新增；
//         各版本互相留下的開啟去重紀錄可讀、不出錯；缺口在基準存在、候選版消失、回退後恢復、再升級後消失；
//         前台無 JavaScript 錯誤；外部呼叫 0 次。
//   LINE SDK 為測試替身（回呼頁不導向）；不是真機。
//   R595U_OLD_ROOT=<未修改基準程式根目錄>：必填。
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
const OLD = process.env.R595U_OLD_ROOT || '';
if (!OLD || !fs.existsSync(path.join(OLD, 'server.js'))) { console.log('❌ 需要 R595U_OLD_ROOT（未修改基準程式根目錄）'); process.exit(2); }
const NEW = H.ROOT;
const LIB = path.join(__dirname, 'lib');
const dir = H.tmpDir('r595u');
const dbf = path.join(dir, 'pos.db');
const mf = C45.lineMockFiles('r595u');
const MSPATH = path.join(NEW, 'utils', 'lineMemberSession.js');
const S = (u) => execFileSync(process.execPath, ['-r', path.join(LIB, 'c4-test-clock.js'), '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString();
const d1 = C45.twDate(1);
const PRODUCTS = [[991, '升級豬心', 0, 'available', { quota: 100, price: 80 }], [993, '升級毛豆', 1, 'available', { quota: 200, price: 40 }]];
const RT = 'r595uTrack000000001';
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
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ['00000000-0000-4000-9595-000000000991', STORE, 991, C45.puuid(991), 'snap', 'takeout', d1, 'restock', 'msg', 'https://example.invalid/', 'h595u', 'completed', now, now, RT]); });
    ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await ctx.addInitScript((off) => { if (!off) return; const RD = Date; class Dd extends RD { constructor(...a) { if (a.length === 0) super(RD.now() + off); else super(...a); } static now() { return RD.now() + off; } } window.Date = Dd; }, OFF);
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

    // ── U0 基準 ──
    srv = await start(OLD);
    const o1 = await C45.pub(srv.base, 'POST', '/api/line-orders', { customer_name: '升級驗收', customer_phone: '0939595100', order_type: 'takeout', pickup_date: d1, pickup_time: '12:00', payment_method: 'cash', items: [{ product_id: 993, qty: 1 }], member_session: S(u1) });
    const r1 = await C45.pub(srv.base, 'POST', '/api/product-demand/register', { member_session: S(u1), product_id: 991, desired_qty: 7, fulfillment_pref: 'any' });
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' });
    await page.evaluate(([k, c, sk, sv]) => { localStorage.setItem(k, JSON.stringify({ version: 1, store_id: 'store_001', cart: c, order_mode: 'takeout', pickup_date: '', pickup_time: '', cart_created_at: Date.now(), cart_updated_at: Date.now() })); localStorage.setItem(sk, sv); }, [CKEY, CART, SKEY, sessVal]);
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); await sleep(1500);
    const cA = await clicksN();
    const a1 = await visit(outerCb()); const cA1 = await clicksN();
    const a2 = await visit(outerCb()); const cA2 = await clicksN();
    const a3 = await visit(outer()); const cA3 = await clicksN();
    const s0 = await state();
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); await srv.stop();
    const pre = await snap(); srv = await start(OLD); await srv.stop();
    const h0 = await schemaHash(); const b0 = await snap(); const c0 = await count('restock_notify_clicks'); const reg0 = await regRows(); const norm = diffSnap(pre, b0);
    assert(o1.status < 300 && r1.status < 300 && a1 === 'list' && a2 === 'none' && a3 === 'list' && cA1 === cA + 1 && cA2 === cA1 && cA3 === cA2 + 1 && JSON.stringify(s0.cart) === JSON.stringify(CART),
      'U0 [BOOT][BR][DB] 基準：購物車已有 4 份仍開清單（缺少分流）；同一分頁第二次以登入回呼到達 → 什麼都不開、不計數（缺口重現）', JSON.stringify({ o1: o1.status, r1: r1.status, a: [a1, a2, a3], c: [cA, cA1, cA2, cA3], norm }));

    // ── U1 候選版：讀取基準留下的購物車與開啟紀錄 ──
    srv = await start(NEW);
    const k0 = (await (async () => { await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); await sleep(1500); return state(); })());
    const b1a = await visit(outerCb()); const c1a = await clicksN(); const s1a = await scr();
    const sameCode = 'UPGSAMECODE01x';
    const b1b = await visit(outerCb(sameCode)); const c1b = await clicksN();
    const b1c = await visit(outerCb(sameCode)); const c1c = await clicksN(); // 同一個回呼重送
    const b1d = await reload(); const c1d = await clicksN();
    const s1 = await state();
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); await srv.stop();
    const h1 = await schemaHash(); const b1 = await snap(); const d1x = diffSnap(b0, b1); const reg1 = await regRows();
    const newKeys = s1.keys.ls.filter((k) => !k0.keys.ls.includes(k)).concat(s1.keys.ss.filter((k) => !k0.keys.ss.includes(k)));
    assert(h1 === h0 && d1x.every((t) => t === 'restock_notify_clicks') && JSON.stringify(reg1) === JSON.stringify(reg0)
      && b1a === 'cart' && /升級豬心 4 份/.test(s1a.cn) && c1a === c0 + 1 && b1b === 'cart' && c1b === c1a + 1 && b1c === 'none' && c1c === c1b && b1d === 'none' && c1d === c1b
      && JSON.stringify(s1.cart) === JSON.stringify(CART) && JSON.stringify(s1.cartKeys) === JSON.stringify(s0.cartKeys) && newKeys.length === 0,
      'U1 [BOOT][BR][DB][ST] 候選版：沿用基準留下的購物車與開啟紀錄；新的登入回呼開購物車（4 份＋提示）各計 1 次；同一回呼重送與重新整理不重開不計數；結構、登記、購物車格式不變；未新增儲存鍵',
      JSON.stringify({ b: [b1a, b1b, b1c, b1d], c: [c0, c1a, c1b, c1c, c1d], cn: s1a.cn, d: d1x, newKeys, rec: (s1.rec || '').replace(/"a":"[0-9a-f]+"/, '"a":"…"').replace(/v2:[0-9a-f]+/, 'v2:…') }));

    // ── U2 回退：讀取候選版留下的開啟紀錄（含回呼識別）；基準行為恢復 ──
    srv = await start(OLD);
    const e2a = await reload(); const c2a = await clicksN();
    const e2b = await visit(outerCb()); const c2b = await clicksN();
    const e2c = await visit(outer()); const c2c = await clicksN();
    const s2 = await state();
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); await srv.stop();
    const h2 = await schemaHash(); const b2 = await snap(); const d2x = diffSnap(b1, b2);
    assert(h2 === h0 && d2x.every((t) => t === 'restock_notify_clicks') && e2a === 'none' && c2a === c1d && e2b === 'none' && c2b === c2a && e2c === 'list' && c2c === c2b + 1 && JSON.stringify(s2.cart) === JSON.stringify(CART),
      'U2 [BOOT][BR][DB] 回退：候選版留下的紀錄在基準可讀（重新整理不重開）；同一分頁再次以登入回呼點通知又什麼都不開（缺口恢復），一般連結回到開清單；購物車不變',
      JSON.stringify({ e: [e2a, e2b, e2c], c: [c1d, c2a, c2b, c2c], d: d2x }));

    // ── U3 再升級：修好；移除商品後回到清單 ──
    srv = await start(NEW);
    const f3a = await visit(outerCb()); const c3a = await clicksN();
    const f3b = await visit(outer()); const c3b = await clicksN();
    await page.evaluate(() => { chgQty(991, -4); }); await sleep(800);
    const f3c = await visit(outerCb()); const c3c = await clicksN();
    const s3 = await state(); await srv.stop();
    const h3 = await schemaHash(); const b3 = await snap(); const d3x = diffSnap(b2, b3);
    assert(h3 === h0 && d3x.every((t) => t === 'restock_notify_clicks') && f3a === 'cart' && c3a === c2c + 1 && f3b === 'cart' && c3b === c3a + 1 && f3c === 'list' && c3c === c3b + 1 && JSON.stringify(s3.cart) === JSON.stringify({ 993: 1 }),
      'U3 [BOOT][BR][DB] 再升級：登入回呼與一般連結都開購物車，各計 1 次；移除該商品後再點 → 清單；資料只多開啟紀錄', JSON.stringify({ f: [f3a, f3b, f3c], c: [c2c, c3a, c3b, c3c], cart: s3.cart, d: d3x }));
    srv = null;
  } catch (e) { assert(false, '（升級回退例外）', String(e && e.stack || e).split('\n').slice(0, 5).join(' | ')); }
  finally { try { if (srv) await srv.stop(); } catch {} try { if (browser) await browser.close(); } catch {} }
  assert(errs.length === 0, 'UZ [BR] 各版本前台沒有 JavaScript 錯誤', JSON.stringify(errs.slice(0, 5)));
  assert(mf.real() === 0, 'UX 外部呼叫：真實 LINE 0 次（外部主機皆被攔截：' + ext + ' 次）', JSON.stringify({ line: mf.real(), ext }));
  const sm = H.summary();
  const out = { pass: sm.passCount, fail: sm.failCount, results: sm.results.map((r) => ({ ok: r.ok, name: r.name, detail: String(r.detail || '').slice(0, 4000) })) };
  if (process.env.R595U_RESULT_FILE) fs.writeFileSync(process.env.R595U_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R595U_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
