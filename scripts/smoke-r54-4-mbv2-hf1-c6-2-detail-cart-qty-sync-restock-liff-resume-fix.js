#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-detail-cart-qty-sync-restock-liff-resume-fix.js
// R54.4／MBV2-HF1-C6.2「商品詳情購物車數量同步與補貨通知入口接續補修」—— 新驗收
// 同一份腳本、同一組業務斷言：先跑未修改基準（RESTOCK_BUNDLE_MINE_REFRESH_RECONFIRM_FIX），再跑修正版。
// 分類：N＝本輪缺口（基準應以實際行為失敗）；G＝既有行為保護（兩版都應通過）。
// 測試層級：[BR] 本機 Chrome（Playwright）實際點擊商品卡、詳情＋／−、底部按鈕、清單按鈕；[DB] 直接讀測試資料庫；
//           [ST] 讀瀏覽器保存的購物車資料；[EV] 攔截前台送出的 /api/analytics/events。
// 待測核心函式（openProductDetail、詳情元件、購物車修改、通知擷取與接續）一律不替換。
// 模擬邊界（如實說明）：
//   - LINE SDK 為測試替身（本檔 SDK2）：網址帶 liff.state 時 init() 依官方二次導向規則還原參數後 location.replace()。
//     mode='cb_no_redirect'：網址同時帶登入回呼參數（code／liffClientId）時 init() 完成但不導向（重現「回呼頁沒有再導向」）。
//     mode='sdk_fail'：SDK 載入失敗（攔截回 404）。initDelay：初始化較慢。
//     mode='login_cb'：一次導向頁 init() 改為模擬「LINE 自動登入後返回同一網址並附加 code／state／liffClientId」（liff.state 保留），
//       返回的回呼頁不再導向——對應手機截圖「正在開啟通知的商品…」→「載入中…」→ 停在點餐頁的流程假設（未經真機證實）。
//   - LINE 登入：按登入只記錄返回網址，由測試寫入測試簽發的會員工作階段後導回。
//   - 未做真機 LINE 驗收；不呼叫真實 LINE／LINE Pay／Sandbox。
// 時鐘：伺服器、資料庫、瀏覽器同一測試時鐘，固定為台北今天（D）11:00；會員工作階段到期時間以同一時鐘計算。
// 環境變數：R590_STEP、R590_SHOT_DIR、R590_RESULT_FILE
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

const SHOT_DIR = process.env.R590_SHOT_DIR || H.tmpDir('r590-shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });
const ok = (cond, name, cls, detail) => H.assert(!!cond, `${name} [${cls}]`, detail);
const STEP_RE = process.env.R590_STEP ? new RegExp(process.env.R590_STEP) : null;
async function step(name, cls, fn) { if (STEP_RE && !STEP_RE.test(name)) return; try { await fn(); } catch (e) { H.assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); } }
const LIB = path.join(__dirname, 'lib');
const CLOCK = path.join(LIB, 'c4-test-clock.js');
const D0 = H.tmpDir('r590-lp');
const LP = { ctrl: path.join(D0, 'ctrl.json'), state: path.join(D0, 'state.json'), log: path.join(D0, 'calls.jsonl'), real: path.join(D0, 'real.txt'), unexpected: path.join(D0, 'unexpected.txt') };
fs.writeFileSync(LP.ctrl, '{}'); fs.writeFileSync(LP.state, JSON.stringify({ tx: {} })); fs.writeFileSync(LP.log, ''); fs.writeFileSync(LP.real, ''); fs.writeFileSync(LP.unexpected, '');
const MSPATH = path.join(H.ROOT, 'utils', 'lineMemberSession.js');
const SESS = new Map();
const S = (u) => { if (!SESS.has(u)) SESS.set(u, execFileSync(process.execPath, ['-r', CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString()); return SESS.get(u); };

// LINE SDK 替身（模擬部分見檔頭）
const SDK2 = `(function(){
  function log(k){ try{ var o=JSON.parse(sessionStorage.getItem('__r590liff')||'{}'); o[k]=(o[k]||0)+1; sessionStorage.setItem('__r590liff',JSON.stringify(o)); }catch(e){} }
  var cfg=window.__R590_LIFF||{};
  window.liff={
    init:function(c){
      log('init');
      var u=new URL(location.href); var st=u.searchParams.get('liff.state');
      var cb=u.searchParams.has('code')||u.searchParams.has('liffClientId');
      var delay=cfg.initDelay||0;
      if(st!==null && !cb && cfg.mode==='login_cb'){
        log('login_roundtrip');
        var n=(Number(sessionStorage.getItem('__r590cbn')||0)+1); sessionStorage.setItem('__r590cbn', String(n));
        u.searchParams.set('code','SIMCODE'+n); u.searchParams.set('state','simstate'+n+'x'+Date.now()); u.searchParams.set('liffClientId','2000000000'); u.searchParams.set('liffRedirectUri','x');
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
const P = { plain: 911, reg: 912, q4: 913, paused: 914, over: 915, pre: 916, conf: 917, guard: 918, dinv: 919, st: 920, rs: 921, hid: 922, rs2: 923, ev: 924, rl: 925 };
const PRODUCTS = [
  [911, '同步一般品', 0, 'available', { quota: 100, price: 10 }], [912, '同步登記品', 1, 'available', { quota: 100, price: 20 }],
  [913, '同步限量四', 2, 'available', { quota: 4, price: 30 }], [914, '同步暫停品', 3, 'paused', { quota: 100, price: 40 }],
  [915, '同步超量品', 4, 'available', { quota: 2, price: 50 }], [916, '同步預購品', 5, 'available', { quota: 100, price: 60 }],
  [917, '同步衝突品', 6, 'available', { quota: 100, price: 70 }], [918, '同步防護品', 7, 'available', { quota: 100, price: 80 }],
  [919, '同步失效日', 8, 'available', { quota: 100, price: 90 }], [920, '同步登記狀態', 9, 'available', { quota: 100, price: 15 }],
  [921, '通知豬心', 10, 'available', { quota: 100, price: 25 }], [922, '通知隱藏品', 11, 'available', { quota: 100, price: 35, show_on_line: 0 }],
  [923, '通知鳳爪', 12, 'available', { quota: 100, price: 45 }], [924, '同步事件品', 13, 'available', { quota: 100, price: 11 }],
  [925, '同步重整品', 14, 'available', { quota: 100, price: 12 }],
];
const RT = { a: 'r590TrackA000000001', b: 'r590TrackB000000001', h: 'r590TrackH000000001' };
let D1 = '', D3 = '';
const seed = (db) => {
  const set = (k, v) => db.run('INSERT OR REPLACE INTO settings (store_id,key,value) VALUES (?,?,?)', [STORE, k, String(v)]);
  set('line_payment_linepay_enabled', '0');
  db.run("UPDATE products SET line_preorder_enabled=1, line_preorder_daily=2000 WHERE store_id='store_001' AND id BETWEEN 911 AND 925");
  db.run("UPDATE products SET line_quota_sold=100, line_preorder_daily=5 WHERE store_id='store_001' AND id=916"); // 今日售完、只能預約（預購 5 份）
};
const envFor = () => ({ __nodeArgs: ['-r', CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), '-r', path.join(LIB, 'c54-linepay-mock.js')],
  C4_CLOCK_OFFSET_MS: String(OFF), C51_LINEPAY_CTRL: LP.ctrl, C51_LINEPAY_STATE: LP.state, C51_LINEPAY_LOG: LP.log, C51_LINEPAY_REAL: LP.real, C53_LINEPAY_UNEXPECTED: LP.unexpected });

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 詳情購物車總份數同步＋補貨通知接續 驗收 ══════════');
  console.log('受測程式：' + H.ROOT + '；測試時鐘位移 ' + OFF + ' ms（台北 D 11:00）');
  D1 = C45.twDate(1); D3 = C45.twDate(3);
  const C = await C45.boot('r590', { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout', line_closed_dates: JSON.stringify([C45.twDate(3)]) }, seed, env: envFor() });
  const dbq = async (sql, params) => { await sleep(150); for (let i = 0; ; i++) { let db = null; try { db = await H.openDbFile(C.dbf); return H.q(db, sql, params); } catch (e) { if (i > 5) throw e; await sleep(300); } finally { try { if (db) db.close(); } catch {} } } };
  const editDb = async (fn) => { await C.s.stop(); await sleep(300); try { const db = await H.openDbFile(C.dbf); try { fn(db); H.saveDbFile(db, C.dbf); } finally { db.close(); } } finally { await C.restart(envFor()); C.tok = await H.login(C.s.base, STORE, 'pw001'); } };
  await editDb((db) => {
    const now = new RealDate(RealDate.now() + OFF).toISOString().replace('T', ' ').slice(0, 19);
    for (const [k, pid] of [['a', P.rs], ['b', P.rs], ['h', P.hid]]) {
      db.run(`INSERT INTO restock_notify_batches (batch_uuid, store_id, product_id, product_uuid, product_name_snapshot, fulfillment_mode, supply_date, notice_kind, message_text, link_url, message_hash, status, confirmed_at, completed_at, tracking_id)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ['00000000-0000-4000-9590-' + String(pid).padStart(10, '0') + ({ a: '01', b: '02', h: '03' })[k], STORE, pid, C45.puuid(pid), 'snap', 'takeout', C45.twDate(1), 'restock', 'msg' + k, 'https://example.invalid/', 'h590' + k, 'completed', now, now, RT[k]]);
    }
  });
  const pub = (m, p, b) => C45.pub(C.s.base, m, p, b);
  const reg = async (u, pid, qty) => { const r = await pub('POST', '/api/product-demand/register', { member_session: S(u), product_id: pid, desired_qty: qty, fulfillment_pref: 'any' }); if (!r.json || !r.json.success) throw new Error('reg ' + pid + ' ' + r.text.slice(0, 200)); };
  const reqSnap = async (u) => dbq('SELECT product_id, desired_qty, status, COALESCE(settled_qty,0) AS s FROM product_demand_requests WHERE store_id=? AND line_user_id=? ORDER BY id', [STORE, u]);
  const clicks = async (pid) => dbq('SELECT c.open_key, c.line_user_id, b.tracking_id FROM restock_notify_clicks c JOIN restock_notify_batches b ON b.batch_uuid=c.batch_uuid WHERE c.store_id=? AND c.product_id=? ORDER BY c.id', [STORE, pid]);
  const pageUrl = (extra) => `${C.s.base}/line-order.html?store_id=${STORE}${extra || ''}`;
  const innerQs = (pid, rt, store) => `?store_id=${store || STORE}&product_ref=${C45.puuid(pid)}&src=restock&m=takeout&d=${D1}${rt ? '&rt=' + rt : ''}`;
  const outerLink = (pid, rt) => `${C.s.base}/line-order.html${innerQs(pid, rt)}`;
  const liffState = (pid, rt, store) => encodeURIComponent(innerQs(pid, rt, store));
  let cbSeq = 0;
  const cbLink = (pid, rt, o = {}) => `${C.s.base}/line-order.html?${o.noStore ? '' : 'store_id=' + (o.outerStore || STORE) + '&'}code=TESTCODE${++cbSeq}x&state=${o.state || ('st' + cbSeq + 'abcdef')}&liffClientId=2000000000&liffRedirectUri=x&liff.state=${liffState(pid, rt, o.innerStore)}`;
  const primaryLink = (pid, rt) => `${C.s.base}/line-order.html?liff.state=${liffState(pid, rt)}`;

  const M = {}; for (let i = 1; i <= 30; i++) M[i] = U(300 + i);
  await reg(M[2], P.reg, 3);
  await reg(M[5], P.st, 5); await reg(M[6], P.st, 3); await reg(M[7], P.st, 5);
  for (const i of [11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25]) { await reg(M[i], P.rs, 2); }

  if (!chromium) { ok(false, 'BR0 瀏覽器工具不可用', 'G'); }
  else {
    const browser = await chromium.launch(C45.launchOpts());
    const errs = []; const blocked = [];
    const SKEY = 'line_member_session_' + STORE, CKEY = 'line_order_cart_' + STORE;
    const sessVal = (u) => JSON.stringify({ member_session: S(u), display_name: '測試會員', is_friend: true, expires_at: RealDate.now() + OFF + 6 * 3600e3 });
    const cartVal = (map, extra) => JSON.stringify(Object.assign({ version: 1, store_id: STORE, cart: map, order_mode: 'takeout', pickup_date: '', pickup_time: '', cart_created_at: RealDate.now() + OFF, cart_updated_at: RealDate.now() + OFF }, extra || {}));
    const shot = async (page, name) => { try { await page.screenshot({ path: path.join(SHOT_DIR, name) }); } catch (e) {} };
    const until = async (fn, ms = 8000) => { const t0 = RealDate.now(); for (;;) { let v = null; try { v = await fn(); } catch (e) { v = null; } if (v) return v; if (RealDate.now() - t0 > ms) return null; await sleep(150); } };
    async function openPage(opts = {}) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      await context.addInitScript((off) => { if (!off) return; const RD = Date; class Dd extends RD { constructor(...a) { if (a.length === 0) super(RD.now() + off); else super(...a); } static now() { return RD.now() + off; } } window.Date = Dd; }, OFF);
      await context.addInitScript(([skey, sess, ckey, cartv, liff]) => { window.__R590_LIFF = liff || {}; window.__C54_POLL_MS = 600000; try { if (!sessionStorage.getItem('__r590seed')) { sessionStorage.setItem('__r590seed', '1'); if (sess) localStorage.setItem(skey, sess); if (cartv) localStorage.setItem(ckey, cartv); } } catch (e) {} }, [SKEY, opts.u ? sessVal(opts.u) : '', CKEY, opts.cart || '', opts.liff || null]);
      const page = await context.newPage();
      const st = { events: [], held: [], hold: null, fail: null, mineMod: null };
      await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => { blocked.push(route.request().url().slice(0, 80)); return route.abort(); });
      await page.route('https://static.line-scdn.net/**', (route) => (opts.liff && opts.liff.mode === 'sdk_fail') ? route.fulfill({ status: 404, body: '' }) : route.fulfill({ status: 200, contentType: 'application/javascript', body: SDK2 }));
      await page.route(/\/api\//, async (route) => {
        const rq = route.request();
        if (st.fail) { const f = st.fail(rq); if (f) return f === 'abort' ? route.abort() : route.fulfill(f); }
        if (st.hold && st.hold(rq)) { st.held.push(route); return; }
        if (st.mineMod && /\/api\/product-demand\/mine(\?|$)/.test(rq.url())) { const fn = st.mineMod; const resp = await route.fetch(); let body = await resp.text(); try { body = JSON.stringify(fn(JSON.parse(body))); } catch (e) {} return route.fulfill({ response: resp, body }); }
        return route.continue();
      });
      page.on('pageerror', (e) => errs.push((opts.tag || 'page') + ':' + e.message));
      page.on('dialog', (dl) => dl.accept());
      page.on('request', (r) => {
        const u = r.url();
        if (/\/api\/analytics\/events/.test(u) && r.method() === 'POST') { try { const b = JSON.parse(r.postData() || '{}'); st.events.push({ name: b.event_name, pid: Number(b.product_id), qty: Number(b.quantity) }); } catch (e) {} }
      });
      if (opts.url !== null) {
        await page.goto(opts.url || pageUrl(), { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => typeof openProductDetail === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {});
        await sleep(opts.wait || 1500);
      }
      return { context, page, st };
    }
    const release = async (A) => { for (const h of A.st.held.splice(0)) { try { await h.continue(); } catch (e) {} } };
    // 詳情畫面（實際 DOM）
    const det = (A) => A.page.evaluate(() => { const ov = document.querySelector('.pdm-overlay.pdm-open'); if (!ov) return { open: false };
      const t = (sel) => { const e = ov.querySelector(sel); return e && !e.hidden ? e.textContent.trim() : ''; };
      const b = (sel) => { const e = ov.querySelector(sel); return e ? !!e.disabled : null; };
      return { open: true, qty: Number(t('.pdm-qty-num') || NaN), label: t('.pdm-add-btn'), plusDis: b('.pdm-plus'), minusDis: b('.pdm-minus'), addDis: b('.pdm-add-btn'),
        reason: t('.pdm-qty-reason'), hint: t('.pdm-edit-hint'), msg: t('.pdm-edit-msg'), qtyLabel: t('.pdm-qty-label'), note: ((ov.querySelector('.pdm-demand-note') || {}).innerText || '').replace(/\s+/g, ' ') }; });
    const openDetailByCard = async (A, pid) => { await A.page.evaluate(() => { try { ProductDetailModal.close(); } catch (e) {} }); await sleep(200);
      await A.page.evaluate((id) => { const c = document.getElementById('pc-' + id); if (c) c.scrollIntoView({ block: 'center' }); }, pid);
      await A.page.click(`#pc-${pid} .prod-name`).catch(async () => { await A.page.evaluate((id) => openProductDetail(id, { entry: 'card' }), pid); });
      await until(async () => (await det(A)).open, 4000); await sleep(350); return det(A); };
    const plus = async (A, n = 1) => { for (let i = 0; i < n; i++) { await A.page.click('.pdm-overlay.pdm-open .pdm-plus', { timeout: 1500 }).catch(() => {}); await sleep(80); } };
    const minus = async (A, n = 1) => { for (let i = 0; i < n; i++) { await A.page.click('.pdm-overlay.pdm-open .pdm-minus', { timeout: 1500 }).catch(() => {}); await sleep(80); } };
    const pressBtn = async (A, wait = 1600) => { await A.page.click('.pdm-overlay.pdm-open .pdm-add-btn', { timeout: 1500 }).catch(() => {}); await sleep(wait); };
    const closeDetail = async (A) => { await A.page.click('.pdm-overlay.pdm-open .pdm-close', { timeout: 1500 }).catch(() => {}); await sleep(300); };
    // 購物車一致性：記憶體、保存資料、商品卡數字、底部總份數、小計
    const cartAll = (A, pid) => A.page.evaluate(([k, id]) => { let stored = null; try { stored = (JSON.parse(localStorage.getItem(k) || 'null') || {}).cart || null; } catch (e) {}
      const card = document.querySelector('#pc-' + id + ' .qnum');
      return { mem: Object.fromEntries(Object.entries(cart).map(([a, v]) => [a, v.qty])), stored, card: card ? Number(card.textContent.trim()) : 0,
        cnt: Number((document.getElementById('cartCnt') || {}).textContent || 0), sub: getCartProductSubtotal() }; }, [CKEY, pid]);
    const consistent = (c, pid, q, price) => (c.mem[pid] || 0) === q && Number((c.stored || {})[pid] || 0) === q && c.card === q
      && c.cnt === Object.values(c.mem).reduce((a, b) => a + b, 0) && (price == null || c.sub >= q * price);
    const evOf = (A, pid) => A.st.events.filter((e) => e.pid === pid && (e.name === 'add_to_cart' || e.name === 'remove_from_cart')).map((e) => (e.name === 'add_to_cart' ? '+' : '-') + e.qty);
    const ui = (page) => page.evaluate(() => { const ov = document.getElementById('demandOverlay'); const shown = !!(ov && ov.classList.contains('show'));
      const s = (typeof _demandSheetState !== 'undefined' && _demandSheetState) || null;
      return { shown, view: s ? s.view : null, restock: !!(s && s.restock), rows: shown ? Array.from(document.querySelectorAll('#dmList .dm-list-item')).map((r) => Number(r.dataset.pid)) : [], pin: !!document.getElementById('dmRestockBadge'),
        pinPid: Number(((document.querySelector('.dm-restock-pin') || {}).dataset || {}).pid || 0),
        login: !!document.getElementById('dmLoginBtn'), retry: !!document.getElementById('dmRetryList'), error: !!document.getElementById('dmListError'), timeout: !!document.getElementById('dmListTimeout'),
        note: ((document.getElementById('dmRestockNote') || {}).innerText || '').replace(/\s+/g, ' '), notice: ((document.getElementById('restockNotice') || {}).innerText || '').replace(/\s+/g, ' '),
        noticeBtn: !!document.getElementById('restockOpenListBtn'), url: location.search }; });
    const shownList = (A, ms = 15000) => until(async () => { const x = await ui(A.page); return x.shown && (x.rows.length || x.login || x.note) ? x : null; }, ms);
    const liffLog = (A) => A.page.evaluate(() => { try { return JSON.parse(sessionStorage.getItem('__r590liff') || '{}'); } catch (e) { return {}; } });
    const settle = async (A, ms) => { await sleep(ms || 2500); };

    try {
      // ═════════════════════ 需求 A：詳情同步購物車總份數 ═════════════════════
      await step('A1', 'G', async () => {
        const A = await openPage({ tag: 'A1' });
        const d0 = await openDetailByCard(A, P.plain);
        await plus(A, 2); const d1 = await det(A);
        await pressBtn(A);
        const c = await cartAll(A, P.plain);
        ok(d0.qty === 1 && /加入購物車/.test(d0.label) && d1.qty === 3 && consistent(c, P.plain, 3, 10) && evOf(A, P.plain).reduce((a, x) => a + Number(x), 0) === 3 && !evOf(A, P.plain).some((x) => x[0] === '-'),
          'A1 [BR][ST][EV] 購物車沒有此商品：維持新增流程（預設 1、加入購物車）；調為 3 份加入後購物車 3、商品卡 3、加購事件合計 3', 'G', JSON.stringify({ d0, d1, c, ev: evOf(A, P.plain) }));
        await A.context.close();
      });
      // 購物車已有 3 份（一般商品）
      await step('A2', 'N', async () => {
        const A = await openPage({ tag: 'A2', cart: cartVal({ [P.plain]: 3 }) });
        const d0 = await openDetailByCard(A, P.plain);
        await shot(A.page, 'a2_detail_cart3.png');
        const c = await cartAll(A, P.plain);
        ok(d0.qty === 3 && !/^加入購物車/.test(d0.label) && /購物車/.test(d0.hint + d0.qtyLabel) && consistent(c, P.plain, 3),
          'A2 [BR] 一般商品購物車已有 3 份：詳情顯示 3、標示正在調整購物車份數、按鈕不是「加入購物車」', 'N', JSON.stringify({ d0, c }));
        await A.context.close();
      });
      await step('A3', 'N', async () => {
        const A = await openPage({ tag: 'A3', u: M[2], cart: cartVal({ [P.reg]: 3 }) });
        await until(async () => A.page.evaluate(() => typeof _pdMineValid === 'function' && _pdMineValid()), 8000);
        const d0 = await openDetailByCard(A, P.reg);
        await shot(A.page, 'a3_detail_registered_cart3.png');
        ok(d0.qty === 3 && !/^加入購物車/.test(d0.label) && /補貨登記/.test(d0.note),
          'A3 [BR] 已登記商品（登記 3、購物車已有 3 份）：詳情顯示 3、不是「加入購物車」，登記說明仍在', 'N', JSON.stringify(d0));
        await A.context.close();
      });
      await step('A4', 'N', async () => {
        const A = await openPage({ tag: 'A4', cart: cartVal({ [P.plain]: 3 }) });
        await openDetailByCard(A, P.plain); await minus(A, 1); const d1 = await det(A);
        await pressBtn(A);
        const c = await cartAll(A, P.plain); const ev = evOf(A, P.plain);
        ok(d1.qty === 2 && /更新購物車為 2 份/.test(d1.label) && consistent(c, P.plain, 2, 10) && JSON.stringify(ev) === '["-1"]',
          'A4 [BR][ST][EV] 3→2：按鈕「更新購物車為 2 份」；確認後購物車／保存資料／商品卡／總份數皆為 2；事件只記錄減少 1 份', 'N', JSON.stringify({ d1, c, ev }));
        await A.context.close();
      });
      await step('A5', 'N', async () => {
        const A = await openPage({ tag: 'A5', cart: cartVal({ [P.ev]: 3 }) });
        await openDetailByCard(A, P.ev); await plus(A, 1); const d1 = await det(A);
        await pressBtn(A, 3500);
        const c = await cartAll(A, P.ev); const ev = evOf(A, P.ev);
        ok(d1.qty === 4 && /更新購物車為 4 份/.test(d1.label) && consistent(c, P.ev, 4, 11) && JSON.stringify(ev) === '["+1"]',
          'A5 [BR][ST][EV] 3→4：確認後購物車 4（不是 3＋4＝7）；事件只記錄增加 1 份', 'N', JSON.stringify({ d1, c, ev }));
        await A.context.close();
      });
      await step('A6', 'N', async () => {
        const A = await openPage({ tag: 'A6', cart: cartVal({ [P.plain]: 3 }) });
        const d0 = await openDetailByCard(A, P.plain);
        await pressBtn(A); await pressBtn(A, 800);
        const c = await cartAll(A, P.plain); const ev = evOf(A, P.plain);
        ok(d0.qty === 3 && consistent(c, P.plain, 3) && ev.length === 0,
          'A6 [BR][EV] 3→3 未變更：按下按鈕（含再按一次）購物車仍 3，沒有加購或移除事件', 'N', JSON.stringify({ d0, c, ev }));
        await A.context.close();
      });
      await step('A7', 'N', async () => {
        const A = await openPage({ tag: 'A7', cart: cartVal({ [P.plain]: 3, [P.reg]: 1 }) });
        await openDetailByCard(A, P.plain); await minus(A, 3); const d1 = await det(A);
        await shot(A.page, 'a7_detail_remove.png');
        const cMid = await cartAll(A, P.plain);
        await pressBtn(A);
        const c = await cartAll(A, P.plain); const ev = evOf(A, P.plain);
        ok(d1.qty === 0 && /移除商品/.test(d1.label) && d1.minusDis === true && consistent(cMid, P.plain, 3) && c.mem[P.plain] === undefined && !(c.stored || {})[P.plain] && c.card === 0 && c.mem[P.reg] === 1 && JSON.stringify(ev) === '["-3"]',
          'A7 [BR][ST][EV] 3→0：按鈕「移除商品」，確認前購物車仍 3；確認後移除（其他商品保留），事件記錄減少 3 份', 'N', JSON.stringify({ d1, cMid, c, ev }));
        await A.context.close();
      });
      await step('A8', 'N', async () => {
        const A = await openPage({ tag: 'A8', cart: cartVal({ [P.plain]: 3 }) });
        await openDetailByCard(A, P.plain); await minus(A, 1); const d1 = await det(A);
        await closeDetail(A);
        const c = await cartAll(A, P.plain); const d2 = await openDetailByCard(A, P.plain);
        ok(d1.qty === 2 && consistent(c, P.plain, 3) && d2.qty === 3 && A.st.events.filter((e) => e.pid === P.plain && /cart/.test(e.name)).length === 0,
          'A8 [BR] 改成 2 後直接關閉：購物車仍 3、沒有事件；重開詳情顯示 3', 'N', JSON.stringify({ d1, c, d2 }));
        await A.context.close();
      });
      await step('A9', 'N', async () => {
        const A = await openPage({ tag: 'A9', cart: cartVal({ [P.rl]: 3 }) });
        await openDetailByCard(A, P.rl); await minus(A, 1); await pressBtn(A);
        const d1 = await openDetailByCard(A, P.rl); await closeDetail(A);
        await A.page.reload({ waitUntil: 'domcontentloaded' }); await A.page.waitForFunction(() => typeof openProductDetail === 'function' && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {}); await sleep(1500);
        const c = await cartAll(A, P.rl); const d2 = await openDetailByCard(A, P.rl);
        ok(d1.qty === 2 && consistent(c, P.rl, 2, 12) && d2.qty === 2,
          'A9 [BR][ST] 更新為 2 後關閉重開與重新整理：商品卡、保存資料、總份數、詳情皆為 2', 'N', JSON.stringify({ d1, c, d2 }));
        await A.context.close();
      });
      // 登記尚未補足／已補足／訂購中：都顯示購物車總數；減少後不被登記補回、登記不被扣
      await step('A10', 'N', async () => {
        const res = [];
        for (const [k, u, mod] of [['未補足', M[5], null], ['已補足', M[6], null], ['訂購中', M[7], (j) => { (j.data || j.requests || []).forEach?.((r) => { if (Number(r.product_id) === P.st) { r.reserved_qty = 2; r.to_buy_qty = Math.max(0, Number(r.desired_qty) - 2); } }); return j; }]]) {
          const A = await openPage({ tag: 'A10' + k, u, cart: cartVal({ [P.st]: 3 }) });
          if (mod) { A.st.mineMod = mod; await A.page.evaluate(() => { try { _pdReloadMine(); } catch (e) {} }); }
          await until(async () => A.page.evaluate(() => typeof _pdMineValid === 'function' && _pdMineValid()), 8000); await sleep(500);
          const r0 = await reqSnap(u);
          const d0 = await openDetailByCard(A, P.st); await minus(A, 1); await pressBtn(A);
          await A.page.evaluate(() => { try { _pdReloadMine(); } catch (e) {} }); await sleep(1500);
          const c = await cartAll(A, P.st); const r1 = await reqSnap(u);
          res.push({ k, d0: { qty: d0.qty, label: d0.label, note: d0.note }, c: c.mem[P.st], card: c.card, same: JSON.stringify(r0) === JSON.stringify(r1) });
          await A.context.close();
        }
        ok(res.every((x) => x.d0.qty === 3 && x.c === 2 && x.card === 2 && x.same),
          'A10 [BR][DB] 登記尚未補足／已補足／訂購中：詳情都顯示購物車 3 份；3→2 後購物車 2，本人資料刷新也不補回；登記份數不被修改', 'N', JSON.stringify(res));
      });
      await step('A11', 'N', async () => {
        const A = await openPage({ tag: 'A11', cart: cartVal({ [P.q4]: 4 }) });
        const d0 = await openDetailByCard(A, P.q4); await minus(A, 1); const d1 = await det(A); await pressBtn(A);
        const c = await cartAll(A, P.q4);
        ok(d0.qty === 4 && d0.plusDis === true && /4/.test(d0.reason) && d1.qty === 3 && consistent(c, P.q4, 3, 30),
          'A11 [BR] 今日額度已滿（上限 4、購物車 4）：顯示 4、＋停用並說明上限；仍可減為 3 並更新', 'N', JSON.stringify({ d0, d1, c }));
        await A.context.close();
      });
      await step('A12', 'N', async () => {
        const A = await openPage({ tag: 'A12', cart: cartVal({ [P.over]: 3 }) });
        const d0 = await openDetailByCard(A, P.over); await minus(A, 2); const d1 = await det(A); await pressBtn(A);
        const c = await cartAll(A, P.over);
        ok(d0.qty === 3 && d0.plusDis === true && /最多.*2.*3|2 份/.test(d0.reason) && d1.qty === 1 && consistent(c, P.over, 1, 50),
          'A12 [BR] 已超過最新上限（上限 2、購物車 3）：先顯示真實 3 份與原因、不自動截短、不能增加；可減為 1', 'N', JSON.stringify({ d0, d1, c }));
        await A.context.close();
      });
      await step('A13', 'N', async () => {
        const A = await openPage({ tag: 'A13', cart: cartVal({ [P.paused]: 3, [P.plain]: 1 }) });
        const d0 = await openDetailByCard(A, P.paused); await plus(A, 1); const dP = await det(A); await minus(A, 3); const d1 = await det(A); await pressBtn(A);
        const c = await cartAll(A, P.paused);
        ok(d0.qty === 3 && d0.plusDis === true && /暫停/.test(d0.reason) && dP.qty === 3 && d1.qty === 0 && /移除商品/.test(d1.label) && c.mem[P.paused] === undefined && c.mem[P.plain] === 1,
          'A13 [BR] 暫停販售且購物車已有 3 份：顯示 3、不能增加並說明；可移除', 'N', JSON.stringify({ d0, dP, d1, c }));
        await A.context.close();
      });
      await step('A14', 'N', async () => {
        const A = await openPage({ tag: 'A14', cart: cartVal({ [P.dinv]: 3 }, { date_intent: { date: D3, modes: ['takeout', 'delivery'], src: 'bundle' } }) });
        const inv = await A.page.evaluate(() => { try { return _cartSupplyDate(); } catch (e) { return null; } });
        const d0 = await openDetailByCard(A, P.dinv); await minus(A, 1); const d1 = await det(A); await pressBtn(A);
        const c = await cartAll(A, P.dinv);
        ok(inv && inv.invalid === true && d0.qty === 3 && d0.plusDis === true && d1.qty === 2 && c.mem[P.dinv] === 2,
          'A14 [BR] 購物車保留的日期已失效（店休日）：顯示 3、不能增加；仍可減為 2', 'N', JSON.stringify({ inv, d0, d1, c }));
        await A.context.close();
      });
      await step('A15', 'N', async () => {
        const A = await openPage({ tag: 'A15', cart: cartVal({ [P.pre]: 3 }, { date_intent: { date: D1, modes: ['takeout', 'delivery'], src: 'bundle' } }) });
        const sd = await A.page.evaluate(() => { try { return { sd: _cartSupplyDate(), pDate: (document.getElementById('pDate') || {}).value || '' }; } catch (e) { return null; } });
        const d0 = await openDetailByCard(A, P.pre); await plus(A, 3); const d1 = await det(A);
        await pressBtn(A, 3500);
        const c = await cartAll(A, P.pre);
        ok(sd && sd.sd.src === 'intent' && sd.sd.date === D1 && d0.qty === 3 && d1.qty === 5 && d1.plusDis === true && c.mem[P.pre] === 5 && JSON.stringify(evOf(A, P.pre)) === '["+2"]',
          'A15 [BR][EV] 日期意圖存在（日期欄可空白）：以 D+1 預購總上限 5 計算；3→5 可更新、到 5 停用＋，事件增加 2', 'N', JSON.stringify({ sd, d0, d1, c, ev: evOf(A, P.pre) }));
        await A.context.close();
      });
      await step('A16', 'N', async () => {
        const A = await openPage({ tag: 'A16', cart: cartVal({ [P.conf]: 3 }) });
        await openDetailByCard(A, P.conf); await minus(A, 1);
        await A.page.evaluate((id) => { chgQty(id, 1); }, P.conf); // 詳情開啟期間由其他入口（商品卡／購物車＋）改為 4
        await pressBtn(A, 1200);
        const d1 = await det(A); const c1 = await cartAll(A, P.conf);
        await shot(A.page, 'a16_conflict.png');
        await minus(A, 1); await pressBtn(A);
        const c2 = await cartAll(A, P.conf);
        ok(c1.mem[P.conf] === 4 && d1.open && d1.qty === 4 && /變更/.test(d1.msg) && c2.mem[P.conf] === 3,
          'A16 [BR] 詳情開啟期間購物車被其他入口改成 4：送出時不覆蓋（仍 4），畫面更新為 4 並說明；重新確認 3 後才變 3', 'N', JSON.stringify({ d1, c1: c1.mem, c2: c2.mem }));
        await A.context.close();
      });
      await step('A17', 'N', async () => {
        const A = await openPage({ tag: 'A17', cart: cartVal({ [P.guard]: 3 }) });
        await openDetailByCard(A, P.guard); await plus(A, 1);
        await A.page.evaluate(() => { const b = document.querySelector('.pdm-overlay.pdm-open .pdm-add-btn'); b.click(); b.click(); setTimeout(() => { const b2 = document.querySelector('.pdm-overlay.pdm-open .pdm-add-btn'); if (b2) b2.click(); }, 100); });
        await sleep(3500);
        const c = await cartAll(A, P.guard);
        ok(c.mem[P.guard] === 4 && JSON.stringify(evOf(A, P.guard)) === '["+1"]',
          'A17 [BR][EV] 3→4 連點：只更新一次（購物車 4，事件 +1）', 'N', JSON.stringify({ c: c.mem, ev: evOf(A, P.guard) }));
        await A.context.close();
      });
      // 非同步操作範圍防護（慢回應後：關閉、換商品、換會員、登出）——舊回應不得修改購物車
      await step('A18', 'G', async () => {
        const res = [];
        for (const how of ['close', 'other', 'member', 'logout']) {
          const A = await openPage({ tag: 'A18' + how, u: M[9], cart: cartVal({ [P.guard]: 3 }) });
          await openDetailByCard(A, P.guard); await plus(A, 1);
          A.st.hold = (rq) => /\/api\/line-menu/.test(rq.url());
          await A.page.click('.pdm-overlay.pdm-open .pdm-add-btn').catch(() => {}); await sleep(500);
          if (how === 'close') await A.page.evaluate(() => ProductDetailModal.close());
          if (how === 'other') await A.page.evaluate((id) => openProductDetail(id, { entry: 'card' }), P.plain);
          if (how === 'member') await A.page.evaluate(([k, v]) => localStorage.setItem(k, v), [SKEY, sessVal(M[10])]);
          if (how === 'logout') await A.page.evaluate((k) => localStorage.removeItem(k), SKEY);
          A.st.hold = null; await release(A); await sleep(1500);
          const c = await cartAll(A, P.guard);
          res.push({ how, q: c.mem[P.guard], ev: evOf(A, P.guard) });
          await A.context.close();
        }
        ok(res.every((x) => x.q === 3 && x.ev.length === 0),
          'A18 [BR][EV] 慢回應期間關閉詳情／換商品／換會員／登出：舊回應不修改購物車、不記錄事件', 'G', JSON.stringify(res));
      });
      await step('A19', 'G', async () => {
        // 宅配頁未啟用編輯模式：共用元件維持原行為（最少 1 份、「加入購物車」、加入呼叫 onAddToCart(qty)）
        const A = await openPage({ tag: 'A19', url: null });
        await A.page.goto(`${C.s.base}/line-shipping.html?store_id=${STORE}`, { waitUntil: 'domcontentloaded' });
        await until(async () => A.page.evaluate(() => typeof ProductDetailModal !== 'undefined'), 10000); await sleep(1000);
        const r = await A.page.evaluate(async () => {
          const got = []; const tok = ProductDetailModal.open({ id: 99901, name: '宅配測試', price: 100, startQty: 1, maxQty: null }, { onAddToCart: (p, q) => { got.push(q); return true; } });
          const ov = document.querySelector('.pdm-overlay.pdm-open');
          const s0 = { qty: ov.querySelector('.pdm-qty-num').textContent, minusDis: ov.querySelector('.pdm-minus').disabled, label: ov.querySelector('.pdm-add-btn').textContent.trim(), qtyLabel: ov.querySelector('.pdm-qty-label').textContent, hint: !!ov.querySelector('.pdm-edit-hint') };
          ov.querySelector('.pdm-plus').click(); ov.querySelector('.pdm-plus').click();
          ov.querySelector('.pdm-add-btn').click();
          await new Promise((r) => setTimeout(r, 100));
          return { tok: typeof tok, s0, got, label2: (document.querySelector('.pdm-add-btn') || {}).textContent };
        });
        ok(r.s0.qty === '1' && r.s0.minusDis === true && r.s0.label === '加入購物車' && r.s0.qtyLabel === '數量' && !r.s0.hint && JSON.stringify(r.got) === '[3]',
          'A19 [BR] 宅配頁（未啟用編輯模式）共用詳情行為不變：預設 1、最少 1、「加入購物車」、加入 3 份呼叫一次 onAddToCart(3)', 'G', JSON.stringify(r));
        await A.context.close();
      });

      // ═════════════════════ 需求 B：補貨通知連結接續開清單 ═════════════════════
      await step('B1', 'G', async () => {
        const A = await openPage({ tag: 'B1', u: M[11], url: outerLink(P.rs, RT.a), liff: {} });
        const v = await shownList(A); await settle(A);
        const cl = (await clicks(P.rs)).filter((x) => x.line_user_id === M[11]);
        ok(v && v.shown && v.pin && v.pinPid === P.rs && cl.length === 1,
          'B1 [BR][DB] 外層直接帶通知參數：開啟「我的補貨登記」、本次通知置頂、記錄 1 次開啟', 'G', JSON.stringify({ v, cl: cl.length }));
        await A.context.close();
      });
      await step('B2', 'G', async () => {
        const A = await openPage({ tag: 'B2', u: M[12], url: primaryLink(P.rs, RT.a), liff: {} });
        const v = await shownList(A, 20000); await settle(A);
        const lg = await liffLog(A); const cl = (await clicks(P.rs)).filter((x) => x.line_user_id === M[12]);
        ok(v && v.shown && v.pin && !/liff\.state/.test(v.url) && lg.redirect >= 1 && cl.length === 1,
          'B2 [BR][DB] 通知參數在 liff.state（一次導向 → SDK 替身導向最終頁）：開清單、置頂、1 次開啟', 'G', JSON.stringify({ v, lg, cl: cl.length }));
        await A.context.close();
      });
      await step('B3', 'N', async () => {
        const A = await openPage({ tag: 'B3', u: M[13], url: cbLink(P.rs, RT.a), liff: { mode: 'cb_no_redirect' }, wait: 500 });
        const v = await shownList(A, 20000); await settle(A);
        await shot(A.page, 'b3_liffstate_callback_list.png');
        const lg = await liffLog(A); const cl = (await clicks(P.rs)).filter((x) => x.line_user_id === M[13]);
        const diag = await A.page.evaluate(() => window.__RESTOCK_LINK_DIAG__ || null);
        ok(v && v.shown && v.pin && v.pinPid === P.rs && lg.no_redirect >= 1 && cl.length === 1,
          'B3 [BR][DB] liff.state＋外層登入回呼參數（code、liffClientId、state），SDK 沒有再導向：自動開清單、本次通知置頂、記錄 1 次開啟', 'N', JSON.stringify({ v, lg, cl: cl.length, diag }));
        await A.context.close();
      });
      await step('B3b', 'N', async () => {
        const A = await openPage({ tag: 'B3b', u: M[14], url: cbLink(P.rs, RT.a, { noStore: true }), liff: { mode: 'cb_no_redirect' }, wait: 500 });
        const v = await shownList(A, 20000); await settle(A);
        const st = await A.page.evaluate(() => LINE_STORE_ID);
        ok(v && v.shown && v.pin && st === STORE,
          'B3b [BR] 回呼頁外層沒有 store_id（只在 liff.state 內）：以內層店別開清單', 'N', JSON.stringify({ v, st }));
        await A.context.close();
      });
      await step('B3c', 'G', async () => {
        const A = await openPage({ tag: 'B3c', u: M[15], url: cbLink(P.rs, RT.a), liff: {}, wait: 500 });
        const v = await shownList(A, 20000); await settle(A);
        const lg = await liffLog(A); const cl = (await clicks(P.rs)).filter((x) => x.line_user_id === M[15]);
        ok(v && v.shown && v.pin && lg.redirect >= 1 && cl.length === 1,
          'B3c [BR][DB] liff.state＋登入回呼參數，SDK 有導向最終頁：最終頁開清單，只記錄 1 次開啟（回呼頁不重複）', 'G', JSON.stringify({ v, lg, cl: cl.length }));
        await A.context.close();
      });
      await step('B3d', 'N', async () => {
        // 手機截圖流程的替身：一次導向頁（正在開啟通知的商品…）→ 模擬登入返回回呼頁（載入中…，liff.state 仍在、SDK 不再導向）
        const A = await openPage({ tag: 'B3d', u: M[13], url: null, liff: { mode: 'login_cb' } });
        const seen = [];
        A.page.on('framenavigated', (f) => { if (f === A.page.mainFrame()) seen.push(/code=/.test(f.url()) ? 'callback' : (/liff\.state/.test(f.url()) ? 'primary' : 'other')); });
        await A.page.goto(primaryLink(P.rs, RT.b), { waitUntil: 'domcontentloaded' });
        const v = await shownList(A, 25000); await settle(A);
        await shot(A.page, 'b3d_primary_login_callback_list.png');
        const lg = await liffLog(A); const cl = (await clicks(P.rs)).filter((x) => x.line_user_id === M[13] && x.tracking_id === RT.b);
        ok(seen[0] === 'primary' && seen.includes('callback') && lg.login_roundtrip >= 1 && v && v.shown && v.pin && v.pinPid === P.rs && cl.length === 1,
          'B3d [BR][DB] 一次導向頁 → 登入返回回呼頁（liff.state＋code／state／liffClientId，SDK 不再導向）：回呼頁自動開清單、置頂、記錄 1 次開啟', 'N', JSON.stringify({ seen, lg, v, cl: cl.length }));
        await A.context.close();
      });
      await step('B4', 'G', async () => {
        const A = await openPage({ tag: 'B4', u: M[16], url: outerLink(P.rs, RT.a) + '&code=TESTCODEZ&state=zz&liffClientId=2000000000', liff: {} });
        const v = await shownList(A); await settle(A);
        const cl = (await clicks(P.rs)).filter((x) => x.line_user_id === M[16]);
        ok(v && v.shown && v.pin && cl.length === 1, 'B4 [BR][DB] 回呼網址外層已帶通知參數：開清單、1 次開啟', 'G', JSON.stringify({ v, cl: cl.length }));
        await A.context.close();
      });
      await step('B5', 'G', async () => {
        const A = await openPage({ tag: 'B5', u: M[17], url: primaryLink(P.rs, RT.a), liff: { mode: 'sdk_fail' }, wait: 500 });
        const v = await shownList(A, 30000); await settle(A);
        const diag = await A.page.evaluate(() => window.__RESTOCK_LINK_DIAG__ || null);
        ok(v && v.shown && v.pin && diag && diag.fallback, 'B5 [BR] 一次導向頁 SDK 載入失敗：備援在本頁開清單（記錄備援原因）', 'G', JSON.stringify({ v, fb: diag && diag.fallback }));
        await A.context.close();
      });
      await step('B6', 'N', async () => {
        // 未登入：回呼頁 → 清單顯示登入入口 → 按登入（替身記錄返回網址）→ 帶會員返回 → 接續開本人清單
        const A = await openPage({ tag: 'B6', url: cbLink(P.rs, RT.a), liff: { mode: 'cb_no_redirect' }, wait: 500 });
        const v0 = await shownList(A, 20000); await sleep(800);
        await A.page.click('#dmLoginBtn').catch(() => {}); await sleep(1200);
        const back = await A.page.evaluate(() => sessionStorage.getItem('__r590_login_redirect') || '');
        await A.page.evaluate(([k, v]) => localStorage.setItem(k, v), [SKEY, sessVal(M[18])]);
        await A.page.goto((back || '').replace(/^https?:\/\/[^/]+/, C.s.base) || pageUrl(), { waitUntil: 'domcontentloaded' });
        const v1 = await until(async () => { const x = await ui(A.page); return x.shown && x.rows.length ? x : null; }, 20000); await settle(A);
        const cl = (await clicks(P.rs)).filter((x) => x.line_user_id === M[18]);
        ok(v0 && v0.login && v1 && v1.shown && v1.pin && cl.length === 1,
          'B6 [BR][DB] 未登入：先顯示登入入口；登入返回後接續開本人清單並置頂，1 次開啟', 'N', JSON.stringify({ v0, back: back.replace(/code=[^&]+/, 'code=…'), v1, cl: cl.length }));
        await A.context.close();
      });
      await step('B7', 'N', async () => {
        const A = await openPage({ tag: 'B7', u: M[19], url: cbLink(P.rs, RT.a), liff: { mode: 'cb_no_redirect', initDelay: 5000 }, wait: 500 });
        const mid = await ui(A.page);
        const v = await shownList(A, 25000); await settle(A);
        ok(v && v.shown && v.pin && !mid.shown, 'B7 [BR] 回呼頁 LIFF 初始化較慢（5 秒）：初始化完成後才接續開清單', 'N', JSON.stringify({ mid, v }));
        await A.context.close();
      });
      await step('B8', 'N', async () => {
        // 同一分頁：第一次開啟 → 重新整理（不重開、不重算）→ 同一回呼再到達（不重開）→ 再次點同一則通知（新的開啟，另計一次）
        const u = M[20];
        const A = await openPage({ tag: 'B8', u, url: null, liff: { mode: 'login_cb' } });
        const first = cbLink(P.rs, RT.a, { state: 'stB8first0001' });
        await A.page.goto(first, { waitUntil: 'domcontentloaded' });
        const v1 = await shownList(A, 20000); await settle(A);
        const n1 = (await clicks(P.rs)).filter((x) => x.line_user_id === u).length;
        await A.page.evaluate(() => { try { closeDemandSheet(); } catch (e) {} }); await sleep(500);
        await A.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(6000);
        const v2 = await ui(A.page); const n2 = (await clicks(P.rs)).filter((x) => x.line_user_id === u).length;
        await A.page.goto(first, { waitUntil: 'domcontentloaded' }); await sleep(6000);
        const v3 = await ui(A.page); const n3 = (await clicks(P.rs)).filter((x) => x.line_user_id === u).length;
        // 再次點同一則通知：一次導向頁（新的一次開啟）→ 替身模擬登入返回回呼頁（新的回呼）
        await A.page.goto(primaryLink(P.rs, RT.a), { waitUntil: 'domcontentloaded' });
        await sleep(1500); // 一次導向頁 → 回呼頁（會員 Gate 會依既有規則整理回呼參數，因此不以網址判斷）
        const v4 = await shownList(A, 25000); await settle(A, 3000);
        const rows = (await clicks(P.rs)).filter((x) => x.line_user_id === u);
        ok(v1 && v1.shown && n1 === 1 && !v2.shown && n2 === 1 && !v3.shown && n3 === 1 && v4 && v4.shown && rows.length === 2 && rows[0].open_key !== rows[1].open_key,
          'B8 [BR][DB] 去重：第一次開清單 1 次；重新整理與同一回呼重複到達不重開、不重算；再次點同一則通知是新的開啟（新 open_key，共 2 次）', 'N', JSON.stringify({ v1: !!(v1 && v1.shown), n1, v2: v2.shown, n2, v3: v3.shown, n3, v4: !!(v4 && v4.shown), rows: rows.length }));
        await A.context.close();
      });
      await step('B9', 'G', async () => {
        // 不同通知批次（rt 不同）的同一商品：各自是新的開啟
        const u = M[21];
        const A = await openPage({ tag: 'B9', u, url: outerLink(P.rs, RT.a), liff: {} });
        await shownList(A); await settle(A);
        await A.page.goto(outerLink(P.rs, RT.b), { waitUntil: 'domcontentloaded' });
        const v = await shownList(A); await settle(A);
        const rows = (await clicks(P.rs)).filter((x) => x.line_user_id === u);
        ok(v && v.shown && rows.length === 2 && new Set(rows.map((r) => r.tracking_id)).size === 2, 'B9 [BR][DB] 不同通知批次：各記錄 1 次開啟', 'G', JSON.stringify({ rows }));
        await A.context.close();
      });
      await step('B10', 'N', async () => {
        // 回呼頁：商品對照失敗（500／非 JSON／逾時）→ 仍開清單並說明
        const res = [];
        for (const how of ['500', 'nonjson', 'timeout']) {
          const A = await openPage({ tag: 'B10' + how, u: M[22], url: null, liff: { mode: 'cb_no_redirect' } });
          A.st.fail = (rq) => /product-ref/.test(rq.url()) ? (how === '500' ? { status: 500, body: '{"success":false}', contentType: 'application/json' } : how === 'nonjson' ? { status: 200, body: '<html>oops', contentType: 'text/html' } : null) : null;
          if (how === 'timeout') A.st.hold = (rq) => /product-ref/.test(rq.url());
          await A.page.goto(cbLink(P.rs, RT.a), { waitUntil: 'domcontentloaded' });
          const v = await shownList(A, 25000);
          res.push({ how, shown: !!(v && v.shown), note: v && v.note });
          A.st.hold = null; await release(A);
          await A.context.close();
        }
        ok(res.every((x) => x.shown && /暫時無法確認/.test(x.note || '')), 'B10 [BR] 回呼頁商品對照 500／非 JSON／逾時：仍開清單並說明', 'N', JSON.stringify(res));
      });
      await step('B11', 'N', async () => {
        // 回呼頁：本人資料讀取失敗 → 提供重新載入；重試成功後顯示清單
        const A = await openPage({ tag: 'B11', u: M[23], url: null, liff: { mode: 'cb_no_redirect' } });
        A.st.fail = (rq) => /\/api\/product-demand\/mine(\?|$)/.test(rq.url()) ? { status: 500, body: '{"success":false}', contentType: 'application/json' } : null;
        await A.page.goto(cbLink(P.rs, RT.a), { waitUntil: 'domcontentloaded' });
        const v0 = await until(async () => { const x = await ui(A.page); return x.shown && (x.retry || x.error) ? x : null; }, 20000);
        A.st.fail = null;
        await A.page.click('#dmRetryList').catch(() => {});
        const v1 = await until(async () => { const x = await ui(A.page); return x.shown && x.rows.length ? x : null; }, 10000);
        ok(v0 && v0.retry && v1 && v1.pin, 'B11 [BR] 回呼頁本人資料讀取失敗：顯示重新載入入口；重試後顯示清單並置頂', 'N', JSON.stringify({ v0, v1 }));
        await A.context.close();
      });
      await step('B12', 'G', async () => {
        // 等待期間顧客自行開啟購物車：不搶畫面，改顯示通知入口
        const A = await openPage({ tag: 'B12', u: M[24], url: null, liff: {}, cart: cartVal({ [P.plain]: 1 }) });
        A.st.hold = (rq) => /product-ref/.test(rq.url());
        await A.page.goto(outerLink(P.rs, RT.a), { waitUntil: 'domcontentloaded' });
        await A.page.waitForFunction(() => typeof openCartSheet === 'function' && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {}); await sleep(800);
        await A.page.evaluate(() => { try { openCartSheet(); } catch (e) {} }); await sleep(300);
        A.st.hold = null; await release(A); await sleep(2500);
        const v = await ui(A.page);
        ok(!v.shown && v.noticeBtn, 'B12 [BR] 等待期間顧客自行開啟購物車：不搶畫面，顯示「查看我的補貨登記」入口', 'G', JSON.stringify(v));
        await A.context.close();
      });
      await step('B13', 'G', async () => {
        // 無追蹤參數的舊通知（外層）；隱藏商品通知
        const A = await openPage({ tag: 'B13', u: M[25], url: outerLink(P.rs, ''), liff: {} });
        const v1 = await shownList(A); await settle(A);
        const before = (await clicks(P.rs)).filter((x) => x.line_user_id === M[25]).length;
        await A.page.goto(outerLink(P.hid, RT.h), { waitUntil: 'domcontentloaded' });
        const v2 = await shownList(A); await settle(A);
        ok(v1 && v1.shown && v1.pin && before === 0 && v2 && v2.shown && /未在 LINE 點餐頁提供/.test(v2.note), 'B13 [BR][DB] 無追蹤參數的舊通知：開清單但不記錄開啟；隱藏商品通知：開清單並說明', 'G', JSON.stringify({ v1, before, v2 }));
        await A.context.close();
      });
      await step('B14', 'G', async () => {
        // 一般登入回呼、付款返回、一般頁不被誤判成補貨通知
        const res = [];
        for (const [k, url] of [['login_cb', pageUrl('&code=TESTCODEQ&state=q1&liffClientId=2000000000&liff.state=' + encodeURIComponent('?store_id=' + STORE))], ['linepay_cancel', pageUrl('&linepay=cancel')], ['plain', pageUrl()],
          ['recovery_with_state', pageUrl('&recovery_token=xx&code=TESTCODER&liffClientId=2000000000&liff.state=' + liffState(P.rs, RT.a))]]) {
          // Recovery：SDK 替身設為載入失敗（只驗證本頁程式不把 liff.state 內的通知當成本次入口）
          const A = await openPage({ tag: 'B14' + k, u: M[26], url, liff: { mode: k === 'recovery_with_state' ? 'sdk_fail' : 'cb_no_redirect' } }); await sleep(5000);
          const v = await ui(A.page); res.push({ k, shown: v.shown, notice: v.notice });
          await A.context.close();
        }
        ok(res.every((x) => !x.shown && !/補貨/.test(x.notice || '')), 'B14 [BR] 一般登入回呼、付款返回、一般頁、Recovery（即使 liff.state 內有通知參數）：不誤開清單', 'G', JSON.stringify(res));
      });
      await step('B15', 'N', async () => {
        // 內外層店別衝突：不混用，顯示通知無效說明
        const A = await openPage({ tag: 'B15', u: M[27], url: cbLink(P.rs, RT.a, { innerStore: 'store_002' }), liff: { mode: 'cb_no_redirect' }, wait: 500 }); await sleep(5000);
        const v = await ui(A.page); const st = await A.page.evaluate(() => LINE_STORE_ID);
        ok(!v.shown && /通知連結無效/.test(v.notice) && st === STORE, 'B15 [BR] liff.state 內外層店別不同：不開清單、不採用內層店別，顯示「通知連結無效」', 'N', JSON.stringify({ v, st }));
        await A.context.close();
      });
      await step('B16', 'N', async () => {
        // 手機可讀診斷：回呼頁留下原因碼；以 restock_diag=1 開啟點餐頁可看到（一般頁不顯示）
        const A = await openPage({ tag: 'B16', u: M[28], url: cbLink(P.rs, RT.a), liff: { mode: 'cb_no_redirect' }, wait: 500 });
        await shownList(A, 20000); await settle(A);
        await A.page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await sleep(2500);
        const plainPanel = await A.page.evaluate(() => !!document.getElementById('restockDiagPanel'));
        await A.page.goto(pageUrl('&restock_diag=1'), { waitUntil: 'domcontentloaded' }); await sleep(2500);
        const txt = await A.page.evaluate(() => ((document.getElementById('restockDiagPanel') || {}).innerText || ''));
        await shot(A.page, 'b16_diag_panel.png');
        const ls = await A.page.evaluate(() => Object.keys(localStorage).filter((k) => /restock_link_diag/.test(k)).map((k) => localStorage.getItem(k)).join('\n'));
        ok(!plainPanel && /liff_state_cb/.test(txt) && /list_shown/.test(txt) && !/TESTCODE|product_ref=|r590Track|member_session/.test(ls + txt),
          'B16 [BR][ST] 手機可讀診斷：restock_diag=1 顯示入口種類與階段（liff_state_cb … list_shown）；一般頁不顯示；不含授權碼、商品或追蹤識別、會員憑證', 'N', JSON.stringify({ plainPanel, txt: txt.slice(0, 600) }));
        await A.context.close();
      });
      await step('B17', 'G', async () => {
        // 等待期間換會員：舊回應不替新會員開清單或記錄
        const A = await openPage({ tag: 'B17', u: M[29], url: null, liff: {} });
        A.st.hold = (rq) => /product-ref/.test(rq.url());
        await A.page.goto(outerLink(P.rs, RT.a), { waitUntil: 'domcontentloaded' });
        await A.page.waitForFunction(() => document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {}); await sleep(800);
        await A.page.evaluate(([k, v]) => localStorage.setItem(k, v), [SKEY, sessVal(M[30])]);
        A.st.hold = null; await release(A); await sleep(4000);
        const v = await ui(A.page); const cl = (await clicks(P.rs)).filter((x) => x.line_user_id === M[29] || x.line_user_id === M[30]);
        ok(!v.shown && cl.length === 0, 'B17 [BR][DB] 等待期間換會員：舊回應不開清單、不記錄開啟', 'G', JSON.stringify({ v, cl }));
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
  const out = { root: H.ROOT, clock_offset_ms: OFF, pass: sm.passCount, fail: sm.failCount, shots: SHOT_DIR, results: sm.results.map((r) => ({ ok: r.ok, name: r.name, detail: String(r.detail || '').slice(0, 5000) })) };
  if (process.env.R590_RESULT_FILE) fs.writeFileSync(process.env.R590_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R590_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
