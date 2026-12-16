#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-3-batch-sale-status-notify-mode.js
// R54.4／MBV2-HF1-C6.3 延伸：今日販售管理「批次販售狀態」＋「本次通知方式」—— 後端驗收（同一份定稿腳本先跑未修改 R1，再跑候選）
//
// 分類：N＝本輪新增能力／缺口（未修改 R1 沒有批次 API，失敗為預期差異）；G＝既有保護（兩版都必須通過）。
// 層級：[API] 正式路由（node server.js 子程序＋檔案型暫存 SQLite）；[DB] 直接讀暫存資料庫檔；[TX] 模擬 LINE 的實際 HTTP 呼叫紀錄；
//       [RS] 同一資料庫檔重新啟動受測服務；[FX] 故障注入（只在 RESTOCK_AUTO_TEST_HOOKS=1 的測試服務生效）。
// 替身只在外部 I/O、時鐘與故障注入點：模擬 LINE（有狀態，retry key 已受理再送回 409）＋送達後暫停閘門、可控時鐘、外部網路阻擋。
//   資格、防重、可訂判斷、合併與提交函式都沒有替換。真實 LINE／LINE Pay 呼叫必須為 0。
// 環境變數：BSS_ONLY（逗號分隔案例）、BSS_RESULT_FILE（結果 JSON）
'use strict';
const fs = require('fs');
const path = require('path');
const B = require('./lib/bss-common').make('bss');
const { H, STORE, U, sleep, adm, pub, q, reg, calls, waitFor, bssPreview, bssApply, newKey, gate, clearGate, ctrl, lineCtl, env, RealDate } = B;
const { META, EVID, ok, step: step0 } = require('./lib/bss-common').cases(H);
const ONLY = (process.env.BSS_ONLY || '').split(',').filter(Boolean);
const step = (n, c, f) => step0(n, c, f, ONLY);

let pidSeq = 901; const PIDS = {};
const P = (k) => { if (!PIDS[k]) PIDS[k] = pidSeq++; return PIDS[k]; };
const KEYS = ['s1a', 's1b', 's1c', 's2a', 's2b', 's2c', 's2d', 's2x', 's3a', 's3b', 's4a', 's4b', 's5a', 's5b', 's6a',
  'm1a', 'm1b', 'm2a', 'm2b', 'm2c', 'm2d', 'm2e', 'm3a', 'm3b', 'm4a', 'm4b', 'm5a', 'm5b', 'm5c', 'm6a', 'm6b', 'm6c', 'm7a', 'm7b', 'm7e',
  'm8a', 'm8b', 'm8c', 'm9a', 'm9b', 'm10a', 'm10b', 'm11a', 'm12a', 'm13a', 'm13b', 'm14a', 'm14b', 'm15a', 'm15c', 'm15d', 'm15e', 'g1a', 'g1b', 'g2a', 'g3a'];
const PRODUCTS = [[701, '測試招牌飯', 0, 'available'], ...KEYS.map((k, i) => [P(k), '批次' + k, i + 1, 'paused', { quota: 50, price: 100 }])];

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.3 延伸 批次販售狀態／本次通知方式 後端驗收 ══════════');
  const hasApi = fs.existsSync(path.join(H.ROOT, 'utils', 'restockBatchOps.js'));
  console.log('受測程式：' + H.ROOT + '　批次 API：' + (hasApi ? '有' : '無（未修改 R1）'));
  const dir = H.tmpDir('bss'); const dbf = path.join(dir, 'pos.db');
  try {
    await B.seedDb(dbf, { products: PRODUCTS, members: 60, settings: { restock_notify_enabled: '1' } });
    await B.start(H.ROOT, dbf);
    const part = (pid, on = true) => adm('PATCH', `/api/product-demand-admin/restock/auto/products/${pid}`, { enabled: on });
    const autoOn = (on = true) => adm('PATCH', '/api/product-demand-admin/restock/auto', { enabled: on });
    const mergeSet = (on) => adm('PATCH', '/api/product-demand-admin/restock/auto/merge', { enabled: on });
    const master = (on) => adm('PATCH', '/api/product-demand-admin/restock/settings', { send_enabled: on });
    const setStatus = (pid, st) => adm('PATCH', `/api/products/${pid}/line-status`, { sale_status: st });
    const statusOf = async (ids) => Object.fromEntries((await q(`SELECT id, sale_status FROM products WHERE id IN (${ids.map(() => '?').join(',')})`, ids)).map((r) => [r.id, r.sale_status]));
    const eventsOf = async (pids) => q(`SELECT * FROM restock_auto_events WHERE product_id IN (${pids.map(() => '?').join(',')}) ORDER BY id`, pids);
    const groupsOf = async (u) => q('SELECT * FROM restock_merge_groups WHERE line_user_id=? ORDER BY id', [u]);
    const membersOf = async (g) => q("SELECT product_id, status, exclusion_reason FROM restock_merge_members WHERE group_uuid=? ORDER BY id", [g]);
    const opRows = async () => q('SELECT * FROM restock_batch_ops ORDER BY id').catch(() => []);
    const busy = ['queued', 'processing', 'merge_queued', 'merge_processing', 'op_queued', 'op_processing', 'op_merge_queued', 'op_merge_processing'];
    const evIdle = async (pids) => waitFor(async () => { const e = await eventsOf(pids); return e.every((x) => !busy.includes(x.status)) ? e : null; });
    const settled = async (u, ms = 8000) => waitFor(async () => { const gs = await groupsOf(u); return gs.every((g) => !['collecting', 'op_collecting', 'due', 'sending'].includes(g.status)) ? gs : null; }, ms);
    const prep = async (pids, users, pref = 'takeout') => { for (const pid of pids) await part(pid, true); for (const u of users) for (const pid of pids) await reg(u, pid, pref); };
    const textHas = (t, keys) => keys.every((k) => t.includes('批次' + k));
    const textNone = (t, keys) => keys.every((k) => !t.includes('批次' + k));
    lineCtl();
    { const a = await autoOn(true); const m = await mergeSet(true); ok(a.status === 200 && m.status === 200, 'S0 [API] 前置：自動通知、合併開關開啟（發送總開關已開）', 'G', JSON.stringify({ a: a.status, m: m.status })); }
    const settingsSnap = async () => q("SELECT key, value FROM settings WHERE store_id='store_001' AND key IN ('restock_auto_merge_enabled','restock_auto_merge_gen','restock_auto_notify_enabled','restock_auto_notify_epoch','restock_notify_enabled','restock_notify_send_gen') ORDER BY key");
    const set0 = await settingsSnap();

    // ═══════════════ S1：輸入驗證、整批拒絕 ═══════════════
    await step('S1', 'N', async (E) => {
      const [a, b, c] = ['s1a', 's1b', 's1c'].map(P);
      const before = await statusOf([a, b, c]); const ops0 = (await opRows()).length;
      const pv = await bssPreview([a, b], 'available', 'inherit');
      const r = {
        preview: pv.status, empty: (await bssApply([], 'available', 'inherit', { expected: {} })).status,
        dup: (await bssApply([a, a], 'available', 'inherit', { expected: { [a]: 'x' } })).status,
        badStatus: (await bssApply([a], 'sold_out', 'inherit', { expected: { [a]: 'x' } })).status,
        badMode: (await bssApply([a], 'available', 'merge_all', { expected: { [a]: 'x' } })).status,
        missing: (await bssApply([a, 99999], 'available', 'inherit', { expected: { [a]: 'x', 99999: 'x' } })).status,
        noPreview: (await adm('POST', '/api/products/batch-sale-status', { op_key: newKey(), product_ids: [a], sale_status: 'available', notify_mode: 'inherit' })).status,
        noAuth: (await H.api(env.base, '', 'POST', '/api/products/batch-sale-status', { op_key: newKey(), product_ids: [a], sale_status: 'available', notify_mode: 'inherit', expected: { [a]: 'x' } })).status,
      };
      const after = await statusOf([a, b, c]); const ops1 = (await opRows()).length;
      E.r = r; E.unchanged = JSON.stringify(before) === JSON.stringify(after); E.ops = [ops0, ops1];
      ok(pv.status === 200 && pv.json.data.items.length === 2 && pv.json.data.items.every((i) => /^[0-9a-f]{24}$/.test(i.fingerprint) && i.from === 'paused' && i.to === 'available'),
        'S1a [API] 預覽回傳選取商品名稱、原狀態→新狀態與相關欄位指紋（只讀）', 'N', JSON.stringify(pv.json && pv.json.data && pv.json.data.items));
      ok(r.empty === 400 && r.dup === 400 && r.badStatus === 400 && r.badMode === 400 && r.missing === 404 && r.noPreview === 400 && r.noAuth === 401 && E.unchanged && ops1 === ops0,
        'S1b [API][DB] 空選取、重複 ID、非法狀態、非法通知方式、不存在 ID、未經確認清單、未登入：整批拒絕，商品與操作紀錄都不變', 'N', JSON.stringify(E));
    });

    // ═══════════════ S2：四種狀態逐一套用；未選商品不變；確認前（只預覽）不變 ═══════════════
    await step('S2', 'N', async (E) => {
      const [a, b, c, d, xx] = ['s2a', 's2b', 's2c', 's2d', 's2x'].map(P);
      await setStatus(a, 'available'); await setStatus(b, 'available');
      const all = [a, b, c, d, xx];
      const s0 = await statusOf(all);
      const pvr = await bssPreview([a, b], 'sold_out_indefinitely', 'inherit'); // 只預覽（取消）
      const sPv = await statusOf(all);
      const seq = [];
      for (const st of ['sold_out_today', 'paused', 'sold_out_indefinitely', 'available']) {
        const r = await bssApply([a, b, c], st, 'inherit');
        seq.push({ st, http: r.status, applied: r.json && r.json.data && r.json.data.counts, after: await statusOf(all) });
      }
      E.s0 = s0; E.sPv = sPv; E.seq = seq;
      // 前置：預覽確實由批次 API 回應（未修改 R1 沒有此 API，404 不算「取消不變」的有效成立）
      ok(pvr.status === 200 && JSON.stringify(s0) === JSON.stringify(sPv), 'S2a [API][DB] 只預覽、未按確認（取消）：商品狀態完全不變', 'N', JSON.stringify({ s0, sPv }));
      ok(seq.every((z) => z.http === 200 && [a, b, c].every((id) => z.after[id] === z.st)),
        'S2b [API][DB] 今日完售／暫停販售／長期下架／正常販售逐一多選套用，勾選商品寫入對應狀態', 'N', JSON.stringify(seq.map((z) => ({ st: z.st, http: z.http, after: z.after }))));
      ok(seq.every((z) => z.http === 200 && z.after[d] === s0[d] && z.after[xx] === s0[xx]),
        'S2c [API][DB] 未勾選商品（同店其他商品）在每一次套用後都保持原狀', 'N', JSON.stringify(seq.map((z) => ({ d: z.after[d], x: z.after[xx] }))));
      ok(seq.every((z) => z.applied && z.applied.applied === 3 && z.applied.unchanged === 0),
        'S2d [API] 回應分開列出已套用與未變更數量', 'N', JSON.stringify(seq.map((s) => s.applied)));
      const ev = await eventsOf([a, b, c]);
      ok(seq.every((z) => z.http === 200) && ev.length === 0, 'S2e [DB] 未參與自動通知的商品：任何狀態變更都不建立通知事件', 'N', JSON.stringify(ev.map((e) => e.status)));
    });

    // ═══════════════ S3：交易中途故障 → 整批回滾 ═══════════════
    await step('S3', 'N', async (E) => {
      const [a, b] = ['s3a', 's3b'].map(P); const u = U(3);
      await prep([a, b], [u]);
      const s0 = await statusOf([a, b]); const ops0 = (await opRows()).length; const ev0 = (await eventsOf([a, b])).length;
      fs.writeFileSync(gate('fault_batch_status_mid'), '1');
      const r = await bssApply([a, b], 'available', 'batch_merge');
      fs.unlinkSync(gate('fault_batch_status_mid'));
      await sleep(500);
      const s1 = await statusOf([a, b]); const ops1 = (await opRows()).length; const ev1 = (await eventsOf([a, b])).length;
      E.r = { http: r.status, code: r.json && r.json.code }; E.s = [s0, s1]; E.ops = [ops0, ops1]; E.ev = [ev0, ev1];
      ok(r.status === 500 && JSON.stringify(s0) === JSON.stringify(s1) && ops0 === ops1 && ev0 === ev1 && calls(u).length === 0,
        'S3 [API][FX][DB] 第一項商品寫入後故障：整批回滾（商品、操作紀錄、通知事件都沒有留下），0 推播', 'N', JSON.stringify(E));
    });

    // ═══════════════ S4：確認後衝突（指紋，不靠秒級 updated_at） ═══════════════
    await step('S4', 'N', async (E) => {
      const [a, b] = ['s4a', 's4b'].map(P);
      const pv = await bssPreview([a, b], 'available', 'inherit');
      const exp = {}; for (const it of pv.json.data.items) exp[String(it.product_id)] = it.fingerprint;
      const u0 = (await q('SELECT updated_at FROM products WHERE id=?', [b]))[0].updated_at;
      await part(b, true); // 只改「參與自動通知」：不更新 updated_at，但屬於相關欄位
      const u1 = (await q('SELECT updated_at FROM products WHERE id=?', [b]))[0].updated_at;
      const r1 = await bssApply([a, b], 'available', 'inherit', { expected: exp });
      const s1 = await statusOf([a, b]);
      // 同一秒內另一人改狀態（paused → sold_out_today）
      const pv2 = await bssPreview([a], 'available', 'inherit'); const exp2 = { [a]: pv2.json.data.items[0].fingerprint };
      await setStatus(a, 'sold_out_today');
      const r2 = await bssApply([a], 'available', 'inherit', { expected: exp2 });
      const s2 = await statusOf([a]);
      E.updated = [u0, u1]; E.r1 = { http: r1.status, code: r1.json && r1.json.code, conflicts: r1.json && r1.json.conflicts }; E.s1 = s1; E.r2 = { http: r2.status, code: r2.json && r2.json.code }; E.s2 = s2;
      ok(r1.status === 409 && r1.json.code === 'CONFLICT' && (r1.json.conflicts || []).some((c) => c.product_id === b) && s1[a] === 'paused' && s1[b] === 'paused' && u0 === u1,
        'S4a [API][DB] 預覽後他人只改了「參與自動通知」（updated_at 未變）：提交回報衝突、整批不寫入', 'N', JSON.stringify(E));
      ok(r2.status === 409 && s2[a] === 'sold_out_today', 'S4b [API][DB] 預覽後同一秒內他人改了販售狀態：回報衝突，不蓋掉較新的設定', 'N', JSON.stringify({ r2: E.r2, s2 }));
    });

    // ═══════════════ S5：防連按／網路重試（持久化操作鍵） ═══════════════
    await step('S5', 'N', async (E) => {
      const [a, b] = ['s5a', 's5b'].map(P); const u = U(5);
      await prep([a, b], [u]);
      const pv = await bssPreview([a, b], 'available', 'batch_merge');
      const exp = {}; for (const it of pv.json.data.items) exp[String(it.product_id)] = it.fingerprint;
      const key = newKey();
      const body = { op_key: key, product_ids: [a, b], sale_status: 'available', notify_mode: 'batch_merge', expected: exp };
      const [r1, r2] = await Promise.all([adm('POST', '/api/products/batch-sale-status', body), adm('POST', '/api/products/batch-sale-status', body)]);
      const r3 = await adm('POST', '/api/products/batch-sale-status', body); // 成功但回應遺失後重送
      const r4 = await adm('POST', '/api/products/batch-sale-status', { ...body, sale_status: 'paused' }); // 同鍵異內容
      await evIdle([a, b]);
      const ops = (await opRows()).filter((o) => o.op_key === key);
      const ev = await eventsOf([a, b]);
      B.clock.advance(61000); await sleep(1500); await settled(u);
      E.http = [r1.status, r2.status, r3.status, r4.status]; E.replayed = [r1.json.data && r1.json.data.replayed, r2.json.data && r2.json.data.replayed, r3.json.data && r3.json.data.replayed];
      E.ops = ops.length; E.ev = ev.length; E.op_uuid = [r1.json.data && r1.json.data.op_uuid, r3.json.data && r3.json.data.op_uuid]; E.calls = calls(u).length; E.r4 = r4.json && r4.json.code;
      ok(r1.status === 200 && r2.status === 200 && r3.status === 200 && E.replayed.filter(Boolean).length === 2 && ops.length === 1 && ev.length === 2 && E.op_uuid[0] === E.op_uuid[1],
        'S5a [API][DB] 同一操作鍵連按兩次＋回應遺失後重送：只套用一次、只建立一組事件，重送取回第一次的結果（replayed）', 'N', JSON.stringify(E));
      ok(r4.status === 409 && r4.json.code === 'OP_KEY_REUSED' && (await statusOf([a]))[a] === 'available', 'S5b [API][DB] 同一操作鍵、不同內容：拒絕（409），不改商品', 'N', JSON.stringify({ r4: E.r4 }));
      ok(calls(u).length === 1, 'S5c [TX] 重送不產生第二則通知（1 則）', 'N', JSON.stringify({ calls: calls(u).length }));
    });

    // ═══════════════ S6：跨店／功能授權 ═══════════════
    await step('S6', 'N', async (E) => {
      const a = P('s6a');
      // 前置：本店員工對同一商品的預覽確實成立（避免未修改 R1 因路由不存在回 404 而空成立）
      const own = await bssPreview([a], 'available', 'inherit'); E.ownPreview = own.status;
      const tok2 = await H.login(env.base, 'store_002', 'pw002');
      const r1 = await bssApply([a], 'available', 'inherit', { tok: tok2, expected: { [a]: 'x' } });
      const r1p = await bssPreview([a], 'available', 'inherit', tok2);
      E.noLicense = [r1.status, r1p.status];
      const s1 = (await statusOf([a]))[a];
      ok(own.status === 200 && [403, 404].includes(r1.status) && [403, 404].includes(r1p.status) && s1 === 'paused', 'S6a [API][DB] 他店員工（未開通 LINE 點餐）：預覽與提交都拒絕，本店商品不變', 'N', JSON.stringify({ E, s1 }));
      // 開通 store_002 的授權後：仍以後端身分判定店別，本店商品 ID 對他店一律「找不到」
      await B.stop();
      { const db = await H.openDbFile(dbf); db.run("INSERT OR REPLACE INTO licenses (store_id, store_name, plan, active, features) SELECT 'store_002', '第二店', plan, active, features FROM licenses WHERE store_id='store_001'"); H.saveDbFile(db, dbf); db.close(); }
      await B.start(H.ROOT, dbf);
      const tok3 = await H.login(env.base, 'store_002', 'pw002');
      const r2p = await bssPreview([a], 'available', 'inherit', tok3);
      const r2 = await bssApply([a], 'available', 'inherit', { tok: tok3, expected: { [a]: 'x' } });
      const s2 = (await statusOf([a]))[a];
      E.cross = [r2p.status, r2.status];
      ok(own.status === 200 && r2p.status === 404 && r2.status === 404 && r2.json && r2.json.code === 'PRODUCT_NOT_FOUND' && s2 === 'paused', 'S6b [API][DB] 他店員工帶本店商品 ID：整批「找不到」、本店商品不變（不揭露他店資料）', 'N', JSON.stringify({ cross: E.cross, s2 }));
    });

    // ═══════════════ M1：本批次合併——同會員兩項一則；只登記一項的會員只看到那一項 ═══════════════
    await step('M1', 'N', async (E) => {
      const [a, b] = ['m1a', 'm1b'].map(P); const u1 = U(11), u2 = U(12);
      await prep([a, b], [u1]); await part(a); await reg(u2, a);
      const r = await bssApply([a, b], 'available', 'batch_merge');
      await evIdle([a, b]);
      const g1 = await groupsOf(u1), g2 = await groupsOf(u2);
      E.pre = { http: r.status, n: r.json && r.json.data && r.json.data.counts, g1: g1.map((g) => [g.status, g.batch_op_uuid]), g2: g2.map((g) => [g.status, g.batch_op_uuid]) };
      const pre0 = calls(u1).length;
      B.clock.advance(61000); await sleep(1500); await settled(u1); await settled(u2);
      const c1 = calls(u1), c2 = calls(u2);
      E.c1 = c1.map((c) => c.text.split('\n').slice(0, 7).join('|')); E.c2 = c2.map((c) => c.text.split('\n').slice(0, 7).join('|'));
      ok(r.status === 200 && g1.length === 1 && g1[0].status === 'op_collecting' && g1[0].batch_op_uuid === r.json.data.op_uuid && pre0 === 0,
        'S/M1pre [API][DB] 本批次合併：建立本次操作專屬群組（op_collecting，記錄操作識別），等候期間 0 推播', 'N', JSON.stringify(E.pre));
      ok(c1.length === 1 && textHas(c1[0].text, ['m1a', 'm1b']), 'M1a [TX] 同一會員登記並同意 A、B：同一則訊息含 A、B', 'N', JSON.stringify(E.c1));
      ok(c2.length === 1 && textHas(c2[0].text, ['m1a']) && textNone(c2[0].text, ['m1b']), 'M1b [TX] 只登記 A 的會員：只收到含 A 的一則，不附帶未登記的 B', 'N', JSON.stringify(E.c2));
    });

    // ═══════════════ M2：操作隔離——批次 X、批次 Y 與一般自動事件 E 落在同一分鐘，分三組 ═══════════════
    await step('M2', 'N', async (E) => {
      const [a, b, c, d, e] = ['m2a', 'm2b', 'm2c', 'm2d', 'm2e'].map(P); const u = U(13);
      await prep([a, b, c, d, e], [u]);
      const rx = await bssApply([a, b], 'available', 'batch_merge');
      const ry = await bssApply([c, d], 'available', 'batch_merge');
      await setStatus(e, 'available'); // 一般自動事件（全店合併開啟 → 一般合併群組）
      await evIdle([a, b, c, d, e]);
      const gs = await groupsOf(u);
      const mem = {}; for (const g of gs) mem[g.group_uuid] = (await membersOf(g.group_uuid)).map((m) => m.product_id);
      E.groups = gs.map((g) => ({ st: g.status, op: g.batch_op_uuid, members: mem[g.group_uuid], due_ms: g.due_at_ms - g.window_start_ms }));
      B.clock.advance(61000); await sleep(1500); await settled(u);
      const cs = calls(u);
      E.calls = cs.map((x) => x.text.split('\n').filter((l) => l.startsWith('・')).join(','));
      const opX = rx.json.data.op_uuid, opY = ry.json.data.op_uuid;
      const gx = gs.find((g) => g.batch_op_uuid === opX), gy = gs.find((g) => g.batch_op_uuid === opY), ge = gs.find((g) => g.batch_op_uuid == null);
      ok(gs.length === 3 && gx && gy && ge && JSON.stringify(mem[gx.group_uuid].sort()) === JSON.stringify([a, b].sort()) && JSON.stringify(mem[gy.group_uuid].sort()) === JSON.stringify([c, d].sort()) && JSON.stringify(mem[ge.group_uuid]) === JSON.stringify([e]),
        'M2a [API][DB] 同會員、同日同方式、同一分鐘：批次 X（A、B）、批次 Y（C、D）、一般自動事件（E）分成三個群組', 'N', JSON.stringify(E.groups));
      ok(cs.length === 3 && cs.some((x) => textHas(x.text, ['m2a', 'm2b']) && textNone(x.text, ['m2c', 'm2d', 'm2e'])) && cs.some((x) => textHas(x.text, ['m2c', 'm2d']) && textNone(x.text, ['m2a', 'm2b', 'm2e'])) && cs.some((x) => textHas(x.text, ['m2e']) && textNone(x.text, ['m2a', 'm2b', 'm2c', 'm2d'])),
        'M2b [TX] 三則訊息內容互不混入（X 只含 A、B；Y 只含 C、D；一般只含 E）', 'N', JSON.stringify(E.calls));
    });

    // ═══════════════ M3／M4：本批次逐品——全域合併開／關都不被吸收、不等 60 秒 ═══════════════
    for (const [name, mergeOn, ks, uid] of [['M3', true, ['m3a', 'm3b'], 14], ['M4', false, ['m4a', 'm4b'], 15]]) {
      await step(name, 'N', async (E) => {
        const ids = ks.map(P); const u = U(uid);
        await prep(ids, [u]);
        await mergeSet(mergeOn);
        const r = await bssApply(ids, 'available', 'per_item');
        await evIdle(ids);
        await waitFor(async () => calls(u).length >= 2, 6000);
        const cs = calls(u); const gs = await groupsOf(u); const ev = await eventsOf(ids);
        E.r = r.status; E.calls = cs.map((x) => x.text.split('\n').filter((l) => l.startsWith('【') || l.includes('批次')).join('|')); E.groups = gs.length; E.ev = ev.map((e) => [e.status, e.notify_mode, e.send_gen]);
        ok(r.status === 200 && cs.length === 2 && cs.some((x) => textHas(x.text, [ks[0]]) && textNone(x.text, [ks[1]])) && cs.some((x) => textHas(x.text, [ks[1]]) && textNone(x.text, [ks[0]])) && gs.length === 0,
          `${name}a [API][TX][DB] 全域合併${mergeOn ? '開啟' : '關閉'}時選「本批次逐品通知」：兩項各自一則，不進任何合併群組，且未推進時鐘（不等 60 秒）`, 'N', JSON.stringify(E));
        // 草稿 3：未修改 R1 沒有事件時 every() 為空成立 → 另要求恰好兩個事件
        ok(ev.length === 2 && ev.every((e) => e.notify_mode === 'per_item' && e.send_gen != null && e.merge_gen == null), `${name}b [DB] 逐品事件記錄操作方式與發送總開關世代、沒有合併世代`, 'N', JSON.stringify(E.ev));
        await mergeSet(true);
      });
    }

    // ═══════════════ M5：只有一項真正恢復／全不合格 ═══════════════
    await step('M5', 'N', async (E) => {
      const [a, b, c] = ['m5a', 'm5b', 'm5c'].map(P); const u = U(16), u2 = U(17);
      await prep([a, b], [u]);
      await setStatus(b, 'available'); await evIdle([b]); B.clock.advance(61000); await sleep(1200); await settled(u);
      const base = calls(u).length; // b 先前已經恢復並通知過（基準）
      const r = await bssApply([a, b], 'available', 'batch_merge');
      await evIdle([a, b]); B.clock.advance(61000); await sleep(1500); await settled(u);
      const cs = calls(u).slice(base);
      E.items = r.json && r.json.data && r.json.data.items.map((i) => [i.product_id, i.changed, i.notify]); E.calls = cs.map((x) => x.text.split('\n').filter((l) => l.startsWith('・')).join(','));
      ok(r.status === 200 && cs.length === 1 && textHas(cs[0].text, ['m5a']) && textNone(cs[0].text, ['m5b']) && E.items.find((i) => i[0] === b)[2].reason === 'unchanged',
        'M5a [API][TX] 勾選兩項、其中一項本來就是正常販售：只通知真正恢復的一項（不為湊數納入），未變更項目回報「未變更」', 'N', JSON.stringify(E));
      // 全不合格：參與但登記者未同意通知
      await part(c, true);
      const rr = await pub('POST', '/api/product-demand/register', { member_session: B.S(u2), product_id: c, desired_qty: 4, fulfillment_pref: 'takeout' });
      const r2 = await bssApply([c], 'available', 'batch_merge');
      await evIdle([c]);
      const det = await adm('GET', '/api/products/batch-sale-status/' + (r2.json && r2.json.data && r2.json.data.op_uuid));
      B.clock.advance(61000); await sleep(1200);
      const ev = det.json && det.json.data && det.json.data.events[0];
      E.none = { reg: rr.json && rr.json.data && rr.json.data.consent_outcome, ev: ev && [ev.status, ev.reason, JSON.stringify(ev.details.map((d) => d.exclusions))], calls: calls(u2).length, groups: (await groupsOf(u2)).length };
      ok(r2.status === 200 && ev && ev.status === 'skipped' && JSON.stringify(ev.details).includes('no_consent') && calls(u2).length === 0 && E.none.groups === 0,
        'M5b [API][DB][TX] 有效登記但未同意通知：狀態照常套用，操作明細以後端實際狀態顯示「未同意通知」排除，不建立群組、0 推播', 'N', JSON.stringify(E.none));
    });

    // ═══════════════ M6：確認後設定變動——合併被關閉時不改走逐品；發送總開關關閉時只改狀態 ═══════════════
    await step('M6', 'N', async (E) => {
      const [a, b] = ['m6a', 'm6b'].map(P); const u = U(18);
      await prep([a, b], [u]);
      const pv = await bssPreview([a], 'available', 'batch_merge'); const exp = { [a]: pv.json.data.items[0].fingerprint };
      await mergeSet(false);
      const r = await bssApply([a], 'available', 'batch_merge', { expected: exp });
      await sleep(800); B.clock.advance(61000); await sleep(1200);
      const ev = await eventsOf([a]);
      E.r = r.json && r.json.data && { blockers: r.json.data.notify.blockers, item: r.json.data.items[0] }; E.ev = ev.length; E.calls = calls(u).length; E.st = (await statusOf([a]))[a];
      ok(r.status === 200 && E.st === 'available' && ev.length === 0 && calls(u).length === 0 && E.r.blockers.includes('merge_disabled') && E.r.item.notify.reason === 'merge_disabled',
        'M6a [API][DB][TX] 預覽時合併開啟、送出前被關閉：狀態照常套用、回報「合併未開啟」，不建立事件、不改成逐品發送（0 推播）', 'N', JSON.stringify(E));
      await mergeSet(true);
      await master(false);
      const r2 = await bssApply([b], 'available', 'per_item');
      await sleep(800);
      const ev2 = await eventsOf([b]);
      E.r2 = r2.json && r2.json.data && { blockers: r2.json.data.notify.blockers, item: r2.json.data.items[0].notify };
      await master(true); await sleep(800); B.clock.advance(61000); await sleep(1200);
      ok(r2.status === 200 && (await statusOf([b]))[b] === 'available' && ev2.length === 0 && E.r2.blockers.includes('send_disabled') && calls(u).length === 0,
        'M6b [API][DB][TX] 總開關關閉時套用：狀態照常、回報不排定通知；之後才打開總開關不追發這次操作', 'N', JSON.stringify(E.r2));
      // 沿用現有設定＋總開關關閉：事件照 R1 規則建立（處理時略過），結果不可列為「待處理通知」
      const c = P('m6c'); await part(c, true); await B.reg(u, c);
      await master(false);
      const r3 = await bssApply([c], 'available', 'inherit');
      await sleep(1000);
      const ev3 = await eventsOf([c]);
      await master(true); await sleep(800); B.clock.advance(61000); await sleep(1200);
      E.r3 = r3.json && r3.json.data && { item: r3.json.data.items[0].notify, blockers: r3.json.data.notify.blockers }; E.ev3 = ev3.map((e) => [e.status, e.reason]);
      ok(r3.status === 200 && ev3.length === 1 && ev3[0].status === 'skipped' && ev3[0].reason === 'send_disabled' && E.r3.item.scheduled === false && E.r3.item.reason === 'send_disabled' && calls(u).length === 0,
        'M6c [API][DB][TX] 沿用現有設定＋總開關關閉：事件與 R1 相同照建並以 send_disabled 略過；回應不列為待處理通知而是顯示原因；重新開啟不追發', 'N', JSON.stringify({ r3: E.r3, ev3: E.ev3 }));
    });

    // ═══════════════ M7：沿用現有設定——與 R1 一般合併相同（可能與其他操作合併） ═══════════════
    await step('M7', 'N', async (E) => {
      const [a, b, e] = ['m7a', 'm7b', 'm7e'].map(P); const u = U(19);
      await prep([a, b, e], [u]);
      const r = await bssApply([a, b], 'available', 'inherit');
      await setStatus(e, 'available');
      await evIdle([a, b, e]);
      const gs = await groupsOf(u); const ev = await eventsOf([a, b]);
      B.clock.advance(61000); await sleep(1500); await settled(u);
      const cs = calls(u);
      E.ev = ev.map((x) => [x.status, x.notify_mode, x.batch_op_uuid ? 'op' : '']); E.gs = gs.map((g) => [g.status, g.batch_op_uuid]); E.calls = cs.length;
      ok(r.status === 200 && ev.every((x) => x.notify_mode == null && x.merge_gen != null) && gs.length === 1 && gs[0].batch_op_uuid == null && cs.length === 1 && textHas(cs[0].text, ['m7a', 'm7b', 'm7e']),
        'M7 [API][DB][TX] 沿用現有設定（全域合併開啟）：事件走一般合併（不帶本次方式），與 60 秒內其他操作（單品恢復 E）合併成一則——與 R1 一般行為相同', 'N', JSON.stringify(E));
    });

    // ═══════════════ M8：總開關世代——本批次合併收集中、本批次逐品待重試／處理中 ═══════════════
    await step('M8', 'N', async (E) => {
      const [a, b, c] = ['m8a', 'm8b', 'm8c'].map(P); const u = U(20), v = U(21), w = U(22);
      await prep([a, b], [u]); await part(c); await reg(v, c); await reg(w, c);
      // (1) 本批次合併收集中 → 總開關關→開
      const r = await bssApply([a, b], 'available', 'batch_merge'); await evIdle([a, b]);
      const g0 = (await groupsOf(u))[0];
      await master(false); const gOff = (await groupsOf(u))[0]; await master(true);
      B.clock.advance(61000); await sleep(1500);
      const d = await q('SELECT status, claim FROM restock_notify_deliveries WHERE line_user_id=? AND product_id IN (?,?)', [u, a, b]);
      E.merge = { pre: g0 && g0.status, off: gOff && [gOff.status, gOff.reason], calls: calls(u).length, d };
      ok(r.status === 200 && g0 && g0.status === 'op_collecting' && gOff.status === 'cancelled' && gOff.reason === 'send_disabled' && calls(u).length === 0 && d.every((x) => x.status === 'cancelled' && x.claim == null),
        'M8a [API][DB][TX] 本批次合併收集中，總開關關→開：關閉當下作廢並釋放名額，重新開啟不復活（0 推播）', 'N', JSON.stringify(E.merge));
      // (2) 本批次逐品：第一次 500 → 同一程序內等待重試期間 總開關關→開 → 不自動重試，key 與嘗試證據保留
      //   退避改為 4 秒（重啟受測服務），確保切換發生在等待重試期間（草稿 1 用 300ms，重試在切換前已完成，見報告首次失敗紀錄）
      await B.stop(); await B.start(H.ROOT, dbf, { RESTOCK_NOTIFY_BACKOFF_MS: '4000,4000,4000' });
      ctrl.byUser[v] = ['500', '200']; ctrl.byUser[w] = ['500', '200']; lineCtl();
      const r2 = await bssApply([c], 'available', 'per_item');
      await waitFor(async () => calls(v).length >= 1 && calls(w).length >= 1, 6000);
      const tToggle = RealDate.now();
      await master(false); await master(true);
      await sleep(6000);
      E.toggle_ms_after_first = tToggle - Math.max(...[...calls(v), ...calls(w)].slice(0, 2).map((x) => x.at));
      const dv = await q('SELECT line_user_id, status, attempt_count, retry_key, claim FROM restock_notify_deliveries WHERE product_id=? ORDER BY id', [c]);
      const b2 = await q("SELECT status, pause_reason FROM restock_notify_batches WHERE product_id=? AND source='auto'", [c]);
      E.per = { http: r2.status, calls: [calls(v).length, calls(w).length], keys: [...new Set(calls(v).map((x) => x.retry_key))].length, dv, b2 };
      ok(r2.status === 200 && calls(v).length === 1 && calls(w).length === 1 && dv.every((x) => x.attempt_count === 1 && x.retry_key && x.claim === 1) && b2.some((x) => x.status === 'paused' && /send_gen_stale|send_disabled/.test(x.pause_reason)),
        'M8b [API][DB][TX] 本批次逐品第一次失敗、等待重試期間總開關關→開：不自動重試（各 1 次），retry key、嘗試次數與名額保留，批次暫停', 'N', JSON.stringify(E.per));
      ctrl.byUser = {}; lineCtl();
      await B.stop(); await B.start(H.ROOT, dbf);
    });

    // ═══════════════ M9：逐品事件建立後、確認前 總開關關→開（A：事件已建立、未送出） ═══════════════
    await step('M9', 'N', async (E) => {
      const [a] = ['m9a'].map(P); const u = U(23);
      await prep([a], [u]);
      fs.writeFileSync(gate('hold_after_preview'), '1');
      const r = await bssApply([a], 'available', 'per_item');
      const reached = await B.waitFile(gate('reached_after_preview'), 8000);
      await master(false); await master(true);
      fs.writeFileSync(gate('release_after_preview'), '1');
      await evIdle([a]); await sleep(800);
      clearGate();
      const ev = (await eventsOf([a]))[0]; const bt = await q("SELECT status, pause_reason FROM restock_notify_batches WHERE product_id=? AND source='auto'", [a]);
      E.r = r.status; E.reached = reached; E.ev = ev && [ev.status, ev.reason, ev.detail_json]; E.bt = bt; E.calls = calls(u).length;
      ok(r.status === 200 && reached && calls(u).length === 0 && bt.every((x) => x.status !== 'sending' && x.status !== 'completed'),
        'M9 [API][FX][DB][TX] 本批次逐品已建立預覽、尚未確認時總開關關→開：不確認、不發送（0 推播）', 'N', JSON.stringify(E));
    });

    // ═══════════════ M10：服務重啟——本批次合併收集中跨重啟仍照原截止時間送出一則 ═══════════════
    await step('M10', 'N', async (E) => {
      const [a, b] = ['m10a', 'm10b'].map(P); const u = U(24);
      await prep([a, b], [u]);
      const r = await bssApply([a, b], 'available', 'batch_merge'); await evIdle([a, b]);
      const g0 = (await groupsOf(u))[0];
      await B.stop(); await B.start(H.ROOT, dbf);
      B.clock.advance(61000); await sleep(1800); await settled(u);
      const g1 = (await groupsOf(u))[0]; const cs = calls(u);
      E.g = [g0 && g0.status, g1 && g1.status]; E.calls = cs.length; E.same = g0 && g1 && g0.group_uuid === g1.group_uuid && g0.due_at_ms === g1.due_at_ms;
      ok(r.status === 200 && g0.status === 'op_collecting' && g1.status === 'accepted' && cs.length === 1 && textHas(cs[0].text, ['m10a', 'm10b']) && E.same,
        'M10 [API][RS][DB][TX] 本批次合併收集中重啟服務：沿用同一群組與原截止時間，送出一則含兩項', 'N', JSON.stringify(E));
    });

    // ═══════════════ M11：名額競爭——手動通知先取得名額，逐品不另建第二筆 ═══════════════
    await step('M11', 'N', async (E) => {
      const a = P('m11a'); const u = U(25);
      await prep([a], [u]);
      await setStatus(a, 'sold_out_today'); // 未恢復：先以手動通知預覽並確認（占用此週期名額）
      await part(a, false);
      await setStatus(a, 'available'); await sleep(300);
      const day = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
      const pv = await adm('POST', '/api/product-demand-admin/restock/preview', { product_id: a, fulfillment_mode: 'takeout', supply_date: day });
      const cf = pv.json && pv.json.data && pv.json.data.batch_uuid ? await adm('POST', `/api/product-demand-admin/restock/batches/${pv.json.data.batch_uuid}/confirm`, {}) : null;
      await waitFor(async () => calls(u).length >= 1, 5000);
      await setStatus(a, 'paused'); await part(a, true);
      const r = await bssApply([a], 'available', 'per_item'); await evIdle([a]); await sleep(1200);
      const ev = (await eventsOf([a])).slice(-1)[0];
      const claims = await q('SELECT COUNT(*) AS c FROM restock_notify_deliveries WHERE line_user_id=? AND product_id=? AND claim=1', [u, a]);
      E.manual = cf && cf.status; E.calls = calls(u).length; E.ev = ev && [ev.status, ev.reason, ev.detail_json.slice(0, 300)]; E.claims = claims[0].c;
      ok(r.status === 200 && calls(u).length === 1 && claims[0].c === 1 && ev && /already_notified|possibly_notified|in_other_batch/.test(ev.detail_json + ev.reason),
        'M11 [API][DB][TX] 同一登記週期已由手動通知送出：本批次逐品沿既有規則排除（顯示原因），不搶名額、不建立第二筆（共 1 則）', 'N', JSON.stringify(E));
    });

    // ═══════════════ M12：「都可以」偏好——兩種取餐方式同時合格只送一次 ═══════════════
    await step('M12', 'N', async (E) => {
      const a = P('m12a'); const u = U(26);
      await part(a); await reg(u, a, 'any');
      const r = await bssApply([a], 'available', 'batch_merge'); await evIdle([a]);
      B.clock.advance(61000); await sleep(1500); await settled(u);
      const gs = await groupsOf(u); const act = []; for (const g of gs) act.push((await membersOf(g.group_uuid)).filter((m) => m.status === 'active').length);
      E.gs = gs.map((g) => [g.fulfillment_mode, g.status]); E.act = act; E.calls = calls(u).length;
      ok(r.status === 200 && calls(u).length === 1, 'M12 [API][DB][TX] 偏好「都可以」：同一登記週期只通知一次（外帶優先），不因兩種取餐方式各送一次', 'N', JSON.stringify(E));
    });

    // ═══════════════ M13：不同取餐方式分組 ═══════════════
    await step('M13', 'N', async (E) => {
      const [a, b] = ['m13a', 'm13b'].map(P); const u = U(27);
      await part(a); await part(b); await reg(u, a, 'takeout'); await reg(u, b, 'delivery');
      const r = await bssApply([a, b], 'available', 'batch_merge'); await evIdle([a, b]);
      B.clock.advance(61000); await sleep(1500); await settled(u);
      const gs = await groupsOf(u); const cs = calls(u);
      E.gs = gs.map((g) => [g.fulfillment_mode, g.status, g.batch_op_uuid ? 'op' : '']); E.calls = cs.length;
      ok(r.status === 200 && gs.length === 2 && new Set(gs.map((g) => g.fulfillment_mode)).size === 2 && cs.length === 2 && cs.every((x) => textNone(x.text, ['m13a']) || textNone(x.text, ['m13b'])),
        'M13 [API][DB][TX] 同一批次、同一會員但取餐方式不同：分兩組、兩則（不混在一起）', 'N', JSON.stringify(E));
    });

    // ═══════════════ M14：合併開關關閉作廢本批次群組（不改走逐品）、自動通知關閉取消事件 ═══════════════
    await step('M14', 'N', async (E) => {
      const [a, b] = ['m14a', 'm14b'].map(P); const u = U(28);
      await prep([a, b], [u]);
      const r = await bssApply([a], 'available', 'batch_merge'); await evIdle([a]);
      const g0 = (await groupsOf(u))[0];
      await mergeSet(false); const g1 = (await groupsOf(u))[0]; await mergeSet(true);
      B.clock.advance(61000); await sleep(1500);
      E.merge = { pre: g0 && g0.status, after: g1 && [g1.status, g1.reason], calls: calls(u).length };
      ok(r.status === 200 && g0.status === 'op_collecting' && g1.status === 'cancelled' && g1.reason === 'merge_disabled' && calls(u).length === 0,
        'M14a [API][DB][TX] 本批次合併收集中關閉全域合併：作廢、不改成逐品補發（0 推播）', 'N', JSON.stringify(E.merge));
      await autoOn(false);
      const r2 = await bssApply([b], 'available', 'per_item');
      const ev = await eventsOf([b]);
      await autoOn(true); await sleep(800);
      E.auto = { blockers: r2.json && r2.json.data && r2.json.data.notify.blockers, ev: ev.length, calls: calls(u).length };
      ok(r2.status === 200 && ev.length === 0 && E.auto.blockers.includes('auto_disabled') && calls(u).length === 0,
        'M14b [API][DB][TX] 自動通知關閉時套用：只改狀態、不建立事件；之後重新開啟不追發', 'N', JSON.stringify(E.auto));
    });

    // ═══════════════ M15（R1 補修：獨立審核 A1）：本批次逐品在店家明確續送（人工接手）後，總開關再關→開仍要撤銷授權 ═══════════════
    await step('M15', 'N', async (E) => {
      // R1 補修草稿 1：未修改 R1 沒有批次 API 時，本案在關閉總開關後才例外，污染後續 G 案（G1～G3）。
      //   改為：前置不成立就在切換前中止；無論成敗都在 finally 恢復總開關、LINE 替身與一般退避設定。
      await B.stop(); await B.start(H.ROOT, dbf, { RESTOCK_NOTIFY_BACKOFF_MS: '4000,4000,4000' });
      try {
      const resume = (bu) => adm('POST', `/api/product-demand-admin/restock/batches/${bu}/resume`, {});
      const gen = async () => Number((await q("SELECT value FROM settings WHERE store_id='store_001' AND key='restock_notify_send_gen'"))[0].value);
      const rowOf = async (pid, mode) => (await q(`SELECT b.*, e.send_gen AS ev_gen,  /* b.*：交付版沒有 op_send_gen 欄位時不例外，讓對照以行為判定 */ d.status AS d, d.attempt_count, d.retry_key, d.claim
        FROM restock_notify_batches b JOIN restock_auto_events e ON e.event_uuid=b.auto_event_uuid JOIN restock_notify_deliveries d ON d.batch_uuid=b.batch_uuid
        WHERE b.product_id=? AND b.source='auto'${mode ? ' AND b.fulfillment_mode=?' : ''} ORDER BY b.id DESC LIMIT 1`, mode ? [pid, mode] : [pid]))[0];
      const waitRow = (pid, f, mode, ms = 9000) => waitFor(async () => { const r = await rowOf(pid, mode); return r && f(r) ? r : null; }, ms);
      // 共同前置：第一次 500 → 等待重試期間總開關關 → 批次暫停 → 重新開啟
      const prepPaused = async (key, uid, replies, mode) => {
        const pid = P(key); await part(pid, true); await B.reg(uid, pid, mode || 'takeout');
        ctrl.byUser[uid] = replies; lineCtl();
        const r = await bssApply([pid], 'available', 'per_item');
        const f1 = await waitRow(pid, (x) => x.d === 'retry_wait' && x.attempt_count === 1, mode);
        if (r.status !== 200 || !f1) throw new Error(`前置不成立（批次提交 HTTP ${r.status}、第一次失敗未落地）：不切換總開關`);
        await master(false);
        const p1 = await waitRow(pid, (x) => x.status === 'paused', mode);
        await master(true);
        if (!p1) throw new Error('前置不成立：總開關關閉後批次未暫停');
        return { pid, http: r.status, f1, p1 };
      };
      // M15a：審核 A1 —— 明確續送後第二次 500 已落地（retry_wait、attempt 2、已接手）才關→開：不得自動出現第 3 次
      const ua = U(40); const A = await prepPaused('m15a', ua, ['500', '500', '200', '200']);
      await master(false); const offResume = await resume(A.p1.batch_uuid); await master(true); // 總開關關閉時不可續送（既有規則）
      const gResume = await gen(); const ra = await resume(A.p1.batch_uuid);
      const a2 = await waitRow(A.pid, (x) => x.d === 'retry_wait' && x.attempt_count === 2 && !!x.taken_over_by);
      const gBefore = await gen(); await master(false); await master(true);
      await sleep(5500);
      const a3 = await rowOf(A.pid); const ca = calls(ua);
      E.a = { offResume: offResume.status, resume: ra.status, a2: a2 && { op: a2.op_send_gen, ev: a2.ev_gen }, gResume, gBefore, gAfter: await gen(), end: a3, calls: ca.map((c) => c.result), keys: new Set(ca.map((c) => c.retry_key)).size };
      ok(A.http === 200 && offResume.status === 409 && ra.status === 200 && a2 && a2.op_send_gen === gResume && a2.ev_gen !== gResume && ca.length === 2 && E.a.keys === 1
        && a3.status === 'paused' && a3.pause_reason === 'send_gen_stale' && a3.d === 'retry_wait' && a3.attempt_count === 2 && a3.claim === 1,
      'M15a [API][DB][TX] 本批次逐品經店家明確續送（接手）後再失敗、等待重試期間總開關關→開：不自動出現第 3 次；同一把 key、嘗試 2 次、名額保留，批次以 send_gen_stale 暫停（續送世代記在本批次，不改事件世代）', 'N', JSON.stringify(E.a));
      // M15b：第二次切換後再次明確續送 → 以新世代重新授權，沿用同一把 key 送出並受理
      const gNow = await gen(); const rb = await resume(A.p1.batch_uuid);
      await waitFor(async () => calls(ua).length >= 3, 6000); const b3 = await waitRow(A.pid, (x) => x.status === 'completed', null, 6000);
      E.b = { resume: rb.status, gNow, end: b3 && { op: b3.op_send_gen, d: b3.d, att: b3.attempt_count, key: b3.retry_key === A.f1.retry_key }, calls: calls(ua).length };
      ok(rb.status === 200 && calls(ua).length === 3 && calls(ua)[2].retry_key === A.f1.retry_key && b3 && b3.d === 'accepted' && b3.op_send_gen === gNow,
        'M15b [API][DB][TX] 第二次切換後店家再明確續送一次：以當下世代重新授權，沿用原 key 送出（第 3 次）並受理', 'N', JSON.stringify(E.b));
      // M15c：接手後「送出中」切換 —— 第 2 次已交給 LINE、回應尚未返回時關→開：回應照常落地，之後不自動重試
      const uc = U(41); const Cc = await prepPaused('m15c', uc, ['500', '500', '200']);
      fs.writeFileSync(B.gate('hold_' + uc), '1');
      const rc = await resume(Cc.p1.batch_uuid);
      const arrived = await B.waitFile(B.gate('arrived_' + uc), 8000);
      const midRow = await rowOf(Cc.pid);
      await master(false); await master(true);
      fs.writeFileSync(B.gate('release_' + uc), '1');
      await sleep(5500);
      const c3 = await rowOf(Cc.pid); clearGate();
      E.c = { resume: rc.status, arrived, mid: midRow && midRow.d, end: c3, calls: calls(uc).length };
      ok(rc.status === 200 && arrived && midRow.d === 'sending' && calls(uc).length === 2 && c3.d === 'retry_wait' && c3.attempt_count === 2 && c3.status === 'paused' && c3.pause_reason === 'send_gen_stale' && c3.claim === 1,
        'M15c [API][FX][DB][TX] 接手後第 2 次送出中（已交給 LINE、回應未返回）總開關關→開：該次結果照常寫回，之後不自動重試（共 2 次）', 'N', JSON.stringify(E.c));
      // M15d：接手後等待重試時服務重啟 —— 不自動撿回（維持 C6.1 規則）；之後關→開，再明確續送才送出
      const ud = U(42); const D = await prepPaused('m15d', ud, ['500', '500', '200']);
      const rd = await resume(D.p1.batch_uuid);
      await waitRow(D.pid, (x) => x.d === 'retry_wait' && x.attempt_count === 2);
      await B.stop(); await B.start(H.ROOT, dbf, { RESTOCK_NOTIFY_BACKOFF_MS: '4000,4000,4000' });
      await sleep(5000);
      const d1 = await rowOf(D.pid); const n1 = calls(ud).length;
      await master(false); await master(true);
      const rd2 = await resume(D.p1.batch_uuid);
      await waitFor(async () => calls(ud).length >= 3, 6000); const d2 = await waitRow(D.pid, (x) => x.status === 'completed', null, 6000);
      E.d = { resume: rd.status, afterRestart: d1 && { st: d1.status, pr: d1.pause_reason, d: d1.d, att: d1.attempt_count }, n1, resume2: rd2.status, end: d2 && { d: d2.d, key: d2.retry_key === D.f1.retry_key }, calls: calls(ud).length };
      ok(rd.status === 200 && n1 === 2 && d1.status === 'paused' && d1.pause_reason === 'server_restart' && d1.d === 'retry_wait' && rd2.status === 200 && calls(ud).length === 3 && d2 && d2.d === 'accepted' && E.d.end.key,
        'M15d [API][RS][DB][TX] 接手後等待重試時重啟服務：不自動續送（暫停 server_restart，共 2 次）；總開關關→開後再明確續送才以原 key 送出', 'N', JSON.stringify(E.d));
      // M15e：同一事件兩個通知批次（外帶／外送）：續送其中一個不會重新授權另一個，也不改事件世代
      const pe = P('m15e'); const ue1 = U(43), ue2 = U(44);
      await part(pe, true); await B.reg(ue1, pe, 'takeout'); await B.reg(ue2, pe, 'delivery');
      ctrl.byUser[ue1] = ['500', '200']; ctrl.byUser[ue2] = ['500', '200']; lineCtl();
      const re = await bssApply([pe], 'available', 'per_item');
      const e1 = await waitRow(pe, (x) => x.d === 'retry_wait' && x.attempt_count === 1, 'takeout'), e2 = await waitRow(pe, (x) => x.d === 'retry_wait' && x.attempt_count === 1, 'delivery');
      if (!e1 || !e2) throw new Error('前置不成立：外帶／外送兩個批次的第一次失敗未落地');
      await master(false); await waitRow(pe, (x) => x.status === 'paused', 'takeout'); await waitRow(pe, (x) => x.status === 'paused', 'delivery'); await master(true);
      const t0 = await rowOf(pe, 'takeout'); const evGen0 = t0.ev_gen;
      const rt = await resume(t0.batch_uuid);
      await waitFor(async () => calls(ue1).length >= 2, 6000); await sleep(5000);
      const t1 = await rowOf(pe, 'takeout'), d1e = await rowOf(pe, 'delivery');
      E.e = { http: re.status, resume: rt.status, takeout: t1 && { st: t1.status, d: t1.d, op: t1.op_send_gen }, delivery: d1e && { st: d1e.status, pr: d1e.pause_reason, d: d1e.d, att: d1e.attempt_count, op: d1e.op_send_gen, taken: d1e.taken_over_by },
        evGen: [evGen0, d1e && d1e.ev_gen], calls: [calls(ue1).length, calls(ue2).length], sameEvent: t1 && d1e && t1.batch_uuid !== d1e.batch_uuid };
      ok(re.status === 200 && rt.status === 200 && E.e.sameEvent && t1.d === 'accepted' && calls(ue1).length === 2 && calls(ue2).length === 1 && d1e.status === 'paused' && d1e.op_send_gen == null && !d1e.taken_over_by && d1e.ev_gen === evGen0,
        'M15e [API][DB][TX] 同一事件的外帶與外送兩個批次：只續送外帶批次 → 外帶送出受理；外送批次仍暫停、沒有續送世代、0 次額外傳輸；事件世代不變', 'N', JSON.stringify(E.e));
      } finally {
        await master(true).catch(() => {});
        ctrl.byUser = {}; lineCtl(); clearGate();
        await B.stop(); await B.start(H.ROOT, dbf);
      }
    });

    // ═══════════════ G1：既有單品恢復販售（全域合併）仍為一般合併；未選商品不因批次操作建立事件 ═══════════════
    await step('G1', 'G', async (E) => {
      const [a, b] = ['g1a', 'g1b'].map(P); const u = U(30);
      await prep([a, b], [u]);
      await setStatus(a, 'available'); await setStatus(b, 'available'); await sleep(600);
      const evs = await eventsOf([a, b]);
      B.clock.advance(61000); await sleep(1500);
      await waitFor(async () => calls(u).length >= 1, 5000);
      const cs = calls(u);
      E.ev = evs.map((e) => e.status); E.calls = cs.length;
      ok(evs.length === 2 && evs.every((e) => ['merge_queued', 'merge_processing', 'completed'].includes(e.status)) && cs.length === 1 && textHas(cs[0].text, ['g1a', 'g1b']),
        'G1 [API][DB][TX] 既有單品 LINE 狀態按鈕（全域合併開啟）：照 R1 一般合併規則，兩項一則', 'G', JSON.stringify(E));
    });
    await step('G2', 'G', async (E) => {
      const a = P('g2a'); const u = U(31);
      await part(a, true); await reg(u, a);
      await setStatus(a, 'available'); await sleep(400); await setStatus(a, 'available'); await sleep(400); // 重複儲存正常販售
      const evs = await eventsOf([a]);
      B.clock.advance(61000); await sleep(1500);
      E.ev = evs.length; E.calls = calls(u).length;
      ok(evs.length === 1 && calls(u).length === 1, 'G2 [API][DB][TX] 正常→正常（重複儲存）不建立第二個事件、不補發', 'G', JSON.stringify(E));
    });
    await step('G3', 'G', async (E) => {
      const set1 = await settingsSnap();
      const byKey = (arr) => Object.fromEntries(arr.map((r) => [r.key, r.value]));
      const a0 = byKey(set0), a1 = byKey(set1);
      E.before = a0; E.after = a1;
      ok(a0.restock_auto_merge_enabled === a1.restock_auto_merge_enabled && a0.restock_notify_enabled === a1.restock_notify_enabled && a0.restock_auto_notify_enabled === a1.restock_auto_notify_enabled,
        'G3 [DB] 全店合併／自動／總開關的值在全部操作後與開始時相同（本次通知方式不寫回全店設定）', 'G', JSON.stringify(E));
      const real = B.mf.real();
      ok(real === 0, 'G4 [TX] 真實 LINE 呼叫 0（全部只到 LINE 替身）', 'G', JSON.stringify({ real }));
    });
  } catch (e) {
    H.fail('腳本例外', String(e && e.stack || e));
  } finally {
    await B.stop();
  }
  const s = H.summary();
  const out = { script: path.basename(__filename), root: H.ROOT, pass: s.passCount, fail: s.failCount, results: s.results, cases: META, evidence: EVID, real_line_calls: B.mf.real() };
  if (process.env.BSS_RESULT_FILE) fs.writeFileSync(process.env.BSS_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${s.passCount} 通過／${s.failCount} 失敗`);
  process.exit(s.failCount ? 1 : 0);
})();
