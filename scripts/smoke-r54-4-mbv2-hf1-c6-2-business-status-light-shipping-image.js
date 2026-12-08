#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-business-status-light-shipping-image.js
// R54.4／MBV2-HF1-C6.2 BUSINESS_STATUS_LIGHT_SHIPPING_IMAGE_UPLOAD —— 顧客點餐頁營業燈號＋冷藏宅配商品圖片來源／上傳。
// 同一份腳本、同一組斷言執行「R3 交付（未修改基準）」與「候選版」：受測程式＝本腳本所在程式樹（H.ROOT）。
//
// 標籤：N＝本輪新增行為（基準預期不通過；以實測為準）｜G＝既有行為與保護（兩版都必須通過）｜D＝診斷量測／截圖（不計入通過數）
// 測試層級：真實後端＋隔離 SQLite（每次執行新建）＋真實 Chrome（Playwright）。
//   營業時間、通路開關、行事曆、今日臨時休息、預訂截止一律經後台正式 API 設定；上傳走真實 POST /api/uploads/image；
//   宅配設定走真實後台畫面（LINE 商品管理 → 冷藏宅配商品 → 編輯宅配）與 PATCH /api/products/:id/shipping-settings；
//   畫面一律讀實際 DOM；不替換任何營業狀態、排程、上傳或儲存函式。
// 替身範圍：伺服器與瀏覽器時鐘（pc-test-clock.js／頁面 Date 位移，兩邊同一時刻）、LINE LIFF SDK（c45 FAKE_LIFF_SDK）、
//           LINE Messaging（c4-line-mock，真實呼叫必須 0）、外部網路（hf1c3-net-mock＋頁面攔截）；
//           上傳失敗／延遲以 Playwright route 攔截 /api/uploads/image、/api/products/:id 的回應（請求本身仍送到真實伺服器或直接回錯）。
// 環境變數：BLS_ONLY（只跑符合的案例 id）、BLS_RESULT_FILE、BLS_SHOT_DIR、BLS_SIDE（截圖檔名前綴，例如 base／cand）
'use strict';
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const H = require('./lib/mbv2-harness');
const C45 = require('./lib/c45-common');
let chromium = null; try { ({ chromium } = require('playwright')); } catch {}

const LIB = path.join(__dirname, 'lib');
const PC_CLOCK = path.join(LIB, 'pc-test-clock.js');
const RealDate = Date;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STORE = 'store_001';
const OUT = process.env.BLS_RESULT_FILE || '';
const SHOT = process.env.BLS_SHOT_DIR || '';
const SIDE = process.env.BLS_SIDE || 'run';
const ONLY = process.env.BLS_ONLY ? new RegExp(process.env.BLS_ONLY) : null;
const CF = path.join(H.tmpDir('bls-clock'), 'clock.json');
let CLOCK = { offset_ms: 0 };
const writeClock = (o) => { CLOCK = o; fs.writeFileSync(CF, JSON.stringify(o)); };
const at = (iso) => { const t = Date.parse(iso); if (!Number.isFinite(t)) throw new Error('bad iso ' + iso); return t; };
const fakeNow = () => (Number.isFinite(CLOCK.frozen_ms) ? CLOCK.frozen_ms : RealDate.now() + (CLOCK.offset_ms || 0));
async function flow(iso) { writeClock({ offset_ms: at(iso) - RealDate.now() }); await sleep(40); }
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

// ── 測試圖片（純 Node 產生的單色 PNG，不讀任何外部檔案）──
const CRC = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function png(w, h, rgb) {
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const row = Buffer.alloc(1 + w * 3); for (let x = 0; x < w; x++) { row[1 + x * 3] = rgb[0]; row[2 + x * 3] = rgb[1]; row[3 + x * 3] = rgb[2]; }
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const IMG_RED = png(120, 120, [220, 40, 40]), IMG_BLUE = png(120, 120, [30, 90, 220]), IMG_GREEN = png(120, 120, [30, 170, 80]), IMG_GOLD = png(120, 120, [230, 170, 20]);

const P1 = 701, P2 = 702, P3 = 703;
const PRODUCTS = [[P1, '測試脆豬腰', 0, 'available', { quota: 50, price: 150 }], [P2, '測試鳳爪', 1, 'available', { quota: 50, price: 120 }], [P3, '測試豬耳', 2, 'available', { quota: 50, price: 90 }]];
const seed = (db) => {
  const set = (k, v) => db.run('INSERT OR REPLACE INTO settings (store_id,key,value) VALUES (?,?,?)', [STORE, k, String(v)]);
  db.run('UPDATE products SET line_preorder_daily=1000, line_quota_daily=1000 WHERE store_id=?', [STORE]);
  set('line_preorder_days_limit', '14');
  set('shop_name', '測試店｜冷拌麻油腰子'); set('shop_address', '測試市測試區測試路 1 號');
  // 每週營業時間：外帶 週一～六 15:50–22:00（週日休）；外送 每天 11:00–22:00（與使用者範例「外送 11:00、外帶 15:50」相同）
  const to = {}; ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'].forEach((k) => { to[k] = { enabled: true, open: '15:50', close: '22:00' }; }); to.sun = { enabled: false, open: '15:50', close: '22:00' };
  const dl = {}; ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].forEach((k) => { dl[k] = { enabled: true, open: '11:00', close: '22:00' }; });
  set('takeout_business_hours', JSON.stringify(to)); set('delivery_business_hours', JSON.stringify(dl));
  set('takeout_prep_minutes', '15'); set('delivery_prep_minutes', '30');
  // 冷藏宅配頁開啟＋三個商品可宅配
  set('shipping_enabled', '1');
  db.run('UPDATE products SET shipping_enabled=1 WHERE store_id=? AND id IN (?,?,?)', [STORE, P1, P2, P3]);
  db.run('UPDATE products SET show_on_line=1 WHERE store_id=?', [STORE]);
};
const srvEnv = () => ({ __nodeArgs: ['-r', PC_CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js')], PC_CLOCK_FILE: CF, TZ: 'Asia/Taipei' });
const norm = (s) => String(s || '').replace(/\s+/g, '');

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 營業燈號／冷藏宅配圖片 驗收 ══════════');
  console.log('受測程式：' + H.ROOT);
  const started = new RealDate().toISOString();
  await flow('2026-12-08T08:10:00+08:00');
  const C = await C45.boot('bls', { products: PRODUCTS, members: 2, seed, env: srvEnv() });
  await C.restart(srvEnv()); C.tok = await H.login(C.s.base, STORE, 'pw001');
  const pub = (m, p, b) => C45.pub(C.s.base, m, p, b);
  const relogin = async () => { C.tok = await H.login(C.s.base, STORE, 'pw001'); };
  const adm = async (m, p, b) => { await relogin(); return H.api(C.s.base, C.tok, m, p, b); };
  const putSettings = (o) => adm('PUT', '/api/settings', o);
  const ruleOn = (mode, d, t) => putSettings({ [`${mode}_preorder_cutoff_enabled`]: '1', [`${mode}_preorder_cutoff_days_before`]: String(d), [`${mode}_preorder_cutoff_time`]: t });
  const ruleOff = (mode) => putSettings({ [`${mode}_preorder_cutoff_enabled`]: '0' });
  const BASESET = { takeout_enabled: '1', delivery_enabled: '1', takeout_allow_next_day: '1', delivery_allow_next_day: '1', line_closed_dates: '[]', line_closed_weekdays: '[]', line_preorder_days_limit: '14',
    line_order_page_mode: 'combined_checkout', line_announcement_enabled: '0', line_today_closed: '0', line_today_closed_date: '' };
  let WEEK = null;
  async function reset() { await putSettings(BASESET); await ruleOff('takeout'); await ruleOff('delivery'); if (WEEK) await putSettings(WEEK); }
  { const sh = (await pub('GET', '/api/line-shop')).json.data; WEEK = { takeout_business_hours: sh.takeout_business_hours, delivery_business_hours: sh.delivery_business_hours }; }
  const calOn = async (date, t = ['18:30', '23:00'], d = ['18:30', '23:00'], extra = {}) => { const r = await adm('POST', '/api/settings/business-calendar', { start_date: date, end_date: date, mode: 'custom_hours', reason: '', show_reason: false,
    takeout_enabled: true, delivery_enabled: true, takeout_start_time: t[0], takeout_end_time: t[1], delivery_start_time: d[0], delivery_end_time: d[1], ...extra }); return r && r.json && r.json.data && r.json.data.id; };
  const calOff = async (id) => { if (id) await adm('DELETE', `/api/settings/business-calendar/${id}`); };
  let phoneSeq = 0;
  const order = (date, o = {}) => pub('POST', '/api/line-orders', {
    customer_name: o.name || '燈號測試', customer_phone: '0912' + String(445600 + (phoneSeq++ % 99)).padStart(6, '0'), order_type: o.mode || 'takeout',
    pickup_date: date, pickup_time: o.time || '20:30', payment_method: 'cash', items: [{ product_id: P1, qty: 1 }] });

  if (!chromium) { rec('BR0', 'G', false, '瀏覽器工具不可用', ''); }
  else {
    const browser = await chromium.launch(C45.launchOpts());
    const CKEY = 'line_order_cart_' + STORE;
    const errs = [];
    const cartRaw = (o) => JSON.stringify({ version: 1, store_id: STORE, cart_created_at: fakeNow() - 600e3, cart_updated_at: fakeNow() - 600e3, cart: o.cart || { [P1]: 2 }, order_mode: o.mode || 'takeout',
      customer: { name: '燈號測試', phone: '0912345678' }, coupon_code: '', pickup_date: o.date == null ? '' : o.date, pickup_time: o.time || '', payment_method: 'cash', order_note: '' });
    async function openPage(opts = {}) {
      const context = await browser.newContext({ viewport: { width: opts.width || 390, height: opts.height || 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: opts.dpr || 1 });
      await context.addInitScript(([cf, ckey, cv]) => {
        window.__C45_LIFF = {}; window.__C54_POLL_MS = 600000;
        const RD = Date; window.__pcClock = cf;
        const cur = () => RD.now() + (Number((window.__pcClock || {}).offset_ms) || 0);
        class D extends RD { constructor(...a) { if (a.length === 0) super(cur()); else super(...a); } static now() { return cur(); } }
        window.Date = D;
        try { if (!sessionStorage.getItem('__blsseed')) { sessionStorage.setItem('__blsseed', '1'); if (cv) localStorage.setItem(ckey, cv); } } catch (e) {}
      }, [{ offset_ms: fakeNow() - RealDate.now() }, CKEY, opts.cart || '']);
      const page = await context.newPage();
      const st = { reqs: [] };
      await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
      await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
      page.on('pageerror', (e) => errs.push((opts.tag || 'page') + ':' + e.message));
      page.on('dialog', (d) => d.accept());
      page.on('request', (r) => { const u = r.url(); if (u.startsWith(C.s.base)) st.reqs.push({ t: RealDate.now(), u: u.replace(C.s.base, '').split('?')[0], m: r.method() }); });
      await page.goto(opts.url || `${C.s.base}/line-order.html?store_id=${STORE}`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => typeof buildDateSelector === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 });
      await sleep(opts.wait == null ? 1200 : opts.wait);
      st.loadedAt = RealDate.now();
      return { context, page, st };
    }
    const close = async (P) => { try { await P.context.close(); } catch {} };
    const setBrowserClock = (P) => P.page.evaluate((c) => { window.__pcClock = c; }, { offset_ms: fakeNow() - RealDate.now() });
    const shot = async (P, name, full, clip) => { if (!SHOT) return; try { await P.page.screenshot({ path: path.join(SHOT, `${SIDE}_${name}.png`), fullPage: !!full, clip }); } catch (e) {} };
    const chip = (P) => P.page.evaluate(() => { const c = document.getElementById('orderStatusChip');
      return c ? { text: (c.textContent || '').replace(/\s+/g, ''), biz: c.dataset.biz || '', hidden: !!c.hidden, aria: c.getAttribute('aria-label') || '', cls: c.className } : null; });
    const GREEN = '🟢營業中', YELLOW = '🟡即將營業', RED = '🔴未營業';
    const shopReqs = (P, since) => P.st.reqs.filter((r) => r.u === '/api/line-shop' && r.t >= since).length;
    const blData = (P) => P.page.evaluate(() => shopData.business_light || null);
    // 一次開頁讀燈號（附後端唯讀資料與今日接單狀態，供報告佐證「燈號與接單能力分開」）
    const lightAt = async (iso, tag, extra) => {
      await flow(iso);
      const P = await openPage({ tag });
      try {
        const c = await chip(P);
        const ctx = await P.page.evaluate(() => ({ bl: shopData.business_light || null, to: shopData.takeout_status.today_state, dl: shopData.delivery_status.today_state,
          toReason: shopData.takeout_status.today_reason, canNowTo: getFulfillmentStatus('takeout').canOrderNow, canNowDl: getFulfillmentStatus('delivery').canOrderNow,
          preTo: getFulfillmentStatus('takeout').canPreorderFutureDays, preDl: getFulfillmentStatus('delivery').canPreorderFutureDays,
          sum: ((document.querySelector('.lo-sum-text') || {}).textContent || '').trim() }));
        if (extra) await extra(P);
        return { c, ctx };
      } finally { await close(P); }
    };

    // ══════════ L：營業燈號三態（2026-12-08 週二；外帶 15:50–22:00、外送 11:00–22:00）══════════
    await reset();
    await step('L1', 'N', '08:10（外送 11:00、外帶 15:50 都未開始，今天仍有營業時段）→「🟡 即將營業」，圖示與文字同時呈現、aria-label 含文字', async () => {
      const r = await lightAt('2026-12-08T08:10:00+08:00', 'L1', (P) => shot(P, 'L1_soon_top', false, { x: 0, y: 0, width: 390, height: 330 }));
      return { ok: r.c && r.c.text === YELLOW && !r.c.hidden && /即將營業/.test(r.c.aria), detail: r };
    });
    await step('L2', 'N', '11:30（外送已開始、外帶未開始）→ 整體「🟢 營業中」', async () => {
      const r = await lightAt('2026-12-08T11:30:00+08:00', 'L2', (P) => shot(P, 'L2_open_top', false, { x: 0, y: 0, width: 390, height: 330 }));
      return { ok: r.c && r.c.text === GREEN, detail: r };
    });
    await step('L3', 'N', '22:30（外帶、外送今天都已結束）→「🔴 未營業」', async () => {
      const r = await lightAt('2026-12-08T22:30:00+08:00', 'L3', (P) => shot(P, 'L3_closed_top', false, { x: 0, y: 0, width: 390, height: 330 }));
      return { ok: r.c && r.c.text === RED, detail: r };
    });
    await step('L4', 'N', '其中一種通路關閉：外送關閉 12:00 →🟡（外帶 15:50 才開始）；外帶關閉 12:00 →🟢（外送營業中）；兩種都關閉 12:00 →🔴', async () => {
      await putSettings({ delivery_enabled: '0' }); const a = await lightAt('2026-12-08T12:00:00+08:00', 'L4a');
      await putSettings({ delivery_enabled: '1', takeout_enabled: '0' }); const b = await lightAt('2026-12-08T12:00:00+08:00', 'L4b');
      await putSettings({ delivery_enabled: '0', takeout_enabled: '0' }); const c = await lightAt('2026-12-08T12:00:00+08:00', 'L4c');
      await putSettings({ delivery_enabled: '1', takeout_enabled: '1' });
      return { ok: a.c.text === YELLOW && b.c.text === GREEN && c.c.text === RED, detail: { a: a.c, b: b.c, c: c.c } };
    });
    await step('L5', 'N', '今日臨時休息（12:00，外送原本營業中）→🔴；解除今日臨時休息後恢復🟢', async () => {
      await putSettings({ line_today_closed: '1', line_today_closed_date: '2026-12-08' }); const a = await lightAt('2026-12-08T12:00:00+08:00', 'L5a');
      await putSettings({ line_today_closed: '0', line_today_closed_date: '' }); const b = await lightAt('2026-12-08T12:00:00+08:00', 'L5b');
      return { ok: a.c.text === RED && b.c.text === GREEN && a.ctx.to === 'holiday', detail: { a, b } };
    });
    await step('L6', 'N', '營業行事曆今日 18:30–23:00 覆蓋每週排程：17:00 →🟡（每週外送 11:00–22:00 不再適用）、19:00 →🟢、22:30 →🟢；同時啟用今日臨時休息 →🔴（休息優先）；解除後恢復🟢', async () => {
      const id = await calOn('2026-12-08');
      try {
        const a = await lightAt('2026-12-08T17:00:00+08:00', 'L6a'), b = await lightAt('2026-12-08T19:00:00+08:00', 'L6b'), c = await lightAt('2026-12-08T22:30:00+08:00', 'L6c');
        await putSettings({ line_today_closed: '1', line_today_closed_date: '2026-12-08' }); const d = await lightAt('2026-12-08T19:00:00+08:00', 'L6d');
        await putSettings({ line_today_closed: '0', line_today_closed_date: '' }); const e = await lightAt('2026-12-08T19:00:00+08:00', 'L6e');
        return { ok: a.c.text === YELLOW && b.c.text === GREEN && c.c.text === GREEN && d.c.text === RED && e.c.text === GREEN, detail: { a: a.c, b: b.c, c: c.c, d: d.c, e: e.c, bl: a.ctx.bl } };
      } finally { await calOff(id); }
    });
    await step('L7', 'N', '每週營業時間空白、只有營業行事曆（今日 18:30–23:00）：12:00 →🟡、19:00 →🟢、23:30 →🔴', async () => {
      const id = await calOn('2026-12-08'); await putSettings({ takeout_business_hours: '{}', delivery_business_hours: '{}' });
      try {
        const a = await lightAt('2026-12-08T12:00:00+08:00', 'L7a'), b = await lightAt('2026-12-08T19:00:00+08:00', 'L7b'), c = await lightAt('2026-12-08T23:30:00+08:00', 'L7c');
        return { ok: a.c.text === YELLOW && b.c.text === GREEN && c.c.text === RED, detail: { a: a.c, b: b.c, c: c.c } };
      } finally { await calOff(id); await putSettings(WEEK); }
    });
    await step('L8', 'N', '外帶、外送全域關閉，但營業行事曆今日例外開放 18:30–23:00：19:00 →🟢；17:00 →🟡', async () => {
      const id = await calOn('2026-12-08'); await putSettings({ takeout_enabled: '0', delivery_enabled: '0' });
      try { const a = await lightAt('2026-12-08T19:00:00+08:00', 'L8a'), b = await lightAt('2026-12-08T17:00:00+08:00', 'L8b');
        return { ok: a.c.text === GREEN && b.c.text === YELLOW, detail: { a: a.c, b: b.c } }; }
      finally { await calOff(id); await putSettings({ takeout_enabled: '1', delivery_enabled: '1' }); }
    });
    await step('L9', 'N', '同一營業時間條件（16:00，兩通路都在營業時段內）：預訂截止 開／關 × 允許預購 開／關 四種組合燈號都是🟢；預訂截止開啟時今日送單仍被擋（接單規則不變）', async () => {
      const rows = [];
      for (const cut of [false, true]) for (const nd of [true, false]) {
        await reset(); await putSettings({ takeout_allow_next_day: nd ? '1' : '0', delivery_allow_next_day: nd ? '1' : '0' });
        if (cut) { await ruleOn('takeout', 1, '18:28'); await ruleOn('delivery', 1, '18:28'); }
        const r = await lightAt('2026-12-08T16:00:00+08:00', `L9-${cut}-${nd}`);
        let ord = null; if (cut) { const o = await order('2026-12-08', { time: '20:30' }); ord = [o.status, o.json && o.json.reason]; }
        rows.push({ cut, nd, chip: r.c.text, to: r.ctx.to, toReason: r.ctx.toReason, ord });
      }
      await reset();
      const ok = rows.every((x) => x.chip === GREEN) && rows.filter((x) => x.cut).every((x) => x.to === 'cutoff' && x.ord && x.ord[0] === 403 && x.ord[1] === 'preorder_cutoff_passed');
      return { ok, detail: rows };
    });
    await step('L10', 'N', '今天臨時休息但允許預購未來日期 →🔴（不因可預購而顯示營業中）；取餐摘要仍說明可預約日期', async () => {
      await putSettings({ line_today_closed: '1', line_today_closed_date: '2026-12-08' });
      const r = await lightAt('2026-12-08T16:00:00+08:00', 'L10');
      await putSettings({ line_today_closed: '0', line_today_closed_date: '' });
      return { ok: r.c.text === RED && (r.ctx.preTo || r.ctx.preDl) && /可預約/.test(r.ctx.sum), detail: r };
    });
    await step('L11', 'N', '開始邊界：10:59:50 開頁為🟡，跨過 11:00:00 後自動變🟢；結束邊界：22:00:50 為🟢，跨過 22:01:00 後自動變🔴（與後端「結束分鐘之後才算結束」一致）；邊界切換不另外讀取 /api/line-shop', async () => {
      await reset();
      await flow('2026-12-08T10:59:50+08:00'); let P = await openPage({ tag: 'L11a', wait: 300 });
      let a0, a1, aReq, b0, b1, bReq;
      try { a0 = await chip(P); const t0 = RealDate.now();
        while (fakeNow() < at('2026-12-08T11:00:01+08:00')) await sleep(200);
        await sleep(400); a1 = await chip(P); aReq = shopReqs(P, t0); } finally { await close(P); }
      await flow('2026-12-08T22:00:50+08:00'); P = await openPage({ tag: 'L11b', wait: 300 });
      try { b0 = await chip(P); const t0 = RealDate.now();
        while (fakeNow() < at('2026-12-08T22:01:01+08:00')) await sleep(200);
        await sleep(400); b1 = await chip(P); bReq = shopReqs(P, t0); } finally { await close(P); }
      return { ok: a0.text === YELLOW && a1.text === GREEN && b0.text === GREEN && b1.text === RED && aReq === 0 && bReq === 0, detail: { a0: a0.text, a1: a1.text, aReq, b0: b0.text, b1: b1.text, bReq } };
    });
    await step('L12', 'N', '後端唯讀判斷與既有時間規則一致：同一排程 11:00–22:00 在 10:59／11:00／22:00／22:01 為 upcoming／open／open／ended，與 resolveFulfillmentState() 的 not_started／open／open／cutoff 邊界相同；今日臨時最後接單時間（todayCutoff 20:00）不改變燈號', async () => {
      const LO = require(path.join(H.ROOT, 'routes', 'line-orders.js'));
      if (typeof LO.resolveBusinessHoursState !== 'function') return { ok: false, detail: 'resolveBusinessHoursState 不存在' };
      const sch = { enabled: true, start: '11:00', end: '22:00', source: 'weekly_schedule' }; const ms = { enabled: true, todayCutoff: '', allowNextDay: true };
      const ci = { closed: false };
      const mins = [659, 660, 1320, 1321];
      const bl = mins.map((m) => LO.resolveBusinessHoursState('delivery', sch, ms, ci, m).state);
      const fs2 = mins.map((m) => LO.resolveFulfillmentState('delivery', sch, ms, ci, m).state);
      const withTodayCutoff = LO.resolveBusinessHoursState('delivery', sch, { ...ms, todayCutoff: '20:00' }, ci, 21 * 60).state;
      const fsTodayCutoff = LO.resolveFulfillmentState('delivery', sch, { ...ms, todayCutoff: '20:00' }, ci, 21 * 60).state;
      const hol = LO.resolveBusinessHoursState('delivery', sch, ms, { closed: true, source: 'today_closed' }, 700).state;
      const ok = JSON.stringify(bl) === JSON.stringify(['upcoming', 'open', 'open', 'ended']) && JSON.stringify(fs2) === JSON.stringify(['not_started', 'open', 'open', 'cutoff'])
        && withTodayCutoff === 'open' && fsTodayCutoff === 'cutoff' && hol === 'closed';
      return { ok, detail: { bl, fs2, withTodayCutoff, fsTodayCutoff, hol } };
    });
    await step('L13', 'N', '回到前景：10:30 開頁🟡 → 時鐘移到 11:30、觸發 visibilitychange → 經既有單一刷新入口更新為🟢（只讀 /api/line-shop 一次）', async () => {
      await flow('2026-12-08T10:30:00+08:00'); const P = await openPage({ tag: 'L13' });
      try { const a = await chip(P);
        await flow('2026-12-08T11:30:00+08:00'); await setBrowserClock(P); const t0 = RealDate.now();
        await P.page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); document.dispatchEvent(new Event('visibilitychange')); });
        await sleep(1500); const b = await chip(P); const n = shopReqs(P, t0);
        return { ok: a.text === YELLOW && b.text === GREEN && n === 1, detail: { a: a.text, b: b.text, shopReqs: n } };
      } finally { await close(P); }
    });
    await step('L14', 'N', '跨日：12/7（一）23:59:52 開頁🔴（今日都已結束）→ 過 00:00 後自動重新讀取店家狀態（一次）→ 12/8 尚未開始為🟡，business_light.date 改為 12/8', async () => {
      await flow('2026-12-07T23:59:52+08:00'); const P = await openPage({ tag: 'L14', wait: 300 });
      try { const a = await chip(P); const t0 = RealDate.now();
        while (fakeNow() < at('2026-12-08T00:00:01+08:00')) await sleep(200);
        await sleep(2000); const b = await chip(P); const n = shopReqs(P, t0); const bl = await blData(P);
        return { ok: a.text === RED && b.text === YELLOW && n === 1 && bl && bl.date === '2026-12-08', detail: { a: a.text, b: b.text, shopReqs: n, date: bl && bl.date } };
      } finally { await close(P); }
    });
    await step('L15', 'G', '點「外送／外帶」查看資訊：頁首狀態文字不變；購物車取餐方式、日期、時段、地址、份數與保存資料都不變', async () => {
      await reset(); await flow('2026-12-08T12:00:00+08:00');
      const P = await openPage({ tag: 'L15', cart: cartRaw({ date: '2026-12-09', time: '18:00', cart: { [P1]: 3 } }) });
      try {
        const snap = () => P.page.evaluate((ck) => ({ mode: currentMode, oType: document.getElementById('oType').value, date: document.getElementById('pDate').value,
          qty: (cart[701] || {}).qty, stored: (() => { const s = JSON.parse(localStorage.getItem(ck) || '{}'); return [s.order_mode, s.pickup_date, s.pickup_time, JSON.stringify(s.cart)]; })(),
          addr: (document.getElementById('deliveryAddress') || {}).value || '' }), CKEY);
        const s0 = await snap(); const c0 = await chip(P);
        await P.page.click('#serviceStatusBar .ff-tile[data-mode="delivery"]'); await sleep(500);
        const s1 = await snap(); const c1 = await chip(P);
        await P.page.click('#serviceStatusBar .ff-tile[data-mode="takeout"]'); await sleep(500);
        const s2 = await snap(); const c2 = await chip(P);
        return { ok: JSON.stringify(s0) === JSON.stringify(s1) && JSON.stringify(s0) === JSON.stringify(s2) && c0.text === c1.text && c0.text === c2.text && !!c0.text, detail: { s0, s1, s2, c: [c0.text, c1.text, c2.text] } };
      } finally { await close(P); }
    });
    await step('L16', 'N', '窄螢幕 320px 與放大文字（390px＋縮放 130%）：燈號圖示與文字完整顯示、不截斷、不超出畫面、不與店名重疊', async () => {
      await flow('2026-12-08T12:00:00+08:00');
      const check = (P) => P.page.evaluate(() => { const c = document.getElementById('orderStatusChip'); const r = c.getBoundingClientRect(); const n = document.getElementById('shopName').getBoundingClientRect();
        const de = document.scrollingElement || document.documentElement;
        return { text: c.textContent.replace(/\s+/g, ''), w: Math.round(r.width), trunc: c.scrollWidth > c.clientWidth + 1, off: r.right > de.clientWidth + 1 || r.left < -1,
          overlap: r.left < n.right - 1 && n.left < r.right - 1 && r.top < n.bottom - 1 && n.top < r.bottom - 1, hOverflow: de.scrollWidth > de.clientWidth + 1 }; });
      let a, b; let P = await openPage({ tag: 'L16a', width: 320 });
      try { a = await check(P); await shot(P, 'L16_320_top', false, { x: 0, y: 0, width: 320, height: 300 }); } finally { await close(P); }
      P = await openPage({ tag: 'L16b' });
      try { await P.page.evaluate(() => { document.documentElement.style.zoom = '1.3'; }); await sleep(500); b = await check(P); await shot(P, 'L16_zoom130_top', false, { x: 0, y: 0, width: 390, height: 360 }); } finally { await close(P); }
      const good = (x) => x.text === GREEN && !x.trunc && !x.off && !x.overlap && !x.hOverflow;
      return { ok: good(a) && good(b), detail: { a, b } };
    });
    await step('L17', 'G', '既有取餐摘要與商品標示維持（16:00、外帶外送預訂截止提前 1 天已過）：商品只顯示「🟢 可預購」，取餐摘要寫「最早可預約」', async () => {
      await reset(); await ruleOn('takeout', 1, '18:28'); await ruleOn('delivery', 1, '18:28');
      await flow('2026-12-08T16:00:00+08:00'); const P = await openPage({ tag: 'L17' });
      try { const v = await P.page.evaluate((id) => ({ row: ((document.querySelector(`#pc-${id} .status-row`) || {}).innerText || '').replace(/\s+/g, ''), sum: ((document.querySelector('.lo-sum-text') || {}).textContent || '').trim() }), P1);
        return { ok: v.row === '🟢可預購' && /最早可預約/.test(v.sum), detail: v }; }
      finally { await close(P); await reset(); }
    });
    await step('L18', 'D', '開啟量測（390px、12:00、無購物車；各 3 次）：頁面請求數、/api/line-shop 次數、第一張商品卡出現時間', async () => {
      await flow('2026-12-08T12:00:00+08:00'); const runs = [];
      for (let i = 0; i < 3; i++) {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
        await context.addInitScript((off) => { window.__C45_LIFF = {}; window.__C54_POLL_MS = 600000; const RD = Date; class D extends RD { constructor(...a) { if (a.length === 0) super(RD.now() + off); else super(...a); } static now() { return RD.now() + off; } } window.Date = D; }, fakeNow() - RealDate.now());
        const page = await context.newPage(); const reqs = [];
        await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
        await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
        page.on('request', (r) => { if (r.url().startsWith(C.s.base)) reqs.push(r.url().replace(C.s.base, '').split('?')[0]); });
        await page.goto(`${C.s.base}/line-order.html?store_id=${STORE}`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => { const c = document.querySelector('.prod-card'); if (!c) return false; if (!window.__blsFirst) window.__blsFirst = performance.now(); return true; }, null, { timeout: 20000, polling: 'raf' });
        await sleep(2500);
        const firstMs = await page.evaluate(() => Math.round(window.__blsFirst));
        runs.push({ firstMs, requests: reqs.length, shop: reqs.filter((u) => u === '/api/line-shop').length, menu: reqs.filter((u) => u === '/api/line-menu').length });
        await context.close();
      }
      MEASURE.open = runs; return { ok: true, detail: runs };
    });

    // ══════════ S：冷藏宅配商品圖片（後台真實畫面）══════════
    await reset(); await flow('2026-12-08T12:00:00+08:00');
    const upApi = async (buf, mime = 'image/png') => (await adm('POST', '/api/uploads/image', { image_base64: `data:${mime};base64,${buf.toString('base64')}` }));
    const getP = async (pid) => (await adm('GET', `/api/products/${pid}`)).json.data;
    const setMain = async (pid, url) => { const p = await getP(pid); return adm('PUT', `/api/products/${pid}`, { name: p.name, category: p.category, price: p.price, enabled: p.enabled, image: url }); };
    const shipApi = async () => ((await pub('GET', '/api/line-shipping/shop')).json.data || {});
    const shipImg = async (pid) => { const d = await shipApi(); const all = [...(d.products || []), ...(d.upsell_products || []), ...(d.upsells || [])]; const p = all.find((x) => x.id === pid); return p ? p.image : undefined; };
    // 不存在的路徑會被 SPA fallback 回傳後台首頁（200 text/html），所以「200＋image/*」才算圖片可讀取
    const fileGet = async (u) => { try { const r = await fetch(C.s.base + u); const ct = r.headers.get('content-type') || ''; return r.status === 200 && /^image\//.test(ct) ? 200 : (r.status === 200 ? 'html-fallback' : r.status); } catch { return 0; } };
    const mainA = (await upApi(IMG_RED)).json.url, mainB = (await upApi(IMG_GOLD)).json.url;
    await setMain(P1, mainA); await setMain(P2, ''); await setMain(P3, mainA);
    // LINE 外帶／外送專用圖（不得被宅配沿用或改寫）
    await adm('PATCH', `/api/products/${P1}/line-settings`, { line_image_url: '/uploads/line-only-not-exist.png' });

    const actx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await actx.addInitScript(([t]) => {
      if (!sessionStorage.getItem('__blsadm')) { localStorage.setItem('pos_store_token', t); localStorage.setItem('pos_store_info', JSON.stringify({ store_id: 'store_001', store_name: '測試' })); sessionStorage.setItem('__blsadm', '1'); }
      window.__toasts = [];
      const hook = () => { if (typeof window.showToast === 'function' && !window.showToast.__bls) { const o = window.showToast; const w = function (m, t) { window.__toasts.push([String(m), t]); return o.apply(this, arguments); }; w.__bls = true; window.showToast = w; } };
      document.addEventListener('DOMContentLoaded', () => { hook(); setInterval(hook, 200); });
    }, [C.tok]);
    const ap = await actx.newPage();
    const A = { reqs: [], errs: [], upDelay: 0, upFail: null, prodDelay: null, patchHold: null };
    ap.on('pageerror', (e) => A.errs.push(e.message)); ap.on('dialog', (d) => d.accept());
    ap.on('request', (r) => { const u = r.url(); if (u.includes('/api/')) A.reqs.push({ t: RealDate.now(), m: r.method(), u: u.replace(C.s.base, '').split('?')[0] }); });
    await ap.route('**/api/uploads/image', async (route) => {
      if (A.upFail) { const f = A.upFail; return route.fulfill({ status: f.status, contentType: 'application/json', body: JSON.stringify({ success: false, message: f.message }) }); }
      if (A.upDelay) { const ms = A.upDelay; let resp; try { resp = await route.fetch(); } catch (e) { return route.abort().catch(() => {}); } await sleep(ms); return route.fulfill({ response: resp }).catch(() => {}); }
      route.continue().catch(() => {});
    });
    await ap.route(/\/api\/products\/\d+$/, async (route) => {
      const d = A.prodDelay; const req = route.request();
      if (d && req.method() === 'GET' && req.url().endsWith('/' + d.pid)) { let resp; try { resp = await route.fetch(); } catch (e) { return route.abort().catch(() => {}); } await sleep(d.ms); return route.fulfill({ response: resp }).catch(() => {}); }
      route.continue().catch(() => {});
    });
    // R2：儲存回應延遲／失敗（請求本身仍送到真實伺服器，只延後或改寫回應）
    await ap.route(/\/api\/products\/\d+\/shipping-settings$/, async (route) => {
      const h = A.patchHold; if (!h || route.request().method() !== 'PATCH') return route.continue().catch(() => {});
      let resp; try { resp = await route.fetch(); } catch (e) { return route.abort().catch(() => {}); }
      await sleep(h.ms);
      if (h.fail === 'abort') return route.abort('failed').catch(() => {});
      if (h.fail === '500') return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ success: false, message: '測試用儲存失敗' }) }).catch(() => {});
      return route.fulfill({ response: resp }).catch(() => {});
    });
    const since = (t, m, re) => A.reqs.filter((r) => r.t >= t && r.m === m && re.test(r.u)).length;
    await ap.goto(C.s.base + '/');
    await ap.waitForFunction(() => typeof window.showPage === 'function' && typeof window.lpmSwitchTab === 'function', null, { timeout: 20000 });
    await ap.evaluate(() => showPage('line_products')); await sleep(900);
    await ap.evaluate(() => lpmSwitchTab('shipping')); await sleep(900);
    // 案例之間的隔離：前一個案例若在設定視窗開著時失敗（例如基準沒有本輪元素），先用兩版都有的「取消」關閉，避免遮罩擋住後續案例
    const ensureClosed = async () => { const open = await ap.evaluate(() => document.getElementById('shippingProductModal').classList.contains('open')); if (open) { await ap.click('#shippingProductModal .modal-footer .btn-secondary').catch(() => {}); await sleep(300); } };
    const openShip = async (pid) => { await ensureClosed(); await ap.click(`#lpm-ship-row-${pid} button[onclick^="openShippingProductModal"]`); await sleep(900); };
    const cancelShip = async () => { await ap.click('#shippingProductModal .modal-footer .btn-secondary'); await sleep(300); };
    const modal = () => ap.evaluate(() => { const g = (id) => document.getElementById(id); const img = g('shipImgPreview');
      return { open: g('shippingProductModal').classList.contains('open'), name: (g('shipSettingsProductName') || {}).textContent || '', inherit: !!(g('shipImgSrcInherit') || {}).checked, custom: !!(g('shipImgSrcCustom') || {}).checked,
        url: (g('shipImageUrl') || {}).value, label: ((g('shipImgSourceLabel') || {}).textContent || '').trim(), note: ((g('shipImgSourceNote') || {}).textContent || '').trim(),
        preview: img && img.style.display !== 'none' ? img.getAttribute('src') : '', noimg: g('shipImgNoImage') ? g('shipImgNoImage').style.display !== 'none' : null,
        hint: ((g('shipImgHint') || {}).textContent || '').trim(), hintKind: g('shipImgHint') ? g('shipImgHint').dataset.kind : '', spec: (g('shipSpec') || {}).value,
        saveDisabled: g('shipSaveBtn') ? g('shipSaveBtn').disabled : null, pickDisabled: g('shipImgPickBtn') ? g('shipImgPickBtn').disabled : null }; });
    const chooseFile = async (buf, name = 'ship.png', mime = 'image/png') => {
      const [fc] = await Promise.all([ap.waitForEvent('filechooser', { timeout: 4000 }), ap.click('#shipImgPickBtn')]);
      await fc.setFiles({ name, mimeType: mime, buffer: buf });
    };
    const waitHint = async (re, ms = 6000) => { const t0 = RealDate.now(); while (RealDate.now() - t0 < ms) { const m = await modal(); if (re.test(m.hint)) return m; await sleep(150); } return modal(); };
    const SAVE_BTN = '#shippingProductModal .modal-footer .btn-primary'; // 兩版都有的「💾 儲存宅配設定」按鈕（不依賴本輪新增的 id）
    const save = async () => { await ap.click(SAVE_BTN); await sleep(900); };
    const listCell = (pid) => ap.evaluate((id) => { const r = document.getElementById('lpm-ship-row-' + id); if (!r) return null; const img = r.querySelector('td:nth-child(2) img'); const tag = r.querySelector('.lpm-ship-imgsrc');
      return { src: img ? img.getAttribute('src') : '', tag: tag ? tag.dataset.src : '' }; }, pid);
    const ashot = async (name) => { if (!SHOT) return; try { const b = await ap.$('#shippingProductModal .modal'); if (b) await b.screenshot({ path: path.join(SHOT, `${SIDE}_${name}.png`) }); } catch (e) {} };
    // 顧客宅配頁（真實頁面）商品卡與詳情圖片
    const customerShip = async (pid, shotName) => {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      await context.addInitScript(() => { window.__C45_LIFF = {}; });
      const page = await context.newPage();
      await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
      await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
      page.on('pageerror', (e) => errs.push('ship:' + e.message));
      try {
        await page.goto(`${C.s.base}/line-shipping.html?store_id=${STORE}`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector(`.prod-card[data-pid="${pid}"]`, { timeout: 15000 });
        await sleep(600);
        const cardImg = await page.evaluate((id) => { const i = document.querySelector(`.prod-card[data-pid="${id}"] .prod-img`); return i ? i.getAttribute('src') : ''; }, pid);
        await page.click(`.prod-card[data-pid="${pid}"] .prod-name`); await sleep(700);
        const detailImg = await page.evaluate(() => { const i = document.querySelector('.pdm-overlay .pdm-imgbox img'); return i ? i.getAttribute('src') : ''; });
        if (shotName && SHOT) await page.screenshot({ path: path.join(SHOT, `${SIDE}_${shotName}.png`) });
        return { cardImg, detailImg };
      } finally { await context.close(); }
    };

    await step('S1', 'N', '未設定宅配專用圖的商品：預設選「沿用商品管理圖片」，預覽為商品管理主圖並標示「商品管理」', async () => {
      await openShip(P1); const m = await modal(); await ashot('S1_inherit');
      await cancelShip();
      return { ok: m.inherit && !m.custom && m.preview === mainA && /商品管理圖片/.test(m.label) && m.url === '', detail: m };
    });
    await step('S2', 'G', '沿用語意（後端）：宅配 API 圖片＝商品管理主圖；商品管理換圖後宅配跟著更新（不回退 LINE 外帶／外送專用圖）', async () => {
      const a = await shipImg(P1); await setMain(P1, mainB); const b = await shipImg(P1); await setMain(P1, mainA); const c = await shipImg(P1);
      return { ok: a === mainA && b === mainB && c === mainA, detail: { a, b, c } };
    });
    await step('S3', 'N', '主圖更新後重新開啟設定：沿用狀態的預覽跟著顯示新的商品管理圖片', async () => {
      await setMain(P1, mainB); await openShip(P1); const m = await modal(); await cancelShip(); await setMain(P1, mainA);
      return { ok: m.inherit && m.preview === mainB, detail: m };
    });
    let customUrl1 = '', customUrl2 = '';
    await step('S4', 'N', '選「使用宅配專用圖片」→ 選檔上傳：上傳中／成功提示、預覽與「宅配專用」標示；儲存前資料庫不變；儲存後 shipping_image_url 為上傳網址，圖片可讀取', async () => {
      await openShip(P1); await ap.click('#shipImgSrcCustom'); await sleep(200);
      const m0 = await modal();
      A.upDelay = 900; await chooseFile(IMG_BLUE, 'blue.png');
      await sleep(250); const mid = await modal();
      A.upDelay = 0; const m1 = await waitHint(/上傳成功/); await ashot('S4_custom_uploaded');
      const before = await getP(P1);
      await save(); const after = await getP(P1); customUrl1 = after.shipping_image_url;
      const st = await fileGet(customUrl1);
      return { ok: m0.custom && /請上傳/.test(m0.hint) && /上傳中/.test(mid.hint) && mid.pickDisabled === true && mid.saveDisabled === true && /上傳成功/.test(m1.hint) && /宅配專用/.test(m1.label)
          && m1.preview && m1.preview === m1.url && /^\/uploads\//.test(m1.url) && (before.shipping_image_url || '') === '' && after.shipping_image_url === m1.url && st === 200,
        detail: { m0: [m0.custom, m0.hint], mid: [mid.hint, mid.pickDisabled, mid.saveDisabled], m1, before: before.shipping_image_url, after: after.shipping_image_url, st } };
    });
    await step('S5', 'N', '儲存後重新開啟設定、宅配列表、顧客宅配頁商品卡與詳情：都顯示宅配專用圖與正確來源', async () => {
      await openShip(P1); const m = await modal(); await cancelShip();
      await ap.evaluate(() => loadLineProductsPage()); await sleep(900); const li = await listCell(P1);
      const cs = await customerShip(P1, 'S5_customer_card_custom');
      return { ok: m.custom && m.url === customUrl1 && m.preview === customUrl1 && /宅配專用/.test(m.label) && li && li.src === customUrl1 && li.tag === 'custom' && cs.cardImg === customUrl1 && cs.detailImg === customUrl1,
        detail: { m: [m.custom, m.url, m.label], li, cs } };
    });
    await step('S6', 'G', '宅配專用圖不影響 POS／LINE：商品管理 image 與 line_image_url 不變，LINE 菜單回傳的圖片欄位不變，其他商品不受影響', async () => {
      const p = await getP(P1), p3 = await getP(P3);
      const menu = ((await pub('GET', '/api/line-menu')).json.data.products || []).find((x) => x.id === P1) || {};
      const sh3 = await shipImg(P3);
      return { ok: p.image === mainA && p.line_image_url === '/uploads/line-only-not-exist.png' && (menu.image === undefined || menu.image === mainA) && (menu.line_image_url === undefined || menu.line_image_url === '/uploads/line-only-not-exist.png')
          && p3.image === mainA && (p3.shipping_image_url || '') === '' && sh3 === mainA, detail: { image: p.image, line: p.line_image_url, menu: { image: menu.image, line_image_url: menu.line_image_url }, p3: [p3.image, p3.shipping_image_url], sh3 } };
    });
    await step('S7', 'N', '替換圖片：重新上傳另一張 → 預覽更新 → 儲存後宅配改用新圖；舊上傳檔仍可讀取（不刪檔）', async () => {
      await openShip(P1); await chooseFile(IMG_GREEN, 'green.png'); const m = await waitHint(/上傳成功/);
      await save(); const p = await getP(P1); customUrl2 = p.shipping_image_url;
      const oldSt = await fileGet(customUrl1);
      return { ok: m.url !== customUrl1 && m.preview === m.url && customUrl2 === m.url && oldSt === 200 && (await shipImg(P1)) === customUrl2, detail: { m: [m.url, m.preview], saved: customUrl2, oldSt } };
    });
    await step('S8', 'N', '「恢復沿用商品圖片」：清除專用設定、預覽改回商品管理圖並標示來源；儲存後 shipping_image_url 為空、宅配顧客頁顯示主圖；主圖與已上傳的檔案都沒有被刪除', async () => {
      await openShip(P1); await ap.click('#shipImgRestoreBtn'); await sleep(200); const m = await modal(); await ashot('S8_restored_inherit');
      const mid = await getP(P1);
      await save(); const p = await getP(P1);
      const cs = await customerShip(P1, 'S8_customer_card_inherit');
      const st = [await fileGet(mainA), await fileGet(customUrl1), await fileGet(customUrl2)];
      return { ok: m.inherit && m.preview === mainA && /商品管理圖片/.test(m.label) && mid.shipping_image_url === customUrl2 && (p.shipping_image_url || '') === '' && p.image === mainA && cs.cardImg === mainA && cs.detailImg === mainA && st.every((x) => x === 200),
        detail: { m: [m.inherit, m.preview, m.label], beforeSave: mid.shipping_image_url, after: p.shipping_image_url, cs, st } };
    });
    await step('S9', 'N', '既有宅配圖片網址（升級前由舊介面設定）：開啟時辨識為「宅配專用」並保留原值；只改其他欄位（規格）儲存後原網址不變', async () => {
      const legacy = 'https://example.invalid/legacy-ship.png';
      await adm('PATCH', `/api/products/${P3}/shipping-settings`, { shipping_image_url: legacy });
      await openShip(P3); const m = await modal();
      await ap.fill('#shipSpec', '300g 測試規格'); await save(); const p = await getP(P3);
      await adm('PATCH', `/api/products/${P3}/shipping-settings`, { shipping_image_url: '', shipping_spec: '' });
      return { ok: m.custom && m.url === legacy && /宅配專用/.test(m.label) && p.shipping_image_url === legacy && p.shipping_spec === '300g 測試規格', detail: { m: [m.custom, m.url, m.label], saved: [p.shipping_image_url, p.shipping_spec] } };
    });
    await step('S10', 'N', '商品管理沒有主圖：沿用時顯示「無圖片」與說明，不借用其他商品的圖片；宅配 API 圖片為空', async () => {
      await openShip(P2); const m = await modal(); await ashot('S10_no_main_image'); await cancelShip();
      const img = await shipImg(P2);
      return { ok: m.inherit && !m.preview && m.noimg === true && /尚未設定圖片/.test(m.note) && img === '', detail: { m, img } };
    });
    await step('S11', 'N', '選「使用宅配專用圖片」但沒有任何圖片就儲存：清楚提示、不送出儲存、不切回沿用、資料庫不變', async () => {
      await openShip(P2); await ap.click('#shipImgSrcCustom'); await sleep(150);
      const t0 = RealDate.now(); await ap.click(SAVE_BTN); await sleep(600);
      const m = await modal(); const n = since(t0, 'PATCH', /shipping-settings/); const p = await getP(P2);
      await cancelShip();
      return { ok: m.open && m.custom && /尚未設定圖片/.test(m.hint) && m.hintKind === 'error' && n === 0 && (p.shipping_image_url || '') === '', detail: { hint: m.hint, custom: m.custom, patches: n, db: p.shipping_image_url } };
    });
    await step('S12', 'N', '上傳失敗（伺服器 500）、不支援格式（.txt）、過大檔案（4.5MB，前端擋下）、超過傳輸上限（3.9MB，伺服器 413）：各有清楚提示；原專用圖設定保留、資料庫不變', async () => {
      await adm('PATCH', `/api/products/${P1}/shipping-settings`, { shipping_image_url: customUrl1 });
      await openShip(P1); const m0 = await modal();
      A.upFail = { status: 500, message: '測試用伺服器錯誤' }; await chooseFile(IMG_BLUE, 'b.png'); const f1 = await waitHint(/上傳失敗/); A.upFail = null;
      const t1 = RealDate.now(); await chooseFile(Buffer.from('not an image'), 'note.txt', 'text/plain'); await sleep(400); const f2 = await modal(); const n2 = since(t1, 'POST', /uploads\/image/);
      const t3 = RealDate.now(); await chooseFile(Buffer.alloc(Math.round(4.5 * 1048576), 1), 'big.png', 'image/png'); await sleep(400); const f3 = await modal(); const n3 = since(t3, 'POST', /uploads\/image/);
      await chooseFile(Buffer.alloc(Math.round(3.9 * 1048576), 1), 'mid.png', 'image/png'); const f4 = await waitHint(/上傳失敗/, 10000);
      await cancelShip(); const p = await getP(P1);
      const kept = (m) => m.url === customUrl1 && m.custom;
      return { ok: kept(m0) && kept(f1) && /測試用伺服器錯誤/.test(f1.hint) && kept(f2) && /不支援/.test(f2.hint) && n2 === 0 && kept(f3) && /過大/.test(f3.hint) && n3 === 0 && kept(f4) && /過大|413/.test(f4.hint) && p.shipping_image_url === customUrl1,
        detail: { f1: f1.hint, f2: [f2.hint, n2], f3: [f3.hint, n3], f4: f4.hint, url: [f1.url, f2.url, f3.url, f4.url], db: p.shipping_image_url } };
    });
    await step('S13', 'G', '後端既有上傳限制：不支援的圖片類型（image/bmp）回 400，不寫檔', async () => {
      const r = await upApi(IMG_BLUE, 'image/bmp'); return { ok: r.status === 400 && r.json && r.json.success === false, detail: [r.status, r.json && r.json.message] };
    });
    await step('S14', 'N', '上傳新圖後按「取消」：商品設定不變；重開仍是原本儲存的狀態', async () => {
      await openShip(P1); await chooseFile(IMG_GOLD, 'gold.png'); const m = await waitHint(/上傳成功/);
      await cancelShip(); const p = await getP(P1); await openShip(P1); const r = await modal(); await cancelShip();
      return { ok: m.url !== customUrl1 && p.shipping_image_url === customUrl1 && r.url === customUrl1 && r.custom, detail: { uploaded: m.url, db: p.shipping_image_url, reopen: r.url } };
    });
    await step('S15', 'N', '重複操作：連點兩次儲存只送出一次；上傳中再點選檔按鈕不會重複上傳；同一檔案連續選兩次都能上傳', async () => {
      await openShip(P1);
      let t0 = RealDate.now(); await ap.dblclick(SAVE_BTN); await sleep(1000); const nSave = since(t0, 'PATCH', /shipping-settings/);
      await openShip(P1); A.upDelay = 1200; t0 = RealDate.now(); await chooseFile(IMG_BLUE, 'same.png'); await sleep(200);
      let second = 'no-chooser'; try { await Promise.all([ap.waitForEvent('filechooser', { timeout: 800 }), ap.click('#shipImgPickBtn', { force: true, timeout: 800 })]); second = 'chooser-opened'; } catch (e) {}
      A.upDelay = 0; await waitHint(/上傳成功/); const nUp1 = since(t0, 'POST', /uploads\/image/);
      const t2 = RealDate.now(); await chooseFile(IMG_BLUE, 'same.png'); const m2 = await waitHint(/上傳成功/); await sleep(200);
      const t3 = RealDate.now(); await chooseFile(IMG_BLUE, 'same.png'); await sleep(200); const m3 = await waitHint(/上傳成功/); const nUp2 = since(t2, 'POST', /uploads\/image/);
      await cancelShip();
      return { ok: nSave === 1 && second === 'no-chooser' && nUp1 === 1 && nUp2 === 2 && m2.url && m3.url && m2.url !== m3.url, detail: { nSave, second, nUp1, nUp2, urls: [m2.url, m3.url], t3: !!t3 } };
    });
    await step('S16', 'N', '晚到回應不污染：A 上傳中關閉後開 B，A 的上傳結果不寫進 B；同商品關閉重開，舊上傳結果不覆蓋；A 的商品讀取晚到不覆蓋 B；換店別後的上傳結果被丟棄；全程沒有送出儲存', async () => {
      const t0 = RealDate.now();
      // (a) A 上傳中 → 關閉 → 開 B
      await openShip(P1); A.upDelay = 1800; await chooseFile(IMG_GREEN, 'late-a.png'); await sleep(150); await cancelShip(); await openShip(P2);
      await sleep(2600); A.upDelay = 0; const a = await modal(); await cancelShip();
      // (b) 同商品 A：上傳中 → 關閉 → 重開 A
      await openShip(P1); A.upDelay = 1800; await chooseFile(IMG_GREEN, 'late-a2.png'); await sleep(150); await cancelShip(); await openShip(P1);
      await sleep(2600); A.upDelay = 0; const b = await modal(); await cancelShip();
      // (c) A 的商品讀取晚到 → 已關閉並開啟 B
      A.prodDelay = { pid: P1, ms: 1500 }; await ap.click(`#lpm-ship-row-${P1} button[onclick^="openShippingProductModal"]`); await sleep(150); await cancelShip(); await openShip(P2);
      await sleep(1800); A.prodDelay = null; const c = await modal(); await cancelShip();
      // (d) 上傳中切換店別（登入店別改變）
      await openShip(P1); A.upDelay = 1500; await chooseFile(IMG_GREEN, 'late-store.png'); await sleep(150);
      await ap.evaluate(() => { localStorage.setItem('pos_store_info', JSON.stringify({ store_id: 'store_002', store_name: '第二店' })); if (window.currentStore) window.currentStore.store_id = 'store_002'; });
      await sleep(2200); A.upDelay = 0; const d = await modal();
      await ap.evaluate(() => { localStorage.setItem('pos_store_info', JSON.stringify({ store_id: 'store_001', store_name: '測試' })); if (window.currentStore) window.currentStore.store_id = 'store_001'; });
      await cancelShip();
      const patches = since(t0, 'PATCH', /shipping-settings/); const p1 = await getP(P1), p2 = await getP(P2);
      const ok = a.inherit && a.url === '' && !/上傳成功/.test(a.hint) && /鳳爪/.test(a.name)
        && b.custom && b.url === customUrl1 && !/上傳成功/.test(b.hint)
        && /鳳爪/.test(c.name) && c.inherit && c.url === ''
        && d.url === customUrl1 && !/上傳成功/.test(d.hint)
        && patches === 0 && p1.shipping_image_url === customUrl1 && (p2.shipping_image_url || '') === '';
      return { ok, detail: { a: [a.name, a.inherit, a.url, a.hint], b: [b.url, b.hint], c: [c.name, c.inherit, c.url], d: [d.url, d.hint], patches, db: [p1.shipping_image_url, p2.shipping_image_url] } };
    });
    // ══════════ S19～S23（R2，獨立審核：儲存的編輯／店別歸屬）══════════
    const spyInstall = () => ap.evaluate(() => {
      window.__spy = { line: 0, prod: 0 };
      if (!window.__spyWrapped) { window.__spyWrapped = true;
        const o1 = window.loadLineProductsPage, o2 = window.loadProductsPage;
        window.loadLineProductsPage = function () { window.__spy.line++; return o1.apply(this, arguments); };
        window.loadProductsPage = function () { window.__spy.prod++; return o2.apply(this, arguments); }; }
      window.__toastMark = (window.__toasts || []).length;
    });
    const sideFx = () => ap.evaluate(() => ({ line: window.__spy.line, prod: window.__spy.prod, toasts: (window.__toasts || []).slice(window.__toastMark).map((t) => t[0]) }));
    const switchStore = (sid) => ap.evaluate((x) => { localStorage.setItem('pos_store_info', JSON.stringify({ store_id: x, store_name: x })); if (window.currentStore) window.currentStore.store_id = x; }, sid);
    const saveToastRe = /儲存|網路錯誤|失敗/;
    await step('S19', 'N', '載入後店別切換，再按舊編輯的儲存：不送出（0 次 PATCH）、視窗不關、提示編輯已失效、不顯示儲存提示、不刷新列表、資料庫不變', async () => {
      await openShip(P2); await spyInstall(); await ap.fill('#shipSpec', 'S19-不應寫入');
      await switchStore('store_002'); const t0 = RealDate.now();
      await ap.click(SAVE_BTN); await sleep(1000);
      const m = await modal(); const fx = await sideFx(); const n = since(t0, 'PATCH', /shipping-settings/);
      await switchStore('store_001'); await ensureClosed(); const p = await getP(P2);
      return { ok: n === 0 && m.open && /店別已切換/.test(m.hint) && !fx.toasts.some((x) => saveToastRe.test(x)) && fx.line === 0 && fx.prod === 0 && (p.shipping_spec || '') === '',
        detail: { patches: n, open: m.open, hint: m.hint, fx, spec: p.shipping_spec } };
    });
    await step('S20', 'N', '按儲存後回應暫停 → 店別切換 → 放行成功回應：不關視窗、不顯示成功提示、不在新店別上下文刷新列表（已送出的儲存可能已在伺服器完成）', async () => {
      await openShip(P2); await spyInstall(); await ap.fill('#shipSpec', 'S20-已送出');
      A.patchHold = { ms: 1500 }; const t0 = RealDate.now(); await ap.click(SAVE_BTN); await sleep(250);
      await switchStore('store_002'); await sleep(2200); A.patchHold = null;
      const m = await modal(); const fx = await sideFx(); const n = since(t0, 'PATCH', /shipping-settings/);
      await switchStore('store_001'); await ensureClosed(); const p = await getP(P2);
      await adm('PATCH', `/api/products/${P2}/shipping-settings`, { shipping_spec: '' });
      return { ok: n === 1 && m.open && !fx.toasts.some((x) => saveToastRe.test(x)) && fx.line === 0 && fx.prod === 0 && /店別已切換/.test(m.hint),
        detail: { patches: n, open: m.open, hint: m.hint, fx, serverSpecAfter: p.shipping_spec } };
    });
    await step('S21', 'N', '舊商品按儲存（回應暫停）→ 關閉並開啟另一商品 → 放行舊成功回應：新視窗維持開啟且不忙碌、內容是新商品、沒有舊成功提示、沒有列表刷新', async () => {
      await openShip(P1); await spyInstall();
      A.patchHold = { ms: 1500 }; await ap.click(SAVE_BTN); await sleep(250);
      await ensureClosed(); await openShip(P2); await sleep(2000); A.patchHold = null;
      const m = await modal(); const fx = await sideFx(); await ensureClosed();
      return { ok: m.open && /鳳爪/.test(m.name) && m.saveDisabled === false && !fx.toasts.some((x) => saveToastRe.test(x)) && fx.line === 0 && fx.prod === 0,
        detail: { open: m.open, name: m.name, saveDisabled: m.saveDisabled, fx } };
    });
    await step('S22', 'N', '舊的失敗回應（500）與例外（連線中斷）晚到：新編輯不顯示錯誤提示、不改忙碌狀態、不刷新列表', async () => {
      const res = [];
      for (const fail of ['500', 'abort']) {
        await openShip(P1); await spyInstall();
        A.patchHold = { ms: 1300, fail }; await ap.click(SAVE_BTN); await sleep(250);
        await ensureClosed(); await openShip(P2); await sleep(1800); A.patchHold = null;
        const m = await modal(); const fx = await sideFx(); await ensureClosed();
        res.push({ fail, open: m.open, saveDisabled: m.saveDisabled, fx });
      }
      return { ok: res.every((r) => r.open && r.saveDisabled === false && !r.fx.toasts.some((x) => saveToastRe.test(x)) && r.fx.line === 0 && r.fx.prod === 0), detail: res };
    });
    await step('S23', 'G', '正常儲存（同一編輯、同店別）：顯示成功提示、關閉視窗、刷新列表；失敗回應時顯示錯誤並保留視窗', async () => {
      await openShip(P2); await spyInstall(); await ap.fill('#shipSpec', 'S23');
      await ap.click(SAVE_BTN); await sleep(1200); const ok1 = await sideFx(); const m1 = await modal(); const p = await getP(P2);
      await openShip(P2); await spyInstall(); A.patchHold = { ms: 200, fail: '500' }; await ap.click(SAVE_BTN); await sleep(900); A.patchHold = null;
      const fx2 = await sideFx(); const m2 = await modal(); await ensureClosed();
      await adm('PATCH', `/api/products/${P2}/shipping-settings`, { shipping_spec: '' });
      return { ok: ok1.toasts.some((x) => /已儲存/.test(x)) && !m1.open && ok1.line + ok1.prod >= 1 && p.shipping_spec === 'S23' && m2.open && fx2.toasts.some((x) => /失敗/.test(x)) && fx2.line === 0,
        detail: { ok1, m1open: m1.open, spec: p.shipping_spec, fx2, m2open: m2.open } };
    });
    await step('S17', 'G', '既有宅配設定欄位（名稱、售價、規格、排序、描述、加購、共用份數）照常讀取與儲存', async () => {
      await adm('PATCH', `/api/products/${P2}/shipping-settings`, { shipping_name: '宅配鳳爪', shipping_price: 199, shipping_spec: '1kg', shipping_sort_order: 3, shipping_description: '冷藏', shipping_upsell: 1, shipping_share_line_stock: 0 });
      await openShip(P2); const v = await ap.evaluate(() => ['shipName', 'shipPrice', 'shipSpec', 'shipSortOrder', 'shipDescription'].map((i) => document.getElementById(i).value).concat([document.getElementById('shipUpsell').checked, document.getElementById('shipShareLineStock').checked]));
      await ap.fill('#shipSpec', '2kg'); await save(); const p = await getP(P2);
      await adm('PATCH', `/api/products/${P2}/shipping-settings`, { shipping_name: '', shipping_price: 0, shipping_spec: '', shipping_sort_order: 0, shipping_description: '', shipping_upsell: 0, shipping_share_line_stock: 1 });
      return { ok: JSON.stringify(v) === JSON.stringify(['宅配鳳爪', '199', '1kg', '3', '冷藏', true, false]) && p.shipping_spec === '2kg' && p.shipping_name === '宅配鳳爪' && Number(p.shipping_upsell) === 1 && Number(p.shipping_share_line_stock) === 0,
        detail: { v, saved: [p.shipping_name, p.shipping_spec, p.shipping_upsell, p.shipping_share_line_stock] } };
    });
    await step('S18', 'G', '後台頁面沒有 JavaScript 錯誤', async () => ({ ok: A.errs.length === 0, detail: A.errs.slice(0, 8) }));
    await actx.close();

    await step('Z1', 'G', '顧客頁沒有 JavaScript 錯誤；真實 LINE 呼叫 0', async () => {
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
