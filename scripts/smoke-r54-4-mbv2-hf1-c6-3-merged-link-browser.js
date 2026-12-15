#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-3-merged-link-browser.js
// R54.4／MBV2-HF1-C6.3「合併通知連結與顧客操作」—— 瀏覽器驗收（同一份定稿腳本先跑基準 R2，再跑候選 C6.3）
// 分類：N＝本輪新功能（R2 尚未實作）；G＝既有保護（兩版都必須通過）。
// 測試層級：[BR] 本機 Chrome（Playwright）實際操作正式 line-order.html；[DB] 讀測試資料庫；[ST] 讀瀏覽器保存的購物車；[DG] 頁面非敏感診斷。
// 合併通知由正式流程產生（後台開啟合併／自動通知 → 恢復販售 → 60 秒窗口 → 模擬 LINE 受理），連結取自實際送出的訊息文字。
// 替身只在外部邊界：LINE SDK（一次導向／登入回呼形式，沿用前輪 SDK2 規則）、模擬 LINE、可控時鐘（伺服器 c63 控制檔、瀏覽器同位移）。
// 不替換 _initRestockDeepLink、分流、去重、清單、購物車、一起加入等受測函式。未做真機 LINE 驗收。
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const RealDate = Date;
const LIB = path.join(__dirname, 'lib');
const CLOCK_FILE = path.join(fs.mkdtempSync(path.join(require('os').tmpdir(), 'c63b-clock-')), 'clock.json');
const TP = (h, m) => { const now = RealDate.now(); const tp = new Date(now + 8 * 3600e3); const cur = tp.getUTCHours() * 3600e3 + tp.getUTCMinutes() * 60e3 + tp.getUTCSeconds() * 1e3 + tp.getUTCMilliseconds(); return h * 3600e3 + m * 60e3 - cur; };
let OFF = TP(11, 0);
fs.writeFileSync(CLOCK_FILE, JSON.stringify({ off: OFF }));
process.env.C63_CLOCK_FILE = CLOCK_FILE; process.env.C4_CLOCK_OFFSET_MS = String(OFF);
require('./lib/c63-step-clock');
const C45 = require('./lib/c45-common');
const { H, STORE, U, sleep } = C45;
let chromium = null; try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }
const CLOCK = path.join(LIB, 'c63-step-clock.js');
const MSPATH = path.join(H.ROOT, 'utils', 'lineMemberSession.js');
const SHOT_DIR = process.env.C63B_SHOT_DIR || H.tmpDir('c63b-shots'); fs.mkdirSync(SHOT_DIR, { recursive: true });
const ONLY = (process.env.C63B_ONLY || '').split(',').filter(Boolean);
const META = {}; const EVID = {};
const ok = (c, name, cls, detail) => H.assert(!!c, `${name} [${cls}]`, detail);
async function step(name, cls, fn) {
  if (ONLY.length && !ONLY.includes(name)) return;
  META[name] = { cls }; const before = H.summary().failCount;
  try { await fn(EVID[name] = {}); } catch (e) { H.assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); }
  META[name].ok = H.summary().failCount === before;
}
const advance = (ms) => { OFF += ms; fs.writeFileSync(CLOCK_FILE, JSON.stringify({ off: OFF })); process.env.C4_CLOCK_OFFSET_MS = String(OFF); };
const SESS = new Map();
const S = (u) => { if (!SESS.has(u)) SESS.set(u, execFileSync(process.execPath, ['-r', CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString()); return SESS.get(u); };

const SDK2 = `(function(){
  function log(k){ try{ var o=JSON.parse(sessionStorage.getItem('__r590liff')||'{}'); o[k]=(o[k]||0)+1; sessionStorage.setItem('__r590liff',JSON.stringify(o)); }catch(e){} }
  var cfg=window.__R593_LIFF||{};
  window.liff={
    init:function(c){
      log('init');
      var u=new URL(location.href); var st=u.searchParams.get('liff.state');
      var cb=u.searchParams.has('code')||u.searchParams.has('liffClientId');
      if(st!==null && !((cfg.mode==='cb_no_redirect') && cb)){
        log('redirect');
        u.searchParams.delete('liff.state'); u.hash='';
        var qi=st.indexOf('?'); if(qi>=0){ new URLSearchParams(st.slice(qi+1).split('#')[0]).forEach(function(v,k){ if(!u.searchParams.has(k)) u.searchParams.append(k,v); }); }
        var target=u.toString();
        return new Promise(function(res){ setTimeout(function(){ res(); setTimeout(function(){ location.replace(target); },40); }, 0); });
      }
      return new Promise(function(res){ setTimeout(function(){ log('init_resolved'); res(); }, 0); });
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

const PA = 931, PB = 932, PS = 933; // 豬腰、豬心（合併）；單品通知用
const PRODUCTS = [[911, '一般品', 0, 'available', { quota: 100, price: 10 }], [PA, '麻油豬腰', 1, 'paused', { quota: 100, price: 120 }], [PB, '古法豬心', 2, 'paused', { quota: 100, price: 150 }], [PS, '單品鳳爪', 3, 'available', { quota: 100, price: 45 }]];
const seed = (db) => { db.run("INSERT OR REPLACE INTO settings (store_id,key,value) VALUES ('store_001','line_payment_linepay_enabled','0')"); db.run("UPDATE products SET line_preorder_enabled=1, line_preorder_daily=2000 WHERE store_id='store_001' AND id BETWEEN 911 AND 933"); };
const envFor = () => ({ __nodeArgs: ['-r', CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js')], C63_CLOCK_FILE: CLOCK_FILE, C4_CLOCK_OFFSET_MS: '0',
  RESTOCK_MERGE_POLL_MAX_MS: '150', RESTOCK_NOTIFY_SEND_INTERVAL_MS: '0' });

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.3 合併通知連結 瀏覽器驗收 ══════════');
  console.log('受測程式：' + H.ROOT);
  const C = await C45.boot('c63b', { products: PRODUCTS, members: 40, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout' }, seed, env: envFor() });
  const dbq = async (sql, params) => { for (let i = 0; ; i++) { let db = null; try { if (fs.statSync(C.dbf).size < 4096) throw new Error('db file short'); db = await H.openDbFile(C.dbf); if (!H.q(db, "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'")[0].n) throw new Error('db file empty'); return H.q(db, sql, params); } catch (e) { if (i > 10) throw e; await sleep(250); } finally { try { if (db) db.close(); } catch {} } } }; // 讀檔重試：檔案過短／空資料庫也重試
  const adm = (m, p, b) => H.api(C.s.base, C.tok, m, p, b);
  const pub = (m, p, b) => C45.pub(C.s.base, m, p, b);
  const reg = async (u, pid, qty) => { const r = await pub('POST', '/api/product-demand/register', { member_session: S(u), product_id: pid, desired_qty: qty, fulfillment_pref: 'takeout', notify_consent: true, consent_mode: 'opt_in', consent_text_version: 'restock-notify-c4-v1' }); if (!r.json || !r.json.success) throw new Error('reg ' + r.text.slice(0, 200)); };
  const M = {}; for (let i = 1; i <= 20; i++) M[i] = U(i); // 夾具會員 U(1)～U(40)
  // ── 前置：正式流程產生合併通知（每位會員一則，含豬腰＋豬心）──
  const LINKS = {};
  await adm('PATCH', '/api/product-demand-admin/restock/auto', { enabled: true });
  const mres = await adm('PATCH', '/api/product-demand-admin/restock/auto/merge', { enabled: true });
  for (const pid of [PA, PB]) await adm('PATCH', `/api/product-demand-admin/restock/auto/products/${pid}`, { enabled: true });
  for (let i = 1; i <= 16; i++) { await reg(M[i], PA, 3); await reg(M[i], PB, 2); }
  await reg(M[17], PA, 2); // 轉傳測試的另一位會員（自己也登記豬腰）
  await adm('PATCH', `/api/products/${PA}/line-status`, { sale_status: 'available' });
  await adm('PATCH', `/api/products/${PB}/line-status`, { sale_status: 'available' });
  await sleep(1500); advance(61000);
  const t0 = RealDate.now();
  for (;;) {
    const calls = C.mf.calls();
    for (let i = 1; i <= 16; i++) { const c = calls.find((x) => x.uid === M[i] && /查看我的登記商品：/.test(x.text || '')); if (c) LINKS[i] = /查看我的登記商品：(\S+)/.exec(c.text)[1]; }
    if (Object.keys(LINKS).length >= 16 || RealDate.now() - t0 > 20000) break;
    await sleep(200);
  }
  C.tok = await H.login(C.s.base, STORE, 'pw001');
  // 單品通知（既有連結格式）：手動預覽＋確認 → 取得連結
  await reg(M[18], PS, 2);
  const D0 = C45.twDate(0);
  const pv = await adm('POST', '/api/product-demand-admin/restock/preview', { product_id: PS, fulfillment_mode: 'takeout', supply_date: D0 });
  if (pv.json && pv.json.data && pv.json.data.batch_uuid) await adm('POST', `/api/product-demand-admin/restock/batches/${pv.json.data.batch_uuid}/confirm`, {});
  await sleep(1500);
  const single = (C.mf.calls().find((x) => x.uid === M[18]) || {}).text || '';
  const SINGLE = (/查看商品並訂購：(\S+)/.exec(single) || [])[1] || '';
  EVID.setup = { merge_patch: mres.status, links: Object.keys(LINKS).length, single: !!SINGLE };
  if (process.env.C63B_DEBUG) { console.log('DEBUG calls', C.mf.calls().length, JSON.stringify(await dbq('SELECT status, reason, detail_json FROM restock_auto_events')).slice(0, 1500)); console.log(C.s.getLog().split('\n').filter((l) => /restock|merge|Error|error/.test(l)).slice(-30).join('\n')); }
  console.log('前置：合併開關 PATCH ' + mres.status + '；合併通知連結 ' + Object.keys(LINKS).length + ' 則；單品連結 ' + (SINGLE ? '有' : '無'));
  // 連結 → 本機測試伺服器（保留查詢參數；LIFF 網址只是外框）
  const qsOf = (link) => { try { return new URL(link).search; } catch { return ''; } };
  const FORMS = {
    outer: (link) => `${C.s.base}/line-order.html${qsOf(link)}`,
    outer_cb: (link, n) => `${C.s.base}/line-order.html${qsOf(link)}&code=OCB${n}x${RealDate.now()}&state=ost${n}abcdef&liffClientId=2000000000&liffRedirectUri=x`,
    primary: (link) => `${C.s.base}/line-order.html?liff.state=${encodeURIComponent(qsOf(link))}`,
    state_cb: (link, n) => `${C.s.base}/line-order.html?store_id=${STORE}&code=SCB${n}x${RealDate.now()}&state=sst${n}abcdef&liffClientId=2000000000&liffRedirectUri=x&liff.state=${encodeURIComponent(qsOf(link))}`,
  };
  const groupOf = async (u) => (await dbq("SELECT name FROM sqlite_master WHERE type='table' AND name='restock_merge_groups'")).length ? (await dbq('SELECT * FROM restock_merge_groups WHERE line_user_id=? ORDER BY id DESC LIMIT 1', [u]))[0] : null;
  const opensOf = async (u) => { const g = await groupOf(u); return g ? dbq('SELECT * FROM restock_merge_opens WHERE group_uuid=? ORDER BY id', [g.group_uuid]) : []; };
  const regSnap = async (u) => dbq('SELECT product_id, desired_qty, status FROM product_demand_requests WHERE store_id=? AND line_user_id=? ORDER BY id', [STORE, u]);

  if (!chromium) { ok(false, 'BR0 瀏覽器工具不可用', 'G'); }
  else {
    const browser = await chromium.launch(C45.launchOpts());
    const errs = []; const blocked = [];
    const SKEY = 'line_member_session_' + STORE, CKEY = 'line_order_cart_' + STORE;
    const sessVal = (u) => JSON.stringify({ member_session: S(u), display_name: '測試會員', is_friend: true, expires_at: RealDate.now() + OFF + 6 * 3600e3 });
    const cartVal = (map) => JSON.stringify({ version: 1, store_id: STORE, cart: map, order_mode: 'takeout', pickup_date: '', pickup_time: '', cart_created_at: RealDate.now() + OFF, cart_updated_at: RealDate.now() + OFF });
    const shot = async (page, name) => { try { await page.screenshot({ path: path.join(SHOT_DIR, name) }); } catch (e) {} };
    const until = async (fn, ms = 8000) => { const t = RealDate.now(); for (;;) { let v = null; try { v = await fn(); } catch (e) { v = null; } if (v) return v; if (RealDate.now() - t > ms) return null; await sleep(150); } };
    async function openPage(opts = {}) {
      const context = opts.context || await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      if (!opts.context) {
        await context.addInitScript((off) => { const RD = Date; class Dd extends RD { constructor(...a) { if (a.length === 0) super(RD.now() + off); else super(...a); } static now() { return RD.now() + off; } } window.Date = Dd; }, OFF);
        await context.addInitScript(([skey, sess, ckey, cartv, liff]) => { window.__R593_LIFF = liff || {}; try { if (!localStorage.getItem('__c63seed')) { localStorage.setItem('__c63seed', '1'); if (sess) localStorage.setItem(skey, sess); if (cartv) localStorage.setItem(ckey, cartv); } } catch (e) {} }, [SKEY, opts.u ? sessVal(opts.u) : '', CKEY, opts.cart || '', opts.liff || { mode: 'cb_no_redirect' }]);
      }
      const page = await context.newPage();
      const st = { events: [], apis: [] };
      await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => { blocked.push(route.request().url().slice(0, 80)); return route.abort(); });
      await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: SDK2 }));
      page.on('pageerror', (e) => errs.push((opts.tag || 'page') + ':' + e.message));
      page.on('dialog', (dl) => dl.accept());
      page.on('request', (r) => { const u = r.url(); if (/\/api\//.test(u)) st.apis.push(r.method() + ' ' + u.replace(/^https?:\/\/[^/]+/, '').split('?')[0]);
        if (/\/api\/analytics\/events/.test(u) && r.method() === 'POST') { try { const b = JSON.parse(r.postData() || '{}'); st.events.push({ name: b.event_name, pid: Number(b.product_id), restock: !!(b.metadata && b.metadata.__restock) || !!b.__restock || /__restock/.test(r.postData() || '') }); } catch (e) {} } });
      return { context, page, st };
    }
    const ready = async (A) => A.page.waitForFunction(() => typeof openCartSheet === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {});
    const go = async (A, url) => { await A.page.goto(url, { waitUntil: 'domcontentloaded' }); await ready(A); };
    const ui = (A) => A.page.evaluate(() => {
      const ov = document.getElementById('demandOverlay'); const shown = !!(ov && ov.classList.contains('show'));
      const s = (typeof _demandSheetState !== 'undefined' && _demandSheetState) || null;
      const cs = document.getElementById('cartSheet');
      const t = (id) => ((document.getElementById(id) || {}).innerText || '').replace(/\s+/g, ' ').trim();
      return { list: shown && !!(s && s.view === 'list'), restock: !!(s && s.restock), group: !!(s && s.restock && s.restock.group),
        rows: shown ? Array.from(document.querySelectorAll('#dmList .dm-list-item')).map((r) => Number(r.dataset.pid)) : [],
        pins: Array.from(document.querySelectorAll('#dmList .dm-restock-pin')).map((r) => Number(r.dataset.pid)),
        cartSt: Object.fromEntries(Array.from(document.querySelectorAll('.dm-restock-cart')).map((e) => [e.dataset.pid, e.innerText.trim()])),
        loading: !!document.getElementById('dmListLoading'), login: !!document.getElementById('dmLoginBtn'), note: t('dmRestockNote'),
        cart: !!(cs && cs.classList.contains('show')), stage: (typeof cartUIStage !== 'undefined') ? cartUIStage : '', qty: Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])),
        cnText: t('restockCartNoticeText'), body: shown ? t('demandPanel').slice(0, 600) : '' };
    });
    const land = async (A, ms = 15000) => (await until(async () => { const x = await ui(A); return (x.cart || (x.list && !x.loading && (x.rows.length || x.login || x.note))) ? x : null; }, ms)) || await ui(A);
    const diag = (A) => A.page.evaluate(() => { const d = window.__RESTOCK_LINK_DIAG__ || {}; return { ver: d.ver || '', entry: d.entry || '', nav: d.nav || '', dest: d.dest || '', stages: (d.stages || []).slice(-12) }; });
    const stored = (A) => A.page.evaluate((k) => { const s = JSON.parse(localStorage.getItem(k) || 'null') || {}; return s.cart || {}; }, CKEY);
    const settle = () => sleep(2000);
    const view = (v) => ({ screen: v.cart ? 'cart' : (v.list ? 'list' : 'none'), rows: v.rows, pins: v.pins, cartSt: v.cartSt, qty: v.qty, note: v.note, cn: v.cnText, login: v.login });

    try {
      // ═══════════════ G：既有單品通知連結維持（舊 product_ref／rt）═══════════════
      await step('BG1', 'G', async (E) => {
        const u = M[18];
        const A = await openPage({ tag: 'BG1', u }); await go(A, FORMS.outer(SINGLE)); const v = await land(A); await settle();
        const ck = await dbq('SELECT c.* FROM restock_notify_clicks c JOIN restock_notify_batches b ON b.batch_uuid=c.batch_uuid WHERE c.line_user_id=? AND b.product_id=?', [u, PS]);
        E.v = view(v); E.clicks = ck.length;
        ok(SINGLE && v.list && v.pins.length === 1 && v.pins[0] === PS && ck.length === 1 && Number(ck[0].recipient) === 1 && A.st.apis.some((x) => /product-ref/.test(x)),
          'BG1 [BR][DB] 既有單品通知連結：仍以商品對照開「我的補貨登記」並置頂該商品，開啟計 1 次（本人收件）', 'G', JSON.stringify(E));
        await shot(A.page, 'bg1_single_link.png'); await A.context.close();
      });

      // ═══════════════ N12：分流（全部在車／全部未加入／部分已加入／全部失效）═══════════════
      await step('BN1', 'N', async (E) => {
        const u = M[1];
        const A = await openPage({ tag: 'BN1', u, cart: cartVal({ [PA]: 2, [PB]: 1 }) });
        const r0 = await regSnap(u);
        await go(A, FORMS.outer(LINKS[1])); const v = await land(A); await settle();
        const s1 = await stored(A); const r1 = await regSnap(u); const d = await diag(A);
        E.v = view(v); E.d = d;
        ok(v.cart && v.stage === 'cart' && !v.list && v.qty[PA] === 2 && v.qty[PB] === 1 && s1[PA] === 2 && s1[PB] === 1 && /麻油豬腰 2 份/.test(v.cnText) && /古法豬心 1 份/.test(v.cnText) && JSON.stringify(r0) === JSON.stringify(r1),
          'BN1 [BR][ST][DB] 本次通知的兩項商品都已在購物車：開購物車摘要，提示兩項與目前份數；不補足、不改份數、不扣登記', 'N', JSON.stringify(E));
        await shot(A.page, 'bn1_all_in_cart.png'); await A.context.close();
      });
      await step('BN2', 'N', async (E) => {
        const u = M[2];
        const A = await openPage({ tag: 'BN2', u }); await go(A, FORMS.outer(LINKS[2])); const v = await land(A); await settle();
        const s1 = await stored(A);
        E.v = view(v);
        ok(v.list && v.group && v.pins.length === 2 && v.pins.includes(PA) && v.pins.includes(PB) && v.rows.slice(0, 2).every((p) => [PA, PB].includes(p)) && /尚未加入購物車/.test(v.cartSt[PA] || '') && /尚未加入購物車/.test(v.cartSt[PB] || '') && !Object.keys(s1).length,
          'BN2 [BR][ST] 兩項都未加入：開「我的補貨登記」，兩項置頂並標示「本次通知／尚未加入購物車」；點通知本身不加購', 'N', JSON.stringify(E));
        await shot(A.page, 'bn2_none_in_cart.png'); await A.context.close();
      });
      await step('BN3', 'N', async (E) => {
        const u = M[3];
        const A = await openPage({ tag: 'BN3', u, cart: cartVal({ [PA]: 2 }) }); await go(A, FORMS.outer(LINKS[3])); const v = await land(A); await settle();
        const s1 = await stored(A);
        E.v = view(v);
        ok(v.list && v.pins.length === 2 && /已在購物車 2 份/.test(v.cartSt[PA] || '') && /尚未加入購物車/.test(v.cartSt[PB] || '') && s1[PA] === 2 && !s1[PB],
          'BN3 [BR][ST] 部分已加入（豬腰 2 份在車、豬心未加入）：開清單讓顧客確認，逐項標示；不補足差額、不改原份數', 'N', JSON.stringify(E));
        await shot(A.page, 'bn3_partial.png'); await A.context.close();
      });
      await step('BN4', 'N', async (E) => {
        const u = M[4];
        await pub('POST', '/api/product-demand/cancel', { member_session: S(u), product_id: PA });
        await pub('POST', '/api/product-demand/cancel', { member_session: S(u), product_id: PB });
        const A = await openPage({ tag: 'BN4', u, cart: cartVal({ 911: 1 }) }); await go(A, FORMS.outer(LINKS[4])); const v = await land(A); await settle();
        E.v = view(v);
        ok(v.list && !v.cart && v.pins.length === 0 && /內容已變更/.test(v.note) && (await stored(A))[911] === 1,
          'BN4 [BR] 本次通知商品全部失效（登記已取消）：顯示「通知內容已變更」與一般入口，不置頂、不換商品／日期、不因購物車有其他商品而開購物車', 'N', JSON.stringify(E));
        await shot(A.page, 'bn4_all_invalid.png'); await A.context.close();
      });
      // ═══════════════ N12：轉傳、匿名登入、換會員 ═══════════════
      await step('BN5', 'N', async (E) => {
        const other = M[17];
        const A = await openPage({ tag: 'BN5', u: other }); await go(A, FORMS.outer(LINKS[5])); const v = await land(A); await settle();
        const op = await opensOf(M[5]);
        E.v = view(v); E.opens = op.map((o) => ({ uid: o.line_user_id === other ? 'other' : (o.line_user_id ? 'x' : ''), rec: o.recipient }));
        const ck = await dbq("SELECT COUNT(*) AS c FROM restock_notify_clicks WHERE line_user_id=? AND recipient=1", [other]);
        ok(v.list && v.pins.length === 0 && /不是寄給目前登入的會員/.test(v.note) && v.rows.includes(PA) && !/2 份・|3 份・/.test(v.note) && ck[0].c === 0 && op.every((o) => Number(o.recipient) !== 1),
          'BN5 [BR][DB] 轉傳給別人：不套用原收件人的通知商品與份數（只顯示本人自己的登記，不標示本次通知）；開啟不計為收件人點擊', 'N', JSON.stringify(E));
        await shot(A.page, 'bn5_forwarded.png'); await A.context.close();
      });
      await step('BN6', 'N', async (E) => {
        const u = M[6];
        const A = await openPage({ tag: 'BN6' }); await go(A, FORMS.state_cb(LINKS[6], 61)); const v0 = await land(A); await sleep(800);
        const apis0 = A.st.apis.filter((x) => /merge-ref/.test(x)).length;
        await A.page.click('#dmLoginBtn').catch(() => {}); await sleep(1200);
        const back = await A.page.evaluate(() => sessionStorage.getItem('__r590_login_redirect') || '');
        await A.page.evaluate(([k, v]) => localStorage.setItem(k, v), [SKEY, sessVal(u)]);
        await go(A, (back || '').replace(/^https?:\/\/[^/]+/, C.s.base) || `${C.s.base}/line-order.html?store_id=${STORE}`); const v1 = await land(A, 20000); await settle();
        const op = await opensOf(u);
        E.v0 = view(v0); E.v1 = view(v1); E.opens = op.length;
        ok(v0.list && v0.login && v0.pins.length === 0 && v1.list && v1.pins.length === 2 && op.filter((o) => Number(o.recipient) === 1).length === 1,
          'BN6 [BR][DB] 匿名開啟：清單只顯示登入入口（不揭露商品）；登入返回後以本人身分接續、兩項置頂；收件人開啟計 1 次', 'N', JSON.stringify(E));
        void apis0; await A.context.close();
      });
      await step('BN7', 'N', async (E) => {
        const a = M[7], b = M[17];
        const A = await openPage({ tag: 'BN7', u: a }); await go(A, FORMS.outer(LINKS[7])); const v1 = await land(A); await settle();
        await A.page.evaluate(([k, v]) => { localStorage.setItem(k, v); window.dispatchEvent(new StorageEvent('storage', { key: k, newValue: v })); }, [SKEY, sessVal(b)]);
        await sleep(400);
        await A.page.evaluate(() => { try { if (typeof _renderMyDemandsList === 'function') _renderMyDemandsList(); } catch (e) {} });
        await sleep(1500);
        const v2 = await ui(A);
        await A.page.evaluate(([k, v]) => { localStorage.setItem(k, v); window.dispatchEvent(new StorageEvent('storage', { key: k, newValue: v })); }, [SKEY, sessVal(a)]);
        await sleep(400); await A.page.evaluate(() => { try { if (typeof _renderMyDemandsList === 'function') _renderMyDemandsList(); } catch (e) {} }); await sleep(2000);
        const v3 = await ui(A);
        E.v1 = view(v1); E.v2 = view(v2); E.v3 = view(v3);
        ok(v1.pins.length === 2 && v2.pins.length === 0 && !(v2.list && /3 份・/.test(v2.body) && v2.rows.includes(PB)),
          'BN7 [BR] A→B：換成 B 後不再顯示 A 的本次通知商品或份數（不沿用原收件人的資料）', 'N', JSON.stringify({ v1: E.v1, v2: E.v2 }));
        const mr = A.st.apis.filter((x) => /merge-ref/.test(x)).length;
        E.mergeRefCalls = mr;
        ok(v3.pins.every((p) => [PA, PB].includes(p)) && !(v3.rows.length === 1 && v3.rows[0] === PA && v3.pins.length === 0 && /不是寄給/.test(v3.note)),
          'BN7b [BR] B→A：切回 A 時不殘留 B 的狀態（不顯示「不是寄給目前會員」等 B 的結果）；若清單仍顯示，只標示 A 本次通知的商品', 'N', JSON.stringify({ v3: E.v3, mr }));
        await A.context.close();
      });
      // ═══════════════ N13：LIFF primary／outer／callback、刷新／返回、再次點擊 ═══════════════
      const forms = [['BN8a', 'outer', 8], ['BN8b', 'outer_cb', 9], ['BN8c', 'primary', 10], ['BN8d', 'state_cb', 11]];
      for (const [tag, form, mi] of forms) {
        await step(tag, 'N', async (E) => {
          const u = M[mi];
          const A = await openPage({ tag, u }); await go(A, FORMS[form](LINKS[mi], mi * 10 + 1)); const v1 = await land(A); await settle();
          const o1 = (await opensOf(u)).length; const d1 = await diag(A);
          await A.page.reload({ waitUntil: 'domcontentloaded' }); await ready(A); await settle();
          const v2 = await ui(A); const o2 = (await opensOf(u)).length;
          await A.page.click('#dmClose').catch(() => {}); await sleep(300);
          await go(A, FORMS[form](LINKS[mi], mi * 10 + 2)); const v3 = await land(A); await settle();
          const o3 = (await opensOf(u)).length;
          const url = A.page.url();
          E.v1 = view(v1); E.v3 = view(v3); E.opens = [o1, o2, o3]; E.d1 = d1; E.reloadList = v2.list;
          ok(v1.list && v1.pins.length === 2 && o1 === 1 && !v2.list && o2 === 1 && v3.list && v3.pins.length === 2 && o3 === 2 && !/product_ref|[?&]mg=/.test(url),
            `${tag} [BR][DB][DG] (${form}) 合併連結開啟清單並置頂兩項；重新整理不重開、不重記；再次點擊為新的一次開啟（群組開啟 1→1→2）；網址參數已整理`, 'N', JSON.stringify(E));
          await A.context.close();
        });
      }
      // ═══════════════ N14：一起加入（勾選／份數）、加購歸因；點通知不扣登記 ═══════════════
      await step('BN9', 'N', async (E) => {
        const u = M[12];
        const A = await openPage({ tag: 'BN9', u }); await go(A, FORMS.outer(LINKS[12])); const v = await land(A); await settle();
        const r0 = await regSnap(u);
        await A.page.click('#dmBundleBtn', { timeout: 3000 }).catch(() => {});
        await until(async () => A.page.evaluate(() => !!(document.getElementById('dbSubmit') || document.querySelector('.db-date-btn'))), 6000);
        for (let i = 0; i < 4; i++) {
          const s = await A.page.evaluate(() => ({ date: !!document.querySelector('.db-date-btn'), chk: document.querySelectorAll('.db-chk').length }));
          if (s.date && !s.chk) { await A.page.click('.db-date-btn', { timeout: 1500 }).catch(() => {}); await sleep(500); continue; }
          break;
        }
        // 只勾選豬心（取消勾選豬腰）
        await A.page.evaluate((pa) => { const c = document.querySelector('.db-chk[data-pid="' + pa + '"]'); if (c && c.checked) c.click(); }, PA);
        await A.page.evaluate((pb) => { const c = document.querySelector('.db-chk[data-pid="' + pb + '"]'); if (c && !c.checked) c.click(); }, PB);
        await sleep(300);
        await A.page.click('#dbSubmit', { timeout: 3000 }).catch(() => {});
        await until(async () => (await ui(A)).cart, 6000); await sleep(1500);
        const v2 = await ui(A); const r1 = await regSnap(u);
        const g = await groupOf(u);
        const adds = g ? await dbq("SELECT a.product_id, a.recipient FROM restock_notify_cart_adds a JOIN restock_merge_members m ON m.batch_uuid=a.batch_uuid WHERE m.group_uuid=?", [g.group_uuid]) : [];
        E.v = view(v); E.v2 = view(v2); E.adds = adds; E.reg = [r0, r1];
        ok(v.list && v2.cart && v2.qty[PB] === 2 && !v2.qty[PA] && JSON.stringify(r0) === JSON.stringify(r1),
          'BN9 [BR][DB] 清單「一起加入」只加入勾選的豬心（依尚待購買 2 份），豬腰未勾不加入；加入購物車不扣登記份數', 'N', JSON.stringify({ v2: E.v2, reg: E.reg }));
        ok(adds.length === 1 && Number(adds[0].product_id) === PB && Number(adds[0].recipient) === 1,
          'BN9b [DB] 加購歸因：通知商品（豬心）的加入以該商品對應記錄 1 筆（本人收件）；未加入的豬腰沒有紀錄', 'N', JSON.stringify(adds));
        await A.context.close();
      });
      await step('BN10', 'N', async (E) => {
        // 舊的晚到回應不能蓋掉新的畫面：合併對照回應延遲期間，顧客自行開啟清單 → 晚到的回應不再搶開（沿用既有意圖取消）
        const u = M[13];
        const A = await openPage({ tag: 'BN10', u });
        const held = [];
        await A.page.route(/merge-ref/, (route) => { held.push(route); });
        await A.page.goto(FORMS.outer(LINKS[13]), { waitUntil: 'domcontentloaded' }); await ready(A);
        await until(async () => held.length > 0, 12000);
        await A.page.click('#myDemandsBtn').catch(async () => { await A.page.evaluate(() => openMyDemandsSheet()); }); await sleep(800);
        await A.page.click('#dmClose').catch(() => {}); await sleep(300);
        for (const h of held) { try { await h.continue(); } catch (e) {} }
        await sleep(2500);
        const v = await ui(A); const op = (await opensOf(u)).length;
        E.v = view(v); E.opens = op;
        ok(!v.list && !v.cart && op === 0, 'BN10 [BR][DB] 合併對照讀取中顧客自行開關清單：晚到的回應不重開畫面、不記錄開啟', 'N', JSON.stringify(E));
        await A.context.close();
      });
      // ═══════════════ N1／N7（後台畫面）：合併開關文字、狀態、紀錄；切換只透過後台 API ═══════════════
      await step('BN11', 'N', async (E) => {
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
        await ctx.addInitScript(([t]) => { if (!sessionStorage.getItem('__seeded')) { localStorage.setItem('pos_store_token', t); localStorage.setItem('pos_store_info', JSON.stringify({ store_id: 'store_001', store_name: '測試店' })); sessionStorage.setItem('__seeded', '1'); } }, [C.tok]);
        const pg = await ctx.newPage(); pg.on('dialog', (dl) => dl.accept()); pg.on('pageerror', (e) => errs.push('admin:' + e.message));
        await pg.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
        await pg.goto(C.s.base + '/');
        await pg.waitForFunction(() => typeof window.showPage === 'function' && typeof window.lpmSwitchTab === 'function', null, { timeout: 15000 }).catch(() => {});
        await pg.evaluate(() => showPage('line_products')); await sleep(600);
        await pg.evaluate(() => lpmSwitchTab('demand')); await sleep(2500);
        const a = await pg.evaluate(() => { const el = document.getElementById('pd-set-merge'); const lb = el && el.closest('label'); return { has: !!el, checked: !!(el && el.checked), label: lb ? lb.innerText.trim() : '', state: ((document.getElementById('pd-merge-state') || {}).innerText || '').trim() }; });
        await pg.evaluate(() => { const d = document.querySelector('#pd-merge-box details[ontoggle]'); if (d) d.open = true; if (typeof rnMergeGroups === 'function') rnMergeGroups(); }); await sleep(1500);
        const rec = await pg.evaluate(() => ({ rows: document.querySelectorAll('#pd-merge-groups tr[data-group]').length, head: ((document.getElementById('pd-merge-groups') || {}).innerText || '').slice(0, 160) }));
        await shot(pg, 'bn11_admin_merge.png');
        await pg.click('#pd-set-merge'); await sleep(1500);
        const off = await adm('GET', '/api/product-demand-admin/restock/auto/merge');
        const b = await pg.evaluate(() => ({ checked: !!(document.getElementById('pd-set-merge') || {}).checked, state: ((document.getElementById('pd-merge-state') || {}).innerText || '').trim() }));
        await pg.click('#pd-set-merge'); await sleep(1500);
        const on = await adm('GET', '/api/product-demand-admin/restock/auto/merge');
        E.a = a; E.rec = rec; E.b = b; E.off = off.json && off.json.data && off.json.data.enabled; E.on = on.json && on.json.data && on.json.data.enabled;
        ok(a.has && a.label === '同一位顧客的補貨通知合併發送（等候約 60 秒）' && a.checked && /開啟/.test(a.state) && rec.rows >= 16 && /實際訊息/.test(rec.head) && /商品對應/.test(rec.head),
          'BN11 [BR][API] 後台：自動通知設定旁顯示「同一位顧客的補貨通知合併發送（等候約 60 秒）」與目前狀態；合併通知紀錄分開呈現訊息數與商品對應數', 'N', JSON.stringify({ a, rec }));
        ok(E.off === false && !b.checked && /關閉/.test(b.state) && E.on === true, 'BN11b [BR][API] 後台切換：關閉／重新開啟都經伺服器保存並顯示目前狀態', 'N', JSON.stringify({ off: E.off, b, on: E.on }));
        await ctx.close();
      });
      await step('BG2', 'G', async (E) => {
        E.errs = errs.slice(0, 5); E.blocked = blocked.length; E.real = C.mf.real();
        ok(errs.length === 0 && C.mf.real() === 0, 'BG2 [BR][TX] 全程沒有頁面 JavaScript 錯誤；真實 LINE 呼叫 0', 'G', JSON.stringify(E));
      });
    } finally { await browser.close(); }
  }
  try { await C.s.stop(); } catch {}
  const s = H.summary();
  const out = { script: path.basename(__filename), root: H.ROOT, pass: s.passCount, fail: s.failCount, results: s.results, cases: META, evidence: EVID, shots: SHOT_DIR };
  if (process.env.C63B_RESULT_FILE) fs.writeFileSync(process.env.C63B_RESULT_FILE, JSON.stringify(out, null, 1));
  console.log(`\n結果：${s.passCount} 通過／${s.failCount} 失敗`);
  process.exit(s.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
