#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-3-r1-send-master-switch-invalidation.js
// R54.4／MBV2-HF1-C6.3 R1「補貨通知發送」總開關失效保護 —— 驗收（同一份定稿腳本先跑原 C6.3，再跑修正版 R1）
//
// 對應獨立審核第 2 節：合併通知工作在三個階段遇到總開關「關→開」快速往返，舊工作不得復活：
//   A ：收集中群組（尚未首次嘗試）
//   A2：已領取、正在入組的事件（merge_processing；以程序中斷後重啟恢復排隊的路徑實測）
//   A3：曾交給 LINE、等待重試的群組（含送出中、回應尚未返回時切換）
// 以及 MBV2「完整取代」匯入改變總開關值（另一個合法寫入入口）。
//
// 分類：N＝本輪補修項目（原 C6.3 失敗代表「缺口仍在」）；G＝對照與既有保護（兩版都必須通過）。
// 測試層級：
//   [API] 正式路由＋檔案型暫存 SQLite（node server.js 子程序）；[DB] 直接讀暫存資料庫檔；[TX] 模擬 LINE 的實際 HTTP 呼叫紀錄
//   [RS]  以同一資料庫檔重新啟動受測服務；[FN] 受測程式的正式模組（只用於製造「已領取事件後程序中斷」這一個時點）
// 替身只在外部 I/O、時鐘與故障注入點：
//   - 模擬 LINE（c4-line-mock：有狀態，retry key 已受理再送回 409）＋ c61-line-gate（指定 UID 送達後暫停回應）
//   - 可控時鐘（c63-step-clock：測試程序、受測伺服器、sql.js datetime('now') 共用同一控制檔）
//   不替換受測的資格、防重、校正或提交函式。真實 LINE／LINE Pay 呼叫必須為 0。
// 環境變數：C63R1_ONLY（逗號分隔案例）、C63R1_RESULT_FILE（結果 JSON）、
//           C63R1_ORIG_ROOT（原 C6.3 程式目錄；G8「由原 C6.3 升級」與 R7「回退原 C6.3 後再升級」必須提供）
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const RealDate = Date;
const LIB = path.join(__dirname, 'lib');
const CLOCK_FILE = path.join(fs.mkdtempSync(path.join(require('os').tmpdir(), 'c63r1-clock-')), 'clock.json');
const TP = (h, m) => { const now = RealDate.now(); const tp = new Date(now + 8 * 3600e3); const cur = tp.getUTCHours() * 3600e3 + tp.getUTCMinutes() * 60e3 + tp.getUTCSeconds() * 1e3 + tp.getUTCMilliseconds(); return h * 3600e3 + m * 60e3 - cur; };
let OFF = TP(10, 30); // 台北 10:30（全日營業夾具）
fs.writeFileSync(CLOCK_FILE, JSON.stringify({ off: OFF }));
process.env.C63_CLOCK_FILE = CLOCK_FILE;
process.env.C4_CLOCK_OFFSET_MS = String(OFF);
require('./lib/c63-step-clock');
const C45 = require('./lib/c45-common');
const { H, STORE, U, sleep } = C45;
const { assert } = H;
const CLOCK = path.join(LIB, 'c63-step-clock.js');
const MSPATH = path.join(H.ROOT, 'utils', 'lineMemberSession.js');
const ORIG_ROOT = process.env.C63R1_ORIG_ROOT ? path.resolve(process.env.C63R1_ORIG_ROOT) : '';
const ONLY = (process.env.C63R1_ONLY || '').split(',').filter(Boolean);
const want = (k) => !ONLY.length || ONLY.includes(k);
const EVID = {}; const META = {};
const T0_RUN = new RealDate().toISOString();
async function step(name, cls, fn) {
  if (!want(name)) return;
  META[name] = { cls, started: new RealDate().toISOString() };
  const before = H.summary().failCount;
  try { await fn(EVID[name] = {}); } catch (e) { assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); }
  META[name].ok = H.summary().failCount === before; META[name].ended = new RealDate().toISOString();
}
const ok = (c, name, cls, detail) => assert(!!c, `${name} [${cls}]`, detail);
const setClock = (o) => fs.writeFileSync(CLOCK_FILE, JSON.stringify(o));
const freezeAt = (ms) => setClock({ frozen: ms });
const unfreeze = () => { OFF = Date.now() - RealDate.now(); setClock({ off: OFF }); };
const advance = (ms) => { const c = JSON.parse(fs.readFileSync(CLOCK_FILE, 'utf8')); if (c.frozen != null) setClock({ frozen: c.frozen + ms }); else { OFF += ms; setClock({ off: OFF }); } };
const sess = (u) => execFileSync(process.execPath, ['-r', CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString();
const SESS = new Map(); const S = (u) => { if (!SESS.has(u)) SESS.set(u, sess(u)); return SESS.get(u); };

const PIDS = {};
let pidSeq = 801;
const P = (k) => { if (!PIDS[k]) PIDS[k] = pidSeq++; return PIDS[k]; };
const CASE_PRODUCTS = ['r1a', 'r1b', 'r1c', 'r2a', 'r2b', 'r3a', 'r3b', 'r4a', 'r4b', 'r5a', 'r6a', 'r7a',
  'g1a', 'g2a', 'g3a', 'g4a', 'g5a', 'g5b', 'g6a', 'g7a', 'g8a'];
const PRODUCTS = [[701, '測試招牌飯', 0, 'available'], ...CASE_PRODUCTS.map((k, i) => [P(k), 'R1商品' + k, i + 1, 'paused', { quota: 50, price: 100 }])];

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.3 R1 發送總開關失效保護 驗收 ══════════');
  const hasGenCol = () => fs.readFileSync(path.join(H.ROOT, 'utils', 'restockMerge.js'), 'utf8').includes('send_gen');
  console.log('受測程式：' + H.ROOT + '　總開關世代：' + (hasGenCol() ? '有' : '無（原 C6.3）') + '　原 C6.3：' + (ORIG_ROOT || '（未提供）'));
  const GATE = H.tmpDir('c63r1-gate');
  const env = (extra = {}) => ({ __nodeArgs: ['-r', CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), '-r', path.join(LIB, 'c61-line-gate.js')],
    C63_CLOCK_FILE: CLOCK_FILE, C4_CLOCK_OFFSET_MS: '0', RESTOCK_NOTIFY_BACKOFF_MS: '300,600,900', RESTOCK_NOTIFY_LINE_TIMEOUT_MS: '30000', RESTOCK_NOTIFY_SEND_INTERVAL_MS: '0',
    RESTOCK_MERGE_POLL_MAX_MS: '150', RESTOCK_MERGE_SWEEP_MS: '1000', RESTOCK_AUTO_TEST_HOOKS: '1', RESTOCK_AUTO_TEST_GATE_DIR: GATE, C61_LINE_GATE_DIR: GATE, ...extra });
  let C = null; let side = null;
  try {
    // store_002 授權列（複製 store_001 的方案與功能），讓 G3 能以 store_002 自己的員工 JWT 呼叫後台 API（不是受測行為）
    const seed2 = (db) => { db.run("INSERT OR REPLACE INTO licenses (store_id, store_name, plan, active, features) SELECT 'store_002', '第二店', plan, active, features FROM licenses WHERE store_id='store_001'"); };
    C = await C45.boot('c63r1', { products: PRODUCTS, members: 40, settings: { restock_notify_enabled: '1' }, seed: seed2, env: env() });
    const waitBoot = async () => { const t0 = RealDate.now(); while (!/\[restock_auto\] boot recovery done/.test(C.s.getLog())) { if (RealDate.now() - t0 > 6000) break; await sleep(30); } await sleep(200); };
    const restart = async (extra) => { await C.restart(env(extra)); C.tok = await H.login(C.s.base, STORE, 'pw001'); await waitBoot(); };
    const adm = (m, p, b) => H.api(C.s.base, C.tok, m, p, b);
    const pub = (m, p, b) => C45.pub(C.s.base, m, p, b);
    // 讀檔重試：伺服器非 durable 的 save() 會先截斷再寫入，期間可能讀到空檔 → 檔案過短或沒有資料表也重試（不影響斷言）
    const q = async (sql, params) => { for (let i = 0; ; i++) { let db = null; try { if (fs.statSync(C.dbf).size < 4096) throw new Error('db file short'); db = await H.openDbFile(C.dbf); if (!H.q(db, "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'")[0].n) throw new Error('db file empty'); return H.q(db, sql, params); } catch (e) { if (i >= 40) throw e; await sleep(50); } finally { try { if (db) db.close(); } catch {} } } };
    const lineCtl = (o) => fs.writeFileSync(C.mf.ctrl, JSON.stringify(o || { default: '200' }));
    const calls = (u) => C.mf.calls().filter((c) => c.uid === u);
    const reg = async (u, pid, pref = 'takeout', qty = 1) => {
      const r = await pub('POST', '/api/product-demand/register', { member_session: S(u), product_id: pid, desired_qty: qty, fulfillment_pref: pref, notify_consent: true, consent_mode: 'opt_in', consent_text_version: 'restock-notify-c4-v1' });
      if (!r.json || !r.json.success) throw new Error('register ' + r.text.slice(0, 200)); return r.json.data;
    };
    const setStatus = (pid, st) => adm('PATCH', `/api/products/${pid}/line-status`, { sale_status: st });
    const autoOn = (on = true) => adm('PATCH', '/api/product-demand-admin/restock/auto', { enabled: on });
    const part = (pid, on = true) => adm('PATCH', `/api/product-demand-admin/restock/auto/products/${pid}`, { enabled: on });
    const master = (on) => adm('PATCH', '/api/product-demand-admin/restock/settings', { send_enabled: on });
    const mergeSet = (on) => adm('PATCH', '/api/product-demand-admin/restock/auto/merge', { enabled: on });
    const groupsOf = async (u) => q('SELECT * FROM restock_merge_groups WHERE line_user_id=? ORDER BY id', [u]);
    const lastGroup = async (u) => (await groupsOf(u)).slice(-1)[0];
    const eventsOf = async (pid) => q('SELECT * FROM restock_auto_events WHERE product_id=? ORDER BY id', [pid]);
    const delivOf = async (u, pids) => q(`SELECT product_id, status, claim, attempt_count, retry_key, exclusion_reason FROM restock_notify_deliveries WHERE line_user_id=? AND product_id IN (${pids.map(() => '?').join(',')}) ORDER BY id`, [u, ...pids]);
    const waitFor = async (fn, ms = 15000, every = 40) => { const t0 = RealDate.now(); for (;;) { const v = await fn(); if (v) return v; if (RealDate.now() - t0 > ms) return null; await sleep(every); } };
    const waitFile = async (f, ms = 20000) => { const t0 = RealDate.now(); while (!fs.existsSync(f)) { if (RealDate.now() - t0 > ms) return false; await sleep(20); } return true; };
    const gateFile = (n) => path.join(GATE, n);
    const clearGate = () => { for (const f of fs.readdirSync(GATE)) fs.unlinkSync(path.join(GATE, f)); };
    const evIdle = async (pid) => waitFor(async () => { const e = await eventsOf(pid); return e.length && e.every((x) => !['queued', 'processing', 'merge_queued', 'merge_processing'].includes(x.status)) ? e : null; });
    const prep = async (pids, users, pref = 'takeout') => { for (const pid of pids) await part(pid, true); for (const u of users) for (const pid of pids) await reg(u, pid, pref); };
    const settled = async (u, ms = 6000) => waitFor(async () => { const gs = await groupsOf(u); return gs.length && gs.every((g) => !['collecting', 'due', 'sending'].includes(g.status)) ? gs : null; }, ms);
    const settingVal = async (store, key) => { const r = await q('SELECT value FROM settings WHERE store_id=? AND key=?', [store, key]); return r[0] ? String(r[0].value) : null; };
    const sendGen = async () => settingVal(STORE, 'restock_notify_send_gen');
    lineCtl({ default: '200' });
    const s2Before = await q("SELECT key, value FROM settings WHERE store_id='store_002' AND key<>'restock_notify_enabled' AND key<>'restock_notify_send_gen' ORDER BY key");
    { const a = await autoOn(true); const m = await mergeSet(true); ok(a.status === 200 && m.status === 200, 'S0 [API] 前置：自動通知與合併開關開啟', 'G', JSON.stringify({ a: a.status, m: m.status })); }

    // ═══════════════ R1（A）：收集中群組，總開關關→開（正式 HTTP API） ═══════════════
    await step('R1', 'N', async (E) => {
      const [a, b, c] = ['r1a', 'r1b', 'r1c'].map(P); const u = U(1);
      await prep([a, b, c], [u]);
      await setStatus(a, 'available'); await setStatus(b, 'available'); await evIdle(a); await evIdle(b);
      const g0 = await lastGroup(u);
      const gen0 = await sendGen();
      E.pre = { st: g0 && g0.status, members: g0 && (await q("SELECT COUNT(*) AS c FROM restock_merge_members WHERE group_uuid=? AND status='active'", [g0.group_uuid]))[0].c };
      const off = await master(false); const gOff = await lastGroup(u);
      const on = await master(true);
      E.afterOff = gOff && { st: gOff.status, reason: gOff.reason };
      E.gen = [gen0, await sendGen()];
      advance(61000); await sleep(1500); await settled(u);
      const g1 = (await groupsOf(u)).find((g) => g.group_uuid === g0.group_uuid);
      const d = await delivOf(u, [a, b]);
      E.final = { st: g1 && g1.status, reason: g1 && g1.reason, calls: calls(u).length, d };
      ok(g0 && g0.status === 'collecting' && E.pre.members === 2 && off.status === 200 && on.status === 200, 'R1pre [API][DB] 前置：同一會員兩項商品已成立收集中群組；總開關 API 關、開都成功', 'G', JSON.stringify({ pre: E.pre, off: off.status, on: on.status }));
      ok(gOff && gOff.status === 'cancelled' && gOff.reason === 'send_disabled', 'R1a [API][DB] 總開關關閉當下：收集中的合併群組立即作廢（原因 send_disabled），不等到期', 'N', JSON.stringify(E.afterOff));
      ok(g1 && g1.status === 'cancelled' && calls(u).length === 0 && d.length === 2 && d.every((x) => x.status === 'cancelled' && x.claim == null),
        'R1b [API][DB][TX] 重新開啟後到期：舊群組維持作廢、推播 0 次；未嘗試的名額已釋放（不改走逐商品）', 'N', JSON.stringify(E.final));
      // 重新開啟後的新事件照常處理（同一會員、新商品），舊商品不被併入或補發
      await setStatus(c, 'available'); await evIdle(c);
      advance(61000); await sleep(800); await settled(u);
      const cs = calls(u);
      E.newEvent = { calls: cs.length, text: cs.map((x) => x.text) };
      ok(cs.length === 1 && /R1商品r1c/.test(cs[0].text) && !/R1商品r1a|R1商品r1b/.test(cs[0].text),
        'R1c [API][TX] 重新開啟後的新事件照常通知（1 則，只含新商品）；關閉前的商品不被併入、不補發', 'N', JSON.stringify(E.newEvent));
    });

    // ═══════════════ R2（A，跨重啟）：關→開後重啟受測服務，再到期 ═══════════════
    await step('R2', 'N', async (E) => {
      const [a, b] = ['r2a', 'r2b'].map(P); const u = U(2);
      await prep([a, b], [u]);
      await setStatus(a, 'available'); await setStatus(b, 'available'); await evIdle(a); await evIdle(b);
      const g0 = await lastGroup(u);
      await master(false); await master(true);
      await restart();
      advance(61000); await sleep(1500); await settled(u);
      const g1 = await lastGroup(u); const d = await delivOf(u, [a, b]);
      E.r = { pre: g0 && g0.status, st: g1 && g1.status, reason: g1 && g1.reason, calls: calls(u).length, d };
      ok(g0 && g0.status === 'collecting' && g1 && g1.group_uuid === g0.group_uuid && g1.status === 'cancelled' && calls(u).length === 0 && d.every((x) => x.status === 'cancelled' && x.claim == null),
        'R2 [API][RS][DB][TX] 總開關關→開後重啟服務：舊群組不復活、推播 0 次、名額已釋放（判斷依資料庫內的世代，不依記憶體）', 'N', JSON.stringify(E.r));
    });

    // ═══════════════ R3（A3）：待重試群組，總開關關→開；跨重啟；之後店家明確續送 ═══════════════
    await step('R3', 'N', async (E) => {
      const [a, b] = ['r3a', 'r3b'].map(P); const u = U(3);
      lineCtl({ default: '200', byUser: { [u]: ['500', '200', '200'] } });
      freezeAt(Date.now());
      await prep([a, b], [u]);
      await setStatus(a, 'available'); await setStatus(b, 'available'); await evIdle(a); await evIdle(b);
      advance(61000);
      const g1 = await waitFor(async () => { const x = await lastGroup(u); return x && x.status === 'retry_wait' ? x : null; }, 10000);
      await master(false); const gOff = await lastGroup(u); await master(true);
      advance(5000); await sleep(2000);
      const g2 = await lastGroup(u); const d2 = await delivOf(u, [a, b]);
      E.a = { pre: g1 && [g1.status, g1.attempt_count], off: gOff && [gOff.status, gOff.pause_reason], st: g2 && [g2.status, g2.pause_reason], key: [g1 && g1.retry_key, g2 && g2.retry_key], hash: [g1 && g1.message_hash, g2 && g2.message_hash], calls: calls(u).length, d2 };
      ok(g1 && Number(g1.attempt_count) === 1, 'R3pre [DB] 前置：首次嘗試結果為可重試（500），群組 retry_wait', 'G', JSON.stringify(E.a.pre));
      ok(g2 && ['paused', 'held', 'unknown'].includes(g2.status) && g2.retry_key === g1.retry_key && g2.message_hash === g1.message_hash && calls(u).length === 1
        && d2.length === 2 && d2.every((x) => Number(x.claim) === 1 && Number(x.attempt_count) === 1 && x.retry_key == null && ['held', 'unknown'].includes(x.status)),
      'R3a [API][DB][TX] 總開關關→開：待重試群組停止自動重試（API 嘗試仍為 1）；凍結內容、retry key、嘗試次數與名額全部保留', 'N', JSON.stringify(E.a));
      await restart();
      advance(5000); await sleep(1500);
      const g3 = await lastGroup(u);
      E.b = { st: g3 && [g3.status, g3.pause_reason], key: g3 && g3.retry_key, calls: calls(u).length };
      ok(g3 && ['paused', 'held', 'unknown'].includes(g3.status) && g3.retry_key === g1.retry_key && calls(u).length === 1,
        'R3b [RS][DB][TX] 重啟服務後仍不自動續送（API 嘗試仍為 1、key 不變）', 'N', JSON.stringify(E.b));
      const rs = await adm('POST', `/api/product-demand-admin/restock/merge/groups/${g1.group_uuid}/resume`, {});
      const g4 = await waitFor(async () => { const x = await lastGroup(u); return x && x.status === 'accepted' ? x : null; }, 6000);
      const cs = calls(u); const d4 = await delivOf(u, [a, b]);
      E.c = { http: rs.status, code: rs.json && rs.json.code, st: g4 && g4.status, n: cs.length, keys: cs.map((x) => x.retry_key), same: cs.length === 2 && cs[0].text === cs[1].text, d4 };
      ok(rs.status === 200 && g4 && cs.length === 2 && cs.every((x) => x.retry_key === g1.retry_key) && cs[0].text === cs[1].text && d4.every((x) => x.status === 'accepted' && Number(x.claim) === 1),
        'R3c [API][TX] 之後由店家明確續送：沿用原凍結內容與同一把 retry key 送出（共 2 次 API 嘗試、1 則內容），結果寫回群組與兩項對應列', 'N', JSON.stringify(E.c));
      lineCtl({ default: '200' }); unfreeze();
    });

    // ═══════════════ R4（A3，送出中）：已交給 LINE、回應尚未返回時總開關關→開，回應為可重試 ═══════════════
    await step('R4', 'N', async (E) => {
      const [a, b] = ['r4a', 'r4b'].map(P); const u = U(4);
      lineCtl({ default: '200', byUser: { [u]: ['500', '200'] } });
      freezeAt(Date.now());
      await prep([a, b], [u]);
      await setStatus(a, 'available'); await setStatus(b, 'available'); await evIdle(a); await evIdle(b);
      fs.writeFileSync(gateFile('hold_' + u), '1');
      advance(61000);
      const arrived = await waitFile(gateFile('arrived_' + u), 10000);
      const gS = await lastGroup(u);
      await master(false); await master(true);
      fs.writeFileSync(gateFile('release_' + u), '1');
      const gR = await waitFor(async () => { const x = await lastGroup(u); return x && x.status !== 'sending' ? x : null; }, 8000);
      advance(5000); await sleep(2000);
      const g2 = await lastGroup(u); const d = await delivOf(u, [a, b]);
      E.r = { arrived, sending: gS && gS.status, afterResp: gR && gR.status, st: g2 && [g2.status, g2.pause_reason], key: [gS && gS.retry_key, g2 && g2.retry_key], calls: calls(u).length, d };
      ok(arrived && gS && gS.status === 'sending', 'R4pre [TX][DB] 前置：第一次請求已送到模擬 LINE、回應暫停中（群組 sending）', 'G', JSON.stringify({ arrived, st: gS && gS.status }));
      ok(g2 && ['paused', 'held', 'unknown'].includes(g2.status) && g2.retry_key === gS.retry_key && calls(u).length === 1 && d.every((x) => Number(x.claim) === 1 && Number(x.attempt_count) === 1),
        'R4 [TX][DB] 送出中切換總開關關→開，回應為可重試：不自動重試（API 嘗試 1），保留 key、嘗試與名額', 'N', JSON.stringify(E.r));
      clearGate(); lineCtl({ default: '200' }); unfreeze();
    });

    // ═══════════════ R5（A2）：事件已領取（merge_processing）時程序中斷；總開關關→開；重啟恢復排隊後不得入組 ═══════════════
    await step('R5', 'N', async (E) => {
      const a = P('r5a'); const u = U(5);
      await prep([a], [u]);
      await C.s.stop();
      // [FN] 以受測程式的正式模組製造中斷點：正式觸發函式建立事件 → 與 restockAuto.processQueued 相同的原子領取（merge_queued→merge_processing）
      //      → 尚未入組即中斷；中斷前由正式 setSendEnabled 關→開。不呼叫入組函式。
      const child = path.join(H.tmpDir('c63r1-r5'), 'r5.js');
      fs.writeFileSync(child, `'use strict';
        process.env.POS_DB_PATH=${JSON.stringify(C.dbf)};
        (async()=>{ const D=require(${JSON.stringify(path.join(H.ROOT, 'utils', 'db.js'))}); await D.initDb(); const db=D.getDb();
          const RA=require(${JSON.stringify(path.join(H.ROOT, 'utils', 'restockAuto.js'))}); const RN=require(${JSON.stringify(path.join(H.ROOT, 'utils', 'restockNotify.js'))});
          const before=RA.captureBefore(db,'${STORE}',[${a}]);
          db.runDurableTransaction(()=>{ db._db.run("UPDATE products SET sale_status='available' WHERE id=? AND store_id=?",[${a},'${STORE}']); RA.recordAfterInTx(db,'${STORE}',before,'r5_fixture','r5'); });
          const ev=db.get('SELECT * FROM restock_auto_events WHERE product_id=? ORDER BY id DESC LIMIT 1',[${a}]);
          let claimed=0; db.runDurableTransaction(()=>{ db._db.run("UPDATE restock_auto_events SET status='merge_processing', attempts=attempts+1, claimed_at=datetime('now') WHERE event_uuid=? AND status='merge_queued'",[ev.event_uuid]); claimed=db._db.getRowsModified(); });
          RN.setSendEnabled(db,'${STORE}',false); RN.setSendEnabled(db,'${STORE}',true);
          const ev2=db.get('SELECT status FROM restock_auto_events WHERE event_uuid=?',[ev.event_uuid]);
          process.stdout.write('@@R5@@'+JSON.stringify({ event_uuid: ev.event_uuid, created: ev.status, claimed, now: ev2.status }));
          process.exit(0);
        })().catch(e=>{ console.error(e); process.exit(2); });`);
      let out = '';
      try {
        out = execFileSync(process.execPath, ['-r', CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), child],
          { cwd: H.ROOT, env: { ...process.env, C63_CLOCK_FILE: CLOCK_FILE, C4_CLOCK_OFFSET_MS: '0', HF1C3_PUSH_COUNT_FILE: C.mf.push, C4_LINE_MOCK_CTRL: C.mf.ctrl, C4_LINE_MOCK_STATE: C.mf.state, C4_LINE_MOCK_LOG: C.mf.log, TZ: 'Asia/Taipei' }, timeout: 60000 }).toString();
      } catch (e) { out = 'ERR ' + String(e.stderr || '').split('\n').filter((l) => !/^\[DB\]|^ {2,}/.test(l)).join('\n').slice(0, 1200); }
      let fx = null; try { fx = JSON.parse(out.split('@@R5@@')[1]); } catch { fx = null; }
      await restart();
      await evIdle(a);
      advance(61000); await sleep(1500);
      const ev = fx ? (await q('SELECT status, reason FROM restock_auto_events WHERE event_uuid=?', [fx.event_uuid]))[0] : null;
      const gs = await groupsOf(u);
      E.r = { fx: fx || out.slice(-500), ev, groups: gs.map((g) => g.status), calls: calls(u).length };
      ok(fx && fx.created === 'merge_queued' && fx.claimed === 1 && fx.now === 'merge_processing', 'R5pre [FN][DB] 前置：正式觸發函式建立合併事件並原子領取為 merge_processing；中斷前總開關關→開', 'G', JSON.stringify(fx || out.slice(-300)));
      ok(ev && ev.status === 'skipped' && gs.length === 0 && calls(u).length === 0,
        'R5 [RS][DB][TX] 重啟後恢復排隊的舊事件不入組：事件略過、沒有建立合併群組、推播 0 次', 'N', JSON.stringify(E.r));
    });

    // ═══════════════ G1：重複保存相同值（開→開）不影響收集中群組 ═══════════════
    await step('G1', 'G', async (E) => {
      const a = P('g1a'); const u = U(11);
      await prep([a], [u]); await setStatus(a, 'available'); await evIdle(a);
      const gen0 = await sendGen();
      const r1 = await master(true); const r2 = await master(true);
      advance(61000); await sleep(800); await settled(u);
      const g = await lastGroup(u);
      E.r = { http: [r1.status, r2.status], st: g && g.status, calls: calls(u).length, gen: [gen0, await sendGen()] };
      ok(r1.status === 200 && r2.status === 200 && g && g.status === 'accepted' && calls(u).length === 1 && E.r.gen[0] === E.r.gen[1],
        'G1 [API][DB][TX] 總開關重複保存「開」：不視為變更、不遞增世代、收集中群組照常送出 1 則', 'G', JSON.stringify(E.r));
    });

    // ═══════════════ G2：總開關一直關到到期 → 不發送 ═══════════════
    await step('G2', 'G', async (E) => {
      const a = P('g2a'); const u = U(12);
      await prep([a], [u]); await setStatus(a, 'available'); await evIdle(a);
      await master(false);
      advance(61000); await sleep(1200);
      const g = await lastGroup(u); const d = await delivOf(u, [a]);
      E.r = { st: g && g.status, reason: g && g.reason, calls: calls(u).length, d };
      ok(g && g.status === 'cancelled' && g.reason === 'send_disabled' && calls(u).length === 0 && d.every((x) => x.claim == null),
        'G2 [API][DB][TX] 總開關關閉後一直未開啟：群組作廢（send_disabled）、推播 0 次、名額釋放', 'G', JSON.stringify(E.r));
      await master(true);
    });

    // ═══════════════ G3：其他店切換總開關不影響本店 ═══════════════
    await step('G3', 'G', async (E) => {
      const a = P('g3a'); const u = U(13);
      await prep([a], [u]); await setStatus(a, 'available'); await evIdle(a);
      const tok2 = await H.login(C.s.base, 'store_002', 'pw002');
      const o1 = await H.api(C.s.base, tok2, 'PATCH', '/api/product-demand-admin/restock/settings', { send_enabled: true });
      const o2 = await H.api(C.s.base, tok2, 'PATCH', '/api/product-demand-admin/restock/settings', { send_enabled: false });
      const o3 = await H.api(C.s.base, tok2, 'PATCH', '/api/product-demand-admin/restock/settings', { send_enabled: true });
      advance(61000); await sleep(800); await settled(u);
      const g = await lastGroup(u);
      E.r = { http: [o1.status, o2.status, o3.status], st: g && g.status, calls: calls(u).length, s1: await settingVal(STORE, 'restock_notify_enabled'), s2: await settingVal('store_002', 'restock_notify_enabled') };
      ok([o1, o2, o3].every((x) => x.status === 200) && g && g.status === 'accepted' && calls(u).length === 1 && E.r.s1 === '1' && E.r.s2 === '1',
        'G3 [API][DB][TX] store_002 以自己的員工 JWT 開→關→開：store_001 的收集中群組照常送出 1 則', 'G', JSON.stringify(E.r));
    });

    // ═══════════════ G4：關→開之後的新會員新事件照常通知 ═══════════════
    await step('G4', 'G', async (E) => {
      const a = P('g4a'); const u = U(14);
      await master(false); await master(true);
      await prep([a], [u]); await setStatus(a, 'available'); await evIdle(a);
      advance(61000); await sleep(800); await settled(u);
      const g = await lastGroup(u);
      E.r = { st: g && g.status, calls: calls(u).length };
      ok(g && g.status === 'accepted' && calls(u).length === 1, 'G4 [API][TX] 總開關關→開之後才發生的事件：照常合併通知 1 則', 'G', JSON.stringify(E.r));
    });

    // ═══════════════ G5：合併開關、自動通知開關的關→開保護不退步 ═══════════════
    await step('G5', 'G', async (E) => {
      const [a, b] = ['g5a', 'g5b'].map(P); const u = U(15), v = U(16);
      await prep([a], [u]); await setStatus(a, 'available'); await evIdle(a);
      await mergeSet(false); await mergeSet(true);
      advance(61000); await sleep(1000);
      const gu = await lastGroup(u);
      await prep([b], [v]); await setStatus(b, 'available'); await evIdle(b);
      await autoOn(false); await autoOn(true);
      advance(61000); await sleep(1000);
      const gv = await lastGroup(v);
      E.r = { merge: gu && [gu.status, gu.reason], auto: gv && [gv.status, gv.reason], calls: [calls(u).length, calls(v).length] };
      ok(gu && gu.status === 'cancelled' && gv && gv.status === 'cancelled' && calls(u).length === 0 && calls(v).length === 0,
        'G5 [API][DB][TX] 合併開關關→開、自動通知關→開：舊群組作廢、推播 0 次（既有保護不退步）', 'G', JSON.stringify(E.r));
    });

    // ═══════════════ G6：手動「預覽 → 確認發送」在總開關關→開後照常 ═══════════════
    await step('G6', 'G', async (E) => {
      const a = P('g6a'); const u = U(17);
      await reg(u, a); await setStatus(a, 'available');
      await master(false); await master(true);
      const day = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
      const pv = await adm('POST', '/api/product-demand-admin/restock/preview', { product_id: a, fulfillment_mode: 'takeout', supply_date: day });
      const cf = pv.json && pv.json.data && pv.json.data.batch_uuid ? await adm('POST', `/api/product-demand-admin/restock/batches/${pv.json.data.batch_uuid}/confirm`, {}) : null;
      await waitFor(async () => calls(u).length >= 1, 6000);
      E.r = { pv: pv.status, cf: cf && cf.status, calls: calls(u).length, groups: (await groupsOf(u)).length };
      ok(pv.status === 200 && cf && cf.status === 200 && calls(u).length === 1 && E.r.groups === 0, 'G6 [API][TX] 手動預覽 → 確認發送（不合併）在總開關關→開後照常送出 1 則', 'G', JSON.stringify(E.r));
    });

    // ═══════════════ G7：合併關閉時的逐商品自動通知在總開關關→開後照常（既有規格） ═══════════════
    await step('G7', 'G', async (E) => {
      const a = P('g7a'); const u = U(18);
      await mergeSet(false);
      await master(false); await master(true);
      await prep([a], [u]); await setStatus(a, 'available'); await evIdle(a);
      await waitFor(async () => calls(u).length >= 1, 8000);
      E.r = { calls: calls(u).length, groups: (await groupsOf(u)).length, ev: (await eventsOf(a)).map((e) => e.status) };
      ok(calls(u).length === 1 && E.r.groups === 0, 'G7 [API][TX] 合併關閉：總開關關→開之後的新事件照常逐商品自動通知 1 則（逐商品規格不變）', 'G', JSON.stringify(E.r));
      await mergeSet(true);
    });

    // 以指定程式目錄啟動受測服務（G8／R7：原 C6.3 與修正版輪流使用同一資料庫檔）
    const startAt = async (r, dbf, port) => {
      const e = { ...process.env, ...C45.srvEnv(C.mf, env()), PORT: String(port), POS_DB_PATH: dbf, MIGRATION_TMP_DIR: path.join(path.dirname(dbf), 'uploads') }; delete e.DB_PATH; delete e.__nodeArgs;
      const proc = spawn(process.execPath, [...env().__nodeArgs, 'server.js'], { cwd: r, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
      let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
      const base = `http://127.0.0.1:${port}`;
      for (let i = 0; i < 300; i++) { try { const x = await fetch(base + '/api/health'); if (x.ok) break; } catch {} if (proc.exitCode != null) throw new Error('exit ' + log.slice(-800)); await sleep(100); }
      const t0 = RealDate.now(); while (!/\[restock_auto\] boot recovery done/.test(log) && RealDate.now() - t0 < 6000) await sleep(30);
      await sleep(200);
      return { proc, base, port, getLog: () => log, stop: () => new Promise((res) => { if (proc.exitCode != null) return res(); proc.once('exit', res); proc.kill('SIGTERM'); setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} }, 4000); }) };
    };
    // 暫時把共用的 adm／q／calls 指向另一個服務與資料庫檔
    const useSide = async (srv, dbf) => { C.s = srv; C.dbf = dbf; C.tok = await H.login(srv.base, STORE, 'pw001'); };

    // ═══════════════ G8：由原 C6.3 升級（原 C6.3 建立的資料庫檔）：既有收集中群組不被誤作廢 ═══════════════
    await step('G8', 'G', async (E) => {
      ok(!!ORIG_ROOT, 'G8pre 必須提供 C63R1_ORIG_ROOT（原 C6.3 程式目錄）', 'G', ORIG_ROOT);
      if (!ORIG_ROOT) return;
      const mainS = C.s, mainDb = C.dbf, port = C.s.port;
      const a = P('g8a'); const u = U(19);
      await C.s.stop();
      const dbU = path.join(H.tmpDir('c63r1-upg'), 'pos.db');
      // 1) 原 C6.3 建立空資料庫結構 → 2) 離線種店家／商品／會員（與主夾具相同的種子）→ 3) 原 C6.3 正式 API 建立收集中群組
      side = await startAt(ORIG_ROOT, dbU, port); await side.stop(); side = null;
      { const db = await H.openDbFile(dbU); require('./lib/mbv2-seed').seedStore001(db); C45.seedStore(db, { products: [[701, '測試招牌飯', 0, 'available'], [a, 'R1商品g8a', 1, 'paused', { quota: 50, price: 100 }]], members: 30, settings: { restock_notify_enabled: '1' } }); H.saveDbFile(db, dbU); db.close(); }
      side = await startAt(ORIG_ROOT, dbU, port); await useSide(side, dbU);
      await autoOn(true); await mergeSet(true);
      await prep([a], [u]); await setStatus(a, 'available'); await evIdle(a);
      const g0 = await lastGroup(u);
      const colsBefore = (await q('PRAGMA table_info(restock_merge_groups)')).map((c) => c.name);
      await side.stop(); side = null;
      // 4) 以受測程式（修正版）啟動同一資料庫檔
      side = await startAt(H.ROOT, dbU, port); await useSide(side, dbU);
      advance(61000); await sleep(1200); await settled(u);
      const g1 = await lastGroup(u);
      const colsAfter = (await q('PRAGMA table_info(restock_merge_groups)')).map((c) => c.name);
      E.r = { orig: ORIG_ROOT, pre: g0 && g0.status, st: g1 && [g1.status, g1.reason], calls: calls(u).length, col: [colsBefore.includes('send_gen'), colsAfter.includes('send_gen')], gen: g1 ? g1.send_gen : undefined };
      ok(g0 && g0.status === 'collecting' && !colsBefore.includes('send_gen') && g1 && g1.group_uuid === g0.group_uuid && g1.status === 'accepted' && calls(u).length === 1,
        'G8 [RS][DB][TX] 原 C6.3 建立的資料庫與收集中群組，升級後照常送出 1 則，不被誤作廢', 'G', JSON.stringify(E.r));
      await side.stop(); side = null;
      C.s = mainS; C.dbf = mainDb;
      await restart();
    });

    // ═══════════════ R7：回退到原 C6.3 期間建立的合併工作，再升級時不能證明總開關未切換 → 不自動發送 ═══════════════
    await step('R7', 'N', async (E) => {
      ok(!!ORIG_ROOT, 'R7pre 必須提供 C63R1_ORIG_ROOT（原 C6.3 程式目錄）', 'G', ORIG_ROOT);
      if (!ORIG_ROOT) return;
      const mainS = C.s, port = C.s.port;
      const a = P('r7a'); const u = U(7);
      await C.s.stop();
      side = await startAt(ORIG_ROOT, C.dbf, port); await useSide(side, C.dbf);
      await prep([a], [u]); await setStatus(a, 'available'); await evIdle(a);
      // 原 C6.3 期間的總開關關→開（原 C6.3 不記錄世代）
      await master(false); await master(true);
      const g0 = await lastGroup(u);
      await side.stop(); side = null; C.s = mainS;
      await restart();
      advance(61000); await sleep(1500); await settled(u);
      const g1 = await lastGroup(u); const d = await delivOf(u, [a]);
      E.r = { pre: g0 && [g0.status, g0.send_gen], st: g1 && [g1.status, g1.reason], calls: calls(u).length, d };
      ok(g0 && g0.status === 'collecting' && g1 && g1.group_uuid === g0.group_uuid && g1.status === 'cancelled' && calls(u).length === 0 && d.every((x) => x.claim == null),
        'R7 [RS][DB][TX] 回退原 C6.3 期間建立、期間總開關曾關→開的收集中群組：再升級後不自動發送（無世代＝無法證明），推播 0 次、未嘗試名額釋放', 'N', JSON.stringify(E.r));
    });

    // ═══════════════ R6：MBV2 完整取代匯入改變總開關值（另一個合法寫入入口）＋ 世代不匯出 ═══════════════
    await step('R6', 'N', async (E) => {
      const a = P('r6a'); const u = U(6);
      await prep([a], [u]); await setStatus(a, 'available'); await evIdle(a);
      const g0 = await lastGroup(u);
      if (g0) await adm('POST', `/api/product-demand-admin/restock/merge/groups/${g0.group_uuid}/cancel`, {}); // 釋放名額（備份時沒有待送工作）
      await master(false);
      const exp = await H.download(C.s.base, C.tok, '/api/migration/v2/export?mode=full');
      const txt = exp.buf.toString('utf8');
      const bk = path.join(H.tmpDir('c63r1-mbv2'), 'full.json'); fs.writeFileSync(bk, exp.buf);
      await master(true);
      await setStatus(a, 'paused'); await setStatus(a, 'available'); await evIdle(a);
      const g1 = await lastGroup(u);
      const up = await H.uploadRaw(C.s.base, C.tok, bk, { name: 'full.json' });
      const cats = up.json && Array.isArray(up.json.categories) ? up.json.categories.map((c) => c.key) : [];
      const im = up.json && up.json.upload_id ? await H.previewAndImport(C.s.base, C.tok, up.json.upload_id, { mode: 'replace', categories: cats, confirm_text: STORE, password: 'pw001' }) : null;
      const job = im && im.import;
      const sAfterImport = await settingVal(STORE, 'restock_notify_enabled');
      const gImp = g1 ? (await q('SELECT status, reason FROM restock_merge_groups WHERE group_uuid=?', [g1.group_uuid]))[0] : null;
      await master(true);
      advance(61000); await sleep(1500); await settled(u);
      const gEnd = g1 ? (await q('SELECT status, reason FROM restock_merge_groups WHERE group_uuid=?', [g1.group_uuid]))[0] : null;
      E.r = { exp: exp.status, genInBackup: txt.includes('restock_notify_send_gen'), cats: cats.length, job: job && job.status, jobErr: job && job.error, pre: g1 && g1.status, sAfterImport, gImp, gEnd, calls: calls(u).length };
      ok(exp.status === 200 && job && job.status === 'done' && g1 && g1.status === 'collecting' && sAfterImport === '0', 'R6pre [API][DB] 前置：完整備份（總開關關閉時匯出）→ 新收集中群組成立 → 完整取代匯入完成，總開關值變為關閉', 'G', JSON.stringify(E.r));
      ok(!E.r.genInBackup, 'R6x [API] 發送總開關世代屬本環境防護，不隨備份匯出', 'N', JSON.stringify({ genInBackup: E.r.genInBackup }));
      const mem = g1 ? await q('SELECT product_id, status, exclusion_reason FROM restock_merge_members WHERE group_uuid=?', [g1.group_uuid]) : [];
      const dl = await delivOf(u, [a]);
      E.r.members = mem; E.r.deliv = dl;
      ok(gImp && gImp.status === 'cancelled' && gImp.reason === 'send_disabled' && dl.every((x) => x.status !== 'pending' || x.claim == null),
        'R6a [API][DB] 匯入把總開關改為關閉：收集中群組在匯入交易內作廢（send_disabled），未嘗試名額同時釋放', 'N', JSON.stringify({ gImp, dl }));
      // 註：完整取代會依備份重建商品，自動通知參與欄位不在備份內 → 舊成員到期時也會以 auto_product_not_participating 剔除；
      //     因此「之後不發送」在兩版都成立，只作對照，不作為本輪補修的區分依據。
      ok(gEnd && ['cancelled', 'empty'].includes(gEnd.status) && calls(u).length === 0,
        'R6b [API][DB][TX] 匯入後重新開啟總開關、到期：舊群組不發送（推播 0 次）', 'G', JSON.stringify({ gEnd, members: mem, calls: calls(u).length }));
    });

    // ═══════════════ G9：真實 LINE 呼叫 0；store_002 其他設定未被改動 ═══════════════
    await step('G9', 'G', async (E) => {
      const s2After = await q("SELECT key, value FROM settings WHERE store_id='store_002' AND key<>'restock_notify_enabled' AND key<>'restock_notify_send_gen' ORDER BY key");
      E.real = C.mf.real();
      ok(C.mf.real() === 0 && JSON.stringify(s2After) === JSON.stringify(s2Before), 'G9 [TX][DB] 真實 LINE 呼叫 0；store_002 除 G3 切換的總開關外，其他設定全程未被改動', 'G', JSON.stringify({ real: E.real }));
    });
  } catch (e) {
    assert(false, '腳本例外', String(e && e.stack || e).split('\n').slice(0, 6).join(' | '));
  } finally {
    try { if (side) await side.stop(); } catch {}
    try { if (C) await C.s.stop(); } catch {}
    const s = H.summary();
    const out = { script: path.basename(__filename), root: H.ROOT, orig_root: ORIG_ROOT, started: T0_RUN, ended: new RealDate().toISOString(), pass: s.passCount, fail: s.failCount, results: s.results, cases: META, evidence: EVID };
    if (process.env.C63R1_RESULT_FILE) fs.writeFileSync(process.env.C63R1_RESULT_FILE, JSON.stringify(out, null, 1));
    console.log(`\n結果：${s.passCount} 通過／${s.failCount} 失敗`);
    process.exit(s.failCount ? 1 : 0);
  }
})();
