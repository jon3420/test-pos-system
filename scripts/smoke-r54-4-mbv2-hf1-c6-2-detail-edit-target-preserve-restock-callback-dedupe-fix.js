#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-detail-edit-target-preserve-restock-callback-dedupe-fix.js
// R54.4／MBV2-HF1-C6.2「商品編輯目標份數保留與補貨通知回呼去重補修」—— 新驗收
// 同一份腳本、同一組業務斷言：先跑未修改基準（DETAIL_CART_QTY_SYNC_RESTOCK_LIFF_RESUME_FIX），再跑修正版。
// 本檔沿用上一輪驗收的測試骨架（SDK 替身、時鐘、資料隔離）；另加「菜單回應替身」（st.menuMod）：
//   以真實 /api/line-menu 回應為底，只改指定商品的 line_quota.remaining 或 sale_status，模擬「最新額度降低／暫停販售」。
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
// 環境變數：R591_STEP、R591_SHOT_DIR、R591_RESULT_FILE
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

const SHOT_DIR = process.env.R591_SHOT_DIR || H.tmpDir('r591-shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });
const ok = (cond, name, cls, detail) => H.assert(!!cond, `${name} [${cls}]`, detail);
const STEP_RE = process.env.R591_STEP ? new RegExp(process.env.R591_STEP) : null;
async function step(name, cls, fn) { if (STEP_RE && !STEP_RE.test(name)) return; try { await fn(); } catch (e) { H.assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); } }
const LIB = path.join(__dirname, 'lib');
const CLOCK = path.join(LIB, 'c4-test-clock.js');
const D0 = H.tmpDir('r591-lp');
const LP = { ctrl: path.join(D0, 'ctrl.json'), state: path.join(D0, 'state.json'), log: path.join(D0, 'calls.jsonl'), real: path.join(D0, 'real.txt'), unexpected: path.join(D0, 'unexpected.txt') };
fs.writeFileSync(LP.ctrl, '{}'); fs.writeFileSync(LP.state, JSON.stringify({ tx: {} })); fs.writeFileSync(LP.log, ''); fs.writeFileSync(LP.real, ''); fs.writeFileSync(LP.unexpected, '');
const MSPATH = path.join(H.ROOT, 'utils', 'lineMemberSession.js');
const SESS = new Map();
const S = (u) => { if (!SESS.has(u)) SESS.set(u, execFileSync(process.execPath, ['-r', CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString()); return SESS.get(u); };

// LINE SDK 替身（模擬部分見檔頭）
const SDK2 = `(function(){
  function log(k){ try{ var o=JSON.parse(sessionStorage.getItem('__r590liff')||'{}'); o[k]=(o[k]||0)+1; sessionStorage.setItem('__r590liff',JSON.stringify(o)); }catch(e){} }
  var cfg=window.__R591_LIFF||{};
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
  const C = await C45.boot('r591', { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout', line_closed_dates: JSON.stringify([C45.twDate(3)]) }, seed, env: envFor() });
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
  for (const i of [11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30]) { await reg(M[i], P.rs, 2); }
  await reg(M[1], P.plain, 1);
  // 回呼網址：state 'present'（每次不同）／'missing'（完全沒有）／'empty'（空字串）；code 由呼叫端指定
  const cbUrl = (pid, rt, code, stateMode, stv) => `${C.s.base}/line-order.html?store_id=${STORE}&code=${code}${stateMode === 'missing' ? '' : '&state=' + (stateMode === 'empty' ? '' : stv)}&liffClientId=2000000000&liffRedirectUri=x&liff.state=${liffState(pid, rt)}`;
  const fnvOld = (raw) => { let h1 = 0x811c9dc5, h2 = 0x01000193 ^ raw.length; for (let i = 0; i < raw.length; i++) { const c = raw.charCodeAt(i); h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0; h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0; h2 ^= h2 >>> 13; } return ('0000000' + h1.toString(16)).slice(-8) + ('0000000' + (h2 >>> 0).toString(16)).slice(-8); };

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
      await context.addInitScript(([skey, sess, ckey, cartv, liff]) => { window.__R591_LIFF = liff || {}; window.__C54_POLL_MS = 600000; try { if (!sessionStorage.getItem('__r590seed')) { sessionStorage.setItem('__r590seed', '1'); if (sess) localStorage.setItem(skey, sess); if (cartv) localStorage.setItem(ckey, cartv); } } catch (e) {} }, [SKEY, opts.u ? sessVal(opts.u) : '', CKEY, opts.cart || '', opts.liff || null]);
      const page = await context.newPage();
      const st = { events: [], held: [], hold: null, fail: null, mineMod: null, menuMod: null };
      await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => { blocked.push(route.request().url().slice(0, 80)); return route.abort(); });
      await page.route('https://static.line-scdn.net/**', (route) => (opts.liff && opts.liff.mode === 'sdk_fail') ? route.fulfill({ status: 404, body: '' }) : route.fulfill({ status: 200, contentType: 'application/javascript', body: SDK2 }));
      await page.route(/\/api\//, async (route) => {
        const rq = route.request();
        if (st.fail) { const f = st.fail(rq); if (f) return f === 'abort' ? route.abort() : route.fulfill(f); }
        if (st.hold && st.hold(rq)) { st.held.push(route); return; }
        if (st.menuMod && /\/api\/line-menu(\?|$)/.test(rq.url())) { const fn = st.menuMod; const resp = await route.fetch(); let body = await resp.text(); try { body = JSON.stringify(fn(JSON.parse(body))); } catch (e) {} return route.fulfill({ response: resp, body }); }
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

    // 菜單回應替身：只改指定商品
    const capTo = (pid, cap) => (j) => { (j.data.products || []).forEach((p) => { if (Number(p.id) === pid) { p.line_quota = Object.assign({}, p.line_quota || {}, { hasQuota: true, remaining: cap }); } }); return j; };
    const pauseIt = (pid) => (j) => { (j.data.products || []).forEach((p) => { if (Number(p.id) === pid) p.sale_status = 'paused'; }); return j; };
    // 實際背景刷新流程：最新菜單（_c62RefreshMenuForAdd）→ 本人資料刷新（_pdReloadMine → _pdDetailRefresh）
    const bgRefresh = async (A, pid) => { await A.page.evaluate(async (id) => { await _c62RefreshMenuForAdd(id, 4000); await _pdReloadMine(); }, pid); await sleep(600); };
    const minePrimed = (A) => until(async () => A.page.evaluate(() => typeof _pdMineValid === 'function' && _pdMineValid()), 8000);
    try {
      // ═════════════════════ 缺口 A：調整模式保留顧客的目標份數 ═════════════════════
      await step('EA1', 'N', async () => {
        const A = await openPage({ tag: 'EA1', cart: cartVal({ [P.plain]: 3 }) });
        await openDetailByCard(A, P.plain); await plus(A, 1); const d0 = await det(A);
        A.st.menuMod = capTo(P.plain, 3); // 按下更新時，最新菜單：最多 3 份
        await pressBtn(A, 3000);
        const d1 = await det(A); const c = await cartAll(A, P.plain); const ev = evOf(A, P.plain);
        await shot(A.page, 'ea1_submit_cap_lowered.png');
        ok(d0.qty === 4 && d1.open && d1.qty === 4 && /無法更新為 4 份/.test(d1.label) && d1.addDis === true && /購物車維持 3 份/.test(d1.msg + d1.reason) && consistent(c, P.plain, 3) && ev.length === 0,
          'EA1 [BR][ST][EV] 送出時最新額度降為 3：拒絕增加、詳情仍為顧客選的 4、按鈕「無法更新為 4 份」停用並說明；購物車 3、無事件', 'N', JSON.stringify({ d0: [d0.qty, d0.label], d1, c, ev }));
        await A.context.close();
      });
      await step('EA2', 'N', async () => {
        const A = await openPage({ tag: 'EA2', u: M[1], cart: cartVal({ [P.plain]: 3 }) }); await minePrimed(A);
        await openDetailByCard(A, P.plain); await plus(A, 1);
        A.st.menuMod = capTo(P.plain, 3); await bgRefresh(A, P.plain);
        const d1 = await det(A); const c = await cartAll(A, P.plain);
        ok(d1.qty === 4 && d1.plusDis === true && d1.addDis === true && /4 份目前無法更新/.test(d1.reason) && consistent(c, P.plain, 3) && evOf(A, P.plain).length === 0,
          'EA2 [BR] 背景刷新（最新菜單＋本人資料 → 詳情刷新）上限降為 3：詳情保留未確認的 4 並說明無法更新、＋停用；購物車 3、無事件', 'N', JSON.stringify({ d1, c: c.mem }));
        await A.context.close();
      });
      await step('EA3', 'N', async () => {
        const A = await openPage({ tag: 'EA3', u: M[1], cart: cartVal({ [P.ev]: 3 }) }); await minePrimed(A);
        await openDetailByCard(A, P.ev); await plus(A, 2);
        A.st.menuMod = capTo(P.ev, 4); await bgRefresh(A, P.ev);
        const d1 = await det(A); await plus(A, 1); const d2 = await det(A);
        await minus(A, 1); const d3 = await det(A); await plus(A, 1); const d4 = await det(A);
        ok(d1.qty === 5 && d1.plusDis === true && d2.qty === 5 && d3.qty === 4 && /更新購物車為 4 份/.test(d3.label) && d3.addDis === false && d4.qty === 4,
          'EA3 [BR] 目標 5、上限降為 4：詳情仍 5、＋停用且按了不變；按 − 只減 1 變 4（不跳到其他數字），4 可更新；再按 ＋ 不超過 4', 'N', JSON.stringify({ d1: [d1.qty, d1.plusDis, d1.label], d2: d2.qty, d3: [d3.qty, d3.label], d4: d4.qty }));
        await pressBtn(A, 3500);
        const c = await cartAll(A, P.ev); const ev = evOf(A, P.ev);
        ok(consistent(c, P.ev, 4, 11) && JSON.stringify(ev) === '["+1"]',
          'EA4 [BR][ST][EV] 顧客自行減到合法的 4 後確認：購物車才變 4，事件只記差額 +1', 'G', JSON.stringify({ c, ev }));
        await A.context.close();
      });
      await step('EA5', 'N', async () => {
        const A = await openPage({ tag: 'EA5', u: M[1], cart: cartVal({ [P.guard]: 3 }) }); await minePrimed(A);
        await openDetailByCard(A, P.guard); await plus(A, 1);
        A.st.menuMod = pauseIt(P.guard); await bgRefresh(A, P.guard);
        const d1 = await det(A); await pressBtn(A, 1200); const d2 = await det(A);
        const c = await cartAll(A, P.guard);
        await shot(A.page, 'ea5_paused_target_kept.png');
        ok(d1.qty === 4 && /暫停/.test(d1.reason) && d1.addDis === true && d2.open && d2.qty === 4 && c.mem[P.guard] === 3 && evOf(A, P.guard).length === 0,
          'EA5 [BR] 調整中商品改為暫停販售：保留目標 4、說明暫停、不能提交；購物車 3、無事件', 'N', JSON.stringify({ d1, d2: d2.qty, c: c.mem }));
        await closeDetail(A); await openDetailByCard(A, P.guard); // 重新開啟（讀實際購物車 3），與上一段的目標份數無關
        await minus(A, 1); const d3 = await det(A); await pressBtn(A); const c2 = await cartAll(A, P.guard);
        ok(d3.qty === 2 && /更新購物車為 2 份/.test(d3.label) && c2.mem[P.guard] === 2 && JSON.stringify(evOf(A, P.guard)) === '["-1"]',
          'EA5b [BR][EV] 暫停販售時仍可減少：重開詳情 3→2 後更新，購物車 2、事件 −1', 'G', JSON.stringify({ d3, c2: c2.mem }));
        await A.context.close();
      });
      await step('EA6', 'G', async () => {
        const A = await openPage({ tag: 'EA6', cart: cartVal({ [P.conf]: 3 }) });
        await openDetailByCard(A, P.conf); await minus(A, 1);
        await A.page.evaluate((id) => { chgQty(id, 1); }, P.conf);
        await pressBtn(A, 1200); const d1 = await det(A); const c1 = await cartAll(A, P.conf);
        await minus(A, 1); await pressBtn(A); const c2 = await cartAll(A, P.conf);
        ok(c1.mem[P.conf] === 4 && d1.qty === 4 && /變更/.test(d1.msg) && c2.mem[P.conf] === 3,
          'EA6 [BR] 實際購物車被其他入口改為 4：不覆蓋、顯示 4 並說明；重新確認 3 後才變 3', 'G', JSON.stringify({ d1, c1: c1.mem, c2: c2.mem }));
        await A.context.close();
      });
      await step('EA7', 'G', async () => {
        const A = await openPage({ tag: 'EA7', cart: cartVal({ [P.over]: 5 }) });
        const d0 = await openDetailByCard(A, P.over); await minus(A, 1); const d1 = await det(A); await pressBtn(A);
        const c = await cartAll(A, P.over);
        ok(d0.qty === 5 && d0.plusDis === true && d1.qty === 4 && /更新購物車為 4 份/.test(d1.label) && c.mem[P.over] === 4 && JSON.stringify(evOf(A, P.over)) === '["-1"]',
          'EA7 [BR][EV] 已超量（上限 2、購物車 5）：顯示 5、不能增加；− 後為 4（不自動截成 2）並可更新為 4，事件 −1', 'G', JSON.stringify({ d0, d1, c: c.mem }));
        await A.context.close();
      });
      await step('EA8', 'G', async () => {
        const res = [];
        for (const how of ['close', 'other', 'member', 'logout']) {
          const A = await openPage({ tag: 'EA8' + how, u: M[9], cart: cartVal({ [P.guard]: 3 }) });
          await openDetailByCard(A, P.guard); await plus(A, 1);
          A.st.hold = (rq) => /\/api\/line-menu/.test(rq.url());
          await A.page.click('.pdm-overlay.pdm-open .pdm-add-btn').catch(() => {}); await sleep(500);
          if (how === 'close') await A.page.evaluate(() => ProductDetailModal.close());
          if (how === 'other') await A.page.evaluate((id) => openProductDetail(id, { entry: 'card' }), P.plain);
          if (how === 'member') await A.page.evaluate(([k, v]) => localStorage.setItem(k, v), [SKEY, sessVal(M[10])]);
          if (how === 'logout') await A.page.evaluate((k) => localStorage.removeItem(k), SKEY);
          A.st.hold = null; await release(A); await sleep(1500);
          const c = await cartAll(A, P.guard); res.push({ how, q: c.mem[P.guard], ev: evOf(A, P.guard) });
          await A.context.close();
        }
        ok(res.every((x) => x.q === 3 && x.ev.length === 0), 'EA8 [BR][EV] 慢回應期間關閉／換商品／換會員／登出：舊回應不修改購物車、不記錄事件', 'G', JSON.stringify(res));
      });
      await step('EA9', 'G', async () => {
        const A = await openPage({ tag: 'EA9', cart: cartVal({ [P.plain]: 3 }) });
        await openDetailByCard(A, P.plain); await plus(A, 1); await closeDetail(A);
        const d = await openDetailByCard(A, P.plain); const c = await cartAll(A, P.plain);
        await closeDetail(A);
        const d2 = await openDetailByCard(A, P.rl); await plus(A, 2); const d3 = await det(A); await pressBtn(A); const c2 = await cartAll(A, P.rl);
        ok(d.qty === 3 && c.mem[P.plain] === 3 && d2.qty === 1 && /加入購物車/.test(d2.label) && d3.qty === 3 && c2.mem[P.rl] === 3 && JSON.stringify(evOf(A, P.rl).map(Number).reduce((a, b) => a + b, 0)) === '3',
          'EA9 [BR] 關閉未確認的 4 後重開讀實際 3（不保留草稿）；一般新增流程不變（預設 1、加入 3 → 3）', 'G', JSON.stringify({ d: d.qty, d2: [d2.qty, d2.label], c2: c2.mem }));
        await A.context.close();
      });
      await step('EA10', 'G', async () => {
        const A = await openPage({ tag: 'EA10', url: null });
        await A.page.goto(`${C.s.base}/line-shipping.html?store_id=${STORE}`, { waitUntil: 'domcontentloaded' });
        await until(async () => A.page.evaluate(() => typeof ProductDetailModal !== 'undefined'), 10000); await sleep(800);
        const r = await A.page.evaluate(async () => {
          const got = []; ProductDetailModal.open({ id: 99901, name: '宅配測試', price: 100, startQty: 1, maxQty: 2 }, { onAddToCart: (p, q) => { got.push(q); return true; } });
          const ov = document.querySelector('.pdm-overlay.pdm-open');
          ov.querySelector('.pdm-plus').click(); ov.querySelector('.pdm-plus').click();
          const s1 = { qty: ov.querySelector('.pdm-qty-num').textContent, plusDis: ov.querySelector('.pdm-plus').disabled, label: ov.querySelector('.pdm-add-btn').textContent.trim(), hint: !!ov.querySelector('.pdm-edit-hint') };
          ov.querySelector('.pdm-add-btn').click(); await new Promise((r) => setTimeout(r, 100));
          return { s1, got };
        });
        ok(r.s1.qty === '2' && r.s1.plusDis === true && r.s1.label === '加入購物車' && !r.s1.hint && JSON.stringify(r.got) === '[2]',
          'EA10 [BR] 宅配頁（未啟用編輯模式）：上限 2 時＋停在 2、加入呼叫 onAddToCart(2)，行為不變', 'G', JSON.stringify(r));
        await A.context.close();
      });

      // ═════════════════════ 缺口 B：回呼識別（state 正常／缺少／空字串）═════════════════════
      const VAR = [['present', 21], ['missing', 22], ['empty', 23]];
      for (const [sm, mi] of VAR) {
        await step('EB-' + sm, sm === 'present' ? 'G' : 'N', async () => {
          const u = M[mi]; const mine = async () => (await clicks(P.rs)).filter((x) => x.line_user_id === u);
          const A = await openPage({ tag: 'EB' + sm, u, url: null, liff: { mode: 'cb_no_redirect' } });
          const first = cbUrl(P.rs, RT.a, 'CODEA' + sm + '000111', sm, 'stA' + sm);
          await A.page.goto(first, { waitUntil: 'domcontentloaded' });
          const v1 = await shownList(A, 20000); await settle(A); const n1 = (await mine()).length;
          await A.page.evaluate(() => { try { closeDemandSheet(); } catch (e) {} });
          // 同一回呼重送
          await A.page.goto(first, { waitUntil: 'domcontentloaded' }); await sleep(6000);
          const v2 = await ui(A.page); const n2 = (await mine()).length;
          // 重新整理
          await A.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(6000);
          const v3 = await ui(A.page); const n3 = (await mine()).length;
          // 返回（先到一般頁再返回同一回呼頁）
          await A.page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await sleep(1500);
          await A.page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {}); await sleep(6000);
          const v4 = await ui(A.page); const n4 = (await mine()).length;
          ok(v1 && v1.shown && v1.pin && n1 === 1 && !v2.shown && n2 === 1 && !v3.shown && n3 === 1 && !v4.shown && n4 === 1,
            `EB1-${sm} [BR][DB] state ${sm}：第一次回呼開清單（1 次）；同一回呼重送、重新整理、返回皆不重開、不重算`, 'G', JSON.stringify({ v1: !!(v1 && v1.shown), n1, v2: v2.shown, n2, v3: v3.shown, n3, v4: v4.shown, n4 }));
          // 不同新回呼（相同 liffClientId、不同 code）
          await A.page.goto(cbUrl(P.rs, RT.a, 'CODEB' + sm + '000222', sm, 'stB' + sm), { waitUntil: 'domcontentloaded' });
          const v5 = await shownList(A, 20000); await settle(A, 3000);
          const rows = await mine();
          const diag = await A.page.evaluate(() => (window.__RESTOCK_LINK_DIAG__ || {}).stages || []);
          ok(v5 && v5.shown && v5.pin && rows.length === 2 && rows[0].open_key !== rows[1].open_key,
            `EB2-${sm} [BR][DB] state ${sm}：不同新回呼（同 liffClientId、不同 code）再次開清單，新 open_key（共 2 次）`, sm === 'present' ? 'G' : 'N', JSON.stringify({ v5: !!(v5 && v5.shown), rows: rows.length, keys: rows.map((r) => String(r.open_key).slice(0, 8)), diag }));
          const store = await A.page.evaluate(() => JSON.stringify(Object.assign({}, sessionStorage)) + JSON.stringify(Object.assign({}, localStorage)));
          ok(!/CODEA|CODEB|code=|access_token|id_token/i.test(store), `EB3-${sm} [ST] state ${sm}：保存資料與診斷不含授權碼、回呼網址或權杖`, 'G', String(store.length));
          await A.context.close();
        });
      }
      await step('EB4', 'N', async () => {
        // 舊格式去重紀錄（上一版：liffClientId｜state 的 16 位元摘要，state 缺少時固定）＋新回呼 → 不得被永久擋住
        const u = M[24]; const k = [RT.a, C45.puuid(P.rs), 'takeout', D1].join('|');
        const old = JSON.stringify({ k, at: RealDate.now() + OFF - 60000, st: 'shown', a: '00000000-0000-4000-8000-000000000001', cb: fnvOld('2000000000|') });
        const A = await openPage({ tag: 'EB4', u, url: null, liff: { mode: 'cb_no_redirect' } });
        await A.page.goto(pageUrl(), { waitUntil: 'domcontentloaded' });
        await A.page.evaluate(([key, v]) => sessionStorage.setItem(key, v), ['restock_link_opened_' + STORE, old]);
        await A.page.goto(cbUrl(P.rs, RT.a, 'CODEOLD000333', 'missing'), { waitUntil: 'domcontentloaded' });
        // R54.4 RESTOCK_CALLBACK_IDENTITY_TIMEOUT_FALLBACK_DEDUPE_FIX 調整（舊斷言：新回呼自動開清單並計 1 次）：
        //   舊格式識別只有 liffClientId｜state，無法區分不同回呼 → 本輪規則為「無法確認」，不可自動當成不同；
        //   仍不得被永久擋住：顯示「重新開啟」，按下後開清單並計 1 次。業務保護（不被擋住、計 1 次）不放寬。
        const first = (await until(async () => { const r = await A.page.evaluate(() => !!document.getElementById('restockRetryOpenBtn')); const x = await ui(A.page); return (r || x.shown) ? { retry: r, autoShown: x.shown } : null; }, 12000)) || { retry: false, autoShown: false };
        const rows0 = (await clicks(P.rs)).filter((x) => x.line_user_id === u).length;
        await A.page.evaluate(() => { const b = document.getElementById('restockRetryOpenBtn'); if (b) b.click(); });
        const v = await shownList(A, 20000); await settle(A);
        const rows = (await clicks(P.rs)).filter((x) => x.line_user_id === u);
        ok(first.retry && !first.autoShown && rows0 === 0 && v && v.shown && v.pin && rows.length === 1, 'EB4 [BR][DB] 分頁內留有舊格式去重紀錄（已顯示、固定識別、無法區分回呼）＋新回呼：不自動開啟但不被永久擋住——顯示「重新開啟」，按下後開清單並計 1 次', 'N', JSON.stringify({ first, rows0, v: !!(v && v.shown), rows: rows.length }));
        await A.context.close();
      });
      for (const [sm, mi] of [['missing', 25], ['empty', 26]]) {
        await step('EB5-' + sm, 'G', async () => {
          // 一次導向 → 替身模擬登入返回（state 缺少／空白）→ 回呼頁：只算一次；再點同一通知（新的一次導向＋新回呼）→ 再算一次
          const u = M[mi];
          const A = await openPage({ tag: 'EB5' + sm, u, url: null, liff: { mode: 'login_cb', stateMode: sm } });
          await A.page.goto(primaryLink(P.rs, RT.b), { waitUntil: 'domcontentloaded' });
          const v1 = await shownList(A, 25000); await settle(A);
          const n1 = (await clicks(P.rs)).filter((x) => x.line_user_id === u && x.tracking_id === RT.b).length;
          await A.page.evaluate(() => { try { closeDemandSheet(); } catch (e) {} });
          await A.page.goto(primaryLink(P.rs, RT.b), { waitUntil: 'domcontentloaded' }); await sleep(1500);
          const v2 = await shownList(A, 25000); await settle(A, 3000);
          const rows = (await clicks(P.rs)).filter((x) => x.line_user_id === u && x.tracking_id === RT.b);
          ok(v1 && v1.shown && n1 === 1 && v2 && v2.shown && rows.length === 2 && rows[0].open_key !== rows[1].open_key,
            `EB5-${sm} [BR][DB] state ${sm}：一次導向→登入回呼只算 1 次；再點同一通知為新的開啟（共 2 次、不同 open_key）`, 'G', JSON.stringify({ n1, rows: rows.length }));
          await A.context.close();
        });
      }
      await step('EB6', 'G', async () => {
        // 未登入（state 缺少）→ 登入入口 → 登入返回接續；匿名登入入口不計
        const A = await openPage({ tag: 'EB6', url: cbUrl(P.rs, RT.a, 'CODEANON000444', 'missing'), liff: { mode: 'cb_no_redirect' }, wait: 500 });
        const v0 = await shownList(A, 20000); await sleep(800);
        const anon = (await clicks(P.rs)).filter((x) => x.line_user_id === M[27]).length;
        await A.page.click('#dmLoginBtn').catch(() => {}); await sleep(1200);
        const back = await A.page.evaluate(() => sessionStorage.getItem('__r590_login_redirect') || '');
        await A.page.evaluate(([k, v]) => localStorage.setItem(k, v), [SKEY, sessVal(M[27])]);
        await A.page.goto((back || '').replace(/^https?:\/\/[^/]+/, C.s.base) || pageUrl(), { waitUntil: 'domcontentloaded' });
        const v1 = await until(async () => { const x = await ui(A.page); return x.shown && x.rows.length ? x : null; }, 20000); await settle(A);
        const cl = (await clicks(P.rs)).filter((x) => x.line_user_id === M[27]);
        ok(v0 && v0.login && anon === 0 && v1 && v1.shown && v1.pin && cl.length === 1, 'EB6 [BR][DB] state 缺少、未登入：先顯示登入入口（不計），登入返回後接續開本人清單計 1 次', 'G', JSON.stringify({ v0: v0 && v0.login, anon, v1: !!(v1 && v1.shown), cl: cl.length }));
        await A.context.close();
      });
      await step('EB7', 'G', async () => {
        // 不同通知批次不互相擋住（state 缺少）
        const u = M[28];
        const A = await openPage({ tag: 'EB7', u, url: cbUrl(P.rs, RT.a, 'CODEBATA000555', 'missing'), liff: { mode: 'cb_no_redirect' }, wait: 500 });
        await shownList(A, 20000); await settle(A);
        await A.page.goto(cbUrl(P.rs, RT.b, 'CODEBATB000666', 'missing'), { waitUntil: 'domcontentloaded' });
        const v = await shownList(A, 20000); await settle(A);
        const rows = (await clicks(P.rs)).filter((x) => x.line_user_id === u);
        ok(v && v.shown && rows.length === 2 && new Set(rows.map((r) => r.tracking_id)).size === 2, 'EB7 [BR][DB] state 缺少：不同通知批次各自開啟、各計 1 次', 'G', JSON.stringify({ rows: rows.length }));
        await A.context.close();
      });
      await step('EB8', 'G', async () => {
        // 換會員／登出／主動關閉後的晚到回應（回呼頁、state 缺少）
        const res = [];
        for (const how of ['member', 'logout', 'close']) {
          const u = how === 'member' ? M[29] : M[30];
          const A = await openPage({ tag: 'EB8' + how, u, url: null, liff: { mode: 'cb_no_redirect' }, cart: cartVal({ [P.plain]: 1 }) });
          A.st.hold = (rq) => /product-ref/.test(rq.url());
          await A.page.goto(cbUrl(P.rs, RT.a, 'CODELATE' + how + '0777', 'missing'), { waitUntil: 'domcontentloaded' });
          await A.page.waitForFunction(() => document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {}); await sleep(4000);
          if (how === 'member') await A.page.evaluate(([k, v]) => localStorage.setItem(k, v), [SKEY, sessVal(M[11])]);
          if (how === 'logout') await A.page.evaluate((k) => localStorage.removeItem(k), SKEY);
          if (how === 'close') await A.page.evaluate(() => { try { openCartSheet(); } catch (e) {} });
          A.st.hold = null; await release(A); await sleep(4000);
          const v = await ui(A.page); const cl = (await clicks(P.rs)).filter((x) => x.line_user_id === u || (how === 'member' && x.line_user_id === M[11]));
          res.push({ how, shown: v.shown, noticeBtn: v.noticeBtn, cl: cl.length });
          await A.context.close();
        }
        ok(res.every((x) => !x.shown && x.cl === 0),
          'EB8 [BR][DB] 回呼頁（state 缺少）等待商品對照時換會員、登出、顧客自行開購物車：晚到回應不開清單、不記錄', 'G', JSON.stringify(res));
      });
      await step('EB9', 'N', async () => {
        const A = await openPage({ tag: 'EB9', u: M[12], url: cbUrl(P.rs, RT.b, 'CODEDIAG000888', 'missing'), liff: { mode: 'cb_no_redirect' }, wait: 500 });
        await shownList(A, 20000); await settle(A);
        await A.page.goto(pageUrl('&restock_diag=1'), { waitUntil: 'domcontentloaded' }); await sleep(2500);
        const txt = await A.page.evaluate(() => ((document.getElementById('restockDiagPanel') || {}).innerText || ''));
        // R54.4 RESTOCK_CALLBACK_IDENTITY_TIMEOUT_FALLBACK_DEDUPE_FIX 調整（舊斷言：cbid_v2）：識別一律改用確定性 f2，診斷種類為 cbid_f2；
        //   「不含授權碼或摘要內容」的檢查不變，並加上 f2 摘要內容。
        ok(/cbid_(v2|f2)/.test(txt) && /list_shown/.test(txt) && !/CODEDIAG|v2:[0-9a-f]{8}|f2:[0-9a-f]{8}/.test(txt), 'EB9 [BR] 手機診斷：顯示回呼識別種類（cbid_v2／cbid_f2）與 list_shown，不含授權碼或摘要內容', 'N', txt.slice(0, 500));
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
  if (process.env.R591_RESULT_FILE) fs.writeFileSync(process.env.R591_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R591_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
