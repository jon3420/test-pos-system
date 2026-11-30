'use strict';
// scripts/lib/r545-browser.js — R54.4／MBV2-HF1-C6.2 PAYMENT_AUTH_CONVERSION_ASYNC_SCOPE_FIX：瀏覽器驗收（本機 Chrome）
//   受控回應：page.route 暫停（hold）／放行（continue）／自訂回應（fulfill）／中斷（abort）；
//   「headers 已到但 body 延遲」：在頁面內包裝 fetch，對 /api/line-menu 立即回傳 headers、body 以可中斷串流延遲（只影響該請求）。
//   外部主機（LINE、金流付款頁 example.invalid）一律攔截；導向付款頁以「對付款頁的請求」計數判定。
const path = require('path');
const RealDate = Date;
module.exports = async function browserPart(X) {
  const { C, adm, pub, dbq, order, req, callback, payWith, ord, reg, lpCtrl, lpCalls, lpCount, S, P, ok, step, want, SHOT_DIR, chromium, today, sleep, C45, STORE, U } = X;
  const browser = await chromium.launch(C45.launchOpts());
  const errs = []; const blocked = [];
  const SKEY = 'line_member_session_' + STORE;
  const sessVal = (u) => JSON.stringify({ member_session: S(u), display_name: '測試會員', is_friend: true, expires_at: RealDate.now() + 6 * 3600e3 });
  const pageUrl = () => `${C.s.base}/line-order.html?store_id=${STORE}`;
  const shipUrl = () => `${C.s.base}/line-shipping.html?store_id=${STORE}`;
  const shot = async (page, name) => { try { await page.screenshot({ path: path.join(SHOT_DIR, name) }); } catch (e) {} };
  const until = async (fn, ms = 8000) => { const t0 = Date.now(); for (;;) { let v = null; try { v = await fn(); } catch (e) { v = null; } if (v) return v; if (Date.now() - t0 > ms) return null; await sleep(120); } };
  async function newPage(opts = {}) {
    const context = await browser.newContext({ viewport: opts.viewport || { width: 390, height: 844 }, isMobile: opts.isMobile !== false, hasTouch: true, deviceScaleFactor: 1 });
    await context.addInitScript(([skey, sess, ls]) => {
      window.__C45_LIFF = {}; window.__C54_POLL_MS = 600000; // 不讓背景輪詢干擾受控時序（另有案例以較新查詢驗證）
      try {
        if (!sessionStorage.getItem('__r545seed')) {
          sessionStorage.setItem('__r545seed', '1');
          if (sess) localStorage.setItem(skey, sess); else localStorage.removeItem(skey);
          Object.entries(ls || {}).forEach(([k, v]) => localStorage.setItem(k, v));
        }
      } catch (e) { /* 被攔截的外部頁不能存取 storage */ }
    }, [SKEY, opts.u ? sessVal(opts.u) : '', opts.ls || {}]);
    const page = await context.newPage();
    const st = { events: [], held: [], hold: null, payNav: 0, lpReqBodies: [], urls: [], capture: null, captured: [] };
    await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => { const u = route.request().url(); if (/example\.invalid\/pay/.test(u)) st.payNav++; blocked.push(u.slice(0, 80)); return route.abort(); });
    await page.route(/\/api\//, async (route) => {
      if (st.hold && st.hold(route.request())) { st.held.push(route); return; }
      // 建立訂單回應：先取回本文再交給頁面（頁面隨後導向付款頁，事後無法再讀回應本文）
      if (st.capture && st.capture.test(route.request().url()) && route.request().method() === 'POST') { const resp = await route.fetch(); const body = await resp.text(); st.captured.push(body); return route.fulfill({ response: resp, body }); }
      return route.continue();
    });
    page.on('pageerror', (e) => errs.push((opts.tag || 'page') + ':' + e.message));
    page.on('dialog', (d) => d.accept());
    page.on('request', (r) => {
      st.urls.push(r.method() + ' ' + r.url().replace(C.s.base, '').slice(0, 80));
      if (/\/api\/analytics\/events/.test(r.url()) && r.method() === 'POST') { try { const b = JSON.parse(r.postData() || '{}'); st.events.push({ name: b.event_name, pid: Number(b.product_id), qty: Number(b.quantity) }); } catch (e) {} }
      if (/\/api\/linepay\/request/.test(r.url())) { try { st.lpReqBodies.push(JSON.parse(r.postData() || '{}')); } catch (e) {} }
    });
    if (opts.url !== null) await page.goto(opts.url || pageUrl(), { waitUntil: 'domcontentloaded' });
    if (opts.waitMenu !== false && opts.url !== null) {
      await page.waitForFunction(() => typeof openProductDetail === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {});
      await sleep(opts.wait || 1500);
    }
    return { context, page, st };
  }
  const releaseAll = async (A, how) => { for (const h of A.st.held.splice(0)) { try { if (how) await how(h); else await h.continue(); } catch (e) {} } };
  const cartOf = (page) => page.evaluate(() => Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])));
  const det = (page) => page.evaluate(() => {
    const ov = document.querySelector('.pdm-overlay.pdm-open'); if (!ov) return { open: false };
    return { open: true, name: ((ov.querySelector('.pdm-name') || {}).textContent || '').trim(), qty: Number((ov.querySelector('.pdm-qty-num') || {}).textContent || 0), label: ((ov.querySelector('.pdm-add-btn') || {}).textContent || '').trim(), disabled: !!(ov.querySelector('.pdm-add-btn') || {}).disabled };
  });
  const toastText = (page) => page.evaluate(() => (document.getElementById('toast') || {}).textContent || '');
  const addEvents = (A, pid) => A.st.events.filter((e) => e.name === 'add_to_cart' && e.pid === pid).map((e) => e.qty);
  const waitMine = async (page) => until(() => page.evaluate(() => typeof _pdMineValid === 'function' && _pdMineValid()), 10000);

  try {
    // ═══════════ AUTH（瀏覽器）：第一次結帳實際取得並傳遞本人憑證；新裝置的說明 ═══════════
    if (want('auth')) {
      await step('AB1', 'G', async () => {
        const A = await newPage({ tag: 'AB1', u: U(140) });
        await A.page.evaluate((id) => { addCart(id); }, P.lp); await sleep(300);
        await A.page.evaluate(() => { if (typeof _enterCheckoutStage === 'function') _enterCheckoutStage(); }); await sleep(300);
        await A.page.fill('#cName', '結帳測試'); await A.page.fill('#cPhone', '0912345688');
        await A.page.evaluate(() => { const b = document.querySelector('#payBtns .pay-btn[data-code="linepay"]'); if (b) b.click(); });
        await A.page.waitForFunction(() => { const t = document.getElementById('pTime'); return t && Array.from(t.options).some((o) => o.value && !o.disabled); }, null, { timeout: 10000 }).catch(() => {});
        A.st.capture = /\/api\/line-orders(\?|$)/;
        const lp0 = lpCount();
        await A.page.evaluate(() => document.getElementById('subBtn').click()); // 真實 click 事件（currentTarget＝#subBtn）
        await until(() => A.st.captured.length > 0, 15000);
        let body = null; try { body = JSON.parse(A.st.captured[0]); } catch (e) {}
        await until(() => A.st.payNav > 0, 8000);
        const sent = A.st.lpReqBodies[0] || {};
        ok(body && body.success && /^oa1\./.test(body.data.order_action_token || '') && sent.action_token === body.data.order_action_token && lpCount().request === lp0.request + 1 && A.st.payNav === 1,
          'AB1 [BR] 一般 LINE 第一次結帳：建立訂單回應的本人憑證實際隨第一次付款請求送出（Request 1 次、導向付款頁 1 次）', 'G',
          JSON.stringify({ created: body && body.success, tokSent: !!sent.action_token, same: sent.action_token === (body && body.data && body.data.order_action_token), lp: [lp0, lpCount()], nav: A.st.payNav }));
        await A.context.close();
      });
      await step('AB2', 'G', async () => {
        const A = await newPage({ tag: 'AB2', u: U(141), url: shipUrl(), waitMenu: false }); await sleep(2500);
        await A.page.evaluate((pid) => {
          const p = (SHOP_DATA.products || []).find((x) => Number(x.id) === pid); cart = { [pid]: { product: p, qty: 1 } };
          try { updateCartBar(); } catch (e) {}
          document.getElementById('rName').value = '宅配結帳'; document.getElementById('rPhone').value = '0912000999';
          document.getElementById('rPostal').value = '100'; document.getElementById('rCity').value = '台北市'; document.getElementById('rDistrict').value = '中正區'; document.getElementById('rAddress').value = '測試路9號';
          selectedPayment = 'linepay';
        }, P.ship);
        A.st.capture = /\/api\/line-shipping(\?|$)/;
        const lp0 = lpCount();
        await A.page.evaluate(() => submitOrder());
        await until(() => A.st.captured.length > 0, 15000);
        let body = null; try { body = JSON.parse(A.st.captured[0]); } catch (e) {}
        await until(() => A.st.payNav > 0, 8000);
        const sent = A.st.lpReqBodies[0] || {};
        ok(body && body.success && /^oa1\./.test(body.data.order_action_token || '') && sent.action_token === body.data.order_action_token && lpCount().request === lp0.request + 1 && A.st.payNav === 1,
          'AB2 [BR] 宅配第一次結帳：建立訂單回應的本人憑證實際隨第一次付款請求送出（Request 1 次、導向付款頁 1 次）', 'G',
          JSON.stringify({ created: body && body.success, msg: body && body.message, tokSent: !!sent.action_token, lp: [lp0, lpCount()], nav: A.st.payNav }));
        await A.context.close();
      });
      await step('AB3', 'N', async () => {
        // 會員 A 剛建立的 LINE Pay 訂單；另一台裝置以會員 B 登入、沒有該訂單憑證 → 查到訂單後按付款
        const o = await order(U(142), [[P.lp, 1]], 'linepay');
        const phone = (await ord(o.uuid)).customer_phone;
        const B = await newPage({ tag: 'AB3', u: U(143) });
        await B.page.evaluate(([no, ph]) => { openQuerySheet(); document.getElementById('qOrderNo').value = no; document.getElementById('qPhone').value = ph; doQuery(); }, [o.order_number, phone]); await sleep(1500);
        const before = await B.page.evaluate(() => document.querySelector('#detailBody [data-c62-act]') ? document.querySelector('#detailBody [data-c62-act]').getAttribute('data-c62-act') : null);
        const lp0 = lpCount(); const a0 = (await dbq('SELECT COUNT(*) AS c FROM linepay_payment_attempts WHERE order_uuid=?', [o.uuid]))[0].c;
        if (before === 'repay') { await B.page.click('#detailBody [data-c62-act="repay"] button'); await sleep(2500); }
        const after = await B.page.evaluate(() => ({ act: document.querySelector('#detailBody [data-c62-act]') ? document.querySelector('#detailBody [data-c62-act]').getAttribute('data-c62-act') : null, txt: ((document.querySelector('#detailBody [data-c62-act]') || {}).innerText || '').slice(0, 120) }));
        const t = await toastText(B.page);
        const a1 = (await dbq('SELECT COUNT(*) AS c FROM linepay_payment_attempts WHERE order_uuid=?', [o.uuid]))[0].c;
        await shot(B.page, 'ab3_other_member_need_auth.png');
        ok(lpCount().request === lp0.request && a1 === a0 && B.st.payNav === 0 && after.act === 'need_auth' && /下單時使用的裝置|下單時的 LINE 會員/.test(after.txt + t),
          'AB3 [BR] 新裝置以不同會員登入、沒有下單憑證：按付款不建立付款、不導向付款頁（訂單剛建立也一樣）；畫面改為本人證明與聯絡店家說明', 'N',
          JSON.stringify({ before, after, toast: t, lp: [lp0, lpCount()], att: [a0, a1], nav: B.st.payNav }));
        await B.context.close();
      });
    }

    // ═══════════ ASYNC：商品詳情「加入購物車」等待最新菜單期間的操作範圍 ═══════════
    if (want('async')) {
      // 開啟會員 A 的詳情（登記 5 → 預選 5），暫停最新菜單查詢後按加入
      let seq = 0;
      const startAdd = async (tag, opts = {}) => {
        const u = opts.u || U(200 + (++seq)); const pid = opts.pid || P.claw;
        if (opts.reg !== false) await reg(u, pid, 5);
        const A = await newPage({ tag, u });
        await waitMine(A.page);
        if (opts.pre) await opts.pre(A);
        await A.page.evaluate((id) => openProductDetail(id), pid); await sleep(500);
        const d0 = await det(A.page);
        if (opts.adjust) await opts.adjust(A); // R54.4 DETAIL_CART_QTY_SYNC：購物車已有商品時，顧客先在詳情調整總份數再送出
        A.st.hold = (r) => /\/api\/line-menu/.test(r.url());
        await A.page.click('.pdm-overlay.pdm-open .pdm-add-btn');
        const held = await until(() => A.st.held.length > 0, 5000);
        return { A, u, pid, d0, held: !!held };
      };
      const finish = async (A, pid, how) => { await releaseAll(A, how); await sleep(1800); return { cart: (await cartOf(A.page))[pid] || 0, ev: addEvents(A, pid), d: await det(A.page), toast: await toastText(A.page) }; };
      const scen = [
        ['E1', '關閉商品詳情', async (A) => { await A.page.click('.pdm-overlay.pdm-open .pdm-close'); }],
        ['E2', '改開另一個商品', async (A) => { await A.page.evaluate((id) => openProductDetail(id), P.plain); await sleep(300); }],
        ['E3', '切換到會員 B', async (A) => { await A.page.evaluate(([k, v]) => localStorage.setItem(k, v), [SKEY, sessVal(U(299))]); }],
        ['E4', '登出（清除會員）', async (A) => { await A.page.evaluate((s) => LineMemberGate.clearMemberSession(s), STORE); }],
        ['E5', '切到會員 B 再切回原會員（同一字串）', async (A) => { await A.page.evaluate(([k, v]) => { const orig = localStorage.getItem(k); localStorage.setItem(k, v); localStorage.setItem(k, orig); }, [SKEY, sessVal(U(298))]); }],
      ];
      for (const [id, label, act] of scen) {
        await step(id, 'N', async () => {
          const s = await startAdd(id);
          await act(s.A);
          const f = await finish(s.A, s.pid);
          const newDetailOk = id !== 'E2' || (f.d.open && /一般品/.test(f.d.name) && !/已加入/.test(f.d.label) && !/確認中/.test(f.d.label));
          if (id === 'E1') await shot(s.A.page, 'e1_closed_no_add.png');
          ok(s.d0.qty === 5 && s.held && f.cart === 0 && f.ev.length === 0 && newDetailOk && !/已加入|已依補貨登記/.test(f.toast),
            `${id} [BR] 延遲最新菜單回應，等待期間${label}：舊操作實際加入 0 份、加購事件 0；${id === 'E2' ? '新開的詳情不被關閉或改成已加入；' : ''}不顯示加入成功`, 'N',
            JSON.stringify({ d0: s.d0, held: s.held, f }));
          await s.A.context.close();
        });
      }
      await step('E6', 'N', async () => {
        // 舊操作失效後，新操作正常且不被舊回應解鎖／取消
        const s = await startAdd('E6');
        await s.A.page.click('.pdm-overlay.pdm-open .pdm-close'); await sleep(300);
        await s.A.page.evaluate((id) => openProductDetail(id), s.pid); await sleep(400);
        await s.A.page.click('.pdm-overlay.pdm-open .pdm-add-btn');
        await until(() => s.A.st.held.length >= 2, 5000);
        const first = s.A.st.held.shift(); try { await first.continue(); } catch (e) {}
        await sleep(1500);
        const mid = { cart: (await cartOf(s.A.page))[s.pid] || 0, d: await det(s.A.page), ev: addEvents(s.A, s.pid) };
        const f = await finish(s.A, s.pid);
        ok(mid.cart === 0 && mid.ev.length === 0 && mid.d.open && /確認中/.test(mid.d.label) && mid.d.disabled && f.cart === 5 && JSON.stringify(f.ev) === '[5]',
          'E6 [BR] 舊操作（已關閉的詳情）回應先到：不加入、不解除新詳情的「確認中」；新操作回應到達後正常加入 5 份、加購事件 1 筆', 'N', JSON.stringify({ mid, f }));
        await s.A.context.close();
      });
      await step('E7', 'G', async () => {
        // 仍屬同次有效操作：延遲後正常加入 5；購物車已有 2 → 只補 3
        const s = await startAdd('E7');
        const f = await finish(s.A, s.pid);
        await s.A.context.close();
        // R54.4 DETAIL_CART_QTY_SYNC 規格變更：購物車已有 2 份時詳情顯示購物車總份數 2（舊斷言：預選「再補 3」）；顧客調為 5 後送出，
        //   延遲的最新菜單到達後購物車為 5、加購事件只記差額 3（新增檢查）。
        let d02b = null;
        const s2 = await startAdd('E7b', { pre: async (A) => { await A.page.evaluate((id) => { addCart(id); addCart(id); }, P.claw); await sleep(400); },
          adjust: async (A) => { for (let i = 0; i < 3; i++) { await A.page.click('.pdm-overlay.pdm-open .pdm-plus'); await sleep(80); } d02b = await det(A.page); } });
        const f2 = await finish(s2.A, s2.pid);
        const ev2 = f2.ev.slice(-1);
        ok(s.d0.qty === 5 && f.cart === 5 && JSON.stringify(f.ev) === '[5]' && s2.d0.qty === 2 && d02b && d02b.qty === 5 && /更新購物車為 5 份/.test(d02b.label) && f2.cart === 5 && JSON.stringify(ev2) === '[3]',
          'E7 [BR] 同一次有效操作：延遲最新菜單後正常加入 5 份；購物車已有 2 份時詳情顯示 2、調為 5 後只補 3 份（事件差額 3；額度不足只加實際量另見上一輪 B8）', 'G', JSON.stringify({ d0: s.d0, f, d02: s2.d0, d02b, f2 }));
        await s2.A.context.close();
      });
      // headers 已到、body 延遲：頁內包裝 fetch（只針對 /api/line-menu）
      const slowBody = async (A) => A.page.evaluate(() => {
        const of = window.fetch;
        window.fetch = function (u, o) {
          if (String(u).includes('/api/line-menu') && window.__r545Slow) {
            const sig = o && o.signal;
            const body = new ReadableStream({ start(c) { if (sig) sig.addEventListener('abort', () => { try { c.error(new DOMException('aborted', 'AbortError')); } catch (e) {} }); } });
            return Promise.resolve(new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } }));
          }
          return of.apply(this, arguments);
        };
        window.__r545Slow = true;
      });
      await step('E8', 'N', async () => {
        const u = U(260); await reg(u, P.claw, 5);
        const A = await newPage({ tag: 'E8', u }); await waitMine(A.page); await slowBody(A);
        await A.page.evaluate((id) => openProductDetail(id), P.claw); await sleep(400);
        const t0 = Date.now(); await A.page.click('.pdm-overlay.pdm-open .pdm-add-btn');
        const valid = await until(async () => ((await cartOf(A.page))[P.claw] || 0) === 5, 8000); const dt = Date.now() - t0;
        const ev1 = addEvents(A, P.claw).slice();
        // 第二次：body 延遲期間關閉詳情 → 逾時後不得加入
        await A.page.evaluate((id) => { delete cart[id]; }, P.claw);
        await A.page.evaluate((id) => openProductDetail(id), P.claw); await sleep(400);
        await A.page.click('.pdm-overlay.pdm-open .pdm-add-btn'); await sleep(300);
        await A.page.click('.pdm-overlay.pdm-open .pdm-close');
        await sleep(4000);
        const c2 = (await cartOf(A.page))[P.claw] || 0; const ev2 = addEvents(A, P.claw).slice(ev1.length);
        ok(valid && dt < 6000 && JSON.stringify(ev1) === '[5]' && c2 === 0 && ev2.length === 0,
          'E8 [BR] headers 已到、body 延遲：有效操作在有界等待（2.5 秒）後恢復並加入 5 份、不自動重送；等待期間關閉詳情 → 逾時後不加入、無加購事件', 'N', JSON.stringify({ valid: !!valid, dt, ev1, c2, ev2 }));
        await A.context.close();
      });
      await step('E9', 'N', async () => {
        // 最新菜單失敗：有效操作沿用目前資料加入；失敗前已切換會員 → 不加入
        const s = await startAdd('E9');
        const f = await finish(s.A, s.pid, (h) => h.abort());
        await s.A.context.close();
        const s2 = await startAdd('E9b');
        await s2.A.page.evaluate(([k, v]) => localStorage.setItem(k, v), [SKEY, sessVal(U(297))]);
        const f2 = await finish(s2.A, s2.pid, (h) => h.abort());
        ok(f.cart === 5 && JSON.stringify(f.ev) === '[5]' && f2.cart === 0 && f2.ev.length === 0,
          'E9 [BR] 最新菜單查詢失敗：有效操作沿用目前資料加入 5 份；失敗回應到達前已切換會員 → 不加入、無加購事件', 'N', JSON.stringify({ f, f2 }));
        await s2.A.context.close();
      });
      await step('E10', 'G', async () => {
        const u = U(261); await reg(u, P.claw, 5);
        const A = await newPage({ tag: 'E10', u }); await waitMine(A.page);
        await A.page.evaluate((id) => openProductDetail(id), P.claw); await sleep(400);
        await A.page.evaluate(() => { const b = document.querySelector('.pdm-overlay.pdm-open .pdm-add-btn'); b.click(); b.click(); b.click(); });
        await sleep(3000);
        ok(((await cartOf(A.page))[P.claw] || 0) === 5 && JSON.stringify(addEvents(A, P.claw)) === '[5]', 'E10 [BR] 連點加入：只加入一次（5 份、加購事件 1 筆）', 'G', JSON.stringify({ c: await cartOf(A.page), ev: addEvents(A, P.claw) }));
        await A.context.close();
      });
    }

    // ═══════════ REPAY：重新付款晚到回應（一般點餐、宅配）═══════════
    if (want('repay')) {
      // 一般：會員 A 付款失敗的訂單；裝置 A 由付款返回頁取得本人憑證，再從查詢訂單進入詳情
      const prepLine = async (tag, u) => {
        const o = await order(u, [[P.lp, 1]], 'linepay');
        const { loc } = await payWith(o, null, { confirm: '1142' });
        const phone = (await ord(o.uuid)).customer_phone;
        const A = await newPage({ tag, u, url: C.s.base + loc }); await sleep(1500);
        const open = async (no, ph) => { await A.page.evaluate(([n, p]) => { openQuerySheet(); document.getElementById('qOrderNo').value = n; document.getElementById('qPhone').value = p; doQuery(); }, [no || o.order_number, ph || phone]); await sleep(1500); };
        await open();
        return { A, o, phone, open };
      };
      const actOf = (A) => A.page.evaluate(() => document.querySelector('#detailBody [data-c62-act]') ? document.querySelector('#detailBody [data-c62-act]').getAttribute('data-c62-act') : null);
      const clickRepayHeld = async (A) => { A.st.hold = (r) => /\/api\/linepay\/request/.test(r.url()); await A.page.click('#detailBody [data-c62-act="repay"] button'); return !!(await until(() => A.st.held.length > 0, 5000)); };
      const other = await order(U(310), [[P.lp, 1]], 'cash');
      const otherPhone = (await ord(other.uuid)).customer_phone;
      const scenR = [
        ['R1', '離開付款詳情（關閉）', async (s) => { await s.A.page.evaluate(() => closeSheet('detailSheet')); }],
        ['R2', '切換查詢對象（查另一張訂單）', async (s) => { await s.open(other.order_number, otherPhone); }],
        ['R3', '切換到會員 B', async (s) => { await s.A.page.evaluate(([k, v]) => localStorage.setItem(k, v), [SKEY, sessVal(U(399))]); }],
        ['R4', '登出', async (s) => { await s.A.page.evaluate((st) => LineMemberGate.clearMemberSession(st), STORE); }],
        ['R5', '切到會員 B 再切回原會員', async (s) => { await s.A.page.evaluate(([k, v]) => { const orig = localStorage.getItem(k); localStorage.setItem(k, v); localStorage.setItem(k, orig); }, [SKEY, sessVal(U(398))]); }],
        ['R6', '關閉後重新開啟同一訂單', async (s) => { await s.A.page.evaluate(() => closeSheet('detailSheet')); await sleep(200); await s.open(); }],
      ];
      let rn = 0;
      for (const [id, label, act] of scenR) {
        await step(id, 'N', async () => {
          const s = await prepLine(id, U(320 + (++rn)));
          const act0 = await actOf(s.A);
          const lp0 = lpCount();
          const held = await clickRepayHeld(s.A);
          await act(s);
          const t0 = await toastText(s.A.page); const url0 = s.A.page.url();
          await releaseAll(s.A); await sleep(2500);
          const lp1 = lpCount();
          const v = { nav: s.A.st.payNav, url: s.A.page.url(), toast: await toastText(s.A.page) };
          // 重新進入：查詢後端權威結果；不自動補送 Request、不 Confirm
          s.A.st.hold = null;
          await s.A.page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await sleep(1500);
          if (id === 'R3' || id === 'R4') await s.A.page.evaluate(([k, v2]) => localStorage.setItem(k, v2), [SKEY, sessVal(U(320 + rn))]);
          await s.open(); const act2 = await actOf(s.A);
          const q = await pub('POST', '/api/line-orders/query', { order_number: s.o.order_number, order_ref: s.o.uuid });
          const pd = q.json && q.json.orders && q.json.orders[0] && q.json.orders[0].payment_display;
          const att = await dbq('SELECT status FROM linepay_payment_attempts WHERE order_uuid=? ORDER BY id', [s.o.uuid]);
          ok(act0 === 'repay' && held && lp1.request === lp0.request + 1 && v.nav === 0 && v.url === url0 && lpCount().request === lp1.request && lpCount().confirm === lp1.confirm
            && att.length === 2 && att[1].status === 'requested' && pd && pd.can_repay === true && act2 === 'repay',
          `${id} [BR] 一般點餐：按重新付款後 Request 尚未返回時${label} → 成功回應晚到不導向舊訂單付款頁、不改目前畫面；後端已建立的付款嘗試保留（不宣告未付款、不撤銷）；重新進入依伺服器狀態顯示、不自動補送 Request 或 Confirm`, 'N',
          JSON.stringify({ act0, held, lp: [lp0, lp1, lpCount()], v: { ...v, url: v.url.slice(-60) }, t0, act2, pd: pd && pd.state, att: att.map((a) => a.status) }));
          await s.A.context.close();
        });
      }
      await step('R7', 'N', async () => {
        // 延遲失敗／解析失敗：不寫到新畫面、不觸發過時查詢
        const s = await prepLine('R7', U(331));
        await clickRepayHeld(s.A);
        await s.A.page.evaluate(() => closeSheet('detailSheet')); await sleep(200);
        await s.A.page.evaluate(() => { const t = document.getElementById('toast'); if (t) t.textContent = '（新畫面）'; });
        const q0 = s.A.st.urls.filter((u) => /line-orders\/query/.test(u)).length;
        await releaseAll(s.A, (h) => h.fulfill({ status: 502, contentType: 'text/html', body: '<html>bad gateway</html>' })); await sleep(2000);
        const v1 = { toast: await toastText(s.A.page), q: s.A.st.urls.filter((u) => /line-orders\/query/.test(u)).length - q0 };
        await s.open(); await clickRepayHeld(s.A);
        await s.A.page.evaluate(() => closeSheet('detailSheet')); await sleep(200);
        await s.A.page.evaluate(() => { const t = document.getElementById('toast'); if (t) t.textContent = '（新畫面）'; });
        const q1 = s.A.st.urls.filter((u) => /line-orders\/query/.test(u)).length;
        await releaseAll(s.A, (h) => h.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ success: false, error: 'ORDER_ACTION_FORBIDDEN', message: '舊錯誤' }) })); await sleep(2000);
        const v2 = { toast: await toastText(s.A.page), q: s.A.st.urls.filter((u) => /line-orders\/query/.test(u)).length - q1 };
        ok(v1.toast === '（新畫面）' && v1.q === 0 && v2.toast === '（新畫面）' && v2.q === 0 && s.A.st.payNav === 0,
          'R7 [BR] 一般點餐：離開畫面後才到的失敗回應（502 非 JSON、403 錯誤）不把錯誤寫到新畫面、不觸發過時的重新查詢', 'N', JSON.stringify({ v1, v2 }));
        await s.A.context.close();
      });
      await step('R8', 'N', async () => {
        // 較新的查詢已顯示已付款 → 較舊的付款回應（成功）不得導向
        const s = await prepLine('R8', U(332));
        await clickRepayHeld(s.A);
        await payWith(s.o, { action_token: s.o.order_action_token }); // 同一訂單另一筆付款完成（另一入口）
        await s.A.page.evaluate(() => c62RequeryPayment(document.querySelector('#detailBody [data-c62-act] button'))); // 頁面既有的重新查詢函式（同 🔄 按鈕）
        await sleep(1500);
        const shown = await actOf(s.A);
        await releaseAll(s.A, (h) => h.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, payment_url: 'https://example.invalid/pay?tx=late' }) })); await sleep(2000);
        ok(s.A.st.payNav === 0 && shown !== 'repay', 'R8 [BR] 一般點餐：較新的查詢已顯示已付款時，較舊的付款成功回應不得重新導向付款頁', 'N', JSON.stringify({ shown, nav: s.A.st.payNav }));
        await s.A.context.close();
      });
      await step('R9', 'G', async () => {
        // 正常有效操作：連點只送一次 Request、導向一次
        const s = await prepLine('R9', U(333));
        const lp0 = lpCount();
        await s.A.page.evaluate(() => { const b = document.querySelector('#detailBody [data-c62-act="repay"] button'); b.click(); b.click(); b.click(); });
        await until(() => s.A.st.payNav > 0, 6000); await sleep(800);
        ok(lpCount().request === lp0.request + 1 && s.A.st.payNav === 1, 'R9 [BR] 一般點餐：正常有效操作連點三次 → Request 1 次、導向付款頁 1 次', 'G', JSON.stringify({ lp: [lp0, lpCount()], nav: s.A.st.payNav }));
        await s.A.context.close();
      });

      // 宅配
      let sn = 0;
      const prepShip = async (tag, u) => {
        await sleep(1050);
        const phone = '09120' + String(70000 + (++sn) * 7).slice(-5);
        const sr = await pub('POST', '/api/line-shipping', { items: [{ product_id: P.ship, qty: 1 }], recipient_name: '宅配晚到', phone, postal_code: '100', city: '台北市', district: '中正區', address: '測試路5號', payment_method: 'linepay', arrival_type: 'asap', member_session: S(u) });
        if (!sr.json || !sr.json.success) throw new Error('ship ' + sr.text.slice(0, 200));
        const d = sr.json.data; const { loc } = await payWith(d, null, { confirm: '1142' });
        const A = await newPage({ tag, u, url: C.s.base + loc, waitMenu: false }); await sleep(2500);
        await A.page.goto(shipUrl(), { waitUntil: 'domcontentloaded' }); await sleep(2500);
        const open = async () => { await A.page.evaluate((ph) => loadMyOrders(ph, '', true), phone); await sleep(1500); await A.page.evaluate(() => openShipOrderDetail(0)); await sleep(500); };
        await open();
        return { A, d, phone, open };
      };
      const sAct = (A) => A.page.evaluate(() => document.querySelector('#shipDetailBody [data-c62-act]') ? document.querySelector('#shipDetailBody [data-c62-act]').getAttribute('data-c62-act') : null);
      const scenS = [
        ['S1', '離開付款詳情（返回我的訂單）', async (s) => { await s.A.page.evaluate(() => backToMyOrders()); }],
        ['S2', '切換到會員 B', async (s) => { await s.A.page.evaluate(([k, v]) => localStorage.setItem(k, v), [SKEY, sessVal(U(499))]); }],
        ['S3', '登出', async (s) => { await s.A.page.evaluate((st) => LineMemberGate.clearMemberSession(st), STORE); }],
        ['S4', '切到會員 B 再切回原會員', async (s) => { await s.A.page.evaluate(([k, v]) => { const orig = localStorage.getItem(k); localStorage.setItem(k, v); localStorage.setItem(k, orig); }, [SKEY, sessVal(U(498))]); }],
        ['S5', '返回後重新開啟同一訂單', async (s) => { await s.A.page.evaluate(() => backToMyOrders()); await sleep(200); await s.A.page.evaluate(() => openShipOrderDetail(0)); }],
      ];
      for (const [id, label, act] of scenS) {
        await step(id, 'N', async () => {
          const s = await prepShip(id, U(420 + sn));
          const a0 = await sAct(s.A);
          const lp0 = lpCount();
          s.A.st.hold = (r) => /\/api\/linepay\/request/.test(r.url());
          if (a0 === 'repay') await s.A.page.click('#shipDetailBody [data-c62-act="repay"] button');
          const held = !!(await until(() => s.A.st.held.length > 0, 5000));
          await act(s);
          await releaseAll(s.A); await sleep(2500);
          const lp1 = lpCount();
          const att = await dbq('SELECT status FROM linepay_payment_attempts WHERE order_uuid=? ORDER BY id', [s.d.uuid]);
          if (id === 'S1') await shot(s.A.page, 's1_ship_late_no_nav.png');
          ok(a0 === 'repay' && held && lp1.request === lp0.request + 1 && s.A.st.payNav === 0 && att.length === 2 && att[1].status === 'requested' && lpCount().confirm === lp1.confirm,
            `${id} [BR] 宅配：按重新付款後 Request 尚未返回時${label} → 成功回應晚到不導向舊訂單付款頁；後端付款嘗試保留、不自動補送或 Confirm`, 'N',
            JSON.stringify({ a0, held, lp: [lp0, lp1], nav: s.A.st.payNav, att: att.map((a) => a.status) }));
          await s.A.context.close();
        });
      }
      await step('S6', 'N', async () => {
        const s = await prepShip('S6', U(440));
        s.A.st.hold = (r) => /\/api\/linepay\/request/.test(r.url());
        await s.A.page.click('#shipDetailBody [data-c62-act="repay"] button'); await until(() => s.A.st.held.length > 0, 5000);
        await s.A.page.evaluate(() => backToMyOrders()); await sleep(200);
        await s.A.page.evaluate(() => { const t = document.getElementById('toast'); if (t) t.textContent = '（新畫面）'; });
        const q0 = s.A.st.urls.filter((u) => /line-shipping\/order\//.test(u)).length;
        await releaseAll(s.A, (h) => h.fulfill({ status: 502, contentType: 'text/html', body: '<html>x</html>' })); await sleep(2000);
        const v = { toast: await toastText(s.A.page), q: s.A.st.urls.filter((u) => /line-shipping\/order\//.test(u)).length - q0 };
        ok(v.toast === '（新畫面）' && v.q === 0 && s.A.st.payNav === 0, 'S6 [BR] 宅配：離開畫面後才到的失敗回應（502 非 JSON）不寫到新畫面、不觸發過時查詢', 'N', JSON.stringify(v));
        await s.A.context.close();
      });
      await step('S7', 'G', async () => {
        const s = await prepShip('S7', U(441));
        const lp0 = lpCount();
        await s.A.page.evaluate(() => { const b = document.querySelector('#shipDetailBody [data-c62-act="repay"] button'); b.click(); b.click(); });
        await until(() => s.A.st.payNav > 0, 6000); await sleep(800);
        ok(lpCount().request === lp0.request + 1 && s.A.st.payNav === 1, 'S7 [BR] 宅配：正常有效操作連點 → Request 1 次、導向付款頁 1 次', 'G', JSON.stringify({ lp: [lp0, lpCount()], nav: s.A.st.payNav }));
        await s.A.context.close();
      });
    }

    // ═══════════ CONV（畫面）：報表分析與營運分析實際渲染 ═══════════
    if (want('conv') && X.convDays) {
      await step('KB1', 'N', async () => {
        const date = X.convDays.k1;
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
        await ctx.addInitScript(([t]) => { localStorage.setItem('pos_store_token', t); localStorage.setItem('pos_store_info', JSON.stringify({ store_id: 'store_001', store_name: '測試店' })); }, [C.tok]);
        const pg = await ctx.newPage(); pg.on('pageerror', (e) => errs.push('admin:' + e.message));
        await pg.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
        await pg.goto(C.s.base + '/'); await pg.waitForFunction(() => typeof window.showPage === 'function' && typeof _av2RenderFunnel === 'function', null, { timeout: 15000 });
        const v = await pg.evaluate(async ([pid, d]) => {
          const j = await (await apiFetch('/api/analytics/dashboard?preset=single&date=' + d)).json();
          const box = document.createElement('div'); box.innerHTML = _av2RenderFunnel(j.analytics_v2); document.body.appendChild(box);
          const card = Array.from(box.querySelectorAll('.analytics-funnel-card')).find((c) => /測試分析品/.test(c.innerText));
          const host = document.createElement('div'); host.id = 'db-products-table'; document.body.appendChild(host);
          _dashboardProductsCache = j.products || []; renderDashboardProductsTable();
          const row = Array.from(host.querySelectorAll('tr')).find((tr) => /測試分析品/.test(tr.innerText));
          const heads = Array.from(host.querySelectorAll('th')).map((th) => th.innerText.replace(/\s+/g, ''));
          const kpi = document.createElement('div'); kpi.innerHTML = _av2RenderDashboard(j, j.analytics_v2 || {}); document.body.appendChild(kpi);
          const fun = document.createElement('div'); fun.innerHTML = (typeof renderDashboardFunnelV2 === 'function') ? renderDashboardFunnelV2(j.funnel, j.funnel_summary, j.conversion_v2) : ''; document.body.appendChild(fun);
          const sh = document.createElement('div'); sh.style.cssText = 'position:fixed;inset:0;z-index:2147483000;overflow:auto;padding:16px;background:#111827;color:#e5e7eb';
          if (card) sh.appendChild(card.cloneNode(true)); const tbl = host.querySelector('table'); if (tbl) sh.appendChild(tbl.cloneNode(true));
          const k2 = kpi.querySelector('.analytics-kpi-grid'); if (k2) sh.appendChild(k2.cloneNode(true)); const f2 = fun.querySelector('.db-conv-v2'); if (f2) sh.appendChild(f2.cloneNode(true));
          document.body.appendChild(sh);
          const cell = (name) => { const i = heads.indexOf(name); return i >= 0 && row ? row.children[i].innerText.trim() : null; };
          return { card: card ? card.innerText.replace(/\s+/g, ' ') : '', buyers: cell('購買者（人）'), orders: cell('有效訂單（筆）') ?? cell('訂單（筆）'), kpi: kpi.innerText.replace(/\s+/g, ' '), fun: (fun.querySelector('.db-conv-v2') || {}).innerText || '' };
        }, [P.an, date]);
        await pg.screenshot({ path: path.join(SHOT_DIR, 'kb1_unpaid_only_analytics.png') });
        await ctx.close();
        const fun = v.fun.replace(/\s+/g, ' ');
        ok(/購買者 Buyers 0 人/.test(v.card) && /有效訂單 Effective Orders 0 筆/.test(v.card) && /待付款 1/.test(v.card) && /曝光→購買轉換率（人）.*0%/.test(v.card) && !/100%/.test(v.card) && v.buyers === '0' && v.orders === '0'
          && /建立紀錄 1 筆/.test(v.kpi) && /待付款 1/.test(v.kpi) && /有效成立訂單 0 筆/.test(v.kpi) && /建立紀錄 1 筆/.test(fun) && /有效成立訂單 0 筆/.test(fun),
        'KB1 [BR] 只有一位訪客、一張未付款 LINE Pay 訂單：營運分析商品漏斗、報表商品表、營運 KPI 與報表轉換摘要實際渲染為「建立紀錄 1 筆（待付款 1）、有效成立 0、購買者 0 人、0%」', 'N',
        JSON.stringify({ card: v.card.slice(0, 300), buyers: v.buyers, orders: v.orders, kpi: v.kpi.slice(0, 260), fun: fun.slice(0, 260) }));
      });
    }

    await step('BZ', 'G', async () => {
      const hosts = [...new Set(blocked.map((u) => { try { return new URL(u).hostname; } catch (e) { return u; } }))];
      ok(!errs.length, 'BZ [BR] 前台與後台沒有 JavaScript 錯誤（外部主機皆被攔截：' + hosts.join('、').slice(0, 160) + '）', 'G', JSON.stringify(errs.slice(0, 8)));
    });
  } finally { try { await browser.close(); } catch {} }
};
