#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-entry-card-detail-ui-upgrade-rollback.js
// R54.4／MBV2-HF1-C6.2 補貨通知穩定開啟與商品登記介面簡化：同一資料庫＋同一瀏覽器來源（同一埠、同一 localStorage／sessionStorage 分頁）
//   本輪基準（CART_DATE_INTENT_QUOTA_CONTEXT_FIX）→ 本輪 → 回退基準 → 再升級本輪（每一步真實停機與啟動）
//   本輪只改前台（public/line-order.html、public/js/product-detail-modal.js）；不改資料表、設定、購物車保存格式。
//   瀏覽器狀態唯一的格式差異：通知開啟去重紀錄 sessionStorage「restock_link_opened_<店>」多了 st 欄位（'shown'／'cancelled'），
//   另新增非敏感診斷鍵「restock_link_diag_<店>」。本腳本核對兩個方向都能正確讀取：
//     - 舊紀錄（無 st）→ 本輪視為「已顯示」，重新整理不重複開啟；本輪紀錄（有 st）→ 基準照舊視為已開啟，不重複開啟、無錯誤
//     - 結構雜湊每一步相同；訂單、付款、登記、通知相關資料表筆數與內容不變（通知開啟紀錄只在實際開啟時依規則增加）
//     - 購物車商品／份數／方式每一步保留
//     - 本輪：鈴鐺、無管理整列、購物車已放足時不顯示「一起加入」；回退：基準畫面（管理整列、一起加入仍顯示）回來，如實記錄
//   R550U_OLD_ROOT=<未修改基準程式根目錄>：必填。
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const RealDate = Date;
if (process.env.C4_CLOCK_OFFSET_MS === undefined) process.env.C4_CLOCK_OFFSET_MS = '0';
require('./lib/c4-test-clock');
const C45 = require('./lib/c45-common');
const Seed = require('./lib/mbv2-seed');
const { H, STORE, U, sleep } = C45;
const { assert } = H;
let chromium = null; try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }
const OLD = process.env.R550U_OLD_ROOT || '';
if (!OLD || !fs.existsSync(path.join(OLD, 'server.js'))) { console.log('需要 R550U_OLD_ROOT（未修改基準程式根目錄）'); process.exit(2); }
const NEW = H.ROOT;
const LIB = path.join(__dirname, 'lib');
const dir = H.tmpDir('r550u');
const dbf = path.join(dir, 'pos.db');
const mf = C45.lineMockFiles('r550u');
const MSPATH = path.join(NEW, 'utils', 'lineMemberSession.js');
const S = (u) => execFileSync(process.execPath, ['-r', path.join(LIB, 'c4-test-clock.js'), '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString();
const d1 = C45.twDate(1);
// 991：登記 4 份；992：一般商品
const PRODUCTS = [[991, '升級登記品', 0, 'available', { quota: 200, price: 60 }], [992, '升級一般品', 1, 'available', { quota: 200, price: 40 }]];
const RT = 'r550uTrack0000000001';
let port = 0;
async function start(root, noLogin) {
  if (!port) { const net = require('net'); port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); }); }
  const args = ['-r', path.join(LIB, 'c4-test-clock.js'), '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), 'server.js'];
  const env = { ...process.env, PORT: String(port), POS_DB_PATH: dbf, MIGRATION_TMP_DIR: path.join(dir, 'uploads'), C4_CLOCK_OFFSET_MS: '0', GOOGLE_MAPS_SERVER_KEY: 'test-only-key', TZ: 'Asia/Taipei',
    HF1C3_PUSH_COUNT_FILE: mf.push, C4_LINE_MOCK_CTRL: mf.ctrl, C4_LINE_MOCK_STATE: mf.state, C4_LINE_MOCK_LOG: mf.log };
  delete env.DB_PATH;
  const proc = spawn(process.execPath, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) { try { const r = await fetch(base + '/api/health'); if (r.ok) break; } catch {} if (proc.exitCode != null) throw new Error('exited: ' + log.slice(-1500)); if (i > 400) throw new Error('start timeout'); await sleep(150); }
  const tok = noLogin ? null : await H.login(base, STORE, 'pw001');
  return { proc, base, tok, stop: () => new Promise((res) => { if (proc.exitCode != null || proc.signalCode) return res(); proc.once('exit', () => res()); proc.kill('SIGTERM'); setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} }, 5000); }) };
}
const fx = async (fn) => { const db = await H.openDbFile(dbf); try { fn(db); H.saveDbFile(db, dbf); } finally { db.close(); } };
const schemaHash = async () => { const db = await H.openDbFile(dbf); try { return H.sha(JSON.stringify(H.q(db, "SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name"))); } finally { db.close(); } };
const WATCH = /^(orders|order_|payment|line_pay|linepay|product_demand|restock_|idempot|retry|notification|line_notify|member)/i;
const CLICKS = 'restock_notify_clicks'; // 通知開啟紀錄：只在實際開啟時依規則增加，另行核對筆數
const snap = async () => { const db = await H.openDbFile(dbf); try {
  const tabs = H.q(db, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((r) => r.name);
  const out = {}; for (const t of tabs) { if (!WATCH.test(t)) continue; const rows = H.q(db, `SELECT * FROM "${t}"`); out[t] = { n: rows.length, h: H.sha(JSON.stringify(rows)), rows: t === 'orders' ? rows : undefined }; }
  return out; } finally { db.close(); } };
// 訂單表的欄位層級差異（供說明；只列欄位名稱與前後值）
const orderColDiff = (a, b) => { const out = []; const ra = (a.orders && a.orders.rows) || [], rb = (b.orders && b.orders.rows) || [];
  for (let i = 0; i < Math.max(ra.length, rb.length); i++) { const x = ra[i] || {}, y = rb[i] || {}; for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) if (JSON.stringify(x[k]) !== JSON.stringify(y[k])) out.push({ i, uuid: (x.uuid || y.uuid || '').slice(0, 8), k, a: x[k], b: y[k] }); }
  return out; };
const diffSnap = (a, b) => Object.keys({ ...a, ...b }).filter((k) => k !== CLICKS && (!a[k] || !b[k] || a[k].n !== b[k].n || a[k].h !== b[k].h));

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 補貨通知穩定開啟與商品登記介面 升級／回退／再升級（同一資料庫、同一瀏覽器來源）══════════');
  console.log('本輪：' + NEW + '\n基準：' + OLD);
  let srv = null; let browser = null; let ctx = null; let page = null;
  const CKEY = 'line_order_cart_' + STORE, OKEY = 'restock_link_opened_' + STORE;
  const u1 = U(1);
  try {
    if (!chromium) throw new Error('playwright 不可用');
    browser = await chromium.launch(C45.launchOpts());
    srv = await start(OLD, true); await srv.stop();
    await fx((db) => { Seed.seedStore001(db); C45.seedStore(db, { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout', line_payment_linepay_enabled: '0' } });
      db.run("UPDATE products SET line_preorder_daily=2000 WHERE store_id='store_001' AND id IN (991,992)");
      const now = new RealDate().toISOString().replace('T', ' ').slice(0, 19);
      db.run(`INSERT INTO restock_notify_batches (batch_uuid, store_id, product_id, product_uuid, product_name_snapshot, fulfillment_mode, supply_date, notice_kind, message_text, link_url, message_hash, status, confirmed_at, completed_at, tracking_id)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ['00000000-0000-4000-9550-00000000a991', STORE, 991, C45.puuid(991), 'snap', 'takeout', C45.twDate(0), 'restock', 'msg', 'https://example.invalid/', 'h991', 'completed', now, now, RT]); });
    ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.addInitScript(([k, v]) => { window.__C45_LIFF = {}; if (!localStorage.getItem('__seeded')) { localStorage.setItem('__seeded', '1'); localStorage.setItem(k, v); } }, ['line_member_session_' + STORE, JSON.stringify({ member_session: S(u1), display_name: 'U1', is_friend: true, expires_at: RealDate.now() + 6 * 3600e3 })]);
    page = await ctx.newPage(); const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('dialog', (d) => d.accept());
    await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
    const linkUrl = () => `${srv.base}/line-order.html?store_id=${STORE}&product_ref=${C45.puuid(991)}&src=restock&rt=${RT}`;
    const pageUrl = () => `${srv.base}/line-order.html?store_id=${STORE}`;
    const ready = async () => { await page.waitForFunction(() => typeof openCartSheet === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {}); await sleep(3500); };
    const go = async (u) => { await page.goto(u, { waitUntil: 'domcontentloaded' }); await ready(); };
    const reload = async () => { await page.reload({ waitUntil: 'domcontentloaded' }); await ready(); };
    const view = () => page.evaluate(([okey, ckey]) => {
      const ov = document.getElementById('demandOverlay');
      let rec = null; try { rec = JSON.parse(sessionStorage.getItem(okey) || 'null'); } catch (e) { rec = 'bad'; }
      let st = null; try { st = JSON.parse(localStorage.getItem(ckey) || 'null'); } catch (e) {}
      const row = document.getElementById('dr-991'); const rb = row ? row.getBoundingClientRect() : null;
      return { list: !!(ov && ov.classList.contains('show')), restock: !!(typeof _demandSheetState !== 'undefined' && _demandSheetState && _demandSheetState.restock), rec,
        cart: Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])), stored: st ? st.cart : null, mode: st ? st.order_mode : null,
        bell: !!document.querySelector('#pc-991 .demand-bell'), rowH: rb ? Math.round(rb.height) : null, rowTxt: row ? row.textContent.trim() : null, mine: (typeof _pdMineValid === 'function') && _pdMineValid() };
    }, [OKEY, CKEY]);
    const bundleIn992 = async () => { await page.evaluate(() => { try { ProductDetailModal.close(); } catch (e) {} try { closeDemandSheet(); } catch (e) {} try { closeSheet('cartSheet'); } catch (e) {} }); await sleep(300);
      await page.evaluate(() => openProductDetail(992)); await sleep(900);
      const b = await page.evaluate(() => ((document.querySelector('.pdm-overlay.pdm-open .pdm-bundle-btn') || {}).textContent || '').trim());
      await page.evaluate(() => { try { ProductDetailModal.close(); } catch (e) {} }); await sleep(300); return b; };
    const clicks = async () => { const db = await H.openDbFile(dbf); try { return H.q(db, `SELECT COUNT(*) AS n FROM ${CLICKS} WHERE store_id=? AND product_id=991`, [STORE])[0].n; } finally { db.close(); } };

    // ── U0 基準：既有業務資料（現金訂單、補貨登記 4 份）；購物車放足 4 份；點通知開啟清單（基準寫入無 st 的舊格式紀錄） ──
    srv = await start(OLD);
    const o1 = await C45.pub(srv.base, 'POST', '/api/line-orders', { customer_name: '升級驗收', customer_phone: '0939550100', order_type: 'takeout', pickup_date: d1, pickup_time: '12:00', payment_method: 'cash', items: [{ product_id: 992, qty: 1 }], member_session: S(u1) });
    const r1 = await C45.pub(srv.base, 'POST', '/api/product-demand/register', { member_session: S(u1), product_id: 991, desired_qty: 4, fulfillment_pref: 'any' });
    await go(pageUrl());
    await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ version: 1, store_id: 'store_001', cart: { 991: 4, 992: 1 }, order_mode: 'takeout', pickup_date: '', pickup_time: '', cart_created_at: Date.now(), cart_updated_at: Date.now() })), CKEY);
    await go(linkUrl());
    const v0 = await view(); const bz0 = await bundleIn992();
    await reload(); const v0r = await view();
    await srv.stop();
    // 基準自己的啟動正規化：既有後端在啟動時補齊訂單欄位（例如外帶訂單 pickup_type '' → 'store'），兩版後端程式相同。
    // 先讓基準重新啟動一次、記錄這個既有正規化，之後各步驟都與「基準重新啟動後」的快照比對（不把既有行為算成本輪差異）。
    const pre = await snap();
    srv = await start(OLD); await srv.stop();
    const h0 = await schemaHash(); const b0 = await snap(); const c0 = await clicks();
    const norm = orderColDiff(pre, b0).map((d) => `${d.k}:${JSON.stringify(d.a)}→${JSON.stringify(d.b)}`);
    assert(o1.status < 300 && r1.status < 300 && v0.list && v0.restock && v0.rec && v0.rec.k && v0.rec.st === undefined && !v0.bell && /已登記 4 份・管理登記/.test(v0.rowTxt || '') && v0.rowH > 20 && /一起加入（/.test(bz0) && !v0r.list && v0.cart[991] === 4 && c0 === 1,
      'U0 [BOOT][BR][DB] 基準：點通知開清單、寫入舊格式去重紀錄（無 st）、重新整理不重開；商品卡為「已登記 4 份・管理登記」整列；購物車已放足仍顯示一起加入（基準缺口）', JSON.stringify({ o1: o1.status, r1: r1.status, v0, bz0, v0r: v0r.list, c0, baseline_restart_normalization: norm }));

    // ── U1 升級本輪：讀取舊格式紀錄（視為已顯示）→ 重新整理不重開；鈴鐺、無整列、入口隱藏；再點通知（新的一次開啟）寫入新格式 ──
    srv = await start(NEW);
    await reload(); const v1 = await view(); const bz1 = await bundleIn992();
    await go(linkUrl()); const v1n = await view();
    await sleep(1200);
    await srv.stop();
    const h1 = await schemaHash(); const b1 = await snap(); const c1 = await clicks();
    assert(h1 === h0 && diffSnap(b0, b1).length === 0 && !v1.list && v1.bell && v1.rowH === 0 && !bz1 && v1.cart[991] === 4 && v1.cart[992] === 1 && v1.mode === 'takeout' && v1n.list && v1n.rec && v1n.rec.st === 'shown' && c1 === 2,
      'U1 [BOOT][BR][DB] 升級本輪：結構與業務資料不變；舊格式去重紀錄視為已顯示（重新整理不重開）；購物車保留；鈴鐺取代整列、已放足時不顯示一起加入；再點通知正常開啟並寫入新格式（st:shown）', JSON.stringify({ schema: h1 === h0, diff: diffSnap(b0, b1), ocol: orderColDiff(b0, b1), v1, bz1, v1n, c1 }));

    // ── U2 回退基準：讀取新格式紀錄（多了 st 欄位）不出錯、重新整理不重開；購物車照常；基準畫面與缺口回來 ──
    srv = await start(OLD);
    await reload(); const v2 = await view(); const bz2 = await bundleIn992();
    await srv.stop();
    const h2 = await schemaHash(); const b2 = await snap(); const c2 = await clicks();
    assert(h2 === h0 && diffSnap(b0, b2).length === 0 && !v2.list && !v2.bell && /已登記 4 份・管理登記/.test(v2.rowTxt || '') && /一起加入（/.test(bz2) && v2.cart[991] === 4 && c2 === 2 && errs.length === 0,
      'U2 [BOOT][BR][DB] 回退基準：結構與業務資料不變；新格式去重紀錄可被基準讀取（重新整理不重開、無頁面錯誤）；購物車照常還原；基準畫面（管理整列）與已放足仍顯示一起加入的缺口回來', JSON.stringify({ schema: h2 === h0, diff: diffSnap(b0, b2), v2, bz2, c2, errs }));

    // ── U3 再升級：畫面與規則回來；去重紀錄仍正確；資料與最初相同 ──
    srv = await start(NEW);
    await reload(); const v3 = await view(); const bz3 = await bundleIn992();
    await page.evaluate(() => { cart[991].qty = 2; updateBar(); persistCart(); allProducts.forEach((p) => updateProductCard(p.id)); }); await sleep(600);
    const bz3b = await bundleIn992();
    await srv.stop();
    const h3 = await schemaHash(); const b3 = await snap(); const c3 = await clicks();
    assert(h3 === h0 && diffSnap(b0, b3).length === 0 && !v3.list && v3.bell && v3.rowH === 0 && !bz3 && /一起加入（1）/.test(bz3b) && c3 === 2 && errs.length === 0,
      'U3 [BOOT][BR][DB] 再升級：結構與業務資料仍與最初相同；鈴鐺回來、已放足不顯示一起加入、減少到 2 份後入口恢復；重新整理不重開；沒有頁面錯誤', JSON.stringify({ schema: h3 === h0, diff: diffSnap(b0, b3), v3, bz3, bz3b, c3, errs }));
    assert(Object.keys(b0).some((k) => /^orders$/.test(k) && b0[k].n >= 1) && Object.keys(b0).some((k) => /^product_demand/.test(k) && b0[k].n >= 1), 'U4 [DB] 比對範圍包含實際資料（訂單 ≥1、補貨登記 ≥1）', JSON.stringify(Object.fromEntries(Object.entries(b0).map(([k, v]) => [k, v.n]))));
    assert(mf.real() === 0, 'Z [G] 真實 LINE 呼叫 0（LINE Pay 未啟用）', String(mf.real()));
  } catch (e) { console.error(e); H.fail('測試例外', String(e && e.stack || e).slice(0, 800)); }
  finally { try { if (srv) await srv.stop(); } catch {} try { if (browser) await browser.close(); } catch {} }
  const s = H.summary();
  console.log(`\n結果：${s.passCount} 通過、${s.failCount} 失敗`);
  process.exit(s.failCount ? 1 : 0);
})();
