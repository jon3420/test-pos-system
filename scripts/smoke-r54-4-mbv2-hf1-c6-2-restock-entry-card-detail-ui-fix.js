#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-entry-card-detail-ui-fix.js
// R54.4／MBV2-HF1-C6.2「補貨通知穩定開啟與商品登記介面簡化補修」—— 新驗收
// 同一份腳本、同一組業務斷言：先跑未修改基準（CART_DATE_INTENT_QUOTA_CONTEXT_FIX），再跑修正版與候選版。
//
// 測試層級：[BR] 本機 Chrome（Playwright）實際點擊；受控回應（暫停／放行／失敗／非 JSON／逾時）；外部主機一律攔截
//           [API] 正式 HTTP 路由（隔離資料庫）   [DB] 直接讀資料庫檔
// 分類：N＝本輪缺口（基準應失敗）；G＝既有正常行為（兩版都應通過）。
// 模擬邊界：LINE 登入以測試替身（假 LIFF SDK＋測試簽發的會員工作階段）；「LIFF 初始化較慢」以替身的 initDelay 重現；
//           LINE Pay 為替身且未啟用；不呼叫任何真實 LINE／LINE Pay／Sandbox。較大文字以「所有元素字級 ×1.3」模擬（非作業系統設定）。
// 時鐘：瀏覽器、伺服器、資料庫皆使用同一真實時鐘（C4_CLOCK_OFFSET_MS=0）。
// 環境變數：R550_STEP（步驟名稱正規式）、R550_SHOT_DIR、R550_RESULT_FILE
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
if (process.env.C4_CLOCK_OFFSET_MS === undefined) process.env.C4_CLOCK_OFFSET_MS = '0';
require('./lib/c4-test-clock');
const C45 = require('./lib/c45-common');
const { H, STORE, U, sleep } = C45;
let chromium = null; try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }

const SHOT_DIR = process.env.R550_SHOT_DIR || H.tmpDir('r550-shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });
const ok = (cond, name, cls, detail) => H.assert(!!cond, `${name} [${cls}]`, detail);
const STEP_RE = process.env.R550_STEP ? new RegExp(process.env.R550_STEP) : null;
async function step(name, cls, fn) { if (STEP_RE && !STEP_RE.test(name)) return; try { await fn(); } catch (e) { H.assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); } }
const RealDate = Date;
const LIB = path.join(__dirname, 'lib');
const CLOCK = path.join(LIB, 'c4-test-clock.js');
const D = H.tmpDir('r550-lp');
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
const RT = { r1: 'r550R1Track000000001', r2: 'r550R2Track000000001' };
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
  const C = await C45.boot('r550', { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout' }, seed, env: envFor() });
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
      // ════════════ 一、補貨通知開啟流程（會員 Gate：checkout 模式） ════════════
      await step('R1', 'G', async () => {
        const u = U(21); await reg(u, P.r1, 4); await reg(u, P.r2, 2);
        const A = await openPage({ u, url: linkUrl(P.r1, RT.r1), tag: 'R1' });
        const v = await until(async () => { const x = await ui(A.page); return x.shown && x.rows.length ? x : null; }, 10000) || await ui(A.page);
        await sleep(1500);
        const c = await clicksOf(P.r1, u); const r0 = await rec(A.page);
        const dr = await demandRow(u, P.r1);
        await shot(A.page, 'r1_list_open.png');
        ok(v.shown && v.view === 'list' && v.restock && v.pin && v.rows[0] === P.r1 && c === 1 && recShown(r0) && views(A).length === 0 && adds(A).length === 0 && JSON.stringify(await cartQ(A)) === '{}' && A.st.orders === 0 && dr && dr.desired_qty === 4 && dr.status === 'active',
          'R1 [BR][DB] 一般有效通知：開啟「我的補貨登記」並置頂本次通知商品，記錄 1 次開啟；不改購物車、不送單、不扣登記；不產生商品詳情瀏覽或加購事件', 'G', JSON.stringify({ v, c, r0, ev: A.st.events, dr }));
        // R1b：之後實際開商品詳情與加購，事件各 1 次（不與開清單混算）
        await closeAll(A); await sleep(400);
        await A.page.click('#pc-983 .prod-name').catch(() => {}); await until(async () => (await pdm(A)).open, 4000); await sleep(500);
        const v1 = views(A).filter((e) => e.pid === P.plain).length;
        await A.page.click('.pdm-overlay.pdm-open .pdm-add-btn').catch(() => {}); await sleep(1500);
        ok(v1 === 1 && views(A).length === 1 && adds(A).length === 1 && adds(A)[0].pid === P.plain && await clicksOf(P.r1, u) === 1,
          'R1b [BR] 開清單後再開商品詳情與加入：view_item 1 次、add_to_cart 1 次，通知開啟仍為 1 次（不重複、不混算）', 'G', JSON.stringify(A.st.events));
        await A.context.close();
      });
      await step('R12', 'G', async () => {
        const A = await openPage({ u: U(21), tag: 'R12' }); await sleep(2500);
        const v = await ui(A.page);
        ok(!v.shown && !v.notice, 'R12 [BR] 正常直接瀏覽點餐頁（本人有登記）：不自行跳出通知清單或通知提示', 'G', JSON.stringify(v));
        await A.context.close();
      });
      await step('R5', 'N', async () => {
        // 路徑 A（受控）：等待商品對照時顧客打開購物車 → 改顯示通知入口；清單尚未顯示，不得留下「已開啟」紀錄
        const u = U(25); await reg(u, P.r1, 1);
        const A = await openPage({ u, url: null, tag: 'R5' });
        A.st.hold = PDREF;
        await A.page.goto(linkUrl(P.r1, RT.r1), { waitUntil: 'domcontentloaded' });
        await until(async () => A.st.held.length > 0, 10000); await sleep(1200);
        await A.page.evaluate((id) => { addCart(id); openCartSheet(); }, P.plain); await sleep(600);
        A.st.hold = null; await release(A); await sleep(2500);
        const v0 = await ui(A.page); const r0 = await rec(A.page); const c0 = await clicksOf(P.r1, u);
        await shot(A.page, 'r5_deferred_notice.png');
        // 路徑 A 的接續：同一則通知網址以 LINE 登入返回（continue）進入 → 清單從未顯示，不得被去重紀錄擋住
        await A.page.goto(linkUrl(P.r1, RT.r1) + '&line_gate_return=checkout', { waitUntil: 'domcontentloaded' });
        const v1 = await until(async () => { const x = await ui(A.page); return x.shown && x.rows.length ? x : null; }, 12000) || await ui(A.page);
        await sleep(1200); const c1 = await clicksOf(P.r1, u);
        ok(!v0.shown && v0.noticeBtn && v0.cartOpen && !recShown(r0) && c0 === 0 && v1.shown && v1.pin && c1 === 1,
          'R5 [BR][DB] 顧客正在看購物車：不搶畫面、顯示通知入口、不留下「已開啟」紀錄；之後同一通知以登入返回接續進入時正常開啟並記錄 1 次', 'N', JSON.stringify({ v0, r0, c0, v1, c1 }));
        await A.context.close();
      });
      await step('R5b', 'G', async () => {
        const u = U(26); await reg(u, P.r1, 1);
        const A = await openPage({ u, url: null, tag: 'R5b' });
        A.st.hold = PDREF;
        await A.page.goto(linkUrl(P.r1, RT.r1), { waitUntil: 'domcontentloaded' });
        await until(async () => A.st.held.length > 0, 10000); await sleep(1200);
        await A.page.evaluate((id) => openProductDetail(id), P.plain); await sleep(600);
        A.st.hold = null; await release(A); await sleep(2500);
        const v0 = await ui(A.page);
        await A.page.evaluate(() => { try { ProductDetailModal.close(); } catch (e) {} }); await sleep(300);
        await A.page.click('#restockOpenListBtn').catch(() => {});
        const v1 = await until(async () => { const x = await ui(A.page); return x.shown && x.rows.length ? x : null; }, 8000) || await ui(A.page);
        await sleep(1200); const c1 = await clicksOf(P.r1, u); const r1 = await rec(A.page);
        await A.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(4000);
        const v2 = await ui(A.page); const c2 = await clicksOf(P.r1, u);
        ok(!v0.shown && v0.noticeBtn && v0.detail && v1.shown && v1.pin && c1 === 1 && recShown(r1) && !v2.shown && c2 === 1,
          'R5b [BR][DB] 商品詳情開啟中：保留通知入口；按入口才開清單並記錄 1 次；之後重新整理不重複開啟、不重複計數', 'G', JSON.stringify({ v0, v1, c1, r1, v2: v2.shown, c2 }));
        await A.context.close();
      });
      await step('R6', 'G', async () => {
        const u = U(27); await reg(u, P.r1, 2);
        const A = await openPage({ u, url: linkUrl(P.r1, RT.r1), tag: 'R6' });
        const v0 = await until(async () => { const x = await ui(A.page); return x.shown && x.rows.length ? x : null; }, 10000) || await ui(A.page);
        await sleep(1200);
        await A.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(4000);
        const v1 = await ui(A.page);
        await A.page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await sleep(2500);
        await A.page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {}); await sleep(4000);
        const v2 = await ui(A.page); const c = await clicksOf(P.r1, u);
        ok(v0.shown && !v1.shown && !v2.shown && c === 1, 'R6 [BR][DB] 去重：清單顯示後重新整理、返回都不重複開啟，開啟只記錄 1 次', 'G', JSON.stringify({ v0: v0.shown, v1: v1.shown, v2: v2.shown, c }));
        await A.context.close();
      });
      await step('R7', 'G', async () => {
        // 清單開啟、本人資料尚未回來時顧客關閉 → 重新整理不再自動開；顧客明確再點一次通知 → 正常開啟
        const u = U(28); await reg(u, P.r1, 1);
        const A = await openPage({ u, url: null, tag: 'R7' });
        A.st.hold = MINE;
        await A.page.goto(linkUrl(P.r1, RT.r1), { waitUntil: 'domcontentloaded' });
        await until(async () => (await ui(A.page)).shown, 10000); await sleep(500);
        await A.page.click('#dmClose').catch(() => {}); await sleep(300);
        A.st.hold = null; await release(A); await sleep(2000);
        const v0 = await ui(A.page); const c0 = await clicksOf(P.r1, u);
        await A.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(4000);
        const v1 = await ui(A.page);
        await A.page.goto(linkUrl(P.r1, RT.r1), { waitUntil: 'domcontentloaded' });
        const v2 = await until(async () => { const x = await ui(A.page); return x.shown && x.rows.length ? x : null; }, 10000) || await ui(A.page);
        await sleep(1200); const c2 = await clicksOf(P.r1, u);
        ok(!v0.shown && c0 === 0 && !v1.shown && v2.shown && v2.pin && c2 === 1,
          'R7 [BR][DB] 顧客關閉尚未載入完成的清單：舊回應不重開、重新整理不自動重開；顧客明確再點通知：正常開啟並記錄 1 次', 'G', JSON.stringify({ v0, c0, v1: v1.shown, v2, c2 }));
        await A.context.close();
      });
      await step('R8', 'G', async () => {
        const u = U(29), u2 = U(30); await reg(u, P.r1, 1); await reg(u2, P.r1, 1);
        const res = {};
        for (const k of ['manual', 'logout', 'switch']) {
          const A = await openPage({ u, url: null, tag: 'R8' + k });
          A.st.hold = PDREF;
          await A.page.goto(linkUrl(P.r1, RT.r1), { waitUntil: 'domcontentloaded' });
          await until(async () => A.st.held.length > 0, 10000); await sleep(1500);
          if (k === 'manual') { await A.page.evaluate(() => openMyDemandsSheet()); await sleep(800); await A.page.evaluate(() => closeDemandSheet()); }
          if (k === 'logout') { await A.page.evaluate((sk) => { localStorage.removeItem(sk); window.dispatchEvent(new Event('focus')); }, SKEY); }
          if (k === 'switch') { await A.page.evaluate(([sk, v]) => { localStorage.setItem(sk, v); window.dispatchEvent(new Event('focus')); }, [SKEY, sessVal(u2)]); }
          await sleep(600);
          A.st.hold = null; await release(A); await sleep(3000);
          const v = await ui(A.page);
          res[k] = { shown: v.shown, notice: v.notice, noticeBtn: v.noticeBtn, rec: await rec(A.page) };
          await A.context.close();
        }
        const c = await clicksOf(P.r1, u) + await clicksOf(P.r1, u2);
        ok(Object.values(res).every((x) => !x.shown && !x.noticeBtn && !recShown(x.rec)) && c === 0,
          'R8 [BR][DB] 等待中顧客手動開關清單／登出／換會員：舊回應不再開清單、不顯示舊入口、不記錄開啟', 'G', JSON.stringify({ res, c }));
      });
      await step('R9', 'G', async () => {
        const u = U(31); await reg(u, P.r1, 1);
        const res = {};
        const cases = [['ref502', PDREF, (h) => h.fulfill({ status: 502, contentType: 'text/html', body: '<html>bad</html>' })], ['refNonJson', PDREF, (h) => h.fulfill({ status: 200, contentType: 'text/plain', body: 'not json' })],
          ['refTimeout', PDREF, null], ['mine502', MINE, (h) => h.fulfill({ status: 502, contentType: 'text/html', body: '<html>bad</html>' })], ['mineNonJson', MINE, (h) => h.fulfill({ status: 200, contentType: 'text/plain', body: 'oops' })]];
        for (const [k, cond, how] of cases) {
          const A = await openPage({ u, url: null, tag: 'R9' + k });
          // 商品對照：只有一次請求 → 暫停後依情境回應；本人資料：在顧客按重新載入前，所有查詢都以同一種失敗回應
          if (k.startsWith('mine')) { const spec = k === 'mine502' ? { status: 502, contentType: 'text/html', body: '<html>bad</html>' } : { status: 200, contentType: 'text/plain', body: 'oops' }; A.st.fail = (rq) => (cond(rq) ? spec : null); }
          else { let n = 0; A.st.hold = (rq) => { if (cond(rq) && n === 0) { n++; return true; } return false; }; }
          await A.page.goto(linkUrl(P.r1, RT.r1), { waitUntil: 'domcontentloaded' });
          if (!k.startsWith('mine')) await until(async () => A.st.held.length > 0, 10000);
          if (how && !k.startsWith('mine')) { await sleep(300); await release(A, how); }
          const v = await until(async () => { const x = await ui(A.page); return x.shown && (x.rows.length || x.error) ? x : null; }, 12000) || await ui(A.page);
          await sleep(1200);
          const c0 = await clicksOf(P.r1, u);
          let v2 = null;
          if (v.retry) { A.st.fail = null; await A.page.click('#dmRetryList').catch(() => {}); v2 = await until(async () => { const x = await ui(A.page); return x.shown && x.rows.length ? x : null; }, 8000) || await ui(A.page); await sleep(1200); }
          res[k] = { shown: v.shown, rows: v.rows, error: v.error, retry: v.retry, note: v.note, c0, v2rows: v2 ? v2.rows : null, c1: await clicksOf(P.r1, u), ev: views(A).length + adds(A).length };
          await release(A, (h) => h.abort().catch(() => {}));
          await A.context.close();
        }
        const tot = await clicksOf(P.r1, u);
        ok(res.ref502.shown && res.ref502.rows.length === 1 && /暫時無法確認本次通知的商品/.test(res.ref502.note) && res.refNonJson.shown && /暫時無法確認/.test(res.refNonJson.note) && res.refTimeout.shown && /暫時無法確認/.test(res.refTimeout.note)
          && res.mine502.error && res.mine502.retry && res.mine502.c0 === 0 && (res.mine502.v2rows || []).length === 1 && res.mine502.c1 === 1 && res.mineNonJson.error && res.mineNonJson.c0 === 1 && (res.mineNonJson.v2rows || []).length === 1 && res.mineNonJson.c1 === 2
          && Object.values(res).every((x) => x.ev === 0),
          'R9 [BR][DB] 商品對照失敗／非 JSON／逾時：仍開啟本人清單並說明；本人資料失敗或非 JSON：顯示錯誤與重新載入、失敗時不記錄開啟，重試成功後才顯示；皆無瀏覽／加購事件', 'G', JSON.stringify({ res, tot }));
      });
      await step('R9f', 'N', async () => {
        // 本人資料一直沒有回應：不可無聲停在「載入中」；應出現可理解提示與重試，重試成功後才算開啟
        const u = U(32); await reg(u, P.r1, 1);
        const A = await openPage({ u, url: null, tag: 'R9f' });
        let n = 0; A.st.hold = (rq) => { if (MINE(rq) && n === 0) { n++; return true; } return false; };
        await A.page.goto(linkUrl(P.r1, RT.r1), { waitUntil: 'domcontentloaded' });
        await until(async () => A.st.held.length > 0, 10000);
        await until(async () => (await ui(A.page)).shown, 8000);
        await sleep(17000);
        const v = await ui(A.page); const c0 = await clicksOf(P.r1, u);
        await shot(A.page, 'r9f_mine_timeout.png');
        let v2 = null; if (v.retry) { await A.page.click('#dmRetryList').catch(() => {}); v2 = await until(async () => { const x = await ui(A.page); return x.shown && x.rows.length ? x : null; }, 8000); await sleep(1200); }
        const c1 = await clicksOf(P.r1, u);
        ok(v.shown && v.timeout && v.retry && !v.loading && c0 === 0 && v2 && v2.rows[0] === P.r1 && c1 === 1,
          'R9f [BR][DB] 本人資料逾時：顯示「讀取逾時」與重新載入（不無聲停在載入中、不記錄開啟）；重試成功後顯示並記錄 1 次', 'N', JSON.stringify({ v, c0, v2, c1 }));
        await release(A, (h) => h.abort().catch(() => {}));
        await A.context.close();
      });
      await step('R4', 'N', async () => {
        // 路徑 B：通知連結同時需要身分／購物車還原（Recovery）→ 還原優先；還原結束（含顧客關閉還原提示）後接續開啟清單
        const u = U(33); await reg(u, P.r1, 2);
        const A = await openPage({ u, url: null, tag: 'R4' });
        A.st.hold = RESOLVE;
        await A.page.goto(linkUrl(P.r1, RT.r1) + '&recovery_token=rt_fake_r550_token', { waitUntil: 'domcontentloaded' });
        const held = await until(async () => A.st.held.length > 0, 12000);
        await sleep(1500);
        const v0 = await ui(A.page);
        A.st.hold = null; await release(A); await sleep(2500);
        const v1 = await ui(A.page);
        if (v1.recov) { await A.page.click('#recoveryNoticeCloseBtn').catch(() => {}); }
        const v2 = await until(async () => { const x = await ui(A.page); return x.shown && x.rows.length ? x : null; }, 10000) || await ui(A.page);
        await sleep(1200); const c = await clicksOf(P.r1, u);
        await shot(A.page, 'r4_after_restore.png');
        ok(!!held && !v0.shown && !v1.shown && v2.shown && v2.pin && v2.rows[0] === P.r1 && c === 1,
          'R4 [BR][DB] 身分／購物車還原進行中不開清單（還原優先）；還原結束後接續開啟本人清單並記錄 1 次（不再永久略過）', 'N', JSON.stringify({ held: !!held, v0, v1, v2, c }));
        await A.context.close();
      });

      // ════════════ 二、進站登入（會員 Gate：entry 模式；LIFF 初始化較慢） ════════════
      await setSettings({ line_member_gate_mode: 'entry', line_member_allow_skip: '0' });
      await step('R2', 'N', async () => {
        const u = U(34); await reg(u, P.r1, 1);
        const A = await openPage({ url: null, sdk: true, liff: { initDelay: 9000 }, tag: 'R2' });
        await A.page.goto(linkUrl(P.r1, RT.r1), { waitUntil: 'domcontentloaded' });
        const g = await until(async () => (await ui(A.page)).gate, 25000);
        await sleep(4000);
        const v0 = await ui(A.page); const r0 = await rec(A.page);
        const diag0 = await A.page.evaluate(() => (window.__RESTOCK_LINK_DIAG__ || {}).stages || []);
        await shot(A.page, 'r2_gate_overlay.png');
        await A.page.click('#lmgLoginBtn').catch(() => {}); await sleep(800);
        const redirect = await A.page.evaluate(() => sessionStorage.getItem('__c45_login_redirect') || '');
        await A.page.evaluate(([k, v]) => localStorage.setItem(k, v), [SKEY, sessVal(u)]);
        await A.page.goto(redirect ? redirect.replace(/^https?:\/\/[^/]+/, C.s.base) : linkUrl(P.r1, RT.r1) + '&line_gate_return=entry', { waitUntil: 'domcontentloaded' });
        const v1 = await until(async () => { const x = await ui(A.page); return x.shown && x.rows.length ? x : null; }, 25000) || await ui(A.page);
        await sleep(1500); const c1 = await clicksOf(P.r1, u);
        await shot(A.page, 'r2_after_login_return.png');
        await A.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(13000);
        const v2 = await ui(A.page); const c2 = await clicksOf(P.r1, u);
        ok(!!g && !v0.shown && !recShown(r0) && /line_gate_return/.test(redirect) && v1.shown && v1.pin && c1 === 1 && !v2.shown && c2 === 1,
          'R2 [BR][DB] 進站登入視窗暫擋（LIFF 初始化較慢）：登入前不開清單、不留下「已開啟」紀錄；LINE 登入返回後接續開啟本人清單並記錄 1 次；重新整理不重複', 'N', JSON.stringify({ g: !!g, v0, r0, diag0, redirect: redirect.replace(/^https?:\/\/[^/]+/, ''), v1, c1, v2: v2.shown, c2 }));
        await A.context.close();
      });
      await setSettings({ line_member_allow_skip: '1' });
      await step('R3', 'N', async () => {
        const A = await openPage({ url: null, sdk: true, liff: { initDelay: 9000 }, tag: 'R3' });
        await A.page.goto(linkUrl(P.r1, RT.r1), { waitUntil: 'domcontentloaded' });
        const g = await until(async () => (await ui(A.page)).gate, 25000);
        await sleep(4000);
        const v0 = await ui(A.page);
        await A.page.click('#lmgSkipBtn').catch(() => {});
        const v1 = await until(async () => { const x = await ui(A.page); return x.shown ? x : null; }, 8000) || await ui(A.page);
        await shot(A.page, 'r3_after_skip_login_entry.png');
        ok(!!g && !v0.shown && !v1.gate && v1.shown && v1.view === 'list' && v1.restock && v1.login && !v1.rows.length,
          'R3 [BR] 進站登入視窗暫擋、顧客選擇略過：登入視窗關閉後接續開啟清單，未登入只顯示登入入口（不顯示任何本人資料）', 'N', JSON.stringify({ g: !!g, v0, v1 }));
        await A.context.close();
      });
      await setSettings({ line_member_gate_mode: 'checkout', line_member_allow_skip: '0' });

      // ════════════ 三、商品卡數量列（兩種加購模式） ════════════
      await step('C1', 'G', async () => {
        const A = await openPage({ u: U(40), tag: 'C1' });
        const f0 = await footer(A, P.plain);
        await A.page.click('#pc-983 .add-btn').catch(() => {}); await sleep(600);
        await A.page.click('#pc-983 .qty-ctrl .plus').catch(() => {}); await sleep(600);
        const f1 = await footer(A, P.plain); const q1 = (await cartQ(A))[P.plain];
        await A.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(3500);
        const f2 = await footer(A, P.plain);
        await shot(A.page, 'c1_quick_add_qty.png');
        ok(f0.parts.join('|') === '+' && f1.parts.join('|') === '−|2|+' && q1 === 2 && !f1.anyAdded && f2.parts.join('|') === '−|2|+' && !f2.anyAdded && adds(A).filter((x) => x.pid === P.plain).length === 2,
          'C1 [BR] 快速點餐：數量 0 只有＋；大於 0 為「−、數字、＋」（數字＝購物車實際份數）；重新整理（初次渲染）一致', 'G', JSON.stringify({ f0, f1, q1, f2 }));
        await A.context.close();
      });
      await setSettings({ line_order_add_mode: 'detail_first' });
      await step('C2', 'N', async () => {
        const A = await openPage({ u: U(41), tag: 'C2' });
        const f0 = await footer(A, P.plain);
        await A.page.click('#pc-983 .add-btn').catch(() => {}); await sleep(800);
        const d0 = await pdm(A); const q0 = Object.keys(await cartQ(A)).length;
        await A.page.click('.pdm-overlay.pdm-open .pdm-plus').catch(() => {}); await sleep(200);
        await A.page.click('.pdm-overlay.pdm-open .pdm-add-btn').catch(() => {}); await sleep(1500);
        await closeAll(A); await sleep(400);
        const f1 = await footer(A, P.plain); const q1 = (await cartQ(A))[P.plain];
        await shot(A.page, 'c2_detail_first_qty.png');
        // 再按＋：仍開啟詳情、不直接增加
        await A.page.click('#pc-983 .add-btn').catch(() => {}); await sleep(800);
        const d1 = await pdm(A); await closeAll(A); await sleep(300); const q2 = (await cartQ(A))[P.plain];
        await A.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(3500);
        const f2 = await footer(A, P.plain);
        ok(f0.parts.join('|') === '+' && d0.open && q0 === 0 && q1 === 2 && f1.parts.join('|') === '2|+' && f1.inCart === '2' && !f1.anyAdded && d1.open && q2 === 2 && f2.parts.join('|') === '2|+' && !f2.anyAdded,
          'C2 [BR] 先看商品再加購：數量 0 只有＋；大於 0 為「純數字＋」（不再顯示「已加入 N 份」）；＋仍開詳情、不直接增加；重新整理一致', 'N', JSON.stringify({ f0, d0: d0.open, q0, q1, f1, d1: d1.open, q2, f2 }));
        await A.context.close();
      });
      await setSettings({ line_order_add_mode: 'quick_add' });

      // ════════════ 四、已登記商品卡：照片右上角鈴鐺 ════════════
      const u32 = U(42); await reg(u32, P.r1, 4);
      const VPS = [[320, 640, false], [360, 740, false], [390, 844, false], [414, 896, false], [320, 640, true], [414, 896, true]];
      await step('C3', 'N', async () => {
        const out = [];
        for (const [w, h, big] of VPS) {
          const A = await openPage({ u: u32, viewport: { width: w, height: h }, tag: 'C3' + w });
          await waitMine(A); await sleep(600);
          if (big) { await bigText(A); await sleep(300); }
          const g = await geom(A, P.r1);
          await shot(A.page, `c3_card_bell_${w}${big ? '_bigtext' : ''}.png`);
          try { await A.page.locator('#pc-981').screenshot({ path: path.join(SHOT_DIR, `c3_card981_${w}${big ? '_bigtext' : ''}.png`) }); } catch (e) {}
          const g2 = await geom(A, P.r2); // 未登記、可購買商品（沒有入口列）作為高度對照
          const caps = g.caps || [];
          out.push({ w, big, row: g.row && Math.round(g.row.h), rowMt: g.rowMt, gap: g.gapBelowFooter, gap2: g2 && g2.gapBelowFooter, bell: g.bell && [Math.round(g.bell.w), Math.round(g.bell.h)], inImg: inside(g.bell, g.img), rightTop: g.bell && g.img ? (g.bell.r > g.img.x + g.img.w / 2 && g.bell.b < g.img.y + g.img.h / 2) : false,
            ovName: overlap(g.bell, g.name), ovRibbon: overlap(g.bell, g.ribbon), ovCaps: caps.some((c) => overlap(g.bell, c)), capsIn: caps.every((c) => inside(c, g.img)), hit: g.hit, visTxt: g.visTxt, label: g.bellLabel, hdr: g.hdr });
          await A.context.close();
        }
        ok(out.every((o) => o.bell && o.bell[0] >= 32 && o.bell[1] >= 32 && o.inImg && o.rightTop && !o.ovName && !o.ovRibbon && !o.ovCaps && o.capsIn && o.hit && o.hit.center && o.hit.edge && o.visTxt.length === 0 && (o.row === 0) && o.gap === o.gap2 && /已登記 4 份/.test(o.label)),
          'C3 [BR] 已登記商品卡（320／360／390／414 寬與較大文字）：底部管理整列與留白移除；照片右上角鈴鐺（≥32px、點擊範圍外擴）不遮住名稱、熱銷／優惠標記與「僅外帶」標示', 'N', JSON.stringify(out));
      });
      await step('C4', 'N', async () => {
        const A = await openPage({ u: u32, tag: 'C4' });
        await waitMine(A); await sleep(500);
        const hdr = await hdrText(A);
        const ev0 = A.st.events.length;
        const has = !!(await A.page.$('#pc-981 .demand-bell'));
        if (has) await A.page.tap('#pc-981 .demand-bell').catch(() => {});
        await sleep(1200);
        const v = await ui(A.page); const d = await pdm(A);
        const formQty = await A.page.evaluate(() => ((document.getElementById('dmQty') || {}).textContent || '').trim());
        await shot(A.page, 'c4_bell_opens_manage.png');
        ok(has && v.shown && v.view === 'item' && v.pid === P.r1 && formQty === '4' && !d.open && A.st.events.length === ev0 && JSON.stringify(await cartQ(A)) === '{}' && hdr === '🔔 我的補貨登記',
          'C4 [BR] 點鈴鐺：開啟該商品的既有登記管理（4 份）；不開商品詳情、不加入購物車、不產生事件；頁首入口為「🔔 我的補貨登記」', 'N', JSON.stringify({ has, v, formQty, d: d.open, ev: A.st.events.slice(ev0), hdr }));
        await A.context.close();
      });
      await step('C5', 'N', async () => {
        const A = await openPage({ u: u32, tag: 'C5' });
        await waitMine(A); await sleep(500);
        const mark = await A.page.evaluate(() => { const c = document.getElementById('pc-981'); c.__r550mark = 1; return 1; });
        await A.page.click('#pc-981 .add-btn').catch(() => {}); await sleep(1200); // 快速點餐：依登記一次補足 4 份
        const q = (await cartQ(A))[P.r1];
        const g = await geom(A, P.r1); const f = await footer(A, P.r1);
        const same = await A.page.evaluate(() => document.getElementById('pc-981').__r550mark === 1);
        await shot(A.page, 'c5_full_cart_bell_kept.png');
        ok(mark && q === 4 && g.bell && f.parts.join('|') === '−|4|+' && same && g.row && g.row.h === 0,
          'C5 [BR] 登記商品已放足購物車（4 份）：鈴鐺保留（加入購物車不等於登記完成）、數量列為「−、4、＋」；局部更新、不重建商品卡', 'N', JSON.stringify({ q, bell: !!g.bell, f, same, row: g.row }));
        await A.context.close();
      });
      await step('C6', 'N', async () => {
        const ua = U(43), ub = U(44); await reg(ua, P.r1, 2); await reg(ub, P.r2, 1);
        const A = await openPage({ u: ua, tag: 'C6' });
        await waitMine(A); await sleep(500);
        const bells = () => A.page.evaluate(() => Array.from(document.querySelectorAll('.demand-bell')).map((b) => Number(b.closest('.prod-card').id.replace('pc-', ''))));
        const s0 = await bells();
        // 換會員（本人資料暫停回應）：確認前不得顯示上一位會員的鈴鐺；確認後只顯示新會員的鈴鐺
        A.st.hold = MINE;
        await A.page.evaluate(([sk, v]) => { localStorage.setItem(sk, v); window.dispatchEvent(new Event('focus')); }, [SKEY, sessVal(ub)]);
        await until(async () => A.st.held.length > 0, 6000); await sleep(500);
        const s1 = await bells();
        A.st.hold = null; await release(A); await sleep(1500);
        const s2 = await bells();
        // 取消登記（經管理畫面）→ 鈴鐺移除；登出 → 全部移除
        await A.page.tap('#pc-982 .demand-bell').catch(() => {}); await sleep(800);
        await A.page.click('#dmCancel').catch(() => {}); await sleep(1500);
        const s3 = await bells(); const dr = await demandRow(ub, P.r2);
        await closeAll(A);
        await A.page.evaluate(([sk, v]) => { localStorage.setItem(sk, v); window.dispatchEvent(new Event('focus')); }, [SKEY, sessVal(ua)]); await sleep(1500);
        const s4 = await bells();
        await A.page.evaluate((sk) => { localStorage.removeItem(sk); window.dispatchEvent(new Event('focus')); }, SKEY); await sleep(1000);
        const s5 = await bells();
        ok(s0.join() === '981' && s1.length === 0 && s2.join() === '982' && s3.length === 0 && dr && dr.status !== 'active' && s4.join() === '981' && s5.length === 0,
          'C6 [BR][DB] 鈴鐺依後端確認的本人資料同步：換會員確認前不顯示上一位的鈴鐺、確認後只顯示本人；取消登記後移除；登出後移除', 'N', JSON.stringify({ s0, s1, s2, s3, dr, s4, s5 }));
        await A.context.close();
      });
      await step('C7', 'G', async () => {
        const u = U(45);
        const A = await openPage({ u, tag: 'C7' });
        await waitMine(A); await sleep(500);
        const btn = await A.page.evaluate(() => { const b = document.querySelector('#pc-985 .demand-btn'); if (!b) return null; const r = b.getBoundingClientRect(); return { t: b.textContent.trim(), h: Math.round(r.height), bell: b.classList.contains('demand-bell') }; });
        await A.page.click('#pc-985 .demand-btn').catch(() => {}); await sleep(800);
        const v = await ui(A.page); const sub = !!(await A.page.$('#dmSubmit'));
        await shot(A.page, 'c7_new_register_entry.png');
        ok(btn && btn.h >= 28 && !btn.bell && !/管理/.test(btn.t) && v.shown && v.view === 'item' && v.pid === P.paused && sub,
          'C7 [BR] 尚未登記、符合登記條件的商品：仍保留可見的新登記入口，點擊開啟登記表單', 'G', JSON.stringify({ btn, v, sub }));
        await A.page.click('#dmSubmit').catch(() => {}); await sleep(2000);
        await closeAll(A); await sleep(400);
        const g = await geom(A, P.paused); const dr = await demandRow(u, P.paused);
        ok(dr && dr.status === 'active' && g.bell && g.row && g.row.h === 0 && g.visTxt.length === 0,
          'C7b [BR][DB] 新登記成功後：該商品卡改為照片右上角鈴鐺（局部更新、無管理整列）', 'N', JSON.stringify({ dr, bell: !!g.bell, row: g.row, visTxt: g.visTxt }));
        await A.context.close();
      });
      await step('C8', 'N', async () => {
        const A = await openPage({ u: u32, tag: 'C8' });
        await waitMine(A); await sleep(500);
        await A.page.click('#pc-981 .prod-name').catch(() => {}); await until(async () => (await pdm(A)).open, 4000); await sleep(600);
        const d = await pdm(A);
        await shot(A.page, 'c8_detail_registered.png');
        ok(d.open && !d.demand && d.add && /你尚有 4 份補貨登記/.test(d.note) && d.qty === 4 && /4 份/.test(d.addLabel),
          'C8 [BR] 已登記商品詳情：移除「已登記 N 份・管理登記」按鈕；保留登記預選 4 份、提示與加入購物車', 'N', JSON.stringify(d));
        await A.context.close();
      });
      await step('C9', 'G', async () => {
        const A = await openPage({ u: U(46), tag: 'C9' });
        await waitMine(A); await sleep(500);
        const d = await openDetail(A, P.paused);
        await A.page.click('.pdm-overlay.pdm-open .pdm-demand-btn').catch(() => {}); await sleep(800);
        const v = await ui(A.page);
        ok(d.open && d.demand && !/管理/.test(d.demand) && v.shown && v.view === 'item' && v.pid === P.paused,
          'C9 [BR] 尚未登記商品（暫停販售）的詳情：新登記入口仍可用並開啟登記表單', 'G', JSON.stringify({ d, v }));
        await A.context.close();
      });

      // ════════════ 五、「我的登記商品，一起加入」 ════════════
      const u40 = U(50); await reg(u40, P.r1, 4); await reg(u40, P.r2, 2);
      const u41 = U(51); await reg(u41, P.r1, 4);
      const entries = async (A) => { const d1 = await openDetail(A, P.plain); const d2 = await openDetail(A, P.r1); const l = await openList(A); await closeAll(A); return { plain: d1.bundle, reg: d2.bundle, list: l.bundleBtn, rows: l.rows }; };
      await step('B1', 'N', async () => {
        const A = await openPage({ u: u40, tag: 'B1' }); await waitMine(A); await sleep(400);
        await setCart(A, { 981: 4, 982: 2 }); await sleep(500);
        const e = await entries(A);
        await A.page.evaluate(() => openMyDemandsSheet()); await sleep(1200); await shot(A.page, 'b1_list_all_in_cart.png'); await closeAll(A);
        ok(!e.plain && !e.reg && !e.list && e.rows.join() === '981,982',
          'B1 [BR] 登記 4＋2 份都已放足購物車：非登記商品詳情、已登記商品詳情、我的補貨登記清單都不顯示「一起加入」；本人清單仍列出兩筆登記', 'N', JSON.stringify(e));
        // B8：重新整理（購物車還原）後一致
        await A.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(3500); await waitMine(A);
        const q = await cartQ(A); const e2 = await entries(A);
        ok(q[P.r1] === 4 && q[P.r2] === 2 && !e2.plain && !e2.reg && !e2.list && e2.rows.join() === '981,982',
          'B8 [BR] 重新整理、購物車還原後結果一致（入口仍隱藏、份數不變、登記保留）', 'N', JSON.stringify({ q, e2 }));
        // B4：減少後恢復、清空後恢復
        await A.page.evaluate(() => { openCartSheet(); }); await sleep(800);
        await A.page.click('#cartItems button[onclick="chgQty(982,-1)"]').catch(() => {}); await sleep(600);
        await closeAll(A); const e3 = await entries(A);
        await A.page.evaluate(() => { try { clearCart(); } catch (e) { for (const k of Object.keys(cart)) delete cart[k]; updateBar(); persistCart(); } }); await sleep(800);
        const e4 = await entries(A);
        ok(/（1）/.test(e3.plain) && /（1）/.test(e3.reg) && /（1）/.test(e3.list) && /（2）/.test(e4.plain) && /（1）/.test(e4.reg) && /（2）/.test(e4.list),
          'B4 [BR] 購物車減少 1 份後入口恢復且只計 1 款；清空後恢復計 2 款（商品詳情排除當前商品：已登記商品詳情計 1）', 'N', JSON.stringify({ e3, e4 }));
        await A.context.close();
      });
      await step('B2', 'G', async () => {
        const A = await openPage({ u: u41, tag: 'B2' }); await waitMine(A); await sleep(400);
        await setCart(A, { 981: 2 }); await sleep(400);
        const d = await openDetail(A, P.plain); const l = await openList(A);
        await A.page.click('#dmBundleBtn').catch(() => {}); await sleep(1500);
        const rows = await A.page.evaluate(() => Array.from(document.querySelectorAll('.db-row')).map((r) => ({ pid: Number(r.dataset.pid), dis: r.querySelector('input').disabled, chk: r.querySelector('input').checked, txt: r.innerText.replace(/\s+/g, ' ') })));
        await A.page.click('#dbSubmit').catch(() => {}); await sleep(2000);
        const v = await ui(A.page); const q = await cartQ(A);
        await shot(A.page, 'b2_bundle_then_cart.png');
        ok(/（1）/.test(d.bundle) && /（1）/.test(l.bundleBtn) && rows.length === 1 && !rows[0].dis && rows[0].chk && /本次可加入 2 份/.test(rows[0].txt) && v.cartOpen && !v.shown && q[P.r1] === 4 && adds(A).filter((x) => x.pid === P.r1).reduce((s, x) => s + x.qty, 0) === 2,
          'B2/B9 [BR] 登記 4、購物車 2：入口保留（1 款）、可補 2 份；一起加入成功後直接開購物車（購物車 4 份、加購事件 2 份）', 'G', JSON.stringify({ d: d.bundle, l: l.bundleBtn, rows, v, q }));
        await A.context.close();
      });
      await step('B3', 'N', async () => {
        const A = await openPage({ u: u40, tag: 'B3' }); await waitMine(A); await sleep(400);
        await setCart(A, { 981: 2, 982: 2 }); await sleep(400);
        const e = await entries(A);
        await A.page.evaluate(() => openMyDemandsSheet()); await sleep(800); await A.page.click('#dmBundleBtn').catch(() => {}); await sleep(1500);
        const rows = await A.page.evaluate(() => Array.from(document.querySelectorAll('.db-row')).map((r) => ({ pid: Number(r.dataset.pid), dis: r.querySelector('input').disabled })));
        ok(/（1）/.test(e.plain) && /（1）/.test(e.list) && !e.reg && rows.some((r) => r.pid === P.r1 && !r.dis),
          'B3 [BR] 兩款登記只有一款未放足：入口數字只計該款（1）；已登記商品詳情排除當前商品後不顯示；一起加入畫面該款可勾選', 'N', JSON.stringify({ e, rows }));
        await A.context.close();
      });
      await step('B4b', 'N', async () => {
        // 詳情開啟中購物車被其他流程改變：入口即時同步
        const A = await openPage({ u: u40, tag: 'B4b' }); await waitMine(A); await sleep(400);
        await setCart(A, { 981: 4, 982: 2 }); await sleep(400);
        const d0 = await openDetail(A, P.plain);
        await A.page.evaluate(() => chgQty(982, -1)); await sleep(600);
        const d1 = await pdm(A);
        await A.page.evaluate(() => chgQty(982, 1)); await sleep(600);
        const d2 = await pdm(A);
        ok(d0.open && !d0.bundle && d1.open && /（1）/.test(d1.bundle) && d2.open && !d2.bundle,
          'B4b [BR] 詳情開啟中購物車份數改變：「一起加入」入口即時出現／隱藏，畫面維持在詳情', 'N', JSON.stringify({ d0, d1, d2 }));
        await A.context.close();
      });
      await step('B5', 'N', async () => {
        // 畫面上仍是舊按鈕（購物車已在別處補足、尚未重畫）：按下前重新計算，不開出全不可勾選的畫面（圖 916）
        const A = await openPage({ u: u40, tag: 'B5' }); await waitMine(A); await sleep(400);
        await setCart(A, { 981: 2, 982: 2 }); await sleep(400);
        const d0 = await openDetail(A, P.plain);
        await A.page.evaluate(() => { cart[981].qty = 4; }); // 只改資料、不觸發畫面更新（模擬畫面尚未更新的舊按鈕）
        await A.page.click('.pdm-overlay.pdm-open .pdm-bundle-btn').catch(() => {}); await sleep(1200);
        const v1 = await ui(A.page); const d1 = await pdm(A);
        await shot(A.page, 'b5_stale_detail_button.png');
        await closeAll(A); await sleep(300);
        await A.page.evaluate(() => { cart[981].qty = 2; updateBar(); }); await sleep(300);
        const l0 = await openList(A);
        await A.page.evaluate(() => { cart[981].qty = 4; });
        await A.page.click('#dmBundleBtn').catch(() => {}); await sleep(1200);
        const v2 = await ui(A.page);
        ok(/（1）/.test(d0.bundle) && v1.view !== 'bundle' && d1.open && !d1.bundle && /（1）/.test(l0.bundleBtn) && v2.shown && v2.view === 'list' && !v2.bundleBtn && v2.rows.join() === '981,982',
          'B5 [BR] 按下舊的「一起加入」前重新計算：已全部補足 → 不進入全不可勾選畫面，維持在原畫面並隱藏入口（詳情、清單皆同）', 'N', JSON.stringify({ d0: d0.bundle, v1, d1, l0: l0.bundleBtn, v2 }));
        await A.context.close();
      });
      await step('B7', 'N', async () => {
        const A = await openPage({ u: u41, tag: 'B7' }); await waitMine(A); await sleep(400);
        await setCart(A, { 981: 6 }); await sleep(400);
        const e = await entries(A); const q = await cartQ(A);
        ok(!e.plain && !e.list && q[P.r1] === 6 && e.rows.join() === '981',
          'B7 [BR] 購物車份數超過登記（6＞4）：不顯示入口、不減少購物車份數、登記保留', 'N', JSON.stringify({ e, q }));
        await A.context.close();
      });
      await step('B6', 'N', async () => {
        // 已購買 1、訂購中 1、購物車 → 尚待購買 3；購物車 3 → 不顯示；購物車 2 → 顯示且可補 1
        const u = U(52); await reg(u, P.r1, 5);
        await editDb((db) => {
          const r = H.q1(db, "SELECT id, request_uuid FROM product_demand_requests WHERE store_id=? AND line_user_id=? AND product_id=? AND status='active'", [STORE, u, P.r1]);
          db.run('UPDATE product_demand_requests SET settled_qty=1 WHERE id=?', [r.id]);
          db.run(`INSERT INTO product_demand_order_links (link_uuid, store_id, order_uuid, order_number, product_id, request_uuid, line_user_id, order_qty, applied_qty, state, payment_method, created_at, updated_at)
                  VALUES (?,?,?,?,?,?,?,?,0,'reserved','linepay',datetime('now'),datetime('now'))`, ['00000000-0000-4000-9550-00000000b6b6', STORE, '00000000-0000-4000-9550-0000000000b6', 'B6', P.r1, r.request_uuid, u, 1]);
        });
        const A = await openPage({ u, tag: 'B6' }); await waitMine(A); await sleep(400);
        const q0 = await A.page.evaluate(() => { const m = _pdMine(981); return m ? _pdQty(m) : null; });
        await setCart(A, { 981: 3 }); await sleep(400);
        const e3 = await entries(A);
        await setCart(A, { 981: 2 }); await sleep(400);
        const e2 = await entries(A);
        await A.page.evaluate(() => openMyDemandsSheet()); await sleep(800); await A.page.click('#dmBundleBtn').catch(() => {}); await sleep(1500);
        const rows = await A.page.evaluate(() => Array.from(document.querySelectorAll('.db-row')).map((r) => r.innerText.replace(/\s+/g, ' ')));
        ok(q0 && q0.settled === 1 && q0.reserved === 1 && q0.toBuy === 3 && !e3.plain && !e3.list && /（1）/.test(e2.plain) && /（1）/.test(e2.list) && rows.some((t) => /本次可加入 1 份/.test(t)),
          'B6 [BR][DB] 已購買 1、訂購中 1、購物車並存：尚待購買沿用後端（3）；購物車 3 不顯示入口；購物車 2 顯示入口、可補 1 份', 'N', JSON.stringify({ q0, e3, e2, rows }));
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
  const out = { root: H.ROOT, pass: sm.passCount, fail: sm.failCount, shots: SHOT_DIR, results: sm.results.map((r) => ({ ok: r.ok, name: r.name, detail: r.ok ? undefined : String(r.detail || '').slice(0, 2500) })) };
  if (process.env.R550_RESULT_FILE) fs.writeFileSync(process.env.R550_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R550_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
