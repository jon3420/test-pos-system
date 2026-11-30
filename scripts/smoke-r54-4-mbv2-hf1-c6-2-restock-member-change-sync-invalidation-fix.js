#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-member-change-sync-invalidation-fix.js
// R54.4／MBV2-HF1-C6.2「補貨通知會員變動同步失效補修」—— 新驗收
// 同一份腳本、同一組業務斷言：先跑未修改基準（RESTOCK_CALLBACK_DIGEST_INTENT_LIFECYCLE_FIX），再跑修正版。
// 會員變動一律經由實際的 localStorage 介面（頁面既有的會員版本觀察點）；快速往返在「同一次 page.evaluate」內同步完成，
//   中間沒有 await、sleep 或輪詢等待；跨分頁變動由同一來源的第二個分頁寫入。會員工作階段為測試伺服器簽發的有效憑證。
// Web Crypto 服務邊界替身（本輪新增）：以 init script 包住 crypto.subtle.digest——hold 模式下呼叫會停在可控制的 Promise，
//   測試先確認「已進入摘要等待」（_restockDeepLinkDone 為 true 且 digest 仍在等待），再以實際介面操作（頁首按鈕、✕），
//   最後放行（__dgRelease）、拒絕（__dgReject）或不放行（逾時）。商品對照 /api/product-ref 以路由暫停後放行。
//   不替換 _initRestockDeepLink、意圖檢查、取消或開清單等待測函式。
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
// 環境變數：R593_STEP、R593_SHOT_DIR、R593_RESULT_FILE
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

const SHOT_DIR = process.env.R593_SHOT_DIR || H.tmpDir('r593-shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });
const ok = (cond, name, cls, detail) => H.assert(!!cond, `${name} [${cls}]`, detail);
const STEP_RE = process.env.R593_STEP ? new RegExp(process.env.R593_STEP) : null;
async function step(name, cls, fn) { if (STEP_RE && !STEP_RE.test(name)) return; try { await fn(); } catch (e) { H.assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); } }
const LIB = path.join(__dirname, 'lib');
const CLOCK = path.join(LIB, 'c4-test-clock.js');
const D0 = H.tmpDir('r593-lp');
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
  const C = await C45.boot('r593', { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout', line_closed_dates: JSON.stringify([C45.twDate(3)]) }, seed, env: envFor() });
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
      await context.addInitScript((hold) => { // Web Crypto 邊界：可控制的摘要
        try { const sub = crypto.subtle; const orig = sub.digest.bind(sub); window.__dg = { calls: 0, pending: 0, released: 0 };
          sub.digest = function (a, d) { window.__dg.calls++; let off = false; try { off = sessionStorage.getItem('__dg_off') === '1'; } catch (e) {}
            if (!hold || off) return orig(a, d);
            window.__dg.pending++;
            return new Promise((res, rej) => { window.__dgRelease = () => { window.__dg.pending--; window.__dg.released++; orig(a, d).then(res, rej); }; window.__dgReject = () => { window.__dg.pending--; rej(new Error('digest rejected (test)')); }; }); };
        } catch (e) {} }, !!opts.holdDigest);
      await context.addInitScript(([skey, sess, ckey, cartv, liff]) => { window.__R593_LIFF = liff || {}; window.__C54_POLL_MS = 600000; try { if (!sessionStorage.getItem('__r590seed')) { sessionStorage.setItem('__r590seed', '1'); if (sess) localStorage.setItem(skey, sess); if (cartv) localStorage.setItem(ckey, cartv); } } catch (e) {} }, [SKEY, opts.u ? sessVal(opts.u) : '', CKEY, opts.cart || '', opts.liff || null]);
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
    // ── 本輪共用流程 ──
    const inDigestWait = (A) => until(async () => A.page.evaluate(() => !!(window.__dg && window.__dg.pending > 0) && typeof _restockDeepLinkDone !== 'undefined' && _restockDeepLinkDone === true), 20000);
    const rec = (A) => A.page.evaluate((k) => { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch (e) { return 'bad'; } }, 'restock_link_opened_' + STORE);
    const notice = (A) => A.page.evaluate(() => { const n = document.getElementById('restockNotice'); return n ? n.innerText.replace(/\s+/g, ' ') : ''; });
    const mineClicks = async (u) => (await clicks(P.rs)).filter((x) => x.line_user_id === u);
    const regSnap = async (u) => dbq('SELECT product_id, desired_qty, status FROM product_demand_requests WHERE store_id=? AND line_user_id=? ORDER BY id', [STORE, u]);
    const cartState = (A) => A.page.evaluate((k) => { const s = JSON.parse(localStorage.getItem(k) || 'null') || {}; return JSON.stringify({ cart: s.cart || {}, mode: s.order_mode || '', date: s.pickup_date || '', intent: s.date_intent || null }); }, CKEY);
    // 進入摘要等待 → 執行顧客操作 → 放行摘要 → 放行商品對照 → 等結果
    async function digestScenario(tag, opts, during, digestAction) {
      const A = await openPage(Object.assign({ tag, url: null, liff: { mode: 'cb_no_redirect' }, holdDigest: true }, opts));
      A.st.hold = (rq) => /product-ref/.test(rq.url());
      await A.page.goto(opts.cb, { waitUntil: 'domcontentloaded' });
      const entered = await inDigestWait(A);
      const pre = await A.page.evaluate(() => ({ stages: ((window.__RESTOCK_LINK_DIAG__ || {}).stages || []).slice(), intent: !!(typeof _restockOpenIntent !== 'undefined' && _restockOpenIntent) }));
      await during(A);
      if (digestAction === 'release') await A.page.evaluate(() => window.__dgRelease && window.__dgRelease());
      else if (digestAction === 'reject') await A.page.evaluate(() => window.__dgReject && window.__dgReject());
      await sleep(1800); // 摘要放行後（或 1.5 秒逾時後）流程前進到商品對照
      A.st.hold = null; await release(A);
      await sleep(4500);
      return { A, entered: !!entered, pre };
    }
    const openHeaderList = async (A) => { await A.page.click('#myDemandsBtn', { timeout: 2000 }).catch(async () => { await A.page.evaluate(() => document.getElementById('myDemandsBtn').click()); }); await until(async () => (await ui(A.page)).shown, 3000); };
    const closeList = async (A) => { await A.page.click('#dmClose', { timeout: 2000 }).catch(() => {}); await until(async () => !(await ui(A.page)).shown, 3000); };
    const epoch = (A) => A.page.evaluate(() => window._c62MemEpoch);
    // 同一次 JavaScript 執行內的連續會員變動（不 await、不 sleep、不等輪詢）
    const syncSeq = (A, ops) => A.page.evaluate(([k, ops]) => { const e0 = window._c62MemEpoch; for (const [op, v] of ops) { if (op === 'set') localStorage.setItem(k, v); else if (op === 'rm') localStorage.removeItem(k); else if (op === 'clear') localStorage.clear(); else if (op === 'setk') localStorage.setItem(v[0], v[1]); } return window._c62MemEpoch - e0; }, [SKEY, ops]);
    const outcome = async (A, users) => { const v = await ui(A.page); const r = await rec(A); const n = await notice(A); const cl = {}; for (const u of users) cl[u.slice(-4)] = (await mineClicks(u)).length; return { shown: v.shown, restock: v.restock, pin: v.pin, st: r && r.st, notice: n, cl }; };
    const noOpen = (o) => !o.shown && !(o.st === 'shown') && !/正在開啟|本次通知/.test(o.notice) && Object.values(o.cl).every((x) => x === 0);
    try {
      // ═════════════════════ 必須修好 ═════════════════════
      await step('MS1', 'N', async () => {
        const a = M[11], b = M[12]; let d = null;
        const cartV = cartVal({ [P.plain]: 2 }, { date_intent: { date: D1, modes: ['takeout', 'delivery'], src: 'bundle' } }); const r0 = await regSnap(a);
        const { A, entered } = await digestScenario('MS1', { u: a, cart: cartV, cb: cbUrl(P.rs, RT.a, 'CODEMS1A0001', 'missing') }, async (A) => { d = await syncSeq(A, [['set', sessVal(b)], ['set', sessVal(a)]]); }, 'release');
        const o = await outcome(A, [a, b]); const cs = JSON.parse(await cartState(A)); const r1 = await regSnap(a);
        ok(entered && d === 2 && noOpen(o), 'MS1 [BR][ST][DB] 摘要等待中同一次執行內 A→B→A（會員版本 +2）→ 放行摘要與商品對照：舊通知不開清單、不寫 shown、A／B 都不記錄', 'N', JSON.stringify({ entered, d, o }));
        ok(JSON.stringify(cs.cart) === JSON.stringify(JSON.parse(cartV).cart) && cs.mode === 'takeout' && JSON.stringify(r1) === JSON.stringify(r0), 'MS1b [ST][DB] 失效不改購物車、取餐方式、日期意圖與本人登記', 'G', JSON.stringify({ cs }));
        // 失效後，新的通知仍可開啟（+1）
        await A.page.evaluate(() => sessionStorage.setItem('__dg_off', '1'));
        await A.page.goto(cbUrl(P.rs, RT.a, 'CODEMS1B0002', 'missing'), { waitUntil: 'domcontentloaded' });
        const v2 = await shownList(A, 20000); await settle(A); const ca = (await mineClicks(a)).length;
        ok(v2 && v2.shown && v2.pin && ca === o.cl[a.slice(-4)] + 1, 'MS1c [BR][DB] 失效後，新的通知回呼仍開清單並記 1 次', 'G', JSON.stringify({ before: o.cl, after: ca }));
        await A.context.close();
      });
      await step('MS2', 'N', async () => {
        const a = M[13]; let d = null;
        const { A, entered } = await digestScenario('MS2', { u: a, cb: cbUrl(P.rs, RT.a, 'CODEMS2A0003', 'missing') }, async (A) => { d = await syncSeq(A, [['rm'], ['set', sessVal(a)]]); }, 'release');
        const o = await outcome(A, [a]);
        ok(entered && d === 2 && noOpen(o), 'MS2 [BR][ST][DB] 摘要等待中同一次執行內 A→移除會員資料→A（版本 +2）：舊通知仍失效', 'N', JSON.stringify({ entered, d, o }));
        await A.context.close();
      });
      // ═════════════════════ 補充 ═════════════════════
      await step('MS3', 'N', async () => {
        const a = M[14]; let d = null;
        const { A, entered } = await digestScenario('MS3', { u: a, cb: cbUrl(P.rs, RT.a, 'CODEMS3A0004', 'missing') }, async (A) => { d = await syncSeq(A, [['clear'], ['set', sessVal(a)]]); }, 'release');
        const o = await outcome(A, [a]);
        ok(entered && d === 2 && noOpen(o), 'MS3 [BR][DB] localStorage.clear() 後立刻寫回 A（版本 +2）：失效', 'N', JSON.stringify({ entered, d, o }));
        await A.context.close();
      });
      await step('MS4', 'G', async () => {
        const a = M[15]; let d = null;
        const { A, entered } = await digestScenario('MS4', { cb: cbUrl(P.rs, RT.a, 'CODEMS4A0005', 'missing') }, async (A) => { d = await syncSeq(A, [['set', sessVal(a)]]); }, 'release');
        const v = await until(async () => { const x = await ui(A.page); return x.shown && x.rows.length ? x : null; }, 10000); await settle(A);
        const ca = (await mineClicks(a)).length;
        ok(entered && d === 1 && v && v.pin && ca === 1, 'MS4 [BR][DB] 初始匿名 → 首次辨識為 A：正常接續、計 1 次', 'G', JSON.stringify({ entered, d, ca }));
        await A.context.close();
      });
      await step('MS5', 'N', async () => {
        const a = M[16], b = M[17]; let d = null;
        const { A, entered } = await digestScenario('MS5', { cb: cbUrl(P.rs, RT.a, 'CODEMS5A0006', 'missing') }, async (A) => { d = await syncSeq(A, [['set', sessVal(a)], ['set', sessVal(b)]]); }, 'release');
        const o = await outcome(A, [a, b]);
        ok(entered && d === 2 && noOpen(o), 'MS5 [BR][DB] 初始匿名 → A → B（同一次執行）：首次辨識後再換會員 → 失效', 'N', JSON.stringify({ entered, d, o }));
        await A.context.close();
      });
      await step('MS6', 'G', async () => {
        const a = M[18]; let d = null;
        const same = JSON.stringify({ member_session: S(a), display_name: '改名後', is_friend: true, expires_at: RealDate.now() + OFF + 9 * 3600e3 });
        const { A, entered } = await digestScenario('MS6', { u: a, cb: cbUrl(P.rs, RT.a, 'CODEMS6A0007', 'missing') }, async (A) => { d = await syncSeq(A, [['set', same]]); }, 'release');
        const v = await until(async () => { const x = await ui(A.page); return x.shown && x.rows.length ? x : null; }, 10000); await settle(A);
        const ca = (await mineClicks(a)).length;
        ok(entered && d === 0 && v && v.pin && ca === 1, 'MS6 [BR][DB] 同一 member_session 只更新名稱與到期時間（版本不變）：不誤取消，開清單計 1 次', 'G', JSON.stringify({ entered, d, ca }));
        await A.context.close();
      });
      await step('MS7', 'G', async () => {
        const a = M[19]; let d = null;
        const { A, entered } = await digestScenario('MS7', { u: a, cb: cbUrl(P.rs, RT.a, 'CODEMS7A0008', 'missing') }, async (A) => { d = await syncSeq(A, [['setk', ['line_member_session_store_002', sessVal(M[20])]], ['setk', ['line_member_session_store_002', sessVal(M[21])]]]); }, 'release');
        const v = await until(async () => { const x = await ui(A.page); return x.shown && x.rows.length ? x : null; }, 10000); await settle(A);
        const ca = (await mineClicks(a)).length;
        ok(entered && d === 2 && v && v.pin && ca === 1, 'MS7 [BR][DB] 其他店別的會員資料改變（版本 +2）：不取消本店通知，開清單計 1 次', 'G', JSON.stringify({ entered, d, ca }));
        await A.context.close();
      });
      await step('MS8', 'G', async () => {
        const a = M[22], b = M[23];
        const { A, entered } = await digestScenario('MS8', { u: a, cb: cbUrl(P.rs, RT.a, 'CODEMS8A0009', 'missing') }, async (A) => { await syncSeq(A, [['set', sessVal(b)]]); await sleep(400); await syncSeq(A, [['set', sessVal(a)]]); await sleep(300); }, 'release');
        const o = await outcome(A, [a, b]);
        ok(entered && noOpen(o), 'MS8 [BR][DB] 較慢的 A→B→A（間隔 400ms）：失效', 'G', JSON.stringify({ entered, o }));
        await A.context.close();
      });
      for (const [act, tag, mi] of [['reject', 'MS9', 24], ['none', 'MS10', 25]]) {
        await step(tag, 'N', async () => {
          const a = M[mi], b = M[mi === 24 ? 26 : 27]; let d = null;
          const { A, entered } = await digestScenario(tag, { u: a, cb: cbUrl(P.rs, RT.a, 'CODE' + tag + 'A010', 'missing') }, async (A) => { d = await syncSeq(A, [['set', sessVal(b)], ['set', sessVal(a)]]); }, act);
          const o = await outcome(A, [a, b]);
          ok(entered && d === 2 && noOpen(o), `${tag} [BR][DB] 快速 A→B→A 後摘要${act === 'reject' ? '被拒絕' : '逾時'}：仍失效`, 'N', JSON.stringify({ entered, d, o }));
          await A.context.close();
        });
      }
      await step('MS11', 'N', async () => {
        // 摘要已完成、商品對照等待中的快速往返
        const a = M[28], b = M[29];
        const A = await openPage({ tag: 'MS11', u: a, url: null, liff: { mode: 'cb_no_redirect' } });
        A.st.hold = (rq) => /product-ref/.test(rq.url());
        await A.page.goto(cbUrl(P.rs, RT.a, 'CODEMS11A011', 'missing'), { waitUntil: 'domcontentloaded' });
        const inRef = await until(async () => A.page.evaluate(() => typeof _restockOpenIntent !== 'undefined' && !!_restockOpenIntent && _restockOpenIntent.phase === 'wait_ref'), 20000);
        const d = await syncSeq(A, [['set', sessVal(b)], ['set', sessVal(a)]]);
        A.st.hold = null; await release(A); await sleep(4500);
        const o = await outcome(A, [a, b]);
        ok(!!inRef && d === 2 && noOpen(o), 'MS11 [BR][DB] 商品對照等待中（摘要已完成）快速 A→B→A：失效', 'N', JSON.stringify({ inRef: !!inRef, d, o }));
        await A.context.close();
      });
      for (const [tag, seqName, mi] of [['MS12', 'B→A', 30], ['MS13', 'clear→A', 10]]) {
        await step(tag, 'G', async () => {
          // 跨分頁：同來源的第二個分頁連續改變會員；本頁依 storage 事件逐筆處理
          // （Chromium 在派送每個 storage 事件時，本頁讀到的仍是該步驟的值，基準也能察覺；列為既有保護）
          const a = M[mi], b = M[9];
          const A = await openPage({ tag, u: a, url: null, liff: { mode: 'cb_no_redirect' }, holdDigest: true });
          A.st.hold = (rq) => /product-ref/.test(rq.url());
          await A.page.goto(cbUrl(P.rs, RT.a, 'CODE' + tag + 'X012', 'missing'), { waitUntil: 'domcontentloaded' });
          const entered = await inDigestWait(A);
          const e0 = await epoch(A);
          const p2 = await A.context.newPage(); await p2.goto(pageUrl(), { waitUntil: 'domcontentloaded' });
          await p2.evaluate(([k, vb, va, mode]) => { if (mode === 'B→A') { localStorage.setItem(k, vb); localStorage.setItem(k, va); } else { localStorage.clear(); localStorage.setItem(k, va); } }, [SKEY, sessVal(b), sessVal(a), seqName]);
          await until(async () => (await epoch(A)) - e0 >= 2, 3000);
          const d = (await epoch(A)) - e0;
          await p2.close();
          await A.page.evaluate(() => window.__dgRelease && window.__dgRelease()); await sleep(1800);
          A.st.hold = null; await release(A); await sleep(4500);
          const o = await outcome(A, [a, b]);
          ok(entered && d >= 2 && noOpen(o), `${tag} [BR][DB] 跨分頁連續變動（${seqName}）：本頁逐筆收到事件（版本 +${d}），原操作失效`, 'G', JSON.stringify({ entered, d, o }));
          await A.context.close();
        });
      }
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
  if (process.env.R593_RESULT_FILE) fs.writeFileSync(process.env.R593_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R593_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
