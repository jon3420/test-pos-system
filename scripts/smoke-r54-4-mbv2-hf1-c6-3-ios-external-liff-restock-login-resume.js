#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-3-ios-external-liff-restock-login-resume.js
// R54.4 iOS 外部 LIFF 備援 R1 —— 獨立複核 A／B 補修驗收（同一份定稿腳本跑：基準、前一版候選、本版候選）。
// A：補貨通知連結（單品／合併、外帶／外送）在外部瀏覽器強制好友 Gate 上按「使用 LINE 登入繼續」→ 登入返回後
//    以「目前會員」顯示本人通知清單與「本次通知」標示，購物車內容與份數不變；取消後重試、換帳號、被新通知取代、
//    已關閉不復活、重複回呼不重開／不重記。
// B：進站階段已有購物車時，Gate 也提醒「改用 LINE App 開啟時購物車不會帶過去」；沒有購物車不顯示。
// 通知連結由隔離服務的正式 API 產生並取自模擬 LINE 訊息（產生方式取自 2026-12-17 獨立複核證據 browser-review.cjs，
//   並加上伺服器時鐘固定在當日 10:30（台灣）以免依真實時段而無可選時段）。
// 共用的伺服器／LIFF／LINE 邊界替身與頁面輔助函式與 smoke-…-ios-external-liff-login-fallback.js 相同（逐字共用）。
// 分類：N＝本輪（R1）新行為；G＝既有保護或測試前置（各版都必須成立）。
'use strict';
const fs = require('fs');
const path = require('path');
const LIB = path.join(__dirname, 'lib');
const C45 = require('./lib/c45-common');
const { H, STORE, U, sleep, LIFF } = C45;
let chromium = null; try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }

const CH = '2000000000';
const SHIP_LIFF = '2000000001-TestShipLiff';
const META = {}; const EVID = {}; const NOT_RUN = []; const SHIP = {}; // G6 收集、N10 判定（step() 會重設 EVID[name]）
const ONLY = (process.env.R544IOS_ONLY || '').split(',').filter(Boolean);
const ok = (c, name, cls, detail) => H.assert(!!c, `${name} [${cls}]`, detail);
const SHOT_DIR = process.env.R544IOS_SHOT_DIR || '';
async function shot(pg, name) { if (!SHOT_DIR) return; try { fs.mkdirSync(SHOT_DIR, { recursive: true }); await pg.screenshot({ path: path.join(SHOT_DIR, name) }); } catch (e) {} }
async function step(name, cls, fn) {
  if (ONLY.length && !ONLY.includes(name)) return;
  META[name] = { cls }; const before = H.summary().failCount;
  try { await fn(EVID[name] = {}); } catch (e) { H.assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); }
  META[name].ok = H.summary().failCount === before;
}

const AUTH_DIR = H.tmpDir('r544ios-auth');
const AUTH_CTRL = path.join(AUTH_DIR, 'ctrl.json');
const AUTH_LOG = path.join(AUTH_DIR, 'calls.jsonl');
fs.writeFileSync(AUTH_CTRL, JSON.stringify({ friends: {} })); fs.writeFileSync(AUTH_LOG, '');
// 夾具會員 U(1)～U(30) 在暫存資料庫是好友（seedStore）；LINE 平台替身預設與之一致，個別案例再覆寫。
const DB_FRIENDS = {}; for (let i = 1; i <= 30; i++) DB_FRIENDS[U(i)] = true;
const setCtrl = (o) => fs.writeFileSync(AUTH_CTRL, JSON.stringify(Object.assign({}, o, { friends: Object.assign({}, DB_FRIENDS, (o && o.friends) || {}) })));
const authCalls = () => fs.readFileSync(AUTH_LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

const envFor = () => ({
  __nodeArgs: ['-r', path.join(LIB, 'c4-test-clock.js'), '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), '-r', path.join(LIB, 'r544-ios-line-auth-mock.js')],
  R544IOS_AUTH_CTRL: AUTH_CTRL, R544IOS_AUTH_LOG: AUTH_LOG,
});

const UA = {
  ios: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  iosFb: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B83 [FBAN/FBIOS;FBAV/480.0.0.40.98;FBBV/600000000;FBDV/iPhone15,2;FBMD/iPhone;FBSN/iOS;FBSV/18.1;FBSS/3;FBID/phone;FBLC/zh_TW;FBOP/5]',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  line: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/14.20.0 LIFF',
};

// LIFF SDK 替身（外部瀏覽器 / LIFF 瀏覽器兩用）。設定：window.__R544_LIFF 合併 localStorage.__r544cfg（測試中途可改）。
// 呼叫次數寫在 localStorage.__r544cnt（跨整頁重載保留）。
const FAKE_SDK = `(function(){
  var base=window.__R544_LIFF||{}; var over={}; try{ over=JSON.parse(localStorage.getItem('__r544cfg')||'{}'); }catch(e){}
  var cfg=Object.assign({}, base, over); var CH=cfg.channel||'${CH}';
  function cnt(k){ try{ var o=JSON.parse(localStorage.getItem('__r544cnt')||'{}'); o[k]=(o[k]||0)+1; localStorage.setItem('__r544cnt',JSON.stringify(o)); }catch(e){} }
  function uid(){ if(cfg.inClient) return cfg.uid||''; try{ return localStorage.getItem('__r544_uid')||''; }catch(e){ return ''; } }
  window.liff={
    init:function(c){
      cnt('init'); window.__r544LiffId=(c&&c.liffId)||'';
      if(cfg.sdkInitFail){ cnt('init_fail'); return new Promise(function(_,rej){ setTimeout(function(){ rej(new Error('LIFF init failed (test)')); }, cfg.initDelay||0); }); }
      var u=new URL(location.href);
      if(u.searchParams.has('liffClientId') && u.searchParams.has('code')){
        var out=u.searchParams.get('r544cb'); var key='__r544code_'+u.searchParams.get('code'); var used=false;
        try{ used=!!localStorage.getItem(key); localStorage.setItem(key,'1'); }catch(e){}
        if(out==='cancel' || used){ cnt('init_cb_reject'); return Promise.reject(new Error('authorization failed (test)')); }
        if(out==='ok'){ try{ localStorage.setItem('__r544_uid', u.searchParams.get('r544uid')||''); }catch(e){} cnt('init_cb_ok'); }
      }
      var st=u.searchParams.get('liff.state');
      if(st!==null){
        cnt('primary'); u.searchParams.delete('liff.state');
        var qi=st.indexOf('?'); if(qi>=0){ new URLSearchParams(st.slice(qi+1).split('#')[0]).forEach(function(v,k){ if(!u.searchParams.has(k)) u.searchParams.append(k,v); }); }
        var target=u.toString();
        return new Promise(function(res){ res(); setTimeout(function(){ location.replace(target); },40); });
      }
      return new Promise(function(res){ setTimeout(function(){ cnt('init_resolved'); res(); }, cfg.initDelay||0); });
    },
    ready:Promise.resolve(),
    isInClient:function(){ return !!cfg.inClient; },
    isLoggedIn:function(){ return !!uid(); },
    getIDToken:function(){ var x=uid(); return x?('r54ios~'+CH+'~'+x):null; },
    getAccessToken:function(){ var x=uid(); return x?('r54ios~'+CH+'~'+x):null; },
    getProfile:async function(){ return { userId:uid(), displayName:'Fake' }; },
    getFriendship:async function(){ cnt('getFriendship'); return { friendFlag: !!cfg.clientFriendFlag }; },
    login:function(o){
      cnt('login'); var r=(o&&o.redirectUri)||location.href;
      try{ localStorage.setItem('__r544_login_redirect', r); }catch(e){}
      var oc=cfg.loginOutcome||'none'; if(oc==='none') return;
      var t=new URL(r); t.searchParams.set('code','C'+Date.now()+Math.random().toString(36).slice(2,6)); t.searchParams.set('state','S1');
      t.searchParams.set('liffClientId',CH); t.searchParams.set('liffRedirectUri',r); t.searchParams.set('r544cb', oc==='success'?'ok':'cancel');
      if(oc==='success') t.searchParams.set('r544uid', cfg.loginUid||'');
      setTimeout(function(){ location.assign(t.toString()); },30);
    },
    logout:function(){ try{ localStorage.removeItem('__r544_uid'); }catch(e){} },
    openWindow:function(){}, getOS:function(){ return 'ios'; }, getLanguage:function(){ return 'zh-TW'; },
    getContext:function(){ return {}; }, isApiAvailable:function(){ return true; },
    permanentLink:{ createUrlBy:function(url){ cnt('createUrlBy'); var ep=cfg.endpointPrefix||''; if(!ep) return Promise.reject(Object.assign(new Error('no endpoint (test)'),{code:'INIT_FAILED'}));
      var a=new URL(url), b=new URL(ep); if(a.origin===b.origin && a.pathname.indexOf(b.pathname)===0){ return Promise.resolve('https://liff.line.me/'+(window.__r544LiffId||'x')+a.pathname.slice(b.pathname.length)+a.search); }
      return Promise.reject(Object.assign(new Error('url does not start with endpoint (test)'),{code:'INVALID_ARGUMENT'})); } }
  };
})();`;

// 不可用儲存空間（只針對會員 Gate 的 line_* 鍵；LIFF 替身與購物車鍵不受影響）
const STORAGE_FAIL = `(function(){ var o=Storage.prototype.setItem; Storage.prototype.setItem=function(k,v){ if(/^line_(member|required|friend)/.test(String(k))) throw new Error('QuotaExceededError (test)'); return o.call(this,k,v); }; })();`;

const CART_KEY = 'line_order_cart_' + STORE;
const seedCartJs = (cartMap) => `(function(){ try{ localStorage.setItem(${JSON.stringify(CART_KEY)}, JSON.stringify({version:1,store_id:${JSON.stringify(STORE)},cart:${JSON.stringify(cartMap)},order_mode:'takeout',customer:{name:'測試甲',phone:'0912000111',delivery_address:'',delivery_address_note:''},cart_created_at:Date.now(),cart_updated_at:Date.now()})); }catch(e){} })()`;

// 伺服器時鐘：c63 step clock（控制檔），基準＝把伺服器時間移到「今天 10:30（台灣）」；測試程序與瀏覽器維持真實時間（同一天）。
const CLOCK_FILE = path.join(AUTH_DIR, 'server-clock.json');
const BASE_OFF = (() => { const t = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Taipei' })); const g = new Date(t); g.setHours(10, 30, 0, 0); return g - t; })();
const setClock = (extra) => fs.writeFileSync(CLOCK_FILE, JSON.stringify({ off: BASE_OFF + (extra || 0) }));
setClock(0);
const envR1 = () => ({
  __nodeArgs: ['-r', path.join(LIB, 'c63-step-clock.js'), '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), '-r', path.join(LIB, 'r544-ios-line-auth-mock.js')],
  C63_CLOCK_FILE: CLOCK_FILE, RESTOCK_MERGE_POLL_MAX_MS: '150', RESTOCK_NOTIFY_SEND_INTERVAL_MS: '0', R544IOS_AUTH_CTRL: AUTH_CTRL, R544IOS_AUTH_LOG: AUTH_LOG,
});

(async () => {
  console.log('══════════ R54.4 iOS 外部 LIFF 備援 R1：通知登入接續／進站購物車提醒 ══════════');
  console.log('受測程式：' + H.ROOT + '（伺服器時鐘位移 ' + BASE_OFF + ' ms）');
  if (!chromium) { NOT_RUN.push('playwright 不可用'); ok(false, 'R0 [BR] 瀏覽器測試工具不可用', 'G'); return finish(); }
  const C = await C45.boot('r544r1', {
    members: 30,
    settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'friend_entry_required', line_member_require_friend: '1', line_member_login_channel_id: CH, shipping_enabled: '1' },
    env: envR1(),
    // 冷藏宅配專用夾具商品 799（複製 701，只開宅配），不改點餐頁案例使用的商品
    seed: (db) => { const cols = H.q(db, 'PRAGMA table_info(products)').map((r) => r.name); const sel = cols.map((c) => (c === 'id' ? '799' : c === 'name' ? "'測試宅配品'" : c === 'shipping_enabled' ? '1' : c === 'product_uuid' ? "'00000000-0000-4000-8000-000000000799'" : `"${c}"`)).join(','); db.run(`INSERT INTO products (${cols.map((c) => `"${c}"`).join(',')}) SELECT ${sel} FROM products WHERE id=701`); },
  });
  const base = C.s.base;
  const adm = (m, p, b) => H.api(C.s.base, C.tok, m, p, b);
  const browser = await chromium.launch(C45.launchOpts());
  const errs = [];
  async function newCtx(o) {
    const st = { liffMode: o.liffMode || 'nocontent', liffHits: [] };
    const ctx = await browser.newContext({ userAgent: o.ua || UA.ios, viewport: { width: 390, height: 780 }, deviceScaleFactor: 1, hasTouch: true });
    await ctx.addInitScript(`window.__R544_LIFF=${JSON.stringify(Object.assign({ endpointPrefix: `${base}/` }, o.liff || {}))};`);
    await ctx.route('**/*', (r) => { const u = r.request().url(); if (u.startsWith(base)) return r.continue(); return r.abort(); });
    await ctx.route('https://static.line-scdn.net/**', (r) => r.fulfill({ status: 200, contentType: 'application/javascript', body: FAKE_SDK }));
    await ctx.route('https://lin.ee/**', (r) => r.fulfill({ status: 204 }));
    await ctx.route('https://liff.line.me/**', (r) => { st.liffHits.push(r.request().url()); return r.fulfill({ status: 204 }); });
    const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errs.push((o.tag || '') + ': ' + String(e && e.message || e).slice(0, 200)));
    return { ctx, pg, st };
  }
  const waitGate = (pg, ms) => pg.waitForSelector('#lineRequiredFriendGate', { timeout: ms || 15000 });
  const gateText = (pg) => pg.evaluate(() => { const g = document.getElementById('lineRequiredFriendGate'); return g ? g.innerText : null; });
  const hasLoginBtn = (pg) => pg.evaluate(() => !!document.getElementById('lrfgLoginBtn'));
  const cartQty = (pg) => pg.evaluate(() => { try { return Object.fromEntries(Object.entries(cart || {}).map(([k, v]) => [k, v.qty])); } catch (e) { return null; } });
  const setCfg = (pg, o) => pg.evaluate((v) => localStorage.setItem('__r544cfg', JSON.stringify(v)), o);
  const pendingRaw = (pg) => pg.evaluate(() => sessionStorage.getItem('restock_list_pending_' + LINE_STORE_ID));
  const view = (pg) => pg.evaluate((s) => ({
    url: location.href,
    member: (() => { try { return (JSON.parse(localStorage.getItem('line_member_session_' + s) || 'null') || {}).member_session ? true : false; } catch (e) { return false; } })(),
    memberUid: (() => { try { return localStorage.getItem('__r544_uid') || ''; } catch (e) { return ''; } })(),
    gate: !!document.getElementById('lineRequiredFriendGate'),
    link: typeof _restockLink === 'undefined' ? null : _restockLink,
    pending: sessionStorage.getItem('restock_list_pending_' + s),
    listShown: !!(document.getElementById('demandOverlay') && document.getElementById('demandOverlay').classList.contains('show')),
    ctxShown: !!(typeof _demandSheetState !== 'undefined' && _demandSheetState && _demandSheetState.restock && _demandSheetState.restock.shown),
    pins: Array.from(document.querySelectorAll('#dmList .dm-restock-pin')).map((x) => x.dataset.pid),
    rows: document.querySelectorAll('#dmList [data-pid]').length,
    diag: typeof _restockLinkDiag === 'undefined' ? null : { phase: _restockLinkDiag.phase, stop: _restockLinkDiag.stop, list_tracked: _restockLinkDiag.list_tracked || 0 },
    cart: (() => { try { return Object.fromEntries(Object.entries(cart || {}).map(([k, v]) => [k, v.qty])); } catch (e) { return null; } })(),
  }), STORE);
  // 等登入返回後的通知流程結束（顯示或停止）
  async function settle(pg, max) {
    const t0 = Date.now();
    for (;;) {
      const v = await view(pg).catch(() => null);
      if (v && !v.gate && v.diag && (v.diag.stop || v.diag.phase === 'shown')) { await sleep(800); return view(pg); }
      if (Date.now() - t0 > (max || 20000)) return v;
      await sleep(200);
    }
  }
  async function loginFromGate(pg) { const nav = pg.waitForEvent('load', { timeout: 15000 }); await pg.click('#lrfgLoginBtn'); await nav; }
  const mergeOpens = async () => { const db = await H.openDbFile(C.dbf).catch(() => null); if (!db) return null; try { return H.q(db, 'SELECT COUNT(*) AS n FROM restock_merge_opens')[0].n; } catch (e) { return null; } finally { db.close(); } };

  try {
    // ── 前置：以正式 API 產生真實通知（單品外帶、合併外帶、單品外送）──
    const reg = async (uid, pid, pref) => {
      const x = await C45.pub(base, 'POST', '/api/product-demand/register', { member_session: C45.session(uid), product_id: pid, desired_qty: 2, fulfillment_pref: pref || 'takeout', notify_consent: true, consent_mode: 'opt_in', consent_text_version: 'restock-notify-c4-v1' });
      if (!(x.json && x.json.success)) throw new Error('登記夾具失敗：' + JSON.stringify(x.json));
    };
    const findNotice = (uid, re) => C.mf.calls().find((x) => x.uid === uid && re.test(x.text || ''));
    await adm('PATCH', '/api/product-demand-admin/restock/auto', { enabled: true });
    const ms = await adm('PATCH', '/api/product-demand-admin/restock/auto/merge', { enabled: true });
    if (!(ms.json && ms.json.success)) throw new Error('合併通知開關夾具失敗');
    for (const pid of [701, 702]) { await adm('PATCH', `/api/products/${pid}/line-status`, { sale_status: 'paused' }); await adm('PATCH', `/api/product-demand-admin/restock/auto/products/${pid}`, { enabled: true }); await reg(U(1), pid); }
    for (const pid of [701, 702]) await adm('PATCH', `/api/products/${pid}/line-status`, { sale_status: 'available' });
    await sleep(1800); setClock(65000);
    for (let i = 0; i < 100 && !findNotice(U(1), /查看我的登記商品：/); i++) await sleep(200);
    const mergedNotice = findNotice(U(1), /查看我的登記商品：/);
    if (!mergedNotice) throw new Error('沒有產生合併通知');
    await adm('PATCH', '/api/product-demand-admin/restock/auto', { enabled: false });
    const single = async (uid, pid, mode) => {
      await reg(uid, pid, mode);
      const pv = await adm('POST', '/api/product-demand-admin/restock/preview', { product_id: pid, fulfillment_mode: mode, supply_date: C45.twDate(0) });
      if (!(pv.json && pv.json.data && pv.json.data.batch_uuid)) return { err: pv.json && pv.json.data ? { blockers: pv.json.data.blockers, orderability: pv.json.data.orderability } : pv.json };
      await adm('POST', `/api/product-demand-admin/restock/batches/${pv.json.data.batch_uuid}/confirm`, {});
      for (let i = 0; i < 100 && !findNotice(uid, /查看商品並訂購：/); i++) await sleep(200);
      const n = findNotice(uid, /查看商品並訂購：/); return n ? { url: /查看商品並訂購：(\S+)/.exec(n.text)[1] } : { err: 'no message' };
    };
    const sT = await single(U(2), 701, 'takeout');
    if (!sT.url) throw new Error('單品外帶通知失敗：' + JSON.stringify(sT.err));
    await adm('PUT', '/api/settings', { delivery_enabled: '1' });
    const sD = await single(U(3), 702, 'delivery');
    const URLS = { single: sT.url, merged: /查看我的登記商品：(\S+)/.exec(mergedNotice.text)[1], delivery: sD.url || null };
    EVID.notices = { urls: URLS, delivery_error: sD.err || null };
    ok(new URL(URLS.merged).searchParams.get('mg') === '1' && new URL(URLS.single).searchParams.get('src') === 'restock', 'R1-PRE [API] 單品與合併通知連結由正式 API 產生並取自模擬 LINE 訊息', 'G', JSON.stringify(EVID.notices));
    const pageUrl = (u) => `${base}/line-order.html${new URL(u).search}`;
    const refOf = (u) => new URL(u).searchParams.get('product_ref');

    // A1／A2：單品、合併 —— 首次登入；已有不同購物車內容，份數不變
    for (const [name, key, uid, cartSeed, pinsWant] of [['A1', 'single', U(2), { 702: 2 }, ['701']], ['A2', 'merged', U(1), { 702: 4 }, ['701', '702']]]) {
      await step(name, 'N', async (E) => {
        setCtrl({ friends: {} });
        const { ctx, pg } = await newCtx({ liff: { inClient: false, loginOutcome: 'success', loginUid: uid }, tag: name });
        await pg.goto(`${base}/line-order.html?store_id=${STORE}`); await pg.evaluate(seedCartJs(cartSeed));
        await pg.goto(pageUrl(URLS[key])); await waitGate(pg); await sleep(1500);
        E.before = await view(pg);
        if (!(await hasLoginBtn(pg))) { ok(false, `${name} [BR][API] ${key} 通知 → 「使用 LINE 登入繼續」→ 返回後顯示本人清單與本次通知標示，購物車不變`, 'N', '沒有登入備援按鈕'); await ctx.close(); return; }
        await loginFromGate(pg); E.after = await settle(pg);
        const a = E.after || {};
        ok(a.member && !a.gate && a.link && a.link.ref === refOf(URLS[key]) && !!a.link.mg === (key === 'merged') && a.listShown && a.ctxShown && JSON.stringify(a.pins.slice().sort()) === JSON.stringify(pinsWant) && !a.pending
          && JSON.stringify(a.cart) === JSON.stringify(E.before.cart) && JSON.stringify(E.before.cart) === JSON.stringify(Object.fromEntries(Object.entries(cartSeed).map(([k, v]) => [k, v]))),
        `${name} [BR][API][ST] ${key === 'merged' ? '合併' : '單品'}通知（外帶）→ 外部「使用 LINE 登入繼續」→ 返回後以目前會員顯示本人清單、本次通知標示 ${pinsWant.join('、')}，接續紀錄已結束，購物車內容與份數不變`, 'N', JSON.stringify({ before: { link: E.before.link, cart: E.before.cart, pending: E.before.pending }, after: a }));
        if (key === 'merged') {
          // A7 重複回呼：同一登入返回網址再載入一次 → 不重開清單、不重記開啟
          E.opens1 = await mergeOpens();
          await pg.goto(a.url); await sleep(4000);
          E.re = await view(pg); E.opens2 = await mergeOpens();
          ok(!E.re.listShown && !E.re.pending && E.opens1 === 1 && E.opens2 === 1 && JSON.stringify(E.re.cart) === JSON.stringify(a.cart),
            'A7 [BR][API] 重複回呼（同一登入返回網址再載入）：不重開清單、合併通知開啟紀錄仍為 1、購物車不變', 'G', JSON.stringify({ listShown: E.re.listShown, pending: E.re.pending, opens1: E.opens1, opens2: E.opens2 }));
        }
        await ctx.close();
      });
    }

    // A3：外送
    await step('A3', 'N', async (E) => {
      setCtrl({ friends: {} });
      let u = URLS.delivery; E.source = 'api';
      if (!u) { const x = new URL(URLS.single); x.searchParams.set('m', 'delivery'); u = x.toString(); E.source = 'single_link_mode_delivery'; }
      const uid = E.source === 'api' ? U(3) : U(2); const pid = E.source === 'api' ? '702' : '701';
      const { ctx, pg } = await newCtx({ liff: { inClient: false, loginOutcome: 'success', loginUid: uid }, tag: 'A3' });
      await pg.goto(pageUrl(u)); await waitGate(pg); await sleep(1500);
      if (!(await hasLoginBtn(pg))) { ok(false, 'A3 [BR][API] 外送通知 → 登入繼續 → 本人清單（取餐方式＝外送）', 'N', '沒有登入備援按鈕'); await ctx.close(); return; }
      await loginFromGate(pg); E.after = await settle(pg);
      const a = E.after || {};
      ok(a.member && a.link && a.link.mode === 'delivery' && a.listShown && a.pins.includes(pid) && !a.pending, 'A3 [BR][API] 外送通知 → 外部「使用 LINE 登入繼續」→ 返回後本人清單（取餐方式維持外送）與本次通知標示', 'N', JSON.stringify({ source: E.source, after: a }));
      await ctx.close();
    });

    // A4：登入取消 → 接續紀錄保留 → 重新載入 → 再登入成功 → 本人清單
    await step('A4', 'N', async (E) => {
      setCtrl({ friends: {} });
      const { ctx, pg } = await newCtx({ liff: { inClient: false, loginOutcome: 'cancel' }, tag: 'A4' });
      await pg.goto(pageUrl(URLS.single)); await waitGate(pg); await sleep(1500);
      if (!(await hasLoginBtn(pg))) { ok(false, 'A4 [BR][API] 取消後重試：接續保留、再登入後顯示本人清單', 'N', '沒有登入備援按鈕'); await ctx.close(); return; }
      await loginFromGate(pg); await waitGate(pg); await sleep(2500);
      E.afterCancel = await view(pg); E.gateText = await gateText(pg);
      await setCfg(pg, { loginOutcome: 'success', loginUid: U(2) });
      const hasReload = await pg.evaluate(() => { const b = document.getElementById('lrfgReloadBtn'); return !!(b && b.offsetParent !== null); });
      if (hasReload) { const n = pg.waitForEvent('load', { timeout: 15000 }); await pg.click('#lrfgReloadBtn'); await n; await waitGate(pg); await sleep(1500); }
      E.beforeRetry = await view(pg);
      await loginFromGate(pg); E.after = await settle(pg);
      const a = E.after || {};
      ok(/未完成/.test(E.gateText || '') && !!E.afterCancel.pending && !E.afterCancel.member && a.member && a.listShown && a.pins.includes('701') && a.link && a.link.ref === refOf(URLS.single) && !a.pending,
        'A4 [BR][API] 登入取消：顯示未完成、接續紀錄保留；重新載入後再登入 → 本人清單與本次通知標示', 'N', JSON.stringify({ afterCancel: { pending: !!E.afterCancel.pending, member: E.afterCancel.member }, beforeRetry: { pending: !!E.beforeRetry.pending }, after: a }));
      await ctx.close();
    });

    // A5：登入的是另一個帳號 → 清單只依目前會員讀取：不顯示原收件人的登記、不標示
    await step('A5', 'N', async (E) => {
      setCtrl({ friends: {} });
      const { ctx, pg } = await newCtx({ liff: { inClient: false, loginOutcome: 'success', loginUid: U(9) }, tag: 'A5' });
      await pg.goto(pageUrl(URLS.single)); await waitGate(pg); await sleep(1500);
      if (!(await hasLoginBtn(pg))) { ok(false, 'A5 [BR][API] 換帳號登入：只顯示目前會員資料', 'N', '沒有登入備援按鈕'); await ctx.close(); return; }
      await loginFromGate(pg); E.after = await settle(pg);
      const a = E.after || {};
      ok(a.member && a.memberUid === U(9) && a.pins.length === 0 && a.rows === 0 && !a.pending, 'A5 [BR][API] 通知收件人以外的帳號登入：通知流程接續但清單只依目前會員讀取（0 筆、無本次通知標示），不顯示他人登記', 'N', JSON.stringify(a));
      await ctx.close();
    });

    // A6：被新通知取代 —— 同一分頁先開單品、再開合併（新的一次開啟）→ 登入返回接續的是合併
    await step('A6', 'N', async (E) => {
      setCtrl({ friends: {} });
      const { ctx, pg } = await newCtx({ liff: { inClient: false, loginOutcome: 'success', loginUid: U(1) }, tag: 'A6' });
      await pg.goto(pageUrl(URLS.single)); await waitGate(pg); await sleep(1500);
      await pg.goto(pageUrl(URLS.merged)); await waitGate(pg); await sleep(1500);
      if (!(await hasLoginBtn(pg))) { ok(false, 'A6 [BR][API] 新通知取代舊通知', 'N', '沒有登入備援按鈕'); await ctx.close(); return; }
      await loginFromGate(pg); E.after = await settle(pg);
      const a = E.after || {};
      ok(a.link && a.link.ref === refOf(URLS.merged) && a.link.mg === true && a.listShown && JSON.stringify(a.pins.slice().sort()) === '["701","702"]', 'A6 [BR][API] 同一分頁較新的合併通知取代較早的單品通知：登入返回接續合併通知（不回到舊通知）', 'N', JSON.stringify(a));
      await ctx.close();
    });

    // A8：顧客已關閉通知清單 → 再按登入 → 不復活
    await step('A8', 'G', async (E) => {
      setCtrl({ friends: {} });
      const { ctx, pg } = await newCtx({ liff: { inClient: false, loginOutcome: 'success', loginUid: U(2) }, tag: 'A8' });
      await pg.goto(pageUrl(URLS.single)); await waitGate(pg); await sleep(2500);
      E.sheetOpenBehindGate = await pg.evaluate(() => !!(document.getElementById('demandOverlay') && document.getElementById('demandOverlay').classList.contains('show')));
      await pg.evaluate(() => { try { closeDemandSheet(); } catch (e) {} try { _restockIntentCancel('closed'); } catch (e) {} });
      await sleep(300);
      if (!(await hasLoginBtn(pg))) { E.noButton = true; ok(true, 'A8 [BR] 已關閉的通知不因登入而復活（基準沒有此按鈕：不適用）', 'G', 'no login button'); await ctx.close(); return; }
      await loginFromGate(pg); await sleep(5000);
      E.after = await view(pg);
      ok(!E.after.listShown && !E.after.pending && !E.after.gate && E.after.member, 'A8 [BR] 顧客已關閉通知清單後才按「使用 LINE 登入繼續」：登入完成，但不重新開啟通知清單、不留接續紀錄', 'G', JSON.stringify({ sheetOpenBehindGate: E.sheetOpenBehindGate, after: E.after }));
      await ctx.close();
    });

    // A9：接續紀錄只含公開通知識別（不含身分／憑證）
    await step('A9', 'N', async (E) => {
      setCtrl({ friends: {} });
      const { ctx, pg } = await newCtx({ liff: { inClient: false, loginOutcome: 'none' }, tag: 'A9' });
      await pg.goto(pageUrl(URLS.merged)); await waitGate(pg); await sleep(1500);
      if (!(await hasLoginBtn(pg))) { ok(false, 'A9 [BR] 接續紀錄內容', 'N', '沒有登入備援按鈕'); await ctx.close(); return; }
      await pg.click('#lrfgLoginBtn'); await sleep(500);
      E.raw = await pendingRaw(pg); let v = null; try { v = JSON.parse(E.raw); } catch (e) {}
      E.keys = v ? Object.keys(v).sort() : null;
      ok(v && v.ref === refOf(URLS.merged) && v.mg === 1 && E.keys.every((k) => ['ref', 'mode', 'date', 'rt', 'at', 'mg', 'a'].includes(k)) && !/member|session|token|uid|U[0-9a-f]{8}/i.test(E.raw),
        'A9 [BR][ST] 按下「使用 LINE 登入繼續」當下寫入的接續紀錄＝既有格式（ref／mode／date／rt／mg／attempt／時間），不含身分或憑證', 'N', JSON.stringify({ keys: E.keys, raw: E.raw }));
      await ctx.close();
    });

    // A10：沒有通知的一般進站登入：不產生通知接續、不開清單
    await step('A10', 'G', async (E) => {
      setCtrl({ friends: {} });
      const { ctx, pg } = await newCtx({ liff: { inClient: false, loginOutcome: 'success', loginUid: U(2) }, tag: 'A10' });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}`); await waitGate(pg); await sleep(800);
      if (!(await hasLoginBtn(pg))) { ok(true, 'A10 [BR] 一般進站登入（基準沒有此按鈕：不適用）', 'G', 'n/a'); await ctx.close(); return; }
      await loginFromGate(pg); await sleep(5000);
      E.after = await view(pg);
      ok(E.after.member && !E.after.gate && !E.after.listShown && !E.after.pending && !E.after.link, 'A10 [BR] 沒有通知的一般進站：登入後 Gate 關閉，不產生通知接續、不開清單', 'G', JSON.stringify(E.after));
      await ctx.close();
    });

    // B1～B3：進站購物車提醒
    await step('B1', 'N', async (E) => {
      const { ctx, pg } = await newCtx({ liff: { inClient: false }, tag: 'B1' });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}`); await pg.evaluate(seedCartJs({ 701: 3, 702: 1 })); await pg.reload(); await waitGate(pg); await sleep(600);
      E.cart = await cartQty(pg); E.text = await gateText(pg);
      E.note = await pg.evaluate(() => { const n = document.getElementById('lrfgCartNote'); return n && n.offsetParent !== null ? n.innerText : null; });
      ok(E.cart['701'] === 3 && E.cart['702'] === 1 && /購物車不會自動帶過去/.test(E.note || '') && /留在本頁，購物車保持不變/.test(E.note || ''), 'B1 [BR] 一般點餐進站 Gate、已有購物車（A×3、B×1）：提醒改用 LINE App 開啟時購物車不會帶過去、登入繼續會保留', 'N', JSON.stringify({ cart: E.cart, note: E.note }));
      await shot(pg, 'r1_entry_cart_note.png');
      await ctx.close();
    });
    await step('B2', 'G', async (E) => {
      const { ctx, pg } = await newCtx({ liff: { inClient: false }, tag: 'B2' });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}`); await waitGate(pg); await sleep(600);
      E.cart = await cartQty(pg); E.note = await pg.evaluate(() => !!document.getElementById('lrfgCartNote'));
      ok(Object.keys(E.cart || {}).length === 0 && !E.note, 'B2 [BR] 進站 Gate、沒有購物車：不顯示購物車提醒（畫面與前一版相同）', 'G', JSON.stringify(E));
      await ctx.close();
    });
    await step('B3', 'N', async (E) => {
      const { ctx, pg } = await newCtx({ liff: { inClient: false }, tag: 'B3' });
      await pg.goto(`${base}/line-shipping.html?store_id=${STORE}`); await waitGate(pg, 20000); await sleep(800);
      E.noteEmpty = await pg.evaluate(() => !!document.getElementById('lrfgCartNote'));
      await pg.evaluate(() => { try { const p = findProduct(799); if (p) { cart[799] = { product: p, qty: 2 }; try { persistCart(); } catch (e) {} } } catch (e) {} });
      E.cart = await pg.evaluate(() => Object.fromEntries(Object.entries(cart || {}).map(([k, v]) => [k, v.qty])));
      await pg.evaluate(() => { LineMemberGate.requireFriendOnEntryNoLogin(STORE_ID, _lineMemberGateConfig, _gateIds(), null); }); await sleep(1500);
      E.note = await pg.evaluate(() => { const n = document.getElementById('lrfgCartNote'); return n && n.offsetParent !== null ? n.innerText : null; });
      ok(!E.noteEmpty && Object.keys(E.cart).length > 0 && /購物車不會自動帶過去/.test(E.note || ''), 'B3 [BR] 冷藏宅配進站 Gate：沒有購物車不提醒；已有購物車時提醒', 'N', JSON.stringify(E));
      await ctx.close();
    });

    await step('Z1', 'G', async (E) => {
      E.errs = errs.slice(0, 8); E.real = C.mf.real();
      ok(errs.length === 0 && E.real === 0, 'Z1 [BR] 全程沒有頁面 JavaScript 錯誤；真實 LINE 呼叫 0', 'G', JSON.stringify(E));
    });
  } finally {
    try { await browser.close(); } catch (e) {}
    try { await C.s.stop(); } catch (e) {}
  }
  return finish();
})().catch((e) => { console.error(e); process.exit(2); });

function finish() {
  const s = H.summary();
  const byCls = { N: { pass: 0, fail: 0 }, G: { pass: 0, fail: 0 } };
  for (const r of s.results) { const m = /\[(N|G)\]/.exec(r.name); if (m) byCls[m[1]][r.ok ? 'pass' : 'fail']++; }
  const out = { script: path.basename(__filename), root: H.ROOT, server_clock_offset_ms: BASE_OFF, pass: s.passCount, fail: s.failCount, by_class: byCls, results: s.results, cases: META, evidence: EVID, not_run: NOT_RUN };
  if (process.env.R544IOS_RESULT_FILE) fs.writeFileSync(process.env.R544IOS_RESULT_FILE, JSON.stringify(out, null, 1));
  console.log(`\n結果：${s.passCount} 通過／${s.failCount} 失敗（N ${byCls.N.pass}/${byCls.N.fail}，G ${byCls.G.pass}/${byCls.G.fail}）`);
  process.exit(s.failCount ? 1 : 0);
}
