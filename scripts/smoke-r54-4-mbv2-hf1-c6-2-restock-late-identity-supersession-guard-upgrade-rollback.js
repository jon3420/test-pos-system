#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-late-identity-supersession-guard-upgrade-rollback.js
// R54.4／MBV2-HF1-C6.2 晚到回呼識別與被取代操作保護（ALR2）：同一資料庫＋同一瀏覽器來源（同一埠、同一分頁、保留瀏覽器狀態）
//   基準 ALR1（RESTOCK_ANDROID_LIFECYCLE_RESUME_FIX）→ 候選 ALR2 → 回退 ALR1 → 再升級 ALR2（每一步真實停機與啟動）
//   每一步都做：
//     (a) 已重現情境：上一版 v2 舊格式紀錄＋原生摘要暫停 →「無法確認／重新開啟」（等待中的通知、重試入口）；頁面隱藏＋pagehide；
//         同一分頁較新的紀錄（受控儲存邊界寫入：相同 key、不同 attempt／回呼識別、shown）；放行摘要；恢復可見＋pageshow；
//         再按保留的舊「重新開啟」事件處理器。基準：重開並覆寫；候選：不開、紀錄逐位元組不變、無開啟請求／點擊。
//     (b) 有效控制組：同樣的等待，但沒有較新紀錄 → 恢復後開購物車 1 次。
//   另核對：資料表結構不變；資料差異只有本腳本刻意產生的 restock_notify_clicks；補貨登記 7 份、購物車 4 份不變；
//   未新增瀏覽器儲存鍵；兩版互讀對方寫入的開啟紀錄與診斷（檢視頁）不出錯；前台無 JavaScript 錯誤；外部呼叫 0 次。
//   LINE SDK 為測試替身（不導向）；生命週期為事件模擬；不是真機，也不是兩個真實 LINE 文件。
//   R598U_OLD_ROOT=<未修改基準程式根目錄>：必填。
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
const OLD = process.env.R598U_OLD_ROOT || '';
if (!OLD || !fs.existsSync(path.join(OLD, 'server.js'))) { console.log('❌ 需要 R598U_OLD_ROOT（未修改基準程式根目錄）'); process.exit(2); }
const NEW = H.ROOT;
const LIB = path.join(__dirname, 'lib');
const dir = H.tmpDir('r598u');
const dbf = path.join(dir, 'pos.db');
const mf = C45.lineMockFiles('r598u');
const MSPATH = path.join(NEW, 'utils', 'lineMemberSession.js');
const S = (u) => execFileSync(process.execPath, ['-r', path.join(LIB, 'c4-test-clock.js'), '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString();
const d1 = C45.twDate(1);
const PRODUCTS = [[991, '升級豬心', 0, 'available', { quota: 100, price: 80 }], [993, '升級毛豆', 1, 'available', { quota: 200, price: 40 }]];
const RT = 'r598uTrack000000001';
const nodeCrypto = require('crypto');
const LIFFID = '2000000000';
const v2Of = (code, state) => 'v2:' + nodeCrypto.createHash('sha256').update('r54cb2|' + LIFFID + '|' + state + '|' + code, 'utf8').digest('hex').slice(0, 32);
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
  console.log('══════════ R54.4／MBV2-HF1-C6.2 ALR2 晚到回呼識別保護 升級／回退／再升級（同一資料庫、同一瀏覽器來源）══════════');
  console.log('候選版：' + NEW + '\n基準：' + OLD);
  let srv = null; let browser = null; let ctx = null; let page = null;
  const CKEY = 'line_order_cart_' + STORE, SKEY = 'line_member_session_' + STORE, OKEY = 'restock_link_opened_' + STORE, DKEY = 'restock_link_diag_hist_' + STORE;
  const u1 = U(1);
  const sessVal = JSON.stringify({ member_session: S(u1), display_name: 'U1', is_friend: true, expires_at: RealDate.now() + OFF + 6 * 3600e3 });
  const errs = []; let ext = 0; const track = [];
  let n = 0;
  try {
    if (!chromium) throw new Error('playwright 不可用');
    browser = await chromium.launch(C45.launchOpts());
    srv = await start(OLD, true); await srv.stop();
    await fx((db) => { Seed.seedStore001(db); C45.seedStore(db, { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout', line_payment_linepay_enabled: '0' } });
      const now = new RealDate(RealDate.now() + OFF).toISOString().replace('T', ' ').slice(0, 19);
      db.run(`INSERT INTO restock_notify_batches (batch_uuid, store_id, product_id, product_uuid, product_name_snapshot, fulfillment_mode, supply_date, notice_kind, message_text, link_url, message_hash, status, confirmed_at, completed_at, tracking_id)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ['00000000-0000-4000-9598-000000000991', STORE, 991, C45.puuid(991), 'snap', 'takeout', d1, 'restock', 'msg', 'https://example.invalid/', 'h598u', 'completed', now, now, RT]); });
    ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await ctx.addInitScript((off) => { if (!off) return; const RD = Date; class Dd extends RD { constructor(...a) { if (a.length === 0) super(RD.now() + off); else super(...a); } static now() { return RD.now() + off; } } window.Date = Dd; }, OFF);
    await ctx.addInitScript(() => {
      try { const sub = crypto.subtle; const orig = sub.digest.bind(sub);
        sub.digest = function (a, d) { let m = 'native'; try { m = sessionStorage.getItem('__dg_mode') || 'native'; } catch (e) {}
          if (m === 'hold') return new Promise((res, rej) => { (window.__dgQ = window.__dgQ || []).push(() => orig(a, d).then(res, rej)); });
          return orig(a, d); };
        window.__dgRelease = () => { const q = (window.__dgQ || []).splice(0); q.forEach((f) => f()); return q.length; };
      } catch (e) {}
      try { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (window.__visHidden ? 'hidden' : 'visible') });
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => !!window.__visHidden }); } catch (e) {}
    });
    page = await ctx.newPage(); page.on('pageerror', (e) => errs.push(e.message)); page.on('dialog', (d) => d.accept());
    page.on('request', (r) => { if (/\/api\/product-demand\/track\/open/.test(r.url()) && r.method() === 'POST') track.push(1); });
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => { ext++; return route.abort(); });
    await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: SDK }));
    const qs = `?store_id=${STORE}&product_ref=${C45.puuid(991)}&src=restock&m=takeout&d=${d1}&rt=${RT}`;
    const key = [RT, C45.puuid(991), 'takeout', d1].join('|');
    const pageUrl = () => `${srv.base}/line-order.html?store_id=${STORE}`;
    const cbUrl = (c, s) => `${srv.base}/line-order.html${qs}&code=${c}&state=${encodeURIComponent(s)}&liffClientId=${LIFFID}&liffRedirectUri=x`;
    const ready = async () => { await page.waitForFunction(() => typeof openCartSheet === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {}); };
    const scr = () => page.evaluate(() => { const o = document.getElementById('demandOverlay'); const c = document.getElementById('cartSheet');
      return { list: !!(o && o.classList.contains('show')), cart: !!(c && c.classList.contains('show')), retry: !!document.getElementById('restockRetryOpenBtn') }; });
    const watch = async (ms) => { const t0 = RealDate.now(); const ever = { cart: false, list: false }; while (RealDate.now() - t0 < ms) { const v = await scr(); if (v.cart) ever.cart = true; if (v.list) ever.list = true; await sleep(150); } return ever; };
    const fire = (seq) => page.evaluate((seq) => { for (const s of seq) { if (s === 'vh' || s === 'vv') { window.__visHidden = s === 'vh'; document.dispatchEvent(new Event('visibilitychange')); } else { const t = s.startsWith('ph') ? 'pagehide' : 'pageshow'; window.dispatchEvent(new PageTransitionEvent(t, { persisted: s.endsWith('1') })); } } }, seq);
    const recRaw = () => page.evaluate((k) => sessionStorage.getItem(k), OKEY);
    const closeCart = () => page.evaluate(() => { try { closeSheet('cartSheet'); } catch (e) {} });
    const keys = () => page.evaluate(() => ({ ls: Object.keys(localStorage).sort(), ss: Object.keys(sessionStorage).filter((k) => !k.startsWith('__')).sort() }));
    const cartNow = () => page.evaluate((k) => { const st = JSON.parse(localStorage.getItem(k) || 'null') || {}; return { cart: JSON.stringify(st.cart || {}), fmt: Object.keys(st).sort().join(',') }; }, CKEY);
    const viewer = async () => { await page.goto(`${srv.base}/line-order.html?store_id=${STORE}&restock_diag=1`, { waitUntil: 'domcontentloaded' }); await sleep(1500); return page.evaluate(() => ((document.getElementById('restockDiagText') || {}).textContent || '')); };
    // 「無法確認」等待中（舊格式紀錄＋摘要暫停）→ 隱藏＋pagehide →（可選）較新紀錄 → 放行摘要 → 恢復 → 呼叫保留的舊重試處理器
    const scenario = async (withNewer) => {
      n++; const c = 'UPGCODE' + n + 'x' + RealDate.now(), s = 'upgst' + n;
      await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready();
      await page.evaluate(([k, v]) => { sessionStorage.setItem(k, v); sessionStorage.setItem('__dg_mode', 'hold'); }, [OKEY, JSON.stringify({ k: key, at: RealDate.now() + OFF - 60000, st: 'shown', a: 'legacyattempt0000000000000000001', cb: v2Of(c + 'OTHER', s) })]);
      await page.goto(cbUrl(c, s), { waitUntil: 'domcontentloaded' }); await ready();
      let prompt = false; for (let i = 0; i < 60 && !prompt; i++) { prompt = (await scr()).retry; if (!prompt) await sleep(150); }
      await page.evaluate(() => { const b = document.getElementById('restockRetryOpenBtn'); window.__oldBtn = b; window.__oldRetry = b && b.onclick; });
      const c0 = await count('restock_notify_clicks'); const t0 = track.length;
      await fire(['vh', 'ph0']);
      let raw0 = null;
      if (withNewer) { const nr = { k: key, at: RealDate.now() + OFF, st: 'shown', a: 'newerupgrade' + String(n).padStart(20, '0'), cf: 'f2:' + nodeCrypto.createHash('sha256').update('u' + n).digest('hex').slice(0, 32) };
        await page.evaluate(([k, v]) => sessionStorage.setItem(k, v), [OKEY, JSON.stringify(nr)]); raw0 = await recRaw(); }
      await page.evaluate(() => { sessionStorage.removeItem('__dg_mode'); return window.__dgRelease && window.__dgRelease(); }); await sleep(1200);
      await fire(['vv', 'ps1']); await sleep(600);
      if (withNewer) await page.evaluate(() => { try { if (window.__oldRetry) window.__oldRetry.call(window.__oldBtn); } catch (e) {} });
      const ever = await watch(5000); const raw1 = await recRaw();
      const out = { prompt, ever, recSame: withNewer ? raw1 === raw0 : null, dClicks: (await count('restock_notify_clicks')) - c0, dTrack: track.length - t0 };
      await closeCart(); return out;
    };
    const CART = { 991: 4, 993: 1 };
    const okProtected = (r) => r.prompt && !r.ever.cart && !r.ever.list && r.recSame === true && r.dClicks === 0 && r.dTrack === 0;
    const okGap = (r) => r.prompt && (r.ever.cart || r.ever.list) && r.recSame === false && r.dClicks === 1;
    const okValid = (r) => r.prompt && r.ever.cart && r.dClicks === 1 && r.dTrack === 1;

    // ── U0 基準 ALR1 ──
    srv = await start(OLD);
    const r1 = await C45.pub(srv.base, 'POST', '/api/product-demand/register', { member_session: S(u1), product_id: 991, desired_qty: 7, fulfillment_pref: 'any' });
    const o1 = await C45.pub(srv.base, 'POST', '/api/line-orders', { customer_name: '升級驗收', customer_phone: '0939598100', order_type: 'takeout', pickup_date: d1, pickup_time: '12:00', payment_method: 'cash', items: [{ product_id: 993, qty: 1 }], member_session: S(u1) });
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' });
    await page.evaluate(([k, c, sk, sv]) => { localStorage.setItem(k, JSON.stringify({ version: 1, store_id: 'store_001', cart: c, order_mode: 'takeout', pickup_date: '', pickup_time: '', cart_created_at: Date.now(), cart_updated_at: Date.now() })); localStorage.setItem(sk, sv); }, [CKEY, CART, SKEY, sessVal]);
    const a = await scenario(true); const b = await scenario(false);
    const keys0 = await keys(); const cart0 = await cartNow();
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); await srv.stop();
    const pre = await snap(); srv = await start(OLD, true); await srv.stop();
    const h0 = await schemaHash(); const b0 = await snap(); const reg0 = await regRows(); const norm = diffSnap(pre, b0);
    assert(r1.status < 300 && o1.status < 300 && okGap(a) && okValid(b) && cart0.cart === JSON.stringify(CART),
      'U0 [BOOT][BR][DB][ST] 基準 ALR1：已重現情境重開並覆寫較新紀錄、多計 1 次（缺口存在）；有效控制組開購物車 1 次', JSON.stringify({ a, b, norm }));

    // ── U1 升級 ALR2 ──
    srv = await start(NEW);
    const a1 = await scenario(true); const b1 = await scenario(false);
    const keys1 = await keys(); const cart1 = await cartNow(); const v1 = await viewer();
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); await srv.stop();
    const h1 = await schemaHash(); const b1s = await snap(); const d1x = diffSnap(b0, b1s); const reg1 = await regRows();
    const newKeys = (k) => k.ls.filter((x) => !keys0.ls.includes(x)).concat(k.ss.filter((x) => !keys0.ss.includes(x)));
    assert(h1 === h0 && d1x.every((t) => t === 'restock_notify_clicks') && JSON.stringify(reg1) === JSON.stringify(reg0) && cart1.cart === JSON.stringify(CART) && cart1.fmt === cart0.fmt
      && okProtected(a1) && okValid(b1) && newKeys(keys1).length === 0 && /R54\.4-C6\.2-ALR2/.test(v1) && /R54\.4-C6\.2-ALR1/.test(v1),
      'U1 [BOOT][BR][DB][ST] 升級 ALR2：讀取基準留下的紀錄；已重現情境不開、較新紀錄不變、保留的舊重試處理器無效、增量 0；有效控制組開 1 次；結構、登記、購物車與格式不變；未新增儲存鍵；檢視頁同時顯示 ALR1／ALR2 紀錄',
      JSON.stringify({ a1, b1, d: d1x, newKeys: newKeys(keys1) }));

    // ── U2 回退 ALR1 ──
    srv = await start(OLD);
    const a2 = await scenario(true); const b2 = await scenario(false); const v2 = await viewer(); const keys2 = await keys(); const cart2 = await cartNow();
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); await srv.stop();
    const h2 = await schemaHash(); const b2s = await snap(); const d2x = diffSnap(b1s, b2s);
    assert(h2 === h0 && d2x.every((t) => t === 'restock_notify_clicks') && okGap(a2) && okValid(b2) && v2.length > 0 && cart2.cart === JSON.stringify(CART) && newKeys(keys2).length === 0,
      'U2 [BOOT][BR][DB] 回退 ALR1：讀取 ALR2 寫入的紀錄與診斷不出錯；缺口恢復（重開並覆寫）；有效控制組正常；購物車不變', JSON.stringify({ a2, b2, d: d2x }));

    // ── U3 再升級 ALR2 ──
    srv = await start(NEW);
    const a3 = await scenario(true); const b3 = await scenario(false); const cart3 = await cartNow();
    await srv.stop();
    const h3 = await schemaHash(); const b3s = await snap(); const d3x = diffSnap(b2s, b3s); const reg3 = await regRows();
    assert(h3 === h0 && d3x.every((t) => t === 'restock_notify_clicks') && JSON.stringify(reg3) === JSON.stringify(reg0) && okProtected(a3) && okValid(b3) && cart3.cart === JSON.stringify(CART),
      'U3 [BOOT][BR][DB] 再升級 ALR2：已重現情境受保護、有效控制組開 1 次；登記與購物車不變', JSON.stringify({ a3, b3, d: d3x }));
    srv = null;
  } catch (e) { assert(false, '（升級回退例外）', String(e && e.stack || e).split('\n').slice(0, 5).join(' | ')); }
  finally { try { if (srv) await srv.stop(); } catch {} try { if (browser) await browser.close(); } catch {} }
  assert(errs.length === 0, 'UZ [BR] 各版本前台沒有 JavaScript 錯誤', JSON.stringify(errs.slice(0, 5)));
  assert(mf.real() === 0, 'UX 外部呼叫：真實 LINE 0 次（外部主機皆被攔截：' + ext + ' 次）', JSON.stringify({ line: mf.real(), ext }));
  const sm = H.summary();
  const out = { pass: sm.passCount, fail: sm.failCount, results: sm.results.map((r) => ({ ok: r.ok, name: r.name, detail: String(r.detail || '').slice(0, 4000) })) };
  if (process.env.R598U_RESULT_FILE) fs.writeFileSync(process.env.R598U_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R598U_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
