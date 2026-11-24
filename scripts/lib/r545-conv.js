'use strict';
// scripts/lib/r545-conv.js — R54.4／MBV2-HF1-C6.2 PAYMENT_AUTH_CONVERSION_ASYNC_SCOPE_FIX：成交統計口徑驗收（後端）
// 每個情境用獨立訪客，建立訂單後以 FX 把該訪客全部事件移到獨立日期（只移事件時間；訂單、付款紀錄不改），
// 讓「只有這位訪客」的全站與商品指標可以單獨驗證。
const path = require('path');
module.exports = async function conv(X) {
  const { C, adm, pub, dbq, editDb, order, payWith, ord, lpCtrl, P, ok, step, dayPlus, sleep, H, STORE } = X;
  const evt = async (v, name, extra = {}) => (await pub('POST', '/api/analytics/events', { visitor_id: v, session_id: 's-' + v, event_name: name, order_mode: 'takeout', ...extra })).status;
  const dash = async (q) => { const r = await adm('GET', '/api/analytics/dashboard?' + q); return r.json || {}; };
  const utcNoon = (d) => new Date(d + 'T12:00:00+08:00').toISOString().slice(0, 19).replace('T', ' ');
  const T0 = Date.now();
  const V = (k) => `r545-${k}-${T0}`;
  const mk = (v) => (pay, items, extra) => order(null, items || [[P.an, 1]], pay, { analytics: { visitor_id: v, session_id: 's-' + v }, ...(extra || {}) });
  const cancel = async (o) => adm('PATCH', `/api/line-orders/online/${encodeURIComponent((await ord(o.uuid)).id)}/status`, { status: 'cancelled', order_status: 'cancelled' });
  const visit = async (v) => { await evt(v, 'page_view'); await evt(v, 'view_product', { product_id: P.an }); };

  // ── 建立各情境（全部經正式 API）──
  const K = {};
  const days = {};
  // FIRST_LOGIN_ASYNC_SCOPE_FIX（測試前置修正，斷言不變）：原本使用「今天往前 40～51 天」，在 2026-11-24 起會落到
  // 共用測試種子（scripts/lib/mbv2-seed.js）固定日期 2026-09-30～2026-11-09 的既有訂單事件上（例如 2026-10-15），使「只有一位訪客」的情境被種子資料混入。
  // 改用今天往前 400～411 天，避開所有種子日期；每個情境仍是獨立日期、獨立訪客。
  let di = -400;
  const plan = (k) => { K[k] = { v: V(k) }; days[k] = dayPlus(di--); return K[k]; };
  // K1：一位訪客、一張 LINE Pay 待付款
  { const k = plan('k1'); await visit(k.v); k.o = await mk(k.v)('linepay'); }
  // K2：同樣情境，之後取消
  { const k = plan('k2'); await visit(k.v); k.o = await mk(k.v)('linepay'); await cancel(k.o); }
  // K3：付款確定失敗
  { const k = plan('k3'); await visit(k.v); k.o = await mk(k.v)('linepay'); await payWith(k.o, null, { confirm: '1142' }); }
  // K4：付款待核對
  { const k = plan('k4'); await visit(k.v); k.o = await mk(k.v)('linepay'); await payWith(k.o, null, { confirmMode: 'drop', inquiry: '1150' }); }
  // K5：現金訂單後被作廢（FX：status='void'）
  { const k = plan('k5'); await visit(k.v); k.o = await mk(k.v)('cash'); }
  // K6：有效現金待收
  { const k = plan('k6'); await visit(k.v); k.o = await mk(k.v)('cash'); }
  // K7：LINE Pay 已付款
  { const k = plan('k7'); await visit(k.v); k.o = await mk(k.v)('linepay'); await payWith(k.o); }
  // K8：同一訪客：有效現金 1、付款失敗 1、取消 1
  { const k = plan('k8'); await visit(k.v); k.a = await mk(k.v)('cash'); k.b = await mk(k.v)('linepay'); await payWith(k.b, null, { confirm: '1142' }); k.c = await mk(k.v)('cash'); await cancel(k.c); }
  // K9：一人四張有效（現金 2、LINE Pay 已付款 2）
  { const k = plan('k9'); await visit(k.v); await mk(k.v)('cash'); await mk(k.v)('cash'); for (let i = 0; i < 2; i++) { const o = await mk(k.v)('linepay'); await payWith(o); } }
  // K10：四筆建立紀錄（有效 3＋LINE Pay 待付款 1）
  { const k = plan('k10'); await visit(k.v); await mk(k.v)('cash'); await mk(k.v)('cash'); const o = await mk(k.v)('linepay'); await payWith(o); await mk(k.v)('linepay'); }
  // K11：重複：同單兩筆付款嘗試（先失敗後成功）＋重複 callback＋重複 submit 事件（FX）；2 份
  { const k = plan('k11'); await visit(k.v); k.o = await mk(k.v)('linepay', [[P.an, 2]]); await payWith(k.o, null, { confirm: '1142' }); const p2 = await payWith(k.o); await fetch(`${C.s.base}${new URL(p2.call.confirmUrl).pathname}?${new URL(p2.call.confirmUrl).searchParams.toString()}&transactionId=${p2.call.tx}&orderId=${encodeURIComponent(p2.call.orderId)}`, { redirect: 'manual' }); }
  // K12：無曝光、無詳情的有效購買（覆蓋限制）＋他店同名訪客事件（FX）
  { const k = plan('k12'); await evt(k.v, 'page_view'); k.o = await mk(k.v)('cash'); }

  await sleep(500);
  await editDb((db) => {
    Object.keys(K).forEach((k) => { db.run('UPDATE analytics_events SET created_at=? WHERE visitor_id=?', [utcNoon(days[k]), K[k].v]); });
    db.run("UPDATE orders SET status='void' WHERE uuid=?", [K.k5.o.uuid]);
    // K11：重複的 submit_order 事件（同一訂單 uuid）
    const s = db.exec(`SELECT store_id, visitor_id, session_id, event_name, order_id, created_at, order_mode FROM analytics_events WHERE event_name='submit_order' AND order_id='${K.k11.o.uuid}' LIMIT 1`);
    // 重複 submit：既有唯一索引（store_id, order_id, event_name）應拒絕同一訂單第二筆 submit_order
    if (s[0]) { const r = s[0].values[0]; try { db.run('INSERT INTO analytics_events (store_id, visitor_id, session_id, event_name, order_id, created_at, order_mode) VALUES (?,?,?,?,?,?,?)', r); X.dupSubmit = 'inserted'; } catch (e) { X.dupSubmit = /UNIQUE/.test(String(e && e.message)) ? 'rejected_unique' : 'error'; } }
    // K12：他店（store_002）同一訪客識別的曝光與送出事件 → 不得計入 store_001
    db.run('INSERT INTO analytics_events (store_id, visitor_id, session_id, event_name, product_id, created_at, order_mode) VALUES (?,?,?,?,?,?,?)', ['store_002', K.k12.v, 's-x', 'view_product', P.an, utcNoon(days.k12), 'takeout']);
    db.run('INSERT INTO analytics_events (store_id, visitor_id, session_id, event_name, order_id, created_at, order_mode) VALUES (?,?,?,?,?,?,?)', ['store_002', K.k12.v, 's-x', 'submit_order', 'r545-foreign-order', utcNoon(days.k12), 'takeout']);
  });
  const get = async (k, extraQ) => { const d = await dash(`preset=single&date=${days[k]}${extraQ || ''}`); const g = d.conversion_v2 && d.conversion_v2.global; const p = ((d.products || []).find((x) => Number(x.product_id) === P.an) || {}).metrics_v2; const f = (((d.analytics_v2 && d.analytics_v2.product_funnel) || []).find((x) => Number(x.product_id) === P.an) || {}).metrics_v2; return { g, p, f, d }; };
  const brief = (m) => m ? { rec: m.records, ord: m.orders, buy: m.buyers && m.buyers.people, pay: m.payers && m.payers.people, sub: m.submitters && m.submitters.people, r: m.rates && m.rates.exposure_to_buyer_people, opb: m.orders_per_buyer, qty: m.purchase_qty } : null;
  const notBuyer = (m, cls) => m && m.records && m.records.count === 1 && m.records[cls] === 1 && m.orders.count === 0 && m.buyers.people === 0 && m.submitters && m.submitters.people === 1;
  X.convDays = days; X.convK = K;

  await step('K1', 'N', async () => {
    const { g, p, f } = await get('k1');
    ok(notBuyer(g, 'awaiting_payment') && notBuyer(p, 'awaiting_payment') && g.rates.exposure_to_buyer_people === 0 && g.rates.visitor_to_buyer_people === 0 && p.rates.exposure_to_buyer_people === 0 && JSON.stringify(p) === JSON.stringify(f),
      'K1 [API][FX] 只有一位訪客、一張 LINE Pay 待付款：建立紀錄 1 筆（待付款）、有效成立 0、購買者 0 人、曝光→購買 0%（不是 100%）；報表與營運分析同值', 'N', JSON.stringify({ g: brief(g), p: brief(p) }));
  });
  await step('K2', 'N', async () => {
    const { g, p } = await get('k2');
    ok(notBuyer(g, 'cancelled') && notBuyer(p, 'cancelled') && p.rates.exposure_to_buyer_people === 0, 'K2 [API][FX] 同情境的未付款訂單取消：取消分類 1 筆、購買者 0、轉換 0%', 'N', JSON.stringify({ g: brief(g), p: brief(p) }));
  });
  await step('K3', 'N', async () => {
    const a = await get('k3'); const b = await get('k4'); const c = await get('k5');
    ok(notBuyer(a.g, 'failed') && notBuyer(b.g, 'under_review') && notBuyer(c.g, 'cancelled') && a.p.rates.exposure_to_buyer_people === 0 && b.p.rates.exposure_to_buyer_people === 0 && c.p.rates.exposure_to_buyer_people === 0,
      'K3 [API][FX] 只有付款失敗／只有付款待核對／只有作廢訂單的獨立訪客：各自建立紀錄 1 筆分類正確、購買者 0、轉換 0%', 'N', JSON.stringify({ failed: brief(a.g), review: brief(b.g), void: brief(c.g) }));
  });
  await step('K4', 'G', async () => {
    const cash = await get('k6'); const lp = await get('k7');
    ok(cash.g.orders.count === 1 && cash.g.orders.cash_pending === 1 && cash.g.orders.paid === 0 && cash.g.buyers.people === 1
      && lp.g.orders.count === 1 && lp.g.orders.paid === 1 && lp.g.buyers.people === 1,
    'K4 [API][FX] 有效現金待收（有效成立 1、購買者 1、已付款 0）與 LINE Pay 已付款（已付款 1）分開計算', 'G', JSON.stringify({ cash: brief(cash.g), lp: brief(lp.g) }));
  });
  await step('K4b', 'F', async () => {
    const cash = await get('k6'); const lp = await get('k7');
    ok(cash.g.payers && cash.g.payers.people === 0 && lp.g.payers && lp.g.payers.people === 1 && lp.g.rates.exposure_to_payer_people === 100 && cash.g.rates.exposure_to_payer_people === 0,
      'K4b [API][FX] 新增欄位：付款者人數（現金待收 0、LINE Pay 已付款 1）與曝光→付款者（人）', 'F', JSON.stringify({ cash: brief(cash.g), lp: brief(lp.g) }));
  });
  await step('K5', 'N', async () => {
    const { g, p } = await get('k8');
    const rc = g.records || {};
    ok(rc.count === 3 && g.orders.count === 1 && g.buyers.people === 1 && rc.failed === 1 && rc.cancelled === 1 && p.orders.count === 1 && p.purchase_qty === 1 && p.rates.exposure_to_buyer_people === 100,
      'K5 [API][FX] 同一訪客：有效現金 1、付款失敗 1、取消 1 → 建立紀錄 3、有效成立 1、購買者 1（去重）、成交份數只算有效訂單', 'N', JSON.stringify({ g: brief(g), p: brief(p) }));
  });
  await step('K6', 'G', async () => {
    const { g, p } = await get('k9');
    ok(g.orders.count === 4 && g.buyers.people === 1 && g.orders_per_buyer === 4 && p.rates.exposure_to_buyer_people === 100 && p.orders.count === 4 && g.rates.visitor_to_buyer_people === 100,
      'K6 [API][FX] 一人四張有效成立訂單：購買者 1 人、4 筆、每人 4 筆、曝光→購買與訪客→購買 100%', 'G', JSON.stringify({ g: brief(g), p: brief(p) }));
  });
  await step('K7', 'N', async () => {
    const { g, p } = await get('k10');
    const rc = g.records || {};
    ok(rc.count === 4 && g.orders.count === 3 && rc.not_effective === 1 && rc.awaiting_payment === 1 && g.buyers.people === 1 && g.orders_per_buyer === 3 && p.purchase_qty === 3 && p.record_qty === 4,
      'K7 [API][FX] 四筆建立紀錄中一筆 LINE Pay 待付款：建立紀錄 4、有效成立 3（待付款 1 不算成交）、每人 3 筆、成交份數 3（建立份數 4 另列）', 'N', JSON.stringify({ g: brief(g), p: brief(p) }));
  });
  await step('K8', 'G', async () => {
    const { g, p } = await get('k11');
    const sub = await dbq("SELECT COUNT(*) AS c FROM analytics_events WHERE event_name='submit_order' AND order_id=?", [K.k11.o.uuid]);
    const att = await dbq('SELECT status FROM linepay_payment_attempts WHERE order_uuid=? ORDER BY id', [K.k11.o.uuid]);
    ok(sub[0].c === 1 && X.dupSubmit === 'rejected_unique' && att.length === 2 && g.orders.count === 1 && g.orders.paid === 1 && g.buyers.people === 1 && p.orders.count === 1 && p.purchase_qty === 2,
      'K8 [API][FX][DB] 重複 submit（第二筆被既有唯一索引拒絕）、同單兩筆付款嘗試（失敗後成功）、重複 callback：訂單 1 筆、已付款 1、購買者 1、份數 2（不重複計算）', 'G', JSON.stringify({ dup: X.dupSubmit, sub: sub[0].c, att: att.map((a) => a.status), g: brief(g), p: brief(p) }));
  });
  await step('K9', 'G', async () => {
    const { g, p } = await get('k12');
    const del = await get('k6', '&channel=line_delivery'); const take = await get('k6', '&channel=line_takeout');
    const ev = await dbq("SELECT COUNT(*) AS c FROM analytics_events WHERE store_id='store_001' AND visitor_id=? AND event_name IN ('view_product','view_item')", [K.k12.v]);
    ok(g.orders.count === 1 && g.buyers.people === 1 && g.exposure.people === 0 && g.rates.exposure_to_buyer_people === null && g.buyers.without_exposure === 1 && ev[0].c === 0
      && p && p.exposure.people === 0 && p.rates.exposure_to_buyer_people === null && del.g.orders.count === 0 && del.g.buyers.people === 0 && take.g.orders.count === 1,
    'K9 [API][FX][DB] 無曝光／無詳情的有效購買：不補造事件、轉換率 null（分母 0）、揭露沒有曝光的購買者；他店同一訪客識別的事件不計入；通路篩選（外送 0、外帶 1）', 'G',
    JSON.stringify({ g: brief(g), p: brief(p), ev: ev[0].c, del: brief(del.g), take: brief(take.g) }));
  });
  await step('K10', 'F', async () => {
    // [VM] 快閃沿用 popupOrderStatus 成立判定（快閃訂單不寫 submit_order，正式路徑不會進入；此處只驗證判定函式不自創規則）
    const CM = require(path.join(H.ROOT, 'utils', 'conversionMetricsV2.js'));
    const POS = require(path.join(H.ROOT, 'utils', 'popupOrderStatus.js'));
    const base = { pickup_type: 'popup', store_id: STORE, order_status: 'pending', status: 'pending', payment_status: 'pending' };
    const cases = [
      [{ ...base, payment_method: 'cash' }, []], [{ ...base, payment_method: 'linepay' }, [{ status: 'pending', confirm_state: 'none' }]],
      [{ ...base, payment_method: 'linepay' }, [{ status: 'failed' }]], [{ ...base, payment_method: 'linepay' }, [{ status: 'review' }]],
      [{ ...base, payment_method: 'linepay', payment_status: 'paid' }, [{ status: 'paid' }]], [{ ...base, payment_method: 'cash', order_status: 'cancelled' }, []],
      [{ ...base, payment_method: 'transfer' }, []],
    ];
    const got = typeof CM.orderOutcome === 'function' ? cases.map(([o, a]) => [CM.orderOutcome(o, a).cls, POS.derive(o, a).establishment]) : []; // 基準沒有此函式（F：不配對）
    const want = ['cash_pending', 'awaiting_payment', 'failed', 'under_review', 'paid', 'cancelled', 'offline_pending'];
    ok(typeof CM.orderOutcome === 'function' && got.every((g, i) => g[0] === want[i]) && got.filter((g) => /^established/.test(g[1])).length === 3,
      'K10 [VM] 快閃訂單沿用既有 popupOrderStatus 成立判定：現金成立＝現金待收、待付款／失敗／待核對／取消不算有效、已付款＝有效已付款、轉換等待確認收款＝有效', 'F', JSON.stringify(got));
  });
};
