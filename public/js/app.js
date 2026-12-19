// ═══════════════════════════════════════════════════
// SaaS R1 fix4 — 店家 JWT 綁定層
// ═══════════════════════════════════════════════════

// ── 讀寫 token ─────────────────────────────────────
const TOKEN_KEY = 'pos_store_token';
function getToken()           { return localStorage.getItem(TOKEN_KEY); }
function setToken(t)          { localStorage.setItem(TOKEN_KEY, t); }
function clearToken()         { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem('pos_store_info'); if (typeof av2RsInvalidate === 'function') { try { av2RsInvalidate('auth'); } catch (e) {} } }

// ── 解析 JWT payload（不驗簽，僅用於 UI 顯示）────────
function parseJwtPayload(token) {
  try {
    const base64 = token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/');
    return JSON.parse(atob(base64));
  } catch { return null; }
}

// ── apiFetch — 統一包裝 fetch，自動帶 Authorization ─
// 所有 POS API 透過此函式呼叫，不再直接用 apiFetch('/api/...')
async function apiFetch(url, options = {}) {
  const token = getToken();
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (token) headers['Authorization'] = 'Bearer ' + token;
  // fix18-05: 補 x-store-id header，讓 requireStore 有第二條解析路徑
  // 當 JWT 失效時仍可透過 x-store-id 識別店家
  const storeInfo = (() => {
    try { return JSON.parse(localStorage.getItem('pos_store_info') || '{}'); } catch { return {}; }
  })();
  const storeId = (window.currentStore && window.currentStore.store_id)
    || storeInfo.store_id || '';
  if (storeId && !headers['x-store-id']) headers['x-store-id'] = storeId;
  const res = await fetch(url, { ...options, headers });

  // fix16：正確的 401 / 403 處理
  //   401 → token 過期或無效 → 登出，跳回登入頁
  //   403 FEATURE_DISABLED  → 保持登入，顯示「功能未授權」提示
  //   403 LICENSE_INACTIVE  → 保持登入，顯示「授權已停用」提示
  //   403 其他              → 保持登入，顯示錯誤訊息
  if (res.status === 401) {
    const body = await res.json().catch(() => ({}));
    if (!url.includes('/store-login')) {
      const errCode = body.error || '';
      if (errCode === 'NO_STORE_TOKEN') {
        console.warn('[apiFetch] 401 NO_STORE_TOKEN — 缺少登入 token，重新登入');
      } else {
        console.warn('[apiFetch] 401 — token 過期，重新登入');
      }
      clearToken();
      showLoginOverlay();
    }
    return { ok: false, status: 401, body };
  }

  if (res.status === 403) {
    const body = await res.json().catch(() => ({}));
    const err  = body.error || '';
    // fix16j: 403 不登出，依錯誤類型顯示對應訊息
    if (err === 'FEATURE_DISABLED') {
      const feat = body.feature ? `（${body.feature}）` : '';
      if (typeof showToast === 'function')
        showToast(`此功能未授權${feat}，請聯絡系統管理員升級方案`, 'error');
    } else if (err === 'LICENSE_INACTIVE') {
      if (typeof showToast === 'function')
        showToast('店家授權已停用，請聯絡系統管理員', 'error');
    } else if (err === 'PAYMENT_METHOD_SEED_FAILED') {
      // 付款方式初始化失敗 — 建議重新登入
      if (typeof showToast === 'function')
        showToast('店家授權異常，請重新登入', 'error');
    } else if (body.message && (body.message.includes('不存在') || body.message.includes('停用'))) {
      // store 不存在或停用
      if (typeof showToast === 'function')
        showToast('店家授權異常，請重新登入', 'error');
    } else {
      console.warn('[apiFetch] 403:', body.message || err);
      if (typeof showToast === 'function' && !url.includes('/store-login'))
        showToast(body.message || '存取被拒絕（403）', 'error');
    }
    return { ok: false, status: 403, body };
  }

  return res;
}

// ── 登入 Overlay UI ────────────────────────────────
let _loginResolve = null;

function showLoginOverlay() {
  let overlay = document.getElementById('store-login-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'store-login-overlay';
    overlay.innerHTML = `
      <div style="position:fixed;inset:0;background:rgba(0,0,0,.75);z-index:9999;display:flex;align-items:center;justify-content:center;">
        <div style="background:#1a1d27;border:1px solid #2a2d3e;border-radius:16px;padding:36px;width:340px;text-align:center;font-family:-apple-system,sans-serif;">
          <div style="font-size:1.4rem;font-weight:700;color:#818cf8;margin-bottom:6px;">🔐 店家登入</div>
          <div style="color:#64748b;font-size:.85rem;margin-bottom:24px;">POS SaaS R1</div>
          <div style="text-align:left;margin-bottom:12px;">
            <label style="font-size:.8rem;color:#94a3b8;display:block;margin-bottom:4px;">Store ID</label>
            <input id="login-store-id" type="text" placeholder="store_001"
              style="width:100%;padding:9px 12px;border-radius:8px;border:1px solid #2a2d3e;background:#0f1117;color:#e2e8f0;font-size:.95rem;outline:none;box-sizing:border-box;">
          </div>
          <div style="text-align:left;margin-bottom:18px;">
            <label style="font-size:.8rem;color:#94a3b8;display:block;margin-bottom:4px;">密碼</label>
            <input id="login-password" type="password" placeholder="預設：與 Store ID 相同"
              style="width:100%;padding:9px 12px;border-radius:8px;border:1px solid #2a2d3e;background:#0f1117;color:#e2e8f0;font-size:.95rem;outline:none;box-sizing:border-box;"
              onkeydown="if(event.key==='Enter')doStoreLogin()">
          </div>
          <button onclick="doStoreLogin()"
            style="width:100%;padding:11px;border-radius:8px;border:none;background:linear-gradient(135deg,#6366f1,#8b5cf6);color:#fff;font-size:1rem;font-weight:600;cursor:pointer;">
            登入
          </button>
          <div id="login-err" style="color:#ef4444;font-size:.8rem;margin-top:10px;min-height:18px;"></div>
        </div>
      </div>`;
    document.body.appendChild(overlay);
  }
  overlay.style.display = '';
}

function hideLoginOverlay() {
  const el = document.getElementById('store-login-overlay');
  if (el) {
    el.style.display       = 'none';
    el.style.visibility    = 'hidden';
    el.style.pointerEvents = 'none';  // fix16f: 確保不攔截點擊
    el.style.zIndex        = '-1';
  }
}

async function doStoreLogin() {
  const storeId  = (document.getElementById('login-store-id')?.value || '').trim();
  const password = document.getElementById('login-password')?.value || '';
  const errEl    = document.getElementById('login-err');
  if (errEl) errEl.textContent = '';
  if (!storeId || !password) {
    if (errEl) errEl.textContent = '請填寫 Store ID 與密碼';
    return;
  }
  try {
    const res  = await apiFetch('/api/store-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ store_id: storeId, password }),
    });
    const data = await res.json();
    if (data.success) {
      setToken(data.token);
      localStorage.setItem('pos_store_info', JSON.stringify({
        store_id:   data.store_id,
        store_name: data.store_name,
        plan:       data.plan,
      }));
      hideLoginOverlay();
      // 重新載入頁面資料
      if (typeof loadCurrentStore === 'function') await loadCurrentStore().catch(()=>{});
      if (typeof loadSettings === 'function')   await loadSettings().catch(()=>{});
      if (typeof loadCategories === 'function') await loadCategories().catch(()=>{});
      // fix16k-02: 只有 delivery 功能授權才呼叫 loadPlatforms，避免 BASIC 方案觸發 403
      if (typeof loadPlatforms === 'function' && hasFeature('delivery')) await loadPlatforms().catch(()=>{});
      if (typeof loadPaymentMethods === 'function') await loadPaymentMethods().catch(()=>{});
      if (typeof loadProducts === 'function')   await loadProducts().catch(()=>{});
      if (_loginResolve) { _loginResolve(); _loginResolve = null; }
    } else {
      if (errEl) errEl.textContent = data.message || '登入失敗';
    }
  } catch(e) {
    if (errEl) errEl.textContent = '連線失敗：' + e.message;
  }
}

// ── 頁面啟動時檢查 token ────────────────────────────
async function ensureLogin() {
  const token = getToken();
  if (!token) { showLoginOverlay(); return; }
  // fix16b: 驗證 token 用 /api/store-me，確認店家授權有效
  try {
    const res = await fetch('/api/store-me', {
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' }
    });
    if (res.status === 401) {
      // token 過期 → 清除並顯示登入
      clearToken();
      showLoginOverlay();
      return;
    }
    if (res.status === 200) {
      const data = await res.json().catch(() => ({}));
      if (data.success && data.data) {
        window.currentStore    = data.data;
        window.currentFeatures = data.data.features || {};
        applyFeatureGateUI();
        updateTopbarStoreInfo();
      }
    }
    // 403（FEATURE_DISABLED / LICENSE_INACTIVE）不登出，讓後續 API 處理
  } catch(e) {
    console.warn('[ensureLogin] 驗證失敗，繼續（可能 server 暫時無回應）:', e.message);
  }
}

// ── 登出 ────────────────────────────────────────────
function posLogout() {
  if (typeof av2RsInvalidate === 'function') { try { av2RsInvalidate('identity'); } catch (e) {} } // C5.1：登出即清除報表快取
  // fix16b: 完整清除所有 auth 相關資料
  localStorage.removeItem('pos_store_token');
  localStorage.removeItem('pos_store_info');
  sessionStorage.clear();
  window.currentStore    = null;
  window.currentFeatures = {};
  location.reload();
}

// ═══════════════════════════════════════════════════
// 以下為原始 app.js 內容（已保留完整）
// 所有 apiFetch('/api/...') 已替換為 apiFetch('/api/...')
// ═══════════════════════════════════════════════════

// ═══════════════════════════════════════════════════
// fix13 — 前端 Feature Gate + 店家資訊 + LINE 點餐入口
// ═══════════════════════════════════════════════════

// 目前登入店家資訊（loadCurrentStore 後可用）
window.currentStore    = null;
window.currentFeatures = {};

/** 判斷 feature 是否啟用 */
function hasFeature(key) {
  return window.currentFeatures[key] === true;
}

/** 載入老闆儀表板 V2（fix18-10-hotfix23-B：日期同步 × Conversion Analytics）*/
// 統一日期篩選狀態，所有 KPI／漏斗／購物車／商品／付款／來源／回購／未完成／健康度／建議
// 一律共用這一個 state，不得各區塊自行算日期。
let dashboardDateState = { preset: 'today', start_date: '', end_date: '', timezone: 'Asia/Taipei' };
// fix18-10-hotfix30-B5-R5：新增渠道篩選狀態，供「⏰ 訂單時段分析」與（未來擴充）
// 其他區塊同步套用；不影響既有 Analytics V2 頁面自己的渠道篩選（那邊維持獨立）。
let dashboardChannelState = 'all';
let _dashboardLastData = null;      // 保留最後一次成功資料，API 失敗時不讓整頁白屏
let _dashboardProductsCache = [];   // 商品轉換排行原始資料（排序在前端做，不重打 API）
let _dashboardProductSort = 'cart';

function loadReportsPage() {
  const container = document.getElementById('reports-container');
  if (!container) return;

  if (!hasFeature('reports')) {
    container.innerHTML =
      '<div style="text-align:center;padding:60px 20px">' +
      '<div style="font-size:3rem;margin-bottom:16px">🔒</div>' +
      '<div style="font-size:1rem;font-weight:600;color:#ef4444;margin-bottom:8px">報表分析功能尚未授權</div>' +
      '<div style="font-size:.875rem;color:var(--text-secondary,#64748b)">請聯絡系統管理員升級方案。</div>' +
      '</div>';
    return;
  }

  // 還原上次的日期篩選狀態（同分頁內重新整理保留目前選擇）
  try {
    const saved = JSON.parse(sessionStorage.getItem('dashboardDateState') || 'null');
    if (saved && saved.preset) dashboardDateState = Object.assign({ preset:'today', start_date:'', end_date:'', timezone:'Asia/Taipei' }, saved);
  } catch (e) {}

  container.innerHTML = _dashboardSkeletonV2();
  renderDashboardDateControls();
  renderDashboardChannelControls();
  loadDashboardV2();
}

function _dashboardSkeletonV2() {
  return `
  <style>
    /* fix18-10-hotfix23-C：Dashboard V3 版面優化——卡片陰影／hover／色彩區隔，維持 Dark Theme */
    .db-v3-hover { box-shadow: 0 1px 2px rgba(0,0,0,.25); transition: transform .15s ease, box-shadow .15s ease; }
    .db-v3-hover:hover { transform: translateY(-1px); box-shadow: 0 4px 12px rgba(0,0,0,.35); }
  </style>
  <div id="dashboard-wrap" style="font-family:-apple-system,sans-serif;width:100%;box-sizing:border-box">
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:16px;flex-wrap:wrap">
      <h2 style="margin:0;font-size:1.2rem">📊 老闆儀表板</h2>
    </div>
    <div id="db-date-controls" style="margin-bottom:12px"></div>
    <div id="db-channel-controls" style="margin-bottom:20px"></div>
    <div id="db-body-v2"><div style="color:var(--text-secondary,#64748b);padding:20px">載入中...</div></div>
  </div>`;
}

// ── A. 日期篩選 UI ──────────────────────────────────────────────
function renderDashboardDateControls() {
  const el = document.getElementById('db-date-controls');
  if (!el) return;
  const presets = [['today','今日'],['yesterday','昨日'],['week','本週'],['month','本月'],['lastmonth','上月'],['single','單日'],['custom','自訂']];
  const btnStyle = (active) => `padding:6px 12px;border-radius:8px;border:1px solid var(--border,#2a2d3e);font-size:.8rem;cursor:pointer;white-space:nowrap;background:${active?'#6366f1':'transparent'};color:${active?'#fff':'var(--text-secondary,#64748b)'}`;
  const isSingle = dashboardDateState.preset === 'single';
  const isCustom = dashboardDateState.preset === 'custom';
  el.innerHTML = `
    <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
      ${presets.map(([k,label]) => `<button onclick="setDashboardPreset('${k}')" style="${btnStyle(dashboardDateState.preset===k)}">${label}</button>`).join('')}
      <div id="db-single-wrap" style="display:${isSingle?'flex':'none'};gap:4px;align-items:center">
        <input type="date" id="db-single-date" value="${escHtml(dashboardDateState.start_date||twTodayStr())}"
          style="padding:5px 8px;border-radius:8px;border:1px solid var(--border,#2a2d3e);background:var(--bg-card,#1a1d27);color:var(--text-primary,#e2e8f0);font-size:.8rem">
      </div>
      <div id="db-custom-wrap" style="display:${isCustom?'flex':'none'};gap:4px;align-items:center">
        <input type="date" id="db-custom-start" value="${escHtml(dashboardDateState.start_date||'')}"
          style="padding:5px 8px;border-radius:8px;border:1px solid var(--border,#2a2d3e);background:var(--bg-card,#1a1d27);color:var(--text-primary,#e2e8f0);font-size:.8rem">
        <span style="color:var(--text-secondary,#64748b)">～</span>
        <input type="date" id="db-custom-end" value="${escHtml(dashboardDateState.end_date||'')}"
          style="padding:5px 8px;border-radius:8px;border:1px solid var(--border,#2a2d3e);background:var(--bg-card,#1a1d27);color:var(--text-primary,#e2e8f0);font-size:.8rem">
      </div>
      <button onclick="applyDashboardDateFilter()" style="padding:6px 14px;border-radius:8px;background:#10b981;border:none;color:#fff;cursor:pointer;font-size:.8rem">🔍 查詢</button>
      <button onclick="refreshDashboardV2()" style="padding:6px 14px;border-radius:8px;background:#6366f1;border:none;color:#fff;cursor:pointer;font-size:.8rem">🔄 重新整理</button>
    </div>
    <div style="font-size:.72rem;color:var(--text-secondary,#64748b);margin-top:6px">
      目前查詢區間：${escHtml(dashboardDateState.start_date||'—')} ～ ${escHtml(dashboardDateState.end_date||'—')}（Asia/Taipei）
    </div>`;
}

// fix18-10-hotfix30-B5-R5：渠道篩選（全部／內用／外帶／外送／宅配…），套用到
// 「⏰ 訂單時段分析」與「訂單成立時段」KPI／圖表／餐飲時段摘要／高峰時段——
// 這些全部沿用同一個 GET /api/analytics/dashboard?channel=，不是第二套渠道邏輯。
// 選項清單優先取用後端回傳的 channel_filter（與 Analytics V2 共用同一份渠道定義），
// 尚未載入過資料時用固定 fallback，兩者標籤內容一致。
const _DASHBOARD_CHANNEL_FALLBACK = {
  available: ['all', 'pos', 'line_takeout', 'line_delivery', 'shipping', 'reservation'],
  labels: { all: '全部', pos: '內用／店內', line_takeout: '外帶', line_delivery: '外送', shipping: '宅配', reservation: '預訂' },
};
function renderDashboardChannelControls() {
  const el = document.getElementById('db-channel-controls');
  if (!el) return;
  const cf = (_dashboardLastData && _dashboardLastData.channel_filter) || _DASHBOARD_CHANNEL_FALLBACK;
  const btnStyle = (active) => `padding:5px 12px;border-radius:99px;border:1px solid var(--border,#2a2d3e);font-size:.78rem;cursor:pointer;white-space:nowrap;background:${active?'#10b981':'transparent'};color:${active?'#fff':'var(--text-secondary,#64748b)'}`;
  el.innerHTML = `
    <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
      <span style="font-size:.72rem;color:var(--text-secondary,#64748b)">渠道：</span>
      ${cf.available.map(k => `<button onclick="setDashboardChannel('${k}')" style="${btnStyle(dashboardChannelState===k)}">${escHtml(cf.labels[k]||k)}</button>`).join('')}
    </div>`;
}
function setDashboardChannel(ch) {
  dashboardChannelState = ch;
  renderDashboardChannelControls();
  loadDashboardV2();
}

function setDashboardPreset(preset) {
  dashboardDateState.preset = preset;
  if (preset !== 'single' && preset !== 'custom') {
    dashboardDateState.start_date = '';
    dashboardDateState.end_date = '';
  } else if (preset === 'single' && !dashboardDateState.start_date) {
    dashboardDateState.start_date = dashboardDateState.end_date = twTodayStr();
  }
  renderDashboardDateControls();
  // 今日/昨日/本週/本月/上月可直接查；單日/自訂要等使用者選好日期按「查詢」
  if (preset !== 'single' && preset !== 'custom') loadDashboardV2();
}

function applyDashboardDateFilter() {
  if (dashboardDateState.preset === 'single') {
    const d = document.getElementById('db-single-date')?.value;
    if (!d) { showToast('請選擇日期', 'error'); return; }
    dashboardDateState.start_date = d;
    dashboardDateState.end_date = d;
  } else if (dashboardDateState.preset === 'custom') {
    const s = document.getElementById('db-custom-start')?.value;
    const e = document.getElementById('db-custom-end')?.value;
    if (!s || !e) { showToast('請選擇開始與結束日期', 'error'); return; }
    if (e < s) { showToast('結束日期不得早於開始日期', 'error'); return; }
    dashboardDateState.start_date = s;
    dashboardDateState.end_date = e;
  }
  renderDashboardDateControls();
  loadDashboardV2();
}

function refreshDashboardV2() {
  loadDashboardV2();
}

// ── N. API 串接 ─────────────────────────────────────────────────
async function loadDashboardV2() {
  try { sessionStorage.setItem('dashboardDateState', JSON.stringify(dashboardDateState)); } catch (e) {}

  const body = document.getElementById('db-body-v2');
  if (!body) return;
  if (!_dashboardLastData) body.innerHTML = '<div style="color:var(--text-secondary,#64748b);padding:20px">載入中...</div>';

  const params = new URLSearchParams({ preset: dashboardDateState.preset, timezone: 'Asia/Taipei', channel: dashboardChannelState });
  if (dashboardDateState.start_date) params.set('start_date', dashboardDateState.start_date);
  if (dashboardDateState.end_date) params.set('end_date', dashboardDateState.end_date);

  try {
    const res = await apiFetch('/api/analytics/dashboard?' + params.toString());
    if (!res || res.status === 403) {
      renderDashboardLoadError('無法載入儀表板（功能未授權）');
      return;
    }
    const json = await res.json();
    if (!json.success) { renderDashboardLoadError(json.message || '載入失敗'); return; }
    _dashboardLastData = json;
    // 後端可能因不合法的 channel 值而退回 'all'（見 channel_filter.current），保持前端狀態同步。
    if (json.channel_filter && json.channel_filter.current) dashboardChannelState = json.channel_filter.current;
    renderDashboardChannelControls();
    renderDashboardV2(json);
    loadCartAbandonment(); // fix18-10-hotfix30-B5-R5：獨立於期間篩選，但頁面刷新時一併重新整理
  } catch (e) {
    renderDashboardLoadError(e.message);
  }
}

// API 失敗時：若已有上次成功資料，保留既有畫面只提示 toast；完全沒資料時才顯示錯誤區塊，
// 不讓整個老闆儀表板白屏。
function renderDashboardLoadError(msg) {
  if (_dashboardLastData) {
    showToast('儀表板更新失敗：' + msg, 'error');
    return;
  }
  const body = document.getElementById('db-body-v2');
  if (body) body.innerHTML = `<div style="color:#ef4444;padding:20px">❌ 載入失敗：${escHtml(msg)}</div>`;
}

function _fmtPct(v) {
  return (v === null || v === undefined || typeof v !== 'number' || !isFinite(v)) ? '—' : (v + '%');
}

// fix18-10-hotfix30-B5-R5：共用時長格式化——取代原本 Math.round(seconds/60)+' 分'
// 這種在數字大時會顯示「1060 分」的不直覺寫法。原 API 欄位（avg_dwell_seconds 等）
// 本身不變，只是顯示時一律經過這個函式。
function formatDuration(seconds) {
  if (seconds === null || seconds === undefined || typeof seconds !== 'number' || !isFinite(seconds)) return '—';
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s} 秒`;
  if (s < 3600) return `${Math.floor(s / 60)} 分`;
  if (s < 86400) {
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return m > 0 ? `${h} 小時 ${m} 分` : `${h} 小時`;
  }
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600);
  return h > 0 ? `${d} 天 ${h} 小時` : `${d} 天`;
}

function _nt(n) { return 'NT$' + Number(n||0).toLocaleString('zh-TW',{minimumFractionDigits:0,maximumFractionDigits:0}); }
function _pct(a, b) { return b > 0 ? Math.round(a/b*100) + '%' : '—'; }

function _card(label, value, sub, color) {
  return `<div style="background:var(--bg-card,#1a1d27);border:1px solid var(--border,#2a2d3e);border-radius:12px;padding:16px 20px;min-width:140px">
    <div style="font-size:.75rem;color:var(--text-secondary,#64748b);margin-bottom:6px">${label}</div>
    <div style="font-size:1.5rem;font-weight:700;color:${color||'var(--text-primary,#e2e8f0)'}">${value}</div>
    ${sub ? `<div style="font-size:.75rem;color:var(--text-secondary,#64748b);margin-top:4px">${sub}</div>` : ''}
  </div>`;
}
// fix18-10-hotfix30-B5-R5：帶 title 屬性（滑鼠停留顯示說明）的 KPI 卡片，用於容易被
// 誤解的指標（例如「加入購物車人數」是去重人數、「未完成商品金額」不含優惠券/外送費等）。
function _cardTip(label, value, tip, color) {
  return `<div title="${escHtml(tip||'')}" style="background:var(--bg-card,#1a1d27);border:1px solid var(--border,#2a2d3e);border-radius:12px;padding:16px 20px;min-width:140px;cursor:help">
    <div style="font-size:.75rem;color:var(--text-secondary,#64748b);margin-bottom:6px">${label} <span style="opacity:.6">ⓘ</span></div>
    <div style="font-size:1.5rem;font-weight:700;color:${color||'var(--text-primary,#e2e8f0)'}">${value}</div>
  </div>`;
}

function _section(title, html) {
  return `<div style="background:var(--bg-card,#1a1d27);border:1px solid var(--border,#2a2d3e);border-radius:12px;padding:20px;margin-bottom:20px;width:100%;box-sizing:border-box">
    <h3 style="margin:0 0 14px;font-size:.95rem;color:var(--text-primary,#e2e8f0)">${title}</h3>
    ${html}
  </div>`;
}

// ── 組裝所有區塊（依需求文件 M. UI 規則指定順序；fix18-10-hotfix23-C 起
//    在既有 Hotfix23-B 區塊「之上」疊加 Dashboard V3 首頁模式／KPI 成長比較／
//    健康度 V2／30 天趨勢／Funnel V2／商品分級，既有區塊本身不刪除）──────
function renderDashboardV2(data) {
  const body = document.getElementById('db-body-v2');
  if (!body) return;
  let html = '';
  html += renderDashboardTodo(data.todo_list);
  html += renderDashboardHome(data);
  // fix18-10-hotfix30-B5-R5.1-C：Geo Intelligence——完全讀取 R5.1-B 已經
  // 隨這支 API 回來的 data.geo_summary，不新增任何 API 呼叫；函式定義在
  // public/js/geo-intelligence.js（於本檔案之後載入，見 index.html）。
  // typeof 防禦：若該檔案因故未載入，不得讓整個 Dashboard V2 崩潰。
  if (typeof renderDashboardGeoIntelligence === 'function') {
    try { html += renderDashboardGeoIntelligence(data); }
    catch (geoErr) { console.error('[dashboard] geo intelligence render failed:', geoErr); }
  }
  html += renderDashboardKpiV3(data.kpi, data.kpi_comparison, data.range);
  html += renderDashboardHealthV2(data.health_score_v2, data.range);
  html += renderDashboardTrend30d(data.trend_30d);
  html += `<div style="font-size:.72rem;color:var(--text-secondary,#64748b);margin:-8px 0 12px 2px">🔎 目前渠道：${escHtml(((_dashboardLastData&&_dashboardLastData.channel_filter&&_dashboardLastData.channel_filter.labels)||_DASHBOARD_CHANNEL_FALLBACK.labels)[dashboardChannelState]||'全部')}（可於上方切換，會同步套用到下方「訂單成立時段分析」）</div>`;
  html += renderDashboardFunnelV2(data.funnel, data.funnel_summary, data.conversion_v2);
  html += renderDashboardRealtime(data.realtime);
  html += renderDashboardCart(data.cart);
  html += renderDashboardOpenCartsSection();
  html += renderDashboardOrderHours(data.order_hour_analysis, data.order_period_analysis);
  html += renderDashboardProductsV2(data.products, data.product_tiers);
  html += renderDashboardPayments(data.payments);
  html += renderDashboardSources(data.sources);
  html += renderDashboardAdsAttribution(data.ads_attribution);
  html += renderDashboardLineMemberFunnel(data.line_member_funnel);
  html += renderDashboardLineCrmKpi(data.line_crm_kpi);
  html += renderDashboardLineCrmHealth(data.line_crm_health);
  html += renderDashboardFulfillmentConflicts(data.fulfillment_conflicts, data.fulfillment_recommendations);
  html += renderDashboardRepeatCustomers(data.repeat_customers);
  html += renderDashboardIncomplete(data.incomplete);
  html += renderDashboardRecommendations(data.recommendations);
  body.innerHTML = html;
  // 商品排行表格在 innerHTML 掛載後才能抓到 DOM，另外呼叫填入
  renderDashboardProductsTable();
}

// ── V3-0. 📋 今日待處理（首頁最上方）──────────────────────────────
function renderDashboardTodo(todos) {
  if (!todos || !todos.length) return '';
  const levelColor = { red: '#ef4444', yellow: '#f59e0b', green: '#10b981', orange: '#fb923c' };
  const rows = todos.map(t => `
    <div class="db-v3-hover" style="display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:8px;font-size:.85rem">
      <span style="font-size:1rem">${t.icon}</span>
      <span style="color:${levelColor[t.level] || 'inherit'}">${escHtml(t.text)}</span>
    </div>`).join('');
  return _section('📋 今日待處理', rows);
}

// ── V3-1. 首頁 Hero（Good Evening 老闆 × 今日營收 × 健康度 × 在線 × 預估 × AI 建議）
function _timeGreeting() {
  const h = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Taipei' })).getHours();
  if (h < 5) return 'Good Night';
  if (h < 12) return 'Good Morning';
  if (h < 18) return 'Good Afternoon';
  return 'Good Evening';
}
function renderDashboardHome(data) {
  if (!data.range || data.range.preset !== 'today') return ''; // 首頁模式只在「今日」視圖顯示
  const kpi = data.kpi, cmp = data.kpi_comparison, health = data.health_score_v2;
  const revTrend = cmp && cmp.revenue;
  const trendColor = { green: '#10b981', red: '#ef4444', gray: 'var(--text-secondary,#64748b)' };
  const storeName = (typeof getCurrentStoreName === 'function' && getCurrentStoreName()) || '老闆';
  const healthEmoji = health && health.score !== null ? (health.score >= 80 ? '🟢' : health.score >= 60 ? '🟡' : '🔴') : '⚪';

  return `<div class="db-v3-hover" style="background:linear-gradient(135deg,#1e2130,#181a24);border:1px solid var(--border,#2a2d3e);border-radius:16px;padding:22px 24px;margin-bottom:20px;width:100%;box-sizing:border-box">
    <div style="font-size:1.1rem;font-weight:700;margin-bottom:2px">${_timeGreeting()}，${escHtml(storeName)}</div>
    <div style="font-size:.75rem;color:var(--text-secondary,#64748b);margin-bottom:16px">30 秒掌握今天狀況</div>
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:14px">
      <div>
        <div style="font-size:.72rem;color:var(--text-secondary,#64748b)">今日營收</div>
        <div style="font-size:1.5rem;font-weight:700;color:#10b981">${_nt(kpi.revenue)}</div>
        ${revTrend ? `<div style="font-size:.78rem;color:${trendColor[revTrend.color]}">${revTrend.arrow} ${revTrend.delta_pct !== null ? revTrend.delta_pct + '%' : ''}</div>` : ''}
      </div>
      <div>
        <div style="font-size:.72rem;color:var(--text-secondary,#64748b)">今日健康度</div>
        <div style="font-size:1.5rem;font-weight:700">${healthEmoji} ${health && health.score !== null ? health.score + ' 分' : '—'}</div>
      </div>
      <div>
        <div style="font-size:.72rem;color:var(--text-secondary,#64748b)">目前在線</div>
        <div style="font-size:1.5rem;font-weight:700">${data.realtime ? data.realtime.online : 0} 人</div>
      </div>
      <div>
        <div style="font-size:.72rem;color:var(--text-secondary,#64748b)">預估今日</div>
        <div style="font-size:1.5rem;font-weight:700;color:#818cf8">${data.forecast && data.forecast.applicable ? _nt(data.forecast.forecast_revenue) : '—'}</div>
      </div>
    </div>
    ${data.ai_daily_tip ? `<div style="margin-top:16px;padding:12px 14px;background:rgba(99,102,241,.1);border:1px solid rgba(99,102,241,.3);border-radius:10px;font-size:.85rem">
      🤖 <strong>今日經營建議</strong>：${escHtml(data.ai_daily_tip)}
    </div>` : ''}
  </div>`;
}

// ── V3-2. KPI（每張卡片附上一期間比較：▲／▼／—、百分比、顏色）────────
function _cardTrend(label, value, trend, color) {
  const trendColor = { green: '#10b981', red: '#ef4444', gray: 'var(--text-secondary,#64748b)' };
  const sub = trend ? `<span style="color:${trendColor[trend.color]}">${trend.arrow} ${trend.delta_pct !== null ? Math.abs(trend.delta_pct) + '%' : ''}</span>
    <span style="color:var(--text-secondary,#64748b)"> 比上一期間</span>` : '';
  return `<div class="db-v3-hover" style="background:var(--bg-card,#1a1d27);border:1px solid var(--border,#2a2d3e);border-radius:12px;padding:16px 20px;min-width:150px">
    <div style="font-size:.75rem;color:var(--text-secondary,#64748b);margin-bottom:6px">${label}</div>
    <div style="font-size:1.5rem;font-weight:700;color:${color||'var(--text-primary,#e2e8f0)'}">${value}</div>
    ${sub ? `<div style="font-size:.72rem;margin-top:4px">${sub}</div>` : ''}
  </div>`;
}
function renderDashboardKpiV3(kpi, cmp, range) {
  if (!kpi) return '';
  const isToday = range && range.preset === 'today';
  const prefix = isToday ? '今日' : '區間';
  const c = cmp || {};
  let html = `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px;margin-bottom:20px;width:100%">
    ${_cardTrend(prefix+'營收', _nt(kpi.revenue), c.revenue, '#10b981')}
    ${_cardTrend(prefix+'訂單', kpi.orders + ' 筆', c.orders, '')}
    ${_cardTrend(prefix+'平均客單', _nt(kpi.avg_order_value), c.avg_order_value, '')}
    ${_cardTrend(prefix+'已結帳', kpi.paid_orders + ' 筆', c.paid_orders, '#818cf8')}
    ${_cardTrend(prefix+'未結帳', kpi.unpaid_orders + ' 筆', c.unpaid_orders, kpi.unpaid_orders > 0 ? '#f59e0b' : '')}
  </div>`;

  html += _section('📅 週月營收（固定顯示目前本週／本月，不隨上方日期篩選變動）',
    `<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
      ${_card('本週營收', _nt(kpi.week_revenue), (kpi.week_orders||0) + ' 筆', '#6366f1')}
      ${_card('本月營收', _nt(kpi.month_revenue), (kpi.month_orders||0) + ' 筆', '#8b5cf6')}
    </div>`
  );

  const pmNames = {cash:'現金',card:'刷卡',linepay:'LINE Pay',jkopay:'街口支付',transfer:'轉帳',platform:'平台付款',credit_card:'信用卡'};
  const pmRows = (kpi.payment_stats||[]).map(p =>
    `<tr><td style="padding:6px 0">${pmNames[p.payment_method]||escHtml(p.payment_method)}</td>
      <td style="padding:6px 0;text-align:right">${p.count} 筆</td>
      <td style="padding:6px 0;text-align:right;color:#10b981">${_nt(p.revenue)}</td>
      <td style="padding:6px 0;text-align:right;color:var(--text-secondary,#64748b)">${_pct(p.revenue,kpi.revenue)}</td></tr>`
  ).join('');
  html += _section('💳 付款方式分析（訂單實收金額）',
    pmRows ? `<div style="overflow-x:auto"><table style="width:100%;min-width:380px;border-collapse:collapse;font-size:.875rem">
      <thead><tr style="color:var(--text-secondary,#64748b);font-size:.75rem">
        <th style="text-align:left;padding-bottom:8px">方式</th><th style="text-align:right;padding-bottom:8px">筆數</th>
        <th style="text-align:right;padding-bottom:8px">金額</th><th style="text-align:right;padding-bottom:8px">佔比</th></tr></thead>
      <tbody>${pmRows}</tbody></table></div>` : `<div style="color:var(--text-secondary,#64748b);font-size:.875rem">此區間無資料</div>`
  );

  // 熱銷商品 TOP10（沿用既有商品群組統計切換，fix18-09F）
  const _dbMode = getProductStatMode();
  const _rawTopMap = {};
  (kpi.top_products||[]).forEach(p => {
    const dname = resolveProductDisplayName(p.name, _dbMode);
    if (!_rawTopMap[dname]) _rawTopMap[dname] = { name: dname, qty: 0, revenue: 0 };
    _rawTopMap[dname].qty += Number(p.qty || 0);
    _rawTopMap[dname].revenue += Number(p.revenue || 0);
  });
  const _mergedTop = Object.values(_rawTopMap).sort((a,b) => b.qty - a.qty).slice(0, 10);
  const _modeToggle = `<div style="display:flex;gap:6px;align-items:center;margin-bottom:12px">
    <span style="font-size:12px;color:var(--text-secondary,#64748b)">統計模式：</span>
    <button onclick="setProductStatMode('group');loadDashboardV2()" style="font-size:12px;padding:3px 10px;border-radius:99px;border:1px solid var(--border,#2a2d3e);background:${_dbMode==='group'?'#6366f1':'transparent'};color:${_dbMode==='group'?'#fff':'var(--text-secondary,#64748b)'};cursor:pointer">商品群組</button>
    <button onclick="setProductStatMode('raw');loadDashboardV2()" style="font-size:12px;padding:3px 10px;border-radius:99px;border:1px solid var(--border,#2a2d3e);background:${_dbMode==='raw'?'#6366f1':'transparent'};color:${_dbMode==='raw'?'#fff':'var(--text-secondary,#64748b)'};cursor:pointer">原始商品</button>
  </div>`;
  const topRows = _mergedTop.map((p,i) =>
    `<tr><td style="padding:5px 0;color:${i<3?'#f59e0b':'inherit'}">${i+1}. ${escHtml(p.name)}</td>
      <td style="padding:5px 0;text-align:right">${p.qty} 份</td>
      <td style="padding:5px 0;text-align:right;color:#10b981">${_nt(p.revenue)}</td></tr>`
  ).join('');
  html += _section(`🏆 熱銷商品排行 TOP10（${prefix}）`,
    _modeToggle + (topRows ? `<div style="overflow-x:auto"><table style="width:100%;min-width:320px;border-collapse:collapse;font-size:.875rem">
      <thead><tr style="color:var(--text-secondary,#64748b);font-size:.75rem">
        <th style="text-align:left;padding-bottom:8px">商品</th>
        <th style="text-align:right;padding-bottom:8px">數量</th>
        <th style="text-align:right;padding-bottom:8px">營收</th></tr></thead>
      <tbody>${topRows}</tbody></table></div>` : '<div style="color:var(--text-secondary,#64748b);font-size:.875rem">此區間無資料</div>')
  );

  return html;
}

// ── V3-3. 經營健康度 V2（星級拆解 + 低分警示建議）───────────────────
function renderDashboardHealthV2(h, range) {
  if (!h) return '';
  const isToday = range && range.preset === 'today';
  const label = isToday ? '今日經營健康度' : '區間經營健康度';
  const stars = n => n === null ? '—' : '★'.repeat(n) + '☆'.repeat(5 - n);
  if (h.score === null || h.score === undefined) {
    return _section('🩺 經營健康度',
      `<div style="display:flex;align-items:center;gap:10px">
        <span style="font-size:1.4rem">⚪</span>
        <span style="font-size:1.05rem;font-weight:700">${label}：資料不足</span>
      </div>`
    );
  }
  const emoji = h.score >= 80 ? '🟢' : h.score >= 60 ? '🟡' : '🔴';
  const dimRows = (h.dimensions || []).map(d => `
    <div style="display:flex;justify-content:space-between;font-size:.85rem;padding:5px 0">
      <span>${escHtml(d.label)}</span>
      <span style="color:#f59e0b">${stars(d.stars)}</span>
    </div>`).join('');
  const alertHtml = (h.alerts || []).map(a => `
    <div style="margin-top:10px;padding:10px 12px;background:rgba(239,68,68,.08);border:1px solid rgba(239,68,68,.3);border-radius:8px;font-size:.82rem">
      <div style="color:#ef4444;font-weight:600;margin-bottom:4px">${escHtml(a.text)}</div>
      <div style="color:var(--text-secondary,#64748b)">建議：${a.suggestions.map(escHtml).join('、')}</div>
    </div>`).join('');
  return _section('🩺 經營健康度',
    `<div style="display:flex;align-items:center;gap:10px;margin-bottom:10px">
      <span style="font-size:1.4rem">${emoji}</span>
      <span style="font-size:1.05rem;font-weight:700">${label}：${h.score} 分</span>
      <span style="color:#f59e0b">${stars(Math.round(h.score/20))}</span>
    </div>
    ${dimRows}
    ${alertHtml}`
  );
}

// ── V3-4. 近 30 天趨勢（沿用簡單 SVG 折線，不新增圖表套件）──────────
function _sparkline(points, color) {
  if (!points.length) return '<div style="color:var(--text-secondary,#64748b);font-size:.8rem">尚無資料</div>';
  const w = 600, h = 120, pad = 8;
  const max = Math.max(...points, 1), min = Math.min(...points, 0);
  const range = (max - min) || 1;
  const stepX = (w - pad * 2) / Math.max(points.length - 1, 1);
  const coords = points.map((v, i) => {
    const x = pad + i * stepX;
    const y = h - pad - ((v - min) / range) * (h - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  return `<svg viewBox="0 0 ${w} ${h}" style="width:100%;height:100px;display:block">
    <polyline points="${coords.join(' ')}" fill="none" stroke="${color}" stroke-width="2"/>
  </svg>`;
}
function renderDashboardTrend30d(trend) {
  if (!trend || !trend.length) return '';
  const revenue = trend.map(d => d.revenue);
  const orders = trend.map(d => d.orders);
  const aov = trend.map(d => d.avg_order_value);
  const repeatRate = trend.map(d => d.repeat_rate || 0);
  const last = trend[trend.length - 1];
  return _section('📈 近 30 天趨勢',
    `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px">
      <div><div style="font-size:.78rem;color:var(--text-secondary,#64748b);margin-bottom:4px">營收（今日 ${_nt(last.revenue)}）</div>${_sparkline(revenue, '#10b981')}</div>
      <div><div style="font-size:.78rem;color:var(--text-secondary,#64748b);margin-bottom:4px">訂單數（今日 ${last.orders} 筆）</div>${_sparkline(orders, '#6366f1')}</div>
      <div><div style="font-size:.78rem;color:var(--text-secondary,#64748b);margin-bottom:4px">客單價（今日 ${_nt(last.avg_order_value)}）</div>${_sparkline(aov, '#818cf8')}</div>
      <div><div style="font-size:.78rem;color:var(--text-secondary,#64748b);margin-bottom:4px">回購率（今日 ${_fmtPct(last.repeat_rate)}）</div>${_sparkline(repeatRate, '#f59e0b')}</div>
    </div>`
  );
}

// ── V3-5. 轉換漏斗 V2（真正梯形 Funnel，資料來源與既有漏斗完全相同）───
// fix18-10-hotfix24-A3（需求文件三／十四／十五）：修正「送出訂單 3 人・300%」錯誤顯示。
//   - submit_order／purchase 是「次數／筆數」不是「人數」，改標「次」/「筆」，並在括號
//     附註不重複人數（unique_users）。
//   - 條形圖寬度一律 clamp 到 100%（Math.min(rate,100)），避免 300% 撐爆卡片／橫向捲動。
//     文字仍顯示真實百分比（可能 >100%），並在有此情形時加上一行說明。
//   - 底部新增 summary（若有）：使用者轉換率／訂單／訪客比／付款率，用正確命名，
//     不再全部叫「轉換率」。
function renderDashboardFunnelV2(funnel, summary, conversionV2) {
  const insufficient = funnel && !Array.isArray(funnel) && funnel.insufficient_data;
  const stages = insufficient ? funnel.stages : funnel;
  if (!stages || !stages.length || !(stages.some(s => s.count > 0))) {
    return _section('📈 轉換漏斗', `<div style="color:var(--text-secondary,#64748b);font-size:.875rem">尚無足夠的轉換事件資料</div>`);
  }
  const entryCount = stages[0].count || 1;
  const orderUnitStages = new Set(['submit_order', 'purchase']);
  let hasOverRate = false;
  const rows = stages.map(s => {
    const rawPct = entryCount > 0 ? (s.count / entryCount) * 100 : 0;
    if (rawPct > 100) hasOverRate = true;
    const widthPct = Math.min(100, Math.max(4, Math.round(rawPct))); // bar 寬度 clamp，不得超出容器
    const displayPct = Math.min(100, Math.round(rawPct)); // bar 內文字跟著 clamp 後寬度走，避免文字被裁切
    const overall = s.overall_conversion_rate !== null && s.overall_conversion_rate !== undefined ? _fmtPct(s.overall_conversion_rate) : '—'; // 真實整體佔比，可能 >100%
    const isOrderUnit = orderUnitStages.has(s.key);
    const countLabel = isOrderUnit ? `${s.count} ${s.key === 'submit_order' ? '次' : '筆'}` : `${s.count} 人`;
    const peopleNote = isOrderUnit && typeof s.unique_users === 'number'
      ? ` <span style="opacity:.75">（${s.unique_users} 人）</span>` : '';
    // R54.4／MBV2-HF1-C6.2：purchase 事件在現金訂單成立時即寫入，不等於「已收款」→ 畫面改標成交（含現金訂單成立）
    const _lbl = s.key === 'purchase' ? '成交（含現金訂單成立）' : s.label;
    return `<div style="margin-bottom:10px">
      <div style="display:flex;justify-content:space-between;align-items:baseline;font-size:.8rem;margin-bottom:4px;flex-wrap:wrap;gap:4px">
        <span style="font-weight:600">${escHtml(_lbl)}</span>
        <span style="color:var(--text-secondary,#64748b);text-align:right">${countLabel}${peopleNote} · ${overall}</span>
      </div>
      <div style="width:100%;background:transparent;overflow:hidden;box-sizing:border-box">
        <div class="db-v3-hover" style="width:min(${widthPct}%,100%);min-width:60px;max-width:100%;margin:0 auto;background:linear-gradient(90deg,#6366f1,#818cf8);height:22px;border-radius:6px;display:flex;align-items:center;justify-content:center;color:#fff;font-size:.72rem;font-weight:600;box-sizing:border-box;overflow:hidden;white-space:nowrap">${displayPct}%</div>
      </div>
    </div>`;
  }).join('');
  const warn = hasOverRate
    ? `<div style="font-size:.72rem;color:var(--text-secondary,#64748b);margin-top:4px">⚠ 事件次數／訂單數高於不重複訪客數，可能因同一人多次送出或多次下單造成。</div>`
    : '';
  let summaryHtml = '';
  if (summary && summary.rates) {
    const r = summary.rates;
    summaryHtml = `<div style="display:flex;gap:18px;flex-wrap:wrap;margin-top:14px;padding-top:12px;border-top:1px solid var(--border,#2a2d3e)">
      <div><div style="font-size:.72rem;color:var(--text-secondary,#64748b)">使用者轉換率</div><div style="font-size:1.05rem;font-weight:700">${_fmtPct(r.user_conversion_rate)}</div></div>
      <div><div style="font-size:.72rem;color:var(--text-secondary,#64748b)">每位訪客平均訂單數</div><div style="font-size:1.05rem;font-weight:700">${(r.orders_per_visitor_rate === null || r.orders_per_visitor_rate === undefined) ? '—' : (Math.round(r.orders_per_visitor_rate) / 100) + ' 筆／人'}</div></div>
      <div><div style="font-size:.72rem;color:var(--text-secondary,#64748b)">付款率</div><div style="font-size:1.05rem;font-weight:700">${_fmtPct(r.payment_rate)}</div></div>
    </div>`;
  }
  // R54.4／MBV2-HF1-C6.2：建立紀錄／有效成立／已付款分開；購買者＝有效成立訂單的下單者（同一身分口徑）
  //   PAYMENT_AUTH_CONVERSION_ASYNC_SCOPE_FIX：待付款、付款未完成、待核對、取消、退款只列在建立紀錄分類，不算購買者或成交
  const g = conversionV2 && conversionV2.global;
  if (g) {
    const rc = g.records || {};
    summaryHtml += `<div class="db-conv-v2" style="display:flex;gap:18px;flex-wrap:wrap;margin-top:12px;padding-top:12px;border-top:1px solid var(--border,#2a2d3e)">
      <div><div style="font-size:.72rem;color:var(--text-secondary,#64748b)">建立紀錄</div><div style="font-size:1.05rem;font-weight:700">${rc.count || 0} 筆</div><div class="db-conv-records" style="font-size:.7rem;color:var(--text-secondary,#64748b)">待付款 ${rc.awaiting_payment || 0}・付款未完成 ${rc.failed || 0}・待核對 ${rc.under_review || 0}・已取消 ${rc.cancelled || 0}・退款 ${rc.refund || 0}</div></div>
      <div><div style="font-size:.72rem;color:var(--text-secondary,#64748b)">有效成立訂單</div><div style="font-size:1.05rem;font-weight:700">${g.orders.count} 筆</div></div>
      <div><div style="font-size:.72rem;color:var(--text-secondary,#64748b)">已付款</div><div style="font-size:1.05rem;font-weight:700">${g.orders.paid} 筆</div><div style="font-size:.7rem;color:var(--text-secondary,#64748b)">現金待收 ${g.orders.cash_pending}・待確認收款 ${g.orders.offline_pending || 0}</div></div>
      <div><div style="font-size:.72rem;color:var(--text-secondary,#64748b)">購買者（有效成立）</div><div style="font-size:1.05rem;font-weight:700">${g.buyers.people} 人</div><div style="font-size:.7rem;color:var(--text-secondary,#64748b)">付款者 ${(g.payers && g.payers.people) || 0} 人</div></div>
      <div><div style="font-size:.72rem;color:var(--text-secondary,#64748b)">訪客→購買者（人）</div><div style="font-size:1.05rem;font-weight:700">${g.rates.visitor_to_buyer_people == null ? '—／資料不足' : g.rates.visitor_to_buyer_people + '%'}</div></div>
      <div><div style="font-size:.72rem;color:var(--text-secondary,#64748b)">每位購買者平均訂單數</div><div style="font-size:1.05rem;font-weight:700">${g.orders_per_buyer == null ? '—' : g.orders_per_buyer + ' 筆／人'}</div></div>
    </div>${g.buyers.without_visit > 0 ? `<div style="font-size:.72rem;color:var(--text-secondary,#64748b);margin-top:4px">⚠ 有 ${g.buyers.without_visit} 位購買者沒有進站事件（追蹤覆蓋限制），未計入訪客→購買者轉換率的分子。</div>` : ''}`;
  }
  return _section('📈 轉換漏斗', rows + warn + summaryHtml);
}

// ── V3-6. 商品排行 V2（🏆🥈🥉 + 🔥爆款／⭐潛力／⚠低轉換 標籤）────────
function renderDashboardProductsV2(products, tiers) {
  _dashboardProductsCache = products || [];
  tiers = tiers || { hot: [], potential: [], low_conversion: [] };
  const sortBtns = [['cart','加入最多'],['purchase','成交最多'],['abandon','放棄最多'],['rate_desc','轉換率最高'],['rate_asc','轉換率最低']];

  const byPurchase = [...(products||[])].filter(p => p.purchase_qty > 0).sort((a,b) => b.purchase_qty - a.purchase_qty).slice(0, 3);
  const medalRows = byPurchase.length ? `<div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px">
    ${byPurchase.map((p, i) => `<div class="db-v3-hover" style="background:var(--bg-card,#1a1d27);border:1px solid var(--border,#2a2d3e);border-radius:10px;padding:10px 14px;min-width:140px">
      <div style="font-size:.8rem">${['🏆 TOP 1','🥈 TOP 2','🥉 TOP 3'][i]}</div>
      <div style="font-weight:700;margin-top:4px">${escHtml(p.product_name)}</div>
      <div style="font-size:.72rem;color:var(--text-secondary,#64748b)">${p.purchase_qty} 件成交</div>
    </div>`).join('')}
  </div>` : '';

  window._dashboardProductTiers = tiers;
  return _section('🏆 商品排行 V2',
    medalRows +
    `<div style="margin-bottom:10px;display:flex;gap:6px;flex-wrap:wrap">
      ${sortBtns.map(([k,l]) => `<button onclick="sortDashboardProducts('${k}')" style="font-size:12px;padding:3px 10px;border-radius:99px;border:1px solid var(--border,#2a2d3e);background:${_dashboardProductSort===k?'#6366f1':'transparent'};color:${_dashboardProductSort===k?'#fff':'var(--text-secondary,#64748b)'};cursor:pointer">${l}</button>`).join('')}
    </div>
    <div id="db-products-table" style="overflow-x:auto"></div>`
  );
}

// ── C. 經營健康度 ───────────────────────────────────────────────
function renderDashboardHealth(h, range) {
  const isToday = range && range.preset === 'today';
  const label = isToday ? '今日經營健康度' : '區間經營健康度';
  if (!h || h.score === null || h.score === undefined) {
    const missing = (h && h.missing) || [];
    return _section('🩺 經營健康度',
      `<div style="display:flex;align-items:center;gap:10px;margin-bottom:${missing.length?'8px':'0'}">
        <span style="font-size:1.4rem">⚪</span>
        <span style="font-size:1.05rem;font-weight:700">經營健康度：資料不足</span>
      </div>
      ${missing.length ? `<div style="font-size:.78rem;color:var(--text-secondary,#64748b)">缺少：${missing.map(escHtml).join('、')}</div>` : ''}`
    );
  }
  const emoji = h.score >= 80 ? '🟢' : h.score >= 60 ? '🟡' : '🔴';
  return _section('🩺 經營健康度',
    `<div style="display:flex;align-items:center;gap:10px">
      <span style="font-size:1.4rem">${emoji}</span>
      <span style="font-size:1.05rem;font-weight:700">${label}：${h.score} 分</span>
    </div>
    ${h.missing && h.missing.length ? `<div style="font-size:.75rem;color:var(--text-secondary,#64748b);margin-top:8px">部分項目資料不足，未納入計分：${h.missing.map(escHtml).join('、')}</div>` : ''}`
  );
}

// ── B. 既有 KPI（依區間動態改標題）───────────────────────────────
function renderDashboardKpi(kpi, range) {
  if (!kpi) return '';
  const isToday = range && range.preset === 'today';
  const prefix = isToday ? '今日' : '區間';
  let html = `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px;margin-bottom:20px;width:100%">
    ${_card(prefix+'營收', _nt(kpi.revenue), '', '#10b981')}
    ${_card(prefix+'訂單', kpi.orders + ' 筆', '', '')}
    ${_card(prefix+'平均客單', _nt(kpi.avg_order_value), '', '')}
    ${_card(prefix+'已結帳', kpi.paid_orders + ' 筆', '', '#818cf8')}
    ${_card(prefix+'未結帳', kpi.unpaid_orders + ' 筆', '', kpi.unpaid_orders > 0 ? '#f59e0b' : '')}
  </div>`;

  html += _section('📅 週月營收（固定顯示目前本週／本月，不隨上方日期篩選變動）',
    `<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
      ${_card('本週營收', _nt(kpi.week_revenue), (kpi.week_orders||0) + ' 筆', '#6366f1')}
      ${_card('本月營收', _nt(kpi.month_revenue), (kpi.month_orders||0) + ' 筆', '#8b5cf6')}
    </div>`
  );

  const pmNames = {cash:'現金',card:'刷卡',linepay:'LINE Pay',jkopay:'街口支付',transfer:'轉帳',platform:'平台付款',credit_card:'信用卡'};
  const pmRows = (kpi.payment_stats||[]).map(p =>
    `<tr><td style="padding:6px 0">${pmNames[p.payment_method]||escHtml(p.payment_method)}</td>
      <td style="padding:6px 0;text-align:right">${p.count} 筆</td>
      <td style="padding:6px 0;text-align:right;color:#10b981">${_nt(p.revenue)}</td>
      <td style="padding:6px 0;text-align:right;color:var(--text-secondary,#64748b)">${_pct(p.revenue,kpi.revenue)}</td></tr>`
  ).join('');
  html += _section('💳 付款方式分析（訂單實收金額）',
    pmRows ? `<div style="overflow-x:auto"><table style="width:100%;min-width:380px;border-collapse:collapse;font-size:.875rem">
      <thead><tr style="color:var(--text-secondary,#64748b);font-size:.75rem">
        <th style="text-align:left;padding-bottom:8px">方式</th><th style="text-align:right;padding-bottom:8px">筆數</th>
        <th style="text-align:right;padding-bottom:8px">金額</th><th style="text-align:right;padding-bottom:8px">佔比</th></tr></thead>
      <tbody>${pmRows}</tbody></table></div>` : `<div style="color:var(--text-secondary,#64748b);font-size:.875rem">此區間無資料</div>`
  );

  // 熱銷商品 TOP10（沿用既有商品群組統計切換，fix18-09F）
  const _dbMode = getProductStatMode();
  const _rawTopMap = {};
  (kpi.top_products||[]).forEach(p => {
    const dname = resolveProductDisplayName(p.name, _dbMode);
    if (!_rawTopMap[dname]) _rawTopMap[dname] = { name: dname, qty: 0, revenue: 0 };
    _rawTopMap[dname].qty += Number(p.qty || 0);
    _rawTopMap[dname].revenue += Number(p.revenue || 0);
  });
  const _mergedTop = Object.values(_rawTopMap).sort((a,b) => b.qty - a.qty).slice(0, 10);
  const _modeToggle = `<div style="display:flex;gap:6px;align-items:center;margin-bottom:12px">
    <span style="font-size:12px;color:var(--text-secondary,#64748b)">統計模式：</span>
    <button onclick="setProductStatMode('group');loadDashboardV2()" style="font-size:12px;padding:3px 10px;border-radius:99px;border:1px solid var(--border,#2a2d3e);background:${_dbMode==='group'?'#6366f1':'transparent'};color:${_dbMode==='group'?'#fff':'var(--text-secondary,#64748b)'};cursor:pointer">商品群組</button>
    <button onclick="setProductStatMode('raw');loadDashboardV2()" style="font-size:12px;padding:3px 10px;border-radius:99px;border:1px solid var(--border,#2a2d3e);background:${_dbMode==='raw'?'#6366f1':'transparent'};color:${_dbMode==='raw'?'#fff':'var(--text-secondary,#64748b)'};cursor:pointer">原始商品</button>
  </div>`;
  const topRows = _mergedTop.map((p,i) =>
    `<tr><td style="padding:5px 0;color:${i<3?'#f59e0b':'inherit'}">${i+1}. ${escHtml(p.name)}</td>
      <td style="padding:5px 0;text-align:right">${p.qty} 份</td>
      <td style="padding:5px 0;text-align:right;color:#10b981">${_nt(p.revenue)}</td></tr>`
  ).join('');
  html += _section(`🏆 熱銷商品排行 TOP10（${prefix}）`,
    _modeToggle + (topRows ? `<div style="overflow-x:auto"><table style="width:100%;min-width:320px;border-collapse:collapse;font-size:.875rem">
      <thead><tr style="color:var(--text-secondary,#64748b);font-size:.75rem">
        <th style="text-align:left;padding-bottom:8px">商品</th>
        <th style="text-align:right;padding-bottom:8px">數量</th>
        <th style="text-align:right;padding-bottom:8px">營收</th></tr></thead>
      <tbody>${topRows}</tbody></table></div>` : '<div style="color:var(--text-secondary,#64748b);font-size:.875rem">此區間無資料</div>')
  );

  return html;
}

// ── D. 轉換漏斗 ─────────────────────────────────────────────────
function renderDashboardFunnel(funnel) {
  const insufficient = funnel && !Array.isArray(funnel) && funnel.insufficient_data;
  const stages = insufficient ? funnel.stages : funnel;
  if (!stages || !stages.length || !(stages.some(s => s.count > 0))) {
    return _section('📈 轉換分析', `<div style="color:var(--text-secondary,#64748b);font-size:.875rem">尚無足夠的轉換事件資料</div>`);
  }
  const orderUnitStages = new Set(['submit_order', 'purchase']);
  const maxCount = Math.max(...stages.map(s => s.count), 1);
  const rows = stages.map(s => {
    const pct = maxCount > 0 ? Math.round(s.count / maxCount * 100) : 0;
    const detail = [
      s.step_conversion_rate !== null && s.step_conversion_rate !== undefined ? `前一步 ${_fmtPct(s.step_conversion_rate)}` : null,
      `整體 ${_fmtPct(s.overall_conversion_rate)}`,
    ].filter(Boolean).join(' · ');
    const countLabel = orderUnitStages.has(s.key) ? `${s.count} ${s.key === 'submit_order' ? '次' : '筆'}` : `${s.count} 人`;
    return `<div style="margin-bottom:12px">
      <div style="display:flex;justify-content:space-between;font-size:.85rem;margin-bottom:4px;flex-wrap:wrap;gap:4px">
        <span style="font-weight:600">${escHtml(s.label)}</span>
        <span style="color:var(--text-secondary,#64748b)">${countLabel} · ${detail}</span>
      </div>
      <div style="background:var(--border,#2a2d3e);border-radius:4px;height:16px;overflow:hidden">
        <div style="width:${pct}%;background:#6366f1;height:100%;border-radius:4px;transition:width .3s"></div>
      </div>
    </div>`;
  }).join('');
  return _section('📈 轉換分析', rows);
}

// ── E. 近 5 分鐘狀態 ────────────────────────────────────────────
function renderDashboardRealtime(rt) {
  if (!rt) return '';
  return _section(`⚡ ${escHtml(rt.window || '近 5 分鐘')}狀態`,
    `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:12px">
      ${_card('目前在線', (rt.online||0) + ' 人', '近 5 分鐘', '#10b981')}
      ${_card('正在瀏覽商品', (rt.browsing_product||0) + ' 人', '', '')}
      ${_card('正在購物車', (rt.in_cart||0) + ' 人', '', '')}
      ${_card('正在付款', (rt.paying||0) + ' 人', '', '#f59e0b')}
    </div>`
  );
}

// ── F. 購物車分析 ───────────────────────────────────────────────
function renderDashboardCart(cart) {
  if (!cart || cart.insufficient_data) {
    return _section('🛒 購物車分析', `<div style="color:var(--text-secondary,#64748b);font-size:.875rem">${cart && cart.message ? escHtml(cart.message) : '尚無足夠的轉換事件資料'}</div>`);
  }
  const buckets = cart.abandon_time_buckets || {};
  const bucketMax = Math.max(...Object.values(buckets), 1);
  const bucketHtml = Object.entries(buckets).map(([label, count]) => {
    const pct = bucketMax > 0 ? Math.round(count / bucketMax * 100) : 0;
    return `<div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;font-size:.8rem">
      <span style="width:110px;color:var(--text-secondary,#64748b)">${escHtml(label)}</span>
      <div style="flex:1;background:var(--border,#2a2d3e);border-radius:4px;height:14px;overflow:hidden">
        <div style="width:${pct}%;background:#f59e0b;height:100%;border-radius:4px"></div>
      </div>
      <span style="width:26px;text-align:right">${count}</span>
    </div>`;
  }).join('');
  return _section('🛒 購物車分析（所選期間轉換口徑）',
    `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:12px;margin-bottom:16px">
      ${_cardTip('加入購物車人數', cart.add_to_cart_visitors + ' 人', '依訪客／會員身分去重，不是點擊加入購物車的總次數。', '')}
      ${_cardTip('前往結帳購物車數', (cart.checkout_carts ?? 0) + ' 個', '權威事件是 checkout_click；以購物車數（cart_id）計算，不是人數，也不含舊版 begin_checkout 事件。', '')}
      ${_card('完成購買購物車', cart.completed_carts + ' 個', '', '#10b981')}
      ${_card('未完成購物車', cart.incomplete_carts + ' 個', '', '#f59e0b')}
      ${_card('放棄率', _fmtPct(cart.abandonment_rate), '', '#ef4444')}
      ${_cardTip('預估未完成商品金額', _nt(cart.estimated_abandoned_amount), '此金額為尚未完成購物車中的商品金額；不代表實際損失營業額，也不一定包含外送費與折扣。', '')}
      ${_card('平均停留時間', formatDuration(cart.avg_dwell_seconds), '', '')}
    </div>
    <div style="font-size:.72rem;color:var(--text-secondary,#64748b);margin:-10px 0 14px 2px">👇「目前未完成商品金額」（獨立於期間篩選、依購物車快照精確計算）請見下方「📋 未完成購物車明細」區塊</div>
    <div style="font-size:.8rem;color:var(--text-secondary,#64748b);margin-bottom:8px;font-weight:600">放棄時間分布（購物車永久保留，但不代表永遠算活躍——僅分類，不刪除資料）</div>
    ${bucketHtml}`
  );
}

// ══════════════════════════════════════════════════════════════════
// fix18-10-hotfix30-B5-R5｜📋 未完成購物車明細（獨立於「所選期間」，
// 使用 GET /api/analytics/cart-abandonment，見 utils/cartSnapshot.js）
// ══════════════════════════════════════════════════════════════════
let _cartAbandonState = { status: 'all', age_bucket: 'all', identity: 'all', order_mode: 'all', page: 1, limit: 20 };
let _cartAbandonLastResult = null;

function _orderModeLabel(m) {
  return { takeout: '外帶', delivery: '外送', shipping: '宅配', dine_in: '內用' }[m] || '未知';
}
// 上方渠道篩選（pos/line_takeout/line_delivery/shipping/reservation）跟這裡的
// order_mode 篩選（takeout/delivery/shipping）是兩套不同分類，只在能明確對應時
// 才同步，避免用不精確的猜測覆蓋使用者手動選的篩選（使用者若自己在本區塊選了
// 特定模式，一律以那個選擇優先，見 loadCartAbandonment()）。
function _cartOrderModeFromChannel(ch) {
  if (ch === 'line_takeout') return 'takeout';
  if (ch === 'line_delivery') return 'delivery';
  if (ch === 'shipping') return 'shipping';
  return 'all';
}

function renderDashboardOpenCartsSection() {
  const summary = (_dashboardLastData && _dashboardLastData.cart && _dashboardLastData.cart.current_open_summary)
    || { open_carts: 0, open_amount: 0, over_24h: 0, line_identified: 0 };
  return _section('📋 未完成購物車明細',
    `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px;margin-bottom:16px">
      ${_cardTip('目前未完成購物車', summary.open_carts + ' 個', '獨立於上方日期篩選，統計最近 30 天內仍未完成的購物車（不受今天有沒有新的加入購物車事件影響）。', '#f59e0b')}
      ${_cardTip('目前未完成商品金額', _nt(summary.open_amount), '優先使用購物車快照精確計算；沒有快照的舊資料會標示「舊資料估計」。', '')}
      ${_card('超過 24 小時未完成', summary.over_24h + ' 個', '', '#ef4444')}
      ${_card('具 LINE 身分未完成', summary.line_identified + ' 個', '', '#6366f1')}
    </div>
    <div id="db-open-cart-filters">${_renderOpenCartFilters()}</div>
    <div id="db-open-cart-geo-summary" style="margin-bottom:14px"></div>
    <div id="db-open-carts-body"><div style="color:var(--text-secondary,#64748b);font-size:.82rem;padding:10px 0">載入中...</div></div>`
  );
}

// fix18-10-hotfix30-B5-R5.1-D1（Regression Cleanup）——原本這裡會另外呼叫
// GET /api/analytics/geo/cart-attribution，導致 Dashboard 初始化流程多了一支
// /api/analytics/geo/* fetch，打破既有 R5.1-C 「Dashboard 首頁固定只觸發 4 支
// lazy geo endpoint」的既有測試（見 scripts/smoke-hotfix30-b5-r5-1-c-geo-ui.js
// 「promise.all」「Lazy Load」兩組測試）。修正為：完全不再呼叫任何
// /api/analytics/geo/* API，改成直接重用 loadCartAbandonment() 已經拿到的
// rows（GET /api/analytics/cart-abandonment 這支既有 API 本來就已經在拿了，
// 不是新增呼叫），在瀏覽器端就地聚合。
//
// 已知取捨（誠實記錄，見 CHANGELOG「Known Limitations」）：
//   - GET /api/analytics/cart-abandonment 預設不包含「已完成購買」的購物車
//     （見 utils/cartSnapshot.js getOpenCartRows() / _buildRowFromCandidate()：
//     isPurchased 且未指定 includePurchased 時直接 return null）。因此這裡
//     算出來的只是「目前未完成購物車」依區域的分布，不包含完成訂單數與成交率
//     ——這兩欄故意不做在這個精簡區塊裡，避免顯示一個恆為 0、容易被誤解成
//     「這個區域成交率是 0%」的假訊號。真正含「完成訂單／成交率」的區域轉換
//     數據，既有 Geo Analytics（Analytics Center → 區域分析 → Visitor Funnel）
//     分頁本來就有完整口徑，這裡不重複做一份。
//   - 這裡的「訪客」欄位是「未完成購物車數」的近似值（1 個 cart_id 視為 1
//     筆），不是跨 cart_id 用 identity_key 去重後的真人數（那個去重版本在
//     GET /api/analytics/geo/cart-attribution，本輪刻意不在 Dashboard 首頁
///    自動呼叫它，只有未來若該端點被其他頁面明確使用者操作觸發時才會呼叫）。
function computeCartGeoSummaryFromRows(rows) {
  const groups = new Map(); // area -> { carts, checkouts, abandon, cartValue }
  rows.forEach((r) => {
    const area = r.geo_district || r.geo_city || '未知';
    if (!groups.has(area)) groups.set(area, { carts: 0, checkouts: 0, abandon: 0, cartValue: 0 });
    const g = groups.get(area);
    g.carts += 1;
    if (r.checkout_attempt_count > 0) g.checkouts += 1;
    if (r.status === 'abandoned') g.abandon += 1;
    g.cartValue += Number(r.total || 0);
  });

  const ranking = [...groups.entries()].map(([area, g]) => ({
    area, carts: g.carts, begin_checkout: g.checkouts, abandon: g.abandon, cart_value: g.cartValue,
  })).sort((a, b) => b.carts - a.carts);

  const summary = {
    cart_count: rows.length,
    begin_checkout_count: rows.filter((r) => r.checkout_attempt_count > 0).length,
    abandon_count: rows.filter((r) => r.status === 'abandoned').length,
    estimated_cart_value: rows.reduce((s, r) => s + Number(r.total || 0), 0),
  };
  const topAreas = ranking.slice(0, 5).map((a) => ({ area: a.area, carts: a.carts }));
  return { summary, ranking, topAreas };
}

// 沒有任何 fetch——純粹讀 loadCartAbandonment() 已經拿到的 rows 就地渲染。
// 容器不存在（例如頁面切走）就安靜跳過，不影響其他區塊。
function renderCartGeoSummaryFromRows(rows) {
  const wrap = document.getElementById('db-open-cart-geo-summary');
  if (!wrap) return;
  if (!rows.length) {
    wrap.innerHTML = `<div style="font-size:.8rem;color:var(--text-secondary,#64748b)">📍 未完成購物車區域分布：目前尚無足夠資料</div>`;
    return;
  }
  const { summary, ranking, topAreas } = computeCartGeoSummaryFromRows(rows);
  renderCartGeoSummary(wrap, { summary, ranking, topAreas });
}

function renderCartGeoSummary(wrap, { summary, ranking, topAreas }) {
  const topList = topAreas.map((a) =>
    `<span style="display:inline-block;margin:2px 8px 2px 0;font-size:.78rem;padding:2px 8px;border-radius:99px;background:var(--bg-secondary,#1e2130);color:var(--text-secondary,#94a3b8)">${escHtml(a.area)} ${a.carts} 個</span>`
  ).join('');

  const convRows = ranking.map((a) => `<tr>
    <td style="padding:5px 8px;font-size:12px">${escHtml(a.area)}</td>
    <td style="padding:5px 8px;font-size:12px;text-align:right">${a.carts}</td>
    <td style="padding:5px 8px;font-size:12px;text-align:right">${a.begin_checkout}</td>
    <td style="padding:5px 8px;font-size:12px;text-align:right" title="購物車金額：${escHtml(_nt(a.cart_value))}">${a.abandon}</td>
  </tr>`).join('');

  wrap.innerHTML = `
    <div style="font-size:.8rem;font-weight:700;margin-bottom:6px">📍 未完成購物車區域分布</div>
    <div style="margin-bottom:8px">${topList}</div>
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:8px;margin-bottom:10px;font-size:.75rem;color:var(--text-secondary,#64748b)">
      <div>購物車 <b style="color:var(--text-primary,#e2e8f0)">${summary.cart_count ?? 0}</b></div>
      <div>結帳中 <b style="color:var(--text-primary,#e2e8f0)">${summary.begin_checkout_count ?? 0}</b></div>
      <div>可能已放棄 <b style="color:var(--text-primary,#e2e8f0)">${summary.abandon_count ?? 0}</b></div>
      <div>金額 <b style="color:var(--text-primary,#e2e8f0)">${_nt(summary.estimated_cart_value)}</b></div>
    </div>
    <div style="font-size:.78rem;font-weight:700;margin-bottom:4px">區域購物車分布（完成訂單／成交率請見「區域分析」分頁）</div>
    <div style="overflow-x:auto">
      <table style="width:100%;min-width:400px;border-collapse:collapse;font-size:.78rem">
        <thead><tr style="color:var(--text-secondary,#64748b);text-align:left;font-size:.68rem">
          <th style="padding:5px 8px">區域</th><th style="padding:5px 8px;text-align:right">購物車</th>
          <th style="padding:5px 8px;text-align:right">前往結帳</th><th style="padding:5px 8px;text-align:right">可能已放棄</th>
        </tr></thead>
        <tbody>${convRows}</tbody>
      </table>
    </div>`;
}

function _renderOpenCartFilters() {
  const st = _cartAbandonState;
  const statusOpts = [['all', '全部'], ['active', '活躍中'], ['checkout', '結帳中'], ['abandoned', '可能已放棄']];
  const ageOpts = [['all', '全部'], ['30m', '30分內'], ['30m_1h', '30分~1時'], ['1h_24h', '1~24時'], ['1d_3d', '1~3天'], ['3d_7d', '3~7天'], ['7d_plus', '7天以上']];
  const idOpts = [['all', '全部'], ['line', 'LINE 會員'], ['visitor', '訪客']];
  const modeOpts = [['all', '全部'], ['takeout', '外帶'], ['delivery', '外送'], ['shipping', '宅配']];
  const mkBtns = (opts, cur, setter) => opts.map(([k, l]) =>
    `<button onclick="${setter}('${k}')" style="font-size:11px;padding:3px 9px;border-radius:99px;border:1px solid var(--border,#2a2d3e);background:${cur === k ? '#6366f1' : 'transparent'};color:${cur === k ? '#fff' : 'var(--text-secondary,#64748b)'};cursor:pointer;white-space:nowrap">${l}</button>`
  ).join('');
  return `<div style="display:flex;flex-wrap:wrap;gap:12px;margin-bottom:12px">
    <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center"><span style="font-size:11px;color:var(--text-secondary,#64748b)">狀態</span>${mkBtns(statusOpts, st.status, 'setOpenCartStatus')}</div>
    <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center"><span style="font-size:11px;color:var(--text-secondary,#64748b)">放置時間</span>${mkBtns(ageOpts, st.age_bucket, 'setOpenCartAgeBucket')}</div>
    <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center"><span style="font-size:11px;color:var(--text-secondary,#64748b)">身分</span>${mkBtns(idOpts, st.identity, 'setOpenCartIdentity')}</div>
    <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center"><span style="font-size:11px;color:var(--text-secondary,#64748b)">模式</span>${mkBtns(modeOpts, st.order_mode, 'setOpenCartOrderMode')}</div>
  </div>`;
}
function _refreshOpenCartFilterBar() {
  const el = document.getElementById('db-open-cart-filters');
  if (el) el.innerHTML = _renderOpenCartFilters();
}
function setOpenCartStatus(v) { _cartAbandonState.status = v; _cartAbandonState.page = 1; _refreshOpenCartFilterBar(); loadCartAbandonment(); }
function setOpenCartAgeBucket(v) { _cartAbandonState.age_bucket = v; _cartAbandonState.page = 1; _refreshOpenCartFilterBar(); loadCartAbandonment(); }
function setOpenCartIdentity(v) { _cartAbandonState.identity = v; _cartAbandonState.page = 1; _refreshOpenCartFilterBar(); loadCartAbandonment(); }
function setOpenCartOrderMode(v) { _cartAbandonState.order_mode = v; _cartAbandonState.page = 1; _refreshOpenCartFilterBar(); loadCartAbandonment(); }
function goOpenCartPage(delta) {
  const totalPages = (_cartAbandonLastResult && _cartAbandonLastResult.total_pages) || 1;
  const next = Math.min(totalPages, Math.max(1, _cartAbandonState.page + delta));
  if (next === _cartAbandonState.page) return;
  _cartAbandonState.page = next;
  loadCartAbandonment();
}

// 只有 db-open-carts-body 這個容器存在（表示「老闆儀表板」分頁已經渲染過本區塊）才會
// 實際打 API；找不到就安靜跳過，不影響 Dashboard 其他部分（例如頁面切走時的殘留呼叫）。
async function loadCartAbandonment() {
  const wrap = document.getElementById('db-open-carts-body');
  if (!wrap) return;
  const st = _cartAbandonState;
  const effectiveOrderMode = st.order_mode !== 'all' ? st.order_mode : _cartOrderModeFromChannel(dashboardChannelState);
  const params = new URLSearchParams({
    status: st.status, age_bucket: st.age_bucket, identity: st.identity,
    order_mode: effectiveOrderMode, page: String(st.page), limit: String(st.limit),
  });
  wrap.innerHTML = '<div style="color:var(--text-secondary,#64748b);font-size:.82rem;padding:10px 0">載入中...</div>';
  try {
    const res = await apiFetch('/api/analytics/cart-abandonment?' + params.toString());
    if (!res || res.status === 403) { renderDashboardOpenCartsError('無法載入未完成購物車（功能未授權）'); return; }
    const json = await res.json();
    if (!json.success) { renderDashboardOpenCartsError(json.message || '載入失敗'); return; }
    _cartAbandonLastResult = json;
    renderDashboardOpenCartsTable(json);
    // fix18-10-hotfix30-B5-R5.1-D1（Regression Cleanup）：不額外呼叫任何
    // /api/analytics/geo/* API，直接重用上面這支既有 API 已經回傳的 rows
    // 就地在瀏覽器端聚合（見 renderCartGeoSummaryFromRows() 註解）。
    renderCartGeoSummaryFromRows(json.rows || []);
  } catch (e) {
    // API 失敗只影響這個子區塊，顯示安全空狀態，不得讓整個 Dashboard 中斷。
    renderDashboardOpenCartsError((e && e.message) || '網路錯誤，請稍後再試');
  }
}
function renderDashboardOpenCartsError(msg) {
  const el = document.getElementById('db-open-carts-body');
  if (el) el.innerHTML = `<div style="color:#ef4444;font-size:.82rem;padding:10px 0">❌ ${escHtml(msg || '載入失敗')}</div>`;
}
function renderDashboardOpenCartsTable(json) {
  const el = document.getElementById('db-open-carts-body');
  if (!el) return;
  const rows = json.rows || [];
  if (!rows.length) {
    el.innerHTML = `<div style="color:var(--text-secondary,#64748b);font-size:.82rem;padding:10px 0">目前沒有符合篩選條件的未完成購物車。</div>`;
    return;
  }
  const statusLabels = { active: '活躍中', checkout: '結帳中', abandoned: '可能已放棄' };
  // fix18-10-hotfix30-B5-R5.1-D1（Cart Geo UI）——顯示規則：geo_district 有值
  // 顯示 district；沒有 district 但有 city 顯示 city；都沒有顯示「未知」。
  // 來源/精度一律用後端已經算好的中文文案（r.geo_context_label / r.geo_accuracy_label），
  // 絕不直接顯示 provider 技術名稱（如 'ipapi'）或任何原始 IP/座標。
  const geoAreaCell = (r) => {
    const area = r.geo_district || r.geo_city || '未知';
    const sourceLabel = r.geo_context_label || '無法辨識';
    const accuracyLabel = r.geo_accuracy_label || '—';
    const tip = `${sourceLabel}・${accuracyLabel}`;
    return `<span title="${escHtml(tip)}">${escHtml(area)}</span>`;
  };
  const trs = rows.map(r => {
    const customer = r.identity_type === 'line'
      ? `${escHtml(r.display_name || 'LINE 會員')}<br><span style="font-size:10px;color:var(--text-secondary,#64748b)">${escHtml(r.line_uid_masked || '')}</span>`
      : `訪客<br><span style="font-size:10px;color:var(--text-secondary,#64748b)">${escHtml(r.visitor_id_short || '')}</span>`;
    const itemNames = (r.items || []).slice(0, 3).map(i => `${i.name}×${i.qty}`).join('、');
    const itemsSummary = itemNames + ((r.items || []).length > 3 ? ` 等 ${r.items.length} 項` : '');
    const estimatedBadge = r.estimated ? '<span style="color:#f59e0b;font-size:10px;display:block">（舊資料估計）</span>' : '';
    return `<tr>
      <td style="padding:6px 8px;font-size:11px;white-space:nowrap;font-family:monospace">${escHtml(r.cart_id_short || '')}</td>
      <td style="padding:6px 8px;font-size:12px;white-space:nowrap">${customer}</td>
      <td style="padding:6px 8px;font-size:12px;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escHtml(itemsSummary)}">${escHtml(itemsSummary) || '—'}${estimatedBadge}</td>
      <td style="padding:6px 8px;font-size:12px;white-space:nowrap">${_orderModeLabel(r.order_mode)}</td>
      <td style="padding:6px 8px;font-size:12px;white-space:nowrap;max-width:100px;overflow:hidden;text-overflow:ellipsis">${escHtml(r.source || 'Direct')}</td>
      <td style="padding:6px 8px;font-size:12px;white-space:nowrap">${geoAreaCell(r)}</td>
      <td style="padding:6px 8px;font-size:12px;white-space:nowrap">${escHtml(r.last_stage || '')}</td>
      <td style="padding:6px 8px;font-size:12px;white-space:nowrap">${escHtml(r.age_label || '—')}</td>
      <td style="padding:6px 8px;font-size:12px;white-space:nowrap">${statusLabels[r.status] || escHtml(r.status || '')}</td>
      <td style="padding:6px 8px;font-size:12px;text-align:right;white-space:nowrap">${_nt(r.total)}</td>
      <td style="padding:6px 8px;font-size:12px;white-space:nowrap"><button onclick="openCartDetailModal('${String(r.cart_id).replace(/'/g, "\\'")}')" style="font-size:11px;padding:3px 8px;border-radius:6px;border:1px solid var(--border,#2a2d3e);background:transparent;color:#6366f1;cursor:pointer">查看詳情</button></td>
    </tr>`;
  }).join('');
  const totalPages = json.total_pages || 1;
  el.innerHTML = `<div style="overflow-x:auto">
    <table style="width:100%;min-width:760px;border-collapse:collapse;font-size:.8rem">
      <thead><tr style="color:var(--text-secondary,#64748b);font-size:.7rem;text-align:left">
        <th style="padding:6px 8px">購物車</th><th style="padding:6px 8px">客人</th><th style="padding:6px 8px">商品</th>
        <th style="padding:6px 8px">模式</th><th style="padding:6px 8px">來源</th><th style="padding:6px 8px">訪客區域</th><th style="padding:6px 8px">最後階段</th>
        <th style="padding:6px 8px">放置時間</th><th style="padding:6px 8px">狀態</th><th style="padding:6px 8px;text-align:right">金額</th><th style="padding:6px 8px">操作</th>
      </tr></thead>
      <tbody>${trs}</tbody>
    </table>
  </div>
  <div style="display:flex;justify-content:space-between;align-items:center;margin-top:10px;font-size:.75rem;color:var(--text-secondary,#64748b);flex-wrap:wrap;gap:8px">
    <span>共 ${json.total} 筆，第 ${json.page} / ${totalPages} 頁</span>
    <div style="display:flex;gap:6px">
      <button onclick="goOpenCartPage(-1)" ${json.page <= 1 ? 'disabled' : ''} style="padding:3px 10px;border-radius:6px;border:1px solid var(--border,#2a2d3e);background:transparent;color:var(--text-secondary,#64748b);cursor:${json.page <= 1 ? 'default' : 'pointer'};opacity:${json.page <= 1 ? '.4' : '1'}">← 上一頁</button>
      <button onclick="goOpenCartPage(1)" ${json.page >= totalPages ? 'disabled' : ''} style="padding:3px 10px;border-radius:6px;border:1px solid var(--border,#2a2d3e);background:transparent;color:var(--text-secondary,#64748b);cursor:${json.page >= totalPages ? 'default' : 'pointer'};opacity:${json.page >= totalPages ? '.4' : '1'}">下一頁 →</button>
    </div>
  </div>`;
}

// ── 購物車詳情 Modal／Drawer ─────────────────────────────────────
async function openCartDetailModal(cartId) {
  _showOpenCartModalShell();
  try {
    const res = await apiFetch('/api/analytics/cart-abandonment/' + encodeURIComponent(cartId));
    if (!res || res.status === 403) { _renderOpenCartModalError('無法載入購物車詳情（功能未授權）'); return; }
    if (res.status === 404) { _renderOpenCartModalError('找不到這個購物車（可能不存在或不屬於此店家）'); return; }
    const json = await res.json();
    if (!json.success) { _renderOpenCartModalError(json.message || '載入失敗'); return; }
    _renderOpenCartModalContent(json.cart);
  } catch (e) {
    _renderOpenCartModalError((e && e.message) || '網路錯誤，請稍後再試');
  }
}
function closeCartDetailModal() {
  const el = document.getElementById('db-cart-detail-modal');
  if (el) el.remove();
}
function _showOpenCartModalShell() {
  closeCartDetailModal(); // 避免重複點擊「查看詳情」疊出多個 modal
  const overlay = document.createElement('div');
  overlay.id = 'db-cart-detail-modal';
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9999;display:flex;align-items:flex-start;justify-content:center;padding:16px;overflow-y:auto;box-sizing:border-box';
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeCartDetailModal(); });
  overlay.innerHTML = `<div style="background:var(--bg-card,#1a1d27);border:1px solid var(--border,#2a2d3e);border-radius:14px;max-width:520px;width:100%;padding:18px;box-sizing:border-box;margin-top:24px">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="margin:0;font-size:1rem">🛒 購物車詳情</h3>
      <button onclick="closeCartDetailModal()" style="background:none;border:none;color:var(--text-secondary,#64748b);font-size:1.3rem;cursor:pointer;line-height:1;padding:0 4px">✕</button>
    </div>
    <div id="db-cart-detail-body"><div style="color:var(--text-secondary,#64748b);padding:20px 0;text-align:center">載入中...</div></div>
  </div>`;
  document.body.appendChild(overlay);
}
function _renderOpenCartModalError(msg) {
  const el = document.getElementById('db-cart-detail-body');
  if (el) el.innerHTML = `<div style="color:#ef4444;padding:12px 0;font-size:.85rem">❌ 載入失敗：${escHtml(msg || '')}</div>`;
}
function _renderOpenCartModalContent(c) {
  const el = document.getElementById('db-cart-detail-body');
  if (!el || !c) return;
  const itemsHtml = (c.items || []).map(i => `<div style="display:flex;justify-content:space-between;gap:8px;font-size:.82rem;padding:4px 0;border-bottom:1px dashed var(--border,#2a2d3e)">
    <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:65%">${escHtml(i.name)}${i.variant ? ` <span style="color:var(--text-secondary,#64748b)">(${escHtml(i.variant)})</span>` : ''} × ${i.qty}</span>
    <span style="white-space:nowrap">${_nt(i.subtotal)}</span>
  </div>`).join('') || '<div style="color:var(--text-secondary,#64748b);font-size:.8rem">（沒有商品內容）</div>';
  const timelineHtml = (c.timeline || []).map(t => `<div style="font-size:.78rem;padding:3px 0;display:flex;gap:8px">
    <span style="color:var(--text-secondary,#64748b);width:44px;flex-shrink:0">${escHtml(t.time || '')}</span>
    <span style="word-break:break-word">${escHtml(t.event_name_zh || '')}${t.detail ? `：${escHtml(t.detail)}` : ''}</span>
  </div>`).join('') || '<div style="color:var(--text-secondary,#64748b);font-size:.8rem">（沒有事件記錄）</div>';
  const customerLine = c.identity_type === 'line'
    ? `${escHtml(c.display_name || 'LINE 會員')}（${escHtml(c.line_uid_masked || '')}）`
    : `訪客 ${escHtml(c.visitor_id_short || '')}`;
  el.innerHTML = `
    <div style="font-size:.82rem;line-height:1.8;word-break:break-word">
      <div><b>客戶：</b>${customerLine}${c.other_device_cart_count ? ` <span style="color:var(--text-secondary,#64748b);font-size:.72rem">（此會員另有 ${c.other_device_cart_count} 個其他裝置購物車）</span>` : ''}</div>
      <div><b>cart_id：</b><span style="font-family:monospace">${escHtml(c.cart_id_short || '')}</span>　<b>visitor：</b>${escHtml(c.visitor_id_short || '—')}</div>
      <div><b>加入時間：</b>${escHtml(c.first_added_at || '—')}</div>
      <div><b>最後活動：</b>${escHtml(c.last_activity_at || '—')}</div>
      <div><b>來源／活動：</b>${escHtml(c.source || 'Direct')} / ${escHtml(c.campaign || '(No Campaign)')}</div>
      <div><b>訂單模式：</b>${_orderModeLabel(c.order_mode)}</div>
    </div>
    <div style="margin:12px 0 4px;font-weight:600;font-size:.85rem">商品內容 ${c.estimated ? '<span style="color:#f59e0b;font-size:.72rem;font-weight:400">（舊資料估計）</span>' : ''}</div>
    ${itemsHtml}
    <div style="margin-top:8px;font-size:.85rem;display:flex;flex-direction:column;gap:2px">
      <div style="display:flex;justify-content:space-between"><span>商品合計</span><span>${_nt(c.subtotal)}</span></div>
      <div style="display:flex;justify-content:space-between"><span>優惠折抵</span><span>-${_nt(c.discount)}</span></div>
      <div style="display:flex;justify-content:space-between"><span>外送費</span><span>${_nt(c.delivery_fee)}</span></div>
      <div style="display:flex;justify-content:space-between;font-weight:700;border-top:1px solid var(--border,#2a2d3e);padding-top:4px;margin-top:2px">
        <span>${c.estimated ? '商品估計金額' : '最終估計金額'}</span><span>${_nt(c.total)}</span>
      </div>
    </div>
    <div style="margin:14px 0 6px;font-weight:600;font-size:.85rem">事件時間軸</div>
    <div style="max-height:220px;overflow-y:auto;padding-right:4px">${timelineHtml}</div>
  `;
}

// ══════════════════════════════════════════════════════════════════
// fix18-10-hotfix30-B5-R5｜⏰ 訂單成立時段分析（GET /api/analytics/dashboard
// 既有回應新增的 order_hour_analysis / order_period_analysis 欄位）
// 用純 CSS/DIV 長條圖繪製，沒有另外建立畫布/圖表函式庫實例，因此切換
// 訂單數／營業額或日期/channel 變動時，用 outerHTML 整段換掉即可，沒有需要
// 額外清理的圖表物件或事件監聽器殘留。
// ══════════════════════════════════════════════════════════════════
let _orderHourMetric = 'orders'; // 'orders' | 'revenue'

function _pctOf(part, whole) {
  const p = Number(part) || 0, w = Number(whole) || 0;
  if (!w || !isFinite(w) || w <= 0) return 0;
  const v = Math.round((p / w) * 1000) / 10;
  return isFinite(v) ? v : 0;
}

function renderDashboardOrderHours(hourData, periodData) {
  hourData = hourData || {
    basis_label: '訂單成立時間', timezone: 'Asia/Taipei', total_orders: 0, total_revenue: 0,
    peak_hour: null, peak_period: null,
    rows: Array.from({ length: 24 }, (_, h) => ({ hour: h, label: `${String(h).padStart(2,'0')}:00–${String(h).padStart(2,'0')}:59`, orders: 0, revenue: 0, avg_order_value: 0, order_share: 0, revenue_share: 0 })),
  };
  periodData = periodData || [];
  const rows = hourData.rows || [];
  const metric = _orderHourMetric;
  const values = rows.map(r => Number(r[metric]) || 0);
  const maxVal = Math.max(...values, 1);

  const bars = rows.map(r => {
    const val = Number(r[metric]) || 0;
    let pct = maxVal > 0 ? Math.round((val / maxVal) * 100) : 0;
    if (!isFinite(pct) || pct < 0) pct = 0;
    const tip = `${r.label} ｜ 訂單數 ${r.orders} ｜ 營業額 ${_nt(r.revenue)} ｜ 平均客單 ${_nt(r.avg_order_value)} ｜ 佔比 ${_fmtPct(r.order_share)}`;
    return `<div title="${escHtml(tip)}" style="display:flex;flex-direction:column;align-items:center;gap:3px;flex:1;min-width:14px">
      <div style="width:100%;height:100px;display:flex;align-items:flex-end;background:transparent">
        <div style="width:100%;background:${metric === 'orders' ? '#6366f1' : '#10b981'};border-radius:3px 3px 0 0;height:${pct}%;min-height:${val > 0 ? '2px' : '0'}"></div>
      </div>
      <span style="font-size:8px;color:var(--text-secondary,#64748b)">${String(r.hour).padStart(2, '0')}</span>
    </div>`;
  }).join('');

  const peak = hourData.peak_hour;
  const peakPeriod = hourData.peak_period;

  const periodCards = periodData.map(p => `<div style="background:${p.is_peak ? 'rgba(245,158,11,.12)' : 'var(--bg-card,#1a1d27)'};border:1px solid ${p.is_peak ? '#f59e0b' : 'var(--border,#2a2d3e)'};border-radius:10px;padding:10px 12px;flex:1;min-width:120px;box-sizing:border-box">
    <div style="font-size:.72rem;color:var(--text-secondary,#64748b);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${p.is_peak ? '🔥 ' : ''}${escHtml(p.label)}</div>
    <div style="font-size:1rem;font-weight:700;margin-top:2px">${p.orders} 筆</div>
    <div style="font-size:.7rem;color:var(--text-secondary,#64748b)">${_nt(p.revenue)}</div>
  </div>`).join('');

  const inner = `
    <div style="font-size:.72rem;color:var(--text-secondary,#64748b);margin-bottom:12px">統計依據：${escHtml(hourData.basis_label || '訂單成立時間')}（${escHtml(hourData.timezone || 'Asia/Taipei')}）；只計算有效訂單（排除作廢／取消）</div>
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:12px;margin-bottom:16px">
      ${_card('生意最多時段', peak ? escHtml(peak.label) : '—', '', '#f59e0b')}
      ${_card('該時段訂單數', (peak ? peak.orders : 0) + ' 筆', '', '')}
      ${_card('該時段營業額', _nt(peak ? peak.revenue : 0), '', '#10b981')}
      ${_card('該時段訂單占比', peak ? _fmtPct(_pctOf(peak.orders, hourData.total_orders)) : '—', '', '')}
    </div>
    <div style="display:flex;gap:6px;margin-bottom:10px">
      <button onclick="setOrderHourMetric('orders')" style="font-size:12px;padding:3px 10px;border-radius:99px;border:1px solid var(--border,#2a2d3e);background:${metric === 'orders' ? '#6366f1' : 'transparent'};color:${metric === 'orders' ? '#fff' : 'var(--text-secondary,#64748b)'};cursor:pointer">訂單數</button>
      <button onclick="setOrderHourMetric('revenue')" style="font-size:12px;padding:3px 10px;border-radius:99px;border:1px solid var(--border,#2a2d3e);background:${metric === 'revenue' ? '#6366f1' : 'transparent'};color:${metric === 'revenue' ? '#fff' : 'var(--text-secondary,#64748b)'};cursor:pointer">營業額</button>
    </div>
    <div style="display:flex;gap:2px;align-items:flex-end;overflow-x:auto;padding-bottom:4px">${bars}</div>
    <div style="font-size:.78rem;color:var(--text-secondary,#64748b);margin:16px 0 8px;font-weight:600">🍽️ 餐飲時段摘要${peakPeriod ? `（尖峰約 ${escHtml(peakPeriod.label)}）` : ''}</div>
    <div style="display:flex;gap:10px;flex-wrap:wrap">${periodCards || '<div style="color:var(--text-secondary,#64748b);font-size:.8rem">此區間無訂單資料</div>'}</div>`;

  return `<div id="db-order-hours-section" style="background:var(--bg-card,#1a1d27);border:1px solid var(--border,#2a2d3e);border-radius:12px;padding:20px;margin-bottom:20px;width:100%;box-sizing:border-box">
    <h3 style="margin:0 0 14px;font-size:.95rem;color:var(--text-primary,#e2e8f0)">⏰ 訂單成立時段分析</h3>
    ${inner}
  </div>`;
}
function setOrderHourMetric(m) {
  _orderHourMetric = m;
  const container = document.getElementById('db-order-hours-section');
  if (container && _dashboardLastData) {
    // 整段用 outerHTML 換掉，舊的 DOM 節點（含 title tooltip）會一併被瀏覽器捨棄，
    // 不會有殘留的舊圖表節點或事件監聽器。
    container.outerHTML = renderDashboardOrderHours(_dashboardLastData.order_hour_analysis, _dashboardLastData.order_period_analysis);
  }
}

// ── G. 商品轉換排行 ─────────────────────────────────────────────
function renderDashboardProducts(products) {
  _dashboardProductsCache = products || [];
  const sortBtns = [['cart','加入最多'],['purchase','成交最多'],['abandon','放棄最多'],['rate_desc','轉換率最高'],['rate_asc','轉換率最低']];
  return _section('🏆 商品轉換排行',
    `<div style="margin-bottom:10px;display:flex;gap:6px;flex-wrap:wrap">
      ${sortBtns.map(([k,l]) => `<button onclick="sortDashboardProducts('${k}')" style="font-size:12px;padding:3px 10px;border-radius:99px;border:1px solid var(--border,#2a2d3e);background:${_dashboardProductSort===k?'#6366f1':'transparent'};color:${_dashboardProductSort===k?'#fff':'var(--text-secondary,#64748b)'};cursor:pointer">${l}</button>`).join('')}
    </div>
    <div id="db-products-table" style="overflow-x:auto"></div>`
  );
}
function sortDashboardProducts(mode) {
  _dashboardProductSort = mode;
  document.querySelectorAll('#db-body-v2 button[onclick^="sortDashboardProducts"]').forEach(b => {
    const m = (b.getAttribute('onclick')||'').match(/sortDashboardProducts\('(\w+)'\)/);
    const active = m && m[1] === mode;
    b.style.background = active ? '#6366f1' : 'transparent';
    b.style.color = active ? '#fff' : 'var(--text-secondary,#64748b)';
  });
  renderDashboardProductsTable();
}
function renderDashboardProductsTable() {
  const el = document.getElementById('db-products-table');
  if (!el) return;
  const list = [..._dashboardProductsCache];
  if (_dashboardProductSort === 'cart') list.sort((a,b) => b.cart_people - a.cart_people);
  else if (_dashboardProductSort === 'purchase') list.sort((a,b) => b.purchase_people - a.purchase_people);
  else if (_dashboardProductSort === 'abandon') list.sort((a,b) => b.not_purchased_people - a.not_purchased_people);
  // R54.4／MBV2-HF1-C6.2：轉換率排序改用人數比（metrics_v2.rates.cart_to_buyer_people）；沒有新欄位時退回舊欄位
  const _cr = (p) => (p.metrics_v2 ? p.metrics_v2.rates.cart_to_buyer_people : p.cart_to_purchase_rate);
  if (_dashboardProductSort === 'rate_desc') list.sort((a,b) => (_cr(b) ?? -1) - (_cr(a) ?? -1));
  else if (_dashboardProductSort === 'rate_asc') list.sort((a,b) => (_cr(a) ?? 999) - (_cr(b) ?? 999));

  if (!list.length) { el.innerHTML = '<div style="color:var(--text-secondary,#64748b);font-size:.875rem">此區間尚無商品轉換資料</div>'; return; }

  // fix18-10-hotfix23-C：🔥爆款／⭐潛力／⚠低轉換 標籤（來自 API 附加的 product_tiers，不重算）
  const tiers = window._dashboardProductTiers || { hot: [], potential: [], low_conversion: [] };
  const tierBadge = (pid) => {
    if (tiers.hot.includes(pid)) return '<span style="color:#ef4444">🔥爆款</span>';
    if (tiers.potential.includes(pid)) return '<span style="color:#f59e0b">⭐潛力</span>';
    if (tiers.low_conversion.includes(pid)) return '<span style="color:var(--text-secondary,#64748b)">⚠低轉換</span>';
    return '';
  };

  // H1.4.5-PRODUCT-EXPOSURE-TO-CART-RATE：internal view_product 的真實語意是「商品卡曝光」
  // （商品卡進入顧客可見畫面），不是顧客主動點擊查看商品詳情，因此「瀏覽人數」改標「曝光人數」，
  // 並在「加購人數」後面新增「曝光→加購率」（= 加購不重複人數 ÷ 曝光不重複人數 × 100%，
  // 直接使用 API 回傳的 view_to_cart_rate，前端不重算）。「加入→成交率」改成較自然的「加購→成交率」。
  // R54.4／MBV2-HF1-C6.2：人數（人）、訂單（筆）、份數分開；「加購→成交率」改為同一身分口徑的人數比
  //（加購者中成為購買者的人數 ÷ 加購人數，後端 metrics_v2），不再用「訂單筆數 ÷ 加購人數」（可能 >100%）。
  const _m = (p) => p.metrics_v2 || null;
  el.innerHTML = `<table style="width:100%;min-width:900px;border-collapse:collapse;font-size:.8rem">
    <thead><tr style="color:var(--text-secondary,#64748b);font-size:.72rem">
      <th style="text-align:left;padding-bottom:6px">商品</th><th style="text-align:left;padding-bottom:6px">分級</th>
      <th style="text-align:right;padding-bottom:6px">曝光人數</th><th style="text-align:right;padding-bottom:6px">詳情瀏覽（人）</th><th style="text-align:right;padding-bottom:6px">加購人數</th><th style="text-align:right;padding-bottom:6px">曝光→加購率<br><span style="font-weight:400">（人）</span></th><th style="text-align:right;padding-bottom:6px">加購數量</th>
      <th style="text-align:right;padding-bottom:6px">購買者（人）</th><th style="text-align:right;padding-bottom:6px">有效訂單（筆）</th><th style="text-align:right;padding-bottom:6px">成交數量</th><th style="text-align:right;padding-bottom:6px">未成交人數</th>
      <th style="text-align:right;padding-bottom:6px">加購→成交率<br><span style="font-weight:400">（人）</span></th>
    </tr></thead>
    <tbody>${list.map(p => `<tr class="db-v3-hover">
      <td style="padding:5px 0">${p.is_delisted ? `已下架商品 #${p.product_id}` : escHtml(p.product_name)}</td>
      <td style="padding:5px 0;font-size:.72rem">${tierBadge(p.product_id)}</td>
      <td style="text-align:right">${_m(p) ? _m(p).exposure.people : p.view_people}</td><td style="text-align:right">${_m(p) ? _m(p).detail_view.people : '—'}</td><td style="text-align:right">${_m(p) ? _m(p).add_to_cart.people : p.cart_people}</td><td style="text-align:right">${_m(p) ? _fmtPct(_m(p).rates.exposure_to_cart_people) : _fmtPct(p.view_to_cart_rate)}</td><td style="text-align:right">${p.cart_qty}</td>
      <td style="text-align:right">${_m(p) ? _m(p).buyers.people : '—'}</td><td style="text-align:right"${_m(p) && _m(p).records ? ` title="建立紀錄 ${_m(p).records.count} 筆（不算有效 ${_m(p).records.not_effective} 筆）"` : ''}>${_m(p) ? _m(p).orders.count : p.purchase_people}</td><td style="text-align:right">${_m(p) ? _m(p).purchase_qty : p.purchase_qty}</td><td style="text-align:right">${_m(p) ? Math.max(0, _m(p).add_to_cart.people - _m(p).buyers.carted) : p.not_purchased_people}</td>
      <td style="text-align:right">${_m(p) ? _fmtPct(_m(p).rates.cart_to_buyer_people) : '—'}</td>
    </tr>`).join('')}</tbody></table>
    <div style="font-size:.72rem;color:var(--text-secondary,#64748b);margin-top:6px">人數依同一身分口徑去重（登入前後視為同一人）；訂單以「筆」計，同一人多筆訂單只算 1 位購買者。沒有對應曝光／加購事件的購買不補造事件。曝光→加購率＝曝光過且加購的人 ÷ 曝光人數。購買者、有效訂單與成交數量只計有效成立訂單（已付款、現金待收、待店家確認收款）；待付款、付款未完成、待核對、取消、退款不算成交。</div>`;
}

// ── H. 付款流程分析 ─────────────────────────────────────────────
function renderDashboardPayments(payments) {
  const pmLabel = {cash:'現金',linepay:'LINE Pay',transfer:'轉帳',credit_card:'信用卡',platform:'平台付款'};
  const rows = (payments && payments.rows) || [];
  if (!rows.length) {
    return _section('💳 付款流程分析（開始付款 → 成功）', `<div style="color:var(--text-secondary,#64748b);font-size:.875rem">${payments && payments.note ? escHtml(payments.note) : '尚無足夠的轉換事件資料'}</div>`);
  }
  const body = rows.map(r => `<tr>
    <td style="padding:6px 0">${pmLabel[r.payment_method] || escHtml(r.payment_method)}</td>
    <td style="padding:6px 0;text-align:right">${r.started}</td>
    <td style="padding:6px 0;text-align:right;color:#10b981">${r.succeeded}</td>
    <td style="padding:6px 0;text-align:right;color:${r.failed_or_interrupted > 0 ? '#ef4444' : 'inherit'}">${Math.max(0, r.failed_or_interrupted)}</td>
    <td style="padding:6px 0;text-align:right">${_fmtPct(r.success_rate)}</td>
  </tr>`).join('');
  return _section('💳 付款流程分析（開始付款 → 成功）',
    `<div style="overflow-x:auto"><table style="width:100%;min-width:420px;border-collapse:collapse;font-size:.85rem">
      <thead><tr style="color:var(--text-secondary,#64748b);font-size:.75rem">
        <th style="text-align:left">付款方式</th><th style="text-align:right">開始付款</th><th style="text-align:right">付款成功</th><th style="text-align:right">失敗／中斷</th><th style="text-align:right">成功率</th>
      </tr></thead><tbody>${body}</tbody></table></div>
    <div style="font-size:.72rem;color:var(--text-secondary,#64748b);margin-top:8px">LINE Pay 成功只依 purchase 事件認定，不以前端 payment_started 當成交。</div>`
  );
}

// ── I. 訂單來源與廣告來源 ───────────────────────────────────────
function renderDashboardSources(sources) {
  if (!sources) return '';
  const modeNames = {dine_in:'內用',takeout:'外帶',delivery:'外送',shipping:'冷藏宅配'};
  const orderRows = (sources.order_sources||[]).map(s => {
    const modeName = modeNames[s.mode] || s.mode;
    const platLabel = s.platform ? ` (${escHtml(s.platform)})` : '';
    return `<tr><td style="padding:6px 0">${escHtml(modeName)}${platLabel}</td>
      <td style="padding:6px 0;text-align:right">${s.count} 筆</td>
      <td style="padding:6px 0;text-align:right;color:#10b981">${_nt(s.revenue)}</td></tr>`;
  }).join('');
  return _section('📦 訂單來源分析',
    orderRows ? `<div style="overflow-x:auto"><table style="width:100%;min-width:320px;border-collapse:collapse;font-size:.875rem">
      <thead><tr style="color:var(--text-secondary,#64748b);font-size:.75rem"><th style="text-align:left">來源</th><th style="text-align:right">筆數</th><th style="text-align:right">金額</th></tr></thead>
      <tbody>${orderRows}</tbody></table></div>` : '<div style="color:var(--text-secondary,#64748b);font-size:.875rem">此區間無訂單資料</div>'
  );
}

// ── V3-7. fix18-10-hotfix23-D：📣 廣告來源分析（Last Touch／First Touch）───
const SRC_LABEL = {
  facebook:'Facebook', instagram:'Instagram', threads:'Threads', google:'Google',
  line_oa:'LINE OA', direct:'直接進站', referral:'站外連結', unknown:'未知',
};
let _adsAttributionMode = 'last_touch';

function _adsSourceTableHtml(rows) {
  if (!rows || !rows.length) {
    return '<div style="color:var(--text-secondary,#64748b);font-size:.875rem">此區間無進站資料</div>';
  }
  const body = rows.map(r => `<tr class="db-v3-hover">
    <td style="padding:6px 0">${SRC_LABEL[r.source] || escHtml(r.source)}</td>
    <td style="text-align:right">${r.entry || '—'}</td>
    <td style="text-align:right">${r.view_product || '—'}</td>
    <td style="text-align:right">${r.add_to_cart || '—'}</td>
    <td style="text-align:right">${r.checkout_click || '—'}</td>
    <td style="text-align:right">${r.submit_order || '—'}</td>
    <td style="text-align:right">${r.purchase || '—'}</td>
    <td style="text-align:right">${r.conversion_rate === null || r.conversion_rate === undefined ? '—' : _fmtPct(r.conversion_rate)}</td>
    <td style="text-align:right;color:#10b981">${_nt(r.ad_revenue || 0)}</td>
  </tr>`).join('');
  // fix18-10-hotfix30-B5-R5.4-G1.6-GA4-H1.4.8（CHECKOUT-ANALYTICS-UNIFICATION）：
  // 表格只顯示一欄「前往結帳」，讀取 r.checkout_click（權威來源），不再讀取
  // 已 deprecated 的 r.begin_checkout（避免同一動作被算成兩欄或顯示錯誤事件）。
  return `<div style="overflow-x:auto"><table style="width:100%;min-width:640px;border-collapse:collapse;font-size:.8rem">
    <thead><tr style="color:var(--text-secondary,#64748b);font-size:.7rem">
      <th style="text-align:left">來源</th><th style="text-align:right">進站</th><th style="text-align:right">商品瀏覽</th>
      <th style="text-align:right">加入購物車</th><th style="text-align:right">前往結帳</th><th style="text-align:right">送出訂單</th>
      <th style="text-align:right">完成付款</th><th style="text-align:right">進站→付款</th><th style="text-align:right">廣告營收</th>
    </tr></thead><tbody>${body}</tbody></table></div>`;
}

function _adsCampaignTableHtml(rows) {
  if (!rows || !rows.length) {
    return '<div style="color:var(--text-secondary,#64748b);font-size:.875rem">此區間無活動資料</div>';
  }
  const body = rows.map(r => `<tr class="db-v3-hover">
    <td style="padding:6px 0">${escHtml(r.campaign)}</td>
    <td>${SRC_LABEL[r.source] || escHtml(r.source)}</td>
    <td style="text-align:right">${r.entry || '—'}</td>
    <td style="text-align:right">${r.view_product || '—'}</td>
    <td style="text-align:right">${r.add_to_cart || '—'}</td>
    <td style="text-align:right">${r.checkout_click || '—'}</td>
    <td style="text-align:right">${r.submit_order || '—'}</td>
    <td style="text-align:right">${r.purchase || '—'}</td>
    <td style="text-align:right">${r.conversion_rate === null || r.conversion_rate === undefined ? '—' : _fmtPct(r.conversion_rate)}</td>
    <td style="text-align:right;color:#10b981">${_nt(r.ad_revenue || 0)}</td>
  </tr>`).join('');
  // fix18-10-hotfix30-B5-R5.4-G1.6-GA4-H1.4.8：同上，讀取 r.checkout_click，
  // 欄位標籤統一顯示「前往結帳」。
  return `<div style="overflow-x:auto"><table style="width:100%;min-width:720px;border-collapse:collapse;font-size:.8rem">
    <thead><tr style="color:var(--text-secondary,#64748b);font-size:.7rem">
      <th style="text-align:left">活動名稱</th><th style="text-align:left">來源</th><th style="text-align:right">進站</th>
      <th style="text-align:right">商品瀏覽</th><th style="text-align:right">加購</th><th style="text-align:right">前往結帳</th>
      <th style="text-align:right">送出訂單</th><th style="text-align:right">完成付款</th><th style="text-align:right">轉換率</th>
      <th style="text-align:right">廣告營收</th>
    </tr></thead><tbody>${body}</tbody></table></div>`;
}

function _renderAdsAttributionBody(ads) {
  const modeData = (ads.by_mode && ads.by_mode[_adsAttributionMode]) || { sources: [], campaigns: [], revenue: 0 };
  if (_adsAttributionMode === 'first_touch' && modeData.insufficient_data) {
    return `<div style="color:var(--text-secondary,#64748b);font-size:.875rem;margin-bottom:14px">${escHtml(modeData.message || 'First Touch 資料自 Hotfix23-D 上線後開始累積')}</div>`;
  }
  return `
    <div style="font-size:.85rem;font-weight:600;margin:14px 0 8px">來源漏斗</div>
    ${_adsSourceTableHtml(modeData.sources)}
    <div style="font-size:.85rem;font-weight:600;margin:18px 0 8px">Campaign 明細</div>
    ${_adsCampaignTableHtml(modeData.campaigns)}
  `;
}

function setAdsAttributionMode(mode) {
  _adsAttributionMode = mode;
  const ads = window._dashboardAdsAttribution;
  if (!ads) return;
  document.querySelectorAll('.ads-touch-toggle-btn').forEach(b => {
    const active = b.dataset.mode === mode;
    b.style.background = active ? '#6366f1' : 'transparent';
    b.style.color = active ? '#fff' : 'var(--text-secondary,#64748b)';
  });
  const body = document.getElementById('db-ads-attribution-body');
  if (body) body.innerHTML = _renderAdsAttributionBody(ads);
}

function renderDashboardAdsAttribution(ads) {
  if (!ads) return '';
  window._dashboardAdsAttribution = ads;
  _adsAttributionMode = 'last_touch'; // 每次重新載入 Dashboard（換日期區間）都重置回預設模式

  const toggle = `<div style="display:flex;gap:6px;margin-bottom:10px">
    <button class="ads-touch-toggle-btn" data-mode="last_touch" onclick="setAdsAttributionMode('last_touch')"
      style="font-size:12px;padding:4px 12px;border-radius:99px;border:1px solid var(--border,#2a2d3e);background:#6366f1;color:#fff;cursor:pointer">最終來源 Last Touch</button>
    <button class="ads-touch-toggle-btn" data-mode="first_touch" onclick="setAdsAttributionMode('first_touch')"
      style="font-size:12px;padding:4px 12px;border-radius:99px;border:1px solid var(--border,#2a2d3e);background:transparent;color:var(--text-secondary,#64748b);cursor:pointer">首次來源 First Touch</button>
  </div>`;

  const roasCard = _section('💰 廣告成效',
    `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:12px">
      ${_card('廣告花費', '尚未串接', '', '')}
      ${_card('廣告營收（Last Touch）', _nt(ads.revenue.last_touch), '', '#10b981')}
      ${_card('廣告營收（First Touch）', ads.first_touch_available ? _nt(ads.revenue.first_touch) : '—', '', '#10b981')}
      ${_card('ROAS', '尚未串接廣告花費', '', '')}
    </div>
    <div style="font-size:.72rem;color:var(--text-secondary,#64748b);margin-top:10px">廣告營收只計算 purchase 事件對應的真實訂單金額，不包含預估營收或購物車估算金額。</div>`
  );

  return _section('📣 廣告來源分析',
    toggle + `<div id="db-ads-attribution-body">${_renderAdsAttributionBody(ads)}</div>`
  ) + roasCard;
}

// ── fix18-10-hotfix23-E：👤 LINE 會員轉換 × 🧭 顧客旅程漏斗 ─────────────────
function renderDashboardLineMemberFunnel(f) {
  if (!f || f.insufficient_data || !f.stages || !f.stages.length) {
    return _section('🧭 顧客旅程（LINE 會員轉換）', `<div style="color:var(--text-secondary,#64748b);font-size:.875rem">${(f && f.message) || '尚無足夠的 LINE 會員轉換資料'}</div>`);
  }
  const rows = f.stages.map(s => `
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
      <div style="width:100px;font-size:.78rem;color:var(--text-secondary,#64748b)">${s.label}</div>
      <div style="flex:1;background:var(--bg-hover,#232734);border-radius:6px;overflow:hidden;height:20px">
        <div style="height:100%;background:#06C755;width:${Math.max(2, s.overall_conversion_rate || 0)}%"></div>
      </div>
      <div style="width:110px;text-align:right;font-size:.8rem">${s.count}${s.step_conversion_rate!=null?` <span style="color:var(--text-secondary,#64748b)">(${s.step_conversion_rate}%)</span>`:''}</div>
    </div>`).join('');
  const rev = f.revenue || {};
  return _section('🧭 顧客旅程（LINE 會員轉換）',
    rows + `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:12px;margin-top:14px">
      ${_card('LINE 會員營收', _nt(rev.member_revenue), '', '#06C755')}
      ${_card('非會員營收', _nt(rev.non_member_revenue), '', '')}
      ${_card('首購營收', _nt(rev.first_purchase_revenue), '', '#10b981')}
      ${_card('回購營收', _nt(rev.repeat_purchase_revenue), '', '#10b981')}
    </div>`);
}

// ── fix18-10-hotfix23-E：會員生命週期 KPI ───────────────────────────────
function renderDashboardLineCrmKpi(k) {
  if (!k || k.insufficient_data) {
    return _section('👤 LINE 會員轉換', `<div style="color:var(--text-secondary,#64748b);font-size:.875rem">尚無足夠的 LINE 會員資料</div>`);
  }
  return _section('👤 LINE 會員轉換',
    `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:12px">
      ${_card('會員總數', k.total_members, '', '')}
      ${_card('好友數', k.friends, '', '#06C755')}
      ${_card('封鎖數', k.blocked, '', '#ef4444')}
      ${_card('登入會員', k.logged_in_members, '', '')}
      ${_card('首次購買會員', k.first_buyers, '', '#10b981')}
      ${_card('回購會員', k.repeat_buyers, '', '#10b981')}
      ${_card('會員營收', _nt(k.member_revenue), '', '#06C755')}
      ${_card('平均會員客單', _nt(k.avg_member_order_value), '', '')}
      ${_card('平均回購天數', k.avg_repeat_days != null ? k.avg_repeat_days + ' 天' : '資料不足', '', '')}
      ${_card('平均 LTV', _nt(k.avg_ltv), '', '')}
    </div>`);
}

// ── fix18-10-hotfix23-E：💚 LINE CRM 健康度（純規則式，不呼叫 AI）────────────
function renderDashboardLineCrmHealth(h) {
  if (!h || h.insufficient_data) {
    return _section('💚 LINE CRM 健康度', `<div style="color:var(--text-secondary,#64748b);font-size:.875rem">${(h && h.message) || '資料不足'}</div>`);
  }
  const stars = '★★★★★'.slice(0, h.stars) + '☆☆☆☆☆'.slice(0, 5 - h.stars);
  const breakdown = (h.breakdown || []).map(b => `
    <div style="display:flex;justify-content:space-between;font-size:.8rem;padding:4px 0;border-bottom:1px solid var(--border,#2a2d3e)">
      <span>${b.label}（${b.value}%）</span><span>${b.score} / ${b.max}</span>
    </div>`).join('');
  const suggestions = (h.suggestions || []).map(s => `<li style="margin-bottom:4px">${s}</li>`).join('');
  return _section('💚 LINE CRM 健康度',
    `<div style="font-size:1.6rem;font-weight:700;margin-bottom:4px">${h.score} 分　<span style="color:#f59e0b">${stars}</span></div>
     ${breakdown}
     ${suggestions ? `<h4 style="margin:14px 0 6px;font-size:.85rem">📋 LINE CRM 建議</h4><ul style="margin:0;padding-left:18px;font-size:.8rem">${suggestions}</ul>` : ''}`);
}

// fix18-10-hotfix30-B（需求文件第三、四點）：🚦 取餐方式衝突（沿用既有 Dashboard V2
// 版面元件 _card()/_section()，Dark Theme 沿用既有 CSS 變數，不新增樣式系統）
function renderDashboardFulfillmentConflicts(fc, recs) {
  if (!fc || fc.insufficient_data) {
    return _section('🚦 取餐方式衝突', `<div style="color:var(--text-secondary,#64748b);font-size:.875rem">目前沒有取餐方式衝突資料。</div>`);
  }
  const kpis = `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:12px">
    ${_card('發生衝突', (fc.total_conflicts||0) + ' 次', '', '#f59e0b')}
    ${_card('受影響購物車', (fc.affected_carts||0) + ' 個', '', '#f59e0b')}
    ${_card('已成交', (fc.resolved_carts||0) + ' 個', '', '#10b981')}
    ${_card('未成交', (fc.unresolved_carts||0) + ' 個', '', '#ef4444')}
    ${_card('衝突後成交率', _fmtPct(fc.conversion_rate), '', '#6366f1')}
  </div>`;
  const productRows = (fc.top_products||[]).map((p,i) =>
    `<tr><td style="padding:5px 0">${i+1}. ${escHtml(p.product_name)}</td>
      <td style="padding:5px 0;text-align:right">${p.count} 次</td></tr>`
  ).join('');
  const reasonRows = (fc.top_reasons||[]).map((r,i) =>
    `<tr><td style="padding:5px 0">${i+1}. ${escHtml(r.reason)}</td>
      <td style="padding:5px 0;text-align:right">${r.count} 次</td></tr>`
  ).join('');
  const productsBlock = `<h4 style="margin:14px 0 6px;font-size:.85rem">🍱 最常造成衝突商品</h4>` +
    (productRows ? `<div style="overflow-x:auto"><table style="width:100%;min-width:260px;border-collapse:collapse;font-size:.875rem">
      <thead><tr style="color:var(--text-secondary,#64748b);font-size:.75rem">
        <th style="text-align:left;padding-bottom:6px">商品</th>
        <th style="text-align:right;padding-bottom:6px">次數</th></tr></thead>
      <tbody>${productRows}</tbody></table></div>`
      : `<div style="color:var(--text-secondary,#64748b);font-size:.8rem">目前沒有取餐方式衝突資料。</div>`);
  const reasonsBlock = `<h4 style="margin:14px 0 6px;font-size:.85rem">📋 衝突原因排行</h4>` +
    (reasonRows ? `<div style="overflow-x:auto"><table style="width:100%;min-width:260px;border-collapse:collapse;font-size:.875rem">
      <thead><tr style="color:var(--text-secondary,#64748b);font-size:.75rem">
        <th style="text-align:left;padding-bottom:6px">原因</th>
        <th style="text-align:right;padding-bottom:6px">次數</th></tr></thead>
      <tbody>${reasonRows}</tbody></table></div>`
      : `<div style="color:var(--text-secondary,#64748b);font-size:.8rem">目前沒有取餐方式衝突資料。</div>`);
  const recsBlock = (recs && recs.length)
    ? `<h4 style="margin:14px 0 6px;font-size:.85rem">💡 建議</h4><ul style="margin:0;padding-left:18px;font-size:.8rem">${recs.map(r=>`<li style="margin-bottom:4px">${escHtml(r.message)}</li>`).join('')}</ul>`
    : '';
  return _section('🚦 取餐方式衝突', kpis + productsBlock + reasonsBlock + recsBlock);
}

function renderDashboardRepeatCustomers(rc) {
  if (!rc || !rc.identifiable_customers) {
    return _section('🔁 回購分析', '<div style="color:var(--text-secondary,#64748b);font-size:.875rem">此區間尚無可辨識顧客資料（需有電話的已完成訂單）</div>');
  }
  return _section('🔁 回購分析',
    `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:12px">
      ${_card('新客人數', rc.new_customers + ' 人', '', '')}
      ${_card('回購客人數', rc.repeat_customers + ' 人', '', '#10b981')}
      ${_card('新客占比', _fmtPct(rc.new_ratio), '', '')}
      ${_card('回購占比', _fmtPct(rc.repeat_ratio), '', '#6366f1')}
      ${_card('平均回購天數', rc.avg_repeat_days !== null && rc.avg_repeat_days !== undefined ? rc.avg_repeat_days + ' 天' : '—', '', '')}
      ${_card('可辨識顧客數', rc.identifiable_customers + ' 人', '', '')}
    </div>
    <div style="font-size:.72rem;color:var(--text-secondary,#64748b);margin-top:10px">同一天多筆訂單視為「同日加購」，已從回購天數計算中排除，避免高估回購頻率；沒有電話的訂單不納入分母。</div>`
  );
}

// ── K. 未完成訂單分析 ───────────────────────────────────────────
function renderDashboardIncomplete(inc) {
  if (!inc) return '';
  return _section('⏳ 未完成訂單分析',
    `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:12px">
      ${_card('購物車未結帳', inc.cart_not_checked_out + ' 個', '', '#f59e0b')}
      ${_card('填單未送出', inc.checkout_not_submitted + ' 個', '', '#f59e0b')}
      ${_card('已送單等待付款', inc.awaiting_payment + ' 筆', '', '#f59e0b')}
      ${_card('LINE Pay 中斷', inc.linepay_interrupted + ' 筆', '', '#ef4444')}
      ${_card('待確認宅配訂單', inc.pending_shipping_confirmation + ' 筆', '', '#8b5cf6')}
    </div>`
  );
}

// ── L. 規則式經營建議 ───────────────────────────────────────────
function renderDashboardRecommendations(recs) {
  if (!recs || !recs.length) {
    return _section('🤖 經營建議', '<div style="color:var(--text-secondary,#64748b);font-size:.875rem">目前資料不足，累積更多訪客與訂單後將提供建議。</div>');
  }
  const items = recs.map(r => `<li style="margin-bottom:10px;font-size:.85rem;line-height:1.5"><b>${escHtml(r.metric)}。</b>${escHtml(r.text)}</li>`).join('');
  return _section('🤖 經營建議', `<ul style="margin:0;padding-left:18px">${items}</ul>`);
}

/** 載入目前店家資訊 + 授權，呼叫 /api/store-me */
async function loadCurrentStore() {
  try {
    const res  = await apiFetch('/api/store-me');
    if (!res || typeof res.json !== 'function') return;
    const data = await res.json();
    if (data && data.success && data.data) {
      window.currentStore    = data.data;
      window.currentFeatures = data.data.features || {};
      applyFeatureGateUI();
      updateTopbarStoreInfo(); // fix16b: 更新右上角店家資訊
    }
  } catch(e) { console.error('[FeatureGate] loadCurrentStore:', e.message); }
}

/** fix16b: 更新右上角店家資訊列 */
function updateTopbarStoreInfo() {
  const store = window.currentStore;
  if (!store) return;
  const el = document.getElementById('topbar-store-info');
  if (el) {
    el.innerHTML =
      `<span style="font-weight:700;color:var(--text-primary,#e2e8f0)">${escHtml(store.store_name || '')}</span>` +
      `<span style="font-size:.7rem;color:var(--text-secondary,#94a3b8);margin-left:4px">${escHtml(store.store_id || '')}</span>` +
      `<span style="font-size:.7rem;background:#312e81;color:#a5b4fc;padding:1px 6px;border-radius:99px;margin-left:4px">${(store.plan||'').toUpperCase()}</span>`;
  }
}

function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

/** 依授權隱藏 / 顯示 UI 元素（fix16 更新）*/
function applyFeatureGateUI() {
  const f = window.currentFeatures || {};

  // ── 主選單 ──────────────────────────────────────────────
  // 庫存
  const invNav = document.querySelector('button[data-page="inventory"]');
  if (invNav) invNav.style.display = f.inventory ? '' : 'none';

  // fix16: 報表分析（主選單）
  const reportsNav = document.getElementById('nav-btn-reports');
  if (reportsNav) reportsNav.style.display = f.reports !== false ? '' : 'none';

  // fix18-10-hotfix24-A：POS Analytics V2（營運分析）—— 沿用既有 reports 權限，
  // 不新增第二套權限旗標；未授權時左側入口直接隱藏（不能靠切 hash/page name 繞過，
  // 真正的資料保護仍在後端 requireStore + /api/analytics/dashboard，這裡只是 UX）。
  const analyticsV2Nav = document.getElementById('nav-btn-analytics_v2');
  if (analyticsV2Nav) analyticsV2Nav.style.display = f.reports !== false ? '' : 'none';

  // ── 設定 Tab ────────────────────────────────────────────
  // LINE 營業
  const lineBizBtn = document.getElementById('tab-btn-line_biz');
  if (lineBizBtn) lineBizBtn.style.display = f.line_order ? '' : 'none';

  // LINE 點餐入口（永遠顯示）
  const lineEntryBtn = document.getElementById('tab-btn-line_entry');
  if (lineEntryBtn) lineEntryBtn.style.display = '';

  // LINE 商品管理 nav（v1）
  initLineProductsNav();
  if (typeof ppaInitNav === 'function') ppaInitNav();

  // fix18-05: 優惠券管理（coupon feature gate）
  const couponNavBtn = document.getElementById('nav-btn-coupons');
  if (couponNavBtn) couponNavBtn.style.display = f.coupon ? '' : 'none';

  // AI Marketing Center（Phase 1 MVP，feature gate，預設關閉）
  const aiMarketingNavBtn = document.getElementById('nav-btn-ai-marketing');
  if (aiMarketingNavBtn) aiMarketingNavBtn.style.display = f.ai_marketing ? '' : 'none';

  // 外送平台
  const platformBtn = document.querySelector('button[data-stab="platform"]');
  if (platformBtn) platformBtn.style.display = f.delivery ? '' : 'none';

  // fix16k: 付款方式 Tab 由 payment_methods feature 控制（預設 true，所有方案均開啟）
  const paymentTabBtn = document.querySelector('button[data-stab="payment"]');
  if (paymentTabBtn) paymentTabBtn.style.display = f.payment_methods !== false ? '' : 'none';

  // 金流 API Tab — payment_api gate（Pro/Premium 才可見）
  const gatewayBtn = document.getElementById('tab-btn-gateway');
  if (gatewayBtn) gatewayBtn.style.display = f.payment_api ? '' : 'none';

  // ── 訂單頁 ──────────────────────────────────────────────
  // 外送報表 Tab
  const delivTab = document.querySelector('button[data-tab="delivery"]');
  if (delivTab) delivTab.style.display = f.delivery ? '' : 'none';

  // ── 點餐頁 ──────────────────────────────────────────────
  // 外送模式按鈕
  const delivMode = document.querySelector('.mode-btn[data-mode="delivery"]');
  if (delivMode) delivMode.style.display = f.delivery ? '' : 'none';
}

// ── LINE 點餐入口 Tab 渲染 ─────────────────────────────────
function loadLineEntryPage() {
  renderLineOrderPageModeCard();
  renderPopupPickupToggleCard();
  renderLineOrderEntry();
  renderShippingEntry();
}

// ══════════════════════════════════════════════════════════════════
// H1.4.11｜LINE 點餐頁模式設定（需求文件四）
// 放在「LINE 點餐入口」頁籤、LINE 點餐網址卡片上方，管「入口／點餐頁呈現方式」，
// 不放在「LINE 營業」（那裡管的是營業開關/時間/預訂，兩者分工，見需求文件四）。
// 沿用既有 settings 的 loadSettings()/PUT /api/settings 架構，不新增第二套設定
// 系統；儲存後不改變 LINE 點餐網址或 QR Code（renderLineOrderEntry() 完全獨立）。
// ══════════════════════════════════════════════════════════════════
const LINE_ORDER_PAGE_MODES = [
  {
    value: 'combined_checkout',
    title: '合併點餐｜結帳時選擇',
    desc: '外帶與外送共用商品頁，商品頁可查看兩種服務狀態，顧客於結帳時正式選擇取餐方式。',
  },
  {
    value: 'fulfillment_switcher',
    title: '取餐切換｜商品頁先選擇',
    desc: '商品頁可直接切換外送或外帶，選擇結果會帶入結帳，結帳前仍可更改。',
  },
];

async function renderLineOrderPageModeCard() {
  const container = document.getElementById('lineEntryModeContent');
  if (!container) return;
  await loadSettings().catch(() => {});
  const hasLine = hasFeature('line_order');
  if (!hasLine) {
    container.innerHTML = '<p style="color:var(--text-secondary,#64748b);font-size:.875rem">需先啟用 LINE 點餐功能才能設定點餐頁模式。</p>';
    return;
  }
  // 既有店家沒有此設定值時，前端顯示同樣以 'combined_checkout' 為 fallback，
  // 與 GET /api/line-orders/shop（routes/line-orders.js）給顧客端的 fallback 一致。
  const current = settings.line_order_page_mode === 'fulfillment_switcher' ? 'fulfillment_switcher' : 'combined_checkout';
  container.innerHTML = `
    <p class="settings-hint" style="margin-top:-4px;margin-bottom:14px">兩種模式的商品頁都會顯示外送／外帶雙圖塊，差異只在圖塊的操作意義（詳見下方說明）。切換模式不會改變 LINE 點餐網址或 QR Code。</p>
    <div id="lineOrderPageModeCards" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin-bottom:14px">
      ${LINE_ORDER_PAGE_MODES.map(m => `
        <label class="lopm-card${m.value === current ? ' lopm-active' : ''}" data-mode="${m.value}"
          style="display:block;cursor:pointer;padding:14px;border-radius:10px;border:2px solid ${m.value === current ? 'var(--g,#06C755)' : 'var(--bd,#e2e8f0)'};background:${m.value === current ? 'rgba(6,199,85,.08)' : 'rgba(0,0,0,.15)'};transition:.15s">
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">
            <input type="radio" name="lineOrderPageMode" value="${m.value}" ${m.value === current ? 'checked' : ''} onchange="onLineOrderPageModeCardChange(this)">
            <strong style="font-size:.9rem">${m.title}</strong>
          </div>
          <div style="font-size:.8rem;color:var(--text-secondary,#64748b);line-height:1.5">${m.desc}</div>
        </label>
      `).join('')}
    </div>
    <div style="display:flex;align-items:center;gap:10px">
      <button class="btn-primary" id="lopmSaveBtn" onclick="saveLineOrderPageMode()">💾 儲存設定</button>
      <span id="lopmCurrentLabel" style="font-size:.8rem;color:var(--text-secondary,#64748b)">目前已儲存：${LINE_ORDER_PAGE_MODES.find(m => m.value === current).title}</span>
    </div>
    <div id="lineOrderAddModeBox" style="margin-top:22px;padding-top:16px;border-top:1px dashed var(--bd,#e2e8f0)">載入中...</div>`;
  renderLineOrderAddModeBox();
}

// ══════════════════════════════════════════════════════════════════
// R54.4／MBV2-HF1-C6.2：商品加購方式（獨立設定 line_order_add_mode；不混入上方頁面模式列舉）
//   - 按店別儲存（settings 表 store_id+key；沿用 PUT /api/settings 與既有權限）
//   - 讀取失敗：不顯示可儲存的選項（避免把預設值誤存回去）；沒有設定鍵：顯示相容預設「快速點餐」
//   - UNIFIED_ADD_MODE：同一個值同時套用 LINE 點餐、冷藏宅配、快閃取餐（儲存一次，三個通路一起採用）；
//     不另設宅配／快閃的設定鍵；不改變 LINE 點餐網址或 QR Code
// ══════════════════════════════════════════════════════════════════
const LINE_ORDER_ADD_MODES = [
  { value: 'quick_add', title: '快速點餐', desc: '點商品卡「＋」直接加入購物車。（僅一般 LINE 點餐：有本人補貨登記時，一次補足尚待購買的份數；冷藏宅配、快閃取餐沒有補貨登記流程。）' },
  { value: 'detail_first', title: '先看商品再加購（建議）', desc: '商品卡「＋」、圖片或名稱都先開啟商品照片／詳情，顧客選好份數後按「加入購物車 N 份」才加入。' },
];
async function renderLineOrderAddModeBox() {
  const box = document.getElementById('lineOrderAddModeBox');
  if (!box) return;
  let stored = null, loadOk = false;
  try {
    const res = await apiFetch('/api/settings');
    const json = await res.json();
    if (json && json.success && json.data) { loadOk = true; stored = json.data.line_order_add_mode; settings = json.data; }
  } catch (e) { loadOk = false; }
  if (!document.getElementById('lineOrderAddModeBox')) return;
  if (!loadOk) {
    box.innerHTML = `<h4 style="margin:0 0 8px">🛒 商品加購方式</h4>
      <p id="loamLoadError" style="color:var(--danger,#ef4444);font-size:.85rem">目前無法讀取此設定。顧客頁面會沿用相容預設「快速點餐」。請重新整理後再修改，避免誤存。</p>
      <button class="btn-secondary" onclick="renderLineOrderAddModeBox()">重新讀取</button>`;
    return;
  }
  const current = stored === 'detail_first' ? 'detail_first' : 'quick_add';
  const isDefault = !(stored === 'detail_first' || stored === 'quick_add');
  box.innerHTML = `<h4 style="margin:0 0 6px">🛒 商品加購方式</h4>
    <p class="settings-hint" style="margin:0 0 12px">與上方「LINE 點餐頁模式」分開設定，適用於 LINE 點餐、冷藏宅配及快閃取餐；儲存後三個通路套用同一加購方式，不會改變點餐網址或 QR Code。</p>
    <div id="lineOrderAddModeCards" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin-bottom:12px">
      ${LINE_ORDER_ADD_MODES.map(m => `
        <label class="loam-card" data-mode="${m.value}" style="display:block;cursor:pointer;padding:14px;border-radius:10px;border:2px solid ${m.value === current ? 'var(--g,#06C755)' : 'var(--bd,#e2e8f0)'};background:${m.value === current ? 'rgba(6,199,85,.08)' : 'rgba(0,0,0,.15)'}">
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">
            <input type="radio" name="lineOrderAddMode" value="${m.value}" ${m.value === current ? 'checked' : ''}>
            <strong style="font-size:.9rem">${m.title}</strong>
          </div>
          <div style="font-size:.8rem;color:var(--text-secondary,#64748b);line-height:1.5">${m.desc}</div>
        </label>`).join('')}
    </div>
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
      <button class="btn-primary" id="loamSaveBtn" onclick="saveLineOrderAddMode()">💾 儲存加購方式</button>
      <span id="loamCurrentLabel" style="font-size:.8rem;color:var(--text-secondary,#64748b)">目前已儲存：${LINE_ORDER_ADD_MODES.find(m => m.value === current).title.replace('（建議）', '')}${isDefault ? '（尚未設定，沿用相容預設）' : ''}</span>
      <span id="loamResult" role="status" style="font-size:.8rem"></span>
    </div>`;
}
async function saveLineOrderAddMode() {
  const checked = document.querySelector('input[name="lineOrderAddMode"]:checked');
  if (!checked) return;
  const btn = document.getElementById('loamSaveBtn');
  const out = document.getElementById('loamResult');
  if (btn) { btn.disabled = true; btn.textContent = '儲存中...'; }
  if (out) { out.textContent = ''; out.style.color = ''; }
  try {
    const res = await apiFetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ line_order_add_mode: checked.value }) });
    const json = await res.json().catch(() => ({}));
    if (json && json.success) {
      settings = json.data || settings;
      showToast('商品加購方式已儲存', 'success');
      await renderLineOrderAddModeBox();
      const o2 = document.getElementById('loamResult'); if (o2) { o2.textContent = '✅ 已儲存'; o2.style.color = 'var(--success,#10b981)'; }
    } else {
      const msg = (json && json.message) || '儲存失敗';
      showToast(msg, 'error');
      if (out) { out.textContent = '❌ ' + msg + '（設定未變更）'; out.style.color = 'var(--danger,#ef4444)'; }
    }
  } catch (e) {
    showToast('網路錯誤，儲存失敗', 'error');
    if (out) { out.textContent = '❌ 網路錯誤，設定未變更'; out.style.color = 'var(--danger,#ef4444)'; }
  } finally {
    const b2 = document.getElementById('loamSaveBtn');
    if (b2) { b2.disabled = false; b2.textContent = '💾 儲存加購方式'; }
  }
}

function onLineOrderPageModeCardChange(radioEl) {
  document.querySelectorAll('#lineOrderPageModeCards .lopm-card').forEach(card => {
    const isSel = card.getAttribute('data-mode') === radioEl.value;
    card.style.borderColor = isSel ? 'var(--g,#06C755)' : 'var(--bd,#e2e8f0)';
    card.style.background = isSel ? 'rgba(6,199,85,.08)' : 'rgba(0,0,0,.15)';
    card.classList.toggle('lopm-active', isSel);
  });
}

async function saveLineOrderPageMode() {
  const checked = document.querySelector('input[name="lineOrderPageMode"]:checked');
  if (!checked) return;
  const mode = checked.value;
  const btn = document.getElementById('lopmSaveBtn');
  if (btn) { btn.disabled = true; btn.textContent = '儲存中...'; }
  try {
    const res = await apiFetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ line_order_page_mode: mode }),
    });
    const json = await res.json();
    if (json.success) {
      settings = json.data;
      showToast('LINE 點餐頁模式已儲存', 'success');
      renderLineOrderPageModeCard();
    } else {
      showToast(json.message || '儲存失敗', 'error');
    }
  } catch (e) {
    showToast('網路錯誤，儲存失敗', 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '💾 儲存設定'; }
  }
}

// ── 🚐 快閃取餐總開關（H1.4.12 Phase 3C：補上 Phase 2 已存在但沒有 UI 的
//    popup_pickup_enabled 控制項，讓「前往開啟」按鈕有真正的目的地）─────
async function renderPopupPickupToggleCard() {
  const container = document.getElementById('ppaEnabledContent');
  if (!container) return;
  await loadSettings().catch(() => {});
  const hasLine = typeof hasFeature === 'function' && hasFeature('line_order');
  if (!hasLine) {
    container.innerHTML = '<p style="color:var(--text-secondary,#64748b);font-size:.875rem">需先啟用 LINE 點餐功能才能設定快閃取餐總開關。</p>';
    return;
  }
  const enabled = settings.popup_pickup_enabled === '1' || settings.popup_pickup_enabled === 1 || settings.popup_pickup_enabled === true;
  container.innerHTML = '';
  const statusLine = document.createElement('p');
  statusLine.className = 'settings-hint';
  statusLine.style.cssText = 'margin-top:-4px;margin-bottom:12px';
  statusLine.textContent = '目前狀態：' + (enabled ? '已開啟' : '已關閉') + '。關閉後所有快閃公開入口及結帳將不可使用，既有活動／地點／場次資料不會刪除。';
  container.appendChild(statusLine);
  const btn = document.createElement('button');
  btn.className = enabled ? 'btn-secondary' : 'btn-primary';
  btn.id = 'ppaEnabledToggleBtn';
  btn.textContent = enabled ? '關閉快閃取餐' : '開啟快閃取餐';
  btn.addEventListener('click', () => savePopupPickupEnabled(!enabled));
  container.appendChild(btn);
}

let _ppaEnabledSaving = false;
async function savePopupPickupEnabled(nextValue) {
  if (_ppaEnabledSaving) return;
  const confirmMsg = nextValue
    ? '確定要開啟快閃取餐嗎？開啟後顧客可透過公開連結下單。'
    : '確定要關閉快閃取餐嗎？關閉後所有快閃公開入口及結帳將不可使用，既有資料不會刪除。';
  if (!confirm(confirmMsg)) return;
  const btn = document.getElementById('ppaEnabledToggleBtn');
  _ppaEnabledSaving = true;
  if (btn) { btn.disabled = true; btn.textContent = '儲存中...'; }
  try {
    const res = await apiFetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ popup_pickup_enabled: nextValue }),
    });
    const json = await res.json();
    if (!json.success) {
      showToast(json.message || '儲存失敗', 'error');
      renderPopupPickupToggleCard(); // 失敗時 settings 未變動，重新渲染＝回復原本顯示狀態
      return;
    }
    // 儲存後以伺服器回傳的最新資料（等同 fresh fetch）更新畫面，不只改前端顯示
    settings = json.data;
    showToast(nextValue ? '快閃取餐已開啟' : '快閃取餐已關閉', 'success');
    renderPopupPickupToggleCard();
    if (typeof ppaInit === 'function' && document.getElementById('page-popup_pickup') && document.getElementById('page-popup_pickup').classList.contains('active')) {
      ppaInit();
    }
  } catch (e) {
    showToast('網路錯誤，儲存失敗', 'error');
    renderPopupPickupToggleCard();
  } finally {
    _ppaEnabledSaving = false;
    if (btn) { btn.disabled = false; }
  }
}

function renderLineOrderEntry() {
  const container = document.getElementById('lineEntryContent');
  if (!container) return;

  const store   = window.currentStore;
  const hasLine = hasFeature('line_order');

  if (!store) {
    container.innerHTML = '<p style="color:var(--text-secondary,#64748b)">載入中...</p>';
    return;
  }

  const storeId  = store.store_id || '';
  const lineUrl  = window.location.origin + '/line-order.html?store_id=' + encodeURIComponent(storeId);
  const planName = (store.plan || 'basic').toUpperCase();

  // 店家基本資訊（永遠顯示）
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  const infoHtml = `
    <div style="margin-bottom:20px;padding:16px;background:rgba(0,0,0,.2);border-radius:10px;border:1px solid rgba(255,255,255,.08)">
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;font-size:.875rem">
        <div>
          <div style="color:var(--text-secondary,#64748b);font-size:.75rem;margin-bottom:4px">店家名稱</div>
          <strong>${esc(store.store_name)}</strong>
        </div>
        <div>
          <div style="color:var(--text-secondary,#64748b);font-size:.75rem;margin-bottom:4px">Store ID</div>
          <code style="background:rgba(0,0,0,.3);padding:2px 8px;border-radius:4px;font-size:.8rem">${esc(storeId)}</code>
        </div>
        <div>
          <div style="color:var(--text-secondary,#64748b);font-size:.75rem;margin-bottom:4px">目前方案</div>
          <strong style="color:#818cf8">${esc(planName)}</strong>
        </div>
        <div>
          <div style="color:var(--text-secondary,#64748b);font-size:.75rem;margin-bottom:4px">LINE 點餐</div>
          <strong style="color:${hasLine?'#10b981':'#ef4444'}">${hasLine ? '✅ 已啟用' : '❌ 未啟用'}</strong>
        </div>
      </div>
    </div>`;

  if (!hasLine) {
    container.innerHTML = infoHtml + `
      <div style="text-align:center;padding:36px 20px;background:rgba(239,68,68,.08);border:1px solid rgba(239,68,68,.25);border-radius:10px">
        <div style="font-size:2.5rem;margin-bottom:12px">🔒</div>
        <div style="font-size:1rem;font-weight:600;color:#ef4444;margin-bottom:8px">LINE 點餐功能尚未啟用</div>
        <div style="font-size:.875rem;color:var(--text-secondary,#64748b)">請聯絡系統管理員升級方案以使用 LINE 點餐功能。</div>
      </div>`;
    return;
  }

  container.innerHTML = infoHtml + `
    <div style="margin-bottom:20px">
      <div style="font-size:.8rem;color:var(--text-secondary,#64748b);margin-bottom:8px;font-weight:600;letter-spacing:.04em;text-transform:uppercase">LINE 點餐網址</div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <code id="lineOrderUrlDisplay" style="flex:1;min-width:200px;padding:10px 14px;background:rgba(0,0,0,.25);border-radius:8px;font-size:.8rem;word-break:break-all;border:1px solid rgba(255,255,255,.1)">${esc(lineUrl)}</code>
        <button class="btn-secondary" onclick="copyLineOrderUrl()" style="white-space:nowrap">📋 複製網址</button>
        <button class="btn-secondary" onclick="openLineOrderUrl()" style="white-space:nowrap">🔗 開啟點餐頁</button>
        <button class="btn-secondary" onclick="downloadLineOrderQR()" style="white-space:nowrap">⬇️ 下載 QR Code</button>
      </div>
    </div>
    <div style="text-align:center">
      <div style="font-size:.8rem;color:var(--text-secondary,#64748b);margin-bottom:12px;font-weight:600;letter-spacing:.04em;text-transform:uppercase">QR Code（掃描後開啟 LINE 點餐頁）</div>
      <div id="lineQrContainer" style="display:inline-block;background:#fff;padding:12px;border-radius:12px">
        <canvas id="lineQrCanvas" width="220" height="220"></canvas>
      </div>
    </div>`;

  // 產生 QR Code
  _loadAndRenderQr(lineUrl);
}

// QR Code 產生 — fix14：本地 vendor 優先，多重 API fallback
// 載入順序：1. /js/qrcode.min.js（本地 vendor，已預載）
//           2. CDN qrcodejs fallback
//           3. 若都失敗，顯示網址連結（LINE 點餐網址仍可用）

function _loadAndRenderQr(url) {
  // 本地 vendor 已在 index.html 預載，通常直接可用
  if (typeof QRCode !== 'undefined') {
    _doRenderQr(url);
    return;
  }
  // fallback：動態載入 CDN
  const s = document.createElement('script');
  s.src = 'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js';
  s.onload  = () => _doRenderQr(url);
  s.onerror = () => _doRenderQrFallback(url);  // CDN 也失敗
  document.head.appendChild(s);
}

function _doRenderQr(url) {
  // 使用我們的 qrcode.min.js（本地 vendor 版本使用 img API 方式）
  const container = document.getElementById('lineQrContainer');
  if (!container) return;
  try {
    const size = 220;
    const tmp  = document.createElement('div');
    container.innerHTML = '';
    container.appendChild(tmp);
    new QRCode(tmp, { text: url, width: size, height: size, correctLevel: QRCode.CorrectLevel.M });
    // QRCode 可能產生 img（API 模式）或 canvas（純 JS 模式）
    // 等待渲染後，把 canvas 複製進去供下載
    setTimeout(() => {
      const srcCanvas = tmp.querySelector('canvas');
      const srcImg    = tmp.querySelector('img') || (tmp._qrImg);
      // 建立可下載的 canvas
      let dlCanvas = document.getElementById('lineQrCanvas');
      if (!dlCanvas) {
        dlCanvas = document.createElement('canvas');
        dlCanvas.id = 'lineQrCanvas';
        dlCanvas.style.display = 'none';
        container.appendChild(dlCanvas);
      }
      dlCanvas.width = size; dlCanvas.height = size;
      const ctx = dlCanvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, size, size);
      if (srcCanvas) {
        ctx.drawImage(srcCanvas, 0, 0, size, size);
      } else if (srcImg && srcImg.complete && srcImg.naturalWidth > 0) {
        ctx.drawImage(srcImg, 0, 0, size, size);
      } else if (srcImg) {
        srcImg.onload = () => ctx.drawImage(srcImg, 0, 0, size, size);
      }
    }, 300);
  } catch(e) {
    _doRenderQrFallback(url);
  }
}

// 最終 fallback：不依賴任何第三方，顯示可複製的連結
function _doRenderQrFallback(url) {
  const container = document.getElementById('lineQrContainer');
  if (!container) return;
  container.innerHTML =
    '<div style="text-align:center;padding:20px;background:#fff;border-radius:8px;max-width:260px">' +
    '<div style="font-size:2rem;margin-bottom:8px">📲</div>' +
    '<div style="font-size:.75rem;color:#333;word-break:break-all;margin-bottom:10px">' +
    '<a href="' + url + '" target="_blank" style="color:#06C755">' + url + '</a></div>' +
    '<div style="font-size:.7rem;color:#888">QR Code 產生失敗<br>請複製上方網址使用</div>' +
    '</div>';
  // 確保下載按鈕仍有 canvas（空白）
  let dlCanvas = document.getElementById('lineQrCanvas');
  if (!dlCanvas) {
    dlCanvas = document.createElement('canvas');
    dlCanvas.id = 'lineQrCanvas';
    dlCanvas.width = 220; dlCanvas.height = 220;
    dlCanvas.style.display = 'none';
    container.appendChild(dlCanvas);
  }
}

/** 複製 LINE 點餐網址 */
function copyLineOrderUrl() {
  const store = window.currentStore;
  if (!store) return;
  const url = window.location.origin + '/line-order.html?store_id=' + encodeURIComponent(store.store_id);
  if (navigator.clipboard) {
    navigator.clipboard.writeText(url)
      .then(() => { if (typeof showToast === 'function') showToast('LINE 點餐網址已複製', 'success'); })
      .catch(() => _fallbackCopy(url));
  } else { _fallbackCopy(url); }
}

function _fallbackCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.cssText = 'position:fixed;left:-9999px';
  document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); if (typeof showToast==='function') showToast('已複製','success'); } catch {}
  document.body.removeChild(ta);
}

/** 開啟 LINE 點餐頁（新分頁） */
function openLineOrderUrl() {
  const store = window.currentStore;
  if (!store) return;
  const url = window.location.origin + '/line-order.html?store_id=' + encodeURIComponent(store.store_id);
  window.open(url, '_blank');
}

/** 開啟 AI Marketing Center（新分頁，V2 Workspace 架構） */
function openAIMarketingCenter() {
  const store = window.currentStore;
  if (!store) return;
  const url = window.location.origin + '/ai-marketing/?store_id=' + encodeURIComponent(store.store_id);
  window.open(url, '_blank');
}

/** 下載 QR Code PNG — fix14：支援 img 和 canvas 兩種來源 */
function downloadLineOrderQR() {
  const store = window.currentStore;
  if (!store) return;

  const filename = 'line-order-' + store.store_id + '.png';

  // 優先用 canvas
  const canvas = document.getElementById('lineQrCanvas');
  if (canvas && canvas.width > 0) {
    try {
      const link = document.createElement('a');
      link.download = filename;
      link.href = canvas.toDataURL('image/png');
      link.click();
      return;
    } catch {}
  }

  // fallback：找 img 元素（API QR 模式）
  const container = document.getElementById('lineQrContainer');
  const img = container ? container.querySelector('img') : null;
  if (img && img.src && img.complete) {
    try {
      const c = document.createElement('canvas');
      c.width = 220; c.height = 220;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 220, 220);
      ctx.drawImage(img, 0, 0, 220, 220);
      const link = document.createElement('a');
      link.download = filename;
      link.href = c.toDataURL('image/png');
      link.click();
      return;
    } catch {}
  }

  if (typeof showToast === 'function') showToast('QR Code 尚未產生，請稍後再試', 'error');
}

// ══════════════════════════════════════════════════════════════════
// fix18-10-hotfix19：📦 冷藏宅配入口（獨立於 LINE 點餐入口，僅供後台使用；
// 完全複製一份獨立函式，不共用/不修改上面 LINE 點餐入口的既有函式與 DOM id，
// 避免任何交互影響）
// ══════════════════════════════════════════════════════════════════
function renderShippingEntry() {
  const container = document.getElementById('shipEntryContent');
  if (!container) return;
  const store = window.currentStore;
  const hasLine = hasFeature('line_order');
  if (!store) { container.innerHTML = '<p style="color:var(--text-secondary,#64748b)">載入中...</p>'; return; }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  if (!hasLine) {
    container.innerHTML = `
      <div style="text-align:center;padding:36px 20px;background:rgba(239,68,68,.08);border:1px solid rgba(239,68,68,.25);border-radius:10px">
        <div style="font-size:2.5rem;margin-bottom:12px">🔒</div>
        <div style="font-size:1rem;font-weight:600;color:#ef4444;margin-bottom:8px">冷藏宅配功能尚未啟用</div>
        <div style="font-size:.875rem;color:var(--text-secondary,#64748b)">請聯絡系統管理員升級方案以使用 LINE 點餐／冷藏宅配功能。</div>
      </div>`;
    return;
  }

  const storeId = store.store_id || '';
  const shipUrl = window.location.origin + '/line-shipping.html?store_id=' + encodeURIComponent(storeId);

  container.innerHTML = `
    <p class="settings-hint" style="margin-bottom:14px">此網址為冷藏宅配獨立下單頁，與 LINE 點餐頁分開，不會出現在顧客點餐頁的取餐方式選單中。</p>
    <div style="margin-bottom:20px">
      <div style="font-size:.8rem;color:var(--text-secondary,#64748b);margin-bottom:8px;font-weight:600;letter-spacing:.04em;text-transform:uppercase">冷藏宅配網址</div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <code id="shipUrlDisplay" style="flex:1;min-width:200px;padding:10px 14px;background:rgba(0,0,0,.25);border-radius:8px;font-size:.8rem;word-break:break-all;border:1px solid rgba(255,255,255,.1)">${esc(shipUrl)}</code>
        <button class="btn-secondary" onclick="copyShippingUrl()" style="white-space:nowrap">📋 複製網址</button>
        <button class="btn-secondary" onclick="openShippingUrl()" style="white-space:nowrap">🔗 開啟宅配頁</button>
        <button class="btn-secondary" onclick="downloadShippingQR()" style="white-space:nowrap">⬇️ 下載 QR Code</button>
      </div>
    </div>
    <div style="text-align:center">
      <div style="font-size:.8rem;color:var(--text-secondary,#64748b);margin-bottom:12px;font-weight:600;letter-spacing:.04em;text-transform:uppercase">QR Code（掃描後開啟冷藏宅配頁）</div>
      <div id="shipQrContainer" style="display:inline-block;background:#fff;padding:12px;border-radius:12px">
        <canvas id="shipQrCanvas" width="220" height="220"></canvas>
      </div>
    </div>`;

  _loadAndRenderQrShip(shipUrl);
}

function _loadAndRenderQrShip(url) {
  if (typeof QRCode !== 'undefined') { _doRenderQrShip(url); return; }
  const s = document.createElement('script');
  s.src = 'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js';
  s.onload  = () => _doRenderQrShip(url);
  s.onerror = () => _doRenderQrFallbackShip(url);
  document.head.appendChild(s);
}

function _doRenderQrShip(url) {
  const container = document.getElementById('shipQrContainer');
  if (!container) return;
  try {
    const size = 220;
    const tmp  = document.createElement('div');
    container.innerHTML = '';
    container.appendChild(tmp);
    new QRCode(tmp, { text: url, width: size, height: size, correctLevel: QRCode.CorrectLevel.M });
    setTimeout(() => {
      const srcCanvas = tmp.querySelector('canvas');
      const srcImg    = tmp.querySelector('img') || (tmp._qrImg);
      let dlCanvas = document.getElementById('shipQrCanvas');
      if (!dlCanvas) {
        dlCanvas = document.createElement('canvas');
        dlCanvas.id = 'shipQrCanvas';
        dlCanvas.style.display = 'none';
        container.appendChild(dlCanvas);
      }
      dlCanvas.width = size; dlCanvas.height = size;
      const ctx = dlCanvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, size, size);
      if (srcCanvas) {
        ctx.drawImage(srcCanvas, 0, 0, size, size);
      } else if (srcImg && srcImg.complete && srcImg.naturalWidth > 0) {
        ctx.drawImage(srcImg, 0, 0, size, size);
      } else if (srcImg) {
        srcImg.onload = () => ctx.drawImage(srcImg, 0, 0, size, size);
      }
    }, 300);
  } catch(e) {
    _doRenderQrFallbackShip(url);
  }
}

function _doRenderQrFallbackShip(url) {
  const container = document.getElementById('shipQrContainer');
  if (!container) return;
  container.innerHTML =
    '<div style="text-align:center;padding:20px;background:#fff;border-radius:8px;max-width:260px">' +
    '<div style="font-size:2rem;margin-bottom:8px">📦</div>' +
    '<div style="font-size:.75rem;color:#333;word-break:break-all;margin-bottom:10px">' +
    '<a href="' + url + '" target="_blank" style="color:#1565c0">' + url + '</a></div>' +
    '<div style="font-size:.7rem;color:#888">QR Code 產生失敗<br>請複製上方網址使用</div>' +
    '</div>';
  let dlCanvas = document.getElementById('shipQrCanvas');
  if (!dlCanvas) {
    dlCanvas = document.createElement('canvas');
    dlCanvas.id = 'shipQrCanvas';
    dlCanvas.width = 220; dlCanvas.height = 220;
    dlCanvas.style.display = 'none';
    container.appendChild(dlCanvas);
  }
}

function copyShippingUrl() {
  const store = window.currentStore;
  if (!store) return;
  const url = window.location.origin + '/line-shipping.html?store_id=' + encodeURIComponent(store.store_id);
  if (navigator.clipboard) {
    navigator.clipboard.writeText(url)
      .then(() => { if (typeof showToast === 'function') showToast('冷藏宅配網址已複製', 'success'); })
      .catch(() => _fallbackCopy(url));
  } else { _fallbackCopy(url); }
}

function openShippingUrl() {
  const store = window.currentStore;
  if (!store) return;
  const url = window.location.origin + '/line-shipping.html?store_id=' + encodeURIComponent(store.store_id);
  window.open(url, '_blank');
}

function downloadShippingQR() {
  const store = window.currentStore;
  if (!store) return;
  const filename = 'line-shipping-' + store.store_id + '.png';
  const canvas = document.getElementById('shipQrCanvas');
  if (canvas && canvas.width > 0) {
    try {
      const link = document.createElement('a');
      link.download = filename;
      link.href = canvas.toDataURL('image/png');
      link.click();
      return;
    } catch {}
  }
  const container = document.getElementById('shipQrContainer');
  const img = container ? container.querySelector('img') : null;
  if (img && img.src && img.complete) {
    try {
      const c = document.createElement('canvas');
      c.width = 220; c.height = 220;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 220, 220);
      ctx.drawImage(img, 0, 0, 220, 220);
      const link = document.createElement('a');
      link.download = filename;
      link.href = c.toDataURL('image/png');
      link.click();
      return;
    } catch {}
  }
  if (typeof showToast === 'function') showToast('QR Code 尚未產生，請稍後再試', 'error');
}


// ── 單位換算工具（前端版）────────────────────────────────
const UNIT_TO_G = { '斤': 600, 'kg': 1000, 'g': 1 };
function toGrams(amount, unit) { return Number(amount) * (UNIT_TO_G[unit] || 1); }
function fromGrams(grams, unit) { return Number(grams) / (UNIT_TO_G[unit] || 1); }

// ===== POS 系統 前端邏輯 =====

const API = '';  // 同域，不需要前綴

// ===== 狀態 =====
let allProducts = [];
let filteredProducts = [];
let cart = [];
let selectedPayment = 'cash';
let settings = {};
let currentOrderForPrint = null;
let allPlatforms = [];       // 外送平台列表
let currentOrderMode = 'dine_in';  // 點餐模式：dine_in | takeout | delivery
let selectedPlatform = null;       // 選中的外送平台物件
let currentOrderTab = 'all';       // 訂單分頁
let currentOrderView = 'all';     // fix18-07：追蹤目前顯示的訂單視圖 ('all'|'takeout'|'delivery')
let currentDiscountFilter = 'all'; // fix18-09B：折扣篩選 ('all'|'has_discount'|'no_discount'|category)
let _allOrdersCache = [];          // fix18-09B：目前分頁全部訂單快取（供折扣篩選使用）
let orderInfoExpanded = true;      // 訂單資訊區展開狀態
let allPaymentMethods = [];        // 付款方式快取
let allDiscountCampaigns = [];     // fix18-09C：折扣活動快取
let allDiscountCategories = [];    // fix18-09E：折扣分類快取
let allProductAnalysisGroups = []; // fix18-09F：商品分析群組快取

// fix18-09E：報表卡片顯示設定
const REPORT_CARDS_STORAGE_KEY = 'orders_report_visible_cards';
const REPORT_ALL_CARDS = ['訂單數','原價營業額','折扣總額','實收營業額','平均客單價','平台抽成','店家實收','熱賣商品','折扣支出','折扣商品排行','折扣活動排行','外送平台卡片'];
const REPORT_SLIM_CARDS = ['訂單數','實收營業額','平均客單價','折扣總額','平台抽成','店家實收'];
function getVisibleCards() {
  try {
    const saved = localStorage.getItem(REPORT_CARDS_STORAGE_KEY);
    if (saved) return JSON.parse(saved);
  } catch {}
  return [...REPORT_ALL_CARDS]; // default all visible
}
function saveVisibleCards(arr) {
  try { localStorage.setItem(REPORT_CARDS_STORAGE_KEY, JSON.stringify(arr)); } catch {}
}
function isCardVisible(label) {
  return getVisibleCards().includes(label);
}

// 訂單編輯狀態
let editOrderItems = [];
let editOrderId = null;

// ===== 初始化 =====
document.addEventListener('DOMContentLoaded', async () => {
  startClock();
  initDateRange();

  // fix16c-hotfix: 正確初始化順序，避免 inventory 403 中斷商品載入
  await ensureLogin();

  if (!getToken()) return; // 未登入停止

  // 1. 先取店家授權（必須先於一切 feature gate 判斷）
  await loadCurrentStore();

  // 2. 核心設定（不受 feature gate 限制）
  await loadSettings().catch(() => {});
  await loadCategories().catch(() => {});
  await loadPaymentMethods().catch(() => {});
  await loadDiscountCampaigns().catch(() => {});  // fix18-09C
  await loadDiscountCategories().catch(() => {}); // fix18-09E
  await loadProductAnalysisGroups().catch(() => {}); // fix18-09F

  // 3. 商品載入（不依賴 inventory，不受 inventory feature gate 影響）
  await loadProducts().catch(() => {});

  // 4. 非必要功能（依 feature gate，各自容錯，不可阻斷前述流程）
  if (hasFeature('delivery')) {
    await loadPlatforms().catch(() => {});
  }
});

function startClock() {
  const el = document.getElementById('clock');
  const tick = () => {
    const now = new Date();
    // 手動格式化避免 zh-TW locale 在部分環境回傳 h24 造成 24:xx:xx
    const h = String(now.getHours()).padStart(2, '0');
    const m = String(now.getMinutes()).padStart(2, '0');
    const s = String(now.getSeconds()).padStart(2, '0');
    el.textContent = `${h}:${m}:${s}`;
  };
  tick();
  setInterval(tick, 1000);
}

function initDateRange() {
  // fix18-04：用台北時間，避免 UTC 時差導致初始日期錯誤
  const today = twTodayStr();
  const fromEl = document.getElementById('dateFrom');
  const toEl   = document.getElementById('dateTo');
  if (fromEl) fromEl.value = today;
  if (toEl)   toEl.value   = today;
}

// ===== 頁面切換 =====
let _invRefreshInterval = null;

function showPage(name) {
  // R54.4／MBV2-HF1-C5.1：離開營運分析中心時，使補貨通知成效的進行中查詢失效（晚到的回應不寫入）
  if (name !== 'analytics_v2' && typeof av2RsInvalidate === 'function') { try { av2RsInvalidate('leave'); } catch (e) {} }
  // fix18-05: coupon feature gate — 攔截未授權的 coupons 頁面切換
  if (name === 'coupons') {
    const f = window.currentFeatures || {};
    if (!f.coupon) {
      showToast('此功能未授權，請聯絡系統管理員', 'error');
      name = 'pos'; // 導回點餐頁
    }
  }
  // fix18-10-hotfix24-A：POS Analytics V2 沿用 reports 權限，攔截未授權的頁面切換
  // （即使使用者手動改 hash / 直接呼叫 showPage('analytics_v2') 也擋下；真正的資料
  // 保護仍在後端 requireStore，這裡防止空白頁與不必要的 API 呼叫）
  if (name === 'analytics_v2') {
    const f = window.currentFeatures || {};
    if (f.reports === false) {
      showToast('此功能未授權，請聯絡系統管理員', 'error');
      name = 'pos';
    }
  }

  // fix16f: 強制用 style 切換，確保只有一個 page 顯示
  // classList 操作不夠——某些 page 有獨立 CSS 規則（如 #page-reports）需 style 覆蓋

  // 1. 隱藏所有 page
  document.querySelectorAll('.page').forEach(p => {
    p.classList.remove('active');
    p.style.display      = 'none';
    p.style.visibility   = 'hidden';
    p.style.pointerEvents = 'none';
  });

  // 2. 特別確保 reports 完全隱藏（防止殘留覆蓋）
  if (name !== 'reports') {
    const rp = document.getElementById('page-reports');
    const rc = document.getElementById('reports-container');
    if (rp) { rp.style.display = 'none'; rp.style.visibility = 'hidden'; rp.style.pointerEvents = 'none'; }
    if (rc) { rc.style.display = 'none'; rc.style.visibility = 'hidden'; rc.style.pointerEvents = 'none'; }
  }

  // fix18-09D-hotfix: 離開 settings 頁時強制隱藏所有 settings-tab-panel
  // 避免折扣活動等 panel 殘留覆蓋其他頁面
  if (name !== 'settings') {
    document.querySelectorAll('.settings-tab-panel').forEach(p => {
      p.style.display       = 'none';
      p.style.visibility    = 'hidden';
      p.style.pointerEvents = 'none';
    });
  }

  // fix18-10-hotfix22A：離開頁面時強制關閉「LINE 上架設定」與「冷藏宅配商品設定」兩個 Modal，
  // 避免在 LINE 商品管理頁切換分頁/離開後，殘留 open 狀態帶到下一次操作（雙 Modal 同時出現的成因之一）
  if (typeof closeLineSettingsModal === 'function') closeLineSettingsModal();
  if (typeof closeShippingProductModal === 'function') closeShippingProductModal();

  // 3. 清除所有 nav active 狀態
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));

  // 4. 顯示目標頁
  const target = document.getElementById('page-' + name);
  if (target) {
    target.classList.add('active');
    target.style.display       = '';       // 讓 CSS .page.active 的 display:flex 生效
    target.style.visibility    = 'visible';
    target.style.pointerEvents = 'auto';
  }
  const navBtn = document.querySelector(`[data-page="${name}"]`);
  if (navBtn) navBtn.classList.add('active');

  // 5. reports 恢復容器顯示
  if (name === 'reports') {
    const rc = document.getElementById('reports-container');
    if (rc) { rc.style.display = ''; rc.style.visibility = 'visible'; rc.style.pointerEvents = 'auto'; }
  }

  // 6. 點餐頁庫存自動刷新
  if (name === 'pos') {
    if (!_invRefreshInterval)
      _invRefreshInterval = setInterval(refreshInventoryForProducts, 10000);
    refreshInventoryForProducts();
  } else {
    if (_invRefreshInterval) { clearInterval(_invRefreshInterval); _invRefreshInterval = null; }
  }

  // 7. 各頁資料載入
  if (name === 'orders')        loadCurrentOrderTab();
  if (name === 'products')      loadProductsPage();
  if (name !== 'line_products' && typeof pdAutoLeave === 'function') pdAutoLeave(); // R54.4／MBV2-HF1-C4.2：離開 LINE 商品管理頁即停止補貨登記自動更新
  if (name === 'line_products') loadLineProductsPage();
  if (name === 'line_preorders') { initLinePreordersPage(); }
  if (name === 'coupons')      loadCouponsPage();   // fix18-05
  if (name === 'settings')   { loadSettingsPage(); switchSettingsTab('basic'); }
  if (name === 'categories') loadCategoriesPage();
  if (name === 'inventory')  loadInventoryPage();
  if (name === 'reports')    loadReportsPage();
  if (name === 'analytics_v2' && typeof loadAnalyticsV2Page === 'function') loadAnalyticsV2Page(); // fix18-10-hotfix24-A
  if (name === 'popup_pickup' && typeof ppaInit === 'function') ppaInit();
  if (name !== 'popup_pickup' && typeof ppaCleanup === 'function') ppaCleanup();
  // 舊版內嵌 AI 行銷中心（#page-ai_marketing）已於 V3 移除，
  // 入口統一改為 openAIMarketingCenter() 開啟獨立 Workspace（/ai-marketing/）。
}

/**
 * refreshInventoryForProducts — 背景刷新庫存，不清空購物車或重置分類
 * 每 10 秒由 setInterval 呼叫，也可手動觸發（結帳後）
 */
async function refreshInventoryForProducts() {
  // fix16c-hotfix: inventory=false 時不呼叫 /api/inventory，避免 403 toast
  if (!hasFeature('inventory')) return;
  try {
    const invRes  = await fetch('/api/inventory', {
      headers: { 'Authorization': 'Bearer ' + getToken(), 'Content-Type': 'application/json' }
    });
    if (!invRes.ok) return;
    const invJson = await invRes.json();
    if (!invJson.success) return;

    // 建立庫存 map
    const invMap = {};
    (invJson.data || []).forEach(iv => { invMap[iv.id] = iv; });

    // 更新 allProducts 中的庫存欄位（不重建陣列，只 merge）
    let cartAdjusted = false;
    allProducts = allProducts.map(p => {
      const iv = invMap[p.id];
      if (!iv) return p;
      const updated = {
        ...p,
        available_units: iv.available_units,
        available_grams: iv.available_grams != null ? iv.available_grams : iv.current_stock_grams,
        is_low_stock:    iv.is_low_stock,
        is_out_of_stock: iv.is_out_of_stock,
        uses_ingredient: iv.uses_ingredient,
      };
      // 購物車數量超出最新庫存時警示
      if (iv.available_units !== null && cart.find(c => c.productId === p.id)) {
        const cartItem = cart.find(c => c.productId === p.id);
        if (cartItem && cartItem.qty > iv.available_units) {
          if (!cartAdjusted) {
            const newQty = Math.max(0, iv.available_units);
            showToast(`庫存已更新，${p.name} 目前最多可售 ${newQty} 份`, 'info');
            cartItem.qty = newQty;
            if (cartItem.qty <= 0) cart = cart.filter(c => c.productId !== p.id);
            cartAdjusted = true;
          }
        }
      }
      return updated;
    });

    // 同步 filteredProducts
    const activeCat = document.querySelector('.cat-btn.active')?.dataset?.cat || 'all';
    filteredProducts = activeCat === 'all' ? allProducts : allProducts.filter(p => p.category === activeCat);

    // 只重繪商品格（不動購物車、分類、付款方式）
    renderProductGrid();
  } catch { /* silent — 背景刷新失敗不打擾使用者 */ }
}

// ===== 設定頁分頁 =====
let currentSettingsTab = 'basic';

function switchSettingsTab(tab) {
  currentSettingsTab = tab;
  document.querySelectorAll('.settings-tab-btn').forEach(b => b.classList.toggle('active', b.dataset.stab === tab));
  // fix16f: 強制用 style 確保只有一個 panel 顯示
  document.querySelectorAll('.settings-tab-panel').forEach(p => {
    p.style.display       = 'none';
    p.style.visibility    = 'hidden';
    p.style.pointerEvents = 'none';
  });
  const panel = document.getElementById('stab-' + tab);
  if (panel) {
    panel.style.display       = 'block';
    panel.style.visibility    = 'visible';
    panel.style.pointerEvents = 'auto';
  }

  // 各 Tab 的資料載入
  if (tab === 'payment')          loadPaymentMethodsPage();
  if (tab === 'gateway')          loadGatewayCards();    // fix16e: only provider-based
  if (tab === 'platform')         loadPlatformsPage();
  if (tab === 'printer')          loadPrinterSettings();
  if (tab === 'line_biz')         loadLineBizStatus();
  if (tab === 'ingredients')      loadIngredientsPage();
  if (tab === 'line_entry')       loadLineEntryPage();
  if (tab === 'android_features') loadAndroidFeaturesTab(); // v18-features
  if (tab === 'discount_campaigns') loadDiscountCampaignsTab(); // fix18-09C
  if (tab === 'delivery_fee')     loadDeliveryFeeTab();     // fix18-06
  if (tab === 'product_analysis_groups') loadProductAnalysisGroupsTab(); // fix18-09F
  if (tab === 'ads_attribution')  loadAdsTrackingSettings(); // fix18-10-hotfix23-D
  if (tab === 'line_member')      loadLineMemberGateSettings(); // fix18-10-hotfix23-E
  if (tab === 'line_members_list') { initLineMemberFilterListeners(); loadLineMembersList(true); } // fix18-10-hotfix23-E / hotfix26-C
  if (tab === 'line_analytics') { initLineAnalyticsListeners(); loadLineAnalyticsOverview(); } // fix18-10-hotfix26-E
  if (tab === 'line_integration') loadLineIntegrationCenter(); // fix18-10-hotfix27
  if (tab === 'geo_map')          { if (typeof geoMapSettingsInit === 'function') geoMapSettingsInit(); } // fix18-10-hotfix30-B5-R5.2-B3
  if (tab === 'ga4_realtime')     { if (typeof geoGa4SettingsInit === 'function') geoGa4SettingsInit(); } // fix18-10-hotfix30-B5-R5.4-G1.5-B2a
  if (tab === 'migration')        { if (typeof mbv2Init === 'function') mbv2Init(); } // R54.4-MBV2
}

// ===== 設定 =====
async function loadSettings() {
  try {
    const res = await apiFetch('/api/settings');
    const json = await res.json();
    if (json.success) {
      settings = json.data;
      document.getElementById('shopName').textContent = settings.shop_name || '餐車 POS';
    }
  } catch {}
}

async function loadSettingsPage() {
  await loadSettings();
  const fields = ['shop_name', 'n8n_webhook_url', 'line_channel_token', 'receipt_footer'];
  fields.forEach(k => {
    const el = document.getElementById('set-' + k);
    if (el) el.value = settings[k] || '';
  });

  // fix18-08：載入平台抽成率設定
  const commKeys = ['ubereats','foodpanda','line','pos','phone','other','unknown'];
  const defaults = { ubereats: 31, foodpanda: 35 };
  commKeys.forEach(code => {
    const key = code + '_commission_rate';
    const el = document.getElementById('set-' + key);
    if (!el) return;
    const val = settings[key];
    el.value = (val !== undefined && val !== '') ? val : (defaults[code] || 0);
  });
}

async function saveSettings() {
  const body = {};
  ['shop_name', 'n8n_webhook_url', 'line_channel_token', 'receipt_footer'].forEach(k => {
    const el = document.getElementById('set-' + k);
    if (el) body[k] = el.value;
  });
  try {
    const res = await apiFetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const json = await res.json();
    if (json.success) {
      settings = json.data;
      document.getElementById('shopName').textContent = settings.shop_name || '餐車 POS';
      showToast('設定已儲存', 'success');
    }
  } catch {
    showToast('儲存失敗', 'error');
  }
}

// ===== 商品載入（永遠從 server 取最新庫存，不使用舊快取） =====
// fix18-08：平台抽成率設定儲存
async function saveCommissionRates() {
  const commKeys = ['ubereats','foodpanda','line','pos','phone','other','unknown'];
  const body = {};
  commKeys.forEach(code => {
    const el = document.getElementById('set-' + code + '_commission_rate');
    if (el) body[code + '_commission_rate'] = el.value;
  });
  try {
    const res = await apiFetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const json = await res.json();
    if (json.success) {
      settings = json.data;
      showToast('抽成率設定已儲存', 'success');
    } else { showToast(json.message || '儲存失敗', 'error'); }
  } catch { showToast('網路錯誤', 'error'); }
}

// ===== fix18-10-hotfix23-D：廣告追蹤設定（Meta Pixel／GA4）=====
// 沿用既有 /api/settings GET/PUT 與白名單，不建立第二套設定 API。
async function loadAdsTrackingSettings() {
  await loadSettings();
  const enMeta = document.getElementById('set-analytics_meta_pixel_enabled');
  const idMeta = document.getElementById('set-analytics_meta_pixel_id');
  const enGa4  = document.getElementById('set-analytics_ga4_enabled');
  const idGa4  = document.getElementById('set-analytics_ga4_measurement_id');
  if (enMeta) enMeta.checked = settings.analytics_meta_pixel_enabled === '1';
  if (idMeta) idMeta.value = settings.analytics_meta_pixel_id || '';
  if (enGa4)  enGa4.checked = settings.analytics_ga4_enabled === '1';
  if (idGa4)  idGa4.value = settings.analytics_ga4_measurement_id || '';
  const metaHint = document.getElementById('adsMetaHint');
  const ga4Hint  = document.getElementById('adsGa4Hint');
  if (metaHint) metaHint.style.display = 'none';
  if (ga4Hint)  ga4Hint.style.display = 'none';
}

async function saveAdsTrackingSettings() {
  const metaId = (document.getElementById('set-analytics_meta_pixel_id')?.value || '').trim();
  const ga4Id  = (document.getElementById('set-analytics_ga4_measurement_id')?.value || '').trim();
  const metaHint = document.getElementById('adsMetaHint');
  const ga4Hint  = document.getElementById('adsGa4Hint');
  // 前端先做一次基本格式檢查（友善提示），後端 PUT /api/settings 仍會再驗一次擋下不合法的值
  let hasError = false;
  if (metaId && !/^\d{6,20}$/.test(metaId)) { if (metaHint) metaHint.style.display = 'block'; hasError = true; }
  else if (metaHint) metaHint.style.display = 'none';
  if (ga4Id && !/^G-[A-Za-z0-9]{6,12}$/.test(ga4Id)) { if (ga4Hint) ga4Hint.style.display = 'block'; hasError = true; }
  else if (ga4Hint) ga4Hint.style.display = 'none';
  if (hasError) { showToast('請修正格式錯誤的欄位', 'error'); return; }

  const body = {
    analytics_meta_pixel_enabled: document.getElementById('set-analytics_meta_pixel_enabled')?.checked ? '1' : '0',
    analytics_meta_pixel_id: metaId,
    analytics_ga4_enabled: document.getElementById('set-analytics_ga4_enabled')?.checked ? '1' : '0',
    analytics_ga4_measurement_id: ga4Id,
  };
  try {
    const res = await apiFetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const json = await res.json();
    if (json.success) {
      settings = json.data;
      showToast('廣告追蹤設定已儲存', 'success');
    } else {
      showToast(json.message || '儲存失敗', 'error');
    }
  } catch { showToast('網路錯誤', 'error'); }
}

// ===== fix18-10-hotfix23-E：LINE 會員入口設定 =====
// 沿用既有 /api/settings GET/PUT 與白名單，不建立第二套設定 API。
const LINE_MEMBER_GATE_KEYS = [
  'line_member_gate_enabled', 'line_member_gate_mode', 'line_member_require_friend',
  'line_member_allow_skip', 'line_member_add_friend_url', 'line_member_basic_id',
  'line_member_login_channel_id', 'line_member_liff_id',
  'line_member_title', 'line_member_description', 'line_member_friend_button_text',
  'line_member_login_button_text', 'line_member_skip_button_text',
];
// H1.4.10 Phase 2：friend_entry／friend_checkout 是柔性、免登入的加好友引導，
// 與 checkout／entry（強制 LINE 登入 Gate）語意完全不同（需求文件三／四）。
// 選到 friend mode 時：顯示柔性引導說明、弱化「要求加入官方帳號」（那是舊
// Gate 專用設定，不影響 friend mode），並在 Auto Identify 已開啟時額外提示
// 兩者是獨立機制。純 UI 顯示邏輯，不影響任何欄位是否送出／儲存。
function updateLineMemberGateModeUI() {
  const modeEl = document.getElementById('set-line_member_gate_mode');
  const mode = modeEl ? modeEl.value : 'disabled';
  const isSoftFriendMode = mode === 'friend_entry' || mode === 'friend_checkout';
  // H1.4.10 REQUIRED LINE FRIEND GATE 新增：required 模式與柔性引導模式一樣
  // 不使用「要求加入官方帳號」這個舊 checkout/entry 專用設定，UI 提示沿用
  // 同一段文字（isFriendMode 涵蓋兩種免登入 friend 模式，柔性＋required）。
  const isRequiredFriendMode = mode === 'friend_entry_required' || mode === 'friend_checkout_required';
  const isFriendMode = isSoftFriendMode || isRequiredFriendMode;
  const friendHint = document.getElementById('lmgFriendModeHint');
  if (friendHint) friendHint.style.display = isSoftFriendMode ? 'block' : 'none';
  const friendRequiredHint = document.getElementById('lmgFriendRequiredModeHint');
  if (friendRequiredHint) friendRequiredHint.style.display = isRequiredFriendMode ? 'block' : 'none';
  const requireFriendNote = document.getElementById('lmgRequireFriendFriendModeNote');
  if (requireFriendNote) requireFriendNote.style.display = isFriendMode ? 'block' : 'none';
  const requireFriendEl = document.getElementById('set-line_member_require_friend');
  // 只是弱化（disable），不刪除、不清空既有值——避免切回 checkout/entry 時
  // 店家原本的設定被意外抹除。
  if (requireFriendEl) requireFriendEl.disabled = isFriendMode;
  // H1.4.10 REQUIRED LINE FRIEND GATE 新增：required 模式固定不可略過，
  // disable「允許略過」checkbox 並顯示說明，避免店家誤以為勾掉它能讓
  // required 模式變成可略過（後端／前端本身也已忽略這個 mode 下的
  // allow_skip 值，這裡只是同步 UI，不是唯一防線）。同樣只 disable，不清值。
  const allowSkipEl = document.getElementById('set-line_member_allow_skip');
  if (allowSkipEl) allowSkipEl.disabled = isRequiredFriendMode;
  const allowSkipRequiredNote = document.getElementById('lmgAllowSkipRequiredModeNote');
  if (allowSkipRequiredNote) allowSkipRequiredNote.style.display = isRequiredFriendMode ? 'block' : 'none';
  const autoIdentifyHint = document.getElementById('lmgAutoIdentifyHint');
  if (autoIdentifyHint) {
    const autoIdentifyOn = settings && settings.line_member_auto_identify_enabled === '1';
    autoIdentifyHint.style.display = autoIdentifyOn ? 'block' : 'none';
  }
}
async function loadLineMemberGateSettings() {
  await loadSettings();
  const enEl = document.getElementById('set-line_member_gate_enabled');
  if (enEl) enEl.checked = settings.line_member_gate_enabled === '1';
  const modeEl = document.getElementById('set-line_member_gate_mode');
  if (modeEl) modeEl.value = settings.line_member_gate_mode || 'disabled';
  const reqEl = document.getElementById('set-line_member_require_friend');
  if (reqEl) reqEl.checked = settings.line_member_require_friend === '1';
  const skipEl = document.getElementById('set-line_member_allow_skip');
  if (skipEl) skipEl.checked = settings.line_member_allow_skip === '1';
  ['line_member_liff_id','line_member_login_channel_id','line_member_basic_id',
   'line_member_add_friend_url','line_member_title',
   'line_member_description','line_member_login_button_text','line_member_friend_button_text',
   'line_member_skip_button_text'].forEach(k => {
    const el = document.getElementById('set-' + k);
    if (el) el.value = settings[k] || '';
  });
  updateLineMemberTestUrlHint();
  updateLineMemberGateModeUI();
  // R54.4：冷藏宅配 LIFF 只在「LINE 整合中心 → LIFF」編輯（這裡唯讀顯示，避免兩處同時編輯互相覆蓋）
  const shipNote = document.getElementById('lmgShippingLiffNote');
  if (shipNote) {
    const sv = String(settings.line_shipping_liff_id || '').trim();
    shipNote.textContent = sv
      ? `冷藏宅配 LIFF ID：${sv}（在「LINE 整合中心 → LIFF」修改）`
      : '冷藏宅配 LIFF ID：未設定，宅配頁暫時沿用上方一般點餐 LIFF（可能受 Endpoint 範圍限制）；請在「LINE 整合中心 → LIFF」設定';
  }
  loadCartRecoverySettings();
  // fix18-10-hotfix25：登入成功返回網址改由系統自動判斷，這裡只顯示預設
  // fallback 網址供店家參考，不再提供可編輯欄位。
  const fbEl = document.getElementById('lmgFallbackReturnUrlHint');
  if (fbEl) {
    const sid = (window.currentStore && window.currentStore.store_id) || (JSON.parse(localStorage.getItem('pos_store_info')||'{}').store_id) || '';
    fbEl.textContent = sid
      ? `預設返回：${location.origin}/line-order.html?store_id=${sid}`
      : '';
  }
}
function updateLineMemberTestUrlHint() {
  const hint = document.getElementById('lmgTestUrlHint');
  if (!hint) return;
  const sid = (window.currentStore && window.currentStore.store_id) || (JSON.parse(localStorage.getItem('pos_store_info')||'{}').store_id) || '';
  hint.textContent = sid ? `測試網址：/line-order.html?store_id=${sid}&member_gate_test=1` : '尚未取得 store_id';
}

// H1.4.10 Phase 4B：購物車找回設定卡。沿用既有 settings API（loadSettings/
// PUT /api/settings），不新增第二套 settings backend。
const CART_RECOVERY_DELAY_DEFAULTS = { cart: 60, checkout: 30, payment: 15 };
function updateCartRecoverySettingsUI() {
  const masterEl = document.getElementById('set-cart_recovery_enabled');
  const lineEl = document.getElementById('set-cart_recovery_line_enabled');
  const lineHint = document.getElementById('cartRecoveryLineDisabledHint');
  const masterOn = !!(masterEl && masterEl.checked);
  if (lineEl) lineEl.disabled = !masterOn;
  if (lineHint) lineHint.style.display = masterOn ? 'none' : 'block';
}
async function loadCartRecoverySettings() {
  // settings 已經由 loadLineMemberGateSettings() 呼叫 loadSettings() 載入過，
  // 這裡直接讀同一份 module 層級 settings 物件，不重複打 API。
  const masterEl = document.getElementById('set-cart_recovery_enabled');
  if (masterEl) masterEl.checked = settings.cart_recovery_enabled === '1';
  const lineEl = document.getElementById('set-cart_recovery_line_enabled');
  if (lineEl) lineEl.checked = settings.cart_recovery_line_enabled === '1';
  const cartDelayEl = document.getElementById('set-cart_recovery_cart_delay_minutes');
  if (cartDelayEl) cartDelayEl.value = settings.cart_recovery_cart_delay_minutes || CART_RECOVERY_DELAY_DEFAULTS.cart;
  const checkoutDelayEl = document.getElementById('set-cart_recovery_checkout_delay_minutes');
  if (checkoutDelayEl) checkoutDelayEl.value = settings.cart_recovery_checkout_delay_minutes || CART_RECOVERY_DELAY_DEFAULTS.checkout;
  const paymentDelayEl = document.getElementById('set-cart_recovery_payment_delay_minutes');
  if (paymentDelayEl) paymentDelayEl.value = settings.cart_recovery_payment_delay_minutes || CART_RECOVERY_DELAY_DEFAULTS.payment;
  const maxAttemptsEl = document.getElementById('set-cart_recovery_max_attempts');
  if (maxAttemptsEl) maxAttemptsEl.value = settings.cart_recovery_max_attempts || 1;
  updateCartRecoverySettingsUI();
  // LINE Messaging 只顯示 boolean readiness（是否有設定 line_channel_token），
  // 絕不把 token 值、前幾碼、後幾碼回填到畫面或印到 console。
  const statusEl = document.getElementById('cartRecoveryLineStatus');
  if (statusEl) {
    const hasToken = !!(settings.line_channel_token && String(settings.line_channel_token).trim());
    statusEl.textContent = hasToken ? '已設定' : '未設定';
    statusEl.style.color = hasToken ? '#06C755' : '#999';
  }
  // H1.4.10 Phase 4C：n8n 設定載入。secret 一律不回填明文（GET /api/settings
  // 已經在後端 redact 成 cart_recovery_n8n_secret_set 布林值）。
  const n8nEnabledEl = document.getElementById('set-cart_recovery_n8n_enabled');
  if (n8nEnabledEl) n8nEnabledEl.checked = settings.cart_recovery_n8n_enabled === '1';
  const n8nUrlEl = document.getElementById('set-cart_recovery_n8n_webhook_url');
  if (n8nUrlEl) n8nUrlEl.value = settings.cart_recovery_n8n_webhook_url || '';
  const n8nSecretEl = document.getElementById('set-cart_recovery_n8n_secret');
  if (n8nSecretEl) n8nSecretEl.value = ''; // 絕不回填，留空代表「保留原設定」
  const n8nSecretStatusEl = document.getElementById('cartRecoveryN8nSecretStatus');
  if (n8nSecretStatusEl) {
    const hasSecret = !!settings.cart_recovery_n8n_secret_set;
    n8nSecretStatusEl.textContent = hasSecret ? '已設定' : '未設定';
    n8nSecretStatusEl.style.color = hasSecret ? '#06C755' : '#999';
  }
}
// H1.4.10 Phase 4C：由 server 產生高熵 secret，只有這次 rotate 呼叫回傳明文
// 一次給店家複製到 n8n，之後 loadCartRecoverySettings() 永遠只顯示布林狀態。
// H1.4.10 Phase 4D：直接顯示後端 GET /overview 算好的真實數字，前端不重新
// 計算/估算任何欄位（付款以外階段的 revenue 是 null 就直接顯示「無法計算」，
// 不用任何前端公式去填補）。
async function loadCartRecoveryDashboard() {
  const panel = document.getElementById('cartRecoveryDashboardPanel');
  if (!panel) return;
  panel.textContent = '載入中…';
  try {
    const res = await apiFetch('/api/cart-recovery-dashboard/overview?days=30');
    const json = await res.json();
    if (!json.success) { panel.textContent = '載入失敗，請稍後再試'; return; }
    const d = json.data;
    const stageLabel = { cart_abandoned: '購物車未結帳', checkout_abandoned: '結帳未送出', payment_abandoned: 'LINE Pay 未完成付款' };
    const rows = ['cart_abandoned', 'checkout_abandoned', 'payment_abandoned'].map((stage) => {
      const f = d.funnel[stage];
      const r = d.reminder_stats[stage];
      const rev = d.recovered_revenue[stage];
      const revText = rev.total === null ? '無法計算' : ('NT$' + rev.total.toLocaleString());
      const rateText = r.conversion_rate_of_resolved === null ? '—' : (r.conversion_rate_of_resolved + '%（' + r.converted_count + '/' + r.resolved_count + '）');
      const ttrText = r.avg_minutes_to_recovery === null ? '—' : (r.avg_minutes_to_recovery + ' 分鐘');
      return `<tr>
        <td style="padding:4px 8px">${stageLabel[stage] || stage}</td>
        <td style="padding:4px 8px;text-align:right">${f.sent || 0}</td>
        <td style="padding:4px 8px;text-align:right">${f.converted || 0}</td>
        <td style="padding:4px 8px;text-align:right">${rateText}</td>
        <td style="padding:4px 8px;text-align:right">${ttrText}</td>
        <td style="padding:4px 8px;text-align:right">${revText}</td>
      </tr>`;
    }).join('');
    panel.innerHTML = `
      <table style="width:100%;border-collapse:collapse;font-size:13px">
        <thead><tr style="border-bottom:2px solid #ddd">
          <th style="padding:4px 8px;text-align:left">階段</th>
          <th style="padding:4px 8px;text-align:right">已送提醒</th>
          <th style="padding:4px 8px;text-align:right">已成交</th>
          <th style="padding:4px 8px;text-align:right">成交率</th>
          <th style="padding:4px 8px;text-align:right">平均追回時間</th>
          <th style="padding:4px 8px;text-align:right">追回營收</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <p style="margin:8px 0 0;font-size:12px;color:#999">統計區間：最近 ${d.range_days} 天。「成交率」只計算已有最終結果的提醒（不含還在等待中的）。「追回營收」目前只有付款階段可靠計算，其餘階段顯示「無法計算」是誠實限制，不是資料遺失。</p>
    `;
  } catch (e) {
    panel.textContent = '載入失敗，請稍後再試';
  }
}

async function rotateCartRecoveryN8nSecret() {
  try {
    const res = await apiFetch('/api/cart-recovery/orchestration/secret/rotate', { method: 'POST' });
    const json = await res.json();
    if (json.success && json.secret) {
      // hotfix30-FRIEND-SECRET-UX：rotate 成功後改用一次性 Modal 顯示明文
      // （見 showCartRecoverySecretOnce()），不再依靠 #set-cart_recovery_n8n_secret
      // 這個 password input 做 rotate 後複製——那個欄位只保留「手動輸入」用途，
      // rotate 完全不碰它。
      showCartRecoverySecretOnce(json.secret);
      await loadCartRecoverySettings();
    } else {
      toast(json.message || '產生失敗，請稍後再試');
    }
  } catch (e) { toast('產生失敗，請稍後再試'); }
}

// H1.4.10 hotfix30-FRIEND-SECRET-UX：Recovery n8n Shared Secret 一次性顯示／
// 複製。這個明文只活在這個模組內的 oneTimeSecret 變數與 modal 的 input.value
// 裡，絕不寫入 localStorage／sessionStorage／cookie／analytics／console。
// 關閉 Modal（closeCartRecoverySecretModal）會清空兩者，reload 後也無法再
// 讀回（GET /api/settings 只回 cart_recovery_n8n_secret_set 布林值）。
let oneTimeSecret = null;
function showCartRecoverySecretOnce(secret) {
  oneTimeSecret = secret;
  const input = document.getElementById('cartRecoverySecretOneTimeValue');
  if (input) input.value = secret;
  const statusEl = document.getElementById('cartRecoverySecretCopyStatus');
  if (statusEl) statusEl.textContent = '';
  showModal18('cartRecoverySecretModal'); // 沿用既有 Modal open/close 共用 helper
}
function closeCartRecoverySecretModal() {
  hideModal18('cartRecoverySecretModal');
  const input = document.getElementById('cartRecoverySecretOneTimeValue');
  if (input) input.value = '';
  const statusEl = document.getElementById('cartRecoverySecretCopyStatus');
  if (statusEl) statusEl.textContent = '';
  oneTimeSecret = null;
}
async function copyCartRecoverySecretOnce() {
  const input = document.getElementById('cartRecoverySecretOneTimeValue');
  const secret = oneTimeSecret || (input && input.value) || '';
  const statusEl = document.getElementById('cartRecoverySecretCopyStatus');
  if (!secret) return;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(secret);
      if (statusEl) statusEl.textContent = '已複製到剪貼簿';
      return;
    }
    throw new Error('clipboard_api_unavailable');
  } catch (e) {
    // fallback：input.select() + document.execCommand('copy')
    try {
      if (input) {
        input.select();
        document.execCommand('copy');
        if (statusEl) statusEl.textContent = '已複製到剪貼簿';
        return;
      }
    } catch (e2) { /* 複製失敗不阻擋關閉/其他操作 */ }
    if (statusEl) statusEl.textContent = '複製失敗，請手動選取複製';
  }
}

async function saveCartRecoverySettings() {
  const clamp = (v, min, max, fallback) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.trunc(n)));
  };
  const masterEl = document.getElementById('set-cart_recovery_enabled');
  const lineEl = document.getElementById('set-cart_recovery_line_enabled');
  const cartDelayEl = document.getElementById('set-cart_recovery_cart_delay_minutes');
  const checkoutDelayEl = document.getElementById('set-cart_recovery_checkout_delay_minutes');
  const paymentDelayEl = document.getElementById('set-cart_recovery_payment_delay_minutes');
  const maxAttemptsEl = document.getElementById('set-cart_recovery_max_attempts');
  // 需求文件八：Delay 5～1440 分鐘，max attempts 1～3——與 backend
  // utils/cartRecovery.js 的 fallback 邏輯一致（backend 對超出範圍或非數字
  // 一律 fallback 回預設值），這裡在送出前先做同一組限制，UI／backend 不得
  // 各自維持不同上下限。
  const payload = {
    cart_recovery_enabled: masterEl && masterEl.checked ? '1' : '0',
    cart_recovery_line_enabled: lineEl && lineEl.checked ? '1' : '0',
    cart_recovery_cart_delay_minutes: String(clamp(cartDelayEl && cartDelayEl.value, 5, 1440, CART_RECOVERY_DELAY_DEFAULTS.cart)),
    cart_recovery_checkout_delay_minutes: String(clamp(checkoutDelayEl && checkoutDelayEl.value, 5, 1440, CART_RECOVERY_DELAY_DEFAULTS.checkout)),
    cart_recovery_payment_delay_minutes: String(clamp(paymentDelayEl && paymentDelayEl.value, 5, 1440, CART_RECOVERY_DELAY_DEFAULTS.payment)),
    cart_recovery_max_attempts: String(clamp(maxAttemptsEl && maxAttemptsEl.value, 1, 3, 1)),
  };
  // H1.4.10 Phase 4C：n8n 設定一併儲存。secret 欄位留空時完全不放進
  // payload（不是放空字串）——雙重保險：即使 backend 的空字串保留邏輯
  // （routes/settings.js）改了，前端這裡也不會主動送出會清空 secret 的請求。
  const n8nEnabledEl = document.getElementById('set-cart_recovery_n8n_enabled');
  const n8nUrlEl = document.getElementById('set-cart_recovery_n8n_webhook_url');
  const n8nSecretEl = document.getElementById('set-cart_recovery_n8n_secret');
  if (n8nEnabledEl) payload.cart_recovery_n8n_enabled = n8nEnabledEl.checked ? '1' : '0';
  if (n8nUrlEl) payload.cart_recovery_n8n_webhook_url = n8nUrlEl.value.trim();
  if (n8nSecretEl && n8nSecretEl.value.trim()) payload.cart_recovery_n8n_secret = n8nSecretEl.value.trim();
  try {
    const res = await apiFetch('/api/settings', { method: 'PUT', body: JSON.stringify(payload) });
    const json = await res.json();
    if (json.success) { toast('購物車找回設定已儲存'); await loadCartRecoverySettings(); }
    else { toast(json.message || '儲存失敗'); }
  } catch (e) { toast('儲存失敗，請稍後再試'); }
}

function _lineMemberTestUrl() {
  const sid = (window.currentStore && window.currentStore.store_id) || (JSON.parse(localStorage.getItem('pos_store_info')||'{}').store_id) || '';
  return `${location.origin}/line-order.html?store_id=${encodeURIComponent(sid)}&member_gate_test=1`;
}
function copyLineMemberTestUrl() {
  const url = _lineMemberTestUrl();
  navigator.clipboard?.writeText(url).then(() => showToast('測試網址已複製', 'success')).catch(() => showToast('複製失敗', 'error'));
}
function openLineMemberTestUrl() { window.open(_lineMemberTestUrl(), '_blank'); }

async function saveLineMemberGateSettings() {
  const body = {};
  LINE_MEMBER_GATE_KEYS.forEach(k => {
    const el = document.getElementById('set-' + k);
    if (!el) return;
    body[k] = el.type === 'checkbox' ? (el.checked ? '1' : '0') : el.value;
  });
  try {
    const res = await apiFetch('/api/settings', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const json = await res.json();
    if (json.success) {
      settings = json.data;
      showToast('LINE 會員入口設定已儲存', 'success');
      updateLineMemberTestUrlHint();
    } else {
      showToast(json.message || '儲存失敗', 'error');
    }
  } catch { showToast('網路錯誤', 'error'); }
}

// ===== fix18-10-hotfix27：LINE Integration Center =====
// 設定中心 → 第三方整合 → LINE 整合中心。彙整既有 LINE 相關 settings key
// （沿用 F8-A/F8-B 已建立的 line_official_basic_id／line_add_friend_url／
// line_channel_secret／line_channel_token／line_member_liff_id 等），
// 不重複造第二套設定系統；新增欄位只有官方帳號名稱/首頁/Channel ID/
// Checkout Handoff 開關。
const LINE_INTEGRATION_KEYS = [
  'line_official_name', 'line_official_basic_id', 'line_add_friend_url', 'line_official_home_url',
  'line_messaging_channel_id', 'line_member_liff_id', 'line_checkout_handoff_enabled',
  'line_shipping_liff_id', // R54.4：冷藏宅配專用 LIFF ID（同一個 LINE Login Channel 下的另一個 LIFF App）
];
// R54.4：LINE 整合中心載入／儲存的店別與序號防護。
//   - 每次載入取號；回應晚到（已有較新的載入或已換店）時不覆蓋畫面。
//   - 記錄「哪個店別的表單已成功載入」；未成功載入（或已換店）時不允許儲存，
//     避免空白欄位把一般點餐 LIFF ID 等既有設定清空，或把 A 店畫面的值寫進 B 店。
const _liLoad = { seq: 0, loadedOwner: '' };
function _liOwnerKey() {
  let sid = '';
  try { sid = (window.currentStore && window.currentStore.store_id) || JSON.parse(localStorage.getItem('pos_store_info') || '{}').store_id || ''; } catch { sid = ''; }
  return String(sid) + '|' + String(getToken() || '');
}
function _liShippingStatusText(sl) {
  if (!sl) return '';
  if (sl.status === 'invalid' || (sl.liff_id && !sl.format_ok)) return '🔴 冷藏宅配 LIFF ID 設定有誤：' + (sl.format_reason || '格式錯誤') + '。宅配頁不會改用一般點餐 LIFF，請修正後再儲存。';
  if (sl.configured) return '🟢 冷藏宅配頁使用專用 LIFF ID：' + sl.liff_id + '（Endpoint 是否正確仍需在 LINE Developers 人工確認）';
  if (sl.source === 'member_fallback') return '🟡 未設定冷藏宅配 LIFF ID：宅配頁暫時沿用一般點餐 LIFF（' + sl.effective_liff_id + '）。若該 LIFF 的 Endpoint 不涵蓋 line-shipping.html，LINE App 內開啟宅配將無法完成好友驗證，不保證可登入。';
  return '⚪ 尚未設定冷藏宅配 LIFF ID';
}

async function loadLineIntegrationCenter() {
  const mySeq = ++_liLoad.seq;
  const owner = _liOwnerKey();
  _liLoad.loadedOwner = '';
  let fresh = null;
  try {
    const sres = await apiFetch('/api/settings');
    const sjson = await sres.json();
    if (sjson && sjson.success && sjson.data) fresh = sjson.data;
  } catch (e) { fresh = null; }
  if (mySeq !== _liLoad.seq || owner !== _liOwnerKey()) return; // 已被較新的載入或換店取代：晚到的回應不寫入畫面
  if (!fresh) { showToast('LINE 整合設定載入失敗，請重新整理後再試（載入成功前不允許儲存）', 'error'); return; }
  settings = fresh;
  ['line_official_name', 'line_official_basic_id', 'line_add_friend_url', 'line_official_home_url',
   'line_messaging_channel_id', 'line_member_liff_id', 'line_shipping_liff_id'].forEach(k => {
    const el = document.getElementById('li-' + k);
    if (el) el.value = settings[k] || '';
  });
  _liLoad.loadedOwner = owner;
  const handoffEl = document.getElementById('li-line_checkout_handoff_enabled');
  if (handoffEl) handoffEl.checked = settings.line_checkout_handoff_enabled === '1';
  // Secret/Token 輸入框永遠留白（不回顯明文）。是否已設定的狀態改用
  // /api/line-integration/config 的伺服器端布林值判斷（下方 fetch），
  // 不使用 GET /api/settings 回傳的明文（該端點目前僅遮蔽 line_channel_secret，
  // line_channel_token 是既有舊版「Bearer Token」欄位沿用的顯示邏輯，這裡不依賴它）。
  const secretStatus = document.getElementById('liChannelSecretStatus');
  if (secretStatus) secretStatus.textContent = '載入中…';
  const tokenStatus = document.getElementById('liChannelTokenStatus');
  if (tokenStatus) tokenStatus.textContent = '載入中…';

  try {
    const res = await apiFetch('/api/line-integration/config');
    const json = await res.json();
    if (mySeq !== _liLoad.seq || owner !== _liOwnerKey()) return; // 晚到：不覆蓋較新的畫面
    if (json.success) {
      const { config, wizard } = json.data;
      const liffUrlEl = document.getElementById('liLiffUrl'); if (liffUrlEl) liffUrlEl.value = config.liff.liff_url;
      const cbUrlEl = document.getElementById('liLiffCallbackUrl'); if (cbUrlEl) cbUrlEl.value = config.liff.checkout_callback_url_example;
      const endpointHintEl = document.getElementById('liLiffEndpointHint');
      if (endpointHintEl) {
        endpointHintEl.innerHTML = `⚠️ 一般點餐 LIFF 的 Endpoint URL 請在 LINE Developers 固定設定為：<br><code>${escapeHtmlLi(config.liff.liff_endpoint_url_required)}</code><br>請勿在 LIFF ID 後方增加 /checkout 或其他路徑。`;
      }
      // R54.4：冷藏宅配 LIFF 的 Endpoint 與狀態（與一般點餐分開顯示）
      const sl = config.shipping_liff || null;
      const shipUrlEl = document.getElementById('liShippingLiffUrl'); if (shipUrlEl) shipUrlEl.value = (sl && sl.liff_url) || '';
      const shipEpEl = document.getElementById('liShippingLiffEndpointHint');
      if (shipEpEl && sl) shipEpEl.innerHTML = `⚠️ 冷藏宅配 LIFF 的 Endpoint URL 請在 LINE Developers 設定為宅配頁：<br><code>${escapeHtmlLi(sl.liff_endpoint_url_required)}</code><br>宅配 LIFF 與一般點餐 LIFF 必須建立在同一個 LINE Login Channel 下；不需要、也不應把一般點餐 LIFF 的 Endpoint 改成宅配頁。`;
      const shipStEl = document.getElementById('liShippingLiffStatus'); if (shipStEl) shipStEl.textContent = _liShippingStatusText(sl);
      // 需求文件二十：Webhook 已啟用時提醒商家去關閉官方帳號自動回應（避免重複回覆）
      const autoReplyHintEl = document.getElementById('liAutoReplyHint');
      if (autoReplyHintEl) autoReplyHintEl.style.display = config.webhook.configured ? 'block' : 'none';
      const whUrlEl = document.getElementById('liWebhookUrl'); if (whUrlEl) whUrlEl.value = config.webhook.url;
      const secretStatus2 = document.getElementById('liChannelSecretStatus');
      if (secretStatus2) secretStatus2.textContent = config.messaging_api.channel_secret_set ? `✅ 已設定（${config.messaging_api.channel_secret_masked}，留白儲存＝不變更）` : '⚠️ 尚未設定';
      const tokenStatus2 = document.getElementById('liChannelTokenStatus');
      if (tokenStatus2) tokenStatus2.textContent = config.messaging_api.channel_token_set ? `✅ 已設定（${config.messaging_api.channel_token_masked}，留白儲存＝不變更）` : '⚠️ 尚未設定';
      const hintEl = document.getElementById('liCheckoutHandoffHint');
      if (hintEl) {
        hintEl.textContent = config.checkout_handoff.dialog_variant === 'checkout'
          ? '目前 Dialog 會顯示「💬 到 LINE 完成結帳」（已設定 Basic ID）'
          : '目前 Dialog 會顯示「加入官方 LINE」＋結帳代碼（尚未設定 Basic ID）';
      }
      renderLiWizardSteps(wizard);
    }
  } catch (e) { console.warn('[line-integration] load config failed', e); }

  loadLineIntegrationHealth();
  loadFriendSyncDiagnostics();
  loadHandoffDiagnostics();
}

// fix18-10-hotfix28（需求文件十九）：好友同步診斷面板。API 失敗時只顯示
// 「暫時無法載入」，不讓整頁崩潰、不外洩 Secret／Token／完整 UID。
async function loadFriendSyncDiagnostics() {
  const el = document.getElementById('liFriendSyncDiag');
  if (!el) return;
  el.textContent = '載入中…';
  try {
    const res = await apiFetch('/api/line-integration/friend-sync-diagnostics');
    const json = await res.json();
    if (!json.success) { el.textContent = '好友同步診斷暫時無法載入'; return; }
    const d = json.data;
    const yn = (b) => b ? '✅ 是' : '⚠️ 否';
    const fmtTime = (t) => t ? formatTaipeiDateTime(t) : '—';
    el.innerHTML = `
      <div class="li-diag-row">Webhook 是否啟用：${yn(d.webhook_enabled)}</div>
      <div class="li-diag-row">最近 follow 時間：${fmtTime(d.last_follow_event_at)}</div>
      <div class="li-diag-row">最近 unfollow 時間：${fmtTime(d.last_unfollow_event_at)}</div>
      <div class="li-diag-row">最近 LIFF friendship 檢查時間：${fmtTime(d.last_liff_check_at)}</div>
      <div class="li-diag-row">最近同步來源：${d.last_sync_source ? friendSourceLabel(d.last_sync_source) : '—'}</div>
      <div class="li-diag-row">LIFF getFriendship 是否可用：${yn(d.liff_get_friendship_available)}（僅代表已設定 LIFF ID，實際呼叫仍需瀏覽器環境）</div>
      <div class="li-diag-row">Linked Official Account 是否已設定：${yn(d.official_account_linked)}</div>
      <div class="li-diag-row">require_line_friend 設定：${d.require_line_friend ? '✅ 需要加入好友才能結帳' : '⚠️ 不強制（非好友也可結帳）'}</div>
      <div class="li-diag-row">最近同步錯誤：${fmtTime(d.last_sync_error_at)}${d.last_sync_error_reason ? '（原因：' + escapeHtmlLi(d.last_sync_error_reason) + '）' : ''}</div>
      <div class="li-diag-row" style="margin-top:8px;padding-top:8px;border-top:1px solid rgba(255,255,255,.08)">
        🟢 好友會員數：${d.friend_count}　🔴 非好友會員數：${d.not_friend_count}　⚪ 尚未確認會員數：${d.unknown_count}
      </div>`;
  } catch (e) {
    el.textContent = '好友同步診斷暫時無法載入';
  }
}

// fix18-10-hotfix29-B（需求文件十六）：Messenger Handoff 診斷面板。API 失敗時
// 只顯示「暫時無法載入」，不讓整頁崩潰、不顯示完整 Cart Token。
async function loadHandoffDiagnostics() {
  const el = document.getElementById('liHandoffDiag');
  if (!el) return;
  el.textContent = '載入中…';
  try {
    const res = await apiFetch('/api/line-integration/handoff-diagnostics');
    const json = await res.json();
    if (!json.success) { el.textContent = 'Messenger Handoff 診斷暫時無法載入'; return; }
    const d = json.data;
    const fmtTime = (t) => t ? formatTaipeiDateTime(t) : '—';
    const rate = (d.success_rate_24h === null || d.success_rate_24h === undefined) ? '—' : `${d.success_rate_24h}%`;
    const yn = (v) => v === null || v === undefined ? '—' : (v ? '✅ 是' : '⚠️ 否');
    const cnt = (v) => v === null || v === undefined ? '—' : v;
    el.innerHTML = `
      <div class="li-diag-row">最近成功時間：${fmtTime(d.last_success_at)}</div>
      <div class="li-diag-row">最近失敗時間：${fmtTime(d.last_failure_at)}${d.last_error_code ? '（錯誤代碼：' + escapeHtmlLi(d.last_error_code) + '）' : ''}</div>
      <div class="li-diag-row">最近裝置類型：${d.last_device ? escapeHtmlLi(d.last_device) : '—'}　最近瀏覽器類型：${d.last_browser ? escapeHtmlLi(d.last_browser) : '—'}</div>
      <div class="li-diag-row">最近 HTTP status：${d.last_http_status === null || d.last_http_status === undefined ? '—' : d.last_http_status}　最近 response ok：${yn(d.last_response_ok)}</div>
      <div class="li-diag-row">最近是否取得 Cart Code：${yn(d.last_has_cart_code)}　最近是否取得 LINE URL：${yn(d.last_has_line_oa_message_url)}</div>
      <div class="li-diag-row">最近 UI 購物車件數：${cnt(d.last_ui_cart_count)}　最近送出購物車件數：${cnt(d.last_payload_cart_count)}</div>
      <div class="li-diag-row">最近是否有 add_friend_url：${yn(d.last_has_add_friend_url)}</div>
      <div class="li-diag-row" style="margin-top:8px;padding-top:8px;border-top:1px solid rgba(255,255,255,.08)">
        24 小時成功率：${rate}（共 ${d.attempts_24h} 次嘗試）　⏱️ Timeout：${d.timeout_count_24h}　❔ 缺 Cart Code：${d.missing_code_count_24h}
      </div>`;
  } catch (e) {
    el.textContent = 'Messenger Handoff 診斷暫時無法載入';
  }
}

function renderLiWizardSteps(steps) {
  const el = document.getElementById('liWizardSteps');
  if (!el) return;
  const icon = { done: '✅', warn: '⚠️', pending: '⏳' };
  el.innerHTML = steps.map(s => `
    <div class="li-wizard-step" data-step="${s.step}" style="display:flex;align-items:center;gap:10px;padding:6px 0">
      <span style="font-size:1.1rem">${icon[s.status] || '⏳'}</span>
      <span>Step ${s.step}：${escapeHtmlLi(s.title)}</span>
    </div>`).join('');
}
function escapeHtmlLi(s) { return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

async function loadLineIntegrationHealth() {
  const overallEl = document.getElementById('liHealthOverall');
  const gridEl = document.getElementById('liHealthGrid');
  if (overallEl) overallEl.textContent = '檢查中…';
  try {
    const res = await apiFetch('/api/line-integration/health');
    const json = await res.json();
    if (!json.success) { if (overallEl) overallEl.textContent = '檢查失敗：' + (json.message || ''); return; }
    const { overall, items } = json.data;
    const emoji = { green: '🟢', yellow: '🟡', red: '🔴' };
    if (overallEl) overallEl.innerHTML = `${emoji[overall] || '⚪'} 整體狀態：${overall.toUpperCase()}`;
    if (gridEl) {
      gridEl.innerHTML = items.map(i => `
        <div style="display:flex;gap:10px;align-items:flex-start;padding:8px 0;border-bottom:1px solid rgba(255,255,255,.06)">
          <span style="font-size:1.1rem">${emoji[i.level] || '⚪'}</span>
          <div><b>${escapeHtmlLi(i.label)}</b><div style="font-size:.82rem;color:var(--text-secondary,#64748b)">${escapeHtmlLi(i.reason)}</div></div>
        </div>`).join('');
    }
    // Step 6（完成測試）依 health 結果動態覆蓋：health 全綠才算 done，
    // 有任一紅燈算 pending，只有黃燈（尚未設定/需人工確認）算 warn。
    const step6Row = document.querySelector('.li-wizard-step[data-step="6"]');
    if (step6Row) {
      const iconEl = step6Row.querySelector('span');
      if (iconEl) iconEl.textContent = overall === 'green' ? '✅' : (overall === 'yellow' ? '⚠️' : '⏳');
    }
  } catch (e) {
    if (overallEl) overallEl.textContent = '檢查失敗：網路錯誤';
  }
}

async function liTestAction(kind) {
  const endpointMap = {
    official_account: null, // 加好友本身沒有後端可測的 API，直接開啟加好友網址
    messaging_api: '/api/line-integration/test/messaging-api',
    liff: '/api/line-integration/test/liff',
    webhook: '/api/line-integration/test/webhook',
    checkout_handoff: '/api/line-integration/test/checkout-handoff',
  };
  if (kind === 'official_account') {
    const url = document.getElementById('li-line_add_friend_url')?.value || settings.line_add_friend_url || '';
    if (url) { window.open(url, '_blank'); } else { showToast('請先設定加入好友網址', 'error'); }
    return;
  }
  const endpoint = endpointMap[kind];
  if (!endpoint) return;
  try {
    const res = await apiFetch(endpoint, { method: 'POST' });
    const json = await res.json();
    if (json.success && json.data) {
      // R54.4：LIFF 只做格式檢查，標示「格式檢查」而不是「測試通過」，避免誤認為 LINE 登入已成功
      const passLabel = json.data.kind === 'format_check' ? '✅ 格式檢查通過（非登入測試）' : '✅ 測試通過';
      showToast(json.data.ok ? `${passLabel}：${json.data.reason || ''}` : `⚠️ ${json.data.reason || '測試未通過'}`, json.data.ok ? 'success' : 'error');
    } else {
      showToast(json.message || '測試失敗', 'error');
    }
  } catch (e) { showToast('網路錯誤', 'error'); }
  loadLineIntegrationHealth();
  loadFriendSyncDiagnostics();
  loadHandoffDiagnostics();
}

function liCopyField(elId) {
  const el = document.getElementById(elId);
  if (!el || !el.value) { showToast('尚無內容可複製', 'error'); return; }
  navigator.clipboard?.writeText(el.value).then(() => showToast('已複製', 'success')).catch(() => showToast('複製失敗', 'error'));
}
function liToggleSecretVisibility(elId) {
  const el = document.getElementById(elId);
  if (!el) return;
  el.type = el.type === 'password' ? 'text' : 'password';
}

async function saveLineIntegrationSettings() {
  // R54.4：表單必須是「目前店別」且已成功載入，才允許儲存（避免空白或他店的值覆蓋一般點餐 LIFF ID 等既有設定）
  const owner = _liOwnerKey();
  if (!_liLoad.loadedOwner || _liLoad.loadedOwner !== owner) {
    showToast('LINE 整合設定尚未載入完成或已切換店家，請重新整理此頁後再儲存', 'error');
    return;
  }
  const body = {};
  LINE_INTEGRATION_KEYS.forEach(k => {
    const el = document.getElementById('li-' + k);
    if (!el) return;
    body[k] = el.type === 'checkbox' ? (el.checked ? '1' : '0') : el.value;
  });
  // Secret/Token：留白代表不變更，不把空字串蓋掉既有值（需求文件十四：不得意外清空憑證）
  const secretEl = document.getElementById('li-line_channel_secret');
  if (secretEl && secretEl.value.trim()) body.line_channel_secret = secretEl.value.trim();
  const tokenEl = document.getElementById('li-line_channel_token');
  if (tokenEl && tokenEl.value.trim()) body.line_channel_token = tokenEl.value.trim();

  try {
    const res = await apiFetch('/api/settings', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const json = await res.json();
    if (owner !== _liOwnerKey()) return; // 儲存期間已換店：不把舊店結果套到新店畫面
    if (json.success) {
      settings = json.data;
      if (secretEl) secretEl.value = '';
      if (tokenEl) tokenEl.value = '';
      showToast('LINE 整合設定已儲存', 'success');
      loadLineIntegrationCenter();
    } else {
      showToast(json.message || '儲存失敗', 'error');
    }
  } catch (e) { showToast('網路錯誤', 'error'); }
}


// 沿用既有 /api/settings（liff_id/channel_id/basic_id/add_friend_url/gate 設定）
// 與 Hotfix26-A 已建立的 POST /api/line-member/verify { diagnostic_only:true }
// 做安全的 Backend Verify 檢查，不新增其他後端 endpoint。
const LINE_DIAG_OLD_DOMAIN = 'pop-system-v13.zeabur.app';
let _lineDiagLastResult = null;
let _lineDiagLiffReadyFor = null; // 記錄已經成功 init 過的 liff_id，避免重複 init（需求文件 D3）

function _lineDiagStatusMeta(level) {
  return {
    ok: { icon: '🟢', className: 'line-diag-status--ok' },
    warn: { icon: '🟡', className: 'line-diag-status--warn' },
    error: { icon: '🔴', className: 'line-diag-status--error' },
    untested: { icon: '⚪', className: 'line-diag-status--untested' },
  }[level] || { icon: '⚪', className: 'line-diag-status--untested' };
}

function _lineDiagCheckLiffIdFormat(liffId) {
  if (!liffId || !String(liffId).trim()) {
    return { level: 'error', text: '尚未設定', detail: 'LIFF ID 不可空白' };
  }
  const ok = /^\d+-[A-Za-z0-9]+$/.test(String(liffId).trim());
  return ok ? { level: 'ok', text: '格式正常' } : { level: 'warn', text: '格式可能不正確', detail: '建議格式：{channelId}-{suffix}，例如 2010718887-xxxxx' };
}
function _lineDiagCheckChannelConsistency(liffId, channelId) {
  if (!liffId || !channelId) return { level: 'untested', text: '尚未測試（缺少 LIFF ID 或 Channel ID）' };
  const prefix = String(liffId).split('-')[0];
  if (prefix === String(channelId).trim()) return { level: 'ok', text: '一致' };
  return {
    level: 'error', text: '不一致',
    detail: `目前 LIFF ID：${liffId}\n目前 Channel ID：${channelId}\n請確認 LIFF App 是否建立於同一個 LINE Login Channel。`,
  };
}
function _lineDiagCheckDomain() {
  const origin = window.location.origin;
  const isLocalhost = /^(localhost|127\.0\.0\.1|\[::1\])/.test(window.location.hostname);
  if (window.location.protocol === 'https:') return { level: 'ok', text: origin };
  if (isLocalhost) return { level: 'warn', text: origin, detail: '開發環境（localhost），正式環境必須使用 HTTPS' };
  return { level: 'error', text: origin, detail: '正式環境必須使用 HTTPS' };
}
function _lineDiagCheckReturnUrl(storeId) {
  const url = `${window.location.origin}/line-order.html?store_id=${encodeURIComponent(storeId || '')}`;
  try {
    const safe = window.LineMemberGate && typeof window.LineMemberGate.validateSafeInternalReturnUrl === 'function'
      ? window.LineMemberGate.validateSafeInternalReturnUrl(url, storeId)
      : true;
    return safe ? { level: 'ok', text: url } : { level: 'error', text: url, detail: '返回網址未通過安全驗證' };
  } catch (e) { return { level: 'warn', text: url, detail: '無法自動驗證，請人工確認' }; }
}
function _lineDiagCheckBasicId(basicId) {
  if (!basicId || !String(basicId).trim()) return { level: 'warn', text: '尚未設定' };
  const ok = /^@[A-Za-z0-9_-]{2,30}$/.test(String(basicId).trim());
  return ok ? { level: 'ok', text: basicId } : { level: 'warn', text: basicId, detail: '建議以 @ 開頭，例如 @936gvopq' };
}
function _lineDiagCheckAddFriendUrl(url, requireFollow) {
  if (!url || !String(url).trim()) {
    return requireFollow
      ? { level: 'error', text: '未設定', detail: '已要求加入官方帳號，但未設定加好友網址' }
      : { level: 'warn', text: '未設定' };
  }
  let ok = false; let hostname = '';
  try { hostname = new URL(url).hostname; ok = new URL(url).protocol === 'https:'; } catch (e) { ok = false; }
  const knownHosts = ['lin.ee', 'line.me', 'page.line.me', 'liff.line.me'];
  if (ok && knownHosts.some(h => hostname === h || hostname.endsWith('.' + h))) return { level: 'ok', text: url };
  if (ok) return { level: 'warn', text: url, detail: '非常見 LINE 網域，請人工確認' };
  return { level: 'error', text: url, detail: '必須是 HTTPS 網址' };
}
function _lineDiagCheckOldDomain(settingsObj) {
  // fix18-10-hotfix26-D（需求文件 D12）：只在「目前設定值／目前頁面網址」實際
  // 找到舊網域字串時才回報異常，不因 changelog／歷史文件出現過而誤判
  // （前端本來就讀不到那些檔案，天然就不會誤觸發)。
  const haystack = [
    window.location.origin,
    settingsObj && settingsObj.line_member_return_url,
    settingsObj && settingsObj.line_member_add_friend_url,
  ].filter(Boolean).join(' ');
  if (haystack.includes(LINE_DIAG_OLD_DOMAIN)) {
    return { level: 'error', text: '系統設定仍包含舊網域', detail: `目前網域：${window.location.origin}\n請人工確認 LINE Developers 中的 Callback 與 Endpoint 不再使用：https://${LINE_DIAG_OLD_DOMAIN}` };
  }
  return { level: 'ok', text: '未偵測到舊網域' };
}
async function _lineDiagInitLiff(liffId) {
  if (!liffId) return { level: 'error', text: '未設定 LIFF ID' };
  try {
    if (_lineDiagLiffReadyFor === liffId && window.liff) {
      return { level: 'ok', text: '正常（沿用已初始化的 LIFF 實例）' };
    }
    await window.LineMemberGate.loadLiffSdk();
    await window.liff.init({ liffId });
    _lineDiagLiffReadyFor = liffId;
    return { level: 'ok', text: '正常' };
  } catch (e) {
    return { level: 'error', text: '初始化失敗', detail: String(e && e.message || e).slice(0, 200) };
  }
}
function _lineDiagCheckLogin() {
  try {
    if (window.liff && typeof window.liff.isLoggedIn === 'function' && window.liff.isLoggedIn()) {
      return { level: 'ok', text: '已登入 LINE' };
    }
    return { level: 'warn', text: '尚未登入 LINE' };
  } catch (e) { return { level: 'untested', text: '尚未測試' }; }
}
async function _lineDiagCheckFriendApi(loggedIn) {
  if (!loggedIn) return { level: 'untested', text: '需先登入 LINE' };
  try {
    const friendship = await window.liff.getFriendship();
    const isFriend = typeof (friendship && friendship.friendFlag) === 'boolean' ? friendship.friendFlag : null;
    if (isFriend === null) return { level: 'warn', text: '正常，但好友狀態未知' };
    return { level: 'ok', text: `正常，好友：${isFriend ? '是' : '否'}` };
  } catch (e) {
    return { level: 'error', text: '呼叫失敗', detail: String(e && e.message || e).slice(0, 200) };
  }
}
async function _lineDiagCheckBackendVerify(storeId, loggedIn) {
  try {
    if (loggedIn && window.liff && window.liff.getIDToken()) {
      // fix18-10-hotfix26-E：改用 apiFetch()（會自動帶上管理員 Bearer JWT），
      // 因為 verify_debug 現在要求「diagnostic_only=true + LINE_MEMBER_DEBUG=1 +
      // 有效管理員 JWT」三者同時成立才會回傳，用原本沒帶 Authorization 的
      // fetch() 永遠拿不到 verify_debug。
      const res = await apiFetch('/api/line-member/verify?store_id=' + encodeURIComponent(storeId), {
        method: 'POST',
        body: JSON.stringify({ id_token: window.liff.getIDToken(), access_token: window.liff.getAccessToken(), diagnostic_only: true }),
      });
      const json = await res.json();
      const verifyDebug = json && json.verify_debug ? json.verify_debug : null;
      if (json && json.success && json.diagnostic_only) return { level: 'ok', text: '正常（診斷模式，未寫入資料）', verifyDebug };
      // fix18-10-hotfix26-verify-debug（需求文件六）：後台診斷中心是管理端頁面、
      // 非顧客畫面，這裡額外顯示 code／HTTP 狀態方便排查，但絕對不顯示
      // token／secret／stack —— json 裡本來就不會有這些欄位（見
      // routes/line-member.js／utils/lineMemberAuth.js）。
      const codeText = json && json.code ? `（code: ${json.code}, HTTP ${res.status}）` : `（HTTP ${res.status}）`;
      return { level: 'warn', text: (json && json.message ? json.message : '後端回應異常但連線正常') + ' ' + codeText, verifyDebug };
    }
    // 未登入時退回純連線檢查（沿用已載入的 /api/settings，不新增 endpoint）
    const res = await apiFetch('/api/settings');
    const json = await res.json();
    return json && json.success ? { level: 'warn', text: '連線正常（未登入 LINE，無法完整測試 Token 驗證）' } : { level: 'error', text: '無法連線' };
  } catch (e) {
    return { level: 'error', text: '連線失敗', detail: String(e && e.message || e).slice(0, 200) };
  }
}

function _computeLineDiagHealth(r) {
  // 需求文件 D13 配分。Callback／Endpoint 為人工項目，不納入核心分數。
  let score = 0;
  const add = (level, max) => {
    if (level === 'ok') score += max;
    else if (level === 'warn' || level === 'untested') score += Math.round(max * 0.5);
    // error → 0 分
  };
  add(r.liffFormat.level, 10);
  add(r.channelConsistency.level, 10);
  add(r.liffInit.level, 15);
  add(r.login.level, 10);
  add(r.friendApi.level === 'untested' ? 'warn' : r.friendApi.level, 15); // 未登入不應直接視為故障
  add(r.backendVerify.level, 15);
  add(r.domain.level, 10);
  add(r.returnUrl.level, 10);
  add(r.basicId.level === 'error' ? 'warn' : r.basicId.level, 5);
  score = Math.max(0, Math.min(100, score));
  const level = score >= 90 ? 'green' : (score >= 70 ? 'yellow' : 'red');
  const label = level === 'green' ? '🟢 正常' : (level === 'yellow' ? '🟡 建議檢查' : '🔴 需要修正');
  return { score, level, label };
}

function _lineDiagRow(label, result) {
  const meta = _lineDiagStatusMeta(result.level);
  return `
    <div class="line-diag-row">
      <span class="line-diag-row__label">${label}</span>
      <span class="line-diag-row__value ${meta.className}">${meta.icon} ${(result.text || '').replace(/</g,'&lt;')}</span>
    </div>
    ${result.detail ? `<div class="line-diag-detail">${result.detail.replace(/</g,'&lt;')}</div>` : ''}`;
}

// fix18-10-hotfix26-verify-deep（需求文件十）：診斷中心「Verify Debug」區塊。
// 只有伺服器設定 LINE_MEMBER_DEBUG=1 時，/api/line-member/verify 的
// diagnostic_only 回應才會帶 verify_debug；沒帶就顯示提示文字，不假裝有資料。
// 這裡完全只讀後端已經算好、已經遮罩過的欄位（sub 已用 maskLineUserId 處理過），
// 不在前端重新組任何 token 相關內容。
function _lineDiagVerifyDebugHtml(verifyDebug) {
  if (!verifyDebug) {
    return `
      <div class="line-diag-row">
        <span class="line-diag-row__label">Verify Debug</span>
        <span class="line-diag-row__value line-diag-status--untested">⚪ 尚未啟用（伺服器需設定環境變數 LINE_MEMBER_DEBUG=1 才會輸出）</span>
      </div>`;
  }
  const cls = verifyDebug.classification || {};
  const aud = verifyDebug.audience_check || {};
  const exp = verifyDebug.expiry_check || {};
  const resp = verifyDebug.response || {};
  const req = verifyDebug.request || {};
  const rows = [
    ['Verify HTTP Status', cls.verify_api_status ?? resp.http_status ?? '—'],
    ['Verify Error', cls.verify_api_error || '—'],
    ['Verify Error Description', cls.verify_api_error_description || '—'],
    ['Audience（LINE 回傳）', aud.line_aud || '—'],
    ['DB Channel ID（trim 前 / 長度）', aud.db_channel_id_before_trim != null ? `"${aud.db_channel_id_before_trim}" / ${aud.db_channel_id_before_trim_length}` : '—'],
    ['DB Channel ID（trim 後 / 長度）', aud.db_channel_id_after_trim != null ? `"${aud.db_channel_id_after_trim}" / ${aud.db_channel_id_after_trim_length}` : '—'],
    ['Audience 是否一致（未 trim，實際判斷邏輯）', aud.match_raw === true ? '是' : (aud.match_raw === false ? '否' : '—')],
    ['Audience 若 trim 後是否一致（僅供人工判讀，不影響實際判斷）', aud.match_if_trimmed_proof_only === true ? '是' : (aud.match_if_trimmed_proof_only === false ? '否' : '—')],
    ['Expire Time (exp)', exp.exp || '—'],
    ['Remaining (seconds)', exp.remaining_seconds != null ? exp.remaining_seconds : '—'],
    ['Verify Endpoint', req.endpoint || '—'],
    ['LINE Response Time (ms)', resp.elapsed_ms != null ? resp.elapsed_ms : '—'],
  ];
  return rows.map(([label, value]) => `
    <div class="line-diag-row">
      <span class="line-diag-row__label">${label}</span>
      <span class="line-diag-row__value">${String(value).replace(/</g,'&lt;')}</span>
    </div>`).join('');
}

async function runLineDiagnostics() {
  const btn = document.getElementById('lineDiagRunBtn');
  const healthEl = document.getElementById('lineDiagHealth');
  const panel = document.getElementById('lineDiagPanel');
  if (!btn || !panel) return;
  btn.disabled = true;
  const originalText = btn.textContent;
  btn.textContent = '測試中…';
  healthEl.textContent = '測試中…';
  panel.style.display = 'block';
  panel.innerHTML = '<div class="line-diag-row"><span class="line-diag-row__label">正在執行診斷…</span></div>';

  try {
    await loadSettings();
    const storeId = (window.currentStore && window.currentStore.store_id) || (JSON.parse(localStorage.getItem('pos_store_info') || '{}').store_id) || '';
    const liffId = settings.line_member_liff_id || '';
    const channelId = settings.line_member_login_channel_id || '';
    const basicId = settings.line_member_basic_id || '';
    const addFriendUrl = settings.line_member_add_friend_url || '';
    const requireFollow = settings.line_member_require_friend === '1';

    const r = {};
    r.liffFormat = _lineDiagCheckLiffIdFormat(liffId);
    r.channelConsistency = _lineDiagCheckChannelConsistency(liffId, channelId);
    r.domain = _lineDiagCheckDomain();
    r.returnUrl = _lineDiagCheckReturnUrl(storeId);
    r.basicId = _lineDiagCheckBasicId(basicId);
    r.addFriendUrl = _lineDiagCheckAddFriendUrl(addFriendUrl, requireFollow);
    r.oldDomain = _lineDiagCheckOldDomain(settings);
    r.liffInit = liffId && window.LineMemberGate ? await _lineDiagInitLiff(liffId) : { level: 'untested', text: '未設定 LIFF ID 或共用模組未載入' };
    r.login = r.liffInit.level === 'ok' ? _lineDiagCheckLogin() : { level: 'untested', text: '需先完成 LIFF 初始化' };
    const loggedIn = r.login.level === 'ok';
    r.friendApi = await _lineDiagCheckFriendApi(loggedIn);
    r.backendVerify = await _lineDiagCheckBackendVerify(storeId, loggedIn);

    const health = _computeLineDiagHealth(r);
    const healthClass = health.level === 'green' ? 'line-diag-health--green' : (health.level === 'yellow' ? 'line-diag-health--yellow' : 'line-diag-health--red');
    healthEl.className = `line-diag-health ${healthClass}`;
    healthEl.innerHTML = `LINE 設定健康度：<span class="line-diag-health__score">${health.score}</span> / 100　${health.label}`;

    const currentDomain = window.location.origin;
    const orderEndpoint = `${currentDomain}/line-order.html?store_id=${encodeURIComponent(storeId)}`;
    const shippingEndpoint = `${currentDomain}/line-shipping.html?store_id=${encodeURIComponent(storeId)}`;
    const callbackUrl = currentDomain; // LIFF/LINE Login 現行架構：liff.login({redirectUri}) 導回目前頁面，Callback 設定值即目前網域

    panel.innerHTML = `
      ${_lineDiagRow('LIFF ID 格式', r.liffFormat)}
      ${_lineDiagRow('Channel ID 一致性', r.channelConsistency)}
      ${_lineDiagRow('LIFF 初始化', r.liffInit)}
      ${_lineDiagRow('LINE Login', r.login)}
      ${_lineDiagRow('Friend API', r.friendApi)}
      ${_lineDiagRow('Backend Verify', r.backendVerify)}
      ${_lineDiagRow('目前網域 / HTTPS', r.domain)}
      ${_lineDiagRow('預設返回網址', r.returnUrl)}
      ${_lineDiagRow('LINE 官方帳號 Basic ID', r.basicId)}
      ${_lineDiagRow('加好友網址', r.addFriendUrl)}
      ${_lineDiagRow('舊網域檢查', r.oldDomain)}
      ${_lineDiagRow('Callback URL', { level: 'warn', text: '需至 LINE Developers 人工確認', detail: `建議值：${callbackUrl}` })}
      ${_lineDiagRow('點餐 Endpoint', { level: 'warn', text: '需人工比對', detail: orderEndpoint })}
      ${_lineDiagRow('宅配 Endpoint', { level: 'warn', text: '需人工比對', detail: shippingEndpoint })}
      <div class="line-diag-panel" style="margin-top:12px">
        <details id="lineDiagVerifyDebugDetails">
          <summary style="cursor:pointer;font-weight:600">🔬 Verify Debug（僅管理者可見，點擊展開／收合）</summary>
          <div style="margin-top:8px">
            ${_lineDiagVerifyDebugHtml(r.backendVerify && r.backendVerify.verifyDebug)}
          </div>
        </details>
      </div>
      <div class="line-diag-actions">
        <button class="btn-secondary" onclick="copyLineDiagText('${callbackUrl}', this)">📋 複製 Callback URL</button>
        <button class="btn-secondary" onclick="copyLineDiagText('${orderEndpoint}', this)">📋 複製點餐 Endpoint</button>
        <button class="btn-secondary" onclick="copyLineDiagText('${shippingEndpoint}', this)">📋 複製宅配 Endpoint</button>
        <button class="btn-secondary" onclick="copyLineDiagText('${currentDomain}', this)">📋 複製目前網域</button>
        <a class="btn-secondary" href="https://developers.line.biz/console/channel/${encodeURIComponent(channelId || '')}" target="_blank" rel="noopener">🔗 開啟 LINE Developers</a>
      </div>`;

    _lineDiagLastResult = {
      storeId, currentDomain, health, r,
      callbackUrl, orderEndpoint, shippingEndpoint,
    };
    const copyBtn = document.getElementById('lineDiagCopySummaryBtn');
    if (copyBtn) copyBtn.style.display = '';
  } catch (e) {
    panel.innerHTML = `<div class="line-diag-row"><span class="line-diag-row__label">診斷過程發生錯誤</span><span class="line-diag-row__value line-diag-status--error">🔴 ${(e && e.message || '未知錯誤').replace(/</g,'&lt;')}</span></div>`;
    healthEl.textContent = '測試失敗，請重新測試';
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
}

// fix18-10-hotfix26-D（需求文件 D14）：複製到剪貼簿，含 fallback（不支援
// navigator.clipboard 時改用暫時 textarea + execCommand('copy')）。
function copyLineDiagText(text, btnEl) {
  const done = (ok) => {
    if (btnEl) {
      const original = btnEl.textContent;
      btnEl.textContent = ok ? '已複製' : '無法自動複製，請手動選取';
      setTimeout(() => { btnEl.textContent = original; }, 1500);
    }
    showToast(ok ? '已複製' : '無法自動複製，請手動選取', ok ? 'success' : 'error');
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => done(true)).catch(() => done(false));
    return;
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.focus(); ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    done(ok);
  } catch (e) { done(false); }
}

// 需求文件 D15：可複製的診斷摘要文字。絕不包含 ID Token／Access Token／
// Channel Secret／完整 LINE User ID／Session Cookie／Authorization header。
function buildLineDiagSummaryText() {
  const d = _lineDiagLastResult;
  if (!d) return 'LINE 設定尚未測試，請先按「測試 LINE 設定」';
  const r = d.r;
  const lvl = (x) => ({ ok: '正常', warn: '需人工確認', error: '異常', untested: '尚未測試' }[x.level] || '未知');
  return [
    'LINE 設定診斷結果', '',
    `店家：${d.storeId || '—'}`,
    `目前網域：${d.currentDomain}`,
    `健康度：${d.health.score} / 100`, '',
    `LIFF ID 格式：${lvl(r.liffFormat)}`,
    `Channel ID 一致性：${lvl(r.channelConsistency)}`,
    `LIFF 初始化：${lvl(r.liffInit)}`,
    `LINE Login：${r.login.text}`,
    `Friend API：${r.friendApi.text}`,
    `Backend Verify：${lvl(r.backendVerify)}`,
    `HTTPS／網域：${lvl(r.domain)}`,
    `返回網址：${lvl(r.returnUrl)}`, '',
    `Callback：需人工確認（建議值：${d.callbackUrl}）`,
    `點餐 Endpoint：需人工比對（${d.orderEndpoint}）`,
    `宅配 Endpoint：需人工比對（${d.shippingEndpoint}）`,
  ].join('\n');
}
function copyLineDiagSummary() {
  copyLineDiagText(buildLineDiagSummaryText(), document.getElementById('lineDiagCopySummaryBtn'));
}

// ===== fix18-10-hotfix26-E：LINE Verify Health Dashboard × LINE Analytics Center =====
// 純唯讀報表頁面，資料來自單一支 GET /api/line-analytics/health（切換日期只
// 打這一支 API，summary／error_breakdown／timeline／line_health／oa_center／
// analytics 全部一起回來，不會每個區塊各自打 API）。
function initLineAnalyticsListeners() {
  const periodSelect = document.getElementById('laPeriodSelect');
  if (periodSelect && !periodSelect._laListenerBound) {
    periodSelect.addEventListener('change', () => {
      const isCustom = periodSelect.value === 'custom';
      document.getElementById('laCustomStart').style.display = isCustom ? '' : 'none';
      document.getElementById('laCustomEnd').style.display = isCustom ? '' : 'none';
      if (!isCustom) loadLineAnalyticsOverview();
    });
    periodSelect._laListenerBound = true;
  }
  ['laCustomStart', 'laCustomEnd'].forEach((id) => {
    const el = document.getElementById(id);
    if (el && !el._laListenerBound) {
      el.addEventListener('change', () => { if (document.getElementById('laPeriodSelect').value === 'custom') loadLineAnalyticsOverview(); });
      el._laListenerBound = true;
    }
  });
}

// 狀態值對照：healthy/warning/critical/insufficient_data/not_configured/not_tracked
function _laHealthMeta(status) {
  return {
    healthy: { icon: '🟢', text: '正常', className: 'line-diag-status--ok' },
    warning: { icon: '🟡', text: '需注意', className: 'line-diag-status--warn' },
    critical: { icon: '🔴', text: '異常', className: 'line-diag-status--error' },
    insufficient_data: { icon: '⚪', text: '資料不足', className: 'line-diag-status--untested' },
    not_configured: { icon: '⚪', text: '尚未設定', className: 'line-diag-status--untested' },
    not_tracked: { icon: '⚪', text: '尚未追蹤', className: 'line-diag-status--untested' },
  }[status] || { icon: '⚪', text: '未知', className: 'line-diag-status--untested' };
}
function _laModuleRow(label, mod) {
  if (!mod) return _lineDiagRow(label, { level: 'untested', text: '未知' });
  const meta = _laHealthMeta(mod.status);
  return `<div class="line-diag-row"><span class="line-diag-row__label">${label}</span><span class="line-diag-row__value ${meta.className}">${mod.icon || meta.icon} ${(mod.text || meta.text).replace(/</g,'&lt;')}</span></div>`;
}

async function loadLineAnalyticsOverview() {
  const period = document.getElementById('laPeriodSelect')?.value || 'today';
  const params = new URLSearchParams({ period });
  if (period === 'custom') {
    const start = document.getElementById('laCustomStart')?.value;
    const end = document.getElementById('laCustomEnd')?.value;
    if (!start || !end) return; // 等使用者兩個日期都選完再查
    params.set('start_date', start); params.set('end_date', end);
  }
  const healthSummaryEl = document.getElementById('laVerifyHealthSummary');
  const healthDetailEl = document.getElementById('laVerifyHealthDetail');
  const errorStatsEl = document.getElementById('laErrorStats');
  const summaryEl = document.getElementById('laVerifySummary');
  const funnelEl = document.getElementById('laFunnel');
  const healthGridEl = document.getElementById('laHealthGrid');
  const oaCenterEl = document.getElementById('laOaCenterGrid');
  const tbody = document.getElementById('laTimelineBody');
  if (!healthSummaryEl) return;

  healthSummaryEl.textContent = '載入中…';
  if (tbody) tbody.innerHTML = '<tr><td colspan="9">載入中…</td></tr>';
  try {
    // fix18-10-hotfix26-E（需求文件九）：所有區塊共用同一份回應，只打這一支 API。
    const res = await apiFetch('/api/line-analytics/health?' + params.toString());
    const json = await res.json();
    if (!json.success) { healthSummaryEl.textContent = json.message || '載入失敗'; return; }

    const health = json.health;
    const s = json.summary;
    // fix18-10-hotfix26-G1（需求文件八）：session_health 是新欄位，向下相容——
    // 若後端還沒提供（舊版），一律 fallback 回原本的 s.success_rate／
    // s.failure_rate，不可造成 undefined 或頁面錯誤。
    const sh = json.session_health || {};
    const systemHealthRate = Number.isFinite(Number(sh.system_health_rate))
      ? Number(sh.system_health_rate) : (s.success_rate != null ? s.success_rate : null);
    const systemFaultCount = Number.isFinite(Number(sh.system_fault_count))
      ? Number(sh.system_fault_count) : s.failed;
    const sessionExpiredCount = Number.isFinite(Number(sh.session_expired_count))
      ? Number(sh.session_expired_count) : 0;
    const configErrorCount = Number.isFinite(Number(sh.config_error_count)) ? Number(sh.config_error_count) : 0;
    const duplicateExpiredTokenSuspected = sh.duplicate_expired_token_suspected === true;

    const healthClass = health.status === 'healthy' ? 'line-diag-health--green' : (health.status === 'warning' ? 'line-diag-health--yellow' : (health.status === 'critical' ? 'line-diag-health--red' : ''));
    healthSummaryEl.className = `line-diag-health ${healthClass}`;
    // fix18-10-hotfix26-G1（需求文件二）：標題優先顯示「系統健康度」，不再只顯示
    // 原始成功率——原始成功率會把 EXPIRED_ID_TOKEN 這類可恢復事件也算進失敗，
    // 誤導成「成功率 50%」。
    healthSummaryEl.innerHTML = `Verify Status：${health.icon} ${health.text}　（系統健康度 ${systemHealthRate != null ? systemHealthRate + '%' : '—'}${sessionExpiredCount > 0 ? '，登入狀態過期 ' + sessionExpiredCount + ' 次' : ''}）`;

    healthDetailEl.innerHTML = `
      ${_lineDiagRow('最後成功時間', { level: s.last_success_at ? 'ok' : 'untested', text: s.last_success_at ? formatTaipeiDateTime(s.last_success_at, true) : '尚無紀錄' })}
      ${_lineDiagRow('最後失敗時間', { level: s.last_failure_at ? 'warn' : 'ok', text: s.last_failure_at ? formatTaipeiDateTime(s.last_failure_at, true) : '尚無紀錄' })}
      ${_lineDiagRow('最近 HTTP Status', { level: s.last_http_status == null ? 'untested' : (String(s.last_http_status).startsWith('2') ? 'ok' : 'warn'), text: s.last_http_status != null ? String(s.last_http_status) : '尚無資料' })}
      ${_lineDiagRow('系統 Verify 健康度', { level: systemHealthRate == null ? 'untested' : (systemHealthRate >= 95 ? 'ok' : 'warn'), text: systemHealthRate != null ? systemHealthRate + '%' : '尚無資料' })}
      ${_lineDiagRow('系統性失敗', { level: systemFaultCount > 0 ? 'warn' : 'ok', text: String(systemFaultCount) + ' 次' })}
      ${_lineDiagRow('使用者登入狀態過期', { level: sessionExpiredCount > 0 ? 'warn' : 'ok', text: String(sessionExpiredCount) + ' 次' })}
      ${_lineDiagRow('全部驗證成功率（含使用者 Token 過期）', { level: s.success_rate == null ? 'untested' : (s.success_rate >= 95 ? 'ok' : 'warn'), text: s.success_rate != null ? s.success_rate + '%' : '尚無資料' })}
      ${_lineDiagRow('全部驗證失敗率（含使用者 Token 過期）', { level: s.failure_rate == null ? 'untested' : (s.failure_rate <= 5 ? 'ok' : 'warn'), text: s.failure_rate != null ? s.failure_rate + '%' : '尚無資料' })}
      ${duplicateExpiredTokenSuspected ? `<div class="line-diag-detail">🟡 疑似重複提交同一枚過期 ID Token，可能存在前端 Token 重用問題。</div>` : ''}
      ${(health.reasons || []).map(r => `<div class="line-diag-detail">⚠️ ${r.replace(/</g,'&lt;')}</div>`).join('')}
    `;

    // fix18-10-hotfix26-G1（需求文件四）：把「系統錯誤」與「可恢復登入狀態事件」
    // 分開顯示，避免只有 Expired Token 時被誤讀成一般系統性 Verify Error。
    const RECOVERABLE_ERROR_LABELS = new Set(['Expired Token', 'Missing ID Token', 'Access Token Expired', 'LINE Relogin Required']);
    const breakdown = json.error_breakdown || [];
    const systemErrors = breakdown.filter(e => !RECOVERABLE_ERROR_LABELS.has(e.label));
    const sessionErrors = breakdown.filter(e => RECOVERABLE_ERROR_LABELS.has(e.label));
    errorStatsEl.innerHTML = breakdown.length ? `
      <div style="font-weight:600;margin-bottom:4px">系統錯誤統計</div>
      ${systemErrors.length ? systemErrors.map(e => _lineDiagRow(e.label, { level: e.count > 0 ? 'warn' : 'ok', text: e.count + ' 次' })).join('') : '<div class="line-diag-detail">目前期間內沒有系統錯誤</div>'}
      <div style="font-weight:600;margin:10px 0 4px">登入狀態事件（可恢復，非系統故障）</div>
      ${sessionErrors.length ? sessionErrors.map(e => _lineDiagRow(e.label, { level: 'warn', text: e.count + ' 次' })).join('') : '<div class="line-diag-detail">目前期間內沒有登入狀態過期事件</div>'}
      ${duplicateExpiredTokenSuspected ? `<div class="line-diag-detail">🟡 疑似重複提交同一枚過期 ID Token，可能存在前端 Token 重用問題。</div>` : ''}
    ` : '<div class="line-diag-row"><span class="line-diag-row__label">目前期間內沒有任何 Verify 失敗紀錄</span></div>';

    // fix18-10-hotfix26-G1（需求文件五）：摘要區欄位改為系統健康度導向，不再只
    // 顯示容易誤導的「成功率」。
    summaryEl.innerHTML = `
      ${_lineDiagRow('驗證總次數', { level: 'ok', text: String(s.total) })}
      ${_lineDiagRow('成功', { level: 'ok', text: String(s.success) })}
      ${_lineDiagRow('系統性失敗', { level: systemFaultCount > 0 ? 'warn' : 'ok', text: String(systemFaultCount) })}
      ${_lineDiagRow('登入狀態過期', { level: sessionExpiredCount > 0 ? 'warn' : 'ok', text: String(sessionExpiredCount) })}
      ${_lineDiagRow('系統健康度', { level: systemHealthRate == null ? 'untested' : (systemHealthRate >= 95 ? 'ok' : 'warn'), text: systemHealthRate != null ? systemHealthRate + '%' : '—' })}
      ${_lineDiagRow('全部驗證成功率', { level: s.success_rate == null ? 'untested' : (s.success_rate >= 95 ? 'ok' : 'warn'), text: s.success_rate != null ? s.success_rate + '%' : '—' })}
      <div style="font-weight:600;margin:8px 0 4px">主要失敗原因</div>
      ${breakdown.slice(0, 5).map(f => _lineDiagRow(f.label, { level: 'warn', text: f.count + ' 次' })).join('') || '<div class="line-diag-detail">尚無失敗紀錄</div>'}
    `;

    const funnelItems = (json.analytics && json.analytics.funnel) || [];
    const maxFunnelCount = Math.max(1, ...funnelItems.filter(f => f.tracked).map(f => f.count || 0));
    funnelEl.innerHTML = funnelItems.map(f => `
      <div class="line-diag-row">
        <span class="line-diag-row__label">${f.label}</span>
        <span class="line-diag-row__value">${f.tracked ? f.count : '⚪ 尚未追蹤'}${f.note ? ' <span class="muted" style="font-size:.75rem">（' + f.note + '）</span>' : ''}</span>
      </div>
      ${f.tracked ? `<div style="background:rgba(255,255,255,.08);border-radius:4px;height:6px;margin:2px 0 8px">
        <div style="background:#3b82f6;height:100%;border-radius:4px;width:${Math.round((f.count || 0) / maxFunnelCount * 100)}%"></div>
      </div>` : ''}`).join('');

    const modules = json.line_health || {};
    healthGridEl.innerHTML = [
      _laModuleRow('Login', modules.login), _laModuleRow('Verify', modules.verify),
      _laModuleRow('Messaging API', modules.messaging_api), _laModuleRow('Friendship', modules.friendship),
      _laModuleRow('LIFF', modules.liff),
    ].join('');

    const oaModules = json.oa_center || {};
    oaCenterEl.innerHTML = [
      _laModuleRow('LINE Login', oaModules.login), _laModuleRow('Verify', oaModules.verify),
      _laModuleRow('LIFF', oaModules.liff), _laModuleRow('Messaging API', oaModules.messaging_api),
      _laModuleRow('Friendship', oaModules.friendship), _laModuleRow('Member', oaModules.member),
      _laModuleRow('Timeline', oaModules.timeline), _laModuleRow('Coupon', oaModules.coupon),
      _laModuleRow('Rich Menu', oaModules.rich_menu), _laModuleRow('CRM', oaModules.crm),
    ].join('');

    // Verify Timeline（需求文件三）：時間／Store／Result／HTTP Status／Code／
    // Reason／Elapsed ms／Diagnostic Only／Identity 遮罩。不顯示任何 token。
    if (tbody) {
      const rows = json.timeline || [];
      tbody.innerHTML = rows.length ? rows.map(row => `
        <tr>
          <td>${formatTaipeiDateTime(row.created_at, true)}</td>
          <td>${(row.store || '').replace(/</g,'&lt;')}</td>
          <td>${row.result === 'Success' ? '🟢 Success' : '🔴 Failed'}</td>
          <td>${row.http_status}</td>
          <td>${row.code || '—'}</td>
          <td>${(row.reason || '—').replace(/</g,'&lt;')}</td>
          <td>${row.elapsed_ms != null ? row.elapsed_ms : '—'}</td>
          <td>${row.diagnostic_only ? '是' : '否'}</td>
          <td>${row.identity_masked || '—'}</td>
        </tr>`).join('') : '<tr><td colspan="9">尚無資料</td></tr>';
    }
  } catch (e) {
    healthSummaryEl.textContent = '網路錯誤';
    if (tbody) tbody.innerHTML = '<tr><td colspan="9">網路錯誤</td></tr>';
  }
}

// ===== fix18-10-hotfix26-C：好友三態／台灣時區 共用 helper =====
// 需求文件 C2：不可只靠顏色，必須同時有文字；不可用 truthy 判斷誤判 0/null。
function renderFriendStatus(value) {
  if (value === true || value === 1 || value === 'friend') {
    return { text: '好友', icon: '🟢', className: 'friend-status--yes' };
  }
  // fix18-10-hotfix28（根因修正）：後端有兩套「非好友」字串——
  // friendStatusLabel()（routes/line-member.js）回傳 'non_friend'，但
  // line_members.friend_status 欄位（utils/lineFriendSync.js／
  // utils/lineMemberStats.js 都寫這欄）存的是 'not_friend'。前端這裡只認
  // 'non_friend'，導致 friend_status='not_friend' 的會員被誤判成「未知」。
  // 兩種字串都接受，不去統一改欄位值（改值要動兩支既有寫入邏輯，風險更高）。
  // fix18-10-hotfix28（根因修正）：後端實際存在三種「非好友」字串——
  // friendStatusLabel()→'non_friend'；utils/lineMemberStats.js（LIFF 路徑）
  // →'not_friend'；utils/lineFriendSync.js（Webhook unfollow 路徑）→'blocked'。
  // 三個都是同一個語意（非好友／已封鎖），這裡全部接受，不去統一改任一支
  // 既有寫入邏輯的字串值（那樣要動兩套「不要重做」的既有系統，風險更高；
  // 前端這裡加寬判斷才是最小風險的修正）。
  if (value === false || value === 0 || value === 'non_friend' || value === 'not_friend' || value === 'blocked') {
    return { text: '非好友', icon: '🔴', className: 'friend-status--no' };
  }
  return { text: '尚未確認', icon: '⚪', className: 'friend-status--unknown' };
}
function friendStatusHtml(value) {
  const s = renderFriendStatus(value);
  return `<span class="${s.className}">${s.icon} ${s.text}</span>`;
}

// 需求文件 C6／C7：資料庫繼續存 UTC，只在前端顯示時轉 Asia/Taipei。
// SQL 端部分欄位是用 datetime('now','localtime') 寫入（無時區的
// 'YYYY-MM-DD HH:MM:SS'字串），JS 端部分欄位（friend_since／last_friend_check）
// 是用 new Date().toISOString() 寫入（帶 'Z' 的 UTC 字串）。parseUtcDate() 統一
// 把「看起來沒有時區資訊」的字串視為 UTC，避免瀏覽器誤當本地時間解析。
function parseUtcDate(value) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) {
    return new Date(value.replace(' ', 'T') + 'Z');
  }
  return new Date(value);
}
function formatTaipeiDateTime(value, includeSeconds = false) {
  if (!value) return '—';
  const date = parseUtcDate(value);
  if (Number.isNaN(date.getTime())) return '—';
  const options = {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  };
  if (includeSeconds) options.second = '2-digit';
  try { return new Intl.DateTimeFormat('zh-TW', options).format(date); } catch (e) { return '—'; }
}

// 需求文件 C8：CRM Timeline 事件中文顯示名稱。未知事件仍顯示原始 event_name，
// 不可整段消失（避免未來新增事件時，舊版前端把資料吃掉看不到）。
const LINE_MEMBER_EVENT_LABELS = {
  login: '登入',
  new_member: '建立會員',
  profile_updated: '更新會員資料',
  friend_added: '加入好友',
  friend_removed: '取消好友',
  friend_restored: '重新加入好友',
  friend_status_checked: '已確認官方帳號好友狀態',
  joined_official_account: '已加入 LINE 官方帳號',
  unfollowed_official_account: '已取消好友或封鎖官方帳號',
  first_cart: '第一次加入購物車',
  first_purchase: '首次購買',
  repeat_purchase: '回購',
  // fix18-10-hotfix28（需求文件十三／十五）：Webhook 路徑（utils/lineFriendSync.js）
  // 寫入 line_member_history 用的是 `friend_${eventType}` 命名，與上面 LIFF
  // 登入路徑的命名並存（同一份歷史表，兩種來源都要看得懂，不互相取代）。
  friend_follow: '加入好友（LINE Follow Webhook）',
  friend_unfollow: '封鎖官方帳號（LINE Unfollow Webhook）',
  friend_refollow: '重新加入好友（LINE Follow Webhook）',
  friend_friendship_verify_true: 'LIFF 確認為好友',
  friend_friendship_verify_false: 'LIFF 確認為非好友／已封鎖',
  friend_manual_verify_true: '後台手動確認為好友',
  friend_manual_verify_false: '後台手動確認為非好友／已封鎖',
};
function friendEventLabel(eventName) {
  return LINE_MEMBER_EVENT_LABELS[eventName] || eventName;
}

// fix18-10-hotfix26-F1（需求文件十三）：好友狀態最後一次成功查核的來源，
// 供 CRM 會員詳情頁顯示（不影響既有 CRM Layout，只是文字說明）。
const LINE_MEMBER_FRIEND_SOURCE_LABELS = {
  liff_friendship: 'LIFF 好友狀態查詢',
  login_verify: 'LINE 登入驗證',
  checkout_recheck: '結帳重新確認',
  manual_recheck: '手動重新確認',
  webhook_follow: 'LINE Webhook（加入好友）',
  webhook_unfollow: 'LINE Webhook（取消/封鎖）',
  unknown: '未知',
};
function friendSourceLabel(source) {
  if (!source) return '—';
  return LINE_MEMBER_FRIEND_SOURCE_LABELS[source] || source;
}

// ===== fix18-10-hotfix23-E：LINE 會員管理（列表 / CSV 匯出 / 詳情） =====
// fix18-10-hotfix26-C：新增好友狀態三態篩選（獨立於既有 lmFilterSelect 的
// friend/not_friend 語意，對應後端新的 friend_status query），change listener
// 只在 DOMContentLoaded 綁定一次（見檔案底部 initLineMemberFilterListeners()），
// 不在每次 loadLineMembersList() 內重複 addEventListener。
async function loadLineMembersList(resetPage) {
  const tbody = document.getElementById('lmTableBody');
  if (!tbody) return;
  if (resetPage) window._lmPage = 1;
  const page = window._lmPage || 1;
  const pageSize = 50;
  tbody.innerHTML = '<tr><td colspan="13">載入中…</td></tr>';
  const q = document.getElementById('lmSearchInput')?.value || '';
  const filter = document.getElementById('lmFilterSelect')?.value || '';
  const friendStatus = document.getElementById('lmFriendStatusSelect')?.value || '';
  const sort = document.getElementById('lmSortSelect')?.value || '';
  try {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (filter) params.set('filter', filter);
    if (friendStatus && friendStatus !== 'all') params.set('friend_status', friendStatus);
    if (sort) params.set('sort', sort);
    params.set('limit', String(pageSize));
    params.set('offset', String((page - 1) * pageSize));
    const res = await apiFetch('/api/line-member/members?' + params.toString());
    const json = await res.json();
    if (!json.success) { tbody.innerHTML = `<tr><td colspan="13">${json.message || '載入失敗'}</td></tr>`; return; }
    if (!json.data.length) { tbody.innerHTML = '<tr><td colspan="13">尚無資料</td></tr>'; return; }
    tbody.innerHTML = json.data.map(m => `
      <tr>
        <td>${(m.display_name || '').replace(/</g,'&lt;')}</td>
        <td>${m.line_user_id_masked}</td>
        <td>${friendStatusHtml(m.friend_status !== undefined ? m.friend_status : m.is_friend)}</td>
        <td>${m.is_blocked ? '🚫' : ''}</td>
        <td>${m.lifecycle_stage}</td>
        <td>${m.first_touch_source || ''}</td>
        <td>${m.last_touch_source || ''}</td>
        <td>${m.first_order_at ? formatTaipeiDateTime(m.first_order_at) : ''}</td>
        <td>${m.last_order_at ? formatTaipeiDateTime(m.last_order_at) : ''}</td>
        <td>${m.order_count || 0}</td>
        <td>NT$${Math.round(m.total_spent || 0)}</td>
        <td>NT$${Math.round(m.lifetime_value || 0)}</td>
        <td><button class="btn-secondary" onclick="openLineMemberDetail(${m.line_user_id_ref})">詳情</button></td>
      </tr>`).join('');
    renderLineMembersPager(json.total || 0, page, pageSize);
  } catch (e) {
    tbody.innerHTML = '<tr><td colspan="13">網路錯誤</td></tr>';
  }
}
function renderLineMembersPager(total, page, pageSize) {
  const el = document.getElementById('lmPager');
  if (!el) return;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  el.innerHTML = `
    <button class="btn-secondary" ${page <= 1 ? 'disabled' : ''} onclick="_lmGotoPage(${page - 1})">‹ 上一頁</button>
    <span style="margin:0 8px;font-size:.85rem;color:var(--text-secondary,#94a3b8)">第 ${page} / ${totalPages} 頁（共 ${total} 筆）</span>
    <button class="btn-secondary" ${page >= totalPages ? 'disabled' : ''} onclick="_lmGotoPage(${page + 1})">下一頁 ›</button>`;
}
function _lmGotoPage(p) { window._lmPage = Math.max(1, p); loadLineMembersList(false); }
// fix18-10-hotfix26-C：切換篩選（好友狀態／既有 filter／排序）一律回到第 1 頁，
// 但保留其他搜尋條件；change listener 只在頁面初始化時綁定一次。
function _lmFilterChanged() { loadLineMembersList(true); }
function initLineMemberFilterListeners() {
  const ids = ['lmFilterSelect', 'lmFriendStatusSelect', 'lmSortSelect'];
  ids.forEach(id => {
    const el = document.getElementById(id);
    if (el && !el._lmListenerBound) {
      el.addEventListener('change', _lmFilterChanged);
      el._lmListenerBound = true;
    }
  });
}
// fix18-10-hotfix23-E1：後台會員管理 API 強制 staff JWT，CSV 匯出改用
// downloadWithAuth()（apiFetch 帶 Authorization header → blob 下載），
// 不再用 window.open()（無法附加 Authorization header，且會把 token
// 暴露在 query string / 瀏覽器歷史紀錄中）。
function downloadLineMembersCsv() {
  downloadWithAuth('/api/line-member/members/export', 'line-members.csv');
}
// 保留舊名稱相容既有呼叫端（HTML 上可能還有 onclick="exportLineMembersCsv()"）
function exportLineMembersCsv() {
  downloadLineMembersCsv();
}
async function openLineMemberDetail(id) {
  const modal = document.getElementById('lmDetailModal');
  const body = document.getElementById('lmDetailBody');
  if (!modal || !body) return;
  modal.style.display = 'flex';
  body.innerHTML = '<div class="member-detail-modal__body">載入中…</div>';
  try {
    const res = await apiFetch('/api/line-member/members/' + id);
    const json = await res.json();
    if (!json.success) {
      body.innerHTML = `<div class="member-detail-modal__body">${(json.message || '載入失敗').replace(/</g,'&lt;')}</div>`;
      return;
    }
    const d = json.data;
    // fix18-10-hotfix26-C（需求文件 C4）：require_follow/meets_requirement 顯示規則，
    // null 不可顯示成「不符合」，只能顯示「無法確認」。
    const requireFollow = !!(d.require_friend || d.require_follow);
    const meetsRaw = d.meets_requirement;
    const meetsText = meetsRaw === true ? '符合' : (meetsRaw === false ? '不符合' : '無法確認');
    const lastFriendCheckAt = d.last_friend_check_at || d.last_friend_check;
    const timelineHtml = (d.timeline || []).length
      ? d.timeline.map(t => `
          <div class="member-detail-modal__timeline-item">
            <span class="ts">${formatTaipeiDateTime(t.created_at, true)}</span>${friendEventLabel(t.event_name)}
          </div>`).join('')
      : '<div class="member-detail-modal__timeline-item muted">尚無紀錄</div>';

    body.innerHTML = `
      <div class="member-detail-modal__header">
        <h3>${(d.display_name || '').replace(/</g,'&lt;')} <span class="muted" style="font-size:.75rem">${d.line_user_id_masked}</span></h3>
        <button class="member-detail-modal__close" onclick="closeLineMemberDetail()">✕ 關閉</button>
      </div>
      <div class="member-detail-modal__body">
        <div class="member-detail-modal__section">
          <h4>好友與官方帳號</h4>
          <div class="member-detail-modal__row"><span class="member-detail-modal__label">好友狀態</span><span class="member-detail-modal__value">${friendStatusHtml(d.friend_status !== undefined ? d.friend_status : d.is_friend)}</span></div>
          <div class="member-detail-modal__row"><span class="member-detail-modal__label">最後確認</span><span class="member-detail-modal__value">${formatTaipeiDateTime(lastFriendCheckAt)}（${friendSourceLabel(d.friend_source)}）</span></div>
          <div class="member-detail-modal__row"><span class="member-detail-modal__label">官方帳號要求</span><span class="member-detail-modal__value">${requireFollow ? '已啟用' : '未啟用'}</span></div>
          <div class="member-detail-modal__row"><span class="member-detail-modal__label">符合要求</span><span class="member-detail-modal__value">${meetsText}</span></div>
          <div class="member-detail-modal__row"><span class="member-detail-modal__label">加入好友</span><span class="member-detail-modal__value">${formatTaipeiDateTime(d.friend_since)}</span></div>
          <div class="member-detail-modal__row"><span class="member-detail-modal__label">封鎖</span><span class="member-detail-modal__value">${d.is_blocked ? '是' : '否'}</span></div>
        </div>
        <div class="member-detail-modal__section">
          <h4>登入與來源</h4>
          <div class="member-detail-modal__row"><span class="member-detail-modal__label">最後登入</span><span class="member-detail-modal__value">${formatTaipeiDateTime(d.last_login_at)}</span></div>
          <div class="member-detail-modal__row"><span class="member-detail-modal__label">首次來源</span><span class="member-detail-modal__value">${d.first_touch_source || '—'} / ${d.first_touch_campaign || '—'}</span></div>
          <div class="member-detail-modal__row"><span class="member-detail-modal__label">最後來源</span><span class="member-detail-modal__value">${d.last_touch_source || '—'} / ${d.last_touch_campaign || '—'}</span></div>
        </div>
        <div class="member-detail-modal__section">
          <h4>消費紀錄</h4>
          <div class="member-detail-modal__row"><span class="member-detail-modal__label">首次加購商品 ID</span><span class="member-detail-modal__value">${d.first_product_id ?? '—'}</span></div>
          <div class="member-detail-modal__row"><span class="member-detail-modal__label">首次加購</span><span class="member-detail-modal__value">${formatTaipeiDateTime(d.first_cart_at)}</span></div>
          <div class="member-detail-modal__row"><span class="member-detail-modal__label">首購</span><span class="member-detail-modal__value">${formatTaipeiDateTime(d.first_purchase_at)}</span></div>
          <div class="member-detail-modal__row"><span class="member-detail-modal__label">最後購買</span><span class="member-detail-modal__value">${formatTaipeiDateTime(d.last_purchase_at)}</span></div>
          <div class="member-detail-modal__row"><span class="member-detail-modal__label">訂單數</span><span class="member-detail-modal__value">${d.order_count}</span></div>
          <div class="member-detail-modal__row"><span class="member-detail-modal__label">累積消費</span><span class="member-detail-modal__value">NT$${Math.round(d.total_spent)}</span></div>
          <div class="member-detail-modal__row"><span class="member-detail-modal__label">平均客單</span><span class="member-detail-modal__value">NT$${Math.round(d.avg_order_value)}</span></div>
          <div class="member-detail-modal__row"><span class="member-detail-modal__label">LTV</span><span class="member-detail-modal__value">NT$${Math.round(d.lifetime_value)}</span></div>
          <div class="member-detail-modal__row"><span class="member-detail-modal__label">生命週期階段</span><span class="member-detail-modal__value">${d.lifecycle_stage}${d.inactive ? '（' + d.inactive + '）' : ''}</span></div>
        </div>
        <div class="member-detail-modal__section">
          <h4>CRM Timeline</h4>
          <div class="member-detail-modal__timeline">${timelineHtml}</div>
        </div>
      </div>
      <div class="member-detail-modal__footer">
        <button class="btn-secondary" onclick="closeLineMemberDetail()">關閉</button>
      </div>`;
  } catch (e) {
    body.innerHTML = '<div class="member-detail-modal__body">網路錯誤</div>';
  }
}
function closeLineMemberDetail() {
  const modal = document.getElementById('lmDetailModal');
  if (modal) modal.style.display = 'none';
}

async function loadProducts() {
  try {
    // fix16c-hotfix: 商品載入不依賴 inventory，inventory=false 時只跳過庫存 map
    const prodRes = await apiFetch('/api/products?enabled=1&_t=' + Date.now());
    const prodJson = await prodRes.json();

    // 僅在 inventory 有授權時才呼叫 /api/inventory（inventory=false 跳過，避免 403 toast）
    const invMap = {};
    if (hasFeature('inventory')) {
      try {
        const invRes  = await fetch('/api/inventory', {
          headers: { 'Authorization': 'Bearer ' + getToken(), 'Content-Type': 'application/json' }
        });
        if (invRes.ok) {
          const invJson = await invRes.json();
          if (invJson.success) {
            (invJson.data || []).forEach(iv => { invMap[iv.id] = iv; });
          }
        }
      } catch {} // 庫存不可用時靜默忽略
    }

    if (prodJson.success) {
      allProducts = prodJson.data.map(p => {
        // 合併 localStorage 圖片快取（base64 大圖）
        if (!p.image) {
          const local = getLocalImage(p.id);
          if (local) p = { ...p, image: local };
        }
        // 統一從 /api/inventory 取庫存數量
        const iv = invMap[p.id];
        if (iv) {
          // inventory 已包含單位換算後的正確數值
          p = {
            ...p,
            available_units: iv.available_units,
            available_grams: iv.current_stock_grams,
            is_low_stock:    iv.is_low_stock,
            is_out_of_stock: iv.is_out_of_stock,
            uses_ingredient: iv.uses_ingredient,
          };
        } else if (p.inventory_enabled && Number(p.allocated_grams) > 0 && !p.has_formula) {
          // fallback：商品自身庫存
          const freshUnits = Math.floor(Number(p.current_stock_grams) / Number(p.allocated_grams));
          p = {
            ...p,
            available_units: freshUnits,
            is_low_stock: freshUnits > 0 && freshUnits <= Number(p.low_stock_alert || 5),
            is_out_of_stock: freshUnits <= 0,
          };
        } else {
          p = { ...p, available_units: null, is_low_stock: false, is_out_of_stock: false };
        }
        return p;
      });
      // 保持目前篩選分類不變，重新渲染
      const activeCat = document.querySelector('.cat-btn.active')?.dataset?.cat || 'all';
      filteredProducts = activeCat === 'all' ? allProducts : allProducts.filter(p => p.category === activeCat);
      renderProductGrid();
    }
  } catch {
    showToast('商品載入失敗', 'error');
  }
}

// ===== 分類載入（供 POS Tab） =====
let allCategories = [];

async function loadCategories() {
  try {
    const res = await apiFetch('/api/categories?active=1');
    const json = await res.json();
    if (json.success) {
      allCategories = json.data;
      renderCategoryTabs();
    }
  } catch {}
}

function renderCategoryTabs() {
  const tabs = document.getElementById('categoryTabs');
  if (!tabs) return;
  tabs.innerHTML = `<button class="cat-btn active" data-cat="all" onclick="filterCategory('all')">全部</button>` +
    allCategories.map(c =>
      `<button class="cat-btn" data-cat="${escHtml(c.name)}" onclick="filterCategory('${escHtml(c.name)}')">${c.icon||''} ${escHtml(c.name)}</button>`
    ).join('');
}

function filterCategory(cat) {
  document.querySelectorAll('.cat-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.cat === cat);
  });
  filteredProducts = cat === 'all' ? allProducts : allProducts.filter(p => p.category === cat);
  renderProductGrid();
}

// 取得商品在目前模式的有效價格（含 fallback）
function getProductPrice(product, mode) {
  mode = mode || currentOrderMode || 'dine_in';
  if (mode === 'dine_in')  return Number(product.dine_in_price)  || Number(product.price) || 0;
  if (mode === 'takeout')  return Number(product.takeaway_price) || Number(product.dine_in_price) || Number(product.price) || 0;
  if (mode === 'delivery') return Number(product.delivery_price) || Number(product.takeaway_price) || Number(product.dine_in_price) || Number(product.price) || 0;
  return Number(product.price) || 0;
}

function renderProductGrid() {
  const grid = document.getElementById('productGrid');
  if (!filteredProducts.length) {
    grid.innerHTML = '<div class="loading-card">此分類暫無商品</div>';
    return;
  }
  const catEmoji = {};
  allCategories.forEach(c => { catEmoji[c.name] = c.icon || '📌'; });

  grid.innerHTML = filteredProducts.map(p => {
    const imgSrc = p.image || getLocalImage(p.id) || '';
    const imgHtml = imgSrc
      ? `<img class="product-card-img" src="${escAttr(imgSrc)}" alt="${escAttr(p.name)}"
            onerror="this.style.display='none';this.nextElementSibling.style.display='flex'">`
      : '';
    const placeholderHtml = `
      <div class="product-card-img-placeholder" ${imgSrc ? 'style="display:none"' : ''}>
        <span class="product-card-img-placeholder-icon">${catEmoji[p.category] || '🍽️'}</span>
        <span class="product-card-img-placeholder-cat">${p.category}</span>
      </div>`;

    // 庫存徽章 — 統一從 available_units 讀取（已由 loadProducts 從 /api/inventory 同步）
    let stockBadge = '';
    let soldOutClass = '';
    if (p.inventory_enabled && p.available_units !== null && p.available_units !== undefined) {
      const units    = p.available_units;
      const lowAlert = Number(p.low_stock_alert || 5);
      if (units <= 0) {
        soldOutClass = ' sold-out';
        stockBadge = `<div class="product-card-stock zero">🔴 售完</div>`;
      } else if (units <= lowAlert) {
        stockBadge = `<div class="product-card-stock low">🟡 剩 ${units} 份</div>`;
      } else {
        stockBadge = `<div class="product-card-stock ok">🟢 剩 ${units} 份</div>`;
      }
    }

    // 依目前模式顯示正確價格
    const modePrice = getProductPrice(p, currentOrderMode);
    const priceLabel = currentOrderMode === 'delivery' ? '<span class="delivery-price-tag">外送</span>' : '';

    return `
      <div class="product-card${soldOutClass}" id="pc-${p.id}" onclick="addToCart(${p.id})">
        <div class="product-card-img-wrap">
          ${imgHtml}
          ${placeholderHtml}
        </div>
        <div class="product-card-body">
          <div class="product-card-name">${escHtml(p.name)}</div>
          <div class="product-card-price">${priceLabel}$${modePrice}</div>
          ${stockBadge}
        </div>
      </div>`;
  }).join('');
}

// ===== 購物車 =====
function addToCart(productId) {
  const product = allProducts.find(p => p.id === productId);
  if (!product) return;

  // 即時庫存防護：已售完直接擋（使用已同步的 available_units）
  if (product.inventory_enabled && product.available_units !== null && product.available_units !== undefined) {
    const units = product.available_units;
    const alreadyInCart = cart.find(i => i.productId === productId)?.qty || 0;
    if (units <= 0) {
      showToast(`${product.name} 已售完`, 'error');
      return;
    }
    if (alreadyInCart >= units) {
      showToast(`${product.name} 庫存不足（最多 ${units} 份）`, 'error');
      return;
    }
  }

  // 動畫
  const card = document.getElementById('pc-' + productId);
  if (card) {
    card.classList.add('added');
    setTimeout(() => card.classList.remove('added'), 400);
  }

  const existing = cart.find(i => i.productId === productId);
  if (existing) {
    existing.qty++;
    existing.subtotal = existing.price * existing.qty;
  } else {
    // 使用當前模式價格（加入後不隨模式切換變動）
    const modePrice = getProductPrice(product, currentOrderMode);
    cart.push({
      productId,
      name: product.name,
      price: modePrice,
      orderMode: currentOrderMode,
      qty: 1,
      subtotal: modePrice
    });
  }
  renderCart();
}

function updateQty(productId, delta) {
  const idx = cart.findIndex(i => i.productId === productId);
  if (idx === -1) return;
  cart[idx].qty += delta;
  if (cart[idx].qty <= 0) {
    cart.splice(idx, 1);
  } else {
    cart[idx].subtotal = cart[idx].price * cart[idx].qty;
  }
  renderCart();
}

function removeFromCart(productId) {
  cart = cart.filter(i => i.productId !== productId);
  renderCart();
}

function clearCart() {
  cart = [];
  // 清空各模式欄位（容錯：元素可能不存在）
  const safeVal = (id) => { const el = document.getElementById(id); if (el) el.value = ''; };
  safeVal('customerPhone'); safeVal('customerName'); safeVal('orderNote');
  safeVal('tableNumber'); safeVal('guestCount');
  safeVal('pickupName'); safeVal('takeoutPhone'); safeVal('pickupTime'); safeVal('notetakeout');
  safeVal('deliveryName'); safeVal('deliveryPhone'); safeVal('deliveryAddress');
  safeVal('estimatedDelivery'); safeVal('notedelivery'); safeVal('platformOrderNo');
  document.querySelectorAll('.platform-chip').forEach(c => c.classList.remove('selected'));
  selectedPlatform = null;
  renderCart();
}

function renderCart() {
  const container = document.getElementById('cartItems');
  if (cart.length === 0) {
    container.innerHTML = `
      <div class="cart-empty">
        <span class="cart-empty-icon">🛒</span>
        <p>點選左側商品加入</p>
      </div>
    `;
  } else {
    container.innerHTML = cart.map(item => `
      <div class="cart-item">
        <div class="cart-item-name">${escHtml(item.name)}</div>
        <div class="cart-item-qty">
          <button class="qty-btn" onclick="updateQty(${item.productId}, -1)">−</button>
          <span class="qty-num">${item.qty}</span>
          <button class="qty-btn" onclick="updateQty(${item.productId}, 1)">＋</button>
        </div>
        <div class="cart-item-price">$${item.subtotal}</div>
        <button class="cart-item-del" onclick="removeFromCart(${item.productId})">✕</button>
      </div>
    `).join('');
  }

  const subtotal = cart.reduce((s, i) => s + i.subtotal, 0);
  document.getElementById('subtotalDisplay').textContent = '$' + subtotal;
  document.getElementById('totalDisplay').textContent = '$' + subtotal;

  // 更新找零面板應收金額
  const cashDue = document.getElementById('cashDue');
  if (cashDue) cashDue.textContent = 'NT$' + subtotal;

  updateCheckoutButton();
  calcChange();
  // 外送模式：同步更新抽成計算
  if (typeof updateDeliveryCalc === 'function') updateDeliveryCalc();
}

// ===== 現金找零計算 =====
function calcChange() {
  const total = cart.reduce((s, i) => s + i.subtotal, 0);
  const receivedEl = document.getElementById('receivedAmount');
  const changeEl   = document.getElementById('changeAmount');
  const warnEl     = document.getElementById('cashWarn');
  if (!receivedEl) return;

  const received = parseFloat(receivedEl.value) || 0;
  const change = received - total;

  if (changeEl) changeEl.textContent = change >= 0 ? 'NT$' + change : 'NT$0';
  if (warnEl)   warnEl.style.display = (received > 0 && change < 0) ? 'block' : 'none';
  updateCheckoutButton();
}

function updateCheckoutButton() {
  const btn = document.getElementById('checkoutBtn');
  if (!btn) return;
  const total = cart.reduce((s, i) => s + i.subtotal, 0);
  if (cart.length === 0) { btn.disabled = true; return; }
  if (selectedPayment === 'cash') {
    const received = parseFloat(document.getElementById('receivedAmount')?.value || '0') || 0;
    btn.disabled = received < total;
  } else {
    btn.disabled = false;
  }
}

function selectPayment(method) {
  selectedPayment = method;
  document.querySelectorAll('.pay-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.method === method);
  });
  const panel = document.getElementById('cashChangePanel');
  if (panel) panel.style.display = method === 'cash' ? 'block' : 'none';
  if (method !== 'cash') {
    const r = document.getElementById('receivedAmount');
    if (r) r.value = '';
    const w = document.getElementById('cashWarn');
    if (w) w.style.display = 'none';
  }
  updateCheckoutButton();
}

// ===== 動態付款方式 =====
async function loadPaymentMethods() {
  // fix16k: payment_methods feature gate
  if (!hasFeature('payment_methods')) {
    allPaymentMethods = [];
    renderPaymentMethods(); // will show feature disabled message
    return;
  }
  try {
    const res  = await apiFetch('/api/payment-methods?active=1');
    const json = await res.json();
    if (json.success) {
      allPaymentMethods = json.data;
      renderPaymentMethods();
    }
  } catch {}
}

function renderPaymentMethods() {
  const container = document.getElementById('paymentMethodsContainer');
  const warnEl    = document.getElementById('paymentWarn');
  if (!container) return;

  // 依當前模式過濾
  const modeKey = {
    dine_in:  'enable_for_dine_in',
    takeout:  'enable_for_takeout',
    delivery: 'enable_for_delivery',
  }[currentOrderMode] || 'enable_for_dine_in';

  const available = allPaymentMethods.filter(m => m.is_active && m[modeKey]);

  // fix16k: payment_methods feature gate
  if (!hasFeature('payment_methods')) {
    container.innerHTML = '';
    if (warnEl) {
      warnEl.textContent = '⚠️ 付款方式功能未啟用，請聯絡系統管理員';
      warnEl.style.display = 'block';
    }
    return;
  }
  if (!available.length) {
    container.innerHTML = '';
    if (warnEl) warnEl.style.display = 'block';
    return;
  }
  if (warnEl) warnEl.style.display = 'none';

  container.innerHTML = available.map(m =>
    `<button class="pay-btn${m.is_default && !selectedPayment ? ' active' : selectedPayment === m.code ? ' active' : ''}"
       data-method="${m.code}" onclick="selectPayment('${m.code}')">${m.icon} ${m.name}</button>`
  ).join('');

  // 若目前 selectedPayment 不在可用清單中，自動選預設
  if (!available.find(m => m.code === selectedPayment)) {
    const def = available.find(m => m.is_default) || available[0];
    if (def) selectPayment(def.code);
  }
}

// ===== 結帳 =====
async function checkout() {
  if (cart.length === 0) return;

  const subtotal = cart.reduce((s, i) => s + i.subtotal, 0);
  const isCash   = selectedPayment === 'cash';
  const receivedRaw = parseFloat(document.getElementById('receivedAmount')?.value || '0') || 0;
  const received = isCash ? receivedRaw : subtotal;
  const change   = isCash ? Math.max(0, received - subtotal) : 0;

  if (isCash && received < subtotal) {
    showToast('實收金額不足，無法結帳', 'error');
    return;
  }

  // 外送模式：必須選擇平台
  if (currentOrderMode === 'delivery' && !selectedPlatform) {
    showToast('請先選擇外送平台', 'error');
    return;
  }

  // 外送模式：平台單號必填
  if (currentOrderMode === 'delivery') {
    const pno = document.getElementById('platformOrderNo')?.value?.trim() || '';
    if (!pno) {
      showToast('請輸入外送單號', 'error');
      document.getElementById('platformOrderNo')?.focus();
      return;
    }
  }

  // 蒐集模式欄位
  let modeFields = {};
  if (currentOrderMode === 'dine_in') {
    modeFields = {
      table_number:  document.getElementById('tableNumber')?.value?.trim() || '',
      guest_count:   parseInt(document.getElementById('guestCount')?.value) || 0,
      note:          document.getElementById('notedinein')?.value?.trim() || '',
    };
  } else if (currentOrderMode === 'takeout') {
    modeFields = {
      pickup_name:  document.getElementById('pickupName')?.value?.trim() || '',
      customer_phone: document.getElementById('takeoutPhone')?.value?.trim() || '',
      pickup_time:  document.getElementById('pickupTime')?.value || '',
      note:         document.getElementById('notetakeout')?.value?.trim() || '',
    };
  } else if (currentOrderMode === 'delivery') {
    modeFields = {
      delivery_platform:  selectedPlatform?.name || '',
      platform_order_no:  document.getElementById('platformOrderNo')?.value?.trim() || '',
      customer_name:      document.getElementById('deliveryName')?.value?.trim() || '',
      customer_phone:     document.getElementById('deliveryPhone')?.value?.trim() || '',
      delivery_address:   document.getElementById('deliveryAddress')?.value?.trim() || '',
      estimated_delivery: document.getElementById('estimatedDelivery')?.value || '',
      note:               document.getElementById('notedelivery')?.value?.trim() || '',
    };
  }

  const btn = document.getElementById('checkoutBtn');
  btn.disabled = true;
  btn.textContent = '處理中...';

  const payload = {
    items: cart.map(i => ({
      productId: i.productId,
      name: i.name,
      price: i.price,
      qty: i.qty,
      subtotal: i.subtotal
    })),
    payment_method: selectedPayment,
    order_mode: currentOrderMode,
    order_status: currentOrderMode === 'delivery' ? 'preparing' : 'completed',
    received_amount: received,
    change_amount: change,
    ...modeFields,
  };

  try {
    const res = await apiFetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const json = await res.json();

    if (json.success) {
      currentOrderForPrint = json.data;
      showReceiptModal(json.data);
      clearCart();
      const r = document.getElementById('receivedAmount');
      if (r) r.value = '';
      calcChange();
      _invProducts = [];
      loadProducts();
      // 結帳成功後立即刷新庫存（不等下一個 10 秒週期）
      refreshInventoryForProducts();
    } else {
      showToast('結帳失敗：' + (json.message || '未知錯誤'), 'error');
    }
  } catch {
    showToast('網路錯誤，請重試', 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '結帳';
  }
}

// ===== 收據 Modal =====
function showReceiptModal(order) {
  const payLabel = {
    cash:'💵 現金', linepay:'💚 LINE Pay', card:'💳 刷卡',
    transfer:'🏦 轉帳', jkopay:'🟠 街口', platform:'📱 平台'
  };
  document.getElementById('receiptShopName').textContent = settings.shop_name || '餐車 POS';
  document.getElementById('receiptOrderNum').textContent = '訂單：' + order.order_number;
  document.getElementById('receiptTime').textContent = twTime(order.created_at,'datetime');
  document.getElementById('receiptPayment').textContent = payLabel[order.payment_method] || order.payment_method;
  document.getElementById('receiptTotal').textContent = 'NT$' + order.total;
  document.getElementById('receiptFooter').textContent = settings.receipt_footer || '感謝您的光臨！';

  // 模式資訊
  const modeInfo = [];
  if (order.order_mode === 'dine_in' && order.table_number) modeInfo.push(`桌號：${order.table_number}`);
  if (order.order_mode === 'takeout' && order.pickup_name)  modeInfo.push(`取餐人：${order.pickup_name}`);
  // pickup_time：LINE 訂單取餐時間（有值且非「盡快」才顯示）
  if (order.pickup_time && order.pickup_time.trim() && order.pickup_time !== '盡快')
    modeInfo.push(`⏰ 取餐時間：${order.pickup_time}`);
  else if (order.pickup_time === '盡快')
    modeInfo.push(`⏰ 取餐時間：盡快`);
  if (order.order_mode === 'delivery') {
    if (order.delivery_platform) modeInfo.push(`平台：${order.delivery_platform}`);
    if (order.delivery_address)  modeInfo.push(`地址：${order.delivery_address}`);
    if (order.platform_commission_rate > 0) {
      modeInfo.push(`抽成：${order.platform_commission_rate}%（NT$${order.platform_commission_amount}）`);
      modeInfo.push(`店家實收：NT$${order.store_actual_income}`);
    }
  }

  // 現金找零
  const isCash = order.payment_method === 'cash';
  const recvRow   = document.getElementById('receiptReceivedRow');
  const changeRow = document.getElementById('receiptChangeRow');
  if (recvRow)   recvRow.style.display   = isCash ? 'flex' : 'none';
  if (changeRow) changeRow.style.display = isCash ? 'flex' : 'none';
  if (isCash) {
    const recv = document.getElementById('receiptReceived');
    const chng = document.getElementById('receiptChange');
    if (recv) recv.textContent = 'NT$' + (order.received_amount || 0);
    if (chng) chng.textContent = 'NT$' + (order.change_amount   || 0);
  }

  const body = document.getElementById('receiptBody');
  body.innerHTML =
    (modeInfo.length ? `<div style="font-size:12px;color:var(--text-muted);padding:6px 0;border-bottom:1px dashed #333;margin-bottom:6px">${modeInfo.join('　')}</div>` : '') +
    order.items.map(i => `
      <div class="receipt-item">
        <span class="receipt-item-name">${escHtml(i.name)}</span>
        <span class="receipt-item-qty">x${i.qty}</span>
        <span class="receipt-item-price">$${i.subtotal}</span>
      </div>`).join('');

  document.getElementById('successModal').classList.add('open');

  // 顯示自動列印提示
  const msgEl = document.getElementById('printStatusMsg');
  if (msgEl) {
    const autoPrint = settings.auto_print;
    if (autoPrint) {
      msgEl.style.display = 'block';
      msgEl.style.color = 'var(--success)';
      msgEl.textContent = '✅ 已送出自動列印';
    } else {
      msgEl.style.display = 'none';
    }
  }
}

function closeSuccess() {
  document.getElementById('successModal').classList.remove('open');
  currentOrderForPrint = null;
}

// 「完成」按鈕：只關閉 modal，列印已在建立訂單後自動執行
function completeCheckout() {
  closeSuccess();
}

function printReceipt() {
  if (!currentOrderForPrint) return;
  openPrintWindow(currentOrderForPrint);
  // 同時呼叫後端 ESC/POS 列印
  if (currentOrderForPrint.id) {
    apiFetch(`/api/orders/${currentOrderForPrint.id}/reprint`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'receipt' })
    }).then(r => r.json()).then(j => {
      if (j?.printResult?.success === false) showToast('ESC/POS: ' + (j.printResult.message || '列印失敗'), 'error');
    }).catch(() => {});
  }
}

function printOrderReceipt() {
  if (!currentOrderForPrint) return;
  openPrintWindow(currentOrderForPrint);
}

function openPrintWindow(order, printType='receipt') {
  const payLabel = { cash: '現金', linepay: 'LINE Pay', card: '刷卡', transfer: '轉帳', jkopay: '街口', platform: '平台付款' };
  const modeLabel = { dine_in: '內用', takeout: '外帶', delivery: '外送' };
  const shopName = settings.shop_name || '餐車 POS';
  const footer = settings.receipt_footer || '感謝您的光臨！';
  const isVoid = order.status === 'void';
  const isCash = order.payment_method === 'cash';
  const mode   = modeLabel[order.order_mode] || '';

  const itemsHtml = order.items.map(i =>
    `<tr>
       <td>${escHtml(i.name)}</td>
       <td style="text-align:center">x${i.qty}</td>
       <td style="text-align:center">$${i.price||''}</td>
       <td style="text-align:right">$${i.subtotal}</td>
     </tr>`
  ).join('');

  const cashRows = isCash ? `
    <tr><td>實收</td><td colspan="3" style="text-align:right">NT$${order.received_amount || 0}</td></tr>
    <tr><td>找零</td><td colspan="3" style="text-align:right">NT$${order.change_amount || 0}</td></tr>
  ` : '';

  const voidBanner = isVoid ? `<p style="text-align:center;color:red;font-size:16px;font-weight:bold;border:2px solid red;padding:4px;margin:6px 0">【 已作廢 】</p>` : '';

  // 外送資訊區塊
  const deliveryRows = order.order_mode === 'delivery' ? `
    ${order.delivery_platform ? `<tr><td>外送平台</td><td colspan="3" style="text-align:right">${escHtml(order.delivery_platform)}</td></tr>` : ''}
    ${order.platform_order_no ? `<tr><td>平台單號</td><td colspan="3" style="text-align:right">${escHtml(order.platform_order_no)}</td></tr>` : ''}
    ${order.customer_name     ? `<tr><td>顧客</td><td colspan="3" style="text-align:right">${escHtml(order.customer_name)}</td></tr>` : ''}
    ${order.customer_phone    ? `<tr><td>電話</td><td colspan="3" style="text-align:right">${escHtml(order.customer_phone)}</td></tr>` : ''}
    ${order.delivery_address  ? `<tr><td>地址</td><td colspan="3" style="text-align:right">${escHtml(order.delivery_address)}</td></tr>` : ''}
    ${order.pickup_time       ? `<tr><td>⏰取餐時間</td><td colspan="3" style="text-align:right">${escHtml(order.pickup_time)}</td></tr>` : ''}
  ` : order.order_mode === 'dine_in' && order.table_number ? `
    <tr><td>桌號</td><td colspan="3" style="text-align:right">${escHtml(order.table_number)}</td></tr>
  ` : order.order_mode === 'takeout' ? `
    ${order.pickup_name ? `<tr><td>取餐人</td><td colspan="3" style="text-align:right">${escHtml(order.pickup_name)}</td></tr>` : ''}
    ${order.pickup_time ? `<tr><td>⏰取餐時間</td><td colspan="3" style="text-align:right">${escHtml(order.pickup_time)}</td></tr>` : ''}
  ` : '';

  const html = `<!DOCTYPE html><html><head>
    <meta charset="UTF-8">
    <title>${isVoid ? '[作廢]' : ''}訂單收據</title>
    <style>
      body { font-family: monospace; font-size: 13px; width: 80mm; margin: 0 auto; padding: 8px; }
      h2 { text-align: center; font-size: 18px; margin: 0 0 2px; }
      .center { text-align: center; }
      .mode { text-align: center; font-size: 12px; margin-bottom: 4px; }
      .dashed { border-top: 1px dashed #000; margin: 6px 0; }
      table { width: 100%; border-collapse: collapse; }
      td { padding: 2px 2px; font-size: 12px; }
      .total { font-size: 15px; font-weight: bold; }
      @media print { @page { margin: 0; } body { padding: 0; } }
    </style>
  </head><body>
    <h2>${shopName}</h2>
    ${mode ? `<div class="mode">【${mode}】</div>` : ''}
    ${voidBanner}
    <p class="center" style="font-size:11px">訂單：${order.order_number}</p>
    <p class="center" style="font-size:11px">${twTime(order.created_at,'datetime')}</p>
    <div class="dashed"></div>
    <table>
      <tr style="font-weight:bold;border-bottom:1px solid #000"><td>品項</td><td style="text-align:center">數量</td><td style="text-align:center">單價</td><td style="text-align:right">小計</td></tr>
      ${itemsHtml}
    </table>
    <div class="dashed"></div>
    <table>
      ${deliveryRows}
      <tr><td>付款方式</td><td colspan="3" style="text-align:right">${payLabel[order.payment_method] || order.payment_method}</td></tr>
      ${order.note ? `<tr><td>備註</td><td colspan="3" style="text-align:right">${escHtml(order.note)}</td></tr>` : ''}
    </table>
    <div class="dashed"></div>
    <table>
      <tr class="total"><td>應收</td><td colspan="3" style="text-align:right">NT$${order.total}</td></tr>
      ${cashRows}
    </table>
    ${order.order_mode === 'delivery' && Number(order.platform_commission_amount) > 0 ? `
    <div class="dashed"></div>
    <table>
      <tr><td>平台抽成(${order.platform_commission_rate}%)</td><td colspan="3" style="text-align:right">NT$${order.platform_commission_amount}</td></tr>
      <tr><td>店家實收</td><td colspan="3" style="text-align:right">NT$${order.store_actual_income}</td></tr>
    </table>` : ''}
    <div class="dashed"></div>
    <p class="center" style="font-size:12px">${footer}</p>
    <script>window.onload = () => { window.print(); setTimeout(() => window.close(), 1200); }</scr` + `ipt>
  </body></html>`;

  const w = window.open('', '_blank', 'width=420,height=700');
  if (w) { w.document.write(html); w.document.close(); }
  else { showToast('無法開啟列印視窗，請允許彈出視窗', 'error'); }
}

// ===== 日期區間控制 =====
let currentDateRange = 'today';

function setDateRange(range) {
  currentDateRange = range;
  document.querySelectorAll('.shortcut-btn').forEach(b => b.classList.toggle('active', b.dataset.range === range));
  const customDiv = document.getElementById('customDateRange');
  if (customDiv) customDiv.style.display = range === 'custom' ? 'flex' : 'none';
  // fix18-10-hotfix21：單日查詢，顯示單一日期選擇器，不可與區間查詢混用
  const singleDiv = document.getElementById('singleDateRange');
  if (singleDiv) singleDiv.style.display = range === 'single' ? 'flex' : 'none';
  if (range === 'single') {
    const el = document.getElementById('singleDate');
    if (el && !el.value) el.value = twTodayStr();
    applySingleDateRange();
    return;
  }
  // fix18-04：用台北時間避免 UTC 時差
  const today = new Date(new Date().toLocaleString('en-US', {timeZone:'Asia/Taipei'}));
  const fmt = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  let from = fmt(today), to = fmt(today);
  if (range === 'yesterday') { const y = new Date(today); y.setDate(y.getDate()-1); from = to = fmt(y); }
  else if (range === 'week') { const mon = new Date(today); mon.setDate(today.getDate()-today.getDay()+(today.getDay()===0?-6:1)); from = fmt(mon); to = fmt(today); }
  else if (range === 'month') { from = fmt(new Date(today.getFullYear(),today.getMonth(),1)); to = fmt(today); }
  else if (range === 'lastmonth') {
    const firstOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);
    const lastMonthFirst = new Date(firstOfMonth); lastMonthFirst.setMonth(lastMonthFirst.getMonth()-1);
    const lastMonthLast  = new Date(firstOfMonth); lastMonthLast.setDate(0);
    from = fmt(lastMonthFirst); to = fmt(lastMonthLast);
  }
  const fromEl = document.getElementById('dateFrom'); const toEl = document.getElementById('dateTo');
  if (fromEl && range !== 'custom') fromEl.value = from;
  if (toEl   && range !== 'custom') toEl.value   = to;
  if (range !== 'custom') loadCurrentOrderTab();
}

// fix18-10-hotfix21：套用單日查詢——直接把 dateFrom/dateTo 設成同一天，
// 讓既有的 loadOrders / loadDeliveryReport / loadOrderRecShipping 完全不用修改就能支援單日。
function applySingleDateRange() {
  const d = document.getElementById('singleDate')?.value || twTodayStr();
  const fromEl = document.getElementById('dateFrom'); const toEl = document.getElementById('dateTo');
  if (fromEl) fromEl.value = d;
  if (toEl)   toEl.value   = d;
  loadCurrentOrderTab();
}

// ===== 訂單分頁切換 =====
function switchOrderTab(tab) {
  currentOrderTab = tab;
  // fix18-07：切換分頁時同步更新 currentOrderView
  if (tab === 'delivery') currentOrderView = 'delivery';
  else if (tab === 'pos') currentOrderView = 'takeout';
  else if (tab === 'shipping') currentOrderView = 'shipping';
  else currentOrderView = 'all';
  document.querySelectorAll('.order-tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.getElementById('order-tab-all').style.display      = (tab === 'delivery' || tab === 'shipping') ? 'none' : 'block';
  document.getElementById('order-tab-delivery').style.display = tab === 'delivery' ? 'block' : 'none';
  const shipPanel = document.getElementById('order-tab-shipping');
  if (shipPanel) shipPanel.style.display = tab === 'shipping' ? 'block' : 'none';
  // fix18-09B：切換分頁時重置折扣篩選
  currentDiscountFilter = 'all';
  document.querySelectorAll('.disc-filter-btn[data-filter]').forEach(b => b.classList.toggle('active', b.dataset.filter === 'all'));
  refreshCurrentOrderView();
}

// fix18-10-hotfix19：統一刷新函式，依 currentOrderView 決定呼叫哪個載入函式
function refreshCurrentOrderView() {
  switch (currentOrderView) {
    case 'delivery':
      loadDeliveryReport();
      break;
    case 'takeout':
      loadOrders('pos');
      break;
    case 'shipping':
      // fix18-10-hotfix20：訂單紀錄頁改用簡潔版宅配列表；完整物流處理請至「LINE 預購管理→冷藏宅配」
      loadOrderRecShipping();
      break;
    default:
      loadOrders(null);
  }
}

function loadCurrentOrderTab() {
  refreshCurrentOrderView();
}

// fix18-09E：折扣分類動態版（從 allDiscountCategories 讀取，fallback 預設）
const DISCOUNT_CATEGORY_DISPLAY_FALLBACK = {
  none: '無折扣', marketing: '廣告行銷', product_promo: '商品活動',
  complaint: '客訴補償', loyalty: '老客優惠', staff_family: '員工親友',
  platform_promo: '平台活動', other: '其他'
};
// 動態取得分類顯示名稱（優先 DB，fallback 預設）
function getDiscountCategoryDisplay(code) {
  if (!code || code === 'none') return '無折扣';
  if (allDiscountCategories.length) {
    const found = allDiscountCategories.find(c => c.code === code);
    if (found) return found.name;
  }
  return DISCOUNT_CATEGORY_DISPLAY_FALLBACK[code] || code;
}
// 相容舊呼叫：DISCOUNT_CATEGORY_DISPLAY[cat] 改成 proxy
const DISCOUNT_CATEGORY_DISPLAY = new Proxy(DISCOUNT_CATEGORY_DISPLAY_FALLBACK, {
  get(target, key) {
    if (allDiscountCategories.length) {
      const found = allDiscountCategories.find(c => c.code === key);
      if (found) return found.name;
    }
    return target[key];
  }
});

function normalizeDiscountCategory(value) {
  if (!value || value === '' || value === 'undefined') return 'none';
  const v = String(value).trim().toLowerCase();
  if (v === 'none') return 'none';
  // fix18-09E：動態分類支援
  if (allDiscountCategories.length) {
    const found = allDiscountCategories.find(c => c.code === v);
    if (found) return found.code;
  }
  // fallback 預設 code 列表
  const defaults = ['marketing','product_promo','complaint','loyalty','staff_family','platform_promo','other'];
  return defaults.includes(v) ? v : v; // 保留原始值，讓歷史資料顯示
}
// fix18-09B：折扣篩選邏輯
function applyDiscountFilter(orders, filter) {
  if (!filter || filter === 'all') return orders;
  if (filter === 'has_discount') return orders.filter(o => Number(o.discount_amount || 0) > 0);
  if (filter === 'no_discount')  return orders.filter(o => Number(o.discount_amount || 0) <= 0);
  // 分類篩選
  return orders.filter(o => {
    if (Number(o.discount_amount || 0) <= 0) return false;
    return normalizeDiscountCategory(o.discount_category) === filter;
  });
}

// fix18-09B：設定折扣篩選並刷新列表
function setDiscountFilter(filter) {
  currentDiscountFilter = filter;
  // 更新 button active 狀態
  document.querySelectorAll('.disc-filter-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.filter === filter);
  });
  // 用快取重新 render（不重新請求 API）
  const filtered = applyDiscountFilter(_allOrdersCache, filter);
  if (currentOrderView === 'delivery') {
    renderDeliveryTable(filtered);
  } else {
    renderOrdersTable(filtered);
  }
}

// fix18-09B：開啟折扣明細彈窗
function openDiscountDetail() {
  const orders = (_allOrdersCache || []).filter(o => {
    if (o.status === 'void' || o.order_status === 'cancelled') return false;
    if (o.order_mode === 'delivery' && o.delivery_status === 'cancelled') return false;
    return Number(o.discount_amount || 0) > 0;
  }).sort((a, b) => Number(b.discount_amount) - Number(a.discount_amount));

  const totalDisc = orders.reduce((s, o) => s + Number(o.discount_amount || 0), 0);
  document.getElementById('discDetailTitle').textContent = `共 ${orders.length} 筆，折扣總額 NT$${Math.round(totalDisc)}`;
  document.getElementById('discDetailSummary').innerHTML =
    `<span style="color:var(--text-secondary)">篩選範圍：</span> 目前分頁所有有折扣訂單（${orders.length} 筆）｜折扣合計：<span style="color:var(--danger);font-weight:700">NT$${Math.round(totalDisc)}</span>`;

  document.getElementById('discDetailBody').innerHTML = orders.length
    ? orders.map(o => {
        const disc = Number(o.discount_amount || 0);
        const cat = normalizeDiscountCategory(o.discount_category);
        const catLabel = DISCOUNT_CATEGORY_DISPLAY[cat] || '—';
        const dateStr = o.created_at ? o.created_at.slice(0, 10) : '—';
        // fix18-09C：顯示折扣活動、折扣商品
        const campaignName = o.discount_campaign_name || '—';
        // fix18-09D：多商品
        const _pnms = Array.isArray(o.discount_product_names)&&o.discount_product_names.length
          ? o.discount_product_names
          : (o.discount_product_name ? o.discount_product_name.split('、').map(s=>s.trim()).filter(Boolean) : []);
        const _isProd = (o.discount_target_type==='products'||o.discount_target_type==='product');
        const productName  = (_isProd && _pnms.length) ? _pnms.join('、') : '整張訂單';
        return `<tr>
          <td style="font-size:12px;color:#999;white-space:nowrap">${dateStr}</td>
          <td><span class="order-num" style="font-size:12px">${escHtml(o.order_number)}</span></td>
          <td style="font-size:12px;color:var(--text-secondary)">${escHtml(campaignName)}</td>
          <td style="font-size:12px;color:var(--text-secondary)">${escHtml(productName)}</td>
          <td style="font-family:monospace;color:var(--danger);font-weight:700">-NT$${disc}</td>
          <td>${cat && cat !== 'none' ? `<span class="disc-badge disc-badge-${cat}">${catLabel}</span>` : '<span style="color:var(--text-muted);font-size:12px">—</span>'}</td>
          <td style="font-size:12px;color:var(--text-secondary);max-width:120px">${escHtml(o.discount_note || '—')}</td>
        </tr>`;
      }).join('')
    : '<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:16px">無折扣訂單</td></tr>';

  document.getElementById('discountDetailModal').classList.add('open');
}

function closeDiscountDetail() {
  document.getElementById('discountDetailModal').classList.remove('open');
}


// ===== 訂單頁 =====
// 計算統計（從前端已篩選 orders 陣列計算，確保列表與統計一致）
function calcStatsFromOrders(orders) {
  // 排除作廢
  const valid = orders.filter(o => {
    if (o.status === 'void') return false;
    if (o.order_status === 'cancelled') return false;
    // 外送訂單：只有 delivery_status=completed 才計入；cancelled 排除；preparing/delivering 仍計入（進行中）
    if (o.order_mode === 'delivery' && o.delivery_status === 'cancelled') return false;
    return true;
  });
  const order_count        = valid.length;
  const total_revenue      = valid.reduce((s, o) => s + Number(o.total || 0), 0);
  const total_discount     = valid.reduce((s, o) => s + Number(o.discount_amount || 0), 0);
  const total_original     = valid.reduce((s, o) => {
    const disc = Number(o.discount_amount || 0);
    const tot  = Number(o.total || 0);
    return s + (o.original_total ? Number(o.original_total) : tot + disc);
  }, 0);
  const avg_order          = order_count > 0 ? total_revenue / order_count : 0;
  const total_commission   = valid.reduce((s, o) => s + Number(o.platform_commission_amount || 0), 0);
  const total_store_income = valid.reduce((s, o) => s + Number(o.store_actual_income || o.total || 0), 0);

  // 熱賣商品
  const productMap = {};
  valid.forEach(o => {
    const items = typeof o.items === 'string' ? JSON.parse(o.items) : (o.items || []);
    items.forEach(item => {
      if (!productMap[item.name]) productMap[item.name] = { name: item.name, qty: 0, revenue: 0 };
      productMap[item.name].qty    += Number(item.qty || 0);
      productMap[item.name].revenue += Number(item.subtotal || 0);
    });
  });
  const top_products = Object.values(productMap).sort((a, b) => b.qty - a.qty).slice(0, 5);

  // fix18-09：折扣分類統計
  const discount_by_category = {};
  valid.forEach(o => {
    const disc = Number(o.discount_amount || 0);
    if (disc <= 0) return;
    const cat = normalizeDiscountCategory(o.discount_category);
    if (!discount_by_category[cat]) discount_by_category[cat] = 0;
    discount_by_category[cat] += disc;
  });

  return { order_count, total_revenue, total_discount, total_original, avg_order,
           total_commission, total_store_income, top_products, discount_by_category };
}

async function loadOrders(modeFilter) {
  const from = document.getElementById('dateFrom')?.value;
  const to   = document.getElementById('dateTo')?.value;
  // fix18-04：用台北時間 today，避免 UTC 時差導致 LINE 訂單消失
  const today = twTodayStr();
  const dateFrom = from || today, dateTo = to || today;
  try {
    const res = await apiFetch(`/api/orders?date_from=${dateFrom}&date_to=${dateTo}`);
    const json = await res.json();
    let orders = json.success ? json.data : [];

    // 依分頁過濾
    if (modeFilter === 'pos') {
      // fix18-10-hotfix21：內用/外帶只顯示 dine_in / takeout / pos / line_takeout，
      // 不得包含外送（delivery / line_delivery）與冷藏宅配（shipping / line_shipping）
      orders = orders.filter(o => {
        const isDelivery = o.order_mode === 'delivery';
        const isShipping = o.order_mode === 'shipping'
          || o.fulfillment_type === 'shipping'
          || o.order_source === 'line_shipping'
          || (o.order_number && String(o.order_number).startsWith('SHIP-'));
        return !isDelivery && !isShipping;
      });
    }
    // 全部訂單：不過濾（POS / LINE 外帶 / LINE 外送 / 冷藏宅配 / Uber / Panda / 其他 全部顯示）

    // fix18-09B：儲存全部訂單快取（供折扣篩選 & 明細彈窗使用）
    _allOrdersCache = orders;

    // 從篩選後的 orders 計算統計（確保列表與統計一致）
    const stats = calcStatsFromOrders(orders);

    // fix18-09B：套用折扣篩選後再 render 列表
    const filteredOrders = applyDiscountFilter(orders, currentDiscountFilter);
    renderOrdersTable(filteredOrders);
    renderStatCards(stats, orders);
    try { loadLinePayReview(); } catch (e) {}
  } catch { showToast('訂單載入失敗', 'error'); }
}

// ── R54.4／MBV2-HF1-C5.2：LINE Pay 付款待核對 ─────────────────────────────
// 付款結果不明（回應遺失、重複交易代碼、本機保存失敗）、付款後已取消（待退款）、重複付款、待補齊的本機紀錄。
// 「核對」只做官方唯讀查詢，不發起 Confirm、不退款；權限：店家 JWT＋付款 API 功能（與付款設定相同）。
const LP_REVIEW_REASON = {
  confirm_no_response: '確認付款時沒有收到回應', confirm_unparseable: '確認付款的回應無法解析', local_commit_failed: '金流已付款，本機保存失敗',
  pre_confirm_save_failed: '送出確認前保存失敗', merchant_changed: 'LINE Pay 商家設定已更換', paid_after_cancel_needs_refund: '付款完成時訂單已取消，需退款',
  double_payment_needs_refund: '同一訂單重複付款，需退款', upgrade_confirming_unknown: '升級前付款確認中斷', upgrade_failed_unverified: '升級前標記失敗，未經查詢核對',
  imported_pending: '搬家匯入的待核對付款', imported_history: '搬家匯入的歷史付款',
  c53_quarantine: '升級前標記為失敗／未付款，但仍可能已付款（已隔離待核對）', legacy_unverified: '舊版付款，處理階段不明（只做唯讀核對）',
  confirm_response_incomplete: '確認付款回應資料不完整', confirm_response_mismatch: '確認付款回應資料不符',
  // C5.4：快閃付款
  confirm_network: '確認付款時沒有收到回應（網路／逾時）', confirm_incomplete: '確認付款回應資料不完整或不符', interrupted: '送出確認後程序中斷',
  paid_after_close_needs_refund: '付款完成時訂單已取消或逾時，需退款', c54_quarantine: '升級前標記為失敗，但仍可能已付款（已隔離待核對）',
  c54_legacy_expired_unverified: '升級前逾時，未經查詢核對（可唯讀核對）', legacy_unverified_timeout: '舊版付款逾時，處理階段不明（只做唯讀核對）',
};
function _lpReasonText(r) {
  const s = String(r || ''); const k = Object.keys(LP_REVIEW_REASON).find((x) => s.startsWith(x));
  if (k) return LP_REVIEW_REASON[k];
  if (s.startsWith('confirm_code_')) return '確認付款回傳代碼 ' + s.slice(13).split('|')[0] + '（結果不明）';
  if (s.startsWith('inquiry_')) return '查詢核對：' + s.slice(8);
  return s || '待核對';
}
let _lpReviewBusy = false;
// R54.4／MBV2-HF1-C5.4：伺服器統一付款顯示狀態（payment_display）的後台徽章；沒有時（舊 API 回應）退回原本的付款欄位判斷
const _C54_PAY_COLORS = { success: '#27AE60', danger: '#E74C3C', warning: '#f59e0b', info: '#2980B9', muted: '#64748b' };
function c54PayBadge(o, opts) {
  const d = o && o.payment_display;
  if (!d || !d.label) return '';
  const small = !opts || opts.small !== false;
  const bg = _C54_PAY_COLORS[d.tone] || '#2980B9';
  return `<span class="c54-pay-badge" data-pay-state="${escHtml(d.state)}" style="font-size:${small ? 10 : 12}px;background:${bg};color:#fff;padding:1px 5px;border-radius:4px">${escHtml(d.label)}</span>` + c542EstBadge(d, small);
}
// R54.4／MBV2-HF1-C5.4.2：快閃訂單成立狀態（伺服器 payment_display.establishment_label；與顧客端同一判定）。一般訂單沒有此欄位，不顯示。
function c542EstBadge(d, small) {
  if (!d || typeof d.establishment_label !== 'string' || !d.establishment_label) return '';
  const bg = d.established === true ? '#27AE60' : (d.established === false ? '#64748b' : '#f59e0b');
  return ` <span class="c542-est-badge" data-establishment="${escHtml(d.establishment || '')}" style="font-size:${small ? 10 : 12}px;border:1px solid ${bg};color:${bg};padding:0 5px;border-radius:4px;white-space:nowrap">訂單：${escHtml(d.establishment_label)}</span>`;
}
// 商品行金額：伺服器保存的行小計（合法數字）→ 保存單價×數量 → 金額資料不足（不讀商品現價、不以 truthy 判斷誤判 0 元）
function c54LineAmount(i) {
  if (!i || typeof i !== 'object') return null;
  if (typeof i.line_subtotal === 'number' && Number.isFinite(i.line_subtotal)) return i.line_subtotal;
  const ok = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  if (ok(i.subtotal)) return i.subtotal;
  const q = Number(i.qty);
  if (ok(i.price) && Number.isFinite(q) && q > 0) return Math.round(i.price * q * 100) / 100;
  return null;
}
function c54LineAmountText(i) { const v = c54LineAmount(i); return v === null ? '金額資料不足' : '$' + v; }
async function loadLinePayReview() {
  const el = document.getElementById('lpReviewPanel'); if (!el) return;
  try {
    const res = await apiFetch('/api/linepay-admin/review');
    if (!res || !res.ok) { el.style.display = 'none'; return; }
    const j = await res.json();
    const d = (j && j.data) || { attempts: [], side_effects_pending: [] };
    // C5.4：快閃 LINE Pay 待核對併入同一面板（標示「快閃」）；只做唯讀核對
    const pp = Array.isArray(d.popup_attempts) ? d.popup_attempts : [];
    d.attempts = (d.attempts || []).concat(pp.map((a) => ({ ...a, attempt_uuid: '', popup_attempt_id: a.attempt_id, order_number: '［快閃］' + (a.order_number || ''),
      review_reason: a.legacy_unverified ? 'c54_legacy_expired_unverified' : a.review_reason })));
    if (!d.attempts.length && !d.side_effects_pending.length) { el.style.display = 'none'; el.innerHTML = ''; return; }
    const st = { confirm_pending: '確認中', review: '待核對', paid_duplicate: '重複付款', paid_cancelled: '已付款・訂單已取消', imported_history: '匯入歷史' };
    el.innerHTML = `<div style="border:1px solid #f59e0b;border-radius:8px;padding:10px 12px;margin:8px 0;background:rgba(245,158,11,0.08)">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
        <b style="color:#f59e0b">⚠️ LINE Pay 付款待核對（${d.attempts.length}${d.side_effects_pending.length ? '，待補齊紀錄 ' + d.side_effects_pending.length : ''}）</b>
        <button class="btn-secondary" id="lpReconcileBtn" onclick="runLinePayReconcile()">🔎 向 LINE Pay 查詢核對（唯讀）</button></div>
      <div style="font-size:12px;color:var(--text-muted,#94a3b8);margin:4px 0">核對只查詢付款結果，不會重新扣款或退款。結果確認前請勿請顧客重複付款。</div>
      ${d.attempts.some((a) => a.blocks_repay) ? '<div style="font-size:12px;color:#ef4444;margin:4px 0">待核對的付款：目前無法確認付款結果，請勿重新付款。查無交易或等待一段時間，都不代表顧客未付款；這筆付款不能手動標記為未付款，請以 LINE Pay 商家後台與唯讀核對結果處理。</div>' : ''}
      <table style="width:100%;font-size:12px"><tbody>${d.attempts.map((a) => `<tr data-attempt="${escHtml(a.attempt_uuid)}" data-popup-attempt="${escHtml(a.popup_attempt_id || '')}">
        <td>${escHtml(a.order_number || '')}</td><td>NT$${Number(a.amount || 0)}</td><td>${escHtml(st[a.status] || a.status)}</td>
        <td>${escHtml(_lpReasonText(a.review_reason))}${a.last_inquiry_result ? '<br><span style="color:#94a3b8">最近查詢：' + escHtml(a.last_inquiry_result) + '</span>' : ''}${a.needs_manual ? '<br><span style="color:#ef4444">需人工核對</span>' : ''}</td>
        <td>${a.order_status === 'cancelled' || a.order_record_status === 'void' ? '訂單已取消' : ''}${a.refund_status === 'pending_refund' ? '・待退款' : ''}</td>
        <td>${a.blocks_repay ? '<span style="color:#ef4444">目前無法確認付款結果，請勿重新付款</span>' : ''}${a.popup_attempt_id ? `<br><button class="btn-secondary" style="font-size:11px;padding:2px 6px" onclick="runPopupPayReconcile('${escHtml(a.popup_attempt_id)}')">唯讀核對此筆</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
    el.style.display = '';
  } catch (e) { el.style.display = 'none'; }
}
async function runLinePayReconcile() {
  if (_lpReviewBusy) return; _lpReviewBusy = true;
  const btn = document.getElementById('lpReconcileBtn'); if (btn) btn.disabled = true;
  try {
    const res = await apiFetch('/api/linepay-admin/reconcile', { method: 'POST', body: JSON.stringify({ limit: 10 }) });
    const j = res ? await res.json().catch(() => ({})) : {};
    if (res && res.ok && j.success) showToast(`核對完成：恢復 ${j.data.recovered}、已付款取消 ${j.data.paid_cancelled}、仍待核對 ${j.data.still_review}`, 'success');
    else showToast((j && j.message) || '核對失敗，請稍後再試', 'error');
  } catch (e) { showToast('核對失敗，請稍後再試', 'error'); }
  finally { _lpReviewBusy = false; if (btn) btn.disabled = false; loadLinePayReview(); }
}
// C5.4：快閃付款單筆唯讀核對（不送 Confirm、不退款）
async function runPopupPayReconcile(id) {
  if (_lpReviewBusy) return; _lpReviewBusy = true;
  try {
    const res = await apiFetch('/api/linepay-admin/reconcile', { method: 'POST', body: JSON.stringify({ popup_attempt_id: id }) });
    const j = res ? await res.json().catch(() => ({})) : {};
    if (res && res.ok && j.success) showToast(`核對完成：恢復 ${j.data.recovered}、已付款取消 ${j.data.paid_cancelled}、仍待核對 ${j.data.still_review}`, 'success');
    else showToast((j && j.message) || '核對失敗，請稍後再試', 'error');
  } catch (e) { showToast('核對失敗，請稍後再試', 'error'); }
  finally { _lpReviewBusy = false; loadLinePayReview(); }
}
// C5.3：已停用「標記未付款」（後端同樣拒絕）。保留函式名稱以免舊的快取頁面呼叫時出錯。
function markLinePayUnpaid() {
  showToast('目前無法確認付款結果，請勿重新付款。待核對付款不能手動標記為未付款。', 'error');
  loadLinePayReview();
}

async function loadDeliveryReport() {
  const from = document.getElementById('dateFrom')?.value || twTodayStr();
  const to   = document.getElementById('dateTo')?.value   || twTodayStr();
  try {
    const res  = await apiFetch(`/api/orders/delivery-report?date_from=${from}&date_to=${to}`);
    const json = await res.json();
    if (!json.success) return;

    // 從回傳的外送訂單陣列重新計算統計（確保一致）
    const delivOrders = json.data || [];
    // fix18-09B：儲存快取
    _allOrdersCache = delivOrders;
    const stats = calcStatsFromOrders(delivOrders);
    // 外送報表額外加平台分組
    renderStatCards({ ...stats, _hasDelivery: true }, delivOrders);

    const byPlat = json.by_platform || [];
    const platStats = document.getElementById('platformStats');
    if (platStats) {
      platStats.innerHTML = byPlat.length ? `<div class="platform-stat-grid">${byPlat.map(p=>
        `<div class="platform-stat-card"><h4>🛵 ${escHtml(p.platform)}</h4>
         <div class="psc-revenue">NT$${Math.round(p.revenue)}</div>
         <div class="psc-detail">訂單${p.count}筆 ｜ 抽成NT$${Math.round(p.commission)} ｜ 實收NT$${Math.round(p.store_income)}</div>
         </div>`).join('')}</div>` : '';
    }
    // fix18-09B：套用折扣篩選
    const filteredDelivOrders = applyDiscountFilter(delivOrders, currentDiscountFilter);
    renderDeliveryTable(filteredDelivOrders);
  } catch { showToast('外送報表載入失敗', 'error'); }
}

// ══════════════════════════════════════════════════════════════════
// fix18-10-hotfix19：📦 冷藏宅配 Web 後台管理（獨立於外帶/外送/一般訂單表格）
// ══════════════════════════════════════════════════════════════════
let currentShippingStatusFilter = 'all';
let _shippingOrdersCache = [];

const SHIP_STATUS_LABEL = {
  pending: '待確認', accepted: '已接單', packing: '包裝中', shipped: '已出貨',
  delivered: '已送達', completed: '已完成', cancelled: '已取消',
};
const SHIP_STATUS_COLOR = {
  pending: '#f57f17', accepted: '#1565c0', packing: '#6a1b9a', shipped: '#00838f',
  delivered: '#2e7d32', completed: '#555', cancelled: '#b71c1c',
};
// 每個狀態下一步可執行的動作按鈕
const SHIP_NEXT_ACTIONS = {
  pending:   [{ to: 'accepted',  label: '✅ 已接單' }, { to: 'cancelled', label: '❌ 取消' }],
  accepted:  [{ to: 'packing',   label: '📦 包裝中' }, { to: 'cancelled', label: '❌ 取消' }],
  packing:   [{ to: 'shipped',   label: '🚚 已出貨' }],
  shipped:   [{ to: 'delivered', label: '📬 已送達' }],
  delivered: [{ to: 'completed', label: '🎉 已完成' }],
  completed: [],
  cancelled: [],
};

function setShippingStatusFilter(status) {
  currentShippingStatusFilter = status;
  document.querySelectorAll('#shippingStatusFilterBar .disc-filter-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.sstatus === status);
  });
  const filtered = status === 'all' ? _shippingOrdersCache : _shippingOrdersCache.filter(o => (o.shipping_status || 'pending') === status);
  renderShippingOrdersTable(filtered);
}

async function loadShippingOrders() {
  const tbody = document.getElementById('shippingOrdersBody');
  if (tbody) tbody.innerHTML = '<tr><td colspan="17" class="table-empty">載入中...</td></tr>';
  try {
    // fix18-10-hotfix21：與「LINE 預購管理」頁的日期篩選（含單日）保持一致
    const { dateFrom, dateTo } = (typeof getLpDateRange === 'function') ? getLpDateRange() : {};
    const qs = dateFrom && dateTo ? `&date_from=${dateFrom}&date_to=${dateTo}` : '';
    const res  = await apiFetch(`/api/line-shipping/admin/orders?limit=500${qs}`);
    const json = await res.json();
    if (!json.success) { if (tbody) tbody.innerHTML = '<tr><td colspan="17" class="table-empty">載入失敗</td></tr>'; return; }
    _shippingOrdersCache = json.data || [];
    const filtered = currentShippingStatusFilter === 'all'
      ? _shippingOrdersCache
      : _shippingOrdersCache.filter(o => (o.shipping_status || 'pending') === currentShippingStatusFilter);
    renderShippingOrdersTable(filtered);
    // fix18-10-hotfix21：宅配資料變動後，若統計卡正顯示合併統計（全部/冷藏宅配模式）需同步更新
    if (typeof renderLinePreordersTable === 'function' && (_lpModeFilter === '' || _lpModeFilter === 'shipping')) {
      renderLinePreordersTable();
    }
  } catch (e) {
    if (tbody) tbody.innerHTML = '<tr><td colspan="17" class="table-empty">載入失敗</td></tr>';
    showToast('宅配訂單載入失敗', 'error');
  }
}

function renderShippingOrdersTable(orders) {
  const tbody = document.getElementById('shippingOrdersBody');
  if (!tbody) return;
  if (!orders || !orders.length) { tbody.innerHTML = '<tr><td colspan="17" class="table-empty">目前無宅配訂單</td></tr>'; return; }

  const payLabel = { cash: '現金', linepay: 'LINE Pay', transfer: '轉帳', credit_card: '信用卡', platform: '平台付款' };

  tbody.innerHTML = orders.map(o => {
    let items = [];
    try { items = typeof o.items === 'string' ? JSON.parse(o.items || '[]') : (o.items || []); } catch {}
    const itemsTxt = items.map(i => `${escHtml(i.name)}${i.spec ? '('+escHtml(i.spec)+')' : ''}×${i.qty}`).join('<br>');
    const address = `${o.shipping_city||''}${o.shipping_district||''}${o.shipping_address||''}`;
    const arrivalTxt = o.shipping_arrival_type === 'date' && o.shipping_arrival_date ? o.shipping_arrival_date : '最快出貨';
    const status = o.shipping_status || 'pending';
    const statusColor = SHIP_STATUS_COLOR[status] || '#888';
    // hotfix22-C：優惠券折扣顯示（若無套用優惠券則顯示 —）
    const discAmt = Number(o.discount_amount || 0);
    const discTxt = discAmt > 0
      ? `<span style="color:#06C755;font-weight:700">-$${discAmt}</span>${o.coupon_code ? `<div style="font-size:10px;color:var(--text-muted,#64748b)">${escHtml(o.coupon_code)}</div>` : ''}`
      : '—';
    const actions = (SHIP_NEXT_ACTIONS[status] || []).map(a =>
      `<button class="btn-secondary" style="font-size:11px;padding:4px 8px;white-space:nowrap" onclick="updateShippingStatus('${o.order_number}','${a.to}')">${a.label}</button>`
    ).join(' ');
    const rowId = `ship-track-${o.order_number}`;

    return `<tr>
      <td>${escHtml(o.order_number)}</td>
      <td>${escHtml(twTime ? twTime(o.created_at,'datetime') : (o.created_at||''))}</td>
      <td>${escHtml(o.shipping_recipient_name || o.customer_name || '')}</td>
      <td>${escHtml(o.shipping_phone || o.customer_phone || '')}</td>
      <td style="max-width:180px;white-space:normal">${escHtml(address)}</td>
      <td style="max-width:160px;white-space:normal">${itemsTxt}</td>
      <td>$${Number(o.subtotal||0)}</td>
      <td>${discTxt}</td>
      <td>$${Number(o.shipping_fee||0)}</td>
      <td><strong>$${Number(o.total||0)}</strong></td>
      <td>${escHtml(arrivalTxt)}</td>
      <td>${payLabel[o.payment_method] || escHtml(o.payment_method||'')}</td>
      <td><span style="color:${statusColor};font-weight:700">${SHIP_STATUS_LABEL[status] || status}</span></td>
      <td style="min-width:110px">
        <input type="text" id="${rowId}-carrier" value="${escHtml(o.carrier_name || o.shipping_carrier_name || '')}" placeholder="物流公司" style="width:100%;font-size:12px;padding:3px 5px;border:1px solid var(--border,#334155);border-radius:4px;background:var(--bg-base,#0f172a);color:var(--text-primary,#e2e8f0)">
      </td>
      <td style="min-width:110px">
        <input type="text" id="${rowId}-no" value="${escHtml(o.tracking_number || '')}" placeholder="物流單號" style="width:100%;font-size:12px;padding:3px 5px;border:1px solid var(--border,#334155);border-radius:4px;background:var(--bg-base,#0f172a);color:var(--text-primary,#e2e8f0)">
      </td>
      <td style="min-width:110px">
        <input type="text" id="${rowId}-note" value="${escHtml(o.shipping_note || '')}" placeholder="備註" style="width:100%;font-size:12px;padding:3px 5px;border:1px solid var(--border,#334155);border-radius:4px;background:var(--bg-base,#0f172a);color:var(--text-primary,#e2e8f0)">
      </td>
      <td style="min-width:140px">
        <div style="display:flex;flex-direction:column;gap:4px">
          ${actions}
          <button class="btn-secondary" style="font-size:11px;padding:4px 8px" onclick="saveShippingTracking('${o.order_number}')">💾 儲存物流</button>
        </div>
      </td>
    </tr>`;
  }).join('');
}

// 更新宅配狀態（pending→accepted→packing→shipped→delivered→completed／cancelled）
async function updateShippingStatus(orderNo, newStatus) {
  if (newStatus === 'cancelled' && !confirm(`確定要取消宅配訂單「${orderNo}」嗎？`)) return;
  try {
    const res  = await apiFetch(`/api/line-shipping/admin/orders/${encodeURIComponent(orderNo)}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: newStatus }),
    });
    const json = await res.json();
    if (!json.success) { showToast(json.message || '更新失敗', 'error'); return; }
    showToast(`✅ 已更新為「${SHIP_STATUS_LABEL[newStatus] || newStatus}」`, 'success');
    loadShippingOrders();
  } catch (e) { showToast('更新失敗', 'error'); }
}

// 儲存物流資訊（carrier_name / tracking_number / shipping_note）
// 優先呼叫 routes/line-shipping.js 專屬的 /tracking 端點（fix18-10-hotfix19 新增）
async function saveShippingTracking(orderNo) {
  const rowId = `ship-track-${orderNo}`;
  const carrier_name    = document.getElementById(`${rowId}-carrier`)?.value.trim() || '';
  const tracking_number = document.getElementById(`${rowId}-no`)?.value.trim() || '';
  const shipping_note   = document.getElementById(`${rowId}-note`)?.value.trim() || '';
  try {
    const res  = await apiFetch(`/api/line-shipping/admin/orders/${encodeURIComponent(orderNo)}/tracking`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ carrier_name, tracking_number, shipping_note }),
    });
    const json = await res.json();
    if (!json.success) { showToast(json.message || '儲存失敗', 'error'); return; }
    showToast('✅ 物流資訊已儲存', 'success');
    loadShippingOrders();
  } catch (e) { showToast('儲存失敗', 'error'); }
}

// ═══════════════════════════════════════════════════════════
// 📦 訂單紀錄頁「冷藏宅配」分頁（簡潔版，fix18-10-hotfix20）
// 訂單紀錄只做簡潔查詢，不做物流管理中心；完整物流處理（狀態更新、
// 物流公司/單號/備註）請至「LINE 預購管理 → 📦 冷藏宅配」
// ═══════════════════════════════════════════════════════════
let _orderRecShippingCache = [];
let _orderRecShippingStatusFilter = 'all';

function setOrderRecShippingStatusFilter(status) {
  _orderRecShippingStatusFilter = status;
  document.querySelectorAll('#orderRecShippingStatusFilterBar .disc-filter-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.sstatus === status);
  });
  const filtered = status === 'all'
    ? _orderRecShippingCache
    : _orderRecShippingCache.filter(o => (o.shipping_status || 'pending') === status);
  renderOrderRecShippingTable(filtered);
}

async function loadOrderRecShipping() {
  const tbody = document.getElementById('orderRecShippingBody');
  if (tbody) tbody.innerHTML = '<tr><td colspan="13" class="table-empty">載入中...</td></tr>';
  try {
    // fix18-10-hotfix21：與訂單紀錄頁其他分頁共用同一組日期篩選（今日/昨日/本週/本月/上月/單日/自訂）
    const from = document.getElementById('dateFrom')?.value;
    const to   = document.getElementById('dateTo')?.value;
    const today = twTodayStr();
    const dateFrom = from || today, dateTo = to || today;
    const res  = await apiFetch(`/api/line-shipping/admin/orders?limit=500&date_from=${dateFrom}&date_to=${dateTo}`);
    const json = await res.json();
    if (!json.success) { if (tbody) tbody.innerHTML = '<tr><td colspan="13" class="table-empty">載入失敗</td></tr>'; return; }
    _orderRecShippingCache = json.data || [];
    const filtered = _orderRecShippingStatusFilter === 'all'
      ? _orderRecShippingCache
      : _orderRecShippingCache.filter(o => (o.shipping_status || 'pending') === _orderRecShippingStatusFilter);
    renderOrderRecShippingTable(filtered);
    // fix18-10-hotfix21：統計卡跟著分頁正確統計（宅配只算宅配）
    _allOrdersCache = _orderRecShippingCache;
    renderStatCards(calcStatsFromOrders(_orderRecShippingCache), _orderRecShippingCache);
  } catch (e) {
    if (tbody) tbody.innerHTML = '<tr><td colspan="13" class="table-empty">載入失敗</td></tr>';
    showToast('宅配訂單載入失敗', 'error');
  }
}

// 簡潔列表：訂單編號／建立時間／模式／顧客／商品／金額／付款方式／付款狀態／交易編號／物流公司／物流單號／物流狀態／操作
function renderOrderRecShippingTable(orders) {
  const tbody = document.getElementById('orderRecShippingBody');
  if (!tbody) return;
  if (!orders || !orders.length) { tbody.innerHTML = '<tr><td colspan="13" class="table-empty">目前無冷藏宅配訂單</td></tr>'; return; }

  const payLabel = { cash: '現金', linepay: 'LINE Pay', transfer: '轉帳' };
  const payStatusLabel = { paid: '已付款', pending: '待付款', failed: '付款失敗', expired: '付款逾時' };

  tbody.innerHTML = orders.map(o => {
    let items = [];
    try { items = typeof o.items === 'string' ? JSON.parse(o.items || '[]') : (o.items || []); } catch {}
    const itemsTxt = items.map(i => `${escHtml(i.name)}×${i.qty}`).join('、');
    const status = o.shipping_status || 'pending';
    const statusColor = SHIP_STATUS_COLOR[status] || '#888';
    const payStatus = o.payment_status || (o.payment_method === 'cash' ? 'paid' : 'pending');
    const payStatusText = o.payment_display && o.payment_display.label ? o.payment_display.label : (payStatusLabel[payStatus] || payStatus); // C5.4
    const txnId = o.linepay_transaction_id || o.platform_order_no || '—';
    return `<tr>
      <td><span class="order-num">${escHtml(o.order_number)}</span></td>
      <td style="font-size:12px;color:#999">${escHtml(twTime ? twTime(o.created_at,'datetime') : (o.created_at||''))}</td>
      <td><span class="mode-badge mode-shipping">📦 冷藏宅配</span></td>
      <td style="font-size:13px">${escHtml(o.shipping_recipient_name || o.customer_name || '')}</td>
      <td style="font-size:12px;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escHtml(itemsTxt)}">${escHtml(itemsTxt||'—')}</td>
      <td style="font-family:monospace;font-weight:700;color:#f5a623">$${Number(o.total||0)}</td>
      <td style="font-size:12px">${payLabel[o.payment_method] || escHtml(o.payment_method||'')}</td>
      <td style="font-size:12px" data-pay-state="${escHtml((o.payment_display && o.payment_display.state) || '')}">${escHtml(payStatusText)}</td>
      <td style="font-size:11px;font-family:monospace">${escHtml(txnId)}</td>
      <td style="font-size:12px">${escHtml(o.carrier_name || o.shipping_carrier_name || '—')}</td>
      <td style="font-size:12px;font-family:monospace">${escHtml(o.tracking_number || '—')}</td>
      <td><span style="color:${statusColor};font-weight:700">${SHIP_STATUS_LABEL[status] || status}</span></td>
      <td><button class="btn-icon" onclick="openShipOrderDetail('${escHtml(o.order_number)}')">📋 詳細</button></td>
    </tr>`;
  }).join('');
}

// 「詳細」彈窗：顯示完整宅配資訊（收件地址／到貨日／運費／物流公司／物流單號／備註）
function openShipOrderDetail(orderNo) {
  const o = _orderRecShippingCache.find(x => x.order_number === orderNo);
  if (!o) { showToast('找不到訂單資料', 'error'); return; }
  let items = [];
  try { items = typeof o.items === 'string' ? JSON.parse(o.items || '[]') : (o.items || []); } catch {}
  const itemsTxt = items.map(i => `${escHtml(i.name)}${i.spec ? '('+escHtml(i.spec)+')' : ''}×${i.qty}`).join('<br>');
  const address = `${o.shipping_city||''}${o.shipping_district||''}${o.shipping_address||''}`;
  const arrivalTxt = o.shipping_arrival_type === 'date' && o.shipping_arrival_date ? o.shipping_arrival_date : '最快出貨';
  const payLabel = { cash: '現金', linepay: 'LINE Pay', transfer: '轉帳' };
  const status = o.shipping_status || 'pending';

  document.getElementById('shipDetailOrderNo').textContent = o.order_number;
  document.getElementById('shipOrderDetailBody').innerHTML = `
    <div><b>建立時間：</b>${escHtml(twTime ? twTime(o.created_at,'datetime') : (o.created_at||''))}</div>
    <div><b>顧客：</b>${escHtml(o.shipping_recipient_name || o.customer_name || '')}</div>
    <div><b>電話：</b>${escHtml(o.shipping_phone || o.customer_phone || '')}</div>
    <div><b>收件地址：</b>${escHtml(address)}</div>
    ${o.shipping_address_note ? `<div><b>地址備註：</b>${escHtml(o.shipping_address_note)}</div>` : ''}
    <div style="margin-top:6px"><b>商品明細：</b><br>${itemsTxt}</div>
    <div style="margin-top:6px"><b>小計：</b>$${Number(o.subtotal||0)}</div>
    <div><b>運費：</b>$${Number(o.shipping_fee||0)}</div>
    <div><b>應付金額：</b>$${Number(o.total||0)}</div>
    <div><b>希望到貨日：</b>${escHtml(arrivalTxt)}</div>
    <div><b>付款方式：</b>${payLabel[o.payment_method] || escHtml(o.payment_method||'')}</div>
    <div><b>宅配狀態：</b>${SHIP_STATUS_LABEL[status] || status}</div>
    <div style="margin-top:6px"><b>物流公司：</b>${escHtml(o.carrier_name || o.shipping_carrier_name || '—')}</div>
    <div><b>物流單號：</b>${escHtml(o.tracking_number || '—')}</div>
    <div><b>備註：</b>${escHtml(o.shipping_note || '—')}</div>
  `;
  document.getElementById('shipOrderDetailModal').classList.add('open');
}

function closeShipOrderDetail() {
  document.getElementById('shipOrderDetailModal').classList.remove('open');
}

function renderStatCards(stats, allOrders) {
  const container = document.getElementById('statCards');
  if (!container) return;
  // fix18-09F：快取最近 stats 供模式切換重繪
  window._lastOrderStats = stats;
  // _hasDelivery: 明確傳入時才顯示抽成卡片（外送報表分頁）
  const showDelivery = stats._hasDelivery;
  const orders = allOrders || _allOrdersCache || [];

  // fix18-09B：折扣分類明細（含筆數）
  const discByCat = stats.discount_by_category || {};
  const discCatEntries = Object.entries(discByCat).filter(([,v]) => v > 0);

  // 計算各分類筆數
  const catCount = {};
  orders.forEach(o => {
    if (o.status === 'void' || o.order_status === 'cancelled') return;
    if (o.order_mode === 'delivery' && o.delivery_status === 'cancelled') return;
    const disc = Number(o.discount_amount || 0);
    if (disc <= 0) return;
    const cat = normalizeDiscountCategory(o.discount_category);
    catCount[cat] = (catCount[cat] || 0) + 1;
  });
  const totalDiscOrders = Object.values(catCount).reduce((a,b) => a+b, 0);

  const discCatRows = discCatEntries.length
    ? discCatEntries.map(([cat, amt]) => {
        const cnt = catCount[cat] || 0;
        return `<div class="stat-card-clickable" onclick="setDiscountFilter('${cat}')"
          style="display:flex;justify-content:space-between;align-items:center;font-size:12px;padding:5px 6px;border-radius:5px;margin-bottom:4px;background:var(--bg-base,#0f172a);border:1px solid var(--border,#334155)">
          <span style="color:var(--text-secondary,#94a3b8)">${DISCOUNT_CATEGORY_DISPLAY[cat]||cat}</span>
          <span style="text-align:right">
            <span style="color:var(--danger,#ef4444);font-weight:700;font-family:monospace">-NT$${Math.round(amt)}</span>
            <br><span style="color:var(--text-muted,#64748b);font-size:11px">${cnt}筆</span>
          </span>
        </div>`;
      }).join('')
    : '<div style="color:var(--text-muted,#64748b);font-size:12px">無折扣支出</div>';

  const totalDiscount  = Number(stats.total_discount || 0);
  const totalOriginal  = Number(stats.total_original || 0);
  const totalRevenue   = Number(stats.total_revenue || 0);

  container.innerHTML = `
    ${isCardVisible('訂單數') ? `<div class="stat-card"><div class="stat-card-label">訂單數</div><div class="stat-card-value">${stats.order_count||0}</div><div class="stat-card-sub">筆訂單</div></div>` : ''}
    ${isCardVisible('原價營業額') ? `<div class="stat-card"><div class="stat-card-label">原價營業額</div><div class="stat-card-value" style="font-size:18px">$${Math.round(totalOriginal)}</div><div class="stat-card-sub">未扣折扣</div></div>` : ''}
    ${isCardVisible('折扣總額') && totalDiscount > 0 ? `<div class="stat-card"><div class="stat-card-label">折扣總額</div><div class="stat-card-value" style="color:var(--danger)">-$${Math.round(totalDiscount)}</div><div class="stat-card-sub">已折抵</div></div>` : ''}
    ${isCardVisible('實收營業額') ? `<div class="stat-card"><div class="stat-card-label">實收營業額</div><div class="stat-card-value" style="color:var(--success)">$${Math.round(totalRevenue)}</div><div class="stat-card-sub">新台幣</div></div>` : ''}
    ${isCardVisible('平均客單價') ? `<div class="stat-card"><div class="stat-card-label">平均客單價</div><div class="stat-card-value">$${Math.round(stats.avg_order||0)}</div><div class="stat-card-sub">每筆訂單</div></div>` : ''}
    ${isCardVisible('平台抽成') && showDelivery ? `<div class="stat-card"><div class="stat-card-label">平台抽成</div><div class="stat-card-value" style="color:var(--danger)">$${Math.round(stats.total_commission||0)}</div></div>` : ''}
    ${isCardVisible('店家實收') && showDelivery ? `<div class="stat-card"><div class="stat-card-label">店家實收</div><div class="stat-card-value" style="color:var(--success)">$${Math.round(stats.total_store_income||0)}</div></div>` : ''}
    ${isCardVisible('熱賣商品') ? renderHotProductsCard(orders) : ''}
    ${isCardVisible('折扣支出') ? `<div class="stat-card" style="min-width:220px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
        <div class="stat-card-label" style="margin:0">💸 折扣支出</div>
        <button onclick="openDiscountDetail()" style="font-size:11px;padding:2px 8px;border-radius:99px;border:1px solid var(--border,#334155);background:transparent;color:var(--text-secondary,#94a3b8);cursor:pointer">📄 查看明細</button>
      </div>
      <div class="stat-card-value" style="color:var(--danger);font-size:18px;margin-bottom:8px" onclick="setDiscountFilter('has_discount')" style="cursor:pointer">NT$${Math.round(totalDiscount)}<small style="font-size:12px;color:var(--text-muted);font-weight:400;margin-left:6px">${totalDiscOrders}筆</small></div>
      ${discCatRows}
    </div>` : ''}
    ${isCardVisible('折扣商品排行') ? renderDiscountTopProductsWithGroups(orders) : ''}
    ${isCardVisible('折扣活動排行') ? renderDiscountCampaignRanking(orders) : ''}`;
  // fix18-09E：外送平台卡片顯示控制
  const platEl = document.getElementById('platformStats');
  if (platEl) platEl.style.display = isCardVisible('外送平台卡片') ? '' : 'none';
}

// fix18-09C：折扣活動排行卡（TOP3 preview）
function renderDiscountCampaignRanking(orders) {
  const ranked = buildDiscountCampaignMap(orders);
  if (!ranked.length) return '';
  const preview = ranked.slice(0, 3);
  const previewRows = preview.map((c, i) =>
    `<div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;padding:4px 0;border-bottom:1px solid var(--border,#334155)">
      <span style="color:var(--text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:120px">${i+1}. ${escHtml(c.name)}</span>
      <span style="text-align:right;white-space:nowrap;margin-left:6px">
        <span style="color:var(--danger);font-family:monospace;font-weight:700">NT$${Math.round(c.total)}</span>
        <span style="color:var(--text-muted);font-size:11px;margin-left:4px">${c.count}筆</span>
      </span>
    </div>`
  ).join('');
  return `<div class="stat-card" style="min-width:200px;max-width:260px">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
      <div class="stat-card-label" style="margin:0">🏆 折扣活動排行</div>
      <button onclick="openDiscCampaignTop10()" style="font-size:11px;padding:2px 8px;border-radius:99px;border:1px solid var(--border,#334155);background:transparent;color:var(--text-secondary,#94a3b8);cursor:pointer;white-space:nowrap">查看 TOP10</button>
    </div>
    ${previewRows}
    ${ranked.length > 3 ? `<div style="font-size:11px;color:var(--text-muted);text-align:center;margin-top:6px;cursor:pointer" onclick="openDiscCampaignTop10()">還有 ${ranked.length - 3} 項 →</div>` : ''}
  </div>`;
}

// fix18-09B：折扣商品排行（TOP 10）
// fix18-09B rev：計算折扣商品排行（共用）
function buildDiscountProdMap(orders) {
  const valid = (orders || []).filter(o => {
    if (o.status === 'void' || o.order_status === 'cancelled') return false;
    if (o.order_mode === 'delivery' && o.delivery_status === 'cancelled') return false;
    return Number(o.discount_amount || 0) > 0;
  });
  const prodMap = {};
  valid.forEach(o => {
    const disc = Number(o.discount_amount || 0);
    const items = typeof o.items === 'string' ? JSON.parse(o.items) : (o.items || []);
    const totalQty = items.reduce((s, i) => s + Number(i.qty || 0), 0);
    items.forEach(item => {
      const share = totalQty > 0 ? disc * Number(item.qty || 0) / totalQty : 0;
      if (!prodMap[item.name]) prodMap[item.name] = { name: item.name, total: 0, count: 0 };
      prodMap[item.name].total += share;
      prodMap[item.name].count += 1;
    });
  });
  return Object.values(prodMap).sort((a, b) => b.total - a.total);
}

// 統計卡只顯示 TOP3，右上角附「查看 TOP10」按鈕（fix18-09C：使用 V2 版本）
function renderDiscountTopProducts(orders) {
  const ranked = buildDiscountProdMapV2(orders);
  if (!ranked.length) return '';
  const preview = ranked.slice(0, 3);
  const previewRows = preview.map((p, i) =>
    `<div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;padding:4px 0;border-bottom:1px solid var(--border,#334155)">
      <span style="color:var(--text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:120px">${i+1}. ${escHtml(p.name)}</span>
      <span style="text-align:right;white-space:nowrap;margin-left:6px">
        <span style="color:var(--danger);font-family:monospace;font-weight:700">NT$${Math.round(p.total)}</span>
        <span style="color:var(--text-muted);font-size:11px;margin-left:4px">${p.count}筆</span>
      </span>
    </div>`
  ).join('');
  return `<div class="stat-card" style="min-width:200px;max-width:260px">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
      <div class="stat-card-label" style="margin:0">📉 折扣商品排行</div>
      <button onclick="openDiscTop10()" style="font-size:11px;padding:2px 8px;border-radius:99px;border:1px solid var(--border,#334155);background:transparent;color:var(--text-secondary,#94a3b8);cursor:pointer;white-space:nowrap">查看 TOP10</button>
    </div>
    ${previewRows}
    ${ranked.length > 3 ? `<div style="font-size:11px;color:var(--text-muted);text-align:center;margin-top:6px;cursor:pointer" onclick="openDiscTop10()">還有 ${ranked.length - 3} 項 →</div>` : ''}
  </div>`;
}

// 開啟 TOP10 Modal（fix18-09C：使用 V2；fix18-09F：支援群組）
function openDiscTop10() {
  openDiscTop10WithGroups();
}

function closeDiscTop10() {
  document.getElementById('discTop10Modal').classList.remove('open');
}

// ═══════════════════════════════════════════════════════════
// fix18-09E：折扣分類功能
// ═══════════════════════════════════════════════════════════

// 載入折扣分類（全域快取）
async function loadDiscountCategories() {
  try {
    const res = await apiFetch('/api/discount-categories');
    const json = await res.json();
    if (json.success) {
      allDiscountCategories = json.data || [];
      renderDiscountFilterBar(); // 同步更新快速篩選列
    }
  } catch (e) {
    console.warn('[DiscountCategories] 載入失敗', e.message);
  }
}

// 設定中心：折扣分類 Tab
async function loadDiscountCategoriesSection() {
  await loadDiscountCategories();
  renderDiscountCategoryList();
}

function renderDiscountCategoryList() {
  const el = document.getElementById('discountCategoryList');
  if (!el) return;
  const cats = allDiscountCategories;
  if (!cats.length) {
    el.innerHTML = '<div style="color:var(--text-muted);font-size:13px;padding:16px 0">尚無分類，點擊「＋ 新增分類」開始設定</div>';
    return;
  }
  el.innerHTML = `
    <table style="width:100%;border-collapse:collapse;font-size:13px">
      <thead>
        <tr style="border-bottom:2px solid var(--border,#334155)">
          <th style="text-align:left;padding:8px 10px;color:var(--text-muted)">圖示</th>
          <th style="text-align:left;padding:8px 10px;color:var(--text-muted)">分類名稱</th>
          <th style="text-align:left;padding:8px 10px;color:var(--text-muted)">代碼</th>
          <th style="text-align:center;padding:8px 10px;color:var(--text-muted)">狀態</th>
          <th style="text-align:center;padding:8px 10px;color:var(--text-muted)">排序</th>
          <th style="text-align:right;padding:8px 10px;color:var(--text-muted)">操作</th>
        </tr>
      </thead>
      <tbody>
        ${cats.map(c => `
          <tr style="border-bottom:1px solid var(--border,#334155)">
            <td style="padding:10px;font-size:18px">${escHtml(c.icon||'⚪')}</td>
            <td style="padding:10px;font-weight:600;color:${c.enabled?'var(--text-primary,#f1f5f9)':'var(--text-muted,#64748b)'}">${escHtml(c.name)}</td>
            <td style="padding:10px;color:var(--text-muted,#64748b);font-size:11px;font-family:monospace">${escHtml(c.code)}</td>
            <td style="padding:10px;text-align:center">
              <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer">
                <input type="checkbox" ${c.enabled?'checked':''} onchange="toggleDiscountCategory(${c.id},this.checked)" style="width:14px;height:14px">
                <span style="font-size:12px;color:${c.enabled?'#10b981':'var(--text-muted)'}">${c.enabled?'啟用':'停用'}</span>
              </label>
            </td>
            <td style="padding:10px;text-align:center;color:var(--text-muted);font-size:12px">${c.sort_order}</td>
            <td style="padding:10px;text-align:right;white-space:nowrap">
              <button onclick="openCategoryModal(${c.id})" style="padding:4px 12px;font-size:12px;border-radius:6px;border:1px solid var(--border);background:transparent;color:var(--text-secondary);cursor:pointer;margin-right:6px">✏️ 編輯</button>
              <button onclick="deleteDiscountCategory(${c.id},'${escHtml(c.name)}')" style="padding:4px 12px;font-size:12px;border-radius:6px;border:1px solid var(--danger,#ef4444);background:transparent;color:var(--danger,#ef4444);cursor:pointer">🗑 刪除</button>
            </td>
          </tr>`).join('')}
      </tbody>
    </table>`;
}

function openCategoryModal(id) {
  const modal = document.getElementById('categoryEditModal');
  if (!modal) return;
  const titleEl = document.getElementById('categoryModalTitle');
  const idEl    = document.getElementById('categoryEditId');
  const nameEl  = document.getElementById('categoryEditName');
  const iconEl  = document.getElementById('categoryEditIcon');
  const colorEl = document.getElementById('categoryEditColor');
  const enaEl   = document.getElementById('categoryEditEnabled');
  const sortEl  = document.getElementById('categoryEditSortOrder');
  if (id) {
    const c = allDiscountCategories.find(x => x.id === id);
    if (!c) return;
    if (titleEl) titleEl.textContent = '編輯折扣分類';
    if (idEl)    idEl.value     = c.id;
    if (nameEl)  nameEl.value   = c.name;
    if (iconEl)  iconEl.value   = c.icon || '⚪';
    if (colorEl) colorEl.value  = c.color || '#94a3b8';
    if (enaEl)   enaEl.checked  = !!c.enabled;
    if (sortEl)  sortEl.value   = c.sort_order || 0;
  } else {
    if (titleEl) titleEl.textContent = '新增折扣分類';
    if (idEl)    idEl.value     = '';
    if (nameEl)  nameEl.value   = '';
    if (iconEl)  iconEl.value   = '⚪';
    if (colorEl) colorEl.value  = '#94a3b8';
    if (enaEl)   enaEl.checked  = true;
    if (sortEl)  sortEl.value   = allDiscountCategories.length;
  }
  modal.classList.add('open');
  if (nameEl) setTimeout(() => nameEl.focus(), 100);
}

function closeCategoryModal() {
  const modal = document.getElementById('categoryEditModal');
  if (modal) modal.classList.remove('open');
}

async function saveCategoryModal() {
  const id      = document.getElementById('categoryEditId')?.value;
  const name    = document.getElementById('categoryEditName')?.value?.trim();
  const icon    = document.getElementById('categoryEditIcon')?.value?.trim() || '⚪';
  const color   = document.getElementById('categoryEditColor')?.value || '#94a3b8';
  const enabled = document.getElementById('categoryEditEnabled')?.checked ?? true;
  const sort    = parseInt(document.getElementById('categoryEditSortOrder')?.value || '0', 10);
  if (!name) { showToast('請輸入分類名稱', 'error'); return; }
  try {
    const res = await apiFetch(id ? `/api/discount-categories/${id}` : '/api/discount-categories', {
      method: id ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, icon, color, enabled, sort_order: sort })
    });
    const json = await res.json();
    if (json.success) {
      closeCategoryModal();
      await loadDiscountCategories();
      renderDiscountCategoryList();
      showToast(id ? '✅ 已更新' : '✅ 折扣分類已新增', 'success');
    } else { showToast(json.message || '儲存失敗', 'error'); }
  } catch (e) { showToast('網路錯誤', 'error'); }
}

async function toggleDiscountCategory(id, enabled) {
  try {
    await apiFetch('/api/discount-categories/' + id, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled })
    });
    await loadDiscountCategories();
    renderDiscountCategoryList();
  } catch (e) { showToast('更新失敗', 'error'); }
}

async function deleteDiscountCategory(id, name) {
  if (!confirm(`確定要刪除「${name}」分類嗎？`)) return;
  try {
    const res = await apiFetch('/api/discount-categories/' + id, { method: 'DELETE' });
    const json = await res.json();
    if (json.success) {
      await loadDiscountCategories();
      renderDiscountCategoryList();
      showToast('已刪除', 'success');
    } else { showToast(json.message || '刪除失敗', 'error'); }
  } catch (e) { showToast('網路錯誤', 'error'); }
}

// fix18-09E：動態渲染快速篩選列（折扣分類按鈕）
function renderDiscountFilterBar() {
  const bar = document.getElementById('discountFilterBar');
  if (!bar) return;
  const cats = allDiscountCategories.filter(c => c.enabled);
  const current = currentDiscountFilter;
  let html = `
    <button class="disc-filter-btn ${current==='all'?'active':''}" data-filter="all" onclick="setDiscountFilter('all')">全部</button>
    <button class="disc-filter-btn ${current==='has_discount'?'active':''}" data-filter="has_discount" onclick="setDiscountFilter('has_discount')">💸 有折扣</button>
    <button class="disc-filter-btn ${current==='no_discount'?'active':''}" data-filter="no_discount" onclick="setDiscountFilter('no_discount')">無折扣</button>`;
  if (cats.length) {
    cats.forEach(c => {
      html += `<button class="disc-filter-btn ${current===c.code?'active':''}" data-filter="${escHtml(c.code)}" onclick="setDiscountFilter('${escHtml(c.code)}')">${escHtml(c.icon||'')} ${escHtml(c.name)}</button>`;
    });
  } else {
    // fallback 預設分類
    const defaults = [
      {code:'product_promo',label:'🟢 商品活動'},{code:'marketing',label:'🔵 廣告行銷'},
      {code:'complaint',label:'🟠 客訴補償'},{code:'loyalty',label:'🟣 老客優惠'},
      {code:'staff_family',label:'⚫ 員工親友'},{code:'platform_promo',label:'🟡 平台活動'},
      {code:'other',label:'⚪ 其他'}
    ];
    defaults.forEach(d => {
      html += `<button class="disc-filter-btn ${current===d.code?'active':''}" data-filter="${d.code}" onclick="setDiscountFilter('${d.code}')">${d.label}</button>`;
    });
  }
  bar.innerHTML = html;
}

// fix18-09E：動態渲染訂單修改 Modal 折扣分類下拉
function refreshEditOrderCategoryDropdown(selectedCode) {
  const sel = document.getElementById('editDiscountCategory');
  if (!sel) return;
  const cats = allDiscountCategories.length
    ? allDiscountCategories.filter(c => c.enabled)
    : Object.entries(DISCOUNT_CATEGORY_DISPLAY_FALLBACK).filter(([k]) => k !== 'none').map(([code,name]) => ({code,name}));
  sel.innerHTML = '<option value="none">無折扣</option>' +
    cats.map(c => `<option value="${escHtml(c.code)}">${escHtml(c.name)}</option>`).join('');
  if (selectedCode) sel.value = selectedCode;
}

// ═══════════════════════════════════════════════════════════
// fix18-09E：報表卡片顯示設定 Modal
// ═══════════════════════════════════════════════════════════

// fix18-09E：報表卡片顯示 Modal — 對應 HTML id="cardVisibilityModal"
function openCardVisibilityModal() {
  const modal = document.getElementById('cardVisibilityModal');
  if (!modal) return;
  const visible = getVisibleCards();
  // 動態渲染 checkboxes
  const container = document.getElementById('cardVisibilityCheckboxes');
  if (container) {
    container.innerHTML = REPORT_ALL_CARDS.map(label => `
      <label style="display:flex;align-items:center;gap:10px;cursor:pointer;padding:6px 0;border-bottom:1px solid var(--border,#334155)">
        <input type="checkbox" class="cv-checkbox" data-card="${label}" ${visible.includes(label)?'checked':''} style="width:16px;height:16px">
        <span style="font-size:14px">${label}</span>
      </label>`).join('') +
    // fix18-09F：商品分析群組標籤
    `<div style="border-top:2px solid var(--border,#334155);margin-top:10px;padding-top:10px">
      <div style="font-size:12px;color:var(--text-muted);margin-bottom:6px">📊 訂單列表顯示</div>
      <label style="display:flex;align-items:center;gap:10px;cursor:pointer;padding:6px 0">
        <input type="checkbox" id="cvGroupLabelToggle" ${isGroupLabelEnabled()?'checked':''} style="width:16px;height:16px">
        <span style="font-size:14px">商品分析群組標籤</span>
        <span style="font-size:11px;color:var(--text-muted)">在訂單商品下方顯示 📊 群組：xxx</span>
      </label>
    </div>`;
  }
  _updateCardModeButtons(visible);
  modal.classList.add('open');
}

function closeCardVisibilityModal() {
  const modal = document.getElementById('cardVisibilityModal');
  if (modal) modal.classList.remove('open');
}

function saveCardVisibility() {
  const modal = document.getElementById('cardVisibilityModal');
  if (!modal) return;
  const checked = [];
  modal.querySelectorAll('.cv-checkbox:checked').forEach(cb => checked.push(cb.dataset.card));
  saveVisibleCards(checked);
  // fix18-09F：儲存群組標籤開關
  const glToggle = document.getElementById('cvGroupLabelToggle');
  if (glToggle) setGroupLabelEnabled(glToggle.checked);
  closeCardVisibilityModal();
  // Re-render stats
  if (_allOrdersCache.length) {
    const stats = calcStatsFromOrders(_allOrdersCache);
    renderStatCards(stats, _allOrdersCache);
  }
  showToast('✅ 顯示設定已儲存', 'success');
}

function setCardVisibilityMode(mode) {
  if (mode === 'all') {
    saveVisibleCards([...REPORT_ALL_CARDS]);
  } else if (mode === 'simple') {
    saveVisibleCards([...REPORT_SLIM_CARDS]);
  }
  // Update checkboxes in modal
  const visible = getVisibleCards();
  document.querySelectorAll('.cv-checkbox').forEach(cb => {
    cb.checked = visible.includes(cb.dataset.card);
  });
  _updateCardModeButtons(visible);
}

function _updateCardModeButtons(visible) {
  const allBtn    = document.getElementById('cvModeAll');
  const slimBtn   = document.getElementById('cvModeSimple');
  if (!allBtn || !slimBtn) return;
  const isAll  = REPORT_ALL_CARDS.every(c => visible.includes(c));
  const isSlim = REPORT_SLIM_CARDS.length === visible.length && REPORT_SLIM_CARDS.every(c => visible.includes(c));
  allBtn.style.background  = isAll  ? 'var(--accent,#3b82f6)' : '';
  allBtn.style.color       = isAll  ? '#fff' : '';
  slimBtn.style.background = isSlim ? 'var(--accent,#3b82f6)' : '';
  slimBtn.style.color      = isSlim ? '#fff' : '';
}

// alias — for code inside saveCardVisibility that calls renderOrderStats
function renderOrderStats(stats, orders) { renderStatCards(stats, orders); }
// legacy compat
function openReportCardSettings() { openCardVisibilityModal(); }
function closeReportCardSettings() { closeCardVisibilityModal(); }
function saveReportCardSettings() { saveCardVisibility(); }
function setReportCardMode(mode) { setCardVisibilityMode(mode === 'slim' ? 'simple' : mode); }

// ═══════════════════════════════════════════════════════════
// fix18-09C：折扣活動 Campaign 相關功能

// 載入折扣活動列表（全域快取，供 modal 下拉使用）
async function loadDiscountCampaigns() {
  try {
    const res = await apiFetch('/api/discount-campaigns');
    const json = await res.json();
    if (json.success) {
      allDiscountCampaigns = json.data || [];
    }
  } catch (e) {
    console.warn('[DiscountCampaigns] 載入失敗', e.message);
  }
}

// 設定中心：折扣活動 Tab（fix18-09E：同時渲染折扣分類＋折扣活動）
async function loadDiscountCampaignsTab() {
  await Promise.all([
    loadDiscountCampaigns(),
    loadDiscountCategories()
  ]);
  renderDiscountCategoryList();
  renderDiscountCampaignList();
}

function renderDiscountCampaignList() {
  const el = document.getElementById('discountCampaignList');
  if (!el) return;
  if (!allDiscountCampaigns.length) {
    el.innerHTML = '<div style="color:var(--text-muted);font-size:13px;padding:16px 0">尚無折扣活動，點擊「＋ 新增活動」開始設定</div>';
    return;
  }
  el.innerHTML = `
    <table style="width:100%;border-collapse:collapse;font-size:13px">
      <thead>
        <tr style="border-bottom:2px solid var(--border,#334155)">
          <th style="text-align:left;padding:8px 10px;color:var(--text-muted)">活動名稱</th>
          <th style="text-align:left;padding:8px 10px;color:var(--text-muted)">說明</th>
          <th style="text-align:center;padding:8px 10px;color:var(--text-muted)">狀態</th>
          <th style="text-align:center;padding:8px 10px;color:var(--text-muted)">排序</th>
          <th style="text-align:right;padding:8px 10px;color:var(--text-muted)">操作</th>
        </tr>
      </thead>
      <tbody>
        ${allDiscountCampaigns.map(c => `
          <tr style="border-bottom:1px solid var(--border,#334155)">
            <td style="padding:10px;font-weight:600;color:${c.enabled?'var(--text-primary,#f1f5f9)':'var(--text-muted,#64748b)'}">${escHtml(c.name)}</td>
            <td style="padding:10px;color:var(--text-muted,#64748b);font-size:12px">${escHtml(c.description||'—')}</td>
            <td style="padding:10px;text-align:center">
              <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer">
                <input type="checkbox" ${c.enabled?'checked':''} onchange="toggleDiscountCampaign(${c.id},this.checked)" style="width:14px;height:14px">
                <span style="font-size:12px;color:${c.enabled?'#10b981':'var(--text-muted)'}">${c.enabled?'啟用':'停用'}</span>
              </label>
            </td>
            <td style="padding:10px;text-align:center;color:var(--text-muted);font-size:12px">${c.sort_order}</td>
            <td style="padding:10px;text-align:right;white-space:nowrap">
              <button onclick="openCampaignModal(${c.id})" style="padding:4px 12px;font-size:12px;border-radius:6px;border:1px solid var(--border);background:transparent;color:var(--text-secondary);cursor:pointer;margin-right:6px">✏️ 編輯</button>
              <button onclick="deleteDiscountCampaign(${c.id},'${escHtml(c.name)}')" style="padding:4px 12px;font-size:12px;border-radius:6px;border:1px solid var(--danger,#ef4444);background:transparent;color:var(--danger,#ef4444);cursor:pointer">🗑 刪除</button>
            </td>
          </tr>`).join('')}
      </tbody>
    </table>`;
}

// fix18-09D：Modal 新增/編輯
function openCampaignModal(id) {
  const modal = document.getElementById('campaignEditModal');
  if (!modal) return;
  const titleEl = document.getElementById('campaignModalTitle');
  const idEl    = document.getElementById('campaignEditId');
  const nameEl  = document.getElementById('campaignEditName');
  const descEl  = document.getElementById('campaignEditDesc');
  const enaEl   = document.getElementById('campaignEditEnabled');
  const sortEl  = document.getElementById('campaignEditSortOrder');
  if (id) {
    const c = allDiscountCampaigns.find(x => x.id === id);
    if (!c) return;
    if (titleEl) titleEl.textContent = '編輯折扣活動';
    if (idEl)    idEl.value     = c.id;
    if (nameEl)  nameEl.value   = c.name;
    if (descEl)  descEl.value   = c.description || '';
    if (enaEl)   enaEl.checked  = !!c.enabled;
    if (sortEl)  sortEl.value   = c.sort_order || 0;
  } else {
    if (titleEl) titleEl.textContent = '新增折扣活動';
    if (idEl)    idEl.value     = '';
    if (nameEl)  nameEl.value   = '';
    if (descEl)  descEl.value   = '';
    if (enaEl)   enaEl.checked  = true;
    if (sortEl)  sortEl.value   = allDiscountCampaigns.length;
  }
  modal.classList.add('open');
  if (nameEl) setTimeout(() => nameEl.focus(), 100);
}

function closeCampaignModal() {
  const modal = document.getElementById('campaignEditModal');
  if (modal) modal.classList.remove('open');
}

async function saveCampaignModal() {
  const id      = document.getElementById('campaignEditId')?.value;
  const name    = document.getElementById('campaignEditName')?.value?.trim();
  const desc    = document.getElementById('campaignEditDesc')?.value?.trim() || '';
  const enabled = document.getElementById('campaignEditEnabled')?.checked ?? true;
  const sort    = parseInt(document.getElementById('campaignEditSortOrder')?.value || '0', 10);
  if (!name) { showToast('請輸入活動名稱', 'error'); return; }
  try {
    const res = await apiFetch(id ? `/api/discount-campaigns/${id}` : '/api/discount-campaigns', {
      method: id ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, description: desc, enabled, sort_order: sort })
    });
    const json = await res.json();
    if (json.success) {
      closeCampaignModal();
      await loadDiscountCampaigns();
      renderDiscountCampaignList();
      showToast(id ? '✅ 已更新' : '✅ 折扣活動已新增', 'success');
    } else { showToast(json.message || '儲存失敗', 'error'); }
  } catch (e) { showToast('網路錯誤', 'error'); }
}

async function addDiscountCampaign() { openCampaignModal(); } // 相容舊呼叫

async function toggleDiscountCampaign(id, enabled) {
  try {
    await apiFetch('/api/discount-campaigns/' + id, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled })
    });
    await loadDiscountCampaigns();
    renderDiscountCampaignList();
  } catch (e) { showToast('更新失敗', 'error'); }
}

async function editDiscountCampaign(id) { openCampaignModal(id); } // 相容舊呼叫

async function deleteDiscountCampaign(id, name) {
  if (!confirm(`確定要刪除「${name}」活動嗎？`)) return;
  try {
    const res = await apiFetch('/api/discount-campaigns/' + id, { method: 'DELETE' });
    const json = await res.json();
    if (json.success) {
      await loadDiscountCampaigns();
      renderDiscountCampaignList();
      showToast('已刪除', 'success');
    } else { showToast(json.message || '刪除失敗', 'error'); }
  } catch (e) { showToast('網路錯誤', 'error'); }
}

// ─── 修改訂單 Modal：折扣活動下拉刷新 ────────────────────
function refreshEditOrderCampaignDropdown(selectedId) {
  const sel = document.getElementById('editDiscountCampaign');
  if (!sel) return;
  const active = allDiscountCampaigns.filter(c => c.enabled);
  sel.innerHTML = '<option value="">— 不指定 —</option>' +
    active.map(c => `<option value="${c.id}" data-name="${escHtml(c.name)}">${escHtml(c.name)}</option>`).join('');
  if (selectedId) sel.value = selectedId;
}

// 折扣活動變更時自動帶活動名稱
function onDiscountCampaignChange() {
  // 名稱由 saveEditOrder 時從 option text 讀取，這裡不需額外處理
}

// 折扣套用商品切換（fix18-09D：多選 checkbox）
function onDiscountTargetTypeChange() {
  const type = document.getElementById('editDiscountTargetType')?.value;
  const panel = document.getElementById('editDiscountProductPanel');
  if (!panel) return;
  if (type === 'products') {
    panel.style.display = 'block';
    refreshEditDiscountProductCheckboxes();
  } else {
    panel.style.display = 'none';
  }
}

// fix18-09D：checkbox 多選
function refreshEditDiscountProductCheckboxes(selectedNames) {
  const container = document.getElementById('editDiscountProductCheckboxes');
  if (!container) return;
  if (!editOrderItems.length) {
    container.innerHTML = '<div style="color:var(--text-muted);font-size:12px">無商品</div>';
    return;
  }
  // 去重（同名商品只顯示一次）
  const seen = new Set();
  const unique = editOrderItems.filter(i => {
    if (seen.has(i.name)) return false;
    seen.add(i.name); return true;
  });
  const selSet = new Set(selectedNames || []);
  container.innerHTML = unique.map(i => {
    const checked = selSet.has(i.name) ? 'checked' : '';
    const totalQty = editOrderItems.filter(x => x.name === i.name).reduce((s, x) => s + (x.qty||0), 0);
    return `<label style="display:flex;align-items:center;gap:8px;cursor:pointer;padding:4px 0">
      <input type="checkbox" value="${escHtml(i.name)}" ${checked} style="width:15px;height:15px;flex-shrink:0">
      <span style="font-size:13px">${escHtml(i.name)} <span style="color:var(--text-muted);font-size:12px">×${totalQty}</span></span>
    </label>`;
  }).join('');
}

// 取得 checkbox 勾選結果
function getCheckedDiscountProducts() {
  const container = document.getElementById('editDiscountProductCheckboxes');
  if (!container) return [];
  return Array.from(container.querySelectorAll('input[type=checkbox]:checked'))
    .map(cb => cb.value).filter(Boolean);
}

// 相容舊呼叫（不再使用，保留空函式避免 ReferenceError）
function refreshEditDiscountProductDropdown(selectedId, selectedName) {
  // 已被 refreshEditDiscountProductCheckboxes 取代
}

// ─── 折扣活動排行榜 TOP10 ────────────────────────────────
function buildDiscountCampaignMap(orders) {
  const valid = (orders || []).filter(o => {
    if (o.status === 'void' || o.order_status === 'cancelled') return false;
    if (o.order_mode === 'delivery' && o.delivery_status === 'cancelled') return false;
    return Number(o.discount_amount || 0) > 0;
  });
  const map = {};
  valid.forEach(o => {
    const disc = Number(o.discount_amount || 0);
    // fix18-09C：用 discount_campaign_name；舊資料無活動視為「其他」
    const name = o.discount_campaign_name || '其他';
    if (!map[name]) map[name] = { name, total: 0, count: 0 };
    map[name].total += disc;
    map[name].count += 1;
  });
  return Object.values(map).sort((a, b) => b.total - a.total);
}

// 折扣商品 TOP10（fix18-09D 升級版：支援多商品陣列平攤）
function buildDiscountProdMapV2(orders) {
  const valid = (orders || []).filter(o => {
    if (o.status === 'void' || o.order_status === 'cancelled') return false;
    if (o.order_mode === 'delivery' && o.delivery_status === 'cancelled') return false;
    return Number(o.discount_amount || 0) > 0;
  });
  const prodMap = {};
  valid.forEach(o => {
    const disc = Number(o.discount_amount || 0);
    // fix18-09D：優先使用 discount_product_names 陣列
    const targetIsProduct = (o.discount_target_type === 'products' || o.discount_target_type === 'product');
    const names = Array.isArray(o.discount_product_names) && o.discount_product_names.length
      ? o.discount_product_names
      : (o.discount_product_name
          ? o.discount_product_name.split('、').map(s => s.trim()).filter(Boolean)
          : []);
    if (targetIsProduct && names.length) {
      // 多商品：平均分攤
      const share = disc / names.length;
      names.forEach(pname => {
        if (!prodMap[pname]) prodMap[pname] = { name: pname, total: 0, count: 0 };
        prodMap[pname].total += share;
        prodMap[pname].count += 1;
      });
    } else {
      // 整張訂單：平攤到各商品項目
      const items = typeof o.items === 'string' ? JSON.parse(o.items) : (o.items || []);
      const totalQty = items.reduce((s, i) => s + Number(i.qty || 0), 0);
      items.forEach(item => {
        const share = totalQty > 0 ? disc * Number(item.qty || 0) / totalQty : 0;
        if (!prodMap[item.name]) prodMap[item.name] = { name: item.name, total: 0, count: 0 };
        prodMap[item.name].total += share;
        prodMap[item.name].count += 1;
      });
    }
  });
  return Object.values(prodMap).sort((a, b) => b.total - a.total);
}

function openDiscCampaignTop10() {
  const ranked = buildDiscountCampaignMap(_allOrdersCache || []);
  const top10  = ranked.slice(0, 10);
  const tbody  = document.getElementById('discCampaignTop10Body');
  if (!tbody) return;
  tbody.innerHTML = top10.length
    ? top10.map((c, i) => {
        const avg = c.count > 0 ? Math.round(c.total / c.count) : 0;
        return `<tr>
          <td style="font-size:13px;color:var(--text-muted);text-align:center">${i + 1}</td>
          <td style="font-size:13px;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(c.name)}</td>
          <td style="text-align:right;font-family:monospace;color:var(--danger);font-weight:700">NT$${Math.round(c.total)}</td>
          <td style="text-align:right;color:var(--text-secondary)">${c.count}筆</td>
          <td style="text-align:right;font-family:monospace;color:var(--text-secondary)">NT$${avg}</td>
        </tr>`;
      }).join('')
    : '<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:16px">無資料</td></tr>';
  document.getElementById('discCampaignTop10Modal').classList.add('open');
}

function closeDiscCampaignTop10() {
  document.getElementById('discCampaignTop10Modal').classList.remove('open');
}


function renderOrdersTable(orders) {
  const tbody = document.getElementById('ordersBody');
  if (!orders.length) { tbody.innerHTML = '<tr><td colspan="9" class="table-empty">無訂單</td></tr>'; return; }
  const payLabel = { cash:'現金', card:'刷卡', linepay:'LINE', jkopay:'街口', transfer:'轉帳', platform:'平台' };
  const statusMap = { completed:['status-completed','正常'], modified:['status-modified','已修改'], void:['status-void','已作廢'] };
  const modeLabel = { dine_in:'🍽️ 內用', takeout:'🛍️ 外帶', delivery:'🛵 外送', shipping:'📦 宅配' };
  const ostatusLabel = { pending:'待接單', accepted:'已接單', preparing:'製作中', ready:'可取餐', delivering:'配送中', completed:'已完成', cancelled:'已取消' };
  const ostatusCls   = { pending:'ostatus-pending', accepted:'ostatus-accepted', preparing:'ostatus-preparing', ready:'ostatus-ready', delivering:'ostatus-delivering', completed:'ostatus-completed', cancelled:'ostatus-cancelled' };

  tbody.innerHTML = orders.map(o => {
    const [sCls, sLabel] = statusMap[o.status] || ['status-completed','正常'];
    const isVoid = o.status === 'void';
    const modeKey = o.order_mode || 'dine_in';
    const isShipping = o.fulfillment_type === 'shipping' || o.order_mode === 'shipping';
    const ident = o.order_mode === 'dine_in' ? (o.table_number||'—') :
                  o.order_mode === 'takeout'  ? (o.pickup_name||o.customer_name||'—') :
                  isShipping ? (o.shipping_recipient_name||o.customer_name||'—') :
                  (o.delivery_platform||o.customer_name||'—');
    // pickup_time 顯示（LINE 訂單取餐時間）
    // 預購單：pickup_time 格式 "YYYY-MM-DD HH:MM"
    let pickupTag = '';
    if ((o.source === 'line' || o.customer_line_id) && o.pickup_time && o.pickup_time !== '盡快') {
      const pt = o.pickup_time;
      const isPreorderFmt = pt.length > 10 && pt.includes('-') && pt.includes(' ');
      if (isPreorderFmt) {
        // 預購格式：顯示 📅 預購：MM-DD HH:MM
        const dispDate = pt.slice(5, 10), dispTime = pt.slice(11);
        pickupTag = `<br><span style="font-size:11px;color:#a78bfa;font-weight:600">📅 預購：${dispDate} ${dispTime}</span>`;
      } else {
        pickupTag = `<br><span style="font-size:11px;color:#06C755">⏰${pt}</span>`;
      }
    }
    // hotfix13-BUG1：LINE 外送訂單顯示外送地址／備註／距離／外送費／導航連結
    let addressTag = '';
    if (o.order_mode === 'delivery' && o.delivery_address) {
      const distTxt = Number(o.delivery_distance_km) > 0 ? ` · ${o.delivery_distance_km}km` : '';
      const feeTxt  = Number(o.delivery_fee) > 0 ? ` · 運費NT$${o.delivery_fee}` : '';
      const navLink = o.delivery_maps_url ? ` <a href="${escHtml(o.delivery_maps_url)}" target="_blank" rel="noopener" style="color:#60a5fa">🧭導航</a>` : '';
      addressTag = `<br><span style="font-size:11px;color:#94a3b8">📍${escHtml(o.delivery_address)}${distTxt}${feeTxt}${navLink}</span>`
        + (o.delivery_address_note ? `<br><span style="font-size:11px;color:#94a3b8">備註：${escHtml(o.delivery_address_note)}</span>` : '');
    }
    // fix18-10-hotfix18：LINE 冷藏宅配訂單獨立顯示區塊（不可與外送混用）
    let shippingTag = '';
    if (isShipping) {
      const shipStatusLabel = { pending:'待確認', accepted:'已接單', packing:'備貨中', shipped:'已出貨', delivered:'已送達', completed:'已完成', cancelled:'已取消' };
      const sStatus = o.shipping_status || 'pending';
      const fullAddr = `${o.shipping_city||''}${o.shipping_district||''}${o.shipping_address||''}`;
      const arrivalTxt = o.shipping_arrival_type === 'date' && o.shipping_arrival_date ? `📅 ${o.shipping_arrival_date}` : '🚚 最快出貨';
      shippingTag = `<br><span style="font-size:11px;color:#4fc3f7">📞${escHtml(o.shipping_phone||'')}</span>`
        + `<br><span style="font-size:11px;color:#94a3b8">📍${escHtml(fullAddr)}</span>`
        + (o.shipping_address_note ? `<br><span style="font-size:11px;color:#94a3b8">備註：${escHtml(o.shipping_address_note)}</span>` : '')
        + `<br><span style="font-size:11px;color:#94a3b8">${arrivalTxt} · 運費NT$${Number(o.shipping_fee||0)}</span>`
        + `<br><span style="font-size:11px;color:#4fc3f7;font-weight:700">物流狀態：${shipStatusLabel[sStatus]||sStatus}</span>`;
    }
    return `
      <tr style="${isVoid?'opacity:0.5':''}">
        <td><span class="order-num">${escHtml(o.order_number)}</span></td>
        <td><span class="mode-badge mode-${modeKey}">${modeLabel[modeKey]||modeKey}</span></td>
        <td style="font-size:12px;color:#999">${twTime(o.created_at,'time')}</td>
        <td style="font-size:13px">${escHtml(ident)}${pickupTag}${addressTag}${shippingTag}</td>
        <td style="font-size:12px">${o.items.map(i => {
          const groupName = isGroupLabelEnabled() ? getAnalysisGroupName(i.name) : null;
          return `${i.name}×${i.qty}` + (groupName ? `<br><span style="font-size:10px;color:#818cf8;background:rgba(99,102,241,0.12);border-radius:3px;padding:0 4px">📊 ${escHtml(groupName)}</span>` : '');
        }).join('<br><span style="color:var(--border,#334155)">─</span><br>')}</td>
        <td style="font-size:12px">${payLabel[o.payment_method]||o.payment_method}${o.payment_display?'<br>'+c54PayBadge(o)+(o.payment_status==='paid'&&o.payment_confirm_source==='manual'?'<br><span style="font-size:10px;background:#27AE60;color:#fff;padding:1px 5px;border-radius:4px">現場確認已收</span>':''):o.payment_method==='linepay'?
            (o.payment_status==='paid'&&o.payment_confirm_source==='manual'?'<br><span style="font-size:10px;background:#27AE60;color:#fff;padding:1px 5px;border-radius:4px">現場確認已收</span>':
             o.payment_status==='paid'?'<br><span style="font-size:10px;background:#27AE60;color:#fff;padding:1px 5px;border-radius:4px">已付款</span>':
             o.payment_status==='failed'?'<br><span style="font-size:10px;background:#E74C3C;color:#fff;padding:1px 5px;border-radius:4px">付款失敗</span>':
             o.payment_status==='expired'?'<br><span style="font-size:10px;background:#E74C3C;color:#fff;padding:1px 5px;border-radius:4px">付款逾時</span>':
             '<br><span style="font-size:10px;background:#2980B9;color:#fff;padding:1px 5px;border-radius:4px">待付款</span>')
          :''}</td>
        <td style="font-family:monospace;white-space:nowrap">
          ${(function(){
            const disc=Number(o.discount_amount||0);
            if(disc<=0) return '<span style="font-weight:700;color:#f5a623">NT$'+o.total+'</span>';
            const origTotal=o.original_total||Number(o.total)+disc;
            const isHighDisc = origTotal > 0 && disc/origTotal >= 0.5;
            const cat = normalizeDiscountCategory(o.discount_category);
            const catLabel = DISCOUNT_CATEGORY_DISPLAY[cat] || '';
            const catBadge = cat && cat!=='none' ? '<br><span class="disc-badge disc-badge-'+cat+'">'+(catLabel||cat)+'</span>' : '';
            const highWarn = isHighDisc ? '<br><span class="high-discount-warn">⚠ 高折扣</span>' : '';
            // fix18-09D：顯示折扣活動與多商品名稱
            const campDisp = o.discount_campaign_name ? '<div style="font-size:11px;color:#fbbf24">🎯 '+escHtml(o.discount_campaign_name)+'</div>' : '';
            const _pnames09d = Array.isArray(o.discount_product_names)&&o.discount_product_names.length ? o.discount_product_names : (o.discount_product_name?o.discount_product_name.split('、').map(s=>s.trim()).filter(Boolean):[]);
            const _isProd09d = (o.discount_target_type==='products'||o.discount_target_type==='product');
            const prodDisp = (_isProd09d&&_pnames09d.length) ? '<div style="font-size:11px;color:#a78bfa">📦 '+escHtml(_pnames09d.join('、'))+'</div>' : '';
            return '<div style="font-size:11px;color:var(--text-muted,#94a3b8)">原價 NT$'+origTotal+'</div>'
              +'<div style="font-size:12px;color:#ef4444">💸 -NT$'+disc+'</div>'
              +'<div style="font-weight:700;color:#f5a623;font-size:15px">NT$'+o.total+'</div>'
              +catBadge+campDisp+prodDisp+highWarn;
          })()}
        </td>
        <td>
          <span class="order-status ${sCls}">${sLabel}</span>
          ${o.order_status&&o.order_status!=='completed'?`<br><span class="ostatus-badge ${ostatusCls[o.order_status]||''}">${ostatusLabel[o.order_status]||o.order_status}</span>`:''}
          ${o.refund_status==='pending_refund'?'<br><span class="ostatus-badge" style="background:#f97316;color:#fff">💸 待退款</span>':''}
          ${o.refund_status==='refunded'?'<br><span class="ostatus-badge" style="background:#64748b;color:#fff">已退款</span>':''}
        </td>
        <td>
          <div class="order-actions">
            <button class="btn-icon" onclick="showOrderDetail('${o.id}')">📋</button>
            ${!isVoid?`<button class="btn-icon edit-btn" onclick="openEditOrder('${o.id}')">✏️</button>`:''}
            ${!isVoid?`<button class="btn-icon void-btn" onclick="openVoidModal('${o.id}','${escHtml(o.order_number)}','${o.total}')">🚫</button>`:''}
            <button class="btn-icon print-btn" onclick="reprintOrder('${o.id}')">🖨️</button>
            ${o.payment_method==='cash'?`<button class="btn-icon" style="background:var(--success);color:#fff" title="開錢櫃" onclick="openDrawerFromOrder('${o.id}')">💰</button>`:''}
            ${o.payment_method==='linepay'&&o.payment_status!=='paid'&&!isVoid?`<button class="btn-icon" style="background:#06C755;color:#fff;font-size:11px" title="確認收款" onclick="confirmLinePayPayment('${o.uuid||o.id}','${escHtml(o.order_number)}')">💚 確認收款</button>`:''}
            ${o.refund_status==='pending_refund'?`<button class="btn-icon" style="background:#f97316;color:#fff;font-size:11px" title="標記已退款" onclick="markOrderRefunded('${o.id}','${escHtml(o.order_number)}')">💸 標記已退款</button>`:''}
          </div>
        </td>
      </tr>`;
  }).join('');
}

// hotfix13-BUG6：LinePay 已付款訂單取消後的待退款清單，標記店家已完成退款
async function markOrderRefunded(orderId, orderNumber) {
  if (!confirm(`確認訂單 ${orderNumber} 已完成退款給顧客？`)) return;
  try {
    const res  = await apiFetch(`/api/orders/${orderId}/refund-complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    const json = await res.json();
    if (json.success) {
      showToast('已標記為已退款', 'success');
      refreshCurrentOrderView();
    } else {
      showToast(json.message || '操作失敗', 'error');
    }
  } catch { showToast('網路錯誤', 'error'); }
}

function renderDeliveryTable(orders) {
  const tbody = document.getElementById('deliveryOrdersBody');
  if (!orders || !orders.length) { tbody.innerHTML = '<tr><td colspan="13" class="table-empty">無外送訂單</td></tr>'; return; }
  const payLabel = { cash:'現金', card:'刷卡', linepay:'LINE', jkopay:'街口', transfer:'轉帳', platform:'平台' };
  const statusMap = { completed:['status-completed','正常'], modified:['status-modified','已修改'], void:['status-void','已作廢'] };
  // 外送狀態設定
  const dstatusLabel = { preparing:'製作中', completed:'已完成', cancelled:'已取消' };
  const dstatusCls   = { preparing:'ostatus-preparing', completed:'ostatus-completed', cancelled:'ostatus-cancelled' };

  tbody.innerHTML = orders.map(o => {
    const [sCls, sLabel] = statusMap[o.status] || ['status-completed','正常'];
    const isVoid = o.status === 'void';
    const isCancelled = o.delivery_status === 'cancelled';
    const itemsText = (o.items||[]).map(i => `${escHtml(i.name)}×${i.qty}`).join('、');
    const commText = Number(o.platform_commission_amount) > 0
      ? `NT$${o.platform_commission_amount}（${o.platform_commission_rate}%）`
      : '—';
    // 外送狀態 Dropdown（非作廢才可操作）
    const ds = o.delivery_status || 'preparing';
    const dsOptions = ['preparing','completed','cancelled'].map(v =>
      `<option value="${v}" ${ds===v?'selected':''}>${dstatusLabel[v]||v}</option>`
    ).join('');
    const dsSelect = isVoid
      ? `<span class="ostatus-badge ${dstatusCls[ds]||''}">${dstatusLabel[ds]||ds}</span>`
      : `<select class="delivery-status-select ds-${ds}" onchange="changeDeliveryStatus('${o.id}',this.value)">${dsOptions}</select>`;

    return `
      <tr style="${isVoid||isCancelled ? 'opacity:0.55' : ''}">
        <td><span class="order-num">${escHtml(o.order_number)}</span></td>
        <td style="font-size:12px;color:#999;white-space:nowrap">${twTime(o.created_at,'time')}</td>
        <td style="font-weight:600;color:#ce93d8">${escHtml(o.delivery_platform||'—')}</td>
        <td style="font-size:12px;color:var(--text-muted);font-family:monospace">${escHtml(o.platform_order_no||'—')}</td>
        <td style="font-size:13px">${escHtml(o.customer_name||o.pickup_name||'—')}</td>
        <td style="font-size:12px;max-width:160px" title="${escHtml(o.delivery_address||'')}">
          ${o.delivery_address
            ? (o.delivery_maps_url
                ? `<a href="${escHtml(o.delivery_maps_url)}" target="_blank" rel="noopener" style="color:#60a5fa">📍 ${escHtml(o.delivery_address)}</a>`
                : `📍 ${escHtml(o.delivery_address)}`)
            : '<span style="color:var(--text-muted)">—</span>'}
          ${o.delivery_address_note ? `<div style="font-size:11px;color:var(--text-muted)">備註：${escHtml(o.delivery_address_note)}</div>` : ''}
        </td>
        <td style="font-size:12px;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${itemsText}">${itemsText||'—'}</td>
        <td style="font-family:monospace;white-space:nowrap;${isCancelled?'opacity:0.5':''}">
          ${(function(){
            const disc=Number(o.discount_amount||0);
            if(disc<=0) return '<span style="font-weight:700;color:#f5a623">NT$'+o.total+'</span>';
            const origTotal=o.original_total||Number(o.total)+disc;
            const isHighDisc = origTotal > 0 && disc/origTotal >= 0.5;
            const cat = normalizeDiscountCategory(o.discount_category);
            const catLabel = DISCOUNT_CATEGORY_DISPLAY[cat] || '';
            const catBadge = cat && cat!=='none' ? '<br><span class="disc-badge disc-badge-'+cat+'">'+(catLabel||cat)+'</span>' : '';
            const highWarn = isHighDisc ? '<br><span class="high-discount-warn">⚠ 高折扣</span>' : '';
            // fix18-09D：顯示折扣活動與多商品名稱
            const campDisp2 = o.discount_campaign_name ? '<div style="font-size:11px;color:#fbbf24">🎯 '+escHtml(o.discount_campaign_name)+'</div>' : '';
            const _pnames09d2 = Array.isArray(o.discount_product_names)&&o.discount_product_names.length ? o.discount_product_names : (o.discount_product_name?o.discount_product_name.split('、').map(s=>s.trim()).filter(Boolean):[]);
            const _isProd09d2 = (o.discount_target_type==='products'||o.discount_target_type==='product');
            const prodDisp2 = (_isProd09d2&&_pnames09d2.length) ? '<div style="font-size:11px;color:#a78bfa">📦 '+escHtml(_pnames09d2.join('、'))+'</div>' : '';
            return '<div style="font-size:11px;color:var(--text-muted,#94a3b8)">原價 NT$'+origTotal+'</div>'
              +'<div style="font-size:12px;color:#ef4444">💸 -NT$'+disc+'</div>'
              +'<div style="font-weight:700;color:#f5a623;font-size:15px">NT$'+o.total+'</div>'
              +catBadge+campDisp2+prodDisp2+highWarn;
          })()}
        </td>
        <td style="font-family:monospace;color:${isCancelled?'var(--text-muted)':'var(--danger)'};white-space:nowrap;${isCancelled?'text-decoration:line-through':''}">${commText}</td>
        <td style="font-family:monospace;color:${isCancelled?'var(--text-muted)':'var(--success)'};white-space:nowrap;${isCancelled?'text-decoration:line-through':''}">NT$${o.store_actual_income||o.total}</td>
        <td style="font-size:12px">${payLabel[o.payment_method]||o.payment_method||'—'}</td>
        <td>${dsSelect}</td>
        <td>
          <div class="order-actions">
            <button class="btn-icon" onclick="showOrderDetail('${o.id}')">📋</button>
            ${!isVoid ? `<button class="btn-icon edit-btn" onclick="openEditOrder('${o.id}')">✏️</button>` : ''}
            ${!isVoid ? `<button class="btn-icon void-btn" onclick="openVoidModal('${o.id}','${escHtml(o.order_number)}','${o.total}')">🚫</button>` : ''}
            <button class="btn-icon print-btn" onclick="reprintOrder('${o.id}')">🖨️</button>
          </div>
        </td>
      </tr>`;
  }).join('');
}

async function changeDeliveryStatus(orderId, newStatus) {
  try {
    const res = await apiFetch(`/api/orders/${orderId}/delivery-status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ delivery_status: newStatus })
    });
    const json = await res.json();
    if (json.success) {
      const label = { preparing:'製作中', completed:'已完成', cancelled:'已取消' }[newStatus] || newStatus;
      showToast(`狀態已更新：${label}`, 'success');
      // 更新統計（取消可能影響報表）
      loadDeliveryReport();
    } else {
      showToast(json.message || '更新失敗', 'error');
    }
  } catch { showToast('網路錯誤', 'error'); }
}

// ── C3：訂單詳情頁「距離級距滿額免運」metadata 顯示 ──────────────────────
// delivery_fee_meta 是 JSON 字串（見 routes/line-orders.js 送單時寫入），舊訂單
// 沒有這個欄位或格式壞掉時一律安全 fallback，不可讓整個訂單詳情頁報錯。
function parseDeliveryFeeMeta(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return null; }
}

function _deliveryFeeMetaModeLabel(mode) {
  const map = { legacy: '沿用全店設定', none: '不優惠', full: '滿額全免', fixed: '滿額固定折抵' };
  return map[mode] || '沿用全店設定';
}

// 組出訂單詳情頁「距離／命中級距／原始外送費／滿額門檻／優惠模式／滿額折抵／最終外送費」
// 明細；有 metadata 就顯示完整明細（最終外送費只顯示一次，不與舊版簡單行重複），
// 沒有 metadata（舊訂單）則 fallback 回既有「距離 X km ｜ 外送費 NT$Y」單行顯示。
function buildDeliveryFeeMetaHtml(o) {
  const meta = parseDeliveryFeeMeta(o.delivery_fee_meta);
  const distKm = Number(o.delivery_distance_km) || 0;
  if (meta) {
    const lines = [];
    const metaDistKm = (meta.distance_km != null && meta.distance_km !== '') ? Number(meta.distance_km) : distKm;
    if (metaDistKm > 0) lines.push(`配送距離：${metaDistKm} km`);
    if (meta.matched_max_km != null && meta.matched_max_km !== '' && Number(meta.matched_max_km) > 0) {
      lines.push(`命中級距：≤ ${Number(meta.matched_max_km)} km`);
    }
    if (meta.raw_fee != null && meta.raw_fee !== '') lines.push(`原始外送費：NT$${Math.round(Number(meta.raw_fee) || 0)}`);
    const threshold = meta.free_threshold != null ? Number(meta.free_threshold) : 0;
    if (threshold > 0) lines.push(`滿額門檻：NT$${Math.round(threshold)}`);
    lines.push(`優惠模式：${_deliveryFeeMetaModeLabel(meta.free_rule_type || meta.mode)}`);
    const discount = meta.delivery_discount != null ? Number(meta.delivery_discount) : (meta.discount != null ? Number(meta.discount) : 0);
    if (discount > 0) lines.push(`滿額折抵：-NT$${Math.round(discount)}`);
    const finalFee = meta.final_fee != null ? Number(meta.final_fee) : Number(o.delivery_fee || 0);
    lines.push(`最終外送費：NT$${Math.round(finalFee)}`);
    return `<div style="color:#94a3b8;font-size:12px;line-height:1.7">${lines.join('<br>')}</div>`;
  }
  // 舊訂單沒有 metadata：維持既有簡單顯示，不報錯、不新增假資料
  if (distKm > 0) {
    return `<div style="color:#94a3b8;font-size:12px">距離：${distKm} km ｜ 外送費：NT$${o.delivery_fee || 0}</div>`;
  }
  return '';
}

async function showOrderDetail(orderId) {
  try {
    const [orderRes, logsRes] = await Promise.all([
      apiFetch('/api/orders/' + orderId),
      apiFetch('/api/orders/' + orderId + '/logs')
    ]);
    const orderJson = await orderRes.json();
    const logsJson  = await logsRes.json();
    if (!orderJson.success) return;
    const o = orderJson.data;
    const logs = logsJson.success ? logsJson.data : [];
    currentOrderForPrint = o;

    const payLabel = { cash:'💵 現金', linepay:'💚 LINE Pay', card:'💳 刷卡', transfer:'🏦 轉帳' };
    const isCash = o.payment_method === 'cash';
    const isVoid = o.status === 'void';
    const statusMap = { completed:'正常', modified:'已修改', void:'已作廢' };

    const logsHtml = logs.length ? `
      <div class="order-log-section">
        <h4>📝 修改 / 作廢記錄（共 ${logs.length} 筆）</h4>
        ${logs.map(l => {
          // fix18-09：解析 after_data 的所有 diff
          let diffHtml = '';
          try {
            const afterData = typeof l.after_data === 'string' ? JSON.parse(l.after_data) : (l.after_data || {});
            const pd = afterData.platform_diff;
            if (pd) {
              if (pd.created_at_before && pd.created_at_after && pd.created_at_before !== pd.created_at_after) {
                diffHtml += `<div class="log-diff" style="color:#a78bfa">訂單日期：${escHtml(pd.created_at_before)} → ${escHtml(pd.created_at_after)}</div>`;
              }
              if (pd.discount_category_before && pd.discount_category_after && pd.discount_category_before !== pd.discount_category_after) {
                diffHtml += `<div class="log-diff" style="color:#fbbf24">折扣分類：${escHtml(pd.discount_category_before)} → ${escHtml(pd.discount_category_after)}</div>`;
              }
              if (pd.discount_note_before !== undefined && pd.discount_note_before !== pd.discount_note_after) {
                diffHtml += `<div class="log-diff" style="color:#fbbf24">折扣備註：${escHtml(pd.discount_note_before||'空白')} → ${escHtml(pd.discount_note_after||'空白')}</div>`;
              }
              // fix18-09C
              if (pd.discount_campaign_before !== undefined && pd.discount_campaign_before !== pd.discount_campaign_after) {
                diffHtml += `<div class="log-diff" style="color:#fbbf24">折扣活動：${escHtml(pd.discount_campaign_before||'無')} → ${escHtml(pd.discount_campaign_after||'無')}</div>`;
              }
              if (pd.discount_product_before !== undefined && pd.discount_product_before !== pd.discount_product_after) {
                diffHtml += `<div class="log-diff" style="color:#a78bfa">折扣商品：${escHtml(pd.discount_product_before||'無')} → ${escHtml(pd.discount_product_after||'無')}</div>`;
              }
              if (pd.platform_before && pd.platform_after && pd.platform_before !== pd.platform_after) {
                diffHtml += `<div class="log-diff" style="color:#ce93d8">平台來源：${escHtml(pd.platform_before)} → ${escHtml(pd.platform_after)}｜抽成率：${pd.commission_rate_before}% → ${pd.commission_rate_after}%</div>`;
              }
            }
          } catch {}
          const reasonDisplay = (l.reason||'—').split('｜')[0];
          return `
          <div class="log-item">
            <div class="log-item-header">
              <span class="log-action-${l.action}">${l.action === 'void' ? '🚫 作廢' : '✏️ 修改'}</span>
              <span class="log-time">${twTime(l.created_at,'datetime')}</span>
            </div>
            <div class="log-reason">原因：${escHtml(reasonDisplay)}</div>
            <div class="log-diff">
              金額：NT$${l.before_total} → NT$${l.after_total}
              ${l.amount_diff !== 0 ? `（${l.amount_diff > 0 ? '＋' : ''}${l.amount_diff}）` : ''}
              ｜付款：${l.before_payment} → ${l.after_payment}
            </div>
            ${diffHtml}
          </div>`;}).join('')}
      </div>` : '';

    document.getElementById('orderDetailBody').innerHTML = `
      <div style="padding:16px 20px">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
          <p style="font-family:monospace;color:#f5a623">訂單：${escHtml(o.order_number)}</p>
          <span class="order-status ${isVoid?'status-void':o.status==='modified'?'status-modified':'status-completed'}">${statusMap[o.status]||'正常'}</span>
        </div>
        <p style="font-size:12px;color:#999;margin-bottom:16px">${twTime(o.created_at,'datetime')}</p>
        ${isVoid ? `<div style="background:#2a0a0a;border:1px solid var(--danger);border-radius:6px;padding:8px 12px;margin-bottom:12px;font-size:13px;color:var(--danger)">🚫 作廢原因：${escHtml(o.void_reason||'—')}</div>` : ''}
        ${o.refund_status==='pending_refund' ? `<div style="background:#3a1f0a;border:1px solid #f97316;border-radius:6px;padding:8px 12px;margin-bottom:12px;font-size:13px;color:#f97316">💸 該筆為 LINE Pay 已付款訂單，取消後請至待退款清單完成退款</div>` : ''}
        ${o.refund_status==='refunded' ? `<div style="background:#1a1a2a;border:1px solid #64748b;border-radius:6px;padding:8px 12px;margin-bottom:12px;font-size:13px;color:#94a3b8">✅ 已完成退款${o.refunded_at?'（'+twTime(o.refunded_at,'datetime')+'）':''}</div>` : ''}
        ${o.order_mode==='delivery' && o.delivery_address ? `
        <div style="background:#0f1f2f;border:1px solid #334155;border-radius:6px;padding:8px 12px;margin-bottom:12px;font-size:13px">
          <div>📍 外送地址：${escHtml(o.delivery_address)}</div>
          ${o.delivery_address_note ? `<div style="color:#94a3b8;font-size:12px">備註：${escHtml(o.delivery_address_note)}</div>` : ''}
          ${buildDeliveryFeeMetaHtml(o)}
          ${o.delivery_maps_url ? `<div><a href="${escHtml(o.delivery_maps_url)}" target="_blank" rel="noopener" style="color:#60a5fa">🧭 開啟導航</a></div>` : ''}
        </div>` : ''}
        <div class="receipt-body" style="margin:0;padding:0;border-bottom:1px dashed #333;padding-bottom:12px;margin-bottom:12px">
          ${o.items.map(i=>`
            <div class="receipt-item">
              <span class="receipt-item-name">${escHtml(i.name)}</span>
              <span class="receipt-item-qty">x${i.qty}</span>
              <span class="receipt-item-price">${escHtml(c54LineAmountText(i))}</span>
            </div>`).join('')}
        </div>
        <div style="display:flex;justify-content:space-between;font-size:14px;margin-bottom:6px;color:#999">
          <span>付款方式</span><span>${payLabel[o.payment_method]||o.payment_method}${o.payment_display?' '+c54PayBadge(o):''}</span>
        </div>
        ${o.customer_name||o.customer_phone ? `
        <div style="display:flex;justify-content:space-between;font-size:14px;margin-bottom:6px;color:#999">
          <span>顧客</span><span>${escHtml(o.customer_name||'')} ${escHtml(o.customer_phone||'')}</span>
        </div>` : ''}
        ${o.note ? `
        <div style="display:flex;justify-content:space-between;font-size:14px;margin-bottom:6px;color:#999">
          <span>備註</span><span>${escHtml(o.note)}</span>
        </div>` : ''}
        <div style="border-top:1px solid #333;margin-top:12px;padding-top:12px">
          ${(function(){
            const disc=Number(o.discount_amount||0);
            const origTotal=o.original_total||Number(o.total)+disc;
            const codeRow=o.coupon_code
              ? '<div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:4px;color:#999"><span>🎟️ 優惠券</span><span style="font-family:monospace">'+escHtml(o.coupon_code)+'</span></div>'
              : '';
            const discRows=disc>0
              ? codeRow
                +'<div style="display:flex;justify-content:space-between;font-size:14px;margin-bottom:4px;color:#999"><span>原價</span><span style="font-family:monospace">NT$'+origTotal+'</span></div>'
                +'<div style="display:flex;justify-content:space-between;font-size:14px;margin-bottom:4px;color:#06C755"><span>折扣</span><span style="font-family:monospace">-NT$'+disc+'</span></div>'
                +(o.discount_category&&o.discount_category!=='none'?'<div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px;color:#fbbf24"><span>折扣分類</span><span>'+(DISCOUNT_CATEGORY_DISPLAY[o.discount_category]||o.discount_category)+'</span></div>':'')
                +(o.discount_campaign_name?'<div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px;color:#fbbf24"><span>折扣活動</span><span>'+escHtml(o.discount_campaign_name)+'</span></div>':'')
                +(function(){
                  const _pnms2=Array.isArray(o.discount_product_names)&&o.discount_product_names.length?o.discount_product_names:(o.discount_product_name?o.discount_product_name.split('、').map(s=>s.trim()).filter(Boolean):[]);
                  const _isProd2=(o.discount_target_type==='products'||o.discount_target_type==='product');
                  return(_isProd2&&_pnms2.length)?'<div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px;color:#a78bfa"><span>折扣商品</span><span>'+escHtml(_pnms2.join('、'))+'</span></div>':'';
                })()
                +(o.discount_note?'<div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:6px;color:#94a3b8"><span>折扣備註</span><span>'+escHtml(o.discount_note)+'</span></div>':'')
              : '';
            const label=disc>0?'實收':'應收';
            return discRows+'<div style="display:flex;justify-content:space-between;font-size:20px;font-weight:900"><span>'+label+'</span><span style="color:#f5a623;font-family:monospace">NT$'+o.total+'</span></div>';
          })()}
        </div>
        ${isCash ? `
        <div style="display:flex;justify-content:space-between;font-size:14px;padding-top:6px;color:#999">
          <span>實收</span><span style="font-family:monospace">NT$${o.received_amount||0}</span>
        </div>
        <div style="display:flex;justify-content:space-between;font-size:14px;padding-top:4px;color:#4caf50">
          <span>找零</span><span style="font-family:monospace">NT$${o.change_amount||0}</span>
        </div>` : ''}
      </div>
      ${logsHtml}
    `;
    document.getElementById('orderDetailModal').classList.add('open');
  } catch(e) {
    showToast('載入失敗：' + e.message, 'error');
  }
}

function closeOrderDetail() {
  document.getElementById('orderDetailModal').classList.remove('open');
  currentOrderForPrint = null;
}

// ===== 商品管理頁 =====
async function loadProductsPage() {
  try {
    const res = await apiFetch('/api/products');
    const json = await res.json();
    if (json.success) renderProductsTable(json.data);
  } catch {
    showToast('商品載入失敗', 'error');
  }
}

function renderProductsTable(products) {
  const tbody = document.getElementById('productsBody');
  if (!products.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="table-empty">尚無商品</td></tr>';
    updateProductsSelectedCount();
    return;
  }
  const catEmoji = {};
  allCategories.forEach(c => { catEmoji[c.name] = c.icon || '📌'; });
  tbody.innerHTML = products.map(p => {
    const imgSrc = p.image || getLocalImage(p.id) || '';
    const thumbHtml = imgSrc
      ? `<img class="product-thumb" src="${escAttr(imgSrc)}" alt="${escAttr(p.name)}" onerror="this.outerHTML='<div class=\\'product-thumb-placeholder\\'>${catEmoji[p.category]||'🍽️'}</div>'">`
      : `<div class="product-thumb-placeholder">${catEmoji[p.category] || '🍽️'}</div>`;

    let invBadge = '';
    if (p.inventory_enabled) {
      if (p.has_formula) {
        invBadge = `<br><span class="order-status" style="margin-top:4px;display:inline-block;background:rgba(167,139,250,.15);color:#a78bfa;border:1px solid rgba(167,139,250,.3)">食材控管</span>`;
      } else {
        const units = p.available_units !== null ? p.available_units : 0;
        const cls = units <= 0 ? 'status-void' : p.is_low_stock ? 'status-modified' : 'status-completed';
        invBadge = `<br><span class="order-status ${cls}" style="margin-top:4px;display:inline-block">${units <= 0 ? '售完' : `庫存${units}份`}</span>`;
      }
    }
    // LINE 狀態 badge
    const showOnLine  = p.show_on_line != null ? Number(p.show_on_line) : 1;
    const saleStatus  = p.sale_status  || 'available';
    const lineBadge   = !showOnLine
      ? '<span class="order-status status-void" style="margin-left:4px;display:inline-block;font-size:11px">LINE未上架</span>'
      : '<span class="order-status status-completed" style="margin-left:4px;display:inline-block;font-size:11px">LINE上架</span>';
    const saleBadge   = { sold_out_today:'<span class="order-status status-modified" style="margin-left:4px;display:inline-block;font-size:11px">今日完售</span>',
        paused:'<span class="order-status status-void" style="margin-left:4px;display:inline-block;font-size:11px">暫停販售</span>',
        sold_out_indefinitely:'<span class="order-status status-void" style="margin-left:4px;display:inline-block;font-size:11px">長期下架</span>' }[saleStatus] || '';
    // fix18-10-hotfix30-B 第五點：LINE 點餐販售模式膠囊（外帶＋外送／僅外帶／僅外送），
    // 只影響 line-order.html 的顯示邏輯，與冷藏宅配設定無關，這裡只是唯讀顯示，不做篩選。
    const _lineTo = p.line_takeout_enabled  != null ? Number(p.line_takeout_enabled)  : 1;
    const _lineDl = p.line_delivery_enabled != null ? Number(p.line_delivery_enabled) : 1;
    const modeBadge = (_lineTo && _lineDl)
      ? '<span class="order-status status-completed" style="margin-left:4px;display:inline-block;font-size:11px">外帶＋外送</span>'
      : (_lineTo ? '<span class="order-status status-modified" style="margin-left:4px;display:inline-block;font-size:11px">僅外帶</span>'
        : (_lineDl ? '<span class="order-status status-modified" style="margin-left:4px;display:inline-block;font-size:11px">僅外送</span>' : ''));
    return `
      <tr>
        <td style="text-align:center"><input type="checkbox" class="product-row-check" data-product-id="${p.id}" onchange="updateProductsSelectedCount()"></td>
        <td>${thumbHtml}</td>
        <td style="font-weight:600">${escHtml(p.name)}${invBadge}${lineBadge}${saleBadge}${modeBadge}</td>
        <td>${catEmoji[p.category] || ''} ${p.category}</td>
        <td style="font-family:monospace;color:#f5a623;font-weight:700">$${p.price}</td>
        <td><span class="status-badge ${p.enabled ? 'status-on' : 'status-off'}">${p.enabled ? '販售中' : '已停用'}</span></td>
        <td>
          <button class="btn-icon" onclick="openProductModal(${p.id})" style="margin-right:4px">✏️ 編輯</button>
          ${hasFeature('line_order') ? `<button class="btn-icon" onclick="openLineSettingsModal(${p.id})" style="margin-right:4px;background:#06C755;color:#fff;border:none">📲 LINE設定</button>` : ''}
          <button class="btn-icon danger" onclick="deleteProduct(${p.id})">🗑️ 刪除</button>
        </td>
      </tr>`;
  }).join('');
  updateProductsSelectedCount();
}

function openProductModal(id) {
  _imageCleared = false;  // 重置清除旗標
  document.getElementById('editProductId').value = id || '';
  document.getElementById('editProductImage').value = '';
  document.getElementById('editProductImageUrl').value = '';
  document.getElementById('productModalTitle').textContent = id ? '編輯商品' : '新增商品';
  document.getElementById('editProductName').value = '';
  document.getElementById('editProductPrice').value = '';
  // 重置多模式價格
  const safeSet = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  safeSet('editDineInPrice', '');
  safeSet('editTakeawayPrice', '');
  safeSet('editDeliveryPrice', '');
  document.getElementById('editProductEnabled').checked = true;
  document.getElementById('editInventoryEnabled').checked = false;
  document.getElementById('editAllocatedGrams').value = '';
  document.getElementById('editCurrentStockGrams').value = '';
  document.getElementById('editLowStockAlert').value = '5';
  window._editProductHasFormula = false;
  setImagePreview('');
  toggleInventoryFields(false);

  // 動態分類選單
  const catSel = document.getElementById('editProductCategory');
  if (catSel) {
    catSel.innerHTML = allCategories.map(c =>
      `<option value="${escHtml(c.name)}">${c.icon||''} ${escHtml(c.name)}</option>`
    ).join('');
    if (!catSel.options.length) catSel.innerHTML = '<option value="主食">🍚 主食</option>';
  }

  if (id) {
    apiFetch('/api/products/' + id).then(r => r.json()).then(json => {
      if (json.success) {
        const p = json.data;
        document.getElementById('editProductName').value = p.name;
        if (catSel) catSel.value = p.category;
        document.getElementById('editProductPrice').value = p.price;
        // 載入多模式價格
        const safeSet = (id, v) => { const el = document.getElementById(id); if (el) el.value = v || ''; };
        safeSet('editDineInPrice',   p.dine_in_price || '');
        safeSet('editTakeawayPrice', p.takeaway_price || '');
        safeSet('editDeliveryPrice', p.delivery_price || '');
        document.getElementById('editProductEnabled').checked = !!p.enabled;
        document.getElementById('editInventoryEnabled').checked = !!p.inventory_enabled;
        document.getElementById('editAllocatedGrams').value = p.allocated_grams || '';
        document.getElementById('editCurrentStockGrams').value = p.current_stock_grams || '';
        document.getElementById('editLowStockAlert').value = p.low_stock_alert || 5;
        window._editProductHasFormula = !!p.has_formula;
        toggleInventoryFields(!!p.has_formula);
        // 載入圖片：優先 server，再查 localStorage（但若已清除不重帶）
        const imgSrc = p.image || getLocalImage(p.id) || '';
        document.getElementById('editProductImage').value = imgSrc;
        if (imgSrc) {
          document.getElementById('editProductImageUrl').value = imgSrc.startsWith('data:') ? '' : imgSrc;
          setImagePreview(imgSrc);
        }
      }
    });
  }
  document.getElementById('productModal').classList.add('open');
}

function toggleInventoryFields(hasFormula) {
  const enabled = document.getElementById('editInventoryEnabled')?.checked;
  const fields  = document.getElementById('inventoryFields');
  if (!fields) return;
  fields.style.display = enabled ? 'block' : 'none';
  const isFormula = hasFormula != null ? hasFormula : (window._editProductHasFormula || false);
  const notice   = document.getElementById('formulaControlledNotice');
  const stockRow = document.getElementById('stockGramsRow');
  if (notice)   notice.style.display   = (enabled && isFormula) ? 'block' : 'none';
  if (stockRow) stockRow.style.display = (enabled && isFormula) ? 'none'  : '';
}

function closeProductModal() {
  document.getElementById('productModal').classList.remove('open');
}

async function saveProduct() {
  const id = document.getElementById('editProductId').value;
  const name = document.getElementById('editProductName').value.trim();
  const catSel = document.getElementById('editProductCategory');
  const category = catSel ? catSel.value : '主食';
  const price = document.getElementById('editProductPrice').value;
  const enabled = document.getElementById('editProductEnabled').checked ? 1 : 0;
  const image = document.getElementById('editProductImage').value || '';
  const inventory_enabled = document.getElementById('editInventoryEnabled')?.checked ? 1 : 0;
  const allocated_grams     = parseFloat(document.getElementById('editAllocatedGrams')?.value || '0') || 0;
  const _isFormulaCtrl = window._editProductHasFormula || false;
  const current_stock_grams = _isFormulaCtrl
    ? undefined
    : (parseFloat(document.getElementById('editCurrentStockGrams')?.value || '0') || 0);
  const low_stock_alert     = parseInt(document.getElementById('editLowStockAlert')?.value || '5') || 5;
  // 多模式價格（空白時後端自動 fallback 到定價）
  const dine_in_price  = parseFloat(document.getElementById('editDineInPrice')?.value || '') || null;
  const takeaway_price = parseFloat(document.getElementById('editTakeawayPrice')?.value || '') || null;
  const delivery_price = parseFloat(document.getElementById('editDeliveryPrice')?.value || '') || null;

  if (!name || !price) { showToast('名稱與價格為必填', 'error'); return; }

  // 決定送給 server 的圖片值
  let serverImage = image;
  if (_imageCleared) {
    serverImage = '';
  } else if (image.startsWith('data:')) {
    const approxKb = Math.round(image.length * 0.75 / 1024);
    if (approxKb > 300) { serverImage = ''; showToast(`圖片較大(${approxKb}KB)，已暫存於本機`, 'info'); }
  }

  const body = { name, category, price: parseFloat(price), enabled, image: serverImage,
    inventory_enabled, allocated_grams, current_stock_grams, low_stock_alert,
    dine_in_price, takeaway_price, delivery_price };
  const url = id ? '/api/products/' + id : '/api/products';
  const method = id ? 'PUT' : 'POST';

  try {
    const res = await apiFetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const json = await res.json();
    if (json.success) {
      const productId = json.data?.id;

      if (_imageCleared && productId) {
        // 使用者清除圖片：清除 localStorage 快取 + 更新記憶體快取
        removeLocalImage(productId);
        const idx = allProducts.findIndex(p => p.id === productId);
        if (idx !== -1) allProducts[idx].image = '';
        _imageCleared = false;
      } else if (image.startsWith('data:') && productId) {
        // base64 大圖：存 localStorage + 更新記憶體快取
        saveLocalImage(productId, image);
        const idx = allProducts.findIndex(p => p.id === productId);
        if (idx !== -1) allProducts[idx].image = image;
      } else if (image && productId) {
        // URL 圖片：更新記憶體快取
        const idx = allProducts.findIndex(p => p.id === productId);
        if (idx !== -1) allProducts[idx].image = image;
      }

      showToast(id ? '商品已更新' : '商品已新增', 'success');
      closeProductModal();
      loadProductsPage();
      loadProducts();
    } else {
      showToast(json.message || '儲存失敗', 'error');
    }
  } catch {
    showToast('網路錯誤', 'error');
  }
}

async function deleteProduct(id) {
  if (!confirm('確定要刪除此商品？')) return;
  try {
    const res = await apiFetch('/api/products/' + id, { method: 'DELETE' });
    const json = await res.json();
    if (json.success) {
      removeLocalImage(id);  // 清除 localStorage 圖片快取
      showToast('商品已刪除', 'success');
      loadProductsPage();
      loadProducts();
    } else {
      showToast(json.message || '刪除失敗', 'error');
    }
  } catch {
    showToast('網路錯誤', 'error');
  }
}

// ===== LINE 商品設定 Modal (v16) =====

async function openLineSettingsModal(id) {
  // fix18-10-hotfix22A：強制先關閉「冷藏宅配商品設定」Modal，避免殘留 open 狀態造成雙 Modal 同時出現
  closeShippingProductModal();
  // fix18-10-hotfix22A補充：立即開啟 Modal，不等待分類/商品資料載入完成，避免點擊後看起來沒反應
  const modal = document.getElementById('lineSettingsModal');
  const idEl = document.getElementById('lineSettingsProductId');
  const nameEl = document.getElementById('lineSettingsProductName');
  if (idEl) idEl.value = id;
  if (nameEl) nameEl.textContent = '載入中…';
  if (modal) modal.classList.add('open');
  try {
    // 載入分類選項（LINE 唯一來源）
    await loadLineCategoryOptions();

    const res = await apiFetch('/api/products/' + id);
    const json = await res.json();
    if (!json.success) { showToast('載入失敗：' + (json.message || ''), 'error'); return; }
    const p = json.data;

    document.getElementById('lineSettingsProductId').value = id;
    document.getElementById('lineSettingsProductName').textContent = p.name + (p.category ? ` （${p.category}）` : '');
    document.getElementById('lineShowOnLine').checked  = p.show_on_line != null ? !!Number(p.show_on_line) : true;
    document.getElementById('lineSaleStatus').value    = p.sale_status  || 'available';
    document.getElementById('lineProductName').value   = p.line_name    || '';
    document.getElementById('lineProductPrice').value  = p.line_price   || '';
    document.getElementById('lineProductSpec').value   = p.line_spec    || '';
    document.getElementById('lineProductDesc').value   = p.line_description || '';
    document.getElementById('lineImageUrl').value      = p.line_image_url   || '';
    document.getElementById('lineHot').checked         = !!Number(p.line_hot);
    document.getElementById('linePromo').checked       = !!Number(p.line_promo);
    document.getElementById('lineSoldOut').checked     = !!Number(p.line_sold_out);
    document.getElementById('lineAutoRestore').checked = p.auto_restore_next_day != null ? !!Number(p.auto_restore_next_day) : true;
    // fix18-10-hotfix30-B 第二點：LINE 點餐販售模式，零設定時預設皆勾選（與資料庫預設 1/1 一致）
    document.getElementById('lineTakeoutEnabled').checked  = p.line_takeout_enabled  != null ? !!Number(p.line_takeout_enabled)  : true;
    document.getElementById('lineDeliveryEnabled').checked = p.line_delivery_enabled != null ? !!Number(p.line_delivery_enabled) : true;
    const _lineModeWarn = document.getElementById('lineModeWarning');
    if (_lineModeWarn) _lineModeWarn.style.display = 'none';

    // ── LINE 可售份數（v1）────────────────────────────
    const qEnabled = !!Number(p.line_quota_enabled);
    // 使用新的醒目開關 API
    setQuotaEnabled(qEnabled);
    const qDaily   = Number(p.line_quota_daily   || 0);
    const qSold    = Number(p.line_quota_sold     || 0);
    const qLow     = Number(p.line_quota_low_threshold  || 2);
    const qHigh    = Number(p.line_quota_high_threshold || 10);
    const setQV = (id, v) => { const el=document.getElementById(id); if(el) el.value=v; };
    setQV('lineQuotaDaily',          qDaily);
    setQV('lineQuotaSold',           qSold);
    setQV('lineQuotaLowThreshold',   qLow);
    setQV('lineQuotaHighThreshold',  qHigh);
    if (qEnabled) updateLineQuotaStatusBar(qDaily, qSold, qLow, qHigh);

    // fix18-10-hotfix30-C1-回退（回退指令第二節）：商品只保留一組共同販售時段，
    // 使用與商品總表相同的共用 helper _lpmEffectiveSaleWindow()，不在 Modal 另寫
    // 一套不同的解析邏輯。解析規則：優先用 line_sell_start/line_sell_end；若共同
    // 欄位皆空，僅在舊版外帶/外送欄位兩者完全相同時才 fallback，兩者不同一律視為
    // 未設定，不可自行挑選其中一組。
    const effectiveWindow = _lpmEffectiveSaleWindow(p);
    setQV('lineSellStart', effectiveWindow.start || '');
    setQV('lineSellEnd',   effectiveWindow.end   || '');

    // ── LINE 顯示分類（客人端）設定 ──
    // 邏輯：優先用 line_category_id；若未設定，預設帶入 category_id（第一次設定時自動帶）
    const lineCatId = Number(p.line_category_id) || 0;
    const fallbackCatId = Number(p.category_id) || 0;  // POS 內部分類 id（備援）
    const catSel = document.getElementById('lineCategory');

    // 更新說明文字：顯示目前 POS 內部分類
    const posLabelHint = document.querySelector('#lineCategory + input + span');
    if (posLabelHint) {
      const posCatName = p.category || '（未設定）';
      posLabelHint.textContent = `💡 LINE 客人看到的分類。若留空則自動沿用 POS 內部分類「${posCatName}」。POS / Android 不受此影響。`;
    }

    if (lineCatId > 0) {
      // 已明確設定 LINE 顯示分類
      catSel.value = String(lineCatId);
      document.getElementById('lineCategoryId').value = lineCatId;
    } else if (fallbackCatId > 0) {
      // 尚未設定 LINE 分類 → 預設帶入 POS 內部分類（方便老闆第一次設定）
      catSel.value = String(fallbackCatId);
      document.getElementById('lineCategoryId').value = fallbackCatId;
    } else if (p.category) {
      // 用名稱比對
      const opts = Array.from(catSel.options);
      const match = opts.find(o => o.textContent.includes(p.category));
      if (match) { catSel.value = match.value; document.getElementById('lineCategoryId').value = match.value; }
      else { catSel.value = ''; document.getElementById('lineCategoryId').value = 0; }
    } else {
      catSel.value = '';
      document.getElementById('lineCategoryId').value = 0;
    }
    catSel.onchange = function() { document.getElementById('lineCategoryId').value = this.value || 0; };

    // 圖片預覽
    const imgUrl = p.line_image_url || '';
    const previewWrap = document.getElementById('lineImgPreviewWrap');
    if (imgUrl) {
      document.getElementById('lineImgPreview').src = imgUrl;
      previewWrap.style.display = 'block';
    } else {
      previewWrap.style.display = 'none';
    }
    document.getElementById('lineImageUrl').oninput = function() {
      const url = this.value.trim();
      if (url) { document.getElementById('lineImgPreview').src = url; previewWrap.style.display = 'block'; }
      else { previewWrap.style.display = 'none'; }
    };

    // fix18-10-hotfix20：冷藏宅配商品設定已移至獨立 Modal（openShippingProductModal），
    // 此 Modal 只保留 LINE 外帶/外送商品資料，不再填入宅配欄位。

    document.getElementById('lineSettingsModal').classList.add('open');
  } catch(e) { showToast('載入商品資料失敗：' + e.message, 'error'); }
}

// 載入 LINE 顯示分類下拉選項（資料來源：分類管理，與 POS 內部分類共用同一張表）
async function loadLineCategoryOptions() {
  try {
    const res  = await apiFetch('/api/categories/line-options');
    const json = await res.json();
    const sel  = document.getElementById('lineCategory');
    if (!sel) return;
    const curVal = sel.value;
    sel.innerHTML = '<option value="">（使用 POS 內部分類）</option>';
    (json.data || []).forEach(c => {
      const opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = `${c.icon||'📌'} ${c.name}`;
      sel.appendChild(opt);
    });
    if (curVal) sel.value = curVal;
  } catch {}
}

function closeLineSettingsModal() {
  document.getElementById('lineSettingsModal').classList.remove('open');
  // fix18-10-hotfix22A：防止殘留 — 關閉 LINE 上架設定時，一併確保冷藏宅配商品設定沒有殘留開啟
  const shipModal = document.getElementById('shippingProductModal');
  if (shipModal) shipModal.classList.remove('open');
}

// 回退指令第四節：Modal「取消設定（重置）」——只清空畫面欄位，不直接呼叫 API。
// 使用者仍需按下「💾 儲存 LINE 設定」才會正式寫入 line_sell_start/line_sell_end = ''
// （後端正規化為 null，見 routes/products.js normalizeOptionalTime()）。
function resetLineSellWindow() {
  const s = document.getElementById('lineSellStart');
  const e = document.getElementById('lineSellEnd');
  if (s) s.value = '';
  if (e) e.value = '';
  showToast('已清空販售時段，請記得按「💾 儲存 LINE 設定」才會生效', 'success');
}

async function saveLineSettings() {
  const id          = document.getElementById('lineSettingsProductId').value;
  const show_on_line       = document.getElementById('lineShowOnLine').checked ? 1 : 0;
  const sale_status        = document.getElementById('lineSaleStatus').value;
  const line_name          = document.getElementById('lineProductName').value.trim();
  const line_price_raw     = document.getElementById('lineProductPrice').value;
  const line_price         = line_price_raw ? parseFloat(line_price_raw) : 0;
  const line_spec          = document.getElementById('lineProductSpec').value.trim();
  const line_description   = document.getElementById('lineProductDesc').value.trim();
  const line_image_url     = document.getElementById('lineImageUrl').value.trim();
  const line_category_id   = Number(document.getElementById('lineCategoryId').value) || 0;
  const line_hot           = document.getElementById('lineHot').checked ? 1 : 0;
  const line_promo         = document.getElementById('linePromo').checked ? 1 : 0;
  const line_sold_out      = document.getElementById('lineSoldOut').checked ? 1 : 0;
  const auto_restore_next_day = document.getElementById('lineAutoRestore').checked ? 1 : 0;
  // fix18-10-hotfix30-B 第二點：LINE 點餐販售模式（外帶/外送），前端先擋一次，
  // 後端 PATCH /:id/line-settings 仍會再驗證一次（不得只信任前端）。
  const line_takeout_enabled  = document.getElementById('lineTakeoutEnabled').checked  ? 1 : 0;
  const line_delivery_enabled = document.getElementById('lineDeliveryEnabled').checked ? 1 : 0;
  const _lineModeWarnEl = document.getElementById('lineModeWarning');
  if (!line_takeout_enabled && !line_delivery_enabled) {
    if (_lineModeWarnEl) _lineModeWarnEl.style.display = 'block';
    showToast('LINE 點餐商品至少必須啟用外帶或外送其中一種販售方式。', 'error');
    return;
  }
  if (_lineModeWarnEl) _lineModeWarnEl.style.display = 'none';
  // LINE 可售份數欄位不在這裡宣告，直接在 body 裡讀取

  try {
    const res = await apiFetch(`/api/products/${id}/line-settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        show_on_line, sale_status, line_name, line_price, line_spec,
        line_description, line_image_url, line_category_id,
        line_hot, line_promo, line_sold_out, auto_restore_next_day,
        line_takeout_enabled, line_delivery_enabled,
        // LINE 可售份數（v1）
        line_quota_enabled:        document.getElementById('lineQuotaEnabled')?.value === '1' ? 1 : 0,
        line_quota_daily:          Number(document.getElementById('lineQuotaDaily')?.value   || 0),
        line_quota_low_threshold:  Number(document.getElementById('lineQuotaLowThreshold')?.value  || 2),
        line_quota_high_threshold: Number(document.getElementById('lineQuotaHighThreshold')?.value || 10),
        // fix18-10-hotfix30-C1-回退（回退指令第三節）：商品只保留一組共同販售時段，
        // Modal 儲存時只寫入 line_sell_start/line_sell_end，不再從 Modal 寫入
        // line_takeout_sell_*／line_delivery_sell_*（舊版雙時段欄位保留在資料庫中
        // 供相容讀取，見 _lpmEffectiveSaleWindow()，本次儲存動作不會主動同步覆蓋
        // 這四個欄位）。空字串交由後端正規化為「不限販售時間」。
        line_sell_start: document.getElementById('lineSellStart')?.value || '',
        line_sell_end:   document.getElementById('lineSellEnd')?.value   || '',
      })
    });
    const json = await res.json();
    if (!json.success) { showToast(json.message || '儲存失敗', 'error'); return; }

    // fix18-10-hotfix20：冷藏宅配商品設定已移至獨立 Modal/API（openShippingProductModal /
    // saveShippingProductSettings），此處不再一併儲存，兩通路完全分開管理、互不覆蓋。

    showToast('LINE 設定已儲存', 'success');
    closeLineSettingsModal();
    loadProductsPage();
    // R54.4／MBV2-HF1-C1：從 LINE 商品管理頁開啟設定時，儲存後立即刷新目前分頁
    // （販售狀態／上架／份數），不需手動重新整理。
    if (_isLineProductsPageActive()) loadLineProductsPage();
  } catch(e) { showToast('網路錯誤', 'error'); }
}

// ===== 📦 冷藏宅配商品設定 Modal（fix18-10-hotfix20：從 LINE 上架設定 Modal 移出，獨立管理）=====
// 供「LINE 商品管理 → 冷藏宅配商品」分頁使用，也可從 POS 商品管理列表快速開啟。
//
// SHIPPING_IMAGE_UPLOAD：宅配圖片來源
//   - 資料語意不變：shipping_image_url 空值＝「沿用商品管理圖片」（顧客頁動態讀 p.image，不複製主圖）；非空＝宅配專用圖片。
//     宅配 API 仍是 p.shipping_image_url || p.image（不回退 LINE 外帶／外送的 line_image_url）。
//   - 只在「儲存宅配設定」時寫入；取消／關閉不變更商品設定。上傳沿用通用 POST /api/uploads/image（登入、格式、大小限制不變），
//     上傳成功只放進本次編輯的草稿；恢復沿用只清空 shipping_image_url，不刪任何圖片檔（主圖或其他地方可能仍在使用）。
//   - 每次開啟／關閉都換一個編輯序號（_shipEdit.seq）：商品讀取、上傳、儲存的晚到回應必須仍屬於同一次編輯、同一店別、同一商品，
//     否則丟棄，不會寫進另一個商品或同商品重開後的新畫面。
let _shipEdit = { seq: 0, productId: null, storeId: '', source: 'inherit', mainImage: '', savedCustom: '', uploading: false, uploadTok: 0, saving: false, loaded: false };
function _shipCurrentStoreId() {
  try {
    const info = JSON.parse(localStorage.getItem('pos_store_info') || '{}');
    return String((window.currentStore && window.currentStore.store_id) || info.store_id || '');
  } catch (e) { return String((window.currentStore && window.currentStore.store_id) || ''); }
}
function _shipEditValid(seq, productId) {
  return seq === _shipEdit.seq && String(productId) === String(_shipEdit.productId) && _shipEdit.storeId === _shipCurrentStoreId()
    && !!document.getElementById('shippingProductModal')?.classList.contains('open');
}
function _shipImgHint(text, kind) {
  const el = document.getElementById('shipImgHint'); if (!el) return;
  el.textContent = text || ''; el.style.display = text ? 'block' : 'none';
  el.style.color = kind === 'error' ? '#f87171' : (kind === 'ok' ? '#4ade80' : 'var(--text-secondary,#64748b)'); // 後台為深色主題
  el.dataset.kind = kind || '';
}
// 草稿網址是否可作為圖片來源（http(s)://、站內 /…、data:image/）；空白＝沒有來源
function _shipImgUrlUsable(u) { return /^(https?:\/\/\S+|\/[^\s/]\S*|data:image\/[a-z+.-]+;base64,)/i.test(String(u || '').trim()); }
function _shipImgDraftUrl() { return (document.getElementById('shipImageUrl')?.value || '').trim(); }
function shipImgRender() {
  const src = _shipEdit.source;
  const inh = document.getElementById('shipImgSrcInherit'), cus = document.getElementById('shipImgSrcCustom');
  if (inh) inh.checked = src === 'inherit';
  if (cus) cus.checked = src === 'custom';
  const panel = document.getElementById('shipImgCustomPanel'); if (panel) panel.style.display = src === 'custom' ? 'block' : 'none';
  const restore = document.getElementById('shipImgRestoreBtn'); if (restore) restore.style.display = src === 'custom' ? 'inline-block' : 'none';
  const pick = document.getElementById('shipImgPickBtn');
  const draft = _shipImgDraftUrl();
  if (pick) { pick.disabled = _shipEdit.uploading; pick.textContent = _shipEdit.uploading ? '⏳ 上傳中…' : (draft ? '📤 替換圖片' : '📤 選擇圖片上傳'); }
  const rm = document.getElementById('shipImgRemoveBtn'); if (rm) rm.disabled = _shipEdit.uploading || !draft;
  const saveBtn = document.getElementById('shipSaveBtn'); if (saveBtn) saveBtn.disabled = _shipEdit.uploading || _shipEdit.saving || !_shipEdit.loaded;
  const label = document.getElementById('shipImgSourceLabel'), note = document.getElementById('shipImgSourceNote');
  let previewSrc = '', lbl = '', nt = '';
  if (src === 'inherit') {
    previewSrc = _shipEdit.mainImage;
    lbl = '目前預覽：商品管理圖片';
    nt = previewSrc ? '宅配頁跟隨「商品管理」的主圖；之後主圖更換，宅配頁會一起更新。' : '商品管理尚未設定圖片，宅配頁會顯示預設圖示（📦）。';
  } else {
    previewSrc = draft; // 既有舊值即使格式特殊也照原樣預覽（無法載入時顯示提示），不清除
    lbl = '目前預覽：宅配專用圖片';
    nt = previewSrc ? '只用於冷藏宅配頁；不影響 POS、LINE 外帶／外送與商品管理圖片。' : '尚未設定宅配專用圖片：請上傳或貼上網址，或改回「沿用商品管理圖片」。';
  }
  if (label) { label.textContent = lbl; label.dataset.source = src; }
  if (note) note.textContent = nt;
  const img = document.getElementById('shipImgPreview'), ph = document.getElementById('shipImgNoImage');
  if (img) {
    img.onerror = null;
    if (previewSrc) {
      if (img.getAttribute('src') !== previewSrc) img.setAttribute('src', previewSrc);
      img.style.display = 'block'; if (ph) ph.style.display = 'none';
      img.onerror = () => { img.style.display = 'none'; if (ph) { ph.style.display = 'block'; ph.innerHTML = '⚠️<br>無法載入'; } };
    } else {
      img.removeAttribute('src'); img.style.display = 'none';
      if (ph) { ph.style.display = 'block'; ph.innerHTML = '📦<br>無圖片'; }
    }
  }
}
function shipImgSetSource(src) {
  if (_shipEdit.uploading && src === 'inherit') { shipImgRender(); _shipImgHint('圖片上傳中，請稍候再切換。', 'error'); return; }
  _shipEdit.source = src === 'custom' ? 'custom' : 'inherit';
  if (_shipEdit.source === 'custom' && !_shipImgDraftUrl()) _shipImgHint('請上傳圖片或貼上圖片網址。', 'info');
  else _shipImgHint('', '');
  shipImgRender();
}
function shipImgOnUrlInput() { if (_shipEdit.source === 'custom') { _shipImgHint('', ''); shipImgRender(); } }
function shipImgPick() {
  if (_shipEdit.uploading || !_shipEdit.loaded) return;
  const inp = document.getElementById('shipImgFile'); if (!inp) return;
  inp.value = ''; // 同一檔案可重複選
  inp.click();
}
function shipImgRemoveCustom() {
  if (_shipEdit.uploading) return;
  const u = document.getElementById('shipImageUrl'); if (u) u.value = '';
  _shipImgHint('已移除專用圖片（尚未儲存）。請重新上傳、貼上網址，或改回沿用商品管理圖片。', 'info');
  shipImgRender();
}
function shipImgRestoreInherit() {
  if (_shipEdit.uploading) { _shipImgHint('圖片上傳中，請稍候。', 'error'); return; }
  const u = document.getElementById('shipImageUrl'); if (u) u.value = '';
  _shipEdit.source = 'inherit';
  _shipImgHint('已改回沿用商品管理圖片（按「儲存宅配設定」後生效；不會刪除任何圖片檔）。', 'info');
  shipImgRender();
}
const _SHIP_IMG_TYPES = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif'];
const _SHIP_IMG_MAX = 4 * 1024 * 1024; // 與 routes/uploads.js MAX_BYTES 相同
function shipImgUploadFile(inputEl) {
  const file = inputEl && inputEl.files && inputEl.files[0];
  if (inputEl) inputEl.value = ''; // 讀到檔案後即重置，同一檔案可再次選擇
  if (!file || _shipEdit.uploading || !_shipEdit.loaded) return;
  if (!_SHIP_IMG_TYPES.includes(String(file.type).toLowerCase())) { _shipImgHint('不支援的圖片格式，請使用 PNG、JPG、WebP 或 GIF。原設定未變更。', 'error'); return; }
  if (file.size > _SHIP_IMG_MAX) { _shipImgHint(`圖片檔案過大（${(file.size / 1048576).toFixed(1)}MB，上限 4MB）。原設定未變更。`, 'error'); return; }
  const seq = _shipEdit.seq, pid = _shipEdit.productId, tok = ++_shipEdit.uploadTok;
  const still = () => tok === _shipEdit.uploadTok && _shipEditValid(seq, pid);
  _shipEdit.uploading = true; _shipImgHint('上傳中…', 'info'); shipImgRender();
  const done = (msg, kind, url) => {
    if (!still()) return; // 已關閉／換商品／換店別／被新的上傳取代 → 丟棄
    _shipEdit.uploading = false;
    if (url) { const u = document.getElementById('shipImageUrl'); if (u) u.value = url; _shipEdit.source = 'custom'; }
    _shipImgHint(msg, kind); shipImgRender();
  };
  const reader = new FileReader();
  reader.onerror = () => done('讀取檔案失敗，原設定未變更。', 'error');
  reader.onload = async () => {
    if (!still()) return;
    try {
      const res = await apiFetch('/api/uploads/image', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image_base64: reader.result }) });
      let json = null; try { json = await res.json(); } catch (e) { json = null; }
      if (!res.ok || !json || !json.success || !json.url) {
        const msg = (json && json.message) || (res.status === 413 ? '圖片檔案過大（上限 4MB）' : `上傳失敗（HTTP ${res.status}）`);
        return done('上傳失敗：' + msg + '。原設定未變更。', 'error');
      }
      done('✅ 上傳成功，已設為宅配專用圖片（按「儲存宅配設定」後生效）。', 'ok', json.url);
    } catch (e) { done('上傳失敗：網路錯誤，原設定未變更。', 'error'); }
  };
  reader.readAsDataURL(file);
}

async function openShippingProductModal(id) {
  // fix18-10-hotfix22A：強制先關閉「LINE 上架設定」Modal，避免殘留 open 狀態造成雙 Modal 同時出現
  closeLineSettingsModal();
  // fix18-10-hotfix22A補充：立即開啟 Modal（不等待 API 回應），避免 fetch 較慢或失敗時
  // 讓使用者誤以為「點了沒反應」。欄位先顯示載入中，資料到位後再填入。
  _shipResetFields();
  const seq = ++_shipEdit.seq;
  _shipEdit = { ..._shipEdit, seq, productId: id, storeId: _shipCurrentStoreId(), source: 'inherit', mainImage: '', savedCustom: '', uploading: false, saving: false, loaded: false };
  const modal = document.getElementById('shippingProductModal');
  const idEl = document.getElementById('shipSettingsProductId');
  const nameEl = document.getElementById('shipSettingsProductName');
  if (idEl) idEl.value = id;
  if (nameEl) nameEl.textContent = '載入中…';
  if (modal) modal.classList.add('open');
  shipImgRender();
  try {
    const res = await apiFetch('/api/products/' + id);
    const json = await res.json();
    if (!_shipEditValid(seq, id)) return; // SHIPPING_IMAGE_UPLOAD：晚到的讀取結果不屬於目前這次編輯 → 丟棄
    if (!json.success) { showToast('載入失敗：' + (json.message || ''), 'error'); if (nameEl) nameEl.textContent = '⚠️ 載入失敗，請關閉後重試'; return; }
    const p = json.data;

    if (idEl) idEl.value = id;
    if (nameEl) nameEl.textContent = p.name + (p.category ? ` （${p.category}）` : '');

    const setV = (elId, v) => { const el = document.getElementById(elId); if (el) el.value = v; };
    const shipEnabledEl = document.getElementById('shipEnabled');
    if (shipEnabledEl) shipEnabledEl.checked = !!Number(p.shipping_enabled);
    setV('shipName', p.shipping_name || '');
    setV('shipPrice', p.shipping_price || '');
    setV('shipSpec', p.shipping_spec || '');
    setV('shipSortOrder', Number(p.shipping_sort_order || 0));
    setV('shipDescription', p.shipping_description || '');
    // SHIPPING_IMAGE_UPLOAD：既有 shipping_image_url 非空 → 辨識為宅配專用圖（原值保留）；空 → 沿用商品管理圖片
    const savedCustom = String(p.shipping_image_url || '').trim();
    setV('shipImageUrl', savedCustom);
    _shipEdit.mainImage = String(p.image || '').trim();
    _shipEdit.savedCustom = savedCustom;
    _shipEdit.source = savedCustom ? 'custom' : 'inherit';
    const shipUpsellEl = document.getElementById('shipUpsell');
    if (shipUpsellEl) shipUpsellEl.checked = !!Number(p.shipping_upsell);
    const shipShareEl = document.getElementById('shipShareLineStock');
    if (shipShareEl) shipShareEl.checked = p.shipping_share_line_stock != null ? !!Number(p.shipping_share_line_stock) : true;
    _shipEdit.loaded = true;
    _shipImgHint('', '');
    shipImgRender();
  } catch(e) {
    if (!_shipEditValid(seq, id)) return;
    showToast('載入商品資料失敗：' + e.message, 'error');
    if (nameEl) nameEl.textContent = '⚠️ 載入失敗，請關閉後重試';
  }
}

function _shipResetFields() {
  const idEl = document.getElementById('shipSettingsProductId');
  if (idEl) idEl.value = '';
  const nameEl = document.getElementById('shipSettingsProductName');
  if (nameEl) nameEl.textContent = '';
  ['shipName', 'shipPrice', 'shipSpec', 'shipSortOrder', 'shipDescription', 'shipImageUrl'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  ['shipEnabled', 'shipUpsell'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.checked = false;
  });
  const shareEl = document.getElementById('shipShareLineStock');
  if (shareEl) shareEl.checked = true; // 預設值：共用 LINE 份數
  const fileEl = document.getElementById('shipImgFile'); if (fileEl) fileEl.value = '';
  _shipImgHint('', '');
}

function closeShippingProductModal() {
  const modal = document.getElementById('shippingProductModal');
  if (!modal) return;
  modal.classList.remove('open');
  // SHIPPING_IMAGE_UPLOAD：關閉即結束這次編輯（序號遞增），進行中的讀取／上傳回應一律丟棄；不呼叫任何寫入 API
  _shipEdit = { ..._shipEdit, seq: _shipEdit.seq + 1, productId: null, source: 'inherit', mainImage: '', savedCustom: '', uploading: false, saving: false, loaded: false };
  // fix18-10-hotfix22A：完整清空狀態，避免下次開啟時殘留上一個商品的資料
  _shipResetFields();
  shipImgRender();
}

// SHIPPING_IMAGE_UPLOAD R2（獨立審核：儲存歸屬）：本次編輯已因店別切換而失效 → 停用儲存並提示，不送出、不關閉、不刷新列表
function _shipEditInvalidateForStore() {
  _shipEdit.loaded = false; _shipEdit.saving = false; _shipEdit.uploading = false;
  _shipImgHint('登入店別已切換，這個編輯視窗已失效（未儲存）。請關閉後在目前店別重新開啟。', 'error');
  shipImgRender();
}
async function saveShippingProductSettings() {
  const id = document.getElementById('shipSettingsProductId').value;
  if (!id || !_shipEdit.loaded || _shipEdit.saving) return;
  // SHIPPING_IMAGE_UPLOAD R2：儲存開始即擷取同一組「編輯序號＋商品＋店別」歸屬，送出前先核對
  //   （與商品讀取、上傳相同的 _shipEditValid 規則）；店別已切換 → 不使用新店別的上下文送出舊編輯。
  const seq = _shipEdit.seq, pid = _shipEdit.productId;
  if (String(id) !== String(pid) || !_shipEditValid(seq, pid)) {
    if (seq === _shipEdit.seq && String(id) === String(pid) && _shipEdit.storeId !== _shipCurrentStoreId()) _shipEditInvalidateForStore();
    return;
  }
  if (_shipEdit.uploading) { _shipImgHint('圖片上傳中，請等上傳完成再儲存。', 'error'); return; }
  // SHIPPING_IMAGE_UPLOAD：沿用＝空值；專用＝草稿網址（必須有有效來源，否則不送出、不清除原設定）
  let shippingImageUrl = '';
  if (_shipEdit.source === 'custom') {
    const draft = _shipImgDraftUrl();
    if (!draft) { _shipImgHint('已選「使用宅配專用圖片」但尚未設定圖片：請上傳或貼上網址，或改回「沿用商品管理圖片」。尚未儲存。', 'error'); showToast('請先設定宅配專用圖片', 'error'); return; }
    if (draft !== _shipEdit.savedCustom && !_shipImgUrlUsable(draft)) { _shipImgHint('圖片網址格式不正確（需為 https://… 或 /uploads/…）。尚未儲存。', 'error'); showToast('圖片網址格式不正確', 'error'); return; }
    shippingImageUrl = draft;
  }
  // 回應抵達後：只有仍屬於同一次編輯、同商品、同店別、視窗仍開著，才可變更忙碌狀態、關閉視窗、顯示提示、刷新列表。
  //   過期回應（已關閉／換商品／換店別）一律不產生任何介面副作用；已送出的儲存可能已在伺服器完成，丟棄回應不代表撤回。
  const stillMine = () => _shipEditValid(seq, pid);
  const onStale = () => { if (seq === _shipEdit.seq && String(_shipEdit.productId) === String(pid) && _shipEdit.storeId !== _shipCurrentStoreId()) _shipEditInvalidateForStore(); };
  _shipEdit.saving = true; shipImgRender();
  try {
    const res = await apiFetch(`/api/products/${id}/shipping-settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shipping_enabled:          document.getElementById('shipEnabled')?.checked ? 1 : 0,
        shipping_name:             document.getElementById('shipName')?.value.trim() || '',
        shipping_price:            parseFloat(document.getElementById('shipPrice')?.value || 0) || 0,
        shipping_spec:             document.getElementById('shipSpec')?.value.trim() || '',
        shipping_sort_order:       Number(document.getElementById('shipSortOrder')?.value || 0),
        shipping_description:      document.getElementById('shipDescription')?.value.trim() || '',
        shipping_image_url:        shippingImageUrl,
        shipping_upsell:           document.getElementById('shipUpsell')?.checked ? 1 : 0,
        shipping_share_line_stock: document.getElementById('shipShareLineStock')?.checked ? 1 : 0,
      })
    });
    if (!stillMine()) return onStale();
    let json = null; try { json = await res.json(); } catch (e) { json = null; }
    if (!stillMine()) return onStale();
    _shipEdit.saving = false; shipImgRender();
    if (!json || !json.success) { showToast((json && json.message) || '儲存失敗', 'error'); return; }
    showToast('冷藏宅配設定已儲存', 'success');
    closeShippingProductModal();
    // 若目前正在 LINE 商品管理頁的冷藏宅配分頁，重新整理該表格；否則不影響其他頁面
    if ((typeof _lpmTab !== 'undefined' && _lpmTab === 'shipping') || _isLineProductsPageActive()) {
      loadLineProductsPage();
    }
    if (typeof loadProductsPage === 'function') loadProductsPage();
  } catch(e) {
    if (!stillMine()) return onStale();
    _shipEdit.saving = false; shipImgRender();
    showToast('網路錯誤', 'error');
  }
}



// ===== 重新列印 =====
// fix18-02：LINE Pay 現場確認收款
async function confirmLinePayPayment(orderId, orderNo) {
  if (!confirm(`確認已收到「${orderNo}」的 LINE Pay 款項？\n\n確認後 payment_status 將更新為 paid。`)) return;
  try {
    const res  = await apiFetch(`/api/online-orders/${encodeURIComponent(orderId)}/confirm-payment`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    const json = await res.json();
    if (json.success) {
      showToast('💚 已確認收款：' + orderNo);
      if (typeof refreshCurrentOrderView === 'function') refreshCurrentOrderView(); // fix18-07：維持目前分頁
    } else {
      showToast('❌ 確認收款失敗：' + (json.error || json.message || ''), 'error');
    }
  } catch(e) {
    showToast('❌ 確認收款失敗：' + e.message, 'error');
  }
}

async function reprintOrder(orderId) {
  try {
    const res = await apiFetch('/api/orders/' + orderId);
    const json = await res.json();
    if (json.success) {
      openPrintWindow(json.data, 'receipt');
      // 非同步通知後端（預留熱感列表機接口）
      apiFetch('/api/orders/' + orderId + '/reprint', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({type:'receipt'}) }).catch(()=>{});
    }
  } catch { showToast('列印失敗', 'error'); }
}

// ===== 作廢訂單 =====
function openVoidModal(orderId, orderNum, amount) {
  document.getElementById('voidOrderId').value = orderId;
  document.getElementById('voidOrderNum').textContent = orderNum;
  document.getElementById('voidOrderAmount').textContent = 'NT$' + amount;
  document.getElementById('voidReason').value = '';
  document.getElementById('voidOrderModal').classList.add('open');
}
function closeVoidModal() {
  document.getElementById('voidOrderModal').classList.remove('open');
}
async function confirmVoid() {
  const id = document.getElementById('voidOrderId').value;
  const reason = document.getElementById('voidReason').value;
  if (!reason) { showToast('請選擇作廢原因', 'error'); return; }
  try {
    const res = await apiFetch('/api/orders/' + id + '/void', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason })
    });
    const json = await res.json();
    if (json.success) {
      showToast('訂單已作廢，庫存已回補', 'success');
      closeVoidModal();
      refreshCurrentOrderView(); // fix18-07：維持目前分頁
      // 作廢後後端回補庫存，立即重載點餐頁商品
      _invProducts = [];
      loadProducts();
    } else {
      showToast(json.message || '作廢失敗', 'error');
    }
  } catch { showToast('網路錯誤', 'error'); }
}

// ===== 訂單編輯 =====
// ===== fix18-08：平台來源標準化 =====
function normalizePlatform(v) {
  if (!v || v === 'unknown' || v === 'undefined' || v === '未知' || v === '—' || v === '-') return 'unknown';
  const s = String(v).toLowerCase().replace(/\s/g,'');
  if (['pos','pos現場'].includes(s)) return 'pos';
  if (['ubereats','ubereats','uber eats','uber'].some(k => s.includes(k.replace(/\s/g,'')))) return 'ubereats';
  if (['foodpanda','panda'].includes(s)) return 'foodpanda';
  if (['line','line點餐','line_order'].includes(s)) return 'line';
  if (['phone','電話訂購'].includes(s)) return 'phone';
  if (['other','其他'].includes(s)) return 'other';
  return 'unknown';
}

const PLATFORM_LABEL_MAP = {
  unknown:'未知', pos:'POS現場', ubereats:'Uber Eats',
  foodpanda:'foodpanda', line:'LINE點餐', phone:'電話訂購', other:'其他'
};

function platformLabel(code) {
  return PLATFORM_LABEL_MAP[normalizePlatform(code)] || '未知';
}

async function openEditOrder(orderId) {
  try {
    const res = await apiFetch('/api/orders/' + orderId);
    const json = await res.json();
    if (!json.success) { showToast('載入訂單失敗', 'error'); return; }
    const o = json.data;
    editOrderId = o.id;
    editOrderItems = o.items.map(i => ({ ...i }));

    document.getElementById('editOrderId').value = o.id;
    document.getElementById('editOrderNum').textContent = o.order_number;
    document.getElementById('editOrderPayment').value = o.payment_method;
    document.getElementById('editCustomerName').value = o.customer_name || '';
    document.getElementById('editCustomerPhone').value = o.customer_phone || '';
    document.getElementById('editOrderNote').value = o.note || '';
    document.getElementById('editOrderReason').value = '';
    document.getElementById('editReceivedAmount').value = o.payment_method === 'cash' ? (o.received_amount || '') : '';

    // fix18-08：自動帶入平台來源
    const platformEl = document.getElementById('editOrderPlatform');
    if (platformEl) {
      platformEl.value = normalizePlatform(o.delivery_platform || o.platform || '');
    }

    // fix18-09：訂單日期時間
    const createdAtEl = document.getElementById('editOrderCreatedAt');
    if (createdAtEl && o.created_at) {
      // 轉換為 datetime-local 格式 YYYY-MM-DDTHH:MM
      const dt = o.created_at.replace(' ', 'T').slice(0, 16);
      createdAtEl.value = dt;
    }

    // fix18-09：折扣分類（fix18-09E：動態分類）
    const discCatEl = document.getElementById('editDiscountCategory');
    refreshEditOrderCategoryDropdown(o.discount_category || 'none');

    // fix18-09：折扣備註
    const discNoteEl = document.getElementById('editDiscountNote');
    if (discNoteEl) discNoteEl.value = o.discount_note || '';

    // fix18-09C：折扣活動下拉
    await loadDiscountCampaigns();
    refreshEditOrderCampaignDropdown(o.discount_campaign_id || '');

    // fix18-09D：折扣套用商品（多選）
    const targetTypeEl = document.getElementById('editDiscountTargetType');
    // 向下相容：舊資料 'product' → 'products'
    const ttype = (o.discount_target_type === 'product' || o.discount_target_type === 'products') ? 'products' : 'order';
    if (targetTypeEl) targetTypeEl.value = ttype;
    const prodPanel = document.getElementById('editDiscountProductPanel');
    if (prodPanel) prodPanel.style.display = (ttype === 'products') ? 'block' : 'none';

    // 填入可選商品清單
    const sel = document.getElementById('addItemSelect');
    sel.innerHTML = '<option value="">選擇商品...</option>' +
      allProducts.map(p => `<option value="${p.id}" data-price="${p.price}" data-name="${escHtml(p.name)}">${p.name} — NT$${p.price}</option>`).join('');

    document.getElementById('addItemPanel').style.display = 'none';
    onEditPaymentChange();
    renderEditOrderItems();
    // fix18-09D：填入折扣商品 checkbox（需在 editOrderItems 設定後執行）
    if (ttype === 'products') {
      // 優先使用 discount_product_names 陣列，否則 fallback 到 discount_product_name 字串
      const initNames = Array.isArray(o.discount_product_names) && o.discount_product_names.length
        ? o.discount_product_names
        : (o.discount_product_name ? o.discount_product_name.split('、').map(s=>s.trim()).filter(Boolean) : []);
      refreshEditDiscountProductCheckboxes(initNames);
    }
    document.getElementById('editOrderModal').classList.add('open');
  } catch(e) { showToast('載入失敗：' + e.message, 'error'); }
}

function closeEditOrder() {
  document.getElementById('editOrderModal').classList.remove('open');
  editOrderId = null;
  editOrderItems = [];
}

function renderEditOrderItems() {
  const total = editOrderItems.reduce((s,i) => s + i.price * i.qty, 0);
  // fix18-09D：商品變動時同步刷新 checkbox（保持勾選狀態）
  const ttype09d = document.getElementById('editDiscountTargetType')?.value;
  if (ttype09d === 'products') {
    const checked09d = getCheckedDiscountProducts();
    setTimeout(() => refreshEditDiscountProductCheckboxes(checked09d), 0);
  }
  document.getElementById('editOrderItems').innerHTML = editOrderItems.length
    ? editOrderItems.map((item, idx) => `
        <div class="edit-item-row">
          <span class="edit-item-name">${escHtml(item.name)}</span>
          <span class="edit-item-price">$${item.price}</span>
          <div class="cart-item-qty" style="gap:4px">
            <button class="qty-btn" onclick="editItemQty(${idx},-1)">−</button>
            <span class="qty-num">${item.qty}</span>
            <button class="qty-btn" onclick="editItemQty(${idx},1)">＋</button>
          </div>
          <span class="edit-item-subtotal">$${item.price*item.qty}</span>
          <button class="cart-item-del" onclick="removeEditItem(${idx})">✕</button>
        </div>`).join('')
    : '<div style="padding:16px;text-align:center;color:var(--text-muted)">暫無商品</div>';

  document.getElementById('editOrderNewTotal').textContent = 'NT$' + total;
  calcEditChange();
  updateEditAmountDiff(total);
}

function editItemQty(idx, delta) {
  editOrderItems[idx].qty += delta;
  if (editOrderItems[idx].qty <= 0) editOrderItems.splice(idx, 1);
  else editOrderItems[idx].subtotal = editOrderItems[idx].price * editOrderItems[idx].qty;
  renderEditOrderItems();
}

function removeEditItem(idx) {
  editOrderItems.splice(idx, 1);
  renderEditOrderItems();
}

function openAddItemToOrder() {
  document.getElementById('addItemPanel').style.display = 'block';
  document.getElementById('addItemQty').value = 1;
  document.getElementById('addItemSelect').value = '';
}

function confirmAddItem() {
  const sel = document.getElementById('addItemSelect');
  const opt = sel.options[sel.selectedIndex];
  if (!opt || !opt.value) { showToast('請選擇商品', 'error'); return; }
  const qty = parseInt(document.getElementById('addItemQty').value) || 1;
  const pid = parseInt(opt.value);
  const price = parseFloat(opt.dataset.price);
  const name = opt.dataset.name;
  const existing = editOrderItems.find(i => i.productId === pid || i.name === name);
  if (existing) { existing.qty += qty; existing.subtotal = existing.price * existing.qty; }
  else editOrderItems.push({ productId: pid, name, price, qty, subtotal: price * qty });
  document.getElementById('addItemPanel').style.display = 'none';
  renderEditOrderItems();
}

function onEditPaymentChange() {
  const method = document.getElementById('editOrderPayment').value;
  const panel = document.getElementById('editCashPanel');
  if (panel) panel.style.display = method === 'cash' ? 'block' : 'none';
}

function calcEditChange() {
  const total = editOrderItems.reduce((s,i) => s + i.price * i.qty, 0);
  const method = document.getElementById('editOrderPayment')?.value;
  const recvEl = document.getElementById('editReceivedAmount');
  const chngEl = document.getElementById('editChangeAmount');
  const warnEl = document.getElementById('editCashWarn');
  if (!recvEl) return;
  if (method !== 'cash') {
    if (chngEl) chngEl.textContent = 'NT$0';
    if (warnEl) warnEl.style.display = 'none';
    return;
  }
  const recv = parseFloat(recvEl.value) || 0;
  const change = recv - total;
  if (chngEl) chngEl.textContent = change >= 0 ? 'NT$' + change : 'NT$0';
  if (warnEl) warnEl.style.display = (recv > 0 && change < 0) ? 'block' : 'none';
}

// 儲存當前原始金額用於計算差異
let _editOriginalTotal = 0;
async function updateEditAmountDiff(newTotal) {
  // 取出原始金額
  if (!editOrderId) return;
  if (!_editOriginalTotal) {
    const r = await apiFetch('/api/orders/' + editOrderId);
    const j = await r.json();
    if (j.success) _editOriginalTotal = j.data.total;
  }
  const diff = newTotal - _editOriginalTotal;
  const banner = document.getElementById('editAmountDiff');
  if (!banner) return;
  if (diff > 0) {
    banner.style.display = 'block';
    banner.className = 'amount-diff-banner diff-surcharge';
    banner.textContent = `需補收 NT$${diff}`;
  } else if (diff < 0) {
    banner.style.display = 'block';
    banner.className = 'amount-diff-banner diff-refund';
    banner.textContent = `需退款 NT$${Math.abs(diff)}`;
  } else {
    banner.style.display = 'none';
  }
}

async function saveEditOrder() {
  const reason = document.getElementById('editOrderReason').value;
  if (!reason) { showToast('請選擇修改原因', 'error'); return; }
  if (!editOrderItems.length) { showToast('商品不能為空', 'error'); return; }

  const payment = document.getElementById('editOrderPayment').value;
  const isCash = payment === 'cash';
  const newTotal = editOrderItems.reduce((s,i) => s + i.price * i.qty, 0);
  const received = isCash ? (parseFloat(document.getElementById('editReceivedAmount').value) || 0) : newTotal;

  if (isCash && received < newTotal) { showToast('實收金額不足', 'error'); return; }

  // fix18-09：取得折扣分類，若有折扣金額則必須選分類
  const discCat = document.getElementById('editDiscountCategory')?.value || 'none';
  // 計算折扣（商品小計 vs 新總金額差異，或直接取原始折扣）
  // 這裡以原始訂單 discount_amount 為基礎，讓後端重算
  const discNote = document.getElementById('editDiscountNote')?.value?.trim() || '';

  // fix18-09C：折扣活動
  const campSel = document.getElementById('editDiscountCampaign');
  const campId   = campSel?.value ? Number(campSel.value) : null;
  const campName = campSel?.value ? (campSel.options[campSel.selectedIndex]?.dataset?.name || campSel.options[campSel.selectedIndex]?.text || '') : '';

  // fix18-09D：折扣套用商品（多選 checkbox）
  const targetType = document.getElementById('editDiscountTargetType')?.value || 'order';
  const isMultiProd = (targetType === 'products');
  const checkedNames = isMultiProd ? getCheckedDiscountProducts() : [];
  // 向下相容欄位（prodId 留空；prodName 存多商品逗號串）
  const prodId    = '';
  const prodName  = checkedNames.join('、');
  // fix18-09D 新欄位（JSON 陣列）
  const prodIds   = [];  // 不存 id，只存 name
  const prodNames = checkedNames;
  // target_type 統一用 products / order
  const effectiveTargetType = isMultiProd ? 'products' : 'order';

  // fix18-09：訂單日期時間
  const createdAtEl = document.getElementById('editOrderCreatedAt');
  let createdAt = null;
  if (createdAtEl && createdAtEl.value) {
    // datetime-local 格式轉換為 "YYYY-MM-DD HH:MM:SS"
    createdAt = createdAtEl.value.replace('T', ' ') + ':00';
  }

  const payload = {
    items: editOrderItems.map(i => ({ ...i, subtotal: i.price * i.qty })),
    payment_method: payment,
    customer_name: document.getElementById('editCustomerName').value.trim(),
    customer_phone: document.getElementById('editCustomerPhone').value.trim(),
    note: document.getElementById('editOrderNote').value.trim(),
    received_amount: received,
    reason,
    // fix18-08：平台來源
    platform: document.getElementById('editOrderPlatform')?.value || 'unknown',
    // fix18-09：新增欄位
    discount_category: discCat,
    discount_note: discNote,
    ...(createdAt ? { created_at: createdAt } : {}),
    // fix18-09D：折扣活動與多商品
    discount_campaign_id:   campId,
    discount_campaign_name: campName,
    discount_target_type:   effectiveTargetType,
    discount_product_id:    prodId,
    discount_product_name:  prodName,
    discount_product_ids:   prodIds,
    discount_product_names: prodNames,
  };

  try {
    const res = await apiFetch('/api/orders/' + editOrderId, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const json = await res.json();
    if (json.success) {
      const diff = json.diff;
      if (diff?.type === 'surcharge') showToast(`已儲存，需補收 NT$${diff.amount}`, 'success');
      else if (diff?.type === 'refund') showToast(`已儲存，需退款 NT$${diff.amount}`, 'success');
      else showToast('訂單已修改', 'success');
      // hotfix13-BUG3：LinePay 改現金付款時，後端會自動開錢櫃，這裡提示結果
      if (json.drawerResult) {
        showToast(json.drawerResult.success ? '💰 已自動開啟錢櫃' : ('開錢櫃失敗：' + json.drawerResult.message),
          json.drawerResult.success ? 'success' : 'error');
      }
      _editOriginalTotal = 0;
      closeEditOrder();
      refreshCurrentOrderView(); // fix18-07：維持目前分頁
      // 訂單修改後後端已同步庫存，重載點餐頁
      _invProducts = [];
      loadProducts();
    } else {
      showToast(json.message || '修改失敗', 'error');
    }
  } catch { showToast('網路錯誤', 'error'); }
}

// ===== Toast =====
/**
 * twTime(str) — 將資料庫 created_at 字串轉換為台灣時間顯示
 * 支援：
 *   "2024-01-15 05:17:57"  (localtime 已是台灣時間，直接顯示)
 *   "2024-01-15T05:17:57Z" (UTC，需 +8)
 *   "2024-01-15T05:17:57.000Z" (ISO UTC)
 */
function twTime(str, mode = 'datetime') {
  if (!str) return '';
  try {
    let d;
    // 判斷是否為 ISO UTC（含 Z 或 +00:00）
    if (/Z$|[+-]\d{2}:\d{2}$/.test(str)) {
      d = new Date(str); // 已帶時區，直接 parse
    } else {
      // 資料庫 localtime 格式 "YYYY-MM-DD HH:MM:SS" → 視為台灣時間
      // 加上 +08:00 讓 Date 正確解析
      d = new Date(str.replace(' ', 'T') + '+08:00');
    }
    if (isNaN(d.getTime())) return str; // parse 失敗就原樣回傳
    const opts = mode === 'time'
      ? { timeZone:'Asia/Taipei', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false }
      : mode === 'date'
      ? { timeZone:'Asia/Taipei', year:'numeric', month:'2-digit', day:'2-digit' }
      : { timeZone:'Asia/Taipei', year:'numeric', month:'2-digit', day:'2-digit',
          hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false };
    return d.toLocaleString('zh-TW', opts);
  } catch { return str; }
}

function showToast(msg, type = 'info') {
  const container = document.getElementById('toastContainer');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = msg;
  container.appendChild(toast);
  setTimeout(() => {
    toast.classList.add('hiding');
    setTimeout(() => toast.remove(), 300);
  }, 2800);
}

// ===== 工具函式 =====
function escHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escAttr(str) {
  if (!str) return '';
  return String(str).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// ===== 圖片 localStorage 快取 =====
// 用於暫存 base64 大圖，key = pos_img_{productId}
function saveLocalImage(productId, dataUrl) {
  try {
    localStorage.setItem(`pos_img_${productId}`, dataUrl);
  } catch (e) {
    // localStorage 滿了：清掉最舊的
    try {
      const keys = Object.keys(localStorage).filter(k => k.startsWith('pos_img_'));
      if (keys.length) { localStorage.removeItem(keys[0]); }
      localStorage.setItem(`pos_img_${productId}`, dataUrl);
    } catch {}
  }
}

function getLocalImage(productId) {
  try {
    return localStorage.getItem(`pos_img_${productId}`) || null;
  } catch { return null; }
}

function removeLocalImage(productId) {
  try { localStorage.removeItem(`pos_img_${productId}`); } catch {}
}

// ===== 圖片上傳處理 =====

// 讀取上傳的檔案，壓縮後設為預覽
function handleImageFile(event) {
  const file = event.target?.files?.[0] || event.file;
  if (!file) return;
  if (!file.type.startsWith('image/')) {
    showToast('請選擇圖片檔案', 'error');
    return;
  }

  const reader = new FileReader();
  reader.onload = (e) => {
    const original = e.target.result;
    compressImage(original, 600, 0.82, (compressed) => {
      document.getElementById('editProductImage').value = compressed;
      document.getElementById('editProductImageUrl').value = '';
      setImagePreview(compressed);
    });
    // 重置 input 讓同一檔案可再次選擇（在 onload 後，不在 change 時立即重置）
    const inp = document.getElementById('imgFileInput');
    if (inp) inp.value = '';
  };
  reader.readAsDataURL(file);
}

// 壓縮圖片到指定最大尺寸
function compressImage(dataUrl, maxSize, quality, callback) {
  const img = new Image();
  img.onload = () => {
    let w = img.width, h = img.height;
    if (w > maxSize || h > maxSize) {
      if (w > h) { h = Math.round(h * maxSize / w); w = maxSize; }
      else { w = Math.round(w * maxSize / h); h = maxSize; }
    }
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d').drawImage(img, 0, 0, w, h);
    callback(canvas.toDataURL('image/jpeg', quality));
  };
  img.src = dataUrl;
}

// 處理 URL 輸入
function handleImageUrl(value) {
  const url = value.trim();
  if (!url) {
    const current = document.getElementById('editProductImage').value;
    if (!current.startsWith('data:')) {
      setImagePreview('');
      document.getElementById('editProductImage').value = '';
    }
    return;
  }
  document.getElementById('editProductImage').value = url;
  setImagePreview(url);
}

// 設定 modal 內的圖片預覽
// 修正：base64 不走 onerror（data: URI 不會失敗），URL 才掛 onerror
function setImagePreview(src) {
  const preview     = document.getElementById('imgPreview');
  const placeholder = document.getElementById('imgPlaceholder');
  const actions     = document.getElementById('imgActions');
  if (!preview) return;

  // 先清除舊的 onerror，避免殘留
  preview.onerror = null;

  if (src) {
    placeholder.style.display = 'none';
    actions.style.display = 'flex';
    preview.style.display = 'block';

    if (src.startsWith('data:')) {
      // base64：直接設定，不需要 onerror
      preview.src = src;
    } else {
      // URL：掛 onerror
      preview.onerror = () => {
        preview.style.display = 'none';
        preview.onerror = null;
        placeholder.style.display = 'flex';
        actions.style.display = 'none';
        showToast('圖片網址無法載入，請確認連結', 'error');
      };
      preview.src = src;
    }
  } else {
    preview.src = '';
    preview.style.display = 'none';
    placeholder.style.display = 'flex';
    actions.style.display = 'none';
  }
}

// 清除圖片
// 記錄「使用者主動清除圖片」旗標，確保儲存時送空值到 server
let _imageCleared = false;

function clearProductImage() {
  _imageCleared = true;
  document.getElementById('editProductImage').value = '';
  document.getElementById('editProductImageUrl').value = '';
  // 同步清除 localStorage 快取（若是編輯既有商品）
  const pid = document.getElementById('editProductId').value;
  if (pid) removeLocalImage(Number(pid));
  setImagePreview('');
  showToast('圖片已移除', 'info');
}

// ===== 拖曳上傳 + click 綁定（統一由 JS 管理，避免 HTML onclick 雙觸發）=====
document.addEventListener('DOMContentLoaded', () => {
  const area  = document.getElementById('imgUploadArea');
  const input = document.getElementById('imgFileInput');
  if (!area || !input) return;

  // 單一 click 綁定：只在 area 上，不在 HTML onclick 屬性
  area.addEventListener('click', () => input.click());

  // file input change
  input.addEventListener('change', (e) => handleImageFile(e));

  // 拖曳
  area.addEventListener('dragover', (e) => { e.preventDefault(); area.classList.add('drag-over'); });
  area.addEventListener('dragleave', () => area.classList.remove('drag-over'));
  area.addEventListener('drop', (e) => {
    e.preventDefault();
    area.classList.remove('drag-over');
    const file = e.dataTransfer.files[0];
    if (file && file.type.startsWith('image/')) {
      handleImageFile({ file });
    }
  });
});

// =============================================
// ===== 分類管理 =====
// =============================================

let allCatsAdmin = [];

async function loadCategoriesPage() {
  try {
    const res = await apiFetch('/api/categories');
    const json = await res.json();
    if (json.success) {
      allCatsAdmin = json.data;
      renderCategoriesTable(json.data);
    }
  } catch { showToast('分類載入失敗', 'error'); }
}

function renderCategoriesTable(cats) {
  const tbody = document.getElementById('categoriesBody');
  if (!cats.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="table-empty">尚無分類</td></tr>';
    return;
  }
  tbody.innerHTML = cats.map(c => `
    <tr>
      <td><span class="cat-icon-big">${c.icon||'📌'}</span></td>
      <td style="font-weight:700">${escHtml(c.name)}</td>
      <td style="color:var(--text-muted)">${c.sort_order}</td>
      <td><span class="status-badge ${c.is_active?'status-on':'status-off'}">${c.is_active?'啟用':'停用'}</span></td>
      <td>
        <button class="btn-icon" style="margin-right:4px" onclick="openCatModal(${c.id})">✏️ 編輯</button>
        <button class="btn-icon" style="margin-right:4px" onclick="toggleCatActive(${c.id},${c.is_active})">${c.is_active?'⏸️ 停用':'▶️ 啟用'}</button>
        <button class="btn-icon danger" onclick="deleteCat(${c.id})">🗑️ 刪除</button>
      </td>
    </tr>`).join('');
}

function openCatModal(id) {
  document.getElementById('editCatId').value = id || '';
  document.getElementById('catModalTitle').textContent = id ? '編輯分類' : '新增分類';
  document.getElementById('editCatIcon').value = '';
  document.getElementById('editCatName').value = '';
  document.getElementById('editCatOrder').value = '0';
  document.getElementById('editCatActive').checked = true;
  if (id) {
    const cat = allCatsAdmin.find(c => c.id === id);
    if (cat) {
      document.getElementById('editCatIcon').value = cat.icon || '';
      document.getElementById('editCatName').value = cat.name;
      document.getElementById('editCatOrder').value = cat.sort_order;
      document.getElementById('editCatActive').checked = !!cat.is_active;
    }
  }
  document.getElementById('catModal').classList.add('open');
}

function closeCatModal() {
  document.getElementById('catModal').classList.remove('open');
}

async function saveCat() {
  const id   = document.getElementById('editCatId').value;
  const name = document.getElementById('editCatName').value.trim();
  const icon = document.getElementById('editCatIcon').value.trim() || '📌';
  const sort_order = parseInt(document.getElementById('editCatOrder').value) || 0;
  const is_active  = document.getElementById('editCatActive').checked ? 1 : 0;
  if (!name) { showToast('分類名稱必填', 'error'); return; }
  const url    = id ? '/api/categories/' + id : '/api/categories';
  const method = id ? 'PUT' : 'POST';
  try {
    const res  = await apiFetch(url, { method, headers:{'Content-Type':'application/json'}, body: JSON.stringify({name,icon,sort_order,is_active}) });
    const json = await res.json();
    if (json.success) {
      showToast(id ? '分類已更新' : '分類已新增', 'success');
      closeCatModal();
      loadCategoriesPage();
      loadCategories(); // 更新 POS Tab
    } else { showToast(json.message || '儲存失敗', 'error'); }
  } catch { showToast('網路錯誤', 'error'); }
}

async function toggleCatActive(id, currentActive) {
  try {
    const res  = await apiFetch('/api/categories/' + id, { method:'PUT', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ is_active: currentActive ? 0 : 1 }) });
    const json = await res.json();
    if (json.success) { loadCategoriesPage(); loadCategories(); showToast('已更新分類狀態', 'success'); }
  } catch { showToast('操作失敗', 'error'); }
}

async function deleteCat(id) {
  if (!confirm('確認刪除此分類？')) return;
  try {
    const res  = await apiFetch('/api/categories/' + id, { method:'DELETE' });
    const json = await res.json();
    if (json.success) { showToast('分類已刪除', 'success'); loadCategoriesPage(); loadCategories(); }
    else { showToast(json.message || '刪除失敗', 'error'); }
  } catch { showToast('網路錯誤', 'error'); }
}

// =============================================
// ===== 庫存管理 =====
// =============================================

async function loadInventoryPage() {
  try {
    const [invRes, statsRes] = await Promise.all([
      apiFetch('/api/inventory'),
      apiFetch('/api/stats/today')
    ]);
    const invJson   = await invRes.json();
    const statsJson = await statsRes.json();

    if (invJson.success) renderInventoryTable(invJson.data);
    if (statsJson.success && statsJson.data.low_stock_alerts?.length) {
      renderLowStockAlerts(statsJson.data.low_stock_alerts);
    } else {
      document.getElementById('lowStockAlerts').innerHTML = '';
    }
  } catch { showToast('庫存載入失敗', 'error'); }
}

function switchInvSubtab(tab) {
  ['product','ingredient'].forEach(t => {
    const btn = document.getElementById('invSubtab-' + t);
    const panel = document.getElementById('invPanel-' + t);
    if (btn) btn.classList.toggle('active', t === tab);
    if (panel) panel.style.display = t === tab ? '' : 'none';
  });
  if (tab === 'ingredient') loadIngredientsPage();
  if (tab === 'product') loadInventoryPage();
}

function renderLowStockAlerts(items) {
  if (!items.length) { document.getElementById('lowStockAlerts').innerHTML = ''; return; }
  document.getElementById('lowStockAlerts').innerHTML = `
    <div class="low-stock-banner">
      <h4>⚠️ 低庫存警示（${items.length} 項商品）</h4>
      ${items.map(p => {
        // available_grams 優先（inventoryHelper 已換算）；fallback 到 current_stock_grams
        const grams = p.available_grams != null ? p.available_grams : p.current_stock_grams;
        const units = p.available_units;
        const src   = p.is_formula_controlled ? ' 🔗食材控管' : '';
        return `<div class="low-stock-item">
          <span>${escHtml(p.name)}${src}</span>
          <span class="inv-stock-low">剩 ${units} 份（${Number(grams||0).toFixed(0)}g）</span>
        </div>`;
      }).join('')}
    </div>`;
}

function renderInventoryTable(products) {
  const tbody = document.getElementById('inventoryBody');
  const noNote = document.getElementById('noInventoryNote');
  if (!products.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="table-empty">無庫存管理商品</td></tr>';
    if (noNote) noNote.style.display = 'block';
    return;
  }
  if (noNote) noNote.style.display = 'none';
  tbody.innerHTML = products.map(p => {
    const units = p.available_units;
    const stockCls = units <= 0 ? 'inv-stock-empty' : p.is_low_stock ? 'inv-stock-low' : 'inv-stock-ok';
    const statusText = units <= 0 ? '已售完' : p.is_low_stock ? '低庫存' : '正常';
    const statusCls  = units <= 0 ? 'status-void' : p.is_low_stock ? 'status-modified' : 'status-completed';
    const ingControlled = p.uses_ingredient;
    const sourceCell = ingControlled
      ? `<td style="font-size:11px"><span style="background:rgba(167,139,250,.15);color:#a78bfa;border:1px solid rgba(167,139,250,.3);padding:2px 7px;border-radius:4px;font-weight:600">食材控管</span><br><span style="color:var(--text-muted);font-size:11px">${escHtml(p.ingredient_name||'')}</span></td>`
      : `<td style="font-family:monospace">${p.allocated_grams}g</td>`;
    const actionCell = ingControlled
      ? `<td>
           <button class="btn-icon" style="opacity:.5;cursor:not-allowed" onclick="showToast('此商品由食材庫存控管，請至「食材庫存」進貨或完成解凍','info')">📦 補貨</button>
           <button class="btn-icon" style="opacity:.5;cursor:not-allowed" onclick="showToast('此商品由食材庫存控管，請至「食材庫存」操作','info')">🔧 調整</button>
         </td>`
      : `<td>
           <button class="btn-icon edit-btn" style="margin-right:4px" onclick="openRestockModal(${p.id})">📦 補貨</button>
           <button class="btn-icon" onclick="openAdjustModal(${p.id})">🔧 調整</button>
         </td>`;
    return `
      <tr>
        <td style="font-weight:600">${escHtml(p.name)}</td>
        ${sourceCell}
        <td style="font-family:monospace">${Number(p.current_stock_grams).toFixed(0)}g</td>
        <td class="${stockCls}">${units} 份</td>
        <td style="font-family:monospace;color:var(--text-muted)">${p.low_stock_alert} 份</td>
        <td><span class="order-status ${statusCls}">${statusText}</span></td>
        ${actionCell}
      </tr>`;
  }).join('');
}

// ── 補貨 Modal ────────────────────────────────────────────
let _invProducts = [];
async function _ensureInvProducts() {
  if (!_invProducts.length) {
    const r = await apiFetch('/api/inventory');
    const j = await r.json();
    if (j.success) _invProducts = j.data;
  }
}

async function openRestockModal(productId) {
  await _ensureInvProducts();
  const p = _invProducts.find(x => x.id === productId);
  if (!p) return;
  document.getElementById('restockProductId').value = productId;
  document.getElementById('restockProductName').textContent = p.name;
  document.getElementById('restockCurrentInfo').textContent =
    `目前庫存：${Number(p.current_stock_grams).toFixed(0)}g（可售 ${p.available_units} 份）`;
  document.getElementById('restockGrams').value = '';
  document.getElementById('restockReason').value = '補貨';
  document.getElementById('restockModal').classList.add('open');
}

function closeRestockModal() { document.getElementById('restockModal').classList.remove('open'); }

async function confirmRestock() {
  const pid  = document.getElementById('restockProductId').value;
  const grams  = parseFloat(document.getElementById('restockGrams').value);
  const reason = document.getElementById('restockReason').value || '補貨';
  if (!grams || grams <= 0) { showToast('請輸入有效補貨克數', 'error'); return; }
  try {
    const res  = await apiFetch('/api/inventory/restock', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ product_id:pid, add_grams:grams, reason }) });
    const json = await res.json();
    if (json.success) {
      const units = json.data.available_units;
      showToast(`補貨成功！現在可售 ${units} 份`, 'success');
      closeRestockModal();
      _invProducts = [];
      loadInventoryPage();
      loadProducts();
    } else { showToast(json.message || '補貨失敗', 'error'); }
  } catch { showToast('網路錯誤', 'error'); }
}

// ── 調整 Modal ────────────────────────────────────────────
async function openAdjustModal(productId) {
  await _ensureInvProducts();
  const p = _invProducts.find(x => x.id === productId);
  if (!p) return;
  document.getElementById('adjustProductId').value = productId;
  document.getElementById('adjustProductName').textContent = p.name;
  document.getElementById('adjustCurrentInfo').textContent =
    `目前庫存：${Number(p.current_stock_grams).toFixed(0)}g（可售 ${p.available_units} 份）`;
  document.getElementById('adjustGrams').value = '';
  document.getElementById('adjustModal').classList.add('open');
}

function closeAdjustModal() { document.getElementById('adjustModal').classList.remove('open'); }

async function confirmAdjust() {
  const pid    = document.getElementById('adjustProductId').value;
  const grams  = parseFloat(document.getElementById('adjustGrams').value);
  const reason = document.getElementById('adjustReason').value || '手動調整';
  if (grams === undefined || isNaN(grams)) { showToast('請輸入調整克數', 'error'); return; }
  try {
    const res  = await apiFetch('/api/inventory/adjust', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ product_id:pid, change_grams:grams, reason }) });
    const json = await res.json();
    if (json.success) {
      showToast(`調整成功！現在可售 ${json.data.available_units} 份`, 'success');
      closeAdjustModal();
      _invProducts = [];
      loadInventoryPage();
      loadProducts();
    } else { showToast(json.message || '調整失敗', 'error'); }
  } catch { showToast('網路錯誤', 'error'); }
}

// ── 庫存紀錄 ──────────────────────────────────────────────
async function showInventoryLogs(productId) {
  const url = productId ? `/api/inventory/logs?product_id=${productId}&limit=100` : '/api/inventory/logs?limit=100';
  try {
    const res  = await apiFetch(url);
    const json = await res.json();
    if (!json.success) return;
    const logs = json.data;
    const actionLabel = { sale:'售出', restock:'補貨', manual_adjust:'手動調整', void_return:'作廢回補', order_modify_return:'修改回補' };
    document.getElementById('invLogsBody').innerHTML = logs.length
      ? `<table class="data-table" style="font-size:12px">
          <thead><tr><th>時間</th><th>商品</th><th>動作</th><th>變化(g)</th><th>後庫存(g)</th><th>原因</th></tr></thead>
          <tbody>
          ${logs.map(l => `
            <tr>
              <td style="font-family:monospace;white-space:nowrap">${twTime(l.created_at,'datetime')}</td>
              <td>${escHtml(l.product_name)}</td>
              <td><span class="order-status ${l.action.includes('return')||l.action==='restock'?'status-completed':l.action==='sale'?'status-modified':'status-completed'}">${actionLabel[l.action]||l.action}</span></td>
              <td style="font-family:monospace;color:${l.change_grams>=0?'#4caf50':'#e53935'}">${l.change_grams>=0?'+':''}${l.change_grams}g</td>
              <td style="font-family:monospace">${l.after_grams}g</td>
              <td style="color:var(--text-muted)">${escHtml(l.reason||'')}</td>
            </tr>`).join('')}
          </tbody>
        </table>`
      : '<div style="text-align:center;color:var(--text-muted);padding:40px">尚無庫存紀錄</div>';
    document.getElementById('invLogsModal').classList.add('open');
  } catch { showToast('載入失敗', 'error'); }
}

function closeInvLogs() { document.getElementById('invLogsModal').classList.remove('open'); }

// =============================================
// ===== 點餐模式切換 =====
// =============================================

async function loadPlatforms() {
  try {
    const res  = await apiFetch('/api/platforms?active=1');
    const json = await res.json();
    if (json.success) {
      allPlatforms = json.data;
      renderPlatformChips();
    }
  } catch {}
}

function renderPlatformChips() {
  const sel = document.getElementById('platformSelector');
  if (!sel) return;
  sel.innerHTML = allPlatforms.map(p =>
    `<button type="button" class="platform-chip" data-id="${p.id}" data-name="${escHtml(p.name)}" data-rate="${p.commission_rate}" onclick="selectDeliveryPlatform(this)">${escHtml(p.name)}</button>`
  ).join('');
}

function selectDeliveryPlatform(el) {
  document.querySelectorAll('.platform-chip').forEach(c => c.classList.remove('selected'));
  el.classList.add('selected');
  selectedPlatform = { id: Number(el.dataset.id), name: el.dataset.name, commission_rate: Number(el.dataset.rate) };
  updateDeliveryCalc();
}

function switchOrderMode(mode) {
  currentOrderMode = mode;
  selectedPlatform = null;
  document.querySelectorAll('.mode-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));

  // 切換各模式欄位（不清空已輸入資料）
  ['dine_in','takeout','delivery'].forEach(m => {
    const el = document.getElementById('fields-' + m);
    if (el) el.style.display = m === mode ? 'flex' : 'none';
  });

  // 外送：顯示平台選擇
  const platWrap = document.getElementById('delivery-platform-wrap');
  if (platWrap) platWrap.style.display = mode === 'delivery' ? 'block' : 'none';

  // 更新標題
  const titles = { dine_in:'📝 內用點餐', takeout:'🛍️ 外帶點餐', delivery:'🛵 外送點餐' };
  const titleEl = document.getElementById('cartTitle');
  if (titleEl) titleEl.textContent = titles[mode] || '📝 點餐';

  // 重置平台選擇
  document.querySelectorAll('.platform-chip').forEach(c => c.classList.remove('selected'));
  selectedPlatform = null;

  // 若購物車已有商品，提示不自動改價
  if (cart.length > 0) {
    showToast('切換訂單模式不會更改已加入商品價格', 'info');
  }

  // 重繪商品卡（更新顯示價格）
  renderProductGrid();

  // 重新渲染付款方式（依模式不同）
  renderPaymentMethods();

  updateDeliveryCalc();
}

function updateDeliveryCalc() {
  const calcEl = document.getElementById('deliveryCalc');
  if (!calcEl) return;
  if (currentOrderMode !== 'delivery' || !selectedPlatform) { calcEl.style.display = 'none'; return; }
  const subtotal = cart.reduce((s,i) => s+i.subtotal, 0);
  const rate     = selectedPlatform.commission_rate;
  const comm     = Math.round(subtotal * rate / 100 * 100) / 100;
  const income   = subtotal - comm;
  document.getElementById('dcSubtotal').textContent   = 'NT$' + subtotal;
  document.getElementById('dcPlatformName').textContent = selectedPlatform.name;
  document.getElementById('dcRate').textContent         = rate + '%';
  document.getElementById('dcCommission').textContent  = 'NT$' + comm;
  document.getElementById('dcStoreIncome').textContent = 'NT$' + income;
  calcEl.style.display = 'block';
}

// 結帳後重繪外送計算（因為購物車清空）
const _origClearCart = clearCart;

// 覆寫 renderCart 讓外送計算同步
const _origRenderCart = renderCart;
// 注：不需要 monkey-patch，直接在 renderCart 末尾加呼叫 —— 但那函式已存在
// 改用定期檢查：在 calcChange 中呼叫
function _afterRenderCart() {
  updateDeliveryCalc();
}

// =============================================
// ===== 平台管理（設定頁） =====
// =============================================

let allPlatformsAdmin = [];

async function loadPlatformsPage() {
  const tbody = document.getElementById('platformsBody');
  if (tbody) tbody.innerHTML = '<tr><td colspan="4" class="table-empty">載入中…</td></tr>';
  try {
    const res  = await apiFetch('/api/platforms');
    const json = await res.json();
    if (json.success) {
      allPlatformsAdmin = json.data;
      if (!json.data || json.data.length === 0) {
        if (tbody) tbody.innerHTML = '<tr><td colspan="4" class="table-empty">目前尚無資料</td></tr>';
      } else {
        renderPlatformsTable(json.data);
      }
    } else {
      if (tbody) tbody.innerHTML = `<tr><td colspan="4" class="table-empty" style="color:#e53935">載入失敗：${json.message||'API 錯誤'}</td></tr>`;
    }
  } catch(e) {
    if (tbody) tbody.innerHTML = '<tr><td colspan="4" class="table-empty" style="color:#e53935">載入失敗，請檢查後端 API</td></tr>';
    showToast('平台載入失敗：' + e.message, 'error');
  }
}

function renderPlatformsTable(platforms) {
  const tbody = document.getElementById('platformsBody');
  if (!platforms.length) { tbody.innerHTML = '<tr><td colspan="4" class="table-empty">尚無平台</td></tr>'; return; }
  tbody.innerHTML = platforms.map(p => `
    <tr>
      <td style="font-weight:700">${escHtml(p.name)}</td>
      <td style="font-family:monospace;color:var(--accent)">${p.commission_rate}%</td>
      <td><span class="status-badge ${p.is_active?'status-on':'status-off'}">${p.is_active?'啟用':'停用'}</span></td>
      <td>
        <button class="btn-icon" style="margin-right:4px" onclick="openPlatformModal(${p.id})">✏️</button>
        <button class="btn-icon danger" onclick="deletePlatform(${p.id})">🗑️</button>
      </td>
    </tr>`).join('');
}

function openPlatformModal(id) {
  document.getElementById('editPlatformId').value = id || '';
  document.getElementById('platformModalTitle').textContent = id ? '編輯平台' : '新增平台';
  document.getElementById('editPlatformName').value = '';
  document.getElementById('editPlatformRate').value = '';
  document.getElementById('editPlatformActive').checked = true;
  if (id) {
    const p = allPlatformsAdmin.find(x => x.id === id);
    if (p) {
      document.getElementById('editPlatformName').value = p.name;
      document.getElementById('editPlatformRate').value = p.commission_rate;
      document.getElementById('editPlatformActive').checked = !!p.is_active;
    }
  }
  document.getElementById('platformModal').classList.add('open');
}
function closePlatformModal() { document.getElementById('platformModal').classList.remove('open'); }

async function savePlatform() {
  const id   = document.getElementById('editPlatformId').value;
  const name = document.getElementById('editPlatformName').value.trim();
  const rate = parseFloat(document.getElementById('editPlatformRate').value) || 0;
  const is_active = document.getElementById('editPlatformActive').checked ? 1 : 0;
  if (!name) { showToast('平台名稱必填', 'error'); return; }
  const url = id ? '/api/platforms/' + id : '/api/platforms';
  const method = id ? 'PUT' : 'POST';
  try {
    const res  = await apiFetch(url, { method, headers:{'Content-Type':'application/json'}, body: JSON.stringify({name, commission_rate:rate, is_active}) });
    const json = await res.json();
    if (json.success) {
      showToast(id ? '已更新' : '已新增', 'success');
      closePlatformModal();
      loadPlatformsPage();
      loadPlatforms();  // 更新 POS 外送平台列表
    } else { showToast(json.message || '儲存失敗', 'error'); }
  } catch { showToast('網路錯誤', 'error'); }
}

async function deletePlatform(id) {
  if (!confirm('確認刪除此平台？')) return;
  try {
    const res  = await apiFetch('/api/platforms/' + id, { method:'DELETE' });
    const json = await res.json();
    if (json.success) { showToast('已刪除', 'success'); loadPlatformsPage(); loadPlatforms(); }
    else { showToast(json.message || '刪除失敗', 'error'); }
  } catch { showToast('網路錯誤', 'error'); }
}

// =============================================
// ===== 訂單資訊展開/隱藏 =====
// =============================================

function toggleOrderInfo() {
  orderInfoExpanded = !orderInfoExpanded;
  const fields = document.getElementById('orderInfoFields');
  const arrow  = document.getElementById('toggleArrow');
  const label  = document.getElementById('orderInfoToggleLabel');
  if (!fields) return;

  if (orderInfoExpanded) {
    fields.classList.remove('collapsed');
    fields.style.maxHeight = fields.scrollHeight + 'px';
    if (arrow) arrow.classList.remove('collapsed');
    if (label) label.textContent = '訂單資訊';
  } else {
    fields.style.maxHeight = fields.scrollHeight + 'px'; // 先設定確切高度再收合
    requestAnimationFrame(() => {
      fields.classList.add('collapsed');
      fields.style.maxHeight = '0';
    });
    if (arrow) arrow.classList.add('collapsed');
    if (label) label.textContent = '訂單資訊（隱藏中）';
  }
}

// 確保初始狀態正確
document.addEventListener('DOMContentLoaded', () => {
  const fields = document.getElementById('orderInfoFields');
  if (fields) fields.style.maxHeight = '600px'; // 初始展開
});

// =============================================
// ===== 付款方式管理頁 =====
// =============================================

async function loadPaymentMethodsPage() {
  const tbody = document.getElementById('paymentMethodsBody');
  if (tbody) tbody.innerHTML = '<tr><td colspan="8" class="table-empty">載入中…</td></tr>';
  try {
    const res  = await apiFetch('/api/payment-methods');
    const json = await res.json();
    if (json.success) {
      if (!json.data || json.data.length === 0) {
        if (tbody) tbody.innerHTML = '<tr><td colspan="8" class="table-empty">目前尚無資料</td></tr>';
      } else {
        renderPaymentMethodsTable(json.data);
      }
    } else {
      if (tbody) tbody.innerHTML = `<tr><td colspan="8" class="table-empty" style="color:#e53935">載入失敗：${json.message||'API 錯誤'}</td></tr>`;
    }
  } catch(e) {
    if (tbody) tbody.innerHTML = '<tr><td colspan="8" class="table-empty" style="color:#e53935">載入失敗，請檢查後端 API</td></tr>';
    showToast('付款方式載入失敗：' + e.message, 'error');
  }
}

function renderPaymentMethodsTable(methods) {
  const tbody = document.getElementById('paymentMethodsBody');
  if (!methods.length) { tbody.innerHTML = '<tr><td colspan="8" class="table-empty">無資料</td></tr>'; return; }

  tbody.innerHTML = methods.map(m => `
    <tr id="pm-row-${m.id}">
      <td style="font-weight:600">${m.icon} ${escHtml(m.name)}</td>
      <td>
        <label class="pm-toggle">
          <input type="checkbox" ${m.is_active?'checked':''} onchange="updatePM(${m.id},{is_active:this.checked?1:0})">
          <span class="pm-toggle-slider"></span>
        </label>
      </td>
      <td style="text-align:center">
        <input type="checkbox" class="pm-checkbox" ${m.enable_for_dine_in?'checked':''}
          onchange="updatePM(${m.id},{enable_for_dine_in:this.checked?1:0})">
      </td>
      <td style="text-align:center">
        <input type="checkbox" class="pm-checkbox" ${m.enable_for_takeout?'checked':''}
          onchange="updatePM(${m.id},{enable_for_takeout:this.checked?1:0})">
      </td>
      <td style="text-align:center">
        <input type="checkbox" class="pm-checkbox" ${m.enable_for_delivery?'checked':''}
          onchange="updatePM(${m.id},{enable_for_delivery:this.checked?1:0})">
      </td>
      <td>
        <input type="number" value="${m.sort_order}" min="0" style="width:50px;background:var(--bg-base);border:1px solid var(--border);color:var(--text-primary);padding:4px;border-radius:4px;text-align:center"
          onchange="updatePM(${m.id},{sort_order:Number(this.value)})">
      </td>
      <td style="text-align:center">
        <input type="checkbox" class="pm-checkbox" ${m.is_default?'checked':''}
          onchange="updatePM(${m.id},{is_default:this.checked?1:0})">
      </td>
      <td>
        <span style="font-size:11px;color:${m.gateway_code?'var(--text-muted)':'transparent'}">${m.gateway_code||''}</span>
      </td>
    </tr>`).join('');
}

async function updatePM(id, fields) {
  try {
    const res  = await apiFetch('/api/payment-methods/' + id, {
      method: 'PUT', headers: {'Content-Type':'application/json'}, body: JSON.stringify(fields)
    });
    const json = await res.json();
    if (json.success) {
      // 立即同步前台付款方式
      await loadPaymentMethods();
      showToast('已更新', 'success');
    } else { showToast(json.message || '更新失敗', 'error'); }
  } catch { showToast('網路錯誤', 'error'); }
}

// =============================================
// ===== 金流設定頁 (fix16e: 已完全清理舊版 id-based 函式) =====
// =============================================
//
// fix16e 清理說明：
//   移除的舊版函式（id-based，使用 /api/payment-gateways/:id）：
//     loadGatewayPage()       — 已移除
//     renderGatewayCards(data)— 已移除
//     toggleGateway(id, ...)  — 已移除
//     setGwMode(id, ...)      — 已移除
//     saveGateway(id)         — 已移除
//     testGateway(id)         — 已移除
//
//   現有函式（provider code-based，使用 /api/payment-gateways/:provider）：
//     loadGatewayCards()      — 載入 8 個 provider 卡片
//     saveGateway(code)       — PUT /api/payment-gateways/{code}
//     testGateway(code)       — POST /api/payment-gateways/{code}/test
//
//   switchSettingsTab('gateway') 只呼叫 loadGatewayCards()，見 tab switch 區塊

// =============================================
// ===== 出單機設定頁 =====
// =============================================

// 依後端狀態回傳更新 badge（用於「檢查狀態」按鈕）
function _updatePrinterBadge(data) {
  const badge = document.getElementById('printerStatusBadge');
  const msgEl = document.getElementById('printerStatusMsg');
  const enabled   = data.enabled;
  const connected = data.connected;
  const mode      = data.type || data.mode || 'network';
  if (!badge) return;
  if (!enabled) {
    badge.innerHTML = '<span class="order-status status-void">未啟用</span>';
    if (msgEl) { msgEl.textContent = '請勾選「啟用印表機」並儲存設定。'; msgEl.style.color = 'var(--text-muted)'; }
    return;
  }
  if (connected) {
    badge.innerHTML = `<span class="order-status status-completed">已連線（${mode === 'usb' ? (data.printer_name || 'USB') : (data.ip + ':' + data.port)}）</span>`;
    if (msgEl) { msgEl.textContent = data.message || '印表機正常'; msgEl.style.color = 'var(--success)'; }
  } else {
    badge.innerHTML = `<span class="order-status status-modified">啟用中，未連線</span>`;
    if (msgEl) { msgEl.textContent = data.message || '無法連線'; msgEl.style.color = 'var(--danger)'; }
  }
}

// 儲存設定後純前端更新 badge（不呼叫後端、不觸發 PowerShell / TCP）
function _updatePrinterBadgeFromConfig(cfg) {
  const badge = document.getElementById('printerStatusBadge');
  const msgEl = document.getElementById('printerStatusMsg');
  if (!badge) return;
  const enabled = cfg.printer_enabled === '1' || cfg.printer_enabled === true;
  if (!enabled) {
    badge.innerHTML = '<span class="order-status status-void">未啟用</span>';
    if (msgEl) { msgEl.textContent = '印表機已停用。'; msgEl.style.color = 'var(--text-muted)'; }
    return;
  }
  const type = cfg.printer_type || 'network';
  if (type === 'usb') {
    const name  = cfg.printer_name       || '';
    const share = cfg.printer_share_name || '';
    if (share) {
      badge.innerHTML = `<span class="order-status status-completed">已設定（\\\\127.0.0.1\\${escHtml(share)}）</span>`;
      if (msgEl) { msgEl.textContent = `共享名稱：${share}${name ? '（' + name + '）' : ''}。按「測試列印」驗證。`; msgEl.style.color = 'var(--success)'; }
    } else if (name) {
      badge.innerHTML = '<span class="order-status status-modified">啟用中，未設共享名稱</span>';
      if (msgEl) { msgEl.textContent = '請填寫「Windows 印表機共享名稱」（例如：XP80）。'; msgEl.style.color = 'var(--accent)'; }
    } else {
      badge.innerHTML = '<span class="order-status status-modified">啟用中，未設定印表機</span>';
      if (msgEl) { msgEl.textContent = '請填寫共享名稱與印表機名稱。'; msgEl.style.color = 'var(--accent)'; }
    }
  } else {
    const ip   = cfg.printer_ip   || '192.168.1.100';
    const port = cfg.printer_port || '9100';
    badge.innerHTML = `<span class="order-status status-modified">啟用中（${escHtml(ip)}:${port}）</span>`;
    if (msgEl) { msgEl.textContent = 'LAN 模式，按「檢查狀態」確認 TCP 連線。'; msgEl.style.color = 'var(--text-muted)'; }
  }
}

async function loadPrinterSettings() {
  try {
    const [settingsRes, statusRes] = await Promise.all([
      apiFetch('/api/settings'),
      apiFetch('/api/print/status')
    ]);
    const sJson = await settingsRes.json();
    const pJson = await statusRes.json();

    if (sJson.success) {
      const s = sJson.data;
      const safeCheck = (id, val) => { const el = document.getElementById(id); if (el) el.checked = (val === '1' || val === true); };
      const safeVal   = (id, val) => { const el = document.getElementById(id); if (el && val !== undefined && val !== null) el.value = val; };
      safeCheck('set-printer_enabled', s.printer_enabled);
      safeCheck('set-auto_print',      s.auto_print);
      safeCheck('set-auto_drawer',     s.auto_drawer);
      safeVal('set-printer_type', s.printer_type || 'network');
      safeVal('set-printer_ip',   s.printer_ip   || '192.168.1.100');
      safeVal('set-printer_port', s.printer_port  || '9100');
      safeVal('set-printer_name',       s.printer_name       || '');
      safeVal('set-printer_share_name', s.printer_share_name || '');
    }
    onPrinterTypeChange();
    _updatePrinterBadge(pJson?.data || {});
  } catch(e) {
    console.error('[PrinterSettings] loadPrinterSettings:', e);
  }
}

async function onPrinterEnabledChange() {
  await savePrinterSettings();
}

function onPrinterTypeChange() {
  const type = document.getElementById('set-printer_type')?.value;
  const netF = document.getElementById('networkFields');
  const usbF = document.getElementById('usbFields');
  if (netF) netF.style.display = type === 'usb' ? 'none'  : 'block';
  if (usbF) usbF.style.display = type === 'usb' ? 'block' : 'none';
  // ⚠️ 不自動呼叫 refreshPrinterList()，等使用者點「重新整理」按鈕
}

function onPrinterNameSelect() {
  const sel     = document.getElementById('printerNameSelect');
  const inputEl = document.getElementById('set-printer_name');
  if (sel && inputEl && sel.value) inputEl.value = sel.value;
}

async function refreshPrinterList() {
  const sel = document.getElementById('printerNameSelect');
  if (!sel) return;
  sel.innerHTML = '<option value="">載入中...</option>';
  try {
    const res  = await apiFetch('/api/printers/list');
    const json = await res.json();
    const list = json.data || [];
    if (!list.length) {
      sel.innerHTML = '<option value="">找不到 Windows 印表機（請確認環境）</option>';
      return;
    }
    const current = document.getElementById('set-printer_name')?.value || '';
    sel.innerHTML = '<option value="">— 請選擇印表機 —</option>' +
      list.map(name =>
        `<option value="${escHtml(name)}" ${name === current ? 'selected' : ''}>${escHtml(name)}</option>`
      ).join('');
  } catch(e) {
    sel.innerHTML = '<option value="">載入失敗：' + escHtml(e.message) + '</option>';
  }
}

async function savePrinterSettings() {
  const getCheck = id => document.getElementById(id)?.checked ? '1' : '0';
  const getVal   = id => document.getElementById(id)?.value || '';
  const body = {
    printer_enabled: getCheck('set-printer_enabled'),
    printer_type:    getVal('set-printer_type'),
    printer_ip:      getVal('set-printer_ip'),
    printer_port:    getVal('set-printer_port'),
    printer_name:       getVal('set-printer_name'),
    printer_share_name: getVal('set-printer_share_name'),
    auto_print:      getCheck('set-auto_print'),
    auto_drawer:     getCheck('set-auto_drawer'),
  };
  try {
    const res  = await apiFetch('/api/settings', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const json = await res.json();
    if (json.success) {
      showToast('設定已儲存', 'success');
      // ⚠️ 只更新前端 badge，不重新呼叫後端狀態（避免觸發 PowerShell）
      _updatePrinterBadgeFromConfig(body);
    } else {
      showToast(json.message || '儲存失敗', 'error');
    }
  } catch { showToast('網路錯誤', 'error'); }
}


async function testPrint() {
  const msgEl = document.getElementById('printerTestResult');
  if (msgEl) { msgEl.textContent = '⏳ 列印中...'; msgEl.style.color = 'var(--text-muted)'; }
  try {
    const res  = await apiFetch('/api/print/test', { method: 'POST' });
    const json = await res.json();
    if (msgEl) {
      msgEl.textContent = json.success ? `✅ ${json.message}` : `❌ ${json.message}`;
      msgEl.style.color = json.success ? 'var(--success)' : 'var(--danger)';
    }
    showToast(json.message, json.success ? 'success' : 'error');
  } catch(e) {
    if (msgEl) { msgEl.textContent = '❌ API 連線失敗'; msgEl.style.color = 'var(--danger)'; }
    showToast('測試列印失敗', 'error');
  }
}

async function testKitchenPrint() {
  const msgEl = document.getElementById('printerTestResult');
  if (msgEl) { msgEl.textContent = '⏳ 廚房單列印中...'; msgEl.style.color = 'var(--text-muted)'; }
  try {
    // 使用固定測試內容，不依賴訂單資料
    const res  = await apiFetch('/api/print/kitchen-test', { method: 'POST' });
    const json = await res.json();
    if (msgEl) {
      msgEl.textContent = json.success ? `✅ 廚房單：${json.message}` : `❌ ${json.message}`;
      msgEl.style.color = json.success ? 'var(--success)' : 'var(--danger)';
    }
    showToast(json.message, json.success ? 'success' : 'error');
  } catch(e) {
    if (msgEl) { msgEl.textContent = '❌ 失敗：' + e.message; msgEl.style.color = 'var(--danger)'; }
  }
}

async function testCashDrawer() {
  const msgEl = document.getElementById('printerTestResult');
  if (msgEl) { msgEl.textContent = '⏳ 開錢櫃中...'; msgEl.style.color = 'var(--text-muted)'; }
  try {
    const res  = await apiFetch('/api/print/cashdrawer', { method: 'POST' });
    const json = await res.json();
    if (msgEl) {
      msgEl.textContent = json.success ? `✅ ${json.message}` : `❌ ${json.message}`;
      msgEl.style.color = json.success ? 'var(--success)' : 'var(--danger)';
    }
    showToast(json.message, json.success ? 'success' : 'error');
  } catch(e) {
    if (msgEl) { msgEl.textContent = '❌ API 連線失敗'; msgEl.style.color = 'var(--danger)'; }
    showToast('開錢櫃失敗', 'error');
  }
}

// 訂單紀錄 — 現金訂單手動開錢櫃
async function openDrawerFromOrder(orderId) {
  try {
    const res  = await apiFetch('/api/print/cashdrawer', { method: 'POST' });
    const json = await res.json();
    showToast(json.success ? '💰 錢櫃已開啟' : ('開錢櫃失敗：' + json.message), json.success ? 'success' : 'error');
  } catch(e) {
    showToast('開錢櫃失敗：' + e.message, 'error');
  }
}

async function checkPrinterStatus() {
  const badge = document.getElementById('printerStatusBadge');
  if (badge) badge.innerHTML = '<span class="order-status status-modified">檢查中...</span>';
  try {
    const res  = await apiFetch('/api/print/status');
    const json = await res.json();
    _updatePrinterBadge(json?.data || {});
    return json?.data;
  } catch(e) {
    if (badge) badge.innerHTML = '<span class="order-status status-void">API 連線失敗</span>';
    return null;
  }
}

// ═══════════════════════════════════════════════════════════
// v16 整合：LINE 營業設定 + 食材庫存管理
// ═══════════════════════════════════════════════════════════

// ── LINE 總開關 ──────────────────────────────────────────
async function loadLineBizStatus() {
  try {
    const res  = await apiFetch('/api/settings');
    const json = await res.json();
    const d    = json.data || {};
    const el   = document.getElementById('lineOrderingStatus');
    const todayStr = new Date().toISOString().slice(0,10);
    if (el) {
      const isOn  = d.line_ordering_enabled !== '0';
      const isCls = d.line_today_closed === '1' && d.line_today_closed_date === todayStr;
      el.innerHTML = isOn
        ? '<span style="color:#06C755">● 目前：營業中</span>'
        : '<span style="color:#e53935">● 目前：已關閉</span>';
      const todayEl = document.getElementById('todayClosedStatus');
      if (todayEl) todayEl.innerHTML = isCls
        ? '<span style="color:#e53935">● 今日已設定臨時休息</span>'
        : '<span style="color:#06C755">● 今日正常營業</span>';
      const pdEl = document.getElementById('pickupDeliveryStatus');
      if (pdEl) pdEl.innerHTML =
        `外帶：${d.takeout_enabled !== '0' ? '✅ 開啟' : '❌ 關閉'}　外送：${d.delivery_enabled !== '0' ? '✅ 開啟' : '❌ 關閉'}`;
      // 即時狀態小卡
      const now = new Date(new Date().toLocaleString('en-US',{timeZone:'Asia/Taipei'}));
      const nowMins = now.getHours()*60+now.getMinutes();
      const toCard = document.getElementById('takeout-live-status');
      const dlCard = document.getElementById('delivery-live-status');
      // fix18-06: 即時狀態判斷用今日臨時截止（若有且今天）
      function _effectiveCutoff(prefix, d) {
        const twN = new Date(new Date().toLocaleString('en-US',{timeZone:'Asia/Taipei'}));
        const todayS = twN.getFullYear()+'-'+String(twN.getMonth()+1).padStart(2,'0')+'-'+String(twN.getDate()).padStart(2,'0');
        const todayCT = d[prefix+'_today_cutoff_time'];
        const todayCDate = d[prefix+'_today_cutoff_date'];
        if(todayCT && todayCDate === todayS) return todayCT;
        return d[prefix+'_cutoff_time'] || '';
      }
      if(toCard){
        const enabled = d.takeout_enabled !== '0';
        const cutoff = _effectiveCutoff('takeout', d);
        const cutoffPassed = cutoff && nowMins > cutoff.split(':').reduce((h,m,i)=>i?h*60+Number(m):Number(m)*60,0)/60;
        toCard.innerHTML = !enabled ? '<span style="color:#e53935">已關閉</span>'
          : cutoffPassed ? '<span style="color:#ff6d00">截止售完</span>'
          : '<span style="color:#06C755">接單中</span>';
      }
      if(dlCard){
        const enabled = d.delivery_enabled !== '0';
        const cutoff = _effectiveCutoff('delivery', d);
        const cutoffPassed = cutoff && nowMins > cutoff.split(':').reduce((h,m,i)=>i?h*60+Number(m):Number(m)*60,0)/60;
        dlCard.innerHTML = !enabled ? '<span style="color:#e53935">已關閉</span>'
          : cutoffPassed ? '<span style="color:#ff6d00">截止售完</span>'
          : '<span style="color:#06C755">接單中</span>';
      }
      // fix18-10-hotfix22A（付款設定架構釐清）：填入「線上付款方式管理」（外帶/外送/冷藏宅配三通路）
      _fillOnlinePaymentToggles(d);
    }
    // ── 外帶規則填入（v1）──────────────────────────────
    const setV = (id, val) => { const el = document.getElementById(id); if(el) el.value = val||''; };
    const setC = (id, val) => { const el = document.getElementById(id); if(el) el.checked = !!val; };
    setC('set-takeout_enabled',        d.takeout_enabled !== '0');
    setV('set-takeout_prep_minutes',   d.takeout_prep_minutes || 15);
    setC('set-takeout_allow_next_day', d.takeout_allow_next_day !== '0');
    setC('set-delivery_enabled',       d.delivery_enabled !== '0');
    setV('set-delivery_prep_minutes',  d.delivery_prep_minutes || 30);
    setC('set-delivery_allow_next_day',d.delivery_allow_next_day !== '0');
    // fix18-06: 今日臨時截止時間顯示（只顯示今天的設定，舊的忽略）
    _renderTodayCutoffStatus('takeout',   d.takeout_today_cutoff_time,   d.takeout_today_cutoff_date);
    _renderTodayCutoffStatus('delivery',  d.delivery_today_cutoff_time,  d.delivery_today_cutoff_date);
    // R54.4／MBV2-HF1-C6.2 PREORDER_CUTOFF：預訂截止規則填入（未設定＝關閉）
    _fillPreorderCutoffForm('takeout', d); _fillPreorderCutoffForm('delivery', d);
    renderModeHoursGrid('takeoutBizHoursGrid', d.takeout_business_hours);
    renderModeHoursGrid('deliveryBizHoursGrid', d.delivery_business_hours);
    // ── 整體營業時間（舊版相容）──────────────────────────
    const bhe = document.getElementById('set-line_business_hours_enabled');
    if (bhe) bhe.checked = d.line_business_hours_enabled === '1';
    renderBizHoursGrid(d.line_business_hours);
    // 填入進階預約設定
    const sdm = document.getElementById('set-same_day_preorder_minutes');
    if (sdm) sdm.value = d.same_day_preorder_minutes || 30;
    const ndh = document.getElementById('set-next_day_preorder_hours');
    if (ndh) ndh.value = d.next_day_preorder_hours || 2;
    // Hotfix15 V3：顧客可提前預訂天數
    const pdl = document.getElementById('set-line_preorder_days_limit');
    if (pdl) { const n = parseInt(d.line_preorder_days_limit, 10); pdl.value = isNaN(n) ? 14 : Math.max(0, Math.min(60, n)); }
    // 固定公休日
    const cwds = (() => { try { return JSON.parse(d.line_closed_weekdays || '[]'); } catch { return []; } })();
    document.querySelectorAll('.cwd-chk').forEach(cb => { cb.checked = cwds.includes(cb.value); });
    // 指定店休日
    const cdates = (() => { try { return JSON.parse(d.line_closed_dates || '[]'); } catch { return []; } })();
    const cdText = document.getElementById('set-line_closed_dates_text');
    if (cdText) cdText.value = cdates.join('\n');
    // Hotfix17：商家公告設定填入
    _fillAnnouncementForm(d);
    // fix18-10-hotfix22D：冷藏宅配公告設定填入（獨立資料來源，不影響上面 LINE 點餐公告）
    _fillShippingAnnouncementForm(d);
    // fix18-10-hotfix18：冷藏宅配設定填入
    _fillShippingSettingsForm(d);
    // fix18-10-hotfix21：物流 API 設定填入（架構預留 V1）
    _fillShippingApiSettingsForm(d);
  } catch {}
  // 📅 營業行事曆 Business Calendar V2：今日狀態 + 列表
  refreshTodayBusinessStatus();
  loadBusinessCalendar();
}

// ── fix18-10-hotfix18：LINE 冷藏宅配中心 V1 ─────────────────────────
function _fillShippingSettingsForm(d) {
  const setV = (id, val) => { const el = document.getElementById(id); if (el) el.value = val || ''; };
  const setC = (id, val) => { const el = document.getElementById(id); if (el) el.checked = !!val; };
  setC('set-shipping_enabled', d.shipping_enabled === '1');
  setV('set-shipping_title', d.shipping_title || '冷藏宅配');
  setV('set-shipping_carrier_name', d.shipping_carrier_name || '黑貓冷藏宅配');
  setV('set-shipping_description', d.shipping_description || '');
  setV('set-shipping_notice', d.shipping_notice || '');
  setV('set-shipping_storage_note', d.shipping_storage_note || '收到後請立即冷藏，建議 48 小時內食用完畢');
  setV('set-shipping_fee', d.shipping_fee != null && d.shipping_fee !== '' ? d.shipping_fee : 200);
  setV('set-shipping_free_threshold', d.shipping_free_threshold != null && d.shipping_free_threshold !== '' ? d.shipping_free_threshold : 1500);
  setV('set-shipping_min_order_amount', d.shipping_min_order_amount != null && d.shipping_min_order_amount !== '' ? d.shipping_min_order_amount : 150);
  setV('set-shipping_arrival_days_limit', d.shipping_arrival_days_limit != null && d.shipping_arrival_days_limit !== '' ? d.shipping_arrival_days_limit : 14);
  setV('set-shipping_lead_days', d.shipping_lead_days != null && d.shipping_lead_days !== '' ? d.shipping_lead_days : 1);
  setC('set-shipping_allow_arrival_date', d.shipping_allow_arrival_date !== '0');
  setC('set-shipping_upsell_enabled', d.shipping_upsell_enabled !== '0');
  const cwds = (() => { try { return JSON.parse(d.shipping_closed_weekdays || '[]'); } catch { return []; } })();
  document.querySelectorAll('.ship-cwd-chk').forEach(cb => { cb.checked = cwds.includes(cb.value); });
  // fix18-10-hotfix22A（付款設定架構釐清）：冷藏宅配付款方式已統一移至「LINE 營業 → 線上付款方式管理」，
  // 不再於本表單管理，避免兩處同時控制同一個 shipping_payment_methods 設定互相覆蓋。
}

async function saveShippingSettings() {
  const getV = (id) => document.getElementById(id)?.value || '';
  const getC = (id) => document.getElementById(id)?.checked ? '1' : '0';
  const cwds = Array.from(document.querySelectorAll('.ship-cwd-chk:checked')).map(cb => cb.value);
  const body = {
    shipping_enabled:            getC('set-shipping_enabled'),
    shipping_title:               getV('set-shipping_title') || '冷藏宅配',
    shipping_carrier_name:        getV('set-shipping_carrier_name') || '黑貓冷藏宅配',
    shipping_description:         getV('set-shipping_description'),
    shipping_notice:              getV('set-shipping_notice'),
    shipping_storage_note:        getV('set-shipping_storage_note'),
    shipping_fee:                 String(parseInt(getV('set-shipping_fee'), 10) || 0),
    shipping_free_threshold:      String(parseInt(getV('set-shipping_free_threshold'), 10) || 0),
    shipping_min_order_amount:    String(parseInt(getV('set-shipping_min_order_amount'), 10) || 0),
    shipping_arrival_days_limit:  String(Math.max(0, Math.min(60, parseInt(getV('set-shipping_arrival_days_limit'), 10) || 14))),
    shipping_lead_days:           String(Math.max(0, parseInt(getV('set-shipping_lead_days'), 10) || 1)),
    shipping_allow_arrival_date:  getC('set-shipping_allow_arrival_date'),
    shipping_upsell_enabled:      getC('set-shipping_upsell_enabled'),
    shipping_closed_weekdays:     JSON.stringify(cwds),
  };
  try {
    await apiFetch('/api/settings', { method:'PUT', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body) });
    showToast('✅ 冷藏宅配設定已儲存', 'success');
    loadLineBizStatus();
  } catch(e) { showToast('儲存失敗', 'error'); }
}

// ── fix18-10-hotfix21：物流 API 架構預留 V1（不串接正式物流商，僅設定架構）──
async function _fillShippingApiSettingsForm(d) {
  const setV = (id, val) => { const el = document.getElementById(id); if (el) el.value = val || ''; };
  const setC = (id, val) => { const el = document.getElementById(id); if (el) el.checked = !!val; };
  await loadShippingProvidersOptions();
  setC('set-shipping_api_enabled', d.shipping_api_enabled === '1');
  setV('set-shipping_provider', d.shipping_provider || 'manual');
  setV('set-shipping_api_key', d.shipping_api_key || '');
  setV('set-shipping_api_secret', d.shipping_api_secret || '');
  setV('set-shipping_customer_id', d.shipping_customer_id || '');
  setV('set-shipping_sender_name', d.shipping_sender_name || '');
  setV('set-shipping_sender_phone', d.shipping_sender_phone || '');
  setV('set-shipping_sender_address', d.shipping_sender_address || '');
  setC('set-shipping_test_mode', d.shipping_test_mode !== '0');
}

async function loadShippingProvidersOptions() {
  const sel = document.getElementById('set-shipping_provider');
  if (!sel) return;
  try {
    const res  = await apiFetch('/api/shipping/providers');
    const json = await res.json();
    if (!json.success) return;
    const cur = sel.value;
    sel.innerHTML = (json.data || []).map(p =>
      `<option value="${p.id}">${escHtml(p.name)}${p.enabled ? '' : '（尚未開放）'}</option>`
    ).join('');
    if (cur) sel.value = cur;
  } catch {}
}

async function saveShippingApiSettings() {
  const getV = (id) => document.getElementById(id)?.value || '';
  const getC = (id) => document.getElementById(id)?.checked ? '1' : '0';
  const body = {
    shipping_api_enabled:    getC('set-shipping_api_enabled'),
    shipping_provider:       getV('set-shipping_provider') || 'manual',
    shipping_api_key:        getV('set-shipping_api_key'),
    shipping_api_secret:     getV('set-shipping_api_secret'),
    shipping_customer_id:    getV('set-shipping_customer_id'),
    shipping_sender_name:    getV('set-shipping_sender_name'),
    shipping_sender_phone:   getV('set-shipping_sender_phone'),
    shipping_sender_address: getV('set-shipping_sender_address'),
    shipping_test_mode:      getC('set-shipping_test_mode'),
  };
  try {
    const res  = await apiFetch('/api/shipping/config', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const json = await res.json();
    if (!json.success) { showToast(json.message || '儲存失敗', 'error'); return; }
    showToast('✅ 物流 API 設定已儲存', 'success');
  } catch(e) { showToast('儲存失敗', 'error'); }
}

async function testShippingApiConnection() {
  try {
    const res  = await apiFetch('/api/shipping/test', { method: 'POST' });
    const json = await res.json();
    showToast(json.message || (json.success ? '測試完成' : '測試失敗'), json.success ? 'success' : 'error');
  } catch(e) { showToast('測試連線失敗', 'error'); }
}

// ── Hotfix17：商家公告中心 ──────────────────────────────
function _fillAnnouncementForm(d) {
  const setV = (id, val) => { const el = document.getElementById(id); if (el) el.value = val || ''; };
  const setC = (id, val) => { const el = document.getElementById(id); if (el) el.checked = !!val; };
  setC('set-line_announcement_enabled', d.line_announcement_enabled === '1');
  setV('set-line_announcement_type', d.line_announcement_type || 'general');
  setV('set-line_announcement_title', d.line_announcement_title || '');
  setV('set-line_announcement_body', d.line_announcement_body || '');
  setV('set-line_announcement_image_url', d.line_announcement_image_url || '');
  setV('set-line_announcement_button_text', d.line_announcement_button_text || '我知道了');
  setV('set-line_announcement_button_action', d.line_announcement_button_action || 'close');
  setV('set-line_announcement_button_url', d.line_announcement_button_url || '');
  setV('set-line_announcement_category_id', d.line_announcement_category_id || '');
  setV('set-line_announcement_product_id', d.line_announcement_product_id || '');
  setV('set-line_announcement_start_date', d.line_announcement_start_date || '');
  setV('set-line_announcement_end_date', d.line_announcement_end_date || '');
  setC('set-line_announcement_closable', d.line_announcement_closable !== '0');
  setC('set-line_announcement_auto_holiday', d.line_announcement_auto_holiday !== '0');
  setV('set-line_announcement_version', d.line_announcement_version || '1');
  const dispMode = d.line_announcement_display_mode || 'modal';
  const dEl = document.getElementById(`set-line_announcement_display_mode-${dispMode}`);
  if (dEl) dEl.checked = true; else { const m = document.getElementById('set-line_announcement_display_mode-modal'); if (m) m.checked = true; }
  const freq = d.line_announcement_frequency || 'version';
  const fEl = document.getElementById(`set-line_announcement_frequency-${freq}`);
  if (fEl) fEl.checked = true; else { const v = document.getElementById('set-line_announcement_frequency-version'); if (v) v.checked = true; }
  onAnnouncementButtonActionChange();
  renderAnnouncementPreview();
}

// 依按鈕動作顯示/隱藏對應的輸入欄位
function onAnnouncementButtonActionChange() {
  const action = document.getElementById('set-line_announcement_button_action')?.value || 'close';
  const show = (id, cond) => { const el = document.getElementById(id); if (el) el.style.display = cond ? 'block' : 'none'; };
  show('announceUrlWrap', action === 'open_url');
  show('announceCategoryWrap', action === 'category');
  show('announceProductWrap', action === 'product');
  renderAnnouncementPreview();
}

const _ANNOUNCE_ICON_MAP = {
  general: '📢', holiday: '🏖️', promo: '🎉', new_product: '🆕',
  delivery: '📦', member: '🎁', custom: '✨',
};

// 即時預覽（純畫面呈現，不呼叫 API）
// fix18-10-hotfix19：商家公告圖片上傳（沿用通用 /api/uploads/image API，不新增重複端點）
function uploadAnnouncementImage(inputEl) {
  const file = inputEl.files && inputEl.files[0];
  if (!file) return;
  const hint = document.getElementById('announceImageUploadHint');
  if (hint) { hint.style.display = 'block'; hint.textContent = '上傳中…'; hint.style.color = '#888'; }
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const res = await apiFetch('/api/uploads/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image_base64: reader.result }),
      });
      const json = await res.json();
      if (!json.success) {
        if (hint) { hint.textContent = '上傳失敗：' + (json.message || ''); hint.style.color = '#e53935'; }
        showToast(json.message || '上傳失敗', 'error');
        return;
      }
      const urlInput = document.getElementById('set-line_announcement_image_url');
      if (urlInput) urlInput.value = window.location.origin + json.url;
      if (typeof renderAnnouncementPreview === 'function') renderAnnouncementPreview();
      if (hint) { hint.textContent = '✅ 上傳成功'; hint.style.color = '#06C755'; }
      showToast('圖片上傳成功', 'success');
    } catch (e) {
      if (hint) { hint.textContent = '上傳失敗：' + e.message; hint.style.color = '#e53935'; }
      showToast('上傳失敗', 'error');
    } finally {
      inputEl.value = '';
    }
  };
  reader.onerror = () => { if (hint) { hint.textContent = '讀取檔案失敗'; hint.style.color = '#e53935'; } };
  reader.readAsDataURL(file);
}

function renderAnnouncementPreview() {
  const el = document.getElementById('announcementPreview');
  if (!el) return;
  const type  = document.getElementById('set-line_announcement_type')?.value || 'general';
  const title = document.getElementById('set-line_announcement_title')?.value || '';
  const body  = document.getElementById('set-line_announcement_body')?.value || '';
  const btnTxt = document.getElementById('set-line_announcement_button_action')?.value === 'none'
    ? '' : (document.getElementById('set-line_announcement_button_text')?.value || '我知道了');
  const icon = _ANNOUNCE_ICON_MAP[type] || '📢';
  const enabled = document.getElementById('set-line_announcement_enabled')?.checked;
  if (!enabled && !title && !body) {
    el.innerHTML = '<p style="text-align:center;color:var(--text-muted);font-size:13px;padding:20px 0">尚未啟用公告</p>';
    return;
  }
  el.innerHTML = `
    <div style="font-size:15px;font-weight:700;margin-bottom:8px">${icon} ${escapeHtml(title || '（尚未填寫標題）')}</div>
    <div style="font-size:13px;color:var(--text-secondary);white-space:pre-line;line-height:1.7;margin-bottom:12px">${escapeHtml(body || '（尚未填寫內容）')}</div>
    ${btnTxt ? `<button class="btn-primary" style="background:#06C755;border-color:#06C755;width:100%" disabled>${escapeHtml(btnTxt)}</button>` : ''}
  `;
}

async function saveAnnouncementSettings() {
  const getV = (id) => document.getElementById(id)?.value || '';
  const getC = (id) => document.getElementById(id)?.checked ? '1' : '0';
  const getRadio = (name, fallback) => document.querySelector(`input[name="${name}"]:checked`)?.value || fallback;
  const body = {
    line_announcement_enabled:     getC('set-line_announcement_enabled'),
    line_announcement_type:        getV('set-line_announcement_type') || 'general',
    line_announcement_title:       getV('set-line_announcement_title'),
    line_announcement_body:        getV('set-line_announcement_body'),
    line_announcement_image_url:   getV('set-line_announcement_image_url'),
    line_announcement_button_text: getV('set-line_announcement_button_text') || '我知道了',
    line_announcement_button_action: getV('set-line_announcement_button_action') || 'close',
    line_announcement_button_url:  getV('set-line_announcement_button_url'),
    line_announcement_category_id: getV('set-line_announcement_category_id'),
    line_announcement_product_id:  getV('set-line_announcement_product_id'),
    line_announcement_start_date:  getV('set-line_announcement_start_date'),
    line_announcement_end_date:    getV('set-line_announcement_end_date'),
    line_announcement_closable:    getC('set-line_announcement_closable'),
    line_announcement_display_mode:  getRadio('announceDisplayMode', 'modal'),
    line_announcement_frequency:     getRadio('announceFrequency', 'version'),
    line_announcement_version:     getV('set-line_announcement_version') || '1',
    line_announcement_auto_holiday: getC('set-line_announcement_auto_holiday'),
  };
  try {
    await apiFetch('/api/settings', { method:'PUT', headers:{'Content-Type':'application/json'},
      body: JSON.stringify(body) });
    showToast('✅ 公告設定已儲存', 'success');
    loadLineBizStatus();
  } catch(e) { showToast('儲存失敗', 'error'); }
}

// ── fix18-10-hotfix22D：冷藏宅配公告（商家公告分頁二）──────────────────
// 設計原則：與上面「LINE 點餐公告」完全獨立的一組 DOM 欄位（set-shipping_announcement_*）
// 與獨立的 settings key（shipping_announcement_*，見 routes/settings.js SHIPPING_ANNOUNCEMENT_KEYS／
// routes/line-shipping.js getShippingAnnouncement()），切換分頁只是顯示/隱藏對應表單區塊，
// 不會把兩邊的資料互相覆蓋或共用。
let currentAnnouncementTarget = 'line_order';
function switchAnnouncementTarget(target) {
  currentAnnouncementTarget = target;
  const lineWrap = document.getElementById('annFormWrap-line_order');
  const shipWrap = document.getElementById('annFormWrap-shipping');
  const lineBtn  = document.getElementById('annTabBtn-line_order');
  const shipBtn  = document.getElementById('annTabBtn-shipping');
  if (lineWrap) lineWrap.style.display = target === 'line_order' ? 'grid' : 'none';
  if (shipWrap) shipWrap.style.display = target === 'shipping'   ? 'grid' : 'none';
  if (lineBtn) { lineBtn.style.background = target === 'line_order' ? '#06C755' : ''; lineBtn.style.borderColor = target === 'line_order' ? '#06C755' : ''; lineBtn.style.color = target === 'line_order' ? '#fff' : ''; }
  if (shipBtn) { shipBtn.style.background = target === 'shipping'   ? '#1565c0' : ''; shipBtn.style.borderColor = target === 'shipping'   ? '#1565c0' : ''; shipBtn.style.color = target === 'shipping'   ? '#fff' : ''; }
  // 切到哪一頁就即時重繪哪一頁的預覽（右側預覽立即變成對應分頁內容，兩邊資料互不影響）
  if (target === 'line_order') { if (typeof renderAnnouncementPreview === 'function') renderAnnouncementPreview(); }
  else { renderShippingAnnouncementPreview(); }
}

function _fillShippingAnnouncementForm(d) {
  const setV = (id, val) => { const el = document.getElementById(id); if (el) el.value = val || ''; };
  const setC = (id, val) => { const el = document.getElementById(id); if (el) el.checked = !!val; };
  setC('set-shipping_announcement_enabled', d.shipping_announcement_enabled === '1');
  setV('set-shipping_announcement_type', d.shipping_announcement_type || 'general');
  setV('set-shipping_announcement_title', d.shipping_announcement_title || '');
  setV('set-shipping_announcement_body', d.shipping_announcement_body || '');
  setV('set-shipping_announcement_image_url', d.shipping_announcement_image_url || '');
  setV('set-shipping_announcement_button_text', d.shipping_announcement_button_text || '我知道了');
  setV('set-shipping_announcement_button_action', d.shipping_announcement_button_action || 'close');
  setV('set-shipping_announcement_button_url', d.shipping_announcement_button_url || '');
  setV('set-shipping_announcement_start_date', d.shipping_announcement_start_date || '');
  setV('set-shipping_announcement_end_date', d.shipping_announcement_end_date || '');
  setC('set-shipping_announcement_closable', d.shipping_announcement_closable !== '0');
  setC('set-shipping_announcement_auto_holiday', d.shipping_announcement_auto_holiday !== '0');
  setV('set-shipping_announcement_version', d.shipping_announcement_version || '1');
  const dispMode = d.shipping_announcement_display_mode || 'modal';
  const dEl = document.getElementById(`set-shipping_announcement_display_mode-${dispMode}`);
  if (dEl) dEl.checked = true; else { const m = document.getElementById('set-shipping_announcement_display_mode-modal'); if (m) m.checked = true; }
  const freq = d.shipping_announcement_frequency || 'version';
  const fEl = document.getElementById(`set-shipping_announcement_frequency-${freq}`);
  if (fEl) fEl.checked = true; else { const v = document.getElementById('set-shipping_announcement_frequency-version'); if (v) v.checked = true; }
  onShippingAnnouncementButtonActionChange();
  renderShippingAnnouncementPreview();
}
function onShippingAnnouncementButtonActionChange() {
  const action = document.getElementById('set-shipping_announcement_button_action')?.value || 'close';
  const show = (id, cond) => { const el = document.getElementById(id); if (el) el.style.display = cond ? 'block' : 'none'; };
  show('shipAnnounceUrlWrap', action === 'open_url');
  renderShippingAnnouncementPreview();
}
function uploadShippingAnnouncementImage(inputEl) {
  const file = inputEl.files && inputEl.files[0];
  if (!file) return;
  const hint = document.getElementById('shipAnnounceImageUploadHint');
  if (hint) { hint.style.display = 'block'; hint.textContent = '上傳中…'; hint.style.color = '#888'; }
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const res = await apiFetch('/api/uploads/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image_base64: reader.result }),
      });
      const json = await res.json();
      if (!json.success) {
        if (hint) { hint.textContent = '上傳失敗：' + (json.message || ''); hint.style.color = '#e53935'; }
        showToast(json.message || '上傳失敗', 'error');
        return;
      }
      const urlInput = document.getElementById('set-shipping_announcement_image_url');
      if (urlInput) urlInput.value = window.location.origin + json.url;
      renderShippingAnnouncementPreview();
      if (hint) { hint.textContent = '✅ 上傳成功'; hint.style.color = '#06C755'; }
      showToast('圖片上傳成功', 'success');
    } catch (e) {
      if (hint) { hint.textContent = '上傳失敗：' + e.message; hint.style.color = '#e53935'; }
      showToast('上傳失敗', 'error');
    } finally {
      inputEl.value = '';
    }
  };
  reader.onerror = () => { if (hint) { hint.textContent = '讀取檔案失敗'; hint.style.color = '#e53935'; } };
  reader.readAsDataURL(file);
}
function renderShippingAnnouncementPreview() {
  const el = document.getElementById('shipAnnouncementPreview');
  if (!el) return;
  const type  = document.getElementById('set-shipping_announcement_type')?.value || 'general';
  const title = document.getElementById('set-shipping_announcement_title')?.value || '';
  const body  = document.getElementById('set-shipping_announcement_body')?.value || '';
  const btnTxt = document.getElementById('set-shipping_announcement_button_action')?.value === 'none'
    ? '' : (document.getElementById('set-shipping_announcement_button_text')?.value || '我知道了');
  const icon = _ANNOUNCE_ICON_MAP[type] || '📢';
  const enabled = document.getElementById('set-shipping_announcement_enabled')?.checked;
  if (!enabled && !title && !body) {
    el.innerHTML = '<p style="text-align:center;color:var(--text-muted);font-size:13px;padding:20px 0">尚未啟用公告</p>';
    return;
  }
  el.innerHTML = `
    <div style="font-size:15px;font-weight:700;margin-bottom:8px">${icon} ${escapeHtml(title || '（尚未填寫標題）')}</div>
    <div style="font-size:13px;color:var(--text-secondary);white-space:pre-line;line-height:1.7;margin-bottom:12px">${escapeHtml(body || '（尚未填寫內容）')}</div>
    ${btnTxt ? `<button class="btn-primary" style="background:#1565c0;border-color:#1565c0;width:100%" disabled>${escapeHtml(btnTxt)}</button>` : ''}
  `;
}
async function saveShippingAnnouncementSettings() {
  const getV = (id) => document.getElementById(id)?.value || '';
  const getC = (id) => document.getElementById(id)?.checked ? '1' : '0';
  const getRadio = (name, fallback) => document.querySelector(`input[name="${name}"]:checked`)?.value || fallback;
  const body = {
    shipping_announcement_enabled:     getC('set-shipping_announcement_enabled'),
    shipping_announcement_type:        getV('set-shipping_announcement_type') || 'general',
    shipping_announcement_title:       getV('set-shipping_announcement_title'),
    shipping_announcement_body:        getV('set-shipping_announcement_body'),
    shipping_announcement_image_url:   getV('set-shipping_announcement_image_url'),
    shipping_announcement_button_text: getV('set-shipping_announcement_button_text') || '我知道了',
    shipping_announcement_button_action: getV('set-shipping_announcement_button_action') || 'close',
    shipping_announcement_button_url:  getV('set-shipping_announcement_button_url'),
    shipping_announcement_start_date:  getV('set-shipping_announcement_start_date'),
    shipping_announcement_end_date:    getV('set-shipping_announcement_end_date'),
    shipping_announcement_closable:    getC('set-shipping_announcement_closable'),
    shipping_announcement_display_mode:  getRadio('shipAnnounceDisplayMode', 'modal'),
    shipping_announcement_frequency:     getRadio('shipAnnounceFrequency', 'version'),
    shipping_announcement_version:     getV('set-shipping_announcement_version') || '1',
    shipping_announcement_auto_holiday: getC('set-shipping_announcement_auto_holiday'),
  };
  try {
    await apiFetch('/api/settings', { method:'PUT', headers:{'Content-Type':'application/json'},
      body: JSON.stringify(body) });
    showToast('✅ 冷藏宅配公告設定已儲存', 'success');
  } catch(e) { showToast('儲存失敗', 'error'); }
}

async function saveAdvancedLineSettings() {
  const sdm = parseInt(document.getElementById('set-same_day_preorder_minutes')?.value || 30) || 30;
  const ndh = parseInt(document.getElementById('set-next_day_preorder_hours')?.value || 2)  || 2;
  // Hotfix15 V3：顧客可提前預訂天數（0~60，預設14）
  let pdl = parseInt(document.getElementById('set-line_preorder_days_limit')?.value, 10);
  if (isNaN(pdl)) pdl = 14;
  pdl = Math.max(0, Math.min(60, pdl));
  const cwds = Array.from(document.querySelectorAll('.cwd-chk:checked')).map(cb => cb.value);
  const cdRaw = (document.getElementById('set-line_closed_dates_text')?.value || '').split('\n')
    .map(d => d.trim()).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d));
  try {
    await apiFetch('/api/settings', { method:'PUT', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({
        same_day_preorder_minutes: String(sdm),
        next_day_preorder_hours:   String(ndh),
        line_preorder_days_limit:  String(pdl),
        line_closed_weekdays:      JSON.stringify(cwds),
        line_closed_dates:         JSON.stringify(cdRaw),
      }) });
    showToast('✅ 預約設定已儲存', 'success');
    loadLineBizStatus();
  } catch(e) { showToast('儲存失敗', 'error'); }
}

async function setLineOrdering(enable) {
  const msg = enable
    ? '確定要開啟 LINE 點餐營業嗎？\n開啟後客人可以重新透過 LINE 下單。'
    : '確定要關閉 LINE 點餐營業嗎？\n關閉後客人將無法透過 LINE 下單，但現場 POS 不受影響。';
  if (!confirm(msg)) return;
  try {
    await apiFetch('/api/settings', { method:'PUT', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ line_ordering_enabled: enable ? '1' : '0' }) });
    showToast(enable ? '✅ LINE 點餐已開啟' : '🔴 LINE 點餐已關閉', 'success');
    loadLineBizStatus();
  } catch(e) { showToast('操作失敗', 'error'); }
}

// ═══════════════════════════════════════════════════════════
// 📅 營業行事曆 Business Calendar V2（特殊營業日 / 休假日期覆蓋層）
// ═══════════════════════════════════════════════════════════
let _businessCalendarCache = [];

// ── 今日狀態：🟢 正常營業 / 🟡 特殊營業 / 🔴 休假中（Hotfix16：改用 /api/line-shop 的 holiday_banner，
//    優先序 Business Calendar > 今日臨時休息 > 固定公休，與 LINE 前台 Banner 同一份資料來源）──
async function refreshTodayBusinessStatus() {
  const el = document.getElementById('businessCalendarTodayStatus');
  if (!el) return;
  el.textContent = '載入中…';
  try {
    const shopRes = await apiFetch('/api/line-shop').then(r => r.json());
    if (!shopRes.success) throw new Error(shopRes.message || '載入失敗');
    const d = shopRes.data;
    const banner = d.holiday_banner || { active: false };
    const cal = d.business_calendar_today || { matched: false };

    if (banner.active && banner.type === 'calendar') {
      const reasonTxt = banner.reason ? `：${escapeHtml(banner.reason)}` : '';
      el.innerHTML = `<span style="color:#e53935">🔴 目前休假中${reasonTxt}</span>`;
    } else if (banner.active && banner.type === 'today_closed') {
      el.innerHTML = '<span style="color:#e53935">🔴 今日臨時休息</span>';
    } else if (banner.active && banner.type === 'weekly') {
      el.innerHTML = '<span style="color:#e53935">🔴 今日固定公休</span>';
    } else if (cal.matched && cal.mode === 'custom_hours') {
      const parts = [];
      if (cal.takeout_enabled && cal.takeout_start_time)  parts.push(`外帶 ${cal.takeout_start_time}~${cal.takeout_end_time}`);
      if (cal.delivery_enabled && cal.delivery_start_time) parts.push(`外送 ${cal.delivery_start_time}~${cal.delivery_end_time}`);
      el.innerHTML = `<span style="color:#f9a825">🟡 今日特殊營業${parts.length ? '：' + parts.join('　') : ''}</span>`;
    } else if (cal.matched && cal.mode === 'open_all_day') {
      el.innerHTML = '<span style="color:#06C755">🟢 今日全天營業</span>';
    } else {
      el.innerHTML = '<span style="color:#06C755">🟢 今日正常營業</span>';
    }
  } catch(e) {
    el.innerHTML = '<span style="color:#e53935">狀態載入失敗</span>';
  } finally {
    renderTodaySummary();
  }
}

// ── 小工具：YYYY-MM-DD → YYYY/MM/DD ──────────────────────
function _bcFmtDate(d) { return (d || '').replaceAll('-', '/'); }
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
}

// ── 📋📅🧾 Hotfix16 BUG-007：今日營業摘要 / 下一次休假 / 預購摘要，
// 全部改用 /api/line-shop 回傳的 holiday_banner / business_calendar_today / takeout_status / delivery_status，
// 與 LINE 前台 Banner、商品 Badge、日期選單使用同一份後端判斷結果，不再各自重算，避免前後台顯示不一致。
const _WD_KEYS_ADMIN = ['sun','mon','tue','wed','thu','fri','sat'];
async function renderTodaySummary() {
  const statusEl   = document.getElementById('todaySummaryStatus');
  const hoursEl    = document.getElementById('todaySummaryHours');
  const holidayEl  = document.getElementById('nextHolidaySummary');
  const preorderEl = document.getElementById('preorderSummary');
  if (!statusEl) return; // 尚未渲染此頁籤

  // 2) 下一次休假：沿用 _businessCalendarCache（loadBusinessCalendar 已抓取，不額外呼叫 API）
  const todayStr0 = new Date().toISOString().slice(0,10);
  const nextClosed = (_businessCalendarCache || [])
    .filter(x => x.mode === 'closed' && x.end_date >= todayStr0)
    .sort((a,b) => a.start_date.localeCompare(b.start_date))[0];
  if (holidayEl) {
    if (nextClosed) {
      const range = nextClosed.start_date === nextClosed.end_date
        ? _bcFmtDate(nextClosed.start_date)
        : `${_bcFmtDate(nextClosed.start_date)}～${_bcFmtDate(nextClosed.end_date)}`;
      const resumeDate = _bcAddOneDay(nextClosed.end_date);
      holidayEl.innerHTML = [
        range,
        nextClosed.reason ? escapeHtml(nextClosed.reason) : '',
        `${_bcFmtDate(resumeDate)} 恢復營業`,
      ].filter(Boolean).join('<br>');
    } else {
      holidayEl.innerHTML = '目前沒有排定的休假';
    }
  }

  // 1) 今日狀態 + 3) 今日營業時間 + 4) 預購摘要：單一資料來源 = /api/line-shop
  //    （已依 Business Calendar > 今日臨時休息 > 固定公休 優先序算好 holiday_banner，前後台共用）
  try {
    const shopRes = await apiFetch('/api/line-shop').then(r => r.json());
    if (!shopRes.success) throw new Error(shopRes.message || '載入失敗');
    const d    = shopRes.data;
    const banner = d.holiday_banner || { active: false };
    const cal    = d.business_calendar_today || { matched: false };
    const ts     = d.takeout_status  || {};
    const ds2    = d.delivery_status || {};
    const closedTodayForOrdering = !!banner.active;

    if (banner.active && banner.type === 'calendar') {
      const range = banner.start_date === banner.end_date
        ? _bcFmtDate(banner.start_date)
        : `${_bcFmtDate(banner.start_date)}～${_bcFmtDate(banner.end_date)}`;
      statusEl.innerHTML = [
        '🔴 目前休假中',
        `休假：${range}`,
        banner.reason ? `原因：${escapeHtml(banner.reason)}` : '',
        `恢復：${_bcFmtDate(banner.resume_date)}`,
      ].filter(Boolean).join('<br>');
    } else if (banner.active && banner.type === 'today_closed') {
      statusEl.innerHTML = '🔴 今日臨時休息（可預訂其他營業日期）';
    } else if (banner.active && banner.type === 'weekly') {
      statusEl.innerHTML = '🔴 今日固定公休（可預訂其他營業日期）';
    } else if (cal.matched && cal.mode === 'custom_hours') {
      const parts = ['🟡 今日特殊營業'];
      if (cal.takeout_enabled && cal.takeout_start_time)  parts.push(`外帶：${cal.takeout_start_time}～${cal.takeout_end_time}`);
      if (cal.delivery_enabled && cal.delivery_start_time) parts.push(`外送：${cal.delivery_start_time}～${cal.delivery_end_time}`);
      statusEl.innerHTML = parts.join('<br>');
    } else if (cal.matched && cal.mode === 'open_all_day') {
      statusEl.innerHTML = '🟢 今日全天營業';
    } else {
      statusEl.innerHTML = '🟢 正常營業';
    }

    function modeHoursToday(enabledInCal, startT, endT) {
      if (closedTodayForOrdering) return '今日不開放';
      if (cal.matched && cal.mode === 'open_all_day') return '全天營業';
      if (cal.matched && cal.mode === 'custom_hours') {
        if (!enabledInCal) return '今日不開放';
        return (startT && endT) ? `${startT}～${endT}` : '全天營業';
      }
      return '依營業時間設定';
    }

    if (hoursEl) {
      const rows = [];
      rows.push(`外帶：${ts.enabled ? modeHoursToday(cal.takeout_enabled, cal.takeout_start_time, cal.takeout_end_time) : '功能未開啟'}`);
      rows.push(`外送：${ds2.enabled ? modeHoursToday(cal.delivery_enabled, cal.delivery_start_time, cal.delivery_end_time) : '功能未開啟'}`);
      rows.push(`今日是否可接單：${closedTodayForOrdering ? '否' : '是'}`);
      hoursEl.innerHTML = rows.join('<br>');
    }

    if (preorderEl) {
      let limit = parseInt(d.line_preorder_days_limit, 10);
      if (isNaN(limit)) limit = 14;
      limit = Math.max(0, Math.min(60, limit));
      const now = new Date();
      const endDate = new Date(now); endDate.setDate(endDate.getDate() + limit);
      const fmtShort = (dt) => `${dt.getMonth()+1}/${dt.getDate()}`;
      // 下一個可營業日：直接沿用後端 takeout_next_dates / delivery_next_dates（同一份掃描結果，不再重算）
      const nextDates = (d.takeout_next_dates && d.takeout_next_dates.length) ? d.takeout_next_dates
        : (d.delivery_next_dates || []);
      const nextBizDay = nextDates[0] || null;
      const rows = [
        `可提前預訂：${limit} 天`,
        `可預訂範圍：${fmtShort(now)}～${fmtShort(endDate)}`,
        `下一個可營業日：${nextBizDay ? _bcFmtDate(nextBizDay) : '無（範圍內皆休假）'}`,
      ];
      preorderEl.innerHTML = rows.join('<br>');
    }
  } catch(e) {
    if (hoursEl)    hoursEl.textContent = '載入失敗';
    if (preorderEl) preorderEl.textContent = '載入失敗';
  }
}
// YYYY-MM-DD + 1 天（供「下一次休假」計算恢復營業日）
function _bcAddOneDay(dateStr) {
  const [y,m,dd] = dateStr.split('-').map(Number);
  const d = new Date(y, m-1, dd); d.setDate(d.getDate()+1);
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}

// ── 列表載入 ──────────────────────────────────────────────
async function loadBusinessCalendar() {
  const listEl = document.getElementById('businessCalendarList');
  if (!listEl) return;
  listEl.textContent = '載入中…';
  try {
    const res  = await apiFetch('/api/settings/business-calendar');
    const json = await res.json();
    _businessCalendarCache = json.data || [];
    renderBusinessCalendar(_businessCalendarCache);
  } catch(e) {
    listEl.innerHTML = '<div style="color:#e53935;font-size:13px">載入失敗</div>';
  } finally {
    renderTodaySummary();
  }
}

// ── 列表渲染 ──────────────────────────────────────────────
function renderBusinessCalendar(list) {
  const listEl = document.getElementById('businessCalendarList');
  if (!listEl) return;
  if (!list || !list.length) {
    listEl.innerHTML = '<div style="color:var(--text-muted);font-size:13px">尚未設定任何特殊營業日</div>';
    return;
  }
  listEl.innerHTML = list.map(item => {
    const icon = item.mode === 'closed' ? '🔴' : (item.mode === 'custom_hours' ? '🟡' : '🟢');
    const dateRange = item.start_date === item.end_date
      ? _bcFmtDate(item.start_date)
      : `${_bcFmtDate(item.start_date)}～${_bcFmtDate(item.end_date)}`;

    let modeDetail = '';
    if (item.mode === 'closed') {
      modeDetail = '全天休息';
    } else if (item.mode === 'open_all_day') {
      modeDetail = '全天營業';
    } else {
      const lines = [];
      lines.push(item.takeout_enabled
        ? `外帶 ${escapeHtml(item.takeout_start_time)}～${escapeHtml(item.takeout_end_time)}`
        : '外帶：不開放');
      lines.push(item.delivery_enabled
        ? `外送 ${escapeHtml(item.delivery_start_time)}～${escapeHtml(item.delivery_end_time)}`
        : '外送：不開放');
      modeDetail = `特殊營業<br>${lines.join('<br>')}`;
    }

    const reasonLine = item.reason
      ? `<div style="font-size:13px;color:var(--text-secondary);margin:4px 0">${escapeHtml(item.reason)}</div>`
      : '';
    const showReasonLine = item.reason
      ? `<div style="font-size:12px;color:var(--text-muted)">顯示給客人：${item.show_reason ? '是' : '否'}</div>`
      : '';

    return `
      <div class="bc-item bc-${item.mode}" style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap">
        <div style="flex:1;min-width:200px">
          <div style="font-size:14px;font-weight:700">${icon} ${dateRange}</div>
          ${reasonLine}
          <div style="font-size:13px;color:var(--text-secondary);margin-top:4px">${modeDetail}</div>
          ${showReasonLine}
        </div>
        <div style="display:flex;gap:6px;flex-shrink:0">
          <button class="btn-secondary" style="padding:6px 12px;font-size:12px" onclick="editBusinessCalendar(${item.id})">編輯</button>
          <button class="btn-secondary" style="padding:6px 12px;font-size:12px;color:#e53935;border-color:#e53935" onclick="deleteBusinessCalendar(${item.id})">刪除</button>
        </div>
      </div>`;
  }).join('');
}

// ── 新增/編輯視窗：開啟 ───────────────────────────────────
function openBusinessCalendarForm(id) {
  const modal = document.getElementById('businessCalendarModal');
  const title = document.getElementById('businessCalendarModalTitle');
  const errEl = document.getElementById('bc-form-error');
  if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }

  const item = id ? _businessCalendarCache.find(x => x.id === id) : null;

  document.getElementById('bc-id').value = item ? item.id : '';
  document.getElementById('bc-start_date').value = item ? item.start_date : '';
  document.getElementById('bc-end_date').value   = item ? item.end_date   : '';
  document.querySelectorAll('input[name="bc-mode"]').forEach(r => { r.checked = (r.value === (item ? item.mode : 'closed')); });
  document.getElementById('bc-reason').value = item ? item.reason : '';
  document.getElementById('bc-show_reason').checked = item ? !!item.show_reason : true;
  document.getElementById('bc-takeout_enabled').checked  = item ? !!item.takeout_enabled  : true;
  document.getElementById('bc-delivery_enabled').checked = item ? !!item.delivery_enabled : true;
  document.getElementById('bc-takeout_start_time').value  = item ? item.takeout_start_time  : '';
  document.getElementById('bc-takeout_end_time').value    = item ? item.takeout_end_time    : '';
  document.getElementById('bc-delivery_start_time').value = item ? item.delivery_start_time : '';
  document.getElementById('bc-delivery_end_time').value   = item ? item.delivery_end_time   : '';

  if (title) title.textContent = item ? '編輯行事曆' : '＋新增行事曆';
  onBusinessCalendarModeChange();
  if (modal) modal.classList.add('open');
}

function editBusinessCalendar(id) { openBusinessCalendarForm(id); }

function closeBusinessCalendarForm() {
  const modal = document.getElementById('businessCalendarModal');
  if (modal) modal.classList.remove('open');
}

// ── 模式切換：closed 隱藏時間欄位／custom_hours 顯示／open_all_day 停用 ──
function onBusinessCalendarModeChange() {
  const mode = document.querySelector('input[name="bc-mode"]:checked')?.value || 'closed';
  const hoursSection = document.getElementById('bc-hours-section');
  const takeoutRow = document.getElementById('bc-takeout-time-row');
  const deliveryRow = document.getElementById('bc-delivery-time-row');
  const takeoutEnabled  = document.getElementById('bc-takeout_enabled')?.checked;
  const deliveryEnabled = document.getElementById('bc-delivery_enabled')?.checked;

  if (mode === 'closed') {
    if (hoursSection) hoursSection.style.display = 'none';
    return;
  }
  // custom_hours / open_all_day 都需要顯示外帶/外送開放開關
  if (hoursSection) hoursSection.style.display = 'block';

  const isCustom = mode === 'custom_hours';
  if (takeoutRow) takeoutRow.style.display = (isCustom && takeoutEnabled) ? 'flex' : 'none';
  if (deliveryRow) deliveryRow.style.display = (isCustom && deliveryEnabled) ? 'flex' : 'none';
  // open_all_day：時間輸入停用（不需要輸入，全天視為開放）
  ['bc-takeout_start_time','bc-takeout_end_time','bc-delivery_start_time','bc-delivery_end_time'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.disabled = !isCustom;
  });
}

// ── 儲存（新增/編輯共用）──────────────────────────────────
async function saveBusinessCalendar() {
  const errEl = document.getElementById('bc-form-error');
  const showErr = (msg) => { if (errEl) { errEl.textContent = msg; errEl.style.display = 'block'; } };
  if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }

  const id = document.getElementById('bc-id').value;
  const mode = document.querySelector('input[name="bc-mode"]:checked')?.value || 'closed';
  const startDate = document.getElementById('bc-start_date').value;
  const endDate   = document.getElementById('bc-end_date').value;

  if (!startDate || !endDate) return showErr('請填寫開始日期與結束日期');
  if (endDate < startDate) return showErr('結束日期不可早於開始日期');

  const payload = {
    start_date: startDate,
    end_date: endDate,
    mode,
    reason: document.getElementById('bc-reason').value.trim(),
    show_reason: document.getElementById('bc-show_reason').checked,
    takeout_enabled:  document.getElementById('bc-takeout_enabled').checked,
    delivery_enabled: document.getElementById('bc-delivery_enabled').checked,
    takeout_start_time: document.getElementById('bc-takeout_start_time').value,
    takeout_end_time:   document.getElementById('bc-takeout_end_time').value,
    delivery_start_time: document.getElementById('bc-delivery_start_time').value,
    delivery_end_time:   document.getElementById('bc-delivery_end_time').value,
  };

  try {
    const url = id ? `/api/settings/business-calendar/${id}` : '/api/settings/business-calendar';
    const res = await apiFetch(url, {
      method: id ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const json = await res.json();
    if (!json.success) return showErr(json.message || '儲存失敗');

    showToast(id ? '✅ 行事曆已更新' : '✅ 行事曆已新增', 'success');
    closeBusinessCalendarForm();
    loadBusinessCalendar();
    refreshTodayBusinessStatus();
  } catch(e) {
    showErr('儲存失敗：' + e.message);
  }
}

// ── 刪除 ──────────────────────────────────────────────────
async function deleteBusinessCalendar(id) {
  if (!confirm('確定要刪除這筆行事曆設定嗎？')) return;
  try {
    const res  = await apiFetch(`/api/settings/business-calendar/${id}`, { method: 'DELETE' });
    const json = await res.json();
    if (!json.success) return showToast(json.message || '刪除失敗', 'error');
    showToast('🗑️ 已刪除', 'success');
    loadBusinessCalendar();
    refreshTodayBusinessStatus();
  } catch(e) { showToast('刪除失敗', 'error'); }
}

async function setTodayClosed(closed) {
  const msg = closed
    ? '確定要設定今日臨時休息？\n今日 LINE 點餐將無法下單，隔日自動恢復。'
    : '確定要取消今日臨時休息？';
  if (!confirm(msg)) return;
  const todayStr = new Date().toISOString().slice(0,10);
  try {
    await apiFetch('/api/settings', { method:'PUT', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ line_today_closed: closed ? '1' : '0', line_today_closed_date: todayStr }) });
    showToast(closed ? '🌙 今日已設定臨時休息' : '✅ 已取消今日休息', 'success');
    loadLineBizStatus();
  } catch(e) { showToast('操作失敗', 'error'); }
}

async function setPickup(enable) {
  await apiFetch('/api/settings', { method:'PUT', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ pickup_enabled: enable ? '1' : '0' }) });
  showToast(enable ? '✅ 自取已開啟' : '❌ 自取已關閉', 'success');
  loadLineBizStatus();
}

async function setDelivery(enable) {
  await apiFetch('/api/settings', { method:'PUT', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ delivery_enabled: enable ? '1' : '0' }) });
  showToast(enable ? '✅ 外送已開啟' : '❌ 外送已關閉', 'success');
  loadLineBizStatus();
}

// fix18-10-hotfix22A（付款設定架構釐清）：「線上付款方式管理」— 統一管理 LINE 線上點餐
// 三個通路（外帶/外送/冷藏宅配）各自獨立的付款方式開關。
// 與「系統設定 → 付款方式管理」（實體 POS 現場結帳，payment_methods 資料表）、
// 「系統設定 → 金流 API」（LINE Pay/綠界/藍新等金流憑證）完全獨立，互不覆蓋、互不讀寫對方的資料。
const ONLINE_PAY_CODES  = ['cash', 'linepay', 'transfer', 'credit_card', 'platform'];
const ONLINE_PAY_LABEL  = { cash: '現金', linepay: 'LINE Pay', transfer: '轉帳', credit_card: '信用卡', platform: '平台付款' };
const ONLINE_PAY_PREFIX = { takeout: 'op-takeout', delivery: 'op-delivery', shipping: 'op-shipping' };
const ONLINE_PAY_KEY    = { takeout: 'takeout_payment_methods', delivery: 'delivery_payment_methods', shipping: 'shipping_payment_methods' };
const ONLINE_PAY_CHANNEL_LABEL = { takeout: '外帶', delivery: '外送', shipping: '冷藏宅配' };
// 外帶/外送舊版全域開關（Hotfix22A 之前唯一的設定來源）；僅作為「尚未設定新版陣列時」的顯示 fallback，
// 冷藏宅配從一開始就是獨立陣列設定，沒有對應的舊版全域開關可以 fallback。
const ONLINE_PAY_LEGACY_KEY = {
  cash: 'line_payment_cash_enabled', linepay: 'line_payment_linepay_enabled',
  transfer: 'line_payment_transfer_enabled', platform: 'line_payment_platform_enabled',
  credit_card: 'line_payment_credit_card_enabled',
};

// 填入「線上付款方式管理」15 個勾選框（3 通路 × 5 方式）
function _fillOnlinePaymentToggles(d) {
  ['takeout', 'delivery', 'shipping'].forEach(channel => {
    const prefix = ONLINE_PAY_PREFIX[channel];
    const raw = d[ONLINE_PAY_KEY[channel]];
    let codes = null;
    try { const arr = JSON.parse(raw || '[]'); if (Array.isArray(arr) && arr.length) codes = arr; } catch {}
    ONLINE_PAY_CODES.forEach(code => {
      const el = document.getElementById(`${prefix}-${code}`);
      if (!el) return;
      if (codes) el.checked = codes.includes(code);
      else if (channel !== 'shipping') el.checked = d[ONLINE_PAY_LEGACY_KEY[code]] === '1'; // 外帶/外送 fallback 顯示
      else el.checked = (code === 'cash' || code === 'transfer'); // 冷藏宅配預設值（與既有預設一致）
    });
  });
}

// 統一儲存「線上付款方式管理」— 一次寫入三個通路，逐一驗證至少勾選一種才送出
async function saveOnlinePaymentMethods() {
  const result = {};
  for (const channel of ['takeout', 'delivery', 'shipping']) {
    const prefix = ONLINE_PAY_PREFIX[channel];
    const codes = ONLINE_PAY_CODES.filter(code => document.getElementById(`${prefix}-${code}`)?.checked);
    if (!codes.length) {
      showToast(`「${ONLINE_PAY_CHANNEL_LABEL[channel]}」至少需要選擇一種付款方式`, 'error');
      return;
    }
    result[channel] = codes;
  }
  const body = {
    takeout_payment_methods:  JSON.stringify(result.takeout),
    delivery_payment_methods: JSON.stringify(result.delivery),
    shipping_payment_methods: JSON.stringify(result.shipping),
  };
  try {
    await apiFetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    showToast('✅ 線上付款方式管理已儲存', 'success');
  } catch (e) { showToast('儲存失敗', 'error'); }
}

const DAY_NAMES = { mon:'週一', tue:'週二', wed:'週三', thu:'週四', fri:'週五', sat:'週六', sun:'週日' };
const DAY_KEYS  = ['mon','tue','wed','thu','fri','sat','sun'];

function renderBizHoursGrid(hoursJsonStr) {
  const grid = document.getElementById('bizHoursGrid');
  if (!grid) return;
  let hours = {};
  try { hours = JSON.parse(hoursJsonStr || '{}'); } catch {}
  grid.innerHTML = DAY_KEYS.map(d => {
    const dh = hours[d] || { open:'09:00', close:'21:00', enabled: d !== 'sun' };
    return `<div style="background:#fff;padding:10px 12px;border-radius:8px;border:1px solid #ddd;box-sizing:border-box;min-width:0">
      <label style="display:flex;align-items:center;gap:6px;margin-bottom:8px;font-weight:700;color:#222;cursor:pointer">
        <input type="checkbox" id="bh-${d}-en" ${dh.enabled?'checked':''} onchange="saveBizHoursFromGrid()">
        <span>${DAY_NAMES[d]}</span>
      </label>
      <div style="display:flex;gap:4px;align-items:center;font-size:13px;flex-wrap:wrap">
        <input type="time" id="bh-${d}-open" value="${dh.open||'09:00'}" onchange="saveBizHoursFromGrid()" style="flex:1;min-width:80px;padding:4px 6px;border:1px solid #ccc;border-radius:4px;font-size:13px;color:#222;background:#fff;box-sizing:border-box">
        <span style="color:#555;flex-shrink:0">～</span>
        <input type="time" id="bh-${d}-close" value="${dh.close||'21:00'}" onchange="saveBizHoursFromGrid()" style="flex:1;min-width:80px;padding:4px 6px;border:1px solid #ccc;border-radius:4px;font-size:13px;color:#222;background:#fff;box-sizing:border-box">
      </div>
    </div>`;
  }).join('');
}

async function saveLineBizSettings() {
  const hours = {};
  DAY_KEYS.forEach(d => {
    const en    = document.getElementById(`bh-${d}-en`);
    const open  = document.getElementById(`bh-${d}-open`);
    const close = document.getElementById(`bh-${d}-close`);
    if (en) hours[d] = { enabled: en.checked, open: open?.value||'09:00', close: close?.value||'21:00' };
  });
  const bhe = document.getElementById('set-line_business_hours_enabled');
  try {
    await apiFetch('/api/settings', { method:'PUT', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({
        line_business_hours_enabled: bhe?.checked ? '1' : '0',
        line_business_hours: JSON.stringify(hours)
      })
    });
    showToast('✅ 營業時間已儲存', 'success');
  } catch(e) { showToast('儲存失敗', 'error'); }
}

async function saveBizHoursFromGrid() { /* 即時儲存，不需 Toast */ saveLineBizSettings().catch(()=>{}); }

// ═══════════════════════════════════════════════════════════
// LINE 接單與可售管理中心 v1 — Web 後台 JS
// ═══════════════════════════════════════════════════════════

// ── 外帶/外送每週營業時間 Grid ──────────────────────────
function renderModeHoursGrid(gridId, hoursJsonStr) {
  const grid = document.getElementById(gridId);
  if (!grid) return;
  let hours = {};
  try { hours = JSON.parse(hoursJsonStr || '{}'); } catch {}
  const mode = gridId.startsWith('takeout') ? 'takeout' : 'delivery';
  grid.innerHTML = DAY_KEYS.map(d => {
    const dh = hours[d] || { open:'11:00', close:'20:00', enabled: d !== 'sun' };
    return `<div style="background:#fff;padding:10px 12px;border-radius:8px;border:1px solid #ddd;box-sizing:border-box;min-width:0">
      <label style="display:flex;align-items:center;gap:6px;margin-bottom:8px;font-weight:700;color:#222;cursor:pointer">
        <input type="checkbox" id="${mode}-bh-${d}-en" ${dh.enabled?'checked':''} onchange="saveModeHoursFromGrid('${mode}')">
        <span>${DAY_NAMES[d]}</span>
      </label>
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
        <input type="time" id="${mode}-bh-${d}-open" value="${dh.open||'11:00'}" onchange="saveModeHoursFromGrid('${mode}')"
          style="width:130px;min-width:120px;padding:5px 8px;border:1px solid #ccc;border-radius:4px;font-size:13px;color:#222;background:#fff;box-sizing:border-box;flex-shrink:0">
        <span style="color:#555;flex-shrink:0;font-size:13px">～</span>
        <input type="time" id="${mode}-bh-${d}-close" value="${dh.close||'20:00'}" onchange="saveModeHoursFromGrid('${mode}')"
          style="width:130px;min-width:120px;padding:5px 8px;border:1px solid #ccc;border-radius:4px;font-size:13px;color:#222;background:#fff;box-sizing:border-box;flex-shrink:0">
      </div>
    </div>`;
  }).join('');
}

// ── 外帶/外送接單規則儲存 ─────────────────────────────
// ── fix18-06: 今日臨時截止時間輔助函式 ──────────────────────
function _renderTodayCutoffStatus(mode, cutoffTime, cutoffDate) {
  const statusEl = document.getElementById(mode + '-today-cutoff-status');
  const inputEl  = document.getElementById('set-' + mode + '_today_cutoff_time');
  if (!statusEl) return;

  const twNow = new Date(new Date().toLocaleString('en-US', {timeZone:'Asia/Taipei'}));
  const todayStr = twNow.getFullYear() + '-'
    + String(twNow.getMonth()+1).padStart(2,'0') + '-'
    + String(twNow.getDate()).padStart(2,'0');

  const isToday = cutoffTime && cutoffDate === todayStr;

  if (inputEl) inputEl.value = isToday ? cutoffTime : '';

  if (isToday) {
    statusEl.innerHTML = '<span style="color:#e65100;font-weight:600">⏰ 今日臨時截止：' + cutoffTime
      + '</span>（儲存時可修改，或點「✕ 取消今日限制」清除）';
  } else {
    statusEl.textContent = '尚未設定今日限制（每週固定營業時間生效）';
  }
}

async function cancelTodayCutoff(mode) {
  const m = mode === 'delivery' ? 'delivery' : 'takeout';
  // 清空輸入框
  const inputEl = document.getElementById('set-' + m + '_today_cutoff_time');
  if (inputEl) inputEl.value = '';
  // 儲存清空值
  try {
    await apiFetch('/api/settings', {
      method: 'PUT',
      headers: {'Content-Type':'application/json'},
      body: JSON.stringify({
        [m + '_today_cutoff_time']: '',
        [m + '_today_cutoff_date']: '',
      })
    });
    showToast('✅ 今日' + (m==='takeout'?'外帶':'外送') + '限制已取消，恢復固定營業時間', 'success');
    // 重新整理顯示
    if (typeof loadLineBizStatus === 'function') loadLineBizStatus();
  } catch(e) {
    showToast('取消失敗：' + e.message, 'error');
  }
}

async function saveTakeoutDeliveryRule(mode) {
  const m = mode === 'delivery' ? 'delivery' : 'takeout';
  const hours = {};
  DAY_KEYS.forEach(d => {
    const en    = document.getElementById(`${m}-bh-${d}-en`);
    const open  = document.getElementById(`${m}-bh-${d}-open`);
    const close = document.getElementById(`${m}-bh-${d}-close`);
    if (en) hours[d] = { enabled: en.checked, open: open?.value||'11:00', close: close?.value||'20:00' };
  });
  const enabled    = document.getElementById(`set-${m}_enabled`)?.checked ? '1' : '0';
  const cutoff     = document.getElementById(`set-${m}_cutoff_time`)?.value || '';
  const prep       = document.getElementById(`set-${m}_prep_minutes`)?.value || (m==='takeout'?'15':'30');
  const allowNext  = document.getElementById(`set-${m}_allow_next_day`)?.checked ? '1' : '0';
  // fix18-06: 讀取今日臨時截止時間
  const todayCutoffEl = document.getElementById(`set-${m}_today_cutoff_time`);
  const todayCutoffVal = todayCutoffEl ? todayCutoffEl.value.trim() : '';
  // 今天的台灣日期
  const _twToday = (() => {
    const _n = new Date(new Date().toLocaleString('en-US', {timeZone:'Asia/Taipei'}));
    return `${_n.getFullYear()}-${String(_n.getMonth()+1).padStart(2,'0')}-${String(_n.getDate()).padStart(2,'0')}`;
  })();

  const body = {
    [`${m}_enabled`]:              enabled,
    [`${m}_prep_minutes`]:         String(prep),
    [`${m}_allow_next_day`]:       allowNext,
    [`${m}_business_hours`]:       JSON.stringify(hours),
    // fix18-06: today cutoff — 有值時寫入今天日期，無值時清空
    [`${m}_today_cutoff_time`]:    todayCutoffVal,
    [`${m}_today_cutoff_date`]:    todayCutoffVal ? _twToday : '',
  };
  // 同步舊版 pickup_enabled / delivery_enabled
  if (m === 'takeout')   body.pickup_enabled   = enabled;
  if (m === 'delivery')  body.delivery_enabled = enabled;
  try {
    await apiFetch('/api/settings', { method:'PUT', headers:{'Content-Type':'application/json'},
      body: JSON.stringify(body) });
    showToast(`✅ ${m==='takeout'?'外帶':'外送'}設定已儲存`, 'success');
    loadLineBizStatus();
  } catch(e) { showToast('儲存失敗', 'error'); }
}

// ── R54.4／MBV2-HF1-C6.2 PREORDER_CUTOFF：預訂截止規則（依取餐日期決定最晚下單時間）──────────────
// 只寫入 <mode>_preorder_cutoff_* 三個設定；不修改既有訂單、購物車或顧客登記。後端另有格式與範圍驗證。
function _fillPreorderCutoffForm(mode, d) {
  const en = document.getElementById(`set-${mode}_preorder_cutoff_enabled`);
  const days = document.getElementById(`set-${mode}_preorder_cutoff_days_before`);
  const tm = document.getElementById(`set-${mode}_preorder_cutoff_time`);
  if (en) en.checked = d[`${mode}_preorder_cutoff_enabled`] === '1';
  if (days) days.value = d[`${mode}_preorder_cutoff_days_before`] != null ? d[`${mode}_preorder_cutoff_days_before`] : '';
  if (tm) tm.value = d[`${mode}_preorder_cutoff_time`] || '';
  renderPreorderCutoffPreview(mode);
}
function _pcTaipeiToday() {
  const n = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Taipei' }));
  return { y: n.getFullYear(), m: n.getMonth() + 1, d: n.getDate() };
}
// 預覽只是說明文字（以今天起的三個取餐日示範）；實際判斷一律在後端 utils/preorderCutoff.js
function renderPreorderCutoffPreview(mode) {
  const box = document.getElementById(`${mode}-preorder-cutoff-preview`);
  if (!box) return;
  const label = mode === 'delivery' ? '外送' : '外帶';
  const en = !!document.getElementById(`set-${mode}_preorder_cutoff_enabled`)?.checked;
  const daysRaw = String(document.getElementById(`set-${mode}_preorder_cutoff_days_before`)?.value ?? '').trim();
  const tm = String(document.getElementById(`set-${mode}_preorder_cutoff_time`)?.value || '').trim();
  const daysOk = /^\d{1,2}$/.test(daysRaw) && Number(daysRaw) <= 60;
  const tmOk = /^([01]\d|2[0-3]):([0-5]\d)$/.test(tm);
  if (!en) { box.innerHTML = `<span style="color:var(--text-muted)">目前未啟用：${label}維持原本的接單規則（今日截止、備餐時間、可預訂天數等）。</span>`; return; }
  if (!daysOk || !tmOk) { box.innerHTML = `<span style="color:#e53935">請填寫截止天數（0～60）與截止時間後再儲存。</span>`; return; }
  const n = Number(daysRaw);
  const t = _pcTaipeiToday();
  const WD = ['日', '一', '二', '三', '四', '五', '六'];
  const lines = [];
  for (let i = 1; i <= 3; i++) {
    const pick = new Date(Date.UTC(t.y, t.m - 1, t.d + i));
    const dl = new Date(Date.UTC(t.y, t.m - 1, t.d + i - n));
    const fmt = (x) => `${x.getUTCMonth() + 1}/${x.getUTCDate()}（${WD[x.getUTCDay()]}）`;
    lines.push(`選 <b>${fmt(pick)}</b> 取餐 → 最晚 <b>${fmt(dl)} ${tm}</b> 前完成下單`);
  }
  const rule = n === 0 ? `取餐當日 ${tm} 截止` : `取餐日前 ${n} 天 ${tm} 截止`;
  box.innerHTML = `<div style="font-weight:700;margin-bottom:4px">預覽（${label}｜${rule}；到達 ${tm}:00 起即不接受該日期的新訂單）</div>` + lines.join('<br>')
    + `<div style="color:var(--text-muted);margin-top:4px">實際可選日期仍受營業日、公休、行事曆、可預訂天數與商品額度限制。</div>`;
}
async function savePreorderCutoffRule(mode) {
  const m = mode === 'delivery' ? 'delivery' : 'takeout';
  const en = !!document.getElementById(`set-${m}_preorder_cutoff_enabled`)?.checked;
  const daysRaw = String(document.getElementById(`set-${m}_preorder_cutoff_days_before`)?.value ?? '').trim();
  const tm = String(document.getElementById(`set-${m}_preorder_cutoff_time`)?.value || '').trim();
  const body = { [`${m}_preorder_cutoff_enabled`]: en ? '1' : '0' };
  if (daysRaw !== '') body[`${m}_preorder_cutoff_days_before`] = daysRaw;
  if (tm !== '') body[`${m}_preorder_cutoff_time`] = tm;
  if (en && (daysRaw === '' || tm === '')) { showToast('啟用預訂截止規則時，請填寫截止天數與截止時間', 'error'); return; }
  try {
    const r = await apiFetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    let j = null;
    if (r && typeof r.json === 'function') { try { j = await r.json(); } catch { j = null; } } else j = (r && r.body) || null;
    if (!r || r.ok === false || !j || j.success === false) { showToast((j && j.message) || '儲存失敗', 'error'); return; }
    showToast(`✅ ${m === 'takeout' ? '外帶' : '外送'}預訂截止規則已儲存`, 'success');
    loadLineBizStatus();
  } catch (e) { showToast('儲存失敗' + (e && e.message ? '：' + e.message : ''), 'error'); }
}

async function saveModeHoursFromGrid(mode) {
  await saveTakeoutDeliveryRule(mode);
}

// ── LINE 商品設定 Modal：份數 UI ──────────────────────────
// BUG-001 FIX: 醒目開關取代 checkbox
function setQuotaEnabled(enabled) {
  const hiddenInput = document.getElementById('lineQuotaEnabled');
  if (hiddenInput) hiddenInput.value = enabled ? '1' : '0';
  const btnOn  = document.getElementById('btnQuotaEnable');
  const btnOff = document.getElementById('btnQuotaDisable');
  if (btnOn) {
    if (enabled) {
      btnOn.style.background  = '#06C755'; btnOn.style.color = '#fff'; btnOn.style.borderColor = '#06C755';
    } else {
      btnOn.style.background  = '#f5f5f5'; btnOn.style.color = '#888'; btnOn.style.borderColor = '#ddd';
    }
  }
  if (btnOff) {
    if (!enabled) {
      btnOff.style.background  = '#374151'; btnOff.style.color = '#f9fafb'; btnOff.style.borderColor = '#6b7280';
    } else {
      btnOff.style.background  = '#f5f5f5'; btnOff.style.color = '#888'; btnOff.style.borderColor = '#ddd';
    }
  }
  const fields = document.getElementById('lineQuotaFields');
  if (fields) fields.style.display = enabled ? 'block' : 'none';
}

// 相容舊呼叫
function toggleLineQuotaFields() {
  const v = document.getElementById('lineQuotaEnabled')?.value;
  setQuotaEnabled(v === '1');
}

function updateLineQuotaStatusBar(daily, sold, low, high) {
  const bar = document.getElementById('lineQuotaStatusBar');
  if (!bar) return;
  const remaining = Math.max(0, daily - sold);
  const dEl = document.getElementById('qs-daily');
  const sEl = document.getElementById('qs-sold');
  const rEl = document.getElementById('qs-remaining');
  if (dEl) dEl.textContent = daily;
  if (sEl) sEl.textContent = sold;
  if (rEl) { rEl.textContent = remaining; rEl.style.color = remaining <= 0 ? '#ff6b6b' : remaining <= low ? '#fbbf24' : '#4ade80'; }
  const badge = document.getElementById('qs-status-badge');
  if (badge) {
    if (remaining <= 0)        badge.innerHTML = '<span style="background:#7f1d1d;color:#fca5a5;padding:4px 10px;border-radius:10px;font-size:12px;font-weight:700">今日售完</span>';
    else if (remaining <= low) badge.innerHTML = '<span style="background:#7c2d12;color:#fdba74;padding:4px 10px;border-radius:10px;font-size:12px;font-weight:700">即將售完</span>';
    else if (remaining >= high)badge.innerHTML = '<span style="background:#14532d;color:#86efac;padding:4px 10px;border-radius:10px;font-size:12px;font-weight:700">供應充足</span>';
    else                        badge.innerHTML = '<span style="background:#1e3a5f;color:#93c5fd;padding:4px 10px;border-radius:10px;font-size:12px;font-weight:700">販售中</span>';
  }
  bar.style.display = 'block';
}

async function resetLineQuotaSold() {
  const id = document.getElementById('lineSettingsProductId')?.value;
  if (!id) return;
  if (!confirm('確定要重置此商品今日 LINE 已售份數為 0？')) return;
  try {
    const res = await apiFetch(`/api/products/${id}/line-settings`, {
      method: 'PATCH', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ line_quota_sold: 0 })
    });
    const json = await res.json();
    if (json.success) {
      document.getElementById('lineQuotaSold').value = 0;
      const daily = Number(document.getElementById('lineQuotaDaily')?.value || 0);
      const low   = Number(document.getElementById('lineQuotaLowThreshold')?.value || 2);
      const high  = Number(document.getElementById('lineQuotaHighThreshold')?.value || 10);
      updateLineQuotaStatusBar(daily, 0, low, high);
      showToast('✅ LINE 已售份數已重置', 'success');
    }
  } catch { showToast('重置失敗', 'error'); }
}


// ═══════════════════════════════════════════════════════════
// LINE 預購管理 (FEATURE-001)
// ═══════════════════════════════════════════════════════════

let _lpAllOrders = [];  // 全部預購訂單快取
let _lpFilter = 'all';  // today | tomorrow | week | all | custom
// fix18-10-hotfix20：LINE 訂單處理中心通路 Tab 狀態（'' = 全部 | 'takeout' | 'delivery' | 'shipping'）
let _lpModeFilter = '';

// ── hotfix22-C：統一正規化函式 ──────────────────────────────────
// 目的：外帶/外送（來自 /api/orders）與冷藏宅配（來自 /api/line-shipping/admin/orders）
// 兩邊欄位名稱、狀態機都不一樣，過去「全部」「共 N 筆」「統計卡」各自用不同資料源計算，
// 才會出現「全部看不到宅配」「宅配 Tab 顯示共 0 筆」等不一致。
// 統一轉換成同一份共用格式後，後面所有 filter／summary／render 都只吃這份正規化後的資料，
// 不再各自為政。不修改 loadLinePreorders() / loadShippingOrders() 既有的資料載入邏輯。
function normalizePreorder(o, source) {
  if (source === 'shipping') {
    let items = [];
    try { items = typeof o.items === 'string' ? JSON.parse(o.items || '[]') : (o.items || []); } catch {}
    const arrivalDisplay = (o.shipping_arrival_type === 'date' && o.shipping_arrival_date)
      ? o.shipping_arrival_date.replace(/-/g, '/')
      : '最快出貨';
    return {
      id: o.id || o.uuid || o.order_number,
      order_no: o.order_number,
      created_at: o.created_at || '',
      fulfillment_type: 'shipping',
      order_source: o.order_source || 'line_shipping',
      customer_name: o.shipping_recipient_name || o.customer_name || '',
      phone: o.shipping_phone || o.customer_phone || '',
      items,
      subtotal: Number(o.subtotal || 0),
      shipping_fee: Number(o.shipping_fee || 0),
      delivery_fee: 0,
      coupon_code: o.coupon_code || '',
      discount_amount: Number(o.discount_amount || 0),
      total: Number(o.total || 0),
      payment_method: o.payment_method || '',
      payment_status: o.payment_status || 'pending',
      payment_display: o.payment_display || null,
      order_status: o.shipping_status || 'pending',
      logistics_status: o.shipping_status || 'pending',
      note: o.shipping_note || o.note || '',
      pickup_display: arrivalDisplay,
      __raw: o,
    };
  }
  // source === 'line'（外帶/外送；loadLinePreorders() 已先補上 preorderDate/preorderTime）
  let items = o.items;
  if (typeof items === 'string') { try { items = JSON.parse(items || '[]'); } catch { items = []; } }
  return {
    id: o.id || o.uuid || o.order_number,
    order_no: o.order_number,
    created_at: o.created_at || '',
    fulfillment_type: o.order_mode || 'takeout',
    order_source: o.source || 'line',
    customer_name: o.customer_name || '',
    phone: o.customer_phone || '',
    items: items || [],
    subtotal: Number(o.subtotal ?? o.total ?? 0),
    shipping_fee: 0,
    delivery_fee: Number(o.delivery_fee || 0),
    coupon_code: o.coupon_code || '',
    discount_amount: Number(o.discount_amount || 0),
    total: Number(o.total || 0),
    payment_method: o.payment_method || '',
    payment_status: o.payment_status || '',
    payment_display: o.payment_display || null,
    order_status: o.order_status || o.status || 'pending',
    logistics_status: '',
    note: o.note || '',
    pickup_display: o.preorderDate ? `${o.preorderDate.replace(/-/g, '/')} ${o.preorderTime || ''}` : (o.pickup_time || '盡快'),
    __raw: o,
  };
}

// ── 通路 Tab 切換：全部／外帶／外送／冷藏宅配 ──────────────
function lpSetModeFilter(mode) {
  _lpModeFilter = mode;
  const map = { '':'lpm-mode-all', takeout:'lpm-mode-takeout', delivery:'lpm-mode-delivery', shipping:'lpm-mode-shipping' };
  Object.values(map).forEach(id => {
    const btn = document.getElementById(id);
    if (btn) { btn.style.background = ''; btn.style.color = ''; }
  });
  const activeBtn = document.getElementById(map[mode] ?? 'lpm-mode-all');
  if (activeBtn) { activeBtn.style.background = 'var(--accent,#3b82f6)'; activeBtn.style.color = '#fff'; }

  const preorderPanel = document.getElementById('lp-preorder-panel');
  const shippingPanel = document.getElementById('lp-shipping-panel');
  const statusFilterWrap = document.getElementById('lp-status-filter-wrap');
  const isShipping = mode === 'shipping';
  if (preorderPanel) preorderPanel.style.display = isShipping ? 'none' : 'block';
  if (shippingPanel) shippingPanel.style.display = isShipping ? 'block' : 'none';
  if (statusFilterWrap) statusFilterWrap.style.display = isShipping ? 'none' : 'flex';

  if (isShipping) {
    loadShippingOrders();
  } else {
    renderLinePreordersTable();
  }
}

// ── 進入「LINE 預購管理」頁時呼叫：依目前通路 Tab 狀態初始化顯示並載入資料 ──
function initLinePreordersPage() {
  const map = { '':'lpm-mode-all', takeout:'lpm-mode-takeout', delivery:'lpm-mode-delivery', shipping:'lpm-mode-shipping' };
  Object.values(map).forEach(id => {
    const btn = document.getElementById(id);
    if (btn) { btn.style.background = ''; btn.style.color = ''; }
  });
  const activeBtn = document.getElementById(map[_lpModeFilter] ?? 'lpm-mode-all');
  if (activeBtn) { activeBtn.style.background = 'var(--accent,#3b82f6)'; activeBtn.style.color = '#fff'; }

  const isShipping = _lpModeFilter === 'shipping';
  const preorderPanel = document.getElementById('lp-preorder-panel');
  const shippingPanel = document.getElementById('lp-shipping-panel');
  const statusFilterWrap = document.getElementById('lp-status-filter-wrap');
  if (preorderPanel) preorderPanel.style.display = isShipping ? 'none' : 'block';
  if (shippingPanel) shippingPanel.style.display = isShipping ? 'block' : 'none';
  if (statusFilterWrap) statusFilterWrap.style.display = isShipping ? 'none' : 'flex';

  if (isShipping) loadShippingOrders();
  loadLinePreorders(); // 預先載入一般預購資料，切回全部/外帶/外送時可立即顯示
}


// ── 日期工具 ──────────────────────────────────────────────
function twTodayStr() {
  const d = new Date(new Date().toLocaleString('en-US', {timeZone:'Asia/Taipei'}));
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}
function twDateAdd(base, n) {
  const d = new Date(base + 'T00:00:00+08:00'); d.setDate(d.getDate()+n);
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}

// fix18-10-hotfix21：計算目前 LINE 預購管理篩選條件對應的日期區間（新增「單日」）
function getLpDateRange() {
  const today = twTodayStr();
  let dateFrom, dateTo;
  if (_lpFilter === 'today') {
    dateFrom = dateTo = today;
  } else if (_lpFilter === 'tomorrow') {
    dateFrom = dateTo = twDateAdd(today, 1);
  } else if (_lpFilter === 'week') {
    dateFrom = today; dateTo = twDateAdd(today, 7);
  } else if (_lpFilter === 'single') {
    const d = document.getElementById('lp-date-single')?.value || today;
    dateFrom = dateTo = d;
  } else if (_lpFilter === 'custom') {
    dateFrom = document.getElementById('lp-date-from')?.value || today;
    dateTo   = document.getElementById('lp-date-to')?.value   || today;
  } else {
    // all: 今天起往後 30 天，加上今天以前 7 天（含今日預購）
    dateFrom = twDateAdd(today, -7);
    dateTo   = twDateAdd(today, 30);
  }
  return { dateFrom, dateTo };
}

// ── 篩選條件切換 ──────────────────────────────────────────
function lpSetFilter(type) {
  _lpFilter = type;
  document.querySelectorAll('[id^="lpf-"]').forEach(b => {
    b.style.background = ''; b.style.color = '';
  });
  const activeBtn = document.getElementById('lpf-' + type);
  if (activeBtn) { activeBtn.style.background = 'var(--accent,#3b82f6)'; activeBtn.style.color = '#fff'; }
  // fix18-10-hotfix21：單日模式顯示日期選擇器，不可與區間查詢混用
  const singleWrap = document.getElementById('lp-single-date-wrap');
  if (singleWrap) singleWrap.style.display = type === 'single' ? 'flex' : 'none';
  if (type === 'single') {
    const el = document.getElementById('lp-date-single');
    if (el && !el.value) el.value = twTodayStr();
  }
  loadLinePreorders();
}

// ── 載入預購訂單 ──────────────────────────────────────────
async function loadLinePreorders() {
  const tbody = document.getElementById('lp-tbody');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="11" style="text-align:center;padding:30px;color:var(--text-muted,#64748b)">載入中…</td></tr>';

  // fix18-10-hotfix21：日期區間邏輯改用共用函式（新增「單日」）
  const { dateFrom, dateTo } = getLpDateRange();

  try {
    // 用 LINE 訂單 API，依建立日期抓取
    const res  = await apiFetch(`/api/orders?date_from=${dateFrom}&date_to=${dateTo}&source=line`);
    const json = await res.json();
    // fix18-10-hotfix20：冷藏宅配訂單改由獨立面板（lp-shipping-panel／loadShippingOrders）處理，
    // 一般預購表格（全部／外帶／外送）不再混入 order_mode==='shipping' 的資料列，避免欄位不對應。
    let orders = (json.success ? json.data : []).filter(o => o.source === 'line' && o.order_mode !== 'shipping');

    // 判斷是否為預購單：pickup_time 包含日期（格式 YYYY-MM-DD HH:MM）或日期 > 建立日期
    orders = orders.map(o => {
      const pt = o.pickup_time || '';
      let preorderDate = null, preorderTime = pt;
      if (/^\d{4}-\d{2}-\d{2}\s/.test(pt)) {
        // 新格式：YYYY-MM-DD HH:MM
        preorderDate = pt.slice(0, 10);
        preorderTime = pt.slice(11);
      } else if (o.created_at) {
        // 舊格式：只有時間，用建立日期
        preorderDate = o.created_at.slice(0, 10);
      }
      const isPreorder = preorderDate && preorderDate > (o.created_at || '').slice(0, 10);
      return { ...o, preorderDate, preorderTime, isPreorder };
    });

    _lpAllOrders = orders;
    // fix18-10-hotfix21：同步載入同一日期區間的冷藏宅配訂單，供「全部」／「冷藏宅配」模式合併統計
    await loadShippingOrders();
    renderLinePreordersTable();
  } catch(e) {
    if (tbody) tbody.innerHTML = `<tr><td colspan="11" style="text-align:center;padding:30px;color:#ef4444">載入失敗：${escHtml(e.message)}</td></tr>`;
  }
}

// fix18-10-hotfix21：統一狀態分類（待確認/已接單/處理中/已出貨/已送達/已完成/已取消）
// hotfix22-C：改吃 normalizePreorder() 正規化後的欄位（fulfillment_type / logistics_status / order_status），
// 外帶/外送與冷藏宅配用同一支函式判斷，不再各自維護一套邏輯。
const LP_BUCKET_LABEL = { confirm:'待確認', accepted:'已接單', processing:'處理中', shipped:'已出貨', delivered:'已送達', done:'已完成', cancel:'已取消' };
function lpBucketOf(n) {
  if (n.fulfillment_type === 'shipping') {
    const s = n.logistics_status || 'pending';
    return ({ pending:'confirm', accepted:'accepted', packing:'processing', shipped:'shipped', delivered:'delivered', completed:'done', cancelled:'cancel' })[s] || 'confirm';
  }
  const s = n.order_status || 'pending';
  return ({
    pending:'confirm', pending_accept:'confirm', accepted:'accepted',
    preparing:'processing', ready:'processing', delivering:'processing',
    completed:'done', picked_up:'done', delivered:'done',
    cancelled:'cancel', canceled:'cancel', void:'cancel', voided:'cancel',
    invalid:'cancel', expired:'cancel', failed:'cancel', payment_failed:'cancel',
  })[s] || 'confirm';
}

// ── 渲染預購表格 ──────────────────────────────────────────
// hotfix22-C ROOT CAUSE FIX：過去表格資料（orders，來自 _lpAllOrders，設計上永遠不含
// shipping）與統計資料（statOrders，另外merge了 _shippingOrdersCache）是兩份不同的陣列，
// 「共 N 筆」badge 卻誤用了表格用的 orders.length，導致：
//   1. 切到「冷藏宅配」Tab 時，orders 仍是空的外帶/外送陣列 → 顯示「共 0 筆」
//   2. 切到「全部」Tab 時，表格（lp-tbody）本來就設計成不放宅配列 → 看不到宅配訂單
// 修法：改用 normalizePreorder() 統一正規化外帶/外送與冷藏宅配資料，合併成同一份陣列，
// 之後的 modeFilter／statusFilter／表格列／badge／統計卡全部只讀這同一份資料。
function renderLinePreordersTable() {
  const tbody = document.getElementById('lp-tbody');
  if (!tbody) return;

  const modeFilter   = _lpModeFilter || '';
  const statusFilter = document.getElementById('lp-filter-status')?.value || '';

  const normTakeoutDelivery = _lpAllOrders.map(o => normalizePreorder(o, 'line'));
  const normShipping        = (_shippingOrdersCache || []).map(o => normalizePreorder(o, 'shipping'));

  // 依通路 Tab 決定這個畫面應該看到哪些正規化後的訂單
  // 全部 = 外帶 + 外送 + 冷藏宅配；外帶／外送＝只算該通路；冷藏宅配＝只算冷藏宅配
  let modeScoped;
  if (modeFilter === 'takeout' || modeFilter === 'delivery') {
    modeScoped = normTakeoutDelivery.filter(n => n.fulfillment_type === modeFilter);
  } else if (modeFilter === 'shipping') {
    modeScoped = normShipping;
  } else {
    modeScoped = [...normTakeoutDelivery, ...normShipping];
  }

  // 狀態篩選：套用在同一份正規化資料上（外帶/外送/冷藏宅配共用同一套 lpBucketOf 分類）
  const filteredAll = statusFilter ? modeScoped.filter(n => lpBucketOf(n) === statusFilter) : modeScoped;

  // ── 統計規則 ──────────────────────────────────────────────
  // 共 N 筆（badge）：目前篩選後的實際筆數，與表格實際顯示的列數一致（含已取消）
  // 預購筆數／預購金額：目前篩選後、排除已取消訂單
  // 待處理：pending/confirmed 等尚未完成（排除 done 與 cancel）
  const nonCancelled = filteredAll.filter(n => lpBucketOf(n) !== 'cancel');
  const countTotal   = nonCancelled.length;
  const pendingCount = filteredAll.filter(n => { const b = lpBucketOf(n); return b !== 'done' && b !== 'cancel'; }).length;
  const revenue      = nonCancelled.reduce((s, n) => s + Number(n.total || 0), 0);

  const setStat = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  setStat('lp-stat-total',   countTotal);
  setStat('lp-stat-pending', pendingCount);
  setStat('lp-stat-revenue', 'NT$' + revenue.toLocaleString());
  const badge = document.getElementById('lp-count-badge');
  if (badge) badge.textContent = `共 ${filteredAll.length} 筆`;

  if (!filteredAll.length) {
    tbody.innerHTML = '<tr><td colspan="11" style="text-align:center;padding:40px;color:var(--text-muted,#64748b)">此條件下無預購訂單</td></tr>';
    return;
  }

  const STATUS_CLS   = {confirm:'status-new',accepted:'status-preparing',processing:'status-preparing',shipped:'status-preparing',delivered:'status-preparing',done:'status-completed',cancel:'status-void'};
  const MODE_LABEL   = {takeout:'🛍️ 外帶', delivery:'🛵 外送', shipping:'📦 宅配', dine_in:'🍽️ 內用'};
  const PAY_LABEL    = {cash:'現金',linepay:'LINE Pay',transfer:'轉帳',platform:'平台',credit_card:'信用卡'};
  const tdS = 'padding:8px 8px;border-bottom:1px solid var(--border,#334155);vertical-align:middle';

  // Hotfix16 BUG-001：訂單建立時間與預約取餐時間必須分離顯示，列表一律用 created_at 排序（新到舊）
  const today = twTodayStr();
  const rows = [...filteredAll].sort((a, b) => {
    const ca = a.created_at || '', cb = b.created_at || '';
    return ca < cb ? 1 : ca > cb ? -1 : 0;
  });

  tbody.innerHTML = rows.map(n => {
    const bucket  = lpBucketOf(n);
    const stCls   = STATUS_CLS[bucket]   || 'status-completed';
    const stLabel = LP_BUCKET_LABEL[bucket] || bucket;
    const itemStr = (n.items || []).map(i => `${i.name}×${i.qty}`).join('、');
    const phone   = String(n.phone || '');
    const phoneMasked = phone.length > 4 ? phone.slice(0,3)+'****'+phone.slice(-3) : phone;
    const isShip  = n.fulfillment_type === 'shipping';
    const isToday = !isShip && n.__raw?.preorderDate === today;
    const preorderBadge = isShip ? '' : (isToday
      ? '<span style="background:#3b82f6;color:#fff;font-size:10px;padding:2px 6px;border-radius:8px;font-weight:700">今日單</span>'
      : '<span style="background:#7c3aed;color:#fff;font-size:10px;padding:2px 6px;border-radius:8px;font-weight:700">預購單</span>');
    // 建立時間：客人實際送出訂單的時間（created_at），與預約取餐時間完全分離顯示
    const createdDisplay = n.created_at ? n.created_at.slice(0,16).replace('-','/').replace('-','/') : '—';

    // hotfix22-C：冷藏宅配的狀態機（pending→accepted→packing→shipped→delivered→completed／cancelled）
    // 與外帶/外送不同，因此「接單／取消」按鈕改呼叫既有的 updateShippingStatus()（routes/line-shipping.js
    // 專屬端點），不會誤用 lpUpdateStatus()（呼叫 /api/line-orders/online，不支援宅配訂單）。
    // 「詳情」則導去既有的📦冷藏宅配管理分頁查看完整宅配資訊（地址／物流公司／單號等），
    // 不強行把宅配細節塞進外帶/外送用的詳情彈窗，避免欄位不對應。
    const acceptBtn = bucket === 'confirm'
      ? (isShip
          ? `<button style="padding:4px 8px;font-size:11px;background:#06C755;border:none;border-radius:5px;color:#fff;cursor:pointer" onclick="updateShippingStatus('${n.order_no}','accepted')">✅ 接單</button>`
          : `<button style="padding:4px 8px;font-size:11px;background:#06C755;border:none;border-radius:5px;color:#fff;cursor:pointer" onclick="lpUpdateStatus('${n.id}','${n.order_no}','accepted')">✅ 接單</button>`)
      : '';
    const cancelBtn = (bucket === 'confirm' || bucket === 'accepted' || bucket === 'processing')
      ? (isShip
          ? `<button style="padding:4px 8px;font-size:11px;background:#e53935;border:none;border-radius:5px;color:#fff;cursor:pointer" onclick="updateShippingStatus('${n.order_no}','cancelled')">❌ 取消</button>`
          : `<button style="padding:4px 8px;font-size:11px;background:#e53935;border:none;border-radius:5px;color:#fff;cursor:pointer" onclick="lpUpdateStatus('${n.id}','${n.order_no}','cancelled')">❌ 取消</button>`)
      : '';
    const detailBtn = isShip
      ? `<button style="padding:4px 8px;font-size:11px;background:var(--bg-base,#0f172a);border:1px solid var(--border,#334155);border-radius:5px;color:var(--text-secondary,#94a3b8);cursor:pointer" onclick="lpSetModeFilter('shipping')">📦 前往宅配管理</button>`
      : `<button style="padding:4px 8px;font-size:11px;background:var(--bg-base,#0f172a);border:1px solid var(--border,#334155);border-radius:5px;color:var(--text-secondary,#94a3b8);cursor:pointer" onclick="showOrderDetail('${n.id}')">📋 詳情</button>`;

    return `<tr style="background:var(--bg-card,#1e293b)">
      <td style="${tdS}">
        <div style="font-size:12px;font-weight:600;color:var(--text-primary,#f1f5f9)">${escHtml(n.order_no)}</div>
        <div style="margin-top:3px">${preorderBadge}</div>
        <div style="font-size:10px;color:var(--text-muted,#64748b);margin-top:2px">建立時間：${createdDisplay}</div>
      </td>
      <td style="${tdS};text-align:center">
        <div style="font-size:9px;color:var(--text-muted,#64748b);margin-bottom:2px">${isShip ? '希望到貨' : '預約取餐'}</div>
        <div style="font-size:13px;font-weight:700;color:${isShip ? '#f59e0b' : (isToday?'#3b82f6':'#a78bfa')}">${escHtml(n.pickup_display)}</div>
      </td>
      <td style="${tdS}">${escHtml(n.customer_name||'—')}</td>
      <td style="${tdS};text-align:center;font-size:12px">${escHtml(phoneMasked)}</td>
      <td style="${tdS};text-align:center">${MODE_LABEL[n.fulfillment_type]||n.fulfillment_type||'—'}</td>
      <td style="${tdS};max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escHtml(itemStr)}">${escHtml(itemStr||'—')}</td>
      <td style="${tdS};text-align:center">
        <div style="font-weight:700;color:#f5a623">$${n.total||0}</div>
        ${(isShip || n.discount_amount > 0) ? `<div style="font-size:9px;color:var(--text-muted,#64748b);margin-top:2px">小計$${n.subtotal||0}${n.discount_amount>0?` <span style="color:#06C755">-$${n.discount_amount}</span>`:''}${isShip?` +運費$${n.shipping_fee||0}`:''}</div>` : ''}
      </td>
      <td style="${tdS};text-align:center;font-size:11px">
        ${PAY_LABEL[n.payment_method]||n.payment_method||'—'}
        ${n.payment_display ? `<div style="margin-top:2px">${c54PayBadge(n)}</div>` : n.payment_status ? `<div style="font-size:9px;color:${n.payment_status==='paid'?'#06C755':'var(--text-muted,#64748b)'}">${n.payment_status==='paid'?'✅ 已付款':(n.payment_status==='pending'?'待付款':escHtml(n.payment_status))}</div>` : ''}
      </td>
      <td style="${tdS};font-size:11px;color:var(--text-muted,#64748b)">${escHtml(n.note||'')}</td>
      <td style="${tdS};text-align:center">
        <span class="order-status ${stCls}" style="font-size:11px">${stLabel}</span>
      </td>
      <td style="${tdS};text-align:center">
        <div style="display:flex;gap:4px;justify-content:center;flex-wrap:wrap">
          ${detailBtn}
          ${acceptBtn}
          ${cancelBtn}
        </div>
      </td>
    </tr>`;
  }).join('');
}

// ── 快速更新預購訂單狀態 ──────────────────────────────────
async function lpUpdateStatus(id, orderNo, newStatus) {
  const label = {accepted:'接受',cancelled:'取消'}[newStatus]||newStatus;
  if (!confirm(`確定要${label}訂單 ${orderNo} 嗎？`)) return;
  try {
    const res  = await apiFetch(`/api/line-orders/online/${encodeURIComponent(orderNo)}/status`, {
      method: 'PATCH', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ status: newStatus })
    });
    const json = await res.json();
    if (json.success) {
      showToast(`✅ 訂單狀態已更新為：${newStatus}`, 'success');
      loadLinePreorders();
    } else {
      showToast(json.message || '更新失敗', 'error');
    }
  } catch(e) { showToast('網路錯誤', 'error'); }
}

// ═══════════════════════════════════════════════════════════
// LINE 商品管理總表 (v1)
// ═══════════════════════════════════════════════════════════

let _lpmProducts = [];    // 全部商品快取
let _lpmEditing  = {};    // 正在編輯的列 { [id]: {daily,sold,low,high,start,end} }

// ── 顯示/隱藏 LINE 商品管理入口 ──────────────────────────
function initLineProductsNav() {
  const hasLine = hasFeature && hasFeature('line_order');
  const navBtn     = document.getElementById('nav-btn-line_products');
  const preNavBtn  = document.getElementById('nav-btn-line_preorders');
  const toolBtn    = document.getElementById('btnLineProductsMgr');
  if (navBtn)     navBtn.style.display     = hasLine ? '' : 'none';
  if (preNavBtn)  preNavBtn.style.display  = hasLine ? '' : 'none';
  if (toolBtn)    toolBtn.style.display    = hasLine ? '' : 'none';
}

// R54.4／MBV2-HF1-C1：表頭欄數單一來源（今日販售／預購數量共用主表 14 欄；
// 冷藏宅配表 12 欄，含新增的「商品／LINE 販售」欄）。載入中、空資料、錯誤列一律使用。
const LPM_MAIN_COLS = 14;
const LPM_SHIP_COLS = 12;
function _lpmStateRow(cols, text, color) {
  return `<tr><td colspan="${cols}" style="text-align:center;padding:40px;color:${color || 'var(--text-muted,#64748b)'}">${text}</td></tr>`;
}
// 依目前分頁重新渲染（冷藏宅配分頁必須更新宅配表，不能只更新隱藏的主表）
function lpmRenderActiveTab() {
  if (_lpmTab === 'demand') { loadDemandAdminTab(); return; } // R54.4／MBV2-HF1-C3
  if (_lpmTab === 'shipping') renderLpmShippingTable(_lpmProducts);
  else renderLpmTable(_lpmProducts);
}
function _isLineProductsPageActive() {
  const pg = document.getElementById('page-line_products');
  return !!(pg && pg.classList.contains('active'));
}

// ── 載入 LINE 商品管理頁 ──────────────────────────────────
async function loadLineProductsPage() {
  const tbody = document.getElementById('lpm-tbody');
  if (!tbody) return;
  const shipTbody = document.getElementById('lpm-shipping-tbody');
  tbody.innerHTML = _lpmStateRow(LPM_MAIN_COLS, '載入中…');
  if (shipTbody) shipTbody.innerHTML = _lpmStateRow(LPM_SHIP_COLS, '載入中…');
  _lpmEditing = {};
  try {
    const res  = await apiFetch('/api/products/line-products/list');
    const json = await res.json();
    if (!json.success) throw new Error(json.message || '載入失敗');
    _lpmProducts = json.data || [];
    lpmRenderActiveTab();
    lpmBssRefreshCfg(); // C6.3 延伸：依目前店別設定標示可用的通知方式（不阻擋商品清單）
  } catch(e) {
    const msg = `載入失敗：${escHtml(e.message)}`;
    tbody.innerHTML = _lpmStateRow(LPM_MAIN_COLS, msg, '#ef4444');
    if (shipTbody) shipTbody.innerHTML = _lpmStateRow(LPM_SHIP_COLS, msg, '#ef4444');
  }
}

// ── Tab 切換：今日販售 / 預購管理 / 冷藏宅配商品（fix18-10-hotfix20 新增第三頁籤）──
let _lpmTab = 'today'; // 'today' | 'preorder' | 'shipping'
function lpmSwitchTab(tab) {
  // fix18-10-hotfix22A：切換分頁前先強制關閉兩個商品設定 Modal，避免殘留 open 狀態帶到下一個分頁
  closeLineSettingsModal();
  closeShippingProductModal();
  _lpmTab = tab;
  const todayBtn       = document.getElementById('lpm-tab-today');
  const preorderBtn    = document.getElementById('lpm-tab-preorder');
  const shippingBtn    = document.getElementById('lpm-tab-shipping');
  const todayControls  = document.getElementById('lpm-today-controls');
  const preorderCtrls  = document.getElementById('lpm-preorder-controls');
  const shippingCtrls  = document.getElementById('lpm-shipping-controls');
  const tableWrap      = document.getElementById('lpm-table-wrap');
  const shipTableWrap  = document.getElementById('lpm-shipping-table-wrap');

  if (todayBtn)    { todayBtn.style.color    = tab==='today'    ? 'var(--accent,#3b82f6)' : 'var(--text-muted,#64748b)'; todayBtn.style.borderBottomColor    = tab==='today'    ? 'var(--accent,#3b82f6)' : 'transparent'; }
  if (preorderBtn) { preorderBtn.style.color = tab==='preorder' ? '#a78bfa'                : 'var(--text-muted,#64748b)'; preorderBtn.style.borderBottomColor = tab==='preorder' ? '#7c3aed' : 'transparent'; }
  if (shippingBtn) { shippingBtn.style.color = tab==='shipping' ? '#1565c0'                : 'var(--text-muted,#64748b)'; shippingBtn.style.borderBottomColor = tab==='shipping' ? '#1565c0' : 'transparent'; }
  const demandBtn = document.getElementById('lpm-tab-demand');
  if (demandBtn)   { demandBtn.style.color   = tab==='demand'   ? '#06C755'                : 'var(--text-muted,#64748b)'; demandBtn.style.borderBottomColor   = tab==='demand'   ? '#06C755' : 'transparent'; }
  const demandCtrls = document.getElementById('lpm-demand-controls');
  const demandWrap  = document.getElementById('lpm-demand-wrap');
  if (demandCtrls) demandCtrls.style.display = tab==='demand' ? 'block' : 'none';
  if (demandWrap)  demandWrap.style.display  = tab==='demand' ? 'block' : 'none';

  if (todayControls)  todayControls.style.display  = tab==='today'    ? 'block' : 'none';
  if (preorderCtrls)  preorderCtrls.style.display  = tab==='preorder' ? 'block' : 'none';
  if (shippingCtrls)  shippingCtrls.style.display  = tab==='shipping' ? 'block' : 'none';

  if (tab !== 'demand' && typeof pdAutoLeave === 'function') pdAutoLeave(); // R54.4／MBV2-HF1-C4.2：離開補貨登記分頁即停止自動更新
  if (tab === 'demand' && typeof rnAutoLoad === 'function') rnAutoLoad(); // C6：自動通知設定
  if (tableWrap)     tableWrap.style.display     = (tab==='shipping' || tab==='demand') ? 'none'  : 'block';
  if (shipTableWrap) shipTableWrap.style.display  = tab==='shipping' ? 'block' : 'none';

  lpmRenderActiveTab();
}

// ── R54.4／MBV2-HF1-C3：商品補貨登記（後台需求清單）──────────────────────────
// 只讀取 /api/product-demand-admin（店家 JWT）；統計由後端計算並排除取消／過期登記。
const _PD_STATUS_LABEL = { available: '正常販售', sold_out_today: '今日完售', paused: '暫停販售', sold_out_indefinitely: '長期下架' };
const _PD_PREF_LABEL = { takeout: '外帶自取', delivery: '外送', any: '都可以' };
const _PD_ROW_STATUS = { active: '有效', cancelled: '已取消', expired: '已過期', notified: '已通知', converted: '已轉單', completed: '已完成' };
// R54.4／MBV2-HF1-C6.2：份數拆分（原登記＝期望份數；已完成＝有效訂單已成立；訂購中＝待付款；尚待購買）。只有出現訂單連動時才顯示。
function _pdQtySubText(r, sep) {
  const s = Number(r.settled_qty) || 0, rv = Number(r.reserved_qty) || 0, c = Number(r.completed_requests) || 0;
  if (!s && !rv && !c) return '';
  const parts = [`已完成 ${s}`, `訂購中 ${rv}`, `尚待購買 ${Number(r.to_buy_qty) || 0}`];
  if (c) parts.push(`已完成登記 ${c} 筆`);
  return parts.join(sep || '・');
}

// ── R54.4／MBV2-HF1-C4.2：補貨登記分頁自動更新 ─────────────────────────────────
//   - 進入分頁立即讀取；停留在分頁且頁面可見時每 10 秒讀取一次（發送中的批次期間 2 秒）；
//     恢復可見、視窗取得焦點、重新進入分頁立即讀取；離開分頁／頁面、隱藏時停止並使舊回應失效。
//   - 只用一個 setTimeout 鏈（不累積 timer）；可見性／焦點監聽器全頁只註冊一次。
//   - 同一時間最多一個讀取：進行中再要求更新只標記「完成後再讀一次」；切換商品時取消舊商品的請求。
//   - 一次讀取 GET /snapshot：總表、通知能力、目前展開商品的明細與批次為同一資料時點，在同一輪協調套用。
//   - 只局部更新數字與列內容：不清空表格、不重建通知面板，保留未儲存設定、正在送出的開關、
//     展開的明細與批次明細、日期與取餐方式、預覽內容、捲動與焦點。
//   - 較早發出的讀取不覆蓋稍後完成的店家操作（以操作序號判斷）；舊商品／舊頁面／舊身分的回應一律丟棄。
//   - 失敗時保留原資料、不跳通知，只顯示「資料可能尚未更新」；重試間隔 15→30→60 秒。
//   - 只讀取：不建立預覽、不確認、不續送、不觸發任何寫入。
const PD_AUTO_INTERVAL_MS = 10000;
const PD_AUTO_FAST_MS = 2000;
const PD_AUTO_TIMEOUT_MS = 25000;
const _pdAuto = {
  timer: null, inflight: null, inflightPid: null, rerun: false, epoch: 0, failCount: 0, lastOkAt: null, lastStartAt: 0,
  owner: null, wired: false, openPid: null, detailEpoch: 0, fastPoll: false, hasData: false,
  settingsDirty: false, mut: { seq: 0, pending: {}, doneAt: {} },
  // R54.4／MBV2-HF1-C4.3：設定輸入的編輯版本。每次編輯（總開關、有效天數）遞增；儲存成功只清除
  // 「送出時的那個版本」的未儲存狀態，送出後的新編輯保持未儲存、不被儲存結果或自動更新覆蓋。
  settingsRev: 0,
  // R54.4／MBV2-HF1-C4.3：通知批次明細查詢序號（每個批次）。手動與背景查詢共用；只有比「已套用」更新的回應能寫入。
  batchReq: {}, batchStale: {},
  // R54.4／MBV2-HF1-C6.1 列表操作優化：商品參與「恢復販售自動通知」的共用狀態（列表與明細是同一設定的兩個入口）。
  //   part[pid]＝伺服器最後確認的參與值（1／0；未知＝undefined，不當成未參與）；busy[pid]＝儲存中（兩個入口一起鎖定）；
  //   fb[pid]＝簡短回饋；cfg＝全店開關（未知＝null）；gen＝身分世代（換店／換帳號／登出時遞增，舊回應不寫入）。
  ap: { gen: 0, cfgKnown: false, err: false, enabled: null, enabledAt: null, send: null, complete: null, part: {}, partSet: new Set(), partKnown: false, busy: {}, fb: {}, rows: null,
        readSeq: 0, gseq: 0, errSeq: 0, pseq: {} }, // C6.1 UI 時序補修：跨來源讀取序號（見 _pdApApply）
};
function _pdOwnerKey() {
  let sid = '';
  try { sid = (window.currentStore && window.currentStore.store_id) || JSON.parse(localStorage.getItem('pos_store_info') || '{}').store_id || ''; } catch { sid = ''; }
  return String(sid) + '|' + String(getToken() || '');
}
function _pdTabActive() { return typeof _isLineProductsPageActive === 'function' && _isLineProductsPageActive() && _lpmTab === 'demand'; }
function _pdShouldRun() { return _pdTabActive() && !document.hidden; }
function _pdMutBegin(key) { const m = _pdAuto.mut; m.pending[key] = (m.pending[key] || 0) + 1; }
function _pdMutEnd(key) { const m = _pdAuto.mut; m.pending[key] = Math.max(0, (m.pending[key] || 0) - 1); m.doneAt[key] = ++m.seq; }
// 這個欄位在本次讀取發出後是否有店家操作（進行中或已完成）→ 不以本次回應覆蓋
function _pdMutBlocks(key, ctx) { const m = _pdAuto.mut; return (m.pending[key] || 0) > 0 || (m.doneAt[key] || 0) > ctx.mutSeq; }
function _pdWire() {
  if (_pdAuto.wired) return;
  _pdAuto.wired = true;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { _pdHalt(); return; }
    if (_pdShouldRun()) pdAutoRefreshNow('visible');
  });
  window.addEventListener('focus', () => { if (_pdShouldRun() && Date.now() - _pdAuto.lastStartAt > 1500) pdAutoRefreshNow('focus'); });
  // 其他分頁登出／換店（localStorage 變更）：立即確認身分，舊身分的資料先清除
  window.addEventListener('storage', (e) => { if ((e.key === TOKEN_KEY || e.key === 'pos_store_info' || e.key === null) && _pdShouldRun()) pdAutoRefreshNow('owner'); });
  const en = document.getElementById('pd-set-enabled'), ttl = document.getElementById('pd-set-ttl');
  const edited = () => { _pdAuto.settingsDirty = true; _pdAuto.settingsRev++; };
  if (en) en.addEventListener('change', edited);
  const sm = document.getElementById('pd-set-subscribe-mode'); if (sm) sm.addEventListener('change', edited); // C4.5
  if (ttl) { ttl.addEventListener('input', edited); ttl.addEventListener('change', edited); }
}
// 停止輪詢並使進行中的回應失效（離開分頁／頁面、隱藏、登入失效）
function _pdHalt() {
  const A = _pdAuto;
  A.epoch++;
  if (A.timer) { clearTimeout(A.timer); A.timer = null; }
  if (A.inflight) { try { A.inflight.superseded = true; A.inflight.abort(); } catch {} A.inflight = null; A.inflightPid = null; }
  A.rerun = false;
}
function pdAutoLeave() { _pdHalt(); }
function pdAutoEnter() {
  _pdWire();
  const tbody = document.getElementById('lpm-demand-tbody');
  if (tbody && !_pdAuto.hasData) tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:40px;color:var(--text-muted,#64748b)">載入中…</td></tr>';
  _pdHalt();
  pdAutoRefreshNow('enter');
}
function pdAutoState() { const A = _pdAuto; return { listeners: A.wired ? 1 : 0, hasTimer: !!A.timer, inflight: !!A.inflight, epoch: A.epoch, failCount: A.failCount, lastOkAt: A.lastOkAt ? A.lastOkAt.toISOString() : null, openPid: A.openPid }; }
function _pdSchedule() {
  const A = _pdAuto;
  if (A.timer) { clearTimeout(A.timer); A.timer = null; }
  if (!_pdShouldRun()) return;
  const delay = A.failCount > 0 ? Math.min(60000, 15000 * Math.pow(2, A.failCount - 1)) : (A.fastPoll ? PD_AUTO_FAST_MS : PD_AUTO_INTERVAL_MS);
  A.timer = setTimeout(() => { A.timer = null; if (_pdShouldRun()) pdAutoRefreshNow('tick'); }, delay);
}
// 舊名稱保留（分頁切換、其他程式呼叫）：進入分頁＝立即讀取並開始自動更新
function loadDemandAdminTab() { pdAutoEnter(); }
async function pdAutoRefreshNow(reason) {
  const A = _pdAuto;
  if (!_pdTabActive()) return;
  if (document.hidden && reason !== 'manual') return;
  if (A.inflight) {
    // 進行中的讀取若屬於另一個商品（切換明細）→ 取消後重讀；否則完成後再讀一次（不重疊）
    if ((reason === 'open' || reason === 'close') && A.inflightPid !== A.openPid) { try { A.inflight.superseded = true; A.inflight.abort(); } catch {} A.inflight = null; }
    else { A.rerun = true; return; }
  }
  if (A.timer) { clearTimeout(A.timer); A.timer = null; }
  const owner = _pdOwnerKey();
  if (A.owner && A.owner !== owner) _pdClearDisplay('owner'); // 登入身分／店別已改變：先清除上一個身分的資料
  const ctx = { epoch: A.epoch, owner, pid: A.openPid, detailEpoch: A.detailEpoch, mutSeq: A.mut.seq, gen: A.ap.gen, rseq: ++A.ap.readSeq }; // rseq：C6.1 UI 時序補修（跨來源讀取順序）
  const ctl = new AbortController();
  A.inflight = ctl; A.inflightPid = ctx.pid; A.lastStartAt = Date.now();
  const to = setTimeout(() => { try { ctl.abort(); } catch {} }, PD_AUTO_TIMEOUT_MS);
  let outcome = 'fail';
  try {
    const url = '/api/product-demand-admin/snapshot' + (ctx.pid != null ? `?product_id=${encodeURIComponent(ctx.pid)}` : '');
    const res = await apiFetch(url, { signal: ctl.signal, cache: 'no-store' });
    if (ctl.superseded || ctx.epoch !== A.epoch) { outcome = 'stale'; }
    else if (res.status === 401 || res.status === 403) { outcome = 'auth'; }
    else {
      const json = await res.json();
      if (ctl.superseded || ctx.epoch !== A.epoch) outcome = 'stale';
      else if (_pdOwnerKey() !== ctx.owner) outcome = 'owner';
      else if (json && json.success && json.data) { _pdApply(json.data, ctx); A.owner = ctx.owner; outcome = 'ok'; }
    }
  } catch (e) { outcome = (ctl.superseded || ctx.epoch !== A.epoch) ? 'stale' : 'fail'; }
  finally { clearTimeout(to); if (A.inflight === ctl) { A.inflight = null; A.inflightPid = null; } }
  if (outcome === 'stale') return;
  if (outcome === 'auth') { _pdClearDisplay('auth'); _pdHalt(); return; }
  if (outcome === 'owner') { _pdClearDisplay('owner'); A.rerun = true; }
  else if (outcome === 'ok') { A.failCount = 0; A.lastOkAt = new Date(); }
  else { A.failCount++; _pdApReadFail(ctx); } // C6.1 UI 時序補修：自動通知資料的讀取失敗依讀取序號判斷
  _pdRenderStatus();
  if (A.rerun) { A.rerun = false; if (_pdShouldRun()) return pdAutoRefreshNow('rerun'); }
  _pdSchedule();
}
function _pdFmtTaipei(d) {
  try { return new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(d); }
  catch { return d.toISOString(); }
}
function _pdRenderStatus() {
  const A = _pdAuto;
  const lu = document.getElementById('pd-last-updated');
  if (lu) lu.textContent = A.lastOkAt ? `最後更新：${_pdFmtTaipei(A.lastOkAt)}（台北時間）・每 10 秒自動更新` : '最後更新：—';
  const w = document.getElementById('pd-refresh-warning');
  if (w) {
    w.style.display = A.failCount > 0 ? '' : 'none';
    w.textContent = A.failCount > 0 ? '⚠ 資料可能尚未更新（連線暫時失敗，將自動重試）' : '';
  }
  if (A.failCount > 0 && !A.hasData) {
    const tbody = document.getElementById('lpm-demand-tbody');
    if (tbody) tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:40px;color:#ef4444">載入失敗，將自動重試；也可按「重新整理」。</td></tr>';
  }
  _pdApRenderSummary(); // C6.1 列表操作優化：讀取失敗時摘要顯示「狀態待更新」
}
// 登入身分／店別改變或登入失效：不保留、不顯示上一個身分的資料
function _pdClearDisplay(reason) {
  const A = _pdAuto;
  A.owner = null; A.hasData = false; A.lastOkAt = null; A.failCount = 0; A.settingsDirty = false;
  const tbody = document.getElementById('lpm-demand-tbody');
  _pdApReset(); // C6.1 列表操作優化：上一個身分的參與狀態不保留；進行中的儲存回應不再寫入畫面
  if (tbody) tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:40px;color:var(--text-muted,#64748b)">${reason === 'auth' ? '登入已失效或沒有權限，請重新登入後再查看。' : '載入中…'}</td></tr>`;
  _pdCloseDetailBox();
  const cap = document.getElementById('pd-restock-cap'); if (cap) cap.textContent = '';
  const ns = document.getElementById('pd-notify-state'); if (ns) ns.textContent = '';
  _pdRenderStatus();
}
function _pdApply(d, ctx) {
  const A = _pdAuto;
  try { _rnMaybeRefresh(); } catch (e) {}
  const sum = d.summary || {};
  _pdApplyConfig(sum.config || {}, ctx);
  if (d.capability) _pdApplyCapability(d.capability, ctx);
  _pdApApply(d.auto, d.auto_error, ctx, (sum.products || []).map((x) => Number(x.product_id))); // C6.1 列表操作優化：先套用參與狀態，列表重建時即為最新值
  _pdApplySummary(sum.products || [], ctx);
  A.hasData = true;
  // 明細與批次：只套用到「發出請求時」與「現在」都是同一個展開商品的面板
  const box = document.getElementById('lpm-demand-detail');
  const sameDetail = ctx.pid != null && A.openPid === ctx.pid && A.detailEpoch === ctx.detailEpoch && box && box.style.display !== 'none' && document.getElementById('pd-detail-head');
  if (sameDetail) {
    _pdApplyDetail(d.detail, d.detail_error, ctx);
    _pdApplyBatches(ctx.pid, d.batches || [], ctx);
  } else if (ctx.pid == null) A.fastPoll = false;
}
function _pdApplyConfig(cfg, ctx) {
  const A = _pdAuto;
  const en = document.getElementById('pd-set-enabled'), ttl = document.getElementById('pd-set-ttl');
  const ae = document.activeElement;
  const block = A.settingsDirty || _pdMutBlocks('settings', ctx);
  if (en && !block && ae !== en) en.checked = !!cfg.enabled;
  if (ttl && !block && ae !== ttl) ttl.value = cfg.ttl_days || 30;
  const sm = document.getElementById('pd-set-subscribe-mode');
  if (sm && !block && ae !== sm) sm.value = cfg.subscribe_mode === 'register_subscribe' ? 'register_subscribe' : 'opt_in';
  const ns = document.getElementById('pd-notify-state');
  // C6.1 列表操作優化：區分手動與自動流程（自動發送另需全店自動通知開啟＋商品參與）
  if (ns) ns.textContent = cfg.notify_available ? 'LINE 補貨通知：已啟用（手動：由店家預覽並確認發送；自動：只在開啟「恢復販售時自動發送」且商品參與時發送）' : 'LINE 補貨通知：尚未啟用（顧客僅能補貨登記，不會發送 LINE 通知）';
}
function _pdApplyCapability(c, ctx) {
  const box = document.getElementById('pd-restock-cap');
  const miss = { line_channel_token: 'LINE Channel Access Token', line_member_liff_id: 'LINE 會員 LIFF ID（商品直達連結）', demand_disabled: '補貨登記入口已關閉' };
  const chk = document.getElementById('pd-set-notify');
  if (chk && !_pdMutBlocks('notify', ctx) && document.activeElement !== chk) chk.checked = !!c.send_enabled;
  if (!box) return;
  const html = `通知發送：<strong>${c.send_enabled ? '已開啟' : '關閉'}</strong>
      ・必要設定：${c.config_complete ? '完整' : `<span style="color:#ef4444">缺少 ${(c.missing || []).map(m => escHtml(miss[m] || m)).join('、')}</span>`}
      ・LINE 權杖：${c.token_configured ? '已設定（未驗證可發送）' : '未設定'}
      ・目前${c.notify_available ? '<span style="color:#16a34a">可用</span>' : '不可用'}`;
  if (box.dataset.h !== html) { box.innerHTML = html; box.dataset.h = html; }
}
function _pdRowHtml(r) {
  return `<tr id="pd-row-${r.product_id}" style="border-bottom:1px solid var(--border,#334155)">
      <td style="padding:8px 12px" class="pd-name">${_pdNameHtml(r)}</td>
      <td style="padding:8px;text-align:center" class="pd-status">${escHtml(_PD_STATUS_LABEL[r.sale_status] || r.sale_status)}</td>
      <td style="padding:8px;text-align:center;font-weight:700" class="pd-users">${r.active_users}</td>
      <td style="padding:8px;text-align:center;font-weight:700" class="pd-qty-cell"><span class="pd-qty">${r.total_qty}</span><div class="pd-qty-sub" style="font-size:11px;font-weight:400;line-height:1.4;white-space:pre-line;color:var(--text-muted,#64748b)">${escHtml(_pdQtySubText(r, '\n'))}</div></td>
      <td style="padding:8px;text-align:center"><label style="display:inline-flex;gap:4px;align-items:center"><input type="checkbox" class="pd-collect" ${r.demand_collect_enabled ? 'checked' : ''} onchange="toggleDemandCollect(${r.product_id}, this.checked, this)"> 收集</label></td>
      ${_pdApCellHtml(r.product_id)}
      <td style="padding:8px;text-align:center;white-space:nowrap"><button class="btn-secondary pd-view" style="font-size:12px;padding:3px 10px" onclick="openDemandDetail(${r.product_id})">查看</button></td>
    </tr>`;
}
function _pdNameHtml(r) { return `${escHtml(r.name)}${r.line_visible ? '' : ' <span style="font-size:11px;color:#ef4444">（LINE 未顯示）</span>'}`; }
function _pdSetText(el, v) { if (el && el.textContent !== String(v)) el.textContent = String(v); }
function _pdApplySummary(rows, ctx) {
  const tbody = document.getElementById('lpm-demand-tbody');
  if (!tbody) return;
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:40px;color:var(--text-muted,#64748b)">目前沒有 LINE 點餐商品</td></tr>';
    _pdAuto.ap.rows = []; _pdApRenderSummary();
    return;
  }
  const want = rows.map(r => 'pd-row-' + r.product_id).join(',');
  const have = Array.from(tbody.children).map(tr => tr.id).join(',');
  if (want !== have) {
    // 商品清單有增減或排序改變：重建表格，並把焦點還給原本的商品列元件
    const ae = document.activeElement;
    const tr = ae && ae.closest ? ae.closest('tr[id^="pd-row-"]') : null;
    const focusSel = tr ? `#${tr.id} ${ae.classList.contains('pd-collect') ? '.pd-collect' : (ae.classList.contains('pd-view') ? '.pd-view' : (ae.classList.contains('pd-auto') ? '.pd-auto' : ''))}` : '';
    _pdAuto.ap.rows = rows.map((x) => Number(x.product_id));
    tbody.innerHTML = rows.map(_pdRowHtml).join('');
    _pdApRenderAll(); // C6.1：重建後的列沿用目前參與狀態（含儲存中），不閃回舊值
    if (focusSel && !/\s$/.test(focusSel)) { const el = document.querySelector(focusSel); if (el) el.focus({ preventScroll: true }); }
    return;
  }
  _pdAuto.ap.rows = rows.map((x) => Number(x.product_id));
  for (const r of rows) {
    const tr = document.getElementById('pd-row-' + r.product_id);
    if (!tr) continue;
    const nm = tr.querySelector('.pd-name'); const nh = _pdNameHtml(r);
    if (nm && nm.dataset.h !== nh) { nm.innerHTML = nh; nm.dataset.h = nh; }
    _pdSetText(tr.querySelector('.pd-status'), _PD_STATUS_LABEL[r.sale_status] || r.sale_status);
    _pdSetText(tr.querySelector('.pd-users'), r.active_users);
    _pdSetText(tr.querySelector('.pd-qty'), r.total_qty);
    _pdSetText(tr.querySelector('.pd-qty-sub'), _pdQtySubText(r, '\n')); // C6.2
    const cb = tr.querySelector('.pd-collect');
    if (cb && !_pdMutBlocks('collect:' + r.product_id, ctx) && document.activeElement !== cb) cb.checked = !!r.demand_collect_enabled;
  }
  _pdApRenderAll();
}
async function toggleDemandCollect(pid, enabled, el) {
  const key = 'collect:' + pid;
  _pdMutBegin(key);
  if (el) el.disabled = true;
  let ok = false;
  try {
    const res = await apiFetch(`/api/product-demand-admin/products/${pid}/collect`, { method: 'PATCH', body: JSON.stringify({ enabled: !!enabled }) });
    const json = await res.json();
    if (!json.success) throw new Error(json.message || '更新失敗');
    ok = true;
    showToast(enabled ? '已開放此商品的補貨登記' : '已關閉此商品的補貨登記', 'success');
  } catch (e) {
    showToast(e.message || '更新失敗', 'error');
    const cb = el || document.querySelector(`#pd-row-${pid} .pd-collect`); if (cb) cb.checked = !enabled; // 回復原值，下一輪以伺服器為準
  } finally {
    if (el) el.disabled = false;
    _pdMutEnd(key);
  }
  pdAutoRefreshNow('mutation'); // 成功或失敗都立即以伺服器資料更新
}
// ── R54.4／MBV2-HF1-C6.1 列表操作優化：商品列表直接勾選「恢復販售通知」────────────────────────────
//   - 同一個設定（PATCH /restock/auto/products/:id）的兩個入口：列表欄位與明細勾選，共用 _pdAuto.ap 狀態。
//   - 讀取：隨既有 /snapshot 自動更新一次取得（auto.participating_product_ids）；不逐商品 GET、不另建輪詢。
//   - 儲存：勾選即送出。同商品儲存期間兩個入口一起鎖定（其他商品可操作）；_pdMutBegin('auto:'+pid) 使較早發出的讀取不覆蓋。
//   - 明確失敗（伺服器回覆 success:false，或 401／403）：回復已知狀態並顯示原因。
//   - 逾時／網路中斷／回應無法解析（伺服器可能已完成）：不自動重送 PATCH，只重新讀取（GET /restock/auto）確認。
//   - 未知狀態（尚未載入、讀取失敗）顯示載入中／狀態待更新，不當成未參與；全店開關關閉時仍可預選，不自動取消勾選。
//   - 「收集登記」與「參與自動通知」分別儲存、互不連動。勾選只儲存參與設定：不建立預覽、不確認、不發送。
//   - 不在前端模擬商品參與版本或全店 epoch：相同值重複儲存由後端「版本不變」規則處理。
// ── R54.4／MBV2-HF1-C6.1 UI 時序補修 ──────────────────────────────────────────────────────────────
//   A. 等待上限：PATCH 15 秒、確認 GET 10 秒，皆以 _pdApTimed() 涵蓋「請求＋回應內容解析」；到期即 abort 並結束該次流程
//      （不再等待未結束的 Promise）。到期後解除本操作自己的 busy 與 mutation pending，值保持未知（'unknown'，不當成未參與），
//      提示「暫時無法確認，將重新更新狀態」，交由既有自動更新取得伺服器狀態；不重送 PATCH、不另開確認輪詢。
//   B. 跨來源讀取順序：/snapshot 的 auto、rnAutoLoad() 的設定 GET、確認 GET 共用同一個讀取序號 _pdAuto.ap.readSeq（發出時取號）。
//      全店欄位與參與集合只接受比「已套用的最新讀取」更新的回應（gseq）；各商品另記自己的已套用序號（pseq），
//      商品因儲存中而未套用的讀取不會被當成該商品的較新確定值。讀取失敗同樣依序號判斷（舊失敗不把較新成功標成失敗）。
//      與既有 _pdMutBlocks（本頁寫入）、busy（儲存中）、gen／身分鍵（換店、換帳號、登出）防護並存。
const PD_AP_SAVE_TIMEOUT_MS = 15000;
const PD_AP_CONFIRM_TIMEOUT_MS = 10000;
const _PD_AP_COLOR = { busy: '#f59e0b', ok: '#16a34a', err: '#ef4444', warn: '#f59e0b', unknown: 'var(--text-muted,#64748b)', '': 'var(--text-muted,#64748b)' };
// 在 ms 內完成 run(signal)（含回應內容解析）；到期 abort 並回傳 { timeout: true }。永遠會 resolve，計時器一定清除。
function _pdApTimed(run, ms) {
  const ctl = new AbortController(); let timer = null;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => { try { ctl.abort(); } catch {} resolve({ timeout: true }); }, ms); });
  let work;
  try { work = Promise.resolve(run(ctl.signal)).then((value) => ({ value }), (error) => ({ error })); }
  catch (error) { work = Promise.resolve({ error }); }
  return Promise.race([work, timeout]).finally(() => { clearTimeout(timer); });
}
function _pdApNorm(c) {
  return { enabled: !!c.enabled, enabled_at: c.enabled_at || null, send_enabled: !!c.send_enabled, notify_available: !!c.notify_available, config_complete: !!c.config_complete,
    missing: c.missing || [], participating_product_ids: (c.participating_products || []).map((p) => Number(p.product_id)) };
}
function _pdApReset() {
  const A = _pdAuto.ap;
  A.gen++; A.cfgKnown = false; A.err = false; A.enabled = null; A.enabledAt = null; A.send = null; A.complete = null;
  A.part = {}; A.partSet = new Set(); A.partKnown = false; A.busy = {}; A.fb = {}; A.rows = null;
  A.gseq = 0; A.errSeq = 0; A.pseq = {}; // readSeq 持續遞增（不歸零），舊身分的讀取另由 gen 擋下
  _pdApRenderSummary();
}
// 目前應顯示的值：儲存中＝送出的值；否則伺服器最後確認值；未知＝undefined（不當成 0）
function _pdApValue(pid) {
  const A = _pdAuto.ap; const b = A.busy[pid];
  if (b) return b.want;
  const v = A.part[pid];
  if (v === 1 || v === 0) return v;
  if (v === 'unknown') return undefined;
  if (A.partKnown && A.partSet) return A.partSet.has(Number(pid)) ? 1 : 0;
  return undefined;
}
// 只依「依序判斷後」的讀取失敗（不因較舊的失敗把較新的成功標成待更新）
function _pdApStale() { return !!_pdAuto.ap.err; }
function _pdApNote(pid) {
  const A = _pdAuto.ap; const b = A.busy[pid];
  if (b) return { t: b.phase === 'confirm' ? '確認中…' : '儲存中…', k: 'busy' };
  if (A.fb[pid]) return A.fb[pid];
  const v = _pdApValue(pid);
  if (v === undefined) return { t: A.part[pid] === 'unknown' || _pdApStale() ? '狀態待更新' : '載入中…', k: 'unknown' };
  if (v === 1 && A.cfgKnown) {
    if (!A.enabled) return { t: '已選擇，待開啟自動通知', k: 'warn' };
    if (!A.send) return { t: '已選擇，待開啟通知發送總開關', k: 'warn' };
    if (!A.complete) return { t: '已選擇，必要設定尚未完整', k: 'warn' };
  }
  return { t: '', k: '' };
}
function _pdApCellHtml(pid) {
  const id = Number(pid);
  return `<td style="padding:8px;text-align:center" class="pd-auto-cell"><label style="display:inline-flex;gap:4px;align-items:center;cursor:pointer;white-space:nowrap"><input type="checkbox" class="pd-auto" data-pid="${id}" disabled aria-describedby="pd-auto-note-${id}" onchange="pdAutoPartToggle(${id}, this.checked, this)"> 參與</label><div class="pd-auto-note" id="pd-auto-note-${id}" role="status" aria-live="polite" style="font-size:11px;line-height:1.3"></div></td>`;
}
// 只改屬性與文字，不重建元件（保留焦點）。儲存中以 aria-disabled 鎖定（不使用 disabled，避免鍵盤焦點被移走）；
// 未知狀態才使用 disabled（無法判斷要送出哪個值）。
function _pdApPaint(cb, note, pid) {
  const v = _pdApValue(pid); const busy = !!_pdAuto.ap.busy[pid];
  if (cb) {
    const unknown = v === undefined;
    if (cb.indeterminate !== unknown) cb.indeterminate = unknown;
    if (cb.checked !== (v === 1)) cb.checked = v === 1;
    if (cb.disabled !== unknown) cb.disabled = unknown;
    const ad = busy ? 'true' : 'false';
    if (cb.getAttribute('aria-disabled') !== ad) { cb.setAttribute('aria-disabled', ad); cb.setAttribute('aria-busy', ad); }
    const op = busy ? '0.55' : '';
    if (cb.style.opacity !== op) cb.style.opacity = op;
  }
  if (note) {
    const n = _pdApNote(pid);
    if (note.textContent !== n.t) note.textContent = n.t;
    if (note.dataset.k !== n.k) { note.dataset.k = n.k; note.style.color = _PD_AP_COLOR[n.k] || _PD_AP_COLOR['']; }
  }
}
function _pdApRenderRow(pid) {
  const tr = document.getElementById('pd-row-' + pid); if (!tr) return;
  _pdApPaint(tr.querySelector('.pd-auto'), tr.querySelector('.pd-auto-note'), Number(pid));
}
function _pdApRenderDetail() {
  const cb = document.getElementById('rn-auto-product'); if (!cb) return;
  const pid = Number(cb.dataset.pid);
  if (_pdAuto.openPid !== pid) return; // 已切換到其他商品：不寫入
  _pdApPaint(cb, document.getElementById('rn-auto-product-note'), pid);
}
function _pdApRenderSummary() {
  const st = document.getElementById('pd-auto-state'); if (!st) return;
  const A = _pdAuto.ap; const stale = _pdApStale();
  let html;
  if (!A.cfgKnown && !stale) html = '載入中…';
  else {
    const pend = '<span style="color:#f59e0b">狀態待更新</span>';
    const ok = A.cfgKnown && !stale;
    const auto = ok ? (A.enabled ? '<strong style="color:#16a34a">已開啟</strong>' : '<strong>關閉</strong>') : pend;
    const send = ok ? (A.send ? '<strong style="color:#16a34a">已開啟</strong>' : '<strong style="color:#ef4444">關閉</strong>') : pend;
    // 分子與分母使用同一個商品列表範圍（列表外的參與商品不計入分子）
    const rows = A.rows;
    let sel = `已選擇：${pend}`;
    if (!stale && A.partKnown && Array.isArray(rows) && rows.every((pid) => _pdApValue(pid) !== undefined)) {
      sel = `已選擇 <strong>${rows.filter((pid) => _pdApValue(pid) === 1).length}</strong>／${rows.length} 項商品`;
    }
    html = `自動通知：${auto}｜通知發送總開關：${send}｜${sel}`;
    if (ok && !A.complete) html += '｜<span style="color:#ef4444">必要設定尚未完整</span>';
    if (ok && A.enabled && A.enabledAt) html += `<br>觀測基線建立時間 ${escHtml(fmtDemandTime(String(A.enabledAt).replace(/Z$/, '')))}（台北時間）`; // enabled_at 為 ISO（含 Z）
    html += '<br>「已選擇」是商品參與設定，不代表目前已符合發送資格或已發送。';
  }
  if (st.dataset.h !== html) { st.innerHTML = html; st.dataset.h = html; }
}
function _pdApRenderAll() {
  document.querySelectorAll('#lpm-demand-tbody .pd-auto').forEach((cb) => _pdApRenderRow(Number(cb.dataset.pid)));
  _pdApRenderDetail();
  _pdApRenderSummary();
}
// 讀取失敗（/snapshot 失敗或缺 auto、設定 GET 失敗、確認 GET 失敗／逾時）：只有在沒有更新的成功讀取已套用時才標成待更新；
// 不清除最後成功資料（勾選保留，不顯示 0／0）
function _pdApReadFail(ctx) {
  const A = _pdAuto.ap;
  if (!ctx || (ctx.gen != null && ctx.gen !== A.gen)) return;
  const rseq = ctx.rseq || 0;
  if (rseq > A.gseq && rseq > A.errSeq) { A.err = true; A.errSeq = rseq; }
  _pdApRenderAll();
}
// 套用伺服器讀取結果（/snapshot 的 auto、設定 GET、確認 GET）。ctx.rseq＝發出時取的讀取序號；rowIds＝同一回應的列表商品
//   - 身分：gen 不符 → 不套用
//   - 全店欄位與參與集合：rseq 必須新於已套用的 gseq；另沿用 _pdMutBlocks('autocfg'／'notify')
//   - 各商品：儲存中（busy）或本頁寫入在讀取後發生（_pdMutBlocks）→ 跳過且不更新該商品序號；否則 rseq 必須新於該商品的 pseq
function _pdApApply(auto, err, ctx, rowIds) {
  const A = _pdAuto.ap;
  ctx = ctx || { mutSeq: _pdAuto.mut.seq };
  if (ctx.gen != null && ctx.gen !== A.gen) return;
  if (ctx.rseq == null) ctx.rseq = ++A.readSeq;
  const rseq = ctx.rseq;
  if (!auto || typeof auto !== 'object') { void err; _pdApReadFail(ctx); return; }
  const set = new Set((auto.participating_product_ids || []).map(Number));
  if (rseq > A.gseq) {
    A.gseq = rseq;
    if (rseq > A.errSeq) A.err = false;
    if (!_pdMutBlocks('autocfg', ctx)) { A.enabled = !!auto.enabled; A.enabledAt = auto.enabled_at || null; }
    if (!_pdMutBlocks('notify', ctx)) A.send = !!auto.send_enabled;
    A.complete = !!auto.config_complete;
    A.cfgKnown = A.enabled !== null && A.send !== null;
    A.partSet = set; A.partKnown = true;
    const chk = document.getElementById('pd-set-auto');
    if (chk && !_raBusy && !_pdMutBlocks('autocfg', ctx) && document.activeElement !== chk) chk.checked = !!auto.enabled;
  }
  const ids = new Set([...(rowIds || []), ...(A.rows || []), ...Object.keys(A.part).map(Number), ...set]);
  for (const pid of ids) {
    if (A.busy[pid] || _pdMutBlocks('auto:' + pid, ctx)) continue;
    if (rseq <= (A.pseq[pid] || 0)) continue;
    if (A.part[pid] === 'unknown') delete A.fb[pid]; // 先前無法確認的商品已取得確定值
    A.part[pid] = set.has(pid) ? 1 : 0; A.pseq[pid] = rseq;
  }
  _pdApRenderAll();
}
async function pdAutoPartToggle(pid, on, el) {
  pid = Number(pid);
  const A = _pdAuto.ap;
  const prev = _pdApValue(pid);
  // 同商品儲存中（另一個入口）或狀態未知：不送出，畫面維持目前狀態
  if (A.busy[pid] || prev === undefined) { if (el) el.checked = prev === 1; _pdApRenderAll(); return; }
  const want = on ? 1 : 0;
  const gen = A.gen, owner = _pdOwnerKey(), key = 'auto:' + pid;
  const op = { want, phase: 'save' }; // 本操作的識別：收尾只清除自己的 busy
  const live = () => _pdAuto.ap.gen === gen && _pdOwnerKey() === owner;
  A.busy[pid] = op; delete A.fb[pid];
  _pdMutBegin(key);
  _pdApRenderAll();
  let outcome = 'unknown', msg = '', serverVal, valSeq = 0;
  try {
    const r1 = await _pdApTimed(async (signal) => {
      const res = await apiFetch(`/api/product-demand-admin/restock/auto/products/${pid}`, { method: 'PATCH', body: JSON.stringify({ enabled: !!want }), signal });
      if (!res || typeof res.json !== 'function') return { fail: (res && res.body && res.body.message) || (res && res.status === 401 ? '登入已失效' : '沒有權限') };
      let j = null; try { j = await res.json(); } catch { j = null; }
      return { j };
    }, PD_AP_SAVE_TIMEOUT_MS);
    if (r1.value && r1.value.fail) { outcome = 'fail'; msg = r1.value.fail; }
    else if (r1.value) {
      const j = r1.value.j;
      if (j && j.success && j.data) { outcome = 'ok'; serverVal = Number(j.data.restock_auto_notify) === 1 ? 1 : 0; valSeq = ++_pdAuto.ap.readSeq; }
      else if (j && j.success === false) { outcome = 'fail'; msg = j.message || '儲存失敗'; }
      else outcome = 'unknown'; // 回應無法解析（例如代理逾時頁）：伺服器可能已完成
    } else outcome = 'unknown';  // 逾時（15 秒）或網路中斷：伺服器可能已完成
    // 逾時／中斷：只重新讀取確認（10 秒上限），不重送 PATCH
    if (outcome === 'unknown' && live()) {
      op.phase = 'confirm'; _pdApRenderAll();
      const cctx = { mutSeq: _pdAuto.mut.seq, owner, gen, rseq: ++_pdAuto.ap.readSeq };
      const r2 = await _pdApTimed(async (signal) => {
        const res = await apiFetch('/api/product-demand-admin/restock/auto', { cache: 'no-store', signal });
        if (!res || typeof res.json !== 'function') return null;
        return await res.json();
      }, PD_AP_CONFIRM_TIMEOUT_MS);
      const j2 = r2.value;
      if (j2 && j2.success && j2.data && live()) {
        const norm = _pdApNorm(j2.data);
        _pdApApply(norm, '', cctx); // 全店欄位與其他商品依讀取序號套用；本商品仍在 busy → 跳過，於下方處理
        serverVal = norm.participating_product_ids.includes(pid) ? 1 : 0; valSeq = cctx.rseq; outcome = 'confirmed';
      } else { outcome = 'unconfirmed'; if (live()) _pdApReadFail(cctx); }
    }
    if (!live()) return; // 換店／換帳號／登出後：舊回應不寫入目前畫面
    const P = _pdAuto.ap;
    if (outcome === 'ok') { P.fb[pid] = { t: '已儲存', k: 'ok' }; P.part[pid] = serverVal; P.pseq[pid] = Math.max(P.pseq[pid] || 0, valSeq); }
    else if (outcome === 'fail') { P.fb[pid] = { t: '儲存失敗：' + msg, k: 'err' }; P.part[pid] = prev; showToast('恢復販售通知設定未儲存：' + msg, 'error'); }
    else if (outcome === 'confirmed') {
      if (valSeq > (P.pseq[pid] || 0)) { P.part[pid] = serverVal; P.pseq[pid] = valSeq; }
      const cur = P.part[pid] === 1 || P.part[pid] === 0 ? P.part[pid] : serverVal;
      P.fb[pid] = cur === want ? { t: '已儲存（已重新確認）', k: 'ok' } : { t: '未儲存，已顯示伺服器目前設定', k: 'err' };
    } else {
      // 無法確認：保留未知（不當成未參與），等待下一次成功讀取
      P.part[pid] = 'unknown';
      P.fb[pid] = { t: '暫時無法確認，將重新更新狀態', k: 'err', sticky: true };
    }
    const fbRef = P.fb[pid];
    if (!fbRef.sticky) setTimeout(() => { if (_pdAuto.ap.gen === gen && _pdAuto.ap.fb[pid] === fbRef) { delete _pdAuto.ap.fb[pid]; _pdApRenderAll(); } }, fbRef.k === 'ok' ? 2500 : 8000);
  } finally {
    if (_pdAuto.ap.gen === gen && _pdAuto.ap.busy[pid] === op) delete _pdAuto.ap.busy[pid];
    _pdMutEnd(key);
    if (live()) { _pdApRenderAll(); pdAutoRefreshNow('mutation'); }
  }
}
async function saveDemandSettings() {
  const enabled = !!document.getElementById('pd-set-enabled')?.checked;
  const ttl = Number(document.getElementById('pd-set-ttl')?.value || 30);
  const smEl = document.getElementById('pd-set-subscribe-mode');
  const subscribe_mode = smEl && smEl.value === 'register_subscribe' ? 'register_subscribe' : 'opt_in';
  const rev = _pdAuto.settingsRev; // 這次送出的內容對應的編輯版本
  _pdMutBegin('settings');
  try {
    const res = await apiFetch('/api/product-demand-admin/settings', { method: 'PATCH', body: JSON.stringify({ enabled, ttl_days: ttl, subscribe_mode }) });
    const json = await res.json();
    if (!json.success) throw new Error(json.message || '儲存失敗');
    // C4.3：只有送出後沒有新編輯時才清除未儲存狀態；否則保留最新輸入，等使用者再次儲存
    if (_pdAuto.settingsRev === rev) _pdAuto.settingsDirty = false;
    showToast('補貨登記設定已儲存', 'success');
  } catch (e) { showToast(e.message || '儲存失敗', 'error'); }
  finally { _pdMutEnd('settings'); }
  pdAutoRefreshNow('mutation');
}
function _pdCloseDetailBox() {
  const A = _pdAuto;
  A.openPid = null; A.detailEpoch++; A.fastPoll = false;
  _rn.gen++; _rn.optSeq++; _rn.pvSeq++; _rn.opt = null; _rn.optKey = ''; _rn.optInflight = false;
  const box = document.getElementById('lpm-demand-detail');
  if (box) { box.style.display = 'none'; box.innerHTML = ''; }
}
function closeDemandDetail() { _pdCloseDetailBox(); }
// 展開商品明細：建立一次骨架（含通知面板），之後由自動更新局部套用數字、明細列與批次
function openDemandDetail(pid) {
  const box = document.getElementById('lpm-demand-detail');
  if (!box) return;
  const A = _pdAuto;
  A.openPid = Number(pid); A.detailEpoch++; A.fastPoll = false;
  box.style.display = 'block';
  box.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <strong id="pd-detail-head">載入中…</strong>
        <button class="btn-secondary" style="font-size:12px;padding:3px 10px" onclick="closeDemandDetail()">關閉明細</button></div>
      <table id="pd-detail-table" style="width:100%;border-collapse:collapse;font-size:12px">
        <thead><tr><th style="text-align:left;padding:4px">會員</th><th style="padding:4px">份數</th><th style="padding:4px">取餐偏好</th><th style="padding:4px">狀態</th><th style="padding:4px">補貨通知同意</th><th style="padding:4px">登記時間</th><th style="padding:4px">更新時間</th><th style="padding:4px">有效期限</th></tr></thead>
        <tbody></tbody></table>
      ${restockPanelHtml({ product_id: Number(pid) })}`;
  _rnWirePanel(pid);
  _pdApRenderDetail(); // C6.1 列表操作優化：明細勾選立即依共用參與狀態顯示（未知時為載入狀態）
  if (_pdTabActive()) pdAutoRefreshNow('open');
}
function _pdDetailRowsHtml(d) {
  return d.rows.length ? d.rows.map(r => `<tr style="border-top:1px solid var(--border,#334155)">
          <td style="padding:4px">${escHtml(r.member_display_name || '')} <span style="color:var(--text-muted,#64748b)">${escHtml(r.member)}</span></td>
          <td style="padding:4px;text-align:center">${r.desired_qty}${(Number(r.settled_qty) || Number(r.reserved_qty)) ? `<br><span class="pd-row-settle" style="font-size:11px;color:var(--text-muted,#64748b)">已完成 ${Number(r.settled_qty) || 0}・訂購中 ${Number(r.reserved_qty) || 0}${r.status === 'active' ? `・尚待購買 ${Number(r.to_buy_qty) || 0}` : ''}</span>` : ''}</td>
          <td style="padding:4px;text-align:center">${escHtml(_PD_PREF_LABEL[r.fulfillment_pref] || r.fulfillment_pref)}</td>
          <td style="padding:4px;text-align:center">${escHtml(_PD_ROW_STATUS[r.status] || r.status)}</td>
          <td style="padding:4px;text-align:center">${escHtml(_PD_CONSENT_LABEL[r.notify_consent] || '—')}${r.restock_notify === 'accepted' ? '<br><span style="font-size:11px;color:#16a34a">LINE 已受理通知</span>' : (r.restock_notify === 'in_progress' ? '<br><span style="font-size:11px;color:#f59e0b">通知處理中</span>' : '')}</td>
          <td style="padding:4px;text-align:center">${escHtml(fmtDemandTime(r.created_at))}</td>
          <td style="padding:4px;text-align:center">${escHtml(fmtDemandTime(r.updated_at))}</td>
          <td style="padding:4px;text-align:center">${escHtml(fmtDemandTime(r.expires_at))}</td></tr>`).join('') : '<tr><td colspan="8" style="padding:10px;text-align:center;color:var(--text-muted,#64748b)">尚無登記</td></tr>';
}
function _pdApplyDetail(d, err) {
  const head = document.getElementById('pd-detail-head');
  const tbody = document.querySelector('#pd-detail-table tbody');
  if (!head || !tbody) return;
  if (!d) { _pdSetText(head, err === 'PRODUCT_NOT_FOUND' ? '商品已不存在' : '明細載入失敗'); if (tbody.dataset.h !== '') { tbody.innerHTML = ''; tbody.dataset.h = ''; } return; }
  const _sub = _pdQtySubText(d); // C6.2：份數拆分（只有出現訂單連動時才顯示）
  _pdSetText(head, `${d.product.name}：有效登記 ${d.active_users} 人、期望 ${d.total_qty} 份${_sub ? `（${_sub}）` : ''}`);
  const html = _pdDetailRowsHtml(d);
  if (tbody.dataset.h !== html) { tbody.innerHTML = html; tbody.dataset.h = html; }
}

// ── R54.4／MBV2-HF1-C4：LINE 補貨通知（店家手動：選商品 → 選取餐方式與日期 → 伺服器計算名單 → 預覽 → 確認發送）──
// 名單只由伺服器計算；發送使用伺服器保存的預覽批次。狀態「LINE 已受理」不代表顧客已收到或已讀。
// C6.3 延伸：none（本週期沒有任何同意紀錄：登記時未勾選、通知當時不可用、或既有登記從未訂閱）明確顯示「未訂閱」，不再只顯示破折號；值一律來自後端 notify_consent
const _PD_CONSENT_LABEL = { granted: '已同意', revoked: '已撤回', reconfirm_required: '需重新確認', expired: '週期已結束', none: '未訂閱' };
const _RN_EXCL_LABEL = {
  already_notified: '本週期已通知（LINE 已受理）', possibly_notified: '本週期已有送出紀錄（結果待確認），不再以其他 key 發送', in_other_batch: '已在其他批次處理', no_consent: '未同意通知', consent_revoked: '已撤回同意',
  consent_reconfirm_required: '同意需重新確認（匯入／舊版）', expired: '登記已過期', cancelled: '登記已取消', not_active: '登記非有效',
  not_friend: '非好友或已封鎖', friend_unknown: '好友狀態不明', member_not_found: '會員資料不存在', pref_mismatch: '取餐偏好不符',
  product_not_orderable: '商品在所選日期／方式不可訂購', config_incomplete: '通知未啟用或設定不完整',
  collect_disabled: '商品已關閉補貨登記收集', link_mismatch: '連結／店別設定與目前不符（已作廢，請重新預覽）', retry_window_expired: '已超過重試期限',
};
const _RN_BATCH_STATUS = { previewed: '已預覽（尚未發送）', sending: '發送中', paused: '已暫停（待店家續送）', completed: '已完成', cancelled: '已取消', expired: '預覽已逾時' };
const _RN_DEL_STATUS = { pending: '待發送', sending: '發送中', retry_wait: '待重試', held: '暫停（未受理）', accepted: 'LINE 已受理', unknown: '結果待確認', failed: '失敗', blocked: '發送前已擋下', excluded: '排除', cancelled: '已取消' };
const _RN_PAUSE = { auto_disabled: '自動通知已關閉（未送出項目已暫停；可由店家明確續送接手）', auto_epoch_stale: '自動通知曾關閉後重新開啟，舊批次不再自動發送（未送出項目已暫停並釋放名額；可由店家明確續送接手）', auto_product_not_participating: '商品已退出自動通知，舊批次不再自動發送（未送出項目已暫停；可由店家明確續送接手）', auto_product_version_stale: '商品曾退出後重新加入自動通知，舊批次不再自動發送（未送出項目已暫停；可由店家明確續送接手）', auto_version_unproven: '無法確認此自動批次的版本（升級前資料），不自動續送；請確認後由店家明確續送', auto_event_mismatch: '自動批次與觸發事件不一致，已停止自動發送', auto_imported: '由備份匯入，須確認後續送', preview_expired: '預覽已逾時，未發送（不會自動重建預覽）', legacy_unverified: '升級前留下的未確認預覽，無法確認版本，已停止（不會自動發送）', server_restart: '服務曾重新啟動，請確認後續送', retry_pending: '尚有待重試項目', auth_error: 'LINE 權杖錯誤', monthly_limit: 'LINE 訊息額度已用完', not_configured: 'LINE 權杖未設定', send_disabled: '通知發送已關閉', config_incomplete: '必要設定不完整', imported: '由備份匯入，須確認後續送', worker_error: '執行錯誤', send_gen_stale: '「補貨通知發送」總開關曾關閉後重新開啟，本批次逐品不再自動發送（曾交給 LINE 者保留 key 與紀錄；需店家再明確續送）', send_gen_unproven: '無法確認此本批次逐品工作的發送授權（例如升級前或其他版本期間被續送），不自動發送；請確認後由店家明確續送', link_mismatch: '連結或店別設定與目前不符，已停止：未送出項目已作廢，請重新預覽；已送出或結果不明者保留紀錄、不補送' };
function _rnTodayTaipei() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
// ── R54.4／MBV2-HF1-C6：恢復販售自動補貨通知（後台）──
const _RA_REASON = {
  auto_disabled: '自動通知已關閉', auto_reenabled_new_baseline: '自動通知曾關閉後重新開啟（新基線，不追發）', event_stale: '事件過久未處理，不再發送',
  send_disabled: '補貨通知發送總開關關閉', config_incomplete: '必要設定不完整', product_missing: '商品已不存在', product_not_participating: '商品未參與自動通知',
  no_eligible_recipient: '沒有合格且同意的登記', collect_disabled: '商品已關閉補貨登記收集', no_mode_sendable: '沒有可發送的取餐方式',
  // C6.1
  product_version_stale: '商品曾退出後重新加入自動通知（新基線，不追發）', auto_epoch_stale: '自動通知曾關閉後重新開啟（舊批次不再自動發送）',
  auto_product_not_participating: '商品已退出自動通知', auto_product_version_stale: '商品曾退出後重新加入自動通知（舊批次不再自動發送）',
  auto_version_unproven: '無法確認版本（升級前資料）', preview_expired: '預覽已逾時（不重建預覽）', link_mismatch: '連結或店別設定與預覽時不符',
  legacy_event_unverified: '升級前留下的事件無法確認版本，待店家確認（未自動發送）', legacy_preview_unverified: '升級前留下的未確認預覽無法確認版本，待店家確認（未自動發送）',
  legacy_unverified: '升級前資料無法確認版本', no_eligible_recipient_at_confirm: '確認時已沒有合格登記（0 則）',
};
const _RA_STATUS = { queued: '排隊中', processing: '處理中', completed: '已建立通知批次', skipped: '未發送', cancelled: '已取消', failed: '處理失敗', needs_review: '待店家確認（未自動發送）',
  merge_queued: '排隊中（合併）', merge_processing: '入組中（合併）', // C6.3
  op_queued: '排隊中（本批次逐品）', op_processing: '處理中（本批次逐品）', op_merge_queued: '排隊中（本批次合併）', op_merge_processing: '入組中（本批次合併）' }; // C6.3 延伸
// ── R54.4／MBV2-HF1-C6.3：合併通知 ──
Object.assign(_RA_REASON, {
  merge_disabled: '合併開關已關閉（尚未送出的合併通知作廢，不改成逐商品補發）', merge_gen_stale: '合併設定已變更（舊的合併工作不再發送）', send_gen_stale: '「補貨通知發送」總開關曾關閉後重新開啟（舊的合併工作不再發送；曾交給 LINE 者保留紀錄，可由店家明確續送）', send_gen_unproven: '建立於舊版程式執行期間，無法確認期間「補貨通知發送」總開關未曾切換（不自動發送；曾交給 LINE 者保留紀錄，可由店家明確續送）', group_stale: '截止後超過 12 小時未處理，不再發送',
  no_eligible_member: '送出前已沒有合格商品（不呼叫 LINE）', ordering_in_progress: '本週期份數已在訂購中', staff_cancelled: '店家取消', staff_cancelled_after_attempt: '店家取消（曾交給 LINE，保留紀錄）',
  rollback_prepare: '回退前安全處理', imported: '由備份匯入（只保留歷史）', duplicate_in_group: '同一群組已有此登記', in_other_batch: '已在其他通知處理',
});
const _RM_STATUS = { collecting: '收集中（等候約 60 秒）', op_collecting: '收集中（本批次專屬，等候約 60 秒）', due: '已到期、待送出', sending: '送出中', retry_wait: '待重試（同一則、同一把 key）', accepted: 'LINE 已受理', failed: '失敗',
  unknown: '結果待確認（可能已送出）', held: '暫停（未受理）', paused: '暫停（內容或設定已改變）', cancelled: '已取消', empty: '未發送（沒有合格商品）' };
function _rmReason(r) {
  const s = String(r || ''); if (!s) return '';
  if (s.startsWith('member_changed:')) return '首次送出後商品或登記已改變（' + (_RN_EXCL_LABEL[s.slice(15)] || _RA_REASON[s.slice(15)] || s.slice(15)) + '），原訊息不能安全重試';
  if (s.startsWith('product_not_orderable:')) return '商品在通知日期／方式已不可訂購（' + s.slice(22) + '）';
  return _RA_REASON[s] || _RN_EXCL_LABEL[s] || _RN_PAUSE[s] || s;
}
let _rmBusy = false;
async function rnMergeLoad() {
  const owner = _pdOwnerKey();
  try {
    const res = await apiFetch('/api/product-demand-admin/restock/auto/merge', { cache: 'no-store' });
    if (!res || typeof res.json !== 'function') return;
    const j = await res.json(); if (!j.success || _pdOwnerKey() !== owner) return;
    const c = j.data;
    const el = document.getElementById('pd-set-merge'); if (el && !_rmBusy) el.checked = !!c.enabled;
    const st = document.getElementById('pd-merge-state');
    if (st) {
      const why = { auto_disabled: '「恢復販售時自動發送補貨通知」未開啟', send_disabled: '「LINE 補貨通知發送」總開關未開啟', config_incomplete: '必要設定不完整', no_participating_products: '尚未勾選參與商品' };
      st.textContent = !c.enabled ? '目前：關閉（自動通知照原本方式逐商品立即發送）'
        : (c.effective ? `目前：開啟（同一位顧客 60 秒內恢復販售的商品合併成一則；收集中 ${c.collecting_groups}、待重試 ${c.retrying_groups}、需處理 ${c.attention_groups}）`
          : '目前：開啟，但尚未生效——' + (c.ineffective_reasons || []).map((k) => why[k] || k).join('、') + '（合併開關不會代替或自動打開這些設定）');
    }
    const ru = document.getElementById('pd-merge-rules');
    if (ru && c.rules) ru.innerHTML = Object.values(c.rules).map((t) => `・${escHtml(t)}`).join('<br>') + '<br>・「LINE 已受理」只代表 LINE API 已受理，不代表顧客已收到或已讀。';
  } catch (e) { /* 讀取失敗不影響其他功能 */ }
}
async function rnMergeToggle(on, el) {
  if (on && !confirm('開啟「同一位顧客的補貨通知合併發送（等候約 60 秒）」？\n\n・只合併之後新發生的「恢復販售自動通知」，不追發已可售商品或過去的事件\n・同一位顧客、同一供應日期與取餐方式的商品合併成一則（第一項入組後固定等候約 60 秒）\n・手動「預覽 → 確認發送」不受影響\n・仍需開啟「LINE 補貨通知發送」與「恢復販售時自動發送補貨通知」')) { if (el) el.checked = false; return; }
  if (!on && !confirm('關閉合併發送？\n\n尚未送出的合併通知會作廢（不會改成逐商品補發）；已交給 LINE 的會保留紀錄並暫停。之後的新事件照原本方式逐商品發送。')) { if (el) el.checked = true; return; }
  _rmBusy = true; if (el) el.disabled = true;
  try {
    const res = await apiFetch('/api/product-demand-admin/restock/auto/merge', { method: 'PATCH', body: JSON.stringify({ enabled: !!on }) });
    if (!res || typeof res.json !== 'function') throw new Error((res && res.body && res.body.message) || '儲存失敗');
    const j = await res.json();
    if (!j.success) throw new Error(j.message || '儲存失敗');
    const d = j.data;
    showToast(on ? '已開啟合併發送' : `已關閉合併發送${d.invalidated_groups ? `（作廢 ${d.invalidated_groups} 則尚未送出的合併通知）` : ''}${d.paused_groups ? `；${d.paused_groups} 則已交給 LINE 者暫停保留紀錄` : ''}`, 'success');
  } catch (e) { showToast(e.message || '儲存失敗', 'error'); if (el) el.checked = !on; }
  finally { _rmBusy = false; if (el) el.disabled = false; rnMergeLoad(); }
}
async function rnMergeGroups() {
  const box = document.getElementById('pd-merge-groups'); if (!box) return;
  try {
    const res = await apiFetch('/api/product-demand-admin/restock/merge/groups?limit=30', { cache: 'no-store' });
    const j = await res.json(); if (!j.success) throw new Error(j.message || '');
    const T = j.data.totals;
    const head = `<div style="margin-bottom:4px">實際訊息 ${T.messages} 則・API 嘗試 ${T.api_attempts} 次・收件人 ${T.recipients} 位・商品對應 ${T.product_mappings} 項（${escHtml(T.note)}）</div>`;
    box.innerHTML = head + (j.data.groups.length ? `<table style="width:100%;border-collapse:collapse;font-size:11px"><thead><tr><th style="text-align:left">類型</th><th>會員</th><th>日期／取餐方式</th><th>等候窗口</th><th>商品</th><th>狀態</th><th>嘗試</th><th></th></tr></thead><tbody>${j.data.groups.map((g) => `<tr data-group="${escHtml(g.group_uuid)}" style="border-top:1px solid var(--border,#334155)">
      <td>合併通知${g.import_source ? '（匯入歷史）' : ''}</td><td>${escHtml(g.member)}</td><td>${escHtml(g.supply_date)}・${g.fulfillment_mode === 'delivery' ? '外送' : '外帶自取'}</td>
      <td>${escHtml(fmtDemandTime(g.window.start))}～${escHtml(fmtDemandTime(g.window.due))}</td>
      <td>${g.products.map((p) => `${escHtml(p.name)}${p.status === 'removed' ? `<span style="color:#b45309">（已排除：${escHtml(_rmReason(p.exclusion_reason))}）</span>` : ''}`).join('<br>')}</td>
      <td>${escHtml(_RM_STATUS[g.status] || g.status)}${g.reason ? '<br>' + escHtml(_rmReason(g.reason)) : ''}${g.pause_reason ? '<br>' + escHtml(_rmReason(g.pause_reason)) : ''}${g.error_code ? `<br><span style="color:var(--text-muted,#64748b)">${escHtml(g.error_code)}</span>` : ''}</td>
      <td>${g.attempt_count}/${g.max_attempts}</td>
      <td>${['unknown', 'held', 'paused'].includes(g.status) && !g.import_source && !g.retry_window_expired ? `<button class="btn-secondary" style="font-size:11px;padding:1px 6px" onclick="rnMergeResume('${escHtml(g.group_uuid)}')">續送</button>` : ''}
          ${['collecting', 'due', 'retry_wait', 'unknown', 'held', 'paused'].includes(g.status) ? `<button class="btn-secondary" style="font-size:11px;padding:1px 6px" onclick="rnMergeCancel('${escHtml(g.group_uuid)}')">取消</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<div style="color:var(--text-muted,#64748b)">尚無合併通知紀錄</div>');
  } catch (e) { box.textContent = '紀錄載入失敗'; }
}
async function rnMergeResume(gu) {
  if (!confirm('以「同一則訊息、同一把 retry key」續送這則合併通知？\n（若 LINE 先前已受理，會顯示為已受理，不會重複發送；內容中的商品或登記已改變時會拒絕續送）')) return;
  try {
    const res = await apiFetch(`/api/product-demand-admin/restock/merge/groups/${encodeURIComponent(gu)}/resume`, { method: 'POST', body: '{}' });
    const j = await res.json(); if (!j.success) throw new Error(j.message || '續送失敗');
    showToast('已續送：' + (_RM_STATUS[j.data.status] || j.data.status || ''), 'success');
  } catch (e) { showToast(e.message || '續送失敗', 'error'); }
  rnMergeGroups(); rnMergeLoad();
}
async function rnMergeCancel(gu) {
  if (!confirm('取消這則合併通知？\n尚未送出的會釋放名額；已交給 LINE 的會保留紀錄（不會換 key 重送，也不會改成逐商品通知）。')) return;
  try {
    const res = await apiFetch(`/api/product-demand-admin/restock/merge/groups/${encodeURIComponent(gu)}/cancel`, { method: 'POST', body: '{}' });
    const j = await res.json(); if (!j.success) throw new Error(j.message || '取消失敗');
    showToast('已取消', 'success');
  } catch (e) { showToast(e.message || '取消失敗', 'error'); }
  rnMergeGroups(); rnMergeLoad();
}
const _RA_SRC = { line_settings: 'LINE 商品設定', line_status: 'LINE 販售狀態', product_enabled: '商品上架', bulk_reset_sold_out_today: '重置今日完售（批量）' };
let _raBusy = false;
function _raReasonText(r) {
  const s = String(r || '');
  if (!s) return '';
  if (_RA_REASON[s]) return _RA_REASON[s];
  if (s.startsWith('date_not_orderable:')) return '供應日期已不可訂購（' + s.slice(19) + '）';
  return s.split(',').map((x) => _RA_REASON[x] || x).join('、');
}
async function rnAutoLoad() {
  // C6.1 列表操作優化：開關與參與狀態改由共用流程套用（較早發出的讀取不覆蓋稍後成功的儲存；換身分後不寫入）；
  //   摘要（#pd-auto-state）統一由 _pdApRenderSummary 顯示，分子分母使用同一個商品列表範圍。
  // C6.1 UI 時序補修：發出時取讀取序號（與 /snapshot、確認 GET 共用）；較舊的回應（含失敗）不覆蓋已套用的較新資料
  const ctx = { mutSeq: _pdAuto.mut.seq, owner: _pdOwnerKey(), gen: _pdAuto.ap.gen, rseq: ++_pdAuto.ap.readSeq };
  const stillMine = () => _pdOwnerKey() === ctx.owner && _pdAuto.ap.gen === ctx.gen;
  try {
    const res = await apiFetch('/api/product-demand-admin/restock/auto', { cache: 'no-store' });
    if (!res || typeof res.json !== 'function') { if (stillMine()) _pdApReadFail(ctx); return; }
    const j = await res.json();
    if (!stillMine()) return;
    if (!j.success) { _pdApReadFail(ctx); return; }
    const c = j.data;
    _pdApApply(_pdApNorm(c), '', ctx);
    const ru = document.getElementById('pd-auto-rules');
    if (ru) ru.innerHTML = ['trigger', 'modes', 'date', 'not_triggered', 'consent', 'master_switch', 'baseline'].map((k) => `・${escHtml(c.rules[k])}`).join('<br>') + '<br>・狀態「LINE 已受理」只代表 LINE API 已受理，不代表顧客已收到或已讀。';
  } catch (e) { if (stillMine()) _pdApReadFail(ctx); /* 讀取失敗不影響其他功能 */ }
  rnMergeLoad(); // C6.3：合併開關狀態（獨立讀取；失敗不影響自動通知設定）
}
async function rnAutoToggle(on, el) {
  if (on && !confirm('開啟「恢復販售時自動發送補貨通知」？\n\n・只對勾選參與的商品生效（預設不參與）\n・只在店家明確恢復販售或增加可售額度、使商品變為可訂購時發送\n・供應日期為各取餐方式的最近可訂購日期（伺服器依台北時間、截止時間、行事曆、休息日、預訂範圍與額度計算）\n・開啟時只建立觀測基線，目前已可售的商品不會追發\n・仍需開啟「補貨通知發送」總開關')) { if (el) el.checked = false; return; }
  _raBusy = true; if (el) el.disabled = true;
  _pdMutBegin('autocfg'); // C6.1 列表操作優化：儲存期間較早發出的讀取不覆蓋全店開關
  const gen = _pdAuto.ap.gen;
  try {
    const res = await apiFetch('/api/product-demand-admin/restock/auto', { method: 'PATCH', body: JSON.stringify({ enabled: !!on }) });
    if (!res || typeof res.json !== 'function') throw new Error((res && res.body && res.body.message) || '儲存失敗');
    const j = await res.json();
    if (!j.success) throw new Error(j.message || '儲存失敗');
    if (_pdAuto.ap.gen === gen && j.data) { const A = _pdAuto.ap; A.enabled = !!j.data.enabled; A.enabledAt = j.data.enabled_at || null; _pdApRenderAll(); }
    showToast(on ? '已開啟恢復販售自動通知（已建立觀測基線）' : `已關閉恢復販售自動通知${j.data.cancelled_events ? `（取消 ${j.data.cancelled_events} 筆未處理事件）` : ''}；執行中的自動批次會在下一筆送出前暫停`, 'success');
  } catch (e) { showToast(e.message || '儲存失敗', 'error'); if (el) el.checked = !on; }
  finally { _raBusy = false; if (el) el.disabled = false; _pdMutEnd('autocfg'); rnAutoLoad(); pdAutoRefreshNow('mutation'); }
}
// C6.1 列表操作優化：明細的參與勾選與列表共用同一份狀態（不再為每次開啟明細另送 GET）；
//   參與狀態隨既有自動更新（/snapshot）一併讀取。保留舊函式名稱供既有呼叫。
function rnAutoProductState(pid) { void pid; _pdApRenderDetail(); }
function rnAutoProduct(pid, on, el) { return pdAutoPartToggle(pid, on, el); }
async function rnAutoEvents() {
  const box = document.getElementById('pd-auto-events'); if (!box) return;
  try {
    const res = await apiFetch('/api/product-demand-admin/restock/auto/events?limit=30');
    const j = await res.json(); if (!j.success) throw new Error(j.message || '');
    box.innerHTML = j.data.length ? `<table style="width:100%;border-collapse:collapse;font-size:11px"><thead><tr><th style="text-align:left">觸發時間</th><th>商品</th><th>觸發來源</th><th>日期／取餐方式</th><th>狀態</th><th>結果與原因</th></tr></thead><tbody>${j.data.map((e) => `<tr data-event="${escHtml(e.event_uuid)}" style="border-top:1px solid var(--border,#334155)">
      <td>${escHtml(fmtDemandTime(e.created_at))}</td><td>${escHtml(e.product_name)}</td><td>${escHtml(_RA_SRC[e.trigger_source] || e.trigger_source)}</td>
      <td>${e.modes.map((m) => `${escHtml(m.date)}・${m.mode === 'delivery' ? '外送' : '外帶自取'}`).join('<br>')}</td>
      <td>${escHtml(_RA_STATUS[e.status] || e.status)}</td>
      <td>${escHtml(_raReasonText(e.reason))}${(e.details || []).map((d) => `<div>${d.mode === 'delivery' ? '外送' : '外帶'}：${d.result === 'merged' ? `已合併入組 ${Number(d.joined || 0)} 位、排除 ${Number(d.excluded || 0)}` : (d.result === 'batch' || d.result === 'existing_batch' ? `已排入 ${Number(d.queued || 0)} 位、排除 ${Number(d.excluded || 0)}` : escHtml(_raReasonText(d.reason)))}${d.exclusions && Object.keys(d.exclusions).length ? '（' + Object.entries(d.exclusions).map(([k, v]) => escHtml((_RN_EXCL_LABEL[k] || k) + ' ' + v)).join('、') + '）' : ''}</div>`).join('')}</td></tr>`).join('')}</tbody></table>` : '<div style="color:var(--text-muted,#64748b)">尚無自動通知紀錄</div>';
  } catch (e) { box.textContent = '紀錄載入失敗'; }
}
async function pdExportCsv(type) {
  const qs = new URLSearchParams({ type: type === 'summary' ? 'summary' : 'details' });
  const st = document.getElementById('pd-export-status')?.value || ''; if (st && type !== 'summary') qs.set('status', st);
  const f = document.getElementById('pd-export-from')?.value || ''; if (f) qs.set('from', f);
  const t = document.getElementById('pd-export-to')?.value || ''; if (t) qs.set('to', t);
  if (type === 'summary' && st === 'active') qs.set('only_active', '1');
  try {
    const res = await apiFetch('/api/product-demand-admin/export.csv?' + qs.toString());
    if (!res.ok) throw new Error('匯出失敗');
    const blob = await res.blob();
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = (type === 'summary' ? '補貨需求統計' : '補貨需求明細') + '-' + _rnTodayTaipei().replace(/-/g, '') + '.csv';
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    showToast(`已匯出 ${res.headers.get('X-Export-Rows') || 0} 筆${res.headers.get('X-Export-Truncated') ? '（已達上限，請縮小篩選範圍）' : ''}`, 'success');
  } catch (e) { showToast(e.message || '匯出失敗', 'error'); }
}
async function loadRestockCapability() {
  const box = document.getElementById('pd-restock-cap');
  if (!box) return;
  // C4.2：通知能力隨自動更新（/snapshot）一併讀取與套用；保留此函式名稱供既有呼叫
  pdAutoRefreshNow('manual');
}
async function saveRestockSendEnabled(on) {
  const chk = document.getElementById('pd-set-notify');
  _pdMutBegin('notify');
  if (chk) chk.disabled = true;
  try {
    const res = await apiFetch('/api/product-demand-admin/restock/settings', { method: 'PATCH', body: JSON.stringify({ send_enabled: !!on }) });
    const json = await res.json();
    if (!json.success) throw new Error(json.message || '儲存失敗');
    showToast(on ? '已開啟 LINE 補貨通知發送' : '已關閉 LINE 補貨通知發送', 'success');
  } catch (e) { showToast(e.message || '儲存失敗', 'error'); if (chk) chk.checked = !on; }
  finally { if (chk) chk.disabled = false; _pdMutEnd('notify'); }
  pdAutoRefreshNow('mutation');
}
function restockPanelHtml(prod) {
  // C4.5：日期預設空白，待伺服器回傳可供應日期後才預選（不依操作電腦的日期）
  setTimeout(() => { try { rnAutoProductState(prod.product_id); } catch (e) {} }, 0); // C6.1：依共用狀態顯示（未知時為載入狀態）
  return `<div id="rn-panel" data-pid="${prod.product_id}" style="margin-top:14px;padding:12px;border:1px solid var(--border,#334155);border-radius:10px">
    <div style="font-size:12px;margin-bottom:8px"><label style="display:inline-flex;gap:6px;align-items:center;cursor:pointer"><input type="checkbox" id="rn-auto-product" data-pid="${prod.product_id}" disabled aria-describedby="rn-auto-product-note" onchange="rnAutoProduct(${prod.product_id}, this.checked, this)"> 🤖 此商品參與「恢復販售自動通知」</label>
      <span id="rn-auto-product-note" role="status" aria-live="polite" style="color:var(--text-muted,#64748b);margin-left:6px">載入中…</span>
      <div style="color:var(--text-muted,#64748b);margin-top:2px">與商品列表「恢復販售通知」欄是同一個設定。勾選只儲存參與設定，不會立即發送。</div></div>
    <div style="font-weight:700;margin-bottom:8px">🔔 補貨通知（店家手動發送）</div>
    <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;font-size:13px">
      <label>取餐方式 <select id="rn-mode" class="form-input" style="width:auto"><option value="takeout">外帶自取</option><option value="delivery">外送</option></select></label>
      <label>供應日期 <input type="date" id="rn-date" class="form-input" style="width:auto" value=""></label>
      <button class="btn-secondary" id="rn-preview-btn" style="font-size:12px;padding:4px 12px" disabled onclick="restockPreview(${prod.product_id})">預覽通知</button>
    </div>
    <div id="rn-date-msg" role="status" aria-live="polite" style="font-size:12px;margin-top:6px;color:var(--text-muted,#64748b)">檢查可供應日期中…</div>
    <div style="font-size:11px;color:var(--text-muted,#64748b);margin-top:6px">名單由伺服器依最新登記、同意、好友狀態與販售規則計算。此區為手動發送：須由店家預覽並按「確認發送」才會發送。另外，商品已勾選「恢復販售通知」且全店自動通知與發送總開關都已開啟時，店家恢復販售或增加可售額度、使商品變為可訂購，系統會依自動通知的資格與規則另行發送；未參與自動通知的商品，修改庫存或狀態不會自動發送。登記與通知都不建立訂單、不保留商品。</div>
    <div id="rn-preview" style="margin-top:10px"></div>
    <div id="rn-batches" style="margin-top:10px"></div>
  </div>`;
}
// ── R54.4／MBV2-HF1-C4.5：選擇日期時立即防呆 ──
//   - 以伺服器（Asia/Taipei）的唯讀日期檢查為準（GET /restock/date-options；不建立批次、不寫入）；一次取得今天起到
//     可預訂範圍結束的每日結果，之後選日期在本機比對，不逐日查詢。規則與預覽／確認／每筆發送相同（evaluateProductOrderability）。
//   - 初次開啟依規則預選第一個可供應日期；之後使用者選的日期失效時只提示重新選擇，不在背景改掉。
//   - 檢查中、空白或無效日期時停用「預覽通知」；更換日期／商品／取餐方式立即讓舊預覽與確認按鈕失效，晚到的舊回應不得恢復。
//   - 跨午夜或回到頁面：隨既有自動更新（不另開輪詢、不重疊）最多每分鐘重讀一次，更新日期限制並重新檢查，保留其他輸入。
const _rn = { pid: null, gen: 0, optSeq: 0, opt: null, optKey: '', optAt: 0, optInflight: false, userPicked: false, pvSeq: 0, pvKey: '' };
const RN_OPT_MAX_AGE_MS = 60000;
const _RN_DATE_REASON = {
  date_in_past: '此日期已過，請選擇其他供應日期',
  cutoff_sold_out: '今日已超過接單時間', no_slots_today: '今日已超過接單時間', sale_window_ended: '今日販售時段已結束',
  closed_day: '此日期為店休日', calendar_closed: '此日期為特殊休假日', today_closed: '今日 LINE 點餐休息', calendar_mode_closed: '此日期此取餐方式暫停服務',
  future_date_not_open: '此日期未開放預訂', mode_closed: '此取餐方式目前關閉', line_disabled: 'LINE 點餐目前暫停',
  preorder_limit_exceeded: '超出可預訂範圍', invalid_date: '日期格式不正確',
};
function _rnFmtDate(ymd) {
  const [y, m, d] = String(ymd || '').split('-').map(Number);
  if (!y) return '';
  const w = ['日', '一', '二', '三', '四', '五', '六'][new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${m}/${d}（週${w}）`;
}
function _rnKey(pid, mode) { return `${pid}|${mode}`; }
function _rnInputs() {
  const m = document.getElementById('rn-mode'), d = document.getElementById('rn-date'), panel = document.getElementById('rn-panel');
  return { pid: panel ? Number(panel.dataset.pid) : null, mode: m ? m.value : '', date: d ? d.value : '' };
}
// 舊預覽、確認按鈕一律失效（日期、商品、取餐方式改變）
function _rnInvalidatePreview() {
  _rn.pvSeq++; _rn.pvKey = '';
  const out = document.getElementById('rn-preview'); if (out) out.innerHTML = '';
}
// 依目前輸入與已取得的日期檢查結果更新提示與「預覽通知」按鈕
function _rnEvaluate() {
  const btn = document.getElementById('rn-preview-btn'), msg = document.getElementById('rn-date-msg'), din = document.getElementById('rn-date');
  if (!btn || !msg || !din) return { ok: false };
  const inp = _rnInputs();
  const o = _rn.opt;
  const setMsg = (html, color) => { if (msg.dataset.h !== html) { msg.innerHTML = html; msg.dataset.h = html; } msg.style.color = color || 'var(--text-muted,#64748b)'; };
  if (!o || _rn.optKey !== _rnKey(inp.pid, inp.mode)) { btn.disabled = true; setMsg(_rn.optInflight ? '檢查可供應日期中…' : '尚未取得可供應日期，請稍候或重新整理。'); return { ok: false }; }
  if (din.min !== o.range.from) din.min = o.range.from;
  if (din.max !== o.range.to) din.max = o.range.to;
  const next = (after) => o.dates.find(x => x.ok && (!after || x.date > after));
  const nextHint = (after) => { const n = next(after); return n ? `　下一個可供應日期：<strong>${escHtml(_rnFmtDate(n.date))}</strong> <button type="button" class="btn-secondary" id="rn-use-next" data-date="${escHtml(n.date)}" style="font-size:11px;padding:1px 8px">改選此日期</button>` : '　目前沒有可供應的日期。'; };
  if (!inp.date) { btn.disabled = true; setMsg(`請選擇供應日期。${nextHint('')}`); return { ok: false }; }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(inp.date)) { btn.disabled = true; setMsg('⚠ 日期格式不正確，請重新選擇。', '#ef4444'); return { ok: false }; }
  let r = o.dates.find(x => x.date === inp.date);
  if (!r) {
    if (inp.date < o.range.from) r = { ok: false, reason: 'date_in_past', message: '' };
    else if (o.checked && o.checked.date === inp.date) r = o.checked;
    else r = { ok: false, reason: 'preorder_limit_exceeded', message: `可預訂到 ${o.range.to}` };
  }
  if (r.ok) { btn.disabled = false; setMsg(`✓ ${escHtml(_rnFmtDate(inp.date))} 可供應（${r.notice_kind === 'preorder' ? '開放預購' : '恢復供應'}）。`, '#16a34a'); return { ok: true }; }
  btn.disabled = true;
  const head = _RN_DATE_REASON[r.reason] || '此日期不可供應';
  const detail = r.message && r.message !== head ? `（${escHtml(r.message)}）` : '';
  setMsg(`⚠ ${escHtml(head)}${detail}${nextHint(r.reason === 'date_in_past' ? '' : inp.date)}`, '#ef4444');
  return { ok: false };
}
// 讀取日期檢查（唯讀）。同一時間只有一個請求；較早請求或已換商品／取餐方式的回應一律丟棄。
async function _rnLoadOptions(reason) {
  const inp = _rnInputs();
  if (inp.pid == null || !inp.mode) return;
  if (_rn.optInflight && reason !== 'change') return; // 背景更新不重疊
  const key = _rnKey(inp.pid, inp.mode), my = ++_rn.optSeq, gen = _rn.gen, owner = _pdOwnerKey();
  _rn.optInflight = true;
  if (_rn.optKey !== key) { _rn.opt = null; _rn.optKey = key; }
  _rnEvaluate();
  let data = null;
  try {
    const q = `product_id=${encodeURIComponent(inp.pid)}&fulfillment_mode=${encodeURIComponent(inp.mode)}${inp.date ? '&date=' + encodeURIComponent(inp.date) : ''}`;
    const res = await apiFetch('/api/product-demand-admin/restock/date-options?' + q, { cache: 'no-store' });
    const json = await res.json();
    if (json && json.success) data = json.data;
  } catch (e) { data = null; }
  if (my !== _rn.optSeq || gen !== _rn.gen || owner !== _pdOwnerKey()) return; // 較早或已失效的回應
  _rn.optInflight = false;
  const now = _rnInputs();
  if (_rnKey(now.pid, now.mode) !== key) return;
  if (!data) { _rnEvaluate(); return; }
  _rn.opt = data; _rn.optAt = Date.now();
  const din = document.getElementById('rn-date');
  // 初次開啟（使用者尚未自行選擇）：依規則預選第一個可供應日期
  if (din && !_rn.userPicked && !din.value && data.first_available) din.value = data.first_available;
  _rnEvaluate();
}
// 自動更新每一輪呼叫：資料過舊（跨午夜、截止時間經過）才重讀，最多每分鐘一次
function _rnMaybeRefresh() {
  if (!document.getElementById('rn-panel')) return;
  if (!_rn.optInflight && Date.now() - _rn.optAt > RN_OPT_MAX_AGE_MS) _rnLoadOptions('tick');
}
function _rnWirePanel(pid) {
  _rn.gen++; _rn.pid = Number(pid); _rn.opt = null; _rn.optKey = ''; _rn.optAt = 0; _rn.optInflight = false; _rn.userPicked = false; _rnInvalidatePreview();
  const m = document.getElementById('rn-mode'), d = document.getElementById('rn-date'), msg = document.getElementById('rn-date-msg');
  if (m) m.addEventListener('change', () => { _rnInvalidatePreview(); _rnLoadOptions('change'); });
  if (d) {
    const onDate = () => { _rn.userPicked = true; _rnInvalidatePreview(); const r = _rnEvaluate(); if (!r.ok && _rn.opt && d.value && !_rn.opt.dates.some(x => x.date === d.value) && d.value > _rn.opt.range.to) _rnLoadOptions('change'); };
    d.addEventListener('input', onDate); d.addEventListener('change', onDate); d.addEventListener('paste', () => setTimeout(onDate, 0));
  }
  if (msg) msg.addEventListener('click', (e) => { const b = e.target && e.target.closest && e.target.closest('#rn-use-next'); if (!b) return; const di = document.getElementById('rn-date'); if (di) { di.value = b.dataset.date; di.dispatchEvent(new Event('change')); } });
  _rnLoadOptions('change');
}
async function restockPreview(pid) {
  const out = document.getElementById('rn-preview');
  if (!out) return;
  const inp = _rnInputs();
  if (inp.pid !== Number(pid) || !_rnEvaluate().ok) return; // 日期未通過檢查：不送出
  const my = ++_rn.pvSeq; const key = `${inp.pid}|${inp.mode}|${inp.date}`; _rn.pvKey = key;
  const btn = document.getElementById('rn-preview-btn'); if (btn) btn.disabled = true;
  out.innerHTML = '計算中…';
  let d = null, err = null;
  try {
    const body = { product_id: pid, fulfillment_mode: inp.mode, supply_date: inp.date };
    const res = await apiFetch('/api/product-demand-admin/restock/preview', { method: 'POST', body: JSON.stringify(body) });
    const json = await res.json();
    if (!json.success) throw new Error(json.message || '預覽失敗');
    d = json.data;
  } catch (e) { err = e; }
  // 送出後日期／商品／取餐方式已改變，或已有較新的預覽：丟棄（不得重新顯示確認按鈕）
  const cur = _rnInputs();
  if (my !== _rn.pvSeq || _rn.pvKey !== key || `${cur.pid}|${cur.mode}|${cur.date}` !== key) return;
  _rnEvaluate();
  const o2 = document.getElementById('rn-preview'); if (!o2) return;
  if (err) { o2.innerHTML = `<span style="color:#ef4444">預覽失敗：${escHtml(err.message)}</span>`; return; }
  const st = d.stats;
  const excl = Object.entries(st.exclusions || {}).filter(([, n]) => n > 0).map(([k, n]) => `${escHtml(_RN_EXCL_LABEL[k] || k)} ${n}`).join('、') || '無';
  const avail = st.available_qty == null ? '未設上限' : `${st.available_qty} 份`;
  // C4.5：「日期／商品不可供應」與「沒有合格收件人」分開顯示
  const supplyBlockers = { send_disabled: '通知發送尚未開啟', config_incomplete: '必要設定不完整', collect_disabled: '商品已關閉補貨登記收集', product_not_orderable: `商品在 ${escHtml(d.supply_date)} ${d.fulfillment_mode === 'delivery' ? '外送' : '外帶自取'}不可訂購（${escHtml(d.orderability.message || d.orderability.reason || '')}）` };
  const sb = d.blockers.filter(b => b !== 'no_eligible_recipient');
  const noRecipient = d.blockers.includes('no_eligible_recipient');
  o2.innerHTML = `<div id="rn-preview-box" data-key="${escHtml(key)}" style="font-size:13px;line-height:1.7">
      <div>通知對應：<strong>${escHtml(d.supply_date)}・${d.fulfillment_mode === 'delivery' ? '外送' : '外帶自取'}</strong>（${d.notice_kind === 'preorder' ? '開放預購' : '恢復供應'}）</div>
      <div>有效補貨登記 <strong id="rn-active">${st.active_users}</strong> 人、期望總份數 <strong>${st.total_qty}</strong> 份（只是需求統計，不代表訂單或庫存保留）</div>
      <div>已同意通知 <strong>${st.consented_users}</strong> 人・本次符合資格 <strong id="rn-eligible">${st.eligible_count}</strong> 人（期望 ${st.eligible_qty} 份）</div>
      <div>目前可用份數：<strong>${avail}</strong>${st.available_less_than_desired ? ' <span style="color:#ef4444">（少於期望總份數，實際以下單時為準）</span>' : ''}</div>
      <div id="rn-excl">排除：${excl}</div>
      <pre id="rn-msg" style="white-space:pre-wrap;background:var(--bg-base,#0f172a);padding:8px;border-radius:8px;font-size:12px;margin:6px 0">${escHtml(d.message_text || '')}</pre>
      ${d.can_send
        ? `<div style="display:flex;gap:8px;align-items:center"><button class="btn-primary" id="rn-confirm-btn" data-key="${escHtml(key)}" style="font-size:12px;padding:5px 14px" onclick="restockConfirm('${d.batch_uuid}', ${pid}, this)">確認發送（${st.eligible_count} 人）</button><span style="font-size:11px;color:var(--text-muted,#64748b)">預覽保留至 ${escHtml(fmtDemandTime(d.preview_expires_at))}；預覽後新登記的會員不會加入本批次。</span></div>`
        : `${sb.length ? `<div id="rn-blocked" style="color:#ef4444">目前不可發送（供應／設定）：${sb.map(b => supplyBlockers[b] || escHtml(b)).join('、')}</div>` : ''}${noRecipient ? `<div id="rn-no-recipient" style="color:#f59e0b">日期可供應，但目前沒有符合資格的收件人（見上方排除原因）。</div>` : ''}`}
    </div>`;
}
async function restockConfirm(batchUuid, pid, btn) {
  // C4.5：預覽之後已改變日期／商品／取餐方式 → 這個確認按鈕已失效
  const ci = _rnInputs();
  if (btn && btn.dataset.key && btn.dataset.key !== `${ci.pid}|${ci.mode}|${ci.date}`) { _rnInvalidatePreview(); showToast('日期或取餐方式已變更，請重新預覽', 'error'); return; }
  if (btn) { btn.disabled = true; btn.textContent = '送出中…'; }
  _pdMutBegin('batch:' + pid);
  try {
    const res = await apiFetch(`/api/product-demand-admin/restock/batches/${encodeURIComponent(batchUuid)}/confirm`, { method: 'POST', body: '{}' });
    const json = await res.json();
    if (!json.success) throw new Error(json.message || '確認失敗');
    showToast(json.data.already ? '此批次已確認過，不會重複發送' : `已開始發送（${json.data.queued} 人）`, 'success');
    const pv = document.getElementById('rn-preview'); if (pv) pv.innerHTML = '';
  } catch (e) { showToast(e.message || '確認失敗', 'error'); if (btn) { btn.disabled = false; btn.textContent = '確認發送'; } }
  finally { _pdMutEnd('batch:' + pid); }
  loadRestockBatches(pid);
}
// C4.2：批次清單由自動更新（/snapshot）一併讀取；舊的獨立 2 秒輪詢移除，改由同一個 timer 在發送中時縮短為 2 秒。
// 保留此函式名稱：店家操作後呼叫＝立即更新一次。
function loadRestockBatches(pid) {
  if (_pdAuto.openPid !== Number(pid)) return;
  pdAutoRefreshNow('mutation');
}
function _pdBatchesHtml(pid, list) {
  if (!list.length) return '<div style="font-size:12px;color:var(--text-muted,#64748b)">尚無已發送的通知批次</div>';
  return `<div style="font-weight:700;font-size:13px;margin-bottom:4px">通知批次</div>` + list.map(b => {
    const c = b.counts;
    const canResume = (b.status === 'paused' || b.status === 'completed') && (c.pending + c.retry_wait + c.held + c.unknown) > 0;
    return `<div class="rn-batch" data-batch="${escHtml(b.batch_uuid)}" style="border-top:1px solid var(--border,#334155);padding:6px 0;font-size:12px">
        <div><span class="rn-source" style="font-size:11px;padding:0 5px;border-radius:4px;background:${b.source === 'auto' ? '#7c3aed' : '#475569'};color:#fff">${b.source === 'auto' ? '自動' + (b.taken_over_by ? '（已人工接手）' : '') : '手動'}</span> <strong>${escHtml(b.supply_date)}・${b.fulfillment_mode === 'delivery' ? '外送' : '外帶自取'}</strong>・<span class="rn-status">${escHtml(_RN_BATCH_STATUS[b.status] || b.status)}</span>${b.pause_reason ? `（${escHtml(_RN_PAUSE[b.pause_reason] || b.pause_reason)}）` : ''}・確認時間 ${escHtml(fmtDemandTime(b.confirmed_at))}</div>
        <div class="rn-counts">LINE 已受理 ${c.accepted}・待發送 ${c.pending}・發送中 ${c.sending}・待重試 ${c.retry_wait}・暫停 ${c.held}・結果待確認 ${c.unknown}・失敗 ${c.failed}・發送前擋下 ${c.blocked}・排除 ${c.excluded}・取消 ${c.cancelled}</div>
        <div style="display:flex;gap:6px;margin-top:4px">
          <button class="btn-secondary" data-act="detail" style="font-size:11px;padding:2px 8px" onclick="restockBatchDetail('${escHtml(b.batch_uuid)}')">明細</button>
          ${canResume ? `<button class="btn-secondary rn-resume" data-act="resume" style="font-size:11px;padding:2px 8px" onclick="restockResume('${escHtml(b.batch_uuid)}', ${pid}, this)">續送未完成項目</button>` : ''}
          ${b.status === 'paused' ? `<button class="btn-secondary" data-act="cancel" style="font-size:11px;padding:2px 8px" onclick="restockCancel('${escHtml(b.batch_uuid)}', ${pid})">取消未送出項目</button>` : ''}
          ${b.tracked ? `<button class="btn-secondary" data-act="effect" style="font-size:11px;padding:2px 8px" onclick="if(typeof av2OpenRestockBatch==='function')av2OpenRestockBatch('${escHtml(b.batch_uuid)}')">📈 成效</button>` : `<span class="rn-untracked" style="font-size:11px;color:var(--text-muted,#64748b)">成效：未建立追蹤</span>`}
        </div>
        <div class="rn-detail" id="rn-detail-${escHtml(b.batch_uuid)}"></div>
      </div>`;
  }).join('') + '<div style="font-size:11px;color:var(--text-muted,#64748b);margin-top:4px">「LINE 已受理」只代表 LINE API 已接受請求，不代表顧客已收到或已讀。已交給 LINE 的請求無法撤回；結果待確認的項目只在 LINE retry key 有效期限（首次嘗試後 24 小時）內以同一把 key 續送，逾期不會換新 key 補送。</div>';
}
// 局部套用批次清單：內容沒變就不動；有變動時保留已展開的批次明細與焦點，並重新讀取展開中的批次明細
function _pdApplyBatches(pid, all, ctx) {
  const A = _pdAuto;
  const list = (all || []).filter(b => b.status !== 'previewed' && b.status !== 'expired');
  A.fastPoll = list.some(b => b.status === 'sending' || b.running);
  if (_pdMutBlocks('batch:' + pid, ctx)) return; // 本輪讀取後店家剛確認／續送／取消：等下一輪
  const box = document.getElementById('rn-batches');
  if (!box) return;
  const html = _pdBatchesHtml(pid, list);
  if (box.dataset.h === html) {
    // C4.3：清單沒變，但有展開中的明細因生命週期改變而丟棄過回應 → 重讀（唯讀）
    box.querySelectorAll('.rn-detail').forEach(el => { const u = el.id.replace(/^rn-detail-/, ''); if (el.dataset.open === '1' && A.batchStale[u]) { delete A.batchStale[u]; restockBatchDetail(u, true); } });
    return;
  }
  const opened = {};
  box.querySelectorAll('.rn-detail').forEach(el => { if (el.dataset.open === '1') opened[el.id] = el.innerHTML; });
  const ae = document.activeElement;
  const fb = ae && box.contains(ae) && ae.closest('.rn-batch') ? { b: ae.closest('.rn-batch').dataset.batch, act: ae.dataset.act } : null;
  box.innerHTML = html; box.dataset.h = html;
  Object.entries(opened).forEach(([id, h]) => {
    const el = document.getElementById(id);
    if (el) { el.innerHTML = h; el.dataset.open = '1'; restockBatchDetail(id.replace(/^rn-detail-/, ''), true); }
  });
  if (fb && fb.act) { const el = box.querySelector(`.rn-batch[data-batch="${CSS.escape(fb.b)}"] [data-act="${fb.act}"]`); if (el) el.focus({ preventScroll: true }); }
}
// C4.3：同一批次的手動（按「明細」）與背景（自動更新）查詢共用有效性判斷：
//   - 每次查詢取得遞增序號；只有序號大於「已套用」的回應（成功或錯誤）能寫入，較早的回應一律丟棄。
//   - 回應時商品、明細版本、自動更新週期（離開分頁／隱藏會失效）、登入身分＋店別必須與送出時相同。
//   - 因生命週期改變而丟棄的查詢標記為待更新，回到分頁的下一輪自動更新會重讀該明細。
async function restockBatchDetail(uuid, quiet) {
  const el = document.getElementById('rn-detail-' + uuid);
  if (!el) return;
  const A = _pdAuto;
  const rec = A.batchReq[uuid] || (A.batchReq[uuid] = { seq: 0, applied: 0 });
  const my = ++rec.seq;
  const ctx = { pid: A.openPid, de: A.detailEpoch, ep: A.epoch, owner: _pdOwnerKey() };
  el.dataset.open = '1';
  let json = null, err = null;
  try {
    const res = await apiFetch(`/api/product-demand-admin/restock/batches/${encodeURIComponent(uuid)}`);
    json = await res.json();
    if (!json || !json.success) throw new Error((json && json.message) || '載入失敗');
  } catch (e) { err = e; }
  const samePanel = A.openPid === ctx.pid && A.detailEpoch === ctx.de;
  const live = samePanel && A.epoch === ctx.ep && _pdOwnerKey() === ctx.owner && _pdTabActive() && !document.hidden;
  if (!live) { if (samePanel && my > rec.applied) A.batchStale[uuid] = true; return; } // 不寫入不適用的面板
  if (my <= rec.applied) return;                                                          // 已有較新的結果
  const cur = document.getElementById('rn-detail-' + uuid); if (!cur) return;
  rec.applied = my; delete A.batchStale[uuid];
  if (err) {
    if (quiet) return; // 背景查詢失敗：保留原本內容
    cur.innerHTML = `<span style="color:#ef4444">${escHtml(err.message)}</span>`; cur.dataset.open = '1';
    return;
  }
  cur.innerHTML = `<table style="width:100%;border-collapse:collapse;font-size:11px;margin-top:4px"><thead><tr><th style="text-align:left">會員</th><th>狀態</th><th>嘗試</th><th>首次嘗試</th><th>代碼</th><th>LINE 請求 ID</th></tr></thead><tbody>${json.data.deliveries.map(d => `<tr style="border-top:1px solid var(--border,#334155)"><td>${escHtml(d.member_display_name || '')} ${escHtml(d.member)}</td><td style="text-align:center">${escHtml(_RN_DEL_STATUS[d.status] || d.status)}${d.exclusion_reason ? `（${escHtml(_RN_EXCL_LABEL[d.exclusion_reason] || d.exclusion_reason)}）` : ''}${d.retry_window_expired ? '（已超過重試期限）' : ''}${d.attempts_exhausted ? `（已達嘗試上限 ${d.attempt_count}／${d.max_attempts}）` : ''}</td><td style="text-align:center">${d.attempt_count}</td><td style="text-align:center">${escHtml(fmtDemandTime(d.first_attempt_at))}</td><td style="text-align:center">${escHtml(d.error_code || '')}${d.last_http_status ? ' / ' + d.last_http_status : ''}</td><td style="text-align:center">${escHtml(d.accepted_request_id || d.line_request_id || '')}</td></tr>`).join('')}</tbody></table>`;
  cur.dataset.open = '1';
}
async function restockResume(uuid, pid, btn) {
  if (btn) btn.disabled = true;
  _pdMutBegin('batch:' + pid);
  try {
    const res = await apiFetch(`/api/product-demand-admin/restock/batches/${encodeURIComponent(uuid)}/resume`, { method: 'POST', body: '{}' });
    const json = await res.json();
    if (!json.success) throw new Error(json.message || '續送失敗');
    showToast(json.data.already ? '此批次正在發送中' : (json.data.resumed ? '已開始續送（沿用原紀錄與 retry key）' : (json.data.message || '沒有可續送的項目')), 'success');
  } catch (e) { showToast(e.message || '續送失敗', 'error'); }
  finally { _pdMutEnd('batch:' + pid); }
  loadRestockBatches(pid);
}
async function restockCancel(uuid, pid) {
  _pdMutBegin('batch:' + pid);
  try {
    const res = await apiFetch(`/api/product-demand-admin/restock/batches/${encodeURIComponent(uuid)}/cancel`, { method: 'POST', body: '{}' });
    const json = await res.json();
    if (!json.success) throw new Error(json.message || '取消失敗');
    showToast('已取消尚未送出的項目', 'success');
  } catch (e) { showToast(e.message || '取消失敗', 'error'); }
  finally { _pdMutEnd('batch:' + pid); }
  loadRestockBatches(pid);
}
// 資料庫存 UTC（datetime('now')），後台以台北時間顯示
function fmtDemandTime(utc) {
  if (!utc) return '';
  const d = new Date(String(utc).replace(' ', 'T') + 'Z');
  if (isNaN(d.getTime())) return String(utc);
  return new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
}

// ── 商品共同販售時段（fix18-10-hotfix30-C1-回退，回退指令第六節）──────────
// 讀取優先順序：
//   1. 優先讀取舊版共同欄位 line_sell_start / line_sell_end。
//   2. 若共同欄位皆空，但新版外帶/外送欄位（line_takeout_sell_*／
//      line_delivery_sell_*）已有資料：兩者相同才轉回共同時間顯示；
//      兩者不同時無法武斷選一組，一律視為「待確認」，暫時顯示不限
//      （等同保留舊共同時間為空）。
// 與 routes/line-orders.js 的 getEffectiveProductSaleWindow() 使用同一套規則，
// 確保管理頁看到的「目前生效時段」與 GET /menu 實際計算結果一致。
function _lpmEffectiveSaleWindow(p) {
  if (p.line_sell_start || p.line_sell_end) {
    return { start: p.line_sell_start || '', end: p.line_sell_end || '' };
  }
  const toS = p.line_takeout_sell_start  || '';
  const toE = p.line_takeout_sell_end    || '';
  const dlS = p.line_delivery_sell_start || '';
  const dlE = p.line_delivery_sell_end   || '';
  if (toS || toE || dlS || dlE) {
    if (toS === dlS && toE === dlE) return { start: toS, end: toE };
    return { start: '', end: '' }; // 兩模式時間不同，待確認，暫不顯示限制時段
  }
  return { start: '', end: '' };
}

// ── R54.4／MBV2-HF1-C1：商品販售標示（三個 LINE 商品分頁共用的唯一解析）────────
// 來源只讀商品實際欄位，純顯示、不改寫任何開關或份數：
//   enabled=0                     → 已停用
//   sale_status=paused            → 暫停販售
//   sale_status=sold_out_indefinitely → 長期下架
//   sale_status=sold_out_today    → 今日完售（隔日自動恢復語意不變）
// 回傳 null 代表商品販售狀態正常（available），由各分頁顯示自己的份數／時段狀態。
// 注意：sale_status 目前只用於 LINE 點餐（routes/line-orders.js），冷藏宅配下單
// （routes/line-shipping.js）不讀 sale_status；宅配表只呈現此標示，不擴大為宅配停售規則。
function resolveLpmSaleMarker(p) {
  if (!p) return null;
  if (p.enabled != null && Number(p.enabled) === 0)
    return { code:'disabled', label:'已停用', cls:'#94a3b8', bg:'rgba(148,163,184,.15)' };
  const ss = p.sale_status || 'available';
  if (ss === 'paused')
    return { code:'paused', label:'暫停販售', cls:'#ef4444', bg:'rgba(239,68,68,.12)' };
  if (ss === 'sold_out_indefinitely')
    return { code:'sold_out_indefinitely', label:'長期下架', cls:'#ef4444', bg:'rgba(239,68,68,.12)' };
  if (ss === 'sold_out_today')
    return { code:'sold_out_today', label:'今日完售', cls:'#ff6d00', bg:'rgba(255,109,0,.12)' };
  return null;
}

// ── LINE 商品狀態計算 ──────────────────────────────────────
function calcLpmStatus(p) {
  // 優先序：已停用 > 暫停販售 > 長期下架 > LINE 未上架 > 今日完售 > 各分頁份數／時段狀態。
  // 暫停／長期下架時不得因剩餘份數充足而顯示「供應充足」或「可預購」。
  const _marker = resolveLpmSaleMarker(p);
  if (_marker && _marker.code !== 'sold_out_today') return _marker;
  if (!p.show_on_line) return { label:'未上架', cls:'#94a3b8', bg:'rgba(148,163,184,.12)' };
  if (_marker) return _marker; // sold_out_today
  // 商品販售時段判斷
  const now = new Date(new Date().toLocaleString('en-US',{timeZone:'Asia/Taipei'}));
  const hhmm = `${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}`;

  if (_lpmTab === 'preorder') {
    // 預購管理 Tab：用 line_preorder_*
    if (!Number(p.line_preorder_enabled)) return { label:'未啟用預購管理', cls:'#94a3b8', bg:'rgba(148,163,184,.12)' };
    const remaining = Math.max(0, Number(p.line_preorder_daily||0) - Number(p.line_preorder_sold||0));
    const low  = Number(p.line_preorder_low_threshold  || 2);
    const high = Number(p.line_preorder_high_threshold || 10);
    if (remaining <= 0)    return { label:'預購已滿', cls:'#ef4444', bg:'rgba(239,68,68,.12)' };
    if (remaining <= low)  return { label:'預購快滿', cls:'#ff6d00', bg:'rgba(255,109,0,.12)' };
    if (remaining >= high) return { label:'可預購', cls:'#06C755', bg:'rgba(6,199,85,.12)' };
    return { label:`可預購(剩${remaining})`, cls:'#3b82f6', bg:'rgba(59,130,246,.12)' };
  }

  // 今日販售 Tab：fix18-10-hotfix30-C1-回退（回退指令第二節）：商品只保留一組
  // 共同販售時段，同時適用外帶與外送，不再分開判斷兩個模式。管理頁狀態欄直接用
  // _lpmEffectiveSaleWindow() 取得目前生效的共同時段，與後端
  // getEffectiveProductSaleWindow() 使用同一套規則（優先舊版共同欄位，見六節）。
  const _sw = _lpmEffectiveSaleWindow(p);
  const saleEnded      = _sw.end   && hhmm >= _sw.end;
  const saleNotStarted = _sw.start && hhmm <  _sw.start;
  if (Number(p.line_sold_out) === 1) return { label:'LINE今日售完', cls:'#ef4444', bg:'rgba(239,68,68,.12)' };
  if (saleEnded)      return { label:'今日售完', cls:'#ef4444', bg:'rgba(239,68,68,.12)' };
  if (saleNotStarted) return { label:'尚未開賣', cls:'#ff6d00', bg:'rgba(255,109,0,.12)' };
  if (!Number(p.line_quota_enabled)) return { label:'販售中（未限額）', cls:'#06C755', bg:'rgba(6,199,85,.12)' };
  const remaining = Number(p.line_quota_remaining ?? Math.max(0, p.line_quota_daily - p.line_quota_sold));
  const low  = Number(p.line_quota_low_threshold  || 2);
  const high = Number(p.line_quota_high_threshold || 10);
  if (remaining <= 0)    return { label:'今日售完', cls:'#ef4444', bg:'rgba(239,68,68,.12)' };
  if (remaining <= low)  return { label:'即將售完', cls:'#ff6d00', bg:'rgba(255,109,0,.12)' };
  if (remaining >= high) return { label:'供應充足', cls:'#06C755', bg:'rgba(6,199,85,.12)' };
  return { label:'販售中', cls:'#3b82f6', bg:'rgba(59,130,246,.12)' };
}

// ── 渲染總表 ──────────────────────────────────────────────
function renderLpmTable(products) {
  const tbody = document.getElementById('lpm-tbody');
  if (!tbody) return;
  document.getElementById('lpm-check-all').checked = false;
  document.getElementById('lpm-selected-count').textContent = '（未選取商品）';
  { const b = document.getElementById('lpm-bss-count'); if (b) b.textContent = '（未選取商品）'; } // C6.3 延伸
  if (!products.length) {
    tbody.innerHTML = _lpmStateRow(LPM_MAIN_COLS, '尚無商品');
    return;
  }
  tbody.innerHTML = products.map(p => {
    // Tab 切換：今日販售 vs 預購管理
    const isPreorderTab = _lpmTab === 'preorder';
    const qEnabled  = isPreorderTab ? (Number(p.line_preorder_enabled) || 0) : (Number(p.line_quota_enabled) || 0);
    const daily     = isPreorderTab ? (Number(p.line_preorder_daily)   || 0) : (Number(p.line_quota_daily)   || 0);
    const sold      = isPreorderTab ? (Number(p.line_preorder_sold)    || 0) : (Number(p.line_quota_sold)    || 0);
    const remaining = qEnabled ? Math.max(0, daily - sold) : '—';
    const low       = isPreorderTab
      ? Number(p.line_preorder_low_threshold  || 2)
      : Number(p.line_quota_low_threshold     || 2);
    const high      = isPreorderTab
      ? Number(p.line_preorder_high_threshold || 10)
      : Number(p.line_quota_high_threshold    || 10);
    // fix18-10-hotfix30-C1-回退（回退指令第六點）：商品只保留一組共同販售時段，
    // 顯示值一律呼叫 _lpmEffectiveSaleWindow()：優先用舊版共同欄位
    // line_sell_start/line_sell_end；若共同欄位皆空但新版外帶/外送欄位有資料，
    // 兩者相同才轉回共同時間顯示，兩者不同則視為待確認、暫時顯示「不限」，
    // 與後端 getEffectiveProductSaleWindow() 使用同一套規則。
    const _sw       = _lpmEffectiveSaleWindow(p);
    const sellStart = _sw.start;
    const sellEnd   = _sw.end;
    const imgSrc    = p.image || '';
    const thumbHtml = imgSrc
      ? `<img src="${escAttr(imgSrc)}" style="width:38px;height:38px;border-radius:6px;object-fit:cover" onerror="this.style.display='none'">`
      : `<div style="width:38px;height:38px;border-radius:6px;background:var(--bg-base,#0f172a);display:flex;align-items:center;justify-content:center;font-size:18px">🍽️</div>`;
    const st = calcLpmStatus(p);
    const rowCls = 'background:var(--bg-card,#1e293b)';
    // 是否正在編輯
    const ed = _lpmEditing[p.id];
    const tdStyle = 'padding:8px 6px;border-bottom:1px solid var(--border,#334155);vertical-align:middle;text-align:center';
    return `<tr id="lpm-row-${p.id}" style="${rowCls}">
      <td style="${tdStyle}"><input type="checkbox" class="lpm-chk" data-id="${p.id}" onchange="lpmUpdateCount()"></td>
      <td style="${tdStyle}">${thumbHtml}</td>
      <td style="${tdStyle};text-align:left;padding-left:10px">
        <div style="font-weight:600;font-size:13px">${escHtml(p.name)}</div>
        <div style="font-size:11px;color:var(--text-muted,#64748b)">${escHtml(p.category||'')}</div>
      </td>
      <td style="${tdStyle}">
        <label style="display:flex;align-items:center;justify-content:center;gap:4px;cursor:pointer">
          <input type="checkbox" ${p.show_on_line?'checked':''} onchange="lpmToggleOnline(${p.id},this.checked)">
        </label>
      </td>
      <td style="${tdStyle}">
        <label style="display:flex;align-items:center;justify-content:center;gap:4px;cursor:pointer" title="啟用後前台依份數顯示狀態">
          <input type="checkbox" ${qEnabled?'checked':''} onchange="lpmToggleQuota(${p.id},this.checked)">
          <span style="font-size:10px;color:${qEnabled?'#06C755':'#94a3b8'}">${qEnabled?'✅':'⬜'}</span>
        </label>
      </td>
      <td style="${tdStyle}">
        ${ed
          ? `<div><input type="number" id="lpm-ed-daily-${p.id}" value="${daily}" min="0" style="width:64px;padding:4px 6px;border:1px solid var(--border,#334155);border-radius:4px;font-size:13px;background:var(--bg-base,#0f172a);color:var(--text-primary,#f1f5f9);text-align:center"><div style="font-size:10px;margin-top:4px"><label style="display:flex;align-items:center;gap:2px;cursor:pointer"><input type="checkbox" id="lpm-ed-qen-${p.id}" ${qEnabled?'checked':''} style="width:12px;height:12px"><span style="font-size:10px;color:var(--text-muted,#64748b)">限額</span></label></div></div>`
          : `<div style="font-weight:600">${qEnabled?daily:'—'}</div><div style="font-size:10px;margin-top:2px;color:${qEnabled?'#06C755':'#94a3b8'}">${qEnabled?'✅ 限額':'⬜ 未限額'}</div>`}
      </td>
      <td style="${tdStyle}">
        <span style="color:#ef4444;font-weight:600">${qEnabled?sold:'—'}</span>
      </td>
      <td style="${tdStyle}">
        <span style="color:${qEnabled&&typeof remaining==='number'&&remaining<=0?'#ef4444':'inherit'};font-weight:600">${qEnabled?remaining:'—'}</span>
      </td>
      <td style="${tdStyle}">
        ${ed ? `<input type="number" id="lpm-ed-low-${p.id}" value="${low}" min="0" style="width:56px;padding:4px 6px;border:1px solid var(--border,#334155);border-radius:4px;font-size:13px;background:var(--bg-base,#0f172a);color:var(--text-primary,#f1f5f9);text-align:center">` : `<span>${low}</span>`}
      </td>
      <td style="${tdStyle}">
        ${ed ? `<input type="number" id="lpm-ed-high-${p.id}" value="${high}" min="0" style="width:56px;padding:4px 6px;border:1px solid var(--border,#334155);border-radius:4px;font-size:13px;background:var(--bg-base,#0f172a);color:var(--text-primary,#f1f5f9);text-align:center">` : `<span>${high}</span>`}
      </td>
      <td style="${tdStyle}" title="商品販售開始時間（同時適用外帶／外送）">
        ${ed ? `<input type="time" id="lpm-ed-sell-start-${p.id}" value="${sellStart}" lang="en-GB" style="width:100px;min-width:100px;box-sizing:border-box;padding:4px 6px;border:1px solid var(--border,#334155);border-radius:4px;font-size:12px;background:var(--bg-base,#0f172a);color:var(--text-primary,#f1f5f9)">` : `<span style="font-size:12px">${sellStart||'不限'}</span>`}
      </td>
      <td style="${tdStyle}" title="商品販售結束時間（同時適用外帶／外送）">
        ${ed ? `<input type="time" id="lpm-ed-sell-end-${p.id}" value="${sellEnd}" lang="en-GB" style="width:100px;min-width:100px;box-sizing:border-box;padding:4px 6px;border:1px solid var(--border,#334155);border-radius:4px;font-size:12px;background:var(--bg-base,#0f172a);color:var(--text-primary,#f1f5f9)">` : `<span style="font-size:12px">${sellEnd||'不限'}</span>`}
      </td>
      <td style="${tdStyle}">
        <span style="display:inline-block;padding:3px 8px;border-radius:12px;font-size:11px;font-weight:700;color:${st.cls};background:${st.bg}">${st.label}</span>
      </td>
      <td style="${tdStyle}">
        <div style="display:flex;gap:4px;flex-wrap:wrap;justify-content:center">
          ${ed
            ? `<button onclick="lpmSaveRow(${p.id})" style="padding:4px 8px;background:#06C755;color:#fff;border:none;border-radius:5px;font-size:12px;cursor:pointer">💾儲存</button>
               <button onclick="lpmCancelRow(${p.id})" style="padding:4px 8px;background:var(--bg-base,#0f172a);color:var(--text-secondary,#94a3b8);border:1px solid var(--border,#334155);border-radius:5px;font-size:12px;cursor:pointer">取消</button>`
            : `<button onclick="lpmEditRow(${p.id})" style="padding:4px 8px;background:var(--bg-base,#0f172a);color:var(--text-secondary,#94a3b8);border:1px solid var(--border,#334155);border-radius:5px;font-size:12px;cursor:pointer">✏️編輯</button>`
          }
          <button onclick="lpmResetSold(${p.id})" style="padding:4px 8px;background:var(--bg-base,#0f172a);color:#ff6d00;border:1px solid #ff6d00;border-radius:5px;font-size:12px;cursor:pointer" title="重置已售份數">⟳重置</button>
          <button onclick="openLineSettingsModal(${p.id})" style="padding:4px 8px;background:#06C755;color:#fff;border:none;border-radius:5px;font-size:12px;cursor:pointer">⚙️LINE設定</button>
        </div>
      </td>
    </tr>`;
  }).join('');
}

// ── 全選 / 取消全選（fix18-10-hotfix20：改為依目前 Tab 切換操作對象）──
function lpmToggleAll(checked) {
  if (_lpmTab === 'shipping') {
    document.querySelectorAll('.lpm-ship-chk').forEach(cb => { cb.checked = checked; });
    lpmUpdateShippingSelectedCount();
    return;
  }
  document.querySelectorAll('.lpm-chk').forEach(cb => { cb.checked = checked; });
  lpmUpdateCount();
}
function lpmSelectAll() {
  if (_lpmTab === 'shipping') {
    const el = document.getElementById('lpm-ship-check-all'); if (el) el.checked = true;
    lpmToggleAll(true); return;
  }
  document.getElementById('lpm-check-all').checked = true;  lpmToggleAll(true);
}
function lpmDeselectAll() {
  if (_lpmTab === 'shipping') {
    const el = document.getElementById('lpm-ship-check-all'); if (el) el.checked = false;
    lpmToggleAll(false); return;
  }
  document.getElementById('lpm-check-all').checked = false; lpmToggleAll(false);
}

function lpmUpdateCount() {
  const sel = document.querySelectorAll('.lpm-chk:checked').length;
  const el  = document.getElementById('lpm-selected-count');
  if (el) el.textContent = sel ? `（已選取 ${sel} 個商品）` : '（未選取商品）';
  // C6.3 延伸：批次販售狀態區塊顯示本次選取數量（同一組勾選框）
  const b = document.getElementById('lpm-bss-count');
  if (b) b.textContent = sel ? `（本次選取 ${sel} 項）` : '（未選取商品）';
}

function lpmGetSelected() {
  return Array.from(document.querySelectorAll('.lpm-chk:checked')).map(cb => Number(cb.dataset.id));
}

// ── 行內編輯 ──────────────────────────────────────────────
function lpmEditRow(id) {
  const p = _lpmProducts.find(x => x.id === id);
  if (!p) return;
  _lpmEditing[id] = true;
  renderLpmTable(_lpmProducts);
  // 捲動到目標行
  const row = document.getElementById(`lpm-row-${id}`);
  if (row) row.scrollIntoView({ behavior:'smooth', block:'center' });
}

function lpmCancelRow(id) {
  delete _lpmEditing[id];
  renderLpmTable(_lpmProducts);
}

async function lpmSaveRow(id) {
  const daily  = Number(document.getElementById(`lpm-ed-daily-${id}`)?.value  || 0);
  const low    = Number(document.getElementById(`lpm-ed-low-${id}`)?.value    || 0);
  const high   = Number(document.getElementById(`lpm-ed-high-${id}`)?.value   || 0);
  // fix18-10-hotfix30-C1-回退（回退指令第一、六點）：商品只保留一組共同販售時段，
  // 逐行編輯改回讀取單一 start/end 輸入框，寫入舊版共同欄位
  // line_sell_start/line_sell_end；不再寫入 line_takeout_sell_*／line_delivery_sell_*，
  // 新欄位保留在資料庫中但後續管理頁不再主動寫入（相容處理，見六節）。
  const sellStart = document.getElementById(`lpm-ed-sell-start-${id}`)?.value || '';
  const sellEnd   = document.getElementById(`lpm-ed-sell-end-${id}`)?.value   || '';
  // 讀取「限額管理」勾選框；若份數 > 0 則強制啟用
  const qEnCb  = document.getElementById(`lpm-ed-qen-${id}`);
  const qEnabled = daily > 0 ? 1 : (qEnCb?.checked ? 1 : 0);
  const isPreorderTab = _lpmTab === 'preorder';
  try {
    const saveBody = isPreorderTab ? {
      line_preorder_enabled:        qEnabled,
      line_preorder_daily:          daily,
      line_preorder_low_threshold:  low,
      line_preorder_high_threshold: high,
    } : {
      line_quota_enabled:        qEnabled,
      line_quota_daily:          daily,
      line_quota_low_threshold:  low,
      line_quota_high_threshold: high,
      line_sell_start:           sellStart,
      line_sell_end:             sellEnd,
    };
    const res  = await apiFetch(`/api/products/${id}/line-settings`, {
      method:'PATCH', headers:{'Content-Type':'application/json'},
      body: JSON.stringify(saveBody)
    });
    const json = await res.json();
    if (!json.success) throw new Error(json.message || '儲存失敗');
    // 更新本地快取
    const idx = _lpmProducts.findIndex(x => x.id === id);
    if (idx !== -1) {
      _lpmProducts[idx] = { ..._lpmProducts[idx], ...json.data };
    }
    delete _lpmEditing[id];
    renderLpmTable(_lpmProducts);
    showToast(`✅ ${json.data?.name || '商品'} LINE 設定已儲存`, 'success');
  } catch(e) { showToast(e.message || '儲存失敗', 'error'); }
}

// ── 上架/下架切換 ─────────────────────────────────────────
async function lpmToggleOnline(id, checked) {
  try {
    const res  = await apiFetch(`/api/products/${id}/line-settings`, {
      method:'PATCH', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ show_on_line: checked ? 1 : 0 })
    });
    const json = await res.json();
    if (!json.success) throw new Error(json.message);
    const idx = _lpmProducts.findIndex(x => x.id === id);
    if (idx !== -1) _lpmProducts[idx] = { ..._lpmProducts[idx], ...json.data };
    renderLpmTable(_lpmProducts);
    showToast(checked ? '✅ 已開啟 LINE 上架' : '❌ 已關閉 LINE 上架', 'success');
  } catch(e) { showToast(e.message || '操作失敗', 'error'); }
}

// ── 份數管理開關（直接從表格 checkbox 切換）──────────────
async function lpmToggleQuota(id, checked) {
  try {
    const res  = await apiFetch(`/api/products/${id}/line-settings`, {
      method:'PATCH', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ line_quota_enabled: checked ? 1 : 0 })
    });
    const json = await res.json();
    if (!json.success) throw new Error(json.message);
    const idx = _lpmProducts.findIndex(x => x.id === id);
    if (idx !== -1) _lpmProducts[idx] = { ..._lpmProducts[idx], ...json.data };
    renderLpmTable(_lpmProducts);
    showToast(checked ? '📦 份數管理已啟用' : '⬜ 份數管理已停用', 'success');
  } catch(e) { showToast(e.message || '操作失敗', 'error'); }
}

// ── 重置單商品已售 ────────────────────────────────────────
async function lpmResetSold(id) {
  const p = _lpmProducts.find(x => x.id === id);
  if (!p) return;
  if (!confirm(`確定要重置「${p.name}」的 LINE 已售份數為 0 嗎？此操作不影響主庫存。`)) return;
  try {
    const res  = await apiFetch(`/api/products/${id}/line-settings`, {
      method:'PATCH', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ line_quota_sold: 0 })
    });
    const json = await res.json();
    if (!json.success) throw new Error(json.message);
    const idx = _lpmProducts.findIndex(x => x.id === id);
    if (idx !== -1) _lpmProducts[idx] = { ..._lpmProducts[idx], ...json.data };
    renderLpmTable(_lpmProducts);
    showToast(`✅ 「${p.name}」已售份數已重置`, 'success');
  } catch(e) { showToast(e.message || '重置失敗', 'error'); }
}

// ── 重置全部已售 ──────────────────────────────────────────
async function resetAllLineQuota() {
  if (!confirm('確定要重置【全部商品】的 LINE 今日已售份數為 0 嗎？此操作不影響主庫存。')) return;
  try {
    const res  = await apiFetch('/api/line-orders/quota-reset', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:'{}'
    });
    const json = await res.json();
    if (!json.success) throw new Error(json.message);
    showToast('✅ 全部 LINE 已售份數已重置', 'success');
    loadLineProductsPage();
  } catch(e) { showToast(e.message || '重置失敗', 'error'); }
}

// ── 批量操作 ──────────────────────────────────────────────
// ── 今日販售：套用設定（主按鈕）──────────────────────────
async function lpmApplyAll() {
  const ids = lpmGetSelected();
  // 回退指令第四點：未勾選商品時阻止送出，提示文字採用回退指令指定文案
  if (!ids.length) { showToast('請先勾選要套用設定的商品', 'error'); return; }

  // 讀今日販售專屬 input（id: lpm-today-*）
  const daily    = document.getElementById('lpm-today-daily')?.value?.trim();
  const low      = document.getElementById('lpm-today-low')?.value?.trim();
  const high     = document.getElementById('lpm-today-high')?.value?.trim();
  // fix18-10-hotfix30-C1-回退（回退指令第一、四點）：商品只保留一組共同販售時段，
  // 「套用今日設定」主按鈕一次讀取共同販售開始/結束時間，與今日開放份數、快售完/
  // 供應充足門檻一起寫入所有勾選商品，不需要再另外按其他時間套用按鈕。空字串代表
  // 「不限販售時間」，後端 PATCH /line-settings 會將 line_sell_start/line_sell_end
  // 欄位清空。
  const sellStart = document.getElementById('lpm-today-sell-start')?.value || '';
  const sellEnd   = document.getElementById('lpm-today-sell-end')?.value   || '';

  if (!daily && daily !== '0') { showToast('請輸入今日開放份數', 'error'); return; }

  const dailyNum = Number(daily);
  const lowNum   = low   !== '' ? Number(low)   : null;
  const highNum  = high  !== '' ? Number(high)  : null;

  if (lowNum !== null && highNum !== null && lowNum > highNum) {
    showToast('快售完門檻不可大於供應充足門檻', 'error'); return;
  }

  const confirmLines = [
    `即將套用「今日販售」LINE 商品設定：`,
    `已選商品：${ids.length} 個`,
    `今日開放份數：${dailyNum}`,
    lowNum  !== null ? `快售完門檻：${lowNum}`   : null,
    highNum !== null ? `供應充足門檻：${highNum}` : null,
    `啟用份數管理：是`,
    `販售時段：${sellStart || '不限'}～${sellEnd || '不限'}`,
    `確定套用？`,
  ].filter(l => l !== null).join('\n');

  if (!confirm(confirmLines)) return;

  const body = {
    line_quota_enabled: 1, line_quota_daily: dailyNum,
    line_sell_start: sellStart, line_sell_end: sellEnd,
  };
  if (lowNum  !== null) body.line_quota_low_threshold  = lowNum;
  if (highNum !== null) body.line_quota_high_threshold = highNum;

  // 回退指令第四點：套用成功後顯示「已將今日設定套用至 X 項商品」
  await _lpmBatchSend(ids, body, '今日販售', (n) => `✅ 已將今日設定套用至 ${n} 項商品`);
}

// ── 商品共同販售時段：取消設定（重置為不限販售時間）───────────
// 回退指令第五點：清空共同販售時段輸入框後，直接重用既有 lpmBatch('sell_time')
// 邏輯送出空字串，讓後端把 line_sell_start/line_sell_end 清空（等同「不限販售
// 時段」）。重置後，商品是否能購買仍需服從店鋪的外帶／外送營業時間，不代表全天候
// 皆可下單。
function lpmResetSaleWindow() {
  const s = document.getElementById('lpm-today-sell-start');
  const e = document.getElementById('lpm-today-sell-end');
  if (s) s.value = '';
  if (e) e.value = '';
  lpmBatch('sell_time');
}

// ── 預購數量：套用設定（主按鈕）──────────────────────────
async function lpmApplyPreorder() {
  const ids = lpmGetSelected();
  if (!ids.length) { showToast('請先選擇商品', 'error'); return; }

  // 讀預購專屬 input（id: lpm-preorder-*）—— 完全獨立於今日販售
  const daily = document.getElementById('lpm-preorder-daily')?.value?.trim();
  const low   = document.getElementById('lpm-preorder-low')?.value?.trim();
  const high  = document.getElementById('lpm-preorder-high')?.value?.trim();

  if (!daily && daily !== '0') { showToast('請輸入每日預購數量', 'error'); return; }

  const dailyNum = Number(daily);
  const lowNum   = low   !== '' ? Number(low)   : null;
  const highNum  = high  !== '' ? Number(high)  : null;

  if (lowNum !== null && highNum !== null && lowNum > highNum) {
    showToast('預購快滿門檻不可大於預購充足門檻', 'error'); return;
  }

  const confirmLines = [
    `即將套用「預購數量管理」LINE 商品設定：`,
    `已選商品：${ids.length} 個`,
    `每日預購數量：${dailyNum}`,
    lowNum  !== null ? `預購快滿門檻：${lowNum}`  : null,
    highNum !== null ? `預購充足門檻：${highNum}` : null,
    `自動啟用預購管理：是`,
    `注意：不影響今日販售份數（line_quota_daily）`,
    `確定套用？`,
  ].filter(l => l !== null).join('\n');

  if (!confirm(confirmLines)) return;

  // 只更新 line_preorder_*，完全不碰 line_quota_*
  const body = { line_preorder_enabled: 1, line_preorder_daily: dailyNum };
  if (lowNum  !== null) body.line_preorder_low_threshold  = lowNum;
  if (highNum !== null) body.line_preorder_high_threshold = highNum;

  await _lpmBatchSend(ids, body, '預購數量');
}

// ── 共用批量發送邏輯 ──────────────────────────────────────
async function _lpmBatchSend(ids, body, label, successMsg) {
  let successCount = 0, failCount = 0, firstFailReason = '';
  const chunks = [];
  for (let i = 0; i < ids.length; i += 5) chunks.push(ids.slice(i, i+5));
  for (const chunk of chunks) {
    await Promise.all(chunk.map(async id => {
      try {
        const res = await apiFetch(`/api/products/${id}/line-settings`, {
          method:'PATCH', headers:{'Content-Type':'application/json'},
          body: JSON.stringify(body)
        });
        // BUG-001 修正：apiFetch 在 401/403 時回傳純物件（無 .json()），需先判斷型態
        let json;
        if (res && typeof res.json === 'function') {
          json = await res.json();
        } else if (res && res.body) {
          json = res.body;
        } else {
          throw new Error(`HTTP error (status=${res?.status ?? 'unknown'})`);
        }
        if (json && json.success) {
          const idx = _lpmProducts.findIndex(x => x.id === id);
          if (idx !== -1) _lpmProducts[idx] = { ..._lpmProducts[idx], ...json.data };
          successCount++;
        } else {
          const reason = json?.message || '伺服器回傳 success:false';
          console.warn(`[lpmBatchSend] id=${id} 失敗：`, reason);
          if (!firstFailReason) firstFailReason = reason;
          failCount++;
        }
      } catch(e) {
        const reason = e?.message || String(e);
        console.error(`[lpmBatchSend] id=${id} 例外：`, reason);
        if (!firstFailReason) firstFailReason = reason;
        failCount++;
      }
    }));
  }
  renderLpmTable(_lpmProducts);
  if (!failCount) {
    showToast(successMsg ? successMsg(successCount) : `✅ 已更新 ${successCount} 個商品的 LINE ${label}設定`, 'success');
  } else if (!successCount) {
    showToast(`⚠️ 全部 ${failCount} 個失敗。原因：${firstFailReason || '未知'}`, 'error');
  } else {
    showToast(`✅ ${successCount} 個成功，⚠️ ${failCount} 個失敗（${firstFailReason}）`, 'error');
  }
}

async function lpmBatch(type) {
  const ids = lpmGetSelected();
  if (!ids.length) { showToast('請先勾選商品', 'error'); return; }

  const names = {
    daily:      '今日 LINE 開放份數',
    low:        '快售完門檻',
    high:       '供應充足門檻',
    reset_sold: 'LINE 已售份數重置為 0',
    enable:     'LINE 販售開啟',
    disable:    'LINE 販售關閉',
    sell_time:  '商品販售時段',
  };

  let body = {};
  let val, startVal, endVal;
  if (type === 'daily') {
    val = Number(document.getElementById('lpm-today-daily')?.value);
    if (isNaN(val) || val < 0) { showToast('請輸入有效的開放份數（今日販售區塊）', 'error'); return; }
    if (!confirm(`確定要將已選 ${ids.length} 個商品的「今日開放份數」設定為 ${val} 嗎？`)) return;
    const alsoEnable = val > 0 && confirm(`是否同時啟用已選 ${ids.length} 個商品的 LINE 份數管理？\n確認 → 啟用份數管理\n取消 → 只改數字`);
    body = { line_quota_daily: val };
    if (alsoEnable) body.line_quota_enabled = 1;
  } else if (type === 'low') {
    val = Number(document.getElementById('lpm-today-low')?.value);
    if (isNaN(val) || val < 0) { showToast('請輸入有效的門檻值（今日販售區塊）', 'error'); return; }
    if (!confirm(`確定要將已選 ${ids.length} 個商品的「快售完門檻」設定為 ${val} 嗎？`)) return;
    body = { line_quota_low_threshold: val, line_quota_enabled: 1 };
  } else if (type === 'high') {
    val = Number(document.getElementById('lpm-today-high')?.value);
    if (isNaN(val) || val < 0) { showToast('請輸入有效的門檻值（今日販售區塊）', 'error'); return; }
    if (!confirm(`確定要將已選 ${ids.length} 個商品的「供應充足門檻」設定為 ${val} 嗎？`)) return;
    body = { line_quota_high_threshold: val, line_quota_enabled: 1 };
  } else if (type === 'sell_time') {
    // 回退指令：商品只保留一組共同販售時段，同時適用外帶／外送，不再分開設定。
    startVal = document.getElementById('lpm-today-sell-start')?.value || '';
    endVal   = document.getElementById('lpm-today-sell-end')?.value   || '';
    if (!confirm(`確定要將已選 ${ids.length} 個商品的販售時段設定為 ${startVal||'不限'}～${endVal||'不限'} 嗎？（同時適用外帶／外送）`)) return;
    body = { line_sell_start: startVal, line_sell_end: endVal };
  } else if (type === 'reset_sold') {
    if (!confirm(`確定要重置已選 ${ids.length} 個商品的 LINE 已售份數為 0 嗎？此操作不影響主庫存。`)) return;
    body = { line_quota_sold: 0 };
  } else if (type === 'enable') {
    if (!confirm(`確定要開啟已選 ${ids.length} 個商品的 LINE 販售嗎？`)) return;
    body = { show_on_line: 1 };
  } else if (type === 'disable') {
    if (!confirm(`確定要關閉已選 ${ids.length} 個商品的 LINE 販售嗎？`)) return;
    body = { show_on_line: 0 };
  } else if (type === 'quota_on') {
    if (!confirm(`確定要啟用已選 ${ids.length} 個商品的 LINE 份數管理嗎？（只更新 line_quota_enabled，不影響預購管理）`)) return;
    body = { line_quota_enabled: 1 };
  } else if (type === 'quota_off') {
    if (!confirm(`確定要停用已選 ${ids.length} 個商品的 LINE 份數管理嗎？`)) return;
    body = { line_quota_enabled: 0 };
  } else if (type === 'preorder_daily') {
    val = Number(document.getElementById('lpm-preorder-daily')?.value);
    if (isNaN(val) || val < 0) { showToast('請輸入有效的預購份數（預購管理區塊）', 'error'); return; }
    if (!confirm(`確定要將已選 ${ids.length} 個商品的「每日預購數量」設定為 ${val} 嗎？\n（自動啟用預購管理，完全不影響今日販售份數）`)) return;
    body = { line_preorder_daily: val, line_preorder_enabled: 1 };
  } else if (type === 'preorder_low') {
    val = Number(document.getElementById('lpm-preorder-low')?.value);
    if (isNaN(val) || val < 0) { showToast('請輸入有效的門檻值', 'error'); return; }
    if (!confirm(`確定要將已選 ${ids.length} 個商品的「預購快滿門檻」設定為 ${val} 嗎？`)) return;
    body = { line_preorder_low_threshold: val, line_preorder_enabled: 1 };
  } else if (type === 'preorder_high') {
    val = Number(document.getElementById('lpm-preorder-high')?.value);
    if (isNaN(val) || val < 0) { showToast('請輸入有效的門檻值', 'error'); return; }
    if (!confirm(`確定要將已選 ${ids.length} 個商品的「預購充足門檻」設定為 ${val} 嗎？`)) return;
    body = { line_preorder_high_threshold: val, line_preorder_enabled: 1 };
  } else if (type === 'preorder_reset') {
    if (!confirm(`確定要重置已選 ${ids.length} 個商品的 LINE 已預購數量為 0 嗎？此操作不影響主庫存。`)) return;
    body = { line_preorder_sold: 0 };
  } else if (type === 'preorder_on') {
    if (!confirm(`確定要啟用已選 ${ids.length} 個商品的 LINE 預購管理嗎？（只更新 line_preorder_enabled，不影響今日販售）`)) return;
    body = { line_preorder_enabled: 1 };
  } else if (type === 'preorder_off') {
    if (!confirm(`確定要停用已選 ${ids.length} 個商品的 LINE 預購管理嗎？`)) return;
    body = { line_preorder_enabled: 0 };
  }

  let successCount = 0, failCount = 0;
  // 批量並發執行（最多 5 個同時）
  const chunks = [];
  for (let i = 0; i < ids.length; i += 5) chunks.push(ids.slice(i, i+5));
  for (const chunk of chunks) {
    await Promise.all(chunk.map(async id => {
      try {
        const res = await apiFetch(`/api/products/${id}/line-settings`, {
          method:'PATCH', headers:{'Content-Type':'application/json'},
          body: JSON.stringify(body)
        });
        // BUG-001 修正：apiFetch 在 401/403 時回傳純物件（無 .json()）
        let json;
        if (res && typeof res.json === 'function') {
          json = await res.json();
        } else if (res && res.body) {
          json = res.body;
        } else {
          throw new Error(`HTTP error (status=${res?.status ?? 'unknown'})`);
        }
        if (json && json.success) {
          const idx = _lpmProducts.findIndex(x => x.id === id);
          if (idx !== -1) _lpmProducts[idx] = { ..._lpmProducts[idx], ...json.data };
          successCount++;
        } else {
          console.warn(`[lpmBatch] id=${id} 失敗：`, json?.message || 'success:false');
          failCount++;
        }
      } catch(e) {
        console.error(`[lpmBatch] id=${id} 例外：`, e?.message || e);
        failCount++;
      }
    }));
  }
  renderLpmTable(_lpmProducts);
  const msg = failCount
    ? `✅ ${successCount} 個成功，⚠️ ${failCount} 個失敗`
    : `✅ ${successCount} 個商品批量更新完成`;
  showToast(msg, failCount ? 'error' : 'success');
}

// ═══════════════════════════════════════════════════════════
// 📦 冷藏宅配商品 Tab（fix18-10-hotfix20 新增）
// LINE 商品管理第三分頁：直接列表管理宅配商品，不再全部塞在 LINE 上架設定 Modal 內
// ═══════════════════════════════════════════════════════════

// ── 渲染冷藏宅配商品總表 ────────────────────────────────────
function renderLpmShippingTable(products) {
  const tbody = document.getElementById('lpm-shipping-tbody');
  if (!tbody) return;
  const checkAll = document.getElementById('lpm-ship-check-all');
  if (checkAll) checkAll.checked = false;
  lpmUpdateShippingSelectedCount();
  if (!products.length) {
    tbody.innerHTML = _lpmStateRow(LPM_SHIP_COLS, '尚無商品');
    return;
  }
  const tdStyle = 'padding:8px 6px;border-bottom:1px solid var(--border,#334155);vertical-align:middle;text-align:center';
  tbody.innerHTML = products.map(p => {
    // SHIPPING_IMAGE_UPLOAD：與宅配顧客頁相同的來源（宅配專用圖 → 商品管理主圖），並標示來源
    const _shipOwn = String(p.shipping_image_url || '').trim();
    const imgSrc = _shipOwn || p.image || '';
    const _srcTag = `<div class="lpm-ship-imgsrc" data-src="${_shipOwn ? 'custom' : 'inherit'}" style="font-size:10px;margin-top:2px;color:${_shipOwn ? '#60a5fa' : 'var(--text-muted,#64748b)'}">${_shipOwn ? '宅配專用' : '沿用商品'}</div>`;
    const thumbHtml = (imgSrc
      ? `<img src="${escAttr(imgSrc)}" style="width:38px;height:38px;border-radius:6px;object-fit:cover" onerror="this.style.display='none'">`
      : `<div style="width:38px;height:38px;margin:0 auto;border-radius:6px;background:var(--bg-base,#0f172a);display:flex;align-items:center;justify-content:center;font-size:18px">📦</div>`) + _srcTag;
    const enabled   = !!Number(p.shipping_enabled);
    const shipName  = p.shipping_name  ? escHtml(p.shipping_name)  : `<span style="color:var(--text-muted,#64748b)">（沿用「${escHtml(p.name)}」）</span>`;
    const shipPrice = Number(p.shipping_price) > 0 ? `$${Number(p.shipping_price)}` : `<span style="color:var(--text-muted,#64748b)">（沿用 POS $${p.price}）</span>`;
    const shipSpec  = p.shipping_spec ? escHtml(p.shipping_spec) : '<span style="color:var(--text-muted,#64748b)">—</span>';
    const upsell    = !!Number(p.shipping_upsell);
    const shareLine  = p.shipping_share_line_stock != null ? !!Number(p.shipping_share_line_stock) : true;
    // R54.4／MBV2-HF1-C1：商品／LINE 販售標示（與今日／預購分頁同一解析；只顯示，不改宅配開關）
    const _sm = resolveLpmSaleMarker(p);
    const saleCell = _sm
      ? `<span style="display:inline-block;padding:3px 8px;border-radius:12px;font-size:11px;font-weight:700;color:${_sm.cls};background:${_sm.bg}">${_sm.label}</span>`
      : `<span style="font-size:11px;color:#06C755">正常販售</span>`;
    return `<tr id="lpm-ship-row-${p.id}" style="background:var(--bg-card,#1e293b)">
      <td style="${tdStyle}"><input type="checkbox" class="lpm-ship-chk" data-id="${p.id}" onchange="lpmUpdateShippingSelectedCount()"></td>
      <td style="${tdStyle}">${thumbHtml}</td>
      <td style="${tdStyle};text-align:left;padding-left:10px">
        <div style="font-weight:600;font-size:13px">${escHtml(p.name)}</div>
        <div style="font-size:11px;color:var(--text-muted,#64748b)">${escHtml(p.category||'')}</div>
      </td>
      <td style="${tdStyle}">
        <label style="display:flex;align-items:center;justify-content:center;gap:4px;cursor:pointer">
          <input type="checkbox" ${enabled?'checked':''} onchange="lpmToggleShippingEnabled(${p.id},this.checked)">
          <span style="font-size:10px;color:${enabled?'#06C755':'#94a3b8'}">${enabled?'✅':'⬜'}</span>
        </label>
      </td>
      <td style="${tdStyle};text-align:left;font-size:12px">${shipName}</td>
      <td style="${tdStyle};font-size:12px">${shipPrice}</td>
      <td style="${tdStyle};font-size:12px">${shipSpec}</td>
      <td style="${tdStyle};font-size:12px">${Number(p.shipping_sort_order)||0}</td>
      <td style="${tdStyle}"><span style="font-size:11px;color:${upsell?'#7c3aed':'#94a3b8'}">${upsell?'✅ 加購':'—'}</span></td>
      <td style="${tdStyle}"><span style="font-size:11px;color:${shareLine?'#06C755':'#94a3b8'}">${shareLine?'✅ 共用':'獨立'}</span></td>
      <td style="${tdStyle}" title="商品／LINE 點餐販售狀態（來自商品設定）；宅配是否可下單仍依「宅配啟用」">${saleCell}</td>
      <td style="${tdStyle}">
        <button onclick="openShippingProductModal(${p.id})" style="padding:4px 8px;background:#1565c0;color:#fff;border:none;border-radius:5px;font-size:12px;cursor:pointer">✏️編輯宅配</button>
      </td>
    </tr>`;
  }).join('');
}

// ── 選取計數（冷藏宅配 Tab，沿用共用的選取計數列）────────────
function lpmUpdateShippingSelectedCount() {
  const sel = document.querySelectorAll('.lpm-ship-chk:checked').length;
  const el  = document.getElementById('lpm-selected-count');
  if (el) el.textContent = sel ? `（已選取 ${sel} 個商品）` : '（未選取商品）';
}

// ── 全選 / 取消全選（表格自身 checkbox 觸發）────────────────
function lpmToggleAllShipping(checked) {
  document.querySelectorAll('.lpm-ship-chk').forEach(cb => { cb.checked = checked; });
  lpmUpdateShippingSelectedCount();
}

function lpmShippingGetSelected() {
  return Array.from(document.querySelectorAll('.lpm-ship-chk:checked')).map(cb => Number(cb.dataset.id));
}

// ── 快速開關可宅配（表格 checkbox 直接切換，只 PATCH shipping-settings）──
async function lpmToggleShippingEnabled(productId, enabled) {
  try {
    const res  = await apiFetch(`/api/products/${productId}/shipping-settings`, {
      method:'PATCH', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ shipping_enabled: enabled ? 1 : 0 })
    });
    const json = await res.json();
    if (!json.success) throw new Error(json.message);
    const idx = _lpmProducts.findIndex(x => x.id === productId);
    if (idx !== -1) _lpmProducts[idx] = { ..._lpmProducts[idx], ...json.data };
    renderLpmShippingTable(_lpmProducts);
    showToast(enabled ? '✅ 已開啟可宅配' : '❌ 已關閉可宅配', 'success');
  } catch(e) { showToast(e.message || '操作失敗', 'error'); }
}

// ── 套用宅配設定（主按鈕：售價 / 規格 / 排序，只填有輸入的欄位）──
async function lpmApplyShippingBatch() {
  const ids = lpmShippingGetSelected();
  if (!ids.length) { showToast('請先選擇商品', 'error'); return; }

  const priceVal = document.getElementById('lpm-ship-price')?.value?.trim();
  const specVal  = document.getElementById('lpm-ship-spec')?.value?.trim();
  const sortVal  = document.getElementById('lpm-ship-sort')?.value?.trim();

  if (!priceVal && !specVal && !sortVal) { showToast('請至少輸入一項要套用的設定', 'error'); return; }

  const body = {};
  if (priceVal) body.shipping_price = Number(priceVal);
  if (specVal)  body.shipping_spec  = specVal;
  if (sortVal)  body.shipping_sort_order = Number(sortVal);

  if (!confirm(`確定要將已選 ${ids.length} 個商品套用以上宅配設定嗎？`)) return;
  await _lpmShippingBatchSend(ids, body, '宅配設定');
}

// ── 個別批次按鈕（啟用/關閉/售價/規格/排序/加購/共用份數）──
async function lpmShippingBatch(type) {
  const ids = lpmShippingGetSelected();
  if (!ids.length) { showToast('請先勾選商品', 'error'); return; }

  let body = {};
  if (type === 'enable') {
    if (!confirm(`確定要批次啟用已選 ${ids.length} 個商品的宅配嗎？`)) return;
    body = { shipping_enabled: 1 };
  } else if (type === 'disable') {
    if (!confirm(`確定要批次關閉已選 ${ids.length} 個商品的宅配嗎？`)) return;
    body = { shipping_enabled: 0 };
  } else if (type === 'price') {
    const val = document.getElementById('lpm-ship-price')?.value?.trim();
    if (!val || isNaN(Number(val))) { showToast('請輸入有效的宅配售價', 'error'); return; }
    if (!confirm(`確定要將已選 ${ids.length} 個商品的宅配售價設定為 $${val} 嗎？`)) return;
    body = { shipping_price: Number(val) };
  } else if (type === 'spec') {
    const val = document.getElementById('lpm-ship-spec')?.value?.trim();
    if (!val) { showToast('請輸入宅配規格', 'error'); return; }
    if (!confirm(`確定要將已選 ${ids.length} 個商品的宅配規格設定為「${val}」嗎？`)) return;
    body = { shipping_spec: val };
  } else if (type === 'sort') {
    const val = document.getElementById('lpm-ship-sort')?.value?.trim();
    if (val === '' || isNaN(Number(val))) { showToast('請輸入有效的排序數字', 'error'); return; }
    if (!confirm(`確定要將已選 ${ids.length} 個商品的宅配排序設定為 ${val} 嗎？`)) return;
    body = { shipping_sort_order: Number(val) };
  } else if (type === 'upsell_on') {
    if (!confirm(`確定要將已選 ${ids.length} 個商品設為加購商品嗎？`)) return;
    body = { shipping_upsell: 1 };
  } else if (type === 'upsell_off') {
    if (!confirm(`確定要取消已選 ${ids.length} 個商品的加購商品設定嗎？`)) return;
    body = { shipping_upsell: 0 };
  } else if (type === 'share_on') {
    if (!confirm(`確定要將已選 ${ids.length} 個商品設為共用 LINE 份數嗎？`)) return;
    body = { shipping_share_line_stock: 1 };
  } else if (type === 'share_off') {
    if (!confirm(`確定要將已選 ${ids.length} 個商品設為不共用 LINE 份數（獨立庫存）嗎？`)) return;
    body = { shipping_share_line_stock: 0 };
  } else {
    return;
  }

  await _lpmShippingBatchSend(ids, body, '宅配');
}

// ── 共用批量發送邏輯（冷藏宅配 Tab 專用，只呼叫 shipping-settings，絕不動 LINE 外帶/外送欄位）──
async function _lpmShippingBatchSend(ids, body, label) {
  let successCount = 0, failCount = 0, firstFailReason = '';
  const chunks = [];
  for (let i = 0; i < ids.length; i += 5) chunks.push(ids.slice(i, i+5));
  for (const chunk of chunks) {
    await Promise.all(chunk.map(async id => {
      try {
        const res = await apiFetch(`/api/products/${id}/shipping-settings`, {
          method:'PATCH', headers:{'Content-Type':'application/json'},
          body: JSON.stringify(body)
        });
        let json;
        if (res && typeof res.json === 'function') {
          json = await res.json();
        } else if (res && res.body) {
          json = res.body;
        } else {
          throw new Error(`HTTP error (status=${res?.status ?? 'unknown'})`);
        }
        if (json && json.success) {
          const idx = _lpmProducts.findIndex(x => x.id === id);
          if (idx !== -1) _lpmProducts[idx] = { ..._lpmProducts[idx], ...json.data };
          successCount++;
        } else {
          const reason = json?.message || '伺服器回傳 success:false';
          console.warn(`[lpmShippingBatchSend] id=${id} 失敗：`, reason);
          if (!firstFailReason) firstFailReason = reason;
          failCount++;
        }
      } catch(e) {
        const reason = e?.message || String(e);
        console.error(`[lpmShippingBatchSend] id=${id} 例外：`, reason);
        if (!firstFailReason) firstFailReason = reason;
        failCount++;
      }
    }));
  }
  renderLpmShippingTable(_lpmProducts);
  if (!failCount) {
    showToast(`✅ 已更新 ${successCount} 個商品的${label}`, 'success');
  } else if (!successCount) {
    showToast(`⚠️ 全部 ${failCount} 個失敗。原因：${firstFailReason || '未知'}`, 'error');
  } else {
    showToast(`✅ ${successCount} 個成功，⚠️ ${failCount} 個失敗（${firstFailReason}）`, 'error');
  }
}

// ── 批量食材控管（開啟 / 關閉 inventory_enabled）────────────
// 供商品管理頁「全選 → 開啟食材控管 / 關閉食材控管」按鈕使用
// 只影響現場 POS / Web POS，不影響 LINE 點餐

// 取得商品管理頁已勾選的商品 id 陣列
function productsGetSelected() {
  return Array.from(document.querySelectorAll('.product-row-check:checked'))
    .map(cb => Number(cb.dataset.productId))
    .filter(Boolean);
}

// 更新選取數量顯示
function updateProductsSelectedCount() {
  const count = productsGetSelected().length;
  const el = document.getElementById('products-selected-count');
  if (el) el.textContent = count > 0 ? `（已選 ${count} 個商品）` : '（未選取商品）';
  // 同步全選 checkbox 狀態
  const all = document.querySelectorAll('.product-row-check');
  const chkAll = document.getElementById('products-check-all');
  if (chkAll && all.length > 0) chkAll.indeterminate = count > 0 && count < all.length;
  if (chkAll && all.length > 0) chkAll.checked = count === all.length;
}

function productsToggleAll(checked) {
  document.querySelectorAll('.product-row-check').forEach(cb => { cb.checked = checked; });
  updateProductsSelectedCount();
}

function productsSelectAll()   { productsToggleAll(true);  }
function productsDeselectAll() { productsToggleAll(false); }

// 批量套用食材控管細節設定（inventory_enabled=1 + allocated_grams + low_stock_alert）
async function applyInventorySettings() {
  const ids = productsGetSelected();
  if (!ids.length) { showToast('請先勾選商品', 'error'); return; }
  const gramsVal = document.getElementById('inv-allocated-grams')?.value?.trim();
  const alertVal = document.getElementById('inv-low-stock-alert')?.value?.trim();
  const grams = Number(gramsVal);
  const alertN = Number(alertVal);
  if (!gramsVal || grams <= 0) { showToast('每份分配克數必須 > 0', 'error'); return; }
  if (alertVal === '' || alertN < 0) { showToast('低庫存警戒份數必須 >= 0', 'error'); return; }
  if (!confirm(
    `即將套用食材控管設定：\n已選商品：${ids.length} 個\n每份分配克數：${grams}g\n低庫存警戒：${alertN} 份\n並啟用食材控管\n\n確定套用？`
  )) return;
  try {
    const res = await apiFetch('/api/products/batch-inventory-settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids, inventory_enabled: 1, allocated_grams: grams, low_stock_alert: alertN })
    });
    const data = await res.json();
    if (data.success) {
      showToast(`✅ 食材控管設定已套用：${data.updated} 筆更新成功`, 'success');
      loadProductsPage();
    } else {
      showToast(`❌ 套用失敗：${data.message}`, 'error');
    }
  } catch(e) {
    showToast(`❌ 套用失敗：${e.message}`, 'error');
  }
}

async function batchInventoryControl(enableFlag) {
  const ids = productsGetSelected();
  if (!ids.length) { showToast('請先勾選商品', 'error'); return; }
  const label = enableFlag ? '開啟食材控管' : '關閉食材控管';
  if (!confirm(`即將對 ${ids.length} 個商品「${label}」。\n此操作只影響現場 POS / Web POS，不影響 LINE 今日份數與預購數量。\n確定繼續？`)) return;
  try {
    const res = await apiFetch('/api/products/batch-inventory-control', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids, inventory_enabled: enableFlag ? 1 : 0 })
    });
    const data = await res.json();
    if (data.success) {
      showToast(`✅ ${label}：${data.updated} 筆更新成功`, 'success');
      loadProductsPage();
    } else {
      showToast(`❌ ${label} 失敗：${data.message}`, 'error');
    }
  } catch(e) {
    showToast(`❌ 批量更新失敗：${e.message}`, 'error');
  }
}

// ── 初始化 LINE 商品管理（showPage 觸發）────────────────
// ── 食材庫存管理 ──────────────────────────────────────────
let _ingredients = [];
let _ingSearchQuery = '';

async function loadIngredientsPage() {
  const el = document.getElementById('ingredientsList');
  if (!el) return;
  el.innerHTML = '<div class="ing-loading"><span>載入中…</span></div>';
  try {
    const res  = await apiFetch('/api/ingredients');
    const json = await res.json();
    _ingredients = json.data || [];
    renderIngredientsList(_ingredients);
  } catch(e) { el.innerHTML = `<div class="ing-loading" style="color:var(--danger)">載入失敗：${e.message}</div>`; }
}

function filterIngredients(query) {
  _ingSearchQuery = (query||'').trim().toLowerCase();
  renderIngredientsList(_ingredients);
}

function filterIngCat(el, cat) {
  document.querySelectorAll('.ing-cat-tag').forEach(t => t.classList.remove('active'));
  el.classList.add('active');
  renderIngredientsList(_ingredients);
}

function getIngStatus(ing) {
  const total = Number(ing.total_stock||0);
  const threshold = Number(ing.low_stock_threshold||0);
  if (total <= 0) return 'out';
  if (threshold > 0 && total <= threshold) return 'low';
  return 'ok';
}

function renderIngredientsList(list) {
  const el = document.getElementById('ingredientsList');
  if (!el) return;
  const q = _ingSearchQuery;
  const filtered = q ? list.filter(i =>
    i.name.toLowerCase().includes(q) || i.unit.toLowerCase().includes(q)
  ) : list;

  if (!filtered.length) {
    el.innerHTML = `<div class="ing-loading" style="flex-direction:column;gap:12px">
      <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="1.5"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>
      <span style="color:var(--text-muted)">${q ? `找不到「${q}」相關食材` : '尚無食材，請點「新增食材」'}</span>
    </div>`;
    return;
  }

  const statusLabel = { ok:'正常', low:'低庫存', out:'缺貨' };
  const statusClass = { ok:'ing-status-ok', low:'ing-status-low', out:'ing-status-out' };

  el.innerHTML = `
    <div class="ing-table-header">
      <div class="ing-th">食材名稱</div>
      <div class="ing-th">單位</div>
      <div class="ing-th">❄️ 冷凍</div>
      <div class="ing-th">🌡️ 解凍中</div>
      <div class="ing-th">🧊 冷藏可販售</div>
      <div class="ing-th">總庫存</div>
      <div class="ing-th">狀態</div>
      <div class="ing-th">操作</div>
    </div>
    ${filtered.map((i, idx) => {
      const status = getIngStatus(i);
      return `<div class="ing-row" style="animation-delay:${idx*0.03}s">
        <div class="ing-cell" data-label="食材">
          <span class="ing-name">${escHtml(i.name)}<span class="ing-unit-badge">${escHtml(i.unit)}</span></span>
        </div>
        <div class="ing-cell" data-label="單位" style="color:var(--text-muted);font-size:12px">${escHtml(i.unit)}</div>
        <div class="ing-cell ing-stock-frozen" data-label="冷凍">${Number(i.frozen_stock).toFixed(1)}</div>
        <div class="ing-cell ing-stock-thawing" data-label="解凍中">${Number(i.thawing_stock).toFixed(1)}</div>
        <div class="ing-cell ing-stock-refrigerated" data-label="冷藏可販售">${Number(i.refrigerated_stock).toFixed(1)}</div>
        <div class="ing-cell ing-stock-total" data-label="總庫存">${Number(i.total_stock).toFixed(1)}</div>
        <div class="ing-cell" data-label="狀態"><span class="ing-status ${statusClass[status]}">${statusLabel[status]}</span></div>
        <div class="ing-cell ing-actions" data-label="操作">
          <button class="ing-act-btn ing-act-purchase" onclick="openIngActionModal(${i.id},'purchase')" title="進貨入庫">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
            <span class="act-label">進貨</span>
          </button>
          <button class="ing-act-btn ing-act-freeze" onclick="openIngActionModal(${i.id},'freeze-to-thaw')" title="轉解凍中">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>
            <span class="act-label">轉解凍</span>
          </button>
          <button class="ing-act-btn ing-act-thaw" onclick="openIngActionModal(${i.id},'thaw-complete')" title="解凍完成">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
            <span class="act-label">完成解凍</span>
          </button>
          <button class="ing-act-btn ing-act-scrap" onclick="openIngActionModal(${i.id},'scrap')" title="報廢">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
            <span class="act-label">報廢</span>
          </button>
          <button class="ing-act-btn ing-act-edit" onclick="openIngredientEditModal(${i.id})" title="編輯">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
            <span class="act-label">編輯</span>
          </button>
          <button class="ing-act-btn ing-act-delete" onclick="deleteIngredient(${i.id},'${escHtml(i.name)}')" title="刪除">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            <span class="act-label">刪除</span>
          </button>
        </div>
      </div>`;
    }).join('')}`;
}

function openIngredientModal() {
  const overlay = document.createElement('div');
  overlay.className = 'ing-modal-overlay';
  overlay.innerHTML = `<div class="ing-modal">
    <div class="ing-modal-header">
      <div class="ing-modal-title">新增食材</div>
      <button class="ing-modal-close" onclick="this.closest('.ing-modal-overlay').remove()">✕</button>
    </div>
    <div class="ing-form-group">
      <label class="ing-form-label">食材名稱 *</label>
      <input type="text" class="ing-form-input" id="_ing-name" placeholder="例：豬腰、雞腿、番茄">
    </div>
    <div class="ing-form-group">
      <label class="ing-form-label">計量單位 *</label>
      <select class="ing-form-select" id="_ing-unit">
        <option value="斤">斤（台斤）</option>
        <option value="g">g（公克）</option>
        <option value="kg">kg（公斤）</option>
        <option value="個">個</option>
        <option value="份">份</option>
        <option value="盒">盒</option>
      </select>
    </div>
    <div class="ing-form-group">
      <label class="ing-form-label">低庫存警戒值</label>
      <input type="number" class="ing-form-input" id="_ing-threshold" placeholder="例：3（低於此數量時顯示黃色警示）" min="0" step="0.1">
      <div class="ing-form-hint">空白表示不設警戒值</div>
    </div>
    <div class="ing-form-group">
      <label class="ing-form-label">預設解凍時間（小時）</label>
      <input type="number" class="ing-form-input" id="_ing-thaw-hours" placeholder="例：8（豬腰 8 小時）" min="0" step="0.5">
      <div class="ing-form-hint">轉解凍時自動帶入完成時間，可手動修改</div>
    </div>
    <div class="ing-form-group">
      <label class="ing-form-label">初始冷凍庫存</label>
      <input type="number" class="ing-form-input" id="_ing-stock" placeholder="0" min="0" step="0.1">
      <div class="ing-form-hint">建立後自動計算冷凍、總庫存</div>
    </div>
    <div class="ing-modal-footer">
      <button class="ing-modal-cancel" onclick="this.closest('.ing-modal-overlay').remove()">取消</button>
      <button class="ing-modal-submit" onclick="submitNewIngredient(this)">建立食材</button>
    </div>
  </div>`;
  overlay.onclick = e => { if (e.target === overlay) overlay.remove(); };
  document.addEventListener('keydown', function esc(e) { if (e.key==='Escape') { overlay.remove(); document.removeEventListener('keydown', esc); } });
  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('open'));
  overlay.querySelector('#_ing-name').focus();
}

async function submitNewIngredient(btn) {
  const name = document.getElementById('_ing-name')?.value.trim();
  const unit = document.getElementById('_ing-unit')?.value;
  const threshold = parseFloat(document.getElementById('_ing-threshold')?.value) || 0;
  const thawHours = parseFloat(document.getElementById('_ing-thaw-hours')?.value) || 0;
  const stock = parseFloat(document.getElementById('_ing-stock')?.value) || 0;
  if (!name) { showToast('請輸入食材名稱', 'error'); return; }
  btn.disabled = true; btn.textContent = '建立中…';
  try {
    const res = await apiFetch('/api/ingredients', { method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ name, unit, initial_stock: stock, low_stock_threshold: threshold, default_thaw_hours: thawHours }) });
    const j = await res.json();
    if (j.success) {
      showToast(`✅ 食材「${name}」已建立`, 'success');
      btn.closest('.ing-modal-overlay').remove();
      loadIngredientsPage();
    } else { showToast(j.message||'新增失敗', 'error'); btn.disabled=false; btn.textContent='建立食材'; }
  } catch(e) { showToast('網路錯誤', 'error'); btn.disabled=false; btn.textContent='建立食材'; }
}

function openIngredientEditModal(id) {
  const ing = _ingredients.find(i=>i.id===id);
  if (!ing) return;
  const overlay = document.createElement('div');
  overlay.className = 'ing-modal-overlay';
  overlay.innerHTML = `<div class="ing-modal">
    <div class="ing-modal-header">
      <div class="ing-modal-title">編輯食材</div>
      <button class="ing-modal-close" onclick="this.closest('.ing-modal-overlay').remove()">✕</button>
    </div>
    <div class="ing-form-group">
      <label class="ing-form-label">食材名稱 *</label>
      <input type="text" class="ing-form-input" id="_ing-edit-name" value="${escHtml(ing.name)}">
    </div>
    <div class="ing-form-group">
      <label class="ing-form-label">計量單位</label>
      <select class="ing-form-select" id="_ing-edit-unit">
        <option value="斤" ${ing.unit==='斤'?'selected':''}>斤</option>
        <option value="g" ${ing.unit==='g'?'selected':''}>g</option>
        <option value="kg" ${ing.unit==='kg'?'selected':''}>kg</option>
        <option value="個" ${ing.unit==='個'?'selected':''}>個</option>
        <option value="份" ${ing.unit==='份'?'selected':''}>份</option>
        <option value="盒" ${ing.unit==='盒'?'selected':''}>盒</option>
      </select>
    </div>
    <div class="ing-form-group">
      <label class="ing-form-label">低庫存警戒值</label>
      <input type="number" class="ing-form-input" id="_ing-edit-threshold" value="${ing.low_stock_threshold||''}" placeholder="空白表示不設警戒" min="0" step="0.1">
    </div>
    <div class="ing-form-group">
      <label class="ing-form-label">預設解凍時間（小時）</label>
      <input type="number" class="ing-form-input" id="_ing-edit-thaw-hours" value="${ing.default_thaw_hours||''}" placeholder="例：8" min="0" step="0.5">
      <div class="ing-form-hint">轉解凍時自動帶入完成時間</div>
    </div>
    <div class="ing-modal-footer">
      <button class="ing-modal-cancel" onclick="this.closest('.ing-modal-overlay').remove()">取消</button>
      <button class="ing-modal-submit" onclick="submitEditIngredient(${id},this)">儲存變更</button>
    </div>
  </div>`;
  overlay.onclick = e => { if (e.target === overlay) overlay.remove(); };
  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('open'));
}

async function submitEditIngredient(id, btn) {
  const name = document.getElementById('_ing-edit-name')?.value.trim();
  const unit = document.getElementById('_ing-edit-unit')?.value;
  const threshold = parseFloat(document.getElementById('_ing-edit-threshold')?.value) || 0;
  const thawHours = parseFloat(document.getElementById('_ing-edit-thaw-hours')?.value) || 0;
  if (!name) { showToast('請輸入食材名稱', 'error'); return; }
  btn.disabled=true; btn.textContent='儲存中…';
  try {
    const res = await apiFetch(`/api/ingredients/${id}`, { method:'PUT', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ name, unit, low_stock_threshold: threshold, default_thaw_hours: thawHours }) });
    const j = await res.json();
    if (j.success) { showToast('✅ 已更新', 'success'); btn.closest('.ing-modal-overlay').remove(); loadIngredientsPage(); }
    else { showToast(j.message||'更新失敗', 'error'); btn.disabled=false; btn.textContent='儲存變更'; }
  } catch(e) { showToast('網路錯誤','error'); btn.disabled=false; btn.textContent='儲存變更'; }
}

async function deleteIngredient(id, name) {
  if (!confirm(`確定刪除「${name}」？此操作無法復原。`)) return;
  try {
    const res = await apiFetch(`/api/ingredients/${id}`, { method:'DELETE' });
    const j = await res.json();
    if (j.success) { showToast(`✅ 已刪除「${name}」`, 'success'); loadIngredientsPage(); }
    else showToast(j.message||'刪除失敗', 'error');
  } catch(e) { showToast('網路錯誤','error'); }
}

function openIngActionModal(id, action) {
  const ing = _ingredients.find(i=>i.id===id);
  if (!ing) return;
  const labels = { purchase:'進貨入庫', 'freeze-to-thaw':'轉解凍中', 'thaw-complete':'完成解凍→冷藏可販售', scrap:'報廢' };
  const colors = { purchase:'#60a5fa', 'freeze-to-thaw':'#a78bfa', 'thaw-complete':'#4ade80', scrap:'#f87171' };
  const infos = [
    { label:'冷凍庫存', value:`${Number(ing.frozen_stock).toFixed(1)} ${ing.unit}` },
    { label:'解凍中', value:`${Number(ing.thawing_stock).toFixed(1)} ${ing.unit}` },
    { label:'冷藏可販售', value:`${Number(ing.refrigerated_stock).toFixed(1)} ${ing.unit}` },
  ];
  let extraFields = '';
  if (action === 'freeze-to-thaw') {
    // 自動帶入預設解凍時間
    let defaultThawVal = '';
    if (ing.default_thaw_hours && Number(ing.default_thaw_hours) > 0) {
      const now = new Date();
      now.setMinutes(now.getMinutes() + Math.round(Number(ing.default_thaw_hours) * 60));
      // format to datetime-local: YYYY-MM-DDTHH:mm
      const pad = v => String(v).padStart(2,'0');
      defaultThawVal = `${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
    }
    extraFields = `<div class="ing-form-group">
      <label class="ing-form-label">預計解凍完成時間</label>
      <input type="datetime-local" class="ing-form-input" id="_act-thawtime" value="${defaultThawVal}">
      ${ing.default_thaw_hours > 0 ? `<div class="ing-form-hint">已依預設 ${ing.default_thaw_hours} 小時自動帶入，可手動修改</div>` : ''}
    </div>`;
  } else if (action === 'purchase') {
    extraFields = `<div class="ing-form-group">
      <label class="ing-form-label">批號（選填）</label>
      <input type="text" class="ing-form-input" id="_act-batchno" placeholder="自動產生">
    </div>`;
  } else if (action === 'scrap') {
    extraFields = `<div class="ing-form-group">
      <label class="ing-form-label">報廢來源</label>
      <select class="ing-form-select" id="_act-from">
        <option value="refrigerated">冷藏可販售</option>
        <option value="frozen">冷凍庫存</option>
        <option value="thawing">解凍中</option>
      </select>
    </div><div class="ing-form-group">
      <label class="ing-form-label">報廢原因</label>
      <input type="text" class="ing-form-input" id="_act-reason" placeholder="例：過期、損壞">
    </div>`;
  }

  const overlay = document.createElement('div');
  overlay.className = 'ing-modal-overlay';
  overlay.innerHTML = `<div class="ing-action-modal">
    <div class="ing-modal-header">
      <div class="ing-modal-title" style="color:${colors[action]}">${labels[action]}｜${escHtml(ing.name)}</div>
      <button class="ing-modal-close" onclick="this.closest('.ing-modal-overlay').remove()">✕</button>
    </div>
    <div class="ing-action-info">
      ${infos.map(r=>`<div class="ing-action-info-row"><span class="ing-action-info-label">${r.label}</span><span class="ing-action-info-value">${r.value}</span></div>`).join('')}
    </div>
    <div class="ing-form-group">
      <label class="ing-form-label">數量（${ing.unit}） *</label>
      <input type="number" class="ing-form-input" id="_act-amount" placeholder="0" min="0.1" step="0.1">
    </div>
    ${extraFields}
    <div class="ing-modal-footer">
      <button class="ing-modal-cancel" onclick="this.closest('.ing-modal-overlay').remove()">取消</button>
      <button class="ing-modal-submit" style="background:${colors[action]}" onclick="submitIngAction(${id},'${action}',this)">確認執行</button>
    </div>
  </div>`;
  overlay.onclick = e => { if (e.target === overlay) overlay.remove(); };
  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('open'));
  overlay.querySelector('#_act-amount').focus();
}

async function submitIngAction(id, action, btn) {
  const amt = parseFloat(document.getElementById('_act-amount')?.value);
  if (isNaN(amt)||amt<=0) { showToast('請輸入有效數量', 'error'); return; }
  let body = { amount: amt };
  if (action === 'purchase') {
    body.batch_no = document.getElementById('_act-batchno')?.value||'';
  } else if (action === 'freeze-to-thaw') {
    body.thaw_complete_time = document.getElementById('_act-thawtime')?.value||'';
  } else if (action === 'scrap') {
    body.from = document.getElementById('_act-from')?.value||'refrigerated';
    body.reason = document.getElementById('_act-reason')?.value||'報廢';
  }
  btn.disabled=true; btn.textContent='執行中…';
  try {
    const res = await apiFetch(`/api/ingredients/${id}/${action}`, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body) });
    const j = await res.json();
    const labels = { purchase:'進貨入庫', 'freeze-to-thaw':'轉解凍中', 'thaw-complete':'完成解凍', scrap:'報廢' };
    if (j.success) { showToast(`✅ ${labels[action]}完成`, 'success'); btn.closest('.ing-modal-overlay').remove(); loadIngredientsPage(); notifyInventoryChanged(); }
    else { showToast(j.message||'操作失敗', 'error'); btn.disabled=false; btn.textContent='確認執行'; }
  } catch(e) { showToast('網路錯誤','error'); btn.disabled=false; btn.textContent='確認執行'; }
}

function openBatchPurchaseModal() {
  const ingOpts = _ingredients.map(i=>`<option value="${i.id}">${escHtml(i.name)}（${i.unit}）</option>`).join('');
  const overlay = document.createElement('div');
  overlay.className = 'ing-modal-overlay';
  overlay.innerHTML = `<div class="ing-modal" style="max-width:520px">
    <div class="ing-modal-header">
      <div class="ing-modal-title">批次進貨</div>
      <button class="ing-modal-close" onclick="this.closest('.ing-modal-overlay').remove()">✕</button>
    </div>
    <div id="_batch-rows" style="display:flex;flex-direction:column;gap:10px;max-height:50vh;overflow-y:auto;margin-bottom:12px">
      <div class="_batch-row" style="display:flex;gap:8px;align-items:flex-end">
        <div style="flex:2"><label class="ing-form-label">食材</label>
          <select class="ing-form-select _batch-ing">${ingOpts}</select>
        </div>
        <div style="flex:1"><label class="ing-form-label">數量</label>
          <input type="number" class="ing-form-input _batch-amt" placeholder="0" min="0.1" step="0.1">
        </div>
        <button style="background:var(--bg-hover);border:1px solid var(--border);color:var(--danger);border-radius:6px;padding:9px 10px;cursor:pointer;font-size:16px" onclick="this.closest('._batch-row').remove()">✕</button>
      </div>
    </div>
    <button onclick="addBatchRow()" style="display:flex;align-items:center;gap:6px;background:transparent;border:1px dashed var(--border);color:var(--text-muted);border-radius:8px;padding:8px 14px;cursor:pointer;width:100%;justify-content:center;font-size:13px;transition:border-color .15s"
      onmouseover="this.style.borderColor=getComputedStyle(document.documentElement).getPropertyValue('--accent')"
      onmouseout="this.style.borderColor=getComputedStyle(document.documentElement).getPropertyValue('--border')">
      ＋ 再新增一筆
    </button>
    <div class="ing-modal-footer">
      <button class="ing-modal-cancel" onclick="this.closest('.ing-modal-overlay').remove()">取消</button>
      <button class="ing-modal-submit" onclick="submitBatchPurchase(this)">批次入庫</button>
    </div>
  </div>`;
  overlay.onclick = e => { if (e.target === overlay) overlay.remove(); };
  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('open'));
}

function addBatchRow() {
  const ingOpts = _ingredients.map(i=>`<option value="${i.id}">${escHtml(i.name)}（${i.unit}）</option>`).join('');
  const row = document.createElement('div');
  row.className = '_batch-row';
  row.style.cssText = 'display:flex;gap:8px;align-items:flex-end';
  row.innerHTML = `<div style="flex:2"><label class="ing-form-label">食材</label>
    <select class="ing-form-select _batch-ing">${ingOpts}</select></div>
    <div style="flex:1"><label class="ing-form-label">數量</label>
      <input type="number" class="ing-form-input _batch-amt" placeholder="0" min="0.1" step="0.1"></div>
    <button style="background:var(--bg-hover);border:1px solid var(--border);color:var(--danger);border-radius:6px;padding:9px 10px;cursor:pointer;font-size:16px" onclick="this.closest('._batch-row').remove()">✕</button>`;
  document.getElementById('_batch-rows').appendChild(row);
}

async function submitBatchPurchase(btn) {
  const rows = document.querySelectorAll('._batch-row');
  const items = [];
  let valid = true;
  rows.forEach(r => {
    const id = r.querySelector('._batch-ing')?.value;
    const amt = parseFloat(r.querySelector('._batch-amt')?.value);
    if (!id || isNaN(amt)||amt<=0) { valid=false; return; }
    items.push({ id, amount: amt });
  });
  if (!valid || !items.length) { showToast('請填寫所有欄位', 'error'); return; }
  btn.disabled=true; btn.textContent='入庫中…';
  let ok=0, fail=0;
  for (const item of items) {
    try {
      const res = await apiFetch(`/api/ingredients/${item.id}/purchase`, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ amount: item.amount }) });
      const j = await res.json();
      if (j.success) ok++; else fail++;
    } catch(e) { fail++; }
  }
  if (ok>0) showToast(`✅ 批次入庫完成（${ok} 筆）${fail?`，${fail} 筆失敗`:''}`, ok>0?'success':'error');
  else showToast('批次入庫失敗', 'error');
  btn.closest('.ing-modal-overlay').remove();
  loadIngredientsPage();
}

async function openIngredientLogsModal() {
  const overlay = document.createElement('div');
  overlay.className = 'ing-modal-overlay';
  overlay.innerHTML = `<div class="ing-log-modal">
    <div class="ing-log-header">
      <div class="ing-modal-title">食材異動紀錄</div>
      <button class="ing-modal-close" onclick="this.closest('.ing-modal-overlay').remove()">✕</button>
    </div>
    <div class="ing-log-body"><div class="ing-loading">載入中…</div></div>
  </div>`;
  overlay.onclick = e => { if (e.target === overlay) overlay.remove(); };
  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('open'));

  try {
    const res  = await apiFetch('/api/ingredients/logs/all?limit=200');
    const json = await res.json();
    const rows = (json.data||[]);
    const typeMap = {
      purchase:{ label:'進貨', cls:'log-type-purchase' },
      freeze_to_thaw:{ label:'轉解凍中', cls:'log-type-freeze' },
      thaw_complete:{ label:'完成解凍', cls:'log-type-thaw' },
      sale_deduct:{ label:'銷售扣料', cls:'log-type-sale' },
      scrap:{ label:'報廢', cls:'log-type-scrap' },
      manual_adjust:{ label:'手動調整', cls:'log-type-manual' }
    };
    overlay.querySelector('.ing-log-body').innerHTML = `<table class="ing-log-table">
      <thead><tr>
        <th>時間</th><th>食材</th><th>操作類型</th>
        <th>數量</th><th>操作者</th><th>備註</th>
      </tr></thead>
      <tbody>${rows.length ? rows.map((r,i) => {
        const t = typeMap[r.log_type]||{ label:r.log_type, cls:'log-type-manual' };
        return `<tr>
          <td style="white-space:nowrap;color:var(--text-muted);font-size:12px">${twTime(r.created_at,'datetime')}</td>
          <td style="font-weight:700;color:var(--text-primary)">${escHtml(r.ingredient_name||'—')}</td>
          <td><span class="ing-log-type ${t.cls}">${t.label}</span></td>
          <td style="text-align:right;font-weight:700;color:var(--accent);font-family:var(--font-mono)">${Number(r.amount||0).toFixed(1)}</td>
          <td style="color:var(--text-muted);font-size:12px">${escHtml(r.operator||'—')}</td>
          <td style="color:var(--text-secondary);font-size:12px">${escHtml(r.reason||r.note||'')}</td>
        </tr>`;
      }).join('') : '<tr><td colspan="6" style="text-align:center;padding:40px;color:var(--text-muted)">尚無異動紀錄</td></tr>'}</tbody>
    </table>`;
  } catch(e) { showToast('載入失敗','error'); }
}

async function openFormulaManagerModal() {
  const overlay = document.createElement('div');
  overlay.className = 'ing-modal-overlay';
  overlay.innerHTML = `<div class="ing-formula-modal">
    <div class="ing-log-header">
      <div class="ing-modal-title">商品扣料公式</div>
      <div style="display:flex;gap:8px;align-items:center">
        <button class="ing-btn-ghost" style="font-size:12px;padding:6px 10px" onclick="openImportModal('ingredient-formulas')">📥 匯入</button>
        <button class="ing-btn-ghost" style="font-size:12px;padding:6px 10px" onclick="exportCsv('ingredient-formulas')">📤 匯出</button>
        <button class="ing-modal-close" onclick="this.closest('.ing-modal-overlay').remove();window._formulaModal=null">✕</button>
      </div>
    </div>
    <div style="padding:0 20px;margin-top:16px"><div class="ing-formula-add">
      <div class="ing-formula-add-title">新增扣料公式</div>
      <div class="ing-formula-fields" id="_fml-fields">載入中…</div>
    </div></div>
    <div class="ing-formula-table-wrap" style="margin-top:12px">
      <table class="ing-formula-table">
        <thead><tr><th>商品</th><th>食材</th><th>每份扣除量</th><th>操作</th></tr></thead>
        <tbody id="fml-tbody"><tr><td colspan="4" style="text-align:center;padding:30px;color:var(--text-muted)">載入中…</td></tr></tbody>
      </table>
    </div>
  </div>`;
  overlay.onclick = e => { if (e.target === overlay) { overlay.remove(); window._formulaModal=null; } };
  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('open'));
  window._formulaModal = overlay;

  try {
    const [ingRes, fmRes, prodRes] = await Promise.all([
      apiFetch('/api/ingredients').then(r=>r.json()),
      apiFetch('/api/ingredients/formulas/all').then(r=>r.json()),
      apiFetch('/api/products').then(r=>r.json())
    ]);
    const ings = ingRes.data || [];
    const fms  = fmRes.data  || [];
    const prods = (prodRes.data||prodRes||[]);

    const ingOpts = ings.map(i=>`<option value="${i.id}">${escHtml(i.name)}（${i.unit}）</option>`).join('');
    const prodOpts = prods.map(p=>`<option value="${p.id}">${escHtml(p.name)}</option>`).join('');

    document.getElementById('_fml-fields').innerHTML = `
      <div class="ing-formula-field">
        <label>商品</label>
        <select id="fml-pid"><option value="">選擇商品</option>${prodOpts}</select>
      </div>
      <div class="ing-formula-field">
        <label>食材</label>
        <select id="fml-ingid"><option value="">選擇食材</option>${ingOpts}</select>
      </div>
      <div class="ing-formula-field">
        <label>每份扣除量</label>
        <input type="number" id="fml-amt" placeholder="200" step="0.1" min="0.1">
      </div>
      <div class="ing-formula-field">
        <label>單位</label>
        <div style="padding:8px 12px;background:var(--bg-card);border:1px solid var(--accent);border-radius:6px;color:var(--accent);font-size:13px;font-weight:700;min-width:40px">g</div>
      </div>
      <button class="ing-btn-primary" onclick="addFormula()" style="margin-top:auto">新增</button>`;

    document.getElementById('fml-tbody').innerHTML = fms.length ? fms.map(f=>`<tr>
      <td style="font-weight:600;color:var(--text-primary)">${escHtml(f.product_name||'—')}</td>
      <td style="color:var(--text-secondary)">${escHtml(f.ingredient_name||'—')}</td>
      <td style="text-align:center;font-weight:700;color:var(--accent);font-family:var(--font-mono)">${f.amount_per_unit} g</td>
      <td style="text-align:center">
        <button onclick="deleteFormula(${f.id},this)" style="background:rgba(248,113,113,.12);border:1px solid rgba(248,113,113,.3);color:#f87171;cursor:pointer;padding:4px 10px;border-radius:5px;font-size:12px;font-weight:600;transition:background .12s"
          onmouseover="this.style.background='rgba(248,113,113,.25)'" onmouseout="this.style.background='rgba(248,113,113,.12)'">刪除</button>
      </td>
    </tr>`).join('') : '<tr><td colspan="4" style="text-align:center;padding:30px;color:var(--text-muted)">尚無公式</td></tr>';

  } catch(e) { showToast('載入失敗','error'); }
}

async function addFormula() {
  const pid = document.getElementById('fml-pid')?.value;
  const iid = document.getElementById('fml-ingid')?.value;
  const amt = document.getElementById('fml-amt')?.value;
  if (!pid||!iid||!amt) { showToast('請填寫所有欄位', 'error'); return; }
  const res  = await apiFetch('/api/ingredients/formulas/add', { method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ product_id:Number(pid), ingredient_id:Number(iid), amount_per_unit:Number(amt) }) });
  const json = await res.json();
  if (json.success) {
    showToast('✅ 公式已新增', 'success');
    if (window._formulaModal) { window._formulaModal.remove(); window._formulaModal=null; openFormulaManagerModal(); }
  } else showToast(json.message||'新增失敗', 'error');
}

async function deleteFormula(id, btn) {
  if (!confirm('確定刪除此扣料公式？')) return;
  const res = await apiFetch(`/api/ingredients/formulas/${id}`, { method:'DELETE' });
  const json = await res.json();
  if (json.success) { btn.closest('tr').remove(); showToast('✅ 已刪除', 'success'); }
}


// ════════════════════════════════════════════════════════
// ===== 匯入 / 匯出功能 =====
// ════════════════════════════════════════════════════════

const IMPORT_CONFIG = {
  'products':            { title:'匯入商品',     template:'products',            fields:['商品名稱','分類','售價'] },
  'product-inventory':   { title:'匯入商品庫存', template:'product-inventory',   fields:['商品名稱','每份克數','補充庫存(g)'] },
  'ingredients':         { title:'匯入食材',     template:'ingredients',          fields:['食材名稱','單位(g/斤/kg)','冷凍庫存'] },
  'ingredient-formulas': { title:'匯入扣料公式', template:'ingredient-formulas',  fields:['商品名稱','食材名稱','每份扣除量(g)'] },
};

function downloadTemplate(type) {
  window.open(`/api/template/${type}`, '_blank');
}

function exportCsv(type) {
  // ★ 不用 window.open（不帶 token）→ 改用 apiFetch 帶 token 後 blob 下載
  downloadWithAuth(`/api/export/${type}`, `${type}_export.csv`);
}

async function downloadWithAuth(url, defaultFilename) {
  try {
    const res = await apiFetch(url, { method: 'GET' });
    if (!res.ok) {
      let msg = '匯出失敗';
      try { const err = await res.json(); msg = err.message || err.error || msg; } catch {}
      showToast('❌ ' + msg, 'error');
      return;
    }
    // 從 Content-Disposition 取檔名（若有的話）
    const cd = res.headers.get('Content-Disposition') || '';
    const match = cd.match(/filename="?([^";]+)"?/);
    const filename = match ? match[1] : defaultFilename;
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(objectUrl);
  } catch(e) {
    showToast('❌ 匯出失敗：' + e.message, 'error');
  }
}

function parseCsvText(text) {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').filter(l => l.trim());
  if (!lines.length) return [];
  function parseLine(line) {
    const result = []; let cur = '', inQ = false;
    // remove BOM
    if (line.charCodeAt(0) === 0xFEFF) line = line.slice(1);
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') { if (inQ && line[i+1]==='"') { cur += '"'; i++; } else inQ = !inQ; }
      else if (c === ',' && !inQ) { result.push(cur); cur = ''; }
      else cur += c;
    }
    result.push(cur);
    return result;
  }
  let headers = parseLine(lines[0]);
  // strip BOM from first header
  if (headers[0] && headers[0].charCodeAt(0) === 0xFEFF) headers[0] = headers[0].slice(1);
  return lines.slice(1).map(l => {
    const vals = parseLine(l);
    const obj = {};
    headers.forEach((h, i) => { obj[h.trim()] = (vals[i] || '').trim(); });
    return obj;
  });
}

function openImportModal(type) {
  const cfg = IMPORT_CONFIG[type];
  if (!cfg) return;
  const overlay = document.createElement('div');
  overlay.className = 'ing-modal-overlay';
  overlay.innerHTML = `<div class="ing-modal" style="max-width:600px">
    <div class="ing-modal-header">
      <div class="ing-modal-title">${cfg.title}</div>
      <button class="ing-modal-close" onclick="this.closest('.ing-modal-overlay').remove()">✕</button>
    </div>
    <div class="ing-form-group">
      <div style="display:flex;gap:8px;margin-bottom:10px">
        <label class="ing-btn-secondary" style="cursor:pointer;display:inline-flex;align-items:center;gap:6px;padding:8px 14px;font-size:13px;font-weight:600">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
          選擇 CSV 檔案
          <input type="file" accept=".csv,.txt" style="display:none" onchange="previewImportCsv(this,'${type}')">
        </label>
        <button class="ing-btn-ghost" onclick="downloadTemplate('${type}')">📋 下載範本</button>
      </div>
      <div class="ing-form-hint">支援 CSV 格式。必填欄位：${cfg.fields.join('、')}</div>
    </div>
    <div id="_import-preview-${type}" style="display:none">
      <div style="font-size:12px;font-weight:700;color:var(--accent);text-transform:uppercase;letter-spacing:.05em;margin-bottom:8px">預覽（前5筆）</div>
      <div id="_import-preview-table-${type}" style="overflow-x:auto;max-height:200px;border:1px solid var(--border);border-radius:8px"></div>
      <div id="_import-count-${type}" style="font-size:12px;color:var(--text-muted);margin-top:6px"></div>
    </div>
    <div id="_import-result-${type}" style="display:none;padding:12px;border-radius:8px;font-size:13px;margin-top:10px"></div>
    <div class="ing-modal-footer">
      <button class="ing-modal-cancel" onclick="this.closest('.ing-modal-overlay').remove()">取消</button>
      <button class="ing-modal-submit" id="_import-submit-${type}" style="display:none" onclick="submitImport('${type}',this)">開始匯入</button>
    </div>
  </div>`;
  overlay.onclick = e => { if (e.target === overlay) overlay.remove(); };
  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('open'));
}

let _importData = {};

function previewImportCsv(input, type) {
  const file = input.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = e => {
    const rows = parseCsvText(e.target.result);
    _importData[type] = rows;
    const preview = rows.slice(0, 5);
    const keys = Object.keys(preview[0] || {});
    const table = `<table style="width:100%;border-collapse:collapse;font-size:11px">
      <thead><tr>${keys.map(k=>`<th style="padding:6px 8px;background:var(--bg-card);color:var(--accent);font-size:10px;white-space:nowrap;border-bottom:1px solid var(--border)">${escHtml(k)}</th>`).join('')}</tr></thead>
      <tbody>${preview.map(r=>`<tr>${keys.map(k=>`<td style="padding:5px 8px;border-bottom:1px solid rgba(255,255,255,.05);color:var(--text-secondary);white-space:nowrap">${escHtml(r[k]||'')}</td>`).join('')}</tr>`).join('')}</tbody>
    </table>`;
    const previewDiv = document.getElementById(`_import-preview-${type}`);
    document.getElementById(`_import-preview-table-${type}`).innerHTML = table;
    document.getElementById(`_import-count-${type}`).textContent = `共 ${rows.length} 筆資料`;
    previewDiv.style.display = '';
    document.getElementById(`_import-submit-${type}`).style.display = '';
    document.getElementById(`_import-result-${type}`).style.display = 'none';
  };
  reader.readAsText(file, 'UTF-8');
}

async function submitImport(type, btn) {
  const rows = _importData[type];
  if (!rows || !rows.length) { showToast('請先選擇 CSV 檔案', 'error'); return; }
  btn.disabled = true; btn.textContent = '匯入中…';
  try {
    const res  = await apiFetch(`/api/import/${type}`, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ rows }) });
    const resultDiv = document.getElementById(`_import-result-${type}`);

    // ── v18-r1-fix1：先檢查 HTTP 狀態，處理 403 授權擋住的情況 ──
    if (!res.ok) {
      let errMsg = `HTTP ${res.status}`;
      try {
        const errJson = await res.json();
        errMsg = errJson.message || errMsg;
      } catch {}
      resultDiv.innerHTML = `<div style="color:#f87171">❌ 匯入失敗：${escHtml(errMsg)}</div>`;
      resultDiv.style.cssText = 'display:block;background:rgba(248,113,113,.08);border:1px solid rgba(248,113,113,.3);border-radius:8px;padding:12px;margin-top:10px';
      showToast('匯入失敗：' + errMsg, 'error');
      btn.disabled = false; btn.textContent = '開始匯入';
      return;
    }

    const json = await res.json();
    if (json.success) {
      const parts = [];
      if (json.added)   parts.push(`新增 ${json.added} 筆`);
      if (json.updated) parts.push(`更新 ${json.updated} 筆`);
      if (json.failed)  parts.push(`失敗 ${json.failed} 筆`);
      let html = `<div style="color:var(--success);font-weight:700;margin-bottom:6px">✅ 匯入完成：${parts.join('、')}</div>`;
      if (json.errors?.length) {
        html += `<div style="color:#f87171;font-size:12px;max-height:80px;overflow-y:auto">${json.errors.map(e=>`<div>⚠️ ${escHtml(e)}</div>`).join('')}</div>`;
      }
      resultDiv.innerHTML = html;
      resultDiv.style.cssText = 'display:block;background:rgba(74,222,128,.08);border:1px solid rgba(74,222,128,.3);border-radius:8px;padding:12px;margin-top:10px';
      // reload relevant data（只有真的寫入成功才重新載入）
      if (type === 'products' || type === 'product-inventory') { loadInventoryPage(); if (typeof loadProductsPage === 'function') loadProductsPage(); }
      if (type === 'ingredients' || type === 'ingredient-formulas') loadIngredientsPage();
      showToast('匯入完成', 'success');
    } else {
      resultDiv.innerHTML = `<div style="color:#f87171">❌ 匯入失敗：${escHtml(json.message)}</div>`;
      resultDiv.style.cssText = 'display:block;background:rgba(248,113,113,.08);border:1px solid rgba(248,113,113,.3);border-radius:8px;padding:12px;margin-top:10px';
      showToast('匯入失敗：' + (json.message || ''), 'error');
    }
  } catch(e) { showToast('網路錯誤：' + e.message, 'error'); }
  btn.disabled = false; btn.textContent = '開始匯入';
}

// 食材操作後通知點餐頁刷新（若目前在 POS 頁）
function notifyInventoryChanged() {
  const posPage = document.getElementById('page-pos');
  if (posPage && posPage.classList.contains('active')) {
    refreshInventoryForProducts();
  }
}


// ── v18：訂單頁自動 polling（每 10 秒，確保 WSS 失效時也能同步）──────────────
(function initOrderPolling() {
  let _pollInterval = null;
  // 原本 showPage 函數的包裝，切到訂單頁時啟動 polling
  const _origShowPage = typeof showPage === 'function' ? showPage : null;
  if (_origShowPage) {
    window._orderPollingShowPage = function(name) {
      _origShowPage(name);
      if (name === 'orders') {
        if (!_pollInterval) {
          _pollInterval = setInterval(() => {
            if (typeof refreshCurrentOrderView === 'function') {
              refreshCurrentOrderView(); // fix18-07：維持目前分頁
            }
          }, 10000); // 每 10 秒
        }
      } else {
        if (_pollInterval) { clearInterval(_pollInterval); _pollInterval = null; }
      }
    };
    // 替換全域 showPage（只在 DOMContentLoaded 後）
    document.addEventListener('DOMContentLoaded', () => {
      window.showPage = window._orderPollingShowPage;
    });
  }
})();

// ── v18 fix6：WSS Client — 帶 token 連線，確保 store_id 綁定 ──────────────
(function initWebPosWss() {
  let _wssRetry = 0;
  function connectWss() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    // ★ fix6：帶 JWT token，讓 server 綁定 store_id
    // 若尚未登入（無 token），沿用預設 store_001（向後相容）
    const token = getToken();
    const url   = proto + '//' + location.host + '/orders'
      + (token ? '?token=' + encodeURIComponent(token) : '');
    let ws;
    try { ws = new WebSocket(url); } catch(e) { return; }

    ws.onopen = () => {
      _wssRetry = 0;
      console.log('[WSS] Web POS 已連線:', String(url).replace(/([?&]token=)[^&]*/, '$1***')); // C5.1：診斷紀錄不含 JWT
    };

    ws.onmessage = (evt) => {
      let msg;
      try { msg = JSON.parse(evt.data); } catch { return; }

      // order_status_changed → 無條件刷新訂單（不管在哪個頁面都要保持資料最新）
      if (msg.type === 'order_status_changed') {
        const updatedOrder = msg.order;
        console.log('[WSS] 收到 order_status_changed:', updatedOrder?.order_number, '→', updatedOrder?.order_status);

        // v18修正：Web POS 用 page-orders class.active 控制顯示，不是 style.display
        // 無論訂單頁是否顯示，都更新資料；若在訂單頁則立即重新渲染
        if (typeof refreshCurrentOrderView === 'function') {
          refreshCurrentOrderView(); // fix18-07：維持目前分頁
        }

        // 若目前在訂單頁，更新狀態 badge（不需等 loadOrders 完成）
        const ordersPage = document.getElementById('page-orders');
        if (ordersPage?.classList.contains('active') && typeof showToast === 'function') {
          showToast('🔄 訂單狀態更新：' + (updatedOrder?.order_number || '') + ' → ' + (updatedOrder?.order_status || ''));
        }
      }

      // new_line_order → 通知 + 刷新
      if (msg.type === 'new_line_order') {
        const o = msg.order;
        if (typeof showToast === 'function') {
          showToast('🔔 LINE 新訂單：' + (o?.order_number || '') + ' / ' + (o?.customer_name || ''));
        }
        if (typeof refreshCurrentOrderView === 'function') {
          refreshCurrentOrderView(); // fix18-07：維持目前分頁
        }
      }

      // linepay_paid → LINE Pay 付款成功通知 + 刷新（fix18-02）
      if (msg.type === 'linepay_paid') {
        const orderNo = msg.order_number || '';
        const source  = msg.confirm_source || '';
        const label   = source === 'manual' ? 'LINE Pay 現場確認已收款' : 'LINE Pay 付款成功';
        if (typeof showToast === 'function') {
          showToast('💚 ' + label + (orderNo ? '：' + orderNo : ''));
        }
        // 刷新訂單列表（無論目前在哪個頁面）
        if (typeof refreshCurrentOrderView === 'function') {
          refreshCurrentOrderView(); // fix18-07：維持目前分頁
        }
        // 刷新儀表板統計
        if (typeof loadDashboard === 'function') {
          const dash = document.getElementById('page-dashboard');
          if (dash?.classList.contains('active')) loadDashboard();
        }
      }
    };

    ws.onclose = () => {
      const delay = Math.min(1000 * Math.pow(2, _wssRetry++), 30000);
      console.log('[WSS] 斷線，', delay, 'ms 後重連');
      setTimeout(connectWss, delay);
    };

    ws.onerror = () => ws.close();
  }

  // DOMContentLoaded 後連線
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', connectWss);
  } else {
    connectWss();
  }
})();

// ═══════════════════════════════════════════════════════
// fix16c-hotfix: 金流 API 設定頁（8個 provider）
// ═══════════════════════════════════════════════════════

const GATEWAY_PROVIDERS = [
  { code: 'linepay',             name: 'LINE Pay',        icon: '💚' },
  { code: 'ecpay',               name: '綠界 ECPay',      icon: '🟢' },
  { code: 'newebpay',            name: '藍新 NewebPay',   icon: '🔵' },
  { code: 'jkopay',              name: '街口支付',         icon: '🟠' },
  { code: 'pxpay',               name: '全支付',           icon: '🔴' },
  { code: 'applepay',            name: 'Apple Pay',       icon: '🍎' },
  { code: 'googlepay',           name: 'Google Pay',      icon: '🎨' },
  { code: 'creditcard_terminal', name: '信用卡刷卡機',     icon: '💳' },
];

async function loadGatewayCards() {
  const container = document.getElementById('gatewayCards');
  if (!container) return;

  if (!hasFeature('payment_api')) {
    container.innerHTML =
      '<div style="grid-column:1/-1;text-align:center;padding:40px;color:#ef4444">' +
      '🔒 金流 API 功能尚未授權，請聯絡系統管理員升級方案。</div>';
    return;
  }

  container.innerHTML = '<div style="grid-column:1/-1;color:var(--text-secondary,#64748b);padding:20px">載入中...</div>';

  let gwMap = {};
  try {
    const res  = await apiFetch('/api/payment-gateways');
    if (res && res.ok) {
      const json = await res.json();
      if (json.success) {
        (json.data || []).forEach(g => { gwMap[g.code] = g; });
      }
    }
  } catch {}

  const origin = window.location.origin;
  container.innerHTML = GATEWAY_PROVIDERS.map(p => {
    const gw = gwMap[p.code] || {};
    // fix16e: gwId 已移除，只使用 provider code
    return `
    <div class="settings-card" style="border:1px solid var(--border,#2a2d3e)">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px">
        <span style="font-size:1.4rem">${p.icon}</span>
        <div>
          <div style="font-weight:700;font-size:.95rem">${escHtml(p.name)}</div>
          <div style="font-size:.75rem;color:var(--text-secondary,#64748b)">${p.code}</div>
        </div>
        <label class="pm-toggle" style="margin-left:auto">
          <input type="checkbox" id="gw-enabled-${p.code}" ${gw.is_active ? 'checked' : ''}>
          <span class="pm-toggle-slider"></span>
        </label>
      </div>

      <div style="display:grid;gap:10px">
        <div>
          <label style="font-size:.78rem;color:var(--text-secondary,#64748b)">模式</label>
          <select id="gw-mode-${p.code}" style="width:100%;padding:6px 8px;border-radius:6px;border:1px solid var(--border,#2a2d3e);background:var(--bg,#0f1117);color:var(--text-primary,#e2e8f0);font-size:.85rem">
            <option value="test"  ${(gw.mode||'test')==='test'?'selected':''}>🧪 測試模式</option>
            <option value="live"  ${(gw.mode||'')==='live'?'selected':''}>🟢 正式模式</option>
          </select>
        </div>
        <div>
          <label style="font-size:.78rem;color:var(--text-secondary,#64748b)">Merchant ID / Channel ID</label>
          <input id="gw-mid-${p.code}" type="text" value="${escHtml(gw.merchant_id||'')}" placeholder="輸入商店代號"
            style="width:100%;padding:6px 8px;border-radius:6px;border:1px solid var(--border,#2a2d3e);background:var(--bg,#0f1117);color:var(--text-primary,#e2e8f0);font-size:.85rem;box-sizing:border-box">
        </div>
        <div>
          <label style="font-size:.78rem;color:var(--text-secondary,#64748b)">API Key${gw.api_key?'（●●●●'+gw.api_key.slice(-4)+'）':''}</label>
          <input id="gw-apikey-${p.code}" type="password" value="" placeholder="留空表示不更新"
            style="width:100%;padding:6px 8px;border-radius:6px;border:1px solid var(--border,#2a2d3e);background:var(--bg,#0f1117);color:var(--text-primary,#e2e8f0);font-size:.85rem;box-sizing:border-box">
        </div>
        <div>
          <label style="font-size:.78rem;color:var(--text-secondary,#64748b)">Secret Key${gw.secret_key?'（●●●●'+gw.secret_key.slice(-4)+'）':''}</label>
          <input id="gw-secret-${p.code}" type="password" value="" placeholder="留空表示不更新"
            style="width:100%;padding:6px 8px;border-radius:6px;border:1px solid var(--border,#2a2d3e);background:var(--bg,#0f1117);color:var(--text-primary,#e2e8f0);font-size:.85rem;box-sizing:border-box">
        </div>
        <div>
          <label style="font-size:.78rem;color:var(--text-secondary,#64748b)">Webhook URL</label>
          <input id="gw-webhook-${p.code}" type="text"
            value="${escHtml(gw.webhook_url || origin + '/api/' + p.code + '/webhook')}"
            style="width:100%;padding:6px 8px;border-radius:6px;border:1px solid var(--border,#2a2d3e);background:var(--bg,#0f1117);color:var(--text-primary,#e2e8f0);font-size:.85rem;box-sizing:border-box">
        </div>
        <div>
          <label style="font-size:.78rem;color:var(--text-secondary,#64748b)">Callback URL（LINE Pay 付款成功 redirect）</label>
          <input id="gw-callback-${p.code}" type="text"
            value="${escHtml(gw.callback_url || origin + '/api/' + p.code + '/confirm')}"
            style="width:100%;padding:6px 8px;border-radius:6px;border:1px solid var(--border,#2a2d3e);background:var(--bg,#0f1117);color:var(--text-primary,#e2e8f0);font-size:.85rem;box-sizing:border-box">
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:4px">
          <button class="btn-primary" style="flex:1;min-width:80px;font-size:.82rem"
            onclick="saveGateway('${p.code}')">💾 儲存</button>
          <button class="btn-secondary" style="font-size:.82rem"
            onclick="testGateway('${p.code}')">🔗 測試連線</button>
        </div>
        <div id="gw-result-${p.code}" style="font-size:.78rem;color:var(--text-secondary,#64748b)"></div>
      </div>
    </div>`;
  }).join('');
}

// fix16d: saveGateway/testGateway 改用 provider code（不用 id）
// PUT /api/payment-gateways/:provider（upsert，後端 INSERT OR IGNORE）
async function saveGateway(code) {
  const g = (k) => document.getElementById('gw-' + k + '-' + code);
  const resEl = document.getElementById('gw-result-' + code);
  if (!g('enabled')) { console.warn('saveGateway: element not found for', code); return; }

  const body = {
    is_active:    g('enabled').checked ? 1 : 0,
    mode:         g('mode')?.value     || 'test',
    merchant_id:  (g('mid')?.value     || '').trim(),
    webhook_url:  (g('webhook')?.value || '').trim(),
    callback_url: (g('callback')?.value|| '').trim(),
  };
  const apiKey = g('apikey')?.value || '';
  const secret = g('secret')?.value || '';
  if (apiKey && !apiKey.startsWith('••••')) body.api_key    = apiKey;
  if (secret && !secret.startsWith('••••')) body.secret_key = secret;

  if (resEl) resEl.textContent = '儲存中...';
  try {
    // fix16d: 使用 provider code 路徑（不用 id）
    const res  = await apiFetch('/api/payment-gateways/' + code, { method: 'PUT', body: JSON.stringify(body) });
    if (!res || !res.ok) {
      if (resEl) resEl.textContent = '❌ 儲存失敗（HTTP ' + (res?.status || '?') + '）';
      return;
    }
    const json = await res.json();
    if (resEl) resEl.textContent = json.success ? '✅ 已儲存' : '❌ ' + json.message;
    if (json.success) setTimeout(() => loadGatewayCards(), 800);
  } catch(e) {
    if (resEl) resEl.textContent = '❌ ' + e.message;
  }
}

// fix16d: testGateway 改用 provider code 路徑
async function testGateway(code) {
  const resEl = document.getElementById('gw-result-' + code);
  if (resEl) resEl.innerHTML = '<span style="color:#94a3b8">測試中…</span>';
  try {
    // 對 linepay 直接呼叫真實測試 API，並傳入目前表單的 mode
    let body = {};
    if (code === 'linepay') {
      const modeEl   = document.getElementById(`gw-mode-${code}`);
      const midEl    = document.getElementById(`gw-mid-${code}`);
      const secretEl = document.getElementById(`gw-secret-${code}`);
      if (modeEl)   body.mode           = modeEl.value;
      if (midEl)    body.channel_id     = midEl.value;
      if (secretEl && secretEl.value) body.channel_secret = secretEl.value;
      // 若 secret 欄位空白，後端會從 DB 讀取
    }
    const res  = await apiFetch('/api/payment-gateways/' + code + '/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = await res.json();
    if (resEl) {
      const color = json.success ? '#06C755' : '#ef4444';
      const icon  = json.success ? '✅' : '❌';
      resEl.innerHTML = `<span style="color:${color};font-weight:600">${icon} ${json.message || ''}</span>`;
      if (json.return_code && !json.success) {
        resEl.innerHTML += `<br><span style="font-size:11px;color:#94a3b8">LINE Pay returnCode: ${json.return_code} | ${json.apiBase || ''}</span>`;
      }
    }
  } catch(e) {
    if (resEl) resEl.innerHTML = `<span style="color:#ef4444">❌ ${e.message}</span>`;
  }
}

// ===== v18-features: Android 平板功能權限 =====

const ANDROID_FEATURES_DEFAULT_WEB = {
  pos: true, orders: true, reports: false, products: false,
  inventory: false, payment_methods: false, delivery_settings: false,
  line_orders: true, line_products: false, settings: true,
  sync: true, print_settings: true
};

const ANDROID_FEATURE_KEYS = [
  'pos', 'orders', 'reports', 'products', 'inventory',
  'payment_methods', 'delivery_settings', 'line_orders',
  'line_products', 'settings', 'sync', 'print_settings'
];

async function loadAndroidFeaturesTab() {
  const loadingEl = document.getElementById('android-features-loading');
  const formEl    = document.getElementById('android-features-form');
  if (!loadingEl || !formEl) return;

  loadingEl.style.display = 'block';
  formEl.style.display    = 'none';

  try {
    const res  = await apiFetch('/api/settings');
    const json = await res.json();
    if (!json.success) throw new Error('無法載入設定');

    let features = { ...ANDROID_FEATURES_DEFAULT_WEB };
    const raw = json.data && json.data.android_features;
    if (raw) {
      try { features = { ...features, ...JSON.parse(raw) }; } catch {}
    }

    ANDROID_FEATURE_KEYS.forEach(key => {
      const el = document.getElementById('af-' + key);
      if (el) el.checked = features[key] !== false;
    });

    loadingEl.style.display = 'none';
    formEl.style.display    = 'block';
  } catch (e) {
    loadingEl.textContent = '載入失敗：' + e.message;
  }
}

async function saveAndroidFeatures() {
  const statusEl = document.getElementById('android-features-status');
  const features = {};
  ANDROID_FEATURE_KEYS.forEach(key => {
    const el = document.getElementById('af-' + key);
    features[key] = el ? el.checked : true;
  });

  try {
    const res  = await apiFetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ android_features: JSON.stringify(features) })
    });
    const json = await res.json();
    if (!json.success) throw new Error(json.message || '儲存失敗');

    if (statusEl) {
      statusEl.textContent = '✅ 已儲存，平板同步後生效';
      statusEl.style.color = '#27ae60';
      statusEl.style.display = 'inline';
      setTimeout(() => { statusEl.style.display = 'none'; }, 3000);
    }
    showToast('Android 平板權限已儲存', 'success');
  } catch (e) {
    if (statusEl) {
      statusEl.textContent = '❌ ' + e.message;
      statusEl.style.color = '#e53935';
      statusEl.style.display = 'inline';
    }
    showToast('儲存失敗：' + e.message, 'error');
  }
}

// ═══════════════════════════════════════════════════════
// fix18-06: 外送費設定 Tab
// ═══════════════════════════════════════════════════════

let _deliveryRules = [];

async function loadDeliveryFeeTab() {
  await loadSettings();
  // 填入基本欄位
  const setVal = (id, key, fallback = '') => {
    const el = document.getElementById(id);
    if (el) el.value = settings[key] ?? fallback;
  };
  const setChk = (id, key, fallback = false) => {
    const el = document.getElementById(id);
    if (el) el.checked = (settings[key] ?? (fallback ? '1' : '0')) === '1';
  };
  setVal('set-store_address',               'store_address');
  setVal('set-store_lat',                   'store_lat');
  setVal('set-store_lng',                   'store_lng');
  // fix18-10-hotfix26-F7：店家商家名稱／Place ID（隱藏）／定位模式
  setVal('set-store_place_name',             'store_place_name');
  setVal('set-store_place_id',               'store_place_id');
  _storeCoordinateMode = (String(settings['store_coordinate_mode'] || 'auto') === 'manual') ? 'manual' : 'auto';
  renderStoreCoordinateModeLabel();
  setVal('set-delivery_max_distance_km',    'delivery_max_distance_km',  '7');
  setVal('set-delivery_basic_fee',          'delivery_basic_fee',        '50');
  // C5：set-delivery_free_threshold 輸入欄位已從後台移除，不再載入這個值到 UI
  // （delivery_free_threshold 資料庫欄位保留，只供舊店 legacy fallback 使用）。
  setChk('set-delivery_distance_fee_enabled', 'delivery_distance_fee_enabled', true);
  setChk('set-coupon_apply_to_delivery_fee',  'coupon_apply_to_delivery_fee',  false);

  // fix18-10-hotfix26-F5：取餐地點設定載入。same_as_store 的「有效值」交給後端算好
  // （GET /api/settings 只回傳原始字串，這裡沿用跟 GET /shop 同一套「未設定過 key 時
  // 用是否已有 pickup_address 推斷預設值」規則，避免前端自己另兜一份判斷邏輯）。
  const rawSameAsStore = settings['pickup_address_same_as_store'];
  const legacyPickupAddr = String(settings['pickup_address'] || '').trim();
  const sameAsStore = (rawSameAsStore === undefined || rawSameAsStore === null || rawSameAsStore === '')
    ? !legacyPickupAddr
    : (String(rawSameAsStore) === '1' || String(rawSameAsStore).toLowerCase() === 'true');
  const el_sameAsStore = document.getElementById('set-pickup_address_same_as_store');
  if (el_sameAsStore) el_sameAsStore.checked = sameAsStore;
  setVal('set-pickup_address',      'pickup_address');
  setVal('set-pickup_address_note', 'pickup_address_note');
  setVal('set-pickup_lat',          'pickup_lat');
  setVal('set-pickup_lng',          'pickup_lng');
  // fix18-10-hotfix26-F7：取餐商家名稱／Place ID（隱藏）
  setVal('set-pickup_place_name',   'pickup_place_name');
  setVal('set-pickup_place_id',     'pickup_place_id');
  setChk('set-pickup_sync_delivery_origin', 'pickup_sync_delivery_origin', false);
  // _pickupCoordinateMode 是「目前已儲存」的定位模式，供 geocodePickupAddress() 判斷
  // 是否需要跳出「將取代手動座標」確認對話框；預設 auto。
  _pickupCoordinateMode = (String(settings['pickup_coordinate_mode'] || 'auto') === 'manual') ? 'manual' : 'auto';
  togglePickupSameAsStore();
  renderPickupCoordinateModeLabel();

  // 級距規則
  try {
    const raw = settings['delivery_distance_fee_rules'] || '';
    _deliveryRules = raw ? JSON.parse(raw) : [
      { max_km: 3, fee: 50 }, { max_km: 5, fee: 80 }, { max_km: 7, fee: 120 }
    ];
  } catch { _deliveryRules = [{ max_km: 3, fee: 50 }, { max_km: 5, fee: 80 }, { max_km: 7, fee: 120 }]; }
  renderDeliveryRules();
}

function renderDeliveryRules() {
  const cont = document.getElementById('delivery-rules-editor');
  if (!cont) return;
  // C5（需求文件五）：不再提供「沿用全店設定／legacy」選項——新模式只保留三種明確
  // 優惠模式。載入舊裸規則 { max_km, fee }（還沒有 free_mode）時，畫面先顯示「不優惠」
  // 讓店家看得懂目前狀態，但在使用者實際互動或按下「儲存」之前，不會回頭改寫 DB
  // （saveDeliveryFeeSettings() 才會把它正規化成明確的 free_mode:'none' 寫入）。
  const modeLabel = { none: '不優惠', full: '滿額全免', fixed: '滿額固定折抵' };
  cont.innerHTML = _deliveryRules.map((r, i) => {
    const mode = (r.free_mode === 'full' || r.free_mode === 'fixed' || r.free_mode === 'none') ? r.free_mode : 'none';
    const thresholdDisabled = mode === 'none';
    const discountDisabled = mode === 'none' || mode === 'full';
    const thresholdVal = r.free_threshold != null ? r.free_threshold : '';
    const discountVal = r.free_discount != null ? r.free_discount : '';
    const dimStyle = 'background:#f5f5f5;color:#aaa';
    return `
    <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:10px;padding:8px 10px;border:1px solid #eee;border-radius:8px">
      <span style="color:#888;font-size:13px;min-width:20px">${i + 1}.</span>
      <span style="font-size:13px;color:#555">距離 ≤</span>
      <input type="number" value="${r.max_km}" min="0.1" step="0.5"
        style="width:70px;padding:6px;border:1px solid #ddd;border-radius:6px"
        onchange="_deliveryRules[${i}].max_km=parseFloat(this.value)||0">
      <span style="font-size:13px;color:#555">km，外送費</span>
      <input type="number" value="${r.fee}" min="0" step="10"
        style="width:70px;padding:6px;border:1px solid #ddd;border-radius:6px"
        onchange="_deliveryRules[${i}].fee=parseInt(this.value)||0">
      <span style="font-size:13px;color:#555">NT$</span>
      <span style="font-size:13px;color:#555;margin-left:8px">優惠模式</span>
      <select onchange="_onDeliveryRuleModeChange(${i}, this.value)" style="padding:6px;border:1px solid #ddd;border-radius:6px;font-size:13px">
        ${['none', 'full', 'fixed'].map(m => `<option value="${m}" ${m === mode ? 'selected' : ''}>${modeLabel[m]}</option>`).join('')}
      </select>
      <span style="font-size:13px;color:#555">滿額門檻</span>
      <input type="number" value="${thresholdVal}" min="0" step="50" ${thresholdDisabled ? 'disabled' : ''}
        style="width:80px;padding:6px;border:1px solid #ddd;border-radius:6px;${thresholdDisabled ? dimStyle : ''}"
        onchange="_deliveryRules[${i}].free_threshold=parseFloat(this.value)||0">
      <span style="font-size:13px;color:#555">折抵</span>
      <input type="number" value="${discountVal}" min="0" step="10" ${discountDisabled ? 'disabled' : ''}
        placeholder="${mode === 'full' ? '全免' : ''}"
        style="width:70px;padding:6px;border:1px solid #ddd;border-radius:6px;${discountDisabled ? dimStyle : ''}"
        onchange="_deliveryRules[${i}].free_discount=parseInt(this.value)||0">
      <button onclick="_deliveryRules.splice(${i},1);renderDeliveryRules()"
        style="background:#ffebee;color:#e53935;border:none;border-radius:6px;padding:4px 10px;cursor:pointer;font-size:13px">✕</button>
    </div>
  `;
  }).join('');
}

// C5：切換某一列的優惠模式。不再有 legacy 選項——none/full/fixed 都補上合理預設值，
// 避免使用者切換模式後欄位是空的就直接儲存；none 明確寫入 free_threshold:0/
// free_discount:0（不再是「刪掉三個欄位」的空殼寫法）。
function _onDeliveryRuleModeChange(i, mode) {
  const r = _deliveryRules[i];
  if (mode === 'none') {
    r.free_mode = 'none';
    r.free_threshold = 0;
    r.free_discount = 0;
  } else if (mode === 'full') {
    r.free_mode = 'full';
    if (!r.free_threshold) r.free_threshold = Math.max((Number(r.fee) || 50) * 6, 100);
    r.free_discount = 0;
  } else { // fixed
    r.free_mode = 'fixed';
    if (!r.free_threshold) r.free_threshold = Math.max((Number(r.fee) || 50) * 8, 500);
    if (!r.free_discount) r.free_discount = Number(r.fee) || 50;
  }
  renderDeliveryRules();
}

function addDeliveryRule() {
  const last = _deliveryRules[_deliveryRules.length - 1];
  _deliveryRules.push({ max_km: (last ? last.max_km + 2 : 3), fee: (last ? last.fee + 30 : 50) });
  renderDeliveryRules();
}

// C3：套用建議級距（需求文件八）。點擊須先確認會覆蓋目前設定；套用後仍停留在編輯狀態，
// 不會自動送出，店家仍需按「儲存外送費設定」才會真正生效——與 utils/deliveryFeeSuggestedRules.js
// 內容保持一致（前端無法 require() 後端模組，這裡維持一份相同內容，調整建議值時兩處都要同步）。
function applySuggestedDeliveryRules() {
  if (!confirm('將覆蓋目前距離級距設定，是否繼續？')) return;
  _deliveryRules = [
    { max_km: 3,  fee: 50,  free_threshold: 300,  free_mode: 'full',  free_discount: 0 },
    { max_km: 5,  fee: 80,  free_threshold: 500,  free_mode: 'full',  free_discount: 0 },
    { max_km: 7,  fee: 120, free_threshold: 800,  free_mode: 'full',  free_discount: 0 },
    { max_km: 9,  fee: 150, free_threshold: 1000, free_mode: 'fixed', free_discount: 100 },
    { max_km: 11, fee: 180, free_threshold: 1200, free_mode: 'fixed', free_discount: 100 },
    { max_km: 13, fee: 210, free_threshold: 1500, free_mode: 'fixed', free_discount: 100 },
    { max_km: 15, fee: 240, free_threshold: 1800, free_mode: 'fixed', free_discount: 100 },
  ];
  renderDeliveryRules();
  showToast('已套用建議級距，請確認內容後按下方「儲存外送費設定」', 'success');
}


async function geocodeStoreAddress() {
  const addr = (document.getElementById('set-store_address')?.value || '').trim();
  const statusEl = document.getElementById('geocode-status');
  if (!addr) { if (statusEl) statusEl.textContent = '請先填寫店家地址'; return; }
  if (statusEl) statusEl.textContent = '座標取得中…';
  try {
    const res  = await apiFetch('/api/maps/geocode', { method: 'POST', body: JSON.stringify({ address: addr }) });
    const json = await res.json();
    if (json.success) {
      const latEl = document.getElementById('set-store_lat');
      const lngEl = document.getElementById('set-store_lng');
      if (latEl) latEl.value = json.lat;
      if (lngEl) lngEl.value = json.lng;
      if (statusEl) {
        statusEl.textContent = `✅ ${json.formatted_address}（${json.lat}, ${json.lng}）`;
        statusEl.style.color = '#2e7d32';
      }
    } else {
      if (statusEl) { statusEl.textContent = '❌ ' + (json.message || '無法取得座標'); statusEl.style.color = '#e53935'; }
    }
  } catch (e) {
    if (statusEl) { statusEl.textContent = '❌ ' + e.message; statusEl.style.color = '#e53935'; }
  }
}

async function saveDeliveryFeeSettings() {
  // 讀取規則並排序
  _deliveryRules.sort((a, b) => a.max_km - b.max_km);
  // C5（需求文件三、六）：儲存前，把每一列「還沒選過優惠模式」的規則正規化成明確的
  // free_mode:'none'（不優惠），不再讓 { max_km, fee } 這種空欄位格式被存進 DB——
  // 後端 normalizeDeliveryDistanceFeeRules() 現在也會做一樣的正規化，這裡先在前端
  // 做一次是為了讓「儲存後在畫面上重新渲染」時，下拉選單能立刻顯示明確的「不優惠」，
  // 不會等下次重新載入頁面才變成明確值。
  _deliveryRules = _deliveryRules.map(r => {
    const mode = (r.free_mode === 'full' || r.free_mode === 'fixed' || r.free_mode === 'none') ? r.free_mode : 'none';
    if (mode === 'none' && r.free_mode !== 'none') {
      return { max_km: r.max_km, fee: r.fee, free_mode: 'none', free_threshold: 0, free_discount: 0 };
    }
    return r;
  });
  // fix18-10-hotfix26-F7（需求文件廿五）：這個「儲存外送費設定」按鈕現在只負責距離級距
  // 規則本身，不再送出 store_address/store_lat/store_lng/pickup_* 欄位——那些已經各自
  // 有獨立的「儲存店家座標設定」／「儲存取餐地點設定」按鈕（saveStoreLocationSettings()／
  // savePickupLocationSettings()）。這樣「先存 pickup → 再存其他外送設定」不會把 pickup
  // 用這裡的舊 state 覆蓋回去，因為這裡根本不送 pickup_* 欄位。
  const body = {
    delivery_distance_fee_enabled: document.getElementById('set-delivery_distance_fee_enabled')?.checked ? '1' : '0',
    delivery_max_distance_km:      document.getElementById('set-delivery_max_distance_km')?.value  || '7',
    delivery_basic_fee:            document.getElementById('set-delivery_basic_fee')?.value         || '50',
    // C5：不再送出 delivery_free_threshold——舊全店滿額門檻不再由後台這個表單編輯，
    // 未送出這個 key 時，PUT /api/settings 既有規則是「未送值的 key 完全不動」，
    // 不會清空既有店家已經存在的舊值（沒有破壞性 migration）。
    coupon_apply_to_delivery_fee:  document.getElementById('set-coupon_apply_to_delivery_fee')?.checked ? '1' : '0',
    delivery_distance_fee_rules:   JSON.stringify(_deliveryRules),
  };
  try {
    const res  = await apiFetch('/api/settings', { method: 'PUT', body: JSON.stringify(body) });
    const json = await res.json();
    if (json.success) {
      settings = { ...settings, ...json.data };
      showToast('✅ 外送費設定已儲存', 'success');
    } else {
      showToast('❌ 儲存失敗：' + (json.message || ''), 'error');
    }
  } catch (e) {
    showToast('❌ ' + e.message, 'error');
  }
}

// fix18-10-hotfix26-F7：儲存店家座標設定（獨立於「儲存外送費設定」與「儲存取餐地點設定」，
// 只呼叫 PATCH /api/settings/store-location，只送 store_* 欄位，絕不動 pickup_* 欄位）。
async function saveStoreLocationSettings() {
  const body = {
    store_place_name:  document.getElementById('set-store_place_name')?.value || '',
    store_place_id:    document.getElementById('set-store_place_id')?.value || '',
    store_address:     document.getElementById('set-store_address')?.value || '',
    store_lat:          document.getElementById('set-store_lat')?.value || '',
    store_lng:          document.getElementById('set-store_lng')?.value || '',
    store_coordinate_mode: _storeCoordinateMode || 'auto',
  };
  try {
    const res  = await apiFetch('/api/settings/store-location', { method: 'PATCH', body: JSON.stringify(body) });
    const json = await res.json();
    if (json.success) {
      // fix18-10-hotfix26-F7（需求文件廿五）：把後端回傳的「當下完整 settings」整個
      // merge 進本地 cache，避免其他分頁殘留的舊 state 之後把這次剛存的值蓋掉。
      settings = { ...settings, ...json.data };
      _storeCoordinateMode = (String(settings['store_coordinate_mode'] || 'auto') === 'manual') ? 'manual' : 'auto';
      renderStoreCoordinateModeLabel();
      showToast('✅ 店家座標設定已儲存', 'success');
    } else {
      showToast('❌ 儲存失敗：' + (json.message || ''), 'error');
    }
  } catch (e) {
    showToast('❌ ' + e.message, 'error');
  }
}

// fix18-10-hotfix26-F7：儲存取餐地點設定（獨立於「儲存外送費設定」與「儲存店家座標設定」，
// 只呼叫 PATCH /api/settings/pickup-location，只送 pickup_* 欄位，絕不動 store_* 欄位）。
async function savePickupLocationSettings() {
  const sameAsStoreChecked = document.getElementById('set-pickup_address_same_as_store')?.checked ? '1' : '0';
  const placeName = document.getElementById('set-pickup_place_name')?.value || '';
  const address   = document.getElementById('set-pickup_address')?.value || '';
  const lat       = document.getElementById('set-pickup_lat')?.value || '';
  const lng       = document.getElementById('set-pickup_lng')?.value || '';

  // fix18-10-hotfix26-F7（需求文件十／十二）：前端先做一次 UX 提示（伺服器端
  // validatePickupLocationSave() 才是最終權威驗證，這裡只是提早給使用者友善訊息）。
  if (sameAsStoreChecked === '0') {
    const hasValidCoords = lat.trim() !== '' && lng.trim() !== '' && Number.isFinite(Number(lat)) && Number.isFinite(Number(lng));
    const hasNameOrAddress = !!(placeName.trim() || address.trim());
    if (!hasValidCoords || !hasNameOrAddress) {
      showToast('❌ 目前使用獨立取餐地點，請選擇商家地標或輸入取餐地址。', 'error');
      return;
    }
  }

  const body = {
    pickup_address_same_as_store: sameAsStoreChecked,
    pickup_place_name: placeName,
    pickup_place_id:   document.getElementById('set-pickup_place_id')?.value || '',
    pickup_address:    address,
    pickup_address_note: document.getElementById('set-pickup_address_note')?.value || '',
    pickup_lat: lat,
    pickup_lng: lng,
    pickup_coordinate_mode: _pickupCoordinateMode || 'auto',
    pickup_sync_delivery_origin: document.getElementById('set-pickup_sync_delivery_origin')?.checked ? '1' : '0',
  };
  try {
    const res  = await apiFetch('/api/settings/pickup-location', { method: 'PATCH', body: JSON.stringify(body) });
    const json = await res.json();
    if (json.success) {
      settings = { ...settings, ...json.data };
      _pickupCoordinateMode = (String(settings['pickup_coordinate_mode'] || 'auto') === 'manual') ? 'manual' : 'auto';
      renderPickupCoordinateModeLabel();
      showToast('✅ 取餐地點設定已儲存', 'success');
    } else {
      showToast('❌ 儲存失敗：' + (json.message || ''), 'error');
    }
  } catch (e) {
    showToast('❌ ' + e.message, 'error');
  }
}

// ═══════════════════════════════════════════════════════
// fix18-10-hotfix26-F5：取餐地點設定（取餐地址與店家不同時的手動校正）
// ═══════════════════════════════════════════════════════

// _pickupCoordinateMode：目前「已生效／已儲存」的定位模式（auto｜manual），供
// geocodePickupAddress() 判斷是否需要跳出「將取代手動座標」確認對話框。
// 每次儲存成功後，會用後端實際回傳值回寫（見 saveDeliveryFeeSettings()）。
let _pickupCoordinateMode = 'auto';
// fix18-10-hotfix26-F7：店家座標的「目前已生效／已儲存」定位模式，跟 _pickupCoordinateMode
// 完全獨立（Section A 店家座標 vs Section B 取餐地點是兩組互不污染的 state）。
let _storeCoordinateMode = 'auto';
// fix18-10-hotfix26-F7：Store／Pickup 共用同一個地圖 Modal 與同一個 Marker 實例，用
// mapEditorTarget 決定「這次操作的是哪一組」欄位/狀態（'pickup' | 'store'）。
let mapEditorTarget = 'pickup';
// fix18-10-hotfix26-F7（需求文件四）：Pickup/Store 的「暫存待確認座標」完全分離，
// 不因切換 modal target 而互相污染。搜尋/拖曳/GPS 都會同步更新對應那組 draft 值；
// 只有「使用此座標」才會把 draft 值真正寫進表單（見 confirmPickupMapPin()）。
let pickupMapDraftLat = null, pickupMapDraftLng = null;
let storeMapDraftLat = null, storeMapDraftLng = null;
// fix18-10-hotfix26-F7：店家版的搜尋暫存狀態，跟 pickupMapSearchState（F6，定義於下方）
// 結構完全相同，但彼此獨立，避免切換 target 時互相污染。
let storeMapSearchState = { source: null, placeId: null, name: '', formattedAddress: '', lat: null, lng: null };

// fix18-10-hotfix26-F7：target-aware state accessor helpers。所有地圖/搜尋函式都應
// 透過這幾個 helper 讀寫「目前 mapEditorTarget 對應的那組」state，避免散落各處的
// if(mapEditorTarget==='store') 判斷、也避免不小心操作到另一個 target 的欄位。
function getActiveMapSearchState() {
  return mapEditorTarget === 'store' ? storeMapSearchState : pickupMapSearchState;
}
function setActiveMapSearchState(newState) {
  if (mapEditorTarget === 'store') storeMapSearchState = newState;
  else pickupMapSearchState = newState;
}
function getActiveDraftCoords() {
  return mapEditorTarget === 'store'
    ? { lat: storeMapDraftLat, lng: storeMapDraftLng }
    : { lat: pickupMapDraftLat, lng: pickupMapDraftLng };
}
function setActiveDraftCoords(lat, lng) {
  if (mapEditorTarget === 'store') { storeMapDraftLat = lat; storeMapDraftLng = lng; }
  else { pickupMapDraftLat = lat; pickupMapDraftLng = lng; }
}
// getActiveLocationFields()：目前 target 對應的表單 input id／狀態變數／DOM 元素，
// 集中在這裡定義一次，其他函式都從這裡取用，不再各自硬寫 id 字串。
function getActiveLocationFields() {
  const isStore = mapEditorTarget === 'store';
  return {
    isStore,
    latInputId: isStore ? 'set-store_lat' : 'set-pickup_lat',
    lngInputId: isStore ? 'set-store_lng' : 'set-pickup_lng',
    nameInputId: isStore ? 'set-store_place_name' : 'set-pickup_place_name',
    placeIdInputId: isStore ? 'set-store_place_id' : 'set-pickup_place_id',
    addressInputId: isStore ? 'set-store_address' : 'set-pickup_address',
    statusElId: isStore ? 'geocode-status' : 'pickup-geocode-status',
    saveButtonLabel: isStore ? '儲存店家座標設定' : '儲存取餐地點設定',
    get modalMode() { return isStore ? _storeModalMode : _pickupModalMode; },
    set modalMode(v) { if (isStore) _storeModalMode = v; else _pickupModalMode = v; },
    get coordinateMode() { return isStore ? _storeCoordinateMode : _pickupCoordinateMode; },
    set coordinateMode(v) {
      if (isStore) { _storeCoordinateMode = v; renderStoreCoordinateModeLabel(); }
      else { _pickupCoordinateMode = v; renderPickupCoordinateModeLabel(); }
    },
  };
}
// 地圖 Modal 內部狀態（google.maps 相關物件與「這次開啟 modal 期間」的暫定模式）。
let _pickupMap = null, _pickupMarker = null, _pickupMapsReady = false;
let _pickupModalMode = 'auto'; // 這次 modal 開啟期間，若使用者拖曳 marker 或使用目前位置，會被設為 manual
let _storeModalMode = 'auto';  // 同上，但給 store target 用（與 _pickupModalMode 分開）

function togglePickupSameAsStore() {
  const checked = document.getElementById('set-pickup_address_same_as_store')?.checked;
  const summary = document.getElementById('pickup-same-as-store-summary');
  const fields  = document.getElementById('pickup-independent-fields');
  if (checked) {
    if (summary) {
      summary.style.display = '';
      const addrEl = document.getElementById('pickup-same-as-store-summary-addr');
      const storeAddr = document.getElementById('set-store_address')?.value || '（尚未設定店家地址）';
      if (addrEl) addrEl.textContent = `店家地址：${storeAddr}`;
    }
    if (fields) fields.style.display = 'none';
  } else {
    if (summary) summary.style.display = 'none';
    if (fields) fields.style.display = '';
  }
}

function renderPickupCoordinateModeLabel() {
  const el = document.getElementById('pickup-coordinate-mode-label');
  if (!el) return;
  el.textContent = _pickupCoordinateMode === 'manual' ? '● 已手動校正' : '○ 地址自動定位';
}

// fix18-10-hotfix26-F7：店家座標版的定位模式標籤（跟 renderPickupCoordinateModeLabel 對應，
// 各自獨立、互不污染）。
function renderStoreCoordinateModeLabel() {
  const el = document.getElementById('store-coordinate-mode-label');
  if (!el) return;
  el.textContent = _storeCoordinateMode === 'manual' ? '● 已手動校正' : '○ 地址自動定位';
}

// fix18-10-hotfix26-F7：📡 使用目前位置（Section A 主頁面按鈕：直接更新 store 表單欄位，
// 不開地圖 modal，跟既有 usePickupCurrentLocation() 對應但寫 store_* 欄位）。
function useStoreCurrentLocation() {
  const statusEl = document.getElementById('geocode-status');
  _geolocateFriendly(
    (lat, lng) => {
      const latEl = document.getElementById('set-store_lat');
      const lngEl = document.getElementById('set-store_lng');
      if (latEl) latEl.value = lat;
      if (lngEl) lngEl.value = lng;
      _storeCoordinateMode = 'manual'; // 尚未寫入 DB，等按「儲存店家座標設定」才真正保存
      renderStoreCoordinateModeLabel();
      if (statusEl) { statusEl.textContent = `✅ 已取得目前位置（${lat}, ${lng}）`; statusEl.style.color = '#2e7d32'; }
      if (_pickupMap && _pickupMarker && mapEditorTarget === 'store') _setPickupMarkerPosition(lat, lng);
    },
    (msg) => { if (statusEl) { statusEl.textContent = '❌ ' + msg; statusEl.style.color = '#e53935'; } }
  );
}

// 📍 從取餐地址取得座標（主頁面按鈕）。若目前是 manual 模式，先確認是否要取代。
async function geocodePickupAddress() {
  const addr = (document.getElementById('set-pickup_address')?.value || '').trim();
  const statusEl = document.getElementById('pickup-geocode-status');
  if (!addr) { if (statusEl) statusEl.textContent = '請先填寫取餐地址'; return; }

  if (_pickupCoordinateMode === 'manual') {
    const proceed = confirm('目前已使用手動校正座標。\n\n重新依地址定位後，原本手動座標將被取代。');
    if (!proceed) return; // 取消：不得背景自動覆蓋 manual 座標
  }

  if (statusEl) statusEl.textContent = '座標取得中…';
  try {
    const res  = await apiFetch('/api/maps/geocode', { method: 'POST', body: JSON.stringify({ address: addr }) });
    const json = await res.json();
    if (json.success) {
      // 重新定位後 mode 改為 auto（尚未寫入 DB，等按「儲存外送費設定」才真正保存）
      _pickupCoordinateMode = 'auto';
      renderPickupCoordinateModeLabel();
      const latEl = document.getElementById('set-pickup_lat');
      const lngEl = document.getElementById('set-pickup_lng');
      if (latEl) latEl.value = json.lat;
      if (lngEl) lngEl.value = json.lng;
      if (statusEl) {
        statusEl.textContent = `✅ ${json.formatted_address}（${json.lat}, ${json.lng}）`;
        statusEl.style.color = '#2e7d32';
      }
      // 同步更新地圖 modal（若目前開著）方便使用者視覺確認後再按「使用此座標」
      if (_pickupMap && _pickupMarker) {
        _setPickupMarkerPosition(json.lat, json.lng);
        _pickupModalMode = 'auto';
      }
    } else {
      if (statusEl) { statusEl.textContent = '❌ ' + (json.message || '無法取得座標'); statusEl.style.color = '#e53935'; }
    }
  } catch (e) {
    if (statusEl) { statusEl.textContent = '❌ ' + e.message; statusEl.style.color = '#e53935'; }
  }
}

// ── 📡 使用目前位置（主頁面按鈕：直接更新表單欄位，不開地圖 modal）─────────
function usePickupCurrentLocation() {
  const statusEl = document.getElementById('pickup-geocode-status');
  _geolocateFriendly(
    (lat, lng) => {
      const latEl = document.getElementById('set-pickup_lat');
      const lngEl = document.getElementById('set-pickup_lng');
      if (latEl) latEl.value = lat;
      if (lngEl) lngEl.value = lng;
      _pickupCoordinateMode = 'manual'; // 尚未寫入 DB，等按「儲存外送費設定」才真正保存
      renderPickupCoordinateModeLabel();
      if (statusEl) { statusEl.textContent = `✅ 已取得目前位置（${lat}, ${lng}）`; statusEl.style.color = '#2e7d32'; }
      if (_pickupMap && _pickupMarker) _setPickupMarkerPosition(lat, lng);
    },
    (msg) => { if (statusEl) { statusEl.textContent = '❌ ' + msg; statusEl.style.color = '#e53935'; } }
  );
}

// 共用 geolocation wrapper：處理 success / permission denied / unavailable / timeout /
// unsupported 五種情況，一律走 callback，絕不 throw、絕不讓頁面報錯。
function _geolocateFriendly(onSuccess, onError) {
  if (!navigator.geolocation) { onError('您的瀏覽器不支援定位功能'); return; }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      try { onSuccess(pos.coords.latitude, pos.coords.longitude); }
      catch (e) { onError('定位資料處理失敗：' + e.message); }
    },
    (err) => {
      let msg = '定位失敗，請手動輸入座標';
      if (err && err.code === 1) msg = '您拒絕了定位權限，請手動輸入座標或至瀏覽器設定開啟定位權限';
      else if (err && err.code === 2) msg = '目前裝置無法取得定位（訊號不佳或裝置不支援）';
      else if (err && err.code === 3) msg = '定位逾時，請重試或手動輸入座標';
      onError(msg);
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
  );
}

// ── 🗺 在地圖上手動校正（Modal）────────────────────────────────────────
// fix18-10-hotfix26-F7：Pickup／Store 共用同一個地圖 Modal。target='pickup'（預設，
// 既有呼叫點 openPickupMapModal() 不用改）或 'store'（新的 openStoreMapModal()）。
// 開啟時依 target 切換標題／說明／初始座標／搜尋框 quick-fill 按鈕文字／footer 按鈕文字，
// 並且只清空「這次 target」自己的搜尋狀態，不會污染另一組（clearPickupSearchState()
// 兩組都清，因為兩組本來就是 modal 關閉時的暫存狀態，重新打開哪一個都該從乾淨狀態開始）。
async function openPickupMapModal(target) {
  mapEditorTarget = (target === 'store') ? 'store' : 'pickup';
  const modal = document.getElementById('pickupMapModal');
  if (!modal) return;
  modal.style.display = 'flex';
  const statusEl = document.getElementById('pickup-map-status');
  if (statusEl) statusEl.textContent = '';
  // fix18-10-hotfix26-F6/F7：每次開啟都先清空上一次殘留的搜尋字串/結果/摘要（不影響表單）。
  clearPickupSearchState();

  const titleEl = document.getElementById('pickupMapModalTitle');
  const descEl = document.getElementById('pickupMapModalDesc');
  const relocateBtn = document.getElementById('pickupMapRelocateBtn');
  const useAddrBtn = document.getElementById('pickupSearchUseAddrBtn');
  const useNameBtn = document.getElementById('pickupSearchUseNameBtn');

  let startLat, startLng;
  if (mapEditorTarget === 'store') {
    if (titleEl) titleEl.textContent = '📍 校正店家／外送起點';
    if (descEl) descEl.textContent = '請先搜尋店家、地址或地標，再拖曳定位點微調店家實際位置。';
    if (relocateBtn) relocateBtn.textContent = '重新定位店家地址';
    if (useAddrBtn) useAddrBtn.textContent = '帶入目前店家地址';
    if (useNameBtn) useNameBtn.textContent = '帶入店家名稱';
    const curLat = parseFloat(document.getElementById('set-store_lat')?.value);
    const curLng = parseFloat(document.getElementById('set-store_lng')?.value);
    startLat = Number.isFinite(curLat) ? curLat : 24.9639;
    startLng = Number.isFinite(curLng) ? curLng : 121.2248;
    // 這次 modal 開啟時，本來就是「手動校正」入口，暫定模式先設為 manual；
    // 若接下來使用者按「重新定位店家地址」改用地址 Geocode，會再改回 auto。
    _storeModalMode = 'manual';
    storeMapDraftLat = startLat; storeMapDraftLng = startLng;
  } else {
    if (titleEl) titleEl.textContent = '🗺 校正實際取餐位置';
    if (descEl) descEl.textContent = '請先搜尋店家、地址或地標，再拖曳定位點微調實際取餐入口。';
    if (relocateBtn) relocateBtn.textContent = '重新定位取餐地址';
    if (useAddrBtn) useAddrBtn.textContent = '帶入目前取餐地址';
    if (useNameBtn) useNameBtn.textContent = '帶入店家名稱';
    // 起始座標：目前表單的 pickup_lat/lng → fallback 店家 store_lat/lng → 桃園市中心
    const curLat = parseFloat(document.getElementById('set-pickup_lat')?.value);
    const curLng = parseFloat(document.getElementById('set-pickup_lng')?.value);
    const storeLat = parseFloat(document.getElementById('set-store_lat')?.value);
    const storeLng = parseFloat(document.getElementById('set-store_lng')?.value);
    startLat = Number.isFinite(curLat) ? curLat : (Number.isFinite(storeLat) ? storeLat : 24.9639);
    startLng = Number.isFinite(curLng) ? curLng : (Number.isFinite(storeLng) ? storeLng : 121.2248);
    _pickupModalMode = 'manual';
    pickupMapDraftLat = startLat; pickupMapDraftLng = startLng;
  }

  // fix18-10-hotfix26-F6：改用共用 ensureGoogleMapsSdk()（含 places library），
  // 取代 F5 的 _ensurePickupMapsLoaded()（仍保留該函式作為向下相容別名，見下方）。
  const sdkOk = await ensureGoogleMapsSdk();
  _pickupMapsReady = sdkOk;
  if (!sdkOk) {
    if (statusEl) statusEl.textContent = '❌ Google 地圖載入失敗，請確認網路連線或稍後再試';
    return;
  }
  _initPickupMap(startLat, startLng);
  initPickupPlaceAutocomplete();
}

// fix18-10-hotfix26-F7：開啟「校正店家／外送起點」Modal（Section A 用）。
function openStoreMapModal() {
  return openPickupMapModal('store');
}

function closePickupMapModal() {
  const modal = document.getElementById('pickupMapModal');
  if (modal) modal.style.display = 'none';
  clearPickupSearchState();
  // 關閉／取消不得修改原設定：不動 set-pickup_lat/lng／set-store_lat/lng，
  // 不動 _pickupCoordinateMode／_storeCoordinateMode。
}

async function _ensurePickupMapsLoaded() {
  if (window.google && window.google.maps) { _pickupMapsReady = true; return; }
  try {
    const res  = await apiFetch('/api/config/maps-browser-key');
    const json = await res.json();
    if (!json.success || !json.key) { _pickupMapsReady = false; return; }
    await new Promise((resolve) => {
      if (window.google && window.google.maps) { resolve(); return; }
      window._initPickupMapsCallback = resolve;
      const s = document.createElement('script');
      s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(json.key)}&language=zh-TW&callback=_initPickupMapsCallback`;
      s.async = true; s.defer = true;
      s.onerror = () => resolve();
      document.head.appendChild(s);
    });
    _pickupMapsReady = !!(window.google && window.google.maps);
  } catch (e) {
    console.warn('[pickup-map] Google Maps 載入失敗:', e.message);
    _pickupMapsReady = false;
  }
}

function _initPickupMap(lat, lng) {
  const canvas = document.getElementById('pickupMapCanvas');
  if (!canvas || !window.google || !window.google.maps) return;
  _pickupMap = new google.maps.Map(canvas, {
    center: { lat, lng }, zoom: 18, mapTypeId: 'roadmap',
  });
  _pickupMarker = new google.maps.Marker({
    position: { lat, lng }, map: _pickupMap, draggable: true,
  });
  _pickupMarker.addListener('dragend', () => {
    const pos = _pickupMarker.getPosition();
    _updatePickupMapLatLngDisplay(pos.lat(), pos.lng());
    // fix18-10-hotfix26-F7（需求文件十／七）：Marker 已離開原商家位置，不能繼續保留
    // 舊 Place ID——用 getActiveMapSearchState() 清除「目前 target」對應那組 search
    // state 的 placeId/name/formattedAddress，source 改成 marker_drag。只影響 modal
    // 暫存狀態，不動表單、不寫 DB。
    const state = getActiveMapSearchState();
    state.placeId = ''; state.name = ''; state.formattedAddress = '';
    state.source = 'marker_drag';
    state.lat = pos.lat(); state.lng = pos.lng();
    setActiveDraftCoords(pos.lat(), pos.lng());
    getActiveLocationFields().modalMode = 'manual'; // 使用者主動拖曳過，確定是手動校正
  });
  _updatePickupMapLatLngDisplay(lat, lng);
}

// 共用：移動 Marker + 地圖中心，並同步「目前 target」的 draft lat/lng（不論是拖曳、
// 搜尋結果套用、重新定位、GPS，最終都走這裡更新畫面與 draft 狀態）。
function _setPickupMarkerPosition(lat, lng) {
  if (!_pickupMap || !_pickupMarker) return;
  const pos = new google.maps.LatLng(Number(lat), Number(lng));
  _pickupMarker.setPosition(pos);
  _pickupMap.panTo(pos);
  _updatePickupMapLatLngDisplay(Number(lat), Number(lng));
  setActiveDraftCoords(Number(lat), Number(lng));
}

function _updatePickupMapLatLngDisplay(lat, lng) {
  const latEl = document.getElementById('pickupMapLatDisplay');
  const lngEl = document.getElementById('pickupMapLngDisplay');
  if (latEl) latEl.textContent = Number(lat).toFixed(6);
  if (lngEl) lngEl.textContent = Number(lng).toFixed(6);
}

function setPickupMapType(type) {
  if (!_pickupMap) return;
  _pickupMap.setMapTypeId(type === 'satellite' ? 'satellite' : 'roadmap');
}

// Modal 內「重新定位取餐地址／重新定位店家地址」：跟主頁面按鈕邏輯相同（manual 時
// 先確認），依 mapEditorTarget 讀取正確的地址欄位，只更新 modal 內的 marker 與該
// target 的 search state，不影響表單欄位（表單欄位要等「使用此座標」才更新）。
// 這是「地址 Geocode」來源，不是明確 Places 選點，所以清空 placeId/name。
async function pickupMapRelocateFromAddress() {
  const fields = getActiveLocationFields();
  const addr = (document.getElementById(fields.addressInputId)?.value || '').trim();
  const statusEl = document.getElementById('pickup-map-status');
  if (!addr) { if (statusEl) statusEl.textContent = `請先在上方填寫${fields.isStore ? '店家' : '取餐'}地址`; return; }

  if (fields.modalMode === 'manual') {
    const proceed = confirm('目前已使用手動校正座標。\n\n重新依地址定位後，原本手動座標將被取代。');
    if (!proceed) return;
  }
  if (statusEl) statusEl.textContent = '座標取得中…';
  try {
    const res  = await apiFetch('/api/maps/geocode', { method: 'POST', body: JSON.stringify({ address: addr }) });
    const json = await res.json();
    if (json.success) {
      const state = getActiveMapSearchState();
      state.source = 'geocode'; state.placeId = ''; state.name = '';
      state.formattedAddress = json.formatted_address || '';
      state.lat = json.lat; state.lng = json.lng;
      getActiveLocationFields().modalMode = 'auto';
      _setPickupMarkerPosition(json.lat, json.lng);
      if (statusEl) { statusEl.textContent = `✅ ${json.formatted_address}`; statusEl.style.color = '#2e7d32'; }
    } else {
      if (statusEl) { statusEl.textContent = '❌ ' + (json.message || '無法取得座標'); statusEl.style.color = '#e53935'; }
    }
  } catch (e) {
    if (statusEl) { statusEl.textContent = '❌ ' + e.message; statusEl.style.color = '#e53935'; }
  }
}

// Modal 內「使用目前位置」：更新 marker，mode 改 manual；GPS 座標不代表任何特定
// 商家，所以清空 placeId/name（需求文件八/十一：不得自動綁定附近商家）。
function pickupMapUseCurrentLocation() {
  const statusEl = document.getElementById('pickup-map-status');
  _geolocateFriendly(
    (lat, lng) => {
      const state = getActiveMapSearchState();
      state.source = 'current_location'; state.placeId = ''; state.name = ''; state.formattedAddress = '';
      state.lat = lat; state.lng = lng;
      getActiveLocationFields().modalMode = 'manual';
      _setPickupMarkerPosition(lat, lng);
      if (statusEl) { statusEl.textContent = `✅ 已取得目前位置（${lat.toFixed(6)}, ${lng.toFixed(6)}）`; statusEl.style.color = '#2e7d32'; }
    },
    (msg) => { if (statusEl) { statusEl.textContent = '❌ ' + msg; statusEl.style.color = '#e53935'; } }
  );
}

// 「使用此座標」：唯一會把 modal 內 marker 座標寫回表單欄位的地方（未按這顆按鈕，
// 拖曳／重新定位／目前位置／搜尋 都只影響 modal 內部狀態，不動表單、不寫 DB）。
// fix18-10-hotfix26-F6（需求文件十）：只要是「店家在 Modal 內主動確認」的座標——
// 不論來自拖曳、GPS、地址重新定位、Autocomplete、Text Search 或 Geocoder 搜尋——
// 一律保存為 manual（人工確認過的座標不可再被背景自動 Geocode 覆蓋）。唯一維持
// auto 的情境是「後台自動背景 Geocode」，也就是主頁面（非 Modal）的
// geocodePickupAddress()/geocodeStoreAddress() 按鈕，那個流程完全不經過這裡。
//
// fix18-10-hotfix26-F7（需求文件八／九）：最終座標一律優先取 marker.getPosition()
// （唯一準則，不使用可能過期的 search state 座標）；若目前 target 的 search state
// 帶有明確 placeId + formattedAddress（代表這是 Places 選點，不是純拖曳/GPS/地址
// Geocode），才自動帶入商家名稱／Place ID／地址，店家不用再手動輸入一次。
function confirmPickupMapPin() {
  if (!_pickupMarker) { closePickupMapModal(); return; }
  const pos = _pickupMarker.getPosition();
  const lat = pos.lat(), lng = pos.lng();
  const fields = getActiveLocationFields();
  const state = getActiveMapSearchState();
  // Marker 最終座標為唯一準則：同步回 draft 狀態與 search state，確保四者一致
  // （Marker／draft／search state／表單）。
  setActiveDraftCoords(lat, lng);
  state.lat = lat; state.lng = lng;

  const latEl = document.getElementById(fields.latInputId);
  const lngEl = document.getElementById(fields.lngInputId);
  if (latEl) latEl.value = lat;
  if (lngEl) lngEl.value = lng;

  // 有明確 Places 結果（placeId + formattedAddress）才自動填入商家名稱/地址；
  // 純拖曳／GPS／Geocoder-only（無 placeId）不覆蓋店家已輸入的名稱/地址，
  // 避免用空字串洗掉使用者原本手動打的內容。
  const hasExplicitPlace = !!(state.placeId && state.formattedAddress);
  if (hasExplicitPlace) {
    const nameEl = document.getElementById(fields.nameInputId);
    const placeIdEl = document.getElementById(fields.placeIdInputId);
    const addrEl = document.getElementById(fields.addressInputId);
    if (nameEl) nameEl.value = state.name || '';
    if (placeIdEl) placeIdEl.value = state.placeId || '';
    if (addrEl) addrEl.value = state.formattedAddress || '';
  } else {
    // 純拖曳／GPS／地址 Geocode：清空 place_id（不得誤綁附近商家），name/address 保留原值。
    const placeIdEl = document.getElementById(fields.placeIdInputId);
    if (placeIdEl) placeIdEl.value = '';
  }

  fields.coordinateMode = 'manual';

  const statusEl = document.getElementById(fields.statusElId);
  if (statusEl) {
    statusEl.textContent = hasExplicitPlace
      ? `✅ 已帶入「${state.name || state.formattedAddress}」座標（${lat.toFixed(6)}, ${lng.toFixed(6)}），請記得按下方「${fields.saveButtonLabel}」`
      : `✅ 已套用地圖校正座標（${lat.toFixed(6)}, ${lng.toFixed(6)}），請記得按下方「${fields.saveButtonLabel}」`;
    statusEl.style.color = '#2e7d32';
  }
  closePickupMapModal();
}


// ═══════════════════════════════════════════════════════
// fix18-10-hotfix26-F6：取餐地點搜尋（Google Places Autocomplete × Text Search × Geocoder）
// ═══════════════════════════════════════════════════════
//
// pickupMapSearchState：本次 modal 開啟期間「候選搜尋結果」的暫存狀態，只存在前端，
// 不新增資料庫欄位。source 可為 autocomplete｜text_search｜geocode｜current_location｜
// marker_drag｜pickup_address。搜尋只負責讓 Marker 跳到候選位置，真正寫回表單要等
// 使用者按「使用此座標」（confirmPickupMapPin()，F5 既有函式，本版未重寫其寫入邏輯，
// 只調整了它「保存為 auto 還是 manual」的判斷——見上方 confirmPickupMapPin() 註解）。
let pickupMapSearchState = { source: null, placeId: null, name: '', formattedAddress: '', lat: null, lng: null };
let _pickupAutocomplete = null;
let _pickupPlacesService = null;
let _pickupSearchResults = [];
let _pickupMapsSdkPromise = null;

// ensureGoogleMapsSdk()：共用 Google Maps JS SDK loader（含 places library）。
// 用單一 Promise 記憶體快取，避免重複插入多個 <script>；一律透過既有
// /api/config/maps-browser-key 取得 Key，不在前端硬編碼。F5 的 _ensurePickupMapsLoaded()
// 保留作為向下相容別名（見下方），但實際載入邏輯統一走這裡。
async function ensureGoogleMapsSdk() {
  if (window.google && window.google.maps && window.google.maps.places) return true;
  if (_pickupMapsSdkPromise) return _pickupMapsSdkPromise;
  _pickupMapsSdkPromise = (async () => {
    try {
      const res = await apiFetch('/api/config/maps-browser-key');
      const json = await res.json();
      if (!json.success || !json.key) return false;
      if (window._pickupMapsScriptInjected) {
        // 已經有其他呼叫插入過 <script>（理論上不會發生，因為本函式是唯一入口，
        // 但仍防禦性處理），等待 SDK 就緒即可，不再重複插入。
        await new Promise((resolve) => {
          const check = () => (window.google && window.google.maps && window.google.maps.places) ? resolve() : setTimeout(check, 100);
          check();
        });
        return !!(window.google && window.google.maps && window.google.maps.places);
      }
      window._pickupMapsScriptInjected = true;
      await new Promise((resolve) => {
        window._initPickupMapsCallback = resolve;
        const s = document.createElement('script');
        s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(json.key)}&libraries=places&language=zh-TW&callback=_initPickupMapsCallback`;
        s.async = true; s.defer = true;
        s.onerror = () => resolve();
        document.head.appendChild(s);
      });
      return !!(window.google && window.google.maps && window.google.maps.places);
    } catch (e) {
      console.warn('[pickup-search] Google Maps SDK 載入失敗:', e.message);
      return false;
    }
  })();
  return _pickupMapsSdkPromise;
}

// initPickupPlaceAutocomplete()：綁定 google.maps.places.Autocomplete 到搜尋輸入框。
// 只綁定一次（modal 重複開啟不會 new 出第二個 Autocomplete 實例）。限制台灣地區，
// 且刻意不限制 types，讓 establishment/point_of_interest/restaurant/store/
// street_address/premise/route 都能被建議（文件四）。
function initPickupPlaceAutocomplete() {
  const input = document.getElementById('pickupSearchInput');
  if (!input || !window.google || !window.google.maps || !window.google.maps.places) return;
  if (_pickupAutocomplete) return;
  _pickupAutocomplete = new google.maps.places.Autocomplete(input, {
    fields: ['place_id', 'name', 'formatted_address', 'geometry', 'types'],
    componentRestrictions: { country: 'tw' },
  });
  _pickupAutocomplete.addListener('place_changed', () => {
    const place = _pickupAutocomplete.getPlace();
    if (!place || !place.geometry || !place.geometry.location) {
      _setPickupSearchStatus('找不到符合的地點，請改用完整地址或附近地標搜尋。', true);
      return;
    }
    applyPickupSearchResult({
      source: 'autocomplete',
      placeId: place.place_id || null,
      name: place.name || '',
      formattedAddress: place.formatted_address || '',
      lat: place.geometry.location.lat(),
      lng: place.geometry.location.lng(),
      types: place.types || [],
    });
  });
}

function _setPickupSearchStatus(text, isError) {
  const el = document.getElementById('pickup-search-status');
  if (!el) return;
  el.textContent = text || '';
  el.style.color = isError ? '#e53935' : '#888';
}

function _setPickupSearchLoading(loading) {
  const btn = document.getElementById('pickupSearchBtn');
  if (btn) btn.disabled = !!loading;
  if (loading) _setPickupSearchStatus('正在搜尋地點…', false);
}

// searchPickupPlace()：搜尋按鈕／Enter 的統一入口。Places Text Search → Geocoder fallback。
// 任何一層失敗（API 未啟用／OVER_QUERY_LIMIT／REQUEST_DENIED／INVALID_REQUEST／
// 網路錯誤等）都轉成友善訊息，不 throw、不讓整個 Modal 失效——拖曳/GPS/地圖切換
// 仍然可用。
async function searchPickupPlace() {
  const input = document.getElementById('pickupSearchInput');
  const query = (input?.value || '').trim();
  if (!query) { _setPickupSearchStatus('請先輸入店名、地址或地標', true); return; }

  const sdkOk = await ensureGoogleMapsSdk();
  if (!sdkOk) {
    _setPickupSearchStatus('Google 地點搜尋目前無法使用，仍可手動拖曳地圖定位。', true);
    return;
  }
  initPickupPlaceAutocomplete();

  _setPickupSearchLoading(true);
  renderPickupSearchResults([]);
  try {
    const results = await searchPickupPlaceByText(query);
    if (results && results.length) {
      _handlePickupPlacesResults(results);
      return;
    }
    const geo = await geocodePickupSearchText(query);
    if (geo) {
      applyPickupSearchResult(geo);
    } else {
      _setPickupSearchStatus('找不到符合的地點，請改用完整地址或附近地標搜尋。', true);
    }
  } catch (e) {
    _setPickupSearchStatus('搜尋發生錯誤：' + e.message, true);
  } finally {
    _setPickupSearchLoading(false);
  }
}

// searchPickupPlaceByText()：第一層，Places Text Search。可用目前地圖中心當 location
// bias，但不限制在附近幾百公尺內（不設 radius/bounds 強制裁切，讓 Places 自行判斷）。
function searchPickupPlaceByText(query) {
  return new Promise((resolve) => {
    if (!window.google || !window.google.maps || !window.google.maps.places) { resolve([]); return; }
    if (!_pickupPlacesService) {
      _pickupPlacesService = new google.maps.places.PlacesService(_pickupMap || document.createElement('div'));
    }
    const request = { query };
    if (_pickupMap) request.location = _pickupMap.getCenter();
    _pickupPlacesService.textSearch(request, (results, status) => {
      if (status === google.maps.places.PlacesServiceStatus.OK && results && results.length) {
        resolve(results.slice(0, 5));
      } else {
        // ZERO_RESULTS／OVER_QUERY_LIMIT／REQUEST_DENIED／INVALID_REQUEST 等一律視為
        // 「這層沒有結果」，交給呼叫端 fallback 到 Geocoder，不在這裡顯示錯誤。
        if (status !== google.maps.places.PlacesServiceStatus.ZERO_RESULTS) {
          console.warn('[pickup-search] Places textSearch status:', status);
        }
        resolve([]);
      }
    });
  });
}

// geocodePickupSearchText()：第二層 fallback，google.maps.Geocoder（client-side JS SDK，
// 與 F5 既有的伺服器端 /api/maps/geocode 是不同的兩條路徑——這裡是給互動式搜尋用，
// F5 的「重新定位取餐地址」按鈕維持呼叫伺服器端端點，不受影響）。
function geocodePickupSearchText(query) {
  return new Promise((resolve) => {
    if (!window.google || !window.google.maps) { resolve(null); return; }
    const geocoder = new google.maps.Geocoder();
    geocoder.geocode({ address: query, region: 'TW' }, (results, status) => {
      if (status === 'OK' && results && results.length) {
        const r = results[0];
        resolve({
          source: 'geocode',
          placeId: r.place_id || null,
          name: '',
          formattedAddress: r.formatted_address || '',
          lat: r.geometry.location.lat(),
          lng: r.geometry.location.lng(),
          types: r.types || [],
        });
      } else {
        resolve(null);
      }
    });
  });
}

function _placeResultToState(source, r) {
  const loc = r.geometry && r.geometry.location;
  return {
    source,
    placeId: r.place_id || null,
    name: r.name || '',
    formattedAddress: r.formatted_address || r.vicinity || '',
    lat: loc ? (typeof loc.lat === 'function' ? loc.lat() : loc.lat) : null,
    lng: loc ? (typeof loc.lng === 'function' ? loc.lng() : loc.lng) : null,
    types: r.types || [],
  };
}

// Text Search 只有 1 筆 → 直接套用；多筆（最多 5 筆）→ 顯示清單讓店家選，不預設選第一筆。
function _handlePickupPlacesResults(results) {
  if (results.length === 1) {
    applyPickupSearchResult(_placeResultToState('text_search', results[0]));
    return;
  }
  _pickupSearchResults = results;
  renderPickupSearchResults(results);
  _setPickupSearchStatus(`搜尋到 ${results.length} 個結果，請選擇：`, false);
}

// renderPickupSearchResults()：安全渲染最多 5 筆搜尋結果。用 DOM API／textContent
// 組裝，不把 Google 回傳的店名/地址未過濾拼進 inline HTML 或 onclick 字串，避免 XSS；
// 每筆結果用陣列 index 綁定 click 監聽器（不是把文字塞進 onclick="..."）。
function renderPickupSearchResults(results) {
  const wrap = document.getElementById('pickupSearchResultsList');
  if (!wrap) return;
  wrap.innerHTML = '';
  if (!results || !results.length) { wrap.style.display = 'none'; return; }
  results.slice(0, 5).forEach((r, idx) => {
    const item = document.createElement('div');
    item.style.padding = '8px 10px';
    item.style.borderBottom = idx < Math.min(results.length, 5) - 1 ? '1px solid #eee' : 'none';
    item.style.cursor = 'pointer';
    item.style.fontSize = '13px';

    const nameEl = document.createElement('div');
    nameEl.style.fontWeight = '600';
    nameEl.textContent = `${idx + 1}. ${r.name || '（無名稱）'}`;
    const addrEl = document.createElement('div');
    addrEl.style.color = '#888';
    addrEl.style.fontSize = '12px';
    addrEl.textContent = r.formatted_address || r.vicinity || '';

    item.appendChild(nameEl);
    item.appendChild(addrEl);
    item.addEventListener('click', () => {
      applyPickupSearchResult(_placeResultToState('text_search', r));
      wrap.style.display = 'none';
      wrap.innerHTML = '';
    });
    wrap.appendChild(item);
  });
  wrap.style.display = 'block';
}

// applyPickupSearchResult()：套用搜尋結果——地圖中心移動、Marker 跳轉、更新暫存
// lat/lng、調整 zoom（17～19）、顯示搜尋摘要。不立即寫入表單／DB，要等使用者按
// 「使用此座標」（confirmPickupMapPin()）才會真正更新表單。
// fix18-10-hotfix26-F7：套用搜尋結果時，依 mapEditorTarget 更新對應那組 search state
// 與 draft lat/lng（Marker／地圖中心／zoom 是共用的，因為 modal 共用同一顆 Marker）。
function applyPickupSearchResult(result) {
  if (!result || result.lat == null || result.lng == null) return;
  const newState = {
    source: result.source || null, placeId: result.placeId || null,
    name: result.name || '', formattedAddress: result.formattedAddress || '',
    lat: result.lat, lng: result.lng,
  };
  setActiveMapSearchState(newState);
  setActiveDraftCoords(result.lat, result.lng);

  if (_pickupMap && _pickupMarker) {
    _setPickupMarkerPosition(result.lat, result.lng);
    const targetZoom = Math.max(17, Math.min(19, _pickupMap.getZoom() || 18));
    _pickupMap.setZoom(targetZoom);
  }
  // fix18-10-hotfix26-F6（需求文件十）：搜尋確認過的候選座標一律視為 manual；
  // 這裡只更新 modal 暫存的 modalMode，實際寫入表單/DB仍要等「使用此座標」。
  getActiveLocationFields().modalMode = 'manual';

  const summaryEl = document.getElementById('pickupSearchSummary');
  if (summaryEl) {
    const lines = [];
    lines.push(result.name ? `搜尋結果：${result.name}` : '搜尋結果：');
    if (result.formattedAddress) lines.push(`地址：${result.formattedAddress}`);
    if (result.types && result.types.length) lines.push(`類型：${result.types.slice(0, 3).join('／')}`);
    summaryEl.textContent = lines.join('\n');
    summaryEl.style.whiteSpace = 'pre-line';
    summaryEl.style.display = 'block';
  }
  _setPickupSearchStatus('', false);
  renderPickupSearchResults([]); // 已選定一筆，收合清單
}

// usePickupAddressAsSearch()：「帶入目前取餐地址／帶入目前店家地址」（依 mapEditorTarget
// 切換）。pickup target 時 same_as_store=true 用 store_address，false 用 pickup_address；
// store target 時固定用 store_address。帶入後自動執行搜尋。
function usePickupAddressAsSearch() {
  const fields = getActiveLocationFields();
  let addr;
  if (fields.isStore) {
    addr = (document.getElementById('set-store_address')?.value || '').trim();
  } else {
    const sameAsStore = document.getElementById('set-pickup_address_same_as_store')?.checked;
    addr = sameAsStore
      ? (document.getElementById('set-store_address')?.value || '').trim()
      : (document.getElementById(fields.addressInputId)?.value || '').trim();
  }
  if (!addr) { _setPickupSearchStatus(`目前沒有可帶入的地址，請先輸入${fields.isStore ? '店家' : '取餐'}地址。`, true); return; }
  const input = document.getElementById('pickupSearchInput');
  if (input) input.value = addr;
  getActiveMapSearchState().source = 'pickup_address';
  searchPickupPlace();
}

// useStoreNameAsSearch()：「帶入店家名稱」。store target 時直接用店名；pickup target
// 時優先序：店名+取餐地址 → 店名+店家地址 → 只有店名。
function useStoreNameAsSearch() {
  const fields = getActiveLocationFields();
  const storeName = (settings && settings.shop_name) ? String(settings.shop_name).trim() : '';
  if (!storeName) { _setPickupSearchStatus('目前沒有可帶入的店家名稱，請先在基本設定填寫店名。', true); return; }
  let query = storeName;
  if (!fields.isStore) {
    const sameAsStore = document.getElementById('set-pickup_address_same_as_store')?.checked;
    const pickupAddr = (document.getElementById('set-pickup_address')?.value || '').trim();
    const storeAddr  = (document.getElementById('set-store_address')?.value || '').trim();
    if (!sameAsStore && pickupAddr) query = `${storeName} ${pickupAddr}`;
    else if (storeAddr) query = `${storeName} ${storeAddr}`;
  } else {
    const storeAddr = (document.getElementById('set-store_address')?.value || '').trim();
    if (storeAddr) query = `${storeName} ${storeAddr}`;
  }
  const input = document.getElementById('pickupSearchInput');
  if (input) input.value = query;
  getActiveMapSearchState().source = 'pickup_address';
  searchPickupPlace();
}

// clearPickupSearchState()：Modal 關閉/開啟時清除搜尋字串／結果清單／摘要／loading／
// error／search state（pickup 與 store 兩組都清，因為兩組本來就是暫存狀態，不論
// 上次是哪個 target，重新開啟都該從乾淨狀態開始），但不清除原始表單設定
// （set-pickup_*／set-store_* 欄位完全不動）。
function clearPickupSearchState() {
  const input = document.getElementById('pickupSearchInput');
  if (input) input.value = '';
  _pickupSearchResults = [];
  pickupMapSearchState = { source: null, placeId: null, name: '', formattedAddress: '', lat: null, lng: null };
  storeMapSearchState = { source: null, placeId: null, name: '', formattedAddress: '', lat: null, lng: null };
  const wrap = document.getElementById('pickupSearchResultsList');
  if (wrap) { wrap.style.display = 'none'; wrap.innerHTML = ''; }
  const summaryEl = document.getElementById('pickupSearchSummary');
  if (summaryEl) { summaryEl.style.display = 'none'; summaryEl.textContent = ''; }
  _setPickupSearchStatus('', false);
  const btn = document.getElementById('pickupSearchBtn');
  if (btn) btn.disabled = false;
}

// fix18-10-hotfix26-F6：原本的 _ensurePickupMapsLoaded()（F5）留在上方原位置不變，
// 現在已不再被 openPickupMapModal() 呼叫（改呼叫 ensureGoogleMapsSdk()），純粹保留
// 作為向下相容函式，避免任何殘留呼叫點找不到函式而噴錯。

// ── fix18-05: window 全域函式匯出 ─────────────────────────────────────────
// 確保 onclick 屬性與外部 JS（coupons.js 等）可直接呼叫這些函式
// 不包在 DOMContentLoaded 內，讓函式在 HTML 解析到 onclick 時就已存在
(function exportGlobals() {
  window.showPage              = window.showPage              || showPage;
  window.escHtml               = window.escHtml               || escHtml;
  window.apiFetch              = window.apiFetch              || apiFetch;
  window.showToast             = window.showToast             || showToast;
  window.switchSettingsTab     = window.switchSettingsTab     || switchSettingsTab;
  window.hasFeature            = window.hasFeature            || hasFeature;
  window.cancelTodayCutoff     = window.cancelTodayCutoff     || cancelTodayCutoff;     // fix18-06
  // fix18-06: 外送費設定
  window.geocodeStoreAddress   = geocodeStoreAddress;
  window.addDeliveryRule       = addDeliveryRule;
  window.saveDeliveryFeeSettings = saveDeliveryFeeSettings;
  window.renderDeliveryRules   = renderDeliveryRules;
  // fix18-10-hotfix26-F5：取餐地點設定
  window.togglePickupSameAsStore     = togglePickupSameAsStore;
  window.geocodePickupAddress        = geocodePickupAddress;
  window.usePickupCurrentLocation    = usePickupCurrentLocation;
  window.openPickupMapModal          = openPickupMapModal;
  window.closePickupMapModal         = closePickupMapModal;
  window.setPickupMapType            = setPickupMapType;
  window.pickupMapRelocateFromAddress = pickupMapRelocateFromAddress;
  window.pickupMapUseCurrentLocation  = pickupMapUseCurrentLocation;
  window.confirmPickupMapPin          = confirmPickupMapPin;
  // fix18-10-hotfix26-F6：取餐地點搜尋
  window.searchPickupPlace            = searchPickupPlace;
  window.usePickupAddressAsSearch     = usePickupAddressAsSearch;
  window.useStoreNameAsSearch         = useStoreNameAsSearch;
  // fix18-10-hotfix26-F7：店家座標獨立設定／共用 Modal target 切換
  window.openStoreMapModal            = openStoreMapModal;
  window.useStoreCurrentLocation      = useStoreCurrentLocation;
  window.saveStoreLocationSettings    = saveStoreLocationSettings;
  window.savePickupLocationSettings   = savePickupLocationSettings;
})();

// ═══════════════════════════════════════════════════════════
// fix18-09F：商品分析群組
// ═══════════════════════════════════════════════════════════

// ── 載入群組資料 ────────────────────────────────────────────
async function loadProductAnalysisGroups() {
  try {
    const res  = await apiFetch('/api/product-analysis-groups');
    const json = await res.json();
    if (json.success) {
      allProductAnalysisGroups = json.data || [];
    }
  } catch(e) {
    console.warn('[fix18-09F] loadProductAnalysisGroups error:', e.message);
  }
}

// ── 核心：商品名稱 → 群組名稱 mapping ───────────────────────
// 若商品在某個啟用群組中，回傳群組名稱；否則回傳原始商品名稱
// fix18-09F-hotfix4：比對順序 product_name → alias_name
function getAnalysisGroupName(productName) {
  if (!allProductAnalysisGroups || !allProductAnalysisGroups.length) return null;
  for (const g of allProductAnalysisGroups) {
    if (!g.enabled) continue;
    // 1. 先比對現有商品名稱（items）
    if (g.items && g.items.some(item => item.product_name === productName)) {
      return g.group_name;
    }
    // 2. 再比對歷史品名別名（aliases）
    if (g.aliases && g.aliases.some(a => a.alias_name === productName)) {
      return g.group_name;
    }
  }
  return null;
}

// 根據統計模式回傳顯示名稱（'group'模式 or 'raw'模式）
function resolveProductDisplayName(productName, mode) {
  if (mode === 'raw') return productName;
  const groupName = getAnalysisGroupName(productName);
  return groupName || productName;
}

// ── 統計模式 localStorage key ────────────────────────────────
const PRODUCT_STAT_MODE_KEY = 'product_stat_mode_09f'; // 'group' | 'raw'
function getProductStatMode() {
  try { return localStorage.getItem(PRODUCT_STAT_MODE_KEY) || 'group'; } catch { return 'group'; }
}
function setProductStatMode(m) {
  try { localStorage.setItem(PRODUCT_STAT_MODE_KEY, m); } catch {}
}

// ── 訂單列表：商品分析群組標籤顯示控制 ──────────────────────
const GROUP_LABEL_DISPLAY_KEY = 'show_group_label_09f';
function isGroupLabelEnabled() {
  try {
    const v = localStorage.getItem(GROUP_LABEL_DISPLAY_KEY);
    return v === null ? true : v === '1'; // 預設開啟
  } catch { return true; }
}
function setGroupLabelEnabled(v) {
  try { localStorage.setItem(GROUP_LABEL_DISPLAY_KEY, v ? '1' : '0'); } catch {}
}

// ── 建立統計 Map（支援群組合併）─────────────────────────────
function buildProductStatMap(orders, mode) {
  const map = {};
  (orders || []).forEach(o => {
    if (o.status === 'void' || o.order_status === 'cancelled') return;
    if (o.order_mode === 'delivery' && o.delivery_status === 'cancelled') return;
    const items = typeof o.items === 'string' ? JSON.parse(o.items || '[]') : (o.items || []);
    items.forEach(item => {
      const displayName = resolveProductDisplayName(item.name, mode);
      if (!map[displayName]) map[displayName] = { name: displayName, qty: 0, revenue: 0 };
      map[displayName].qty     += Number(item.qty || 1);
      map[displayName].revenue += Number(item.subtotal || 0);
    });
  });
  return Object.values(map).sort((a, b) => b.qty - a.qty);
}

// ── 折扣商品排行：支援群組合併 ──────────────────────────────
function buildDiscountProdMapWithGroups(orders, mode) {
  const valid = (orders || []).filter(o => {
    if (o.status === 'void' || o.order_status === 'cancelled') return false;
    if (o.order_mode === 'delivery' && o.delivery_status === 'cancelled') return false;
    return Number(o.discount_amount || 0) > 0;
  });
  const prodMap = {};
  valid.forEach(o => {
    const disc = Number(o.discount_amount || 0);
    const targetIsProduct = (o.discount_target_type === 'products' || o.discount_target_type === 'product');
    const names = Array.isArray(o.discount_product_names) && o.discount_product_names.length
      ? o.discount_product_names
      : (o.discount_product_name
          ? o.discount_product_name.split('、').map(s => s.trim()).filter(Boolean)
          : []);
    if (targetIsProduct && names.length) {
      const share = disc / names.length;
      names.forEach(pname => {
        const dname = resolveProductDisplayName(pname, mode);
        if (!prodMap[dname]) prodMap[dname] = { name: dname, total: 0, count: 0 };
        prodMap[dname].total += share;
        prodMap[dname].count += 1;
      });
    } else {
      const items = typeof o.items === 'string' ? JSON.parse(o.items) : (o.items || []);
      const totalQty = items.reduce((s, i) => s + Number(i.qty || 0), 0);
      items.forEach(item => {
        const share = totalQty > 0 ? disc * Number(item.qty || 0) / totalQty : 0;
        const dname = resolveProductDisplayName(item.name, mode);
        if (!prodMap[dname]) prodMap[dname] = { name: dname, total: 0, count: 0 };
        prodMap[dname].total += share;
        prodMap[dname].count += 1;
      });
    }
  });
  return Object.values(prodMap).sort((a, b) => b.total - a.total);
}

// ── 熱賣商品：帶模式切換按鈕的渲染函式 ─────────────────────
function renderHotProductsCard(orders) {
  const mode = getProductStatMode();
  const ranked = buildProductStatMap(orders, mode).slice(0, 3);
  const modeBtn = `<div style="display:flex;gap:4px;align-items:center;margin-bottom:8px">
    <span style="font-size:11px;color:var(--text-muted)">統計：</span>
    <button onclick="setProductStatMode('group');window._rerenderStatCards&&_rerenderStatCards()" style="font-size:11px;padding:2px 7px;border-radius:99px;border:1px solid var(--border,#334155);background:${mode==='group'?'#6366f1':'transparent'};color:${mode==='group'?'#fff':'var(--text-secondary)'};cursor:pointer">商品群組</button>
    <button onclick="setProductStatMode('raw');window._rerenderStatCards&&_rerenderStatCards()" style="font-size:11px;padding:2px 7px;border-radius:99px;border:1px solid var(--border,#334155);background:${mode==='raw'?'#6366f1':'transparent'};color:${mode==='raw'?'#fff':'var(--text-secondary)'};cursor:pointer">原始商品</button>
  </div>`;
  if (!ranked.length) return '';
  const rows = ranked.map(p => `<div style="font-size:13px;line-height:1.8">${escHtml(p.name)} <small style="color:#999">×${p.qty}</small></div>`).join('');
  return `<div class="stat-card">
    <div class="stat-card-label">🏆 熱賣</div>
    ${modeBtn}
    <div class="stat-card-value" style="font-size:14px">${rows}</div>
  </div>`;
}

// ── 折扣商品排行卡（帶群組模式）────────────────────────────
function renderDiscountTopProductsWithGroups(orders) {
  const mode = getProductStatMode();
  const ranked = buildDiscountProdMapWithGroups(orders, mode);
  if (!ranked.length) return '';
  const preview = ranked.slice(0, 3);
  const modeBtn = `<div style="display:flex;gap:4px;align-items:center;margin-bottom:6px">
    <button onclick="setProductStatMode('group');window._rerenderStatCards&&_rerenderStatCards()" style="font-size:11px;padding:2px 7px;border-radius:99px;border:1px solid var(--border,#334155);background:${mode==='group'?'#6366f1':'transparent'};color:${mode==='group'?'#fff':'var(--text-secondary)'};cursor:pointer">商品群組</button>
    <button onclick="setProductStatMode('raw');window._rerenderStatCards&&_rerenderStatCards()" style="font-size:11px;padding:2px 7px;border-radius:99px;border:1px solid var(--border,#334155);background:${mode==='raw'?'#6366f1':'transparent'};color:${mode==='raw'?'#fff':'var(--text-secondary)'};cursor:pointer">原始商品</button>
  </div>`;
  const previewRows = preview.map((p, i) =>
    `<div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;padding:4px 0;border-bottom:1px solid var(--border,#334155)">
      <span style="color:var(--text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:120px">${i+1}. ${escHtml(p.name)}</span>
      <span style="text-align:right;white-space:nowrap;margin-left:6px">
        <span style="color:var(--danger);font-family:monospace;font-weight:700">NT$${Math.round(p.total)}</span>
        <span style="color:var(--text-muted);font-size:11px;margin-left:4px">${p.count}筆</span>
      </span>
    </div>`
  ).join('');
  return `<div class="stat-card" style="min-width:200px;max-width:280px">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
      <div class="stat-card-label" style="margin:0">📉 折扣商品排行</div>
      <button onclick="openDiscTop10WithGroups()" style="font-size:11px;padding:2px 8px;border-radius:99px;border:1px solid var(--border,#334155);background:transparent;color:var(--text-secondary,#94a3b8);cursor:pointer;white-space:nowrap">查看 TOP10</button>
    </div>
    ${modeBtn}
    ${previewRows}
    ${ranked.length > 3 ? `<div style="font-size:11px;color:var(--text-muted);text-align:center;margin-top:6px;cursor:pointer" onclick="openDiscTop10WithGroups()">還有 ${ranked.length - 3} 項 →</div>` : ''}
  </div>`;
}

function openDiscTop10WithGroups() {
  const mode = getProductStatMode();
  const ranked = buildDiscountProdMapWithGroups(_allOrdersCache || [], mode);
  const top10  = ranked.slice(0, 10);
  document.getElementById('discTop10Body').innerHTML = top10.length
    ? top10.map((p, i) => {
        const avg = p.count > 0 ? Math.round(p.total / p.count) : 0;
        return `<tr>
          <td style="font-size:13px;color:var(--text-muted);text-align:center">${i + 1}</td>
          <td style="font-size:13px;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(p.name)}</td>
          <td style="text-align:right;font-family:monospace;color:var(--danger);font-weight:700">NT$${Math.round(p.total)}</td>
          <td style="text-align:right;color:var(--text-secondary)">${p.count}筆</td>
          <td style="text-align:right;font-family:monospace;color:var(--text-secondary)">NT$${avg}</td>
        </tr>`;
      }).join('')
    : '<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:16px">無資料</td></tr>';
  document.getElementById('discTop10Modal').classList.add('open');
}

// ── 重新渲染統計卡（供模式切換按鈕呼叫）────────────────────
window._rerenderStatCards = function() {
  if (_allOrdersCache && typeof renderStatCards === 'function') {
    // 重新觸發渲染
    const statsEl = document.getElementById('orderStats');
    if (statsEl) {
      // 讀取最近快取的 stats
      if (window._lastOrderStats) {
        renderStatCards(window._lastOrderStats, _allOrdersCache);
      }
    }
  }
};

// ── 設定中心：商品分析群組 Tab ──────────────────────────────
async function loadProductAnalysisGroupsTab() {
  await loadProductAnalysisGroups();
  renderAnalysisGroupList();
}

function renderAnalysisGroupList() {
  const el = document.getElementById('analysisGroupList');
  if (!el) return;
  if (!allProductAnalysisGroups.length) {
    el.innerHTML = '<div style="color:var(--text-muted);font-size:13px;padding:16px 0">尚無群組，點擊「＋ 新增群組」開始設定</div>';
    return;
  }
  el.innerHTML = `
    <table style="width:100%;border-collapse:collapse;font-size:13px">
      <thead>
        <tr style="border-bottom:2px solid var(--border,#334155)">
          <th style="text-align:left;padding:8px 10px;color:var(--text-muted)">群組名稱</th>
          <th style="text-align:left;padding:8px 10px;color:var(--text-muted)">說明</th>
          <th style="text-align:left;padding:8px 10px;color:var(--text-muted)">成員 / 歷史別名</th>
          <th style="text-align:center;padding:8px 10px;color:var(--text-muted)">狀態</th>
          <th style="text-align:center;padding:8px 10px;color:var(--text-muted)">排序</th>
          <th style="text-align:right;padding:8px 10px;color:var(--text-muted)">操作</th>
        </tr>
      </thead>
      <tbody>
        ${allProductAnalysisGroups.map(g => {
          const itemTags = (g.items || []).map(i =>
            '<span style="display:inline-block;background:var(--bg-base,#0f172a);border:1px solid var(--border,#334155);border-radius:4px;padding:1px 6px;margin:1px;font-size:11px">' + escHtml(i.product_name) + '</span>'
          ).join('');
          const aliasTags = (g.aliases || []).map(a =>
            '<span style="display:inline-block;background:rgba(251,191,36,0.1);border:1px solid rgba(251,191,36,0.3);border-radius:4px;padding:1px 6px;margin:1px;font-size:11px;color:#fbbf24">⏪ ' + escHtml(a.alias_name) + '</span>'
          ).join('');
          const memberHtml = (itemTags || aliasTags)
            ? itemTags + (aliasTags ? '<br>' + aliasTags : '')
            : '<span style="color:var(--text-muted)">（空群組）</span>';
          return `
          <tr style="border-bottom:1px solid var(--border,#334155)">
            <td style="padding:10px;font-weight:600;color:${g.enabled?'var(--text-primary,#f1f5f9)':'var(--text-muted,#64748b)'}">${escHtml(g.group_name)}</td>
            <td style="padding:10px;color:var(--text-muted,#64748b);font-size:12px">${escHtml(g.description||'—')}</td>
            <td style="padding:10px;font-size:12px">${memberHtml}</td>
            <td style="padding:10px;text-align:center">
              <span style="display:inline-block;padding:2px 8px;border-radius:99px;font-size:11px;background:${g.enabled?'#10b98120':'#ef444420'};color:${g.enabled?'#10b981':'#ef4444'}">${g.enabled?'啟用':'停用'}</span>
            </td>
            <td style="padding:10px;text-align:center;color:var(--text-muted)">${g.sort_order||0}</td>
            <td style="padding:10px;text-align:right;white-space:nowrap">
              <button onclick="openAnalysisGroupModal(${g.id})" style="padding:4px 10px;border-radius:6px;border:1px solid var(--border,#334155);background:transparent;color:var(--text-secondary);cursor:pointer;font-size:12px;margin-left:4px">✏️ 編輯</button>
              <button onclick="toggleAnalysisGroup(${g.id})" style="padding:4px 10px;border-radius:6px;border:1px solid var(--border,#334155);background:transparent;color:var(--text-secondary);cursor:pointer;font-size:12px;margin-left:4px">${g.enabled?'停用':'啟用'}</button>
              <button onclick="deleteAnalysisGroup(${g.id},'${escHtml(g.group_name)}')" style="padding:4px 10px;border-radius:6px;border:1px solid #ef4444;background:transparent;color:#ef4444;cursor:pointer;font-size:12px;margin-left:4px">🗑️ 刪除</button>
            </td>
          </tr>`;
        }).join('')}
      </tbody>
    </table>`;
}


// ── 商品分析群組 Modal 開啟 / 關閉 ─────────────────────────
async function openAnalysisGroupModal(id) {
  // ── 立即重設表單 ─────────────────────────────────────────
  const setVal = (elId, v) => { const el = document.getElementById(elId); if (el) el.value = v; };
  const setChk = (elId, v) => { const el = document.getElementById(elId); if (el) el.checked = !!v; };
  setVal('editAnalysisGroupId', id || '');
  setVal('editAnalysisGroupName', '');
  setVal('editAnalysisGroupDesc', '');
  setVal('editAnalysisGroupSort', '0');
  setChk('editAnalysisGroupEnabled', true);

  const titleEl = document.getElementById('analysisGroupModalTitle');
  if (titleEl) titleEl.textContent = id ? '編輯商品分析群組' : '新增商品分析群組';

  // ── 先開啟 Modal ─────────────────────────────────────────
  const modal = document.getElementById('analysisGroupModal');
  if (modal) {
    modal.classList.add('open');
    modal.style.setProperty('display',         'flex',             'important');
    modal.style.setProperty('visibility',      'visible',          'important');
    modal.style.setProperty('opacity',         '1',                'important');
    modal.style.setProperty('pointer-events',  'auto',             'important');
    modal.style.setProperty('position',        'fixed',            'important');
    modal.style.setProperty('inset',           '0',                'important');
    modal.style.setProperty('z-index',         '99999',            'important');
    modal.style.setProperty('background',      'rgba(0,0,0,0.75)', 'important');
    modal.style.setProperty('align-items',     'center',           'important');
    modal.style.setProperty('justify-content', 'center',           'important');
  }

  // ── 顯示載入中 ──────────────────────────────────────────
  const listEl = document.getElementById('analysisGroupProductList');
  if (listEl) listEl.innerHTML = '<div style="color:var(--text-muted,#64748b);font-size:13px;padding:12px">載入商品中...</div>';

  // ── 清空別名列表 ─────────────────────────────────────────
  _renderAliasList([]);

  let selectedNames = [];

  // ── 編輯模式：載入群組資料（含 aliases）────────────────
  if (id) {
    try {
      const res  = await apiFetch('/api/product-analysis-groups/' + id);
      const json = await res.json();
      if (json.success && json.data) {
        const g = json.data;
        setVal('editAnalysisGroupName', g.group_name || '');
        setVal('editAnalysisGroupDesc', g.description || '');
        setVal('editAnalysisGroupSort', g.sort_order || 0);
        setChk('editAnalysisGroupEnabled', g.enabled);
        selectedNames = (g.items || []).map(i => i.product_name);
        // 渲染別名列表
        _renderAliasList((g.aliases || []).map(a => a.alias_name));
      }
    } catch(e) { console.warn('[AG] fetch group:', e.message); }
  }

  // ── 渲染商品勾選清單 ────────────────────────────────────
  await _renderAnalysisGroupProductCheckboxes(selectedNames);
}

function closeAnalysisGroupModal() {
  const modal = document.getElementById('analysisGroupModal');
  if (!modal) return;
  modal.classList.remove('open');
  // 清除 hotfix2 setProperty 強制值
  ['display','visibility','opacity','pointer-events','position','inset','z-index','background','align-items','justify-content'].forEach(prop => {
    modal.style.removeProperty(prop);
  });
}

async function _renderAnalysisGroupProductCheckboxes(selectedNames) {
  const listEl = document.getElementById('analysisGroupProductList');
  if (!listEl) return;
  // 使用全域 allProducts，若沒有就從 API 取
  let products = allProducts || [];
  if (!products.length) {
    try {
      const res  = await apiFetch('/api/products');
      const json = await res.json();
      products = json.success ? (json.data || []) : [];
    } catch {}
  }
  if (!products.length) {
    listEl.innerHTML = '<div style="color:var(--text-muted);font-size:13px;padding:8px">無商品資料</div>';
    return;
  }

  // 依分類排序
  const sorted = [...products].sort((a, b) => (a.category || '').localeCompare(b.category || '') || a.name.localeCompare(b.name));
  listEl.innerHTML = sorted.map(p => {
    const checked = selectedNames.includes(p.name);
    return `<label style="display:flex;align-items:center;gap:8px;padding:5px 6px;border-radius:6px;cursor:pointer;transition:background .15s" onmouseover="this.style.background='var(--bg-card,#1a1d27)'" onmouseout="this.style.background=''"
      data-pname="${escHtml(p.name)}" class="ag-product-item">
      <input type="checkbox" value="${escHtml(p.name)}" ${checked ? 'checked' : ''} style="width:14px;height:14px;cursor:pointer" class="ag-product-cb">
      <span style="font-size:13px;flex:1">${escHtml(p.name)}</span>
      <span style="font-size:11px;color:var(--text-muted)">${escHtml(p.category||'')}</span>
    </label>`;
  }).join('');
}

function filterAnalysisGroupProducts() {
  const q = (document.getElementById('analysisGroupSearch')?.value || '').toLowerCase();
  document.querySelectorAll('#analysisGroupProductList .ag-product-item').forEach(el => {
    const name = (el.dataset.pname || '').toLowerCase();
    el.style.display = name.includes(q) ? '' : 'none';
  });
}

function selectAllAnalysisGroupProducts(checked) {
  document.querySelectorAll('#analysisGroupProductList .ag-product-cb').forEach(cb => {
    const item = cb.closest('.ag-product-item');
    if (!item || item.style.display === 'none') return;
    cb.checked = checked;
  });
}

async function saveAnalysisGroup() {
  const id   = document.getElementById('editAnalysisGroupId').value;
  const name = (document.getElementById('editAnalysisGroupName').value || '').trim();
  if (!name) { showToast('請輸入群組名稱', 'error'); return; }

  // 現有商品成員（勾選框）
  const checkedBoxes = document.querySelectorAll('#analysisGroupProductList .ag-product-cb:checked');
  const items = Array.from(checkedBoxes).map(cb => ({ product_name: cb.value }));

  // 歷史品名別名（alias 列表）
  const aliases = _getAliasListValues();

  const body = {
    group_name:  name,
    description: document.getElementById('editAnalysisGroupDesc').value || '',
    sort_order:  Number(document.getElementById('editAnalysisGroupSort').value) || 0,
    enabled:     document.getElementById('editAnalysisGroupEnabled').checked ? 1 : 0,
    items,
    aliases
  };

  try {
    const url    = id ? `/api/product-analysis-groups/${id}` : '/api/product-analysis-groups';
    const method = id ? 'PUT' : 'POST';
    const res    = await apiFetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const json   = await res.json();
    if (!json.success) { showToast('❌ ' + (json.message || '儲存失敗'), 'error'); return; }
    showToast(id ? '✅ 群組已更新' : '✅ 群組已建立', 'success');
    closeAnalysisGroupModal();
    await loadProductAnalysisGroups();
    renderAnalysisGroupList();
  } catch(e) { showToast('❌ ' + e.message, 'error'); }
}

async function toggleAnalysisGroup(id) {
  try {
    const res  = await apiFetch(`/api/product-analysis-groups/${id}/toggle`, { method: 'PATCH' });
    const json = await res.json();
    if (!json.success) { showToast('❌ ' + (json.message || '操作失敗'), 'error'); return; }
    showToast('✅ 狀態已更新', 'success');
    await loadProductAnalysisGroups();
    renderAnalysisGroupList();
  } catch(e) { showToast('❌ ' + e.message, 'error'); }
}

async function deleteAnalysisGroup(id, name) {
  if (!confirm(`確定要刪除群組「${name}」？此操作不可還原。`)) return;
  try {
    const res  = await apiFetch(`/api/product-analysis-groups/${id}`, { method: 'DELETE' });
    const json = await res.json();
    if (!json.success) { showToast('❌ ' + (json.message || '刪除失敗'), 'error'); return; }
    showToast('✅ 群組已刪除', 'success');
    await loadProductAnalysisGroups();
    renderAnalysisGroupList();
  } catch(e) { showToast('❌ ' + e.message, 'error'); }
}

// ── fix18-09F-hotfix1：確保所有群組函式掛載到 window ─────────
// (function declarations 已 hoist，但顯式掛載更保險)
(function exportAnalysisGroupGlobals() {
  window.openAnalysisGroupModal       = openAnalysisGroupModal;
  window.closeAnalysisGroupModal      = closeAnalysisGroupModal;
  window.saveAnalysisGroup            = saveAnalysisGroup;
  window.toggleAnalysisGroup          = toggleAnalysisGroup;
  window.deleteAnalysisGroup          = deleteAnalysisGroup;
  window.filterAnalysisGroupProducts  = filterAnalysisGroupProducts;
  window.selectAllAnalysisGroupProducts = selectAllAnalysisGroupProducts;
  window.loadProductAnalysisGroupsTab = loadProductAnalysisGroupsTab;
  window.setProductStatMode           = setProductStatMode;
  window.openDiscTop10WithGroups      = openDiscTop10WithGroups;
})();

// ── fix18-09F-hotfix3：Modal 診斷工具 ───────────────────────
window.debugAnalysisGroupModal = function () {
  const m = document.getElementById('analysisGroupModal');
  console.log('Modal=', m);
  if (!m) { console.error('analysisGroupModal NOT FOUND'); return; }
  const cs = getComputedStyle(m);
  console.log('display=',       cs.display);
  console.log('visibility=',    cs.visibility);
  console.log('opacity=',       cs.opacity);
  console.log('zIndex=',        cs.zIndex);
  console.log('offsetWidth=',   m.offsetWidth);
  console.log('offsetHeight=',  m.offsetHeight);
  console.log('rect=',          m.getBoundingClientRect());
  console.log('modal-content=', m.querySelector('.modal-content'));
  console.log('modal-box=',     m.querySelector('.modal-box'));
  console.log('modal=',         m.querySelector('.modal'));
  const parent = m.parentElement;
  console.log('parentElement=', parent ? parent.tagName + (parent.id ? '#'+parent.id : '') + (parent.className ? '.'+parent.className.split(' ').join('.') : '') : null);
  if (parent) {
    const pcs = getComputedStyle(parent);
    console.log('parent display=',    pcs.display);
    console.log('parent visibility=', pcs.visibility);
  }
  console.log('html=', m.innerHTML.substring(0, 1000));
};

// ── fix18-09F-hotfix4：歷史品名別名 UI helpers ─────────────

// 渲染別名列表到 #analysisGroupAliasList
function _renderAliasList(aliases) {
  const el = document.getElementById('analysisGroupAliasList');
  if (!el) return;
  if (!aliases || !aliases.length) {
    el.innerHTML = '<div style="color:var(--text-muted,#64748b);font-size:12px;padding:4px 0">尚無別名</div>';
    return;
  }
  el.innerHTML = aliases.map((a, i) =>
    `<div style="display:flex;align-items:center;gap:6px;padding:3px 0" data-alias-idx="${i}">
      <span style="font-size:12px;flex:1;color:#fbbf24">⏪ ${escHtml(a)}</span>
      <button onclick="_removeAlias(${i})" style="background:transparent;border:1px solid #ef4444;color:#ef4444;border-radius:4px;padding:1px 6px;font-size:11px;cursor:pointer">✕</button>
    </div>`
  ).join('');
}

// 取得目前別名列表（讀 DOM）
function _getAliasListValues() {
  const el = document.getElementById('analysisGroupAliasList');
  if (!el) return [];
  const spans = el.querySelectorAll('[data-alias-idx] span');
  return Array.from(spans).map(s => s.textContent.replace(/^⏪\s*/, '').trim()).filter(Boolean);
}

// 新增別名
function addAnalysisGroupAlias() {
  const inp = document.getElementById('analysisGroupAliasInput');
  if (!inp) return;
  const val = (inp.value || '').trim();
  if (!val) { showToast('請輸入別名', 'error'); return; }
  const current = _getAliasListValues();
  if (current.includes(val)) { showToast('此別名已存在', 'error'); return; }
  _renderAliasList([...current, val]);
  inp.value = '';
  inp.focus();
}

// 移除別名（by index）
function _removeAlias(idx) {
  const current = _getAliasListValues();
  current.splice(idx, 1);
  _renderAliasList(current);
}

// 更新 window exports
window.addAnalysisGroupAlias = addAnalysisGroupAlias;
window._removeAlias           = _removeAlias;

// ═══════════════════════════════════════════════════════════════════════════
// fix18-10 — 快速搬家檔 + 訂單/LINE預購 匯出匯入
// ═══════════════════════════════════════════════════════════════════════════

// ── 共用：強制顯示 modal ─────────────────────────────────────────────────
function showModal18(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.style.setProperty('display',         'flex',             'important');
  el.style.setProperty('visibility',      'visible',          'important');
  el.style.setProperty('opacity',         '1',                'important');
  el.style.setProperty('pointer-events',  'auto',             'important');
  el.style.setProperty('position',        'fixed',            'important');
  el.style.setProperty('inset',           '0',                'important');
  el.style.setProperty('z-index',         '99999',            'important');
  el.style.setProperty('background',      'rgba(0,0,0,0.75)', 'important');
  el.style.setProperty('align-items',     'center',           'important');
  el.style.setProperty('justify-content', 'center',           'important');
}
function hideModal18(id) {
  const el = document.getElementById(id);
  if (el) el.style.setProperty('display', 'none', 'important');
}

// ── 共用：讀取 JSON 檔案 ─────────────────────────────────────────────────
function readJsonFile(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload  = e => { try { resolve(JSON.parse(e.target.result)); } catch(err) { reject(new Error('JSON 解析失敗：' + err.message)); } };
    r.onerror = () => reject(new Error('檔案讀取失敗'));
    r.readAsText(file, 'utf-8');
  });
}

// ── 共用：下載 blob ──────────────────────────────────────────────────────
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a   = document.createElement('a');
  a.href    = url; a.download = filename;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
}

// ═══════════════════════════════════════════════════════════════════════════
//  A. 訂單匯出
// ═══════════════════════════════════════════════════════════════════════════
let _orderExportParsedDates = {};

function openOrderExportModal() {
  // 讀取目前查詢的日期範圍（若有）
  const df = document.getElementById('dateFrom');
  const dt = document.getElementById('dateTo');
  _orderExportParsedDates = { from: df ? df.value : '', to: dt ? dt.value : '' };
  showModal18('orderExportModal');
}
function closeOrderExportModal() { hideModal18('orderExportModal'); }

async function doOrderExport() {
  const format = document.getElementById('orderExportFormat').value;
  const scope  = document.getElementById('orderExportScope').value;
  let url = `/api/export/orders?format=${format}&scope=${scope}`;
  if (scope === 'filtered' && _orderExportParsedDates.from && _orderExportParsedDates.to) {
    url += `&date_from=${_orderExportParsedDates.from}&date_to=${_orderExportParsedDates.to}`;
  }
  try {
    const res = await apiFetch(url);
    if (!res.ok) { showToast('匯出失敗', 'error'); return; }
    const blob = await res.blob();
    const cd   = res.headers.get('content-disposition') || '';
    const m    = cd.match(/filename="([^"]+)"/);
    const name = m ? m[1] : `orders_export.${format}`;
    downloadBlob(blob, name);
    closeOrderExportModal();
    showToast('訂單匯出成功', 'success');
  } catch(e) { showToast('匯出失敗：' + e.message, 'error'); }
}

// ═══════════════════════════════════════════════════════════════════════════
//  B. 訂單匯入
// ═══════════════════════════════════════════════════════════════════════════
let _orderImportData = null;

function openOrderImportModal() {
  _orderImportData = null;
  const fi = document.getElementById('orderImportFile');
  if (fi) fi.value = '';
  document.getElementById('orderImportPreview').style.display  = 'none';
  document.getElementById('orderImportResult').style.display   = 'none';
  document.getElementById('orderImportSubmitBtn').style.display = 'none';
  showModal18('orderImportModal');
}
function closeOrderImportModal() { hideModal18('orderImportModal'); }

async function onOrderImportFileSelected(input) {
  const file = input.files[0];
  if (!file) return;
  const preview = document.getElementById('orderImportPreview');
  const submit  = document.getElementById('orderImportSubmitBtn');
  preview.style.display = 'none';
  submit.style.display  = 'none';
  _orderImportData = null;

  try {
    const json = await readJsonFile(file);
    // 支援兩種格式：直接 orders 陣列 或 { data: { orders, order_items, order_logs } }
    let orders = [], orderItems = [], orderLogs = [];
    if (Array.isArray(json)) {
      orders = json;
    } else if (json.data && Array.isArray(json.data.orders)) {
      orders     = json.data.orders;
      orderItems = json.data.order_items || [];
      orderLogs  = json.data.order_logs  || [];
    } else if (json.orders) {
      orders     = json.orders;
      orderItems = json.order_items || [];
      orderLogs  = json.order_logs  || [];
    } else {
      preview.style.display = 'block';
      preview.innerHTML = '<span style="color:#f87171">❌ 無法識別的 JSON 格式</span>';
      return;
    }
    _orderImportData = { orders, order_items: orderItems, order_logs: orderLogs };
    preview.style.display = 'block';
    preview.innerHTML = `<div style="color:var(--accent,#3b82f6);font-weight:700;margin-bottom:6px">📋 檔案預覽</div>
      <div>訂單：<strong>${orders.length}</strong> 筆</div>
      <div>訂單明細：<strong>${orderItems.length}</strong> 筆</div>
      <div>訂單紀錄：<strong>${orderLogs.length}</strong> 筆</div>`;
    submit.style.display = '';
  } catch(e) {
    preview.style.display = 'block';
    preview.innerHTML = `<span style="color:#f87171">❌ ${escHtml(e.message)}</span>`;
  }
}

async function doOrderImport() {
  if (!_orderImportData) return;
  const mode   = document.getElementById('orderImportMode').value;
  const btn    = document.getElementById('orderImportSubmitBtn');
  const result = document.getElementById('orderImportResult');
  btn.disabled = true; btn.textContent = '匯入中…';
  result.style.display = 'none';

  try {
    const res  = await apiFetch('/api/import/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(_orderImportData), mode })
    });
    const json = await res.json();
    result.style.display = 'block';
    if (json.success) {
      const parts = [];
      if (json.added)   parts.push(`新增 ${json.added} 筆`);
      if (json.updated) parts.push(`更新 ${json.updated} 筆`);
      if (json.skipped) parts.push(`跳過 ${json.skipped} 筆`);
      if (json.failed)  parts.push(`失敗 ${json.failed} 筆`);
      // RC-1 修正：顯示日期範圍提示，備份訂單 created_at 為舊日期，預設 today 查不到
      let dateHint = '';
      if (json.date_range && json.date_range.min && json.added > 0) {
        const dr = json.date_range;
        dateHint = `<div style="margin-top:8px;padding:8px;background:rgba(59,130,246,.1);border:1px solid rgba(59,130,246,.3);border-radius:6px;font-size:12px;color:#93c5fd">
          ℹ️ 匯入的訂單日期範圍：${escHtml(dr.min)} ～ ${escHtml(dr.max)}<br>
          訂單紀錄頁預設只顯示今日，請切換至「自訂」日期範圍查看匯入的訂單。
        </div>`;
      }
      result.style.background = json.failed > 0 ? 'rgba(251,191,36,.1)' : 'rgba(34,197,94,.1)';
      result.style.color      = json.failed > 0 ? '#fbbf24' : '#4ade80';
      result.innerHTML = `✅ 匯入完成：${parts.join('、')}` + dateHint +
        (json.errors && json.errors.length ? `<br><small style="color:#f87171">${json.errors.slice(0,3).map(e=>escHtml(e)).join('<br>')}</small>` : '');
      showToast('訂單匯入完成', 'success');
    } else {
      result.style.background = 'rgba(239,68,68,.1)';
      result.style.color      = '#f87171';
      result.innerHTML = `❌ 匯入失敗：${escHtml(json.message || '')}`;
      showToast('匯入失敗', 'error');
    }
  } catch(e) {
    result.style.display = 'block';
    result.style.background = 'rgba(239,68,68,.1)';
    result.style.color      = '#f87171';
    result.innerHTML = `❌ ${escHtml(e.message)}`;
    showToast('匯入失敗', 'error');
  }
  btn.disabled = false; btn.textContent = '✅ 確認匯入';
}

// ═══════════════════════════════════════════════════════════════════════════
//  C. LINE預購匯出
// ═══════════════════════════════════════════════════════════════════════════
function openPreorderExportModal() {
  showModal18('preorderExportModal');
}
function closePreorderExportModal() { hideModal18('preorderExportModal'); }

async function doPreorderExport() {
  const format = document.getElementById('preorderExportFormat').value;
  const dFrom  = document.getElementById('preorderExportFrom').value;
  const dTo    = document.getElementById('preorderExportTo').value;
  let url      = `/api/export/preorders?format=${format}`;
  if (dFrom && dTo) url += `&date_from=${dFrom}&date_to=${dTo}`;

  try {
    const res = await apiFetch(url);
    if (!res.ok) { showToast('匯出失敗', 'error'); return; }
    const blob = await res.blob();
    const cd   = res.headers.get('content-disposition') || '';
    const m    = cd.match(/filename="([^"]+)"/);
    const name = m ? m[1] : `preorders_export.${format}`;
    downloadBlob(blob, name);
    closePreorderExportModal();
    showToast('預購匯出成功', 'success');
  } catch(e) { showToast('匯出失敗：' + e.message, 'error'); }
}

// ═══════════════════════════════════════════════════════════════════════════
//  D. LINE預購匯入
// ═══════════════════════════════════════════════════════════════════════════
let _preorderImportData = null;

function openPreorderImportModal() {
  _preorderImportData = null;
  const fi = document.getElementById('preorderImportFile');
  if (fi) fi.value = '';
  document.getElementById('preorderImportPreview').style.display  = 'none';
  document.getElementById('preorderImportResult').style.display   = 'none';
  document.getElementById('preorderImportSubmitBtn').style.display = 'none';
  showModal18('preorderImportModal');
}
function closePreorderImportModal() { hideModal18('preorderImportModal'); }

async function onPreorderImportFileSelected(input) {
  const file = input.files[0];
  if (!file) return;
  const preview = document.getElementById('preorderImportPreview');
  const submit  = document.getElementById('preorderImportSubmitBtn');
  preview.style.display = 'none';
  submit.style.display  = 'none';
  _preorderImportData = null;

  try {
    const json = await readJsonFile(file);
    let preorders = [];
    if (Array.isArray(json)) {
      preorders = json;
    } else if (json.data && Array.isArray(json.data.preorders)) {
      preorders = json.data.preorders;
    } else if (Array.isArray(json.preorders)) {
      preorders = json.preorders;
    } else {
      preview.style.display = 'block';
      preview.innerHTML = '<span style="color:#f87171">❌ 無法識別的 JSON 格式</span>';
      return;
    }
    _preorderImportData = { preorders };
    preview.style.display = 'block';
    preview.innerHTML = `<div style="color:var(--accent,#3b82f6);font-weight:700;margin-bottom:6px">📋 檔案預覽</div>
      <div>LINE 預購：<strong>${preorders.length}</strong> 筆</div>`;
    submit.style.display = '';
  } catch(e) {
    preview.style.display = 'block';
    preview.innerHTML = `<span style="color:#f87171">❌ ${escHtml(e.message)}</span>`;
  }
}

async function doPreorderImport() {
  if (!_preorderImportData) return;
  const mode   = document.getElementById('preorderImportMode').value;
  const btn    = document.getElementById('preorderImportSubmitBtn');
  const result = document.getElementById('preorderImportResult');
  btn.disabled = true; btn.textContent = '匯入中…';
  result.style.display = 'none';

  try {
    const res  = await apiFetch('/api/import/preorders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(_preorderImportData), mode })
    });
    const json = await res.json();
    result.style.display = 'block';
    if (json.success) {
      const parts = [];
      if (json.added)   parts.push(`新增 ${json.added} 筆`);
      if (json.updated) parts.push(`更新 ${json.updated} 筆`);
      if (json.skipped) parts.push(`跳過 ${json.skipped} 筆`);
      if (json.failed)  parts.push(`失敗 ${json.failed} 筆`);
      result.style.background = 'rgba(34,197,94,.1)';
      result.style.color      = '#4ade80';
      result.innerHTML = `✅ 匯入完成：${parts.join('、')}`;
      showToast('預購匯入完成', 'success');
    } else {
      result.style.background = 'rgba(239,68,68,.1)';
      result.style.color      = '#f87171';
      result.innerHTML = `❌ 匯入失敗：${escHtml(json.message || '')}`;
      showToast('匯入失敗', 'error');
    }
  } catch(e) {
    result.style.display = 'block';
    result.style.background = 'rgba(239,68,68,.1)';
    result.style.color      = '#f87171';
    result.innerHTML = `❌ ${escHtml(e.message)}`;
    showToast('匯入失敗', 'error');
  }
  btn.disabled = false; btn.textContent = '✅ 確認匯入';
}

// ═══════════════════════════════════════════════════════════════════════════
//  E. 快速搬家檔 — 系統設定頁
// ═══════════════════════════════════════════════════════════════════════════

// ── E-1. 匯出搬家檔 ──────────────────────────────────────────────────────
// fix18-10-hotfix26-F0：需求文件五「下載前與匯出完成後 UI 必須顯示筆數」
function renderMigrationExportSummaryHtml(s) {
  return `
    <div style="font-weight:700;margin-bottom:6px;color:var(--accent,#3b82f6)">📊 匯出內容筆數</div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 12px">
      <div>商品：<strong>${s.products||0}</strong></div>
      <div>分類：<strong>${s.categories||0}</strong></div>
      <div>訂單：<strong>${s.orders||0}</strong></div>
      <div>LINE預購：<strong>${s.preorders||0}</strong></div>
      <div>Analytics 事件：<strong>${s.analytics_events||0}</strong></div>
      <div>LINE 會員：<strong>${s.line_members||0}</strong></div>
      <div>會員歷程：<strong>${s.line_member_history||0}</strong></div>
      <div>Verify／登入事件：<strong>${s.verify_login_events||0}</strong></div>
      <div>來源／Campaign 事件：<strong>${(s.source_attribution_events||0)}／${(s.campaign_events||0)}</strong></div>
      <div>Tracking metadata：<strong>${s.tracking_metadata_included ? '已包含' : '未包含'}</strong></div>
    </div>`;
}

// ── E-0. 搬家上傳上限設定（fix18-10-hotfix29-C2）────────────────────────
// 上限數字改由後端 /api/migration/config 提供，前端不再把 25MB 寫死。
// 快取在記憶體即可，取得失敗則退回保守預設值 25MB（僅影響前端「提早
// 提示」的體驗，實際限制仍以後端為準，不影響安全性）。
let _migrationConfigCache = null;
async function getMigrationConfig() {
  if (_migrationConfigCache) return _migrationConfigCache;
  try {
    const res  = await apiFetch('/api/migration/config');
    const json = await parseMigrationApiResponse(res);
    if (json && json.success) {
      _migrationConfigCache = {
        uploadLimitMb: Number(json.upload_limit_mb) || 25,
        supportedExtensions: json.supported_extensions || ['.json'],
      };
      return _migrationConfigCache;
    }
  } catch (e) { /* 取得失敗，使用預設值 */ }
  return { uploadLimitMb: 25, supportedExtensions: ['.json'] };
}

// ── 選檔當下先做大小 / 副檔名預檢，避免明知會被 413 擋掉還是送出一次請求 ──
function validateMigrationFile(file, uploadLimitMb) {
  if (!file) return { ok: false, message: '請先選擇搬家 JSON 檔案' };
  if (!String(file.name || '').toLowerCase().endsWith('.json')) {
    return { ok: false, message: '僅允許選擇 JSON 搬家檔' };
  }
  const limitBytes = uploadLimitMb * 1024 * 1024;
  if (file.size > limitBytes) {
    return {
      ok: false,
      message: `搬家檔案為 ${(file.size / 1024 / 1024).toFixed(2)}MB，`
        + `目前系統上限為 ${uploadLimitMb}MB，請改用精簡備份或分批搬家。`,
    };
  }
  return { ok: true };
}

// ── 安全解析 API 回應（fix18-10-hotfix29-C2）─────────────────────────────
// 問題：後端／中介層（例如 Zeabur Proxy）在 413 或其他錯誤情況下可能回傳
// HTML 錯誤頁而不是 JSON。直接 response.json() 會丟出：
//   Unexpected token '<', "<!DOCTYPE "... is not valid JSON
// 這裡改成先讀 text，再嘗試 JSON.parse，非 JSON 內容一律轉成清楚的中文
// 錯誤訊息，不讓原始例外訊息透出給使用者。
async function parseMigrationApiResponse(response) {
  const rawText = await response.text();
  let data = null;
  if (rawText) {
    try { data = JSON.parse(rawText); } catch { data = null; }
  }

  // 呼叫端（preview / import）本來就會依 json.success / json.cross_store
  // 自行分流處理各種「非 2xx 但仍是合法錯誤回應」的情況，所以這裡不對
  // !response.ok 拋例外，只在「完全不是 JSON」（例如 Proxy 回傳的 HTML
  // 413 錯誤頁）時，合成一個帶清楚中文訊息的 success:false 物件，
  // 避免呼叫端因為 data 是 null 而直接對 undefined 欄位炸掉。
  if (!data) {
    return {
      success: false,
      code: response.ok ? 'MIGRATION_EMPTY_RESPONSE' : 'MIGRATION_NON_JSON_RESPONSE',
      message: `伺服器未回傳有效 JSON，HTTP ${response.status}`,
    };
  }
  return data;
}

async function exportMigrationFile() {
  const statusEl  = document.getElementById('migrationExportStatus');
  const previewEl = document.getElementById('migrationExportPreview');
  if (statusEl) { statusEl.style.color = 'var(--text-secondary,#94a3b8)'; statusEl.textContent = '準備匯出…'; }

  // 下載前：先取得筆數摘要並顯示（輕量 COUNT 查詢，不含完整資料）
  let preSummary = null;
  try {
    const presRes = await apiFetch('/api/migration/export/preview');
    const presJson = await presRes.json();
    if (presJson.success) {
      preSummary = presJson.summary;
      if (previewEl) {
        previewEl.style.display = 'block';
        previewEl.innerHTML = renderMigrationExportSummaryHtml(preSummary);
      }
    }
  } catch(e) { /* 摘要取得失敗不影響實際匯出 */ }

  try {
    const res = await apiFetch('/api/migration/export');
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error(j.message || `HTTP ${res.status}`);
    }
    const blob = await res.blob();
    const cd   = res.headers.get('content-disposition') || '';
    const m    = cd.match(/filename="([^"]+)"/);
    const name = m ? m[1] : 'pos_migration.json';
    downloadBlob(blob, name);
    if (statusEl) { statusEl.style.color = '#4ade80'; statusEl.textContent = `✅ 已下載：${name}`; }
    // 匯出完成後：再次顯示筆數摘要（與下載前一致，供使用者核對）
    if (previewEl && preSummary) {
      previewEl.innerHTML = `<div style="margin-bottom:6px;color:#4ade80">✅ 匯出完成</div>` + renderMigrationExportSummaryHtml(preSummary);
    }
    showToast('搬家檔匯出成功', 'success');
  } catch(e) {
    if (statusEl) { statusEl.style.color = '#f87171'; statusEl.textContent = `❌ 匯出失敗：${e.message}`; }
    showToast('匯出失敗：' + e.message, 'error');
  }
}

// ── E-2. 選擇搬家檔（fix18-10-hotfix1：修正跨店保護邏輯）─────────────────
let _migrationPayload      = null;
let _migrationPreviewData  = null;
let _migrationCrossAllowed = false;   // 使用者明確勾選跨店才變 true

async function onMigrationFileSelected(input) {
  const file = input.files[0];
  if (!file) return;
  _migrationPayload      = null;
  _migrationPreviewData  = null;
  _migrationCrossAllowed = false;

  const previewBox  = document.getElementById('migrationPreviewBox');
  const previewSum  = document.getElementById('migrationPreviewSummary');
  const crossWarn   = document.getElementById('migrationCrossStoreWarn');
  const modeBox     = document.getElementById('migrationModeBox');
  const previewBtn  = document.getElementById('migrationPreviewBtn');
  const importBtn   = document.getElementById('migrationImportBtn');
  const statusEl    = document.getElementById('migrationImportStatus');

  previewBox.style.display = 'none';
  modeBox.style.display    = 'none';
  if (previewBtn)  previewBtn.style.display  = 'none';
  if (importBtn)   importBtn.style.display   = 'none';
  if (statusEl)    statusEl.textContent      = '';

  try {
    // fix18-10-hotfix29-C2：選檔當下先做大小 / 副檔名預檢，超過上限就不送出
    // preview 請求（避免明知會被 413 擋掉還是打一次 API）。
    const migCfg = await getMigrationConfig();
    const fileCheck = validateMigrationFile(file, migCfg.uploadLimitMb);
    if (!fileCheck.ok) {
      previewBox.style.display = 'block';
      previewSum.innerHTML = `<span style="color:#f87171">❌ ${escHtml(fileCheck.message)}</span>
        <div style="margin-top:6px;font-size:12px;color:var(--text-muted,#64748b)">
          檔案大小：${(file.size/1024/1024).toFixed(2)}MB ／ 系統上限：${migCfg.uploadLimitMb}MB
        </div>`;
      crossWarn.style.display  = 'none';
      return;
    }

    const json = await readJsonFile(file);
    if (!json || json.type !== 'pos_migration_backup') {
      previewBox.style.display = 'block';
      previewSum.innerHTML     = '<span style="color:#f87171">❌ 不是有效的搬家檔（type 欄位不符）</span>';
      crossWarn.style.display  = 'none';
      return;
    }
    _migrationPayload = json;

    // 呼叫 preview API 取得筆數統計
    const res  = await apiFetch('/api/migration/import/preview', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(json)
    });
    // fix18-10-hotfix29-C2：改用安全解析，避免後端／Proxy 回傳 HTML 錯誤頁
    // 時出現「Unexpected token '<'」，改顯示清楚的中文錯誤訊息。
    const prev = await parseMigrationApiResponse(res);
    if (!prev.success) throw new Error(prev.message || 'preview 失敗');
    _migrationPreviewData = prev;

    const s = prev.summary;
    previewSum.innerHTML = `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 12px;font-size:13px">
        <div>商品：<strong>${s.products}</strong> 筆</div>
        <div>分類：<strong>${s.categories}</strong> 筆</div>
        <div>訂單：<strong>${s.orders}</strong> 筆</div>
        <div>LINE預購：<strong>${s.preorders}</strong> 筆</div>
        <div>食材：<strong>${s.ingredients||0}</strong> 筆</div>
        <div>商品扣料公式：<strong>${s.product_ingredient_formulas||0}</strong> 筆</div>
        <div>食材異動紀錄：<strong>${s.ingredient_logs||0}</strong> 筆</div>
        <div>庫存變動紀錄：<strong>${s.inventory_logs||0}</strong> 筆</div>
        <div>折扣分類：<strong>${s.discount_categories}</strong> 筆</div>
        <div>折扣活動：<strong>${s.discount_campaigns}</strong> 筆</div>
        <div>分析群組：<strong>${s.product_analysis_groups}</strong> 筆</div>
        <div>群組成員：<strong>${s.product_analysis_group_items}</strong> 筆</div>
        <div>歷史別名：<strong>${s.product_analysis_group_aliases}</strong> 筆</div>
        <div>設定：<strong>${s.settings}</strong> 筆</div>
        <div>Analytics 事件：<strong>${s.analytics_events||0}</strong> 筆</div>
        <div>LINE 會員：<strong>${s.line_members||0}</strong> 筆</div>
        <div>會員歷程：<strong>${s.line_member_history||0}</strong> 筆</div>
        <div>Verify／登入事件：<strong>${s.verify_login_events||0}</strong> 筆</div>
        <div>來源歸因事件：<strong>${s.source_attribution_events||0}</strong> 筆</div>
        <div>Campaign 事件：<strong>${s.campaign_events||0}</strong> 筆</div>
        <div>Tracking metadata：<strong>${s.tracking_metadata_included ? '有' : '無'}</strong></div>
      </div>
      ${prev.legacy_no_analytics_crm ? `<div style="margin-top:8px;padding:8px;background:rgba(251,191,36,.1);border:1px solid rgba(251,191,36,.3);border-radius:6px;font-size:12px;color:#fbbf24">⚠️ 此備份檔未包含 Analytics／CRM 歷史資料（舊版搬家檔，仍可正常匯入）</div>` : ''}
      <div style="margin-top:8px;font-size:12px;color:var(--text-muted,#64748b)">
        備份店家：${escHtml(prev.store_name || prev.file_store_id || '—')} ／
        版本：${escHtml(prev.version||'—')} ／
        匯出時間：${escHtml((prev.exported_at||'').slice(0,19).replace('T',' '))}
      </div>
      <div style="margin-top:4px;font-size:12px;color:var(--text-muted,#64748b)">
        檔案大小：${(file.size/1024/1024).toFixed(2)}MB ／ 系統上限：${migCfg.uploadLimitMb}MB
      </div>`;

    // 跨店警告：顯示勾選框，預設不允許
    if (prev.cross_store) {
      crossWarn.style.display = 'block';
      crossWarn.innerHTML = `
        <div style="margin-bottom:8px">⚠️ 備份檔屬於店家 <strong>${escHtml(prev.file_store_id)}</strong>，
        目前店家是 <strong>${escHtml(prev.current_store_id)}</strong>。</div>
        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;color:#fca5a5">
          <input type="checkbox" id="migrationCrossStoreCheck" onchange="onCrossStoreCheckChanged(this)">
          我確認要跨店匯入（備份資料將寫入目前店家）
        </label>`;
      _migrationCrossAllowed = false;   // 重置，等使用者勾選
      if (importBtn) importBtn.style.display = 'none';  // 跨店時先隱藏匯入鈕
    } else {
      crossWarn.style.display = 'none';
      _migrationCrossAllowed = false;   // 同店，不需要特別旗標
    }

    previewBox.style.display = 'block';
    modeBox.style.display    = 'block';
    if (previewBtn) previewBtn.style.display = '';

    // 同店才直接顯示匯入鈕；跨店需等勾選
    if (!prev.cross_store) {
      if (importBtn) importBtn.style.display = '';
    }

  } catch(e) {
    previewBox.style.display = 'block';
    previewSum.innerHTML     = `<span style="color:#f87171">❌ ${escHtml(e.message)}</span>`;
    crossWarn.style.display  = 'none';
  }
}

// 跨店勾選變更
function onCrossStoreCheckChanged(checkbox) {
  _migrationCrossAllowed = checkbox.checked;
  const importBtn = document.getElementById('migrationImportBtn');
  if (importBtn) {
    importBtn.style.display = checkbox.checked ? '' : 'none';
  }
}

// ── E-3. 預覽（scroll to）─────────────────────────────────────────────
async function previewMigrationFile() {
  const el = document.getElementById('migrationPreviewBox');
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ── E-4. 確認匯入入口 ─────────────────────────────────────────────────
function confirmMigrationImport() {
  if (!_migrationPayload) { showToast('請先選擇備份檔', 'error'); return; }

  // 跨店：必須勾選才能繼續
  if (_migrationPreviewData && _migrationPreviewData.cross_store && !_migrationCrossAllowed) {
    showToast('跨店匯入：請先勾選確認跨店', 'error');
    return;
  }

  const mode = document.querySelector('input[name="migrationMode"]:checked')?.value || 'skip';
  if (mode === 'purge') {
    const inp = document.getElementById('migrationPurgeConfirmInput');
    if (inp) inp.value = '';
    showModal18('migrationPurgeConfirmModal');
  } else {
    executeMigrationImport();
  }
}

// ── E-5. 關閉二次確認 Modal ───────────────────────────────────────────
function closeMigrationPurgeConfirm() { hideModal18('migrationPurgeConfirmModal'); }

// ── E-6. 實際執行匯入（fix18-10-hotfix1：正確傳 allowCrossStoreImport）──
async function executeMigrationImport() {
  const mode = document.querySelector('input[name="migrationMode"]:checked')?.value || 'skip';

  // 清空模式二次確認
  if (mode === 'purge') {
    const val = (document.getElementById('migrationPurgeConfirmInput')?.value || '').trim();
    if (val !== '確認還原') {
      showToast('請輸入「確認還原」才能繼續', 'error');
      return;
    }
    closeMigrationPurgeConfirm();
  }

  const statusEl  = document.getElementById('migrationImportStatus');
  const importBtn = document.getElementById('migrationImportBtn');
  if (statusEl)  { statusEl.style.color = 'var(--text-secondary,#94a3b8)'; statusEl.textContent = '匯入中，請勿關閉頁面…'; }
  if (importBtn) { importBtn.disabled = true; importBtn.textContent = '匯入中…'; }

  // 跨店：只有使用者明確勾選後 _migrationCrossAllowed 才是 true
  // cross_store=true ≠ allowCrossStoreImport=true，不再混用
  const isCrossStore    = _migrationPreviewData ? _migrationPreviewData.cross_store : false;
  const allowCrossStore = isCrossStore ? _migrationCrossAllowed : false;

  try {
    const res = await apiFetch('/api/migration/import', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({
        payload:               _migrationPayload,
        mode:                  mode === 'purge' ? 'replace' : mode,
        allowCrossStoreImport: allowCrossStore
      })
    });
    // fix18-10-hotfix29-C2：改用安全解析，避免 HTML 錯誤頁造成
    // 「Unexpected token '<'」，且不影響下方既有的 cross_store 分流邏輯。
    const json = await parseMigrationApiResponse(res);

    if (json.success) {
      const r = json.results || {};
      const lines = [
        `商品：${r.products?.added||0}`,
        `分類：${r.categories?.added||0}`,
        `訂單：${r.orders?.added||0}`,
        `食材：${r.ingredients?.added||0}`,
        `扣料公式：${r.product_ingredient_formulas?.added||0}`,
        `折扣分類：${r.discount_categories?.added||0}`,
        `折扣活動：${r.discount_campaigns?.added||0}`,
        `分析群組：${r.analysis_groups?.added||0}`,
        `群組成員：${r.analysis_items?.added||0}`,
        `歷史別名：${r.analysis_aliases?.added||0}`,
        `設定：${r.settings?.added||0}`,
        `Analytics 事件：新增${r.analytics_events?.added||0}／跳過${r.analytics_events?.skipped||0}／失敗${r.analytics_events?.failed||0}`,
        `LINE 會員：新增${r.line_members?.added||0}／更新${r.line_members?.updated||0}／跳過${r.line_members?.skipped||0}／失敗${r.line_members?.failed||0}`,
        `會員歷程：新增${r.line_member_history?.added||0}／跳過${r.line_member_history?.skipped||0}／失敗${r.line_member_history?.failed||0}`,
        `Tracking metadata：${r.tracking_metadata?.included ? '已包含於備份檔' : '未包含'}`
      ].join('、') + '（各項筆數）';
      const skipFail = r.failed > 0 ? `｜失敗 ${r.failed} 筆` : '';
      if (statusEl) {
        statusEl.style.color = r.failed > 0 ? '#fbbf24' : '#4ade80';
        statusEl.innerHTML =
          `✅ 匯入完成（模式：${mode}）${skipFail}<br>` +
          `<small style="color:var(--text-muted,#64748b)">${lines}</small>` +
          (r.errors && r.errors.length
            ? `<br><small style="color:#f87171">錯誤：${r.errors.slice(0,3).map(e=>escHtml(e)).join(' / ')}</small>`
            : '');
      }
      showToast('搬家檔匯入完成', 'success');

    } else if (json.cross_store) {
      // 後端拒絕跨店
      if (statusEl) {
        statusEl.style.color = '#f87171';
        statusEl.textContent = `❌ 跨店匯入被拒：${json.message}`;
      }
      showToast('跨店匯入被拒，請勾選確認跨店', 'error');

    } else {
      if (statusEl) {
        statusEl.style.color = '#f87171';
        statusEl.textContent = `❌ 匯入失敗：${json.message}`;
      }
      showToast('匯入失敗：' + json.message, 'error');
    }

  } catch(e) {
    if (statusEl) { statusEl.style.color = '#f87171'; statusEl.textContent = `❌ ${e.message}`; }
    showToast('匯入失敗：' + e.message, 'error');
  }

  if (importBtn) { importBtn.disabled = false; importBtn.textContent = '✅ 確認匯入'; }
}

// ── 全域匯出（fix18-10-hotfix1）──────────────────────────────────────
(function exportMigration18Globals() {
  const fns = {
    openOrderExportModal, closeOrderExportModal, doOrderExport,
    openOrderImportModal, closeOrderImportModal, onOrderImportFileSelected, doOrderImport,
    openPreorderExportModal, closePreorderExportModal, doPreorderExport,
    openPreorderImportModal, closePreorderImportModal, onPreorderImportFileSelected, doPreorderImport,
    exportMigrationFile, onMigrationFileSelected, previewMigrationFile,
    confirmMigrationImport, closeMigrationPurgeConfirm, executeMigrationImport,
    onCrossStoreCheckChanged
  };
  Object.assign(window, fns);
})();

// fix18-10-hotfix1 end

// ═══════════════════════════════════════════════════════════════════════════
// 🚐 快閃取餐管理 (H1.4.12 Phase 3C)
// ═══════════════════════════════════════════════════════════════════════════
(function () {
  'use strict';

  const PPA = {
    enabled: null,           // popup_pickup_enabled，null=尚未載入
    tab: 'campaigns',
    campaigns: [],
    locations: [],
    sessions: [],             // Sessions tab 自己的（可能已套篩選）清單，只給 Sessions tab 用
    joinSessions: [],         // 給活動/地點的 client-side join 用，永遠是「未套篩選」的清單
    joinSessionsLoaded: false,
    joinSessionsError: false,
    joinSessionsTruncated: false,
    products: [],
    productsLoaded: false,
    editingSessionScope: 'all_takeout',
    selectedProducts: {},    // { [product_id]: {enabled, quota_qty} }
    controllers: {},         // { [key]: AbortController }
    epoch: 0,                // 每次 ppaInit()/ppaCleanup() 遞增；async continuation 執行前
    sessionFormEpoch: 0,     // 每次開場次編輯表單遞增，防止關掉的表單的歷史商品 lookup 寫進新表單
    historicalProductInfo: {}, // { [product_id]: {name, enabled} }，ppaCleanup() 時清空（店家隔離）
                              // 必須核對仍是同一個 epoch，否則代表使用者已經離開這個頁面／
                              // window 已經關閉，不可再對 DOM 做任何操作（H1.4.12 Phase 3C
                              // corrective audit：post-summary stale-window crash 根因修正）。
    gen: { campaigns: 0, locations: 0, sessions: 0, links: 0 },
    rendered: {},             // R53：各表格是否已成功顯示過（之後的更新一律靜默）
  };
  window._PPA = PPA;

  function ppaAbort(key) {
    if (PPA.controllers[key]) { try { PPA.controllers[key].abort(); } catch (e) {} PPA.controllers[key] = null; }
  }
  function ppaController(key) {
    ppaAbort(key);
    const c = new AbortController();
    PPA.controllers[key] = c;
    return c;
  }

  window.ppaInitNav = function ppaInitNav() {
    const has = typeof hasFeature === 'function' && hasFeature('line_order');
    const btn = document.getElementById('nav-btn-popup_pickup');
    if (btn) btn.style.display = has ? '' : 'none';
  };

  window.ppaCleanup = function ppaCleanup() {
    PPA.epoch++;
    PPA.sessionFormEpoch++; // 離開頁面等同「表單也關了」，任何還在飛的 lookup 都該視為過期
    PPA.historicalProductInfo = {}; // 店家隔離：不沿用前一次登入／前一個店家的歷史商品名稱快取
    PPA.rendered = {};
    Object.keys(PPA.controllers).forEach(ppaAbort);
  };

  window.ppaInit = async function ppaInit() {
    const myEpoch = ++PPA.epoch;
    const errBox = document.getElementById('ppa-load-error');
    if (errBox) errBox.style.display = 'none';
    await ppaLoadSettingsGate(myEpoch);
    if (myEpoch !== PPA.epoch) return; // 這段 await 期間使用者已經離開頁面（或又重新進入了一次）
    ppaSwitchTab(PPA.tab || 'campaigns');
  };

  window.ppaRetryLoad = function ppaRetryLoad() { ppaInit(); };

  async function ppaLoadSettingsGate(myEpoch) {
    try {
      const c = ppaController('settings');
      const res = await apiFetch('/api/settings', { signal: c.signal });
      const json = await res.json();
      if (myEpoch !== PPA.epoch) return; // 離頁後才回來的 response，不得再寫 DOM
      if (!json.success) throw new Error(json.message || '載入設定失敗');
      PPA.enabled = json.data && (json.data.popup_pickup_enabled === '1' || json.data.popup_pickup_enabled === 1 || json.data.popup_pickup_enabled === true);
      const banner = document.getElementById('ppa-disabled-banner');
      if (banner) banner.style.display = PPA.enabled ? 'none' : '';
    } catch (e) {
      if (e.name === 'AbortError') return;
      if (myEpoch !== PPA.epoch) return;
      ppaShowLoadError('讀取快閃取餐設定失敗：' + e.message);
    }
  }

  function ppaShowLoadError(msg) {
    const box = document.getElementById('ppa-load-error');
    const m = document.getElementById('ppa-load-error-msg');
    if (m) m.textContent = msg;
    if (box) box.style.display = '';
  }

  window.ppaGoToSettingsToggle = function ppaGoToSettingsToggle() {
    showPage('settings');
    if (typeof switchSettingsTab === 'function') switchSettingsTab('line_entry');
    setTimeout(() => {
      const card = document.getElementById('ppaEnabledCard');
      if (!card) return;
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      card.style.outline = '2px solid var(--g,#06C755)';
      card.style.outlineOffset = '2px';
      setTimeout(() => { card.style.outline = ''; card.style.outlineOffset = ''; }, 2000);
      const btn = document.getElementById('ppaEnabledToggleBtn');
      if (btn) btn.focus();
    }, 150); // 等 switchSettingsTab 的頁籤切換與 loadLineEntryPage() 資料渲染完成
  };

  // ── Tab 切換 ─────────────────────────────────────────────────────────
  window.ppaSwitchTab = function ppaSwitchTab(tab) {
    PPA.tab = tab;
    ['campaigns', 'locations', 'sessions', 'sales', 'payments', 'links'].forEach((t) => {
      const panel = document.getElementById('ppa-panel-' + t);
      const btn = document.getElementById('ppa-tabbtn-' + t);
      if (panel) panel.style.display = (t === tab) ? '' : 'none';
      if (btn) btn.classList.toggle('active', t === tab);
    });
    if (tab === 'payments') ppaLoadPayments();
    // R53：切換分頁一律重新取得最新資料；已有內容時靜默更新（不清空表格、不閃「載入中」）。
    if (tab === 'campaigns') ppaLoadCampaigns({ silent: true });
    if (tab === 'locations') ppaLoadLocations({ silent: true });
    if (tab === 'sessions') { ppaEnsureCampaignFilterOptions(); ppaLoadSessions({ silent: true }); }
    if (tab === 'links') ppaLoadLinksTab();
    if (tab === 'sales') ppaSalesInit();
  };

  // ── R53：後台即時同步 ────────────────────────────────────────────────
  // 根因（R53 Reality Audit）：活動／場次寫入成功後只重抓「目前分頁自己的清單」，
  // 「公開連結／測試」與活動／地點的場次統計共用的 PPA.campaigns／PPA.joinSessions
  // 只在第一次載入時抓取（joinSessionsLoaded 之後不再更新），因此要按 F5 才看到新資料。
  // 修正：任何活動／地點／場次寫入「API 成功後」一律呼叫 ppaAfterMutation()，
  // 靜默重抓共用資料（不顯示「載入中」、不清空表格、不整頁 reload），再重繪目前分頁；
  // 「公開連結／測試」每次進入都重新取得最新資料。
  async function ppaAfterMutation() {
    const myEpoch = PPA.epoch;
    // R54.3：商品販售管理的場次清單也一律同時重抓（不論目前分頁），確保活動歸屬變更後各分頁同一份最新資料。
    const jobs = [ppaLoadCampaigns({ silent: true }), ppaSalesLoadSessionList()];
    if (PPA.tab === 'sessions') jobs.push(ppaLoadSessions({ silent: true }));
    if (PPA.tab === 'locations') jobs.push(ppaLoadLocations({ silent: true }));
    await Promise.all(jobs);
    if (myEpoch !== PPA.epoch) return;
    if (PPA.tab === 'links') ppaRenderLinksTab();
    if (PPA.tab === 'sales') ppaSalesRefreshSelectors();
  }
  PPA.afterMutation = ppaAfterMutation;
  // 同一按鈕／同一資源的寫入在 API 回應前不重複送出（防快速連點）。
  PPA.inflight = {};
  function ppaOnce(key, fn) {
    if (PPA.inflight[key]) return Promise.resolve(false);
    PPA.inflight[key] = true;
    return Promise.resolve().then(fn).finally(() => { delete PPA.inflight[key]; });
  }

  // ── 小工具 ───────────────────────────────────────────────────────────
  function ppaTd(text) {
    const td = document.createElement('td');
    td.textContent = (text === null || text === undefined) ? '' : String(text);
    return td;
  }
  function ppaBtn(label, onClick, opts) {
    opts = opts || {};
    const b = document.createElement('button');
    b.textContent = label;
    b.className = opts.cls || 'btn-secondary';
    b.style.marginRight = '6px';
    b.style.fontSize = '12px';
    b.style.padding = '4px 8px';
    if (opts.disabled) { b.disabled = true; }
    b.addEventListener('click', onClick);
    return b;
  }
  function ppaFmtDT(s) {
    if (!s) return '';
    return String(s).replace('T', ' ').replace(/\+08:00$/, '');
  }
  const PPA_STATUS_LABEL = { draft: '草稿', published: '已發布', paused: '已暫停', cancelled: '已取消', archived: '已封存', ended: '已結束' };
  const PPA_EFFECTIVE_LABEL = { scheduled: '尚未開放下單', ordering_open: '下單中', ordering_closed: '下單已截止（取貨前）', pickup_active: '取貨中', ended: '已結束' };

  // ═══════════════════════════════════════════════════════════════════
  // 活動 Campaigns
  // ═══════════════════════════════════════════════════════════════════
  async function ppaLoadJoinSessions() {
    try {
      const c = ppaController('joinSessions');
      const res = await apiFetch('/api/popup-pickup/sessions?limit=100', { signal: c.signal });
      const json = await res.json();
      if (!json.success) throw new Error(json.message || '載入失敗');
      PPA.joinSessions = json.data || [];
      PPA.joinSessionsLoaded = true;
      PPA.joinSessionsError = false;
      PPA.joinSessionsTruncated = PPA.joinSessions.length >= 100;
    } catch (e) {
      if (e.name === 'AbortError') return;
      PPA.joinSessionsError = true;
    }
  }

  window.ppaLoadCampaigns = async function ppaLoadCampaigns(opts) {
    const myGen = ++PPA.gen.campaigns;
    const tbody = document.getElementById('ppa-campaigns-tbody');
    const silent = !!(opts && opts.silent) && !!PPA.rendered.campaigns;
    if (tbody && !silent) tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:40px;color:var(--text-muted,#64748b)">載入中…</td></tr>';
    try {
      const c = ppaController('campaigns');
      const [res] = await Promise.all([
        apiFetch('/api/popup-pickup/campaigns', { signal: c.signal }),
        // campaigns API 本身沒有 session_count 欄位；用專用、永遠「未篩選」的
        // joinSessions 快取做明確 client-side join，不受 Sessions tab 篩選影響，
        // 也不在前端憑空生成假數字。
        ppaLoadJoinSessions(),
      ]);
      const json = await res.json();
      if (myGen !== PPA.gen.campaigns) return; // stale
      if (!json.success) throw new Error(json.message || '載入失敗');
      PPA.campaigns = json.data || [];
      ppaRenderCampaigns();
      PPA.rendered.campaigns = true;
      ppaEnsureCampaignFilterOptions();
    } catch (e) {
      if (e.name === 'AbortError' || myGen !== PPA.gen.campaigns) return;
      if (silent) { showToast('重新整理活動清單失敗：' + e.message, 'error'); return; }
      if (tbody) tbody.innerHTML = '';
      if (tbody) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 6; td.style.cssText = 'text-align:center;padding:24px;color:#ff9a9a';
        td.textContent = '載入失敗：' + e.message + '（點此重試）';
        td.style.cursor = 'pointer';
        td.addEventListener('click', ppaLoadCampaigns);
        tr.appendChild(td); tbody.appendChild(tr);
      }
    }
  };

  function ppaRenderCampaigns() {
    const tbody = document.getElementById('ppa-campaigns-tbody');
    if (!tbody) return;
    tbody.innerHTML = '';
    if (PPA.campaigns.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 6; td.style.cssText = 'text-align:center;padding:40px;color:var(--text-muted,#64748b)';
      td.textContent = '目前沒有任何快閃活動';
      tr.appendChild(td); tbody.appendChild(tr);
      return;
    }
    PPA.campaigns.forEach((c) => {
      const tr = document.createElement('tr');
      const nameTd = document.createElement('td');
      const nameWrap = document.createElement('div');
      nameWrap.textContent = c.name;
      nameWrap.style.fontWeight = '600';
      nameTd.appendChild(nameWrap);
      if (c.status === 'draft') {
        const hint = document.createElement('div');
        hint.textContent = '草稿活動不會出現在顧客公開頁';
        hint.style.cssText = 'font-size:11px;color:#ffd76a;margin-top:2px';
        nameTd.appendChild(hint);
      }
      tr.appendChild(nameTd);
      tr.appendChild(ppaTd(PPA_STATUS_LABEL[c.status] || c.status));
      tr.appendChild(ppaTd(c.public_code));
      let sessCountLabel;
      if (PPA.joinSessionsError) {
        sessCountLabel = '無法取得';
      } else if (!PPA.joinSessionsLoaded) {
        sessCountLabel = '載入中…';
      } else {
        const sessCount = PPA.joinSessions.filter((s) => s.campaign_id === c.id).length;
        sessCountLabel = PPA.joinSessionsTruncated ? `至少 ${sessCount}（依已載入場次清單計算，可能有更多）` : String(sessCount);
      }
      tr.appendChild(ppaTd(sessCountLabel));
      tr.appendChild(ppaTd(ppaFmtDT(c.updated_at || c.created_at)));

      const opTd = document.createElement('td');
      const editBtn = ppaBtn('編輯', () => ppaOpenCampaignForm(c.id), { disabled: c.status === 'archived' });
      if (c.status === 'archived') editBtn.title = '已封存活動不可編輯（archived immutable）';
      opTd.appendChild(editBtn);
      if (c.status === 'draft' || c.status === 'paused') {
        opTd.appendChild(ppaBtn('發布', () => ppaCampaignSetStatus(c.id, 'published'), { cls: 'btn-primary' }));
      }
      if (c.status === 'published') {
        opTd.appendChild(ppaBtn('暫停', () => ppaCampaignSetStatus(c.id, 'paused')));
      }
      if (c.status !== 'archived') {
        opTd.appendChild(ppaBtn('封存', () => ppaCampaignSetStatus(c.id, 'archived')));
      }
      if (c.status !== 'archived') {
        opTd.appendChild(ppaBtn('刪除', () => ppaDeleteCampaign(c.id), { cls: 'btn-danger' }));
      }
      tr.appendChild(opTd);
      tbody.appendChild(tr);
    });
  }

  window.ppaOpenCampaignForm = function ppaOpenCampaignForm(id) {
    const c = id ? PPA.campaigns.find((x) => x.id === id) : null;
    document.getElementById('ppa-campaign-id').value = c ? c.id : '';
    document.getElementById('ppa-campaign-name').value = c ? c.name : '';
    document.getElementById('ppa-campaign-desc').value = c ? (c.description || '') : '';
    document.getElementById('ppa-campaign-status').value = c ? c.status : 'draft';
    document.getElementById('ppa-campaign-modal-title').textContent = c ? '🎪 編輯活動' : '🎪 新增活動';
    document.getElementById('ppa-campaign-name-err').style.display = 'none';
    ppaOnCampaignStatusHint();
    document.getElementById('ppa-campaign-status').onchange = ppaOnCampaignStatusHint;
    ppaCampaignPayReset(c ? c.id : null);
    showModal18('ppa-modal-campaign');
  };

  // ── R50：活動付款設定（沿用快閃預設／自訂）────────────────────────────
  // 只有使用者實際變更過（dirty）才會在活動儲存成功後另外 PUT，未變更時活動
  // 儲存流程與 R49 完全相同（不多送任何寫入請求）。
  PPA.campPay = { campaignId: null, dirty: false, usable: [], loaded: false, mode: 'inherit', methods: [] };
  const PPA_PAY_LABELS = { cash: '現金', linepay: 'LINE Pay', transfer: '轉帳', credit_card: '信用卡', platform: '平台付款' };
  function ppaCampaignPayRenderMethods() {
    const box = document.getElementById('ppa-campaign-paymethods');
    const hint = document.getElementById('ppa-campaign-payhint');
    const custom = document.getElementById('ppa-campaign-paymode-custom');
    if (!box || !hint || !custom) return;
    box.textContent = '';
    box.style.display = custom.checked ? '' : 'none';
    if (!PPA.campPay.loaded) { hint.textContent = custom.checked ? '讀取快閃付款設定中…' : ''; return; }
    if (!PPA.campPay.usable.length) {
      hint.textContent = '尚未在「💳 付款方式管理」儲存可用的快閃付款方式，目前只能沿用預設。';
      if (custom.checked) { custom.checked = false; document.getElementById('ppa-campaign-paymode-inherit').checked = true; box.style.display = 'none'; }
      return;
    }
    hint.textContent = custom.checked ? '只能選擇快閃預設中已啟用且可用的付款方式。' : '';
    PPA.campPay.usable.forEach((code) => {
      const lab = document.createElement('label');
      lab.style.display = 'inline-block'; lab.style.marginRight = '12px';
      const cb = document.createElement('input');
      cb.type = 'checkbox'; cb.value = code; cb.className = 'ppa-campaign-paymethod';
      cb.checked = PPA.campPay.methods.includes(code);
      cb.addEventListener('change', () => {
        PPA.campPay.dirty = true;
        PPA.campPay.methods = [...document.querySelectorAll('#ppa-campaign-paymethods .ppa-campaign-paymethod')].filter((x) => x.checked).map((x) => x.value);
      });
      lab.appendChild(cb);
      lab.appendChild(document.createTextNode(' ' + (PPA_PAY_LABELS[code] || code)));
      box.appendChild(lab);
    });
  }
  async function ppaCampaignPayLoad(campaignId) {
    try {
      const url = campaignId ? `/api/popup-pickup/campaigns/${encodeURIComponent(campaignId)}/payment-settings` : '/api/popup-pickup/payment-settings';
      const res = await apiFetch(url);
      const json = await res.json();
      if (!json.success || PPA.campPay.campaignId !== campaignId) return;
      const d = json.data || {};
      PPA.campPay.usable = Array.isArray(d.store_usable) ? d.store_usable : [];
      if (campaignId && !PPA.campPay.dirty) {
        PPA.campPay.mode = d.mode === 'custom' ? 'custom' : 'inherit';
        PPA.campPay.methods = Array.isArray(d.methods) ? d.methods.slice() : [];
        document.getElementById('ppa-campaign-paymode-custom').checked = PPA.campPay.mode === 'custom';
        document.getElementById('ppa-campaign-paymode-inherit').checked = PPA.campPay.mode !== 'custom';
      }
      PPA.campPay.loaded = true;
      ppaCampaignPayRenderMethods();
    } catch (e) { /* 付款設定讀取失敗不影響活動本身的編輯與儲存 */ }
  }
  function ppaCampaignPayReset(campaignId) {
    PPA.campPay = { campaignId, dirty: false, usable: [], loaded: false, mode: 'inherit', methods: [] };
    const inh = document.getElementById('ppa-campaign-paymode-inherit');
    const cus = document.getElementById('ppa-campaign-paymode-custom');
    if (!inh || !cus) return;
    inh.checked = true; cus.checked = false;
    inh.onchange = () => { PPA.campPay.dirty = true; ppaCampaignPayRenderMethods(); };
    cus.onchange = () => { PPA.campPay.dirty = true; ppaCampaignPayRenderMethods(); if (!PPA.campPay.loaded) ppaCampaignPayLoad(PPA.campPay.campaignId); };
    ppaCampaignPayRenderMethods();
    if (campaignId) ppaCampaignPayLoad(campaignId);
  }
  async function ppaCampaignPaySave(campaignId) {
    if (!PPA.campPay.dirty || !campaignId) return true;
    const custom = document.getElementById('ppa-campaign-paymode-custom').checked;
    const body = custom ? { mode: 'custom', methods: PPA.campPay.methods } : { mode: 'inherit' };
    try {
      const res = await apiFetch(`/api/popup-pickup/campaigns/${encodeURIComponent(campaignId)}/payment-settings`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!json.success) { showToast('活動已儲存，但付款設定未儲存：' + (json.message || '失敗'), 'error'); return false; }
      return true;
    } catch (e) { showToast('活動已儲存，但付款設定未儲存（網路錯誤）', 'error'); return false; }
  }

  // ── R50：💳 快閃付款方式管理 tab ─────────────────────────────────────
  PPA.pay = { data: null, saving: false };
  async function ppaLoadPayments() {
    const status = document.getElementById('ppa-pay-status');
    try {
      const res = await apiFetch('/api/popup-pickup/payment-settings');
      const json = await res.json();
      if (!json.success) throw new Error(json.message || '載入失敗');
      PPA.pay.data = json.data;
      ppaRenderPayments();
    } catch (e) {
      if (status) status.textContent = '載入快閃付款設定失敗：' + e.message;
    }
    ppaLoadPaymentDiagnostics();
  }
  window.ppaLoadPayments = ppaLoadPayments;
  // R51：金流連線診斷——只顯示「是否已設定」、模式與網址網域；任何金鑰／秘密都不會出現在回應中。
  async function ppaLoadPaymentDiagnostics() {
    const box = document.getElementById('ppa-pay-diag-body');
    if (!box) return;
    try {
      const res = await apiFetch('/api/popup-pickup/payment-diagnostics');
      const json = await res.json();
      if (!json.success) throw new Error(json.message || '載入失敗');
      ppaRenderPaymentDiagnostics(json.data);
    } catch (e) { box.textContent = '無法取得金流診斷：' + e.message; }
  }
  function ppaRenderPaymentDiagnostics(d) {
    const box = document.getElementById('ppa-pay-diag-body');
    if (!box || !d) return;
    box.textContent = '';
    const line = (ok, text, warn) => {
      const div = document.createElement('div');
      div.className = 'ppa-pay-diag-line';
      div.setAttribute('data-state', ok ? 'ok' : (warn ? 'warn' : 'bad'));
      div.style.cssText = 'padding:2px 0;color:' + (ok ? 'var(--text-primary,#e2e8f0)' : (warn ? '#fbbf24' : '#ff9a9a'));
      div.textContent = (ok ? '✅ ' : '⚠️ ') + text;
      box.appendChild(div);
    };
    const lp = d.linepay || {};
    const providerOk = lp.active && lp.has_channel_id && lp.has_channel_secret;
    line(providerOk, providerOk ? `LINE Pay provider 已設定（${lp.mode === 'live' ? '正式模式' : '測試模式'}，沿用「系統設定 → 金流 API」）` : 'LINE Pay provider 尚未完成設定：請到「系統設定 → 金流 API」啟用並填入 Channel ID／Channel Secret');
    if (providerOk && !lp.ready && lp.reason) line(false, lp.reason);
    const app = d.app || {};
    const envName = String(app.signing_secret_env || '');
    line(true, '快閃付款回呼驗證：每筆付款一次性簽章（不依賴應用程式簽章秘密）');
    line(!!app.signing_secret_configured, app.signing_secret_configured ? `應用程式簽章秘密 ${envName} 已設定` : `應用程式簽章秘密 ${envName} 尚未設定：系統登入目前使用內建預設值，請在部署環境設定並持久保存（不影響快閃付款）`, true);
    // R52：PUBLIC_BASE_URL 精確狀態與可執行的設定步驟（只顯示公開網址，永不顯示任何秘密）。
    const baseOk = app.public_base_state === 'ok' && (lp.mode !== 'live' || app.public_base_https);
    if (app.public_base_state === 'ok') {
      line(baseOk, baseOk ? `公開網址（${app.public_base_source}）：${app.public_base_value}` : `${app.public_base_source}=${app.public_base_value} 不是 https，正式模式無法使用 LINE Pay`);
    } else if (app.public_base_state === 'invalid') {
      line(false, `${app.public_base_source} 格式不正確：必須是 https://網域（不含路徑與結尾斜線）`);
    } else {
      line(false, lp.mode === 'live' ? '伺服器尚未設定 PUBLIC_BASE_URL：正式模式的快閃 LINE Pay 因此停用（fail closed）' : '尚未設定 PUBLIC_BASE_URL：測試模式暫以目前網域推導回呼網址；正式模式必須設定', lp.mode !== 'live');
    }
    if (!baseOk || app.public_base_state !== 'ok') {
      const steps = document.createElement('ol');
      steps.className = 'ppa-pay-diag-steps';
      steps.style.cssText = 'margin:4px 0 6px 20px;padding:0;font-size:13px;color:var(--text-primary,#e2e8f0)';
      [`在 Zeabur 服務的「環境變數」新增：${app.suggested_env_line || 'PUBLIC_BASE_URL=https://<目前對外網域>'}`,
        '重新啟動（或重新部署）服務，讓環境變數生效',
        '回到本頁重新整理，確認上方顯示「公開網址」為 ✅，再於下方啟用 LINE Pay 並儲存'].forEach((t) => {
        const li = document.createElement('li'); li.textContent = t; steps.appendChild(li);
      });
      box.appendChild(steps);
    }
    const u = d.urls || {};
    if (u.derived_base) line(true, '系統推導的建議回呼網址：' + u.suggested_line_callback + '（快閃：' + u.suggested_popup_confirm + '）');
    [['Callback URL', u.provider_callback], ['Webhook URL', u.provider_webhook]].forEach(([label, info]) => {
      if (!info || !info.url) return;
      const stale = info.legacy_domain || info.mismatch;
      line(!stale, stale ? `金流 API 內的 ${label} 指向 ${info.host}，與目前網域不一致——回呼網址可能已過期（系統不會自動修改，請 owner 確認後於「金流 API」更新）` : `金流 API 內的 ${label}：${info.url}`, true);
    });
    if (u.provider_urls_used_for_requests === false) {
      const note = document.createElement('div');
      note.style.cssText = 'padding-top:4px;font-size:12px;color:var(--text-secondary,#94a3b8)';
      note.textContent = '說明：LINE Pay 付款的導回網址由系統每次依公開網址產生（快閃：/api/line-orders/popup-payment/linepay-confirm 與 /api/line-orders/popup-payment/linepay-cancel，不需在 LINE Pay 商家後台登錄）；「金流 API」內儲存的 Callback／Webhook 欄位目前只作為顯示與 LINE Pay 商家後台核對用。';
      box.appendChild(note);
    }
  }
  function ppaRenderPayments() {
    const d = PPA.pay.data; if (!d) return;
    const status = document.getElementById('ppa-pay-status');
    status.textContent = d.configured
      ? ('快閃付款設定已啟用：目前可用 ' + (d.store_usable.length ? d.store_usable.map((c) => PPA_PAY_LABELS[c] || c).join('、') : '（無）'))
      : '尚未儲存快閃付款設定：快閃訂單目前沿用既有（R48）付款判斷。儲存後即改為快閃獨立規則。';
    const tb = document.getElementById('ppa-pay-methods-tbody'); tb.textContent = '';
    d.methods.forEach((m) => {
      const tr = document.createElement('tr'); tr.setAttribute('data-pay-code', m.code);
      tr.appendChild(ppaTd(m.label + (m.online ? '（線上）' : '')));
      const tdE = document.createElement('td');
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.className = 'ppa-pay-enabled'; cb.checked = !!m.enabled;
      cb.setAttribute('aria-label', '啟用 ' + m.label);
      // R51：轉帳／平台付款的可用性取決於「顧客看到的說明」，填寫後即可勾選（伺服器儲存時再驗證）；
      // 需要金流 adapter 的方式（信用卡、未設定的 LINE Pay）未就緒時維持不可勾選。
      if (!m.ready && !m.enabled && !(m.code === 'transfer' || m.code === 'platform')) cb.disabled = true;
      tdE.appendChild(cb); tr.appendChild(tdE);
      const tdR = document.createElement('td');
      tdR.textContent = m.ready ? '✅ 可用' : ('⚠️ 尚未完成金流設定：' + (m.reason || ''));
      tr.appendChild(tdR);
      const tdD = document.createElement('td');
      const inp = document.createElement('input'); inp.type = 'text'; inp.maxLength = 200; inp.className = 'ppa-pay-desc'; inp.value = m.description || '';
      inp.setAttribute('aria-label', m.label + ' 顧客說明');
      inp.style.width = '100%';
      tdD.appendChild(inp); tr.appendChild(tdD);
      tb.appendChild(tr);
    });
    const s = d.settings || {};
    document.getElementById('ppa-pay-customer-choice').checked = s.customer_choice !== false;
    document.getElementById('ppa-pay-online-only').checked = !!s.online_only;
    document.getElementById('ppa-pay-fallback').checked = !!s.allow_fallback_cash;
    document.getElementById('ppa-pay-expire-release').checked = s.expire_cancel_release !== false;
    const t = document.getElementById('ppa-pay-timeout'); t.value = String(s.timeout_minutes || 15);
    t.min = String(d.limits.timeout_min); t.max = String(d.limits.timeout_max);
    const sel = document.getElementById('ppa-pay-default'); sel.textContent = '';
    d.methods.forEach((m) => { const o = document.createElement('option'); o.value = m.code; o.textContent = m.label; if (m.code === s.default_method) o.selected = true; sel.appendChild(o); });
    const ct = document.getElementById('ppa-pay-campaigns-tbody'); ct.textContent = '';
    if (!d.campaigns.length) { const tr = document.createElement('tr'); const td = ppaTd('尚無活動'); td.colSpan = 4; tr.appendChild(td); ct.appendChild(tr); }
    d.campaigns.forEach((c) => {
      const tr = document.createElement('tr');
      tr.appendChild(ppaTd(c.name)); tr.appendChild(ppaTd(c.status));
      tr.appendChild(ppaTd(c.mode === 'custom' ? '自訂付款方式' : '沿用快閃預設'));
      tr.appendChild(ppaTd(c.effective === null ? '（未設定快閃付款）' : (c.effective.length ? c.effective.map((x) => PPA_PAY_LABELS[x] || x).join('、') : '⚠️ 無可用付款方式，無法接單')));
      ct.appendChild(tr);
    });
  }
  window.ppaSavePayments = async function ppaSavePayments() {
    if (PPA.pay.saving || !PPA.pay.data) return;
    const msg = document.getElementById('ppa-pay-msg');
    const methods = {};
    document.querySelectorAll('#ppa-pay-methods-tbody tr[data-pay-code]').forEach((tr) => {
      methods[tr.getAttribute('data-pay-code')] = { enabled: tr.querySelector('.ppa-pay-enabled').checked, description: tr.querySelector('.ppa-pay-desc').value };
    });
    const body = {
      methods,
      customer_choice: document.getElementById('ppa-pay-customer-choice').checked,
      online_only: document.getElementById('ppa-pay-online-only').checked,
      default_method: document.getElementById('ppa-pay-default').value,
      timeout_minutes: parseInt(document.getElementById('ppa-pay-timeout').value, 10),
      allow_fallback_cash: document.getElementById('ppa-pay-fallback').checked,
      expire_cancel_release: document.getElementById('ppa-pay-expire-release').checked,
    };
    const btn = document.getElementById('ppa-pay-save-btn');
    PPA.pay.saving = true; btn.disabled = true; msg.textContent = '儲存中…';
    try {
      const res = await apiFetch('/api/popup-pickup/payment-settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const json = await res.json();
      if (!json.success) { msg.textContent = '未儲存：' + (json.message || '失敗'); return; }
      PPA.pay.data = json.data; ppaRenderPayments(); msg.textContent = '已儲存快閃付款設定';
    } catch (e) { msg.textContent = '網路錯誤：' + e.message; }
    finally { PPA.pay.saving = false; btn.disabled = false; }
  };
  function ppaOnCampaignStatusHint() {
    const s = document.getElementById('ppa-campaign-status').value;
    document.getElementById('ppa-campaign-draft-hint').style.display = (s === 'draft') ? '' : 'none';
  }
  window.ppaCloseCampaignForm = function ppaCloseCampaignForm() { hideModal18('ppa-modal-campaign'); };

  let ppaCampaignSaving = false;
  window.ppaSaveCampaign = async function ppaSaveCampaign() {
    if (ppaCampaignSaving) return;
    const id = document.getElementById('ppa-campaign-id').value;
    const name = document.getElementById('ppa-campaign-name').value.trim();
    const errEl = document.getElementById('ppa-campaign-name-err');
    if (!name) { errEl.textContent = '活動名稱必填'; errEl.style.display = ''; return; }
    errEl.style.display = 'none';
    const body = {
      name,
      description: document.getElementById('ppa-campaign-desc').value,
      status: document.getElementById('ppa-campaign-status').value,
    };
    const btn = document.getElementById('ppa-campaign-save-btn');
    ppaCampaignSaving = true; btn.disabled = true; btn.textContent = '儲存中…';
    try {
      const res = await apiFetch(id ? `/api/popup-pickup/campaigns/${encodeURIComponent(id)}` : '/api/popup-pickup/campaigns', {
        method: id ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!json.success) { showToast(json.message || '儲存失敗', 'error'); return; }
      if (PPA.campPay && PPA.campPay.dirty) await ppaCampaignPaySave(id || (json.data && json.data.id));
      showToast('已儲存', 'success');
      ppaCloseCampaignForm();
      ppaAfterMutation();
    } catch (e) {
      showToast('網路錯誤：' + e.message, 'error');
    } finally {
      ppaCampaignSaving = false; btn.disabled = false; btn.textContent = '儲存';
    }
  };

  window.ppaCampaignSetStatus = function ppaCampaignSetStatus(id, status) {
    return ppaOnce('campaign-status:' + id, () => ppaCampaignSetStatusNow(id, status));
  };
  async function ppaCampaignSetStatusNow(id, status) {
    try {
      const res = await apiFetch(`/api/popup-pickup/campaigns/${encodeURIComponent(id)}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }),
      });
      const json = await res.json();
      if (!json.success) { showToast(json.message || '更新失敗', 'error'); return; }
      showToast('已更新狀態', 'success');
      await ppaAfterMutation();
    } catch (e) { showToast('網路錯誤：' + e.message, 'error'); }
  }

  window.ppaDeleteCampaign = async function ppaDeleteCampaign(id) {
    const c = PPA.campaigns.find((x) => x.id === id);
    if (!c) return;
    if (!confirm(`確定要刪除活動「${c.name}」嗎？此動作無法復原。`)) return;
    try {
      const res = await apiFetch(`/api/popup-pickup/campaigns/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const json = await res.json();
      if (!json.success) {
        // 後端因已有場次拒絕刪除時，顯示後端真實訊息，不假裝成功
        showToast(json.message || '刪除失敗', 'error');
        return;
      }
      showToast('已刪除', 'success');
      ppaAfterMutation();
    } catch (e) { showToast('網路錯誤：' + e.message, 'error'); }
  };

  function ppaEnsureCampaignFilterOptions() {
    const sel = document.getElementById('ppa-session-filter-campaign');
    if (!sel) return;
    const cur = sel.value;
    sel.innerHTML = '<option value="">全部活動</option>';
    PPA.campaigns.forEach((c) => {
      const o = document.createElement('option');
      o.value = c.id; o.textContent = c.name;
      sel.appendChild(o);
    });
    sel.value = cur;
    // 同步場次/批次 modal 的活動下拉
    [document.getElementById('ppa-session-campaign'), document.getElementById('ppa-batch-campaign')].forEach((s) => {
      if (!s) return;
      const v = s.value;
      s.innerHTML = '';
      PPA.campaigns.filter((c) => c.status !== 'archived').forEach((c) => {
        const o = document.createElement('option');
        o.value = c.id; o.textContent = c.name + (c.status === 'draft' ? '（草稿）' : '');
        s.appendChild(o);
      });
      // R54.3：編輯中場次的所屬活動若不在可選清單（已封存），保留「僅顯示原資料」選項，
      // 不得落到第一個活動或空白。
      if (s.id === 'ppa-session-campaign' && PPA.editingSessionCampaignId && PPA.editingSessionCampaignId === v) ppaEnsureSessionCampaignOption(s, v);
      if (v) s.value = v;
    });
  }
  function ppaEnsureSessionCampaignOption(sel, campaignId) {
    if (!campaignId || Array.from(sel.options).some((o) => o.value === String(campaignId))) return;
    const c = PPA.campaigns.find((x) => x.id === campaignId);
    const opt = document.createElement('option');
    opt.value = campaignId;
    opt.textContent = (c ? c.name : '（找不到的活動）') + '（已封存，僅顯示原資料）';
    sel.insertBefore(opt, sel.firstChild);
  }

  // ═══════════════════════════════════════════════════════════════════
  // 取貨地點 Locations
  // ═══════════════════════════════════════════════════════════════════
  window.ppaLoadLocations = async function ppaLoadLocations(opts) {
    const myGen = ++PPA.gen.locations;
    const tbody = document.getElementById('ppa-locations-tbody');
    const silent = !!(opts && opts.silent) && !!PPA.rendered.locations;
    if (tbody && !silent) tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:40px;color:var(--text-muted,#64748b)">載入中…</td></tr>';
    try {
      const c = ppaController('locations');
      const res = await apiFetch('/api/popup-pickup/locations', { signal: c.signal });
      const json = await res.json();
      if (myGen !== PPA.gen.locations) return;
      if (!json.success) throw new Error(json.message || '載入失敗');
      PPA.locations = json.data || [];
      if (!PPA.joinSessionsLoaded || silent) await ppaLoadJoinSessions();
      ppaRenderLocations();
      PPA.rendered.locations = true;
      ppaEnsureLocationSelectOptions();
    } catch (e) {
      if (e.name === 'AbortError' || myGen !== PPA.gen.locations) return;
      if (tbody) {
        tbody.innerHTML = '';
        const tr = document.createElement('tr'); const td = document.createElement('td');
        td.colSpan = 6; td.style.cssText = 'text-align:center;padding:24px;color:#ff9a9a;cursor:pointer';
        td.textContent = '載入失敗：' + e.message + '（點此重試）';
        td.addEventListener('click', ppaLoadLocations);
        tr.appendChild(td); tbody.appendChild(tr);
      }
    }
  };

  function ppaRenderLocations() {
    const tbody = document.getElementById('ppa-locations-tbody');
    if (!tbody) return;
    tbody.innerHTML = '';
    if (PPA.locations.length === 0) {
      const tr = document.createElement('tr'); const td = document.createElement('td');
      td.colSpan = 6; td.style.cssText = 'text-align:center;padding:40px;color:var(--text-muted,#64748b)';
      td.textContent = '目前沒有任何取貨地點';
      tr.appendChild(td); tbody.appendChild(tr);
      return;
    }
    const usageCount = {};
    if (PPA.joinSessionsLoaded) {
      PPA.joinSessions.forEach((s) => { usageCount[s.location_id] = (usageCount[s.location_id] || 0) + 1; });
    }
    PPA.locations.forEach((loc) => {
      const tr = document.createElement('tr');
      tr.appendChild(ppaTd(loc.name));
      tr.appendChild(ppaTd(loc.address));
      const regTd = ppaTd(loc.city && loc.district ? `${loc.city} ${loc.district}` : '⚠️ 地區待補');
      if (!(loc.city && loc.district)) regTd.title = '請編輯此地點補上縣市與行政區，顧客端才會出現在正確的地區分組';
      tr.appendChild(regTd);
      let usageLabel = '—';
      if (PPA.joinSessionsError) usageLabel = '無法取得';
      else if (!PPA.joinSessionsLoaded) usageLabel = '載入中…';
      else if (usageCount[loc.id]) usageLabel = `${usageCount[loc.id]} 場次使用中`;
      tr.appendChild(ppaTd(usageLabel));
      tr.appendChild(ppaTd(loc.active ? '啟用中' : '已停用'));
      const opTd = document.createElement('td');
      opTd.appendChild(ppaBtn('複製地址', () => ppaCopyText(loc.address)));
      opTd.appendChild(ppaBtn('開啟地圖', () => ppaOpenMap(loc)));
      opTd.appendChild(ppaBtn('編輯', () => ppaOpenLocationForm(loc.id)));
      if (loc.active) opTd.appendChild(ppaBtn('停用', () => ppaDeleteLocation(loc.id), { cls: 'btn-danger' }));
      tr.appendChild(opTd);
      tbody.appendChild(tr);
    });
  }

  window.ppaCopyText = function ppaCopyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => showToast('已複製', 'success')).catch(() => showToast('複製失敗', 'error'));
    } else {
      showToast('此瀏覽器不支援複製', 'error');
    }
  };

  window.ppaOpenMap = function ppaOpenMap(loc) {
    // 安全 encode，避免使用未驗證的 javascript: URL；一律走 Google Maps 標準查詢網址
    const q = loc.lat != null && loc.lng != null ? `${loc.lat},${loc.lng}` : loc.address;
    const url = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q);
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  window.ppaOpenLocationForm = function ppaOpenLocationForm(id) {
    const loc = id ? PPA.locations.find((x) => x.id === id) : null;
    document.getElementById('ppa-location-id').value = loc ? loc.id : '';
    document.getElementById('ppa-location-name').value = loc ? loc.name : '';
    document.getElementById('ppa-location-address').value = loc ? loc.address : '';
    document.getElementById('ppa-location-note').value = loc ? (loc.address_note || '') : '';
    document.getElementById('ppa-location-lat').value = (loc && loc.lat != null) ? loc.lat : '';
    document.getElementById('ppa-location-lng').value = (loc && loc.lng != null) ? loc.lng : '';
    document.getElementById('ppa-location-modal-title').textContent = loc ? '📍 編輯地點' : '📍 新增地點';
    ppaLocationResetGeo(loc);
    showModal18('ppa-modal-location');
  };
  window.ppaCloseLocationForm = function ppaCloseLocationForm() { hideModal18('ppa-modal-location'); };

  // ── R51：快閃取餐地點 × Google 地圖 ─────────────────────────────────────
  // 沿用「外送費設定」既有能力：ensureGoogleMapsSdk()（同一個 Browser Key 端點、同一份
  // SDK 實例）、_geolocateFriendly()、/api/maps/reverse-geocode。不建立第二份 API Key、
  // 不改動外送費設定的地圖 modal 狀態。地圖無法載入時，所有欄位仍可手動輸入並儲存。
  PPA.geo = { catalog: null, catalogPromise: null, map: null, marker: null, sdk: null, placesService: null, autocomplete: null, gen: 0 };
  function ppaGeoStatus(text, tone) {
    const el = document.getElementById('ppa-location-map-status');
    if (!el) return;
    el.textContent = text || '';
    el.style.color = tone === 'error' ? '#ff9a9a' : (tone === 'ok' ? '#4ade80' : 'var(--text-secondary,#94a3b8)');
  }
  function ppaLoadRegionCatalog() {
    if (PPA.geo.catalog) return Promise.resolve(PPA.geo.catalog);
    if (PPA.geo.catalogPromise) return PPA.geo.catalogPromise;
    PPA.geo.catalogPromise = apiFetch('/api/popup-pickup/regions').then((r) => r.json()).then((j) => {
      PPA.geo.catalog = (j && j.success && Array.isArray(j.data)) ? j.data : [];
      return PPA.geo.catalog;
    }).catch(() => { PPA.geo.catalogPromise = null; return []; });
    return PPA.geo.catalogPromise;
  }
  function ppaFillCitySelect(city, district) {
    const cs = document.getElementById('ppa-location-city');
    if (!cs) return;
    cs.textContent = '';
    const o0 = document.createElement('option'); o0.value = ''; o0.textContent = '（地區待補）'; cs.appendChild(o0);
    (PPA.geo.catalog || []).forEach((c) => { const o = document.createElement('option'); o.value = c.city; o.textContent = c.city; cs.appendChild(o); });
    if (city && !(PPA.geo.catalog || []).some((c) => c.city === city)) { const o = document.createElement('option'); o.value = city; o.textContent = city; cs.appendChild(o); }
    cs.value = city || '';
    ppaFillDistrictSelect(district);
  }
  function ppaFillDistrictSelect(district) {
    const cs = document.getElementById('ppa-location-city');
    const ds = document.getElementById('ppa-location-district');
    if (!cs || !ds) return;
    ds.textContent = '';
    const o0 = document.createElement('option'); o0.value = ''; o0.textContent = '（地區待補）'; ds.appendChild(o0);
    const c = (PPA.geo.catalog || []).find((x) => x.city === cs.value);
    (c ? c.districts : []).forEach((d) => { const o = document.createElement('option'); o.value = d; o.textContent = d; ds.appendChild(o); });
    if (district && !(c && c.districts.includes(district))) { const o = document.createElement('option'); o.value = district; o.textContent = district; ds.appendChild(o); }
    ds.value = district || '';
  }
  window.ppaLocationCityChanged = function ppaLocationCityChanged() { ppaFillDistrictSelect(''); };
  function ppaLocationResetGeo(loc) {
    PPA.geo.gen++;
    const g = PPA.geo.gen;
    document.getElementById('ppa-location-place-id').value = loc ? (loc.place_id || '') : '';
    document.getElementById('ppa-location-postal').value = loc ? (loc.postal_code || '') : '';
    document.getElementById('ppa-location-search').value = '';
    const rl = document.getElementById('ppa-location-search-results'); if (rl) { rl.textContent = ''; rl.style.display = 'none'; }
    const adv = document.getElementById('ppa-location-advanced'); if (adv) adv.open = false;
    const mapEl = document.getElementById('ppa-location-map'); if (mapEl) { mapEl.style.display = 'none'; mapEl.textContent = ''; }
    PPA.geo.map = null; PPA.geo.marker = null; PPA.geo.placesService = null; PPA.geo.autocomplete = null;
    ppaGeoStatus('可直接手動輸入地址；開啟地圖後可搜尋、拖曳定位點微調位置。');
    const city = loc ? (loc.city || '') : ''; const district = loc ? (loc.district || '') : '';
    ppaFillCitySelect(city, district);
    ppaLoadRegionCatalog().then(() => { if (g === PPA.geo.gen) ppaFillCitySelect(document.getElementById('ppa-location-city').value || city, document.getElementById('ppa-location-district').value || district); });
  }
  // 由 Google address_components／reverse-geocode geo 推出「權威清單內」的縣市與行政區。
  function ppaRegionFromNames(names, postal) {
    const cat = PPA.geo.catalog || [];
    const norm = (x) => String(x || '').trim().replace(/^台/, '臺').replace(/^桃園縣$/, '桃園市');
    const list = names.map((n) => String(n || '').trim()).filter(Boolean);
    let city = null;
    for (const n of list) { const c = cat.find((x) => x.city === n || x.city === norm(n)); if (c) { city = c; break; } }
    let district = '';
    if (city) for (const n of list) { if (city.districts.includes(n)) { district = n; break; } }
    return { city: city ? city.city : '', district, postal_code: /^\d{3}(\d{2,3})?$/.test(String(postal || '')) ? String(postal) : '' };
  }
  function ppaRegionFromComponents(components) {
    const pick = (t) => (components || []).filter((c) => Array.isArray(c.types) && c.types.includes(t)).map((c) => c.long_name);
    const names = [].concat(pick('administrative_area_level_1'), pick('administrative_area_level_2'), pick('locality'), pick('administrative_area_level_3'), pick('sublocality_level_1'), pick('sublocality'));
    return ppaRegionFromNames(names, (pick('postal_code')[0] || ''));
  }
  // 一次套用（地址、座標、縣市、行政區、郵遞區號、Place ID 同時更新，避免只改一半）。
  function ppaApplyGeoResult(r, sourceLabel) {
    if (!r) return;
    if (typeof r.lat === 'number' && typeof r.lng === 'number' && Number.isFinite(r.lat) && Number.isFinite(r.lng)) {
      document.getElementById('ppa-location-lat').value = Number(r.lat.toFixed(7));
      document.getElementById('ppa-location-lng').value = Number(r.lng.toFixed(7));
    }
    if (r.address) document.getElementById('ppa-location-address').value = String(r.address).slice(0, 500);
    if (r.name && !document.getElementById('ppa-location-name').value.trim()) document.getElementById('ppa-location-name').value = String(r.name).slice(0, 200);
    document.getElementById('ppa-location-place-id').value = r.placeId ? String(r.placeId).slice(0, 300) : '';
    if (r.region && r.region.city) {
      ppaFillCitySelect(r.region.city, r.region.district || '');
      if (r.region.postal_code) document.getElementById('ppa-location-postal').value = r.region.postal_code;
    }
    if (PPA.geo.marker && typeof r.lat === 'number') {
      const pos = { lat: r.lat, lng: r.lng };
      try { PPA.geo.marker.setPosition(pos); PPA.geo.map.panTo(pos); } catch (e) {}
    }
    const reg = r.region && r.region.city ? `${r.region.city}${r.region.district ? ' ' + r.region.district : ''}` : '地區待補（請手動選擇縣市／行政區）';
    ppaGeoStatus(`✅ ${sourceLabel}：已帶入地址與座標（${reg}），可再手動修改，記得按「儲存」。`, 'ok');
  }
  async function ppaEnsureMapsReady() {
    await ppaLoadRegionCatalog();
    const ok = await ensureGoogleMapsSdk();
    if (!ok) ppaGeoStatus('⚠️ Google 地圖目前無法載入（可能尚未設定 Browser Key 或網路異常）。仍可手動輸入地址、縣市、行政區與經緯度並儲存。', 'error');
    return ok;
  }
  // regionOnly=true：只補縣市／行政區／郵遞區號（用於「已選定搜尋結果、但結果沒有行政區資料」，
  // 不可覆蓋使用者剛選的地址與 Place ID）。
  function ppaReverseGeocode(lat, lng, regionOnly) {
    const g = PPA.geo.gen;
    const done = (r) => {
      if (g !== PPA.geo.gen) return;
      if (!regionOnly) { ppaApplyGeoResult(r, '依定位點反查地址'); return; }
      if (r && r.region && r.region.city) {
        ppaFillCitySelect(r.region.city, r.region.district || '');
        if (r.region.postal_code && !document.getElementById('ppa-location-postal').value) document.getElementById('ppa-location-postal').value = r.region.postal_code;
        ppaGeoStatus(`✅ 已帶入縣市／行政區（${r.region.city}${r.region.district ? ' ' + r.region.district : ''}），可再手動修改，記得按「儲存」。`, 'ok');
      }
    };
    try {
      if (window.google && window.google.maps && window.google.maps.Geocoder) {
        new google.maps.Geocoder().geocode({ location: { lat, lng } }, (results, status) => {
          if (status === 'OK' && results && results[0]) {
            done({ lat, lng, address: results[0].formatted_address || '', placeId: '', region: ppaRegionFromComponents(results[0].address_components) });
          } else { ppaServerReverseGeocode(lat, lng, done, regionOnly); }
        });
        return;
      }
    } catch (e) {}
    ppaServerReverseGeocode(lat, lng, done, regionOnly);
  }
  function ppaServerReverseGeocode(lat, lng, done, regionOnly) {
    apiFetch('/api/maps/reverse-geocode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lat, lng }) })
      .then((r) => r.json()).then((j) => {
        if (j && j.success) done({ lat, lng, address: j.formatted_address || '', placeId: '', region: ppaRegionFromNames([j.geo && j.geo.region, j.geo && j.geo.city, j.geo && j.geo.district], j.geo && j.geo.postal_code) });
        else ppaReverseFailed(lat, lng, done, regionOnly);
      }).catch(() => ppaReverseFailed(lat, lng, done, regionOnly));
  }
  function ppaReverseFailed(lat, lng, done, regionOnly) {
    if (regionOnly) { ppaGeoStatus('⚠️ 已帶入搜尋結果，但無法判斷縣市／行政區，請手動選擇。', 'error'); return; }
    done({ lat, lng, placeId: '' });
    ppaGeoStatus('⚠️ 已更新座標，但無法反查地址，請手動確認地址與縣市／行政區。', 'error');
  }
  window.ppaLocationOpenMap = async function ppaLocationOpenMap() {
    const g = PPA.geo.gen;
    ppaGeoStatus('地圖載入中…');
    const ok = await ppaEnsureMapsReady();
    if (!ok || g !== PPA.geo.gen) return false;
    const el = document.getElementById('ppa-location-map');
    if (PPA.geo.map) { el.style.display = 'block'; return true; }
    const lat = parseFloat(document.getElementById('ppa-location-lat').value);
    const lng = parseFloat(document.getElementById('ppa-location-lng').value);
    const has = Number.isFinite(lat) && Number.isFinite(lng);
    const center = has ? { lat, lng } : { lat: 24.9639, lng: 121.2248 };
    el.style.display = 'block';
    PPA.geo.map = new google.maps.Map(el, { center, zoom: has ? 18 : 12, mapTypeId: 'roadmap' });
    PPA.geo.marker = new google.maps.Marker({ position: center, map: PPA.geo.map, draggable: true });
    PPA.geo.marker.addListener('dragend', () => {
      const p = PPA.geo.marker.getPosition();
      ppaGeoStatus('定位點已移動，反查地址中…');
      ppaReverseGeocode(p.lat(), p.lng());
    });
    try {
      const input = document.getElementById('ppa-location-search');
      if (google.maps.places && google.maps.places.Autocomplete && input) {
        PPA.geo.autocomplete = new google.maps.places.Autocomplete(input, { fields: ['place_id', 'name', 'formatted_address', 'geometry', 'address_components'], componentRestrictions: { country: 'tw' } });
        PPA.geo.autocomplete.addListener('place_changed', () => {
          const pl = PPA.geo.autocomplete.getPlace();
          if (pl && pl.geometry && pl.geometry.location) ppaApplyPlace(pl, '搜尋結果');
        });
      }
    } catch (e) {}
    ppaGeoStatus(has ? '已定位到儲存的座標，可拖曳定位點微調。' : '尚未設定座標：請搜尋地點，或拖曳定位點到正確位置。');
    return true;
  };
  function ppaApplyPlace(pl, label) {
    const loc = pl.geometry.location;
    const lat = typeof loc.lat === 'function' ? loc.lat() : loc.lat;
    const lng = typeof loc.lng === 'function' ? loc.lng() : loc.lng;
    const region = Array.isArray(pl.address_components) && pl.address_components.length ? ppaRegionFromComponents(pl.address_components) : null;
    ppaApplyGeoResult({ lat, lng, address: pl.formatted_address || '', name: pl.name || '', placeId: pl.place_id || '', region }, label);
    if (!region || !region.city) ppaReverseGeocode(lat, lng, true);
  }
  window.ppaLocationSearch = async function ppaLocationSearch() {
    const q = document.getElementById('ppa-location-search').value.trim();
    if (!q) { ppaGeoStatus('請先輸入商家、地址或地標', 'error'); return; }
    const ok = await ppaLocationOpenMap();
    if (!ok) return;
    const g = PPA.geo.gen;
    ppaGeoStatus('搜尋中…');
    const list = document.getElementById('ppa-location-search-results');
    list.textContent = ''; list.style.display = 'none';
    try {
      if (!PPA.geo.placesService) PPA.geo.placesService = new google.maps.places.PlacesService(PPA.geo.map);
      PPA.geo.placesService.textSearch({ query: q, location: PPA.geo.map.getCenter() }, (results, status) => {
        if (g !== PPA.geo.gen) return;
        if (status === google.maps.places.PlacesServiceStatus.OK && results && results.length) {
          if (results.length === 1) { ppaApplyPlace(results[0], '搜尋結果'); return; }
          results.slice(0, 5).forEach((r, i) => {
            const b = document.createElement('button');
            b.type = 'button'; b.className = 'ppa-geo-result';
            b.style.cssText = 'display:block;width:100%;text-align:left;padding:8px 10px;background:transparent;border:0;border-bottom:1px solid var(--border,#334155);color:inherit;cursor:pointer';
            b.textContent = `${i + 1}. ${r.name || '（無名稱）'} — ${r.formatted_address || ''}`;
            b.addEventListener('click', () => { list.textContent = ''; list.style.display = 'none'; ppaApplyPlace(r, '搜尋結果'); });
            list.appendChild(b);
          });
          list.style.display = 'block';
          ppaGeoStatus(`搜尋到 ${Math.min(results.length, 5)} 個結果，請選擇：`);
        } else {
          ppaGeoStatus('找不到符合的地點，請改用完整地址或附近地標搜尋；也可以直接手動輸入。', 'error');
        }
      });
    } catch (e) { ppaGeoStatus('搜尋發生錯誤，可改用手動輸入：' + e.message, 'error'); }
  };
  window.ppaLocationUseCurrent = function ppaLocationUseCurrent() {
    const g = PPA.geo.gen;
    ppaGeoStatus('取得目前位置中…');
    _geolocateFriendly((lat, lng) => {
      if (g !== PPA.geo.gen) return;
      ppaApplyGeoResult({ lat, lng, placeId: '' }, '目前位置');
      ppaReverseGeocode(lat, lng);
    }, (msg) => ppaGeoStatus('❌ ' + msg, 'error'));
  };
  window.ppaLocationMapType = async function ppaLocationMapType(type) {
    const ok = PPA.geo.map ? true : await ppaLocationOpenMap();
    if (!ok || !PPA.geo.map) return;
    PPA.geo.map.setMapTypeId(type === 'satellite' ? 'satellite' : 'roadmap');
  };

  let ppaLocationSaving = false;
  window.ppaSaveLocation = async function ppaSaveLocation() {
    if (ppaLocationSaving) return;
    const id = document.getElementById('ppa-location-id').value;
    const name = document.getElementById('ppa-location-name').value.trim();
    const address = document.getElementById('ppa-location-address').value.trim();
    if (!name || !address) { showToast('地點名稱與地址為必填', 'error'); return; }
    const latRaw = document.getElementById('ppa-location-lat').value;
    const lngRaw = document.getElementById('ppa-location-lng').value;
    // 不得用空白字串覆蓋既有合法座標：只有真的輸入了值才送出該欄位
    const body = { name, address, address_note: document.getElementById('ppa-location-note').value };
    // R51：地區與 Place ID 與其他欄位同一次請求原子儲存（伺服器依權威行政區清單驗證）。
    body.city = document.getElementById('ppa-location-city').value || '';
    body.district = document.getElementById('ppa-location-district').value || '';
    body.postal_code = document.getElementById('ppa-location-postal').value.trim();
    body.place_id = document.getElementById('ppa-location-place-id').value.trim();
    if (latRaw !== '' || lngRaw !== '') {
      body.lat = latRaw === '' ? null : Number(latRaw);
      body.lng = lngRaw === '' ? null : Number(lngRaw);
    }
    const btn = document.getElementById('ppa-location-save-btn');
    ppaLocationSaving = true; btn.disabled = true; btn.textContent = '儲存中…';
    try {
      const res = await apiFetch(id ? `/api/popup-pickup/locations/${encodeURIComponent(id)}` : '/api/popup-pickup/locations', {
        method: id ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!json.success) { showToast(json.message || '儲存失敗', 'error'); return; }
      showToast('已儲存', 'success');
      ppaCloseLocationForm();
      ppaAfterMutation(); if (PPA.tab !== 'locations') ppaLoadLocations({ silent: true });
    } catch (e) { showToast('網路錯誤：' + e.message, 'error'); }
    finally { ppaLocationSaving = false; btn.disabled = false; btn.textContent = '儲存'; }
  };

  window.ppaDeleteLocation = async function ppaDeleteLocation(id) {
    const loc = PPA.locations.find((x) => x.id === id);
    if (!loc) return;
    const inUse = PPA.joinSessions.some((s) => s.location_id === id);
    if (!confirm(inUse ? `此地點目前有場次使用中，仍要停用「${loc.name}」嗎？` : `確定要停用地點「${loc.name}」嗎？`)) return;
    try {
      const res = await apiFetch(`/api/popup-pickup/locations/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const json = await res.json();
      if (!json.success) { showToast(json.message || '停用失敗', 'error'); return; }
      showToast('已停用', 'success');
      ppaAfterMutation(); if (PPA.tab !== 'locations') ppaLoadLocations({ silent: true });
    } catch (e) { showToast('網路錯誤：' + e.message, 'error'); }
  };

  function ppaEnsureLocationSelectOptions() {
    [document.getElementById('ppa-session-location'), document.getElementById('ppa-batch-location')].forEach((s) => {
      if (!s) return;
      const v = s.value;
      s.innerHTML = '';
      PPA.locations.filter((l) => l.active).forEach((l) => {
        const o = document.createElement('option');
        o.value = l.id; o.textContent = l.name + '（' + l.address + '）';
        s.appendChild(o);
      });
      if (v) s.value = v;
    });
  }

  // ═══════════════════════════════════════════════════════════════════
  // 場次 Sessions
  // ═══════════════════════════════════════════════════════════════════
  window.ppaLoadSessions = async function ppaLoadSessions(opts) {
    const myGen = ++PPA.gen.sessions;
    const tbody = document.getElementById('ppa-sessions-tbody');
    const silent = !!(opts && opts.silent) && !!PPA.rendered.sessions;
    if (tbody && !silent) tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;padding:40px;color:var(--text-muted,#64748b)">載入中…</td></tr>';
    const params = new URLSearchParams();
    const campaignId = document.getElementById('ppa-session-filter-campaign');
    const status = document.getElementById('ppa-session-filter-status');
    const from = document.getElementById('ppa-session-filter-from');
    const to = document.getElementById('ppa-session-filter-to');
    if (campaignId && campaignId.value) params.set('campaign_id', campaignId.value);
    if (status && status.value) params.set('status', status.value);
    if (from && from.value) params.set('date_from', from.value);
    if (to && to.value) params.set('date_to', to.value);
    params.set('limit', '100');
    try {
      const c = ppaController('sessions');
      const res = await apiFetch('/api/popup-pickup/sessions?' + params.toString(), { signal: c.signal });
      const json = await res.json();
      if (myGen !== PPA.gen.sessions) return;
      if (!json.success) throw new Error(json.message || '載入失敗');
      PPA.sessions = json.data || [];
      ppaRenderSessions();
      PPA.rendered.sessions = true;
    } catch (e) {
      if (e.name === 'AbortError' || myGen !== PPA.gen.sessions) return;
      if (tbody) {
        tbody.innerHTML = '';
        const tr = document.createElement('tr'); const td = document.createElement('td');
        td.colSpan = 10; td.style.cssText = 'text-align:center;padding:24px;color:#ff9a9a;cursor:pointer';
        td.textContent = '載入失敗：' + e.message + '（點此重試）';
        td.addEventListener('click', ppaLoadSessions);
        tr.appendChild(td); tbody.appendChild(tr);
      }
    }
  };

  function ppaCampaignName(id) {
    const c = PPA.campaigns.find((x) => x.id === id);
    return c ? c.name : id;
  }

  function ppaRenderSessions() {
    const tbody = document.getElementById('ppa-sessions-tbody');
    if (!tbody) return;
    tbody.innerHTML = '';
    if (PPA.sessions.length === 0) {
      const tr = document.createElement('tr'); const td = document.createElement('td');
      td.colSpan = 10; td.style.cssText = 'text-align:center;padding:40px;color:var(--text-muted,#64748b)';
      td.textContent = '目前沒有符合條件的場次';
      tr.appendChild(td); tbody.appendChild(tr);
      return;
    }
    PPA.sessions.forEach((s) => {
      const tr = document.createElement('tr');
      tr.appendChild(ppaTd(s.name));
      tr.appendChild(ppaTd(ppaCampaignName(s.campaign_id)));
      tr.appendChild(ppaTd(`${s.pickup_date} ${s.pickup_start_time}-${s.pickup_end_time}`));
      tr.appendChild(ppaTd(`${ppaFmtDT(s.order_open_at)} ~ ${ppaFmtDT(s.order_cutoff_at)}`));
      tr.appendChild(ppaTd(s.place_name));
      const statusTd = document.createElement('td');
      const statusMain = document.createElement('div');
      statusMain.textContent = PPA_STATUS_LABEL[s.status] || s.status;
      statusTd.appendChild(statusMain);
      // raw status（店家設定的狀態）與 effective_state（伺服器依目前時間算出的
      // 實際可下單狀態）是兩個不同欄位，不可混為一談（六.3 要求）。
      if (s.status === 'published' && s.effective_state && s.effective_state !== 'invalid') {
        const eff = document.createElement('div');
        eff.style.cssText = 'font-size:11px;color:var(--text-muted,#64748b)';
        eff.textContent = PPA_EFFECTIVE_LABEL[s.effective_state] || s.effective_state;
        statusTd.appendChild(eff);
      }
      tr.appendChild(statusTd);
      // API 目前已提供真實 order_count/remaining_orders/is_full（H1.4.12
      // Phase 3C：管理端與 checkout 共用同一顆權威計數函式），不再顯示
      // 「未提供」佔位文字。
      const orderCountTd = document.createElement('td');
      const hasCap = s.max_orders != null && s.max_orders > 0;
      if (!hasCap) {
        orderCountTd.textContent = `已下單 ${s.order_count} ／不限量`;
      } else {
        const label = document.createElement('span');
        label.textContent = `已下單 ${s.order_count} ／上限 ${s.max_orders} ／剩餘 ${s.remaining_orders}`;
        orderCountTd.appendChild(label);
        if (s.is_full) {
          const full = document.createElement('span');
          full.textContent = '已額滿';
          full.style.cssText = 'margin-left:6px;color:#fff;background:#dc2626;border-radius:4px;padding:1px 6px;font-size:11px;font-weight:600';
          orderCountTd.appendChild(full);
        }
      }
      tr.appendChild(orderCountTd);
      tr.appendChild(ppaTd(s.public_code));
      tr.appendChild(ppaTd(s.product_scope === 'all_takeout' ? '所有外帶商品' : `指定商品（${(s.products || []).length}）`));
      const opTd = document.createElement('td');
      opTd.appendChild(ppaBtn('編輯', () => ppaOpenSessionForm(s.id)));
      if (s.status === 'draft' || s.status === 'paused') opTd.appendChild(ppaBtn('發布', () => ppaSessionQuickStatus(s, 'published'), { cls: 'btn-primary' }));
      if (s.status === 'published') opTd.appendChild(ppaBtn('暫停', () => ppaSessionQuickStatus(s, 'paused')));
      if (s.status !== 'cancelled' && s.status !== 'archived') opTd.appendChild(ppaBtn('取消', () => ppaSessionQuickStatus(s, 'cancelled')));
      if (s.status !== 'archived') opTd.appendChild(ppaBtn('刪除', () => ppaDeleteSession(s.id), { cls: 'btn-danger' }));
      tr.appendChild(opTd);
      tbody.appendChild(tr);
    });
  }

  // 快速狀態變更：走跟表單相同的 revision + 409 確認流程
  window.ppaSessionQuickStatus = function ppaSessionQuickStatus(s, status) {
    return ppaOnce('session-status:' + s.id, () => ppaPatchSession(s.id, { expected_revision: s.revision, status }, s));
  };

  async function ppaPatchSession(id, body, sForConfirm) {
    try {
      const res = await apiFetch(`/api/popup-pickup/sessions/${encodeURIComponent(id)}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const json = await res.json();
      if (json.success) {
        showToast('已更新', 'success');
        await ppaAfterMutation();
        return true;
      }
      if (json.error === 'POPUP_SESSION_REVISION_CONFLICT') {
        showToast('資料已被其他操作更新，正在重新整理…', 'error');
        await ppaAfterMutation();
        return false;
      }
      if (json.error === 'POPUP_SESSION_CHANGE_CONFIRM_REQUIRED') {
        const reason = prompt(`此場次已有 ${json.affected_order_count} 筆訂單，修改重要欄位需要輸入變更原因以二次確認：`);
        if (!reason || !reason.trim()) { showToast('已取消變更', 'info'); return false; }
        return ppaPatchSession(id, Object.assign({}, body, { confirm_affected_orders: true, change_reason: reason.trim() }), sForConfirm);
      }
      showToast(json.message || '更新失敗', 'error');
      return false;
    } catch (e) {
      showToast('網路錯誤：' + e.message, 'error');
      return false;
    }
  }

  window.ppaDeleteSession = async function ppaDeleteSession(id) {
    const s = PPA.sessions.find((x) => x.id === id);
    if (!s) return;
    if (!confirm(`確定要刪除場次「${s.name}」嗎？`)) return;
    try {
      const res = await apiFetch(`/api/popup-pickup/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const json = await res.json();
      if (!json.success) { showToast(json.message || '刪除失敗', 'error'); return; }
      showToast('已刪除', 'success');
      ppaAfterMutation();
    } catch (e) { showToast('網路錯誤：' + e.message, 'error'); }
  };

  // ── 商品清單快取 ─────────────────────────────────────────────────────
  async function ppaEnsureProductsLoaded() {
    if (PPA.productsLoaded) return;
    try {
      const res = await apiFetch('/api/products/line-products/list');
      const json = await res.json();
      if (json.success) { PPA.products = json.data || []; PPA.productsLoaded = true; }
    } catch (e) { /* 商品清單載入失敗時，picker 會顯示空清單並可重試 */ }
  }

  window.ppaOnProductScopeChange = function ppaOnProductScopeChange() {
    const scope = document.querySelector('input[name="ppa-session-scope"]:checked');
    PPA.editingSessionScope = scope ? scope.value : 'all_takeout';
    document.getElementById('ppa-session-product-picker').style.display = (PPA.editingSessionScope === 'selected') ? '' : 'none';
    const info = document.getElementById('ppa-session-all-takeout-info');
    if (PPA.editingSessionScope === 'all_takeout') {
      const count = PPA.products.filter((p) => p.line_eligibility && p.line_eligibility.is_line_takeout_orderable).length;
      info.textContent = `所有符合 LINE 外帶資格商品，目前共 ${count} 項可公開商品`;
      info.style.display = '';
    } else {
      info.style.display = 'none';
      ppaRenderProductPicker();
    }
  };

  window.ppaRenderProductPicker = function ppaRenderProductPicker() {
    const list = document.getElementById('ppa-product-picker-list');
    if (!list) return;
    const q = (document.getElementById('ppa-product-search').value || '').trim().toLowerCase();
    list.innerHTML = '';
    const filtered = PPA.products.filter((p) => {
      const label = ((p.line_eligibility && p.line_eligibility.name) || p.name || '').toLowerCase();
      return !q || label.includes(q);
    });
    const knownIds = new Set(PPA.products.map((p) => String(p.id)));
    const historicalIds = Object.keys(PPA.selectedProducts).filter((pid) => !knownIds.has(String(pid)));
    if (filtered.length === 0 && historicalIds.length === 0) {
      const div = document.createElement('div');
      div.style.cssText = 'text-align:center;padding:16px;color:var(--text-muted,#64748b)';
      div.textContent = '沒有符合的商品';
      list.appendChild(div);
      return;
    }
    filtered.forEach((p) => {
      const row = document.createElement('label');
      row.style.cssText = 'display:flex;align-items:center;gap:8px;padding:6px 4px;border-bottom:1px solid var(--border,#334155)';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!PPA.selectedProducts[p.id];
      const disabledOrIneligible = !(p.line_eligibility && p.line_eligibility.is_line_takeout_orderable);
      // 已經被歷史場次選取過的商品（即使現在不合格），仍要讓使用者看到、
      // 但不能「正常勾選」新增——除非它本來就已經在這次的選取清單裡
      // （代表是舊資料，見六：不得靜默清空既有歷史選取，只是不能再新選）。
      cb.disabled = disabledOrIneligible && !PPA.selectedProducts[p.id];
      cb.addEventListener('change', () => {
        if (cb.checked) {
          // 不合格商品一旦已不在這次的選取清單裡，就不能再被同一個 checkbox 加回來
          // （不只靠 disabled：即使以程式設定 checked 再觸發 change 也一樣拒絕）。
          if (disabledOrIneligible && !PPA.selectedProducts[p.id]) { cb.checked = false; cb.disabled = true; return; }
          PPA.selectedProducts[p.id] = PPA.selectedProducts[p.id] || { enabled: 1, quota_qty: 0 };
        } else {
          delete PPA.selectedProducts[p.id];
          if (disabledOrIneligible) cb.disabled = true; // 取消後立即鎖住：不合格商品只能移除，不能再勾回
        }
      });
      row.appendChild(cb);
      const nameSpan = document.createElement('span');
      const displayName = (p.line_eligibility && p.line_eligibility.name) || p.name;
      const displayPrice = p.line_eligibility ? p.line_eligibility.price : null;
      nameSpan.textContent = displayName + (displayPrice != null ? `（$${displayPrice}）` : '');
      nameSpan.style.flex = '1';
      row.appendChild(nameSpan);
      if (disabledOrIneligible) {
        const warn = document.createElement('span');
        warn.textContent = '已停用／不符資格';
        warn.style.cssText = 'font-size:11px;color:#ffd76a';
        row.appendChild(warn);
      }
      const qty = document.createElement('input');
      qty.type = 'number'; qty.min = '0'; qty.step = '1'; qty.placeholder = '無限量';
      qty.style.cssText = 'width:70px;padding:4px;border:1px solid var(--border,#334155);border-radius:4px;background:var(--bg-base,#0f172a);color:var(--text-primary,#f1f5f9)';
      qty.value = (PPA.selectedProducts[p.id] && PPA.selectedProducts[p.id].quota_qty) || '';
      qty.addEventListener('input', () => {
        if (!PPA.selectedProducts[p.id]) return;
        const v = parseInt(qty.value, 10);
        PPA.selectedProducts[p.id].quota_qty = Number.isFinite(v) && v >= 0 ? v : 0;
      });
      row.appendChild(qty);
      list.appendChild(row);
    });

    // 歷史已選、但現在不在 PPA.products 清單裡的商品（多半是 enabled=0
    // 被停用）——不能讓它悄悄消失、也不能因此讓它變成可以重新勾選；只能
    // 被移除。名稱只用已經 store-scoped 驗證過的安全來源，抓不到就明講
    // 「#ID」而不是編一個名字出來。
    historicalIds.forEach((pid) => {
      const info = PPA.historicalProductInfo && PPA.historicalProductInfo[pid];
      const row = document.createElement('label');
      row.style.cssText = 'display:flex;align-items:center;gap:8px;padding:6px 4px;border-bottom:1px solid var(--border,#334155);background:rgba(220,38,38,0.06)';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = true;
      cb.disabled = true; // 只能移除，不能重新勾選——用下面的「移除」按鈕
      row.appendChild(cb);
      const nameSpan = document.createElement('span');
      nameSpan.textContent = (info && info.name) ? info.name : `已停用商品 #${pid}`;
      nameSpan.style.flex = '1';
      row.appendChild(nameSpan);
      const warn = document.createElement('span');
      warn.textContent = '歷史選取・已停用';
      warn.style.cssText = 'font-size:11px;color:#ff9a9a';
      row.appendChild(warn);
      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.textContent = '移除';
      removeBtn.style.cssText = 'font-size:12px;padding:3px 8px';
      removeBtn.addEventListener('click', (e) => {
        e.preventDefault();
        delete PPA.selectedProducts[pid];
        ppaRenderProductPicker();
      });
      row.appendChild(removeBtn);
      list.appendChild(row);
    });
  };

  // 修正真實產品缺陷（H1.4.12 Phase 3C Chromium 驗收發現）：新增場次／批次
  // 場次表單的活動、地點下拉選單只是把記憶體中的 PPA.campaigns/PPA.locations
  // 過濾進 <select>，如果使用者這次進來後從沒開過「活動」或「取貨地點」
  // tab，這兩個陣列就是空的，下拉選單會悄悄變成完全沒有選項、使用者卡住
  // 卻看不出原因。改成：開表單前先確保這兩份清單真的載入過一次。
  async function ppaEnsureCoreListsLoaded() {
    const tasks = [];
    if (PPA.campaigns.length === 0) tasks.push(ppaLoadCampaigns());
    if (PPA.locations.length === 0) tasks.push(ppaLoadLocations());
    if (tasks.length) await Promise.all(tasks);
  }

  window.ppaOpenSessionForm = async function ppaOpenSessionForm(id) {
    // H1.4.12 Phase 3C 稽核：每次開表單遞增一個獨立 epoch，讓「開 modal A
    // 觸發的歷史商品 lookup」在使用者關掉 A、開了 modal B 之後才回來時，
    // 能偵測到自己已經過期，不寫進 B 的畫面（跟 ppaInit 的 PPA.epoch 是
    // 同一種手法，但這裡開/關 session modal 比整頁進出更頻繁，用獨立計數器
    // 避免互相干擾）。
    const myFormEpoch = ++PPA.sessionFormEpoch;
    await ppaEnsureCoreListsLoaded();
    await ppaEnsureProductsLoaded();
    if (myFormEpoch !== PPA.sessionFormEpoch) return; // 這兩個 await 期間使用者可能已經開了另一個表單
    // R54.3：編輯時以 DB 最新的場次資料（GET /sessions/:id）為準，依實際保存的活動 ID 選取；
    // 讀取失敗才退回列表快取（revision 檢查仍會擋下過期資料）。
    let s = id ? PPA.sessions.find((x) => x.id === id) : null;
    if (id) {
      try {
        const fc = ppaController('sessionFormFetch');
        const fr = await apiFetch(`/api/popup-pickup/sessions/${encodeURIComponent(id)}`, { signal: fc.signal });
        const fj = await fr.json();
        if (myFormEpoch !== PPA.sessionFormEpoch) return;
        if (fr.ok && fj && fj.success && fj.data && fj.data.id === id) s = fj.data;
      } catch (e) {
        if (myFormEpoch !== PPA.sessionFormEpoch) return;
      }
    }
    PPA.editingSessionCampaignId = s ? s.campaign_id : null;
    ppaEnsureCampaignFilterOptions();
    ppaEnsureLocationSelectOptions();
    document.getElementById('ppa-session-id').value = s ? s.id : '';
    document.getElementById('ppa-session-revision').value = s ? s.revision : '';
    document.getElementById('ppa-session-conflict-banner').style.display = 'none';
    const campSel = document.getElementById('ppa-session-campaign');
    if (s) ppaEnsureSessionCampaignOption(campSel, s.campaign_id);
    campSel.value = s ? s.campaign_id : (campSel.options[0] || {}).value || '';
    document.getElementById('ppa-session-name').value = s ? s.name : '';
    document.getElementById('ppa-session-location').value = s ? s.location_id : '';
    PPA.editingSessionOriginalLocationId = s ? s.location_id : null;
    if (s && s.location_id) {
      const locSelect = document.getElementById('ppa-session-location');
      const hasOption = Array.from(locSelect.options).some((o) => o.value === String(s.location_id));
      if (!hasOption) {
        // 地點已被停用，不在可選清單中；用場次自己儲存的 snapshot 補一個選項，
        // 避免編輯歷史場次時欄位變空白（六.9 要求）。
        const opt = document.createElement('option');
        opt.value = s.location_id;
        opt.textContent = (s.place_name || '（已停用地點）') + '（已停用，僅顯示原資料）';
        locSelect.insertBefore(opt, locSelect.firstChild);
      }
      locSelect.value = s.location_id;
    }
    document.getElementById('ppa-session-date').value = s ? s.pickup_date : '';
    document.getElementById('ppa-session-start').value = s ? s.pickup_start_time : '';
    document.getElementById('ppa-session-end').value = s ? s.pickup_end_time : '';
    document.getElementById('ppa-session-order-open').value = s ? ppaIsoToLocalInput(s.order_open_at) : '';
    document.getElementById('ppa-session-order-cutoff').value = s ? ppaIsoToLocalInput(s.order_cutoff_at) : '';
    document.getElementById('ppa-session-max-orders').value = (s && s.max_orders) ? s.max_orders : '';
    document.getElementById('ppa-session-status').value = s ? s.status : 'draft';
    document.getElementById('ppa-session-change-reason').value = '';
    document.getElementById('ppa-session-modal-title').textContent = s ? '🗓️ 編輯場次' : '🗓️ 新增場次';

    PPA.selectedProducts = {};
    const scope = s ? s.product_scope : 'all_takeout';
    document.querySelectorAll('input[name="ppa-session-scope"]').forEach((r) => { r.checked = (r.value === scope); });
    if (s && s.product_scope === 'selected') {
      (s.products || []).forEach((p) => { PPA.selectedProducts[p.product_id] = { enabled: p.enabled ? 1 : 0, quota_qty: p.quota_qty || 0 }; });
      // 歷史已選商品若後來被停用（enabled=0），不會出現在 /line-products/list
      // （該端點只回 enabled=1），畫面上會直接看不到這一列、管理者也就沒辦法
      // 取消選取它。用既有、已經是 store-scoped 的 GET /api/products/:id
      // （沒有 enabled 篩選）補抓名稱，讓它至少能被看到、能被移除
      // （H1.4.12 Phase 3C 六：不可讓它悄悄消失，也不能因此開放它被重新選取）。
      const knownIds = new Set(PPA.products.map((p) => String(p.id)));
      const missingIds = Object.keys(PPA.selectedProducts).filter((pid) => !knownIds.has(String(pid)) && !PPA.historicalProductInfo[pid]);
      const lookupController = ppaController('historicalProductLookup'); // 沿用既有 ppaController()：開新的一批查詢前先 abort 前一批
      await Promise.all(missingIds.map(async (pid) => {
        try {
          const r = await apiFetch(`/api/products/${encodeURIComponent(pid)}`, { signal: lookupController.signal });
          const j = await r.json();
          if (myFormEpoch !== PPA.sessionFormEpoch) return; // 這個表單已經關掉／換了另一個，不寫入共用 cache 造成的畫面
          // 只有真正拿到 store-scoped 商品資料才寫入快取；HTTP 失敗或非商品資料的回應不能留下
          // name／enabled 皆為 null 的 truthy 佔位（missingIds 會把它當成「已知」而永遠不再查詢）。
          if (r.ok && j && j.success && j.data) PPA.historicalProductInfo[pid] = { name: j.data.name, enabled: !!j.data.enabled };
          else delete PPA.historicalProductInfo[pid];
        } catch (e) {
          if (e.name === 'AbortError') return;
          if (myFormEpoch !== PPA.sessionFormEpoch) return;
          delete PPA.historicalProductInfo[pid]; // 查詢失敗不快取：畫面維持誠實的「已停用商品 #ID」，下次開表單會重新查詢
        }
      }));
      if (myFormEpoch !== PPA.sessionFormEpoch) return; // 使用者在查詢期間已經關掉這個表單
    }
    ppaOnProductScopeChange();
    showModal18('ppa-modal-session');
  };
  window.ppaCloseSessionForm = function ppaCloseSessionForm() { PPA.sessionFormEpoch++; PPA.editingSessionCampaignId = null; hideModal18('ppa-modal-session'); };

  // datetime-local <-> 後端 +08:00 ISO 字串的轉換，避免瀏覽器本地時區被誤當台北時間
  function ppaIsoToLocalInput(iso) {
    if (!iso) return '';
    // 期望格式 YYYY-MM-DDTHH:MM:SS+08:00，直接取前 16 碼即為 Asia/Taipei 的掛鐘時間，不經過 Date 物件轉換
    return String(iso).slice(0, 16);
  }
  function ppaLocalInputToIso(v) {
    if (!v) return null;
    return v.length === 16 ? v + ':00+08:00' : v + '+08:00';
  }

  let ppaSessionSaving = false;
  // 與後端 utils/popupPickup.js 的 TIME_RE /^([01]\d|2[0-3]):[0-5]\d$/ 及
  // 「pickup_end_time 必須晚於 pickup_start_time（第一版不支援跨日取餐）」
  // 完全一致的前端檢查，單筆場次與 batch 共用這一份，不各自維護第二份
  // 時間邏輯（H1.4.12 Phase 3C 稽核要求：先讀後端契約才寫前端檢查）。
  const PPA_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
  function ppaValidatePickupTimes(start, end) {
    if (!start) return 'pickup_start_time 必填';
    if (!end) return 'pickup_end_time 必填';
    if (!PPA_TIME_RE.test(start)) return `pickup_start_time 格式錯誤，需為 HH:mm（收到：${start}）`;
    if (!PPA_TIME_RE.test(end)) return `pickup_end_time 格式錯誤，需為 HH:mm（收到：${end}）`;
    if (end <= start) return 'pickup_end_time 必須晚於 pickup_start_time（不支援跨日取餐）';
    return null; // 通過
  }

  window.ppaSaveSession = async function ppaSaveSession() {
    if (ppaSessionSaving) return;
    const id = document.getElementById('ppa-session-id').value;
    const name = document.getElementById('ppa-session-name').value.trim();
    const campaignId = document.getElementById('ppa-session-campaign').value;
    const locationId = document.getElementById('ppa-session-location').value;
    const date = document.getElementById('ppa-session-date').value;
    const start = document.getElementById('ppa-session-start').value;
    const end = document.getElementById('ppa-session-end').value;
    const openLocal = document.getElementById('ppa-session-order-open').value;
    const cutoffLocal = document.getElementById('ppa-session-order-cutoff').value;
    const maxOrdersRaw = document.getElementById('ppa-session-max-orders').value;
    const status = document.getElementById('ppa-session-status').value;
    const scope = PPA.editingSessionScope;

    if (!name || !campaignId || !locationId || !date || !start || !end || !openLocal || !cutoffLocal) {
      showToast('請完整填寫必填欄位', 'error'); return;
    }
    const timeErr = ppaValidatePickupTimes(start, end);
    if (timeErr) { showToast(timeErr, 'error'); return; }
    if (scope === 'selected' && Object.keys(PPA.selectedProducts).length === 0) {
      showToast('指定商品時至少需選擇一項商品', 'error'); return;
    }

    const body = {
      campaign_id: campaignId,
      name,
      pickup_date: date,
      pickup_start_time: start,
      pickup_end_time: end,
      order_open_at: ppaLocalInputToIso(openLocal),
      order_cutoff_at: ppaLocalInputToIso(cutoffLocal),
      max_orders: maxOrdersRaw === '' ? 0 : parseInt(maxOrdersRaw, 10),
      status,
      product_scope: scope,
    };
    // 只有「真的要新建」或「編輯時使用者真的改了地點」才帶 location_id；
    // 沒改就整個省略這個欄位，而不是送「跟原本一樣的值」——這樣不管後端
    // 用 !== 比對還是用「有沒有這個 key」判斷，行為都清楚、可稽核
    // （H1.4.12 Phase 3C inactive-location snapshot 稽核要求）。
    if (!id || locationId !== PPA.editingSessionOriginalLocationId) {
      body.location_id = locationId;
    }
    if (scope === 'selected') {
      body.products = Object.keys(PPA.selectedProducts).map((pid) => ({
        product_id: Number(pid), enabled: 1, quota_qty: PPA.selectedProducts[pid].quota_qty || 0,
      }));
    }

    const btn = document.getElementById('ppa-session-save-btn');
    ppaSessionSaving = true; btn.disabled = true; btn.textContent = '儲存中…';
    try {
      if (id) {
        body.expected_revision = Number(document.getElementById('ppa-session-revision').value);
        const reason = document.getElementById('ppa-session-change-reason').value.trim();
        if (reason) body.change_reason = reason;
        const ok = await ppaPatchSession(id, body);
        if (ok) ppaCloseSessionForm();
      } else {
        const res = await apiFetch('/api/popup-pickup/sessions', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        const json = await res.json();
        if (!json.success) { showToast(json.message || '儲存失敗', 'error'); return; }
        showToast('已建立場次', 'success');
        ppaCloseSessionForm();
        await ppaAfterMutation();
      }
    } catch (e) {
      showToast('網路錯誤：' + e.message, 'error');
    } finally {
      ppaSessionSaving = false; btn.disabled = false; btn.textContent = '儲存';
    }
  };

  // ── 批次建立場次 ─────────────────────────────────────────────────────
  window.ppaOpenBatchSessionForm = async function ppaOpenBatchSessionForm() {
    await ppaEnsureCoreListsLoaded();
    ppaEnsureCampaignFilterOptions();
    ppaEnsureLocationSelectOptions();
    ['ppa-batch-dates', 'ppa-batch-name', 'ppa-batch-start', 'ppa-batch-end', 'ppa-batch-order-open', 'ppa-batch-order-cutoff', 'ppa-batch-max-orders'].forEach((id) => {
      const el = document.getElementById(id); if (el) el.value = '';
    });
    showModal18('ppa-modal-batch');
  };
  window.ppaCloseBatchSessionForm = function ppaCloseBatchSessionForm() { hideModal18('ppa-modal-batch'); };

  let ppaBatchSaving = false;
  window.ppaSaveBatchSessions = async function ppaSaveBatchSessions() {
    if (ppaBatchSaving) return;
    const campaignId = document.getElementById('ppa-batch-campaign').value;
    const locationId = document.getElementById('ppa-batch-location').value;
    const name = document.getElementById('ppa-batch-name').value.trim();
    const start = document.getElementById('ppa-batch-start').value;
    const end = document.getElementById('ppa-batch-end').value;
    const openTime = document.getElementById('ppa-batch-order-open').value;
    const cutoffTime = document.getElementById('ppa-batch-order-cutoff').value;
    const maxOrdersRaw = document.getElementById('ppa-batch-max-orders').value;
    const datesRaw = document.getElementById('ppa-batch-dates').value;
    const dates = datesRaw.split('\n').map((s) => s.trim()).filter(Boolean);

    if (!campaignId || !locationId || !name || !start || !end || !openTime || !cutoffTime || dates.length === 0) {
      showToast('請完整填寫必填欄位並至少輸入一個日期', 'error'); return;
    }
    const batchTimeErr = ppaValidatePickupTimes(start, end);
    if (batchTimeErr) { showToast(batchTimeErr, 'error'); return; }
    if (dates.length > 100) { showToast('一次最多批次建立 100 筆場次', 'error'); return; }
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    // H1.4.12 Phase 3C Chromium 稽核發現：Date.parse() 對不存在的日期（例如
    // 2/30、非閏年 2/29）不會回傳 NaN，而是靜默捲動成下一個合法日期
    // （2026-02-30 → 2026-03-02），導致這裡原本的 isNaN(Date.parse(d))
    // 完全擋不下不存在的日期。改成嚴格核對年/月/日是否原樣往返一致。
    function ppaIsRealCalendarDate(dStr) {
      const m = dateRe.exec(dStr);
      if (!m) return false;
      const y = Number(dStr.slice(0, 4)), mo = Number(dStr.slice(5, 7)), da = Number(dStr.slice(8, 10));
      const d = new Date(Date.UTC(y, mo - 1, da));
      return d.getUTCFullYear() === y && d.getUTCMonth() === mo - 1 && d.getUTCDate() === da;
    }
    const bad = dates.find((d) => !ppaIsRealCalendarDate(d));
    if (bad) { showToast(`日期格式錯誤或不是有效日期：${bad}`, 'error'); return; }

    const sessions = dates.map((d) => ({
      name,
      location_id: locationId,
      pickup_date: d,
      pickup_start_time: start,
      pickup_end_time: end,
      order_open_at: `${d}T${openTime}:00+08:00`,
      order_cutoff_at: `${d}T${cutoffTime}:00+08:00`,
      max_orders: maxOrdersRaw === '' ? 0 : parseInt(maxOrdersRaw, 10),
      status: 'draft',
      product_scope: 'all_takeout',
    }));

    const btn = document.getElementById('ppa-batch-save-btn');
    ppaBatchSaving = true; btn.disabled = true; btn.textContent = '建立中…';
    try {
      const res = await apiFetch('/api/popup-pickup/sessions/batch', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ campaign_id: campaignId, sessions }),
      });
      const json = await res.json();
      if (!json.success) { showToast(json.message || '批次建立失敗', 'error'); return; }
      showToast(`已建立 ${(json.data || []).length} 筆場次`, 'success');
      ppaCloseBatchSessionForm();
      await ppaAfterMutation();
    } catch (e) {
      showToast('網路錯誤：' + e.message, 'error');
    } finally {
      ppaBatchSaving = false; btn.disabled = false; btn.textContent = '批次建立';
    }
  };

  // ═══════════════════════════════════════════════════════════════════
  // 公開連結／測試
  // ═══════════════════════════════════════════════════════════════════
  window.ppaLoadLinksTab = async function ppaLoadLinksTab() {
    const myGen = ++PPA.gen.links;
    const box = document.getElementById('ppa-links-list');
    // R53：每次進入都重新取得最新活動與場次（不沿用舊快取）；已有內容時靜默更新、不清空畫面。
    const hasContent = !!(box && box.childElementCount && PPA.gen.linksRendered);
    if (box && !hasContent) box.innerHTML = '<div style="text-align:center;padding:40px;color:var(--text-muted,#64748b)">載入中…</div>';
    try {
      await ppaLoadCampaigns({ silent: true });
      if (myGen !== PPA.gen.links) return;
      PPA.gen.linksRendered = true;
      ppaRenderLinksTab();
    } catch (e) {
      if (box) box.textContent = '載入失敗：' + e.message;
    }
  };

  function ppaShareBlockedReason(status, kind) {
    if (status === 'draft') return (kind === 'campaign' ? '活動' : '場次') + '尚未發布（草稿）';
    if (status === 'paused') return (kind === 'campaign' ? '活動' : '場次') + '已暫停';
    if (status === 'cancelled') return '場次已取消';
    if (status === 'archived') return (kind === 'campaign' ? '活動' : '場次') + '已封存';
    return null;
  }

  function ppaRenderLinksTab() {
    const box = document.getElementById('ppa-links-list');
    if (!box) return;
    box.innerHTML = '';
    if (!PPA.enabled) {
      const warn = document.createElement('div');
      warn.style.cssText = 'padding:16px;color:#ffd76a';
      warn.textContent = '快閃取餐總開關目前已關閉，所有公開連結暫時無法使用（資料仍保留）。';
      box.appendChild(warn);
    }
    // 店家入口：/popup-order?store_id=... 已由 public/line-order.html 與
    // /api/line-orders/popup-entry 正式支援（非前端自行拼出的未核准連結）。
    const sid = (window.currentStore && window.currentStore.store_id) || (JSON.parse(localStorage.getItem('pos_store_info') || '{}').store_id) || '';
    if (sid) {
      const storeCard = document.createElement('div');
      storeCard.style.cssText = 'border:1px solid var(--border,#334155);border-radius:8px;padding:12px 16px;margin-bottom:14px';
      const t = document.createElement('div');
      t.style.cssText = 'font-weight:600;margin-bottom:6px';
      t.textContent = '店家入口（顯示本店所有已發布活動）';
      storeCard.appendChild(t);
      const storeUrl = `${location.origin}/popup-order?store_id=${encodeURIComponent(sid)}`;
      storeCard.appendChild(ppaLinkRow('店家入口網址', storeUrl));
      box.appendChild(storeCard);
    }
    if (PPA.joinSessions.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = 'text-align:center;padding:40px;color:var(--text-muted,#64748b)';
      empty.textContent = '尚無任何場次';
      box.appendChild(empty);
      return;
    }
    PPA.joinSessions.forEach((s) => {
      const campaign = PPA.campaigns.find((c) => c.id === s.campaign_id);
      const card = document.createElement('div');
      card.style.cssText = 'border:1px solid var(--border,#334155);border-radius:8px;padding:12px 16px;margin-bottom:10px';

      const title = document.createElement('div');
      title.style.cssText = 'font-weight:600;margin-bottom:6px';
      title.textContent = `${s.name}（${ppaCampaignName(s.campaign_id)}）`;
      card.appendChild(title);

      const blockedReason = ppaShareBlockedReason(s.status, 'session') || (campaign && ppaShareBlockedReason(campaign.status, 'campaign'));
      if (blockedReason) {
        const reason = document.createElement('div');
        reason.style.cssText = 'color:#ffd76a;font-size:13px;margin-bottom:6px';
        reason.textContent = '不可分享：' + blockedReason;
        card.appendChild(reason);
      } else {
        const sessionUrl = `${location.origin}/popup-order?session=${encodeURIComponent(s.public_code)}`;
        card.appendChild(ppaLinkRow('場次直達網址', sessionUrl));
        if (campaign) {
          const campaignUrl = `${location.origin}/popup-order?campaign=${encodeURIComponent(campaign.public_code)}`;
          card.appendChild(ppaLinkRow('活動入口網址', campaignUrl));
        }
        const testWarn = document.createElement('div');
        testWarn.style.cssText = 'font-size:12px;color:#ffd76a;margin-top:6px';
        testWarn.textContent = '測試下單會建立真實測試訂單並占用名額，完成後請取消或作廢。';
        card.appendChild(testWarn);
      }
      box.appendChild(card);
    });
  }

  function ppaLinkRow(label, url) {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px';
    const lbl = document.createElement('span');
    lbl.style.cssText = 'font-size:12px;color:var(--text-secondary,#94a3b8);min-width:88px';
    lbl.textContent = label;
    row.appendChild(lbl);
    const urlSpan = document.createElement('span');
    urlSpan.style.cssText = 'font-size:12px;color:var(--text-muted,#64748b);word-break:break-all;flex:1';
    urlSpan.textContent = url;
    row.appendChild(urlSpan);
    row.appendChild(ppaBtn('複製', () => ppaCopyText(url)));
    row.appendChild(ppaBtn('開啟', () => window.open(url, '_blank', 'noopener,noreferrer')));
    row.appendChild(ppaBtn('QR Code', () => ppaShowQr(url)));
    row.appendChild(ppaBtn('以顧客身分測試', () => window.open(url, '_blank', 'noopener,noreferrer'), { cls: 'btn-primary' }));
    return row;
  }

  window.ppaShowQr = function ppaShowQr(url) {
    document.getElementById('ppa-qr-url').textContent = url;
    const container = document.getElementById('ppa-qr-container');
    container.innerHTML = '';
    showModal18('ppa-modal-qr');
    // 沿用既有本地 vendor QRCode 產生器（同源、可信），不使用第三方未驗證來源
    if (typeof QRCode !== 'undefined') {
      new QRCode(container, { text: url, width: 200, height: 200, correctLevel: QRCode.CorrectLevel.M });
    } else {
      const s = document.createElement('script');
      s.src = '/js/qrcode.min.js';
      s.onload = () => { if (typeof QRCode !== 'undefined') new QRCode(container, { text: url, width: 200, height: 200, correctLevel: QRCode.CorrectLevel.M }); };
      s.onerror = () => { container.textContent = 'QR Code 產生失敗，請使用複製網址功能'; };
      document.head.appendChild(s);
    }
  };
  window.ppaCloseQrModal = function ppaCloseQrModal() { hideModal18('ppa-modal-qr'); };

  // ═══════════════════════════════════════════════════════════════════
  // R53：📦 商品販售管理（以場次為單位；資料只存在快閃 popup_session_product_sales）
  // ═══════════════════════════════════════════════════════════════════
  PPA.sales = { sessionId: '', session: null, items: [], selected: new Set(), loadGen: 0, saving: false, batchInFlight: false, sessions: [] };
  const PPA_SALES_STATUS = { on_sale: '販售中', disabled: '此場次停售', manual_sold_out: '手動售完', sold_out: '已售完', product_unavailable: '商品已下架／不開放外帶' };

  function ppaSalesSetMsg(text, tone) {
    const el = document.getElementById('ppa-sales-msg');
    if (!el) return;
    el.textContent = text || '';
    el.style.color = tone === 'error' ? '#ff9a9a' : (tone === 'ok' ? '#86efac' : 'var(--text-secondary,#94a3b8)');
  }
  async function ppaSalesLoadSessionList() {
    // R54.3：較晚回來的舊回應不得覆蓋較新的場次清單（活動歸屬變更後的販售選單來源）。
    const myGen = PPA.sales.listGen = (PPA.sales.listGen || 0) + 1;
    try {
      const res = await apiFetch('/api/popup-pickup/sessions?limit=100');
      const json = await res.json();
      if (myGen !== PPA.sales.listGen) return;
      if (json.success) PPA.sales.sessions = json.data || [];
    } catch (e) { if (myGen !== PPA.sales.listGen) return; /* 保留舊清單並顯示提示 */ ppaSalesSetMsg('場次清單載入失敗，請稍後再試', 'error'); }
  }
  window.ppaSalesInit = async function ppaSalesInit() {
    ppaSalesBindBatchUi(); // R54.1：批次操作分區與雙向控制（只綁定一次）
    const myEpoch = PPA.epoch;
    await Promise.all([ppaLoadCampaigns({ silent: true }), ppaSalesLoadSessionList()]);
    if (myEpoch !== PPA.epoch) return;
    ppaSalesRefreshSelectors();
  };
  async function ppaSalesRefreshSelectorsAsync() { await ppaSalesLoadSessionList(); ppaSalesRefreshSelectors(); }
  function ppaSalesRefreshSelectors() {
    const csel = document.getElementById('ppa-sales-campaign');
    const ssel = document.getElementById('ppa-sales-session');
    if (!csel || !ssel) return;
    const curC = csel.value;
    csel.textContent = '';
    PPA.campaigns.filter((c) => c.status !== 'archived').forEach((c) => {
      const o = document.createElement('option'); o.value = c.id; o.textContent = c.name + (c.status === 'draft' ? '（草稿）' : ''); csel.appendChild(o);
    });
    if (curC && [...csel.options].some((o) => o.value === curC)) csel.value = curC;
    ppaSalesFillSessions();
  }
  function ppaSalesFillSessions() {
    const csel = document.getElementById('ppa-sales-campaign');
    const ssel = document.getElementById('ppa-sales-session');
    const cur = PPA.sales.sessionId || ssel.value;
    ssel.textContent = '';
    const list = PPA.sales.sessions.filter((x) => x.campaign_id === csel.value);
    if (!list.length) {
      const o = document.createElement('option'); o.value = ''; o.textContent = '此活動尚無場次'; ssel.appendChild(o);
    }
    list.forEach((x) => {
      const o = document.createElement('option'); o.value = x.id;
      o.textContent = `${x.pickup_date} ${x.pickup_start_time}～${x.pickup_end_time} ${x.name}`;
      ssel.appendChild(o);
    });
    if (cur && list.some((x) => x.id === cur)) ssel.value = cur;
    ppaSalesLoad({ silent: PPA.sales.sessionId === ssel.value });
  }
  window.ppaSalesOnCampaignChange = function ppaSalesOnCampaignChange() { PPA.sales.sessionId = ''; ppaSalesFillSessions(); };

  window.ppaSalesLoad = async function ppaSalesLoad(opts) {
    const ssel = document.getElementById('ppa-sales-session');
    const tbody = document.getElementById('ppa-sales-tbody');
    const sid = ssel ? ssel.value : '';
    const myGen = ++PPA.sales.loadGen;
    if (sid !== PPA.sales.sessionId) PPA.sales.selected = new Set();
    PPA.sales.sessionId = sid;
    ppaSalesSwitchReset(); // R54.1：切換活動／場次或重新載入時，雙向控制回中立（不送任何 request）
    if (!sid) { if (tbody) { tbody.textContent = ''; tbody.appendChild(ppaSalesEmptyRow('請先選擇活動與場次')); } ppaSalesUpdateSelected(); return; }
    const silent = !!(opts && opts.silent) && PPA.sales.items.length > 0;
    if (tbody && !silent) { tbody.textContent = ''; tbody.appendChild(ppaSalesEmptyRow('載入中…')); }
    try {
      const res = await apiFetch(`/api/popup-pickup/sessions/${encodeURIComponent(sid)}/sales`);
      const json = await res.json();
      if (myGen !== PPA.sales.loadGen) return;
      if (!json.success) throw new Error(json.message || '載入失敗');
      PPA.sales.session = json.data.session;
      PPA.sales.items = json.data.items || [];
      ppaSalesRender();
    } catch (e) {
      if (myGen !== PPA.sales.loadGen) return;
      if (silent) { ppaSalesSetMsg('重新整理失敗：' + e.message, 'error'); return; }
      if (tbody) { tbody.textContent = ''; tbody.appendChild(ppaSalesEmptyRow('載入失敗：' + e.message)); }
    }
  };
  function ppaSalesEmptyRow(text) {
    const tr = document.createElement('tr'); const td = document.createElement('td');
    td.colSpan = 13; td.style.cssText = 'text-align:center;padding:32px;color:var(--text-muted,#64748b)'; td.textContent = text;
    tr.appendChild(td); return tr;
  }
  function ppaSalesUpdateSelected() {
    const el = document.getElementById('ppa-sales-selected-count');
    if (el) el.textContent = `已選 ${PPA.sales.selected.size} 項`;
    const all = document.getElementById('ppa-sales-check-all');
    if (all) all.checked = PPA.sales.items.length > 0 && PPA.sales.selected.size === PPA.sales.items.length;
    ppaSalesSwitchReset(); // R54.1：勾選變更後雙向控制回中立（不推論、不預先移動）
    ppaSalesRefreshBatchUi();
  }
  window.ppaSalesToggleAll = function ppaSalesToggleAll(on) {
    PPA.sales.selected = new Set(on ? PPA.sales.items.map((x) => x.product_id) : []);
    document.querySelectorAll('#ppa-sales-tbody input.ppa-sales-check').forEach((cb) => { cb.checked = on; });
    ppaSalesUpdateSelected();
  };
  function ppaSalesNumInput(value, label, min) {
    const inp = document.createElement('input');
    inp.type = 'number'; inp.min = String(min || 0); inp.step = '1'; inp.inputMode = 'numeric';
    inp.value = value === null || value === undefined ? '' : String(value);
    inp.setAttribute('aria-label', label);
    inp.style.cssText = 'width:76px;padding:4px 6px;border-radius:6px;background:var(--bg-base,#0f172a);color:var(--text-primary,#f1f5f9);border:1px solid var(--border,#334155)';
    return inp;
  }
  function ppaSalesRender() {
    const tbody = document.getElementById('ppa-sales-tbody');
    const hint = document.getElementById('ppa-sales-session-hint');
    if (hint && PPA.sales.session) {
      const st = PPA.sales.session;
      hint.textContent = `${PPA_EFFECTIVE_LABEL[st.effective_state] || ''}${st.product_scope === 'selected' ? '｜指定商品場次' : '｜所有外帶商品場次'}`;
    }
    // R54：勾選規則——重新載入／儲存／批次之後一律保留勾選，只移除已不在此場次清單中的商品。
    const listed = new Set(PPA.sales.items.map((x) => x.product_id));
    PPA.sales.selected = new Set([...PPA.sales.selected].filter((id) => listed.has(id)));
    if (!tbody) return;
    const y = window.scrollY;
    tbody.textContent = '';
    if (!PPA.sales.items.length) { tbody.appendChild(ppaSalesEmptyRow('此場次目前沒有可販售的商品')); ppaSalesUpdateSelected(); return; }
    PPA.sales.items.forEach((it) => {
      const tr = document.createElement('tr');
      tr.setAttribute('data-product-id', String(it.product_id));
      const ckTd = document.createElement('td');
      const ck = document.createElement('input'); ck.type = 'checkbox'; ck.className = 'ppa-sales-check';
      ck.setAttribute('aria-label', `選取 ${it.name}`); ck.checked = PPA.sales.selected.has(it.product_id);
      ck.addEventListener('change', () => { if (ck.checked) PPA.sales.selected.add(it.product_id); else PPA.sales.selected.delete(it.product_id); ppaSalesUpdateSelected(); });
      ckTd.appendChild(ck); tr.appendChild(ckTd);

      const nameTd = document.createElement('td');
      const wrap = document.createElement('div'); wrap.style.cssText = 'display:flex;align-items:center;gap:8px;min-width:140px';
      const thumb = document.createElement('div');
      thumb.style.cssText = 'width:40px;height:40px;border-radius:6px;flex:0 0 40px;background:#334155 center/cover no-repeat';
      if (it.image_url && /^\/(?!\/)/.test(it.image_url)) thumb.style.backgroundImage = `url("${it.image_url.replace(/["\\]/g, '')}")`;
      thumb.setAttribute('aria-hidden', 'true');
      const nm = document.createElement('span'); nm.textContent = it.name; nm.style.fontWeight = '600';
      wrap.appendChild(thumb); wrap.appendChild(nm); nameTd.appendChild(wrap); tr.appendChild(nameTd);
      tr.appendChild(ppaTd(`$${it.price}`));

      const enTd = document.createElement('td');
      const en = document.createElement('input'); en.type = 'checkbox'; en.checked = !!it.sale_enabled; en.setAttribute('aria-label', `${it.name} 此場次販售`);
      en.addEventListener('change', () => ppaSalesSave([{ product_id: it.product_id, sale_enabled: en.checked }], en, () => { en.checked = !en.checked; }));
      enTd.appendChild(en); tr.appendChild(enTd);

      const modeTd = document.createElement('td');
      const mode = document.createElement('select'); mode.setAttribute('aria-label', `${it.name} 庫存模式`);
      [['unlimited', '不限量'], ['limited', '限量']].forEach(([v, l]) => { const o = document.createElement('option'); o.value = v; o.textContent = l; mode.appendChild(o); });
      mode.value = it.stock_mode;
      modeTd.appendChild(mode); tr.appendChild(modeTd);

      const totTd = document.createElement('td');
      const tot = ppaSalesNumInput(it.stock_mode === 'limited' ? it.stock_total : '', `${it.name} 總販售數量`, 0);
      tot.disabled = it.stock_mode !== 'limited';
      totTd.appendChild(tot); tr.appendChild(totTd);
      mode.addEventListener('change', () => { tot.disabled = mode.value !== 'limited'; if (mode.value === 'unlimited') ppaSalesSave([{ product_id: it.product_id, stock_mode: 'unlimited' }], mode, () => { mode.value = it.stock_mode; tot.disabled = it.stock_mode !== 'limited'; }); else tot.focus(); });

      tr.appendChild(ppaTd(String(it.reserved)));
      tr.appendChild(ppaTd(String(it.committed)));
      tr.appendChild(ppaTd(it.stock_mode === 'limited' ? String(it.remaining) : '不限量'));

      const limTd = document.createElement('td');
      const lim = ppaSalesNumInput(it.per_order_limit || '', `${it.name} 每筆限購`, 0);
      lim.placeholder = '不限';
      limTd.appendChild(lim); tr.appendChild(limTd);

      const stTd = ppaTd(PPA_SALES_STATUS[it.status] || it.status);
      if (it.status !== 'on_sale') stTd.style.color = '#ffd76a';
      tr.appendChild(stTd);

      const opTd = document.createElement('td');
      opTd.appendChild(ppaBtn('儲存', (ev) => {
        const patch = { product_id: it.product_id, stock_mode: mode.value };
        if (mode.value === 'limited') {
          const n = Number(tot.value);
          if (tot.value === '' || !Number.isSafeInteger(n) || n < 0) { ppaSalesSetMsg(`「${it.name}」總販售數量必須是 0 以上整數`, 'error'); tot.focus(); return; }
          patch.stock_total = n;
        }
        const ln = lim.value === '' ? 0 : Number(lim.value);
        if (!Number.isSafeInteger(ln) || ln < 0) { ppaSalesSetMsg(`「${it.name}」每筆限購必須是 0 以上整數（0 或空白為不限）`, 'error'); lim.focus(); return; }
        patch.per_order_limit = ln;
        ppaSalesSave([patch], ev.currentTarget);
      }, { cls: 'btn-primary' }));
      if (it.manual_sold_out) opTd.appendChild(ppaBtn('恢復販售', (ev) => ppaSalesSave([{ product_id: it.product_id, manual_sold_out: false }], ev.currentTarget)));
      else opTd.appendChild(ppaBtn('手動售完', (ev) => ppaSalesSave([{ product_id: it.product_id, manual_sold_out: true }], ev.currentTarget)));
      tr.appendChild(opTd);
      tr.appendChild(ppaTd(it.updated_at ? ppaFmtDT(it.updated_at) : '—'));
      tbody.appendChild(tr);
    });
    ppaSalesUpdateSelected();
    if (Math.abs(window.scrollY - y) > 1) window.scrollTo(window.scrollX, y);
  }

  // 寫入一律等 API 成功後才更新畫面；失敗時保留舊資料並顯示原因（含「低於已使用量」）。
  // R54：單筆儲存改為依序排隊（不再因上一筆仍在進行而無聲丟棄／還原）；每筆在送出前讓已發出的載入失效，
  // 避免較晚回來的舊 GET 蓋掉寫入結果。批次進行中時不接受單筆變更（還原並明確提示）。
  PPA.sales.pending = 0;
  PPA.sales.queue = Promise.resolve();
  function ppaSalesSave(items, btn, revert) {
    if (PPA.sales.batchInFlight) {
      if (typeof revert === 'function') revert();
      ppaSalesSetMsg('批次操作處理中，這次變更未送出，請稍候再操作', 'error');
      return Promise.resolve(false);
    }
    const sid = PPA.sales.sessionId;
    if (!sid) return Promise.resolve(false);
    PPA.sales.pending += 1;
    PPA.sales.saving = true;
    if (btn) btn.disabled = true;
    const run = () => ppaSalesSaveNow(sid, items, btn, revert);
    const p = PPA.sales.queue.then(run, run);
    PPA.sales.queue = p.catch(() => {});
    return p.finally(() => {
      PPA.sales.pending -= 1;
      PPA.sales.saving = PPA.sales.pending > 0;
      if (btn && document.body.contains(btn)) btn.disabled = false;
    });
  }
  async function ppaSalesSaveNow(sid, items, btn, revert) {
    PPA.sales.loadGen += 1;
    ppaSalesSetMsg(PPA.sales.pending > 1 ? `儲存中…（尚有 ${PPA.sales.pending - 1} 筆排隊）` : '儲存中…');
    try {
      const res = await apiFetch(`/api/popup-pickup/sessions/${encodeURIComponent(sid)}/sales`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items }),
      });
      const json = await res.json();
      if (!json.success) {
        const rej = json.rejected && json.rejected[0];
        const it = rej && PPA.sales.items.find((x) => x.product_id === rej.product_id);
        ppaSalesSetMsg((it ? `「${it.name}」` : '') + (json.message || '儲存失敗'), 'error');
        if (typeof revert === 'function') revert();
        return false;
      }
      if (sid !== PPA.sales.sessionId) return true;
      PPA.sales.loadGen += 1;
      PPA.sales.session = json.data.session;
      PPA.sales.items = json.data.items || [];
      ppaSalesRender();
      const names = items.map((x) => { const it = PPA.sales.items.find((y) => y.product_id === x.product_id); return it ? `「${it.name}」` : ''; }).filter(Boolean);
      ppaSalesSetMsg(`已儲存 ${json.data.updated} 項${names.length === 1 ? names[0] : ''}${PPA.sales.pending > 1 ? `（尚有 ${PPA.sales.pending - 1} 筆排隊）` : ''}`, 'ok');
      return true;
    } catch (e) {
      ppaSalesSetMsg('網路錯誤，未儲存：' + e.message, 'error');
      if (typeof revert === 'function') revert();
      return false;
    }
  }

  // R54：批次操作＝一次 bulk request（POST /sessions/:id/sales/batch）、單一交易、整批成功或整批不變。
  // 確認視窗列出場次、動作與選取數量；送出後鎖定批次列防連點；完成後顯示真實的選取／變更／未變更數，
  // 並靜默重新抓取目前場次（不整頁 reload）。失敗時保留畫面與勾選，顯示可操作的錯誤。
  // R54.2：販售狀態用語改為「販售／停售」；both＝「確認設定」一次套用總販售數量與每筆限購（同一 request、同一交易）。
  const PPA_SALES_BATCH_ACTIONS = { enable: 'enable', disable: 'disable', total: 'set_total', limit: 'set_limit', both: 'set_total_and_limit' };
  const PPA_SALES_BATCH_LABEL = { enable: '販售', disable: '停售', set_total: '批次設定總販售數量', set_limit: '批次設定每筆限購', set_total_and_limit: '確認設定' };
  const ppaSalesLimitText = (n) => (n === 0 ? '不限' : `${n} 份／筆`);
  function ppaSalesSetBatchBusy(on) {
    document.querySelectorAll('#ppa-sales-batchbar button').forEach((b) => { b.disabled = !!on; });
    ppaSalesRefreshBatchUi(); // R54.1：結束後依選取／輸入重新計算 disabled；進行中顯示處理中
  }
  function ppaSalesBatchErrorText(json) {
    const nameOf = (pid) => { const it = PPA.sales.items.find((x) => x.product_id === pid); return it ? `「${it.name}」` : `商品 #${pid}`; };
    const base = (json && json.message) || '批次操作失敗';
    if (json && Array.isArray(json.rejected) && json.rejected.length) return `${base}：${json.rejected.slice(0, 5).map((r) => `${nameOf(r.product_id)}（已使用 ${r.used}）`).join('、')}。勾選已保留，請調整後再試。`;
    if (json && Array.isArray(json.product_ids) && json.product_ids.length) return `${base}：${json.product_ids.slice(0, 5).map(nameOf).join('、')}。勾選已保留，請重新整理場次後再試。`;
    return `${base}。勾選已保留。`;
  }
  window.ppaSalesBatch = async function ppaSalesBatch(kind) {
    const action = PPA_SALES_BATCH_ACTIONS[kind];
    if (!action) return;
    if (PPA.sales.batchInFlight) { ppaSalesSetMsg('批次操作處理中，請稍候', 'error'); return; }
    const sid = PPA.sales.sessionId;
    if (!sid || !PPA.sales.session) { ppaSalesSetMsg('請先選擇活動與場次', 'error'); return; }
    const ids = PPA.sales.items.map((x) => x.product_id).filter((id) => PPA.sales.selected.has(id));
    if (!ids.length) { ppaSalesSetMsg('請先勾選商品', 'error'); return; }
    let value;
    let valueText = '';
    if (action === 'set_total') {
      const v = document.getElementById('ppa-sales-batch-total').value; const n = Number(v);
      if (v === '' || !Number.isSafeInteger(n) || n < 0) { ppaSalesSetMsg('批次數量必須是 0 以上整數', 'error'); return; }
      value = n; valueText = `為 ${n} 份（限量）`;
    } else if (action === 'set_limit') {
      const v = document.getElementById('ppa-sales-batch-limit').value; const n = v === '' ? 0 : Number(v);
      if (!Number.isSafeInteger(n) || n < 0) { ppaSalesSetMsg('每筆限購必須是 0 以上整數（0 為不限）', 'error'); return; }
      value = n; valueText = n === 0 ? '為不限' : `為每筆最多 ${n} 份`;
    } else if (action === 'set_total_and_limit') {
      // 兩個欄位都先通過前端驗證（規則與個別按鈕完全相同）才開確認視窗；任一失敗都不送出、不更新任何商品。
      const tv = document.getElementById('ppa-sales-batch-total').value; const tn = Number(tv);
      const lv = document.getElementById('ppa-sales-batch-limit').value; const ln = lv === '' ? 0 : Number(lv);
      const errs = [];
      if (tv === '' || !Number.isSafeInteger(tn) || tn < 0) errs.push('總販售數量必須是 0 以上整數');
      if (!Number.isSafeInteger(ln) || ln < 0) errs.push('每筆限購必須是 0 以上整數（0 或空白為不限）');
      if (errs.length) { ppaSalesSetMsg(`${errs.join('；')}。確認設定未送出，沒有任何商品被修改。`, 'error'); return; }
      value = { stock_total: tn, per_order_limit: ln };
    }
    const st = PPA.sales.session;
    const label = PPA_SALES_BATCH_LABEL[action];
    const sessText = `${st.name || ''}（${st.pickup_date || ''} ${st.pickup_start_time || ''}～${st.pickup_end_time || ''}）`;
    const isStatus = action === 'enable' || action === 'disable';
    let confirmText;
    if (isStatus) confirmText = `確定要將此場次選取的 ${ids.length} 項商品設為「${label}」嗎？\n\n場次：${sessText}\n動作：${label}\n選取商品：${ids.length} 項`;
    else if (action === 'set_total_and_limit') confirmText = `確定要同時套用以下設定嗎？\n\n場次：${sessText}\n選取商品：${ids.length} 項\n總販售數量：${value.stock_total} 份\n每筆限購：${ppaSalesLimitText(value.per_order_limit)}`;
    else confirmText = `場次：${sessText}\n動作：${label}${valueText}\n選取商品：${ids.length} 項\n\n確定要執行嗎？`;
    if (!confirm(confirmText)) return;
    if (PPA.sales.batchInFlight) { ppaSalesSetMsg('批次操作處理中，請稍候', 'error'); return; }
    PPA.sales.batchInFlight = true;
    ppaSalesSetBatchBusy(true);
    // 上一筆單筆儲存仍在進行時，等它完成再送出批次（最多 20 秒），不無聲丟棄。
    if (PPA.sales.saving) {
      ppaSalesSetMsg('等待上一筆儲存完成…');
      const t0 = Date.now();
      while (PPA.sales.saving && Date.now() - t0 < 20000) await new Promise((r) => setTimeout(r, 50));
    }
    if (PPA.sales.saving || sid !== PPA.sales.sessionId) {
      PPA.sales.batchInFlight = false; ppaSalesSetBatchBusy(false);
      ppaSalesSetMsg('上一筆儲存尚未完成或場次已切換，批次未送出（勾選已保留），請稍後再試', 'error');
      return;
    }
    ppaSalesSetBatchBusy(true);
    PPA.sales.loadGen += 1; // 讓送出前已發出的載入失效（避免舊資料覆蓋）
    const doingText = isStatus ? `設為「${label}」` : label;
    ppaSalesSetMsg(`${doingText}處理中…（${ids.length} 項）`);
    try {
      const body = { action, product_ids: ids };
      if (action === 'set_total_and_limit') { body.stock_total = value.stock_total; body.per_order_limit = value.per_order_limit; }
      else if (value !== undefined) body.value = value;
      const res = await apiFetch(`/api/popup-pickup/sessions/${encodeURIComponent(sid)}/sales/batch`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!json || !json.success || !json.data) { ppaSalesSetMsg(ppaSalesBatchErrorText(json), 'error'); return; }
      const d = json.data;
      if (sid === PPA.sales.sessionId) {
        PPA.sales.session = d.session;
        PPA.sales.items = d.items || [];
        ppaSalesRender();
      }
      const countText = `選取 ${d.selected_count} 項，變更 ${d.changed_count} 項，未變更 ${d.unchanged_count} 項（原本已是此設定）。勾選已保留。`;
      let okText;
      if (isStatus) okText = `已設為「${label}」：${countText}`;
      else if (action === 'set_total_and_limit') okText = `已同時套用（總販售數量：${value.stock_total} 份；每筆限購：${ppaSalesLimitText(value.per_order_limit)}）：${countText}`;
      else okText = `${label}完成：${countText}`;
      ppaSalesSetMsg(okText, 'ok');
      if (sid === PPA.sales.sessionId) {
        await ppaSalesLoad({ silent: true });
        ppaSalesSetMsg(okText, 'ok');
      }
    } catch (e) {
      ppaSalesSetMsg('網路錯誤，無法確認批次結果：' + e.message + '。勾選已保留，請重新選擇場次確認。', 'error');
    } finally {
      PPA.sales.batchInFlight = false;
      ppaSalesSetBatchBusy(false);
    }
  };

  // ═══════════════════════════════════════════════════════════════════
  // R54.2：「販售狀態」兩段膠囊（左 ✓ 販售／右 ✕ 停售）＋「確認設定」共同設定
  // 這個控制是「對勾選商品執行哪一個動作」，不代表商品目前狀態（勾選的商品可能同時有販售中與停售）：
  // 平常兩邊都未選取；點選後先顯示綠色／紅色，再開確認視窗；確認／取消／成功／失敗／切換場次／
  // 勾選變更之後都回到未選取。點擊、觸控（tap）、鍵盤都只走同一個 ppaSalesSwitchCommit()，
  // 再呼叫既有的 ppaSalesBatch('enable'|'disable')（request、確認、鎖、靜默重抓完全沿用）。
  // commit lock 在確認視窗開啟「之前」就上鎖：快速連點只會產生一次確認與最多一次 request。
  // ═══════════════════════════════════════════════════════════════════
  const PPA_SW_HELP_TEXT = '按「✓ 販售」讓勾選商品在此場次販售，按「✕ 停售」讓它們在此場次停售；按下後會先確認';
  const PPA_SW_LABEL = { enable: '販售', disable: '停售' };
  const PPA_SW = { state: 'neutral', busy: false, bound: false };
  function ppaSalesSwitchEls() {
    const root = document.getElementById('ppa-sales-status-switch');
    if (!root) return null;
    return {
      root,
      en: document.getElementById('ppa-sales-batch-enable'),
      dis: document.getElementById('ppa-sales-batch-disable'),
      help: document.getElementById('ppa-bsw-help'),
      live: document.getElementById('ppa-bsw-live'),
    };
  }
  function ppaSalesSwitchSet(state, opts) {
    const e = ppaSalesSwitchEls();
    if (!e || !e.en || !e.dis) return;
    PPA_SW.state = state === 'enable' || state === 'disable' ? state : 'neutral';
    e.root.dataset.state = PPA_SW.state;
    e.en.setAttribute('aria-checked', PPA_SW.state === 'enable' ? 'true' : 'false');
    e.dis.setAttribute('aria-checked', PPA_SW.state === 'disable' ? 'true' : 'false');
    // roving tabindex：整個控制只有一個 tab stop；未選取時跟著目前 focus 的那一側
    const stopOnDis = PPA_SW.state === 'disable' || (PPA_SW.state === 'neutral' && document.activeElement === e.dis);
    e.en.tabIndex = stopOnDis ? -1 : 0;
    e.dis.tabIndex = stopOnDis ? 0 : -1;
    if (e.live && !(opts && opts.silent)) {
      e.live.textContent = PPA_SW.state === 'neutral' ? '已取消選取' : `已選擇「${PPA_SW_LABEL[PPA_SW.state]}」，按 Enter 開啟確認，按 Esc 取消`;
    }
  }
  function ppaSalesSwitchReset() {
    if (PPA_SW.busy) return;
    ppaSalesSwitchSet('neutral', { silent: true });
  }
  function ppaSalesBatchInputState() {
    const tEl = document.getElementById('ppa-sales-batch-total');
    const lEl = document.getElementById('ppa-sales-batch-limit');
    const tv = tEl ? tEl.value : ''; const tn = Number(tv);
    const lv = lEl ? lEl.value : ''; const ln = lv === '' ? 0 : Number(lv);
    // 與 ppaSalesBatch() 的驗證規則完全相同（總數量必填 0 以上整數；限購空白＝0＝不限）
    return { totalOk: tv !== '' && Number.isSafeInteger(tn) && tn >= 0, totalEmpty: tv === '', limitOk: Number.isSafeInteger(ln) && ln >= 0, total: tn, limit: ln };
  }
  // 依「是否選了商品／輸入是否有效／批次是否進行中」更新各區按鈕的 disabled 與可讀提示。
  function ppaSalesRefreshBatchUi() {
    const bar = document.getElementById('ppa-sales-batchbar');
    if (!bar) return;
    const inFlight = !!PPA.sales.batchInFlight;
    const locked = inFlight || PPA_SW.busy; // 販售狀態等待確認期間，其他批次按鈕也一起鎖住
    const hasSess = !!(PPA.sales.sessionId && PPA.sales.session);
    const n = hasSess ? PPA.sales.items.filter((x) => PPA.sales.selected.has(x.product_id)).length : 0;
    const none = n === 0;
    const inp = ppaSalesBatchInputState();
    const setText = (id, t) => { const el = document.getElementById(id); if (el && el.textContent !== t) el.textContent = t; };
    const e = ppaSalesSwitchEls();
    if (e && e.en && e.dis) {
      const off = inFlight || none;
      e.en.disabled = off; e.dis.disabled = off;
      e.root.setAttribute('aria-disabled', off ? 'true' : 'false');
      const processing = inFlight && PPA_SW.busy;
      e.root.setAttribute('aria-busy', processing ? 'true' : 'false');
      if (e.help) e.help.textContent = processing ? `設為「${PPA_SW_LABEL[PPA_SW.state] || ''}」處理中…請稍候` : (none ? '請先勾選商品' : PPA_SW_HELP_TEXT);
    }
    const tb = document.getElementById('ppa-sales-batch-total-btn');
    if (tb) tb.disabled = locked || none || !inp.totalOk;
    const lb = document.getElementById('ppa-sales-batch-limit-btn');
    if (lb) lb.disabled = locked || none || !inp.limitOk;
    const cb = document.getElementById('ppa-sales-batch-both-btn');
    if (cb) cb.disabled = locked || none || !inp.totalOk || !inp.limitOk;
    const ab = document.getElementById('ppa-sales-apply-open');
    if (ab) ab.disabled = locked;
    setText('ppa-bb-hint', none ? '請先勾選要批次設定的商品' : '');
    setText('ppa-bb-total-hint', none ? '請先勾選商品' : (inp.totalOk ? '' : (inp.totalEmpty ? '請輸入 0 以上整數' : '總販售數量必須是 0 以上整數')));
    setText('ppa-bb-limit-hint', none ? '請先勾選商品' : (inp.limitOk ? '空白或 0 為不限' : '每筆限購必須是 0 以上整數（0 或空白為不限）'));
    let comboHint;
    if (none) comboHint = '請先勾選商品';
    else if (!inp.totalOk) comboHint = inp.totalEmpty ? '請先填寫總販售數量' : '總販售數量必須是 0 以上整數';
    else if (!inp.limitOk) comboHint = '每筆限購必須是 0 以上整數（0 或空白為不限）';
    else comboHint = `將套用：總販售數量 ${inp.total} 份；每筆限購 ${inp.limit === 0 ? '不限' : `${inp.limit} 份／筆`}`;
    setText('ppa-bb-combo-hint', comboHint);
  }
  function ppaSalesSwitchWaitPaint() {
    // 讓綠色／紅色狀態（0.15 秒變色）完整畫出來，再開啟會阻塞畫面的確認視窗。
    // 使用者設定減少動態效果時沒有 transition，只等兩個畫面。
    let reduce = false;
    try { reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) { /* 無 matchMedia */ }
    return new Promise((resolve) => setTimeout(resolve, reduce ? 34 : 240));
  }
  async function ppaSalesSwitchCommit(dir) {
    if (dir !== 'enable' && dir !== 'disable') return;
    if (PPA_SW.busy || PPA.sales.batchInFlight) return;
    const e = ppaSalesSwitchEls();
    if (!e || !e.en || e.en.disabled || e.dis.disabled) return;
    PPA_SW.busy = true; // commit lock：確認視窗開啟之前就上鎖
    const btn = dir === 'enable' ? e.en : e.dis;
    const hadFocus = e.root.contains(document.activeElement);
    ppaSalesSwitchSet(dir, { silent: true });
    ppaSalesRefreshBatchUi();
    try {
      await ppaSalesSwitchWaitPaint();
      await window.ppaSalesBatch(dir);
    } catch (err) {
      ppaSalesSetMsg('批次操作失敗：' + ((err && err.message) || err) + '。勾選已保留。', 'error');
    } finally {
      PPA_SW.busy = false;
      ppaSalesRefreshBatchUi();
      if (hadFocus && !btn.disabled && !e.root.contains(document.activeElement)) {
        try { btn.focus({ preventScroll: true }); } catch (_) { btn.focus(); }
      }
      ppaSalesSwitchSet('neutral', { silent: true }); // 成功／失敗／取消都回到未選取
    }
  }
  function ppaSalesBindBatchUi() {
    if (PPA_SW.bound) return;
    const e = ppaSalesSwitchEls();
    if (!e || !e.en || !e.dis) return;
    PPA_SW.bound = true;
    ['ppa-sales-batch-total', 'ppa-sales-batch-limit'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('input', ppaSalesRefreshBatchUi);
    });
    const root = e.root;
    // 滑鼠點擊、手指點按、輔助技術啟動都會產生 click；鍵盤 Enter／Space 由 keydown 處理（並取消原生 click）。
    [e.en, e.dis].forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ppaSalesSwitchCommit(btn.dataset.dir);
      });
    });
    root.addEventListener('keydown', (ev) => {
      const k = ev.key;
      const prev = k === 'ArrowLeft' || k === 'ArrowUp';
      const next = k === 'ArrowRight' || k === 'ArrowDown';
      const act = k === 'Enter' || k === ' ' || k === 'Spacebar';
      const esc = k === 'Escape' || k === 'Esc';
      if (!prev && !next && !act && !esc) return;
      if (PPA_SW.busy || PPA.sales.batchInFlight || e.en.disabled) { if (!esc) ev.preventDefault(); return; }
      if (prev) { ev.preventDefault(); ppaSalesSwitchSet('enable'); e.en.focus(); }
      else if (next) { ev.preventDefault(); ppaSalesSwitchSet('disable'); e.dis.focus(); }
      else if (esc) { if (PPA_SW.state !== 'neutral') { ev.preventDefault(); ppaSalesSwitchSet('neutral'); } }
      else {
        ev.preventDefault();
        const dir = PPA_SW.state !== 'neutral' ? PPA_SW.state : (document.activeElement === e.dis ? 'disable' : (document.activeElement === e.en ? 'enable' : null));
        if (dir) ppaSalesSwitchCommit(dir);
      }
    });
    root.addEventListener('keyup', (ev) => { if (ev.key === ' ' || ev.key === 'Spacebar' || ev.key === 'Enter') ev.preventDefault(); });
    // roving tabindex：未選取時，focus 移到哪一側（滑鼠、程式、輔助技術），tab stop 就跟到哪一側
    root.addEventListener('focusin', (ev) => {
      if (PPA_SW.state !== 'neutral' || (ev.target !== e.en && ev.target !== e.dis)) return;
      e.en.tabIndex = ev.target === e.en ? 0 : -1;
      e.dis.tabIndex = ev.target === e.dis ? 0 : -1;
    });
    root.addEventListener('focusout', (ev) => {
      if (PPA_SW.busy) return;
      if (ev.relatedTarget && root.contains(ev.relatedTarget)) return;
      if (PPA_SW.state !== 'neutral') ppaSalesSwitchSet('neutral', { silent: true });
    });
    ppaSalesSwitchSet('neutral', { silent: true });
    ppaSalesRefreshBatchUi();
  }

  // ── 套用到其他場次 ────────────────────────────────────────────────
  // R54.4：預覽（dry_run）＝後端權威判定。依每個目標場次的預覽結果：
  //   skipped（不可套用）→ checkbox 停用並顯示原因；failed → 顯示失敗原因；
  //   unchanged → 已是相同設定；updated → 將更新 N 項。
  // 只有「已勾選且預計會更新」的場次 ≥1 才可按「確認套用」；送出時只送已勾選且非 skipped 的場次。
  // 結果只依後端 summary：updated_sessions > 0 才是成功（含跳過／失敗時為「部分套用完成」）。
  PPA.sales.apply = { gen: 0, preview: new Map(), pending: false, inFlight: false, sourceId: '', productIds: [], lastOk: false };
  function ppaSalesApplyEls() {
    return {
      box: document.getElementById('ppa-sales-apply-targets'),
      out: document.getElementById('ppa-sales-apply-preview'),
      result: document.getElementById('ppa-sales-apply-result'),
      btn: document.getElementById('ppa-sales-apply-btn'),
      inc: document.getElementById('ppa-sales-apply-include-open'),
    };
  }
  function ppaSalesApplyFields() {
    const fields = [...document.querySelectorAll('.ppa-sales-apply-field')].filter((x) => x.checked).map((x) => x.value);
    if (fields.includes('stock_total')) fields.push('stock_mode');
    return fields;
  }
  function ppaSalesApplyCheckedIds() {
    return [...document.querySelectorAll('.ppa-sales-apply-target')].filter((x) => x.checked && !x.disabled).map((x) => x.value);
  }
  function ppaSalesApplyTargetLabel(t) {
    const x = PPA.sales.sessions.find((y) => y.id === t.session_id);
    return x ? `${x.name}（${x.pickup_date}）` : `${t.name || t.session_id}${t.pickup_date ? `（${t.pickup_date}）` : ''}`;
  }
  // 依目前預覽結果更新每列狀態、checkbox 停用與「確認套用」按鈕。
  function ppaSalesApplyRefreshUi() {
    const A = PPA.sales.apply;
    const e = ppaSalesApplyEls();
    if (!e.box || !e.btn) return;
    const includeOpen = !!(e.inc && e.inc.checked);
    e.box.querySelectorAll('.ppa-sales-apply-row').forEach((row) => {
      const cb = row.querySelector('.ppa-sales-apply-target');
      const note = row.querySelector('.ppa-sales-apply-note');
      const t = A.preview.get(cb.value);
      let text = ''; let tone = '';
      if (!t) { cb.disabled = A.pending; text = A.pending ? '檢查中…' : ''; }
      else if (t.outcome === 'skipped') {
        cb.checked = false; cb.disabled = true; tone = 'skip';
        text = (t.state === 'ordering_open' && !includeOpen) ? '下單中，未勾選允許覆寫，因此不會套用' : `不會套用：${t.reason}`;
      } else {
        cb.disabled = false;
        if (t.outcome === 'failed') { tone = 'fail'; text = `無法套用：${(t.reasons || [t.reason]).join('；')}`; }
        else if (t.outcome === 'unchanged') { tone = 'same'; text = '已是相同設定，不會變更'; }
        else { tone = 'ok'; text = `可套用：將更新 ${t.changed_products} 項商品`; }
      }
      row.dataset.outcome = t ? t.outcome : '';
      note.dataset.tone = tone;
      note.textContent = text;
      note.style.color = tone === 'skip' ? '#fbbf24' : (tone === 'fail' ? '#ff9a9a' : (tone === 'ok' ? '#86efac' : 'var(--text-secondary,#94a3b8)'));
    });
    const checked = ppaSalesApplyCheckedIds();
    const willUpdate = checked.filter((id) => { const t = A.preview.get(id); return t && t.outcome === 'updated'; });
    const fields = ppaSalesApplyFields();
    let msg;
    if (!fields.length) msg = '請至少勾選一個套用欄位';
    else if (A.pending) msg = '試算中…';
    else if (!A.lastOk) msg = A.lastError || '預覽失敗，請稍後再試';
    else if (![...A.preview.values()].some((t) => t.outcome !== 'skipped')) msg = '沒有可套用的場次';
    else if (!checked.length) msg = '沒有可套用的場次：請勾選可套用的目標場次';
    else if (!willUpdate.length) {
      msg = checked.every((id) => { const t = A.preview.get(id); return t && t.outcome === 'unchanged'; })
        ? '勾選的場次已是相同設定，不需要再套用' : '沒有可套用的場次（勾選的場次無法套用）';
    } else msg = `預覽（尚未寫入）：將更新 ${willUpdate.length} 個場次`;
    if (e.out) { e.out.style.whiteSpace = 'pre-line'; e.out.textContent = msg; }
    const off = A.inFlight || A.pending || !fields.length || !A.lastOk || willUpdate.length === 0;
    e.btn.disabled = off;
    e.btn.style.opacity = off ? '0.45' : '';
    e.btn.style.cursor = off ? 'not-allowed' : '';
  }
  window.ppaSalesOpenApply = function ppaSalesOpenApply() {
    const ids = [...PPA.sales.selected];
    if (!PPA.sales.sessionId) { ppaSalesSetMsg('請先選擇來源場次', 'error'); return; }
    if (!ids.length) { ppaSalesSetMsg('請先勾選要套用的商品', 'error'); return; }
    if (PPA.sales.apply.inFlight) return;
    const A = PPA.sales.apply;
    A.sourceId = PPA.sales.sessionId; A.productIds = ids; A.preview = new Map(); A.lastOk = false; A.lastError = '';
    const e = ppaSalesApplyEls();
    e.box.textContent = '';
    if (e.result) { e.result.textContent = ''; e.result.dataset.tone = ''; e.result.style.display = 'none'; }
    const others = PPA.sales.sessions.filter((x) => x.id !== A.sourceId);
    if (!others.length) e.box.textContent = '沒有其他場次';
    others.forEach((x) => {
      const row = document.createElement('div'); row.className = 'ppa-sales-apply-row'; row.style.cssText = 'margin:4px 0;font-size:13px';
      const lab = document.createElement('label'); lab.style.cssText = 'display:block';
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.className = 'ppa-sales-apply-target'; cb.value = x.id; cb.disabled = true;
      cb.addEventListener('change', ppaSalesApplyRefreshUi);
      lab.appendChild(cb);
      lab.appendChild(document.createTextNode(` ${ppaCampaignName(x.campaign_id)}｜${x.pickup_date} ${x.pickup_start_time} ${x.name}（${PPA_EFFECTIVE_LABEL[x.effective_state] || PPA_STATUS_LABEL[x.status] || ''}）`));
      const note = document.createElement('div'); note.className = 'ppa-sales-apply-note'; note.style.cssText = 'margin-left:22px;font-size:12px';
      row.appendChild(lab); row.appendChild(note);
      e.box.appendChild(row);
    });
    const src = PPA.sales.sessions.find((x) => x.id === A.sourceId);
    document.getElementById('ppa-sales-apply-summary').textContent = `來源場次：${src ? src.name : ''}｜將套用 ${ids.length} 項商品的設定`;
    showModal18('ppa-modal-sales-apply');
    ppaSalesApplyPreview();
  };
  window.ppaSalesCloseApply = function ppaSalesCloseApply() { hideModal18('ppa-modal-sales-apply'); };
  // 以「全部其他場次」試算一次：取得每個場次是否可套用與原因（後端權威），較晚回來的舊結果一律丟棄。
  window.ppaSalesApplyPreview = async function ppaSalesApplyPreview() {
    const A = PPA.sales.apply;
    const e = ppaSalesApplyEls();
    const all = [...document.querySelectorAll('.ppa-sales-apply-target')].map((x) => x.value);
    const fields = ppaSalesApplyFields();
    const myGen = ++A.gen;
    if (!all.length || !fields.length) { A.pending = false; A.lastOk = !!all.length; A.preview = new Map(); ppaSalesApplyRefreshUi(); return; }
    A.pending = true;
    ppaSalesApplyRefreshUi();
    try {
      const res = await apiFetch('/api/popup-pickup/sales/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        source_session_id: A.sourceId, product_ids: A.productIds, target_session_ids: all, fields, include_open: !!(e.inc && e.inc.checked), dry_run: true,
      }) });
      const json = await res.json();
      if (myGen !== A.gen) return;
      if (!json || !json.success) { A.lastOk = false; A.lastError = (json && json.message) || '試算失敗'; A.preview = new Map(); return; }
      A.preview = new Map((json.data.targets || []).map((t) => [t.session_id, t]));
      A.lastOk = true; A.lastError = '';
    } catch (err) {
      if (myGen !== A.gen) return;
      A.lastOk = false; A.lastError = '網路錯誤：' + err.message; A.preview = new Map();
    } finally {
      if (myGen === A.gen) { A.pending = false; ppaSalesApplyRefreshUi(); }
    }
  };
  function ppaSalesApplyResultText(data) {
    const s = data.summary;
    const head = s.updated_sessions === 0 ? '未套用任何場次' : (data.outcome === 'partial' ? '部分套用完成' : '套用完成');
    const lines = [head, `已更新：${s.updated_sessions} 個場次`];
    if (s.updated_sessions > 0) lines.push(`已更新商品：${s.updated_products} 項`);
    if (s.unchanged_sessions > 0) lines.push(`未變更：${s.unchanged_sessions} 個場次（已是相同設定）`);
    lines.push(`跳過：${s.skipped_sessions} 個場次`);
    if (s.failed_sessions > 0) lines.push(`失敗：${s.failed_sessions} 個場次`);
    const detail = (data.targets || []).filter((t) => t.outcome === 'skipped' || t.outcome === 'failed')
      .map((t) => `${t.name || t.session_id}：${t.outcome === 'failed' ? '失敗－' : ''}${(t.reasons && t.reasons.length ? t.reasons : [t.reason]).join('；')}`);
    if (detail.length) lines.push('', ...detail);
    return lines.join('\n');
  }
  // 套用後核對：重新讀取每個被更新的目標場次，確認選定欄位與套用結果一致（DB 權威）。
  async function ppaSalesApplyVerifyTargets(targetIds, productIds, fields, expected) {
    const bad = [];
    await Promise.all(targetIds.map(async (tid) => {
      try {
        const res = await apiFetch(`/api/popup-pickup/sessions/${encodeURIComponent(tid)}/sales`);
        const json = await res.json();
        if (!json.success) { bad.push(tid); return; }
        const byId = new Map((json.data.items || []).map((x) => [x.product_id, x]));
        const ok = productIds.every((pid) => {
          const want = expected.get(pid); const got = byId.get(pid);
          if (!want || !got) return false;
          if (fields.includes('sale_enabled') && got.sale_enabled !== want.sale_enabled) return false;
          if (fields.includes('stock_total') && (got.stock_mode !== want.stock_mode || (got.stock_total || 0) !== (want.stock_total || 0))) return false;
          if (fields.includes('per_order_limit') && (got.per_order_limit || 0) !== (want.per_order_limit || 0)) return false;
          return true;
        });
        if (!ok) bad.push(tid);
      } catch (_) { bad.push(tid); }
    }));
    return bad;
  }
  window.ppaSalesConfirmApply = async function ppaSalesConfirmApply() {
    const A = PPA.sales.apply;
    const e = ppaSalesApplyEls();
    if (A.inFlight || A.pending || e.btn.disabled) return; // 同步鎖：快速雙擊只會有一次有效 request
    const fields = ppaSalesApplyFields();
    const checked = ppaSalesApplyCheckedIds().filter((id) => { const t = A.preview.get(id); return t && t.outcome !== 'skipped'; });
    const willUpdate = checked.filter((id) => A.preview.get(id).outcome === 'updated');
    if (!fields.length || !willUpdate.length) { ppaSalesApplyRefreshUi(); return; }
    A.inFlight = true;
    e.btn.disabled = true;
    try {
      const names = willUpdate.map((id) => `・${ppaSalesApplyTargetLabel(A.preview.get(id))}`);
      const others = checked.length - willUpdate.length;
      const msg = `確定要將 ${A.productIds.length} 項商品設定套用到以下 ${willUpdate.length} 個場次嗎？\n${names.join('\n')}`
        + (others ? `\n\n另有 ${others} 個勾選的場次已是相同設定或無法套用，不會被修改。` : '')
        + '\n\n已保留／已成立數量、既有訂單與場次資料不會改變。';
      if (!confirm(msg)) return;
      const sourceId = A.sourceId;
      let json;
      try {
        const res = await apiFetch('/api/popup-pickup/sales/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
          source_session_id: sourceId, product_ids: A.productIds, target_session_ids: checked, fields, include_open: !!(e.inc && e.inc.checked), confirm: true,
        }) });
        json = await res.json();
      } catch (err) {
        ppaSalesApplyShowResult('網路錯誤，無法確認套用結果：' + err.message + '。請重新開啟此視窗確認各場次設定。', 'none');
        return;
      }
      if (!json || !json.success) { ppaSalesApplyShowResult('套用失敗，未修改任何場次：' + ((json && json.message) || '未知錯誤'), 'none'); return; }
      const data = json.data;
      const tone = data.summary.updated_sessions === 0 ? 'none' : (data.outcome === 'partial' ? 'partial' : 'ok');
      ppaSalesApplyShowResult(ppaSalesApplyResultText(data), tone);
      if (tone === 'ok') showToast(`套用完成：已更新 ${data.summary.updated_sessions} 個場次`, 'success');
      else if (tone === 'partial') showToast(`部分套用完成：已更新 ${data.summary.updated_sessions} 個場次，請查看原因`, 'info');
      else showToast('未套用任何場次', 'error');
      // 套用後同步（靜默、不整頁 reload）：來源場次、販售場次清單、活動清單；再核對被更新的目標場次。
      const updatedIds = (data.targets || []).filter((t) => t.outcome === 'updated').map((t) => t.session_id);
      await ppaAfterMutation();
      if (updatedIds.length) {
        let expected = new Map();
        try {
          const sr = await apiFetch(`/api/popup-pickup/sessions/${encodeURIComponent(sourceId)}/sales`);
          const sj = await sr.json();
          if (sj.success) expected = new Map((sj.data.items || []).map((x) => [x.product_id, x]));
        } catch (_) { /* 讀不到來源時，下方核對會標示不一致 */ }
        const bad = await ppaSalesApplyVerifyTargets(updatedIds, A.productIds, fields, expected);
        if (bad.length) ppaSalesApplyShowResult(ppaSalesApplyResultText(data) + `\n\n⚠ 重新讀取後有 ${bad.length} 個場次的設定與預期不一致，請重新整理後確認。`, 'partial');
      }
      if (A.sourceId === sourceId) ppaSalesApplyPreview(); // 以最新資料重算各場次狀態（剛更新的場次會顯示「已是相同設定」）
    } finally {
      A.inFlight = false;
      ppaSalesApplyRefreshUi();
    }
  };
  function ppaSalesApplyShowResult(text, tone) {
    const el = ppaSalesApplyEls().result;
    if (!el) return;
    el.style.display = 'block';
    el.dataset.tone = tone;
    el.textContent = text;
    el.style.whiteSpace = 'pre-line';
    el.style.borderColor = tone === 'ok' ? '#22c55e' : (tone === 'partial' ? '#f59e0b' : '#64748b');
    el.style.color = tone === 'ok' ? '#86efac' : (tone === 'partial' ? '#fcd34d' : 'var(--text-primary,#f1f5f9)');
  }
  PPA.salesRefreshSessions = ppaSalesRefreshSelectorsAsync;

})();


// ══════════════════════════════════════════════════════════════════════
// R54.4／MBV2-HF1-C6.3 延伸：今日販售管理「批次販售狀態」＋「本次通知方式」
//   - 勾選沿用商品列 .lpm-chk（只取目前畫面上已勾選者；重新整理／換分頁時表格重畫即清空勾選，不保留看不到的舊選取）。
//   - 開啟確認視窗時固定：商品 ID 清單、店別、狀態、通知方式與 op_key；先呼叫預覽取得每項商品的相關欄位指紋，按「確認套用」才一次送出。
//   - 舊回應（關閉／重開視窗、換店、重新載入）只丟棄畫面更新，不顯示成功提示、不清除新的勾選；已送出的請求可能已在伺服器完成，
//     因此重新開啟後以同一 op_key 重送只會取回第一次結果，不會重做。
// ══════════════════════════════════════════════════════════════════════
const _BSS_STATUS_LABEL = { available: '正常販售', sold_out_today: '今日完售', paused: '暫停販售', sold_out_indefinitely: '長期下架' };
const _BSS_MODE_LABEL = { inherit: '沿用現有設定', batch_merge: '本批次合併通知', per_item: '本批次逐品通知' };
const _BSS_MODE_DESC = {
  inherit: '依目前全店設定處理：合併開啟時，約 60 秒內的自動通知可能與其他操作的商品合併；關閉時逐商品發送。',
  batch_merge: '只合併這次勾選、且實際恢復可訂並參與自動通知的商品；不與其他操作或一般自動通知混在一起（約 60 秒後送出）。',
  per_item: '這次符合條件的商品各自發送，不進入約 60 秒的合併等待。',
};
const _BSS_REASON = {
  not_restore_status: '設為非「正常販售」，不發恢復通知', unchanged: '狀態未變更（不補發）', not_participating: '商品未參與自動通知',
  not_orderable_after_change: '變更後仍不可訂購，或可訂日期沒有提早（沒有恢復事件）', send_disabled: '「補貨通知發送」總開關關閉', config_incomplete: '必要設定不完整',
  auto_disabled: '「恢復販售時自動發送補貨通知」未開啟', merge_disabled: '合併開關未開啟（本批次合併不可用，未改成逐品）', candidate: '可能建立通知（送出前仍重新核對）',
};
const _bssReason = (r) => _BSS_REASON[r] || (typeof _rmReason === 'function' ? _rmReason(r) : r) || r;
let _bssGen = 0;            // 視窗世代：開啟、關閉、重新載入都會改變；舊回應比對不符即丟棄
let _bssCfg = null;         // 目前店別的合併／自動／總開關（只用於標示可用選項；後端仍以當下規則判定）
let _bssCfgSeq = 0;
let _bssCtx = null;         // 目前視窗固定的操作內容
function _bssStoreId() { return (window.currentStore && window.currentStore.store_id) || ''; }
function _bssNewKey() {
  try { if (window.crypto && crypto.randomUUID) return 'bss_' + crypto.randomUUID().replace(/-/g, ''); } catch (e) {}
  let k = 'bss_'; for (let i = 0; i < 32; i++) k += Math.floor(Math.random() * 16).toString(16); return k;
}
async function lpmBssRefreshCfg() {
  const seq = ++_bssCfgSeq; const store = _bssStoreId();
  try {
    const res = await apiFetch('/api/product-demand-admin/restock/auto/merge');
    const json = res && typeof res.json === 'function' ? await res.json() : null;
    if (seq !== _bssCfgSeq || store !== _bssStoreId()) return; // 舊回應
    _bssCfg = json && json.success ? json.data : null;
  } catch (e) { if (seq === _bssCfgSeq) _bssCfg = null; }
  _bssApplyCfg();
}
function _bssApplyCfg() {
  const r = document.querySelector('input[name="lpm-bss-mode"][value="batch_merge"]');
  const l = document.getElementById('lpm-bss-mode-merge-l');
  const hint = document.getElementById('lpm-bss-hint');
  const mergeOn = !!(_bssCfg && _bssCfg.enabled);
  if (r) {
    r.disabled = !mergeOn;
    if (!mergeOn && r.checked) { r.checked = false; const inh = document.querySelector('input[name="lpm-bss-mode"][value="inherit"]'); if (inh) inh.checked = true; }
  }
  if (l) { l.style.opacity = mergeOn ? '1' : '.45'; l.title = mergeOn ? '只合併這次勾選且實際恢復可訂的商品' : '請先在「補貨登記」開啟「同一位顧客的補貨通知合併發送」'; }
  if (hint) {
    const notes = ['只變更勾選商品的販售狀態；未勾選商品不受影響。通知方式只屬於這一次操作，不會改變全店設定或商品是否參與自動通知。'];
    if (!mergeOn) notes.push('「本批次合併通知」需先開啟全店的合併發送開關。');
    if (_bssCfg && !_bssCfg.auto_enabled) notes.push('目前未開啟「恢復販售時自動發送補貨通知」：只會變更狀態，不會排定通知。');
    else if (_bssCfg && !_bssCfg.send_enabled) notes.push('目前「補貨通知發送」總開關關閉：只會變更狀態，不會排定通知。');
    hint.textContent = notes.join(' ');
  }
}
function _bssModal() {
  let m = document.getElementById('lpm-bss-modal');
  if (m) return m;
  m = document.createElement('div');
  m.id = 'lpm-bss-modal';
  m.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);display:none;align-items:flex-start;justify-content:center;z-index:9000;overflow:auto;padding:24px 10px';
  m.innerHTML = '<div id="lpm-bss-box" role="dialog" aria-modal="true" aria-labelledby="lpm-bss-title" style="background:var(--bg-card,#1e293b);color:var(--text-primary,#f1f5f9);border:1px solid var(--border,#334155);border-radius:12px;max-width:640px;width:100%;padding:16px 18px;box-sizing:border-box"></div>';
  document.body.appendChild(m);
  return m;
}
function lpmBssClose() {
  _bssGen++; _bssCtx = null;
  const m = document.getElementById('lpm-bss-modal'); if (m) m.style.display = 'none';
}
function _bssRender(html) { const m = _bssModal(); m.style.display = 'flex'; document.getElementById('lpm-bss-box').innerHTML = html; }
function _bssCurrent(gen, store) { return gen === _bssGen && store === _bssStoreId() && !!_bssCtx; }
async function _bssJson(res) {
  if (res && typeof res.json === 'function') { const j = await res.json().catch(() => null); return { status: res.status, json: j }; }
  if (res && res.body) return { status: res.status || 0, json: res.body };
  return { status: (res && res.status) || 0, json: null };
}
async function lpmBssOpen() {
  const ids = lpmGetSelected();
  if (!ids.length) { showToast('請先勾選要變更販售狀態的商品', 'error'); return; }
  const st = document.querySelector('input[name="lpm-bss-status"]:checked');
  if (!st) { showToast('請選擇要套用的販售狀態', 'error'); return; }
  const md = document.querySelector('input[name="lpm-bss-mode"]:checked');
  const mode = md ? md.value : 'inherit';
  const gen = ++_bssGen; const store = _bssStoreId();
  _bssCtx = { gen, store, ids: ids.slice(), sale_status: st.value, notify_mode: mode, op_key: _bssNewKey(), expected: null, preview: null, sending: false };
  _bssRender('<div style="padding:20px;text-align:center;color:var(--text-muted,#64748b)">讀取確認清單中…</div>');
  let r;
  try { r = await _bssJson(await apiFetch('/api/products/batch-sale-status/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ product_ids: _bssCtx.ids, sale_status: _bssCtx.sale_status, notify_mode: _bssCtx.notify_mode }) })); }
  catch (e) { if (_bssCurrent(gen, store)) _bssRenderError('無法取得確認清單（網路錯誤），未做任何變更。'); return; }
  if (!_bssCurrent(gen, store)) return; // 視窗已關閉、重開或換店 → 丟棄
  if (!r.json || !r.json.success) { _bssRenderError((r.json && r.json.message) || '無法取得確認清單，未做任何變更。'); return; }
  const pv = r.json.data; _bssCtx.preview = pv; _bssCtx.expected = {};
  for (const it of pv.items) _bssCtx.expected[String(it.product_id)] = it.fingerprint;
  _bssRenderConfirm();
}
function _bssRenderError(msg) {
  _bssRender(`<div id="lpm-bss-title" style="font-weight:700;margin-bottom:8px">批次販售狀態</div><div id="lpm-bss-err" style="color:#ef4444;font-size:13px;margin-bottom:12px">${escHtml(msg)}</div>
    <div style="text-align:right"><button class="btn-secondary" onclick="lpmBssClose()">關閉</button></div>`);
}
function _bssNotifyLine(plan, mode) {
  if (!plan) return '';
  const blk = (plan.blockers || []).map(_bssReason);
  return blk.length ? `<div id="lpm-bss-blockers" style="color:#f59e0b;font-size:12px;margin-top:6px">⚠ 本次不會排定通知：${escHtml(blk.join('、'))}（狀態仍會套用）</div>` :
    `<div style="color:var(--text-muted,#64748b);font-size:12px;margin-top:6px">${escHtml(_BSS_MODE_DESC[mode] || '')}</div>`;
}
function _bssRenderConfirm(conflictMsg) {
  const c = _bssCtx; const pv = c.preview;
  const rows = pv.items.map((it) => `<tr data-pid="${it.product_id}">
      <td style="padding:5px 6px;border-bottom:1px solid var(--border,#334155)">${escHtml(it.name)}</td>
      <td style="padding:5px 6px;border-bottom:1px solid var(--border,#334155);white-space:nowrap">${escHtml(it.from_label)} → <b>${escHtml(it.to_label)}</b>${it.changed ? '' : ' <span style="color:var(--text-muted,#64748b)">（不變）</span>'}</td>
      <td style="padding:5px 6px;border-bottom:1px solid var(--border,#334155);font-size:11px;color:var(--text-muted,#64748b)">${escHtml(_bssReason(it.notify_hint))}</td></tr>`).join('');
  _bssRender(`<div id="lpm-bss-title" style="font-weight:700;font-size:15px;margin-bottom:6px">確認批次販售狀態</div>
    <div style="font-size:13px;margin-bottom:4px">商品 <b id="lpm-bss-n">${pv.counts.selected}</b> 項（將變更 ${pv.counts.will_change} 項、不變 ${pv.counts.unchanged} 項）→ <b>${escHtml(pv.sale_status_label)}</b></div>
    <div style="font-size:13px">本次通知方式：<b id="lpm-bss-mode-label">${escHtml(pv.notify_mode_label)}</b></div>
    ${_bssNotifyLine(pv.notify, pv.notify_mode)}
    ${conflictMsg ? `<div id="lpm-bss-conflict" style="color:#ef4444;font-size:12px;margin-top:8px">${escHtml(conflictMsg)}</div>` : ''}
    <div style="max-height:46vh;overflow:auto;margin-top:10px;border:1px solid var(--border,#334155);border-radius:8px">
      <table id="lpm-bss-list" style="width:100%;border-collapse:collapse;font-size:12px"><thead><tr style="text-align:left"><th style="padding:5px 6px">商品</th><th style="padding:5px 6px">狀態</th><th style="padding:5px 6px">通知</th></tr></thead><tbody>${rows}</tbody></table>
    </div>
    <div style="font-size:11px;color:var(--text-muted,#64748b);margin-top:8px">按「確認套用」後才會變更；未勾選的商品不受影響。設定成功不等於 LINE 已受理，也不等於顧客已收到。</div>
    <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;margin-top:12px">
      <button class="btn-secondary" id="lpm-bss-cancel" onclick="lpmBssClose()">取消</button>
      <button id="lpm-bss-confirm" onclick="lpmBssSubmit()" style="padding:8px 16px;background:#06C755;color:#fff;border:none;border-radius:8px;font-weight:700;cursor:pointer">確認套用</button>
    </div>`);
}
async function lpmBssSubmit() {
  const c = _bssCtx; if (!c || c.sending) return; // 防連按（伺服器另以 op_key 保證不重做）
  const gen = c.gen, store = c.store;
  c.sending = true;
  const btn = document.getElementById('lpm-bss-confirm'); if (btn) { btn.disabled = true; btn.textContent = '套用中…'; }
  const body = { op_key: c.op_key, product_ids: c.ids, sale_status: c.sale_status, notify_mode: c.notify_mode, expected: c.expected };
  let r;
  try { r = await _bssJson(await apiFetch('/api/products/batch-sale-status', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })); }
  catch (e) {
    if (!_bssCurrent(gen, store)) return;
    c.sending = false;
    _bssRender(`<div id="lpm-bss-title" style="font-weight:700;margin-bottom:8px">結果未確認</div>
      <div id="lpm-bss-unknown" style="font-size:13px;margin-bottom:12px">網路中斷，無法確認是否已套用。可按「重試」以同一操作識別重送：若伺服器已完成，只會取回第一次的結果，不會重複套用。</div>
      <div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn-secondary" onclick="lpmBssClose();loadLineProductsPage()">關閉並重新整理</button>
      <button id="lpm-bss-retry" onclick="lpmBssSubmit()" style="padding:8px 16px;background:#0ea5e9;color:#fff;border:none;border-radius:8px;font-weight:700;cursor:pointer">重試</button></div>`);
    return;
  }
  if (!_bssCurrent(gen, store)) return; // 舊回應：不寫入新畫面、不提示、不清除新勾選
  c.sending = false;
  const j = r.json || {};
  if (r.status === 409 && j.code === 'CONFLICT') {
    const names = (j.conflicts || []).map((x) => x.name).join('、');
    _bssRenderConflict(`${j.message || '有商品在確認後已被修改，整批未套用。'}${names ? '（' + names + '）' : ''}`);
    return;
  }
  if (!j.success) { _bssRenderError(`${j.message || '套用失敗'}（整批未套用）`); return; }
  _bssRenderResult(j.data);
  // 同一畫面、同一店：更新商品列（重畫會清除本次勾選，操作已完成）
  loadLineProductsPage();
  showToast(j.data.replayed ? '此操作先前已完成，已顯示原結果' : `✅ 已套用 ${j.data.counts.applied} 項（不變 ${j.data.counts.unchanged} 項）`, 'success');
  setTimeout(() => _bssPollDetail(gen, store, j.data.op_uuid), 1800);
}
function _bssRenderConflict(msg) {
  _bssRender(`<div id="lpm-bss-title" style="font-weight:700;margin-bottom:8px">需要重新確認</div><div id="lpm-bss-conflict" style="color:#ef4444;font-size:13px;margin-bottom:12px">${escHtml(msg)}</div>
    <div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn-secondary" onclick="lpmBssClose()">關閉</button>
    <button id="lpm-bss-reconfirm" onclick="lpmBssReconfirm()" style="padding:8px 16px;background:#0ea5e9;color:#fff;border:none;border-radius:8px;font-weight:700;cursor:pointer">重新確認</button></div>`);
}
async function lpmBssReconfirm() {
  // 以同一份商品清單重新預覽（新的操作識別；不沿用舊指紋）
  const c = _bssCtx; if (!c) return;
  const gen = ++_bssGen; const store = _bssStoreId();
  _bssCtx = { ...c, gen, store, op_key: _bssNewKey(), expected: null, preview: null, sending: false };
  _bssRender('<div style="padding:20px;text-align:center;color:var(--text-muted,#64748b)">重新讀取確認清單中…</div>');
  let r;
  try { r = await _bssJson(await apiFetch('/api/products/batch-sale-status/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ product_ids: _bssCtx.ids, sale_status: _bssCtx.sale_status, notify_mode: _bssCtx.notify_mode }) })); }
  catch (e) { if (_bssCurrent(gen, store)) _bssRenderError('無法取得確認清單（網路錯誤），未做任何變更。'); return; }
  if (!_bssCurrent(gen, store)) return;
  if (!r.json || !r.json.success) { _bssRenderError((r.json && r.json.message) || '無法取得確認清單，未做任何變更。'); return; }
  _bssCtx.preview = r.json.data; _bssCtx.expected = {};
  for (const it of r.json.data.items) _bssCtx.expected[String(it.product_id)] = it.fingerprint;
  _bssRenderConfirm('商品資料已更新，請重新確認下列清單。');
}
function _bssRenderResult(d, detail) {
  const applied = d.items.filter((i) => i.changed);
  const unchanged = d.items.filter((i) => !i.changed);
  const sched = d.items.filter((i) => i.notify && i.notify.scheduled);
  const none = d.items.filter((i) => i.changed && i.notify && !i.notify.scheduled);
  const li = (arr, f) => arr.length ? `<ul style="margin:4px 0 0 18px;padding:0">${arr.map(f).join('')}</ul>` : '<div style="color:var(--text-muted,#64748b);margin-left:4px">—</div>';
  let evHtml = '';
  if (detail) {
    const evs = detail.events || [];
    // 依取餐方式逐行呈現：加入／排入幾位、該方式的排除原因（同一登記在另一方式已占名額時，後端記為「已在其他批次處理」）
    const MODE = { takeout: '外帶', delivery: '外送' };
    const modeLine = (dd) => {
      const ex = Object.entries(dd.exclusions || {}).filter(([, v]) => Number(v) > 0).map(([k, v]) => `${_RN_EXCL_LABEL[k] || _bssReason(k)} ${v}`);
      const n = dd.result === 'merged' ? `加入合併 ${dd.joined || 0} 位` : (dd.result === 'batch' ? `排入逐品發送 ${dd.queued || 0} 位` : (dd.result === 'existing_batch' ? '沿用既有批次' : (dd.reason ? _bssReason(dd.reason) : '未發送')));
      return `${MODE[dd.mode] || dd.mode || ''}${dd.date ? ' ' + dd.date : ''}：${n}${ex.length ? '；排除：' + ex.join('、') : ''}`;
    };
    evHtml = `<div id="lpm-bss-events" style="margin-top:10px;font-size:12px"><div style="font-weight:700;font-size:13px">通知處理結果（後端實際狀態）${detail.pending_events ? '：處理中…' : ''}</div>${li(evs, (e) => {
      const lines = (e.details || []).filter((dd) => dd && dd.mode).map(modeLine);
      const stLabel = e.status === 'completed' && e.notify_mode === 'batch_merge' ? '已加入本批次合併群組' : (_RA_STATUS[e.status] || e.status);
      return `<li data-ev="${escAttr(e.event_uuid)}">${escHtml(e.product_name)}：${escHtml(stLabel)}${e.reason ? '（' + escHtml(_bssReason(e.reason)) + '）' : ''}${lines.length ? '<br><span style="color:var(--text-muted,#64748b)">' + lines.map(escHtml).join('<br>') + '</span>' : ''}</li>`;
    })}${(detail.groups || []).length ? `<div style="margin-top:6px">本批次合併群組：${detail.groups.map((g) => `${escHtml(g.member)} ${escHtml(_RM_STATUS[g.status] || g.status)}（${g.products.filter((p) => p.status === 'active').length} 項）`).join('；')}</div>` : ''}</div>`;
  }
  _bssRender(`<div id="lpm-bss-title" style="font-weight:700;font-size:15px;margin-bottom:6px">批次販售狀態：結果${d.replayed ? '（先前已完成的同一操作）' : ''}</div>
    <div style="font-size:12px;color:var(--text-muted,#64748b)">狀態：${escHtml(d.sale_status_label)}　本次通知方式：${escHtml(d.notify_mode_label)}</div>
    ${(d.notify && d.notify.blockers && d.notify.blockers.length) ? `<div id="lpm-bss-blockers" style="color:#f59e0b;font-size:12px;margin-top:6px">⚠ 本次未排定通知：${escHtml(d.notify.blockers.map(_bssReason).join('、'))}</div>` : ''}
    <div id="lpm-bss-result" style="font-size:13px;margin-top:8px;display:grid;gap:8px">
      <div id="lpm-bss-r-applied"><b>狀態已套用（${applied.length}）</b>${li(applied, (i) => `<li>${escHtml(i.name)}：${escHtml(_BSS_STATUS_LABEL[i.from] || i.from)} → ${escHtml(_BSS_STATUS_LABEL[i.to] || i.to)}</li>`)}</div>
      <div id="lpm-bss-r-unchanged"><b>未變更（${unchanged.length}）</b>${li(unchanged, (i) => `<li>${escHtml(i.name)}</li>`)}</div>
      <div id="lpm-bss-r-pending"><b>待處理通知（${sched.length}）</b>${li(sched, (i) => `<li>${escHtml(i.name)}</li>`)}</div>
      <div id="lpm-bss-r-none"><b>未排定通知／原因（${none.length}）</b>${li(none, (i) => `<li>${escHtml(i.name)}：${escHtml(_bssReason(i.notify.reason))}</li>`)}</div>
    </div>${evHtml}
    <div style="font-size:11px;color:var(--text-muted,#64748b);margin-top:8px">${escHtml(d.note || '')}</div>
    <div style="text-align:right;margin-top:12px"><button class="btn-secondary" id="lpm-bss-done" onclick="lpmBssClose()">關閉</button></div>`);
  if (_bssCtx) _bssCtx.result = d;
}
async function _bssPollDetail(gen, store, opUuid, n) {
  if (!_bssCurrent(gen, store) || !opUuid) return;
  let r; try { r = await _bssJson(await apiFetch('/api/products/batch-sale-status/' + encodeURIComponent(opUuid))); } catch (e) { return; }
  if (!_bssCurrent(gen, store) || !r.json || !r.json.success || !_bssCtx.result) return;
  _bssRenderResult(_bssCtx.result, r.json.data);
  if (r.json.data.pending_events && (n || 0) < 5) setTimeout(() => _bssPollDetail(gen, store, opUuid, (n || 0) + 1), 1500);
}
