#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-unified-add-mode-shipping-popup.js
// R54.4／MBV2-HF1-C6.2 UNIFIED_ADD_MODE_SHIPPING_POPUP —— 同一個「商品加購方式」（line_order_add_mode）
// 同時套用 LINE 點餐、冷藏宅配、快閃取餐。
// 同一份腳本、同一組斷言執行「R2 交付（未修改基準）」與「候選版」：受測程式＝本腳本所在程式樹（H.ROOT）。
//
// 標籤：N＝本輪新增行為（基準預期不通過；以實測為準）｜G＝既有行為與保護（兩版都必須通過）｜D＝截圖／量測（不計入）
// 測試層級：真實後端＋每次新建的隔離 SQLite＋真實 Chrome（Playwright）。設定一律經後台正式 API／後台畫面；
//   顧客操作一律點擊真實頁面元素；購物車寫入走頁面正式函式（宅配 changeQty、快閃 popupAdjustCartQty），不替換任何受測函式。
// 替身範圍（列明）：
//   - 伺服器時鐘：pc-test-clock.js（時鐘檔，可在執行中移動，用於快閃截止）
//   - LINE LIFF SDK：c45 FAKE_LIFF_SDK；LINE Messaging：c4-line-mock（真實呼叫必須 0）；外部網路：hf1c3-net-mock＋頁面攔截
//   - 網路延遲：Playwright route 暫停 /api/line-shipping/shop、/api/line-orders/popup-session/… 的回應（請求仍送到真實伺服器）
//   - 「其他入口改數量」：呼叫頁面既有的 _applyRecoveryCart()（宅配登入還原的正式寫入函式）
//   - 「登入還原等待」：直接設定頁面狀態旗標（宅配 _shipRecoveryBusy、快閃 _popupRestoreInFlight），模擬還原進行中；
//     完整 LIFF 還原流程不在本腳本內（見報告「未驗證」）
// 環境變數：UAM_ONLY（只跑符合的案例 id）、UAM_RESULT_FILE、UAM_SHOT_DIR、UAM_SIDE（截圖前綴 base／cand）
'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const zlib = require('zlib');
const H = require('./lib/mbv2-harness');
const C45 = require('./lib/c45-common');
let chromium = null; try { ({ chromium } = require('playwright')); } catch {}

const LIB = path.join(__dirname, 'lib');
const PC_CLOCK = path.join(LIB, 'pc-test-clock.js');
const RealDate = Date;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STORE = 'store_001', STORE2 = 'store_002';
const OUT = process.env.UAM_RESULT_FILE || '';
const SHOT = process.env.UAM_SHOT_DIR || '';
const SIDE = process.env.UAM_SIDE || 'run';
const ONLY = process.env.UAM_ONLY ? new RegExp(process.env.UAM_ONLY) : null;
const CF = path.join(H.tmpDir('uam-clock'), 'clock.json');
const writeClock = (o) => fs.writeFileSync(CF, JSON.stringify(o));
writeClock({ offset_ms: 0 });
if (SHOT) fs.mkdirSync(SHOT, { recursive: true });

const RESULTS = [];
function rec(id, label, ok, name, detail) {
  const d = detail === undefined ? '' : (typeof detail === 'string' ? detail : JSON.stringify(detail));
  RESULTS.push({ id, label, ok: !!ok, name, detail: d.slice(0, 3000) });
  console.log(`  ${ok ? '✅' : '❌'} [${label}] ${id} ${name}${ok ? '' : '\n       ' + d.slice(0, 1400)}`);
}
async function step(id, label, name, fn) {
  if (ONLY && !ONLY.test(id)) return;
  try { const r = await fn(); rec(id, label, r && r.ok, name, r && r.detail); }
  catch (e) { rec(id, label, false, name + '（例外）', String(e && e.stack || e).split('\n').slice(0, 6).join(' | ')); }
}

// ── 測試圖片（純 Node 產生的單色 PNG data URL；存在資料庫，不寫入 public/uploads）──
const CRC = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function png(w, h, rgb) {
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.alloc(1 + w * 3); for (let x = 0; x < w; x++) { row[1 + x * 3] = rgb[0]; row[2 + x * 3] = rgb[1]; row[3 + x * 3] = rgb[2]; }
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const dataUrl = (b) => 'data:image/png;base64,' + b.toString('base64');
const IMG_MAIN1 = dataUrl(png(80, 80, [220, 40, 40])), IMG_SHIP1 = dataUrl(png(80, 80, [30, 90, 220])), IMG_LINE1 = dataUrl(png(80, 80, [30, 170, 80]));
const IMG_MAIN2 = dataUrl(png(80, 80, [230, 170, 20])), IMG_MAIN3 = dataUrl(png(80, 80, [150, 60, 200]));

const P1 = 711, P2 = 712, P3 = 713, P4 = 714;
const LONG = '超長名稱測試商品・冷藏麻油脆豬腰禮盒（家庭分享包）限量手工製作版本';
const PRODUCTS = [[P1, '測試脆豬腰', 0, 'available', { quota: 6, price: 150 }], [P2, '測試鳳爪', 1, 'available', { quota: 50, price: 120 }],
  [P3, '測試豬耳', 2, 'available', { quota: 50, price: 90 }], [P4, LONG, 3, 'available', { quota: 0, price: 300 }]];
const seed = (db) => {
  const set = (s, k, v) => db.run('INSERT OR REPLACE INTO settings (store_id,key,value) VALUES (?,?,?)', [s, k, String(v)]);
  set(STORE, 'shop_name', '測試店｜冷拌麻油腰子');
  set(STORE, 'shipping_enabled', '1'); set(STORE, 'shipping_upsell_enabled', '1'); set(STORE, 'shipping_payment_methods', '["cash"]');
  set(STORE, 'shipping_lead_days', '1'); set(STORE, 'shipping_fee', '0');
  set(STORE, 'popup_pickup_enabled', '1');
  set(STORE, 'line_preorder_days_limit', '14');
  db.run('UPDATE products SET shipping_enabled=1, shipping_share_line_stock=1 WHERE store_id=? AND id IN (?,?,?,?)', [STORE, P1, P2, P3, P4]);
  db.run('UPDATE products SET shipping_upsell=1 WHERE store_id=? AND id=?', [STORE, P3]);
  db.run('UPDATE products SET image=?, line_image_url=?, shipping_name=?, shipping_price=?, shipping_spec=?, shipping_description=?, shipping_image_url=? WHERE store_id=? AND id=?',
    [IMG_MAIN1, IMG_LINE1, '冷藏脆豬腰（宅配）', 220, '300g／盒', '宅配專用說明：冷藏保存 3 天', IMG_SHIP1, STORE, P1]);
  db.run('UPDATE products SET image=?, shipping_image_url=? WHERE store_id=? AND id=?', [IMG_MAIN2, '', STORE, P2]);
  db.run('UPDATE products SET image=? WHERE store_id=? AND id=?', [IMG_MAIN3, STORE, P3]);
  db.run('UPDATE products SET image=?, line_quota_enabled=0 WHERE store_id=? AND id=?', ['', STORE, P4]);
  db.run('UPDATE products SET line_preorder_daily=1000 WHERE store_id=?', [STORE]);
  // 第二店（跨店隔離）：授權、LINE 點餐、快閃開關、自己的商品
  const lic = db.exec("SELECT * FROM licenses WHERE store_id='store_001'");
  if (lic[0] && lic[0].values[0]) {
    const cols = lic[0].columns; const vals = lic[0].values[0].slice();
    const keep = cols.map((c, i) => [c, vals[i]]).filter(([c]) => c !== 'id');
    db.run('DELETE FROM licenses WHERE store_id=?', [STORE2]);
    db.run(`INSERT INTO licenses (${keep.map(([c]) => c).join(',')}) VALUES (${keep.map(() => '?').join(',')})`, keep.map(([c, v]) => (c === 'store_id' ? STORE2 : (c === 'license_key' ? 'LIC-UAM-002' : v))));
  }
  const allDay = {}; ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].forEach((k) => { allDay[k] = { enabled: true, open: '00:00', close: '23:59' }; });
  [['line_ordering_enabled', '1'], ['popup_pickup_enabled', '1'], ['takeout_enabled', '1'], ['takeout_business_hours', JSON.stringify(allDay)], ['shop_name', '第二店'],
    ['shipping_enabled', '1'], ['shipping_payment_methods', '["cash"]']].forEach(([k, v]) => set(STORE2, k, v));
  db.run(`INSERT INTO products (id,store_id,name,category,price,enabled,show_on_line,sale_status,sort_order,line_takeout_enabled,line_delivery_enabled,shipping_enabled)
          VALUES (821,'store_002','第二店商品',' 飯類',99,1,1,'available',1,1,1,1)`);
};
const srvEnv = () => ({ __nodeArgs: ['-r', PC_CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js')], PC_CLOCK_FILE: CF, TZ: 'Asia/Taipei' });

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 統一商品加購方式（LINE 點餐／冷藏宅配／快閃取餐）驗收 ══════════');
  console.log('受測程式：' + H.ROOT);
  const started = new RealDate().toISOString();
  const C = await C45.boot('uam', { products: PRODUCTS, members: 2, seed, env: srvEnv() });
  await C.restart(srvEnv()); C.tok = await H.login(C.s.base, STORE, 'pw001');
  const tok2 = await H.login(C.s.base, STORE2, 'pw002');
  const pub = (m, p, b, s) => C45.pub(C.s.base, m, p, b, s);
  const raw = async (p) => { const r = await fetch(C.s.base + p); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} return { status: r.status, json: j, text: t }; };
  const adm = async (m, p, b) => { C.tok = await H.login(C.s.base, STORE, 'pw001'); return H.api(C.s.base, C.tok, m, p, b); };
  const adm2 = (m, p, b) => H.api(C.s.base, tok2, m, p, b);
  const q = async (sql, params) => { await sleep(200); const db = await H.openDbFile(C.dbf); try { return H.q(db, sql, params); } finally { db.close(); } };
  const setMode = (v) => adm('PUT', '/api/settings', { line_order_add_mode: v });
  const tw = (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 16); // 台北本地 YYYY-MM-DDTHH:mm
  const dayPlus = (n) => new Date(RealDate.now() + 8 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);

  // ── 快閃場次 ──
  const camp = await adm('POST', '/api/popup-pickup/campaigns', { name: 'UAM 快閃', status: 'published' });
  const loc = await adm('POST', '/api/popup-pickup/locations', { name: 'UAM 地點', address: '台北市中正區測試路1號', lat: 25.04, lng: 121.51 });
  const mkSess = async (A, campId, locId, name, o = {}) => {
    const body = { campaign_id: campId, name, status: o.status || 'published', pickup_date: dayPlus(3), pickup_start_time: '17:00', pickup_end_time: '19:00',
      order_open_at: o.open || '2026-01-01T00:00', order_cutoff_at: o.cutoff || (dayPlus(2) + 'T23:00'), location_id: locId, product_scope: 'selected', max_orders: 500,
      products: (o.products || [P1, P2]).map((pid) => ({ product_id: pid, enabled: true, quota_qty: 100 })) };
    const s = await A('POST', '/api/popup-pickup/sessions', body);
    if (!s.json || !s.json.success) throw new Error('popup session ' + JSON.stringify(s.json).slice(0, 400));
    return s.json.data;
  };
  const sales = async (A, sid, items) => { const r = await A('PUT', `/api/popup-pickup/sessions/${sid}/sales`, { items }); if (!r.json || !r.json.success) throw new Error('sales ' + JSON.stringify(r.json).slice(0, 300)); return r; };
  const cutoffA = RealDate.now() + 6 * 3600e3;
  const SA = await mkSess(adm, camp.json.data.id, loc.json.data.id, 'UAM 場次A', { cutoff: tw(cutoffA) });
  const SB = await mkSess(adm, camp.json.data.id, loc.json.data.id, 'UAM 場次B');
  const SSCH = await mkSess(adm, camp.json.data.id, loc.json.data.id, 'UAM 尚未開放', { open: tw(RealDate.now() + 30 * 3600e3), cutoff: dayPlus(2) + 'T23:30' });
  const SCAN = await mkSess(adm, camp.json.data.id, loc.json.data.id, 'UAM 取消場次');
  { const cur = await adm('GET', `/api/popup-pickup/sessions/${SCAN.id}`); const rev = cur.json && cur.json.data && (cur.json.data.revision || (cur.json.data.session && cur.json.data.session.revision));
    const r = await adm('PATCH', `/api/popup-pickup/sessions/${SCAN.id}`, { expected_revision: rev, status: 'cancelled' });
    if (!r.json || !r.json.success) console.log('  （取消場次設定回應）', JSON.stringify(r.json).slice(0, 300)); }
  await sales(adm, SA.id, [{ product_id: P1, sale_enabled: true, stock_mode: 'limited', stock_total: 5, per_order_limit: 3 }, { product_id: P2, sale_enabled: true, stock_mode: 'unlimited', per_order_limit: 0 }]);
  await sales(adm, SB.id, [{ product_id: P1, sale_enabled: true, stock_mode: 'limited', stock_total: 9, per_order_limit: 0 }, { product_id: P2, sale_enabled: true, stock_mode: 'unlimited', per_order_limit: 0 }]);
  // 第二店場次
  const camp2 = await adm2('POST', '/api/popup-pickup/campaigns', { name: '第二店快閃', status: 'published' });
  const loc2 = await adm2('POST', '/api/popup-pickup/locations', { name: '第二店地點', address: '台北市大安區測試路2號', lat: 25.03, lng: 121.54 });
  const S2 = await mkSess(adm2, camp2.json.data.id, loc2.json.data.id, '第二店場次', { products: [821] });
  const codes = { SA: SA.public_code, SB: SB.public_code, SSCH: SSCH.public_code, SCAN: SCAN.public_code, S2: S2.public_code };
  console.log('  場次代碼', JSON.stringify(codes));

  const modeOf = async () => {
    const a = await pub('GET', '/api/line-shop'); const b = await pub('GET', '/api/line-shipping/shop'); const c = await raw(`/api/line-orders/popup-session/${codes.SA}`);
    return { line: a.json && a.json.data && a.json.data.line_order_add_mode, ship: b.json && b.json.data ? (b.json.data.line_order_add_mode === undefined ? '(無欄位)' : b.json.data.line_order_add_mode) : null,
      popup: c.json && c.json.data ? (c.json.data.line_order_add_mode === undefined ? '(無欄位)' : c.json.data.line_order_add_mode) : null };
  };
  const dbMode = async (s = STORE) => { const r = await q("SELECT value FROM settings WHERE store_id=? AND key='line_order_add_mode'", [s]); return r.length ? r[0].value : '(未設定)'; };
  const allQuick = (m) => m.line === 'quick_add' && m.ship === 'quick_add' && m.popup === 'quick_add';
  const allDetail = (m) => m.line === 'detail_first' && m.ship === 'detail_first' && m.popup === 'detail_first';

  if (!chromium) { rec('BR0', 'G', false, '瀏覽器工具不可用', ''); }
  else {
    const browser = await chromium.launch(C45.launchOpts());
    const errs = [];
    const shot = async (page, name, opts = {}) => { if (!SHOT) return; try { await sleep(450); await page.screenshot({ path: path.join(SHOT, `${SIDE}_${name}.png`), fullPage: !!opts.full, clip: opts.clip }); } catch (e) {} };
    // 顧客頁：攔截外部網路；收集 API 請求、分析事件；可暫停指定回應
    async function openCustomer(url, opts = {}) {
      const context = opts.context || await browser.newContext({ viewport: { width: opts.width || 390, height: opts.height || 844 }, isMobile: true, hasTouch: true });
      if (!opts.context) await context.addInitScript(() => { window.__C45_LIFF = {}; window.__C54_POLL_MS = 600000; });
      const page = await context.newPage();
      const st = { reqs: [], events: [], hold: null, held: [] };
      await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
      await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
      // 指定回應暫停（請求照常送到真實伺服器；回應等待 release）
      await page.route(/\/api\/(line-shipping\/shop|line-orders\/popup-session\/)/, async (route) => {
        const h = st.hold; const u = route.request().url();
        if (!h || !h.re.test(u)) return route.continue().catch(() => {});
        let resp; try { resp = await route.fetch(); } catch (e) { return route.abort().catch(() => {}); }
        const item = { u, resp, done: false }; st.held.push(item);
        await new Promise((r) => { item.release = r; });
        return route.fulfill({ response: resp }).catch(() => {});
      });
      page.on('pageerror', (e) => errs.push((opts.tag || 'page') + ':' + e.message));
      page.on('dialog', (d) => d.accept());
      page.on('request', (r) => {
        const u = r.url(); if (!u.startsWith(C.s.base)) return;
        const p = u.replace(C.s.base, '').split('?')[0]; st.reqs.push({ t: RealDate.now(), u: p, m: r.method() });
        if (p === '/api/analytics/events' && r.method() === 'POST') { try { const b = JSON.parse(r.postData() || '{}'); st.events.push({ e: b.event_name, pid: b.product_id, qty: b.quantity, mode: b.order_mode }); } catch {} }
      });
      await page.goto(C.s.base + url, { waitUntil: 'domcontentloaded' });
      return { context, page, st };
    }
    const releaseAll = (P) => { P.st.held.forEach((h) => { if (!h.done) { h.done = true; h.release(); } }); P.st.hold = null; };
    const closeP = async (P) => { try { releaseAll(P); await P.context.close(); } catch {} };
    const reqCount = (P, re, since = 0) => P.st.reqs.filter((r) => r.t >= since && re.test(r.u)).length;
    const pdm = (page) => page.evaluate(() => {
      const ov = document.querySelector('.pdm-overlay'); const open = !!(ov && ov.classList.contains('pdm-open'));
      if (!open) return { open: false };
      const g = (s) => { const e = document.querySelector(s); return e ? (e.textContent || '').trim() : null; };
      const img = document.querySelector('.pdm-imgbox img');
      const btn = document.querySelector('.pdm-add-btn');
      const plus = document.querySelector('.pdm-plus'); const minus = document.querySelector('.pdm-minus');
      const vis = (s) => { const e = document.querySelector(s); return !!(e && !e.hidden && (e.textContent || '').trim()); };
      return { open, name: g('.pdm-name'), price: g('.pdm-price'), desc: g('.pdm-desc'), spec: g('.pdm-spec'), img: img ? img.getAttribute('src') : '', ph: !!document.querySelector('.pdm-ph'),
        qty: g('.pdm-qty-num'), btn: btn ? (btn.textContent || '').trim() : null, btnDisabled: btn ? btn.disabled : null, badge: g('.pdm-badge-block'),
        plusDisabled: plus ? plus.disabled : null, minusDisabled: minus ? minus.disabled : null, reason: vis('.pdm-qty-reason') ? g('.pdm-qty-reason') : '',
        addMsg: vis('.pdm-add-msg') ? g('.pdm-add-msg') : '', editMsg: vis('.pdm-edit-msg') ? g('.pdm-edit-msg') : '', editHint: g('.pdm-edit-hint') };
    });
    // 「＋」停用時不再點擊（數量已達詳情上限）；回傳實際點擊次數
    const pdmPlus = async (page, n) => { let k = 0; for (let i = 0; i < n; i++) { const dis = await page.evaluate(() => { const b = document.querySelector('.pdm-plus'); return !b || b.disabled; }); if (dis) break; await page.click('.pdm-plus'); k++; await sleep(60); } return k; };
    const pdmMinus = async (page, n) => { for (let i = 0; i < n; i++) { await page.click('.pdm-minus'); await sleep(60); } };
    const pdmClose = async (page) => { await page.click('.pdm-close').catch(() => {}); await sleep(250); };
    const waitClosed = async (page, ms = 3000) => { const t0 = RealDate.now(); while (RealDate.now() - t0 < ms) { if (!(await pdm(page)).open) return true; await sleep(100); } return false; };
    const until = async (fn, ms = 4000) => { const t0 = RealDate.now(); while (RealDate.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(100); } return null; };

    // ═════ 後台（A）═════
    let ADM = null;
    async function openAdmin() {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      await ctx.addInitScript(([t]) => { if (!sessionStorage.getItem('__uamadm')) { localStorage.setItem('pos_store_token', t); localStorage.setItem('pos_store_info', JSON.stringify({ store_id: 'store_001', store_name: '測試' })); sessionStorage.setItem('__uamadm', '1'); } }, [C.tok]);
      const page = await ctx.newPage(); const A = { page, ctx, reqs: [] };
      page.on('pageerror', (e) => errs.push('admin:' + e.message)); page.on('dialog', (d) => d.accept());
      page.on('request', (r) => { const u = r.url(); if (u.includes('/api/')) A.reqs.push({ t: RealDate.now(), m: r.method(), u: u.replace(C.s.base, '').split('?')[0] }); });
      await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
      await page.goto(C.s.base + '/'); await page.waitForFunction(() => typeof window.showPage === 'function', null, { timeout: 20000 });
      await page.evaluate(() => { showPage('settings'); }); await sleep(800);
      await page.evaluate(() => { try { switchSettingsTab('line_entry'); } catch (e) {} });
      await until(() => page.$('#lineOrderAddModeBox input[value="detail_first"]'), 8000);
      return A;
    }
    const admBox = () => ADM.page.evaluate(() => { const b = document.getElementById('lineOrderAddModeBox'); if (!b) return null;
      const radios = [...b.querySelectorAll('input[name="lineOrderAddMode"]')].map((r) => ({ v: r.value, c: r.checked }));
      const cards = [...b.querySelectorAll('.loam-card')].map((c) => (c.textContent || '').replace(/\s+/g, ' ').trim());
      return { hint: ((b.querySelector('.settings-hint') || {}).textContent || '').trim(), radios, cards, saveBtns: b.querySelectorAll('button#loamSaveBtn').length,
        allBtns: [...b.querySelectorAll('button')].map((x) => x.textContent.trim()), label: ((document.getElementById('loamCurrentLabel') || {}).textContent || '').trim(), result: ((document.getElementById('loamResult') || {}).textContent || '').trim() }; });
    const admSave = async (v) => { await ADM.page.check(`#lineOrderAddModeBox input[value="${v}"]`); const t0 = RealDate.now(); await ADM.page.click('#loamSaveBtn'); await until(async () => /已儲存/.test((await admBox()).result), 5000); return ADM.reqs.filter((r) => r.t >= t0 && r.m === 'PUT' && r.u === '/api/settings').length; };

    await step('A3', 'N', '未設定（升級前店家）：三通路都回傳相容預設 quick_add；讀取不會把預設值寫回資料庫', async () => {
      const before = await dbMode(); const m = await modeOf(); const after = await dbMode();
      return { ok: before === '(未設定)' && after === '(未設定)' && allQuick(m), detail: { before, after, m } };
    });
    ADM = await openAdmin();
    await step('A1', 'N', '後台維持同一組畫面：兩個選項＋一顆「儲存加購方式」；說明文字改為適用三通路；快速點餐共同說明；補貨登記補足標明只屬一般 LINE 點餐', async () => {
      const b = await admBox();
      const hintOk = b && b.hint === '與上方「LINE 點餐頁模式」分開設定，適用於 LINE 點餐、冷藏宅配及快閃取餐；儲存後三個通路套用同一加購方式，不會改變點餐網址或 QR Code。';
      const quick = b && b.cards.find((c) => /快速點餐/.test(c) && !/先看商品/.test(c)) || '';
      const detail = b && b.cards.find((c) => /先看商品再加購（建議）/.test(c)) || '';
      await shot(ADM.page, 'A1_admin_add_mode', { clip: await ADM.page.evaluate(() => { const r = document.getElementById('lineOrderAddModeBox').getBoundingClientRect(); return { x: Math.max(0, r.x - 8), y: Math.max(0, r.y + window.scrollY - 8), width: Math.min(1260, r.width + 16), height: r.height + 16 }; }).catch(() => undefined) });
      return { ok: !!b && b.radios.length === 2 && b.radios.map((r) => r.v).join() === 'quick_add,detail_first' && b.saveBtns === 1 && b.allBtns.length === 1 && hintOk
        && /點商品卡「＋」直接加入購物車/.test(quick) && /僅一般 LINE 點餐/.test(quick) && /補貨登記/.test(quick) && !!detail, detail: b };
    });
    await step('A2', 'N', '後台儲存一次 detail_first（1 次 PUT）→ 資料庫 1 個值；LINE 點餐、冷藏宅配、快閃三個公開回應都是 detail_first；再存 quick_add（1 次 PUT）→ 三通路都是 quick_add', async () => {
      const n1 = await admSave('detail_first'); const d1 = await dbMode(); const m1 = await modeOf(); const lbl1 = (await admBox()).label;
      const n2 = await admSave('quick_add'); const d2 = await dbMode(); const m2 = await modeOf(); const lbl2 = (await admBox()).label;
      const rows = await q("SELECT key FROM settings WHERE store_id=? AND key LIKE '%add_mode%'", [STORE]);
      return { ok: n1 === 1 && n2 === 1 && d1 === 'detail_first' && allDetail(m1) && d2 === 'quick_add' && allQuick(m2) && rows.length === 1 && /先看商品再加購/.test(lbl1) && /快速點餐/.test(lbl2),
        detail: { n1, n2, d1, d2, m1, m2, rows, lbl1, lbl2 } };
    });
    await step('A4', 'G', '非法值（fast、陣列）→ 400，資料庫值不變', async () => {
      const b0 = await dbMode(); const r1 = await adm('PUT', '/api/settings', { line_order_add_mode: 'fast' }); const r2 = await adm('PUT', '/api/settings', { line_order_add_mode: ['detail_first'] }); const b1 = await dbMode();
      return { ok: r1.status === 400 && r2.status === 400 && b0 === b1, detail: { s: [r1.status, r2.status], b0, b1 } };
    });
    await step('A5', 'N', '其他店家不受影響：第二店存 detail_first、本店 quick_add；本店三通路仍 quick_add，第二店的宅配／快閃回應是 detail_first', async () => {
      await adm2('PUT', '/api/settings', { line_order_add_mode: 'detail_first' });
      const m = await modeOf(); const ship2 = await pub('GET', '/api/line-shipping/shop', null, STORE2); const pop2 = await raw(`/api/line-orders/popup-session/${codes.S2}`);
      return { ok: allQuick(m) && ship2.json && ship2.json.data && ship2.json.data.line_order_add_mode === 'detail_first' && pop2.json && pop2.json.data && pop2.json.data.line_order_add_mode === 'detail_first' && (await dbMode(STORE2)) === 'detail_first',
        detail: { m, ship2: ship2.json && ship2.json.data && ship2.json.data.line_order_add_mode, pop2: pop2.json && pop2.json.data && pop2.json.data.line_order_add_mode } };
    });
    await step('A6', 'N', '快閃店別由場次 public_code 反查：第二店場次即使網址帶 store_id=store_001 也讀第二店設定；本店場次帶 store_id=store_002 仍讀本店設定', async () => {
      const a = await raw(`/api/line-orders/popup-session/${codes.S2}?store_id=${STORE}`); const b = await raw(`/api/line-orders/popup-session/${codes.SA}?store_id=${STORE2}`);
      return { ok: a.json && a.json.data && a.json.data.line_order_add_mode === 'detail_first' && b.json && b.json.data && b.json.data.line_order_add_mode === 'quick_add',
        detail: { a: a.json && a.json.data && a.json.data.line_order_add_mode, b: b.json && b.json.data && b.json.data.line_order_add_mode } };
    });
    await step('A7', 'G', '衝突網址 /popup-order?session=…&store_id=…：失敗關閉（顯示連結不正確），不讀任何場次', async () => {
      const P = await openCustomer(`/popup-order?session=${codes.SA}&store_id=${STORE2}`, { tag: 'A7' });
      try { await sleep(1500); const t = await P.page.evaluate(() => (document.getElementById('popupRoot') || {}).innerText || '');
        return { ok: /連結不正確或已失效/.test(t) && reqCount(P, /popup-session\//) === 0, detail: { t: t.slice(0, 120), n: reqCount(P, /popup-session\//) } }; } finally { await closeP(P); }
    });
    await step('A8', 'N', '公開回應只多一個正規化欄位：宅配 data.line_order_add_mode 在頂層（settings 物件內沒有）、快閃場次 data 有；兩者都不含店家密碼、LINE 憑證等後台設定', async () => {
      const s = await pub('GET', '/api/line-shipping/shop'); const p = await raw(`/api/line-orders/popup-session/${codes.SA}`);
      const txt = s.text + p.text;
      return { ok: s.json.data.line_order_add_mode === 'quick_add' && !('line_order_add_mode' in s.json.data.settings) && p.json.data.line_order_add_mode === 'quick_add'
        && !/pos_password|line_channel_secret|line_channel_token|SECRET-AAA|test-only-channel-token/.test(txt), detail: { ship: s.json.data.line_order_add_mode, pop: p.json.data.line_order_add_mode } };
    });
    await step('A9', 'G', '後台讀取失敗：不顯示可儲存的選項、不送出 PUT（不把相容預設存回）', async () => {
      await ADM.page.route('**/api/settings', (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"success":false}' }) : route.continue()));
      const t0 = RealDate.now();
      await ADM.page.evaluate(() => renderLineOrderAddModeBox()); await sleep(600);
      const st = await ADM.page.evaluate(() => ({ err: !!document.getElementById('loamLoadError'), radios: document.querySelectorAll('input[name="lineOrderAddMode"]').length }));
      await ADM.page.unroute('**/api/settings');
      const puts = ADM.reqs.filter((r) => r.t >= t0 && r.m === 'PUT').length; const d = await dbMode();
      await ADM.page.evaluate(() => renderLineOrderAddModeBox()); await sleep(600);
      return { ok: st.err && st.radios === 0 && puts === 0 && d === 'quick_add', detail: { st, puts, d } };
    });

    // ═════ 一般 LINE 點餐（L）═════
    const lineCart = (P) => P.page.evaluate((id) => (typeof cart !== 'undefined' && cart[id]) ? cart[id].qty : 0, P1);
    async function openLine(tag) { const P = await openCustomer(`/line-order.html?store_id=${STORE}`, { tag }); await P.page.waitForFunction(() => typeof allProducts !== 'undefined' && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }); await sleep(1000); return P; }
    const lineFooter = (P) => P.page.evaluate((id) => { const c = document.getElementById('pc-' + id);
      const host = c || document; const minus = host.querySelector('.qty-ctrl .minus'); return { minus: !!minus, plus: !!host.querySelector(`#ab-${id}, .plus`) }; }, P1);
    await step('L1', 'G', '一般 LINE 點餐 quick_add：商品卡「＋」直接加 1（不開詳情）', async () => {
      await setMode('quick_add'); const P = await openLine('L1');
      try { await P.page.click(`#ab-${P1}`); await sleep(500); const d = await pdm(P.page); const n = await lineCart(P); await shot(P.page, 'line_quick_add', { clip: { x: 0, y: 0, width: 390, height: 844 } });
        return { ok: !d.open && n === 1, detail: { open: d.open, n } }; } finally { await closeP(P); }
    });
    await step('L2', 'G', '一般 LINE 點餐 detail_first：商品卡「＋」只開詳情，不先加一份', async () => {
      await setMode('detail_first'); const P = await openLine('L2');
      try { await P.page.click(`#ab-${P1}`); await sleep(500); const d = await pdm(P.page); const n = await lineCart(P); await shot(P.page, 'line_detail_first_open');
        return { ok: d.open && n === 0, detail: { d, n } }; } finally { await closeP(P); await setMode('quick_add'); }
    });
    await step('L3', 'N', '一般 LINE 點餐頁開著時改設定：回到前景（既有刷新入口）後商品卡跟著切換 quick_add ↔ detail_first，購物車內容不變', async () => {
      await setMode('quick_add'); const P = await openLine('L3');
      try {
        await P.page.click(`#ab-${P1}`); await sleep(400); const f0 = await lineFooter(P); const n0 = await lineCart(P);
        await setMode('detail_first');
        await P.page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); document.dispatchEvent(new Event('visibilitychange')); }); await sleep(1500);
        const f1 = await lineFooter(P); const n1 = await lineCart(P);
        await P.page.click(`#ab-${P1}`); await sleep(400); const d1 = await pdm(P.page); const n1b = await lineCart(P); await pdmClose(P.page);
        await setMode('quick_add');
        await P.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await sleep(1500);
        const f2 = await lineFooter(P); const n2 = await lineCart(P);
        return { ok: f0.minus && !f1.minus && d1.open && n0 === 1 && n1 === 1 && n1b === 1 && f2.minus && n2 === 1, detail: { f0, f1, f2, n0, n1, n1b, n2, d1open: d1.open } };
      } finally { await closeP(P); }
    });

    // ═════ 冷藏宅配（S）═════
    const SHIP_KEY = 'line_shipping_cart_' + STORE;
    async function openShip(tag, opts = {}) {
      const P = await openCustomer(`/line-shipping.html?store_id=${STORE}`, { tag, ...opts });
      await P.page.waitForFunction(() => typeof SHOP_DATA !== 'undefined' && SHOP_DATA && document.querySelectorAll('#prodGrid .prod-card').length > 0 && document.getElementById('content').style.display === 'block', null, { timeout: 20000 });
      await sleep(600); return P;
    }
    const shipCart = (P) => P.page.evaluate(() => { const o = {}; Object.keys(cart).forEach((k) => { o[k] = cart[k].qty; }); let s = null; try { s = JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => /shipping_cart|ship_cart/i.test(k)) || '') || 'null'); } catch (e) {} return { mem: o, stored: s && s.cart ? s.cart : null, key: Object.keys(localStorage).filter((k) => /ship/i.test(k)) }; });
    const shipQty = async (P, id) => (await shipCart(P)).mem[id] || 0;
    const storedQty = async (P, id) => { const c = await shipCart(P); return c.stored ? Number(c.stored[id] || 0) : 0; };
    const shipCard = (P, id, grid = 'prodGrid') => P.page.evaluate(([id, g]) => { const c = document.querySelector(`#${g} .prod-card[data-pid="${id}"]`); if (!c) return null;
      const foot = c.querySelector('.prod-footer'); return { html: foot ? foot.innerHTML : '', qtyBtns: foot ? foot.querySelectorAll('.qty-btn').length : 0, plus: !!(foot && foot.querySelector('button')), num: foot && foot.querySelector('.qnum') ? foot.querySelector('.qnum').textContent.trim() : null }; }, [id, grid]);
    const clickShipPlus = (P, id, grid = 'prodGrid') => P.page.click(`#${grid} .prod-card[data-pid="${id}"] .prod-footer button:last-of-type`);
    const evs = (P, e, since = 0) => P.st.events.filter((x) => x.e === e);
    const setShipQuota = async (pid, daily, sold) => { const db = null; await adm('PATCH', `/api/products/${pid}/line-settings`, { line_quota_enabled: 1, line_quota_daily: daily }).catch(() => {}); };

    await step('S1', 'G', '冷藏宅配 quick_add：主商品「＋」直接加 1、加購區「＋」直接加 1；點商品卡開啟既有詳情（「加入購物車」）', async () => {
      await setMode('quick_add'); const P = await openShip('S1');
      try {
        await clickShipPlus(P, P2); await sleep(300); await clickShipPlus(P, P3, 'upsellGrid'); await sleep(300);
        const a = await shipQty(P, P2), b = await shipQty(P, P3), sa = await storedQty(P, P2);
        await P.page.click(`#prodGrid .prod-card[data-pid="${P1}"] .prod-name`); await sleep(400); const d = await pdm(P.page);
        await shot(P.page, 'ship_quick_add', { clip: { x: 0, y: 0, width: 390, height: 844 } }); await pdmClose(P.page);
        return { ok: a === 1 && b === 1 && sa === 1 && d.open && d.btn === '加入購物車' && evs(P, 'add_to_cart').length === 2, detail: { a, b, sa, d: { open: d.open, btn: d.btn }, ev: evs(P, 'add_to_cart') } };
      } finally { await closeP(P); }
    });
    // 以下宅配案例使用 detail_first
    await step('S2', 'N', '冷藏宅配 detail_first：主商品「＋」、圖片、名稱都只開詳情；購物車、localStorage、add_to_cart 都不變；每次開啟記錄 1 次 view_item', async () => {
      await setMode('detail_first'); const P = await openShip('S2');
      try {
        const out = [];
        for (const sel of ['.prod-footer button', '.prod-img', '.prod-name']) {
          await P.page.click(`#prodGrid .prod-card[data-pid="${P2}"] ${sel}`); await sleep(400); const d = await pdm(P.page);
          out.push({ sel, open: d.open, btn: d.btn, qty: await shipQty(P, P2), stored: await storedQty(P, P2) }); await pdmClose(P.page);
        }
        const c = await shipCard(P, P2);
        return { ok: out.every((o) => o.open && o.qty === 0 && o.stored === 0 && o.btn === '加入購物車 1 份') && evs(P, 'add_to_cart').length === 0 && evs(P, 'view_item').length === 3 && c.qtyBtns === 0,
          detail: { out, ev: P.st.events.map((x) => x.e), card: c } };
      } finally { await closeP(P); }
    });
    await step('S3', 'N', '冷藏宅配 detail_first：加購區「＋」也只開詳情、不加份數', async () => {
      await setMode('detail_first');
      const P = await openShip('S3');
      try { await clickShipPlus(P, P3, 'upsellGrid'); await sleep(400); const d = await pdm(P.page); const n = await shipQty(P, P3);
        await shot(P.page, 'ship_detail_first_upsell_detail'); await pdmClose(P.page);
        return { ok: d.open && n === 0 && evs(P, 'add_to_cart').length === 0, detail: { d, n } }; } finally { await closeP(P); }
    });
    await step('S4', 'N', '宅配詳情使用宅配實際資料：P1 宅配名稱／售價 220／規格／宅配描述／宅配專用圖（非 LINE 圖、非主圖）；P2 未設宅配圖 → 沿用商品管理主圖', async () => {
      await setMode('detail_first');
      const P = await openShip('S4');
      try {
        await clickShipPlus(P, P1); await sleep(400); const a = await pdm(P.page);
        await shot(P.page, 'ship_detail_first_detail_open'); await pdmClose(P.page);
        await clickShipPlus(P, P2); await sleep(400); const b = await pdm(P.page); await pdmClose(P.page);
        return { ok: a.open && a.name === '冷藏脆豬腰（宅配）' && a.price === '$220' && /300g／盒/.test(a.spec || '') && /宅配專用說明/.test(a.desc || '') && a.img === IMG_SHIP1 && b.img === IMG_MAIN2,
          detail: { a: { ...a, img: (a.img || '').slice(0, 40) }, b: { name: b.name, img: (b.img || '').slice(0, 40) }, ship: IMG_SHIP1.slice(0, 40) } };
      } finally { await closeP(P); }
    });
    await step('S5', 'N', '宅配選 3 份：按鈕「加入購物車 3 份」→ 購物車 3、localStorage 3、add_to_cart 1 筆（數量 3）；加入前重讀 /api/line-shipping/shop 1 次', async () => {
      await setMode('detail_first');
      const P = await openShip('S5');
      try {
        await clickShipPlus(P, P2); await sleep(300); await pdmPlus(P.page, 2); const d = await pdm(P.page);
        const t0 = RealDate.now(); await P.page.click('.pdm-add-btn'); await waitClosed(P.page);
        const n = await shipQty(P, P2), s = await storedQty(P, P2), ev = evs(P, 'add_to_cart'), shop = reqCount(P, /^\/api\/line-shipping\/shop$/, t0); const card = await shipCard(P, P2);
        return { ok: d.btn === '加入購物車 3 份' && n === 3 && s === 3 && ev.length === 1 && ev[0].qty === 3 && ev[0].mode === 'shipping' && shop === 1 && card.num === '3',
          detail: { btn: d.btn, n, s, ev, shop, card } };
      } finally { await closeP(P); }
    });
    await step('S6', 'N', '宅配「購物車原有 2 份，再選 3 份」：詳情以購物車總份數 2 開啟，按 ＋ 3 次 →「更新購物車為 5 份」→ 購物車 5；送出訂單的商品數量＝5（資料庫訂單）', async () => {
      await setMode('detail_first');
      const P = await openShip('S6');
      try {
        await clickShipPlus(P, P2); await sleep(300); await pdmPlus(P.page, 1); await P.page.click('.pdm-add-btn'); await waitClosed(P.page);
        const c2 = await shipQty(P, P2);
        await clickShipPlus(P, P2); await sleep(400); const d0 = await pdm(P.page); await pdmPlus(P.page, 3); const d1 = await pdm(P.page);
        await P.page.click('.pdm-add-btn'); await waitClosed(P.page); const c5 = await shipQty(P, P2); const s5 = await storedQty(P, P2);
        const ev = evs(P, 'add_to_cart').map((x) => x.qty);
        // 送單（真實頁面：購物車 → 前往結帳 → 填寫 → 送出）
        let posted = null; P.page.on('request', (r) => { if (r.method() === 'POST' && /\/api\/line-shipping(\?|$)/.test(r.url())) { try { posted = JSON.parse(r.postData()); } catch {} } });
        await P.page.click('#cartBar'); await sleep(500); await P.page.click('#goCheckoutBtn'); await sleep(500);
        await P.page.fill('#rName', '宅配測試'); await P.page.fill('#rPhone', '0912345678'); await P.page.fill('#rCity', '台北市'); await P.page.fill('#rDistrict', '中正區'); await P.page.fill('#rAddress', '測試路 1 號');
        await P.page.click('#submitBtn'); await sleep(2500);
        const rows = await q("SELECT items, fulfillment_type FROM orders WHERE store_id=? ORDER BY rowid DESC LIMIT 1", [STORE]).catch(() => []);
        let dbQty = null; try { const it = JSON.parse(rows[0].items); dbQty = (it.find((x) => Number(x.product_id) === P2) || {}).qty; } catch {}
        const pq = posted && posted.items ? (posted.items.find((x) => Number(x.product_id) === P2) || {}).qty : null;
        return { ok: c2 === 2 && d0.qty === '2' && /購物車目前有 2 份/.test(d0.editHint || '') && d1.btn === '更新購物車為 5 份' && c5 === 5 && s5 === 5 && ev.join() === '2,3' && pq === 5 && Number(dbQty) === 5,
          detail: { c2, d0: { qty: d0.qty, hint: d0.editHint, btn: d0.btn }, d1btn: d1.btn, c5, s5, ev, pq, dbQty, ft: rows[0] && rows[0].fulfillment_type } };
      } finally { await closeP(P); }
    });
    await step('S7', 'N', '宅配取消／關閉：×、背景、Esc 關閉詳情都不改購物車；調整模式減到 0（移除商品）才會移除', async () => {
      await setMode('detail_first');
      const P = await openShip('S7');
      try {
        const out = [];
        for (const how of ['x', 'bg', 'esc']) {
          await clickShipPlus(P, P2); await sleep(300); await pdmPlus(P.page, 2);
          if (how === 'x') await P.page.click('.pdm-close'); else if (how === 'bg') await P.page.mouse.click(195, 20); else await P.page.keyboard.press('Escape');
          await sleep(300); out.push({ how, closed: !(await pdm(P.page)).open, n: await shipQty(P, P2) });
        }
        // 先加 2，再以調整模式移除
        await clickShipPlus(P, P2); await pdmPlus(P.page, 1); await P.page.click('.pdm-add-btn'); await waitClosed(P.page);
        await clickShipPlus(P, P2); await sleep(300); await pdmMinus(P.page, 2); const d = await pdm(P.page); await P.page.click('.pdm-add-btn'); await waitClosed(P.page);
        const n = await shipQty(P, P2);
        return { ok: out.every((o) => o.closed && o.n === 0) && d.btn === '移除商品' && n === 0 && evs(P, 'remove_from_cart').length === 1, detail: { out, btn: d.btn, n, ev: P.st.events.map((x) => x.e + ':' + x.qty) } };
      } finally { await closeP(P); }
    });
    await step('S8', 'N', '宅配連點「加入購物車 2 份」（雙擊＋快速三連點）只加入一次：購物車 2、add_to_cart 1 筆', async () => {
      await setMode('detail_first');
      const P = await openShip('S8');
      try { await clickShipPlus(P, P2); await sleep(300); await pdmPlus(P.page, 1);
        await P.page.dblclick('.pdm-add-btn').catch(() => {}); await P.page.click('.pdm-add-btn', { timeout: 300 }).catch(() => {}); await waitClosed(P.page); await sleep(400);
        const n = await shipQty(P, P2); const ev = evs(P, 'add_to_cart');
        return { ok: n === 2 && ev.length === 1 && ev[0].qty === 2, detail: { n, ev } }; } finally { await closeP(P); }
    });
    await step('S9', 'N', '宅配額度下降：剩 6 份時選 4 份 → 其他 LINE 訂單用掉 3 份 → 按加入：不加入、不截短，顯示「最多只能再加入 3 份」、數量仍 4；減到 3 再加入成功', async () => {
      await setMode('detail_first');
      const P = await openShip('S9');
      try {
        await clickShipPlus(P, P1); await sleep(300); await pdmPlus(P.page, 3); const d0 = await pdm(P.page);
        const o = await pub('POST', '/api/line-orders', { customer_name: '額度測試', customer_phone: '0912000111', order_type: 'takeout', pickup_date: '', pickup_time: '', payment_method: 'cash', items: [{ product_id: P1, qty: 3 }] });
        const fresh = await pub('GET', '/api/line-shipping/shop'); const fq = (fresh.json.data.products.find((x) => x.id === P1) || {}).quota_remaining;
        await P.page.click('.pdm-add-btn'); await sleep(1200); const d1 = await pdm(P.page); const n1 = await shipQty(P, P1);
        await pdmMinus(P.page, 1); await P.page.click('.pdm-add-btn'); await waitClosed(P.page); const n2 = await shipQty(P, P1);
        return { ok: d0.qty === '4' && fq === 3 && d1.open && d1.qty === '4' && /最多只能再加入 3 份/.test(d1.addMsg) && n1 === 0 && n2 === 3 && evs(P, 'add_to_cart').length === 1,
          detail: { order: o.status, fq, d0q: d0.qty, d1: { open: d1.open, qty: d1.qty, msg: d1.addMsg, btn: d1.btn }, n1, n2 } };
      } finally { await closeP(P); }
    });
    await step('S10', 'N', '宅配零可新增量：購物車 3＝剩 3 → 詳情為調整模式、＋停用並說明上限；售完（剩 0）且購物車沒有 → 詳情顯示已售完、無數量列、不可加入', async () => {
      await setMode('detail_first');
      const P = await openShip('S10');
      try {
        await P.page.evaluate((id) => { changeQty(id, 3); }, P1); await sleep(300);
        await P.page.click(`#prodGrid .prod-card[data-pid="${P1}"] .prod-name`); await sleep(400); const a = await pdm(P.page); await pdmClose(P.page);
        // 用掉剩餘 3 份 → 售完；清空購物車後開啟
        await pub('POST', '/api/line-orders', { customer_name: '額度測試', customer_phone: '0912000112', order_type: 'takeout', pickup_date: '', pickup_time: '', payment_method: 'cash', items: [{ product_id: P1, qty: 3 }] });
        await P.page.evaluate((id) => { changeQty(id, -3); }, P1); await P.page.reload({ waitUntil: 'domcontentloaded' });
        await P.page.waitForFunction(() => typeof SHOP_DATA !== 'undefined' && SHOP_DATA && document.querySelectorAll('#prodGrid .prod-card').length > 0, null, { timeout: 15000 }); await sleep(500);
        await P.page.click(`#prodGrid .prod-card[data-pid="${P1}"] .prod-name`); await sleep(400); const b = await pdm(P.page);
        const clicked = await P.page.click('.pdm-add-btn', { timeout: 600 }).then(() => true).catch(() => false); await sleep(400); const n = await shipQty(P, P1); await pdmClose(P.page);
        return { ok: a.open && a.qty === '3' && a.plusDisabled === true && /最多可訂 3 份/.test(a.reason) && b.open && b.badge === '已售完' && b.qty === null && b.btnDisabled === true && n === 0,
          detail: { a: { qty: a.qty, plus: a.plusDisabled, reason: a.reason, btn: a.btn }, b: { badge: b.badge, qty: b.qty, btn: b.btn, dis: b.btnDisabled }, clicked, n } };
      } finally { await closeP(P); }
    });
    await step('S11', 'N', '宅配晚到回應：加入時 /shop 回應暫停 → 關閉詳情 → 放行：購物車不變、無 add_to_cart；同商品重開後舊回應放行，不影響新詳情（新詳情仍可正常加入 1 份）', async () => {
      await setMode('detail_first');
      const P = await openShip('S11');
      try {
        await clickShipPlus(P, P2); await sleep(300); await pdmPlus(P.page, 2);
        P.st.hold = { re: /line-shipping\/shop/ }; await P.page.click('.pdm-add-btn'); await until(() => P.st.held.length >= 1, 3000);
        await P.page.keyboard.press('Escape'); await sleep(200); releaseAll(P); await sleep(800);
        const n1 = await shipQty(P, P2); const e1 = evs(P, 'add_to_cart').length;
        await clickShipPlus(P, P2); await sleep(300); await pdmPlus(P.page, 1);
        P.st.hold = { re: /line-shipping\/shop/ }; await P.page.click('.pdm-add-btn'); await until(() => P.st.held.length >= 2, 3000);
        await P.page.keyboard.press('Escape'); await sleep(200);
        await clickShipPlus(P, P2); await sleep(300); const reopened = await pdm(P.page);
        releaseAll(P); await sleep(800); const mid = await pdm(P.page); const n2 = await shipQty(P, P2);
        await P.page.click('.pdm-add-btn'); await waitClosed(P.page); const n3 = await shipQty(P, P2);
        return { ok: n1 === 0 && e1 === 0 && reopened.open && mid.open && mid.qty === '1' && !mid.addMsg && n2 === 0 && n3 === 1 && evs(P, 'add_to_cart').length === 1,
          detail: { n1, e1, mid: { open: mid.open, qty: mid.qty, btn: mid.btn, msg: mid.addMsg }, n2, n3 } };
      } finally { await closeP(P); }
    });
    await step('S12', 'N', '宅配其他入口改數量：加入等待期間，登入還原（既有 _applyRecoveryCart）寫入同商品 2 份 → 放行：不加入、說明已變更，購物車＝2', async () => {
      await setMode('detail_first');
      const P = await openShip('S12');
      try {
        await clickShipPlus(P, P2); await sleep(300); await pdmPlus(P.page, 2);
        P.st.hold = { re: /line-shipping\/shop/ }; await P.page.click('.pdm-add-btn'); await until(() => P.st.held.length >= 1, 3000);
        await P.page.evaluate((id) => _applyRecoveryCart([{ product_id: id, qty: 2 }]), P2); await sleep(300);
        releaseAll(P); await sleep(900); const d = await pdm(P.page); const n = await shipQty(P, P2); await pdmClose(P.page);
        return { ok: d.open && /已在其他地方變更為 2 份/.test(d.addMsg) && n === 2 && evs(P, 'add_to_cart').length === 0, detail: { msg: d.addMsg, n } };
      } finally { await closeP(P); }
    });
    await step('S13', 'N', '宅配登入還原進行中（狀態替身 _shipRecoveryBusy）：詳情加入被擋並說明，購物車不變；還原結束後可加入', async () => {
      await setMode('detail_first');
      const P = await openShip('S13');
      try {
        await P.page.evaluate(() => { _shipRecoveryBusy = true; });
        await clickShipPlus(P, P2); await sleep(300); await P.page.click('.pdm-add-btn'); await sleep(900); const d = await pdm(P.page); const n = await shipQty(P, P2);
        await P.page.evaluate(() => { _shipRecoveryBusy = false; }); await sleep(350); await P.page.click('.pdm-add-btn'); await waitClosed(P.page); const n2 = await shipQty(P, P2);
        return { ok: d.open && /還原中/.test(d.addMsg) && n === 0 && n2 === 1, detail: { msg: d.addMsg, n, n2 } };
      } finally { await closeP(P); }
    });
    await step('S14', 'N', '宅配兩種方式互切：同一頁面重新整理後採最新值（quick_add ＋ 直接加 1 → detail_first ＋ 只開詳情 → quick_add），購物車份數保留', async () => {
      await setMode('quick_add'); const P = await openShip('S14');
      try {
        await clickShipPlus(P, P2); await sleep(300); const a = await shipQty(P, P2);
        await setMode('detail_first'); await P.page.reload({ waitUntil: 'domcontentloaded' }); await P.page.waitForFunction(() => typeof SHOP_DATA !== 'undefined' && SHOP_DATA && document.querySelectorAll('#prodGrid .prod-card').length > 0, null, { timeout: 15000 }); await sleep(600);
        const b0 = await shipQty(P, P2); await clickShipPlus(P, P2); await sleep(300); const dOpen = (await pdm(P.page)).open; await pdmClose(P.page); const b = await shipQty(P, P2); const card = await shipCard(P, P2);
        await setMode('quick_add'); await P.page.reload({ waitUntil: 'domcontentloaded' }); await P.page.waitForFunction(() => typeof SHOP_DATA !== 'undefined' && SHOP_DATA && document.querySelectorAll('#prodGrid .prod-card').length > 0, null, { timeout: 15000 }); await sleep(600);
        const c0 = await shipQty(P, P2); await clickShipPlus(P, P2); await sleep(300); const c = await shipQty(P, P2);
        return { ok: a === 1 && b0 === 1 && dOpen && b === 1 && card.num === '1' && c0 === 1 && c === 2, detail: { a, b0, dOpen, b, card, c0, c } };
      } finally { await closeP(P); await setMode('detail_first'); }
    });
    await step('S15', 'N', '宅配 320px／390px：長名稱、缺圖片的卡片不溢出，＋可見；鍵盤 Tab 到 ＋ 按 Enter 只開詳情一次；觸控點名稱開詳情；詳情內可捲動，關閉後可繼續操作', async () => {
      await setMode('detail_first');
      const out = {};
      for (const w of [320, 390]) {
        const P = await openShip('S15-' + w, { width: w, height: 700 });
        try {
          const lay = await P.page.evaluate(([id, W]) => { const c = document.querySelector(`#prodGrid .prod-card[data-pid="${id}"]`); const r = c.getBoundingClientRect(); const b = c.querySelector('.prod-footer button'); const br = b ? b.getBoundingClientRect() : null;
            return { docW: document.documentElement.scrollWidth, W, card: [Math.round(r.left), Math.round(r.right)], btn: br ? [Math.round(br.left), Math.round(br.right), Math.round(br.width)] : null, ph: !!c.querySelector('.prod-ph') }; }, [P4, w]);
          await P.page.focus(`#prodGrid .prod-card[data-pid="${P4}"] .prod-footer button`); await P.page.keyboard.press('Enter'); await sleep(400);
          const k = await pdm(P.page); const kOpens = P.st.events.filter((x) => x.e === 'view_item').length;
          const sc = await P.page.evaluate(() => { const s = document.querySelector('.pdm-scroll'); return s ? { sh: s.scrollHeight, ch: s.clientHeight } : null; });
          await shot(P.page, `ship_detail_first_${w}_detail_long`);
          await P.page.keyboard.press('Escape'); await sleep(300);
          await P.page.tap(`#prodGrid .prod-card[data-pid="${P2}"] .prod-name`); await sleep(400); const t = await pdm(P.page);
          await P.page.click('.pdm-add-btn'); await waitClosed(P.page); const n = await shipQty(P, P2);
          if (w === 320) await shot(P.page, 'ship_detail_first_320_list', { clip: { x: 0, y: 0, width: 320, height: 700 } });
          out[w] = { lay, kOpen: k.open, kName: k.name, kOpens, ph: k.ph, sc, tOpen: t.open, n };
        } finally { await closeP(P); }
      }
      const ok = [320, 390].every((w) => { const o = out[w]; return o.lay.docW <= w && o.lay.card[1] <= w && o.lay.btn && o.lay.btn[1] <= w && o.lay.btn[2] >= 28 && o.kOpen && o.kName === LONG && o.kOpens === 1 && o.ph && o.tOpen && o.n === 1; });
      return { ok, detail: out };
    });

    // ═════ 快閃取餐（P）═════
    async function openPopup(code, tag, opts = {}) {
      const P = await openCustomer(`/popup-order?session=${encodeURIComponent(code)}`, { tag, ...opts });
      await P.page.waitForFunction(() => { const r = document.getElementById('popupRoot'); return r && r.getAttribute('data-popup-view') === 'session' && document.querySelectorAll('li.popup-order-product').length > 0; }, null, { timeout: 20000 });
      await sleep(600); return P;
    }
    const popCart = (P) => P.page.evaluate(() => { const o = {}; (popupCart.items || []).forEach((x) => { o[x.product_id] = x.qty; });
      const keys = Object.keys(localStorage); const pk = keys.find((k) => k.indexOf('line_popup_cart_v1_') === 0); let stored = null; try { stored = JSON.parse(localStorage.getItem(pk) || 'null'); } catch (e) {}
      return { mem: o, stored: stored ? Object.fromEntries((stored.items || []).map((x) => [x.product_id, x.qty])) : null, keys: keys.filter((k) => /cart/i.test(k)), mode: typeof currentMode !== 'undefined' ? currentMode : null, session: popupSession && popupSession.public_code }; });
    const pQty = async (P, id) => (await popCart(P)).mem[id] || 0;
    const pRow = (P, id) => P.page.evaluate((id) => { const li = document.querySelector(`li.popup-order-product[data-product-id="${id}"]`); if (!li) return null;
      const btns = [...li.querySelectorAll('.popup-order-qty button')].map((b) => ({ a: b.getAttribute('data-action'), d: b.disabled })); const v = li.querySelector('.popup-order-qty-value');
      return { btns, val: v ? v.textContent.trim() : null, valHidden: v ? v.hidden : null }; }, id);
    const pPlus = (P, id) => P.page.click(`li.popup-order-product[data-product-id="${id}"] .popup-order-qty button:last-of-type`);
    const popReqs = (P, code, since) => reqCount(P, new RegExp('/api/line-orders/popup-session/' + code + '$'), since);

    await step('P1', 'G', '快閃 quick_add：商品列 −／＋ 直接增減（不開詳情）；點名稱、圖片不開詳情', async () => {
      await setMode('quick_add'); const P = await openPopup(codes.SB, 'P1');
      try {
        await pPlus(P, P2); await sleep(300); await pPlus(P, P2); await sleep(300); const a = await pQty(P, P2);
        await P.page.click(`li.popup-order-product[data-product-id="${P2}"] .popup-order-qty button:first-of-type`); await sleep(300); const b = await pQty(P, P2);
        await P.page.click(`li.popup-order-product[data-product-id="${P2}"] .popup-order-product-name`); await sleep(300); const d1 = (await pdm(P.page)).open;
        await P.page.click(`li.popup-order-product[data-product-id="${P2}"] .popup-order-product-media`); await sleep(300); const d2 = (await pdm(P.page)).open;
        await shot(P.page, 'popup_quick_add', { clip: { x: 0, y: 0, width: 390, height: 844 } });
        return { ok: a === 2 && b === 1 && !d1 && !d2, detail: { a, b, d1, d2 } };
      } finally { await closeP(P); }
    });
    await step('P2', 'N', '快閃 detail_first：「＋」、圖片、名稱都只開詳情；快閃購物車與 localStorage 不變；沒有建立一般／宅配購物車；currentMode 不變', async () => {
      await setMode('detail_first'); const P = await openPopup(codes.SB, 'P2');
      try {
        const m0 = await popCart(P); const out = [];
        for (const sel of ['.popup-order-qty button:last-of-type', '.popup-order-product-media', '.popup-order-product-name']) {
          await P.page.click(`li.popup-order-product[data-product-id="${P2}"] ${sel}`); await sleep(400); const d = await pdm(P.page);
          out.push({ sel, open: d.open, btn: d.btn }); await pdmClose(P.page);
        }
        const m1 = await popCart(P); const row = await pRow(P, P2);
        return { ok: out.every((o) => o.open && o.btn === '加入購物車 1 份') && JSON.stringify(m0.mem) === JSON.stringify(m1.mem) && !m1.mem[P2] && m1.keys.every((k) => k.indexOf('line_popup_cart_v1_') === 0) && m1.mode === m0.mode
          && row.btns.length === 1 && row.btns[0].a === 'detail', detail: { out, m0, m1, row } };
      } finally { await closeP(P); }
    });
    await step('P3', 'N', '快閃選 2 份：「加入購物車 2 份」→ 快閃購物車 2、localStorage 2；加入前經既有刷新重讀場次 1 次；列表顯示已加入 2', async () => {
      await setMode('detail_first');
      const P = await openPopup(codes.SB, 'P3');
      try {
        await pPlus(P, P2); await sleep(300); await pdmPlus(P.page, 1); const d = await pdm(P.page);
        const t0 = RealDate.now(); await P.page.click('.pdm-add-btn'); await waitClosed(P.page);
        const c = await popCart(P); const row = await pRow(P, P2); const n = popReqs(P, codes.SB, t0);
        await shot(P.page, 'popup_detail_first_list', { clip: { x: 0, y: 0, width: 390, height: 844 } });
        return { ok: d.btn === '加入購物車 2 份' && c.mem[P2] === 2 && c.stored && c.stored[P2] === 2 && n === 1 && row.val === '2' && row.valHidden === false, detail: { btn: d.btn, c, n, row } };
      } finally { await closeP(P); }
    });
    await step('P4', 'N', '快閃「購物車原有 2 份，再選 3 份」：調整模式由 2 按 ＋ 3 次 →「更新購物車為 5 份」→ 5；結帳送出的數量＝5（伺服器訂單）', async () => {
      await setMode('detail_first');
      const P = await openPopup(codes.SB, 'P4');
      try {
        await pPlus(P, P2); await sleep(300); await pdmPlus(P.page, 1); await P.page.click('.pdm-add-btn'); await waitClosed(P.page);
        await pPlus(P, P2); await sleep(400); const d0 = await pdm(P.page); await pdmPlus(P.page, 3); const d1 = await pdm(P.page);
        await shot(P.page, 'popup_detail_first_edit_open');
        await P.page.click('.pdm-add-btn'); await waitClosed(P.page); const c = await popCart(P);
        let posted = null; P.page.on('request', (r) => { if (r.method() === 'POST' && /popup-checkout/.test(r.url())) { try { posted = JSON.parse(r.postData()); } catch {} } });
        await P.page.click('#popupGoDetailsBtn'); await sleep(600);
        await P.page.fill('#popupCustomerName', '快閃測試'); await P.page.fill('#popupCustomerPhone', '0912333444');
        await P.page.click('[data-payment-code="cash"]').catch(() => {}); await sleep(200);
        await P.page.click('#popupGoConfirmBtn'); await sleep(700);
        await P.page.click('#popupCheckoutSubmitBtn'); await sleep(2500);
        const pq = posted && posted.items ? (posted.items.find((x) => x.product_id === P2) || {}).qty : null;
        const ord = await q("SELECT items, fulfillment_type FROM orders WHERE store_id=? ORDER BY rowid DESC LIMIT 1", [STORE]).catch(() => []);
        let dbQty = null; try { dbQty = (JSON.parse(ord[0].items).find((x) => Number(x.product_id || x.id) === P2) || {}).qty; } catch {}
        return { ok: d0.qty === '2' && d1.btn === '更新購物車為 5 份' && c.mem[P2] === 5 && c.stored[P2] === 5 && pq === 5 && Number(dbQty) === 5,
          detail: { d0: { qty: d0.qty, hint: d0.editHint }, d1: d1.btn, c: c.mem, pq, dbQty, ord: ord.length } };
      } finally { await closeP(P); }
    });
    await step('P5', 'N', '快閃限購／剩餘：場次A P1（剩 5、每筆限購 3）詳情上限 3 並說明；選 3 後後台把限購改為 2 → 按加入：不加入、不截短，說明最多 2 份、數量仍 3；減到 2 加入成功', async () => {
      await setMode('detail_first');
      const P = await openPopup(codes.SA, 'P5');
      try {
        await pPlus(P, P1); await sleep(400); await pdmPlus(P.page, 4); const d0 = await pdm(P.page);
        await sales(adm, SA.id, [{ product_id: P1, per_order_limit: 2 }]);
        await P.page.click('.pdm-add-btn'); await sleep(1300); const d1 = await pdm(P.page); const n1 = await pQty(P, P1);
        await pdmMinus(P.page, 1); await P.page.click('.pdm-add-btn'); await waitClosed(P.page); const n2 = await pQty(P, P1);
        return { ok: d0.qty === '3' && d0.plusDisabled === true && /每筆限購 3 份/.test(d0.reason) && d1.open && d1.qty === '3' && /最多只能再加入 2 份/.test(d1.addMsg) && n1 === 0 && n2 === 2,
          detail: { d0: { qty: d0.qty, reason: d0.reason }, d1: { qty: d1.qty, msg: d1.addMsg }, n1, n2 } };
      } finally { await closeP(P); await sales(adm, SA.id, [{ product_id: P1, per_order_limit: 3 }]).catch(() => {}); }
    });
    await step('P6', 'N', '快閃不同場次：同商品在場次A（剩 5、限購 3）與場次B（剩 9、不限購）詳情分別使用該場次的售價與上限', async () => {
      await setMode('detail_first');
      const A = await openPopup(codes.SA, 'P6a'); const B = await openPopup(codes.SB, 'P6b');
      try {
        await pPlus(A, P1); await sleep(400); await pdmPlus(A.page, 10); const a = await pdm(A.page);
        await pPlus(B, P1); await sleep(400); await pdmPlus(B.page, 10); const b = await pdm(B.page);
        const pa = await A.page.evaluate((id) => popupProducts.find((x) => x.product_id === id), P1); const pb = await B.page.evaluate((id) => popupProducts.find((x) => x.product_id === id), P1);
        return { ok: a.qty === '3' && b.qty === '9' && a.price === `$${pa.price}` && b.price === `$${pb.price}` && pa.remaining_qty === 5 && pb.remaining_qty === 9, detail: { a: [a.qty, a.price, a.reason], b: [b.qty, b.price, b.reason], pa: [pa.price, pa.remaining_qty, pa.per_order_limit], pb: [pb.price, pb.remaining_qty, pb.per_order_limit] } };
      } finally { await closeP(A); await closeP(B); }
    });
    await step('P7', 'N', '快閃尚未開放、已取消：列表「＋」停用；點名稱可看詳情但顯示場次狀態、不能加入；購物車不變', async () => {
      await setMode('detail_first');
      const out = {};
      for (const [k, code] of [['sched', codes.SSCH], ['cancel', codes.SCAN]]) {
        const P = await openPopup(code, 'P7' + k);
        try { const row = await pRow(P, P2); await P.page.click(`li.popup-order-product[data-product-id="${P2}"] .popup-order-product-name`); await sleep(400); const d = await pdm(P.page);
          const clicked = await P.page.click('.pdm-add-btn', { timeout: 500 }).then(() => true).catch(() => false); await sleep(300);
          out[k] = { row, open: d.open, badge: d.badge, btnDis: d.btnDisabled, qty: d.qty, n: await pQty(P, P2), status: await P.page.evaluate(() => popupSession.effective_state), clicked };
          if (k === 'sched') await shot(P.page, 'popup_detail_first_scheduled_detail');
        } finally { await closeP(P); }
      }
      const ok = ['sched', 'cancel'].every((k) => { const o = out[k]; return o.row && o.row.btns.length === 1 && o.row.btns[0].d === true && o.open && !!o.badge && o.btnDis === true && o.qty === null && o.n === 0; });
      return { ok, detail: out };
    });
    await step('P8', 'N', '快閃截止：詳情開著時伺服器時間超過場次A截止 → 按加入：不加入並說明場次狀態，購物車不變', async () => {
      await setMode('detail_first');
      const P = await openPopup(codes.SA, 'P8');
      try {
        await pPlus(P, P2); await sleep(400); await pdmPlus(P.page, 1);
        writeClock({ offset_ms: cutoffA - RealDate.now() + 60e3 }); await sleep(100);
        await P.page.click('.pdm-add-btn'); await sleep(1300); const d = await pdm(P.page); const n = await pQty(P, P2); const st = await P.page.evaluate(() => ({ s: popupSession.effective_state, c: popupSession.can_order }));
        const srv = await raw(`/api/line-orders/popup-session/${codes.SA}`); const sc = srv.json && srv.json.data ? srv.json.data.can_order : null;
        // 補修輪：驗證讀取改為只讀快照，不再改寫頁面的 popupSession（舊斷言 st.c === false 改為核對伺服器狀態）
        return { ok: d.open && /截止|無法預訂|目前為取貨/.test(d.addMsg) && n === 0 && sc === false, detail: { msg: d.addMsg, badge: d.badge, n, st, server_can_order: sc } };
      } finally { writeClock({ offset_ms: 0 }); await sleep(100); await closeP(P); }
    });
    await step('P9', 'N', '快閃 A → B → A：A 的加入回應暫停時切到場次B，放行 → A、B 購物車都不變、A 的詳情已關閉；再回到 A 也不會復活舊操作', async () => {
      await setMode('detail_first');
      const P = await openPopup(codes.SA, 'P9');
      try {
        await pPlus(P, P2); await sleep(300); await pdmPlus(P.page, 1);
        P.st.hold = { re: new RegExp('popup-session/' + codes.SA) }; await P.page.click('.pdm-add-btn'); await until(() => P.st.held.length >= 1, 3000);
        P.st.hold = null; await P.page.evaluate((c) => loadPopupDirectSession(c), codes.SB); await sleep(800);
        const mid = await pdm(P.page); const onB = await popCart(P);
        releaseAll(P); await sleep(800); const afterB = await popCart(P);
        await P.page.evaluate((c) => loadPopupDirectSession(c), codes.SA); await sleep(1000); const onA = await popCart(P); const dA = await pdm(P.page);
        return { ok: !mid.open && onB.session === codes.SB && !afterB.mem[P2] && onA.session === codes.SA && !onA.mem[P2] && !dA.open && !(onA.stored || {})[P2], detail: { mid: mid.open, onB, afterB, onA, dA: dA.open } };
      } finally { await closeP(P); }
    });
    await step('P10', 'N', '快閃舊資料晚到／關閉重開：加入回應暫停 → 關閉 → 同商品重開 → 放行：購物車不變，新詳情不受影響且可正常加入', async () => {
      await setMode('detail_first');
      const P = await openPopup(codes.SB, 'P10');
      try {
        await pPlus(P, P1); await sleep(300); await pdmPlus(P.page, 2);
        P.st.hold = { re: new RegExp('popup-session/' + codes.SB) }; await P.page.click('.pdm-add-btn'); await until(() => P.st.held.length >= 1, 3000);
        P.st.hold = null; await P.page.keyboard.press('Escape'); await sleep(200);
        await pPlus(P, P1); await sleep(300); releaseAll(P); await sleep(900);
        const mid = await pdm(P.page); const n1 = await pQty(P, P1);
        await P.page.click('.pdm-add-btn'); await waitClosed(P.page); const n2 = await pQty(P, P1);
        return { ok: mid.open && mid.qty === '1' && !mid.addMsg && n1 === 0 && n2 === 1, detail: { mid: { open: mid.open, qty: mid.qty, msg: mid.addMsg }, n1, n2 } };
      } finally { await closeP(P); }
    });
    await step('P11', 'N', '快閃登入還原進行中（狀態替身 _popupRestoreInFlight）：詳情加入被擋並說明；結束後可加入', async () => {
      await setMode('detail_first');
      const P = await openPopup(codes.SB, 'P11');
      try {
        await pPlus(P, P1); await sleep(300); await P.page.evaluate(() => { _popupRestoreInFlight = true; });
        await P.page.click('.pdm-add-btn'); await sleep(600); const d = await pdm(P.page); const n = await pQty(P, P1);
        await P.page.evaluate(() => { _popupRestoreInFlight = false; }); await sleep(350); await P.page.click('.pdm-add-btn'); await waitClosed(P.page); const n2 = await pQty(P, P1);
        return { ok: d.open && /恢復中/.test(d.addMsg) && n === 0 && n2 === 1, detail: { msg: d.addMsg, n, n2 } };
      } finally { await closeP(P); }
    });
    await step('P12', 'N', '快閃頁開著時改設定：回到前景（既有刷新入口）後商品列跟著切換 detail_first ↔ quick_add，購物車不變', async () => {
      await setMode('quick_add'); const P = await openPopup(codes.SB, 'P12');
      try {
        await pPlus(P, P2); await sleep(300); const r0 = await pRow(P, P2);
        await setMode('detail_first');
        await P.page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); document.dispatchEvent(new Event('visibilitychange')); }); await sleep(1200);
        const r1 = await pRow(P, P2); const n1 = await pQty(P, P2);
        await setMode('quick_add'); await P.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await sleep(1200);
        const r2 = await pRow(P, P2); const n2 = await pQty(P, P2);
        return { ok: r0.btns.length === 2 && r1.btns.length === 1 && r1.btns[0].a === 'detail' && r1.val === '1' && r2.btns.length === 2 && n1 === 1 && n2 === 1, detail: { r0, r1, r2, n1, n2 } };
      } finally { await closeP(P); await setMode('detail_first'); }
    });
    await step('P13', 'N', '快閃 320px／390px：商品列不溢出、＋可見；鍵盤 Tab 到名稱按 Enter 開詳情；詳情關閉後可繼續操作', async () => {
      await setMode('detail_first');
      const out = {};
      for (const w of [320, 390]) {
        const P = await openPopup(codes.SB, 'P13-' + w, { width: w, height: 700 });
        try {
          const lay = await P.page.evaluate(([id]) => { const li = document.querySelector(`li.popup-order-product[data-product-id="${id}"]`); const b = li.querySelector('.popup-order-qty button'); const br = b.getBoundingClientRect();
            return { docW: document.documentElement.scrollWidth, btn: [Math.round(br.left), Math.round(br.right), Math.round(br.width)] }; }, [P2]);
          await P.page.focus(`li.popup-order-product[data-product-id="${P2}"] .popup-order-product-name`); await P.page.keyboard.press('Enter'); await sleep(400); const k = await pdm(P.page);
          if (w === 320) await shot(P.page, 'popup_detail_first_320_detail');
          await P.page.keyboard.press('Escape'); await sleep(300);
          await P.page.tap(`li.popup-order-product[data-product-id="${P2}"] .popup-order-qty button`); await sleep(400); await P.page.click('.pdm-add-btn'); await waitClosed(P.page);
          out[w] = { lay, kOpen: k.open, n: await pQty(P, P2) };
        } finally { await closeP(P); }
      }
      return { ok: [320, 390].every((w) => out[w].lay.docW <= w && out[w].lay.btn[1] <= w && out[w].lay.btn[2] >= 28 && out[w].kOpen && out[w].n === 1), detail: out };
    });
    await step('P14', 'N', '第二店場次（第二店 detail_first、本店 quick_add）：快閃頁依場次所屬店別採 detail_first', async () => {
      await setMode('quick_add'); const P = await openPopup(codes.S2, 'P14');
      try { await P.page.click('li.popup-order-product .popup-order-qty button:last-of-type'); await sleep(400); const d = await pdm(P.page); const c = await popCart(P);
        return { ok: d.open && Object.keys(c.mem).length === 0, detail: { open: d.open, c: c.mem } }; } finally { await closeP(P); await setMode('detail_first'); }
    });
    // ═════ 補修輪（獨立審核 2026-12-08）新增案例 ═════
    const popStored = (P, id) => P.page.evaluate((id) => { const k = Object.keys(localStorage).find((x) => x.indexOf('line_popup_cart_v1_') === 0); let o = null; try { o = JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) {} const it = o && o.items ? o.items.find((x) => x.product_id === id) : null; return it ? it.qty : 0; }, id);
    const toastSeen = (P) => P.page.evaluate(() => { const t = document.getElementById('toast'); return t ? (t.textContent || '') : ''; });
    const popAddViaDetail = async (P, id, n) => { await pPlus(P, id); await sleep(400); await pdmPlus(P.page, n - 1); await P.page.click('.pdm-add-btn'); await waitClosed(P.page); };
    const sbSales = (items) => sales(adm, SB.id, items);
    const sbRestore = async () => { await sbSales([{ product_id: P1, sale_enabled: true, stock_mode: 'limited', stock_total: 9, per_order_limit: 0 }, { product_id: P2, sale_enabled: true, stock_mode: 'unlimited', per_order_limit: 0 }]).catch(() => {}); };
    await step('R1', 'N', '快閃被拒絕的調整不改購物車：P1 購物車 4 份 → 詳情更新為 5 → 送出前剩餘量降為 2 → 拒絕；記憶體與 localStorage 都仍是 4（驗證讀取不經自動校正）', async () => {
      await setMode('detail_first'); const P = await openPopup(codes.SB, 'R1');
      try {
        await popAddViaDetail(P, P1, 4); const c0 = await pQty(P, P1), s0 = await popStored(P, P1);
        await pPlus(P, P1); await sleep(400); await pdmPlus(P.page, 1); const d0 = await pdm(P.page);
        await sbSales([{ product_id: P1, stock_mode: 'limited', stock_total: 2 }]);
        await P.page.click('.pdm-add-btn'); await sleep(1300); const d1 = await pdm(P.page);
        const c1 = await pQty(P, P1), s1 = await popStored(P, P1), t = await toastSeen(P);
        return { ok: c0 === 4 && s0 === 4 && d0.btn === '更新購物車為 5 份' && d1.open && /剩 2 份/.test(d1.editMsg) && /維持 4 份/.test(d1.editMsg) && c1 === 4 && s1 === 4 && !/已自動更新/.test(t),
          detail: { c0, s0, btn: d0.btn, msg: d1.editMsg, c1, s1, toast: t } };
      } finally { await closeP(P); await sbRestore(); }
    });
    await step('R2', 'N', '快閃加入甲被拒絕時不影響其他商品：乙（P1）購物車 4 份；開甲（P2）詳情後伺服器變為甲售完、乙剩 2 → 甲未加入，乙在記憶體與 localStorage 仍是 4', async () => {
      await setMode('detail_first'); const P = await openPopup(codes.SB, 'R2');
      try {
        await popAddViaDetail(P, P1, 4);
        await pPlus(P, P2); await sleep(400);
        // 甲售完：先設庫存 100 讀出剩餘量，再把庫存設為「已售份數」（100 − 剩餘）
        await sbSales([{ product_id: P2, stock_mode: 'limited', stock_total: 100 }]);
        const r100 = (await raw(`/api/line-orders/popup-session/${codes.SB}`)).json.data.products.find((x) => x.product_id === P2).remaining_qty;
        await sbSales([{ product_id: P1, stock_mode: 'limited', stock_total: 2 }, { product_id: P2, stock_mode: 'limited', stock_total: 100 - r100 }]);
        const snap = await raw(`/api/line-orders/popup-session/${codes.SB}`); const sp2 = snap.json.data.products.find((x) => x.product_id === P2) || {};
        await P.page.click('.pdm-add-btn'); await sleep(1300); const d = await pdm(P.page);
        const a = await pQty(P, P2), b = await pQty(P, P1), sb = await popStored(P, P1), t = await toastSeen(P);
        return { ok: sp2.sold_out === true && d.open && /售完/.test(d.addMsg) && a === 0 && b === 4 && sb === 4 && !/已自動更新/.test(t), detail: { sp2: { sold_out: sp2.sold_out, rem: sp2.remaining_qty }, msg: d.addMsg, a, b, sb, toast: t } };
      } finally { await closeP(P); await sbRestore(); }
    });
    await step('R3', 'N', '快閃舊詳情晚到回應不改其他商品：乙 4 份；伺服器乙降為剩 2 → 甲的加入讀取暫停（回應帶有乙剩 2）→ 關閉詳情 → 放行：乙在記憶體與 localStorage 仍是 4', async () => {
      await setMode('detail_first'); const P = await openPopup(codes.SB, 'R3');
      try {
        await popAddViaDetail(P, P1, 4);
        await pPlus(P, P2); await sleep(400);
        // 伺服器先把乙降為剩 2，暫停的回應因此帶有「乙剩 2」；關閉詳情後才放行
        await sbSales([{ product_id: P1, stock_mode: 'limited', stock_total: 2 }]);
        P.st.hold = { re: new RegExp('popup-session/' + codes.SB) }; await P.page.click('.pdm-add-btn'); await until(() => P.st.held.length >= 1, 3000);
        P.st.hold = null; await P.page.keyboard.press('Escape'); await sleep(200);
        const heldRem = await (async () => { try { const j = await P.st.held[0].resp.json(); return (j.data.products.find((x) => x.product_id === P1) || {}).remaining_qty; } catch (e) { return 'n/a'; } })();
        releaseAll(P); await sleep(1000);
        const a = await pQty(P, P2), b = await pQty(P, P1), sb = await popStored(P, P1);
        return { ok: heldRem === 2 && a === 0 && b === 4 && sb === 4, detail: { heldRem, a, b, sb, held: P.st.held.length } };
      } finally { await closeP(P); await sbRestore(); }
    });
    await step('R4', 'N', '宅配新增模式超量後逐一減少：選 5 份 → 最新剩餘降為 3 → 拒絕並保留 5（加入停用）→ 按一次「−」為 4（仍停用、顯示上限）→ 再按為 3（可加入）→ 加入 3 份', async () => {
      await setMode('detail_first'); const P = await openShip('R4');
      try {
        await clickShipPlus(P, P3, 'upsellGrid'); await sleep(400); await pdmPlus(P.page, 4); const d0 = await pdm(P.page);
        const fresh0 = await pub('GET', '/api/line-shipping/shop'); const q0 = ((fresh0.json.data.upsell_products || []).find((x) => x.id === P3) || {}).quota_remaining;
        await pub('POST', '/api/line-orders', { customer_name: '上限測試', customer_phone: '0912000113', order_type: 'takeout', pickup_date: '', pickup_time: '', payment_method: 'cash', items: [{ product_id: P3, qty: q0 - 3 }] });
        await P.page.click('.pdm-add-btn'); await sleep(1200); const d1 = await pdm(P.page);
        await P.page.click('.pdm-minus'); await sleep(150); const d2 = await pdm(P.page);
        const clicked4 = await P.page.click('.pdm-add-btn', { timeout: 500 }).then(() => true).catch(() => false); await sleep(300); const n4 = await shipQty(P, P3);
        await P.page.click('.pdm-minus'); await sleep(150); const d3 = await pdm(P.page);
        await shot(P.page, 'ship_detail_first_overcap_minus_to_3');
        await P.page.click('.pdm-add-btn'); await waitClosed(P.page); const n = await shipQty(P, P3);
        return { ok: d0.qty === '5' && d1.open && d1.qty === '5' && d1.btnDisabled === true && /最多只能再加入 3 份/.test(d1.addMsg) && d2.qty === '4' && d2.btnDisabled === true && d2.plusDisabled === true && /最多只能再加入 3 份/.test(d2.reason)
          && n4 === 0 && d3.qty === '3' && d3.btnDisabled === false && d3.plusDisabled === true && n === 3,
          detail: { q0, d0q: d0.qty, d1: { qty: d1.qty, dis: d1.btnDisabled, msg: d1.addMsg }, d2: { qty: d2.qty, dis: d2.btnDisabled, plus: d2.plusDisabled, reason: d2.reason }, clicked4, n4, d3: { qty: d3.qty, dis: d3.btnDisabled, plus: d3.plusDisabled }, n } };
      } finally { await closeP(P); }
    });
    await step('R5', 'N', '快閃新增模式超量後逐一減少：場次B P1 選 5 份 → 剩餘降為 3 → 拒絕並保留 5 → 「−」為 4（不可加入）→ 「−」為 3 → 加入 3 份', async () => {
      await setMode('detail_first'); const P = await openPopup(codes.SB, 'R5');
      try {
        await pPlus(P, P1); await sleep(400); await pdmPlus(P.page, 4);
        await sbSales([{ product_id: P1, stock_mode: 'limited', stock_total: 3 }]);
        await P.page.click('.pdm-add-btn'); await sleep(1300); const d1 = await pdm(P.page);
        await P.page.click('.pdm-minus'); await sleep(150); const d2 = await pdm(P.page);
        await P.page.click('.pdm-minus'); await sleep(150); const d3 = await pdm(P.page);
        await P.page.click('.pdm-add-btn'); await waitClosed(P.page); const n = await pQty(P, P1), s = await popStored(P, P1);
        return { ok: d1.qty === '5' && d1.btnDisabled === true && /最多只能再加入 3 份/.test(d1.addMsg) && d2.qty === '4' && d2.btnDisabled === true && d3.qty === '3' && d3.btnDisabled === false && n === 3 && s === 3,
          detail: { d1: { qty: d1.qty, dis: d1.btnDisabled, msg: d1.addMsg }, d2: { qty: d2.qty, dis: d2.btnDisabled }, d3: { qty: d3.qty, dis: d3.btnDisabled }, n, s } };
      } finally { await closeP(P); await sbRestore(); }
    });
    await step('R6', 'G', '詳情數量的一般情況保護：上限內「＋」「−」各一份；最小 1 份時「−」停用；達上限時「＋」停用且可加入（宅配、場次A 限購 3）', async () => {
      await setMode('detail_first'); const S = await openShip('R6s'); const P = await openPopup(codes.SA, 'R6p');
      try {
        await clickShipPlus(S, P2); await sleep(400); const a0 = await pdm(S.page); await pdmPlus(S.page, 2); const a1 = await pdm(S.page); await pdmMinus(S.page, 1); const a2 = await pdm(S.page); await pdmMinus(S.page, 1); const a3 = await pdm(S.page); await pdmClose(S.page);
        await pPlus(P, P1); await sleep(400); await pdmPlus(P.page, 5); const b0 = await pdm(P.page); await pdmClose(P.page);
        return { ok: a0.qty === '1' && a0.minusDisabled === true && a1.qty === '3' && a2.qty === '2' && a3.qty === '1' && a3.minusDisabled === true && b0.qty === '3' && b0.plusDisabled === true && b0.btnDisabled === false,
          detail: { a: [a0.qty, a1.qty, a2.qty, a3.qty, a3.minusDisabled], b: [b0.qty, b0.plusDisabled, b0.btnDisabled] } };
      } finally { await closeP(S); await closeP(P); }
    });
    // 截圖：三通路兩種方式
    await step('D1', 'D', '截圖：三通路 detail_first 詳情與 quick_add 畫面（見截圖資料夾）', async () => {
      await setMode('detail_first');
      const L = await openLine('D1L'); try { await shot(L.page, 'line_detail_first_list', { clip: { x: 0, y: 0, width: 390, height: 844 } }); } finally { await closeP(L); }
      const S = await openShip('D1S'); try { await shot(S.page, 'ship_detail_first_list', { clip: { x: 0, y: 0, width: 390, height: 844 } }); await clickShipPlus(S, P2); await sleep(400); await pdmPlus(S.page, 2); await shot(S.page, 'ship_detail_first_add3'); } finally { await closeP(S); }
      const Pp = await openPopup(codes.SB, 'D1P'); try { await pPlus(Pp, P1); await sleep(400); await shot(Pp.page, 'popup_detail_first_detail_open'); } finally { await closeP(Pp); }
      return { ok: true, detail: 'screenshots' };
    });
    await step('Z1', 'G', '顧客頁與後台沒有 JavaScript 錯誤；真實 LINE 呼叫 0', async () => {
      const real = C.mf.real();
      return { ok: errs.length === 0 && real === 0, detail: { errs: errs.slice(0, 10), real } };
    });
    try { await ADM.ctx.close(); } catch {}
    await browser.close();
  }
  await C.s.stop();
  const counted = RESULTS.filter((r) => r.label !== 'D');
  const sum = (arr) => ({ total: arr.length, pass: arr.filter((r) => r.ok).length, fail: arr.filter((r) => !r.ok).length });
  const summary = { all_counted: sum(counted), N: sum(RESULTS.filter((r) => r.label === 'N')), G: sum(RESULTS.filter((r) => r.label === 'G')), D: sum(RESULTS.filter((r) => r.label === 'D')) };
  const out = { root: H.ROOT, script_sha256: crypto.createHash('sha256').update(fs.readFileSync(__filename)).digest('hex'), started, finished: new RealDate().toISOString(), summary, results: RESULTS };
  console.log('\n結果：' + JSON.stringify(summary));
  if (OUT) fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  process.exit(summary.all_counted.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
