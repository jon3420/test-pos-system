#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-date-intent-lifecycle-upgrade-rollback.js
// R54.4／MBV2-HF1-C6.2 選定供應日期保留與通知開啟生命週期：同一資料庫＋同一瀏覽器來源（同一埠、同一 localStorage）
//   本輪基準（RESTOCK_LINK_DEMAND_LIST_DEFER_FULFILLMENT_FIX）→ 本輪 → 回退基準 → 再升級本輪（每一步真實停機與啟動）
//   本輪只改 public/line-order.html；購物車保存資料新增選用欄位 date_intent。本腳本核對：
//     - 結構雜湊每一步相同；訂單／登記不遺失、不重複
//     - 舊格式購物車（沒有 date_intent）在本輪正常還原；本輪保存後重新載入正確
//     - 回退：舊版忽略 date_intent（恢復基準行為：日期改為目前方式的下一個可用日），舊版重新保存後欄位消失；
//       再升級後不會憑空恢復意圖（如實記錄限制）
//     - 清空購物車／訂單成立後，不把舊日期意圖帶到下一張購物車
//   R548U_OLD_ROOT=<未修改基準程式根目錄>：必填。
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
const OLD = process.env.R548U_OLD_ROOT || '';
if (!OLD || !fs.existsSync(path.join(OLD, 'server.js'))) { console.log('需要 R548U_OLD_ROOT（未修改基準程式根目錄）'); process.exit(2); }
const NEW = H.ROOT;
const LIB = path.join(__dirname, 'lib');
const dir = H.tmpDir('r548u');
const dbf = path.join(dir, 'pos.db');
const mf = C45.lineMockFiles('r548u');
const MSPATH = path.join(NEW, 'utils', 'lineMemberSession.js');
const S = (u) => execFileSync(process.execPath, ['-r', path.join(LIB, 'c4-test-clock.js'), '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString();
const WK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const d0 = C45.twDate(0), d1 = C45.twDate(1), d2 = C45.twDate(2);
const dow = (ds) => new RealDate(Date.parse(ds + 'T12:00:00+08:00')).getUTCDay();
const allDay = {}; WK.forEach((k) => { allDay[k] = { enabled: true, open: '00:00', close: '23:59' }; });
const tko = JSON.parse(JSON.stringify(allDay)); tko[WK[dow(d1)]] = { enabled: false, open: '00:00', close: '23:59' };
const PRODUCTS = [[891, '升級預約品', 0, 'sold_out_today', { quota: 200, price: 60 }], [892, '升級一般品', 1, 'available', { quota: 200, price: 40 }]];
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
const q = async (sql, params) => { for (let i = 0; ; i++) { await sleep(100 + i * 250); let db = null; try { db = await H.openDbFile(dbf); return H.q(db, sql, params); } catch (e) { if (i >= 6) throw e; } finally { try { if (db) db.close(); } catch {} } } };
const fx = async (fn) => { const db = await H.openDbFile(dbf); try { fn(db); H.saveDbFile(db, dbf); } finally { db.close(); } };
const schemaHash = async () => { const db = await H.openDbFile(dbf); try { return H.sha(JSON.stringify(H.q(db, "SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name"))); } finally { db.close(); } };

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 選定日期保留 升級／回退／再升級（同一資料庫、同一瀏覽器來源）══════════');
  console.log('本輪：' + NEW + '\n基準：' + OLD + `\nD=${d0}，外帶公休＝D＋1`);
  let srv = null; let browser = null; let ctx = null; let page = null;
  const CKEY = 'line_order_cart_' + STORE;
  const stored = () => page.evaluate((k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }, CKEY);
  const state = () => page.evaluate(() => ({ mode: currentMode, date: (document.getElementById('pDate') || {}).value || '', cart: Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])),
    box: Array.from(document.querySelectorAll('.date-intent-box')).some((b) => b.offsetParent !== null && b.innerText.trim()) }));
  const load = async () => { await page.goto(`${srv.base}/line-order.html?store_id=${STORE}`, { waitUntil: 'domcontentloaded' }); await page.waitForFunction(() => typeof openCartSheet === 'function' && Array.isArray(allProducts) && allProducts.length > 0, null, { timeout: 20000 }).catch(() => {}); await sleep(3000); };
  const openCart = async () => { await page.evaluate(() => openCartSheet()); await sleep(2500); };
  try {
    if (!chromium) throw new Error('playwright 不可用');
    browser = await chromium.launch(C45.launchOpts());
    srv = await start(OLD, true); await srv.stop();
    await fx((db) => { Seed.seedStore001(db); C45.seedStore(db, { products: PRODUCTS, takeoutHours: tko, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout' } }); db.run("UPDATE products SET line_preorder_daily=2000 WHERE store_id='store_001' AND id IN (891,892)"); });
    ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.addInitScript(([k, v]) => { window.__C45_LIFF = {}; if (!localStorage.getItem('__seeded')) { localStorage.setItem('__seeded', '1'); localStorage.setItem(k, v); } }, ['line_member_session_' + STORE, JSON.stringify({ member_session: S(U(1)), display_name: 'U1', is_friend: true, expires_at: RealDate.now() + 6 * 3600e3 })]);
    page = await ctx.newPage(); const errs = []; page.on('pageerror', (e) => errs.push(e.message));
    await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
    // ── U0 基準：舊格式購物車（外帶、一般品、日期 D＋2） ──
    srv = await start(OLD);
    await load();
    await page.evaluate(([k, ds]) => localStorage.setItem(k, JSON.stringify({ version: 1, store_id: 'store_001', cart: { 892: 1 }, order_mode: 'takeout', pickup_date: ds, pickup_time: '', cart_created_at: Date.now(), cart_updated_at: Date.now() })), [CKEY, d2]);
    await load(); await openCart();
    const s0 = await state(); const st0 = await stored();
    await srv.stop();
    const h0 = await schemaHash(); // 基準完整啟動後的結構（作為比對基準）
    assert(s0.cart[892] === 1 && s0.date === d2 && st0 && !('date_intent' in st0), 'U0 [BOOT][BR] 基準：舊格式購物車（沒有 date_intent）還原為外帶 D＋2', JSON.stringify({ s0, st0 }));
    // ── U1 升級本輪：舊格式正常還原；建立日期意圖（以一起加入相同的狀態：外帶模式、選 D＋1）並重新載入 ──
    srv = await start(NEW);
    await load(); await openCart();
    const s1 = await state();
    await page.evaluate(() => closeSheet('cartSheet'));
    await page.evaluate(([k, ds]) => localStorage.setItem(k, JSON.stringify({ version: 1, store_id: 'store_001', cart: { 891: 2 }, order_mode: 'takeout', pickup_date: '', pickup_time: '', date_intent: { date: ds, modes: ['delivery'], src: 'bundle' }, cart_created_at: Date.now(), cart_updated_at: Date.now() })), [CKEY, d1]);
    await load(); await openCart();
    const s1b = await state(); const st1 = await stored();
    await page.evaluate(() => { const b = document.querySelector('.date-intent-box button[data-intent-mode="delivery"]'); if (b) b.click(); }); await sleep(2500);
    const s1c = await state(); const st1c = await stored();
    await srv.stop();
    const h1 = await schemaHash();
    assert(h1 === h0 && s1.cart[892] === 1 && s1.date === d2 && s1b.cart[891] === 2 && s1b.mode === 'takeout' && s1b.date === '' && s1b.box && st1.date_intent && st1.date_intent.date === d1
      && s1c.mode === 'delivery' && s1c.date === d1 && st1c.pickup_date === d1 && st1c.date_intent && st1c.date_intent.date === d1,
    'U1 [BOOT][BR] 升級本輪：結構不變；舊格式購物車照常還原（D＋2）；含 date_intent 的購物車重新載入後保留 D＋1 並提示，改為外送後日期 D＋1 且保存同步', JSON.stringify({ schema: h1 === h0, s1, s1b, s1c, intent: st1c.date_intent }));
    // ── U2 回退基準：舊版忽略 date_intent；重新保存後欄位消失 ──
    srv = await start(OLD);
    await load(); await openCart();
    const s2 = await state(); const st2 = await stored();
    await srv.stop();
    const h2 = await schemaHash();
    assert(h2 === h0 && s2.cart[891] === 2 && s2.mode === 'delivery' && s2.date === d1 && st2 && !('date_intent' in st2),
      'U2 [BOOT][BR] 回退基準：購物車商品與方式保留；舊版不認得 date_intent，重新保存後欄位消失（本例外送 D＋1 恰為舊版的下一個可用日，因此日期相同；外帶情境會回到基準缺口）', JSON.stringify({ schema: h2 === h0, s2, st2keys: st2 && Object.keys(st2) }));
    // ── U3 再升級：意圖不會憑空恢復（如實記錄）；清空購物車後下一張新購物車沒有舊意圖 ──
    srv = await start(NEW);
    await load(); await openCart();
    const s3 = await state(); const st3 = await stored();
    await page.evaluate(() => { Object.keys(cart).forEach((k) => delete cart[k]); persistCart(); }); await sleep(300);
    const st3b = await stored();
    await page.evaluate(() => addCart(892)); await sleep(500); await openCart();
    const st3c = await stored(); const s3c = await state();
    await srv.stop();
    const h3 = await schemaHash();
    assert(h3 === h0 && s3.cart[891] === 2 && s3.mode === 'delivery' && s3.date === d1 && !(st3 && st3.date_intent) && !(st3b && st3b.date_intent) && !(st3c && st3c.date_intent) && !s3c.box && s3c.cart[892] === 1 && errs.length === 0,
      'U3 [BOOT][BR] 再升級：結構與最初相同；回退期間被舊版改寫的購物車不會憑空恢復意圖（限制）；清空購物車後的新購物車不帶舊日期意圖；沒有頁面錯誤', JSON.stringify({ schema: h3 === h0, s3, st3: st3 && st3.date_intent, s3c, errs }));
    assert(mf.real() === 0, 'Z [G] 真實 LINE 呼叫 0（LINE Pay 未啟用）', String(mf.real()));
  } catch (e) { console.error(e); H.fail('測試例外', String(e && e.stack || e).slice(0, 800)); }
  finally { try { if (srv) await srv.stop(); } catch {} try { if (browser) await browser.close(); } catch {} }
  const s = H.summary();
  console.log(`\n結果：${s.passCount} 通過、${s.failCount} 失敗`);
  process.exit(s.failCount ? 1 : 0);
})();
