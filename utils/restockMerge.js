// utils/restockMerge.js — R54.4／MBV2-HF1-C6.3：同一波補貨多商品合併通知（恢復販售自動補貨通知的合併發送）
//
// 範圍：只合併既有「恢復販售自動補貨通知」（utils/restockAuto.js）在合併開關開啟時「新建立」的事件。
//   不擴大觸發來源、不掃描歷史、不補發；手動「預覽 → 確認發送」維持原樣（不合併、不延遲）。
//   合併開關（restock_auto_merge_enabled，按店別保存，預設關閉）關閉時，自動事件照基準逐商品處理，不等待 60 秒。
//
// 分組鍵：店別＋會員（LINE UID）＋實際供應日期＋取餐方式＋設定世代（合併世代 merge_gen＋自動通知 epoch）。
//   第一項合格商品持久化入組的伺服器時間為 t0；截止 due_at＝t0＋60,000ms（固定，後續商品不延長）。
//   入組條件為 joined_at < due_at（[t0, due_at)）；恰好到期或之後的事件不能塞回已到期群組（即使 worker 尚未執行），
//   入組交易內會先把到期群組關閉（collecting → due），再為新事件建立下一個群組。
//
// 共用防重（與手動、逐商品自動通知同一套名額）：
//   每個「商品／登記週期」對應一筆 restock_notify_batches（source='merged'、status='merged'，只作對應與歷史，任何版本的
//   既有 worker 都不會處理此狀態）與一筆 restock_notify_deliveries（claim=1、retry_key=NULL）。名額以既有部分唯一索引
//   (store_id, request_uuid) WHERE claim=1 在 durable 交易內原子取得：手動先取得 → 合併排除該項（in_other_batch）；
//   合併先取得 → 手動預覽／確認看得到「已在其他批次處理」。對應列的狀態隨群組同步（sending／retry_wait／accepted／unknown…），
//   既有 cycleEvidence（已受理／曾嘗試）因此在所有版本（含回退後的 R2）都能看到合併通知的證據。
//   對應列 retry_key 永遠為 NULL：既有 runBatch／resumeBatch 只處理有 retry_key 的列，不會把合併成員當逐商品工作送出。
//
// 發送：一個群組只有一則訊息、一把 retry key、一次實際推播（沿用 utils/linePush.js，不另寫捷徑）。
//   首次送出前在 durable 交易內：重新核對全部資格與版本 → 剔除失效成員（記錄原因、釋放未送出名額）→ 凍結訊息／連結／hash
//   與成員 → 保存 retry key → 原子領取（due → sending、attempt_count+1）；交易提交後才呼叫 LINE。
//   重試沿用同一收件人、同一凍結內容、同一 retry key。結果語意沿用 restockNotify.applyResult（已受理≠已送達或已讀）。
//
// 本系統可保證：同一店同一登記週期最多一份有效名額；同一群組只用一把 retry key、一份凍結內容；可能已交給 LINE 的工作
//   不會被當成未發送而換 key 或改走單品。外部 API 結果不明時無法保證端到端 exactly-once（依 LINE retry key 24 小時語意）。
'use strict';

const crypto = require('crypto');
const linePushModule = require('./linePush');

const KEY_MERGE = 'restock_auto_merge_enabled';
const KEY_MERGE_GEN = 'restock_auto_merge_gen';
const WINDOW_MS = 60000; // 固定 60 秒（本輪不提供調整）
const MAX_LIST_ITEMS = 8;
const MAX_NAME_CHARS = 30;
const MAX_STORE_CHARS = 40;
const LINE_TEXT_LIMIT = 5000; // LINE Messaging API text message 上限 5,000 字元；本模組另以 MESSAGE_SOFT_LIMIT 自我限制
const MESSAGE_SOFT_LIMIT = 1000;
const EVENT_MAX_AGE_MS = 12 * 3600e3;

function RN() { return require('./restockNotify'); }
function RA() { return require('./restockAuto'); }

function rawAll(raw, sql, params) { const st = raw.prepare(sql); try { if (params && params.length) st.bind(params); const out = []; while (st.step()) out.push(st.getAsObject()); return out; } finally { st.free(); } }
function rawGet(raw, sql, params) { return rawAll(raw, sql, params)[0] || null; }
function rawRun(raw, sql, params) { raw.run(sql, params || []); return raw.getRowsModified(); }
function colNames(raw, t) { try { return rawAll(raw, `PRAGMA table_info(${t})`).map((c) => c.name); } catch { return []; } }
function utcStr(ms) { return new Date(ms).toISOString().slice(0, 19).replace('T', ' '); }
function nowStr() { return utcStr(Date.now()); }
function parseUtc(s) { if (!s) return NaN; return Date.parse(String(s).replace(' ', 'T') + 'Z'); }
function sha256(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_RE = /^[A-Za-z0-9_-]{8,64}$/;

// ══════════════════════════════════════════════════════════════════════
//  遷移（additive、idempotent）
// ══════════════════════════════════════════════════════════════════════
function migrate(raw) {
  raw.run(`CREATE TABLE IF NOT EXISTS restock_merge_groups (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    group_uuid          TEXT NOT NULL,
    public_id           TEXT NOT NULL,
    store_id            TEXT NOT NULL,
    line_user_id        TEXT NOT NULL,
    supply_date         TEXT NOT NULL,
    fulfillment_mode    TEXT NOT NULL,
    merge_gen           INTEGER NOT NULL,
    auto_epoch          INTEGER NOT NULL,
    window_start_ms     INTEGER NOT NULL,
    due_at_ms           INTEGER NOT NULL,
    status              TEXT NOT NULL DEFAULT 'collecting',
    reason              TEXT NOT NULL DEFAULT '',
    pause_reason        TEXT NOT NULL DEFAULT '',
    message_text        TEXT NOT NULL DEFAULT '',
    link_url            TEXT NOT NULL DEFAULT '',
    message_hash        TEXT NOT NULL DEFAULT '',
    frozen_members_json TEXT NOT NULL DEFAULT '[]',
    frozen_at           TEXT DEFAULT NULL,
    retry_key           TEXT DEFAULT NULL,
    attempt_count       INTEGER NOT NULL DEFAULT 0,
    max_attempts        INTEGER NOT NULL DEFAULT 4,
    first_attempt_at    TEXT DEFAULT NULL,
    last_attempt_at     TEXT DEFAULT NULL,
    next_attempt_ms     INTEGER DEFAULT NULL,
    accepted_at         TEXT DEFAULT NULL,
    last_http_status    INTEGER DEFAULT NULL,
    error_code          TEXT NOT NULL DEFAULT '',
    line_request_id     TEXT NOT NULL DEFAULT '',
    accepted_request_id TEXT NOT NULL DEFAULT '',
    taken_over_by       TEXT NOT NULL DEFAULT '',
    created_at          TEXT DEFAULT (datetime('now')),
    updated_at          TEXT DEFAULT (datetime('now')),
    completed_at        TEXT DEFAULT NULL,
    import_source       TEXT NOT NULL DEFAULT ''
  )`);
  raw.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_rmg_uuid ON restock_merge_groups(group_uuid)');
  raw.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_rmg_public ON restock_merge_groups(store_id, public_id)');
  raw.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_rmg_retry_key ON restock_merge_groups(retry_key) WHERE retry_key IS NOT NULL');
  // 同一分組鍵同時最多一個「收集中」群組（到期群組在入組交易內先關閉，才建立下一個）
  raw.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_rmg_collecting ON restock_merge_groups(store_id, line_user_id, supply_date, fulfillment_mode, merge_gen, auto_epoch)
           WHERE status='collecting'`);
  raw.run('CREATE INDEX IF NOT EXISTS idx_rmg_store_status ON restock_merge_groups(store_id, status, id)');
  raw.run(`CREATE TABLE IF NOT EXISTS restock_merge_members (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    member_uuid          TEXT NOT NULL,
    group_uuid           TEXT NOT NULL,
    store_id             TEXT NOT NULL,
    product_id           INTEGER NOT NULL,
    product_uuid         TEXT NOT NULL DEFAULT '',
    product_name         TEXT NOT NULL DEFAULT '',
    product_auto_version INTEGER DEFAULT NULL,
    request_uuid         TEXT NOT NULL,
    cycle_no             INTEGER DEFAULT NULL,
    consent_uuid         TEXT NOT NULL DEFAULT '',
    event_uuid           TEXT NOT NULL DEFAULT '',
    batch_uuid           TEXT NOT NULL,
    delivery_uuid        TEXT NOT NULL,
    notice_kind          TEXT NOT NULL DEFAULT 'restock',
    joined_at_ms         INTEGER NOT NULL,
    status               TEXT NOT NULL DEFAULT 'active',
    exclusion_reason     TEXT NOT NULL DEFAULT '',
    removed_at           TEXT DEFAULT NULL,
    created_at           TEXT DEFAULT (datetime('now')),
    import_source        TEXT NOT NULL DEFAULT ''
  )`);
  raw.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_rmm_uuid ON restock_merge_members(member_uuid)');
  raw.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_rmm_group_request ON restock_merge_members(group_uuid, request_uuid)');
  raw.run('CREATE INDEX IF NOT EXISTS idx_rmm_store_group ON restock_merge_members(store_id, group_uuid, status)');
  raw.run('CREATE INDEX IF NOT EXISTS idx_rmm_batch ON restock_merge_members(batch_uuid)');
  // 群組層級開啟紀錄（一次開啟只算一次；商品層級的對應點擊另寫入既有 restock_notify_clicks）
  raw.run(`CREATE TABLE IF NOT EXISTS restock_merge_opens (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    open_uuid     TEXT NOT NULL,
    store_id      TEXT NOT NULL,
    group_uuid    TEXT NOT NULL,
    open_key      TEXT NOT NULL,
    line_user_id  TEXT NOT NULL DEFAULT '',
    recipient     INTEGER DEFAULT NULL,
    visitor_id    TEXT NOT NULL DEFAULT '',
    session_id    TEXT NOT NULL DEFAULT '',
    created_at    TEXT DEFAULT (datetime('now')),
    identified_at TEXT DEFAULT NULL,
    import_source TEXT NOT NULL DEFAULT ''
  )`);
  raw.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_rmo_uuid ON restock_merge_opens(open_uuid)');
  raw.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_rmo_open ON restock_merge_opens(store_id, group_uuid, open_key)');
  // 自動事件：合併世代（NULL＝逐商品基準事件）
  const ecols = colNames(raw, 'restock_auto_events');
  if (ecols.length && !ecols.includes('merge_gen')) raw.run('ALTER TABLE restock_auto_events ADD COLUMN merge_gen INTEGER DEFAULT NULL');
  // C6.3 R1：發送總開關世代（restock_notify_send_gen）。欄位第一次加入時（由 C6.3 升級）以各店目前世代回填既有列，
  //   既有工作照 C6.3 原規則繼續；之後總開關任何一次真正變更都會讓它們成為舊世代。新列一律在建立時寫入。
  const genOf = (t) => `COALESCE((SELECT CAST(s.value AS INTEGER) FROM settings s WHERE s.store_id=${t}.store_id AND s.key='restock_notify_send_gen'), 0)`;
  if (!colNames(raw, 'restock_merge_groups').includes('send_gen')) {
    raw.run('ALTER TABLE restock_merge_groups ADD COLUMN send_gen INTEGER DEFAULT NULL');
    raw.run(`UPDATE restock_merge_groups SET send_gen=${genOf('restock_merge_groups')} WHERE import_source=''`);
  }
  const ecols2 = colNames(raw, 'restock_auto_events');
  if (ecols2.length && !ecols2.includes('send_gen')) {
    raw.run('ALTER TABLE restock_auto_events ADD COLUMN send_gen INTEGER DEFAULT NULL');
    raw.run(`UPDATE restock_auto_events SET send_gen=${genOf('restock_auto_events')} WHERE merge_gen IS NOT NULL AND import_source=''`);
  }
  // C6.3 延伸：批次販售狀態的操作紀錄與「本次操作」邊界（restock_batch_ops、batch_op_uuid、notify_mode、op_collecting 唯一索引）
  require('./restockBatchOps').migrate(raw);
}

// ══════════════════════════════════════════════════════════════════════
//  設定（按店別；預設關閉；升級不自動開啟）
// ══════════════════════════════════════════════════════════════════════
function _settingRaw(raw, storeId, key) { const r = rawGet(raw, 'SELECT value FROM settings WHERE store_id=? AND key=?', [storeId, key]); return r && r.value != null ? String(r.value) : null; }
function mergeEnabledRaw(raw, storeId) { return _settingRaw(raw, storeId, KEY_MERGE) === '1'; } // 缺省／非法值一律視為關閉
function mergeGenRaw(raw, storeId) { return Math.trunc(Number(_settingRaw(raw, storeId, KEY_MERGE_GEN))) || 0; }
function isMergeEnabled(db, storeId) { return mergeEnabledRaw(db._db, storeId); }
function mergeGen(db, storeId) { return mergeGenRaw(db._db, storeId); }

function getConfig(db, storeId) {
  const ac = RA().getConfig(db, storeId);
  const enabled = isMergeEnabled(db, storeId);
  const ineffective = [];
  if (!ac.enabled) ineffective.push('auto_disabled');
  if (!ac.send_enabled) ineffective.push('send_disabled');
  if (!ac.config_complete) ineffective.push('config_incomplete');
  if (!ac.participating_products.length) ineffective.push('no_participating_products');
  const raw = db._db;
  const cnt = (st) => Number((rawGet(raw, `SELECT COUNT(*) AS c FROM restock_merge_groups WHERE store_id=? AND status IN (${st.map(() => '?').join(',')}) AND import_source=''`, [storeId, ...st]) || {}).c) || 0;
  return {
    enabled, window_seconds: WINDOW_MS / 1000, label: '同一位顧客的補貨通知合併發送（等候約 60 秒）',
    effective: enabled && ineffective.length === 0, ineffective_reasons: enabled ? ineffective : [],
    auto_enabled: !!ac.enabled, send_enabled: !!ac.send_enabled, config_complete: !!ac.config_complete,
    collecting_groups: cnt(['collecting', 'op_collecting', 'due']), retrying_groups: cnt(['retry_wait']), attention_groups: cnt(['unknown', 'held', 'paused']),
    rules: {
      scope: '只合併「恢復販售自動補貨通知」在開啟後新產生的事件；手動「預覽 → 確認發送」不合併、不延遲',
      group: '同一位顧客、同一店、同一個實際供應日期與取餐方式、同一設定世代的商品合併成一則；不同日期或取餐方式分開發送',
      window: '第一項商品入組後固定等候 60 秒（後續商品不延長）；只剩一項仍照常發送一則，沒有合格商品則不發送',
      recheck: '送出前重新核對登記、同意、份數、商品參與與版本、可訂購日期；失效商品剔除並記錄原因',
      switch: '關閉合併時，尚未送出的合併通知作廢（不改成逐商品補發）；之後的新事件依當時設定處理；重新開啟不追發',
      requires: '必須同時開啟「補貨通知發送」總開關與「恢復販售時自動發送補貨通知」，合併開關不會代替或自動打開它們',
      master: '「補貨通知發送」總開關關閉時，尚未送出的合併通知作廢並釋放名額，待重試者暫停保留原 key 與紀錄；重新開啟後舊工作不復活、不追發，只處理之後的新事件',
    },
  };
}
// 只有值真正改變才遞增世代；重複保存相同值不重設窗口或世代。
// 關閉：使尚未首次嘗試的合併工作失效（不拆成逐商品補發），釋放其名額；已可能交給 LINE 的工作保留證據並暫停（不釋放、不換 key）。
function setEnabled(db, storeId, enabled, actor) {
  let changed = false, invalidated = 0, paused = 0, events = 0;
  db.runDurableTransaction(() => {
    const raw = db._db;
    const was = mergeEnabledRaw(raw, storeId);
    if (was === !!enabled) return;
    changed = true;
    const gen = mergeGenRaw(raw, storeId) + 1;
    raw.run('INSERT OR REPLACE INTO settings (store_id, key, value) VALUES (?,?,?)', [storeId, KEY_MERGE, enabled ? '1' : '0']);
    raw.run('INSERT OR REPLACE INTO settings (store_id, key, value) VALUES (?,?,?)', [storeId, KEY_MERGE_GEN, String(gen)]);
    const r = invalidatePendingRaw(raw, storeId, enabled ? 'merge_gen_stale' : 'merge_disabled');
    invalidated = r.invalidated; paused = r.paused; events = r.events;
  });
  void actor;
  return { ...getConfig(db, storeId), changed, invalidated_groups: invalidated, paused_groups: paused, cancelled_events: events };
}
// 尚未首次嘗試的群組（collecting／due）作廢並釋放名額；重試等待中的群組（曾交給 LINE）暫停保留證據；
// 合併事件尚未入組者取消（不改走逐商品）。
function invalidatePendingRaw(raw, storeId, reason) {
  // C6.3 延伸：本次操作專屬群組（op_collecting）同樣作廢（本批次合併也受合併開關／世代約束，不改走逐商品）
  const groups = rawAll(raw, "SELECT group_uuid FROM restock_merge_groups WHERE store_id=? AND status IN ('collecting','op_collecting','due') AND import_source=''", [storeId]);
  for (const g of groups) cancelUnattemptedRaw(raw, g.group_uuid, reason);
  const p = rawRun(raw, `UPDATE restock_merge_groups SET status='paused', pause_reason=?, next_attempt_ms=NULL, updated_at=?
                         WHERE store_id=? AND status='retry_wait' AND taken_over_by='' AND import_source=''`, [reason, nowStr(), storeId]);
  if (p) syncDeliveriesFromPausedRaw(raw, storeId);
  const ev = rawRun(raw, "UPDATE restock_auto_events SET status='cancelled', reason=?, completed_at=datetime('now') WHERE store_id=? AND status IN ('merge_queued','op_merge_queued')", [reason, storeId]);
  return { invalidated: groups.length, paused: p, events: ev };
}
// C6.3 R1：發送總開關真正變更時（由 restockNotify.applySendSwitchChangeRaw 在同一交易內呼叫；世代已遞增）。
//   關閉：未嘗試的群組（collecting／due）作廢並釋放名額；待重試群組（曾交給 LINE，含店家先前已接手者）暫停，
//         保留凍結內容、retry key、嘗試次數與名額，不自動續送；尚未入組的合併事件取消（不改走逐商品）。
//   開啟：只遞增世代（關閉期間及之前留下、尚未處理的事件與群組在處理時以世代判定為舊工作）。
//   入組中（merge_processing）的事件不在此改狀態：其世代已過期，入組時一律略過（含重啟後恢復排隊者）。
function onSendSwitchChangedRaw(raw, storeId, enabled) {
  if (enabled) return { invalidated: 0, paused: 0, events: 0 };
  const groups = rawAll(raw, "SELECT group_uuid FROM restock_merge_groups WHERE store_id=? AND status IN ('collecting','op_collecting','due') AND import_source=''", [storeId]);
  for (const g of groups) cancelUnattemptedRaw(raw, g.group_uuid, 'send_disabled');
  const p = rawRun(raw, `UPDATE restock_merge_groups SET status='paused', pause_reason='send_disabled', next_attempt_ms=NULL, updated_at=?
                         WHERE store_id=? AND status='retry_wait' AND import_source=''`, [nowStr(), storeId]);
  if (p) syncDeliveriesFromPausedRaw(raw, storeId);
  // C6.3 延伸：本批次合併與本批次逐品的待處理事件同樣取消（逐品已建立的自動批次由逐筆送出前的世代核對處理）
  const ev = rawRun(raw, "UPDATE restock_auto_events SET status='cancelled', reason='send_disabled', completed_at=datetime('now') WHERE store_id=? AND status IN ('merge_queued','op_merge_queued','op_queued')", [storeId]);
  return { invalidated: groups.length, paused: p, events: ev };
}
function syncDeliveriesFromPausedRaw(raw, storeId) {
  // 暫停（曾交給 LINE）：對應列由 retry_wait 改為 held（未受理、待店家續送；保留 claim 與嘗試證據）
  rawRun(raw, `UPDATE restock_notify_deliveries SET status='held', next_attempt_at=NULL, updated_at=datetime('now')
               WHERE store_id=? AND status='retry_wait' AND batch_uuid IN (SELECT m.batch_uuid FROM restock_merge_members m
                 JOIN restock_merge_groups g ON g.group_uuid=m.group_uuid WHERE g.store_id=? AND g.status='paused' AND m.status='active')`, [storeId, storeId]);
}
// 未嘗試群組作廢：成員對應列 cancelled＋釋放名額（attempt_count=0 才會被改；曾嘗試者不在此函式處理範圍）
function cancelUnattemptedRaw(raw, groupUuid, reason) {
  const g = rawGet(raw, 'SELECT * FROM restock_merge_groups WHERE group_uuid=?', [groupUuid]);
  if (!g || !['collecting', 'op_collecting', 'due'].includes(g.status) || Number(g.attempt_count) > 0) return false;
  const mem = rawAll(raw, "SELECT * FROM restock_merge_members WHERE group_uuid=? AND status='active'", [groupUuid]);
  for (const m of mem) {
    rawRun(raw, `UPDATE restock_notify_deliveries SET status='cancelled', exclusion_reason=?, claim=NULL, updated_at=datetime('now')
                 WHERE delivery_uuid=? AND attempt_count=0 AND status IN ('pending','held')`, [reason, m.delivery_uuid]);
    rawRun(raw, "UPDATE restock_merge_members SET status='removed', exclusion_reason=?, removed_at=? WHERE id=? AND status='active'", [reason, nowStr(), m.id]);
  }
  rawRun(raw, "UPDATE restock_merge_groups SET status='cancelled', reason=?, completed_at=?, updated_at=? WHERE group_uuid=? AND status IN ('collecting','op_collecting','due')", [reason, nowStr(), nowStr(), groupUuid]);
  return true;
}

// ══════════════════════════════════════════════════════════════════════
//  入組（由 restockAuto.processQueued 對 status='merge_queued' 的事件呼叫）
// ══════════════════════════════════════════════════════════════════════
function skip(reason, details) { return { status: 'skipped', reason, details: details || [], batches: [] }; }
// 份數：本週期「尚待購買」（扣除已完成與訂購中）必須大於 0（沿用 demandSettlement.qtyView／reservedMap）
function toBuyOf(db, storeId, req) {
  try {
    const DS = require('./demandSettlement');
    const reserved = DS.reservedMap(db, storeId, [req.request_uuid]).get(String(req.request_uuid)) || 0;
    return DS.qtyView(req.desired_qty, req.settled_qty, reserved).to_buy_qty;
  } catch { return Number(req.desired_qty) || 0; }
}
// 自動通知（事件層級）資格：與 restockAuto.processEvent 相同的檢查與順序
function eventStaleReason(db, storeId, ev) {
  const R = RA();
  if (!R.isEnabled(db, storeId)) return 'auto_disabled';
  if (Number(ev.epoch) !== R.currentEpoch(db, storeId)) return 'auto_reenabled_new_baseline';
  if (ev.product_auto_version == null) return 'legacy_event_unverified';
  const created = parseUtc(ev.created_at);
  if (Number.isFinite(created) && Date.now() - created > EVENT_MAX_AGE_MS) return 'event_stale';
  const cap = RN().getCapability(db, storeId);
  if (!cap.send_enabled) return 'send_disabled';
  if (!cap.config_complete) return 'config_incomplete';
  // C6.3 R1：事件建立後總開關曾變更（即使目前已重新開啟）→ 舊事件，不入組。
  //   沒有世代（回退到原 C6.3 期間建立、無法證明期間總開關未切換）→ 一律不入組（send_gen_unproven）。
  if (ev.send_gen == null) return 'send_gen_unproven';
  if (Number(ev.send_gen) !== RN().sendGenRaw(db._db, storeId)) return 'send_gen_stale';
  const prod = db.get('SELECT * FROM products WHERE id=? AND store_id=?', [Number(ev.product_id), storeId]);
  if (!prod) return 'product_missing';
  if (Number(prod.restock_auto_notify || 0) !== 1) return 'product_not_participating';
  if (Number(prod.restock_auto_version) !== Number(ev.product_auto_version)) return 'product_version_stale';
  if (!isMergeEnabled(db, storeId)) return 'merge_disabled';
  if (ev.merge_gen == null || Number(ev.merge_gen) !== mergeGen(db, storeId)) return 'merge_gen_stale';
  return '';
}
function ingestEvent(db, storeId, ev) {
  const why = eventStaleReason(db, storeId, ev);
  if (why) return skip(why);
  let modes = [];
  try { modes = JSON.parse(ev.modes_json || '[]'); } catch { modes = []; }
  const MP = RA().MODE_PRIORITY;
  const details = [], groups = new Set();
  for (const m of modes.slice().sort((a, b) => MP.indexOf(a.mode) - MP.indexOf(b.mode))) {
    const gate = RN().productGate(db, storeId, Number(ev.product_id), m.mode, m.date);
    if (!gate.ok) { details.push({ mode: m.mode, date: m.date, result: 'skipped', reason: gate.reason === 'collect_disabled' ? 'collect_disabled' : 'date_not_orderable:' + gate.reason }); continue; }
    const r = ingestMode(db, storeId, ev, m.mode, m.date, gate.notice_kind);
    for (const g of r.groups) groups.add(g);
    details.push({ mode: m.mode, date: m.date, notice_kind: gate.notice_kind, result: r.joined ? 'merged' : 'skipped', joined: r.joined, excluded: r.excluded, exclusions: r.exclusions, ...(r.joined ? {} : { reason: 'no_eligible_recipient' }) });
  }
  if (groups.size) setImmediate(() => { try { kick(db, storeId); } catch (e) { console.warn('[restockMerge] kick:', e && e.message); } });
  if (!groups.size) return skip(details.map((d) => d.reason).filter(Boolean)[0] || 'no_mode_sendable', details);
  return { status: 'completed', reason: '', details, batches: [], groups: [...groups] };
}
function ingestMode(db, storeId, ev, mode, date, noticeKind) {
  const pid = Number(ev.product_id);
  // C6.3 延伸：本批次合併只入組到本次操作專屬群組（op_collecting，鍵含 batch_op_uuid）；一般事件只入組到一般群組（collecting、沒有操作識別）
  const opUuid = ev.notify_mode === 'batch_merge' && ev.batch_op_uuid ? String(ev.batch_op_uuid) : null;
  const collectSt = opUuid ? 'op_collecting' : 'collecting';
  const exclusions = {}; let joined = 0, excluded = 0; const groups = [];
  const bump = (k) => { exclusions[k] = (exclusions[k] || 0) + 1; excluded++; };
  db.runDurableTransaction(() => {
    const raw = db._db;
    // 每位會員只看最新一個登記週期（與 restockNotify.computePreview 相同）
    const reqs = rawAll(raw, `SELECT r.* FROM product_demand_requests r
                              WHERE r.store_id=? AND r.product_id=? AND r.id = (
                                SELECT r2.id FROM product_demand_requests r2 WHERE r2.store_id=r.store_id AND r2.product_id=r.product_id
                                  AND r2.line_user_id=r.line_user_id ORDER BY r2.cycle_no DESC, r2.id DESC LIMIT 1)
                              ORDER BY r.id ASC`, [storeId, pid]);
    const prod = rawGet(raw, 'SELECT * FROM products WHERE id=? AND store_id=?', [pid, storeId]);
    const productName = String((prod.line_name || '').trim() || prod.name || '');
    const productUuid = RN()._internal.ensureProductUuidRaw(raw, storeId, pid);
    const autoEpoch = Number(ev.epoch), gen = Number(ev.merge_gen), sendGen = Number(ev.send_gen);
    for (const req of reqs) {
      const evr = RN().evaluateRecipient(db, storeId, req, mode);
      if (!evr.ok) { if (!['pref_mismatch', 'cancelled', 'expired', 'not_active'].includes(evr.reason)) bump(evr.reason); continue; }
      if (toBuyOf(db, storeId, req) <= 0) { bump('ordering_in_progress'); continue; }
      const now = Date.now();
      // 收集中的群組：到期（now >= due_at）→ 先關閉，再建立下一波（恰好到期的事件不塞回已到期群組）
      let g = opUuid
        ? rawGet(raw, `SELECT * FROM restock_merge_groups WHERE store_id=? AND batch_op_uuid=? AND line_user_id=? AND supply_date=? AND fulfillment_mode=? AND merge_gen=? AND auto_epoch=? AND status='op_collecting'`,
          [storeId, opUuid, req.line_user_id, date, mode, gen, autoEpoch])
        : rawGet(raw, `SELECT * FROM restock_merge_groups WHERE store_id=? AND line_user_id=? AND supply_date=? AND fulfillment_mode=? AND merge_gen=? AND auto_epoch=? AND status='collecting' AND batch_op_uuid IS NULL`,
          [storeId, req.line_user_id, date, mode, gen, autoEpoch]);
      if (g && now >= Number(g.due_at_ms)) { rawRun(raw, "UPDATE restock_merge_groups SET status='due', updated_at=? WHERE id=? AND status=?", [nowStr(), g.id, collectSt]); g = null; }
      // C6.3 R1：收集中的群組屬於較舊的總開關世代 → 作廢（釋放未嘗試名額），新事件另開群組，不併入舊工作
      if (g && (g.send_gen == null || Number(g.send_gen) !== sendGen)) { cancelUnattemptedRaw(raw, g.group_uuid, g.send_gen == null ? 'send_gen_unproven' : 'send_gen_stale'); g = null; }
      // 同一群組已有此登記週期（重複事件）→ 只納入一次
      if (g && rawGet(raw, 'SELECT 1 AS x FROM restock_merge_members WHERE group_uuid=? AND request_uuid=?', [g.group_uuid, req.request_uuid])) { bump('duplicate_in_group'); continue; }
      // 共用名額：在同一交易內以既有部分唯一索引原子取得
      const deliveryUuid = crypto.randomUUID(), batchUuid = crypto.randomUUID();
      try {
        raw.run(`INSERT INTO restock_notify_deliveries (delivery_uuid, batch_uuid, store_id, product_id, request_uuid, cycle_no, line_user_id,
                   consent_uuid, retry_key, claim, status, max_attempts) VALUES (?,?,?,?,?,?,?,?,NULL,1,'pending',?)`,
        [deliveryUuid, batchUuid, storeId, pid, req.request_uuid, req.cycle_no, req.line_user_id, evr.consent_uuid || '', RN()._internal.maxAttempts()]);
      } catch (e) {
        if (!/UNIQUE/i.test(String(e && e.message))) throw e;
        bump('in_other_batch'); continue;
      }
      if (!g) {
        const gu = crypto.randomUUID();
        raw.run(`INSERT INTO restock_merge_groups (group_uuid, public_id, store_id, line_user_id, supply_date, fulfillment_mode, merge_gen, auto_epoch,
                   window_start_ms, due_at_ms, status, max_attempts, created_at, updated_at, send_gen, batch_op_uuid) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [gu, crypto.randomUUID(), storeId, req.line_user_id, date, mode, gen, autoEpoch, now, now + WINDOW_MS, collectSt, RN()._internal.maxAttempts(), nowStr(), nowStr(), sendGen, opUuid]);
        g = rawGet(raw, 'SELECT * FROM restock_merge_groups WHERE group_uuid=?', [gu]);
      }
      raw.run(`INSERT INTO restock_notify_batches (batch_uuid, store_id, product_id, product_uuid, product_name_snapshot, fulfillment_mode, supply_date, notice_kind,
                 message_text, link_url, message_hash, status, preview_json, candidate_count, created_by, created_at, updated_at, tracking_id,
                 source, auto_event_uuid, auto_epoch, auto_product_version)
               VALUES (?,?,?,?,?,?,?,?,'','','','merged',?,1,?,datetime('now'),datetime('now'),?,'merged',?,?,?)`,
      [batchUuid, storeId, pid, productUuid, productName, mode, date, noticeKind, JSON.stringify({ merge_group_uuid: g.group_uuid }), 'merge:' + g.group_uuid,
        require('./restockTracking').newTrackingId(), String(ev.event_uuid), autoEpoch, Number(ev.product_auto_version)]);
      raw.run(`INSERT INTO restock_merge_members (member_uuid, group_uuid, store_id, product_id, product_uuid, product_name, product_auto_version, request_uuid, cycle_no,
                 consent_uuid, event_uuid, batch_uuid, delivery_uuid, notice_kind, joined_at_ms, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'active',?)`,
      [crypto.randomUUID(), g.group_uuid, storeId, pid, productUuid || '', productName, Number(ev.product_auto_version), req.request_uuid, req.cycle_no,
        evr.consent_uuid || '', String(ev.event_uuid), batchUuid, deliveryUuid, noticeKind || 'restock', now, nowStr()]);
      joined++; groups.push(g.group_uuid);
    }
  });
  return { joined, excluded, exclusions, groups };
}

// ══════════════════════════════════════════════════════════════════════
//  訊息與連結（有界摘要；一則）
// ══════════════════════════════════════════════════════════════════════
function clip(s, n) { const a = Array.from(String(s || '')); return a.length > n ? a.slice(0, n - 1).join('') + '…' : a.join(''); }
function buildMergeLink(db, storeId, publicId, mode, date) {
  const liff = RN()._internal.setting(db, storeId, 'line_member_liff_id', '');
  if (!liff || !publicId) return null;
  // 沿用既有通知連結外框（product_ref＋src=restock），mg=1 表示 product_ref 是群組的公開識別（不是商品）。
  const q = new URLSearchParams({ store_id: storeId, product_ref: publicId, src: 'restock', mg: '1', m: mode, d: date });
  return `https://liff.line.me/${encodeURIComponent(liff)}?${q.toString()}`;
}
function buildMessage({ storeName, items, mode, date, link }) {
  const kinds = new Set(items.map((i) => i.notice_kind));
  const allPre = kinds.size === 1 && kinds.has('preorder');
  const allRe = kinds.size === 1 && kinds.has('restock');
  const head = allPre ? '你登記的商品已開放預購' : (allRe ? '你登記的商品已恢復供應' : '你登記的商品已恢復供應或開放預購');
  const I = RN()._internal;
  const shown = items.slice(0, MAX_LIST_ITEMS).map((i) => `・${clip(i.name, MAX_NAME_CHARS)}`);
  const rest = items.length - shown.length;
  const lines = [
    `【${clip(storeName, MAX_STORE_CHARS)}】${head}`,
    `${allPre ? '預購日期' : '供應日期'}：${I.fmtDateZh(date)}`,
    `取餐方式：${I.MODE_LABEL[mode] || mode}`,
    `商品（共 ${items.length} 項）：`,
    ...shown,
    ...(rest > 0 ? [`…等 ${items.length} 項（完整清單請點下方連結查看）`] : []),
    `查看我的登記商品：${link}`,
    RN().DISCLAIMER,
    '如不想再收到此商品的通知，可在點餐頁「我的補貨登記」取消。',
  ];
  const text = lines.join('\n');
  if (Array.from(text).length > Math.min(MESSAGE_SOFT_LIMIT, LINE_TEXT_LIMIT)) throw new Error('merged message exceeds bound');
  return text;
}

// ══════════════════════════════════════════════════════════════════════
//  成員資格（首次送出前、店家續送前共用；只讀，可在交易內呼叫）
// ══════════════════════════════════════════════════════════════════════
function memberReason(db, storeId, g, m) {
  const raw = db._db;
  const d = rawGet(raw, 'SELECT * FROM restock_notify_deliveries WHERE delivery_uuid=? AND store_id=?', [m.delivery_uuid, storeId]);
  if (!d) return 'mapping_missing';
  if (Number(g.attempt_count) === 0 && (d.status !== 'pending' || Number(d.claim) !== 1)) return d.exclusion_reason || ('mapping_' + d.status);
  const prod = rawGet(raw, 'SELECT restock_auto_notify, restock_auto_version FROM products WHERE id=? AND store_id=?', [Number(m.product_id), storeId]);
  if (!prod) return 'product_missing';
  if (!g.taken_over_by) {
    if (Number(prod.restock_auto_notify || 0) !== 1) return 'auto_product_not_participating';
    if (m.product_auto_version == null || Number(prod.restock_auto_version) !== Number(m.product_auto_version)) return 'auto_product_version_stale';
  }
  const req = rawGet(raw, 'SELECT * FROM product_demand_requests WHERE store_id=? AND request_uuid=?', [storeId, m.request_uuid]);
  if (!req || Number(req.product_id) !== Number(m.product_id) || req.line_user_id !== g.line_user_id) return 'not_found';
  const ev = RN().evaluateRecipient(db, storeId, req, g.fulfillment_mode, { ownBatch: m.batch_uuid, ownDelivery: m.delivery_uuid });
  if (!ev.ok) return ev.reason;
  if (toBuyOf(db, storeId, req) <= 0) return 'ordering_in_progress';
  const gate = RN().productGate(db, storeId, Number(m.product_id), g.fulfillment_mode, g.supply_date);
  if (!gate.ok) return gate.reason === 'collect_disabled' ? 'collect_disabled' : 'product_not_orderable:' + gate.reason;
  return '';
}
// 群組層級（設定世代）：未被店家明確接手者，合併開關、合併世代、自動開關、epoch 都必須相符
function groupStaleReason(db, storeId, g) {
  const cap = RN().getCapability(db, storeId);
  if (!cap.send_enabled) return 'send_disabled';
  if (!cap.config_complete) return 'config_incomplete';
  if (g.import_source) return 'imported';
  // C6.3 R1：總開關世代在店家接手之前檢查——關→開之後，連店家先前已接手的自動重試也停止；
  //   店家之後明確續送時（resumeGroup）才以當時世代重新授權。
  //   沒有世代（回退到原 C6.3 期間建立）→ 無法證明期間總開關未切換 → 視為舊工作（send_gen_unproven）。
  if (g.send_gen == null) return 'send_gen_unproven';
  if (Number(g.send_gen) !== RN().sendGenRaw(db._db, storeId)) return 'send_gen_stale';
  if (g.taken_over_by) return '';
  if (!isMergeEnabled(db, storeId)) return 'merge_disabled';
  if (Number(g.merge_gen) !== mergeGen(db, storeId)) return 'merge_gen_stale';
  if (!RA().isEnabled(db, storeId)) return 'auto_disabled';
  if (Number(g.auto_epoch) !== RA().currentEpoch(db, storeId)) return 'auto_epoch_stale';
  return '';
}
function removeMemberRaw(raw, m, reason) {
  const d = rawGet(raw, 'SELECT * FROM restock_notify_deliveries WHERE delivery_uuid=?', [m.delivery_uuid]);
  if (d && Number(d.attempt_count) === 0 && ['pending', 'held'].includes(d.status)) RN()._internal.blockRowRaw(raw, d, reason);
  rawRun(raw, "UPDATE restock_merge_members SET status='removed', exclusion_reason=?, removed_at=? WHERE id=? AND status='active'", [reason, nowStr(), m.id]);
}

// ══════════════════════════════════════════════════════════════════════
//  發送 worker（每店循序；同一程序內的重入與多個入口以資料庫原子條件 UPDATE 把關）
//  註：本系統以 sql.js 記憶體資料庫搭配檔案持久化，部署為單一服務程序；不宣稱多個服務實例同時寫同一檔案時的防重。
// ══════════════════════════════════════════════════════════════════════
const _running = new Map(); // store → { p, again }
const _timers = new Map();  // store → timeout
function pollMaxMs() { const n = Math.trunc(Number(process.env.RESTOCK_MERGE_POLL_MAX_MS)); return Number.isFinite(n) && n >= 20 ? Math.min(n, 60000) : 5000; }
function kick(db, storeId) {
  if (_running.has(storeId)) { _running.get(storeId).again = true; return _running.get(storeId).p; }
  const st = { again: false, p: null };
  st.p = (async () => {
    try { do { st.again = false; await processStore(db, storeId); } while (st.again); }
    catch (e) { console.warn('[restockMerge] process error:', e && e.message); }
    finally { _running.delete(storeId); schedule(db, storeId); }
  })();
  _running.set(storeId, st);
  return st.p;
}
function waitIdle(storeId) { const st = _running.get(storeId); return st ? st.p : Promise.resolve(); }
function schedule(db, storeId) {
  if (_timers.has(storeId)) { clearTimeout(_timers.get(storeId)); _timers.delete(storeId); }
  let next = null;
  try {
    const r = db.get(`SELECT MIN(t) AS t FROM (SELECT due_at_ms AS t FROM restock_merge_groups WHERE store_id=? AND status IN ('collecting','op_collecting') AND import_source=''
                      UNION ALL SELECT next_attempt_ms AS t FROM restock_merge_groups WHERE store_id=? AND status='retry_wait' AND import_source='' AND next_attempt_ms IS NOT NULL
                      UNION ALL SELECT 0 AS t FROM restock_merge_groups WHERE store_id=? AND status='due' AND import_source='')`, [storeId, storeId, storeId]);
    next = r && r.t != null ? Number(r.t) : null;
  } catch { next = null; }
  if (next == null) return;
  const delay = Math.max(20, Math.min(pollMaxMs(), next - Date.now() + 5));
  const t = setTimeout(() => { _timers.delete(storeId); kick(db, storeId); }, delay);
  if (t.unref) t.unref();
  _timers.set(storeId, t);
}
async function processStore(db, storeId) {
  await testGate('merge_worker', { store_id: storeId }); // 測試掛勾（正式服務不啟用）
  for (let guard = 0; guard < 500; guard++) {
    const now = Date.now();
    // 到期關閉（以伺服器 durable 截止時間判斷，不重算、不延後）
    db.runDurableTransaction(() => {
      rawRun(db._db, "UPDATE restock_merge_groups SET status='due', updated_at=? WHERE store_id=? AND status IN ('collecting','op_collecting') AND due_at_ms <= ? AND import_source=''", [nowStr(), storeId, now]);
    });
    const g = db.get(`SELECT * FROM restock_merge_groups WHERE store_id=? AND import_source='' AND (status='due' OR (status='retry_wait' AND next_attempt_ms IS NOT NULL AND next_attempt_ms <= ?))
                      ORDER BY CASE status WHEN 'due' THEN 0 ELSE 1 END, id ASC LIMIT 1`, [storeId, now]);
    if (!g) return;
    await sendGroup(db, storeId, g.group_uuid);
    const gap = RN()._internal.sendIntervalMs();
    if (gap) await new Promise((r) => setTimeout(r, gap));
  }
}

// 測試掛勾（正式服務預設不啟用；與 C6.1 相同的啟用條件）
async function testGate(name, info) {
  if (!(process.env.RESTOCK_AUTO_TEST_HOOKS === '1' && process.env.RESTOCK_AUTO_TEST_GATE_DIR && process.env.NODE_ENV !== 'production')) return;
  const fs = require('fs'); const path = require('path');
  const dir = process.env.RESTOCK_AUTO_TEST_GATE_DIR;
  if (!fs.existsSync(path.join(dir, 'hold_' + name))) return;
  fs.writeFileSync(path.join(dir, 'reached_' + name), JSON.stringify(info || {}));
  while (!fs.existsSync(path.join(dir, 'release_' + name))) await new Promise((r) => setTimeout(r, 20));
}

// 一次送出（首次或重試）。回傳 { sent, status, reason }
async function sendGroup(db, storeId, groupUuid, opts = {}) {
  let claim = null; // { message, retry_key, line_user_id }
  let outcome = null;
  db.runDurableTransaction(() => {
    const raw = db._db;
    const g = rawGet(raw, 'SELECT * FROM restock_merge_groups WHERE group_uuid=? AND store_id=?', [groupUuid, storeId]);
    if (!g) { outcome = { status: 'missing' }; return; }
    const first = Number(g.attempt_count) === 0;
    const okState = first ? g.status === 'due' : (g.status === 'retry_wait' && (opts.manual || (g.next_attempt_ms != null && Number(g.next_attempt_ms) <= Date.now())));
    if (!okState) { outcome = { status: g.status, skipped: true }; return; }
    const stale = groupStaleReason(db, storeId, g);
    if (first) {
      if (stale) { cancelUnattemptedRaw(raw, g.group_uuid, stale); outcome = { status: 'cancelled', reason: stale }; return; }
      // 長時間停機後才處理（截止後超過 12 小時）：與自動事件相同的時效，不再發送
      if (Date.now() - Number(g.due_at_ms) > EVENT_MAX_AGE_MS) { cancelUnattemptedRaw(raw, g.group_uuid, 'group_stale'); outcome = { status: 'cancelled', reason: 'group_stale' }; return; }
      // 重新核對每一位成員；失效者剔除（記錄原因、釋放未送出名額）
      const mem = rawAll(raw, "SELECT * FROM restock_merge_members WHERE group_uuid=? AND status='active' ORDER BY id", [g.group_uuid]);
      const keep = [];
      for (const m of mem) { const why = memberReason(db, storeId, g, m); if (why) removeMemberRaw(raw, m, why); else keep.push(m); }
      if (!keep.length) {
        rawRun(raw, "UPDATE restock_merge_groups SET status='empty', reason='no_eligible_member', completed_at=?, updated_at=? WHERE id=? AND status='due'", [nowStr(), nowStr(), g.id]);
        outcome = { status: 'empty' }; return;
      }
      // 凍結：依商品既有排序列出（不以名稱當識別）
      const order = new Map(rawAll(raw, `SELECT id, sort_order FROM products WHERE store_id=? AND id IN (${keep.map(() => '?').join(',')})`, [storeId, ...keep.map((m) => Number(m.product_id))]).map((p) => [Number(p.id), Number(p.sort_order) || 0]));
      keep.sort((a, b) => (order.get(Number(a.product_id)) - order.get(Number(b.product_id))) || (a.id - b.id));
      const link = buildMergeLink(db, storeId, g.public_id, g.fulfillment_mode, g.supply_date);
      if (!link) { cancelUnattemptedRaw(raw, g.group_uuid, 'config_incomplete'); outcome = { status: 'cancelled', reason: 'config_incomplete' }; return; }
      const items = keep.map((m) => ({ name: m.product_name, notice_kind: m.notice_kind }));
      const text = buildMessage({ storeName: RN()._internal.storeDisplayName(db, storeId), items, mode: g.fulfillment_mode, date: g.supply_date, link });
      const hash = sha256(text), rk = crypto.randomUUID(), ts = nowStr();
      const frozen = keep.map((m) => ({ member_uuid: m.member_uuid, product_id: Number(m.product_id), product_uuid: m.product_uuid, name: m.product_name, request_uuid: m.request_uuid, batch_uuid: m.batch_uuid, delivery_uuid: m.delivery_uuid, notice_kind: m.notice_kind }));
      const n = rawRun(raw, `UPDATE restock_merge_groups SET status='sending', message_text=?, link_url=?, message_hash=?, frozen_members_json=?, frozen_at=?, retry_key=?,
                               attempt_count=1, first_attempt_at=?, last_attempt_at=?, next_attempt_ms=NULL, updated_at=? WHERE id=? AND status='due' AND attempt_count=0`,
      [text, link, hash, JSON.stringify(frozen), ts, rk, ts, ts, ts, g.id]);
      if (n !== 1) { outcome = { status: 'race' }; return; }
      for (const m of keep) {
        rawRun(raw, `UPDATE restock_notify_deliveries SET status='sending', attempt_count=attempt_count+1, first_attempt_at=COALESCE(first_attempt_at, ?), last_attempt_at=?,
                       next_attempt_at=NULL, updated_at=? WHERE delivery_uuid=? AND status='pending'`, [ts, ts, ts, m.delivery_uuid]);
        rawRun(raw, `UPDATE restock_notify_batches SET message_text=?, link_url=?, message_hash=?, updated_at=? WHERE batch_uuid=? AND status='merged'`, [text, link, hash, ts, m.batch_uuid]);
      }
      claim = { message: text, retry_key: rk, line_user_id: g.line_user_id, group_id: g.id, attempt: 1 };
      return;
    }
    // ── 重試（同一凍結內容、同一 retry key）──
    const frozen = JSON.parse(g.frozen_members_json || '[]');
    const firstMs = parseUtc(g.first_attempt_at);
    if (Number.isFinite(firstMs) && Date.now() - firstMs > RN().RETRY_WINDOW_MS) { markAttemptedRaw(raw, g, 'unknown', { error_code: 'retry_window_expired' }); outcome = { status: 'unknown', reason: 'retry_window_expired' }; return; }
    if (Number(g.attempt_count) >= Number(g.max_attempts)) { markAttemptedRaw(raw, g, 'unknown', {}); outcome = { status: 'unknown', reason: 'attempts_exhausted' }; return; }
    let why = stale;
    if (!why) {
      for (const f of frozen) {
        const m = rawGet(raw, 'SELECT * FROM restock_merge_members WHERE member_uuid=?', [f.member_uuid]);
        const r = m ? memberReason(db, storeId, g, m) : 'member_missing';
        if (r) { why = 'member_changed:' + r; break; }
      }
    }
    if (why) {
      // 首次送出後資格改變：原內容不能安全重試 → 保留證據與 key、暫停並說明（不重新組成另一則訊息）
      rawRun(raw, "UPDATE restock_merge_groups SET status='paused', pause_reason=?, next_attempt_ms=NULL, updated_at=? WHERE id=?", [why, nowStr(), g.id]);
      for (const f of frozen) rawRun(raw, `UPDATE restock_notify_deliveries SET status='held', next_attempt_at=NULL, updated_at=datetime('now') WHERE delivery_uuid=? AND status IN ('retry_wait','pending')`, [f.delivery_uuid]);
      outcome = { status: 'paused', reason: why }; return;
    }
    if (sha256(g.message_text) !== g.message_hash || !g.retry_key) { rawRun(raw, "UPDATE restock_merge_groups SET status='paused', pause_reason='message_snapshot_invalid', updated_at=? WHERE id=?", [nowStr(), g.id]); outcome = { status: 'paused', reason: 'message_snapshot_invalid' }; return; }
    const ts = nowStr();
    const n = rawRun(raw, `UPDATE restock_merge_groups SET status='sending', attempt_count=attempt_count+1, last_attempt_at=?, next_attempt_ms=NULL, updated_at=? WHERE id=? AND status='retry_wait'`, [ts, ts, g.id]);
    if (n !== 1) { outcome = { status: 'race' }; return; }
    for (const f of frozen) rawRun(raw, `UPDATE restock_notify_deliveries SET status='sending', attempt_count=attempt_count+1, last_attempt_at=?, next_attempt_at=NULL, updated_at=? WHERE delivery_uuid=? AND status IN ('retry_wait','held','unknown')`, [ts, ts, f.delivery_uuid]);
    claim = { message: g.message_text, retry_key: g.retry_key, line_user_id: g.line_user_id, group_id: g.id, attempt: Number(g.attempt_count) + 1 };
  });
  if (!claim) return { sent: false, ...(outcome || {}) };
  await testGate('merge_after_claim', { group_uuid: groupUuid, attempt: claim.attempt });
  const token = RN()._internal.setting(db, storeId, 'line_channel_token', '');
  const res = await linePushModule.sendLinePush({
    channelAccessToken: token, lineUserId: claim.line_user_id, messages: [{ type: 'text', text: claim.message }],
    retryKey: claim.retry_key, timeoutMs: RN()._internal.lineTimeoutMs(), detailed: true,
  });
  const st = applyGroupResult(db, storeId, groupUuid, res);
  return { sent: true, status: st };
}
// 單筆結果寫回（與 restockNotify.applyResult 相同分類）；群組與全部凍結成員的對應列在同一交易內一致更新
function applyGroupResult(db, storeId, groupUuid, res) {
  const cls = (res && res.result_class) || 'unknown_retryable';
  const http = Number(res && res.status) || null;
  const reqId = (res && res.request_id) || '';
  const accId = (res && res.accepted_request_id) || '';
  const code = String((res && res.error_code) || '').slice(0, 40);
  let out = '';
  db.runDurableTransaction(() => {
    const raw = db._db;
    const g = rawGet(raw, "SELECT * FROM restock_merge_groups WHERE group_uuid=? AND store_id=? AND status='sending'", [groupUuid, storeId]);
    if (!g) { out = 'not_sending'; return; }
    const I = RN()._internal;
    const attempts = Number(g.attempt_count) || 1;
    const withinWindow = !g.first_attempt_at || (Date.now() - parseUtc(g.first_attempt_at)) <= RN().RETRY_WINDOW_MS;
    let st, extra = { http, code, reqId, accId: '' };
    if (cls === 'accepted' || cls === 'accepted_conflict') { st = 'accepted'; extra.code = cls === 'accepted_conflict' ? 'retry_key_already_accepted' : ''; extra.accId = accId || (cls === 'accepted' ? reqId : ''); }
    else if (cls === 'unknown_retryable' || cls === 'rate_limited') {
      if (attempts < (Number(g.max_attempts) || I.maxAttempts()) && withinWindow) { st = 'retry_wait'; extra.next = Date.now() + I.backoffMs(attempts); }
      else st = cls === 'rate_limited' ? 'held' : 'unknown';
    } else if (cls === 'quota' || cls === 'auth' || cls === 'not_configured') { st = 'held'; extra.code = code || cls; extra.pause = cls === 'quota' ? 'monthly_limit' : (cls === 'auth' ? 'auth_error' : 'not_configured'); }
    else if (cls === 'unknown_final') st = 'unknown';
    else { st = 'failed'; extra.code = code || cls; }
    markAttemptedRaw(raw, g, st, extra);
    out = st;
  });
  return out;
}
// 群組與凍結成員對應列一致寫入（status：accepted／retry_wait／held／unknown／failed）
function markAttemptedRaw(raw, g, st, x) {
  const ts = nowStr();
  const fin = ['accepted', 'failed'].includes(st);
  rawRun(raw, `UPDATE restock_merge_groups SET status=?, accepted_at=CASE WHEN ?='accepted' THEN COALESCE(accepted_at, ?) ELSE accepted_at END,
                 last_http_status=COALESCE(?, last_http_status), error_code=?, line_request_id=CASE WHEN ?<>'' THEN ? ELSE line_request_id END,
                 accepted_request_id=CASE WHEN ?<>'' THEN ? ELSE accepted_request_id END, next_attempt_ms=?, pause_reason=CASE WHEN ?<>'' THEN ? ELSE pause_reason END,
                 completed_at=CASE WHEN ? THEN COALESCE(completed_at, ?) ELSE completed_at END, updated_at=? WHERE id=?`,
  [st, st, ts, x.http == null ? null : x.http, x.code != null ? String(x.code) : String(g.error_code || ''), x.reqId || '', x.reqId || '', x.accId || '', x.accId || '',
    x.next == null ? null : x.next, x.pause || '', x.pause || '', fin ? 1 : 0, ts, ts, g.id]);
  const frozen = JSON.parse(g.frozen_members_json || '[]');
  for (const f of frozen) {
    rawRun(raw, `UPDATE restock_notify_deliveries SET status=?, accepted_at=CASE WHEN ?='accepted' THEN COALESCE(accepted_at, datetime('now')) ELSE accepted_at END,
                   last_http_status=COALESCE(?, last_http_status), error_code=?, line_request_id=CASE WHEN ?<>'' THEN ? ELSE line_request_id END,
                   accepted_request_id=CASE WHEN ?<>'' THEN ? ELSE accepted_request_id END, next_attempt_at=?, updated_at=datetime('now')
                 WHERE delivery_uuid=? AND status IN ('sending','retry_wait','held','unknown')`,
    [st, st, x.http == null ? null : x.http, x.code != null ? String(x.code) : '', x.reqId || '', x.reqId || '', x.accId || '', x.accId || '', x.next == null ? null : utcStr(x.next), f.delivery_uuid]);
    if (st === 'accepted') rawRun(raw, "UPDATE product_demand_requests SET notified_at=COALESCE(notified_at, datetime('now')) WHERE store_id=? AND request_uuid=?", [g.store_id, f.request_uuid]);
  }
}

// ══════════════════════════════════════════════════════════════════════
//  啟動恢復與定期檢查
// ══════════════════════════════════════════════════════════════════════
// 開機（資料庫初始化時、restockNotify.recoverInterruptedOnBoot 之後）：上次「已領取送出」但未寫回結果者 → 結果不明（保留 key、名額）
function recoverInterruptedOnBoot(raw) {
  const groups = rawAll(raw, "SELECT * FROM restock_merge_groups WHERE status='sending'");
  for (const g of groups) markAttemptedRaw(raw, g, 'unknown', { code: 'interrupted' });
  // 舊版程式（回退期間）重啟時已把對應列 sending→unknown；群組在此同步為 unknown（不視為未送出、不換 key）
  rawRun(raw, "UPDATE restock_auto_events SET status='merge_queued' WHERE status='merge_processing' AND import_source=''");
  // C6.3 延伸：本批次合併事件入組中斷 → 回到 op_merge_queued（仍只入組到本次操作專屬群組）
  rawRun(raw, "UPDATE restock_auto_events SET status='op_merge_queued' WHERE status='op_merge_processing' AND import_source=''");
  return { interrupted: groups.length };
}
function bootRecover(db) {
  const stores = db.all(`SELECT DISTINCT store_id FROM restock_merge_groups WHERE import_source='' AND status IN ('collecting','op_collecting','due','retry_wait')
                         UNION SELECT DISTINCT store_id FROM restock_auto_events WHERE status IN ('merge_queued','op_merge_queued')`);
  for (const s of stores) kick(db, s.store_id);
  return { stores: stores.map((s) => s.store_id) };
}
function sweep(db) {
  const stores = db.all(`SELECT DISTINCT store_id FROM restock_merge_groups WHERE import_source='' AND (status='due' OR (status IN ('collecting','op_collecting') AND due_at_ms <= ?) OR (status='retry_wait' AND next_attempt_ms <= ?))`, [Date.now(), Date.now()]);
  for (const s of stores) kick(db, s.store_id);
  return stores.length;
}

// ══════════════════════════════════════════════════════════════════════
//  店家明確續送／取消（server-side 店別隔離；員工 JWT）
// ══════════════════════════════════════════════════════════════════════
function getGroupRow(db, storeId, groupUuid) {
  const g = db.get('SELECT * FROM restock_merge_groups WHERE group_uuid=? AND store_id=?', [String(groupUuid || ''), storeId]);
  if (!g) throw new (RN().RestockError)('GROUP_NOT_FOUND', '找不到此合併通知', 404);
  return g;
}
// 續送：只沿用原凍結內容與原 retry key；所有凍結成員必須仍符合資格（不能剔除或加入，否則內容已不正確 → 拒絕）
async function resumeGroup(db, storeId, groupUuid, actor) {
  const g0 = getGroupRow(db, storeId, groupUuid);
  if (g0.import_source) throw new (RN().RestockError)('GROUP_IMPORTED', '匯入的合併通知只保留歷史，不能在本環境續送', 409);
  if (Number(g0.attempt_count) === 0) throw new (RN().RestockError)('GROUP_NOT_RESUMABLE', '尚未送出的合併通知由系統依時處理，不需續送', 409);
  if (!['unknown', 'held', 'paused'].includes(g0.status)) throw new (RN().RestockError)('GROUP_NOT_RESUMABLE', '此合併通知目前不可續送', 409);
  const cap = RN().getCapability(db, storeId);
  if (!cap.notify_available) throw new (RN().RestockError)('NOTIFY_UNAVAILABLE', '補貨通知未啟用或必要設定不完整', 409);
  let err = null;
  db.runDurableTransaction(() => {
    const raw = db._db;
    const g = rawGet(raw, 'SELECT * FROM restock_merge_groups WHERE id=?', [g0.id]);
    const firstMs = parseUtc(g.first_attempt_at);
    if (Number.isFinite(firstMs) && Date.now() - firstMs > RN().RETRY_WINDOW_MS) { err = ['RETRY_WINDOW_EXPIRED', '已超過 LINE retry key 有效期限，不能以同一把 key 續送（不換新 key 補送）']; return; }
    if (Number(g.attempt_count) >= Number(g.max_attempts)) { err = ['ATTEMPTS_EXHAUSTED', '已達嘗試上限']; return; }
    if (sha256(g.message_text) !== g.message_hash) { err = ['SNAPSHOT_INVALID', '訊息快照不一致，已停止']; return; }
    const frozen = JSON.parse(g.frozen_members_json || '[]');
    const gx = { ...g, taken_over_by: String(actor || 'staff') };
    for (const f of frozen) {
      const m = rawGet(raw, 'SELECT * FROM restock_merge_members WHERE member_uuid=?', [f.member_uuid]);
      const why = m ? memberReason(db, storeId, gx, m) : 'member_missing';
      if (why) { err = ['CONTENT_NOT_SAFE', '通知內容中的商品或登記已改變（' + why + '），原訊息不能安全續送；已保留原紀錄與 key']; return; }
    }
    // C6.3 R1：店家明確續送＝以目前的總開關世代重新授權（只沿用原凍結內容與原 retry key）
    rawRun(raw, "UPDATE restock_merge_groups SET status='retry_wait', pause_reason='', next_attempt_ms=?, taken_over_by=?, send_gen=?, updated_at=? WHERE id=? AND status IN ('unknown','held','paused')",
      [Date.now(), String(actor || 'staff').slice(0, 80), RN().sendGenRaw(raw, storeId), nowStr(), g.id]);
    for (const f of frozen) rawRun(raw, "UPDATE restock_notify_deliveries SET status='retry_wait', next_attempt_at=NULL, updated_at=datetime('now') WHERE delivery_uuid=? AND status IN ('held','unknown')", [f.delivery_uuid]);
  });
  if (err) throw new (RN().RestockError)(err[0], err[1], 409);
  const r = await sendGroup(db, storeId, g0.group_uuid, { manual: true });
  schedule(db, storeId);
  return { group_uuid: g0.group_uuid, ...r, detail: groupDetail(db, storeId, g0.group_uuid) };
}
function cancelGroup(db, storeId, groupUuid, actor) {
  const g0 = getGroupRow(db, storeId, groupUuid);
  if (g0.status === 'sending') throw new (RN().RestockError)('GROUP_RUNNING', '正在送出中，請稍後再試', 409);
  let ok = false;
  db.runDurableTransaction(() => {
    const raw = db._db;
    const g = rawGet(raw, 'SELECT * FROM restock_merge_groups WHERE id=?', [g0.id]);
    if (['collecting', 'op_collecting', 'due'].includes(g.status) && Number(g.attempt_count) === 0) { ok = cancelUnattemptedRaw(raw, g.group_uuid, 'staff_cancelled'); return; }
    if (['retry_wait', 'unknown', 'held', 'paused'].includes(g.status)) {
      // 曾交給 LINE：保留名額與證據（可能已受理）；不換 key、不改走單品
      const frozen = JSON.parse(g.frozen_members_json || '[]');
      for (const f of frozen) rawRun(raw, `UPDATE restock_notify_deliveries SET status='unknown', error_code=CASE WHEN error_code='' THEN 'cancelled_after_attempt' ELSE error_code END,
                                            next_attempt_at=NULL, updated_at=datetime('now') WHERE delivery_uuid=? AND status IN ('retry_wait','held','unknown')`, [f.delivery_uuid]);
      rawRun(raw, "UPDATE restock_merge_groups SET status='cancelled', reason='staff_cancelled_after_attempt', next_attempt_ms=NULL, completed_at=?, updated_at=? WHERE id=?", [nowStr(), nowStr(), g.id]);
      ok = true;
    }
  });
  void actor;
  if (!ok) throw new (RN().RestockError)('GROUP_NOT_CANCELLABLE', '此合併通知目前不可取消', 409);
  return groupDetail(db, storeId, g0.group_uuid);
}

// ══════════════════════════════════════════════════════════════════════
//  後台查詢（會員遮罩；口徑：實際訊息數／API 嘗試數／收件人數／商品對應數 分開）
// ══════════════════════════════════════════════════════════════════════
function maskUid(uid) { const s = String(uid || ''); if (s.length <= 8) return s ? s.slice(0, 2) + '…' : ''; return s.slice(0, 5) + '…' + s.slice(-4); }
function groupOut(db, g) {
  const mem = db.all('SELECT m.*, d.status AS delivery_status, d.exclusion_reason AS delivery_reason FROM restock_merge_members m LEFT JOIN restock_notify_deliveries d ON d.delivery_uuid=m.delivery_uuid WHERE m.group_uuid=? ORDER BY m.id', [g.group_uuid]);
  return {
    kind: 'merged', group_uuid: g.group_uuid, member: maskUid(g.line_user_id), batch_op_uuid: g.batch_op_uuid || null, supply_date: g.supply_date, fulfillment_mode: g.fulfillment_mode,
    status: g.status, reason: g.reason || '', pause_reason: g.pause_reason || '',
    // 時間一律以資料庫既有的 UTC 'YYYY-MM-DD HH:MM:SS' 格式回傳（後台 fmtDemandTime 轉台北時間）；另附毫秒值供精確比對
    window: { start: utcStr(Number(g.window_start_ms)), due: utcStr(Number(g.due_at_ms)), start_ms: Number(g.window_start_ms), due_ms: Number(g.due_at_ms), seconds: WINDOW_MS / 1000 },
    attempt_count: Number(g.attempt_count) || 0, max_attempts: Number(g.max_attempts) || 0, first_attempt_at: g.first_attempt_at, last_attempt_at: g.last_attempt_at,
    next_attempt_at: g.next_attempt_ms != null ? utcStr(Number(g.next_attempt_ms)) : null, accepted_at: g.accepted_at,
    last_http_status: g.last_http_status, error_code: g.error_code || '', line_request_id: g.line_request_id || '', accepted_request_id: g.accepted_request_id || '',
    taken_over_by: g.taken_over_by || '', import_source: g.import_source || '', created_at: g.created_at, completed_at: g.completed_at,
    retry_window_expired: !!(g.first_attempt_at && Date.now() - parseUtc(g.first_attempt_at) > RN().RETRY_WINDOW_MS),
    products: mem.map((m) => ({ product_id: m.product_id, name: m.product_name, status: m.status, exclusion_reason: m.exclusion_reason || '', delivery_status: m.delivery_status || '', notice_kind: m.notice_kind })),
    counts: { messages: Number(g.attempt_count) > 0 ? 1 : 0, api_attempts: Number(g.attempt_count) || 0, recipients: Number(g.attempt_count) > 0 ? 1 : 0, product_mappings: mem.filter((m) => m.status === 'active').length },
  };
}
function listGroups(db, storeId, q = {}) {
  const lim = Math.max(1, Math.min(200, Math.trunc(Number(q.limit) || 50)));
  const params = [storeId]; let extra = '';
  if (q.status && /^[a-z_]{2,20}$/.test(String(q.status))) { extra += ' AND status=?'; params.push(String(q.status)); }
  const rows = db.all(`SELECT * FROM restock_merge_groups WHERE store_id=?${extra} ORDER BY id DESC LIMIT ?`, [...params, lim]);
  const tot = db.get(`SELECT COUNT(*) AS groups, COALESCE(SUM(CASE WHEN attempt_count>0 THEN 1 ELSE 0 END),0) AS messages, COALESCE(SUM(attempt_count),0) AS api_attempts,
                        COUNT(DISTINCT CASE WHEN attempt_count>0 THEN line_user_id END) AS recipients,
                        COALESCE(SUM(CASE WHEN status='accepted' THEN 1 ELSE 0 END),0) AS accepted_messages
                      FROM restock_merge_groups WHERE store_id=? AND import_source=''`, [storeId]) || {};
  const map = db.get(`SELECT COUNT(*) AS c FROM restock_merge_members m JOIN restock_merge_groups g ON g.group_uuid=m.group_uuid
                      WHERE g.store_id=? AND g.import_source='' AND g.attempt_count>0 AND m.status='active'`, [storeId]) || {};
  return {
    totals: { groups: Number(tot.groups) || 0, messages: Number(tot.messages) || 0, api_attempts: Number(tot.api_attempts) || 0, recipients: Number(tot.recipients) || 0,
      accepted_messages: Number(tot.accepted_messages) || 0, product_mappings: Number(map.c) || 0,
      note: '一則合併訊息含多項商品時：實際訊息數＝1、商品對應數＝商品項數；商品對應數不可當成訊息數加總' },
    groups: rows.map((g) => groupOut(db, g)),
  };
}
function groupDetail(db, storeId, groupUuid) {
  const g = getGroupRow(db, storeId, groupUuid);
  return { ...groupOut(db, g), message_text: g.message_text, link_url: g.link_url, message_hash: g.message_hash };
}

// ══════════════════════════════════════════════════════════════════════
//  顧客端（公開識別不是會員授權）
// ══════════════════════════════════════════════════════════════════════
function groupByPublic(db, storeId, ref) {
  const s = String(ref || '').trim();
  if (!UUID_RE.test(s)) return null;
  const g = db.get('SELECT * FROM restock_merge_groups WHERE store_id=? AND public_id=?', [storeId, s]);
  if (!g || Number(g.attempt_count) === 0 || g.import_source) return null; // 只有已送出的通知才有連結；匯入資料不在本環境開啟
  return g;
}
function productVisible(p) {
  return !!p && Number(p.enabled) === 1 && Number(p.show_on_line ?? 1) === 1 && (Number(p.line_takeout_enabled ?? 1) !== 0 || Number(p.line_delivery_enabled ?? 1) !== 0);
}
// 回傳：找不到 → found:false；未登入 → 只有日期／方式（不揭露商品）；非收件人 → recipient:false（不揭露商品）；
//   收件人 → 依「現在」資料：仍公開且本人仍有有效登記的通知商品 ID（不套用原收件人的份數；份數由前端讀本人清單）
function resolveForMember(db, storeId, ref, uid) {
  const g = groupByPublic(db, storeId, ref);
  if (!g) return { found: false };
  const base = { found: true, mode: g.fulfillment_mode, date: g.supply_date };
  if (!uid) return { ...base, identified: false };
  if (uid !== g.line_user_id) return { ...base, identified: true, recipient: false, products: [] };
  const frozen = JSON.parse(g.frozen_members_json || '[]');
  const out = [];
  let notified = 0;
  for (const f of frozen) {
    notified++;
    const p = db.get('SELECT * FROM products WHERE id=? AND store_id=?', [Number(f.product_id), storeId]);
    if (!productVisible(p) || String(p.product_uuid || '') !== String(f.product_uuid || '')) continue;
    const r = db.get(`SELECT * FROM product_demand_requests WHERE store_id=? AND product_id=? AND line_user_id=? ORDER BY cycle_no DESC, id DESC LIMIT 1`, [storeId, Number(f.product_id), uid]);
    if (!r || r.status !== 'active' || !(parseUtc(r.expires_at) > Date.now())) continue;
    out.push(Number(f.product_id));
  }
  return { ...base, identified: true, recipient: true, notified_count: notified, products: out, all_invalid: notified > 0 && out.length === 0 };
}
// 群組開啟（一次開啟只記一次）；收件人且 LINE 已受理時，另為每個商品對應寫入既有點擊表（同一 open_key），供既有訂單歸因沿用。
function recordOpen(db, storeId, body, uid) {
  const g = groupByPublic(db, storeId, body.ref);
  if (!g) return { tracked: false };
  const openKey = String(body.open_key || '');
  if (!KEY_RE.test(openKey)) return { tracked: false };
  const now = nowStr();
  const isRecipient = !!uid && uid === g.line_user_id && g.status === 'accepted';
  let ex = db.get('SELECT * FROM restock_merge_opens WHERE store_id=? AND group_uuid=? AND open_key=?', [storeId, g.group_uuid, openKey]);
  const frozen = JSON.parse(g.frozen_members_json || '[]');
  const writeClicks = (raw, who, at) => {
    if (!who || who !== g.line_user_id) return;
    for (const f of frozen) {
      const exists = rawGet(raw, 'SELECT id, line_user_id FROM restock_notify_clicks WHERE store_id=? AND batch_uuid=? AND open_key=?', [storeId, f.batch_uuid, openKey]);
      const rec = require('./restockTracking').recipientOf(db, storeId, f.batch_uuid, who, at);
      if (exists) { if (!exists.line_user_id) raw.run('UPDATE restock_notify_clicks SET line_user_id=?, recipient=?, identified_at=? WHERE id=? AND (line_user_id IS NULL OR line_user_id=\'\')', [who, rec, now, exists.id]); continue; }
      raw.run(`INSERT OR IGNORE INTO restock_notify_clicks (click_uuid, store_id, batch_uuid, product_id, open_key, line_user_id, recipient, visitor_id, session_id, created_at, identified_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?)`, [crypto.randomUUID(), storeId, f.batch_uuid, Number(f.product_id), openKey, who, rec, String(body.visitor_id || '').slice(0, 200), String(body.session_id || '').slice(0, 200), at, now]);
    }
  };
  if (ex) {
    if (uid && !ex.line_user_id) {
      db.runDurableTransaction(() => {
        const raw = db._db;
        raw.run("UPDATE restock_merge_opens SET line_user_id=?, recipient=?, identified_at=? WHERE id=? AND line_user_id=''", [uid, uid === g.line_user_id ? 1 : 0, now, ex.id]);
        writeClicks(raw, uid, ex.created_at);
      });
    }
    return { tracked: true, duplicate: true, map: isRecipient ? trackingMap(db, storeId, frozen) : null };
  }
  const sid = String(body.session_id || '').slice(0, 200);
  if (sid) { const n = db.get('SELECT COUNT(*) AS c FROM restock_merge_opens WHERE store_id=? AND group_uuid=? AND session_id=?', [storeId, g.group_uuid, sid]); if (n && Number(n.c) >= 20) return { tracked: false, limited: true }; }
  db.runDurableTransaction(() => {
    const raw = db._db;
    raw.run(`INSERT OR IGNORE INTO restock_merge_opens (open_uuid, store_id, group_uuid, open_key, line_user_id, recipient, visitor_id, session_id, created_at, identified_at)
             VALUES (?,?,?,?,?,?,?,?,?,?)`, [crypto.randomUUID(), storeId, g.group_uuid, openKey, uid || '', uid ? (uid === g.line_user_id ? 1 : 0) : null, String(body.visitor_id || '').slice(0, 200), sid, now, uid ? now : null]);
    writeClicks(raw, uid, now);
  });
  return { tracked: true, map: isRecipient ? trackingMap(db, storeId, frozen) : null };
}
function trackingMap(db, storeId, frozen) {
  const out = {};
  for (const f of frozen) { const b = db.get("SELECT tracking_id FROM restock_notify_batches WHERE store_id=? AND batch_uuid=? AND source='merged'", [storeId, f.batch_uuid]); if (b && b.tracking_id) out[String(f.product_id)] = b.tracking_id; }
  return out;
}
// 成效（合併）：訊息口徑與商品對應口徑分開；同一次群組開啟只算一次
function summary(db, storeId) {
  const g = db.get(`SELECT COUNT(*) AS messages, COUNT(DISTINCT line_user_id) AS recipients, COALESCE(SUM(attempt_count),0) AS api_attempts,
                      COALESCE(SUM(CASE WHEN status='accepted' THEN 1 ELSE 0 END),0) AS accepted_messages
                    FROM restock_merge_groups WHERE store_id=? AND attempt_count>0 AND import_source=''`, [storeId]) || {};
  const mp = db.get(`SELECT COUNT(*) AS mappings FROM restock_merge_members m JOIN restock_merge_groups g ON g.group_uuid=m.group_uuid
                     WHERE g.store_id=? AND g.attempt_count>0 AND g.import_source='' AND m.status='active'`, [storeId]) || {};
  const op = db.get(`SELECT COUNT(*) AS opens, COUNT(DISTINCT CASE WHEN o.recipient=1 THEN o.group_uuid END) AS opened_messages
                     FROM restock_merge_opens o JOIN restock_merge_groups g ON g.group_uuid=o.group_uuid WHERE o.store_id=? AND g.import_source='' AND o.import_source=''`, [storeId]) || {};
  const at = db.get(`SELECT COUNT(DISTINCT a.order_uuid) AS orders, COUNT(*) AS product_lines FROM restock_notify_order_attributions a
                     JOIN restock_notify_batches b ON b.store_id=a.store_id AND b.batch_uuid=a.batch_uuid AND b.source='merged'
                     JOIN orders o ON o.uuid=a.order_uuid AND o.store_id=a.store_id
                     WHERE a.store_id=? AND a.import_source='' AND o.status IS NOT NULL AND o.status<>'void' AND COALESCE(o.order_status,'')<>'cancelled'`, [storeId]) || {};
  return {
    messages: Number(g.messages) || 0, accepted_messages: Number(g.accepted_messages) || 0, api_attempts: Number(g.api_attempts) || 0, recipients: Number(g.recipients) || 0,
    product_mappings: Number(mp.mappings) || 0, group_opens: Number(op.opens) || 0, opened_messages_by_recipient: Number(op.opened_messages) || 0,
    attributed_orders: Number(at.orders) || 0, attributed_product_lines: Number(at.product_lines) || 0,
    note: '合併通知：訊息數、API 嘗試數、收件人數與商品對應數分開計算；一則含兩項商品的訊息只算 1 則；商品對應與商品層級歸因是「對應口徑」，不可加總成訊息數；不含匯入歷史',
  };
}

// ══════════════════════════════════════════════════════════════════════
//  回退前的安全處理（可審查、冪等、不刪歷史、不釋放可能已送出的名額）
//  - 尚未首次嘗試（collecting／due）：作廢並釋放名額（從未交給 LINE），原因 rollback_prepare
//  - 重試等待中（曾交給 LINE、尚未受理）：群組與對應列改為結果待確認（unknown／rollback_prepare），保留名額與 key
//  - 尚未入組的合併事件：取消（不改走逐商品）
//  - 已受理／失敗／結果不明／暫停／已取消：原樣保留
// ══════════════════════════════════════════════════════════════════════
function prepareRollback(db, storeId, opts = {}) {
  const dry = !!opts.dryRun;
  const plan = { unattempted_groups: 0, retry_wait_groups: 0, merge_events: 0, stores: [] };
  const work = () => {
    const raw = db._db;
    const scope = storeId ? ' AND store_id=?' : '';
    const sp = storeId ? [storeId] : [];
    const un = rawAll(raw, `SELECT group_uuid, store_id FROM restock_merge_groups WHERE status IN ('collecting','op_collecting','due') AND attempt_count=0 AND import_source=''${scope}`, sp);
    const rw = rawAll(raw, `SELECT * FROM restock_merge_groups WHERE status='retry_wait' AND import_source=''${scope}`, sp);
    const ev = rawGet(raw, `SELECT COUNT(*) AS c FROM restock_auto_events WHERE status IN ('merge_queued','merge_processing','op_merge_queued','op_merge_processing','op_queued','op_processing')${scope}`, sp);
    plan.unattempted_groups = un.length; plan.retry_wait_groups = rw.length; plan.merge_events = Number(ev && ev.c) || 0;
    plan.stores = [...new Set([...un, ...rw].map((g) => g.store_id))];
    if (dry) return;
    for (const g of un) cancelUnattemptedRaw(raw, g.group_uuid, 'rollback_prepare');
    for (const g of rw) markAttemptedRaw(raw, g, 'unknown', { code: 'rollback_prepare' });
    rawRun(raw, `UPDATE restock_auto_events SET status='cancelled', reason='rollback_prepare', completed_at=datetime('now') WHERE status IN ('merge_queued','merge_processing','op_merge_queued','op_merge_processing','op_queued','op_processing')${scope}`, sp);
  };
  if (dry) work(); else db.runDurableTransaction(work);
  return { dry_run: dry, ...plan };
}

module.exports = {
  KEY_MERGE, KEY_MERGE_GEN, WINDOW_MS, MAX_LIST_ITEMS, LINE_TEXT_LIMIT, MESSAGE_SOFT_LIMIT,
  migrate, isMergeEnabled, mergeGen, mergeEnabledRaw, mergeGenRaw, getConfig, setEnabled, invalidatePendingRaw, onSendSwitchChangedRaw,
  ingestEvent, eventStaleReason, buildMessage, buildMergeLink, memberReason, groupStaleReason,
  kick, waitIdle, schedule, processStore, sendGroup, applyGroupResult, recoverInterruptedOnBoot, bootRecover, sweep,
  resumeGroup, cancelGroup, listGroups, groupDetail, resolveForMember, recordOpen, summary, prepareRollback,
  _cancelUnattemptedRaw: cancelUnattemptedRaw, // C6.3 延伸：回退到 R1 前處理工具使用
};
