'use strict';
// scripts/lib/r546-browser.js — R54.4／MBV2-HF1-C6.2 FIRST_LOGIN_ASYNC_SCOPE_FIX：瀏覽器驗收（本機 Chrome）
//   每個案例用全新的瀏覽器 context（全新儲存空間）；除非案例另有說明，開始時完全沒有任何 line_member_session_* 鍵。
//   首次登入方式：
//     setItem      頁面內 localStorage.setItem（實際 Storage API）
//     otherTab     同一 context 的另一個分頁 setItem → 本頁收到 storage 事件
//     direct       localStorage[key] = value（具名屬性指定，不經 Storage.prototype 方法；只能由提交前掃描發現）
//   受控回應：page.route 暫停／放行／自訂回應／中斷；「headers 已到、body 延遲」以頁內包裝 fetch 的可中斷串流模擬。
//   外部主機（LINE、付款頁 example.invalid）一律攔截；導向付款頁以「對付款頁的請求」計數判定。
const path = require('path');
const RealDate = Date;
module.exports = async function browserPart(X) {
  const { C, pub, dbq, order, payWith, ord, lpCount, S, P, ok, step, SHOT_DIR, chromium, sleep, C45, STORE, U } = X;
  const browser = await chromium.launch(C45.launchOpts());
  const errs = []; const blocked = [];
  const SKEY = 'line_member_session_' + STORE;
  const sessVal = (u, extra) => JSON.stringify({ member_session: S(u), display_name: '測試會員', is_friend: true, expires_at: RealDate.now() + 6 * 3600e3, ...(extra || {}) });
  const pageUrl = () => `${C.s.base}/line-order.html?store_id=${STORE}`;
  const shipUrl = () => `${C.s.base}/line-shipping.html?store_id=${STORE}`;
  const shot = async (page, name) => { try { await page.screenshot({ path: path.join(SHOT_DIR, name) }); } catch (e) {} };
  const until = async (fn, ms = 8000) => { const t0 = Date.now(); for (;;) { let v = null; try { v = await fn(); } catch (e) { v = null; } if (v) return v; if (Date.now() - t0 > ms) return null; await sleep(120); } };
  const hookPage = async (page, st, tag) => {
    await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => { const u = route.request().url(); if (/example\.invalid\/pay/.test(u)) st.payNav++; blocked.push(u.slice(0, 80)); return route.abort(); });
    await page.route(/\/api\//, async (route) => { if (st.hold && st.hold(route.request())) { st.held.push(route); return; } return route.continue(); });
    page.on('pageerror', (e) => errs.push((tag || 'page') + ':' + e.message));
    page.on('dialog', (d) => d.accept());
    page.on('request', (r) => {
      st.urls.push(r.method() + ' ' + r.url().replace(C.s.base, '').slice(0, 80));
      if (/\/api\/analytics\/events/.test(r.url()) && r.method() === 'POST') { try { const b = JSON.parse(r.postData() || '{}'); st.events.push({ name: b.event_name, pid: Number(b.product_id), qty: Number(b.quantity) }); } catch (e) {} }
    });
  };
  async function newPage(opts = {}) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
    await context.addInitScript(([skey, sess]) => {
      window.__C45_LIFF = {}; window.__C54_POLL_MS = 600000; // 不讓背景輪詢干擾受控時序
      // 只有案例明確要求「啟動時已有會員資料／空值」才寫入；其餘維持全新儲存空間（沒有任何會員鍵）
      try { if (sess !== null && !sessionStorage.getItem('__r546seed')) { sessionStorage.setItem('__r546seed', '1'); localStorage.setItem(skey, sess); } } catch (e) {}
    }, [SKEY, opts.startSess === undefined ? null : opts.startSess]);
    const page = await context.newPage();
    const st = { events: [], held: [], hold: null, payNav: 0, urls: [] };
    await hookPage(page, st, opts.tag);
    if (opts.url !== null) await page.goto(opts.url || pageUrl(), { waitUntil: 'domcontentloaded' });
    if (opts.waitMenu !== false && opts.url !== null) {
      await page.waitForFunction(() => typeof openProductDetail === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {});
      await sleep(1500);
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
  const hasMemKey = (page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.indexOf('line_member_session_') === 0).length);
  // 首次登入（三種方式）
  const firstLogin = async (A, u, how) => {
    const v = sessVal(u);
    if (how === 'direct') await A.page.evaluate(([k, val]) => { localStorage[k] = val; }, [SKEY, v]);
    else if (how === 'otherTab') { const p2 = await A.context.newPage(); await hookPage(p2, { events: [], held: [], hold: null, payNav: 0, urls: [] }, 'tab2'); await p2.goto(C.s.base + '/line-order.html?store_id=' + STORE + '&r546tab=2', { waitUntil: 'domcontentloaded' }); await sleep(800); await p2.evaluate(([k, val]) => localStorage.setItem(k, val), [SKEY, v]); await sleep(400); A.tab2 = p2; }
    else await A.page.evaluate(([k, val]) => localStorage.setItem(k, val), [SKEY, v]);
  };

  // 商品詳情：手動選 5 份（匿名顧客沒有補貨登記），暫停最新菜單後按加入
  const pickFive = async (A, pid) => {
    await A.page.evaluate((id) => openProductDetail(id), pid); await sleep(500);
    for (let i = 0; i < 4; i++) { await A.page.click('.pdm-overlay.pdm-open .pdm-plus').catch(() => {}); await sleep(80); }
    return det(A.page);
  };
  const startAdd = async (tag, pid, opts = {}) => {
    const A = await newPage({ tag, startSess: opts.startSess });
    const keys0 = await hasMemKey(A.page);
    const d0 = await pickFive(A, pid);
    A.st.hold = (r) => /\/api\/line-menu/.test(r.url());
    await A.page.click('.pdm-overlay.pdm-open .pdm-add-btn');
    const held = !!(await until(() => A.st.held.length > 0, 5000));
    return { A, pid, d0, held, keys0 };
  };
  const finish = async (A, pid, how) => { await releaseAll(A, how); await sleep(1800); return { cart: (await cartOf(A.page))[pid] || 0, ev: addEvents(A, pid), d: await det(A.page), toast: await toastText(A.page) }; };
  // 一般商品既有路徑：加入 n 份＝呼叫 addCart() n 次（每次一筆 quantity 1 的加購事件）→ 以份數合計判定
  const evSum = (ev) => ev.reduce((a, b) => a + (Number(b) || 0), 0);
  const noAdd = (f) => f.cart === 0 && f.ev.length === 0 && !/已加入/.test(f.toast) && !/已加入/.test(f.d.label || '');

  try {
    // ═══════════ 主要案例 1：商品詳情（全新儲存空間 → 等待期間首次登入）═══════════
    await step('F1', 'N', async () => {
      const s = await startAdd('F1', P.plain);
      await firstLogin(s.A, U(500), 'setItem');
      const f = await finish(s.A, s.pid);
      await shot(s.A.page, 'f1_first_login_detail_no_add.png');
      // 新身分重新開啟詳情 → 可正常選量及加入
      s.A.st.hold = null;
      if (f.d.open) { await s.A.page.click('.pdm-overlay.pdm-open .pdm-close').catch(() => {}); await sleep(300); }
      const d1 = await pickFive(s.A, s.pid);
      await s.A.page.click('.pdm-overlay.pdm-open .pdm-add-btn'); await sleep(2500);
      const after = { cart: (await cartOf(s.A.page))[s.pid] || 0, ev: addEvents(s.A, s.pid) };
      ok(s.keys0 === 0 && s.d0.qty === 5 && s.held && noAdd(f) && d1.qty === 5 && after.cart === 5 && evSum(after.ev) === 5,
        'F1 [BR] 商品詳情：全新儲存空間（沒有任何會員鍵）的匿名顧客手動選 5 份、按加入並暫停最新菜單，等待期間以 localStorage.setItem 首次登入 → 舊操作加入 0、加購事件 0、不顯示加入成功；新身分重新開啟可選 5 份並正常加入一次', 'N',
        JSON.stringify({ keys0: s.keys0, d0: s.d0, held: s.held, f, d1, after }));
      await s.A.context.close();
    });

    // ═══════════ 主要案例 2：一般點餐重新付款（匿名下單者持有本人憑證）═══════════
    const prepLine = async (tag) => {
      const o = await order(null, [[P.lp, 1]], 'linepay');
      const { loc } = await payWith(o, null, { confirm: '1142' }); // 付款失敗返回（付款嘗試識別定位 → 附本人憑證）
      const phone = (await ord(o.uuid)).customer_phone;
      const A = await newPage({ tag, url: C.s.base + loc }); await sleep(1500);
      const open = async () => { await A.page.evaluate(([n, p]) => { openQuerySheet(); document.getElementById('qOrderNo').value = n; document.getElementById('qPhone').value = p; doQuery(); }, [o.order_number, phone]); await sleep(1500); };
      await open();
      return { A, o, phone, open };
    };
    const actOf = (A) => A.page.evaluate(() => document.querySelector('#detailBody [data-c62-act]') ? document.querySelector('#detailBody [data-c62-act]').getAttribute('data-c62-act') : null);
    const tokOf = (A, ref) => A.page.evaluate(([r, s]) => { try { const m = JSON.parse(localStorage.getItem('line_order_action_tokens_v1_' + s) || '{}'); return !!(m[r] && (m[r].t || m[r])); } catch (e) { return false; } }, [ref, STORE]);
    const repayLine = async (tag, loginHow, opts = {}) => {
      const s = await prepLine(tag);
      const st0 = { keys: await hasMemKey(s.A.page), tok: await tokOf(s.A, s.o.uuid), act: await actOf(s.A) };
      const lp0 = lpCount();
      s.A.st.hold = (r) => /\/api\/linepay\/request/.test(r.url());
      if (st0.act === 'repay') await s.A.page.click('#detailBody [data-c62-act="repay"] button');
      const held = !!(await until(() => s.A.st.held.length > 0, 5000));
      if (loginHow) await firstLogin(s.A, U(opts.u || 510), loginHow);
      if (opts.thenLogout) await s.A.page.evaluate((k) => localStorage.removeItem(k), SKEY);
      await s.A.page.evaluate(() => { const t = document.getElementById('toast'); if (t) t.textContent = '（新畫面）'; });
      const q0 = s.A.st.urls.filter((u) => /line-orders\/query/.test(u)).length;
      await releaseAll(s.A, opts.release);
      await sleep(2500);
      const lp1 = lpCount();
      const v = { nav: s.A.st.payNav, toast: await toastText(s.A.page), q: s.A.st.urls.filter((u) => /line-orders\/query/.test(u)).length - q0 };
      return { s, st0, lp0, lp1, held, v };
    };
    await step('F2', 'N', async () => {
      const r = await repayLine('F2', 'setItem');
      const att = await dbq('SELECT status FROM linepay_payment_attempts WHERE order_uuid=? ORDER BY id', [r.s.o.uuid]);
      await shot(r.s.A.page, 'f2_first_login_repay_no_nav.png');
      // 重新進入：查詢後端權威狀態；不自動補送 Request／Confirm
      r.s.A.st.hold = null;
      await r.s.A.page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await sleep(1500);
      await r.s.open(); const act2 = await actOf(r.s.A);
      const q = await pub('POST', '/api/line-orders/query', { order_number: r.s.o.order_number, order_ref: r.s.o.uuid });
      const pd = q.json && q.json.orders && q.json.orders[0] && q.json.orders[0].payment_display;
      ok(r.st0.keys === 0 && r.st0.tok && r.st0.act === 'repay' && r.held && r.lp1.request === r.lp0.request + 1 && r.v.nav === 0 && r.v.toast === '（新畫面）' && r.v.q === 0
        && att.length === 2 && att[1].status === 'requested' && lpCount().request === r.lp1.request && lpCount().confirm === r.lp1.confirm && pd && pd.can_repay === true && act2 === 'repay',
      'F2 [BR] 一般點餐重新付款：匿名下單者（沒有會員鍵、持有本人憑證）按重新付款並暫停 Request，等待期間首次登入 → 舊成功回應不導向付款頁、不改畫面、不觸發過時查詢；後端付款嘗試保留（requested）、不自動補送 Request 或 Confirm；重新進入依伺服器狀態可再付款', 'N',
      JSON.stringify({ st0: r.st0, held: r.held, lp: [r.lp0, r.lp1, lpCount()], v: r.v, att: att.map((a) => a.status), pd: pd && pd.state, act2 }));
      await r.s.A.context.close();
    });

    // ═══════════ 主要案例 3：宅配重新付款（匿名下單者持有本人憑證）═══════════
    let sn = 0;
    const prepShip = async (tag) => {
      await sleep(1050);
      const phone = '09130' + String(80000 + (++sn) * 7).slice(-5);
      const sr = await pub('POST', '/api/line-shipping', { items: [{ product_id: P.ship, qty: 1 }], recipient_name: '宅配首登', phone, postal_code: '100', city: '台北市', district: '中正區', address: '測試路7號', payment_method: 'linepay', arrival_type: 'asap' });
      if (!sr.json || !sr.json.success) throw new Error('ship ' + sr.text.slice(0, 200));
      const d = sr.json.data; const { loc } = await payWith(d, null, { confirm: '1142' });
      const A = await newPage({ tag, url: C.s.base + loc, waitMenu: false }); await sleep(2500);
      await A.page.goto(shipUrl(), { waitUntil: 'domcontentloaded' }); await sleep(2500);
      await A.page.evaluate((ph) => loadMyOrders(ph, '', true), phone); await sleep(1500); await A.page.evaluate(() => openShipOrderDetail(0)); await sleep(600);
      return { A, d, phone };
    };
    const sAct = (A) => A.page.evaluate(() => document.querySelector('#shipDetailBody [data-c62-act]') ? document.querySelector('#shipDetailBody [data-c62-act]').getAttribute('data-c62-act') : null);
    const repayShip = async (tag, loginHow, opts = {}) => {
      const s = await prepShip(tag);
      const st0 = { keys: await hasMemKey(s.A.page), act: await sAct(s.A) };
      const lp0 = lpCount();
      s.A.st.hold = (r) => /\/api\/linepay\/request/.test(r.url());
      if (st0.act === 'repay') await s.A.page.click('#shipDetailBody [data-c62-act="repay"] button');
      const held = !!(await until(() => s.A.st.held.length > 0, 5000));
      if (loginHow) await firstLogin(s.A, U(opts.u || 520), loginHow);
      await s.A.page.evaluate(() => { const t = document.getElementById('toast'); if (t) t.textContent = '（新畫面）'; });
      const q0 = s.A.st.urls.filter((u) => /line-shipping\/order\//.test(u)).length;
      await releaseAll(s.A, opts.release); await sleep(2500);
      const lp1 = lpCount();
      const att = await dbq('SELECT status FROM linepay_payment_attempts WHERE order_uuid=? ORDER BY id', [s.d.uuid]);
      return { s, st0, lp0, lp1, held, att, v: { nav: s.A.st.payNav, toast: await toastText(s.A.page), q: s.A.st.urls.filter((u) => /line-shipping\/order\//.test(u)).length - q0 } };
    };
    await step('F3', 'N', async () => {
      const r = await repayShip('F3', 'setItem');
      await shot(r.s.A.page, 'f3_first_login_ship_no_nav.png');
      ok(r.st0.keys === 0 && r.st0.act === 'repay' && r.held && r.lp1.request === r.lp0.request + 1 && r.v.nav === 0 && r.v.toast === '（新畫面）' && r.v.q === 0 && r.att.length === 2 && r.att[1].status === 'requested' && lpCount().confirm === r.lp1.confirm,
        'F3 [BR] 宅配重新付款：匿名下單者（沒有會員鍵、持有本人憑證）按重新付款並暫停 Request，等待期間首次登入 → 舊成功回應不導向付款頁、不改畫面；後端付款嘗試保留、不自動補送或 Confirm', 'N',
        JSON.stringify({ st0: r.st0, held: r.held, lp: [r.lp0, r.lp1], v: r.v, att: r.att.map((a) => a.status) }));
      await r.s.A.context.close();
    });

    // ═══════════ 補充案例 ═══════════
    await step('F4', 'G', async () => {
      // 啟動時已有會員鍵但為空值（沒有有效 member_session）→ 等待期間登入
      const s = await startAdd('F4', P.plain, { startSess: JSON.stringify({ member_session: '', display_name: '' }) });
      await firstLogin(s.A, U(501), 'setItem');
      const f = await finish(s.A, s.pid);
      ok(s.keys0 === 1 && s.held && noAdd(f), 'F4 [BR] 啟動時會員鍵存在但沒有有效 member_session（空值）→ 等待期間登入：舊操作加入 0、加購事件 0', 'G', JSON.stringify({ keys0: s.keys0, f }));
      await s.A.context.close();
    });
    await step('F5', 'N', async () => {
      const s = await startAdd('F5', P.plain);
      await firstLogin(s.A, U(502), 'otherTab');
      const f = await finish(s.A, s.pid);
      ok(s.keys0 === 0 && s.held && noAdd(f), 'F5 [BR] 其他分頁首次登入（本頁只收到 storage 事件）→ 舊操作加入 0、加購事件 0', 'N', JSON.stringify({ keys0: s.keys0, f }));
      await s.A.context.close();
    });
    await step('F6', 'N', async () => {
      const s = await startAdd('F6', P.plain);
      await firstLogin(s.A, U(503), 'direct');
      const f = await finish(s.A, s.pid);
      const r = await repayLine('F6b', 'direct', { u: 513 });
      ok(s.keys0 === 0 && s.held && noAdd(f) && r.st0.keys === 0 && r.held && r.v.nav === 0 && r.v.toast === '（新畫面）',
        'F6 [BR] 首次登入不經 Storage 方法（localStorage[key]=value 直接指定，只能由提交前掃描發現）：詳情舊操作加入 0；一般重新付款舊成功回應不導向', 'N', JSON.stringify({ f, repay: { st0: r.st0, v: r.v } }));
      await r.s.A.context.close(); await s.A.context.close();
    });
    await step('F7', 'G', async () => {
      // 首次登入後又登出：最後身分與開始時相同（未登入），舊操作仍不能恢復資格
      const s = await startAdd('F7', P.plain);
      await firstLogin(s.A, U(504), 'setItem'); await s.A.page.evaluate((k) => localStorage.removeItem(k), SKEY);
      const f = await finish(s.A, s.pid);
      const r = await repayLine('F7b', 'setItem', { u: 514, thenLogout: true });
      ok(s.held && noAdd(f) && r.held && r.v.nav === 0, 'F7 [BR] 未登入 → 首次登入 → 登出（回到未登入）：詳情舊操作仍加入 0；一般重新付款舊回應仍不導向', 'G', JSON.stringify({ f, v: r.v }));
      await r.s.A.context.close(); await s.A.context.close();
    });
    await step('F8', 'G', async () => {
      // 首次登入後開始新操作，舊回應先到：新操作不被解鎖或覆蓋
      const s = await startAdd('F8', P.plain);
      await firstLogin(s.A, U(505), 'setItem');
      await s.A.page.click('.pdm-overlay.pdm-open .pdm-close'); await sleep(300);
      const d1 = await pickFive(s.A, s.pid);
      await s.A.page.click('.pdm-overlay.pdm-open .pdm-add-btn');
      await until(() => s.A.st.held.length >= 2, 5000);
      const first = s.A.st.held.shift(); try { await first.continue(); } catch (e) {}
      await sleep(1500);
      const mid = { cart: (await cartOf(s.A.page))[s.pid] || 0, d: await det(s.A.page), ev: addEvents(s.A, s.pid) };
      const f = await finish(s.A, s.pid);
      ok(d1.qty === 5 && mid.cart === 0 && mid.ev.length === 0 && mid.d.open && /確認中/.test(mid.d.label) && mid.d.disabled && f.cart === 5 && evSum(f.ev) === 5,
        'F8 [BR] 首次登入後開始新操作，舊操作回應先到：不加入、不解除新詳情的「確認中」；新操作回應到達後正常加入 5 份、加購事件合計 5 份', 'G', JSON.stringify({ d1, mid, f }));
      await s.A.context.close();
    });
    await step('F9', 'N', async () => {
      // headers 已到、body 未完成時首次登入（頁內 fetch 包裝：/api/line-menu 立即回 headers，body 以可中斷串流延遲到逾時）
      const A = await newPage({ tag: 'F9' });
      await A.page.evaluate(() => {
        const of = window.fetch;
        window.fetch = function (u, o) {
          if (String(u).includes('/api/line-menu') && window.__r546Slow) {
            const sig = o && o.signal;
            const body = new ReadableStream({ start(c) { if (sig) sig.addEventListener('abort', () => { try { c.error(new DOMException('aborted', 'AbortError')); } catch (e) {} }); } });
            return Promise.resolve(new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } }));
          }
          return of.apply(this, arguments);
        };
        window.__r546Slow = true;
      });
      const keys0 = await hasMemKey(A.page);
      await pickFive(A, P.plain);
      await A.page.click('.pdm-overlay.pdm-open .pdm-add-btn'); await sleep(400);
      await firstLogin(A, U(506), 'setItem');
      await sleep(4000);
      const f = { cart: (await cartOf(A.page))[P.plain] || 0, ev: addEvents(A, P.plain), d: await det(A.page), toast: await toastText(A.page) };
      ok(keys0 === 0 && noAdd(f) && f.d.open && !f.d.disabled, 'F9 [BR] 最新菜單 headers 已到、body 未完成時首次登入：有界等待（2.5 秒）結束後舊操作加入 0、加購事件 0；詳情按鈕恢復可用（不自動重送）', 'N', JSON.stringify({ keys0, f }));
      await A.context.close();
    });
    await step('F10', 'N', async () => {
      // 失敗與逾時回應晚到：詳情（最新菜單失敗）不加入；一般／宅配重新付款（502 非 JSON）不寫新畫面、不觸發過時查詢
      const s = await startAdd('F10', P.plain);
      await firstLogin(s.A, U(507), 'setItem');
      const f = await finish(s.A, s.pid, (h) => h.abort());
      const bad = (h) => h.fulfill({ status: 502, contentType: 'text/html', body: '<html>bad gateway</html>' });
      const r = await repayLine('F10b', 'setItem', { u: 517, release: bad });
      const rs = await repayShip('F10c', 'setItem', { u: 527, release: bad });
      ok(s.held && noAdd(f) && r.held && r.v.toast === '（新畫面）' && r.v.q === 0 && r.v.nav === 0 && rs.held && rs.v.toast === '（新畫面）' && rs.v.q === 0 && rs.v.nav === 0,
        'F10 [BR] 首次登入後才到的失敗回應：詳情最新菜單失敗 → 不加入；一般與宅配重新付款 502（非 JSON）→ 不寫到新畫面、不觸發過時查詢、不導向', 'N', JSON.stringify({ f, line: r.v, ship: rs.v }));
      await s.A.context.close(); await r.s.A.context.close(); await rs.s.A.context.close();
    });
    await step('F11', 'G', async () => {
      // 沒有任何身分變更：正常加購一次、一般與宅配重新付款各導向一次
      const s = await startAdd('F11', P.plain);
      const f = await finish(s.A, s.pid);
      const r = await repayLine('F11b', null);
      const rs = await repayShip('F11c', null);
      ok(f.cart === 5 && evSum(f.ev) === 5 && r.v.nav >= 1 && r.lp1.request === r.lp0.request + 1 && rs.v.nav >= 1 && rs.lp1.request === rs.lp0.request + 1,
        'F11 [BR] 沒有身分變更（未登入全程）：延遲最新菜單後正常加入 5 份一次；一般與宅配重新付款延遲成功後各導向付款頁、Request 各 1 次', 'G', JSON.stringify({ f, line: { v: r.v, lp: [r.lp0, r.lp1] }, ship: { v: rs.v, lp: [rs.lp0, rs.lp1] } }));
      await s.A.context.close(); await r.s.A.context.close(); await rs.s.A.context.close();
    });
    await step('F12', 'G', async () => {
      // 已登入 A → B、A → 登出、A → B → A（同一字串）：既有防護不退化
      const out = {};
      for (const [k, act] of [['ab', async (A) => A.page.evaluate(([key, v]) => localStorage.setItem(key, v), [SKEY, sessVal(U(531))])],
        ['logout', async (A) => A.page.evaluate((key) => localStorage.removeItem(key), SKEY)],
        ['aba', async (A) => A.page.evaluate(([key, v]) => { const o = localStorage.getItem(key); localStorage.setItem(key, v); localStorage.setItem(key, o); }, [SKEY, sessVal(U(532))])]]) {
        const s = await startAdd('F12' + k, P.plain, { startSess: sessVal(U(530)) });
        await act(s.A);
        out[k] = await finish(s.A, s.pid);
        await s.A.context.close();
      }
      ok(Object.values(out).every(noAdd), 'F12 [BR] 已登入會員 A 開始操作：換成 B、登出、換 B 再切回 A（同一字串）→ 舊操作都加入 0（既有防護不退化）', 'G', JSON.stringify(out));
    });
    await step('F13', 'G', async () => {
      // 同一會員重新保存（只改到期時間等非身分欄位）→ 合法操作不失效；啟動時已登入，反覆讀取版本不變
      const s = await startAdd('F13', P.plain, { startSess: sessVal(U(540)) });
      const e0 = await s.A.page.evaluate(() => [_c62MemEpochNow(), _c62MemEpochNow(), _c62MemEpochNow()]);
      await s.A.page.evaluate(([k, v]) => localStorage.setItem(k, v), [SKEY, sessVal(U(540), { expires_at: RealDate.now() + 9 * 3600e3, display_name: '改名' })]);
      const f = await finish(s.A, s.pid);
      ok(e0[0] === e0[1] && e0[1] === e0[2] && f.cart === 5 && evSum(f.ev) === 5,
        'F13 [BR] 啟動時已登入：反覆讀取身分版本不變；等待期間同一 member_session 重新保存（只改到期時間與顯示名稱）→ 合法操作照常加入 5 份一次', 'G', JSON.stringify({ e0, f }));
      await s.A.context.close();
    });
    await step('F14', 'G', async () => {
      // 他店會員資料：不是本店本人證明（後端仍拒絕）；本頁操作範圍保守視為身分變更
      const o = await order(null, [[P.lp, 1]], 'linepay');
      const other = await pub('POST', '/api/linepay/request', { order_uuid: o.uuid, member_session: S(U(550), 'store_002') });
      ok(other.status === 403, 'F14 [API] 他店的會員 session 不是本店訂單的本人證明（403，金流 0 次）', 'G', JSON.stringify({ st: other.status, err: other.json && other.json.error }));
    });

    await step('BZ', 'G', async () => {
      const hosts = [...new Set(blocked.map((u) => { try { return new URL(u).hostname; } catch (e) { return u; } }))];
      ok(!errs.length, 'BZ [BR] 前台沒有 JavaScript 錯誤（外部主機皆被攔截：' + hosts.join('、').slice(0, 160) + '）', 'G', JSON.stringify(errs.slice(0, 8)));
    });
  } finally { try { await browser.close(); } catch {} }
};
