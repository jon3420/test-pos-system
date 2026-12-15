// utils/db.js - SQLite (純 JS 版本，使用 sql.js) — v18 SaaS Foundation R1
const initSqlJs = require('sql.js');
const fs = require('fs');
const path = require('path');

// fix18-10-hotfix30-B5-R5.4-G1.6-GA4-H1: allow overriding the DB file path via
// env var so QA harnesses can point at an isolated temp DB while still
// exercising the real production db.js module (no behavior change when the
// env var is unset — default path is unchanged).
const DB_PATH = process.env.POS_DB_PATH || path.join(__dirname, '../data/pos.db');
const dataDir = path.join(__dirname, '../data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
// R54.4-MBV2：POS_DB_PATH 指向的目錄（例如掛載的 Volume 子目錄）不存在時先建立，
// 否則寫入會失敗。只建立目錄，不改變 DB 路徑的解析規則。
try { fs.mkdirSync(path.dirname(DB_PATH), { recursive: true }); } catch {}

// R54.4-MBV2：持久化稽核用的啟動資訊（不改變任何既有行為）。
// 注意：.env.example 列有 DB_PATH，但程式自始只讀取 POS_DB_PATH；這裡只「偵測並警告」，
// 刻意不自動改用 DB_PATH——否則正式站部署後會突然改讀另一個檔案。
const storageBootInfo = {
  dbPath: DB_PATH,
  configuredBy: process.env.POS_DB_PATH ? 'POS_DB_PATH' : 'default',
  legacyDbPathEnvIgnored: !!(process.env.DB_PATH && !process.env.POS_DB_PATH && path.resolve(process.env.DB_PATH) !== path.resolve(DB_PATH)),
  existedAtBoot: null, bootSizeBytes: null, bootedAt: null,
};
if (storageBootInfo.legacyDbPathEnvIgnored) {
  console.warn('[db] STORAGE_WARNING: 環境變數 DB_PATH 已設定但不會被使用；實際資料庫路徑由 POS_DB_PATH 決定（未設定時為程式目錄 data/pos.db）。');
}
function getStorageInfo() { return { ...storageBootInfo }; }

let wrappedDb = null;

// ── R44.2F：durable persistence（atomic file replace）──────────────────────
// 舊 save() 直接 writeFileSync 覆寫正式 DB 檔且吞掉錯誤（partial write 可能留下壞檔、
// 失敗時 memory 已改而 disk 沒改）。以下 API 一律：同目錄 temp file → 寫滿 → fsync →
// atomic rename → best-effort fsync parent dir；任一步失敗：清 temp、throw、正式檔不動。
class DurableCommitError extends Error {
  constructor() { super('STORAGE_UNAVAILABLE'); this.name = 'DurableCommitError'; this.code = 'DURABLE_COMMIT_FAILED'; }
}
function isDurableError(e) { return !!(e && e.code === 'DURABLE_COMMIT_FAILED'); }

const TMP_PREFIX_RE = (base) => new RegExp('^\\.' + base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\.tmp-\\d+-\\d+-[a-z0-9]{6}$');
const durabilityMetrics = { dirFsyncWarnings: 0 }; // 觀測用計數：rename 之後 parent-dir fsync 失敗次數

// R44.2F.1 commit point 語意：
//   - atomic rename 之前的任何失敗 → mutation 未 commit（呼叫端 restore memory、disk 舊版不動、throw）。
//   - atomic rename 成功 → disk 可見版本已切換＝commit point；之後 parent-dir fsync 失敗只記 durability warning，
//     不 throw、不 restore（否則 memory 舊／disk 新 分裂，且會誘導 client 重試已成功的 mutation）。
//     誠實限制：此時無法保證「突然斷電」後 directory entry 已持久化。
function durableWriteFile(filePath, bytes) {
  const dir = path.dirname(filePath);
  const tmp = path.join(dir, `.${path.basename(filePath)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8).padEnd(6, '0')}`);
  let mode = 0o644;
  try { mode = fs.statSync(filePath).mode & 0o777; } catch {}
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx', mode);
    try { fs.fchmodSync(fd, mode); } catch {}
    let off = 0;
    while (off < bytes.length) {
      const n = fs.writeSync(fd, bytes, off, bytes.length - off);
      if (!(n > 0)) throw new Error('short write');
      off += n;
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = null;
    fs.renameSync(tmp, filePath); // commit point：atomic replace
  } catch (e) {
    if (fd !== null) { try { fs.closeSync(fd); } catch {} }
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
  try { const dfd = fs.openSync(dir, 'r'); try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); } }
  catch (we) { durabilityMetrics.dirFsyncWarnings++; console.warn('[db] DURABILITY_WARNING: rename committed but parent-directory fsync failed (power-loss durability of the directory entry not guaranteed):', we && we.code || 'unknown'); }
}

// 啟動時只清除「本 helper 自己」的殘留 temp（嚴格 prefix＋pid-timestamp-6碼格式），不使用寬泛 glob。
function cleanupStaleDurableTemps(filePath) {
  const dir = path.dirname(filePath), re = TMP_PREFIX_RE(path.basename(filePath));
  let removed = 0;
  try { for (const f of fs.readdirSync(dir)) { if (re.test(f)) { try { fs.unlinkSync(path.join(dir, f)); removed++; } catch {} } } } catch {}
  return removed;
}

function wrap(sqlDb, SQL) {
  const save = () => {
    try {
      fs.writeFileSync(DB_PATH, Buffer.from(sqlDb.export()));
    } catch(e) { console.error('DB save error:', e.message); }
  };

  let txActive = false;
  // 以 checkpoint bytes 重建 live DB 並 swap（singleton wrapper 不變；所有 method 都經由 closure 的 sqlDb）。
  const restoreFromCheckpoint = (checkpoint) => {
    const restored = new SQL.Database(checkpoint);
    const old = sqlDb;
    sqlDb = restored; obj._db = restored;
    try { old.close(); } catch {}
  };
  // runDurableTransaction(work)：work 必須是同步函式（不得 await／回傳 Promise）。
  // 契約：BEGIN → work → COMMIT → durable file write 全部成功才算成功；
  // 任一步失敗：memory 與 disk 都回到 before-state（disk 從未被替換；memory 依 checkpoint 還原），
  // 並 throw（persistence 失敗 throw DurableCommitError，訊息固定、不含 path／SQL）。
  const runDurableTransaction = (work) => {
    if (typeof work !== 'function') throw new Error('work must be a function');
    if (txActive) throw new Error('nested durable transaction');
    txActive = true;
    try {
      const checkpoint = sqlDb.export(); // 必須在 BEGIN 前（export 會重開 DB，交易中呼叫會毀掉 transaction）
      let result;
      try {
        obj._db.run('BEGIN');
        result = work(obj);
        if (result && typeof result.then === 'function') throw new Error('durable transaction work must be synchronous');
        obj._db.run('COMMIT');
      } catch (e) {
        try { obj._db.run('ROLLBACK'); } catch { restoreFromCheckpoint(checkpoint); }
        throw e;
      }
      try {
        durableWriteFile(DB_PATH, Buffer.from(obj._db.export()));
      } catch (e) {
        console.error('[db] durable commit failed, restoring checkpoint:', e && e.message);
        restoreFromCheckpoint(checkpoint);
        throw new DurableCommitError();
      }
      return result;
    } finally { txActive = false; }
  };

  const obj = {
    _db: sqlDb, _save: save, runDurableTransaction, 

    exec(sql) { sqlDb.run(sql); save(); },

    get(sql, params = []) {
      const stmt = sqlDb.prepare(sql);
      stmt.bind(params);
      const result = stmt.step() ? stmt.getAsObject() : undefined;
      stmt.free();
      return result;
    },

    all(sql, params = []) {
      const stmt = sqlDb.prepare(sql);
      stmt.bind(params);
      const rows = [];
      while (stmt.step()) rows.push(stmt.getAsObject());
      stmt.free();
      return rows;
    },

    run(sql, params = []) {
      const stmt = sqlDb.prepare(sql);
      stmt.run(Array.isArray(params) ? params : [params]);
      const changes = sqlDb.getRowsModified ? sqlDb.getRowsModified() : 0;
      stmt.free();
      const r = sqlDb.exec('SELECT last_insert_rowid() as id');
      save();
      return { lastInsertRowid: r[0]?.values[0][0] ?? null, changes };
    },

    prepare(sql) {
      const self = this;
      return {
        run: (...args) => self.run(sql, args.flat()),
        get: (...args) => self.get(sql, args.flat()),
        all: (...args) => self.all(sql, args.flat()),
      };
    },

    pragma() {},

    transaction(fn) {
      return (arg) => {
        sqlDb.run('BEGIN');
        try { fn(arg); sqlDb.run('COMMIT'); save(); }
        catch(e) { sqlDb.run('ROLLBACK'); throw e; }
      };
    }
  };
  return obj;
}

function getDb() {
  if (!wrappedDb) throw new Error('DB not initialized. Call initDb() first.');
  return wrappedDb;
}

async function initDb() {
  if (wrappedDb) return wrappedDb;
  const SQL = await initSqlJs();
  storageBootInfo.existedAtBoot = fs.existsSync(DB_PATH);
  try { storageBootInfo.bootSizeBytes = storageBootInfo.existedAtBoot ? fs.statSync(DB_PATH).size : 0; } catch {}
  storageBootInfo.bootedAt = new Date().toISOString();
  if (!storageBootInfo.existedAtBoot) console.warn('[db] STORAGE_NOTICE: 啟動時資料庫檔不存在，將以空資料庫啟動（請確認持久化 Volume 是否正確掛載）。');
  const sqlDb = fs.existsSync(DB_PATH)
    ? new SQL.Database(fs.readFileSync(DB_PATH))
    : new SQL.Database();

  cleanupStaleDurableTemps(DB_PATH); // R44.2F.1：只清本 helper 自己 prefix 的殘留 temp
  wrappedDb = wrap(sqlDb, SQL);
  initTables(wrappedDb);
  return wrappedDb;
}

function initTables(w) {
  // ── stores（SaaS 多店管理主表）────────────────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS stores (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id TEXT NOT NULL UNIQUE,
    store_name TEXT NOT NULL,
    contact_name TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    plan TEXT NOT NULL DEFAULT 'basic',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  )`);

  // ── super_admins（總控台管理員）────────────────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS super_admins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`);

  // 初始化預設 super admin（密碼: admin1234，上線前請改）
  const saCount = w.get('SELECT COUNT(*) as c FROM super_admins');
  if (!saCount || Number(saCount.c) === 0) {
    // 簡單 hash（sha256 hex of 'admin1234'）
    const crypto = require('crypto');
    const hash = crypto.createHash('sha256').update('admin1234').digest('hex');
    w._db.run('INSERT INTO super_admins (username, password_hash) VALUES (?,?)',
      ['superadmin', hash]);
    w._save();
    console.log('[DB] Super admin 初始帳號已建立: superadmin / admin1234');
  }

  // ── 確保 store_001 脆豬腰 store 存在 ─────────────────
  const storeCount = w.get('SELECT COUNT(*) as c FROM stores');
  if (!storeCount || Number(storeCount.c) === 0) {
    w._db.run(
      `INSERT INTO stores (store_id, store_name, contact_name, plan, active) VALUES (?,?,?,?,?)`,
      ['store_001', '脆豬腰', '店長', 'pro', 1]
    );
    w._save();
    console.log('[DB] 脆豬腰 (store_001) 已建立為第一家店');
  }

  // ── products ──────────────────────────────────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id TEXT NOT NULL DEFAULT 'store_001',
    name TEXT NOT NULL, category TEXT NOT NULL DEFAULT '主食',
    price REAL NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER DEFAULT 0,
    image TEXT DEFAULT '',
    category_id INTEGER DEFAULT 0,
    inventory_enabled INTEGER DEFAULT 0,
    total_stock_grams REAL DEFAULT 0,
    allocated_grams REAL DEFAULT 0,
    current_stock_grams REAL DEFAULT 0,
    low_stock_alert INTEGER DEFAULT 5,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  )`);
  const prodMig = [
    'ALTER TABLE products ADD COLUMN store_id TEXT NOT NULL DEFAULT \'store_001\'',
    'ALTER TABLE products ADD COLUMN image TEXT DEFAULT ""',
    'ALTER TABLE products ADD COLUMN category_id INTEGER DEFAULT 0',
    'ALTER TABLE products ADD COLUMN inventory_enabled INTEGER DEFAULT 0',
    'ALTER TABLE products ADD COLUMN total_stock_grams REAL DEFAULT 0',
    'ALTER TABLE products ADD COLUMN allocated_grams REAL DEFAULT 0',
    'ALTER TABLE products ADD COLUMN current_stock_grams REAL DEFAULT 0',
    'ALTER TABLE products ADD COLUMN low_stock_alert INTEGER DEFAULT 5',
    'ALTER TABLE products ADD COLUMN dine_in_price REAL DEFAULT 0',
    'ALTER TABLE products ADD COLUMN takeaway_price REAL DEFAULT 0',
    'ALTER TABLE products ADD COLUMN delivery_price REAL DEFAULT 0',
    'ALTER TABLE products ADD COLUMN show_on_line INTEGER DEFAULT 1',
    'ALTER TABLE products ADD COLUMN line_name TEXT DEFAULT ""',
    'ALTER TABLE products ADD COLUMN line_price REAL DEFAULT 0',
    'ALTER TABLE products ADD COLUMN line_description TEXT DEFAULT ""',
    'ALTER TABLE products ADD COLUMN line_image_url TEXT DEFAULT ""',
    'ALTER TABLE products ADD COLUMN line_category TEXT DEFAULT ""',
    'ALTER TABLE products ADD COLUMN line_hot INTEGER DEFAULT 0',
    'ALTER TABLE products ADD COLUMN line_promo INTEGER DEFAULT 0',
    'ALTER TABLE products ADD COLUMN line_sold_out INTEGER DEFAULT 0',
    'ALTER TABLE products ADD COLUMN sale_status TEXT DEFAULT \'available\'',
    'ALTER TABLE products ADD COLUMN sold_out_until TEXT DEFAULT ""',
    // R44.2F.3A-2 稽核發現：utils/popupCheckout.js 的 fresh-authority
    // reconcile 查詢明確引用 line_takeout_enabled／line_delivery_enabled
    // 這兩個欄位，但從未被實際 migrate 過——只要真的走到那條 SELECT 就會
    // 拋出「no such column」。standard 訂單路徑是用「SELECT * 之後 JS 端
    // ?? 1 fallback」讀這兩個欄位，不會踩到這個問題，這也是為什麼主要的
    // popup checkout suite（1445 條斷言）從未抓到——它從未真正走到 popup
    // restore 的 reconcile 路徑。這裡用既有的 idempotent migration 陣列
    // 補上，default=1（未設定視為「啟用」，跟其他地方既有的 JS fallback
    // 語意一致，不是新發明的預設值）。
    'ALTER TABLE products ADD COLUMN line_takeout_enabled INTEGER DEFAULT 1',
    'ALTER TABLE products ADD COLUMN line_delivery_enabled INTEGER DEFAULT 1',
    'ALTER TABLE products ADD COLUMN auto_restore_next_day INTEGER DEFAULT 1',
    'ALTER TABLE products ADD COLUMN line_category_id INTEGER DEFAULT 0',
    'ALTER TABLE products ADD COLUMN product_barcode TEXT DEFAULT ""',
    // LINE 接單與可售管理中心 v1
    'ALTER TABLE products ADD COLUMN line_quota_enabled INTEGER DEFAULT 0',
    'ALTER TABLE products ADD COLUMN line_quota_daily INTEGER DEFAULT 0',
    'ALTER TABLE products ADD COLUMN line_quota_sold INTEGER DEFAULT 0',
    'ALTER TABLE products ADD COLUMN line_quota_low_threshold INTEGER DEFAULT 2',
    'ALTER TABLE products ADD COLUMN line_quota_high_threshold INTEGER DEFAULT 10',
    'ALTER TABLE products ADD COLUMN line_sell_start TEXT DEFAULT ""',
    'ALTER TABLE products ADD COLUMN line_sell_end TEXT DEFAULT ""',
  ];
  // ── orders migration 獨立執行，不混入 prodMig
  // 原因：sql.js 若某條 run() 失敗後 db 進入 error state，
  //       後續同 loop 的 run() 可能靜默略過，
  //       導致 line_preorder_* 從未寫入。
  try { w._db.run('ALTER TABLE orders ADD COLUMN linepay_transaction_id TEXT DEFAULT ""'); w._save(); } catch {}
  prodMig.forEach(sql => { try { w._db.run(sql); w._save(); } catch {} });

  // ── line_preorder_* 欄位：PRAGMA 確認後逐欄位執行，確保 Zeabur 舊 DB 也能補建
  // 每次啟動都執行此區塊，缺欄位就立即 ALTER TABLE
  const _preorderColDefs = [
    ['line_preorder_enabled',        'INTEGER DEFAULT 0'],
    ['line_preorder_daily',          'INTEGER DEFAULT 0'],
    ['line_preorder_sold',           'INTEGER DEFAULT 0'],
    ['line_preorder_low_threshold',  'INTEGER DEFAULT 2'],
    ['line_preorder_high_threshold', 'INTEGER DEFAULT 10'],
  ];
  try {
    const _existCols = w.all('PRAGMA table_info(products)').map(r => r.name);
    let _added = 0;
    for (const [col, def] of _preorderColDefs) {
      if (!_existCols.includes(col)) {
        try {
          w._db.run(`ALTER TABLE products ADD COLUMN ${col} ${def}`);
          w._save();
          _added++;
          console.log(`[DB] ✅ 補建欄位: ${col}`);
        } catch (e2) {
          console.error(`[DB] ❌ 補建失敗 ${col}:`, e2.message);
        }
      }
    }
    if (_added === 0) {
      console.log('[DB] ✅ line_preorder_* 欄位均已存在');
    }
  } catch (e) {
    console.error('[DB] ❌ PRAGMA table_info(products) 失敗:', e.message);
  }

  // Migration: 補上所有現有商品的 store_id
  try {
    w._db.run(`UPDATE products SET store_id='store_001' WHERE store_id IS NULL OR store_id=''`);
    w._save();
  } catch {}

  try {
    w._db.run(`UPDATE products SET
      dine_in_price  = CASE WHEN dine_in_price  = 0 THEN price ELSE dine_in_price  END,
      takeaway_price = CASE WHEN takeaway_price  = 0 THEN price ELSE takeaway_price  END,
      delivery_price = CASE WHEN delivery_price  = 0 THEN price ELSE delivery_price  END
      WHERE price > 0`);
    w._save();
  } catch {}

  // ── categories ────────────────────────────────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id TEXT NOT NULL DEFAULT 'store_001',
    name TEXT NOT NULL,
    icon TEXT DEFAULT '📌',
    sort_order INTEGER DEFAULT 0,
    is_active INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  )`);
  const catMig = [
    'ALTER TABLE categories ADD COLUMN store_id TEXT NOT NULL DEFAULT \'store_001\'',
  ];
  catMig.forEach(sql => { try { w._db.run(sql); w._save(); } catch {} });
  // Migration: 補上所有現有分類的 store_id
  try {
    w._db.run(`UPDATE categories SET store_id='store_001' WHERE store_id IS NULL OR store_id=''`);
    w._save();
  } catch {}

  // fix18-10-hotfix7：偵測 categories 是否有 UNIQUE(name)（舊版遺留），若有則重建表格
  // 舊版 categories 可能帶有 UNIQUE(name) 導致跨店匯入衝突
  // 修正：重建為 UNIQUE(store_id, name)
  try {
    const catSql = (w._db.exec("SELECT sql FROM sqlite_master WHERE type='table' AND name='categories'")[0]?.values?.[0]?.[0]) || '';
    const hasNameUnique = /name\s+TEXT[^,)]*UNIQUE/i.test(catSql) ||
      (w._db.exec("SELECT name,origin FROM pragma_index_list('categories') WHERE origin='u'")[0]?.values||[])
        .some(([idxName]) => {
          const cols = w._db.exec(`SELECT name FROM pragma_index_info('${idxName}')`)[0]?.values||[];
          return cols.length === 1 && cols[0][0] === 'name';
        });
    if (hasNameUnique) {
      console.log('[DB] fix18-10-hotfix7: categories 偵測到 UNIQUE(name)，重建為 UNIQUE(store_id, name)');
      w._db.run('BEGIN');
      try {
        w._db.run(`CREATE TABLE categories_h7_tmp (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          store_id TEXT NOT NULL DEFAULT 'store_001',
          name TEXT NOT NULL,
          icon TEXT DEFAULT '📌',
          sort_order INTEGER DEFAULT 0,
          is_active INTEGER DEFAULT 1,
          created_at TEXT DEFAULT (datetime('now','localtime')),
          updated_at TEXT DEFAULT (datetime('now','localtime')),
          UNIQUE(store_id, name)
        )`);
        w._db.run(`INSERT INTO categories_h7_tmp (id,store_id,name,icon,sort_order,is_active,created_at,updated_at)
          SELECT id,store_id,name,icon,sort_order,is_active,created_at,updated_at FROM categories`);
        w._db.run(`DROP TABLE categories`);
        w._db.run(`ALTER TABLE categories_h7_tmp RENAME TO categories`);
        w._db.run('COMMIT');
        w._save();
        console.log('[DB] fix18-10-hotfix7: categories 重建完成');
      } catch(e2) {
        try { w._db.run('ROLLBACK'); } catch {}
        console.error('[DB] fix18-10-hotfix7: categories 重建失敗:', e2.message);
      }
    } else {
      // 確保 UNIQUE(store_id, name) index 存在（新裝或已是新版 schema）
      try {
        w._db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_categories_store_name ON categories(store_id, name)`);
        w._save();
      } catch {}
    }
  } catch(e) {
    console.error('[DB] fix18-10-hotfix7: categories schema 檢查失敗:', e.message);
    // fallback：強制建立 UNIQUE INDEX（若表格結構允許）
    try { w._db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_categories_store_name ON categories(store_id, name)`); w._save(); } catch {}
  }

  // ── inventory_logs ────────────────────────────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS inventory_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id TEXT NOT NULL DEFAULT 'store_001',
    product_id INTEGER, product_name TEXT,
    action TEXT, before_grams REAL DEFAULT 0,
    change_grams REAL DEFAULT 0, after_grams REAL DEFAULT 0,
    before_units INTEGER DEFAULT 0, after_units INTEGER DEFAULT 0,
    reason TEXT DEFAULT '', operator TEXT DEFAULT 'staff',
    order_id TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`);
  try { w._db.run('ALTER TABLE inventory_logs ADD COLUMN store_id TEXT NOT NULL DEFAULT \'store_001\''); w._save(); } catch {}
  try { w._db.run(`UPDATE inventory_logs SET store_id='store_001' WHERE store_id IS NULL OR store_id=''`); w._save(); } catch {}

  // ── ingredients（食材主表）────────────────────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS ingredients (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id           TEXT NOT NULL DEFAULT 'store_001',
    name               TEXT NOT NULL,
    unit               TEXT NOT NULL DEFAULT 'g',
    total_stock        REAL DEFAULT 0,
    frozen_stock       REAL DEFAULT 0,
    thawing_stock      REAL DEFAULT 0,
    refrigerated_stock REAL DEFAULT 0,
    scrapped_total     REAL DEFAULT 0,
    ingredient_barcode TEXT DEFAULT '',
    notes              TEXT DEFAULT '',
    created_at         TEXT DEFAULT (datetime('now','localtime')),
    updated_at         TEXT DEFAULT (datetime('now','localtime'))
  )`);
  try { w._db.run('ALTER TABLE ingredients ADD COLUMN store_id TEXT NOT NULL DEFAULT \'store_001\''); w._save(); } catch {}
  try { w._db.run(`UPDATE ingredients SET store_id='store_001' WHERE store_id IS NULL OR store_id=''`); w._save(); } catch {}

  // ── ingredient_batches（批號管理）────────────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS ingredient_batches (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    ingredient_id INTEGER NOT NULL,
    batch_no      TEXT NOT NULL,
    batch_barcode TEXT DEFAULT '',
    purchase_date TEXT DEFAULT '',
    quantity      REAL DEFAULT 0,
    unit          TEXT DEFAULT 'g',
    notes         TEXT DEFAULT '',
    created_at    TEXT DEFAULT (datetime('now','localtime'))
  )`);

  // ── ingredient_logs（食材異動紀錄）───────────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS ingredient_logs (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    ingredient_id       INTEGER NOT NULL,
    ingredient_name     TEXT NOT NULL,
    batch_no            TEXT DEFAULT '',
    log_type            TEXT NOT NULL,
    before_frozen       REAL DEFAULT 0,
    before_thawing      REAL DEFAULT 0,
    before_refrigerated REAL DEFAULT 0,
    change_amount       REAL DEFAULT 0,
    after_frozen        REAL DEFAULT 0,
    after_thawing       REAL DEFAULT 0,
    after_refrigerated  REAL DEFAULT 0,
    reason              TEXT DEFAULT '',
    operator            TEXT DEFAULT 'staff',
    related_order_id    TEXT DEFAULT '',
    thaw_complete_time  TEXT DEFAULT '',
    created_at          TEXT DEFAULT (datetime('now','localtime'))
  )`);

  // ── product_ingredient_formulas（商品扣料公式）───────
  w._db.run(`CREATE TABLE IF NOT EXISTS product_ingredient_formulas (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id       INTEGER NOT NULL,
    product_barcode  TEXT DEFAULT '',
    ingredient_id    INTEGER NOT NULL,
    amount_per_unit  REAL NOT NULL,
    notes            TEXT DEFAULT '',
    created_at       TEXT DEFAULT (datetime('now','localtime'))
  )`);

  // ── ingredients migration ──────────────────────────────
  const ingMig = [
    'ALTER TABLE ingredients ADD COLUMN low_stock_threshold REAL DEFAULT 0',
    "ALTER TABLE ingredients ADD COLUMN operator TEXT DEFAULT ''",
    'ALTER TABLE ingredients ADD COLUMN default_thaw_hours REAL DEFAULT 0',
  ];
  ingMig.forEach(sql => { try { w._db.run(sql); w._save(); } catch {} });

  // ── fix18-10-hotfix11：強制驗證 ingredients UNIQUE(store_id,name) ──────────
  // 根本原因：hotfix10 用 ingredients_h10_tmp 重建，若上次 server 崩潰導致
  //           tmp 表遺留，CREATE TABLE 失敗 → ROLLBACK → UNIQUE(name) 仍存在。
  //
  // hotfix11 修正策略：
  //   1. 先清掉所有遺留的 ingredients_h??_tmp / h??_new 表
  //   2. 用 PRAGMA index_list 實際查每個 unique index 的欄位（不用 regex）
  //   3. 只要有任何 unique index 欄位只含 'name'（不含 store_id）→ 強制重建
  //   4. 重建完成後再次 PRAGMA 驗證，印出完整 schema
  //   5. 最終插入兩店同名資料做防彈測試
  try {
    // ── 步驟 0：清掉所有可能遺留的 tmp/new 表 ───────────────────────────────
    const _leftoverTbls = (w._db.exec("SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE 'ingredients_%tmp' OR name LIKE 'ingredients_%new')"))?.[0]?.values || [];
    for (const [_tname] of _leftoverTbls) {
      try { w._db.run(`DROP TABLE IF EXISTS "${_tname}"`); console.log('[DB] hotfix11: 清除遺留表', _tname); }
      catch(_et) { console.warn('[DB] hotfix11: 無法清除', _tname, _et.message); }
    }

    // ── 步驟 1：印出目前 schema ────────────────────────────────────────────
    const _ingTableSql = (w._db.exec("SELECT sql FROM sqlite_master WHERE type='table' AND name='ingredients'")?.[0]?.values?.[0]?.[0]) || '';
    const _ingIdxList  = (w._db.exec("PRAGMA index_list('ingredients')")?.[0]?.values) || [];
    console.log('[DB] hotfix11: ingredients TABLE SQL =>', _ingTableSql);
    console.log('[DB] hotfix11: PRAGMA index_list =>', JSON.stringify(_ingIdxList));

    // ── 步驟 2：逐一查每個 unique index 的欄位（不用 regex）───────────────
    let _hasNameOnlyUnique = false;
    for (const _idxRow of _ingIdxList) {
      const _isUnique = _idxRow[2] === 1;
      const _idxName  = _idxRow[1];
      const _idxCols  = (w._db.exec(`SELECT name FROM pragma_index_info('${_idxName}')`)?.[0]?.values || []).map(r => r[0]);
      console.log(`[DB] hotfix11:   index "${_idxName}" cols=${JSON.stringify(_idxCols)} unique=${_isUnique}`);
      if (_isUnique && _idxCols.length === 1 && _idxCols[0] === 'name') {
        _hasNameOnlyUnique = true;
        console.log(`[DB] hotfix11:   ⚠️  UNIQUE(name) 偵測到，需重建`);
      }
    }

    // ── 步驟 3：若需重建 → 不用 transaction，逐步執行 ─────────────────────
    if (_hasNameOnlyUnique) {
      console.log('[DB] hotfix11: 開始重建 ingredients → UNIQUE(store_id, name)...');
      const _ingColRows = w._db.exec("PRAGMA table_info(ingredients)")?.[0]?.values || [];
      const _ingCols    = _ingColRows.map(r => r[1]);
      // safeDefault: function-call defaults (e.g. datetime('now','localtime'))
      // must be wrapped in parens; PRAGMA table_info returns them WITHOUT outer parens
      const _safeDefault = (_dflt) => {
        if (_dflt === null || _dflt === undefined) return '';
        const _s = String(_dflt);
        return /\(/.test(_s) ? ` DEFAULT (${_s})` : ` DEFAULT ${_s}`;
      };
      const _colDefs    = _ingColRows.map(r => {
        const [, _cn, _ct, _nn, _dflt, _isPk] = r;
        if (_isPk) return `${_cn} INTEGER PRIMARY KEY AUTOINCREMENT`;
        let _def = `${_cn} ${_ct || 'TEXT'}`;
        if (_nn) _def += ' NOT NULL';
        _def += _safeDefault(_dflt);
        return _def;
      }).join(',\n    ');

      const _tmpName = 'ingredients_h11_new';
      try { w._db.run(`DROP TABLE IF EXISTS "${_tmpName}"`); } catch {}

      try {
        w._db.run(`CREATE TABLE "${_tmpName}" (\n    ${_colDefs},\n    UNIQUE(store_id, name)\n  )`);
        const _oldCount = w._db.exec('SELECT COUNT(*) FROM ingredients')?.[0]?.values?.[0]?.[0] || 0;
        w._db.run(`INSERT OR IGNORE INTO "${_tmpName}" (${_ingCols.join(',')}) SELECT ${_ingCols.join(',')} FROM ingredients`);
        const _newCount = w._db.exec(`SELECT COUNT(*) FROM "${_tmpName}"`)?.[0]?.values?.[0]?.[0] || 0;
        if (_oldCount !== _newCount) {
          console.warn(`[DB] hotfix11: 重建跳過 ${_oldCount - _newCount} 筆重複（同 store_id+name）`);
        }
        w._db.run('DROP TABLE ingredients');
        w._db.run(`ALTER TABLE "${_tmpName}" RENAME TO ingredients`);
        w._save();
        console.log(`[DB] hotfix11: ✅ 重建完成，保留 ${_newCount} 筆`);
      } catch(_e2) {
        console.error('[DB] hotfix11: ❌ 重建失敗:', _e2.message);
        try { w._db.run(`DROP TABLE IF EXISTS "${_tmpName}"`); } catch {}
      }
    } else {
      console.log('[DB] hotfix11: schema OK，確保 UNIQUE(store_id,name) index 存在');
      try {
        w._db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_ingredients_store_name ON ingredients(store_id, name)');
        w._save();
      } catch {}
    }

    // ── 步驟 4：驗證後印出最終 schema ────────────────────────────────────
    const _finalSql     = (w._db.exec("SELECT sql FROM sqlite_master WHERE type='table' AND name='ingredients'")?.[0]?.values?.[0]?.[0]) || '';
    const _finalIdxList = (w._db.exec("PRAGMA index_list('ingredients')")?.[0]?.values) || [];
    console.log('[DB] hotfix11: [驗證] TABLE SQL =>', _finalSql);
    for (const _ir of _finalIdxList) {
      const _ic = (w._db.exec(`SELECT name FROM pragma_index_info('${_ir[1]}')`)?.[0]?.values || []).map(r => r[0]);
      console.log(`[DB] hotfix11: [驗證]   index "${_ir[1]}" cols=${JSON.stringify(_ic)} unique=${_ir[2]===1}`);
    }

    // ── 步驟 5：跨店同名防彈測試 ─────────────────────────────────────────
    try {
      w._db.run(`INSERT OR IGNORE INTO ingredients (store_id,name,unit,frozen_stock,total_stock) VALUES ('__h11_test_s1__','__h11_test__','g',0,0)`);
      w._db.run(`INSERT OR IGNORE INTO ingredients (store_id,name,unit,frozen_stock,total_stock) VALUES ('__h11_test_s2__','__h11_test__','g',0,0)`);
      const _tc = w._db.exec("SELECT COUNT(*) FROM ingredients WHERE name='__h11_test__'")?.[0]?.values?.[0]?.[0] || 0;
      w._db.run(`DELETE FROM ingredients WHERE name='__h11_test__'`);
      w._save();
      if (_tc >= 2) {
        console.log('[DB] hotfix11: ✅ 跨店同名測試通過');
      } else {
        console.error('[DB] hotfix11: ❌ 跨店同名測試失敗，UNIQUE(name) 仍存在！count=', _tc);
      }
    } catch(_et) {
      console.error('[DB] hotfix11: ❌ 跨店同名測試例外:', _et.message);
    }
  } catch(_e) {
    console.error('[DB] hotfix11: 頂層失敗:', _e.message);
  }


  // ── ingredient_thaw_batches ──────────────────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS ingredient_thaw_batches (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    ingredient_id        INTEGER NOT NULL,
    ingredient_name      TEXT NOT NULL,
    amount               REAL NOT NULL,
    unit                 TEXT DEFAULT 'g',
    started_at           TEXT DEFAULT (datetime('now','localtime')),
    expected_complete_at TEXT DEFAULT '',
    completed_at         TEXT DEFAULT '',
    status               TEXT DEFAULT 'thawing',
    extended_count       INTEGER DEFAULT 0,
    notes                TEXT DEFAULT '',
    created_at           TEXT DEFAULT (datetime('now','localtime')),
    updated_at           TEXT DEFAULT (datetime('now','localtime'))
  )`);

  // ── orders ────────────────────────────────────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY, order_number TEXT NOT NULL,
    store_id TEXT NOT NULL DEFAULT 'store_001',
    customer_name TEXT DEFAULT '', customer_phone TEXT DEFAULT '',
    customer_line_id TEXT DEFAULT '', items TEXT NOT NULL,
    payment_method TEXT NOT NULL DEFAULT 'cash',
    subtotal REAL NOT NULL, total REAL NOT NULL, note TEXT DEFAULT '',
    status TEXT DEFAULT 'completed', webhook_sent INTEGER DEFAULT 0,
    received_amount REAL DEFAULT 0, change_amount REAL DEFAULT 0,
    void_reason TEXT DEFAULT '', voided_at TEXT DEFAULT '',
    updated_at TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`);
  const orderMigrations = [
    'ALTER TABLE orders ADD COLUMN store_id TEXT NOT NULL DEFAULT \'store_001\'',
    'ALTER TABLE orders ADD COLUMN received_amount REAL DEFAULT 0',
    'ALTER TABLE orders ADD COLUMN change_amount REAL DEFAULT 0',
    'ALTER TABLE orders ADD COLUMN void_reason TEXT DEFAULT ""',
    'ALTER TABLE orders ADD COLUMN voided_at TEXT DEFAULT ""',
    'ALTER TABLE orders ADD COLUMN updated_at TEXT DEFAULT ""',
    'ALTER TABLE orders ADD COLUMN order_mode TEXT DEFAULT "dine_in"',
    'ALTER TABLE orders ADD COLUMN order_status TEXT DEFAULT "completed"',
    'ALTER TABLE orders ADD COLUMN table_number TEXT DEFAULT ""',
    'ALTER TABLE orders ADD COLUMN guest_count INTEGER DEFAULT 0',
    'ALTER TABLE orders ADD COLUMN pickup_name TEXT DEFAULT ""',
    'ALTER TABLE orders ADD COLUMN pickup_time TEXT DEFAULT ""',
    'ALTER TABLE orders ADD COLUMN delivery_platform TEXT DEFAULT ""',
    'ALTER TABLE orders ADD COLUMN delivery_address TEXT DEFAULT ""',
    'ALTER TABLE orders ADD COLUMN estimated_delivery TEXT DEFAULT ""',
    'ALTER TABLE orders ADD COLUMN platform_commission_rate REAL DEFAULT 0',
    'ALTER TABLE orders ADD COLUMN platform_commission_amount REAL DEFAULT 0',
    'ALTER TABLE orders ADD COLUMN store_actual_income REAL DEFAULT 0',
    'ALTER TABLE orders ADD COLUMN delivery_fee REAL DEFAULT 0',
    'ALTER TABLE orders ADD COLUMN discount_amount REAL DEFAULT 0',
    'ALTER TABLE orders ADD COLUMN platform_order_no TEXT DEFAULT ""',
    'ALTER TABLE orders ADD COLUMN delivery_status TEXT DEFAULT ""',
    'ALTER TABLE orders ADD COLUMN uuid TEXT DEFAULT NULL',
    'ALTER TABLE orders ADD COLUMN sync_status TEXT DEFAULT "synced"',
    'ALTER TABLE orders ADD COLUMN device_id TEXT DEFAULT ""',
    'ALTER TABLE orders ADD COLUMN kitchen_status TEXT DEFAULT "pending"',
    'ALTER TABLE orders ADD COLUMN payment_status TEXT DEFAULT "paid"',
    'ALTER TABLE orders ADD COLUMN discount_type TEXT DEFAULT "none"',
    'ALTER TABLE orders ADD COLUMN source TEXT DEFAULT "pos"',
    'ALTER TABLE orders ADD COLUMN customer_line_id TEXT DEFAULT ""',
    'ALTER TABLE orders ADD COLUMN payment_method TEXT DEFAULT "cash"',
    'ALTER TABLE orders ADD COLUMN payment_category TEXT DEFAULT "cash"',
    // hotfix13-BUG6：LinePay 已付款訂單取消時的待退款流程
    'ALTER TABLE orders ADD COLUMN refund_status TEXT DEFAULT ""',
    'ALTER TABLE orders ADD COLUMN refund_note TEXT DEFAULT ""',
    'ALTER TABLE orders ADD COLUMN refunded_at TEXT DEFAULT ""',
    // fix18-10-hotfix23-E：LINE 會員入口 —— 訂單會員綁定（未登入訂單維持空字串，不影響
    // 既有訂單；沿用專案既有「try/catch ALTER TABLE」safe migration 慣例，可重複執行）
    'ALTER TABLE orders ADD COLUMN line_user_id TEXT DEFAULT ""',
    // H1.4.12 Phase 3C R34：標準 LINE 訂單建立當下就把「這張訂單消耗的是
    // line_quota_sold 還是 line_preorder_sold」明確記下來，cancel/void
    // 從此不用再從 persisted pickup_time 字串猜。只允許 'quota'／
    // 'preorder'／NULL 三種值；NULL 代表「非標準 LINE 訂單，或既有 legacy
    // 資料尚未／無法安全判定」，絕對不能預設成 'quota'。不對外公開 API。
    'ALTER TABLE orders ADD COLUMN line_counter_bucket TEXT DEFAULT NULL',
    // H1.4.12 Phase 3C R42：只知道「這張訂單占用 quota 還是 preorder」
    // （line_counter_bucket）還不夠——同一張訂單可能混合「quota-enabled」
    // 與「quota-disabled」商品，取消時如果對 order.items 裡每一項都無條件
    // 扣，會錯誤地把從未真正被扣過的商品也一起扣掉（phantom decrement，
    // 已用真實混合商品訂單重現）。這裡另外記下「建立當下、逐商品」真正
    // 讓 counter 增加的 product_id/qty 快照，取消/作廢時只依這份快照
    // 精確恢復，不重新用 order.items 或當前商品設定去猜。只允許 NULL 或
    // 合法 JSON 陣列字串。
    'ALTER TABLE orders ADD COLUMN line_counter_allocation_snapshot TEXT DEFAULT NULL',
  ];
  orderMigrations.forEach(sql => { try { w._db.run(sql); w._save(); } catch {} });

  // Migration: 補上所有現有訂單的 store_id
  try {
    w._db.run(`UPDATE orders SET store_id='store_001' WHERE store_id IS NULL OR store_id=''`);
    w._save();
  } catch {}

  // payment_category 資料補全
  try {
    w._db.run(`
      UPDATE orders SET payment_category = CASE
        WHEN payment_method IN ('cash','現金','現場付款') THEN 'cash'
        ELSE 'non_cash'
      END
      WHERE payment_category IS NULL OR payment_category = ''
    `);
    w._save();
  } catch(e) { console.error('[db] payment_category migration error:', e.message); }

  // Migration: 修復 LINE 訂單 id
  try {
    w._db.run(`UPDATE orders SET id = uuid
            WHERE (id IS NULL OR id = '')
              AND uuid IS NOT NULL AND uuid != ''`);
    w._db.run(`UPDATE orders SET id = order_number
            WHERE (id IS NULL OR id = '')
              AND order_number IS NOT NULL AND order_number != ''`);
    w._save();
  } catch {}

  // ── order_logs ────────────────────────────────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS order_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id TEXT NOT NULL DEFAULT 'store_001',
    order_id TEXT NOT NULL, order_number TEXT NOT NULL,
    action TEXT NOT NULL DEFAULT 'modify', reason TEXT DEFAULT '',
    operator TEXT DEFAULT 'staff', before_data TEXT DEFAULT '',
    after_data TEXT DEFAULT '', before_total REAL DEFAULT 0,
    after_total REAL DEFAULT 0, amount_diff REAL DEFAULT 0,
    before_payment TEXT DEFAULT '', after_payment TEXT DEFAULT '',
    before_received REAL DEFAULT 0, after_received REAL DEFAULT 0,
    before_change REAL DEFAULT 0, after_change REAL DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`);
  try { w._db.run('ALTER TABLE order_logs ADD COLUMN store_id TEXT NOT NULL DEFAULT \'store_001\''); w._save(); } catch {}

  // ── customers ─────────────────────────────────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS customers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id TEXT NOT NULL DEFAULT 'store_001',
    name TEXT DEFAULT '',
    phone TEXT, line_id TEXT DEFAULT '',
    total_spent REAL DEFAULT 0, visit_count INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  )`);
  try { w._db.run('ALTER TABLE customers ADD COLUMN store_id TEXT NOT NULL DEFAULT \'store_001\''); w._save(); } catch {}
  try { w._db.run(`UPDATE customers SET store_id='store_001' WHERE store_id IS NULL OR store_id=''`); w._save(); } catch {}

  // ── settings ─────────────────────────────────────────────────────────────────
  // fix8：徹底解決舊版 key PRIMARY KEY 問題
  //
  // 舊版 settings 可能有兩種問題 schema：
  //   (A) key TEXT PRIMARY KEY, value TEXT           ← 最老版本
  //   (B) id INTEGER PK, store_id, key, value        ← R1 初版
  //   (C) store_id, key, value (正確，但 key 可能仍是 PK) ← fix7 狀態
  //
  // 問題：只要 key 是 PRIMARY KEY，不同 store 就無法有同名 key（跨店衝突）。
  // ALTER TABLE 無法改變 PRIMARY KEY，唯一解法是重建表。
  //
  // 最終目標 schema：
  //   store_id TEXT NOT NULL DEFAULT 'store_001'
  //   key      TEXT NOT NULL
  //   value    TEXT NOT NULL DEFAULT ''
  //   PRIMARY KEY (store_id, key)        ← 複合 PK，允許不同 store 有同名 key
  //
  // 重建條件：key 欄位的 PRAGMA pk 值 > 0（表示 key 是 PRIMARY KEY 的一部分）
  //           且 store_id 欄位的 pk 值 = 0（表示複合 PK 尚未建立）
  // 可重複執行：CREATE TABLE settings_new → INSERT OR IGNORE → DROP → RENAME
  //             若 settings_new 已存在（上次重建未完成），先 DROP 再建

  (() => {
    // ── settings 表重建 Migration（fix8）─────────────────────
    //
    // 處理三種舊版 schema：
    //   A) key TEXT PRIMARY KEY, value TEXT                 ← 最老版，key 全域唯一
    //   B) id INTEGER PK, store_id, key, value             ← R1 初版，UNIQUE(store_id,key)
    //   C) key TEXT PK + store_id（ALTER TABLE 後加）       ← fix7 狀態
    //
    // 目標：PRIMARY KEY (store_id, key)，允許不同 store 有同名 key。
    //
    // 執行順序：
    //   1. PRAGMA 讀取現有欄位與 PK 資訊
    //   2. 表不存在 → 直接建立正確版本，結束
    //   3. 已是正確複合 PK → 補資料，結束
    //   4. 需重建：
    //      4a. 若缺少 store_id 欄位 → 先 ALTER TABLE ADD（確保搬移時有值）
    //      4b. 補填 store_id = 'store_001'
    //      4c. CREATE settings_new → INSERT OR IGNORE → DROP → RENAME

    // 步驟 1：取得現有 schema
    let pragmaRows = [];
    try {
      const r = w._db.exec('PRAGMA table_info(settings)');
      pragmaRows = r.length > 0 ? r[0].values : [];
    } catch {}

    const colMeta = {};
    pragmaRows.forEach(r => { colMeta[String(r[1]).toLowerCase()] = { pk: Number(r[5]) }; });

    const hasStoreId    = 'store_id' in colMeta;
    const hasKey        = 'key'      in colMeta;
    const hasValue      = 'value'    in colMeta;
    const tableNotExist = pragmaRows.length === 0;
    const alreadyCorrect = hasStoreId && hasKey &&
      colMeta['store_id'].pk > 0 && colMeta['key'].pk > 0;

    // 步驟 2：表不存在 → 建立正確版本
    if (tableNotExist) {
      console.log('[DB] settings: 建立新表（複合 PK）');
      w._db.run(`CREATE TABLE settings (
        store_id TEXT NOT NULL DEFAULT 'store_001',
        key      TEXT NOT NULL,
        value    TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (store_id, key)
      )`);
      w._save();
      return;
    }

    // 步驟 3：已是正確複合 PK → 只補資料，跳過重建
    if (alreadyCorrect) {
      console.log('[DB] settings: schema 正確（複合 PK），跳過重建');
      try {
        w._db.run("UPDATE settings SET store_id='store_001' WHERE store_id IS NULL OR store_id=''");
        w._save();
      } catch {}
      return;
    }

    // 步驟 4：需要重建
    console.log('[DB] settings: 偵測到舊版 schema，開始重建...', JSON.stringify(colMeta));

    // 步驟 4a：若缺少 store_id 欄位，先 ALTER TABLE ADD
    // 目的：確保後面 INSERT ... SELECT store_id FROM settings 不會崩潰
    if (!hasStoreId) {
      try {
        w._db.run("ALTER TABLE settings ADD COLUMN store_id TEXT NOT NULL DEFAULT 'store_001'");
        w._save();
        console.log('[DB] settings: 暫時新增 store_id 欄位（待重建完成）');
      } catch(e) {
        // 若 ALTER 失敗（極少情況），繼續嘗試重建
        console.warn('[DB] settings ALTER store_id 失敗，繼續重建:', e.message);
      }
    }

    // 步驟 4b：補填 store_id 空值
    try {
      w._db.run("UPDATE settings SET store_id='store_001' WHERE store_id IS NULL OR store_id=''");
      w._save();
    } catch {}

    // 步驟 4c：重建表
    try { w._db.run('DROP TABLE IF EXISTS settings_new'); } catch {}

    w._db.run(`CREATE TABLE settings_new (
      store_id TEXT NOT NULL DEFAULT 'store_001',
      key      TEXT NOT NULL,
      value    TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (store_id, key)
    )`);

    // 搬移資料（store_id 現在必定存在）
    if (hasValue) {
      w._db.run(`INSERT OR IGNORE INTO settings_new (store_id, key, value)
        SELECT COALESCE(NULLIF(TRIM(store_id), ''), 'store_001'),
               key,
               COALESCE(value, '')
        FROM settings`);
    } else if (hasKey) {
      w._db.run(`INSERT OR IGNORE INTO settings_new (store_id, key, value)
        SELECT 'store_001', key, '' FROM settings`);
    }

    w._db.run('DROP TABLE settings');
    w._db.run('ALTER TABLE settings_new RENAME TO settings');
    w._save();

    // 驗證
    const verify = w._db.exec('PRAGMA table_info(settings)');
    const verPk  = (verify[0]?.values || []).filter(r => Number(r[5]) > 0).map(r => r[1]);
    console.log('[DB] settings 重建完成，PRIMARY KEY:', verPk.join('+'));
    if (!verPk.includes('store_id') || !verPk.includes('key')) {
      console.error('[DB] settings 重建驗證失敗：複合 PK 未正確建立！');
    }
  })();

  // ── payment_methods ───────────────────────────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS payment_methods (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id TEXT NOT NULL DEFAULT 'store_001',
    name TEXT NOT NULL, code TEXT NOT NULL,
    icon TEXT DEFAULT '',
    is_active INTEGER DEFAULT 1, sort_order INTEGER DEFAULT 0, is_default INTEGER DEFAULT 0,
    enable_for_dine_in INTEGER DEFAULT 1, enable_for_takeout INTEGER DEFAULT 1,
    enable_for_delivery INTEGER DEFAULT 1, allow_edit_when_platform_order INTEGER DEFAULT 1,
    gateway_code TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  )`);
  try { w._db.run('ALTER TABLE payment_methods ADD COLUMN store_id TEXT NOT NULL DEFAULT \'store_001\''); w._save(); } catch {}
  try { w._db.run(`UPDATE payment_methods SET store_id='store_001' WHERE store_id IS NULL OR store_id=''`); w._save(); } catch {}

  // fix16k-04: 付款方式 schema 遷移 + 全店 backfill（啟動時執行）
  // 新增：偵測並重建含錯誤 UNIQUE(code) 的舊表，修正多店 SaaS 架構衝突
  try {
    const { ensurePaymentMethodsSchema, ensureDefaultPaymentMethods } = require('../routes/payment-methods');

    // 建立完整 db wrapper（run 包含 _save）
    const pmDb = {
      _db:   w._db,
      _save: () => w._save(),
      run:   (sql, params=[]) => {
        const stmt = w._db.prepare(sql);
        stmt.run(Array.isArray(params) ? params : [params]);
        stmt.free();
        w._save();
      },
      get:   (sql, params=[]) => w.get(sql, params),
      all:   (sql, params=[]) => w.all(sql, params),
    };

    // Step 1: schema 修復（含偵測 UNIQUE(code) → 重建表 + 補欄位 + 建正確 index）
    ensurePaymentMethodsSchema(pmDb);

    // Step 2: 逐店補齊 6 筆（含啟動時已存在的所有 stores）
    const allStores = w.all('SELECT store_id FROM stores');
    allStores.forEach(({ store_id }) => ensureDefaultPaymentMethods(store_id, pmDb));
    console.log('[DB] fix16k-04: 付款方式 backfill 完成，共掃描', allStores.length, '家店');
  } catch(e) { console.error('[DB] fix16k-04: backfill error:', e.message); }

  // ── payment_gateways ──────────────────────────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS payment_gateways (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id TEXT NOT NULL DEFAULT 'store_001',
    name TEXT NOT NULL, code TEXT NOT NULL,
    is_active INTEGER DEFAULT 0, mode TEXT DEFAULT 'test',
    api_key TEXT DEFAULT '', secret_key TEXT DEFAULT '',
    merchant_id TEXT DEFAULT '', webhook_url TEXT DEFAULT '',
    callback_url TEXT DEFAULT '', extra_config TEXT DEFAULT '{}',
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  )`);
  try { w._db.run('ALTER TABLE payment_gateways ADD COLUMN store_id TEXT NOT NULL DEFAULT \'store_001\''); w._save(); } catch {}
  try { w._db.run(`UPDATE payment_gateways SET store_id='store_001' WHERE store_id IS NULL OR store_id=''`); w._save(); } catch {}
  // fix16d: 建立 UNIQUE INDEX (store_id, code) — 讓 INSERT OR IGNORE 正確去重
  // 若有重複資料先清理，再建 index
  try {
    w._db.run(`DELETE FROM payment_gateways WHERE rowid NOT IN (
      SELECT MIN(rowid) FROM payment_gateways GROUP BY store_id, code
    )`);
    w._db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_pg_store_code ON payment_gateways(store_id, code)');
    w._save();
  } catch(e) { console.warn('[DB] payment_gateways unique index:', e.message); }

  // fix16d: seedPaymentGateways — 確保每個店家都有 8 個 provider 記錄
  // 只新增缺少的 provider，不覆蓋既有設定
  const GW_PROVIDERS = [
    ['LINE Pay',          'linepay'],
    ['綠界 ECPay',        'ecpay'],
    ['藍新 NewebPay',     'newebpay'],
    ['街口支付',          'jkopay'],
    ['全支付',            'pxpay'],
    ['Apple Pay',         'applepay'],
    ['Google Pay',        'googlepay'],
    ['信用卡刷卡機',      'creditcard_terminal'],
  ];

  function seedPaymentGateways(storeId) {
    GW_PROVIDERS.forEach(([name, code]) => {
      // INSERT OR IGNORE：已存在的記錄不覆蓋
      w._db.run(
        `INSERT OR IGNORE INTO payment_gateways (store_id, name, code, is_active, mode, api_key, secret_key, merchant_id, webhook_url, callback_url, extra_config)
         VALUES (?, ?, ?, 0, 'test', '', '', '', '', '', '{}')`,
        [storeId, name, code]
      );
    });
    w._save();
  }

  // seed store_001
  seedPaymentGateways('store_001');

  // fix16d backfill：掃描所有 stores，補齊沒有 payment_gateways 的店家
  try {
    const allStores = w.all('SELECT store_id FROM stores WHERE active=1');
    allStores.forEach(({ store_id }) => seedPaymentGateways(store_id));
    console.log('[DB] fix16d: payment_gateways backfill 完成，共掃描', allStores.length, '家店');
  } catch(e) { console.error('[DB] fix16d: payment_gateways backfill error:', e.message); }

  // ── devices ───────────────────────────────────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id TEXT NOT NULL DEFAULT 'store_001',
    device_id TEXT NOT NULL,
    device_name TEXT DEFAULT '',
    device_role TEXT DEFAULT 'POS',
    last_seen_at TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`);
  try { w._db.run('ALTER TABLE devices ADD COLUMN store_id TEXT NOT NULL DEFAULT \'store_001\''); w._save(); } catch {}

  // ── delivery_platforms ────────────────────────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS delivery_platforms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id TEXT NOT NULL DEFAULT 'store_001',
    name TEXT NOT NULL,
    commission_rate REAL DEFAULT 0,
    is_active INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  )`);
  try { w._db.run('ALTER TABLE delivery_platforms ADD COLUMN store_id TEXT NOT NULL DEFAULT \'store_001\''); w._save(); } catch {}
  try { w._db.run(`UPDATE delivery_platforms SET store_id='store_001' WHERE store_id IS NULL OR store_id=''`); w._save(); } catch {}

  const platCount = w.get("SELECT COUNT(*) as c FROM delivery_platforms WHERE store_id='store_001'");
  if (!platCount || Number(platCount.c) === 0) {
    const platforms = [
      ['Uber Eats', 30], ['Foodpanda', 35], ['電話訂單', 0],
      ['LINE訂單', 0], ['自送', 0], ['Lalamove', 0]
    ];
    platforms.forEach(([name, rate]) =>
      w._db.run('INSERT INTO delivery_platforms (store_id,name,commission_rate) VALUES (?,?,?)', ['store_001',name, rate])
    );
    w._save();
  }

  // ── fix18-10-hotfix12：delivery_platforms UNIQUE(store_id,name) ──────────
  // 舊版 delivery_platforms 可能有 UNIQUE(name)，導致跨店新增同名平台失敗
  // 修正方式同 hotfix11 ingredients：先清 tmp，再 PRAGMA 查，再重建
  try {
    // 步驟 0：清遺留 tmp/new 表
    const _dpLeftover = (w._db.exec("SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE 'delivery_platforms_%tmp' OR name LIKE 'delivery_platforms_%new')"))?.[0]?.values || [];
    for (const [_tn] of _dpLeftover) {
      try { w._db.run(`DROP TABLE IF EXISTS "${_tn}"`); console.log('[DB] hotfix12: 清除遺留表', _tn); }
      catch(_et) { console.warn('[DB] hotfix12: 無法清除', _tn, _et.message); }
    }

    // 步驟 1：印出目前 schema
    const _dpSql  = (w._db.exec("SELECT sql FROM sqlite_master WHERE type='table' AND name='delivery_platforms'")?.[0]?.values?.[0]?.[0]) || '';
    const _dpIdxs = (w._db.exec("PRAGMA index_list('delivery_platforms')")?.[0]?.values) || [];
    console.log('[DB] hotfix12: delivery_platforms TABLE SQL =>', _dpSql);
    console.log('[DB] hotfix12: PRAGMA index_list =>', JSON.stringify(_dpIdxs));

    // 步驟 2：偵測 UNIQUE(name) — 查每個 unique index 的欄位
    let _dpNeedRebuild = false;
    for (const _ir of _dpIdxs) {
      const _isUniq = _ir[2] === 1;
      const _iName  = _ir[1];
      const _iCols  = (w._db.exec(`SELECT name FROM pragma_index_info('${_iName}')`)?.[0]?.values || []).map(r => r[0]);
      console.log(`[DB] hotfix12:   index "${_iName}" cols=${JSON.stringify(_iCols)} unique=${_isUniq}`);
      if (_isUniq && _iCols.length === 1 && _iCols[0] === 'name') {
        _dpNeedRebuild = true;
        console.log('[DB] hotfix12:   ⚠️  UNIQUE(name) 偵測到，需重建');
      }
    }

    // 步驟 3：重建（不用 transaction）
    if (_dpNeedRebuild) {
      console.log('[DB] hotfix12: 開始重建 delivery_platforms → UNIQUE(store_id, name)...');
      const _dpColRows = w._db.exec("PRAGMA table_info(delivery_platforms)")?.[0]?.values || [];
      const _dpCols    = _dpColRows.map(r => r[1]);
      const _dpSafeDefault = (_dflt) => {
        if (_dflt === null || _dflt === undefined) return '';
        const _s = String(_dflt);
        return /\(/.test(_s) ? ` DEFAULT (${_s})` : ` DEFAULT ${_s}`;
      };
      const _dpColDefs = _dpColRows.map(r => {
        const [, _cn, _ct, _nn, _dflt, _isPk] = r;
        if (_isPk) return `${_cn} INTEGER PRIMARY KEY AUTOINCREMENT`;
        let _def = `${_cn} ${_ct || 'TEXT'}`;
        if (_nn) _def += ' NOT NULL';
        _def += _dpSafeDefault(_dflt);
        return _def;
      }).join(',\n    ');

      const _dpTmp = 'delivery_platforms_h12_new';
      try { w._db.run(`DROP TABLE IF EXISTS "${_dpTmp}"`); } catch {}

      try {
        w._db.run(`CREATE TABLE "${_dpTmp}" (\n    ${_dpColDefs},\n    UNIQUE(store_id, name)\n  )`);
        const _dpOld = w._db.exec('SELECT COUNT(*) FROM delivery_platforms')?.[0]?.values?.[0]?.[0] || 0;
        w._db.run(`INSERT OR IGNORE INTO "${_dpTmp}" (${_dpCols.join(',')}) SELECT ${_dpCols.join(',')} FROM delivery_platforms`);
        const _dpNew = w._db.exec(`SELECT COUNT(*) FROM "${_dpTmp}"`)?.[0]?.values?.[0]?.[0] || 0;
        if (_dpOld !== _dpNew) console.warn(`[DB] hotfix12: 重建跳過 ${_dpOld - _dpNew} 筆重複（同 store_id+name）`);
        w._db.run('DROP TABLE delivery_platforms');
        w._db.run(`ALTER TABLE "${_dpTmp}" RENAME TO delivery_platforms`);
        w._save();
        console.log(`[DB] hotfix12: ✅ 重建完成，保留 ${_dpNew} 筆`);
      } catch(_e2) {
        console.error('[DB] hotfix12: ❌ 重建失敗:', _e2.message);
        try { w._db.run(`DROP TABLE IF EXISTS "${_dpTmp}"`); } catch {}
      }
    } else {
      console.log('[DB] hotfix12: delivery_platforms schema OK，確保 UNIQUE(store_id,name) index 存在');
      try {
        w._db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_delivery_platforms_store_name ON delivery_platforms(store_id, name)');
        w._save();
      } catch {}
    }

    // 步驟 4：驗證
    const _dpFinalSql  = (w._db.exec("SELECT sql FROM sqlite_master WHERE type='table' AND name='delivery_platforms'")?.[0]?.values?.[0]?.[0]) || '';
    const _dpFinalIdxs = (w._db.exec("PRAGMA index_list('delivery_platforms')")?.[0]?.values) || [];
    console.log('[DB] hotfix12: [驗證] TABLE SQL =>', _dpFinalSql);
    for (const _ir of _dpFinalIdxs) {
      const _ic = (w._db.exec(`SELECT name FROM pragma_index_info('${_ir[1]}')`)?.[0]?.values || []).map(r => r[0]);
      console.log(`[DB] hotfix12: [驗證]   index "${_ir[1]}" cols=${JSON.stringify(_ic)} unique=${_ir[2]===1}`);
    }

    // 步驟 5：跨店同名防彈測試
    try {
      w._db.run(`INSERT OR IGNORE INTO delivery_platforms (store_id,name,commission_rate,is_active) VALUES ('__h12_s1__','__h12_test__',0,1)`);
      w._db.run(`INSERT OR IGNORE INTO delivery_platforms (store_id,name,commission_rate,is_active) VALUES ('__h12_s2__','__h12_test__',0,1)`);
      const _tc = w._db.exec("SELECT COUNT(*) FROM delivery_platforms WHERE name='__h12_test__'")?.[0]?.values?.[0]?.[0] || 0;
      w._db.run(`DELETE FROM delivery_platforms WHERE name='__h12_test__'`);
      w._save();
      if (_tc >= 2) console.log('[DB] hotfix12: ✅ 跨店同名測試通過');
      else console.error('[DB] hotfix12: ❌ 跨店同名測試失敗，UNIQUE(name) 仍存在！count=', _tc);
    } catch(_et) { console.error('[DB] hotfix12: ❌ 跨店同名測試例外:', _et.message); }
  } catch(_e) { console.error('[DB] hotfix12: 頂層失敗:', _e.message); }


  // ── Seed categories ────────────────────────────────────
  const catCount = w.get("SELECT COUNT(*) as c FROM categories WHERE store_id='store_001'");
  if (!catCount || Number(catCount.c) === 0) {
    [['主食','🍚',1],['小菜','🥗',2],['飲料','🧋',3]].forEach(([name,icon,sort]) =>
      w._db.run('INSERT INTO categories (store_id,name,icon,sort_order,is_active) VALUES (?,?,?,?,1)', ['store_001',name,icon,sort])
    );
    w._save();
  }

  // ── Seed products ─────────────────────────────────────
  const prodCount = w.get("SELECT COUNT(*) as c FROM products WHERE store_id='store_001'");
  if (!prodCount || Number(prodCount.c) === 0) {
    const catIdMap = {};
    w.all("SELECT id,name FROM categories WHERE store_id='store_001'").forEach(c => { catIdMap[c.name] = c.id; });
    const items = [
      ['冷拌麻油腰子','主食',150,1],['滷肉飯','主食',60,2],['排骨飯','主食',120,3],
      ['雞腿便當','主食',130,4],['燙青菜','小菜',30,5],['滷蛋','小菜',20,6],
      ['豆腐','小菜',35,7],['紅燒豆腐','小菜',45,8],['珍珠奶茶','飲料',50,9],
      ['紅茶','飲料',25,10],['綠茶','飲料',25,11],['冬瓜茶','飲料',30,12],
    ];
    items.forEach(([n,c,p,o]) => {
      const cid = catIdMap[c] || 0;
      w._db.run(
        'INSERT INTO products (store_id,name,category,category_id,price,sort_order) VALUES (?,?,?,?,?,?)', ['store_001',n,c,cid,p,o]
      );
    });
    w._save();
  }

  // ── Settings defaults（per-store）────────────────────
  // fix7：改用 SELECT key（不依賴 id 欄位），並改用 INSERT OR IGNORE
  const sd = (storeId, k, v) => {
    try {
      w._db.run('INSERT OR IGNORE INTO settings (store_id,key,value) VALUES (?,?,?)', [storeId, k, v]);
    } catch(e) { console.error('[DB] sd() error:', e.message); }
  };
  const sid = 'store_001';
  sd(sid,'shop_name','脆豬腰'); sd(sid,'n8n_webhook_url',''); sd(sid,'line_channel_token','');
  sd(sid,'tax_rate','0'); sd(sid,'receipt_footer','感謝您的光臨！歡迎再次惠顧');
  sd(sid,'printer_enabled','0'); sd(sid,'printer_type','network');
  sd(sid,'printer_ip','192.168.1.100'); sd(sid,'printer_port','9100');
  sd(sid,'auto_print','0'); sd(sid,'auto_drawer','0');
  sd(sid,'shop_logo',''); sd(sid,'shop_cover',''); sd(sid,'shop_address','');
  sd(sid,'shop_google_map',''); sd(sid,'shop_hours',''); sd(sid,'shop_announcement','');
  // Phase 3：AI 行銷中心 Brand Context 用（新增，全部 INSERT OR IGNORE，不影響既有 key）
  sd(sid,'shop_slogan',''); sd(sid,'shop_line_url',''); sd(sid,'shop_facebook_url','');
  sd(sid,'shop_instagram_url',''); sd(sid,'brand_tone',''); sd(sid,'brand_cta_template','');
  sd(sid,'line_order_enabled','1'); sd(sid,'line_order_min_amount','0');
  sd(sid,'n8n_new_order_webhook',''); sd(sid,'n8n_status_change_webhook','');
  sd(sid,'line_ordering_enabled','1');
  sd(sid,'line_business_hours_enabled','0');
  sd(sid,'line_business_hours', JSON.stringify({
    mon:{open:'09:00',close:'21:00',enabled:true},
    tue:{open:'09:00',close:'21:00',enabled:true},
    wed:{open:'09:00',close:'21:00',enabled:true},
    thu:{open:'09:00',close:'21:00',enabled:true},
    fri:{open:'09:00',close:'21:00',enabled:true},
    sat:{open:'09:00',close:'21:00',enabled:true},
    sun:{open:'09:00',close:'21:00',enabled:false},
  }));
  sd(sid,'pickup_enabled','1'); sd(sid,'delivery_enabled','1');
  sd(sid,'pickup_business_hours_enabled','0'); sd(sid,'delivery_business_hours_enabled','0');
  sd(sid,'line_today_closed','0'); sd(sid,'line_today_closed_date','');
  sd(sid,'same_day_preorder_minutes','30'); sd(sid,'next_day_preorder_hours','2');
  sd(sid,'line_closed_weekdays','[]'); sd(sid,'line_closed_dates','[]');
  sd(sid,'line_payment_cash_enabled','1'); sd(sid,'line_payment_linepay_enabled','1');
  sd(sid,'line_payment_transfer_enabled','1'); sd(sid,'line_payment_platform_enabled','0');
  sd(sid,'line_payment_credit_card_enabled','0');

  // ── LINE 接單與可售管理中心 v1 ─────────────────────────
  // 外帶規則
  sd(sid,'takeout_enabled','1');
  sd(sid,'takeout_cutoff_time','');
  sd(sid,'takeout_prep_minutes','15');
  sd(sid,'takeout_allow_next_day','1');
  sd(sid,'takeout_business_hours', JSON.stringify({
    mon:{open:'11:00',close:'20:00',enabled:true},
    tue:{open:'11:00',close:'20:00',enabled:true},
    wed:{open:'11:00',close:'20:00',enabled:true},
    thu:{open:'11:00',close:'20:00',enabled:true},
    fri:{open:'11:00',close:'20:00',enabled:true},
    sat:{open:'11:00',close:'20:00',enabled:true},
    sun:{open:'11:00',close:'20:00',enabled:false},
  }));
  // 外送規則
  sd(sid,'delivery_cutoff_time','');
  sd(sid,'delivery_prep_minutes','30');
  sd(sid,'delivery_allow_next_day','1');
  sd(sid,'delivery_business_hours', JSON.stringify({
    mon:{open:'11:00',close:'21:00',enabled:true},
    tue:{open:'11:00',close:'21:00',enabled:true},
    wed:{open:'11:00',close:'21:00',enabled:true},
    thu:{open:'11:00',close:'21:00',enabled:true},
    fri:{open:'11:00',close:'21:00',enabled:true},
    sat:{open:'11:00',close:'21:00',enabled:true},
    sun:{open:'11:00',close:'21:00',enabled:false},
  }));
  // 公休日 / 店休日（已有 line_closed_weekdays / line_closed_dates，沿用）
  // 跨日最短預訂時間（小時）
  sd(sid,'next_day_min_hours','2');

  w._save();

  // ── fix18-05：orders 補欄位（safe migration）──────────
  // coupon_code / original_total — 優惠券折扣相關
  // discount_amount 已存在（orderMigrations 中），不重複新增
  try { w._db.run('ALTER TABLE orders ADD COLUMN coupon_code TEXT DEFAULT ""'); w._save(); } catch {}
  try { w._db.run('ALTER TABLE orders ADD COLUMN original_total REAL DEFAULT 0'); w._save(); } catch {}

  // ── fix18-05：coupons（優惠券主表）────────────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS coupons (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id           TEXT NOT NULL DEFAULT 'store_001',
    code               TEXT NOT NULL,
    name               TEXT NOT NULL DEFAULT '',
    discount_type      TEXT NOT NULL DEFAULT 'fixed',
    discount_value     REAL NOT NULL DEFAULT 0,
    min_amount         REAL NOT NULL DEFAULT 0,
    start_at           TEXT DEFAULT '',
    end_at             TEXT DEFAULT '',
    max_usage          INTEGER DEFAULT 0,
    max_usage_per_phone INTEGER DEFAULT 0,
    enabled            INTEGER NOT NULL DEFAULT 1,
    created_at         TEXT DEFAULT (datetime('now','localtime')),
    updated_at         TEXT DEFAULT (datetime('now','localtime')),
    UNIQUE(store_id, code)
  )`);
  w._save();

  // ── fix18-05：coupon_redemptions（使用紀錄）────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS coupon_redemptions (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id        TEXT NOT NULL DEFAULT 'store_001',
    coupon_id       INTEGER NOT NULL,
    coupon_code     TEXT NOT NULL,
    order_id        TEXT NOT NULL,
    order_number    TEXT NOT NULL,
    customer_phone  TEXT NOT NULL DEFAULT '',
    discount_amount REAL NOT NULL DEFAULT 0,
    original_total  REAL NOT NULL DEFAULT 0,
    final_total     REAL NOT NULL DEFAULT 0,
    created_at      TEXT DEFAULT (datetime('now','localtime'))
  )`);
  // 防止同一訂單重複寫入 redemption
  try {
    w._db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_coupon_redemptions_order ON coupon_redemptions(store_id, order_id)');
    w._save();
  } catch(e) { console.warn('[DB] coupon_redemptions unique index:', e.message); }
  w._save();

  // ── fix18-06：orders 補欄位（Google Maps 外送距離計費）──
  try { w._db.run('ALTER TABLE orders ADD COLUMN delivery_address_note TEXT DEFAULT ""'); w._save(); } catch {}
  try { w._db.run('ALTER TABLE orders ADD COLUMN delivery_lat TEXT DEFAULT ""'); w._save(); } catch {}
  try { w._db.run('ALTER TABLE orders ADD COLUMN delivery_lng TEXT DEFAULT ""'); w._save(); } catch {}
  try { w._db.run('ALTER TABLE orders ADD COLUMN delivery_distance_km REAL DEFAULT 0'); w._save(); } catch {}
  try { w._db.run('ALTER TABLE orders ADD COLUMN delivery_maps_url TEXT DEFAULT ""'); w._save(); } catch {}
  // ── C3：距離級距滿額免運 metadata（非破壞性新增；欄位已存在時 catch 吞掉即可，
  // 不重建 orders 表、不改變既有 delivery_fee 欄位語意——delivery_fee 依然只存
  // 最終實收外送費，delivery_fee_meta 是額外的 JSON 明細快照，供後台顯示用）──
  try { w._db.run('ALTER TABLE orders ADD COLUMN delivery_fee_meta TEXT DEFAULT ""'); w._save(); } catch {}
  // delivery_address & delivery_fee 已在 orderMigrations 中，不重複新增

  // ── fix18-06 → C3：settings seed（外送距離費率設定）──────────
  // C3：新店/尚未設定過規則的店，預設改用新版「距離級距＋各級距獨立滿額免運」schema
  // （需求文件三）。這裡沿用既有 deliverySeeds.forEach()「只在 key 完全不存在時才寫入」
  // 的邏輯（見下方 if (!existing)），因此绝不會覆蓋任何已經設定過規則的既有店家；
  // 「套用建議級距」按鈕（後台 UI）使用同一份預設值，見 DELIVERY_FEE_SUGGESTED_RULES。
  const DELIVERY_FEE_SUGGESTED_RULES = require('./deliveryFeeSuggestedRules');
  const deliveryFeeRulesDefault = JSON.stringify(DELIVERY_FEE_SUGGESTED_RULES);
  const deliverySeeds = [
    ['store_address',                 ''],
    ['store_lat',                     ''],
    ['store_lng',                     ''],
    ['delivery_distance_fee_enabled', '1'],
    ['delivery_distance_fee_rules',   deliveryFeeRulesDefault],
    ['delivery_max_distance_km',      '7'],
    ['delivery_basic_fee',            '50'],
    ['delivery_free_threshold',       '1000'],
    ['coupon_apply_to_delivery_fee',  '0'],
  ];
  deliverySeeds.forEach(([k, v]) => {
    try {
      const existing = w.get('SELECT value FROM settings WHERE store_id=? AND key=?', ['store_001', k]);
      if (!existing) {
        w._db.run('INSERT OR IGNORE INTO settings (store_id,key,value) VALUES (?,?,?)', ['store_001', k, v]);
        w._save();
      }
    } catch(e) { console.warn('[DB] delivery seed:', k, e.message); }
  });

  // ── licenses ─────────────────────────────────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS licenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id   TEXT NOT NULL UNIQUE,
    store_name TEXT NOT NULL DEFAULT '預設店家',
    plan       TEXT NOT NULL DEFAULT 'basic',
    active     INTEGER NOT NULL DEFAULT 1,
    features   TEXT NOT NULL DEFAULT '{}',
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  )`);
  w._save();

  const licCount = w.get('SELECT COUNT(*) as c FROM licenses');
  if (!licCount || Number(licCount.c) === 0) {
    // fix16d: Pro 方案標準 features（payment_api=true）
    const PRO_FEATURES = JSON.stringify({
      order: true, orders: true, products: true, reports: true, print: true,
      inventory: true, line_order: true, delivery: true,
      marketing: false, member: false, coupon: false, label_print: true,
      payment_api: true,
      payment_methods: true
    });
    w._db.run(
      `INSERT INTO licenses (store_id, store_name, plan, active, features) VALUES (?,?,?,?,?)`,
      ['store_001', '脆豬腰', 'pro', 1, PRO_FEATURES]
    );
    w._save();
  } else {
    // 若已有 default_store，更新為 store_001 脆豬腰
    try {
      w._db.run(`UPDATE licenses SET store_id='store_001', store_name='脆豬腰' WHERE store_id='default_store'`);
      w._save();
    } catch {}
  }

  // ── fix18-09F：商品分析群組 ────────────────────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS product_analysis_groups (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id    TEXT NOT NULL DEFAULT 'store_001',
    group_name  TEXT NOT NULL,
    description TEXT DEFAULT '',
    enabled     INTEGER NOT NULL DEFAULT 1,
    sort_order  INTEGER DEFAULT 0,
    created_at  TEXT DEFAULT (datetime('now','localtime')),
    updated_at  TEXT DEFAULT (datetime('now','localtime'))
  )`);
  w._save();

  w._db.run(`CREATE TABLE IF NOT EXISTS product_analysis_group_items (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id     TEXT NOT NULL DEFAULT 'store_001',
    group_id     INTEGER NOT NULL,
    product_id   INTEGER DEFAULT 0,
    product_name TEXT NOT NULL DEFAULT '',
    created_at   TEXT DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (group_id) REFERENCES product_analysis_groups(id) ON DELETE CASCADE
  )`);
  w._save();

  // Index for fast lookup
  try {
    w._db.run('CREATE INDEX IF NOT EXISTS idx_pag_store ON product_analysis_groups(store_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_pagi_group ON product_analysis_group_items(group_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_pagi_store ON product_analysis_group_items(store_id)');
    w._save();
  } catch(e) { console.warn('[DB] product_analysis index:', e.message); }

  // ── fix18-09F-hotfix4：歷史品名別名表 ────────────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS product_analysis_group_aliases (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id   TEXT NOT NULL DEFAULT 'store_001',
    group_id   INTEGER NOT NULL,
    alias_name TEXT NOT NULL DEFAULT '',
    created_at TEXT DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (group_id) REFERENCES product_analysis_groups(id) ON DELETE CASCADE
  )`);
  w._save();

  try {
    w._db.run('CREATE INDEX IF NOT EXISTS idx_paga_group ON product_analysis_group_aliases(group_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_paga_store ON product_analysis_group_aliases(store_id)');
    w._save();
  } catch(e) { console.warn('[DB] product_analysis_aliases index:', e.message); }

  // ── Business Calendar V2：營業行事曆（特殊營業日 / 休假日期覆蓋層）──
  // safe migration：只用 CREATE TABLE IF NOT EXISTS，絕不 DROP / 重建 / 清空既有資料
  // 專案沒有 tenant_id 概念，沿用既有慣例，僅用 store_id 隔離
  w._db.run(`CREATE TABLE IF NOT EXISTS store_business_calendar (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id             TEXT NOT NULL,
    start_date           TEXT NOT NULL,
    end_date             TEXT NOT NULL,
    mode                 TEXT NOT NULL DEFAULT 'closed',
    reason               TEXT DEFAULT '',
    show_reason          INTEGER DEFAULT 1,
    takeout_enabled      INTEGER DEFAULT 1,
    delivery_enabled     INTEGER DEFAULT 1,
    takeout_start_time   TEXT DEFAULT '',
    takeout_end_time     TEXT DEFAULT '',
    delivery_start_time  TEXT DEFAULT '',
    delivery_end_time    TEXT DEFAULT '',
    created_at           TEXT DEFAULT (datetime('now','localtime')),
    updated_at           TEXT DEFAULT (datetime('now','localtime'))
  )`);
  w._save();

  try {
    w._db.run('CREATE INDEX IF NOT EXISTS idx_store_business_calendar_range ON store_business_calendar(store_id, start_date, end_date)');
    w._save();
  } catch(e) { console.warn('[DB] store_business_calendar index:', e.message); }

  // ══════════════════════════════════════════════════════════════════
  // ── fix18-10-hotfix18：LINE 冷藏宅配中心 V1 ─────────────────────────
  // 原則：safe migration，只用 ALTER TABLE ADD COLUMN / CREATE TABLE IF NOT EXISTS，
  // 絕不 DROP / 重建既有 orders、products 資料表或既有欄位。
  // ══════════════════════════════════════════════════════════════════

  // ── orders 補欄位（宅配訂單專用，獨立於外帶/外送欄位）──────────────
  const shippingOrderCols = [
    ['fulfillment_type',        'TEXT DEFAULT ""'],
    ['order_source',            'TEXT DEFAULT ""'],
    ['shipping_recipient_name', 'TEXT DEFAULT ""'],
    ['shipping_phone',          'TEXT DEFAULT ""'],
    ['shipping_postal_code',    'TEXT DEFAULT ""'],
    ['shipping_city',           'TEXT DEFAULT ""'],
    ['shipping_district',       'TEXT DEFAULT ""'],
    ['shipping_address',        'TEXT DEFAULT ""'],
    ['shipping_address_note',   'TEXT DEFAULT ""'],
    ['shipping_arrival_type',   'TEXT DEFAULT ""'],
    ['shipping_arrival_date',   'TEXT DEFAULT ""'],
    ['shipping_fee',            'REAL DEFAULT 0'],
    ['shipping_free_discount',  'REAL DEFAULT 0'],
    ['shipping_carrier_name',   'TEXT DEFAULT ""'],
    ['shipping_status',         'TEXT DEFAULT ""'],
    // V1 保留欄位（不串黑貓 API，僅供未來擴充/手動填寫）
    ['tracking_number',         'TEXT DEFAULT ""'],
    ['carrier_name',            'TEXT DEFAULT ""'],
    ['shipping_note',           'TEXT DEFAULT ""'],
  ];
  shippingOrderCols.forEach(([col, def]) => {
    try { w._db.run(`ALTER TABLE orders ADD COLUMN ${col} ${def}`); w._save(); } catch {}
  });

  // ── products 補欄位（可宅配商品設定）────────────────────────────────
  const shippingProductCols = [
    ['shipping_enabled',           'INTEGER DEFAULT 0'],
    ['shipping_name',              'TEXT DEFAULT ""'],
    ['shipping_spec',              'TEXT DEFAULT ""'],
    ['shipping_sort_order',        'INTEGER DEFAULT 0'],
    ['shipping_upsell',            'INTEGER DEFAULT 0'],
    ['shipping_share_line_stock',  'INTEGER DEFAULT 1'],
  ];
  shippingProductCols.forEach(([col, def]) => {
    try { w._db.run(`ALTER TABLE products ADD COLUMN ${col} ${def}`); w._save(); } catch {}
  });

  // ── settings seed（冷藏宅配設定，全部 INSERT OR IGNORE，不影響既有 key）──
  const shippingSeeds = [
    ['shipping_enabled',              '0'],
    ['shipping_title',                '冷藏宅配'],
    ['shipping_description',          ''],
    ['shipping_notice',               ''],
    ['shipping_storage_note',         '收到後請立即冷藏，建議 48 小時內食用完畢'],
    ['shipping_fee',                  '200'],
    ['shipping_free_threshold',       '1500'],
    ['shipping_min_order_amount',     '150'],
    ['shipping_arrival_days_limit',   '14'],
    ['shipping_lead_days',            '1'],
    ['shipping_closed_weekdays',      '[]'],
    ['shipping_payment_methods',      JSON.stringify(['cash','transfer'])],
    ['shipping_carrier_name',         '黑貓冷藏宅配'],
    ['shipping_allow_arrival_date',   '1'],
    ['shipping_upsell_enabled',       '1'],
  ];
  shippingSeeds.forEach(([k, v]) => {
    try {
      w._db.run('INSERT OR IGNORE INTO settings (store_id,key,value) VALUES (?,?,?)', ['store_001', k, v]);
      w._save();
    } catch(e) { console.warn('[DB] shipping seed:', k, e.message); }
  });

  // ══════════════════════════════════════════════════════════════════
  // ── fix18-10-hotfix19：LINE 冷藏宅配中心 V2 — 多通路商品獨立欄位 ─────
  // 原則：safe migration，若欄位已存在（Hotfix18 已建立 shipping_name /
  // shipping_spec）則略過；只新增缺少的欄位，不動既有資料。
  // ══════════════════════════════════════════════════════════════════
  const multiChannelProductCols = [
    // LINE 通路（line_name/line_price/line_description/line_image_url 已存在，僅補 line_spec）
    ['line_spec',               'TEXT DEFAULT ""'],
    // 宅配通路（shipping_name/shipping_spec 已存在，僅補以下三個）
    ['shipping_price',          'REAL DEFAULT 0'],
    ['shipping_description',    'TEXT DEFAULT ""'],
    ['shipping_image_url',      'TEXT DEFAULT ""'],
  ];
  multiChannelProductCols.forEach(([col, def]) => {
    try { w._db.run(`ALTER TABLE products ADD COLUMN ${col} ${def}`); w._save(); } catch {}
  });

  // ══════════════════════════════════════════════════════════════════
  // ── fix18-10-hotfix21：物流 API 架構預留 V1 ──────────────────────────
  // 原則：safe migration，只用 ALTER TABLE ADD COLUMN / INSERT OR IGNORE，
  // 絕不 DROP / 重建既有 orders 資料表或既有欄位；不改既有訂單資料。
  // 這一版不會有任何流程寫入下列欄位，僅預留架構供未來版本擴充。
  // ══════════════════════════════════════════════════════════════════
  const shippingApiOrderCols = [
    ['shipping_provider',        'TEXT DEFAULT ""'],
    ['shipping_api_status',      'TEXT DEFAULT ""'],
    ['shipping_api_updated_at',  'TEXT DEFAULT ""'],
    ['shipping_api_message',     'TEXT DEFAULT ""'],
  ];
  shippingApiOrderCols.forEach(([col, def]) => {
    try { w._db.run(`ALTER TABLE orders ADD COLUMN ${col} ${def}`); w._save(); } catch {}
  });

  // ── settings 預設值（物流 API 設定，全部 INSERT OR IGNORE，不影響既有 key）──
  const shippingApiSeeds = [
    ['shipping_api_enabled', '0'],
    ['shipping_provider',    'manual'],
    ['shipping_test_mode',   '1'],
  ];
  shippingApiSeeds.forEach(([k, v]) => {
    try {
      w._db.run('INSERT OR IGNORE INTO settings (store_id,key,value) VALUES (?,?,?)', ['store_001', k, v]);
      w._save();
    } catch(e) { console.warn('[DB] shipping api seed:', k, e.message); }
  });

  // ══════════════════════════════════════════════════════════════════
  // ── fix18-10-hotfix23-A：Analytics Foundation（前台轉換事件基礎）───────
  // 原則：safe migration，只用 CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT
  // EXISTS，絕不 DROP / 重建既有資料表。全新獨立資料表，不影響既有報表系統、
  // POS、Android、LINE 外帶外送、冷藏宅配、LINE Pay、優惠券等既有功能。
  // 依專案慣例以 store_id 隔離；本表不含 tenant_id（專案沒有 tenant_id 概念）。
  // ══════════════════════════════════════════════════════════════════
  w._db.run(`CREATE TABLE IF NOT EXISTS analytics_events (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id        TEXT NOT NULL,
    visitor_id      TEXT NOT NULL,
    session_id      TEXT NOT NULL,
    cart_id         TEXT,
    order_id        TEXT,
    event_name      TEXT NOT NULL,
    product_id      INTEGER,
    quantity        INTEGER DEFAULT 1,
    order_mode      TEXT,
    source          TEXT,
    medium          TEXT,
    campaign        TEXT,
    referrer        TEXT,
    landing_page    TEXT,
    fbclid          TEXT,
    gclid           TEXT,
    metadata_json   TEXT,
    created_at      TEXT DEFAULT (datetime('now'))
  )`);
  w._save();

  try {
    w._db.run('CREATE INDEX IF NOT EXISTS idx_analytics_store_created ON analytics_events(store_id, created_at)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_analytics_store_event_created ON analytics_events(store_id, event_name, created_at)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_analytics_store_visitor ON analytics_events(store_id, visitor_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_analytics_store_session ON analytics_events(store_id, session_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_analytics_store_cart ON analytics_events(store_id, cart_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_analytics_store_product_created ON analytics_events(store_id, product_id, created_at)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_analytics_store_order_event ON analytics_events(store_id, order_id, event_name)');
    // fix18-10-hotfix23-D：廣告歸因查詢新增的索引（稽核既有索引後補上缺少的兩個，
    // 其餘 store_id+event_name+created_at／store_id+visitor_id／store_id+order_id 等
    // 既有索引已足夠涵蓋，未重複建立）
    w._db.run('CREATE INDEX IF NOT EXISTS idx_analytics_store_source_created ON analytics_events(store_id, source, created_at)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_analytics_store_campaign_created ON analytics_events(store_id, campaign, created_at)');
    // 防重複寫入 defense-in-depth：logServerEvent() 內已用同步查重擋下重複 purchase/
    // submit_order（Node 單執行緒、查重與寫入之間沒有 await，天然不會被其他請求插入），
    // 這裡再加一道 partial unique index 作保險，即使未來查重邏輯被繞過也不會產生髒資料。
    w._db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_analytics_order_event_unique
      ON analytics_events(store_id, order_id, event_name)
      WHERE order_id IS NOT NULL AND event_name IN ('submit_order','purchase')`);
    w._save();
  } catch(e) { console.warn('[DB] analytics_events index:', e.message); }

  // ══════════════════════════════════════════════════════════════════
  // ── fix18-10-hotfix24-A3：Identity Resolver × Channel × Page Type ─────
  // safe migration：只用 ALTER TABLE ADD COLUMN（PRAGMA 檢查後才補建，同一套
  // 慣例見上面 products 的 _preorderColDefs），絕不 DROP／重建 analytics_events，
  // 絕不新增資料表。舊資料列這些欄位一律是 NULL，讀取端一律當作
  // identity_type=null / order_channel='unknown' / page_type='unknown' 處理
  // （見 utils/analyticsLog.js insertEvent() 與 utils/channelResolver.js）。
  // ══════════════════════════════════════════════════════════════════
  const _analyticsIdentityColDefs = [
    ['identity_key',      'TEXT'],
    ['identity_type',     'TEXT'],
    ['is_estimated_identity', 'INTEGER'],
    ['order_channel',     'TEXT'],
    ['page_type',         'TEXT'],
  ];
  try {
    const _aeExistCols = w.all('PRAGMA table_info(analytics_events)').map(r => r.name);
    let _aeAdded = 0;
    for (const [col, def] of _analyticsIdentityColDefs) {
      if (!_aeExistCols.includes(col)) {
        try {
          w._db.run(`ALTER TABLE analytics_events ADD COLUMN ${col} ${def}`);
          w._save();
          _aeAdded++;
          console.log(`[DB] ✅ analytics_events 補建欄位: ${col}`);
        } catch (e2) {
          console.error(`[DB] ❌ analytics_events 補建失敗 ${col}:`, e2.message);
        }
      }
    }
    if (_aeAdded === 0) console.log('[DB] ✅ analytics_events identity/channel 欄位均已存在');
  } catch (e) {
    console.error('[DB] ❌ PRAGMA table_info(analytics_events) 失敗:', e.message);
  }
  try {
    w._db.run('CREATE INDEX IF NOT EXISTS idx_analytics_store_identity ON analytics_events(store_id, identity_key)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_analytics_store_channel_created ON analytics_events(store_id, order_channel, created_at)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_analytics_store_page_type ON analytics_events(store_id, page_type)');
    w._save();
  } catch(e) { console.warn('[DB] analytics_events identity/channel index:', e.message); }

  // ══════════════════════════════════════════════════════════════════
  // ── fix18-10-hotfix30-B5-R5.1-A：Geo Intelligence — Geo Data Foundation ──
  // safe migration：同上一段 identity/channel 欄位的慣例——只用 PRAGMA
  // table_info 檢查後的 ALTER TABLE ADD COLUMN，絕不 DROP／重建
  // analytics_events，不新增平行的第二套事件系統。舊資料列這些欄位一律是
  // NULL，讀取端一律當作 geo_source='unknown' / geo_confidence='unknown' /
  // geo_resolution='unknown' 處理（見 utils/geoConstants.js UNKNOWN_GEO 與
  // utils/analyticsLog.js insertEvent()）。
  //
  // 決策記錄（十六、資料庫與索引 — 「metadata 擴充 vs 新增專用 dimension
  // table」）：本輪選擇在 analytics_events / orders 上直接擴充欄位，不建立
  // analytics_geo_dimensions 平行表。理由：(1) 這批欄位都是低基數字串
  // （縣市/區/來源/信心/距離帶），不是需要另外正規化的長文字或高頻寫入的
  // 巢狀結構；(2) 直接擴充可用既有的 (store_id, created_at) 系列索引查詢
  // 模式，不需額外 JOIN；(3) 完全比照 hotfix24-A3 identity/channel 欄位已
  // 驗證過的 safe-migration 慣例，回滾方式相同（欄位保留、忽略即可）。
  // 若未來查詢量證明需要專用表，可再評估、不影響本輪。
  // ══════════════════════════════════════════════════════════════════
  const _geoColDefs = [
    ['geo_country',       'TEXT'],
    ['geo_region',        'TEXT'],
    ['geo_city',          'TEXT'],
    ['geo_district',      'TEXT'],
    ['geo_postal_code',   'TEXT'],
    ['geo_source',        'TEXT'],
    ['geo_confidence',    'TEXT'],
    ['geo_resolution',    'TEXT'],
    ['geo_distance_km',   'REAL'],
    ['geo_distance_band', 'TEXT'],
    ['geo_delivery_zone', 'TEXT'],
  ];
  try {
    const _aeGeoExistCols = w.all('PRAGMA table_info(analytics_events)').map(r => r.name);
    let _aeGeoAdded = 0;
    for (const [col, def] of _geoColDefs) {
      if (!_aeGeoExistCols.includes(col)) {
        try {
          w._db.run(`ALTER TABLE analytics_events ADD COLUMN ${col} ${def}`);
          w._save();
          _aeGeoAdded++;
          console.log(`[DB] ✅ analytics_events 補建 Geo 欄位: ${col}`);
        } catch (e2) {
          console.error(`[DB] ❌ analytics_events Geo 欄位補建失敗 ${col}:`, e2.message);
        }
      }
    }
    if (_aeGeoAdded === 0) console.log('[DB] ✅ analytics_events Geo 欄位均已存在');
  } catch (e) {
    console.error('[DB] ❌ PRAGMA table_info(analytics_events) (geo) 失敗:', e.message);
  }
  try {
    w._db.run('CREATE INDEX IF NOT EXISTS idx_analytics_store_district_created ON analytics_events(store_id, geo_district, created_at)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_analytics_store_geosource_created ON analytics_events(store_id, geo_source, created_at)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_analytics_store_distanceband_created ON analytics_events(store_id, geo_distance_band, created_at)');
    w._save();
  } catch(e) { console.warn('[DB] analytics_events geo index:', e.message); }

  // orders 表：履約區域（正式外送/宅配地址解析結果），與上面 analytics_events
  // 的 Visitor Geo 完全分開的欄位（避免二者混用），供 R5.1-B 履約區域分析／
  // 距離分析直接讀取，不必每次查詢重新解析地址字串。
  const _orderGeoColDefs = [
    ['fulfillment_geo_city',       'TEXT'],
    ['fulfillment_geo_district',   'TEXT'],
    ['fulfillment_geo_source',     'TEXT'],
    ['fulfillment_geo_confidence', 'TEXT'],
    ['fulfillment_geo_resolution', 'TEXT'],
    ['fulfillment_distance_band',  'TEXT'],
  ];
  try {
    const _ordersGeoExistCols = w.all('PRAGMA table_info(orders)').map(r => r.name);
    let _ordersGeoAdded = 0;
    for (const [col, def] of _orderGeoColDefs) {
      if (!_ordersGeoExistCols.includes(col)) {
        try {
          w._db.run(`ALTER TABLE orders ADD COLUMN ${col} ${def}`);
          w._save();
          _ordersGeoAdded++;
          console.log(`[DB] ✅ orders 補建 Geo 欄位: ${col}`);
        } catch (e2) {
          console.error(`[DB] ❌ orders Geo 欄位補建失敗 ${col}:`, e2.message);
        }
      }
    }
    if (_ordersGeoAdded === 0) console.log('[DB] ✅ orders Geo 欄位均已存在');
  } catch (e) {
    console.error('[DB] ❌ PRAGMA table_info(orders) (geo) 失敗:', e.message);
  }
  try {
    w._db.run('CREATE INDEX IF NOT EXISTS idx_orders_store_fulfillment_district ON orders(store_id, fulfillment_geo_district, created_at)');
    w._save();
  } catch(e) { console.warn('[DB] orders fulfillment geo index:', e.message); }

  // ══════════════════════════════════════════════════════════════════
  // ── fix18-10-hotfix30-B5-R5.1-B：Geo Event Wiring — Schema 補強 ──────
  // 向後相容加法修正，不 DROP／不重建／不刪除 R5.1-A 已建立的任何欄位
  // （見需求文件三）。新增：
  //   geo_context — 這筆 Geo 代表的用途（visitor/fulfillment/shipping/gps/
  //                 unknown），跟 geo_source（資料怎麼來）是不同維度。
  //   geo_version — Geo 解析邏輯版本號，供未來升級時分辨資料版本；
  //                 舊資料（R5.1-A 已寫入、沒有這個欄位時的資料）一律是
  //                 NULL，讀取端統一用 utils/geoConstants.js
  //                 normalizeGeoVersion() 視為版本 1，不強制回填。
  // ══════════════════════════════════════════════════════════════════
  const _geoContextColDefs = [
    ['geo_context', 'TEXT'],
    ['geo_version', 'INTEGER'],
  ];
  try {
    const _aeCtxExistCols = w.all('PRAGMA table_info(analytics_events)').map(r => r.name);
    let _aeCtxAdded = 0;
    for (const [col, def] of _geoContextColDefs) {
      if (!_aeCtxExistCols.includes(col)) {
        try {
          w._db.run(`ALTER TABLE analytics_events ADD COLUMN ${col} ${def}`);
          w._save();
          _aeCtxAdded++;
          console.log(`[DB] ✅ analytics_events 補建 Geo Context 欄位: ${col}`);
        } catch (e2) {
          console.error(`[DB] ❌ analytics_events Geo Context 欄位補建失敗 ${col}:`, e2.message);
        }
      }
    }
    if (_aeCtxAdded === 0) console.log('[DB] ✅ analytics_events Geo Context 欄位均已存在');
  } catch (e) {
    console.error('[DB] ❌ PRAGMA table_info(analytics_events) (geo context) 失敗:', e.message);
  }
  try {
    w._db.run('CREATE INDEX IF NOT EXISTS idx_analytics_store_geocontext_created ON analytics_events(store_id, geo_context, created_at)');
    w._save();
  } catch(e) { console.warn('[DB] analytics_events geo_context index:', e.message); }

  // ══════════════════════════════════════════════════════════════════
  // ── fix18-10-hotfix30-B5-R5.1-D：Visitor Geo Provider × Taiwan District
  //    Heatmap — geo_accuracy 欄位 ──────────────────────────────────────
  // safe migration，同上方所有 Geo 欄位同一慣例：只用 PRAGMA table_info 檢查
  // 後 ALTER TABLE ADD COLUMN，絕不 DROP／重建 analytics_events。舊資料一律
  // NULL，讀取端當作 geo_accuracy='unknown' 處理（見 geoConstants.js
  // UNKNOWN_GEO）。geo_accuracy 跟既有 geo_confidence／geo_resolution 是不同
  // 維度（見需求文件十三、geoConstants.js GEO_ACCURACY 註解），不合併欄位。
  // ══════════════════════════════════════════════════════════════════
  try {
    const _aeAccExistCols = w.all('PRAGMA table_info(analytics_events)').map(r => r.name);
    if (!_aeAccExistCols.includes('geo_accuracy')) {
      try {
        w._db.run('ALTER TABLE analytics_events ADD COLUMN geo_accuracy TEXT');
        w._save();
        console.log('[DB] ✅ analytics_events 補建欄位: geo_accuracy');
      } catch (e2) {
        console.error('[DB] ❌ analytics_events 補建失敗 geo_accuracy:', e2.message);
      }
    } else {
      console.log('[DB] ✅ analytics_events geo_accuracy 欄位已存在');
    }
  } catch (e) {
    console.error('[DB] ❌ PRAGMA table_info(analytics_events) (geo_accuracy) 失敗:', e.message);
  }

  // ══════════════════════════════════════════════════════════════════
  // ── fix18-10-hotfix30-B5-R5.1-D1：Visitor Geo Data Foundation ────────
  // geo_provider — 哪一個 Provider 解析出這筆 Visitor Geo（例如 'ipapi'），
  // 供 Provider Status／Cart Geo Attribution 顯示「Geo 來源」使用，跟
  // geo_source（IP 推定 vs 正式地址，資料怎麼來的大分類）是不同維度，也跟
  // geo_confidence/geo_resolution/geo_accuracy 不同（那些是「解析到多細」，
  // 這個是「誰解析的」）。同一套安全 migration 慣例，不需要額外索引
  // （見需求文件十一：本輪不需要為 geo_accuracy 單獨新增索引，同理套用在
  // geo_provider——目前查詢量不需要，未來若證明需要可再評估）。
  // ══════════════════════════════════════════════════════════════════
  try {
    const _aeProvExistCols = w.all('PRAGMA table_info(analytics_events)').map(r => r.name);
    if (!_aeProvExistCols.includes('geo_provider')) {
      try {
        w._db.run('ALTER TABLE analytics_events ADD COLUMN geo_provider TEXT');
        w._save();
        console.log('[DB] ✅ analytics_events 補建欄位: geo_provider');
      } catch (e2) {
        console.error('[DB] ❌ analytics_events 補建失敗 geo_provider:', e2.message);
      }
    } else {
      console.log('[DB] ✅ analytics_events geo_provider 欄位已存在');
    }
  } catch (e) {
    console.error('[DB] ❌ PRAGMA table_info(analytics_events) (geo_provider) 失敗:', e.message);
  }

  // ══════════════════════════════════════════════════════════════════
  // ── fix18-10-hotfix30-B5-R5.2-A：Taiwan Administrative Area Intelligence ──
  // geo_county_code / geo_subdivision_code —— 官方行政區代碼（見
  // data/taiwan-administrative-areas.json / utils/taiwanGeoNormalize.js）。
  // 同一套安全 migration 慣例：只用 PRAGMA table_info 檢查後 ALTER TABLE ADD
  // COLUMN，絕不 DROP／重建。舊資料一律 NULL，查詢端用 read-time
  // normalization（resolveTaiwanAdministrativeArea() 對 geo_city/geo_district
  // 現算）回推county/subdivision，不強制回填舊資料（見需求文件九）。
  // 本輪不為這兩個新欄位另外建索引——縣市/鄉鎮市區彙總目前資料量不需要，
  // 且大多數彙總仍是 read-time normalize 現算，不是直接對這兩欄位做
  // WHERE/GROUP BY（未來若查詢量證明需要，可再評估）。
  // ══════════════════════════════════════════════════════════════════
  const _geoCodeColDefs = [
    ['geo_county_code', 'TEXT'],
    ['geo_subdivision_code', 'TEXT'],
  ];
  try {
    const _aeCodeExistCols = w.all('PRAGMA table_info(analytics_events)').map(r => r.name);
    let _aeCodeAdded = 0;
    for (const [col, def] of _geoCodeColDefs) {
      if (!_aeCodeExistCols.includes(col)) {
        try {
          w._db.run(`ALTER TABLE analytics_events ADD COLUMN ${col} ${def}`);
          w._save();
          _aeCodeAdded++;
          console.log(`[DB] ✅ analytics_events 補建欄位: ${col}`);
        } catch (e2) {
          console.error(`[DB] ❌ analytics_events 補建失敗 ${col}:`, e2.message);
        }
      }
    }
    if (_aeCodeAdded === 0) console.log('[DB] ✅ analytics_events geo_county_code/geo_subdivision_code 欄位均已存在');
  } catch (e) {
    console.error('[DB] ❌ PRAGMA table_info(analytics_events) (geo county/subdivision code) 失敗:', e.message);
  }

  // orders 表：履約行政區官方代碼（與上面 analytics_events 的 Visitor/Acquisition
  // 代碼完全分開，比照既有 fulfillment_geo_city/fulfillment_geo_district 慣例）。
  const _orderCodeColDefs = [
    ['fulfillment_geo_county_code', 'TEXT'],
    ['fulfillment_geo_subdivision_code', 'TEXT'],
  ];
  try {
    const _ordersCodeExistCols = w.all('PRAGMA table_info(orders)').map(r => r.name);
    let _ordersCodeAdded = 0;
    for (const [col, def] of _orderCodeColDefs) {
      if (!_ordersCodeExistCols.includes(col)) {
        try {
          w._db.run(`ALTER TABLE orders ADD COLUMN ${col} ${def}`);
          w._save();
          _ordersCodeAdded++;
          console.log(`[DB] ✅ orders 補建欄位: ${col}`);
        } catch (e2) {
          console.error(`[DB] ❌ orders 補建失敗 ${col}:`, e2.message);
        }
      }
    }
    if (_ordersCodeAdded === 0) console.log('[DB] ✅ orders geo_county_code/geo_subdivision_code 欄位均已存在');
  } catch (e) {
    console.error('[DB] ❌ PRAGMA table_info(orders) (geo county/subdivision code) 失敗:', e.message);
  }

  // ══════════════════════════════════════════════════════════════════
  // ── fix18-10-hotfix30-B5-R5.2-A Stage 9：Business Area Reserved Fields ──
  // 商圈欄位「只保留 DB 欄位」，本輪刻意不做任何商圈判定／統計／API／UI
  // （見需求文件 Stage 9 開頭：避免後續版本再做破壞性 migration，先把欄位
  // 佔好位置）。四個欄位全部 nullable、預設 NULL，本輪程式碼裡沒有任何一處
  // 會寫入非 NULL 值——之後如果要做「自動判斷商圈」的功能，屆時再另外開一輪
  // 需求規格，這裡不預先假設判定邏輯長什麼樣子。
  //
  // 同一套安全 migration 慣例：只用 PRAGMA table_info 檢查後 ALTER TABLE ADD
  // COLUMN，絕不 DROP／重建、不改 PRIMARY KEY／INDEX／UNIQUE／FOREIGN KEY／
  // 既有欄位 DEFAULT。四個欄位獨立檢查，不假設「全有或全無」（可能只補齊
  // 其中缺的那幾個）。
  // ══════════════════════════════════════════════════════════════════
  try {
    const _aeBizExistCols = w.all('PRAGMA table_info(analytics_events)').map(r => r.name);
    const _aeBizCols = [['business_area_code', 'TEXT DEFAULT NULL'], ['business_area_name', 'TEXT DEFAULT NULL']];
    let _aeBizAdded = 0;
    for (const [col, def] of _aeBizCols) {
      if (!_aeBizExistCols.includes(col)) {
        try {
          w._db.run(`ALTER TABLE analytics_events ADD COLUMN ${col} ${def}`);
          w._save();
          _aeBizAdded++;
          console.log(`[DB] ✅ analytics_events 補建欄位（保留，未使用）: ${col}`);
        } catch (e2) {
          console.error(`[DB] ❌ analytics_events 補建失敗 ${col}:`, e2.message);
        }
      }
    }
    if (_aeBizAdded === 0) console.log('[DB] ✅ analytics_events business_area_code/business_area_name 欄位均已存在');
  } catch (e) {
    console.error('[DB] ❌ PRAGMA table_info(analytics_events) (business area) 失敗:', e.message);
  }

  try {
    const _ordersBizExistCols = w.all('PRAGMA table_info(orders)').map(r => r.name);
    const _ordersBizCols = [['business_area_code', 'TEXT DEFAULT NULL'], ['business_area_name', 'TEXT DEFAULT NULL']];
    let _ordersBizAdded = 0;
    for (const [col, def] of _ordersBizCols) {
      if (!_ordersBizExistCols.includes(col)) {
        try {
          w._db.run(`ALTER TABLE orders ADD COLUMN ${col} ${def}`);
          w._save();
          _ordersBizAdded++;
          console.log(`[DB] ✅ orders 補建欄位（保留，未使用）: ${col}`);
        } catch (e2) {
          console.error(`[DB] ❌ orders 補建失敗 ${col}:`, e2.message);
        }
      }
    }
    if (_ordersBizAdded === 0) console.log('[DB] ✅ orders business_area_code/business_area_name 欄位均已存在');
  } catch (e) {
    console.error('[DB] ❌ PRAGMA table_info(orders) (business area) 失敗:', e.message);
  }

  // ══════════════════════════════════════════════════════════════════
  // ── fix18-10-hotfix23-E：LINE 會員入口 × LIFF 登入 × 好友狀態綁定 ──────
  // 原則同 Hotfix23-A：safe migration，只用 CREATE TABLE IF NOT EXISTS /
  // CREATE INDEX IF NOT EXISTS，全新獨立資料表，不影響既有 POS / Android /
  // LINE 外帶外送 / 冷藏宅配 / LINE Pay / 優惠券 / Business Calendar。
  // 以 store_id 隔離；UNIQUE(store_id, line_user_id) 確保同一店家內
  // 同一 LINE 使用者只有一筆會員資料，不同店家可各自獨立存在同一 line_user_id。
  // ══════════════════════════════════════════════════════════════════
  w._db.run(`CREATE TABLE IF NOT EXISTS line_members (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id        TEXT NOT NULL,
    line_user_id    TEXT NOT NULL,
    display_name    TEXT DEFAULT '',
    picture_url     TEXT DEFAULT '',
    is_friend       INTEGER DEFAULT NULL,
    first_seen_at   TEXT DEFAULT (datetime('now','localtime')),
    last_seen_at    TEXT DEFAULT (datetime('now','localtime')),
    first_order_at  TEXT DEFAULT '',
    last_order_at   TEXT DEFAULT '',
    order_count     INTEGER DEFAULT 0,
    total_spent     REAL DEFAULT 0,
    created_at      TEXT DEFAULT (datetime('now','localtime')),
    updated_at      TEXT DEFAULT (datetime('now','localtime'))
  )`);
  w._save();
  try {
    w._db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_line_members_store_user ON line_members(store_id, line_user_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_line_members_store_last_seen ON line_members(store_id, last_seen_at)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_line_members_store_last_order ON line_members(store_id, last_order_at)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_line_members_store_is_friend ON line_members(store_id, is_friend)');
    w._save();
  } catch(e) { console.warn('[DB] line_members index:', e.message); }

  // ══════════════════════════════════════════════════════════════════
  // ── fix18-10-hotfix23-E（續）：LINE CRM Foundation × Customer Journey ──
  // 同樣是 safe migration：CREATE TABLE IF NOT EXISTS / ALTER TABLE 皆包在
  // try/catch，可重複執行、不 DROP、不影響既有資料。
  // ══════════════════════════════════════════════════════════════════
  const lineMemberCrmMigrations = [
    "ALTER TABLE line_members ADD COLUMN is_blocked INTEGER DEFAULT 0",
    "ALTER TABLE line_members ADD COLUMN friend_since TEXT DEFAULT ''",
    "ALTER TABLE line_members ADD COLUMN last_friend_check TEXT DEFAULT ''",
    "ALTER TABLE line_members ADD COLUMN last_login_at TEXT DEFAULT ''",
    "ALTER TABLE line_members ADD COLUMN first_touch_source TEXT DEFAULT ''",
    "ALTER TABLE line_members ADD COLUMN first_touch_campaign TEXT DEFAULT ''",
    "ALTER TABLE line_members ADD COLUMN last_touch_source TEXT DEFAULT ''",
    "ALTER TABLE line_members ADD COLUMN last_touch_campaign TEXT DEFAULT ''",
    "ALTER TABLE line_members ADD COLUMN first_product_id INTEGER DEFAULT NULL",
    "ALTER TABLE line_members ADD COLUMN first_cart_at TEXT DEFAULT ''",
    "ALTER TABLE line_members ADD COLUMN first_purchase_at TEXT DEFAULT ''",
    "ALTER TABLE line_members ADD COLUMN last_purchase_at TEXT DEFAULT ''",
    "ALTER TABLE line_members ADD COLUMN lifetime_value REAL DEFAULT 0",
    // fix18-10-hotfix26-F1（需求文件七）：好友狀態同步來源與「真正轉換時間」。
    // friend_source 只記錄「最後一次成功查到好友狀態」的來源（liff_friendship／
    // login_verify／checkout_recheck／manual_recheck／webhook_follow／
    // webhook_unfollow／unknown），friend_status_changed_at 只在 is_friend 真的
    // 從 true↔false 轉換時才更新（狀態不變時只更新 last_friend_check，不動這欄）。
    "ALTER TABLE line_members ADD COLUMN friend_source TEXT DEFAULT ''",
    "ALTER TABLE line_members ADD COLUMN friend_status_changed_at TEXT DEFAULT ''",
  ];
  lineMemberCrmMigrations.forEach(sql => { try { w._db.run(sql); w._save(); } catch {} });

  // ══════════════════════════════════════════════════════════════════
  // ── fix18-10-hotfix26-F8（需求文件八～二十一）：好友 webhook 即時同步 ×
  //    CRM 封存/恢復 × 手動新增 × CSV 匯入 的資料表基礎。
  // 原則不變：safe migration，只用 CREATE TABLE IF NOT EXISTS / ALTER TABLE
  // ADD COLUMN（皆包 try/catch，可重複執行），不 DROP、不影響既有資料，
  // 舊欄位（is_friend／friend_since／last_friend_check／friend_source／
  // friend_status_changed_at）全部保留並持續同步寫入，向下相容。
  // ══════════════════════════════════════════════════════════════════
  const lineMemberF8Migrations = [
    // 好友狀態摘要欄位（新增，與舊 is_friend 並存同步）
    "ALTER TABLE line_members ADD COLUMN friend_status TEXT DEFAULT 'unknown'",
    "ALTER TABLE line_members ADD COLUMN last_friend_check_at TEXT DEFAULT ''",
    "ALTER TABLE line_members ADD COLUMN last_friend_source TEXT DEFAULT ''",
    "ALTER TABLE line_members ADD COLUMN first_follow_at TEXT DEFAULT ''",
    "ALTER TABLE line_members ADD COLUMN last_follow_at TEXT DEFAULT ''",
    "ALTER TABLE line_members ADD COLUMN last_unfollow_at TEXT DEFAULT ''",
    "ALTER TABLE line_members ADD COLUMN last_refollow_at TEXT DEFAULT ''",
    "ALTER TABLE line_members ADD COLUMN refollow_count INTEGER DEFAULT 0",
    // CRM 封存／恢復（需求文件十九／二十）
    "ALTER TABLE line_members ADD COLUMN crm_status TEXT DEFAULT 'active'",
    "ALTER TABLE line_members ADD COLUMN archived_at TEXT DEFAULT ''",
    "ALTER TABLE line_members ADD COLUMN archived_reason TEXT DEFAULT ''",
    "ALTER TABLE line_members ADD COLUMN archived_by TEXT DEFAULT ''",
    // 手動新增 / CSV 匯入未綁定會員（需求文件二十二～二十七）
    "ALTER TABLE line_members ADD COLUMN phone TEXT DEFAULT ''",
    "ALTER TABLE line_members ADD COLUMN email TEXT DEFAULT ''",
    "ALTER TABLE line_members ADD COLUMN note TEXT DEFAULT ''",
    "ALTER TABLE line_members ADD COLUMN tags TEXT DEFAULT ''",
    "ALTER TABLE line_members ADD COLUMN member_source TEXT DEFAULT 'line_login'",
    "ALTER TABLE line_members ADD COLUMN merged_into_id INTEGER DEFAULT NULL",
    // 永久刪除個資（需求文件二十一）
    "ALTER TABLE line_members ADD COLUMN pii_deleted_at TEXT DEFAULT ''",
  ];
  lineMemberF8Migrations.forEach(sql => { try { w._db.run(sql); w._save(); } catch {} });
  try {
    w._db.run('CREATE INDEX IF NOT EXISTS idx_line_members_store_friend_status ON line_members(store_id, friend_status)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_line_members_store_crm_status ON line_members(store_id, crm_status)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_line_members_store_phone ON line_members(store_id, phone)');
    w._save();
  } catch(e) { console.warn('[DB] line_members F8 index:', e.message); }

  // ── line_friend_events：好友事件流水帳（需求文件十一）。append-only，
  //    任何後續狀態更新都「不可覆蓋」已寫入的歷史事件列。────────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS line_friend_events (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id      TEXT NOT NULL,
    line_user_id  TEXT NOT NULL,
    member_id     INTEGER DEFAULT NULL,
    event_type    TEXT NOT NULL,
    source        TEXT DEFAULT '',
    event_at      TEXT DEFAULT (datetime('now','localtime')),
    metadata_json TEXT DEFAULT '',
    created_at    TEXT DEFAULT (datetime('now','localtime'))
  )`);
  w._save();
  try {
    w._db.run('CREATE INDEX IF NOT EXISTS idx_lfe_store_user ON line_friend_events(store_id, line_user_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_lfe_store_event_at ON line_friend_events(store_id, event_at)');
    w._save();
  } catch(e) { console.warn('[DB] line_friend_events index:', e.message); }

  // ── line_cart_handoff_tokens：Messenger →「到 LINE 完成結帳」一次性 cart token
  //    （需求文件五／六）。與 store_id 綁定，過期／已使用皆可查。────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS line_cart_handoff_tokens (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    token           TEXT NOT NULL UNIQUE,
    store_id        TEXT NOT NULL,
    cart_json       TEXT DEFAULT '',
    subtotal        REAL DEFAULT 0,
    delivery_mode   TEXT DEFAULT '',
    attribution_json TEXT DEFAULT '',
    line_user_id    TEXT DEFAULT '',
    used_at         TEXT DEFAULT '',
    created_at      TEXT DEFAULT (datetime('now','localtime')),
    expires_at      TEXT NOT NULL
  )`);
  w._save();
  try {
    w._db.run('CREATE INDEX IF NOT EXISTS idx_lcht_store_token ON line_cart_handoff_tokens(store_id, token)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_lcht_expires ON line_cart_handoff_tokens(expires_at)');
    w._save();
  } catch(e) { console.warn('[DB] line_cart_handoff_tokens index:', e.message); }

  // ── fix18-10-hotfix26-F8-B（需求文件四）：Cart Token 狀態機 × 短碼 × Checkout
  //    Context × 消費紀錄。safe migration，沿用 F8-A 已建立的資料表，只 ADD COLUMN。
  const cartHandoffF8BMigrations = [
    "ALTER TABLE line_cart_handoff_tokens ADD COLUMN cart_code TEXT DEFAULT ''",
    "ALTER TABLE line_cart_handoff_tokens ADD COLUMN status TEXT DEFAULT 'pending'",
    "ALTER TABLE line_cart_handoff_tokens ADD COLUMN checkout_context_json TEXT DEFAULT ''",
    "ALTER TABLE line_cart_handoff_tokens ADD COLUMN consumed_at TEXT DEFAULT ''",
    "ALTER TABLE line_cart_handoff_tokens ADD COLUMN order_id TEXT DEFAULT ''",
    "ALTER TABLE line_cart_handoff_tokens ADD COLUMN created_ip TEXT DEFAULT ''",
    "ALTER TABLE line_cart_handoff_tokens ADD COLUMN created_user_agent TEXT DEFAULT ''",
    "ALTER TABLE line_cart_handoff_tokens ADD COLUMN bound_at TEXT DEFAULT ''",
    "ALTER TABLE line_cart_handoff_tokens ADD COLUMN opened_at TEXT DEFAULT ''",
    // H1.4.10 Phase 4B（需求文件二十）：additive 補上 purpose 欄位，safe
    // migration，預設 'checkout' 保證既有 row／既有查詢（webhook「我要結帳
    // CART-XXXXXX」流程）完全不受影響。新增值 'recovery_resume' 供 Recovery
    // Push 內的安全連結使用（見 utils/lineCheckoutHandoff.js 新增的
    // createRecoveryResumeToken()／restoreRecoveryToken()）。
    "ALTER TABLE line_cart_handoff_tokens ADD COLUMN purpose TEXT DEFAULT 'checkout'",
    // recovery_resume token 需要直接綁定 line_user_id（建立當下就已知道，不像
    // checkout 流程要等 webhook 才綁定）與所屬 cart_recovery_jobs 的 cart_id，
    // 才能在 restore 時驗證 store/cart/line_user 三者都相符。
    "ALTER TABLE line_cart_handoff_tokens ADD COLUMN recovery_cart_id TEXT DEFAULT ''",
    // resume_type 區分 recovery_resume token 究竟是要「還原購物車」還是「續走
    // 既有未付款訂單的付款」，payment resume 絕不能被當成普通 cart restore
    // 重新建立第二張訂單（見 Reality Audit）。
    "ALTER TABLE line_cart_handoff_tokens ADD COLUMN resume_type TEXT DEFAULT 'cart'",
    // H1.4.10 Phase 4B（本輪收緊）：token 必須知道自己原本屬於哪一頁
    // （line_order／line_shipping），否則同一個 recovery_token 被貼到錯的
    // LIFF／頁面時，backend 無從得知該拒絕。這個欄位只給
    // purpose='recovery_resume' 的 row 使用，不影響既有 checkout handoff
    // token 的任何既有語意。
    "ALTER TABLE line_cart_handoff_tokens ADD COLUMN recovery_page_type TEXT DEFAULT ''",
  ];
  cartHandoffF8BMigrations.forEach(sql => { try { w._db.run(sql); w._save(); } catch {} });
  try {
    w._db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_lcht_store_code ON line_cart_handoff_tokens(store_id, cart_code)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_lcht_store_status ON line_cart_handoff_tokens(store_id, status)');
    w._save();
  } catch(e) { console.warn('[DB] line_cart_handoff_tokens F8-B index:', e.message); }

  // H1.4.12 Phase 3B（Popup Recovery Identity Bridge，經核准的第三方案）：
  // additive、冪等 migration，只給 purpose='recovery_resume' 且
  // recovery_page_type='popup_order' 的 row 使用。不改動既有欄位語意、不
  // 影響任何舊 row（預設 NULL，向後相容視為「非 popup」）。刻意不新增獨立
  // 資料表——這一個欄位足以把 recovery token 綁定到「建立當下、經伺服器驗證
  // 過的」快閃場次 public_code，其餘身分驗證（member_session/line_user_id/
  // expiry/one-time consume）完全沿用既有欄位與既有規則，不重複造一套。
  try {
    w._db.run("ALTER TABLE line_cart_handoff_tokens ADD COLUMN popup_session_public_code TEXT DEFAULT NULL");
    w._save();
  } catch(e) {}
  try {
    w._db.run('CREATE INDEX IF NOT EXISTS idx_lcht_popup_session ON line_cart_handoff_tokens(store_id, popup_session_public_code)');
    w._save();
  } catch(e) { console.warn('[DB] line_cart_handoff_tokens popup_session_public_code index:', e.message); }

  // H1.4.12 Phase 3B（Popup Recovery Cart Restore／Reconcile — 兩階段
  // prepare/commit，經核准設計）：獨立新表，不擴充 line_cart_handoff_tokens
  // 既有欄位語意。只存 receipt 的 SHA-256 hash，不存 raw receipt 本身
  // （跟 recovery token 明文保存的既有慣例不同——這裡刻意更嚴格，因為
  // receipt 本身在 prepare 之後、commit 之前這段時間視同「已通過身分驗證
  // 的暫時憑證」）。additive、冪等（CREATE TABLE IF NOT EXISTS）。
  try {
    w._db.run(`CREATE TABLE IF NOT EXISTS popup_restore_receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_hash TEXT NOT NULL UNIQUE,
      store_id TEXT NOT NULL,
      token_id INTEGER NOT NULL,
      line_user_id TEXT NOT NULL,
      popup_session_public_code TEXT NOT NULL,
      cart_digest TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'prepared',
      issued_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      consumed_at TEXT DEFAULT ''
    )`);
    w._db.run('CREATE INDEX IF NOT EXISTS idx_prr_token ON popup_restore_receipts(token_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_prr_store ON popup_restore_receipts(store_id)');
    w._save();
  } catch(e) { console.warn('[DB] popup_restore_receipts:', e.message); }

  // H1.4.12 Phase 3B（Cart Restore Final Corrective Verification）：DB 層級
  // 不變量——同一個 recovery token 最多只能有一筆 status='prepared' 的
  // receipt。single-process 同步 transaction（見 utils/popupRestore.js 的
  // BEGIN/COMMIT）是目前唯一已證明的並行邊界；這個 partial unique index
  // 是額外一層、DB 自己強制執行的保險，不是取代前者，也不構成「已證明
  // multi-instance/multi-process 安全」的證據——多實例部署仍需要外部
  // single-writer 或 DB 層級鎖，這裡不宣稱已經解決那個問題。
  //
  // 建立 index 前，先安全掃描是否已經存在重複的 prepared rows（理論上
  // 不該發生，但如果曾經有過在這個修正之前的資料，必須 fail closed 並
  // 明確記錄，不能靜默刪除或忽略衝突資料、也不能讓 index 建立失敗就悄悄
  // 跳過保護）。這個區塊刻意「不」用 try/catch 吞掉例外——這是一個安全
  // 不變量，不是一般可以容忍失敗、印個 warning 就繼續開機的 migration；
  // 發現衝突資料或 CREATE INDEX 本身失敗都必須讓 initDb() 整個 throw，
  // 讓應用啟動失敗，而不是在沒有這個 DB 不變量保護的情況下繼續運作。
  {
    const dupRows = w._db.exec(
      `SELECT token_id, COUNT(*) as c FROM popup_restore_receipts WHERE status='prepared' GROUP BY token_id HAVING c > 1`
    );
    const hasDup = dupRows && dupRows[0] && dupRows[0].values && dupRows[0].values.length > 0;
    if (hasDup) {
      const detail = JSON.stringify(dupRows[0].values);
      console.error('[DB] FATAL：popup_restore_receipts 發現重複的 prepared receipt（同一 token_id 有 >1 筆），拒絕啟動，需要人工排查：', detail);
      throw new Error('popup_restore_receipts has duplicate status=prepared rows for the same token_id; refusing to start without the DB-level uniqueness invariant. Conflicting token_id/count: ' + detail);
    }
    // CREATE INDEX 本身失敗（非 duplicate-data 原因，例如 SQL 語法或
    // sql.js 版本問題）同樣不得被吞掉——沒有成功建立這個不變量，就不能
    // 假裝系統已經受到保護。
    w._db.run("CREATE UNIQUE INDEX IF NOT EXISTS idx_prr_token_single_prepared ON popup_restore_receipts(token_id) WHERE status='prepared'");
    w._save();
  }

  // ── line_member_history：CRM Timeline（好友歷程／購買歷程等事件流水帳）───
  w._db.run(`CREATE TABLE IF NOT EXISTS line_member_history (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id      TEXT NOT NULL,
    line_user_id  TEXT NOT NULL,
    event_name    TEXT NOT NULL,
    old_value     TEXT DEFAULT '',
    new_value     TEXT DEFAULT '',
    metadata_json TEXT DEFAULT '',
    created_at    TEXT DEFAULT (datetime('now','localtime'))
  )`);
  w._save();
  try {
    w._db.run('CREATE INDEX IF NOT EXISTS idx_lm_history_store ON line_member_history(store_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_lm_history_store_user ON line_member_history(store_id, line_user_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_lm_history_store_event ON line_member_history(store_id, event_name)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_lm_history_store_created ON line_member_history(store_id, created_at)');
    w._save();
  } catch(e) { console.warn('[DB] line_member_history index:', e.message); }

  // ── line_member_sessions：把匿名 Analytics 流程（visitor_id/session_id/cart_id）
  //    與登入後的 line_user_id 串接，供 Customer Journey 使用 ─────────────────
  w._db.run(`CREATE TABLE IF NOT EXISTS line_member_sessions (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id      TEXT NOT NULL,
    line_user_id  TEXT NOT NULL,
    visitor_id    TEXT DEFAULT '',
    session_id    TEXT DEFAULT '',
    cart_id       TEXT DEFAULT '',
    first_seen_at TEXT DEFAULT (datetime('now','localtime')),
    last_seen_at  TEXT DEFAULT (datetime('now','localtime')),
    created_at    TEXT DEFAULT (datetime('now','localtime')),
    updated_at    TEXT DEFAULT (datetime('now','localtime'))
  )`);
  w._save();
  try {
    w._db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_lm_sessions_unique ON line_member_sessions(store_id, line_user_id, visitor_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_lm_sessions_store_user ON line_member_sessions(store_id, line_user_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_lm_sessions_store_visitor ON line_member_sessions(store_id, visitor_id)');
    w._save();
  } catch(e) { console.warn('[DB] line_member_sessions index:', e.message); }

  // ── line_member_order_links：訂單成交 (purchase) 與會員消費累加的防重複表 ──
  // UNIQUE(store_id, order_id) — 同一張訂單只能觸發一次首購/回購累加，即使
  // logServerEvent 的 purchase 查重被繞過，這裡仍是最後一道保險。
  w._db.run(`CREATE TABLE IF NOT EXISTS line_member_order_links (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id     TEXT NOT NULL,
    line_user_id TEXT NOT NULL,
    order_id     TEXT NOT NULL,
    created_at   TEXT DEFAULT (datetime('now','localtime'))
  )`);
  w._save();
  try {
    w._db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_lm_order_links_unique ON line_member_order_links(store_id, order_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_lm_order_links_store_user ON line_member_order_links(store_id, line_user_id)');
    w._save();
  } catch(e) { console.warn('[DB] line_member_order_links index:', e.message); }

  // ── fix18-10-hotfix26-F4：訂單「取餐門市 / 取餐地址」快照 ──────────────
  // 目的：訂單建立當下把門市名稱／取餐地址／座標寫死存進訂單本身，避免日後
  // 店家修改地址設定後，舊訂單的完成頁／查詢訂單／我的訂單跟著顯示錯誤地址。
  // 沿用既有「try/catch ALTER TABLE」safe migration 慣例：可重複執行、不破壞
  // 舊資料、舊訂單允許為 NULL（顯示時由 utils/pickupLocation.js fallback 處理）。
  // 只新增欄位，不重建 orders 表、不新增新資料表。
  const pickupSnapshotMigrations = [
    'ALTER TABLE orders ADD COLUMN pickup_store_name_snapshot TEXT DEFAULT NULL',
    'ALTER TABLE orders ADD COLUMN pickup_address_snapshot TEXT DEFAULT NULL',
    'ALTER TABLE orders ADD COLUMN pickup_lat_snapshot TEXT DEFAULT NULL',
    'ALTER TABLE orders ADD COLUMN pickup_lng_snapshot TEXT DEFAULT NULL',
    // fix18-10-hotfix26-F5：取餐說明快照（獨立取餐地址時的補充說明，例如「請從騎樓
    // 入口取餐」）。只在外帶訂單建立當下由後端從 settings 寫入，不信任前端傳入。
    'ALTER TABLE orders ADD COLUMN pickup_address_note_snapshot TEXT DEFAULT NULL',
    // fix18-10-hotfix26-F7：取餐商家名稱／Google Place ID 快照。搜尋到明確商家後
    // 「使用此座標」自動填入的商家名稱/Place ID，跟著訂單一起凍結，讓導航能優先用
    // Place ID（比純座標準確）。外送/宅配訂單維持 NULL。
    'ALTER TABLE orders ADD COLUMN pickup_place_name_snapshot TEXT DEFAULT NULL',
    'ALTER TABLE orders ADD COLUMN pickup_place_id_snapshot TEXT DEFAULT NULL',
  ];
  pickupSnapshotMigrations.forEach(sql => { try { w._db.run(sql); w._save(); } catch {} });

  // ── line_member_tags：本版只預留 schema，不做自動標籤／推播／AI 分群 ──────
  w._db.run(`CREATE TABLE IF NOT EXISTS line_member_tags (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id     TEXT NOT NULL,
    line_user_id TEXT NOT NULL,
    tag_code     TEXT NOT NULL,
    tag_name     TEXT DEFAULT '',
    created_at   TEXT DEFAULT (datetime('now','localtime'))
  )`);
  w._save();
  try {
    w._db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_lm_tags_unique ON line_member_tags(store_id, line_user_id, tag_code)');
    w._save();
  } catch(e) { console.warn('[DB] line_member_tags index:', e.message); }

  // ══════════════════════════════════════════════════════════════════
  // fix18-10-hotfix30-B5-R5｜Cart Detail × Accurate Cart Snapshot × Order Hour Analysis
  //
  // 只新增索引（CREATE INDEX IF NOT EXISTS），不新增資料表、不修改任何既有欄位：
  //   - orders(store_id, created_at)：目前完全沒有這個索引（稽核發現，見
  //     CHANGELOG_HOTFIX30_B5_R5_CART_DETAIL_ORDER_HOURS.md），訂單時段分析／
  //     KPI／Funnel 等所有依日期區間查 orders 表的既有功能都會受益，不是本版
  //     新建立的查詢模式。
  //   - analytics_events(store_id, cart_id, created_at)：既有索引只有
  //     (store_id, cart_id)，這裡補上 created_at 讓「找出某購物車最後一筆
  //     cart_updated 快照」「候選購物車最後活動時間」等查詢可以吃到索引。
  // ══════════════════════════════════════════════════════════════════
  try {
    w._db.run('CREATE INDEX IF NOT EXISTS idx_orders_store_created ON orders(store_id, created_at)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_analytics_store_cart_created ON analytics_events(store_id, cart_id, created_at)');
    w._save();
  } catch(e) { console.warn('[DB] hotfix30-B5-R5 index:', e.message); }

  // ══════════════════════════════════════════════════════════════════
  // fix18-10-hotfix31-R1｜CRM Action Center × Operation Analytics Drill Down
  // （Backend Foundation：資料庫 schema + 讀取 API 基礎）
  //
  // 原則同前面所有 Analytics/CRM 擴充：safe migration，只用
  // CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS，全新獨立資料表，
  // 不 DROP、不修改既有 analytics_events／line_members／coupons 等任何既有
  // 欄位或資料，不建立第二套 Analytics/CRM 系統——這四張表只是「篩選條件的
  // 儲存」與「執行動作的紀錄」，實際的訪客/會員/購物車資料仍然全部讀自既有
  // analytics_events／line_members（見 utils/drilldown.js、utils/visitor360.js）。
  //
  // - crm_segments：儲存「分群」定義。segment_type='dynamic' 時 filter_json
  //   是即時篩選條件（每次讀取都重新查詢 analytics_events/line_members，
  //   人數會隨資料變動而變動）；segment_type='static' 時建立當下就把符合條件
  //   的名單快照進 crm_segment_members，之後不再變動（除非重新建立）。
  // - crm_segment_members：static 分群的快照名單。member_key 依 member_type
  //   可能是 line_user_id 或 visitor_id（因為並非所有訪客都有 LINE 身分）。
  // - crm_actions：CRM 執行動作的紀錄（發送優惠券／LINE 推播／建立再行銷名單）。
  //   本版（Backend Foundation）尚未串接 LINE Messaging API 推播與 Meta CAPI／
  //   GA4 Audience／LINE OA Segment 匯出（專案目前完全沒有 LINE Channel Access
  //   Token 設定與推播基礎設施，屬全新第三方整合，不在本版範圍），因此
  //   action_type='line_push' / 'retargeting_export' 建立後 status 固定回傳
  //   'not_configured'，明確告知尚未串接，不假裝已送出。action_type=
  //   'coupon_grant' 沿用既有 coupons 表驗證優惠券是否存在/啟用，可以真實記錄
  //   「這個名單預計核發哪張優惠券」，但實際派送（LINE 推播/簡訊/email）
  //   同樣需要等對應管道串接後才能真正送達，本版誠實記錄為 'recorded'。
  // - crm_action_targets：每個 action 底下每一位名單成員的個別狀態，供後續
  //   接上真實推播/發送管道時，可以逐一更新每個人的成功/失敗狀態，不需要
  //   重新設計資料表。
  // ══════════════════════════════════════════════════════════════════
  w._db.run(`CREATE TABLE IF NOT EXISTS crm_segments (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id            TEXT NOT NULL,
    name                TEXT NOT NULL,
    description         TEXT DEFAULT '',
    segment_type        TEXT NOT NULL DEFAULT 'dynamic',
    filter_json         TEXT NOT NULL DEFAULT '{}',
    member_count_cache  INTEGER DEFAULT 0,
    cache_updated_at    TEXT DEFAULT '',
    created_by          TEXT DEFAULT '',
    created_at          TEXT DEFAULT (datetime('now','localtime')),
    updated_at          TEXT DEFAULT (datetime('now','localtime'))
  )`);
  w._save();
  try {
    w._db.run('CREATE INDEX IF NOT EXISTS idx_crm_segments_store ON crm_segments(store_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_crm_segments_store_created ON crm_segments(store_id, created_at)');
    w._save();
  } catch(e) { console.warn('[DB] crm_segments index:', e.message); }

  w._db.run(`CREATE TABLE IF NOT EXISTS crm_segment_members (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id      TEXT NOT NULL,
    segment_id    INTEGER NOT NULL,
    member_key    TEXT NOT NULL,
    member_type   TEXT NOT NULL,
    display_name  TEXT DEFAULT '',
    snapshot_json TEXT DEFAULT '',
    added_at      TEXT DEFAULT (datetime('now','localtime'))
  )`);
  w._save();
  try {
    w._db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_crm_segment_members_unique ON crm_segment_members(store_id, segment_id, member_key)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_crm_segment_members_store_segment ON crm_segment_members(store_id, segment_id)');
    w._save();
  } catch(e) { console.warn('[DB] crm_segment_members index:', e.message); }

  w._db.run(`CREATE TABLE IF NOT EXISTS crm_actions (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id        TEXT NOT NULL,
    action_type     TEXT NOT NULL,
    name            TEXT DEFAULT '',
    segment_id      INTEGER DEFAULT NULL,
    payload_json    TEXT DEFAULT '{}',
    status          TEXT NOT NULL DEFAULT 'pending',
    target_count    INTEGER DEFAULT 0,
    success_count   INTEGER DEFAULT 0,
    fail_count      INTEGER DEFAULT 0,
    result_message  TEXT DEFAULT '',
    created_by      TEXT DEFAULT '',
    created_at      TEXT DEFAULT (datetime('now','localtime')),
    started_at      TEXT DEFAULT '',
    completed_at    TEXT DEFAULT ''
  )`);
  w._save();
  try {
    w._db.run('CREATE INDEX IF NOT EXISTS idx_crm_actions_store_created ON crm_actions(store_id, created_at)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_crm_actions_store_segment ON crm_actions(store_id, segment_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_crm_actions_store_status ON crm_actions(store_id, status)');
    w._save();
  } catch(e) { console.warn('[DB] crm_actions index:', e.message); }

  w._db.run(`CREATE TABLE IF NOT EXISTS crm_action_targets (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id      TEXT NOT NULL,
    action_id     INTEGER NOT NULL,
    member_key    TEXT NOT NULL,
    member_type   TEXT NOT NULL,
    status        TEXT NOT NULL DEFAULT 'pending',
    error         TEXT DEFAULT '',
    sent_at       TEXT DEFAULT ''
  )`);
  w._save();
  try {
    w._db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_crm_action_targets_unique ON crm_action_targets(store_id, action_id, member_key)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_crm_action_targets_store_action ON crm_action_targets(store_id, action_id)');
    w._save();
  } catch(e) { console.warn('[DB] crm_action_targets index:', e.message); }

  // ══════════════════════════════════════════════════════════════════
  // H1.4.10 Phase 4A｜cart_recovery_jobs（CART RECOVERY STATE ENGINE）
  //
  // 需求文件二十三：本表只是「未完成購物車／結帳／付款排程狀態機」，不是
  // CRM 會員資料庫（沿用既有 crm_segments/crm_action_targets，不重建第二套
  // CRM）。三個 canonical stage：cart_abandoned／checkout_abandoned／
  // payment_abandoned，狀態轉移規則集中在 utils/cartRecovery.js。
  //
  // 本 Phase 4A 只建立 job／狀態機／idempotency，不寄送任何訊息（LINE
  // Push／n8n／優惠券留待 Phase 4B 之後），status 欄位因此本輪實際只會出現
  // pending/waiting/converted/cancelled，其餘（sent/failed/not_contactable/
  // not_configured）先建好欄位與白名單，避免之後又要 ALTER TABLE。
  // ══════════════════════════════════════════════════════════════════
  w._db.run(`CREATE TABLE IF NOT EXISTS cart_recovery_jobs (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id        TEXT NOT NULL,
    cart_id         TEXT DEFAULT '',
    visitor_id      TEXT DEFAULT '',
    session_id      TEXT DEFAULT '',
    order_id        TEXT DEFAULT '',
    line_user_id    TEXT DEFAULT '',
    stage           TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'pending',
    trigger_event   TEXT DEFAULT '',
    last_event      TEXT DEFAULT '',
    recoverable_value REAL DEFAULT NULL,
    due_at          TEXT DEFAULT '',
    last_event_at   TEXT DEFAULT (datetime('now')),
    attempt_count   INTEGER DEFAULT 0,
    max_attempts    INTEGER DEFAULT 1,
    channel         TEXT DEFAULT '',
    idempotency_key TEXT DEFAULT '',
    cancel_reason   TEXT DEFAULT '',
    sent_at         TEXT DEFAULT '',
    converted_at    TEXT DEFAULT '',
    cancelled_at    TEXT DEFAULT '',
    created_at      TEXT DEFAULT (datetime('now')),
    updated_at      TEXT DEFAULT (datetime('now'))
  )`);
  w._save();
  try {
    // 需求文件六：idempotency protection——同一 store+cart+stage（cart／
    // checkout 兩個 stage）正常情況不得建立無限重複 pending/waiting job；
    // payment stage 有 order_id 時優先以 store+order_id+stage 識別（同一張
    // LINE Pay 訂單只能有一筆 payment_abandoned）。用 idempotency_key 欄位
    // 承載這個組合鍵，並在其上建立 partial-like unique（sql.js 不支援
    // partial index，改用應用層 idempotency：write 前先查詢是否已有
    // pending/waiting 的同 idempotency_key，詳見 utils/cartRecovery.js）。
    w._db.run('CREATE INDEX IF NOT EXISTS idx_cart_recovery_store ON cart_recovery_jobs(store_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_cart_recovery_cart ON cart_recovery_jobs(store_id, cart_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_cart_recovery_order ON cart_recovery_jobs(store_id, order_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_cart_recovery_due ON cart_recovery_jobs(store_id, due_at)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_cart_recovery_status ON cart_recovery_jobs(store_id, status)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_cart_recovery_stage ON cart_recovery_jobs(store_id, stage)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_cart_recovery_idempotency ON cart_recovery_jobs(store_id, idempotency_key)');
    w._save();
  } catch(e) { console.warn('[DB] cart_recovery_jobs index:', e.message); }

  // ══════════════════════════════════════════════════════════════════
  // H1.4.10 Phase 4B｜cart_recovery_consents
  //
  // 需求文件重申：Recovery Job 存在 ≠ 可以 Push。這張表是「顧客是否同意透過
  // LINE 收到一次購物車/結帳/付款提醒」的唯一權威來源，與好友狀態
  // （line_members.is_friend）、LINE 身分辨識（member_session）、加好友引導
  // （Phase 2 friend_entry/friend_checkout）完全分開，缺一不可。
  // ══════════════════════════════════════════════════════════════════
  w._db.run(`CREATE TABLE IF NOT EXISTS cart_recovery_consents (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id              TEXT NOT NULL,
    cart_id               TEXT NOT NULL,
    visitor_id            TEXT DEFAULT '',
    session_id            TEXT DEFAULT '',
    line_user_id          TEXT DEFAULT '',
    status                TEXT NOT NULL DEFAULT 'granted',
    consent_text_version  TEXT DEFAULT 'v1',
    source                TEXT DEFAULT '',
    granted_at            TEXT DEFAULT '',
    revoked_at            TEXT DEFAULT '',
    created_at            TEXT DEFAULT (datetime('now')),
    updated_at            TEXT DEFAULT (datetime('now'))
  )`);
  w._save();
  try {
    w._db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_cart_recovery_consents_unique ON cart_recovery_consents(store_id, cart_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_cart_recovery_consents_store ON cart_recovery_consents(store_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_cart_recovery_consents_cart ON cart_recovery_consents(store_id, cart_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_cart_recovery_consents_line_user ON cart_recovery_consents(store_id, line_user_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_cart_recovery_consents_status ON cart_recovery_consents(store_id, status)');
    w._save();
  } catch(e) { console.warn('[DB] cart_recovery_consents index:', e.message); }

  // ══════════════════════════════════════════════════════════════════
  // H1.4.10 Phase 4C｜cart_recovery_orchestration_requests
  //
  // n8n orchestration 的 replay protection 必須持久化（不能只用
  // in-memory Map/Set，process restart 會失去保護）。只記 store_id／
  // request_id／direction／狀態／時間戳，絕不記 UID／cart／order／payload
  // body／secret／signature。
  // ══════════════════════════════════════════════════════════════════
  w._db.run(`CREATE TABLE IF NOT EXISTS cart_recovery_orchestration_requests (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id       TEXT NOT NULL,
    request_id     TEXT NOT NULL,
    direction      TEXT NOT NULL,
    status         TEXT DEFAULT 'received',
    http_status    INTEGER DEFAULT 0,
    error_code     TEXT DEFAULT '',
    requested_at   TEXT DEFAULT (datetime('now')),
    processed_at   TEXT DEFAULT '',
    created_at     TEXT DEFAULT (datetime('now'))
  )`);
  w._save();
  try {
    w._db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_cro_requests_unique ON cart_recovery_orchestration_requests(store_id, request_id, direction)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_cro_requests_store ON cart_recovery_orchestration_requests(store_id)');
    w._save();
  } catch(e) { console.warn('[DB] cart_recovery_orchestration_requests index:', e.message); }
  try {
    // 需求文件九（Phase 4C outbound retry）：additive，不做 destructive migration。
    w._db.run("ALTER TABLE cart_recovery_orchestration_requests ADD COLUMN attempt_count INTEGER DEFAULT 0");
  } catch(e) { /* 欄位已存在時安全忽略 */ }
  try {
    w._db.run("ALTER TABLE cart_recovery_orchestration_requests ADD COLUMN updated_at TEXT DEFAULT ''");
  } catch(e) { /* 欄位已存在時安全忽略 */ }
  w._save();

  // ══════════════════════════════════════════════════════════════════
  // fix18-10-hotfix31-R2｜CRM Action 生命週期硬化（Architecture Correction）
  //
  // 需求文件 C／F／G／H／L：
  //   - segment 需要 enabled/archived 狀態（軟刪除，不得真的 DELETE 掉歷史分群）。
  //   - action 需要 idempotency_key（同一個 key 重複呼叫 POST /actions 不得
  //     建立第二筆動作，見 routes/crm.js）、cancelled_at、error_code、
  //     skipped_count（獨立於 fail_count，區分「執行失敗」與「不符資格被跳過」）。
  //   - target 需要 dedup_key（同一位會員在不同 action 之間是否已經拿過同一張
  //     優惠券的判斷依據，見 utils/crmActions.js）、error_code、updated_at
  //     （retry 需要知道哪些 target 是「這次」被更新的）。
  //
  // 全部只用 ALTER TABLE ADD COLUMN（try/catch，可重複執行、不破壞既有資料），
  // 不 DROP、不重建任何一張表。
  // ══════════════════════════════════════════════════════════════════
  const crmR2Migrations = [
    "ALTER TABLE crm_segments ADD COLUMN enabled INTEGER DEFAULT 1",
    "ALTER TABLE crm_actions ADD COLUMN idempotency_key TEXT DEFAULT ''",
    "ALTER TABLE crm_actions ADD COLUMN cancelled_at TEXT DEFAULT ''",
    "ALTER TABLE crm_actions ADD COLUMN error_code TEXT DEFAULT ''",
    "ALTER TABLE crm_actions ADD COLUMN skipped_count INTEGER DEFAULT 0",
    "ALTER TABLE crm_action_targets ADD COLUMN dedup_key TEXT DEFAULT ''",
    "ALTER TABLE crm_action_targets ADD COLUMN error_code TEXT DEFAULT ''",
    "ALTER TABLE crm_action_targets ADD COLUMN updated_at TEXT DEFAULT ''",
  ];
  crmR2Migrations.forEach(sql => { try { w._db.run(sql); w._save(); } catch {} });
  try {
    // 需求文件 L：store_id + status／store_id + action_type／store_id + idempotency_key／
    // store_id + target identity 等常用查詢組合的索引。
    w._db.run('CREATE INDEX IF NOT EXISTS idx_crm_actions_store_type ON crm_actions(store_id, action_type)');
    // idempotency_key 只在非空字串時要求唯一（同店家內），沿用既有 partial unique index
    // 慣例（見上面 idx_analytics_order_event_unique）。
    w._db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_crm_actions_store_idempotency
      ON crm_actions(store_id, idempotency_key) WHERE idempotency_key != ''`);
    w._db.run('CREATE INDEX IF NOT EXISTS idx_crm_action_targets_store_member_dedup ON crm_action_targets(store_id, member_key, dedup_key, status)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_crm_segments_store_enabled ON crm_segments(store_id, enabled)');
    w._save();
  } catch(e) { console.warn('[DB] crm R2 hardening index:', e.message); }

  // ══════════════════════════════════════════════════════════════════
  // fix18-10-hotfix30-B5-R5.3-A1.2｜Geo Intelligence × Analytics Visitor Geo Sync
  //
  // geo_visit_log 是「Geo 快速查詢 Layer」——每一筆成功寫入 analytics_events
  // 的事件，同步（additive、fail-open）寫入一筆攤平後的 Geo 摘要列，讓 Geo
  // Intelligence 的 Visitor 相關統計/地圖不必再依賴 orders 表，即使商家尚未
  // 產生任何訂單，也能看到訪客地理分布。
  //
  // 原則（需求文件「不得影響既有 analytics_events」）：
  //   - 全新獨立資料表，safe migration（CREATE TABLE IF NOT EXISTS +
  //     CREATE INDEX IF NOT EXISTS），絕不 DROP／重建／修改 analytics_events
  //     本身的欄位或索引。
  //   - lat/lng 欄位保留給「未來若真的有精確座標來源」使用；目前系統唯一的
  //     Geo Resolver（utils/geoResolver.js 的 resolveVisitorGeo()）只回傳
  //     city/district 名稱，從不回傳座標，因此本輪寫入路徑（見
  //     utils/geoVisitLog.js）一律把 lat/lng 寫成 NULL，絕不用行政區中心點、
  //     店家座標或矩形 fixture 的中心點假造座標（見使用者本輪明確指示）。
  //   - is_unknown 描述「完全無法辨識地理位置」（city 與 district 皆缺），
  //     不是「沒有精確座標」——city/district 已知但沒有 lat/lng 仍視為已知
  //     （is_unknown=0），避免「Geo Visitors=0 但 Unknown=100%」的矛盾狀態。
  // ══════════════════════════════════════════════════════════════════
  w._db.run(`CREATE TABLE IF NOT EXISTS geo_visit_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id    TEXT NOT NULL,
    visitor_id  TEXT NOT NULL,
    session_id  TEXT NOT NULL,
    event_name  TEXT NOT NULL,
    event_time  TEXT NOT NULL DEFAULT (datetime('now')),
    lat         REAL,
    lng         REAL,
    city        TEXT,
    district    TEXT,
    country     TEXT,
    source      TEXT NOT NULL DEFAULT 'unknown',
    is_unknown  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT DEFAULT (datetime('now'))
  )`);
  w._save();
  try {
    // 需求文件「Performance：查詢必須走 Index，不得每次全表掃描」——涵蓋
    // Dashboard Integration 需要的四種查詢形狀：依時間範圍抓摘要/地圖資料
    // （store_id+event_time）、依 event_name 篩選 Geo AddToCart/Checkout/
    // Orders（store_id+event_name+event_time）、Session/Visitor 去重
    // （store_id+session_id／store_id+visitor_id）。
    w._db.run('CREATE INDEX IF NOT EXISTS idx_geo_visit_log_store_time ON geo_visit_log(store_id, event_time)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_geo_visit_log_store_event_time ON geo_visit_log(store_id, event_name, event_time)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_geo_visit_log_store_session ON geo_visit_log(store_id, session_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_geo_visit_log_store_visitor ON geo_visit_log(store_id, visitor_id)');
    w._save();
  } catch(e) { console.warn('[DB] geo_visit_log index:', e.message); }

  // ══════════════════════════════════════════════════════════════════
  // fix18-10-hotfix30-B5-R5.3-A2｜Geo Event Engine — additive 擴充
  // geo_visit_log，不建立第二套資料表（見 R5.3-A2_DATA_DECISION.md）。
  //
  // order_id：稽核結論——analytics_events 本來就有 order_id 欄位（purchase/
  // submit_order 事件寫入時由呼叫端提供，見 utils/analyticsLog.js
  // insertEvent()），只是 geo_visit_log 當初沒有同步存這個既有真實欄位。
  // 這裡用 safe migration（ALTER TABLE ADD COLUMN）補上，資料來源是既有
  // 真實欄位，不是本輪臆測新增。
  //
  // revenue：稽核結論——analytics_events 完全沒有 value/revenue/amount/
  // order_total 欄位，Analytics 本身沒有原生營收資料可用。Revenue Tab
  // 改成即時 JOIN 既有 orders 表的 total 欄位（透過這裡新增的 order_id），
  // 明確標示來源是「Order Data」，不新增 geo_visit_log.revenue 欄位（避免
  // 跟 orders.total 兩份資料互相漂移不一致）。
  // ══════════════════════════════════════════════════════════════════
  try {
    const gvlCols = w.all('PRAGMA table_info(geo_visit_log)').map((c) => c.name);
    if (!gvlCols.includes('order_id')) {
      w._db.run('ALTER TABLE geo_visit_log ADD COLUMN order_id TEXT');
      w._save();
      console.log('[DB] ✅ geo_visit_log 補建欄位: order_id（既有 analytics_events.order_id 的同步欄位，非新資料來源）');
    }
    w._db.run('CREATE INDEX IF NOT EXISTS idx_geo_visit_log_store_order ON geo_visit_log(store_id, order_id)');
    w._save();
  } catch (e) { console.warn('[DB] geo_visit_log order_id migration:', e.message); }

  // ══════════════════════════════════════════════════════════════════
  // fix18-10-hotfix30-B5-R5.3-A3｜Analytics/Geo Single Source of Truth Audit
  //
  // source_event_id：追蹤這筆 geo_visit_log 是由哪一筆 analytics_events
  // 同步產生（外鍵語意，但不強制 FK 約束，跟專案既有慣例一致）。目的：
  //   1. 讓一次性 backfill script（scripts/backfill-geo-visit-log.js）能
  //      用 NOT EXISTS 判斷「這筆 analytics_events 是否已經同步過」，
  //      對已同步過的事件安全略過，可重複執行不會產生重複列。
  //   2. 供稽核使用：確認 geo_visit_log 每一列都對應到一筆真實
  //      analytics_events（不是憑空產生的資料）。
  // ══════════════════════════════════════════════════════════════════
  try {
    const gvlCols2 = w.all('PRAGMA table_info(geo_visit_log)').map((c) => c.name);
    if (!gvlCols2.includes('source_event_id')) {
      w._db.run('ALTER TABLE geo_visit_log ADD COLUMN source_event_id INTEGER');
      w._save();
      console.log('[DB] ✅ geo_visit_log 補建欄位: source_event_id（用於 backfill 冪等判斷與稽核追溯）');
    }
    w._db.run('CREATE INDEX IF NOT EXISTS idx_geo_visit_log_source_event ON geo_visit_log(store_id, source_event_id)');
    w._save();
  } catch (e) { console.warn('[DB] geo_visit_log source_event_id migration:', e.message); }

  // fix18-10-hotfix30-B5-R5.4-G1｜Geo Intelligence V2 — Live Geo Layer 欄位遷移
  _runGeoLiveG1Migration(w);
  // fix18-10-hotfix30-B5-R5.4-G1-B｜真實座標來源表（Browser Geolocation 等）
  _initGa4GeoRealtimeSnapshotsTable(w);
  _initGa4GeoRangeStatsTable(w);
  _initGa4GeoSyncRunsTable(w);
  _initGeoLiveCoordinatesTable(w);
  // fix18-10-hotfix30-B5-R5.4-G1-C｜座標同意狀態稽核表
  _initGeoCoordinateStatusLogTable(w);

  // H1.4.12｜快閃取餐排程中心 — Phase 1：資料表 + orders 相容欄位
  _initPopupPickupTables(w);
  // R53：快閃場次商品販售設定表＋allocation stock_state（additive、idempotent；見 utils/popupSales.js）。
  _popupMigrationStep('R53 popup_session_product_sales／stock_state', () => {
    if (require('./popupSales').migrateRawAtStartup(w._db)) w._save();
  });
  _runPopupPickupOrdersMigration(w);
  // R54.4／MBV2-HF1-C3：商品想買登記（product_demand_requests／product_demand_consents）
  // 與 products.demand_collect_enabled。additive、idempotent；失敗只記錄、不阻擋開機。
  try { require('./productDemand').migrate(w._db); w._save(); }
  catch (e) { console.warn('[DB] product_demand migration:', e.message); }
  // R54.4／MBV2-HF1-C6.2：補貨登記份數與訂單連動（requests.settled_qty／completed_at、product_demand_order_links）。
  // additive、idempotent；不回溯處理升級前的歷史訂單、不發送任何通知。
  try { require('./demandSettlement').migrate(w._db); w._save(); }
  catch (e) { console.warn('[DB] demand_settlement migration:', e.message); }
  // R54.4／MBV2-HF1-C4：LINE 補貨通知（restock_notify_batches／restock_notify_deliveries、
  // products.product_uuid、通知同意補欄位）。additive、idempotent。
  // 啟動時只把「上次中斷的發送」改為待店家確認（sending→unknown、批次→paused），不會自動發送。
  try {
    const RN = require('./restockNotify');
    RN.migrate(w._db);
    const rec = RN.recoverInterruptedOnBoot(w._db);
    if (rec.deliveries || rec.batches) console.warn(`[DB] restock_notify: 上次中斷的發送已暫停待確認（逐筆 ${rec.deliveries}、批次 ${rec.batches}），不會自動續送`);
    if (rec.conflicts) console.warn(`[DB] restock_notify: ${rec.conflicts} 筆尚未完成的通知因同週期已有 LINE 已受理紀錄而停止（本週期已通知）`);
    w._save();
  } catch (e) { console.warn('[DB] restock_notify migration:', e.message); }
  // R54.4／MBV2-HF1-C5：補貨通知成效追蹤（批次 tracking_id 欄位＋點擊／加購／訂單歸因三張新表）。additive、idempotent。
  try { require('./restockTracking').migrate(w._db); w._save(); }
  catch (e) { console.warn('[DB] restock_tracking migration:', e.message); }
  // R54.4／MBV2-HF1-C6：恢復販售自動補貨通知（products.restock_auto_notify、批次 source／auto_event_uuid／taken_over_by、
  // restock_auto_events）。additive、idempotent；預設關閉，遷移本身不建立任何事件、不發送。
  try { require('./restockAuto').migrate(w._db); w._save(); }
  catch (e) { console.warn('[DB] restock_auto migration:', e.message); }
  // R54.4／MBV2-HF1-C6.3：同一波補貨多商品合併通知（restock_merge_groups／members／opens、restock_auto_events.merge_gen）。
  // additive、idempotent；合併開關預設關閉、升級不自動開啟。啟動時只把「已領取送出但未寫回結果」的合併通知改為結果待確認
  // （不呼叫外部 API、不換 key），入組中被中斷的合併事件改回排隊；其餘由 server.js 啟動後的恢復處理。
  try {
    const RM = require('./restockMerge');
    RM.migrate(w._db);
    const r = RM.recoverInterruptedOnBoot(w._db);
    if (r.interrupted) console.warn(`[DB] restock_merge: ${r.interrupted} 則上次送出中被中斷的合併通知改為結果待確認（保留原 key，不會自動換 key 重送）`);
    w._save();
  } catch (e) { console.warn('[DB] restock_merge migration:', e.message); }
  // R54.4／MBV2-HF1-C5.1：訂單唯一識別（新編號唯一索引、LINE Pay 付款嘗試、歷史重號稽核）。additive、idempotent；
  // 歷史重號不刪除、不合併、不重新編號；稽核發現重複只記錄，不阻擋開機。
  try {
    const a = require('./orderIdentity').migrate(w._db); w._save();
    if (a.duplicate_number_groups) console.warn(`[DB] order_identity: 歷史訂單有 ${a.duplicate_number_groups} 組重複編號（保留原資料；新訂單使用新編號；診斷：GET /api/order-identity/diagnostics）`);
    if (a.duplicate_uuid_groups) console.warn(`[DB] order_identity: 歷史訂單有 ${a.duplicate_uuid_groups} 組重複 uuid（保留原資料；診斷：GET /api/order-identity/diagnostics）`);
  } catch (e) { console.warn('[DB] order_identity migration:', e.message); }
  // R54.4／MBV2-HF1-C5.2：付款處理階段、待核對與副作用 outbox（additive、idempotent；C5.1 付款紀錄不憑名稱推定未付款）
  try {
    const r = require('./linePayRecovery').migrate(w._db); w._save();
    if (r && r.upgraded) console.warn(`[DB] linepay_recovery: 已轉換 ${r.upgraded} 筆 C5.1 付款嘗試（結果不明者列為待核對）`);
    // C5.3：處理階段判定與歷史隔離（只在有變動時輸出；重複啟動不再變動）
    if (r && r.classified) console.warn(`[DB] linepay_recovery: 已判定 ${r.classified} 筆 C5.3 以前付款嘗試的處理階段（不能證明未送出 Confirm 者只做唯讀核對）`);
    if (r && r.quarantined) console.warn(`[DB] linepay_recovery: 已隔離 ${r.quarantined} 筆仍可能已付款的歷史失敗／取消紀錄為待核對（後台「LINE Pay 付款待核對」）`);
  } catch (e) { console.warn('[DB] linepay_recovery migration:', e.message); }
  // R54.4／MBV2-HF1-C5.4：快閃 LINE Pay 付款處理階段與歷史隔離（additive、idempotent）；
  // 上次送出 Confirm 後中斷者轉為待核對（不呼叫外部 API、不再送 Confirm）
  try {
    const PPR = require('./popupPaymentRecovery');
    const r = PPR.migrate(w._db);
    const n = PPR.bootRecover(w._db);
    w._save();
    if (r && r.classified) console.warn(`[DB] popup_payment: 已判定 ${r.classified} 筆 C5.4 以前快閃付款嘗試的處理階段（不能證明未送出 Confirm 者只做唯讀核對）`);
    if (r && r.quarantined) console.warn(`[DB] popup_payment: 已隔離 ${r.quarantined} 筆可能已付款的歷史失敗紀錄為待核對`);
    if (n) console.warn(`[DB] popup_payment: ${n} 筆上次送出 Confirm 後中斷的快閃付款已轉為待核對（只做唯讀核對）`);
  } catch (e) { console.warn('[DB] popup_payment migration:', e.message); }
  // R54.4／MBV2-HF1-C5.4.2：快閃訂單台北時間契約（orders 新增兩個可為 NULL 的來源標記欄位＋只作用於快閃訂單的觸發器）。
  // additive、idempotent；不改寫任何既有時間值；一般訂單／POS／宅配不受影響。
  try {
    const r = require('./popupOrderTime').migrate(w._db);
    w._save();
    if (r.columns_added.length) console.warn(`[DB] popup_order_time: 已新增來源標記欄位 ${r.columns_added.join('、')}（舊資料維持 NULL，不改寫時間）`);
  } catch (e) { console.warn('[DB] popup_order_time migration:', e.message); }
}


// ============================================================
// fix18-10-hotfix30-B5-R5.4-G1 | Geo Intelligence V2 -- Live Geo Layer
//
// Safe additive migration for geo_visit_log (same convention as the two
// blocks above: PRAGMA table_info check, then ALTER TABLE ADD COLUMN only;
// never DROP/rebuild, never a second parallel table):
//   postal_code  -- spec item 10 "Postal Layer".
//   channel      -- spec item 17 "Heat Filters", reuses the existing
//                   utils/analyticsV2.js classifySource() classifier.
//   device_type  -- spec item 18 "Device Filter"; new utils/deviceParser.js
//                   does deterministic User-Agent classification. When no
//                   UA is supplied it is always 'unknown' -- never guessed.
// All three columns are populated only when the caller supplies them; NULL
// otherwise. Existing rows and existing callers are unaffected.
// ============================================================
function _runGeoLiveG1Migration(w) {
  try {
    const gvlCols3 = w.all('PRAGMA table_info(geo_visit_log)').map((c) => c.name);
    const g1ColDefs = [
      ['postal_code', 'TEXT'],
      ['channel', 'TEXT'],
      ['device_type', 'TEXT'],
    ];
    let g1Added = 0;
    for (const [col, def] of g1ColDefs) {
      if (!gvlCols3.includes(col)) {
        w._db.run(`ALTER TABLE geo_visit_log ADD COLUMN ${col} ${def}`);
        g1Added++;
        console.log(`[DB] geo_visit_log G1 column added: ${col}`);
      }
    }
    if (g1Added > 0) w._save();
    w._db.run('CREATE INDEX IF NOT EXISTS idx_geo_visit_log_store_postal ON geo_visit_log(store_id, postal_code)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_geo_visit_log_store_channel ON geo_visit_log(store_id, channel)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_geo_visit_log_store_device ON geo_visit_log(store_id, device_type)');
    w._save();
  } catch (e) { console.warn('[DB] geo_visit_log G1 live layer migration:', e.message); }
}


// ============================================================
// fix18-10-hotfix30-B5-R5.4-G1-B | Geo Intelligence V2 -- Real Coordinate
// Acquisition (Live Marker source of truth)
//
// Decision record: the ONLY acceptable coordinate sources for a Live Marker
// are ones the visitor's own device actually reported (Browser Geolocation
// API / device GPS via that same API / a genuine signal-based Geolocation
// API call). IP-based estimation and any centroid/fixture substitute are
// explicitly forbidden for this table -- see utils/geoLiveCoordinate.js.
//
// This is a brand-new, separate, additive table. It does NOT touch
// geo_visit_log's schema or existing write path again (already extended in
// the R5.4-G1 block above) -- coordinates arrive asynchronously (after the
// user grants consent, which happens after the page/event already fired),
// so they are stored here and joined against geo_visit_log rows at READ
// time for the Live Marker layer, keyed by visitor_id/session_id.
// ============================================================
function _initGeoLiveCoordinatesTable(w) {
  try {
    w._db.run(`CREATE TABLE IF NOT EXISTS geo_live_coordinates (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id     TEXT NOT NULL,
      visitor_id   TEXT NOT NULL,
      session_id   TEXT NOT NULL,
      lat          REAL NOT NULL,
      lng          REAL NOT NULL,
      accuracy_m   REAL,
      source       TEXT NOT NULL,
      captured_at  TEXT NOT NULL DEFAULT (datetime('now')),
      created_at   TEXT DEFAULT (datetime('now'))
    )`);
    w._save();
    w._db.run('CREATE INDEX IF NOT EXISTS idx_geo_live_coord_store_visitor ON geo_live_coordinates(store_id, visitor_id, captured_at)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_geo_live_coord_store_session ON geo_live_coordinates(store_id, session_id, captured_at)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_geo_live_coord_store_time ON geo_live_coordinates(store_id, captured_at)');
    w._save();
  } catch (e) { console.warn('[DB] geo_live_coordinates table:', e.message); }
}


// ============================================================
// fix18-10-hotfix30-B5-R5.4-G1-C | Geo Intelligence V2 -- Coordinate Consent
// Status Log
//
// Separate, additive audit table for EVERY consent outcome (granted / denied
// / timeout / unavailable / unsupported / error / unknown) -- not just
// successful coordinates. geo_live_coordinates stays "pure" (only ever holds
// real, validated, granted coordinates); this table is what powers the
// coverage KPI (total visitors / granted / denied / timeout / unsupported /
// error / unknown) required by the G1 spec, and is also what the Unknown
// Pool reasoning can audit later if needed.
// ============================================================
function _initGeoCoordinateStatusLogTable(w) {
  try {
    w._db.run(`CREATE TABLE IF NOT EXISTS geo_coordinate_status_log (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id     TEXT NOT NULL,
      visitor_id   TEXT NOT NULL,
      session_id   TEXT NOT NULL,
      status       TEXT NOT NULL,
      source       TEXT,
      accuracy_m   REAL,
      captured_at  TEXT NOT NULL DEFAULT (datetime('now')),
      created_at   TEXT DEFAULT (datetime('now'))
    )`);
    w._save();
    w._db.run('CREATE INDEX IF NOT EXISTS idx_geo_coord_status_store_time ON geo_coordinate_status_log(store_id, captured_at)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_geo_coord_status_store_visitor ON geo_coordinate_status_log(store_id, visitor_id, captured_at)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_geo_coord_status_store_status ON geo_coordinate_status_log(store_id, status, captured_at)');
    w._save();
  } catch (e) { console.warn('[DB] geo_coordinate_status_log table:', e.message); }
}

// ============================================================
// fix18-10-hotfix30-B5-R5.4-G1.6-GA4-H1 | GA4 城市歷史統計、即時快照與行政區
// 轉換地圖 — Data Model
//
// 三張全新、獨立、additive 資料表（safe migration：只用 CREATE TABLE IF NOT
// EXISTS / CREATE INDEX IF NOT EXISTS，絕不 DROP／重建 geo_visit_log、
// analytics_events 或任何既有表）。
//
// 語意上與 geo_visit_log（POS 個別 visitor_id 事件）完全分離：這三張表只保存
// GA4 Server 端回傳的「城市彙總」數字，從不寫入 visitor_id / user_pseudo_id /
// GA client_id，也不會反查或回填 POS 的 Known/Unknown 訪客狀態（見需求文件一
// 禁止清單、R5.4-G1.6-GA4-H1_PRIVACY_AUDIT.md）。
// ============================================================
function _initGa4GeoRealtimeSnapshotsTable(w) {
  try {
    w._db.run(`CREATE TABLE IF NOT EXISTS ga4_geo_realtime_snapshots (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id              TEXT NOT NULL,
      property_id           TEXT NOT NULL,

      captured_bucket_utc   TEXT NOT NULL,
      captured_at_utc       TEXT NOT NULL DEFAULT (datetime('now')),
      captured_at_taipei    TEXT,
      window_minutes        INTEGER NOT NULL DEFAULT 30,

      country_raw           TEXT,
      region_raw             TEXT,
      city_raw               TEXT,
      raw_location_key      TEXT NOT NULL,

      country_code          TEXT,
      county_code           TEXT,
      county_name           TEXT,
      district_code          TEXT,
      district_name          TEXT,

      normalization_status  TEXT NOT NULL DEFAULT 'unknown',
      administrative_level  TEXT,

      active_users_30m       INTEGER NOT NULL DEFAULT 0,
      event_count_30m        INTEGER NOT NULL DEFAULT 0,

      source                TEXT NOT NULL DEFAULT 'ga4_realtime',
      metrics_version       TEXT NOT NULL DEFAULT 'v1',
      normalization_version TEXT NOT NULL DEFAULT 'v1',
      sync_run_id           TEXT,
      created_at            TEXT DEFAULT (datetime('now')),

      UNIQUE(store_id, property_id, captured_bucket_utc, raw_location_key, metrics_version)
    )`);
    w._save();
    w._db.run('CREATE INDEX IF NOT EXISTS idx_ga4geo_rt_store_bucket ON ga4_geo_realtime_snapshots(store_id, property_id, captured_bucket_utc)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_ga4geo_rt_store_district ON ga4_geo_realtime_snapshots(store_id, district_code, captured_bucket_utc)');
    w._save();
  } catch (e) { console.warn('[DB] ga4_geo_realtime_snapshots table:', e.message); }
}

function _initGa4GeoRangeStatsTable(w) {
  try {
    w._db.run(`CREATE TABLE IF NOT EXISTS ga4_geo_range_stats (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id              TEXT NOT NULL,
      property_id           TEXT NOT NULL,

      range_start_date      TEXT NOT NULL,
      range_end_date        TEXT NOT NULL,
      timezone              TEXT NOT NULL DEFAULT 'Asia/Taipei',

      country_raw           TEXT,
      region_raw             TEXT,
      city_raw               TEXT,
      raw_location_key      TEXT NOT NULL,

      country_code          TEXT,
      county_code           TEXT,
      county_name           TEXT,
      district_code          TEXT,
      district_name          TEXT,

      normalization_status  TEXT NOT NULL DEFAULT 'unknown',
      administrative_level  TEXT,

      active_users           INTEGER NOT NULL DEFAULT 0,
      new_users              INTEGER NOT NULL DEFAULT 0,
      sessions               INTEGER NOT NULL DEFAULT 0,

      page_view_count        INTEGER NOT NULL DEFAULT 0,
      view_product_count     INTEGER NOT NULL DEFAULT 0,
      view_item_count        INTEGER NOT NULL DEFAULT 0,
      add_to_cart_count      INTEGER NOT NULL DEFAULT 0,
      begin_checkout_count   INTEGER NOT NULL DEFAULT 0,
      checkout_click_count   INTEGER NOT NULL DEFAULT 0,
      purchase_count         INTEGER NOT NULL DEFAULT 0,

      transaction_count      INTEGER NOT NULL DEFAULT 0,
      purchase_revenue       REAL NOT NULL DEFAULT 0,
      currency               TEXT,

      metrics_version        TEXT NOT NULL DEFAULT 'v1',
      event_mapping_version  TEXT NOT NULL DEFAULT 'v1',
      normalization_version  TEXT NOT NULL DEFAULT 'v1',
      source                 TEXT NOT NULL DEFAULT 'ga4_report',

      synced_at_utc          TEXT NOT NULL DEFAULT (datetime('now')),
      sync_run_id            TEXT,
      created_at             TEXT DEFAULT (datetime('now')),
      updated_at             TEXT DEFAULT (datetime('now')),

      UNIQUE(store_id, property_id, range_start_date, range_end_date, raw_location_key, metrics_version, event_mapping_version)
    )`);
    w._save();
    w._db.run('CREATE INDEX IF NOT EXISTS idx_ga4geo_range_store_range ON ga4_geo_range_stats(store_id, property_id, range_start_date, range_end_date)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_ga4geo_range_store_district ON ga4_geo_range_stats(store_id, district_code, range_start_date, range_end_date)');
    w._save();
  } catch (e) { console.warn('[DB] ga4_geo_range_stats table:', e.message); }
}

function _initGa4GeoSyncRunsTable(w) {
  try {
    w._db.run(`CREATE TABLE IF NOT EXISTS ga4_geo_sync_runs (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id           TEXT NOT NULL,
      property_id        TEXT,
      sync_type          TEXT NOT NULL,
      range_start_date   TEXT,
      range_end_date     TEXT,

      started_at_utc     TEXT NOT NULL DEFAULT (datetime('now')),
      finished_at_utc    TEXT,

      status             TEXT NOT NULL DEFAULT 'running',
      rows_received      INTEGER NOT NULL DEFAULT 0,
      rows_saved         INTEGER NOT NULL DEFAULT 0,
      rows_unknown       INTEGER NOT NULL DEFAULT 0,
      rows_overseas      INTEGER NOT NULL DEFAULT 0,
      requests_used      INTEGER NOT NULL DEFAULT 0,

      error_code         TEXT,
      error_message_safe TEXT,

      partial             INTEGER NOT NULL DEFAULT 0,
      stale_fallback_used INTEGER NOT NULL DEFAULT 0,
      source              TEXT NOT NULL DEFAULT 'ga4_geo_sync_service',
      created_at          TEXT DEFAULT (datetime('now'))
    )`);
    w._save();
    w._db.run('CREATE INDEX IF NOT EXISTS idx_ga4geo_syncruns_store_time ON ga4_geo_sync_runs(store_id, started_at_utc)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_ga4geo_syncruns_store_type ON ga4_geo_sync_runs(store_id, sync_type, started_at_utc)');
    w._save();
  } catch (e) { console.warn('[DB] ga4_geo_sync_runs table:', e.message); }
}

// ============================================================
// H1.4.12｜快閃取餐排程中心 × 多日期多地點場次 — Phase 1 / Phase 1.1 資料模型
//
// 原則（沿用專案既有 safe migration 慣例）：
//   - 新表一律 CREATE TABLE IF NOT EXISTS + CREATE INDEX IF NOT EXISTS。
//   - orders 既有欄位一律不動；只用 try/catch ALTER TABLE ADD COLUMN 補新欄位。
//   - 絕不 DROP / 重建 / 清空既有 orders、settings、products 或任何既有資料表。
//   - 所有新表都以 store_id 隔離，不使用 tenant_id（沿用專案既有慣例）。
//   - 六張表逐一在 Reality Audit 中確認過現有結構（settings 的 key-value、
//     既有 pickup_*_snapshot 欄位、既有 line_cart_handoff_tokens 等）皆無法
//     安全承載「多場次、多地點、每場次獨立商品份數與競態安全扣減」的需求，
//     因此六張表全部必要，細節見 H1.4.12_POPUP_PICKUP_DATA_MODEL.md。
//
// Phase 1.1 修正（見 H1.4.12_PHASE1_1_CORRECTION_REPORT.md）：
//   1. popup_session_products.product_id / popup_order_allocations.product_id
//      改為 INTEGER NOT NULL（對齊 products.id 型別）。若偵測到 Phase 1
//      checkpoint 留下的舊版 TEXT schema，就地重建保留資料（settings 表
//      複合 PK 重建的同一套手法：CREATE ..._new → 搬移資料 → DROP → RENAME）；
//      若既有資料混有非整數值，明確拋錯，不靜默略過、不刪資料。
//   2. popup_order_allocations 新增 UNIQUE(store_id, session_id, order_id,
//      product_id) 資料庫層唯一保護；建立前先檢查既有重複，重複則明確拋錯。
//   3. popup_pickup_enabled 改為對「目前資料庫裡所有 store」逐一 seed（而非
//      寫死 store_001），已存在的值一律不覆蓋。
//   4. 移除吞掉所有錯誤的外層大 try/catch：各建表/修復步驟失敗會直接向上
//      拋出（讓 initDb() 明確失敗），並在整個 migration 結尾做 schema
//      postcondition 驗證，任何缺漏一律拋錯，不允許「看起來啟動成功但其實
//      漏了一部分」。
// ============================================================

function _popupMigrationStep(label, fn) {
  try {
    fn();
  } catch (e) {
    // 不吞錯誤：補上是哪一個 migration 步驟失敗的上下文後，原樣向上拋出，
    // 讓 initDb() 明確失敗，而不是印一行 warning 就當作啟動成功。
    const err = new Error(`[H1.4.12 popup pickup migration] 步驟「${label}」失敗：${e.message}`);
    err.cause = e;
    throw err;
  }
}

function _initPopupPickupTables(w) {
  _popupMigrationStep('popup_campaigns 建表', () => {
    w._db.run(`CREATE TABLE IF NOT EXISTS popup_campaigns (
      id            TEXT PRIMARY KEY,
      store_id      TEXT NOT NULL,
      public_code   TEXT NOT NULL,
      name          TEXT NOT NULL DEFAULT '',
      description   TEXT NOT NULL DEFAULT '',
      image_url     TEXT NOT NULL DEFAULT '',
      status        TEXT NOT NULL DEFAULT 'draft',
      sort_order    INTEGER NOT NULL DEFAULT 0,
      created_at    TEXT DEFAULT (datetime('now','localtime')),
      updated_at    TEXT DEFAULT (datetime('now','localtime'))
    )`);
    w._save();
    w._db.run('CREATE INDEX IF NOT EXISTS idx_popup_campaigns_store ON popup_campaigns(store_id, status, sort_order)');
    w._save();
  });
  _popupMigrationStep('popup_campaigns public_code 精確唯一索引驗證／修復', () => {
    _ensureExactUniqueIndex(w, {
      indexName: 'idx_popup_campaigns_public_code',
      table: 'popup_campaigns',
      columns: ['public_code'],
      findDuplicatesSql: `SELECT public_code, COUNT(*) as c FROM popup_campaigns GROUP BY public_code HAVING COUNT(*) > 1`,
    });
  });

  _popupMigrationStep('popup_locations 建表', () => {
    w._db.run(`CREATE TABLE IF NOT EXISTS popup_locations (
      id            TEXT PRIMARY KEY,
      store_id      TEXT NOT NULL,
      name          TEXT NOT NULL DEFAULT '',
      place_id      TEXT NOT NULL DEFAULT '',
      address       TEXT NOT NULL DEFAULT '',
      address_note  TEXT NOT NULL DEFAULT '',
      lat           REAL,
      lng           REAL,
      active        INTEGER NOT NULL DEFAULT 1,
      created_at    TEXT DEFAULT (datetime('now','localtime')),
      updated_at    TEXT DEFAULT (datetime('now','localtime'))
    )`);
    w._save();
    w._db.run('CREATE INDEX IF NOT EXISTS idx_popup_locations_store ON popup_locations(store_id, active)');
    w._save();
  });

  _popupMigrationStep('popup_sessions 建表', () => {
    // 場次地點資料於建立時複製，避免地點庫日後修改靜默變更已發布場次（規格 5.2）。
    w._db.run(`CREATE TABLE IF NOT EXISTS popup_sessions (
      id                  TEXT PRIMARY KEY,
      store_id            TEXT NOT NULL,
      campaign_id         TEXT NOT NULL,
      public_code         TEXT NOT NULL,
      name                TEXT NOT NULL DEFAULT '',
      pickup_date         TEXT NOT NULL DEFAULT '',
      pickup_start_time   TEXT NOT NULL DEFAULT '',
      pickup_end_time     TEXT NOT NULL DEFAULT '',
      order_open_at       TEXT NOT NULL DEFAULT '',
      order_cutoff_at     TEXT NOT NULL DEFAULT '',
      location_id         TEXT NOT NULL DEFAULT '',
      place_name          TEXT NOT NULL DEFAULT '',
      place_id            TEXT NOT NULL DEFAULT '',
      address             TEXT NOT NULL DEFAULT '',
      address_note        TEXT NOT NULL DEFAULT '',
      lat                 REAL,
      lng                 REAL,
      status              TEXT NOT NULL DEFAULT 'draft',
      product_scope       TEXT NOT NULL DEFAULT 'all_takeout',
      max_orders          INTEGER NOT NULL DEFAULT 0,
      sort_order          INTEGER NOT NULL DEFAULT 0,
      revision            INTEGER NOT NULL DEFAULT 1,
      created_at          TEXT DEFAULT (datetime('now','localtime')),
      updated_at          TEXT DEFAULT (datetime('now','localtime'))
    )`);
    w._save();
    w._db.run('CREATE INDEX IF NOT EXISTS idx_popup_sessions_store ON popup_sessions(store_id, status, pickup_date)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_popup_sessions_campaign ON popup_sessions(campaign_id)');
    w._save();
  });
  _popupMigrationStep('popup_sessions public_code 精確唯一索引驗證／修復', () => {
    _ensureExactUniqueIndex(w, {
      indexName: 'idx_popup_sessions_public_code',
      table: 'popup_sessions',
      columns: ['public_code'],
      findDuplicatesSql: `SELECT public_code, COUNT(*) as c FROM popup_sessions GROUP BY public_code HAVING COUNT(*) > 1`,
    });
  });

  _popupMigrationStep('popup_session_products 建表／product_id 型別修復（atomic）', () => {
    _createOrRepairIntegerProductIdTable(w, {
      table: 'popup_session_products',
      createSql: `CREATE TABLE IF NOT EXISTS popup_session_products (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        store_id    TEXT NOT NULL,
        session_id  TEXT NOT NULL,
        product_id  INTEGER NOT NULL,
        enabled     INTEGER NOT NULL DEFAULT 1,
        quota_qty   INTEGER NOT NULL DEFAULT 0,
        created_at  TEXT DEFAULT (datetime('now','localtime')),
        updated_at  TEXT DEFAULT (datetime('now','localtime'))
      )`,
      // 舊 TEXT schema 重建時要搬移的欄位（順序需對齊 createSql）
      columns: ['id', 'store_id', 'session_id', 'product_id', 'enabled', 'quota_qty', 'created_at', 'updated_at'],
      // preflight 碰撞檢查鍵——必須跟下面 idx_popup_session_products_uniq 完全一致
      uniqueKeyColumns: ['session_id', 'product_id'],
      // 只有非唯一性、輔助查詢用的 index 在這裡建；唯一索引另外用
      // _ensureExactUniqueIndex 統一處理（涵蓋「假同名 index」情境）。
      otherIndexes: [
        'CREATE INDEX IF NOT EXISTS idx_popup_session_products_store ON popup_session_products(store_id)',
      ],
    });
  });
  _popupMigrationStep('popup_session_products 精確唯一索引驗證／修復', () => {
    _ensureExactUniqueIndex(w, {
      indexName: 'idx_popup_session_products_uniq',
      table: 'popup_session_products',
      columns: ['session_id', 'product_id'],
      findDuplicatesSql: `SELECT session_id, product_id, COUNT(*) as c FROM popup_session_products GROUP BY session_id, product_id HAVING COUNT(*) > 1`,
    });
  });

  _popupMigrationStep('popup_order_allocations 建表／product_id 型別修復（atomic）', () => {
    // status='active' 佔用份數；status='released' 已因取消/作廢釋放。
    // 冪等釋放：釋放時一律用 UPDATE ... WHERE status='active'，只有真正從
    // active 轉為 released 的那一次才算成功，重複呼叫不會重複改變任何列
    // （這只證明「狀態轉換」冪等，不代表已完成份數扣減/負數保護的驗證——
    // 後者屬於 Phase 3 扣減交易邏輯範圍，見 REALITY_AUDIT 的證據邊界說明）。
    _createOrRepairIntegerProductIdTable(w, {
      table: 'popup_order_allocations',
      createSql: `CREATE TABLE IF NOT EXISTS popup_order_allocations (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        store_id     TEXT NOT NULL,
        session_id   TEXT NOT NULL,
        order_id     TEXT NOT NULL,
        product_id   INTEGER NOT NULL,
        qty          INTEGER NOT NULL DEFAULT 0,
        status       TEXT NOT NULL DEFAULT 'active',
        created_at   TEXT DEFAULT (datetime('now','localtime')),
        released_at  TEXT NOT NULL DEFAULT ''
      )`,
      columns: ['id', 'store_id', 'session_id', 'order_id', 'product_id', 'qty', 'status', 'created_at', 'released_at'],
      uniqueKeyColumns: ['store_id', 'session_id', 'order_id', 'product_id'],
      otherIndexes: [
        'CREATE INDEX IF NOT EXISTS idx_popup_alloc_session_product ON popup_order_allocations(session_id, product_id, status)',
        'CREATE INDEX IF NOT EXISTS idx_popup_alloc_order ON popup_order_allocations(order_id)',
        'CREATE INDEX IF NOT EXISTS idx_popup_alloc_store ON popup_order_allocations(store_id)',
      ],
    });
  });
  _popupMigrationStep('popup_order_allocations 精確唯一索引驗證／修復（store_id+session_id+order_id+product_id）', () => {
    _ensureExactUniqueIndex(w, {
      indexName: 'idx_popup_alloc_unique',
      table: 'popup_order_allocations',
      columns: ['store_id', 'session_id', 'order_id', 'product_id'],
      findDuplicatesSql: `
        SELECT store_id, session_id, order_id, product_id, COUNT(*) as c
        FROM popup_order_allocations
        GROUP BY store_id, session_id, order_id, product_id
        HAVING COUNT(*) > 1
      `,
    });
  });

  _popupMigrationStep('popup_session_change_logs 建表', () => {
    w._db.run(`CREATE TABLE IF NOT EXISTS popup_session_change_logs (
      id                     INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id               TEXT NOT NULL,
      session_id             TEXT NOT NULL,
      revision_before        INTEGER NOT NULL DEFAULT 0,
      revision_after         INTEGER NOT NULL DEFAULT 0,
      before_json            TEXT NOT NULL DEFAULT '{}',
      after_json             TEXT NOT NULL DEFAULT '{}',
      change_reason          TEXT NOT NULL DEFAULT '',
      affected_order_count   INTEGER NOT NULL DEFAULT 0,
      created_at             TEXT DEFAULT (datetime('now','localtime'))
    )`);
    w._save();
    w._db.run('CREATE INDEX IF NOT EXISTS idx_popup_change_logs_session ON popup_session_change_logs(session_id, created_at)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_popup_change_logs_store ON popup_session_change_logs(store_id)');
    w._save();
  });
  // R51：快閃地點／場次的結構化地區欄位（縣市、行政區、郵遞區號）。只新增欄位，
  // 不重建表、不刪資料，可重複執行。回填只用系統既有的台灣行政區權威資料對
  // 地址做開頭精確比對（utils/popupRegion.parseRegionFromAddress），比對不到
  // 就保持空白＝「地區待補」，不呼叫任何外部地理編碼服務。已有值的列不覆蓋。
  _popupMigrationStep('R51 popup 地區欄位（city/district/postal_code）', () => {
    const { parseRegionFromAddress } = require('./popupRegion');
    ['popup_locations', 'popup_sessions'].forEach((table) => {
      const cols = new Set(w.all(`PRAGMA table_info(${table})`).map((c) => c.name));
      ['city', 'district', 'postal_code'].forEach((col) => {
        if (!cols.has(col)) w._db.run(`ALTER TABLE ${table} ADD COLUMN ${col} TEXT NOT NULL DEFAULT ''`);
      });
      w._save();
      const rows = w.all(`SELECT id, address, postal_code FROM ${table} WHERE (city IS NULL OR city='') AND (district IS NULL OR district='')`);
      let changed = 0;
      rows.forEach((r) => {
        const hit = parseRegionFromAddress(r.address);
        if (!hit) return;
        w._db.run(`UPDATE ${table} SET city=?, district=?, postal_code=CASE WHEN postal_code IS NULL OR postal_code='' THEN ? ELSE postal_code END WHERE id=? AND (city IS NULL OR city='')`,
          [hit.city, hit.district, hit.postal_code || '', r.id]);
        changed += 1;
      });
      if (changed) w._save();
    });
  });
  // 注意：schema postcondition 驗證（含 orders 九欄位）移到
  // _runPopupPickupOrdersMigration() 執行完之後才做——orders 的九個欄位是在
  // 那個函式裡才被 ALTER TABLE 加上，這裡（_initPopupPickupTables）只建立
  // 六張快閃表，此時 orders 欄位還沒補上，太早驗證一定會誤判失敗。
}

// ── Phase 1.2：canonical 正整數字串判斷 ─────────────────────────────────
// 只接受「0」或「不含前導零的正整數」，且必須落在 JS 安全整數範圍內（遠小於
// SQLite INTEGER 實際可容納的 64-bit 範圍，但足以涵蓋任何實際商品 ID，選用
// 更保守的邊界可避免 CAST 後在 JS 端計算/比較時失真）。明確拒絕：空白、正
// 負號、小數點、前導零（'01'）、非數字字元、超出安全整數範圍的超長數字。
const _CANONICAL_INT_RE = /^(0|[1-9][0-9]*)$/;
function _isCanonicalIntegerString(v) {
  if (typeof v !== 'string') return false;
  if (!_CANONICAL_INT_RE.test(v)) return false;
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= 0;
}

// ── Phase 1.2：TEXT → INTEGER 轉換前的完整 preflight ────────────────────
// 1. 逐筆檢查 product_id 是否為 canonical 正整數字串；只要有一筆不是，明確
//    拋錯，不嘗試「盡量轉換」。
// 2. 即使全部 canonical，仍需檢查「轉型後在 uniqueKeyColumns 範圍內是否會
//    產生重複鍵」——canonical 字串彼此不會碰撞（bijective），但這裡刻意保留
//    獨立的碰撞檢查作為第二道防線，涵蓋任何 canonical 判斷本身可能有疏漏的
//    情境，且明確對應規格要求的「驗證轉型後不會產生唯一鍵碰撞」。
function _preflightIntegerConversion(w, table, uniqueKeyColumns) {
  const rows = w.all(`SELECT id, product_id FROM ${table}`);
  const badFormat = rows.filter((r) => !_isCanonicalIntegerString(String(r.product_id)));
  if (badFormat.length > 0) {
    const sample = badFormat.slice(0, 5).map((r) => `id=${r.id} product_id=${JSON.stringify(r.product_id)}`).join('; ');
    throw new Error(
      `${table} 有 ${badFormat.length} 筆 product_id 不是 canonical 正整數字串` +
      `（拒絕空白、正負號、小數點、前導零如 '01'、非數字字元、超出安全整數範圍等情況），` +
      `拒絕自動修復以避免資料損毀或轉型後失真。範例：${sample}。請先人工修正這些資料列後再重跑 migration。`
    );
  }

  const groupCols = uniqueKeyColumns.map((c) => (c === 'product_id' ? 'CAST(product_id AS INTEGER)' : c));
  const dupRows = w.all(`
    SELECT ${groupCols.join(', ')}, COUNT(*) as c, GROUP_CONCAT(id) as ids
    FROM ${table}
    GROUP BY ${groupCols.join(', ')}
    HAVING COUNT(*) > 1
  `);
  if (dupRows.length > 0) {
    const sample = dupRows.slice(0, 5).map((r) => JSON.stringify(r)).join('; ');
    throw new Error(
      `${table} 轉換為 INTEGER 後會在 (${uniqueKeyColumns.join(', ')}) 產生重複鍵` +
      `（例如不同 product_id 字串表示法碰撞成同一個整數值），拒絕自動修復以避免資料損毀。` +
      `範例：${sample}。請先人工排查這些資料列後再重跑 migration。`
    );
  }
}

// ── 通用 helper：確保 <table>.product_id 是 INTEGER。────────────────────
// 三種情況：
//   A) 表不存在                      → 直接用新版 createSql 建立（INTEGER，一步到位）。
//   B) 表已存在，product_id 已是 INTEGER → 什麼都不做（idempotent）。
//   C) 表已存在，product_id 是「明確的 Phase 1 TEXT schema」→ preflight
//      通過後，在單一 SQLite transaction 內完成整個重建（建新表→搬資料→
//      驗證筆數與逐列資料→DROP 舊表→RENAME→驗證 schema），任一步驟失敗
//      皆 ROLLBACK 且不呼叫 _save()，讓磁碟上的檔案維持修復前的狀態。
//   D) 表已存在，product_id 是 REAL / BLOB / 無型別 / 其他未知型別 → 明確
//      拋錯，拒絕自動修復（只允許修復明確辨識出的 Phase 1 TEXT schema）。
//
// 唯一索引（idx_popup_session_products_uniq / idx_popup_alloc_unique）刻意
// 不在這裡建立，統一交給呼叫端接續呼叫 _ensureExactUniqueIndex()——這樣
// 「全新安裝」「已是 INTEGER」「剛修復完成」三條路徑都會經過同一份「假同名
// index」防護邏輯，不必各自重複實作一次。
function _createOrRepairIntegerProductIdTable(w, opts) {
  const { table, createSql, columns, uniqueKeyColumns, otherIndexes } = opts;

  const existing = w.all(`PRAGMA table_info(${table})`);
  const tableExists = existing.length > 0;

  if (!tableExists) {
    // 情況 A：全新安裝，直接用 INTEGER 版本建表。
    w._db.run(createSql);
    w._save();
    otherIndexes.forEach((sql) => w._db.run(sql));
    w._save();
    return;
  }

  const productIdMeta = existing.find((c) => String(c.name).toLowerCase() === 'product_id');
  if (!productIdMeta) {
    throw new Error(`${table} 已存在但缺少 product_id 欄位，型別未知，無法安全判斷是否需要修復`);
  }
  const currentType = String(productIdMeta.type || '').toUpperCase();

  if (currentType === 'INTEGER') {
    // 情況 B：已經是正確型別，僅確保輔助 index 存在（idempotent）。
    otherIndexes.forEach((sql) => w._db.run(sql));
    w._save();
    return;
  }

  if (currentType !== 'TEXT') {
    // 情況 D：REAL / BLOB / 無型別 / 其他未知 schema——不是本函式能辨識的
    // 「明確 Phase 1 TEXT schema」，一律拒絕自動修復。
    throw new Error(
      `${table}.product_id 目前型別為 ${currentType || '(無型別)'}，不是已知的 Phase 1 TEXT schema，` +
      `拒絕自動修復（只允許修復明確辨識出的 TEXT → INTEGER 情境，避免對未知 schema 做出錯誤假設）。`
    );
  }

  // 情況 C：偵測到明確的 Phase 1 TEXT schema，開始 preflight + atomic 重建。
  console.warn(`[DB] ${table}: 偵測到 product_id 為 Phase 1 舊版 TEXT 型別，開始 preflight 檢查...`);
  _preflightIntegerConversion(w, table, uniqueKeyColumns);
  console.warn(`[DB] ${table}: preflight 通過，開始 atomic 重建為 INTEGER...`);

  const newTable = `${table}_new_h1412`;
  w._db.run('BEGIN');
  try {
    try { w._db.run(`DROP TABLE IF EXISTS ${newTable}`); } catch {}

    const newCreateSql = createSql.replace(new RegExp(`CREATE TABLE IF NOT EXISTS ${table}`), `CREATE TABLE ${newTable}`);
    w._db.run(newCreateSql);

    const colList = columns.join(', ');
    const selectList = columns.map((c) => (c === 'product_id' ? 'CAST(product_id AS INTEGER)' : c)).join(', ');
    w._db.run(`INSERT INTO ${newTable} (${colList}) SELECT ${selectList} FROM ${table}`);

    // 驗證搬移筆數。
    const oldCount = w.get(`SELECT COUNT(*) as c FROM ${table}`).c;
    const newCount = w.get(`SELECT COUNT(*) as c FROM ${newTable}`).c;
    if (oldCount !== newCount) {
      throw new Error(`資料搬移筆數不符：舊表 ${oldCount} 筆，新表 ${newCount} 筆`);
    }

    // 驗證逐列資料（不只驗證筆數）：以 id 為鍵，比對每個欄位（product_id 用
    // CAST 後比較）在新表中是否完全一致，任何缺漏或不一致都視為失敗。
    const rowCheckConds = columns
      .map((c) => (c === 'product_id' ? `n.product_id IS NOT CAST(o.product_id AS INTEGER)` : `n.${c} IS NOT o.${c}`))
      .join(' OR ');
    const mismatch = w.get(`
      SELECT COUNT(*) as c FROM ${table} o
      LEFT JOIN ${newTable} n ON n.id = o.id
      WHERE n.id IS NULL OR (${rowCheckConds})
    `).c;
    if (mismatch > 0) {
      throw new Error(`資料搬移逐列驗證失敗：有 ${mismatch} 筆資料在新表中缺漏或欄位值不一致`);
    }

    w._db.run(`DROP TABLE ${table}`);
    w._db.run(`ALTER TABLE ${newTable} RENAME TO ${table}`);

    otherIndexes.forEach((sql) => w._db.run(sql));

    // 交易內再次驗證型別（RENAME 後表名已還原成原名）。
    const afterMeta = w.all(`PRAGMA table_info(${table})`);
    const afterProductId = afterMeta.find((c) => String(c.name).toLowerCase() === 'product_id');
    if (!afterProductId || String(afterProductId.type || '').toUpperCase() !== 'INTEGER') {
      throw new Error(`${table} 重建後 product_id 型別驗證失敗，目前型別為 ${afterProductId ? afterProductId.type : '(欄位遺失)'}`);
    }

    w._db.run('COMMIT');
  } catch (e) {
    try { w._db.run('ROLLBACK'); } catch (e2) { /* ROLLBACK 本身失敗也不掩蓋原始錯誤 */ }
    throw e;
  }
  // 只有 COMMIT 成功後才落地寫檔；任何失敗都在 ROLLBACK 之後拋出，此時記憶體
  // 內的 sql.js Database 已經還原成交易前狀態，且因為還沒呼叫過 _save()，
  // 磁碟上的檔案完全沒被觸碰，原表型別／資料／索引維持修復前原樣。
  w._save();
  console.warn(`[DB] ${table}: product_id 型別修復完成並已 commit，schema 已為 INTEGER`);
}

// ── Phase 1.2：index 精確定義查詢 helper（table/unique/欄位順序/欄位名稱）──
function _getIndexActualDefinition(w, table, indexName) {
  const list = w.all(`PRAGMA index_list(${table})`);
  const found = list.find((r) => r.name === indexName);
  if (!found) return null;
  const info = w.all(`PRAGMA index_info(${indexName})`).slice().sort((a, b) => a.seqno - b.seqno);
  return { unique: Number(found.unique) === 1, columns: info.map((r) => r.name) };
}
function _indexDefinitionMatches(actual, expectedColumns) {
  if (!actual || !actual.unique) return false;
  if (actual.columns.length !== expectedColumns.length) return false;
  return actual.columns.every((c, i) => c === expectedColumns[i]);
}

// ── Phase 1.2：確保「精確定義」的 UNIQUE index 存在——不只看名稱。────────
// 若同名 index 已存在但定義不符（非 UNIQUE、欄位數/順序/名稱不對，例如被
// 舊版程式或人為操作建立的「假同名 index」)，DROP INDEX 本身不會遺失任何
// 資料列（index 只是加速查詢用的衍生結構），因此可以安全地先 DROP 再依照
// 期望定義重建；重建前一樣要先檢查底層資料有沒有重複，避免建出一個「看起
// 來是 UNIQUE，但其實建立當下就選擇性忽略了重複資料」的假象。
function _ensureExactUniqueIndex(w, opts) {
  const { indexName, table, columns, findDuplicatesSql } = opts;
  const actual = _getIndexActualDefinition(w, table, indexName);
  if (_indexDefinitionMatches(actual, columns)) return; // 已經完全正確，idempotent no-op

  if (actual) {
    console.warn(
      `[DB] index ${indexName}（table=${table}）定義不符期望：實際 unique=${actual.unique}, columns=[${actual.columns.join(',')}]，` +
      `期望 unique=true, columns=[${columns.join(',')}]。DROP INDEX 不會遺失資料列，準備安全重建...`
    );
    w._db.run(`DROP INDEX ${indexName}`);
  }

  const dupRows = w.all(findDuplicatesSql);
  if (dupRows.length > 0) {
    const sample = dupRows.slice(0, 5).map((r) => JSON.stringify(r)).join('; ');
    throw new Error(
      `${table} 存在 ${dupRows.length} 組重複的 (${columns.join(', ')})，無法建立/修復 UNIQUE index ${indexName}，` +
      `不會自動刪除任何資料。請先人工排查衝突資料。範例：${sample}`
    );
  }

  w._db.run(`CREATE UNIQUE INDEX ${indexName} ON ${table}(${columns.join(', ')})`);
  w._save();
}

// ── schema postcondition：啟動完成時必須確認六張表、必要 index（含精確定義：
//    表、UNIQUE、欄位順序與名稱，不只看名稱是否存在）、orders 九欄位全部
//    存在，任何缺漏一律拋錯（不允許「看起來啟動成功但其實漏了一部分」）。──
function _verifyPopupPickupSchemaPostcondition(w) {
  const requiredTables = [
    'popup_campaigns', 'popup_locations', 'popup_sessions',
    'popup_session_products', 'popup_order_allocations', 'popup_session_change_logs',
  ];
  const existingTables = new Set(w.all("SELECT name FROM sqlite_master WHERE type='table'").map((r) => r.name));
  const missingTables = requiredTables.filter((t) => !existingTables.has(t));
  if (missingTables.length > 0) {
    throw new Error(`popup pickup schema postcondition 失敗：缺少資料表 ${missingTables.join(', ')}`);
  }

  const requiredUniqueIndexes = [
    { name: 'idx_popup_campaigns_public_code', table: 'popup_campaigns', columns: ['public_code'] },
    { name: 'idx_popup_sessions_public_code', table: 'popup_sessions', columns: ['public_code'] },
    { name: 'idx_popup_session_products_uniq', table: 'popup_session_products', columns: ['session_id', 'product_id'] },
    { name: 'idx_popup_alloc_unique', table: 'popup_order_allocations', columns: ['store_id', 'session_id', 'order_id', 'product_id'] },
  ];
  requiredUniqueIndexes.forEach(({ name, table, columns }) => {
    const actual = _getIndexActualDefinition(w, table, name);
    if (!actual) {
      throw new Error(`popup pickup schema postcondition 失敗：缺少 index ${name}（table=${table}）`);
    }
    if (!_indexDefinitionMatches(actual, columns)) {
      throw new Error(
        `popup pickup schema postcondition 失敗：index ${name}（table=${table}）定義不符，` +
        `實際 unique=${actual.unique} columns=[${actual.columns.join(',')}]，` +
        `期望 unique=true columns=[${columns.join(',')}]`
      );
    }
  });

  const spCols = w.all('PRAGMA table_info(popup_session_products)');
  const spProductId = spCols.find((c) => String(c.name).toLowerCase() === 'product_id');
  if (!spProductId || String(spProductId.type || '').toUpperCase() !== 'INTEGER') {
    throw new Error('popup pickup schema postcondition 失敗：popup_session_products.product_id 不是 INTEGER');
  }

  const allocCols = w.all('PRAGMA table_info(popup_order_allocations)');
  const allocProductId = allocCols.find((c) => String(c.name).toLowerCase() === 'product_id');
  if (!allocProductId || String(allocProductId.type || '').toUpperCase() !== 'INTEGER') {
    throw new Error('popup pickup schema postcondition 失敗：popup_order_allocations.product_id 不是 INTEGER');
  }

  const orderCols = new Set(w.all('PRAGMA table_info(orders)').map((c) => c.name));
  const requiredOrderCols = [
    'pickup_type', 'popup_campaign_id', 'popup_session_id',
    'popup_campaign_name_snapshot', 'popup_session_name_snapshot',
    'popup_session_public_code_snapshot', 'popup_pickup_date_snapshot',
    'popup_pickup_start_time_snapshot', 'popup_pickup_end_time_snapshot',
  ];
  const missingOrderCols = requiredOrderCols.filter((c) => !orderCols.has(c));
  if (missingOrderCols.length > 0) {
    throw new Error(`popup pickup schema postcondition 失敗：orders 缺少欄位 ${missingOrderCols.join(', ')}`);
  }
}

// ── orders 向下相容欄位（規格 5.7）——安全、可重複執行的 ALTER TABLE，
//    絕不影響既有一般外帶／外送訂單資料；backfill 只補「目前是空值」的列，
//    重複執行不會覆蓋已經被本功能寫入過的 pickup_type。──────────────
function _runPopupPickupOrdersMigration(w) {
  const popupOrderCols = [
    ['pickup_type',                          "TEXT DEFAULT ''"],
    ['popup_campaign_id',                    "TEXT DEFAULT ''"],
    ['popup_session_id',                     "TEXT DEFAULT ''"],
    ['popup_campaign_name_snapshot',         "TEXT DEFAULT ''"],
    ['popup_session_name_snapshot',          "TEXT DEFAULT ''"],
    ['popup_session_public_code_snapshot',   "TEXT DEFAULT ''"],
    ['popup_pickup_date_snapshot',           "TEXT DEFAULT ''"],
    ['popup_pickup_start_time_snapshot',     "TEXT DEFAULT ''"],
    ['popup_pickup_end_time_snapshot',       "TEXT DEFAULT ''"],
  ];
  popupOrderCols.forEach(([col, def]) => {
    try { w._db.run(`ALTER TABLE orders ADD COLUMN ${col} ${def}`); w._save(); } catch {}
  });

  // Backfill（規格 5.7）：
  //   舊外帶訂單 → pickup_type='store'
  //   舊外送訂單 → pickup_type=''（維持空字串，不得誤標成門市自取）
  // 條件限定 pickup_type 目前為空字串/NULL 時才補，天然具備重複執行安全性：
  // 未來由快閃流程建立的訂單會在寫入當下就明確帶入 pickup_type='popup'，
  // 不會被這段 backfill 覆蓋。
  _popupMigrationStep('orders backfill（舊外帶）', () => {
    w._db.run(`
      UPDATE orders SET pickup_type='store'
      WHERE (pickup_type IS NULL OR pickup_type='')
        AND order_mode='takeout'
    `);
    w._save();
  });

  _popupMigrationStep('orders backfill（舊外送）', () => {
    // 明確排除快閃訂單自己（保險：即使 order_mode 誤植為 delivery 也不動 popup 訂單）。
    w._db.run(`
      UPDATE orders SET pickup_type=''
      WHERE order_mode='delivery'
        AND (popup_session_id IS NULL OR popup_session_id='')
        AND pickup_type != ''
        AND pickup_type != 'popup'
    `);
    w._save();
  });

  _popupMigrationStep('orders popup index', () => {
    w._db.run('CREATE INDEX IF NOT EXISTS idx_orders_popup_session ON orders(store_id, popup_session_id)');
    w._db.run('CREATE INDEX IF NOT EXISTS idx_orders_pickup_type ON orders(store_id, pickup_type)');
    w._save();
  });

  // 快閃取餐總開關（規格 7.4，Phase 1.1 修正）：對「目前資料庫裡所有 store」
  // 逐一 seed 預設值 '0'（INSERT OR IGNORE，已存在的值一律不覆蓋）。未來透過
  // routes/superAdmin.js 建立的新店家，該路由本身也會在建立當下直接 seed
  // 一次（見 routes/superAdmin.js 的 sd('popup_pickup_enabled','0')），不需
  // 等到下次伺服器重啟才補上。正式的 line_order feature-gate 白名單／管理
  // API 邏輯留到 Phase 2 實作 routes/popup-pickup.js 時一併處理。
  _popupMigrationStep('popup_pickup_enabled 全店 seed', () => {
    const stores = w.all('SELECT store_id FROM stores');
    stores.forEach((row) => {
      const sid = row.store_id;
      if (!sid) return;
      w._db.run("INSERT OR IGNORE INTO settings (store_id,key,value) VALUES (?, 'popup_pickup_enabled', '0')", [sid]);
    });
    w._save();
  });

  // 全部欄位/表/index 都處理完後，最後做一次完整 schema postcondition 驗證。
  _popupMigrationStep('schema postcondition 驗證', () => {
    _verifyPopupPickupSchemaPostcondition(w);
  });
}

module.exports = { getDb, initDb, isDurableError, DurableCommitError, durabilityMetrics, cleanupStaleDurableTemps, getStorageInfo };

// Note: migration_logs table is created on-demand in routes/migration.js
// to keep backward compatibility with existing DB instances.
