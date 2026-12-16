// scripts/lib/bss-common.js — R54.4／MBV2-HF1-C6.3 延伸（批次販售狀態／本次通知方式）驗收共用：
//   可控時鐘（c63-step-clock）、LINE 替身（c4-line-mock／c61-line-gate）、外部網路阻擋（hf1c3-net-mock）、
//   同一資料庫檔以不同程式根目錄（本版／未修改 R1）啟動受測服務、後台／顧客 API、讀暫存資料庫檔。
// 只在測試程序使用；正式部署不載入。真實 LINE／LINE Pay 呼叫必須為 0。
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const LIB = __dirname;
const RealDate = Date;

function makeClock(tag) {
  const CLOCK_FILE = path.join(fs.mkdtempSync(path.join(require('os').tmpdir(), tag + '-clock-')), 'clock.json');
  const TP = (h, m) => { const now = RealDate.now(); const tp = new Date(now + 8 * 3600e3); const cur = tp.getUTCHours() * 3600e3 + tp.getUTCMinutes() * 60e3 + tp.getUTCSeconds() * 1e3 + tp.getUTCMilliseconds(); return h * 3600e3 + m * 60e3 - cur; };
  let OFF = TP(10, 30); // 台北 10:30（全日營業夾具）
  fs.writeFileSync(CLOCK_FILE, JSON.stringify({ off: OFF }));
  process.env.C63_CLOCK_FILE = CLOCK_FILE;
  process.env.C4_CLOCK_OFFSET_MS = String(OFF);
  require('./c63-step-clock');
  return { CLOCK_FILE, advance: (ms) => { OFF += ms; fs.writeFileSync(CLOCK_FILE, JSON.stringify({ off: OFF })); } };
}

function make(tag, opts = {}) {
  const clock = makeClock(tag);
  const C45 = require('./c45-common');
  const { H, STORE, U, sleep } = C45;
  const CLOCK = path.join(LIB, 'c63-step-clock.js');
  const mf = C45.lineMockFiles(tag);
  const GATE = H.tmpDir(tag + '-gate');
  const ctrl = { default: '200', byUser: {} };
  const lineCtl = () => fs.writeFileSync(mf.ctrl, JSON.stringify(ctrl)); lineCtl();
  const env = { proc: null, tok: null, log: '', root: null, db: null, port: 0, base: '' };
  const SESS = new Map();
  const S = (u) => {
    const MSPATH = path.join(env.root || H.ROOT, 'utils', 'lineMemberSession.js');
    if (!SESS.has(u)) SESS.set(u, execFileSync(process.execPath, ['-r', CLOCK, '-e', `process.stdout.write(require(${JSON.stringify(MSPATH)}).createMemberSession({store_id:'${STORE}',line_user_id:'${u}',ttl_ms:${30 * 86400e3}}))`], { env: { ...process.env } }).toString());
    return SESS.get(u);
  };
  const freePort = () => new Promise((res) => { const sv = require('net').createServer(); sv.listen(0, () => { const p = sv.address().port; sv.close(() => res(p)); }); });
  async function seedDb(dbf, seedOpts) {
    let s = await H.startServer(dbf); await s.stop();
    const db = await H.openDbFile(dbf); require('./mbv2-seed').seedStore001(db); C45.seedStore(db, seedOpts); if (seedOpts.seed) seedOpts.seed(db); H.saveDbFile(db, dbf); db.close();
  }
  async function start(root, dbf, extra = {}) {
    if (!env.port) { env.port = await freePort(); env.base = `http://127.0.0.1:${env.port}`; }
    const nodeArgs = ['-r', CLOCK, '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), '-r', path.join(LIB, 'c61-line-gate.js')];
    env.log = '';
    const p = spawn(process.execPath, [...nodeArgs, 'server.js'], { cwd: root, env: { ...process.env, C63_CLOCK_FILE: clock.CLOCK_FILE, C4_CLOCK_OFFSET_MS: '0', RESTOCK_NOTIFY_LINE_TIMEOUT_MS: '30000', C61_LINE_GATE_DIR: GATE,
      RESTOCK_MERGE_POLL_MAX_MS: '150', RESTOCK_MERGE_SWEEP_MS: '1000', RESTOCK_NOTIFY_SEND_INTERVAL_MS: '0', RESTOCK_NOTIFY_BACKOFF_MS: '300,600,900', RESTOCK_AUTO_TEST_HOOKS: '1', RESTOCK_AUTO_TEST_GATE_DIR: GATE,
      PORT: String(env.port), POS_DB_PATH: dbf, GOOGLE_MAPS_SERVER_KEY: 'test-only-key', TZ: 'Asia/Taipei', MIGRATION_TMP_DIR: path.join(path.dirname(dbf), 'uploads'),
      HF1C3_PUSH_COUNT_FILE: mf.push, C4_LINE_MOCK_CTRL: mf.ctrl, C4_LINE_MOCK_STATE: mf.state, C4_LINE_MOCK_LOG: mf.log, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
    env.proc = p; env.tok = null;
    p.stdout.on('data', (d) => { env.log += d; if (env.log.length > 600000) env.log = env.log.slice(-300000); });
    p.stderr.on('data', (d) => { env.log += d; if (env.log.length > 600000) env.log = env.log.slice(-300000); });
    for (let i = 0; i < 300; i++) { try { const r = await fetch(env.base + '/api/health'); if (r.ok) { env.tok = await H.login(env.base, STORE, 'pw001'); break; } } catch {} if (p.exitCode != null) throw new Error('exit ' + env.log.slice(-1500)); await sleep(100); }
    if (!env.tok) throw new Error('start timeout');
    const t0 = RealDate.now(); while (!/\[restock_merge\] boot recovery done/.test(env.log) && RealDate.now() - t0 < 8000) await sleep(30);
    await sleep(300); env.root = root; env.db = dbf;
  }
  const stop = async () => { const p = env.proc; env.proc = null; env.tok = null; if (!p || p.exitCode != null) return; p.kill('SIGTERM'); await new Promise((r) => { p.once('exit', r); setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, 5000); }); };
  const kill = async () => { const p = env.proc; env.proc = null; env.tok = null; if (!p || p.exitCode != null) return; await new Promise((r) => { p.once('exit', r); p.kill('SIGKILL'); }); };
  const adm = (m, p, b, tok) => H.api(env.base, tok || env.tok, m, p, b);
  const pub = (m, p, b, store) => C45.pub(env.base, m, p, b, store);
  const calls = (u) => mf.calls().filter((c) => c.uid === u);
  const q = async (sql, params, dbf) => { const f = dbf || env.db; for (let i = 0; ; i++) { let db = null; try { if (fs.statSync(f).size < 4096) throw new Error('db file short'); db = await H.openDbFile(f); if (!H.q(db, "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'")[0].n) throw new Error('db file empty'); return H.q(db, sql, params); } catch (e) { if (i >= 40) throw e; await sleep(60); } finally { try { if (db) db.close(); } catch {} } } };
  const reg = async (u, pid, pref = 'takeout', extra = {}) => {
    const r = await pub('POST', '/api/product-demand/register', { member_session: S(u), product_id: pid, desired_qty: 1, fulfillment_pref: pref, notify_consent: true, consent_mode: 'opt_in', consent_text_version: 'restock-notify-c4-v1', ...extra });
    if (!r.json || !r.json.success) throw new Error('reg ' + r.text.slice(0, 200)); return r.json.data;
  };
  const waitFor = async (fn, ms = 15000, every = 50) => { const t0 = RealDate.now(); for (;;) { const v = await fn(); if (v) return v; if (RealDate.now() - t0 > ms) return null; await sleep(every); } };
  const waitFile = async (f, ms = 20000) => { const t0 = RealDate.now(); while (!fs.existsSync(f)) { if (RealDate.now() - t0 > ms) return false; await sleep(20); } return true; };
  const gate = (n) => path.join(GATE, n);
  const clearGate = () => { for (const f of fs.readdirSync(GATE)) fs.unlinkSync(path.join(GATE, f)); };
  // 批次 API：預覽 → 以預覽指紋提交（op_key 預設隨機；可指定以測重送）
  const newKey = () => 'bsst_' + require('crypto').randomUUID().replace(/-/g, '');
  const bssPreview = (ids, st, mode, tok) => adm('POST', '/api/products/batch-sale-status/preview', { product_ids: ids, sale_status: st, notify_mode: mode }, tok);
  const bssApply = async (ids, st, mode, o = {}) => {
    let expected = o.expected;
    if (!expected) { const pv = await bssPreview(ids, st, mode, o.tok); if (!pv.json || !pv.json.success) return pv; expected = {}; for (const it of pv.json.data.items) expected[String(it.product_id)] = it.fingerprint; }
    return adm('POST', '/api/products/batch-sale-status', { op_key: o.key || newKey(), product_ids: ids, sale_status: st, notify_mode: mode, expected }, o.tok);
  };
  return { clock, C45, H, STORE, U, sleep, mf, GATE, ctrl, lineCtl, env, S, seedDb, start, stop, kill, adm, pub, calls, q, reg, waitFor, waitFile, gate, clearGate, newKey, bssPreview, bssApply, RealDate };
}

// 案例執行與分類（N＝本輪新增／缺口，G＝既有保護）
function cases(H) {
  const META = {}; const EVID = {};
  const ok = (c, name, cls, detail) => H.assert(!!c, `${name} [${cls}]`, detail);
  async function step(name, cls, fn, only) {
    if (only && only.length && !only.includes(name)) return;
    META[name] = { cls, started: new RealDate().toISOString() };
    const b = H.summary().failCount;
    try { await fn(EVID[name] = {}); } catch (e) { H.assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); }
    META[name].ok = H.summary().failCount === b; META[name].ended = new RealDate().toISOString();
  }
  return { META, EVID, ok, step };
}

module.exports = { make, cases };
