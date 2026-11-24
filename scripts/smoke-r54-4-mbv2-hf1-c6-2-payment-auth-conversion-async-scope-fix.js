#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-payment-auth-conversion-async-scope-fix.js
// R54.4／MBV2-HF1-C6.2 付款授權、成交統計與非同步操作防護補修 —— 新驗收
// 同一份腳本、同一組斷言：先跑未修改基準（PAYMENT_RETURN_CART_FLOW_ANALYTICS_FIX），再跑修正版與候選版。
//
// 測試層級（如實標示，不互相冒充）：
//   [API]  正式 HTTP 路由（暫存伺服器、隔離資料庫）
//   [DB]   直接讀資料庫檔核對
//   [FX]   停機時以 SQLite fixture 寫入（把訂單建立時間往前移到 29／31 分鐘前、把事件移到獨立日期、作廢、插入他店事件）
//          ——只會把時間往「更舊」移，不會把舊訂單改成現在來繞過授權
//   [VM]   Node 程序內直接呼叫模組函式（只用於修正版新增的判定函式，不與基準比較，標為 F）
//   [BR]   本機 Chrome（Playwright）真實點擊；以受控回應（暫停／延遲本文／失敗）重現時序；外部 LINE、金流主機一律攔截
// 分類：N＝本輪修正（未修改基準應以授權、資料或畫面行為失敗）；G＝保留既有行為（兩版都應通過）；F＝修正版專屬驗證（基準沒有該函式，不配對）。
// 外部呼叫：LINE Pay 由程序內替身攔截（Request／Confirm／查詢分開計數）。
// 環境變數：R545_ONLY（auth,conv,async,repay）、R545_STEP（步驟名稱正規式）、R545_SHOT_DIR、R545_RESULT_FILE；
//           C4_CLOCK_OFFSET_MS（預設 0：伺服器、資料庫與瀏覽器使用同一真實時間）
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
if (process.env.C4_CLOCK_OFFSET_MS === undefined) process.env.C4_CLOCK_OFFSET_MS = '0';
require('./lib/c4-test-clock');
const C45 = require('./lib/c45-common');
const { H, STORE, U, sleep } = C45;
let chromium = null; try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }

const ONLY = (process.env.R545_ONLY || '').split(',').filter(Boolean);
const want = (k) => !ONLY.length || ONLY.includes(k);
const SHOT_DIR = process.env.R545_SHOT_DIR || H.tmpDir('r545-shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });
const META = {};
const ok = (cond, name, cls, detail) => { META[name] = { cls }; return H.assert(!!cond, `${name} [${cls}]`, detail); };
const STEP_RE = process.env.R545_STEP ? new RegExp(process.env.R545_STEP) : null;
async function step(name, cls, fn) { if (STEP_RE && !STEP_RE.test(name)) return; try { await fn(); } catch (e) { META[name] = { cls }; H.assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); } }
const NOT_RUN = [];

const LIB = path.join(__dirname, 'lib');
const CLOCK = path.join(LIB, 'c4-test-clock.js');
const D = H.tmpDir('r545-lp');
const LP = { ctrl: path.join(D, 'ctrl.json'), state: path.join(D, 'state.json'), log: path.join(D, 'calls.jsonl'), real: path.join(D, 'real.txt'), unexpected: path.join(D, 'unexpected.txt') };
fs.writeFileSync(LP.ctrl, '{}'); fs.writeFileSync(LP.state, JSON.stringify({ tx: {} })); fs.writeFileSync(LP.log, ''); fs.writeFileSync(LP.real, ''); fs.writeFileSync(LP.unexpected, '');
const lpCtrl = (o) => fs.writeFileSync(LP.ctrl, JSON.stringify(o || {}));
const lpCalls = () => fs.readFileSync(LP.log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const lpCount = () => { const c = lpCalls(); return { request: c.filter((x) => /\/request$/.test(x.uri)).length, confirm: c.filter((x) => /\/confirm$/.test(x.uri)).length, inquiry: c.filter((x) => x.uri === '/v3/payments').length }; };
const MSPATH = path.join(H.ROOT, 'utils', 'lineMemberSession.js');
const SESS = new Map();
const S = (u, store) => { const k = (store || STORE) + '|' + u; if (!SESS.has(k)) SESS.set(k, execFileSync(process.execPath, ['-r', CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${store || STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString()); return SESS.get(k); };
// 他店／別張訂單的憑證：用受測程式自己的模組計算（與伺服器同一個 JWT_SECRET 設定）
const OAT = (store, uuid) => execFileSync(process.execPath, ['-e', `process.stdout.write(String(require(${JSON.stringify(path.join(H.ROOT, 'utils', 'orderActionToken.js'))}).issue(${JSON.stringify(store)}, ${JSON.stringify(uuid)})||''))`], { env: { ...process.env } }).toString();

const P = { claw: 951, wing: 952, plain: 953, lp: 954, ship: 955, an: 956, other: 957 };
const PRODUCTS = [
  [951, '測試豬心', 0, 'available', { quota: 200, price: 120 }], [952, '測試鳳爪', 1, 'available', { quota: 200, price: 80 }],
  [953, '測試一般品', 2, 'available', { quota: 200, price: 60 }], [954, '測試付款品', 3, 'available', { quota: 400, price: 100 }],
  [955, '測試宅配品', 4, 'available', { quota: 200, price: 300 }], [956, '測試分析品', 5, 'available', { quota: 400, price: 50 }],
  [957, '測試另一品', 6, 'available', { quota: 200, price: 70 }],
];
const seed = (db) => {
  db.run("INSERT OR REPLACE INTO payment_gateways (store_id,name,code,is_active,mode,merchant_id,secret_key) VALUES ('store_001','LINE Pay','linepay',1,'test','test-channel-r545','test-secret-r545')");
  const set = (k, v) => db.run('INSERT OR REPLACE INTO settings (store_id,key,value) VALUES (?,?,?)', [STORE, k, String(v)]);
  set('line_payment_linepay_enabled', '1');
  set('takeout_payment_methods', JSON.stringify(['cash', 'linepay'])); set('delivery_payment_methods', JSON.stringify(['cash', 'linepay']));
  set('shipping_enabled', '1'); set('shipping_payment_methods', JSON.stringify(['cash', 'linepay']));
  try { db.run("UPDATE products SET shipping_enabled=1 WHERE id=955 AND store_id='store_001'"); } catch (e) {}
  // 本驗收建立的明日取餐測試訂單較多：調高測試商品的預購份數上限（預設 20），避免因測試資料用盡而中斷
  try { db.run("UPDATE products SET line_preorder_daily=2000 WHERE store_id='store_001' AND id BETWEEN 951 AND 957"); } catch (e) {}
  const rr = db.exec("SELECT features FROM licenses WHERE store_id='store_001'");
  if (rr[0] && rr[0].values[0]) { const f = JSON.parse(rr[0].values[0][0] || '{}'); Object.assign(f, { coupon: true, reports: true, line_order: true, payment_api: true, shipping: true }); db.run("UPDATE licenses SET features=? WHERE store_id='store_001'", [JSON.stringify(f)]); }
};
const OFF = process.env.C4_CLOCK_OFFSET_MS;
const envFor = (off, extra = {}) => ({ __nodeArgs: ['-r', CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), '-r', path.join(LIB, 'c54-linepay-mock.js')],
  C4_CLOCK_OFFSET_MS: String(off), C51_LINEPAY_CTRL: LP.ctrl, C51_LINEPAY_STATE: LP.state, C51_LINEPAY_LOG: LP.log, C51_LINEPAY_REAL: LP.real, C53_LINEPAY_UNEXPECTED: LP.unexpected, ...extra });

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 付款授權・成交統計・非同步操作防護 驗收 ══════════');
  console.log('受測程式：' + H.ROOT + '　時鐘位移（毫秒）：' + OFF);
  const C = await C45.boot('r545', { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout' }, seed, env: envFor(OFF) });
  await C.restart(envFor(OFF)); C.tok = await H.login(C.s.base, STORE, 'pw001');
  const adm = (m, p, b) => H.api(C.s.base, C.tok, m, p, b);
  const pub = (m, p, b, store) => C45.pub(C.s.base, m, p, b, store);
  const dbq = async (sql, params) => { await sleep(150); for (let i = 0; ; i++) { let db = null; try { db = await H.openDbFile(C.dbf); return H.q(db, sql, params); } catch (e) { if (i > 5) throw e; await sleep(300); } finally { try { if (db) db.close(); } catch {} } } };
  const editDb = async (fn) => { await C.s.stop(); await sleep(300); try { const db = await H.openDbFile(C.dbf); try { fn(db); H.saveDbFile(db, C.dbf); } finally { db.close(); } } finally { await C.restart(envFor(OFF)); C.tok = await H.login(C.s.base, STORE, 'pw001'); } };
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  const dayPlus = (n) => new Date(Date.now() + 8 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
  const tomorrow = dayPlus(1);
  let phoneSeq = 300;
  const order = async (u, items, pay = 'cash', extra = {}) => {
    await sleep(1050); // 訂單編號以秒為單位
    const r = await pub('POST', '/api/line-orders', { customer_name: '授權測試', customer_phone: '0922345' + String(phoneSeq++).padStart(3, '0'), order_type: 'takeout', pickup_date: tomorrow, pickup_time: '12:00',
      payment_method: pay, items: items.map(([pid, qty]) => ({ product_id: pid, qty })), ...(u ? { member_session: S(u) } : {}), ...extra });
    if (!r.json || !r.json.success) throw new Error('order ' + r.status + ' ' + r.text.slice(0, 300));
    return r.json.data;
  };
  const req = (uuid, body) => pub('POST', '/api/linepay/request', { order_uuid: uuid, ...(body || {}) });
  const lastReqCall = (before) => lpCalls().slice(before).filter((c) => /\/request$/.test(c.uri)).pop() || null;
  const callback = async (call) => { const u = new URL(call.confirmUrl); const r = await fetch(`${C.s.base}${u.pathname}?${u.searchParams.toString()}&transactionId=${call.tx}&orderId=${encodeURIComponent(call.orderId)}`, { redirect: 'manual' }); return r.headers.get('location') || ''; };
  const payWith = async (o, body, ctrl) => { const b = lpCalls().length; const r = await req(o.uuid, body || { action_token: o.order_action_token }); if (r.status !== 200) throw new Error('request ' + r.status + ' ' + r.text.slice(0, 200)); const call = lastReqCall(b); if (ctrl) lpCtrl(ctrl); const loc = await callback(call); lpCtrl({}); return { r, call, loc }; };
  const ord = async (uuid) => (await dbq('SELECT * FROM orders WHERE uuid=?', [uuid]))[0];
  const nAttempts = async (uuid) => (await dbq('SELECT COUNT(*) AS c FROM linepay_payment_attempts WHERE order_uuid=?', [uuid]))[0].c;
  const links = async (uuid) => dbq('SELECT state, applied_qty FROM product_demand_order_links WHERE order_uuid=? ORDER BY id', [uuid]);
  const reg = async (u, pid, qty) => { const r = await pub('POST', '/api/product-demand/register', { member_session: S(u), product_id: pid, desired_qty: qty, fulfillment_pref: 'any' }); if (!r.json || !r.json.success) throw new Error('reg ' + r.text.slice(0, 200)); return r.json.data; };
  const snap = (o) => o ? { ps: o.payment_status, os: o.order_status, st: o.status, pm: o.payment_method, total: o.total, upd: o.updated_at } : null;

  const X = { C, adm, pub, dbq, editDb, order, req, callback, payWith, ord, nAttempts, reg, lpCtrl, lpCalls, lpCount, S, P, ok, step, want, OFF, SHOT_DIR, chromium, NOT_RUN, today, dayPlus, tomorrow, sleep, H, C45, STORE, U };

  try {
    // ═══════════════════════ AUTH：付款本人授權 ═══════════════════════
    if (want('auth')) {
      // 建立一組訂單：會員 A 的 LINE Pay 訂單（含登記份數），另一張訂單（取其憑證當「別張訂單憑證」）
      const mkSet = async (tag) => {
        const uA = U(40 + tag); const uB = U(60 + tag);
        await reg(uA, P.claw, 5);
        const o = await order(uA, [[P.claw, 2], [P.lp, 1]], 'linepay');
        const other = await order(U(80 + tag), [[P.lp, 1]], 'linepay');
        return { uA, uB, o, other };
      };
      const tryAll = async (s) => {
        const before = { lp: lpCount(), att: await nAttempts(s.o.uuid), o: snap(await ord(s.o.uuid)), links: await links(s.o.uuid) };
        const r = {
          none: await req(s.o.uuid, {}),
          wrong: await req(s.o.uuid, { action_token: s.other.order_action_token }),
          forged: await req(s.o.uuid, { action_token: 'oa1.' + 'B'.repeat(43) }),
          crossStore: await req(s.o.uuid, { action_token: OAT('store_002', s.o.uuid) }),
          memberB: await req(s.o.uuid, { member_session: S(s.uB) }),
          wrongPlusB: await req(s.o.uuid, { action_token: s.other.order_action_token, member_session: S(s.uB) }),
        };
        const after = { lp: lpCount(), att: await nAttempts(s.o.uuid), o: snap(await ord(s.o.uuid)), links: await links(s.o.uuid) };
        const st = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v.status]));
        const allRejected = Object.values(r).every((v) => v.status === 403 && v.json && v.json.error === 'ORDER_ACTION_FORBIDDEN');
        const noSide = after.lp.request === before.lp.request && after.att === before.att && JSON.stringify(after.o) === JSON.stringify(before.o) && JSON.stringify(after.links) === JSON.stringify(before.links);
        return { st, allRejected, noSide, before, after };
      };
      const sets = {};
      await step('A1', 'N', async () => {
        const s = await mkSet(1); sets.a1 = s;
        const v = await tryAll(s);
        ok(v.allRejected && v.noSide, 'A1 [API][DB] 訂單剛建立（約 1 分鐘內）：無憑證、別張訂單憑證、偽造憑證、他店憑證、不同會員、錯誤憑證＋不同會員全部 403；金流 Request 0 次、不新增付款嘗試、訂單與登記份數不變', 'N', JSON.stringify(v));
      });
      await step('A2', 'N', async () => {
        const s = await mkSet(2); sets.a2 = s;
        await editDb((db) => { db.run("UPDATE orders SET created_at=datetime(created_at,'-29 minutes') WHERE uuid IN (?,?)", [s.o.uuid, s.other.uuid]); });
        const v = await tryAll(s);
        ok(v.allRejected && v.noSide, 'A2 [API][FX][DB] 訂單建立 29 分鐘（FX 把建立時間往前移）：同一組錯誤證明全部 403；金流 0 次、不新增付款嘗試、訂單與登記份數不變', 'N', JSON.stringify(v));
      });
      await step('A3', 'G', async () => {
        const s = await mkSet(3); sets.a3 = s;
        await editDb((db) => { db.run("UPDATE orders SET created_at=datetime(created_at,'-31 minutes') WHERE uuid IN (?,?)", [s.o.uuid, s.other.uuid]); });
        const v = await tryAll(s);
        ok(v.allRejected && v.noSide, 'A3 [API][FX][DB] 訂單建立超過 30 分鐘：同一組錯誤證明全部 403；金流 0 次、不新增付款嘗試、訂單與登記份數不變', 'G', JSON.stringify(v));
      });
      await step('A4', 'G', async () => {
        // 同一時段的合法證明：本人憑證、相同會員（各一次 Request）
        const out = {};
        for (const k of ['a1', 'a2', 'a3']) {
          const s = sets[k]; if (!s) continue;
          const c0 = lpCount();
          const t = await req(s.o.uuid, { action_token: s.o.order_action_token });
          const m = await req(s.o.uuid, { member_session: S(s.uA) });
          out[k] = { tok: t.status, mem: m.status, d: lpCount().request - c0.request };
        }
        ok(Object.keys(out).length === 3 && Object.values(out).every((x) => x.tok === 200 && x.mem === 200 && x.d === 2),
          'A4 [API] 立即／29 分鐘／超過 30 分鐘：持有本人憑證或以下單會員登入可合法發起付款（各一次 Request）', 'G', JSON.stringify(out));
      });
      await step('A5', 'G', async () => {
        // 匿名顧客：持有建立訂單時取得的憑證即可付款（不強迫註冊）；同單已付款、待核對、已取消仍拒絕（本人授權不能繞過）
        const anon = await order(null, [[P.lp, 1]], 'linepay');
        const ra = await req(anon.uuid, { action_token: anon.order_action_token });
        const paid = await order(U(90), [[P.lp, 1]], 'linepay'); await payWith(paid);
        const rev = await order(U(91), [[P.lp, 1]], 'linepay'); await payWith(rev, null, { confirmMode: 'drop', inquiry: '1150' });
        const can = await order(U(92), [[P.lp, 1]], 'linepay');
        await adm('PATCH', `/api/line-orders/online/${encodeURIComponent((await ord(can.uuid)).id)}/status`, { status: 'cancelled', order_status: 'cancelled' });
        const c0 = lpCount(); const a0 = [await nAttempts(paid.uuid), await nAttempts(rev.uuid), await nAttempts(can.uuid)];
        const rp = await req(paid.uuid, { action_token: paid.order_action_token });
        const rr = await req(rev.uuid, { action_token: rev.order_action_token, member_session: S(U(91)) });
        const rc = await req(can.uuid, { action_token: can.order_action_token });
        const rpn = await req(paid.uuid, {}); const rrn = await req(rev.uuid, {}); const rcn = await req(can.uuid, {});
        const a1 = [await nAttempts(paid.uuid), await nAttempts(rev.uuid), await nAttempts(can.uuid)];
        ok(ra.status === 200 && rp.status === 409 && rr.status === 409 && rr.json.error === 'PAYMENT_UNDER_REVIEW' && rc.status === 409 && [rpn, rrn, rcn].every((x) => x.status === 409 || x.status === 403)
          && lpCount().request === c0.request && JSON.stringify(a0) === JSON.stringify(a1),
        'A5 [API][DB] 匿名顧客持有下單憑證可付款；已付款、待核對、已取消訂單即使有本人憑證／會員仍拒絕（409），無證明也拒絕；金流 0 次、付款嘗試不增加', 'G',
        JSON.stringify({ ra: ra.status, rp: rp.status, rr: [rr.status, rr.json && rr.json.error], rc: rc.status, none: [rpn.status, rrn.status, rcn.status], a0, a1 }));
      });
      await step('A6', 'N', async () => {
        // 付款返回：只有以付款嘗試識別定位的返回才帶本人憑證；舊流程（公開單號＋任意格式交易代碼）不得因能定位訂單就取得憑證
        const o = await order(U(93), [[P.lp, 1]], 'linepay');
        const c0 = lpCount();
        const r = await fetch(`${C.s.base}/api/linepay/confirm?store_id=${STORE}&transactionId=2099${String(Date.now()).slice(-12)}&orderId=${encodeURIComponent(o.order_number)}`, { redirect: 'manual' });
        const loc = r.headers.get('location') || '';
        const good = await payWith(await order(U(94), [[P.lp, 1]], 'linepay'));
        ok(loc && !/order_tok=/.test(loc) && /order_tok=/.test(good.loc) && /linepay=success/.test(good.loc),
          'A6 [API] 付款返回：舊流程返回（只憑公開單號＋交易代碼格式即可定位訂單）不再附本人憑證；本人發起的付款（付款嘗試識別）返回仍附憑證', 'N',
          JSON.stringify({ legacy: loc.replace(/order_tok=[^&]+/, 'order_tok=…').slice(0, 160), good: good.loc.replace(/order_tok=[^&]+/, 'order_tok=…').slice(0, 120), lp: [c0, lpCount()] }));
      });
      await step('A7', 'N', async () => {
        // 「繼續付款」提醒入口（/api/cart-recovery/resume-payment）：會員綁定的提醒憑證之外，同單待核對、已取消也必須拒絕（不建立付款）
        const rows = [];
        const mk = (u, o, tok) => rows.push([tok, STORE, u, '2099-01-01 00:00:00', 'bound', o.uuid, 'recovery_resume', 'payment', 'line_order', '', 'r545c-' + tok]);
        const uR = U(95); const rev = await order(uR, [[P.lp, 1]], 'linepay'); await payWith(rev, null, { confirmMode: 'drop', inquiry: '1150' });
        const uC = U(96); const can = await order(uC, [[P.lp, 1]], 'linepay');
        await adm('PATCH', `/api/line-orders/online/${encodeURIComponent((await ord(can.uuid)).id)}/status`, { status: 'cancelled', order_status: 'cancelled' });
        const uOk = U(97); const okO = await order(uOk, [[P.lp, 1]], 'linepay');
        const tR = 'r545-rec-rev-' + Date.now(); const tC = 'r545-rec-can-' + Date.now(); const tO = 'r545-rec-ok-' + Date.now();
        mk(uR, rev, tR); mk(uC, can, tC); mk(uOk, okO, tO);
        await editDb((db) => { rows.forEach((r) => db.run(`INSERT INTO line_cart_handoff_tokens (token, store_id, line_user_id, expires_at, status, order_id, purpose, resume_type, recovery_page_type, recovery_cart_id, cart_code)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`, r)); });
        const c0 = lpCount(); const a0 = [await nAttempts(rev.uuid), await nAttempts(can.uuid)];
        const x1 = await pub('POST', '/api/cart-recovery/resume-payment', { member_session: S(uR), recovery_token: tR });
        const x2 = await pub('POST', '/api/cart-recovery/resume-payment', { member_session: S(uC), recovery_token: tC });
        const c1 = lpCount(); const a1 = [await nAttempts(rev.uuid), await nAttempts(can.uuid)];
        const x3 = await pub('POST', '/api/cart-recovery/resume-payment', { member_session: S(uOk), recovery_token: tO });
        const x4 = await pub('POST', '/api/cart-recovery/resume-payment', { member_session: S(U(98)), recovery_token: tO });
        ok(x1.json && x1.json.success === false && x2.json && x2.json.success === false && c1.request === c0.request && JSON.stringify(a0) === JSON.stringify(a1)
          && x3.json && x3.json.success === true && lpCount().request === c1.request + 1 && x4.json && x4.json.success === false,
        'A7 [API][FX][DB] 「繼續付款」提醒入口：同單付款待核對、已取消 → 拒絕且不呼叫金流、不新增付款嘗試；正常的本人提醒仍可付款一次；別的會員拿同一提醒憑證被拒', 'N',
        JSON.stringify({ x1: x1.json, x2: x2.json, x3: x3.json && x3.json.success, x4: x4.json, c0, c1, a0, a1 }));
      });
    }

    // ═══════════════════════ CONV：建立紀錄／有效成立／購買者／已付款 ═══════════════════════
    if (want('conv')) await require('./lib/r545-conv')(X);
    // ═══════════════════════ 瀏覽器：首次結帳憑證、詳情加入與重新付款的非同步範圍、分析畫面 ═══════════════════════
    if (want('async') || want('repay') || want('auth') || want('conv')) {
      if (!chromium) { NOT_RUN.push('瀏覽器：playwright 不可用'); ok(false, 'BR0 [BR] 瀏覽器測試工具不可用', 'G'); }
      else await require('./lib/r545-browser')(X);
    }
  } catch (e) {
    H.assert(false, '（群組執行例外）', String(e && e.stack || e).split('\n').slice(0, 5).join(' | '));
  }

  try { await C.s.stop(); } catch {}
  const real = fs.readFileSync(LP.real, 'utf8').split('\n').filter(Boolean).length;
  const unexpected = fs.readFileSync(LP.unexpected, 'utf8').split('\n').filter(Boolean).length;
  const zname = 'Z1 [G] 外部呼叫：真實 LINE／LINE Pay／Sandbox 0 次；未知 LINE Pay 路徑 0 次';
  H.assert(real === 0 && unexpected === 0 && C.mf.real() === 0, zname, JSON.stringify({ real, unexpected, line: C.mf.real(), lp: lpCount() }));
  META[zname] = { cls: 'G' };
  const sm = H.summary();
  const out = { root: H.ROOT, pass: sm.passCount, fail: sm.failCount, lp_calls: lpCount(), not_run: NOT_RUN, shots: SHOT_DIR,
    results: sm.results.map((r) => ({ ok: r.ok, name: r.name, detail: r.ok ? undefined : String(r.detail || '').slice(0, 800) })) };
  if (process.env.R545_RESULT_FILE) fs.writeFileSync(process.env.R545_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗；LINE Pay 替身呼叫 ${JSON.stringify(lpCount())}；未執行：${NOT_RUN.length}`);
  console.log('R545_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
