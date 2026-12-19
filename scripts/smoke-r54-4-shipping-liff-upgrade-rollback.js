#!/usr/bin/env node
// scripts/smoke-r54-4-shipping-liff-upgrade-rollback.js
// R54.4｜冷藏宅配專用 LIFF 接線 —— 同一隔離資料庫「基準 R1 → 候選 → 回退 R1 → 再升級候選」資料保留驗證。
// （以 R1 的 smoke-r54-4-mbv2-hf1-c6-3-ios-external-liff-upgrade-rollback.js 為底稿，改為本輪的檢查項目）
// 用法：R544UR_BASE_ROOT=<R1 APP_ROOT> R544UR_CAND_ROOT=<候選 APP_ROOT> node scripts/smoke-r54-4-shipping-liff-upgrade-rollback.js
// 本輪沿用既有設定鍵 line_shipping_liff_id，沒有新增資料表或欄位；本腳本確認兩版輪流開機時：開機成功、資料表結構相同、
// 受保護資料（會員／好友、登記與同意、購物車、通知事件與防重／世代、宅配圖片設定、店家 LINE 設定含宅配 LIFF）逐表內容雜湊不變，
// 候選開機造成的變更與基準相同；只有候選的公開宅配設定回傳宅配 LIFF，一般點餐 LIFF 兩版都不變。
// 外部服務：LINE 一律指向測試替身（hf1c3-net-mock＋c4-line-mock），真實 LINE 呼叫必須為 0。
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const LIB = path.join(__dirname, 'lib');
const H = require('./lib/mbv2-harness');
const C45 = require('./lib/c45-common');
const { STORE, U } = C45;

const BASE_ROOT = process.env.R544UR_BASE_ROOT || '';
const CAND_ROOT = process.env.R544UR_CAND_ROOT || H.ROOT;
const ok = (c, n, d) => H.assert(!!c, n, d);
const E = {};
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const SHIP_UR = '2000000000-ShipLiffUR1';

function freePort() { return new Promise((res, rej) => { const srv = require('net').createServer(); srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => res(p)); }); srv.on('error', rej); }); }
async function boot(root, dbf, mf) {
  const port = await freePort();
  const env = { ...process.env, PORT: String(port), POS_DB_PATH: dbf, MIGRATION_TMP_DIR: path.join(path.dirname(dbf), 'uploads'), TZ: 'Asia/Taipei',
    HF1C3_PUSH_COUNT_FILE: mf.push, C4_LINE_MOCK_CTRL: mf.ctrl, C4_LINE_MOCK_STATE: mf.state, C4_LINE_MOCK_LOG: mf.log, GOOGLE_MAPS_SERVER_KEY: 'test-only-key' };
  delete env.DB_PATH;
  // 替身一律取自本腳本所在樹（兩版同一份位元組）
  const args = ['-r', path.join(LIB, 'c4-test-clock.js'), '-r', path.join(LIB, 'hf1c3-net-mock.js'), '-r', path.join(LIB, 'c4-line-mock.js'), 'server.js'];
  const proc = spawn(process.execPath, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`; const t0 = Date.now(); let health = 0;
  for (;;) {
    try { const r = await fetch(base + '/api/health'); health = r.status; if (r.ok) break; } catch (e) {}
    if (proc.exitCode != null) throw new Error('server exited: ' + log.slice(-2000));
    if (Date.now() - t0 > 40000) throw new Error('start timeout');
    await new Promise((r) => setTimeout(r, 200));
  }
  const shop = await (await fetch(`${base}/api/line-shop?store_id=${STORE}`)).json().catch(() => null);
  const gateJs = await (await fetch(`${base}/js/line-member-gate.js`)).text().catch(() => '');
  const page = await (await fetch(`${base}/line-order.html?store_id=${STORE}`)).text().catch(() => '');
  const ship = await (await fetch(`${base}/api/line-shipping/shop?store_id=${STORE}`)).json().catch(() => null);
  const shipPage = await (await fetch(`${base}/line-shipping.html?store_id=${STORE}`)).text().catch(() => '');
  await new Promise((r) => setTimeout(r, 1500)); // 讓開機恢復工作完成
  const stop = () => new Promise((res) => { if (proc.exitCode != null) return res(); proc.once('exit', () => res()); proc.kill('SIGTERM'); setTimeout(() => { try { proc.kill('SIGKILL'); } catch (e) {} }, 5000); });
  return { base, health, shop, gateJs, page, ship, shipPage, log: () => log, stop };
}

async function snapshot(dbf) {
  const db = await H.openDbFile(dbf);
  try {
    const tables = H.q(db, "SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
    const out = {};
    for (const t of tables) {
      const rows = H.q(db, `SELECT * FROM "${t.name}"`);
      const ser = rows.map((r) => JSON.stringify(Object.keys(r).sort().map((k) => [k, r[k]]))).sort();
      out[t.name] = { schema: sha(t.sql), n: rows.length, h: sha(ser.join('\n')) };
    }
    return out;
  } finally { db.close(); }
}
const diffTables = (a, b) => Object.keys(Object.assign({}, a, b)).filter((k) => !a[k] || !b[k] || a[k].h !== b[k].h || a[k].schema !== b[k].schema).sort();

(async () => {
  console.log('══════════ R54.4 冷藏宅配 LIFF 接線 升級／回退資料保留 ══════════');
  console.log('基準：' + BASE_ROOT + '\n候選：' + CAND_ROOT);
  if (!BASE_ROOT || !fs.existsSync(path.join(BASE_ROOT, 'server.js'))) { ok(false, 'UR0 未提供基準 APP_ROOT（R544UR_BASE_ROOT）'); return done(); }
  const mf = C45.lineMockFiles('r544ur');
  const dir = H.tmpDir('r544ur'); const dbf = path.join(dir, 'pos.db');
  // 0) 以基準建立資料庫結構與夾具（會員好友狀態混合），再由「基準服務的正式 API」建立其他受保護資料
  let s = await boot(BASE_ROOT, dbf, mf); await s.stop();
  {
    const db = await H.openDbFile(dbf);
    require('./lib/mbv2-seed').seedStore001(db);
    C45.seedStore(db, { members: 12, products: [[701, '測試招牌飯', 0, 'available'], [702, '測試對照湯', 1, 'available'], [704, '測試暫停品', 3, 'paused']],
      settings: { line_member_gate_enabled: '1', line_member_gate_mode: 'friend_entry_required', line_member_require_friend: '1', line_member_login_channel_id: '2000000000', restock_notify_enabled: '1', shipping_enabled: '1',
        line_shipping_liff_id: SHIP_UR, line_popup_liff_id: '2000000000-PopupLiffUR' } });
    db.run('UPDATE line_members SET is_friend=0 WHERE store_id=? AND line_user_id=?', [STORE, U(2)]);
    db.run('UPDATE line_members SET is_friend=NULL WHERE store_id=? AND line_user_id=?', [STORE, U(3)]);
    H.saveDbFile(db, dbf); db.close();
  }
  s = await boot(BASE_ROOT, dbf, mf);
  {
    const pub = (m, p, b) => C45.pub(s.base, m, p, b);
    const tok = await H.login(s.base, STORE, 'pw001');
    const st = await H.api(s.base, tok, 'PUT', '/api/settings', { shipping_announcement_image_url: '/uploads/r544-ship-test.png' });
    const reg = await pub('POST', '/api/product-demand/register', { member_session: C45.session(U(1)), product_id: 704, desired_qty: 3, fulfillment_pref: 'takeout', notify_consent: true, consent_mode: 'opt_in', consent_text_version: 'restock-notify-c4-v1' });
    const hof = await pub('POST', '/api/line-checkout-handoff/create', { cart: { items: [{ product_id: 701, qty: 2 }] }, checkout_context: { order_type: 'takeout' } });
    E.seeded = { settings: st.status, demand: reg.status + ':' + !!(reg.json && reg.json.success), handoff: hof.status + ':' + !!(hof.json && (hof.json.ok || hof.json.cart_code)) };
  }
  await s.stop();
  const S0 = await snapshot(dbf);
  const phases = [['B1', BASE_ROOT], ['C1', CAND_ROOT], ['B2', BASE_ROOT], ['C2', CAND_ROOT]];
  const snaps = { S0 }; let prev = S0; const changes = {};
  for (const [name, root] of phases) {
    s = await boot(root, dbf, mf);
    const ss = (s.ship && s.ship.data && s.ship.data.settings) || {};
    E[name] = { health: s.health, gate_mode: s.shop && s.shop.data && s.shop.data.line_member_gate_mode, liff: s.shop && s.shop.data && s.shop.data.line_member_liff_id,
      ship_member_liff: ss.line_member_liff_id, ship_liff: ss.line_shipping_liff_id, ship_status: ss.line_shipping_liff_status,
      gate_has_recovery: /getLiffInitInfo/.test(s.gateJs), page_ver: (/line-member-gate\.js\?v=([^"]+)/.exec(s.page) || [])[1] || '',
      ship_page_ver: (/line-member-gate\.js\?v=([^"]+)/.exec(s.shipPage) || [])[1] || '' };
    await s.stop();
    const snap = await snapshot(dbf); snaps[name] = snap; changes[name] = diffTables(prev, snap); prev = snap;
  }
  E.changes = changes;
  const isCand = (n) => n[0] === 'C';
  // R1：預期快取版本改由各自 APP_ROOT 的 line-order.html 讀出（不再寫死某一版字串）；兩版必須不同
  const verOf = (root) => (/line-member-gate\.js\?v=([^"]+)/.exec(fs.readFileSync(path.join(root, 'public', 'line-order.html'), 'utf8')) || [])[1] || '';
  const VER = { base: verOf(BASE_ROOT), cand: verOf(CAND_ROOT) }; E.expected_versions = VER;
  for (const [name] of phases) {
    const e = E[name];
    ok(e.health === 200 && e.gate_mode === 'friend_entry_required' && e.liff === C45.LIFF && e.ship_member_liff === C45.LIFF && e.gate_has_recovery === isCand(name)
      && (isCand(name) ? (e.ship_liff === SHIP_UR && e.ship_status === 'configured') : (e.ship_liff === undefined))
      && e.page_ver === (isCand(name) ? VER.cand : VER.base) && e.ship_page_ver === e.page_ver && VER.cand !== VER.base,
    `UR-${name} ${isCand(name) ? '候選' : '基準'}開機 health 200、一般點餐 LIFF 與 Gate 設定讀回不變；${isCand(name) ? '候選公開宅配設定回傳已存的宅配 LIFF' : 'R1 不回傳宅配 LIFF（既有缺口，資料仍保留）'}、對應版本的 Gate 程式與快取版本`, JSON.stringify(e));
  }
  // 受保護資料：S0 起四次開機後逐表雜湊不變（開機本身會寫入的表：兩版必須完全相同）
  const PROTECT = ['line_members', 'line_member_sessions', 'line_friend_events', 'line_member_history', 'settings', 'products', 'product_demand_requests', 'product_demand_consents', 'line_cart_handoff_tokens', 'cart_recovery_consents', 'cart_recovery_jobs', 'restock_notify_batches', 'restock_notify_deliveries', 'restock_auto_events', 'restock_batch_ops', 'restock_merge_groups', 'restock_merge_members'];
  const protChanged = PROTECT.filter((t) => S0[t] && (!snaps.C2[t] || S0[t].h !== snaps.C2[t].h || S0[t].schema !== snaps.C2[t].schema));
  E.protected_rows = Object.fromEntries(PROTECT.filter((t) => S0[t]).map((t) => [t, S0[t].n]));
  ok(protChanged.length === 0, 'UR-DATA 會員／好友、店家設定（含宅配圖片設定、一般點餐／宅配／快閃 LIFF）、商品、補貨登記與同意（名額／世代）、購物車找回、通知批次／事件、好友事件：R1→候選→R1→候選後內容雜湊不變', JSON.stringify({ protChanged, seeded: E.seeded, rows: E.protected_rows }));
  ok(JSON.stringify(changes.C1) === JSON.stringify(changes.B2) && JSON.stringify(changes.C2) === JSON.stringify(changes.B2),
    'UR-BOOT 候選開機對資料庫造成的變更（表集合）與 R1 開機相同（本輪沒有資料表／開機程序變更）', JSON.stringify(changes));
  const schemaSame = Object.keys(snaps.B1).every((t) => snaps.C2[t] && snaps.B1[t].schema === snaps.C2[t].schema) && Object.keys(snaps.C2).length === Object.keys(snaps.B1).length;
  ok(schemaSame, 'UR-SCHEMA 兩版開機後資料表結構完全相同（無新增／刪除／變更欄位）', String(Object.keys(snaps.C2).length));
  ok(mf.real() === 0, 'UR-LINE 真實 LINE 呼叫 0', String(mf.real()));
  return done();
})().catch((e) => { console.error(e); process.exit(2); });
function done() {
  const sm = H.summary();
  const out = { script: path.basename(__filename), base_root: BASE_ROOT, cand_root: CAND_ROOT, pass: sm.passCount, fail: sm.failCount, results: sm.results, evidence: E };
  if (process.env.R544UR_RESULT_FILE) fs.writeFileSync(process.env.R544UR_RESULT_FILE, JSON.stringify(out, null, 1));
  console.log(`\n結果：${sm.passCount} 通過／${sm.failCount} 失敗`);
  process.exit(sm.failCount ? 1 : 0);
}
