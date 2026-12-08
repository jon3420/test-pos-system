#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-business-light-shipping-image-data-preservation.js
// R54.4／MBV2-HF1-C6.2 BUSINESS_STATUS_LIGHT_SHIPPING_IMAGE_UPLOAD —— 升級／回退與 MBV2 搬家的資料保留驗收（跨版本，同一個隔離資料庫）。
//   BLS_BASE_ROOT：R3 交付（未修改）程式樹（必填）；BLS_CAND_ROOT：候選版程式樹（預設＝本腳本所在程式樹）
//   A. 原資料庫不變、只換程式：R3 → 候選 → 回退 R3 → 再升級候選（同一個資料庫檔），商品（含 image／line_image_url／shipping_image_url）、
//      設定、營業行事曆逐列比對；宅配顧客 API 的圖片來源在每一步都正確。
//   B. 上傳圖片檔：依既有部署方式保留 public/uploads/（本測試以「複製到新程式目錄」模擬保留），升級後網址可讀；未保留時會 404（風險佐證）。
//   C. MBV2 完整匯出 → 匯入「另一個全新程式目錄」的空資料庫：shipping_image_url（含沿用＝空值）與主圖網址原樣保留（B1，網址）；
//      只匯入 JSON 時圖片檔不在，另外恢復 public/uploads/ 後圖片位元組相同（B2，檔案）。
// 標籤：G＝資料保留（本輪不得破壞）｜D＝風險佐證（不計入通過數）
// 安全：暫存 SQLite、本機埠；LINE 由 c4-line-mock 程序內攔截（真實呼叫必須 0）；不讀取正式憑證、不部署。
'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');
const H = require('./lib/mbv2-harness');
const C45 = require('./lib/c45-common');
const Seed = require('./lib/mbv2-seed');

const LIB = path.join(__dirname, 'lib');
const PC_CLOCK = path.join(LIB, 'pc-test-clock.js');
const BASE = process.env.BLS_BASE_ROOT ? path.resolve(process.env.BLS_BASE_ROOT) : null;
const CAND = path.resolve(process.env.BLS_CAND_ROOT || H.ROOT);
const OUT = process.env.BLS_RESULT_FILE || '';
if (!BASE || !fs.existsSync(path.join(BASE, 'server.js'))) { console.error('BLS_BASE_ROOT 必須指向 R3 程式樹'); process.exit(2); }
const RealDate = Date;
const freePort = () => new Promise((resolve) => { const sv = require('net').createServer(); sv.listen(0, () => { const p = sv.address().port; sv.close(() => resolve(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STORE = 'store_001';
const CF = path.join(H.tmpDir('blsdp-clock'), 'clock.json');
fs.writeFileSync(CF, JSON.stringify({ offset_ms: Date.parse('2026-12-08T12:00:00+08:00') - RealDate.now() }));
const mf = C45.lineMockFiles('blsdp');
const P1 = 701, P2 = 702, P3 = 703;
const PNG1 = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8cfc0000003010100c9fe92ef0000000049454e44ae426082', 'hex');

const RESULTS = [];
function rec(id, label, ok, name, detail) {
  RESULTS.push({ id, label, ok: !!ok, name, detail: detail === undefined ? '' : (typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 2000) });
  console.log(`  ${ok ? '✅' : '❌'} [${label}] ${id} ${name}${ok ? '' : '\n       ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 900)}`);
}
async function step(id, label, name, fn) {
  try { const r = await fn(); rec(id, label, r && r.ok, name, r && r.detail); }
  catch (e) { rec(id, label, false, name + '（例外）', String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); }
}
const TABLES = ['products', 'settings', 'store_business_calendar', 'categories'];
async function snapshot(dbf, tables = TABLES) {
  await sleep(200);
  const db = await H.openDbFile(dbf);
  try {
    const out = {};
    for (const t of tables) {
      let rows = null; try { rows = H.q(db, `SELECT * FROM ${t} ORDER BY rowid`); } catch { rows = null; }
      out[t] = rows == null ? null : { n: rows.length, h: crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex').slice(0, 16) };
    }
    out.img = H.q(db, 'SELECT id, image, line_image_url, shipping_image_url FROM products WHERE store_id=? ORDER BY id', [STORE]);
    return out;
  } finally { db.close(); }
}
const diffSnap = (a, b) => Object.keys(a).filter((t) => JSON.stringify(a[t]) !== JSON.stringify(b[t]));
function env(extra = {}) {
  return { ...process.env, TZ: 'Asia/Taipei', PC_CLOCK_FILE: CF, GOOGLE_MAPS_SERVER_KEY: 'test-only-key',
    HF1C3_PUSH_COUNT_FILE: mf.push, C4_LINE_MOCK_CTRL: mf.ctrl, C4_LINE_MOCK_STATE: mf.state, C4_LINE_MOCK_LOG: mf.log, ...extra };
}
async function startAt(root, dbf, port, noLogin) {
  const e = env({ PORT: String(port), POS_DB_PATH: dbf, MIGRATION_TMP_DIR: path.join(path.dirname(dbf), 'mig-tmp') }); delete e.DB_PATH;
  const proc = spawn(process.execPath, ['-r', PC_CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), 'server.js'], { cwd: root, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 300; i++) { try { const r = await fetch(base + '/api/health'); if (r.ok) break; } catch {} if (proc.exitCode != null) throw new Error('server exited ' + log.slice(-2000)); await sleep(100); }
  const S = { proc, base, root, port, dbf, log: () => log, stop: () => new Promise((res) => { if (proc.exitCode != null || proc.signalCode != null) return res(); proc.once('exit', res); proc.kill('SIGTERM'); setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} }, 4000); }) };
  if (!noLogin) S.tok = await H.login(base, STORE, 'pw001');
  return S;
}
async function freshDb(tag, root) {
  const dir = H.tmpDir(tag); const dbf = path.join(dir, 'pos.db');
  const port = await freePort();
  const s = await startAt(root, dbf, port, true); await s.stop();
  const db = await H.openDbFile(dbf); Seed.seedStore001(db);
  const set = (k, v) => db.run('INSERT OR REPLACE INTO settings (store_id,key,value) VALUES (?,?,?)', [STORE, k, String(v)]);
  set('shipping_enabled', '1'); set('line_ordering_enabled', '1');
  for (const [id, name] of [[P1, '保留測試甲'], [P2, '保留測試乙'], [P3, '保留測試丙']]) {
    db.run(`INSERT OR REPLACE INTO products (id,store_id,name,category,price,enabled,show_on_line,sale_status,sort_order) VALUES (?,?,?,?,?,1,1,'available',?)`, [id, STORE, name, '飯類', 100, id]);
    try { db.run('UPDATE products SET shipping_enabled=1 WHERE id=? AND store_id=?', [id, STORE]); } catch {}
  }
  H.saveDbFile(db, dbf); db.close();
  return { dbf, port };
}
const adm = (S, m, p, b) => H.api(S.base, S.tok, m, p, b);
const up = async (S) => (await adm(S, 'POST', '/api/uploads/image', { image_base64: 'data:image/png;base64,' + PNG1.toString('base64') })).json.url;
const shipImgs = async (S) => { const r = await C45.pub(S.base, 'GET', '/api/line-shipping/shop'); const d = (r.json && r.json.data) || {}; const m = {}; [...(d.products || []), ...(d.upsell_products || [])].forEach((p) => { m[p.id] = p.image; }); return m; };
// 伺服器對不存在的路徑會回傳後台首頁（SPA fallback，HTTP 200 text/html），所以以「200＋image/*」才算圖片可讀取
const fileSt = async (S, u) => { try { const r = await fetch(S.base + u); const ct = r.headers.get('content-type') || ''; return r.status === 200 && /^image\//.test(ct) ? 200 : (r.status === 200 ? 'html-fallback' : r.status); } catch { return 0; } };
const copyUploads = (from, to, names) => { const a = path.join(from, 'public', 'uploads'), b = path.join(to, 'public', 'uploads'); fs.mkdirSync(b, { recursive: true }); names.forEach((n) => fs.copyFileSync(path.join(a, n), path.join(b, n))); };
const fname = (u) => String(u).replace(/^\/uploads\//, '');

(async () => {
  const started = new RealDate().toISOString();
  console.log('══════════ 營業燈號／宅配圖片 — 升級／回退／搬家資料保留 ══════════');
  console.log('R3：' + BASE + '\n候選：' + CAND);
  const running = [];
  const stopAll = async () => { for (const s of running) { try { await s.stop(); } catch {} } running.length = 0; };
  try {
    const SRC = await freshDb('blsdp-src', BASE);
    // ── R3：建立資料（主圖、舊介面設定的宅配專用圖、沒有主圖的商品、營業行事曆）──
    let S = await startAt(BASE, SRC.dbf, SRC.port); running.push(S);
    const mainUrl = await up(S), legacyShip = await up(S);
    for (const [pid, img] of [[P1, mainUrl], [P2, mainUrl], [P3, '']]) { const p = (await adm(S, 'GET', `/api/products/${pid}`)).json.data; await adm(S, 'PUT', `/api/products/${pid}`, { name: p.name, category: p.category, price: p.price, enabled: 1, image: img }); }
    await adm(S, 'PATCH', `/api/products/${P2}/shipping-settings`, { shipping_image_url: legacyShip, shipping_enabled: 1 });
    await adm(S, 'PATCH', `/api/products/${P1}/shipping-settings`, { shipping_enabled: 1 }); await adm(S, 'PATCH', `/api/products/${P3}/shipping-settings`, { shipping_enabled: 1 });
    await adm(S, 'POST', '/api/settings/business-calendar', { start_date: '2026-12-09', end_date: '2026-12-09', mode: 'custom_hours', reason: '', show_reason: false, takeout_enabled: true, delivery_enabled: true, takeout_start_time: '18:30', takeout_end_time: '23:00', delivery_start_time: '18:30', delivery_end_time: '23:00' });
    const i0 = await shipImgs(S);
    await S.stop(); running.length = 0;
    const SNAP0 = await snapshot(SRC.dbf);

    // ── 升級到候選（同一資料庫；依部署指引保留 public/uploads/：複製到新程式目錄）──
    const keep = [fname(mainUrl), fname(legacyShip)];
    const candHadBefore = keep.map((n) => fs.existsSync(path.join(CAND, 'public', 'uploads', n)));
    S = await startAt(CAND, SRC.dbf, SRC.port); running.push(S);
    const missingBeforeCopy = [await fileSt(S, mainUrl), await fileSt(S, legacyShip)];
    copyUploads(BASE, CAND, keep);
    const i1 = await shipImgs(S); const f1 = [await fileSt(S, mainUrl), await fileSt(S, legacyShip)];
    const shop1 = (await C45.pub(S.base, 'GET', '/api/line-shop')).json.data;
    await S.stop(); running.length = 0;
    const SNAP1 = await snapshot(SRC.dbf);
    await step('A1', 'G', '升級（R3 → 候選，同一資料庫）：商品（含 image／line_image_url／shipping_image_url）、設定、營業行事曆逐列不變；既有宅配專用圖保留、沿用商品回傳主圖、沒有主圖的回傳空值', async () => ({
      ok: diffSnap(SNAP0, SNAP1).length === 0 && i0[P1] === mainUrl && i0[P2] === legacyShip && i0[P3] === '' && JSON.stringify(i0) === JSON.stringify(i1),
      detail: { diff: diffSnap(SNAP0, SNAP1), i0, i1, img: SNAP1.img } }));
    await step('A1f', 'G', '依部署指引保留 public/uploads/ 後，升級前上傳的主圖與宅配圖網址仍可讀取（200）', async () => ({ ok: f1.every((x) => x === 200), detail: f1 }));
    await step('A1r', 'D', '風險佐證：若換程式目錄時沒有保留 public/uploads/，同一網址拿不到圖片（伺服器回傳後台首頁 HTML，顧客頁顯示破圖；圖片檔不在資料庫內，與本輪修改無關）', async () => ({ ok: true, detail: { candHadBefore, statusBeforeCopy: missingBeforeCopy } }));
    await step('A1s', 'G', '升級後 /api/line-shop 正常；候選版附帶唯讀 business_light（不改既有欄位）', async () => ({
      ok: !!shop1 && !!shop1.takeout_status && !!shop1.business_light && ['open', 'soon', 'closed'].includes(shop1.business_light.state), detail: shop1 && shop1.business_light }));

    // ── 候選：用新介面語意寫入（P1 改為宅配專用、P2 恢復沿用）──
    S = await startAt(CAND, SRC.dbf, SRC.port); running.push(S);
    const candShip = await up(S);
    await adm(S, 'PATCH', `/api/products/${P1}/shipping-settings`, { shipping_image_url: candShip });
    await adm(S, 'PATCH', `/api/products/${P2}/shipping-settings`, { shipping_image_url: '' });
    const i2 = await shipImgs(S);
    await S.stop(); running.length = 0;
    const SNAP2 = await snapshot(SRC.dbf);

    // ── 回退到 R3（同一資料庫；同樣保留 public/uploads/）──
    copyUploads(CAND, BASE, [fname(candShip)]);
    S = await startAt(BASE, SRC.dbf, SRC.port); running.push(S);
    const i3 = await shipImgs(S); const f3 = await fileSt(S, candShip);
    await S.stop(); running.length = 0;
    const SNAP3 = await snapshot(SRC.dbf);
    await step('A2', 'G', '回退（候選 → R3）：候選寫入的資料逐列不變；R3 宅配頁照樣顯示（專用圖／沿用主圖），圖片可讀取', async () => ({
      ok: diffSnap(SNAP2, SNAP3).length === 0 && i2[P1] === candShip && i2[P2] === mainUrl && JSON.stringify(i2) === JSON.stringify(i3) && f3 === 200 && SNAP3.img.find((r) => r.id === P2).shipping_image_url === '',
      detail: { diff: diffSnap(SNAP2, SNAP3), i2, i3, f3 } }));

    // ── 再升級候選 ──
    S = await startAt(CAND, SRC.dbf, SRC.port); running.push(S);
    const i4 = await shipImgs(S);
    // MBV2 完整匯出（候選）
    const cats = (await adm(S, 'GET', '/api/migration/v2/config')).json.categories.map((c) => c.key);
    const fullExp = await H.download(S.base, S.tok, '/api/migration/v2/export?mode=full');
    await S.stop(); running.length = 0;
    const SNAP4 = await snapshot(SRC.dbf);
    await step('A3', 'G', '再升級候選：資料逐列不變，宅配圖片來源與回退時相同', async () => ({ ok: diffSnap(SNAP3, SNAP4).length === 0 && JSON.stringify(i3) === JSON.stringify(i4), detail: { diff: diffSnap(SNAP3, SNAP4), i4 } }));

    // ── MBV2：完整搬家到空資料庫 ──
    // R2（獨立審核）：搬家目標使用「另一個全新程式目錄」（不含 public/uploads/），區分「網址保留」與「圖片檔移轉」
    const NEWROOT = path.join(H.tmpDir('blsdp-newhost'), 'app');
    fs.cpSync(CAND, NEWROOT, { recursive: true, filter: (src) => { const rel = path.relative(CAND, src); return !(rel === 'node_modules' || rel === 'docs' || rel.startsWith(path.join('public', 'uploads')) || rel === path.join('data', 'pos.db')); } });
    fs.symlinkSync(path.join(CAND, 'node_modules'), path.join(NEWROOT, 'node_modules'));
    const DST = await freshDb('blsdp-dst', NEWROOT);
    let T = await startAt(NEWROOT, DST.dbf, DST.port); running.push(T);
    const upl = await H.uploadRaw(T.base, T.tok, fullExp.buf, { name: 'full.json' });
    const im = await H.previewAndImport(T.base, T.tok, upl.json.upload_id, { mode: 'replace', categories: cats, confirm_text: STORE, password: 'pw001' });
    await sleep(400);
    const i5 = await shipImgs(T);
    const urls = [...new Set(Object.values(i5).filter((u) => /^\/uploads\//.test(u)))];
    const shaOf = (b) => crypto.createHash('sha256').update(b).digest('hex');
    const fetchBytes = async (u) => { const r = await fetch(T.base + u); const ct = r.headers.get('content-type') || ''; return { ok: r.status === 200 && /^image\//.test(ct), sha: shaOf(Buffer.from(await r.arrayBuffer())) }; };
    const beforeRestore = []; for (const u of urls) beforeRestore.push((await fetchBytes(u)).ok);
    // 依指引「另外備份並恢復圖片目錄」：把來源主機 public/uploads/ 的對應檔案放到新主機
    copyUploads(CAND, NEWROOT, urls.map(fname));
    const afterRestore = []; for (const u of urls) { const f = await fetchBytes(u); afterRestore.push(f.ok && f.sha === shaOf(fs.readFileSync(path.join(CAND, 'public', 'uploads', fname(u))))); }
    await T.stop(); running.length = 0;
    const DSNAP = await snapshot(DST.dbf);
    const pick = (rows) => rows.map((r) => [r.image, r.line_image_url, r.shipping_image_url]).sort();
    await step('B1', 'G', 'MBV2 完整搬家（取代）到空資料庫：主圖、LINE 圖、宅配圖片網址（含沿用＝空值）原樣保留；宅配顧客 API 圖片來源與來源店相同', async () => ({
      ok: im.import && im.import.status === 'done' && JSON.stringify(pick(DSNAP.img)) === JSON.stringify(pick(SNAP4.img)) && JSON.stringify(Object.values(i5).sort()) === JSON.stringify(Object.values(i4).sort()),
      detail: { st: im.import && im.import.status, err: im.import && im.import.error, src: SNAP4.img, dst: DSNAP.img, i5 } }));
    await step('B2', 'G', '搬到另一個全新程式目錄（新主機）：只匯入 MBV2 JSON 時，網址在但圖片檔不在（拿不到圖片）；另外恢復來源 public/uploads/ 的檔案後，同網址回傳的圖片位元組與來源檔 SHA-256 相同', async () => ({
      ok: urls.length >= 2 && beforeRestore.every((x) => x === false) && afterRestore.every((x) => x === true),
      detail: { urls, beforeRestore, afterRestore, newRoot: NEWROOT } }));
    await step('Z1', 'G', '真實 LINE 呼叫 0', async () => ({ ok: mf.real() === 0, detail: mf.real() }));
    // 測試寫入的上傳檔：只清除本腳本產生的檔案
    for (const root of [BASE, CAND]) for (const u of [mainUrl, legacyShip, candShip]) { try { fs.unlinkSync(path.join(root, 'public', 'uploads', fname(u))); } catch {} }
  } finally { await stopAll(); }
  const sum = { total: RESULTS.filter((r) => r.label !== 'D').length, pass: RESULTS.filter((r) => r.label !== 'D' && r.ok).length, fail: RESULTS.filter((r) => r.label !== 'D' && !r.ok).length };
  console.log(`\n合計（不含 D）${sum.pass}／${sum.total} 通過`);
  if (OUT) fs.writeFileSync(OUT, JSON.stringify({ base: BASE, cand: CAND, started, finished: new RealDate().toISOString(), summary: sum, results: RESULTS }, null, 1));
  process.exit(sum.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
