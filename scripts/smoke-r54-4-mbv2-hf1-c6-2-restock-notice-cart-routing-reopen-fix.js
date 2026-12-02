#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-notice-cart-routing-reopen-fix.js
// R54.4／MBV2-HF1-C6.2「補貨通知依購物車狀態分流與再次開啟補修」—— 新驗收（含基準重現）
// 同一份腳本、同一組業務斷言：先跑未修改基準（RESTOCK_MEMBER_CHANGE_SYNC_INVALIDATION_FIX），再跑候選版。
// 分類：N＝本輪缺口（以基準實測結果為準）；G＝既有行為保護（兩版都應通過）；RP＝基準重現紀錄（同時是候選版的驗收）。
// 測試層級：[BR] 本機 Chrome（Playwright）實際點擊清單、一起加入、購物車＋／−／✕、商品卡、商品詳情、頁首按鈕；
//           [DB] 直接讀測試資料庫（通知開啟、登記、訂單）；[ST] 讀瀏覽器保存的購物車；[EV] 攔截前台送出的 /api/analytics/events；
//           [DG] 讀頁面既有的非敏感診斷 __RESTOCK_LINK_DIAG__（導航種類、入口種類、attempt、階段）。
// 替身只在外部邊界：
//   - LINE SDK 替身（沿用前輪 SDK2）：一次導向頁依官方規則把 liff.state 還原到外層網址後 location.replace()；
//     mode='cb_no_redirect'：網址帶登入回呼參數時 init() 完成但不導向。
//   - 「外層通知參數＋LIFF 登入回呼」（outer_cb）：以網址 ?…&product_ref=…&code=…&state=…&liffClientId=… 直接到達最終頁，
//     模擬 LINE 以登入回呼形式送達最終頁（真機是否如此尚未證實；見報告）。
//   - Web Crypto（只在 C14b、C15 用來把流程停在「回呼摘要等待中」）；商品對照、本人資料、購物車還原 API 以路由暫停／替換回應。
//   - 會員工作階段為測試伺服器簽發的有效憑證；登入以替身記錄返回網址、由測試寫入會員後導回。
//   不替換 _initRestockDeepLink、分流、去重、取消、openCartSheet、openMyDemandsSheet、購物車加減等待測函式。
// 未做真機 LINE 驗收；不呼叫真實 LINE／LINE Pay／Sandbox；不發送真實通知。
// 時鐘：伺服器、資料庫、瀏覽器同一測試時鐘，固定為台北今天（D）11:00。
// 環境變數：R595_STEP（只跑符合的案例）、R595_SHOT_DIR、R595_RESULT_FILE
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

const SHOT_DIR = process.env.R595_SHOT_DIR || H.tmpDir('r595-shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });
const ok = (cond, name, cls, detail) => H.assert(!!cond, `${name} [${cls}]`, detail);
const STEP_RE = process.env.R595_STEP ? new RegExp(process.env.R595_STEP) : null;
async function step(name, cls, fn) { if (STEP_RE && !STEP_RE.test(name)) return; try { await fn(); } catch (e) { H.assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); } }
const LIB = path.join(__dirname, 'lib');
const CLOCK = path.join(LIB, 'c4-test-clock.js');
const D0 = H.tmpDir('r595-lp');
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

// ── 商品 ──
const P = { rs: 921, rs2: 923, plain: 911, hid: 922, xs: 926 };
const HEART = '古法冷拌麻油豬心';
const XSSNAME = '<img src=x onerror=window.__xss=1>雞翅';
const PRODUCTS = [
  [911, '分流一般品', 0, 'available', { quota: 100, price: 10 }],
  [921, HEART, 1, 'available', { quota: 100, price: 25 }],
  [922, '分流隱藏品', 2, 'available', { quota: 100, price: 35, show_on_line: 0 }],
  [923, '通知鳳爪', 3, 'available', { quota: 100, price: 45 }],
  [926, XSSNAME, 4, 'available', { quota: 100, price: 55 }],
];
const RT = { a: 'r595TrackA000000001', b: 'r595TrackB000000001', c: 'r595TrackC000000001', h: 'r595TrackH000000001', x: 'r595TrackX000000001' };
let D1 = '';
const seed = (db) => {
  const set = (k, v) => db.run('INSERT OR REPLACE INTO settings (store_id,key,value) VALUES (?,?,?)', [STORE, k, String(v)]);
  set('line_payment_linepay_enabled', '0');
  db.run("UPDATE products SET line_preorder_enabled=1, line_preorder_daily=2000 WHERE store_id='store_001' AND id BETWEEN 911 AND 926");
};
const envFor = () => ({ __nodeArgs: ['-r', CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), '-r', path.join(LIB, 'c54-linepay-mock.js')],
  C4_CLOCK_OFFSET_MS: String(OFF), C51_LINEPAY_CTRL: LP.ctrl, C51_LINEPAY_STATE: LP.state, C51_LINEPAY_LOG: LP.log, C51_LINEPAY_REAL: LP.real, C53_LINEPAY_UNEXPECTED: LP.unexpected });

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 補貨通知依購物車狀態分流與再次開啟 驗收 ══════════');
  console.log('受測程式：' + H.ROOT + '；測試時鐘位移 ' + OFF + ' ms（台北 D 11:00）');
  D1 = C45.twDate(1);
  const C = await C45.boot('r595', { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout' }, seed, env: envFor() });
  const dbq = async (sql, params) => { await sleep(150); for (let i = 0; ; i++) { let db = null; try { db = await H.openDbFile(C.dbf); return H.q(db, sql, params); } catch (e) { if (i > 5) throw e; await sleep(300); } finally { try { if (db) db.close(); } catch {} } } };
  const editDb = async (fn) => { await C.s.stop(); await sleep(300); try { const db = await H.openDbFile(C.dbf); try { fn(db); H.saveDbFile(db, C.dbf); } finally { db.close(); } } finally { await C.restart(envFor()); C.tok = await H.login(C.s.base, STORE, 'pw001'); } };
  await editDb((db) => {
    const now = new RealDate(RealDate.now() + OFF).toISOString().replace('T', ' ').slice(0, 19);
    for (const [k, pid, n] of [['a', P.rs, '01'], ['b', P.rs, '02'], ['c', P.rs2, '03'], ['h', P.hid, '04'], ['x', P.xs, '05']]) {
      db.run(`INSERT INTO restock_notify_batches (batch_uuid, store_id, product_id, product_uuid, product_name_snapshot, fulfillment_mode, supply_date, notice_kind, message_text, link_url, message_hash, status, confirmed_at, completed_at, tracking_id)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ['00000000-0000-4000-9595-' + String(pid).padStart(10, '0') + n, STORE, pid, C45.puuid(pid), 'snap', 'takeout', C45.twDate(1), 'restock', 'msg' + k, 'https://example.invalid/', 'h595' + k, 'completed', now, now, RT[k]]);
    }
  });
  const pub = (m, p, b) => C45.pub(C.s.base, m, p, b);
  const reg = async (u, pid, qty) => { const r = await pub('POST', '/api/product-demand/register', { member_session: S(u), product_id: pid, desired_qty: qty, fulfillment_pref: 'any' }); if (!r.json || !r.json.success) throw new Error('reg ' + pid + ' ' + r.text.slice(0, 200)); };
  const regSnap = async (u) => dbq('SELECT product_id, desired_qty, status, COALESCE(settled_qty,0) AS s FROM product_demand_requests WHERE store_id=? AND line_user_id=? ORDER BY id', [STORE, u]);
  const clicksAll = async () => dbq('SELECT c.open_key, c.line_user_id, c.product_id, b.tracking_id FROM restock_notify_clicks c JOIN restock_notify_batches b ON b.batch_uuid=c.batch_uuid WHERE c.store_id=? ORDER BY c.id', [STORE]);
  const clicksOf = async (u, rt) => (await clicksAll()).filter((x) => x.line_user_id === u && (!rt || x.tracking_id === rt));
  const ordersN = async () => (await dbq('SELECT COUNT(*) AS n FROM orders WHERE store_id=?', [STORE]))[0].n;
  const pageUrl = (extra) => `${C.s.base}/line-order.html?store_id=${STORE}${extra || ''}`;
  const innerQs = (pid, rt) => `?store_id=${STORE}&product_ref=${C45.puuid(pid)}&src=restock&m=takeout&d=${D1}${rt ? '&rt=' + rt : ''}`;
  const liffState = (pid, rt) => encodeURIComponent(innerQs(pid, rt));
  let seq = 0;
  // 通知連結的四種到達形式（第二次點擊與第一次使用同一種形式）
  const LINK = {
    outer: (pid, rt) => `${C.s.base}/line-order.html${innerQs(pid, rt)}`,
    outer_cb: (pid, rt, code) => `${C.s.base}/line-order.html${innerQs(pid, rt)}&code=${code || ('OCB' + (++seq) + 'x')}&state=ost${++seq}abcdef&liffClientId=2000000000&liffRedirectUri=x`,
    primary: (pid, rt) => `${C.s.base}/line-order.html?liff.state=${liffState(pid, rt)}`,
    state_cb: (pid, rt, code) => `${C.s.base}/line-order.html?store_id=${STORE}&code=${code || ('SCB' + (++seq) + 'x')}&state=sst${++seq}abcdef&liffClientId=2000000000&liffRedirectUri=x&liff.state=${liffState(pid, rt)}`,
  };
  const M = {}; for (let i = 1; i <= 60; i++) M[i] = U(500 + i);

  if (!chromium) { ok(false, 'BR0 瀏覽器工具不可用（未授權或未安裝），不得以其他方式替代', 'G'); }
  else {
    const browser = await chromium.launch(C45.launchOpts());
    const errs = []; const blocked = [];
    const SKEY = 'line_member_session_' + STORE, CKEY = 'line_order_cart_' + STORE;
    const sessVal = (u) => JSON.stringify({ member_session: S(u), display_name: '測試會員', is_friend: true, expires_at: RealDate.now() + OFF + 6 * 3600e3 });
    const cartVal = (map, extra) => JSON.stringify(Object.assign({ version: 1, store_id: STORE, cart: map, order_mode: 'takeout', pickup_date: '', pickup_time: '', cart_created_at: RealDate.now() + OFF, cart_updated_at: RealDate.now() + OFF }, extra || {}));
    const shot = async (page, name) => { try { await page.screenshot({ path: path.join(SHOT_DIR, name) }); } catch (e) {} };
    const until = async (fn, ms = 8000) => { const t0 = RealDate.now(); for (;;) { let v = null; try { v = await fn(); } catch (e) { v = null; } if (v) return v; if (RealDate.now() - t0 > ms) return null; await sleep(150); } };
    async function openPage(opts = {}) {
      const context = opts.context || await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      if (!opts.context) {
        await context.addInitScript((off) => { if (!off) return; const RD = Date; class Dd extends RD { constructor(...a) { if (a.length === 0) super(RD.now() + off); else super(...a); } static now() { return RD.now() + off; } } window.Date = Dd; }, OFF);
        await context.addInitScript((hold) => {
          try { const sub = crypto.subtle; const orig = sub.digest.bind(sub); window.__dg = { calls: 0, pending: 0 };
            sub.digest = function (a, d) { window.__dg.calls++; let off = false; try { off = sessionStorage.getItem('__dg_off') === '1'; } catch (e) {}
              if (!hold || off) return orig(a, d);
              window.__dg.pending++;
              return new Promise((res, rej) => { window.__dgRelease = () => { window.__dg.pending--; orig(a, d).then(res, rej); }; }); };
          } catch (e) {} }, !!opts.holdDigest);
        await context.addInitScript(([skey, sess, ckey, cartv, liff]) => { window.__R593_LIFF = liff || {}; window.__C54_POLL_MS = 600000; try { if (!localStorage.getItem('__r595seed')) { localStorage.setItem('__r595seed', '1'); if (sess) localStorage.setItem(skey, sess); if (cartv) localStorage.setItem(ckey, cartv); } } catch (e) {} }, [SKEY, opts.u ? sessVal(opts.u) : '', CKEY, opts.cart || '', opts.liff || { mode: 'cb_no_redirect' }]);
      }
      const page = await context.newPage();
      const st = { events: [], held: [], hold: null, fail: null };
      await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => { blocked.push(route.request().url().slice(0, 80)); return route.abort(); });
      await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: SDK2 }));
      await page.route(/\/api\//, async (route) => {
        const rq = route.request();
        if (st.hold && st.hold(rq)) { st.held.push(route); return; }
        if (st.fail) { const f = st.fail(rq); if (f) return f === 'abort' ? route.abort() : route.fulfill(f); }
        return route.continue();
      });
      page.on('pageerror', (e) => errs.push((opts.tag || 'page') + ':' + e.message));
      page.on('dialog', (dl) => dl.accept());
      page.on('request', (r) => { const u = r.url(); if (/\/api\/analytics\/events/.test(u) && r.method() === 'POST') { try { const b = JSON.parse(r.postData() || '{}'); st.events.push({ name: b.event_name, pid: Number(b.product_id), qty: Number(b.quantity) }); } catch (e) {} } });
      if (opts.url) { await page.goto(opts.url, { waitUntil: 'domcontentloaded' }); await ready({ page }); await sleep(opts.wait || 800); }
      return { context, page, st };
    }
    const ready = async (A) => A.page.waitForFunction(() => typeof openCartSheet === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {});
    const release = async (A, fn) => { for (const h of A.st.held.splice(0)) { try { if (fn) await fn(h); else await h.continue(); } catch (e) {} } };
    const go = async (A, url) => { await A.page.goto(url, { waitUntil: 'domcontentloaded' }); await ready(A); };
    // 畫面狀態（實際 DOM）
    const ui = (A) => A.page.evaluate(() => {
      const ov = document.getElementById('demandOverlay'); const shown = !!(ov && ov.classList.contains('show'));
      const s = (typeof _demandSheetState !== 'undefined' && _demandSheetState) || null;
      const cs = document.getElementById('cartSheet');
      const t = (id) => ((document.getElementById(id) || {}).innerText || '').replace(/\s+/g, ' ').trim();
      return { list: shown && !!(s && s.view === 'list'), restock: !!(s && s.restock), rows: shown ? Array.from(document.querySelectorAll('#dmList .dm-list-item')).map((r) => Number(r.dataset.pid)) : [],
        pinPid: Number(((document.querySelector('.dm-restock-pin') || {}).dataset || {}).pid || 0), loading: !!document.getElementById('dmListLoading'), login: !!document.getElementById('dmLoginBtn'), note: t('dmRestockNote'),
        cart: !!(cs && cs.classList.contains('show')), stage: (typeof cartUIStage !== 'undefined') ? cartUIStage : '', qty: Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])),
        cnTitle: t('restockCartNoticeTitle'), cnText: t('restockCartNoticeText'), cnHtml: ((document.getElementById('restockCartNoticeText') || {}).innerHTML || ''), bundleHint: !!document.getElementById('c62BundleResult'),
        notice: t('restockNotice'), entryBtn: t('restockOpenListBtn'), recov: !!document.getElementById('recoveryNoticeOverlay'), detail: !!document.querySelector('.pdm-overlay.pdm-open'),
        mode: (typeof currentMode !== 'undefined') ? currentMode : '', pDate: ((document.getElementById('pDate') || {}).value || ''), xss: !!window.__xss };
    });
    const land = async (A, ms = 14000) => (await until(async () => { const x = await ui(A); return (x.cart || (x.list && !x.loading && (x.rows.length || x.login || x.note))) ? x : null; }, ms)) || await ui(A);
    const diag = (A) => A.page.evaluate(() => { const d = window.__RESTOCK_LINK_DIAG__ || {}; return { entry: d.entry || '', nav: d.nav || '', attempt: d.attempt || '', phase: d.phase || '', dest: d.dest || '', fallback: d.fallback || '', stages: (d.stages || []).slice() }; });
    const rec = (A) => A.page.evaluate((k) => { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch (e) { return 'bad'; } }, 'restock_link_opened_' + STORE);
    const stored = (A) => A.page.evaluate((k) => { const s = JSON.parse(localStorage.getItem(k) || 'null') || {}; return { cart: s.cart || {}, mode: s.order_mode || '', date: s.pickup_date || '' }; }, CKEY);
    const evN = (A, name) => A.st.events.filter((e) => e.name === name).length;
    const cartEvs = (A) => A.st.events.filter((e) => ['add_to_cart', 'remove_from_cart', 'checkout_click', 'begin_checkout', 'purchase', 'add_payment_info'].includes(e.name)).map((e) => e.name);
    const settle = async () => { await sleep(2500); };
    const cartClose = async (A) => { await A.page.click(`#cartSheet button[onclick="closeSheet('cartSheet')"]`, { timeout: 2000 }).catch(async () => { await A.page.evaluate(() => closeSheet('cartSheet')); }); await sleep(400); };
    const cartBar = async (A) => { await A.page.click('#cartBar', { timeout: 2000 }).catch(async () => { await A.page.evaluate(() => openCartSheet()); }); await sleep(700); };
    const cartStep = async (A, pid, d, n = 1) => { for (let i = 0; i < n; i++) { await A.page.click(`#cartItems button[onclick="chgQty(${pid},${d > 0 ? 1 : -1})"]`, { timeout: 2000 }).catch(() => {}); await sleep(150); } await sleep(300); };
    const closeList = async (A) => { await A.page.click('#dmClose', { timeout: 2000 }).catch(() => {}); await sleep(400); };
    const openHeaderList = async (A) => { await A.page.click('#myDemandsBtn', { timeout: 2000 }).catch(async () => { await A.page.evaluate(() => document.getElementById('myDemandsBtn').click()); }); await sleep(600); };
    const det = (A) => A.page.evaluate(() => !!document.querySelector('.pdm-overlay.pdm-open'));
    const openDetailByCard = async (A, pid) => { await A.page.evaluate((id) => { const c = document.getElementById('pc-' + id); if (c) c.scrollIntoView({ block: 'center' }); }, pid);
      await A.page.click(`#pc-${pid} .prod-name`).catch(async () => { await A.page.evaluate((id) => openProductDetail(id, { entry: 'card' }), pid); });
      await until(async () => det(A), 4000); await sleep(400); };
    const detailAdd = async (A) => { await A.page.click('.pdm-overlay.pdm-open .pdm-add-btn', { timeout: 2000 }).catch(() => {}); await sleep(1500); };
    const closeDetail = async (A) => { await A.page.click('.pdm-overlay.pdm-open .pdm-close', { timeout: 1500 }).catch(() => {}); await A.page.evaluate(() => { try { ProductDetailModal.close(); } catch (e) {} }); await sleep(400); };
    // 清單「一起加入」實際點擊（勾選本次商品；需要選日期時選第一個）→ 購物車開啟
    async function bundleAdd(A, pid) {
      await A.page.click('#dmBundleBtn', { timeout: 3000 }).catch(() => {});
      await until(async () => A.page.evaluate(() => !!(document.getElementById('dbSubmit') || document.querySelector('.db-date-btn'))), 6000);
      for (let i = 0; i < 4; i++) {
        const s = await A.page.evaluate((id) => { const chk = document.querySelector('.db-chk[data-pid="' + id + '"]'); return { date: !!document.querySelector('.db-date-btn'), chk: !!chk, checked: !!(chk && chk.checked), dis: chk ? chk.disabled : null }; }, pid);
        if (s.date && (!s.chk || s.dis)) { await A.page.click('.db-date-btn', { timeout: 1500 }).catch(() => {}); await sleep(500); continue; }
        if (s.chk && !s.checked && !s.dis) { await A.page.click(`.db-chk[data-pid="${pid}"]`).catch(() => {}); await sleep(200); }
        await A.page.click('#dbSubmit', { timeout: 1500 }).catch(() => {});
        if (await until(async () => (await ui(A)).cart, 4000)) return true;
      }
      return false;
    }
    // 數位時鐘條件下，畫面停在哪一個階段（基準重現用）
    const snapshot = async (A, tag) => { const v = await ui(A); const d = await diag(A); const r = await rec(A); await shot(A.page, tag + '.png');
      return { screen: v.cart ? 'cart' : (v.list ? 'list' : (v.entryBtn ? 'entry' : 'none')), qty: v.qty, cnText: v.cnText, entry: d.entry, nav: d.nav, attempt: d.attempt, phase: d.phase, dest: d.dest,
        stages: d.stages.filter((s) => !/^(liff_init|liff_init_done|product_ref_fetch|url_cleanup)$/.test(s)).slice(-14), rec: r && r !== 'bad' ? { st: r.st || '(legacy)', a: r.a ? 'yes' : 'no', cb: r.cb ? r.cb.slice(0, 3) : '' } : null }; };

    try {
      // ═══════════════ RP／B8／B9／A5：手機流程（四種到達形式）＝基準重現＋候選版驗收 ═══════════════
      //   未加入 → 點通知開清單 → 清單「一起加入」→ 購物車減到 4 份 → 關閉 → 同一分頁再次點同一則通知（同一種形式、新的回呼）
      //   → 應開購物車、維持 4 份 → 關閉 → 再點一次仍開購物車 → 移除商品 → 再點通知回到清單
      const RP = {};
      const forms = [['RP1', 'outer'], ['RP2', 'outer_cb'], ['RP3', 'primary'], ['RP4', 'state_cb']];
      for (let fi = 0; fi < forms.length; fi++) {
        const [tag, form] = forms[fi];
        await step(tag, 'RP', async () => {
          const u = M[1 + fi]; await reg(u, P.rs, 7);
          const A = await openPage({ tag, u });
          await go(A, LINK[form](P.rs, RT.a)); const v1 = await land(A); await settle();
          const s1 = await snapshot(A, tag.toLowerCase() + '_1st');
          const added = v1.list ? await bundleAdd(A, P.rs) : false;
          const afterBundle = await ui(A);
          const now = afterBundle.qty[P.rs] || 0; if (now > 4) await cartStep(A, P.rs, -1, now - 4);
          const q4 = (await ui(A)).qty[P.rs]; await cartClose(A);
          const c1 = (await clicksOf(u, RT.a)).length; const r0 = await regSnap(u); const o0 = await ordersN();
          const ev0 = A.st.events.length;
          await go(A, LINK[form](P.rs, RT.a)); const v2 = await land(A); await settle();
          const s2 = await snapshot(A, tag.toLowerCase() + '_2nd');
          const c2 = (await clicksOf(u, RT.a)).length; const r1 = await regSnap(u); const o1 = await ordersN();
          const ev2 = A.st.events.slice(ev0);
          RP[tag] = { form, first: s1, second: s2, bundleAdded: added, bundleHint: afterBundle.bundleHint, q4, clicks: [c1, c2] };
          ok(v1.list && v1.pinPid === P.rs && added && q4 === 4 && c1 === 1, `${tag}a [BR][DB] (${form}) 第一次點通知開清單並置頂；清單「一起加入」後購物車減到 4 份（前置）`, 'G', JSON.stringify({ s1, v1: { list: v1.list, rows: v1.rows, pin: v1.pinPid }, added, q4, c1 }));
          ok(v2.cart && !v2.list && v2.qty[P.rs] === 4 && JSON.stringify(r1) === JSON.stringify(r0) && o1 === o0 && c2 === c1 + 1
            && !ev2.some((e) => ['add_to_cart', 'remove_from_cart', 'checkout_click', 'begin_checkout'].includes(e.name)),
            `${tag}b [BR][DB][EV] (${form}) 同一分頁再次主動點同一則通知：開購物車、維持 4 份（不補成 7、登記 7 不變、無訂單、無加減購事件），新開啟計 1 次`, 'N', JSON.stringify({ s2, c1, c2 }));
          // B9：關閉購物車後再點一次 → 仍開購物車
          await cartClose(A);
          await go(A, LINK[form](P.rs, RT.a)); const v3 = await land(A); await settle(); const c3 = (await clicksOf(u, RT.a)).length;
          ok(v3.cart && v3.qty[P.rs] === 4 && c3 === c2 + 1, `${tag}c [BR][DB] (${form}) 關閉購物車後再次點同通知：仍開購物車（4 份），再計 1 次`, 'N', JSON.stringify({ screen: v3.cart ? 'cart' : (v3.list ? 'list' : 'none'), c3 }));
          // A5：移除商品後再點 → 回到清單
          if (!v3.cart) await cartBar(A);
          await cartStep(A, P.rs, -1, 4); await cartClose(A);
          await go(A, LINK[form](P.rs, RT.a)); const v4 = await land(A); await settle();
          ok(v4.list && v4.pinPid === P.rs && !v4.cart, `${tag}d [BR] (${form}) 從購物車移除該商品後再點通知：回到清單並置頂`, form === 'outer_cb' ? 'N' : 'G', JSON.stringify({ screen: v4.cart ? 'cart' : (v4.list ? 'list' : 'none') }));
          await A.context.close();
        });
      }
      await step('RP5', 'RP', async () => {
        // 新分頁（sessionStorage 全新、localStorage 共用購物車）再次點同通知
        const u = M[5]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'RP5', u, url: LINK.outer(P.rs, RT.a) }); const v1 = await land(A); await settle();
        const added = await bundleAdd(A, P.rs); const now = (await ui(A)).qty[P.rs] || 0; if (now > 4) await cartStep(A, P.rs, -1, now - 4); await cartClose(A);
        const B = await openPage({ tag: 'RP5b', context: A.context }); await go(B, LINK.outer(P.rs, RT.a)); const v2 = await land(B); await settle();
        const s2 = await snapshot(B, 'rp5_2nd'); RP.RP5 = { form: 'outer_new_tab', second: s2 };
        ok(v1.list && added && v2.cart && v2.qty[P.rs] === 4, 'RP5 [BR] 新分頁再次點同通知（購物車共用、分頁紀錄全新）：開購物車、4 份', 'N', JSON.stringify({ s2 }));
        await A.context.close();
      });
      await step('RPX', 'RP', async () => { ok(true, 'RPX [DG] 基準重現紀錄（導航種類／入口／attempt／階段／去重紀錄）', 'RP', JSON.stringify(RP)); });

      // ═══════════════ A：分流 ═══════════════
      await step('A1', 'G', async () => {
        const u = M[11]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'A1', u, url: LINK.outer(P.rs, RT.a) }); const v = await land(A); await settle();
        const d = await diag(A); const c = (await clicksOf(u, RT.a)).length;
        ok(v.list && v.pinPid === P.rs && v.rows[0] === P.rs && !v.cart && c === 1 && d.stages.includes('list_shown') && evN(A, 'view_cart') === 0,
          'A1 [BR][DB][DG] 購物車沒有本次商品：開「我的補貨登記」並置頂；list_shown；不送 view_cart；計 1 次', 'G', JSON.stringify({ v: { list: v.list, pin: v.pinPid }, c, st: d.stages.slice(-6) }));
        await A.context.close();
      });
      let A2ctx = null;
      await step('A2', 'N', async () => {
        const u = M[12]; await reg(u, P.rs, 4);
        const A = await openPage({ tag: 'A2', u, cart: cartVal({ [P.rs]: 4 }), url: LINK.outer(P.rs, RT.a) }); const v = await land(A); await settle();
        const d = await diag(A); const r = await rec(A); const c = await clicksOf(u, RT.a);
        await shot(A.page, 'a2_cart_routed.png');
        ok(v.cart && v.stage === 'cart' && !v.list && v.qty[P.rs] === 4, 'A2 [BR] 購物車已有本次商品 4 份：開購物車摘要（不是結帳階段），維持 4 份，不開清單', 'N', JSON.stringify({ cart: v.cart, stage: v.stage, list: v.list, qty: v.qty }));
        // D20：提示文案
        ok(v.cnTitle === '本次通知商品已在購物車' && v.cnText === `${HEART} 4 份，請確認數量後再前往結帳。` && !/已加入|加入成功/.test(v.cnTitle + v.cnText) && !v.bundleHint,
          'D20a [BR] 購物車提示「本次通知商品已在購物車／古法冷拌麻油豬心 4 份，請確認數量後再前往結帳。」，不使用「已加入」文案', 'N', JSON.stringify({ t: v.cnTitle, x: v.cnText }));
        // D21：事件與紀錄（購物車路徑）
        ok(evN(A, 'view_cart') === 1 && cartEvs(A).length === 0 && d.stages.includes('cart_shown') && !d.stages.includes('list_shown') && r && r.st === 'shown' && r.a && c.length === 1,
          'D21a [EV][DG][DB] 購物車路徑：view_cart 1 次；不送加減購／結帳事件；cart_shown（不偽造 list_shown）；同一 attempt 記為已顯示；開啟計 1 次', 'N', JSON.stringify({ vc: evN(A, 'view_cart'), ce: cartEvs(A), st: d.stages.slice(-6), rec: r && { st: r.st, a: !!r.a }, c: c.length }));
        A2ctx = { A, u };
      });
      await step('A7', 'N', async () => {
        if (!A2ctx) throw new Error('A2 未完成');
        const { A } = A2ctx;
        await cartStep(A, P.rs, +1, 1); const v1 = await ui(A); const s1 = await stored(A);
        const card1 = await A.page.evaluate((id) => Number(((document.querySelector('#pc-' + id + ' .qnum') || {}).textContent || '0').trim()), P.rs);
        await cartStep(A, P.rs, -1, 2); const v2 = await ui(A); const s2 = await stored(A);
        const card2 = await A.page.evaluate((id) => Number(((document.querySelector('#pc-' + id + ' .qnum') || {}).textContent || '0').trim()), P.rs);
        await cartClose(A); await openDetailByCard(A, P.rs);
        const detQty = await A.page.evaluate(() => Number(((document.querySelector('.pdm-overlay.pdm-open .pdm-qty-num') || {}).textContent || '').trim() || NaN));
        const detTxt = '';
        await closeDetail(A);
        ok(v1.qty[P.rs] === 5 && s1.cart[P.rs] === 5 && card1 === 5 && v1.cnText === `${HEART} 5 份，請確認數量後再前往結帳。`
          && v2.qty[P.rs] === 3 && s2.cart[P.rs] === 3 && card2 === 3 && v2.cnText === `${HEART} 3 份，請確認數量後再前往結帳。` && detQty === 3,
          'A7／D20b [BR][ST] 由通知開啟的購物車可正常加減：4→5→3，購物車、保存資料、商品卡數字同步，提示份數跟著更新（不顯示舊份數）；詳情顯示 3', 'N', JSON.stringify({ v1: v1.qty, s1: s1.cart, card1, n1: v1.cnText, v2: v2.qty, card2, n2: v2.cnText, detQty }));
        // D20c：關閉後提示不殘留；之後由購物車列自行開啟不顯示通知提示
        await cartBar(A); const v3 = await ui(A);
        ok(v3.cart && !v3.cnText, 'D20c [BR] 關閉購物車後由購物車列自行開啟：不殘留本次通知提示（基準沒有此提示，屬當然通過）', 'G', JSON.stringify({ cart: v3.cart, cn: v3.cnText }));
        await cartClose(A); await A.context.close();
      });
      await step('A3', 'N', async () => {
        const res = [];
        for (const [i, q] of [[13, 4], [14, 1]]) {
          const u = M[i]; await reg(u, P.rs, 7);
          const A = await openPage({ tag: 'A3' + q, u, cart: cartVal({ [P.rs]: q, [P.plain]: 2 }) });
          await go(A, pageUrl()); await sleep(800); const s0 = await stored(A); const r0 = await regSnap(u); const o0 = await ordersN(); A.st.events.length = 0;
          await go(A, LINK.outer(P.rs, RT.a)); const v = await land(A); await settle();
          const s1 = await stored(A); const r1 = await regSnap(u); const o1 = await ordersN();
          res.push({ q, cart: v.cart, list: v.list, qty: v.qty[P.rs], plain: v.qty[P.plain], s0: s0.cart, s1: s1.cart, reg: r1.map((x) => x.desired_qty), same: JSON.stringify(r0) === JSON.stringify(r1), o: [o0, o1], ev: cartEvs(A), cn: v.cnText });
          await A.context.close();
        }
        ok(res.every((x) => x.cart && !x.list && x.qty === x.q && x.plain === 2 && JSON.stringify(x.s0) === JSON.stringify(x.s1) && x.same && x.reg[0] === 7 && x.o[0] === x.o[1] && x.ev.length === 0 && x.cn === `${HEART} ${x.q} 份，請確認數量後再前往結帳。`),
          'A3／D18 [BR][ST][DB][EV] 登記 7、購物車 4 或 1：都開購物車並保留原份數（不補足差額、不重複加入、不改其他商品）；登記與訂單不變；無加減購事件', 'N', JSON.stringify(res));
      });
      await step('A4', 'G', async () => {
        const u = M[15]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'A4', u, cart: cartVal({ [P.rs2]: 2, [P.plain]: 1 }), url: LINK.outer(P.rs, RT.a) }); const v = await land(A); await settle();
        ok(v.list && v.pinPid === P.rs && !v.cart && v.qty[P.rs2] === 2, 'A4 [BR] 購物車只有其他商品：仍開清單並置頂本次商品（不因購物車有東西而開購物車）', 'G', JSON.stringify({ list: v.list, cart: v.cart, pin: v.pinPid }));
        await A.context.close();
      });
      await step('A6', 'N', async () => {
        // 同一商品由商品詳情（一般選購）加入：與清單「一起加入」（RP1～RP4）同樣開購物車
        const u = M[16]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'A6', u, url: pageUrl() });
        await openDetailByCard(A, P.rs); await detailAdd(A); await closeDetail(A); await cartClose(A);
        const q = (await ui(A)).qty[P.rs] || 0;
        await go(A, LINK.outer(P.rs, RT.a)); const v = await land(A); await settle();
        ok(q > 0 && v.cart && !v.list && v.qty[P.rs] === q && v.cnText === `${HEART} ${q} 份，請確認數量後再前往結帳。`, 'A6 [BR] 由商品詳情（一般選購）加入的同一商品：同樣開購物車、份數不變（與一起加入一致）', 'N', JSON.stringify({ q, cart: v.cart, list: v.list, qty: v.qty }));
        await A.context.close();
      });
      await step('D20d', 'N', async () => {
        // 商品名稱安全轉義、換會員後提示不殘留
        const u = M[17]; await reg(u, P.xs, 2);
        const A = await openPage({ tag: 'D20d', u, cart: cartVal({ [P.xs]: 2 }), url: LINK.outer(P.xs, RT.x) }); const v = await land(A); await settle();
        await A.page.evaluate(([k, v2]) => localStorage.setItem(k, v2), [SKEY, sessVal(M[18])]); await sleep(400);
        const v2 = await ui(A);
        ok(v.cart && v.cnText === `${XSSNAME} 2 份，請確認數量後再前往結帳。` && /&lt;img/.test(v.cnHtml) && !v.xss && !v2.cnText,
          'D20d [BR] 商品名稱含 HTML 時提示以純文字顯示（不執行）；換成另一位會員後提示立即移除', 'N', JSON.stringify({ cart: v.cart, cn: v.cnText, html: v.cnHtml.slice(0, 80), xss: v.xss, after: v2.cnText }));
        await A.context.close();
      });

      // ═══════════════ B：再次開啟與去重 ═══════════════
      await step('B10', 'G', async () => {
        const u = M[21]; await reg(u, P.rs, 4);
        const A = await openPage({ tag: 'B10', u, cart: cartVal({ [P.rs]: 4 }) });
        const url = LINK.outer_cb(P.rs, RT.a, 'B10SAMECODE001x');
        await go(A, url); const v0 = await land(A); await settle(); const c0 = (await clicksOf(u, RT.a)).length;
        await cartClose(A);
        await A.page.reload({ waitUntil: 'domcontentloaded' }); await ready(A); const v1 = await land(A, 7000); await settle(); const c1 = (await clicksOf(u, RT.a)).length; const d1 = await diag(A);
        await go(A, url); const v2 = await land(A, 7000); await settle(); const c2 = (await clicksOf(u, RT.a)).length; const d2 = await diag(A);
        await go(A, pageUrl()); await A.page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {}); await ready(A); const v3 = await land(A, 7000); await settle(); const c3 = (await clicksOf(u, RT.a)).length;
        const scr = (v) => v.cart ? 'cart' : (v.list ? 'list' : 'none');
        ok((v0.cart || v0.list) && c0 === 1 && scr(v1) === 'none' && scr(v2) === 'none' && scr(v3) === 'none' && c1 === 1 && c2 === 1 && c3 === 1,
          'B10 [BR][DB] 同一次開啟的重新整理、同一個登入回呼重送、返回：不重複搶開購物車或清單、不重複計數', 'G', JSON.stringify({ v0: scr(v0), v1: scr(v1), v2: scr(v2), v3: scr(v3), c: [c0, c1, c2, c3], nav1: d1.nav, nav2: d2.nav, st2: d2.stages.slice(-5) }));
        await A.context.close();
      });
      await step('B11', 'G', async () => {
        const u = M[22]; await reg(u, P.rs, 4); await reg(u, P.rs2, 2);
        const A = await openPage({ tag: 'B11', u, cart: cartVal({ [P.rs]: 4 }) });
        await go(A, LINK.outer_cb(P.rs, RT.a)); const v0 = await land(A); await settle(); await cartClose(A);
        await go(A, LINK.outer_cb(P.rs, RT.b)); const v1 = await land(A); await settle(); await cartClose(A);
        await go(A, LINK.outer_cb(P.rs2, RT.c)); const v2 = await land(A); await settle();
        const cb = (await clicksOf(u, RT.b)).length, cc = (await clicksOf(u, RT.c)).length;
        ok((v0.cart || v0.list) && (v1.cart || v1.list) && v2.list && v2.pinPid === P.rs2 && cb === 1 && cc === 1,
          'B11 [BR][DB] 舊通知已完成後：不同通知批次（同商品）與不同商品的通知都不被舊紀錄擋住，各計 1 次（不同商品未加入 → 清單）', 'G', JSON.stringify({ v0: v0.cart ? 'cart' : v0.list ? 'list' : 'none', v1: v1.cart ? 'cart' : v1.list ? 'list' : 'none', v2: { list: v2.list, pin: v2.pinPid }, cb, cc }));
        await A.context.close();
      });

      // ═══════════════ C：等待與身分 ═══════════════
      await step('C12a', 'N', async () => {
        // 購物車延遲還原（Recovery）：還原期間不判斷；還原結果放入本次商品 → 依結果開購物車（還原已開的購物車上加提示，不重開）
        const u = M[31]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'C12a', u });
        let restoreCalls = 0;
        A.st.hold = (rq) => /\/api\/cart-recovery\/restore/.test(rq.url());
        await go(A, LINK.outer(P.rs, RT.a) + '&recovery_token=rt_fake_r595_token');
        await until(async () => A.st.held.length > 0, 15000); await sleep(2500);
        const v0 = await ui(A); const d0 = await diag(A);
        A.st.hold = null;
        await release(A, (h) => { restoreCalls++; return h.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, resume_type: 'cart', cart: { items: [{ product_id: P.rs, qty: 4 }] } }) }); });
        await land(A); const v1 = (await until(async () => { const x = await ui(A); return x.cart && x.cnText ? x : null; }, 10000)) || await ui(A); await settle(); const d1 = await diag(A); const c = (await clicksOf(u, RT.a)).length;
        ok(restoreCalls === 1 && !v0.cart && !v0.list && v1.cart && !v1.list && v1.qty[P.rs] === 4 && v1.cnText === `${HEART} 4 份，請確認數量後再前往結帳。` && c === 1,
          'C12a [BR][DB] 購物車延遲還原：還原中不開任何畫面；還原後購物車有本次商品 4 份 → 購物車並顯示提示，計 1 次', 'N', JSON.stringify({ v0: { cart: v0.cart, list: v0.list, phase: d0.phase }, v1: { cart: v1.cart, list: v1.list, qty: v1.qty, cn: v1.cnText, entry: v1.entryBtn }, st: d1.stages.slice(-6), c }));
        await A.context.close();
      });
      await step('C12b', 'G', async () => {
        // 還原失敗：購物車只有其他商品 → 說明後回到清單（不因購物車有其他商品而開購物車）
        const u = M[32]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'C12b', u, cart: cartVal({ [P.rs2]: 2 }) });
        A.st.fail = (rq) => /\/api\/cart-recovery\/restore/.test(rq.url()) ? { status: 200, contentType: 'application/json', body: JSON.stringify({ success: false, reason: 'expired' }) } : null;
        await go(A, LINK.outer(P.rs, RT.a) + '&recovery_token=rt_fake_r595_token2');
        await until(async () => (await ui(A)).recov, 15000); const v0 = await ui(A);
        await A.page.click('#recoveryNoticeCloseBtn').catch(() => {});
        const v1 = await land(A); await settle();
        ok(v0.recov && v1.list && v1.pinPid === P.rs && !v1.cart, 'C12b [BR] 還原失敗（購物車只有其他商品）：先顯示還原說明，關閉後開清單，不開購物車', 'G', JSON.stringify({ recov: v0.recov, list: v1.list, cart: v1.cart }));
        await A.context.close();
      });
      await step('C13a', 'N', async () => {
        // 等待商品對照期間顧客自行開商品詳情加入本次商品並關閉：晚到回應不搶開；入口按下當下判斷 → 購物車
        const u = M[33]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'C13a', u });
        A.st.hold = (rq) => /product-ref/.test(rq.url());
        // 既有商品對照等待上限 6 秒：顧客操作須在上限內完成（逾時會依既有規則改開清單並說明，見 refFail）
        await go(A, LINK.outer(P.rs, RT.a)); await until(async () => A.st.held.length > 0, 12000); const t0 = RealDate.now();
        await openDetailByCard(A, P.rs); await A.page.click('.pdm-overlay.pdm-open .pdm-add-btn', { timeout: 2000 }).catch(() => {}); await sleep(600); await closeDetail(A);
        const q = (await ui(A)).qty[P.rs] || 0; const userMs = RealDate.now() - t0;
        A.st.hold = null; await release(A); await sleep(3500);
        const v0 = await ui(A); const c0 = (await clicksOf(u, RT.a)).length; const refFail = (await A.page.evaluate(() => (window.__RESTOCK_LINK_DIAG__ || {}).ref_fail || ''));
        await A.page.click('#restockOpenListBtn', { timeout: 2000 }).catch(() => {}); const v1 = await land(A, 6000); await settle(); const c1 = (await clicksOf(u, RT.a)).length;
        ok(q > 0 && !v0.cart && !v0.list && v0.entryBtn === '查看購物車' && c0 === 0 && v1.cart && v1.qty[P.rs] === q && v1.cnText && c1 === 1,
          'C13a [BR][DB] 等待中顧客自行開詳情加入本次商品後關閉：晚到回應不搶開；顯示入口「查看購物車」，按下開購物車並計 1 次', 'N', JSON.stringify({ q, userMs, refFail, v0: { cart: v0.cart, list: v0.list, btn: v0.entryBtn }, c0, v1: { cart: v1.cart, list: v1.list, cn: v1.cnText }, c1 }));
        await A.context.close();
      });
      await step('C13b', 'G', async () => {
        // 等待中購物車的本次商品被移除（實際購物車函式）→ 依最後狀態開清單
        const u = M[34]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'C13b', u, cart: cartVal({ [P.rs]: 4, [P.plain]: 1 }) });
        A.st.hold = (rq) => /product-ref/.test(rq.url());
        await go(A, LINK.outer(P.rs, RT.a)); await until(async () => A.st.held.length > 0, 12000); await sleep(300);
        await A.page.evaluate((id) => chgQty(id, -4), P.rs);
        A.st.hold = null; await release(A); const v = await land(A); await settle();
        ok(v.list && v.pinPid === P.rs && !v.cart, 'C13b [BR] 等待商品對照期間本次商品被移除：依最後狀態開清單', 'G', JSON.stringify({ list: v.list, cart: v.cart, qty: v.qty }));
        await A.context.close();
      });
      await step('C13c', 'N', async () => {
        // 等待中本次商品被加入（另一頁面、同一裝置的購物車在本頁以實際函式加入）→ 依最後狀態開購物車
        const u = M[35]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'C13c', u, cart: cartVal({ [P.plain]: 1 }) });
        A.st.hold = (rq) => /product-ref/.test(rq.url());
        await go(A, LINK.outer(P.rs, RT.a)); await until(async () => A.st.held.length > 0, 12000); await sleep(300);
        await A.page.evaluate((id) => { cart[id] = { product: allProducts.find((p) => p.id == id), qty: 2 }; updateBar(); persistCart(); }, P.rs);
        A.st.hold = null; await release(A); const v = await land(A); await settle();
        ok(v.cart && !v.list && v.qty[P.rs] === 2, 'C13c [BR] 等待商品對照期間本次商品進入購物車：依最後狀態開購物車（2 份）', 'N', JSON.stringify({ list: v.list, cart: v.cart, qty: v.qty }));
        await A.context.close();
      });
      await step('C14a', 'G', async () => {
        // 未登入 → 清單登入入口 → 登入返回 → 接續本人清單（原有接續）
        const u = M[36]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'C14a', url: LINK.state_cb(P.rs, RT.a) }); const v0 = await land(A); await sleep(800);
        await A.page.click('#dmLoginBtn').catch(() => {}); await sleep(1200);
        const back = await A.page.evaluate(() => sessionStorage.getItem('__r590_login_redirect') || '');
        await A.page.evaluate(([k, v]) => localStorage.setItem(k, v), [SKEY, sessVal(u)]);
        await go(A, (back || '').replace(/^https?:\/\/[^/]+/, C.s.base) || pageUrl()); const v1 = await land(A, 20000); await settle();
        const c = (await clicksOf(u, RT.a)).length;
        ok(v0.list && v0.login && v1.list && v1.pinPid === P.rs && c === 1, 'C14a [BR][DB] 未登入：清單登入入口 → 登入返回後接續開本人清單並置頂，計 1 次', 'G', JSON.stringify({ v0: { list: v0.list, login: v0.login }, v1: { list: v1.list, pin: v1.pinPid }, c }));
        await A.context.close();
      });
      // 回呼摘要等待中的會員操作（Web Crypto 邊界）
      async function digestCase(tag, opts, during) {
        const A = await openPage(Object.assign({ tag, holdDigest: true }, opts));
        A.st.hold = (rq) => /product-ref/.test(rq.url());
        await A.page.goto(LINK.state_cb(P.rs, RT.a), { waitUntil: 'domcontentloaded' });
        const entered = await until(async () => A.page.evaluate(() => !!(window.__dg && window.__dg.pending > 0) && typeof _restockDeepLinkDone !== 'undefined' && _restockDeepLinkDone === true), 20000);
        const d = await during(A);
        await A.page.evaluate(() => window.__dgRelease && window.__dgRelease()); await sleep(1800);
        A.st.hold = null; await release(A); await sleep(4500);
        return { A, entered: !!entered, d };
      }
      const syncSeq = (A, ops) => A.page.evaluate(([k, ops]) => { const e0 = window._c62MemEpoch; for (const [op, v] of ops) { if (op === 'set') localStorage.setItem(k, v); else if (op === 'rm') localStorage.removeItem(k); else if (op === 'clear') localStorage.clear(); } return window._c62MemEpoch - e0; }, [SKEY, ops]);
      await step('C14b', 'N', async () => {
        const a = M[37]; await reg(a, P.rs, 7);
        const { A, entered, d } = await digestCase('C14b', { cart: cartVal({ [P.rs]: 4 }) }, (A) => syncSeq(A, [['set', sessVal(a)]]));
        const v = await ui(A); await settle(); const c = (await clicksOf(a, RT.a)).length;
        ok(entered && d === 1 && v.cart && !v.list && v.qty[P.rs] === 4 && c === 1, 'C14b [BR][DB] 匿名開始、等待中首次辨識為會員 A（購物車有本次商品）：接續開購物車，A 計 1 次', 'N', JSON.stringify({ entered, d, cart: v.cart, list: v.list, c }));
        await A.context.close();
      });
      await step('C15', 'G', async () => {
        const res = [];
        for (const [i, name, ops] of [[38, 'A→B→A', (a, b) => [['set', sessVal(b)], ['set', sessVal(a)]]], [40, 'logout', () => [['rm']]], [41, 'clear→A', (a) => [['clear'], ['set', sessVal(a)]]]]) {
          const a = M[i], b = M[i + 10]; await reg(a, P.rs, 7);
          const { A, entered, d } = await digestCase('C15' + i, { u: a, cart: cartVal({ [P.rs]: 4 }) }, (A) => syncSeq(A, ops(a, b)));
          const v = await ui(A); const r = await rec(A); const ca = (await clicksOf(a, RT.a)).length, cb = (await clicksOf(b, RT.a)).length;
          res.push({ name, entered, d, cart: v.cart, list: v.list, entry: v.entryBtn, cn: v.cnText, st: r && r.st, ca, cb });
          await A.context.close();
        }
        ok(res.every((x) => x.entered && x.d >= 1 && !x.cart && !x.list && !x.entry && !x.cn && x.st !== 'shown' && x.ca === 0 && x.cb === 0),
          'C15 [BR][DB] 等待中 A→B→A、登出、clear→A（購物車有本次商品）：舊意圖永久失效，不開購物車也不開清單、不寫 shown、不計數', 'G', JSON.stringify(res));
      });
      await step('C16a', 'N', async () => {
        const u = M[42]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'C16a', u, cart: cartVal({ [P.rs]: 4 }) });
        A.st.hold = (rq) => /product-ref/.test(rq.url());
        await go(A, LINK.outer(P.rs, RT.a)); await until(async () => A.st.held.length > 0, 12000); await sleep(300);
        await cartBar(A); await cartClose(A);
        A.st.hold = null; await release(A); await sleep(4000);
        const v = await ui(A); const c = (await clicksOf(u, RT.a)).length;
        ok(!v.cart && !v.list && v.entryBtn === '查看購物車' && c === 0, 'C16a [BR][DB] 等待中顧客自行開關購物車：晚到回應不重新搶開購物車或清單，改顯示入口「查看購物車」，不計數', 'N', JSON.stringify({ cart: v.cart, list: v.list, btn: v.entryBtn, c }));
        await A.context.close();
      });
      await step('C16b', 'G', async () => {
        const u = M[43]; await reg(u, P.rs, 7);
        const A = await openPage({ tag: 'C16b', u, cart: cartVal({ [P.rs]: 4 }) });
        A.st.hold = (rq) => /product-ref/.test(rq.url());
        await go(A, LINK.outer(P.rs, RT.a)); await until(async () => A.st.held.length > 0, 12000); await sleep(300);
        await openHeaderList(A); await closeList(A);
        A.st.hold = null; await release(A); await sleep(4000);
        const v = await ui(A); const c = (await clicksOf(u, RT.a)).length;
        ok(!v.cart && !v.list && !v.entryBtn && c === 0, 'C16b [BR][DB] 等待中顧客自行開關「我的補貨登記」：本次通知取消，不開購物車／清單、不計數', 'G', JSON.stringify({ cart: v.cart, list: v.list, btn: v.entryBtn, c }));
        await A.context.close();
      });
      await step('C17', 'G', async () => {
        const res = {};
        { // 商品對照失敗（購物車有本次商品）→ 清單說明，不開購物車
          const u = M[44]; await reg(u, P.rs, 7);
          const A = await openPage({ tag: 'C17a', u, cart: cartVal({ [P.rs]: 4 }) });
          A.st.fail = (rq) => /product-ref/.test(rq.url()) ? { status: 500, contentType: 'application/json', body: '{"success":false}' } : null;
          await go(A, LINK.outer(P.rs, RT.a)); const v = await land(A); res.refFail = { list: v.list, cart: v.cart, note: v.note }; await A.context.close();
        }
        { // 本次通知商品已不公開（隱藏）＋購物車有其他商品 → 清單說明
          const u = M[45]; await reg(u, P.rs, 7);
          const A = await openPage({ tag: 'C17b', u, cart: cartVal({ [P.rs]: 4 }) });
          await go(A, LINK.outer(P.hid, RT.h)); const v = await land(A); res.hidden = { list: v.list, cart: v.cart, note: v.note }; await A.context.close();
        }
        { // 本人資料 401（購物車只有其他商品）→ 清單（登入過期），不開購物車、不顯示別人的資料
          const u = M[46]; await reg(u, P.rs, 7);
          const A = await openPage({ tag: 'C17c', u, cart: cartVal({ [P.rs2]: 2 }) });
          A.st.fail = (rq) => /\/api\/product-demand\/mine(\?|$)/.test(rq.url()) ? { status: 401, contentType: 'application/json', body: '{"success":false,"code":"UNAUTHORIZED"}' } : null;
          await go(A, LINK.outer(P.rs, RT.a)); const v = await land(A); await settle(); res.mine401 = { list: v.list, cart: v.cart, rows: v.rows, login: v.login, c: (await clicksOf(u, RT.a)).length }; await A.context.close();
        }
        ok(res.refFail.list && !res.refFail.cart && /暫時無法確認/.test(res.refFail.note) && res.hidden.list && !res.hidden.cart && /未在 LINE 點餐頁提供/.test(res.hidden.note)
          && res.mine401.list && !res.mine401.cart && res.mine401.rows.length === 0 && res.mine401.c === 0,
          'C17 [BR][DB] 商品對照失敗、通知商品已不公開、本人資料 401：一律清單並說明（不因購物車有商品而開購物車；不顯示別人的資料、不計數）', 'G', JSON.stringify(res));
      });

      // ═══════════════ D：不變性 ═══════════════
      await step('D19', 'N', async () => {
        // 已選取餐方式（外送）與日期不被通知參數（m=takeout、d=明天）覆寫：與「顧客自己開購物車」相同
        const u = M[47]; await reg(u, P.rs, 7);
        const cv = cartVal({ [P.rs]: 4 }, { order_mode: 'delivery' });
        const A = await openPage({ tag: 'D19ctl', u, cart: cv, url: pageUrl() }); await cartBar(A); await sleep(1500); const ctl = await ui(A); await A.context.close();
        const B = await openPage({ tag: 'D19', u, cart: cv, url: LINK.outer(P.rs, RT.a) }); const v = await land(B); await sleep(1500); const v2 = await ui(B); const s = await stored(B);
        ok(v.cart && ctl.cart && v2.mode === 'delivery' && v2.mode === ctl.mode && v2.pDate === ctl.pDate && s.mode === 'delivery',
          'D19 [BR][ST] 購物車已選外送與日期：通知開購物車後與顧客自行開啟相同（不被通知的外帶／明天覆寫）', 'N', JSON.stringify({ ctl: { mode: ctl.mode, date: ctl.pDate }, v: { cart: v.cart, mode: v2.mode, date: v2.pDate, stored: s.mode }, D1 }));
        await B.context.close();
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
  if (process.env.R595_RESULT_FILE) fs.writeFileSync(process.env.R595_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R595_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
