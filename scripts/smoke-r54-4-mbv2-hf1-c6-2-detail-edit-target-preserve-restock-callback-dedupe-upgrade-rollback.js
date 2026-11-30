#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-detail-edit-target-preserve-restock-callback-dedupe-upgrade-rollback.js
// R54.4／MBV2-HF1-C6.2 編輯目標份數保留＋回呼去重：同一資料庫＋同一瀏覽器來源（同一埠、同一分頁）
//   基準（DETAIL_CART_QTY_SYNC_RESTOCK_LIFF_RESUME_FIX）→ 修正版 → 回退基準 → 再升級修正版（每一步真實停機與啟動）
//   另核對：未確認的目標份數不跨版本提交；同一分頁中新舊格式的回呼去重紀錄互不永久阻擋（回退限制見斷言說明）。
//   核對：資料表結構不變；訂單、付款、補貨登記、通知資料不遺失、不重複（只多本腳本刻意產生的開啟紀錄）；
//         購物車 3 份不會變成 6 份或遺失；修正版未確認的詳情調整不跨版本提交；不新增瀏覽器儲存鍵（診斷紀錄除外，見下）；
//         缺口在基準存在、修正版消失、回退後恢復、再升級後消失；前台無 JavaScript 錯誤；外部呼叫 0 次。
//   修正版只在「補貨通知相關頁面」新增一個本機診斷鍵 restock_link_diag_hist_<店別>（只有原因碼；回退後被基準忽略）。
//   LINE SDK 為測試替身（回呼頁不導向模式）；不是真機。
//   R591U_OLD_ROOT=<未修改基準程式根目錄>：必填。
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const RealDate = Date;
const TP = (h, m) => { const now = RealDate.now(); const tp = new Date(now + 8 * 3600e3); const cur = tp.getUTCHours() * 3600e3 + tp.getUTCMinutes() * 60e3 + tp.getUTCSeconds() * 1e3 + tp.getUTCMilliseconds(); return String(h * 3600e3 + m * 60e3 - cur); };
if (process.env.C4_CLOCK_OFFSET_MS === undefined) process.env.C4_CLOCK_OFFSET_MS = TP(11, 0);
const OFF = Number(process.env.C4_CLOCK_OFFSET_MS || 0);
require('./lib/c4-test-clock');
const C45 = require('./lib/c45-common');
const Seed = require('./lib/mbv2-seed');
const { H, STORE, U, sleep } = C45;
const { assert } = H;
let chromium = null; try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }
const OLD = process.env.R591U_OLD_ROOT || '';
if (!OLD || !fs.existsSync(path.join(OLD, 'server.js'))) { console.log('❌ 需要 R591U_OLD_ROOT（未修改基準程式根目錄）'); process.exit(2); }
const NEW = H.ROOT;
const LIB = path.join(__dirname, 'lib');
const dir = H.tmpDir('r591u');
const dbf = path.join(dir, 'pos.db');
const mf = C45.lineMockFiles('r591u');
const MSPATH = path.join(NEW, 'utils', 'lineMemberSession.js');
const S = (u) => execFileSync(process.execPath, ['-r', path.join(LIB, 'c4-test-clock.js'), '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString();
const d1 = C45.twDate(1);
const PRODUCTS = [[991, '升級豬心', 0, 'available', { quota: 100, price: 80 }], [993, '升級毛豆', 1, 'available', { quota: 200, price: 40 }]];
const RT = 'r591uTrack000000001';
const SDK2 = `(function(){ var cfg=window.__R590_LIFF||{};
  window.liff={ init:function(){ var u=new URL(location.href); var st=u.searchParams.get('liff.state'); var cb=u.searchParams.has('code')||u.searchParams.has('liffClientId');
      if(st!==null && !cb){ u.searchParams.delete('liff.state'); var qi=st.indexOf('?'); if(qi>=0){ new URLSearchParams(st.slice(qi+1)).forEach(function(v,k){ if(!u.searchParams.has(k)) u.searchParams.append(k,v); }); } var t=u.toString(); return new Promise(function(r){ r(); setTimeout(function(){ location.replace(t); },40); }); }
      return Promise.resolve(); },
    ready:Promise.resolve(), isLoggedIn:function(){ return false; }, isInClient:function(){ return true; }, getIDToken:function(){ return null; }, getAccessToken:function(){ return null; },
    getProfile:async function(){ return {}; }, getFriendship:async function(){ return { friendFlag:true }; }, requestFriendship:async function(){ return {}; },
    login:function(){}, logout:function(){}, openWindow:function(){}, getOS:function(){ return 'web'; }, getLanguage:function(){ return 'zh-TW'; }, getContext:function(){ return {}; }, isApiAvailable:function(){ return true; } }; })();`;
let port = 0;
async function start(root, noLogin) {
  if (!port) { const net = require('net'); port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); }); }
  const args = ['-r', path.join(LIB, 'c4-test-clock.js'), '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), 'server.js'];
  const env = { ...process.env, PORT: String(port), POS_DB_PATH: dbf, MIGRATION_TMP_DIR: path.join(dir, 'uploads'), C4_CLOCK_OFFSET_MS: String(OFF), GOOGLE_MAPS_SERVER_KEY: 'test-only-key', TZ: 'Asia/Taipei',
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
const WATCH = /^(orders|order_|payment|line_pay|linepay|product_demand|restock_|idempot|retry|notification|line_notify|member|products$|settings$)/i;
const snap = async () => { const db = await H.openDbFile(dbf); try {
  const tabs = H.q(db, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((r) => r.name);
  const out = {}; for (const t of tabs) { if (!WATCH.test(t) || t === 'product_demand_sweep_cursors') continue; let rows = H.q(db, `SELECT * FROM "${t}"`); if (t === 'products') rows = rows.filter((r) => r.store_id === STORE && (r.id === 991 || r.id === 993)).map((r) => ({ id: r.id, sale_status: r.sale_status })); if (t === 'settings') rows = rows.filter((r) => r.store_id === STORE).map((r) => [r.key, r.value]).sort(); out[t] = { n: rows.length, h: H.sha(JSON.stringify(rows)) }; }
  return out; } finally { db.close(); } };
const diffSnap = (a, b) => Object.keys({ ...a, ...b }).filter((k) => !a[k] || !b[k] || a[k].n !== b[k].n || a[k].h !== b[k].h);
const count = async (t) => { const db = await H.openDbFile(dbf); try { return H.q1(db, `SELECT COUNT(*) AS n FROM "${t}"`).n; } finally { db.close(); } };

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 詳情總份數同步＋通知接續 升級／回退／再升級（同一資料庫、同一瀏覽器來源）══════════');
  console.log('修正版：' + NEW + '\n基準：' + OLD);
  let srv = null; let browser = null; let ctx = null; let page = null;
  const CKEY = 'line_order_cart_' + STORE, SKEY = 'line_member_session_' + STORE;
  const u1 = U(1);
  const sessVal = JSON.stringify({ member_session: S(u1), display_name: 'U1', is_friend: true, expires_at: RealDate.now() + OFF + 6 * 3600e3 });
  const errs = []; let ext = 0; let cbN = 0;
  try {
    if (!chromium) throw new Error('playwright 不可用');
    browser = await chromium.launch(C45.launchOpts());
    srv = await start(OLD, true); await srv.stop();
    await fx((db) => { Seed.seedStore001(db); C45.seedStore(db, { products: PRODUCTS, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout', line_payment_linepay_enabled: '0' } });
      const now = new RealDate(RealDate.now() + OFF).toISOString().replace('T', ' ').slice(0, 19);
      db.run(`INSERT INTO restock_notify_batches (batch_uuid, store_id, product_id, product_uuid, product_name_snapshot, fulfillment_mode, supply_date, notice_kind, message_text, link_url, message_hash, status, confirmed_at, completed_at, tracking_id)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ['00000000-0000-4000-9591-000000000991', STORE, 991, C45.puuid(991), 'snap', 'takeout', d1, 'restock', 'msg', 'https://example.invalid/', 'h591u', 'completed', now, now, RT]); });
    ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await ctx.addInitScript((off) => { if (!off) return; const RD = Date; class Dd extends RD { constructor(...a) { if (a.length === 0) super(RD.now() + off); else super(...a); } static now() { return RD.now() + off; } } window.Date = Dd; }, OFF);
    page = await ctx.newPage(); page.on('pageerror', (e) => errs.push(e.message)); page.on('dialog', (d) => d.accept());
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => { ext++; return route.abort(); });
    await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: SDK2 }));
    let capFlag = false; // 菜單回應替身：開啟時 991 今日最多 3 份
    await page.route(/\/api\/line-menu(\?|$)/, async (route) => { if (!capFlag) return route.continue(); const resp = await route.fetch(); let body = await resp.text();
      try { const j = JSON.parse(body); (j.data.products || []).forEach((p) => { if (Number(p.id) === 991) p.line_quota = Object.assign({}, p.line_quota || {}, { hasQuota: true, remaining: 3 }); }); body = JSON.stringify(j); } catch (e) {} return route.fulfill({ response: resp, body }); });
    const pageUrl = () => `${srv.base}/line-order.html?store_id=${STORE}`;
    const cbUrl = () => `${srv.base}/line-order.html?store_id=${STORE}&code=UPGCODE${++cbN}x&liffClientId=2000000000&liff.state=` + encodeURIComponent(`?store_id=${STORE}&product_ref=${C45.puuid(991)}&src=restock&m=takeout&d=${d1}&rt=${RT}`);
    const ready = async () => { await page.waitForFunction(() => typeof openProductDetail === 'function' && Array.isArray(allProducts) && allProducts.length > 0 && document.querySelectorAll('.prod-card').length > 0, null, { timeout: 20000 }).catch(() => {}); await sleep(2000); };
    const go = async () => { await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' }); await ready(); };
    const det = () => page.evaluate(() => { const ov = document.querySelector('.pdm-overlay.pdm-open'); if (!ov) return { open: false }; return { open: true, qty: Number((ov.querySelector('.pdm-qty-num') || {}).textContent), label: ((ov.querySelector('.pdm-add-btn') || {}).textContent || '').trim() }; });
    const openD = async (id) => { await page.evaluate(() => { try { ProductDetailModal.close(); } catch (e) {} }); await page.click(`#pc-${id} .prod-name`).catch(() => {}); await sleep(600); return det(); };
    const state = async () => {
      const st = await page.evaluate((k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return 'bad'; } }, CKEY);
      const mem = await page.evaluate(() => Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])));
      const keys = await page.evaluate(() => ({ ls: Object.keys(localStorage).sort(), ss: Object.keys(sessionStorage).sort() }));
      return { cart: st && st !== 'bad' ? st.cart : st, mem, keys };
    };
    const listShown = async (ms) => { const t0 = RealDate.now(); while (RealDate.now() - t0 < ms) { const v = await page.evaluate(() => { const o = document.getElementById('demandOverlay'); return !!(o && o.classList.contains('show') && document.getElementById('dmRestockBadge')); }); if (v) return true; await sleep(200); } return false; };
    const CART = { 991: 3, 993: 1 };

    const editDraft = async () => { // 購物車 3 → 詳情調為 4（未確認）→ 最新額度 3 → 實際背景刷新
      await page.evaluate(() => { try { ProductDetailModal.close(); } catch (e) {} });
      await page.click('#pc-991 .prod-name').catch(() => {}); await sleep(700);
      await page.click('.pdm-overlay.pdm-open .pdm-plus').catch(() => {}); await sleep(150);
      capFlag = true; await page.evaluate(async () => { await _c62RefreshMenuForAdd(991, 4000); await _pdReloadMine(); }); await sleep(800);
      const d = await det(); capFlag = false; await page.evaluate(() => ProductDetailModal.close()); return d; };
    const cbOpen = async () => { await page.goto(cbUrl(), { waitUntil: 'domcontentloaded' }); await ready(); const r = await listShown(9000); await sleep(1500); return r; };

    // ── U0 基準 ──
    srv = await start(OLD);
    const o1 = await C45.pub(srv.base, 'POST', '/api/line-orders', { customer_name: '升級驗收', customer_phone: '0939591100', order_type: 'takeout', pickup_date: d1, pickup_time: '12:00', payment_method: 'cash', items: [{ product_id: 993, qty: 1 }], member_session: S(u1) });
    const r1 = await C45.pub(srv.base, 'POST', '/api/product-demand/register', { member_session: S(u1), product_id: 991, desired_qty: 5, fulfillment_pref: 'any' });
    await page.goto(pageUrl(), { waitUntil: 'domcontentloaded' });
    await page.evaluate(([k, c, sk, sv]) => { localStorage.setItem(k, JSON.stringify({ version: 1, store_id: 'store_001', cart: c, order_mode: 'takeout', pickup_date: '', pickup_time: '', cart_created_at: Date.now(), cart_updated_at: Date.now() })); localStorage.setItem(sk, sv); }, [CKEY, CART, SKEY, sessVal]);
    await go(); const s0 = await state();
    const e0 = await editDraft();
    const l0a = await cbOpen(); const l0b = await cbOpen(); // state 缺少：第一次開、第二個不同回呼被舊識別擋住（缺口）
    await go(); const s0b = await state(); await srv.stop();
    // 基準自身的啟動正規化（上一輪已記錄：既有訂單在下一次啟動時被正規化）——先吸收再取快照
    const pre = await snap(); srv = await start(OLD); await srv.stop();
    const h0 = await schemaHash(); const b0 = await snap(); const norm = diffSnap(pre, b0); const c0 = await count('restock_notify_clicks');
    assert(o1.status < 300 && r1.status < 300 && JSON.stringify(s0.cart) === JSON.stringify(CART) && e0.qty === 3 && l0a && !l0b && JSON.stringify(s0b.cart) === JSON.stringify(CART),
      'U0 [BOOT][BR][DB] 基準：購物車 豬心 3／毛豆 1；調為 4 後背景刷新上限 3 → 詳情被改回 3（缺口 A）；state 缺少時第一個回呼開清單、第二個不同回呼不開（缺口 B）', JSON.stringify({ o1: o1.status, r1: r1.status, e0, l0a, l0b, c0, norm }));

    // ── U1 修正版（同一分頁留有基準格式的去重紀錄）──
    srv = await start(NEW); await go(); const s1 = await state();
    const e1 = await editDraft();
    const l1 = await cbOpen(); const l1dup = await (async () => { await page.goto(page.url(), { waitUntil: 'domcontentloaded' }); await ready(); return listShown(5000); })();
    await go(); const s1b = await state(); await srv.stop();
    const h1 = await schemaHash(); const b1 = await snap(); const c1 = await count('restock_notify_clicks'); const d1x = diffSnap(b0, b1);
    assert(h1 === h0 && d1x.every((t) => t === 'restock_notify_clicks') && c1 === c0 + 1 && JSON.stringify(s1.cart) === JSON.stringify(CART) && e1.qty === 4 && /無法更新為 4 份/.test(e1.label) && l1 && !l1dup && JSON.stringify(s1b.cart) === JSON.stringify(CART),
      'U1 [BOOT][BR][DB] 修正版：結構不變；基準格式的去重紀錄不擋新回呼（開清單、多 1 筆開啟）、重新整理不重開；草稿 4 在上限 3 時保留且不可提交；購物車仍 3', JSON.stringify({ d: d1x, c0, c1, e1, l1, l1dup, s1b: s1b.cart }));

    // ── U2 回退 ──
    srv = await start(OLD); await go(); const s2 = await state();
    const l2a = await cbOpen(); const l2b = await cbOpen();
    await go(); await srv.stop();
    const h2 = await schemaHash(); const b2 = await snap(); const c2 = await count('restock_notify_clicks'); const d2x = diffSnap(b1, b2);
    assert(h2 === h0 && d2x.every((t) => t === 'restock_notify_clicks') && c2 === c1 + 1 && JSON.stringify(s2.cart) === JSON.stringify(CART) && JSON.stringify(s2.mem) === JSON.stringify(CART) && l2a && !l2b,
      'U2 [BOOT][BR][DB] 回退基準：結構、業務資料不變；購物車仍 3／1（修正版未確認的 4 未提交）；修正版格式的紀錄不擋基準第一個回呼（多 1 筆），但基準的固定識別缺口恢復（第二個不同回呼不開）', JSON.stringify({ d: d2x, c1, c2, s2: s2.cart, l2a, l2b }));

    // ── U3 再升級 ──
    srv = await start(NEW); await go(); const s3 = await state();
    const l3 = await cbOpen(); await go();
    await page.click('#pc-991 .prod-name').catch(() => {}); await sleep(700);
    await page.click('.pdm-overlay.pdm-open .pdm-plus').catch(() => {}); await sleep(150);
    await page.click('.pdm-overlay.pdm-open .pdm-add-btn').catch(() => {}); await sleep(3500);
    const s3b = await state(); await srv.stop();
    const h3 = await schemaHash(); const b3 = await snap(); const c3 = await count('restock_notify_clicks'); const d3x = diffSnap(b2, b3);
    const adds = await (async () => { const db = await H.openDbFile(dbf); try { return H.q(db, 'SELECT product_id, quantity FROM restock_notify_cart_adds ORDER BY id'); } finally { db.close(); } })();
    assert(h3 === h0 && d3x.every((t) => t === 'restock_notify_clicks' || t === 'restock_notify_cart_adds') && c3 === c2 + 1 && adds.every((a) => a.product_id === 991 && a.quantity === 1) && JSON.stringify(s3.cart) === JSON.stringify(CART) && l3 && s3b.mem[991] === 4 && s3b.cart[991] === 4 && s3b.mem[993] === 1,
      'U3 [BOOT][BR][DB] 再升級：基準格式紀錄不擋新回呼（多 1 筆）；詳情 3→4 確認後購物車 4（不是 6／7），通知歸因加購數量為差額 1；其他資料不變', JSON.stringify({ d: d3x, c2, c3, adds, s3: s3.cart, l3, s3b: s3b.cart }));
    srv = null;
  } catch (e) { assert(false, '（升級回退例外）', String(e && e.stack || e).split('\n').slice(0, 5).join(' | ')); }
  finally { try { if (srv) await srv.stop(); } catch {} try { if (browser) await browser.close(); } catch {} }
  assert(errs.length === 0, 'UZ [BR] 各版本前台沒有 JavaScript 錯誤', JSON.stringify(errs.slice(0, 5)));
  assert(mf.real() === 0, 'UX 外部呼叫：真實 LINE 0 次（外部主機皆被攔截：' + ext + ' 次）', JSON.stringify({ line: mf.real(), ext }));
  const sm = H.summary();
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R590U_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
