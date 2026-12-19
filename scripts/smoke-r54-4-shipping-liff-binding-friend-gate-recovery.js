#!/usr/bin/env node
// scripts/smoke-r54-4-shipping-liff-binding-friend-gate-recovery.js
// R54.4｜冷藏宅配專用 LIFF 接線、好友驗證復原與快閃影響查核 —— 定稿驗收（同一份檔案先跑未修改 R1，再跑修正版）。
// 分類：N＝本輪新行為（R1 預期失敗）；G＝既有保護（兩版都必須通過）。R1 沒有的功能在 R1 上如實記為失敗，不計通過。
// 層級：[BR] 本機 Chrome（Playwright）實際載入正式 index.html／line-shipping.html／line-order.html／line-member-gate.js；
//       [API] 真正的本機伺服器路由（/api/settings、/api/line-shipping/shop、/api/line-member/*，隔離暫存資料庫，不攔截改寫）；
//       [ST] 讀瀏覽器保存內容；[UNIT] 直接呼叫正式 utils 模組（暫存資料庫）。
// 替身只在外部邊界：
//   - LIFF SDK（static.line-scdn.net 攔截）：isInClient／登入狀態／init 結果由測試設定；validLiffIds 模擬「LINE App 內只有
//     Endpoint 涵蓋本頁的 LIFF ID 能初始化」（初始化失敗是替身前提，不是從使用者手機擷取的實際 SDK 例外）。
//     記錄每次 init 使用的 LIFF ID，以及「初始化完成前」呼叫需初始化 API 的次數。
//   - https://liff.line.me/**、https://lin.ee/**：攔截記錄，不連外。
//   - 伺服器端 LINE 平台（r544-ios-line-auth-mock.js）：verify／friendship 依控制檔回應；真實 LINE 一律不連線、不發訊息。
// 本腳本不能證明 iPhone／Android 真機上的 LIFF 行為，那部分列在真機清單。
'use strict';
const fs = require('fs');
const path = require('path');
const LIB = path.join(__dirname, 'lib');
const C45 = require('./lib/c45-common');
const { H, STORE, U, sleep, LIFF } = C45;
let chromium = null; try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }

const CH = '2000000000';
const SHIP = '2000000000-ShipLiffR544'; // 同一 LINE Login Channel 下的冷藏宅配 LIFF（夾具與一般點餐 LIFF 同 Channel）
const SHIP2 = '2000000000-Ship2Store2';  // store_002 的宅配 LIFF
const STORE2 = 'store_002';
const ADD_FRIEND = 'https://lin.ee/r544shipfriend';
const META = {}; const EVID = {}; const NOT_APPLICABLE = [];
const ONLY = (process.env.R544S_ONLY || '').split(',').filter(Boolean);
const OUT_JSON = process.env.R544S_OUT || '';
const SHOT_DIR = process.env.R544S_SHOT_DIR || ''; // 選填：保存關鍵畫面截圖（不影響斷言）
async function shot(pg, name) { if (!SHOT_DIR) return; try { fs.mkdirSync(SHOT_DIR, { recursive: true }); await pg.screenshot({ path: path.join(SHOT_DIR, name) }); } catch (e) {} }
const ok = (c, name, cls, detail) => H.assert(!!c, `${name} [${cls}]`, detail);
async function step(name, cls, layer, fn) {
  if (ONLY.length && !ONLY.includes(name)) return;
  META[name] = { cls, layer }; const before = H.summary().failCount;
  try { await fn(EVID[name] = {}); } catch (e) { H.assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); }
  META[name].ok = H.summary().failCount === before;
}

const AUTH_DIR = H.tmpDir('r544s-auth');
const AUTH_CTRL = path.join(AUTH_DIR, 'ctrl.json');
const AUTH_LOG = path.join(AUTH_DIR, 'calls.jsonl');
fs.writeFileSync(AUTH_CTRL, JSON.stringify({ friends: {} })); fs.writeFileSync(AUTH_LOG, '');
const DB_FRIENDS = {}; for (let i = 1; i <= 30; i++) DB_FRIENDS[U(i)] = true;
const setCtrl = (o) => fs.writeFileSync(AUTH_CTRL, JSON.stringify(Object.assign({}, o, { friends: Object.assign({}, DB_FRIENDS, (o && o.friends) || {}) })));
const authCalls = () => fs.readFileSync(AUTH_LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const NONFRIEND = 'Uc45' + '9'.repeat(28); // 不在暫存資料庫、LINE 替身回報非好友

const envFor = () => ({
  __nodeArgs: ['-r', path.join(LIB, 'c4-test-clock.js'), '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), '-r', path.join(LIB, 'r544-ios-line-auth-mock.js')],
  R544IOS_AUTH_CTRL: AUTH_CTRL, R544IOS_AUTH_LOG: AUTH_LOG,
});
const UA = {
  ios: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  line: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/14.20.0 LIFF',
  lineAndroid: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 Line/14.20.0',
};

// LIFF SDK 替身。設定：window.__R544S 合併 localStorage.__r544scfg（測試中途可改，跨整頁重載保留）。
const FAKE_SDK = `(function(){
  var base=window.__R544S||{}; var over={}; try{ over=JSON.parse(localStorage.getItem('__r544scfg')||'{}'); }catch(e){}
  var cfg=Object.assign({}, base, over); var CH=cfg.channel||'${CH}'; var inited=false;
  function cnt(k){ try{ var o=JSON.parse(localStorage.getItem('__r544scnt')||'{}'); o[k]=(o[k]||0)+1; localStorage.setItem('__r544scnt',JSON.stringify(o)); }catch(e){} }
  function pre(k){ cnt('call_'+k); if(!inited) cnt('preinit_'+k); }
  function uid(){ if(cfg.inClient) return cfg.uid||''; try{ return localStorage.getItem('__r544s_uid')||''; }catch(e){ return ''; } }
  window.liff={
    init:function(c){
      var id=(c&&c.liffId)||''; cnt('init'); try{ var a=JSON.parse(localStorage.getItem('__r544sids')||'[]'); a.push(id); localStorage.setItem('__r544sids',JSON.stringify(a)); }catch(e){}
      window.__r544sLiffId=id;
      var plan=(cfg.initPlan||{})[id]||{}; var delay=plan.delay!=null?plan.delay:(cfg.initDelay||0);
      var fail=plan.fail!=null?plan.fail:(!!cfg.sdkInitFail || (Array.isArray(cfg.validLiffIds) && cfg.validLiffIds.indexOf(id)<0));
      if(fail){ cnt('init_fail'); return new Promise(function(_,rej){ setTimeout(function(){ rej(new Error('LIFF init failed (test: endpoint/ID mismatch)')); }, delay); }); }
      var u=new URL(location.href);
      if(u.searchParams.has('liffClientId') && u.searchParams.has('code')){
        var out=u.searchParams.get('r544cb'); var key='__r544scode_'+u.searchParams.get('code'); var used=false;
        try{ used=!!localStorage.getItem(key); localStorage.setItem(key,'1'); }catch(e){}
        if(out==='cancel' || used){ cnt('init_cb_reject'); return Promise.reject(new Error('authorization failed (test)')); }
        if(out==='ok'){ try{ localStorage.setItem('__r544s_uid', u.searchParams.get('r544uid')||''); }catch(e){} cnt('init_cb_ok'); }
      }
      return new Promise(function(res){ setTimeout(function(){ inited=true; cnt('init_resolved'); res(); }, delay); });
    },
    ready:Promise.resolve(),
    isInClient:function(){ return !!cfg.inClient; },
    isLoggedIn:function(){ pre('isLoggedIn'); return !!uid(); },
    getIDToken:function(){ pre('getIDToken'); var x=uid(); return x?('r54ios~'+CH+'~'+x):null; },
    getAccessToken:function(){ pre('getAccessToken'); var x=uid(); return x?('r54ios~'+CH+'~'+x):null; },
    getProfile:async function(){ pre('getProfile'); return { userId:uid(), displayName:'Fake' }; },
    getFriendship:async function(){ pre('getFriendship'); if(!inited) throw Object.assign(new Error('not initialized (test)'),{code:'INIT_FAILED'}); if(cfg.noFriendScope) throw Object.assign(new Error('scope (test)'),{code:'FORBIDDEN'}); return { friendFlag: !!cfg.clientFriendFlag }; },
    login:function(o){
      pre('login'); var r=(o&&o.redirectUri)||location.href;
      try{ localStorage.setItem('__r544s_login_redirect', r); localStorage.setItem('__r544s_login_liff', window.__r544sLiffId||''); }catch(e){}
      var oc=cfg.loginOutcome||'none'; if(oc==='none') return;
      var t=new URL(r); t.searchParams.set('code','C'+Date.now()+Math.random().toString(36).slice(2,6)); t.searchParams.set('state','S1');
      t.searchParams.set('liffClientId',CH); t.searchParams.set('liffRedirectUri',r); t.searchParams.set('r544cb', oc==='success'?'ok':'cancel');
      if(oc==='success') t.searchParams.set('r544uid', cfg.loginUid||'');
      setTimeout(function(){ location.assign(t.toString()); },30);
    },
    logout:function(){ try{ localStorage.removeItem('__r544s_uid'); }catch(e){} },
    openWindow:function(o){ pre('openWindow'); try{ localStorage.setItem('__r544s_openwin', (o&&o.url)||''); }catch(e){} },
    getOS:function(){ return 'ios'; }, getLanguage:function(){ return 'zh-TW'; },
    getContext:function(){ return {}; }, isApiAvailable:function(){ return true; },
    permanentLink:{ createUrlBy:function(url){ pre('createUrlBy'); var ep=cfg.endpointPrefix||''; if(!ep) return Promise.reject(Object.assign(new Error('no endpoint (test)'),{code:'INIT_FAILED'}));
      var a=new URL(url), b=new URL(ep); if(a.origin===b.origin && a.pathname.indexOf(b.pathname)===0){ return Promise.resolve('https://liff.line.me/x'); }
      return Promise.reject(Object.assign(new Error('url does not start with endpoint (test)'),{code:'INVALID_ARGUMENT'})); } }
  };
})();`;

const SHIP_CART_KEY = 'line_shipping_cart_' + STORE;
const seedShipCartJs = (cartMap, extra) => `(function(){ try{ localStorage.setItem(${JSON.stringify(SHIP_CART_KEY)}, JSON.stringify(Object.assign({version:1,store_id:${JSON.stringify(STORE)},cart:${JSON.stringify(cartMap)},order_mode:'shipping',customer:{name:'宅配測試甲',phone:'0912000222'},payment_method:'',order_note:'冷藏請放門口',arrival_type:'asap',arrival_date:'',postal_code:'320',city:'桃園市',district:'中壢區',address:'中正路1號',address_note:'3樓',cart_created_at:Date.now(),cart_updated_at:Date.now()}, ${JSON.stringify(extra || {})}))); }catch(e){} })()`;

(async () => {
  console.log('══════════ R54.4 冷藏宅配 LIFF 接線／好友驗證復原 定稿驗收 ══════════');
  console.log('受測程式：' + H.ROOT);
  if (!chromium) { ok(false, 'R0 [BR] 瀏覽器測試工具不可用', 'G'); return finish(); }
  const C = await C45.boot('r544s', {
    members: 30,
    settings: { line_member_gate_enabled: '1', line_member_gate_mode: 'friend_entry_required', line_member_require_friend: '1',
      line_member_login_channel_id: CH, shipping_enabled: '1', line_add_friend_url: ADD_FRIEND, line_channel_secret: 'test-secret-r544s',
      // 一般點餐登入返回網址（通用設定）指向一般點餐：宅配登入返回不得被它拉回一般點餐
      line_member_return_url: 'http://127.0.0.1/line-order.html?store_id=' + STORE },
    seed: (db) => {
      db.run("UPDATE products SET shipping_enabled=1 WHERE store_id=? AND id IN (701,702)", [STORE]);
      const set2 = (k, v) => db.run('INSERT OR REPLACE INTO settings (store_id,key,value) VALUES (?,?,?)', [STORE2, k, v]);
      // 夾具：store_002 授權 LINE 點餐（與 store_001 相同功能），用於跨店隔離案例
      const lic = db.exec("SELECT plan, features FROM licenses WHERE store_id='store_001'");
      const feats = lic[0] && lic[0].values[0] ? lic[0].values[0][1] : JSON.stringify({ line_order: true, orders: true, products: true });
      db.run('INSERT OR REPLACE INTO licenses (store_id, active, plan, features) VALUES (?,1,?,?)', [STORE2, 'pro', feats]);
      set2('shipping_enabled', '1'); set2('line_member_liff_id', '2000000000-Store2Order'); set2('line_member_login_channel_id', CH);
      set2('line_member_gate_enabled', '1'); set2('line_member_gate_mode', 'friend_entry_required'); set2('line_add_friend_url', ADD_FRIEND);
    },
    env: envFor(),
  });
  const base = C.s.base;
  const adm = (m, p, b, tok) => H.api(C.s.base, tok || C.tok, m, p, b);
  const tok2 = await H.login(base, STORE2, 'pw002');
  const dbSetting = async (store, key) => { const r = await adm('GET', '/api/settings', undefined, store === STORE2 ? tok2 : C.tok); return r.json && r.json.data ? r.json.data[key] : undefined; };
  const putRaw = async (store, obj) => adm('PUT', '/api/settings', obj, store === STORE2 ? tok2 : C.tok);
  // 直接寫資料庫（停機改檔再啟動）——用於「資料庫已有某值」的前提，不經過本輪後台驗證
  async function dbSet(pairs) {
    await C.s.stop(); const db = await H.openDbFile(C.dbf);
    for (const [st, k, v] of pairs) { if (v === null) db.run('DELETE FROM settings WHERE store_id=? AND key=?', [st, k]); else db.run('INSERT OR REPLACE INTO settings (store_id,key,value) VALUES (?,?,?)', [st, k, v]); }
    H.saveDbFile(db, C.dbf); db.close(); await C.restart();
  }
  const shopApi = async (store) => { const r = await fetch(`${base}/api/line-shipping/shop?store_id=${store}`); const j = await r.json().catch(() => null); return j && j.data ? j.data.settings : null; };

  const browser = await chromium.launch(C45.launchOpts());
  const errs = [];
  async function newCtx(o) {
    const st = { liffHits: [], linHits: [] };
    const ctx = await browser.newContext({ userAgent: o.ua || UA.line, viewport: o.viewport || { width: 390, height: 780 }, deviceScaleFactor: 1, hasTouch: true, isMobile: true });
    await ctx.addInitScript(`window.__R544S=${JSON.stringify(Object.assign({ endpointPrefix: `${base}/line-shipping.html` }, o.liff || {}))};`);
    await ctx.route('**/*', (r) => { const u = r.request().url(); if (u.startsWith(base)) return r.continue(); return r.abort(); });
    await ctx.route('https://static.line-scdn.net/**', (r) => r.fulfill({ status: 200, contentType: 'application/javascript', body: FAKE_SDK }));
    await ctx.route('https://lin.ee/**', (r) => { st.linHits.push(r.request().url()); return r.fulfill({ status: 204 }); });
    await ctx.route('https://liff.line.me/**', (r) => { st.liffHits.push(r.request().url()); return r.fulfill({ status: 204 }); });
    const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errs.push((o.tag || '') + ': ' + String(e && e.message || e).slice(0, 200)));
    return { ctx, pg, st };
  }
  const gateState = (pg) => pg.evaluate(() => {
    const g = document.getElementById('lineRequiredFriendGate'); if (!g) return null;
    const q = (id) => document.getElementById(id); const vis = (el) => !!(el && el.offsetParent !== null);
    const ids = Array.from(g.querySelectorAll('button')).filter((b) => b.offsetParent !== null).map((b) => b.id || b.textContent.trim());
    return { count: document.querySelectorAll('#lineRequiredFriendGate').length, kind: g.getAttribute('data-gate-kind') || '', text: g.innerText, buttons: ids,
      status: ((q('lrfgStatus') || {}).innerText || '').trim(), add: vis(q('lrfgAddFriendBtn')), recheck: vis(q('lrfgRecheckBtn')), reconnect: vis(q('lrfgReconnectBtn')),
      reopen: vis(q('lrfgReopenLiffBtn')), open: vis(q('lrfgOpenLiffBtn')), login: vis(q('lrfgLoginBtn')), liffLogin: vis(q('lrfgLiffLoginBtn')),
      fallbackNote: vis(q('lrfgFallbackNote')), configError: vis(q('lrfgConfigError')), cartNote: vis(q('lrfgCartNote')) };
  });
  const counts = (pg) => pg.evaluate(() => { try { return JSON.parse(localStorage.getItem('__r544scnt') || '{}'); } catch (e) { return {}; } });
  const initIds = (pg) => pg.evaluate(() => { try { return JSON.parse(localStorage.getItem('__r544sids') || '[]'); } catch (e) { return []; } });
  const waitGate = (pg, ms) => pg.waitForSelector('#lineRequiredFriendGate', { timeout: ms || 20000 });
  const preinit = (c) => Object.keys(c).filter((k) => k.startsWith('preinit_') && k !== 'preinit_createUrlBy').reduce((a, k) => a + c[k], 0);
  async function waitInitSettled(pg, max) { const t0 = Date.now(); for (;;) { const c = await counts(pg).catch(() => ({})); if ((c.init_resolved || 0) + (c.init_fail || 0) > 0) return c; if (Date.now() - t0 > (max || 20000)) return c; await sleep(150); } }
  async function noGateStable(pg, ms, max) { const t0 = Date.now(); let since = null; for (;;) { const g = await pg.evaluate(() => !!document.getElementById('lineRequiredFriendGate')).catch(() => true); if (!g) { since = since || Date.now(); if (Date.now() - since >= ms) return true; } else since = null; if (Date.now() - t0 > (max || 15000)) return false; await sleep(150); } }
  const shipUrl = (q) => `${base}/line-shipping.html?store_id=${STORE}${q || ''}`;

  try {
    // ═════════════ A. 設定：正式後台儲存／回讀（[BR] index.html → 真實 PUT／GET /api/settings）═════════════
    await adm('PUT', '/api/settings', { line_channel_token: 'test-token-keep-r544s' });
    const before = (await adm('GET', '/api/settings')).json.data;
    const actx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await actx.addInitScript(([t]) => {
      if (!sessionStorage.getItem('__r544sadm')) { localStorage.setItem('pos_store_token', t); localStorage.setItem('pos_store_info', JSON.stringify({ store_id: 'store_001', store_name: '測試' })); sessionStorage.setItem('__r544sadm', '1'); }
      window.__toasts = [];
      const hook = () => { if (typeof window.showToast === 'function' && !window.showToast.__r544s) { const o = window.showToast; const w = function (m, ty) { window.__toasts.push([String(m), ty]); return o.apply(this, arguments); }; w.__r544s = true; window.showToast = w; } };
      document.addEventListener('DOMContentLoaded', () => { hook(); setInterval(hook, 200); });
    }, [C.tok]);
    const ap = await actx.newPage();
    const A = { reqs: [], errs: [], getHold: null, getFail: false };
    ap.on('pageerror', (e) => A.errs.push(e.message)); ap.on('dialog', (d) => d.accept());
    ap.on('request', (r) => { const u = r.url(); if (u.includes('/api/settings')) A.reqs.push({ t: Date.now(), m: r.method(), body: r.postData() || '' }); });
    await ap.route(/\/api\/settings$/, async (route) => {
      const req = route.request();
      if (req.method() !== 'GET') return route.continue().catch(() => {});
      if (A.getFail) return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ success: false, message: '測試用載入失敗' }) }).catch(() => {});
      if (A.getHold) { const ms = A.getHold; let resp; try { resp = await route.fetch(); } catch (e) { return route.abort().catch(() => {}); } await sleep(ms); return route.fulfill({ response: resp }).catch(() => {}); }
      return route.continue().catch(() => {});
    });
    const openLi = async () => { await ap.evaluate(() => { if (typeof showPage === 'function') showPage('settings'); }); await sleep(400); await ap.evaluate(() => switchSettingsTab('line_integration')); await sleep(1500); };
    await ap.goto(base + '/'); await ap.waitForFunction(() => typeof window.switchSettingsTab === 'function', null, { timeout: 20000 }); await sleep(800);

    await step('S1', 'N', '[BR][API]', async (E) => {
      await openLi();
      E.hasField = await ap.evaluate(() => !!document.getElementById('li-line_shipping_liff_id'));
      E.memberField = await ap.evaluate(() => (document.getElementById('li-line_member_liff_id') || {}).value || '');
      if (E.hasField) {
        await ap.fill('#li-line_shipping_liff_id', SHIP);
        await ap.evaluate(() => saveLineIntegrationSettings()); await sleep(1500);
        await ap.reload(); await ap.waitForFunction(() => typeof window.switchSettingsTab === 'function', null, { timeout: 20000 }); await sleep(600); await openLi();
        E.readBack = await ap.evaluate(() => (document.getElementById('li-line_shipping_liff_id') || {}).value || '');
        E.status = await ap.evaluate(() => (document.getElementById('liShippingLiffStatus') || {}).innerText || '');
        E.ep = await ap.evaluate(() => (document.getElementById('liShippingLiffEndpointHint') || {}).innerText || '');
      }
      const after = (await adm('GET', '/api/settings')).json.data;
      E.keep = { member: after.line_member_liff_id === before.line_member_liff_id, token: after.line_channel_token === before.line_channel_token,
        secretSet: !!after.line_channel_secret_set === !!before.line_channel_secret_set, channel: after.line_member_login_channel_id === CH,
        gate: after.line_member_gate_mode === before.line_member_gate_mode, addFriend: after.line_add_friend_url === before.line_add_friend_url };
      E.dbShip = after.line_shipping_liff_id;
      ok(E.hasField && E.readBack === SHIP && E.dbShip === SHIP && Object.values(E.keep).every(Boolean) && /line-shipping\.html\?store_id=store_001/.test(E.ep) && /專用/.test(E.status),
        'S1 [BR][API] 正式後台「LINE 整合中心 → LIFF」儲存冷藏宅配 LIFF ID，重新整理後正確回讀；一般點餐 LIFF、Token、Secret、Channel、Gate 等設定不變；顯示宅配 Endpoint', 'N', JSON.stringify(E));
    });

    await step('S2', 'N', '[BR][API]', async (E) => {
      E.hasField = await ap.evaluate(() => !!document.getElementById('li-line_shipping_liff_id'));
      const tries = [['url', 'https://liff.line.me/' + SHIP], ['format', 'abc'], ['channel', '2000000001-OtherChan1']];
      E.r = {};
      for (const [k, v] of tries) {
        if (!E.hasField) break;
        await ap.evaluate(() => { window.__toasts = []; });
        await ap.fill('#li-line_shipping_liff_id', v); await ap.evaluate(() => saveLineIntegrationSettings()); await sleep(1200);
        E.r[k] = { toast: await ap.evaluate(() => (window.__toasts || []).map((x) => x[0]).join(' | ')), db: await dbSetting(STORE, 'line_shipping_liff_id'), member: await dbSetting(STORE, 'line_member_liff_id') };
      }
      const api = await putRaw(STORE, { line_shipping_liff_id: '2000000001-OtherChan1' });
      E.api = { status: api.status, err: api.json && api.json.error };
      ok(E.hasField && Object.values(E.r).every((x) => x.db === SHIP && x.member === LIFF && /冷藏宅配 LIFF ID/.test(x.toast)) && E.api.status === 400 && E.api.err === 'INVALID_SHIPPING_LIFF_ID',
        'S2 [BR][API] 宅配 LIFF ID 有誤（貼整段網址／格式錯誤／不同 Login Channel）：明確顯示錯誤、400、不寫入任何設定，既有宅配與一般點餐 ID 不變', 'N', JSON.stringify(E));
      if (E.hasField) { await openLi(); }
    });

    await step('S3', 'N', '[BR][API]', async (E) => {
      // 載入失敗時不允許儲存（避免空白欄位清空一般點餐 LIFF ID）；換店後晚到的載入不寫入畫面、不可儲存
      A.getFail = true; await ap.evaluate(() => { window.__toasts = []; }); await openLi(); A.getFail = false;
      E.memberAfterFail = await ap.evaluate(() => (document.getElementById('li-line_member_liff_id') || {}).value);
      const t0 = Date.now(); await ap.evaluate(() => { const el = document.getElementById('li-line_member_liff_id'); if (el) el.value = ''; return saveLineIntegrationSettings(); }); await sleep(1200);
      E.putAfterFail = A.reqs.filter((r) => r.t >= t0 && r.m === 'PUT').length;
      E.memberDb1 = await dbSetting(STORE, 'line_member_liff_id');
      // 晚到：先發出 store_001 的載入（延遲 2.5 秒），期間切換到 store_002（同一後台頁）
      A.getHold = 2500; const p = ap.evaluate(() => { loadLineIntegrationCenter(); });
      await sleep(400);
      await ap.evaluate(() => { localStorage.setItem('pos_store_info', JSON.stringify({ store_id: 'store_002', store_name: '第二店' })); if (window.currentStore) window.currentStore.store_id = 'store_002'; const el = document.getElementById('li-line_shipping_liff_id'); if (el) el.value = 'STALE-MARK'; });
      await p; await sleep(3200); A.getHold = null;
      E.fieldAfterLate = await ap.evaluate(() => (document.getElementById('li-line_shipping_liff_id') || {}).value);
      const t1 = Date.now(); await ap.evaluate(() => saveLineIntegrationSettings()); await sleep(1200);
      E.putAfterSwitch = A.reqs.filter((r) => r.t >= t1 && r.m === 'PUT').length;
      E.s2ship = await dbSetting(STORE2, 'line_shipping_liff_id'); E.s1ship = await dbSetting(STORE, 'line_shipping_liff_id');
      await ap.evaluate(() => { localStorage.setItem('pos_store_info', JSON.stringify({ store_id: 'store_001', store_name: '測試' })); if (window.currentStore) window.currentStore.store_id = 'store_001'; });
      ok(E.putAfterFail === 0 && E.memberDb1 === LIFF && E.fieldAfterLate === 'STALE-MARK' && E.putAfterSwitch === 0 && !E.s2ship && E.s1ship === SHIP,
        'S3 [BR][API] 載入失敗不允許儲存（一般點餐 LIFF 不被清空）；換店後晚到的舊店回應不覆蓋畫面、不可儲存、兩店設定不互寫', 'N', JSON.stringify(E));
    });
    await actx.close();
    // 環境還原（不計入任何案例）：後台案例在 R1 上可能已改動資料（例如 S3 在 R1 會清空一般點餐 LIFF）。
    // 之後的案例一律以「資料庫已有不同的一般點餐與冷藏宅配 LIFF ID」為前提（與獨立查核 routing-probe 相同），
    // 直接寫資料庫，不經過本輪後台驗證。
    EVID.ENV = { memberBefore: await dbSetting(STORE, 'line_member_liff_id'), shipBefore: await dbSetting(STORE, 'line_shipping_liff_id') };
    await dbSet([[STORE, 'line_member_liff_id', LIFF], [STORE, 'line_shipping_liff_id', SHIP], [STORE2, 'line_shipping_liff_id', null]]);

    // ═════════════ B. 公開 API（真正 /api/line-shipping/shop，不攔截）═════════════
    await step('S4', 'N', '[API]', async (E) => {
      await putRaw(STORE2, { line_shipping_liff_id: SHIP2 });
      E.s1 = await shopApi(STORE); E.s2 = await shopApi(STORE2);
      E.pick = { s1: E.s1 && E.s1.line_shipping_liff_id, s1st: E.s1 && E.s1.line_shipping_liff_status, s1member: E.s1 && E.s1.line_member_liff_id, s2: E.s2 && E.s2.line_shipping_liff_id };
      E.noSecret = !JSON.stringify(E.s1 || {}).includes('test-secret-r544s') && !JSON.stringify(E.s1 || {}).includes('test-token-keep-r544s');
      ok(E.pick.s1 === SHIP && E.pick.s1st === 'configured' && E.pick.s1member === LIFF && E.pick.s2 === SHIP2 && E.noSecret,
        'S4 [API] 資料庫有宅配 ID 時，/api/line-shipping/shop 回傳該店自己的宅配 ID 與狀態；兩店不串值；不含 Secret／Token', 'N', JSON.stringify(E.pick));
    });
    await step('S5', 'N', '[API]', async (E) => {
      await dbSet([[STORE2, 'line_shipping_liff_id', 'https://liff.line.me/' + SHIP2]]);
      E.invalid = await shopApi(STORE2);
      await dbSet([[STORE2, 'line_shipping_liff_id', null]]);
      E.unset = await shopApi(STORE2);
      await dbSet([[STORE2, 'line_shipping_liff_id', SHIP2]]);
      ok(E.invalid && E.invalid.line_shipping_liff_status === 'invalid' && E.invalid.line_shipping_liff_id === '' && E.unset && E.unset.line_shipping_liff_status === 'not_set' && E.unset.line_shipping_liff_id === '',
        'S5 [API] 資料庫中的宅配 ID 不可用時回報 invalid（不回傳該值、不改回一般點餐 ID）；未設定回報 not_set', 'N', JSON.stringify({ inv: E.invalid && [E.invalid.line_shipping_liff_status, E.invalid.line_shipping_liff_id], unset: E.unset && [E.unset.line_shipping_liff_status, E.unset.line_shipping_liff_id] }));
    });

    // ═════════════ C. 初始化使用的 LIFF ID（LINE App 內，只有 Endpoint 涵蓋本頁的 ID 能初始化）═════════════
    await step('S6', 'N', '[BR][API]', async (E) => {
      setCtrl({});
      const { ctx, pg } = await newCtx({ liff: { inClient: true, uid: U(3), validLiffIds: [SHIP, LIFF] }, tag: 'S6' });
      await pg.goto(shipUrl()); await waitInitSettled(pg); E.passed = await noGateStable(pg, 2500, 15000);
      E.ids = await initIds(pg);
      await ctx.close();
      ok(E.ids.length >= 1 && E.ids.every((x) => x === SHIP) && E.passed, 'S6 [BR][API] 冷藏宅配頁以「冷藏宅配 LIFF ID」初始化（不是一般點餐 ID）；LINE App 內好友通過 Gate', 'N', JSON.stringify(E));
    });
    await step('S7', 'G', '[BR][API]', async (E) => {
      setCtrl({});
      const { ctx, pg } = await newCtx({ liff: { inClient: true, uid: U(4), validLiffIds: [SHIP, LIFF] }, tag: 'S7' });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}`); await waitInitSettled(pg); E.passed = await noGateStable(pg, 2500, 15000);
      E.ids = await initIds(pg);
      await ctx.close();
      ok(E.ids.length >= 1 && E.ids.every((x) => x === LIFF) && E.passed, 'S7 [BR][API] 一般點餐頁仍以一般點餐 LIFF ID 初始化，好友通過（同 Channel 下兩個 ID 的夾具一致）', 'G', JSON.stringify(E));
    });
    await step('S8', 'N', '[BR]', async (E) => {
      // 使用者錄影的情境：LINE App 內、宅配 Endpoint 只接受宅配 ID。R1 用一般點餐 ID 初始化 → 失敗 → 只剩加入好友。
      setCtrl({});
      const { ctx, pg } = await newCtx({ liff: { inClient: true, uid: U(5), validLiffIds: [SHIP] }, tag: 'S8' });
      await pg.goto(shipUrl()); await waitInitSettled(pg); E.passed = await noGateStable(pg, 2500, 15000);
      E.g = await gateState(pg); E.ids = await initIds(pg); E.cnt = await counts(pg); await shot(pg, 's8_line_inapp_shipping.png');
      await ctx.close();
      ok(E.passed && !E.g && (E.cnt.init_fail || 0) === 0, 'S8 [BR] 錄影情境重現：LINE App 內宅配 Endpoint 只接受宅配 ID——修正後初始化成功、好友不再卡在「無法確認好友狀態」', 'N', JSON.stringify({ ids: E.ids, g: E.g && { buttons: E.g.buttons, status: E.g.status } }));
    });

    // ═════════════ D. 初始化失敗可復原（isInClient=true 但 init reject）═════════════
    await step('S9', 'N', '[BR]', async (E) => {
      setCtrl({});
      const { ctx, pg, st } = await newCtx({ liff: { inClient: true, uid: U(6), sdkInitFail: true }, tag: 'S9' });
      await pg.goto(shipUrl()); await waitGate(pg); await sleep(1500);
      E.g = await gateState(pg); E.cnt = await counts(pg); await shot(pg, 's9_init_failed.png');
      E.preinit = preinit(E.cnt);
      E.onlyAdd = !!(E.g && E.g.add && !E.g.reconnect && !E.g.reopen && !E.g.recheck);
      // 前景事件重複觸發：不自動導向、不自動重新載入、不重複 Modal
      const navs = []; pg.on('framenavigated', (f) => { if (f === pg.mainFrame()) navs.push(f.url()); });
      await pg.evaluate(() => { for (let i = 0; i < 3; i++) { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); window.dispatchEvent(new Event('pageshow')); } });
      await sleep(3000);
      E.autoNav = navs.length; E.count = (await gateState(pg) || {}).count; E.liffHitsIdle = st.liffHits.length;
      ok(E.g && E.g.kind === 'liff_init_failed' && E.g.reconnect && E.g.reopen && !E.onlyAdd && E.preinit === 0 && E.autoNav === 0 && E.count === 1 && E.liffHitsIdle === 0 && /LINE 連線尚未完成/.test(E.g.text),
        'S9 [BR] isInClient=true 但 init 失敗：顯示「LINE 連線尚未完成」與重新連線／重新開啟 LINE 頁面（不只有加入好友）；初始化前不呼叫 isLoggedIn／getFriendship 等；前景事件不自動導向', 'N', JSON.stringify({ g: E.g && { kind: E.g.kind, buttons: E.g.buttons, status: E.g.status }, preinit: E.preinit, cnt: E.cnt, autoNav: E.autoNav }));
      // 重新開啟 LINE 頁面：使用者點擊才導向正確的宅配 LIFF（帶店別）
      if (E.g && E.g.reopen) {
        await pg.click('#lrfgReopenLiffBtn'); await sleep(1200);
        E.reopenHit = st.liffHits[0] || '';
      }
      const u = E.reopenHit ? new URL(E.reopenHit) : null;
      ok(u && u.pathname === '/' + SHIP && u.searchParams.get('store_id') === STORE && !u.searchParams.has('code') && !u.searchParams.has('id_token'),
        'S9b [BR] 「重新開啟 LINE 頁面」導向冷藏宅配 LIFF（帶 store_id，不帶 token／code）', 'N', E.reopenHit || 'none');
      await ctx.close();
    });
    await step('S10', 'N', '[BR][API]', async (E) => {
      // 重新連線：使用者點擊 → 乾淨網址重新載入；仍失敗時顯示次數與下一步；設定修好後重新連線即通過
      setCtrl({});
      const { ctx, pg } = await newCtx({ liff: { inClient: true, uid: U(7), sdkInitFail: true }, tag: 'S10' });
      await pg.goto(shipUrl('&code=OLDCODE&state=S0&liffClientId=' + CH)); await waitGate(pg); await sleep(1000);
      E.g0 = await gateState(pg);
      if (!E.g0 || !E.g0.reconnect) { ok(false, 'S10 [BR][API] 重新連線（使用者點擊）→ 乾淨網址重新載入；仍失敗顯示次數；修好後通過', 'N', '沒有重新連線按鈕：' + JSON.stringify(E.g0 && E.g0.buttons)); await ctx.close(); return; }
      let nav = pg.waitForEvent('load', { timeout: 15000 });
      await pg.click('#lrfgReconnectBtn'); await pg.click('#lrfgReconnectBtn').catch(() => {}); await nav; await waitGate(pg); await sleep(1200);
      E.url1 = pg.url(); E.g1 = await gateState(pg);
      E.loadsBefore = (await counts(pg)).init;
      await sleep(3000); E.loadsAfterIdle = (await counts(pg)).init; // 沒有自動重試
      await pg.evaluate(() => localStorage.setItem('__r544scfg', JSON.stringify({ sdkInitFail: false })));
      nav = pg.waitForEvent('load', { timeout: 15000 });
      await pg.click('#lrfgReconnectBtn'); await nav; await waitInitSettled(pg);
      E.passed = await noGateStable(pg, 2500, 15000);
      const x = new URL(E.url1);
      ok(!x.searchParams.has('code') && !x.searchParams.has('state') && x.searchParams.get('store_id') === STORE && x.pathname === '/line-shipping.html' && E.g1 && /重新連線/.test(E.g1.status) && E.loadsAfterIdle === E.loadsBefore && E.passed,
        'S10 [BR][API] 重新連線（使用者點擊、連按只導一次）→ 乾淨網址重新載入同一宅配店別；仍失敗時顯示下一步、不自動重試；設定修好後重新連線即通過', 'N', JSON.stringify({ url1: E.url1, s1: E.g1 && E.g1.status, idle: [E.loadsBefore, E.loadsAfterIdle], passed: E.passed }));
      await ctx.close();
    });

    // ═════════════ E. 好友狀態：已是好友／確定非好友／未知（可重試）／偽造本機值 ═════════════
    await step('S11', 'G', '[BR][API]', async (E) => {
      setCtrl({ friends: { [NONFRIEND]: false } });
      const { ctx, pg } = await newCtx({ liff: { inClient: true, uid: NONFRIEND, validLiffIds: [SHIP, LIFF] }, tag: 'S11' });
      await pg.goto(`${base}/line-order.html?store_id=${STORE}`); await waitGate(pg); await sleep(1500);
      E.g = await gateState(pg);
      await sleep(2000); E.still = !!(await gateState(pg));
      await ctx.close();
      ok(E.g && E.g.add && E.still, 'S11 [BR][API] 確定非好友：維持攔截並保留「加入官方 LINE」', 'G', JSON.stringify(E.g && { buttons: E.g.buttons, status: E.g.status }));
    });
    await step('S12', 'N', '[BR][API]', async (E) => {
      setCtrl({ friends: { [NONFRIEND]: false } });
      const { ctx, pg } = await newCtx({ liff: { inClient: true, uid: NONFRIEND, validLiffIds: [SHIP, LIFF] }, tag: 'S12' });
      await pg.goto(shipUrl()); await waitGate(pg); await sleep(1500);
      E.g = await gateState(pg);
      if (!E.g || !E.g.recheck) { ok(false, 'S12 [BR][API] 非好友 → 加入後按「重新確認好友狀態」即通過', 'N', '沒有重新確認按鈕：' + JSON.stringify(E.g && E.g.buttons)); await ctx.close(); return; }
      await pg.click('#lrfgAddFriendBtn'); await sleep(500);
      E.openWin = await pg.evaluate(() => localStorage.getItem('__r544s_openwin'));
      setCtrl({ friends: { [NONFRIEND]: true } });
      await pg.click('#lrfgRecheckBtn');
      E.passed = await noGateStable(pg, 2000, 15000);
      await ctx.close();
      ok(E.openWin === ADD_FRIEND && E.passed, 'S12 [BR][API] 宅配頁非好友：加入官方 LINE 開啟店家加好友網址；加入後按「重新確認好友狀態」由後端向 LINE 驗證後通過', 'N', JSON.stringify(E));
    });
    await step('S13', 'N', '[BR][API]', async (E) => {
      // LINE API 暫時失敗 → unknown：不放行、可手動重試；連按只送一次；恢復後重試通過
      setCtrl({ down: true });
      const { ctx, pg } = await newCtx({ liff: { inClient: true, uid: U(8), validLiffIds: [SHIP, LIFF], clientFriendFlag: false }, tag: 'S13' });
      await pg.goto(shipUrl()); await waitGate(pg); await sleep(1500);
      E.g = await gateState(pg); await shot(pg, 's13_unknown_recheck.png');
      if (!E.g || !E.g.recheck) { ok(false, 'S13 [BR][API] 未知狀態可手動重試，連按不重複，恢復後通過', 'N', JSON.stringify(E.g && { b: E.g.buttons, s: E.g.status })); await ctx.close(); return; }
      const n0 = authCalls().length;
      await pg.evaluate(() => { const b = document.getElementById('lrfgRecheckBtn'); b.click(); b.click(); b.click(); });
      await sleep(2500); E.callsDuring = authCalls().length - n0; E.still = await gateState(pg);
      setCtrl({});
      await pg.click('#lrfgRecheckBtn'); E.passed = await noGateStable(pg, 2000, 15000);
      await ctx.close();
      ok(/無法確認/.test(E.g.status) && /重新確認/.test(E.g.status) && E.still && E.callsDuring >= 1 && E.callsDuring <= 3 && E.passed,
        'S13 [BR][API] LINE／API 暫時失敗：顯示無法確認並可「重新確認好友狀態」；連按 3 次只進行一次核對；LINE 恢復後重試通過', 'N', JSON.stringify({ status: E.g.status, callsDuring: E.callsDuring, passed: E.passed }));
    });
    await step('S14', 'N', '[BR][API]', async (E) => {
      // 逾時：頁面已顯示非好友 Gate 後，LINE 回應延遲 20 秒 → 「重新確認」約 12 秒逾時、顯示無法確認，不無限等待、不放行，可再試
      const uid = 'Uc45' + '7'.repeat(28);
      setCtrl({ friends: { [uid]: false } });
      const { ctx, pg } = await newCtx({ liff: { inClient: true, uid, validLiffIds: [SHIP, LIFF] }, tag: 'S14' });
      await pg.goto(shipUrl()); await waitGate(pg); await sleep(1500);
      E.g0 = await gateState(pg);
      if (!E.g0 || !E.g0.recheck) { ok(false, 'S14 [BR][API] 好友查詢逾時：重新確認約 12 秒逾時並可再試', 'N', JSON.stringify(E.g0 && E.g0.buttons)); await ctx.close(); return; }
      setCtrl({ delayMs: 20000, friends: { [uid]: true } });
      const t0 = Date.now(); await pg.click('#lrfgRecheckBtn');
      let st = ''; for (;;) { const g = await gateState(pg); st = (g && g.status) || ''; if (!g || /無法確認/.test(st) || Date.now() - t0 > 18000) break; await sleep(250); }
      E.ms = Date.now() - t0; E.status = st; E.still = !!(await gateState(pg)); setCtrl({ friends: { [uid]: false } });
      await ctx.close();
      ok(E.still && /無法確認/.test(E.status) && E.ms < 16000, 'S14 [BR][API] 好友查詢逾時（LINE 延遲 20 秒）：「重新確認」約 12 秒內結束並顯示無法確認、不放行、可再試（不無限 loading）', 'N', JSON.stringify({ ms: E.ms, status: E.status }));
    });
    const forge = `(function(){ try{ if(sessionStorage.getItem('__r544sforged')) return; sessionStorage.setItem('__r544sforged','1'); localStorage.setItem('line_member_session_${STORE}', JSON.stringify({ member_session:'forged.session.value', is_friend:true, friend_status:'friend', line_user_id:'${U(1)}', saved_at:Date.now(), expires_at:Date.now()+86400000 })); localStorage.setItem('line_friend_status_${STORE}','friend'); }catch(e){} })()`;
    async function forgedRun(tag, ua, liff) {
      const { ctx, pg } = await newCtx({ ua, liff, tag });
      await ctx.addInitScript(forge);
      await pg.goto(shipUrl()); let g = null; try { await waitGate(pg, 20000); await sleep(1500); g = await gateState(pg); } catch (e) { g = null; }
      await ctx.close(); return g;
    }
    await step('S15', 'G', '[BR][ST]', async (E) => {
      setCtrl({});
      E.g = await forgedRun('S15', UA.ios, { inClient: false });
      ok(!!E.g, 'S15 [BR][ST] 外部瀏覽器偽造本機 member_session／friend 快取：不放行', 'G', JSON.stringify(E.g && E.g.buttons));
    });
    await step('S15b', 'N', '[BR][ST]', async (E) => {
      // LINE App 內：初始化失敗、或已初始化但後端拒絕該 session 且 LINE 回報非好友 → 偽造快取都不放行
      const uid = 'Uc45' + '6'.repeat(28);
      setCtrl({ friends: { [uid]: false } });
      E.initFail = await forgedRun('S15b1', UA.line, { inClient: true, uid: '', sdkInitFail: true });
      E.ready = await forgedRun('S15b2', UA.line, { inClient: true, uid, validLiffIds: [SHIP, LIFF], clientFriendFlag: false });
      ok(!!E.initFail && !!E.ready, 'S15b [BR][ST] LINE App 內偽造本機好友快取（初始化失敗／後端不認得該 session）：Required Gate 只接受後端或已初始化 LIFF 的好友結果，不放行', 'N', JSON.stringify({ initFail: E.initFail && E.initFail.buttons, ready: E.ready && E.ready.buttons }));
    });

    // ═════════════ F. 登入返回（外部瀏覽器、宅配 Endpoint 涵蓋本頁）═════════════
    await step('S16', 'G', '[BR][API][ST]', async (E) => {
      setCtrl({});
      const { ctx, pg } = await newCtx({ ua: UA.ios, liff: { inClient: false, loginOutcome: 'success', loginUid: U(11), endpointPrefix: `${base}/line-shipping.html` }, tag: 'S16' });
      await pg.goto(shipUrl()); await pg.evaluate(seedShipCartJs({ 701: 2, 702: 3 })); await pg.reload(); await waitGate(pg); await sleep(1800);
      E.g = await gateState(pg);
      if (!E.g || !E.g.login) { ok(false, 'S16 [BR][API][ST] 宅配外部登入返回宅配原店，商品／份數／收件資料保留', 'G', '沒有登入備援：' + JSON.stringify(E.g && E.g.buttons)); await ctx.close(); return; }
      const nav = pg.waitForEvent('load', { timeout: 15000 }); await pg.click('#lrfgLoginBtn'); await nav; await sleep(4500);
      E.redirect = await pg.evaluate(() => localStorage.getItem('__r544s_login_redirect'));
      E.loginLiff = await pg.evaluate(() => localStorage.getItem('__r544s_login_liff'));
      E.url = pg.url(); E.gAfter = await gateState(pg);
      E.cart = await pg.evaluate(() => { try { return Object.fromEntries(Object.entries(cart || {}).map(([k, v]) => [k, v.qty])); } catch (e) { return null; } });
      E.stored = await pg.evaluate((k) => { try { const d = JSON.parse(localStorage.getItem(k) || 'null'); return d && { cart: d.cart, name: d.customer && d.customer.name, phone: d.customer && d.customer.phone, address: d.address, note: d.order_note }; } catch (e) { return null; } }, SHIP_CART_KEY);
      const ru = new URL(E.redirect || 'http://x/'); const cu = new URL(E.url);
      EVID.S16.loginLiffForS17 = E.loginLiff;
      ok(ru.pathname === '/line-shipping.html' && ru.searchParams.get('store_id') === STORE && cu.pathname === '/line-shipping.html' && cu.searchParams.get('store_id') === STORE && !E.gAfter
        && JSON.stringify(E.cart) === JSON.stringify({ 701: 2, 702: 3 }) && E.stored && E.stored.name === '宅配測試甲' && E.stored.address === '中正路1號' && E.stored.note === '冷藏請放門口',
        'S16 [BR][API][ST] 宅配外部登入：返回宅配原店（不被通用 line_member_return_url 拉回一般點餐），商品、份數、收件資料保留，後端驗證好友後解鎖', 'G', JSON.stringify({ redirect: E.redirect, url: E.url, cart: E.cart, stored: E.stored }));
      await ctx.close();
    });
    await step('S17', 'N', '[BR]', async (E) => {
      E.loginLiff = (EVID.S16 || {}).loginLiffForS17 || null;
      ok(E.loginLiff === SHIP, 'S17 [BR] 宅配同瀏覽器登入使用冷藏宅配 LIFF（liff.login 時已初始化的 ID）', 'N', String(E.loginLiff));
    });
    await step('S18', 'G', '[BR][ST]', async (E) => {
      // 取消登入：返回後不清空購物車、不自動再登入（無重導循環）；再按一次才再次登入
      setCtrl({});
      const { ctx, pg } = await newCtx({ ua: UA.ios, liff: { inClient: false, loginOutcome: 'cancel', endpointPrefix: `${base}/line-shipping.html` }, tag: 'S18' });
      await pg.goto(shipUrl()); await pg.evaluate(seedShipCartJs({ 701: 1 })); await pg.reload(); await waitGate(pg); await sleep(1800);
      E.g = await gateState(pg);
      if (!E.g || !E.g.login) { ok(false, 'S18 [BR][ST] 取消登入後重試', 'G', JSON.stringify(E.g && E.g.buttons)); await ctx.close(); return; }
      const nav = pg.waitForEvent('load', { timeout: 15000 }); await pg.click('#lrfgLoginBtn'); await nav; await waitGate(pg); await sleep(4000);
      E.cnt1 = (await counts(pg)).call_login || 0; E.g1 = await gateState(pg);
      E.cart = await pg.evaluate(() => { try { return Object.fromEntries(Object.entries(cart || {}).map(([k, v]) => [k, v.qty])); } catch (e) { return null; } });
      await pg.evaluate(() => localStorage.setItem('__r544scfg', JSON.stringify({ loginOutcome: 'none' })));
      E.reloadBtn = !!(E.g1 && E.g1.buttons.includes('lrfgReloadBtn'));
      if (E.reloadBtn) { const n2 = pg.waitForEvent('load', { timeout: 15000 }); await pg.click('#lrfgReloadBtn'); await n2; } else { await pg.reload(); }
      await waitGate(pg); await sleep(1800); E.cleanUrl = !new URL(pg.url()).searchParams.has('code');
      await pg.click('#lrfgLoginBtn').catch(() => {}); await sleep(800);
      E.cnt2 = (await counts(pg)).call_login || 0;
      await ctx.close();
      ok(E.cnt1 === 1 && E.g1 && JSON.stringify(E.cart) === JSON.stringify({ 701: 1 }) && E.reloadBtn && E.cleanUrl && E.cnt2 === 2, 'S18 [BR][ST] 宅配登入取消返回：購物車保留、沒有自動再次登入（無循環）；按「重新載入」得到乾淨網址後，使用者再按一次才再次登入', 'G', JSON.stringify({ cnt1: E.cnt1, cart: E.cart, reloadBtn: E.reloadBtn, cleanUrl: E.cleanUrl, cnt2: E.cnt2, s1: E.g1 && E.g1.status }));
    });

    // ═════════════ G. 相容：未設定／格式錯誤／scope 不足／無 token ═════════════
    await step('S19', 'N', '[BR][API]', async (E) => {
      await dbSet([[STORE, 'line_shipping_liff_id', null]]);
      setCtrl({});
      const { ctx, pg } = await newCtx({ liff: { inClient: true, uid: U(12), validLiffIds: [SHIP] }, tag: 'S19' });
      await pg.goto(shipUrl()); await waitGate(pg); await sleep(1200);
      E.g = await gateState(pg); E.ids = await initIds(pg);
      await ctx.close();
      ok(E.ids[0] === LIFF && E.g && E.g.kind === 'liff_init_failed' && E.g.fallbackNote && E.g.reconnect,
        'S19 [BR][API] 未設定宅配 ID：相容回退一般點餐 LIFF；Endpoint 不涵蓋宅配頁而初始化失敗時，如實說明「沿用一般點餐設定、可能無法完成」並提供復原，不假成功', 'N', JSON.stringify({ ids: E.ids, g: E.g && { kind: E.g.kind, buttons: E.g.buttons } }));
    });
    await step('S20', 'N', '[BR][API]', async (E) => {
      await dbSet([[STORE, 'line_shipping_liff_id', 'https://liff.line.me/' + SHIP]]);
      setCtrl({});
      const { ctx, pg, st } = await newCtx({ liff: { inClient: true, uid: U(13), validLiffIds: [SHIP, LIFF] }, tag: 'S20' });
      await pg.goto(shipUrl()); await waitGate(pg); await sleep(1500);
      E.g = await gateState(pg); E.ids = await initIds(pg); E.hits = st.liffHits.length;
      await ctx.close();
      await dbSet([[STORE, 'line_shipping_liff_id', SHIP]]);
      ok(E.ids.length === 0 && E.g && E.g.configError && /聯絡店家/.test(E.g.text) && E.hits === 0,
        'S20 [BR][API] 宅配 ID 格式有誤：不初始化任何 LIFF（不暗中改用一般點餐 ID）、明確顯示「LINE 設定有誤，請聯絡店家」', 'N', JSON.stringify({ ids: E.ids, g: E.g && { text: E.g.text } }));
    });
    await step('S21', 'N', '[BR][API]', async (E) => {
      // scope 不足：getFriendship 被拒、後端 friendship API 失敗 → unknown（不放行、可重試）
      if (await dbSetting(STORE, 'line_shipping_liff_id') !== SHIP) await dbSet([[STORE, 'line_shipping_liff_id', SHIP]]);
      setCtrl({ friendDown: true });
      const { ctx, pg } = await newCtx({ liff: { inClient: true, uid: 'Uc45' + '8'.repeat(28), validLiffIds: [SHIP], noFriendScope: true }, tag: 'S21' });
      await pg.goto(shipUrl()); try { await waitGate(pg); } catch (e) { E.noGate = true; E.diag = await pg.evaluate(() => ({ init: LineMemberGate.getLiffInitInfo ? LineMemberGate.getLiffInitInfo(STORE_ID) : null, sess: localStorage.getItem('line_member_session_' + STORE_ID), cnt: localStorage.getItem('__r544scnt') })).catch(() => null); } await sleep(1500);
      E.g = await gateState(pg); setCtrl({});
      await ctx.close();
      ok(E.g && E.g.recheck && /無法確認/.test(E.g.status), 'S21 [BR][API] 好友查詢權限不足（scope／LINE API 拒絕）：如實顯示無法確認並可重試，不放行', 'N', JSON.stringify(E.g && { s: E.g.status, b: E.g.buttons }));
    });
    await step('S22', 'N', '[BR]', async (E) => {
      // 無 token：LINE App 內已初始化但未登入 → 提供使用者主動的 LINE 登入（同一宅配 LIFF），不自動登入
      setCtrl({});
      const { ctx, pg } = await newCtx({ liff: { inClient: true, uid: '', validLiffIds: [SHIP], loginOutcome: 'none' }, tag: 'S22' });
      await pg.goto(shipUrl()); await waitGate(pg); await sleep(2500);
      E.g = await gateState(pg); E.c0 = (await counts(pg)).call_login || 0;
      if (E.g && E.g.liffLogin) { await pg.click('#lrfgLiffLoginBtn'); await pg.click('#lrfgLiffLoginBtn').catch(() => {}); await sleep(800); }
      E.c1 = (await counts(pg)).call_login || 0; E.redirect = await pg.evaluate(() => localStorage.getItem('__r544s_login_redirect'));
      await ctx.close();
      ok(E.g && E.g.liffLogin && E.c0 === 0 && E.c1 === 1 && /\/line-shipping\.html\?store_id=store_001/.test(E.redirect || ''),
        'S22 [BR] 無 token（LINE 內未登入）：不自動登入；顯示「使用 LINE 登入以確認好友狀態」，點擊（連按）只呼叫一次 liff.login 並返回宅配原店', 'N', JSON.stringify(E));
    });

    // ═════════════ H. 店別與競爭 ═════════════
    await step('S23', 'N', '[BR]', async (E) => {
      setCtrl({});
      const { ctx, pg } = await newCtx({ liff: { inClient: true, uid: U(14), validLiffIds: [SHIP, LIFF], initPlan: { '2000000000-SlowFail01': { delay: 1500, fail: true } } }, tag: 'S23' });
      await pg.goto(shipUrl()); await waitInitSettled(pg); await noGateStable(pg, 1500, 15000);
      E.r = await pg.evaluate(async (ship) => {
        const p1 = LineMemberGate.initLineMemberGate({ store_id: 'store_q', liff_id: '2000000000-SlowFail01' }, {}, null, { skipLoginCallback: true });
        const p2 = LineMemberGate.initLineMemberGate({ store_id: 'store_q', liff_id: ship }, {}, null, { skipLoginCallback: true });
        await Promise.allSettled([p1, p2]);
        return { avail: LineMemberGate.isLiffAvailable('store_q'), info: typeof LineMemberGate.getLiffInitInfo === 'function' ? LineMemberGate.getLiffInitInfo('store_q') : null };
      }, SHIP);
      await ctx.close();
      ok(E.r.avail === true && E.r.info && E.r.info.liff_id === SHIP && E.r.info.ready === true, 'S23 [BR] 較舊的 LIFF 初始化晚到失敗：不覆蓋較新的初始化結果（仍可用、記錄的是較新的 ID）', 'N', JSON.stringify(E.r));
    });
    await step('S24', 'N', '[BR][API]', async (E) => {
      setCtrl({});
      const { ctx, pg } = await newCtx({ liff: { inClient: true, uid: U(15), validLiffIds: [SHIP2] }, tag: 'S24' });
      await pg.goto(`${base}/line-shipping.html?store_id=${STORE2}`); await waitInitSettled(pg); await sleep(2500);
      E.ids = await initIds(pg); E.g = await gateState(pg);
      await ctx.close();
      ok(E.ids.length >= 1 && E.ids.every((x) => x === SHIP2), 'S24 [BR][API] 換店：store_002 的宅配頁以 store_002 自己的宅配 LIFF 初始化，不套用 store_001 的 ID', 'N', JSON.stringify(E));
    });

    // ═════════════ I. 快閃（一般場次不新增 Gate；找回連結的 LIFF 決策不落到宅配）═════════════
    await step('S25', 'G', '[BR]', async (E) => {
      setCtrl({ friends: { [NONFRIEND]: false } });
      const { ctx, pg } = await newCtx({ liff: { inClient: true, uid: NONFRIEND, validLiffIds: [SHIP, LIFF] }, tag: 'S25' });
      await pg.goto(`${base}/popup-order?session=PUBSESS001`); await sleep(5000);
      E.gate = !!(await gateState(pg)); E.ids = await initIds(pg);
      E.entry = await pg.evaluate(() => { try { return popupEntryContextResult && { type: popupEntryContextResult.popupEntryType, code: popupEntryContextResult.popupEntryCode }; } catch (e) { return null; } });
      E.path = new URL(pg.url()).pathname;
      await ctx.close();
      ok(!E.gate && E.entry && E.entry.type === 'session' && E.entry.code === 'PUBSESS001' && !E.ids.includes(SHIP) && E.path === '/popup-order',
        'S25 [BR] 一般快閃場次：即使進站要求好友且為非好友，仍走快閃分流、不出現好友 Gate、不以宅配 LIFF 初始化、停在原場次', 'G', JSON.stringify(E));
    });
    await step('S26', 'G', '[UNIT]', async (E) => {
      const D = require(path.join(H.ROOT, 'utils', 'cartRecoveryDelivery.js'));
      const mk = (vals) => ({ get: (sql, p) => { const k = p[1]; return Object.prototype.hasOwnProperty.call(vals, k) ? { value: vals[k] } : undefined; } });
      const db1 = mk({ line_member_liff_id: LIFF, line_shipping_liff_id: SHIP, line_popup_liff_id: '2000000000-PopupLiff1' });
      const db2 = mk({ line_member_liff_id: LIFF, line_shipping_liff_id: SHIP });
      E.popup = D.buildRecoveryUrl(db1, STORE, { token: 'T', pageType: 'popup_order', popupSessionPublicCode: 'PUBSESS001' }).url;
      E.popupNoId = D.buildRecoveryUrl(db2, STORE, { token: 'T', pageType: 'popup_order', popupSessionPublicCode: 'PUBSESS001' }).url;
      E.order = D.buildRecoveryUrl(db1, STORE, { token: 'T', pageType: 'line_order' }).url;
      E.ship = D.buildRecoveryUrl(db1, STORE, { token: 'T', pageType: 'line_shipping' }).url;
      ok(/liff\.line\.me\/2000000000-PopupLiff1\?/.test(E.popup) && /popup_session=PUBSESS001/.test(E.popup) && new RegExp('liff\\.line\\.me/' + LIFF + '\\?').test(E.popupNoId)
        && new RegExp('liff\\.line\\.me/' + LIFF + '\\?').test(E.order) && new RegExp('liff\\.line\\.me/' + SHIP + '\\?').test(E.ship),
        'S26 [UNIT] 購物車找回連結：快閃用快閃 LIFF（未設定沿用一般點餐，帶原場次），一般點餐用一般點餐 LIFF，宅配用宅配 LIFF——快閃不落到宅配', 'G', JSON.stringify(E));
    });
    await step('S27', 'N', '[UNIT]', async (E) => {
      const D = require(path.join(H.ROOT, 'utils', 'cartRecoveryDelivery.js'));
      const mk = (vals) => ({ get: (sql, p) => { const k = p[1]; return Object.prototype.hasOwnProperty.call(vals, k) ? { value: vals[k] } : undefined; } });
      E.invalid = D.buildRecoveryUrl(mk({ line_member_liff_id: LIFF, line_shipping_liff_id: 'https://liff.line.me/' + SHIP }), STORE, { token: 'T', pageType: 'line_shipping' });
      E.unset = D.buildRecoveryUrl(mk({ line_member_liff_id: LIFF }), STORE, { token: 'T', pageType: 'line_shipping' });
      ok(E.invalid && E.invalid.ok === false && E.invalid.reason === 'missing_liff_id' && E.unset.ok && new RegExp(LIFF).test(E.unset.url),
        'S27 [UNIT] 宅配找回連結與前台同一規則：宅配 ID 有誤時不暗中改用一般點餐 LIFF（missing_liff_id）；未設定時相容回退', 'N', JSON.stringify(E));
    });

    // ═════════════ J. R1 保護（宅配進站購物車提醒）＋全程錯誤 ═════════════
    await step('S28', 'G', '[BR][ST]', async (E) => {
      const { ctx, pg } = await newCtx({ ua: UA.ios, liff: { inClient: false, endpointPrefix: `${base}/line-order.html` }, tag: 'S28' });
      await pg.goto(shipUrl()); await pg.evaluate(seedShipCartJs({ 701: 2 })); await pg.reload(); await waitGate(pg); await sleep(1500);
      E.g = await gateState(pg); E.cnt = await counts(pg);
      await ctx.close();
      ok(E.g && E.g.open && E.g.cartNote && (E.cnt.call_login || 0) === 0, 'S28 [BR][ST] R1 保護：宅配外部瀏覽器進站 Gate 已有購物車時顯示「切到 LINE 不會帶過去」提醒，不自動登入', 'G', JSON.stringify(E.g && { buttons: E.g.buttons, cartNote: E.g.cartNote }));
    });
    await step('S29', 'G', '[BR]', async (E) => {
      E.errs = errs.slice(0, 8);
      const attempts = fs.readFileSync(C.mf.push, 'utf8').split('\n').filter(Boolean);
      E.blockedReadOnly = attempts.filter((u) => /\/v2\/bot\/info$/.test(u)).length; // 後台 LINE 整合中心健康檢查（唯讀，已被網路替身攔下，未連線）
      E.messageAttempts = attempts.filter((u) => !/\/v2\/bot\/info$/.test(u));
      ok(errs.length === 0 && E.messageAttempts.length === 0, 'S29 [BR] 全程沒有頁面 JavaScript 錯誤；沒有任何 LINE 訊息／推播呼叫（後台唯讀健康檢查亦被替身攔下、未連外）', 'G', JSON.stringify(E));
    });
  } finally {
    try { await browser.close(); } catch (e) {}
    try { await C.s.stop(); } catch (e) {}
  }
  finish();
})().catch((e) => { console.error(e); H.assert(false, '腳本例外', String(e && e.stack || e)); finish(); });

function finish() {
  const s = H.summary();
  const by = { N: { pass: 0, fail: 0 }, G: { pass: 0, fail: 0 } };
  Object.entries(META).forEach(([, m]) => { if (m.ok) by[m.cls].pass++; else by[m.cls].fail++; });
  console.log(`\n結果：${s.passCount} 通過／${s.failCount} 失敗（案例 N ${by.N.pass}/${by.N.fail}，G ${by.G.pass}/${by.G.fail}）`);
  if (OUT_JSON) {
    try { fs.writeFileSync(OUT_JSON, JSON.stringify({ root: H.ROOT, summary: { assertions_pass: s.passCount, assertions_fail: s.failCount, cases: by }, cases: META, evidence: EVID, not_applicable: NOT_APPLICABLE }, null, 2)); } catch (e) {}
  }
  process.exit(s.failCount ? 1 : 0);
}
