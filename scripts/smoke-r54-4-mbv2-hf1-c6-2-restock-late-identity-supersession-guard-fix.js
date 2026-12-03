#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-late-identity-supersession-guard-fix.js
// R54.4／MBV2-HF1-C6.2「晚到回呼識別與被取代操作保護」（ALR2）—— 新驗收（含基準重現）
// 同一份腳本、同一組業務斷言：先跑未修改基準（RESTOCK_ANDROID_LIFECYCLE_RESUME_FIX，ALR1），再跑候選版。
// 分類標籤：[R] 審核已重現情境；[P] 本輪新增的延伸保護；[C] 控制組／既有保護。N／G 由基準實測結果決定（見報告）。
// 測試層級：[BR] 本機 Chrome（Playwright）實際載入通知網址；[ST] 讀瀏覽器 sessionStorage（較新紀錄逐位元組比對、open_key 紀錄）；
//           [REQ] 瀏覽器實際送出的 /api/product-demand/track/open 請求數（不等於資料庫寫入次數）；[DB] 測試資料庫 restock_notify_clicks；[DG] 診斷。
// 受控邊界（只控制這些）：
//   - 「同一分頁較新的文件／通知」：以受控儲存邊界直接寫入較新的開啟紀錄（sessionStorage）。不是兩個真實 LINE 文件的驗收。
//   - 生命週期事件（pagehide／pageshow／visibilitychange）以事件模擬派送；頁面可見狀態以覆寫 document.visibilityState 表示。
//   - Web Crypto 原生摘要（hold／放行）；商品對照、本人清單 API 以路由暫停後放行；LINE SDK 替身（不導向）。
//   - C1／C2：document.getElementById('restockNotice') 第一次呼叫拋出 TypeError（DOM 邊界）。
//   不替換存續、歸屬、初始化、分流、取消、開啟紀錄等待測函式。
// 未做真機 LINE／Android／iPhone；不呼叫真實 LINE／LINE Pay／Sandbox。
// 環境變數：R598_STEP、R598_RESULT_FILE、R598_EXPECT_VER（候選版診斷版本標記）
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
const STEP_RE = process.env.R598_STEP ? new RegExp(process.env.R598_STEP) : null;
async function step(name, cls, fn) { if (STEP_RE && !STEP_RE.test(name)) return; try { await fn(); } catch (e) { H.assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); } }
const LIB = path.join(__dirname, 'lib');
const CLOCK = path.join(LIB, 'c4-test-clock.js');
const D0 = H.tmpDir('r598-lp');
const LP = { ctrl: path.join(D0, 'ctrl.json'), state: path.join(D0, 'state.json'), log: path.join(D0, 'calls.jsonl'), real: path.join(D0, 'real.txt'), unexpected: path.join(D0, 'unexpected.txt') };
fs.writeFileSync(LP.ctrl, '{}'); fs.writeFileSync(LP.state, JSON.stringify({ tx: {} })); fs.writeFileSync(LP.log, ''); fs.writeFileSync(LP.real, ''); fs.writeFileSync(LP.unexpected, '');
const MSPATH = path.join(H.ROOT, 'utils', 'lineMemberSession.js');
const SESS = new Map();
const S = (u) => { if (!SESS.has(u)) SESS.set(u, execFileSync(process.execPath, ['-r', CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString()); return SESS.get(u); };

// LINE SDK 替身：不導向；__sdk_hold=1 時 liff.init() 暫停到 window.__sdkRelease()
const SDK = `(function(){
  var cfg=window.__R598_LIFF||{};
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
const TAGS = ['A1','A2','A3','A4','A5','A6','A7','A8','A9','A10','B1','B2','B3','C1','C2','D1','D2','D3','X1','X2','V1','V2','V3','V4','V5','U1','U2','M1','M2','M3','Z9'];
const RT = Object.fromEntries(TAGS.map((t) => [t, ('r598Track' + t + 'x0000000000000').slice(0, 22)]));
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
  const C = await C45.boot('r598', { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout' }, seed, env: envFor() });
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
  const M = {}; for (let i = 1; i <= 80; i++) M[i] = U(800 + i);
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
      await context.addInitScript(([skey, sess, ckey, cartv]) => { window.__C54_POLL_MS = 600000; try { if (!localStorage.getItem('__r598seed')) { localStorage.setItem('__r598seed', '1'); if (sess) localStorage.setItem(skey, sess); if (cartv) localStorage.setItem(ckey, cartv); } } catch (e) {} }, [SKEY, opts.u ? sessVal(opts.u) : '', CKEY, opts.cart || '']);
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
      const urlOf = (form, tag, c, s) => form === 'outer' ? CBOUT(tag, c, s) : CBST(tag, c, s);
      const hex32 = (n) => nodeCrypto.createHash('sha256').update('newer' + n).digest('hex').slice(0, 32);
      const newerRec = (tag, st, n, diffKey) => ({ k: diffKey ? keyOf(P.rs, RT.Z9) : keyOf(P.rs, RT[tag]), at: RealDate.now() + OFF, st, a: ('newer' + n + 'attempt00000000000000000000000').slice(0, 32), cf: 'f2:' + hex32(n) });
      const setRec = (A, v) => A.page.evaluate(([k, v]) => sessionStorage.setItem(k, v), [OKEY, typeof v === 'string' ? v : JSON.stringify(v)]);
      const recRaw = (A) => A.page.evaluate((k) => sessionStorage.getItem(k), OKEY);
      const snapKeys = (A) => A.page.evaluate((k) => { const o = {}; for (let i = 0; i < sessionStorage.length; i++) { const x = sessionStorage.key(i); if (x === k || x.indexOf('restock_open_') === 0) o[x] = sessionStorage.getItem(x); } return JSON.stringify(Object.keys(o).sort().map((x) => [x, o[x]])); }, OKEY);
      const regQty = async (u) => { const r = await dbq('SELECT desired_qty FROM product_demand_requests WHERE store_id=? AND line_user_id=? AND product_id=? ORDER BY id DESC', [STORE, u, P.rs]); return r.length ? Number(r[0].desired_qty) : null; };
      const cartQty = async (A) => (await ui(A)).qty[P.rs] || 0;
      // 上一版（只有 v2:）開啟紀錄：預設為「不同」回呼的 v2，因此沒有被取代時，晚到摘要確認「不同回呼」＝新的點擊（會開啟）
      const seedLegacy = (A, tag, cbV2) => setRec(A, { k: keyOf(P.rs, RT[tag]), at: RealDate.now() + OFF - 60000, st: 'shown', a: 'legacyattempt0000000000000000001', cb: cbV2 });
      const DG = {};
      const lastDiag = async (A) => { const h = await diagHist(A); return h.filter((x) => x.role === 'page').slice(-1)[0] || {}; };
      // 進入「無法確認／重新開啟」：上一版 v2 紀錄＋原生摘要暫停
      async function toUnknown(opts) {
        const { tag, form, u, cart } = opts;
        const A = await openPage({ tag, u, cart: cartVal(cart || {}), gebiThrow: !!opts.gebiThrow });
        const c = code(tag), stv = 'st' + tag + 'x';
        await seedLegacy(A, tag, v2Of(c + 'OTHER', stv));
        await A.page.evaluate(() => sessionStorage.setItem('__dg_mode', 'hold'));
        await goRestock(A, urlOf(form, tag, c, stv));
        const pr = await until(async () => (await ui(A)).retry, 9000);
        return { A, prompt: !!pr, c, stv };
      }
      const counters = async (A, tag) => ({ track: A.st.track.length, clicks: (await clicksRt(RT[tag])).length, vc: evN(A, 'view_cart') });
      const anew = async (A) => cnt((await diag(A)).stages, /^attempt_new$/);

      // ═══════════════ A：已重現情境與延伸（舊通知在「無法確認」等待中被較新的開啟紀錄取代）═══════════════
      const SUP = [
        ['A1', 'outer', 'shown', false, 'hidden', 'R', '已重現情境（外層）：較新紀錄 shown、相同 key、不同 attempt／回呼識別；摘要在恢復前完成'],
        ['A2', 'state', 'shown', false, 'hidden', 'R', '同上（liff.state 回呼入口）'],
        ['A3', 'outer', 'pending', false, 'hidden', 'P', '新增保護（外層）：較新紀錄為 pending'],
        ['A4', 'outer', 'cancelled', false, 'hidden', 'P', '新增保護（外層）：較新紀錄為 cancelled'],
        ['A5', 'state', 'pending', false, 'hidden', 'P', '新增保護（liff.state）：較新紀錄為 pending'],
        ['A6', 'state', 'cancelled', false, 'hidden', 'P', '新增保護（liff.state）：較新紀錄為 cancelled'],
        ['A7', 'outer', 'shown', true, 'hidden', 'P', '新增保護（外層）：較新的是「不同通知 key」'],
        ['A8', 'state', 'shown', true, 'hidden', 'P', '新增保護（liff.state）：較新的是「不同通知 key」'],
        ['A9', 'outer', 'shown', false, 'after', 'P', '新增保護（外層）：摘要在恢復後才完成'],
        ['A10', 'state', 'shown', false, 'after', 'P', '新增保護（liff.state）：摘要在恢復後才完成'],
      ];
      let ui_ = 1;
      for (const [tag, form, nst, diffKey, when, cls, desc] of SUP) {
        await step(tag, 'C', async () => {
          const u = M[ui_++]; await reg(u, P.rs, 7);
          const { A, prompt } = await toUnknown({ tag, form, u, cart: { [P.rs]: 4 } });
          const a0 = await anew(A);
          await fire(A, ['vh', 'ph0']);
          const nr = newerRec(tag, nst, tag, diffKey); await setRec(A, nr);
          const raw0 = await recRaw(A); const keys0 = await snapKeys(A); const c0 = await counters(A, tag);
          if (when === 'hidden') { await A.page.evaluate(() => window.__dgRelease && window.__dgRelease()); await sleep(1500); }
          await fire(A, ['vv', 'ps1']);
          if (when === 'after') { await sleep(400); await A.page.evaluate(() => window.__dgRelease && window.__dgRelease()); }
          const w = await watch(A, 6000); const c1 = await counters(A, tag);
          const raw1 = await recRaw(A); const keys1 = await snapKeys(A); const a1 = await anew(A);
          const q = await cartQty(A); const rq = await regQty(u);
          if (tag === 'A1') DG.late = await lastDiag(A);
          ok(prompt && !w.ever.cart && !w.ever.list && raw1 === raw0 && keys1 === keys0 && c1.track === c0.track && c1.clicks === c0.clicks && c1.vc === c0.vc && a1 === a0 && q === 4 && rq === 7,
            `${tag} [BR][ST][REQ][DB] ${desc}：舊通知不開畫面、不建 attempt、較新紀錄與 open_key 逐位元組不變、開啟請求／DB 點擊／view_cart 增量 0、購物車 4 份與登記 7 份不變`, cls,
            JSON.stringify({ prompt, ever: w.ever, recSame: raw1 === raw0, keysSame: keys1 === keys0, dTrack: c1.track - c0.track, dClicks: c1.clicks - c0.clicks, dVc: c1.vc - c0.vc, dAttempt: a1 - a0, q, rq, last: (await diag(A)).stages.slice(-8) }));
          await A.context.close();
        });
      }

      // ═══════════════ B：舊「重新開啟」入口 ═══════════════
      for (const [tag, form, mode, desc] of [['B1', 'outer', 'click', '被取代後（恢復同時）立即點舊按鈕'], ['B2', 'state', 'double', '被取代後連點舊按鈕'], ['B3', 'outer', 'retained', '被取代、提示已移除後呼叫保留的舊事件處理器（含已脫離畫面的按鈕）']]) {
        await step(tag, 'C', async () => {
          const u = M[ui_++]; await reg(u, P.rs, 7);
          const { A, prompt } = await toUnknown({ tag, form, u, cart: { [P.rs]: 4 } });
          await A.page.evaluate(() => { const b = document.getElementById('restockRetryOpenBtn'); window.__oldBtn = b; window.__oldRetry = b && b.onclick; });
          const a0 = await anew(A);
          await fire(A, ['vh', 'ph0']);
          const nr = newerRec(tag, 'shown', tag, false);
          const c0 = await counters(A, tag);
          let raw0, keys0;
          if (mode === 'click') {
            // 同一個工作階段內：較新的文件寫入紀錄 → 恢復可見與 pageshow → 立即點舊按鈕（晚到摘要迴圈來不及先檢查）
            [raw0, keys0] = await A.page.evaluate(([k, v]) => { sessionStorage.setItem(k, v); const raw = sessionStorage.getItem(k); const o = {}; for (let i = 0; i < sessionStorage.length; i++) { const x = sessionStorage.key(i); if (x === k || x.indexOf('restock_open_') === 0) o[x] = sessionStorage.getItem(x); } const ks = JSON.stringify(Object.keys(o).sort().map((x) => [x, o[x]]));
              window.__visHidden = false; document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); const b = document.getElementById('restockRetryOpenBtn'); if (b) b.click(); return [raw, ks]; }, [OKEY, JSON.stringify(nr)]);
          } else {
            await setRec(A, nr); raw0 = await recRaw(A); keys0 = await snapKeys(A);
            await fire(A, ['vv', 'ps1']); await sleep(1200);
            if (mode === 'double') await A.page.evaluate(() => { const b = document.getElementById('restockRetryOpenBtn'); if (b) { b.click(); b.click(); } if (window.__oldRetry) { window.__oldRetry.call(window.__oldBtn); window.__oldRetry.call(window.__oldBtn); } });
            else await A.page.evaluate(() => { if (window.__oldRetry) window.__oldRetry.call(window.__oldBtn); if (window.__oldBtn) { window.__oldBtn.disabled = false; window.__oldBtn.click(); } });
          }
          await sleep(500); await A.page.evaluate(() => window.__dgRelease && window.__dgRelease());
          const w = await watch(A, 5500); const c1 = await counters(A, tag);
          const raw1 = await recRaw(A); const keys1 = await snapKeys(A); const a1 = await anew(A); const v = await ui(A);
          if (tag === 'B1') DG.retry = await lastDiag(A);
          ok(prompt && !w.ever.cart && !w.ever.list && !v.retry && raw1 === raw0 && keys1 === keys0 && c1.track === c0.track && c1.clicks === c0.clicks && a1 === a0 && v.qty[P.rs] === 4,
            `${tag} [BR][ST][REQ][DB] (${form === 'outer' ? '外層' : 'liff.state'}) ${desc}：無效（不開畫面、不建 attempt、紀錄與 open_key 不變、請求／點擊增量 0），舊提示已移除`, 'C',
            JSON.stringify({ prompt, ever: w.ever, retryLeft: v.retry, recSame: raw1 === raw0, keysSame: keys1 === keys0, dTrack: c1.track - c0.track, dClicks: c1.clicks - c0.clicks, dAttempt: a1 - a0 }));
          await A.context.close();
        });
      }

      // ═══════════════ C：初始化失敗的重試 ═══════════════
      await step('C1', 'C', async () => {
        const u = M[ui_++]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'C1', u, cart: cartVal({}), gebiThrow: true });
        await A.page.evaluate(() => sessionStorage.setItem('__gebi_throw', '1'));
        await goRestock(A, OUTER('C1'));
        const has = await until(async () => A.page.evaluate(() => !!document.getElementById('restockErrRetryBtn')), 6000);
        await fire(A, ['vh', 'ph0']); await sleep(300); await fire(A, ['vv', 'ps1']);
        const r0 = await rec(A);
        if (has) await A.page.evaluate(() => { const b = document.getElementById('restockErrRetryBtn'); b.click(); b.click(); });
        const v = await land(A, 10000); await sleep(1500); const r1 = await rec(A); const c1 = await counters(A, 'C1');
        ok(!!has && v.list && v.pinPid === P.rs && r0 && r1 && r1.a === r0.a && r1.st === 'shown' && (await anew(A)) === 1 && c1.clicks === 1 && c1.track === 1,
          'C1 [BR][ST][REQ][DB] 有效控制組：初始化例外後經過 pagehide→pageshow，按「重新開啟」（連按）承接原 attempt 開清單，只建 1 個 attempt、請求 1 次、點擊 1 次', 'C',
          JSON.stringify({ has: !!has, screen: scr(v), sameA: !!(r0 && r1 && r1.a === r0.a), st: r1 && r1.st, ...c1 }));
        await A.context.close();
      });
      await step('C2', 'C', async () => {
        const u = M[ui_++]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'C2', u, cart: cartVal({ [P.rs]: 4 }), gebiThrow: true });
        await A.page.evaluate(() => sessionStorage.setItem('__gebi_throw', '1'));
        await goRestock(A, OUTER('C2'));
        const has = await until(async () => A.page.evaluate(() => !!document.getElementById('restockErrRetryBtn')), 6000);
        await A.page.evaluate(() => { const b = document.getElementById('restockErrRetryBtn'); window.__oldBtn = b; window.__oldRetry = b && b.onclick; });
        const a0 = await anew(A);
        await fire(A, ['vh', 'ph0']);
        const nr = newerRec('C2', 'shown', 'C2', false); nr.cf = '-'; await setRec(A, nr);
        const raw0 = await recRaw(A); const keys0 = await snapKeys(A); const c0 = await counters(A, 'C2');
        await fire(A, ['vv', 'ps1']); await sleep(400);
        await A.page.evaluate(() => { const b = document.getElementById('restockErrRetryBtn'); if (b) { b.click(); b.click(); } else if (window.__oldRetry) window.__oldRetry.call(window.__oldBtn); });
        const w = await watch(A, 5000); const c1 = await counters(A, 'C2'); const raw1 = await recRaw(A); const keys1 = await snapKeys(A); const a1 = await anew(A);
        DG.err = await lastDiag(A);
        ok(!!has && !w.ever.cart && !w.ever.list && raw1 === raw0 && keys1 === keys0 && a1 === a0 && c1.track === c0.track && c1.clicks === c0.clicks,
          'C2 [BR][ST][REQ][DB] 初始化例外後，同一分頁較新的通知已寫入新 attempt：按舊「重新開啟」不承接、不新建、不偷用新 attempt，不開畫面、紀錄不變、增量 0', 'C',
          JSON.stringify({ has: !!has, ever: w.ever, recSame: raw1 === raw0, keysSame: keys1 === keys0, dAttempt: a1 - a0, dTrack: c1.track - c0.track, dClicks: c1.clicks - c0.clicks, last: (await diag(A)).stages.slice(-6) }));
        await A.context.close();
      });

      // ═══════════════ D：主流程檢查點（較新紀錄 shown／cancelled）═══════════════
      for (const [tag, form, nst, order, desc] of [['D1', 'outer', 'shown', 'before', '外層一般開啟：恢復時尚未到檢查點（商品對照仍在等待）'], ['D2', 'outer', 'shown', 'at', '外層一般開啟：已在檢查點暫停後才被取代'], ['D3', 'state', 'cancelled', 'before', 'liff.state 新開啟：較新紀錄 cancelled']]) {
        await step(tag, 'C', async () => {
          const u = M[ui_++]; await reg(u, P.rs, 7);
          const A = await openPage({ tag, u, cart: cartVal({ [P.rs]: 4 }) });
          holdRef(A);
          await goRestock(A, form === 'outer' ? OUTER(tag) : CBST(tag, code(tag), 'st' + tag)); await waitStage(A, /^wait_ref$/);
          await fire(A, ['vh', 'ph1']);
          if (order === 'at') { await release(A, true); await sleep(600); }
          const nr = newerRec(tag, nst, tag, false); await setRec(A, nr);
          const raw0 = await recRaw(A); const keys0 = await snapKeys(A); const c0 = await counters(A, tag);
          await fire(A, ['vv', 'ps1']); if (order === 'before') await release(A, true);
          const w = await watch(A, 5500); const c1 = await counters(A, tag); const raw1 = await recRaw(A); const keys1 = await snapKeys(A);
          if (tag === 'D1') DG.main = await lastDiag(A);
          ok(!w.ever.cart && !w.ever.list && raw1 === raw0 && keys1 === keys0 && c1.track === c0.track && c1.clicks === c0.clicks,
            `${tag} [BR][ST][REQ][DB] ${desc}：舊操作不開、較新紀錄（${nst}）不變、增量 0`, 'C', JSON.stringify({ ever: w.ever, recSame: raw1 === raw0, keysSame: keys1 === keys0, dTrack: c1.track - c0.track, dClicks: c1.clicks - c0.clicks }));
          await A.context.close();
        });
      }

      // ═══════════════ X：已決定開啟之後的寫入（延伸，新增保護）═══════════════
      await step('X1', 'C', async () => {
        const u = M[ui_++]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'X1', u, cart: cartVal({}) });
        A.st.hold = (rq) => /product-demand\/mine(\?|$)/.test(rq.url());
        await goRestock(A, OUTER('X1')); await waitStage(A, /^list_open$/, 15000);
        await fire(A, ['vh', 'ph1']);
        const nr = newerRec('X1', 'shown', 'X1', false); await setRec(A, nr);
        const raw0 = await recRaw(A); const keys0 = await snapKeys(A); const c0 = await counters(A, 'X1');
        const heldN = A.st.held.length; await fire(A, ['vv', 'ps1']); await release(A, true);
        await sleep(4000); const c1 = await counters(A, 'X1'); const raw1 = await recRaw(A); const keys1 = await snapKeys(A);
        ok(raw1 === raw0 && keys1 === keys0 && c1.track === c0.track && c1.clicks === c0.clicks,
          'X1 [BR][ST][REQ][DB] 清單已開啟、本人資料仍在載入時被較新紀錄取代：資料到達後不寫 shown、不送開啟請求、不計數', 'C', JSON.stringify({ shownOnScreen: (await ui(A)).list, rows: (await ui(A)).rows, held: heldN, recSame: raw1 === raw0, keysSame: keys1 === keys0, dTrack: c1.track - c0.track, dClicks: c1.clicks - c0.clicks, last: (await diag(A)).stages.slice(-6) }));
        await A.context.close();
      });
      await step('X2', 'C', async () => {
        const u = M[ui_++]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'X2', u, cart: cartVal({ [P.rs]: 4 }) });
        holdRef(A); await goRestock(A, OUTER('X2')); await waitStage(A, /^wait_ref$/);
        await fire(A, ['vh', 'ph1']);
        const nr = newerRec('X2', 'shown', 'X2', false); await setRec(A, nr);
        const raw0 = await recRaw(A); const c0 = await counters(A, 'X2');
        await fire(A, ['vv', 'ps1']);
        await A.page.evaluate(() => document.getElementById('myDemandsBtn').click()); await sleep(800); await closeList(A);
        await release(A, true);
        const w = await watch(A, 4500); const c1 = await counters(A, 'X2'); const raw1 = await recRaw(A);
        ok(raw1 === raw0 && !w.ever.cart && c1.track === c0.track && c1.clicks === c0.clicks,
          'X2 [BR][ST][REQ][DB] 被取代後顧客自行開關清單：舊操作的取消紀錄不覆寫較新紀錄、不自動開啟、增量 0', 'C', JSON.stringify({ recSame: raw1 === raw0, ever: w.ever, dTrack: c1.track - c0.track, dClicks: c1.clicks - c0.clicks }));
        await A.context.close();
      });

      // ═══════════════ V：有效控制組（沒有較新操作）═══════════════
      for (const [tag, form, start, change, when, want, desc] of [
        ['V1', 'outer', { [P.rs]: 4 }, null, 'hidden', 'cart', '外層：摘要在恢復前完成（確認為不同回呼）'],
        ['V2', 'state', {}, null, 'after', 'list', 'liff.state：摘要在恢復後完成'],
        ['V3', 'outer', {}, 'add', 'hidden', 'cart', '外層：等待中加入 4 份'],
        ['V4', 'state', { [P.rs]: 4 }, 'remove', 'hidden', 'list', 'liff.state：等待中移除通知商品']]) {
        await step(tag, 'C', async () => {
          const u = M[ui_++]; await reg(u, P.rs, 7);
          const { A, prompt } = await toUnknown({ tag, form, u, cart: start });
          await fire(A, ['vh', 'ph0']);
          if (change === 'add') await addCart(A, 4); else if (change === 'remove') await A.page.evaluate((id) => chgQty(id, -4), P.rs);
          if (when === 'hidden') { await A.page.evaluate(() => window.__dgRelease && window.__dgRelease()); await sleep(1200); }
          await fire(A, ['vv', 'ps1']);
          if (when === 'after') { await sleep(400); await A.page.evaluate(() => window.__dgRelease && window.__dgRelease()); }
          const v = await land(A, 10000); await sleep(1500); const w = await watch(A, 1500); const c1 = await counters(A, tag); const r = await rec(A);
          const pass = want === 'cart' ? (v.cart && v.qty[P.rs] === 4) : (v.list && v.pinPid === P.rs && !v.qty[P.rs]);
          ok(prompt && pass && c1.clicks === 1 && c1.track === 1 && (await anew(A)) === 1 && r && r.st === 'shown' && (await regQty(u)) === 7,
            `${tag} [BR][ST][REQ][DB] 有效控制組：${desc} → 恢復後依最新購物車開${want === 'cart' ? '購物車（4 份）' : '清單並置頂'}，只建 1 個 attempt、請求 1 次、點擊 1 次`, 'C',
            JSON.stringify({ prompt, screen: scr(v), qty: v.qty[P.rs], ...c1, st: r && r.st }));
          await A.context.close();
        });
      }
      await step('V5', 'C', async () => {
        const u = M[ui_++]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'V5', u, cart: cartVal({ [P.rs]: 4 }) });
        holdRef(A); await goRestock(A, OUTER('V5')); await waitStage(A, /^wait_ref$/);
        await fire(A, ['vh', 'ph1']); await release(A, true); await sleep(500); await fire(A, ['vv', 'ps1']);
        const v = await land(A, 10000); await sleep(1500); const c1 = await counters(A, 'V5');
        ok(v.cart && v.qty[P.rs] === 4 && c1.clicks === 1 && c1.track === 1 && (await anew(A)) === 1, 'V5 [BR][REQ][DB] 有效控制組（主流程）：暫停後恢復開購物車 1 次', 'C', JSON.stringify({ screen: scr(v), ...c1 }));
        await A.context.close();
      });

      // ═══════════════ U：顧客取消；M：會員變動 ═══════════════
      for (const [tag, form, how] of [['U1', 'outer', 'dismiss'], ['U2', 'state', 'manual']]) {
        await step(tag, 'C', async () => {
          const u = M[ui_++]; await reg(u, P.rs, 7);
          const { A, prompt } = await toUnknown({ tag, form, u, cart: { [P.rs]: 4 } });
          if (how === 'dismiss') await A.page.evaluate(() => { const el = document.getElementById('restockNotice'); if (el && el.lastElementChild) el.lastElementChild.click(); });
          else { await A.page.evaluate(() => document.getElementById('myDemandsBtn').click()); await sleep(800); await closeList(A); }
          await fire(A, ['vh', 'ph0']); await A.page.evaluate(() => window.__dgRelease && window.__dgRelease()); await sleep(800); await fire(A, ['vv', 'ps1']);
          const w = await watch(A, 5000); const c1 = await counters(A, tag);
          ok(prompt && !w.ever.cart && !w.ever.list && c1.clicks === 0 && c1.track === 0, `${tag} [BR][REQ][DB] (${form === 'outer' ? '外層' : 'liff.state'}) 顧客${how === 'dismiss' ? '按 ✕ 關閉提示' : '自行開關清單'}後，晚到摘要與恢復不重開、增量 0`, 'C', JSON.stringify({ prompt, ever: w.ever, ...c1 }));
          await A.context.close();
        });
      }
      for (const [tag, kind] of [['M1', 'AB'], ['M2', 'logout'], ['M3', 'ABA']]) {
        await step(tag, 'C', async () => {
          const ua = M[ui_++], ub = M[ui_++]; await reg(ua, P.rs, 7); await reg(ub, P.rs, 7);
          const { A, prompt } = await toUnknown({ tag, form: tag === 'M2' ? 'state' : 'outer', u: ua, cart: { [P.rs]: 4 } });
          await fire(A, ['vh', 'ph1']);
          await A.page.evaluate(([k, kind, a, b]) => { if (kind === 'AB') localStorage.setItem(k, b); else if (kind === 'logout') localStorage.removeItem(k); else { localStorage.setItem(k, b); localStorage.setItem(k, a); } }, [SKEY, kind, sessVal(ua), sessVal(ub)]);
          await A.page.evaluate(() => window.__dgRelease && window.__dgRelease()); await sleep(600); await fire(A, ['vv', 'ps1']);
          const w = await watch(A, 5000); const all = (await clicksRt(RT[tag])).length;
          ok(prompt && !w.ever.cart && !w.ever.list && all === 0 && A.st.track.length === 0, `${tag} [BR][REQ][DB] 「無法確認」等待中${{ AB: '換會員 A→B', logout: '登出', ABA: '快速 A→B→A' }[kind]}，晚到摘要與恢復後不復活、增量 0`, 'C', JSON.stringify({ prompt, ever: w.ever, all, track: A.st.track.length }));
          await A.context.close();
        });
      }

      // ═══════════════ DG：診斷 ═══════════════
      await step('DG', 'C', async () => {
        const expectVer = process.env.R598_EXPECT_VER || '';
        const s = (d) => ({ ver: d && d.ver || '', stop: d && d.stop || '', st: ((d && d.stages) || []).filter((x) => /superseded|stop_/.test(x)) });
        const dl = s(DG.late), dr = s(DG.retry), de = s(DG.err), dm = s(DG.main);
        const all = JSON.stringify([DG.late, DG.retry, DG.err, DG.main]);
        const leak = CODES.filter((x) => all.includes(x));
        ok(expectVer && [dl, dr, de, dm].every((x) => x.ver === expectVer && x.stop === 'superseded') && dl.st.includes('superseded_late') && dr.st.includes('superseded_retry') && de.st.includes('superseded_err_retry') && dm.st.includes('superseded_main') && leak.length === 0,
          'DG [DG] 診斷版本 ALR2；停止原因「superseded」可區分主流程／晚到摘要／重新開啟／初始化重試；不含授權碼', 'C', JSON.stringify({ expectVer, late: dl, retry: dr, err: de, main: dm, leak }));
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
  if (process.env.R598_RESULT_FILE) fs.writeFileSync(process.env.R598_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R598_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
