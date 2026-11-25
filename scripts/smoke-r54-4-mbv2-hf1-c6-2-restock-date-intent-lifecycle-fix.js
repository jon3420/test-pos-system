#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-date-intent-lifecycle-fix.js
// R54.4／MBV2-HF1-C6.2「選定供應日期保留與通知開啟生命週期補修」—— 新驗收
// 同一份腳本、同一組業務斷言：先跑未修改基準（RESTOCK_LINK_DEMAND_LIST_DEFER_FULFILLMENT_FIX），再跑修正版與候選版。
//
// 測試層級：[BR] 本機 Chrome（Playwright）實際點擊；受控回應（暫停／放行／失敗／非 JSON／逾時）；外部主機一律攔截
//           [API] 正式 HTTP 路由（隔離資料庫、現金訂單）   [DB] 直接讀資料庫檔
// 分類：N＝本輪缺口（基準應以實際日期或畫面行為失敗）；G＝既有正常行為（兩版都應通過）。
// 時鐘：瀏覽器、伺服器、資料庫皆使用同一真實時鐘（C4_CLOCK_OFFSET_MS=0）。所有日期由測試日 D（台北）推導：
//   外帶公休星期＝D＋1 的星期（因此外帶下一個可供應日＝D＋2、外送＝D＋1）；訂單一律用 D＋1／D＋2 的 12:00，不依賴執行時刻。
// 環境變數：R548_STEP（步驟名稱正規式）、R548_SHOT_DIR、R548_RESULT_FILE
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
if (process.env.C4_CLOCK_OFFSET_MS === undefined) process.env.C4_CLOCK_OFFSET_MS = '0';
require('./lib/c4-test-clock');
const C45 = require('./lib/c45-common');
const { H, STORE, U, sleep } = C45;
let chromium = null; try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }

const SHOT_DIR = process.env.R548_SHOT_DIR || H.tmpDir('r548-shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });
const ok = (cond, name, cls, detail) => H.assert(!!cond, `${name} [${cls}]`, detail);
const STEP_RE = process.env.R548_STEP ? new RegExp(process.env.R548_STEP) : null;
async function step(name, cls, fn) { if (STEP_RE && !STEP_RE.test(name)) return; try { await fn(); } catch (e) { H.assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); } }
const RealDate = Date;
const LIB = path.join(__dirname, 'lib');
const CLOCK = path.join(LIB, 'c4-test-clock.js');
const D = H.tmpDir('r548-lp');
const LP = { ctrl: path.join(D, 'ctrl.json'), state: path.join(D, 'state.json'), log: path.join(D, 'calls.jsonl'), real: path.join(D, 'real.txt'), unexpected: path.join(D, 'unexpected.txt') };
fs.writeFileSync(LP.ctrl, '{}'); fs.writeFileSync(LP.state, JSON.stringify({ tx: {} })); fs.writeFileSync(LP.log, ''); fs.writeFileSync(LP.real, ''); fs.writeFileSync(LP.unexpected, '');
const MSPATH = path.join(H.ROOT, 'utils', 'lineMemberSession.js');
const SESS = new Map();
const S = (u) => { if (!SESS.has(u)) SESS.set(u, execFileSync(process.execPath, ['-r', CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString()); return SESS.get(u); };

const P = { pre1: 961, pre2: 962, heart: 963, q3: 964, plain: 965, pre3: 966 };
const PRODUCTS = [
  [961, '測試預約滷味', 0, 'sold_out_today', { quota: 200, price: 120 }], [962, '測試預約鳳爪', 1, 'sold_out_today', { quota: 200, price: 80 }],
  [963, '測試豬心', 2, 'available', { quota: 200, price: 150 }], [964, '測試限量品', 3, 'available', { quota: 3, price: 50 }],
  [965, '測試一般品', 4, 'available', { quota: 200, price: 30 }], [966, '測試預約腱子', 5, 'sold_out_today', { quota: 200, price: 90 }],
];
const RT = { heart: 'r548HeartTrack0000001', pre1: 'r548Pre1Track00000001' };
const WK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const dow = (ds) => new RealDate(Date.parse(ds + 'T12:00:00+08:00')).getUTCDay();
const d0 = C45.twDate(0), d1 = C45.twDate(1), d2 = C45.twDate(2), d3 = C45.twDate(3);
const allDay = {}; WK.forEach((k) => { allDay[k] = { enabled: true, open: '00:00', close: '23:59' }; });
const tkoHours = JSON.parse(JSON.stringify(allDay)); tkoHours[WK[dow(d1)]] = { enabled: false, open: '00:00', close: '23:59' }; // 外帶 D＋1 公休
const seed = (db) => {
  const set = (k, v) => db.run('INSERT OR REPLACE INTO settings (store_id,key,value) VALUES (?,?,?)', [STORE, k, String(v)]);
  set('line_payment_linepay_enabled', '0');
  db.run("UPDATE products SET line_preorder_daily=2000 WHERE store_id='store_001' AND id BETWEEN 961 AND 966");
};
const envFor = () => ({ __nodeArgs: ['-r', CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), '-r', path.join(LIB, 'c54-linepay-mock.js')],
  C4_CLOCK_OFFSET_MS: '0', C51_LINEPAY_CTRL: LP.ctrl, C51_LINEPAY_STATE: LP.state, C51_LINEPAY_LOG: LP.log, C51_LINEPAY_REAL: LP.real, C53_LINEPAY_UNEXPECTED: LP.unexpected });

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 選定供應日期保留與通知開啟生命週期 驗收 ══════════');
  console.log('受測程式：' + H.ROOT + `\nD=${d0}（外帶公休：${WK[dow(d1)]}＝D＋1）`);
  const C = await C45.boot('r548', { products: PRODUCTS, takeoutHours: tkoHours, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout' }, seed, env: envFor() });
  const dbq = async (sql, params) => { await sleep(150); for (let i = 0; ; i++) { let db = null; try { db = await H.openDbFile(C.dbf); return H.q(db, sql, params); } catch (e) { if (i > 5) throw e; await sleep(300); } finally { try { if (db) db.close(); } catch {} } } };
  const editDb = async (fn) => { await C.s.stop(); await sleep(300); try { const db = await H.openDbFile(C.dbf); try { fn(db); H.saveDbFile(db, C.dbf); } finally { db.close(); } } finally { await C.restart(envFor()); C.tok = await H.login(C.s.base, STORE, 'pw001'); } };
  await editDb((db) => {
    const now = new RealDate().toISOString().replace('T', ' ').slice(0, 19);
    for (const [k, pid] of [['heart', P.heart], ['pre1', P.pre1]]) {
      db.run(`INSERT INTO restock_notify_batches (batch_uuid, store_id, product_id, product_uuid, product_name_snapshot, fulfillment_mode, supply_date, notice_kind, message_text, link_url, message_hash, status, confirmed_at, completed_at, tracking_id)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ['00000000-0000-4000-9548-' + String(pid).padStart(12, '0'), STORE, pid, C45.puuid(pid), 'snap', 'takeout', d0, 'restock', 'msg', 'https://example.invalid/', 'h' + pid, 'completed', now, now, RT[k]]);
    }
  });
  const adm = (m, p, b) => H.api(C.s.base, C.tok, m, p, b);
  const pub = (m, p, b) => C45.pub(C.s.base, m, p, b);
  const reg = async (u, pid, qty) => { const r = await pub('POST', '/api/product-demand/register', { member_session: S(u), product_id: pid, desired_qty: qty, fulfillment_pref: 'any' }); if (!r.json || !r.json.success) throw new Error('reg ' + pid + ' ' + r.text.slice(0, 200)); };
  const clicks = async (pid) => dbq('SELECT line_user_id FROM restock_notify_clicks WHERE store_id=? AND product_id=? ORDER BY id', [STORE, pid]);
  // orders：order_mode（外帶／外送）、pickup_time（"YYYY-MM-DD HH:MM"，日期為訂單唯一日期來源）、items（JSON）
  const ordersOf = async (phone) => (await dbq("SELECT uuid, order_mode, pickup_time, items, status FROM orders WHERE customer_phone LIKE ? ORDER BY created_at", ['%' + phone.slice(-8)]))
    .map((o) => ({ uuid: o.uuid, order_type: /delivery/.test(o.order_mode) ? 'delivery' : (/takeout|pickup/.test(o.order_mode) ? 'takeout' : o.order_mode), pickup_date: String(o.pickup_time || '').slice(0, 10), pickup_time: String(o.pickup_time || '').slice(11, 16), status: o.status, items: o.items }));
  const itemsOf = async (uuid) => { const o = (await dbq('SELECT items FROM orders WHERE uuid=?', [uuid]))[0]; let arr = []; try { arr = JSON.parse(o.items || '[]'); } catch (e) {} return arr.map((x) => ({ product_id: x.product_id ?? x.id, qty: x.qty ?? x.quantity })); };
  const linkUrl = (pid, rt) => `${C.s.base}/line-order.html?store_id=${STORE}&product_ref=${C45.puuid(pid)}&src=restock${rt ? '&rt=' + rt : ''}`;
  const pageUrl = () => `${C.s.base}/line-order.html?store_id=${STORE}`;

  if (!chromium) { ok(false, 'BR0 瀏覽器工具不可用', 'G'); }
  else {
    const browser = await chromium.launch(C45.launchOpts());
    const errs = []; const blocked = [];
    const SKEY = 'line_member_session_' + STORE, CKEY = 'line_order_cart_' + STORE;
    const sessVal = (u) => JSON.stringify({ member_session: S(u), display_name: '測試會員', is_friend: true, expires_at: RealDate.now() + 6 * 3600e3 });
    const shot = async (page, name) => { try { await page.screenshot({ path: path.join(SHOT_DIR, name) }); } catch (e) {} };
    const until = async (fn, ms = 8000) => { const t0 = Date.now(); for (;;) { let v = null; try { v = await fn(); } catch (e) { v = null; } if (v) return v; if (Date.now() - t0 > ms) return null; await sleep(150); } };
    async function openPage(opts = {}) {
      const context = await browser.newContext({ viewport: opts.viewport || { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      await context.addInitScript(([skey, sess, ckey, cartv, mode]) => {
        window.__C45_LIFF = {}; window.__C54_POLL_MS = 600000;
        try { if (!sessionStorage.getItem('__r548seed')) { sessionStorage.setItem('__r548seed', '1'); if (sess) localStorage.setItem(skey, sess); if (cartv) localStorage.setItem(ckey, cartv); if (mode) localStorage.setItem(ckey, JSON.stringify({ version: 1, store_id: 'store_001', cart: {}, order_mode: mode, cart_created_at: Date.now(), cart_updated_at: Date.now() })); } } catch (e) {}
      }, [SKEY, opts.u ? sessVal(opts.u) : '', CKEY, opts.cart || '', opts.mode || '']);
      const page = await context.newPage();
      const st = { events: [], held: [], hold: null, track: 0, orders: 0 };
      await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
      await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => { blocked.push(route.request().url().slice(0, 80)); return route.abort(); });
      await page.route(/\/api\//, async (route) => { if (st.hold && st.hold(route.request())) { st.held.push(route); return; } return route.continue(); });
      page.on('pageerror', (e) => errs.push((opts.tag || 'page') + ':' + e.message));
      page.on('dialog', (dl) => dl.accept());
      page.on('request', (r) => {
        const u = r.url();
        if (/\/api\/product-demand\/track\/open/.test(u)) st.track++;
        if (/\/api\/line-orders(\?|$)/.test(u) && r.method() === 'POST') st.orders++;
        if (/\/api\/analytics\/events/.test(u) && r.method() === 'POST') { try { const b = JSON.parse(r.postData() || '{}'); st.events.push({ name: b.event_name, pid: Number(b.product_id), qty: Number(b.quantity) }); } catch (e) {} }
      });
      if (opts.url !== null) {
        await page.goto(opts.url || pageUrl(), { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => typeof openProductDetail === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {});
        await sleep(opts.wait || 2500);
      }
      return { context, page, st };
    }
    const release = async (A, how) => { for (const h of A.st.held.splice(0)) { try { if (how) await how(h); else await h.continue(); } catch (e) {} } };
    // 購物車實際狀態：模式、日期（值與畫面文字）、時段、商品、保存資料
    const cartState = (page) => page.evaluate((ckey) => {
      const pd = document.getElementById('pDate'); const pt = document.getElementById('pTime');
      let stored = null; try { stored = JSON.parse(localStorage.getItem(ckey) || 'null'); } catch (e) {}
      const box = Array.from(document.querySelectorAll('.date-intent-box')).find((b) => b.offsetParent !== null && b.getBoundingClientRect().height > 0) || null;
      return { mode: currentMode, date: pd ? pd.value : '', dateText: pd && pd.selectedOptions[0] ? pd.selectedOptions[0].textContent.trim() : '', time: pt ? pt.value : '',
        times: pt ? Array.from(pt.options).filter((o) => o.value && !o.disabled).length : 0,
        cart: Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])), cartOpen: !!document.getElementById('cartSheet')?.classList.contains('show'),
        stage: document.getElementById('checkoutStage') && !document.getElementById('checkoutStage').hidden && getComputedStyle(document.getElementById('checkoutStage')).display !== 'none' ? 'checkout' : 'cart',
        stored: stored ? { date: stored.pickup_date, mode: stored.order_mode, intent: stored.date_intent || null, cart: stored.cart } : null,
        box: box ? box.innerText.replace(/\s+/g, ' ') : '', boxBtns: box ? Array.from(box.querySelectorAll('button')).map((b) => b.textContent.trim()) : [] };
    }, CKEY);
    const ui = (page) => page.evaluate(() => { const ov = document.getElementById('demandOverlay'); const shown = !!(ov && ov.classList.contains('show'));
      return { shown, view: (typeof _demandSheetState !== 'undefined' && _demandSheetState) ? _demandSheetState.view : null, restock: !!(typeof _demandSheetState !== 'undefined' && _demandSheetState && _demandSheetState.restock),
        rows: shown ? Array.from(document.querySelectorAll('#dmList .dm-list-item')).map((r) => Number(r.dataset.pid)) : [], pin: !!document.getElementById('dmRestockBadge'),
        notice: !!document.getElementById('restockNotice'), noticeBtn: !!document.getElementById('restockOpenListBtn'), detail: !!document.querySelector('.pdm-overlay.pdm-open'),
        cartOpen: !!document.getElementById('cartSheet')?.classList.contains('show') }; });
    const bundle = (page) => page.evaluate(() => ({ dates: Array.from(document.querySelectorAll('.db-date-btn')).map((b) => b.getAttribute('data-date')),
      rows: Array.from(document.querySelectorAll('.db-row')).map((r) => ({ pid: Number(r.dataset.pid), chk: r.querySelector('input').checked, dis: r.querySelector('input').disabled, txt: r.innerText.replace(/\s+/g, ' ') })),
      submitDisabled: !!(document.getElementById('dbSubmit') || {}).disabled, ctx: ((document.getElementById('dbCtx') || {}).innerText || '').replace(/\s+/g, ' ') }));
    const openBundle = async (A) => { await A.page.evaluate(() => openMyDemandsSheet()); await until(async () => A.page.evaluate(() => !!document.getElementById('dmBundleBtn')), 6000); await A.page.click('#dmBundleBtn'); await sleep(1500); return bundle(A.page); };
    const pickDateAndAdd = async (A, ds) => { if (await A.page.$(`.db-date-btn[data-date="${ds}"]`)) { await A.page.click(`.db-date-btn[data-date="${ds}"]`); await sleep(400); } await A.page.click('#dbSubmit', { timeout: 3000 }).catch(() => {}); await sleep(2500); };
    const adds = (A) => A.st.events.filter((e) => e.name === 'add_to_cart');
    const views = (A) => A.st.events.filter((e) => e.name === 'view_item');
    const lbl = (ds) => { const [, m, d] = ds.split('-').map(Number); return `${m}/${d}`; };

    try {
      // ═════ 缺口 A：選定供應日期保留到購物車 ═════
      await step('A1', 'N', async () => {
        await reg(U(1), P.pre1, 2);
        const A = await openPage({ u: U(1), mode: 'takeout', tag: 'A1' });
        const b = await openBundle(A);
        await pickDateAndAdd(A, d1);
        const s = await until(async () => { const x = await cartState(A.page); return x.cartOpen ? x : null; }, 6000) || await cartState(A.page);
        await shot(A.page, 'a1_takeout_pick_d1_cart.png');
        ok(b.dates.includes(d1) && b.dates.includes(d2) && s.cart[P.pre1] === 2 && s.mode === 'takeout' && s.date !== d2 && s.stored && s.stored.date !== d2
          && (s.stored.intent && s.stored.intent.date === d1) && new RegExp(lbl(d1)).test(s.box) && /外送/.test(s.box) && s.boxBtns.length >= 2,
          `A1 [BR] 原模式外帶、選外送可用的較早日期 D＋1（${d1}）：加入後購物車保留 D＋1（不改成 D＋2、不偷改成外送），並提示此日期可用外送、提供調整入口`, 'N', JSON.stringify({ dates: b.dates, s }));
        // 顧客按提示改為外送 → 日期仍是 D＋1，時段可選
        const sw = await A.page.$('.date-intent-box button[data-intent-mode="delivery"]');
        if (sw) { await sw.click(); await sleep(2500); }
        const s2 = await cartState(A.page);
        await shot(A.page, 'a1_after_switch_delivery.png');
        ok(sw && s2.mode === 'delivery' && s2.date === d1 && s2.times > 0 && !s2.box && s2.stored.date === d1 && s2.stored.mode === 'delivery',
          'A1b [BR] 按「改為外送」：取餐方式改為外送、日期維持 D＋1、時段可選，提示消失；保存資料同步', 'N', JSON.stringify(s2));
        // 切回外帶：同日期不可用 → 提示調整、不默默換日
        await A.page.evaluate(() => selectFulfillmentMode('takeout')); await sleep(2500);
        const s3 = await cartState(A.page);
        await shot(A.page, 'a7_switch_back_takeout_conflict.png');
        ok(s3.mode === 'takeout' && s3.date !== d2 && s3.date === '' && new RegExp(lbl(d1)).test(s3.box) && s3.stored.intent && s3.stored.intent.date === d1,
          'A7b [BR] 切換取餐方式、同日期不可用（外帶 D＋1 公休）：保留 D＋1 並提示調整，不默默換成 D＋2；未調整前沒有可送出的日期', 'N', JSON.stringify(s3));
        // 改選日期入口：顧客明確改日 → 採用外帶可用日期
        const pk = await A.page.$('.date-intent-box button[data-intent-action="pick-date"]');
        if (pk) { await pk.click(); await sleep(2000); }
        const s4 = await cartState(A.page);
        ok(pk && s4.mode === 'takeout' && s4.date === d2 && !s4.box && s4.times > 0 && !(s4.stored.intent),
          'A7c [BR] 按「改選日期」：由顧客明確改用外帶可用日期（D＋2），提示消失、日期意圖清除', 'N', JSON.stringify(s4));
        await A.context.close();
      });
      await step('A2', 'N', async () => {
        await reg(U(2), P.pre1, 1);
        const A = await openPage({ u: U(2), mode: 'delivery', tag: 'A2' });
        const b = await openBundle(A);
        await pickDateAndAdd(A, d2);
        const s = await until(async () => { const x = await cartState(A.page); return x.cartOpen && x.date ? x : null; }, 6000) || await cartState(A.page);
        await shot(A.page, 'a2_delivery_pick_d2_cart.png');
        ok(b.dates.includes(d2) && s.cart[P.pre1] === 1 && s.mode === 'delivery' && s.date === d2 && s.times > 0 && s.stored.date === d2 && s.stored.mode === 'delivery',
          `A2 [BR] 原模式外送、選較晚日期 D＋2（${d2}）：加入後購物車保留 D＋2（不改成 D＋1），外送該日可用、時段可選`, 'N', JSON.stringify(s));
        // A5：關閉再開、繼續選購返回、前往結帳
        await A.page.evaluate(() => closeSheet('cartSheet')); await sleep(500);
        await A.page.evaluate(() => openCartSheet()); await sleep(2000);
        const r1 = await cartState(A.page);
        await A.page.evaluate(() => { const b2 = document.getElementById('continueShoppingBtn'); if (b2) b2.click(); }); await sleep(600);
        await A.page.evaluate((id) => addCart(id), P.plain); await sleep(500);
        await A.page.evaluate(() => openCartSheet()); await sleep(2000);
        const r2 = await cartState(A.page);
        await A.page.evaluate(() => { const g = document.getElementById('goCheckoutBtn'); if (g && !g.disabled) g.click(); }); await sleep(1500);
        const r3 = await cartState(A.page);
        ok([r1, r2, r3].every((x) => x.date === d2 && x.mode === 'delivery') && r2.cart[P.plain] === 1 && r3.stage === 'checkout',
          'A5 [BR] 關閉再開購物車、繼續選購（再加一般品）後返回、前往結帳：日期一律 D＋2、方式外送', 'N', JSON.stringify({ r1: [r1.date, r1.mode], r2: [r2.date, r2.mode, r2.cart], r3: [r3.date, r3.stage] }));
        // A6：重新整理還原
        await A.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(3500);
        await A.page.evaluate(() => openCartSheet()); await sleep(2500);
        const r4 = await cartState(A.page);
        await shot(A.page, 'a6_reload_restore.png');
        ok(r4.date === d2 && r4.mode === 'delivery' && r4.cart[P.pre1] === 1 && r4.cart[P.plain] === 1,
          'A6 [BR] 重新整理還原購物車：日期仍 D＋2、方式外送、商品與份數正確（不無提示改日）', 'N', JSON.stringify(r4));
        // A7a：切換到外帶，同日期（D＋2）外帶可用 → 保留
        await A.page.evaluate(() => selectFulfillmentMode('takeout')); await sleep(2500);
        const r5 = await cartState(A.page);
        ok(r5.mode === 'takeout' && r5.date === d2 && r5.times > 0 && !r5.box,
          'A7a [BR] 切換取餐方式、同日期可用（外帶 D＋2）：日期保留 D＋2，時段重新載入', 'G', JSON.stringify(r5)); // 基準因外帶第一個可用日恰為 D＋2 而通過 → 如實歸 G
        // A9：店家讓 D＋2 失效（指定店休日）→ 重新整理：提示重新確認、不默默換日、不能送出該日
        const put = await adm('PUT', '/api/settings', { line_closed_dates: JSON.stringify([d2]) });
        try {
          await A.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(3500);
          await A.page.evaluate(() => openCartSheet()); await sleep(2500);
          const r6 = await cartState(A.page);
          await shot(A.page, 'a9_date_invalidated.png');
          const apiTry = await pub('POST', '/api/line-orders', { customer_name: '驗收', customer_phone: '0937000001', order_type: 'takeout', pickup_date: d2, pickup_time: '12:00', payment_method: 'cash', items: [{ product_id: P.pre1, qty: 1 }], member_session: S(U(2)) });
          ok(put.status === 200 && r6.date !== d1 && r6.date !== C45.twDate(3) && r6.date === '' && new RegExp(lbl(d2)).test(r6.box) && /重新/.test(r6.box) && r6.boxBtns.length >= 1 && !(apiTry.json && apiTry.json.success),
            'A9 [BR][API] 店家把所選日期設為店休：重新整理後提示重新確認日期並提供入口、不默默改成其他日期；後端拒絕以失效日期送單', 'N', JSON.stringify({ put: put.status, r6, api: apiTry.status }));
        } finally { await adm('PUT', '/api/settings', { line_closed_dates: '[]' }); }
        await A.context.close();
      });
      await step('A3', 'G', async () => {
        // 選定日期與原模式相容（外帶、D＋2）：正常加入；經實際畫面結帳送出 → 訂單日期、方式、商品、份數正確
        await reg(U(3), P.pre2, 2);
        const A = await openPage({ u: U(3), mode: 'takeout', tag: 'A3' });
        await openBundle(A); await pickDateAndAdd(A, d2);
        const s = await until(async () => { const x = await cartState(A.page); return x.cartOpen && x.date ? x : null; }, 6000) || await cartState(A.page);
        await A.page.evaluate(() => { const g = document.getElementById('goCheckoutBtn'); if (g && !g.disabled) g.click(); }); await sleep(1500);
        const phone = '0938000003';
        await A.page.fill('#cName', '日期驗收'); await A.page.fill('#cPhone', phone);
        await A.page.evaluate(() => { const t = document.getElementById('pTime'); const o = Array.from(t.options).find((x) => x.value && !x.disabled && x.value >= '12:00') || Array.from(t.options).find((x) => x.value && !x.disabled); if (o) { t.value = o.value; t.dispatchEvent(new Event('change')); } const c = document.querySelector('.pay-btn[data-code="cash"]'); if (c) c.click(); });
        const fin = await cartState(A.page);
        await A.page.click('#subBtn').catch(() => {}); await sleep(4000);
        const o = await until(async () => { const r = await ordersOf(phone); return r.length ? r : null; }, 8000) || [];
        const it = o[0] ? await itemsOf(o[0].uuid) : [];
        await shot(A.page, 'a3_checkout_submitted.png');
        // 訂單成立後：不把舊日期意圖帶到下一張購物車
        const after = await A.page.evaluate((k) => { let st = null; try { st = JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) {} return { mem: (typeof _cartDateIntent === 'undefined') ? null : _cartDateIntent, stored: st && st.date_intent ? st.date_intent : null }; }, CKEY);
        ok(s.mode === 'takeout' && s.date === d2 && o.length === 1 && o[0].order_type === 'takeout' && o[0].pickup_date === d2 && o[0].pickup_time === fin.time
          && it.length === 1 && Number(it[0].product_id) === P.pre2 && Number(it[0].qty) === 2 && !after.mem && !after.stored,
          'A3 [BR][API][DB] 選定日期與原模式相容（外帶 D＋2）：正常加入；實際畫面結帳送出後，成立訂單的方式、日期、時段、商品與份數與顧客最後確認內容一致；訂單成立後沒有殘留日期意圖', 'G', JSON.stringify({ s: [s.mode, s.date], fin: [fin.mode, fin.date, fin.time], o, it, after }));
        await A.context.close();
      });
      await step('A4', 'G', async () => {
        // 只有一個供應日期（兩種方式同為 D＋1？外帶 D＋1 公休 → 以今日可售商品：兩方式皆今日）：不增加確認步驟、日期正確
        await reg(U(4), P.heart, 1);
        const A = await openPage({ u: U(4), mode: 'takeout', tag: 'A4' });
        const b = await openBundle(A);
        const h = b.rows.find((r) => r.pid === P.heart) || {};
        await A.page.click('#dbSubmit', { timeout: 3000 }).catch(() => {}); await sleep(2500);
        const s = await cartState(A.page);
        ok(b.dates.length === 0 && h.chk && !b.submitDisabled && s.cart[P.heart] === 1 && s.date === d0 && s.mode === 'takeout',
          'A4 [BR] 只有一個供應日期（今日）：不出現日期選擇、直接加入；購物車日期為今日、方式不變', 'G', JSON.stringify({ b: { dates: b.dates, ctx: b.ctx }, s }));
        await A.context.close();
      });
      await step('A8', 'N', async () => {
        // 已有商品且顧客已選日期（D＋3）的購物車：一起加入（需預約商品）後，原日期與商品不被覆蓋
        await reg(U(5), P.pre3, 1);
        const A = await openPage({ u: U(5), mode: 'delivery', tag: 'A8' });
        await A.page.evaluate((id) => addCart(id), P.plain); await sleep(400);
        await A.page.evaluate(() => openCartSheet()); await sleep(2000);
        await A.page.evaluate((ds) => { const pd = document.getElementById('pDate'); pd.value = ds; pd.dispatchEvent(new Event('change')); }, d3); await sleep(1500);
        await A.page.evaluate(() => closeSheet('cartSheet')); await sleep(400);
        const s0 = await cartState(A.page);
        const b = await openBundle(A);
        await A.page.click('#dbSubmit', { timeout: 3000 }).catch(() => {}); await sleep(2500);
        const s = await cartState(A.page);
        ok(s0.date === d3 && /依購物車/.test(b.ctx) && s.cart[P.plain] === 1 && s.cart[P.pre3] === 1 && s.date === d3 && s.mode === 'delivery' && s.stored.date === d3,
          'A8 [BR] 已有商品、已選日期（D＋3）的購物車：一起加入需預約的登記商品後，購物車日期仍是 D＋3、既有商品與方式不變', 'N', JSON.stringify({ s0: [s0.date, s0.mode], ctx: b.ctx, s }));
        await A.context.close();
      });
      await step('A10', 'G', async () => {
        // 日期／時段回應交錯：較舊的 timeslots 回應晚到，不覆蓋顧客最新選擇
        // 與缺口 A 無關的既有競態防護：今日可售商品、外送模式（基準與修正版的日期都是今日）
        const A = await openPage({ u: U(6), mode: 'delivery', tag: 'A10' });
        await A.page.evaluate((id) => { addCart(id); openCartSheet(); }, P.heart); await sleep(2500);
        A.st.hold = (r) => /\/api\/line-orders\/timeslots\?mode=takeout/.test(r.url());
        await A.page.evaluate(() => { selectFulfillmentMode('takeout'); }); await sleep(600);
        A.st.hold = null;
        await A.page.evaluate(() => { selectFulfillmentMode('delivery'); }); await sleep(2500);
        await release(A, (h) => h.continue()); await sleep(2500);
        const s = await cartState(A.page);
        const tOpt = await A.page.evaluate(() => (document.getElementById('timeLabel') || {}).textContent || '');
        ok(s.mode === 'delivery' && s.date === d0 && s.times > 0 && /外送/.test(tOpt) && s.stored.mode === 'delivery' && s.stored.date === d0,
          'A10 [BR] 切到外帶的時段回應被延遲、顧客又切回外送：晚到的外帶回應不覆蓋，最後仍是外送（今日）', 'G', JSON.stringify({ s, tOpt }));
        await A.context.close();
      });
      await step('A11', 'N', async () => {
        // 今日／預購額度與實際日期一致：購物車原本為空、日期選單停在 D＋3，一起加入「今日」可售的限量品（今日額度 3、登記 5）
        await reg(U(7), P.q3, 5);
        const A = await openPage({ u: U(7), mode: 'takeout', tag: 'A11' });
        await A.page.evaluate((ds) => { const pd = document.getElementById('pDate'); if (pd) { pd.value = ds; pd.dispatchEvent(new Event('change')); } }, d3); await sleep(1200);
        const b = await openBundle(A);
        const q = b.rows.find((r) => r.pid === P.q3) || {};
        await A.page.click('#dbSubmit', { timeout: 3000 }).catch(() => {}); await sleep(2500);
        const s = await cartState(A.page);
        const ev = adds(A).filter((e) => e.pid === P.q3).map((e) => e.qty);
        ok(/本次可加入 3 份/.test(q.txt) && /其餘 2 份需求保留/.test(q.txt) && s.cart[P.q3] === 3 && s.date === d0 && ev.join() === '3',
          'A11 [BR] 額度依實際供應日期：今日供應的限量品以今日額度驗證（只加入 3、其餘 2 保留），購物車日期為今日；加購事件只記 3 份（不以預購額度加入再只改日期）', 'N', JSON.stringify({ q: q.txt, s: [s.date, s.cart], ev }));
        await A.context.close();
      });

      // ═════ 缺口 B：通知開啟生命週期 ═════
      const refHold = (r) => /\/api\/product-demand\/product-ref/.test(r.url());
      const ensureU11 = (() => { let done = false; return async () => { if (!done) { done = true; await reg(U(11), P.heart, 2).catch(() => {}); } }; })();
      for (const [name, how, label] of [['B1', (h) => h.continue(), '成功'], ['B2a', (h) => h.fulfill({ status: 502, contentType: 'text/html', body: '<html>bad</html>' }), '失敗（502）'],
        ['B2b', (h) => h.fulfill({ status: 200, contentType: 'text/html', body: '<html>not json</html>' }), '非 JSON'], ['B2c', null, '逾時（不回應）']]) {
        await step(name, 'N', async () => {
          await ensureU11();
          const A = await openPage({ u: U(11), url: null, tag: name });
          A.st.hold = refHold;
          const c0 = (await clicks(P.heart)).length;
          await A.page.goto(linkUrl(P.heart, RT.heart), { waitUntil: 'domcontentloaded' });
          await until(async () => A.st.held.length > 0, 10000);
          await sleep(1500);
          // 顧客自行從頁首開啟「我的補貨登記」→ 主動關閉
          await A.page.evaluate(() => { const b = document.getElementById('myDemandsBtn'); if (b && b.offsetParent !== null) b.click(); else openMyDemandsSheet(); });
          const v0 = await until(async () => { const x = await ui(A.page); return x.shown && x.view === 'list' ? x : null; }, 6000) || await ui(A.page);
          await A.page.click('#dmClose').catch(() => {}); await sleep(500);
          A.st.hold = null;
          if (how) await release(A, how);
          await sleep(how ? 3500 : 8000); // 逾時：等過通知流程的 6 秒上限
          const v1 = await ui(A.page);
          const c1 = (await clicks(P.heart)).length;
          if (name === 'B1') await shot(A.page, 'b1_after_late_ref_success.png');
          ok(v0.shown && !v0.restock && !v1.shown && !v1.noticeBtn && !v1.detail && c1 === c0 && A.st.track === 0 && views(A).length === 0 && adds(A).length === 0 && A.st.orders === 0,
            `${name} [BR][DB] 商品對照回應暫停→顧客自行開清單→關閉→舊回應（${label}）：不再開啟清單、不顯示舊通知入口、不記錄通知開啟；沒有瀏覽、加購或下單事件`, 'N',
            JSON.stringify({ v0: [v0.shown, v0.restock], v1, clicks: [c0, c1], track: A.st.track, views: views(A).length }));
          if (!how) await release(A, (h) => h.continue());
          await A.context.close();
        });
      }
      await step('B3', 'G', async () => {
        await reg(U(14), P.heart, 1);
        const cb = (await clicks(P.heart)).filter((x) => x.line_user_id === U(14)).length;
        const A = await openPage({ u: U(14), url: linkUrl(P.heart, RT.heart), tag: 'B3' });
        const v = await until(async () => { const x = await ui(A.page); return x.shown && x.rows.length ? x : null; }, 10000) || await ui(A.page);
        await sleep(1200);
        const c = (await clicks(P.heart)).filter((x) => x.line_user_id === U(14)).length - cb; // 本次新增的開啟紀錄（同一 open_key 的補認重送由後端去重）
        ok(v.shown && v.restock && v.pin && A.st.track >= 1 && c === 1,
          'B3 [BR][DB] 沒有取消操作：有效通知直接開啟清單（本次通知置頂），記錄 1 次開啟', 'G', JSON.stringify({ v, track: A.st.track, c }));
        await A.context.close();
      });
      await step('B4', 'G', async () => {
        await ensureU11();
        const A = await openPage({ u: U(11), url: null, tag: 'B4' });
        A.st.hold = (r) => /\/api\/product-demand\/mine(\?|$)/.test(r.url());
        await A.page.goto(linkUrl(P.heart, ''), { waitUntil: 'domcontentloaded' });
        const v0 = await until(async () => { const x = await ui(A.page); return x.shown && x.view === 'list' ? x : null; }, 12000) || await ui(A.page);
        await A.page.click('#dmClose').catch(() => {});
        A.st.hold = null; await release(A); await sleep(2500);
        const v1 = await ui(A.page);
        ok(v0.shown && !v1.shown && !v1.detail, 'B4 [BR] 清單已開啟、本人登記仍在等待時關閉：晚到回應不重新開啟（原 A8 防護維持）', 'G', JSON.stringify({ v0: v0.shown, v1 }));
        await A.context.close();
      });
      await step('B5', 'G', async () => {
        await ensureU11();
        // 舊通知失效後，顧客主動重新開清單：正常使用
        const A = await openPage({ u: U(11), url: null, tag: 'B5' });
        A.st.hold = refHold;
        await A.page.goto(linkUrl(P.heart, ''), { waitUntil: 'domcontentloaded' });
        await until(async () => A.st.held.length > 0, 10000); await sleep(1200);
        await A.page.evaluate(() => openMyDemandsSheet()); await sleep(800);
        await A.page.click('#dmClose').catch(() => {});
        A.st.hold = null; await release(A); await sleep(3000);
        await A.page.evaluate(() => { const b = document.getElementById('myDemandsBtn'); if (b) b.click(); });
        const v = await until(async () => { const x = await ui(A.page); return x.shown && x.rows.length ? x : null; }, 6000) || await ui(A.page);
        ok(v.shown && v.rows.includes(P.heart), 'B5 [BR] 舊通知失效後，顧客主動按頁首「我的補貨登記」：清單正常開啟並顯示本人登記', 'G', JSON.stringify(v));
        await A.context.close();
      });
      await step('B6', 'G', async () => {
        await ensureU11();
        // 顧客自行開清單（新的開啟）且仍開著，舊回應先到：不覆蓋新畫面；新的登入接續紀錄不被清掉
        const A = await openPage({ u: U(11), url: null, tag: 'B6' });
        A.st.hold = refHold;
        await A.page.goto(linkUrl(P.heart, RT.heart), { waitUntil: 'domcontentloaded' });
        await until(async () => A.st.held.length > 0, 10000); await sleep(1200);
        await A.page.evaluate(() => openMyDemandsSheet()); await until(async () => (await ui(A.page)).rows.length > 0, 6000);
        const PK = 'restock_list_pending_' + STORE;
        await A.page.evaluate(([k]) => sessionStorage.setItem(k, JSON.stringify({ ref: 'newer-ref', mode: '', date: '', rt: '', at: Date.now() })), [PK]);
        const before = await ui(A.page);
        A.st.hold = null; await release(A); await sleep(3000);
        const after = await ui(A.page);
        const pend = await A.page.evaluate(([k]) => sessionStorage.getItem(k), [PK]);
        ok(before.shown && after.shown && !after.restock && after.rows.join() === before.rows.join() && /newer-ref/.test(pend || '') && A.st.track === 0,
          'B6 [BR] 顧客自行開啟的清單仍開著、舊通知回應晚到：不覆蓋目前畫面、不記錄舊通知開啟，也不清除較新的登入接續紀錄', 'G', JSON.stringify({ before, after, pend, track: A.st.track }));
        await A.context.close();
      });
      await step('B7', 'N', async () => {
        await ensureU11();
        // 等待期間：開購物車、開商品詳情、身分切換 → 舊流程不搶畫面；身分切換後不替新會員記錄舊通知開啟
        const res = {};
        for (const k of ['cart', 'detail', 'identity']) {
          const A = await openPage({ u: U(11), url: null, tag: 'B7' + k });
          A.st.hold = refHold;
          await A.page.goto(linkUrl(P.heart, RT.heart), { waitUntil: 'domcontentloaded' });
          await until(async () => A.st.held.length > 0, 10000); await sleep(1200);
          if (k === 'cart') { await A.page.evaluate((id) => { addCart(id); openCartSheet(); }, P.plain); }
          if (k === 'detail') { await A.page.evaluate((id) => openProductDetail(id), P.plain); }
          if (k === 'identity') { await A.page.evaluate(([sk, v]) => { localStorage.setItem(sk, v); window.dispatchEvent(new Event('focus')); }, [SKEY, sessVal(U(12))]); }
          await sleep(800);
          const c0 = (await clicks(P.heart)).length;
          A.st.hold = null; await release(A); await sleep(3500);
          const v = await ui(A.page); const c1 = (await clicks(P.heart)).length;
          res[k] = { shown: v.shown, cartOpen: v.cartOpen, detail: v.detail, clicks: c1 - c0, track: A.st.track };
          await A.context.close();
        }
        ok(!res.cart.shown && res.cart.cartOpen && !res.detail.shown && res.detail.detail && !res.identity.shown && res.identity.clicks === 0 && res.cart.clicks === 0 && res.detail.clicks === 0,
          'B7 [BR][DB] 等待商品對照期間開購物車／商品詳情／切換會員：舊流程不搶畫面；不在身分切換後替新會員開啟或記錄舊通知', 'N', JSON.stringify(res));
      });
      await step('B8', 'G', async () => {
        // 未登入點通知 → 合法 LINE 登入返回 → 本人清單；重新整理防重
        await reg(U(13), P.pre1, 1);
        const A = await openPage({ url: linkUrl(P.pre1, RT.pre1), tag: 'B8' });
        await until(async () => A.page.evaluate(() => !!document.getElementById('dmLoginBtn')), 10000);
        await A.page.click('#dmLoginBtn').catch(() => {}); await sleep(800);
        const redirect = await A.page.evaluate(() => sessionStorage.getItem('__c45_login_redirect') || '');
        await A.page.evaluate(([k, v]) => localStorage.setItem(k, v), [SKEY, sessVal(U(13))]);
        await A.page.goto(redirect ? redirect.replace(/^https?:\/\/[^/]+/, C.s.base) : pageUrl() + '&line_gate_return=demand', { waitUntil: 'domcontentloaded' });
        const v = await until(async () => { const x = await ui(A.page); return x.shown && x.rows.length ? x : null; }, 12000) || await ui(A.page);
        await sleep(1200);
        const c = (await clicks(P.pre1)).filter((x) => x.line_user_id === U(13)).length;
        await A.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(3500);
        const v2 = await ui(A.page); const c2 = (await clicks(P.pre1)).filter((x) => x.line_user_id === U(13)).length;
        ok(v.shown && v.pin && c === 1 && !v2.shown && c2 === 1, 'B8 [BR][DB] 未登入點通知 → LINE 登入返回：開啟本人清單並記錄 1 次；重新整理不重複', 'G', JSON.stringify({ v, c, v2: v2.shown, c2 }));
        await A.context.close();
      });
      await step('B9', 'G', async () => {
        const A = await openPage({ u: U(11), url: linkUrl(P.heart, '') + '&recovery_token=rt_fake_r548', tag: 'B9' });
        await sleep(2500); const v = await ui(A.page);
        ok(!v.shown && !v.notice && !v.detail, 'B9 [BR] Recovery 還原優先：通知不開啟清單', 'G', JSON.stringify(v));
        await A.context.close();
      });
    } catch (e) { H.assert(false, '（群組執行例外）', String(e && e.stack || e).split('\n').slice(0, 5).join(' | ')); }
    const ext = Array.from(new Set(blocked.map((u) => u.replace(/^(https?:\/\/[^/]+).*/, '$1'))));
    ok(errs.length === 0, `BZ [BR] 前台沒有 JavaScript 錯誤（外部主機皆被攔截：${ext.join('、') || '無'}）`, 'G', JSON.stringify(errs.slice(0, 5)));
    await browser.close();
  }
  try { await C.s.stop(); } catch {}
  const real = fs.readFileSync(LP.real, 'utf8').split('\n').filter(Boolean).length;
  const unexpected = fs.readFileSync(LP.unexpected, 'utf8').split('\n').filter(Boolean).length;
  H.assert(real === 0 && unexpected === 0 && C.mf.real() === 0, 'Z1 [G] 外部呼叫：真實 LINE／LINE Pay／Sandbox 0 次', JSON.stringify({ real, unexpected, line: C.mf.real() }));
  const sm = H.summary();
  const out = { root: H.ROOT, d0, pass: sm.passCount, fail: sm.failCount, shots: SHOT_DIR, results: sm.results.map((r) => ({ ok: r.ok, name: r.name, detail: r.ok ? undefined : String(r.detail || '').slice(0, 1500) })) };
  if (process.env.R548_RESULT_FILE) fs.writeFileSync(process.env.R548_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R548_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
