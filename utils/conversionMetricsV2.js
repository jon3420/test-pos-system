// utils/conversionMetricsV2.js — R54.4／MBV2-HF1-C6.2（PAYMENT_RETURN_CART_FLOW_ANALYTICS_FIX）
// 報表分析（Dashboard 商品轉換）與營運分析（Analytics V2 商品漏斗／KPI）共用的「瀏覽、加購、成交、轉換率」口徑。
//
// 修正的舊口徑（保留舊欄位、不改語意，第一方畫面改讀本模組新欄位）：
//   - getProductFunnel().conversion_rate = purchase_people ÷ view_people，其中 purchase_people 實際是「訂單筆數」，
//     view_people 是「曝光人數」→ 同一位曝光訪客下 4 筆訂單會顯示 400%，並被標成「完成訂單人數」。
//   - getProductRanking().cart_to_purchase_rate = 訂單筆數 ÷ 加購人數（同樣可能超過 100%）。
//   - 舊的「成交／完成付款」來自 purchase 事件：現金訂單在成立當下就寫入 purchase，會把「待收現金」算成已付款。
//
// 本模組的定義（全部來自後端可信資料；不補造事件，不截斷百分比）：
//   商品曝光       view_product（商品卡進入可見範圍）；次數＝事件數，人數＝同一身分口徑去重
//   商品詳情瀏覽   view_item（商品照片／詳情成功開啟一次記一次）；入口來源見 detail_entries
//   加入購物車     add_to_cart（前端只在實際加入成功後送出）；次數、人數、份數分開
//   ── R54.4／MBV2-HF1-C6.2 PAYMENT_AUTH_CONVERSION_ASYNC_SCOPE_FIX（v2）：建立紀錄、有效成立、購買者、已付款分開 ──
//   建立紀錄（records） submit_order（後端在訂單真正寫入時寫入，前端不能送）對應的所有訂單；以訂單 uuid 去重，單位「筆」。
//                      依正式判定分類：已付款／現金待收／待店家確認收款（以上為有效成立）、待付款、付款未完成、付款待核對、已取消、退款。
//   有效成立訂單（orders） 只有符合各通路正式成立規則的訂單（見 orderOutcome）；單位「筆」。
//   購買者（buyers）      有效成立訂單的下單者，同一身分口徑去重，單位「人」。待付款、失敗、待核對、取消、退款的下單者不算。
//   付款者（payers）      有已付款有效訂單的下單者（後端可信收款證據）；現金待收不算已付款。
//   曾送出訂單（submitters）有任何建立紀錄的人（含未付款／取消），只作參考，不是購買者、不用於成交轉換率。
//   人數轉換率     分子＝母群內（同一統計範圍、同一身分口徑）也成為購買者（或付款者）的人數；分母＝母群人數；分母 0 → null（畫面「—／資料不足」）
//   每位購買者平均訂單數＝有效成立訂單筆數 ÷ 購買者人數（單位「筆／人」，不是百分比）
//
// 正式成立規則（orderOutcome；全部沿用既有後端判定，不另創簡化邏輯）：
//   快閃（pickup_type='popup'）  utils/popupOrderStatus.derive（C5.4.2 成立判定）：established=true → 有效；其餘依其 establishment 分類。
//   一般 LINE 外帶／外送與宅配  utils/paymentDisplay.derive（同單全部付款嘗試合併判定）：
//       已付款（未取消、未退款）→ 有效・已付款；待退款／已退款、已付款後取消 → 退款（不算有效）；付款待核對 → 待核對（不算有效）
//       現金：未取消 → 有效・現金待收（取貨時付款；不算已付款）
//       LINE Pay：沒有已付款證據 → 待付款或付款未完成（不算有效）
//       轉帳、平台付款、信用卡（一般 LINE／宅配沒有線上收款流程；既有建立訂單路徑對非 LINE Pay 訂單在建立時即寫入成交事件）
//           → 有效・待店家確認收款（payment_status='failed' → 付款未完成）
//       已取消／作廢（未付款）→ 已取消（不算有效）
//   追蹤覆蓋：沒有曝光（或詳情）事件卻完成購買的購買者人數如實揭露，不補造事件、不納入轉換率分子。
//
// 身分口徑：沿用 utils/analyticsIdentity.js 的 canonical identity（登入前後同一人合併）。
// 日期：A_LOCAL（Asia/Taipei）BETWEEN range.startLocal AND range.endLocal，與既有報表相同。
// 通路：channelEventsWhereClause(channel)，與既有報表相同。
'use strict';

const { ANALYTICS_CREATED_AT_LOCAL_EXPR: A_LOCAL } = require('./dashboardDate');
const { round2, channelEventsWhereClause } = require('./dashboardAnalytics');
const { createCanonicalIdentityContext, resolveInContext } = require('./analyticsIdentity');
const PD = require('./paymentDisplay');
const POS = require('./popupOrderStatus');

const EVENTS = ['page_view', 'view_product', 'view_item', 'add_to_cart', 'submit_order'];
const rate = (num, den) => (den > 0 ? round2(num / den * 100) : null);
const clean = (id) => (typeof id === 'string' ? id.trim() : id);

function parseMeta(m) { if (!m) return null; if (typeof m === 'object') return m; try { return JSON.parse(m); } catch { return null; } }

function loadRows(db, storeId, range, channel) {
  const ch = channelEventsWhereClause(channel);
  const ph = EVENTS.map(() => '?').join(',');
  return db.all(
    `SELECT event_name, visitor_id, product_id, quantity, order_id, metadata_json FROM analytics_events
     WHERE store_id=? AND event_name IN (${ph}) AND ${A_LOCAL} BETWEEN ? AND ?${ch.sql}`,
    [storeId, ...EVENTS, range.startLocal, range.endLocal, ...ch.params]
  ) || [];
}

// 舊版（v1）分類：保留匯出供相容（只看 orders 欄位，不看付款嘗試；不再用於統計）
function orderClass(o) {
  const cancelled = o.order_status === 'cancelled' || o.status === 'void';
  const refunded = o.refund_status === 'refunded' || o.refund_status === 'pending_refund';
  if (o.payment_status === 'paid' && !refunded && !cancelled) return 'paid';
  if (cancelled) return 'cancelled';
  if (refunded) return 'refund';
  if (o.payment_method === 'cash') return 'cash_pending';
  return 'unpaid';
}

// 正式判定：order＋付款嘗試（依建立先後）→ { cls, effective, paid }
//   cls：paid｜cash_pending｜offline_pending（以上 effective=true）｜awaiting_payment｜failed｜under_review｜cancelled｜refund
const EFFECTIVE = new Set(['paid', 'cash_pending', 'offline_pending']);
function orderOutcome(o, attempts) {
  const list = Array.isArray(attempts) ? attempts : [];
  const method = String(o.payment_method || '');
  const cancelled = o.order_status === 'cancelled' || o.status === 'void';
  let cls;
  if (String(o.pickup_type || '') === 'popup') {
    const st = POS.derive(o, list);
    if (st.established === true) cls = st.payment_state === 'paid' ? 'paid' : (method === 'cash' ? 'cash_pending' : 'offline_pending');
    else {
      const e = st.establishment;
      if (e === 'awaiting_payment') cls = 'awaiting_payment';
      else if (e === 'payment_incomplete' || e === 'payment_expired') cls = 'failed';
      else if (e === 'payment_under_review' || e === 'cancelled_under_review') cls = 'under_review';
      else if (/refund/.test(e)) cls = 'refund';
      else cls = 'cancelled';
    }
  } else {
    const pd = PD.derive(o, list, 'line');
    switch (pd.state) {
      case 'refunded': case 'paid_refund_pending': cls = 'refund'; break;
      case 'paid': cls = cancelled ? 'refund' : 'paid'; break;
      case 'under_review': cls = 'under_review'; break;
      case 'not_charged_cancelled': cls = 'cancelled'; break;
      default:
        if (cancelled) cls = 'cancelled';
        else if (method === 'cash') cls = 'cash_pending';
        else if (method === 'linepay') cls = pd.state === 'failed' ? 'failed' : 'awaiting_payment';
        else cls = String(o.payment_status || '') === 'failed' ? 'failed' : 'offline_pending';
    }
  }
  return { cls, effective: EFFECTIVE.has(cls), paid: cls === 'paid' };
}

function loadOrdersAndAttempts(db, storeId, orderIds) {
  const orders = new Map(); const att = new Map();
  for (let i = 0; i < orderIds.length; i += 400) {
    const chunk = orderIds.slice(i, i + 400); const ph = chunk.map(() => '?').join(',');
    db.all(`SELECT id, uuid, store_id, items, payment_status, payment_method, order_status, status, refund_status, pickup_type FROM orders WHERE store_id=? AND uuid IN (${ph})`, [storeId, ...chunk])
      .forEach((o) => orders.set(o.uuid, o));
    let rows = [];
    try { rows = db.all(`SELECT order_uuid, status, result_code, failure_basis, confirm_state, id FROM linepay_payment_attempts WHERE store_id=? AND order_uuid IN (${ph}) ORDER BY id ASC`, [storeId, ...chunk]); }
    catch (e) { try { rows = db.all(`SELECT order_uuid, status, result_code, id FROM linepay_payment_attempts WHERE store_id=? AND order_uuid IN (${ph}) ORDER BY id ASC`, [storeId, ...chunk]); } catch (e2) { rows = []; } }
    rows.forEach((r) => { if (!att.has(r.order_uuid)) att.set(r.order_uuid, []); att.get(r.order_uuid).push(r); });
  }
  const outcome = new Map();
  orders.forEach((o, uuid) => {
    const attempts = String(o.pickup_type || '') === 'popup' ? POS.loadAttempts(db, o) : (att.get(uuid) || []);
    outcome.set(uuid, orderOutcome(o, attempts));
  });
  return { orders, outcome };
}

/**
 * @returns {{ global, products: Object<pid, metrics>, meta }}
 */
function compute(db, storeId, range, channel, sharedContext) {
  const rows = loadRows(db, storeId, range, channel);
  const ctx = sharedContext || createCanonicalIdentityContext(storeId, channel);
  const rawIds = [...new Set(rows.map((r) => clean(r.visitor_id)).filter(Boolean))];
  const cmap = rawIds.length ? resolveInContext(db, ctx, storeId, rawIds) : new Map();
  const who = (r) => { const k = clean(r.visitor_id); return k ? (cmap.get(k) || k) : null; };

  // 訂單（submit_order 由後端寫入）→ 訂單資料（商品明細、付款結果）
  const orderVisitor = new Map(); // order_uuid -> canonical visitor（同一訂單只取第一筆事件）
  rows.forEach((r) => { if (r.event_name === 'submit_order' && r.order_id && !orderVisitor.has(r.order_id)) orderVisitor.set(r.order_id, who(r)); });
  const orderIds = [...orderVisitor.keys()];
  const { orders, outcome } = loadOrdersAndAttempts(db, storeId, orderIds);

  const G = { visitors: new Set(), exposure: new Set(), detail: new Set(), cart: new Set(), buyers: new Set(), payers: new Set(), submitters: new Set(),
    exposure_events: 0, detail_events: 0, cart_events: 0, cart_qty: 0, orders: new Set(), records: new Set(), cls: {} };
  const P = new Map();
  const prod = (pid) => {
    const k = Number(pid);
    if (!P.has(k)) P.set(k, { exposure: new Set(), detail: new Set(), cart: new Set(), buyers: new Set(), payers: new Set(), submitters: new Set(), exposure_events: 0, detail_events: 0, cart_events: 0, cart_qty: 0,
      orders: new Set(), records: new Set(), cls: {}, qty: 0, paid_qty: 0, record_qty: 0, entries: {} });
    return P.get(k);
  };
  rows.forEach((r) => {
    const v = who(r);
    switch (r.event_name) {
      case 'page_view': if (v) G.visitors.add(v); break;
      case 'view_product': G.exposure_events++; if (v) G.exposure.add(v);
        if (r.product_id != null) { const p = prod(r.product_id); p.exposure_events++; if (v) p.exposure.add(v); } break;
      case 'view_item': G.detail_events++; if (v) G.detail.add(v);
        if (r.product_id != null) { const p = prod(r.product_id); p.detail_events++; if (v) p.detail.add(v);
          const m = parseMeta(r.metadata_json); const e = (m && typeof m.detail_entry === 'string' && /^[a-z_]{1,30}$/.test(m.detail_entry)) ? m.detail_entry : 'unknown';
          p.entries[e] = (p.entries[e] || 0) + 1; } break;
      case 'add_to_cart': G.cart_events++; G.cart_qty += Number(r.quantity || 0) || 0; if (v) G.cart.add(v);
        if (r.product_id != null) { const p = prod(r.product_id); p.cart_events++; p.cart_qty += Number(r.quantity || 0) || 0; if (v) p.cart.add(v); } break;
      default: break;
    }
  });
  orderVisitor.forEach((v, uuid) => {
    const o = orders.get(uuid);
    if (!o) return; // 訂單資料已不存在（例如被清除）→ 不猜測
    const oc = outcome.get(uuid); const c = oc.cls;
    // 建立紀錄：全部保留並分類；有效成立／購買者／付款者只取符合正式成立規則者
    G.records.add(uuid); G.cls[c] = (G.cls[c] || 0) + 1; if (v) G.submitters.add(v);
    if (oc.effective) { G.orders.add(uuid); if (v) G.buyers.add(v); }
    if (oc.paid && v) G.payers.add(v);
    let items = []; try { items = JSON.parse(o.items || '[]'); } catch { items = []; }
    const seen = new Set();
    (Array.isArray(items) ? items : []).forEach((it) => {
      const pid = it && it.product_id; if (pid == null || !Number.isFinite(Number(pid))) return;
      const p = prod(pid); const q = Number(it.qty || 1) || 0;
      p.record_qty += q; if (oc.effective) p.qty += q; if (oc.paid) p.paid_qty += q;
      if (seen.has(Number(pid))) return; seen.add(Number(pid));
      p.records.add(uuid); p.cls[c] = (p.cls[c] || 0) + 1; if (v) p.submitters.add(v);
      if (oc.effective) { p.orders.add(uuid); if (v) p.buyers.add(v); }
      if (oc.paid && v) p.payers.add(v);
    });
  });

  const inter = (a, b) => { let n = 0; a.forEach((x) => { if (b.has(x)) n++; }); return n; };
  const pack = (x, base) => {
    const buyers = x.buyers.size; const orderCount = x.orders.size;
    const exposedBuyers = inter(x.buyers, x.exposure);
    const detailBuyers = inter(x.buyers, x.detail);
    const cartBuyers = inter(x.buyers, x.cart);
    const out = {
      exposure: { events: x.exposure_events, people: x.exposure.size },
      detail_view: { events: x.detail_events, people: x.detail.size },
      add_to_cart: { events: x.cart_events, people: x.cart.size, qty: x.cart_qty },
      records: { count: x.records.size, unit: '筆', effective: orderCount, not_effective: x.records.size - orderCount,
        paid: x.cls.paid || 0, cash_pending: x.cls.cash_pending || 0, offline_pending: x.cls.offline_pending || 0,
        awaiting_payment: x.cls.awaiting_payment || 0, failed: x.cls.failed || 0, under_review: x.cls.under_review || 0, cancelled: x.cls.cancelled || 0, refund: x.cls.refund || 0 },
      orders: { count: orderCount, unit: '筆', effective_only: true, paid: x.cls.paid || 0, cash_pending: x.cls.cash_pending || 0, offline_pending: x.cls.offline_pending || 0 },
      buyers: { people: buyers, unit: '人', exposed: exposedBuyers, without_exposure: buyers - exposedBuyers, viewed_detail: detailBuyers, carted: cartBuyers },
      payers: { people: x.payers.size, unit: '人', exposed: inter(x.payers, x.exposure) },
      submitters: { people: x.submitters.size, unit: '人', note: '曾送出訂單（含未付款／取消），不是購買者' },
      rates: {
        exposure_to_detail_people: rate(inter(x.detail, x.exposure), x.exposure.size),
        exposure_to_cart_people: rate(inter(x.cart, x.exposure), x.exposure.size),
        exposure_to_buyer_people: rate(exposedBuyers, x.exposure.size),
        detail_to_buyer_people: rate(detailBuyers, x.detail.size),
        cart_to_buyer_people: rate(cartBuyers, x.cart.size),
        exposure_to_payer_people: rate(inter(x.payers, x.exposure), x.exposure.size),
        paid_order_share: rate(x.cls.paid || 0, orderCount),
      },
      orders_per_buyer: buyers > 0 ? round2(orderCount / buyers) : null,
      coverage: { buyers_without_exposure: buyers - exposedBuyers, buyers_without_detail: buyers - detailBuyers, has_exposure_data: x.exposure.size > 0 },
    };
    if (base) Object.assign(out, base);
    return out;
  };
  const g = pack(G, { visitors: { people: G.visitors.size } });
  g.rates.visitor_to_buyer_people = rate(inter(G.buyers, G.visitors), G.visitors.size);
  g.buyers.without_visit = G.buyers.size - inter(G.buyers, G.visitors);
  g.rates.visitor_to_payer_people = rate(inter(G.payers, G.visitors), G.visitors.size);
  const products = {};
  P.forEach((x, pid) => { const m = pack(x); m.purchase_qty = x.qty; m.paid_qty = x.paid_qty; m.record_qty = x.record_qty; m.detail_entries = x.entries; products[pid] = m; });
  return {
    global: g, products,
    meta: {
      version: 'r54-4-c6-2-v2', identity_basis: 'canonical_visitor',
      definitions: {
        exposure: 'view_product（商品卡進入可見範圍）', detail_view: 'view_item（商品詳情成功開啟）', add_to_cart: 'add_to_cart（實際加入成功）',
        records: 'submit_order 對應的全部建立紀錄（含待付款、付款未完成、待核對、取消、退款），單位：筆',
        orders: '有效成立訂單：快閃依 popupOrderStatus 成立判定；一般 LINE／宅配依同單全部付款嘗試合併判定——已付款、現金待收、待店家確認收款（非 LINE Pay 的其他付款方式），單位：筆',
        buyers: '有效成立訂單的下單者（同一身分口徑去重），單位：人', payers: '有已付款有效訂單的下單者，單位：人',
        submitters: '曾送出訂單的人（含未付款／取消；不是購買者）',
        paid: '後端可信收款證據（付款嘗試合併判定為已付款，且未取消／未退款）', cash_pending: '有效現金訂單，尚未收款', offline_pending: '有效訂單，待店家確認收款（轉帳等）',
        awaiting_payment: 'LINE Pay 尚未付款（不算有效）', failed: '付款未完成（確定失敗／逾期，不算有效）', under_review: '付款結果待核對（不算有效）',
        cancelled: '已取消／作廢（未付款，不算有效）', refund: '已付款後取消、待退款或已退款（不算有效）',
        rate: '人數轉換率＝母群內也成為購買者（或付款者）的人數 ÷ 母群人數（同一統計範圍、同一身分口徑）；分母 0 → null；不截斷、不補造事件',
      },
    },
  };
}

module.exports = { compute, orderClass, orderOutcome };
