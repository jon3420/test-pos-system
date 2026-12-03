#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-notice-reuse-stale-handler-cleanup-fix.js
// R54.4／MBV2-HF1-C6.2「提示容器重用後的舊事件清理」（ALR4）—— 新驗收（含基準重現）
// 同一份腳本、同一組業務斷言：先跑未修改基準（RESTOCK_DEFERRED_ENTRY_SUPERSESSION_GUARD_FIX，ALR3），再跑候選版。
// 標籤：[R] 審核要求重現（同一容器重用後的舊查看／舊 ✕）；[P] 本輪延伸保護；[C] 控制組／既有保護；[V] 版本檢查（不是業務缺口）。N／G 由基準實測決定。
// 測試層級：[BR] 本機 Chrome（Playwright）實際載入通知網址，使用頁面真實的提示、入口與事件處理器；[DOM] 核對較新提示的元素物件、文字與控制；
//           [ST] sessionStorage 逐位元組；[REQ] 瀏覽器送出的 /api/product-demand/track/open；[DB] 測試資料庫 restock_notify_clicks；[EV] 瀏覽器送出的 view_cart。
// 受控邊界（只控制這些）：
//   - DOM：保留實際「查看」「✕」（以及 N1／N2 的「重新開啟」「✕」）元素與其 onclick 處理器，之後以 handler.call(原元素) 觸發；
//     「較新的提示」以頁面既有 _restockNotice() 顯示（重用同一個容器，不先移除）。
//   - 儲存：「同一分頁較新的通知」以受控儲存邊界直接寫入較新的開啟紀錄（sessionStorage）；不是兩個真實 LINE 文件。
//   - 購物車還原狀態：直接設定 _identityRestore.pending（C6）。生命週期：派送 pagehide／pageshow／visibilitychange（C3）。
//   - 商品對照 API 以路由暫停後放行；LINE SDK 替身；Web Crypto 摘要暫停（N1）；N2 以 DOM 邊界讓 getElementById('restockNotice') 第一次呼叫拋出 TypeError。
//   不替換提示、入口、有效性、歸屬、分流、取消、開啟紀錄等待測函式。
// 未做真機 LINE／Android／iPhone；不呼叫真實 LINE／LINE Pay／Sandbox。
// 環境變數：R600_STEP、R600_RESULT_FILE、R600_EXPECT_VER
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
const STEP_RE = process.env.R600_STEP ? new RegExp(process.env.R600_STEP) : null;
async function step(name, cls, fn) { if (STEP_RE && !STEP_RE.test(name)) return; try { await fn(); } catch (e) { H.assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); } }
const LIB = path.join(__dirname, 'lib');
const CLOCK = path.join(LIB, 'c4-test-clock.js');
const D0 = H.tmpDir('r600-lp');
const LP = { ctrl: path.join(D0, 'ctrl.json'), state: path.join(D0, 'state.json'), log: path.join(D0, 'calls.jsonl'), real: path.join(D0, 'real.txt'), unexpected: path.join(D0, 'unexpected.txt') };
fs.writeFileSync(LP.ctrl, '{}'); fs.writeFileSync(LP.state, JSON.stringify({ tx: {} })); fs.writeFileSync(LP.log, ''); fs.writeFileSync(LP.real, ''); fs.writeFileSync(LP.unexpected, '');
const MSPATH = path.join(H.ROOT, 'utils', 'lineMemberSession.js');
const SESS = new Map();
const S = (u) => { if (!SESS.has(u)) SESS.set(u, execFileSync(process.execPath, ['-r', CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString()); return SESS.get(u); };

// LINE SDK 替身：不導向；__sdk_hold=1 時 liff.init() 暫停到 window.__sdkRelease()
const SDK = `(function(){
  var cfg=window.__R600_LIFF||{};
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
const TAGS = ['R1','R2','P1','P2','P3','P4','K1','C1','C2','C3','C4','C5','C6','N1','N2','Z9'];
const RT = Object.fromEntries(TAGS.map((t) => [t, ('r600Track' + t + 'x0000000000000').slice(0, 22)]));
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
  const C = await C45.boot('r600', { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout' }, seed, env: envFor() });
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
  const M = {}; for (let i = 1; i <= 80; i++) M[i] = U(1000 + i);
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
      await context.addInitScript(([skey, sess, ckey, cartv]) => { window.__C54_POLL_MS = 600000; try { if (!localStorage.getItem('__r600seed')) { localStorage.setItem('__r600seed', '1'); if (sess) localStorage.setItem(skey, sess); if (cartv) localStorage.setItem(ckey, cartv); } } catch (e) {} }, [SKEY, opts.u ? sessVal(opts.u) : '', CKEY, opts.cart || '']);
      const page = await context.newPage();
      const st = { events: [], held: [], hold: null, fail: null, tag: opts.tag || 'page', track: [] };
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
      page.on('request', (r) => { const u = r.url(); if (/\/api\/product-demand\/track\/open/.test(u) && r.method() === 'POST') { try { st.track.push(JSON.parse(r.postData() || '{}').open_key || ''); } catch (e) { st.track.push('?'); } } if (/\/api\//.test(u) && r.method() === 'POST') allBodies.push(r.postData() || ''); if (/\/api\/analytics\/events/.test(u) && r.method() === 'POST') { try { const b = JSON.parse(r.postData() || '{}'); st.events.push({ name: b.event_name, pid: Number(b.product_id) }); } catch (e) {} } });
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
      // ───────── 共用 ─────────
      const CBST = (tag, c, s) => `${C.s.base}/line-order.html?store_id=${STORE}&code=${c}&state=${encodeURIComponent(s)}&liffClientId=${LIFFID}&liffRedirectUri=x&liff.state=${encodeURIComponent(innerQs(P.rs, RT[tag]))}`;
      const hex32 = (n) => nodeCrypto.createHash('sha256').update('newer' + n).digest('hex').slice(0, 32);
      const newerRec = (tag, st, n, diffKey) => ({ k: diffKey ? keyOf(P.rs, RT.Z9) : keyOf(P.rs, RT[tag]), at: RealDate.now() + OFF, st, a: ('newer' + n + 'attempt00000000000000000000000').slice(0, 32), cf: 'f2:' + hex32(n) });
      const setRec = (A, v) => A.page.evaluate(([k, v]) => sessionStorage.setItem(k, v), [OKEY, typeof v === 'string' ? v : JSON.stringify(v)]);
      const recRaw = (A) => A.page.evaluate((k) => sessionStorage.getItem(k), OKEY);
      const snapKeys = (A) => A.page.evaluate((k) => { const o = {}; for (let i = 0; i < sessionStorage.length; i++) { const x = sessionStorage.key(i); if (x === k || x.indexOf('restock_open_') === 0) o[x] = sessionStorage.getItem(x); } return JSON.stringify(Object.keys(o).sort().map((x) => [x, o[x]])); }, OKEY);
      const regQty = async (u) => { if (!u) return null; const r = await dbq('SELECT desired_qty FROM product_demand_requests WHERE store_id=? AND line_user_id=? AND product_id=? ORDER BY id DESC', [STORE, u, P.rs]); return r.length ? Number(r[0].desired_qty) : null; };
      const anew = async (A) => cnt((await diag(A)).stages, /^attempt_new$/);
      const counters = async (A, tag) => ({ track: A.st.track.length, clicks: (await clicksRt(RT[tag])).length, vc: evN(A, 'view_cart'), attempt: await anew(A) });
      const delta = (a, b) => ({ dTrack: b.track - a.track, dClicks: b.clicks - a.clicks, dVc: b.vc - a.vc, dAttempt: b.attempt - a.attempt });
      const zero = (d) => d.dTrack === 0 && d.dClicks === 0 && d.dVc === 0 && d.dAttempt === 0;
      const restore = (A, on) => A.page.evaluate((on) => { _identityRestore.pending = !!on; }, on);
      const DG = {};
      const lastDiag = async (A) => { const h = await diagHist(A); return h.filter((x) => x.role === 'page').slice(-1)[0] || {}; };
      // 共同前置：商品對照等待 → 顧客自行開關購物車 → 放行 → 延後入口（保留實際按鈕與事件處理器）
      async function toDeferred(opts) {
        const { tag, u, cart, form } = opts;
        const A = await openPage({ tag, u, cart: cartVal(cart || {}) });
        holdRef(A);
        await goRestock(A, form === 'state' ? CBST(tag, code(tag), 'st' + tag) : OUTER(tag)); await waitStage(A, /^wait_ref$/);
        // 顧客自行操作：購物車有商品 → 開關購物車；購物車空 → 開關一般商品詳情（兩者都是頁面既有的「顧客正在操作」路徑）
        if (Object.keys(cart || {}).length) { await A.page.evaluate(() => { openCartSheet(); }); await sleep(500); await A.page.evaluate(() => { closeSheet('cartSheet'); }); }
        else { await A.page.evaluate((id) => { openProductDetail(id, { entry: 'card' }); }, P.plain); await sleep(500); await A.page.evaluate(() => { ProductDetailModal.close(); }); }
        await sleep(300);
        await release(A, true);
        const btn = await until(async () => A.page.evaluate(() => !!document.getElementById('restockOpenListBtn')), 9000);
        await A.page.evaluate(() => { const b = document.getElementById('restockOpenListBtn'); window.__eBtn = b; window.__eOn = b && b.onclick; const x = b && b.parentNode && b.parentNode.lastElementChild; window.__eX = x; window.__eXOn = x && x.onclick; });
        const d = await diag(A);
        return { A, deferred: !!btn && d.stages.includes('deferred'), stagesAtDefer: d.stages.length };
      }
      const opensAfter = async (A, n0) => { const st = (await diag(A)).stages.slice(n0); return st.filter((x) => /^(cart_open|cart_attach|list_open|list_shown|cart_shown)$/.test(x)); };
      const clickEntry = (A) => A.page.evaluate(() => { const b = document.getElementById('restockOpenListBtn'); if (b) b.click(); else if (window.__eOn) window.__eOn.call(window.__eBtn); });
      const fx = async (A, tag, u, cart0) => { const v = await ui(A); return { q: v.qty[P.rs] || 0, q2: v.qty[P.rs2] || 0, rq: await regQty(u) }; };


      // ───────── ALR4：容器重用 ─────────
      const NEWTXT = '較新的提示（測試）';
      // 保留目前 #restockNotice 元素物件，不先移除，呼叫既有 _restockNotice() 顯示較新的提示
      const reuse = (A) => A.page.evaluate((t) => { const el0 = document.getElementById('restockNotice'); window.__el0 = el0; _restockNotice(t); const el1 = document.getElementById('restockNotice');
        return { same: !!el0 && el0 === el1, text: ((document.getElementById('restockNoticeText') || {}).textContent || '') }; }, NEWTXT);
      const newState = (A) => A.page.evaluate((t) => { const el = document.getElementById('restockNotice');
        return { kept: !!el && el === window.__el0 && el.isConnected, text: ((document.getElementById('restockNoticeText') || {}).textContent || ''), hasText: ((document.getElementById('restockNoticeText') || {}).textContent || '') === t, ctrl: !!(el && el.lastElementChild && el.lastElementChild.tagName === 'BUTTON') }; }, NEWTXT);
      // 較新提示的控制仍可正常操作：按它自己的 ✕ → 提示關閉
      const newCtrlWorks = (A) => A.page.evaluate(() => { const el = document.getElementById('restockNotice'); if (!el || el !== window.__el0) return false; el.lastElementChild.click(); return !document.getElementById('restockNotice'); });
      const oldView = (A, n = 1) => A.page.evaluate((n) => { for (let i = 0; i < n; i++) { if (window.__eOn) window.__eOn.call(window.__eBtn); } }, n);
      const oldX = (A, n = 1) => A.page.evaluate((n) => { for (let i = 0; i < n; i++) { if (window.__eXOn) window.__eXOn.call(window.__eX); } }, n);
      const snapAll = async (A, tag) => ({ c: await counters(A, tag), raw: await recRaw(A), keys: await snapKeys(A) });
      const sameSnap = (a, b) => b.raw === a.raw && b.keys === a.keys;
      const DGS = {};

      // ═══════════════ R：已重現情境（同一容器重用）═══════════════
      let ui_ = 1;
      for (const [tag, which, nst, label, desc] of [
        ['R1', 'view', 'shown', 'R', '同一容器重用（較新提示）＋較新紀錄 shown 後，觸發保留的舊「查看」'],
        ['R2', 'x', 'shown', 'R', '同一容器重用＋較新紀錄 shown 後，觸發保留的舊「✕」'],
        ['P1', 'both', 'pending', 'P', '同一容器重用＋較新紀錄 pending，分別觸發舊「查看」與舊「✕」'],
        ['P2', 'both', 'cancelled', 'P', '同一容器重用＋較新紀錄 cancelled，分別觸發舊「查看」與舊「✕」'],
        ['P3', 'both', null, 'P', '同一容器重用但開啟紀錄尚未改變，分別觸發舊「查看」與舊「✕」'],
        ['P4', 'burst', 'shown', 'P', '同一容器重用後，舊按鈕已脫離畫面：保留的處理器連續觸發、點脫離的按鈕']]) {
        await step(tag, 'C', async () => {
          const u = M[ui_++]; await reg(u, P.rs, 7);
          const { A, deferred } = await toDeferred({ tag, u, cart: { [P.rs]: 4 } });
          const r = await reuse(A);
          if (nst) await setRec(A, newerRec(tag, nst, tag, false));
          const s0 = await snapAll(A, tag);
          if (which === 'view' || which === 'both') await oldView(A);
          if (which === 'x' || which === 'both') await oldX(A);
          if (which === 'burst') { await oldView(A, 3); await oldX(A, 3); await A.page.evaluate(() => { if (window.__eBtn) { window.__eBtn.click(); window.__eBtn.click(); } if (window.__eX) window.__eX.click(); }); }
          const w = await watch(A, 3500); const st = await newState(A); const s1 = await snapAll(A, tag); const d = delta(s0.c, s1.c);
          const works = await newCtrlWorks(A);
          if (tag === 'R1') DGS.view = await lastDiag(A); if (tag === 'R2') DGS.x = await lastDiag(A);
          const f = await fx(A, tag, u);
          ok(deferred && r.same && r.text === NEWTXT && st.kept && st.hasText && st.ctrl && works && !w.ever.cart && !w.ever.list && sameSnap(s0, s1) && zero(d) && f.q === 4 && f.rq === 7,
            `${tag} [BR][DOM][ST][REQ][DB][EV] ${desc}：較新提示的元素、文字與控制完整保留且仍可操作；舊事件不開窗、紀錄與 open_key 逐位元組不變、attempt／開啟請求／DB 點擊／view_cart 增量 0、購物車與登記份數不變`, label,
            JSON.stringify({ deferred, reuse: r, st, works, ever: w.ever, recSame: s1.raw === s0.raw, keysSame: s1.keys === s0.keys, ...d, ...f }));
          await A.context.close();
        });
      }

      // ═══════════════ K1：上一輪的「先移除舊容器、再建立新容器」（保留）═══════════════
      await step('K1', 'C', async () => {
        const u = M[ui_++]; await reg(u, P.rs, 7);
        const { A, deferred } = await toDeferred({ tag: 'K1', u, cart: { [P.rs]: 4 } });
        await A.page.evaluate(() => { const b = document.getElementById('restockOpenListBtn'); b.closest('#restockNotice').remove(); _restockNotice('較新的提示（測試）'); });
        await setRec(A, newerRec('K1', 'shown', 'K1', false));
        await A.page.evaluate(() => { window.__eOn.call(window.__eBtn); }); await sleep(800);
        const still = await A.page.evaluate(() => ((document.getElementById('restockNoticeText') || {}).textContent || ''));
        const w = await watch(A, 2500);
        ok(deferred && /較新的提示/.test(still) && !w.ever.cart && !w.ever.list, 'K1 [BR][DOM] （ALR3 原案例）舊容器先移除、再建立新容器：舊入口失效時不移除較新的提示', 'C', JSON.stringify({ deferred, still, ever: w.ever }));
        await A.context.close();
      });

      // ═══════════════ C：合法控制組與已完成／會員變動／還原等待 ═══════════════
      for (const [tag, cart, want] of [['C1', { [P.rs]: 4 }, 'cart'], ['C2', {}, 'list']]) {
        await step(tag, 'C', async () => {
          const u = M[ui_++]; await reg(u, P.rs, 7);
          const { A, deferred } = await toDeferred({ tag, u, cart });
          const s0 = await snapAll(A, tag); const r0 = await rec(A);
          await A.page.evaluate(() => document.getElementById('restockOpenListBtn').click());
          const v = await land(A, 9000); await sleep(1200);
          await A.page.evaluate(() => { try { closeSheet('cartSheet'); } catch (e) {} }); await sleep(300);
          await oldView(A, 2); await oldX(A, 2); await sleep(1500);
          const s1 = await snapAll(A, tag); const d = delta(s0.c, s1.c); const r1 = await rec(A);
          const scrOk = want === 'cart' ? (v.cart && v.qty[P.rs] === 4) : (v.list && v.pinPid === P.rs && !v.cart);
          ok(deferred && scrOk && d.dTrack === 1 && d.dClicks === 1 && d.dAttempt === 0 && d.dVc === (want === 'cart' ? 1 : 0) && r1 && r0 && r1.a === r0.a && r1.st === 'shown',
            `${tag} [BR][ST][REQ][DB][EV] 合法「查看」：依最新購物車開${want === 'cart' ? '購物車（維持 4 份）' : '登記清單並置頂'}一次；之後保留的舊查看／✕ 不重開、不改紀錄`, 'C',
            JSON.stringify({ deferred, screen: scr(v), qty: v.qty[P.rs], pin: v.pinPid, ...d, st: r1 && r1.st, sameA: !!(r0 && r1 && r1.a === r0.a) }));
          await A.context.close();
        });
      }
      await step('C3', 'C', async () => {
        const u = M[ui_++]; await reg(u, P.rs, 7);
        const { A, deferred } = await toDeferred({ tag: 'C3', u, cart: { [P.rs]: 4 } });
        const s0 = await snapAll(A, 'C3');
        await A.page.evaluate(() => window.__eX.click()); await sleep(400);
        const gone = await A.page.evaluate(() => !document.getElementById('restockNotice')); const r1 = await rec(A); const raw1 = await recRaw(A);
        await oldView(A, 2); await oldX(A, 2); await fire(A, ['vh', 'ph1']); await sleep(300); await fire(A, ['vv', 'ps1']);
        const w = await watch(A, 3500); const s2 = await snapAll(A, 'C3'); const d = delta(s0.c, s2.c);
        ok(deferred && gone && r1 && r1.st === 'cancelled' && !w.ever.cart && !w.ever.list && zero(d) && s2.raw === raw1,
          'C3 [BR][DOM][ST][REQ][DB][EV] 合法「✕」：只取消本入口並移除自己的提示（紀錄 cancelled）；之後舊查看／✕、離頁再恢復都不復活、增量 0', 'C', JSON.stringify({ deferred, gone, st: r1 && r1.st, ever: w.ever, ...d }));
        await A.context.close();
      });
      for (const [tag, kind] of [['C4', 'done'], ['C5', 'member']]) {
        await step(tag, 'C', async () => {
          const ua = M[ui_++], ub = M[ui_++]; await reg(ua, P.rs, 7); await reg(ub, P.rs, 7);
          const { A, deferred } = await toDeferred({ tag, u: ua, cart: { [P.rs]: 4 } });
          if (kind === 'done') { await A.page.evaluate(() => document.getElementById('restockOpenListBtn').click()); await land(A, 9000); await sleep(1200); await A.page.evaluate(() => { try { closeSheet('cartSheet'); } catch (e) {} }); await sleep(300); }
          else await A.page.evaluate(([k, b]) => localStorage.setItem(k, b), [SKEY, sessVal(ub)]);
          await sleep(300);
          await A.page.evaluate((t) => { window.__el0 = document.getElementById('restockNotice'); _restockNotice(t); window.__el0 = document.getElementById('restockNotice'); }, NEWTXT);
          const s0 = await snapAll(A, tag);
          await oldView(A, 2); await oldX(A, 2);
          const w = await watch(A, 3500); const st = await newState(A); const s1 = await snapAll(A, tag); const d = delta(s0.c, s1.c);
          ok(deferred && st.kept && st.hasText && !w.ever.cart && !w.ever.list && sameSnap(s0, s1) && zero(d),
            `${tag} [BR][DOM][ST][REQ][DB][EV] 入口${kind === 'done' ? '已完成（開過一次）' : '延後後會員已變動（A→B）'}，容器被較新提示重用：舊查看／✕ 不改寫狀態、較新提示保留、增量 0`, 'C', JSON.stringify({ deferred, st, ever: w.ever, recSame: s1.raw === s0.raw, ...d }));
          await A.context.close();
        });
      }
      await step('C6', 'C', async () => {
        const u = M[ui_++]; await reg(u, P.rs, 7);
        const { A, deferred } = await toDeferred({ tag: 'C6', u, cart: { [P.rs]: 4 } });
        const s0 = await snapAll(A, 'C6');
        await restore(A, true); await A.page.evaluate(() => document.getElementById('restockOpenListBtn').click()); await sleep(600);
        await setRec(A, newerRec('C6', 'shown', 'C6', false)); const raw0 = await recRaw(A); await sleep(300); await restore(A, false);
        const w = await watch(A, 4000); const s1 = await snapAll(A, 'C6'); const d = delta(s0.c, s1.c);
        ok(deferred && !w.ever.cart && !w.ever.list && s1.raw === raw0 && zero(d), 'C6 [BR][ST][REQ][DB][EV] （ALR3 保留）還原等待中被取代：開窗前停止、紀錄不變、增量 0', 'C', JSON.stringify({ deferred, ever: w.ever, ...d }));
        await A.context.close();
      });

      // ═══════════════ N：同一類型的其他提示（無法確認／初始化失敗）容器重用 ═══════════════
      await step('N1', 'C', async () => {
        const u = M[ui_++]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'N1', u, cart: cartVal({ [P.rs]: 4 }) });
        const c = code('N1'), stv = 'stN1x';
        await setRec(A, { k: keyOf(P.rs, RT.N1), at: RealDate.now() + OFF - 60000, st: 'shown', a: 'legacyattempt0000000000000000001', cb: v2Of(c + 'OTHER', stv) });
        await A.page.evaluate(() => sessionStorage.setItem('__dg_mode', 'hold'));
        await goRestock(A, CBOUT('N1', c, stv));
        const pr = await until(async () => (await ui(A)).retry, 9000);
        await A.page.evaluate(() => { const b = document.getElementById('restockRetryOpenBtn'); window.__eBtn = b; window.__eOn = b && b.onclick; const x = b && b.parentNode.lastElementChild; window.__eX = x; window.__eXOn = x && x.onclick; });
        const r = await reuse(A); await setRec(A, newerRec('N1', 'shown', 'N1', false));
        const s0 = await snapAll(A, 'N1');
        await oldView(A, 2); await oldX(A, 2); await A.page.evaluate(() => window.__dgRelease && window.__dgRelease());
        const w = await watch(A, 4000); const st = await newState(A); const s1 = await snapAll(A, 'N1'); const d = delta(s0.c, s1.c);
        ok(!!pr && r.same && st.kept && st.hasText && !w.ever.cart && !w.ever.list && sameSnap(s0, s1) && zero(d),
          'N1 [BR][DOM][ST][REQ][DB][EV] 「無法確認／重新開啟」提示的容器被重用：舊「重新開啟」／✕、晚到摘要都不刪較新提示、不開窗、紀錄不變、增量 0', 'C', JSON.stringify({ prompt: !!pr, reuse: r, st, ever: w.ever, recSame: s1.raw === s0.raw, ...d }));
        await A.context.close();
      });
      await step('N2', 'C', async () => {
        const u = M[ui_++]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'N2', u, cart: cartVal({ [P.rs]: 4 }), gebiThrow: true });
        await A.page.evaluate(() => sessionStorage.setItem('__gebi_throw', '1'));
        await goRestock(A, OUTER('N2'));
        const has = await until(async () => A.page.evaluate(() => !!document.getElementById('restockErrRetryBtn')), 6000);
        await A.page.evaluate(() => { const b = document.getElementById('restockErrRetryBtn'); window.__eBtn = b; window.__eOn = b && b.onclick; const x = b && b.parentNode.lastElementChild; window.__eX = x; window.__eXOn = x && x.onclick; });
        const r = await reuse(A); const s0 = await snapAll(A, 'N2'); const rr0 = await rec(A);
        await oldView(A, 2); await oldX(A, 2);
        const w = await watch(A, 3500); const st = await newState(A); const s1 = await snapAll(A, 'N2'); const d = delta(s0.c, s1.c);
        ok(!!has && r.same && st.kept && st.hasText && !w.ever.cart && !w.ever.list && sameSnap(s0, s1) && zero(d),
          'N2 [BR][DOM][ST][REQ][DB][EV] 「補貨通知暫時無法開啟」提示的容器被重用：舊「重新開啟」／✕ 不刪較新提示、不承接、不開窗、紀錄不變、增量 0', 'C', JSON.stringify({ has: !!has, reuse: r, st, ever: w.ever, recSame: s1.raw === s0.raw, rec: rr0 && rr0.st, ...d }));
        await A.context.close();
      });

      // ═══════════════ 版本檢查（不是業務缺口）、診斷 ═══════════════
      await step('VER', 'C', async () => {
        const expectVer = process.env.R600_EXPECT_VER || '';
        const v = (d) => (d && d.ver) || '';
        ok(!!expectVer && v(DGS.view) === expectVer && v(DGS.x) === expectVer, 'VER [DG] 版本檢查：診斷版本為 ' + (expectVer || '（未指定）'), 'V', JSON.stringify({ expectVer, view: v(DGS.view), x: v(DGS.x) }));
      });
      await step('DG', 'C', async () => {
        const st = (d) => ((d && d.stages) || []);
        ok(st(DGS.view).includes('notice_stale_entry_view') && st(DGS.x).includes('notice_stale_entry_dismiss') && !st(DGS.view).some((x) => /^(cart_open|list_open)$/.test(x)),
          'DG [DG] 舊控制的事件留下 notice_stale_* 診斷，且沒有任何開窗', 'C', JSON.stringify({ view: st(DGS.view).slice(-5), x: st(DGS.x).slice(-5) }));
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
  if (process.env.R600_RESULT_FILE) fs.writeFileSync(process.env.R600_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R600_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
