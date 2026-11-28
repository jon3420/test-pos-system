#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-bundle-live-snapshot-reconfirm-fix.js
// R54.4／MBV2-HF1-C6.2「一起加入畫面同步與送出前重新確認補修」—— 新驗收
// 同一份腳本、同一組業務斷言：先跑未修改基準（RESTOCK_DETAIL_NOTIFY_QTY_CAPSULE_BUNDLE_AVAILABILITY_FIX），再跑修正版。
//
// 測試層級：[BR] 本機 Chrome（Playwright）實際點擊；[DB] 直接讀資料庫檔；[API] 正式 HTTP 路由（隔離資料庫）
// 分類：N＝本輪缺口（基準應失敗）；G＝既有正常行為（兩版都應通過）。
// 資料變更方式（如實說明）：
//   - 額度、販售狀態、取餐方式支援：直接修改測試資料庫的商品欄位（伺服器重新啟動），頁面再以既有的
//     「商品詳情加入前最新菜單讀取」_c62RefreshMenuForAdd 取得最新菜單（正式前台程式路徑，會排程畫面同步）。
//   - 「略過一般畫面同步、直接按舊按鈕」：取得最新菜單期間暫時把 _pdBundleEntriesSyncSoon 換成空函式（只停用同步排程，
//     其餘程式不變），之後立即還原，再按畫面上的舊按鈕。這是測試注入，用來模擬「資料已進入頁面、同步尚未執行」。
//   - 資料排序：直接把頁面內商品陣列與本人登記陣列反轉後執行同步（注入）。
// 模擬邊界：LINE 登入為測試替身；LINE Pay 未啟用；外部主機一律攔截；桌面 Chrome 行動裝置模擬，不是真機。
// 時鐘：伺服器、資料庫與瀏覽器使用同一測試時鐘，固定為「今天 11:00（台北）」（C4_CLOCK_OFFSET_MS 可覆寫）。
// 環境變數：R570_STEP（步驟名稱正規式）、R570_SHOT_DIR、R570_RESULT_FILE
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

const SHOT_DIR = process.env.R570_SHOT_DIR || H.tmpDir('r570-shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });
const ok = (cond, name, cls, detail) => H.assert(!!cond, `${name} [${cls}]`, detail);
const STEP_RE = process.env.R570_STEP ? new RegExp(process.env.R570_STEP) : null;
async function step(name, cls, fn) { if (STEP_RE && !STEP_RE.test(name)) return; try { await fn(); } catch (e) { H.assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); } }
const LIB = path.join(__dirname, 'lib');
const CLOCK = path.join(LIB, 'c4-test-clock.js');
const D = H.tmpDir('r570-lp');
const LP = { ctrl: path.join(D, 'ctrl.json'), state: path.join(D, 'state.json'), log: path.join(D, 'calls.jsonl'), real: path.join(D, 'real.txt'), unexpected: path.join(D, 'unexpected.txt') };
fs.writeFileSync(LP.ctrl, '{}'); fs.writeFileSync(LP.state, JSON.stringify({ tx: {} })); fs.writeFileSync(LP.log, ''); fs.writeFileSync(LP.real, ''); fs.writeFileSync(LP.unexpected, '');
const MSPATH = path.join(H.ROOT, 'utils', 'lineMemberSession.js');
const SESS = new Map();
const S = (u) => { if (!SESS.has(u)) SESS.set(u, execFileSync(process.execPath, ['-r', CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString()); return SESS.get(u); };

// 商品：每個情境使用自己的商品，互不干擾
const P = { q52: 961, q25: 962, tmr: 963, md1: 964, md2: 965, mode: 966, dir: 967, again: 968, same: 969, k1: 970, k2: 971, k3: 972, none: 973, dd1: 974, dd2: 975, cc: 976, plain: 977, life: 978, o1: 979, o2: 980 };
const PRODUCTS = Object.entries(P).map(([k, id], i) => [id, '驗收' + k, i, k === 'k3' ? 'paused' : 'available', { quota: 100, price: 50 + i }]);
const seed = (db) => {
  const set = (k, v) => db.run('INSERT OR REPLACE INTO settings (store_id,key,value) VALUES (?,?,?)', [STORE, k, String(v)]);
  set('line_payment_linepay_enabled', '0');
  db.run("UPDATE products SET line_preorder_enabled=0, line_preorder_daily=0 WHERE store_id='store_001' AND id BETWEEN 961 AND 980");
  // 有預購（下個營業日）的商品
  db.run("UPDATE products SET line_preorder_enabled=1, line_preorder_daily=2000 WHERE store_id='store_001' AND id IN (963,964,965,974,975)");
  // 今日已售完、只能預約下個營業日
  db.run("UPDATE products SET line_quota_sold=100 WHERE store_id='store_001' AND id IN (965,975)");
  // 起始剩餘額度 2
  db.run("UPDATE products SET line_quota_sold=98 WHERE store_id='store_001' AND id=962");
};
const envFor = () => ({ __nodeArgs: ['-r', CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), '-r', path.join(LIB, 'c54-linepay-mock.js')],
  C4_CLOCK_OFFSET_MS: String(OFF), C51_LINEPAY_CTRL: LP.ctrl, C51_LINEPAY_STATE: LP.state, C51_LINEPAY_LOG: LP.log, C51_LINEPAY_REAL: LP.real, C53_LINEPAY_UNEXPECTED: LP.unexpected });

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 一起加入畫面同步與送出前重新確認 驗收 ══════════');
  console.log('受測程式：' + H.ROOT + '；測試時鐘位移 ' + OFF + ' ms（台北今天 11:00）');
  const C = await C45.boot('r570', { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout', line_order_add_mode: 'detail_first' }, seed, env: envFor() });
  const dbq = async (sql, params) => { await sleep(150); for (let i = 0; ; i++) { let db = null; try { db = await H.openDbFile(C.dbf); return H.q(db, sql, params); } catch (e) { if (i > 5) throw e; await sleep(300); } finally { try { if (db) db.close(); } catch {} } } };
  const editDb = async (fn) => { await C.s.stop(); await sleep(300); try { const db = await H.openDbFile(C.dbf); try { fn(db); H.saveDbFile(db, C.dbf); } finally { db.close(); } } finally { await C.restart(envFor()); C.tok = await H.login(C.s.base, STORE, 'pw001'); } };
  const setProd = (pid, fields) => editDb((db) => { for (const [k, v] of Object.entries(fields)) db.run(`UPDATE products SET ${k}=? WHERE store_id=? AND id=?`, [v, STORE, pid]); });
  const remain = (pid, n) => setProd(pid, { line_quota_daily: 100, line_quota_sold: 100 - n });
  const pub = (m, p, b) => C45.pub(C.s.base, m, p, b);
  const reg = async (u, pid, qty) => { const r = await pub('POST', '/api/product-demand/register', { member_session: S(u), product_id: pid, desired_qty: qty, fulfillment_pref: 'any' }); if (!r.json || !r.json.success) throw new Error('reg ' + pid + ' ' + r.text.slice(0, 200)); };
  const reqSnap = async (u) => dbq('SELECT product_id, desired_qty, fulfillment_pref, status, COALESCE(settled_qty,0) AS s FROM product_demand_requests WHERE store_id=? AND line_user_id=? ORDER BY id', [STORE, u]);
  const pageUrl = () => `${C.s.base}/line-order.html?store_id=${STORE}`;

  const uS16 = U(118); const uS1 = U(101), uS2 = U(102), uS3 = U(103), uS5 = U(105), uS6 = U(106), uS7 = U(107), uS8 = U(108), uS9 = U(109), uS10 = U(110), uS11 = U(111), uS12 = U(112), uS13 = U(113), uS14 = U(114), uL = U(115), uLB = U(116), uOrd = U(117);
  await reg(uS1, P.q52, 5); await reg(uS2, P.q25, 5); await reg(uS3, P.tmr, 5);
  await reg(uS5, P.md1, 4); await reg(uS5, P.md2, 3);
  await reg(uS6, P.mode, 3); await reg(uS7, P.dir, 5); await reg(uS8, P.again, 5); await reg(uS9, P.same, 3);
  await reg(uOrd, P.o1, 2); await reg(uOrd, P.o2, 3);
  await reg(uS11, P.k1, 5); await reg(uS11, P.k2, 2); await reg(uS11, P.k3, 2);
  await reg(uS12, P.none, 2); await reg(uS13, P.dd1, 2); await reg(uS13, P.dd2, 2); await reg(uS14, P.cc, 5);
  await reg(uL, P.life, 5); await reg(uLB, P.life, 1); await reg(uS16, P.life, 5);

  if (!chromium) { ok(false, 'BR0 瀏覽器工具不可用', 'G'); }
  else {
    const browser = await chromium.launch(C45.launchOpts());
    const errs = []; const blocked = [];
    const SKEY = 'line_member_session_' + STORE, CKEY = 'line_order_cart_' + STORE;
    const sessVal = (u) => JSON.stringify({ member_session: S(u), display_name: '測試會員', is_friend: true, expires_at: RealDate.now() + OFF + 6 * 3600e3 }) // R54.4 RBMR：與瀏覽器測試時鐘一致（夜間執行時位移為正）;
    const shot = async (page, name) => { try { await page.screenshot({ path: path.join(SHOT_DIR, name) }); } catch (e) {} };
    const until = async (fn, ms = 8000) => { const t0 = RealDate.now(); for (;;) { let v = null; try { v = await fn(); } catch (e) { v = null; } if (v) return v; if (RealDate.now() - t0 > ms) return null; await sleep(150); } };
    async function openPage(opts = {}) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      await context.addInitScript((off) => { // 與伺服器相同的測試時鐘
        if (!off) return; const RD = Date; class Dd extends RD { constructor(...a) { if (a.length === 0) super(RD.now() + off); else super(...a); } static now() { return RD.now() + off; } } window.Date = Dd;
      }, OFF);
      await context.addInitScript(([skey, sess, ckey, cartv]) => {
        window.__C54_POLL_MS = 600000;
        try { if (!sessionStorage.getItem('__r570seed')) { sessionStorage.setItem('__r570seed', '1'); if (sess) localStorage.setItem(skey, sess); if (cartv) localStorage.setItem(ckey, cartv); } } catch (e) {}
      }, [SKEY, opts.u ? sessVal(opts.u) : '', CKEY, opts.cart || '']);
      const page = await context.newPage();
      const st = { events: [], held: [], hold: null, mut: [] };
      await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
      await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => { blocked.push(route.request().url().slice(0, 80)); return route.abort(); });
      await page.route(/\/api\//, async (route) => { const rq = route.request(); if (st.hold && st.hold(rq)) { st.held.push(route); return; } return route.continue(); });
      page.on('pageerror', (e) => errs.push((opts.tag || 'page') + ':' + e.message));
      page.on('dialog', (dl) => dl.accept());
      page.on('request', (r) => {
        const u = r.url();
        if (/\/api\/product-demand\/(register|subscribe|consent|cancel)/.test(u) && r.method() === 'POST') st.mut.push(u.replace(/^.*\/api\//, ''));
        if (/\/api\/analytics\/events/.test(u) && r.method() === 'POST') { try { const b = JSON.parse(r.postData() || '{}'); st.events.push({ name: b.event_name, pid: Number(b.product_id), qty: Number(b.quantity) }); } catch (e) {} }
      });
      await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => typeof openDemandBundleSheet === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {});
      await page.waitForFunction(() => typeof _pdMineValid === 'function' && _pdMineValid(), null, { timeout: 10000 }).catch(() => {});
      await sleep(1200);
      return { context, page, st };
    }
    const release = async (A) => { for (const h of A.st.held.splice(0)) { try { await h.continue(); } catch (e) {} } };
    const adds = (A) => A.st.events.filter((e) => e.name === 'add_to_cart');
    const addSum = (A, pid) => adds(A).filter((e) => e.pid === pid).reduce((s, e) => s + e.qty, 0);
    const cartQ = (A) => A.page.evaluate(() => Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])));
    const cartCtx = (A) => A.page.evaluate(() => ({ cart: Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])), mode: currentMode, intent: (typeof _cartDateIntent !== 'undefined' && _cartDateIntent) ? { date: _cartDateIntent.date, modes: (_cartDateIntent.modes || []).slice().sort().join('+') } : null,
      policyDate: (typeof _cartPolicyDate !== 'undefined') ? _cartPolicyDate : null, pdate: (document.getElementById('pDate') || {}).value || '' }));
    const today = (A) => A.page.evaluate(() => fmtD(twNow()));
    const sheet = (A) => A.page.evaluate(() => {
      const ov = document.getElementById('demandOverlay'); const shown = !!(ov && ov.classList.contains('show'));
      const st = (typeof _demandSheetState !== 'undefined' && _demandSheetState) || null;
      const rows = Array.from(document.querySelectorAll('#demandOverlay .db-row')).map((r) => { const t = r.innerText.replace(/\s+/g, ' '); const m = t.match(/本次可加入 (\d+) 份/); return { pid: Number(r.dataset.pid), chk: !!r.querySelector('input').checked, dis: !!r.querySelector('input').disabled, can: m ? Number(m[1]) : 0, txt: t }; });
      const sb = document.getElementById('dbSubmit');
      return { shown, view: st ? st.view : null, rows, date: ((document.getElementById('dbDate') || {}).dataset || {}).date || null, dateTxt: ((document.getElementById('dbDate') || {}).textContent || '').trim(),
        dateBtns: Array.from(document.querySelectorAll('#demandOverlay .db-date-btn')).map((b) => ({ d: b.dataset.date, on: b.getAttribute('aria-pressed') === 'true' })),
        update: ((document.getElementById('dbUpdate') || {}).innerText || '').replace(/\s+/g, ' '), leave: !!document.getElementById('dbUpdateLeave'),
        submit: sb ? { txt: sb.textContent.trim(), dis: sb.disabled } : null, none: !!document.getElementById('dbNoneAddable'), cont: !!document.getElementById('dbContinueShop'),
        defer: !!document.getElementById('dbDefer'), ctx: ((document.getElementById('dbCtx') || {}).innerText || '').replace(/\s+/g, ' '), msg: ((document.getElementById('dmMsg') || {}).textContent || '').trim(),
        stDateSel: st ? st.dateSel : null, cartOpen: !!document.getElementById('cartSheet')?.classList.contains('show') };
    });
    // 頁面目前資料下「重新計算的模型」（與送出時相同的計算；不改畫面狀態）
    const model = (A) => A.page.evaluate(() => { const st = _demandSheetState || { dateSel: null }; const m = _pdBundleModel({ dateSel: st.dateSel }, _pdBundleItems()); return { sel: m.sel, dates: m.dates, rows: m.rows.map((r) => ({ pid: r.pid, can: r.can, modes: (r.modes || []).slice().sort().join('+') })) }; });
    const openBundle = async (A) => { await A.page.evaluate(() => openDemandBundleSheet('my_list')); await until(async () => { const v = await sheet(A); return v.shown && v.view === 'bundle' && (v.rows.length || v.none) ? v : null; }, 8000); await sleep(800); return sheet(A); };
    const refreshMenu = (A, pid) => A.page.evaluate(async (id) => { try { await _c62RefreshMenuForAdd(id, 5000); } catch (e) {} }, pid).then(() => sleep(900));
    const refreshMenuNoSync = (A, pid) => A.page.evaluate(async (id) => { const orig = window._pdBundleEntriesSyncSoon; window._pdBundleEntriesSyncSoon = function () {}; try { await _c62RefreshMenuForAdd(id, 5000); } catch (e) {} finally { await new Promise((r) => setTimeout(r, 50)); window._pdBundleEntriesSyncSoon = orig; } }, pid).then(() => sleep(300));
    const click = async (A) => { await A.page.click('#dbSubmit', { timeout: 3000 }).catch(() => {}); await sleep(1300); };
    const byPid = (v, pid) => v.rows.find((r) => r.pid === pid) || {};

    try {
      // ════════════ 情境 A：額度 5→2（畫面已開啟、經正式同步流程） ════════════
      await step('S1', 'N', async () => {
        const A = await openPage({ u: uS1, tag: 'S1' });
        const v0 = await openBundle(A);
        await remain(P.q52, 2); await refreshMenu(A, P.q52);
        const v1 = await sheet(A); const m1 = await model(A); const c1 = await cartQ(A); const a1 = adds(A).length;
        await shot(A.page, 's1_quota_5_to_2_after_sync.png');
        await click(A);
        const c2 = await cartCtx(A);
        ok(byPid(v0, P.q52).can === 5 && byPid(v1, P.q52).can === 2 && (m1.rows.find((r) => r.pid === P.q52) || {}).can === 2 && /供應內容已更新，請確認後再加入/.test(v1.update) && /可加入 5 份 → 2 份/.test(v1.update)
          && JSON.stringify(c1) === '{}' && a1 === 0 && c2.cart[P.q52] === 2 && addSum(A, P.q52) === 2,
          'S1 [BR] 情境 A：畫面顯示可加入 5 份 → 剩餘額度改為 2、頁面取得最新菜單並同步 → 同一張畫面顯示 2 份與變更說明；確認前購物車不變、無加購事件；確認後加入 2 份（與畫面相同）', 'N', JSON.stringify({ v0: byPid(v0, P.q52), v1: { row: byPid(v1, P.q52), update: v1.update, submit: v1.submit }, model: m1, c1, c2, adds: adds(A) }));
        await A.context.close();
      });
      await step('S2', 'N', async () => {
        const A = await openPage({ u: uS2, tag: 'S2' });
        const v0 = await openBundle(A);
        await remain(P.q25, 5); await refreshMenu(A, P.q25);
        const v1 = await sheet(A); const c1 = await cartQ(A);
        await click(A);
        const c2 = await cartQ(A);
        ok(byPid(v0, P.q25).can === 2 && byPid(v1, P.q25).can === 5 && /可加入 2 份 → 5 份/.test(v1.update) && JSON.stringify(c1) === '{}' && c2[P.q25] === 5 && addSum(A, P.q25) === 5,
          'S2 [BR] 額度 2→5：同步後顯示 5 份與變更說明，不自動增加購物車；確認後依最後顯示的 5 份加入', 'N', JSON.stringify({ v0: byPid(v0, P.q25), v1: { row: byPid(v1, P.q25), update: v1.update }, c1, c2, adds: adds(A) }));
        await A.context.close();
      });
      // ════════════ 情境 B：今日 → 只能預約明日 ════════════
      let s3page = null;
      await step('S3', 'N', async () => {
        const A = await openPage({ u: uS3, tag: 'S3' }); s3page = A;
        const td = await today(A);
        const v0 = await openBundle(A);
        await setProd(P.tmr, { line_quota_sold: 100 }); await refreshMenu(A, P.tmr); // 今日售完、明日預購可用
        const v1 = await sheet(A); const m1 = await model(A); const c1 = await cartCtx(A);
        await shot(A.page, 's3_today_to_tomorrow_after_sync.png');
        A.s3 = { td, v0, v1, m1 };
        ok(v0.date === td && byPid(v0, P.tmr).chk && byPid(v0, P.tmr).can === 5 && m1.sel && m1.sel > td && v1.date === m1.sel && /原供應日期 .* 已無法加入/.test(v1.update) && /供應日期 .* → /.test(v1.update)
          && JSON.stringify(c1.cart) === '{}' && !c1.intent && adds(A).length === 0,
          'S3 [BR] 情境 B：畫面今日且已勾選 → 今日售完、明日預購可用 → 同步後畫面改顯示明日並說明原日期不可用；首次發現變動時加入 0 份、date_intent 不變', 'N', JSON.stringify({ td, v0: { date: v0.date, row: byPid(v0, P.tmr) }, v1: { date: v1.date, update: v1.update, row: byPid(v1, P.tmr) }, model: m1, cart: c1 }));
      });
      await step('S4', 'N', async () => {
        const A = s3page; if (!A) throw new Error('S3 未執行');
        const before = await sheet(A);
        await click(A);
        const c = await cartCtx(A); const v = await sheet(A);
        ok(before.date && c.cart[P.tmr] === 5 && c.intent && c.intent.date === before.date && before.date > A.s3.td && addSum(A, P.tmr) === 5 && !v.shown,
          'S4 [BR] 顧客在畫面看到新日期後明確確認：加入的商品、份數（5）與 date_intent 都和最後顯示的日期一致（畫面與購物車對照）', 'N', JSON.stringify({ screenDate: before.date, screenTxt: before.dateTxt, cart: c, adds: adds(A) }));
        await A.context.close();
      });
      await step('S5', 'N', async () => {
        // 兩個日期（今日／明日），顧客選了今日；今日的商品改為只能預約明日 → 直接按舊按鈕
        const A = await openPage({ u: uS5, tag: 'S5' });
        const td = await today(A);
        await openBundle(A);
        await A.page.click(`.db-date-btn[data-date="${td}"]`).catch(() => {}); await sleep(600);
        const v0 = await sheet(A);
        await setProd(P.md1, { line_quota_sold: 100 }); await refreshMenuNoSync(A, P.md1);
        const vStale = await sheet(A);
        await click(A);
        const v1 = await sheet(A); const c1 = await cartCtx(A);
        await shot(A.page, 's5_selected_date_invalid.png');
        ok(v0.date === td && byPid(v0, P.md1).chk && vStale.date === td && v1.shown && JSON.stringify(c1.cart) === '{}' && !c1.intent && adds(A).length === 0 && /原供應日期 .* 已無法加入/.test(v1.update)
          && v1.leave && v1.stDateSel !== (v1.date || 'x') && /確認更新後加入/.test((v1.submit || {}).txt || ''),
          'S5 [BR] 顧客選定的日期失效、另有有效日期：不默默換日加入（加入 0 份）；說明原日期不可用並顯示有效日期待確認；保留「先不加入，繼續選購」；顧客的日期選擇沒有被模型改寫成新日期', 'N', JSON.stringify({ td, v0: { date: v0.date }, vStale: { date: vStale.date }, v1, c1 }));
        await A.context.close();
      });
      await step('S6', 'N', async () => {
        const A = await openPage({ u: uS6, tag: 'S6' });
        const v0 = await openBundle(A); const m0 = await model(A); const cc0 = await cartCtx(A);
        await setProd(P.mode, { line_delivery_enabled: 0 }); await refreshMenu(A, P.mode);
        const v1 = await sheet(A); const m1 = await model(A); const cc1 = await cartCtx(A);
        await shot(A.page, 's6_mode_support_changed.png');
        ok((m0.rows.find((r) => r.pid === P.mode) || {}).modes === 'delivery+takeout' && (m1.rows.find((r) => r.pid === P.mode) || {}).modes === 'takeout' && /可用取餐方式/.test(v1.update)
          && cc1.mode === cc0.mode && JSON.stringify(cc1.cart) === '{}' && !cc1.intent && adds(A).length === 0,
          'S6 [BR] 商品 ID 與需求不變、可用取餐方式由外帶＋外送變成只有外帶：畫面同步並說明；不自動切換頁面或購物車的取餐方式', 'N', JSON.stringify({ m0, m1, v1: { update: v1.update, row: byPid(v1, P.mode) }, cc0, cc1 }));
        await A.context.close();
      });
      // ════════════ 未更新畫面直接送出（與 S1 的「畫面更新後」分開） ════════════
      await step('S7', 'N', async () => {
        const A = await openPage({ u: uS7, tag: 'S7' });
        const v0 = await openBundle(A);
        await remain(P.dir, 2); await refreshMenuNoSync(A, P.dir);
        const vStale = await sheet(A);
        await click(A);
        const v1 = await sheet(A); const c1 = await cartQ(A); const a1 = adds(A).length;
        await shot(A.page, 's7_direct_old_button_blocked.png');
        await click(A);
        const c2 = await cartQ(A);
        ok(byPid(v0, P.dir).can === 5 && byPid(vStale, P.dir).can === 5 && JSON.stringify(c1) === '{}' && a1 === 0 && v1.shown && byPid(v1, P.dir).can === 2 && /可加入 5 份 → 2 份/.test(v1.update) && c2[P.dir] === 2 && addSum(A, P.dir) === 2,
          'S7 [BR] 略過畫面同步、直接按仍顯示 5 份的舊按鈕：送出前核對擋下（加入 0 份），先更新為 2 份並說明；再次確認後加入 2 份', 'N', JSON.stringify({ v0: byPid(v0, P.dir), vStale: byPid(vStale, P.dir), v1: { row: byPid(v1, P.dir), update: v1.update, submit: v1.submit }, c1, c2, adds: adds(A) }));
        await A.context.close();
      });
      await step('S8', 'N', async () => {
        const A = await openPage({ u: uS8, tag: 'S8' });
        await openBundle(A);
        await remain(P.again, 2); await refreshMenuNoSync(A, P.again);
        await click(A);
        const v1 = await sheet(A); const c1 = await cartQ(A);
        await remain(P.again, 3); await refreshMenuNoSync(A, P.again); // 重新確認前資料又變
        await click(A);
        const v2 = await sheet(A); const c2 = await cartQ(A);
        await click(A);
        const c3 = await cartQ(A);
        ok(byPid(v1, P.again).can === 2 && JSON.stringify(c1) === '{}' && v2.shown && byPid(v2, P.again).can === 3 && /可加入 2 份 → 3 份/.test(v2.update) && JSON.stringify(c2) === '{}' && c3[P.again] === 3 && addSum(A, P.again) === 3,
          'S8 [BR] 第一次擋下後顯示 2 份；重新確認前資料又變為 3 → 確認時再次擋下並更新（不沿用上一次確認）；第三次確認才加入 3 份', 'N', JSON.stringify({ v1: { row: byPid(v1, P.again), update: v1.update }, v2: { row: byPid(v2, P.again), update: v2.update }, c1, c2, c3, adds: adds(A) }));
        await A.context.close();
      });
      await step('S9', 'G', async () => {
        const A = await openPage({ u: uS9, tag: 'S9' });
        const v0 = await openBundle(A);
        await refreshMenu(A, P.same); // 取得最新菜單但內容沒變
        const v1 = await sheet(A);
        await click(A);
        const c = await cartQ(A); const v2 = await sheet(A);
        ok(byPid(v0, P.same).can === 3 && !v1.update && /^將勾選商品加入購物車/.test((v1.submit || {}).txt || '') && c[P.same] === 3 && addSum(A, P.same) === 3 && !v2.shown && v2.cartOpen,
          'S9 [BR] 完全沒有變動：一次點擊即加入（3 份），沒有多出確認步驟或更新提示', 'G', JSON.stringify({ v1: { update: v1.update, submit: v1.submit }, c, adds: adds(A) }));
        await A.context.close();
      });
      await step('S10', 'G', async () => {
        const A = await openPage({ u: uOrd, tag: 'S10' });
        const v0 = await openBundle(A);
        await A.page.evaluate(() => { const c = document.querySelector('#demandOverlay .db-chk[data-pid="980"]'); if (c && c.checked) c.click(); });
        await A.page.evaluate(() => { allProducts.reverse(); const ks = Object.keys(_myDemands).reverse(); const copy = {}; ks.forEach((k) => { copy[k] = _myDemands[k]; }); ks.forEach((k) => { delete _myDemands[k]; }); ks.forEach((k) => { _myDemands[k] = copy[k]; }); _pdBundleEntriesSync(); });
        await sleep(500);
        const v1 = await sheet(A);
        await click(A);
        const c = await cartQ(A);
        ok(!v1.update && /^將勾選商品加入購物車/.test((v1.submit || {}).txt || '') && byPid(v1, P.o1).chk && !byPid(v1, P.o2).chk && c[P.o1] === 2 && !c[P.o2],
          'S10 [BR] 只有資料排序不同（商品與登記陣列反轉後同步）：不誤判為供應內容變更、不要求確認、保留勾選；一次點擊加入', 'G', JSON.stringify({ v0: v0.rows, v1: { update: v1.update, rows: v1.rows, submit: v1.submit }, c }));
        await A.context.close();
      });
      await step('S11', 'N', async () => {
        const A = await openPage({ u: uS11, tag: 'S11' });
        const v0 = await openBundle(A);
        await A.page.evaluate(() => { const c = document.querySelector('#demandOverlay .db-chk[data-pid="971"]'); if (c && c.checked) c.click(); }); await sleep(200);
        await editDb((db) => { db.run('UPDATE products SET line_quota_sold=97 WHERE store_id=? AND id=?', [STORE, P.k1]); db.run("UPDATE products SET sale_status='available' WHERE store_id=? AND id=?", [STORE, P.k3]); });
        await refreshMenu(A, P.k1);
        const v1 = await sheet(A); const c1 = await cartQ(A);
        await shot(A.page, 's11_keep_checks_new_item.png');
        ok(byPid(v0, P.k1).chk && byPid(v0, P.k1).can === 5 && !byPid(v0, P.k3).can && byPid(v1, P.k1).chk && byPid(v1, P.k1).can === 3 && !byPid(v1, P.k2).chk && byPid(v1, P.k3).can === 2 && !byPid(v1, P.k3).chk
          && /現在可加入 2 份（未自動勾選）/.test(v1.update) && JSON.stringify(c1) === '{}',
          'S11 [BR] 原勾選仍有效（甲 5→3 份）保留勾選；顧客取消的乙維持不勾；新出現可加入的丙不自動勾選並說明；購物車不變', 'N', JSON.stringify({ v0: v0.rows, v1: { rows: v1.rows, update: v1.update }, c1 }));
        await A.context.close();
      });
      await step('S12', 'G', async () => {
        const A = await openPage({ u: uS12, tag: 'S12' });
        await openBundle(A);
        await setProd(P.none, { sale_status: 'paused' }); await refreshMenu(A, P.none);
        const v1 = await sheet(A); const c1 = await cartQ(A); const r = await reqSnap(uS12);
        await A.page.click('#dbContinueShop').catch(() => {}); await sleep(500);
        const v2 = await sheet(A);
        ok(v1.shown && v1.none && v1.cont && v1.rows.length === 0 && JSON.stringify(c1) === '{}' && !v2.shown && r.length === 1 && r[0].status === 'active' && r[0].desired_qty === 2,
          'S12 [BR][DB] 開啟中的唯一商品改為暫停：沿用原因說明與「繼續選購」，不顯示無法操作的清單；登記保留', 'G', JSON.stringify({ v1, r }));
        await A.context.close();
      });
      await step('S13', 'G', async () => {
        const A = await openPage({ u: uS13, tag: 'S13' });
        const before = await cartCtx(A);
        const v = await openBundle(A);
        const after = await cartCtx(A);
        ok(v.shown && v.defer && v.dateBtns.length === 2 && !v.update && JSON.stringify(before) === JSON.stringify(after),
          'S13 [BR] 空購物車、兩個供應日期：可進入並由顧客選日期，不強制先選外帶或外送；開啟不改方式、日期與購物車', 'G', JSON.stringify({ v, before, after }));
        await A.context.close();
      });
      await step('S14', 'N', async () => {
        const A = await openPage({ u: uS14, tag: 'S14' });
        await A.page.evaluate(() => { cart[977] = { product: allProducts.find((x) => x.id == 977), qty: 1 }; updateBar(); persistCart(); }); await sleep(400);
        const cc0 = await cartCtx(A);
        const v0 = await openBundle(A);
        await remain(P.cc, 2); await refreshMenu(A, P.cc);
        const v1 = await sheet(A); const cc1 = await cartCtx(A);
        await click(A);
        const cc2 = await cartCtx(A);
        ok(/依購物車/.test(v0.ctx) && byPid(v0, P.cc).can === 5 && byPid(v1, P.cc).can === 2 && /可加入 5 份 → 2 份/.test(v1.update) && JSON.stringify(cc1) === JSON.stringify(cc0)
          && cc2.cart[P.cc] === 2 && cc2.cart[P.plain] === 1 && cc2.mode === cc0.mode && cc2.pdate === cc0.pdate,
          'S14 [BR] 已有購物車：額度變更後畫面依購物車情境更新；確認前購物車、方式、日期不變；確認後只加入顯示的 2 份，原商品、方式、日期不變', 'N', JSON.stringify({ v0: { ctx: v0.ctx, row: byPid(v0, P.cc) }, v1: { row: byPid(v1, P.cc), update: v1.update }, cc0, cc1, cc2 }));
        await A.context.close();
      });
      // ════════════ 生命週期：會員切換、關閉再開、舊回應、連點 ════════════
      await step('S15', 'N', async () => {
        const res = {};
        const MINE = (rq) => /\/api\/product-demand\/mine(\?|$)/.test(rq.url());
        // (a) 連點：資料已變但畫面未同步，快速連按兩下 → 0 份；之後確認才加入
        let A = await openPage({ u: uL, tag: 'S15a' });
        await openBundle(A);
        await remain(P.life, 4); await refreshMenuNoSync(A, P.life);
        await A.page.evaluate(() => { const b = document.getElementById('dbSubmit'); b.click(); const b2 = document.getElementById('dbSubmit'); if (b2) b2.click(); }); await sleep(800);
        res.a = { cart: await cartQ(A), adds: adds(A).length, v: await sheet(A) };
        // (b) 擋下後關閉再開：新畫面沒有上一張的更新提示或確認狀態；一次點擊依新畫面加入
        await A.page.evaluate(() => closeDemandSheet()); await sleep(300);
        const vb = await openBundle(A);
        await click(A);
        res.b = { v: { update: vb.update, submit: vb.submit, row: byPid(vb, P.life) }, cart: await cartQ(A), sum: addSum(A, P.life) };
        await A.context.close();
        // (c) 換會員：A 被擋下（待確認）→ 換成 B → B 的畫面不沿用 A 的提示或勾選；B→A 後也沒有遺留的確認
        await remain(P.life, 5);
        A = await openPage({ u: uL, tag: 'S15c' });
        await openBundle(A);
        await remain(P.life, 3); await refreshMenuNoSync(A, P.life);
        await click(A);
        const vBlocked = await sheet(A);
        await A.page.evaluate(([sk, v]) => { localStorage.setItem(sk, v); window.dispatchEvent(new Event('focus')); }, [SKEY, sessVal(uLB)]); await sleep(2500);
        const vB = await sheet(A);
        await A.page.evaluate(([sk, v]) => { localStorage.setItem(sk, v); window.dispatchEvent(new Event('focus')); }, [SKEY, sessVal(uL)]); await sleep(2500);
        const vA2 = await sheet(A);
        res.c = { blocked: { update: vBlocked.update, row: byPid(vBlocked, P.life) }, B: { shown: vB.shown, update: vB.update, rows: vB.rows }, A2: { shown: vA2.shown, update: vA2.update, rows: vA2.rows, submit: vA2.submit }, cart: await cartQ(A) };
        await A.context.close();
        // (d) 關閉再開時，上一張畫面的晚到本人資料回應不改寫新畫面
        await remain(P.life, 5);
        A = await openPage({ u: uL, tag: 'S15d' });
        A.st.hold = MINE;
        await A.page.evaluate(() => openDemandBundleSheet('my_list')); await sleep(500);
        await A.page.evaluate(() => closeDemandSheet()); await sleep(200);
        A.st.hold = null;
        const vd0 = await openBundle(A);
        await release(A); await sleep(1200);
        const vd1 = await sheet(A);
        res.d = { v0: { update: vd0.update, rows: vd0.rows }, v1: { shown: vd1.shown, update: vd1.update, rows: vd1.rows } };
        await A.context.close();
        ok(JSON.stringify(res.a.cart) === '{}' && res.a.adds === 0 && byPid(res.a.v, P.life).can === 4 && /5 份 → 4 份/.test(res.a.v.update)
          && !res.b.v.update && res.b.v.row.can === 4 && res.b.cart[P.life] === 4 && res.b.sum === 4
          && /5 份 → 3 份/.test(res.c.blocked.update) && !res.c.B.update && !res.c.A2.update && JSON.stringify(res.c.cart) === '{}'
          && !res.d.v1.update && res.d.v1.shown && byPid(res.d.v1, P.life).can === 5,
          'S15 [BR] 連點舊按鈕只會擋下一次（加入 0 份）；擋下後關閉再開沒有遺留確認、依新畫面一次加入；換會員 A→B→A 不沿用提示或確認；關閉前的晚到回應不改寫新畫面', 'N', JSON.stringify(res));
      });
      await step('S16', 'N', async () => {
        // 資料完整性：同步、擋下、再擋下期間，登記、購物車、事件都不變；只有真正成功加入才有加購事件
        await remain(P.life, 5);
        const A = await openPage({ u: uS16, tag: 'S16' });
        const r0 = await reqSnap(uS16);
        await openBundle(A);
        await remain(P.life, 2); await refreshMenu(A, P.life);                          // 同步更新：5 → 2
        await remain(P.life, 3); await refreshMenuNoSync(A, P.life); await click(A);    // 未同步直接確認：2 → 3，擋下
        const midCart = await cartQ(A); const midAdds = adds(A).length; const r1 = await reqSnap(uS16);
        await click(A);
        const endCart = await cartQ(A); const r2 = await reqSnap(uS16);
        ok(JSON.stringify(r0) === JSON.stringify(r1) && JSON.stringify(r1) === JSON.stringify(r2) && JSON.stringify(midCart) === '{}' && midAdds === 0 && endCart[P.life] === 3 && adds(A).length === 1 && adds(A)[0].qty === 3 && A.st.mut.length === 0,
          'S16 [BR][DB] 同步更新（5→2）與擋下（2→3）期間：登記、購物車、加購事件都不變；確認加入 3 份後只記錄 1 次加購事件；不送出任何登記異動', 'N', JSON.stringify({ r0, r1, r2, midCart, midAdds, endCart, adds: adds(A), mut: A.st.mut }));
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
  const out = { root: H.ROOT, clock_offset_ms: OFF, pass: sm.passCount, fail: sm.failCount, shots: SHOT_DIR, results: sm.results.map((r) => ({ ok: r.ok, name: r.name, detail: String(r.detail || '').slice(0, 4000) })) };
  if (process.env.R570_RESULT_FILE) fs.writeFileSync(process.env.R570_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R570_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
