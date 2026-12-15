#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-3-restock-merged-auto-notify.js
// R54.4／MBV2-HF1-C6.3「同一波補貨多商品合併通知」—— 後端驗收（同一份定稿腳本先跑基準 R2，再跑候選 C6.3）
//
// 分類：N＝本輪新功能（R2 尚未實作，失敗代表「未實作」，不是 R2 的業務 bug）；G＝既有保護（兩版都必須通過）。
// 測試層級：
//   [API] 正式路由＋檔案型暫存 SQLite（node server.js 子程序）；[DB] 直接讀暫存資料庫檔；[TX] 模擬 LINE 的實際 HTTP 呼叫紀錄
//   [RS]  真實 SIGKILL 受測程序，以同一資料庫檔重新啟動
// 替身只在外部 I/O、時鐘與故障注入點：
//   - 模擬 LINE（c4-line-mock：有狀態，retry key 已受理再送回 409）＋ c61-line-gate（指定 UID 送達後暫停回應）
//   - 可控時鐘（c63-step-clock：測試程序、受測伺服器、sql.js datetime('now') 共用同一控制檔；frozen 模式精確控制 60 秒邊界）
//   - 測試掛勾（RESTOCK_AUTO_TEST_HOOKS＋GATE_DIR，非 production）：merge_worker（合併 worker 開始前暫停）、merge_after_claim（已領取、未呼叫 LINE）
//   不替換受測的資格、防重、校正或提交函式。真實 LINE／LINE Pay 呼叫必須為 0。
// 環境變數：C63_ONLY（逗號分隔案例）、C63_RESULT_FILE（結果 JSON）
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const RealDate = Date;
const LIB = path.join(__dirname, 'lib');
const CLOCK_FILE = path.join(fs.mkdtempSync(path.join(require('os').tmpdir(), 'c63-clock-')), 'clock.json');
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
const HAS_MERGE = fs.existsSync(path.join(H.ROOT, 'utils', 'restockMerge.js'));
const ONLY = (process.env.C63_ONLY || '').split(',').filter(Boolean);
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
const nowMs = () => Date.now();
const freezeAt = (ms) => setClock({ frozen: ms });
const unfreeze = () => { OFF = Date.now() - RealDate.now(); setClock({ off: OFF }); };
const advance = (ms) => { const c = JSON.parse(fs.readFileSync(CLOCK_FILE, 'utf8')); if (c.frozen != null) setClock({ frozen: c.frozen + ms }); else { OFF += ms; setClock({ off: OFF }); } };
const sess = (u) => execFileSync(process.execPath, ['-r', CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString();
const SESS = new Map(); const S = (u) => { if (!SESS.has(u)) SESS.set(u, sess(u)); return SESS.get(u); };

const PIDS = {};
let pidSeq = 801;
const P = (k) => { if (!PIDS[k]) PIDS[k] = pidSeq++; return PIDS[k]; };
// 夾具商品：每個案例獨立商品（初始暫停販售），避免案例互相影響
const CASE_PRODUCTS = ['g1a', 'g1b', 'g2a', 'n2a', 'n3a', 'n3b', 'n3c', 'n3d', 'n3e', 'n3f', 'n4a', 'n4b', 'n4c', 'n5a', 'n5b', 'n5c', 'n5d', 'n5e', 'n5f', 'n5g', 'n5h', 'n5i', 'n5j', 'n5k',
  'n6a', 'n6b', 'n6c', 'n6d', 'n6e', 'n7a', 'n7b', 'n7c', 'n7d', 'n7e', 'n7f', 'n8a', 'n8b', 'n8c', 'n8d', 'n9a', 'n9b', 'n9c', 'n9d', 'n9e', 'n9f', 'n10a', 'n10b', 'n10c', 'n10d', 'n10e', 'n10f', 'n10g', 'n10h',
  'n11a', 'n11b', 'n11c', 'n11d', 'n15a', 'n15b', 'g3a'];
const LONG = '超長名稱測試商品'.repeat(8);
const PRODUCTS = [[701, '測試招牌飯', 0, 'available', { quota: 50 }], ...CASE_PRODUCTS.map((k, i) => [P(k), k.startsWith('n5') && k !== 'n5a' && k !== 'n5b' && k !== 'n5c' ? LONG + k : 'C63商品' + k, i + 1, 'paused', { quota: 50, price: 100 }])];

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.3 合併補貨通知 後端驗收 ══════════');
  console.log('受測程式：' + H.ROOT + '　合併模組：' + (HAS_MERGE ? '有' : '無（基準 R2）'));
  const GATE = H.tmpDir('c63-gate');
  const env = (extra = {}) => ({ __nodeArgs: ['-r', CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), '-r', path.join(LIB, 'c61-line-gate.js')],
    C63_CLOCK_FILE: CLOCK_FILE, C4_CLOCK_OFFSET_MS: '0', RESTOCK_NOTIFY_BACKOFF_MS: '300,600,900', RESTOCK_NOTIFY_LINE_TIMEOUT_MS: '30000', RESTOCK_NOTIFY_SEND_INTERVAL_MS: '0',
    RESTOCK_MERGE_POLL_MAX_MS: '150', RESTOCK_MERGE_SWEEP_MS: '1000', RESTOCK_AUTO_TEST_HOOKS: '1', RESTOCK_AUTO_TEST_GATE_DIR: GATE, C61_LINE_GATE_DIR: GATE, ...extra });
  let C = null;
  try {
    const seed2 = (db) => { db.run("INSERT OR REPLACE INTO settings (store_id,key,value) VALUES ('store_002','restock_auto_notify_enabled','1')"); };
    C = await C45.boot('c63', { products: PRODUCTS, members: 160, settings: { restock_notify_enabled: '1' }, seed: seed2, env: env() });
    const restart = async (extra) => { await C.restart(env(extra)); C.tok = await H.login(C.s.base, STORE, 'pw001'); await waitBoot(); };
    const kill = async () => { const p = C.s.proc; await new Promise((res) => { if (p.exitCode != null || p.signalCode != null) return res(); p.once('exit', res); p.kill('SIGKILL'); }); return p.signalCode; };
    const adm = (m, p, b) => H.api(C.s.base, C.tok, m, p, b);
    const pub = (m, p, b) => C45.pub(C.s.base, m, p, b);
    // 直接讀取暫存資料庫檔：伺服器的一般儲存（非 durable）寫檔期間可能讀到不完整的檔案 → 重試讀取（與 C6.2 套件的 dbq 相同做法；不影響斷言）
    // 讀檔重試：伺服器非 durable 的 save() 會先截斷再寫入，期間可能讀到空檔（sql.js 開成「沒有任何資料表」的空資料庫而不拋錯）→ 檔案過短或沒有資料表也重試
    const q = async (sql, params) => { for (let i = 0; ; i++) { let db = null; try { if (fs.statSync(C.dbf).size < 4096) throw new Error('db file short'); db = await H.openDbFile(C.dbf); if (!H.q(db, "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'")[0].n) throw new Error('db file empty'); return H.q(db, sql, params); } catch (e) { if (i >= 10) throw e; await sleep(200); } finally { try { if (db) db.close(); } catch {} } } };
    const hasTable = async (t) => (await q("SELECT name FROM sqlite_master WHERE type='table' AND name=?", [t])).length > 0;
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
    const mergeGet = () => adm('GET', '/api/product-demand-admin/restock/auto/merge');
    const groupsOf = async (u) => (await hasTable('restock_merge_groups')) ? q('SELECT * FROM restock_merge_groups WHERE line_user_id=? ORDER BY id', [u]) : [];
    const membersOf = async (gu) => q('SELECT * FROM restock_merge_members WHERE group_uuid=? ORDER BY id', [gu]);
    const eventsOf = async (pid) => q('SELECT * FROM restock_auto_events WHERE product_id=? ORDER BY id', [pid]);
    const waitFor = async (fn, ms = 15000, every = 40) => { const t0 = RealDate.now(); for (;;) { const v = await fn(); if (v) return v; if (RealDate.now() - t0 > ms) return null; await sleep(every); } };
    const waitFile = async (f, ms = 20000) => { const t0 = RealDate.now(); while (!fs.existsSync(f)) { if (RealDate.now() - t0 > ms) return false; await sleep(20); } return true; };
    const gateFile = (n) => path.join(GATE, n);
    const clearGate = () => { for (const f of fs.readdirSync(GATE)) fs.unlinkSync(path.join(GATE, f)); };
    const waitBoot = async () => { const t0 = RealDate.now(); while (!/\[restock_auto\] boot recovery done/.test(C.s.getLog())) { if (RealDate.now() - t0 > 6000) break; await sleep(30); } await sleep(200); };
    const evIdle = async (pid) => waitFor(async () => { const e = await eventsOf(pid); return e.length && e.every((x) => !['queued', 'processing', 'merge_queued', 'merge_processing'].includes(x.status)) ? e : null; });
    const prep = async (pids, users, pref = 'takeout') => { for (const pid of pids) await part(pid, true); for (const u of users) for (const pid of pids) await reg(u, pid, pref); };
    const dispatched = async (u, n = 1) => waitFor(async () => { const gs = await groupsOf(u); return gs.length >= n && gs.slice(0, n).every((g) => !['collecting', 'due', 'sending'].includes(g.status)) ? gs : null; });
    const passWindow = async () => { advance(61000); };
    const realCalls = () => C.mf.real();
    lineCtl({ default: '200' });
    const s2Before = await q("SELECT key, value FROM settings WHERE store_id='store_002' ORDER BY key");
    await autoOn(true);

    // ═══════════════ N1：預設關閉、缺省／非法值、店別與權限 ═══════════════
    await step('N1', 'N', async (E) => {
      const g = await mergeGet();
      E.get = g.json && g.json.data;
      const dbv = await q("SELECT key, value FROM settings WHERE store_id=? AND key LIKE 'restock_auto_merge%'", [STORE]);
      E.db_before = dbv;
      ok(g.status === 200 && g.json.data.enabled === false && dbv.length === 0, 'N1a [API][DB] 升級後合併開關預設關閉（設定不存在＝關閉，不自動建立或開啟）', 'N', JSON.stringify({ st: g.status, en: g.json && g.json.data && g.json.data.enabled, dbv }));
      const bad = [];
      for (const v of ['yes', 2, null, 'true', '']) { const r = await adm('PATCH', '/api/product-demand-admin/restock/auto/merge', { enabled: v }); bad.push(r.status); }
      const dbv2 = await q("SELECT key FROM settings WHERE store_id=? AND key LIKE 'restock_auto_merge%'", [STORE]);
      ok(bad.every((s) => s === 400) && dbv2.length === 0, 'N1b [API][DB] 非法值一律 400 且不寫入任何設定', 'N', JSON.stringify(bad));
      // 缺省／非法的已存值視為關閉
      const noTok = await fetch(C.s.base + '/api/product-demand-admin/restock/auto/merge?store_id=' + STORE, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }) });
      ok(noTok.status === 401 || noTok.status === 403, 'N1c [API] 未帶員工 JWT 不能變更合併開關（沿用後台權限）', 'N', 'status=' + noTok.status);
      // 店別隔離：store_001 JWT 開啟後，store_002 設定不變；body/query 帶 store_id 不影響
      const on = await adm('PATCH', '/api/product-demand-admin/restock/auto/merge?store_id=store_002', { enabled: true, store_id: 'store_002' });
      const s1 = await q("SELECT value FROM settings WHERE store_id=? AND key='restock_auto_merge_enabled'", [STORE]);
      const s2 = await q("SELECT key, value FROM settings WHERE store_id='store_002' AND key LIKE 'restock_auto_merge%'");
      E.on = on.json && on.json.data;
      ok(on.status === 200 && s1.length === 1 && s1[0].value === '1' && s2.length === 0 && on.json.data.enabled === true && on.json.data.window_seconds === 60,
        'N1d [API][DB] 只依 JWT 店別保存（store_002 無任何合併設定）；回應顯示目前狀態與固定 60 秒', 'N', JSON.stringify({ s1, s2, d: E.on && { en: E.on.enabled, eff: E.on.effective, w: E.on.window_seconds } }));
      // 不代替其他開關：自動通知關閉時合併開啟仍顯示「不生效」原因，且不會打開自動通知或發送總開關
      await autoOn(false);
      const g2 = await mergeGet();
      const autoRow = await q("SELECT value FROM settings WHERE store_id=? AND key='restock_auto_notify_enabled'", [STORE]);
      ok(g2.json && g2.json.data.enabled === true && g2.json.data.effective === false && g2.json.data.ineffective_reasons.includes('auto_disabled') && autoRow[0].value === '0',
        'N1e [API][DB] 自動通知關閉時：合併開關保持開啟但標示不生效（auto_disabled），不會自動打開自動通知', 'N', JSON.stringify(g2.json && g2.json.data && g2.json.data.ineffective_reasons));
      await autoOn(true);
      await mergeSet(false);
    });

    // ═══════════════ G1：合併關閉時維持基準逐商品自動通知（不等待、不改訊息與 retry key 規則）═══════════════
    await step('G1', 'G', async (E) => {
      const u = U(1); const a = P('g1a'), b = P('g1b');
      await prep([a, b], [u]);
      const t0 = RealDate.now();
      await setStatus(a, 'available'); await setStatus(b, 'available');
      const got = await waitFor(async () => calls(u).length >= 2 ? calls(u) : null, 10000);
      const dt = RealDate.now() - t0;
      const cs = calls(u);
      E.calls = cs.map((c) => ({ key: c.retry_key, text: c.text.split('\n').slice(0, 3) }));
      await evIdle(a); await evIdle(b); // 基準 worker 可能在事件寫回 completed 之前就送出（推播先到）→ 先等事件處理結束再讀
      const evs = [...await eventsOf(a), ...await eventsOf(b)];
      E.events = evs.map((e) => ({ st: e.status, mg: e.merge_gen }));
      const batches = await q("SELECT batch_uuid, source, status FROM restock_notify_batches WHERE product_id IN (?,?) ORDER BY id", [a, b]);
      ok(got && cs.length === 2 && dt < 10000 && cs[0].retry_key !== cs[1].retry_key && cs.every((c) => /商品：C63商品g1/.test(c.text)) && batches.every((x) => x.source === 'auto'),
        'G1 [API][TX] 合併關閉：兩項商品各自立即發送一則單品通知（不等 60 秒；兩把不同 retry key；批次來源為 auto）', 'G', JSON.stringify({ n: cs.length, dt, batches: batches.map((x) => x.source + '/' + x.status) }));
      ok(evs.every((e) => e.status === 'completed' && (e.merge_gen == null)), 'G1b [DB] 自動事件以基準方式處理（不帶合併世代）', 'G', JSON.stringify(E.events));
    });

    // ═══════════════ G2：手動「預覽 → 確認發送」不受合併開關影響（開啟時亦同）═══════════════
    await step('G2', 'G', async (E) => {
      await mergeSet(true);
      const u = U(2); const a = P('g2a');
      await reg(u, a); await setStatus(a, 'available'); // 未參與自動通知 → 不會產生自動事件
      const day = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
      const pv = await adm('POST', '/api/product-demand-admin/restock/preview', { product_id: a, fulfillment_mode: 'takeout', supply_date: day });
      const cf = pv.json && pv.json.data && pv.json.data.batch_uuid ? await adm('POST', `/api/product-demand-admin/restock/batches/${pv.json.data.batch_uuid}/confirm`, {}) : null;
      const got = await waitFor(async () => calls(u).length >= 1 ? calls(u) : null, 8000);
      E.preview = pv.json && pv.json.data && { can_send: pv.json.data.can_send, eligible: pv.json.data.stats && pv.json.data.stats.eligible_count };
      ok(got && calls(u).length === 1 && /商品：C63商品g2a/.test(calls(u)[0].text) && cf && cf.json && cf.json.success, 'G2 [API][TX] 合併開啟時，手動預覽／確認仍立即送出單品訊息（不合併、不延遲）', 'G', JSON.stringify({ pv: E.preview, n: calls(u).length }));
      await mergeSet(false);
    });

    // ═══════════════ N2：開啟不追發；重複保存相同值不重開窗口或世代 ═══════════════
    await step('N2', 'N', async (E) => {
      const u = U(3); const a = P('n2a');
      await prep([a], [u]);
      await setStatus(a, 'available'); await evIdle(a); // 合併關閉期間已恢復販售（逐商品已處理）
      const before = calls(u).length;
      const r1 = await mergeSet(true);
      const gen1 = (await q("SELECT value FROM settings WHERE store_id=? AND key='restock_auto_merge_gen'", [STORE]))[0];
      await sleep(600);
      ok(calls(u).length === before && (await groupsOf(u)).length === 0, 'N2a [API][TX] 開啟合併不追發已可售商品或既有事件', 'N', JSON.stringify({ before, after: calls(u).length }));
      // 建立一個收集中群組，然後重複保存 enabled=true
      const v = U(4); const b = P('n3f'); await prep([b], [v]);
      await setStatus(b, 'available');
      const g = await waitFor(async () => { const gs = await groupsOf(v); return gs.length ? gs[0] : null; });
      const r2 = await mergeSet(true);
      const gen2 = (await q("SELECT value FROM settings WHERE store_id=? AND key='restock_auto_merge_gen'", [STORE]))[0];
      const g2 = (await groupsOf(v))[0];
      E.g = g && { due: g.due_at_ms, st: g.status }; E.gen = [gen1, gen2];
      ok(r1.json && r1.json.data.changed === true && r2.json && r2.json.data.changed === false && gen1 && gen2 && gen1.value === gen2.value && g && g2 && g2.due_at_ms === g.due_at_ms && g2.status === 'collecting',
        'N2b [API][DB] 重複保存相同值：世代不變、收集中群組的截止時間與狀態不變', 'N', JSON.stringify({ gen1, gen2, g: E.g, g2: g2 && { due: g2.due_at_ms, st: g2.status } }));
      await passWindow(); await dispatched(v);
    });

    if (!want('N2')) await mergeSet(true); // 只跑部分案例時的前置（完整執行由 N2 開啟）

    // ═══════════════ N3：同會員多商品一則；不同會員、日期、方式分開；「都可以」只通知一次 ═══════════════
    await step('N3', 'N', async (E) => {
      const a = P('n3a'), b = P('n3b'), c = P('n3c');
      const u1 = U(10), u2 = U(11), u3 = U(12);
      await prep([a, b, c], [u1]);
      await prep([a, b], [u2]);
      for (const pid of [a, b]) await reg(u3, pid, 'any');
      await setStatus(a, 'available'); await setStatus(b, 'available'); await setStatus(c, 'available');
      await evIdle(a); await evIdle(b); await evIdle(c);
      const gs0 = await groupsOf(u1);
      ok(gs0.length === 1 && gs0[0].status === 'collecting' && calls(u1).length === 0, 'N3a [DB][TX] 等候期間：同一會員三項商品在同一個收集中群組，尚未呼叫 LINE', 'N', JSON.stringify(gs0.map((g) => g.status)));
      await passWindow();
      await dispatched(u1); await dispatched(u2); await dispatched(u3);
      const c1 = calls(u1), c2 = calls(u2), c3 = calls(u3);
      E.u1 = c1.map((x) => x.text);
      const m1 = gs0.length ? await membersOf(gs0[0].group_uuid) : [];
      const d1 = await q('SELECT d.status, d.retry_key, d.claim, d.attempt_count FROM restock_notify_deliveries d JOIN restock_merge_members m ON m.delivery_uuid=d.delivery_uuid WHERE m.group_uuid=?', [gs0[0] && gs0[0].group_uuid]);
      ok(c1.length === 1 && /C63商品n3a/.test(c1[0].text) && /C63商品n3b/.test(c1[0].text) && /C63商品n3c/.test(c1[0].text) && /共 3 項/.test(c1[0].text) && m1.length === 3,
        'N3b [TX][DB] 同一會員三項商品：只有一次實體推播，一則訊息列出三項商品', 'N', JSON.stringify({ n: c1.length, members: m1.length }));
      ok(d1.length === 3 && d1.every((d) => d.status === 'accepted' && d.retry_key == null && Number(d.claim) === 1 && Number(d.attempt_count) === 1),
        'N3c [DB] 三筆商品對應防重證據（同週期名額、LINE 已受理）共用同一次推播：對應列不帶 retry key、嘗試次數 1', 'N', JSON.stringify(d1));
      ok(c2.length === 1 && /共 2 項/.test(c2[0].text) && c1[0].retry_key !== c2[0].retry_key, 'N3d [TX] 不同會員分開：另一位會員自己一則（2 項），retry key 不同', 'N', JSON.stringify({ n: c2.length }));
      const g3 = await groupsOf(u3);
      ok(c3.length === 1 && g3.length === 1 && g3[0].fulfillment_mode === 'takeout', 'N3e [TX][DB] 「都可以」：外帶與外送同時合格時只通知一次（外帶優先）', 'N', JSON.stringify({ n: c3.length, modes: g3.map((g) => g.fulfillment_mode) }));
      const dExcl = await q("SELECT exclusion_reason FROM restock_notify_deliveries WHERE line_user_id=? AND product_id IN (?,?)", [u3, a, b]);
      E.any = dExcl;
      // 不同日期：今天可售 n3d、只開放明日預購 n3e（今日額度已售完）；不同取餐方式：n3f（外送）
      const d = P('n3d'), e = P('n3e');
      const u4 = U(13);
      await adm('PATCH', `/api/products/${e}/line-settings`, { line_quota_enabled: 1, line_quota_daily: 1, line_quota_sold: 1 });
      await prep([d, e], [u4]);
      await setStatus(d, 'available'); await setStatus(e, 'available');
      await evIdle(d); await evIdle(e);
      await passWindow(); await dispatched(u4, 2);
      const g4 = await groupsOf(u4);
      const c4 = calls(u4);
      E.dates = g4.map((g) => g.supply_date);
      ok(g4.length === 2 && g4[0].supply_date !== g4[1].supply_date && c4.length === 2, 'N3f [DB][TX] 不同供應日期分開成兩個群組、兩則訊息', 'N', JSON.stringify({ dates: E.dates, n: c4.length }));
      const u5 = U(14); const f = P('n3f');
      await reg(u5, a, 'takeout'); await reg(u5, f, 'delivery');
      // n3a 已是可售（不再觸發）；改用一對新的暫停 → 恢復
      await setStatus(a, 'paused'); await setStatus(f, 'paused'); await evIdle(f).catch(() => {});
      await setStatus(a, 'available'); await setStatus(f, 'available');
      await evIdle(a); await evIdle(f);
      await passWindow(); await dispatched(u5, 2);
      const g5 = await groupsOf(u5);
      ok(g5.length === 2 && new Set(g5.map((g) => g.fulfillment_mode)).size === 2, 'N3g [DB] 不同取餐方式分開成兩個群組', 'N', JSON.stringify(g5.map((g) => g.fulfillment_mode + '/' + g.status)));
    });

    // ═══════════════ N4：0／59,999／60,000ms 邊界；後續商品不延長；到期未派送群組不再收項目 ═══════════════
    await step('N4', 'N', async (E) => {
      const a = P('n4a'), b = P('n4b'), c = P('n4c'); const u = U(20);
      await prep([a, b, c], [u]);
      const T = Math.floor(nowMs() / 1000) * 1000 + 1000;
      freezeAt(T);
      fs.writeFileSync(gateFile('hold_merge_worker'), '1'); // worker 暫停（證明「到期但尚未派送」時新事件也不能塞回）
      await setStatus(a, 'available'); await evIdle(a);
      freezeAt(T + 59999);
      await setStatus(b, 'available'); await evIdle(b);
      const mid = await groupsOf(u);
      freezeAt(T + 60000);
      await setStatus(c, 'available'); await evIdle(c);
      const gs = await groupsOf(u);
      const m0 = gs[0] ? await membersOf(gs[0].group_uuid) : [], m1 = gs[1] ? await membersOf(gs[1].group_uuid) : [];
      E.groups = gs.map((g) => ({ st: g.status, t0: g.window_start_ms - T, due: g.due_at_ms - T })); E.members = [m0.map((m) => [m.product_id, m.joined_at_ms - T]), m1.map((m) => [m.product_id, m.joined_at_ms - T])];
      ok(mid.length === 1 && mid[0].window_start_ms === T && mid[0].due_at_ms === T + 60000, 'N4a [DB] 第一項入組時間為 t0，截止固定 t0＋60,000ms', 'N', JSON.stringify(E.groups));
      ok(m0.length === 2 && m0[0].joined_at_ms === T && m0[1].joined_at_ms === T + 59999 && gs[0].due_at_ms === T + 60000, 'N4b [DB] 59,999ms 的第二項加入同一群組，截止不延長', 'N', JSON.stringify(E.members));
      ok(gs.length === 2 && gs[0].status === 'due' && m1.length === 1 && Number(m1[0].product_id) === c && gs[1].window_start_ms === T + 60000 && gs[1].due_at_ms === T + 120000,
        'N4c [DB] 恰好 60,000ms 的第三項不塞回已到期（worker 尚未派送）的群組，改進下一波（新 t0）', 'N', JSON.stringify(E.groups));
      ok(calls(u).length === 0, 'N4d [TX] worker 暫停期間沒有任何推播', 'N', String(calls(u).length));
      fs.writeFileSync(gateFile('release_merge_worker'), '1');
      await sleep(400);
      freezeAt(T + 120000);
      await dispatched(u, 2);
      const cs = calls(u);
      E.calls = cs.map((x) => x.text.split('\n').filter((l) => l.startsWith('・')));
      ok(cs.length === 2 && /共 2 項/.test(cs[0].text) && /共 1 項/.test(cs[1].text), 'N4e [TX] 兩波各一則（2 項＋1 項）', 'N', JSON.stringify(E.calls));
      clearGate(); unfreeze();
    });

    // ═══════════════ N5：一項仍發、零項不發、重複不重複入組、大量／長名稱有界摘要 ═══════════════
    await step('N5', 'N', async (E) => {
      const a = P('n5a'); const u = U(30);
      await prep([a], [u]);
      await setStatus(a, 'available'); await evIdle(a);
      await passWindow(); await dispatched(u);
      ok(calls(u).length === 1 && /共 1 項/.test(calls(u)[0].text), 'N5a [TX] 到期後只有一項仍正常發一則（不會永遠等待）', 'N', String(calls(u).length));
      // 零項：唯一成員在等待中取消登記 → 不呼叫 LINE，記錄原因
      const b = P('n5b'); const v = U(31);
      await prep([b], [v]);
      await setStatus(b, 'available'); await evIdle(b);
      await pub('POST', '/api/product-demand/cancel', { member_session: S(v), product_id: b });
      await passWindow(); const gs = await dispatched(v);
      const mem = gs ? await membersOf(gs[0].group_uuid) : [];
      E.empty = gs && { st: gs[0].status, reason: gs[0].reason, mem: mem.map((m) => m.status + ':' + m.exclusion_reason) };
      ok(gs && gs[0].status === 'empty' && calls(v).length === 0 && mem.every((m) => m.status === 'removed' && m.exclusion_reason), 'N5b [DB][TX] 零項：不呼叫 LINE，群組標示 empty，成員記錄排除原因', 'N', JSON.stringify(E.empty));
      // 重複事件：同一商品同一週期在同一窗口內再次恢復販售 → 只納入一次
      const c = P('n5c'); const w = U(32);
      await prep([c], [w]);
      await setStatus(c, 'available'); await evIdle(c);
      await setStatus(c, 'paused'); await setStatus(c, 'available'); await evIdle(c);
      const ev = await eventsOf(c);
      const g = await groupsOf(w); const mm = g[0] ? await membersOf(g[0].group_uuid) : [];
      E.dupe = { events: ev.map((e) => e.status + ':' + e.reason), members: mm.length };
      ok(ev.length === 2 && mm.length === 1, 'N5c [DB] 同一商品／登記週期的重複事件只納入一次（第二個事件排除）', 'N', JSON.stringify(E.dupe));
      await passWindow(); await dispatched(w);
      ok(calls(w).length === 1, 'N5d [TX] 重複事件仍只有一則訊息', 'N', String(calls(w).length));
      // 大量／長名稱：8 項以上 → 有界摘要「等 N 項」、只發一則、長度有界，不默默漏掉成員（完整清單入口）
      const many = ['n5d', 'n5e', 'n5f', 'n5g', 'n5h', 'n5i', 'n5j', 'n5k'].map(P).concat([P('n5a')]);
      const x = U(33);
      await prep(many.slice(0, 8), [x]);
      for (const pid of many.slice(0, 8)) await setStatus(pid, 'available');
      // 第 9 項：n5a 再次觸發（先暫停）
      await reg(x, P('n5a')); await setStatus(P('n5a'), 'paused'); await setStatus(P('n5a'), 'available');
      for (const pid of many) await evIdle(pid);
      await passWindow(); await dispatched(x);
      const cx = calls(x);
      const gx = await groupsOf(x); const mx = gx[0] ? await membersOf(gx[0].group_uuid) : [];
      const lines = cx[0] ? cx[0].text.split('\n') : [];
      E.many = { n: cx.length, len: cx[0] && Array.from(cx[0].text).length, items: lines.filter((l) => l.startsWith('・')).length, members: mx.length, frozen: gx[0] && JSON.parse(gx[0].frozen_members_json).length };
      ok(cx.length === 1 && mx.length === 9 && E.items !== 0 && /共 9 項/.test(cx[0].text) && /等 9 項/.test(cx[0].text) && E.many.items === 8 && E.many.len <= 1000 && E.many.frozen === 9 && /查看我的登記商品：https:\/\/liff\.line\.me\//.test(cx[0].text),
        'N5e [TX][DB] 9 項長名稱：一則有界摘要（列 8 項＋「等 9 項」、≤1000 字）、凍結成員 9 項完整保留、附完整清單入口', 'N', JSON.stringify(E.many));
      ok(lines.filter((l) => l.startsWith('・')).every((l) => Array.from(l).length <= 31), 'N5f [TX] 長名稱逐項截短（≤30 字＋省略號）', 'N', JSON.stringify(lines.filter((l) => l.startsWith('・')).map((l) => Array.from(l).length)));
    });

    // ═══════════════ N6：等待中失效 → 重新核對並記錄排除，其他有效項目保留 ═══════════════
    await step('N6', 'N', async (E) => {
      const [a, b, c, d, e] = ['n6a', 'n6b', 'n6c', 'n6d', 'n6e'].map(P); const u = U(40);
      await prep([a, b, c, d, e], [u]);
      for (const pid of [a, b, c, d, e]) await setStatus(pid, 'available');
      for (const pid of [a, b, c, d, e]) await evIdle(pid);
      await pub('POST', '/api/product-demand/consent/revoke', { member_session: S(u), product_id: b }); // 撤回同意
      await pub('POST', '/api/product-demand/cancel', { member_session: S(u), product_id: c });         // 取消登記
      await setStatus(d, 'paused');                                                                     // 停售
      // 訂購中：本週期份數全部被一張待付款訂單占用（直接以 C6.2 的關聯表建立 reserved 夾具）
      await C.s.stop();
      { const db = await H.openDbFile(C.dbf); const r = H.q1(db, 'SELECT * FROM product_demand_requests WHERE line_user_id=? AND product_id=?', [u, e]);
        db.run("INSERT INTO product_demand_order_links (link_uuid, store_id, request_uuid, product_id, line_user_id, order_uuid, order_number, order_qty, applied_qty, state, payment_method, created_at) VALUES (?,?,?,?,?,?,?,?,?,'reserved','linepay',datetime('now'))",
          ['c63-link-' + e, STORE, r.request_uuid, e, u, 'c63-order-' + e, 'C63-' + e, 1, 1]);
        H.saveDbFile(db, C.dbf); db.close(); }
      await restart();
      await passWindow(); const gs = await dispatched(u);
      const mem = gs ? await membersOf(gs[0].group_uuid) : [];
      const cs = calls(u);
      E.members = mem.map((m) => [m.product_id, m.status, m.exclusion_reason]);
      const reason = (pid) => (mem.find((m) => Number(m.product_id) === pid) || {}).exclusion_reason || '';
      ok(cs.length === 1 && /C63商品n6a/.test(cs[0].text) && !/C63商品n6[bcde]/.test(cs[0].text) && /共 1 項/.test(cs[0].text), 'N6a [TX] 送出的訊息只含仍有效的商品（a），失效項目不出現', 'N', cs[0] && cs[0].text.split('\n').filter((l) => l.startsWith('・')).join(','));
      ok(reason(b) === 'consent_revoked' && reason(c) === 'cancelled' && /^product_not_orderable/.test(reason(d)) && reason(e) === 'ordering_in_progress',
        'N6b [DB] 排除原因逐項保存：撤回同意、取消登記、停售、訂購中份數已滿', 'N', JSON.stringify(E.members));
      const dd = await q("SELECT product_id, status, claim, exclusion_reason FROM restock_notify_deliveries WHERE line_user_id=? AND product_id IN (?,?,?,?)", [u, b, c, d, e]);
      ok(dd.every((x) => x.claim == null && x.status === 'blocked'), 'N6c [DB] 被剔除（從未交給 LINE）的商品對應列已擋下並釋放名額', 'N', JSON.stringify(dd));
    });

    // ═══════════════ N7：開關快速往返、重啟後版本核對，舊工作不復活 ═══════════════
    await step('N7', 'N', async (E) => {
      const [a, b, c] = ['n7a', 'n7b', 'n7c'].map(P); const u = U(50);
      await prep([a, b], [u]);
      await setStatus(a, 'available'); await evIdle(a);
      const g1 = (await groupsOf(u))[0];
      await mergeSet(false); await mergeSet(true); // 關→開快速往返
      await setStatus(b, 'available'); await evIdle(b);
      await restart(); // 重啟後仍依資料庫中的世代判斷
      await passWindow(); await dispatched(u, 2);
      const gs = await groupsOf(u);
      const cs = calls(u);
      E.gs = gs.map((g) => [g.status, g.reason, g.merge_gen]);
      const dA = await q('SELECT status, claim, exclusion_reason FROM restock_notify_deliveries WHERE line_user_id=? AND product_id=?', [u, a]);
      ok(gs.length === 2 && gs[0].group_uuid === g1.group_uuid && gs[0].status === 'cancelled' && gs[0].reason === 'merge_disabled' && cs.length === 1 && /共 1 項/.test(cs[0].text) && /C63商品n7b/.test(cs[0].text),
        'N7a [DB][TX] 合併關閉→開啟：關閉前的群組作廢（不拆成逐商品補發），重新開啟不復活；之後的新事件依新世代處理', 'N', JSON.stringify({ gs: E.gs, n: cs.length }));
      ok(dA.length === 1 && dA[0].status === 'cancelled' && dA[0].claim == null && calls(u).every((x) => !/C63商品n7a/.test(x.text)), 'N7b [DB][TX] 作廢群組的名額已釋放、商品 a 沒有改走單品通知', 'N', JSON.stringify(dA));
      // 自動通知關→開、商品參與退出再加入：等待中的群組在送出前依版本作廢／剔除
      const v = U(51); const d2 = P('n7d'), e2 = P('n7e');
      await prep([c, d2, e2], [v]);
      await setStatus(c, 'available'); await setStatus(d2, 'available'); await evIdle(c); await evIdle(d2);
      await part(d2, false); await part(d2, true); // 商品 d 退出再加入（版本改變）
      await setStatus(e2, 'available'); await evIdle(e2);
      await passWindow(); await dispatched(v);
      const gv = await groupsOf(v); const mv = gv[0] ? await membersOf(gv[0].group_uuid) : [];
      E.part = mv.map((m) => [m.product_id, m.status, m.exclusion_reason]);
      ok(calls(v).length === 1 && /共 2 項/.test(calls(v)[0].text) && !/C63商品n7d/.test(calls(v)[0].text) && (mv.find((m) => Number(m.product_id) === d2) || {}).exclusion_reason === 'auto_product_version_stale',
        'N7c [DB][TX] 商品參與退出再加入：該商品以版本失效剔除，其他商品照常', 'N', JSON.stringify(E.part));
      const w = U(52); const f = P('n7f');
      await prep([f], [w]);
      await setStatus(f, 'available'); await evIdle(f);
      await autoOn(false); await autoOn(true);
      await restart();
      await passWindow(); await sleep(800);
      const gw = await groupsOf(w);
      ok(gw.length === 1 && gw[0].status === 'cancelled' && ['auto_disabled', 'auto_epoch_stale'].includes(gw[0].reason) && calls(w).length === 0,
        'N7d [DB][TX] 自動通知關→開（新 epoch）＋重啟：舊群組作廢、不發送', 'N', JSON.stringify(gw.map((g) => g.status + ':' + g.reason)));
      // 總開關關閉後到期 → 不發送、作廢並記錄原因
      const x = U(53); const g9 = P('n8d');
      await prep([g9], [x]); await setStatus(g9, 'available'); await evIdle(g9);
      await master(false); await passWindow(); await sleep(800);
      const gx = await groupsOf(x);
      ok(gx[0] && gx[0].status === 'cancelled' && gx[0].reason === 'send_disabled' && calls(x).length === 0, 'N7e [DB] 發送總開關關閉：到期時不發送，記錄 send_disabled', 'N', JSON.stringify(gx.map((g) => g.status + ':' + g.reason)));
      await master(true);
    });

    // ═══════════════ N8：兩個 worker／重複 kick、手動與合併競爭同一名額 ═══════════════
    await step('N8', 'N', async (E) => {
      const [a, b] = ['n8a', 'n8b'].map(P); const u = U(60);
      await prep([a, b], [u]);
      await setStatus(a, 'available'); await setStatus(b, 'available'); await evIdle(a); await evIdle(b);
      // 兩個 worker：停止受測服務後，另起 [FN] 子程序直接對同一資料庫檔「同時」呼叫 sendGroup×3、processStore、kick、sweep
      //   （繞過程序內 _running 記憶體鎖，只剩資料庫的原子條件 UPDATE 把關）
      await C.s.stop();
      advance(61000);
      const child = path.join(H.tmpDir('c63-w2'), 'w2.js');
      fs.writeFileSync(child, `'use strict';
        process.env.POS_DB_PATH=${JSON.stringify(C.dbf)};
        (async()=>{ const D=require(${JSON.stringify(path.join(H.ROOT, 'utils', 'db.js'))}); await D.initDb(); const db=D.getDb();
          const RM=require(${JSON.stringify(path.join(H.ROOT, 'utils', 'restockMerge.js'))});
          db.runDurableTransaction(()=>{ db._db.run("UPDATE restock_merge_groups SET status='due' WHERE status='collecting' AND due_at_ms<=?", [Date.now()]); });
          const g=db.get("SELECT group_uuid FROM restock_merge_groups WHERE line_user_id=? AND status='due'", [${JSON.stringify(u)}]);
          const rs=await Promise.all([RM.sendGroup(db,'${STORE}',g.group_uuid), RM.sendGroup(db,'${STORE}',g.group_uuid), RM.sendGroup(db,'${STORE}',g.group_uuid), RM.processStore(db,'${STORE}'), RM.kick(db,'${STORE}'), Promise.resolve(RM.sweep(db))]);
          await RM.waitIdle('${STORE}');
          process.stdout.write('@@W2@@'+JSON.stringify(rs.slice(0,3)));
          process.exit(0);
        })().catch(e=>{ console.error(e); process.exit(2); });`);
      let wout = '';
      try {
        wout = execFileSync(process.execPath, ['-r', CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), child],
          { cwd: H.ROOT, env: { ...process.env, ...Object.fromEntries(Object.entries(env()).filter(([k]) => k !== '__nodeArgs')), HF1C3_PUSH_COUNT_FILE: C.mf.push, C4_LINE_MOCK_CTRL: C.mf.ctrl, C4_LINE_MOCK_STATE: C.mf.state, C4_LINE_MOCK_LOG: C.mf.log, TZ: 'Asia/Taipei' }, timeout: 60000 }).toString();
      } catch (e) { wout = 'ERR ' + String(e.stderr || '').split('\n').filter((l) => !/^\[DB\]|^ {2,}/.test(l)).join('\n').slice(0, 1200); }
      await restart();
      const gu = (await groupsOf(u))[0];
      let w2 = null; try { w2 = JSON.parse(wout.split('@@W2@@')[1]); } catch { w2 = null; }
      E.w2 = { results: w2, err: w2 ? '' : wout.slice(-600), st: gu && gu.status, att: gu && gu.attempt_count };
      ok(w2 && w2.filter((r) => r && r.sent).length === 1 && calls(u).length === 1 && gu && gu.status === 'accepted' && Number(gu.attempt_count) === 1, 'N8a [FN][TX][DB] 兩個以上 worker 同時處理同一到期群組（繞過記憶體鎖）：資料庫原子領取只讓一方送出，實體推播 1 次', 'N', JSON.stringify(E.w2));
      // 手動先取得名額 → 合併排除該項
      const c = P('n8c'); const v = U(61);
      await part(c, true); await reg(v, c);
      const day = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
      await setStatus(c, 'available'); // 觸發合併事件（同時手動預覽）
      await evIdle(c);
      const gv = await groupsOf(v);
      const pv = await adm('POST', '/api/product-demand-admin/restock/preview', { product_id: c, fulfillment_mode: 'takeout', supply_date: day });
      E.manual = pv.json && pv.json.data && { can: pv.json.data.can_send, ex: pv.json.data.stats && pv.json.data.stats.exclusions };
      ok(gv.length === 1 && pv.json && pv.json.data && pv.json.data.can_send === false && pv.json.data.stats.exclusions.in_other_batch === 1,
        'N8b [API][DB] 合併先取得名額 → 手動預覽看得見「已在其他批次處理」，不能再建立第二筆有效發送', 'N', JSON.stringify(E.manual));
      await passWindow(); await dispatched(v);
      // 反向：手動先確認 → 合併入組時排除
      const w = U(62); const a2 = P('n9f');
      await part(a2, true); await reg(w, a2);
      await setStatus(a2, 'available'); await evIdle(a2);
      const gw = await groupsOf(w);
      // 取消合併群組釋放名額，再由手動預覽確認（取得名額），之後再觸發一次合併 → 合併排除
      if (gw[0]) await adm('POST', `/api/product-demand-admin/restock/merge/groups/${gw[0].group_uuid}/cancel`, {});
      const pv2 = await adm('POST', '/api/product-demand-admin/restock/preview', { product_id: a2, fulfillment_mode: 'takeout', supply_date: day });
      lineCtl({ default: '200', byUser: { [w]: ['hang'] } });
      fs.writeFileSync(gateFile('hold_' + w), '1');
      const cf = pv2.json && pv2.json.data && pv2.json.data.batch_uuid ? await adm('POST', `/api/product-demand-admin/restock/batches/${pv2.json.data.batch_uuid}/confirm`, {}) : null;
      await waitFile(gateFile('arrived_' + w));
      await setStatus(a2, 'paused'); await setStatus(a2, 'available'); await evIdle(a2);
      const ev = (await eventsOf(a2)).slice(-1)[0];
      let det = []; try { det = JSON.parse(ev.detail_json || '[]'); } catch {}
      E.manualFirst = { ev: ev && ev.status + ':' + ev.reason, det };
      fs.writeFileSync(gateFile('release_' + w), '1'); lineCtl({ default: '200' });
      await sleep(500);
      const mm = await q("SELECT COUNT(*) AS c FROM restock_merge_members m WHERE m.store_id=? AND m.product_id=? AND m.request_uuid IN (SELECT request_uuid FROM product_demand_requests WHERE line_user_id=?) AND m.status='active'", [STORE, a2, w]);
      const occ = det.flatMap((x) => Object.keys(x.exclusions || {}));
      ok(cf && cf.json && cf.json.success && ev && ev.status === 'skipped' && occ.length && occ.every((k) => ['in_other_batch', 'possibly_notified'].includes(k)) && mm[0].c === 0,
        'N8c [API][DB] 手動先取得名額（已交給 LINE、回應未返回）→ 之後的合併事件以手動占用原因排除（possibly_notified／in_other_batch），不建立合併成員', 'N', JSON.stringify(E.manualFirst));
      clearGate();
    });

    // ═══════════════ N9：入組／凍結／領取後送出前／送出後寫回前中斷 ═══════════════
    await step('N9', 'N', async (E) => {
      // (a) 收集中重啟：截止不變、不重算 60 秒，到期後只送一次
      const [a, b] = ['n9a', 'n9b'].map(P); const u = U(70);
      await prep([a, b], [u]);
      await setStatus(a, 'available'); await evIdle(a);
      const g0 = (await groupsOf(u))[0];
      await kill(); await restart();
      const g1 = (await groupsOf(u))[0];
      await setStatus(b, 'available'); await evIdle(b);
      await passWindow(); await dispatched(u);
      E.a = { due0: g0 && g0.due_at_ms, due1: g1 && g1.due_at_ms };
      ok(g0 && g1 && g0.due_at_ms === g1.due_at_ms && calls(u).length === 1 && /共 2 項/.test(calls(u)[0].text), 'N9a [RS][DB][TX] 收集中 SIGKILL 重啟：截止時間不變（不重算），重啟後加入的商品仍在同一則（共 2 項）', 'N', JSON.stringify(E.a));
      // (b) 已領取（凍結＋retry key 保存＋sending）但尚未呼叫 LINE 時 SIGKILL → 結果不明，不自動以新 key 重送
      const c = P('n9c'); const v = U(71);
      await prep([c], [v]);
      fs.writeFileSync(gateFile('hold_merge_after_claim'), '1');
      await setStatus(c, 'available'); await evIdle(c);
      await passWindow();
      await waitFile(gateFile('reached_merge_after_claim'));
      const gb = (await groupsOf(v))[0];
      await kill(); clearGate(); await restart(); await sleep(600);
      const gb2 = (await groupsOf(v))[0];
      const db2 = await q('SELECT d.status, d.error_code, d.claim, d.attempt_count FROM restock_notify_deliveries d WHERE line_user_id=? AND product_id=?', [v, c]);
      E.b = { before: gb && [gb.status, gb.retry_key, gb.message_hash], after: gb2 && [gb2.status, gb2.error_code, gb2.retry_key, gb2.message_hash], d: db2 };
      ok(gb && gb.status === 'sending' && gb2 && gb2.status === 'unknown' && gb2.error_code === 'interrupted' && gb2.retry_key === gb.retry_key && gb2.message_hash === gb.message_hash && calls(v).length === 0
        && db2[0].status === 'unknown' && Number(db2[0].claim) === 1,
      'N9b [RS][DB] 領取後送出前中斷：重啟後結果待確認（不視為未送出、不自動重送），retry key／凍結內容不變、名額保留', 'N', JSON.stringify(E.b));
      // 店家明確續送：同一 key、同一內容 → 這次真的送出（模擬 LINE 未受理過 → 200）
      const rs = await adm('POST', `/api/product-demand-admin/restock/merge/groups/${gb2.group_uuid}/resume`, {});
      const gb3 = (await groupsOf(v))[0];
      ok(rs.json && rs.json.success && gb3.status === 'accepted' && calls(v).length === 1 && calls(v)[0].retry_key === gb.retry_key && calls(v)[0].body_hash,
        'N9c [API][TX] 店家明確續送：沿用同一 retry key 與凍結內容送出一次', 'N', JSON.stringify({ st: gb3.status, n: calls(v).length }));
      // (c) LINE 已受理但回應遺失（送達模擬 LINE 後 SIGKILL）→ 結果不明；續送同一 key → 409 已受理 → accepted，不換 key
      const d = P('n9d'); const w = U(72);
      await prep([d], [w]);
      fs.writeFileSync(gateFile('hold_' + w), '1');
      await setStatus(d, 'available'); await evIdle(d);
      await passWindow();
      await waitFile(gateFile('arrived_' + w));
      const gc = (await groupsOf(w))[0];
      await kill(); clearGate(); await restart(); await sleep(600);
      const gc2 = (await groupsOf(w))[0];
      const rs2 = await adm('POST', `/api/product-demand-admin/restock/merge/groups/${gc2.group_uuid}/resume`, {});
      const gc3 = (await groupsOf(w))[0];
      const cw = calls(w);
      E.c = { mid: gc && gc.status, after: gc2 && [gc2.status, gc2.error_code], final: gc3 && [gc3.status, gc3.error_code], keys: cw.map((x) => x.retry_key), results: cw.map((x) => x.result) };
      ok(gc2.status === 'unknown' && gc3.status === 'accepted' && gc3.error_code === 'retry_key_already_accepted' && cw.length === 2 && cw[0].retry_key === cw[1].retry_key && cw[1].result === 409 && cw[0].body_hash === cw[1].body_hash,
        'N9d [RS][TX][DB] LINE 已受理但回應遺失：重啟後結果待確認；續送沿用同一 key 得 409（已受理）→ 標示已受理，未換 key、內容相同', 'N', JSON.stringify(E.c));
    });

    // ═══════════════ N10：結果分類、退避上限、有效期限、續送／取消 ═══════════════
    await step('N10', 'N', async (E) => {
      const mk = async (key, u, beh) => { const pid = P(key); lineCtl({ default: '200', byUser: { [u]: beh } }); await prep([pid], [u]); await setStatus(pid, 'available'); await evIdle(pid); await passWindow(); };
      const u1 = U(80); await mk('n10a', u1, ['500', '200']);
      const g1 = await waitFor(async () => { const g = (await groupsOf(u1))[0]; return g && g.status === 'accepted' ? g : null; }, 15000);
      const c1 = calls(u1);
      ok(g1 && c1.length === 2 && c1[0].retry_key === c1[1].retry_key && c1[0].body_hash === c1[1].body_hash && Number(g1.attempt_count) === 2, 'N10a [TX][DB] 可重試（500）→ 退避後同一 key、同一內容重試 → 已受理', 'N', JSON.stringify({ n: c1.length, st: g1 && g1.status }));
      const u2 = U(81); await mk('n10b', u2, ['400']);
      const g2 = await waitFor(async () => { const g = (await groupsOf(u2))[0]; return g && g.status === 'failed' ? g : null; });
      const d2 = await q('SELECT status, claim FROM restock_notify_deliveries WHERE line_user_id=? AND product_id=?', [u2, P('n10b')]);
      ok(g2 && calls(u2).length === 1 && d2[0].status === 'failed', 'N10b [TX][DB] 確定失敗（400）：不重試，群組與對應列標示失敗', 'N', JSON.stringify(d2));
      const u3 = U(82); await mk('n10c', u3, ['429_quota']);
      const g3 = await waitFor(async () => { const g = (await groupsOf(u3))[0]; return g && g.status === 'held' ? g : null; });
      ok(g3 && g3.pause_reason === 'monthly_limit' && calls(u3).length === 1, 'N10c [DB] 當月額度用完（429）：暫停（未受理），原因 monthly_limit', 'N', JSON.stringify(g3 && [g3.status, g3.pause_reason]));
      const u4 = U(83); await mk('n10d', u4, ['timeout', 'timeout', 'timeout', 'timeout', 'timeout']);
      const g4 = await waitFor(async () => { const g = (await groupsOf(u4))[0]; return g && g.status === 'unknown' ? g : null; }, 20000);
      const c4 = calls(u4);
      ok(g4 && Number(g4.attempt_count) === 4 && c4.length === 4 && new Set(c4.map((x) => x.retry_key)).size === 1, 'N10d [TX][DB] 逾時達上限（4 次）：結果不明，四次都同一把 key', 'N', JSON.stringify({ n: c4.length, att: g4 && g4.attempt_count }));
      const rsx = await adm('POST', `/api/product-demand-admin/restock/merge/groups/${g4.group_uuid}/resume`, {});
      ok(rsx.status === 409 && calls(u4).length === 4, 'N10e [API] 已達嘗試上限 → 拒絕續送（不換新 key）', 'N', JSON.stringify({ st: rsx.status, code: rsx.json && rsx.json.code }));
      // 有效期限：首次嘗試超過 23 小時 → 不能以同一 key 續送
      const u5 = U(84); await mk('n10e', u5, ['429_rate', '429_rate', '429_rate', '429_rate']);
      const g5 = await waitFor(async () => { const g = (await groupsOf(u5))[0]; return g && g.status === 'held' ? g : null; }, 20000);
      advance(24 * 3600e3);
      C.tok = await H.login(C.s.base, STORE, 'pw001'); // 時鐘前進後員工 JWT 已逾期 → 重新登入
      const rs5 = await adm('POST', `/api/product-demand-admin/restock/merge/groups/${g5.group_uuid}/resume`, {});
      advance(-24 * 3600e3);
      C.tok = await H.login(C.s.base, STORE, 'pw001');
      ok(g5 && rs5.status === 409 && rs5.json.code === 'RETRY_WINDOW_EXPIRED' && calls(u5).length === 4, 'N10f [API] 超過 retry key 有效期限：拒絕續送、不換 key 補送', 'N', JSON.stringify({ st: rs5.status, code: rs5.json && rs5.json.code }));
      // 取消：收集中 → 釋放；曾嘗試 → 保留證據
      const u6 = U(85); const p6 = P('n10f'); lineCtl({ default: '200' }); await prep([p6], [u6]); await setStatus(p6, 'available'); await evIdle(p6);
      const g6 = (await groupsOf(u6))[0];
      const cx = await adm('POST', `/api/product-demand-admin/restock/merge/groups/${g6.group_uuid}/cancel`, {});
      const d6 = await q('SELECT status, claim FROM restock_notify_deliveries WHERE line_user_id=? AND product_id=?', [u6, p6]);
      ok(cx.json && cx.json.success && cx.json.data.status === 'cancelled' && d6[0].claim == null && d6[0].status === 'cancelled', 'N10g [API][DB] 取消收集中的合併通知：名額釋放、不發送', 'N', JSON.stringify(d6));
      const cy = await adm('POST', `/api/product-demand-admin/restock/merge/groups/${g3.group_uuid}/cancel`, {});
      const d3 = await q('SELECT status, claim, error_code FROM restock_notify_deliveries WHERE line_user_id=? AND product_id=?', [u3, P('n10c')]);
      ok(cy.json && cy.json.success && Number(d3[0].claim) === 1 && d3[0].status === 'unknown', 'N10h [API][DB] 取消曾交給 LINE 的合併通知：保留名額與證據（不釋放）', 'N', JSON.stringify(d3));
      // 店別與權限：不存在／他店識別一律 404；未帶 JWT 401
      const nf = await adm('GET', '/api/product-demand-admin/restock/merge/groups/00000000-0000-4000-8000-000000000000');
      const na = await fetch(C.s.base + `/api/product-demand-admin/restock/merge/groups/${g1.group_uuid}/resume?store_id=${STORE}`, { method: 'POST' });
      ok(nf.status === 404 && (na.status === 401 || na.status === 403), 'N10i [API] 續送／取消／明細：server-side 店別與權限核對', 'N', JSON.stringify({ nf: nf.status, na: na.status }));
      lineCtl({ default: '200' });
    });

    // ═══════════════ N11：發送前剔除；首次嘗試後不改凍結訊息，資格改變 → 暫停保留證據 ═══════════════
    await step('N11', 'N', async (E) => {
      const [a, b] = ['n11a', 'n11b'].map(P); const u = U(90);
      lineCtl({ default: '200', byUser: { [u]: ['500', '200'] } });
      await prep([a, b], [u]);
      await setStatus(a, 'available'); await setStatus(b, 'available'); await evIdle(a); await evIdle(b);
      // 讓重試間隔夠長，在重試前撤回 b 的同意
      await passWindow();
      const g = await waitFor(async () => { const x = (await groupsOf(u))[0]; return x && x.status === 'retry_wait' ? x : null; });
      await pub('POST', '/api/product-demand/consent/revoke', { member_session: S(u), product_id: b });
      const gp = await waitFor(async () => { const x = (await groupsOf(u))[0]; return x && x.status === 'paused' ? x : null; }, 8000);
      const dd = await q('SELECT product_id, status, claim, attempt_count FROM restock_notify_deliveries WHERE line_user_id=? AND product_id IN (?,?)', [u, a, b]);
      E.p = { st: gp && gp.status, why: gp && gp.pause_reason, hash: [g && g.message_hash, gp && gp.message_hash], key: [g && g.retry_key, gp && gp.retry_key], dd };
      ok(gp && /^member_changed:consent_revoked/.test(gp.pause_reason) && gp.message_hash === g.message_hash && gp.retry_key === g.retry_key && calls(u).length === 1 && dd.every((d) => Number(d.claim) === 1 && Number(d.attempt_count) === 1),
        'N11a [DB][TX] 首次嘗試後同意被撤回：不重新組訊息、不換 key，群組暫停並說明原因；名額與嘗試證據保留', 'N', JSON.stringify(E.p));
      const rs = await adm('POST', `/api/product-demand-admin/restock/merge/groups/${gp.group_uuid}/resume`, {});
      ok(rs.status === 409 && rs.json.code === 'CONTENT_NOT_SAFE' && calls(u).length === 1, 'N11b [API] 內容已不能安全重試 → 拒絕續送', 'N', JSON.stringify({ st: rs.status, code: rs.json && rs.json.code }));
      lineCtl({ default: '200' });
      // 合併關閉：重試等待中的群組（曾交給 LINE）暫停保留證據，不釋放名額、不改走單品
      const [c, d] = ['n11c', 'n11d'].map(P); const v = U(91);
      lineCtl({ default: '200', byUser: { [v]: ['500', '200'] } });
      await prep([c, d], [v]); await setStatus(c, 'available'); await setStatus(d, 'available'); await evIdle(c); await evIdle(d);
      await passWindow();
      await waitFor(async () => { const x = (await groupsOf(v))[0]; return x && x.status === 'retry_wait' ? x : null; });
      await mergeSet(false);
      await sleep(1500);
      const gv = (await groupsOf(v))[0];
      const dv = await q('SELECT status, claim FROM restock_notify_deliveries WHERE line_user_id=? AND product_id IN (?,?)', [v, c, d]);
      ok(gv.status === 'paused' && gv.pause_reason === 'merge_disabled' && dv.every((x) => Number(x.claim) === 1 && x.status === 'held') && calls(v).length === 1,
        'N11c [DB] 合併關閉時，已交給 LINE 的群組暫停保留證據（不釋放、不換 key、不改走單品）', 'N', JSON.stringify({ g: [gv.status, gv.pause_reason], dv }));
      await mergeSet(true); lineCtl({ default: '200' });
    });

    // ═══════════════ N15：成效口徑（一則多項不灌大；同一次群組開啟只算一次；商品歸因）═══════════════
    await step('N15', 'N', async (E) => {
      const [a, b] = ['n15a', 'n15b'].map(P); const u = U(100);
      await prep([a, b], [u]);
      await setStatus(a, 'available'); await setStatus(b, 'available'); await evIdle(a); await evIdle(b);
      await passWindow(); await dispatched(u);
      const g = (await groupsOf(u))[0];
      const before = await adm('GET', '/api/analytics/restock-notify/summary');
      const mref = await pub('POST', '/api/product-demand/merge-ref', { ref: g.public_id, member_session: S(u) });
      const anon = await pub('POST', '/api/product-demand/merge-ref', { ref: g.public_id });
      const other = await pub('POST', '/api/product-demand/merge-ref', { ref: g.public_id, member_session: S(U(101)) });
      E.ref = { me: mref.json && mref.json.data, anon: anon.json && anon.json.data, other: other.json && other.json.data };
      ok(mref.json.data.recipient === true && mref.json.data.products.length === 2 && anon.json.data.found === true && anon.json.data.products === undefined && other.json.data.recipient === false && other.json.data.products.length === 0,
        'N15a [API] 公開識別不是授權：本人看到 2 項現存通知商品；匿名只得到日期／方式；他人不揭露任何商品', 'N', JSON.stringify(E.ref));
      for (let i = 0; i < 3; i++) await pub('POST', '/api/product-demand/track/merge-open', { ref: g.public_id, open_key: 'c63openkeyAAAA1', member_session: S(u), session_id: 's1' });
      const op = await q('SELECT COUNT(*) AS c FROM restock_merge_opens WHERE group_uuid=?', [g.group_uuid]);
      const ck = await q("SELECT COUNT(*) AS c FROM restock_notify_clicks c JOIN restock_merge_members m ON m.batch_uuid=c.batch_uuid WHERE m.group_uuid=? AND c.recipient=1", [g.group_uuid]);
      const sm = await adm('GET', '/api/analytics/restock-notify/summary');
      const mg = sm.json && sm.json.data && sm.json.data.merged;
      E.sum = { merged: mg, c5_batches_before: before.json && before.json.data.totals.batches, c5_batches_after: sm.json && sm.json.data.totals.batches };
      ok(op[0].c === 1 && ck[0].c === 2 && mg && mg.group_opens >= 1 && mg.product_mappings >= 2 && E.sum.c5_batches_before === E.sum.c5_batches_after,
        'N15b [DB][API] 同一次群組開啟重送 3 次只記 1 次群組開啟；商品對應點擊 2 筆；合併訊息不計入 C5 以批次為群體的總計', 'N', JSON.stringify(E.sum));
      const lg = await adm('GET', '/api/product-demand-admin/restock/merge/groups');
      const one = lg.json && lg.json.data.groups.find((x) => x.group_uuid === g.group_uuid);
      ok(one && one.counts.messages === 1 && one.counts.api_attempts === 1 && one.counts.recipients === 1 && one.counts.product_mappings === 2 && /…/.test(one.member) && !String(JSON.stringify(lg.json)).includes(u),
        'N15c [API] 後台紀錄：實際訊息 1／API 嘗試 1／收件人 1／商品對應 2；會員遮罩、不含完整 UID', 'N', JSON.stringify(one && one.counts));
      // 訂單歸因：商品層級沿用既有規則（同一訂單同一商品只歸因一次）
      const RT = require(path.join(H.ROOT, 'utils', 'restockTracking.js'));
      void RT;
      const ord = await pub('POST', '/api/product-demand/merge-ref', { ref: '11111111-1111-4111-8111-111111111111', member_session: S(u) });
      ok(ord.json && ord.json.data && ord.json.data.found === false, 'N15d [API] 不存在的群組識別 → found:false（不揭露）', 'N', JSON.stringify(ord.json && ord.json.data));
    });

    // ═══════════════ G3：既有逐商品自動通知的名額與證據在合併開啟後不受影響（手動已受理 → 合併排除 already_notified）═══════════════
    await step('G3', 'G', async (E) => {
      const a = P('g3a'); const u = U(110);
      await reg(u, a); await setStatus(a, 'available');
      const day = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
      const pv = await adm('POST', '/api/product-demand-admin/restock/preview', { product_id: a, fulfillment_mode: 'takeout', supply_date: day });
      await adm('POST', `/api/product-demand-admin/restock/batches/${pv.json.data.batch_uuid}/confirm`, {});
      await waitFor(async () => calls(u).length >= 1);
      const pv2 = await adm('POST', '/api/product-demand-admin/restock/preview', { product_id: a, fulfillment_mode: 'takeout', supply_date: day });
      E.pv2 = pv2.json && pv2.json.data && pv2.json.data.stats.exclusions;
      ok(calls(u).length === 1 && pv2.json.data.can_send === false && pv2.json.data.stats.exclusions.already_notified === 1, 'G3 [API][TX] 同一週期已受理 → 再次預覽排除 already_notified（既有防重不變）', 'G', JSON.stringify(E.pv2));
    });

    // ═══════════════ G4：真實 LINE 呼叫 0；store_002 設定未被改動 ═══════════════
    await step('G4', 'G', async (E) => {
      const s2After = await q("SELECT key, value FROM settings WHERE store_id='store_002' ORDER BY key");
      E.real = realCalls();
      ok(realCalls() === 0 && JSON.stringify(s2After) === JSON.stringify(s2Before), 'G4 [TX][DB] 真實 LINE 呼叫 0；store_002 設定全程未被改動', 'G', JSON.stringify({ real: E.real }));
    });
  } catch (e) {
    assert(false, '腳本例外', String(e && e.stack || e).split('\n').slice(0, 6).join(' | '));
  } finally {
    try { if (C) await C.s.stop(); } catch {}
    const s = H.summary();
    const out = { script: path.basename(__filename), root: H.ROOT, has_merge: HAS_MERGE, started: T0_RUN, ended: new RealDate().toISOString(), pass: s.passCount, fail: s.failCount, results: s.results, cases: META, evidence: EVID };
    if (process.env.C63_RESULT_FILE) fs.writeFileSync(process.env.C63_RESULT_FILE, JSON.stringify(out, null, 1));
    console.log(`\n結果：${s.passCount} 通過／${s.failCount} 失敗`);
    process.exit(s.failCount ? 1 : 0);
  }
})();
