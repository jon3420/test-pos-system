#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-3-batch-upgrade-rollback.js
// R54.4／MBV2-HF1-C6.3 延伸：升級／回退／再升級（未修改 R1 ↔ 本版，同一資料庫檔）＋ 回退前處理工具 ＋ MBV2 搬家
//   本版＝本腳本所在的應用程式根目錄（H.ROOT）；R1＝BSS_R1_ROOT（未修改 R1 的全新解壓樹，以其自己的程式啟動）。
//   重點：R1 不認得本輪新增的批次邊界（op_collecting）與本次通知方式（op_*）；回退後不得把不同批次混在一起、把逐品改成合併、
//   用新 key 重送、忽略已受理證據，也不得釋放曾嘗試的名額與 key。
// 層級：[RS] 以指定程式根目錄啟動正式服務；[API]；[DB]；[TX] 模擬 LINE 實際呼叫；[FX] 只用於「事件已排隊、尚未處理時停機」這一個時點（離線寫入）；
//       [TOOL] 以 node 執行回退前處理工具（服務停止時）。
// 環境變數：BSS_R1_ROOT（必填）、BSSR_RESULT_FILE
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const B = require('./lib/bss-common').make('bssr');
const { H, STORE, U, sleep, adm, pub, q, calls, waitFor, waitFile, gate, clearGate, ctrl, lineCtl, env, bssApply, RealDate } = B;
const { META, EVID, ok, step } = require('./lib/bss-common').cases(H);
const R1 = process.env.BSS_R1_ROOT ? path.resolve(process.env.BSS_R1_ROOT) : '';
const NEW = H.ROOT;

const P = { A: 1001, B: 1002, C: 1003, D: 1004, E: 1005, F: 1006, G: 1007, H: 1008, M: 1009, I: 1010, J: 1011, K: 1012, L: 1013, N: 1014, R: 1015 };
const PRODUCTS = [[701, '測試招牌飯', 0, 'available'], ...Object.entries(P).map(([k, id], i) => [id, '升降批次' + k, i + 1, 'paused', { quota: 50 }])];
const M = { x: U(1), y: U(2), z: U(3), w: U(4), v: U(5), s: U(6), x2: U(7), w2: U(8), w3: U(9), v2: U(10), r1: U(11), p6: U(12) };
const LONG = '600000,600000,600000';

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.3 延伸 升級／回退／再升級（R1 ↔ 本版）══════════');
  console.log('本版：' + NEW + '\nR1：' + (R1 || '（未提供）'));
  if (!R1) { H.fail('需要 BSS_R1_ROOT（未修改 R1 解壓樹）', ''); process.exit(1); }
  const dir = H.tmpDir('bssr'); const dbf = path.join(dir, 'pos.db');
  const textOf = (c) => c.text.split('\n').filter((l) => l.startsWith('・')).map((l) => l.replace('・升降批次', '')).join(',');
  const groupsOf = async (u) => q('SELECT * FROM restock_merge_groups WHERE line_user_id=? ORDER BY id', [u]);
  const memOf = async (g) => (await q("SELECT product_id FROM restock_merge_members WHERE group_uuid=? AND status='active' ORDER BY product_id", [g])).map((m) => m.product_id);
  const setStatus = (pid, st) => adm('PATCH', `/api/products/${pid}/line-status`, { sale_status: st });
  const part = (pid) => adm('PATCH', `/api/product-demand-admin/restock/auto/products/${pid}`, { enabled: true });
  const prep = async (pids, users) => { for (const p of pids) await part(p); for (const u of users) for (const p of pids) await B.reg(u, p); };
  const busy = ['queued', 'processing', 'merge_queued', 'merge_processing', 'op_queued', 'op_processing', 'op_merge_queued', 'op_merge_processing'];
  const evIdle = async (pids) => waitFor(async () => { const e = await q(`SELECT status FROM restock_auto_events WHERE product_id IN (${pids.map(() => '?').join(',')})`, pids); return e.every((x) => !busy.includes(x.status)); });
  const fxQueueOpEvent = async (pid, uid) => { // [FX] 離線：以本版事件為樣板插入「已排隊、尚未入組」的本批次合併事件（停機時點）
    const db = await H.openDbFile(dbf);
    const t = H.q1(db, "SELECT * FROM restock_auto_events WHERE notify_mode='batch_merge' ORDER BY id DESC LIMIT 1");
    const prod = H.q1(db, 'SELECT restock_auto_version FROM products WHERE id=?', [pid]);
    const uuid = require('crypto').randomUUID();
    db.run(`INSERT INTO restock_auto_events (event_uuid, store_id, product_id, product_name, trigger_source, trigger_fields, before_json, after_json, modes_json, status, epoch, actor, product_auto_version, merge_gen, send_gen, batch_op_uuid, notify_mode, created_at)
            VALUES (?,?,?,?,?,?,?,?,?,'op_merge_queued',?,?,?,?,?,?,?,?)`, [uuid, STORE, pid, '升降批次FX', 'batch_sale_status', '{}', '{}', '{}', t.modes_json, t.epoch, 'fx', prod.restock_auto_version, t.merge_gen, t.send_gen, t.batch_op_uuid, 'batch_merge',
      new Date(Date.now()).toISOString().slice(0, 19).replace('T', ' ')]);
    db.run("UPDATE products SET sale_status='available' WHERE id=?", [pid]); H.saveDbFile(db, dbf); db.close(); void uid; return uuid;
  };
  const tool = (args) => { const out = execFileSync(process.execPath, [path.join(NEW, 'scripts', 'restock-batch-op-rollback-prepare.js'), ...args], { env: { ...process.env, POS_DB_PATH: dbf }, cwd: NEW }).toString(); return JSON.parse(out.split('@@RESULT@@')[1]); };
  const tableHash = async (tables) => { const out = {}; for (const t of tables) out[t] = require('crypto').createHash('sha256').update(JSON.stringify(await q(`SELECT * FROM ${t} ORDER BY id`))).digest('hex').slice(0, 16); return out; };
  try {
    await B.seedDb(dbf, { products: PRODUCTS, members: 20, settings: { restock_notify_enabled: '1' } });
    // ═══════════════ P0：R1 —— 基準資料（一般合併通知） ═══════════════
    await step('P0', 'G', async (E) => {
      await B.start(R1, dbf);
      await adm('PATCH', '/api/product-demand-admin/restock/auto', { enabled: true });
      await adm('PATCH', '/api/product-demand-admin/restock/auto/merge', { enabled: true });
      await prep([P.R], [M.r1]);
      await setStatus(P.R, 'available'); await evIdle([P.R]); B.clock.advance(61000); await sleep(1500);
      await waitFor(async () => calls(M.r1).length >= 1, 5000);
      const api = await adm('POST', '/api/products/batch-sale-status/preview', { product_ids: [P.A], sale_status: 'available', notify_mode: 'inherit' });
      E.calls = calls(M.r1).length; E.r1BatchApi = api.status;
      ok(E.calls === 1 && api.status === 404, 'P0 [RS][TX] R1：一般合併通知正常（1 則）；R1 沒有批次販售狀態 API', 'G', JSON.stringify(E));
      await B.stop();
    });
    // ═══════════════ P1：升級本版 —— 建立各種本批次狀態 ═══════════════
    await step('P1', 'N', async (E) => {
      await B.start(NEW, dbf, { RESTOCK_NOTIFY_BACKOFF_MS: LONG });
      const cols = await q("SELECT name FROM pragma_table_info('restock_merge_groups') WHERE name='batch_op_uuid' UNION ALL SELECT name FROM pragma_table_info('restock_auto_events') WHERE name IN ('batch_op_uuid','notify_mode') UNION ALL SELECT name FROM sqlite_master WHERE name IN ('restock_batch_ops','idx_rmg_op_collecting')");
      const g0 = (await groupsOf(M.r1))[0];
      E.migrate = cols.map((c) => c.name); E.oldGroup = g0 && [g0.status, g0.batch_op_uuid];
      ok(E.migrate.length === 5 && g0 && g0.status === 'accepted' && g0.batch_op_uuid == null, 'P1a [RS][DB] 升級：新增欄位／資料表／索引；R1 既有合併群組不變（沒有操作識別）', 'N', JSON.stringify(E));
      await prep([P.C, P.D], [M.y]); await prep([P.E], [M.z]); await prep([P.F], [M.w]); await prep([P.H], [M.s]); await prep([P.A, P.B, P.M], [M.x]); await prep([P.G], [M.v]);
      ctrl.byUser[M.y] = ['500', '200']; ctrl.byUser[M.w] = ['500', '200']; lineCtl();
      const ry = await bssApply([P.C, P.D, P.E], 'available', 'batch_merge'); // Y（y：C、D）與 Z（z：E）
      const rw = await bssApply([P.F], 'available', 'per_item');              // W（逐品，第一次 500 → 待重試）
      await evIdle([P.C, P.D, P.E, P.F]);
      B.clock.advance(61000);
      await waitFor(async () => { const y = (await groupsOf(M.y))[0], z = (await groupsOf(M.z))[0]; return y && y.status === 'retry_wait' && z && z.status === 'accepted'; }, 10000);
      // S：送出中被中斷（已凍結、保存 key、呼叫 LINE 前停住）
      fs.writeFileSync(gate('hold_merge_after_claim'), '1');
      await bssApply([P.H], 'available', 'batch_merge'); await evIdle([P.H]);
      B.clock.advance(61000);
      await waitFile(gate('reached_merge_after_claim'), 10000);
      // X：本批次合併收集中（A、B）
      const rx = await bssApply([P.A, P.B], 'available', 'batch_merge'); await evIdle([P.A, P.B]);
      const st = { x: (await groupsOf(M.x)).map((g) => g.status), y: (await groupsOf(M.y)).map((g) => g.status), z: (await groupsOf(M.z)).map((g) => g.status), s: (await groupsOf(M.s)).map((g) => g.status),
        w: await q("SELECT b.status, b.pause_reason, d.status AS d, d.attempt_count, d.retry_key FROM restock_notify_batches b JOIN restock_notify_deliveries d ON d.batch_uuid=b.batch_uuid WHERE b.product_id=? AND b.source='auto'", [P.F]) };
      await B.kill(); clearGate();
      E.vEvent = await fxQueueOpEvent(P.G, M.v);
      E.st = st; E.http = [ry.status, rw.status, rx.status];
      E.snap = { y: (await groupsOf(M.y))[0], s: (await groupsOf(M.s))[0], w: st.w[0] };
      ok(st.x.join() === 'op_collecting' && st.y.join() === 'retry_wait' && st.z.join() === 'accepted' && st.s.join() === 'sending' && st.w[0] && st.w[0].d === 'retry_wait' && st.w[0].attempt_count === 1,
        'P1b [API][DB] 停機前狀態：本批次合併收集中（X）、待重試（Y）、已受理（Z）、送出中（S）、本批次逐品待重試（W）＋[FX] 已排隊未入組的本批次合併事件（V）', 'N', JSON.stringify(st));
    });
    const y0 = EVID.P1.snap.y, s0 = EVID.P1.snap.s, w0 = EVID.P1.snap.w;
    // ═══════════════ P2：直接回退 R1（不做回退前處理） ═══════════════
    await step('P2', 'N', async (E) => {
      ctrl.byUser = {}; lineCtl();
      const n0 = { x: calls(M.x).length, y: calls(M.y).length, w: calls(M.w).length, v: calls(M.v).length, s: calls(M.s).length };
      await B.start(R1, dbf);
      await setStatus(P.M, 'available'); await evIdle([P.M]); // R1 一般事件（同一會員 x）
      B.clock.advance(61000); await sleep(1500);
      B.clock.advance(11 * 60000); await sleep(2500);
      await waitFor(async () => calls(M.y).length > n0.y, 6000);
      const gx = await groupsOf(M.x); const gy = (await groupsOf(M.y))[0]; const gs = (await groupsOf(M.s))[0]; const gv = await groupsOf(M.v);
      const ev = await q('SELECT status FROM restock_auto_events WHERE event_uuid=?', [EVID.P1.vEvent]);
      const mx = {}; for (const g of gx) mx[g.status + ':' + (g.batch_op_uuid ? 'op' : 'gen')] = await memOf(g.group_uuid);
      const cy = calls(M.y).slice(n0.y); const cx = calls(M.x).slice(n0.x);
      const w = await q("SELECT b.status, b.pause_reason, d.status AS d, d.attempt_count, d.retry_key FROM restock_notify_batches b JOIN restock_notify_deliveries d ON d.batch_uuid=b.batch_uuid WHERE b.product_id=? AND b.source='auto'", [P.F]);
      E.x = { groups: gx.map((g) => [g.status, g.batch_op_uuid ? 'op' : 'gen']), members: mx, calls: cx.map(textOf) };
      E.y = { st: gy.status, key_same: gy.retry_key === y0.retry_key, text_same: gy.message_text === y0.message_text, calls: cy.map((c) => [textOf(c), c.retry_key === y0.retry_key]) };
      E.s = { st: gs.status, key_same: gs.retry_key === s0.retry_key, calls: calls(M.s).length - n0.s };
      E.v = { ev: ev[0] && ev[0].status, groups: gv.length, calls: calls(M.v).length - n0.v }; E.w = { w, calls: calls(M.w).length - n0.w };
      ok(gx.some((g) => g.status === 'op_collecting' && g.batch_op_uuid) && cx.length === 1 && textOf(cx[0]) === 'M' && Object.entries(mx).every(([k, v]) => k.endsWith(':op') ? JSON.stringify(v) === JSON.stringify([P.A, P.B]) : JSON.stringify(v) === JSON.stringify([P.M])),
        'P2a [RS][DB][TX] R1 期間：本批次群組 X 不被一般事件併入（R1 一般群組只含 M，送出 1 則只含 M）；X 維持原樣、不送出', 'N', JSON.stringify(E.x));
      ok(gy.status === 'accepted' && E.y.key_same && E.y.text_same && cy.length === 1 && cy[0].retry_key === y0.retry_key && textOf(cy[0]) === 'C,D',
        'P2b [RS][DB][TX] 待重試的本批次群組 Y：R1 以同一把 key、同一則凍結內容重試（只含 C、D），不換 key、不改走逐品', 'N', JSON.stringify(E.y));
      ok(gs.status === 'unknown' && E.s.key_same && E.s.calls === 0, 'P2c [RS][DB][TX] 送出中被中斷的 S：R1 開機改為結果待確認（保留 key，不自動重送）', 'N', JSON.stringify(E.s));
      ok(E.v.ev === 'op_merge_queued' && E.v.groups === 0 && E.v.calls === 0, 'P2d [RS][DB][TX] 已排隊的本批次合併事件 V：R1 不認得、不當成一般事件處理（不入組、0 推播）', 'N', JSON.stringify(E.v));
      ok(w[0] && w[0].retry_key === w0.retry_key && w[0].attempt_count === 1 && E.w.calls === 0 && w[0].status === 'paused', 'P2e [RS][DB][TX] 本批次逐品待重試 W：R1 不改成合併、不換 key、不自動續送', 'N', JSON.stringify(E.w));
      await B.stop();
    });
    // ═══════════════ P3：再升級本版 ═══════════════
    await step('P3', 'N', async (E) => {
      const n0 = { x: calls(M.x).length, y: calls(M.y).length, z: calls(M.z).length, s: calls(M.s).length, w: calls(M.w).length, v: calls(M.v).length };
      await B.start(NEW, dbf);
      await sleep(1500); await evIdle([P.G]);
      B.clock.advance(61000); await sleep(2500);
      await waitFor(async () => calls(M.x).length > n0.x && calls(M.v).length > n0.v, 6000);
      const d = { x: calls(M.x).slice(n0.x).map(textOf), v: calls(M.v).slice(n0.v).map(textOf), y: calls(M.y).length - n0.y, z: calls(M.z).length - n0.z, s: calls(M.s).length - n0.s, w: calls(M.w).length - n0.w };
      const gs = (await groupsOf(M.s))[0]; const gv = await groupsOf(M.v);
      E.d = d; E.s = gs.status; E.v = gv.map((g) => [g.status, g.batch_op_uuid ? 'op' : 'gen']);
      ok(d.x.length === 1 && d.x[0] === 'A,B' && d.v.length === 1 && d.y === 0 && d.z === 0 && d.s === 0 && d.w === 0 && gs.status === 'unknown' && gv.every((g) => g.batch_op_uuid),
        'P3 [RS][DB][TX] 再升級：X 依原截止時間送出 1 則（只含 A、B）；V 入組到本批次專屬群組送出 1 則；Y／Z 不重送、S 維持待確認、W 不自動續送', 'N', JSON.stringify(E));
    });
    // ═══════════════ P4：本版建立新的待處理工作 → 停機 → 回退前處理工具（乾跑／實際／再執行） ═══════════════
    await step('P4', 'N', async (E) => {
      await B.stop(); await B.start(NEW, dbf, { RESTOCK_NOTIFY_BACKOFF_MS: LONG });
      await prep([P.I, P.J], [M.x2]); await prep([P.K], [M.w2]); await prep([P.L], [M.w3]); await prep([P.N], [M.v2]);
      ctrl.byUser[M.w2] = ['500', '200']; lineCtl();
      await bssApply([P.K], 'available', 'per_item'); await evIdle([P.K]); await waitFor(async () => calls(M.w2).length >= 1, 5000); await sleep(800);
      await bssApply([P.I, P.J], 'available', 'batch_merge'); await evIdle([P.I, P.J]);
      fs.writeFileSync(gate('hold_after_preview'), '1');
      await bssApply([P.L], 'available', 'per_item'); await waitFile(gate('reached_after_preview'), 8000);
      await B.kill(); clearGate();
      E.v2 = await fxQueueOpEvent(P.N, M.v2);
      const tabs = ['restock_merge_groups', 'restock_merge_members', 'restock_notify_deliveries', 'restock_notify_batches', 'restock_auto_events', 'products'];
      const h0 = await tableHash(tabs);
      const dry = tool([]);
      const h1 = await tableHash(tabs);
      const app = tool(['--apply']);
      const again = tool(['--apply']);
      const x2 = (await groupsOf(M.x2))[0]; const dx2 = await q('SELECT status, claim FROM restock_notify_deliveries WHERE line_user_id=?', [M.x2]);
      const w2 = await q("SELECT b.status, b.pause_reason, d.status AS d, d.attempt_count, d.retry_key, d.claim FROM restock_notify_batches b JOIN restock_notify_deliveries d ON d.batch_uuid=b.batch_uuid WHERE b.product_id=? AND b.source='auto'", [P.K]);
      const w3 = await q("SELECT status, pause_reason FROM restock_notify_batches WHERE product_id=? AND source='auto'", [P.L]);
      const evs = await q('SELECT product_id, status, reason FROM restock_auto_events WHERE product_id IN (?,?)', [P.L, P.N]);
      E.dry = dry; E.app = app; E.again = again; E.same = JSON.stringify(h0) === JSON.stringify(h1);
      E.after = { x2: x2 && [x2.status, x2.reason], dx2, w2, w3, evs };
      ok(dry.plan.op_groups_unattempted >= 1 && dry.plan.op_events >= 2 && dry.plan.per_item_batches >= 2 && E.same, 'P4a [TOOL][DB] 乾跑：列出將處理的數量，資料完全不變', 'N', JSON.stringify({ dry: dry.plan, same: E.same }));
      ok(app.applied && Object.values(app.remaining_after_apply).filter((v) => typeof v === 'number').every((v, i, a) => true) && app.remaining_after_apply.op_groups_unattempted === 0 && app.remaining_after_apply.op_events === 0 && app.remaining_after_apply.per_item_batches === 0
        && again.plan.op_groups_unattempted === 0 && again.plan.op_events === 0 && again.plan.per_item_batches === 0,
      'P4b [TOOL] 實際執行後剩餘 0；再執行一次為 0（冪等）', 'N', JSON.stringify({ app: app.remaining_after_apply, again: again.plan }));
      ok(x2.status === 'cancelled' && x2.reason === 'rollback_prepare' && dx2.every((d) => d.status === 'cancelled' && d.claim == null)
        && w2[0] && w2[0].status === 'paused' && w2[0].pause_reason === 'rollback_prepare' && w2[0].attempt_count === 1 && w2[0].retry_key && w2[0].claim === 1
        && w3.every((b) => b.status === 'expired') && evs.every((e) => e.status === 'cancelled' && e.reason === 'rollback_prepare'),
      'P4c [TOOL][DB] 從未嘗試的本批次群組作廢並釋放名額；曾嘗試的逐品項目保留 key、嘗試次數與名額並暫停；未處理事件取消；預覽作廢；不刪任何列', 'N', JSON.stringify(E.after));
    });
    // ═══════════════ P5：處理後回退 R1 → 再升級 ═══════════════
    await step('P5', 'N', async (E) => {
      const n0 = { x2: calls(M.x2).length, w2: calls(M.w2).length, w3: calls(M.w3).length, v2: calls(M.v2).length };
      ctrl.byUser = {}; lineCtl();
      await B.start(R1, dbf);
      B.clock.advance(61000); await sleep(1200); B.clock.advance(11 * 60000); await sleep(1500);
      const day = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
      const pv = await adm('POST', '/api/product-demand-admin/restock/preview', { product_id: P.I, fulfillment_mode: 'takeout', supply_date: day });
      const r1 = { x2: calls(M.x2).length - n0.x2, w2: calls(M.w2).length - n0.w2, w3: calls(M.w3).length - n0.w3, v2: calls(M.v2).length - n0.v2 };
      await B.stop();
      await B.start(NEW, dbf); B.clock.advance(61000); await sleep(2000);
      const nw = { x2: calls(M.x2).length - n0.x2, w2: calls(M.w2).length - n0.w2, w3: calls(M.w3).length - n0.w3, v2: calls(M.v2).length - n0.v2 };
      const x2 = (await groupsOf(M.x2))[0];
      E.r1 = r1; E.preview = pv.json && pv.json.data && pv.json.data.stats; E.nw = nw; E.x2 = x2 && x2.status;
      ok(Object.values(r1).every((v) => v === 0) && E.preview && E.preview.exclusions.in_other_batch === 0 && E.preview.consented_users === 1,
        'P5a [RS][API][TX] 處理後的 R1：不發送任何已處理工作；被釋放的名額可由 R1 手動通知重新取得（預覽不再顯示「已在其他批次處理」）', 'N', JSON.stringify({ r1, preview: E.preview }));
      ok(Object.values(nw).every((v) => v === 0) && x2.status === 'cancelled', 'P5b [RS][TX] 再升級本版：已處理的工作不復活（0 推播）', 'N', JSON.stringify({ nw, x2: E.x2 }));
    });
    // ═══════════════ P6：MBV2 —— 本版匯出 → 新環境跨店匯入（只作歷史）；R1 匯入本版備份不發送 ═══════════════
    await step('P6', 'N', async (E) => {
      // 先在本版製造一個收集中的本批次群組，確保備份內有「未完成」的本批次工作
      //   （草稿 1 誤用 P0 已通知過的會員 r1，同一週期已受理 → 沒有新群組，備份內沒有未完成的本批次工作；改用新會員 p6）
      await setStatus(P.R, 'paused'); await prep([P.R], [M.p6]);
      await bssApply([P.R], 'available', 'batch_merge'); await evIdle([P.R]);
      E.pre = (await groupsOf(M.p6)).map((g) => g.status);
      const exp = await H.download(env.base, env.tok, '/api/migration/v2/export?categories=products,product_demand,restock_notify,settings');
      const txt = exp.buf.toString('utf8');
      const bk = path.join(dir, 'bss-backup.json'); fs.writeFileSync(bk, exp.buf);
      E.exp = { status: exp.status, opCollecting: txt.includes('op_collecting'), opsTable: txt.includes('restock_batch_ops'), gen: txt.includes('restock_notify_send_gen') };
      await B.stop();
      const results = {};
      for (const [tag, root] of [['new', NEW], ['r1', R1]]) {
        const dbM = path.join(H.tmpDir('bssr-mbv2-' + tag), 'pos.db');
        { let s2 = await H.startServer(dbM); await s2.stop(); const db = await H.openDbFile(dbM); require('./lib/mbv2-seed').seedStore001(db); H.saveDbFile(db, dbM); db.close(); }
        const before = B.mf.calls().length;
        await B.start(root, dbM);
        const tok2 = await H.login(env.base, 'store_002', 'pw002');
        const up = await H.uploadRaw(env.base, tok2, bk, { name: 'bss.json' });
        const im = up.json && up.json.upload_id ? await H.previewAndImport(env.base, tok2, up.json.upload_id, { mode: 'merge', categories: ['products', 'product_demand', 'restock_notify', 'settings'], allow_cross_store: true }) : null;
        await B.stop(); await B.start(root, dbM); B.clock.advance(61000); await sleep(2500);
        const g2 = await q("SELECT status, import_source FROM restock_merge_groups WHERE store_id='store_002'");
        results[tag] = { import: im && im.import && im.import.status, groups: g2.length, open: g2.filter((g) => ['collecting', 'op_collecting', 'due', 'sending', 'retry_wait'].includes(g.status)).length, allImported: g2.every((g) => !!g.import_source), calls: B.mf.calls().length - before };
        await B.stop();
      }
      E.results = results;
      ok(E.pre.join() === 'op_collecting' && exp.status === 200 && E.exp.opCollecting && !E.exp.opsTable && !E.exp.gen, 'P6a [API] 本版匯出：本批次群組隨「補貨通知紀錄」匯出；操作紀錄表與發送世代不匯出', 'N', JSON.stringify(E.exp));
      ok(results.new.import === 'done' && results.new.groups > 0 && results.new.open === 0 && results.new.allImported && results.new.calls === 0,
        'P6b [RS][DB][TX] 新環境跨店匯入：全部只作歷史（收集中的本批次群組轉為已取消），不自動發送', 'N', JSON.stringify(results.new));
      ok(results.r1.import === 'done' && results.r1.calls === 0 && results.r1.allImported, 'P6c [RS][DB][TX] R1 匯入本版備份：成功、不發送任何通知', 'N', JSON.stringify(results.r1));
    });
    ok(B.mf.real() === 0, 'P7 [TX] 真實 LINE 呼叫 0', 'G', JSON.stringify({ real: B.mf.real() }));
  } catch (e) {
    H.fail('腳本例外', String(e && e.stack || e));
  } finally { await B.stop(); }
  const s = H.summary();
  const out = { script: path.basename(__filename), root: NEW, r1_root: R1, pass: s.passCount, fail: s.failCount, results: s.results, cases: META, evidence: EVID, real_line_calls: B.mf.real() };
  if (process.env.BSSR_RESULT_FILE) fs.writeFileSync(process.env.BSSR_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${s.passCount} 通過／${s.failCount} 失敗`);
  process.exit(s.failCount ? 1 : 0);
})();
