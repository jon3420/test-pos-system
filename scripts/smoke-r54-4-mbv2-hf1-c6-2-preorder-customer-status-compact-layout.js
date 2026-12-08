#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-preorder-customer-status-compact-layout.js
// R54.4／MBV2-HF1-C6.2 PREORDER_CUSTOMER_STATUS_COMPACT_LAYOUT —— 預訂制商品狀態、移除客戶頁黃色截止框、LINE 點餐頁精簡排版。
// 同一份腳本、同一組斷言執行「上一輪交付（未修改基準）」與「候選版」：受測程式＝本腳本所在程式樹（H.ROOT）。
//
// 標籤：N＝本輪新增行為（基準預期不通過；以實測為準）｜G＝既有行為與保護（兩版都必須通過）｜D＝診斷量測（不計入通過數）
// 測試層級：真實後端＋隔離 SQLite（每次執行新建）＋真實 Chrome（Playwright，行動裝置視窗與觸控）。
//   商品狀態、休假、額度、規則一律經後台正式 API（PUT /api/settings、PATCH /api/products/:id/line-settings）設定；
//   畫面一律讀實際 DOM；送單走真實 POST /api/line-orders；不替換任何商品狀態、截止或日期判斷函式。
// 替身範圍：伺服器與瀏覽器時鐘（pc-test-clock.js／頁面 Date 位移，兩邊同一時刻）、LINE LIFF SDK（c45 FAKE_LIFF_SDK）、
//           LINE Messaging（c4-line-mock，真實呼叫必須 0）、外部網路（hf1c3-net-mock＋頁面攔截）。不是真機或真實 LINE 驗收。
// 環境變數：PCC_ONLY（只跑符合的案例 id）、PCC_RESULT_FILE、PCC_SHOT_DIR、PCC_SIDE（截圖檔名前綴，例如 base／cand）、PCC_TIMING_RUNS（預設 5）
'use strict';
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const H = require('./lib/mbv2-harness');
const C45 = require('./lib/c45-common');
let chromium = null; try { ({ chromium } = require('playwright')); } catch {}

const LIB = path.join(__dirname, 'lib');
const PC_CLOCK = path.join(LIB, 'pc-test-clock.js');
const RealDate = Date;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STORE = 'store_001';
const OUT = process.env.PCC_RESULT_FILE || '';
const SHOT = process.env.PCC_SHOT_DIR || '';
const SIDE = process.env.PCC_SIDE || 'run';
const RUNS = Math.max(1, Number(process.env.PCC_TIMING_RUNS || 5));
const ONLY = process.env.PCC_ONLY ? new RegExp(process.env.PCC_ONLY) : null;
const CF = path.join(H.tmpDir('pcc-clock'), 'clock.json');
let CLOCK = { offset_ms: 0 };
const writeClock = (o) => { CLOCK = o; fs.writeFileSync(CF, JSON.stringify(o)); };
const at = (iso) => { const t = Date.parse(iso); if (!Number.isFinite(t)) throw new Error('bad iso ' + iso); return t; };
const fakeNow = () => (Number.isFinite(CLOCK.frozen_ms) ? CLOCK.frozen_ms : RealDate.now() + (CLOCK.offset_ms || 0));
async function flow(iso) { writeClock({ offset_ms: at(iso) - RealDate.now() }); await sleep(40); }
async function freeze(iso) { writeClock({ frozen_ms: at(iso) }); await sleep(40); }
writeClock({ offset_ms: 0 });
if (SHOT) fs.mkdirSync(SHOT, { recursive: true });

const RESULTS = []; const MEASURE = {};
function rec(id, label, ok, name, detail) {
  const d = detail === undefined ? '' : (typeof detail === 'string' ? detail : JSON.stringify(detail));
  RESULTS.push({ id, label, ok: !!ok, name, detail: d.slice(0, 3000) });
  console.log(`  ${ok ? '✅' : '❌'} [${label}] ${id} ${name}${ok ? '' : '\n       ' + d.slice(0, 1200)}`);
}
async function step(id, label, name, fn) {
  if (ONLY && !ONLY.test(id)) return;
  try { const r = await fn(); rec(id, label, r && r.ok, name, r && r.detail); }
  catch (e) { rec(id, label, false, name + '（例外）', String(e && e.stack || e).split('\n').slice(0, 6).join(' | ')); }
}

const P1 = 701, P2 = 702;
const PRODUCTS = [[P1, '測試脆豬腰', 0, 'available', { quota: 50, price: 150 }], [P2, '測試鳳爪', 1, 'available', { quota: 50, price: 150 }]];
const seed = (db) => {
  const set = (k, v) => db.run('INSERT OR REPLACE INTO settings (store_id,key,value) VALUES (?,?,?)', [STORE, k, String(v)]);
  db.run('UPDATE products SET line_preorder_daily=1000, line_quota_daily=1000 WHERE id IN (?,?) AND store_id=?', [P1, P2, STORE]);
  set('line_preorder_days_limit', '14');
  set('shop_name', '測試店｜冷拌麻油腰子'); set('shop_address', '測試市測試區測試路 1 號');
  // 每週營業時間：外帶 週一～六 15:50–22:00（週日休）；外送 每天 11:00–22:00（與截圖後台相同的「外帶、外送不同」情境）
  const to = {}; ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'].forEach((k) => { to[k] = { enabled: true, open: '15:50', close: '22:00' }; }); to.sun = { enabled: false, open: '15:50', close: '22:00' };
  const dl = {}; ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].forEach((k) => { dl[k] = { enabled: true, open: '11:00', close: '22:00' }; });
  set('takeout_business_hours', JSON.stringify(to)); set('delivery_business_hours', JSON.stringify(dl));
  set('takeout_cutoff_time', '20:15'); set('delivery_cutoff_time', '20:15'); // 舊的每日截止設定（S__78413826 黃色框的 20:15 來源）
};
const srvEnv = () => ({ __nodeArgs: ['-r', PC_CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js')], PC_CLOCK_FILE: CF, TZ: 'Asia/Taipei' });
const MSPATH = path.join(H.ROOT, 'utils', 'lineMemberSession.js');
const sess = (u) => execFileSync(process.execPath, ['-r', PC_CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env, PC_CLOCK_FILE: CF } }).toString();
const norm = (s) => String(s || '').replace(/\s+/g, '');

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 預訂制商品狀態／黃色框移除／精簡排版 驗收 ══════════');
  console.log('受測程式：' + H.ROOT);
  const started = new RealDate().toISOString();
  await flow('2026-12-07T15:54:00+08:00');
  const C = await C45.boot('pcc', { products: PRODUCTS, members: 4, seed, env: srvEnv() });
  await C.restart(srvEnv()); C.tok = await H.login(C.s.base, STORE, 'pw001');
  const pub = (m, p, b) => C45.pub(C.s.base, m, p, b);
  const relogin = async () => { C.tok = await H.login(C.s.base, STORE, 'pw001'); };
  const adm = async (m, p, b) => { await relogin(); return H.api(C.s.base, C.tok, m, p, b); };
  const putSettings = (o) => adm('PUT', '/api/settings', o);
  const patchProduct = (pid, o) => adm('PATCH', `/api/products/${pid}/line-settings`, o);
  const dbq = async (sql, params) => { await sleep(150); const db = await H.openDbFile(C.dbf); try { return H.q(db, sql, params); } finally { db.close(); } };
  const ruleOn = (mode, d, t) => putSettings({ [`${mode}_preorder_cutoff_enabled`]: '1', [`${mode}_preorder_cutoff_days_before`]: String(d), [`${mode}_preorder_cutoff_time`]: t });
  const ruleOff = (mode) => putSettings({ [`${mode}_preorder_cutoff_enabled`]: '0' });
  const NORMAL = { sale_status: 'available', line_sold_out: 0, line_quota_enabled: 1, line_quota_daily: 1000, line_quota_sold: 0, line_preorder_enabled: 1, line_preorder_daily: 1000, line_preorder_sold: 0, line_takeout_enabled: 1, line_delivery_enabled: 1 };
  const BASESET = { takeout_enabled: '1', delivery_enabled: '1', takeout_allow_next_day: '1', delivery_allow_next_day: '1', line_closed_dates: '[]', line_closed_weekdays: '[]', line_preorder_days_limit: '14',
    line_order_page_mode: 'combined_checkout', line_announcement_enabled: '0' };
  async function reset() { await putSettings(BASESET); await ruleOff('takeout'); await ruleOff('delivery'); await patchProduct(P1, NORMAL); await patchProduct(P2, NORMAL); }
  let phoneSeq = 0;
  const order = (date, o = {}) => pub('POST', '/api/line-orders', {
    customer_name: o.name || '狀態測試', customer_phone: '0912' + String(345600 + (phoneSeq++ % 99)).padStart(6, '0'), order_type: o.mode || 'takeout',
    pickup_date: date, pickup_time: o.time || '20:30', payment_method: 'cash', items: [{ product_id: P1, qty: 1 }] });
  const menuP = async (pid) => ((await pub('GET', '/api/line-menu')).json.data.products || []).find((p) => p.id === pid);
  const U1 = C45.U(1);

  // 會員登記（L 案：通知分流不得改變登記份數）
  const cfgDemand = (await pub('GET', '/api/product-demand/config')).json.data;

  if (!chromium) { rec('BR0', 'G', false, '瀏覽器工具不可用', ''); }
  else {
    const browser = await chromium.launch(C45.launchOpts());
    const SKEY = 'line_member_session_' + STORE, CKEY = 'line_order_cart_' + STORE;
    const errs = [];
    const cartRaw = (o) => JSON.stringify({ version: 1, store_id: STORE, cart_created_at: fakeNow() - 600e3, cart_updated_at: fakeNow() - 600e3, cart: o.cart || { [P1]: 4 }, order_mode: o.mode || 'takeout',
      customer: { name: '狀態測試', phone: '0912345678' }, coupon_code: '', pickup_date: o.date == null ? '' : o.date, pickup_time: o.time || '', payment_method: 'cash', order_note: '' });
    async function openPage(opts = {}) {
      const vw = opts.width || 390;
      const context = await browser.newContext({ viewport: { width: vw, height: opts.height || 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: opts.dpr || 1 });
      const sessVal = opts.member ? JSON.stringify({ member_session: sess(opts.member), display_name: '測試會員', is_friend: true, expires_at: fakeNow() + 6 * 3600e3 }) : '';
      await context.addInitScript(([cf, skey, sv, ckey, cv]) => {
        window.__C45_LIFF = {}; window.__C54_POLL_MS = 600000;
        const RD = Date; window.__pcClock = cf;
        const cur = () => RD.now() + (Number((window.__pcClock || {}).offset_ms) || 0);
        class D extends RD { constructor(...a) { if (a.length === 0) super(cur()); else super(...a); } static now() { return cur(); } }
        window.Date = D;
        try { if (!sessionStorage.getItem('__pccseed')) { sessionStorage.setItem('__pccseed', '1'); if (sv) localStorage.setItem(skey, sv); if (cv) localStorage.setItem(ckey, cv); } } catch (e) {}
      }, [{ offset_ms: fakeNow() - RealDate.now() }, SKEY, sessVal, CKEY, opts.cart || '']);
      const page = await context.newPage();
      const st = { reqs: [] };
      await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
      await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
      page.on('pageerror', (e) => errs.push((opts.tag || 'page') + ':' + e.message));
      page.on('dialog', (d) => d.accept());
      page.on('request', (r) => { const u = r.url(); if (u.startsWith(C.s.base)) st.reqs.push({ t: RealDate.now(), u: u.replace(C.s.base, '').split('?')[0], m: r.method() }); });
      st.t0 = RealDate.now();
      await page.goto(opts.url || `${C.s.base}/line-order.html?store_id=${STORE}`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => typeof buildDateSelector === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 });
      await sleep(opts.wait || 1500);
      return { context, page, st };
    }
    const close = async (P) => { try { await P.context.close(); } catch {} };
    const setBrowserClock = (P) => P.page.evaluate((c) => { window.__pcClock = c; }, { offset_ms: fakeNow() - RealDate.now() });
    const shot = async (P, name, full) => { if (!SHOT) return; try { await P.page.screenshot({ path: path.join(SHOT, `${SIDE}_${name}.png`), fullPage: !!full }); } catch (e) {} };
    const card = (P, pid) => P.page.evaluate((id) => {
      const c = document.getElementById('pc-' + id); if (!c) return null;
      const row = c.querySelector('.status-row'); const sb = c.querySelector('.prod-stock-badge');
      const plus = c.querySelector('.add-btn, .qty-ctrl .plus');
      return { row: row ? row.innerText.replace(/\s+/g, '') : '', stock: sb ? sb.innerText.replace(/\s+/g, '') : '', all: c.innerText.replace(/\s+/g, ''),
        plus: !!plus && !plus.disabled, qty: (c.querySelector('.qnum') || {}).textContent || '' };
    }, pid);
    const pageText = (P) => P.page.evaluate(() => (document.getElementById('content') || document.body).innerText.replace(/\s+/g, ''));
    const bannerState = (P) => P.page.evaluate(() => {
      const el = document.getElementById('cutoffBanner');
      const vis = (e) => !!e && e.offsetParent !== null && getComputedStyle(e).display !== 'none' && e.innerText.trim() !== '';
      const txt = document.body.innerText.replace(/\s+/g, '');
      return { exists: !!el, visible: vis(el), oldText: /商品顯示今日售完|今日接單已截止（|請在購物車選擇明日取餐時間/.test(txt) };
    });
    const openCart = async (P) => { await P.page.click('#cartBar'); await sleep(1300); const go = await P.page.$('#goCheckoutBtn'); if (go && await go.isVisible() && await go.isEnabled()) await go.click(); await sleep(800); };
    const closeCart = async (P) => { await P.page.evaluate(() => { const b = document.querySelector('#cartSheet .sheet-hd .close-btn:last-child'); if (b) b.click(); }); await sleep(500); };
    const bgRefresh = async (P) => { await P.page.evaluate(async () => { try { await requestShopStatusRefresh(); } catch (e) {} }); await sleep(1500); };
    const tileState = (P) => P.page.evaluate(() => ({
      bar: ((document.getElementById('serviceStatusBar') || {}).innerText || '').replace(/\s+/g, ''),
      tiles: Array.from(document.querySelectorAll('#serviceStatusBar .ff-tile')).map((t) => ({ mode: t.dataset.mode, txt: t.innerText.replace(/\s+/g, '') })),
    }));
    const PC_ONLY = '🟢可預購', RED_GREEN = '🔴今日售完🟢可預購';
    const noRedToday = (c) => !!c && !c.row.includes('今日售完') && !c.stock.includes('今日售完');

    // ══════════ A：預訂截止關閉，既有正常販售顯示不變 ══════════
    await reset();
    await step('A1', 'G', '預訂截止關閉、外帶外送可訂今天（12/7 17:00）→ 商品卡沒有任何售完／可預購徽章、可直接加入', async () => {
      await flow('2026-12-07T17:00:00+08:00');
      const P = await openPage({ tag: 'A1' });
      try { const c1 = await card(P, P1), c2 = await card(P, P2);
        return { ok: c1.row === '' && c2.row === '' && c1.plus && c2.plus && noRedToday(c1), detail: { c1, c2 } };
      } finally { await close(P); }
    });
    await step('A2', 'G', '預訂截止關閉、今日營業時間已結束（12/7 22:30，一般當日截止）→ 維持既有「🔴 今日售完＋🟢 可預購」（不得全站隱藏紅色標示）', async () => {
      await flow('2026-12-07T22:30:00+08:00');
      const P = await openPage({ tag: 'A2' });
      try { const c1 = await card(P, P1); const m = await menuP(P1);
        return { ok: c1.row === RED_GREEN && m.takeout_sold_out_reason === 'cutoff_sold_out', detail: { c1, raw: [m.takeout_sold_out_reason, m.delivery_sold_out_reason] } };
      } finally { await close(P); }
    });

    // ══════════ B：提前 1 天截止、商品未來可訂 ══════════
    await reset(); await ruleOn('takeout', 1, '18:28'); await ruleOn('delivery', 1, '18:28');
    let Bshots = false;
    await step('B1', 'N', '提前 1 天 18:28（外帶／外送）、12/7 15:54：商品只顯示「🟢 可預購」，沒有紅色「今日售完」；仍可加入；後端原因與次日旗標不變（cutoff_sold_out／can_next_day）', async () => {
      await flow('2026-12-07T15:54:00+08:00');
      const P = await openPage({ tag: 'B1' });
      try { const c1 = await card(P, P1), c2 = await card(P, P2); const m = await menuP(P1);
        await shot(P, 'B1_top_badges'); Bshots = true;
        return { ok: c1.row === PC_ONLY && c2.row === PC_ONLY && noRedToday(c1) && noRedToday(c2) && c1.plus && m.takeout_sold_out_reason === 'cutoff_sold_out' && m.takeout_can_next_day === true,
          detail: { c1, c2, raw: [m.takeout_sold_out_reason, m.delivery_sold_out_reason, m.takeout_can_next_day, m.delivery_can_next_day] } };
      } finally { await close(P); }
    });
    await step('B2', 'N', '同上：商品詳情可開啟、沒有阻擋標籤、可加入購物車；加入後商品卡數量與徽章一致（局部更新仍只有「🟢 可預購」）', async () => {
      const P = await openPage({ tag: 'B2' });
      try {
        await P.page.click(`#pc-${P1} .prod-name`); await sleep(700);
        const d = await P.page.evaluate(() => { const o = document.querySelector('.pdm-overlay.pdm-open'); const b = o && o.querySelector('.pdm-add-btn');
          return { open: !!o, block: !!(o && o.querySelector('.pdm-badge-block')), txt: o ? o.innerText.replace(/\s+/g, '') : '', addOk: !!b && !b.disabled }; });
        if (d.addOk) { await P.page.click('.pdm-overlay.pdm-open .pdm-add-btn'); await sleep(900); }
        await P.page.evaluate(() => { try { ProductDetailModal.close(); } catch (e) {} }); await sleep(400);
        const c1 = await card(P, P1); const q = await P.page.evaluate((id) => (cart[id] || {}).qty || 0, P1);
        return { ok: d.open && !d.block && !d.txt.includes('今日售完') && d.addOk && q === 1 && c1.row === PC_ONLY && c1.qty === '1', detail: { d: { ...d, txt: d.txt.slice(0, 200) }, q, c1 } };
      } finally { await close(P); }
    });
    await step('B3', 'G', '同上：送單限制不變——今天（12/7）送單被擋（preorder_cutoff_passed）；明天（12/8）送單成功', async () => {
      const r0 = await order('2026-12-07'); const r1 = await order('2026-12-08');
      return { ok: r0.status === 403 && r0.json && r0.json.reason === 'preorder_cutoff_passed' && r1.status === 200 && r1.json && r1.json.success, detail: { today: [r0.status, r0.json && r0.json.reason], tomorrow: [r1.status, r1.json && r1.json.success] } };
    });

    // ══════════ C：提前 0 天（當日 16:30）的截止前、截止瞬間、截止後；提前多天 ══════════
    await reset(); await ruleOn('takeout', 0, '16:30'); await ruleOn('delivery', 0, '16:30');
    await step('C1', 'G', '提前 0 天 16:30、截止前（16:29:59 固定）：商品正常可訂（無徽章），今天送單成功', async () => {
      await freeze('2026-12-07T16:29:59+08:00');
      const P = await openPage({ tag: 'C1' });
      try { const c1 = await card(P, P1); const r = await order('2026-12-07', { time: '18:00' });
        return { ok: c1.row === '' && c1.plus && r.status === 200, detail: { c1, order: [r.status, r.json && (r.json.reason || r.json.success)] } };
      } finally { await close(P); }
    });
    await step('C2', 'N', '截止瞬間（16:30:00.000 固定）：只顯示「🟢 可預購」（不是今日售完），今天送單被擋（preorder_cutoff_passed）', async () => {
      await freeze('2026-12-07T16:30:00+08:00');
      const P = await openPage({ tag: 'C2' });
      try { const c1 = await card(P, P1); const r = await order('2026-12-07', { time: '18:00' });
        return { ok: c1.row === PC_ONLY && noRedToday(c1) && r.status === 403 && r.json.reason === 'preorder_cutoff_passed', detail: { c1, order: [r.status, r.json && r.json.reason] } };
      } finally { await close(P); }
    });
    await step('C3', 'N', '截止後（16:31）：只顯示「🟢 可預購」，今天送單被擋；明天送單成功', async () => {
      await flow('2026-12-07T16:31:00+08:00');
      const P = await openPage({ tag: 'C3' });
      try { const c1 = await card(P, P1); const r0 = await order('2026-12-07', { time: '18:00' }); const r1 = await order('2026-12-08', { time: '18:00' });
        return { ok: c1.row === PC_ONLY && r0.status === 403 && r1.status === 200, detail: { c1, today: [r0.status, r0.json && r0.json.reason], tmr: r1.status } };
      } finally { await close(P); }
    });
    await step('C4', 'N', '頁面停留跨過截止（16:29:50 開頁 → 16:30:05 背景刷新）：徽章由正常變為只有「🟢 可預購」，沒有今日售完', async () => {
      await flow('2026-12-07T16:29:50+08:00');
      const P = await openPage({ tag: 'C4' });
      try { const c0 = await card(P, P1);
        await flow('2026-12-07T16:30:05+08:00'); await setBrowserClock(P); await bgRefresh(P); const c1 = await card(P, P1);
        return { ok: c0.row === '' && c1.row === PC_ONLY && noRedToday(c1), detail: { c0, c1 } };
      } finally { await close(P); }
    });
    await reset(); await ruleOn('takeout', 2, '18:00'); await ruleOn('delivery', 2, '18:00');
    await step('C5', 'N', '提前 2 天 18:00、12/7 19:00：12/8、12/9 已截止 → 商品只顯示「🟢 可預購」；取餐摘要寫最早可預約 12/10，不寫「明日」；12/9 送單被擋、12/10 成功', async () => {
      await flow('2026-12-07T19:00:00+08:00');
      const P = await openPage({ tag: 'C5' });
      try { const c1 = await card(P, P1); const t = await tileState(P);
        const r9 = await order('2026-12-09'); const r10 = await order('2026-12-10');
        await shot(P, 'C5_multi_day_summary');
        return { ok: c1.row === PC_ONLY && t.bar.includes('12/10') && !t.bar.includes('明日') && r9.status === 403 && r10.status === 200,
          detail: { c1, bar: t.bar, r9: [r9.status, r9.json && r9.json.reason], r10: r10.status } };
      } finally { await close(P); }
    });

    // ══════════ D：預訂截止同時有其他原因 → 不得誤標為可購買 ══════════
    await reset(); await ruleOn('takeout', 1, '18:28'); await ruleOn('delivery', 1, '18:28');
    await flow('2026-12-07T15:54:00+08:00');
    const dCases = [
      ['D1', '真正售完（今日份數已用完）→ 維持「🔴 今日售完＋🟢 可預購」', { line_quota_daily: 5, line_quota_sold: 5 }, (c) => c.row === RED_GREEN],
      ['D2', 'LINE 售完旗標（line_sold_out=1）→ 不套用只顯示可預購（維持既有標示）', { line_sold_out: 1 }, (c) => c.row !== PC_ONLY && c.row.includes('今日售完')],
      ['D3', '人工今日完售 → 維持「今日完售」標示（可預購由既有規則決定）', { sale_status: 'sold_out_today' }, (c) => c.row.includes('今日完售') && c.row !== PC_ONLY],
      ['D4', '暫停販售 → 只顯示「暫停販售」、沒有可預購、沒有可用＋', { sale_status: 'paused' }, (c) => c.row === '暫停販售' && !c.plus],
      ['D5', '長期下架 → 只顯示「長期下架」、沒有可預購、沒有可用＋', { sale_status: 'sold_out_indefinitely' }, (c) => c.row === '長期下架' && !c.plus],
      ['D6', '預購額滿 → 顯示「預購已滿」、沒有可預購、沒有可用＋', { line_preorder_daily: 3, line_preorder_sold: 3 }, (c) => c.row === '預購已滿' && !c.plus],
    ];
    for (const [id, name, patch, check] of dCases) {
      await step(id, 'G', '提前 1 天已截止＋' + name, async () => {
        await patchProduct(P1, { ...NORMAL, ...patch });
        const P = await openPage({ tag: id });
        try { const c1 = await card(P, P1), c2 = await card(P, P2);
          // 只判斷 P1 的既有保護；對照商品 P2 的徽章屬於本輪新行為（見 B1），只記錄不判斷
          return { ok: check(c1), detail: { c1, control: c2.row } };
        } finally { await close(P); await patchProduct(P1, NORMAL); }
      });
    }

    // ══════════ E：沒有合法未來日期 → 不承諾可預購 ══════════
    const nextDays = (n) => Array.from({ length: n }, (_, i) => new Date(Date.UTC(2026, 11, 8 + i)).toISOString().slice(0, 10));
    const eCases = [
      ['E1', 'N', '未來 15 天全部休假（line_closed_dates）', { line_closed_dates: JSON.stringify(nextDays(15)) }],
      ['E2', 'N', '可提前預訂天數 0（超出預訂範圍）', { line_preorder_days_limit: '0' }],
      ['E3', 'G', '外帶、外送都不允許次日預購', { takeout_allow_next_day: '0', delivery_allow_next_day: '0' }],
    ];
    // 標籤：E1／E2 是本輪需求（沒有合法未來日期不得承諾可預購，需要檢查「是否有任何取餐方式可選」）→ N；E3 由後端既有 can_next_day 把關 → G
    for (const [id, lab, name, st] of eCases) {
      await step(id, lab, '提前 1 天已截止＋' + name + ' → 不顯示「可預購」、沒有可用＋', async () => {
        await putSettings({ ...BASESET, ...st });
        const P = await openPage({ tag: id });
        try { const c1 = await card(P, P1);
          return { ok: !c1.row.includes('可預購') && !c1.plus, detail: { c1 } };
        } finally { await close(P); await putSettings(BASESET); }
      });
    }
    await step('E4', 'N', '同 E1：沒有可訂日期時，狀態寫「今日已截止」而不是「今日售完」（預訂截止不是售完）', async () => {
      await putSettings({ ...BASESET, line_closed_dates: JSON.stringify(nextDays(15)) });
      const P = await openPage({ tag: 'E4' });
      try { const c1 = await card(P, P1); return { ok: c1.row.includes('今日已截止') && !c1.row.includes('今日售完'), detail: { c1 } }; }
      finally { await close(P); await putSettings(BASESET); }
    });

    // ══════════ F：外帶、外送設定不同／單一通路商品 ══════════
    await reset();
    await step('F1', 'G', '外帶提前 1 天已截止、外送規則關閉且可訂今天（12/7 15:54）→ 商品正常可訂，不誤標為只能預購', async () => {
      await ruleOn('takeout', 1, '18:28'); await flow('2026-12-07T15:54:00+08:00');
      const P = await openPage({ tag: 'F1' });
      try { const c1 = await card(P, P1); return { ok: c1.row === '' && c1.plus, detail: { c1 } }; } finally { await close(P); }
    });
    await step('F2', 'G', '外帶提前 1 天已截止、外送提前 0 天 18:00 尚未截止 → 商品正常可訂（外送仍可訂今天）', async () => {
      await ruleOn('takeout', 1, '18:28'); await ruleOn('delivery', 0, '18:00');
      const P = await openPage({ tag: 'F2' });
      try { const c1 = await card(P, P1); return { ok: c1.row === '' && c1.plus, detail: { c1 } }; } finally { await close(P); await ruleOff('delivery'); }
    });
    await step('F3', 'N', '外帶提前 1 天已截止、外送整個關閉 → 只顯示「🟢 可預購」', async () => {
      await putSettings({ delivery_enabled: '0' }); await ruleOn('takeout', 1, '18:28');
      const P = await openPage({ tag: 'F3' });
      try { const c1 = await card(P, P1); return { ok: c1.row === PC_ONLY && noRedToday(c1), detail: { c1 } }; } finally { await close(P); await putSettings({ delivery_enabled: '1' }); }
    });
    await step('F4', 'N', '商品只支援外送、外送提前 1 天已截止、外帶可訂今天 → 該商品只顯示「🟢 可預購」＋「僅外送」；對照商品（兩種都支援）正常可訂', async () => {
      await ruleOff('takeout'); await ruleOn('delivery', 1, '18:28'); await flow('2026-12-07T16:00:00+08:00');
      await patchProduct(P1, { ...NORMAL, line_takeout_enabled: 0 });
      const P = await openPage({ tag: 'F4' });
      try { const c1 = await card(P, P1), c2 = await card(P, P2);
        return { ok: c1.row === PC_ONLY && c1.all.includes('僅外送') && c2.row === '' && c2.plus, detail: { c1, c2 } };
      } finally { await close(P); await patchProduct(P1, NORMAL); }
    });
    await step('F5', 'G', '商品只支援外帶、外帶提前 1 天已截止且不允許次日預購 → 不顯示可預購、沒有可用＋', async () => {
      await ruleOn('takeout', 1, '18:28'); await ruleOff('delivery'); await putSettings({ takeout_allow_next_day: '0' });
      await patchProduct(P1, { ...NORMAL, line_delivery_enabled: 0 });
      const P = await openPage({ tag: 'F5' });
      try { const c1 = await card(P, P1); return { ok: !c1.row.includes('可預購') && !c1.plus, detail: { c1 } }; }
      finally { await close(P); await patchProduct(P1, NORMAL); await putSettings({ takeout_allow_next_day: '1' }); }
    });

    // ══════════ G：首次顯示、局部更新、背景刷新、詳情一致 ══════════
    await reset(); await ruleOn('takeout', 1, '18:28'); await ruleOn('delivery', 1, '18:28'); await flow('2026-12-07T15:54:00+08:00');
    await step('G1', 'N', '首次顯示 → 加入 1 份（局部更新）→ 背景刷新（requestShopStatusRefresh）→ 重新渲染菜單：每次都只有「🟢 可預購」；詳情不出現「今日售完」', async () => {
      const P = await openPage({ tag: 'G1' });
      try { const a = await card(P, P1);
        await P.page.evaluate((id) => { addCart(id); }, P1); await sleep(500); const b = await card(P, P1);
        await bgRefresh(P); const c = await card(P, P1);
        await P.page.evaluate(() => { renderMenu(); }); await sleep(300); const d = await card(P, P1);
        await P.page.click(`#pc-${P1} .prod-name`); await sleep(600);
        const dt = await P.page.evaluate(() => { const o = document.querySelector('.pdm-overlay.pdm-open'); return o ? o.innerText.replace(/\s+/g, '') : ''; });
        return { ok: [a, b, c, d].every((x) => x.row === PC_ONLY && noRedToday(x)) && b.qty === '1' && !!dt && !dt.includes('今日售完'), detail: { a, b, c, d, dt: dt.slice(0, 160) } };
      } finally { await close(P); }
    });
    await step('G2', 'G', '同一頁內商品改為暫停販售後背景刷新（菜單重抓）→ 徽章改為「暫停販售」、詳情顯示阻擋（狀態不被預訂截止掩蓋）', async () => {
      const P = await openPage({ tag: 'G2' });
      try { const a = await card(P, P1);
        await patchProduct(P1, { sale_status: 'paused' });
        await P.page.evaluate(async () => { const mr = await apiFetch('/api/line-menu').then((r) => r.json()); allProducts = mr.data.products; renderMenu(); }); await sleep(400);
        const b = await card(P, P1);
        await P.page.click(`#pc-${P1} .prod-name`); await sleep(600);
        const blk = await P.page.evaluate(() => { const o = document.querySelector('.pdm-overlay.pdm-open'); const x = o && o.querySelector('.pdm-badge-block'); return x ? x.innerText.trim() : ''; });
        // 前置狀態 a 只記錄（它的徽章屬於本輪新行為，見 G1）；判斷改為暫停販售後的標示與詳情阻擋
        return { ok: a.row.includes('可預購') && b.row === '暫停販售' && blk === '暫停販售', detail: { a, b, blk } };
      } finally { await close(P); await patchProduct(P1, NORMAL); }
    });

    // ══════════ H：舊黃色截止框在所有路徑都不再出現；正常公告與日期欄提醒仍可見 ══════════
    await reset(); await ruleOn('takeout', 1, '18:28'); await ruleOn('delivery', 1, '18:28'); await flow('2026-12-07T15:54:00+08:00');
    let Hpage = null;
    await step('H1', 'N', '顧客原選 12/7（已截止、待重選）開頁：沒有「今日接單已截止（20:15）…商品顯示今日售完／允許預約明日」框', async () => {
      const P = await openPage({ tag: 'H1', cart: cartRaw({ date: '2026-12-07', time: '16:30' }) }); Hpage = P;
      const b = await bannerState(P); await shot(P, 'H1_pending_top');
      return { ok: !b.visible && !b.oldText, detail: b };
    });
    await step('H2', 'N', '同頁：背景刷新、開購物車／前往結帳、關閉、改選日期、整頁重新整理後，舊框都不出現', async () => {
      const P = Hpage; const seen = [];
      await bgRefresh(P); seen.push(['bg', await bannerState(P)]);
      await openCart(P); seen.push(['open', await bannerState(P)]);
      await shot(P, 'H2_cart_pending_date');
      await closeCart(P); seen.push(['close', await bannerState(P)]);
      await P.page.evaluate(() => { const s = document.getElementById('pDate'); const o = Array.from(s.options).find((x) => x.value && !x.disabled); if (o) { s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); } }); await sleep(900);
      seen.push(['date', await bannerState(P)]);
      await P.page.reload({ waitUntil: 'domcontentloaded' }); await P.page.waitForFunction(() => document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }); await sleep(1500);
      seen.push(['reload', await bannerState(P)]);
      return { ok: seen.every(([, b]) => !b.visible && !b.oldText), detail: seen };
    });
    if (Hpage) await close(Hpage);
    await step('H3', 'G', '待重選狀態下日期欄提醒仍顯示（「12/7 … 已截止下單，請改選其他日期」），商品與份數保留', async () => {
      const P = await openPage({ tag: 'H3', cart: cartRaw({ date: '2026-12-07', time: '16:30' }) });
      try { await openCart(P);
        const s = await P.page.evaluate(() => ({ date: document.getElementById('pDate').value, opt: (document.getElementById('pDate').selectedOptions[0] || {}).textContent || '',
          hint: (document.getElementById('pDateCutoffHint') || {}).innerText || '', hintVis: (document.getElementById('pDateCutoffHint') || {}).style.display !== 'none', qty: (cart[701] || {}).qty }));
        return { ok: s.date === '' && /12\/7/.test(s.opt + s.hint) && /截止/.test(s.hint) && s.hintVis && s.qty === 4, detail: s };
      } finally { await close(P); }
    });
    await step('H4', 'G', '正常公告（商家公告橫幅）仍顯示', async () => {
      await putSettings({ line_announcement_enabled: '1', line_announcement_display_mode: 'banner', line_announcement_title: '本週公告測試', line_announcement_body: '感謝支持', line_announcement_type: 'general', line_announcement_start_date: '', line_announcement_end_date: '' });
      const P = await openPage({ tag: 'H4' });
      try { const t = await pageText(P); return { ok: t.includes('本週公告測試'), detail: t.slice(0, 300) }; }
      finally { await close(P); await putSettings({ line_announcement_enabled: '0' }); }
    });

    // ══════════ I：日期選擇保護（上一輪行為，本輪不得破壞）══════════
    await step('I1', 'G', '原選仍合法的 12/9：開購物車保留 12/9；已截止的 12/7 保持待選（不自動跳明日）；顧客改選 12/8＋第二個時段 → 關閉再開仍保留', async () => {
      const A = await openPage({ tag: 'I1a', cart: cartRaw({ date: '2026-12-09', time: '' }) });
      let a; try { await openCart(A); a = await A.page.evaluate(() => document.getElementById('pDate').value); } finally { await close(A); }
      const P = await openPage({ tag: 'I1b', cart: cartRaw({ date: '2026-12-07', time: '16:30' }) });
      try { await openCart(P); const p0 = await P.page.evaluate(() => document.getElementById('pDate').value);
        await P.page.selectOption('#pDate', '2026-12-08'); await sleep(1200);
        const times = await P.page.evaluate(() => Array.from(document.getElementById('pTime').options).filter((o) => o.value).map((o) => o.value));
        if (times[1]) { await P.page.selectOption('#pTime', times[1]); await sleep(300); }
        await closeCart(P); await openCart(P);
        const s = await P.page.evaluate(() => ({ d: document.getElementById('pDate').value, t: document.getElementById('pTime').value }));
        return { ok: a === '2026-12-09' && p0 === '' && s.d === '2026-12-08' && s.t === times[1], detail: { kept: a, pending: p0, s, t1: times[1] } };
      } finally { await close(P); }
    });

    // ══════════ J：新版入口、營業時間展開／收合、分類、加減、詳情 ══════════
    await reset(); await ruleOn('takeout', 1, '18:28'); await ruleOn('delivery', 1, '18:28'); await flow('2026-12-07T15:54:00+08:00');
    await step('J1', 'G', '三個入口（查詢訂單、我的訂單、我的補貨登記，會員登入時）可點擊並開啟各自畫面', async () => {
      const P = await openPage({ tag: 'J1', member: U1 });
      try { await sleep(800);
        const btn = (re) => P.page.locator('#content button.hdr-btn', { hasText: re }).first();
        const vis = await P.page.evaluate(() => Array.from(document.querySelectorAll('#content .hdr-btn')).filter((b) => b.offsetParent !== null).map((b) => b.innerText.trim()));
        await btn(/查詢訂單/).click(); await sleep(500); const q = await P.page.evaluate(() => document.getElementById('querySheet').classList.contains('show')); await P.page.evaluate(() => closeTopSheet()); await sleep(400);
        await btn(/我的訂單/).click(); await sleep(700); const o = await P.page.evaluate(() => document.getElementById('myOrdersSheet').classList.contains('show')); await P.page.evaluate(() => closeTopSheet()); await sleep(400);
        await btn(/我的補貨登記/).click(); await sleep(900); const d = await P.page.evaluate(() => { const ov = document.getElementById('demandOverlay'); return !!(ov && ov.classList.contains('show')); });
        return { ok: vis.length === 3 && q && o && d, detail: { vis, q, o, d } };
      } finally { await close(P); }
    });
    await step('J2', 'N', '營業時間：今日時段顯示；「展開」後列出週一～週日（外帶週日休息、外送每天），再點「收合」隱藏；aria-expanded 同步', async () => {
      const P = await openPage({ tag: 'J2' });
      try {
        const r = await P.page.evaluate(() => { const row = document.getElementById('shopHoursRow'); const tg = document.getElementById('shopHoursToggle');
          return { row: !!row && !row.hidden ? row.innerText.replace(/\s+/g, '') : null, tg: !!tg && !tg.hidden }; });
        if (!r.tg) return { ok: false, detail: r };
        await P.page.click('#shopHoursToggle'); await sleep(300);
        const o = await P.page.evaluate(() => ({ open: !document.getElementById('shopHoursPanel').hidden, aria: document.getElementById('shopHoursToggle').getAttribute('aria-expanded'),
          rows: Array.from(document.querySelectorAll('#shopWeekHours .lo-wk:not(.lo-wk-h)')).map((e) => e.innerText.replace(/\s+/g, '')) }));
        await shot(P, 'J2_hours_expanded');
        await P.page.click('#shopHoursToggle'); await sleep(300);
        const c = await P.page.evaluate(() => ({ open: !document.getElementById('shopHoursPanel').hidden, aria: document.getElementById('shopHoursToggle').getAttribute('aria-expanded') }));
        return { ok: /今日/.test(r.row) && /15:50/.test(r.row) && o.open && o.aria === 'true' && o.rows.length === 7 && o.rows[6].includes('休息') && o.rows[6].includes('11:00') && !c.open && c.aria === 'false', detail: { r, o, c } };
      } finally { await close(P); }
    });
    await step('J3', 'G', '分類切換篩選商品、商品卡＋開啟加購（快速模式加入 1 份）、－減少、點名稱開啟詳情', async () => {
      const P = await openPage({ tag: 'J3' });
      try {
        const cats = await P.page.evaluate(() => Array.from(document.querySelectorAll('.cat-btn')).map((b) => b.dataset.cat));
        const target = cats.find((c) => c !== 'all');
        await P.page.click(`.cat-btn[data-cat="${target}"]`); await sleep(400);
        const n1 = await P.page.evaluate(() => document.querySelectorAll('.prod-card').length);
        await P.page.click('.cat-btn[data-cat="all"]'); await sleep(400);
        const n2 = await P.page.evaluate(() => document.querySelectorAll('.prod-card').length);
        await P.page.click(`#ab-${P1}`); await sleep(700);
        const q1 = await P.page.evaluate((id) => (cart[id] || {}).qty || 0, P1);
        await P.page.click(`#pc-${P1} .qty-ctrl .minus`).catch(() => {}); await sleep(500);
        const q2 = await P.page.evaluate((id) => (cart[id] || {}).qty || 0, P1);
        await P.page.click(`#pc-${P2} .prod-name`); await sleep(600);
        const det = await P.page.evaluate(() => !!document.querySelector('.pdm-overlay.pdm-open'));
        return { ok: n1 > 0 && n1 < n2 && q1 === 1 && q2 === 0 && det, detail: { target, n1, n2, q1, q2, det } };
      } finally { await close(P); }
    });

    // ══════════ J4～J6：營業行事曆的今日時段（獨立審核發現：行事曆時段被全域關閉／每週空白擋掉）══════════
    // 營業行事曆經後台正式 API（POST /api/settings/business-calendar）建立；/shop 的 today_schedule 由後端既有優先序計算（行事曆 > 全域 > 每週）
    const hoursRow = (P) => P.page.evaluate(() => { const r = document.getElementById('shopHoursRow'), t = document.getElementById('shopHoursToggle');
      return { shown: !!r && !r.hidden, text: r && !r.hidden ? r.innerText.replace(/\s+/g, '') : '', toggle: !!t && !t.hidden, chip: ((document.getElementById('orderStatusChip') || {}).textContent || '').trim(),
        src: [shopData.takeout_status.today_schedule && shopData.takeout_status.today_schedule.source, shopData.delivery_status.today_schedule && shopData.delivery_status.today_schedule.source] }; });
    const calOn = async () => { const r = await adm('POST', '/api/settings/business-calendar', { start_date: '2026-12-07', end_date: '2026-12-07', mode: 'custom_hours', reason: '', show_reason: false,
      takeout_enabled: true, delivery_enabled: true, takeout_start_time: '18:30', takeout_end_time: '23:00', delivery_start_time: '18:30', delivery_end_time: '23:00' }); return r && r.json && r.json.data && r.json.data.id; };
    const calOff = async (id) => { if (id) await adm('DELETE', `/api/settings/business-calendar/${id}`); };
    let WEEK = null;
    await reset(); await flow('2026-12-07T19:00:00+08:00');
    { const sh = (await pub('GET', '/api/line-shop')).json.data; WEEK = { takeout_business_hours: sh.takeout_business_hours, delivery_business_hours: sh.delivery_business_hours }; }
    await step('J4', 'N', '只有營業行事曆（今日 18:30–23:00）、每週營業時間空白：營業時間列顯示「今日 18:30–23:00」、頁首「🟢 營業中」（原斷言：今日可訂）；沒有每週資料時不顯示「展開」', async () => {
      const id = await calOn(); await putSettings({ takeout_business_hours: '{}', delivery_business_hours: '{}' });
      const P = await openPage({ tag: 'J4' });
      try { const h = await hoursRow(P); return { ok: h.shown && h.text.includes('今日18:30–23:00') && h.chip.replace(/\s+/g, '') === '🟢營業中' /* BUSINESS_STATUS_LIGHT：頁首改為營業燈號（原「今日可訂」）；19:00 在行事曆 18:30–23:00 內 */ && !h.toggle && h.src[0] === 'business_calendar', detail: h }; }
      finally { await close(P); await calOff(id); await putSettings(WEEK); }
    });
    await step('J5', 'N', '外帶、外送全域關閉，營業行事曆今日單獨開放 18:30–23:00：營業時間列顯示「今日 18:30–23:00」、頁首「🟢 營業中」（原斷言：今日可訂）', async () => {
      const id = await calOn(); await putSettings({ takeout_enabled: '0', delivery_enabled: '0' });
      const P = await openPage({ tag: 'J5' });
      try { const h = await hoursRow(P); return { ok: h.shown && h.text.includes('今日18:30–23:00') && h.chip.replace(/\s+/g, '') === '🟢營業中' /* BUSINESS_STATUS_LIGHT：頁首改為營業燈號（原「今日可訂」）；19:00 在行事曆 18:30–23:00 內 */ && h.src[0] === 'business_calendar', detail: h }; }
      finally { await close(P); await calOff(id); await putSettings({ takeout_enabled: '1', delivery_enabled: '1' }); }
    });
    await step('J6', 'G', '控制：每週營業時間已填＋營業行事曆覆蓋今日 18:30–23:00 → 顯示行事曆時段「今日 18:30–23:00」，且有「展開」（每週資料）；頁首「🟢 營業中」（原斷言：今日可訂）', async () => {
      const id = await calOn();
      const P = await openPage({ tag: 'J6' });
      try { const h = await hoursRow(P); return { ok: h.shown && h.text.includes('今日18:30–23:00') && h.toggle && h.chip.replace(/\s+/g, '') === '🟢營業中' /* BUSINESS_STATUS_LIGHT：頁首改為營業燈號（原「今日可訂」）；19:00 在行事曆 18:30–23:00 內 */, detail: h }; }
      finally { await close(P); await calOff(id); }
    });
    await step('J7', 'G', '控制：每週營業時間空白、也沒有營業行事曆 → 不顯示營業時間列（不把後端預設時段當成店家設定）', async () => {
      await putSettings({ takeout_business_hours: '{}', delivery_business_hours: '{}' });
      const P = await openPage({ tag: 'J7' });
      try { const h = await hoursRow(P); return { ok: !h.shown, detail: h }; }
      finally { await close(P); await putSettings(WEEK); }
    });

    // ══════════ J8～J9：今日臨時休息優先於營業行事曆（R2 獨立複核發現）══════════
    // 後端優先序：今日臨時休息 > 營業行事曆 > 每週／固定公休；/shop 會同時回傳 is_closed_day=true、today_state=holiday 與行事曆原排程（合法組合）
    await step('J8', 'N', '營業行事曆今日 18:30–23:00＋啟用今日臨時休息：營業時間列顯示休息（不顯示 18:30–23:00）；今天送單被擋；/shop 為 holiday＋行事曆原排程', async () => {
      const id = await calOn(); await putSettings({ line_today_closed: '1', line_today_closed_date: '2026-12-07' });
      const P = await openPage({ tag: 'J8' });
      try { const h = await hoursRow(P);
        const st = await P.page.evaluate(() => [shopData.takeout_status.today_state, shopData.takeout_status.is_closed_day, shopData.takeout_status.today_schedule.source, shopData.takeout_status.today_schedule.enabled, getFulfillmentStatus('takeout').canOrderNow]);
        const r = await order('2026-12-07', { time: '20:00' });
        return { ok: h.shown && h.text.includes('休息') && !h.text.includes('18:30') && st[0] === 'holiday' && st[1] === true && st[2] === 'business_calendar' && st[4] === false && r.status !== 200,
          detail: { h, st, order: [r.status, r.json && r.json.reason] } };
      } finally { await close(P); await putSettings({ line_today_closed: '0', line_today_closed_date: '' }); await calOff(id); }
    });
    await step('J9', 'G', '解除今日臨時休息後（同一份行事曆）：營業時間恢復顯示「今日 18:30–23:00」、頁首「🟢 營業中」（原斷言：今日可訂）', async () => {
      const id = await calOn(); await putSettings({ line_today_closed: '1', line_today_closed_date: '2026-12-07' }); await putSettings({ line_today_closed: '0', line_today_closed_date: '' });
      const P = await openPage({ tag: 'J9' });
      try { const h = await hoursRow(P); return { ok: h.shown && h.text.includes('今日18:30–23:00') && h.chip.replace(/\s+/g, '') === '🟢營業中' /* BUSINESS_STATUS_LIGHT：頁首改為營業燈號（原「今日可訂」）；19:00 在行事曆 18:30–23:00 內 */, detail: h }; }
      finally { await close(P); await calOff(id); }
    });

    // ══════════ K：取餐資訊頁籤不改實際購物車 ══════════
    await reset(); await flow('2026-12-07T16:00:00+08:00');
    await step('K1', 'G', '合併點餐頁：點「外送到府」只切換查看資訊；購物車取餐方式、日期、時段、份數、保存資料都不變', async () => {
      const P = await openPage({ tag: 'K1', cart: cartRaw({ date: '2026-12-08', time: '18:00', cart: { [P1]: 3 } }) });
      try {
        const snap = () => P.page.evaluate((ck) => ({ mode: currentMode, oType: document.getElementById('oType').value, date: document.getElementById('pDate').value,
          qty: (cart[701] || {}).qty, stored: (() => { const s = JSON.parse(localStorage.getItem(ck) || '{}'); return [s.order_mode, s.pickup_date, s.pickup_time, JSON.stringify(s.cart)]; })(),
          addr: (document.getElementById('deliveryAddress') || {}).value || '' }), CKEY);
        const s0 = await snap();
        await P.page.click('#serviceStatusBar .ff-tile[data-mode="delivery"]'); await sleep(500);
        const s1 = await snap(); const v = await P.page.evaluate(() => _ffViewMode); const t = await tileState(P);
        return { ok: JSON.stringify(s0) === JSON.stringify(s1) && v === 'delivery' && /外送/.test(t.bar), detail: { s0, s1, v, bar: t.bar } };
      } finally { await close(P); }
    });
    await step('K2', 'G', '取餐切換模式（fulfillment_switcher）：點「外送到府」維持既有正式切換（currentMode／oType 變為 delivery），份數不變', async () => {
      await putSettings({ line_order_page_mode: 'fulfillment_switcher' });
      const P = await openPage({ tag: 'K2', cart: cartRaw({ date: '2026-12-08', time: '18:00', cart: { [P1]: 3 } }) });
      try { await P.page.click('#serviceStatusBar .ff-tile[data-mode="delivery"]'); await sleep(800);
        const s = await P.page.evaluate(() => ({ mode: currentMode, oType: document.getElementById('oType').value, qty: (cart[701] || {}).qty }));
        return { ok: s.mode === 'delivery' && s.oType === 'delivery' && s.qty === 3, detail: s };
      } finally { await close(P); await putSettings({ line_order_page_mode: 'combined_checkout' }); }
    });

    // ══════════ L：補貨通知三步分流（未加入 → 登記清單；加入 4 份 → 購物車仍 4 份；移除 → 登記清單）══════════
    await reset(); await flow('2026-12-07T16:00:00+08:00');
    await step('L1', 'G', '補貨通知：未加入 → 開「我的補貨登記」並定位商品；加入 4 份 → 開購物車摘要且仍為 4 份；移除 → 回到登記清單；登記份數不變、不自動進結帳', async () => {
      const reg = await pub('POST', '/api/product-demand/register', { member_session: sess(U1), product_id: P1, desired_qty: 4, fulfillment_pref: 'any', notify_consent: true, consent_mode: cfgDemand.subscribe_mode, consent_text_version: cfgDemand.consent_text_version });
      const regBefore = await dbq('SELECT desired_qty, status FROM product_demand_requests WHERE line_user_id=? AND product_id=? ORDER BY id', [U1, P1]);
      const link = `${C.s.base}/line-order.html?store_id=${STORE}&product_ref=${C45.puuid(P1)}&src=restock&m=takeout&d=2026-12-08`;
      const ui = (P) => P.page.evaluate(() => { const ov = document.getElementById('demandOverlay'); const s = (typeof _demandSheetState !== 'undefined' && _demandSheetState) || null;
        const cs = document.getElementById('cartSheet');
        return { list: !!(ov && ov.classList.contains('show')) && !!(s && s.view === 'list'), pin: Number(((document.querySelector('.dm-restock-pin') || {}).dataset || {}).pid || 0),
          cart: !!(cs && cs.classList.contains('show')), stage: typeof cartUIStage !== 'undefined' ? cartUIStage : '', qty: Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])) }; });
      const until = async (P, fn, ms = 9000) => { const t0 = RealDate.now(); for (;;) { const v = await ui(P); if (fn(v)) return v; if (RealDate.now() - t0 > ms) return v; await sleep(250); } };
      const s1P = await openPage({ tag: 'L1a', member: U1, url: link, wait: 600 });
      let s1; try { s1 = await until(s1P, (v) => v.list); } finally { await close(s1P); }
      const s2P = await openPage({ tag: 'L1b', member: U1, url: link, wait: 600, cart: cartRaw({ date: '', cart: { [P1]: 4 } }) });
      let s2; try { s2 = await until(s2P, (v) => v.cart); } finally { await close(s2P); }
      const s3P = await openPage({ tag: 'L1c', member: U1, url: link, wait: 600, cart: cartRaw({ date: '', cart: {} }) });
      let s3; try { s3 = await until(s3P, (v) => v.list); } finally { await close(s3P); }
      const regAfter = await dbq('SELECT desired_qty, status FROM product_demand_requests WHERE line_user_id=? AND product_id=? ORDER BY id', [U1, P1]);
      return { ok: reg.json && reg.json.success && s1.list && !s1.cart && s1.pin === P1 && s2.cart && !s2.list && s2.stage !== 'checkout' && s2.qty[P1] === 4 && s3.list && !s3.cart
          && JSON.stringify(regBefore) === JSON.stringify(regAfter),
        detail: { s1, s2, s3, regBefore, regAfter } };
    });

    // ══════════ M：手機寬度與放大文字 ══════════
    await reset(); await ruleOn('takeout', 1, '18:28'); await ruleOn('delivery', 1, '18:28'); await flow('2026-12-07T15:54:00+08:00');
    const layoutCheck = (P) => P.page.evaluate(() => {
      const de = document.scrollingElement || document.documentElement;
      const hOverflow = de.scrollWidth > de.clientWidth + 1;
      const trunc = []; const sel = ['#content .lo-name', '#orderStatusChip', '#content .hdr-btn', '.ff-tile-name', '.ff-tile-status', '.lo-sum-text', '.lo-today', '#shopHoursToggle', '.prod-card .badge', '.cat-btn', '.prod-name'];
      sel.forEach((q) => document.querySelectorAll(q).forEach((e) => { if (e.offsetParent === null) return; if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== 'visible') trunc.push(q + ':' + e.innerText.trim().slice(0, 12)); }));
      const rects = (q) => Array.from(document.querySelectorAll(q)).filter((e) => e.offsetParent !== null).map((e) => e.getBoundingClientRect());
      const overlap = (list) => { for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) { const a = list[i], b = list[j]; if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) return true; } return false; };
      const ov = overlap(rects('#content .hdr-btn')) || overlap(rects('.ff-tile')) || overlap([...rects('#content .lo-name'), ...rects('#orderStatusChip')]) || overlap([...rects('#shopTodayHours'), ...rects('#shopHoursToggle')]);
      const offscreen = rects('#content .hdr-btn, .ff-tile, #orderStatusChip, #shopHoursToggle').some((r) => r.right > de.clientWidth + 1 || r.left < -1);
      return { vw: de.clientWidth, hOverflow, trunc, overlap: ov, offscreen };
    });
    const bottomCheck = async (P) => { await P.page.evaluate(() => window.scrollTo(0, document.scrollingElement.scrollHeight)); await sleep(400);
      return P.page.evaluate(() => { const cards = Array.from(document.querySelectorAll('.prod-card')); const last = cards[cards.length - 1]; const bar = document.getElementById('cartBar');
        const lb = last.getBoundingClientRect().bottom; const bt = bar && !bar.classList.contains('hidden') ? bar.getBoundingClientRect().top : window.innerHeight; return { lastBottom: Math.round(lb), barTop: Math.round(bt), ok: lb <= bt + 1 }; }); };
    for (const w of [320, 360, 390, 430]) {
      await step('M' + w, 'G', `寬度 ${w}px（購物車有 4 份、會員登入、外帶外送時間不同）：無水平溢出、無文字截斷、按鈕不重疊、底部購物車列不遮住最後的商品`, async () => {
        const P = await openPage({ tag: 'M' + w, width: w, member: U1, cart: cartRaw({ date: '2026-12-08', time: '' }), dpr: 2 });
        try { await sleep(600); const l = await layoutCheck(P); await P.page.evaluate(() => window.scrollTo(0, 0)); await shot(P, `M${w}_top`);
          const b = await bottomCheck(P);
          return { ok: !l.hOverflow && l.trunc.length === 0 && !l.overlap && !l.offscreen && b.ok, detail: { l, b } };
        } finally { await close(P); }
      });
    }
    await step('M-zoom', 'G', '放大文字（390px＋頁面縮放 130%，約等於 300px 版面）：無水平溢出、無文字截斷、按鈕不重疊', async () => {
      const P = await openPage({ tag: 'Mz', width: 390, member: U1, cart: cartRaw({ date: '2026-12-08', time: '' }), dpr: 2 });
      try { await P.page.evaluate(() => { document.documentElement.style.zoom = '1.3'; }); await sleep(600);
        const l = await layoutCheck(P); await shot(P, 'Mzoom_top');
        return { ok: !l.hOverflow && l.trunc.length === 0 && !l.overlap && !l.offscreen, detail: l };
      } finally { await close(P); }
    });

    // ══════════ N：頁首占用高度、商品出現位置、請求數、開啟耗時（診斷）══════════
    await step('N1', 'D', `開啟量測（390×844、同一隔離資料庫與設定、無購物車、非會員；各 ${RUNS} 次）：第一張商品卡頂端位置、分類列位置、頁面請求數、從導航開始到第一張商品卡出現的時間`, async () => {
      const runs = [];
      for (let i = 0; i < RUNS; i++) {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
        await context.addInitScript((off) => { window.__C45_LIFF = {}; window.__C54_POLL_MS = 600000; const RD = Date; class D extends RD { constructor(...a) { if (a.length === 0) super(RD.now() + off); else super(...a); } static now() { return RD.now() + off; } } window.Date = D; }, fakeNow() - RealDate.now());
        const page = await context.newPage(); const reqs = [];
        await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
        await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
        page.on('request', (r) => { if (r.url().startsWith(C.s.base)) reqs.push(r.url().replace(C.s.base, '').split('?')[0]); });
        await page.goto(`${C.s.base}/line-order.html?store_id=${STORE}`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => { const c = document.querySelector('.prod-card'); if (!c) return false; if (!window.__pccFirst) window.__pccFirst = performance.now(); return true; }, null, { timeout: 20000, polling: 'raf' });
        await sleep(2500);
        const m = await page.evaluate(() => { const c = document.querySelector('.prod-card').getBoundingClientRect(); const cb = document.getElementById('catBar').getBoundingClientRect();
          return { firstCardTop: Math.round(c.top + window.scrollY), catBarTop: Math.round(cb.top + window.scrollY), firstMs: Math.round(window.__pccFirst), visibleCards: Array.from(document.querySelectorAll('.prod-card')).filter((e) => e.getBoundingClientRect().top < window.innerHeight).length }; });
        runs.push({ ...m, requests: reqs.length, apis: reqs.filter((u) => u.startsWith('/api/')).length, list: reqs });
        await context.close();
      }
      const med = (k) => { const a = runs.map((r) => r[k]).sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };
      MEASURE.open = { runs: runs.map(({ list, ...r }) => r), median: { firstCardTop: med('firstCardTop'), catBarTop: med('catBarTop'), firstMs: med('firstMs'), requests: med('requests'), apis: med('apis'), visibleCards: med('visibleCards') }, request_list_first_run: runs[0].list,
        method: '起點＝page.goto（導航開始，performance.now 0）；終點＝第一張 .prod-card 出現在 DOM 的第一個 animation frame（performance.now）；請求數＝導航後 4 秒內送往本機伺服器的全部請求（含 HTML、JS、CSS、API）；同一台機器、同一隔離資料庫、本機 HTTP、無網路延遲' };
      return { ok: true, detail: MEASURE.open.median };
    });
    await step('N2', 'D', '螢幕截圖：同日期／設定／商品／寬度（390px）頁面上半部（購物車有 4 份、原選日期已截止待重選）', async () => {
      if (Bshots) {} // B1 已拍攝商品徽章
      const P = await openPage({ tag: 'N2', cart: cartRaw({ date: '2026-12-07', time: '16:30' }), dpr: 2 });
      try { await shot(P, 'N2_top_pending_cart'); await shot(P, 'N2_full', true); return { ok: true, detail: 'shots' }; } finally { await close(P); }
    });

    await step('Z1', 'G', '頁面沒有 JavaScript 錯誤；真實 LINE 呼叫 0', async () => {
      const real = C.mf.real();
      return { ok: errs.length === 0 && real === 0, detail: { errs: errs.slice(0, 10), real } };
    });
    await browser.close();
  }
  await C.s.stop();
  const sum = (lab) => { const r = RESULTS.filter((x) => !lab || x.label === lab); return { total: r.length, pass: r.filter((x) => x.ok).length, fail: r.filter((x) => !x.ok).length }; };
  const summary = { all_counted: (() => { const r = RESULTS.filter((x) => x.label !== 'D'); return { total: r.length, pass: r.filter((x) => x.ok).length, fail: r.filter((x) => !x.ok).length }; })(), N: sum('N'), G: sum('G'), D: sum('D') };
  console.log('\n══ 合計（不含 D）：' + summary.all_counted.pass + '／' + summary.all_counted.total + '　N ' + summary.N.pass + '/' + summary.N.total + '　G ' + summary.G.pass + '/' + summary.G.total);
  if (OUT) fs.writeFileSync(OUT, JSON.stringify({ root: H.ROOT, started, finished: new RealDate().toISOString(), summary, results: RESULTS, measure: MEASURE }, null, 1));
  process.exit(summary.all_counted.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
