#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-reopen-login-attempt-upgrade-rollback.js
// R54.4／MBV2-HF1-C6.2 補貨通知再次開啟與登入接續：同一資料庫＋同一瀏覽器來源（同一埠、同一分頁的 localStorage／sessionStorage）
//   基準（RESTOCK_ENTRY_CARD_DETAIL_UI_FIX）→ 修正版 → 回退基準 → 再升級修正版（每一步真實停機與啟動）
//   本輪只改前台 public/line-order.html；不改資料表、設定、購物車保存格式。瀏覽器分頁狀態差異：
//     restock_link_opened_<店> 多一個選用欄位 a（本次開啟識別）與狀態 'pending'；restock_list_pending_<店>、restock_open_<店>_<rt> 多選用欄位 a。
//   核對：舊紀錄（無 a）升級後可讀、同一次延續仍去重；修正版寫入的紀錄（含 a／pending）回退後基準可讀不出錯；
//         本輪缺口在基準存在、修正版消失、回退後恢復、再升級後消失；購物車商品／份數／日期／方式不變；業務資料表不遺失、不重複。
//   R551U_OLD_ROOT=<未修改基準程式根目錄>：必填。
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
const OLD = process.env.R551U_OLD_ROOT || '';
if (!OLD || !fs.existsSync(path.join(OLD, 'server.js'))) { console.log('需要 R551U_OLD_ROOT（未修改基準程式根目錄）'); process.exit(2); }
const NEW = H.ROOT;
const LIB = path.join(__dirname, 'lib');
const dir = H.tmpDir('r551u');
const dbf = path.join(dir, 'pos.db');
const mf = C45.lineMockFiles('r551u');
const MSPATH = path.join(NEW, 'utils', 'lineMemberSession.js');
const S = (u) => execFileSync(process.execPath, ['-r', path.join(LIB, 'c4-test-clock.js'), '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString();
const d1 = C45.twDate(1);
// 991：登記 4 份；992：一般商品
const PRODUCTS = [[991, '升級登記品', 0, 'available', { quota: 200, price: 60 }], [992, '升級一般品', 1, 'available', { quota: 200, price: 40 }]];
const RT = 'r551uTrack0000000001';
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
  console.log('══════════ R54.4／MBV2-HF1-C6.2 補貨通知再次開啟與登入接續 升級／回退／再升級（同一資料庫、同一瀏覽器來源）══════════');
  console.log('修正版：' + NEW + '\n基準：' + OLD);
  let srv = null; let browser = null; let ctx = null; let page = null;
  const CKEY = 'line_order_cart_' + STORE, OKEY = 'restock_link_opened_' + STORE, SKEY = 'line_member_session_' + STORE;
  const u1 = U(1);
  const sessVal = JSON.stringify({ member_session: S(u1), display_name: 'U1', is_friend: true, expires_at: RealDate.now() + 6 * 3600e3 });
  try {
    if (!chromium) throw new Error('playwright 不可用');
    browser = await chromium.launch(C45.launchOpts());
    srv = await start(OLD, true); await srv.stop();
    await fx((db) => { Seed.seedStore001(db); C45.seedStore(db, { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'entry', line_member_allow_skip: '0', line_payment_linepay_enabled: '0' } });
      db.run("UPDATE products SET line_preorder_daily=2000 WHERE store_id='store_001' AND id IN (991,992)");
      const now = new RealDate().toISOString().replace('T', ' ').slice(0, 19);
      db.run(`INSERT INTO restock_notify_batches (batch_uuid, store_id, product_id, product_uuid, product_name_snapshot, fulfillment_mode, supply_date, notice_kind, message_text, link_url, message_hash, status, confirmed_at, completed_at, tracking_id)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ['00000000-0000-4000-9551-00000000a991', STORE, 991, C45.puuid(991), 'snap', 'takeout', C45.twDate(0), 'restock', 'msg', 'https://example.invalid/', 'h991', 'completed', now, now, RT]); });
    ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.addInitScript(() => { window.__C45_LIFF = {}; });
    page = await ctx.newPage(); const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('dialog', (d) => d.accept());
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
    await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
    const linkUrl = () => `${srv.base}/line-order.html?store_id=${STORE}&product_ref=${C45.puuid(991)}&src=restock&rt=${RT}`;
    const pageUrl = () => `${srv.base}/line-order.html?store_id=${STORE}`;
    const ready = async () => { await page.waitForFunction(() => typeof openCartSheet === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {}); await sleep(3500); };
    const go = async (u) => { await page.goto(u, { waitUntil: 'domcontentloaded' }); await ready(); };
    const reload = async () => { await page.reload({ waitUntil: 'domcontentloaded' }); await ready(); };
    const view = () => page.evaluate(([okey, ckey]) => {
      const ov = document.getElementById('demandOverlay');
      let rec = null; try { rec = JSON.parse(sessionStorage.getItem(okey) || 'null'); } catch (e) { rec = 'bad'; }
      let st = null; try { st = JSON.parse(localStorage.getItem(ckey) || 'null'); } catch (e) {}
      return { list: !!(ov && ov.classList.contains('show')) && document.querySelectorAll('#dmList .dm-list-item').length > 0, gate: !!document.getElementById('lineMemberGate'), rec,
        stored: st ? { cart: st.cart, mode: st.order_mode, date: st.pickup_date, time: st.pickup_time } : null };
    }, [OKEY, CKEY]);
    const clicks = async () => { const db = await H.openDbFile(dbf); try { return H.q(db, `SELECT open_key FROM ${CLICKS} WHERE store_id=? AND product_id=991 ORDER BY id`, [STORE]).map((r) => r.open_key); } finally { db.close(); } };
    const login = () => page.evaluate(([k, v]) => localStorage.setItem(k, v), [SKEY, sessVal]);
    const logout = () => page.evaluate((k) => localStorage.removeItem(k), SKEY);
    // 明確再點同一通知 → 進站登入視窗 → 按 LINE 登入（離開本頁）→ 回傳返回網址（尚未導回）
    const retapToGate = async () => {
      await logout(); await page.goto(linkUrl(), { waitUntil: 'domcontentloaded' });
      for (let i = 0; i < 100 && !(await page.evaluate(() => !!document.getElementById('lineMemberGate')).catch(() => false)); i++) await sleep(200);
      await sleep(2500);
      await page.click('#lmgLoginBtn').catch(() => {}); await sleep(800);
      return (await page.evaluate(() => sessionStorage.getItem('__c45_login_redirect') || '')).replace(/^https?:\/\/[^/]+/, '');
    };
    const loginReturn = async (path) => { await login(); await go(srv.base + path); await sleep(1500); return view(); };
    const CART = { 991: 2, 992: 1 };

    // ── U0 基準：業務資料；第一次開啟（已登入）；登出後明確再點＋進站登入返回 → 基準缺口：只剩點餐頁 ──
    srv = await start(OLD);
    const o1 = await C45.pub(srv.base, 'POST', '/api/line-orders', { customer_name: '升級驗收', customer_phone: '0939551100', order_type: 'takeout', pickup_date: d1, pickup_time: '12:00', payment_method: 'cash', items: [{ product_id: 992, qty: 1 }], member_session: S(u1) });
    const r1 = await C45.pub(srv.base, 'POST', '/api/product-demand/register', { member_session: S(u1), product_id: 991, desired_qty: 2, fulfillment_pref: 'any' });
    await go(pageUrl());
    await page.evaluate(([k, c]) => localStorage.setItem(k, JSON.stringify({ version: 1, store_id: 'store_001', cart: c, order_mode: 'takeout', pickup_date: '', pickup_time: '', cart_created_at: Date.now(), cart_updated_at: Date.now() })), [CKEY, CART]);
    await login(); await go(linkUrl()); const v0a = await view();
    const ret0 = await retapToGate(); const v0b = await loginReturn(ret0);
    await srv.stop();
    const pre = await snap(); srv = await start(OLD); await srv.stop(); // 基準自己的啟動正規化（既有）
    const h0 = await schemaHash(); const b0 = await snap(); const c0 = await clicks();
    assert(o1.status < 300 && r1.status < 300 && v0a.list && v0a.rec && v0a.rec.st === 'shown' && !v0a.rec.a && /line_gate_return/.test(ret0) && !v0b.list && c0.length === 1 && v0b.stored && JSON.stringify(v0b.stored.cart) === JSON.stringify(CART),
      'U0 [BOOT][BR][DB] 基準：第一次開啟寫入 st:shown（無 a）；登出後明確再點＋進站登入返回 → 清單未開、開啟紀錄仍只有 1 筆（基準缺口）；購物車不變', JSON.stringify({ o1: o1.status, r1: r1.status, v0a, ret0, v0b, c0, norm: orderColDiff(pre, b0).map((d) => d.k) }));

    // ── U1 修正版：舊紀錄（無 a）可讀；同一次延續（網址帶參數重新整理）不重開；再點＋登入返回 → 開清單、新 open_key；
    //    最後留下「已開始、停在登入視窗」的本次開啟（pending＋a），交給回退後的基準接續 ──
    srv = await start(NEW);
    await page.evaluate((u) => history.replaceState(null, '', u), linkUrl()); await login(); await reload(); const v1a = await view();
    const ret1 = await retapToGate(); const mid1 = await view(); const v1b = await loginReturn(ret1);
    const c1 = await clicks();
    await reload(); const v1c = await view();
    const ret1p = await retapToGate(); const pend = await view();
    await srv.stop();
    const h1 = await schemaHash(); const b1 = await snap();
    assert(h1 === h0 && diffSnap(b0, b1).length === 0 && !v1a.list && mid1.rec && mid1.rec.st === 'pending' && mid1.rec.a && v1b.list && v1b.rec.st === 'shown' && v1b.rec.a === mid1.rec.a && c1.length === 2 && c1[1] !== c1[0] && !v1c.list
      && pend.gate && pend.rec && pend.rec.st === 'pending' && pend.rec.a && pend.rec.a !== mid1.rec.a && JSON.stringify(v1b.stored.cart) === JSON.stringify(CART) && v1b.stored.mode === 'takeout',
      'U1 [BOOT][BR][DB] 修正版：結構與業務資料不變；舊紀錄同一次延續不重開；再點＋登入返回開清單、紀錄為同一 a 的 shown、後端新增 1 筆（新 open_key）；重新整理不重開；新一次點擊停在登入視窗時為 pending（新 a）；購物車不變', JSON.stringify({ schema: h1 === h0, diff: diffSnap(b0, b1), v1a, mid: mid1.rec, v1b, c1, v1c: v1c.list, pend: pend.rec }));

    // ── U2 回退基準：讀取修正版紀錄（pending＋a）接續登入返回 → 基準也能開（pending 不是 shown）；之後已 shown → 再點＋登入又被擋（缺口恢復）──
    srv = await start(OLD);
    const v2a = await loginReturn(ret1p); const c2a = await clicks();
    const ret2 = await retapToGate(); const v2b = await loginReturn(ret2); const c2b = await clicks();
    await srv.stop();
    const h2 = await schemaHash(); const b2 = await snap();
    assert(h2 === h0 && diffSnap(b0, b2).length === 0 && v2a.list && c2a.length === 2 && !v2b.list && c2b.length === 2 && errs.length === 0 && JSON.stringify(v2b.stored.cart) === JSON.stringify(CART),
      'U2 [BOOT][BR][DB] 回退基準：結構與資料不變；修正版留下的 pending＋a 紀錄可讀、登入返回照常開清單（無頁面錯誤），但基準在延續頁沿用前一次 open_key，這次開啟被後端去重（未新增，回退限制）；之後再點＋登入返回又只剩點餐頁（缺口恢復）；購物車不變', JSON.stringify({ schema: h2 === h0, diff: diffSnap(b0, b2), v2a, c2a, v2b, c2b, errs }));

    // ── U3 再升級：基準寫入的 shown（無 a）→ 再點＋登入返回正常開清單、新 open_key；登入回呼重複到達不重開、不重複計數 ──
    srv = await start(NEW);
    const ret3 = await retapToGate(); const v3a = await loginReturn(ret3); const c3a = await clicks();
    const v3b = await loginReturn(ret3); const c3b = await clicks();
    await srv.stop();
    const h3 = await schemaHash(); const b3 = await snap();
    assert(h3 === h0 && diffSnap(b0, b3).length === 0 && v3a.list && v3a.rec.a && c3a.length === 3 && new Set(c3a).size === 3 && !v3b.list && c3b.length === 3 && errs.length === 0 && JSON.stringify(v3b.stored.cart) === JSON.stringify(CART),
      'U3 [BOOT][BR][DB] 再升級：結構與資料仍與最初相同；再點＋登入返回正常開清單、後端新增 1 筆（3 筆識別皆不同）；同一登入回呼重複到達不重開、不重複計數；購物車不變；無頁面錯誤', JSON.stringify({ schema: h3 === h0, diff: diffSnap(b0, b3), v3a, c3a, v3b: v3b.list, c3b, errs }));
    assert(Object.keys(b0).some((k) => /^orders$/.test(k) && b0[k].n >= 1) && Object.keys(b0).some((k) => /^product_demand/.test(k) && b0[k].n >= 1), 'U4 [DB] 比對範圍包含實際資料（訂單 ≥1、補貨登記 ≥1）', JSON.stringify(Object.fromEntries(Object.entries(b0).map(([k, v]) => [k, v.n]))));
    assert(mf.real() === 0, 'Z [G] 真實 LINE 呼叫 0（LINE Pay 未啟用）', String(mf.real()));
  } catch (e) { console.error(e); H.fail('測試例外', String(e && e.stack || e).slice(0, 800)); }
  finally { try { if (srv) await srv.stop(); } catch {} try { if (browser) await browser.close(); } catch {} }
  const s = H.summary();
  console.log(`\n結果：${s.passCount} 通過、${s.failCount} 失敗`);
  process.exit(s.failCount ? 1 : 0);
})();
