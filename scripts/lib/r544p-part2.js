// scripts/lib/r544p-part2.js — R54.4／MBV2-HF1-C6.2 PAYMENT_RETURN_CART_FLOW_ANALYTICS_FIX 驗收（第二部分：快閃、分析、瀏覽器）
// 只供 scripts/smoke-r54-4-mbv2-hf1-c6-2-payment-return-cart-flow-analytics-fix.js 載入；正式部署不載入。
'use strict';
const fs = require('fs');
const path = require('path');
const C45 = require('./c45-common');
const { H, STORE, U, sleep } = C45;

module.exports = async function part2(X) {
  const { C, adm, pub, dbq, editDb, order, lpRequest, callback, ord, query, counts, reg, lpCtrl, lpCalls, lpCount, confirmsFor, S, P, ok, step, want, envFor, OFF, SHOT_DIR, chromium, NOT_RUN, today, crypto } = X;
  const dayPlus = (n) => new Date(Date.now() + 8 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);

  // ═══════════════════════ POPUP：快閃付款恢復（後端）═══════════════════════
  let POP = null;
  async function popupSetup() {
    if (POP) return POP;
    const camp = await adm('POST', '/api/popup-pickup/campaigns', { name: 'R544P 快閃', status: 'published' });
    const loc = await adm('POST', '/api/popup-pickup/locations', { name: 'R544P 地點', address: '台北市中正區測試路1號', lat: 25.04, lng: 121.51 });
    const sess = await adm('POST', '/api/popup-pickup/sessions', { campaign_id: camp.json.data.id, name: 'R544P 場次', status: 'published', pickup_date: dayPlus(2), pickup_start_time: '17:00', pickup_end_time: '19:00',
      order_open_at: '2026-01-01T00:00', order_cutoff_at: dayPlus(1) + 'T23:00', location_id: loc.json.data.id, product_scope: 'all_takeout', max_orders: 500 });
    if (!sess.json || !sess.json.success) throw new Error('popup session ' + JSON.stringify(sess.json).slice(0, 300));
    let ph = 300;
    const SC = sess.json.data.public_code;
    const pOrder = async (pay = 'linepay', qty = 1) => {
      const r = await fetch(`${C.s.base}/api/line-orders/popup-checkout`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'r544k' + crypto.randomBytes(10).toString('hex') },
        body: JSON.stringify({ popup_session_public_code: SC, customer_name: '快閃測試', customer_phone: '0911000' + String(ph++).padStart(3, '0'), payment_method: pay, items: [{ product_id: P.pop, qty }] }) });
      const j = await r.json(); if (!j.success) throw new Error('popup checkout ' + r.status + ' ' + JSON.stringify(j).slice(0, 300)); return j.data;
    };
    const pRequest = async (o) => { const before = lpCalls().length; const r = await fetch(`${C.s.base}/api/line-orders/popup-payment/linepay-request`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: o.payment.token }) }); const j = await r.json(); return { status: r.status, j, call: lpCalls().slice(before).filter((c) => /request$/.test(c.uri)).pop() }; };
    const pCb = async (call) => { const u = new URL(call.confirmUrl); const r = await fetch(`${C.s.base}${u.pathname}?${u.searchParams.toString()}&transactionId=${call.tx}&orderId=${encodeURIComponent(call.orderId)}`, { redirect: 'manual' }); return r.headers.get('location') || ''; };
    const pPost = async (p, o) => { const r = await fetch(`${C.s.base}/api/line-orders/popup-payment/${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: o.payment.token }) }); return { status: r.status, json: await r.json().catch(() => ({})) }; };
    const pStatus = async (o) => { const r = await fetch(`${C.s.base}/api/line-orders/popup-payment/status?token=${o.payment.token}`); return (await r.json()).data; };
    const pAlloc = async (o) => dbq('SELECT status FROM popup_order_allocations WHERE order_id=?', [String(o.id)]);
    const pOrd = async (o) => (await dbq('SELECT * FROM orders WHERE id=?', [o.id]))[0];
    POP = { SC, pOrder, pRequest, pCb, pPost, pStatus, pAlloc, pOrd };
    return POP;
  }
  if (want('popup')) {
    await step('Q1', 'N', async () => {
      const T = await popupSetup();
      const o = await T.pOrder('linepay');
      const r = await T.pRequest(o); lpCtrl({ confirm: '1142' }); await T.pCb(r.call); lpCtrl({});
      const st0 = await T.pStatus(o); const a0 = await T.pAlloc(o);
      const c0 = lpCount();
      const ab = await T.pPost('abandon', o);
      const x = await T.pOrd(o); const a1 = await T.pAlloc(o);
      const ab2 = await T.pPost('abandon', o);
      const cash = await T.pPost('switch-to-cash', o);
      ok(st0 && st0.state === 'payment_failed' && st0.can_switch_to_cash === true && st0.can_abandon_reorder === true && a0.some((a) => a.status !== 'released')
        && ab.status === 200 && x.order_status === 'cancelled' && a1.every((a) => a.status === 'released') && ab2.status === 409 && cash.status === 409 && lpCount().request === c0.request && lpCount().confirm === c0.confirm,
      'Q1 [API][DB] 快閃：付款確定失敗（店家允許改現金、名額保留）→ 可「取消此單並重新訂購」：訂單取消、名額釋放、不呼叫金流；之後重複取消或改現金都 409', 'N',
      JSON.stringify({ st0: st0 && [st0.state, st0.can_switch_to_cash, st0.can_abandon_reorder], a0, ab: [ab.status, ab.json && ab.json.error], x: [x.order_status, x.payment_status], a1, ab2: ab2.status, cash: cash.status }));
    });
    await step('Q2', 'G', async () => {
      const T = await popupSetup();
      lpCtrl({ confirmMode: 'drop', inquiry: '1150' });
      const o = await T.pOrder('linepay'); const r = await T.pRequest(o); await T.pCb(r.call); lpCtrl({});
      const ab = await T.pPost('abandon', o); const cash = await T.pPost('switch-to-cash', o); const again = await T.pRequest(o);
      const x = await T.pOrd(o); const st = await T.pStatus(o);
      const o2 = await T.pOrder('linepay'); // 仍可付款（尚未付款）：不能取消重訂
      const ab3 = await T.pPost('abandon', o2);
      ok(cash.status === 409 && again.status === 409 && x.order_status !== 'cancelled' && st.under_review === true,
        'Q2 [API] 快閃結果不明：不能改現金或再次付款（皆 409），訂單不被取消', 'G',
        JSON.stringify({ cash: cash.status, again: again.status, x: x.order_status, st: st && [st.state, st.under_review] }));
      ok(ab.status === 409 && ab.json && ab.json.error === 'POPUP_PAYMENT_UNDER_REVIEW' && st.can_abandon_reorder === false && ab3.status === 409 && ab3.json && /ABANDON_NOT_ALLOWED/.test(ab3.json.error || ''),
        'Q2b [API] 新增的「取消此單並重新訂購」：結果不明 409（不能用重新訂購繞過付款確認）；仍可付款的訂單 409', 'N',
        JSON.stringify({ ab: [ab.status, ab.json && ab.json.error], can: st && st.can_abandon_reorder, ab3: [ab3.status, ab3.json && ab3.json.error] }));
    });
    await step('Q3', 'N', async () => {
      const T = await popupSetup();
      const o = await T.pOrder('linepay');
      const ph = (await T.pOrd(o)).customer_phone;
      const lk = await pub('POST', '/api/line-orders/popup-orders/lookup', { store_id: STORE, phone: ph });
      const tok = lk.json && lk.json.data && lk.json.data.token;
      const dt = tok ? await pub('POST', '/api/line-orders/popup-orders/detail', { token: tok, order_number: o.order_number }) : { json: null };
      const d = dt.json && dt.json.data;
      ok(d && d.pay_ref === o.payment.ref && !('token' in d) && d.popup_session_public_code === T.SC,
        'Q3 [API] 快閃查單詳情回傳最近一筆付款識別與場次代碼（不含付款憑證；顧客端需另有下單時的憑證才能操作）', 'N', JSON.stringify({ pay_ref: d && d.pay_ref, sc: d && d.popup_session_public_code, keys: d && Object.keys(d).slice(0, 40) }));
    });
  }

  if (want('popup')) {
    await step('Q4', 'N', async () => {
      // 取消重訂的保存失敗（測試 preload 注入 durable 寫入失敗）：不得取消訂單或釋放名額；恢復後可正常處理；重啟後狀態一致
      const DUR = path.join(H.tmpDir('r544dur'), 'd.json'); fs.writeFileSync(DUR, '{}');
      const e2 = envFor(OFF, { C51_DURABLE_CTRL: DUR }); e2.__nodeArgs = [...e2.__nodeArgs, '-r', path.join(__dirname, 'c51-durable-fault.js')];
      await C.restart(e2); C.tok = await H.login(C.s.base, STORE, 'pw001');
      const T = await popupSetup();
      const o = await T.pOrder('linepay'); const r = await T.pRequest(o); lpCtrl({ confirm: '1142' }); await T.pCb(r.call); lpCtrl({});
      fs.writeFileSync(DUR, JSON.stringify({ fail: 1 }));
      const ab = await T.pPost('abandon', o);
      const st1 = await T.pStatus(o);
      fs.writeFileSync(DUR, '{}');
      await C.restart(envFor(OFF)); C.tok = await H.login(C.s.base, STORE, 'pw001');
      const x1 = await T.pOrd(o); const al1 = await T.pAlloc(o);
      const ab2 = await T.pPost('abandon', o);
      const x2 = await T.pOrd(o); const al2 = await T.pAlloc(o);
      ok(ab.status >= 500 && st1 && st1.can_abandon_reorder === true && x1.order_status !== 'cancelled' && al1.some((a) => a.status !== 'released') && ab2.status === 200 && x2.order_status === 'cancelled' && al2.every((a) => a.status === 'released'),
        'Q4 [API][FAULT][RS][DB] 快閃取消重訂保存失敗：回應錯誤、訂單不取消、名額不釋放；重啟後狀態一致，再次操作才完成取消與釋放（只一次）', 'N',
        JSON.stringify({ ab: [ab.status, ab.json && ab.json.error], st1: st1 && st1.can_abandon_reorder, x1: x1.order_status, al1, ab2: ab2.status, x2: x2.order_status, al2 }));
    });
  }

  // ═══════════════════════ AN：分析口徑（後端）═══════════════════════
  async function evt(v, name, extra = {}) {
    const r = await pub('POST', '/api/analytics/events', { visitor_id: v, session_id: 's-' + v, event_name: name, order_mode: 'takeout', ...extra });
    return r.status;
  }
  const dash = async (q) => { const r = await adm('GET', '/api/analytics/dashboard?' + (q || `preset=single&date=${today}`)); return r.json; };
  if (want('an')) {
    await step('A1', 'N', async () => {
      // 同一位曝光訪客（V1）下 4 筆訂單：2 筆現金（待收）、1 筆 LINE Pay 已付款、1 筆 LINE Pay 未付款
      const V = 'vis-a1-' + Date.now();
      await evt(V, 'page_view'); await evt(V, 'view_product', { product_id: P.an });
      const mk = async (pay) => order(null, [[P.an, 1]], pay, { analytics: { visitor_id: V, session_id: 's-' + V } });
      await mk('cash'); await mk('cash');
      const lpPaid = await mk('linepay'); const r = await lpRequest(lpPaid); await callback(r.call);
      await mk('linepay');
      await sleep(400);
      const d = await dash();
      const pr = (d.products || []).find((p) => Number(p.product_id) === P.an) || {};
      const fu = ((d.analytics_v2 && d.analytics_v2.product_funnel) || []).find((p) => Number(p.product_id) === P.an) || {};
      const m = pr.metrics_v2; const mf = fu.metrics_v2;
      // PAYMENT_AUTH_CONVERSION_ASYNC_SCOPE_FIX 測試定義修正：4 筆建立紀錄中 1 筆是 LINE Pay 待付款，不是有效成立訂單。
      //   原斷言 orders.count===4、orders_per_buyer===4、orders.unpaid===1（把所有建立紀錄當成立）→ 改為建立紀錄 4、有效成立 3、每人 3 筆、待付款 1。
      ok(m && m.exposure.people === 1 && m.records && m.records.count === 4 && m.records.awaiting_payment === 1 && m.orders.count === 3 && m.buyers.people === 1 && m.rates.exposure_to_buyer_people === 100 && m.orders_per_buyer === 3
        && m.orders.paid === 1 && m.orders.cash_pending === 2 && m.payers.people === 1 && JSON.stringify(m) === JSON.stringify(mf) && fu.conversion_rate > 100,
      'A1 [API] 截圖情境（測試定義修正）：曝光 1 人、建立紀錄 4 筆（含 1 筆 LINE Pay 待付款）→ 有效成立 3 筆、購買者 1 人、曝光→購買 100%、每人 3 筆；已付款 1／現金待收 2／待付款 1 只列在建立紀錄；報表與營運分析同值；舊欄位（筆÷人，>100%）保留但第一方畫面不再作為人數轉換率', 'N',
      JSON.stringify({ m, fu_old: fu.conversion_rate }));
    });
    await step('A2', 'N', async () => {
      // 沒有曝光事件卻購買（追蹤覆蓋限制）＋分母 0
      const V = 'vis-a2-' + Date.now();
      await order(null, [[P.an2, 1]], 'cash', { analytics: { visitor_id: V, session_id: 's-' + V } });
      await sleep(400);
      const d = await dash();
      const pr = (d.products || []).find((p) => Number(p.product_id) === P.an2) || {};
      const m = pr.metrics_v2;
      const ev = await dbq("SELECT COUNT(*) AS c FROM analytics_events WHERE product_id=? AND event_name IN ('view_product','view_item')", [P.an2]);
      ok(m && m.buyers.people === 1 && m.exposure.people === 0 && m.rates.exposure_to_buyer_people === null && m.coverage.buyers_without_exposure === 1 && ev[0].c === 0,
        'A2 [API][DB] 無曝光事件的購買：如實顯示購買者 1 人、未補造曝光事件；曝光為 0 → 轉換率 null（畫面「—／資料不足」）；揭露 1 位沒有曝光紀錄', 'N', JSON.stringify({ m, ev: ev[0].c }));
    });
    await step('A3', 'N', async () => {
      // 登入前後同一人：匿名曝光（V1）、同一裝置登入後事件、另一裝置（V2）以同一會員下單 → 1 位曝光者＝1 位購買者
      const u = U(21); const V1 = 'vis-a3a-' + Date.now(); const V2 = 'vis-a3b-' + Date.now();
      await evt(V1, 'view_product', { product_id: P.tofu });
      // 既有身分合併機制：LINE 會員辨識後由前端呼叫 link-context，把各裝置的 visitor 綁到同一會員（line_member_sessions）
      const l1 = await pub('POST', '/api/line-member/link-context', { member_session: S(u), visitor_id: V1, session_id: 's-' + V1 });
      const l2 = await pub('POST', '/api/line-member/link-context', { member_session: S(u), visitor_id: V2, session_id: 's-' + V2 });
      if (!(l1.json && l1.json.success && l2.json && l2.json.success)) throw new Error('link-context ' + l1.text + ' ' + l2.text);
      await evt(V1, 'view_item', { product_id: P.tofu, member_session: S(u), metadata: { detail_entry: 'card' } });
      await evt(V1, 'view_item', { product_id: P.tofu, member_session: S(u), metadata: { detail_entry: 'card_plus' } });
      await order(u, [[P.tofu, 1]], 'cash', { analytics: { visitor_id: V2, session_id: 's-' + V2 } });
      await sleep(400);
      const d = await dash();
      const m = ((d.products || []).find((p) => Number(p.product_id) === P.tofu) || {}).metrics_v2;
      ok(m && m.exposure.people === 1 && m.detail_view.events === 2 && m.detail_view.people === 1 && m.buyers.people === 1 && m.rates.exposure_to_buyer_people === 100
        && m.detail_entries && m.detail_entries.card === 1 && m.detail_entries.card_plus === 1,
      'A3 [API] 身分合併：登入前曝光、登入後詳情瀏覽 2 次、另一裝置同一會員下單 → 曝光 1 人、詳情 2 次／1 人、購買者 1 人、100%；詳情入口來源分開保存', 'N', JSON.stringify({ m }));
    });
    await step('A4', 'N', async () => {
      // 台北日期邊界：23:59:59 與 00:00:01 分屬兩天；全域 KPI 與商品同口徑
      const V = 'vis-a4-' + Date.now();
      const D0 = dayPlus(-3);
      const utc = (dateStr, hms) => { const t = new Date(dateStr + 'T' + hms + '+08:00'); return t.toISOString().slice(0, 19).replace('T', ' '); };
      await editDb((db) => {
        const ins = (name, at) => db.run('INSERT INTO analytics_events (store_id, visitor_id, session_id, event_name, product_id, quantity, order_mode, created_at) VALUES (?,?,?,?,?,?,?,?)', [STORE, V, 's-' + V, name, P.an2, 1, 'takeout', at]);
        ins('view_product', utc(D0, '23:59:59')); ins('view_item', utc(dayPlus(-2), '00:00:01'));
      });
      const d0 = await dash(`preset=single&date=${D0}`); const d1 = await dash(`preset=single&date=${dayPlus(-2)}`);
      const m0 = ((d0.products || []).find((p) => Number(p.product_id) === P.an2) || {}).metrics_v2;
      const g0 = d0.conversion_v2 && d0.conversion_v2.global; const g1 = d1.conversion_v2 && d1.conversion_v2.global; const m1 = g1;
      ok(m0 && m0.exposure.events === 1 && m0.detail_view.events === 0 && g1 && g1.exposure.events === 0 && g1.detail_view.events === 1 && g0 && g0.exposure.events === 1 && g0.detail_view.events === 0 && g0.orders.count === 0 && g0.rates.visitor_to_buyer_people === null,
        'A4 [API][FX] Asia/Taipei 日期邊界：23:59:59 計入當日、00:00:01 計入次日；無訪客的日期轉換率為 null（資料不足）', 'N', JSON.stringify({ m0: m0 && [m0.exposure.events, m0.detail_view.events], m1: m1 && [m1.exposure.events, m1.detail_view.events], g0: g0 && { e: g0.exposure, o: g0.orders.count, r: g0.rates } }));
    });
    await step('A5', 'N', async () => {
      const d = await dash(`preset=single&date=${today}&channel=line_takeout`);
      const g = d.conversion_v2 && d.conversion_v2.global;
      const all = await dash();
      ok(g && g.orders.unit === '筆' && g.buyers.unit === '人' && typeof g.orders_per_buyer === 'number' && all.conversion_v2.global.orders.count >= g.orders.count
        && Array.isArray(all.analytics_v2.product_rankings.top_buyer_conversion),
      'A5 [API] 通路篩選與全部使用同一模組；單位標示（筆／人）；新增人數排行欄位（舊排行欄位保留）', 'N', JSON.stringify({ g: g && { o: g.orders, b: g.buyers, opb: g.orders_per_buyer }, allOrders: all.conversion_v2 && all.conversion_v2.global.orders.count }));
    });
  }

  // ═══════════════════════ BR：瀏覽器（本機 Chrome，手機尺寸）═══════════════════════
  if (want('br')) {
    if (!chromium) { NOT_RUN.push('br：playwright 不可用'); ok(false, 'BR0 [BR] 瀏覽器測試工具不可用', 'G'); return; }
    await require('./r544p-part3')({ ...X, popupSetup, dash, evt });
  }
};
