#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-detail-notify-qty-capsule-bundle-fix.js
// R54.4／MBV2-HF1-C6.2「商品詳情補貨通知入口、數量膠囊與一起加入可用性補修」—— 新驗收
// 同一份腳本、同一組業務斷言：先跑未修改基準（RESTOCK_REOPEN_LOGIN_ATTEMPT_FIX），再跑修正版／候選版。
//
// 測試層級：[BR] 本機 Chrome（Playwright）實際點擊；受控回應（暫停／放行／改寫）；外部主機一律攔截
//           [API] 正式 HTTP 路由（隔離資料庫）   [DB] 直接讀資料庫檔
// 分類：N＝本輪缺口（基準應失敗）；G＝既有正常行為（兩版都應通過）。
// 模擬邊界：LINE 登入以測試替身（假 LIFF SDK＋測試簽發的會員工作階段）；LINE Pay 為替身且未啟用；
//           不呼叫任何真實 LINE／LINE Pay／Sandbox；「已通知」以資料庫直接寫入 accepted 的投遞紀錄（fixture）。
//           手機寬度為桌面 Chrome 的行動裝置模擬（isMobile＋hasTouch），不是真機；
//           較大文字以「所有元素字級 ×1.3」模擬（非作業系統設定）。
// 時鐘：瀏覽器、伺服器、資料庫皆使用同一真實時鐘（C4_CLOCK_OFFSET_MS=0）。
// 環境變數：R560_STEP（步驟名稱正規式）、R560_SHOT_DIR、R560_RESULT_FILE
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
if (process.env.C4_CLOCK_OFFSET_MS === undefined) process.env.C4_CLOCK_OFFSET_MS = '0';
require('./lib/c4-test-clock');
const C45 = require('./lib/c45-common');
const { H, STORE, U, sleep } = C45;
let chromium = null; try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }

const SHOT_DIR = process.env.R560_SHOT_DIR || H.tmpDir('r560-shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });
const ok = (cond, name, cls, detail) => H.assert(!!cond, `${name} [${cls}]`, detail);
const STEP_RE = process.env.R560_STEP ? new RegExp(process.env.R560_STEP) : null;
async function step(name, cls, fn) { if (STEP_RE && !STEP_RE.test(name)) return; try { await fn(); } catch (e) { H.assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); } }
const RealDate = Date;
const LIB = path.join(__dirname, 'lib');
const CLOCK = path.join(LIB, 'c4-test-clock.js');
const D = H.tmpDir('r560-lp');
const LP = { ctrl: path.join(D, 'ctrl.json'), state: path.join(D, 'state.json'), log: path.join(D, 'calls.jsonl'), real: path.join(D, 'real.txt'), unexpected: path.join(D, 'unexpected.txt') };
fs.writeFileSync(LP.ctrl, '{}'); fs.writeFileSync(LP.state, JSON.stringify({ tx: {} })); fs.writeFileSync(LP.log, ''); fs.writeFileSync(LP.real, ''); fs.writeFileSync(LP.unexpected, '');
const MSPATH = path.join(H.ROOT, 'utils', 'lineMemberSession.js');
const SESS = new Map();
const S = (u) => { if (!SESS.has(u)) SESS.set(u, execFileSync(process.execPath, ['-r', CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString()); return SESS.get(u); };

// 991 豬心（正常販售）、992 鳳爪（暫停販售）、993 毛豆（正常、不登記）、994 鴨賞（暫停、不登記 → 列表有「補貨通知我」）
// 995 預購品（今日額度已售完、可預約下個營業日）、996 高價品（$1,280，用於多位數膠囊）、997 額度滿（今日售完且預購已滿）
const P = { heart: 991, feet: 992, bean: 993, duck: 994, pre: 995, big: 996, full: 997 };
const PRODUCTS = [
  [991, '測試豬心', 0, 'available', { quota: 200, price: 80 }], [992, '測試鳳爪', 1, 'paused', { quota: 50, price: 70 }],
  [993, '測試毛豆', 2, 'available', { quota: 200, price: 40 }], [994, '測試鴨賞', 3, 'paused', { quota: 50, price: 90 }],
  [995, '測試預購品', 4, 'available', { quota: 5, price: 60 }], [996, '測試高價品', 5, 'available', { quota: 999, price: 1280 }],
  [997, '測試額度滿', 6, 'available', { quota: 5, price: 50 }],
];
const seed = (db) => {
  const set = (k, v) => db.run('INSERT OR REPLACE INTO settings (store_id,key,value) VALUES (?,?,?)', [STORE, k, String(v)]);
  set('line_payment_linepay_enabled', '0');
  db.run("UPDATE products SET line_preorder_daily=2000 WHERE store_id='store_001' AND id BETWEEN 991 AND 996");
  db.run("UPDATE products SET line_quota_sold=5 WHERE store_id='store_001' AND id IN (995,997)");
  db.run("UPDATE products SET line_preorder_daily=3, line_preorder_sold=3 WHERE store_id='store_001' AND id=997");
};
const envFor = () => ({ __nodeArgs: ['-r', CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), '-r', path.join(LIB, 'c54-linepay-mock.js')],
  C4_CLOCK_OFFSET_MS: '0', C51_LINEPAY_CTRL: LP.ctrl, C51_LINEPAY_STATE: LP.state, C51_LINEPAY_LOG: LP.log, C51_LINEPAY_REAL: LP.real, C53_LINEPAY_UNEXPECTED: LP.unexpected });
const overlap = (a, b) => !!(a && b && a.w > 0 && b.w > 0 && a.x < b.r - 0.5 && b.x < a.r - 0.5 && a.y < b.b - 0.5 && b.y < a.b - 0.5);
const inside = (a, b) => !!(a && b && a.x >= b.x - 0.5 && a.r <= b.r + 0.5 && a.y >= b.y - 0.5 && a.b <= b.b + 0.5);

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 商品詳情補貨通知入口、數量膠囊與一起加入可用性 驗收 ══════════');
  console.log('受測程式：' + H.ROOT);
  const C = await C45.boot('r560', { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout', line_order_add_mode: 'detail_first' }, seed, env: envFor() });
  const dbq = async (sql, params) => { await sleep(150); for (let i = 0; ; i++) { let db = null; try { db = await H.openDbFile(C.dbf); return H.q(db, sql, params); } catch (e) { if (i > 5) throw e; await sleep(300); } finally { try { if (db) db.close(); } catch {} } } };
  const editDb = async (fn) => { await C.s.stop(); await sleep(300); try { const db = await H.openDbFile(C.dbf); try { fn(db); H.saveDbFile(db, C.dbf); } finally { db.close(); } } finally { await C.restart(envFor()); C.tok = await H.login(C.s.base, STORE, 'pw001'); } };
  const setSettings = (kv) => editDb((db) => { for (const [k, v] of Object.entries(kv)) db.run('INSERT OR REPLACE INTO settings (store_id,key,value) VALUES (?,?,?)', [STORE, k, String(v)]); });
  const setSale = (pid, status) => editDb((db) => db.run('UPDATE products SET sale_status=? WHERE store_id=? AND id=?', [status, STORE, pid]));
  const pub = (m, p, b) => C45.pub(C.s.base, m, p, b);
  const reg = async (u, pid, qty, extra) => { const r = await pub('POST', '/api/product-demand/register', Object.assign({ member_session: S(u), product_id: pid, desired_qty: qty, fulfillment_pref: 'any' }, extra || {})); if (!r.json || !r.json.success) throw new Error('reg ' + pid + ' ' + r.text.slice(0, 200)); return r.json.data; };
  const revoke = async (u, pid) => { const r = await pub('POST', '/api/product-demand/consent/revoke', { member_session: S(u), product_id: pid }); if (!r.json || !r.json.success) throw new Error('revoke ' + r.text.slice(0, 200)); };
  const snap = async (u) => ({
    req: await dbq("SELECT product_id, desired_qty, fulfillment_pref, status, COALESCE(settled_qty,0) AS s FROM product_demand_requests WHERE store_id=? AND line_user_id=? ORDER BY id", [STORE, u]),
    cons: await dbq("SELECT product_id, status FROM product_demand_consents WHERE store_id=? AND line_user_id=? ORDER BY id", [STORE, u]),
    dlv: (await dbq('SELECT COUNT(*) AS n FROM restock_notify_deliveries WHERE store_id=?', [STORE]))[0].n,
  });
  const pageUrl = () => `${C.s.base}/line-order.html?store_id=${STORE}`;

  // ── 會員與登記（後端正式路由） ──
  const uA = U(61);    // 豬心 5、鳳爪 7（暫停） → 圖 948 的情境
  const uSub = U(62);  // 豬心 3（已訂閱）、鳳爪 2（訂閱後取消）
  const uAcc = U(63);  // 豬心 2（已訂閱且本週期已通知）
  const uB = U(64);    // 無登記（換會員）
  const uDate = U(66); // 豬心 2、預購品 2（多日期）
  const uCtx = U(67);  // 預購品 3（只能預約下個營業日）
  const uSet = U(68);  // 豬心 5（已購買 1、訂購中 1）
  const uFull = U(70); // 豬心 3、高價品 2（全部放足後減少）
  const uSync = U(69); // 鳳爪 2（恢復販售／再暫停同步）
  const uMix = U(71);  // 豬心 5、鳳爪 7、額度滿 2
  await reg(uA, P.heart, 5); await reg(uA, P.feet, 7);
  await reg(uSub, P.heart, 3, { notify_consent: true }); await reg(uSub, P.feet, 2, { notify_consent: true }); await revoke(uSub, P.feet);
  const accReq = await reg(uAcc, P.heart, 2, { notify_consent: true });
  await reg(uDate, P.heart, 2); await reg(uDate, P.pre, 2);
  await reg(uCtx, P.pre, 3);
  await reg(uSet, P.heart, 5);
  await reg(uFull, P.heart, 3); await reg(uFull, P.big, 2);
  await reg(uSync, P.feet, 2);
  await reg(uMix, P.heart, 5); await reg(uMix, P.feet, 7); await reg(uMix, P.full, 2);
  await editDb((db) => {
    const ru = H.q1(db, "SELECT request_uuid FROM product_demand_requests WHERE store_id=? AND line_user_id=? AND product_id=? AND status='active'", [STORE, uAcc, P.heart]).request_uuid;
    db.run(`INSERT INTO restock_notify_deliveries (delivery_uuid, batch_uuid, store_id, product_id, request_uuid, line_user_id, status, attempt_count, accepted_at)
            VALUES (?,?,?,?,?,?,'accepted',1,datetime('now'))`, ['00000000-0000-4000-9560-0000000acc01', '00000000-0000-4000-9560-0000000acc00', STORE, P.heart, ru, uAcc]);
    const r = H.q1(db, "SELECT id, request_uuid FROM product_demand_requests WHERE store_id=? AND line_user_id=? AND product_id=? AND status='active'", [STORE, uSet, P.heart]);
    db.run('UPDATE product_demand_requests SET settled_qty=1 WHERE id=?', [r.id]);
    db.run(`INSERT INTO product_demand_order_links (link_uuid, store_id, order_uuid, order_number, product_id, request_uuid, line_user_id, order_qty, applied_qty, state, payment_method, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,0,'reserved','linepay',datetime('now'),datetime('now'))`, ['00000000-0000-4000-9560-00000000c6c6', STORE, '00000000-0000-4000-9560-0000000000c6', 'C6', P.heart, r.request_uuid, uSet, 1]);
  });
  void accReq;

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
      await context.addInitScript(([skey, sess, ckey, cartv]) => {
        window.__C54_POLL_MS = 600000;
        try { if (!sessionStorage.getItem('__r560seed')) { sessionStorage.setItem('__r560seed', '1'); if (sess) localStorage.setItem(skey, sess); if (cartv) localStorage.setItem(ckey, cartv); } } catch (e) {}
      }, [SKEY, opts.u ? sessVal(opts.u) : '', CKEY, opts.cart || '']);
      const page = await context.newPage();
      const st = { events: [], held: [], hold: null, mut: [], rewrite: null };
      await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
      await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => { blocked.push(route.request().url().slice(0, 80)); return route.abort(); });
      await page.route(/\/api\//, async (route) => {
        const rq = route.request();
        if (st.hold && st.hold(rq)) { st.held.push(route); return; }
        if (st.rewrite) { const fn = st.rewrite(rq); if (fn) { const resp = await route.fetch(); let body = await resp.text(); try { body = JSON.stringify(fn(JSON.parse(body))); } catch (e) {} return route.fulfill({ response: resp, body }); } }
        return route.continue();
      });
      page.on('pageerror', (e) => errs.push((opts.tag || 'page') + ':' + e.message));
      page.on('dialog', (dl) => dl.accept());
      page.on('request', (r) => {
        const u = r.url();
        if (/\/api\/product-demand\/(register|subscribe|consent|cancel)/.test(u) && r.method() === 'POST') st.mut.push(u.replace(/^.*\/api\//, ''));
        if (/\/api\/analytics\/events/.test(u) && r.method() === 'POST') { try { const b = JSON.parse(r.postData() || '{}'); st.events.push({ name: b.event_name, pid: Number(b.product_id), qty: Number(b.quantity) }); } catch (e) {} }
      });
      if (opts.url !== null) {
        await page.goto(opts.url || pageUrl(), { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => typeof openProductDetail === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {});
        await sleep(opts.wait || 2500);
      }
      return { context, page, st };
    }
    const release = async (A) => { for (const h of A.st.held.splice(0)) { try { await h.continue(); } catch (e) {} } };
    const ui = (page) => page.evaluate(() => { const ov = document.getElementById('demandOverlay'); const shown = !!(ov && ov.classList.contains('show'));
      const s = (typeof _demandSheetState !== 'undefined' && _demandSheetState) || null;
      return { shown, view: s ? s.view : null, pid: s && s.productId != null ? Number(s.productId) : null,
        rows: shown ? Array.from(document.querySelectorAll('#dmList .dm-list-item')).map((r) => Number(r.dataset.pid)) : [],
        bundleBtn: ((document.getElementById('dmBundleBtn') || {}).textContent || '').trim(), detail: !!document.querySelector('.pdm-overlay.pdm-open'),
        dbRows: Array.from(document.querySelectorAll('#demandOverlay .db-row')).map((r) => ({ pid: Number(r.dataset.pid), dis: !!(r.querySelector('input') || {}).disabled })),
        dbNone: !!document.getElementById('dbNoneAddable'), dbContinue: !!document.getElementById('dbContinueShop'), dbBack: !!document.getElementById('dbBackList'), dbDefer: !!document.getElementById('dbDefer'),
        dbDates: Array.from(document.querySelectorAll('#demandOverlay .db-date-btn')).map((b) => b.dataset.date), dbEmpty: !!document.getElementById('dbEmpty'),
        cartOpen: !!document.getElementById('cartSheet')?.classList.contains('show') }; });
    const adds = (A) => A.st.events.filter((e) => e.name === 'add_to_cart');
    const cartQ = (A) => A.page.evaluate(() => Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])));
    const closeAll = (A) => A.page.evaluate(() => { try { ProductDetailModal.close(); } catch (e) {} try { closeSheet('cartSheet'); } catch (e) {} try { const o = document.getElementById('demandOverlay'); if (o && o.classList.contains('show')) closeDemandSheet(); } catch (e) {} });
    const setCart = (A, obj) => A.page.evaluate((o) => { for (const k of Object.keys(cart)) delete cart[k]; for (const [id, q] of Object.entries(o)) { const p = allProducts.find((x) => String(x.id) === String(id)); if (p && q > 0) cart[id] = { product: p, qty: q }; } updateBar(); allProducts.forEach((p) => updateProductCard(p.id)); persistCart(); }, obj);
    const waitMine = (A) => until(async () => A.page.evaluate(() => typeof _pdMineValid === 'function' && _pdMineValid()), 10000);
    const pdm = (A) => A.page.evaluate(() => { const ov = document.querySelector('.pdm-overlay.pdm-open'); if (!ov) return { open: false };
      const note = ov.querySelector('.pdm-demand-note');
      const nbtn = note ? Array.from(note.querySelectorAll('button')) : [];
      const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, r: b.right, b: b.bottom }; };
      const lines = note ? Array.from(note.querySelectorAll('.pdm-demand-line')).map((e) => e.textContent.trim()) : [];
      return { open: true, demand: ((ov.querySelector('.pdm-demand-btn') || {}).textContent || '').trim(), bundle: ((ov.querySelector('.pdm-bundle-btn') || {}).textContent || '').trim(),
        add: !!ov.querySelector('.pdm-add-btn'), addDisabled: !!(ov.querySelector('.pdm-add-btn') || {}).disabled, addLabel: ((ov.querySelector('.pdm-add-btn') || {}).textContent || '').trim(),
        qty: Number((ov.querySelector('.pdm-qty-num') || {}).textContent || 0), lines, noteBtn: nbtn.map((b) => b.textContent.trim()),
        noteBtnInFooter: !!ov.querySelector('.pdm-footer .pdm-demand-note-btn'),
        geo: { note: r(note), btn: r(nbtn[0]), qty: r(ov.querySelector('.pdm-qty-row')), footer: r(ov.querySelector('.pdm-footer')), add: r(ov.querySelector('.pdm-add-btn')), sheet: r(ov.querySelector('.pdm-sheet')) },
        standaloneManage: Array.from(ov.querySelectorAll('button')).some((b) => /已登記\s*\d+\s*份.*管理登記/.test(b.textContent)) }; });
    const openDetail = async (A, pid) => { await closeAll(A); await sleep(300); await A.page.evaluate((id) => openProductDetail(id, { entry: 'card' }), pid); await until(async () => (await pdm(A)).open, 4000); await sleep(400); return pdm(A); };
    const openList = async (A) => { await closeAll(A); await sleep(300); await A.page.evaluate(() => openMyDemandsSheet()); await until(async () => { const v = await ui(A.page); return v.shown && v.rows.length ? v : null; }, 8000); await sleep(300); return ui(A.page); };
    const entries = async (A, regPid) => { const d1 = await openDetail(A, P.bean); const d2 = await openDetail(A, regPid || P.heart); const d3 = await openDetail(A, P.feet); const l = await openList(A); await closeAll(A); return { plain: d1.bundle, reg: d2.bundle, feet: d3.bundle, list: l.bundleBtn, rows: l.rows }; };
    const MINE = (rq) => /\/api\/product-demand\/mine(\?|$)/.test(rq.url());
    const CFG = (rq) => /\/api\/product-demand\/config/.test(rq.url());
    // 商品卡數量控制組幾何（以實際畫面量測；不只看 class）
    const capsule = (A, pid) => A.page.evaluate((id) => {
      const card = document.getElementById('pc-' + id); if (!card) return null;
      card.scrollIntoView({ block: 'center' });
      const f = card.querySelector('.prod-footer'); const last = f && f.lastElementChild !== f.firstElementChild ? f.lastElementChild : null;
      const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, r: b.right, b: b.bottom }; };
      const num = last ? last.querySelector('.qnum') : null; const plus = last ? (last.querySelector('.plus') || last.querySelector('.add-btn')) : null; const minus = last ? last.querySelector('.minus') : null;
      const cs = (el) => el ? getComputedStyle(el) : null;
      const hit = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); const e = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return !!(e && (e === el || el.contains(e))); };
      return { cls: last ? last.className : '', tag: last ? last.tagName : '', text: last ? last.textContent.replace(/\s+/g, '') : '', anyAdded: /已加入/.test(card.innerText),
        box: r(last), num: r(num), plus: r(plus), minus: r(minus), card: r(card), price: r(card.querySelector('.prod-price')),
        radius: last ? parseFloat(cs(last).borderTopLeftRadius) || 0 : 0, radiusR: last ? parseFloat(cs(last).borderTopRightRadius) || 0 : 0,
        numBg: num ? cs(num).backgroundColor : '', plusBg: plus ? cs(plus).backgroundColor : '', plusColor: plus ? cs(plus).color : '', numColor: num ? cs(num).color : '',
        plusDisabled: !!(plus && plus.disabled), numHit: hit(num), plusHit: hit(plus), minusHit: hit(minus) };
    }, pid);
    const lum = (rgb) => { const m = String(rgb).match(/\d+(\.\d+)?/g); if (!m) return 1; const [r, g, b] = m.slice(0, 3).map(Number).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const greenish = (rgb) => { const m = String(rgb).match(/\d+/g); if (!m) return false; const [r, g, b] = m.map(Number); return g > r && g > b; };
    const contiguous = (c, withMinus) => !!(c && c.num && c.plus && c.box && Math.abs(c.num.r - c.plus.x) <= 1.5 && Math.abs(c.num.y - c.plus.y) <= 2 && Math.abs(c.num.b - c.plus.b) <= 2
      && (!withMinus || (c.minus && Math.abs(c.minus.r - c.num.x) <= 1.5)) && c.radius >= c.box.h / 2 - 1.5 && c.radiusR >= c.box.h / 2 - 1.5
      && greenish(c.numBg) && greenish(c.plusBg) && lum(c.numBg) > lum(c.plusBg) + 0.15 && lum(c.plusColor) > 0.8 && lum(c.numColor) < 0.2);
    const bigText = (A) => A.page.evaluate(() => { const els = Array.from(document.querySelectorAll('body *')); const fs = els.map((e) => parseFloat(getComputedStyle(e).fontSize) || 0); els.forEach((e, i) => { if (fs[i]) e.style.fontSize = (fs[i] * 1.3) + 'px'; }); });

    try {
      // ════════════ A：通知入口 ════════════
      await step('A1', 'G', async () => {
        const A = await openPage({ u: uA, tag: 'A1' }); await waitMine(A); await sleep(800);
        const c = await A.page.evaluate((ids) => ids.map((id) => { const card = document.getElementById('pc-' + id); if (!card) return null;
          const bell = card.querySelector('.demand-bell'); const btn = card.querySelector('.demand-btn:not(.demand-bell)');
          const row = card.querySelector('.demand-row'); const rb = row ? row.getBoundingClientRect() : null;
          // 畫面上「看得到」的文字（寬高 > 2px、直接含文字；鈴鐺的無障礙標籤為視覺隱藏，不算）
          const vis = Array.from(card.querySelectorAll('*')).filter((e) => { const b = e.getBoundingClientRect(); return b.width > 2 && b.height > 2 && getComputedStyle(e).visibility !== 'hidden' && Array.from(e.childNodes).some((n) => n.nodeType === 3 && /已登記\s*\d+\s*份|管理登記/.test(n.textContent)); }).map((e) => e.textContent.trim());
          return { id, bell: !!bell, btn: btn ? btn.textContent.trim() : '', rowH: rb ? Math.round(rb.height) : 0, manageTxt: vis.length > 0, vis }; }), [P.heart, P.feet, P.duck]);
        const hdr = await A.page.evaluate(() => ((document.getElementById('myDemandsBtn') || {}).textContent || '').trim());
        const cfg = await A.page.evaluate(() => ({ na: _demandConfig.notify_available, mode: _demandConfig.subscribe_mode }));
        await shot(A.page, 'a1_list_bell_and_notify_button.png');
        ok(c[0].bell && !c[0].btn && c[0].rowH === 0 && !c[0].manageTxt && c[1].bell && !c[1].btn && c[1].rowH === 0 && !c[1].manageTxt && !c[2].bell && /補貨通知我/.test(c[2].btn) && /我的補貨登記/.test(hdr) && cfg.na === true,
          'A1 [BR] 商品列表維持現況：已登記（正常／暫停）只有照片右上角鈴鐺、卡片下方無整列按鈕與「已登記・管理登記」；未登記暫停商品維持「🔔 補貨通知我」；頁首「我的補貨登記」維持', 'G', JSON.stringify({ c, hdr, cfg }));
        await A.context.close();
      });
      await step('A2', 'N', async () => {
        const A = await openPage({ u: uA, tag: 'A2' }); await waitMine(A); await sleep(400);
        const d = await openDetail(A, P.heart);
        await shot(A.page, 'a2_detail_available_notify_entry.png');
        const g = d.geo;
        ok(d.open && /你尚有 5 份補貨登記/.test(d.lines.join()) && d.noteBtn.length === 1 && d.noteBtn[0] === '🔔 補貨通知我' && !d.noteBtnInFooter && inside(g.btn, g.note) && g.btn.h >= 36
          && !overlap(g.btn, g.qty) && !overlap(g.note, g.qty) && g.add && !overlap(g.add, g.btn) && d.add && !d.addDisabled && !d.standaloneManage && !d.demand,
          'A2 [BR] 正常販售、已登記未訂閱：詳情綠色登記說明框底部有「🔔 補貨通知我」（在說明框內、不在固定底部、不擠壓數量列）；加入購物車仍為主要操作；無獨立「已登記 N 份・管理登記」按鈕', 'N', JSON.stringify(d));
        await A.context.close();
      });
      await step('A3', 'N', async () => {
        const A = await openPage({ u: uA, tag: 'A3' }); await waitMine(A); await sleep(400);
        const d = await openDetail(A, P.feet);
        await shot(A.page, 'a3_detail_paused_notify_entry.png');
        ok(d.open && /你尚有 7 份補貨登記/.test(d.lines.join()) && d.lines.some((t) => /此商品目前無法加入購物車，你的登記會保留/.test(t)) && d.noteBtn.join() === '🔔 補貨通知我' && inside(d.geo.btn, d.geo.note) && !d.noteBtnInFooter
          && (!d.add || d.addDisabled) && !d.standaloneManage && !d.demand,
          'A3 [BR] 暫停販售、已登記：詳情綠色說明框（含「此商品目前無法加入購物車，你的登記會保留」）底部有通知入口；加入購物車仍停用；無獨立管理登記按鈕', 'N', JSON.stringify(d));
        await A.context.close();
      });
      await step('A4', 'N', async () => {
        const res = {};
        let A = await openPage({ u: uSub, tag: 'A4s' }); await waitMine(A); await sleep(400);
        res.mine = await A.page.evaluate(() => ({ h: _pdMine(991) && _pdMine(991).notify_consent, f: _pdMine(992) && _pdMine(992).notify_consent }));
        res.sub = await openDetail(A, P.heart); res.rev = await openDetail(A, P.feet);
        await shot(A.page, 'a4_detail_subscribed.png');
        await A.context.close();
        A = await openPage({ u: uAcc, tag: 'A4a' }); await waitMine(A); await sleep(400);
        res.accMine = await A.page.evaluate(() => { const m = _pdMine(991); return m ? { c: m.notify_consent, n: m.restock_notify } : null; });
        res.acc = await openDetail(A, P.heart);
        await A.context.close();
        await setSettings({ restock_notify_enabled: '0' });
        A = await openPage({ u: uSub, tag: 'A4o' }); await waitMine(A); await sleep(800);
        res.offCfg = await A.page.evaluate(() => _demandConfig.notify_available);
        res.off = await openDetail(A, P.heart); res.offFeet = await openDetail(A, P.feet);
        // 點擊後仍可管理既有登記（同一張表單：份數、取消登記）
        await A.page.click('.pdm-overlay.pdm-open .pdm-demand-note button').catch(() => {}); await sleep(900);
        res.offSheet = await ui(A.page); res.offForm = await A.page.evaluate(() => ({ cancel: !!document.getElementById('dmCancel'), consentBox: !!document.getElementById('dmConsent'), subscribe: !!document.getElementById('dmSubscribe') }));
        await shot(A.page, 'a4_notify_off_manage.png');
        await A.context.close();
        await setSettings({ restock_notify_enabled: '1' });
        ok(res.mine.h === 'granted' && res.mine.f === 'revoked' && res.sub.noteBtn.join() === '🔔 管理補貨通知' && res.rev.noteBtn.join() === '🔔 補貨通知我'
          && res.accMine && res.accMine.c === 'granted' && res.accMine.n === 'accepted' && res.acc.noteBtn.length === 1 && !/🔔|通知我/.test(res.acc.noteBtn[0])
          && res.offCfg === false && res.off.noteBtn.length === 1 && !/🔔|通知/.test(res.off.noteBtn[0]) && res.offFeet.noteBtn.length === 1 && !/🔔|通知/.test(res.offFeet.noteBtn[0])
          && res.offSheet.shown && res.offSheet.view === 'item' && res.offSheet.pid === P.feet && res.offForm.cancel && !res.offForm.consentBox && !res.offForm.subscribe,
          'A4 [BR][API] 文案依後端本週期狀態：已有效訂閱 →「🔔 管理補貨通知」；已取消 →「🔔 補貨通知我」；本週期已通知 → 不顯示訂閱承諾（管理登記）；通知功能關閉 → 不顯示通知承諾，點擊仍開啟該商品登記表單可管理／取消', 'N', JSON.stringify(res));
      });
      await step('A5', 'N', async () => {
        const res = {};
        const s0 = await snap(uA);
        const A = await openPage({ u: uA, tag: 'A5' }); await waitMine(A); await sleep(400);
        await setCart(A, { [P.bean]: 1 }); await sleep(300);
        const q0 = await cartQ(A); const ev0 = A.st.events.filter((e) => e.name !== 'view_item').length; // 開啟詳情本身的 view_item 屬既有行為
        for (const pid of [P.heart, P.feet]) {
          const d = await openDetail(A, pid);
          await A.page.click('.pdm-overlay.pdm-open .pdm-demand-note button').catch(() => {}); await sleep(1000);
          const v = await ui(A.page);
          const form = await A.page.evaluate(() => ({ qty: Number((document.getElementById('dmQty') || {}).textContent || 0), pref: (document.querySelector('input[name="dmPref"]:checked') || {}).value || null, consent: !!(document.getElementById('dmConsent') || {}).checked, submit: ((document.getElementById('dmSubmit') || {}).textContent || '').trim() }));
          if (pid === P.feet) await shot(A.page, 'a5_paused_notify_sheet.png');
          res[pid] = { btn: d.noteBtn, v, form };
          await closeAll(A); await sleep(400);
        }
        // 暫停販售：通知入口可操作，但仍不能加購
        const dPaused = await openDetail(A, P.feet);
        await A.page.evaluate(() => { try { addCart(992); } catch (e) {} }); await sleep(500);
        const q1 = await cartQ(A);
        await closeAll(A); await sleep(1200);
        const s1 = await snap(uA);
        ok(res[P.heart].v.shown && res[P.heart].v.view === 'item' && res[P.heart].v.pid === P.heart && !res[P.heart].v.detail && res[P.heart].form.qty === 5 && res[P.heart].form.pref === 'any' && !res[P.heart].form.consent
          && res[P.feet].v.shown && res[P.feet].v.view === 'item' && res[P.feet].v.pid === P.feet && res[P.feet].form.qty === 7
          && A.st.mut.length === 0 && JSON.stringify(s0) === JSON.stringify(s1) && JSON.stringify(q0) === JSON.stringify(q1) && !q1[P.feet] && A.st.events.filter((e) => e.name !== 'view_item').length === ev0 && adds(A).length === 0
          && (!dPaused.add || dPaused.addDisabled),
          'A5 [BR][DB] 點擊通知入口：直接開啟「該商品」既有登記／通知表單（份數、偏好照舊、未預先勾選）；不送出登記／訂閱／取消、不改登記份數與同意紀錄、不發送通知、不改購物車、不產生事件；暫停販售仍不能加購', 'N', JSON.stringify({ res, mut: A.st.mut, s0, s1, q0, q1, ev: A.st.events, dPaused: { add: dPaused.add, dis: dPaused.addDisabled, btn: dPaused.noteBtn } }));
        await A.context.close();
      });
      await step('A6', 'N', async () => {
        const res = {};
        // (a) 本人資料晚到：顧客已手動調整數量 → 入口出現，但不重設數量
        let A = await openPage({ u: uA, url: null, tag: 'A6a' });
        A.st.hold = MINE;
        await A.page.goto(pageUrl(), { waitUntil: 'domcontentloaded' });
        await A.page.waitForFunction(() => typeof openProductDetail === 'function' && Array.isArray(allProducts) && allProducts.length > 0, null, { timeout: 20000 }).catch(() => {});
        await until(async () => A.st.held.length > 0, 8000); await sleep(800);
        await A.page.evaluate(() => openProductDetail(991, { entry: 'card' })); await sleep(500);
        res.a0 = await pdm(A);
        await A.page.click('.pdm-overlay.pdm-open .pdm-plus').catch(() => {}); await A.page.click('.pdm-overlay.pdm-open .pdm-plus').catch(() => {}); await sleep(300);
        A.st.hold = null; await release(A); await waitMine(A); await sleep(1200);
        res.a1 = await pdm(A);
        await A.context.close();
        // (b) 公開設定晚到：入口文案由「管理」更新為「補貨通知我」，數量不重設、詳情不重開
        A = await openPage({ u: uA, url: null, tag: 'A6b' });
        A.st.hold = CFG;
        await A.page.goto(pageUrl(), { waitUntil: 'domcontentloaded' });
        await A.page.waitForFunction(() => typeof openProductDetail === 'function' && Array.isArray(allProducts) && allProducts.length > 0, null, { timeout: 20000 }).catch(() => {});
        await waitMine(A); await sleep(600);
        await A.page.evaluate(() => openProductDetail(991, { entry: 'card' })); await sleep(500);
        res.b0 = await pdm(A);
        await A.page.click('.pdm-overlay.pdm-open .pdm-minus').catch(() => {}); await sleep(200);
        const qb = (await pdm(A)).qty;
        A.st.hold = null; await release(A); await sleep(1500);
        res.b1 = await pdm(A); res.bq = qb;
        // 已關閉的詳情：晚到資料不重開
        await closeAll(A); await sleep(300);
        await A.page.evaluate(() => { try { _pdDetailNoteActionSync && _pdDetailNoteActionSync(); } catch (e) {} try { _pdDetailRefresh(); } catch (e) {} }); await sleep(300);
        res.b2 = await pdm(A);
        await A.context.close();
        // (c) 換會員 A→B（本人資料暫停回應）：確認前不顯示 A 的登記與入口；B 無登記 → 無說明框與入口；B→A → 恢復 A
        A = await openPage({ u: uA, tag: 'A6c' }); await waitMine(A); await sleep(400);
        res.c0 = await openDetail(A, P.heart);
        A.st.hold = MINE;
        await A.page.evaluate(([sk, v]) => { localStorage.setItem(sk, v); window.dispatchEvent(new Event('focus')); }, [SKEY, sessVal(uB)]);
        await until(async () => A.st.held.length > 0, 6000); await sleep(500);
        res.c1 = await pdm(A);
        A.st.hold = null; await release(A); await sleep(1500);
        res.c2 = await pdm(A);
        await A.page.evaluate(([sk, v]) => { localStorage.setItem(sk, v); window.dispatchEvent(new Event('focus')); }, [SKEY, sessVal(uA)]); await sleep(1800);
        res.c3 = await openDetail(A, P.heart);
        await A.context.close();
        ok(res.a0.open && res.a0.noteBtn.length === 0 && res.a1.open && res.a1.noteBtn.join() === '🔔 補貨通知我' && res.a1.qty === 3
          && res.b0.open && res.b0.noteBtn.length === 1 && !/🔔|通知/.test(res.b0.noteBtn[0]) && res.b1.open && res.b1.noteBtn.join() === '🔔 補貨通知我' && res.b1.qty === res.bq && !res.b2.open
          && res.c0.noteBtn.join() === '🔔 補貨通知我' && res.c1.open && res.c1.noteBtn.length === 0 && !/你尚有/.test(res.c1.lines.join()) && res.c2.open && res.c2.noteBtn.length === 0 && !/你尚有/.test(res.c2.lines.join())
          && res.c3.noteBtn.join() === '🔔 補貨通知我' && /你尚有 5 份/.test(res.c3.lines.join()),
          'A6 [BR] 非同步更新：本人資料晚到 → 入口出現但不重設顧客手動數量；設定晚到 → 文案由管理更新為「補貨通知我」、數量不變；已關閉的詳情不重開；換會員確認前／後不顯示上一位會員的登記與入口，B→A 後恢復', 'N', JSON.stringify(res));
      });
      await step('A7', 'G', async () => {
        const A = await openPage({ u: uA, tag: 'A7' }); await waitMine(A); await sleep(400);
        const d = await openDetail(A, P.duck);
        await shot(A.page, 'a7_unregistered_paused_detail.png');
        await A.page.click('.pdm-overlay.pdm-open .pdm-demand-btn').catch(() => {}); await sleep(900);
        const v = await ui(A.page);
        ok(d.open && /補貨/.test(d.demand) && !/管理/.test(d.demand) && !d.standaloneManage && v.shown && v.view === 'item' && v.pid === P.duck && A.st.mut.length === 0,
          'A7 [BR] 未登記暫停商品詳情：沿用既有新登記入口（開啟該商品表單、不自動送出）；不出現獨立「已登記・管理登記」', 'G', JSON.stringify({ d, v, mut: A.st.mut }));
        await A.context.close();
      });

      // ════════════ B：數量膠囊 ════════════
      await step('B1', 'N', async () => {
        const A = await openPage({ u: uB, tag: 'B1' }); await sleep(400);
        await setCart(A, { [P.bean]: 3 }); await sleep(400);
        const c = await capsule(A, P.bean); const c0 = await capsule(A, P.heart);
        await shot(A.page, 'b1_detail_first_capsule.png');
        ok(c && /qty-capsule/.test(c.cls) && c.text === '3+' && !c.anyAdded && contiguous(c, false) && c.numHit && c.plusHit && c0 && c0.tag === 'DIV' && !/qty-capsule/.test(c0.cls) && c0.text === '+' && c0.plusHit,
          'B1 [BR] detail_first：購物車有該商品時數字與＋形成連續圓角膠囊（淺綠數字區深色字、較深綠＋區白字、左右圓角、只顯示實際數量、無「已加入」）；尚未加入時維持單一＋', 'N', JSON.stringify({ c, c0 }));
        await A.context.close();
      });
      await step('B2', 'G', async () => {
        const A = await openPage({ u: uB, tag: 'B2' }); await sleep(400);
        await setCart(A, { [P.bean]: 3 }); await sleep(400);
        await A.page.click('#pc-993 .prod-footer .add-btn').catch(() => {}); await sleep(700);
        const d = await pdm(A); const q = await cartQ(A); const a = adds(A).length;
        await closeAll(A); await sleep(400);
        await A.page.click('#pc-994 .prod-footer').catch(() => {}); await sleep(200);
        ok(d.open && q[P.bean] === 3 && a === 0, 'B2 [BR] detail_first：＋開啟商品詳情，不直接加一（購物車仍 3、無加購事件）', 'G', JSON.stringify({ d: d.open, q, a }));
        await A.context.close();
      });
      await step('B2b', 'N', async () => {
        const A = await openPage({ u: uB, tag: 'B2b' }); await sleep(400);
        await setCart(A, { [P.bean]: 3 }); await sleep(400);
        await A.page.click('#pc-993 .prod-footer .qnum').catch(() => {}); await sleep(700);
        const d = await pdm(A); const q = await cartQ(A);
        ok(!d.open && q[P.bean] === 3 && adds(A).length === 0, 'B2b [BR] detail_first：點數字區不增加份數，也不冒泡開啟商品詳情', 'N', JSON.stringify({ d: d.open, q }));
        await A.context.close();
      });
      await setSettings({ line_order_add_mode: 'quick_add' });
      await step('B3', 'N', async () => {
        const A = await openPage({ u: uB, tag: 'B3' }); await sleep(400);
        await setCart(A, { [P.bean]: 2 }); await sleep(400);
        const c = await capsule(A, P.bean);
        await shot(A.page, 'b3_quick_add_capsule.png');
        await A.page.click('#pc-993 .prod-footer .qnum').catch(() => {}); await sleep(500);
        const q0 = await cartQ(A); const d0 = await pdm(A);
        await A.page.click('#pc-993 .prod-footer .plus').catch(() => {}); await sleep(700);
        const q1 = await cartQ(A); const d1 = await pdm(A);
        await A.page.click('#pc-993 .prod-footer .minus').catch(() => {}); await sleep(700);
        const q2 = await cartQ(A);
        const a = adds(A);
        ok(c && /qty-capsule/.test(c.cls) && c.text === '−2+' && contiguous(c, true) && c.minusHit && c.numHit && c.plusHit && q0[P.bean] === 2 && !d0.open && q1[P.bean] === 3 && !d1.open && q2[P.bean] === 2 && a.length === 1 && a[0].qty === 1,
          'B3 [BR] quick_add：−、數字、＋整合在同一膠囊（左右圓角、連續）；數字區不加份數、不開詳情；＋加 1（加購事件 1 次）、−減 1；控制項點擊不冒泡', 'N', JSON.stringify({ c, q0, q1, q2, a }));
        await A.context.close();
      });
      await step('B4', 'G', async () => {
        // 快速模式＋登記快速補足（既有邏輯）、不可加購（暫停）只能減少
        const A = await openPage({ u: uA, tag: 'B4' }); await waitMine(A); await sleep(400);
        await A.page.click('#pc-991 .prod-footer .add-btn').catch(() => {}); await sleep(1200);
        const q0 = await cartQ(A);
        await A.page.evaluate(() => { cart[992] = { product: allProducts.find((x) => x.id == 992), qty: 2 }; updateBar(); updateProductCard(992); });
        await sleep(400);
        const cp = await capsule(A, P.feet);
        await A.page.click('#pc-992 .prod-footer .plus', { force: true }).catch(() => {}); await sleep(500);
        const q1 = await cartQ(A);
        await A.page.click('#pc-992 .prod-footer .minus').catch(() => {}); await sleep(500);
        const q2 = await cartQ(A);
        await shot(A.page, 'b4_quick_add_blocked.png');
        ok(q0[P.heart] === 5 && cp && cp.plusDisabled && q1[P.feet] === 2 && q2[P.feet] === 1,
          'B4 [BR] quick_add：已登記商品＋沿用登記快速補足（一次補 5 份）；暫停販售商品＋維持停用、不能增加，−仍可減少', 'G', JSON.stringify({ q0, cp, q1, q2 }));
        await A.context.close();
      });
      await step('B5', 'N', async () => {
        const res = []; let allOk = true;
        for (const mode of ['quick_add', 'detail_first']) {
          if (mode === 'detail_first') await setSettings({ line_order_add_mode: 'detail_first' });
          for (const w of [320, 360, 390, 414]) {
            for (const big of [false, true]) {
              const A = await openPage({ u: uB, viewport: { width: w, height: 760 }, tag: 'B5' }); await sleep(300);
              await setCart(A, { [P.big]: 128, [P.bean]: 7 }); await sleep(300);
              if (big) { await bigText(A); await sleep(300); }
              const c = await capsule(A, P.big); const c2 = await capsule(A, P.bean);
              const good = (x) => !!(x && /qty-capsule/.test(x.cls) && inside(x.box, x.card) && !overlap(x.box, x.price) && inside(x.price, x.card) && inside(x.num, x.box) && inside(x.plus, x.box) && x.num.w >= 20 && x.plus.w >= 24 && x.plusHit && x.numHit);
              const g = good(c) && good(c2) && c.text.includes('128') && contiguous(c, mode === 'quick_add');
              if (!g) allOk = false;
              res.push({ mode, w, big, g, c: g ? undefined : c });
              if (w === 320 || w === 414) await shot(A.page, `b5_${mode}_${w}${big ? '_big' : ''}.png`);
              await A.context.close();
            }
          }
        }
        ok(allOk, 'B5 [BR] 320／360／390／414 寬與較大文字（×1.3，模擬）：$1,280 價格與 128 份多位數膠囊不重疊、不溢出卡片，數字與＋都可點（quick_add、detail_first）', 'N', JSON.stringify(res));
      });
      // 之後維持 detail_first（店家設定）

      // ════════════ C：一起加入 ════════════
      await step('C1', 'N', async () => {
        const A = await openPage({ u: uA, tag: 'C1' }); await waitMine(A); await sleep(400);
        await setCart(A, { [P.heart]: 5 }); await sleep(400);
        const e = await entries(A);
        await A.page.evaluate(() => openMyDemandsSheet()); await sleep(1000);
        await shot(A.page, 'c1_list_no_bundle.png');
        const v = await ui(A.page);
        const r = await snap(uA);
        ok(!e.plain && !e.reg && !e.feet && !e.list && e.rows.join() === '991,992' && !v.bundleBtn && r.req.filter((x) => x.status === 'active').length === 2,
          'C1 [BR][DB] 豬心尚待 5、購物車 5＋鳳爪尚待 7 但暫停販售：未登記商品詳情、豬心詳情、鳳爪詳情、我的補貨登記清單都不顯示「一起加入」；清單仍保留兩筆有效登記', 'N', JSON.stringify({ e, v, req: r.req }));
        await A.context.close();
      });
      await step('C2', 'N', async () => {
        const A = await openPage({ u: uA, tag: 'C2' }); await waitMine(A); await sleep(400);
        await setCart(A, { [P.heart]: 4 }); await sleep(400);
        const l0 = await openList(A);
        await A.page.evaluate(() => { cart[991].qty = 5; }); // 只改資料、不觸發畫面更新（舊按鈕）
        await A.page.click('#dmBundleBtn').catch(() => {}); await sleep(1200);
        const v1 = await ui(A.page);
        await closeAll(A); await sleep(300);
        await A.page.evaluate(() => { cart[991].qty = 4; updateBar(); }); await sleep(300);
        const d0 = await openDetail(A, P.bean);
        await A.page.evaluate(() => { cart[991].qty = 5; });
        await A.page.click('.pdm-overlay.pdm-open .pdm-bundle-btn').catch(() => {}); await sleep(1200);
        const v2 = await ui(A.page); const d1 = await pdm(A);
        await shot(A.page, 'c2_stale_button_detail.png');
        ok(/（1）/.test(l0.bundleBtn) && v1.shown && v1.view === 'list' && !v1.bundleBtn && v1.rows.join() === '991,992' && /（1）/.test(d0.bundle) && v2.view !== 'bundle' && d1.open && !d1.bundle,
          'C2 [BR] 顯示後才失效的舊按鈕（豬心剛放足、鳳爪暫停）：清單與詳情按下時重新檢查，不開出全部不可勾選的畫面，維持原畫面並隱藏入口', 'N', JSON.stringify({ l0: l0.bundleBtn, v1, d0: d0.bundle, v2, d1 }));
        await A.context.close();
      });
      await step('C3', 'G', async () => {
        const A = await openPage({ u: uFull, tag: 'C3' }); await waitMine(A); await sleep(400);
        await setCart(A, { [P.heart]: 3, [P.big]: 2 }); await sleep(400);
        const e0 = await entries(A);
        await A.page.evaluate(() => chgQty(996, -1)); await sleep(600);
        const e1 = await entries(A);
        await A.page.evaluate(() => { for (const k of Object.keys(cart)) delete cart[k]; updateBar(); allProducts.forEach((p) => updateProductCard(p.id)); persistCart(); }); await sleep(600);
        const e2 = await entries(A);
        ok(!e0.plain && !e0.list && /（1）/.test(e1.plain) && /（1）/.test(e1.list) && /（1）/.test(e1.reg) && /（2）/.test(e2.plain) && /（2）/.test(e2.list) && /（1）/.test(e2.reg) && e2.rows.join() === '991,996',
          'C3 [BR] 全部登記已放足 → 隱藏；減少一份後恢復（1）；清空後恢復（2）；詳情排除當前商品（豬心詳情計 1）', 'G', JSON.stringify({ e0, e1, e2 }));
        await A.context.close();
      });
      await step('C4', 'G', async () => {
        const A = await openPage({ u: uFull, tag: 'C4' }); await waitMine(A); await sleep(400);
        await setCart(A, { [P.heart]: 1, [P.big]: 2 }); await sleep(400);
        const l = await openList(A);
        await A.page.click('#dmBundleBtn').catch(() => {}); await sleep(1500);
        const rows = await A.page.evaluate(() => Array.from(document.querySelectorAll('.db-row')).map((r) => ({ pid: Number(r.dataset.pid), dis: r.querySelector('input').disabled, txt: r.innerText.replace(/\s+/g, ' ') })));
        await A.page.click('#dbSubmit').catch(() => {}); await sleep(2000);
        const q = await cartQ(A);
        ok(/（1）/.test(l.bundleBtn) && rows.some((r) => r.pid === P.heart && !r.dis && /本次可加入 2 份/.test(r.txt)) && q[P.heart] === 3 && q[P.big] === 2 && adds(A).filter((x) => x.pid === P.heart).reduce((s, x) => s + x.qty, 0) === 2,
          'C4 [BR] 部分放入（豬心登記 3、購物車 1）：只補差額 2 份；已放足的高價品不重複加入', 'G', JSON.stringify({ l: l.bundleBtn, rows, q }));
        await A.context.close();
      });
      await step('C5', 'N', async () => {
        const A = await openPage({ u: uMix, tag: 'C5' }); await waitMine(A); await sleep(400);
        const e = await entries(A);
        await A.page.evaluate(() => openMyDemandsSheet()); await sleep(900); await A.page.click('#dmBundleBtn').catch(() => {}); await sleep(1500);
        const v = await ui(A.page);
        const why = await A.page.evaluate(() => Array.from(document.querySelectorAll('.db-row')).map((r) => ({ pid: Number(r.dataset.pid), why: ((r.querySelector('.db-why') || {}).textContent || '').trim() })));
        await shot(A.page, 'c5_mix_bundle_sheet.png');
        ok(/（1）/.test(e.plain) && /（1）/.test(e.list) && !e.reg && /（1）/.test(e.feet) && v.view === 'bundle' && v.dbRows.some((r) => r.pid === P.heart && !r.dis) && v.dbRows.filter((r) => r.pid !== P.heart).every((r) => r.dis)
          && why.filter((r) => r.pid !== P.heart).every((r) => /登記保留/.test(r.why)),
          'C5 [BR] 豬心可加入＋鳳爪暫停＋額度滿：入口種類數只計可加入的 1 款；豬心詳情排除自己後不顯示；鳳爪詳情顯示（1）；一起加入畫面只有豬心可勾選，其他保留原因說明', 'N', JSON.stringify({ e, v, why }));
        await A.context.close();
      });
      await step('C6', 'G', async () => {
        const A = await openPage({ u: uSet, tag: 'C6' }); await waitMine(A); await sleep(400);
        const q0 = await A.page.evaluate(() => { const m = _pdMine(991); return m ? _pdQty(m) : null; });
        await setCart(A, { [P.heart]: 3 }); await sleep(400);
        const e3 = await entries(A);
        await setCart(A, { [P.heart]: 2 }); await sleep(400);
        const e2 = await entries(A);
        ok(q0 && q0.settled === 1 && q0.reserved === 1 && q0.toBuy === 3 && !e3.plain && !e3.list && /（1）/.test(e2.plain) && /（1）/.test(e2.list),
          'C6 [BR][DB] 已購買 1、待付款保留 1：尚待購買沿用後端（3），不重複帶入；購物車 3 不顯示、購物車 2 顯示（1）', 'G', JSON.stringify({ q0, e3, e2 }));
        await A.context.close();
      });
      await step('C7', 'G', async () => {
        const A = await openPage({ u: uDate, tag: 'C7' }); await waitMine(A); await sleep(400);
        const before = await A.page.evaluate(() => ({ mode: currentMode, pd: (typeof _cartPolicyDate !== 'undefined') ? _cartPolicyDate : null, cart: localStorage.getItem('line_order_cart_' + LINE_STORE_ID) }));
        const e = await entries(A, P.bean);
        await A.page.evaluate(() => openMyDemandsSheet()); await sleep(900); await A.page.click('#dmBundleBtn').catch(() => {}); await sleep(1500);
        const v = await ui(A.page);
        await shot(A.page, 'c7_multi_date_bundle.png');
        await closeAll(A); await sleep(300);
        const after = await A.page.evaluate(() => ({ mode: currentMode, pd: (typeof _cartPolicyDate !== 'undefined') ? _cartPolicyDate : null, cart: localStorage.getItem('line_order_cart_' + LINE_STORE_ID) }));
        ok(/（2）/.test(e.plain) && /（2）/.test(e.list) && v.view === 'bundle' && v.dbDefer && v.dbDates.length === 2 && JSON.stringify(before) === JSON.stringify(after) && adds(A).length === 0,
          'C7 [BR] 空購物車、未選外帶／外送、兩個不同供應日期：入口仍出現（2）並可進入，由顧客選日期、不強制先選方式；顯示入口的估算不改方式、日期、購物車，不產生加購事件', 'G', JSON.stringify({ e, v, before, after }));
        await A.context.close();
      });
      await step('C8', 'N', async () => {
        const A = await openPage({ u: uCtx, tag: 'C8' }); await waitMine(A); await sleep(400);
        const e0 = await entries(A, P.pre);
        await setCart(A, { [P.bean]: 1 }); await sleep(400);
        const before = await A.page.evaluate(() => ({ mode: currentMode, cart: JSON.stringify(Object.keys(cart)) }));
        const e1 = await entries(A, P.pre);
        const after = await A.page.evaluate(() => ({ mode: currentMode, cart: JSON.stringify(Object.keys(cart)) }));
        ok(/（1）/.test(e0.plain) && /（1）/.test(e0.list) && !e1.plain && !e1.list && JSON.stringify(before) === JSON.stringify(after),
          'C8 [BR] 空購物車：只能預約下個營業日的登記商品入口出現（1）；購物車已有今日商品 → 沿用購物車日期，該商品不可加入 → 入口隱藏，不自動切換方式或日期', 'N', JSON.stringify({ e0, e1, before, after }));
        await A.context.close();
      });
      await step('C9', 'N', async () => {
        // 點擊後最新資料回來才發現全部不可加入（受控回應：本人資料改為已全部訂購中）→ 簡短原因＋返回／繼續選購
        const A = await openPage({ u: uA, tag: 'C9' }); await waitMine(A); await sleep(400);
        const l0 = await openList(A);
        A.st.rewrite = (rq) => MINE(rq) ? (j) => { (j.data || []).forEach((d) => { if (Number(d.product_id) === 991) { d.reserved_qty = d.remaining_qty != null ? d.remaining_qty : 5; d.to_buy_qty = 0; } }); return j; } : null;
        await A.page.click('#dmBundleBtn').catch(() => {}); await sleep(2500);
        const v = await ui(A.page);
        await shot(A.page, 'c9_all_unavailable_after_refresh.png');
        await A.page.click('#dbContinueShop').catch(() => {}); await sleep(600);
        const v2 = await ui(A.page); const q = await cartQ(A);
        A.st.rewrite = null;
        ok(/（1）/.test(l0.bundleBtn) && v.shown && v.view === 'bundle' && v.dbNone && v.dbContinue && v.dbBack && v.dbRows.length === 0 && !v2.shown && JSON.stringify(q) === '{}',
          'C9 [BR] 點擊後最新本人資料顯示已全部不可加入：不顯示整張無法勾選的清單，改為簡短原因與「返回我的補貨登記」「繼續選購」；繼續選購關閉畫面、購物車不變', 'N', JSON.stringify({ l0: l0.bundleBtn, v, v2, q }));
        await A.context.close();
      });
      await step('C10', 'G', async () => {
        const A = await openPage({ u: uA, tag: 'C10' }); await waitMine(A); await sleep(400);
        const before = await snap(uA);
        await openList(A); await openDetail(A, P.bean); await openDetail(A, P.feet); await closeAll(A); await sleep(500);
        const after = await snap(uA);
        ok(JSON.stringify(before) === JSON.stringify(after) && adds(A).length === 0 && A.st.mut.length === 0,
          'C10 [BR][DB] 隱藏或顯示一起加入入口不刪除登記、不扣減需求、不標記完成、不送出任何登記異動', 'G', JSON.stringify({ before, after, mut: A.st.mut }));
        await A.context.close();
      });
      await step('C11', 'N', async () => {
        // 恢復販售 → 入口出現；再暫停 → 入口隱藏。頁面取得最新菜單的既有路徑：重新整理頁面、商品詳情加入前的最新菜單讀取
        //（_c62RefreshMenuForAdd；只更新菜單資料，不加入購物車）
        const A = await openPage({ u: uSync, tag: 'C11' }); await waitMine(A); await sleep(400);
        const menu = async () => { await A.page.evaluate(async () => { try { await _c62RefreshMenuForAdd(993, 4000); } catch (e) {} }); await sleep(800); };
        const e0 = await entries(A, P.bean);
        await setSale(P.feet, 'available'); await menu();
        const e1 = await entries(A, P.bean);
        const d1 = await openDetail(A, P.bean);
        await setSale(P.feet, 'paused'); await menu();
        const d2 = await pdm(A);
        const e2 = await entries(A, P.bean);
        await setSale(P.feet, 'available');
        await A.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(3000); await waitMine(A);
        const e3 = await entries(A, P.bean);
        await setSale(P.feet, 'paused');
        const q = await cartQ(A);
        ok(!e0.plain && !e0.list && /（1）/.test(e1.plain) && /（1）/.test(e1.list) && /（1）/.test(d1.bundle) && d2.open && !d2.bundle && !e2.plain && !e2.list && e2.rows.join() === '992' && /（1）/.test(e3.list) && JSON.stringify(q) === '{}',
          'C11 [BR] 鳳爪暫停 → 隱藏；店家恢復販售、頁面取得最新菜單 → 入口出現（1）；再暫停 → 已開啟的詳情入口即時隱藏、清單入口隱藏，登記保留；重新整理後依最新狀態；購物車不變', 'N', JSON.stringify({ e0, e1, d1: d1.bundle, d2, e2, e3, q }));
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
  const out = { root: H.ROOT, pass: sm.passCount, fail: sm.failCount, shots: SHOT_DIR, results: sm.results.map((r) => ({ ok: r.ok, name: r.name, detail: r.ok ? undefined : String(r.detail || '').slice(0, 3000) })) };
  if (process.env.R560_RESULT_FILE) fs.writeFileSync(process.env.R560_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R560_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
