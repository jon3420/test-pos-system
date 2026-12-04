// scripts/lib/alr5-open-timing.js — R54.4／MBV2-HF1-C6.2 ALR5「Android 補貨通知開啟耗時」共用量測工具（只在測試程序使用）
// 用途：同一份腳本、同一組受控延遲，分別量測未修改 ALR4 與候選版的「LIFF 一次導向頁 → 最終頁 → 開購物車／登記清單」。
// 受控邊界（只控制這些，不替換待測頁面函式）：
//   - LINE SDK 替身（Playwright 攔截 static.line-scdn.net）：下載延遲（冷／暖）、一次導向頁 init 後以 location.replace() 二次導向、
//     最終頁 init 延遲、isLoggedIn／getIDToken／getFriendship 延遲。每次 liff.init 呼叫回報量測器（次數核對）。
//   - LINE 平台相關後端：/api/line-member/verify、/friend-state、/authoritative-friend-sync 以替身回應（固定延遲）；
//     其餘 /api/* 走真實測試伺服器，只在送出前加上固定延遲（模擬往返）。
//   - CPU 降速（Chrome DevTools Protocol Emulation.setCPUThrottlingRate）與網路頻寬（Network.emulateNetworkConditions）。
//   - 測試日期：沿用 c4-test-clock（伺服器與頁面同一個測試時鐘）；耗時一律以單調時鐘量測（Node：process.hrtime；頁面：performance.now）。
// 量測點（量測器以 MutationObserver／短間隔讀取頁面既有狀態取得，不改頁面程式）：
//   [V] 最終頁商品頁開始出現（#content 顯示）；[R] 必要資料已就緒且目的畫面已顯示（頁面自己的 cart_shown／list_shown 階段，
//   且 DOM 上購物車摘要＋通知提示／本人清單已顯示）。E2E＝量測器送出一次導向網址到 [V]／[R] 的 Node 單調時鐘差（實驗室全程，不是真機）。
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const RealDate = Date;

function hrms() { const [s, n] = process.hrtime(); return s * 1e3 + n / 1e6; }

// LINE SDK 替身。window.__ALR5_LIFF 由 addInitScript 設定：{ primaryInitMs, initMs, loggedIn, friendMs, idToken }
const SDK = `(function(){
  var cfg=window.__ALR5_LIFF||{};
  var role=(new URLSearchParams(location.search)).has('liff.state')?'primary':'final';
  function rep(k){ try{ window.__alr5mark && window.__alr5mark({ role:role, k:k, t:performance.now() }); }catch(e){} }
  window.liff={
    init:function(c){
      rep('liff_init_call');
      var u=new URL(location.href); var st=u.searchParams.get('liff.state');
      if(st!==null){
        u.searchParams.delete('liff.state'); u.hash='';
        var qi=st.indexOf('?'); if(qi>=0){ new URLSearchParams(st.slice(qi+1).split('#')[0]).forEach(function(v,k){ if(!u.searchParams.has(k)) u.searchParams.append(k,v); }); }
        var target=u.toString();
        return new Promise(function(res){ setTimeout(function(){ rep('liff_init_done'); res(); setTimeout(function(){ rep('primary_replace'); location.replace(target); },20); }, cfg.primaryInitMs||0); });
      }
      return new Promise(function(res){ setTimeout(function(){ rep('liff_init_done'); res(); }, cfg.initMs||0); });
    },
    ready:Promise.resolve(), isLoggedIn:function(){ return !!cfg.loggedIn; }, isInClient:function(){ return true; },
    getIDToken:function(){ return cfg.loggedIn ? 'alr5.test.token' : null; }, getAccessToken:function(){ return cfg.loggedIn ? 'alr5-test-access' : null; },
    getDecodedIDToken:function(){ return null; },
    getProfile:async function(){ return { userId:'Ualr5profile', displayName:'Test' }; },
    getFriendship:function(){ return new Promise(function(r){ setTimeout(function(){ r({ friendFlag:true }); }, cfg.friendMs||0); }); },
    requestFriendship:async function(){ return {}; },
    login:function(){ rep('liff_login'); }, logout:function(){}, openWindow:function(){}, getOS:function(){ return 'android'; }, getLanguage:function(){ return 'zh-TW'; },
    getContext:function(){ return { type:'utou' }; }, isApiAvailable:function(){ return true; }
  };
})();`;

// 每份文件開始時安裝的量測器（只讀取頁面狀態）
const PROBE = () => {
  try {
    const p = new URLSearchParams(location.search);
    const role = p.has('liff.state') ? 'primary' : 'final';
    const send = (k, x) => { try { window.__alr5mark(Object.assign({ role, k, t: performance.now() }, x || {})); } catch (e) {} };
    window.__alr5send = send;
    send('doc_start');
    const seen = {};
    const once = (k, x) => { if (seen[k]) return; seen[k] = 1; send(k, x); };
    let n0 = 0;
    const tick = () => {
      try {
        const c = document.getElementById('content');
        if (c && c.style.display === 'block') once('content_visible');
        const lt = document.querySelector('#loading p'); if (lt && /正在開啟通知的商品/.test(lt.textContent || '')) once('primary_text');
        const cs = document.getElementById('cartSheet'); if (cs && cs.classList.contains('show')) once('cart_sheet_show');
        if (document.getElementById('restockCartNotice')) once('cart_notice_dom');
        const ov = document.getElementById('demandOverlay'); if (ov && ov.classList.contains('show')) once('demand_show');
        if (document.querySelector('#dmList .dm-list-item')) once('list_rows_dom');
        if (document.getElementById('restockNotice')) once('restock_notice_dom');
        // 頁面自己的診斷階段（全域語彙宣告，可直接讀取；只讀）
        // eslint-disable-next-line no-undef
        const d = (typeof _restockLinkDiag !== 'undefined') ? _restockLinkDiag : null;
        if (d && d.stages && d.stages.length !== n0) {
          const ss = d.stages; const add = Math.min(ss.length, Math.max(1, ss.length - n0)); n0 = ss.length;
          ss.slice(-add).forEach((s) => { if (/^(cart_shown|list_shown|cart_open|list_open|deferred|dest_cart|dest_list|wait_gate|wait_ref|wait_sdk|wait_restore|wait_overlay|showing|primary_start|liff_init|liff_init_done|primary_redirected|init_start|attempt_new|attempt_continue|stop_.*|member_first_id|member_changed|id_unknown)$/.test(s)) once('st_' + s); });
        }
      } catch (e) {}
    };
    const iv = setInterval(tick, 15);
    try { new MutationObserver(tick).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style'] }); } catch (e) {}
    window.addEventListener('pagehide', () => {
      tick();
      try {
        const nav = performance.getEntriesByType('navigation')[0] || {};
        const res = performance.getEntriesByType('resource').filter((r) => /\/api\/|line-scdn|\/js\/line-member-gate/.test(r.name)).map((r) => ({ n: r.name.replace(/^https?:\/\/[^/]+/, '').split('?')[0], s: Math.round(r.startTime), e: Math.round(r.responseEnd) }));
        send('pagehide_dump', { nav: { re: Math.round(nav.responseEnd || 0), di: Math.round(nav.domInteractive || 0), dcl: Math.round(nav.domContentLoadedEventEnd || 0), tsz: nav.transferSize || 0, esz: nav.encodedBodySize || 0, dsz: nav.decodedBodySize || 0 }, res });
      } catch (e) {}
      clearInterval(iv);
    });
    window.__alr5dump = () => {
      const nav = performance.getEntriesByType('navigation')[0] || {};
      const res = performance.getEntriesByType('resource').filter((r) => /\/api\/|line-scdn|\/js\/line-member-gate/.test(r.name)).map((r) => ({ n: r.name.replace(/^https?:\/\/[^/]+/, '').split('?')[0], s: Math.round(r.startTime), e: Math.round(r.responseEnd) }));
      return { nav: { re: Math.round(nav.responseEnd || 0), di: Math.round(nav.domInteractive || 0), dcl: Math.round(nav.domContentLoadedEventEnd || 0) }, res };
    };
  } catch (e) {}
};

// 預設延遲（實驗室「Android 類」設定；不是真機量測值）
const PROFILES = {
  lab_android: { cpu: 4, net: { latency: 40, down: 1.5 * 1024 * 1024, up: 0.5 * 1024 * 1024 }, sdkCold: 400, sdkWarm: 40, primaryInitMs: 350, initMs: 300, friendMs: 250,
    api: { '/api/line-shop': 150, '/api/line-menu': 150, '/api/settings/business-calendar': 120, '/api/product-demand/product-ref': 150, '/api/product-demand/config': 120, '/api/product-demand/mine': 200, '/api/product-demand/track/open': 120 },
    verifyMs: 700, friendStateMs: 300, friendSyncMs: 900 },
  fast: { cpu: 1, net: null, sdkCold: 50, sdkWarm: 5, primaryInitMs: 50, initMs: 40, friendMs: 30,
    api: {}, verifyMs: 80, friendStateMs: 40, friendSyncMs: 80 },
};

function median(a) { const s = a.slice().sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }

// 建立量測環境（伺服器、商品、通知批次）
async function setup(opts) {
  const OFF = Number(process.env.C4_CLOCK_OFFSET_MS || 0);
  const C45 = require('./c45-common');
  const { H, STORE } = C45;
  const LIB = __dirname; const CLOCK = path.join(LIB, 'c4-test-clock.js');
  const D0 = H.tmpDir('alr5-lp');
  const LP = { ctrl: path.join(D0, 'ctrl.json'), state: path.join(D0, 'state.json'), log: path.join(D0, 'calls.jsonl'), real: path.join(D0, 'real.txt'), unexpected: path.join(D0, 'unexpected.txt') };
  fs.writeFileSync(LP.ctrl, '{}'); fs.writeFileSync(LP.state, JSON.stringify({ tx: {} })); fs.writeFileSync(LP.log, ''); fs.writeFileSync(LP.real, ''); fs.writeFileSync(LP.unexpected, '');
  const MSPATH = path.join(H.ROOT, 'utils', 'lineMemberSession.js');
  const SESS = new Map();
  const S = (u) => { if (!SESS.has(u)) SESS.set(u, execFileSync(process.execPath, ['-r', CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString()); return SESS.get(u); };
  const P = { rs: 921, other: 911 };
  const PRODUCTS = [[911, '計時一般品', 0, 'available', { quota: 100, price: 10 }], [921, '計時通知品', 1, 'available', { quota: 100, price: 25 }]];
  const NB = opts.batches || 120;
  const RTS = Array.from({ length: NB }, (_, i) => ('alr5Track' + String(i).padStart(4, '0') + 'x000000000000').slice(0, 22));
  const seed = (db) => { db.run('INSERT OR REPLACE INTO settings (store_id,key,value) VALUES (?,?,?)', [STORE, 'line_payment_linepay_enabled', '0']); db.run("UPDATE products SET line_preorder_enabled=1, line_preorder_daily=2000 WHERE store_id='store_001' AND id IN (911,921)"); };
  const envFor = () => ({ __nodeArgs: ['-r', CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), '-r', path.join(LIB, 'c54-linepay-mock.js')],
    C4_CLOCK_OFFSET_MS: String(OFF), C51_LINEPAY_CTRL: LP.ctrl, C51_LINEPAY_STATE: LP.state, C51_LINEPAY_LOG: LP.log, C51_LINEPAY_REAL: LP.real, C53_LINEPAY_UNEXPECTED: LP.unexpected });
  const settings = Object.assign({ restock_notify_enabled: '1', line_member_gate_enabled: '0', line_member_gate_mode: 'disabled', line_member_auto_identify_enabled: '1' }, opts.settings || {});
  const C = await C45.boot('alr5', { products: PRODUCTS, settings, seed, env: envFor() });
  const D1 = C45.twDate(1);
  await C.s.stop(); await C45.sleep(300);
  { const db = await H.openDbFile(C.dbf);
    try {
      const now = new RealDate(RealDate.now() + OFF).toISOString().replace('T', ' ').slice(0, 19);
      RTS.forEach((rt, i) => db.run(`INSERT INTO restock_notify_batches (batch_uuid, store_id, product_id, product_uuid, product_name_snapshot, fulfillment_mode, supply_date, notice_kind, message_text, link_url, message_hash, status, confirmed_at, completed_at, tracking_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ['00000000-0000-4000-9a55-' + String(i + 1).padStart(12, '0'), STORE, P.rs, C45.puuid(P.rs), 'snap', 'takeout', D1, 'restock', 'msg' + i, 'https://example.invalid/', 'h5a5' + i, 'completed', now, now, rt]));
      H.saveDbFile(db, C.dbf);
    } finally { db.close(); } }
  await C.restart(envFor());
  const dbq = async (sql, params) => { await C45.sleep(120); for (let i = 0; ; i++) { let db = null; try { db = await H.openDbFile(C.dbf); return H.q(db, sql, params); } catch (e) { if (i > 5) throw e; await C45.sleep(300); } finally { try { if (db) db.close(); } catch {} } } };
  const pub = (m, p, b) => C45.pub(C.s.base, m, p, b);
  const reg = async (u, pid, qty) => { const r = await pub('POST', '/api/product-demand/register', { member_session: S(u), product_id: pid, desired_qty: qty, fulfillment_pref: 'any' }); if (!r.json || !r.json.success) throw new Error('reg ' + pid + ' ' + r.text.slice(0, 200)); };
  const clicksRt = async (rt) => dbq('SELECT c.open_key, c.line_user_id FROM restock_notify_clicks c JOIN restock_notify_batches b ON b.batch_uuid=c.batch_uuid WHERE c.store_id=? AND b.tracking_id=? ORDER BY c.id', [STORE, rt]);
  let rtIdx = 0;
  const nextRt = () => { if (rtIdx >= RTS.length) throw new Error('no more batches'); return RTS[rtIdx++]; };
  const innerQs = (rt) => `?store_id=${STORE}&product_ref=${C45.puuid(P.rs)}&src=restock&m=takeout&d=${D1}&rt=${rt}`;
  const primaryUrl = (rt) => `${C.s.base}/line-order.html?liff.state=${encodeURIComponent(innerQs(rt))}`;
  const outerUrl = (rt) => `${C.s.base}/line-order.html${innerQs(rt)}`;
  return { C, C45, H, STORE, OFF, S, P, D1, dbq, reg, clicksRt, nextRt, primaryUrl, outerUrl, LP };
}

// 一次開啟。env：setup() 結果；o：{ browser, context?（暖：沿用）, profile, sess, cart, waitFor:'cart'|'list', hold(p), sdkAbort, sdkDelay, apiDelay }
async function openOnce(env, o) { const h = await start(env, o); return finish(env, h, o); }
async function start(env, o) {
  const prof = o.profile;
  const marks = []; const t0box = { t0: 0 };
  const own = !o.context;
  const context = o.context || await o.browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 13; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 Line/14.0.0' });
  if (!context.__alr5) {
    context.__alr5 = { sdkSeen: false, cur: null };
    await context.exposeBinding('__alr5mark', (src, m) => { const cur = context.__alr5.cur; if (cur) cur.marks.push(Object.assign({ hr: hrms() }, m)); });
    await context.addInitScript((off) => { if (!off) return; const RD = Date; class Dd extends RD { constructor(...a) { if (a.length === 0) super(RD.now() + off); else super(...a); } static now() { return RD.now() + off; } } window.Date = Dd; }, env.OFF);
    await context.addInitScript((cfg) => { window.__ALR5_LIFF = cfg; window.__C54_POLL_MS = 600000; }, { primaryInitMs: prof.primaryInitMs, initMs: prof.initMs, loggedIn: true, friendMs: prof.friendMs });
    await context.addInitScript(PROBE);
  }
  const cur = { marks, reqs: [], events: [], track: [], byDoc: [], held: [] };
  context.__alr5.cur = cur;
  // 本次開啟前的本機狀態（會員 session、購物車）
  const page = await context.newPage();
  const SKEY = 'line_member_session_' + env.STORE, CKEY = 'line_order_cart_' + env.STORE;
  const cdp = await context.newCDPSession(page);
  try { if (prof.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: prof.cpu }); } catch (e) {}
  try { if (prof.net) { await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: prof.net.latency, downloadThroughput: prof.net.down, uploadThroughput: prof.net.up }); } } catch (e) {}
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)(?!static\.line-scdn\.net)/, (route) => route.abort());
  let sdkN = 0;
  await page.route('https://static.line-scdn.net/**', async (route) => {
    const d = o.sdkDelay != null ? o.sdkDelay : (context.__alr5.sdkSeen ? prof.sdkWarm : prof.sdkCold); context.__alr5.sdkSeen = true;
    cur.reqs.push({ k: 'sdk', hr: hrms() }); sdkN++;
    if (o.sdkAbort && sdkN <= o.sdkAbort) return setTimeout(() => route.abort().catch(() => {}), d);
    setTimeout(() => route.fulfill({ status: 200, contentType: 'application/javascript', body: SDK }).catch(() => {}), d);
  });
  await page.route(/\/api\//, async (route) => {
    const rq = route.request(); const u = rq.url(); const p = u.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
    cur.reqs.push({ k: p, hr: hrms() });
    if (o.hold && o.hold(p, u)) { cur.held.push({ route, p }); return; }
    if (p === '/api/line-member/verify') {
      const u0 = o.identifyAs || 'Ualr5none';
      return setTimeout(() => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, member_session: env.S(u0), member: { display_name: '測試會員', line_user_id_masked: 'U***' }, is_friend: true, friend_status: 'friend' }) }).catch(() => {}), prof.verifyMs);
    }
    if (p === '/api/line-member/friend-state') return setTimeout(() => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, member_exists: true, is_friend: o.friendKnown !== false }) }).catch(() => {}), prof.friendStateMs);
    if (p === '/api/line-member/authoritative-friend-sync') return setTimeout(() => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, friend_verified: true }) }).catch(() => {}), prof.friendSyncMs);
    if (o.hold && o.hold(p, u)) { cur.held.push({ route, p }); return; }
    if (o.fail && o.fail(p, u)) { const f = o.fail(p, u); return route.fulfill(typeof f === 'object' ? f : { status: 500, contentType: 'application/json', body: '{"success":false}' }).catch(() => {}); }
    const d = (o.apiDelay && o.apiDelay[p] != null) ? o.apiDelay[p] : ((prof.api || {})[p] || 0);
    if (d) return setTimeout(() => route.continue().catch(() => {}), d);
    return route.continue();
  });
  page.on('pageerror', (e) => { (cur.errs = cur.errs || []).push(e.message); });
  page.on('request', (r) => { const u = r.url();
    try { const fu = r.frame().url(); if (/\/api\/|line-scdn/.test(u)) cur.byDoc.push({ doc: /liff\.state=/.test(fu) ? 'primary' : (/\/api\/health/.test(fu) ? 'prep' : 'final'), p: u.replace(/^https?:\/\/[^/]+/, '').split('?')[0] }); } catch (e) {}
    if (/\/api\/product-demand\/track\/open/.test(u) && r.method() === 'POST') { try { const b = JSON.parse(r.postData() || '{}'); cur.track.push({ ok: b.open_key || '', m: !!b.member_session }); } catch (e) { cur.track.push({ ok: '?' }); } }
    if (/\/api\/analytics\/events/.test(u) && r.method() === 'POST') { try { const b = JSON.parse(r.postData() || '{}'); cur.events.push(b.event_name); } catch (e) {} } });
  // 本機狀態：先到同源空白頁設定（不經過待測頁），再開一次導向網址
  if (o.prep !== false) {
    await page.goto(env.C.s.base + '/api/health');
    await page.evaluate(([skey, sess, ckey, cartv, keep]) => { try { if (!keep) { sessionStorage.clear(); } if (sess === null) localStorage.removeItem(skey); else if (sess) localStorage.setItem(skey, sess); if (cartv === null) localStorage.removeItem(ckey); else if (cartv) localStorage.setItem(ckey, cartv); } catch (e) {} },
      [SKEY, o.sess === undefined ? '' : o.sess, CKEY, o.cart === undefined ? '' : o.cart, !!o.keepSession]);
  }
  cur.marks.length = 0;
  const rt = o.rt || env.nextRt();
  const url = o.url ? o.url(rt) : env.primaryUrl(rt);
  t0box.t0 = hrms();
  await page.goto(url, { waitUntil: 'commit' }).catch(() => {});
  return { page, context, cdp, cur, marks, t0box, rt, own, o };
}
// 放行暫停中的請求（match(p) 為真者；全部則省略）。verify／friend-state 等替身端點放行時以替身回應。
async function release(env, h, match, prof) {
  const keep = [];
  for (const x of h.cur.held.splice(0)) {
    if (match && !match(x.p)) { keep.push(x); continue; }
    try {
      if (x.p === '/api/line-member/verify') { const u0 = h.o.identifyAs || 'Ualr5none'; await x.route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, member_session: env.S(u0), member: { display_name: '測試會員', line_user_id_masked: 'U***' }, is_friend: true, friend_status: 'friend' }) }); }
      else if (x.p === '/api/line-member/friend-state') await x.route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, member_exists: true, is_friend: h.o.friendKnown !== false }) });
      else if (x.p === '/api/line-member/authoritative-friend-sync') await x.route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, friend_verified: true }) });
      else await x.route.continue();
    } catch (e) {}
  }
  h.cur.held.push(...keep);
}
async function finish(env, h, o) {
  const { page, context, cdp, cur, marks, t0box, rt, own } = h;
  const want = o.waitFor === 'list' ? 'st_list_shown' : (o.waitFor === 'cart' ? 'st_cart_shown' : null);
  const deadline = hrms() + (o.timeoutMs || 30000);
  for (;;) {
    if (want && marks.some((m) => m.role === 'final' && m.k === want)) break;
    if (o.until && o.until(marks)) break;
    if (hrms() > deadline) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  await new Promise((r) => setTimeout(r, o.settleMs || 1500));
  let dumpFinal = null; try { dumpFinal = await page.evaluate(() => window.__alr5dump && window.__alr5dump()); } catch (e) {}
  const state = await page.evaluate(() => { try { const cs = document.getElementById('cartSheet'); const ov = document.getElementById('demandOverlay');
    return { cart: !!(cs && cs.classList.contains('show')) && cartUIStage === 'cart', list: !!(ov && ov.classList.contains('show')), notice: !!document.getElementById('restockCartNotice'),
      qty: Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])), pin: Number(((document.querySelector('.dm-restock-pin') || {}).dataset || {}).pid || 0),
      ms: (_currentMemberSession() || '').slice(0, 12), stages: (_restockLinkDiag.stages || []).slice(), diagTm: _restockLinkDiag.tm || null, ver: _restockLinkDiag.ver }; } catch (e) { return { err: String(e) }; } }).catch((e) => ({ err: String(e) }));
  const t0 = t0box.t0;
  const rel = (k, role) => { const m = marks.find((x) => x.k === k && (!role || x.role === role)); return m ? Math.round(m.hr - t0) : null; };
  const primaryDump = marks.find((m) => m.role === 'primary' && m.k === 'pagehide_dump') || null;
  const finalStart = marks.find((m) => m.role === 'final' && m.k === 'doc_start');
  const initCalls = { primary: marks.filter((m) => m.role === 'primary' && m.k === 'liff_init_call').length, final: marks.filter((m) => m.role === 'final' && m.k === 'liff_init_call').length };
  const sdkReq = cur.reqs.filter((r) => r.k === 'sdk').length;
  const result = { rt, t0, url: o.url ? 'custom' : 'primary',
    e2e: { primary_text: rel('primary_text', 'primary'), primary_replace: rel('primary_replace', 'primary'), final_doc: finalStart ? Math.round(finalStart.hr - t0) : null,
      visible: rel('content_visible', 'final'), cart_dom: rel('cart_notice_dom', 'final'), list_dom: rel('list_rows_dom', 'final'),
      ready: want ? rel(want, 'final') : null },
    finalStages: Object.fromEntries(marks.filter((m) => m.role === 'final' && /^st_|^liff_|_show$|_dom$|content_visible/.test(m.k)).map((m) => [m.k, Math.round(m.t)])),
    primaryStages: Object.fromEntries(marks.filter((m) => m.role === 'primary' && /^st_|^liff_|primary_/.test(m.k)).map((m) => [m.k, Math.round(m.t)])),
    primaryDump: primaryDump ? { nav: primaryDump.nav, res: primaryDump.res } : null, finalDump: dumpFinal,
    initCalls, sdkReq, apiCount: (p) => cur.reqs.filter((r) => r.k === p).length,
    byDoc: cur.byDoc.reduce((a, r) => { const k = r.doc + ' ' + r.p; a[k] = (a[k] || 0) + 1; return a; }, {}),
    apis: cur.reqs.reduce((a, r) => { a[r.k] = (a[r.k] || 0) + 1; return a; }, {}),
    track: cur.track.slice(), events: cur.events.slice(), errs: (cur.errs || []).slice(), state };
  delete result.apiCount;
  result.page = page; result.context = context; result.cdp = cdp; result.cur = cur; result.own = own;
  return result;
}
async function closeRun(r, keepContext) { try { await r.page.close(); } catch (e) {} if (!keepContext && r.own) { try { await r.context.close(); } catch (e) {} } }

module.exports = { SDK, PROBE, PROFILES, setup, openOnce, start, finish, release, closeRun, median, hrms };
