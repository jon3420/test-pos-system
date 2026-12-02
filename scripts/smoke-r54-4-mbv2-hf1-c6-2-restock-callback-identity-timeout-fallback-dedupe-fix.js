#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-callback-identity-timeout-fallback-dedupe-fix.js
// R54.4／MBV2-HF1-C6.2「補貨通知回呼識別逾時與備援摘要去重補修」—— 新驗收（含基準重現）
// 同一份腳本、同一組業務斷言：先跑未修改基準（RESTOCK_NOTICE_CART_ROUTING_REOPEN_FIX），再跑候選版。
// 分類：N＝本輪缺口（以基準實測結果為準）；G＝既有行為保護（兩版都應通過）。
// 測試層級：[BR] 本機 Chrome（Playwright）實際載入、點擊購物車✕、提示按鈕、頁首按鈕；[DB] 直接讀測試資料庫（通知開啟紀錄、登記）；
//           [ST] 讀瀏覽器 localStorage／sessionStorage；[EV] 攔截前台送出的 /api/analytics/events；[DG] 讀非敏感診斷 __RESTOCK_LINK_DIAG__。
// 外部邊界替身（只有這些）：
//   - Web Crypto：以 init script 包住 crypto.subtle.digest，依本分頁 sessionStorage「__dg_mode」決定每次呼叫：
//       native＝原生 SHA-256；reject＝拒絕（頁面依既有程式退回 FNV「f2:」）；hold＝不回應直到測試放行（超過 1.5 秒等待上限）。
//   - LINE SDK 替身（沿用前輪 SDK2，回呼頁不導向）；商品對照、本人資料、購物車還原 API 以路由暫停或替換回應。
//   - 「同一回呼重送」：同一分頁以一般導航再次到達完全相同的回呼網址（code、state、liffClientId、商品、批次、店別都相同）。
//   - 上一版紀錄格式：以 sessionStorage 寫入上一版會產生的紀錄（k／at、st、a、cb v2／f2），v2 以 Node SHA-256 依頁面相同輸入計算。
//   不替換回呼識別、導航判斷、去重、取消、分流、開啟紀錄等待測函式。
// 未做真機 LINE 驗收；不呼叫真實 LINE／LINE Pay／Sandbox；不發送真實通知。
// 時鐘：伺服器、資料庫、瀏覽器同一測試時鐘，固定為台北今天（D）11:00。
// 環境變數：R596_STEP（只跑符合的案例）、R596_SHOT_DIR、R596_RESULT_FILE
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

const SHOT_DIR = process.env.R596_SHOT_DIR || H.tmpDir('r596-shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });
const ok = (cond, name, cls, detail) => H.assert(!!cond, `${name} [${cls}]`, detail);
const STEP_RE = process.env.R596_STEP ? new RegExp(process.env.R596_STEP) : null;
async function step(name, cls, fn) { if (STEP_RE && !STEP_RE.test(name)) return; try { await fn(); } catch (e) { H.assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); } }
const LIB = path.join(__dirname, 'lib');
const CLOCK = path.join(LIB, 'c4-test-clock.js');
const D0 = H.tmpDir('r596-lp');
const LP = { ctrl: path.join(D0, 'ctrl.json'), state: path.join(D0, 'state.json'), log: path.join(D0, 'calls.jsonl'), real: path.join(D0, 'real.txt'), unexpected: path.join(D0, 'unexpected.txt') };
fs.writeFileSync(LP.ctrl, '{}'); fs.writeFileSync(LP.state, JSON.stringify({ tx: {} })); fs.writeFileSync(LP.log, ''); fs.writeFileSync(LP.real, ''); fs.writeFileSync(LP.unexpected, '');
const MSPATH = path.join(H.ROOT, 'utils', 'lineMemberSession.js');
const SESS = new Map();
const S = (u) => { if (!SESS.has(u)) SESS.set(u, execFileSync(process.execPath, ['-r', CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString()); return SESS.get(u); };

// LINE SDK 替身（模擬部分見檔頭）
const SDK2 = `(function(){
  function log(k){ try{ var o=JSON.parse(sessionStorage.getItem('__r590liff')||'{}'); o[k]=(o[k]||0)+1; sessionStorage.setItem('__r590liff',JSON.stringify(o)); }catch(e){} }
  var cfg=window.__R593_LIFF||{};
  window.liff={
    init:function(c){
      log('init');
      var u=new URL(location.href); var st=u.searchParams.get('liff.state');
      var cb=u.searchParams.has('code')||u.searchParams.has('liffClientId');
      var delay=cfg.initDelay||0;
      if(st!==null && !cb && cfg.mode==='login_cb'){
        log('login_roundtrip');
        var n=(Number(sessionStorage.getItem('__r590cbn')||0)+1); sessionStorage.setItem('__r590cbn', String(n));
        u.searchParams.set('code','SIMCODE'+n+'x'+Date.now()); if(cfg.stateMode==='missing'){} else if(cfg.stateMode==='empty'){ u.searchParams.set('state',''); } else { u.searchParams.set('state','simstate'+n+'x'+Date.now()); } u.searchParams.set('liffClientId','2000000000'); u.searchParams.set('liffRedirectUri','x');
        var t2=u.toString();
        return new Promise(function(res){ setTimeout(function(){ res(); setTimeout(function(){ location.replace(t2); },40); }, delay); });
      }
      if(st!==null && !((cfg.mode==='cb_no_redirect' || cfg.mode==='login_cb') && cb)){
        log('redirect');
        u.searchParams.delete('liff.state'); u.hash='';
        var qi=st.indexOf('?'); if(qi>=0){ new URLSearchParams(st.slice(qi+1).split('#')[0]).forEach(function(v,k){ if(!u.searchParams.has(k)) u.searchParams.append(k,v); }); }
        var target=u.toString();
        return new Promise(function(res){ setTimeout(function(){ res(); setTimeout(function(){ location.replace(target); },40); }, delay); });
      }
      if(st!==null) log('no_redirect');
      return new Promise(function(res){ setTimeout(function(){ log('init_resolved'); res(); }, delay); });
    },
    ready:Promise.resolve(), isLoggedIn:function(){ return !!cfg.loggedIn; }, isInClient:function(){ return true; },
    getIDToken:function(){ return null; }, getAccessToken:function(){ return null; },
    getProfile:async function(){ return { userId:'Ufakeprofile', displayName:'Fake' }; },
    getFriendship:async function(){ return { friendFlag:true }; }, requestFriendship:async function(){ return {}; },
    login:function(o){ log('login'); try{ sessionStorage.setItem('__r590_login_redirect', (o&&o.redirectUri)||location.href); }catch(e){} },
    logout:function(){}, openWindow:function(){}, getOS:function(){ return 'web'; }, getLanguage:function(){ return 'zh-TW'; },
    getContext:function(){ return {}; }, isApiAvailable:function(){ return true; }
  };
})();`;

const nodeCrypto = require('crypto');
const P = { rs: 921, rs2: 923, plain: 911 };
const HEART = '古法冷拌麻油豬心';
const PRODUCTS = [
  [911, '識別一般品', 0, 'available', { quota: 100, price: 10 }],
  [921, HEART, 1, 'available', { quota: 100, price: 25 }],
  [923, '識別鳳爪', 2, 'available', { quota: 100, price: 45 }],
];
const RT = { a: 'r596TrackA000000001', b: 'r596TrackB000000001' };
const LIFFID = '2000000000';
let D1 = '';
const rawOf = (code, state) => 'r54cb2|' + LIFFID + '|' + (state == null ? '' : state) + '|' + code;
const v2Of = (code, state) => 'v2:' + nodeCrypto.createHash('sha256').update(rawOf(code, state), 'utf8').digest('hex').slice(0, 32);
const f2Of = (code, state) => { const raw = rawOf(code, state); let h1 = 0x811c9dc5, h2 = 0x01000193 ^ raw.length; for (let i = 0; i < raw.length; i++) { const c = raw.charCodeAt(i); h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0; h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0; h2 ^= h2 >>> 13; } return 'f2:' + ('0000000' + h1.toString(16)).slice(-8) + ('0000000' + (h2 >>> 0).toString(16)).slice(-8); };
const seed = (db) => {
  const set = (k, v) => db.run('INSERT OR REPLACE INTO settings (store_id,key,value) VALUES (?,?,?)', [STORE, k, String(v)]);
  set('line_payment_linepay_enabled', '0');
  db.run("UPDATE products SET line_preorder_enabled=1, line_preorder_daily=2000 WHERE store_id='store_001' AND id BETWEEN 911 AND 923");
};
const envFor = () => ({ __nodeArgs: ['-r', CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), '-r', path.join(LIB, 'c54-linepay-mock.js')],
  C4_CLOCK_OFFSET_MS: String(OFF), C51_LINEPAY_CTRL: LP.ctrl, C51_LINEPAY_STATE: LP.state, C51_LINEPAY_LOG: LP.log, C51_LINEPAY_REAL: LP.real, C53_LINEPAY_UNEXPECTED: LP.unexpected });

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 補貨通知回呼識別逾時與備援摘要去重 驗收 ══════════');
  console.log('受測程式：' + H.ROOT + '；測試時鐘位移 ' + OFF + ' ms（台北 D 11:00）');
  D1 = C45.twDate(1);
  const C = await C45.boot('r596', { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout' }, seed, env: envFor() });
  const dbq = async (sql, params) => { await sleep(150); for (let i = 0; ; i++) { let db = null; try { db = await H.openDbFile(C.dbf); return H.q(db, sql, params); } catch (e) { if (i > 5) throw e; await sleep(300); } finally { try { if (db) db.close(); } catch {} } } };
  const editDb = async (fn) => { await C.s.stop(); await sleep(300); try { const db = await H.openDbFile(C.dbf); try { fn(db); H.saveDbFile(db, C.dbf); } finally { db.close(); } } finally { await C.restart(envFor()); C.tok = await H.login(C.s.base, STORE, 'pw001'); } };
  await editDb((db) => {
    const now = new RealDate(RealDate.now() + OFF).toISOString().replace('T', ' ').slice(0, 19);
    for (const [k, pid, n] of [['a', P.rs, '01'], ['b', P.rs2, '02']]) {
      db.run(`INSERT INTO restock_notify_batches (batch_uuid, store_id, product_id, product_uuid, product_name_snapshot, fulfillment_mode, supply_date, notice_kind, message_text, link_url, message_hash, status, confirmed_at, completed_at, tracking_id)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ['00000000-0000-4000-9596-' + String(pid).padStart(10, '0') + n, STORE, pid, C45.puuid(pid), 'snap', 'takeout', C45.twDate(1), 'restock', 'msg' + k, 'https://example.invalid/', 'h596' + k, 'completed', now, now, RT[k]]);
    }
  });
  const pub = (m, p, b) => C45.pub(C.s.base, m, p, b);
  const reg = async (u, pid, qty) => { const r = await pub('POST', '/api/product-demand/register', { member_session: S(u), product_id: pid, desired_qty: qty, fulfillment_pref: 'any' }); if (!r.json || !r.json.success) throw new Error('reg ' + pid + ' ' + r.text.slice(0, 200)); };
  const regSnap = async (u) => dbq('SELECT product_id, desired_qty, status FROM product_demand_requests WHERE store_id=? AND line_user_id=? ORDER BY id', [STORE, u]);
  const clicksOf = async (u, rt) => (await dbq('SELECT c.open_key, c.line_user_id, b.tracking_id FROM restock_notify_clicks c JOIN restock_notify_batches b ON b.batch_uuid=c.batch_uuid WHERE c.store_id=? ORDER BY c.id', [STORE])).filter((x) => x.line_user_id === u && (!rt || x.tracking_id === rt));
  const pageUrl = () => `${C.s.base}/line-order.html?store_id=${STORE}`;
  const innerQs = (pid, rt) => `?store_id=${STORE}&product_ref=${C45.puuid(pid)}&src=restock&m=takeout&d=${D1}&rt=${rt}`;
  const keyOf = (pid, rt) => [rt, C45.puuid(pid), 'takeout', D1].join('|');
  const stQ = (state) => state === undefined ? '' : `&state=${encodeURIComponent(state)}`;
  // 登入回呼的兩種到達形式（同一回呼重送＝完全相同的網址）
  const CB = {
    outer: (pid, rt, code, state) => `${C.s.base}/line-order.html${innerQs(pid, rt)}&code=${code}${stQ(state)}&liffClientId=${LIFFID}&liffRedirectUri=x`,
    state: (pid, rt, code, state) => `${C.s.base}/line-order.html?store_id=${STORE}&code=${code}${stQ(state)}&liffClientId=${LIFFID}&liffRedirectUri=x&liff.state=${encodeURIComponent(innerQs(pid, rt))}`,
  };
  const M = {}; for (let i = 1; i <= 80; i++) M[i] = U(600 + i);
  const CODES = [];
  const code = (tag) => { const c = 'CODE' + tag.replace(/[^A-Za-z0-9]/g, '') + 'Z' + (CODES.length + 1) + 'q'; CODES.push(c); return c; };

  if (!chromium) { ok(false, 'BR0 瀏覽器工具不可用（未授權或未安裝），不得以其他方式替代', 'G'); }
  else {
    const browser = await chromium.launch(C45.launchOpts());
    const errs = []; const blocked = []; const allBodies = [];
    const SKEY = 'line_member_session_' + STORE, CKEY = 'line_order_cart_' + STORE, OKEY = 'restock_link_opened_' + STORE;
    const sessVal = (u) => JSON.stringify({ member_session: S(u), display_name: '測試會員', is_friend: true, expires_at: RealDate.now() + OFF + 6 * 3600e3 });
    const cartVal = (map) => JSON.stringify({ version: 1, store_id: STORE, cart: map, order_mode: 'takeout', pickup_date: '', pickup_time: '', cart_created_at: RealDate.now() + OFF, cart_updated_at: RealDate.now() + OFF });
    const shot = async (page, name) => { try { await page.screenshot({ path: path.join(SHOT_DIR, name) }); } catch (e) {} };
    const until = async (fn, ms = 8000) => { const t0 = RealDate.now(); for (;;) { let v = null; try { v = await fn(); } catch (e) { v = null; } if (v) return v; if (RealDate.now() - t0 > ms) return null; await sleep(150); } };
    async function openPage(opts = {}) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      await context.addInitScript((off) => { if (!off) return; const RD = Date; class Dd extends RD { constructor(...a) { if (a.length === 0) super(RD.now() + off); else super(...a); } static now() { return RD.now() + off; } } window.Date = Dd; }, OFF);
      // Web Crypto 邊界：每次呼叫依本分頁 __dg_mode 決定（native／reject／hold）
      await context.addInitScript(() => {
        try { const sub = crypto.subtle; const orig = sub.digest.bind(sub); window.__dg = { calls: 0, held: 0, modes: [] };
          sub.digest = function (a, d) { window.__dg.calls++; let m = 'native'; try { m = sessionStorage.getItem('__dg_mode') || 'native'; } catch (e) {}
            window.__dg.modes.push(m);
            if (m === 'reject') return Promise.reject(new Error('digest rejected (test boundary)'));
            if (m === 'hold') { window.__dg.held++; return new Promise((res, rej) => { (window.__dgQ = window.__dgQ || []).push(() => orig(a, d).then(res, rej)); }); }
            return orig(a, d); };
          window.__dgRelease = () => { const q = (window.__dgQ || []).splice(0); q.forEach((f) => f()); return q.length; };
        } catch (e) {} });
      await context.addInitScript(([skey, sess, ckey, cartv, liff]) => { window.__R593_LIFF = liff || {}; window.__C54_POLL_MS = 600000; try { if (!localStorage.getItem('__r596seed')) { localStorage.setItem('__r596seed', '1'); if (sess) localStorage.setItem(skey, sess); if (cartv) localStorage.setItem(ckey, cartv); } } catch (e) {} }, [SKEY, opts.u ? sessVal(opts.u) : '', CKEY, opts.cart || '', { mode: 'cb_no_redirect' }]);
      const page = await context.newPage();
      const st = { events: [], held: [], hold: null, fail: null };
      await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => { blocked.push(route.request().url().slice(0, 80)); return route.abort(); });
      await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: SDK2 }));
      await page.route(/\/api\//, async (route) => {
        const rq = route.request();
        if (st.hold && st.hold(rq)) { st.held.push(route); return; }
        if (st.fail) { const f = st.fail(rq); if (f) return route.fulfill(f); }
        return route.continue();
      });
      page.on('pageerror', (e) => errs.push((opts.tag || 'page') + ':' + e.message));
      page.on('dialog', (dl) => dl.accept());
      page.on('request', (r) => { const u = r.url(); if (/\/api\//.test(u) && r.method() === 'POST') allBodies.push(r.postData() || ''); if (/\/api\/analytics\/events/.test(u) && r.method() === 'POST') { try { const b = JSON.parse(r.postData() || '{}'); st.events.push({ name: b.event_name, pid: Number(b.product_id) }); } catch (e) {} } });
      await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready({ page }); await sleep(600);
      return { context, page, st };
    }
    const ready = async (A) => A.page.waitForFunction(() => typeof openCartSheet === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {});
    const setMode = (A, m) => A.page.evaluate((m) => sessionStorage.setItem('__dg_mode', m), m);
    const releaseDg = (A) => A.page.evaluate(() => (window.__dgRelease ? window.__dgRelease() : 0)).catch(() => 0);
    const release = async (A, fn) => { for (const h of A.st.held.splice(0)) { try { if (fn) await fn(h); else await h.continue(); } catch (e) {} } };
    const ui = (A) => A.page.evaluate(() => {
      const ov = document.getElementById('demandOverlay'); const shown = !!(ov && ov.classList.contains('show'));
      const s = (typeof _demandSheetState !== 'undefined' && _demandSheetState) || null;
      const cs = document.getElementById('cartSheet'); const t = (id) => ((document.getElementById(id) || {}).innerText || '').replace(/\s+/g, ' ').trim();
      return { list: shown && !!(s && s.view === 'list'), restock: !!(s && s.restock), loading: !!document.getElementById('dmListLoading'), rows: shown ? Array.from(document.querySelectorAll('#dmList .dm-list-item')).map((r) => Number(r.dataset.pid)) : [],
        pinPid: Number(((document.querySelector('.dm-restock-pin') || {}).dataset || {}).pid || 0), note: t('dmRestockNote'), login: !!document.getElementById('dmLoginBtn'),
        cart: !!(cs && cs.classList.contains('show')), qty: Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])), cn: t('restockCartNoticeText'),
        notice: t('restockNoticeText'), retry: !!document.getElementById('restockRetryOpenBtn'), entryBtn: t('restockOpenListBtn') };
    });
    const land = async (A, ms = 14000) => (await until(async () => { const x = await ui(A); return (x.cart || (x.list && !x.loading && (x.rows.length || x.login || x.note))) ? x : null; }, ms)) || await ui(A);
    // 觀察一段時間：是否曾經自動開啟購物車或清單
    const watch = async (A, ms) => { const t0 = RealDate.now(); let ever = { cart: false, list: false, retry: false }; let last = null;
      while (RealDate.now() - t0 < ms) { try { last = await ui(A); if (last.cart) ever.cart = true; if (last.list) ever.list = true; if (last.retry) ever.retry = true; } catch (e) {} await sleep(150); }
      return { ever, last: last || await ui(A) }; };
    const diag = (A) => A.page.evaluate(() => { const d = window.__RESTOCK_LINK_DIAG__ || {}; return { nav: d.nav || '', phase: d.phase || '', dest: d.dest || '', stages: (d.stages || []).slice() }; });
    const rec = (A) => A.page.evaluate((k) => { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch (e) { return 'bad'; } }, OKEY);
    const openKey = (A, rt) => A.page.evaluate((k) => { try { const r = JSON.parse(sessionStorage.getItem(k) || 'null'); return r && r.k || ''; } catch (e) { return ''; } }, 'restock_open_' + STORE + '_' + rt);
    const storedCart = (A) => A.page.evaluate((k) => JSON.stringify((JSON.parse(localStorage.getItem(k) || 'null') || {}).cart || {}), CKEY);
    const evN = (A, n) => A.st.events.filter((e) => e.name === n).length;
    const cartEvs = (A) => A.st.events.filter((e) => ['add_to_cart', 'remove_from_cart', 'checkout_click', 'begin_checkout', 'purchase', 'add_payment_info'].includes(e.name)).map((e) => e.name);
    const cartClose = async (A) => { await A.page.click(`#cartSheet button[onclick="closeSheet('cartSheet')"]`, { timeout: 1500 }).catch(async () => { await A.page.evaluate(() => { try { closeSheet('cartSheet'); } catch (e) {} }); }); await sleep(300); };
    const closeList = async (A) => { await A.page.click('#dmClose', { timeout: 1500 }).catch(() => {}); await sleep(300); };
    const settle = () => sleep(2500);
    const snap = async (A, u, rt) => ({ rec: await rec(A), ok: await openKey(A, rt || RT.a), clicks: (await clicksOf(u, rt || RT.a)).length, vc: evN(A, 'view_cart'), ce: cartEvs(A).length, cart: await storedCart(A), reg: JSON.stringify(await regSnap(u)) });
    const sameRec = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const scr = (v) => v.cart ? 'cart' : (v.list ? 'list' : (v.retry ? 'retry_notice' : 'none'));
    // 上一版格式的開啟紀錄（直接寫入本分頁 sessionStorage）
    const seedRec = (A, r) => A.page.evaluate(([k, v]) => sessionStorage.setItem(k, v), [OKEY, JSON.stringify(r)]);

    // ── 第一次開啟（模式 m1）→ 關閉購物車 → 同一回呼重送（各次模式依序）──
    async function sameCallbackCase(tag, form, modes, opts = {}) {
      const u = opts.u; await reg(u, P.rs, 7);
      const A = await openPage({ tag, u, cart: cartVal({ [P.rs]: 4 }) });
      const c = code(tag); const state = opts.state === undefined ? 'st' + tag.replace(/[^A-Za-z0-9]/g, '') : opts.state;
      const url = CB[form](P.rs, RT.a, c, state === null ? undefined : state);
      await setMode(A, modes[0]); await A.page.goto(url, { waitUntil: 'domcontentloaded' }); await ready(A);
      const v1 = await land(A); await settle();
      const s1 = await snap(A, u); const d1 = await diag(A);
      if (v1.cart) await cartClose(A); else if (v1.list) await closeList(A);
      const again = [];
      for (const m of modes.slice(1)) {
        const ev0 = A.st.events.length;
        await setMode(A, m); await A.page.goto(url, { waitUntil: 'domcontentloaded' }); await ready(A);
        const w = await watch(A, m === 'hold' ? 4500 : 3500);
        let late = null;
        if (m === 'hold') { await releaseDg(A); late = await watch(A, 3000); }
        const s = await snap(A, u); const d = await diag(A);
        again.push({ m, ever: w.ever, late: late && late.ever, screen: scr((late || w).last), rec: s.rec, sameRec: sameRec(s.rec, s1.rec), okSame: s.ok === s1.ok, clicks: s.clicks, vcNew: A.st.events.slice(ev0).filter((e) => e.name === 'view_cart').length,
          ce: s.ce, cartSame: s.cart === s1.cart, regSame: s.reg === s1.reg, stages: d.stages.filter((x) => !/^(liff_init|liff_init_done|product_ref_fetch|url_cleanup)$/.test(x)).slice(-9) });
        if ((late || w).last.cart) await cartClose(A); else if ((late || w).last.list) await closeList(A);
      }
      await A.context.close();
      const pass = v1.cart && s1.clicks === 1 && s1.rec && s1.rec.st === 'shown' && again.every((x) => !x.ever.cart && !x.ever.list && !(x.late && (x.late.cart || x.late.list)) && x.sameRec && x.okSame && x.clicks === 1 && x.vcNew === 0 && x.ce === 0 && x.cartSame && x.regSame);
      return { pass, detail: { url_form: form, modes, first: { screen: scr(v1), clicks: s1.clicks, rec: s1.rec && { st: s1.rec.st, a: !!s1.rec.a, cb: (s1.rec.cb || '').slice(0, 3), cf: (s1.rec.cf || '').slice(0, 3) }, st: d1.stages.slice(-6) },
        again: again.map((x) => ({ m: x.m, ever: x.ever, late: x.late, screen: x.screen, sameRec: x.sameRec, okSame: x.okSame, clicks: x.clicks, vcNew: x.vcNew, ce: x.ce, cartSame: x.cartSame, regSame: x.regSame, rec: x.rec && { st: x.rec.st, a: x.rec.a === (s1.rec && s1.rec.a) ? 'same' : 'changed', cb: (x.rec.cb || '').slice(0, 3) }, stages: x.stages })) } };
    }

    try {
      // ═══════════════ A：三個必要缺口（同一回呼重送；第一次開啟購物車 4 份）═══════════════
      let mi = 0;
      for (const [form, fl] of [['outer', 'O'], ['state', 'S']]) {
        for (const [tag, m1, m2, desc] of [['A1', 'native', 'hold', '第一次原生 SHA-256、第二次摘要超過 1.5 秒'], ['A2', 'native', 'reject', '第一次原生、第二次退回備援'], ['A3', 'reject', 'native', '第一次備援、第二次恢復原生']]) {
          const T = tag + fl;
          await step(T, 'N', async () => {
            const r = await sameCallbackCase(T, form, [m1, m2], { u: M[++mi] });
            ok(r.pass, `${T} [BR][DB][ST][EV] (${form === 'outer' ? '外層通知參數＋登入回呼' : 'liff.state 登入回呼'}) 同一回呼重送：${desc} → 不自動重開、不建新 attempt／open_key、不計數、無 view_cart／加減購、購物車與登記不變、紀錄未覆寫（晚到亦同）`, form === 'outer' ? 'N' : 'N', JSON.stringify(r.detail));
          });
        }
      }
      // ═══════════════ B：同一與不同回呼 ═══════════════
      await step('B4', 'G', async () => { const r = await sameCallbackCase('B4', 'outer', ['native', 'native', 'native'], { u: M[11] });
        ok(r.pass, 'B4 [BR][DB] 同回呼連續使用原生摘要：正確去重（兩次重送都不重開、不計數）', 'G', JSON.stringify(r.detail)); });
      await step('B5', 'G', async () => { const r = await sameCallbackCase('B5', 'outer', ['reject', 'reject', 'reject'], { u: M[12] });
        ok(r.pass, 'B5 [BR][DB] 同回呼連續使用備援：正確去重', 'G', JSON.stringify(r.detail)); });
      await step('B6', 'N', async () => { const r = await sameCallbackCase('B6', 'outer', ['native', 'reject', 'native', 'hold', 'reject', 'native', 'hold'], { u: M[13] });
        ok(r.pass, 'B6 [BR][DB] 同回呼在原生／備援／逾時之間多次切換：6 次重送都不重開、只計 1 次、紀錄不變', 'N', JSON.stringify(r.detail)); });
      await step('B7', 'G', async () => {
        // 真正不同的 code：即使 Web Crypto 卡住或失敗，也辨識為新開啟、依最新購物車分流
        const u = M[14]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'B7', u, cart: cartVal({ [P.rs]: 4 }) });
        const res = [];
        for (const m of ['native', 'hold', 'reject']) {
          await setMode(A, m); await A.page.goto(CB.outer(P.rs, RT.a, code('B7' + m), 'stB7'), { waitUntil: 'domcontentloaded' }); await ready(A);
          const v = await land(A, 9000); await settle(); const s = await snap(A, u);
          res.push({ m, screen: scr(v), qty: v.qty[P.rs], cn: v.cn, clicks: s.clicks, a: s.rec && s.rec.a, ok: s.ok });
          if (v.cart) await cartClose(A);
          if (m === 'hold') await releaseDg(A);
        }
        const as = new Set(res.map((x) => x.a)), oks = new Set(res.map((x) => x.ok));
        ok(res.every((x, i) => x.screen === 'cart' && x.qty === 4 && x.clicks === i + 1) && as.size === 3 && oks.size === 3,
          'B7／D15 [BR][DB][ST] 真正不同的 code（原生／卡住／失敗）：每次都辨識為新開啟、開購物車維持 4 份、各計 1 次、各有新 attempt 與 open_key', 'G', JSON.stringify(res.map((x) => ({ m: x.m, screen: x.screen, qty: x.qty, clicks: x.clicks }))));
        await A.context.close();
      });
      for (const [tag, form, state, i] of [['B8a', 'outer', null, 15], ['B8b', 'outer', '', 16], ['B8c', 'state', null, 17]]) {
        await step(tag, 'N', async () => {
          const label = state === null ? '缺少 state' : '空 state';
          const r = await sameCallbackCase(tag, form, ['native', 'hold', 'reject'], { u: M[i], state });
          // 同一使用者再以不同 code 開一次（同一分頁）→ 新開啟
          ok(r.pass, `${tag} [BR][DB] (${form === 'outer' ? '外層' : 'liff.state'}) ${label}：同一回呼重送（逾時／備援）不重開`, 'N', JSON.stringify(r.detail));
        });
        await step(tag + 'd', 'G', async () => {
          const u = M[i + 30]; await reg(u, P.rs, 7);
          const A = await openPage({ tag: tag + 'd', u, cart: cartVal({ [P.rs]: 4 }) });
          const st = state === null ? undefined : state; const out = [];
          for (const m of ['native', 'hold']) { await setMode(A, m); await A.page.goto(CB[form](P.rs, RT.a, code(tag + 'd' + m), st), { waitUntil: 'domcontentloaded' }); await ready(A);
            const v = await land(A, 9000); await settle(); out.push({ m, screen: scr(v), clicks: (await clicksOf(u, RT.a)).length }); if (v.cart) await cartClose(A); await releaseDg(A); }
          ok(out[0].screen === 'cart' && out[1].screen === 'cart' && out[0].clicks === 1 && out[1].clicks === 2, `${tag}d [BR][DB] (${form === 'outer' ? '外層' : 'liff.state'}) ${state === null ? '缺少 state' : '空 state'}：不同 code 仍辨識為新開啟（第二次 Web Crypto 卡住也一樣），各計 1 次`, 'G', JSON.stringify(out));
          await A.context.close();
        });
      }
      await step('B9', 'N', async () => {
        const u = M[18]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'B9', u, cart: cartVal({ [P.rs]: 4 }) });
        const url = CB.outer(P.rs, RT.a, code('B9'), 'stB9');
        await A.page.goto(url, { waitUntil: 'domcontentloaded' }); await ready(A); const v0 = await land(A); await settle(); await cartClose(A);
        await setMode(A, 'hold');
        await A.page.reload({ waitUntil: 'domcontentloaded' }); await ready(A); const w1 = await watch(A, 4500); await releaseDg(A);
        await A.page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await A.page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {}); await ready(A); const w2 = await watch(A, 4500); await releaseDg(A);
        await A.page.goto(url, { waitUntil: 'domcontentloaded' }); await ready(A); const w3 = await watch(A, 4500); await releaseDg(A); await sleep(1500);
        const c = (await clicksOf(u, RT.a)).length;
        ok(v0.cart && [w1, w2, w3].every((w) => !w.ever.cart && !w.ever.list) && c === 1, 'B9 [BR][DB] 重新整理、返回、重複登入回呼（Web Crypto 卡住）：維持去重，不重開、不計數（基準在「重複登入回呼」一步失敗＝缺口 A）', 'N', JSON.stringify({ v0: scr(v0), w: [w1, w2, w3].map((w) => w.ever), c }));
        await A.context.close();
      });

      // ═══════════════ C：上一版紀錄「無法確認」、晚到、取消、身分 ═══════════════
      // 上一版留下只有 v2 的已顯示紀錄 → 本頁原生摘要卡住：無法確認 → 不自動開啟，顯示可操作提示
      async function unknownCase(tag, opts, during) {
        const u = opts.u; await reg(u, P.rs, 7);
        const A = await openPage({ tag, u: opts.anon ? null : u, cart: cartVal({ [P.rs]: 4 }) });
        const c = opts.code || code(tag); const state = 'st' + tag;
        const seeded = Object.assign({ k: keyOf(P.rs, RT.a), at: RealDate.now() + OFF - 60000 }, opts.legacy(c, state));
        await seedRec(A, seeded); await setMode(A, opts.mode || 'hold');
        await A.page.goto(CB.outer(P.rs, RT.a, c, state), { waitUntil: 'domcontentloaded' }); await ready(A);
        const w = await watch(A, opts.watchMs || 3500);
        const d0 = await diag(A);
        const out = await during(A, { u, seeded, w, d0 });
        await A.context.close();
        return out;
      }
      const legacyV2Same = (c, st) => ({ st: 'shown', a: 'legacyattempt0000000000000000001', cb: v2Of(c, st) });
      await step('C10a', 'N', async () => {
        const r = await unknownCase('C10a', { u: M[21], legacy: legacyV2Same }, async (A, x) => {
          const before = await ui(A);
          await A.page.click('#restockNotice button[aria-label="關閉"]', { timeout: 1500 }).catch(() => {});
          await sleep(300); await releaseDg(A); const late = await watch(A, 3500);
          return { w: x.w.ever, before: { notice: before.notice, retry: before.retry }, late: late.ever, after: scr(late.last), rec: sameRec(await rec(A), x.seeded), clicks: (await clicksOf(x.u, RT.a)).length, stages: (await diag(A)).stages.slice(-8) };
        });
        ok(!r.w.cart && !r.w.list && r.before.retry && /無法確認/.test(r.before.notice) && !r.late.cart && !r.late.list && r.rec && r.clicks === 0,
          'C10a [BR][DB][ST] 上一版 v2 紀錄＋本頁原生摘要逾時：無法確認 → 不自動開啟、顯示「重新開啟」提示；顧客關閉後摘要晚到：不開窗、紀錄不變、不計數', 'N', JSON.stringify(r));
      });
      await step('C10b', 'N', async () => {
        const r = await unknownCase('C10b', { u: M[22], legacy: legacyV2Same }, async (A, x) => {
          await releaseDg(A); const late = await watch(A, 3500);
          return { w: x.w.ever, late: late.ever, notice: late.last.notice, retry: late.last.retry, rec: sameRec(await rec(A), x.seeded), clicks: (await clicksOf(x.u, RT.a)).length, stages: (await diag(A)).stages.slice(-6) };
        });
        ok(!r.w.cart && !r.w.list && r.w.retry && !r.late.cart && !r.late.list && !r.retry && r.rec && r.clicks === 0,
          'C10b [BR][DB][ST] 無法確認 → 原生摘要晚到且確認是同一回呼：收起提示、不開窗、紀錄不變、不計數', 'N', JSON.stringify(r));
      });
      await step('C10c', 'G', async () => {
        const r = await unknownCase('C10c', { u: M[23], legacy: (c, st) => ({ st: 'shown', a: 'legacyattempt0000000000000000002', cb: v2Of(c + 'OTHER', st) }) }, async (A, x) => {
          await releaseDg(A); const v = await land(A, 8000); await settle();
          return { w: x.w.ever, screen: scr(v), qty: v.qty[P.rs], clicks: (await clicksOf(x.u, RT.a)).length, recA: ((await rec(A)) || {}).a !== x.seeded.a };
        });
        ok(r.screen === 'cart' && r.qty === 4 && r.clicks === 1 && r.recA, 'C10c [BR][DB] 上一版 v2 紀錄屬於另一個回呼：原生摘要（晚到）確認不同 → 新開啟，開購物車 4 份、計 1 次、新 attempt', 'G', JSON.stringify(r));
      });
      for (const [tag, legacy, desc, i] of [
        ['C10d', () => ({}), '只有 k／at 的舊紀錄', 24],
        ['C10e', () => ({ st: 'shown' }), '有 st、沒有 a 與 cb 的舊紀錄', 25],
        ['C10f', () => ({ st: 'shown', a: 'legacyattempt0000000000000000003' }), '有 st 與 a、沒有 cb 的舊紀錄', 26]]) {
        await step(tag, 'N', async () => {
          const r = await unknownCase(tag, { u: M[i], legacy, mode: 'native' }, async (A, x) => {
            const ev0 = A.st.events.length;
            // C13：「重新開啟」連點
            await A.page.evaluate(() => { const b = document.getElementById('restockRetryOpenBtn'); if (b) { b.click(); b.click(); b.click(); } });
            const v = await land(A, 9000); await settle();
            return { w: x.w.ever, screen: scr(v), qty: v.qty[P.rs], clicks: (await clicksOf(x.u, RT.a)).length, vc: A.st.events.slice(ev0).filter((e) => e.name === 'view_cart').length, rec: (await rec(A)) || {}, stages: (await diag(A)).stages.slice(-8) };
          });
          ok(!r.w.cart && !r.w.list && r.w.retry && r.screen === 'cart' && r.qty === 4 && r.clicks === 1 && r.vc === 1 && r.rec.st === 'shown' && !!r.rec.a,
            `${tag}／C13 [BR][DB][EV] ${desc}＋同一則通知的登入回呼：無法確認 → 不自動開啟、顯示「重新開啟」；連按 3 次只開一次購物車、計 1 次、view_cart 1 次`, 'N', JSON.stringify(Object.assign(r, { rec: { st: r.rec.st, a: !!r.rec.a } })));
        });
      }
      await step('C10g', 'N', async () => {
        // 上一版留下 f2 紀錄（當時 Web Crypto 失敗）＋同一回呼、本頁原生摘要正常：同一算法直接確認同一 → 去重，不等待、不顯示提示
        const r = await unknownCase('C10g', { u: M[27], mode: 'native', legacy: (c, st) => ({ st: 'shown', a: 'legacyattempt0000000000000000004', cb: f2Of(c, st) }) }, async (A, x) => ({ w: x.w.ever, rec: sameRec(await rec(A), x.seeded), clicks: (await clicksOf(x.u, RT.a)).length, stages: x.d0.stages.slice(-6) }));
        ok(!r.w.cart && !r.w.list && !r.w.retry && r.rec && r.clicks === 0, 'C10g [BR][DB][ST] 上一版 f2 紀錄＋同一回呼（本頁原生摘要正常）：確認同一 → 不重開、不提示、紀錄不變', 'N', JSON.stringify(r));
      });
      await step('C10h', 'G', async () => {
        const r = await unknownCase('C10h', { u: M[28], mode: 'native', legacy: legacyV2Same }, async (A, x) => ({ w: x.w.ever, rec: sameRec(await rec(A), x.seeded), clicks: (await clicksOf(x.u, RT.a)).length }));
        ok(!r.w.cart && !r.w.list && !r.w.retry && r.rec && r.clicks === 0, 'C10h [BR][DB] 上一版 v2 紀錄＋同一回呼（本頁原生摘要正常）：確認同一 → 不重開、紀錄不變', 'G', JSON.stringify(r));
      });
      await step('C10i', 'N', async () => {
        // 上一版 v2 紀錄＋本頁原生摘要卡住：在仍保留的 1.5 秒摘要等待中，顧客自行開清單再關閉 → 取消；不建 attempt、不覆寫紀錄、晚到不開
        const u = M[29]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'C10i', u, cart: cartVal({ [P.rs]: 4 }) });
        const c = code('C10i'); const st = 'stC10i';
        const seeded = Object.assign({ k: keyOf(P.rs, RT.a), at: RealDate.now() + OFF - 60000 }, legacyV2Same(c, st));
        await seedRec(A, seeded); await setMode(A, 'hold');
        await A.page.goto(CB.outer(P.rs, RT.a, c, st), { waitUntil: 'domcontentloaded' });
        const inWait = await until(async () => A.page.evaluate(() => ((window.__RESTOCK_LINK_DIAG__ || {}).phase || '') === 'wait_digest'), 3000);
        await A.page.evaluate(() => { const b = document.getElementById('myDemandsBtn'); if (b) b.click(); }); await sleep(250);
        await A.page.evaluate(() => { const x = document.getElementById('dmClose'); if (x) x.click(); });
        const w = await watch(A, 3000); await releaseDg(A); const late = await watch(A, 3000);
        const r = await rec(A); const cl = (await clicksOf(u, RT.a)).length;
        ok(!!inWait && !late.ever.cart && !late.ever.list && !late.last.retry && sameRec(r, seeded) && cl === 0,
          'C10i [BR][DB][ST] 仍需原生摘要的等待中顧客自行開關清單：本次取消，不顯示提示、不開窗、不建 attempt、紀錄不變、不計數（晚到亦同）', 'N', JSON.stringify({ inWait: !!inWait, w: w.ever, late: late.ever, retry: late.last.retry, same: sameRec(r, seeded), cl, stages: (await diag(A)).stages.slice(-6) }));
        await A.context.close();
      });
      // C11：無法確認的提示期間 A→B→A／登出／clear → 舊操作失效；晚到結果（另一回呼）不開窗、不記錄
      for (const [tag, ops, i] of [['C11a', (a, b) => [['set', sessVal(b)], ['set', sessVal(a)]], 31], ['C11b', () => [['rm']], 32], ['C11c', (a) => [['clear'], ['set', sessVal(a)]], 33]]) {
        await step(tag, 'N', async () => {
          const b = M[i + 20];
          const r = await unknownCase(tag, { u: M[i], legacy: (c, st) => ({ st: 'shown', a: 'legacyattempt0000000000000000005', cb: v2Of(c + 'OTHER', st) }) }, async (A, x) => {
            await A.page.evaluate(([k, ops]) => { for (const [op, v] of ops) { if (op === 'set') localStorage.setItem(k, v); else if (op === 'rm') localStorage.removeItem(k); else if (op === 'clear') localStorage.clear(); } }, [SKEY, ops(x.u, b)]);
            await sleep(900); const mid = await ui(A);
            await releaseDg(A); const late = await watch(A, 4000);
            return { w: x.w.ever, retryAfterChange: mid.retry, late: late.ever, clicksA: (await clicksOf(x.u, RT.a)).length, clicksB: (await clicksOf(b, RT.a)).length, rec: sameRec(await rec(A), x.seeded), stages: (await diag(A)).stages.slice(-6) };
          });
          ok(r.w.retry && !r.retryAfterChange && !r.late.cart && !r.late.list && r.clicksA === 0 && r.clicksB === 0 && r.rec,
            `${tag} [BR][DB][ST] 無法確認的提示期間 ${tag === 'C11a' ? 'A→B→A' : tag === 'C11b' ? '登出' : 'clear→A'}：提示移除、晚到結果不開窗、不記錄、紀錄不變`, 'N', JSON.stringify(r));
        });
      }
      await step('C12', 'N', async () => {
        // 顧客按「重新開啟」（新操作）後，舊的原生摘要才晚到：不覆蓋新操作、不再開一次
        const r = await unknownCase('C12', { u: M[34], legacy: legacyV2Same }, async (A, x) => {
          await A.page.click('#restockRetryOpenBtn', { timeout: 2000 }).catch(() => {});
          const v = await land(A, 9000); await settle(); const r1 = await rec(A); const c1 = (await clicksOf(x.u, RT.a)).length; const vc1 = evN(A, 'view_cart');
          await cartClose(A); await releaseDg(A); const late = await watch(A, 3500); const r2 = await rec(A);
          return { w: x.w.ever, screen: scr(v), c1, c2: (await clicksOf(x.u, RT.a)).length, vc1, vc2: evN(A, 'view_cart'), late: late.ever, recSame: sameRec(r1, r2), newA: r1 && r1.a !== x.seeded.a };
        });
        ok(r.w.retry && r.screen === 'cart' && r.c1 === 1 && r.c2 === 1 && r.vc1 === 1 && r.vc2 === 1 && !r.late.cart && !r.late.list && r.recSame && r.newA,
          'C12 [BR][DB][ST] 按「重新開啟」後舊摘要才晚到：新操作開購物車計 1 次；晚到結果不再開窗、不覆寫新操作的紀錄', 'N', JSON.stringify(r));
      });
      await step('C14', 'G', async () => {
        // 匿名開始、商品對照等待中首次辨識為會員 A（購物車有本次商品）→ 接續開購物車、A 計 1 次
        const a = M[35]; await reg(a, P.rs, 7);
        const A = await openPage({ tag: 'C14', cart: cartVal({ [P.rs]: 4 }) });
        A.st.hold = (rq) => /product-ref/.test(rq.url());
        await A.page.goto(CB.outer(P.rs, RT.a, code('C14'), 'stC14'), { waitUntil: 'domcontentloaded' }); await until(async () => A.st.held.length > 0, 15000);
        await A.page.evaluate(([k, v]) => localStorage.setItem(k, v), [SKEY, sessVal(a)]); await sleep(400);
        A.st.hold = null; await release(A); const v = await land(A); await settle(); const c = (await clicksOf(a, RT.a)).length;
        ok(v.cart && v.qty[P.rs] === 4 && c === 1, 'C14 [BR][DB] 匿名開始、等待中首次辨識為會員：接續開購物車、計 1 次', 'G', JSON.stringify({ screen: scr(v), c }));
        await A.context.close();
      });

      // ═══════════════ D：分流與相容 ═══════════════
      await step('D16', 'G', async () => {
        const u = M[36]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'D16', u, cart: cartVal({}) });
        await setMode(A, 'hold'); await A.page.goto(CB.outer(P.rs, RT.a, code('D16a'), 'stD16'), { waitUntil: 'domcontentloaded' }); await ready(A); const v1 = await land(A); await settle(); await closeList(A); await releaseDg(A);
        await A.page.evaluate((id) => { cart[id] = { product: allProducts.find((p) => p.id == id), qty: 4 }; updateBar(); persistCart(); }, P.rs);
        await A.page.goto(CB.outer(P.rs, RT.a, code('D16b'), 'stD16'), { waitUntil: 'domcontentloaded' }); await ready(A); const v2 = await land(A); await settle(); await cartClose(A); await releaseDg(A);
        await A.page.evaluate((id) => chgQty(id, -4), P.rs); await sleep(400);
        await A.page.goto(CB.outer(P.rs, RT.a, code('D16c'), 'stD16'), { waitUntil: 'domcontentloaded' }); await ready(A); const v3 = await land(A); await settle(); await releaseDg(A);
        ok(v1.list && v1.pinPid === P.rs && v2.cart && v2.qty[P.rs] === 4 && v3.list && v3.pinPid === P.rs && (await clicksOf(u, RT.a)).length === 3,
          'D16 [BR][DB] 新回呼（Web Crypto 卡住）：未加入 → 清單置頂；加入 4 份 → 購物車；移除 → 清單；各計 1 次', 'G', JSON.stringify({ v1: scr(v1), v2: scr(v2), v3: scr(v3) }));
        await A.context.close();
      });
      await step('D17', 'G', async () => {
        const u = M[37]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'D17', u, cart: cartVal({ [P.rs2]: 2, [P.plain]: 1 }) });
        await A.page.goto(CB.outer(P.rs, RT.a, code('D17'), 'stD17'), { waitUntil: 'domcontentloaded' }); await ready(A); const v = await land(A);
        ok(v.list && v.pinPid === P.rs && !v.cart, 'D17 [BR] 購物車只有其他商品：開清單並置頂', 'G', JSON.stringify({ screen: scr(v) }));
        await A.context.close();
      });
      await step('D18', 'G', async () => {
        const out = {};
        { const u = M[38]; await reg(u, P.rs, 7);
          const A = await openPage({ tag: 'D18a', u, cart: cartVal({ [P.rs]: 4 }) });
          A.st.fail = (rq) => /product-ref/.test(rq.url()) ? { status: 500, contentType: 'application/json', body: '{"success":false}' } : null;
          await A.page.goto(CB.outer(P.rs, RT.a, code('D18a'), 'stD18'), { waitUntil: 'domcontentloaded' }); await ready(A); const v = await land(A);
          out.refFail = { screen: scr(v), note: v.note }; await A.context.close(); }
        { const u = M[39]; await reg(u, P.rs, 7);
          const A = await openPage({ tag: 'D18b', u });
          A.st.hold = (rq) => /\/api\/cart-recovery\/restore/.test(rq.url());
          await A.page.goto(CB.outer(P.rs, RT.a, code('D18b'), 'stD18b') + '&recovery_token=rt_fake_r596', { waitUntil: 'domcontentloaded' }); await ready(A);
          await until(async () => A.st.held.length > 0, 15000); const w = await watch(A, 2500);
          A.st.hold = null; await release(A, (h) => h.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, resume_type: 'cart', cart: { items: [{ product_id: P.rs, qty: 4 }] } }) }));
          await land(A); const v = (await until(async () => { const x = await ui(A); return x.cart && x.cn ? x : null; }, 10000)) || await ui(A);
          out.restore = { duringHold: w.ever, screen: scr(v), cn: v.cn }; await A.context.close(); }
        ok(out.refFail.screen === 'list' && /暫時無法確認/.test(out.refFail.note) && !out.restore.duringHold.cart && !out.restore.duringHold.list && out.restore.screen === 'cart' && /4 份/.test(out.restore.cn),
          'D18 [BR] 商品對照失敗 → 清單說明（不開購物車）；購物車還原尚未完成 → 不分流，完成後依結果開購物車', 'G', JSON.stringify(out));
      });
      await step('D20', 'G', async () => {
        // 原始授權碼／state 不出現在瀏覽器儲存、診斷與事件（本檔所有案例共用的 POST 內容）
        const u = M[40]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'D20', u, cart: cartVal({ [P.rs]: 4 }) });
        const c = code('D20'); const stv = 'stateD20secretvalue';
        await A.page.goto(CB.outer(P.rs, RT.a, c, stv), { waitUntil: 'domcontentloaded' }); await ready(A); await land(A); await settle();
        await A.page.goto(CB.state(P.rs, RT.a, c + 'B', stv), { waitUntil: 'domcontentloaded' }); await ready(A); await land(A); await settle();
        const dump = await A.page.evaluate(() => { const o = {}; for (const s of [localStorage, sessionStorage]) for (let i = 0; i < s.length; i++) { const k = s.key(i); o[k] = s.getItem(k); } o.__diag = JSON.stringify(window.__RESTOCK_LINK_DIAG__ || {}); return JSON.stringify(o); });
        const hits = CODES.filter((x) => dump.includes(x) || allBodies.some((b) => b.includes(x)));
        const stHit = dump.includes(stv) || allBodies.some((b) => b.includes(stv));
        ok(hits.length === 0 && !stHit, `D20 [ST][DG][EV] 本檔 ${CODES.length} 個測試授權碼與 state 原值都不在 localStorage／sessionStorage／診斷／送出的 API 內容（${allBodies.length} 筆）`, 'G', JSON.stringify({ hits, stHit }));
        await A.context.close();
      });
    } catch (e) { H.assert(false, '（群組執行例外）', String(e && e.stack || e).split('\n').slice(0, 5).join(' | ')); }
    const ext = Array.from(new Set(blocked.map((u) => u.replace(/^(https?:\/\/[^/]+).*/, '$1'))));
    ok(errs.length === 0, `BZ [BR] 前台沒有 JavaScript 錯誤（外部主機皆被攔截：${ext.join('、') || '無'}）`, 'G', JSON.stringify(errs.slice(0, 8)));
    await browser.close();
  }
  try { await C.s.stop(); } catch {}
  const real = fs.readFileSync(LP.real, 'utf8').split('\n').filter(Boolean).length;
  const unexpected = fs.readFileSync(LP.unexpected, 'utf8').split('\n').filter(Boolean).length;
  H.assert(real === 0 && unexpected === 0 && C.mf.real() === 0, 'Z1 [G] 外部呼叫：真實 LINE／LINE Pay／Sandbox 0 次', JSON.stringify({ real, unexpected, line: C.mf.real() }));
  const sm = H.summary();
  const out = { root: H.ROOT, clock_offset_ms: OFF, pass: sm.passCount, fail: sm.failCount, shots: SHOT_DIR, results: sm.results.map((r) => ({ ok: r.ok, name: r.name, detail: String(r.detail || '').slice(0, 8000) })) };
  if (process.env.R596_RESULT_FILE) fs.writeFileSync(process.env.R596_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R596_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
