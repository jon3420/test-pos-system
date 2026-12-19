#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-3-ios-external-liff-login-fallback.js
// R54.4｜iPhone 外部瀏覽器開啟 LINE 修正與登入備援 —— 瀏覽器驗收（同一份定稿腳本先跑基準，再跑候選）。
// 分類：N＝本輪新行為（基準預期失敗）；G＝既有保護（兩版都必須通過）。
// 測試層級：[BR] 本機 Chrome（Playwright）實際載入正式 line-order.html／line-shipping.html 與正式 line-member-gate.js；
//           [API] 真正的後端 /api/line-member/verify、/friend-state、/authoritative-friend-sync（暫存資料庫）；
//           [ST] 讀瀏覽器保存內容（購物車、會員 session）。
// 替身只在外部邊界（必須標明範圍）：
//   - LIFF SDK（static.line-scdn.net 攔截）：外部瀏覽器 isInClient=false；liff.login() 依設定模擬「登入成功返回／取消返回／無動作」，
//     返回時帶 code／state／liffClientId（與正式 LINE 登入回呼同形）。登入成功後 getIDToken()／getAccessToken() 回傳測試 token。
//   - https://liff.line.me/**：ios_fail＝依官方「一次導向」把瀏覽器送回 Endpoint URL（未切換到 LINE App 時的實際網站行為）；
//     android_ok＝回傳模擬「LINE App 已開啟」頁（只代表系統把連結交給 LINE，不代表 Android 原生 App Link 已驗證）；
//     nocontent＝204（瀏覽器沒有離開本頁，模擬「按了沒反應」）。
//   - 伺服器端 LINE 平台（r544-ios-line-auth-mock.js）：verify／profile／friendship 依控制檔回應；真實 LINE 一律不連線。
// 本腳本「不能」證明 iOS Universal Link／Android App Link 的真機決策；那部分列在真機清單。
'use strict';
const fs = require('fs');
const path = require('path');
const LIB = path.join(__dirname, 'lib');
const C45 = require('./lib/c45-common');
const { H, STORE, U, sleep, LIFF } = C45;
let chromium = null; try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }

const CH = '2000000000';
// R54.4 宅配 LIFF（本輪更新夾具）：原本 '2000000001-TestShipLiff' 的 Channel 前綴與 LINE Login Channel（CH）不同，
// 與正式設定（兩個 LIFF 在同一 Login Channel）不符；本輪後台會拒絕跨 Channel 的宅配 LIFF ID，故改為同一 Channel。
// 後端 ID Token 的 Channel 驗證未放寬。
const SHIP_LIFF = '2000000000-TestShipLiff';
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

(async () => {
  console.log('══════════ R54.4 iPhone 外部瀏覽器 LIFF 備援 瀏覽器驗收 ══════════');
  console.log('受測程式：' + H.ROOT);
  if (!chromium) { NOT_RUN.push('playwright 不可用'); ok(false, 'R0 [BR] 瀏覽器測試工具不可用', 'G'); return finish(null); }
  const C = await C45.boot('r544ios', {
    members: 30,
    settings: { line_member_gate_enabled: '1', line_member_gate_mode: 'friend_entry_required', line_member_require_friend: '1', line_member_login_channel_id: CH, line_shipping_liff_id: SHIP_LIFF, shipping_enabled: '1' },
    env: envFor(),
  });
  const base = C.s.base;
  const adm = (m, p, b) => H.api(C.s.base, C.tok, m, p, b);
  const setMode = async (mode, extra) => { const r = await adm('PUT', '/api/settings', Object.assign({ line_member_gate_enabled: '1', line_member_gate_mode: mode }, extra || {})); if (!r.json || r.json.success === false) throw new Error('settings PUT ' + r.status + ' ' + (r.text || '').slice(0, 200)); };
  const browser = await chromium.launch(C45.launchOpts());
  const errs = [];
  async function newCtx(o) {
    const st = { liffMode: o.liffMode || 'ios_fail', liffHits: [], linHits: [] };
    const ctx = await browser.newContext({ userAgent: o.ua, viewport: o.viewport || { width: 390, height: 780 }, deviceScaleFactor: 1, hasTouch: true, isMobile: !!o.mobile });
    await ctx.addInitScript(`window.__R544_LIFF=${JSON.stringify(Object.assign({ endpointPrefix: `${base}/line-order.html` }, o.liff || {}))};`);
    if (o.storageFail) await ctx.addInitScript(STORAGE_FAIL);
    await ctx.route('**/*', (r) => { const u = r.request().url(); if (u.startsWith(base)) return r.continue(); return r.abort(); });
    await ctx.route('https://static.line-scdn.net/**', (r) => r.fulfill({ status: 200, contentType: 'application/javascript', body: FAKE_SDK }));
    await ctx.route('https://lin.ee/**', (r) => { st.linHits.push(r.request().url()); return r.fulfill({ status: 204 }); });
    await ctx.route('https://liff.line.me/**', (r) => {
      const u = r.request().url(); st.liffHits.push(u);
      if (st.liffMode === 'ios_fail') {
        const x = new URL(u); const rest = x.pathname.split('/').slice(2).join('/');
        const ep = o.endpoint || `${base}/line-order.html?store_id=${STORE}`;
        const extra = (rest ? '/' + rest : '') + x.search;
        return r.fulfill({ status: 302, headers: { location: extra ? ep + '&liff.state=' + encodeURIComponent(extra) : ep } });
      }
      if (st.liffMode === 'nocontent') return r.fulfill({ status: 204 });
      return r.fulfill({ status: 200, contentType: 'text/html', body: '<html><body><h1 id="r544lineapp">LINE App（模擬：連結已交給 LINE）</h1></body></html>' });
    });
    const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errs.push((o.tag || '') + ': ' + String(e && e.message || e).slice(0, 200)));
    return { ctx, pg, st };
  }
  const gateState = (pg) => pg.evaluate(() => {
    const g = document.getElementById('lineRequiredFriendGate'); if (!g) return null;
    const q = (id) => document.getElementById(id); const vis = (el) => !!(el && el.offsetParent !== null);
    return { count: document.querySelectorAll('#lineRequiredFriendGate').length, text: g.innerText, open: !!q('lrfgOpenLiffBtn'), login: !!q('lrfgLoginBtn'), loginVisible: vis(q('lrfgLoginBtn')),
      add: !!q('lrfgAddFriendBtn'), cancel: !!q('lrfgCancelBtn'), status: ((q('lrfgStatus') || {}).innerText || '').trim(), helpOpen: !!(q('lrfgHelp') && q('lrfgHelp').open),
      copy: !!q('lrfgCopyBtn'), reload: !!q('lrfgReloadBtn'), cartNote: vis(q('lrfgCartNote')) };
  });
  const counts = (pg) => pg.evaluate(() => { try { return JSON.parse(localStorage.getItem('__r544cnt') || '{}'); } catch (e) { return {}; } });
  const waitGate = (pg, ms) => pg.waitForSelector('#lineRequiredFriendGate', { timeout: ms || 15000 });
  const cartQty = (pg) => pg.evaluate(() => { try { return Object.fromEntries(Object.entries(cart || {}).map(([k, v]) => [k, v.qty])); } catch (e) { return null; } });
  const storedCart = (pg) => pg.evaluate((k) => { try { return (JSON.parse(localStorage.getItem(k) || 'null') || {}).cart || null; } catch (e) { return null; } }, CART_KEY);
  const sessionOf = (pg) => pg.evaluate((s) => { try { return JSON.parse(localStorage.getItem('line_member_session_' + s) || 'null'); } catch (e) { return null; } }, STORE);
  // 等到「沒有 Gate」持續 ms 毫秒（Gate 會在 LIFF 初始化／好友核對後才決定）
  async function waitNoGateStable(pg, ms, max) {
    const t0 = Date.now(); let since = null;
    for (;;) {
      const g = await pg.evaluate(() => !!document.getElementById('lineRequiredFriendGate')).catch(() => true);
      const ready = await pg.evaluate(() => { try { return !!(JSON.parse(localStorage.getItem('__r544cnt') || '{}').init_resolved || JSON.parse(localStorage.getItem('__r544cnt') || '{}').init_cb_ok); } catch (e) { return false; } }).catch(() => false);
      if (!g && ready) { since = since || Date.now(); if (Date.now() - since >= ms) return true; } else since = null;
      if (Date.now() - t0 > (max || 15000)) return false;
      await sleep(150);
    }
  }
  const SENSITIVE = ['id_token', 'access_token', 'redirect_uri', 'code', 'state', 'cart_token', 'recovery_token', 'session', 'line_gate_return', 'liffClientId', 'liffRedirectUri'];
  const hasAnyParam = (u, ks) => { try { const x = new URL(u); return ks.filter((k) => x.searchParams.has(k)); } catch (e) { return ['parse_error']; } };
  const noFakeSuccess = (t) => !/已(為您|成功)?(自動)?開啟\s*(LINE|Safari)|已切換到 LINE/.test(String(t || ''));

  try {
    // ═════════════ A. 進站要求加入官方 LINE（friend_entry_required）═════════════
    await setMode('friend_entry_required');

    await step('N1', 'N', async (E) => {
      setCtrl({ friends: {} });
      const { ctx, pg, st } = await newCtx({ ua: UA.ios, liff: { inClient: false }, liffMode: 'ios_fail', tag: 'N1' });
      const q = `store_id=${STORE}&order_type=delivery&utm_source=google&id_token=EVILTOK&redirect_uri=${encodeURIComponent('https://evil.example/x')}&session=EVILSESS`;
      await pg.goto(`${base}/line-order.html?${q}`); await waitGate(pg);
      E.first = await gateState(pg);
      const nav = pg.waitForEvent('load', { timeout: 15000 });
      await pg.click('#lrfgOpenLiffBtn'); await nav; await waitGate(pg); await sleep(800);
      E.liffUrl = st.liffHits[0] || ''; E.ret = await gateState(pg); E.retUrl = pg.url(); await shot(pg, 'n1_ios_returned_fallback.png');
      const lu = E.liffUrl ? new URL(E.liffUrl) : null;
      E.bad = E.liffUrl ? hasAnyParam(E.liffUrl, SENSITIVE) : ['none'];
      ok(lu && lu.origin === 'https://liff.line.me' && lu.pathname === '/' + LIFF && lu.searchParams.get('store_id') === STORE && lu.searchParams.get('order_type') === 'delivery' && lu.searchParams.get('utm_source') === 'google' && E.bad.length === 0,
        'N1a [BR] iOS 外部「使用 LINE 開啟」：LIFF 網址為目前店別 LIFF ID，保留 store_id／取餐方式／來源參數，不帶 token／redirect_uri／session', 'N', JSON.stringify({ url: E.liffUrl, bad: E.bad }));
      ok(E.ret && E.ret.count === 1 && E.ret.open && E.ret.loginVisible && /尚未/.test(E.ret.status) && noFakeSuccess(E.ret.text),
        'N1b [BR] 未切換到 LINE、整頁回到點餐頁後：顯示「尚未完成」中性訊息＋「使用 LINE 登入繼續」備援（不是同一個死路），文案不假稱已開啟', 'N', JSON.stringify(E.ret));
      await sleep(3500); E.hitsAfterWait = st.liffHits.length; E.cnt = await counts(pg);
      ok(E.hitsAfterWait === 1 && (E.cnt.login || 0) === 0, 'N1c [BR] 返回後 3.5 秒內沒有背景自動重開 LINE、沒有自動登入', 'G', JSON.stringify({ hits: E.hitsAfterWait, cnt: E.cnt }));
      const nav2 = pg.waitForEvent('load', { timeout: 15000 });
      await pg.click('#lrfgOpenLiffBtn'); await nav2; await waitGate(pg); await sleep(500);
      E.hits2 = st.liffHits.length;
      ok(E.hits2 === 2, 'N1d [BR] 顧客明確再按一次「使用 LINE 開啟」→ 再嘗試一次（可重試）', 'G', String(E.hits2));
      await ctx.close();
    });

    await step('N2', 'N', async (E) => {
      setCtrl({ friends: {} });
      const before = authCalls().length;
      const { ctx, pg, st } = await newCtx({ ua: UA.ios, liff: { inClient: false, loginOutcome: 'success', loginUid: U(1) }, liffMode: 'ios_fail', tag: 'N2' });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}`);
      await pg.evaluate(seedCartJs({ 701: 3, 702: 1 })); await pg.reload(); await waitGate(pg); await sleep(600);
      E.cartBefore = await cartQty(pg);
      E.g0 = await gateState(pg);
      if (!E.g0 || !E.g0.login) { ok(false, 'N2a [BR][API] iOS 外部「使用 LINE 登入繼續」→ liff.login() 一次、返回後後端驗證好友通過、Gate 關閉', 'N', '沒有登入備援按鈕：' + JSON.stringify(E.g0)); await ctx.close(); return; }
      const nav = pg.waitForEvent('load', { timeout: 15000 });
      await pg.click('#lrfgLoginBtn'); await nav;
      E.passed = await waitNoGateStable(pg, 2500, 20000);
      E.cnt = await counts(pg); E.redirect = await pg.evaluate(() => localStorage.getItem('__r544_login_redirect'));
      E.calls = authCalls().slice(before); E.sess = await sessionOf(pg); E.url = pg.url();
      E.cartAfter = await cartQty(pg); E.stored = await storedCart(pg);
      const ru = E.redirect ? new URL(E.redirect) : null;
      ok(E.passed && E.cnt.login === 1 && ru && ru.origin === base && ru.pathname === '/line-order.html' && ru.searchParams.get('store_id') === STORE
        && E.calls.some((c) => c.ep === 'verify_id' && c.uid === U(1) && c.aud === CH) && E.sess && E.sess.member_session && st.liffHits.length === 0,
        'N2a [BR][API] iOS 外部「使用 LINE 登入繼續」→ liff.login() 一次（同源安全返回網址）、返回後後端驗證好友通過、Gate 關閉', 'N', JSON.stringify({ passed: E.passed, cnt: E.cnt, redirect: E.redirect, calls: E.calls.map((c) => c.ep), sess: !!(E.sess && E.sess.member_session) }));
      ok(JSON.stringify(E.cartBefore) === JSON.stringify({ 701: 3, 702: 1 }) && JSON.stringify(E.cartAfter) === JSON.stringify(E.cartBefore) && E.stored && E.stored['701'] === 3 && E.stored['702'] === 1,
        'N2b [BR][ST] 同一瀏覽器登入往返：購物車商品與份數完全保留（不增不減）', 'N', JSON.stringify({ before: E.cartBefore, after: E.cartAfter, stored: E.stored }));
      ok(!/[?&](code|state)=/.test(E.url), 'N2c [BR] 登入返回後網址已移除一次性 code／state', 'N', E.url);
      await ctx.close();
    });

    await step('N3', 'N', async (E) => {
      setCtrl({ friends: {} });
      const { ctx, pg } = await newCtx({ ua: UA.ios, liff: { inClient: false, loginOutcome: 'cancel' }, liffMode: 'ios_fail', tag: 'N3' });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}`); await waitGate(pg);
      E.g0 = await gateState(pg);
      if (!E.g0 || !E.g0.login) { ok(false, 'N3a [BR] 登入取消返回：顯示「LINE 登入尚未完成」與可重試操作，不自動再登入', 'N', '沒有登入備援按鈕'); await ctx.close(); return; }
      const nav = pg.waitForEvent('load', { timeout: 15000 });
      await pg.click('#lrfgLoginBtn'); await nav; await waitGate(pg); await sleep(3500);
      E.g1 = await gateState(pg); E.cnt = await counts(pg); E.url1 = pg.url();
      ok(E.g1 && /登入/.test(E.g1.status) && /未完成/.test(E.g1.status) && (E.g1.reload || E.g1.loginVisible) && E.cnt.login === 1 && noFakeSuccess(E.g1.text),
        'N3a [BR] 登入取消返回（SDK 初始化失敗）：顯示「LINE 登入尚未完成」與可重試操作，3.5 秒內不自動再登入', 'N', JSON.stringify({ g1: E.g1, cnt: E.cnt }));
      // 明確重試：重新載入乾淨網址 → 可再登入（仍不自動登入）
      if (E.g1 && E.g1.reload) { const n2 = pg.waitForEvent('load', { timeout: 15000 }); await pg.click('#lrfgReloadBtn'); await n2; await waitGate(pg); await sleep(1200); }
      E.url2 = pg.url(); E.g2 = await gateState(pg); E.cnt2 = await counts(pg);
      ok(!/[?&](code|liffClientId|liffRedirectUri|state)=/.test(E.url2) && E.g2 && E.g2.loginVisible && E.cnt2.login === 1,
        'N3b [BR] 重試：回到不含登入回呼參數的乾淨網址，登入按鈕可再用；沒有自動登入', 'N', JSON.stringify({ url2: E.url2, g2: E.g2 && { login: E.g2.loginVisible, status: E.g2.status }, cnt2: E.cnt2 }));
      await ctx.close();
    });

    await step('N4', 'N', async (E) => {
      const nf = U(31); // 不在會員資料中、LINE 回報非好友
      setCtrl({ friends: { [nf]: false } });
      const { ctx, pg, st } = await newCtx({ ua: UA.ios, liff: { inClient: false, loginOutcome: 'success', loginUid: nf, clientFriendFlag: true }, liffMode: 'ios_fail', tag: 'N4' });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}`); await waitGate(pg);
      const g0 = await gateState(pg);
      if (!g0 || !g0.login) { ok(false, 'N4a [BR][API] 外部登入後非好友：仍被擋、改顯示加入官方 LINE；前端 getFriendship()=true 也不放行', 'N', '沒有登入備援按鈕'); await ctx.close(); return; }
      const nav = pg.waitForEvent('load', { timeout: 15000 });
      await pg.click('#lrfgLoginBtn'); await nav; await sleep(500); await waitGate(pg); await sleep(2500);
      E.g1 = await gateState(pg);
      ok(E.g1 && E.g1.add && !E.g1.open, 'N4a [BR][API] 外部登入後非好友：仍被擋、改顯示「加入官方 LINE」；前端 getFriendship()=true 也不放行（後端權威）', 'N', JSON.stringify(E.g1));
      // 加入好友後返回 → 重新核對 → 放行
      setCtrl({ friends: { [nf]: true } });
      await pg.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('pageshow')); window.dispatchEvent(new Event('focus')); });
      E.passed = await waitNoGateStable(pg, 1500, 12000);
      E.hits = st.liffHits.length;
      ok(E.passed && E.hits === 0, 'N4b [BR][API] 加入好友後返回頁面：後端向 LINE 重新核對為好友 → 放行（不需重新登入）', 'N', JSON.stringify({ passed: E.passed }));
      await ctx.close();
    });

    await step('N5', 'N', async (E) => {
      // 偽造的本機好友資料不得放行（外部瀏覽器）：(a) 已登入 LIFF、LINE 平台暫時不可用；(b) 未登入
      const forged = `localStorage.setItem('line_member_session_${STORE}', JSON.stringify({member_session:'forged.local.session',display_name:'x',is_friend:true,expires_at:Date.now()+86400000}));`;
      setCtrl({ friends: {}, down: true });
      let r = await newCtx({ ua: UA.ios, liff: { inClient: false, clientFriendFlag: true }, liffMode: 'ios_fail', tag: 'N5a' });
      await r.pg.goto(`${base}/line-order.html?store_id=${STORE}`);
      await r.pg.evaluate(`localStorage.setItem('__r544_uid','${U(32)}');${forged}`); await r.pg.reload();
      await sleep(6000); E.a = await gateState(r.pg);
      ok(!!E.a, 'N5a [BR][API] 外部瀏覽器已登入但 LINE 平台不可用：偽造本機 friend=true＋前端 getFriendship()=true 仍不放行', 'N', JSON.stringify(E.a));
      await r.ctx.close();
      setCtrl({ friends: {} });
      r = await newCtx({ ua: UA.ios, liff: { inClient: false }, liffMode: 'ios_fail', tag: 'N5b' });
      await r.pg.goto(`${base}/line-order.html?store_id=${STORE}`);
      await r.pg.evaluate(forged); await r.pg.reload();
      await sleep(6000); E.b = await gateState(r.pg);
      ok(!!E.b && E.b.open, 'N5b [BR][API] 外部瀏覽器未登入：偽造本機 member／friend 資料（後端驗證失敗）不放行，仍顯示 LINE 開啟／登入', 'N', JSON.stringify(E.b));
      await r.ctx.close();
    });

    await step('N6', 'N', async (E) => {
      setCtrl({ friends: {} });
      const { ctx, pg, st } = await newCtx({ ua: UA.ios, liff: { inClient: false, loginOutcome: 'none' }, liffMode: 'nocontent', tag: 'N6' });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}`); await waitGate(pg);
      // Modal 重建：同一 Gate 再呼叫兩次 → 只有一個 Modal
      await pg.evaluate(() => { LineMemberGate.requireFriendOnEntryNoLogin(LINE_STORE_ID, _lineMemberGateConfig, _gateIds(), null); LineMemberGate.requireFriendOnEntryNoLogin(LINE_STORE_ID, _lineMemberGateConfig, _gateIds(), null); });
      await sleep(1500);
      await pg.evaluate(() => { for (let i = 0; i < 3; i++) { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('pageshow')); window.dispatchEvent(new Event('focus')); } });
      await sleep(1500);
      E.g0 = await gateState(pg); E.hits0 = st.liffHits.length;
      ok(E.g0 && E.g0.count === 1 && E.hits0 === 0, 'N6a [BR] Modal 重建、pageshow／visibilitychange／focus 重複觸發：只有一個 Modal，沒有自動導向', 'G', JSON.stringify({ count: E.g0 && E.g0.count, hits: E.hits0 }));
      // 連點「使用 LINE 開啟」（頁面沒有離開）→ 只導向一次；之後在本頁顯示備援
      await pg.evaluate(() => { const b = document.getElementById('lrfgOpenLiffBtn'); b.click(); b.click(); b.click(); });
      await sleep(3500);
      E.hits1 = st.liffHits.length; E.g1 = await gateState(pg); await shot(pg, 'n6_ios_stalled_fallback.png');
      ok(E.hits1 === 1, 'N6b [BR] 連點「使用 LINE 開啟」三次 → 只導向一次（防重）', 'N', String(E.hits1));
      ok(E.g1 && /沒有開啟|尚未/.test(E.g1.status) && E.g1.helpOpen && E.g1.loginVisible && noFakeSuccess(E.g1.text),
        'N6c [BR] 按下後仍停留本頁（LINE 沒有開啟）：顯示備援說明並展開其他方式，不宣稱已開啟', 'N', JSON.stringify(E.g1));
      // 連點登入 → 只呼叫一次 liff.login()
      const hasLogin = E.g1 && E.g1.login;
      if (hasLogin) await pg.evaluate(() => { const b = document.getElementById('lrfgLoginBtn'); b.click(); b.click(); b.click(); });
      await sleep(800); E.cnt = await counts(pg);
      ok(hasLogin && E.cnt.login === 1, 'N6d [BR] 連點「使用 LINE 登入繼續」→ liff.login() 只呼叫一次', 'N', JSON.stringify(E.cnt));
      // 再次明確按「使用 LINE 開啟」（防重期間過後）→ 可再試
      await sleep(4500); await pg.evaluate(() => document.getElementById('lrfgOpenLiffBtn').click()); await sleep(800);
      E.hits2 = st.liffHits.length;
      ok(E.hits2 === 2, 'N6e [BR] 防重期間過後可再次明確嘗試（不形成永久鎖）', 'G', String(E.hits2));
      await ctx.close();
    });

    await step('N7', 'N', async (E) => {
      setCtrl({ friends: {} });
      const { ctx, pg, st } = await newCtx({ ua: UA.ios, liff: { inClient: false }, liffMode: 'ios_fail', storageFail: true, tag: 'N7' });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}`); await waitGate(pg);
      const nav = pg.waitForEvent('load', { timeout: 15000 });
      await pg.click('#lrfgOpenLiffBtn'); await nav; await waitGate(pg); await sleep(3500);
      E.g = await gateState(pg); E.hits = st.liffHits.length; E.cnt = await counts(pg);
      ok(E.g && E.g.count === 1 && E.g.loginVisible && E.g.copy && E.hits === 1 && (E.cnt.login || 0) === 0,
        'N7 [BR] 儲存空間不可用：整頁返回後仍有登入備援與其他方式（不是死路），沒有自動重導或自動登入', 'N', JSON.stringify({ g: E.g, hits: E.hits, cnt: E.cnt }));
      await ctx.close();
    });

    await step('N8', 'N', async (E) => {
      setCtrl({ friends: {} });
      const { ctx, pg } = await newCtx({ ua: UA.ios, liff: { inClient: false }, liffMode: 'nocontent', tag: 'N8' });
      await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}&order_type=takeout&cart_id=CARTX1&id_token=EVILTOK&code=EVILCODE&cart_token=SECRETCT`); await waitGate(pg);
      const g0 = await gateState(pg);
      if (!g0 || !g0.copy) { ok(false, 'N8a [BR] 複製點餐連結：剪貼簿內容為安全 LIFF 連結（保留店別與取餐方式，不含登入／交接憑證）', 'N', '沒有複製按鈕'); await ctx.close(); return; }
      await pg.evaluate(() => { const d = document.getElementById('lrfgHelp'); if (d) d.open = true; });
      await pg.click('#lrfgCopyBtn'); await sleep(500);
      E.clip = await pg.evaluate(() => navigator.clipboard.readText()); E.res1 = ((await pg.evaluate(() => (document.getElementById('lrfgCopyResult') || {}).innerText || '')) || '').trim();
      E.bad = hasAnyParam(E.clip, SENSITIVE.concat(['cart_id']));
      const cu = (() => { try { return new URL(E.clip); } catch (e) { return null; } })();
      ok(cu && cu.origin === 'https://liff.line.me' && cu.searchParams.get('store_id') === STORE && cu.searchParams.get('order_type') === 'takeout' && E.bad.length === 0 && /已複製/.test(E.res1),
        'N8a [BR] 複製點餐連結：剪貼簿內容為安全 LIFF 連結（保留店別與取餐方式，不含 token／code／cart_token／cart_id）', 'N', JSON.stringify({ clip: E.clip, bad: E.bad, res: E.res1 }));
      // 複製失敗：不得顯示假成功，改提供可選取文字
      await pg.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error('denied (test)')); document.execCommand = () => false; });
      await pg.click('#lrfgCopyBtn'); await sleep(500);
      E.fail = await pg.evaluate(() => { const i = document.getElementById('lrfgCopyText'); return { res: ((document.getElementById('lrfgCopyResult') || {}).innerText || '').trim(), input: !!(i && i.offsetParent !== null), val: i ? i.value : '' }; });
      ok(E.fail && !/已複製/.test(E.fail.res) && E.fail.input && /^https:\/\/liff\.line\.me\//.test(E.fail.val), 'N8b [BR] 複製失敗：不顯示假成功，改顯示可手動選取的連結文字', 'N', JSON.stringify(E.fail));
      await ctx.close();
    });

    await step('N9', 'N', async (E) => {
      setCtrl({ friends: {} });
      const { ctx, pg, st } = await newCtx({ ua: UA.ios, liff: { inClient: false }, liffMode: 'nocontent', tag: 'N9' });
      const ref = C45.puuid(701); const d = C45.twDate(0);
      await pg.goto(`${base}/line-order.html?store_id=${STORE}&product_ref=${ref}&src=restock&m=takeout&d=${d}&rt=abcdefghijklmnop12&line_gate_return=entry`); await waitGate(pg);
      await pg.evaluate(() => document.getElementById('lrfgOpenLiffBtn').click()); await sleep(800);
      E.u1 = st.liffHits[0] || '';
      const u1 = E.u1 ? new URL(E.u1) : null;
      ok(u1 && u1.searchParams.get('store_id') === STORE && u1.searchParams.get('product_ref') === ref && u1.searchParams.get('src') === 'restock' && u1.searchParams.get('m') === 'takeout' && u1.searchParams.get('d') === d && u1.searchParams.get('rt') === 'abcdefghijklmnop12' && !u1.searchParams.has('line_gate_return'),
        'N9a [BR] 補貨通知連結在外部開啟：LIFF 網址保留經驗證的通知定位參數（product_ref／src／m／d／rt），不帶登入返回標記', 'N', E.u1);
      // 另一店別、另一 LIFF ID（模組層）：各自產生自己的 LIFF 網址；店別不被目前網址覆蓋
      await sleep(4500);
      await pg.evaluate(() => { LineMemberGate.requireFriendOnEntryNoLogin('store_x9', { store_id: 'store_x9', liff_id: '1999999999-OtherStore', gate_enabled: true, gate_mode: 'friend_entry_required' }, {}, null); });
      await sleep(1500);
      await pg.evaluate(() => { const b = document.getElementById('lrfgOpenLiffBtn'); if (b) b.click(); }); await sleep(800);
      E.u2 = st.liffHits[1] || '';
      const u2 = E.u2 ? new URL(E.u2) : null;
      ok(u2 && u2.pathname === '/1999999999-OtherStore' && u2.searchParams.get('store_id') === 'store_x9', 'N9b [BR] 兩店：各自使用自己的 LIFF ID 與 store_id（不寫死、不沿用目前網址的店別）', 'N', E.u2);
      // 惡意通知參數：product_ref 格式不符 → 不轉傳
      const r2 = await newCtx({ ua: UA.ios, liff: { inClient: false }, liffMode: 'nocontent', tag: 'N9c' });
      await r2.pg.goto(`${base}/line-order.html?store_id=${STORE}&product_ref=${encodeURIComponent('../../evil')}&src=restock&m=x&d=bad`); await waitGate(r2.pg);
      await r2.pg.evaluate(() => document.getElementById('lrfgOpenLiffBtn').click()); await sleep(800);
      E.u3 = r2.st.liffHits[0] || '';
      const u3 = E.u3 ? new URL(E.u3) : null;
      ok(u3 && u3.searchParams.get('store_id') === STORE && !u3.searchParams.has('product_ref') && !u3.searchParams.has('m') && !u3.searchParams.has('d'), 'N9c [BR] 格式不符的通知參數不轉傳', 'N', E.u3);
      await r2.ctx.close(); await ctx.close();
    });

    await step('N13', 'N', async (E) => {
      // 開啟嘗試紀錄的生命週期：有效 → 顯示「尚未完成」；過期／別店／別階段 → 不顯示且被清除（不形成永久狀態）
      setCtrl({ friends: {} });
      const { ctx, pg, st } = await newCtx({ ua: UA.ios, liff: { inClient: false }, liffMode: 'nocontent', tag: 'N13' });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}`); await waitGate(pg);
      const put = (o) => pg.evaluate((v) => sessionStorage.setItem('line_required_gate_ext_attempt', JSON.stringify(v)), o);
      const keyNow = () => pg.evaluate(() => sessionStorage.getItem('line_required_gate_ext_attempt'));
      const now = await pg.evaluate(() => Date.now());
      const probe = async (o) => { await put(o); await pg.reload(); await waitGate(pg); await sleep(900); const g = await gateState(pg); return { status: g && g.status, key: await keyNow() }; };
      E.valid = await probe({ v: 1, store_id: STORE, mode: 'entry', kind: 'open', at: now - 60000 });
      E.expired = await probe({ v: 1, store_id: STORE, mode: 'entry', kind: 'open', at: now - 16 * 60000 });
      E.otherStore = await probe({ v: 1, store_id: 'store_999', mode: 'entry', kind: 'open', at: now - 60000 });
      E.otherMode = await probe({ v: 1, store_id: STORE, mode: 'checkout', kind: 'open', at: now - 60000 });
      E.hits = st.liffHits.length; E.cnt = await counts(pg);
      ok(/尚未/.test(E.valid.status || '') && !E.expired.status && !E.expired.key && !E.otherStore.status && !E.otherStore.key && !E.otherMode.status && !E.otherMode.key && E.hits === 0 && (E.cnt.login || 0) === 0,
        'N13 [BR][ST] 開啟嘗試紀錄：15 分鐘內同店同階段才顯示「尚未完成」；過期、換店、換階段即清除；任何情況都不自動導向／登入', 'N', JSON.stringify(E));
      await ctx.close();
    });

    await step('N14', 'N', async (E) => {
      // 320×568 螢幕以 150% 頁面縮放（Safari「aA」放大字體＝CSS 視窗約 214×379）、公告同時顯示：Modal 可捲動，所有操作都點得到
      setCtrl({ friends: {} });
      await adm('PUT', '/api/settings', { shop_announcement: '【公告】今日 14:00 後僅接受預訂，感謝您的耐心等候。'.repeat(3) });
      const { ctx, pg } = await newCtx({ ua: UA.ios, liff: { inClient: false }, liffMode: 'nocontent', viewport: { width: 214, height: 379 }, tag: 'N14' });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}`); await waitGate(pg); await sleep(800);
      await pg.evaluate(() => { const d = document.getElementById('lrfgHelp'); if (d) d.open = true; }); await shot(pg, 'n14_narrow_zoom.png');
      await sleep(400);
      E.r = await pg.evaluate(() => {
        const ids = ['lrfgOpenLiffBtn', 'lrfgLoginBtn', 'lrfgCopyBtn'];
        const res = {};
        for (const id of ids) {
          const el = document.getElementById(id);
          if (!el) { res[id] = 'missing'; continue; }
          el.scrollIntoView({ block: 'center' });
          const b = el.getBoundingClientRect(); const x = b.left + b.width / 2, y = b.top + b.height / 2;
          const hit = document.elementFromPoint(x, y);
          res[id] = (hit === el || (hit && el.contains(hit))) && b.width > 0 && b.right <= window.innerWidth + 1 ? 'ok' : ('blocked:' + (hit && (hit.id || hit.tagName)));
        }
        const card = document.querySelector('#lineRequiredFriendGate [role="dialog"]');
        const cb = card ? card.getBoundingClientRect() : null;
        res.cardFits = !!(cb && cb.top >= -1 && cb.bottom <= window.innerHeight + 1);
        res.scrollable = !!(card && card.scrollHeight > card.clientHeight && getComputedStyle(card).overflowY !== 'visible');
        res.announce = !!(document.getElementById('announce') && document.getElementById('announce').style.display !== 'none');
        return res;
      });
      ok(E.r.lrfgOpenLiffBtn === 'ok' && E.r.lrfgLoginBtn === 'ok' && E.r.lrfgCopyBtn === 'ok' && E.r.cardFits && E.r.scrollable,
        'N14 [BR] 320px 寬螢幕放大 150%（CSS 214×379）＋店家公告：Gate 卡片在畫面內可捲動，「使用 LINE 開啟／登入繼續／複製連結」都點得到', 'N', JSON.stringify(E.r));
      await adm('PUT', '/api/settings', { shop_announcement: '' });
      await ctx.close();
    });

    await step('G12', 'G', async (E) => {
      // 晚到回應不得放行新 Gate：store_001 重新核對進行中（LINE 延遲），Gate 被另一店別取代 → 舊結果到達後新 Gate 仍在
      const nf = U(34); setCtrl({ friends: { [nf]: false } });
      const { ctx, pg } = await newCtx({ ua: UA.line, liff: { inClient: true, uid: nf, clientFriendFlag: false }, liffMode: 'android_ok', tag: 'G12' });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}`); await waitGate(pg); await sleep(1500);
      setCtrl({ friends: { [nf]: true }, delayMs: 2500 });
      await pg.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
      await sleep(900);
      await pg.evaluate(() => { window.__g12 = null; LineMemberGate.requireFriendOnEntryNoLogin('store_x12', { store_id: 'store_x12', liff_id: '1999999999-X12', gate_enabled: true, gate_mode: 'friend_entry_required' }, {}, null).then((r) => { window.__g12 = r; }); });
      await sleep(7000);
      E.g = await gateState(pg); E.res = await pg.evaluate(() => window.__g12);
      setCtrl({ friends: {} });
      ok(E.g && E.g.count === 1 && !E.res, 'G12 [BR][API] 等待中 Gate 被另一店別取代：舊店別晚到的「好友」結果不關閉新 Gate、不放行', 'G', JSON.stringify({ g: E.g && { add: E.g.add, open: E.g.open }, res: E.res }));
      await ctx.close();
    });

    await step('G1', 'G', async (E) => {
      setCtrl({ friends: {} });
      const { ctx, pg, st } = await newCtx({ ua: UA.line, liff: { inClient: true, uid: U(2) }, liffMode: 'android_ok', tag: 'G1' });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}`);
      E.passed = await waitNoGateStable(pg, 3000, 15000); E.cnt = await counts(pg);
      ok(E.passed && (E.cnt.login || 0) === 0 && st.liffHits.length === 0, 'G1 [BR][API] LINE App（LIFF 瀏覽器）已登入好友：不出現 Gate、不要求再登入、不導向', 'G', JSON.stringify({ passed: E.passed, cnt: E.cnt }));
      await ctx.close();
    });

    await step('G2', 'G', async (E) => {
      const nf = U(33); setCtrl({ friends: { [nf]: false } });
      const { ctx, pg, st } = await newCtx({ ua: UA.line, liff: { inClient: true, uid: nf, clientFriendFlag: false }, liffMode: 'android_ok', tag: 'G2' });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}`); await waitGate(pg); await sleep(1500);
      E.g = await gateState(pg); E.cnt = await counts(pg);
      ok(E.g && E.g.add && !E.g.open && (E.cnt.login || 0) === 0 && st.liffHits.length === 0, 'G2 [BR][API] LINE App 內非好友：維持原「加入官方 LINE」Gate（不出現外部瀏覽器畫面）', 'G', JSON.stringify(E.g));
      await ctx.close();
    });

    await step('G3', 'G', async (E) => {
      setCtrl({ friends: {} });
      const { ctx, pg } = await newCtx({ ua: UA.iosFb, liff: { inClient: false, loginOutcome: 'none' }, liffMode: 'ios_fail', tag: 'G3' });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}`); await waitGate(pg); await sleep(1000);
      E.g = await gateState(pg); E.cnt = await counts(pg);
      ok(E.g && E.g.open && !E.g.loginVisible && (E.cnt.login || 0) === 0, 'G3 [BR] Facebook／Instagram 內建瀏覽器：保留既有保護，不提供／不呼叫 liff.login()', 'G', JSON.stringify(E.g));
      await ctx.close();
    });

    await step('G4', 'G', async (E) => {
      setCtrl({ friends: {} });
      const { ctx, pg, st } = await newCtx({ ua: UA.ios, liff: { inClient: false, sdkInitFail: true, initDelay: 1500 }, liffMode: 'ios_fail', tag: 'G4' });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}`); await waitGate(pg, 20000); await sleep(1000);
      E.g = await gateState(pg); E.cnt = await counts(pg);
      ok(E.g && E.g.open && E.g.count === 1 && (E.cnt.login || 0) === 0 && st.liffHits.length === 0, 'G4 [BR] LIFF SDK 初始化較慢且失敗：仍顯示可操作的 Gate（不無限 loading、不誤放行、不自動導向）', 'G', JSON.stringify({ g: E.g, cnt: E.cnt }));
      await ctx.close();
    });

    await step('G5', 'G', async (E) => {
      setCtrl({ friends: {} });
      const { ctx, pg, st } = await newCtx({ ua: UA.android, liff: { inClient: false }, liffMode: 'android_ok', tag: 'G5' });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}`); await waitGate(pg);
      const nav = pg.waitForEvent('load', { timeout: 15000 });
      await pg.click('#lrfgOpenLiffBtn'); await nav; await sleep(500);
      E.hits = st.liffHits.slice(); E.lineApp = await pg.evaluate(() => !!document.getElementById('r544lineapp'));
      const u = E.hits[0] ? new URL(E.hits[0]) : null;
      ok(E.hits.length === 1 && u && u.origin === 'https://liff.line.me' && u.pathname === '/' + LIFF && E.lineApp, 'G5 [BR] Android 外部：點「使用 LINE 開啟」由使用者點擊直接導向 https://liff.line.me/{目前店別 LIFF ID}（App Link 成功時交給 LINE）', 'G', JSON.stringify(E.hits));
      await ctx.close();
    });

    await step('G6', 'G', async (E) => {
      // R54.4 更新：原斷言「/api/line-shipping 不提供 line_shipping_liff_id，宅配頁使用 line_member_liff_id」是 R1 的缺口本身。
      // 本輪起宅配頁使用店家設定的冷藏宅配專用 LIFF（SHIP_LIFF）；其餘斷言（開啟 LINE、不自動登入、帶 store_id）不變。
      setCtrl({ friends: {} });
      const { ctx, pg, st } = await newCtx({ ua: UA.ios, liff: { inClient: false }, liffMode: 'nocontent', tag: 'G6' });
      await pg.goto(`${base}/line-shipping.html?store_id=${STORE}`); await waitGate(pg, 20000); await sleep(1500);
      E.g = await gateState(pg);
      await pg.evaluate(() => { const b = document.getElementById('lrfgOpenLiffBtn'); if (b) b.click(); }); await sleep(1500);
      E.hit = st.liffHits[0] || ''; E.cnt = await counts(pg);
      ok(E.g && E.g.open && E.g.count === 1 && new RegExp('^https://liff\\.line\\.me/' + SHIP_LIFF + '($|[?/])').test(E.hit) && (E.cnt.login || 0) === 0,
        'G6 [BR] 冷藏宅配頁共用 Gate：外部瀏覽器顯示 LINE 開啟、導向店家「冷藏宅配」LIFF，不自動登入（R54.4 更新：原為一般點餐 LIFF）', 'G', JSON.stringify({ g: E.g && { open: E.g.open, login: E.g.loginVisible }, hit: E.hit }));
      Object.assign(SHIP, { shipStore: E.hit ? new URL(E.hit).searchParams.get('store_id') : null, shipLoginWhenEndpointMismatch: !!(E.g && E.g.loginVisible), shipHelp: !!(E.g && E.g.copy) });
      await ctx.close();
      // 端點涵蓋宅配頁時（例如店家 LIFF Endpoint 設在網站根目錄）→ 提供登入備援
      const r2 = await newCtx({ ua: UA.ios, liff: { inClient: false, endpointPrefix: `${base}/` }, liffMode: 'nocontent', tag: 'G6b' });
      await r2.pg.goto(`${base}/line-shipping.html?store_id=${STORE}`); await waitGate(r2.pg, 20000); await sleep(1500);
      const g2 = await gateState(r2.pg); SHIP.shipLoginWhenEndpointCovers = !!(g2 && g2.loginVisible);
      await r2.ctx.close();
    });
    await step('N10', 'N', async (E) => {
      const v = SHIP; Object.assign(E, v);
      ok(v.shipStore === STORE && v.shipHelp && !v.shipLoginWhenEndpointMismatch && v.shipLoginWhenEndpointCovers,
        'N10 [BR] 冷藏宅配頁：LIFF 網址帶 store_id；登入返回網址不在 LIFF Endpoint 之下時不提供（會被 LINE 拒絕的）登入，改提供其他方式；在 Endpoint 之下時提供登入備援', 'N', JSON.stringify(v));
    });

    // ═════════════ B. 結帳前要求加入官方 LINE（friend_checkout_required）═════════════
    await setMode('friend_checkout_required');
    await step('G7', 'G', async (E) => {
      setCtrl({ friends: {} });
      const { ctx, pg } = await newCtx({ ua: UA.ios, liff: { inClient: false, loginOutcome: 'none' }, liffMode: 'ios_fail', tag: 'G7' });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}`); await pg.evaluate(seedCartJs({ 701: 2 })); await pg.reload(); await sleep(3500);
      E.entryGate = await gateState(pg); E.cart0 = await cartQty(pg);
      await pg.evaluate(() => { window.__r544res = null; LineMemberGate.requireFriendBeforeCheckoutNoLogin(LINE_STORE_ID, _lineMemberGateConfig, _gateIds(), null).then((r) => { window.__r544res = r; }); });
      await waitGate(pg); await sleep(500); E.g = await gateState(pg);
      await pg.click('#lrfgCancelBtn'); await sleep(500);
      E.res = await pg.evaluate(() => window.__r544res); E.cart1 = await cartQty(pg); E.after = await gateState(pg);
      ok(!E.entryGate && E.g && E.g.open && E.g.cancel && E.res && E.res.ok === false && E.res.reason === 'cancelled' && !E.after && JSON.stringify(E.cart1) === JSON.stringify({ 701: 2 }),
        'G7 [BR][ST] 結帳前驗證（外部瀏覽器）：進站不擋；結帳時顯示 Gate，「返回購物車」= cancelled（不是通過），購物車不變', 'G', JSON.stringify({ entry: !!E.entryGate, res: E.res, cart: E.cart1 }));
      await ctx.close();
    });

    await step('N11', 'N', async (E) => {
      setCtrl({ friends: {} });
      const { ctx, pg } = await newCtx({ ua: UA.ios, liff: { inClient: false, loginOutcome: 'success', loginUid: U(3) }, liffMode: 'ios_fail', tag: 'N11' });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}`); await pg.evaluate(seedCartJs({ 701: 2, 702: 5 })); await pg.reload(); await sleep(3500);
      E.cart0 = await cartQty(pg);
      await pg.evaluate(() => { LineMemberGate.requireFriendBeforeCheckoutNoLogin(LINE_STORE_ID, _lineMemberGateConfig, _gateIds(), null); });
      await waitGate(pg); await sleep(500); E.g = await gateState(pg); await shot(pg, 'n11_checkout_external.png');
      if (!E.g || !E.g.login) { ok(false, 'N11a [BR][API][ST] 結帳階段外部登入備援：登入返回後購物車原樣保留，再按結帳即通過好友驗證', 'N', '沒有登入備援按鈕：' + JSON.stringify(E.g)); await ctx.close(); return; }
      const nav = pg.waitForEvent('load', { timeout: 15000 });
      await pg.click('#lrfgLoginBtn'); await nav; await sleep(4000);
      E.cart1 = await cartQty(pg); E.sess = await sessionOf(pg); E.g1 = await gateState(pg);
      E.res = await pg.evaluate(() => new Promise((res) => { LineMemberGate.requireFriendBeforeCheckoutNoLogin(LINE_STORE_ID, _lineMemberGateConfig, _gateIds(), null).then(res); setTimeout(() => res({ timeout: true }), 10000); }));
      E.g2 = await gateState(pg);
      ok(E.g.cartNote && JSON.stringify(E.cart0) === JSON.stringify({ 701: 2, 702: 5 }) && JSON.stringify(E.cart1) === JSON.stringify(E.cart0) && E.sess && E.sess.member_session && !E.g1 && E.res && E.res.ok === true && !E.g2,
        'N11a [BR][API][ST] 結帳階段外部登入備援：提示購物車保留方式；登入返回後購物車原樣保留、不自動進結帳，再按結帳即通過後端好友驗證', 'N', JSON.stringify({ note: E.g.cartNote, cart0: E.cart0, cart1: E.cart1, res: E.res }));
      await ctx.close();
    });

    // ═════════════ C. LIFF ID 缺漏／Gate 關閉 ═════════════
    await setMode('friend_entry_required', { line_member_liff_id: '', line_shipping_liff_id: '' });
    await step('G8', 'G', async (E) => {
      const { ctx, pg, st } = await newCtx({ ua: UA.ios, liff: { inClient: false }, liffMode: 'ios_fail', tag: 'G8' });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}`); await waitGate(pg); await sleep(800);
      E.g = await gateState(pg);
      ok(E.g && !E.g.open && /聯絡店家/.test(E.g.text) && st.liffHits.length === 0, 'G8 [BR] 店家缺 LIFF ID：顯示可理解的錯誤與聯絡店家，不導向空網址', 'G', JSON.stringify(E.g));
      await ctx.close();
    });
    await setMode('friend_entry_required', { line_member_liff_id: LIFF, line_shipping_liff_id: SHIP_LIFF, line_member_gate_enabled: '0' });
    await step('G9', 'G', async (E) => {
      const { ctx, pg, st } = await newCtx({ ua: UA.ios, liff: { inClient: false }, liffMode: 'ios_fail', tag: 'G9' });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}`); await sleep(5000);
      E.g = await gateState(pg); E.cnt = await counts(pg);
      ok(!E.g && st.liffHits.length === 0 && (E.cnt.login || 0) === 0, 'G9 [BR] Gate 關閉：外部瀏覽器不顯示任何 Gate、不登入、不導向', 'G', JSON.stringify({ g: E.g, cnt: E.cnt }));
      await ctx.close();
    });
    await setMode('friend_entry', { line_member_gate_enabled: '1' });
    await step('G10', 'G', async (E) => {
      const { ctx, pg, st } = await newCtx({ ua: UA.ios, liff: { inClient: false }, liffMode: 'ios_fail', tag: 'G10' });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}`); await sleep(5000);
      E.g = await gateState(pg); E.cnt = await counts(pg);
      ok(!E.g && st.liffHits.length === 0 && (E.cnt.login || 0) === 0, 'G10 [BR] 柔性引導模式（friend_entry）：不出現強制 Gate、不登入、不導向', 'G', JSON.stringify({ g: E.g }));
      await ctx.close();
    });

    await step('G11', 'G', async (E) => {
      E.errs = errs.slice(0, 8); E.real = C.mf.real();
      ok(errs.length === 0 && E.real === 0, 'G11 [BR] 全程沒有頁面 JavaScript 錯誤；真實 LINE 呼叫 0', 'G', JSON.stringify(E));
    });
  } finally {
    try { await browser.close(); } catch (e) {}
    try { await C.s.stop(); } catch (e) {}
  }
  return finish(C);
})().catch((e) => { console.error(e); process.exit(2); });

function finish() {
  const s = H.summary();
  const byCls = { N: { pass: 0, fail: 0 }, G: { pass: 0, fail: 0 } };
  for (const r of s.results) { const m = /\[(N|G)\]/.exec(r.name); if (m) byCls[m[1]][r.ok ? 'pass' : 'fail']++; }
  const out = { script: path.basename(__filename), root: H.ROOT, pass: s.passCount, fail: s.failCount, by_class: byCls, results: s.results, cases: META, evidence: EVID, not_run: NOT_RUN };
  if (process.env.R544IOS_RESULT_FILE) fs.writeFileSync(process.env.R544IOS_RESULT_FILE, JSON.stringify(out, null, 1));
  console.log(`\n結果：${s.passCount} 通過／${s.failCount} 失敗（N ${byCls.N.pass}/${byCls.N.fail}，G ${byCls.G.pass}/${byCls.G.fail}）`);
  process.exit(s.failCount ? 1 : 0);
}
