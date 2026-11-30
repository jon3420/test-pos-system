// scripts/lib/r544p-part3.js — R54.4／MBV2-HF1-C6.2 PAYMENT_RETURN_CART_FLOW_ANALYTICS_FIX 驗收（第三部分：本機 Chrome 瀏覽器）
// 只供新驗收腳本載入；正式部署不載入。所有外部主機（LINE、LINE Pay 付款頁、第三方追蹤、地圖）在瀏覽器端一律攔截。
'use strict';
const fs = require('fs');
const path = require('path');
const C45 = require('./c45-common');
const { H, STORE, U, sleep } = C45;
const RealDate = Date;

let META_B11 = false;
module.exports = async function part3(X) {
  const { C, adm, pub, dbq, editDb, order, lpRequest, callback, ord, query, counts, reg, lpCtrl, lpCount, confirmsFor, S, P, ok, step, envFor, OFF, SHOT_DIR, chromium, NOT_RUN, today, popupSetup, dash, evt } = X;
  const browser = await chromium.launch(C45.launchOpts());
  const errs = [];
  const blocked = [];
  const SKEY = 'line_member_session_' + STORE;
  const sessVal = (u) => JSON.stringify({ member_session: S(u), display_name: '測試會員', is_friend: true, expires_at: RealDate.now() + 6 * 3600e3 });
  const pageUrl = () => `${C.s.base}/line-order.html?store_id=${STORE}`;
  const shot = async (page, name) => { try { await page.screenshot({ path: path.join(SHOT_DIR, name) }); } catch (e) { /* 截圖失敗不影響判定 */ } };
  const until = async (fn, ms = 8000) => { const t0 = Date.now(); for (;;) { let v = null; try { v = await fn(); } catch (e) { v = null; } if (v) return v; if (Date.now() - t0 > ms) return null; await sleep(150); } };
  async function newPage(opts = {}) {
    const context = await browser.newContext({ viewport: opts.viewport || { width: 390, height: 844 }, isMobile: opts.isMobile !== false, hasTouch: true, deviceScaleFactor: 1 });
    await context.addInitScript(([skey, sess, ls]) => {
      window.__C45_LIFF = {};
      try { // 被攔截的外部頁（例如付款頁）是不透明來源，不能存取 storage
        if (!sessionStorage.getItem('__r544seed')) {
          sessionStorage.setItem('__r544seed', '1');
          if (sess) localStorage.setItem(skey, sess); else localStorage.removeItem(skey);
          Object.entries(ls || {}).forEach(([k, v]) => localStorage.setItem(k, v));
        }
      } catch (e) { /* 測試種子：非本站頁面略過 */ }
    }, [SKEY, opts.u ? sessVal(opts.u) : '', opts.ls || {}]);
    const page = await context.newPage();
    const st = { events: [], held: [], hold: null };
    await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => { blocked.push(route.request().url().slice(0, 80)); return route.abort(); });
    await page.route(/\/api\//, async (route) => { if (st.hold && st.hold(route.request())) { st.held.push(route); return; } return route.continue(); });
    page.on('pageerror', (e) => errs.push((opts.tag || 'page') + ':' + e.message));
    page.on('dialog', (d) => d.accept());
    page.on('request', (r) => {
      if (/\/api\/analytics\/events/.test(r.url()) && r.method() === 'POST') { try { const b = JSON.parse(r.postData() || '{}'); st.events.push({ name: b.event_name, pid: Number(b.product_id), qty: Number(b.quantity), entry: b.metadata && b.metadata.detail_entry }); } catch (e) {} }
    });
    if (opts.url !== null) await page.goto(opts.url || pageUrl(), { waitUntil: 'domcontentloaded' });
    if (opts.waitMenu !== false && opts.url !== null) {
      await page.waitForFunction(() => typeof openProductDetail === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {});
      await sleep(opts.wait || 1500);
    }
    return { context, page, st };
  }
  const cartOf = (page) => page.evaluate(() => Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])));
  const det = (page) => page.evaluate(() => {
    const ov = document.querySelector('.pdm-overlay.pdm-open'); if (!ov) return { open: false };
    return { open: true, qty: Number((ov.querySelector('.pdm-qty-num') || {}).textContent || 0), label: ((ov.querySelector('.pdm-add-btn') || {}).textContent || '').trim(), note: ((ov.querySelector('.pdm-demand-note') || {}).innerText || '').trim(),
      disabled: !!(ov.querySelector('.pdm-add-btn') || {}).disabled, plusDisabled: !!(ov.querySelector('.pdm-plus') || {}).disabled, reason: ((ov.querySelector('.pdm-qty-reason') || {}).innerText || '').trim() };
  });
  const toastText = (page) => page.evaluate(() => (document.getElementById('toast') || {}).textContent || '');
  const successShown = (page) => page.evaluate(() => !!(document.getElementById('successScreen') && document.getElementById('successScreen').classList.contains('show')));
  const listReady = (page) => page.evaluate(() => document.querySelectorAll('.prod-card').length > 0 && getComputedStyle(document.getElementById('content')).display !== 'none' && !(document.getElementById('successScreen') || { classList: { contains: () => false } }).classList.contains('show'));
  const clickCardPlus = async (page, pid) => { const sel = `#pc-${pid} .prod-footer .plus, #pc-${pid} .prod-footer .add-btn`; await page.waitForSelector(sel, { timeout: 5000 }); await page.click(sel); await sleep(500); };
  const waitMine = async (page) => until(() => page.evaluate(() => typeof _pdMineValid === 'function' && _pdMineValid()), 10000);

  try {
    // ── B1：一般 LINE Pay 付款成功返回 → 繼續點餐 ──
    await step('B1', 'N', async () => {
      const o = await order(null, [[P.lp, 1]], 'linepay'); const r = await lpRequest(o); const loc = await callback(r.call);
      const A = await newPage({ tag: 'B1' });
      const n0 = await counts(); const lp0 = lpCount();
      await A.page.goto(C.s.base + loc, { waitUntil: 'domcontentloaded' });
      await until(() => A.page.evaluate(() => /付款成功/.test((document.getElementById('sucDetail') || {}).innerText || '')), 10000);
      const url0 = A.page.url();
      const tokSaved = await A.page.evaluate((ref) => { try { return !!(JSON.parse(localStorage.getItem('line_order_action_tokens_v1_store_001') || '{}')[ref]); } catch (e) { return false; } }, o.uuid);
      await shot(A.page, 'b1_linepay_success.png');
      await A.page.click('#successScreen.show .suc-btn');
      await sleep(3000);
      const v1 = { success: await successShown(A.page), list: await listReady(A.page), url: A.page.url() };
      await shot(A.page, 'b1_after_continue.png');
      await A.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(2500);
      const v2 = { success: await successShown(A.page), list: await listReady(A.page) };
      let v3 = null;
      try { await A.page.goBack({ waitUntil: 'domcontentloaded', timeout: 5000 }); await sleep(1500); v3 = { url: A.page.url(), success: await successShown(A.page).catch(() => false) }; } catch (e) { v3 = { url: A.page.url(), success: false, note: 'no-back-entry' }; }
      const n1 = await counts(); const lp1 = lpCount();
      const u1 = new URL(v1.url);
      ok(!/order_tok=/.test(url0) && tokSaved && !v1.success && v1.list && !u1.searchParams.has('linepay') && !u1.searchParams.has('order') && !u1.searchParams.has('order_ref') && u1.searchParams.get('store_id') === STORE
        && !v2.success && v2.list && !(v3 && v3.success && /linepay=success/.test(v3.url)) && n1.orders === n0.orders && n1.attempts === n0.attempts && n1.purchase === n0.purchase && lp1.confirm === lp0.confirm && lp1.request === lp0.request,
      'B1 [BR] LINE Pay 成功返回 →「繼續點餐」回到同店可操作的商品列表、移除付款返回參數（保留店別）；重新整理與返回不再進入成功頁；憑證自網址移除並保存；沒有新增訂單、付款嘗試、成交或 Confirm', 'N',
      JSON.stringify({ url0: url0.replace(/order_ref=[^&]+/, 'order_ref=…'), tokSaved, v1, v2, v3, n0, n1, lp0, lp1 }));
      await A.context.close();
    });
    // ── B2：付款結果查詢晚到；顧客已離開成功頁 ──
    await step('B2', 'N', async () => {
      const CKEY = 'line_order_cart_' + STORE;
      const cartJson = JSON.stringify({ version: 1, store_id: STORE, cart: { [P.plain]: 2 }, cart_created_at: Date.now(), cart_updated_at: Date.now() });
      const o = await order(null, [[P.plain, 2]], 'linepay'); const r = await lpRequest(o); const loc = await callback(r.call);
      const A = await newPage({ tag: 'B2', ls: { [CKEY]: cartJson } });
      let first = true;
      A.st.hold = (req) => { if (/\/api\/line-orders\/query/.test(req.url()) && first) { first = false; return true; } return false; };
      await A.page.goto(C.s.base + loc, { waitUntil: 'domcontentloaded' }); await sleep(1500);
      const pending = await A.page.evaluate(() => /正在確認付款結果/.test((document.getElementById('sucDetail') || {}).innerText || ''));
      await A.page.click('#successScreen.show .suc-btn');
      await sleep(3500);
      for (const h of A.st.held.splice(0)) { try { await h.continue(); } catch (e) {} }
      await sleep(2500);
      const v = { success: await successShown(A.page), list: await listReady(A.page), cart: await cartOf(A.page).catch(() => null), toast: await toastText(A.page), stored: await A.page.evaluate((k) => localStorage.getItem(k), CKEY) };
      await shot(A.page, 'b2_late_response_after_continue.png');
      ok(pending && !v.success && v.list && v.cart && !v.cart[P.plain] && !v.stored && /已付款成功/.test(v.toast),
        'B2 [BR] 成功頁在付款結果回來前就按「繼續點餐」：晚到的查詢回應不把顧客拉回付款畫面；新頁面背景核對伺服器已付款且購物車未改動 → 清空同一份購物車並提示', 'N', JSON.stringify({ pending, v }));
      await A.context.close();
    });
    await step('B2b', 'N', async () => {
      const CKEY = 'line_order_cart_' + STORE;
      const cartJson = JSON.stringify({ version: 1, store_id: STORE, cart: { [P.plain]: 1 }, cart_created_at: Date.now(), cart_updated_at: Date.now() });
      const o = await order(null, [[P.plain, 1]], 'linepay'); const r = await lpRequest(o); const loc = await callback(r.call);
      const A = await newPage({ tag: 'B2b', ls: { [CKEY]: cartJson } });
      let n = 0;
      A.st.hold = (req) => /\/api\/line-orders\/query/.test(req.url()) && (++n <= 2);
      await A.page.goto(C.s.base + loc, { waitUntil: 'domcontentloaded' }); await sleep(1500);
      await A.page.click('#successScreen.show .suc-btn'); await sleep(3500); // 新頁面背景核對的查詢也被暫停
      await A.page.waitForFunction(() => document.querySelectorAll('.prod-card').length > 0, null, { timeout: 15000 }).catch(() => {});
      await A.page.evaluate((id) => addCart(id), P.tofu); await sleep(400); // 顧客在核對結果回來前就改了購物車
      for (const h of A.st.held.splice(0)) { try { await h.continue(); } catch (e) {} }
      await sleep(2500);
      const v = { success: await successShown(A.page), cart: await cartOf(A.page), toast: await toastText(A.page) };
      ok(!v.success && v.cart[P.tofu] === 1 && v.cart[P.plain] === 1 && /已付款成功/.test(v.toast),
        'B2b [BR] 核對結果回來前顧客已改動購物車：不清空、不覆蓋新流程，只提示上一筆已付款', 'N', JSON.stringify(v));
      await A.context.close();
    });
    // ── B3：宅配 LINE Pay 成功返回 →「繼續選購」 ──
    await step('B3', 'N', async () => {
      await sleep(1050);
      const sr = await pub('POST', '/api/line-shipping', { items: [{ product_id: P.ship, qty: 1 }], recipient_name: '宅配測試', phone: '0912000222', postal_code: '100', city: '台北市', district: '中正區', address: '測試路2號', payment_method: 'linepay', arrival_type: 'asap' });
      const d = sr.json.data; const r = await lpRequest(d); const loc = await callback(r.call);
      const A = await newPage({ tag: 'B3', url: C.s.base + loc, waitMenu: false });
      await until(() => A.page.evaluate(() => document.getElementById('successScreen').classList.contains('show')), 10000); await sleep(800);
      await shot(A.page, 'b3_shipping_success.png');
      await A.page.click('#successScreen.show .suc-btn'); await sleep(3500);
      const v = await A.page.evaluate(() => ({ success: document.getElementById('successScreen').classList.contains('show'), content: getComputedStyle(document.getElementById('content')).display, items: document.querySelectorAll('#prodGrid > *').length, url: location.href }));
      await shot(A.page, 'b3_shipping_after_continue.png');
      ok(!v.success && v.content !== 'none' && v.items > 0 && !/linepay=/.test(v.url),
        'B3 [BR] 宅配 LINE Pay 成功返回 →「繼續選購」回到可操作的宅配商品頁（基準只隱藏結果畫面、商品頁空白）', 'N', JSON.stringify(v));
      await A.context.close();
    });

    // ── B4：快速點餐＋本人登記份數 ──
    await step('B4', 'N', async () => {
      await reg(U(30), P.claw, 5);
      const A = await newPage({ tag: 'B4', u: U(30) }); await waitMine(A.page);
      await clickCardPlus(A.page, P.claw); const c1 = await cartOf(A.page); const t1 = await toastText(A.page);
      await A.page.evaluate((id) => { chgQty(id, -1); chgQty(id, -1); chgQty(id, -1); }, P.claw); await sleep(300);
      await clickCardPlus(A.page, P.claw); const c2 = await cartOf(A.page);
      await clickCardPlus(A.page, P.claw); const c3 = await cartOf(A.page); const d3 = await det(A.page);
      await A.page.evaluate(() => { try { ProductDetailModal.close(); } catch (e) {} });
      await clickCardPlus(A.page, P.plain); await clickCardPlus(A.page, P.plain); const c4 = await cartOf(A.page);
      const ev = A.st.events.filter((e) => e.name === 'add_to_cart' && e.pid === P.claw).map((e) => e.qty);
      await shot(A.page, 'b4_quick_fill.png');
      ok(c1[P.claw] === 5 && /補貨登記加入 5 份/.test(t1) && c2[P.claw] === 5 && c3[P.claw] === 5 && d3.open && c4[P.plain] === 2 && JSON.stringify(ev) === JSON.stringify([5, 3]),
        'B4 [BR] 快速點餐：有登記 5、購物車 0 → ＋一次加入 5；購物車 2 → 只補 3；已達登記需求再按＋不自動多加（改開詳情）；沒有登記的商品維持加 1；加購事件只記實際加入份數', 'N',
        JSON.stringify({ c1: c1[P.claw], t1, c2: c2[P.claw], c3: c3[P.claw], d3open: d3.open, c4: c4[P.plain], ev }));
      await A.context.close();
    });
    await step('B5', 'N', async () => {
      // 尚需 5、今日可再加入 3（鳳爪今日額度 3）→ 加入 3 並說明其餘 2 份保留；再按 → 0 份不加入
      await reg(U(29), P.wing, 5);
      const A = await newPage({ tag: 'B5', u: U(29) }); await waitMine(A.page);
      await clickCardPlus(A.page, P.wing); const c1 = await cartOf(A.page); const t1 = await toastText(A.page);
      await clickCardPlus(A.page, P.wing); const c2 = await cartOf(A.page); const t2 = await toastText(A.page); const d2 = await det(A.page);
      ok(c1[P.wing] === 3 && /其餘 2 份需求會保留/.test(t1) && c2[P.wing] === 3,
        'B5 [BR] 尚需 5、可再加入 3 → 加入 3 並提示其餘 2 份需求保留；可再加入 0 → 不加入', 'N', JSON.stringify({ c1: c1[P.wing], t1, c2: c2[P.wing], t2, d2 }));
      await A.context.close();
    });
    await step('B6', 'N', async () => {
      // 已完成 1（現金）＋訂購中 1（LINE Pay 待付款）→ 尚待 3；顧客手動放 6 不擅自減少；本人資料晚到／失敗不猜
      await reg(U(28), P.tofu, 5);
      await order(U(28), [[P.tofu, 1]], 'cash'); await order(U(28), [[P.tofu, 1]], 'linepay');
      const A = await newPage({ tag: 'B6', u: U(28) }); await waitMine(A.page);
      await clickCardPlus(A.page, P.tofu); const c1 = await cartOf(A.page);
      await A.page.evaluate((id) => { chgQty(id, 1); chgQty(id, 1); chgQty(id, 1); }, P.tofu); await sleep(300); // 手動放到 6
      await A.page.evaluate(() => _pdReloadMine()); await sleep(1500);
      const c2 = await cartOf(A.page);
      await A.context.close();
      // 本人資料讀取中：不預選、不猜份數（只加 1）
      const B = await newPage({ tag: 'B6b', u: U(28), url: null });
      B.st.hold = (req) => /\/api\/product-demand\/mine/.test(req.url());
      await B.page.goto(pageUrl(), { waitUntil: 'domcontentloaded' });
      await B.page.waitForFunction(() => document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }); await sleep(1200);
      await clickCardPlus(B.page, P.tofu); const c3 = await cartOf(B.page); const t3 = await toastText(B.page);
      for (const h of B.st.held.splice(0)) { try { await h.continue(); } catch (e) {} }
      await B.context.close();
      ok(c1[P.tofu] === 3 && c2[P.tofu] === 6 && c3[P.tofu] === 1,
        'B6 [BR] 已完成 1＋訂購中 1 → 只補尚待購買的 3；顧客手動放到 6 不被減少；本人登記尚未確認時不猜份數（照一般加 1 並說明）', 'N', JSON.stringify({ c1: c1[P.tofu], c2: c2[P.tofu], c3: c3[P.tofu], t3 }));
    });

    // ── B7：先看商品再加購 ──
    await adm('PUT', '/api/settings', { line_order_add_mode: 'detail_first' });
    await step('B7', 'N', async () => {
      await reg(U(27), P.big, 5);
      const A = await newPage({ tag: 'B7', u: U(27) }); await waitMine(A.page);
      await clickCardPlus(A.page, P.plain); const d1 = await det(A.page); const c1 = await cartOf(A.page);
      if (!d1.open) { ok(false, 'B7 [BR] 先看商品再加購：＋開啟詳情、不改購物車（實際行為檢查）', 'N', '按商品卡＋後沒有開啟詳情；購物車：' + JSON.stringify(c1)); await A.context.close(); return; }
      await A.page.click('.pdm-overlay.pdm-open .pdm-plus'); await A.page.click('.pdm-overlay.pdm-open .pdm-minus'); await A.page.click('.pdm-overlay.pdm-open .pdm-plus'); // 重畫不增加開啟事件
      await A.page.click('.pdm-overlay.pdm-open .pdm-add-btn'); await sleep(1500);
      const c2 = await cartOf(A.page);
      const card = await A.page.evaluate((id) => ({ minus: !!document.querySelector(`#pc-${id} .prod-footer .minus`), inCart: ((document.querySelector(`#pc-${id} .card-in-cart`) || {}).textContent || '') }), P.plain);
      await A.page.click(`#pc-${P.plain} .prod-name`); await sleep(500); const d2 = await det(A.page);
      await A.page.evaluate(() => ProductDetailModal.close());
      await clickCardPlus(A.page, P.big); const d3 = await det(A.page);
      await A.page.click('.pdm-overlay.pdm-open .pdm-minus'); await sleep(200);
      await A.page.evaluate(() => _pdReloadMine()); await sleep(1500); const d4 = await det(A.page);
      await A.page.click('.pdm-overlay.pdm-open .pdm-add-btn'); await sleep(1800); const c3 = await cartOf(A.page);
      const vi = A.st.events.filter((e) => e.name === 'view_item');
      await shot(A.page, 'b7_detail_first_card.png');
      ok(d1.open && !c1[P.plain] && c2[P.plain] === 2 && !card.minus && card.inCart.trim() === '2' /* R54.4 RESTOCK_ENTRY_CARD_DETAIL_UI_FIX 需求 2：舊斷言 /已加入 2 份/ → 新斷言「只顯示數字 2」；份數斷言不變 */ && d2.open && d3.open && d3.qty === 5 && /加入購物車 5 份/.test(d3.label) && d4.qty === 4 && c3[P.big] === 4
        && vi.length === 3 && vi[0].entry === 'card_plus' && vi[1].entry === 'card' && vi[2].entry === 'card_plus',
      'B7 [BR] 先看商品再加購：＋開啟詳情、不改購物車；選份數後才加入；商品卡只顯示已加入數量（不顯示減少）；名稱／圖片開同一詳情；登記 5 預選 5，顧客改成 4 後重新讀取登記不改回；詳情每次開啟只記 1 次（附入口來源）', 'N',
      JSON.stringify({ d1: d1.open, c1: c1[P.plain], c2: c2[P.plain], card, d2: d2.open, d3: [d3.qty, d3.label], d4: d4.qty, c3: c3[P.big], vi }));
      await A.context.close();
    });
    await step('B8', 'N', async () => {
      // 加入前重新確認可加入量：開啟時可加 5，按下加入前伺服器額度改成 3 → 只加入 3 並說明；額度用完 → 不加入、不顯示成功
      const A = await newPage({ tag: 'B8' });
      await A.page.click(`#pc-${P.claw} .prod-name`); await sleep(500); // 兩版都存在的開啟方式（點商品名稱）
      for (let i = 0; i < 4; i++) await A.page.click('.pdm-overlay.pdm-open .pdm-plus');
      const d0 = await det(A.page);
      await editDb((db) => { db.run('UPDATE products SET line_quota_daily=3 WHERE id=? AND store_id=?', [P.claw, STORE]); });
      await A.page.click('.pdm-overlay.pdm-open .pdm-add-btn'); await sleep(2500);
      const c1 = await cartOf(A.page); const t1 = await toastText(A.page);
      await A.page.evaluate(() => { try { ProductDetailModal.close(); } catch (e) {} });
      await A.page.click(`#pc-${P.plain} .prod-name`); await sleep(500); await A.page.click('.pdm-overlay.pdm-open .pdm-plus');
      // 今日額度用完且可預約下個營業日時，系統會改加入預購（既有規則）；這裡改為店家剛把商品暫停販售 → 目前可加入量為 0
      await editDb((db) => { db.run("UPDATE products SET sale_status='paused' WHERE id=? AND store_id=?", [P.plain, STORE]); });
      const mm = await pub('GET', '/api/line-menu'); const mp = ((mm.json && mm.json.data && mm.json.data.products) || []).find((x) => x.id === P.plain) || {};
      await A.page.click('.pdm-overlay.pdm-open .pdm-add-btn'); await sleep(2500);
      const c2 = await cartOf(A.page); const d2 = await det(A.page); const t2 = await toastText(A.page);
      ok(d0.qty === 5 && c1[P.claw] === 3 && /已加入 3 份（原選 5 份）/.test(t1) && !c2[P.plain] && d2.open && !/已加入/.test(d2.label) && mp.sale_status === 'paused',
        'B8 [BR][FX] 送出加入時重新計算：伺服器額度在開啟後變少 → 只加入實際可加入量並說明；開啟後商品被暫停（可加入量 0）→ 不加入、不顯示加入成功', 'N', JSON.stringify({ d0: d0.qty, c1: c1[P.claw], t1, c2: c2[P.plain], d2, t2 }));
      await editDb((db) => { db.run("UPDATE products SET line_quota_daily=50, line_quota_sold=0, sale_status='available' WHERE id IN (?,?) AND store_id=?", [P.claw, P.plain, STORE]); });
      await A.context.close();
    });
    await step('B9', 'N', async () => {
      // 推薦（湊免運）入口跟隨設定；購物車仍可增減
      const A = await newPage({ tag: 'B9' });
      await A.page.evaluate((id) => { cart[id] = { product: allProducts.find((p) => p.id == id), qty: 1 }; updateBar(); }, P.tofu);
      const rendered = await A.page.evaluate(() => { try { renderDeliveryFreeRecommendations({ visible: true, reached: false, isOutOfRange: false, remaining: 50 }); } catch (e) { return 'err:' + e.message; } return document.querySelectorAll('.delivery-free-reco__item').length; });
      let recoOpened = null, cartAfterReco = null;
      if (typeof rendered === 'number' && rendered > 0) {
        await A.page.evaluate(() => document.querySelector('.delivery-free-reco__item').click()); await sleep(500);
        recoOpened = (await det(A.page)).open; cartAfterReco = await cartOf(A.page);
        await A.page.evaluate(() => { try { ProductDetailModal.close(); } catch (e) {} });
      } else NOT_RUN.push('B9 推薦入口：本機資料沒有符合「湊免運」條件的推薦商品（' + rendered + '）');
      await A.page.evaluate((id) => chgQty(id, -1), P.tofu); await sleep(300); const c2 = await cartOf(A.page);
      ok((rendered === 0 || (recoOpened === true && Object.values(cartAfterReco).reduce((a, b) => a + b, 0) === 1)) && !c2[P.tofu],
        'B9 [BR] 先看商品再加購：湊免運推薦按鈕也改為開啟詳情（不直接加入）；購物車仍可減少／移除', 'N', JSON.stringify({ rendered, recoOpened, cartAfterReco, c2 }));
      await A.context.close();
    });
    await adm('PUT', '/api/settings', { line_order_add_mode: 'quick_add' });

    // ── B10：一起加入 → 直接開購物車 ──
    await step('B10', 'N', async () => {
      await reg(U(26), P.claw, 2); await reg(U(26), P.big, 2); await reg(U(26), P.wing, 5);
      const A = await newPage({ tag: 'B10', u: U(26) }); await waitMine(A.page);
      await A.page.evaluate(() => openMyDemandsSheet()); await sleep(1200);
      await A.page.click('#dmBundleBtn'); await sleep(1500);
      if (await A.page.$('.db-ctx-btn[data-mode="takeout"][data-day="today"]')) { await A.page.click('.db-ctx-btn[data-mode="takeout"][data-day="today"]'); await sleep(500); }
      // 送出前，鳳爪改為暫停販售（模擬背景已取得最新菜單）→ 部分成功
      await A.page.evaluate((id) => { const p = allProducts.find((x) => x.id == id); if (p) p.sale_status = 'paused'; }, P.big);
      await A.page.click('#dbSubmit'); await A.page.click('#dbSubmit').catch(() => {}); await sleep(1200);
      const v = await A.page.evaluate(() => ({ cartOpen: document.getElementById('cartSheet').classList.contains('show'), demandOpen: !!(document.getElementById('demandOverlay') && document.getElementById('demandOverlay').classList.contains('show')),
        res: ((document.getElementById('c62BundleResult') || {}).innerText || '') }));
      const c = await cartOf(A.page);
      await A.page.evaluate(() => _pdReloadMine()); await sleep(1500);
      const v2 = await A.page.evaluate(() => ({ cartOpen: document.getElementById('cartSheet').classList.contains('show'), demandOpen: !!(document.getElementById('demandOverlay') && document.getElementById('demandOverlay').classList.contains('show')) }));
      const orders0 = (await dbq("SELECT COUNT(*) AS c FROM orders WHERE line_user_id=?", [U(26)]))[0].c;
      await shot(A.page, 'b10_bundle_open_cart.png');
      ok(v.cartOpen && !v.demandOpen && /已加入：/.test(v.res) && /測試豬心 2 份/.test(v.res) && /測試鳳爪 3 份/.test(v.res) && /未加入：.*測試大照片品/.test(v.res) && /登記都會保留/.test(v.res)
        && c[P.claw] === 2 && c[P.wing] === 3 && !c[P.big] && v2.cartOpen && !v2.demandOpen && orders0 === 0,
      'B10 [BR] 我的登記一起加入（含連點、部分成功）：關閉登記視窗並立即開啟購物車，列出已加入與未加入原因（登記保留）；之後的登記重新讀取不把畫面切回；不建立訂單', 'N', JSON.stringify({ v, c, v2, orders0 }));
      await A.context.close();
    });
    await step('B11', 'G', async () => { META_B11 = true;
      // 全部失敗：留在原視窗並顯示原因
      await reg(U(25), P.big, 2);
      const A = await newPage({ tag: 'B11', u: U(25) }); await waitMine(A.page);
      await A.page.evaluate(() => openDemandBundleSheet('test')); await sleep(1500);
      if (await A.page.$('.db-ctx-btn[data-mode="takeout"][data-day="today"]')) { await A.page.click('.db-ctx-btn[data-mode="takeout"][data-day="today"]'); await sleep(500); }
      await A.page.evaluate((id) => { const p = allProducts.find((x) => x.id == id); if (p) p.sale_status = 'paused'; }, P.big);
      await A.page.click('#dbSubmit'); await sleep(1000);
      const v = await A.page.evaluate(() => ({ cartOpen: document.getElementById('cartSheet').classList.contains('show'), demandOpen: document.getElementById('demandOverlay').classList.contains('show'), res: ((document.getElementById('dbResult') || {}).innerText || ''), panel: ((document.getElementById('demandPanel') || {}).innerText || '').slice(0, 400) }));
      ok(!v.cartOpen && v.demandOpen, 'B11 [BR] 一起加入全部失敗：留在原視窗、不開購物車、不建立訂單', 'G', JSON.stringify({ cartOpen: v.cartOpen, demandOpen: v.demandOpen }));
      ok(/未加入/.test(v.res) || /都無法加入購物車/.test(v.panel), 'B11b [BR] 一起加入全部失敗：說明真正原因（商品剛停售／額度已滿，登記保留），不是要求重新選擇取餐方式', 'N', JSON.stringify(v));
      await A.context.close();
    });

    // ── B12：手機商品詳情排版（豬心／鳳爪類：大照片＋登記提示＋管理登記＋一起加入）──
    await step('B12', 'G', async () => {
      await reg(U(24), P.claw, 5); await reg(U(24), P.wing, 2); await reg(U(24), P.big, 1);
      const res = [];
      for (const [w, h, zoom] of [[320, 568, 1], [360, 640, 1], [390, 844, 1], [414, 736, 1], [360, 640, 1.3]]) {
        const A = await newPage({ tag: 'B12', u: U(24), viewport: { width: w, height: h } }); await waitMine(A.page);
        // 文字放大近似：只放大詳情的內容（名稱、說明、數量、按鈕），不放大整頁（整頁 zoom 也會放大 vh／dvh，與手機「字體大小」設定不同）
        if (zoom !== 1) await A.page.addStyleTag({ content: `.pdm-body,.pdm-footer,.pdm-extra{zoom:${zoom}}` });
        for (const pid of [P.claw, P.wing]) {
          await A.page.evaluate((id) => { try { ProductDetailModal.close(); } catch (e) {} openProductDetail(id); }, pid); await sleep(700);
          const m = await A.page.evaluate(() => {
            const vis = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); const vh = window.innerHeight, vw = window.innerWidth; const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
              const top = document.elementFromPoint(Math.min(Math.max(cx, 0), vw - 1), Math.min(Math.max(cy, 0), vh - 1)); return { inView: r.top >= -1 && r.bottom <= vh + 1 && r.height > 0, hit: !!top && (top === el || el.contains(top)), r: [Math.round(r.top), Math.round(r.bottom)] }; };
            const ov = document.querySelector('.pdm-overlay.pdm-open');
            const add = vis(ov.querySelector('.pdm-add-btn'));
            const sc = ov.querySelector('.pdm-scroll'); const row = ov.querySelector('.pdm-qty-row');
            if (row) row.scrollIntoView({ block: 'nearest' });
            const plus = vis(ov.querySelector('.pdm-plus')); const name = ov.querySelector('.pdm-name'); if (name) name.scrollIntoView({ block: 'nearest' }); const nm = vis(name);
            const close = vis(ov.querySelector('.pdm-close'));
            const foot = ov.querySelector('.pdm-footer').getBoundingClientRect().height;
            const qrow = ov.querySelector('.pdm-qty-row'); const sc0 = ov.querySelector('.pdm-scroll'); if (sc0) sc0.scrollTop = 0;
            const qVis0 = qrow ? (qrow.getBoundingClientRect().bottom <= ov.querySelector('.pdm-footer').getBoundingClientRect().top + 1) : null;
            const sheet = ov.querySelector('.pdm-sheet').getBoundingClientRect();
            return { add, plus, name: nm, close, foot: Math.round(foot), qVis0, sheetTop: Math.round(sheet.top), scrollable: sc ? sc.scrollHeight > sc.clientHeight + 1 : null, canScroll: sc ? getComputedStyle(sc).overflowY : null, vh: window.innerHeight };
          });
          await shot(A.page, `b12_detail_${pid}_${w}x${h}${zoom !== 1 ? '_zoom' : ''}.png`);
          res.push({ w, h, zoom, pid, ...m });
        }
        await A.context.close();
      }
      const bad = res.filter((x) => !(x.add && x.add.inView && x.add.hit && x.plus && x.plus.inView && x.plus.hit && x.name && x.name.inView && x.close && x.close.inView && x.sheetTop >= 0));
      const tall = res.filter((x) => x.zoom === 1 && !(x.foot <= Math.round(x.vh * 0.2)));
      ok(!tall.length, 'B12b [BR] 手機排版代理指標：固定底部只保留小計與加入按鈕，高度不超過可視高度 20%（登記管理、一起加入移到可捲動內容區；實機可視高度較小時較不易遮住數量列）', 'N',
        JSON.stringify(res.filter((x) => x.zoom === 1).map((x) => [x.w, x.h, x.pid, x.foot, x.qVis0])));
      ok(!bad.length, 'B12 [BR] 手機商品詳情（320×568／360×640／390×844／414×736／詳情文字放大 1.3 倍；大照片＋登記提示＋管理登記＋一起加入）：關閉鈕、名稱、數量加減、加入按鈕都在畫面內且未被遮住，內容區可捲動（桌面 Chrome 手機模擬下基準同樣通過，作為防退化）', 'G', JSON.stringify(bad.length ? bad : res.map((x) => [x.w, x.h, x.zoom, x.pid, x.add && x.add.r])));
    });
    await step('B13', 'N', async () => {
      // 不足額度時加號停用且原因可見；仍能減少
      const A = await newPage({ tag: 'B13' });
      await A.page.evaluate((id) => { addCart(id); }, P.wing); await sleep(300);
      await A.page.evaluate((id) => openProductDetail(id), P.wing); await sleep(500);
      // R54.4 DETAIL_CART_QTY_SYNC 規格變更：購物車已有 1 → 詳情顯示總份數 1、上限為總份數 3（舊斷言：本次最多再加 2）；加號停用、原因可見、可減少的檢查不變
      const d0 = await det(A.page);
      await A.page.click('.pdm-overlay.pdm-open .pdm-plus'); await A.page.click('.pdm-overlay.pdm-open .pdm-plus'); const d = await det(A.page);
      await A.page.click('.pdm-overlay.pdm-open .pdm-minus'); const d2 = await det(A.page);
      await shot(A.page, 'b13_plus_disabled_reason.png');
      ok(d0.qty === 1 && d.qty === 3 && d.plusDisabled && /最多可訂 3 份/.test(d.reason) && d2.qty === 2 && !d2.plusDisabled,
        'B13 [BR] 鳳爪今日額度 3、購物車已有 1 → 詳情顯示 1、總份數最多 3：加號停用並顯示原因；仍可減少', 'N', JSON.stringify({ d0, d, d2 }));
      await A.context.close();
    });

    // ── B14：付款恢復入口（一般 LINE）──
    await step('B14', 'N', async () => {
      const o = await order(null, [[P.lp, 1]], 'linepay'); lpCtrl({ confirm: '1142' }); const r = await lpRequest(o); const loc = await callback(r.call); lpCtrl({});
      lpCtrl({ confirmMode: 'drop', inquiry: '1150' }); const ou = await order(null, [[P.lp, 1]], 'linepay'); const ru = await lpRequest(ou); await callback(ru.call); lpCtrl({});
      const phone = (await ord(o.uuid)).customer_phone;
      // 付款失敗返回頁：頁首提示原訂單＋重新付款
      const A = await newPage({ tag: 'B14', url: C.s.base + loc });
      await until(() => A.page.$('#c62PayReturnBanner [data-c62-act="repay"] button'), 8000);
      const banner = await A.page.evaluate(() => ({ txt: ((document.getElementById('c62PayReturnBanner') || {}).innerText || ''), url: location.href }));
      await shot(A.page, 'b14_fail_return_banner.png');
      // 查詢訂單 → 詳情：重新付款（原訂單），不提供再次購買
      await A.page.evaluate(([no, ph]) => { openQuerySheet(); document.getElementById('qOrderNo').value = no; document.getElementById('qPhone').value = ph; doQuery(); }, [o.order_number, phone]); await sleep(1500);
      const dv = await A.page.evaluate(() => ({ act: (document.querySelector('#detailBody [data-c62-act]') || {}).getAttribute ? document.querySelector('#detailBody [data-c62-act]').getAttribute('data-c62-act') : null, btn: ((document.querySelector('#detailBody [data-c62-act] button') || {}).textContent || ''), rebuy: !!Array.from(document.querySelectorAll('#detailBody button')).find((b) => /再次購買/.test(b.textContent)) }));
      await shot(A.page, 'b14_detail_repay.png');
      const lp0 = lpCount();
      if (await A.page.$('#detailBody [data-c62-act="repay"] button')) { await A.page.click('#detailBody [data-c62-act="repay"] button'); await sleep(2000); }
      const lp1 = lpCount();
      // 結果不明：只能重新查詢
      await A.page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await sleep(2000);
      await A.page.evaluate(([no, ph]) => { openQuerySheet(); document.getElementById('qOrderNo').value = no; document.getElementById('qPhone').value = ph; doQuery(); }, [ou.order_number, (await ord(ou.uuid)).customer_phone]); await sleep(1500);
      const du = await A.page.evaluate(() => ({ act: document.querySelector('#detailBody [data-c62-act]') ? document.querySelector('#detailBody [data-c62-act]').getAttribute('data-c62-act') : null, rebuy: !!Array.from(document.querySelectorAll('#detailBody button')).find((b) => /再次購買/.test(b.textContent)), repay: !!document.querySelector('#detailBody [data-c62-act="repay"]') }));
      await shot(A.page, 'b14_under_review_detail.png');
      await A.context.close();
      // 另一台裝置（沒有憑證、未登入）：不顯示可點的重新付款
      const B = await newPage({ tag: 'B14b' });
      await B.page.evaluate(([no, ph]) => { openQuerySheet(); document.getElementById('qOrderNo').value = no; document.getElementById('qPhone').value = ph; doQuery(); }, [o.order_number, phone]); await sleep(1500);
      const db = await B.page.evaluate(() => document.querySelector('#detailBody [data-c62-act]') ? document.querySelector('#detailBody [data-c62-act]').getAttribute('data-c62-act') : null);
      await B.context.close();
      ok(/重新付款（原訂單）/.test(banner.txt) && !/linepay=/.test(banner.url) && dv.act === 'repay' && /重新付款/.test(dv.btn) && !dv.rebuy && lp1.request === lp0.request + 1
        && du.act === 'review' && !du.rebuy && !du.repay && db === 'need_auth',
      'B14 [BR] 一般 LINE：付款失敗返回頁、查詢訂單詳情都提供「重新付款（原訂單）」（不提供再次購買）且點擊後只建立 1 次付款請求；結果不明只提供重新查詢；沒有本人憑證的裝置不提供付款按鈕', 'N',
      JSON.stringify({ banner: banner.txt.slice(0, 120), dv, lp0, lp1, du, db }));
    });
    // ── B15：宅配我的訂單 → 重新付款 ──
    await step('B15', 'N', async () => {
      await sleep(1050);
      const sr = await pub('POST', '/api/line-shipping', { items: [{ product_id: P.ship, qty: 1 }], recipient_name: '宅配恢復', phone: '0912000333', postal_code: '100', city: '台北市', district: '中正區', address: '測試路3號', payment_method: 'linepay', arrival_type: 'asap' });
      const d = sr.json.data; lpCtrl({ confirm: '1142' }); const r = await lpRequest(d); const loc = await callback(r.call); lpCtrl({});
      const A = await newPage({ tag: 'B15', url: C.s.base + loc, waitMenu: false }); await sleep(2500); // 返回頁保存憑證
      await A.page.goto(`${C.s.base}/line-shipping.html?store_id=${STORE}`, { waitUntil: 'domcontentloaded' }); await sleep(2500);
      await A.page.evaluate(() => loadMyOrders('0912000333', '', true)); await sleep(1500);
      await A.page.evaluate(() => openShipOrderDetail(0)); await sleep(500);
      const v = await A.page.evaluate(() => ({ act: document.querySelector('#shipDetailBody [data-c62-act]') ? document.querySelector('#shipDetailBody [data-c62-act]').getAttribute('data-c62-act') : null }));
      await shot(A.page, 'b15_shipping_repay.png');
      const lp0 = lpCount();
      if (v.act === 'repay') { await A.page.click('#shipDetailBody [data-c62-act="repay"] button'); await sleep(2000); }
      ok(v.act === 'repay' && lpCount().request === lp0.request + 1, 'B15 [BR] 宅配：我的訂單詳情提供「重新付款（原訂單）」，點擊後建立 1 次付款請求', 'N', JSON.stringify({ v, lp0, lp1: lpCount() }));
      await A.context.close();
    });
    // ── B16：快閃付款頁（確定失敗）→ 取消此單並重新訂購；查單詳情回到付款頁 ──
    await step('B16', 'N', async () => {
      const T = await popupSetup();
      const o = await T.pOrder('linepay'); const r = await T.pRequest(o); lpCtrl({ confirm: '1142' }); await T.pCb(r.call); lpCtrl({});
      const ls = { line_popup_pay_tokens_v1: JSON.stringify({ [o.payment.ref]: { t: o.payment.token, at: Date.now() } }) };
      const A = await newPage({ tag: 'B16', ls, url: `${C.s.base}/popup-order?session=${encodeURIComponent(T.SC)}&popup_pay_ref=${encodeURIComponent(o.payment.ref)}`, waitMenu: false });
      await until(() => A.page.$('[data-testid="popup-payment-state"]'), 12000); await sleep(800);
      const v0 = await A.page.evaluate(() => ({ state: ((document.querySelector('[data-testid="popup-payment-state"]') || {}).textContent || ''), abandon: !!document.getElementById('popupPayAbandonBtn'), cash: !!document.getElementById('popupPaySwitchCashBtn') }));
      await shot(A.page, 'b16_popup_failed_actions.png');
      if (v0.abandon) { await A.page.click('#popupPayAbandonBtn'); await sleep(3000); }
      const x = await T.pOrd(o); const al = await T.pAlloc(o);
      const url = A.page.url();
      await A.context.close();
      ok(/付款失敗/.test(v0.state) && v0.abandon && v0.cash && x.order_status === 'cancelled' && al.every((a) => a.status === 'released') && !/popup_pay_ref/.test(url),
        'B16 [BR] 快閃付款確定失敗：付款頁提供「改用現金」與「取消此單並重新訂購」；取消重訂後舊單取消、名額釋放，前往全新購物流程', 'N', JSON.stringify({ v0, x: x.order_status, al, url: url.replace(C.s.base, '') }));
    });

    // ── B17：後台設定畫面 ──
    await step('B17', 'N', async () => {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      await ctx.addInitScript(([t]) => { if (!sessionStorage.getItem('__seeded')) { localStorage.setItem('pos_store_token', t); localStorage.setItem('pos_store_info', JSON.stringify({ store_id: 'store_001', store_name: '測試店' })); sessionStorage.setItem('__seeded', '1'); } }, [C.tok]);
      const pg = await ctx.newPage(); pg.on('pageerror', (e) => errs.push('admin:' + e.message));
      await pg.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
      await pg.goto(C.s.base + '/'); await pg.waitForFunction(() => typeof window.showPage === 'function', null, { timeout: 15000 });
      await pg.evaluate(() => { showPage('settings'); }); await sleep(800);
      await pg.evaluate(() => { try { switchSettingsTab('line_entry'); } catch (e) {} }); await sleep(1500);
      const has = await until(() => pg.$('#lineOrderAddModeBox input[value="detail_first"]'), 6000);
      if (has) { await pg.check('#lineOrderAddModeBox input[value="detail_first"]'); await pg.click('#loamSaveBtn'); await sleep(1200); }
      await shot(pg, 'b17_admin_add_mode.png');
      const saved = (await dbq("SELECT value FROM settings WHERE store_id='store_001' AND key='line_order_add_mode'"))[0];
      await pg.reload(); await pg.waitForFunction(() => typeof window.showPage === 'function', null, { timeout: 15000 });
      await pg.evaluate(() => { showPage('settings'); }); await sleep(600); await pg.evaluate(() => { try { switchSettingsTab('line_entry'); } catch (e) {} }); await sleep(1500);
      const checked = await pg.evaluate(() => { const el = document.querySelector('#lineOrderAddModeBox input[value="detail_first"]'); return !!(el && el.checked); });
      const label = await pg.evaluate(() => (document.getElementById('loamCurrentLabel') || {}).textContent || '');
      await ctx.close();
      await adm('PUT', '/api/settings', { line_order_add_mode: 'quick_add' });
      ok(!!has && saved && saved.value === 'detail_first' && checked && /先看商品再加購/.test(label),
        'B17 [BR] 後台「設定 → LINE 點餐入口」顯示獨立的「商品加購方式」；選擇並儲存後重新載入仍顯示已儲存', 'N', JSON.stringify({ has: !!has, saved, checked, label }));
    });
    // ── B18：分析畫面（第一方畫面實際渲染）──
    await step('B18', 'N', async () => {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      await ctx.addInitScript(([t]) => { localStorage.setItem('pos_store_token', t); localStorage.setItem('pos_store_info', JSON.stringify({ store_id: 'store_001', store_name: '測試店' })); }, [C.tok]);
      const pg = await ctx.newPage(); pg.on('pageerror', (e) => errs.push('admin:' + e.message));
      await pg.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
      await pg.goto(C.s.base + '/'); await pg.waitForFunction(() => typeof window.showPage === 'function' && typeof _av2RenderFunnel === 'function', null, { timeout: 15000 });
      const v = await pg.evaluate(async ([pid, date]) => {
        const j = await (await apiFetch('/api/analytics/dashboard?preset=single&date=' + date)).json();
        const box = document.createElement('div'); box.innerHTML = _av2RenderFunnel(j.analytics_v2); document.body.appendChild(box);
        const card = Array.from(box.querySelectorAll('.analytics-funnel-card')).find((c) => /測試分析品(?!二)/.test(c.innerText));
        const host = document.createElement('div'); host.id = 'db-products-table'; document.body.appendChild(host);
        _dashboardProductsCache = j.products || []; renderDashboardProductsTable();
        const row = Array.from(host.querySelectorAll('tr')).find((tr) => /測試分析品(?!二)/.test(tr.innerText));
        const kpi = document.createElement('div'); kpi.innerHTML = _av2RenderDashboard(j, j.analytics_v2 || {}); document.body.appendChild(kpi);
        // 截圖用：把渲染結果放進全螢幕容器（只影響截圖，不影響判定）
        const sh = document.createElement('div'); sh.id = 'r544shot'; sh.style.cssText = 'position:fixed;inset:0;z-index:2147483000;overflow:auto;padding:16px;background:#111827;color:#e5e7eb';
        if (card) sh.appendChild(card.cloneNode(true)); const tbl = host.querySelector('table'); if (tbl) { const w = document.createElement('div'); w.style.cssText = 'margin-top:16px;overflow-x:auto'; w.appendChild(tbl.cloneNode(true)); sh.appendChild(w); }
        const k2 = kpi.querySelector('.analytics-kpi-grid'); if (k2) { const w2 = document.createElement('div'); w2.style.marginTop = '16px'; w2.appendChild(k2.cloneNode(true)); sh.appendChild(w2); }
        document.body.appendChild(sh);
        const heads = Array.from(host.querySelectorAll('th')).map((th) => th.innerText.replace(/\s+/g, ''));
        const rateIdx = heads.map((h, i) => (/率/.test(h) ? i : -1)).filter((i) => i >= 0);
        const overRates = [];
        Array.from(host.querySelectorAll('tbody tr')).forEach((tr) => { const tds = Array.from(tr.children); rateIdx.forEach((i) => { const t = (tds[i] && tds[i].innerText.trim()) || ''; const n = parseFloat(t); if (/%$/.test(t) && n > 100) overRates.push(tds[0].innerText.trim() + ':' + heads[i] + '=' + t); }); });
        return { overRates, rateHeads: rateIdx.map((i) => heads[i]), card: card ? card.innerText.replace(/\s+/g, ' ') : null, row: row ? Array.from(row.children).map((td) => td.innerText.trim()) : null, head: Array.from(host.querySelectorAll('th')).map((th) => th.innerText.replace(/\s+/g, '')), kpi: kpi.innerText.replace(/\s+/g, ' ') };
      }, [P.an, today]);
      await pg.screenshot({ path: path.join(SHOT_DIR, 'b18_analytics_rendered.png'), fullPage: false });
      await ctx.close();
      const card = v.card || '';
      // PAYMENT_AUTH_CONVERSION_ASYNC_SCOPE_FIX 測試定義修正（同 A1）：4 筆建立紀錄含 1 筆待付款 → 有效訂單 3 筆、3 筆／人；
      //   原斷言「訂單筆數 4 筆」「4 筆／人」「訂單（筆）欄」「KPI 訂單成立」→ 改為「有效訂單 3 筆」「3 筆／人」「有效訂單（筆）欄」「KPI 建立紀錄＋有效成立訂單」。
      ok(card && /曝光人數.*1 人/.test(card) && /有效訂單.*3 筆/.test(card) && /購買者.*1 人/.test(card) && /100%/.test(card) && !/400%|300%/.test(card) && /3 筆／人/.test(card) && /待付款 1/.test(card)
        && v.row && v.head.includes('購買者（人）') && v.head.includes('有效訂單（筆）') && !/400|300/.test(String(v.row[v.row.length - 1])) && /建立紀錄/.test(v.kpi) && /有效成立訂單/.test(v.kpi) && /已付款/.test(v.kpi)
        && v.rateHeads.length >= 2 && v.rateHeads.every((h) => /（人）/.test(h)) && v.overRates.length === 0,
      'B18 [BR] 營運分析商品漏斗與報表商品表實際渲染（測試定義修正）：曝光 1 人、有效訂單 3 筆（另 1 筆待付款只列在建立紀錄）、購買者 1 人、曝光→購買 100%、3 筆／人；不再顯示 400%（或 300%）；報表商品表人數轉換率欄位標示（人）且沒有超過 100%；KPI 分開「建立紀錄」「有效成立訂單」「已付款」', 'N',
      JSON.stringify({ overRates: v.overRates.slice(0, 8), rateHeads: v.rateHeads, card: card.slice(0, 400), row: v.row, head: v.head, kpi: v.kpi.slice(0, 300) }));
    });
    await step('B19', 'G', async () => {
      const hosts = [...new Set(blocked.map((u) => { try { return new URL(u).hostname; } catch (e) { return u; } }))];
      ok(!errs.length, 'B19 [BR] 前台與後台沒有 JavaScript 錯誤（外部主機皆被攔截：' + hosts.join('、').slice(0, 200) + '）', 'G', JSON.stringify(errs.slice(0, 8)));
    });
  } finally { try { await browser.close(); } catch {} }
};
