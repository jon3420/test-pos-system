// server.js — POS SaaS Foundation R1
const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const path = require('path');
const http = require('http');
const { WebSocketServer } = require('ws');
const { initDb, getDb } = require('./utils/db');
const { getAllInventoryStatuses } = require('./utils/inventoryHelper');
const { requireStore } = require('./middleware/storeGuard');
const { requireFeature, invalidateFeatureCache } = require('./middleware/featureGate');
const fetch = require('node-fetch'); // AI Marketing Center reverse proxy 用（沿用既有依賴，不新增套件）

const app  = express();
const PORT = process.env.PORT || 5000;

// fix18-10-hotfix30-B5-R5.1-B：Express trust proxy 設定（四、修正 Proxy 與
// 來源 IP 信任模型）。R5.1-A changelog 指出這裡從未設定過，導致 utils/
// geoSanitizer.js 只能靠「header 存在就相信」的不安全方式取得來源 IP。
// 這裡改用 TRUST_PROXY env 控制（見 utils/geoSanitizer.js
// computeTrustProxySetting() 的完整規則與預設值 false），刻意不硬寫
// `app.set('trust proxy', true)`，避免任何客戶端偽造的 X-Forwarded-For 被
// 全盤信任。部署 Zeabur 時再依實際反向代理層數調整 TRUST_PROXY。
const { computeTrustProxySetting } = require('./utils/geoSanitizer');
app.set('trust proxy', computeTrustProxySetting(process.env.TRUST_PROXY));

const server = http.createServer(app);

const wss = new WebSocketServer({ server, path: '/orders' });
app.set('wss', wss);

// ── WebSocket 連線驗證（fix6：store_id 綁定）────────────────
// 支援：
//   ws://host/orders?token=<JWT>        （建議，前端帶 token）
//   ws://host/orders?store_id=store_001 （Android / LINE 相容）
//
// 驗證流程：
//   1. 解析 token 或 store_id
//   2. 查 stores 表確認存在且 active=1
//   3. ws.storeId = store_id（後續 broadcast 用於過濾）
//   4. 無效 → ws.close(4001, '...')，拒絕連線

wss.on('error', (e) => console.error('[WSS] 錯誤:', e.message));

wss.on('connection', (ws, req) => {
  const ip = req.socket.remoteAddress;

  // 解析 URL query string
  const rawUrl = req.url || '';
  const qIdx   = rawUrl.indexOf('?');
  const qs     = qIdx >= 0 ? new URLSearchParams(rawUrl.slice(qIdx + 1)) : new URLSearchParams();
  const token   = qs.get('token')    || '';
  const qStoreId = qs.get('store_id') || '';

  let resolvedStoreId = null;

  // 1. JWT token（最高優先）
  if (token) {
    try {
      const jwtLib  = require('jsonwebtoken');
      const { JWT_SECRET } = require('./middleware/storeGuard');
      const payload = jwtLib.verify(token, JWT_SECRET);
      if (payload.store_id && payload.role !== 'super_admin') {
        resolvedStoreId = payload.store_id;
      }
    } catch(e) {
      console.warn('[WSS] token 無效:', e.message);
    }
  }

  // 2. query store_id（Android / LINE 相容）
  if (!resolvedStoreId && qStoreId) {
    resolvedStoreId = qStoreId;
  }

  // 3. 預設 store_001（向後相容）
  if (!resolvedStoreId) {
    resolvedStoreId = 'store_001';
  }

  // 4. 驗證 stores 表（存在 + active=1）
  try {
    const { getDb } = require('./utils/db');
    const db    = getDb();
    const store = db.get('SELECT store_id, active FROM stores WHERE store_id=?', [resolvedStoreId]);
    if (!store || Number(store.active) !== 1) {
      console.warn(`[WSS] 拒絕連線 store="${resolvedStoreId}" (不存在或停用) ip=${ip}`);
      ws.close(4001, `店家 ${resolvedStoreId} 不存在或已停用`);
      return;
    }
  } catch(e) {
    // DB 尚未初始化時放行（極早期連線）
    console.warn('[WSS] store 驗證失敗，放行（DB 未就緒）:', e.message);
  }

  // 5. 綁定 store_id 到 ws 物件
  ws.storeId = resolvedStoreId;
  console.log(`[WSS] 新連線 store=${resolvedStoreId} ip=${ip}`);

  ws.send(JSON.stringify({ type: 'connected', store_id: resolvedStoreId, time: new Date().toISOString() }));
  ws.on('close', () => console.log(`[WSS] 斷線 store=${resolvedStoreId} ip=${ip}`));
  ws.on('error', (e) => console.error(`[WSS] 錯誤 store=${resolvedStoreId}:`, e.message));
});

setInterval(() => {
  wss.clients.forEach(ws => { if (ws.readyState === 1) ws.ping(); });
}, 30000);

app.use(cors());

// fix18-10-hotfix29-C2：「資料備份／搬家」匯入 JSON 可能達 10~25MB 以上，
// 遠超過全站其他 API 慣用的 5MB body 上限。這兩條路徑改由
// routes/migration.js 自己掛專用的 express.json({limit}) parser（可透過
// MIGRATION_UPLOAD_LIMIT_MB 環境變數調整，詳見 utils/migrationUploadLimit.js），
// 這裡的全域 parser 需要「跳過」這兩條路徑，讓 body 留給後面的專用 parser
// 處理 —— 否則 body 會被這裡先讀掉／先擋在 5MB，路由端的 parser 完全沒機會。
// 除了這兩條路徑以外，全站其餘 API 的 5MB 限制完全不變。
const { isMigrationImportPath } = require('./utils/migrationUploadLimit');

// fix18-10-hotfix26-F8（需求文件十二）：LINE Messaging API webhook 簽章驗證需要
// 「未經解析的原始 body bytes」，body-parser 內建 verify callback 可在照常解析
// 之餘，把原始 Buffer 另存到 req.rawBody，不影響其餘既有路由的行為與相容性。
const defaultJsonParser = bodyParser.json({
  limit: '5mb',
  verify: (req, res, buf) => { req.rawBody = buf; },
});
app.use((req, res, next) => {
  if (req.method === 'POST' && isMigrationImportPath(req)) {
    return next(); // 交給 routes/migration.js 內的搬家專用 parser 處理
  }
  return defaultJsonParser(req, res, next);
});
app.use(bodyParser.urlencoded({ extended: true }));
// fix18-10-hotfix22A：LINE 內建瀏覽器（尤其 iOS）對 .html 進入頁常有過度快取問題，
// 導致客戶端點開 line-order.html / line-shipping.html 時吃到舊版畫面。
// 僅對 .html 文件關閉快取，其餘靜態資源（js/css/圖片）不受影響、行為不變。
//
// H1.4.10 REQUIRED GATE｜LINE MEMBER ASSET CACHE-BUST FIX（真機回報：部署
// REQUIRED GATE 後既有會員自動辨識失效、非好友通知不出現）：
// query version（?v=h1-4-10-required-gate-1／?v=h1-4-10-phone-1）已經處理
// 大部分情況，但 query string 快取失效在部分中間層 CDN／代理設定下不保證
// 生效，這裡再加一層 defense-in-depth——只針對這兩支「新版 HTML 呼叫了新
// API、若拿到舊版就會被 try/catch 靜默吞掉」的關鍵 runtime 檔案關閉快取，
// 不對全部 js/css/圖片全面 no-cache（避免不必要的效能退化）。
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    } else if (filePath.endsWith(path.join('js', 'line-member-gate.js')) || filePath.endsWith(path.join('js', 'phone-utils.js'))) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    }
  },
}));

// H1.4.12 Phase 3（規格三.2）：快閃取餐獨立網址——不複製第二份完整的
// line-order.html，一律回傳既有檔案，由前端依 pathname／query parameters
// （store_id/campaign/session）切換為快閃入口情境。快取策略沿用上面
// express.static 對 .html 的 no-store/no-cache 設定精神（快閃場次狀態會
// 隨時間變化，不應該被瀏覽器快取舊畫面）。
// H1.4.12 Phase 3A.2（規格三.2 修正）：Phase 3B（public/line-order.html 的
// entry_context／快閃 UI 整合）尚未開始，這裡絕不能繼續把 /popup-order
// 導向「完全沒有 popup 模式」的一般外帶／外送點餐頁——那樣會讓顧客真的
// 點開一個看起來正常、卻完全沒有場次概念的一般外帶頁面，誤導成一般外帶
// 訂單（而且一般外帶結帳完全不會走 popup 的 allocation／snapshot 邏輯）。
// 在 Phase 3B 真正把 popup 模式整合進 line-order.html 之前，回傳明確的
// 503 placeholder，讓前端／QA 清楚知道這個網址目前尚未可用，不會誤觸一般
// 外帶流程。
// H1.4.12 Phase 3B（Popup Recovery Identity Landing 輪）：popup 前端
// entry_context／checkout／recovery identity bridge 已經完成並通過測試，
// 這裡改為直接回傳既有 line-order.html（不複製第二份檔案），由前端
// resolvePopupEntryContext() 依 pathname/query 決定是「一般匿名 popup
// entry」還是「recovery entry」（session+recovery_token+recovery_handoff
// 三者必須同時存在，缺一律 fail closed，見該函式）。完整購物車
// restore/reconcile 仍在後續回合完成，本檔案本身尚未宣稱 Phase 3B 完成。
app.get('/popup-order', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'line-order.html'));
});

app.post('/webhook/n8n', (req, res) => {
  console.log('[n8n Webhook]', JSON.stringify(req.body, null, 2));
  res.json({ success: true, message: 'received', data: req.body });
});

// fix18-10-hotfix26-F8（需求文件八～十五）：LINE Messaging API follow/unfollow
// webhook，每店家獨立路徑 /webhook/line/:storeId，signature 於 routes/line-webhook.js 內驗證。
app.use('/webhook/line', require('./routes/line-webhook'));

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString(), version: '18.0.0-saas-r1' });
});

// ── Stats（store-isolated）─────────────────────────────────
app.get('/api/stats/today', requireStore, (req, res) => {
  try {
    const db = getDb();
    const storeId = req.storeId || 'store_001';
    const { date, date_from, date_to } = req.query;
    const twNow = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Taipei' }));
    const today = `${twNow.getFullYear()}-${String(twNow.getMonth()+1).padStart(2,'0')}-${String(twNow.getDate()).padStart(2,'0')}`;
    let whereClause, whereParams;
    if (date_from && date_to) {
      whereClause = "store_id=? AND DATE(created_at)>=? AND DATE(created_at)<=?";
      whereParams = [storeId, date_from, date_to];
    } else {
      whereClause = "store_id=? AND DATE(created_at)=?";
      whereParams = [storeId, date || today];
    }
    const notVoid = `AND status != 'void'`;
    const stats = db.get(
      `SELECT COUNT(*) as order_count, COALESCE(SUM(total),0) as total_revenue, COALESCE(AVG(total),0) as avg_order FROM orders WHERE ${whereClause} ${notVoid}`,
      whereParams
    );
    const byPayment = db.all(
      `SELECT payment_method, COUNT(*) as count, SUM(total) as revenue FROM orders WHERE ${whereClause} ${notVoid} GROUP BY payment_method`,
      whereParams
    );
    const allOrders = db.all(`SELECT items FROM orders WHERE ${whereClause} ${notVoid}`, whereParams);
    const productMap = {};
    allOrders.forEach(o => {
      JSON.parse(o.items||'[]').forEach(item => {
        if (!productMap[item.name]) productMap[item.name] = { name:item.name, qty:0, revenue:0 };
        productMap[item.name].qty += item.qty;
        productMap[item.name].revenue += item.subtotal;
      });
    });
    const top = Object.values(productMap).sort((a,b) => b.qty-a.qty).slice(0,5);
    const allStatuses = getAllInventoryStatuses(db, storeId);
    const lowStock = allStatuses
      .filter(s => s.available_units !== null && s.is_low_stock)
      .map(s => ({
        id: s.product_id, name: s.product_name,
        available_units: s.available_units, available_grams: s.available_grams,
        current_stock_grams: s.available_grams, low_stock_alert: s.low_stock_alert,
        is_formula_controlled: s.is_formula_controlled,
      }));
    res.json({ success: true, data: { ...stats, by_payment: byPayment, top_products: top, low_stock_alerts: lowStock } });
  } catch(e) { res.status(500).json({ success: false, message: e.message }); }
});

// ── 今日臨時休息自動清除 ─────────────────────────────────
function autoResetTodayClosed() {
  try {
    const db = getDb();
    const twNow = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Taipei' }));
    const todayStr = `${twNow.getFullYear()}-${String(twNow.getMonth()+1).padStart(2,'0')}-${String(twNow.getDate()).padStart(2,'0')}`;
    // 對所有 store 做自動重置
    const stores = db.all('SELECT store_id FROM stores WHERE active=1');
    stores.forEach(({ store_id }) => {
      const lastDate = db.get("SELECT value FROM settings WHERE store_id=? AND key='line_today_closed_date'", [store_id]);
      if (lastDate && lastDate.value && lastDate.value !== todayStr) {
        db.run("UPDATE settings SET value='0' WHERE store_id=? AND key='line_today_closed'", [store_id]);
        db.run(`UPDATE settings SET value='${todayStr}' WHERE store_id=? AND key='line_today_closed_date'`, [store_id]);
      }
    });
  } catch(e) { console.error('[AUTO] 重置失敗:', e.message); }
}

// ── hotfix13-BUG2：今日完售商品每日自動恢復販售（每天 00:05 台灣時間）──
// 商品被設為「今日完售」（sale_status='sold_out_today'）且 auto_restore_next_day=1 時，
// 隔天應自動恢復為 available，不需要店家手動操作。
// 舊版本只有手動觸發的 POST /api/products/reset-sold-out-today，從未被排程呼叫過，
// 導致「今日完售」商品永遠不會自動恢復——這裡補上自動排程。
function autoResetSoldOutToday() {
  try {
    const db = getDb();
    // 只在「日期真的變了」才重置，避免伺服器中途重啟時把當天才剛設定的完售商品誤重置
    const twNow = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Taipei' }));
    const todayStr = `${twNow.getFullYear()}-${String(twNow.getMonth()+1).padStart(2,'0')}-${String(twNow.getDate()).padStart(2,'0')}`;
    const stores = db.all('SELECT store_id FROM stores WHERE active=1');
    let total = 0;
    stores.forEach(({ store_id }) => {
      const lastRow = db.get("SELECT value FROM settings WHERE store_id=? AND key='sold_out_today_reset_date'", [store_id]);
      const lastDate = lastRow ? lastRow.value : '';
      if (lastDate === todayStr) return; // 今天已經重置過，跳過
      const r = db.run(
        `UPDATE products SET sale_status='available', sold_out_until='', updated_at=datetime('now','localtime')
         WHERE store_id=? AND sale_status='sold_out_today' AND auto_restore_next_day=1`,
        [store_id]
      );
      total += (r && r.changes) || 0;
      if (lastRow) {
        db.run("UPDATE settings SET value=? WHERE store_id=? AND key='sold_out_today_reset_date'", [todayStr, store_id]);
      } else {
        db.run("INSERT INTO settings (store_id,key,value) VALUES (?,?,?)", [store_id, 'sold_out_today_reset_date', todayStr]);
      }
    });
    if (total > 0) console.log('[AUTO] 今日完售商品已自動恢復販售，共', total, '項（', stores.length, '家店）');
  } catch(e) { console.error('[AUTO] 今日完售自動恢復失敗:', e.message); }
}

// ── LINE 今日可售份數每日重置（每天 00:05 台灣時間）──────
function autoResetLineQuota() {
  try {
    const db = getDb();
    const stores = db.all('SELECT store_id FROM stores WHERE active=1');
    stores.forEach(({ store_id }) => {
      db.run(
        `UPDATE products SET line_quota_sold=0, updated_at=datetime('now','localtime')
         WHERE store_id=? AND line_quota_enabled=1`,
        [store_id]
      );
    });
    console.log('[AUTO] LINE 今日可售份數已重置，共', stores.length, '家店');
  } catch(e) { console.error('[AUTO] LINE quota 重置失敗:', e.message); }
}

// 每小時執行（臨時店休重置 + hotfix13-BUG2 今日完售恢復的保險機制，避免剛好錯過午夜排程）
setInterval(() => {
  autoResetTodayClosed();
  autoResetSoldOutToday();
}, 60 * 60 * 1000);

// 每天 00:05 台灣時間重置 LINE 份數
function scheduleDailyQuotaReset() {
  const twNow = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Taipei' }));
  const nextMidnight = new Date(twNow);
  nextMidnight.setDate(nextMidnight.getDate() + 1);
  nextMidnight.setHours(0, 5, 0, 0); // 00:05
  const msUntil = nextMidnight - twNow;
  setTimeout(() => {
    autoResetLineQuota();
    autoResetSoldOutToday(); // hotfix13-BUG2
    setInterval(() => {
      autoResetLineQuota();
      autoResetSoldOutToday(); // hotfix13-BUG2
    }, 24 * 60 * 60 * 1000);
  }, msUntil);
  console.log(`[AUTO] LINE 份數重置排程已設定，下次重置：${nextMidnight.toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' })}`);
}

initDb().then((db) => {
  // fix18-10-hotfix30-B 第十二點：server 啟動時就安全補上 line_takeout_enabled /
  // line_delivery_enabled 欄位，不依賴管理員手動執行 migration script 或先編輯過一次商品，
  // 避免正式環境只跑過 script 才會有欄位、其他環境仍缺欄位的落差。可重複呼叫，不影響既有資料。
  try {
    const { ensureProductModeColumns, ensureProductSaleWindowColumns } = require('./routes/products');
    if (typeof ensureProductModeColumns === 'function') ensureProductModeColumns(db);
    // fix18-10-hotfix30-C1：外帶/外送商品販售時段欄位同樣在開機時安全補上，
    // 不依賴管理員手動執行 migration script 或先編輯過一次商品；可重複呼叫，不影響既有資料。
    if (typeof ensureProductSaleWindowColumns === 'function') ensureProductSaleWindowColumns(db);
  } catch (e) {
    console.error('[boot] ensureProductModeColumns 補欄位失敗（不影響其他功能啟動）：', e.message);
  }
  autoResetTodayClosed();
  autoResetSoldOutToday(); // hotfix13-BUG2：啟動時先跑一次，避免伺服器重啟後錯過午夜排程
  scheduleDailyQuotaReset();

  // ── Super Admin 總控台（獨立，不需 storeGuard）────────
  app.use('/api/super-admin', require('./routes/superAdmin'));
  // fix18-10-hotfix30-B5-R5.4-G1.6-A2-T1：暫時性 Zeabur Client IP Trust 診斷
  // 端點，Super Admin 限定，不啟用/不影響任何 Geo Provider 功能（見
  // routes/admin-geo-diagnostic.js 頂部說明）。
  app.use('/api/admin/geo', require('./routes/admin-geo-diagnostic'));

  // ── hotfix11/12 診斷 API：GET /api/debug/schema ──────────
  // 部署後呼叫此 API 可確認線上 SQLite schema 是否正確（無需登入）
  app.get('/api/debug/schema', (req, res) => {
    try {
      const db = getDb();
      const raw = db._db;

      function tableInfo(tbl) {
        const tableSql = (raw.exec(`SELECT sql FROM sqlite_master WHERE type='table' AND name='${tbl}'`)?.[0]?.values?.[0]?.[0]) || null;
        const idxListRaw = (raw.exec(`PRAGMA index_list('${tbl}')`)?.[0]?.values) || [];
        const indexes = [];
        for (const r of idxListRaw) {
          const idxName = r[1];
          const isUnique = r[2] === 1;
          const cols = (raw.exec(`SELECT name FROM pragma_index_info('${idxName}')`)?.[0]?.values || []).map(v => v[0]);
          indexes.push({ name: idxName, unique: isUnique, columns: cols });
        }
        const hasNameOnly    = indexes.some(i => i.unique && i.columns.length === 1 && i.columns[0] === 'name');
        const hasStoreIdName = indexes.some(i => i.unique && i.columns.includes('store_id') && i.columns.includes('name'));
        const status         = hasNameOnly
          ? 'UNIQUE(name) 仍存在，跨店新增會失敗'
          : (hasStoreIdName ? 'UNIQUE(store_id,name) OK' : '無 unique index，請確認');
        return { table_sql: tableSql, indexes, diagnosis: { has_unique_name_only: hasNameOnly, has_unique_store_id_name: hasStoreIdName, status } };
      }

      res.json({
        success: true,
        version: require('./package.json').version,
        ingredients: tableInfo('ingredients'),
        delivery_platforms: tableInfo('delivery_platforms')
      });
    } catch(e) {
      res.status(500).json({ success: false, message: e.message });
    }
  });

    // ── 店家登入（公開，不需 storeGuard）─────────────────
  // POST /api/store-login        → 登入，取得 JWT
  // POST /api/store-login/set-password → Super Admin 設密碼（另需保護）

  app.use('/api/store-login', require('./routes/storeLogin'));

  // ── v18+ 授權系統（保持原有相容）────────────────────────
  const { router: licenseRouter } = require('./routes/license');
  // fix14: /api/admin/status removed (was using ADMIN_MODE env var)
  // License admin operations now protected by requireSuperAdmin in routes/license.js
  app.use('/api/license', licenseRouter);

  // ── 所有 POS API 套用 storeGuard ─────────────────────
  // requireStore 從 Bearer JWT / x-store-id header / query.store_id 解析 store_id
  // 向後相容：若無任何 store_id，預設 store_001
  // ── GET /api/store-me — 目前登入店家資訊 + features ─────────────
  app.get('/api/store-me', requireStore, (req, res) => {
    try {
      const db = require('./utils/db').getDb();
      const { getStoreFeatures } = require('./middleware/featureGate');
      const storeId = req.storeId || 'store_001';
      // fix16c: JOIN licenses 取得 plan — licenses.plan 為唯一方案來源
      const row = db.get(
        `SELECT s.store_id, s.store_name, s.active,
                COALESCE(l.plan, 'basic') AS plan
         FROM stores s
         LEFT JOIN licenses l ON l.store_id = s.store_id
         WHERE s.store_id = ?`,
        [storeId]
      );
      if (!row) return res.status(404).json({ success: false, message: '店家不存在' });
      const features = getStoreFeatures(storeId);
      res.json({
        success: true,
        data: {
          store_id:   row.store_id,
          store_name: row.store_name,
          plan:       row.plan,   // 來自 licenses.plan，stores.plan 不再使用
          active:     !!row.active,
          features,
        }
      });
    } catch(e) { res.status(500).json({ success: false, message: e.message }); }
  });

  app.use('/api/products',         requireStore, require('./routes/products'));
  app.use('/api/orders',           requireStore, require('./routes/orders'));
  app.use('/api/customers',        requireStore, require('./routes/customers'));
  app.use('/api/settings',         requireStore, require('./routes/settings'));
  // Business Calendar V2：營業行事曆（特殊營業日 / 休假日期），屬 LINE 營業功能
  app.use('/api/settings/business-calendar', requireStore, requireFeature('line_order'), require('./routes/business-calendar'));
  app.use('/api/categories',       requireStore, require('./routes/categories'));
  app.use('/api/platforms',        requireStore, requireFeature('delivery'), require('./routes/platforms'));
  app.use('/api/payment-methods',  requireStore, requireFeature('payment_methods'), require('./routes/payment-methods'));
  app.use('/api/payment-gateways', requireStore, requireFeature('payment_api'), require('./routes/payment-gateways'));
  // LINE Pay v3 — 不需要 payment_api feature gate，/confirm 由 LINE 直接呼叫
  app.use('/api/linepay', requireStore, require('./routes/linepay'));
  // R54.4／MBV2-HF1-C5.2：付款待核對（員工 JWT＋付款 API 功能權限；店別只信任 JWT）
  app.use('/api/linepay-admin', require('./middleware/storeGuard').requireStaffJwt, requireFeature('payment_api'), require('./routes/linepay').adminRouter);
  // fix18-06: Google Maps proxy & delivery fee calculation
  app.use('/api/maps',     requireStore, require('./routes/maps'));
  app.use('/api/delivery', requireStore, require('./routes/delivery'));
  // fix18-06: 前端取得 Browser Key（只回傳 BROWSER KEY，絕不回傳 SERVER KEY）
  app.get('/api/config/maps-browser-key', requireStore, (req, res) => {
    const browserKey = process.env.GOOGLE_MAPS_BROWSER_KEY || '';
    if (!browserKey) return res.status(503).json({ success: false, message: 'Google Maps Browser Key 未設定' });
    return res.json({ success: true, key: browserKey });
  });
  // fix18-05: 優惠券管理（Web 後台 CRUD + LINE validate）
  app.use('/api/coupons', requireStore, requireFeature('coupon'), require('./routes/coupons'));
  app.use('/api/discount-campaigns', requireStore, require('./routes/discount-campaigns'));
  app.use('/api/discount-categories', requireStore, require('./routes/discount-categories')); // fix18-09E
  app.use('/api/product-analysis-groups', requireStore, require('./routes/product-analysis-groups')); // fix18-09F
  // LINE Pay 相容路由別名（後台 webhook_url 預設為 /webhook/linepay）
  app.post('/webhook/linepay', (req, res, next) => {
    console.log('[linepay/webhook alias]', JSON.stringify(req.body).slice(0, 200));
    res.json({ returnCode: '0000', returnMessage: 'OK' });
  });
  app.get('/callback/linepay', (req, res) => {
    // LINE Pay confirm callback 別名
    // C5.1：完整轉送查詢參數（含付款嘗試 attempt），callback 才能唯一定位訂單
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(req.query || {})) if (typeof v === 'string') q.set(k, v);
    if (!q.get('store_id')) q.set('store_id', 'store_001');
    res.redirect(`/api/linepay/confirm?${q.toString()}`);
  });
  app.use('/api/print',            requireStore, require('./routes/print'));
  app.use('/api/print-jobs',       requireStore, require('./routes/printJobs'));
  app.use('/api/sync',             requireStore, require('./routes/sync'));
  app.use('/api/kitchen',          requireStore, require('./routes/kitchen'));
  app.use('/api/ingredients',      requireStore, requireFeature('inventory'), require('./routes/ingredients'));

  // H1.4.12 Phase 3A.1：快閃取餐公開端點獨立掛載，不套用 requireStore——
  // session/campaign 的 public_code 全域唯一，store_id 由 code 本身反查，
  // 不信任 query/body/header 的 store_id（見 routes/popup-public.js 開頭
  // 說明）。掛在 /api/line-orders 前綴、且比下面一般 requireStore 版路由早
  // 註冊，Express 會先讓這個 router 處理它認得的路徑，其餘一般 LINE 點餐
  // API 落到下面 requireStore 版本，兩者互不影響。
  app.use('/api/line-orders', require('./routes/popup-public'));
  const lineOrderRouter = require('./routes/line-orders');
  app.use('/api/line-shop',    requireStore, requireFeature('line_order'), (req, res, next) => { req.url = '/shop'; lineOrderRouter(req, res, next); });
  app.use('/api/line-menu',    requireStore, requireFeature('line_order'), (req, res, next) => { req.url = '/menu'; lineOrderRouter(req, res, next); });
  // v1 新增：時段查詢 & 加入購物車驗證
  app.use('/api/line-timeslots',    requireStore, requireFeature('line_order'), (req, res, next) => { req.url = '/timeslots'; lineOrderRouter(req, res, next); });
  app.use('/api/line-validate-cart', requireStore, requireFeature('line_order'), (req, res, next) => { req.url = '/validate-cart'; lineOrderRouter(req, res, next); });
  app.use('/api/line-orders',  requireStore, requireFeature('line_order'), lineOrderRouter);
  app.use('/api/online-orders', requireStore, requireFeature('line_order'), require('./routes/online-orders'));

  // H1.4.12 Phase 2：🚐 快閃取餐排程中心 — 管理端 API。requireStaffJwt +
  // requireFeature('line_order') 已內建在 routes/popup-pickup.js 的
  // router.use() 裡（store_id 只信任已驗證 JWT），這裡不再額外掛 requireStore，
  // 避免 query/x-store-id 有機會被誤用為店家依據。
  app.use('/api/popup-pickup', require('./routes/popup-pickup'));

  // fix18-10-hotfix26-F8-B（需求文件五／十二）：Messenger →「到 LINE 完成結帳」
  // Cart Handoff Token create/restore API。
  app.use('/api/line-checkout-handoff', requireStore, requireFeature('line_order'), require('./routes/line-checkout-handoff'));

  // fix18-10-hotfix27：LINE Integration Center（設定中心 → 第三方整合），
  // requireStaffJwt 已內建店家隔離（req.storeId 來自已驗證的 JWT），不額外掛 requireStore。
  app.use('/api/line-integration', require('./routes/line-integration'));

  // fix18-10-hotfix19：通用圖片上傳 API（商品圖片、公告圖片等共用，避免新增重複 API）
  app.use('/api/uploads', requireStore, require('./routes/uploads'));

  // fix18-10-hotfix18：LINE 冷藏宅配中心 V1（獨立入口與獨立流程，不動外帶/外送）
  app.use('/api/line-shipping', requireStore, requireFeature('line_order'), require('./routes/line-shipping'));

  // fix18-10-hotfix23-E：LINE 會員入口 × LIFF 登入 × 好友狀態綁定 × LINE CRM
  // 沿用既有 LINE 相關路由的授權慣例（requireStore + line_order 授權）。
  app.use('/api/line-member', requireStore, requireFeature('line_order'), require('./routes/line-member'));

  // R54.4／MBV2-HF1-C3：商品想買登記。顧客端沿用 LINE 點餐授權慣例（requireStore + line_order），
  // 身分只信任 member_session；後台只信任店家 JWT（requireStaffJwt，不接受 query/header store_id）。
  {
    const _pd = require('./routes/product-demand');
    const { requireStaffJwt } = require('./middleware/storeGuard');
    app.use('/api/product-demand-admin', requireStaffJwt, requireFeature('line_order'), _pd.adminRouter);
    app.use('/api/product-demand', requireStore, requireFeature('line_order'), _pd.publicRouter);
  }

  // H1.4.12 Phase 3B（Popup Recovery Identity Bridge — Corrective
  // Completion）：identity landing 專用的 resolve-target 端點，故意獨立、
  // 不掛 requireStore（store 要從 token 反查，驗證前根本沒有已知 store）。
  // 必須掛在下面那個 requireStore 版本的 /api/cart-recovery 之前，Express
  // 才會用這個更精確、無 requireStore 的路徑處理 /resolve-target，不會落到
  // 下面那個需要 store_id 的一般 middleware chain。
  app.use('/api/cart-recovery/resolve-target', require('./routes/cart-recovery-resolve-target'));

  // H1.4.12 Phase 3B（Popup Recovery LIFF Member Bootstrap）：bootstrap-member
  // 與 liff-config 同樣獨立、不掛 requireStore（store 要從 recovery_token
  // 反查），必須掛在下面 requireStore 版本的 /api/cart-recovery 之前。
  app.use('/api/cart-recovery', require('./routes/cart-recovery-bootstrap'));

  // H1.4.12 Phase 3B（Popup Recovery Cart Restore／Reconcile）：兩階段
  // prepare/commit，同樣獨立、不掛 requireStore。
  app.use('/api/cart-recovery', require('./routes/cart-recovery-popup-restore'));

  // H1.4.10 Phase 4B：Cart Recovery Consent（同意透過 LINE 提醒）。沿用既有
  // LINE 相關路由的授權慣例（requireStore + line_order 授權），與
  // /api/line-member 同一層級，但職責完全分開（consent 不是身分驗證本身）。
  app.use('/api/cart-recovery', requireStore, requireFeature('line_order'), require('./routes/cart-recovery'));

  // H1.4.10 Phase 4C：n8n orchestration。/process-due 是 server-to-server
  // 呼叫（HMAC 驗證於路由內部），不走 requireStore；/secret/rotate 是
  // Admin 動作，路由檔案內部自行套用 requireStore（見
  // routes/cart-recovery-orchestration.js 對兩支端點的不同中介層）。
  app.use('/api/cart-recovery/orchestration', require('./routes/cart-recovery-orchestration')(requireStore));

  // H1.4.10 Phase 4D（此輪僅做最小可靠切面，見 Reality Audit）：Recovery
  // Analytics Dashboard，只讀 API，requireStaffJwt（沿用既有
  // /api/line-analytics 慣例，不是瀏覽器 member_session）。
  app.use('/api/cart-recovery-dashboard', requireStore, requireFeature('line_order'), require('./routes/cart-recovery-dashboard'));

  // fix18-10-hotfix26-E：LINE Verify Health Dashboard × LINE Analytics Center。
  // 純唯讀報表 API，只讀取 routes/line-member.js 早就寫好的 analytics_events／
  // line_members／line_member_history，不是第二套 Verify／Login API，路由內
  // 每個 endpoint 都掛 requireStaffJwt（管理者專用）。
  app.use('/api/line-analytics', requireStore, requireFeature('line_order'), require('./routes/line-analytics'));

  // fix18-10-hotfix21：物流 API 架構預留 V1（不串接正式物流商，僅設定架構）
  app.use('/api/shipping', requireStore, requireFeature('line_order'), require('./routes/shipping'));

  // ── 老闆儀表板 Dashboard API（reports feature gate）─────
  app.use('/api/dashboard', requireStore, requireFeature('reports'), require('./routes/dashboard'));

  // fix18-10-hotfix23-A：Analytics Foundation（前台轉換事件收集，獨立路由，不掛 feature gate，
  // 與既有 dashboard/reports 系統各自獨立，僅需 store 存在即可寫入事件）
  // R54.4／MBV2-HF1-C5：補貨通知成效（營運分析中心）。沿用員工 JWT（店別只信任 JWT）＋ reports 報表權限；
  // 掛在一般 /api/analytics 之前，摘要與明細都不能以 query store_id 取得。
  {
    const { requireStaffJwt } = require('./middleware/storeGuard');
    app.use('/api/analytics/restock-notify', requireStaffJwt, requireFeature('reports'), require('./routes/product-demand').reportRouter);
    // R54.4／MBV2-HF1-C5.1：歷史重號訂單診斷（唯讀；員工 JWT，店別只信任 JWT）
    app.get('/api/order-identity/diagnostics', requireStaffJwt, (req, res) => {
      try { res.set('Cache-Control', 'no-store'); res.json({ success: true, data: require('./utils/orderIdentity').diagnostics(require('./utils/db').getDb(), req.storeId, req.query || {}) }); }
      catch (e) { console.error('[order-identity] diagnostics:', e && e.message); res.status(500).json({ success: false, message: '系統忙碌，請稍後再試' }); }
    });
  }
  app.use('/api/analytics', requireStore, require('./routes/analytics'));
  // fix18-10-hotfix30-B5-R5.1-B：Geo Analytics API —— 沿用同一組
  // requireStore（store_id 解析/驗證），reports 授權在 routes/analytics-geo.js
  // 內每條 route 各自套用 requireFeature('reports')，與既有
  // /api/analytics/cart-abandonment 等端點同一套保護，不另創新的權限系統。
  app.use('/api/analytics/geo', requireStore, require('./routes/analytics-geo'));
  // fix18-10-hotfix30-B5-R5.4-G1：Geo Intelligence V2 — Live Geo Map + Heatmap
  // Foundation。獨立掛載點（不是 /api/analytics/geo 底下的新路由），因為這支
  // router 內部混合了「後台讀取（requireFeature('reports')）」與「顧客頁面
  // 公開回報座標（POST /coordinate，無 feature gate）」兩種存取層級，刻意跟
  // 純後台用的 /api/analytics/geo 分開，避免未來稽核時混淆保護等級。
  app.use('/api/geo-live', requireStore, require('./routes/geo-live'));

  // fix18-10-hotfix30-B5-R5.4-G1.6-GA4-H1: GA4 城市歷史統計/即時快照/行政區
  // 轉換地圖——後台限定，沿用同一組 requireFeature('reports') 保護。
  app.use('/api/analytics/ga4-geo', requireStore, requireFeature('reports'), require('./routes/ga4-geo'));

  // fix18-10-hotfix31-R1：CRM Action Center（分群/動作管理），沿用 Operation Analytics
  // 同一組 reports 授權（分群/動作都是「深度分析」的延伸操作，不是獨立的付費功能）。
  app.use('/api/crm', requireStore, requireFeature('reports'), require('./routes/crm'));

  app.get('/api/printers/list', async (req, res) => {
    try {
      const ps   = require('./services/printService');
      const list = await ps.getWindowsPrinters();
      res.json({ success: true, data: list });
    } catch(e) {
      res.json({ success: false, data: [], message: e.message });
    }
  });

  const { router: invRouter } = require('./routes/inventory');
  app.use('/api/inventory', requireStore, requireFeature('inventory'), invRouter);

  // importExport — inventory endpoints wrapped with featureGate inside the router
  // (full route handled inside importExport.js with inline checks)
  // R54.4-MBV2：資料備份／搬家 V2（分類備份、選擇性還原、日期篩選、串流上傳）。
  // 只接受店家 JWT（requireStaffJwt），不接受 x-store-id／query store_id。
  app.use('/api/migration/v2', require('./routes/migration-v2'));
  app.use('/api', requireStore, require('./routes/importExport'));
  app.use('/api', requireStore, require('./routes/migration')); // fix18-10

  // ── AI Marketing Center（新增，獨立服務，反向代理）──────────
  // AIMC 是完全獨立的 Node.js 服務 + 獨立 PostgreSQL，這裡只做：
  //   1. 沿用既有 requireStore 解析/驗證 store_id
  //   2. 沿用既有 requireFeature('ai_marketing') 做功能開關（預設 false，不影響現有店家）
  //   3. 轉送請求給 AIMC_SERVICE_URL，帶上 x-store-id + 內部信任密鑰
  //   4.（Phase 3 新增）帶上 x-store-context：從 POS 自己的 stores/settings 表
  //      組出品牌資料（店名/電話/地址/社群連結/語氣/CTA），base64 編碼後放進 header，
  //      讓 AIMC 服務能把「brand.name」換成真正的品牌名稱，而不是 store_id 裸字串。
  //      這一步失敗（例如 DB 讀取異常）不可讓整個 proxy 掛掉，退回不帶這個 header 即可，
  //      AIMC 端本來就有 fallback。
  // AIMC 服務離線時只影響 /api/ai-marketing/* ，不影響任何既有 POS API。
  const AIMC_SERVICE_URL = process.env.AIMC_SERVICE_URL || 'http://localhost:4100';
  const INTERNAL_PROXY_SECRET = process.env.INTERNAL_PROXY_SECRET || 'change-me-to-a-random-secret';

  function buildStoreContextHeader(storeId) {
    try {
      const { getDb } = require('./utils/db');
      const db = getDb();
      const store = db.get('SELECT store_name, phone FROM stores WHERE store_id=?', [storeId]);
      const rows = db.all(
        `SELECT key, value FROM settings WHERE store_id=? AND key IN (
           'shop_name','shop_address','shop_hours','shop_announcement',
           'shop_slogan','shop_line_url','shop_facebook_url','shop_instagram_url',
           'brand_tone','brand_cta_template'
         )`,
        [storeId]
      );
      const s = {};
      rows.forEach(r => { s[r.key] = r.value; });

      const ctx = {
        store_name: s.shop_name || store?.store_name || null,
        phone: store?.phone || null,
        address: s.shop_address || null,
        business_hours: s.shop_hours || null,
        description: s.shop_announcement || null,
        slogan: s.shop_slogan || null,
        line_url: s.shop_line_url || null,
        facebook_url: s.shop_facebook_url || null,
        instagram_url: s.shop_instagram_url || null,
        brand_tone: s.brand_tone || null,
        cta_template: s.brand_cta_template || null,
      };
      return Buffer.from(JSON.stringify(ctx), 'utf8').toString('base64');
    } catch (e) {
      console.warn('[aimcProxy] buildStoreContextHeader 失敗，略過（不影響請求）:', e.message);
      return null;
    }
  }

  async function aimcProxy(req, res) {
    try {
      const targetPath = req.originalUrl.replace(/^\/api\/ai-marketing/, '') || '/';
      const targetUrl  = AIMC_SERVICE_URL + targetPath;
      const headers = {
        'Content-Type':      'application/json',
        'x-internal-secret': INTERNAL_PROXY_SECRET,
        'x-store-id':        req.storeId,
      };
      const storeContext = buildStoreContextHeader(req.storeId);
      if (storeContext) headers['x-store-context'] = storeContext;
      const init = { method: req.method, headers };
      if (!['GET', 'HEAD'].includes(req.method)) {
        init.body = JSON.stringify(req.body || {});
      }
      const upstream = await fetch(targetUrl, init);
      const text = await upstream.text();
      let data;
      try { data = text ? JSON.parse(text) : {}; } catch { data = { success:false, message:'AIMC 回傳格式錯誤' }; }
      res.status(upstream.status).json(data);
    } catch (e) {
      console.error('[aimcProxy] 連線 AIMC 服務失敗:', e.message);
      res.status(502).json({ success:false, error:'AIMC_UNAVAILABLE', message:'AI 行銷中心服務暫時無法連線，請稍後再試' });
    }
  }

  app.use('/api/ai-marketing', requireStore, requireFeature('ai_marketing'), aimcProxy);

  // ── Super Admin 前端入口（/system-admin 獨立路由）────
  app.get('/system-admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'system-admin.html')));
  app.get('/system-admin/*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'system-admin.html')));

  app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

  // fix18-10-hotfix29-C2：統一錯誤處理 middleware，必須放在所有路由之後。
  // 目的：body-parser／multer 等在解析階段丟出的錯誤（例如超過大小上限的
  // 413、格式錯誤的 400）預設會被 Express 轉成純文字／HTML 錯誤頁回傳，
  // 前端若用 response.json() 解析會炸出「Unexpected token '<'」。
  // 這裡統一攔截，確保「任何」錯誤都以 JSON 格式回傳，不會讓 Proxy 或
  // Express 預設錯誤頁把 HTML 丟給前端解析。
  app.use((err, req, res, next) => {
    if (!err) return next();

    const isPayloadTooLarge =
      err.type === 'entity.too.large' ||
      err.status === 413 ||
      err.statusCode === 413 ||
      err.code === 'LIMIT_FILE_SIZE';

    if (isPayloadTooLarge) {
      const { MIGRATION_UPLOAD_LIMIT_MB, isMigrationImportPath } = require('./utils/migrationUploadLimit');
      const maxMb = isMigrationImportPath(req) ? MIGRATION_UPLOAD_LIMIT_MB : 5;
      return res.status(413).json({
        success: false,
        code: 'MIGRATION_FILE_TOO_LARGE',
        message: `檔案過大，目前最多接受 ${maxMb}MB`,
        max_size_mb: maxMb,
      });
    }

    if (err.type === 'entity.parse.failed' || err instanceof SyntaxError) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_JSON_BODY',
        message: '請求內容不是有效的 JSON',
      });
    }

    console.error('[unhandled error]', err);
    return res.status(err.status || err.statusCode || 500).json({
      success: false,
      code: 'INTERNAL_ERROR',
      message: err.message || '伺服器發生未預期的錯誤',
    });
  });

  server.on('error', (e) => {
    if (e.code === 'EACCES') {
      console.error(`\n❌ 無法綁定 Port ${PORT}：${e.message}`);
    } else if (e.code === 'EADDRINUSE') {
      console.error(`\n❌ Port ${PORT} 已被佔用`);
    } else {
      console.error('Server error:', e);
    }
    process.exit(1);
  });

  server.listen(PORT, () => {
    const addr = server.address();
    console.log(`\n🍱 POS SaaS Foundation R1`);
    console.log(`📡 POS: http://localhost:${addr.port}`);
    console.log(`🔐 Super Admin: http://localhost:${addr.port}/system-admin`);
    console.log(`🔌 WebSocket: ws://localhost:${addr.port}/orders\n`);
    // R54.4／MBV2-HF1-C5.2：啟動後與定期補齊「金流已付款、核心已提交」但尚未完成的本機副作用（purchase、payment_success、會員消費）。
    // 只處理本機資料，不呼叫外部 API；外部付款核對由後台「付款待核對」或下一次付款 callback 觸發。
    const _lprSweep = () => { try { const r = require('./utils/linePayRecovery').sweepSideEffects(require('./utils/db').getDb()); if (r.done || r.pending) console.log(`[linepay_recovery] side effects: done=${r.done} pending=${r.pending}`); } catch (e) { console.warn('[linepay_recovery] sweep:', e && e.message); } };
    setTimeout(_lprSweep, 3000).unref();
    setInterval(_lprSweep, 5 * 60 * 1000).unref();
    // R54.4／MBV2-HF1-C6：恢復販售自動補貨通知——啟動後恢復上次中斷的合法工作（排隊中事件、因重啟暫停的自動批次中
    // 從未交給 LINE 的項目），之後每分鐘檢查排隊事件。全店自動開關關閉時不做任何事；匯入資料不會被當成新工作。
    const _raBoot = () => { try { const RA = require('./utils/restockAuto'); const r = RA.bootRecover(require('./utils/db').getDb()); if (r.requeued || r.resumed_batches) console.log(`[restock_auto] boot: requeued=${r.requeued} resumed_batches=${r.resumed_batches}`); console.log(`[restock_auto] boot recovery done (stale_batches=${r.stale_batches || 0} legacy_review=${r.legacy_review || 0})`); } catch (e) { console.warn('[restock_auto] boot:', e && e.message); } };
    setTimeout(_raBoot, 2000).unref();
    setInterval(() => { try { require('./utils/restockAuto').sweep(require('./utils/db').getDb()); } catch (e) { console.warn('[restock_auto] sweep:', e && e.message); } }, 60 * 1000).unref();
    // R54.4／MBV2-HF1-C6.3：合併通知——啟動後依資料庫保存的截止時間繼續處理（不重算 60 秒、不延後）；之後定期檢查到期群組與待重試群組。
    setTimeout(() => { try { const r = require('./utils/restockMerge').bootRecover(require('./utils/db').getDb()); console.log(`[restock_merge] boot recovery done (stores=${r.stores.length})`); } catch (e) { console.warn('[restock_merge] boot:', e && e.message); } }, 2100).unref();
    setInterval(() => { try { require('./utils/restockMerge').sweep(require('./utils/db').getDb()); } catch (e) { console.warn('[restock_merge] sweep:', e && e.message); } }, Math.max(1000, Number(process.env.RESTOCK_MERGE_SWEEP_MS) || 10 * 1000)).unref();
    // R54.4／MBV2-HF1-C6.2：補貨登記份數連動補齊（訂購中逾期／付款結果／取消回復；只處理本機資料、不呼叫外部 API、不發送通知）
    const _pdsSweep = (boot) => { try { const r = require('./utils/demandSettlement').sweep(require('./utils/db').getDb(), { boot: boot === true }); if (r.changed || r.failed || process.env.PD_SETTLE_SWEEP_LOG === '1') console.log(`[demand_settlement] sweep: round=${r.round} orders=${r.orders} changed=${r.changed} failed=${r.failed}` + (process.env.PD_SETTLE_SWEEP_LOG === '1' ? ' ' + JSON.stringify(r.cats) : '')); } catch (e) { console.warn('[demand_settlement] sweep:', e && e.message); } };
    setTimeout(() => _pdsSweep(true), 2500).unref(); // 啟動時：待辦不等待退避（重啟後立即補齊）
    // C6.2 補修：補齊間隔可由環境變數 PD_SETTLE_SWEEP_MS 調整（預設 60 秒、最短 1 秒；只影響本機補齊頻率）
    setInterval(() => _pdsSweep(false), Math.max(1000, Number(process.env.PD_SETTLE_SWEEP_MS) || 60 * 1000)).unref();
  });
}).catch(e => { console.error('DB 初始化失敗:', e); process.exit(1); });
