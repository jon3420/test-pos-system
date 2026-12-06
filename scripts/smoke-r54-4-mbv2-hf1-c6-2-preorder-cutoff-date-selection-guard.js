#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-preorder-cutoff-date-selection-guard.js
// R54.4／MBV2-HF1-C6.2 PREORDER_CUTOFF_DATE_SELECTION_GUARD —— 預訂截止後的日期選擇保護（真實 Chrome、完整購物車流程）。
// 同一份腳本、同一組斷言執行「上一輪交付（未修改基準）」與「候選版」：受測程式＝本腳本所在程式樹（H.ROOT）。
//
// 缺口 A：buildDateSelector() 跳過今天時，沒有檢查原選的「今天」是否已截止 → 落到明天。
// 缺口 B：refreshDateSelectorForCart() 在 needsNextDay 時，外層直接把 pDate 改成最早可訂日，覆寫待選狀態與仍合法的原日期。
//
// 操作一律走真實頁面：點購物車列（#cartBar）開啟、點 ✕ 關閉、page.selectOption 選日期／時段、點「確認下單」、
// requestShopStatusRefresh()（輪詢／回到前景共用的正式入口）、整頁重新載入（restoreCart）。不替換任何日期判斷函式。
// 替身範圍：伺服器與瀏覽器時鐘（pc-test-clock.js／頁面 Date 位移，兩邊同一時刻；會員 session 到期時間以同一時鐘計算）、
//           LINE LIFF SDK（c45 FAKE_LIFF_SDK）、LINE Messaging（c4-line-mock）、外部網路（hf1c3-net-mock＋頁面攔截）、
//           J 案的「晚到時段回應」以 page.route 暫扣請求並以固定時段內容回應（模擬網路延遲；其他時段請求都走真實後端）。
// 標籤：N＝本輪修正的行為（基準預期失敗）｜G＝既有行為與控制案例（兩版都必須通過）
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
const OUT = process.env.PC_RESULT_FILE || '';
const ONLY = process.env.PC_ONLY ? new RegExp(process.env.PC_ONLY) : null;
const CF = path.join(H.tmpDir('pcg-clock'), 'clock.json');
let CLOCK = { offset_ms: 0 };
const writeClock = (o) => { CLOCK = o; fs.writeFileSync(CF, JSON.stringify(o)); };
const at = (iso) => { const t = Date.parse(iso); if (!Number.isFinite(t)) throw new Error('bad iso ' + iso); return t; };
const fakeNow = () => (Number.isFinite(CLOCK.frozen_ms) ? CLOCK.frozen_ms : RealDate.now() + (CLOCK.offset_ms || 0));
async function flow(iso) { writeClock({ offset_ms: at(iso) - RealDate.now() }); await sleep(40); }
writeClock({ offset_ms: 0 });

const RESULTS = [];
function rec(id, label, ok, name, detail) {
  const d = detail === undefined ? '' : (typeof detail === 'string' ? detail : JSON.stringify(detail));
  RESULTS.push({ id, label, ok: !!ok, name, detail: d.slice(0, 2500) });
  console.log(`  ${ok ? '✅' : '❌'} [${label}] ${id} ${name}${ok ? '' : '\n       ' + d.slice(0, 900)}`);
}
async function step(id, label, name, fn) {
  if (ONLY && !ONLY.test(id)) return;
  try { const r = await fn(); rec(id, label, r && r.ok, name, r && r.detail); }
  catch (e) { rec(id, label, false, name + '（例外）', String(e && e.stack || e).split('\n').slice(0, 5).join(' | ')); }
}

const P_MAIN = 701, P_SOUP = 702;
const PRODUCTS = [[P_MAIN, '測試脆豬腰', 0, 'available', { quota: 50, price: 200 }], [P_SOUP, '測試對照湯', 1, 'available', { quota: 50, price: 60 }]];
const seed = (db) => {
  db.run('UPDATE products SET line_preorder_daily=1000, line_quota_daily=1000 WHERE id IN (?,?) AND store_id=?', [P_MAIN, P_SOUP, STORE]);
  db.run("INSERT OR REPLACE INTO settings (store_id,key,value) VALUES ('store_001','line_preorder_days_limit','14')");
};
const srvEnv = () => ({ __nodeArgs: ['-r', PC_CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js')], PC_CLOCK_FILE: CF, TZ: 'Asia/Taipei' });
const MSPATH = path.join(H.ROOT, 'utils', 'lineMemberSession.js');
const sess = (u) => execFileSync(process.execPath, ['-r', PC_CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env, PC_CLOCK_FILE: CF } }).toString();

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 預訂截止：日期選擇保護 驗收 ══════════');
  console.log('受測程式：' + H.ROOT);
  const started = new RealDate().toISOString();
  await flow('2026-12-07T20:00:00+08:00');
  const C = await C45.boot('pcg', { products: PRODUCTS, members: 4, seed, env: srvEnv() });
  await C.restart(srvEnv()); C.tok = await H.login(C.s.base, STORE, 'pw001');
  const pub = (m, p, b) => C45.pub(C.s.base, m, p, b);
  const adm = (m, p, b) => H.api(C.s.base, C.tok, m, p, b);
  const relogin = async () => { C.tok = await H.login(C.s.base, STORE, 'pw001'); };
  const dbq = async (sql, params) => { await sleep(150); const db = await H.openDbFile(C.dbf); try { return H.q(db, sql, params); } finally { db.close(); } };
  const ruleOn = (mode, d, t) => adm('PUT', '/api/settings', { [`${mode}_preorder_cutoff_enabled`]: '1', [`${mode}_preorder_cutoff_days_before`]: String(d), [`${mode}_preorder_cutoff_time`]: t });
  const ruleOff = (mode) => adm('PUT', '/api/settings', { [`${mode}_preorder_cutoff_enabled`]: '0' });
  const U1 = C45.U(1);
  const facts = async () => ({
    orders: (await dbq("SELECT COUNT(*) AS c FROM orders WHERE store_id='store_001'"))[0].c,
    demand: (await dbq('SELECT desired_qty, settled_qty, status FROM product_demand_requests WHERE line_user_id=? ORDER BY id', [U1])),
    consents: (await dbq('SELECT status, reconfirm_required FROM product_demand_consents WHERE line_user_id=? ORDER BY id', [U1])),
  });

  // 會員登記（N 案核對：日期刷新不得改變登記份數／同意）
  await relogin();
  const cfg = (await pub('GET', '/api/product-demand/config')).json.data;
  await pub('POST', '/api/product-demand/register', { member_session: sess(U1), product_id: P_MAIN, desired_qty: 3, fulfillment_pref: 'any', notify_consent: true, consent_mode: cfg.subscribe_mode, consent_text_version: cfg.consent_text_version });
  const F0 = await facts();

  if (!chromium) { rec('BR0', 'G', false, '瀏覽器工具不可用', ''); }
  else {
    const browser = await chromium.launch(C45.launchOpts());
    const SKEY = 'line_member_session_' + STORE, CKEY = 'line_order_cart_' + STORE;
    const errs = []; const ALLPOSTS = [];
    const cartRaw = (o) => JSON.stringify({ version: 1, store_id: STORE, cart_created_at: fakeNow() - 600e3, cart_updated_at: fakeNow() - 600e3, cart: o.cart || { [P_MAIN]: 2 }, order_mode: o.mode || 'takeout',
      customer: { name: '日期測試', phone: '0912345678' }, coupon_code: '', pickup_date: o.date == null ? '' : o.date, pickup_time: o.time || '', payment_method: 'cash', order_note: '', ...(o.intent ? { date_intent: o.intent } : {}) });
    async function openPage(opts = {}) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const sessVal = opts.member ? JSON.stringify({ member_session: sess(opts.member), display_name: '測試會員', is_friend: true, expires_at: fakeNow() + 6 * 3600e3 }) : '';
      await context.addInitScript(([cf, skey, sv, ckey, cv]) => {
        window.__C45_LIFF = {}; window.__C54_POLL_MS = 600000;
        const RD = Date; window.__pcClock = cf;
        const cur = () => RD.now() + (Number((window.__pcClock || {}).offset_ms) || 0);
        class D extends RD { constructor(...a) { if (a.length === 0) super(cur()); else super(...a); } static now() { return cur(); } }
        window.Date = D;
        try { if (!sessionStorage.getItem('__pcgseed')) { sessionStorage.setItem('__pcgseed', '1'); if (sv) localStorage.setItem(skey, sv); if (cv) localStorage.setItem(ckey, cv); } } catch (e) {}
      }, [{ offset_ms: fakeNow() - RealDate.now() }, SKEY, sessVal, CKEY, opts.cart || '']);
      const page = await context.newPage();
      const st = { slots: [], posts: [], hold: null, held: [] };
      await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
      await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
      await page.route(/\/api\/line-orders\/timeslots/, async (route) => { if (st.hold && st.hold(route.request())) { st.held.push(route); return; } return route.continue(); });
      page.on('pageerror', (e) => errs.push((opts.tag || 'page') + ':' + e.message));
      page.on('dialog', (d) => d.accept());
      page.on('request', (r) => {
        const u = r.url();
        if (/\/api\/line-orders\/timeslots/.test(u)) { const q = new URL(u).searchParams; st.slots.push({ mode: q.get('mode'), date: q.get('date') }); }
        if (/\/api\/line-orders(\?|$)/.test(u) && r.method() === 'POST') { let b = {}; try { b = JSON.parse(r.postData() || '{}'); } catch (e) {} st.posts.push({ date: b.pickup_date, time: b.pickup_time, type: b.order_type }); ALLPOSTS.push({ tag: opts.tag, date: b.pickup_date, time: b.pickup_time }); }
      });
      await page.goto(`${C.s.base}/line-order.html?store_id=${STORE}`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => typeof buildDateSelector === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 });
      await sleep(1800);
      return { context, page, st };
    }
    const setBrowserClock = (P) => P.page.evaluate((c) => { window.__pcClock = c; }, { offset_ms: fakeNow() - RealDate.now() });
    const move = async (P, iso) => { await flow(iso); if (P) await setBrowserClock(P); };
    const state = (P) => P.page.evaluate((ckey) => {
      const pd = document.getElementById('pDate'), pt = document.getElementById('pTime');
      let stored = null; try { stored = JSON.parse(localStorage.getItem(ckey) || 'null'); } catch (e) {}
      return { mode: currentMode, date: pd ? pd.value : null, dateText: pd && pd.selectedOptions[0] ? pd.selectedOptions[0].textContent.trim() : '',
        opts: pd ? Array.from(pd.options).slice(0, 4).map((o) => (o.disabled ? '!' : '') + (o.value || '∅')) : [],
        time: pt ? pt.value : null, times: pt ? Array.from(pt.options).filter((o) => o.value).map((o) => o.value) : [], timeText: pt && pt.options[0] ? pt.options[0].textContent : '',
        hint: (document.getElementById('pDateCutoffHint') || {}).textContent || '',
        intentBox: (() => { const b = document.getElementById('dateIntentBox'); return b && b.style.display !== 'none' ? b.innerText.replace(/\s+/g, ' ') : ''; })(),
        cart: Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])),
        stored: stored ? { date: stored.pickup_date, time: stored.pickup_time, mode: stored.order_mode, cart: stored.cart, intent: stored.date_intent || null } : null,
        cartOpen: !!document.getElementById('cartSheet')?.classList.contains('show') };
    }, CKEY);
    const settle = async (P, ms = 1500) => { await sleep(ms); };
    // 開購物車＝點購物車列（openCartSheet → refreshDateSelectorForCart），再點「前往結帳」進入日期／時段所在的結帳區
    const openCart = async (P) => { await P.page.click('#cartBar'); await settle(P, 1500);
      const go = await P.page.$('#goCheckoutBtn'); if (go && await go.isVisible() && await go.isEnabled()) { await go.click(); } await settle(P, 900); };
    const closeCart = async (P) => { await P.page.evaluate(() => { const b = document.querySelector('#cartSheet .sheet-hd .close-btn:last-child'); if (b) b.click(); }); await settle(P, 600); };
    const reopen = async (P) => { await closeCart(P); await openCart(P); };
    const bgRefresh = async (P) => { await P.page.evaluate(async () => { try { await requestShopStatusRefresh(); } catch (e) {} }); await settle(P, 1500); };
    const slotsSince = (P, n) => P.st.slots.slice(n).map((s) => s.mode + ':' + s.date);
    const pendingOk = (s, ds) => s.date === '' && s.dateText.includes(`${Number(ds.slice(5, 7))}/${Number(ds.slice(8, 10))}`) && !s.time && s.times.length === 0;
    const close = async (P) => { try { await P.context.close(); } catch {} };

    // ══════════ 提前 0 天（取餐當日 10:00）══════════
    await move(null, '2026-12-08T08:00:00+08:00'); await relogin(); await ruleOn('takeout', 0, '10:00');

    await step('A', 'N', '原選今天（12/8），跨過當日 10:00 截止後背景刷新（requestShopStatusRefresh，購物車開著）→ 保持待選、不變成明天；不查詢其他日期時段；保存資料仍是 12/8', async () => {
      await move(null, '2026-12-08T09:59:00+08:00');
      const P = await openPage({ cart: cartRaw({ date: '2026-12-08', time: '12:00' }), tag: 'A' });
      try {
        await openCart(P); const s0 = await state(P);
        await move(P, '2026-12-08T10:00:05+08:00'); const n = P.st.slots.length;
        await bgRefresh(P); const s1 = await state(P);
        const other = slotsSince(P, n).filter((x) => !x.endsWith('2026-12-08'));
        return { ok: s0.date === '2026-12-08' && pendingOk(s1, '2026-12-08') && other.length === 0 && s1.stored.date === '2026-12-08' && s1.cart[P_MAIN] === 2,
          detail: { s0: [s0.date, s0.time], s1, slots: slotsSince(P, n) } };
      } finally { await close(P); }
    });
    await step('B', 'N', '/shop 已回傳今日 cutoff 後，關閉再開購物車 → 仍待選、不自動換日', async () => {
      await move(null, '2026-12-08T09:59:00+08:00');
      const P = await openPage({ cart: cartRaw({ date: '2026-12-08', time: '12:00' }), tag: 'B' });
      try {
        await openCart(P);
        await move(P, '2026-12-08T10:00:05+08:00'); await bgRefresh(P);
        const todayState = await P.page.evaluate(() => getFulfillmentStatus('takeout').state);
        const n = P.st.slots.length; await reopen(P); const s = await state(P);
        return { ok: todayState === 'cutoff' && pendingOk(s, '2026-12-08') && slotsSince(P, n).length === 0 && s.stored.date === '2026-12-08', detail: { todayState, s, slots: slotsSince(P, n) } };
      } finally { await close(P); }
    });
    await step('C', 'N', 'forceNextDay 路徑（/shop 未刷新、最新菜單已是今日截止 → 購物車需預約下個營業日）：重開購物車仍待選', async () => {
      await move(null, '2026-12-08T09:59:30+08:00');
      const P = await openPage({ cart: cartRaw({ date: '2026-12-08', time: '12:00' }), tag: 'C' });
      try {
        await openCart(P);
        await move(P, '2026-12-08T10:00:05+08:00');
        const n = P.st.slots.length; await reopen(P); const s = await state(P);
        const nd = await P.page.evaluate((pid) => productRequiresNextDayPreorder(_latestCartProduct(pid) || cart[pid].product, 'takeout'), P_MAIN);
        return { ok: nd === true && pendingOk(s, '2026-12-08') && slotsSince(P, n).length === 0 && s.stored.date === '2026-12-08', detail: { needsNextDay: nd, s, slots: slotsSince(P, n) } };
      } finally { await close(P); }
    });

    // ══════════ 提前 1 日 22:00 ══════════
    await move(null, '2026-12-07T21:00:00+08:00'); await relogin(); await ruleOn('takeout', 1, '22:00');

    await step('D', 'N', '提前 1 日：原選 12/8，跨午夜到 12/8 00:00:30（截止 12/7 22:00）重新開頁還原＋開購物車 → 待選，不改成 12/9', async () => {
      await move(null, '2026-12-08T00:00:30+08:00');
      const P = await openPage({ cart: cartRaw({ date: '2026-12-08', time: '12:00' }), tag: 'D' });
      try {
        // 註：頁面 init() 在 restoreCart() 之前會以「尚無購物車」建一次預設日期選單（既有流程），那次查詢不列入；
        //     從還原完成後開始核對：畫面待選、之後不查詢任何替代日期的時段。
        const r0 = await state(P); const n = P.st.slots.length; await openCart(P); const s = await state(P);
        return { ok: pendingOk(r0, '2026-12-08') && pendingOk(s, '2026-12-08') && s.stored.date === '2026-12-08' && slotsSince(P, n).length === 0, detail: { r0: [r0.date, r0.dateText, r0.time], s, preRestore: P.st.slots.slice(0, n), after: slotsSince(P, n) } };
      } finally { await close(P); }
    });
    let Epage = null;
    await step('E', 'N', '原選 12/8（截止 12/7 22:00）：21:59 開購物車 → 22:00:05 關閉再開（完整 refreshDateSelectorForCart）→ 外層不覆寫待選', async () => {
      await move(null, '2026-12-07T21:59:00+08:00');
      const P = await openPage({ cart: cartRaw({ date: '2026-12-08', time: '12:00' }), tag: 'E' }); Epage = P;
      await openCart(P); const s0 = await state(P);
      await move(P, '2026-12-07T22:00:05+08:00');
      const n = P.st.slots.length; await reopen(P); const s1 = await state(P);
      return { ok: s0.date === '2026-12-08' && pendingOk(s1, '2026-12-08') && slotsSince(P, n).length === 0 && s1.stored.date === '2026-12-08' && /12\/8.*截止/.test(s1.hint),
        detail: { s0: [s0.date, s0.time], s1, slots: slotsSince(P, n) } };
    });
    await step('G', 'N', '同一待選狀態連續刷新（再開 ×2、背景刷新、改備註觸發保存）→ 每次都待選；保存資料仍是 12/8；沒有查詢任何替代日期時段', async () => {
      const P = Epage; if (!P) return { ok: false, detail: 'E 未建立頁面' };
      const n = P.st.slots.length; const seen = [];
      await reopen(P); seen.push((await state(P)).date);
      await reopen(P); seen.push((await state(P)).date);
      await bgRefresh(P); seen.push((await state(P)).date);
      await P.page.fill('#oNote', '刷新測試'); await P.page.dispatchEvent('#oNote', 'input'); await P.page.evaluate(() => persistCart()); await sleep(300);
      await reopen(P); const s = await state(P); seen.push(s.date);
      return { ok: seen.every((d) => d === '') && pendingOk(s, '2026-12-08') && s.stored.date === '2026-12-08' && slotsSince(P, n).length === 0, detail: { seen, s, slots: slotsSince(P, n) } };
    });
    await step('H', 'N', '保存後重新整理（restoreCart）→ 仍待選；以會員登入狀態重新開頁還原 → 仍待選；保存資料仍是 12/8', async () => {
      const P = Epage; if (!P) return { ok: false, detail: 'E 未建立頁面' };
      await P.page.reload({ waitUntil: 'domcontentloaded' });
      await P.page.waitForFunction(() => typeof buildDateSelector === 'function' && Array.isArray(allProducts) && allProducts.length > 0, null, { timeout: 20000 }); await sleep(1800);
      const r1 = await state(P); const n0 = P.st.slots.length;
      await openCart(P); const s1 = await state(P);
      const stored = await P.page.evaluate((k) => localStorage.getItem(k), CKEY);
      const P2 = await openPage({ cart: stored, member: U1, tag: 'H2' });
      try {
        const r2 = await state(P2); const n2 = P2.st.slots.length;
        await openCart(P2); const s2 = await state(P2);
        const member = await P2.page.evaluate(() => { try { return !!(typeof getMemberSession === 'function' ? getMemberSession() : localStorage.getItem('line_member_session_store_001')); } catch (e) { return false; } });
        return { ok: pendingOk(r1, '2026-12-08') && pendingOk(r2, '2026-12-08') && pendingOk(s1, '2026-12-08') && pendingOk(s2, '2026-12-08') && s1.stored.date === '2026-12-08' && s2.stored.date === '2026-12-08' && member
            && slotsSince(P, n0).length === 0 && slotsSince(P2, n2).length === 0,
          detail: { r: [r1.date, r1.dateText, r2.date, r2.dateText], s1, s2, member, slots1: slotsSince(P, n0), slots2: slotsSince(P2, n2) } };
      } finally { await close(P2); }
    });
    await step('I', 'N', '顧客明確改選 12/9 → 時段載入、改選第二個時段 → 再開購物車仍是 12/9＋同一時段 → 送單日期／時段與畫面一致', async () => {
      const P = Epage; if (!P) return { ok: false, detail: 'E 未建立頁面' };
      const o0 = (await facts()).orders;
      await P.page.selectOption('#pDate', '2026-12-09'); await sleep(1500);
      const s0 = await state(P); const t2 = s0.times[1] || s0.times[0];
      await P.page.selectOption('#pTime', t2); await sleep(400);
      await reopen(P); const s1 = await state(P);
      const resP = P.page.waitForResponse((r) => /\/api\/line-orders(\?|$)/.test(r.url()) && r.request().method() === 'POST', { timeout: 10000 }).catch(() => null);
      await P.page.evaluate(() => { try { if (typeof openCheckoutStep === 'function') openCheckoutStep(); } catch (e) {} }); await sleep(600);
      await P.page.evaluate(() => { const b = document.getElementById('subBtn'); if (b) b.click(); });
      const resp = await resP; const body = resp ? await resp.json().catch(() => null) : null; await sleep(800);
      const row = body && body.data ? (await dbq('SELECT pickup_time FROM orders WHERE uuid=?', [body.data.uuid]))[0] : null;
      const o1 = (await facts()).orders;
      return { ok: s0.date === '2026-12-09' && s0.times.length > 0 && s1.date === '2026-12-09' && s1.time === t2 && !!resp && resp.status() === 200 && row && String(row.pickup_time).startsWith('2026-12-09 ' + t2)
          && P.st.posts.length === 1 && P.st.posts[0].date === '2026-12-09' && P.st.posts[0].time === t2 && o1 === o0 + 1,
        detail: { s0: [s0.date, s0.time, s0.times.slice(0, 3)], s1: [s1.date, s1.time], st: resp && resp.status(), msg: body && body.message, row, posts: P.st.posts, o: [o0, o1] } };
    });
    if (Epage) { await close(Epage); Epage = null; }

    await step('F', 'N', '原選仍合法的較晚日期 12/10（22:00:05、購物車需預約下個營業日）→ 開頁還原、開購物車、背景刷新、再開 → 都保留 12/10 與原時段；顧客改選 12/11 後再刷新仍保留 12/11', async () => {
      await move(null, '2026-12-07T22:00:05+08:00');
      const P = await openPage({ cart: cartRaw({ date: '2026-12-10', time: '13:00' }), tag: 'F' });
      try {
        const r0 = await state(P); const nF = P.st.slots.length;
        await openCart(P); const s0 = await state(P);
        await bgRefresh(P); const s1 = await state(P);
        await reopen(P); const s2 = await state(P);
        await P.page.selectOption('#pDate', '2026-12-11'); await sleep(1500);
        await reopen(P); await bgRefresh(P); const s3 = await state(P);
        const nd = await P.page.evaluate((pid) => productRequiresNextDayPreorder(_latestCartProduct(pid) || cart[pid].product, 'takeout'), P_MAIN);
        return { ok: nd === true && [s0, s1, s2].every((s) => s.date === '2026-12-10' && s.time === '13:00') && s2.stored.date === '2026-12-10' && s3.date === '2026-12-11' && !!s3.time && s3.stored.date === '2026-12-11'
            && r0.date === '2026-12-10' && !slotsSince(P, nF).some((x) => x.endsWith('2026-12-09')),
          detail: { needsNextDay: nd, r0: [r0.date, r0.time], s: [s0, s1, s2, s3].map((s) => [s.date, s.time, s.stored && s.stored.date]), preRestore: P.st.slots.slice(0, nF), after: slotsSince(P, nF) } };
      } finally { await close(P); }
    });
    await step('J', 'N', '晚到的時段回應：舊日期（12/8）時段回應在待選後才抵達 → 不填回；顧客先選 12/10（回應延遲）再選 12/9 → 12/10 晚到回應不覆蓋 12/9', async () => {
      await move(null, '2026-12-07T21:59:00+08:00');
      const P = await openPage({ cart: cartRaw({ date: '2026-12-08', time: '12:00' }), tag: 'J' });
      try {
        P.st.hold = (req) => /date=2026-12-08/.test(req.url());
        await openCart(P);
        const heldA = P.st.held.length;
        await move(P, '2026-12-07T22:00:05+08:00'); await reopen(P);
        for (const r of P.st.held.splice(0)) { try { await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, slots: ['11:11', '11:41'], earliest: '11:11', mode: 'takeout', date: '2026-12-08' }) }); } catch (e) {} }
        await sleep(800); const s1 = await state(P);
        P.st.hold = (req) => /date=2026-12-10/.test(req.url());
        await P.page.selectOption('#pDate', '2026-12-10'); await sleep(300);
        P.st.hold = null;
        await P.page.selectOption('#pDate', '2026-12-09'); await sleep(1500);
        const s2a = await state(P);
        for (const r of P.st.held.splice(0)) { try { await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, slots: ['19:19', '19:49'], earliest: '19:19', mode: 'takeout', date: '2026-12-10' }) }); } catch (e) {} }
        await sleep(800); const s2 = await state(P);
        return { ok: heldA >= 1 && pendingOk(s1, '2026-12-08') && !s1.times.includes('11:11') && s2.date === '2026-12-09' && !s2.times.includes('19:19') && JSON.stringify(s2.times) === JSON.stringify(s2a.times) && s2.times.length > 0,
          detail: { heldA, s1, s2a: [s2a.date, s2a.times.length, s2a.times.slice(0, 3)], s2: [s2.date, s2.times.length, s2.times.filter((t) => /19:19|11:11/.test(t))] } };
      } finally { await close(P); }
    });
    await step('K', 'N', '外帶／外送分開保存：外帶原選 12/8 已截止（待選）→ 切外送選 12/10 → 切回外帶仍待選 12/8 → 再切外送仍是 12/10', async () => {
      await move(null, '2026-12-07T22:00:05+08:00');
      const P = await openPage({ cart: cartRaw({ date: '2026-12-08', time: '12:00' }), tag: 'K' });
      try {
        await openCart(P); const t0 = await state(P);
        await P.page.evaluate(() => selectFulfillmentMode('delivery')); await sleep(1800);
        await P.page.selectOption('#pDate', '2026-12-10'); await sleep(1200); const d0 = await state(P);
        await P.page.evaluate(() => selectFulfillmentMode('takeout')); await sleep(1800); const t1 = await state(P);
        await P.page.evaluate(() => selectFulfillmentMode('delivery')); await sleep(1800); const d1 = await state(P);
        await P.page.evaluate(() => selectFulfillmentMode('takeout')); await sleep(1800); await reopen(P); const t2 = await state(P);
        return { ok: pendingOk(t0, '2026-12-08') && d0.mode === 'delivery' && d0.date === '2026-12-10' && t1.mode === 'takeout' && pendingOk(t1, '2026-12-08') && d1.date === '2026-12-10' && pendingOk(t2, '2026-12-08') && t2.stored.date === '2026-12-08',
          detail: { t0: [t0.mode, t0.date], d0: [d0.mode, d0.date], t1: [t1.mode, t1.date, t1.dateText], d1: [d1.mode, d1.date], t2: [t2.mode, t2.date, t2.stored && t2.stored.date] } };
      } finally { await close(P); }
    });
    await step('L', 'G', '一起加入日期意圖：失效意圖（12/8 已截止）仍被阻擋、不換日；有效意圖（12/10）正常保留', async () => {
      await move(null, '2026-12-07T22:00:05+08:00');
      const P1 = await openPage({ cart: cartRaw({ date: '2026-12-08', intent: { date: '2026-12-08', modes: ['takeout'], src: 'bundle' } }), tag: 'L1' });
      const P2 = await openPage({ cart: cartRaw({ date: '2026-12-10', intent: { date: '2026-12-10', modes: ['takeout'], src: 'bundle' } }), tag: 'L2' });
      try {
        await openCart(P1); await reopen(P1); const a = await state(P1);
        const blocked = await P1.page.evaluate(() => _dateIntentBlocked());
        await openCart(P2); await reopen(P2); const b = await state(P2);
        return { ok: a.date === '' && blocked === true && !!a.intentBox && b.date === '2026-12-10' && b.times.length > 0 && b.stored.intent && b.stored.intent.date === '2026-12-10',
          detail: { a: [a.date, a.intentBox.slice(0, 80), blocked], b: [b.date, b.times.length, b.stored && b.stored.intent] } };
      } finally { await close(P1); await close(P2); }
    });

    // ══════════ 控制案例 ══════════
    await step('M1', 'G', '控制：規則開啟、初次沒有任何既存日期（22:00:05）→ 自動選第一個可訂日 12/9 並載入時段（不鎖住首次預約）', async () => {
      await move(null, '2026-12-07T22:00:05+08:00');
      const P = await openPage({ cart: cartRaw({ date: '' }), tag: 'M1' });
      try { await openCart(P); const s = await state(P); return { ok: s.date === '2026-12-09' && s.times.length > 0 && !!s.time, detail: s }; } finally { await close(P); }
    });
    await move(null, '2026-12-07T21:00:00+08:00'); await relogin(); await ruleOff('takeout');
    await step('M2', 'G', '控制：規則關閉、初次沒有既存日期（21:00）→ 預設今天、時段正常', async () => {
      const P = await openPage({ cart: cartRaw({ date: '' }), tag: 'M2' });
      try { await openCart(P); const s = await state(P); return { ok: s.date === '2026-12-07' && s.times.length > 0, detail: s }; } finally { await close(P); }
    });
    await step('M3', 'G', '控制：規則關閉、有效原日期（今天 12/7 與 12/10）→ 原日期保留、背景刷新與再開不變', async () => {
      const Pa = await openPage({ cart: cartRaw({ date: '2026-12-07', time: '21:30' }), tag: 'M3a' });
      const Pb = await openPage({ cart: cartRaw({ date: '2026-12-10', time: '13:00' }), tag: 'M3b' });
      try {
        await openCart(Pa); await bgRefresh(Pa); await reopen(Pa); const a = await state(Pa);
        await openCart(Pb); await bgRefresh(Pb); await reopen(Pb); const b = await state(Pb);
        return { ok: a.date === '2026-12-07' && a.times.length > 0 && b.date === '2026-12-10' && b.time === '13:00', detail: { a: [a.date, a.time], b: [b.date, b.time] } };
      } finally { await close(Pa); await close(Pb); }
    });
    await step('M4', 'G', '控制：規則關閉、今日已依原有今日臨時截止結束（購物車需預約下個營業日），原選今天 → 依原有規則自動改為下一個可訂日（既有行為）', async () => {
      await move(null, '2026-12-07T21:00:00+08:00'); await relogin();
      await adm('PUT', '/api/settings', { takeout_today_cutoff_time: '20:00', takeout_today_cutoff_date: '2026-12-07' });
      const P = await openPage({ cart: cartRaw({ date: '2026-12-07', time: '21:30' }), tag: 'M4' });
      try { await openCart(P); const s = await state(P); await adm('PUT', '/api/settings', { takeout_today_cutoff_time: '', takeout_today_cutoff_date: '' });
        return { ok: s.date === '2026-12-08' && s.times.length > 0, detail: s }; } finally { await close(P); }
    });

    await step('N', 'G', '日期刷新不改變購物車以外的資料：登記份數、同意狀態不變；訂單只有 I 案顧客明確送出的 1 筆；頁面沒有 JavaScript 錯誤', async () => {
      const F1 = await facts();
      // 所有送單請求都必須來自 I 案顧客明確選擇的日期；訂單增加數＝送單請求數（沒有任何其他日期的訂單）
      return { ok: JSON.stringify(F0.demand) === JSON.stringify(F1.demand) && JSON.stringify(F0.consents) === JSON.stringify(F1.consents)
          && ALLPOSTS.every((p) => p.tag === 'E' && p.date === '2026-12-09') && F1.orders - F0.orders === ALLPOSTS.length && ALLPOSTS.length <= 1 && errs.length === 0,
        detail: { F0, F1, posts: ALLPOSTS, errs: errs.slice(0, 5) } };
    });
    await browser.close();
  }
  await step('Z1', 'G', '真實 LINE 呼叫 0', async () => ({ ok: C.mf.real() === 0, detail: C.mf.real() }));
  try { await C.s.stop(); } catch {}
  const by = (l) => RESULTS.filter((r) => r.label === l);
  const sum = { total: RESULTS.length, pass: RESULTS.filter((r) => r.ok).length, fail: RESULTS.filter((r) => !r.ok).length,
    by_label: Object.fromEntries(['N', 'G'].map((l) => [l, { pass: by(l).filter((r) => r.ok).length, fail: by(l).filter((r) => !r.ok).length }])) };
  console.log(`\n合計 ${sum.pass}／${sum.total} 通過；` + Object.entries(sum.by_label).map(([k, v]) => `${k} ${v.pass}/${v.pass + v.fail}`).join('、'));
  if (OUT) fs.writeFileSync(OUT, JSON.stringify({ root: H.ROOT, started, finished: new RealDate().toISOString(), summary: sum, results: RESULTS }, null, 1));
  process.exit(sum.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
