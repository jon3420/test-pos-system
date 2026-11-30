#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-cart-date-intent-quota-context-fix.js
// R54.4／MBV2-HF1-C6.2「購物車日期意圖與加購額度一致性補修」—— 新驗收
// 同一份腳本、同一組業務斷言：先跑未修改基準（RESTOCK_DATE_INTENT_LIFECYCLE_FIX），再跑修正版與候選版。
//
// 測試層級：[BR] 本機 Chrome（Playwright）實際點擊；受控回應（暫停／放行／失敗／非 JSON／逾時）；外部主機一律攔截
//           [API] 正式 HTTP 路由（隔離資料庫、現金訂單）   [DB] 直接讀資料庫檔
// 分類：N＝本輪缺口（基準應以實際日期或畫面行為失敗）；G＝既有正常行為（兩版都應通過）。
// 時鐘：瀏覽器、伺服器、資料庫皆使用同一真實時鐘（C4_CLOCK_OFFSET_MS=0）。所有日期由測試日 D（台北）推導：
//   外帶公休星期＝D＋1 的星期（因此外帶下一個可供應日＝D＋2、外送＝D＋1）；訂單一律用 D＋1／D＋2 的 12:00，不依賴執行時刻。
// 環境變數：R549_STEP（步驟名稱正規式）、R549_SHOT_DIR、R549_RESULT_FILE
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
if (process.env.C4_CLOCK_OFFSET_MS === undefined) process.env.C4_CLOCK_OFFSET_MS = '0';
require('./lib/c4-test-clock');
const C45 = require('./lib/c45-common');
const { H, STORE, U, sleep } = C45;
let chromium = null; try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }

const SHOT_DIR = process.env.R549_SHOT_DIR || H.tmpDir('r549-shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });
const ok = (cond, name, cls, detail) => H.assert(!!cond, `${name} [${cls}]`, detail);
const STEP_RE = process.env.R549_STEP ? new RegExp(process.env.R549_STEP) : null;
async function step(name, cls, fn) { if (STEP_RE && !STEP_RE.test(name)) return; try { await fn(); } catch (e) { H.assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); } }
const RealDate = Date;
const LIB = path.join(__dirname, 'lib');
const CLOCK = path.join(LIB, 'c4-test-clock.js');
const D = H.tmpDir('r549-lp');
const LP = { ctrl: path.join(D, 'ctrl.json'), state: path.join(D, 'state.json'), log: path.join(D, 'calls.jsonl'), real: path.join(D, 'real.txt'), unexpected: path.join(D, 'unexpected.txt') };
fs.writeFileSync(LP.ctrl, '{}'); fs.writeFileSync(LP.state, JSON.stringify({ tx: {} })); fs.writeFileSync(LP.log, ''); fs.writeFileSync(LP.real, ''); fs.writeFileSync(LP.unexpected, '');
const MSPATH = path.join(H.ROOT, 'utils', 'lineMemberSession.js');
const SESS = new Map();
const S = (u) => { if (!SESS.has(u)) SESS.set(u, execFileSync(process.execPath, ['-r', CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString()); return SESS.get(u); };

// R：登記用、今日售完可預約（一起加入時外帶 D＋2、外送 D＋1）；X1：今日剩 20／預購剩 3；X2：今日剩 3／預購剩 20；X3：今日可售一般品（今日 20／預購 3）；X4：今日售完可預約（預購 3，登記 5 份用於第二次一起加入）
const P = { pre1: 961, x1: 971, x2: 972, x3: 973, plain: 974, x4: 975 };
const PRODUCTS = [
  [961, '測試預約滷味', 0, 'sold_out_today', { quota: 200, price: 120 }],
  [971, '測試豬心（今多預少）', 1, 'available', { quota: 20, price: 150 }], [972, '測試鳳爪（今少預多）', 2, 'available', { quota: 3, price: 80 }],
  [973, '測試腱子（登記用）', 3, 'available', { quota: 20, price: 90 }], [974, '測試一般品', 4, 'available', { quota: 200, price: 30 }],
  [975, '測試預約牛肚（預購 3）', 5, 'sold_out_today', { quota: 200, price: 110 }],
];
const RT = { pre1: 'r549Pre1Track00000001' };
const WK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const dow = (ds) => new RealDate(Date.parse(ds + 'T12:00:00+08:00')).getUTCDay();
const d0 = C45.twDate(0), d1 = C45.twDate(1), d2 = C45.twDate(2), d3 = C45.twDate(3);
const allDay = {}; WK.forEach((k) => { allDay[k] = { enabled: true, open: '00:00', close: '23:59' }; });
const tkoHours = JSON.parse(JSON.stringify(allDay)); tkoHours[WK[dow(d1)]] = { enabled: false, open: '00:00', close: '23:59' }; // 外帶 D＋1 公休
const seed = (db) => {
  const set = (k, v) => db.run('INSERT OR REPLACE INTO settings (store_id,key,value) VALUES (?,?,?)', [STORE, k, String(v)]);
  set('line_payment_linepay_enabled', '0');
  db.run("UPDATE products SET line_preorder_daily=2000 WHERE store_id='store_001' AND id IN (961,974)");
  db.run("UPDATE products SET line_preorder_daily=3 WHERE store_id='store_001' AND id IN (971,973,975)");
  db.run("UPDATE products SET line_preorder_daily=20 WHERE store_id='store_001' AND id=972");
};
const envFor = () => ({ __nodeArgs: ['-r', CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), '-r', path.join(LIB, 'c54-linepay-mock.js')],
  C4_CLOCK_OFFSET_MS: '0', C51_LINEPAY_CTRL: LP.ctrl, C51_LINEPAY_STATE: LP.state, C51_LINEPAY_LOG: LP.log, C51_LINEPAY_REAL: LP.real, C53_LINEPAY_UNEXPECTED: LP.unexpected });

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 購物車日期意圖與加購額度一致性 驗收 ══════════');
  console.log('受測程式：' + H.ROOT + `\nD=${d0}（外帶公休：${WK[dow(d1)]}＝D＋1）`);
  const C = await C45.boot('r549', { products: PRODUCTS, takeoutHours: tkoHours, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout' }, seed, env: envFor() });
  const dbq = async (sql, params) => { await sleep(150); for (let i = 0; ; i++) { let db = null; try { db = await H.openDbFile(C.dbf); return H.q(db, sql, params); } catch (e) { if (i > 5) throw e; await sleep(300); } finally { try { if (db) db.close(); } catch {} } } };
  const editDb = async (fn) => { await C.s.stop(); await sleep(300); try { const db = await H.openDbFile(C.dbf); try { fn(db); H.saveDbFile(db, C.dbf); } finally { db.close(); } } finally { await C.restart(envFor()); C.tok = await H.login(C.s.base, STORE, 'pw001'); } };
  await editDb((db) => {
    const now = new RealDate().toISOString().replace('T', ' ').slice(0, 19);
    for (const [k, pid] of [['pre1', P.pre1]]) {
      db.run(`INSERT INTO restock_notify_batches (batch_uuid, store_id, product_id, product_uuid, product_name_snapshot, fulfillment_mode, supply_date, notice_kind, message_text, link_url, message_hash, status, confirmed_at, completed_at, tracking_id)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ['00000000-0000-4000-9549-' + String(pid).padStart(12, '0'), STORE, pid, C45.puuid(pid), 'snap', 'takeout', d0, 'restock', 'msg', 'https://example.invalid/', 'h' + pid, 'completed', now, now, RT[k]]);
    }
  });
  const adm = (m, p, b) => H.api(C.s.base, C.tok, m, p, b);
  const pub = (m, p, b) => C45.pub(C.s.base, m, p, b);
  const reg = async (u, pid, qty) => { const r = await pub('POST', '/api/product-demand/register', { member_session: S(u), product_id: pid, desired_qty: qty, fulfillment_pref: 'any' }); if (!r.json || !r.json.success) throw new Error('reg ' + pid + ' ' + r.text.slice(0, 200)); };
  const clicks = async (pid) => dbq('SELECT line_user_id FROM restock_notify_clicks WHERE store_id=? AND product_id=? ORDER BY id', [STORE, pid]);
  // orders：order_mode（外帶／外送）、pickup_time（"YYYY-MM-DD HH:MM"，日期為訂單唯一日期來源）、items（JSON）
  const ordersOf = async (phone) => (await dbq("SELECT uuid, order_mode, pickup_time, items, status FROM orders WHERE customer_phone LIKE ? ORDER BY created_at", ['%' + phone.slice(-8)]))
    .map((o) => ({ uuid: o.uuid, order_type: /delivery/.test(o.order_mode) ? 'delivery' : (/takeout|pickup/.test(o.order_mode) ? 'takeout' : o.order_mode), pickup_date: String(o.pickup_time || '').slice(0, 10), pickup_time: String(o.pickup_time || '').slice(11, 16), status: o.status, items: o.items }));
  const itemsOf = async (uuid) => { const o = (await dbq('SELECT items FROM orders WHERE uuid=?', [uuid]))[0]; let arr = []; try { arr = JSON.parse(o.items || '[]'); } catch (e) {} return arr.map((x) => ({ product_id: x.product_id ?? x.id, qty: x.qty ?? x.quantity })); };
  const linkUrl = (pid, rt) => `${C.s.base}/line-order.html?store_id=${STORE}&product_ref=${C45.puuid(pid)}&src=restock${rt ? '&rt=' + rt : ''}`;
  const pageUrl = () => `${C.s.base}/line-order.html?store_id=${STORE}`;

  if (!chromium) { ok(false, 'BR0 瀏覽器工具不可用', 'G'); }
  else {
    const browser = await chromium.launch(C45.launchOpts());
    const errs = []; const blocked = [];
    const SKEY = 'line_member_session_' + STORE, CKEY = 'line_order_cart_' + STORE;
    const sessVal = (u) => JSON.stringify({ member_session: S(u), display_name: '測試會員', is_friend: true, expires_at: RealDate.now() + 6 * 3600e3 });
    const shot = async (page, name) => { try { await page.screenshot({ path: path.join(SHOT_DIR, name) }); } catch (e) {} };
    const until = async (fn, ms = 8000) => { const t0 = Date.now(); for (;;) { let v = null; try { v = await fn(); } catch (e) { v = null; } if (v) return v; if (Date.now() - t0 > ms) return null; await sleep(150); } };
    async function openPage(opts = {}) {
      const context = await browser.newContext({ viewport: opts.viewport || { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      await context.addInitScript(([skey, sess, ckey, cartv, mode]) => {
        window.__C45_LIFF = {}; window.__C54_POLL_MS = 600000;
        try { if (!sessionStorage.getItem('__r549seed')) { sessionStorage.setItem('__r549seed', '1'); if (sess) localStorage.setItem(skey, sess); if (cartv) localStorage.setItem(ckey, cartv); if (mode) localStorage.setItem(ckey, JSON.stringify({ version: 1, store_id: 'store_001', cart: {}, order_mode: mode, cart_created_at: Date.now(), cart_updated_at: Date.now() })); } } catch (e) {}
      }, [SKEY, opts.u ? sessVal(opts.u) : '', CKEY, opts.cart || '', opts.mode || '']);
      const page = await context.newPage();
      const st = { events: [], held: [], hold: null, track: 0, orders: 0 };
      await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
      await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => { blocked.push(route.request().url().slice(0, 80)); return route.abort(); });
      await page.route(/\/api\//, async (route) => { if (st.hold && st.hold(route.request())) { st.held.push(route); return; } return route.continue(); });
      page.on('pageerror', (e) => errs.push((opts.tag || 'page') + ':' + e.message));
      page.on('dialog', (dl) => dl.accept());
      page.on('request', (r) => {
        const u = r.url();
        if (/\/api\/product-demand\/track\/open/.test(u)) st.track++;
        if (/\/api\/line-orders(\?|$)/.test(u) && r.method() === 'POST') st.orders++;
        if (/\/api\/analytics\/events/.test(u) && r.method() === 'POST') { try { const b = JSON.parse(r.postData() || '{}'); st.events.push({ name: b.event_name, pid: Number(b.product_id), qty: Number(b.quantity) }); } catch (e) {} }
      });
      if (opts.url !== null) {
        await page.goto(opts.url || pageUrl(), { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => typeof openProductDetail === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {});
        await sleep(opts.wait || 2500);
      }
      return { context, page, st };
    }
    const release = async (A, how) => { for (const h of A.st.held.splice(0)) { try { if (how) await how(h); else await h.continue(); } catch (e) {} } };
    // 購物車實際狀態：模式、日期（值與畫面文字）、時段、商品、保存資料
    const cartState = (page) => page.evaluate((ckey) => {
      const pd = document.getElementById('pDate'); const pt = document.getElementById('pTime');
      let stored = null; try { stored = JSON.parse(localStorage.getItem(ckey) || 'null'); } catch (e) {}
      const box = Array.from(document.querySelectorAll('.date-intent-box')).find((b) => b.offsetParent !== null && b.getBoundingClientRect().height > 0) || null;
      return { mode: currentMode, date: pd ? pd.value : '', dateText: pd && pd.selectedOptions[0] ? pd.selectedOptions[0].textContent.trim() : '', time: pt ? pt.value : '',
        times: pt ? Array.from(pt.options).filter((o) => o.value && !o.disabled).length : 0,
        cart: Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])), cartOpen: !!document.getElementById('cartSheet')?.classList.contains('show'),
        stage: document.getElementById('checkoutStage') && !document.getElementById('checkoutStage').hidden && getComputedStyle(document.getElementById('checkoutStage')).display !== 'none' ? 'checkout' : 'cart',
        stored: stored ? { date: stored.pickup_date, mode: stored.order_mode, intent: stored.date_intent || null, cart: stored.cart } : null,
        box: box ? box.innerText.replace(/\s+/g, ' ') : '', boxBtns: box ? Array.from(box.querySelectorAll('button')).map((b) => b.textContent.trim()) : [] };
    }, CKEY);
    const ui = (page) => page.evaluate(() => { const ov = document.getElementById('demandOverlay'); const shown = !!(ov && ov.classList.contains('show'));
      return { shown, view: (typeof _demandSheetState !== 'undefined' && _demandSheetState) ? _demandSheetState.view : null, restock: !!(typeof _demandSheetState !== 'undefined' && _demandSheetState && _demandSheetState.restock),
        rows: shown ? Array.from(document.querySelectorAll('#dmList .dm-list-item')).map((r) => Number(r.dataset.pid)) : [], pin: !!document.getElementById('dmRestockBadge'),
        notice: !!document.getElementById('restockNotice'), noticeBtn: !!document.getElementById('restockOpenListBtn'), detail: !!document.querySelector('.pdm-overlay.pdm-open'),
        cartOpen: !!document.getElementById('cartSheet')?.classList.contains('show') }; });
    const bundle = (page) => page.evaluate(() => ({ dates: Array.from(document.querySelectorAll('.db-date-btn')).map((b) => b.getAttribute('data-date')),
      rows: Array.from(document.querySelectorAll('.db-row')).map((r) => ({ pid: Number(r.dataset.pid), chk: r.querySelector('input').checked, dis: r.querySelector('input').disabled, txt: r.innerText.replace(/\s+/g, ' ') })),
      submitDisabled: !!(document.getElementById('dbSubmit') || {}).disabled, ctx: ((document.getElementById('dbCtx') || {}).innerText || '').replace(/\s+/g, ' ') }));
    const openBundle = async (A) => { await A.page.evaluate(() => openMyDemandsSheet()); await until(async () => A.page.evaluate(() => !!document.getElementById('dmBundleBtn')), 6000); await A.page.click('#dmBundleBtn'); await sleep(1500); return bundle(A.page); };
    const pickDateAndAdd = async (A, ds) => { if (await A.page.$(`.db-date-btn[data-date="${ds}"]`)) { await A.page.click(`.db-date-btn[data-date="${ds}"]`); await sleep(400); } await A.page.click('#dbSubmit', { timeout: 3000 }).catch(() => {}); await sleep(2500); };
    const adds = (A) => A.st.events.filter((e) => e.name === 'add_to_cart');
    const views = (A) => A.st.events.filter((e) => e.name === 'view_item');
    const lbl = (ds) => { const [, m, d] = ds.split('-').map(Number); return `${m}/${d}`; };

    // ── 共用：本輪驗收工具（皆操作真實按鈕／真實函式；不自寫額度判斷）──
    const watchToast = async (A) => { if (!A.dlg) { A.dlg = []; A.page.on('dialog', (d) => { if (d.type() === 'alert') A.dlg.push(d.message()); }); } return watchToast0(A); };
    const watchToast0 = (A) => A.page.evaluate(() => { window.__toasts = []; const t = document.getElementById('toast'); if (t && !window.__tw) { window.__tw = new MutationObserver(() => { if (t.textContent) window.__toasts.push(t.textContent); }); window.__tw.observe(t, { childList: true, characterData: true, subtree: true }); } });
    const toasts = async (A) => (await A.page.evaluate(() => (window.__toasts || []).slice())).concat(A.dlg || []);
    const qtyOf = async (A, pid) => (await A.page.evaluate((id) => (cart[id] ? Number(cart[id].qty) : 0), pid));
    const addQty = (A, pid) => adds(A).filter((e) => e.pid === pid).reduce((s, e) => s + (e.qty || 0), 0);
    const closeAll = (A) => A.page.evaluate(() => { try { ProductDetailModal.close(); } catch (e) {} try { closeSheet('cartSheet'); } catch (e) {} try { closeSheet('demandOverlay'); } catch (e) {} try { const o = document.getElementById('demandOverlay'); if (o && o.classList.contains('show') && typeof closeMyDemandsSheet === 'function') closeMyDemandsSheet(); } catch (e) {} });
    // 商品卡「＋」：點真實按鈕（快速點餐為 onCardPlus；先看商品模式則會開啟詳情）
    const cardPlus = async (A, pid, n) => {
      await closeAll(A); await sleep(400);
      let clicked = 0;
      for (let i = 0; i < n; i++) {
        const h = await A.page.$(`.prod-card button[onclick^="onCardPlus(${pid},"]:not([disabled])`);
        if (!h) break;
        await h.scrollIntoViewIfNeeded().catch(() => {}); await h.click({ timeout: 2500 }).catch(() => {}); clicked++; await sleep(450);
        if (await A.page.evaluate(() => !!document.querySelector('.pdm-overlay.pdm-open'))) break;
      }
      return clicked;
    };
    // 購物車「＋／−」：開啟購物車後點真實按鈕
    const cartBtn = async (A, pid, d, n) => {
      await A.page.evaluate(() => { try { ProductDetailModal.close(); } catch (e) {} if (!document.getElementById('cartSheet')?.classList.contains('show')) openCartSheet(); }); await sleep(1200);
      for (let i = 0; i < n; i++) { const h = await A.page.$(`#cartItems button[onclick="chgQty(${pid},${d})"]`); if (!h) break; await h.click({ timeout: 2500 }).catch(() => {}); await sleep(450); }
    };
    // 商品詳情：開啟、按＋直到上限、讀出畫面
    const detail = (page) => page.evaluate(() => { const ov = document.querySelector('.pdm-overlay.pdm-open'); if (!ov) return { open: false };
      return { open: true, qty: Number((ov.querySelector('.pdm-qty-num') || {}).textContent || 0), plusDis: !!(ov.querySelector('.pdm-plus') || {}).disabled,
        reason: ((ov.querySelector('.pdm-qty-reason') || {}).innerText || '').trim(), label: ((ov.querySelector('.pdm-add-btn') || {}).textContent || '').trim(), addDis: !!(ov.querySelector('.pdm-add-btn') || {}).disabled,
        all: (ov.innerText || '').replace(/\s+/g, ' ') }; });
    const detailMax = async (A, pid, opened) => {
      if (!opened) { await closeAll(A); await sleep(300); await A.page.evaluate((id) => openProductDetail(id), pid); }
      await until(async () => A.page.evaluate(() => !!document.querySelector('.pdm-overlay.pdm-open .pdm-plus')), 5000); await sleep(600);
      for (let i = 0; i < 25; i++) { const d = await detail(A.page); if (!d.open || d.plusDis) break; await A.page.click('.pdm-overlay.pdm-open .pdm-plus', { timeout: 2000 }).catch(() => {}); await sleep(120); }
      await sleep(300); return detail(A.page);
    };
    const detailAdd = async (A) => { await A.page.click('.pdm-overlay.pdm-open .pdm-add-btn', { timeout: 2500 }).catch(() => {}); await sleep(1800); };
    const labelNum = (s) => { const m = String(s || '').match(/(\d+)\s*份/); return m ? Number(m[1]) : null; };
    // 建立情境：本人登記 → 一起加入選 D＋1（外帶公休）→ 日期意圖保留、#pDate 空白
    const setupIntent = async (u, tag, pidReg = P.pre1, regQty = 1) => {
      await reg(u, pidReg, regQty);
      const A = await openPage({ u, mode: 'takeout', tag });
      await watchToast(A);
      const b = await openBundle(A);
      await pickDateAndAdd(A, d1);
      const s = await until(async () => { const x = await cartState(A.page); return x.cartOpen && x.stored && x.stored.intent ? x : null; }, 6000) || await cartState(A.page);
      A.setup = { dates: b.dates, s };
      A.setupOk = s.mode === 'takeout' && s.date === '' && !!(s.stored && s.stored.intent && s.stored.intent.date === d1) && s.cart[pidReg] === regQty;
      return A;
    };
    const overLimit = (page) => page.evaluate(() => { const box = document.getElementById('cartQtyLimitBox'); const vis = !!(box && box.offsetParent !== null && box.getBoundingClientRect().height > 0);
      return { box: vis ? box.innerText.replace(/\s+/g, ' ') : '', rows: Array.from(document.querySelectorAll('#cartItems .ci-over')).map((r) => r.innerText.replace(/\s+/g, ' ')) }; });
    const fillCheckout = async (A, phone) => {
      await A.page.evaluate(() => { if (!document.getElementById('cartSheet')?.classList.contains('show')) openCartSheet(); }); await sleep(1200);
      await A.page.evaluate(() => { const g = document.getElementById('goCheckoutBtn'); if (g && !g.disabled) g.click(); }); await sleep(1500);
      await A.page.fill('#cName', '額度驗收').catch(() => {}); await A.page.fill('#cPhone', phone).catch(() => {});
      await A.page.evaluate(() => { const t = document.getElementById('pTime'); if (t) { const o = Array.from(t.options).find((x) => x.value && !x.disabled && x.value >= '12:00') || Array.from(t.options).find((x) => x.value && !x.disabled); if (o) { t.value = o.value; t.dispatchEvent(new Event('change')); } } const c = document.querySelector('.pay-btn[data-code="cash"]'); if (c) c.click(); });
      await sleep(600);
    };
    const pickDate = async (A, ds) => { await A.page.evaluate(() => { if (!document.getElementById('cartSheet')?.classList.contains('show')) openCartSheet(); }); await sleep(1200);
      await A.page.evaluate(() => { const g = document.getElementById('goCheckoutBtn'); if (g && !g.disabled) g.click(); }); await sleep(1500); // 日期選單在結帳步驟
      await A.page.selectOption('#pDate', ds, { timeout: 8000 }).catch(() => {}); await sleep(2500); };

    try {
      // ═════ A：一起加入保留 D＋1、#pDate 空白時，各加購入口一律使用 D＋1 的預購額度 ═════
      await step('A1', 'N', async () => {
        const A = await setupIntent(U(1), 'A1');
        const c = await cardPlus(A, P.x1, 5);
        const q = await qtyOf(A, P.x1); const t = await toasts(A);
        await shot(A.page, 'a1_card_plus_today20_pre3.png');
        ok(A.setupOk && q === 3 && addQty(A, P.x1) === 3 && t.some((x) => /預購/.test(x)),
          'A1 [BR] 方向一（今日 20／預購 3）：保留 D＋1、#pDate 空白時，商品卡＋連按 5 次只加到 3 份並提示預購剩餘不足；加入事件合計 3 份', 'N', JSON.stringify({ setup: A.setup, clicked: c, q, ev: addQty(A, P.x1), t }));
        await A.context.close();
      });
      await step('A2', 'N', async () => {
        const A = await setupIntent(U(2), 'A2');
        await cardPlus(A, P.x2, 5);
        const q = await qtyOf(A, P.x2); const t = await toasts(A);
        await shot(A.page, 'a2_card_plus_today3_pre20.png');
        ok(A.setupOk && q === 5 && addQty(A, P.x2) === 5 && !t.some((x) => /今日剩餘份數不足/.test(x)),
          'A2 [BR] 方向二（今日 3／預購 20）：同情境商品卡＋連按 5 次可加到 5 份，不再以今日額度在 3 份錯誤阻擋；事件合計 5 份', 'N', JSON.stringify({ setup: A.setup, q, ev: addQty(A, P.x2), t }));
        await A.context.close();
      });
      await step('A3', 'N', async () => {
        const A = await setupIntent(U(3), 'A3');
        await cardPlus(A, P.x1, 2);
        const d = await detailMax(A, P.x1);
        await shot(A.page, 'a3_detail_max_with_cart2.png');
        const before = addQty(A, P.x1);
        await detailAdd(A);
        const q = await qtyOf(A, P.x1);
        const d2x = await detailMax(A, P.x2);
        await shot(A.page, 'a3_detail_x2_max.png');
        await detailAdd(A);
        const q2 = await qtyOf(A, P.x2);
        // R54.4 DETAIL_CART_QTY_SYNC 規格變更：購物車已有 2 份 → 詳情為購物車總份數（上限＝預購剩 3 的總份數），按鈕「更新購物車為 3 份」；
        //   舊斷言要求「最多再選 1 份」。預購原因說明、實際加入差額 1、最終 3 份的檢查不變。
        ok(A.setupOk && d.open && d.qty === 3 && /預購/.test(d.reason) && labelNum(d.label) === 3 && /更新購物車/.test(d.label) && q === 3 && addQty(A, P.x1) - before === 1
          && d2x.qty >= 5 && (labelNum(d2x.label) == null || labelNum(d2x.label) === d2x.qty) && q2 === d2x.qty && addQty(A, P.x2) === d2x.qty,
          'A3 [BR] 商品詳情：購物車已有 2 份、預購剩 3 → 詳情顯示總份數、最多 3 份並說明預購原因、按鈕「更新購物車為 3 份」、實際加入差額 1 份；今日 3／預購 20 商品可選超過 3 份且按鈕份數＝實際加入', 'N', JSON.stringify({ d, q, d2x, q2, ev: adds(A) }));
        await A.context.close();
      });
      await step('A4', 'N', async () => {
        const A = await setupIntent(U(4), 'A4');
        await cardPlus(A, P.x1, 1); await cardPlus(A, P.x2, 1);
        await cartBtn(A, P.x1, 1, 4); await cartBtn(A, P.x2, 1, 4);
        const q1 = await qtyOf(A, P.x1), q2 = await qtyOf(A, P.x2); const s = await cartState(A.page);
        await shot(A.page, 'a4_cart_plus.png');
        ok(A.setupOk && q1 === 3 && q2 === 5 && addQty(A, P.x1) === 3 && addQty(A, P.x2) === 5 && s.date === '' && s.stored.intent && s.stored.intent.date === d1,
          'A4 [BR] 購物車＋（含購物車既有數量）：今日 20／預購 3 停在 3 份；今日 3／預購 20 可加到 5 份；日期意圖仍為 D＋1、不自動改日', 'N', JSON.stringify({ q1, q2, s: [s.mode, s.date, s.stored.intent], ev: adds(A) }));
        await A.context.close();
      });
      await step('A5a', 'G', async () => {
        // 已保留 D＋1 時再做一次一起加入（另一項今日售完可預約商品登記 5 份、預購剩 3）：估算＝實際、列出尚缺份數
        const A = await setupIntent(U(5), 'A5');
        await reg(U(5), P.x4, 5);
        await A.page.evaluate(() => { try { closeSheet('cartSheet'); } catch (e) {} }); await sleep(400);
        const b = await openBundle(A);
        if (await A.page.$(`.db-date-btn[data-date="${d1}"]`)) { await A.page.click(`.db-date-btn[data-date="${d1}"]`); await sleep(500); }
        const b2 = await bundle(A.page);
        const row = (b2.rows.find((r) => r.pid === P.x4) || {}).txt || '';
        await shot(A.page, 'a5_bundle_estimate.png');
        await A.page.click('#dbSubmit', { timeout: 3000 }).catch(() => {}); await sleep(2500);
        const q = await qtyOf(A, P.x4); const t = await toasts(A);
        ok(A.setupOk && /3\s*份/.test(row) && /2\s*份/.test(row) && q === 3 && addQty(A, P.x4) === 3,
          'A5a [BR] 已保留 D＋1 時再一起加入（登記 5 份、預購剩 3）：估算 3 份＝實際加入 3 份，列出其餘 2 份需求保留；事件 3 份', 'G', JSON.stringify({ dates: b.dates, ctx: b2.ctx, row, q, t, ev: adds(A) }));
        ok(A.setupOk && new RegExp(lbl(d1)).test(b2.ctx + ' ' + row) && !new RegExp(lbl(d2)).test(b2.ctx + ' ' + row),
          'A5c [BR] 第二次一起加入的購物車情境日期＝保留的 D＋1（不是外帶下一個可用日 D＋2）', 'N', JSON.stringify({ ctx: b2.ctx, row }));
        // A5b：一起加入完成後，繼續用商品卡＋加今日可售商品 → 不得以今日額度放行
        await cardPlus(A, P.x3, 5);
        const q2 = await qtyOf(A, P.x3); const s = await cartState(A.page);
        ok(q2 === 3 && addQty(A, P.x3) === 3 && s.date === '' && s.stored.intent && s.stored.intent.date === d1,
          'A5b [BR] 一起加入後繼續按商品卡＋（今日 20／預購 3）：仍以 D＋1 預購額度判斷，停在 3 份', 'N', JSON.stringify({ q2, s: [s.mode, s.date, s.stored.intent], ev: adds(A) }));
        await A.context.close();
      });
      await step('A6', 'N', async () => {
        const put = await adm('PUT', '/api/settings', { line_order_add_mode: 'detail_first' });
        try {
          const A = await setupIntent(U(6), 'A6');
          await cardPlus(A, P.x1, 1);
          const d = await detailMax(A, P.x1, true);
          await shot(A.page, 'a6_detail_first_max.png');
          await detailAdd(A);
          const q = await qtyOf(A, P.x1);
          await cardPlus(A, P.x2, 1);
          const dx = await detailMax(A, P.x2, true);
          await detailAdd(A);
          const qx = await qtyOf(A, P.x2);
          ok(put.status === 200 && A.setupOk && d.open && d.qty === 3 && (labelNum(d.label) == null || labelNum(d.label) === 3) && /預購/.test(d.reason) && q === 3 && addQty(A, P.x1) === 3 && dx.qty >= 5 && qx === dx.qty && addQty(A, P.x2) === dx.qty,
            'A6 [BR] 店家設定「先看商品再加購」：商品卡＋開啟詳情，最多 3 份（預購）、按鈕份數＝實際加入；今日 3／預購 20 商品可超過 3 份——不繞過檢查', 'N', JSON.stringify({ put: put.status, d, q, dx, qx }));
          await A.context.close();
        } finally { await adm('PUT', '/api/settings', { line_order_add_mode: 'quick_add' }); }
      });

      // ═════ B：切換方式／改日／關閉再開／重新整理／失效／清空 ═════
      await step('B1', 'G', async () => {
        const A = await setupIntent(U(11), 'B1');
        await cardPlus(A, P.x1, 2);
        await A.page.evaluate(() => { if (!document.getElementById('cartSheet')?.classList.contains('show')) openCartSheet(); }); await sleep(1500);
        const sw = await A.page.$('.date-intent-box button[data-intent-mode="delivery"]'); if (sw) { await sw.click(); await sleep(2500); }
        const s = await cartState(A.page);
        await cardPlus(A, P.x1, 3); await cardPlus(A, P.x2, 5);
        const q1 = await qtyOf(A, P.x1), q2 = await qtyOf(A, P.x2);
        ok(A.setupOk && s.mode === 'delivery' && s.date === d1 && q1 === 3 && q2 === 5,
          'B1 [BR] 改為外送：日期維持 D＋1；預購額度一致（今日 20／預購 3 停在 3；今日 3／預購 20 可到 5）', 'G', JSON.stringify({ s: [s.mode, s.date], q1, q2 }));
        // B2：切回外帶（D＋1 公休）→ 提示、不默默換日；額度仍依 D＋1
        await A.page.evaluate(() => selectFulfillmentMode('takeout')); await sleep(2500);
        const s2 = await cartState(A.page);
        await cardPlus(A, P.x1, 1); await cardPlus(A, P.x2, 1);
        const r1 = await qtyOf(A, P.x1), r2 = await qtyOf(A, P.x2);
        await shot(A.page, 'b2_back_to_takeout.png');
        ok(s2.mode === 'takeout' && s2.date === '' && new RegExp(lbl(d1)).test(s2.box) && s2.stored.intent && s2.stored.intent.date === d1 && r1 === 3 && r2 === 6,
          'B2 [BR] 切回外帶（D＋1 不提供）：提示調整、不默默換日；額度仍依 D＋1 預購（3 份不再增加、今日 3 的商品可到 6）', 'N', JSON.stringify({ s2: [s2.mode, s2.date, s2.box], r1, r2 }));
        // B3：顧客手動改為今天 → 清除意圖、改用今日額度；購物車超出今日額度的商品 → 提示調整、不可再增加、可減少、不可送出
        // 移除只能預約的登記商品後改為外送（D＋1 可用），再由顧客在結帳步驟手動把日期改成今天
        await cartBtn(A, P.pre1, -1, 3);
        { const sw2 = await A.page.$('.date-intent-box button[data-intent-mode="delivery"]'); if (sw2) { await sw2.click(); await sleep(2500); } }
        await pickDate(A, d0);
        const s3 = await cartState(A.page);
        // 停在同一個購物車視窗內操作（重新開啟購物車會依既有規則重建日期選單，見報告「既有行為」）：直接在結帳步驟送出
        const phone = '0939549003';
        await A.page.fill('#cName', '額度驗收').catch(() => {}); await A.page.fill('#cPhone', phone).catch(() => {});
        await A.page.evaluate(async () => { document.getElementById('deliveryAddress').value = '台北市信義區市府路1號'; deliveryLatLng = { lat: 25.0375, lng: 121.5637 }; try { await fetchDeliveryFee(); } catch (e) {} });
        await A.page.evaluate(() => { const t = document.getElementById('pTime'); if (t) { const o = Array.from(t.options).find((x) => x.value && !x.disabled); if (o) { t.value = o.value; t.dispatchEvent(new Event('change')); } } const c = document.querySelector('.pay-btn[data-code="cash"]'); if (c) c.click(); });
        await sleep(800);
        await A.page.click('#subBtn').catch(() => {}); await sleep(3500);
        const o = await ordersOf(phone); const tt = await toasts(A);
        const ol = await overLimit(A.page); const s4 = await cartState(A.page);
        await shot(A.page, 'b3_manual_today_over_limit.png');
        await cartBtn(A, P.x2, 1, 1); const t2 = await qtyOf(A, P.x2);
        await cartBtn(A, P.x1, 1, 2); const t1 = await qtyOf(A, P.x1);
        await cartBtn(A, P.x2, -1, 3);
        const t3 = await qtyOf(A, P.x2); const ol2 = await overLimit(A.page); const s5 = await cartState(A.page);
        ok(s3.date === d0 && s3.mode === 'delivery' && !(s3.stored.intent) && o.length === 0 && ol.rows.length === 1 && /鳳爪[^」]*」今日目前最多可訂 3 份/.test(ol.box) && tt.some((x) => /最多可訂 3 份/.test(x))
          && s4.date === d0 && t2 === 6 && t1 === 5 && t3 === 3 && !ol2.box && ol2.rows.length === 0 && s5.date === d0,
          'B3 [BR][DB] 移除預約商品、改外送後手動把日期改為今天：意圖清除、改用今日額度；購物車 6 份超過今日 3 → 送出被擋（無訂單）並明確提示、不默默減少；＋不增加、今日 20 的商品可超過 3；減到 3 後提示消失', 'N', JSON.stringify({ s3: [s3.mode, s3.date, s3.stored.intent], o: o.length, tt: tt.slice(-3), ol, s4: [s4.date, s4.cart], t2, t1, t3, ol2, s5: s5.date }));
        await A.context.close();
      });
      await step('B4', 'G', async () => {
        const A = await setupIntent(U(12), 'B4');
        await A.page.evaluate(() => { if (!document.getElementById('cartSheet')?.classList.contains('show')) openCartSheet(); }); await sleep(1200);
        const pk = await A.page.$('.date-intent-box button[data-intent-action="pick-date"]'); if (pk) { await pk.click(); await sleep(2500); }
        const s = await cartState(A.page);
        await cardPlus(A, P.x1, 5); await cardPlus(A, P.x2, 5);
        ok(A.setupOk && s.date === d2 && !s.stored.intent && (await qtyOf(A, P.x1)) === 3 && (await qtyOf(A, P.x2)) === 5,
          'B4 [BR] 改選其他日期（外帶 D＋2）：意圖清除、改用 D＋2 的預購規則（3／5）', 'G', JSON.stringify({ s: [s.mode, s.date, s.stored.intent] }));
        await A.context.close();
      });
      await step('B5', 'N', async () => {
        const A = await setupIntent(U(13), 'B5');
        await cardPlus(A, P.x1, 2);
        await A.page.evaluate(() => openCartSheet()); await sleep(800); await A.page.evaluate(() => closeSheet('cartSheet')); await sleep(400);
        await A.page.evaluate(() => openCartSheet()); await sleep(1500);
        await A.page.evaluate(() => { const b = document.getElementById('continueShoppingBtn'); if (b) b.click(); }); await sleep(800);
        await cardPlus(A, P.x1, 3);
        const q1 = await qtyOf(A, P.x1);
        await A.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(4000); await watchToast(A);
        const s = await cartState(A.page);
        await cardPlus(A, P.x1, 2); await cardPlus(A, P.x2, 5);
        const q1b = await qtyOf(A, P.x1), q2 = await qtyOf(A, P.x2);
        await shot(A.page, 'b5_after_reload.png');
        ok(A.setupOk && q1 === 3 && s.date === '' && s.stored.intent && s.stored.intent.date === d1 && s.cart[P.x1] === 3 && q1b === 3 && q2 === 5,
          'B5 [BR] 關閉再開、繼續選購、重新整理還原：日期意圖仍為 D＋1、#pDate 空白；商品卡＋結果一致（3 份停止、今日 3 的商品可到 5）', 'N', JSON.stringify({ q1, s: [s.mode, s.date, s.stored.intent, s.cart], q1b, q2 }));
        await A.context.close();
      });
      await step('B6', 'N', async () => {
        const A = await setupIntent(U(14), 'B6');
        await cardPlus(A, P.x2, 2);
        const put = await adm('PUT', '/api/settings', { line_closed_dates: JSON.stringify([d1]) });
        try {
          await A.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(4000); await watchToast(A);
          await A.page.evaluate(() => openCartSheet()); await sleep(2000);
          const s = await cartState(A.page);
          await cardPlus(A, P.x2, 3); const qa = await qtyOf(A, P.x2);
          await cartBtn(A, P.x2, 1, 2); const qb = await qtyOf(A, P.x2);
          await cardPlus(A, P.x1, 2); const qc = await qtyOf(A, P.x1);
          const t = await toasts(A);
          await shot(A.page, 'b6_date_invalid_blocked.png');
          await cartBtn(A, P.x2, -1, 1); const qd = await qtyOf(A, P.x2);
          ok(put.status === 200 && A.setupOk && s.date === '' && /已無法取餐/.test(s.box) && s.cart[P.pre1] === 1 && qa === 2 && qb === 2 && qc === 0 && t.some((x) => /日期/.test(x)) && qd === 1,
            'B6 [BR] 店家把 D＋1 設為店休（兩種方式皆不可用）：保留商品與份數並提示重新選擇日期；商品卡／購物車＋不以今日額度放寬（不增加），減少仍可用', 'N', JSON.stringify({ put: put.status, s: [s.mode, s.date, s.box, s.cart], qa, qb, qc, qd, t: t.slice(-3) }));
        } finally { await adm('PUT', '/api/settings', { line_closed_dates: '[]' }); }
        await A.context.close();
      });
      await step('B7', 'G', async () => {
        // 清空購物車 → 不帶出舊意圖、回到今日額度
        const A = await setupIntent(U(15), 'B7');
        await A.page.evaluate(() => { if (!document.getElementById('cartSheet')?.classList.contains('show')) openCartSheet(); }); await sleep(800);
        await A.page.evaluate(() => clearCartByUser()); await sleep(1500);
        const s = await cartState(A.page);
        await cardPlus(A, P.x1, 5);
        await A.page.evaluate(() => openCartSheet()); await sleep(1500);
        const q = await qtyOf(A, P.x1); const s2 = await cartState(A.page);
        ok(A.setupOk && !Object.keys(s.cart).length && !(s.stored && s.stored.intent) && q === 5 && !(s2.stored && s2.stored.intent) && s2.date !== d1 && !s2.box,
          'B7 [BR] 清空購物車：日期意圖清除；之後一般加購回到今日（今日 20 的商品可加 5 份）', 'G', JSON.stringify({ s: [s.date, s.stored], q, s2: [s2.date, s2.stored && s2.stored.intent] }));
        await A.context.close();
      });
      await step('B8', 'G', async () => {
        // 舊版購物車（沒有 date_intent）還原
        const old = JSON.stringify({ version: 1, store_id: STORE, cart: { [P.x2]: 2 }, order_mode: 'takeout', pickup_date: d2, cart_created_at: RealDate.now(), cart_updated_at: RealDate.now() });
        const A = await openPage({ u: U(16), tag: 'B8', cart: old }); await watchToast(A);
        await A.page.evaluate(() => openCartSheet()); await sleep(2000);
        const s = await cartState(A.page);
        await cardPlus(A, P.x2, 5);
        const q = await qtyOf(A, P.x2);
        ok(s.cart[P.x2] === 2 && s.mode === 'takeout' && s.date === d2 && !s.box && q === 7,
          'B8 [BR] 舊版購物車（無 date_intent）還原：商品、方式、日期正常；加購依日期 D＋2 預購規則（今日 3／預購 20 可到 7）', 'G', JSON.stringify({ s: [s.mode, s.date, s.cart, s.box], q }));
        await A.context.close();
      });

      // ═════ C：店家降低額度、送單一致、後端驗證、暫停商品 ═════
      await step('C1', 'N', async () => {
        const A = await setupIntent(U(21), 'C1');
        await cardPlus(A, P.x2, 5);
        const q0 = await qtyOf(A, P.x2);
        await editDb((db) => db.run("UPDATE products SET line_preorder_daily=2 WHERE store_id='store_001' AND id=972"));
        try {
          await A.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(4500); await watchToast(A);
          await A.page.evaluate(() => { const sw = document.querySelector('.date-intent-box button[data-intent-mode="delivery"]'); if (sw) sw.click(); }); await sleep(300);
          await A.page.evaluate(() => openCartSheet()); await sleep(1500);
          const sw = await A.page.$('.date-intent-box button[data-intent-mode="delivery"]'); if (sw) { await sw.click(); await sleep(2500); }
          const s = await cartState(A.page); const ol = await overLimit(A.page);
          await cartBtn(A, P.x2, 1, 1); const q1 = await qtyOf(A, P.x2);
          await shot(A.page, 'c1_quota_lowered_over_limit.png');
          const phone = '0939549021';
          await fillCheckout(A, phone);
          await A.page.click('#subBtn').catch(() => {}); await sleep(3500);
          const o = await ordersOf(phone);
          await cartBtn(A, P.x2, -1, 3); const q2 = await qtyOf(A, P.x2); const ol2 = await overLimit(A.page);
          ok(A.setupOk && q0 === 5 && s.cart[P.x2] === 5 && s.mode === 'delivery' && s.date === d1 && ol.rows.length >= 1 && /2/.test(ol.box + ol.rows.join(' ')) && q1 === 5 && o.length === 0 && q2 === 2 && ol2.rows.length === 0 && !ol2.box,
            'C1 [BR][DB] 店家把預購額度降到 2（購物車已 5 份）：不默默減少，提示調整、＋不增加、不可送出（無訂單）；減少到 2 後提示消失', 'N', JSON.stringify({ q0, s: [s.mode, s.date, s.cart], ol, q1, o: o.length, q2, ol2 }));
        } finally { await editDb((db) => db.run("UPDATE products SET line_preorder_daily=20 WHERE store_id='store_001' AND id=972")); }
        await A.context.close();
      });
      await step('C2', 'N', async () => {
        // 保留 D＋1、改外送後經實際畫面送單：訂單方式／日期／份數與最後確認一致；送單後無殘留意圖；後端額度驗證仍有效
        const A = await setupIntent(U(22), 'C2');
        await cardPlus(A, P.x1, 5);
        await A.page.evaluate(() => openCartSheet()); await sleep(1500);
        const sw = await A.page.$('.date-intent-box button[data-intent-mode="delivery"]'); if (sw) { await sw.click(); await sleep(2500); }
        const phone = '0939549022';
        await fillCheckout(A, phone);
        await A.page.evaluate(async () => { document.getElementById('deliveryAddress').value = '台北市信義區市府路1號'; deliveryLatLng = { lat: 25.0375, lng: 121.5637 }; await fetchDeliveryFee(); });
        await A.page.waitForFunction(() => deliveryFeeCalculated === true, null, { timeout: 10000 }).catch(() => {});
        await sleep(500);
        const fin = await cartState(A.page);
        await A.page.click('#subBtn').catch(() => {}); await sleep(4500);
        const o = await until(async () => { const r = await ordersOf(phone); return r.length ? r : null; }, 8000) || [];
        const it = o[0] ? await itemsOf(o[0].uuid) : [];
        const after = await A.page.evaluate((k) => { let st = null; try { st = JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) {} return { mem: _cartDateIntent, stored: st && st.date_intent ? st.date_intent : null }; }, CKEY);
        await shot(A.page, 'c2_order_submitted.png');
        const apiPre = await pub('POST', '/api/line-orders', { customer_name: '驗收', customer_phone: '0939549099', order_type: 'takeout', pickup_date: d2, pickup_time: '12:00', payment_method: 'cash', items: [{ product_id: P.x2, qty: 21 }], member_session: S(U(22)) });
        const apiToday = await pub('POST', '/api/line-orders', { customer_name: '驗收', customer_phone: '0939549098', order_type: 'takeout', pickup_date: d0, pickup_time: '23:30', payment_method: 'cash', items: [{ product_id: P.x2, qty: 4 }], member_session: S(U(22)) });
        const x1 = it.find((i) => Number(i.product_id) === P.x1);
        const tt = await toasts(A);
        ok(A.setupOk && o.length === 1 && o[0].order_type === fin.mode && o[0].pickup_date === fin.date && fin.date === d1 && o[0].pickup_time === fin.time && x1 && Number(x1.qty) === 3 && Number(x1.qty) === fin.cart[P.x1]
          && !after.mem && !after.stored,
          'C2 [BR][DB] 保留 D＋1 後改外送、實際畫面送單：訂單方式／日期／時段／份數（3 份）與最後確認一致；送單後無殘留日期意圖', 'N', JSON.stringify({ fin: [fin.mode, fin.date, fin.time, fin.cart], o, it, after, tt: tt.slice(-3) }));
        ok(!(apiPre.json && apiPre.json.success) && /預購/.test(String(apiPre.json && apiPre.json.message)) && !(apiToday.json && apiToday.json.success) && /剩餘份數不足|已售完/.test(String(apiToday.json && apiToday.json.message)),
          'C2b [API] 後端額度驗證仍有效：超過預購（21>20）與超過今日（4>3）的訂單都被拒絕（未建立）', 'G', JSON.stringify({ apiPre: [apiPre.status, apiPre.json && apiPre.json.message], apiToday: [apiToday.status, apiToday.json && apiToday.json.message] }));
        await A.context.close();
      });
      await step('C3', 'G', async () => {
        // 暫停販售商品：保留日期意圖時同樣不可加入
        await editDb((db) => db.run("UPDATE products SET sale_status='paused' WHERE store_id='store_001' AND id=974"));
        try {
          const A = await setupIntent(U(23), 'C3');
          const c = await cardPlus(A, P.plain, 2);
          let q = await qtyOf(A, P.plain);
          await A.page.evaluate((id) => { try { addCart(id); } catch (e) {} }, P.plain); await sleep(500);
          q = Math.max(q, await qtyOf(A, P.plain));
          ok(A.setupOk && q === 0 && addQty(A, P.plain) === 0,
            'C3 [BR] 暫停販售商品：保留 D＋1 日期意圖時同樣不可加入（卡片＋與加入函式皆不增加、無加入事件）', 'G', JSON.stringify({ c, q }));
          await A.context.close();
        } finally { await editDb((db) => db.run("UPDATE products SET sale_status='available' WHERE store_id='store_001' AND id=974")); }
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
  const out = { root: H.ROOT, d0, pass: sm.passCount, fail: sm.failCount, shots: SHOT_DIR, results: sm.results.map((r) => ({ ok: r.ok, name: r.name, detail: r.ok ? undefined : String(r.detail || '').slice(0, 1500) })) };
  if (process.env.R549_RESULT_FILE) fs.writeFileSync(process.env.R549_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R549_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
