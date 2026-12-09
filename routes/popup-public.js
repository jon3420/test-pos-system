// routes/popup-public.js — H1.4.12 Phase 3A.1
//
// 🚐 快閃取餐 — 公開查詢 + 結帳權威驗證（獨立掛載，不依賴 requireStore）。
//
// Corrective Audit 修正核心：session/campaign 的 public_code 是全域唯一值
// （popup_sessions.public_code / popup_campaigns.public_code 各自有
// UNIQUE INDEX），因此「這個 code 屬於哪個 store」必須由 code 本身反查
// 出來，不能信任 query/body/header 傳入的 store_id——即使剛好傳對了也不
// 代表可以被信任，惡意呼叫端可以夾帶任意 store_id。
//
// 唯一的例外是「永久店家入口」（GET /popup-entry）：這個端點本身沒有任何
// code 可以反查，本來就需要顧客端明確帶著 store_id（例如店家自己的 LIFF
// 選單／固定連結），因此明確要求 query.store_id，屬性上等同於既有
// GET /shop 這種「公開瀏覽單一店家」端點，不是「用 code 定位店家」的情境。
'use strict';

const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const crypto = require('crypto');

const { getDb } = require('../utils/db');
const { normalizeTaiwanMobile } = require('../public/js/phone-utils');
const { verifyMemberSession } = require('../utils/lineMemberSession');
const pp = require('../utils/popupPickup');
const popupCheckout = require('../utils/popupCheckout');

const ppay = require('../utils/popupPayment');
const { isDurableError } = require('../utils/db');
function sendPopupError(res, err) {
  if (err instanceof ppay.PopupPaymentError) {
    return res.status(err.status).json({ success: false, error: err.code, message: err.message });
  }
  if (err instanceof pp.PopupValidationError) {
    return res.status(err.status).json({ success: false, error: err.code, message: err.message, ...(err.extra || {}) });
  }
  console.error('[popup-public] internal error:', err && err.stack ? err.stack : err);
  if (isDurableError(err)) return res.status(503).json({ success: false, error: 'STORAGE_UNAVAILABLE', message: '系統忙碌中，請稍後再試' }); // R44.2F
  return res.status(500).json({ success: false, error: 'POPUP_INTERNAL_ERROR', message: '系統發生錯誤，請稍後再試' });
}

// C5.4.2：快閃訂單對外成立判定（唯讀）。結帳回應、付款狀態查詢、我的訂單、後台共用 utils/popupOrderStatus。
const popupTime = require('../utils/popupOrderTime');
const popupStatus = require('../utils/popupOrderStatus');
function popupEstablishmentFor(db, storeId, orderId) {
  try {
    const o = db.get('SELECT * FROM orders WHERE id=? AND store_id=?', [orderId, storeId]);
    if (!o) return {};
    const st = popupStatus.forOrder(db, o);
    return { establishment: st.establishment, establishment_label: st.establishment_label, established: st.established };
  } catch (e) { return {}; }
}

function buildDisplayOrder(rows) {
  const { compareSessionsForDisplay } = require('../utils/popupRegion');
  const m = new Map();
  rows.slice().sort(compareSessionsForDisplay).forEach((r, i) => m.set(r.id, i + 1));
  return m;
}

function resolveStoreIdByPublicCode(db, table, publicCode) {
  if (typeof publicCode !== 'string' || !publicCode) return null;
  const row = db.get(`SELECT store_id FROM ${table} WHERE public_code=?`, [publicCode]);
  return row ? row.store_id : null;
}

// R54：完成頁導航座標（取自同一份場次／訂單快照）。快照欄位是 TEXT，可能是 NULL、空字串、
// 非數字或越界值；只有兩者都是有限且在合法範圍內的數字時才回傳，否則一律回傳 null（前端改用地址）。
function popupSafeCoordPair(rawLat, rawLng) {
  const num = (v) => {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (typeof v === 'string' && /^\s*-?\d{1,3}(\.\d{1,15})?\s*$/.test(v)) return Number(v);
    return null;
  };
  const lat = num(rawLat);
  const lng = num(rawLng);
  if (lat === null || lng === null || lat < -90 || lat > 90 || lng < -180 || lng > 180) return { lat: null, lng: null };
  return { lat, lng };
}

// Phase 3A.3 修正：公開 GET 端點一律用 fetchFreshStoreAuthority()（直接查
// stores/licenses，不經過 middleware/featureGate.js 的 30 秒
// featureCache）——避免「授權剛被停用，但快取還沒過期」的縫隙讓已停權
// 店家的快閃活動/場次資料仍被公開查得到。跟結帳 transaction 內用的是
// 同一個函式，不是另外發明一套判斷。
function assertStoreOrderable(db, storeId, notFoundCode, notFoundMessage) {
  const authority = popupCheckout.fetchFreshStoreAuthority(db, storeId);
  if (!authority.storeActive || !authority.licenseActive || !authority.lineOrderEnabled) {
    pp.fail(notFoundCode, notFoundMessage, 404);
  }
}

// R53：公開活動／場次清單一律 no-store，後台發布／取消後店家入口與連結立即讀到最新狀態。
router.use(['/popup-entry', '/popup-campaign', '/popup-session'], (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

router.get('/popup-entry', (req, res) => {
  try {
    const db = getDb();
    const storeId = String(req.query.store_id || '').trim();
    if (!storeId) {
      return res.status(400).json({ success: false, error: 'POPUP_VALIDATION_ERROR', message: '缺少 store_id' });
    }
    // Phase 3A.3 修正：同樣改用 fetchFreshStoreAuthority()（不經過 30 秒
    // featureCache），避免授權剛被停用時，這個列表端點因為快取還沒過期
    // 而繼續回傳已停權店家的快閃活動/場次。
    const authority = popupCheckout.fetchFreshStoreAuthority(db, storeId);
    if (!authority.storeActive || !authority.licenseActive || !authority.lineOrderEnabled || !pp.isPopupPickupEnabled(db, storeId)) {
      return res.json({ success: true, data: { enabled: false, campaigns: [] } });
    }
    const now = Date.now();
    const ORDERABLE_LIST_STATES = new Set(['scheduled', 'ordering_open', 'ordering_closed', 'pickup_active']);
    const campaigns = db.all(
      "SELECT * FROM popup_campaigns WHERE store_id=? AND status='published' ORDER BY sort_order ASC, created_at DESC",
      [storeId]
    );
    const rowsByCampaign = campaigns.map((c) => db.all(
      "SELECT * FROM popup_sessions WHERE store_id=? AND campaign_id=? AND status='published' ORDER BY pickup_date ASC, sort_order ASC",
      [storeId, c.id]
    ));
    // R51：全店穩定顯示順序（取餐開始時間由近到遠，相同時間用既有 id），前端地區
    // 分組後只依 display_order 排序；不輸出 id。
    const displayOrder = buildDisplayOrder([].concat(...rowsByCampaign));
    const data = campaigns.map((c, ci) => {
      const sessions = rowsByCampaign[ci]
        .map((s) => ({ ...popupCheckout.serializePublicSession(db, storeId, s, c.status, now), display_order: displayOrder.get(s.id) }))
        .filter((s) => ORDERABLE_LIST_STATES.has(s.effective_state));
      return { ...popupCheckout.serializePublicCampaign(c), sessions };
    }).filter((c) => c.sessions.length > 0);
    res.json({ success: true, data: { enabled: true, campaigns: data } });
  } catch (e) { sendPopupError(res, e); }
});

router.get('/popup-campaign/:publicCode', (req, res) => {
  try {
    const db = getDb();
    const code = req.params.publicCode;
    const storeId = resolveStoreIdByPublicCode(db, 'popup_campaigns', code);
    if (!storeId) return res.status(404).json({ success: false, error: 'POPUP_CAMPAIGN_NOT_FOUND', message: '找不到此快閃活動' });
    assertStoreOrderable(db, storeId, 'POPUP_CAMPAIGN_NOT_FOUND', '找不到此快閃活動');
    if (!pp.isPopupPickupEnabled(db, storeId)) {
      // Phase 3A.2 修正：故意跟「找不到此快閃活動」完全同一組 code/message，
      // 讓「活動存在但功能被關閉」與「活動根本不存在」在這一層無法被
      // response payload 區分出來。
      return res.status(404).json({ success: false, error: 'POPUP_CAMPAIGN_NOT_FOUND', message: '找不到此快閃活動' });
    }
    const campaign = popupCheckout.findPublicCampaignByCode(db, storeId, code);
    if (!campaign || campaign.status === 'draft') {
      return res.status(404).json({ success: false, error: 'POPUP_CAMPAIGN_NOT_FOUND', message: '找不到此快閃活動' });
    }
    const now = Date.now();
    const rows = db.all(
      'SELECT * FROM popup_sessions WHERE store_id=? AND campaign_id=? ORDER BY pickup_date ASC, sort_order ASC',
      [storeId, campaign.id]
    ).filter((s) => s.status !== 'draft');
    const displayOrder = buildDisplayOrder(rows); // R51
    const sessions = rows
      .map((s) => ({ ...popupCheckout.serializePublicSession(db, storeId, s, campaign.status, now), display_order: displayOrder.get(s.id) }));
    res.json({ success: true, data: { ...popupCheckout.serializePublicCampaign(campaign), sessions } });
  } catch (e) { sendPopupError(res, e); }
});

router.get('/popup-session/:publicCode', (req, res) => {
  try {
    const db = getDb();
    const code = req.params.publicCode;
    const storeId = resolveStoreIdByPublicCode(db, 'popup_sessions', code);
    if (!storeId) return res.status(404).json({ success: false, error: 'POPUP_SESSION_NOT_FOUND', message: '找不到此快閃場次' });
    assertStoreOrderable(db, storeId, 'POPUP_SESSION_NOT_FOUND', '找不到此快閃場次');
    if (!pp.isPopupPickupEnabled(db, storeId)) {
      // 同上：與「找不到此快閃場次」完全同一組 code/message，不可區分。
      return res.status(404).json({ success: false, error: 'POPUP_SESSION_NOT_FOUND', message: '找不到此快閃場次' });
    }
    if (ppay.isPopupPaymentConfigured(db, storeId)) ppay.reconcileExpiredPopupPayments(db, storeId); // R50 lazy reconcile（逾時付款釋放名額）
    const found = popupCheckout.findPublicSessionByCode(db, storeId, code);
    // Phase 3A.2 修正：session 自己不是 draft 還不夠——parent campaign 若是
    // draft，同樣視為「找不到」（不洩漏「session 存在，只是它的活動還沒
    // 發布」）。之前只檢查 session.status，漏了 campaign.status，會讓一個
    // published 的 session 掛在 draft 的 campaign 底下時仍被公開查得到。
    if (!found || found.session.status === 'draft' || found.campaign.status === 'draft') {
      return res.status(404).json({ success: false, error: 'POPUP_SESSION_NOT_FOUND', message: '找不到此快閃場次' });
    }
    const now = Date.now();
    const data = popupCheckout.serializePublicSession(db, storeId, found.session, found.campaign.status, now);
    // R54.4／MBV2-HF1-C6.2 UNIFIED_ADD_MODE：商品加購方式——讀「場次實際所屬店別」（上面依 public_code 反查的 storeId，
    // 不接受網址上的 store_id）的 line_order_add_mode；只回傳正規化後的單一值，未設定／非法 → quick_add（只讀不寫回）。
    const addModeRow = db.get("SELECT value FROM settings WHERE store_id=? AND key='line_order_add_mode'", [storeId]);
    const lineOrderAddMode = addModeRow && addModeRow.value === 'detail_first' ? 'detail_first' : 'quick_add';
    res.json({ success: true, data: { ...data, line_order_add_mode: lineOrderAddMode, campaign: popupCheckout.serializePublicCampaign(found.campaign) } });
  } catch (e) { sendPopupError(res, e); }
});

// R54：完成頁「繼續點餐」的安全導向。只接受場次公開代碼；依序判斷：
//   1. 原場次仍可公開存取且可下單 → session
//   2. 原活動仍為 published 且有其他可下單場次 → campaign
//   3. 其餘 → 店家快閃入口（available=false 時前端顯示安全提示，仍可回到店家入口）
// 只回傳入口種類與公開代碼／店家公開入口代碼；不回傳內部 UUID、訂單、電話或 token。唯讀、no-store。
// R54.4：?to=store 只回傳店家入口（場次頁「選擇其他場次」使用）。
router.get('/popup-continue', (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const db = getDb();
    const code = typeof req.query.session === 'string' ? req.query.session.trim() : '';
    if (!code || code.length > 200) return res.status(400).json({ success: false, error: 'POPUP_VALIDATION_ERROR', message: '缺少快閃場次代碼' });
    const storeId = resolveStoreIdByPublicCode(db, 'popup_sessions', code);
    if (!storeId) return res.json({ success: true, data: { target: 'none' } });
    const authority = popupCheckout.fetchFreshStoreAuthority(db, storeId);
    const storeOk = !!(authority.storeActive && authority.licenseActive && authority.lineOrderEnabled && pp.isPopupPickupEnabled(db, storeId));
    if (!storeOk) return res.json({ success: true, data: { target: 'none' } });
    const now = Date.now();
    const found = popupCheckout.findPublicSessionByCode(db, storeId, code);
    // R54.4：場次頁「📅 選擇其他場次」：只要店家入口（同一店家所有公開場次），沿用既有
    // 店家入口 /popup-entry 與場次選擇畫面。只在場次本身公開可見時回傳店家公開入口代碼。
    if (req.query.to === 'store') {
      if (!found || found.session.status === 'draft' || found.campaign.status === 'draft') return res.json({ success: true, data: { target: 'none' } });
      return res.json({ success: true, data: { target: 'store', store_id: storeId } });
    }
    if (found && found.session.status !== 'draft' && found.campaign.status !== 'draft') {
      const own = popupCheckout.serializePublicSession(db, storeId, found.session, found.campaign.status, now);
      if (own.can_order === true) return res.json({ success: true, data: { target: 'session', session_code: found.session.public_code } });
      if (found.campaign.status === 'published') {
        const rows = db.all('SELECT * FROM popup_sessions WHERE store_id=? AND campaign_id=?', [storeId, found.campaign.id]).filter((s) => s.status !== 'draft');
        const anyOpen = rows.some((s) => popupCheckout.serializePublicSession(db, storeId, s, found.campaign.status, now).can_order === true);
        if (anyOpen) return res.json({ success: true, data: { target: 'campaign', campaign_code: found.campaign.public_code } });
      }
    }
    const campaigns = db.all("SELECT * FROM popup_campaigns WHERE store_id=? AND status='published'", [storeId]);
    const storeHasOpen = campaigns.some((c) => db.all("SELECT * FROM popup_sessions WHERE store_id=? AND campaign_id=? AND status='published'", [storeId, c.id])
      .some((s) => popupCheckout.serializePublicSession(db, storeId, s, c.status, now).can_order === true));
    return res.json({ success: true, data: { target: 'store', store_id: storeId, available: storeHasOpen } });
  } catch (e) { sendPopupError(res, e); }
});

// R52：快閃商品圖片（後台上傳、以 data:image 存於 products.image 的圖片）。
// - 只提供「目前公開場次內、目前公開商品清單計算出來的同一個網址」——網址內含內容雜湊，
//   與 GET /popup-session 回傳的 image_url 完全相同才會回應，其餘一律 404。
// - 公開可見規則與 GET /popup-session 相同（店家授權、快閃開關、場次／活動非 draft）。
// - 只解碼本系統 DB 內的資料，不抓取任何遠端網址；Content-Type 依實際 magic bytes。
const POPUP_MEDIA_FILE_RE = /^(\d{1,12})-([a-f0-9]{24})\.(png|jpg|webp|gif)$/;
router.get('/popup-media/:publicCode/:file', (req, res) => {
  const notFound = () => res.status(404).type('text/plain').set('Cache-Control', 'no-store').send('not found');
  try {
    const db = getDb();
    const code = String(req.params.publicCode || '');
    const m = POPUP_MEDIA_FILE_RE.exec(String(req.params.file || ''));
    if (!m || !/^[A-Za-z0-9_-]{8,64}$/.test(code)) return notFound();
    const storeId = resolveStoreIdByPublicCode(db, 'popup_sessions', code);
    if (!storeId) return notFound();
    const authority = popupCheckout.fetchFreshStoreAuthority(db, storeId);
    if (!authority.storeActive || !authority.licenseActive || !authority.lineOrderEnabled || !pp.isPopupPickupEnabled(db, storeId)) return notFound();
    const found = popupCheckout.findPublicSessionByCode(db, storeId, code);
    if (!found || found.session.status === 'draft' || found.campaign.status === 'draft') return notFound();
    const productId = Number(m[1]);
    const visible = popupCheckout.serializePublicSessionProducts(db, storeId, found.session).find((p) => p.product_id === productId);
    const expected = `/api/line-orders/popup-media/${code}/${m[0]}`;
    if (!visible || visible.image_url !== expected) return notFound();
    const row = db.get('SELECT id, image, line_image_url FROM products WHERE id=? AND store_id=?', [productId, storeId]);
    const pick = row ? popupCheckout.resolvePopupProductImage(row, code) : null;
    if (!pick || pick.url !== expected) return notFound();
    const img = popupCheckout.popupDecodeStoredDataImage(row[pick.field]);
    if (!img) return notFound();
    res.set({
      'Content-Type': img.mime,
      'Content-Length': String(img.buf.length),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=86400, immutable',
      'Content-Security-Policy': "default-src 'none'",
      'Cross-Origin-Resource-Policy': 'same-origin',
      ETag: `"${img.hash}"`,
    });
    if (req.get('If-None-Match') === `"${img.hash}"`) return res.status(304).end();
    return res.status(200).end(img.buf);
  } catch (e) {
    console.error('[popup-media] error:', e && e.message ? e.message : 'unknown');
    return notFound();
  }
});

router.post('/popup-checkout', (req, res) => {
  try {
    const db = getDb();
    const body = req.body || {};

    if (!pp.isNonEmptyString(body.customer_name, 100)) {
      pp.fail('POPUP_VALIDATION_ERROR', 'customer_name 必填，且長度需在 1~100 字之間');
    }
    const phoneCheck = normalizeTaiwanMobile(body.customer_phone || '');
    if (!phoneCheck.valid) pp.fail('POPUP_VALIDATION_ERROR', '請輸入正確的台灣手機號碼（09 開頭，共 10 碼）');
    const phone = phoneCheck.local;

    const primaryCode = body.popup_session_public_code;
    const aliasCode = body.session_public_code;
    if (primaryCode !== undefined && aliasCode !== undefined && primaryCode !== aliasCode) {
      pp.fail('POPUP_VALIDATION_ERROR', 'popup_session_public_code 與 session_public_code 同時存在但不同，請只使用其中一個欄位');
    }
    const sessionPublicCode = primaryCode !== undefined ? primaryCode : aliasCode;
    if (!pp.isNonEmptyString(sessionPublicCode, 200)) {
      pp.fail('POPUP_VALIDATION_ERROR', '缺少快閃場次代碼');
    }

    // Phase 3A.3 修正：BEGIN 之前只允許「驗證基本 request 型別」與「依
    // 全域唯一 public_code 初步取得 store_id」這兩件事——不得再用
    // getStoreLicense() 的 30 秒快取（或任何其他管道）做任何可以提前拒絕
    // checkout 的權威判斷（stores.active／licenses.active／
    // features.line_order／popup_pickup_enabled／session 狀態全部一律
    // 留給交易內的 validatePopupCheckoutAuthority() 用 fresh 查詢決定）。
    // 這裡的 storeId 只是「定位」用途：找不到 code 本身對應的 store_id
    // 時，直接回覆跟「場次不存在」相同的 404，因為這種情況下連要開哪個
    // store 的交易都無法決定，根本還沒有交易可以開。
    const storeId = resolveStoreIdByPublicCode(db, 'popup_sessions', sessionPublicCode);
    if (!storeId) pp.fail('POPUP_SESSION_NOT_FOUND', '找不到此快閃場次', 404);

    // R50：快閃付款設定（已儲存時才啟用；未設定＝legacy，下方流程與 R49 相同）。
    const popupPayConfigured = ppay.isPopupPaymentConfigured(db, storeId);
    let idemKey = null;
    if (popupPayConfigured) {
      ppay.reconcileExpiredPopupPayments(db, storeId);
      const rawKey = req.get('Idempotency-Key');
      if (typeof rawKey === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(rawKey)) {
        idemKey = rawKey;
        ppay.ensurePopupPaymentSchema(db);
        const prev = db.get('SELECT order_id FROM popup_checkout_requests WHERE store_id=? AND idem_key=?', [storeId, idemKey]);
        if (prev) {
          const o = db.get('SELECT * FROM orders WHERE id=? AND store_id=?', [prev.order_id, storeId]);
          if (o) {
            const its = (() => { try { return JSON.parse(o.items || '[]'); } catch (e) { return []; } })();
            return res.status(200).json({ success: true, data: {
              id: o.id, order_number: o.order_number, pickup_type: 'popup', idempotent_replay: true,
              popup_session_public_code: o.popup_session_public_code_snapshot, popup_campaign_name: o.popup_campaign_name_snapshot,
              popup_session_name: o.popup_session_name_snapshot, pickup_date: o.popup_pickup_date_snapshot,
              pickup_start_time: o.popup_pickup_start_time_snapshot, pickup_end_time: o.popup_pickup_end_time_snapshot,
              place_name: o.pickup_place_name_snapshot, address: o.pickup_address_snapshot, address_note: o.pickup_address_note_snapshot,
              ...popupSafeCoordPair(o.pickup_lat_snapshot, o.pickup_lng_snapshot),
              items: its, subtotal: o.subtotal, total: o.total, total_qty: its.reduce((n, it) => n + (Number(it.qty) || 0), 0),
              customer_name: o.customer_name, customer_phone: o.customer_phone, note: o.note || '',
              payment_method: o.payment_method, payment_status: o.payment_status,
              ...popupEstablishmentFor(db, storeId, o.id),
            } });
          }
        }
      }
    }

    const orderId = uuidv4();
    // R53：訂單時間一律使用台北時間（與一般 LINE 訂單 twNow() 相同），讓「今日／最近 3 天」
    // 查詢的日期切點不受伺服器時區影響。
    // C5.4.2：改由 utils/popupOrderTime 集中產生（固定 UTC+8，與 SQL 端更新時間同一來源；結果與 R53 相同）。
    const nowMs = Date.now();
    const tp = popupTime.taipeiParts(nowMs);
    const pad = (v, l = 2) => String(v).padStart(l, '0');
    const nowStr = popupTime.taipeiString(nowMs);
    const orderNo = `POPUP-${tp.y}${pad(tp.mo)}${pad(tp.d)}-${pad(tp.h)}${pad(tp.mi)}${pad(tp.s)}-${orderId.slice(0, 6)}`;
    const knownLineUserId = body.member_session ? verifyMemberSession(body.member_session, storeId) : null;

    let session, campaign, items, subtotal, paymentMethodCode, payAttempt = null, payTimeout = null;

    // R44.2F：durable transaction（COMMIT 後 disk 寫入失敗 → memory／disk 都回到 before-state，回 503）
    db.runDurableTransaction(() => {
      const authResult = popupCheckout.validatePopupCheckoutAuthority(db, {
        storeId,
        sessionPublicCode,
        items: body.items,
        paymentMethodCode: body.payment_method,
        now: Date.now(),
        ...(popupPayConfigured ? { paymentResolver: ppay.makeCheckoutPaymentResolver(db, storeId) } : {}),
      });
      session = authResult.session;
      campaign = authResult.campaign;
      items = authResult.items;
      subtotal = authResult.subtotal;
      paymentMethodCode = authResult.paymentMethodCode;

      const itemsJson = JSON.stringify(items);
      const pickupTimeVal = `${session.pickup_date} ${session.pickup_start_time}`;
      const paymentCategory = paymentMethodCode === 'cash' ? 'cash' : 'non_cash';

      db._db.run(
        `INSERT INTO orders (
          id, uuid, order_number, store_id, order_mode, order_status, kitchen_status,
          customer_name, customer_phone, customer_line_id,
          pickup_time, items, payment_method, payment_category, payment_status,
          subtotal, discount_type, discount_amount, original_total, coupon_code, total,
          note, sync_status, device_id, source, created_at, updated_at, line_user_id,
          pickup_type, popup_campaign_id, popup_session_id,
          popup_campaign_name_snapshot, popup_session_name_snapshot, popup_session_public_code_snapshot,
          popup_pickup_date_snapshot, popup_pickup_start_time_snapshot, popup_pickup_end_time_snapshot,
          pickup_store_name_snapshot, pickup_place_name_snapshot, pickup_place_id_snapshot,
          pickup_address_snapshot, pickup_address_note_snapshot,
          pickup_lat_snapshot, pickup_lng_snapshot
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          orderId, orderId, orderNo, storeId, 'takeout', 'pending', 'pending',
          body.customer_name.trim(), phone, body.customer_line_id || '',
          pickupTimeVal, itemsJson, paymentMethodCode, paymentCategory, 'pending',
          subtotal, 'none', 0, subtotal, '', subtotal,
          body.note || '', 'synced', 'LINE', 'line', nowStr, nowStr, knownLineUserId || '',
          'popup', session.campaign_id, session.id,
          campaign.name, session.name, session.public_code,
          session.pickup_date, session.pickup_start_time, session.pickup_end_time,
          '', session.place_name, session.place_id,
          session.address, session.address_note,
          session.lat, session.lng,
        ]
      );
      // R53：現金等直接 committed；線上付款（同交易建立 pending attempt）為 reserved。
      const willCreateAttempt = popupPayConfigured && ppay.ONLINE_CODES.has(paymentMethodCode);
      popupCheckout.allocatePopupOrderItemsInTransaction(db, storeId, session, orderId, items, willCreateAttempt ? 'reserved' : 'committed');
      // R50：線上付款 → 同一交易內建立唯一 pending 付款 attempt（名額已於上方保留，逾時由
      // lazy reconcile 釋放）；冪等鍵與訂單同交易寫入（UNIQUE(store_id, idem_key)）。
      if (popupPayConfigured && ppay.ONLINE_CODES.has(paymentMethodCode)) {
        payTimeout = ppay.loadPopupPaymentSettings(db, storeId).timeout_minutes;
        payAttempt = ppay.createAttemptInTransaction(db, { storeId, orderId, sessionId: session.id, provider: paymentMethodCode, amount: subtotal, timeoutMinutes: payTimeout });
      }
      if (popupPayConfigured && idemKey) {
        ppay.ensurePopupPaymentSchema(db);
        db._db.run('INSERT INTO popup_checkout_requests (store_id, idem_key, order_id) VALUES (?,?,?)', [storeId, idemKey, orderId]);
      }
      // C5.4.2：標記建立／更新時間來源（台北）。只寫來源標記，不改時間值。
      popupTime.markNewOrderInTransaction(db, orderId, storeId);
    });
    // C5.4.2：後端統一成立判定（唯讀；與付款狀態查詢、我的訂單、後台相同）
    const est = popupEstablishmentFor(db, storeId, orderId);

    res.status(201).json({
      success: true,
      data: {
        id: orderId,
        order_number: orderNo,
        pickup_type: 'popup',
        popup_session_public_code: session.public_code,
        popup_campaign_name: campaign.name,
        popup_session_name: session.name,
        pickup_date: session.pickup_date,
        pickup_start_time: session.pickup_start_time,
        pickup_end_time: session.pickup_end_time,
        place_name: session.place_name,
        address: session.address,
        address_note: session.address_note,
        ...popupSafeCoordPair(session.lat, session.lng), // R54：與寫入訂單快照的值相同
        items,
        subtotal,
        total: subtotal,
        // R49：完成頁所需的 server-authoritative 顧客／付款／件數資料（只回傳
        // 本次請求者自己剛送出、且已被後端正規化的值；不含任何內部 ID）。
        total_qty: items.reduce((n, it) => n + it.qty, 0),
        customer_name: body.customer_name.trim(),
        customer_phone: phone,
        note: typeof body.note === 'string' ? body.note : '',
        payment_method: paymentMethodCode,
        payment_status: 'pending',
        ...est,
        ...(popupPayConfigured ? { payment: payAttempt
          ? { required: true, method: paymentMethodCode, token: payAttempt.token, ref: payAttempt.attemptId, expires_at: new Date(payAttempt.expiresAt).toISOString(), timeout_minutes: payTimeout, state: 'pending_payment', state_label: ppay.stateLabel('pending_payment') }
          : { required: false, method: paymentMethodCode, state: paymentMethodCode === 'cash' ? 'pay_at_pickup' : 'pending_confirmation', state_label: ppay.stateLabel(paymentMethodCode === 'cash' ? 'pay_at_pickup' : 'pending_confirmation') } } : {}),
      },
    });
  } catch (e) { sendPopupError(res, e); }
});

// ══════════════════════════════════════════════════════════════════════
// R50：快閃線上付款（沿用既有 LINE Pay adapter；token 為付款憑證，只存 SHA-256）
// ══════════════════════════════════════════════════════════════════════
function popupPaymentSummary(db, attempt) {
  const order = db.get('SELECT * FROM orders WHERE id=? AND store_id=?', [attempt.order_id, attempt.store_id]);
  const fresh = db.get('SELECT * FROM popup_payment_attempts WHERE attempt_id=?', [attempt.attempt_id]);
  // C5.4.2 補修：對外付款狀態與操作許可依「整張訂單的全部付款紀錄」（與成立判定一致）；
  //   本筆付款嘗試自身的結果另以 attempt_state 提供（僅供診斷，不作為操作許可依據，畫面不顯示）。
  const attemptState = ppay.derivePopupPaymentState(order, fresh);
  const block = order ? ppay.orderPaymentBlock(db._db, attempt.store_id, attempt.order_id) : null;
  const state = ppay.orderLevelState(attemptState, block);
  const s = ppay.loadPopupPaymentSettings(db, attempt.store_id);
  const items = (() => { try { return JSON.parse((order && order.items) || '[]'); } catch (e) { return []; } })();
  return {
    order_number: order ? order.order_number : null, ref: fresh.attempt_id, method: order ? order.payment_method : null,
    state, state_label: ppay.stateLabel(state), amount: fresh.amount, currency: fresh.currency,
    attempt_state: attemptState, attempt_state_label: '此筆付款嘗試：' + ppay.stateLabel(attemptState),
    expires_at: new Date(Number(fresh.expires_at)).toISOString(),
    can_pay: !block && fresh.status === 'pending' && (!fresh.confirm_state || fresh.confirm_state === 'never') && Number(fresh.expires_at) > Date.now() && !!order && order.order_status !== 'cancelled',
    can_switch_to_cash: !block && !!(s && s.allow_fallback_cash && s.methods.cash && s.methods.cash.enabled) && fresh.status === 'failed' && !!String(fresh.failure_basis || '') && !!order && order.order_status !== 'cancelled' && order.payment_status === 'pending',
    // R54.4／MBV2-HF1-C6.2：確定未付款且訂單仍保留名額 → 可關閉舊單後重新訂購（不新增線上再付款）
    can_abandon_reorder: !block && fresh.status === 'failed' && !!String(fresh.failure_basis || '') && !!order && order.order_status !== 'cancelled' && order.payment_status === 'pending',
    under_review: state === 'payment_under_review', // C5.4（C5.4.2：含處理階段不明的 pending）
    order_status: order ? order.order_status : null,
    // C5.4.2：訂單成立判定（後端統一；付款狀態只代表本次付款）
    ...(order ? (() => { const st = popupStatus.forOrder(db, order); return { establishment: st.establishment, establishment_label: st.establishment_label, established: st.established }; })() : {}),
    order: order ? {
      popup_session_public_code: order.popup_session_public_code_snapshot, popup_campaign_name: order.popup_campaign_name_snapshot,
      popup_session_name: order.popup_session_name_snapshot, pickup_date: order.popup_pickup_date_snapshot,
      pickup_start_time: order.popup_pickup_start_time_snapshot, pickup_end_time: order.popup_pickup_end_time_snapshot,
      place_name: order.pickup_place_name_snapshot, address: order.pickup_address_snapshot, address_note: order.pickup_address_note_snapshot,
      ...popupSafeCoordPair(order.pickup_lat_snapshot, order.pickup_lng_snapshot),
      items, total: order.total, customer_name: order.customer_name, note: order.note || '',
    } : null,
  };
}
// R51：不直接信任 Host header——canonical PUBLIC_BASE_URL／APP_BASE_URL 優先；沒有設定時
// 只有測試模式可用格式嚴格驗證過的 request host（見 utils/popupPayment.resolvePaymentReturnBase）。
function popupBaseUrl(req, mode) {
  return ppay.resolvePaymentReturnBase(req, mode);
}
function popupReturnUrl(req, db, attempt, result) {
  const order = db.get('SELECT popup_session_public_code_snapshot AS c FROM orders WHERE id=? AND store_id=?', [attempt.order_id, attempt.store_id]);
  const code = order && order.c ? order.c : '';
  return `/popup-order?session=${encodeURIComponent(code)}&popup_pay_ref=${encodeURIComponent(attempt.attempt_id)}&popup_pay_result=${encodeURIComponent(result)}`;
}

router.get('/popup-payment/status', (req, res) => {
  try {
    const db = getDb();
    const attempt = ppay.findAttemptByToken(db, String(req.query.token || ''));
    if (!attempt) return res.status(404).json({ success: false, error: 'POPUP_PAYMENT_NOT_FOUND', message: '找不到此付款' });
    ppay.reconcileExpiredPopupPayments(db, attempt.store_id);
    res.json({ success: true, data: popupPaymentSummary(db, attempt) });
  } catch (e) { sendPopupError(res, e); }
});

router.post('/popup-payment/linepay-request', async (req, res) => {
  try {
    const db = getDb();
    const attempt = ppay.findAttemptByToken(db, String((req.body || {}).token || ''));
    if (!attempt) return res.status(404).json({ success: false, error: 'POPUP_PAYMENT_NOT_FOUND', message: '找不到此付款' });
    ppay.reconcileExpiredPopupPayments(db, attempt.store_id);
    const fresh = ppay.findAttemptById(db, attempt.attempt_id);
    const order = db.get('SELECT * FROM orders WHERE id=? AND store_id=?', [fresh.order_id, fresh.store_id]);
    if (fresh.provider !== 'linepay') return res.status(409).json({ success: false, error: 'POPUP_PAYMENT_METHOD_NOT_READY', message: '此付款方式尚未開放線上付款' });
    // C5.4：付款結果不明（已送出或可能已送出 Confirm）→ 不建立新的付款（避免重複付款）
    if (fresh.status === 'review' || fresh.status === 'confirm_pending' || (fresh.status === 'pending' && fresh.confirm_state && fresh.confirm_state !== 'never')) {
      return res.status(409).json({ success: false, error: 'PAYMENT_UNDER_REVIEW', message: '付款結果確認中，請勿重複付款', data: popupPaymentSummary(db, fresh) });
    }
    if (fresh.status !== 'pending' || !order || order.order_status === 'cancelled' || Number(fresh.expires_at) <= Date.now()) {
      return res.status(409).json({ success: false, error: 'POPUP_PAYMENT_NOT_PAYABLE', message: '此付款已結束或逾時', data: popupPaymentSummary(db, fresh) });
    }
    // C5.4.2 補修：同單其他付款紀錄已付款／待退款／結果不明 → 不建立另一筆線上付款（不呼叫 LINE Pay Request）
    const block = ppay.orderPaymentBlock(db._db, fresh.store_id, fresh.order_id);
    if (block) {
      const be = ppay.orderBlockError(block);
      return res.status(409).json({ success: false, error: block.code === 'under_review' ? 'PAYMENT_UNDER_REVIEW' : be.code, message: be.message, data: popupPaymentSummary(db, fresh) });
    }
    if (!ppay.providerReadiness(db, fresh.store_id, 'linepay').ready) return res.status(409).json({ success: false, error: 'POPUP_PAYMENT_METHOD_NOT_READY', message: 'LINE Pay 目前無法使用' });
    const readiness = ppay.providerReadiness(db, fresh.store_id, 'linepay');
    const base = popupBaseUrl(req, readiness.mode);
    if (!base) return res.status(409).json({ success: false, error: 'POPUP_PAYMENT_METHOD_NOT_READY', message: 'LINE Pay 目前無法使用' });
    const sig = ppay.issueCallbackNonce(db, fresh.attempt_id); // R51：一次性 nonce（只存 hash），不依賴 JWT_SECRET
    if (!sig) return res.status(409).json({ success: false, error: 'POPUP_PAYMENT_NOT_PAYABLE', message: '此付款已結束或逾時' });
    const q = `ref=${encodeURIComponent(fresh.attempt_id)}&cb=${sig}`;
    const { requestLinePayPayment } = require('../utils/linePayService');
    const r = await requestLinePayPayment({ db, storeId: fresh.store_id, order: { ...order, total: fresh.amount },
      redirectUrl: `${base}/api/line-orders/popup-payment/linepay-confirm?${q}`, cancelUrl: `${base}/api/line-orders/popup-payment/linepay-cancel?${q}` });
    if (!r.success) return res.status(502).json({ success: false, error: 'POPUP_PAYMENT_PROVIDER_ERROR', message: 'LINE Pay 暫時無法建立付款，請稍後再試' });
    // 交易識別以原始回應文字擷取的字串保存（linePayService／orderIdentity.extractTransactionId，19 位不經 Number）
    db.runDurableTransaction(() => {
      db._db.run("UPDATE popup_payment_attempts SET transaction_id=?, updated_at=datetime('now','localtime') WHERE attempt_id=? AND status='pending' AND confirm_state='never' AND COALESCE(confirm_calls,0)=0", [String(r.transaction_id || ''), fresh.attempt_id]);
    });
    res.json({ success: true, data: { payment_url: r.payment_url, ref: fresh.attempt_id } });
  } catch (e) { sendPopupError(res, e); }
});

router.get('/popup-payment/linepay-confirm', async (req, res) => {
  const db = getDb();
  const attempt = ppay.findAttemptById(db, String(req.query.ref || ''));
  if (!attempt) return res.status(404).type('text/plain').send('payment not found');
  try {
    const order = db.get('SELECT * FROM orders WHERE id=? AND store_id=?', [attempt.order_id, attempt.store_id]);
    if (!order || !ppay.verifyAttemptCallback(attempt, order.order_number, String(req.query.cb || ''))) {
      return res.status(400).type('text/plain').send('invalid callback signature');
    }
    // R54.4／MBV2-HF1-C5.4：交易識別字串精確比對、Confirm 前 durable 保存處理階段、結果不明只做唯讀核對、
    // 完整驗證成功回應、履約逾時與付款結果分開（見 utils/popupPaymentRecovery.js）
    const out = await require('../utils/popupPaymentRecovery').handleConfirmCallback(db, attempt.attempt_id, req.query || {});
    if (out.result === 'pending') console.warn(`[popup-payment/confirm] payment under review store=${attempt.store_id} reason=${out.reason || ''}`);
    return res.redirect(popupReturnUrl(req, db, attempt, out.result || 'error'));
  } catch (e) {
    console.error('[popup-payment/confirm] error:', e && e.message ? e.message : 'unknown');
    return res.redirect(popupReturnUrl(req, db, attempt, 'error'));
  }
});

router.get('/popup-payment/linepay-cancel', (req, res) => {
  const db = getDb();
  const attempt = ppay.findAttemptById(db, String(req.query.ref || ''));
  if (!attempt) return res.status(404).type('text/plain').send('payment not found');
  try {
    const order = db.get('SELECT order_number FROM orders WHERE id=? AND store_id=?', [attempt.order_id, attempt.store_id]);
    if (!order || !ppay.verifyAttemptCallback(attempt, order.order_number, String(req.query.cb || ''))) {
      return res.status(400).type('text/plain').send('invalid callback signature');
    }
    // C5.4：只有從未送出 Confirm 的付款可判定「顧客取消、未完成」；結果不明者維持確認中
    const out = require('../utils/popupPaymentRecovery').handleCancelCallback(db, attempt.attempt_id);
    return res.redirect(popupReturnUrl(req, db, attempt, out.result === 'pending' ? 'pending' : 'cancelled'));
  } catch (e) { return res.redirect(popupReturnUrl(req, db, attempt, 'error')); }
});

router.post('/popup-payment/switch-to-cash', (req, res) => {
  try {
    const db = getDb();
    const attempt = ppay.findAttemptByToken(db, String((req.body || {}).token || ''));
    if (!attempt) return res.status(404).json({ success: false, error: 'POPUP_PAYMENT_NOT_FOUND', message: '找不到此付款' });
    ppay.reconcileExpiredPopupPayments(db, attempt.store_id);
    try {
      ppay.switchFailedAttemptToCash(db, ppay.findAttemptById(db, attempt.attempt_id));
    } catch (e) {
      // C5.4.2 補修：被拒絕時一併回傳目前的整單付款狀態，讓畫面以伺服器結果更新（不沿用舊畫面的改現金按鈕）
      if (e instanceof ppay.PopupPaymentError) return res.status(e.status).json({ success: false, error: e.code, message: e.message, data: popupPaymentSummary(db, attempt) });
      throw e;
    }
    res.json({ success: true, data: popupPaymentSummary(db, attempt) });
  } catch (e) { sendPopupError(res, e); }
});

// R54.4／MBV2-HF1-C6.2：付款確定失敗後關閉舊單（之後由顧客以「繼續點餐」建立全新訂單）
router.post('/popup-payment/abandon', (req, res) => {
  try {
    const db = getDb();
    const attempt = ppay.findAttemptByToken(db, String((req.body || {}).token || ''));
    if (!attempt) return res.status(404).json({ success: false, error: 'POPUP_PAYMENT_NOT_FOUND', message: '找不到此付款' });
    ppay.reconcileExpiredPopupPayments(db, attempt.store_id);
    let out;
    try {
      out = ppay.abandonFailedAttempt(db, ppay.findAttemptById(db, attempt.attempt_id));
    } catch (e) {
      if (e instanceof ppay.PopupPaymentError) return res.status(e.status).json({ success: false, error: e.code, message: e.message, data: popupPaymentSummary(db, attempt) });
      throw e;
    }
    res.json({ success: true, data: { ...popupPaymentSummary(db, attempt), released: out.released } });
  } catch (e) { sendPopupError(res, e); }
});

// ══════════════════════════════════════════════════════════════════════
// R53：快閃訂單查詢／我的訂單／詳情／再購（只限 pickup_type='popup'；store 隔離；
// 所有 PII 只走 POST body；成功後以 opaque token（只存 SHA-256、30 分鐘）取用）。
// ══════════════════════════════════════════════════════════════════════
const plookup = require('../utils/popupOrderLookup');
const { createRateLimiter } = require('../utils/rateLimiter');
const lookupIpLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 10 });
const lookupTokenLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 120 });
// 依「店家＋查詢鍵（電話雜湊）」限制失敗次數，避免換 IP 暴力猜測同一支電話／後三碼。
const lookupFailLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 5 });
function lookupError(res, status, error, message) {
  return res.status(status).json({ success: false, error, message });
}
function lookupNotFound(res) { return lookupError(res, 404, 'POPUP_LOOKUP_NOT_FOUND', plookup.GENERIC_NOT_FOUND); }
function popupLookupLog(storeId, mode, outcome) {
  // 稽核紀錄：只記錄店家、查詢模式與結果，不記錄電話、姓名、訂單編號或完整表單。
  console.info(`[popup-lookup] store=${String(storeId || '-').slice(0, 40)} mode=${mode || '-'} outcome=${outcome}`);
}
function resolveLookupStore(db, body) {
  const sessionCode = typeof body.session_code === 'string' ? body.session_code : '';
  const campaignCode = typeof body.campaign_code === 'string' ? body.campaign_code : '';
  const sid = typeof body.store_id === 'string' ? body.store_id.trim() : '';
  let storeId = null;
  if (sessionCode) storeId = resolveStoreIdByPublicCode(db, 'popup_sessions', sessionCode);
  else if (campaignCode) storeId = resolveStoreIdByPublicCode(db, 'popup_campaigns', campaignCode);
  else if (sid && sid.length <= 64) storeId = sid;
  if (!storeId) return null;
  const authority = popupCheckout.fetchFreshStoreAuthority(db, storeId);
  if (!authority.storeActive || !authority.licenseActive || !authority.lineOrderEnabled || !pp.isPopupPickupEnabled(db, storeId)) return null;
  return storeId;
}
function noStore(res) { res.set('Cache-Control', 'no-store'); }

router.post('/popup-orders/lookup', (req, res) => {
  noStore(res);
  try {
    const db = getDb();
    if (!lookupIpLimiter.check(req)) return lookupError(res, 429, 'POPUP_LOOKUP_RATE_LIMITED', '查詢次數過多，請稍後再試');
    const body = req.body || {};
    const built = plookup.buildScope(body);
    if (!built.ok) return lookupError(res, 400, 'POPUP_LOOKUP_VALIDATION', built.message);
    const storeId = resolveLookupStore(db, body);
    const failKey = { ip: 'k:' + crypto.createHash('sha256').update(`${storeId || '-'}|${plookup.cleanPhone(body.phone)}`).digest('hex') };
    if (!storeId) { popupLookupLog(null, built.scope.mode, 'store_unavailable'); return lookupNotFound(res); }
    // 失敗次數上限：先檢查「是否已被鎖」（只讀），失敗時才累加。
    const failBucket = lookupFailLimiter._bucket.get(failKey.ip);
    if (failBucket && Date.now() - failBucket.windowStart <= lookupFailLimiter._windowMs && failBucket.count >= lookupFailLimiter._max) {
      popupLookupLog(storeId, built.scope.mode, 'locked');
      return lookupError(res, 429, 'POPUP_LOOKUP_RATE_LIMITED', '查詢次數過多，請稍後再試');
    }
    const total = plookup.countScope(db, storeId, built.scope);
    if (total <= 0) {
      lookupFailLimiter.check(failKey);
      popupLookupLog(storeId, built.scope.mode, 'not_found');
      return lookupNotFound(res);
    }
    const tok = plookup.issueToken(db, storeId, built.scope);
    const orders = plookup.listScope(db, storeId, built.scope, 1).map((o) => plookup.summaryView(db, o));
    popupLookupLog(storeId, built.scope.mode, 'ok');
    res.json({ success: true, data: { token: tok.token, expires_at: tok.expires_at, mode: built.scope.mode, total,
      page: 1, page_size: plookup.PAGE_SIZE, has_more: total > orders.length, orders } });
  } catch (e) { sendPopupError(res, e); }
});

function withLookupToken(handler) {
  return (req, res) => {
    noStore(res);
    try {
      const db = getDb();
      if (!lookupTokenLimiter.check(req)) return lookupError(res, 429, 'POPUP_LOOKUP_RATE_LIMITED', '操作次數過多，請稍後再試');
      const t = plookup.resolveToken(db, (req.body || {}).token);
      if (!t.ok) {
        return t.error === 'EXPIRED'
          ? lookupError(res, 401, 'POPUP_LOOKUP_EXPIRED', '查詢已逾時，請重新查詢')
          : lookupError(res, 401, 'POPUP_LOOKUP_INVALID', '查詢已失效，請重新查詢');
      }
      return handler(req, res, db, t.storeId, t.scope);
    } catch (e) { sendPopupError(res, e); }
  };
}

router.post('/popup-orders/list', withLookupToken((req, res, db, storeId, scope) => {
  const page = Number((req.body || {}).page) || 1;
  const total = plookup.countScope(db, storeId, scope);
  const orders = plookup.listScope(db, storeId, scope, page).map((o) => plookup.summaryView(db, o));
  res.json({ success: true, data: { mode: scope.mode, total, page, page_size: plookup.PAGE_SIZE,
    has_more: page * plookup.PAGE_SIZE < total, orders } });
}));

router.post('/popup-orders/detail', withLookupToken((req, res, db, storeId, scope) => {
  const o = plookup.findOrderInScope(db, storeId, scope, (req.body || {}).order_number);
  if (!o) return lookupNotFound(res);
  res.json({ success: true, data: plookup.detailView(db, o) });
}));

router.post('/popup-orders/logout', (req, res) => {
  noStore(res);
  try { plookup.revokeToken(getDb(), (req.body || {}).token); res.json({ success: true }); } catch (e) { sendPopupError(res, e); }
});

// 再購：不重開舊場次；只帶入目前開放預訂場次中仍可販售、仍有數量的商品，使用目前售價
// 與限購；不建立訂單、付款或任何保留量（下單時才由結帳交易權威檢查）。
function orderableSessionsForStore(db, storeId, now) {
  const rows = db.all(
    `SELECT s.*, c.status AS campaign_status, c.name AS campaign_name FROM popup_sessions s
     JOIN popup_campaigns c ON c.id=s.campaign_id AND c.store_id=s.store_id
     WHERE s.store_id=? AND s.status='published' AND c.status='published'`, [storeId]);
  return rows.map((r) => ({ row: r, pub: popupCheckout.serializePublicSession(db, storeId, r, r.campaign_status, now) }))
    .filter((x) => x.pub.can_order === true && !(x.pub.max_orders != null && x.pub.order_count != null && x.pub.order_count >= x.pub.max_orders))
    .sort((a, b) => String(a.row.pickup_date + a.row.pickup_start_time).localeCompare(String(b.row.pickup_date + b.row.pickup_start_time)));
}
const REBUY_REASON = { not_in_session: '此場次未販售此商品', sold_out: '已售完', deleted: '商品已下架' };
router.post('/popup-orders/rebuy', withLookupToken((req, res, db, storeId, scope) => {
  const body = req.body || {};
  const o = plookup.findOrderInScope(db, storeId, scope, body.order_number);
  if (!o) return lookupNotFound(res);
  const now = Date.now();
  const sessions = orderableSessionsForStore(db, storeId, now);
  const sessionList = sessions.map((x) => ({ session_code: x.row.public_code, campaign_name: x.row.campaign_name, session_name: x.row.name,
    pickup_date: x.row.pickup_date, pickup_start_time: x.row.pickup_start_time, pickup_end_time: x.row.pickup_end_time, place_name: x.row.place_name }));
  if (!sessions.length) return res.json({ success: true, data: { need_choice: false, sessions: [], added: [], skipped: [], message: '目前沒有開放預訂的快閃場次' } });
  let chosen = null;
  if (typeof body.session_code === 'string' && body.session_code) {
    chosen = sessions.find((x) => x.row.public_code === body.session_code) || null;
    if (!chosen) return lookupError(res, 409, 'POPUP_REBUY_SESSION_UNAVAILABLE', '此場次目前無法預訂，請選擇其他場次');
  } else if (sessions.length === 1) chosen = sessions[0];
  else return res.json({ success: true, data: { need_choice: true, sessions: sessionList, added: [], skipped: [] } });

  const fresh = new Map(chosen.pub.products.map((p) => [Number(p.product_id), p]));
  const wanted = new Map();
  const oldNames = new Map();
  plookup.parseItems(o).forEach((it) => {
    if (!it.product_id || it.qty <= 0) return;
    wanted.set(it.product_id, (wanted.get(it.product_id) || 0) + it.qty);
    if (!oldNames.has(it.product_id)) oldNames.set(it.product_id, { name: it.name, price: it.price });
  });
  const added = []; const skipped = [];
  wanted.forEach((qty, pid) => {
    const old = oldNames.get(pid);
    const p = fresh.get(pid);
    if (!p) {
      const exists = db.get('SELECT id FROM products WHERE id=? AND store_id=?', [pid, storeId]);
      skipped.push({ name: old.name, reason: exists ? REBUY_REASON.not_in_session : REBUY_REASON.deleted });
      return;
    }
    if (p.sold_out || (p.remaining_qty != null && p.remaining_qty <= 0)) { skipped.push({ name: p.name, reason: REBUY_REASON.sold_out }); return; }
    let q = qty; let note = '';
    if (p.per_order_limit != null && q > p.per_order_limit) { q = p.per_order_limit; note = `每筆限購 ${p.per_order_limit} 份，已調整數量`; }
    if (p.remaining_qty != null && q > p.remaining_qty) { q = p.remaining_qty; note = `剩餘 ${p.remaining_qty} 份，已調整數量`; }
    added.push({ product_id: pid, name: p.name, qty: q, price: p.price, old_price: old.price, price_changed: Number(old.price) !== Number(p.price), note });
  });
  res.json({ success: true, data: { need_choice: false, session_code: chosen.row.public_code, sessions: sessionList, added, skipped,
    message: added.length ? '' : '原訂單商品目前都無法購買，未建立購物車' } });
}));

module.exports = router;
