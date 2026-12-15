#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-3-restock-merged-upgrade-rollback.js
// R54.4／MBV2-HF1-C6.3 —— 升級／回退／再升級（同一資料庫檔、同一連接埠＝同 origin；[RS] 實際停止／啟動服務程序）
//   C6.3＝本腳本所在的應用程式根目錄（H.ROOT）；R2＝C63_BASE_ROOT（未修改 R2 的全新解壓樹，以其自己的程式啟動）。
// 兩條路徑：
//   A（不做回退前處理）：R2 → C6.3（建立收集中／送出中被中斷／待重試／已受理／排隊中事件）→ 直接回退 R2：
//      以「R2 原本的」開機恢復、worker、定期檢查、預覽／確認、續送實際執行，證明不會把合併成員當逐商品工作送出、不忽略已受理／不明證據 → 再升級 C6.3
//   B（執行 scripts/restock-merge-rollback-prepare.js）：同一狀態的資料庫副本 → 乾跑 → 套用 → 再套用（冪等）→ R2 → 再升級 C6.3
// 另含 MBV2：C6.3 匯出 → 同資料庫跨店匯入（store_002）只作歷史；R2 匯入 C6.3 備份不會發送。
// 替身：模擬 LINE（c4-line-mock＋c61-line-gate）、可控時鐘（c63-step-clock，兩版共用同一控制檔）、C6.3 測試掛勾（只在 C6.3 生效）。真實 LINE 呼叫必須為 0。
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const RealDate = Date;
const LIB = path.join(__dirname, 'lib');
const CLOCK_FILE = path.join(fs.mkdtempSync(path.join(require('os').tmpdir(), 'c63u-clock-')), 'clock.json');
const TP = (h, m) => { const now = RealDate.now(); const tp = new Date(now + 8 * 3600e3); const cur = tp.getUTCHours() * 3600e3 + tp.getUTCMinutes() * 60e3 + tp.getUTCSeconds() * 1e3 + tp.getUTCMilliseconds(); return h * 3600e3 + m * 60e3 - cur; };
let OFF = TP(10, 30);
fs.writeFileSync(CLOCK_FILE, JSON.stringify({ off: OFF }));
process.env.C63_CLOCK_FILE = CLOCK_FILE; process.env.C4_CLOCK_OFFSET_MS = String(OFF);
require('./lib/c63-step-clock');
const C45 = require('./lib/c45-common');
const { H, STORE, U, sleep } = C45;
const { assert } = H;
const RB = process.env.C63_BASE_ROOT || '';
const CLOCK = path.join(LIB, 'c63-step-clock.js');
const MSPATH = path.join(H.ROOT, 'utils', 'lineMemberSession.js');
const advance = (ms) => { OFF += ms; fs.writeFileSync(CLOCK_FILE, JSON.stringify({ off: OFF })); };
const SESS = new Map();
const S = (u) => { if (!SESS.has(u)) SESS.set(u, execFileSync(process.execPath, ['-r', CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString()); return SESS.get(u); };
const META = {}; const EVID = {};
const ok = (c, name, cls, detail) => assert(!!c, `${name} [${cls}]`, detail);
async function step(name, cls, fn) { META[name] = { cls }; const b = H.summary().failCount; try { await fn(EVID[name] = {}); } catch (e) { assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); } META[name].ok = H.summary().failCount === b; }
const PA = 961, PB = 962, PC = 963, PD = 964, PE = 965, PF = 966;
const PRODUCTS = [[701, '測試招牌飯', 0, 'available', { quota: 50 }], [PA, '升降合併A', 1, 'paused', { quota: 50 }], [PB, '升降合併B', 2, 'paused', { quota: 50 }], [PC, '升降合併C', 3, 'paused', { quota: 50 }],
  [PD, '升降合併D', 4, 'paused', { quota: 50 }], [PE, '升降合併E', 5, 'paused', { quota: 50 }], [PF, '升降基準F', 6, 'paused', { quota: 50 }]];
const M = { a4: U(4), r2: U(2), u3: U(3), c1: U(1), e5: U(5), f6: U(6), x7: U(7) };
const TABLES = { product_demand_requests: 'request_uuid', product_demand_consents: 'consent_uuid', restock_notify_batches: 'batch_uuid', restock_notify_deliveries: 'delivery_uuid', restock_auto_events: 'event_uuid',
  restock_merge_groups: 'group_uuid', restock_merge_members: 'member_uuid' };

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.3 升級／回退／再升級（R2 ↔ C6.3，同一資料庫檔）══════════');
  console.log('C6.3：' + H.ROOT + '\nR2：' + (RB || '（未提供）'));
  if (!RB) { H.fail('需要 C63_BASE_ROOT（未修改 R2 解壓樹）', ''); process.exit(1); }
  const dir = H.tmpDir('c63u'); const dbA = path.join(dir, 'posA.db'); const dirB = H.tmpDir('c63u-b'); const dbB = path.join(dirB, 'pos.db');
  const mf = C45.lineMockFiles('c63u'); const GATE = H.tmpDir('c63u-gate');
  const ctrl = { default: '200', byUser: {} }; const lineCtl = () => fs.writeFileSync(mf.ctrl, JSON.stringify(ctrl)); lineCtl();
  const port = await new Promise((res) => { const sv = require('net').createServer(); sv.listen(0, () => { const p = sv.address().port; sv.close(() => res(p)); }); });
  const base = `http://127.0.0.1:${port}`;
  let proc = null, tok = null, log = '', cur = { root: null, db: null };
  const start = async (root, dbf, extra = {}) => {
    const nodeArgs = ['-r', CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), '-r', path.join(LIB, 'c61-line-gate.js')];
    log = '';
    proc = spawn(process.execPath, [...nodeArgs, 'server.js'], { cwd: root, env: { ...process.env, C63_CLOCK_FILE: CLOCK_FILE, C4_CLOCK_OFFSET_MS: '0', RESTOCK_NOTIFY_LINE_TIMEOUT_MS: '30000', C61_LINE_GATE_DIR: GATE,
      RESTOCK_MERGE_POLL_MAX_MS: '150', RESTOCK_MERGE_SWEEP_MS: '1000', RESTOCK_NOTIFY_SEND_INTERVAL_MS: '0', RESTOCK_AUTO_TEST_HOOKS: '1', RESTOCK_AUTO_TEST_GATE_DIR: GATE,
      PORT: String(port), POS_DB_PATH: dbf, GOOGLE_MAPS_SERVER_KEY: 'test-only-key', TZ: 'Asia/Taipei', MIGRATION_TMP_DIR: path.join(path.dirname(dbf), 'uploads'),
      HF1C3_PUSH_COUNT_FILE: mf.push, C4_LINE_MOCK_CTRL: mf.ctrl, C4_LINE_MOCK_STATE: mf.state, C4_LINE_MOCK_LOG: mf.log, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
    proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
    for (let i = 0; i < 300; i++) { try { const r = await fetch(base + '/api/health'); if (r.ok) { tok = await H.login(base, STORE, 'pw001'); break; } } catch {} if (proc.exitCode != null) throw new Error('exit ' + log.slice(-1500)); await sleep(100); }
    if (!tok) throw new Error('start timeout');
    const t0 = RealDate.now(); while (!/\[restock_auto\] boot recovery done/.test(log) && RealDate.now() - t0 < 8000) await sleep(30);
    await sleep(500); cur = { root, db: dbf };
  };
  const stop = async () => { const p = proc; proc = null; tok = null; if (!p || p.exitCode != null) return; p.kill('SIGTERM'); await new Promise((r) => { p.once('exit', r); setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, 5000); }); };
  const kill = async () => { const p = proc; proc = null; tok = null; if (!p || p.exitCode != null) return; await new Promise((r) => { p.once('exit', r); p.kill('SIGKILL'); }); };
  const adm = (m, p, b) => H.api(base, tok, m, p, b);
  const pub = (m, p, b) => C45.pub(base, m, p, b);
  const calls = (u) => mf.calls().filter((c) => c.uid === u);
  const q = async (sql, params, dbf) => { const f = dbf || cur.db; for (let i = 0; ; i++) { let db = null; try { if (fs.statSync(f).size < 4096) throw new Error('db file short'); db = await H.openDbFile(f); if (!H.q(db, "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'")[0].n) throw new Error('db file empty'); return H.q(db, sql, params); } catch (e) { if (i >= 10) throw e; await sleep(200); } finally { try { if (db) db.close(); } catch {} } } }; // 讀檔重試：檔案過短／空資料庫（非 durable save 截斷期間）也重試
  const reg = async (u, pid) => { const r = await pub('POST', '/api/product-demand/register', { member_session: S(u), product_id: pid, desired_qty: 1, fulfillment_pref: 'takeout', notify_consent: true, consent_mode: 'opt_in', consent_text_version: 'restock-notify-c4-v1' }); if (!r.json || !r.json.success) throw new Error('reg ' + r.text.slice(0, 200)); };
  const setStatus = (pid, st) => adm('PATCH', `/api/products/${pid}/line-status`, { sale_status: st });
  const waitFile = async (f, ms = 20000) => { const t0 = RealDate.now(); while (!fs.existsSync(f)) { if (RealDate.now() - t0 > ms) return false; await sleep(20); } return true; };
  const waitFor = async (fn, ms = 15000) => { const t0 = RealDate.now(); for (;;) { const v = await fn(); if (v) return v; if (RealDate.now() - t0 > ms) return null; await sleep(60); } };
  const day = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  const preview = (pid) => adm('POST', '/api/product-demand-admin/restock/preview', { product_id: pid, fulfillment_mode: 'takeout', supply_date: day() });
  const groupOf = async (u, dbf) => (await q('SELECT * FROM restock_merge_groups WHERE line_user_id=? ORDER BY id DESC LIMIT 1', [u], dbf))[0];
  const snapshot = async (dbf) => { const out = {}; for (const [t, k] of Object.entries(TABLES)) { try { out[t] = new Map((await q(`SELECT * FROM ${t}`, [], dbf)).map((r) => [String(r[k]), r])); } catch { out[t] = new Map(); } } return out; };
  const kept = (a, b) => { const lost = []; for (const t of Object.keys(TABLES)) for (const k of a[t].keys()) if (!b[t].has(k)) lost.push(t + ':' + k); return lost; };
  const keyStable = (a, b) => { const bad = []; for (const [k, r] of a.restock_notify_deliveries) { const n = b.restock_notify_deliveries.get(k); if (n && String(n.retry_key) !== String(r.retry_key)) bad.push(k); } for (const [k, r] of a.restock_merge_groups) { const n = b.restock_merge_groups.get(k); if (n && r.retry_key && String(n.retry_key) !== String(r.retry_key)) bad.push(k); } return bad; };
  const CAND = H.ROOT;
  try {
    // 前置資料庫（以 C6.3 啟動一次建立結構後植入夾具；R2 啟動時會依自己的遷移再確認結構）
    { let s = await H.startServer(dbA); await s.stop(); const db = await H.openDbFile(dbA); require('./lib/mbv2-seed').seedStore001(db); C45.seedStore(db, { products: PRODUCTS, members: 20, settings: { restock_notify_enabled: '1' } }); H.saveDbFile(db, dbA); db.close(); }
    // ═══════════════ U1：R2 —— 基準資料（自動逐商品通知、手動通知）═══════════════
    await step('U1', 'G', async (E) => {
      await start(RB, dbA);
      await adm('PATCH', '/api/product-demand-admin/restock/auto', { enabled: true });
      await adm('PATCH', `/api/product-demand-admin/restock/auto/products/${PF}`, { enabled: true });
      await reg(M.f6, PF); await setStatus(PF, 'available');
      await waitFor(async () => calls(M.f6).length >= 1);
      const r = await adm('GET', '/api/product-demand-admin/restock/auto/merge');
      E.r2_merge_endpoint = { status: r.status, json: !!r.json };
      ok(calls(M.f6).length === 1 && !(r.json && r.json.data && 'enabled' in r.json.data), 'U1 [RS][TX] R2：自動逐商品通知正常（1 則）；R2 沒有合併設定 API（不回傳合併設定 JSON）', 'G', JSON.stringify({ n: calls(M.f6).length, merge: E.r2_merge_endpoint }));
      await stop();
    });
    const snapR2 = await snapshot(dbA);
    // ═══════════════ U2：升級 C6.3 —— 不改資料、預設關閉；建立各種合併狀態 ═══════════════
    await step('U2', 'N', async (E) => {
      await start(CAND, dbA);
      const after = await snapshot(dbA);
      const lost = kept(snapR2, after);
      const mg = await adm('GET', '/api/product-demand-admin/restock/auto/merge');
      const ev = await q("SELECT COUNT(*) AS c FROM restock_auto_events WHERE merge_gen IS NOT NULL");
      E.boot = { lost, merge: mg.json && mg.json.data && mg.json.data.enabled, ev: ev[0].c };
      ok(!lost.length && mg.json && mg.json.data.enabled === false && ev[0].c === 0 && mf.real() === 0, 'U2a [RS][DB] 升級 C6.3 啟動：既有資料不刪不改、合併預設關閉、舊事件不被標成合併', 'N', JSON.stringify(E.boot));
      await adm('PATCH', '/api/product-demand-admin/restock/auto/merge', { enabled: true });
      for (const p of [PA, PB, PC, PD, PE]) await adm('PATCH', `/api/product-demand-admin/restock/auto/products/${p}`, { enabled: true });
      await reg(M.a4, PA); await reg(M.a4, PB); await reg(M.r2, PB); await reg(M.u3, PC); await reg(M.c1, PD); await reg(M.e5, PE); await reg(M.x7, PA);
      // 第一波：A、B → a4（A＋B）已受理；r2（B）第一次 500 → 待重試（退避 10 分鐘）；x7（A）已受理
      ctrl.byUser[M.r2] = ['500', '200']; lineCtl();
      await stop(); await start(CAND, dbA, { RESTOCK_NOTIFY_BACKOFF_MS: '600000' });
      await setStatus(PA, 'available'); await setStatus(PB, 'available'); await sleep(800);
      advance(61000);
      await waitFor(async () => { const g = await groupOf(M.r2); const a = await groupOf(M.a4); return g && g.status === 'retry_wait' && a && a.status === 'accepted'; });
      // 第二波：C → u3：已領取（凍結＋key 保存）後、呼叫 LINE 前停住；同時 D → c1 收集中
      fs.writeFileSync(path.join(GATE, 'hold_merge_after_claim'), '1');
      await setStatus(PC, 'available'); await sleep(600);
      advance(61000);
      await waitFile(path.join(GATE, 'reached_merge_after_claim'));
      await setStatus(PD, 'available'); await sleep(800);
      const st = { a4: (await groupOf(M.a4)).status, r2: (await groupOf(M.r2)).status, u3: (await groupOf(M.u3)).status, c1: (await groupOf(M.c1)).status };
      await kill(); // 送出中被中斷（u3）＋收集中（c1）＋待重試（r2）＋已受理（a4）
      for (const f of fs.readdirSync(GATE)) fs.unlinkSync(path.join(GATE, f));
      // [FX] 排隊中的合併事件（尚未入組）：e5 的商品 E
      { const db = await H.openDbFile(dbA); const tmpl = H.q1(db, "SELECT * FROM restock_auto_events WHERE merge_gen IS NOT NULL ORDER BY id DESC LIMIT 1");
        const prod = H.q1(db, 'SELECT restock_auto_version FROM products WHERE id=?', [PE]);
        db.run(`INSERT INTO restock_auto_events (event_uuid, store_id, product_id, product_name, trigger_source, trigger_fields, before_json, after_json, modes_json, status, epoch, actor, product_auto_version, merge_gen, created_at)
                VALUES (?,?,?,?,?,?,?,?,?,'merge_queued',?,?,?,?,?)`, ['c63u-ev-e5', STORE, PE, '升降合併E', 'line_status', '{}', '{}', '{}', tmpl.modes_json, tmpl.epoch, 'fx', prod.restock_auto_version, tmpl.merge_gen, new Date(Date.now()).toISOString().slice(0, 19).replace('T', ' ')]);
        db.run("UPDATE products SET sale_status='available' WHERE id=?", [PE]); H.saveDbFile(db, dbA); db.close(); }
      fs.copyFileSync(dbA, dbB); // 路徑 B 的同一狀態
      E.states = st;
      E.lineCalls = { a4: calls(M.a4).length, r2: calls(M.r2).length, u3: calls(M.u3).length, c1: calls(M.c1).length };
      ok(st.a4 === 'accepted' && st.r2 === 'retry_wait' && st.u3 === 'sending' && st.c1 === 'collecting' && calls(M.a4).length === 1 && calls(M.r2).length === 1 && calls(M.u3).length === 0,
        'U2b [RS][DB] C6.3 建立回退前狀態：已受理（a4，1 則含 2 項）、待重試（r2，已嘗試 1 次）、送出中被中斷（u3，未呼叫 LINE）、收集中（c1）、排隊中合併事件（e5）', 'N', JSON.stringify(E));
    });
    const snapC63 = await snapshot(dbA);
    const keys0 = { r2: (await groupOf(M.r2, dbA)).retry_key, u3: (await groupOf(M.u3, dbA)).retry_key };
    // ═══════════════ U3：路徑 A —— 不做處理直接回退 R2，以 R2 原本的恢復／worker／預覽／確認／續送實際執行 ═══════════════
    await step('U3', 'N', async (E) => {
      const before = mf.calls().length;
      await start(RB, dbA); // R2 開機恢復（送出中→結果不明、批次 sending→paused、衝突擋下、自動事件恢復）
      advance(70000); await sleep(3500); // c1 的 60 秒窗口已過；R2 的定期檢查與 worker 照常運作
      await stop(); await start(RB, dbA); await sleep(1500); // 再一次 R2 開機恢復
      const pv = {};
      for (const [k, pid] of [['c1_D', PD], ['r2_B', PB], ['u3_C', PC], ['a4_A', PA], ['e5_E', PE]]) { const r = await preview(pid); pv[k] = r.json && r.json.data && { can: r.json.data.can_send, ex: Object.fromEntries(Object.entries(r.json.data.stats.exclusions).filter(([, v]) => v)), bu: r.json.data.batch_uuid }; }
      // 對可建立的預覽按確認（c1 的名額被合併群組占用 → 確認時也只會排除；e5 尚未入組 → 一般手動通知照常）
      const cf = {};
      for (const k of ['c1_D', 'e5_E']) if (pv[k] && pv[k].bu) { const r = await adm('POST', `/api/product-demand-admin/restock/batches/${pv[k].bu}/confirm`, {}); cf[k] = r.json && r.json.data; }
      await sleep(1500);
      // R2 對合併商品對應批次的續送／取消
      const mb = await q("SELECT batch_uuid FROM restock_notify_batches WHERE source='merged' LIMIT 3");
      const rs = []; for (const b of mb) { const r = await adm('POST', `/api/product-demand-admin/restock/batches/${b.batch_uuid}/resume`, {}); rs.push(r.status); const c = await adm('POST', `/api/product-demand-admin/restock/batches/${b.batch_uuid}/cancel`, {}); rs.push(c.status); }
      const newCalls = mf.calls().slice(before);
      const d3 = await q('SELECT status, error_code, claim, retry_key FROM restock_notify_deliveries d WHERE line_user_id=? AND batch_uuid IN (SELECT batch_uuid FROM restock_merge_members)', [M.u3]);
      const evE = await q("SELECT status FROM restock_auto_events WHERE event_uuid='c63u-ev-e5'");
      const sm = await adm('GET', '/api/analytics/restock-notify/summary');
      E.pv = pv; E.cf = cf; E.resume_cancel = rs; E.newCalls = newCalls.map((c) => c.uid.slice(-4) + ':' + (c.text || '').split('\n')[1]); E.u3 = d3; E.evE = evE; E.summaryBatches = sm.json && sm.json.data && sm.json.data.totals.batches;
      ok(newCalls.every((c) => c.uid === M.e5) && !newCalls.some((c) => [M.c1, M.r2, M.u3, M.a4].includes(c.uid)),
        'U3a [RS][TX] R2 的開機恢復、worker、定期檢查、再次開機：沒有把任何合併成員當逐商品工作送出（c1／r2／u3／a4 都 0 則新訊息）', 'N', JSON.stringify(E.newCalls));
      ok(pv.c1_D && pv.c1_D.can === false && pv.c1_D.ex.in_other_batch === 1 && pv.r2_B.ex.possibly_notified === 1 && pv.u3_C.ex.possibly_notified === 1 && pv.a4_A.ex.already_notified >= 1,
        'U3b [RS][API] R2 預覽看得見合併證據：收集中→已在其他批次、待重試／中斷→可能已通知、已受理→本週期已通知（不再以新 key 建立通知）', 'N', JSON.stringify(pv));
      ok(d3.length === 1 && d3[0].status === 'unknown' && Number(d3[0].claim) === 1 && d3[0].retry_key == null && rs.every((s) => s === 409),
        'U3c [RS][DB][API] R2 開機把送出中的合併對應列改為結果待確認（保留名額）；R2 續送／取消合併對應批次一律 409（不會被當成單品批次）', 'N', JSON.stringify({ d3, rs }));
      ok(evE[0].status === 'merge_queued', 'U3d [RS][DB] R2 不處理排隊中的合併事件（維持 merge_queued，不改走逐商品）', 'N', JSON.stringify(evE));
      await stop();
    });
    // ═══════════════ U4：路徑 A 再升級 C6.3 ═══════════════
    await step('U4', 'N', async (E) => {
      const before = mf.calls().length;
      const snapBefore = await snapshot(dbA);
      await start(CAND, dbA);
      await sleep(1500);
      advance(11 * 60e3); // r2 的退避（10 分鐘）到期
      await waitFor(async () => { const g = await groupOf(M.r2); const c = await groupOf(M.c1); const ev = await q("SELECT status FROM restock_auto_events WHERE event_uuid='c63u-ev-e5'"); return g && g.status === 'accepted' && c && !['collecting', 'due', 'sending'].includes(c.status) && ev[0] && !['merge_queued', 'merge_processing'].includes(ev[0].status); }, 20000);
      advance(61000); await sleep(1500);
      const after = await snapshot(dbA);
      const g = { r2: await groupOf(M.r2), u3: await groupOf(M.u3), c1: await groupOf(M.c1), e5: await groupOf(M.e5) };
      const newCalls = mf.calls().slice(before);
      E.g = Object.fromEntries(Object.entries(g).map(([k, v]) => [k, v && [v.status, v.error_code, v.retry_key === keys0[k]]]));
      E.calls = newCalls.map((c) => c.uid.slice(-4) + ':' + c.result + ':' + (c.text || '').split('\n')[1]);
      ok(!kept(snapC63, after).length && !keyStable(snapBefore, after).length, 'U4a [RS][DB] 再升級：全程沒有刪除任何紀錄；所有 retry key 不變', 'N', JSON.stringify({ lost: kept(snapC63, after).length, key: keyStable(snapBefore, after) }));
      const r2c = newCalls.filter((c) => c.uid === M.r2);
      ok(g.r2.status === 'accepted' && r2c.length === 1 && r2c[0].retry_key === keys0.r2 && g.u3.status === 'unknown' && newCalls.filter((c) => c.uid === M.u3).length === 0,
        'U4b [RS][TX][DB] 待重試群組以原 key、原內容重試一次後受理；送出中被中斷者維持結果待確認（不自動以新 key 重送）', 'N', JSON.stringify(E));
      const c1c = newCalls.filter((c) => c.uid === M.c1), e5c = newCalls.filter((c) => c.uid === M.e5);
      const evE = (await q("SELECT status, detail_json FROM restock_auto_events WHERE event_uuid='c63u-ev-e5'"))[0];
      E.e5 = { ev: evE && evE.status, det: evE && evE.detail_json, group: g.e5 && g.e5.status, calls: e5c.length };
      ok(g.c1.status === 'accepted' && c1c.length === 1 && /共 1 項/.test(c1c[0].text),
        'U4c [RS][TX] 回退期間到期的收集中群組（c1）在再升級後依原截止處理（重新核對資格）只送一則', 'N', JSON.stringify({ c1: g.c1 && [g.c1.status, g.c1.reason], c1c: c1c.length }));
      ok(evE && evE.status === 'skipped' && /already_notified/.test(evE.detail_json || '') && !g.e5 && e5c.length === 0,
        'U4d [RS][DB][TX] 回退期間 R2 已手動通知 e5（合法）→ 再升級後排隊中的合併事件看見已受理證據而排除，不再發送', 'N', JSON.stringify(E.e5));
      await stop();
    });
    // ═══════════════ U5：路徑 B —— 回退前安全處理（乾跑／套用／再套用）→ R2 → 再升級 ═══════════════
    await step('U5', 'N', async (E) => {
      const snapB0 = await snapshot(dbB);
      const run = (args) => { const out = execFileSync(process.execPath, [path.join(CAND, 'scripts', 'restock-merge-rollback-prepare.js'), ...args], { cwd: CAND, env: { ...process.env, POS_DB_PATH: dbB, C63_CLOCK_FILE: CLOCK_FILE }, stdio: ['ignore', 'pipe', 'pipe'] }).toString(); return JSON.parse(out.split('@@RESULT@@')[1]); };
      const dry = run([]); const ap1 = run(['--apply']); const ap2 = run(['--apply']);
      const snapB1 = await snapshot(dbB);
      const g = { r2: await groupOf(M.r2, dbB), u3: await groupOf(M.u3, dbB), c1: await groupOf(M.c1, dbB) };
      const dC1 = await q('SELECT status, claim FROM restock_notify_deliveries WHERE line_user_id=? AND batch_uuid IN (SELECT batch_uuid FROM restock_merge_members)', [M.c1], dbB);
      const dR2 = await q('SELECT status, claim, error_code FROM restock_notify_deliveries WHERE line_user_id=? AND batch_uuid IN (SELECT batch_uuid FROM restock_merge_members)', [M.r2], dbB);
      E.dry = dry.plan; E.ap1 = ap1.plan; E.ap2 = ap2.plan; E.g = Object.fromEntries(Object.entries(g).map(([k, v]) => [k, v && [v.status, v.reason || v.error_code]])); E.dC1 = dC1; E.dR2 = dR2;
      ok(dry.plan.unattempted_groups === 1 && dry.plan.retry_wait_groups === 1 && dry.plan.merge_events === 1 && ap1.plan.unattempted_groups === 1 && ap2.plan.unattempted_groups === 0 && ap2.plan.retry_wait_groups === 0 && ap2.plan.merge_events === 0
        && !kept(snapB0, snapB1).length && !keyStable(snapB0, snapB1).length,
      'U5a [FN][DB] 回退前處理：乾跑列出 1／1／1、套用後再套用為 0（冪等）；不刪任何紀錄、不改 retry key', 'N', JSON.stringify({ dry: E.dry, ap2: E.ap2 }));
      ok(g.c1.status === 'cancelled' && dC1[0].claim == null && dC1[0].status === 'cancelled' && g.r2.status === 'unknown' && Number(dR2[0].claim) === 1 && g.u3.status === 'unknown',
        'U5b [DB] 從未交給 LINE 的 c1 作廢並釋放名額；曾交給 LINE 的 r2 改為結果待確認、保留名額；u3 維持結果待確認', 'N', JSON.stringify({ g: E.g, dC1, dR2 }));
      // R2 on B
      cur.db = dbB; const before = mf.calls().length;
      await start(RB, dbB); advance(5000); await sleep(2500);
      const pvD = await preview(PD); const pvB = await preview(PB);
      if (pvD.json && pvD.json.data && pvD.json.data.batch_uuid) await adm('POST', `/api/product-demand-admin/restock/batches/${pvD.json.data.batch_uuid}/confirm`, {});
      await sleep(1500);
      const nc = mf.calls().slice(before);
      E.r2 = { pvD: pvD.json && pvD.json.data && pvD.json.data.can_send, pvB: pvB.json && pvB.json.data && Object.fromEntries(Object.entries(pvB.json.data.stats.exclusions).filter(([, v]) => v)), calls: nc.map((c) => c.uid.slice(-4) + ':' + (c.text || '').split('\n')[1]) };
      ok(pvD.json.data.can_send === true && nc.length === 1 && nc[0].uid === M.c1 && /商品：升降合併D/.test(nc[0].text) && pvB.json.data.stats.exclusions.possibly_notified === 1,
        'U5c [RS][API][TX] 處理後回退 R2：c1 的名額已釋放，店家可在 R2 手動補發一則單品（合法新通知）；r2 仍顯示可能已通知（不換 key 重送）', 'N', JSON.stringify(E.r2));
      await stop();
      const before2 = mf.calls().length;
      await start(CAND, dbB); advance(61000); await sleep(2500);
      const nc2 = mf.calls().slice(before2);
      E.reup = nc2.map((c) => c.uid.slice(-4));
      ok(nc2.length === 0, 'U5d [RS][TX] 處理後再升級 C6.3：已作廢／結果待確認的合併通知不復活、不發送', 'N', JSON.stringify(E.reup));
      await stop(); cur.db = dbA;
    });
    // ═══════════════ U6：MBV2 —— C6.3 匯出 → 新環境跨店匯入（商品／UUID 重映射、只作歷史、不續發）；R2 匯入 C6.3 備份不發送 ═══════════════
    await step('U6', 'N', async (E) => {
      await start(CAND, dbA);
      const srcGroups = await q('SELECT COUNT(*) AS c FROM restock_merge_groups');
      const exp = await H.download(base, tok, '/api/migration/v2/export?categories=products,product_demand,restock_notify,settings');
      const txt = exp.buf.toString('utf8');
      const hasMerge = txt.includes('restock_merge_groups') && txt.includes('restock_merge_members');
      const genExported = txt.includes('restock_auto_merge_gen');
      fs.writeFileSync(path.join(dir, 'c63-backup.json'), exp.buf);
      await stop();
      // 新環境（另一個資料庫檔）：store_002 跨店匯入
      const dbM = path.join(H.tmpDir('c63u-mbv2'), 'pos.db');
      { let s2 = await H.startServer(dbM); await s2.stop(); const db = await H.openDbFile(dbM); require('./lib/mbv2-seed').seedStore001(db); H.saveDbFile(db, dbM); db.close(); }
      cur.db = dbM; const before = mf.calls().length;
      await start(CAND, dbM);
      const tok2 = await H.login(base, 'store_002', 'pw002');
      const up = await H.uploadRaw(base, tok2, path.join(dir, 'c63-backup.json'), { name: 'c63.json' });
      const im = up.json && up.json.upload_id ? await H.previewAndImport(base, tok2, up.json.upload_id, { mode: 'merge', categories: ['products', 'product_demand', 'restock_notify', 'settings'], allow_cross_store: true }) : null;
      await stop(); await start(CAND, dbM); advance(61000); await sleep(2500);
      const g2 = await q("SELECT * FROM restock_merge_groups WHERE store_id='store_002'");
      const m2 = await q("SELECT m.product_id, m.product_name, p.name AS pname, p.store_id AS pstore FROM restock_merge_members m LEFT JOIN products p ON p.id=m.product_id WHERE m.store_id='store_002'");
      const d2 = await q("SELECT d.status, d.claim, d.attempt_count FROM restock_notify_deliveries d JOIN restock_notify_batches b ON b.batch_uuid=d.batch_uuid AND b.store_id=d.store_id WHERE d.store_id='store_002' AND b.source='merged'");
      const s2 = await q("SELECT key, value FROM settings WHERE store_id='store_002' AND key LIKE 'restock_auto_merge%'");
      const nc = mf.calls().slice(before);
      const pubRef = g2[0] ? await C45.pub(base, 'POST', '/api/product-demand/merge-ref', { ref: g2[0].public_id }, 'store_002') : null;
      const lg = await H.api(base, tok2, 'GET', '/api/product-demand-admin/restock/merge/groups');
      E.exp = { status: exp.status, hasMerge, genExported }; E.import = im && im.import && im.import.status; E.src = srcGroups[0].c;
      E.g2 = g2.map((g) => g.status + ':' + (g.import_source ? 'imp' : '')); E.m2 = m2; E.d2 = d2; E.s2 = s2; E.calls = nc.length; E.ref = pubRef && pubRef.json && pubRef.json.data;
      E.list = lg.json && lg.json.data && { totals: lg.json.data.totals, n: lg.json.data.groups.length, imp: lg.json.data.groups.every((g) => !!g.import_source) };
      ok(exp.status === 200 && hasMerge && !genExported && E.import === 'done' && g2.length === srcGroups[0].c && g2.every((g) => g.import_source && !['collecting', 'due', 'sending', 'retry_wait'].includes(g.status)) && nc.length === 0,
        'U6a [API][DB][TX] MBV2：合併群組／成員隨「補貨通知紀錄」分類匯出（合併世代不匯出）；新環境跨店匯入全部保留為歷史（未完成者轉為已取消／結果待確認），目標店不續發', 'N', JSON.stringify({ exp: E.exp, imp: E.import, src: E.src, g2: E.g2, calls: nc.length }));
      ok(m2.length > 0 && m2.every((m) => m.pstore === 'store_002' && m.pname === m.product_name) && d2.length > 0 && d2.every((d) => !['pending', 'sending', 'retry_wait'].includes(d.status) && (Number(d.attempt_count) > 0 || d.claim == null)),
        'U6b [DB] 商品對應重映射到目標店同名商品；匯入的對應列沒有可發送狀態，從未交給 LINE 者不占名額', 'N', JSON.stringify({ m2: m2.slice(0, 4), d2: d2.slice(0, 6) }));
      E.refStatus = pubRef && pubRef.status;
      ok(s2.some((x) => x.key === 'restock_auto_merge_enabled') && !s2.some((x) => x.key === 'restock_auto_merge_gen') && pubRef && (pubRef.status !== 200 || (E.ref && E.ref.found === false)) && g2.every((g) => !!g.import_source),
        'U6c [DB][API] 合併開關隨系統設定搬移、合併世代不搬移；匯入群組的顧客連結在目標店不能開啟（store_002 未開通 LINE 點餐 → 拒絕；開通時 found:false）；每個匯入群組都標示匯入來源', 'N', JSON.stringify({ s2, refStatus: E.refStatus, ref: E.ref }));
      await stop();
      // R2 匯入 C6.3 備份（同店新資料庫）
      const dbR = path.join(H.tmpDir('c63u-r2imp'), 'pos.db');
      { let s3 = await H.startServer(dbR); await s3.stop(); const db = await H.openDbFile(dbR); require('./lib/mbv2-seed').seedStore001(db); H.saveDbFile(db, dbR); db.close(); }
      cur.db = dbR; const b2 = mf.calls().length;
      await start(RB, dbR);
      const up2 = await H.uploadRaw(base, tok, path.join(dir, 'c63-backup.json'), { name: 'c63.json' });
      const im2 = up2.json && up2.json.upload_id ? await H.previewAndImport(base, tok, up2.json.upload_id, { mode: 'merge', categories: ['products', 'product_demand', 'restock_notify', 'settings'] }) : null;
      await stop(); await start(RB, dbR); advance(61000); await sleep(2500);
      const nc2 = mf.calls().slice(b2);
      const open = await q("SELECT COUNT(*) AS c FROM restock_notify_deliveries WHERE status IN ('pending','sending','retry_wait') AND retry_key IS NOT NULL");
      E.r2import = { status: im2 && im2.import && im2.import.status, calls: nc2.length, open: open[0].c };
      ok(im2 && im2.import && im2.import.status === 'done' && nc2.length === 0 && open[0].c === 0, 'U6d [RS][API][TX] R2 匯入 C6.3 備份：成功、不發送任何通知、沒有可被舊 worker 送出的列', 'N', JSON.stringify(E.r2import));
      await stop(); cur.db = dbA;
    });
    await step('U7', 'G', async (E) => { E.real = mf.real(); ok(mf.real() === 0, 'U7 [TX] 全程真實 LINE 呼叫 0', 'G', String(mf.real())); });
  } catch (e) { assert(false, '腳本例外', String(e && e.stack || e).split('\n').slice(0, 6).join(' | ')); }
  finally { try { await stop(); } catch {} }
  const s = H.summary();
  const out = { script: path.basename(__filename), root: H.ROOT, base_root: RB, pass: s.passCount, fail: s.failCount, results: s.results, cases: META, evidence: EVID };
  if (process.env.C63U_RESULT_FILE) fs.writeFileSync(process.env.C63U_RESULT_FILE, JSON.stringify(out, null, 1));
  console.log(`\n結果：${s.passCount} 通過／${s.failCount} 失敗`);
  process.exit(s.failCount ? 1 : 0);
})();
