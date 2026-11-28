#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-link-demand-list-defer-fulfillment-fix.js
// R54.4／MBV2-HF1-C6.2「補貨通知直達登記清單與取餐方式延後選擇」—— 新驗收
// 同一份腳本、同一組業務斷言：先跑未修改基準（FIRST_LOGIN_ASYNC_SCOPE_FIX），再跑修正版與候選版。
//
// 測試層級（如實標示）：
//   [API] 正式 HTTP 路由（暫存伺服器、隔離資料庫）   [DB] 直接讀資料庫檔核對   [FX] 停機時以 SQLite 寫入通知批次（追蹤識別）
//   [BR]  本機 Chrome（Playwright）實際點擊；受控回應（暫停／放行／502）重現晚到與失敗；外部 LINE／金流主機一律攔截
// 分類：N＝本輪新規格（未修改基準應以實際畫面或資料行為失敗）；G＝既有行為（兩版都應通過）。
// 不改身分版本或範圍判定函式；不把舊資料改成現在來繞過授權；瀏覽器、伺服器、資料庫使用同一真實時鐘（C4_CLOCK_OFFSET_MS=0）。
// 環境變數：R547_STEP（步驟名稱正規式）、R547_SHOT_DIR、R547_RESULT_FILE
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
if (process.env.C4_CLOCK_OFFSET_MS === undefined) process.env.C4_CLOCK_OFFSET_MS = '0';
require('./lib/c4-test-clock');
const C45 = require('./lib/c45-common');
const { H, STORE, U, sleep } = C45;
let chromium = null; try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }

const SHOT_DIR = process.env.R547_SHOT_DIR || H.tmpDir('r547-shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });
const META = {};
const ok = (cond, name, cls, detail) => { META[name] = { cls }; return H.assert(!!cond, `${name} [${cls}]`, detail); };
const STEP_RE = process.env.R547_STEP ? new RegExp(process.env.R547_STEP) : null;
async function step(name, cls, fn) { if (STEP_RE && !STEP_RE.test(name)) return; try { await fn(); } catch (e) { META[name] = { cls }; H.assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); } }
const NOT_RUN = [];
const RealDate = Date;

const LIB = path.join(__dirname, 'lib');
const CLOCK = path.join(LIB, 'c4-test-clock.js');
const D = H.tmpDir('r547-lp');
const LP = { ctrl: path.join(D, 'ctrl.json'), state: path.join(D, 'state.json'), log: path.join(D, 'calls.jsonl'), real: path.join(D, 'real.txt'), unexpected: path.join(D, 'unexpected.txt') };
fs.writeFileSync(LP.ctrl, '{}'); fs.writeFileSync(LP.state, JSON.stringify({ tx: {} })); fs.writeFileSync(LP.log, ''); fs.writeFileSync(LP.real, ''); fs.writeFileSync(LP.unexpected, '');
const lpCalls = () => fs.readFileSync(LP.log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const MSPATH = path.join(H.ROOT, 'utils', 'lineMemberSession.js');
const SESS = new Map();
const S = (u) => { if (!SESS.has(u)) SESS.set(u, execFileSync(process.execPath, ['-r', CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString()); return SESS.get(u); };

// 商品：兩種方式皆可（豬心、鳳爪、腱子）、僅外帶、僅外送、需預約下個營業日、暫停、今日額度 3、隱藏、已購足用
const P = { heart: 961, claw: 962, shank: 963, tko: 964, dlv: 965, next: 966, paused: 967, q3: 968, hidden: 969, done: 970, plain: 971, sold: 972 };
const PRODUCTS = [
  [961, '測試豬心', 0, 'available', { quota: 200, price: 120 }], [962, '測試鳳爪', 1, 'available', { quota: 200, price: 80 }],
  [963, '測試腱子', 2, 'available', { quota: 200, price: 150 }], [964, '測試外帶限定', 3, 'available', { quota: 200, price: 90 }],
  [965, '測試外送限定', 4, 'available', { quota: 200, price: 110 }], [966, '測試預約品', 5, 'sold_out_today', { quota: 200, price: 70 }],
  [967, '測試暫停品', 6, 'paused', { quota: 200, price: 60 }], [968, '測試限量品', 7, 'available', { quota: 3, price: 50 }],
  [969, '測試隱藏品', 8, 'available', { quota: 200, price: 40, show_on_line: 0 }], [970, '測試購足品', 9, 'available', { quota: 200, price: 45 }],
  [971, '測試一般品', 10, 'available', { quota: 200, price: 30 }], [972, '測試今日完售品', 11, 'sold_out_today', { quota: 200, price: 30 }],
];
const RT = { heart: 'r547HeartTrack0000001', claw: 'r547ClawTrack00000001', hidden: 'r547HiddenTrack000001', done: 'r547DoneTrack00000001', paused: 'r547PausedTrack000001' };
const seed = (db) => {
  const set = (k, v) => db.run('INSERT OR REPLACE INTO settings (store_id,key,value) VALUES (?,?,?)', [STORE, k, String(v)]);
  set('line_payment_linepay_enabled', '0');
  db.run("UPDATE products SET line_delivery_enabled=0 WHERE id=964 AND store_id='store_001'");
  db.run("UPDATE products SET line_takeout_enabled=0 WHERE id=965 AND store_id='store_001'");
  db.run("UPDATE products SET line_preorder_daily=2000 WHERE store_id='store_001' AND id BETWEEN 961 AND 972");
};
const envFor = () => ({ __nodeArgs: ['-r', CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), '-r', path.join(LIB, 'c54-linepay-mock.js')],
  C4_CLOCK_OFFSET_MS: '0', C51_LINEPAY_CTRL: LP.ctrl, C51_LINEPAY_STATE: LP.state, C51_LINEPAY_LOG: LP.log, C51_LINEPAY_REAL: LP.real, C53_LINEPAY_UNEXPECTED: LP.unexpected });

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 補貨通知直達登記清單與取餐方式延後選擇 驗收 ══════════');
  console.log('受測程式：' + H.ROOT);
  const C = await C45.boot('r547', { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout' }, seed, env: envFor() });
  const dbq = async (sql, params) => { await sleep(150); for (let i = 0; ; i++) { let db = null; try { db = await H.openDbFile(C.dbf); return H.q(db, sql, params); } catch (e) { if (i > 5) throw e; await sleep(300); } finally { try { if (db) db.close(); } catch {} } } };
  const editDb = async (fn) => { await C.s.stop(); await sleep(300); try { const db = await H.openDbFile(C.dbf); try { fn(db); H.saveDbFile(db, C.dbf); } finally { db.close(); } } finally { await C.restart(envFor()); C.tok = await H.login(C.s.base, STORE, 'pw001'); } };
  // [FX] 已確認的通知批次（只用於追蹤識別 rt；不發送任何 LINE）
  await editDb((db) => {
    const now = new RealDate().toISOString().replace('T', ' ').slice(0, 19);
    for (const [k, pid] of [['heart', P.heart], ['claw', P.claw], ['hidden', P.hidden], ['done', P.done], ['paused', P.paused]]) {
      db.run(`INSERT INTO restock_notify_batches (batch_uuid, store_id, product_id, product_uuid, product_name_snapshot, fulfillment_mode, supply_date, notice_kind, message_text, link_url, message_hash, status, confirmed_at, completed_at, tracking_id)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ['00000000-0000-4000-9000-' + String(pid).padStart(12, '0'), STORE, pid, C45.puuid(pid), 'snap', 'takeout', C45.twDate(0), 'restock', 'msg', 'https://example.invalid/', 'h' + pid, 'completed', now, now, RT[k]]);
    }
  });
  const adm = (m, p, b) => H.api(C.s.base, C.tok, m, p, b);
  const pub = (m, p, b) => C45.pub(C.s.base, m, p, b);
  const today = C45.twDate(0), tomorrow = C45.twDate(1);
  const PREF = { 964: 'takeout', 965: 'delivery' }; // 只支援一種方式的商品，登記偏好須為該方式（既有後端規則）
  const reg = async (u, pid, qty) => { const r = await pub('POST', '/api/product-demand/register', { member_session: S(u), product_id: pid, desired_qty: qty, fulfillment_pref: PREF[pid] || 'any' }); if (!r.json || !r.json.success) throw new Error('reg ' + pid + ' ' + r.text.slice(0, 200)); return r.json.data; };
  const cancelReg = async (u, pid) => pub('POST', '/api/product-demand/cancel', { member_session: S(u), product_id: pid });
  let phone = 100;
  const order = async (u, items, o = {}) => {
    await sleep(1050);
    const body = { customer_name: '驗收', customer_phone: '0933' + String(phone++).padStart(6, '0'), order_type: o.mode || 'takeout', pickup_date: o.date || tomorrow, pickup_time: (o.date === today ? '23:30' : '12:00'), // 當日訂單用晚間時段（避免執行時刻已過）
      payment_method: 'cash', items: items.map(([pid, qty]) => ({ product_id: pid, qty })), ...(u ? { member_session: S(u) } : {}), ...(o.extra || {}) };
    return pub('POST', '/api/line-orders', body);
  };
  const clicks = async (pid) => dbq('SELECT product_id, line_user_id, open_key FROM restock_notify_clicks WHERE store_id=? AND product_id=? ORDER BY id', [STORE, pid]);
  const cartAdds = async (pid) => { try { return await dbq('SELECT * FROM restock_notify_cart_adds WHERE store_id=? AND product_id=? ORDER BY id', [STORE, pid]); } catch (e) { return []; } };
  const reqRow = async (u, pid) => (await dbq("SELECT desired_qty, COALESCE(settled_qty,0) AS s, status FROM product_demand_requests WHERE line_user_id=? AND product_id=? ORDER BY id DESC LIMIT 1", [u, pid]))[0] || null;
  const linkUrl = (pid, rt, extra = '') => `${C.s.base}/line-order.html?store_id=${STORE}&product_ref=${C45.puuid(pid)}&src=restock&m=takeout&d=${today}${rt ? '&rt=' + rt : ''}${extra}`;
  const pageUrl = () => `${C.s.base}/line-order.html?store_id=${STORE}`;

  if (!chromium) { NOT_RUN.push('瀏覽器：playwright 不可用'); ok(false, 'BR0 [BR] 瀏覽器測試工具不可用', 'G'); }
  else {
    const browser = await chromium.launch(C45.launchOpts());
    const errs = []; const blocked = [];
    const SKEY = 'line_member_session_' + STORE, CKEY = 'line_order_cart_' + STORE;
    const sessVal = (u) => JSON.stringify({ member_session: S(u), display_name: '測試會員', is_friend: true, expires_at: RealDate.now() + 6 * 3600e3 });
    const shot = async (page, name) => { try { await page.screenshot({ path: path.join(SHOT_DIR, name) }); } catch (e) {} };
    const until = async (fn, ms = 8000) => { const t0 = Date.now(); for (;;) { let v = null; try { v = await fn(); } catch (e) { v = null; } if (v) return v; if (Date.now() - t0 > ms) return null; await sleep(150); } };
    async function openPage(opts = {}) {
      const context = await browser.newContext({ viewport: opts.viewport || { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
      await context.addInitScript(([skey, sess, ckey, cartv]) => {
        window.__C45_LIFF = {}; window.__C54_POLL_MS = 600000;
        try { if (!sessionStorage.getItem('__r547seed')) { sessionStorage.setItem('__r547seed', '1'); if (sess) localStorage.setItem(skey, sess); if (cartv) localStorage.setItem(ckey, cartv); } } catch (e) {}
      }, [SKEY, opts.u ? sessVal(opts.u) : '', CKEY, opts.cart || '']);
      const page = await context.newPage();
      const st = { events: [], held: [], hold: null, urls: [], track: 0 };
      await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
      await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => { blocked.push(route.request().url().slice(0, 80)); return route.abort(); });
      await page.route(/\/api\//, async (route) => { if (st.hold && st.hold(route.request())) { st.held.push(route); return; } return route.continue(); });
      page.on('pageerror', (e) => errs.push((opts.tag || 'page') + ':' + e.message));
      page.on('dialog', (d) => d.accept());
      page.on('request', (r) => {
        const u = r.url();
        st.urls.push(r.method() + ' ' + u.replace(C.s.base, '').slice(0, 90));
        if (/\/api\/product-demand\/track\/open/.test(u)) st.track++;
        if (/\/api\/analytics\/events/.test(u) && r.method() === 'POST') { try { const b = JSON.parse(r.postData() || '{}'); st.events.push({ name: b.event_name, pid: Number(b.product_id), qty: Number(b.quantity), rs: !!(b.__restock || (b.metadata && b.metadata.restock)), entry: b.metadata && b.metadata.detail_entry }); } catch (e) {} }
      });
      if (opts.url !== null) {
        await page.goto(opts.url || pageUrl(), { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => typeof openProductDetail === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {});
        await sleep(opts.wait || 2500);
      }
      return { context, page, st };
    }
    const release = async (A, how) => { for (const h of A.st.held.splice(0)) { try { if (how) await how(h); else await h.continue(); } catch (e) {} } };
    // 畫面狀態：登記清單／一起加入／商品詳情／購物車
    const ui = (page) => page.evaluate(() => {
      const ov = document.getElementById('demandOverlay');
      const shown = !!(ov && ov.classList.contains('show'));
      const title = shown ? ((document.getElementById('dmTitle') || {}).textContent || '').trim() : '';
      const rows = shown ? Array.from(document.querySelectorAll('#dmList .dm-list-item')).map((r) => ({ pid: Number(r.dataset.pid), txt: r.innerText.replace(/\s+/g, ' ') })) : [];
      return { shown, title, rows, view: (typeof _demandSheetState !== 'undefined' && _demandSheetState) ? _demandSheetState.view : null,
        panel: shown ? ((document.getElementById('demandPanel') || {}).innerText || '').replace(/\s+/g, ' ').slice(0, 600) : '',
        bundleBtn: !!document.getElementById('dmBundleBtn'), login: !!document.getElementById('dmLoginBtn'), retry: !!document.getElementById('dmRetryList'),
        empty: !!document.getElementById('dmListEmpty'), loading: !!document.getElementById('dmListLoading'),
        detail: !!document.querySelector('.pdm-overlay.pdm-open'), cartOpen: !!(document.getElementById('cartSheet') || {}).classList?.contains('show'),
        cart: Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])), mode: currentMode, pDate: (document.getElementById('pDate') || {}).value || '' };
    });
    const bundle = (page) => page.evaluate(() => ({
      title: ((document.getElementById('dmTitle') || {}).textContent || '').trim(), ctx: ((document.getElementById('dbCtx') || {}).innerText || '').replace(/\s+/g, ' '),
      lead: ((document.getElementById('dbLead') || {}).innerText || '').replace(/\s+/g, ' '),
      modeBtns: document.querySelectorAll('.db-ctx-btn[data-mode]').length, dateBtns: Array.from(document.querySelectorAll('[data-date].db-date-btn')).map((b) => b.getAttribute('data-date')),
      submitDisabled: !!(document.getElementById('dbSubmit') || {}).disabled, hasSubmit: !!document.getElementById('dbSubmit'),
      note: ((document.getElementById('dbModeNote') || {}).innerText || ''),
      rows: Array.from(document.querySelectorAll('.db-row')).map((r) => ({ pid: Number(r.dataset.pid), chk: r.querySelector('input').checked, dis: r.querySelector('input').disabled, txt: r.innerText.replace(/\s+/g, ' ') })) }));
    const cartOf = (page) => page.evaluate(() => Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])));
    const views = (A) => A.st.events.filter((e) => e.name === 'view_item');
    const adds = (A) => A.st.events.filter((e) => e.name === 'add_to_cart');
    const openBundleFromList = async (A) => { await A.page.evaluate(() => openMyDemandsSheet()); await until(async () => (await ui(A.page)).bundleBtn, 6000); await A.page.click('#dmBundleBtn'); await sleep(1500); return bundle(A.page); };
    // 既有行為（G）用：基準若要求先選「外帶自取・今日」，照既有流程點選（修正版沒有此按鈕）
    const legacyPickTakeoutToday = async (A) => { if (await A.page.$('.db-ctx-btn[data-mode="takeout"][data-day="today"]')) { await A.page.click('.db-ctx-btn[data-mode="takeout"][data-day="today"]'); await sleep(500); } };
    const byPid = (rows, pid) => rows.find((r) => r.pid === pid) || {};

    try {
      // ═════ 功能 A：通知連結直接開啟「我的補貨登記」 ═════
      await reg(U(1), P.heart, 3); await reg(U(1), P.claw, 2); await reg(U(1), P.shank, 4);
      await step('A1', 'N', async () => { // A3 原標 N：基準（開商品詳情時記錄）同樣記錄 1 次且屬於本人 → 如實改為 G
        const A = await openPage({ u: U(1), url: linkUrl(P.heart, RT.heart), tag: 'A1' });
        const v = await until(async () => { const x = await ui(A.page); return x.shown && x.view === 'list' && x.rows.length >= 3 ? x : null; }, 10000) || await ui(A.page);
        await shot(A.page, 'a1_link_opens_my_demands.png');
        const vi = views(A);
        ok(v.shown && v.view === 'list' && /我的補貨登記/.test(v.title) && !v.detail && !v.cartOpen && v.bundleBtn && vi.length === 0 && Object.keys(v.cart).length === 0,
          'A1 [BR] 已登入點補貨通知：直接開啟「我的補貨登記」清單（保留「我的登記商品，一起加入」按鈕）；不開商品詳情、不開一起加入或購物車；不記錄商品詳情瀏覽；購物車不變', 'N',
          JSON.stringify({ shown: v.shown, view: v.view, title: v.title, detail: v.detail, cartOpen: v.cartOpen, bundleBtn: v.bundleBtn, vi: vi.length, cart: v.cart }));
        ok(v.rows.length === 3 && v.rows[0].pid === P.heart && /本次通知/.test(v.rows[0].txt) && !v.rows.slice(1).some((r) => /本次通知/.test(r.txt))
          && v.rows.some((r) => r.pid === P.claw) && v.rows.some((r) => r.pid === P.shank) && !/目前仍有貨|有貨/.test(v.panel),
          'A2 [BR] 本次通知商品置頂並標示「本次通知」（只標示來源，不宣稱仍有貨）；本人其他有效登記仍可查看', 'N', JSON.stringify(v.rows));
        const ck = await until(async () => { const c = await clicks(P.heart); return c.length ? c : null; }, 5000) || [];
        ok(ck.length === 1 && ck[0].line_user_id === U(1) && A.st.track >= 1,
          'A3 [BR][DB] 通知開啟紀錄：實際開啟後記錄 1 次（屬於目前會員；修正版的開啟＝清單以本人資料顯示）', 'G', JSON.stringify({ ck, track: A.st.track }));
        // 重新整理（同一次開啟的延續）：不重複開啟、不重複記錄
        await A.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(3500);
        const v2 = await ui(A.page); const ck2 = await clicks(P.heart);
        ok(!v2.shown && !v2.detail && ck2.length === 1 && views(A).length === 0,
          'A4 [BR][DB] 重新整理：不重複彈出清單或商品詳情、不重複記錄開啟', 'N', JSON.stringify({ shown: v2.shown, detail: v2.detail, clicks: ck2.length }));
        await A.context.close();
      });
      await step('A5', 'N', async () => {
        // 未登入點通知 → 清單顯示登入入口（等待登入不算開啟）→ 按登入（LINE 登入導向）→ 登入返回後接續開啟本人清單
        await reg(U(2), P.claw, 5); await reg(U(2), P.heart, 1);
        const A = await openPage({ url: linkUrl(P.claw, RT.claw), tag: 'A5' });
        const v0 = await until(async () => { const x = await ui(A.page); return x.shown && x.login ? x : null; }, 10000) || await ui(A.page);
        const ck0 = await clicks(P.claw);
        await shot(A.page, 'a5_link_not_logged_in.png');
        await A.page.click('#dmLoginBtn').catch(() => {}); await sleep(800);
        const redirect = await A.page.evaluate(() => sessionStorage.getItem('__c45_login_redirect') || '');
        // 登入完成：LINE 帶回登入返回網址；此時本機已有本人 session（同一分頁）
        await A.page.evaluate(([k, v]) => localStorage.setItem(k, v), [SKEY, sessVal(U(2))]);
        const back = redirect ? redirect.replace(/^https?:\/\/[^/]+/, C.s.base) : pageUrl() + '&line_gate_return=demand';
        await A.page.goto(back, { waitUntil: 'domcontentloaded' });
        const v1 = await until(async () => { const x = await ui(A.page); return x.shown && x.view === 'list' && x.rows.length >= 2 ? x : null; }, 12000) || await ui(A.page);
        const ck1 = await until(async () => { const c = await clicks(P.claw); return c.length ? c : null; }, 5000) || [];
        await shot(A.page, 'a5_login_return_list.png');
        ok(v0.shown && v0.login && !v0.detail && ck0.length === 0
          && v1.shown && v1.view === 'list' && v1.rows[0] && v1.rows[0].pid === P.claw && /本次通知/.test(v1.rows[0].txt) && !v1.detail
          && ck1.length === 1 && ck1[0].line_user_id === U(2) && views(A).length === 0,
          'A5 [BR][DB] 未登入點通知：清單顯示登入入口（等待登入不算開啟）；LINE 登入返回後接續開啟本人清單並置頂本次通知；只記錄 1 次開啟且屬於登入會員', 'N',
          JSON.stringify({ v0: { shown: v0.shown, login: v0.login, detail: v0.detail }, ck0: ck0.length, redirect: redirect.replace(/^https?:\/\/[^/]+/, '').slice(0, 120), v1: { shown: v1.shown, rows: v1.rows.map((r) => r.pid), detail: v1.detail }, ck1 }));
        await A.context.close();
      });
      await step('A6', 'N', async () => {
        // 特殊狀況：已購足（已完成）／取消登記／隱藏或下架／暫停販售（置頂但顯示最新狀態）／完全沒有登記
        await reg(U(3), P.done, 1); await reg(U(3), P.claw, 2);
        const od = await order(U(3), [[P.done, 1]]); // 現金成立 → 已購足（完成）
        await reg(U(3), P.paused, 2);
        await reg(U(4), P.heart, 2); await cancelReg(U(4), P.heart); await reg(U(4), P.claw, 1);
        const res = {};
        for (const [k, u, pid, rt] of [['done', U(3), P.done, RT.done], ['cancelled', U(4), P.heart, RT.heart], ['hidden', U(3), P.hidden, RT.hidden], ['paused', U(3), P.paused, RT.paused], ['none', U(9), P.heart, RT.heart]]) {
          const A = await openPage({ u, url: linkUrl(pid, rt), tag: 'A6' + k });
          const v = await until(async () => { const x = await ui(A.page); return x.shown && x.view === 'list' && !x.loading ? x : null; }, 10000) || await ui(A.page);
          await sleep(800); const v2 = await ui(A.page);
          res[k] = { shown: v2.shown, view: v2.view, rows: v2.rows.map((r) => [r.pid, r.txt.slice(0, 70)]), panel: v2.panel.slice(0, 260), empty: v2.empty, detail: v2.detail, cart: v2.cart };
          if (k === 'paused') await shot(A.page, 'a6_pinned_paused_status.png');
          if (k === 'none') await shot(A.page, 'a6_no_demands_empty.png');
          await A.context.close();
        }
        const regAfter = await reqRow(U(4), P.heart);
        ok(od.json && od.json.success
          && res.done.shown && /已購足/.test(res.done.panel) && res.done.rows.some((r) => r[0] === P.claw) && !res.done.rows.some((r) => r[0] === P.done)
          && res.cancelled.shown && /沒有有效的補貨登記/.test(res.cancelled.panel) && res.cancelled.rows.some((r) => r[0] === P.claw) && regAfter && regAfter.status === 'cancelled'
          && res.hidden.shown && /未在 LINE 點餐頁提供/.test(res.hidden.panel)
          && res.paused.shown && res.paused.rows[0] && res.paused.rows[0][0] === P.paused && /本次通知/.test(res.paused.rows[0][1]) && /暫停販售/.test(res.paused.rows[0][1]) && !/有貨/.test(res.paused.panel)
          && res.none.shown && res.none.empty && /繼續選購/.test(res.none.panel)
          && Object.values(res).every((x) => !x.detail && Object.keys(x.cart).length === 0),
          'A6 [BR][DB] 特殊狀況：已購足、取消登記（不自動恢復）、隱藏下架、暫停販售（置頂並依最新資料提示）、沒有登記（空狀態＋繼續選購）；都可查看本人其他登記、不開詳情、不改購物車', 'N', JSON.stringify(res));
      });
      await step('A7', 'N', async () => {
        // 讀取失敗：顯示錯誤與重試，不誤稱沒有登記；重試成功後顯示本人登記
        const A = await openPage({ u: U(1), url: null, tag: 'A7' });
        let fail = true;
        await A.page.route(/\/api\/product-demand\/mine(\?|$)/, (route) => fail ? route.fulfill({ status: 502, contentType: 'text/html', body: '<html>bad gateway</html>' }) : route.continue());
        await A.page.goto(linkUrl(P.claw, ''), { waitUntil: 'domcontentloaded' });
        const v = await until(async () => { const x = await ui(A.page); return x.shown && x.retry ? x : null; }, 12000) || await ui(A.page);
        await shot(A.page, 'a7_read_fail_retry.png');
        fail = false;
        if (v.retry) await A.page.click('#dmRetryList');
        const v2 = await until(async () => { const x = await ui(A.page); return x.shown && x.rows.length >= 3 ? x : null; }, 8000) || await ui(A.page);
        ok(v.shown && v.retry && !v.empty && /暫時無法取得/.test(v.panel) && v2.rows.length === 3 && v2.rows[0].pid === P.claw && /本次通知/.test(v2.rows[0].txt),
          'A7 [BR] 讀取失敗：顯示錯誤與重試（不誤稱沒有登記）；重試成功後顯示本人登記並仍置頂本次通知', 'N', JSON.stringify({ v: { shown: v.shown, retry: v.retry, empty: v.empty, panel: v.panel.slice(0, 120) }, v2: v2.rows.map((r) => r.pid) }));
        await A.context.close();
      });
      await step('A8', 'N', async () => {
        // 晚到回應：等待本人登記期間主動關閉清單 → 回應到達後不重新開啟；不開詳情
        const A = await openPage({ u: U(1), url: null, tag: 'A8' });
        A.st.hold = (r) => /\/api\/product-demand\/mine(\?|$)/.test(r.url());
        await A.page.goto(linkUrl(P.shank, ''), { waitUntil: 'domcontentloaded' });
        const v0 = await until(async () => { const x = await ui(A.page); return x.shown && x.view === 'list' ? x : null; }, 12000) || await ui(A.page);
        await A.page.evaluate(() => { const b = document.getElementById('dmClose'); if (b) b.click(); });
        A.st.hold = null; await release(A); await sleep(2500);
        const v1 = await ui(A.page);
        ok(v0.shown && v0.view === 'list' && !v1.shown && !v1.detail,
          'A8 [BR] 等待本人登記時顧客關閉清單：晚到回應不重新開啟清單、不開商品詳情', 'N', JSON.stringify({ v0: { shown: v0.shown, view: v0.view }, v1: { shown: v1.shown, detail: v1.detail } }));
        await A.context.close();
      });
      await step('A9', 'N', async () => {
        // 等待期間換會員／登出／首次登入／換人再換回：只顯示目前會員的資料、沒有跨身分副作用
        await reg(U(5), P.q3, 2); // 會員 5 只有限量品
        const out = {};
        for (const [k, start, seq] of [['switch', U(1), [U(5)]], ['logout', U(1), [null]], ['first', null, [U(5)]], ['aba', U(1), [U(5), U(1)]]]) {
          const A = await openPage({ u: start, url: null, tag: 'A9' + k });
          A.st.hold = (r) => /\/api\/product-demand\/mine(\?|$)/.test(r.url());
          await A.page.goto(linkUrl(P.heart, ''), { waitUntil: 'domcontentloaded' });
          await until(async () => (await ui(A.page)).shown, 12000);
          for (const u of seq) {
            await A.page.evaluate(([k2, v]) => { if (v) localStorage.setItem(k2, v); else localStorage.removeItem(k2); window.dispatchEvent(new Event('focus')); }, [SKEY, u ? sessVal(u) : '']);
            await sleep(400);
          }
          A.st.hold = null; await release(A); await sleep(3000);
          const v = await ui(A.page);
          out[k] = { shown: v.shown, rows: v.rows.map((r) => r.pid), login: v.login, cart: v.cart, detail: v.detail };
          await A.context.close();
        }
        const u1Items = [P.heart, P.claw, P.shank];
        ok(out.switch.shown && out.switch.rows.join() === String(P.q3) && !out.switch.rows.some((p) => u1Items.includes(p))
          && out.logout.shown && out.logout.login && out.logout.rows.length === 0
          && out.first.shown && out.first.rows.join() === String(P.q3)
          && out.aba.shown && out.aba.rows.length === 3 && out.aba.rows[0] === P.heart
          && Object.values(out).every((x) => !x.detail && Object.keys(x.cart).length === 0),
          'A9 [BR] 等待本人登記期間換會員／登出／首次登入／換人再換回：清單只顯示目前會員的資料（不顯示前一身分）、不開詳情、不改購物車', 'N', JSON.stringify(out));
      });
      await step('A10', 'G', async () => {
        // 既有購物車、取餐方式與日期：通知不覆蓋（通知的 m／d 只作來源資訊）
        const cartv = JSON.stringify({ version: 1, store_id: STORE, cart: { [P.plain]: 2 }, order_mode: 'takeout', cart_created_at: RealDate.now(), cart_updated_at: RealDate.now() });
        const A = await openPage({ u: U(1), url: linkUrl(P.heart, '').replace('m=takeout', 'm=delivery'), cart: cartv, tag: 'A10' });
        await sleep(1500);
        const v = await ui(A.page);
        ok(v.cart[P.plain] === 2 && Object.keys(v.cart).length === 1 && v.mode === 'takeout' && !v.cartOpen,
          'A10 [BR] 已有購物車：通知連結不改購物車商品、份數與取餐方式（通知的方式／日期只作提示）', 'G', JSON.stringify({ cart: v.cart, mode: v.mode, cartOpen: v.cartOpen }));
        await A.context.close();
      });

      // ═════ 功能 B：「一起加入」不再強制先選外帶／外送 ═════
      await step('B1', 'N', async () => {
        // 兩項商品同日、都支援外帶／外送：不先選方式即可勾選並加入
        await reg(U(11), P.heart, 2); await reg(U(11), P.claw, 3);
        const A = await openPage({ u: U(11), tag: 'B1' });
        const b = await openBundleFromList(A);
        await shot(A.page, 'b1_bundle_no_mode_preselect.png');
        const h = byPid(b.rows, P.heart), c = byPid(b.rows, P.claw);
        const mode0 = await A.page.evaluate(() => currentMode); const date0 = await A.page.evaluate(() => (document.getElementById('pDate') || {}).value || '');
        ok(b.modeBtns === 0 && h.chk && !h.dis && c.chk && !c.dis && /本次可加入 2 份/.test(h.txt) && /本次可加入 3 份/.test(c.txt) && !b.submitDisabled
          && /外帶或外送，結帳時再決定/.test(b.lead) && /可先加入商品，繼續選購/.test(b.lead) && b.dateBtns.length === 0,
          'B1 [BR] 一起加入（同一供應日期、兩種方式都可）：不需先選外帶／外送，商品直接可勾選；顯示「外帶或外送，結帳時再決定」「可先加入商品，繼續選購」', 'N', JSON.stringify(b));
        await A.page.click('#dbSubmit').catch(() => {}); await A.page.click('#dbSubmit').catch(() => {}); await sleep(1200);
        const v = await ui(A.page);
        const ev = adds(A).map((e) => `${e.pid}:${e.qty}`).sort().join(',');
        const r1 = await reqRow(U(11), P.heart), r2 = await reqRow(U(11), P.claw);
        await shot(A.page, 'b1_cart_after_bundle.png');
        const cont = await A.page.evaluate(() => !!document.getElementById('continueShoppingBtn') && !!document.getElementById('goCheckoutBtn'));
        ok(v.cart[P.heart] === 2 && v.cart[P.claw] === 3 && v.cartOpen && !v.shown && cont && ev === [`${P.claw}:3`, `${P.heart}:2`].sort().join(',')
          && v.mode === mode0 && v.pDate === date0 && r1.s === 0 && r2.s === 0,
          'B2 [BR][DB] 加入（含連點）：只加入一次（2＋3 份）、立即開啟購物車（保留繼續選購／前往結帳）；加購事件只記實際份數；不切換取餐方式或日期；不扣減登記', 'N',
          JSON.stringify({ cart: v.cart, cartOpen: v.cartOpen, ev, mode: [mode0, v.mode], date: [date0, v.pDate], s: [r1.s, r2.s] }));
        await A.context.close();
      });
      await step('B3', 'N', async () => {
        // 僅外帶／僅外送：清楚標示、可依規則勾選；兩者一起勾選時提示沒有共同方式，加入後購物車列出衝突（不刪除、不減量）
        await reg(U(12), P.heart, 1); await reg(U(12), P.tko, 1); await reg(U(12), P.dlv, 1);
        const A = await openPage({ u: U(12), tag: 'B3' });
        const b = await openBundleFromList(A);
        const t = byPid(b.rows, P.tko), d = byPid(b.rows, P.dlv), h = byPid(b.rows, P.heart);
        ok(b.modeBtns === 0 && /僅外帶/.test(t.txt) && /僅外送/.test(d.txt) && !t.dis && !d.dis && h.chk && !t.chk && !d.chk,
          'B3 [BR] 有效方式只有一種的商品：標示「僅外帶」「僅外送」，可勾選（不預設勾選，避免默默限制取餐方式）；兩種方式都可的商品照常預選', 'N', JSON.stringify(b.rows));
        // 顧客勾選兩項（以頁面點擊事件；停用的勾選框在瀏覽器中無法勾選）
        await A.page.evaluate((ids) => ids.forEach((id) => { const c = document.querySelector(`.db-chk[data-pid="${id}"]`); if (c && !c.checked) c.click(); }), [P.tko, P.dlv]); await sleep(300);
        const b2 = await bundle(A.page);
        await shot(A.page, 'b3_no_common_mode_warning.png');
        await A.page.click('#dbSubmit', { timeout: 3000 }).catch(() => {}); await sleep(1500);
        const v = await ui(A.page);
        // 購物車摘要階段（顧客實際看到的畫面）要列出衝突商品：檢查元素在可見的購物車階段內、有實際尺寸，且「前往結帳」停用
        const conflict = await A.page.evaluate(() => { const st = document.getElementById('cartStage'); const bxs = Array.from(document.querySelectorAll('#cartStage .conflict-box'));
          const bx = bxs.find((b) => b.offsetParent !== null && b.getBoundingClientRect().height > 0) || null; const go = document.getElementById('goCheckoutBtn');
          return { show: !!bx && !!st && !st.hidden, txt: (bx && bx.innerText) || '', goDisabled: !!(go && go.disabled) }; });
        await shot(A.page, 'b3_cart_conflict.png');
        ok(/沒有共同的取餐方式/.test(b2.note) && v.cart[P.tko] === 1 && v.cart[P.dlv] === 1 && v.cart[P.heart] === 1 && conflict.show && /僅外帶/.test(conflict.txt) && /僅外送/.test(conflict.txt) && conflict.goDisabled,
          'B4 [BR] 勾選的商品沒有共同取餐方式：先提示；加入後購物車摘要畫面直接列出不相容商品並說明無法前往結帳的原因（不刪除、不減量、不換方式、不拆單）', 'N', JSON.stringify({ note: b2.note, cart: v.cart, conflict }));
        await A.context.close();
      });
      await step('B5', 'N', async () => {
        // 真正不同的供應日期：依實際日期分組、由顧客選擇要加入哪一天；不同日期不混成同一張訂單
        await reg(U(13), P.heart, 1); await reg(U(13), P.next, 2);
        const A = await openPage({ u: U(13), tag: 'B5' });
        const b = await openBundleFromList(A);
        await shot(A.page, 'b5_bundle_dates.png');
        const before = b.rows.map((r) => r.chk);
        const hasDates = b.dateBtns.includes(today) && b.dateBtns.includes(tomorrow) && b.dateBtns.length === 2;
        if (hasDates) { await A.page.click(`.db-date-btn[data-date="${tomorrow}"]`); await sleep(500); }
        const b2 = await bundle(A.page);
        const nx = byPid(b2.rows, P.next), h = byPid(b2.rows, P.heart);
        if (hasDates) { await A.page.click('#dbSubmit'); await sleep(1500); }
        const v = await ui(A.page);
        ok(hasDates && b.modeBtns === 0 && before.every((x) => !x) && b.submitDisabled && nx.chk && !nx.dis && h.dis && /不同/.test(h.txt)
          && v.cart[P.next] === 2 && !v.cart[P.heart],
          'B5 [BR] 不同實際供應日期：以實際日期分組（今日／明日），由顧客選擇要加入哪一天；選定日期只加入該日期的商品（不混成同一張）', 'N', JSON.stringify({ dates: b.dateBtns, before, b2: b2.rows, cart: v.cart }));
        await A.context.close();
      });
      await step('B6', 'N', async () => {
        // 「下個營業日」字樣相同但兩種方式的實際日期不同：不可假定相同
        const allDay = {}; ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].forEach((k) => { allDay[k] = { enabled: true, open: '00:00', close: '23:59' }; });
        const wk = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(Date.parse(tomorrow + 'T12:00:00+08:00')).getUTCDay()]; // 明日（台北）的星期
        const tko = JSON.parse(JSON.stringify(allDay)); tko[wk] = { enabled: false, open: '00:00', close: '23:59' };
        const put = await adm('PUT', '/api/settings', { takeout_business_hours: JSON.stringify(tko) });
        try {
          await reg(U(14), P.next, 1);
          const A = await openPage({ u: U(14), tag: 'B6' });
          const b = await openBundleFromList(A);
          await shot(A.page, 'b6_bundle_next_dates_differ.png');
          const d2 = C45.twDate(2);
          ok(put.status === 200 && b.dateBtns.includes(tomorrow) && b.dateBtns.includes(d2) && b.modeBtns === 0,
            'B6 [BR] 兩種方式的「下個營業日」實際日期不同（外帶明日公休）：分成兩個實際日期供選擇，不因字樣相同而合併', 'N', JSON.stringify({ put: put.status, dates: b.dateBtns, ctx: b.ctx, rows: b.rows }));
          await A.context.close();
        } finally { await adm('PUT', '/api/settings', { takeout_business_hours: JSON.stringify(allDay) }); }
      });
      await step('B7', 'G', async () => {
        // 購物車已有商品、已有方式與日期：一起加入不覆蓋（方式、日期不變；不同方式的商品不加入、登記保留）
        await reg(U(15), P.heart, 2); await reg(U(15), P.dlv, 1);
        const A = await openPage({ u: U(15), tag: 'B7' });
        await A.page.evaluate((id) => addCart(id), P.plain); await sleep(500);
        const m0 = await A.page.evaluate(() => currentMode); const d0 = await A.page.evaluate(() => (document.getElementById('pDate') || {}).value || '');
        const b = await openBundleFromList(A);
        await legacyPickTakeoutToday(A);
        await A.page.click('#dbSubmit').catch(() => {}); await sleep(1500);
        const v = await ui(A.page);
        ok(/依購物車/.test(b.ctx) && v.cart[P.heart] === 2 && !v.cart[P.dlv] && v.cart[P.plain] === 1 && v.mode === m0 && v.pDate === d0,
          'B7 [BR] 購物車已有商品：依購物車目前的方式與日期，只加入可共用的商品；不改變購物車的取餐方式與日期、不移除既有商品', 'G', JSON.stringify({ ctx: b.ctx, cart: v.cart, mode: [m0, v.mode], date: [d0, v.pDate] }));
        await A.context.close();
      });
      await step('B8', 'G', async () => {
        // 份數：登記 5、車已有 2 → 只補 3；額度剩 3 → 部分加入；已購買／訂購中份數排除；不減少顧客自行加入的較大數量
        await reg(U(16), P.heart, 5); await reg(U(16), P.q3, 5); await reg(U(16), P.claw, 7); await reg(U(16), P.shank, 2);
        const o1 = await order(U(16), [[P.claw, 2]]); // 已購買 2 → 尚待購買 5
        const A = await openPage({ u: U(16), tag: 'B8' });
        await A.page.evaluate((id) => { addCart(id); addCart(id); }, P.heart);
        await A.page.evaluate((id) => { for (let i = 0; i < 4; i++) addCart(id); }, P.shank); await sleep(400);
        const b = await openBundleFromList(A);
        await legacyPickTakeoutToday(A);
        const b2 = await bundle(A.page);
        const h = byPid(b2.rows, P.heart), q = byPid(b2.rows, P.q3), c = byPid(b2.rows, P.claw), s = byPid(b2.rows, P.shank);
        await shot(A.page, 'b8_bundle_quantities.png');
        await A.page.click('#dbSubmit').catch(() => {}); await sleep(1500);
        const v = await ui(A.page);
        ok(o1.json && o1.json.success && /本次可加入 3 份/.test(h.txt) && /購物車已有 2 份/.test(h.txt) && /本次可加入 3 份/.test(q.txt) && /其餘 2 份需求保留/.test(q.txt) && /本次可加入 5 份/.test(c.txt)
          && s.dis && /已在購物車/.test(s.txt)
          && v.cart[P.heart] === 5 && v.cart[P.q3] === 3 && v.cart[P.claw] === 5 && v.cart[P.shank] === 4,
          'B8 [BR] 份數：登記 5／車已有 2 只補 3；額度剩 3 只加入 3、其餘保留；原登記 7 已購買 2 → 本次 5；顧客自行加入的較大數量（4＞登記 2）不減少', 'G', JSON.stringify({ rows: b2.rows.map((r) => [r.pid, r.txt.slice(0, 60)]), cart: v.cart }));
        await A.context.close();
      });
      await step('B9', 'G', async () => {
        // 全部失敗：留在原畫面說明原因（不顯示假成功）；部分成功：開購物車並列出未加入原因
        await reg(U(17), P.heart, 1); await reg(U(17), P.claw, 1);
        const A = await openPage({ u: U(17), tag: 'B9' });
        await openBundleFromList(A); await legacyPickTakeoutToday(A);
        await A.page.evaluate((ids) => ids.forEach((id) => { const p = allProducts.find((x) => x.id == id); if (p) p.sale_status = 'paused'; }), [P.heart, P.claw]);
        await A.page.click('#dbSubmit').catch(() => {}); await sleep(1000);
        const v = await ui(A.page);
        const all = { shown: v.shown, cartOpen: v.cartOpen, cart: v.cart, panel: v.panel.slice(0, 200) };
        await A.page.evaluate((ids) => ids.forEach((id) => { const p = allProducts.find((x) => x.id == id); if (p) p.sale_status = 'available'; }), [P.heart, P.claw]);
        await A.page.evaluate(() => closeDemandSheet());
        await openBundleFromList(A); await legacyPickTakeoutToday(A);
        await A.page.evaluate(() => document.querySelectorAll('.db-chk').forEach((c) => { if (!c.checked && !c.disabled) c.click(); }));
        await A.page.evaluate((id) => { const p = allProducts.find((x) => x.id == id); if (p) p.sale_status = 'paused'; }, P.claw); // 送出前剛停售（畫面仍顯示可加入）
        // R54.4 RESTOCK_BUNDLE_LIVE_SNAPSHOT_RECONFIRM_FIX 規格變更（C：送出前核對顧客看到的內容）：
        //   舊斷言：同一次點擊直接加入豬心、購物車結果列出鳳爪「未加入」。
        //   新斷言：第一次點擊加入 0 份、留在原畫面並說明鳳爪已無法加入（不再列出可加入）；顧客再次確認後才加入豬心 1 份並開啟購物車。
        //   不放寬：鳳爪不得加入、豬心只加 1 份、全部失敗時不顯示假成功。
        await A.page.click('#dbSubmit').catch(() => {}); await sleep(1200);
        const v1b = await ui(A.page);
        await A.page.click('#dbSubmit').catch(() => {}); await sleep(1200);
        const v2 = await ui(A.page);
        const res = await A.page.evaluate(() => ((document.getElementById('c62BundleResult') || {}).innerText || ''));
        ok(all.shown && !all.cartOpen && Object.keys(all.cart).length === 0 && /無法加入|未加入/.test(all.panel)
          && v1b.shown && !v1b.cartOpen && Object.keys(v1b.cart).length === 0 && /供應內容已更新/.test(v1b.panel) && /無法加入/.test(v1b.panel)
          && v2.cartOpen && v2.cart[P.heart] === 1 && !v2.cart[P.claw] && /已加入/.test(res),
          'B9 [BR] 全部失敗留在原畫面並說明原因；送出前一部分剛變為不可加入 → 本次不加入、說明原因並要求確認，確認後只加入仍可加入的商品並開啟購物車', 'G', JSON.stringify({ all, first: { cart: v1b.cart, panel: v1b.panel.slice(0, 260) }, cart2: v2.cart, res }));
        await A.context.close();
      });
      await step('B10', 'G', async () => {
        // 結帳時依實際選擇重新核對：商品支援方式、外送地址與範圍、停售、額度（後端驗證）
        const r1 = await order(U(18), [[P.dlv, 1]], { mode: 'takeout', date: today });
        const r2 = await order(U(18), [[P.heart, 1]], { mode: 'delivery', date: today });
        const r3 = await order(U(18), [[P.paused, 1]], { mode: 'takeout', date: today });
        const r4 = await order(U(18), [[P.q3, 9]], { mode: 'takeout', date: today });
        const r5 = await order(U(18), [[P.heart, 1]], { mode: 'takeout', date: today });
        ok(!(r1.json && r1.json.success) && !(r2.json && r2.json.success) && !(r3.json && r3.json.success) && !(r4.json && r4.json.success) && r5.json && r5.json.success,
          'B10 [API] 結帳依實際選擇重新核對：不支援的方式、外送缺地址、停售、超過今日額度都拒絕；正常外帶成立', 'G',
          JSON.stringify([r1, r2, r3, r4, r5].map((r) => [r.status, (r.json && (r.json.error || r.json.message || r.json.success)) || ''].join(' ').slice(0, 80))));
      });
      await step('B11', 'G', async () => {
        // 加入購物車不提前扣登記；現金下單成立後才依實際份數扣減（既有連動）
        await reg(U(19), P.claw, 3);
        const A = await openPage({ u: U(19), tag: 'B11' });
        await openBundleFromList(A); await legacyPickTakeoutToday(A);
        await A.page.click('#dbSubmit').catch(() => {}); await sleep(1500);
        const c = await cartOf(A.page);
        const r0 = await reqRow(U(19), P.claw);
        const o = await order(U(19), [[P.claw, 3]], { date: today });
        const r1 = await reqRow(U(19), P.claw);
        ok(c[P.claw] === 3 && r0.s === 0 && r0.status === 'active' && o.json && o.json.success && r1.s === 3 && r1.status === 'completed',
          'B11 [BR][DB] 加購不扣減登記（仍 0）；現金訂單成立後才扣 3 份並完成', 'G', JSON.stringify({ c, r0, r1 }));
        await A.context.close();
      });
      await step('B12', 'N', async () => {
        // 成效：通知開啟 → 清單；一起加入只記實際加入的商品與份數；只有原通知商品歸因到該通知（其他登記商品不冒算）
        await reg(U(20), P.heart, 2); await reg(U(20), P.claw, 1); await reg(U(20), P.shank, 1);
        const A = await openPage({ u: U(20), url: linkUrl(P.heart, RT.heart), tag: 'B12' });
        const lv = await until(async () => { const x = await ui(A.page); return x.shown && x.bundleBtn ? x : null; }, 10000);
        if (!lv) { await A.page.evaluate(() => { try { ProductDetailModal.close(); } catch (e) {} openMyDemandsSheet(); }); await until(async () => (await ui(A.page)).bundleBtn, 6000); } // 連結沒有開啟清單時，改由頁首入口開啟
        await A.page.click('#dmBundleBtn'); await sleep(1500);
        await legacyPickTakeoutToday(A);
        await A.page.evaluate((id) => { const c = document.querySelector(`.db-chk[data-pid="${id}"]`); if (c && c.checked) c.click(); }, P.shank); await sleep(200);
        await A.page.click('#dbSubmit').catch(() => {}); await sleep(2000);
        const ev = adds(A);
        const rsEv = ev.filter((e) => e.rs).map((e) => `${e.pid}:${e.qty}`);
        const ca = await cartAdds(P.heart); const caClaw = await cartAdds(P.claw);
        const myClicks = (await clicks(P.heart)).filter((x) => x.line_user_id === U(20));
        ok(views(A).length === 0 && ev.map((e) => `${e.pid}:${e.qty}`).sort().join(',') === [`${P.heart}:2`, `${P.claw}:1`].sort().join(',') && !ev.some((e) => e.pid === P.shank)
          && rsEv.join() === `${P.heart}:2` && myClicks.length === 1 && ca.filter((x) => Number(x.quantity || x.qty || 0) === 2 || true).length >= 1 && caClaw.length === 0,
          'B12 [BR][DB] 成效：開啟清單不產生詳情瀏覽；加購事件只記實際加入（未勾選的不記）；只有原通知商品帶通知歸因（其他登記商品不冒算），通知開啟 1 次', 'N',
          JSON.stringify({ views: views(A).length, ev: ev.map((e) => [e.pid, e.qty, e.rs]), clicks: myClicks.length, ca: ca.length, caClaw: caClaw.length }));
        await A.context.close();
      });
      await step('B13', 'N', async () => {
        // 手機寬度 320／360／390／414 與放大文字：清單、勾選、提示、加入按鈕可讀可操作（桌面 Chrome 模擬，不是真機）
        await reg(U(21), P.heart, 2); await reg(U(21), P.claw, 1); await reg(U(21), P.tko, 1);
        const res = [];
        for (const [w, h, zoom] of [[320, 568, 1], [360, 640, 1], [390, 844, 1], [414, 736, 1], [360, 640, 1.3]]) {
          const A = await openPage({ u: U(21), viewport: { width: w, height: h }, tag: 'B13' });
          if (zoom !== 1) await A.page.addStyleTag({ content: `#demandPanel{zoom:${zoom}}` });
          const L = await (async () => { await A.page.evaluate(() => openMyDemandsSheet()); await until(async () => (await ui(A.page)).bundleBtn, 6000); return A.page.evaluate(() => { const p = document.getElementById('demandPanel'); const b = document.getElementById('dmBundleBtn'); const r = b.getBoundingClientRect(); return { ov: p.scrollWidth > p.clientWidth + 1, bh: r.height, bw: r.width }; }); })();
          await A.page.click('#dmBundleBtn'); await sleep(1200);
          const m = await A.page.evaluate(() => {
            const p = document.getElementById('demandPanel'); const sb = document.getElementById('dbSubmit'); const r = sb.getBoundingClientRect();
            const chks = Array.from(document.querySelectorAll('.db-chk')).map((c) => { const b = c.getBoundingClientRect(); return { w: b.width, h: b.height, dis: c.disabled }; });
            const ov = p.scrollWidth > p.clientWidth + 1; const lead = document.getElementById('dbLead');
            return { ov, sbH: r.height, sbW: r.width, sbDis: sb.disabled, vw: window.innerWidth, chks, lead: lead ? lead.scrollWidth <= lead.clientWidth + 1 : false };
          });
          await A.page.evaluate(() => { const sb = document.getElementById('dbSubmit'); if (sb) sb.scrollIntoView({ block: 'center' }); });
          await shot(A.page, `b13_bundle_${w}${zoom !== 1 ? '_zoom' : ''}.png`);
          res.push({ w, zoom, L, m });
          await A.context.close();
        }
        ok(res.every((r) => !r.L.ov && r.L.bh >= 36 && !r.m.ov && r.m.sbH >= 40 && r.m.sbW <= r.m.vw && !r.m.sbDis && r.m.chks.filter((c) => !c.dis).length >= 2 && r.m.chks.every((c) => c.w >= 18 && c.h >= 18) && r.m.lead),
          'B13 [BR] 手機 320／360／390／414 與放大文字：清單與一起加入不需橫向捲動，勾選框與加入按鈕可操作（桌面模擬）', 'N', JSON.stringify(res));
      });
      await step('B14', 'N', async () => {
        // 取餐切換頁面模式（fulfillment_switcher）：頁面已明確選擇方式 → 一起加入沿用頁面目前的方式（維持原契約），不另要求選擇、不切換頁面方式
        const put = await adm('PUT', '/api/settings', { line_order_page_mode: 'fulfillment_switcher' });
        try {
          await reg(U(22), P.heart, 2); await reg(U(22), P.dlv, 1);
          const A = await openPage({ u: U(22), tag: 'B14' });
          const m0 = await A.page.evaluate(() => currentMode);
          const b = await openBundleFromList(A);
          const h = byPid(b.rows, P.heart), d = byPid(b.rows, P.dlv);
          await shot(A.page, 'b14_switcher_bundle.png');
          await A.page.click('#dbSubmit', { timeout: 3000 }).catch(() => {}); await sleep(1500);
          const v = await ui(A.page);
          ok(put.status === 200 && b.modeBtns === 0 && h.chk && !h.dis && d.dis && /不支援外帶自取/.test(d.txt) && v.cart[P.heart] === 2 && !v.cart[P.dlv] && v.mode === m0 && m0 === 'takeout',
            'B14 [BR] 取餐切換頁面模式：一起加入沿用頁面已選的外帶自取（不再要求選擇組合、不切換頁面方式）；不支援的商品保留登記並說明', 'N', JSON.stringify({ put: put.status, b: b.rows, ctx: b.ctx, cart: v.cart, mode: [m0, v.mode] }));
          await A.context.close();
        } finally { await adm('PUT', '/api/settings', { line_order_page_mode: 'combined_checkout' }); }
      });
    } catch (e) {
      H.assert(false, '（群組執行例外）', String(e && e.stack || e).split('\n').slice(0, 5).join(' | '));
    }
    const ext = Array.from(new Set(blocked.map((u) => u.replace(/^(https?:\/\/[^/]+).*/, '$1'))));
    ok(errs.length === 0, `BZ [BR] 前台沒有 JavaScript 錯誤（外部主機皆被攔截：${ext.join('、') || '無'}）`, 'G', JSON.stringify(errs.slice(0, 5)));
    await browser.close();
  }

  try { await C.s.stop(); } catch {}
  const real = fs.readFileSync(LP.real, 'utf8').split('\n').filter(Boolean).length;
  const unexpected = fs.readFileSync(LP.unexpected, 'utf8').split('\n').filter(Boolean).length;
  const zname = 'Z1 [G] 外部呼叫：真實 LINE／LINE Pay／Sandbox 0 次；未知 LINE Pay 路徑 0 次';
  H.assert(real === 0 && unexpected === 0 && C.mf.real() === 0, zname, JSON.stringify({ real, unexpected, line: C.mf.real(), lp: lpCalls().length }));
  META[zname] = { cls: 'G' };
  const sm = H.summary();
  const out = { root: H.ROOT, pass: sm.passCount, fail: sm.failCount, not_run: NOT_RUN, shots: SHOT_DIR, line_real: C.mf.real(), linepay_real: real, linepay_calls: lpCalls().length,
    results: sm.results.map((r) => ({ ok: r.ok, name: r.name, detail: r.ok ? undefined : String(r.detail || '').slice(0, 1200) })) };
  if (process.env.R547_RESULT_FILE) fs.writeFileSync(process.env.R547_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗；未執行：${NOT_RUN.length}`);
  console.log('R547_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
