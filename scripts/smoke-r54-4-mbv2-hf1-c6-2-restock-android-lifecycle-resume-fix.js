#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-android-lifecycle-resume-fix.js
// R54.4／MBV2-HF1-C6.2「Android 補貨通知頁面生命週期與自動開啟接續補修」—— 新驗收（含基準重現）
// 同一份腳本、同一組業務斷言：先跑未修改基準（RESTOCK_CALLBACK_IDENTITY_TIMEOUT_FALLBACK_DEDUPE_FIX），再跑候選版。
// 分類：N＝本輪缺口（以基準實測結果為準，報告中依實測歸類）；G＝既有行為保護（兩版都應通過）。
// 測試層級：[BR] 本機 Chrome（Playwright）實際載入通知網址、等待真實首屏／SDK／API 邊界、點擊頁首／購物車／商品；
//           [DB] 讀測試資料庫（通知開啟紀錄）；[ST] 讀瀏覽器 sessionStorage／localStorage；[DG] 讀非敏感診斷。
// 外部邊界與事件（只控制這些）：
//   - 生命週期事件：在頁面上派送 pagehide／pageshow（PageTransitionEvent，含 persisted）、beforeunload、visibilitychange；
//     「頁面不可見」以覆寫 document.visibilityState／hidden 表示（瀏覽器狀態邊界）。
//   - 網路邊界：首屏 /api/line-menu、商品對照 /api/product-demand/product-ref 以路由暫停後放行。
//   - LINE SDK 替身：liff.init() 可依本分頁 sessionStorage「__sdk_hold」暫停，直到測試放行（不導向）。
//   - Web Crypto：沿用前輪 init script（native／reject／hold）。
//   - L13 例外：只在該案例以 init script 讓 document.getElementById('restockNotice') 第一次呼叫拋出 TypeError（DOM 邊界）。
//   不替換存續判斷、通知初始化、分流、取消、開啟紀錄等待測函式；購物車變動以頁面既有購物車函式執行。
// 未做真機 LINE／Android／iPhone 驗收；不呼叫真實 LINE／LINE Pay／Sandbox；不發送真實通知。
// 時鐘：伺服器、資料庫、瀏覽器同一測試時鐘，固定為台北今天（D）11:00。
// 環境變數：R597_STEP（只跑符合的案例）、R597_RESULT_FILE、R597_EXPECT_VER（候選版診斷版本標記；基準不設）
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const RealDate = Date;
const TP = (h, m) => { const now = RealDate.now(); const tp = new Date(now + 8 * 3600e3); const cur = tp.getUTCHours() * 3600e3 + tp.getUTCMinutes() * 60e3 + tp.getUTCSeconds() * 1e3 + tp.getUTCMilliseconds(); return String(h * 3600e3 + m * 60e3 - cur); };
if (process.env.C4_CLOCK_OFFSET_MS === undefined) process.env.C4_CLOCK_OFFSET_MS = TP(11, 0);
const OFF = Number(process.env.C4_CLOCK_OFFSET_MS || 0);
require('./lib/c4-test-clock');
const C45 = require('./lib/c45-common');
const { H, STORE, U, sleep } = C45;
let chromium = null; try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }

const ok = (cond, name, cls, detail) => H.assert(!!cond, `${name} [${cls}]`, detail);
const STEP_RE = process.env.R597_STEP ? new RegExp(process.env.R597_STEP) : null;
async function step(name, cls, fn) { if (STEP_RE && !STEP_RE.test(name)) return; try { await fn(); } catch (e) { H.assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); } }
const LIB = path.join(__dirname, 'lib');
const CLOCK = path.join(LIB, 'c4-test-clock.js');
const D0 = H.tmpDir('r597-lp');
const LP = { ctrl: path.join(D0, 'ctrl.json'), state: path.join(D0, 'state.json'), log: path.join(D0, 'calls.jsonl'), real: path.join(D0, 'real.txt'), unexpected: path.join(D0, 'unexpected.txt') };
fs.writeFileSync(LP.ctrl, '{}'); fs.writeFileSync(LP.state, JSON.stringify({ tx: {} })); fs.writeFileSync(LP.log, ''); fs.writeFileSync(LP.real, ''); fs.writeFileSync(LP.unexpected, '');
const MSPATH = path.join(H.ROOT, 'utils', 'lineMemberSession.js');
const SESS = new Map();
const S = (u) => { if (!SESS.has(u)) SESS.set(u, execFileSync(process.execPath, ['-r', CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString()); return SESS.get(u); };

// LINE SDK 替身：不導向；__sdk_hold=1 時 liff.init() 暫停到 window.__sdkRelease()
const SDK = `(function(){
  var cfg=window.__R597_LIFF||{};
  window.__sdkQ=[]; window.__sdkRelease=function(){ var q=window.__sdkQ.splice(0); q.forEach(function(f){ f(); }); return q.length; };
  window.liff={
    init:function(){ var hold=false; try{ hold=sessionStorage.getItem('__sdk_hold')==='1'; }catch(e){}
      if(hold) return new Promise(function(res){ window.__sdkQ.push(res); });
      return new Promise(function(res){ setTimeout(res, 30); }); },
    ready:Promise.resolve(), isLoggedIn:function(){ return false; }, isInClient:function(){ return true; },
    getIDToken:function(){ return null; }, getAccessToken:function(){ return null; },
    getProfile:async function(){ return {}; }, getFriendship:async function(){ return { friendFlag:true }; }, requestFriendship:async function(){ return {}; },
    login:function(){}, logout:function(){}, openWindow:function(){}, getOS:function(){ return 'web'; }, getLanguage:function(){ return 'zh-TW'; },
    getContext:function(){ return {}; }, isApiAvailable:function(){ return true; }
  };
})();`;

const nodeCrypto = require('crypto');
const P = { rs: 921, rs2: 923, plain: 911 };
const HEART = '古法冷拌麻油豬心';
const PRODUCTS = [
  [911, '生命週期一般品', 0, 'available', { quota: 100, price: 10 }],
  [921, HEART, 1, 'available', { quota: 100, price: 25 }],
  [923, '生命週期鳳爪', 2, 'available', { quota: 100, price: 45 }],
];
const TAGS = ['L1', 'L2', 'L3a', 'L3b', 'L3c', 'L3d', 'L3e', 'L5a', 'L5b', 'L6a', 'L6b', 'L7', 'L8a', 'L8b', 'L9a', 'L9b', 'L9c', 'L9d', 'L10', 'L11', 'L11b', 'L12a', 'L12b', 'L13', 'L14', 'L15', 'L17'];
const RT = Object.fromEntries(TAGS.map((t) => [t, ('r597Track' + t + 'x0000000000000').slice(0, 22)]));
const LIFFID = '2000000000';
let D1 = '';
const rawOf = (code, state) => 'r54cb2|' + LIFFID + '|' + (state == null ? '' : state) + '|' + code;
const v2Of = (code, state) => 'v2:' + nodeCrypto.createHash('sha256').update(rawOf(code, state), 'utf8').digest('hex').slice(0, 32);
const seed = (db) => {
  const set = (k, v) => db.run('INSERT OR REPLACE INTO settings (store_id,key,value) VALUES (?,?,?)', [STORE, k, String(v)]);
  set('line_payment_linepay_enabled', '0');
  db.run("UPDATE products SET line_preorder_enabled=1, line_preorder_daily=2000 WHERE store_id='store_001' AND id BETWEEN 911 AND 923");
};
const envFor = () => ({ __nodeArgs: ['-r', CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), '-r', path.join(LIB, 'c54-linepay-mock.js')],
  C4_CLOCK_OFFSET_MS: String(OFF), C51_LINEPAY_CTRL: LP.ctrl, C51_LINEPAY_STATE: LP.state, C51_LINEPAY_LOG: LP.log, C51_LINEPAY_REAL: LP.real, C53_LINEPAY_UNEXPECTED: LP.unexpected });

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 Android 補貨通知頁面生命週期與自動開啟接續 驗收 ══════════');
  console.log('受測程式：' + H.ROOT + '；測試時鐘位移 ' + OFF + ' ms（台北 D 11:00）');
  D1 = C45.twDate(1);
  const C = await C45.boot('r597', { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout' }, seed, env: envFor() });
  const dbq = async (sql, params) => { await sleep(150); for (let i = 0; ; i++) { let db = null; try { db = await H.openDbFile(C.dbf); return H.q(db, sql, params); } catch (e) { if (i > 5) throw e; await sleep(300); } finally { try { if (db) db.close(); } catch {} } } };
  const editDb = async (fn) => { await C.s.stop(); await sleep(300); try { const db = await H.openDbFile(C.dbf); try { fn(db); H.saveDbFile(db, C.dbf); } finally { db.close(); } } finally { await C.restart(envFor()); C.tok = await H.login(C.s.base, STORE, 'pw001'); } };
  await editDb((db) => {
    const now = new RealDate(RealDate.now() + OFF).toISOString().replace('T', ' ').slice(0, 19);
    TAGS.forEach((t, i) => {
      db.run(`INSERT INTO restock_notify_batches (batch_uuid, store_id, product_id, product_uuid, product_name_snapshot, fulfillment_mode, supply_date, notice_kind, message_text, link_url, message_hash, status, confirmed_at, completed_at, tracking_id)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ['00000000-0000-4000-9597-' + String(i + 1).padStart(12, '0'), STORE, P.rs, C45.puuid(P.rs), 'snap', 'takeout', C45.twDate(1), 'restock', 'msg' + t, 'https://example.invalid/', 'h597' + t, 'completed', now, now, RT[t]]);
    });
  });
  const pub = (m, p, b) => C45.pub(C.s.base, m, p, b);
  const reg = async (u, pid, qty) => { const r = await pub('POST', '/api/product-demand/register', { member_session: S(u), product_id: pid, desired_qty: qty, fulfillment_pref: 'any' }); if (!r.json || !r.json.success) throw new Error('reg ' + pid + ' ' + r.text.slice(0, 200)); };
  const clicksRt = async (rt) => (await dbq('SELECT c.open_key, c.line_user_id FROM restock_notify_clicks c JOIN restock_notify_batches b ON b.batch_uuid=c.batch_uuid WHERE c.store_id=? AND b.tracking_id=? ORDER BY c.id', [STORE, rt]));
  const pageUrl = () => `${C.s.base}/line-order.html?store_id=${STORE}`;
  const innerQs = (pid, rt) => `?store_id=${STORE}&product_ref=${C45.puuid(pid)}&src=restock&m=takeout&d=${D1}&rt=${rt}`;
  const keyOf = (pid, rt) => [rt, C45.puuid(pid), 'takeout', D1].join('|');
  // Android 真機紀錄的入口：外層通知參數（store_id,product_ref,rt）、一般 navigate
  const OUTER = (tag) => `${C.s.base}/line-order.html${innerQs(P.rs, RT[tag])}`;
  const CBOUT = (tag, code, state) => `${OUTER(tag)}&code=${code}&state=${encodeURIComponent(state)}&liffClientId=${LIFFID}&liffRedirectUri=x`;
  const M = {}; for (let i = 1; i <= 60; i++) M[i] = U(700 + i);
  const CODES = [];
  const code = (tag) => { const c = 'LCODE' + tag.replace(/[^A-Za-z0-9]/g, '') + 'Z' + (CODES.length + 1) + 'q'; CODES.push(c); return c; };

  if (!chromium) { ok(false, 'BR0 瀏覽器工具不可用（未授權或未安裝），不得以其他方式替代', 'G'); }
  else {
    const browser = await chromium.launch(C45.launchOpts());
    const errs = []; const blocked = []; const allBodies = [];
    const SKEY = 'line_member_session_' + STORE, CKEY = 'line_order_cart_' + STORE, OKEY = 'restock_link_opened_' + STORE, DKEY = 'restock_link_diag_hist_' + STORE;
    const sessVal = (u) => JSON.stringify({ member_session: S(u), display_name: '測試會員', is_friend: true, expires_at: RealDate.now() + OFF + 6 * 3600e3 });
    const cartVal = (map) => JSON.stringify({ version: 1, store_id: STORE, cart: map, order_mode: 'takeout', pickup_date: '', pickup_time: '', cart_created_at: RealDate.now() + OFF, cart_updated_at: RealDate.now() + OFF });
    const until = async (fn, ms = 8000) => { const t0 = RealDate.now(); for (;;) { let v = null; try { v = await fn(); } catch (e) { v = null; } if (v) return v; if (RealDate.now() - t0 > ms) return null; await sleep(120); } };
    async function openPage(opts = {}) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      await context.addInitScript((off) => { if (!off) return; const RD = Date; class Dd extends RD { constructor(...a) { if (a.length === 0) super(RD.now() + off); else super(...a); } static now() { return RD.now() + off; } } window.Date = Dd; }, OFF);
      await context.addInitScript(() => {
        try { const sub = crypto.subtle; const orig = sub.digest.bind(sub);
          sub.digest = function (a, d) { let m = 'native'; try { m = sessionStorage.getItem('__dg_mode') || 'native'; } catch (e) {}
            if (m === 'reject') return Promise.reject(new Error('digest rejected (test boundary)'));
            if (m === 'hold') return new Promise((res, rej) => { (window.__dgQ = window.__dgQ || []).push(() => orig(a, d).then(res, rej)); });
            return orig(a, d); };
          window.__dgRelease = () => { const q = (window.__dgQ || []).splice(0); q.forEach((f) => f()); return q.length; };
        } catch (e) {}
        // 頁面可見狀態邊界（測試以 __visHidden 控制）
        try { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (window.__visHidden ? 'hidden' : 'visible') });
          Object.defineProperty(document, 'hidden', { configurable: true, get: () => !!window.__visHidden }); } catch (e) {}
      });
      if (opts.gebiThrow) {
        await context.addInitScript(() => { try { const orig = Document.prototype.getElementById;
          Document.prototype.getElementById = function (id) { if (id === 'restockNotice') { let f = null; try { f = sessionStorage.getItem('__gebi_throw'); } catch (e) {} if (f === '1') { sessionStorage.removeItem('__gebi_throw'); throw new TypeError('boundary failure (test)'); } } return orig.call(this, id); }; } catch (e) {} });
      }
      await context.addInitScript(([skey, sess, ckey, cartv]) => { window.__C54_POLL_MS = 600000; try { if (!localStorage.getItem('__r597seed')) { localStorage.setItem('__r597seed', '1'); if (sess) localStorage.setItem(skey, sess); if (cartv) localStorage.setItem(ckey, cartv); } } catch (e) {} }, [SKEY, opts.u ? sessVal(opts.u) : '', CKEY, opts.cart || '']);
      const page = await context.newPage();
      const st = { events: [], held: [], hold: null, fail: null, tag: opts.tag || 'page' };
      await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => { blocked.push(route.request().url().slice(0, 80)); return route.abort(); });
      await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: SDK }));
      await page.route(/\/api\//, async (route) => {
        const rq = route.request();
        if (st.hold && st.hold(rq)) { st.held.push(route); return; }
        if (st.fail) { const f = st.fail(rq); if (f) return route.fulfill(f); }
        return route.continue();
      });
      page.on('pageerror', (e) => errs.push((opts.tag || 'page') + ':' + e.message));
      page.on('dialog', (dl) => dl.accept());
      page.on('request', (r) => { const u = r.url(); if (/\/api\//.test(u) && r.method() === 'POST') allBodies.push(r.postData() || ''); if (/\/api\/analytics\/events/.test(u) && r.method() === 'POST') { try { const b = JSON.parse(r.postData() || '{}'); st.events.push({ name: b.event_name, pid: Number(b.product_id) }); } catch (e) {} } });
      await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready({ page }); await sleep(500);
      return { context, page, st };
    }
    const ready = async (A) => A.page.waitForFunction(() => typeof openCartSheet === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {});
    const release = async (A, re) => { if (re) A.st.hold = null; for (const h of A.st.held.splice(0)) { try { await h.continue(); } catch (e) {} } };
    const ui = (A) => A.page.evaluate(() => {
      const ov = document.getElementById('demandOverlay'); const shown = !!(ov && ov.classList.contains('show'));
      const s = (typeof _demandSheetState !== 'undefined' && _demandSheetState) || null;
      const cs = document.getElementById('cartSheet'); const t = (id) => ((document.getElementById(id) || {}).innerText || '').replace(/\s+/g, ' ').trim();
      return { list: shown && !!(s && s.view === 'list'), restock: !!(s && s.restock), loading: !!document.getElementById('dmListLoading'), rows: shown ? Array.from(document.querySelectorAll('#dmList .dm-list-item')).map((r) => Number(r.dataset.pid)) : [],
        pinPid: Number(((document.querySelector('.dm-restock-pin') || {}).dataset || {}).pid || 0), login: !!document.getElementById('dmLoginBtn'), note: t('dmRestockNote'),
        cart: !!(cs && cs.classList.contains('show')), qty: Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])), cn: t('restockCartNoticeText'),
        notice: t('restockNoticeText'), retry: !!document.getElementById('restockRetryOpenBtn'), pdm: !!document.querySelector('.pdm-overlay.pdm-open'), url: location.search.includes('product_ref') };
    });
    const land = async (A, ms = 12000) => (await until(async () => { const x = await ui(A); return (x.cart || (x.list && !x.loading && (x.rows.length || x.login || x.note))) ? x : null; }, ms)) || await ui(A);
    const watch = async (A, ms) => { const t0 = RealDate.now(); const ever = { cart: false, list: false, retry: false }; let last = null;
      while (RealDate.now() - t0 < ms) { try { last = await ui(A); if (last.cart) ever.cart = true; if (last.list) ever.list = true; if (last.retry) ever.retry = true; } catch (e) {} await sleep(120); }
      return { ever, last: last || await ui(A) }; };
    const diag = (A) => A.page.evaluate(() => { const d = window.__RESTOCK_LINK_DIAG__ || {}; return { nav: d.nav || '', phase: d.phase || '', stages: (d.stages || []).slice() }; }).catch(() => ({ stages: [] }));
    const diagHist = (A) => A.page.evaluate((k) => { try { return JSON.parse(localStorage.getItem(k) || '[]'); } catch (e) { return []; } }, DKEY);
    const rec = (A) => A.page.evaluate((k) => { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch (e) { return 'bad'; } }, OKEY);
    const evN = (A, n) => A.st.events.filter((e) => e.name === n).length;
    const cartEvs = (A) => A.st.events.filter((e) => ['add_to_cart', 'remove_from_cart', 'checkout_click', 'begin_checkout', 'purchase', 'add_payment_info'].includes(e.name)).map((e) => e.name);
    const cartClose = async (A) => { await A.page.evaluate(() => { try { closeSheet('cartSheet'); } catch (e) {} }); await sleep(300); };
    const closeList = async (A) => { await A.page.click('#dmClose', { timeout: 1500 }).catch(() => {}); await sleep(300); };
    const scr = (v) => v.cart ? 'cart' : (v.list ? 'list' : (v.retry ? 'retry_notice' : 'none'));
    const cnt = (arr, re) => arr.filter((x) => re.test(x)).length;
    // 生命週期事件（ph0／ph1＝pagehide persisted false／true；ps0／ps1＝pageshow；bu＝beforeunload；vh／vv＝不可見／可見＋visibilitychange）
    const fire = (A, seq) => A.page.evaluate((seq) => { for (const s of seq) {
      if (s === 'bu') window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
      else if (s === 'vh' || s === 'vv') { window.__visHidden = s === 'vh'; document.dispatchEvent(new Event('visibilitychange')); }
      else { const t = s.startsWith('ph') ? 'pagehide' : 'pageshow'; window.dispatchEvent(new PageTransitionEvent(t, { persisted: s.endsWith('1') })); }
    } }, seq);
    const waitStage = (A, re, ms = 15000) => until(async () => { const d = await diag(A); return d.stages.some((x) => re.test(x)) ? d : null; }, ms);
    const holdRef = (A) => { A.st.hold = (rq) => /product-demand\/product-ref/.test(rq.url()); };
    const holdMenu = (A) => { A.st.hold = (rq) => /\/api\/line-menu/.test(rq.url()); };
    const goRestock = async (A, url, opts = {}) => { await A.page.goto(url, { waitUntil: 'domcontentloaded' }); if (!opts.noReady) await ready(A); };
    const addCart = (A, n) => A.page.evaluate(([id, n]) => { cart[id] = { product: allProducts.find((p) => p.id == id), qty: n }; updateBar(); persistCart(); }, [P.rs, n]);
    const summary = async (A, tag) => { const r = await rec(A); const d = await diag(A); const c = await clicksRt(RT[tag]);
      return { rec: r && r !== 'bad' ? { st: r.st, a: r.a ? String(r.a).slice(0, 6) : '' } : r, clicks: c.length, attemptNew: cnt(d.stages, /^attempt_new$/), opens: cnt(d.stages, /^(list_open|cart_open|cart_attach)$/), stages: d.stages.filter((x) => !/^(liff_init|liff_init_done)$/.test(x)).slice(-14) }; };

    try {
      // ═══════════════ 全新文件（無生命週期事件）═══════════════
      await step('L1', 'G', async () => {
        const u = M[1]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'L1', u, cart: cartVal({}) });
        await goRestock(A, OUTER('L1')); const v = await land(A); await sleep(1500); const s = await summary(A, 'L1');
        ok(v.list && v.pinPid === P.rs && !v.cart && s.clicks === 1 && s.rec && s.rec.st === 'shown', 'L1 [BR][DB][ST] 全新文件、購物車空：開「我的補貨登記」並置頂、計 1 次', 'G', JSON.stringify({ screen: scr(v), pin: v.pinPid, ...s }));
        await A.context.close();
      });
      await step('L2', 'G', async () => {
        const u = M[2]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'L2', u, cart: cartVal({ [P.rs]: 4 }) });
        await goRestock(A, OUTER('L2')); const v = await land(A); await sleep(1500); const s = await summary(A, 'L2');
        ok(v.cart && v.qty[P.rs] === 4 && /4 份/.test(v.cn) && s.clicks === 1 && cartEvs(A).length === 0, 'L2 [BR][DB] 全新文件、已有通知商品 4 份（登記 7）：開購物車、維持 4 份、計 1 次、無加減購事件', 'G', JSON.stringify({ screen: scr(v), qty: v.qty[P.rs], ...s }));
        await A.context.close();
      });

      // ═══════════════ 完整初始化時序中的生命週期事件 ═══════════════
      // L3a／L3b：首屏 /api/line-menu 尚在等待時 pagehide → pageshow，之後放行首屏，讓原流程完成
      for (const [tag, cartMap, want] of [['L3a', {}, 'list'], ['L3b', { [P.rs]: 4 }, 'cart']]) {
        await step(tag, 'N', async () => {
          const u = M[tag === 'L3a' ? 3 : 4]; await reg(u, P.rs, 7);
          const A = await openPage({ tag, u, cart: cartVal(cartMap) });
          holdMenu(A); await goRestock(A, OUTER(tag), { noReady: true });
          await until(async () => A.st.held.length > 0, 15000);
          await fire(A, ['ph0']); await sleep(300); await fire(A, ['ps1']);
          await release(A, true); await ready(A);
          const v = await land(A, 12000); await sleep(1500); const s = await summary(A, tag);
          const pass = want === 'list' ? (v.list && v.pinPid === P.rs && !v.cart) : (v.cart && v.qty[P.rs] === 4 && /4 份/.test(v.cn));
          ok(pass && s.clicks === 1 && s.attemptNew === 1 && s.rec && s.rec.st === 'shown' && !v.url,
            `${tag} [BR][DB][ST] 首屏資料等待中 pagehide → pageshow（同一文件恢復），之後完成初始化：有效通知接續開${want === 'list' ? '清單（購物車空）' : '購物車（已有 4 份，維持 4 份）'}、計 1 次、只建 1 個 attempt、網址已整理`, 'N', JSON.stringify({ screen: scr(v), qty: v.qty[P.rs], ...s }));
          await A.context.close();
        });
      }
      // L3c：LINE SDK（liff.init）等待中（匿名，等待背景會員辨識）pagehide → pageshow，之後放行 SDK
      await step('L3c', 'N', async () => {
        const A = await openPage({ tag: 'L3c', u: null, cart: cartVal({ [P.rs]: 4 }) });
        await A.page.evaluate(() => sessionStorage.setItem('__sdk_hold', '1'));
        await goRestock(A, OUTER('L3c'));
        await waitStage(A, /^attempt_new$/, 15000); await sleep(300);
        await fire(A, ['ph0']); await sleep(400); await fire(A, ['ps1']);
        await sleep(300); await A.page.evaluate(() => { sessionStorage.removeItem('__sdk_hold'); return window.__sdkRelease && window.__sdkRelease(); });
        const v = await land(A, 12000); await sleep(1500); const s = await summary(A, 'L3c');
        ok(v.cart && v.qty[P.rs] === 4 && s.clicks === 1 && s.attemptNew === 1 && !v.url, 'L3c [BR][DB] SDK（liff.init）等待中 pagehide → pageshow，之後 SDK 完成：接續開購物車（匿名、4 份）、計 1 次、網址整理照常', 'N', JSON.stringify({ screen: scr(v), ...s, url: v.url }));
        await A.context.close();
      });
      // L3d：商品對照 API 等待中（wait_ref）pagehide → pageshow；L3e：只有 pagehide、沒有 pageshow（文件仍可見、仍在執行）
      for (const [tag, seq, desc] of [['L3d', ['ph0', 'ps1'], 'pagehide → pageshow'], ['L3e', ['ph0'], '只有 pagehide、沒有 pageshow，文件仍可見並繼續執行（Android 類型）']]) {
        await step(tag, 'N', async () => {
          const u = M[tag === 'L3d' ? 5 : 6]; await reg(u, P.rs, 7);
          const A = await openPage({ tag, u, cart: cartVal({ [P.rs]: 4 }) });
          holdRef(A); await goRestock(A, OUTER(tag)); await waitStage(A, /^wait_ref$/);
          await fire(A, [seq[0]]); await release(A, true); await sleep(500);
          if (seq[1]) await fire(A, [seq[1]]);
          const v = await land(A, 12000); await sleep(1500); const s = await summary(A, tag);
          ok(v.cart && v.qty[P.rs] === 4 && s.clicks === 1 && s.attemptNew === 1 && s.opens === 1, `${tag} [BR][DB] 商品對照等待中 ${desc}：有效通知接續開購物車（4 份）、只開 1 次、計 1 次`, 'N', JSON.stringify({ screen: scr(v), ...s }));
          await A.context.close();
        });
      }
      // L5：beforeunload 後原文件仍繼續存在
      for (const [tag, where] of [['L5a', 'first'], ['L5b', 'ref']]) {
        await step(tag, 'N', async () => {
          const u = M[tag === 'L5a' ? 7 : 8]; await reg(u, P.rs, 7);
          const A = await openPage({ tag, u, cart: cartVal({}) });
          if (where === 'first') { holdMenu(A); await goRestock(A, OUTER(tag), { noReady: true }); await until(async () => A.st.held.length > 0, 15000); await fire(A, ['bu']); await release(A, true); await ready(A); }
          else { holdRef(A); await goRestock(A, OUTER(tag)); await waitStage(A, /^wait_ref$/); await fire(A, ['bu']); await release(A, true); }
          const v = await land(A, 14000); await sleep(1500); const s = await summary(A, tag);
          ok(v.list && v.pinPid === P.rs && s.clicks === 1 && s.attemptNew === 1, `${tag} [BR][DB] ${where === 'first' ? '首屏等待中' : '商品對照等待中'} beforeunload，但沒有離頁（文件繼續存在）：不永久誤判為離頁，接續開清單、計 1 次`, 'N', JSON.stringify({ screen: scr(v), ...s }));
          await A.context.close();
        });
      }
      // L6：真正離頁 → 舊結果不開窗、不記錄
      await step('L6a', 'G', async () => {
        const u = M[9]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'L6a', u, cart: cartVal({ [P.rs]: 4 }) });
        holdRef(A); await goRestock(A, OUTER('L6a')); await waitStage(A, /^wait_ref$/);
        const recBefore = await rec(A);
        await A.page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); // 同一分頁真正導向其他文件
        await release(A, true); await ready(A);
        const w = await watch(A, 5000); const r = await rec(A); const c = (await clicksRt(RT.L6a)).length;
        ok(!w.ever.cart && !w.ever.list && r && r.st === 'pending' && recBefore && r.a === recBefore.a && c === 0 && evN(A, 'view_cart') === 0, 'L6a [BR][DB][ST] 真正導向其他文件後舊請求才完成：不開窗、不寫入已顯示、不計數', 'G', JSON.stringify({ w: w.ever, rec: r && r.st, c }));
        await A.context.close();
      });
      await step('L6b', 'G', async () => {
        const u = M[10]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'L6b', u, cart: cartVal({ [P.rs]: 4 }) });
        holdRef(A); await goRestock(A, OUTER('L6b')); await waitStage(A, /^wait_ref$/);
        await fire(A, ['vh', 'ph0']); await release(A, true);
        const w = await watch(A, 7000); const s = await summary(A, 'L6b');
        ok(!w.ever.cart && !w.ever.list && s.clicks === 0 && s.rec && s.rec.st === 'pending', 'L6b [BR][DB][ST] 頁面已隱藏並 pagehide（離頁中、沒有恢復）時舊回應到達：不開窗、不記錄', 'G', JSON.stringify({ w: w.ever, ...s }));
        await A.context.close();
      });
      // L7：已顯示後再恢復：不重開、不重複計數
      await step('L7', 'G', async () => {
        const u = M[11]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'L7', u, cart: cartVal({ [P.rs]: 4 }) });
        await goRestock(A, OUTER('L7')); const v = await land(A); await sleep(1200); const vc0 = evN(A, 'view_cart'); const s0 = await summary(A, 'L7');
        await cartClose(A);
        await fire(A, ['ph1', 'ps1']); await sleep(400); await fire(A, ['bu', 'ph0', 'ps1', 'vh', 'vv', 'ps1']);
        const w = await watch(A, 6000); const s = await summary(A, 'L7');
        ok(v.cart && !w.ever.cart && !w.ever.list && s.clicks === 1 && evN(A, 'view_cart') === vc0 && s.opens === 1 && JSON.stringify(s.rec) === JSON.stringify(s0.rec), 'L7 [BR][DB][ST] 已顯示並關閉後多次恢復：不重開、不重複計數、紀錄不變', 'G', JSON.stringify({ v: scr(v), w: w.ever, ...s }));
        await A.context.close();
      });
      // L8：顧客取消後再恢復：不復活
      await step('L8a', 'G', async () => {
        const u = M[12]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'L8a', u, cart: cartVal({}) });
        holdRef(A); await goRestock(A, OUTER('L8a')); await waitStage(A, /^wait_ref$/);
        await fire(A, ['vh', 'ph1']);
        await A.page.evaluate(() => document.getElementById('myDemandsBtn').click()); await sleep(800); const manual = await ui(A); await closeList(A);
        await fire(A, ['vv', 'ps1']); await release(A, true);
        const w = await watch(A, 6000); const s = await summary(A, 'L8a');
        ok(manual.list && !manual.restock && !w.ever.list && !w.ever.cart && s.clicks === 0 && s.rec && s.rec.st === 'cancelled', 'L8a [BR][DB][ST] 離頁／恢復之間顧客自行開關清單（取消）後再恢復：不復活、不計數、紀錄為已取消', 'G', JSON.stringify({ manual: scr(manual), w: w.ever, ...s }));
        await A.context.close();
      });
      await step('L8b', 'G', async () => {
        const u = M[13]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'L8b', u, cart: cartVal({ [P.rs]: 4 }) });
        holdRef(A); await goRestock(A, OUTER('L8b')); await waitStage(A, /^wait_ref$/);
        await A.page.evaluate(() => document.getElementById('myDemandsBtn').click()); await sleep(800); await closeList(A);
        await fire(A, ['ph1', 'ps1']); await release(A, true); await sleep(300); await fire(A, ['bu', 'ps1']);
        const w = await watch(A, 6500); const s = await summary(A, 'L8b');
        ok(!w.ever.list && !w.ever.cart && s.clicks === 0 && s.rec && s.rec.st === 'cancelled', 'L8b [BR][DB][ST] 先取消、之後才發生生命週期事件與恢復：不復活', 'G', JSON.stringify({ w: w.ever, ...s }));
        await A.context.close();
      });
      // L9：等待中換會員、登出、A→B→A、clear 後恢復：舊操作失效
      for (const [tag, kind, i] of [['L9a', 'AB', 14], ['L9b', 'logout', 16], ['L9c', 'ABA', 18], ['L9d', 'clear', 20]]) {
        await step(tag, 'G', async () => {
          const ua = M[i], ub = M[i + 1]; await reg(ua, P.rs, 7); await reg(ub, P.rs, 7);
          const A = await openPage({ tag, u: ua, cart: cartVal({ [P.rs]: 4 }) });
          holdRef(A); await goRestock(A, OUTER(tag)); await waitStage(A, /^wait_ref$/);
          await fire(A, ['vh', 'ph1']);
          await A.page.evaluate(([k, kind, a, b]) => {
            if (kind === 'AB') localStorage.setItem(k, b);
            else if (kind === 'logout') localStorage.removeItem(k);
            else if (kind === 'ABA') { localStorage.setItem(k, b); localStorage.setItem(k, a); }
            else if (kind === 'clear') { localStorage.clear(); localStorage.setItem('__r597seed', '1'); localStorage.setItem(k, a); }
          }, [SKEY, kind, sessVal(ua), sessVal(ub)]);
          await fire(A, ['vv', 'ps1']); await release(A, true);
          const w = await watch(A, 6000); const s = await summary(A, tag);
          const all = (await clicksRt(RT[tag])).length;
          ok(!w.ever.list && !w.ever.cart && all === 0, `${tag} [BR][DB] 離頁等待中${{ AB: '換會員 A→B', logout: '登出', ABA: 'A→B→A', clear: 'clear 後重新登入 A' }[kind]}，之後恢復：舊操作失效、不開窗、不計數`, 'G', JSON.stringify({ w: w.ever, all, stages: s.stages }));
          await A.context.close();
        });
      }
      // L10：多次恢復或多個生命週期事件接連到達：只接續一次
      await step('L10', 'N', async () => {
        const u = M[24]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'L10', u, cart: cartVal({ [P.rs]: 4 }) });
        holdRef(A); await goRestock(A, OUTER('L10')); await waitStage(A, /^wait_ref$/);
        await fire(A, ['ph0', 'ps1', 'ph1', 'bu']); await release(A, true); await sleep(200);
        await fire(A, ['ps1', 'ps0', 'vh', 'vv', 'ps1', 'ps1']);
        const v = await land(A, 12000); await sleep(800); await fire(A, ['ph1', 'ps1', 'ps1', 'bu']);
        const w = await watch(A, 6000); const s = await summary(A, 'L10');
        ok(v.cart && v.qty[P.rs] === 4 && s.opens === 1 && s.attemptNew === 1 && s.clicks === 1 && evN(A, 'view_cart') <= 1, 'L10 [BR][DB] 多個 pagehide／pageshow／beforeunload／visibilitychange 接連到達：只接續 1 次、只建 1 個 attempt、計 1 次；之後再有事件不重開', 'N', JSON.stringify({ screen: scr(v), w: w.ever, vc: evN(A, 'view_cart'), ...s }));
        await A.context.close();
      });
      // L11：同一分頁較新的通知已改寫開啟紀錄（新 attempt）→ 舊文件恢復、舊請求晚到：不覆蓋新操作
      await step('L11', 'G', async () => {
        const u = M[25]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'L11', u, cart: cartVal({ [P.rs]: 4 }) });
        holdRef(A); await goRestock(A, OUTER('L11')); await waitStage(A, /^wait_ref$/);
        await fire(A, ['vh', 'ph1']);
        const newer = { k: keyOf(P.rs, RT.L11), at: RealDate.now() + OFF, st: 'pending', a: 'newerattempt0000000000000000001x', cf: '-' };
        await A.page.evaluate(([k, v]) => sessionStorage.setItem(k, v), [OKEY, JSON.stringify(newer)]);
        await fire(A, ['vv', 'ps1']); await release(A, true);
        const w = await watch(A, 6000); const r = await rec(A); const c = (await clicksRt(RT.L11)).length;
        ok(!w.ever.cart && !w.ever.list && r && r.a === newer.a && r.st === 'pending' && c === 0, 'L11 [BR][DB][ST] 等待期間同一分頁已有較新的通知開啟（紀錄改寫為新 attempt）：舊操作恢復後不開窗、不覆寫新紀錄、不計數', 'G', JSON.stringify({ w: w.ever, rec: r && { st: r.st, a: r.a === newer.a ? 'newer' : 'changed' }, c }));
        await A.context.close();
      });
      // L11b：同上，但舊請求先到達、舊操作已在檢查點暫停，之後才被較新的通知改寫紀錄並恢復
      await step('L11b', 'G', async () => {
        const u = M[33]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'L11b', u, cart: cartVal({ [P.rs]: 4 }) });
        holdRef(A); await goRestock(A, OUTER('L11b')); await waitStage(A, /^wait_ref$/);
        await fire(A, ['vh', 'ph1']); await release(A, true); await sleep(600);
        const newer = { k: keyOf(P.rs, RT.L11b), at: RealDate.now() + OFF, st: 'pending', a: 'newerattempt0000000000000000002x', cf: '-' };
        await A.page.evaluate(([k, v]) => sessionStorage.setItem(k, v), [OKEY, JSON.stringify(newer)]);
        await fire(A, ['vv', 'ps1']);
        const w = await watch(A, 6000); const r = await rec(A); const c = (await clicksRt(RT.L11b)).length;
        ok(!w.ever.cart && !w.ever.list && r && r.a === newer.a && r.st === 'pending' && c === 0, 'L11b [BR][DB][ST] 舊回應已到達、舊操作於離頁中暫停，期間同一分頁較新的通知改寫紀錄：恢復後不開窗、不覆寫、不計數', 'G', JSON.stringify({ w: w.ever, rec: r && { st: r.st, a: r.a === newer.a ? 'newer' : 'changed' }, c }));
        await A.context.close();
      });
      // L12：恢復後依最新購物車分流
      for (const [tag, start, change, want] of [['L12a', {}, 4, 'cart'], ['L12b', { [P.rs]: 4 }, 0, 'list']]) {
        await step(tag, 'N', async () => {
          const u = M[tag === 'L12a' ? 26 : 27]; await reg(u, P.rs, 7);
          const A = await openPage({ tag, u, cart: cartVal(start) });
          holdRef(A); await goRestock(A, OUTER(tag)); await waitStage(A, /^wait_ref$/);
          await fire(A, ['vh', 'ph1']);
          if (change) await addCart(A, change); else await A.page.evaluate((id) => chgQty(id, -4), P.rs);
          await sleep(400); await release(A, true); await sleep(500); await fire(A, ['vv', 'ps1']);
          const v = await land(A, 12000); await sleep(1200); const s = await summary(A, tag);
          const pass = want === 'cart' ? (v.cart && v.qty[P.rs] === 4) : (v.list && v.pinPid === P.rs && !v.cart && !v.qty[P.rs]);
          ok(pass && s.clicks === 1, `${tag} [BR][DB] 離頁等待中${change ? '加入 4 份' : '移除通知商品'}，恢復後依最新購物車開${want === 'cart' ? '購物車（4 份）' : '清單並置頂'}、計 1 次`, 'N', JSON.stringify({ screen: scr(v), qty: v.qty[P.rs], ...s }));
          await A.context.close();
        });
      }
      // L13：初始化例外 → 原因碼＋可操作的重試（不無聲停在 pending；重試承接同一 attempt）
      await step('L13', 'N', async () => {
        const u = M[28]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'L13', u, cart: cartVal({}), gebiThrow: true });
        await A.page.evaluate(() => sessionStorage.setItem('__gebi_throw', '1'));
        await goRestock(A, OUTER('L13'));
        const w = await watch(A, 3500); const r0 = await rec(A);
        const hist = await diagHist(A); const last = hist.filter((x) => x.role === 'page').slice(-1)[0] || {};
        const hasBtn = await A.page.evaluate(() => !!document.getElementById('restockErrRetryBtn'));
        if (hasBtn) { await A.page.evaluate(() => { const b = document.getElementById('restockErrRetryBtn'); b.click(); b.click(); }); }
        const v = hasBtn ? await land(A, 10000) : await ui(A); await sleep(1500); const s = await summary(A, 'L13'); const r1 = await rec(A);
        ok(!w.ever.list && hasBtn && /^TypeError@/.test(last.err || '') && v.list && v.pinPid === P.rs && s.clicks === 1 && s.attemptNew === 1 && r0 && r1 && r1.a === r0.a && r1.st === 'shown',
          'L13 [BR][DB][ST][DG] 初始化例外（DOM 邊界拋出 TypeError）：診斷留下錯誤類型與階段、不無聲停在 pending，顯示「重新開啟」；按下（連按）承接同一 attempt 開清單、只計 1 次', 'N', JSON.stringify({ hasBtn, err: last.err || '', stop: last.stop || '', notice: w.last.notice, screen: scr(v), ...s, sameA: !!(r0 && r1 && r1.a === r0.a) }));
        await A.context.close();
      });
      // L14：同一回呼（外層通知＋登入回呼）：生命週期恢復後開啟一次；之後同一回呼在備援／逾時重送維持去重
      await step('L14', 'N', async () => {
        const u = M[29]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'L14', u, cart: cartVal({ [P.rs]: 4 }) });
        const c = code('L14'), stv = 'stL14x'; const url = CBOUT('L14', c, stv);
        await A.page.evaluate(() => sessionStorage.setItem('__dg_mode', 'reject'));
        holdRef(A); await goRestock(A, url); await waitStage(A, /^wait_ref$/);
        await fire(A, ['ph0']); await release(A, true); await sleep(300); await fire(A, ['ps1']);
        const v1 = await land(A, 12000); await sleep(1200); const r1 = await rec(A); await cartClose(A);
        const again = [];
        for (const m of ['hold', 'native', 'reject']) {
          await A.page.evaluate((m) => sessionStorage.setItem('__dg_mode', m), m);
          await goRestock(A, url); await fire(A, ['ph0', 'ps1']);
          const w = await watch(A, 4000); await A.page.evaluate(() => window.__dgRelease && window.__dgRelease()); const late = await watch(A, 2000);
          again.push({ m, ever: w.ever.cart || w.ever.list || late.ever.cart || late.ever.list });
        }
        const r2 = await rec(A); const cl = (await clicksRt(RT.L14)).length;
        ok(v1.cart && v1.qty[P.rs] === 4 && r1 && r1.st === 'shown' && /^f2:/.test(r1.cf || '') && again.every((x) => !x.ever) && cl === 1 && r2 && r2.a === r1.a,
          'L14 [BR][DB][ST] 外層通知＋登入回呼（摘要走備援）在等待中 pagehide → pageshow：接續開購物車 1 次；同一回呼在逾時／原生／備援重送都不重開、不計數、attempt 不變', 'N', JSON.stringify({ v1: scr(v1), cf: r1 && (r1.cf || '').slice(0, 3), again, cl, sameA: !!(r2 && r1 && r2.a === r1.a) }));
        await A.context.close();
      });
      // L15：上一版紀錄「無法確認／重新開啟」提示在生命週期事件後仍可操作
      await step('L15', 'N', async () => {
        const u = M[30]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'L15', u, cart: cartVal({ [P.rs]: 4 }) });
        const c = code('L15'), stv = 'stL15x';
        await A.page.evaluate(([k, v]) => sessionStorage.setItem(k, v), [OKEY, JSON.stringify({ k: keyOf(P.rs, RT.L15), at: RealDate.now() + OFF - 60000, st: 'shown', a: 'legacyattempt0000000000000000001', cb: v2Of(c, stv) })]);
        await A.page.evaluate(() => sessionStorage.setItem('__dg_mode', 'hold'));
        await goRestock(A, CBOUT('L15', c, stv));
        const w0 = await watch(A, 3000);
        await fire(A, ['ph1']); await sleep(700); await fire(A, ['ps1']); await sleep(700);
        const mid = await ui(A);
        if (mid.retry) await A.page.evaluate(() => { const b = document.getElementById('restockRetryOpenBtn'); b.click(); b.click(); });
        const v = mid.retry ? await land(A, 10000) : mid; await sleep(1500); const cl = (await clicksRt(RT.L15)).length;
        ok(!w0.ever.cart && !w0.ever.list && w0.ever.retry && mid.retry && v.cart && v.qty[P.rs] === 4 && cl === 1, 'L15 [BR][DB] 上一版 v2 紀錄＋摘要逾時 →「無法確認」提示；pagehide → pageshow 後提示仍在，按「重新開啟」（連按）開購物車 4 份、計 1 次', 'N', JSON.stringify({ w0: w0.ever, midRetry: mid.retry, screen: scr(v), cl }));
        await A.context.close();
      });
      // L16：手動清單、購物車、商品詳情不受影響（生命週期事件之後）
      await step('L16', 'G', async () => {
        const u = M[31]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'L16', u, cart: cartVal({ [P.rs2]: 2 }) });
        await fire(A, ['bu', 'ph0', 'ps1', 'ph1']); await sleep(300); await fire(A, ['ps1']);
        await A.page.evaluate(() => document.getElementById('myDemandsBtn').click());
        const l = await until(async () => { const x = await ui(A); return x.list && x.rows.length ? x : null; }, 8000) || await ui(A); await closeList(A);
        await A.page.click('#cartBar', { timeout: 3000 }).catch(async () => { await A.page.evaluate(() => openCartSheet()); }); await sleep(800); const c = await ui(A); await cartClose(A);
        await A.page.click('.prod-card', { timeout: 3000 }).catch(() => {}); await sleep(1200); const d = await ui(A);
        ok(l.list && !l.restock && l.rows.includes(P.rs) && c.cart && c.qty[P.rs2] === 2 && d.pdm, 'L16 [BR] 生命週期事件後：手動「我的補貨登記」、底部「查看購物車」、商品詳情都正常', 'G', JSON.stringify({ list: l.list, rows: l.rows, cart: c.cart, pdm: d.pdm }));
        await A.context.close();
      });
      // L17：診斷可辨識版本、平台、生命週期與停止原因，且不含敏感資料
      await step('L17', 'N', async () => {
        const u = M[32]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'L17', u, cart: cartVal({}) });
        const c = code('L17'), stv = 'stateL17secretvalue';
        holdRef(A); await goRestock(A, CBOUT('L17', c, stv)); await waitStage(A, /^wait_ref$/);
        await fire(A, ['vh', 'ph0', 'bu']); await sleep(300); await fire(A, ['vv', 'ps1']); await release(A, true);
        await land(A, 12000); await sleep(1500);
        const hist = await diagHist(A); const last = hist.filter((x) => x.role === 'page').slice(-1)[0] || {};
        const dump = await A.page.evaluate(() => { const o = {}; for (const s of [localStorage, sessionStorage]) for (let i = 0; i < s.length; i++) { const k = s.key(i); o[k] = s.getItem(k); } o.__diag = JSON.stringify(window.__RESTOCK_LINK_DIAG__ || {}); return JSON.stringify(o); });
        await A.page.goto(`${C.s.base}/line-order.html?store_id=${STORE}&restock_diag=1`, { waitUntil: 'domcontentloaded' });
        const panel = await until(async () => A.page.evaluate(() => ((document.getElementById('restockDiagText') || {}).textContent || '')), 8000) || '';
        const lc = Array.isArray(last.lc) ? last.lc.join(' ') : '';
        const expectVer = process.env.R597_EXPECT_VER || '';
        const hits = CODES.filter((x) => dump.includes(x) || panel.includes(x) || allBodies.some((b) => b.includes(x)));
        const sens = [stv, C45.puuid(P.rs), 'member_session', S(u).slice(0, 20)].filter((x) => JSON.stringify(last).includes(x) || panel.includes(x));
        ok(!!last.ver && (!expectVer || last.ver === expectVer) && ['android', 'ios', 'other', 'unknown'].includes(last.plat) && !!last.env
          && /pagehide/.test(lc) && /pageshow/.test(lc) && /beforeunload/.test(lc) && /p1|persisted/.test(lc) && /hidden/.test(lc) && /leave|resume/.test(lc)
          && last.stop === 'done' && /版本/.test(panel) && hits.length === 0 && sens.length === 0 && !dump.includes(stv),
          'L17 [DG][ST] 診斷含固定版本標記、平台、LIFF／瀏覽器環境、pagehide／beforeunload／pageshow（含 persisted）、可見狀態、離頁狀態變動與停止原因；檢視頁可讀；不含授權碼、state、商品識別、會員憑證', 'N',
          JSON.stringify({ ver: last.ver || '', plat: last.plat || '', env: last.env || '', leave: last.leave || '', stop: last.stop || '', lc: (last.lc || []).slice(-10), hits, sens, panelHasVer: /版本/.test(panel) }));
        await A.context.close();
      });
    } catch (e) { H.assert(false, '（群組執行例外）', String(e && e.stack || e).split('\n').slice(0, 5).join(' | ')); }
    const ext = Array.from(new Set(blocked.map((u) => u.replace(/^(https?:\/\/[^/]+).*/, '$1'))));
    ok(errs.length === 0, `BZ [BR] 前台沒有 JavaScript 錯誤（含未處理的 Promise rejection；外部主機皆被攔截：${ext.join('、') || '無'}）`, 'G', JSON.stringify(errs.slice(0, 8)));
    await browser.close();
  }
  try { await C.s.stop(); } catch {}
  const real = fs.readFileSync(LP.real, 'utf8').split('\n').filter(Boolean).length;
  const unexpected = fs.readFileSync(LP.unexpected, 'utf8').split('\n').filter(Boolean).length;
  H.assert(real === 0 && unexpected === 0 && C.mf.real() === 0, 'Z1 [G] 外部呼叫：真實 LINE／LINE Pay／Sandbox 0 次', JSON.stringify({ real, unexpected, line: C.mf.real() }));
  const sm = H.summary();
  const out = { root: H.ROOT, clock_offset_ms: OFF, pass: sm.passCount, fail: sm.failCount, results: sm.results.map((r) => ({ ok: r.ok, name: r.name, detail: String(r.detail || '').slice(0, 8000) })) };
  if (process.env.R597_RESULT_FILE) fs.writeFileSync(process.env.R597_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R597_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
