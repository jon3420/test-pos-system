#!/usr/bin/env node
// scripts/perf-r54-4-mbv2-hf1-c6-2-preorder-customer-compact-layout-open.js
// R54.4／MBV2-HF1-C6.2 PREORDER_CUSTOMER_STATUS_COMPACT_LAYOUT —— 基準／候選「交錯」開啟量測（診斷用，不計入通過數）。
//   PCC_BASE_ROOT：未修改基準程式樹（必填）；PCC_CAND_ROOT：候選程式樹（預設＝本腳本所在程式樹）
//   兩版伺服器同時啟動，各自使用「同一份種子資料庫」的獨立副本、同一個測試時鐘；每一輪依 A→B／B→A 交替量測，降低順序與機器狀態偏差。
//   情境：S1 無購物車、非會員；S2 購物車 4 份且原選日期已截止待重選（S__78413826 的情境）。皆為外帶／外送「提前 1 天 18:28」、12/7 15:54。
//   量測：起點＝page.goto（導航開始，performance.now 0）；終點＝第一張 .prod-card 出現的第一個 animation frame；
//         第一張商品卡、分類列在頁面中的頂端位置（CSS px）；導航後 3 秒內送往本機伺服器的請求數。本機 HTTP、無網路延遲、同一台機器。
// 環境變數：PCC_ROUNDS（預設 12）、PCC_RESULT_FILE
'use strict';
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const H = require('./lib/mbv2-harness');
const C45 = require('./lib/c45-common');
const { chromium } = require('playwright');
const LIB = path.join(__dirname, 'lib');
const PC_CLOCK = path.join(LIB, 'pc-test-clock.js');
const BASE = process.env.PCC_BASE_ROOT ? path.resolve(process.env.PCC_BASE_ROOT) : null;
const CAND = path.resolve(process.env.PCC_CAND_ROOT || H.ROOT);
if (!BASE || !fs.existsSync(path.join(BASE, 'server.js'))) { console.error('PCC_BASE_ROOT 必須指向未修改基準程式樹'); process.exit(2); }
const ROUNDS = Math.max(2, Number(process.env.PCC_ROUNDS || 12));
const RealDate = Date; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STORE = 'store_001';
const CF = path.join(H.tmpDir('pccperf-clock'), 'clock.json');
const OFFSET = Date.parse('2026-12-07T15:54:00+08:00') - RealDate.now();
fs.writeFileSync(CF, JSON.stringify({ offset_ms: OFFSET }));
const fakeNow = () => RealDate.now() + OFFSET;
const freePort = () => new Promise((resolve) => { const sv = require('net').createServer(); sv.listen(0, () => { const p = sv.address().port; sv.close(() => resolve(p)); }); });
async function start(root, dbPath) {
  const port = await freePort();
  const env = { ...process.env, PORT: String(port), POS_DB_PATH: dbPath, MIGRATION_TMP_DIR: path.join(path.dirname(dbPath), 'uploads'), PC_CLOCK_FILE: CF, TZ: 'Asia/Taipei' };
  delete env.DB_PATH;
  const proc = spawn(process.execPath, ['-r', PC_CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), 'server.js'], { cwd: root, env, stdio: ['ignore', 'ignore', 'ignore'] });
  const base = `http://127.0.0.1:${port}`;
  for (const dl = Date.now() + 30000; Date.now() < dl;) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} await sleep(150); }
  return { proc, base, stop: () => new Promise((r) => { proc.once('exit', r); proc.kill('SIGTERM'); }) };
}
(async () => {
  const seed = (db) => {
    const set = (k, v) => db.run('INSERT OR REPLACE INTO settings (store_id,key,value) VALUES (?,?,?)', [STORE, k, String(v)]);
    set('shop_address', '測試市測試區測試路 1 號');
    const to = {}; ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'].forEach((k) => { to[k] = { enabled: true, open: '15:50', close: '22:00' }; }); to.sun = { enabled: false, open: '15:50', close: '22:00' };
    const dl = {}; ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].forEach((k) => { dl[k] = { enabled: true, open: '11:00', close: '22:00' }; });
    set('takeout_business_hours', JSON.stringify(to)); set('delivery_business_hours', JSON.stringify(dl));
    for (const m of ['takeout', 'delivery']) { set(`${m}_preorder_cutoff_enabled`, '1'); set(`${m}_preorder_cutoff_days_before`, '1'); set(`${m}_preorder_cutoff_time`, '18:28'); }
    set('takeout_cutoff_time', '20:15'); set('delivery_cutoff_time', '20:15'); set('line_preorder_days_limit', '14');
  };
  const C = await C45.boot('pccperf', { products: [[701, '測試脆豬腰', 0, 'available', { quota: 50 }], [702, '測試鳳爪', 1, 'available', { quota: 50 }]], members: 2, seed, env: { __nodeArgs: ['-r', PC_CLOCK], PC_CLOCK_FILE: CF, TZ: 'Asia/Taipei' } });
  await C.s.stop();
  const dir = H.tmpDir('pccperf-db'); const dbA = path.join(dir, 'a', 'pos.db'), dbB = path.join(dir, 'b', 'pos.db');
  fs.mkdirSync(path.dirname(dbA), { recursive: true }); fs.mkdirSync(path.dirname(dbB), { recursive: true });
  fs.copyFileSync(C.dbf, dbA); fs.copyFileSync(C.dbf, dbB);
  const S = { base: await start(BASE, dbA), cand: await start(CAND, dbB) };
  const browser = await chromium.launch(C45.launchOpts());
  const cart = JSON.stringify({ version: 1, store_id: STORE, cart_created_at: fakeNow(), cart_updated_at: fakeNow(), cart: { 701: 4 }, order_mode: 'takeout', customer: { name: 't', phone: '0912345678' }, coupon_code: '', pickup_date: '2026-12-07', pickup_time: '16:30', payment_method: 'cash', order_note: '' });
  async function measure(side, scen) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await context.addInitScript(([off, cv]) => { window.__C45_LIFF = {}; window.__C54_POLL_MS = 600000; const RD = Date; class D extends RD { constructor(...a) { if (a.length === 0) super(RD.now() + off); else super(...a); } static now() { return RD.now() + off; } } window.Date = D;
      try { if (cv && !sessionStorage.getItem('__s')) { sessionStorage.setItem('__s', '1'); localStorage.setItem('line_order_cart_store_001', cv); } } catch (e) {} }, [OFFSET, scen === 'S2' ? cart : '']);
    const page = await context.newPage(); let n = 0; const base = S[side].base;
    await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: C45.FAKE_LIFF_SDK }));
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
    page.on('request', (r) => { if (r.url().startsWith(base)) n++; });
    await page.goto(`${base}/line-order.html?store_id=${STORE}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => { if (!document.querySelector('.prod-card')) return false; if (!window.__f) window.__f = performance.now(); return true; }, null, { timeout: 20000, polling: 'raf' });
    await sleep(3000);
    const m = await page.evaluate(() => ({ firstMs: Math.round(window.__f), firstCardTop: Math.round(document.querySelector('.prod-card').getBoundingClientRect().top + scrollY), catBarTop: Math.round(document.getElementById('catBar').getBoundingClientRect().top + scrollY),
      dcl: Math.round(performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd) }));
    await context.close();
    return { ...m, requests: n };
  }
  const out = { base: BASE, cand: CAND, rounds: ROUNDS, started: new RealDate().toISOString(), S1: { base: [], cand: [] }, S2: { base: [], cand: [] } };
  for (let i = 0; i < 2; i++) { await measure('base', 'S1'); await measure('cand', 'S1'); } // 暖機（不計）
  for (let i = 0; i < ROUNDS; i++) {
    const order = i % 2 ? ['cand', 'base'] : ['base', 'cand'];
    for (const scen of ['S1', 'S2']) for (const side of order) out[scen][side].push(await measure(side, scen));
  }
  const stat = (arr, k) => { const a = arr.map((x) => x[k]).sort((x, y) => x - y); const q = (p) => a[Math.min(a.length - 1, Math.floor(p * (a.length - 1) + 0.5))]; return { median: q(0.5), p25: q(0.25), p75: q(0.75), min: a[0], max: a[a.length - 1] }; };
  out.summary = {};
  for (const scen of ['S1', 'S2']) { out.summary[scen] = {}; for (const side of ['base', 'cand']) { out.summary[scen][side] = {}; for (const k of ['firstMs', 'dcl', 'firstCardTop', 'catBarTop', 'requests']) out.summary[scen][side][k] = stat(out[scen][side], k); } }
  out.finished = new RealDate().toISOString();
  console.log(JSON.stringify(out.summary, null, 1));
  if (process.env.PCC_RESULT_FILE) fs.writeFileSync(process.env.PCC_RESULT_FILE, JSON.stringify(out, null, 1));
  await browser.close(); await S.base.stop(); await S.cand.stop();
})().catch((e) => { console.error(e); process.exit(2); });
