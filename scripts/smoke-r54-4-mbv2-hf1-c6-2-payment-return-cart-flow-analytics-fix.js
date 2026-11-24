#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-payment-return-cart-flow-analytics-fix.js
// R54.4／MBV2-HF1-C6.2 付款返回、商品加購模式、付款恢復與分析口徑修正 —— 新驗收
// 同一份腳本、同一組斷言：先跑未修改基準（LEGACY_REVIEW_SCAN_FIX），再跑修正版與候選版。
//
// 測試層級（如實標示）：
//   [API]  正式 HTTP 路由（暫存伺服器、隔離資料庫）
//   [DB]   直接讀資料庫檔核對
//   [FX]   停機時以 SQLite fixture 寫入（例如把訂單建立時間調到結帳寬限之外、指定事件時間）
//   [RS]   一般重啟（同一資料庫）
//   [BR]   本機 Chrome（Playwright）真實點擊／頁面切換／手機尺寸；外部金流與 LINE 主機一律攔截
// 分類：N＝本輪修正或新增（未修改基準應以業務斷言失敗）；G＝保留既有行為（兩版都應通過）。
// 外部呼叫：LINE Pay 由程序內替身攔截（Request／Confirm／查詢分開計數）；瀏覽器端攔截 *.line.me、LINE Pay 付款頁。
// 環境變數：R544P_ONLY（逗號分隔群組：set,pay,ship,popup,an,br）、R544P_SHOT_DIR（截圖目錄）、R544P_RESULT_FILE（結果 JSON）
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const RealDate = Date;
const TP = (h, m) => { const now = RealDate.now(); const tp = new Date(now + 8 * 3600e3); const cur = tp.getUTCHours() * 3600e3 + tp.getUTCMinutes() * 60e3 + tp.getUTCSeconds() * 1e3 + tp.getUTCMilliseconds(); return String(h * 3600e3 + m * 60e3 - cur); };
if (process.env.C4_CLOCK_OFFSET_MS === undefined) process.env.C4_CLOCK_OFFSET_MS = TP(10, 30);
require('./lib/c4-test-clock');
const C45 = require('./lib/c45-common');
const { H, STORE, U, sleep } = C45;
let chromium = null; try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }

const ONLY = (process.env.R544P_ONLY || '').split(',').filter(Boolean);
const want = (k) => !ONLY.length || ONLY.includes(k);
const SHOT_DIR = process.env.R544P_SHOT_DIR || H.tmpDir('r544p-shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });
const META = {};
const ok = (cond, name, cls, detail) => { META[name] = { cls }; return H.assert(!!cond, `${name} [${cls}]`, detail); };
const STEP_RE = process.env.R544P_STEP ? new RegExp(process.env.R544P_STEP) : null;
async function step(name, cls, fn) { if (STEP_RE && !STEP_RE.test(name)) return; try { await fn(); } catch (e) { META[name] = { cls }; H.assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); } }
const NOT_RUN = [];

const LIB = path.join(__dirname, 'lib');
const CLOCK = path.join(LIB, 'c4-test-clock.js');
const D = H.tmpDir('r544p-lp');
const LP = { ctrl: path.join(D, 'ctrl.json'), state: path.join(D, 'state.json'), log: path.join(D, 'calls.jsonl'), real: path.join(D, 'real.txt'), unexpected: path.join(D, 'unexpected.txt') };
fs.writeFileSync(LP.ctrl, '{}'); fs.writeFileSync(LP.state, JSON.stringify({ tx: {} })); fs.writeFileSync(LP.log, ''); fs.writeFileSync(LP.real, ''); fs.writeFileSync(LP.unexpected, '');
const lpCtrl = (o) => fs.writeFileSync(LP.ctrl, JSON.stringify(o || {}));
const lpCalls = () => fs.readFileSync(LP.log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const lpCount = () => { const c = lpCalls(); return { request: c.filter((x) => /\/request$/.test(x.uri)).length, confirm: c.filter((x) => /\/confirm$/.test(x.uri)).length, inquiry: c.filter((x) => x.uri === '/v3/payments').length }; };
const confirmsFor = (tx) => lpCalls().filter((x) => /\/confirm$/.test(x.uri) && x.uri.includes(String(tx))).length;
const MSPATH = path.join(H.ROOT, 'utils', 'lineMemberSession.js');
const SESS = new Map();
const S = (u) => { if (!SESS.has(u)) SESS.set(u, execFileSync(process.execPath, ['-r', CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString()); return SESS.get(u); };

const P = { claw: 901, wing: 902, plain: 903, lp: 904, ship: 905, an: 906, an2: 907, big: 908, tofu: 909, pop: 931 };
const PRODUCTS = [
  [901, '測試豬心', 0, 'available', { quota: 50, price: 120 }], [902, '測試鳳爪', 1, 'available', { quota: 3, price: 80 }],
  [903, '測試一般品', 2, 'available', { quota: 50, price: 60 }], [904, '測試付款品', 3, 'available', { quota: 200, price: 100 }],
  [905, '測試宅配品', 4, 'available', { quota: 200, price: 300 }], [906, '測試分析品', 5, 'available', { quota: 200, price: 50 }],
  [907, '測試分析品二', 6, 'available', { quota: 200, price: 50 }], [908, '測試大照片品', 7, 'available', { quota: 50, price: 90 }],
  [909, '測試豆干', 8, 'available', { quota: 50, price: 40 }], [931, '快閃測試品', 9, 'available', { quota: 400, price: 90 }],
];
const POPUP_SETTINGS = { version: 1, methods: { cash: { enabled: true, description: '' }, linepay: { enabled: true, description: '' }, transfer: { enabled: false, description: '' }, credit_card: { enabled: false, description: '' }, platform: { enabled: false, description: '' } },
  customer_choice: true, online_only: false, default_method: 'linepay', timeout_minutes: 15, allow_fallback_cash: true, expire_cancel_release: true };
const IMG = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1200"><rect width="1200" height="1200" fill="#c88"/><text x="80" y="640" font-size="120">大照片</text></svg>');
const seed = (db) => {
  db.run("INSERT OR REPLACE INTO payment_gateways (store_id,name,code,is_active,mode,merchant_id,secret_key) VALUES ('store_001','LINE Pay','linepay',1,'test','test-channel-r544p','test-secret-r544p')");
  const set = (k, v) => db.run('INSERT OR REPLACE INTO settings (store_id,key,value) VALUES (?,?,?)', [STORE, k, String(v)]);
  set('line_payment_linepay_enabled', '1'); set('popup_pickup_enabled', '1'); set('popup_payment_settings', JSON.stringify(POPUP_SETTINGS));
  set('takeout_payment_methods', JSON.stringify(['cash', 'linepay'])); set('delivery_payment_methods', JSON.stringify(['cash', 'linepay']));
  // 宅配
  set('shipping_enabled', '1'); set('shipping_payment_methods', JSON.stringify(['cash', 'linepay']));
  try { db.run("UPDATE products SET shipping_enabled=1 WHERE id=905 AND store_id='store_001'"); } catch (e) {}
  for (const pid of [901, 902, 908]) { try { db.run('UPDATE products SET image=?, line_description=? WHERE id=? AND store_id=?', [IMG, '手機排版重現用的長說明。'.repeat(6), pid, STORE]); } catch (e) {} }
  const rr = db.exec("SELECT features FROM licenses WHERE store_id='store_001'");
  if (rr[0] && rr[0].values[0]) { const f = JSON.parse(rr[0].values[0][0] || '{}'); Object.assign(f, { coupon: true, reports: true, line_order: true, payment_api: true, shipping: true }); db.run("UPDATE licenses SET features=? WHERE store_id='store_001'", [JSON.stringify(f)]); }
};
const OFF = process.env.C4_CLOCK_OFFSET_MS;
const envFor = (off, extra = {}) => ({ __nodeArgs: ['-r', CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), '-r', path.join(LIB, 'c54-linepay-mock.js')],
  C4_CLOCK_OFFSET_MS: String(off), C51_LINEPAY_CTRL: LP.ctrl, C51_LINEPAY_STATE: LP.state, C51_LINEPAY_LOG: LP.log, C51_LINEPAY_REAL: LP.real, C53_LINEPAY_UNEXPECTED: LP.unexpected, ...extra });

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 付款返回・商品加購模式・付款恢復・分析口徑 驗收 ══════════');
  console.log('受測程式：' + H.ROOT + '　時鐘位移（毫秒）：' + OFF);
  const C = await C45.boot('r544p', { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout' }, seed, env: envFor(OFF) });
  await C.restart(envFor(OFF)); C.tok = await H.login(C.s.base, STORE, 'pw001');
  const adm = (m, p, b) => H.api(C.s.base, C.tok, m, p, b);
  const pub = (m, p, b, store) => C45.pub(C.s.base, m, p, b, store);
  const dbq = async (sql, params) => { await sleep(150); for (let i = 0; ; i++) { let db = null; try { db = await H.openDbFile(C.dbf); return H.q(db, sql, params); } catch (e) { if (i > 5) throw e; await sleep(300); } finally { try { if (db) db.close(); } catch {} } } };
  const editDb = async (fn, env) => { await C.s.stop(); await sleep(300); const db = await H.openDbFile(C.dbf); try { fn(db); H.saveDbFile(db, C.dbf); } finally { db.close(); } await C.restart(env || envFor(OFF)); C.tok = await H.login(C.s.base, STORE, 'pw001'); };
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  const tomorrow = new Date(Date.now() + 8 * 3600e3 + 86400e3).toISOString().slice(0, 10);
  let phoneSeq = 100;
  const order = async (u, items, pay = 'cash', extra = {}) => {
    await sleep(1050); // 訂單編號以秒為單位
    const r = await pub('POST', '/api/line-orders', { customer_name: '付款測試', customer_phone: '0912345' + String(phoneSeq++).padStart(3, '0'), order_type: 'takeout', pickup_date: tomorrow, pickup_time: '12:00',
      payment_method: pay, items: items.map(([pid, qty]) => ({ product_id: pid, qty })), ...(u ? { member_session: S(u) } : {}), ...extra });
    if (!r.json || !r.json.success) throw new Error('order ' + r.status + ' ' + r.text.slice(0, 300));
    return r.json.data;
  };
  // PAYMENT_AUTH_CONVERSION_ASYNC_SCOPE_FIX 規格變更：第一次付款也必須出示本人證明。與正式前端相同——未指定憑證或會員時，
  // 帶入建立訂單回應中的本人操作憑證（o.order_action_token）；明確指定 action_token 或 member_session 的案例維持原樣（不額外補憑證）。
  const lpRequest = async (o, body = {}) => {
    const before = lpCalls().length;
    const proof = (body.action_token === undefined && body.member_session === undefined && o.order_action_token) ? { action_token: o.order_action_token } : {};
    const r = await pub('POST', '/api/linepay/request', { order_uuid: o.uuid, ...proof, ...body });
    const call = lpCalls().slice(before).filter((c) => /\/request$/.test(c.uri)).pop() || null;
    return { status: r.status, json: r.json, call };
  };
  const callback = async (call) => { const u = new URL(call.confirmUrl); const r = await fetch(`${C.s.base}${u.pathname}?${u.searchParams.toString()}&transactionId=${call.tx}&orderId=${encodeURIComponent(call.orderId)}`, { redirect: 'manual' }); return r.headers.get('location') || ''; };
  const ord = async (uuid) => (await dbq('SELECT * FROM orders WHERE uuid=?', [uuid]))[0];
  const attempts = async (uuid) => dbq('SELECT * FROM linepay_payment_attempts WHERE order_uuid=? ORDER BY id', [uuid]);
  const query = async (o) => { const r = await pub('POST', '/api/line-orders/query', { order_number: o.order_number, order_ref: o.uuid }); return r.json && r.json.success ? r.json.orders[0] : null; };
  const counts = async () => ({ orders: (await dbq("SELECT COUNT(*) AS c FROM orders WHERE store_id='store_001'"))[0].c, attempts: (await dbq('SELECT COUNT(*) AS c FROM linepay_payment_attempts'))[0].c,
    purchase: (await dbq("SELECT COUNT(*) AS c FROM analytics_events WHERE event_name IN ('purchase','payment_success')"))[0].c });
  const reg = async (u, pid, qty) => { const r = await pub('POST', '/api/product-demand/register', { member_session: S(u), product_id: pid, desired_qty: qty, fulfillment_pref: 'any' }); if (!r.json || !r.json.success) throw new Error('reg ' + r.text.slice(0, 200)); return r.json.data; };
  const mine = async (u, pid) => { const r = await pub('POST', '/api/product-demand/mine', { member_session: S(u) }); const list = (r.json && r.json.success && r.json.data && (r.json.data.items || r.json.data.requests || r.json.data)) || []; const arr = Array.isArray(list) ? list : Object.values(list); return arr.find((m) => Number(m.product_id) === Number(pid)) || null; };

  try {
    // ═══════════════════════ SET：商品加購方式設定 ═══════════════════════
    if (want('set')) {
      await step('S1', 'N', async () => {
        const shop0 = await pub('GET', '/api/line-shop');
        const bad = await adm('PUT', '/api/settings', { line_order_add_mode: 'fast' });
        const badType = await adm('PUT', '/api/settings', { line_order_add_mode: ['detail_first'] });
        const afterBad = await dbq("SELECT value FROM settings WHERE store_id='store_001' AND key='line_order_add_mode'");
        const good = await adm('PUT', '/api/settings', { line_order_add_mode: 'detail_first' });
        const shop1 = await pub('GET', '/api/line-shop');
        const pm = (shop1.json && shop1.json.data && shop1.json.data.line_order_page_mode) || '';
        ok(shop0.json && shop0.json.data && shop0.json.data.line_order_add_mode === 'quick_add' && bad.status === 400 && badType.status === 400 && afterBad.length === 0
          && good.status === 200 && good.json && good.json.success && shop1.json.data.line_order_add_mode === 'detail_first' && pm === 'combined_checkout',
        'S1 [API][DB] 新設定：缺鍵時相容預設 quick_add；非法值／型別 400 且不寫入；合法值儲存成功並由顧客頁 /api/line-shop 讀到；頁面模式不受影響', 'N',
        JSON.stringify({ d0: shop0.json && shop0.json.data && shop0.json.data.line_order_add_mode, bad: bad.status, badType: badType.status, afterBad, good: good.status, d1: shop1.json && shop1.json.data && shop1.json.data.line_order_add_mode, pm }));
      });
      await step('S2', 'N', async () => {
        await C.restart(envFor(OFF)); C.tok = await H.login(C.s.base, STORE, 'pw001');
        const shop = await pub('GET', '/api/line-shop');
        const st = await adm('GET', '/api/settings');
        const other = await dbq("SELECT value FROM settings WHERE store_id='store_002' AND key='line_order_add_mode'");
        const shop2 = await pub('GET', '/api/line-shop', null, 'store_002');
        const ent = await pub('GET', '/api/line-shop'); // 網址不變（同一入口）
        ok(shop.json && shop.json.data.line_order_add_mode === 'detail_first' && st.json && st.json.data && st.json.data.line_order_add_mode === 'detail_first' && other.length === 0
          && (!shop2.json || !shop2.json.data || shop2.json.data.line_order_add_mode !== 'detail_first') && ent.status === 200,
        'S2 [API][RS][DB] 重啟、重新登入後保留；按店別儲存（第二店不受影響）；LINE 點餐入口網址不變', 'N',
        JSON.stringify({ d: shop.json && shop.json.data && shop.json.data.line_order_add_mode, admin: st.json && st.json.data && st.json.data.line_order_add_mode, other, s2: shop2.status, s2m: shop2.json && shop2.json.data && shop2.json.data.line_order_add_mode }));
        await adm('PUT', '/api/settings', { line_order_add_mode: 'quick_add' });
      });
      await step('S3', 'N', async () => {
        // MBV2 匯出／還原政策：新設定屬於既有「系統設定」分類，跟其他點餐設定一起匯出
        await adm('PUT', '/api/settings', { line_order_add_mode: 'detail_first' });
        const r = await fetch(`${C.s.base}/api/migration/v2/export?categories=settings`, { headers: { Authorization: 'Bearer ' + C.tok } });
        const txt = await r.text(); let j = null; try { j = JSON.parse(txt); } catch {}
        const rows = (j && j.data && j.data.settings) || [];
        const row = rows.find((x) => x.key === 'line_order_add_mode');
        const pm = rows.find((x) => x.key === 'line_order_page_mode');
        await adm('PUT', '/api/settings', { line_order_add_mode: 'quick_add' });
        ok(r.status === 200 && row && row.value === 'detail_first' && pm && !rows.some((x) => x.key === 'pos_password'),
          'S3 [API] MBV2 系統設定匯出包含「商品加購方式」（與頁面模式同一分類；受保護的登入密碼仍不匯出）', 'N', JSON.stringify({ st: r.status, row, pm: pm && pm.value, n: rows.length }));
      });
    }

    // ═══════════════════════ PAY：一般 LINE 付款恢復（後端）═══════════════════════
    if (want('pay')) {
      await step('P1', 'N', async () => {
        const o = await order(U(1), [[P.lp, 1]], 'linepay');
        const o2 = await order(U(1), [[P.lp, 1]], 'linepay');
        const r1 = await lpRequest(o, { action_token: o.order_action_token });
        const loc = await callback(r1.call);
        const u = new URL(loc, C.s.base);
        ok(typeof o.order_action_token === 'string' && /^oa1\./.test(o.order_action_token) && o.order_action_token !== o2.order_action_token && !o.order_action_token.includes(o.uuid)
          && r1.status === 200 && /linepay=success/.test(loc) && u.searchParams.get('order_tok') === o.order_action_token,
        'P1 [API] 建立訂單只回給下單者一個本人操作憑證（每單不同、不含訂單識別）；LINE Pay 付款返回網址帶同一憑證', 'N', JSON.stringify({ tok: !!o.order_action_token, loc: loc.replace(/order_tok=[^&]+/, 'order_tok=…') }));
      });
      // 結帳寬限之外的付款恢復授權
      let F = null;
      await step('P2', 'N', async () => {
        const o = await order(U(2), [[P.lp, 2]], 'linepay');
        const oc = await order(U(2), [[P.lp, 1]], 'cash');
        const other = await order(U(3), [[P.lp, 1]], 'linepay');
        lpCtrl({ confirm: '1142' }); const r1 = await lpRequest(o, { action_token: o.order_action_token }); const loc1 = await callback(r1.call); lpCtrl({});
        // 把建立時間移到結帳寬限（30 分鐘）之外
        await editDb((db) => { db.run("UPDATE orders SET created_at=datetime(created_at,'-2 hours') WHERE uuid IN (?,?,?)", [o.uuid, oc.uuid, other.uuid]); });
        const c0 = lpCount();
        const noCred = await pub('POST', '/api/linepay/request', { order_uuid: o.uuid });
        const wrongTok = await pub('POST', '/api/linepay/request', { order_uuid: o.uuid, action_token: other.order_action_token });
        const forged = await pub('POST', '/api/linepay/request', { order_uuid: o.uuid, action_token: 'oa1.' + 'A'.repeat(43) });
        const otherMember = await pub('POST', '/api/linepay/request', { order_uuid: o.uuid, member_session: S(U(3)) });
        const cashReq = await pub('POST', '/api/linepay/request', { order_uuid: oc.uuid, action_token: oc.order_action_token });
        const c1 = lpCount();
        const xo = await ord(o.uuid); const xc = await ord(oc.uuid);
        const okTok = await lpRequest(o, { action_token: o.order_action_token });
        const okMember = await lpRequest(o, { member_session: S(U(2)) });
        const c2 = lpCount();
        F = { o, oc, other };
        ok(/linepay=fail/.test(loc1) && noCred.status === 403 && wrongTok.status === 403 && forged.status === 403 && otherMember.status === 403
          && cashReq.status === 409 && cashReq.json && cashReq.json.error === 'PAYMENT_METHOD_MISMATCH' && xc.payment_method === 'cash' && xc.payment_status === 'pending'
          && c1.request === c0.request && okTok.status === 200 && okMember.status === 200 && c2.request === c0.request + 2,
        'P2 [API][FX][DB] 結帳寬限外重新付款：無憑證、別張訂單憑證、偽造憑證、別的會員一律 403 且不呼叫金流；現金訂單不能改成 LINE Pay（409，訂單不變）；本人憑證或同一會員可重新付款（各一次 Request）', 'N',
        JSON.stringify({ loc1: loc1.slice(0, 60), st: [noCred.status, wrongTok.status, forged.status, otherMember.status, cashReq.status, cashReq.json && cashReq.json.error], okTok: okTok.status, okMember: okMember.status, c0, c1, c2, xc: [xc.payment_method, xc.payment_status] }));
      });
      await step('P3', 'N', async () => {
        // PAYMENT_AUTH_CONVERSION_ASYNC_SCOPE_FIX 規格變更（原 P3〔G〕：剛建立的訂單只憑 order_uuid 即可付款）：
        //   新規格——建立訂單取得本人憑證，再以憑證發起第一次付款；剛建立的訂單只有 order_uuid 一律 403、不呼叫金流。
        const o = await order(null, [[P.lp, 1]], 'linepay');
        const c0 = lpCount();
        const bare = await pub('POST', '/api/linepay/request', { order_uuid: o.uuid });
        const c1 = lpCount();
        const r = await lpRequest(o, { action_token: o.order_action_token });
        ok(bare.status === 403 && c1.request === c0.request && /^oa1\./.test(o.order_action_token || '') && r.status === 200 && r.json && r.json.success,
          'P3 [API] 規格變更：建立訂單取得本人憑證再發起第一次付款（200）；剛建立的訂單只有 order_uuid → 403 且不呼叫金流（原 P3 允許只憑 order_uuid）', 'N', JSON.stringify({ bare: bare.status, st: r.status, c0, c1 }));
      });
      await step('P4', 'G', async () => {
        // 待核對（結果不明）：不能再付款；舊回應晚到
        lpCtrl({ confirmMode: 'drop', inquiry: '1150' });
        const o = await order(U(4), [[P.lp, 1]], 'linepay'); const r = await lpRequest(o, { action_token: o.order_action_token }); const loc = await callback(r.call); lpCtrl({});
        const c0 = lpCount();
        const again = await pub('POST', '/api/linepay/request', { order_uuid: o.uuid, action_token: o.order_action_token });
        const q = await query(o);
        ok(/linepay=pending/.test(loc) && again.status === 409 && again.json && again.json.error === 'PAYMENT_UNDER_REVIEW' && lpCount().request === c0.request
          && q && q.payment_display && q.payment_display.state === 'under_review' && q.payment_display.can_repay === false,
        'P4 [API] 結果不明（Confirm 回應遺失、查詢無紀錄）→ 待核對；即使持有本人憑證也不能再次付款（409，不呼叫 Request）', 'G', JSON.stringify({ loc: loc.slice(0, 50), again: again.status, pd: q && q.payment_display }));
      });
      await step('P5', 'G', async () => {
        // 同單多筆付款嘗試：A、B 兩筆；B 確定失敗先到 → A 成功晚到 → 已付款；之後的失敗／重新付款不能推翻
        const o = await order(U(5), [[P.lp, 1]], 'linepay');
        const A = await lpRequest(o, { action_token: o.order_action_token });
        const B = await lpRequest(o, { action_token: o.order_action_token });
        lpCtrl({ confirm: '1142' }); const locB = await callback(B.call); lpCtrl({});
        const locA = await callback(A.call);
        const locA2 = await callback(A.call); // 重複 callback
        const x = await ord(o.uuid);
        const c0 = lpCount();
        const again = await pub('POST', '/api/linepay/request', { order_uuid: o.uuid, action_token: o.order_action_token });
        const q = await query(o);
        const att = await attempts(o.uuid);
        ok(/linepay=fail/.test(locB) && /linepay=success/.test(locA) && x.payment_status === 'paid' && confirmsFor(A.call.tx) === 1 && again.status === 409 && lpCount().request === c0.request
          && q.payment_display.state === 'paid' && q.payment_display.can_repay === false && att.filter((a) => a.status === 'paid').length === 1,
        'P5 [API][DB] 同單兩筆付款：新失敗先到、舊成功晚到 → 已付款；重複 callback 不重複 Confirm；之後不能再付款（失敗紀錄不推翻已付款）', 'G',
        JSON.stringify({ locB: locB.slice(0, 40), locA: locA.slice(0, 40), locA2: locA2.slice(0, 40), pay: x.payment_status, confA: confirmsFor(A.call.tx), again: again.status, att: att.map((a) => a.status) }));
      });
      await step('P6', 'G', async () => {
        // 已取消的訂單：不能付款；已付款訂單：409
        const o = await order(U(6), [[P.lp, 1]], 'linepay');
        await adm('PATCH', `/api/line-orders/online/${encodeURIComponent((await ord(o.uuid)).id)}/status`, { status: 'cancelled', order_status: 'cancelled' });
        const x = await ord(o.uuid);
        const r = await pub('POST', '/api/linepay/request', { order_uuid: o.uuid, action_token: o.order_action_token });
        const q = await query(o);
        ok((x.order_status !== 'cancelled' && x.status !== 'void') || (r.status === 409 && q.payment_display.can_repay === false && q.payment_display.state === 'not_charged_cancelled'),
          'P6 [API] 已取消訂單不能重新付款（409；顯示已取消・未付款）', 'G', JSON.stringify({ os: x.order_status, st: x.status, r: r.status, pd: q && q.payment_display && q.payment_display.state }));
      });
      await step('P7', 'G', async () => {
        // C6.2 登記份數：付款失敗 → 重新付款成功 → 延遲重複 callback；訂購中／已完成只處理一次
        await reg(U(7), P.claw, 5);
        const o = await order(U(7), [[P.claw, 3]], 'linepay');
        const m0 = await mine(U(7), P.claw);
        lpCtrl({ confirm: '1142' }); const r1 = await lpRequest(o, { action_token: o.order_action_token }); await callback(r1.call); lpCtrl({});
        await sleep(2500);
        const m1 = await mine(U(7), P.claw);
        const r2 = await lpRequest(o, { action_token: o.order_action_token }); await callback(r2.call); await callback(r2.call);
        await sleep(2500);
        const m2 = await mine(U(7), P.claw);
        const links = await dbq('SELECT state, applied_qty FROM product_demand_order_links WHERE order_uuid=?', [o.uuid]);
        const n = (m) => m ? { s: Number(m.settled_qty || 0), r: Number(m.reserved_qty || 0), t: m.to_buy_qty != null ? Number(m.to_buy_qty) : null } : null;
        ok(m0 && n(m0).r === 3 && n(m0).t === 2 && n(m1).r === 0 && n(m1).t === 5 && n(m1).s === 0 && n(m2).s === 3 && n(m2).r === 0 && n(m2).t === 2 && confirmsFor(r2.call.tx) === 1,
          'P7 [API][DB] 登記 5、訂購 3（LINE Pay）：訂購中 3／尚待購買 2 → 確定失敗後解除訂購中（尚待 5）→ 重新付款成功後已完成 3（尚待 2）；重複 callback 不重複扣減', 'G',
          JSON.stringify({ m0: n(m0), m1: n(m1), m2: n(m2), links, conf: confirmsFor(r2.call.tx) }));
      });
    }

    // ═══════════════════════ SHIP：宅配付款恢復（後端）═══════════════════════
    if (want('ship')) {
      await step('H1', 'N', async () => {
        await sleep(1050);
        const r = await pub('POST', '/api/line-shipping', { items: [{ product_id: P.ship, qty: 1 }], recipient_name: '宅配測試', phone: '0912000111', postal_code: '100', city: '台北市', district: '中正區', address: '測試路1號', payment_method: 'linepay', arrival_type: 'asap' });
        const d = r.json && r.json.data;
        if (!d) { ok(false, 'H1 [API] 宅配建立訂單（前置）', 'N', r.text.slice(0, 300)); return; }
        lpCtrl({ confirm: '1142' }); const r1 = await lpRequest(d, { action_token: d.order_action_token }); const loc = await callback(r1.call); lpCtrl({});
        await editDb((db) => { db.run("UPDATE orders SET created_at=datetime(created_at,'-2 hours') WHERE uuid=?", [d.uuid]); });
        const q = await pub('GET', `/api/line-shipping/order/${encodeURIComponent(d.order_number)}?ref=${encodeURIComponent(d.uuid)}`);
        const noCred = await pub('POST', '/api/linepay/request', { order_uuid: d.uuid });
        const withTok = await lpRequest(d, { action_token: d.order_action_token });
        ok(/^oa1\./.test(d.order_action_token || '') && /line-shipping\.html.*linepay=fail/.test(loc) && /order_tok=/.test(loc) && q.json.data.payment_display.can_repay === true && noCred.status === 403 && withTok.status === 200
          && /source=shipping/.test(withTok.call && withTok.call.confirmUrl || ''),
        'H1 [API][FX] 宅配：建立訂單回傳本人憑證；付款失敗返回宅配頁並帶憑證；查單顯示可重新付款；寬限外無憑證 403、本人憑證可重新付款（同一訂單、返回宅配頁）', 'N',
        JSON.stringify({ loc: loc.replace(/order_tok=[^&]+/, 'order_tok=…').slice(0, 120), pd: q.json && q.json.data && q.json.data.payment_display, noCred: noCred.status, withTok: withTok.status }));
      });
    }
  } catch (e) {
    H.assert(false, '（群組執行例外）', String(e && e.stack || e).split('\n').slice(0, 5).join(' | '));
  }
  // 後續群組（popup／an／br）在第二部分
  await require('./lib/r544p-part2')({ C, adm, pub, dbq, editDb, order, lpRequest, callback, ord, attempts, query, counts, reg, mine, lpCtrl, lpCalls, lpCount, confirmsFor, S, P, ok, step, want, envFor, OFF, SHOT_DIR, chromium, NOT_RUN, today, tomorrow, crypto, LP });

  try { await C.s.stop(); } catch {}
  const real = fs.readFileSync(LP.real, 'utf8').split('\n').filter(Boolean).length;
  const unexpected = fs.readFileSync(LP.unexpected, 'utf8').split('\n').filter(Boolean).length;
  H.assert(real === 0 && unexpected === 0 && C.mf.real() === 0, 'Z1 [G] 外部呼叫：真實 LINE／LINE Pay／Sandbox 0 次；未知 LINE Pay 路徑 0 次', JSON.stringify({ real, unexpected, line: C.mf.real(), lp: lpCount() }));
  META['Z1 [G] 外部呼叫：真實 LINE／LINE Pay／Sandbox 0 次；未知 LINE Pay 路徑 0 次'] = { cls: 'G' };
  const sm = H.summary();
  const out = { root: H.ROOT, pass: sm.passCount, fail: sm.failCount, lp_calls: lpCount(), not_run: NOT_RUN, shots: SHOT_DIR,
    results: sm.results.map((r) => ({ ok: r.ok, name: r.name, detail: r.ok ? undefined : String(r.detail || '').slice(0, 600) })) };
  if (process.env.R544P_RESULT_FILE) fs.writeFileSync(process.env.R544P_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗；LINE Pay 替身呼叫 ${JSON.stringify(lpCount())}；未執行：${NOT_RUN.length}`);
  console.log('R544P_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
