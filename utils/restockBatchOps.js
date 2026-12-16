// utils/restockBatchOps.js — R54.4／MBV2-HF1-C6.3 延伸：今日販售管理「批次販售狀態」與「本次通知方式」
//
// 一次後端請求、一個 durable 交易：商品販售狀態更新、操作紀錄、應有的恢復販售自動通知事件同時寫入或同時不寫。
//   - 狀態只寫 products.sale_status（available／sold_out_today／paused／sold_out_indefinitely，與單品 LINE 設定同一欄位、同一語意）；
//     不改 show_on_line、份數、已售、販售時段、取餐日期或 auto_restore_next_day。
//   - 是否「恢復可訂」沿用 restockAuto 的正式前後快照、triggerFields 與最近可訂日期判斷（captureBefore／recordAfterInTx）；
//     全店自動通知未開、商品未參與時一律不建立事件（與單品相同）。
//
// 本次通知方式（只屬於這一次操作，不寫回全店設定，也不改商品是否參與自動通知）：
//   inherit     沿用現有設定：事件與 R1 完全相同（合併開啟 → 一般合併事件；關閉 → 逐商品），只多記錄操作識別供查詢
//   batch_merge 本批次合併：事件狀態 op_merge_queued，入組到「本次操作專屬」的群組（狀態 op_collecting，鍵含 batch_op_uuid），
//               不與一般自動事件或其他操作混組；只在全店合併開關開啟時提供
//   per_item    本批次逐品：事件狀態 op_queued，走既有逐商品自動批次（不進任何合併群組、不等 60 秒），
//               另記錄建立當時的發送總開關世代（send_gen），逐筆送出前在 claim 交易內核對
//   op_* 狀態 R1 不認得：回退到 R1 時不會被當成一般自動事件或一般群組處理（見 OPS_ROLLBACK_GUIDE 與回退前處理工具）。
//
// 防連按／網路重試：操作鍵 op_key（前端在開啟確認視窗時產生）＋請求內容雜湊，以 (store_id, op_key) 唯一索引保存在同一交易內。
//   相同鍵＋相同內容 → 回傳第一次的結果（replayed:true），不重做、不重建事件；相同鍵＋不同內容 → 409 OP_KEY_REUSED。
// 衝突：預覽時回傳每項商品「相關欄位指紋」（不是 updated_at），提交時在交易內逐項比對；任一不同 → 409 CONFLICT，整批不寫。
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const STATUSES = ['available', 'sold_out_today', 'paused', 'sold_out_indefinitely'];
const STATUS_LABEL = { available: '正常販售', sold_out_today: '今日完售', paused: '暫停販售', sold_out_indefinitely: '長期下架' };
const MODES = ['inherit', 'batch_merge', 'per_item'];
const MODE_LABEL = { inherit: '沿用現有設定', batch_merge: '本批次合併通知', per_item: '本批次逐品通知' };
const MAX_ITEMS = 200;
const OP_KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// 衝突判定的相關欄位（販售狀態、上架、停用、通路、參與自動通知與版本、收集開關、名稱）。不含已售份數（訂單會持續變動）。
const FP_FIELDS = ['id', 'store_id', 'name', 'line_name', 'sale_status', 'sold_out_until', 'auto_restore_next_day', 'enabled', 'show_on_line', 'line_sold_out',
  'line_takeout_enabled', 'line_delivery_enabled', 'restock_auto_notify', 'restock_auto_version', 'demand_collect_enabled'];

class BatchOpError extends Error {
  constructor(code, message, status, extra) { super(message); this.code = code; this.status = status || 400; this.extra = extra || null; }
}

function RA() { return require('./restockAuto'); }
function RM() { return require('./restockMerge'); }
function RN() { return require('./restockNotify'); }
function rawAll(raw, sql, params) { const st = raw.prepare(sql); try { if (params && params.length) st.bind(params); const out = []; while (st.step()) out.push(st.getAsObject()); return out; } finally { st.free(); } }
function rawGet(raw, sql, params) { return rawAll(raw, sql, params)[0] || null; }
function colNames(raw, t) { try { return rawAll(raw, `PRAGMA table_info(${t})`).map((c) => c.name); } catch { return []; } }
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

// ══════════════════════════════════════════════════════════════════════
//  遷移（additive、idempotent；由 restockMerge.migrate 最後呼叫）
// ══════════════════════════════════════════════════════════════════════
function migrate(raw) {
  raw.run(`CREATE TABLE IF NOT EXISTS restock_batch_ops (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    op_uuid         TEXT NOT NULL,
    store_id        TEXT NOT NULL,
    op_key          TEXT NOT NULL,
    request_hash    TEXT NOT NULL,
    target_status   TEXT NOT NULL,
    notify_mode     TEXT NOT NULL,
    product_ids     TEXT NOT NULL DEFAULT '[]',
    result_json     TEXT NOT NULL DEFAULT '{}',
    actor           TEXT NOT NULL DEFAULT '',
    created_at      TEXT DEFAULT (datetime('now')),
    import_source   TEXT NOT NULL DEFAULT ''
  )`);
  raw.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_rbo_uuid ON restock_batch_ops(op_uuid)');
  raw.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_rbo_key ON restock_batch_ops(store_id, op_key)');
  const ecols = colNames(raw, 'restock_auto_events');
  if (ecols.length && !ecols.includes('batch_op_uuid')) raw.run('ALTER TABLE restock_auto_events ADD COLUMN batch_op_uuid TEXT DEFAULT NULL');
  if (ecols.length && !ecols.includes('notify_mode')) raw.run('ALTER TABLE restock_auto_events ADD COLUMN notify_mode TEXT DEFAULT NULL');
  if (ecols.length) raw.run('CREATE INDEX IF NOT EXISTS idx_rae_batch_op ON restock_auto_events(batch_op_uuid)');
  // C6.3 延伸 R1（獨立審核 A1）：本批次逐品「店家明確續送」當下的發送總開關世代，存在該通知批次（工作範圍），不改共用事件的世代。
  //   既有列 NULL：尚未被明確續送者以事件世代核對；已接手但沒有此值（補修前接手）→ 無法證明，需再明確續送一次。
  const bcols = colNames(raw, 'restock_notify_batches');
  if (bcols.length && !bcols.includes('op_send_gen')) raw.run('ALTER TABLE restock_notify_batches ADD COLUMN op_send_gen INTEGER DEFAULT NULL');
  const gcols = colNames(raw, 'restock_merge_groups');
  if (gcols.length && !gcols.includes('batch_op_uuid')) raw.run('ALTER TABLE restock_merge_groups ADD COLUMN batch_op_uuid TEXT DEFAULT NULL');
  // 本次操作專屬的收集中群組：同一操作、同一會員、同一供應日期與取餐方式、同一設定世代最多一個（一般群組的唯一索引只看 status='collecting'）
  if (gcols.length) {
    raw.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_rmg_op_collecting ON restock_merge_groups(store_id, batch_op_uuid, line_user_id, supply_date, fulfillment_mode, merge_gen, auto_epoch)
             WHERE status='op_collecting'`);
  }
}

// ══════════════════════════════════════════════════════════════════════
//  共用
// ══════════════════════════════════════════════════════════════════════
function fingerprint(row) {
  const o = {};
  for (const k of FP_FIELDS) o[k] = row && row[k] != null ? String(row[k]) : null;
  return sha(JSON.stringify(o)).slice(0, 24);
}
function normIds(v) {
  if (!Array.isArray(v)) throw new BatchOpError('INVALID_PRODUCTS', '請先勾選商品', 400);
  if (!v.length) throw new BatchOpError('EMPTY_SELECTION', '請先勾選商品', 400);
  if (v.length > MAX_ITEMS) throw new BatchOpError('TOO_MANY', `一次最多 ${MAX_ITEMS} 項商品`, 400);
  const ids = v.map((x) => (typeof x === 'number' || (typeof x === 'string' && /^\d+$/.test(x)) ? Number(x) : NaN));
  if (ids.some((n) => !Number.isInteger(n) || n <= 0)) throw new BatchOpError('INVALID_PRODUCTS', '商品參數不正確', 400);
  if (new Set(ids).size !== ids.length) throw new BatchOpError('DUPLICATE_PRODUCTS', '商品清單有重複項目，請重新確認', 400);
  return ids;
}
function normStatus(v) { if (!STATUSES.includes(String(v))) throw new BatchOpError('INVALID_STATUS', '無效的販售狀態', 400); return String(v); }
function normMode(v) {
  const m = v == null || v === '' ? 'inherit' : String(v);
  if (!MODES.includes(m)) throw new BatchOpError('INVALID_MODE', '無效的通知方式', 400);
  return m;
}
function loadRows(db, storeId, ids) {
  const rows = db.all(`SELECT * FROM products WHERE store_id=? AND id IN (${ids.map(() => '?').join(',')})`, [storeId, ...ids]);
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  const missing = ids.filter((id) => !byId.has(id));
  // 不存在、屬於其他店別都一樣回報「本店找不到」（不揭露其他店是否有此商品）
  if (missing.length) throw new BatchOpError('PRODUCT_NOT_FOUND', `有 ${missing.length} 項商品不存在或不屬於本店，整批未套用`, 404, { missing });
  return byId;
}
const nameOf = (r) => String((r.line_name || '').trim() || r.name || '');

// 本次通知方式在目前設定下能否排定（只讀；送出時在交易前再算一次，依當下規則處理並回報，不換另一種方式）
function notifyPlan(db, storeId, mode) {
  const cap = RN().getCapability(db, storeId);
  const auto = RA().isEnabled(db, storeId);
  const merge = RM().isMergeEnabled(db, storeId);
  const blockers = [];
  if (!cap.send_enabled) blockers.push('send_disabled');
  if (!cap.config_complete) blockers.push('config_incomplete');
  if (!auto) blockers.push('auto_disabled');
  if (mode === 'batch_merge' && !merge) blockers.push('merge_disabled');
  return {
    mode, send_enabled: !!cap.send_enabled, config_complete: !!cap.config_complete, auto_enabled: auto, merge_enabled: merge,
    effective_mode: mode === 'inherit' ? (merge ? 'general_merge' : 'general_per_item') : mode,
    blockers, will_schedule: blockers.length === 0,
  };
}
function productNotifyHint(r, target, plan) {
  if (target !== 'available') return 'not_restore_status';
  if (String(r.sale_status || 'available') === 'available') return 'unchanged';
  if (Number(r.restock_auto_notify || 0) !== 1) return 'not_participating';
  if (!plan.will_schedule) return plan.blockers[0];
  return 'candidate';
}

// ══════════════════════════════════════════════════════════════════════
//  預覽（只讀）
// ══════════════════════════════════════════════════════════════════════
function preview(db, storeId, body) {
  const ids = normIds(body && body.product_ids);
  const target = normStatus(body && body.sale_status);
  const mode = normMode(body && body.notify_mode);
  const byId = loadRows(db, storeId, ids);
  const plan = notifyPlan(db, storeId, mode);
  const items = ids.map((id) => {
    const r = byId.get(id);
    const from = String(r.sale_status || 'available');
    return { product_id: id, name: nameOf(r), from, to: target, from_label: STATUS_LABEL[from] || from, to_label: STATUS_LABEL[target],
      changed: from !== target, participating: Number(r.restock_auto_notify || 0) === 1, notify_hint: productNotifyHint(r, target, plan), fingerprint: fingerprint(r) };
  });
  return { sale_status: target, sale_status_label: STATUS_LABEL[target], notify_mode: mode, notify_mode_label: MODE_LABEL[mode], notify: plan,
    counts: { selected: ids.length, will_change: items.filter((i) => i.changed).length, unchanged: items.filter((i) => !i.changed).length }, items };
}

// ══════════════════════════════════════════════════════════════════════
//  測試故障注入（正式服務不啟用；與 C6.1 測試掛勾相同條件）
// ══════════════════════════════════════════════════════════════════════
function testFault(name) {
  if (!(process.env.RESTOCK_AUTO_TEST_HOOKS === '1' && process.env.RESTOCK_AUTO_TEST_GATE_DIR && process.env.NODE_ENV !== 'production')) return;
  if (fs.existsSync(path.join(process.env.RESTOCK_AUTO_TEST_GATE_DIR, 'fault_' + name))) throw new Error('test fault: ' + name);
}

// ══════════════════════════════════════════════════════════════════════
//  提交（一次請求、一個 durable 交易）
// ══════════════════════════════════════════════════════════════════════
function apply(db, storeId, body, actor) {
  const opKey = String((body && body.op_key) || '');
  if (!OP_KEY_RE.test(opKey)) throw new BatchOpError('INVALID_OP_KEY', '操作識別不正確，請重新開啟確認視窗', 400);
  const ids = normIds(body && body.product_ids);
  const target = normStatus(body && body.sale_status);
  const mode = normMode(body && body.notify_mode);
  const expected = body && body.expected && typeof body.expected === 'object' ? body.expected : null;
  if (!expected || ids.some((id) => typeof expected[String(id)] !== 'string')) throw new BatchOpError('PREVIEW_REQUIRED', '請先確認清單再套用', 400);
  const reqHash = sha(JSON.stringify({ ids: ids.slice().sort((a, b) => a - b), target, mode, expected: ids.slice().sort((a, b) => a - b).map((id) => [id, expected[String(id)]]) }));

  // 同鍵重送：相同內容回傳第一次結果；不同內容拒絕（不重做、不重建事件）
  const prior = db.get('SELECT * FROM restock_batch_ops WHERE store_id=? AND op_key=?', [storeId, opKey]);
  if (prior) {
    if (prior.request_hash !== reqHash) throw new BatchOpError('OP_KEY_REUSED', '這個操作識別已用於另一個內容不同的操作，請重新開啟確認視窗', 409);
    let res = {}; try { res = JSON.parse(prior.result_json || '{}'); } catch {}
    return { ...res, replayed: true };
  }

  const byId = loadRows(db, storeId, ids);
  const conflictsOf = (getRow) => ids.filter((id) => fingerprint(getRow(id)) !== expected[String(id)]).map((id) => ({ product_id: id, name: nameOf(getRow(id)) }));
  const c0 = conflictsOf((id) => byId.get(id));
  if (c0.length) throw new BatchOpError('CONFLICT', `有 ${c0.length} 項商品在確認後已被修改，整批未套用；請重新確認`, 409, { conflicts: c0 });

  const plan = notifyPlan(db, storeId, mode);
  const changeIds = ids.filter((id) => String(byId.get(id).sale_status || 'available') !== target);
  // 只有「本次確實寫入」的商品才取前快照；inherit 與 R1 相同（即使發送總開關關閉也照原規則建立事件，處理時再略過）；
  //   batch_merge／per_item 在當下規則不允許排定時（總開關、必要設定、自動通知、合併開關）不建立事件，也不改走另一種方式。
  let snap = null;
  const suppress = mode !== 'inherit' && !plan.will_schedule;
  if (changeIds.length && !suppress) {
    try { snap = RA().captureBefore(db, storeId, changeIds); } catch (e) { snap = null; console.warn('[batchOps] capture:', e && e.message); }
  }
  const opUuid = crypto.randomUUID();
  let made = [];
  let result = null;
  db.runDurableTransaction(() => {
    const raw = db._db;
    // 交易內再核對一次（同步執行、無 await；同一程序內其他寫入無法插入，但保留此檢查讓規則集中在提交點）
    const live = new Map(rawAll(raw, `SELECT * FROM products WHERE store_id=? AND id IN (${ids.map(() => '?').join(',')})`, [storeId, ...ids]).map((r) => [Number(r.id), r]));
    if (live.size !== ids.length) throw new BatchOpError('PRODUCT_NOT_FOUND', '有商品不存在或不屬於本店，整批未套用', 404);
    const c1 = conflictsOf((id) => live.get(id));
    if (c1.length) throw new BatchOpError('CONFLICT', `有 ${c1.length} 項商品在確認後已被修改，整批未套用；請重新確認`, 409, { conflicts: c1 });
    raw.run(`INSERT INTO restock_batch_ops (op_uuid, store_id, op_key, request_hash, target_status, notify_mode, product_ids, actor)
             VALUES (?,?,?,?,?,?,?,?)`, [opUuid, storeId, opKey, reqHash, target, mode, JSON.stringify(ids), String(actor || '').slice(0, 120)]);
    let n = 0;
    for (const id of changeIds) {
      raw.run("UPDATE products SET sale_status=?, updated_at=datetime('now','localtime') WHERE id=? AND store_id=?", [target, id, storeId]);
      if (raw.getRowsModified() !== 1) throw new BatchOpError('WRITE_FAILED', '商品寫入失敗，整批未套用', 500);
      n++;
      if (n === 1) testFault('batch_status_mid');
    }
    made = snap ? RA().recordAfterInTx(db, storeId, snap, 'batch_sale_status', actor, { batch_op_uuid: opUuid, notify_mode: mode }) : [];
    const evRows = made.length ? rawAll(raw, `SELECT event_uuid, product_id, status FROM restock_auto_events WHERE event_uuid IN (${made.map(() => '?').join(',')})`, made) : [];
    const evByPid = new Map(evRows.map((e) => [Number(e.product_id), e]));
    const per = ids.map((id) => {
      const before = byId.get(id);
      const from = String(before.sale_status || 'available');
      const changed = changeIds.includes(id);
      const e = evByPid.get(id);
      let notify;
      // 沿用現有設定：事件與 R1 相同照建（例如總開關關閉時仍建立、處理時略過）；此時不回報為「待處理通知」，改列出原因並附事件識別
      if (e && plan.will_schedule) notify = { scheduled: true, event_uuid: e.event_uuid, queue: e.status };
      else if (e) notify = { scheduled: false, reason: plan.blockers[0], event_uuid: e.event_uuid, queue: e.status };
      else {
        let reason = productNotifyHint(before, target, plan);
        if (!changed) reason = 'unchanged';
        else if (reason === 'candidate') reason = 'not_orderable_after_change'; // 參與且已恢復，但寫入後仍不可訂購或可訂日期沒有提早（沿用正式判斷）
        notify = { scheduled: false, reason };
      }
      return { product_id: id, name: nameOf(before), from, to: target, changed, notify };
    });
    result = {
      op_uuid: opUuid, sale_status: target, sale_status_label: STATUS_LABEL[target], notify_mode: mode, notify_mode_label: MODE_LABEL[mode], notify: plan,
      counts: { selected: ids.length, applied: changeIds.length, unchanged: ids.length - changeIds.length, notify_events: made.length },
      items: per,
      note: '狀態已套用不代表 LINE 已受理；待處理通知仍會在送出前重新核對登記、同意、份數與可訂日期',
    };
    raw.run('UPDATE restock_batch_ops SET result_json=? WHERE op_uuid=?', [JSON.stringify(result), opUuid]);
  });
  if (made.length) setImmediate(() => { try { RA().kick(db, storeId); } catch (e) { console.warn('[restockAuto] kick:', e && e.message); } });
  return { ...result, replayed: false };
}

// ══════════════════════════════════════════════════════════════════════
//  操作明細（後台查詢；事件處理結果與排除原因都來自實際後端狀態）
// ══════════════════════════════════════════════════════════════════════
function maskUid(uid) { const s = String(uid || ''); if (s.length <= 8) return s ? s.slice(0, 2) + '…' : ''; return s.slice(0, 5) + '…' + s.slice(-4); }
function detail(db, storeId, opUuid) {
  const s = String(opUuid || '');
  if (!UUID_RE.test(s)) throw new BatchOpError('OP_NOT_FOUND', '找不到此操作', 404);
  const op = db.get('SELECT * FROM restock_batch_ops WHERE op_uuid=? AND store_id=?', [s, storeId]);
  if (!op) throw new BatchOpError('OP_NOT_FOUND', '找不到此操作', 404);
  const j = (x, d) => { try { return JSON.parse(x); } catch { return d; } };
  const events = db.all('SELECT * FROM restock_auto_events WHERE store_id=? AND batch_op_uuid=? ORDER BY id', [storeId, s]).map((e) => ({
    event_uuid: e.event_uuid, product_id: e.product_id, product_name: e.product_name, status: e.status, reason: e.reason, notify_mode: e.notify_mode || null,
    details: j(e.detail_json, []), groups_or_batches: j(e.batch_uuids, []),
  }));
  const groups = db.all('SELECT * FROM restock_merge_groups WHERE store_id=? AND batch_op_uuid=? ORDER BY id', [storeId, s]).map((g) => ({
    group_uuid: g.group_uuid, member: maskUid(g.line_user_id), supply_date: g.supply_date, fulfillment_mode: g.fulfillment_mode, status: g.status,
    reason: g.reason || '', pause_reason: g.pause_reason || '', attempt_count: Number(g.attempt_count) || 0,
    products: db.all("SELECT product_id, product_name, status, exclusion_reason FROM restock_merge_members WHERE group_uuid=? ORDER BY id", [g.group_uuid]),
  }));
  const pending = events.filter((e) => ['queued', 'processing', 'merge_queued', 'merge_processing', 'op_queued', 'op_processing', 'op_merge_queued', 'op_merge_processing'].includes(e.status)).length;
  return { op_uuid: op.op_uuid, created_at: op.created_at, target_status: op.target_status, notify_mode: op.notify_mode, result: j(op.result_json, {}), events, groups, pending_events: pending };
}

// ══════════════════════════════════════════════════════════════════════
//  回退到 R1 前的安全處理（服務停止時執行；可乾跑、冪等、不刪歷史）
//   - 本次操作專屬、從未嘗試的合併群組（op_collecting，及已到期 due 而 attempt_count=0 者）→ 已取消並釋放名額
//     （R1 不認得 op_collecting：直接回退時這些群組永遠不會到期處理，名額會一直被占用）
//   - 尚未處理的操作事件（op_queued／op_processing／op_merge_queued／op_merge_processing）→ 已取消（不改走一般佇列或逐商品）
//   - 逐品方式已建立的自動批次（未被店家接手、未完成）→ 依 C6.1 既有落地規則暫停：從未交給 LINE 的項目釋放名額，
//     曾交給 LINE 的項目保留 retry key、嘗試次數與名額；R1 不會自動續送（暫停原因不是 server_restart）
//   - 已受理、失敗、結果不明、已取消、匯入歷史 → 不動
// ══════════════════════════════════════════════════════════════════════
function prepareRollbackToR1(db, storeId, opts = {}) {
  const dry = !!opts.dryRun;
  const scope = storeId ? ' AND store_id=?' : '';
  const sp = storeId ? [storeId] : [];
  const plan = { op_groups_unattempted: 0, op_events: 0, per_item_batches: 0, op_groups_attempted_untouched: 0 };
  const work = () => {
    const raw = db._db;
    const groups = rawAll(raw, `SELECT group_uuid FROM restock_merge_groups WHERE batch_op_uuid IS NOT NULL AND import_source='' AND attempt_count=0
                                 AND status IN ('op_collecting','due')${scope}`, sp);
    const evs = rawAll(raw, `SELECT event_uuid FROM restock_auto_events WHERE status IN ('op_queued','op_processing','op_merge_queued','op_merge_processing')${scope}`, sp);
    const bats = rawAll(raw, `SELECT b.batch_uuid FROM restock_notify_batches b JOIN restock_auto_events e ON e.event_uuid=b.auto_event_uuid AND e.store_id=b.store_id
                              WHERE b.source='auto' AND e.notify_mode='per_item' AND COALESCE(b.taken_over_by,'')='' AND COALESCE(b.import_source,'')=''
                                AND (b.status IN ('sending','previewed') OR (b.status='paused' AND b.pause_reason<>'rollback_prepare'))${scope.replace('store_id', 'b.store_id')}`, sp);
    const att = rawGet(raw, `SELECT COUNT(*) AS c FROM restock_merge_groups WHERE batch_op_uuid IS NOT NULL AND import_source='' AND attempt_count>0 AND status IN ('sending','retry_wait')${scope}`, sp);
    plan.op_groups_unattempted = groups.length; plan.op_events = evs.length; plan.per_item_batches = bats.length; plan.op_groups_attempted_untouched = Number(att && att.c) || 0;
    if (dry) return;
    for (const g of groups) RM()._cancelUnattemptedRaw(raw, g.group_uuid, 'rollback_prepare');
    for (const e of evs) raw.run("UPDATE restock_auto_events SET status='cancelled', reason='rollback_prepare', completed_at=datetime('now') WHERE event_uuid=?", [e.event_uuid]);
    for (const b of bats) {
      // 送出中被中斷（服務停止時才會留下）→ 與開機恢復相同：逐筆 sending → 結果待確認（保留 key）
      raw.run("UPDATE restock_notify_deliveries SET status='unknown', error_code='interrupted', updated_at=datetime('now') WHERE batch_uuid=? AND status='sending'", [b.batch_uuid]);
      RA().applyStaleRaw(raw, b.batch_uuid, 'rollback_prepare');
    }
  };
  if (dry) work(); else db.runDurableTransaction(work);
  return { dry_run: dry, ...plan };
}

module.exports = {
  STATUSES, STATUS_LABEL, MODES, MODE_LABEL, MAX_ITEMS, FP_FIELDS, BatchOpError,
  migrate, fingerprint, notifyPlan, preview, apply, detail, prepareRollbackToR1,
};
