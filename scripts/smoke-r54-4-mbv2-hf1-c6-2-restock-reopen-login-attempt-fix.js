#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-reopen-login-attempt-fix.js
// R54.4／MBV2-HF1-C6.2「補貨通知再次開啟與登入接續補修」—— 新驗收（同一份腳本先跑未修改基準 RESTOCK_ENTRY_CARD_DETAIL_UI_FIX，再跑修正版／候選版）
// 測試層級：[BR] 本機 Chrome（Playwright）實際點擊與導覽；[DB] 直接讀資料庫檔（restock_notify_clicks：後端去重後的實際開啟紀錄）
// 分類：N＝本輪缺口（基準應失敗）；G＝既有正常行為（兩版都應通過）。
// 模擬邊界：LINE 登入以測試替身（假 LIFF SDK 實際載入＋測試簽發會員工作階段；按登入只記錄返回網址，由測試導回）；
//           「LIFF 初始化較慢」以替身 initDelay 重現；LINE Pay 未啟用；不呼叫真實 LINE／LINE Pay／Sandbox。fixture 案例在項目名稱標示。
// 時鐘：瀏覽器、伺服器、資料庫皆使用同一真實時鐘（C4_CLOCK_OFFSET_MS=0）；核心案例另斷言兩次開啟間隔 < 30 分鐘。
// 環境變數：R551_STEP、R551_SHOT_DIR、R551_RESULT_FILE
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
if (process.env.C4_CLOCK_OFFSET_MS === undefined) process.env.C4_CLOCK_OFFSET_MS = '0';
require('./lib/c4-test-clock');
const C45 = require('./lib/c45-common');
const { H, STORE, U, sleep } = C45;
let chromium = null; try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }

const SHOT_DIR = process.env.R551_SHOT_DIR || H.tmpDir('r551-shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });
const ok = (cond, name, cls, detail) => H.assert(!!cond, `${name} [${cls}]`, detail);
const STEP_RE = process.env.R551_STEP ? new RegExp(process.env.R551_STEP) : null;
async function step(name, cls, fn) { if (STEP_RE && !STEP_RE.test(name)) return; try { await fn(); } catch (e) { H.assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); } }
const RealDate = Date;
const LIB = path.join(__dirname, 'lib');
const CLOCK = path.join(LIB, 'c4-test-clock.js');
const D = H.tmpDir('r551-lp');
const LP = { ctrl: path.join(D, 'ctrl.json'), state: path.join(D, 'state.json'), log: path.join(D, 'calls.jsonl'), real: path.join(D, 'real.txt'), unexpected: path.join(D, 'unexpected.txt') };
fs.writeFileSync(LP.ctrl, '{}'); fs.writeFileSync(LP.state, JSON.stringify({ tx: {} })); fs.writeFileSync(LP.log, ''); fs.writeFileSync(LP.real, ''); fs.writeFileSync(LP.unexpected, '');
const MSPATH = path.join(H.ROOT, 'utils', 'lineMemberSession.js');
const SESS = new Map();
const S = (u) => { if (!SESS.has(u)) SESS.set(u, execFileSync(process.execPath, ['-r', CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString()); return SESS.get(u); };

// 981：通知／登記主商品（熱銷＋優惠標記、僅外帶 → 照片上同時有左上緞帶、右上膠囊、右下取餐方式標示）
// 982：第二個登記商品；983：一般商品（不登記）；985：暫停販售（未登記時可新增補貨登記）
const P = { r1: 981, r2: 982, plain: 983, plain2: 984, paused: 985 };
const PRODUCTS = [
  [981, '測試招牌滷味拼盤', 0, 'available', { quota: 200, price: 120 }], [982, '測試鳳爪', 1, 'available', { quota: 200, price: 80 }],
  [983, '測試一般品', 2, 'available', { quota: 200, price: 30 }], [984, '測試一般品二', 3, 'available', { quota: 200, price: 40 }],
  [985, '測試暫停品', 4, 'paused', { quota: 50, price: 70 }],
];
const RT = { r1: 'r550R1Track000000001', r2: 'r550R2Track000000001', r1b: 'r551R1bTrack00000001' };
const seed = (db) => {
  const set = (k, v) => db.run('INSERT OR REPLACE INTO settings (store_id,key,value) VALUES (?,?,?)', [STORE, k, String(v)]);
  set('line_payment_linepay_enabled', '0');
  db.run("UPDATE products SET line_preorder_daily=2000 WHERE store_id='store_001' AND id BETWEEN 981 AND 985");
  db.run("UPDATE products SET line_hot=1, line_promo=1, line_delivery_enabled=0 WHERE store_id='store_001' AND id=981");
};
const envFor = () => ({ __nodeArgs: ['-r', CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), '-r', path.join(LIB, 'c54-linepay-mock.js')],
  C4_CLOCK_OFFSET_MS: '0', C51_LINEPAY_CTRL: LP.ctrl, C51_LINEPAY_STATE: LP.state, C51_LINEPAY_LOG: LP.log, C51_LINEPAY_REAL: LP.real, C53_LINEPAY_UNEXPECTED: LP.unexpected });
const overlap = (a, b) => !!(a && b && a.w > 0 && b.w > 0 && a.x < b.r - 0.5 && b.x < a.r - 0.5 && a.y < b.b - 0.5 && b.y < a.b - 0.5);
const inside = (a, b) => !!(a && b && a.x >= b.x - 0.5 && a.r <= b.r + 0.5 && a.y >= b.y - 0.5 && a.b <= b.b + 0.5);

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 補貨通知穩定開啟與商品登記介面簡化 驗收 ══════════');
  console.log('受測程式：' + H.ROOT);
  const C = await C45.boot('r551', { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout' }, seed, env: envFor() });
  const dbq = async (sql, params) => { await sleep(150); for (let i = 0; ; i++) { let db = null; try { db = await H.openDbFile(C.dbf); return H.q(db, sql, params); } catch (e) { if (i > 5) throw e; await sleep(300); } finally { try { if (db) db.close(); } catch {} } } };
  const editDb = async (fn) => { await C.s.stop(); await sleep(300); try { const db = await H.openDbFile(C.dbf); try { fn(db); H.saveDbFile(db, C.dbf); } finally { db.close(); } } finally { await C.restart(envFor()); C.tok = await H.login(C.s.base, STORE, 'pw001'); } };
  const setSettings = (kv) => editDb((db) => { for (const [k, v] of Object.entries(kv)) db.run('INSERT OR REPLACE INTO settings (store_id,key,value) VALUES (?,?,?)', [STORE, k, String(v)]); });
  await editDb((db) => {
    const now = new RealDate().toISOString().replace('T', ' ').slice(0, 19);
    for (const [k, pid] of [['r1', P.r1], ['r2', P.r2]]) {
      db.run(`INSERT INTO restock_notify_batches (batch_uuid, store_id, product_id, product_uuid, product_name_snapshot, fulfillment_mode, supply_date, notice_kind, message_text, link_url, message_hash, status, confirmed_at, completed_at, tracking_id)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ['00000000-0000-4000-9550-' + String(pid).padStart(12, '0'), STORE, pid, C45.puuid(pid), 'snap', 'takeout', C45.twDate(0), 'restock', 'msg', 'https://example.invalid/', 'h' + pid, 'completed', now, now, RT[k]]);
    }
  });
  const pub = (m, p, b) => C45.pub(C.s.base, m, p, b);
  const reg = async (u, pid, qty) => { const r = await pub('POST', '/api/product-demand/register', { member_session: S(u), product_id: pid, desired_qty: qty, fulfillment_pref: pid === P.r1 ? 'takeout' : 'any' }); if (!r.json || !r.json.success) throw new Error('reg ' + pid + ' ' + r.text.slice(0, 200)); };
  const clicksOf = async (pid, u) => (await dbq('SELECT line_user_id FROM restock_notify_clicks WHERE store_id=? AND product_id=? ORDER BY id', [STORE, pid])).filter((x) => !u || x.line_user_id === u).length;
  const demandRow = async (u, pid) => (await dbq("SELECT desired_qty, status, COALESCE(settled_qty,0) AS settled_qty FROM product_demand_requests WHERE store_id=? AND line_user_id=? AND product_id=? ORDER BY id DESC LIMIT 1", [STORE, u, pid]))[0] || null;
  const linkUrl = (pid, rt) => `${C.s.base}/line-order.html?store_id=${STORE}&product_ref=${C45.puuid(pid)}&src=restock${rt ? '&rt=' + rt : ''}`;
  const pageUrl = () => `${C.s.base}/line-order.html?store_id=${STORE}`;

  if (!chromium) { ok(false, 'BR0 瀏覽器工具不可用', 'G'); }
  else {
    const browser = await chromium.launch(C45.launchOpts());
    const errs = []; const blocked = [];
    const SKEY = 'line_member_session_' + STORE, CKEY = 'line_order_cart_' + STORE, OKEY = 'restock_link_opened_' + STORE;
    const sessVal = (u) => JSON.stringify({ member_session: S(u), display_name: '測試會員', is_friend: true, expires_at: RealDate.now() + 6 * 3600e3 });
    const shot = async (page, name) => { try { await page.screenshot({ path: path.join(SHOT_DIR, name) }); } catch (e) {} };
    const until = async (fn, ms = 8000) => { const t0 = Date.now(); for (;;) { let v = null; try { v = await fn(); } catch (e) { v = null; } if (v) return v; if (Date.now() - t0 > ms) return null; await sleep(150); } };
    async function openPage(opts = {}) {
      const context = await browser.newContext({ viewport: opts.viewport || { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      await context.addInitScript(([skey, sess, ckey, cartv, liff]) => {
        window.__C45_LIFF = liff || {}; window.__C54_POLL_MS = 600000;
        try { if (!sessionStorage.getItem('__r550seed')) { sessionStorage.setItem('__r550seed', '1'); if (sess) localStorage.setItem(skey, sess); if (cartv) localStorage.setItem(ckey, cartv); } } catch (e) {}
      }, [SKEY, opts.u ? sessVal(opts.u) : '', CKEY, opts.cart || '', opts.liff || null]);
      const page = await context.newPage();
      const st = { events: [], held: [], hold: null, track: 0, orders: 0 };
      // opts.sdk：讓 LIFF SDK 替身實際載入（Playwright 後註冊的路由先比對，所以外部攔截要先註冊）
      if (opts.sdk) { await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => { blocked.push(route.request().url().slice(0, 80)); return route.abort(); }); await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK })); }
      else { await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK })); await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => { blocked.push(route.request().url().slice(0, 80)); return route.abort(); }); }
      await page.route(/\/api\//, async (route) => { const rq = route.request(); if (st.fail) { const f = st.fail(rq); if (f) return f === 'abort' ? route.abort() : route.fulfill(f); } if (st.hold && st.hold(rq)) { st.held.push(route); return; } return route.continue(); });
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
    const ui = (page) => page.evaluate(() => { const ov = document.getElementById('demandOverlay'); const shown = !!(ov && ov.classList.contains('show'));
      const s = (typeof _demandSheetState !== 'undefined' && _demandSheetState) || null;
      return { shown, view: s ? s.view : null, pid: s && s.productId != null ? Number(s.productId) : null, restock: !!(s && s.restock),
        rows: shown ? Array.from(document.querySelectorAll('#dmList .dm-list-item')).map((r) => Number(r.dataset.pid)) : [], pin: !!document.getElementById('dmRestockBadge'),
        login: !!document.getElementById('dmLoginBtn'), loading: !!document.getElementById('dmListLoading'), error: !!document.getElementById('dmListError'), timeout: !!document.getElementById('dmListTimeout'),
        retry: !!document.getElementById('dmRetryList'), note: ((document.getElementById('dmRestockNote') || {}).innerText || '').replace(/\s+/g, ' '),
        bundleBtn: ((document.getElementById('dmBundleBtn') || {}).textContent || '').trim(),
        notice: !!document.getElementById('restockNotice'), noticeBtn: !!document.getElementById('restockOpenListBtn'), detail: !!document.querySelector('.pdm-overlay.pdm-open'),
        cartOpen: !!document.getElementById('cartSheet')?.classList.contains('show'), gate: !!document.getElementById('lineMemberGate'), recov: !!document.getElementById('recoveryNoticeOverlay') }; });
    const rec = (page) => page.evaluate((k) => { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch (e) { return 'bad'; } }, OKEY);
    const recShown = (r) => !!(r && r !== 'bad' && (r.st || 'shown') === 'shown'); // 舊版紀錄沒有狀態欄位 → 視為「已顯示」
    const adds = (A) => A.st.events.filter((e) => e.name === 'add_to_cart');
    const views = (A) => A.st.events.filter((e) => e.name === 'view_item');
    const cartQ = (A) => A.page.evaluate(() => Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])));
    const closeAll = (A) => A.page.evaluate(() => { try { ProductDetailModal.close(); } catch (e) {} try { closeSheet('cartSheet'); } catch (e) {} try { const o = document.getElementById('demandOverlay'); if (o && o.classList.contains('show')) closeDemandSheet(); } catch (e) {} });
    const setCart = (A, obj) => A.page.evaluate((o) => { for (const k of Object.keys(cart)) delete cart[k]; for (const [id, q] of Object.entries(o)) { const p = allProducts.find((x) => String(x.id) === String(id)); if (p && q > 0) cart[id] = { product: p, qty: q }; } updateBar(); allProducts.forEach((p) => updateProductCard(p.id)); persistCart(); }, obj);
    const waitMine = (A) => until(async () => A.page.evaluate(() => typeof _pdMineValid === 'function' && _pdMineValid()), 10000);
    // 商品卡數量列：按鈕／文字（逐一列出可見文字，不只看有沒有例外）
    const footer = (A, pid) => A.page.evaluate((id) => { const c = document.getElementById('pc-' + id); if (!c) return null; const f = c.querySelector('.prod-footer'); const last = f && f.lastElementChild !== f.firstElementChild ? f.lastElementChild : null;
      return { html: last ? last.outerHTML.length : 0, parts: last ? (last.matches('button,span') ? [last] : Array.from(last.querySelectorAll('button,span')).filter((e) => !e.querySelector('button,span'))).map((e) => e.textContent.trim()) : [], text: last ? last.textContent.replace(/\s+/g, '') : '',
        inCart: ((c.querySelector('.card-in-cart') || {}).textContent || '').trim(), anyAdded: /已加入/.test(c.innerText) }; }, pid);
    const geom = (A, pid) => A.page.evaluate((id) => {
      const card = document.getElementById('pc-' + id); if (!card) return null;
      card.scrollIntoView({ block: 'center' });
      const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, r: b.right, b: b.bottom }; };
      const row = document.getElementById('dr-' + id); const bell = card.querySelector('.demand-bell');
      // 畫面上「看得到」的管理整列文字（寬高 > 2px 且直接含文字的元素）
      const visTxt = Array.from(card.querySelectorAll('*')).filter((e) => { const b = e.getBoundingClientRect(); return b.width > 2 && b.height > 2 && getComputedStyle(e).visibility !== 'hidden' && Array.from(e.childNodes).some((n) => n.nodeType === 3 && /管理登記|已登記|尚有/.test(n.textContent)); }).map((e) => e.textContent.trim());
      let hit = null;
      if (bell) { const b = bell.getBoundingClientRect(); const cx = b.left + b.width / 2, cy = b.top + b.height / 2; const e1 = document.elementFromPoint(cx, cy); const e2 = document.elementFromPoint(b.left - 3, cy); hit = { center: !!(e1 && e1.closest('.demand-bell')), edge: !!(e2 && e2.closest('.demand-bell')) }; }
      const body = card.querySelector('.prod-body'); const ft = card.querySelector('.prod-footer');
      return { card: r(card), img: r(card.querySelector('.prod-img-wrap')), row: r(row), rowMt: row ? getComputedStyle(row).marginTop : null, bell: r(bell), bellLabel: bell ? bell.textContent.trim() : '',
        ribbon: r(card.querySelector('.tag-ribbon')), caps: Array.from(card.querySelectorAll('.tag-capsule')).map(r), name: r(card.querySelector('.prod-name')),
        gapBelowFooter: body && ft ? Math.round(body.getBoundingClientRect().bottom - ft.getBoundingClientRect().bottom) : null, visTxt, hit,
        hdr: ((document.getElementById('myDemandsBtn') || {}).textContent || '').trim() };
    }, pid);
    const bigText = (A) => A.page.evaluate(() => { const els = Array.from(document.querySelectorAll('body *')); const fs = els.map((e) => parseFloat(getComputedStyle(e).fontSize) || 0); els.forEach((e, i) => { if (fs[i]) e.style.fontSize = (fs[i] * 1.3) + 'px'; }); });
    const hdrText = (A) => A.page.evaluate(() => ((document.getElementById('myDemandsBtn') || {}).textContent || '').trim());
    const pdm = (A) => A.page.evaluate(() => { const ov = document.querySelector('.pdm-overlay.pdm-open'); if (!ov) return { open: false };
      return { open: true, demand: ((ov.querySelector('.pdm-demand-btn') || {}).textContent || '').trim(), bundle: ((ov.querySelector('.pdm-bundle-btn') || {}).textContent || '').trim(),
        add: !!ov.querySelector('.pdm-add-btn'), addLabel: ((ov.querySelector('.pdm-add-btn') || {}).textContent || '').trim(), qty: Number((ov.querySelector('.pdm-qty-num') || {}).textContent || 0),
        note: ((ov.querySelector('.pdm-demand-note') || {}).innerText || '').replace(/\s+/g, ' ') }; });
    const openDetail = async (A, pid) => { await closeAll(A); await sleep(300); await A.page.evaluate((id) => openProductDetail(id, { entry: 'card' }), pid); await until(async () => (await pdm(A)).open, 4000); await sleep(400); return pdm(A); };
    const openList = async (A) => { await closeAll(A); await sleep(300); await A.page.evaluate(() => openMyDemandsSheet()); await until(async () => { const v = await ui(A.page); return v.shown && v.rows.length ? v : null; }, 8000); await sleep(300); return ui(A.page); };
    const PDREF = (rq) => /\/api\/product-demand\/product-ref/.test(rq.url());
    const MINE = (rq) => /\/api\/product-demand\/mine(\?|$)/.test(rq.url());
    const RESOLVE = (rq) => /\/api\/cart-recovery\/resolve-target/.test(rq.url());

    try {
      // ════════════ 本輪：同一通知再次點擊＋進站 LINE 登入接續 ════════════
      // 時鐘：伺服器、瀏覽器、資料庫皆為同一真實時鐘（C4_CLOCK_OFFSET_MS=0）；每個核心案例另斷言「第一次顯示 → 本次返回」< 30 分鐘。
      await setSettings({ line_member_gate_mode: 'entry', line_member_allow_skip: '0' });
      await editDb((db) => {
        const now = new RealDate().toISOString().replace('T', ' ').slice(0, 19);
        db.run(`INSERT INTO restock_notify_batches (batch_uuid, store_id, product_id, product_uuid, product_name_snapshot, fulfillment_mode, supply_date, notice_kind, message_text, link_url, message_hash, status, confirmed_at, completed_at, tracking_id)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ['00000000-0000-4000-9551-000000000981', STORE, P.r1, C45.puuid(P.r1), 'snap', 'takeout', C45.twDate(0), 'restock', 'msg2', 'https://example.invalid/', 'h981b', 'completed', now, now, RT.r1b]);
      });
      const openRows = async (pid, u) => (await dbq('SELECT c.open_key, c.line_user_id, b.tracking_id FROM restock_notify_clicks c JOIN restock_notify_batches b ON b.batch_uuid=c.batch_uuid WHERE c.store_id=? AND c.product_id=? ORDER BY c.id', [STORE, pid])).filter((x) => !u || x.line_user_id === u);
      const shownList = (A, ms = 20000) => until(async () => { const x = await ui(A.page); return x.shown && x.rows.length ? x : null; }, ms);
      const attr = (A) => A.page.evaluate((k) => { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch (e) { return null; } }, 'restock_attr_' + STORE);
      // 第一次：正式流程開啟（已登入、新的一次點擊），建立真實的 st:"shown" 紀錄與開啟紀錄
      async function firstOpen(A, u, url) {
        if (!/^http/.test(A.page.url())) { await A.page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await sleep(800); }
        await A.page.evaluate(([k, v]) => localStorage.setItem(k, v), [SKEY, sessVal(u)]);
        await A.page.goto(url, { waitUntil: 'domcontentloaded' });
        const v = await shownList(A); await sleep(1500);
        return { v, rec: await rec(A.page) };
      }
      // 本次：登出 → 明確再點同一通知 → 進站登入視窗 → 按 LINE 登入（離開本頁）→ 帶通知參數返回（continue）
      async function retapWithLogin(A, u, url, waitGateMs) {
        await A.page.evaluate((k) => localStorage.removeItem(k), SKEY);
        await A.page.goto(url, { waitUntil: 'domcontentloaded' });
        const g = await until(async () => (await ui(A.page)).gate, waitGateMs || 25000);
        await sleep(2500);
        const mid = { ui: await ui(A.page), rec: await rec(A.page), diag: await A.page.evaluate(() => (window.__RESTOCK_LINK_DIAG__ || {}).phase || '') };
        await A.page.click('#lmgLoginBtn').catch(() => {}); await sleep(800);
        const redirect = await A.page.evaluate(() => sessionStorage.getItem('__c45_login_redirect') || '');
        await A.page.evaluate(([k, v]) => localStorage.setItem(k, v), [SKEY, sessVal(u)]);
        const back = redirect.replace(/^https?:\/\/[^/]+/, C.s.base);
        await A.page.goto(back || url, { waitUntil: 'domcontentloaded' });
        const v = await shownList(A, 25000) || await ui(A.page); await sleep(1500);
        const diag = await A.page.evaluate(() => { try { return JSON.parse(sessionStorage.getItem('restock_link_diag_store_001') || 'null'); } catch (e) { return null; } });
        return { g: !!g, mid, redirect: back, v, rec: await rec(A.page), diag };
      }
      const under30 = (r0, r1) => !!(r0 && r1 && r0.at && r1.at && r1.at - r0.at >= 0 && r1.at - r0.at < 30 * 60 * 1000);

      await step('A1', 'N', async () => {
        const u = U(60); await reg(u, P.r1, 2);
        const A = await openPage({ url: null, sdk: true, tag: 'A1' });
        const url = linkUrl(P.r1, RT.r1);
        const f = await firstOpen(A, u, url);
        const c0 = await openRows(P.r1, u);
        const s = await retapWithLogin(A, u, url);
        const c1 = await openRows(P.r1, u); const at = await attr(A);
        await shot(A.page, 'a1_retap_login_return.png');
        // 同一次登入回呼重複到達、重新整理：不重複開窗、不重複計數
        await A.page.goto(s.redirect, { waitUntil: 'domcontentloaded' }); await sleep(6000);
        const vDup = await ui(A.page);
        await A.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(6000);
        const vRel = await ui(A.page); const c2 = await openRows(P.r1, u);
        ok(f.v && f.v.shown && recShown(f.rec) && c0.length === 1 && s.g && !s.mid.ui.shown && /line_gate_return/.test(s.redirect) && /product_ref/.test(s.redirect)
          && s.v.shown && s.v.pin && s.v.rows[0] === P.r1 && c1.length === 2 && c1[0].open_key !== c1[1].open_key && c1[1].line_user_id === u && at && at.open_key === c1[1].open_key
          && under30(f.rec, s.rec) && !vDup.shown && !vRel.shown && c2.length === 2 && views(A).length === 0 && adds(A).length === 0 && JSON.stringify(await cartQ(A)) === '{}' && A.st.orders === 0,
          'A1 [BR][DB] 同一通知已開過，30 分鐘內明確再點、需進站 LINE 登入、返回仍帶通知參數（continue）：本次正常開清單；後端以本次新的 open_key 記錄 1 次（共 2 次、識別不同、歸屬本人）；登入回呼重複到達與重新整理不重複開窗、不重複計數；無瀏覽／加購／訂單', 'N',
          JSON.stringify({ first: f.v && f.v.shown, rec0: f.rec, c0: c0.length, g: s.g, mid: s.mid, redirect: s.redirect.replace(C.s.base, ''), v: s.v, rec1: s.rec, diag: s.diag, c1, at, dup: vDup.shown, rel: vRel.shown, c2: c2.length }));
        await A.context.close();
      });
      await step('A2', 'N', async () => {
        const u = U(61); await reg(u, P.r1, 1);
        const A = await openPage({ url: null, sdk: true, liff: { initDelay: 9000 }, tag: 'A2' });
        const url = linkUrl(P.r1, RT.r1);
        const f = await firstOpen(A, u, url);
        const s = await retapWithLogin(A, u, url, 30000);
        const c1 = await openRows(P.r1, u);
        ok(f.v && f.v.shown && s.g && !s.mid.ui.shown && s.v.shown && s.v.pin && c1.length === 2 && c1[0].open_key !== c1[1].open_key && under30(f.rec, s.rec),
          'A2 [BR][DB] 同上且 LIFF 初始化較慢（替身延遲 9 秒）：登入返回後正常接續開清單，本次開啟記錄 1 次', 'N', JSON.stringify({ first: f.v && f.v.shown, mid: s.mid, v: s.v, rec1: s.rec, diag: s.diag, c1 }));
        await A.context.close();
      });
      await step('A9', 'N', async () => {
        // 同一分頁：U 已開過；再點同一通知時以另一位會員 V 登入 → 只顯示 V 的資料，本次開啟歸屬 V（新 open_key），不沿用 U 的歸因
        const u = U(68), v2 = U(69); await reg(u, P.r1, 3); await reg(v2, P.r1, 1);
        const A = await openPage({ url: null, sdk: true, tag: 'A9' });
        const url = linkUrl(P.r1, RT.r1);
        const f = await firstOpen(A, u, url);
        const at0 = await attr(A);
        const s = await retapWithLogin(A, v2, url);
        const qty = await A.page.evaluate(() => { try { const m = _pdMine(981); return m ? Number(m.desired_qty) : null; } catch (e) { return null; } });
        const at1 = await attr(A); const ru = await openRows(P.r1, u); const rv = await openRows(P.r1, v2);
        ok(f.v && f.v.shown && s.v.shown && s.v.pin && qty === 1 && ru.length === 1 && rv.length === 1 && rv[0].open_key !== ru[0].open_key && at1 && at0 && at1.open_key === rv[0].open_key && at1.open_key !== at0.open_key,
          'A9 [BR][DB] 同一分頁 U 已開過、再點時改以另一位會員 V 登入：只顯示 V 的登記（1 份），本次開啟以新 open_key 歸屬 V，不沿用 U 的開啟識別或歸因', 'N', JSON.stringify({ v: s.v, qty, ru, rv, at0, at1 }));
        await A.context.close();
      });
      await step('A3', 'G', async () => {
        const u = U(62); await reg(u, P.r1, 1);
        const A = await openPage({ url: null, sdk: true, tag: 'A3' });
        const url = linkUrl(P.r1, RT.r1);
        const f = await firstOpen(A, u, url);
        await A.page.goto(url, { waitUntil: 'domcontentloaded' }); // 已登入：不需登入的新一次點擊
        const v = await shownList(A) || await ui(A.page); await sleep(1500);
        const c1 = await openRows(P.r1, u);
        ok(f.v && f.v.shown && v.shown && v.pin && c1.length === 2 && c1[0].open_key !== c1[1].open_key,
          'A3 [BR][DB] 同一通知已開過、新一次點擊不需登入：正常新開啟，後端記錄第 2 次（新識別）', 'G', JSON.stringify({ v, c1 }));
        await A.context.close();
      });
      await step('A4', 'G', async () => {
        const u = U(63); await reg(u, P.r1, 1);
        const A = await openPage({ url: null, sdk: true, tag: 'A4' });
        const url = linkUrl(P.r1, RT.r1);
        await A.page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await sleep(800);
        const r0 = await rec(A.page);
        const s = await retapWithLogin(A, u, url);
        const c1 = await openRows(P.r1, u);
        await A.page.goto(s.redirect, { waitUntil: 'domcontentloaded' }); await sleep(6000);
        const vDup = await ui(A.page); const c2 = await openRows(P.r1, u);
        ok(r0 === null && s.g && s.v.shown && s.v.pin && c1.length === 1 && !vDup.shown && c2.length === 1,
          'A4 [BR][DB] 沒有舊紀錄：第一次點通知 → 進站登入 → 返回正常開清單、記錄 1 次；登入回呼重複到達不重複開窗、不重複計數', 'G', JSON.stringify({ r0, v: s.v, c1, dup: vDup.shown, c2: c2.length }));
        await A.context.close();
      });
      await step('A5', 'G', async () => {
        // 前一次為 displayed（略過登入後只看到登入入口）或 cancelled（顧客關閉），再點同一通知並登入
        await setSettings({ line_member_allow_skip: '1' });
        const res = {};
        for (const k of ['displayed', 'cancelled']) {
          const u = U(k === 'displayed' ? 64 : 65); await reg(u, P.r1, 1);
          const A = await openPage({ url: null, sdk: true, tag: 'A5' + k });
          const url = linkUrl(P.r1, RT.r1);
          await A.page.goto(url, { waitUntil: 'domcontentloaded' });
          await until(async () => (await ui(A.page)).gate, 25000); await sleep(2500);
          await A.page.click('#lmgSkipBtn').catch(() => {});
          await until(async () => (await ui(A.page)).shown, 10000); await sleep(800);
          if (k === 'cancelled') { await A.page.click('#dmClose').catch(() => {}); await sleep(500); }
          const r0 = await rec(A.page);
          const s = await retapWithLogin(A, u, url);
          res[k] = { r0, shown: s.v.shown, pin: s.v.pin, c: (await openRows(P.r1, u)).length };
          await A.context.close();
        }
        await setSettings({ line_member_allow_skip: '0' });
        ok(res.displayed.r0 && res.displayed.r0.st === 'displayed' && res.cancelled.r0 && res.cancelled.r0.st === 'cancelled' && res.displayed.shown && res.cancelled.shown && res.displayed.c === 1 && res.cancelled.c === 1,
          'A5 [BR][DB] 前一次為 displayed 或 cancelled，顧客明確再點並登入：正常開始新一次操作、開清單、記錄 1 次', 'G', JSON.stringify(res));
      });
      await step('A6', 'N', async () => {
        // 相容性（fixture，明確標示）：舊格式紀錄只有 k／at（上上一版寫入），之後明確再點並需登入
        const u = U(66); await reg(u, P.r1, 1);
        const A = await openPage({ url: null, sdk: true, tag: 'A6' });
        const url = linkUrl(P.r1, RT.r1);
        await A.page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await sleep(800);
        const legacyK = ['' + RT.r1, C45.puuid(P.r1), '', ''].join('|');
        await A.page.evaluate(([k, v]) => sessionStorage.setItem(k, v), [OKEY, JSON.stringify({ k: legacyK, at: Date.now() - 60e3 })]);
        const s = await retapWithLogin(A, u, url);
        const c1 = await openRows(P.r1, u);
        // 舊格式＋同一次開啟的延續（網址仍帶參數重新整理）：仍視為已開啟、不重開
        await A.page.evaluate(([k, v]) => sessionStorage.setItem(k, v), [OKEY, JSON.stringify({ k: legacyK, at: Date.now() - 60e3 })]);
        await A.page.evaluate((u2) => history.replaceState(null, '', u2), url); await A.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(6000);
        const vRel = await ui(A.page);
        ok(s.v.shown && s.v.pin && c1.length === 1 && !vRel.shown,
          'A6 [BR][DB]（fixture：舊格式 {k,at}）升級後：明確再點＋登入返回正常開清單、記錄 1 次；同一次開啟的重新整理仍沿用舊紀錄不重開', 'N', JSON.stringify({ v: s.v, rec1: s.rec, diag: s.diag, c1, rel: vRel.shown }));
        await A.context.close();
      });
      await step('A7', 'G', async () => {
        // 不同通知批次（同商品）、不同店別鍵（fixture）互不阻擋
        const u = U(67); await reg(u, P.r1, 1);
        const A = await openPage({ url: null, sdk: true, tag: 'A7' });
        const f = await firstOpen(A, u, linkUrl(P.r1, RT.r1));
        const otherStore = ['' + RT.r1b, C45.puuid(P.r1), '', ''].join('|');
        await A.page.evaluate(([v]) => sessionStorage.setItem('restock_link_opened_store_002', v), [JSON.stringify({ k: otherStore, at: Date.now(), st: 'shown' })]);
        const s = await retapWithLogin(A, u, linkUrl(P.r1, RT.r1b));
        const rows = await openRows(P.r1, u);
        ok(f.v && f.v.shown && s.v.shown && s.v.pin && rows.length === 2 && rows.map((r) => r.tracking_id).sort().join() === [RT.r1, RT.r1b].sort().join(),
          'A7 [BR][DB] 不同通知批次（同商品）＋另一店別鍵已有相同 k 的紀錄（fixture）：互不阻擋，各記錄 1 次', 'G', JSON.stringify({ v: s.v, rows }));
        await A.context.close();
      });
      await step('A8', 'G', async () => {
        const u = U(60);
        const A = await openPage({ u, sdk: true, tag: 'A8' }); await sleep(2500);
        const v = await ui(A.page);
        ok(!v.shown && !v.notice, 'A8 [BR] 普通點餐網址（本人有登記、已登入）：不自行跳出通知清單', 'G', JSON.stringify(v));
        await A.context.close();
      });
      await setSettings({ line_member_gate_mode: 'checkout' });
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
  const out = { root: H.ROOT, pass: sm.passCount, fail: sm.failCount, shots: SHOT_DIR, results: sm.results.map((r) => ({ ok: r.ok, name: r.name, detail: r.ok ? undefined : String(r.detail || '').slice(0, 2500) })) };
  if (process.env.R551_RESULT_FILE) fs.writeFileSync(process.env.R551_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R551_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
