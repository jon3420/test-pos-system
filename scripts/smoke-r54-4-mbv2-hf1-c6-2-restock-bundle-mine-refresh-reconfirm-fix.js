#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-bundle-mine-refresh-reconfirm-fix.js
// R54.4／MBV2-HF1-C6.2「本人登記刷新接續與一起加入重新確認補修」—— 新驗收
// 同一份腳本、同一組業務斷言：先跑未修改基準（RESTOCK_BUNDLE_LIVE_SNAPSHOT_RECONFIRM_FIX），再跑修正版。
//
// 本人資料刷新一律走「正式接續流程」：頁面呼叫 _pdReloadMine() → _loadMyDemands() 送出 /api/product-demand/mine →
//   成功回應 → _pdReloadMineInner → _refreshAllDemandRows → _pdAfterMine → 一起加入畫面重畫 → _pdBundleEntriesSyncSoon。
//   這些函式、變更比較、_renderDemandBundle、_pdBundleSubmit 都不替換、不改寫。
// 資料來源（如實說明）：
//   [DB]   直接在測試資料庫新增「訂購中」訂單連結（伺服器重新啟動）→ 後端實際算出 訂購中／尚待購買（R1）。
//   [API]  以正式路由新增登記或修改登記份數（伺服器不重啟）（R2、R7）。
//   [CTRL] 受控回應：攔截 /api/product-demand/mine，先向真實後端取得回應，再改寫其中的 reserved_qty／to_buy_qty 後交回頁面
//          （HTTP 200、success:true，經過同一條前台流程）（R3、R5、R6、R10–R13）。另以受控 500 模擬暫時失敗。
// 模擬邊界：LINE 登入為測試替身；LINE Pay 未啟用；外部主機一律攔截；桌面 Chrome 行動裝置模擬，不是真機。
// 時鐘：伺服器、資料庫、瀏覽器同一測試時鐘，固定為台北今天（D）11:00；明日預購為 D+1。
// 環境變數：R580_STEP、R580_SHOT_DIR、R580_RESULT_FILE
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const RealDate = Date;
const TP = (h, m) => { const now = RealDate.now(); const tp = new Date(now + 8 * 3600e3); const cur = tp.getUTCHours() * 3600e3 + tp.getUTCMinutes() * 60e3 + tp.getUTCSeconds() * 1e3 + tp.getUTCMilliseconds(); return String(h * 3600e3 + m * 60e3 - cur); };
if (process.env.C4_CLOCK_OFFSET_MS === undefined) process.env.C4_CLOCK_OFFSET_MS = TP(11, 0);
const OFF = Number(process.env.C4_CLOCK_OFFSET_MS || 0);
require('./lib/c4-test-clock');
const C45 = require('./lib/c45-common');
const { H, STORE, U, sleep } = C45;
let chromium = null; try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }

const SHOT_DIR = process.env.R580_SHOT_DIR || H.tmpDir('r580-shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });
const ok = (cond, name, cls, detail) => H.assert(!!cond, `${name} [${cls}]`, detail);
const STEP_RE = process.env.R580_STEP ? new RegExp(process.env.R580_STEP) : null;
async function step(name, cls, fn) { if (STEP_RE && !STEP_RE.test(name)) return; try { await fn(); } catch (e) { H.assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); } }
const LIB = path.join(__dirname, 'lib');
const CLOCK = path.join(LIB, 'c4-test-clock.js');
const D = H.tmpDir('r580-lp');
const LP = { ctrl: path.join(D, 'ctrl.json'), state: path.join(D, 'state.json'), log: path.join(D, 'calls.jsonl'), real: path.join(D, 'real.txt'), unexpected: path.join(D, 'unexpected.txt') };
fs.writeFileSync(LP.ctrl, '{}'); fs.writeFileSync(LP.state, JSON.stringify({ tx: {} })); fs.writeFileSync(LP.log, ''); fs.writeFileSync(LP.real, ''); fs.writeFileSync(LP.unexpected, '');
const MSPATH = path.join(H.ROOT, 'utils', 'lineMemberSession.js');
const SESS = new Map();
const S = (u) => { if (!SESS.has(u)) SESS.set(u, execFileSync(process.execPath, ['-r', CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString()); return SESS.get(u); };

// A 系列：今日可供應（亦可預購）；B：今日售完、只能預約 D+1
const P = { a1: 941, a2: 942, a3: 943, a5: 944, b3: 945, b5: 946, a6: 947, d6: 948, a7: 949, e7: 950, a8: 951, a9: 952, d9: 953, a10: 954, a11: 955, f12: 956, a13: 957, g13: 958, a14: 959, a15: 960, m16: 939 };
const PRODUCTS = Object.entries(P).map(([k, id], i) => [id, '刷新' + k, i, 'available', { quota: 100, price: 60 + i }]);
const seed = (db) => {
  const set = (k, v) => db.run('INSERT OR REPLACE INTO settings (store_id,key,value) VALUES (?,?,?)', [STORE, k, String(v)]);
  set('line_payment_linepay_enabled', '0');
  db.run("UPDATE products SET line_preorder_enabled=1, line_preorder_daily=2000 WHERE store_id='store_001' AND id BETWEEN 939 AND 960");
  db.run("UPDATE products SET line_quota_sold=100 WHERE store_id='store_001' AND id IN (945,946)"); // B：今日售完
};
const envFor = () => ({ __nodeArgs: ['-r', CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), '-r', path.join(LIB, 'c54-linepay-mock.js')],
  C4_CLOCK_OFFSET_MS: String(OFF), C51_LINEPAY_CTRL: LP.ctrl, C51_LINEPAY_STATE: LP.state, C51_LINEPAY_LOG: LP.log, C51_LINEPAY_REAL: LP.real, C53_LINEPAY_UNEXPECTED: LP.unexpected });

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 本人登記刷新接續與一起加入重新確認 驗收 ══════════');
  console.log('受測程式：' + H.ROOT + '；測試時鐘位移 ' + OFF + ' ms（台北 D 11:00）');
  const C = await C45.boot('r580', { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout', line_order_add_mode: 'detail_first' }, seed, env: envFor() });
  const dbq = async (sql, params) => { await sleep(150); for (let i = 0; ; i++) { let db = null; try { db = await H.openDbFile(C.dbf); return H.q(db, sql, params); } catch (e) { if (i > 5) throw e; await sleep(300); } finally { try { if (db) db.close(); } catch {} } } };
  const editDb = async (fn) => { await C.s.stop(); await sleep(300); try { const db = await H.openDbFile(C.dbf); try { fn(db); H.saveDbFile(db, C.dbf); } finally { db.close(); } } finally { await C.restart(envFor()); C.tok = await H.login(C.s.base, STORE, 'pw001'); } };
  const pub = (m, p, b) => C45.pub(C.s.base, m, p, b);
  const reg = async (u, pid, qty) => { const r = await pub('POST', '/api/product-demand/register', { member_session: S(u), product_id: pid, desired_qty: qty, fulfillment_pref: 'any' }); if (!r.json || !r.json.success) throw new Error('reg ' + pid + ' ' + r.text.slice(0, 200)); };
  const reqSnap = async (u) => dbq('SELECT product_id, desired_qty, fulfillment_pref, status, COALESCE(settled_qty,0) AS s FROM product_demand_requests WHERE store_id=? AND line_user_id=? ORDER BY id', [STORE, u]);
  const pageUrl = () => `${C.s.base}/line-order.html?store_id=${STORE}`;

  const M = {}; for (let i = 1; i <= 16; i++) M[i] = U(150 + i); M.B = U(170);
  await reg(M[1], P.a1, 5);
  await reg(M[2], P.a2, 2);
  await reg(M[3], P.a3, 5); await reg(M[3], P.b3, 5);
  await reg(M[5], P.a5, 5); await reg(M[5], P.b5, 5);
  await reg(M[6], P.a6, 5); await reg(M[6], P.d6, 3);
  await reg(M[7], P.a7, 5);
  await reg(M[8], P.a8, 3);
  await reg(M[9], P.a9, 4); await reg(M[9], P.d9, 2);
  await reg(M[10], P.a10, 5);
  await reg(M[11], P.a11, 5);
  await reg(M[12], P.f12, 2);
  await reg(M[13], P.a13, 5); await reg(M[13], P.g13, 2); await reg(M.B, P.a13, 1);
  await reg(M[14], P.a14, 3);
  await reg(M[15], P.a15, 5);
  await reg(M[16], P.m16, 5);

  if (!chromium) { ok(false, 'BR0 瀏覽器工具不可用', 'G'); }
  else {
    const browser = await chromium.launch(C45.launchOpts());
    const errs = []; const blocked = [];
    const SKEY = 'line_member_session_' + STORE;
    const sessVal = (u) => JSON.stringify({ member_session: S(u), display_name: '測試會員', is_friend: true, expires_at: RealDate.now() + OFF + 6 * 3600e3 });
    const shot = async (page, name) => { try { await page.screenshot({ path: path.join(SHOT_DIR, name) }); } catch (e) {} };
    const until = async (fn, ms = 8000) => { const t0 = RealDate.now(); for (;;) { let v = null; try { v = await fn(); } catch (e) { v = null; } if (v) return v; if (RealDate.now() - t0 > ms) return null; await sleep(150); } };
    const MINE = (rq) => /\/api\/product-demand\/mine(\?|$)/.test(rq.url());
    async function openPage(opts = {}) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      await context.addInitScript((off) => { if (!off) return; const RD = Date; class Dd extends RD { constructor(...a) { if (a.length === 0) super(RD.now() + off); else super(...a); } static now() { return RD.now() + off; } } window.Date = Dd; }, OFF);
      await context.addInitScript(([skey, sess]) => { window.__C54_POLL_MS = 600000; try { if (!sessionStorage.getItem('__r580seed')) { sessionStorage.setItem('__r580seed', '1'); if (sess) localStorage.setItem(skey, sess); } } catch (e) {} }, [SKEY, opts.u ? sessVal(opts.u) : '']);
      const page = await context.newPage();
      const st = { events: [], held: [], hold: null, mut: [], mineMod: null, mineFail: false, mineCalls: 0, mineOk: 0 };
      await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
      await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => { blocked.push(route.request().url().slice(0, 80)); return route.abort(); });
      await page.route(/\/api\//, async (route) => {
        const rq = route.request();
        if (MINE(rq)) st.mineCalls++;
        if (st.hold && st.hold(rq)) { st.held.push({ route, mod: st.mineMod }); return; }
        if (MINE(rq) && st.mineFail) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"success":false}' });
        if (MINE(rq) && st.mineMod) { const fn = st.mineMod; const resp = await route.fetch(); let body = await resp.text(); try { body = JSON.stringify(fn(JSON.parse(body))); } catch (e) {} st.mineOk++; return route.fulfill({ response: resp, body }); }
        if (MINE(rq)) { const resp = await route.fetch(); st.mineOk++; return route.fulfill({ response: resp }); }
        return route.continue();
      });
      page.on('pageerror', (e) => errs.push((opts.tag || 'page') + ':' + e.message));
      page.on('dialog', (dl) => dl.accept());
      page.on('request', (r) => {
        const u = r.url();
        if (/\/api\/product-demand\/(register|subscribe|consent|cancel)/.test(u) && r.method() === 'POST') st.mut.push(u.replace(/^.*\/api\//, ''));
        if (/\/api\/analytics\/events/.test(u) && r.method() === 'POST') { try { const b = JSON.parse(r.postData() || '{}'); st.events.push({ name: b.event_name, pid: Number(b.product_id), qty: Number(b.quantity) }); } catch (e) {} }
      });
      if (opts.mineMod) st.mineMod = opts.mineMod;
      if (opts.holdFromStart) st.hold = MINE;
      await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => typeof openDemandBundleSheet === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {});
      if (!opts.holdFromStart) await page.waitForFunction(() => typeof _pdMineValid === 'function' && _pdMineValid(), null, { timeout: 10000 }).catch(() => {});
      await sleep(1000);
      return { context, page, st };
    }
    const releaseAll = async (A) => { for (const h of A.st.held.splice(0)) { try { if (h.mod) { const resp = await h.route.fetch(); let body = await resp.text(); try { body = JSON.stringify(h.mod(JSON.parse(body))); } catch (e) {} await h.route.fulfill({ response: resp, body }); } else await h.route.continue(); } catch (e) {} } };
    const adds = (A) => A.st.events.filter((e) => e.name === 'add_to_cart');
    const addSum = (A, pid) => adds(A).filter((e) => e.pid === pid).reduce((s, e) => s + e.qty, 0);
    const cartCtx = (A) => A.page.evaluate(() => ({ cart: Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])), mode: currentMode, intent: (typeof _cartDateIntent !== 'undefined' && _cartDateIntent) ? { date: _cartDateIntent.date } : null, pdate: (document.getElementById('pDate') || {}).value || '' }));
    const today = (A) => A.page.evaluate(() => fmtD(twNow()));
    const sheet = (A) => A.page.evaluate(() => {
      const ov = document.getElementById('demandOverlay'); const st = (typeof _demandSheetState !== 'undefined' && _demandSheetState) || null;
      const rows = Array.from(document.querySelectorAll('#demandOverlay .db-row')).map((r) => { const t = r.innerText.replace(/\s+/g, ' '); const m = t.match(/本次可加入 (\d+) 份/); const i = r.querySelector('input'); return { pid: Number(r.dataset.pid), chk: !!(i && i.checked), dis: !!(i && i.disabled), can: m ? Number(m[1]) : 0 }; });
      const sb = document.getElementById('dbSubmit');
      return { shown: !!(ov && ov.classList.contains('show')), view: st ? st.view : null, rows,
        date: ((document.getElementById('dbDate') || {}).dataset || {}).date || null, dateTxt: ((document.getElementById('dbDate') || {}).textContent || '').trim(),
        dateBtns: Array.from(document.querySelectorAll('#demandOverlay .db-date-btn')).map((b) => ({ d: b.dataset.date, on: b.getAttribute('aria-pressed') === 'true' })),
        update: ((document.getElementById('dbUpdate') || {}).innerText || '').replace(/\s+/g, ' '), leave: !!document.getElementById('dbUpdateLeave'),
        submit: sb ? { txt: sb.textContent.trim(), dis: sb.disabled } : null, none: !!document.getElementById('dbNoneAddable'), cont: !!document.getElementById('dbContinueShop'),
        loading: !!document.getElementById('dbLoading'), defer: !!document.getElementById('dbDefer'), cartOpen: !!document.getElementById('cartSheet')?.classList.contains('show'), mineState: _pdMineState };
    });
    const openBundle = async (A) => { await A.page.evaluate(() => openDemandBundleSheet('my_list')); await until(async () => { const v = await sheet(A); return v.shown && v.view === 'bundle' && (v.rows.length || v.none) ? v : null; }, 8000); await sleep(900); return sheet(A); };
    // 正式本人資料刷新（不替換任何前台函式）；回傳刷新結果與這次是否真的收到成功回應
    const refreshMine = async (A) => { const before = A.st.mineOk; const r = await A.page.evaluate(async () => { try { return await _pdReloadMine(); } catch (e) { return 'throw:' + e.message; } }); await sleep(900); return { r, okResponses: A.st.mineOk - before }; };
    const click = async (A, force) => { await A.page.click('#dbSubmit', { timeout: 3000, force: !!force }).catch(() => {}); await sleep(1300); };
    const byPid = (v, pid) => v.rows.find((r) => r.pid === pid) || {};
    const reserve = (pid, n) => (j) => { (j.data || []).forEach((d) => { if (Number(d.product_id) === pid) { const reg = Number(d.registered_qty != null ? d.registered_qty : d.desired_qty) || 0; const settled = Number(d.settled_qty) || 0; const rem = d.remaining_qty != null ? Number(d.remaining_qty) : reg - settled; d.reserved_qty = n; d.to_buy_qty = Math.max(0, rem - n); } }); return j; };
    const both = (...fs) => (j) => fs.reduce((acc, f) => f(acc), j);

    try {
      // ════════════ 情境 A：本人刷新 5→2（測試資料庫：訂購中 3） ════════════
      await step('R1', 'N', async () => {
        const A = await openPage({ u: M[1], tag: 'R1' });
        const v0 = await openBundle(A); const c0 = await cartCtx(A); const r0 = await reqSnap(M[1]);
        await editDb((db) => { const r = H.q1(db, "SELECT request_uuid FROM product_demand_requests WHERE store_id=? AND line_user_id=? AND product_id=? AND status='active'", [STORE, M[1], P.a1]);
          db.run(`INSERT INTO product_demand_order_links (link_uuid, store_id, order_uuid, order_number, product_id, request_uuid, line_user_id, order_qty, applied_qty, state, payment_method, created_at, updated_at)
                  VALUES (?,?,?,?,?,?,?,?,0,'reserved','linepay',datetime('now'),datetime('now'))`, ['00000000-0000-4000-9580-0000000000r1', STORE, '00000000-0000-4000-9580-00000000o0r1', 'R1', P.a1, r.request_uuid, M[1], 3]); });
        const rf = await refreshMine(A);
        const mineQ = await A.page.evaluate((pid) => { const m = _pdMine(pid); return m ? _pdQty(m) : null; }, P.a1);
        const v1 = await sheet(A); const c1 = await cartCtx(A); const a1 = adds(A).length; const r1 = await reqSnap(M[1]);
        await shot(A.page, 'r1_mine_5_to_2_after_refresh.png');
        await click(A);
        const c2 = await cartCtx(A);
        A.ev = { before: { row: byPid(v0, P.a1), update: v0.update, submit: v0.submit, cart: c0.cart }, refresh: rf, mineQ, after: { row: byPid(v1, P.a1), update: v1.update, submit: v1.submit, cart: c1.cart, adds: a1 }, confirmCart: c2, adds: adds(A) };
        ok(byPid(v0, P.a1).can === 5 && rf.r === 'ready' && rf.okResponses >= 1 && mineQ && mineQ.reserved === 3 && mineQ.toBuy === 2 && byPid(v1, P.a1).can === 2 && /供應內容已更新，請確認後再加入/.test(v1.update) && /可加入 5 份 → 2 份/.test(v1.update)
          && /^確認更新後加入/.test((v1.submit || {}).txt || '') && JSON.stringify(c1.cart) === '{}' && a1 === 0 && JSON.stringify(r0) === JSON.stringify(r1) && c2.cart[P.a1] === 2 && addSum(A, P.a1) === 2,
          'R1 [BR][DB] 情境 A：正式本人資料刷新成功（後端訂購中 3、尚待購買 2）→ 畫面 2 份＋變更摘要＋「確認更新後加入」；確認前購物車不變、無事件、登記不變；確認後加入 2 份', 'N', JSON.stringify(A.ev));
        await A.context.close();
      });
      await step('R2', 'N', async () => {
        const A = await openPage({ u: M[2], tag: 'R2' });
        const v0 = await openBundle(A);
        await reg(M[2], P.a2, 5); // 正式路由修改登記份數（伺服器不重啟）
        const rf = await refreshMine(A);
        const v1 = await sheet(A); const c1 = await cartCtx(A);
        await click(A);
        const c2 = await cartCtx(A);
        ok(byPid(v0, P.a2).can === 2 && rf.okResponses >= 1 && byPid(v1, P.a2).can === 5 && /可加入 2 份 → 5 份/.test(v1.update) && JSON.stringify(c1.cart) === '{}' && c2.cart[P.a2] === 5 && addSum(A, P.a2) === 5,
          'R2 [BR][API] 本人刷新 2→5：不自動多加；顯示摘要後明確確認才依顯示內容加入 5 份', 'N', JSON.stringify({ v0: byPid(v0, P.a2), v1: { row: byPid(v1, P.a2), update: v1.update, submit: v1.submit }, c1, c2, adds: adds(A) }));
        await A.context.close();
      });
      // ════════════ 情境 B：顧客選今日 A；A 全部轉訂購中、明日 B 仍可買 ════════════
      let r3page = null;
      await step('R3', 'N', async () => {
        const A = await openPage({ u: M[3], tag: 'R3' }); r3page = A;
        const td = await today(A);
        await openBundle(A);
        await A.page.click(`.db-date-btn[data-date="${td}"]`).catch(() => {}); await sleep(700);
        const v0 = await sheet(A); const c0 = await cartCtx(A);
        await shot(A.page, 'r3_before_refresh_today_A.png');
        A.st.mineMod = reserve(P.a3, 5);
        const rf = await refreshMine(A);
        const v1 = await sheet(A); const c1 = await cartCtx(A);
        await shot(A.page, 'r3_after_refresh.png');
        await click(A, true); // 一般點擊（含停用時強制點擊）
        const v2 = await sheet(A); const c2 = await cartCtx(A);
        A.td = td;
        A.ev = { before: { date: v0.date, dateBtns: v0.dateBtns, rows: v0.rows, update: v0.update, submit: v0.submit, cart: c0 }, refresh: rf,
          after: { date: v1.date, dateTxt: v1.dateTxt, rows: v1.rows, update: v1.update, submit: v1.submit, cart: c1 }, afterClick: { shown: v2.shown, cart: c2, adds: adds(A) } };
        ok(v0.dateBtns.some((b) => b.d === td && b.on) && byPid(v0, P.a3).chk && !byPid(v0, P.b3).chk && rf.okResponses >= 1
          && !byPid(v1, P.b3).chk && /原供應日期 .* 已無法加入/.test(v1.update) && /現在可加入 5 份（未自動勾選）/.test(v1.update) && !!(v1.submit && v1.submit.dis)
          && JSON.stringify(c2.cart) === '{}' && !c2.intent && adds(A).length === 0,
          'R3 [BR][CTRL] 情境 B：顧客選今日、只勾 A；本人刷新後 A 全部訂購中、B 明日可買 → B 不被自動勾選、說明原日期不可用與 B 可加入（未勾選）、加入按鈕停用；一般點擊不加入任何商品、date_intent 不變', 'N', JSON.stringify(A.ev));
      });
      await step('R4', 'G', async () => {
        const A = r3page; if (!A) throw new Error('R3 未執行');
        await A.page.evaluate((pid) => { const c = document.querySelector(`#demandOverlay .db-chk[data-pid="${pid}"]`); if (c && !c.checked) c.click(); }, P.b3); await sleep(300);
        const v = await sheet(A);
        await click(A);
        const c = await cartCtx(A);
        ok(byPid(v, P.b3).chk && v.date && v.date > A.td && c.cart[P.b3] === 5 && !c.cart[P.a3] && c.intent && c.intent.date === v.date && addSum(A, P.b3) === 5,
          'R4 [BR] 顧客明確勾選 B 並確認明日：購物車 B 5 份、date_intent 與畫面日期（D+1）一致，A 不加入', 'G', JSON.stringify({ screen: { date: v.date, dateTxt: v.dateTxt, rows: v.rows, submit: v.submit }, cart: c, adds: adds(A) }));
        await A.context.close();
      });
      await step('R5', 'N', async () => {
        const A = await openPage({ u: M[5], tag: 'R5' });
        const td = await today(A);
        await openBundle(A);
        await A.page.click(`.db-date-btn[data-date="${td}"]`).catch(() => {}); await sleep(700);
        A.st.mineMod = reserve(P.a5, 5);
        await refreshMine(A);
        const v1 = await sheet(A);
        await A.page.click('#dbUpdateLeave').catch(() => {}); await sleep(500);
        const v2 = await sheet(A); const c = await cartCtx(A); const r = await reqSnap(M[5]);
        ok(/原供應日期 .* 已無法加入/.test(v1.update) && /目前可加入/.test(v1.update) && v1.leave && !byPid(v1, P.b5).chk && !v2.shown && JSON.stringify(c.cart) === '{}' && !c.intent && r.length === 2 && r.every((x) => x.status === 'active'),
          'R5 [BR][CTRL] 原日期失效：提示原日期不可用並列出有效日期，不換日加入；「先不加入，繼續選購」關閉畫面，購物車、date_intent、登記不變', 'N', JSON.stringify({ v1: { update: v1.update, rows: v1.rows, submit: v1.submit, leave: v1.leave }, v2: v2.shown, c, r }));
        await A.context.close();
      });
      await step('R6', 'N', async () => {
        const A = await openPage({ u: M[6], tag: 'R6' });
        await openBundle(A);
        await A.page.evaluate((pid) => { const c = document.querySelector(`#demandOverlay .db-chk[data-pid="${pid}"]`); if (c && c.checked) c.click(); }, P.d6); await sleep(300);
        const v0 = await sheet(A);
        A.st.mineMod = reserve(P.a6, 1);
        await refreshMine(A);
        const v1 = await sheet(A);
        ok(byPid(v0, P.a6).chk && !byPid(v0, P.d6).chk && byPid(v1, P.a6).chk && byPid(v1, P.a6).can === 4 && !byPid(v1, P.d6).chk && /可加入 5 份 → 4 份/.test(v1.update),
          'R6 [BR][CTRL] 原勾選仍有效（A 5→4）保留勾選並說明；顧客取消勾選的 D 更新後仍不勾選', 'N', JSON.stringify({ v0: v0.rows, v1: { rows: v1.rows, update: v1.update } }));
        await A.context.close();
      });
      await step('R7', 'N', async () => {
        const A = await openPage({ u: M[7], tag: 'R7' });
        const v0 = await openBundle(A);
        await reg(M[7], P.e7, 2); // 新登記（正式路由）
        await refreshMine(A);
        const v1 = await sheet(A);
        ok(byPid(v0, P.a7).chk && !v0.rows.some((r) => r.pid === P.e7) && byPid(v1, P.e7).can === 2 && !byPid(v1, P.e7).chk && byPid(v1, P.a7).chk && /現在可加入 2 份（未自動勾選）/.test(v1.update),
          'R7 [BR][API] 新登記出現：不自動勾選並說明；原勾選保留', 'N', JSON.stringify({ v0: v0.rows, v1: { rows: v1.rows, update: v1.update } }));
        await A.context.close();
      });
      await step('R8', 'G', async () => {
        const A = await openPage({ u: M[8], tag: 'R8', holdFromStart: true });
        await A.page.evaluate(() => openDemandBundleSheet('my_list')); await sleep(700);
        const v0 = await sheet(A);
        A.st.hold = null; await releaseAll(A); await sleep(1500);
        const v1 = await sheet(A);
        await click(A);
        const c = await cartCtx(A);
        ok(v0.shown && v0.loading && v1.shown && byPid(v1, P.a8).chk && byPid(v1, P.a8).can === 3 && !v1.update && /^將勾選商品加入購物車/.test((v1.submit || {}).txt || '') && c.cart[P.a8] === 3,
          'R8 [BR] 第一次本人資料到達：從「正在確認」正常顯示第一份清單（預設勾選），不誤判為變更、不多確認步驟；一次點擊加入', 'G', JSON.stringify({ v0: { loading: v0.loading }, v1: { rows: v1.rows, update: v1.update, submit: v1.submit }, c }));
        await A.context.close();
      });
      await step('R9', 'G', async () => {
        const A = await openPage({ u: M[9], tag: 'R9' });
        await openBundle(A);
        await A.page.evaluate((pid) => { const c = document.querySelector(`#demandOverlay .db-chk[data-pid="${pid}"]`); if (c && c.checked) c.click(); }, P.d9); await sleep(300);
        const v0 = await sheet(A);
        const rf1 = await refreshMine(A); const rf2 = await refreshMine(A);
        const v1 = await sheet(A);
        ok(rf1.okResponses >= 1 && rf2.okResponses >= 1 && !v1.update && JSON.stringify(v1.rows) === JSON.stringify(v0.rows) && v1.submit && v0.submit && v1.submit.txt === v0.submit.txt,
          'R9 [BR] 相同本人資料重複到達兩次：不增加提示、不重設勾選（顧客取消的 D 仍不勾）', 'G', JSON.stringify({ v0: v0.rows, v1: { rows: v1.rows, update: v1.update, submit: v1.submit } }));
        await A.context.close();
      });
      await step('R10', 'N', async () => {
        const A = await openPage({ u: M[10], tag: 'R10' });
        await openBundle(A);
        A.st.mineMod = reserve(P.a10, 3);
        await refreshMine(A);
        const v1 = await sheet(A);
        await refreshMine(A); // 同一份（已改變的）資料再次到達
        const v2 = await sheet(A);
        await click(A);
        const c = await cartCtx(A);
        ok(/5 份 → 2 份/.test(v1.update) && /5 份 → 2 份/.test(v2.update) && /^確認更新後加入/.test((v2.submit || {}).txt || '') && byPid(v2, P.a10).chk && c.cart[P.a10] === 2,
          'R10 [BR][CTRL] 待確認期間再次收到相同回應：變更提示與「確認更新後加入」仍保留；確認後加入 2 份', 'N', JSON.stringify({ v1: { update: v1.update, submit: v1.submit }, v2: { update: v2.update, submit: v2.submit, rows: v2.rows }, c }));
        await A.context.close();
      });
      await step('R11', 'N', async () => {
        const A = await openPage({ u: M[11], tag: 'R11' });
        await openBundle(A);
        A.st.mineMod = reserve(P.a11, 3);
        await refreshMine(A);
        const v1 = await sheet(A);
        A.st.mineMod = reserve(P.a11, 4); // 確認前又改變
        await refreshMine(A);
        const v2 = await sheet(A); const c2 = await cartCtx(A);
        await click(A);
        const c3 = await cartCtx(A);
        ok(/5 份 → 2 份/.test(v1.update) && byPid(v2, P.a11).can === 1 && /2 份 → 1 份/.test(v2.update) && JSON.stringify(c2.cart) === '{}' && c3.cart[P.a11] === 1 && addSum(A, P.a11) === 1,
          'R11 [BR][CTRL] 確認前本人資料又改變（2→1）：再次更新摘要，不沿用前一次確認；確認後只加入最後顯示的 1 份', 'N', JSON.stringify({ v1: v1.update, v2: { update: v2.update, row: byPid(v2, P.a11) }, c2, c3, adds: adds(A) }));
        await A.context.close();
      });
      await step('R12', 'G', async () => {
        const A = await openPage({ u: M[12], tag: 'R12' });
        await openBundle(A);
        A.st.mineMod = reserve(P.f12, 2);
        await refreshMine(A);
        const v1 = await sheet(A); const c = await cartCtx(A); const r = await reqSnap(M[12]);
        const reason = await A.page.evaluate(() => ((document.getElementById('dbEmpty') || document.getElementById('dbNoneAddable') || {}).textContent || '').trim());
        ok(v1.shown && v1.rows.length === 0 && !v1.submit && reason.length > 0 && JSON.stringify(c.cart) === '{}' && r.length === 1 && r[0].status === 'active',
          'R12 [BR][CTRL] 本人刷新後全部已訂購中（不可加入）：沿用既有原因說明（#dbEmpty／#dbNoneAddable），不顯示無法操作的清單或加入按鈕；購物車不變、登記保留', 'G', JSON.stringify({ v1, reason, r }));
        await A.context.close();
      });
      await step('R13', 'N', async () => {
        const res = {};
        // (a) 關閉後的舊回應不重開畫面
        let A = await openPage({ u: M[13], tag: 'R13a' });
        await openBundle(A);
        A.st.hold = MINE; A.st.mineMod = reserve(P.a13, 3);
        const p1 = A.page.evaluate(() => _pdReloadMine().catch(() => {}));
        await until(async () => A.st.held.length > 0, 5000);
        await A.page.evaluate(() => closeDemandSheet()); await sleep(200);
        A.st.hold = null; await releaseAll(A); await p1; await sleep(800);
        res.a = await sheet(A);
        await A.context.close();
        // (b) 上一張畫面有待確認的變更、且有讀取尚未回來 → 關閉並重開 → 該回應晚到：新畫面不沿用上一張的提示或確認狀態
        //     （_pdReloadMine 會合併進行中的讀取，重開的畫面等待同一份回應；回應內容與上一張畫面最後顯示的相同）
        A = await openPage({ u: M[13], tag: 'R13b' });
        await openBundle(A);
        A.st.mineMod = reserve(P.a13, 3); await refreshMine(A);
        const vb1 = await sheet(A);
        A.st.hold = MINE;
        const p2 = A.page.evaluate(() => _pdReloadMine().catch(() => {}));
        await until(async () => A.st.held.length > 0, 5000);
        await A.page.evaluate(() => closeDemandSheet()); await sleep(200);
        await A.page.evaluate(() => openDemandBundleSheet('my_list')); await sleep(900);
        const vb2 = await sheet(A);
        A.st.hold = null; await releaseAll(A); await p2; await sleep(900);
        const vb3 = await sheet(A);
        res.b = { pending: vb1.update, reopened: { rows: vb2.rows, update: vb2.update }, v1: vb3, v0: { rows: vb2.rows } };
        A.st.mineMod = null;
        await A.context.close();
        // (c) 待確認（A）→ 換成 B → B→A：不沿用快照、勾選或確認
        A = await openPage({ u: M[13], tag: 'R13c' });
        await openBundle(A);
        A.st.mineMod = reserve(P.a13, 3); await refreshMine(A);
        const vPend = await sheet(A);
        A.st.mineMod = null;
        await A.page.evaluate(([sk, v]) => { localStorage.setItem(sk, v); window.dispatchEvent(new Event('focus')); }, [SKEY, sessVal(M.B)]); await sleep(2500);
        const vB = await sheet(A);
        await A.page.evaluate(([sk, v]) => { localStorage.setItem(sk, v); window.dispatchEvent(new Event('focus')); }, [SKEY, sessVal(M[13])]); await sleep(2500);
        const vA2 = await sheet(A);
        await click(A);
        res.c = { pend: vPend.update, B: { rows: vB.rows, update: vB.update }, A2: { rows: vA2.rows, update: vA2.update, submit: vA2.submit }, cart: (await cartCtx(A)).cart };
        await A.context.close();
        // (d) 暫時失敗（受控 500）與讀取中：不推定沒有登記、不清除快照；之後有效資料仍與原畫面比較
        A = await openPage({ u: M[13], tag: 'R13d' });
        await openBundle(A);
        await A.page.evaluate((pid) => { const c = document.querySelector(`#demandOverlay .db-chk[data-pid="${pid}"]`); if (c && c.checked) c.click(); }, P.g13); await sleep(300);
        const vPre = await sheet(A);
        A.st.mineFail = true; const rfFail = await refreshMine(A); A.st.mineFail = false;
        const vFail = await sheet(A);
        await A.page.evaluate(() => { _pdMineState = 'loading'; _renderDemandBundle(); }); // 與畫面「重新載入」按鈕相同的處理
        const vLoad = await sheet(A);
        A.st.mineMod = reserve(P.a13, 3); await refreshMine(A);
        const vAfter = await sheet(A);
        res.d = { pre: vPre.rows, fail: { r: rfFail.r, rows: vFail.rows, update: vFail.update }, loading: vLoad.loading, after: { rows: vAfter.rows, update: vAfter.update }, cart: (await cartCtx(A)).cart };
        await A.context.close();
        ok(!res.a.shown
          && /5 份 → 2 份/.test(res.b.pending) && !res.b.reopened.update && res.b.v1.shown && !res.b.v1.update && byPid(res.b.v1, P.a13).can === 2 && /^將勾選商品加入購物車/.test((res.b.v1.submit || {}).txt || '')
          && /5 份 → 2 份/.test(res.c.pend) && !res.c.B.update && !res.c.A2.update && /^將勾選商品加入購物車/.test((res.c.A2.submit || {}).txt || '') && byPid(res.c.A2, P.a13).can === 5 && res.c.cart[P.a13] === 5
          && !res.d.fail.update && JSON.stringify(res.d.fail.rows) === JSON.stringify(res.d.pre) && byPid(res.d.fail, P.a13).can === 5 && !byPid(res.d.fail, P.g13).chk
          && res.d.loading && /5 份 → 2 份/.test(res.d.after.update) && !byPid(res.d.after, P.g13).chk && byPid(res.d.after, P.a13).chk && JSON.stringify(res.d.cart) === '{}',
          'R13 [BR][CTRL] 關閉後舊回應不重開；有待確認變更時關閉重開、讀取晚到，新畫面不沿用上一張的提示或確認；待確認中 A→B→A 不沿用提示或確認（回到 A 依新畫面一次加入）；暫時失敗與讀取中不推定沒有登記、不清除原畫面，之後的有效資料仍提示變更並保持顧客取消的勾選', 'N', JSON.stringify(res));
      });
      await step('R14', 'G', async () => {
        const A = await openPage({ u: M[14], tag: 'R14' });
        const v0 = await openBundle(A);
        await refreshMine(A);
        const v1 = await sheet(A);
        await click(A);
        const c = await cartCtx(A); const v2 = await sheet(A);
        ok(!v1.update && /^將勾選商品加入購物車/.test((v1.submit || {}).txt || '') && c.cart[P.a14] === 3 && addSum(A, P.a14) === 3 && !v2.shown,
          'R14 [BR] 本人資料刷新但沒有任何變動：一次點擊正常加入，沒有多出確認步驟', 'G', JSON.stringify({ v0: v0.rows, v1: { update: v1.update, submit: v1.submit }, c }));
        await A.context.close();
      });
      await step('R15', 'G', async () => { // 初版標為 N；基準實測已符合（資料完整性），依規則列為既有行為
        const A = await openPage({ u: M[15], tag: 'R15' });
        const r0 = await reqSnap(M[15]);
        await openBundle(A);
        const c0 = await cartCtx(A);
        A.st.mineMod = reserve(P.a15, 2); await refreshMine(A);       // 5→3：提示
        A.st.mineMod = reserve(P.a15, 1); await refreshMine(A);       // 3→4：再提示
        const mid = { cart: await cartCtx(A), adds: adds(A).length, mut: A.st.mut.length, r: await reqSnap(M[15]) };
        await click(A);
        const end = { cart: await cartCtx(A), adds: adds(A), r: await reqSnap(M[15]) };
        ok(JSON.stringify(mid.cart) === JSON.stringify(c0) && mid.adds === 0 && mid.mut === 0 && JSON.stringify(mid.r) === JSON.stringify(r0) && JSON.stringify(end.r) === JSON.stringify(r0)
          && end.cart.cart[P.a15] === 4 && end.adds.length === 1 && end.adds[0].qty === 4 && A.st.mut.length === 0,
          'R15 [BR][DB] 刷新、提示、再提示期間：購物車、方式、日期、登記、加購事件都不變，也不送出登記異動；確認加入 4 份後只記錄 1 次加購事件', 'G', JSON.stringify({ c0, mid, end }));
        await A.context.close();
      });
      await step('R16', 'G', async () => {
        // 菜單資料更新後的既有同步（上一輪），與本人資料刷新分開驗證
        const A = await openPage({ u: M[16], tag: 'R16' });
        const v0 = await openBundle(A);
        await editDb((db) => db.run('UPDATE products SET line_quota_daily=100, line_quota_sold=98 WHERE store_id=? AND id=?', [STORE, P.m16]));
        await A.page.evaluate(async (id) => { try { await _c62RefreshMenuForAdd(id, 5000); } catch (e) {} }, P.m16); await sleep(1000);
        const v1 = await sheet(A); const c1 = await cartCtx(A);
        await click(A);
        const c2 = await cartCtx(A);
        ok(byPid(v0, P.m16).can === 5 && byPid(v1, P.m16).can === 2 && /可加入 5 份 → 2 份/.test(v1.update) && JSON.stringify(c1.cart) === '{}' && c2.cart[P.m16] === 2,
          'R16 [BR][DB] 菜單資料更新後的既有同步：額度 5→2 顯示摘要、確認前不加入、確認後加入 2 份', 'G', JSON.stringify({ v0: byPid(v0, P.m16), v1: { row: byPid(v1, P.m16), update: v1.update }, c1, c2 }));
        await A.context.close();
      });
    } catch (e) { H.assert(false, '（群組執行例外）', String(e && e.stack || e).split('\n').slice(0, 5).join(' | ')); }
    const ext = Array.from(new Set(blocked.map((u) => u.replace(/^(https?:\/\/[^/]+).*/, '$1'))));
    ok(errs.length === 0, `BZ [BR] 前台沒有 JavaScript 錯誤（外部主機皆被攔截：${ext.join('、') || '無'}）`, 'G', JSON.stringify(errs.slice(0, 5)));
    await browser.close();
  }
  try { await C.s.stop(); } catch {}
  const real = fs.readFileSync(LP.real, 'utf8').split('\n').filter(Boolean).length;
  const unexpected = fs.readFileSync(LP.unexpected, 'utf8').split('\n').filter(Boolean).length;
  H.assert(real === 0 && unexpected === 0 && C.mf.real() === 0, 'Z1 [G] 外部呼叫：真實 LINE／LINE Pay／Sandbox 0 次', JSON.stringify({ real, unexpected, line: C.mf.real() }));
  const sm = H.summary();
  const out = { root: H.ROOT, clock_offset_ms: OFF, pass: sm.passCount, fail: sm.failCount, shots: SHOT_DIR, results: sm.results.map((r) => ({ ok: r.ok, name: r.name, detail: String(r.detail || '').slice(0, 5000) })) };
  if (process.env.R580_RESULT_FILE) fs.writeFileSync(process.env.R580_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R580_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
