// public/js/line-member-gate.js — fix18-10-hotfix25｜LINE 會員登入共用模組
// （點餐／宅配共用同一套 LINE 會員資料 × 登入後返回原入口）
//
// 共用模組，供 line-order.html 與 line-shipping.html 共同載入。
// 只負責：LIFF 初始化／登入、與後端 /api/line-member/verify 溝通、Gate UI
// 顯示/關閉、member_session 的本地儲存與讀取。不判斷金額/付款狀態/訂單是否
// 成立（那些仍由後端負責）；任何失敗都不得拋出例外阻擋點餐流程。
//
// localStorage key：line_member_session_${store_id}
// 只保存：member_session（後端簽章過的短效 token）、遮罩後的 profile、
// is_friend、expires_at、gate 狀態。絕不保存 Access Token / ID Token /
// Channel Secret / 完整 line_user_id。
//
// fix18-10-hotfix25：新增「共用登入返回機制」——
//   - 會員身分本來就已經共用（同一 liff_id / channel_id / line_members 主檔，
//     見 routes/line-member.js、utils/db.js 的 UNIQUE(store_id, line_user_id)）。
//   - LIFF 登入原本就是用 liff.login({redirectUri: 目前網址}) 導回原頁，本次
//     再加上 sessionStorage 備援（避免特定瀏覽器/LINE App 內建瀏覽器忽略
//     redirectUri 的邊界情況），並新增：回來後自動完成驗證（不需要使用者
//     再按一次登入）、一次性參數清除、登入中旗標＋逾時，避免無限跳轉/循環。

'use strict';
(function (global) {

  // fix18-10-hotfix26-I（Regression 修正）：本模組同時要能在真實瀏覽器與
  // Node.js（node --check／smoke test 用簡化版 window mock）執行。任何
  // document/window 專屬 API（addEventListener／clipboard／history／
  // location／sessionStorage／localStorage 等）都不可在 module top-level
  // 假設一定存在，一律先用 hasDOM／個別 typeof 檢查，找不到就安全略過，
  // 不得丟出例外中斷整支模組載入。
  const hasDOM = typeof global !== 'undefined' && typeof global.document !== 'undefined';

  // ── sessionStorage keys（共用登入返回機制，需求文件二）────────────
  const RETURN_URL_KEY = 'line_member_return_url';
  const RETURN_STORE_KEY = 'line_member_return_store_id';
  const LOGIN_IN_PROGRESS_KEY = 'line_member_login_in_progress';
  const LOGIN_ATTEMPTED_KEY_PREFIX = 'line_member_login_attempted_';
  const LOGIN_IN_PROGRESS_TIMEOUT_MS = 2 * 60 * 1000; // hotfix25 修訂：2 分鐘逾時，避免卡死

  // fix18-10-hotfix26-G（需求文件五／十七～二十三）：從外部「加入／解除封鎖官方
  // 帳號」頁面返回時，需要自動重新查詢好友狀態；以及 ID Token 過期時最多自動
  // 重新登入一次，避免無限跳轉迴圈。都用 sessionStorage 記錄，同一瀏覽器分頁
  // 內有效，不落地到 localStorage（不需要跨分頁/長期保存）。
  const AWAITING_FRIENDSHIP_RETURN_KEY = 'line_friendship_recheck_required';
  const REAUTH_ATTEMPTED_KEY = 'line_friend_reauth_attempted';

  // fix18-10-hotfix26-I（需求文件六／十一）：Facebook／Instagram 內建瀏覽器
  // 環境切換時，只允許轉傳這些「非敏感、不會被拿來偽造身分」的參數，絕不轉傳
  // Token／Session／任意來源網址。
  const SAFE_FORWARD_PARAMS = [
    'store_id', 'line_gate_return',
    'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
    'fbclid', 'gclid', 'cart_id', 'order_type',
  ];
  // 切換到外部瀏覽器前記錄的暫存狀態（只存 store_id／gate_stage／建立時間／
  // 已經過安全驗證的 return_url，不存購物車內容本身——購物車由既有
  // ORDER_CART_KEY 機制自然保留，不需要在這裡重複保存）。
  const EXTERNAL_LOGIN_PENDING_KEY = 'line_member_external_login_pending';
  const EXTERNAL_LOGIN_PENDING_MAX_AGE_MS = 15 * 60 * 1000; // 需求文件十二：15 分鐘

  // 允許自動返回的系統內頁（需求文件三）。可依實際專案頁面擴充。
  const ALLOWED_RETURN_PATHS = new Set([
    '/line-order.html',
    '/line-shipping.html',
    '/member.html',
    '/coupons.html',
  ]);

  // 登入完成返回後應移除的一次性／測試／LINE Login callback 參數，避免重複
  // 觸發登入或無限循環（需求文件四／十三）。不動 store_id、商品 id、優惠券
  // code、取餐方式等既有購物流程參數。
  const TRANSIENT_RETURN_PARAMS = [
    'member_gate_test', 'line_login', 'login_required',
    'login_callback', 'code', 'state', 'liff.state',
  ];

  function getCurrentStoreId() {
    try {
      return new URLSearchParams(window.location.search).get('store_id') || '';
    } catch (e) { return ''; }
  }

  function loadLiffSdk() {
    return new Promise((resolve, reject) => {
      if (global.liff) return resolve(global.liff);
      const s = document.createElement('script');
      s.src = 'https://static.line-scdn.net/liff/edge/2/sdk.js';
      s.onload = () => resolve(global.liff);
      s.onerror = () => reject(new Error('LIFF SDK 載入失敗'));
      document.head.appendChild(s);
    });
  }

  function sessionKey(storeId) { return 'line_member_session_' + storeId; }

  function getMemberSession(storeId) {
    try {
      const raw = localStorage.getItem(sessionKey(storeId));
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (!data || !data.member_session || !data.expires_at) return null;
      if (Date.now() > Number(data.expires_at)) { clearMemberSession(storeId); return null; }
      return data;
    } catch (e) { return null; }
  }

  function saveMemberSession(storeId, data) {
    try {
      localStorage.setItem(sessionKey(storeId), JSON.stringify({
        member_session: data.member_session,
        display_name: data.member ? data.member.display_name : '',
        picture_url: data.member ? data.member.picture_url : '',
        line_user_id_masked: data.member ? data.member.line_user_id_masked : '',
        // fix18-10-hotfix26-B：改用共用 normalizeServerFriendStatus()，同時支援
        // is_friend／friend_status 兩種回應欄位，行為與 verify 呼叫端一致。
        is_friend: normalizeServerFriendStatus(data),
        is_blocked: data.member ? data.member.is_blocked : false,
        // member_session 內部已含 expires_at，這裡另外存一份給前端快速判斷（24hr）
        expires_at: Date.now() + 24 * 60 * 60 * 1000,
      }));
    } catch (e) { /* storage 失敗不影響流程 */ }
  }

  function clearMemberSession(storeId) {
    try { localStorage.removeItem(sessionKey(storeId)); } catch (e) {}
  }

  // fix18-10-hotfix23-E1：執行時再次驗證 return URL（需求文件十）。
  // 這裡一律以「目前頁面 origin」為準組成網址，本來就是同源、安全的來源，
  // 這個檢查是防禦性的第二道保險——避免未來若改成直接採用店家設定值時，
  // 忘記再驗證一次而直接把未經允許的網址交給 LINE Login 導頁。
  function isSafeReturnUrl(urlString) {
    try {
      const u = new URL(urlString, window.location.href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
      if (u.username || u.password) return false;
      // 只信任目前頁面所在的 origin，不接受任何跨網域網址
      return u.origin === window.location.origin;
    } catch (e) { return false; }
  }

  // fix18-10-hotfix25: path-allowlist return url validator for sessionStorage
  // based fallback return mechanism. Also requires store_id to match.
  function validateSafeInternalReturnUrl(rawUrl, storeId) {
    if (!rawUrl) return false;
    try {
      const parsed = new URL(rawUrl, window.location.origin);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
      if (parsed.origin !== window.location.origin) return false;
      if (parsed.username || parsed.password) return false;
      if (!ALLOWED_RETURN_PATHS.has(parsed.pathname)) return false;
      const urlStoreId = parsed.searchParams.get('store_id');
      if (storeId && urlStoreId && urlStoreId !== storeId) return false;
      return true;
    } catch (e) { return false; }
  }

  function saveLineMemberReturnUrl(storeId) {
    try {
      sessionStorage.setItem(RETURN_URL_KEY, window.location.href);
      sessionStorage.setItem(RETURN_STORE_KEY, storeId || getCurrentStoreId());
    } catch (e) { /* sessionStorage unavailable should not block login */ }
  }

  function getSavedLineMemberReturnUrl() {
    try { return sessionStorage.getItem(RETURN_URL_KEY) || ''; } catch (e) { return ''; }
  }

  function clearSavedLineMemberReturnUrl() {
    try {
      sessionStorage.removeItem(RETURN_URL_KEY);
      sessionStorage.removeItem(RETURN_STORE_KEY);
    } catch (e) {}
  }

  // Remove one-time/test params after returning from login so the page does
  // not immediately re-trigger login or loop.
  function stripTransientReturnParams() {
    try {
      const url = new URL(window.location.href);
      let changed = false;
      TRANSIENT_RETURN_PARAMS.forEach((p) => {
        if (url.searchParams.has(p)) { url.searchParams.delete(p); changed = true; }
      });
      if (changed && global.history && global.history.replaceState) {
        global.history.replaceState(null, '', url.toString());
      }
    } catch (e) {}
  }

  // Login-in-progress flag with timeout, to avoid infinite redirect loops.
  function markLoginInProgress() {
    try { sessionStorage.setItem(LOGIN_IN_PROGRESS_KEY, String(Date.now())); } catch (e) {}
  }
  function clearLoginInProgress() {
    try { sessionStorage.removeItem(LOGIN_IN_PROGRESS_KEY); } catch (e) {}
  }
  function isLoginInProgress() {
    try {
      const raw = sessionStorage.getItem(LOGIN_IN_PROGRESS_KEY);
      if (!raw) return false;
      const startedAt = Number(raw);
      if (!startedAt || Date.now() - startedAt > LOGIN_IN_PROGRESS_TIMEOUT_MS) {
        clearLoginInProgress();
        return false;
      }
      return true;
    } catch (e) { return false; }
  }

  // 登入跳轉前，保存原始頁面所需的一切狀態（購物車由既有 ORDER_CART_KEY 機制
  // 自然保留，這裡只需額外保存「要跳轉回來的網址」與 gate 觸發階段）。
  function buildReturnUrl(storeId, extra) {
    const url = new URL(window.location.href);
    url.searchParams.set('store_id', storeId);
    if (extra && extra.gate_stage) url.searchParams.set('line_gate_return', extra.gate_stage);
    const candidate = url.toString();
    saveLineMemberReturnUrl(storeId); // hotfix25 sessionStorage fallback
    if (isSafeReturnUrl(candidate)) return candidate;
    // fallback：目前頁面 origin + pathname + store_id（不得使用未經驗證的網址）
    console.warn('[line-member-gate] return url 驗證失敗，改用安全 fallback');
    return window.location.origin + window.location.pathname + '?store_id=' + encodeURIComponent(storeId);
  }

  const state = {}; // per-store 執行期狀態（不落地）

  // H1.4.10 section E/F：opts.skipLoginCallback（新增第 4 個選填參數，預設
  // undefined／false，完全不影響既有呼叫端行為）——當這次初始化 LIFF「唯一」
  // 的理由是 auto_identify_enabled（gate 未啟用、也不是 cart handoff）時，
  // 呼叫端會傳 true，跳過既有 hotfix25「登入返回自動驗證」流程。原因：該
  // 既有流程只檢查 isLoggedIn()，不檢查 isInClient()，且送出的 gate_stage
  // 固定是 'callback'，與被動辨識需要的 6 條件（含 isInClient）／
  // gate_stage='liff_auto_identify' 不符，交由 tryPassiveLiffIdentification()
  // 專責處理，避免同一次頁面載入意外送出兩筆語意不同的 verify 請求。
  // gate_enabled=true 的既有呼叫路徑完全不受影響（不傳這個參數）。
  // R54.4 宅配 LIFF／好友 Gate 復原：
  //   - 每次初始化建立自己的狀態物件並只寫入它（較舊的初始化晚到時，不會把 liffReady 寫進較新的狀態）。
  //   - 記錄 initAttempted／initLiffId／initFailed，讓 Required Gate 能分辨「LINE App 內但本頁 LIFF 初始化失敗」
  //     （liff.isInClient()=true 只是環境訊號，不代表本店這個 LIFF ID 初始化成功）。
  //   - 初始化逾時（LIFF_INIT_TIMEOUT_MS）視同失敗；不自動重試、不自動導向，交由 Gate 畫面讓使用者決定。
  const LIFF_INIT_TIMEOUT_MS = 15000;
  async function initLineMemberGate(config, ids, onEvent, opts) {
    const storeId = config.store_id;
    const st = state[storeId] = { config, liffReady: false, initAttempted: false, initFailed: false, initLiffId: String(config.liff_id || '') };
    if (!config.liff_id) return st;
    st.initAttempted = true;
    try {
      await loadLiffSdk();
      let timer = null;
      try {
        await Promise.race([
          global.liff.init({ liffId: config.liff_id }),
          new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('liff_init_timeout')), LIFF_INIT_TIMEOUT_MS); }),
        ]);
      } finally { if (timer) clearTimeout(timer); }
      if (state[storeId] !== st) return st; // 已有較新的初始化：晚到的結果不影響目前狀態
      st.liffReady = true;
      if (!(opts && opts.skipLoginCallback)) {
        try {
          st.loginCallbackResult = await handleLineMemberLoginCallback(storeId, ids, onEvent);
        } catch (e) { /* never let callback handling block the page */ }
      }
    } catch (e) {
      console.warn('[line-member-gate] LIFF 初始化失敗:', e && e.message);
      st.liffReady = false;
      st.initFailed = true;
      st.liffError = (e && e.message) || 'init_failed';
      // fix18-10-hotfix25 (section 6): LIFF init failing mid-return-from-login
      // must not leave a stale in-progress flag around.
      if (state[storeId] === st) clearLoginInProgress();
    }
    return st;
  }

  function isLiffAvailable(storeId) {
    return !!(state[storeId] && state[storeId].liffReady && global.liff);
  }
  // R54.4：本店已嘗試初始化 LIFF 但未成功（失敗或逾時）。此時不得呼叫需要初始化的 SDK 方法
  // （isLoggedIn／getFriendship／getAccessToken／openWindow／login 等，LINE 官方 liff.init 文件）。
  function _liffKnownUnready(storeId) {
    const st = storeId ? state[storeId] : null;
    return !!(st && st.initAttempted && !st.liffReady);
  }
  function getLiffInitInfo(storeId) {
    const st = state[storeId];
    if (!st) return null;
    return { attempted: !!st.initAttempted, ready: !!st.liffReady, failed: !!st.initFailed, liff_id: st.initLiffId || '', error: st.liffError ? String(st.liffError).slice(0, 80) : '' };
  }

  // ══════════════════════════════════════════════════════════════════
  // fix18-10-hotfix26-I：Facebook／Instagram 內建瀏覽器環境修復
  // ══════════════════════════════════════════════════════════════════

  // 需求文件四：不可只判斷 FBAN，需涵蓋 Facebook 新舊版 UA／Instagram；LINE
  // App 內 LIFF（UA 含 Line/）不可誤判為 Facebook／Instagram WebView；
  // Safari／Chrome 不受影響；偵測失敗一律視為一般瀏覽器（不封鎖）。
  function detectBrowserEnvironment() {
    const ua = (global.navigator && (global.navigator.userAgent || global.navigator.vendor)) || '';
    const isFacebook = /FBAN|FBAV|FB_IAB|Facebook/i.test(ua);
    const isInstagram = /Instagram/i.test(ua);
    const isLine = /Line\//i.test(ua);
    const isIOS = /iPhone|iPad|iPod/i.test(ua);
    const isAndroid = /Android/i.test(ua);
    const isInAppBrowser = !isLine && (isFacebook || isInstagram);
    return {
      ua, isFacebook, isInstagram, isLine, isIOS, isAndroid, isInAppBrowser,
      browser: isFacebook ? 'facebook' : (isInstagram ? 'instagram' : 'other'),
      os: isIOS ? 'ios' : (isAndroid ? 'android' : 'other'),
    };
  }

  // 需求文件十七：只用來標記來源／供 Analytics／顯示更精準提示，絕不單獨用來
  // 阻擋 liff.login()——是否阻擋只看 detectBrowserEnvironment().isInAppBrowser。
  function detectTrafficSource() {
    try {
      const url = new URL(global.location.href);
      const source = String(url.searchParams.get('utm_source') || '').toLowerCase();
      return {
        hasFbclid: url.searchParams.has('fbclid'),
        hasGclid: url.searchParams.has('gclid'),
        utmSource: source,
        isFacebookAds: url.searchParams.has('fbclid') || source === 'facebook' || source === 'fb' || source === 'instagram' || source === 'ig',
      };
    } catch (e) { return { hasFbclid: false, hasGclid: false, utmSource: '', isFacebookAds: false }; }
  }

  // 需求文件十九：沿用既有 onEvent 回呼架構（頁面本來就會把 _trackEvent 當
  // onEvent 傳進 requireMemberBeforeCheckout／requireMemberOnEntry），不另建
  // 第二套追蹤系統。事件本身不含任何敏感資料（Token／完整 UID／地址／電話等）。
  function trackLineEnvironmentEvent(onEvent, eventName, environment, gateStage, storeId) {
    try {
      const traffic = detectTrafficSource();
      const payload = {
        browser: (environment && environment.browser) || 'other',
        os: (environment && environment.os) || 'other',
        gate_stage: gateStage || '',
        traffic_source: traffic.isFacebookAds ? 'facebook_ads' : (traffic.hasGclid ? 'google_ads' : 'other'),
      };
      onEvent && onEvent(eventName, payload);
    } catch (e) { /* Analytics 失敗不可阻擋登入 */ }
  }

  // 需求文件七／九：只能導向 https://liff.line.me/，LIFF ID 必須來自目前商店
  // 已載入的設定（config.liff_id），不可直接把目前完整網址／redirect_uri／
  // 任意第三方 Deep Link 塞進去；只轉傳白名單參數，絕不含 Token。
  function buildLiffOpenUrl(storeId, config, opts) {
    const liffId = String((config && config.liff_id) || '').trim();
    if (!liffId) return '';
    let url;
    try { url = new URL('https://liff.line.me/' + encodeURIComponent(liffId)); }
    catch (e) { return ''; }
    url.searchParams.set('store_id', storeId);
    const gateStage = (opts && (opts.gate_stage || opts.gateStage)) || '';
    if (gateStage) url.searchParams.set('line_gate_return', gateStage);
    try {
      const current = new URL(global.location.href);
      SAFE_FORWARD_PARAMS.forEach((key) => {
        if (current.searchParams.has(key) && !url.searchParams.has(key)) {
          url.searchParams.set(key, current.searchParams.get(key));
        }
      });
    } catch (e) { /* 目前網址解析失敗不影響基本 LIFF URL */ }
    return url.toString();
  }

  // 需求文件十：Android intent 開 Chrome；若失敗回傳 false，呼叫端顯示手動教學，
  // 不自動反覆重試（見需求文件十五）。
  function openInAndroidChrome(url) {
    try {
      const parsed = new URL(url);
      const intentUrl = 'intent://' + parsed.host + parsed.pathname + parsed.search +
        '#Intent;scheme=https;package=com.android.chrome;end';
      global.location.href = intentUrl;
      return true;
    } catch (e) { return false; }
  }

  // 需求文件二十：複製點餐連結只能複製「目前頁面網址」，且先移除任何可能
  // 意外夾帶的敏感參數（id_token/access_token/token/line_uid/session）。
  function getSafeCurrentPageUrl() {
    try {
      const current = new URL(global.location.href);
      current.hash = '';
      ['id_token', 'access_token', 'token', 'line_uid', 'session'].forEach((key) => {
        current.searchParams.delete(key);
      });
      if (current.origin !== global.location.origin) return global.location.origin;
      return current.toString();
    } catch (e) { return global.location.origin; }
  }

  // 需求文件十一：切換到外部瀏覽器（LINE App／Safari／Chrome）前，保存最基本
  // 的返回資訊。不清除、不改名既有購物車 key；購物車／訂單類型／預約時間／
  // 地址／備註／優惠券等狀態本來就已經由既有機制（ORDER_CART_KEY 等）保存在
  // localStorage，這裡只需確保「回到原網址」與「知道要自動重新檢查好友」。
  function persistBeforeExternalLogin(storeId, opts) {
    saveLineMemberReturnUrl(storeId);
    markAwaitingFriendshipReturn();
    try {
      sessionStorage.setItem(EXTERNAL_LOGIN_PENDING_KEY, JSON.stringify({
        store_id: storeId,
        gate_stage: (opts && opts.gate_stage) || '',
        created_at: Date.now(),
        return_url: buildReturnUrl(storeId, opts),
      }));
    } catch (e) { /* 不阻擋顧客操作 */ }
  }

  // 需求文件十二：pending 狀態超過 15 分鐘視為過期，自動清除，避免舊 pending
  // 持續觸發提示。
  function readExternalLoginPending() {
    try {
      const raw = sessionStorage.getItem(EXTERNAL_LOGIN_PENDING_KEY);
      const value = raw ? JSON.parse(raw) : null;
      if (!value || !value.created_at || (Date.now() - Number(value.created_at)) > EXTERNAL_LOGIN_PENDING_MAX_AGE_MS) {
        sessionStorage.removeItem(EXTERNAL_LOGIN_PENDING_KEY);
        return null;
      }
      return value;
    } catch (e) {
      try { sessionStorage.removeItem(EXTERNAL_LOGIN_PENDING_KEY); } catch (e2) {}
      return null;
    }
  }
  function clearExternalLoginPending() {
    try { sessionStorage.removeItem(EXTERNAL_LOGIN_PENDING_KEY); } catch (e) {}
  }

  async function loginWithLine(storeId, opts) {
    if (!isLiffAvailable(storeId)) throw new Error('liff_not_ready');
    if (global.liff.isLoggedIn()) {
      return { redirected: false, alreadyLoggedIn: true, externalBrowserRequired: false };
    }
    // fix18-10-hotfix26-I（需求文件二／五）：Facebook／Instagram 內建瀏覽器
    // 無法沿用 LINE App 登入狀態，直接呼叫 liff.login() 會把顧客導向 LINE 網頁
    // 帳密登入頁，容易誤以為要輸入帳密而流失。這裡改成不呼叫 liff.login()，
    // 回傳 externalBrowserRequired=true，交給呼叫端顯示外部開啟引導。
    const env = detectBrowserEnvironment();
    if (env.isInAppBrowser) {
      const returnUrl = buildReturnUrl(storeId, opts);
      saveLineMemberReturnUrl(storeId);
      return { redirected: false, alreadyLoggedIn: false, externalBrowserRequired: true, environment: env, returnUrl };
    }
    markLoginInProgress();
    global.liff.login({ redirectUri: buildReturnUrl(storeId, opts) });
    return { redirected: true, alreadyLoggedIn: false, externalBrowserRequired: false };
  }

  // alias, spec section 9 naming
  function startLineMemberLogin(storeId, opts) { return loginWithLine(storeId, opts); }

  async function getLineProfile() {
    if (!global.liff || !global.liff.isLoggedIn()) return null;
    try { return await global.liff.getProfile(); } catch (e) { return null; }
  }

  // ══════════════════════════════════════════════════════════════════
  // H1.4.10 hotfix30-B5-R5.4-FRIEND-LIVE（TASK 4／Security Gate 3：Safe
  // Client Diagnostic Mode，不是 admin authentication）——這支模組跑在
  // 顧客的 LIFF 點餐頁，沒有 staff JWT／後台登入可以重用，所以這個面板
  // 「不能」宣稱是 admin-only。它只是一個店家自己選擇開啟、且需要額外在
  // 網址帶一次性參數才會出現的診斷面板，目的只是讓真機能直接看到
  // getFriendship() 到底回傳 true／false／還是 error，不是新的信任來源，
  // 不影響任何既有判斷邏輯。明確禁止項目：不記錄 ID token／access
  // token／原始 LINE userId／member_session token／JWT／任何 Secret／
  // 完整後端回應／PII，只記錄布林值／字串代碼／訊息這幾種安全欄位。
  // ══════════════════════════════════════════════════════════════════
  let _friendDiagnostic = {
    liffId: '', isInClient: null, isLoggedIn: null,
    getFriendshipCalled: false, friendFlag: null,
    errorCode: '', errorMessage: '', updatedAt: 0,
  };
  function _resetFriendDiagnostic(liffId) {
    _friendDiagnostic = {
      liffId: liffId || '', isInClient: null, isLoggedIn: null,
      getFriendshipCalled: false, friendFlag: null,
      errorCode: '', errorMessage: '', updatedAt: Date.now(),
    };
  }
  // 供管理端／診斷面板讀取目前快照（純讀取，不含任何敏感欄位）。
  function getFriendDiagnosticSnapshot() { return Object.assign({}, _friendDiagnostic); }

  // TASK 4／Security Gate 3：Safe Client Diagnostic Mode——只在明確的
  // 「店家自己選擇開啟」+「網址帶一次性除錯參數」兩個條件同時成立才顯示
  // （config.friend_diagnostic_enabled === true 且 ?line_friend_debug=1）。
  // 這不是 admin authentication（顧客頁沒有 staff JWT 可用），所以內容
  // 必須完全無敏感資訊：只顯示 LIFF ID／isInClient／isLoggedIn／
  // getFriendship called／friendFlag／safe error code／generic error
  // message。明確禁止：LINE UID／idToken／accessToken／member_session／
  // JWT／Secret／完整後端回應／PII。正式環境 config flag 預設 false，
  // 不會加入永久顯示給一般顧客的 debug UI。
  let friendDiagnosticEl = null;
  function hideFriendDiagnosticPanel() {
    if (friendDiagnosticEl && friendDiagnosticEl.parentNode) friendDiagnosticEl.parentNode.removeChild(friendDiagnosticEl);
    friendDiagnosticEl = null;
  }
  function _isFriendDiagnosticRequested() {
    try { return new URLSearchParams(window.location.search).get('line_friend_debug') === '1'; }
    catch (e) { return false; }
  }
  function _renderFriendDiagnosticRows() {
    const d = getFriendDiagnosticSnapshot();
    const rows = [
      ['LIFF ID', d.liffId || '(empty)'],
      ['isInClient', d.isInClient === null ? '(unknown)' : String(d.isInClient)],
      ['isLoggedIn', d.isLoggedIn === null ? '(unknown)' : String(d.isLoggedIn)],
      ['getFriendship called', String(!!d.getFriendshipCalled)],
      ['friendFlag', d.friendFlag === null ? '(null)' : String(d.friendFlag)],
      ['error code', d.errorCode || '(none)'],
      ['error message', d.errorMessage || '(none)'],
    ];
    return rows.map(([k, v]) => `<div style="display:flex;justify-content:space-between;gap:12px;padding:4px 0;border-bottom:1px solid #eee">
      <span style="color:#888">${escapeHtml(k)}</span><span style="font-family:monospace;text-align:right;word-break:break-all">${escapeHtml(v)}</span>
    </div>`).join('');
  }
  function showFriendDiagnosticPanel(storeId, config) {
    hideFriendDiagnosticPanel();
    friendDiagnosticEl = document.createElement('div');
    friendDiagnosticEl.id = 'lineFriendDiagnosticPanel';
    friendDiagnosticEl.style.cssText = `position:fixed;right:12px;bottom:12px;z-index:100000;background:#fff;
      border:1px solid #ddd;border-radius:12px;max-width:320px;width:calc(100vw - 24px);
      box-shadow:0 4px 20px rgba(0,0,0,.2);font-family:inherit;padding:12px;`;
    friendDiagnosticEl.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <strong style="font-size:13px">LINE Friendship 診斷（Safe Client Diagnostic Mode，測試用）</strong>
        <button id="lfdCloseBtn" aria-label="關閉" style="border:0;background:transparent;color:#999;font-size:16px;cursor:pointer">✕</button>
      </div>
      <div id="lfdRows" style="font-size:12px">${_renderFriendDiagnosticRows()}</div>
      <button id="lfdRefreshBtn" style="margin-top:8px;width:100%;padding:8px;border:1px solid #06C755;border-radius:8px;background:#fff;color:#06C755;font-size:12px;cursor:pointer">重新呼叫 getFriendship()</button>
    `;
    document.body.appendChild(friendDiagnosticEl);
    const closeBtn = document.getElementById('lfdCloseBtn');
    const refreshBtn = document.getElementById('lfdRefreshBtn');
    if (closeBtn) closeBtn.addEventListener('click', hideFriendDiagnosticPanel);
    if (refreshBtn) refreshBtn.addEventListener('click', async () => {
      await getClientFriendFlag();
      const rowsEl = document.getElementById('lfdRows');
      if (rowsEl) rowsEl.innerHTML = _renderFriendDiagnosticRows();
    });
    return friendDiagnosticEl;
  }
  // 供頁面 bootstrap 呼叫的唯一入口：條件缺一不可才會真的顯示面板，絕不
  // 因為呼叫這支函式本身而觸發任何登入／驗證流程。
  function maybeShowFriendDiagnosticPanel(storeId, config) {
    try {
      if (!config || !config.friend_diagnostic_enabled) return { shown: false, reason: 'disabled' };
      if (!_isFriendDiagnosticRequested()) return { shown: false, reason: 'not_requested' };
      _resetFriendDiagnostic(config.liff_id || '');
      showFriendDiagnosticPanel(storeId, config);
      return { shown: true };
    } catch (e) { return { shown: false, reason: 'exception' }; }
  }

  // fix18-10-hotfix26（需求文件三）：取得目前登入者的好友狀態。每次登入／每次
  // verify 都重新呼叫一次（不只在第一次建立會員時取得），使用者今天才加入的話
  // 狀態才能被更新。API 失敗一律回傳 null（未知），絕不拋出例外阻擋登入流程，
  // 也絕不把例外直接顯示給顧客（只 console.warn）。
  async function getClientFriendFlag() {
    _friendDiagnostic.updatedAt = Date.now();
    try {
      _friendDiagnostic.isInClient = (global.liff && typeof global.liff.isInClient === 'function') ? !!global.liff.isInClient() : null;
      _friendDiagnostic.isLoggedIn = (global.liff && typeof global.liff.isLoggedIn === 'function') ? !!global.liff.isLoggedIn() : null;
      if (!global.liff || typeof global.liff.getFriendship !== 'function') {
        _friendDiagnostic.getFriendshipCalled = false;
        _friendDiagnostic.errorCode = 'GET_FRIENDSHIP_UNAVAILABLE';
        _friendDiagnostic.errorMessage = 'liff.getFriendship() 不存在（LIFF SDK 未載入或版本過舊）';
        return null;
      }
      _friendDiagnostic.getFriendshipCalled = true;
      const friendship = await global.liff.getFriendship();
      const flag = typeof (friendship && friendship.friendFlag) === 'boolean' ? friendship.friendFlag : null;
      _friendDiagnostic.friendFlag = flag;
      if (flag === null) {
        _friendDiagnostic.errorCode = 'FRIENDFLAG_NOT_BOOLEAN';
        _friendDiagnostic.errorMessage = 'getFriendship() 有回傳，但 friendFlag 不是布林值';
      } else {
        _friendDiagnostic.errorCode = '';
        _friendDiagnostic.errorMessage = '';
      }
      return flag;
    } catch (e) {
      _friendDiagnostic.friendFlag = null;
      _friendDiagnostic.errorCode = (e && e.code) || 'GET_FRIENDSHIP_ERROR';
      _friendDiagnostic.errorMessage = (e && e.message) || String(e);
      console.warn('[LINE Member] Unable to get friendship status:', e.message);
      return null;
    }
  }

  // fix18-10-hotfix26-B（需求文件三）：後端 verify 回應可能同時有 is_friend／
  // friend_status（member 物件內或頂層），這裡統一成單一入口，避免不同流程各自
  //判斷造成不一致。優先看 is_friend（true/false），查無再看 friend_status
  // 字串，都沒有才是 null（未知）。
  function normalizeServerFriendStatus(response) {
    if (!response) return null;
    if (response.is_friend === true) return true;
    if (response.is_friend === false) return false;
    if (response.friend_status === 'friend') return true;
    if (response.friend_status === 'non_friend') return false;
    if (response.member) return normalizeServerFriendStatus(response.member);
    return null;
  }

  // fix18-10-hotfix26-B（需求文件三）：後端可能回傳 require_friend 或
  // require_follow（兩個命名同義），這裡統一成單一布林值，避免不同流程各自
  //讀取不同欄位造成判斷不一致。
  function normalizeRequireFollow(response) {
    return !!(response && (response.require_follow === true || response.require_friend === true));
  }

  // fix18-10-hotfix26-B（需求文件四）：是否符合「要求加入官方帳號」規則。
  // require_follow=false → 一律放行；require_follow=true 時 true→放行、
  // false→阻擋、null/undefined（未知）→放行（不可把未知誤判為非好友）。
  function friendRequirementMet(requireFollow, isFriend) {
    if (!requireFollow) return true;
    if (isFriend === true) return true;
    if (isFriend === null || isFriend === undefined) return true;
    return false;
  }

  // fix18-10-hotfix26-G（需求文件五）：標記「等待從外部加好友頁返回」。開啟
  // lin.ee／requestFriendship 前呼叫，返回頁面（visibilitychange/pageshow/
  // focus）時據此判斷是否要自動重新查詢好友狀態。
  function markAwaitingFriendshipReturn() {
    try { sessionStorage.setItem(AWAITING_FRIENDSHIP_RETURN_KEY, '1'); } catch (e) {}
  }
  function clearAwaitingFriendshipReturn() {
    try { sessionStorage.removeItem(AWAITING_FRIENDSHIP_RETURN_KEY); } catch (e) {}
  }
  function isAwaitingFriendshipReturn() {
    try { return sessionStorage.getItem(AWAITING_FRIENDSHIP_RETURN_KEY) === '1'; } catch (e) { return false; }
  }

  // fix18-10-hotfix26-G（需求文件十九）：安全解析 JWT payload，只用來判斷是否
  // 即將過期——前端解析結果絕對不能取代後端正式驗證（後端仍會用自己的
  // verifyLineIdToken() 呼叫 LINE 官方 API），也不可信任 decode 出來的 user id。
  function decodeJwtPayloadSafely(token) {
    try {
      const parts = String(token || '').split('.');
      if (parts.length < 2) return null;
      let b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      while (b64.length % 4) b64 += '=';
      const json = decodeURIComponent(
        atob(b64).split('').map(c => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join('')
      );
      return JSON.parse(json);
    } catch (e) { return null; }
  }

  // fix18-10-hotfix26-G（需求文件十七～十九）：根因修正——先前每次都直接用
  // global.liff.getIDToken() 送出，若 LIFF session 內部快取的 ID Token 已過期
  // （例如使用者停留很久、或離開頁面去解除封鎖再回來），後端 verify 會回
  // EXPIRED_ID_TOKEN，但前端當時只顯示「暫時無法確認」，不會主動恢復，導致
  // 使用者持續卡在加入好友彈窗（見需求文件根因分析）。這裡在送出前先在前端
  // 檢查 exp，快過期／已過期就不要送出注定失敗的請求，改觸發重新登入。
  async function getFreshLineIdToken(storeId, opts) {
    const minValiditySeconds = (opts && opts.minValiditySeconds) || 60;
    // fix18-10-hotfix26-I（回歸修正）：原本 verifyWithBackend 只檢查
    // global.liff.isLoggedIn()，不要求 isLiffAvailable(storeId) 內部的
    // state[storeId].liffReady 記帳（那個 flag 只在 initLineMemberGate() 跑過
    // 才會設定）。這裡改回只檢查 global.liff 本身是否可用，避免任何原本能正常
    // verify 的呼叫路徑（例如尚未經過完整 initLineMemberGate 流程）被誤擋。
    if (!global.liff || typeof global.liff.isLoggedIn !== 'function') {
      return { ok: false, code: 'LIFF_NOT_AVAILABLE', idToken: null };
    }
    if (!global.liff.isLoggedIn()) return { ok: false, code: 'LINE_NOT_LOGGED_IN', idToken: null };
    const idToken = global.liff.getIDToken();
    if (!idToken) return { ok: false, code: 'ID_TOKEN_MISSING', idToken: null };
    const payload = decodeJwtPayloadSafely(idToken);
    // 解不出 payload／沒有 exp：不在前端擋，交給後端正式驗證判斷（前端解析
    // 失敗不代表 Token 真的有問題，避免前端誤判擋下原本有效的 Token）。
    if (!payload || !payload.exp) return { ok: true, code: 'ID_TOKEN_READY', idToken };
    const remainingSeconds = payload.exp - Math.floor(Date.now() / 1000);
    if (remainingSeconds <= minValiditySeconds) {
      return { ok: false, code: 'ID_TOKEN_EXPIRED_OR_EXPIRING', idToken: null, remainingSeconds };
    }
    return { ok: true, code: 'ID_TOKEN_READY', idToken, remainingSeconds };
  }

  // fix18-10-hotfix26-G（需求文件二十二）：ID Token 已過期／即將過期時，嘗試
  // 重新建立 LINE 登入狀態。用 sessionStorage 旗標保證同一分頁內最多自動嘗試
  // 一次，不得無限重登；購物車由既有 ORDER_CART_KEY 機制自然保留，這裡不需要
  // 額外保存購物車內容，只需標記「返回後要自動重新確認好友狀態」。
  async function recoverLineLoginSession(storeId) {
    if (!global.liff || typeof global.liff.login !== 'function') return { ok: false, code: 'LIFF_NOT_AVAILABLE' };
    let alreadyAttempted = false;
    try { alreadyAttempted = sessionStorage.getItem(REAUTH_ATTEMPTED_KEY) === '1'; } catch (e) {}
    if (alreadyAttempted) return { ok: false, code: 'LINE_RELOGIN_REQUIRED' };
    try { sessionStorage.setItem(REAUTH_ATTEMPTED_KEY, '1'); } catch (e) {}
    try {
      markLoginInProgress();
      markAwaitingFriendshipReturn();
      if (typeof global.liff.logout === 'function') {
        try { global.liff.logout(); } catch (e) { /* logout 失敗也繼續嘗試 login */ }
      }
      global.liff.login({ redirectUri: buildReturnUrl(storeId, { gate_stage: 'friend_recheck' }) });
      return { ok: false, code: 'REAUTH_REDIRECT_STARTED' };
    } catch (e) {
      return { ok: false, code: 'UNKNOWN_VERIFY_ERROR' };
    }
  }
  // 成功登入後（新頁面載入、handleLineMemberLoginCallback 完成）應清掉「只能
  // 嘗試一次」的旗標，讓下一次真的過期時還能再自動恢復一次。
  function clearReauthAttemptedFlag() {
    try { sessionStorage.removeItem(REAUTH_ATTEMPTED_KEY); } catch (e) {}
  }

  // 呼叫後端驗證，換得簽章過的 member_session。絕不在前端自行判斷登入是否有效。
  // fix18-10-hotfix26-G：retry_attempt 只是純診斷計數（送給後端寫進 Verify
  // Timeline，方便人工判讀「是否重複送出同一枚過期 Token」），不作為任何安全
  // 判斷依據，也不影響前端自己的重試次數限制（那個仍由 _reauthAttempted /
  // sessionStorage 旗標控制，最多自動恢復一次）。
  let _verifyRetryAttempt = 0;

  async function verifyWithBackend(storeId, extra) {
    try {
      if (!global.liff || !global.liff.isLoggedIn()) return { success: false, reason: 'not_logged_in', code: 'LINE_NOT_LOGGED_IN' };
      // fix18-10-hotfix26-G（需求文件十七～二十）：每次呼叫都重新從目前 LIFF
      // session 取得 Token（不使用頁面初始化時保存的舊值、不讀 sessionStorage
      // 快取的舊 idToken），並先在前端檢查是否已過期／即將過期。
      const tokenResult = await getFreshLineIdToken(storeId, { minValiditySeconds: 60 });
      if (!tokenResult.ok) {
        if (tokenResult.code === 'ID_TOKEN_EXPIRED_OR_EXPIRING' || tokenResult.code === 'ID_TOKEN_MISSING') {
          // Token 已經確定過期／即將過期，送出注定失敗的請求沒有意義，直接嘗試
          // 一次性自動重新登入（需求文件二十二），而不是先打一次一定會失敗的 verify。
          const recovery = await recoverLineLoginSession(storeId);
          return { success: false, reason: 'token_expired', code: tokenResult.code, recoverable: true, action: 'REAUTHENTICATE', recovery_code: recovery.code };
        }
        return { success: false, reason: 'not_logged_in', code: tokenResult.code };
      }
      const idToken = tokenResult.idToken;
      const accessToken = global.liff.getAccessToken();
      // fix18-10-hotfix26（需求文件三）：每次 verify 都重新取得好友狀態，一併送給
      // 後端當備援訊號（後端仍以自己呼叫 LINE API 的結果為主，見 routes/line-member.js）。
      const friendFlag = await getClientFriendFlag();
      const body = {
        id_token: idToken,
        access_token: accessToken,
        friend_flag: friendFlag,
        visitor_id: extra && extra.visitor_id,
        session_id: extra && extra.session_id,
        cart_id: extra && extra.cart_id,
        attribution: extra && extra.attribution,
        analytics: { gate_stage: extra && extra.gate_stage, order_mode: extra && extra.order_mode },
        // fix18-10-hotfix26-G：純診斷用途，後端不會拿它做任何安全判斷。
        retry_attempt: _verifyRetryAttempt,
      };
      const res = await fetch('/api/line-member/verify?store_id=' + encodeURIComponent(storeId), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (json.success) {
        _verifyRetryAttempt = 0;
        clearReauthAttemptedFlag();
        saveMemberSession(storeId, json);
        // B4：backend verify 是「可信狀態更新」的來源之一，成功後立即 reconcile，
        // 讓已經開著的 friend_entry／friend_checkout Guide（若有）跟著關閉。
        reconcileFriendGuide(storeId, json);
        return json;
      }
      // fix18-10-hotfix26-G（需求文件二十一）：後端仍回傳 EXPIRED_ID_TOKEN（例如
      // 前端解析誤判、或時間差邊界情況），且尚未自動恢復過，就再嘗試一次；
      // 不得重送同一枚 Token、不得無限重試（recoverLineLoginSession 內部本身
      // 已用 sessionStorage 旗標保證最多一次）。
      if (json.code === 'EXPIRED_ID_TOKEN' && json.recoverable) {
        _verifyRetryAttempt += 1;
        const recovery = await recoverLineLoginSession(storeId);
        return { ...json, recovery_code: recovery.code };
      }
      _verifyRetryAttempt += 1;
      return json;
    } catch (e) {
      console.warn('[line-member-gate] verifyWithBackend failed:', e.message);
      return { success: false, reason: 'exception', code: 'UNKNOWN_VERIFY_ERROR' };
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // H1.4.10 section D/E/F：LIFF 內被動辨識會員（「由 LINE LIFF 進入時自動
  // 辨識會員」，line_member_auto_identify_enabled）。
  //
  // 與既有 verifyWithBackend() 的關鍵差異：verifyWithBackend() 在 Token
  // 過期時會呼叫 recoverLineLoginSession()，該函式內部會呼叫
  // global.liff.login()（見上方）。被動辨識絕對不能觸發 liff.login()（需求
  // 文件五／七：不強迫登入、外部瀏覽器不能被強制登入），因此這裡改用獨立、
  // 不含任何 login()/recovery 呼叫的精簡驗證路徑：Token 沒準備好就直接視為
  // 「略過」，絕不嘗試重新登入或重試。
  // ══════════════════════════════════════════════════════════════════

  // metadata 白名單（需求文件十四）：只允許這幾個欄位，絕不含 Token／UID／
  // 電話／地址等個資。page_type 用既有 order_mode 欄位當值即可，不新建欄位。
  function _buildAutoIdentifyMetadata(config, ids, extra) {
    const env = detectBrowserEnvironment();
    const meta = {
      page_type: (ids && ids.order_mode) || '',
      environment: env.browser || 'other',
      gate_mode: (config && config.gate_mode) || 'disabled',
    };
    if (extra && typeof extra === 'object') {
      ['reason_code', 'is_in_client', 'is_logged_in', 'has_existing_session', 'has_cart'].forEach((k) => {
        if (extra[k] !== undefined) meta[k] = extra[k];
      });
    }
    return meta;
  }

  function _emitAutoIdentifyEvent(onEvent, eventName, config, ids, extra) {
    try { onEvent && onEvent(eventName, { metadata: _buildAutoIdentifyMetadata(config, ids, extra) }); }
    catch (e) { /* Analytics 失敗絕不可阻擋下單流程 */ }
  }

  // getFreshLineIdToken() 回傳的內部代碼 → 對外 reason_code 白名單（需求文件
  // 十四）的對應表，避免把內部診斷代碼（例如 ID_TOKEN_EXPIRED_OR_EXPIRING）
  // 直接外洩成事件欄位值。
  function _reasonCodeFromTokenCode(code) {
    if (code === 'ID_TOKEN_MISSING') return 'id_token_missing';
    if (code === 'ID_TOKEN_EXPIRED_OR_EXPIRING') return 'id_token_expired';
    if (code === 'LINE_NOT_LOGGED_IN') return 'not_logged_in';
    if (code === 'LIFF_NOT_AVAILABLE') return 'liff_init_failed';
    return 'unknown';
  }
  function _reasonCodeFromVerifyResult(result) {
    if (!result) return 'network_error';
    if (result.reason === 'exception') return 'network_error';
    if (result.reason === 'token_not_ready') return _reasonCodeFromTokenCode(result.code);
    return 'verify_failed';
  }

  // 不含 liff.login()／recoverLineLoginSession() 呼叫的精簡驗證路徑，專供
  // tryPassiveLiffIdentification() 使用。Token 未就緒／過期一律直接回傳
  // 失敗，交由呼叫端記錄 skipped/failed，絕不嘗試恢復登入。
  async function _passiveVerifyWithBackend(storeId, extra) {
    try {
      const tokenResult = await getFreshLineIdToken(storeId, { minValiditySeconds: 60 });
      if (!tokenResult.ok) return { success: false, reason: 'token_not_ready', code: tokenResult.code };
      const idToken = tokenResult.idToken;
      const accessToken = global.liff.getAccessToken();
      const friendFlag = await getClientFriendFlag();
      const body = {
        id_token: idToken,
        access_token: accessToken,
        friend_flag: friendFlag,
        visitor_id: extra && extra.visitor_id,
        session_id: extra && extra.session_id,
        cart_id: extra && extra.cart_id,
        attribution: extra && extra.attribution,
        analytics: { gate_stage: 'liff_auto_identify', order_mode: extra && extra.order_mode },
      };
      const res = await fetch('/api/line-member/verify?store_id=' + encodeURIComponent(storeId), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (json && json.success) {
        saveMemberSession(storeId, json);
        // B4：被動辨識（Auto Identify）成功也是一種「可信狀態更新」，同樣要
        // reconcile——即使 Guide 是在被動辨識完成之前就已經開著。
        reconcileFriendGuide(storeId, json);
      }
      return json;
    } catch (e) {
      return { success: false, reason: 'exception', code: 'UNKNOWN_VERIFY_ERROR' };
    }
  }

  // 同一頁 load 期間，同一店家最多真正嘗試一次（需求文件十六第 7 點：「同一頁
  // load → 不重複 Auto Identify」）。這是記憶體旗標（per store_id），不落地，
  // 重新整理頁面會重置，允許下一次頁面載入重新嘗試。
  const _autoIdentifyAttemptedThisLoad = {};

  // 供 line-order.html／line-shipping.html 共用呼叫（需求文件六）。config 需含
  // auto_identify_enabled（line_member_auto_identify_enabled==='1'）與 liff_id。
  // 條件缺一不可才會真正嘗試背景驗證；任何條件不符一律安全 skip，絕不拋出
  // 例外、絕不呼叫 liff.login()、絕不阻擋外部瀏覽器的匿名下單流程。
  async function tryPassiveLiffIdentification(storeId, config, ids, onEvent) {
    const hasCart = !!(ids && ids.cart_id);
    if (!config || !config.auto_identify_enabled) return { attempted: false, reason: 'auto_identify_disabled' };
    if (!config.liff_id) return { attempted: false, reason: 'missing_liff_id' };
    const existingSession = getMemberSession(storeId);
    if (existingSession) {
      _emitAutoIdentifyEvent(onEvent, 'line_liff_auto_identify_skipped', config, ids, { reason_code: 'already_identified', has_existing_session: true, has_cart: hasCart });
      return { attempted: false, reason: 'already_identified' };
    }
    if (_autoIdentifyAttemptedThisLoad[storeId]) {
      return { attempted: false, reason: 'already_identified' };
    }
    if (!isLiffAvailable(storeId)) {
      _emitAutoIdentifyEvent(onEvent, 'line_liff_auto_identify_skipped', config, ids, { reason_code: 'liff_init_failed', has_cart: hasCart });
      return { attempted: false, reason: 'liff_init_failed' };
    }
    const isInClient = typeof global.liff.isInClient === 'function' ? !!global.liff.isInClient() : false;
    if (!isInClient) {
      _emitAutoIdentifyEvent(onEvent, 'line_liff_auto_identify_skipped', config, ids, { reason_code: 'not_in_line_client', is_in_client: false, has_cart: hasCart });
      return { attempted: false, reason: 'not_in_line_client' };
    }
    const isLoggedIn = typeof global.liff.isLoggedIn === 'function' ? !!global.liff.isLoggedIn() : false;
    if (!isLoggedIn) {
      _emitAutoIdentifyEvent(onEvent, 'line_liff_auto_identify_skipped', config, ids, { reason_code: 'not_logged_in', is_in_client: true, is_logged_in: false, has_cart: hasCart });
      return { attempted: false, reason: 'not_logged_in' };
    }
    _autoIdentifyAttemptedThisLoad[storeId] = true;
    _emitAutoIdentifyEvent(onEvent, 'line_liff_auto_identify_started', config, ids, { is_in_client: true, is_logged_in: true, has_existing_session: false, has_cart: hasCart });
    try {
      const result = await _passiveVerifyWithBackend(storeId, ids || {});
      if (result && result.success) {
        // success 事件由後端 /verify（gate_stage=liff_auto_identify）負責記錄
        // （需求文件六：真實辨識成功與否只能由後端確認），前端不重複送出。
        return { attempted: true, ok: true };
      }
      _emitAutoIdentifyEvent(onEvent, 'line_liff_auto_identify_failed', config, ids, { reason_code: _reasonCodeFromVerifyResult(result), is_in_client: true, is_logged_in: true, has_cart: hasCart });
      return { attempted: true, ok: false, code: result && result.code };
    } catch (e) {
      _emitAutoIdentifyEvent(onEvent, 'line_liff_auto_identify_failed', config, ids, { reason_code: 'network_error', is_in_client: true, is_logged_in: true, has_cart: hasCart });
      return { attempted: true, ok: false, error: true };
    }
  }

  // fix18-10-hotfix26：重新確認好友狀態＝重新呼叫一次 verify。用旗標防止連續
  // 點擊造成併發更新（需求文件二十三）。
  let _friendRecheckInFlight = false;
  async function recheckFriendship(storeId, extra) {
    if (_friendRecheckInFlight) return { success: false, reason: 'in_progress' };
    _friendRecheckInFlight = true;
    try {
      return await verifyWithBackend(storeId, { ...(extra || {}), gate_stage: (extra && extra.gate_stage) || 'friend_recheck' });
    } finally {
      _friendRecheckInFlight = false;
    }
  }

  // fix18-10-hotfix25 (spec section 2 / 13): called right after LIFF init.
  // If LIFF already reports logged-in (i.e. we just came back from the LINE
  // login redirect) but there is no local member_session yet, finish the
  // verification automatically instead of waiting for another button click.
  // Guarded by a login-in-progress flag + a per-store "already attempted"
  // flag so a verify failure never causes a retry loop or repeated LIFF
  // redirects. Always resolves (never throws) so it can't block ordering.
  async function handleLineMemberLoginCallback(storeId, ids, onEvent) {
    try {
      const attemptedKey = LOGIN_ATTEMPTED_KEY_PREFIX + storeId;
      const existing = getMemberSession(storeId);
      if (existing) {
        clearLoginInProgress();
        clearSavedLineMemberReturnUrl();
        try { sessionStorage.removeItem(attemptedKey); } catch (e) {}
        stripTransientReturnParams();
        return { ok: true, session: existing, autoVerified: false };
      }

      if (!isLiffAvailable(storeId) || !global.liff.isLoggedIn()) {
        // fix18-10-hotfix25 (section 2/6): if a login was in progress but we
        // come back not logged in (user cancelled, or LIFF init failed),
        // the attempt is over — clear the in-progress flag and saved return
        // url so we don't hold stale state that could suppress or confuse a
        // later legitimate login attempt.
        const wasInProgress = isLoginInProgress();
        clearLoginInProgress();
        if (wasInProgress) {
          clearSavedLineMemberReturnUrl();
          onEvent && onEvent('line_login_cancelled');
        }
        return { ok: false, autoVerified: false };
      }

      let alreadyAttempted = false;
      try { alreadyAttempted = sessionStorage.getItem(attemptedKey) === '1'; } catch (e) {}
      // Not "logging in" right now (no flag) and we already tried once this
      // browser session without success — do not keep retrying silently;
      // let the normal gate UI (button click) take over instead.
      if (!isLoginInProgress() && alreadyAttempted) {
        return { ok: false, autoVerified: false };
      }

      try { sessionStorage.setItem(attemptedKey, '1'); } catch (e) {}
      onEvent && onEvent('line_login_start');
      const verifyRes = await verifyWithBackend(storeId, { ...ids, gate_stage: 'callback' });
      clearLoginInProgress();
      stripTransientReturnParams();
      clearSavedLineMemberReturnUrl();
      if (verifyRes.success) {
        try { sessionStorage.removeItem(attemptedKey); } catch (e) {}
        onEvent && onEvent('line_login_success');
        return { ok: true, session: getMemberSession(storeId), autoVerified: true };
      }
      onEvent && onEvent('line_login_failed');
      return { ok: false, reason: verifyRes.reason, autoVerified: true };
    } catch (e) {
      clearLoginInProgress();
      return { ok: false, reason: 'exception', autoVerified: false };
    }
  }

  function getFriendshipStatus(storeId) {
    const s = getMemberSession(storeId);
    return s ? s.is_friend : null;
  }

  async function refreshFriendStatus(storeId, extra) {
    // 重新查詢好友狀態＝重新走一次 verify（後端會重查好友狀態並更新 history）。
    return verifyWithBackend(storeId, extra);
  }

  // fix18-10-hotfix26-B（需求文件六）：優先嘗試 liff.requestFriendship()（若 SDK
  // 提供且支援），失敗／不支援／使用者取消時 fallback 到 add_friend_url。
  // 絕不清除購物車、絕不清除 sessionStorage 返回網址、絕不卡住登入中旗標——
  // 這個函式完全不觸碰那些狀態，只負責「打開加好友的畫面」。完成後仍要靠使用者
  // 按「重新確認」才會真正更新好友狀態，不假設 requestFriendship 一定成功。
  async function openFriendAddPage(config) {
    const url = config && config.add_friend_url;
    try {
      if (global.liff && typeof global.liff.requestFriendship === 'function') {
        await global.liff.requestFriendship();
        return { attempted: true, method: 'requestFriendship' };
      }
    } catch (e) {
      console.warn('[LINE Member] requestFriendship failed, using add friend URL:', e.message);
    }
    if (!url) {
      setGateStatus('尚未設定官方帳號加入網址');
      return { attempted: false, method: 'none' };
    }
    try {
      if (!_liffKnownUnready(getCurrentStoreId()) && global.liff && typeof global.liff.isInClient === 'function' && global.liff.isInClient() && typeof global.liff.openWindow === 'function') { // R54.4：初始化失敗時不用 openWindow
        // LINE App 內建瀏覽器：用 liff.openWindow 開外部連結，避免部分機型對
        // window.open 支援不穩定。
        global.liff.openWindow({ url, external: true });
      } else {
        window.open(url, '_blank');
      }
    } catch (e) {
      try { window.open(url, '_blank'); } catch (e2) { /* 開窗失敗也不拋例外中斷流程 */ }
    }
    return { attempted: true, method: 'add_friend_url' };
  }

  // ── Gate UI（輕量 fullscreen/modal，不依賴任何 CSS 框架）─────────────
  let gateEl = null;
  function showMemberGate(config, opts) {
    closeMemberGate();
    const mode = (opts && opts.mode) || 'modal'; // 'modal' | 'fullscreen'
    gateEl = document.createElement('div');
    gateEl.id = 'lineMemberGate';
    gateEl.style.cssText = `position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.55);
      display:flex;align-items:center;justify-content:center;padding:16px;`;
    const allowSkip = !!(opts && opts.allow_skip);
    gateEl.innerHTML = `
      <div style="background:#fff;border-radius:16px;max-width:360px;width:100%;padding:24px;text-align:center;font-family:inherit">
        <div style="font-size:40px;line-height:1;margin-bottom:8px">💬</div>
        <h3 style="margin:0 0 8px;font-size:18px">${escapeHtml(config.title || 'LINE 會員登入')}</h3>
        <p style="margin:0 0 16px;color:#666;font-size:14px">${escapeHtml(config.description || '登入 LINE 會員即可享有專屬服務')}</p>
        <div id="lmgStatus" style="font-size:13px;color:#888;margin-bottom:12px"></div>
        <button id="lmgLoginBtn" style="width:100%;padding:12px;border:0;border-radius:10px;background:#06C755;color:#fff;font-size:15px;font-weight:600;margin-bottom:8px;cursor:pointer">${escapeHtml(config.login_button_text || '使用 LINE 登入')}</button>
        <button id="lmgFriendBtn" style="width:100%;padding:12px;border:1px solid #06C755;border-radius:10px;background:#fff;color:#06C755;font-size:15px;font-weight:600;margin-bottom:8px;cursor:pointer;display:none">${escapeHtml(config.friend_button_text || '加入官方帳號')}</button>
        ${allowSkip ? `<button id="lmgSkipBtn" style="width:100%;padding:10px;border:0;background:transparent;color:#999;font-size:13px;cursor:pointer">${escapeHtml(config.skip_button_text || '略過')}</button>` : ''}
      </div>`;
    document.body.appendChild(gateEl);
    return gateEl;
  }
  function closeMemberGate() {
    if (gateEl && gateEl.parentNode) gateEl.parentNode.removeChild(gateEl);
    gateEl = null;
  }
  function setGateStatus(text) {
    const el = document.getElementById('lmgStatus');
    if (el) el.textContent = text || '';
  }
  function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // fix18-10-hotfix26-B（需求文件五）：沿用同一個 Gate 容器（同一個 #lineMemberGate
  // overlay／同一個 closeMemberGate() 可以關閉），只是內容換成「請先加入官方帳號」，
  // 不是另外建立一套完全不同的 Modal。
  function showFriendRequiredGate(config, opts) {
    closeMemberGate();
    gateEl = document.createElement('div');
    gateEl.id = 'lineMemberGate';
    gateEl.style.cssText = `position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.55);
      display:flex;align-items:center;justify-content:center;padding:16px;`;
    const allowSkip = !!(opts && opts.allow_skip);
    gateEl.innerHTML = `
      <div style="background:#fff;border-radius:16px;max-width:360px;width:100%;padding:24px;text-align:center;font-family:inherit">
        <div style="font-size:40px;line-height:1;margin-bottom:8px">📣</div>
        <h3 style="margin:0 0 8px;font-size:18px">請先加入 LINE 官方帳號</h3>
        <p style="margin:0 0 16px;color:#666;font-size:14px">加入或解除封鎖後，系統會自動重新確認好友狀態。</p>
        <div id="lmgStatus" style="font-size:13px;color:#888;margin-bottom:12px"></div>
        <button id="lmgAddFriendBtn" style="width:100%;padding:12px;border:0;border-radius:10px;background:#06C755;color:#fff;font-size:15px;font-weight:600;margin-bottom:8px;cursor:pointer">${escapeHtml(config.friend_button_text || '加入／解除封鎖官方帳號')}</button>
        <button id="lmgRecheckBtn" style="width:100%;padding:12px;border:1px solid #06C755;border-radius:10px;background:#fff;color:#06C755;font-size:15px;font-weight:600;cursor:pointer;margin-bottom:8px">我已完成，重新確認</button>
        ${allowSkip ? `<button id="lmgSkipBtn" style="width:100%;padding:10px;border:0;background:transparent;color:#999;font-size:13px;cursor:pointer">${escapeHtml(config.skip_button_text || '略過')}</button>` : ''}
      </div>`;
    document.body.appendChild(gateEl);
    return gateEl;
  }

  // ══════════════════════════════════════════════════════════════════
  // H1.4.10 Phase 2：friend_entry／friend_checkout 免登入加好友引導
  // （public/js/line-member-gate.js 是唯一共用實作，line-order.html／
  // line-shipping.html 都呼叫這裡，不各寫一套）。
  //
  // 與既有 showMemberGate()／showFriendRequiredGate() 的關鍵差異：那兩個是
  // 「強制」Gate（Promise 直到使用者完成登入／加好友才 resolve，用來擋
  // checkout/entry）。這裡是柔性引導——顯示與否完全不影響任何既有流程的
  // 時序，呼叫端不需要、也不應該 await 這個函式來決定是否可以繼續下單。
  // ══════════════════════════════════════════════════════════════════
  let friendGuideEl = null;

  function closeFriendGuideModal() {
    if (friendGuideEl && friendGuideEl.parentNode) friendGuideEl.parentNode.removeChild(friendGuideEl);
    friendGuideEl = null;
  }

  // 同一瀏覽器 session、同一店家、同一 mode 最多顯示一次（需求文件十一）。
  // 只存布林旗標，不含 LINE UID 或任何識別資訊。
  function _friendGuideSeenKey(storeId, mode) { return `line_friend_guide_seen_${storeId}_${mode}`; }
  function hasSeenFriendGuide(storeId, mode) {
    try { return sessionStorage.getItem(_friendGuideSeenKey(storeId, mode)) === '1'; } catch (e) { return false; }
  }
  function markFriendGuideSeen(storeId, mode) {
    try { sessionStorage.setItem(_friendGuideSeenKey(storeId, mode), '1'); } catch (e) {}
  }

  // 目前已知的好友狀態（需求文件十：Case B/C 判斷依據）。只讀取既有、已由
  // 後端驗證過的 member_session 本地快取（saveMemberSession() 寫入的
  // is_friend 欄位），絕不自行猜測或因為使用者按過「加入官方 LINE」就當作
  // true——那個按鈕只代表「被導去加好友頁」，不代表已驗證成為好友（需求
  // 文件九）。
  function knownFriendStatus(storeId) {
    const session = getMemberSession(storeId);
    if (!session) return 'unknown';
    return normalizeServerFriendStatus(session) === true ? 'friend'
      : (normalizeServerFriendStatus(session) === false ? 'non_friend' : 'unknown');
  }

  // ══════════════════════════════════════════════════════════════════
  // H1.4.10 HISTORICAL-FRIEND-FIRST-TOUCH
  //
  // 一次性、opportunistic 的 first-touch backfill：處理「在 POS 會員系統
  // 完成以前就已經加入官方帳號，但從未進過 LIFF」的歷史好友。呼叫後端
  // authoritative-friend-sync（後端親自向 LINE Platform 驗證 access
  // token／好友狀態，不信任前端自報），不強制登入、失敗一律 fail-open，
  // 絕不阻擋點餐／宅配下單。
  //
  // 安全：liff.getAccessToken() 的原始值只在這個函式的區域變數存活，
  // request 送出後立即失去所有參照（不寫入 sessionStorage／localStorage／
  // console／analytics／DB／CRM Timeline）。
  //
  // H1.4.10 BACKEND-RECONCILIATION（真機 CASE A 根因修正）：per-store
  // in-flight dedupe——entry bootstrap、focus/pageshow/visibilitychange
  // resume、checkout required gate 等多個呼叫點都可能在短時間內各自呼叫這
  // 支函式，這裡確保同一個 storeId 同時最多只有一個真正在飛的請求，其餘
  // 呼叫共用同一個 Promise（見需求文件十三：不要新增輪詢風暴）。
  const _historicalSyncInFlight = {};
  function triggerHistoricalFriendSync(storeId) {
    if (_historicalSyncInFlight[storeId]) return _historicalSyncInFlight[storeId];
    const p = (async () => {
      try {
        return await _triggerHistoricalFriendSyncInner(storeId);
      } finally {
        delete _historicalSyncInFlight[storeId];
      }
    })();
    _historicalSyncInFlight[storeId] = p;
    return p;
  }

  async function _triggerHistoricalFriendSyncInner(storeId) {
    try {
      if (!isLiffAvailable(storeId)) return { success: false, reason: 'liff_not_ready' };
      if (typeof global.liff.isLoggedIn !== 'function' || !global.liff.isLoggedIn()) {
        return { success: false, reason: 'not_logged_in' };
      }
      // H1.4.10 BACKEND-RECONCILIATION（真機 CASE A 根因修正）：原本這裡是
      // `if (knownFriendStatus(storeId) === 'friend') return {success:true,
      // friend_verified:true, source:'client_cache'};`——純本地快取
      // short-circuit。問題：member_session 是簽章過的 token，簽章本身可能
      // 仍在有效期內，但對應的 backend line_members row 可能已經被刪除（例如
      // 後台清過會員資料、或資料庫重建）。這種情況下本地快取仍然是
      // friend=true，卻完全不代表 backend 現在真的認得這個人，於是這支
      // repair 函式被永遠跳過，POS 永遠不會補建會員（真機回報的 CASE A）。
      //
      // 修正原則：local friend cache 只能是 UX hint，不能決定「backend
      // repair 不需要執行」。改成：如果手上有 member_session，先用便宜的
      // 唯讀 /friend-state 查一次「backend 現在真正的狀態」；只有 backend
      // 明確回報 member_exists=true 且 is_friend=true，才可以安全
      // short-circuit、不打 LINE Platform API（省 quota、避免輪詢風暴）。
      // backend 回報 member_exists=false（或查詢失敗／沒有 session）時，
      // 一律繼續往下執行真正的 authoritative LINE Platform 驗證＋補建
      // ——這一段完全沒有改動既有 security architecture：frontend 依然只
      // 提供 access token，是否真的 friend=true／要不要補建 member，仍然
      // 100% 由 backend 向 LINE Platform 驗證後決定（見下方 fetch）。
      let session = null;
      try { session = getMemberSession(storeId); } catch (e) { session = null; }
      if (session && session.member_session) {
        try {
          const backendState = await _fetchBackendFriendState(storeId, session.member_session);
          if (backendState && backendState.success && backendState.member_exists === true && backendState.is_friend === true) {
            return { success: true, friend_verified: true, source: 'backend_current' };
          }
        } catch (e) { /* 查詢失敗不阻擋，繼續往下走 authoritative 驗證，維持既有 fail-open 精神 */ }
      }

      let accessToken;
      try { accessToken = global.liff.getAccessToken(); } catch (e) { accessToken = null; }
      if (!accessToken) return { success: false, reason: 'no_access_token' };

      const res = await fetch('/api/line-member/authoritative-friend-sync?store_id=' + encodeURIComponent(storeId), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userAccessToken: accessToken }),
      });
      const json = await res.json().catch(() => ({ success: false, reason: 'parse_error' }));
      // accessToken 變數在這行之後不再被使用；函式結束即被 GC，不做任何額外保存。
      return json;
    } catch (e) {
      // Fail-open：LINE API / 網路例外絕不可影響下單流程，只是不建立 historical friend。
      return { success: false, reason: 'exception' };
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // H1.4.10 hotfix30-FRIEND-SECRET-UX（Friend Guide race condition 修正）
  //
  // 根因：maybeShowFriendEntryGuide()／maybeShowFriendCheckoutGuide() 原本
  // 只靠 knownFriendStatus() 判斷是否已是好友，而 knownFriendStatus() 只讀
  // 本地 member_session 快取——這份快取只有在真的跑過一次 verifyWithBackend
  // （登入／被動辨識／重新確認）後才會寫入，且 24 小時後會過期。friend_entry／
  // friend_checkout 本身是「免登入」模式，很多情況下（尚未 auto_identify、
  // session 已過期、或這是全新的 LIFF session）根本沒有機會建立這份快取，
  // 於是即使 LINE Follow Webhook 早已把後端 friend 狀態更新成 true，前端
  // 判斷用的 knownFriendStatus() 仍然是 'unknown'，導致 Guide 反覆出現。
  //
  // 修正：新增「可信任狀態」解析／回寫單一入口，優先順序：
  //   1. backend verified member_session（knownFriendStatus() 已經是 true——
  //      這份 session 本身可能來自任何一次真正打過 /api/line-member/verify
  //      的流程：登入／被動辨識／重新確認）
  //   2. LIFF 本身可用時的 trusted friendship refresh（liff.getFriendship()，
  //      直接呼叫 LINE 官方 API，不需要完整 login/verify 往返，也不算「第二套
  //      member DB」——沒有另外落地儲存，只是即時判斷用）
  // 任何一個回傳 true，就視為 friend，並讓已經開著的 Guide 立即關閉／這個
  // session 內不再顯示（reconcileFriendGuide）。查不到 true 時一律維持既有
  // fail-open：false → 允許顯示 Guide；unknown → 同樣允許顯示 Guide（不阻擋
  // 下單，也不假裝已確認）。
  //
  // Reality note（誠實揭露技術邊界，避免誤導）：LINE Follow Webhook 更新的
  // 是「backend 這邊的 member state」（見 routes/line-webhook.js），本輪
  // refreshAuthoritativeFriendState() 完全不呼叫 backend、不打
  // /api/line-member/verify，只使用（1）既有的 backend-verified
  // member_session，或（2）LIFF SDK 自己的 getFriendship()。兩者最終認定的
  // 好友關係會是同一個 LINE Platform 事實，但技術路徑不同——如果 LIFF
  // getFriendship() 不可用（例如非 LINE App 內建瀏覽器）且 local session
  // 恰好是 stale/absent，本輪不宣稱前端能主動查回 backend 因 Follow
  // Webhook 才更新的最新 member state；這種情況下維持既有 fail-open（顯示
  // Guide，不阻擋下單），不是誤判為好友，也不是掛住流程。若未來真的需要
  // 「前端主動查一次 backend 最新 friend 狀態、且不觸發 liff.login()」，
  // 現成可用的路徑是既有的 _passiveVerifyWithBackend()（本來就是為了不
  // 強迫登入而設計），但它目前的 analytics.gate_stage 固定寫死
  // 'liff_auto_identify'，直接借用會讓 backend 的 Auto Identify 分析語意
  // 被污染（friend_entry/checkout 觸發的 refresh 會被誤記成 Auto Identify
  // 事件）。這屬於需要小幅 backend 調整（例如讓 gate_stage 可由呼叫端傳入）
  // 才能乾淨支援的後續工作，本輪未實作，也未擅自擴大 scope 新增第二套
  // API／資料庫。
  // ══════════════════════════════════════════════════════════════════

  // B4：單一邏輯——任何「可信」狀態更新後都呼叫這裡，讓 modal open/close
  // 狀態與 member 狀態保持一致，不讓兩者各自獨立判斷。memberState 可以是
  // 布林值（已經確定 true）或後端/verify 回應物件（內部用
  // normalizeServerFriendStatus() 判斷）。
  function reconcileFriendGuide(storeId, memberState) {
    try {
      const isFriend = memberState === true ? true : normalizeServerFriendStatus(memberState) === true;
      if (!isFriend) return;
      if (friendGuideEl) closeFriendGuideModal();
      // 已確認為好友：這個 session 內 friend_entry／friend_checkout 兩種
      // Guide 都不應該再出現（即使某一種原本還沒被評估過）。
      if (storeId) {
        markFriendGuideSeen(storeId, 'friend_entry');
        markFriendGuideSeen(storeId, 'friend_checkout');
      }
    } catch (e) { /* reconcile 失敗絕不可拋出例外影響其他流程 */ }
  }

  // B2/B3：可信任好友狀態的「主動 refresh」。這是獨立、async 的 internal
  // helper，刻意不是 maybeShowFriendEntryGuide()／maybeShowFriendCheckoutGuide()
  // 本身的一部分——那兩個 Guide 函式維持既有同步 public API 契約（呼叫端遍布
  // line-order.html／line-shipping.html 的同步 click handler openCheckoutStep()，
  // 且既有 Phase 2 T4 明確驗證同步回傳，見 CHANGELOG 說明），不得因為這次
  // race condition 修正而改變。
  //
  // 呼叫方式：
  //   - async bootstrap（_initLineMemberGateFromShopData 等）：await 這支函式
  //     完成後，再呼叫同步的 maybeShowFriendEntryGuide()／…CheckoutGuide()，
  //     讓 Guide 評估當下就拿得到最新狀態（正常路徑，不會有 race）。
  //   - 同步的 openCheckoutStep() click handler：無法 await，改成
  //     「fire-and-forget＋.catch(()=>{})」，在呼叫同步 Guide 函式之後才觸發；
  //     若稍後才確認 friend=true，交由 reconcileFriendGuide() 把剛顯示的
  //     Guide 關閉（不阻擋 checkout、不重複送 guide_view、不會有 unhandled
  //     rejection）。
  //
  // ══════════════════════════════════════════════════════════════════
  // H1.4.10 hotfix30-B5-R5.4-FRIEND-LIVE（TASK 2：Backend authoritative
  // refresh）—— 呼叫 POST /api/line-member/friend-state，用既有（已驗證
  // 過身份的）member_session 直接重新讀一次 DB 目前的 is_friend，完全不
  // 呼叫 LINE API、不觸發 liff.login()、不建立/更新會員資料、不送出任何
  // analytics／GA4/Meta 事件（見 routes/line-member.js 對應端點註解、
  // 需求文件 TASK 3）。沒有 member_session 時直接回傳 null（沒有可信身份
  // 可以查詢，不新增任何未驗證來源）。
  // ══════════════════════════════════════════════════════════════════
  async function _fetchBackendFriendState(storeId, memberSessionToken) {
    if (!memberSessionToken) return null;
    try {
      const res = await fetch('/api/line-member/friend-state?store_id=' + encodeURIComponent(storeId), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ member_session: memberSessionToken }),
      });
      return await res.json();
    } catch (e) {
      return null;
    }
  }

  // 把 backend 剛查回的最新 is_friend 寫回本地快取，讓同一個 session 內
  // 之後的 knownFriendStatus() 判斷立即拿到最新值，不用等下一次完整
  // verify（登入／被動辨識）才會更新這份快取。只更新既有快取內容，不建立
  // 新的 member_session（沒有 session 就代表沒有可信身份，不能無中生有）。
  function _updateCachedFriendStatus(storeId, isFriend, lastCheckAt) {
    try {
      const raw = localStorage.getItem(sessionKey(storeId));
      if (!raw) return;
      const data = JSON.parse(raw);
      if (!data) return;
      data.is_friend = isFriend;
      if (lastCheckAt) data.last_friend_check_at = lastCheckAt;
      localStorage.setItem(sessionKey(storeId), JSON.stringify(data));
    } catch (e) { /* 本地快取更新失敗不可影響流程 */ }
  }

  // TASK 5／FRIEND-LIVE-5：backend 已驗證的 friend_status=false，但這次
  // liff.getFriendship() 回報 true 時，只留稽核紀錄（line_friend_events／
  // line_member_history），絕不藉此直接把 is_friend 改成 true——那必須仍然
  // 只能由 Follow/Unfollow Webhook 或後端自己呼叫 LINE API 驗證後才能變更
  // （見 routes/line-member.js POST /friend-conflict、utils/lineFriendSync.js
  // 的 friendship_conflict_detected 事件類型）。best-effort，失敗不阻擋流程。
  async function _reportFriendStateConflict(storeId, memberSessionToken) {
    if (!memberSessionToken) return;
    try {
      await fetch('/api/line-member/friend-conflict?store_id=' + encodeURIComponent(storeId), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ member_session: memberSessionToken, client_signal: 'liff_getFriendship_true' }),
      });
    } catch (e) { /* 稽核紀錄失敗不可阻擋流程 */ }
  }

  // 回傳 'friend' / 'non_friend' / 'unknown'。絕不拋出例外、絕不呼叫
  // liff.login()、絕不阻擋任何下單流程。
  //
  // TASK 5 precedence（不得顛倒）：
  //   1. Backend refreshed member.friend === true         → 'friend'（NO GUIDE）
  //   2. 否則 LIFF getFriendship().friendFlag === true     → 'friend'（NO GUIDE，並 reconcile）
  //   3. 兩者都無法確認                                     → 依既有 friend_entry／
  //      friend_checkout 規則顯示 Guide（'non_friend' 或 'unknown'）
  // 禁止：任何 local unknown 覆蓋已確認的 backend true。
  // R54.4：Required Gate 需要知道「friend」的來源。refreshAuthoritativeFriendState() 對柔性引導（UX）沿用既有行為，
  // 回傳值不變；Required Gate 改用 _refreshAuthoritativeFriendStateDetailed()，不接受只有本機 session 快取的 friend。
  async function refreshAuthoritativeFriendState(storeId) {
    return (await _refreshAuthoritativeFriendStateDetailed(storeId)).state;
  }
  async function _refreshAuthoritativeFriendStateDetailed(storeId) {
    const R = (state, source) => ({ state, source });
    let session = null;
    let sessionFriend = null;
    try {
      session = getMemberSession(storeId);
      sessionFriend = session ? normalizeServerFriendStatus(session) : null;
    } catch (e) { session = null; sessionFriend = null; }

    // H1.4.10 BACKEND-RECONCILIATION：backend 明確回報 member_exists===false
    // 時的旗標——即使本地 session 快取（member_session 簽章可能仍有效，但
    // 對應的 backend line_members row 已經被刪除）宣稱 is_friend=true，也
    // 不能讓下面的 `sessionFriend === true` fast path 直接 return 'friend'
    // （見需求文件 Section 2：「backend member missing + local sessionFriend
    // =true → 不得直接 return friend」）。注意：只有 backend 明確回報
    // member_exists===false 時才會設這個旗標；backend 回應缺少這個欄位
    // （例如較舊的 mock／未升級的呼叫端測試）或查詢失敗時，member_exists
    // 是 undefined（不是 false），這裡刻意用嚴格比較 === false，行為
    // 完全向下相容既有呼叫端。
    let backendMemberMissing = false;

    // Step 1：Backend authoritative refresh（TASK 2）。即使本地快取目前是
    // unknown／stale，只要 backend DB 目前已經是 true，一律優先採用（TASK 5
    // 禁止清單第一條）。
    if (session && session.member_session) {
      try {
        const backendState = await _fetchBackendFriendState(storeId, session.member_session);
        if (backendState && backendState.success) {
          if (backendState.member_exists === false) {
            backendMemberMissing = true;
          } else {
            if (backendState.is_friend === true) {
              _updateCachedFriendStatus(storeId, true, backendState.last_friend_check_at);
              reconcileFriendGuide(storeId, true);
              return R('friend', 'backend');
            }
            if (backendState.is_friend === false) {
              _updateCachedFriendStatus(storeId, false, backendState.last_friend_check_at);
              sessionFriend = false;
            }
          }
        }
      } catch (e) { /* 不可阻擋流程，維持既有 fail-open */ }
    }

    if (!backendMemberMissing && sessionFriend === true) { reconcileFriendGuide(storeId, true); return R('friend', 'session_cache'); }

    // Step 2：LIFF 本身的 trusted friendship refresh（既有行為，維持不變）。
    // R54.4：本店 LIFF 已知初始化失敗時不呼叫（未初始化不可使用 isLoggedIn／getFriendship）。
    try {
      if (!_liffKnownUnready(storeId) && global.liff && typeof global.liff.isLoggedIn === 'function' && global.liff.isLoggedIn()) {
        const flag = await getClientFriendFlag();
        if (flag === true) {
          // FRIEND-LIVE-5：backend 剛確認過 false，但這次 client 端說 true——
          // 只做 UX 層 suppress + 留稽核紀錄，不動安全欄位。
          if (sessionFriend === false) {
            try { await _reportFriendStateConflict(storeId, session && session.member_session); } catch (e) {}
          }
          if (backendMemberMissing) {
            // LIFF 端確認目前確實是好友，但 backend member row 不存在——
            // 觸發既有 Historical authoritative repair（fire-and-forget，
            // 不阻擋這次 UX 判斷；triggerHistoricalFriendSync() 內部本身有
            // per-store in-flight dedupe，不會造成重複請求），讓 backend
            // member 補建，之後 /friend-state 才會看到 member_exists=true。
            try {
              const _p = triggerHistoricalFriendSync(storeId);
              if (_p && typeof _p.catch === 'function') _p.catch(() => {});
            } catch (e) {}
          }
          reconcileFriendGuide(storeId, true);
          return R('friend', 'liff_client');
        }
      }
    } catch (e) { /* 不可阻擋流程，維持既有 fail-open */ }

    if (backendMemberMissing) {
      // 這裡走到代表：backend 明確回報 member 不存在，且上面 Step 2 也沒能
      // 在這次呼叫裡確認 LIFF trusted friendship（例如非 LIFF 環境／未登入／
      // 目前查到的 friendFlag 不是 true）。仍然背景嘗試一次 repair（同樣
      // fire-and-forget、共用 in-flight dedupe），不阻擋這次回傳；回傳
      // 'unknown' 而不是沿用可能過期的 sessionFriend，避免任何呼叫端把這次
      // 結果誤當成「backend 目前確認是好友」。
      try {
        const _p = triggerHistoricalFriendSync(storeId);
        if (_p && typeof _p.catch === 'function') _p.catch(() => {});
      } catch (e) {}
      return R('unknown', 'backend_member_missing');
    }
    return sessionFriend === false ? R('non_friend', 'backend') : R('unknown', 'none');
  }

  // metadata 白名單（需求文件十三），與 routes/analytics.js 的
  // sanitizeFriendGuideMetadata() 兩端各自驗證一次（defense in depth）。
  function _buildFriendGuideMetadata(storeId, gateMode, ids, extra) {
    const meta = {
      gate_mode: gateMode,
      page_type: (ids && ids.order_mode) || '',
      checkout_stage: (ids && ids.checkout_stage) || '',
      has_member_session: !!getMemberSession(storeId),
      known_friend_status: knownFriendStatus(storeId),
    };
    if (extra && extra.skip_reason) meta.skip_reason = extra.skip_reason;
    return meta;
  }
  function _emitFriendGuideEvent(onEvent, eventName, storeId, gateMode, ids, extra) {
    try { onEvent && onEvent(eventName, { metadata: _buildFriendGuideMetadata(storeId, gateMode, ids, extra) }); }
    catch (e) { /* Analytics 失敗絕不可阻擋下單流程 */ }
  }

  // 只打開加好友連結，不呼叫 liff.requestFriendship()（那支 API 需要使用者
  // 已透過 LIFF 登入，friend_entry／friend_checkout 明確定義為「免登入」，
  // 不應該有任何隱性登入要求）。沿用既有 config.add_friend_url 這個唯一
  // Single Source of Truth（由頁面的 _buildLineMemberGateConfig() 依
  // add_friend_url || line_add_friend_url || line_member_add_friend_url
  // 既有優先順序解析好），不新增第三個網址設定。
  function openFriendGuideLink(config) {
    const url = config && config.add_friend_url;
    if (!url) return { opened: false, reason: 'no_url' };
    try {
      if (!_liffKnownUnready(getCurrentStoreId()) && global.liff && typeof global.liff.isInClient === 'function' && global.liff.isInClient() && typeof global.liff.openWindow === 'function') { // R54.4：初始化失敗時不用 openWindow
        global.liff.openWindow({ url, external: true });
      } else {
        global.window.open(url, '_blank');
      }
      return { opened: true };
    } catch (e) {
      try { global.window.open(url, '_blank'); return { opened: true }; } catch (e2) { return { opened: false, reason: 'open_failed' }; }
    }
  }

  // 共用 Modal 渲染。手機安全：max-height + overflow:auto 避免超出
  // viewport；padding 使用 env(safe-area-inset-*) fallback；深色/淺色沿用
  // 既有 Gate 同一套白底卡片風格（與點餐頁既有 Modal 視覺一致）；不鎖
  // body scroll（與既有 showMemberGate()/showFriendRequiredGate() 行為一致，
  // 不引入新的 scroll-lock 風險）。
  function _renderFriendGuideModal({ title, description, primaryText, secondaryText }) {
    closeFriendGuideModal();
    friendGuideEl = document.createElement('div');
    friendGuideEl.id = 'lineFriendGuideModal';
    friendGuideEl.style.cssText = `position:fixed;inset:0;z-index:99998;background:rgba(0,0,0,.5);
      display:flex;align-items:flex-end;justify-content:center;
      padding:16px;padding-bottom:calc(16px + env(safe-area-inset-bottom, 0px));`;
    friendGuideEl.innerHTML = `
      <div style="background:#fff;border-radius:16px;max-width:400px;width:100%;
          max-height:calc(100vh - 32px);overflow:auto;padding:20px;text-align:center;
          font-family:inherit;box-shadow:0 8px 30px rgba(0,0,0,.2)" role="dialog" aria-modal="true">
        <button id="lfgCloseBtn" aria-label="關閉" style="position:absolute;margin-top:-12px;margin-left:calc(100% - 44px);
            width:32px;height:32px;border:0;background:transparent;color:#999;font-size:20px;cursor:pointer">✕</button>
        <div style="font-size:36px;line-height:1;margin-bottom:8px">💬</div>
        <h3 style="margin:0 0 8px;font-size:17px">${escapeHtml(title)}</h3>
        <p style="margin:0 0 16px;color:#666;font-size:14px;white-space:pre-line">${escapeHtml(description)}</p>
        <button id="lfgPrimaryBtn" style="width:100%;padding:12px;border:0;border-radius:10px;background:#06C755;color:#fff;font-size:15px;font-weight:600;margin-bottom:8px;cursor:pointer">${escapeHtml(primaryText)}</button>
        <button id="lfgSecondaryBtn" style="width:100%;padding:10px;border:0;background:transparent;color:#999;font-size:13px;cursor:pointer">${escapeHtml(secondaryText)}</button>
      </div>`;
    document.body.appendChild(friendGuideEl);
    return friendGuideEl;
  }

  // 需求文件八：Friend Mode 已開啟，但沒有有效加好友網址時的安全 fallback。
  // 只顯示提示 + 一顆「繼續」按鈕，不報錯、不顯示空白按鈕、不阻擋 checkout、
  // 不自動跳 LINE Login。
  function _renderFriendGuideMissingUrlModal() {
    closeFriendGuideModal();
    friendGuideEl = document.createElement('div');
    friendGuideEl.id = 'lineFriendGuideModal';
    friendGuideEl.style.cssText = `position:fixed;inset:0;z-index:99998;background:rgba(0,0,0,.5);
      display:flex;align-items:flex-end;justify-content:center;
      padding:16px;padding-bottom:calc(16px + env(safe-area-inset-bottom, 0px));`;
    friendGuideEl.innerHTML = `
      <div style="background:#fff;border-radius:16px;max-width:400px;width:100%;
          max-height:calc(100vh - 32px);overflow:auto;padding:20px;text-align:center;
          font-family:inherit;box-shadow:0 8px 30px rgba(0,0,0,.2)" role="dialog" aria-modal="true">
        <p style="margin:0 0 16px;color:#666;font-size:14px">尚未設定官方 LINE 加好友網址，您仍可繼續下單。</p>
        <button id="lfgContinueBtn" style="width:100%;padding:12px;border:0;border-radius:10px;background:#06C755;color:#fff;font-size:15px;font-weight:600;cursor:pointer">繼續</button>
      </div>`;
    document.body.appendChild(friendGuideEl);
    return friendGuideEl;
  }

  function _showMissingUrlFallback(storeId, gateMode, ids, onEvent) {
    _renderFriendGuideMissingUrlModal();
    _emitFriendGuideEvent(onEvent, 'line_friend_guide_view', storeId, gateMode, ids);
    const btn = document.getElementById('lfgContinueBtn');
    if (btn) btn.addEventListener('click', () => {
      _emitFriendGuideEvent(onEvent, 'line_friend_guide_skipped', storeId, gateMode, ids, { skip_reason: gateMode === 'friend_checkout' ? 'continue_checkout' : 'browse' });
      closeFriendGuideModal();
    });
  }

  // friend_entry：進站引導。非阻塞——顯示與否、使用者選擇什麼，完全不影響
  // 點餐／加入購物車／checkout_click／送單（需求文件四）。
  //
  // 維持同步 public API（不 async／不回傳 Promise）——production call site
  // （line-order.html／line-shipping.html 的 openCheckoutStep() 是同步 click
  // handler，不能安全 await）與既有 Phase 2 T4 都明確要求同步回傳。真正需要
  // async 的「trusted friendship refresh」在呼叫端另外用 refreshAuthoritativeFriendState()
  // 處理（bootstrap 階段 await；checkout click handler fire-and-forget +
  // reconcileFriendGuide 事後修正），這裡只讀取當下已經 resolve 好的同步狀態。
  function maybeShowFriendEntryGuide(storeId, config, ids, onEvent) {
    if (!config || !config.gate_enabled || config.gate_mode !== 'friend_entry') return { shown: false, reason: 'mode_mismatch' };
    if (hasSeenFriendGuide(storeId, 'friend_entry')) return { shown: false, reason: 'already_seen' };
    // Case B：已可信確認是好友（backend verified member_session），可以選擇
    // 不再顯示（需求文件十）。呼叫端若想在評估「之前」就把 unknown 更新成
    // true，應先 await refreshAuthoritativeFriendState()，那支函式成功時會
    // 自己呼叫 reconcileFriendGuide() 把 hasSeenFriendGuide 標記為已看過，
    // 所以即使這裡才第一次呼叫，也不會誤顯示。
    if (knownFriendStatus(storeId) === 'friend') {
      markFriendGuideSeen(storeId, 'friend_entry');
      return { shown: false, reason: 'already_friend' };
    }
    markFriendGuideSeen(storeId, 'friend_entry');
    if (!config.add_friend_url) {
      _showMissingUrlFallback(storeId, 'friend_entry', ids, onEvent);
      return { shown: true, missingUrl: true };
    }
    _renderFriendGuideModal({
      title: '加入官方 LINE',
      description: '加入後可接收訂單通知、優惠與購物車找回。\n您也可以先逛逛，不影響本次下單。',
      primaryText: '加入官方 LINE',
      secondaryText: '先逛逛',
    });
    _emitFriendGuideEvent(onEvent, 'line_friend_guide_view', storeId, 'friend_entry', ids);
    const primaryBtn = document.getElementById('lfgPrimaryBtn');
    const secondaryBtn = document.getElementById('lfgSecondaryBtn');
    const closeBtn = document.getElementById('lfgCloseBtn');
    if (primaryBtn) primaryBtn.addEventListener('click', () => {
      // B5：點擊只代表「被導去加好友頁」，不代表 friend=true（需求文件七
      // 禁止清單第一條）。這裡只標記「等待從外部加好友頁返回」，交由既有
      // visibilitychange/pageshow/focus（attemptAutoFriendshipResume，已有
      // debounce + in-flight guard）返回時做真正的 trusted refresh。
      markAwaitingFriendshipReturn();
      openFriendGuideLink(config);
      _emitFriendGuideEvent(onEvent, 'line_friend_link_clicked', storeId, 'friend_entry', ids);
      closeFriendGuideModal();
    });
    if (secondaryBtn) secondaryBtn.addEventListener('click', () => {
      _emitFriendGuideEvent(onEvent, 'line_friend_guide_skipped', storeId, 'friend_entry', ids, { skip_reason: 'browse' });
      closeFriendGuideModal();
    });
    if (closeBtn) closeBtn.addEventListener('click', () => {
      _emitFriendGuideEvent(onEvent, 'line_friend_guide_skipped', storeId, 'friend_entry', ids, { skip_reason: 'close' });
      closeFriendGuideModal();
    });
    return { shown: true };
  }

  // friend_checkout：只能在真正的 checkout_click 已經成立、畫面已經切換到
  // 結帳頁「之後」呼叫（呼叫端負責這個時序，見 line-order.html／
  // line-shipping.html 的 openCheckoutStep() 真實按鈕 handler）。這裡本身
  // 不重新判斷是否為真實點擊，也絕不送出／影響 checkout_click 本身。
  //
  // 同 maybeShowFriendEntryGuide：維持同步 public API（不 async），呼叫端
  // openCheckoutStep() 本身是同步 click handler，不能安全 await——真正的
  // async trusted refresh 由呼叫端另外用 refreshAuthoritativeFriendState()
  // fire-and-forget 觸發，稍後靠 reconcileFriendGuide() 修正。
  function maybeShowFriendCheckoutGuide(storeId, config, ids, onEvent) {
    if (!config || !config.gate_enabled || config.gate_mode !== 'friend_checkout') return { shown: false, reason: 'mode_mismatch' };
    if (hasSeenFriendGuide(storeId, 'friend_checkout')) return { shown: false, reason: 'already_seen' };
    // Case C：LIFF 內已確認是好友 → 直接 checkout，不顯示引導。
    if (knownFriendStatus(storeId) === 'friend') {
      markFriendGuideSeen(storeId, 'friend_checkout');
      return { shown: false, reason: 'already_friend' };
    }
    markFriendGuideSeen(storeId, 'friend_checkout');
    const checkoutIds = { ...(ids || {}), checkout_stage: 'checkout' };
    if (!config.add_friend_url) {
      _showMissingUrlFallback(storeId, 'friend_checkout', checkoutIds, onEvent);
      return { shown: true, missingUrl: true };
    }
    _renderFriendGuideModal({
      title: '加入官方 LINE',
      description: '加入後可接收訂單通知、優惠與購物車找回。\n您也可以直接繼續結帳，不影響本次下單。',
      primaryText: '加入官方 LINE',
      secondaryText: '繼續結帳',
    });
    _emitFriendGuideEvent(onEvent, 'line_friend_guide_view', storeId, 'friend_checkout', checkoutIds);
    const primaryBtn = document.getElementById('lfgPrimaryBtn');
    const secondaryBtn = document.getElementById('lfgSecondaryBtn');
    const closeBtn = document.getElementById('lfgCloseBtn');
    // 需求文件六：按「加入官方 LINE」只開啟連結、保留購物車與結帳狀態，
    // 絕不要求「確認已加入」才放行——這裡完成後同樣直接關閉 Modal，不阻擋。
    if (primaryBtn) primaryBtn.addEventListener('click', () => {
      // B5：同 friend_entry，點擊不代表 friend=true，只標記等待返回時
      // 用既有 debounce/in-flight guard 的 attemptAutoFriendshipResume 做
      // 真正的 trusted refresh。
      markAwaitingFriendshipReturn();
      openFriendGuideLink(config);
      _emitFriendGuideEvent(onEvent, 'line_friend_link_clicked', storeId, 'friend_checkout', checkoutIds);
      closeFriendGuideModal();
    });
    if (secondaryBtn) secondaryBtn.addEventListener('click', () => {
      _emitFriendGuideEvent(onEvent, 'line_friend_guide_skipped', storeId, 'friend_checkout', checkoutIds, { skip_reason: 'continue_checkout' });
      closeFriendGuideModal();
    });
    if (closeBtn) closeBtn.addEventListener('click', () => {
      _emitFriendGuideEvent(onEvent, 'line_friend_guide_skipped', storeId, 'friend_checkout', checkoutIds, { skip_reason: 'close' });
      closeFriendGuideModal();
    });
    return { shown: true };
  }

  // ══════════════════════════════════════════════════════════════════
  // fix18-10-hotfix26-I（需求文件八～十六）：Facebook／Instagram 內建瀏覽器
  // 外部開啟引導。獨立於 #lineMemberGate（同一時間只會有一個這種引導，見
  // externalGuideVisible），不重用會員登入/好友 Gate 的 overlay，避免關閉時
  // 誤觸發彼此的 resolve。
  // ══════════════════════════════════════════════════════════════════
  let externalGuideEl = null;
  let externalGuideVisible = false;
  let externalLoginActionInProgress = false; // 需求文件十五：跳轉前鎖定一次操作

  function closeExternalBrowserLoginGuide() {
    if (externalGuideEl && externalGuideEl.parentNode) externalGuideEl.parentNode.removeChild(externalGuideEl);
    externalGuideEl = null;
    externalGuideVisible = false;
  }

  // ══════════════════════════════════════════════════════════════════
  // fix18-10-hotfix26-F8-B（需求文件三～七）：Messenger →「到 LINE 完成結帳」。
  // 讀取既有 ORDER_CART_KEY（line-order.html 既有購物車 localStorage 機制，見
  // persistCart()），組成後端 /api/line-checkout-handoff/create 需要的
  // cart.items + checkout_context，不重寫購物車邏輯、不新增第二套購物車儲存。
  // 非 line-order.html 頁面（完全沒有這個 key）會安全回傳 null，呼叫端 fallback
  // 到舊有「嘗試使用 LINE 開啟」流程。
  //
  // fix18-10-hotfix29-C（需求文件三／十）：原本「解析出 0 個有效商品」時也會
  // 回傳 null，導致 createLineCheckoutHandoff() 直接在前端猜測是 empty_cart、
  // 完全不呼叫 create API——後台診斷因此永遠看不到真正的 http_status（沒有
  // 送出過請求，本來就不會有），也讓「使用者手機上明明看到購物車有商品，
  // 但 Handoff 卻回報 empty_cart」這種矛盾無法被診斷出來。現在只有「完全沒有
  // ORDER_CART_KEY 這個 key」（代表這個頁面根本沒有購物車機制）才回傳 null；
  // key 存在但商品數為 0，一律照樣送到 create API，讓後端用同一套
  // HANDOFF_EMPTY_CART 分類回應（真正的 http_status + error_code），不再由
  // 前端自己短路猜測。
  function _readStoredCartForHandoff(storeId) {
    try {
      const raw = global.localStorage.getItem('line_order_cart_' + storeId);
      if (!raw) return null; // 這個頁面完全沒有購物車機制，Handoff 不適用
      const data = JSON.parse(raw);
      if (!data || !data.cart || typeof data.cart !== 'object') return null;
      const items = Object.entries(data.cart)
        .map(([pid, qty]) => ({ product_id: Number(pid), qty: Number(qty) }))
        .filter(i => i.product_id && i.qty > 0);
      // 需求文件十：items 可能是空陣列（購物車真的是空的）——不在這裡短路，
      // 讓 create API 用一致的錯誤分類回應，前端才能拿到真正的 http_status。
      let url;
      try { url = new URL(global.location.href); } catch (e) { url = null; }
      const attribution = {
        utm_source: url ? (url.searchParams.get('utm_source') || '') : '',
        utm_medium: url ? (url.searchParams.get('utm_medium') || '') : '',
        utm_campaign: url ? (url.searchParams.get('utm_campaign') || '') : '',
        utm_content: url ? (url.searchParams.get('utm_content') || '') : '',
        fbclid: url ? (url.searchParams.get('fbclid') || '') : '',
        referrer: (global.document && global.document.referrer) || '',
        landing_url: getSafeCurrentPageUrl(),
        source_platform: detectBrowserEnvironment().browser,
      };
      return {
        cart: { items },
        checkout_context: {
          order_type: data.order_mode || '',
          pickup_date: data.pickup_date || '',
          pickup_time: data.pickup_time || '',
          delivery_address: (data.customer && data.customer.delivery_address) || '',
          delivery_note: (data.customer && data.customer.delivery_address_note) || '',
          payment_method: data.payment_method || '',
          coupon_code: data.coupon_code || '',
          customer_phone: (data.customer && data.customer.phone) || '',
        },
        attribution,
        // 需求文件三：安全前端診斷欄位（不含完整商品明細／電話／地址／token）。
        _diag: {
          cart_item_count: items.length,
          has_store_id: !!storeId,
          has_valid_product_id: items.every((i) => Number.isFinite(i.product_id) && i.product_id > 0),
          has_positive_quantity: items.every((i) => Number.isFinite(i.qty) && i.qty > 0),
        },
      };
    } catch (e) { return null; }
  }

  // ══════════════════════════════════════════════════════════════════
  // fix18-10-hotfix29-B（需求文件三～八）：Handoff 診斷 × Response Normalize
  // × Timeout × 有限重試。目標——精確區分 iPhone 13 Pro／17 在 Messenger
  // WebView 到底卡在哪個階段失敗，不再只有籠統的「無法準備 LINE 結帳」。
  // ══════════════════════════════════════════════════════════════════

  // 需求文件五：正式環境預設關閉逐階段 verbose console log，只在明確開啟時
  // 輸出（由呼叫端依 config.line_handoff_debug 設定）。錯誤摘要本身已經過
  // 遮罩，不受這個開關限制。
  let _handoffDebugEnabled = false;
  function setHandoffDebugEnabled(v) { _handoffDebugEnabled = !!v; }

  function _handoffLog(stage, extra) {
    try {
      if (!_handoffDebugEnabled) return;
      console.info('[LINE_HANDOFF]', Object.assign({ stage }, extra || {}));
    } catch (e) { /* log 失敗不得影響流程 */ }
  }

  // 需求文件六：後端目前一律回傳 snake_case（見 routes/line-checkout-handoff.js），
  // 但前端不假設永遠如此——未來欄位命名調整、或新舊後端並存時仍要能解析，
  // 兩種命名都接受，缺欄位時明確回傳 null（不是 undefined，方便判斷）。
  function normalizeHandoffResponse(raw) {
    const r = raw || {};
    return {
      ok: r.ok === true,
      cartCode: r.cart_code || r.cartCode || null,
      lineOaMessageUrl: r.line_oa_message_url || r.lineOaMessageUrl || null,
      lineOaConfigured: !!(r.line_oa_configured !== undefined ? r.line_oa_configured : r.lineOaConfigured),
      // fix18-10-hotfix29-C（需求文件九）：add_friend_url 一併 normalize，讓
      // create API 的回應成為前端唯一的、最新鮮的 add_friend_url 來源。
      addFriendUrl: r.add_friend_url || r.addFriendUrl || null,
      expiresAt: r.expires_at || r.expiresAt || null,
      errorCode: r.error_code || r.errorCode || null,
      message: r.message || null,
    };
  }

  // 需求文件七：不讓 Messenger WebView 無限 pending。AbortController 在極舊
  // WebView 若不存在，安全退化成「不加 timeout」，不拋例外中斷流程。
  async function fetchWithTimeout(url, options, timeoutMs) {
    const ms = timeoutMs || 8000;
    if (typeof global.AbortController !== 'function') {
      return global.fetch(url, options);
    }
    const controller = new global.AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
      return await global.fetch(url, Object.assign({}, options, { signal: controller.signal }));
    } finally {
      clearTimeout(timer);
    }
  }

  // 需求文件八：只有這幾類錯誤可自動重試，最多重試一次（共兩次嘗試）。
  // store setting missing／Basic ID missing／invalid cart／empty cart／
  // HTTP 400／401／403 都不重試（重試也不會成功，只會拖長等待）。
  // 需求文件八：只有暫時性錯誤可重試——網路/timeout/5xx／DB 暫時失敗／內部
  // 錯誤都可能只是瞬時問題；購物車資料本身有問題（empty/invalid/缺商品ID/
  // 數量不合法）或 store 設定問題重試也不會變好，不重試。
  const HANDOFF_RETRYABLE_CODES = {
    HANDOFF_TIMEOUT: 1, HANDOFF_NETWORK: 1, HANDOFF_HTTP_5XX: 1, HANDOFF_INVALID_JSON: 1,
    HANDOFF_CREATE_DB_FAILED: 1, HANDOFF_CREATE_INTERNAL_ERROR: 1,
  };
  // 需求文件八／十一：獨立成小函式方便 smoke test 直接驗證分類規則，不用
  // 每次都跑一整輪 fetch mock。
  function shouldRetryHandoff(errorCode) { return !!HANDOFF_RETRYABLE_CODES[errorCode]; }

  // 需求文件十五：使用者可截圖回報的簡短代碼，不顯示技術堆疊。
  const HANDOFF_ERROR_DISPLAY_MAP = {
    HANDOFF_TIMEOUT: 'HOF-TIMEOUT',
    HANDOFF_NETWORK: 'HOF-NETWORK',
    HANDOFF_HTTP_4XX: 'HOF-HTTP-4XX',
    HANDOFF_HTTP_5XX: 'HOF-HTTP-5XX',
    HANDOFF_INVALID_JSON: 'HOF-INVALID-JSON',
    HANDOFF_MISSING_CART_CODE: 'HOF-MISSING-CODE',
    HANDOFF_MISSING_LINE_URL: 'HOF-MISSING-URL',
    HANDOFF_UI_APPLY_FAILED: 'HOF-UI',
    // fix18-10-hotfix29-C（需求文件五）：後端 create API 明確錯誤分類，對應
    // 顯示碼，讓顧客回報的不再只是「HOF-UNKNOWN」。
    HANDOFF_EMPTY_CART: 'HOF-EMPTY-CART',
    HANDOFF_INVALID_CART: 'HOF-INVALID-CART',
    HANDOFF_PRODUCT_ID_MISSING: 'HOF-BAD-PRODUCT',
    HANDOFF_QUANTITY_INVALID: 'HOF-BAD-QTY',
    HANDOFF_STORE_ID_MISSING: 'HOF-NO-STORE',
    HANDOFF_STORE_NOT_FOUND: 'HOF-STORE-404',
    HANDOFF_BASIC_ID_MISSING: 'HOF-NO-BASIC-ID',
    HANDOFF_ADD_FRIEND_URL_MISSING: 'HOF-NO-ADD-FRIEND',
    HANDOFF_CREATE_DB_FAILED: 'HOF-DB',
    HANDOFF_CREATE_INTERNAL_ERROR: 'HOF-INTERNAL',
  };
  function handoffErrorCodeToDisplay(code) { return HANDOFF_ERROR_DISPLAY_MAP[code] || 'HOF-UNKNOWN'; }

  function classifyHandoffDeviceBrowser(environment) {
    const device = environment.isIOS ? 'iphone' : (environment.isAndroid ? 'android' : 'other');
    const browser = environment.isLine ? 'line_liff'
      : (environment.isFacebook ? 'messenger_webview' : (environment.isInstagram ? 'instagram_webview' : 'other'));
    return { device, browser };
  }

  // 需求文件五：回報安全診斷摘要給後端（fire-and-forget，絕不 await、絕不
  // 因為失敗而擋住結帳主流程；payload 只放白名單欄位，見後端
  // routes/line-checkout-handoff.js 的 /diagnostics 端點）。
  function reportHandoffDiagnostics(storeId, fields) {
    try {
      if (!global.fetch) return;
      const p = global.fetch(`/api/line-checkout-handoff/diagnostics?store_id=${encodeURIComponent(storeId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(fields || {}),
      });
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (e) { /* 診斷回報失敗不得影響結帳主流程 */ }
  }

  // 需求文件五～八：呼叫後端建立 cart token。內建 timeout／錯誤分類／有限
  // 重試／診斷回報，回傳值一律經過 normalizeHandoffResponse()，並附上
  // errorCode 讓呼叫端能顯示需求文件十五的 HOF-* 代碼。
  async function createLineCheckoutHandoff(storeId, diagCtx) {
    const ctx = diagCtx || { device: 'other', browser: 'other' };

    const payload = _readStoredCartForHandoff(storeId);
    if (!payload) {
      // 需求文件三：這個頁面完全沒有 ORDER_CART_KEY（沒有購物車機制），Handoff
      // 真的不適用，不送出任何請求——但仍回報一次診斷（帶真正的錯誤碼，不再是
      // null），避免後台完全看不到發生過什麼（fix18-10-hotfix29-C 根因修正）。
      reportHandoffDiagnostics(storeId, {
        device: ctx.device, browser: ctx.browser,
        stage: 'request_started', attempt: 1, error_code: 'HANDOFF_EMPTY_CART',
        has_cart_code: false, has_line_oa_message_url: false, fallback_reason: 'no_cart_storage_key',
        response_ok: false, ui_cart_count: 0, payload_cart_count: 0,
        has_add_friend_url: !!ctx.hasAddFriendUrl,
      });
      return { ok: false, reason: 'empty_cart', errorCode: 'HANDOFF_EMPTY_CART', httpStatus: null, uiCartCount: 0, payloadCartCount: 0 };
    }

    // 需求文件十：這個專案的購物車只有一份權威來源——line-order.html／
    // line-shipping.html 的 in-memory cart 物件在每次變動時同步 persistCart()
    // 寫入 localStorage（見 public/line-order.html persistCart()），
    // _readStoredCartForHandoff() 讀的正是同一份資料，因此「畫面顯示的購物車
    // 件數」與「送進 create API 的件數」在這個架構下永遠是同一個數字，不存在
    // 兩個分岔來源。這裡誠實回報同一個數字給 ui_cart_count／payload_cart_count
    // （不偽造一個不會發生的「不一致」），HANDOFF_CART_SNAPSHOT_MISMATCH 這個
    // 錯誤碼已加入白名單，保留給未來若真的出現第二個購物車來源時使用。
    const diagCartCount = (payload._diag && payload._diag.cart_item_count) || 0;
    // 需求文件三：只送 create API 需要的欄位，_diag 是純前端安全診斷用途，
    // 不隨 payload 送出（不送完整商品明細以外的東西，也不重複塞進 request body）。
    const requestPayload = { cart: payload.cart, checkout_context: payload.checkout_context, attribution: payload.attribution };

    const report = (fields) => reportHandoffDiagnostics(storeId, Object.assign({
      device: ctx.device, browser: ctx.browser,
      ui_cart_count: diagCartCount, payload_cart_count: diagCartCount,
      has_add_friend_url: !!ctx.hasAddFriendUrl,
    }, fields));

    let lastResult = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (attempt > 1) {
        _handoffLog('retry_started', { attempt });
        report({ stage: 'retry_started', attempt });
        await new Promise((r) => setTimeout(r, 500 + Math.floor(Math.random() * 300))); // 需求文件八：500~800ms
      }
      _handoffLog('request_started', { attempt });
      report({ stage: 'request_started', attempt });

      let resp = null;
      let httpStatus = null;
      try {
        resp = await fetchWithTimeout(`/api/line-checkout-handoff/create?store_id=${encodeURIComponent(storeId)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requestPayload),
        }, 8000);
        httpStatus = resp.status;
      } catch (e) {
        // 需求文件二／三：這個 catch 分支代表 fetch 真的沒有拿到任何 HTTP
        // response（timeout 被 AbortController 中止，或連線層網路錯誤）——
        // 這是「HTTP status 為 - 」唯一合理、誠實的情況（可能①②），一定要
        // 明確標記 response_ok:false，不能讓這筆記錄的其他欄位看起來像是
        // 「正常收到回應但缺欄位」（那才是可能③：reportDiagnostics 沒帶好）。
        const errorCode = (e && e.name === 'AbortError') ? 'HANDOFF_TIMEOUT' : 'HANDOFF_NETWORK';
        _handoffLog('request_completed', { attempt, error_code: errorCode });
        report({ stage: 'request_completed', attempt, error_code: errorCode, http_status: null, response_ok: false, has_cart_code: false, has_line_oa_message_url: false });
        lastResult = { ok: false, reason: errorCode === 'HANDOFF_TIMEOUT' ? 'timeout' : 'network_error', errorCode, httpStatus: null, uiCartCount: diagCartCount, payloadCartCount: diagCartCount };
        if (shouldRetryHandoff(errorCode) && attempt < 2) continue;
        break;
      }

      // 需求文件二：這裡代表 fetch 真的送出去、也真的收到 HTTP response 了
      // （排除了①②）——response_received 階段，httpStatus 從此以後在這次
      // attempt 的每一筆 report() 都會帶著，不會再變成 null／"-"。
      _handoffLog('request_completed', { attempt, http_status: httpStatus });
      report({ stage: 'request_completed', attempt, http_status: httpStatus, response_ok: resp.ok });

      // 需求文件九：不論 HTTP 狀態碼是否為 2xx，後端一律回 JSON body（含
      // error_code／message，見 routes/line-checkout-handoff.js），一律先嘗試
      // 解析，不再只憑 http status 猜錯誤碼。
      let raw = null;
      let parseFailed = false;
      try { raw = await resp.json(); } catch (e) { parseFailed = true; }

      if (parseFailed) {
        _handoffLog('response_parsed', { attempt, error_code: 'HANDOFF_INVALID_JSON' });
        report({ stage: 'response_parsed', attempt, http_status: httpStatus, response_ok: false, error_code: 'HANDOFF_INVALID_JSON', has_cart_code: false, has_line_oa_message_url: false });
        lastResult = { ok: false, reason: 'invalid_json', errorCode: 'HANDOFF_INVALID_JSON', httpStatus, uiCartCount: diagCartCount, payloadCartCount: diagCartCount };
        if (attempt < 2) continue;
        break;
      }

      const normalized = normalizeHandoffResponse(raw);
      _handoffLog('response_parsed', { attempt, has_cart_code: !!normalized.cartCode });
      // 需求文件二：response_parsed 階段本身也上報一次（之前只有 console log，
      // 從未送到後端），確保五個階段 request_started／request_completed
      // （＝request_sent+response_received）／response_parsed／response_validated
      // 在後台都能看到，不再「中間憑空消失」。
      report({ stage: 'response_parsed', attempt, http_status: httpStatus, response_ok: resp.ok, has_cart_code: !!normalized.cartCode, has_line_oa_message_url: !!normalized.lineOaMessageUrl });

      if (!resp.ok || !normalized.ok) {
        // 需求文件九：優先用後端明確給的 error_code（例如 HANDOFF_EMPTY_CART／
        // HANDOFF_INVALID_CART），只有後端真的沒給時才退回用 HTTP 狀態碼粗略
        // 分類——這是本版修正「後台永遠只看到 HOF-UNKNOWN／全部空白」的根因。
        const errorCode = normalized.errorCode || (httpStatus >= 500 ? 'HANDOFF_HTTP_5XX' : 'HANDOFF_HTTP_4XX');
        report({ stage: 'response_validated', attempt, http_status: httpStatus, response_ok: false, error_code: errorCode, has_cart_code: false, has_line_oa_message_url: false, fallback_reason: normalized.message ? 'server_message' : null });
        lastResult = { ok: false, reason: normalized.message || 'create_failed', errorCode, httpStatus, uiCartCount: diagCartCount, payloadCartCount: diagCartCount };
        if (shouldRetryHandoff(errorCode) && attempt < 2) continue;
        break;
      }
      if (!normalized.cartCode) {
        report({ stage: 'response_validated', attempt, http_status: httpStatus, response_ok: true, error_code: 'HANDOFF_MISSING_CART_CODE', has_cart_code: false, has_line_oa_message_url: !!normalized.lineOaMessageUrl });
        lastResult = { ok: false, reason: 'missing_cart_code', errorCode: 'HANDOFF_MISSING_CART_CODE', httpStatus, uiCartCount: diagCartCount, payloadCartCount: diagCartCount };
        break;
      }

      report({ stage: 'response_validated', attempt, http_status: httpStatus, response_ok: true, has_cart_code: true, has_line_oa_message_url: !!normalized.lineOaMessageUrl });
      // 需求文件九：addFriendUrl 一併帶回——這是後端用同一套 resolveAddFriendUrl()
      // 解析出來的正式值，取代前端舊有只讀 config.add_friend_url（可能來自
      // 另一個舊欄位）的做法，修正「後台明明有設定，畫面卻顯示未設定」。
      return {
        ok: true,
        cartCode: normalized.cartCode,
        lineOaMessageUrl: normalized.lineOaMessageUrl,
        lineOaConfigured: normalized.lineOaConfigured,
        addFriendUrl: normalized.addFriendUrl,
        httpStatus, uiCartCount: diagCartCount, payloadCartCount: diagCartCount,
      };
    }

    return lastResult || { ok: false, reason: 'create_failed', errorCode: 'HANDOFF_UNKNOWN', httpStatus: null, uiCartCount: diagCartCount, payloadCartCount: diagCartCount };
  }

  async function copyToClipboard(text) {
    try {
      if (global.navigator && global.navigator.clipboard && global.navigator.clipboard.writeText) {
        await global.navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) {}
    return false;
  }


  function showExternalBrowserLoginGuide(config, options) {
    const storeId = options && options.storeId;
    const gateStage = (options && options.gateStage) || '';
    const environment = (options && options.environment) || detectBrowserEnvironment();
    const onEvent = options && options.onEvent;

    // 需求文件十五：同一時間只能存在一個外部登入引導。
    if (externalGuideVisible) return externalGuideEl;
    closeExternalBrowserLoginGuide();

    trackLineEnvironmentEvent(onEvent, 'line_login_inapp_browser_detected', environment, gateStage, storeId);

    externalGuideEl = document.createElement('div');
    externalGuideEl.id = 'lineMemberExternalGuide';
    externalGuideEl.style.cssText = `position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.6);
      display:flex;align-items:center;justify-content:center;padding:16px;`;

    // 需求文件十：iOS／Android 用字不同，不可宣稱「已自動開啟 Safari」。
    // fix18-10-hotfix26-F2：iOS 文案改用需求文件指定字樣「如何使用 Safari 開啟」
    // （原為「如何用 Safari 開啟」，純文字對齊，行為不變）；Android 維持原字樣不動。
    const osHintLabel = environment.isIOS ? '如何使用 Safari 開啟'
      : (environment.isAndroid ? '使用 Chrome 開啟' : '如何用瀏覽器開啟');

    // fix18-10-hotfix27（需求文件九）：文案改版——強調「購物車已保留，不需要
    // 重新選購」，不再出現「商家尚未設定官方帳號…」這種曝露內部設定狀態的
    // 字樣（改成引導動作：加入官方 LINE＋貼結帳代碼）。
    // fix18-10-hotfix29（需求文件二）：真機測試證實 Messenger WebView 上
    // 「到 LINE 完成結帳」（<a href> 開 oaMessage 連結）常常沒有反應，真正
    // 能成功的是「開啟 LINE 官方帳號」（純加好友連結，較不受 WebView 的
    // scheme/redirect 限制）。iPhone＋Messenger/Instagram 時，把這個方法
    // 放第一順位、預設展開，不要求顧客自己發現「還有其他辦法」。Android
    // 「到 LINE 完成結帳」成功率仍高，維持原順位（需求文件六）。
    const isIphoneMessenger = environment.isIOS && environment.isInAppBrowser;

    const headingText = 'LINE 完成結帳';
    const introHtml = `目前使用 Facebook／Messenger 內建瀏覽器。<br><br>請到 LINE 繼續完成結帳。<br><br>您的購物車已保留，不需要重新選購。`;

    // 需求文件四：Chrome／Safari 收合在「其他登入方式 ▼」內，用原生 <details>
    // 實作（不需額外 JS 控制展開/收合狀態，預設收合＝沒有 open 屬性）。這個
    // 收合區塊是既有「登入方式」選項，與本次要拆掉的「無法開啟 LINE？」
    // 結帳 fallback 是不同東西，不受本次需求文件三影響。
    const otherLoginInnerHtml = environment.isIOS
      ? `<button id="lmgChromeBtn" style="width:100%;padding:12px;border:0;border-radius:10px;background:#06C755;color:#fff;font-size:15px;font-weight:600;margin-bottom:8px;cursor:pointer">使用 Chrome 開啟</button>
         <div style="font-size:12px;color:#888;text-align:center;margin-bottom:6px">若 Chrome 仍無法完成登入，請使用 Safari。</div>
         <button id="lmgSafariBtn" style="width:100%;padding:12px;border:1px solid #06C755;border-radius:10px;background:#fff;color:#06C755;font-size:14px;font-weight:600;cursor:pointer">如何使用 Safari 開啟</button>`
      : `<button id="lmgOpenLineBtn" style="width:100%;padding:12px;border:0;border-radius:10px;background:#06C755;color:#fff;font-size:15px;font-weight:600;margin-bottom:8px;cursor:pointer">嘗試使用 LINE 開啟</button>
         <button id="lmgOsHintBtn" style="width:100%;padding:12px;border:1px solid #06C755;border-radius:10px;background:#fff;color:#06C755;font-size:14px;font-weight:600;cursor:pointer">${escapeHtml(osHintLabel)}</button>`;

    // 需求文件七／十二：Icon 靠左、文字靠右，56px 高、12px 圓角、32px icon、
    // 100% 寬——所有按鈕統一用這個 helper 產生，不再各寫各的樣式。
    function iconButtonHtml(id, tag, icon, text, opts) {
      const o = opts || {};
      const bg = o.bg || '#fff';
      const color = o.color || '#111';
      const border = o.border || '1px solid #ddd';
      const fontWeight = o.fontWeight || '600';
      const extraAttrs = o.extraAttrs || '';
      return `<${tag} id="${id}" ${tag === 'a' ? 'href="#" rel="noopener noreferrer"' : ''} ${extraAttrs}
        style="display:flex;align-items:center;gap:12px;width:100%;height:56px;padding:0 18px;border-radius:12px;border:${border};background:${bg};color:${color};font-size:16px;font-weight:${fontWeight};text-decoration:none;cursor:pointer;box-sizing:border-box;text-align:left">
        <span style="font-size:28px;line-height:1;flex-shrink:0;width:32px;text-align:center">${icon}</span>
        <span style="flex:1">${text}</span>
      </${tag}>`;
    }

    // 需求文件四／六：「立即開啟 LINE 官方帳號」是本版真正要推的按鈕（加入
    // 好友連結，不是 oaMessage 連結），與既有「到 LINE 完成結帳」（Cart Token
    // 的 <a href>）並列，不互相取代——iPhone+Messenger 時前者排第一。
    const openOaHtml = iconButtonHtml('lmgOpenOaBtn', 'a', '<span style="color:#06C755;font-weight:900">L</span>', '立即開啟 LINE 官方帳號', { bg: '#06C755', color: '#fff', border: '0', fontWeight: '700' });
    const goCheckoutHtml = `<a id="lmgGoLineCheckoutBtn" href="#" rel="noopener noreferrer" aria-disabled="true"
        style="display:flex;align-items:center;gap:12px;width:100%;height:56px;padding:0 18px;border-radius:12px;border:0;background:#06C755;color:#fff;font-size:16px;font-weight:700;text-decoration:none;cursor:pointer;box-sizing:border-box;text-align:left;opacity:.55;pointer-events:none">
        <span style="font-size:28px;line-height:1;flex-shrink:0;width:32px;text-align:center">💬</span>
        <span id="lmgGoLineCheckoutBtnText" style="flex:1">到 LINE 完成結帳</span>
      </a>`;
    const copyCodeHtml = iconButtonHtml('lmgCopyCartCodeBtn', 'button', '📋', '複製結帳代碼', {});
    const externalBrowserLabel = environment.isIOS ? '在 Safari 開啟' : '在外部瀏覽器開啟';
    const externalBrowserHtml = iconButtonHtml('lmgExternalBrowserBtn', 'button', '🌐', externalBrowserLabel, {});

    // 需求文件三／十：拿掉 <details>/<summary> 收合，永遠展開；需求文件五：
    // 紅色警示區塊放在按鈕上方，第一眼就看到「如果沒反應，點哪一個」。
    const warningBannerHtml = `
      <div style="background:#fef2f2;border:1px solid #fca5a5;border-radius:10px;padding:12px;margin-bottom:14px;font-size:13px;color:#991b1b;line-height:1.6">
        ⚠️ Messenger 可能限制直接開啟 LINE。<br>如果上方按鈕沒有反應，請直接點「立即開啟 LINE 官方帳號」即可完成結帳。
      </div>`;
    const fallbackSectionHtml = `
      <div id="lmgCantOpenSection" style="margin-top:14px">
        <div style="text-align:center;font-weight:700;font-size:14px;color:#991b1b;margin-bottom:4px">⚠️ Messenger 無法開啟 LINE？</div>
        <div style="text-align:center;font-size:13px;color:#666;margin-bottom:12px">請直接使用下面的方法完成結帳</div>
        <div style="display:flex;flex-direction:column;gap:16px">
          ${isIphoneMessenger ? '' : openOaHtml}
          ${copyCodeHtml}
          ${externalBrowserHtml}
        </div>
        <div style="margin-top:12px;font-size:12px;color:#888;line-height:1.6;text-align:center">
          💡 若 Messenger 無法直接開啟 LINE，請直接點【立即開啟 LINE 官方帳號】成功率最高。${environment.isIOS ? '<br>iPhone：建議使用 Safari。' : ''}
        </div>
      </div>`;

    // 需求文件六／最後建議：iPhone＋Messenger 時，「立即開啟 LINE 官方帳號」
    // 排第一順位、最醒目；「到 LINE 完成結帳」仍保留（次要位置）。其他環境
    // （Android 等）維持「到 LINE 完成結帳」在前，因為那裡成功率仍然最高。
    const primaryButtonsHtml = isIphoneMessenger
      ? `<div style="display:flex;flex-direction:column;gap:16px;margin-bottom:14px">${openOaHtml}${goCheckoutHtml}</div>`
      : `<div style="display:flex;flex-direction:column;gap:16px;margin-bottom:14px">${goCheckoutHtml}</div>`;

    externalGuideEl.innerHTML = `
      <div style="background:#fff;border-radius:16px;max-width:380px;width:100%;padding:24px;text-align:left;font-family:inherit;max-height:90vh;overflow-y:auto">
        <div style="font-size:40px;line-height:1;margin-bottom:8px;text-align:center">📲</div>
        <h3 id="lmgGuideHeading" style="margin:0 0 8px;font-size:18px;text-align:center">${escapeHtml(headingText)}</h3>
        <p id="lmgGuideIntro" style="margin:0 0 12px;color:#666;font-size:14px;line-height:1.6">${introHtml}</p>
        <div id="lmgExternalStatus" style="font-size:13px;color:#888;margin-bottom:10px;text-align:center"></div>
        <div id="lmgCartCodeBlock" style="display:none;text-align:center;border:1px dashed #06C755;border-radius:10px;padding:12px;margin-bottom:12px;background:#f4fdf8">
          <div style="font-size:12px;color:#888;margin-bottom:4px">您的結帳代碼</div>
          <div id="lmgCartCodeText" style="font-size:20px;font-weight:700;letter-spacing:1px;color:#06C755;font-family:monospace"></div>
        </div>
        <div id="lmgHandoffErrorCode" style="display:none;text-align:center;font-size:12px;color:#991b1b;margin-bottom:10px;font-family:monospace"></div>
        ${warningBannerHtml}
        ${primaryButtonsHtml}
        ${fallbackSectionHtml}
        <button id="lmgRegenerateTokenBtn" style="display:none;width:100%;padding:12px;border:1px solid #06C755;border-radius:10px;background:#fff;color:#06C755;font-size:14px;font-weight:600;cursor:pointer;margin-top:14px">🔁 重新產生結帳代碼</button>
        <button id="lmgExternalBackBtn" style="width:100%;padding:10px;border:0;background:transparent;color:#999;font-size:13px;cursor:pointer;text-align:center;margin-top:10px">返回購物車</button>
        <details id="lmgOtherLoginDetails" style="margin-top:8px">
          <summary style="cursor:pointer;color:#666;font-size:13px;padding:6px 0;list-style:none;text-align:center">其他登入方式 ▾</summary>
          <div style="margin-top:10px">${otherLoginInnerHtml}</div>
        </details>
      </div>`;
    document.body.appendChild(externalGuideEl);
    externalGuideVisible = true;
    trackLineEnvironmentEvent(onEvent, 'line_login_external_guide_shown', environment, gateStage, storeId);

    const setExternalStatus = (text, showRetry) => {
      const el = document.getElementById('lmgExternalStatus');
      if (!el) return;
      el.innerHTML = text ? String(text).replace(/</g, '&lt;') : '';
      if (showRetry) {
        el.innerHTML += ' <a href="#" id="lmgRetryOpenLine" style="color:#06C755;text-decoration:underline">再次使用 LINE 開啟</a>';
        const retryLink = document.getElementById('lmgRetryOpenLine');
        if (retryLink) {
          retryLink.addEventListener('click', (ev) => {
            ev.preventDefault();
            trackLineEnvironmentEvent(onEvent, 'line_login_external_retry_clicked', environment, gateStage, storeId);
            attemptOpenLine();
          });
        }
      }
    };

    // 需求文件九／十六：每次點擊都重新產生一個乾淨的 LIFF URL，只由使用者
    // 主動點擊觸發，不定時自動重試，不重複保存 Token（這裡完全不碰 Token）。
    async function attemptOpenLine() {
      if (externalLoginActionInProgress) return;
      externalLoginActionInProgress = true;
      try {
        const liffOpenUrl = buildLiffOpenUrl(storeId, config, { gate_stage: gateStage });
        if (!liffOpenUrl) {
          setExternalStatus('目前無法開啟 LINE，請改用瀏覽器開啟或複製連結。', false);
          return;
        }
        trackLineEnvironmentEvent(onEvent, 'line_login_open_line_clicked', environment, gateStage, storeId);
        persistBeforeExternalLogin(storeId, { gate_stage: gateStage });
        setExternalStatus('正在為您開啟 LINE…', false);
        global.location.href = liffOpenUrl;
      } finally {
        // 若真的跳轉離開頁面，這行不會有機會執行；留著是為了「LIFF URL 建置
        // 失敗」這種沒有真的跳轉的情況，讓使用者還能再按一次（需求文件十六）。
        // fix18-10-hotfix26-F2（需求文件一）：iOS 上 Messenger/Instagram WebView
        // 本來就有官方限制，重試「嘗試使用 LINE 開啟」大機率仍會失敗——與其讓使用者
        // 一直重試同一個註定失敗的動作，改直接引導改用 Safari（不提供重試連結）；
        // Android（Chrome 能正常自動登入）維持原本「再次使用 LINE 開啟」重試行為不變。
        setTimeout(() => {
          externalLoginActionInProgress = false;
          if (environment.isIOS) {
            setExternalStatus('目前瀏覽器限制，請改用 Safari 再登入。', false);
          } else {
            setExternalStatus('LINE 沒有成功開啟嗎？', true);
          }
        }, 1500);
      }
    }

    // fix18-10-hotfix26-F3（Fix-2）：iOS 版「使用 Chrome 開啟」——與 Android 版
    // openInAndroidChrome() 同樣手法（保留完整 host/path/search，即 Fix-3 要求的
    // 所有 Query String 都要保留），只是改用 iOS Chrome 官方文件記載的
    // googlechromes:// scheme（https 對應 googlechromes://，http 對應
    // googlechrome://），不是「奇怪的自創 scheme」。無法偵測是否真的喚起 Chrome
    // （iOS 瀏覽器本來就無法偵測），因此一律同時顯示「若沒有反應」的說明，
    // 不宣稱一定成功。
    function openInIOSChrome(url) {
      try {
        const parsed = new URL(url);
        const isHttps = parsed.protocol === 'https:';
        const chromeScheme = isHttps ? 'googlechromes://' : 'googlechrome://';
        const chromeUrl = chromeScheme + parsed.host + parsed.pathname + parsed.search;
        global.location.href = chromeUrl;
        return true;
      } catch (e) { return false; }
    }

    const openLineBtn = externalGuideEl.querySelector('#lmgOpenLineBtn');
    const osHintBtn = externalGuideEl.querySelector('#lmgOsHintBtn');
    const chromeBtn = externalGuideEl.querySelector('#lmgChromeBtn');
    const safariBtn = externalGuideEl.querySelector('#lmgSafariBtn');
    const backBtn = externalGuideEl.querySelector('#lmgExternalBackBtn');
    const goLineCheckoutBtn = externalGuideEl.querySelector('#lmgGoLineCheckoutBtn');
    const cartCodeBlock = externalGuideEl.querySelector('#lmgCartCodeBlock');
    const cartCodeText = externalGuideEl.querySelector('#lmgCartCodeText');
    const headingEl = externalGuideEl.querySelector('#lmgGuideHeading');
    const introEl = externalGuideEl.querySelector('#lmgGuideIntro');

    function showCartCode(code) {
      if (!cartCodeBlock || !cartCodeText || !code) return;
      cartCodeText.textContent = code;
      cartCodeBlock.style.display = 'block';
      const copyCodeBtn = externalGuideEl.querySelector('#lmgCopyCartCodeBtn');
      if (copyCodeBtn && !copyCodeBtn._wired) {
        copyCodeBtn._wired = true; // 需求文件九：只綁一次，重新產生代碼時沿用同一個 handler，不重複綁定
        copyCodeBtn.addEventListener('click', async () => {
          if (copyCodeBtn.disabled) return;
          const codeNow = currentHandoff && currentHandoff.cartCode ? currentHandoff.cartCode : code;
          const copied = await copyToClipboard(codeNow);
          setExternalStatus(copied ? `已複製結帳代碼：${escapeHtml(codeNow)}` : `請手動複製：${escapeHtml(codeNow)}`, false);
        });
      }
    }

    // 需求文件四：failed／preparing 狀態不得顯示舊／過期的 Cart Code。
    function hideCartCode() {
      if (cartCodeBlock) cartCodeBlock.style.display = 'none';
      if (cartCodeText) cartCodeText.textContent = '';
    }

    // 需求文件五：接上 #lmgHandoffErrorCode——只顯示 HOF-* 短碼，不顯示技術堆疊。
    function showHandoffErrorCode(errorCode) {
      const codeEl = externalGuideEl.querySelector('#lmgHandoffErrorCode');
      if (!codeEl) return;
      if (!errorCode) {
        codeEl.hidden = true;
        codeEl.style.display = 'none';
        codeEl.textContent = '';
        return;
      }
      codeEl.hidden = false;
      codeEl.style.display = 'block';
      codeEl.textContent = `錯誤代碼：${handoffErrorCodeToDisplay(errorCode)}`;
    }

    function setCopyButtonEnabled(enabled) {
      const copyCodeBtn = externalGuideEl.querySelector('#lmgCopyCartCodeBtn');
      if (!copyCodeBtn) return;
      copyCodeBtn.disabled = !enabled;
      copyCodeBtn.style.opacity = enabled ? '' : '.55';
      copyCodeBtn.style.pointerEvents = enabled ? '' : 'none';
    }

    function disableGoLineCheckoutBtn() {
      if (!goLineCheckoutBtn) return;
      goLineCheckoutBtn.href = '#';
      goLineCheckoutBtn.setAttribute('aria-disabled', 'true');
      goLineCheckoutBtn.style.opacity = '.55';
      goLineCheckoutBtn.style.pointerEvents = 'none';
    }
    function enableGoLineCheckoutBtn(href) {
      if (!goLineCheckoutBtn) return;
      const textEl = externalGuideEl.querySelector('#lmgGoLineCheckoutBtnText');
      if (textEl) textEl.textContent = '到 LINE 完成結帳';
      goLineCheckoutBtn.href = href;
      goLineCheckoutBtn.removeAttribute('aria-disabled');
      goLineCheckoutBtn.style.opacity = '';
      goLineCheckoutBtn.style.pointerEvents = '';
    }

    // 需求文件九／十：店家尚未完成一鍵結帳設定（result.ok===true 但沒有
    // line_oa_configured）時，整個 Dialog 換一套文案／主按鈕；只有這種情境
    // 或真正的 failed 狀態才會呼叫這個函式。需求文件三：ready 狀態不得被
    // 覆蓋——一旦已經 ready，這個函式直接是 no-op。
    function switchToAddFriendFallback(cartCode) {
      if (handoffState === 'ready') return;
      if (headingEl) headingEl.textContent = '請加入官方 LINE 完成結帳';
      if (introEl) {
        introEl.innerHTML = '目前商家尚未完成 LINE 一鍵結帳設定。<br><br>請加入官方 LINE，並將下方結帳代碼貼到聊天室即可繼續完成結帳。';
      }
      if (goLineCheckoutBtn) {
        const goLineCheckoutBtnText = externalGuideEl.querySelector('#lmgGoLineCheckoutBtnText');
        if (goLineCheckoutBtnText) goLineCheckoutBtnText.textContent = '➕ 加入官方 LINE';
        const addFriendUrl = resolvedAddFriendUrl || (config && config.add_friend_url) || '';
        if (addFriendUrl) {
          goLineCheckoutBtn.href = addFriendUrl;
          goLineCheckoutBtn.removeAttribute('aria-disabled');
          goLineCheckoutBtn.style.opacity = '';
          goLineCheckoutBtn.style.pointerEvents = '';
        }
      }
      if (cartCode) showCartCode(cartCode);
      setExternalStatus('請加入官方 LINE，並將結帳代碼貼到聊天室即可繼續完成結帳。', false);
    }

    // fix18-10-hotfix29-C（需求文件十二）：setExternalStatus() 會把每個 '<' 都
    // escape 掉（避免任何動態／伺服器文字被誤判成 HTML），這對一般文字是對的，
    // 但也代表它不能拿來顯示我們自己寫的 <br> 換行——那樣 <br> 會變成畫面上的
    // 逐字文字（真機截圖就是這個症狀）。這個 helper 只能傳入「完全固定、不含
    // 任何動態內插」的程式碼字串（方式 A），絕不可用來顯示使用者輸入或後端
    // 回傳訊息——那些必須繼續走 setExternalStatus() 的 escaping。
    function setExternalStatusFixedHtml(fixedHtml) {
      const el = externalGuideEl.querySelector('#lmgExternalStatus');
      if (!el) return;
      el.innerHTML = fixedHtml;
    }

    // 需求文件十：Handoff 兩次建立都失敗時的官方 LINE 引導文案——沒有可用
    // Token 時不得宣稱「購物車已保留，可直接繼續結帳」。
    function showHandoffFailedGuideText() {
      setExternalStatusFixedHtml('暫時無法建立本次結帳代碼。<br><br>請先加入官方 LINE，<br>再從 LINE 圖文選單重新進入線上點餐。');
    }

    // 需求文件十三：若確認真的沒有 add_friend_url（後端 resolveAddFriendUrl()
    // 兩個來源都是空的），不得再顯示會誤導的「商家尚未設定加入好友網址」小提示
    // 而已——要整個停用「立即開啟 LINE 官方帳號」按鈕，並給更明確的說明。
    function showAddFriendUrlTrulyMissingGuide() {
      setExternalStatusFixedHtml('商家尚未完成官方 LINE 加入好友網址設定。<br><br>請聯絡商家協助完成訂購。');
    }

    // 需求文件十五：偵測「使用者是否真的離開了這個分頁」（切去 LINE），
    // 藉此判斷自動跳轉「大概有沒有成功」——無法 100% 準確，所以文案只說
    // 「未能自動開啟」，不宣稱「LINE 未安裝」（那個結論無法可靠判斷）。
    let launchLikelySucceeded = false;
    const _markLaunchLikelySucceeded = () => { launchLikelySucceeded = true; };
    document.addEventListener('visibilitychange', () => { if (document.hidden) _markLaunchLikelySucceeded(); });
    global.addEventListener('pagehide', _markLaunchLikelySucceeded);
    global.addEventListener('blur', _markLaunchLikelySucceeded);

    // 需求文件十二：Analytics 用 sendBeacon（頁面即將被原生 <a href> 導航離開時，
    // 一般 fetch 不保證送得出去，sendBeacon 是為了這種情境設計的）。同步呼叫、
    // 零 await，不會拖住原生連結的預設行為。
    function sendBeaconEvent(eventName, extra) {
      try {
        if (!global.navigator || !global.navigator.sendBeacon) { onEvent && onEvent(eventName, extra); return; }
        const payload = new Blob([JSON.stringify({ event_name: eventName, ...(extra || {}) })], { type: 'application/json' });
        global.navigator.sendBeacon(`/api/analytics/events?store_id=${encodeURIComponent(storeId)}`, payload);
      } catch (e) { /* Analytics 失敗不影響主流程 */ }
    }

    // 需求文件四／六／九／十三：「立即開啟 LINE 官方帳號」——真機測試證實這個
    // 純加好友連結（不是 oaMessage 連結）在 Messenger WebView 的成功率最高。
    // fix18-10-hotfix29-C：href 來源不再只認 config.add_friend_url（那是舊有
    // line-order.html 設定管道，可能是另一個已經沒在用的欄位）——一開始先用
    // config 裡的值頂著，但 create API 回應帶回 add_friend_url（後端
    // resolveAddFriendUrl() 解析出來的正式值）之後，會用同一個函式覆蓋成
    // 最新鮮的值，兩者共用同一個 click handler，不重複綁定。
    //
    // fix18-10-hotfix29-C Final：這個宣告必須放在下面的狀態機 IIFE 之前——
    // IIFE 會同步呼叫 prepareHandoff()，而 prepareHandoff() 在第一個 await
    // 之前就會同步讀取 resolvedAddFriendUrl，若宣告寫在 IIFE 後面，會在真實
    // 瀏覽器與 Node 測試環境兩邊都直接丟出「Cannot access before
    // initialization」的 TDZ 例外，讓整個 Dialog 初始化中斷（真機上會表現成
    // 「Messenger Dialog 完全沒有反應」）。
    const openOaBtn = externalGuideEl.querySelector('#lmgOpenOaBtn');
    let resolvedAddFriendUrl = (config && config.add_friend_url) || '';

    function applyAddFriendUrlToOpenOaBtn() {
      if (!openOaBtn) return;
      if (resolvedAddFriendUrl) {
        openOaBtn.href = resolvedAddFriendUrl;
        openOaBtn.removeAttribute('aria-disabled');
        openOaBtn.style.opacity = '';
        openOaBtn.style.pointerEvents = '';
      } else {
        openOaBtn.href = '#';
        openOaBtn.setAttribute('aria-disabled', 'true');
        openOaBtn.style.opacity = '.55';
        openOaBtn.style.pointerEvents = 'none';
      }
    }

    if (openOaBtn) {
      applyAddFriendUrlToOpenOaBtn();
      openOaBtn.addEventListener('click', (ev) => {
        if (!resolvedAddFriendUrl) {
          // 需求文件十三：真的沒有設定時整個停用（pointer-events:none 已擋大部分
          // 情況），這裡是鍵盤操作等邊界情況的最後一道防線，不誤導成「請改用複製代碼」。
          ev.preventDefault();
          showAddFriendUrlTrulyMissingGuide();
          return;
        }
        sendBeaconEvent('line_login_open_line_clicked', { trigger: 'open_oa_button' });
      });
    }

    // ══════════════════════════════════════════════════════════════════
    // fix18-10-hotfix29-B（需求文件一～十）：Handoff 狀態機——idle／preparing／
    // ready／failed，配合 requestId 防止舊請求覆蓋新結果，是這次要修正
    // iPhone 13 Pro／17 沒有 CART Code 的核心防護。
    // ══════════════════════════════════════════════════════════════════
    let currentHandoff = null; // { cartCode, lineOaMessageUrl, lineOaConfigured, expiresAt }
    let autoLaunchAttempted = false;
    let manualClicked = false;
    let handoffState = 'idle'; // idle | preparing | ready | failed
    let handoffRequestId = 0;
    const handoffDiagCtx = classifyHandoffDeviceBrowser(environment);
    setHandoffDebugEnabled(!!(config && config.line_handoff_debug));

    function setHandoffState(nextState) { handoffState = nextState; }

    // 需求文件四：preparing——保留官方 LINE 大按鈕可見，但停用複製/到LINE按鈕，
    // 不顯示 HOF 錯誤碼，也不顯示舊 Cart Code（避免看起來像「還能用」）。
    function renderPreparingState() {
      hideCartCode();
      showHandoffErrorCode(null);
      setCopyButtonEnabled(false);
      disableGoLineCheckoutBtn();
      const regenBtn = externalGuideEl.querySelector('#lmgRegenerateTokenBtn');
      if (regenBtn) regenBtn.style.display = 'none';
      setExternalStatus('正在準備 LINE 結帳代碼…', false);
    }

    // 需求文件四：ready——啟用複製/到LINE按鈕、設定真正的 <a href>、清除錯誤碼
    // 與 failed 文案，保留 Hotfix29 既有 UI（官方 LINE 大按鈕維持原順位規則）。
    function applyHandoffToUi(result) {
      // fix18-10-hotfix29-C（需求文件九）：create API 回應是 add_friend_url
      // 最新鮮的來源，只要有給值就採用並重新套用到按鈕（同一函式，不重複綁定）。
      if (result && result.addFriendUrl) {
        resolvedAddFriendUrl = result.addFriendUrl;
        applyAddFriendUrlToOpenOaBtn();
      }
      showHandoffErrorCode(null);
      const regenBtn = externalGuideEl.querySelector('#lmgRegenerateTokenBtn');
      if (regenBtn) regenBtn.style.display = 'none';
      setCopyButtonEnabled(true);
      showCartCode(result.cartCode);
      if (result.lineOaConfigured && result.lineOaMessageUrl) {
        enableGoLineCheckoutBtn(result.lineOaMessageUrl);
        setExternalStatus('若沒有自動跳轉，請點下方按鈕。', false);
      } else {
        // 需求文件九：ok:true 但店家尚未設定 Basic ID——這不是失敗，是既有的
        // 「尚未完成一鍵結帳設定」情境，維持原有 fallback 文案／按鈕配置。
        switchToAddFriendFallback(result.cartCode);
      }
    }

    // 需求文件四／十五：failed——清空舊 Cart Code、停用複製/到LINE按鈕、
    // 顯示 HOF-* 錯誤碼、啟用「立即開啟 LINE 官方帳號」與「重新產生結帳代碼」。
    function applyHandoffFailureToUi(result) {
      if (result && result.addFriendUrl) {
        resolvedAddFriendUrl = result.addFriendUrl;
        applyAddFriendUrlToOpenOaBtn();
      }
      hideCartCode();
      setCopyButtonEnabled(false);
      disableGoLineCheckoutBtn();
      showHandoffErrorCode(result && result.errorCode ? result.errorCode : null);
      const regenBtn = externalGuideEl.querySelector('#lmgRegenerateTokenBtn');
      if (regenBtn) regenBtn.style.display = 'block';
      // 需求文件十三：Handoff 失敗時，若確認兩個來源都真的沒有 add_friend_url，
      // 顯示更明確的「請聯絡商家」文案，而不是誤導性的一般失敗訊息。
      if (!resolvedAddFriendUrl) {
        showAddFriendUrlTrulyMissingGuide();
      } else {
        showHandoffFailedGuideText();
      }
    }

    // 需求文件二：idle/failed → preparing → createLineCheckoutHandoff() →
    // normalize（已在 createLineCheckoutHandoff 內完成）→ requestId 檢查 →
    // ready 或 failed。這是修正 iPhone 沒有 CART Code 的核心流程。
    async function prepareHandoff() {
      const requestId = ++handoffRequestId;
      setHandoffState('preparing');
      if (externalGuideVisible) renderPreparingState();
      _handoffLog('prepare_started', { attempt: requestId });
      reportHandoffDiagnostics(storeId, Object.assign({ stage: 'prepare_started' }, handoffDiagCtx));

      // 需求文件一：has_add_friend_url 一律用目前已知最新鮮的 resolvedAddFriendUrl
      // （create API 回應會再更新它，但呼叫當下先用現有值），讓每一筆 report()
      // 都能帶著這個欄位，不再是 null。
      const result = await createLineCheckoutHandoff(storeId, Object.assign({ hasAddFriendUrl: !!resolvedAddFriendUrl }, handoffDiagCtx));

      // 需求文件三：Race Condition 防護——舊請求（例如第一次逾時很晚才回來）
      // 不得覆蓋「重新產生結帳代碼」之後的新結果。
      if (requestId !== handoffRequestId) {
        reportHandoffDiagnostics(storeId, Object.assign({ stage: 'fallback_entered', fallback_reason: 'request_id_mismatch' }, handoffDiagCtx));
        return result;
      }
      if (!externalGuideVisible) return result;

      if (result && result.ok && result.cartCode) {
        currentHandoff = result;
        setHandoffState('ready');
        _handoffLog('ui_applied', { has_cart_code: true });
        // 需求文件二：這裡之前只有 console log（_handoffLog），從未真正回報給
        // 後端——Integration Center「最近成功時間」的查詢條件是
        // stage='ui_applied' AND error_code IS NULL，缺了這筆事件，該查詢
        // 永遠找不到資料，導致成功後台也顯示不出正確狀態。
        reportHandoffDiagnostics(storeId, Object.assign({
          stage: 'ui_applied', error_code: null, fallback_reason: null,
          has_cart_code: true, has_line_oa_message_url: !!result.lineOaMessageUrl,
          response_ok: true,
          http_status: (result.httpStatus === undefined ? null : result.httpStatus),
          ui_cart_count: (result.uiCartCount === undefined ? null : result.uiCartCount),
          payload_cart_count: (result.payloadCartCount === undefined ? null : result.payloadCartCount),
          has_add_friend_url: !!(result.addFriendUrl || resolvedAddFriendUrl),
        }, handoffDiagCtx));
        applyHandoffToUi(result);
      } else {
        currentHandoff = null;
        setHandoffState('failed');
        _handoffLog('ui_applied', { error_code: result && result.errorCode });
        // 需求文件一／三：這筆 fallback_entered 診斷是 Integration Center「最近
        // 失敗時間／最近錯誤碼／最近 HTTP status」直接讀取的來源——之前這裡
        // 完全沒有帶 http_status／response_ok／ui_cart_count／payload_cart_count，
        // 即使 createLineCheckoutHandoff() 內部其實已經知道真正的 http_status，
        // 也從未傳到這裡，才會讓後台永遠顯示「HTTP status: -」。現在一律從
        // result 帶出來（result 本身在每個失敗分支都已經附上這些欄位）。
        reportHandoffDiagnostics(storeId, Object.assign({
          stage: 'fallback_entered',
          error_code: (result && result.errorCode) || null,
          fallback_reason: (result && result.reason) || 'handoff_failed',
          has_cart_code: false,
          has_line_oa_message_url: false,
          response_ok: false,
          http_status: (result && result.httpStatus !== undefined) ? result.httpStatus : null,
          ui_cart_count: (result && result.uiCartCount !== undefined) ? result.uiCartCount : null,
          payload_cart_count: (result && result.payloadCartCount !== undefined) ? result.payloadCartCount : null,
          has_add_friend_url: !!resolvedAddFriendUrl,
        }, handoffDiagCtx));
        applyHandoffFailureToUi(result);
        scheduleAddFriendFallback(requestId);
      }
      return result;
    }

    // 需求文件六：自動開啟——同一個 store_id+cart_code 只嘗試一次（用
    // sessionStorage，不是記憶體變數，才能跨「Dialog 被重新 build」仍然有效）。
    // 只有 handoffState === 'ready' 才可能被呼叫到這裡（由 prepareHandoff 保證）。
    function scheduleAutoLaunch(result) {
      if (handoffState !== 'ready' || !result || !result.cartCode || !result.lineOaMessageUrl) return;
      if (autoLaunchAttempted || manualClicked) return;
      const autoLaunchKey = `line_checkout_auto_launch:${storeId}:${result.cartCode}`;
      let already = false;
      try { already = global.sessionStorage.getItem(autoLaunchKey) === '1'; } catch (e) {}
      if (already) {
        setExternalStatus('若沒有自動跳轉，請點下方按鈕。', false);
        return;
      }
      _handoffLog('auto_launch_scheduled', {});
      reportHandoffDiagnostics(storeId, Object.assign({ stage: 'auto_launch_scheduled', has_cart_code: true, has_line_oa_message_url: true }, handoffDiagCtx));
      setTimeout(() => {
        if (!externalGuideVisible || handoffState !== 'ready' || autoLaunchAttempted || manualClicked) return;
        autoLaunchAttempted = true;
        try { global.sessionStorage.setItem(autoLaunchKey, '1'); } catch (e) {}
        _handoffLog('auto_launch_attempted', {});
        reportHandoffDiagnostics(storeId, Object.assign({ stage: 'auto_launch_attempted', has_cart_code: true, has_line_oa_message_url: true }, handoffDiagCtx));
        sendBeaconEvent('line_checkout_handoff_opened', { cart_code_masked: result.cartCode ? result.cartCode.slice(0, 8) + '***' : '', trigger: 'auto' });
        persistBeforeExternalLogin(storeId, { gate_stage: gateStage });
        launchLikelySucceeded = false;
        // 需求文件六：Auto Launch 失敗（同步 assign 本身丟例外）絕不能把狀態
        // 改成 failed、不清除 Cart Code、不停用按鈕——只保留 Dialog 讓使用者
        // 自己點手動按鈕。
        try { global.location.assign(result.lineOaMessageUrl); } catch (e) { /* 保留 Dialog 與所有手動按鈕 */ }
        // 需求文件七：1500~2000ms 後頁面仍可見 → 判斷自動開啟大概沒成功。
        // 不隱藏 Dialog、不鎖住手動連結、不清 Cart Code、不切 failed，只更新提示文字。
        setTimeout(() => {
          if (!externalGuideVisible || handoffState !== 'ready') return;
          if (!launchLikelySucceeded && !document.hidden) {
            setExternalStatus('Messenger 未能自動開啟 LINE。<br>請直接點「立即開啟 LINE 官方帳號」，或使用「複製結帳代碼」。', false);
          } else {
            setExternalStatus('若沒有自動跳轉，請點下方按鈕。', false);
          }
        }, 1800);
      }, 1000); // 需求文件六：800~1200ms，固定 1000ms
    }

    // 需求文件八：兩次建立都失敗後，自動嘗試開啟加好友連結——同一次失敗
    // request 只嘗試一次（用 requestId 當 key 的一部分，不會無限跳轉）；
    // 且執行前必須再次確認仍然是 failed，避免使用者這段時間內已經按了
    // 「重新產生結帳代碼」成功轉為 ready。
    function scheduleAddFriendFallback(requestIdAtFailure) {
      // 需求文件一：統一用 resolvedAddFriendUrl（create API 回應優先，config
      // 只是初值），不再散落多個來源各自判斷。
      const targetUrl = resolvedAddFriendUrl || (config && config.add_friend_url) || '';
      if (!targetUrl) return;
      const attemptKey = `line_add_friend_fallback:${storeId}:${requestIdAtFailure}`;
      let already = false;
      try { already = global.sessionStorage.getItem(attemptKey) === '1'; } catch (e) {}
      if (already) return;
      setTimeout(() => {
        if (!externalGuideVisible || handoffState !== 'failed' || requestIdAtFailure !== handoffRequestId) return;
        try { global.sessionStorage.setItem(attemptKey, '1'); } catch (e) {}
        _handoffLog('auto_launch_attempted', { fallback_reason: 'add_friend_fallback' });
        try { global.location.assign(targetUrl); } catch (e) { /* 保留手動大按鈕 */ }
      }, 1000);
    }

    // 需求文件二：Dialog 一開啟就背景建立 Token，不等使用者點擊。
    (async () => {
      const result = await prepareHandoff();
      if (!externalGuideVisible || handoffState !== 'ready') return;
      scheduleAutoLaunch(result);
    })();

    // 需求文件十二／十八：手動 <a> 的 click handler 完全同步、不含 await／fetch／
    // 建立 Token／延遲 timer，也不被 sessionStorage 鎖住——即使自動跳轉已經
    // 嘗試過，使用者仍然可以重複點擊這個原生連結（href 早就準備好了）。
    if (goLineCheckoutBtn) {
      goLineCheckoutBtn.addEventListener('click', (ev) => {
        if (goLineCheckoutBtn.getAttribute('aria-disabled') === 'true') { ev.preventDefault(); return; }
        manualClicked = true; // 純粹用來讓「還沒開始跑」的自動開啟 timer 提早放棄，不影響這次點擊本身
        launchLikelySucceeded = false;
        persistBeforeExternalLogin(storeId, { gate_stage: gateStage });
        const isFallback = !(currentHandoff && currentHandoff.lineOaConfigured);
        sendBeaconEvent(isFallback ? 'line_login_open_line_clicked' : 'line_checkout_handoff_opened', {
          cart_code_masked: currentHandoff && currentHandoff.cartCode ? currentHandoff.cartCode.slice(0, 8) + '***' : '', trigger: 'manual',
        });
        // 不 preventDefault，讓瀏覽器用原生方式開啟 <a href>（保留使用者手勢，
        // 這正是 iOS Messenger 能不能喚起 LINE 的關鍵）。
      });
    }

    // 需求文件九：Token 建立失敗時的「重新產生結帳代碼」。requestId 遞增在
    // prepareHandoff() 內完成，這裡只需要重置 auto-launch 旗標；不重複綁定
    // click handler（這個 addEventListener 只在 Dialog 建立時執行一次）。
    const regenerateBtn = externalGuideEl.querySelector('#lmgRegenerateTokenBtn');
    if (regenerateBtn) {
      regenerateBtn.addEventListener('click', async () => {
        regenerateBtn.disabled = true;
        autoLaunchAttempted = false; // 新 Token、新 cart_code，允許重新自動嘗試一次
        manualClicked = false;
        try {
          const result = await prepareHandoff();
          if (result && result.ok && handoffState === 'ready') scheduleAutoLaunch(result);
        } finally {
          regenerateBtn.disabled = false;
        }
      });
    }

    // 需求文件十一：「在 Safari 開啟／在外部瀏覽器開啟」——複製目前網址，
    // 提示貼到外部瀏覽器（無法從 Messenger WebView 用程式強制切換瀏覽器，
    // 只能靠使用者自己貼上，這裡把「複製」這個唯一能做的動作做到最方便）。
    const externalBrowserBtn = externalGuideEl.querySelector('#lmgExternalBrowserBtn');
    if (externalBrowserBtn) {
      externalBrowserBtn.addEventListener('click', async () => {
        const url = getSafeCurrentPageUrl();
        const copied = await copyToClipboard(url);
        const tip = environment.isIOS ? '請貼到 Safari 開啟。' : '請貼到外部瀏覽器開啟。';
        setExternalStatus(copied ? `已複製目前網址。${tip}` : `請手動複製此網址：${url}`, false);
      });
    }

    // Android／其他瀏覽器（legacyButtonsHtml）才會有這兩個元素；iOS 版型
    // （iosButtonsHtml）沒有 lmgOpenLineBtn／lmgOsHintBtn，以下沿用 hotfix26-F2
    // 原本的邏輯，完全不變。
    if (openLineBtn) openLineBtn.addEventListener('click', attemptOpenLine);

    if (osHintBtn) {
      osHintBtn.addEventListener('click', () => {
        trackLineEnvironmentEvent(onEvent, 'line_login_open_browser_clicked', environment, gateStage, storeId);
        if (environment.isAndroid) {
          // 需求文件十：intent 失敗要有 fallback，不白畫面、不無限重試。
          const ok = openInAndroidChrome(getSafeCurrentPageUrl());
          if (!ok) setExternalStatus('請點右上角選單，選擇「使用外部瀏覽器開啟」。', false);
        } else if (environment.isIOS) {
          setExternalStatus('請點右上角「⋯」，選擇「在瀏覽器中開啟」，回到點餐頁後再按 LINE 登入。', false);
        } else {
          setExternalStatus('請點選瀏覽器選單，選擇「使用外部瀏覽器開啟」。', false);
        }
      });
    }

    // fix18-10-hotfix26-F3（Fix-2）：iOS 專用兩顆按鈕，只在 iosButtonsHtml 版型存在。
    if (chromeBtn) {
      chromeBtn.addEventListener('click', () => {
        trackLineEnvironmentEvent(onEvent, 'line_login_open_chrome_clicked', environment, gateStage, storeId);
        const ok = openInIOSChrome(getSafeCurrentPageUrl());
        // 不宣稱一定成功（iOS 無法偵測 googlechromes:// 是否真的喚起 App）。
        setExternalStatus(ok
          ? '建議使用 Chrome。若沒有反應，代表尚未安裝 Chrome 或您的裝置限制此功能，請改用下方 Safari 說明。'
          : '目前無法開啟 Chrome，請改用下方 Safari 說明。', false);
      });
    }
    if (safariBtn) {
      safariBtn.addEventListener('click', () => {
        trackLineEnvironmentEvent(onEvent, 'line_login_open_browser_clicked', environment, gateStage, storeId);
        setExternalStatus('請點右上角「⋯」，選擇「在 Safari 中開啟」，回到點餐頁後再按 LINE 登入。', false);
      });
    }

    backBtn.addEventListener('click', () => {
      // 需求文件二十一：返回購物車——關閉引導、不清購物車、不清 pending、
      // 不自動重新彈出會員 Gate，只有使用者再次主動送單/登入才會再顯示。
      trackLineEnvironmentEvent(onEvent, 'line_login_external_guide_closed', environment, gateStage, storeId);
      closeExternalBrowserLoginGuide();
      options && options.onClose && options.onClose();
    });

    return externalGuideEl;
  }

  // fix18-10-hotfix26-B（需求文件四／七／九）：require_follow 真正生效的核心
  // 流程。已經有本地 session 時也會檢查一次（避免舊 session 是在 require_follow
  // 還沒開啟時建立的）。用模組內 state（_friendGateCompletedStores）記錄「這個
  // 分頁這次已經確認過好友」，避免 recheck 成功、Gate 關閉後，同一頁面內又被
  // 其他呼叫端重新打開（需求文件九防循環）——不额外新增 sessionStorage key。
  const _friendGateCompletedStores = {};
  // fix18-10-hotfix26-G（需求文件五）：目前開啟中的「請先加入好友」Gate（若有），
  // 供 attemptAutoFriendshipResume() 在使用者從外部加好友頁返回時，直接把這個
  // 還沒 resolve 的 Promise 解開、自動關閉彈窗、繼續原本被中斷的送單流程——
  // 不需要另外引入 pendingCheckoutSubmission 回呼機制，submitOrder() 本來就是
  // await 著這個 Promise，resolve 了就會自動往下執行。
  let _activeFriendGate = null; // { storeId, config, ids, onEvent, resolve }

  function ensureFriendRequirement(storeId, config, ids, onEvent) {
    return new Promise((resolve) => {
      const session = getMemberSession(storeId);
      const requireFollow = !!(config && (config.require_friend || config.require_follow));
      const isFriend = session ? session.is_friend : null;
      if (_friendGateCompletedStores[storeId] || friendRequirementMet(requireFollow, isFriend)) {
        return resolve({ ok: true, session });
      }
      onEvent && onEvent('friend_prompt_shown');
      const gate = showFriendRequiredGate(config, { allow_skip: !!(config && config.allow_skip) });
      const addBtn = gate.querySelector('#lmgAddFriendBtn');
      const recheckBtn = gate.querySelector('#lmgRecheckBtn');
      const skipBtn = gate.querySelector('#lmgSkipBtn');
      let recheckInProgress = false;

      const wrappedResolve = (result) => {
        _activeFriendGate = null;
        resolve(result);
      };
      _activeFriendGate = { storeId, config, ids, onEvent, resolve: wrappedResolve };

      async function runRecheckAndSettle() {
        if (recheckInProgress) return;
        recheckInProgress = true;
        recheckBtn.disabled = true;
        setGateStatus('正在向 LINE 確認好友狀態…');
        let res;
        try {
          res = await recheckFriendship(storeId, ids);
        } finally {
          recheckInProgress = false;
          recheckBtn.disabled = false;
        }
        const nowFriend = normalizeServerFriendStatus(res);
        if (res && res.success && nowFriend === true) {
          _friendGateCompletedStores[storeId] = true;
          onEvent && onEvent('friend_gate_passed');
          setGateStatus('已確認加入官方帳號，正在繼續送出訂單…');
          closeMemberGate();
          wrappedResolve({ ok: true, session: getMemberSession(storeId) });
        } else if (res && res.success && nowFriend === false) {
          // B：仍非好友——不得當成放行，Gate 保持開啟
          setGateStatus('LINE 目前仍回傳尚未加入或仍在封鎖中，請完成加入後再重新確認。');
        } else if (res && (res.reason === 'token_expired' || res.code === 'ID_TOKEN_EXPIRED_OR_EXPIRING')) {
          // fix18-10-hotfix26-G：正在自動重新登入（可能導致頁面跳轉），不要顯示
          // 一般錯誤字樣嚇到使用者。
          setGateStatus('登入狀態已過期，正在為您重新登入…');
        } else {
          // C：null／API 失敗／verify 失敗——不自動放行、不無限重試，只提示可再試一次
          setGateStatus('暫時無法取得 LINE 好友狀態，請稍後再試。');
        }
      }

      recheckBtn.addEventListener('click', runRecheckAndSettle);
      addBtn.addEventListener('click', async () => {
        // fix18-10-hotfix26-G（需求文件四／五）：開啟加好友頁前先標記「等待返回」，
        // 讓使用者從 lin.ee／解除封鎖流程返回時，visibilitychange/pageshow/focus
        // 能自動重新查詢，不必一定要再按一次「重新確認」。
        markAwaitingFriendshipReturn();
        const addRes = await openFriendAddPage(config);
        // requestFriendship() resolve 不代表使用者一定已加入／解除封鎖（需求文件
        // 四第 1 點），但既然 LIFF 內建流程已經跑完一輪、使用者已經回到這個頁面
        // （沒有實際跳轉離開），直接順手自動重新確認一次，省去使用者還要再按
        // 「重新確認」的一步；若使用者其實取消了，這裡就只是查到 friendFlag=false，
        // Gate 照樣保持開啟，不會誤放行。
        if (addRes && addRes.method === 'requestFriendship') {
          await runRecheckAndSettle();
        }
      });
      if (skipBtn) {
        skipBtn.addEventListener('click', () => {
          onEvent && onEvent('line_gate_skipped');
          closeMemberGate();
          wrappedResolve({ ok: false, skipped: true });
        });
      }
    });
  }

  // fix18-10-hotfix26-G（需求文件五）：使用者從外部「加入／解除封鎖官方帳號」
  // 頁面返回時（lin.ee 分頁關閉、或切回 LINE App 內的點餐頁），自動重新查詢
  // 好友狀態，不必等使用者自己按「重新確認」。用 debounce + in-flight lock
  // 避免 visibilitychange/pageshow/focus 短時間內重複觸發造成多次併發請求。
  let _friendshipResumeTimer = null;
  let _friendshipResumeInFlight = false;
  async function attemptAutoFriendshipResume() {
    if (document.visibilityState && document.visibilityState !== 'visible') return;
    const gate = _activeFriendGate;
    // B5：friend_entry／friend_checkout 的柔性 Guide 開著時，返回前景也要
    // 一併嘗試 refresh（不只是硬性 Gate），才能在「使用者按了加入官方 LINE
    // 之後切回來」時即時 reconcile，而不必等下一次頁面重新載入。
    if (!gate && !friendGuideEl && !isAwaitingFriendshipReturn()) return;
    clearTimeout(_friendshipResumeTimer);
    _friendshipResumeTimer = setTimeout(async () => {
      if (_friendshipResumeInFlight) return;
      _friendshipResumeInFlight = true;
      try {
        const target = _activeFriendGate;
        const storeId = target ? target.storeId : (getCurrentStoreId() || null);
        if (!storeId) { clearAwaitingFriendshipReturn(); return; }
        // fix18-10-hotfix26-I（需求文件十二／二十一）：若稍早有記錄「切到外部
        // 瀏覽器登入」的 pending 狀態，這裡視為「使用者已返回」，記錄一次
        // Analytics 事件並清除 pending（過期超過 15 分鐘的已由
        // readExternalLoginPending() 自動失效，不會殘留持續觸發）。
        const externalPending = readExternalLoginPending();
        if (externalPending) {
          trackLineEnvironmentEvent(target ? target.onEvent : null, 'line_login_external_return_detected',
            detectBrowserEnvironment(), externalPending.gate_stage, storeId);
          clearExternalLoginPending();
        }
        if (target) setGateStatus('正在向 LINE 確認好友狀態…');
        const res = await recheckFriendship(storeId, target ? target.ids : {});
        const nowFriend = normalizeServerFriendStatus(res);
        if (res && res.success && nowFriend === true) {
          clearAwaitingFriendshipReturn();
          if (target) {
            _friendGateCompletedStores[storeId] = true;
            target.onEvent && target.onEvent('friend_gate_passed');
            setGateStatus('已確認加入官方帳號，正在繼續送出訂單…');
            closeMemberGate();
            target.resolve({ ok: true, session: getMemberSession(storeId) });
          }
        } else if (target && res && res.success && nowFriend === false) {
          setGateStatus('LINE 目前仍回傳尚未加入或仍在封鎖中，請完成加入後再重新確認。');
        } else if (target) {
          setGateStatus('暫時無法取得 LINE 好友狀態，請稍後再試。');
        }
        // 非 target（沒有開著的 Gate）情況下，只是安靜地把 is_friend 同步好，
        // 不用跳出任何 UI；若仍非好友／查詢失敗，保留 awaiting 旗標，下次
        // 使用者再切回來還會再檢查一次。
      } finally {
        _friendshipResumeInFlight = false;
      }
    }, 500);
  }
  // fix18-10-hotfix26-I（回歸修正）：hotfix26-G 新增這三行監聽時，沒有防範
  // document／addEventListener 不存在的情況（例如既有 smoke test 用簡化版
  // window/document mock，或極舊瀏覽器），導致模組載入時直接拋例外。這裡
  // 改成防禦性檢查（hasDOM + 個別 typeof 檢查），行為完全不變，只是不再
  // 假設這些 API 一定存在。
  try {
    if (hasDOM && typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', attemptAutoFriendshipResume);
    }
    if (typeof global.addEventListener === 'function') {
      global.addEventListener('pageshow', attemptAutoFriendshipResume);
      global.addEventListener('focus', attemptAutoFriendshipResume);
    }
  } catch (e) { /* 非標準瀏覽器環境，安全略過，不影響其餘功能 */ }


  // callback(result) — result: {ok:true} 表示可以繼續；{ok:false, skipped:true} 表示使用者略過
  function requireMemberBeforeCheckout(storeId, config, ids, onEvent) {
    return new Promise((resolve) => {
      const existing = getMemberSession(storeId);
      if (existing) {
        // fix18-10-hotfix26-B：已登入時，仍要再檢查一次是否符合好友要求
        // （例如 session 是在店家還沒開啟「要求加入官方帳號」之前建立的，
        // 或稍後才被設為要求好友）。
        ensureFriendRequirement(storeId, config, ids, onEvent).then(resolve);
        return;
      }
      onEvent && onEvent('friend_prompt_shown');
      const gate = showMemberGate(config, { allow_skip: false });
      const loginBtn = gate.querySelector('#lmgLoginBtn');
      loginBtn.addEventListener('click', async () => {
        setGateStatus('登入中…');
        onEvent && onEvent('line_login_start');
        if (!isLiffAvailable(storeId)) {
          setGateStatus('LIFF 尚未就緒，請稍後再試或改用加好友連結');
          return;
        }
        const loginOpts = { gate_stage: 'checkout' };
        const loginRes = await loginWithLine(storeId, loginOpts);
        if (loginRes.redirected) return; // 頁面即將跳轉，購物車已由既有機制保留
        // fix18-10-hotfix26-I（需求文件十三）：Facebook／Instagram 內建瀏覽器，
        // 不能直接跳轉 liff.login()；改顯示外部開啟引導，Promise 仍必須 resolve，
        // 讓送出按鈕能恢復，不可懸掛、不可先建立訂單再登入。
        if (loginRes.externalBrowserRequired) {
          persistBeforeExternalLogin(storeId, loginOpts);
          closeMemberGate();
          showExternalBrowserLoginGuide(config, {
            storeId, gateStage: 'checkout', environment: loginRes.environment, onEvent,
            onClose: () => { /* 需求文件二十一：關閉引導不重新彈出會員 Gate */ },
          });
          resolve({ ok: false, reason: 'external_browser_required', externalBrowserRequired: true });
          return;
        }
        const verifyRes = await verifyWithBackend(storeId, { ...ids, gate_stage: 'checkout' });
        if (verifyRes.success) {
          closeMemberGate();
          // fix18-10-hotfix26-B：登入成功後，改由 ensureFriendRequirement 統一
          // 判斷是否還要顯示「請先加入官方帳號」畫面（沿用同一個 Gate 容器）。
          const friendRes = await ensureFriendRequirement(storeId, config, ids, onEvent);
          resolve(friendRes);
        } else {
          setGateStatus(verifyRes.message || '登入失敗，請重試');
        }
      });
    });
  }

  function requireMemberOnEntry(storeId, config, ids, onEvent) {
    return new Promise((resolve) => {
      const existing = getMemberSession(storeId);
      if (existing) {
        // fix18-10-hotfix26-B：同上，既有 session 也要檢查好友要求。
        ensureFriendRequirement(storeId, config, ids, onEvent).then(resolve);
        return;
      }
      onEvent && onEvent('line_gate_view');
      const gate = showMemberGate(config, { allow_skip: !!config.allow_skip });
      const loginBtn = gate.querySelector('#lmgLoginBtn');
      const skipBtn = gate.querySelector('#lmgSkipBtn');
      loginBtn.addEventListener('click', async () => {
        setGateStatus('登入中…');
        onEvent && onEvent('line_login_start');
        if (!isLiffAvailable(storeId)) {
          setGateStatus('LIFF 尚未就緒，請稍後再試');
          return;
        }
        const loginOpts = { gate_stage: 'entry' };
        const loginRes = await loginWithLine(storeId, loginOpts);
        if (loginRes.redirected) return;
        // fix18-10-hotfix26-I（需求文件十四）：entry 模式也要共用同一套外部
        // 瀏覽器引導，不可只修 checkout。
        if (loginRes.externalBrowserRequired) {
          persistBeforeExternalLogin(storeId, loginOpts);
          closeMemberGate();
          showExternalBrowserLoginGuide(config, {
            storeId, gateStage: 'entry', environment: loginRes.environment, onEvent,
            onClose: () => {},
          });
          resolve({ ok: false, reason: 'external_browser_required', externalBrowserRequired: true });
          return;
        }
        const verifyRes = await verifyWithBackend(storeId, { ...ids, gate_stage: 'entry' });
        if (verifyRes.success) {
          closeMemberGate();
          onEvent && onEvent('friend_gate_passed');
          // fix18-10-hotfix26-B：登入成功後，再檢查一次是否符合好友要求。
          const friendRes = await ensureFriendRequirement(storeId, config, ids, onEvent);
          resolve(friendRes);
        } else {
          setGateStatus(verifyRes.message || '登入失敗，請重試');
        }
      });
      if (skipBtn) {
        skipBtn.addEventListener('click', () => {
          onEvent && onEvent('line_gate_skipped');
          closeMemberGate();
          resolve({ ok: false, skipped: true });
        });
      }
    });
  }

  // fix18-10-hotfix25: render a small "logged in / not logged in" status
  // line into any container element. Safe no-op if el is missing. Used by
  // both line-order.html and line-shipping.html (spec sections 7/8) so the
  // two entry pages show a consistent, shared member status.
  function renderLineMemberStatus(el, storeId, config) {
    if (!el) return;
    try {
      const enabled = !!(config && config.gate_enabled);
      if (!enabled) {
        el.textContent = 'LINE 會員登入：未啟用';
        el.style.color = '';
        return;
      }
      const session = getMemberSession(storeId);
      if (session) {
        const name = session.display_name ? `（${session.display_name}）` : '';
        el.textContent = `LINE 會員登入：已登入${name}`;
        el.style.color = '#06C755';
      } else {
        el.textContent = 'LINE 會員登入：已啟用（尚未登入）';
        el.style.color = '';
      }
    } catch (e) { /* status display is best-effort only */ }
  }

  // ══════════════════════════════════════════════════════════════════
  // H1.4.10 REQUIRED LINE FRIEND GATE — friend_entry_required／
  // friend_checkout_required（本輪新增，見 zip 需求文件「H1.4.10｜REQUIRED
  // LINE FRIEND GATE」）。
  //
  // 與既有兩組 Gate 的關係／差異：
  //   - 與 friend_entry／friend_checkout（柔性引導）共用：knownFriendStatus()、
  //     triggerHistoricalFriendSync()、refreshAuthoritativeFriendState()、
  //     openFriendGuideLink()、markAwaitingFriendshipReturn()——同一套好友
  //     狀態判斷與「開連結」邏輯，不重寫第二套。
  //   - 與 checkout／entry（強制 LINE 登入 Gate，showFriendRequiredGate／
  //     ensureFriendRequirement）不同：這裡完全不呼叫 liff.login()、不要求
  //     member_session，只要求「backend authoritative friend=true」。
  //
  // 解鎖條件唯一：只有 knownFriendStatus()==='friend'（來自 backend 已驗證
  // 的狀態，非 client 自報）才會 resolve({ok:true})。點擊「加入官方 LINE」
  // 本身絕不視為放行條件（見 _showRequiredFriendModal 內的按鈕 handler，
  // 只負責開連結＋標記等待返回，不直接 resolve）。
  //
  // allow_skip 對這兩個 mode 完全無效——這裡的 Modal 從頭到尾不渲染任何
  // 「略過」按鈕，呼叫端（line-order.html／line-shipping.html）也不會傳入
  // allow_skip，物理上不存在可以略過的路徑。
  // ══════════════════════════════════════════════════════════════════
  let _activeRequiredFriendGate = null; // { storeId, config, mode, ids, onEvent, resolve, external }
  let requiredFriendGateEl = null;

  function closeRequiredFriendGate() {
    if (requiredFriendGateEl && requiredFriendGateEl.parentNode) requiredFriendGateEl.parentNode.removeChild(requiredFriendGateEl);
    requiredFriendGateEl = null;
  }
  function _setRequiredGateStatus(text) {
    const el = document.getElementById('lrfgStatus');
    if (el) el.textContent = text || '';
  }

  // 不可略過 Modal：刻意不渲染任何關閉按鈕／不綁定背景點擊關閉／不監聽 ESC。
  // 唯一可能的第二顆按鈕是「返回購物車」（僅 checkout 模式、且只是取消這次
  // 進入 checkout，不等於放行 Gate——見呼叫端 wrappedResolve({ok:false,
  // reason:'cancelled'})，購物車內容完全不受影響）。
  function _renderRequiredFriendGateModal({ title, description, primaryText, showCancel, cancelText }) {
    closeRequiredFriendGate();
    requiredFriendGateEl = document.createElement('div');
    requiredFriendGateEl.id = 'lineRequiredFriendGate';
    requiredFriendGateEl.style.cssText = `position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.6);
      display:flex;align-items:center;justify-content:center;padding:16px;`;
    requiredFriendGateEl.innerHTML = `
      <div style="background:#fff;border-radius:16px;max-width:360px;width:100%;
          max-height:calc(100vh - 32px);overflow:auto;padding:24px;text-align:center;
          font-family:inherit;box-shadow:0 8px 30px rgba(0,0,0,.2)" role="dialog" aria-modal="true">
        <div style="font-size:40px;line-height:1;margin-bottom:8px">💬</div>
        <h3 style="margin:0 0 8px;font-size:18px">${escapeHtml(title)}</h3>
        <p style="margin:0 0 16px;color:#666;font-size:14px;white-space:pre-line">${escapeHtml(description)}</p>
        <div id="lrfgStatus" style="font-size:13px;color:#888;margin-bottom:12px"></div>
        <button id="lrfgAddFriendBtn" style="width:100%;padding:12px;border:0;border-radius:10px;background:#06C755;color:#fff;font-size:15px;font-weight:600;margin-bottom:8px;cursor:pointer">${escapeHtml(primaryText)}</button>
        ${showCancel ? `<button id="lrfgCancelBtn" style="width:100%;padding:10px;border:0;background:transparent;color:#999;font-size:13px;cursor:pointer">${escapeHtml(cancelText || '返回購物車')}</button>` : ''}
      </div>`;
    document.body.appendChild(requiredFriendGateEl);
    return requiredFriendGateEl;
  }

  // 外部一般瀏覽器（非 LIFF environment，例如直接用 Chrome 打開點餐連結）：
  // 不可安全取得 authoritative friendship，也不能顯示一個永遠無法解鎖的
  // Required Modal。改導去 store 設定的 LIFF URL；沒有設定 LIFF URL 時顯示
  // 通用安全錯誤（不 expose 技術細節），同樣不建立假的 friend=true、不清 cart。
  //
  // R54.4 iOS 外部瀏覽器 LIFF 備援（本輪）：
  //   根因（原始碼）：原本這裡自行拼 'https://liff.line.me/'+liff_id（不帶店別與點餐參數），按鈕只做
  //   location.href。LINE 官方不保證 LIFF URL 一定在 LINE App 開啟（iOS Universal Link 由系統與來源
  //   App 決定）；沒有切到 LINE 時，LIFF 依「一次導向」把同一個瀏覽器送回 Endpoint，頁面又顯示同一個
  //   只有一顆按鈕的 Modal——顧客重複按就是「重新載入→同一提示」的循環，程式沒有任何下一步。
  //   本輪只補「網站可控制」的部分：
  //     1. 「使用 LINE 開啟」改用共用 buildLiffOpenUrl()（目前店別 LIFF ID＋白名單參數）＋經驗證的補貨定位參數；
  //        仍由使用者點擊直接導向（同一個 click 內同步設定 location），不自動重導、不加計時重開。
  //     2. 記錄「這個店別／階段剛嘗試過開啟或登入」（sessionStorage，15 分鐘；不可用時只存在記憶體），
  //        整頁回來時顯示中性「尚未完成」訊息＋備援，不是同一個死路。
  //     3. 「使用 LINE 登入繼續」：沿用既有 loginWithLine()（已初始化的 LIFF＋liff.login({redirectUri:同源安全網址})，
  //        Facebook／Instagram 內建瀏覽器既有保護不變）；只由使用者點擊觸發、不開 withLoginOnExternalBrowser。
  //        返回後仍由既有 callback→/verify、Historical Sync（後端向 LINE 驗證）決定是否為好友。
  //     4. 折疊說明：Safari／Chrome 開啟方式與「複製點餐連結」（去除 token／登入回呼／交接憑證）。
  //   失焦／hidden／計時到期都只用來「顯示備援」，絕不當成已開啟 LINE 或已是好友。
  const REQ_EXT_ATTEMPT_KEY = 'line_required_gate_ext_attempt';
  const REQ_EXT_ATTEMPT_MAX_AGE_MS = 15 * 60 * 1000;
  const REQ_EXT_OPEN_BUSY_MS = 4000;
  const REQ_EXT_LOGIN_BUSY_MS = 8000;
  const REQ_EXT_FALLBACK_DELAY_MS = 2500;
  const REQ_EXT_ENDPOINT_CHECK_MS = 1500;
  const _RESTOCK_REF_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const _RESTOCK_FORWARD_RULES = { m: /^(takeout|delivery)$/, d: /^\d{4}-\d{2}-\d{2}$/, rt: /^[A-Za-z0-9_-]{16,40}$/, mg: /^1$/ };
  // 補貨通知連結的公開定位參數：點餐頁會在會員 Gate 初始化後整理網址（只等待登入 Gate，見 line-order.html
  // _restockWaitGateOverlay），Required Gate 顯示時網址列可能已被整理。這裡在模組載入當下（整理之前）讀取一次、
  // 經同樣格式驗證後保留在記憶體（不落地、不送分析），只供「使用 LINE 開啟／複製連結」使用。
  function _parseRestockLocator(search) {
    try {
      const q = new URLSearchParams(search || '');
      const ref = String(q.get('product_ref') || '').trim();
      if (!_RESTOCK_REF_RE.test(ref) || q.get('src') !== 'restock') return null;
      const out = { store_id: q.get('store_id') || '', product_ref: ref };
      Object.keys(_RESTOCK_FORWARD_RULES).forEach((k) => { const v = q.get(k); if (v !== null && _RESTOCK_FORWARD_RULES[k].test(v)) out[k] = v; });
      return out;
    } catch (e) { return null; }
  }
  const _initialRestockLocator = (() => { try { return _parseRestockLocator(global.location && global.location.search); } catch (e) { return null; } })();
  let _reqExtAttemptMem = null; // sessionStorage 不可用時的降級（只在本頁有效，整頁重載後不存在）
  let _reqExtGen = 0;           // 每次重新渲染外部 Modal +1；舊 Modal 的計時器／回呼一律以此判斷是否仍有效
  let _reqExtFallbackTimer = null;
  let _reqExtUi = null;         // 目前外部 Modal 的畫面控制（只限同一 gen）

  // R54.4 iOS 外部 LIFF 備援 R1：頁面可選擇登記的 Required Gate 外部畫面掛勾（未登記＝行為與前一版相同）。
  //   context({storeId, mode})     → { hasCart: boolean }：進站階段已有購物車時也顯示「切到 LINE 不會帶過去」提醒。
  //   beforeLogin({storeId, mode}) → 「使用 LINE 登入繼續」離開本頁前同步呼叫：讓頁面沿用自己的登入接續紀錄
  //                                  （點餐頁：補貨通知 _restockListPendingSet，與 _demandLogin() 相同規則）。
  //   掛勾只接收店別與階段，不接收／不回傳任何身分或憑證；掛勾例外一律忽略，不影響 Gate。
  let _reqGateHooks = { context: null, beforeLogin: null };
  function setRequiredGateHooks(h) {
    _reqGateHooks = {
      context: h && typeof h.context === 'function' ? h.context : null,
      beforeLogin: h && typeof h.beforeLogin === 'function' ? h.beforeLogin : null,
    };
  }
  function _reqGateHookContext(storeId, mode) {
    try { const f = _reqGateHooks.context; const r = f ? f({ storeId, mode }) : null; return r && typeof r === 'object' ? r : {}; } catch (e) { return {}; }
  }
  function _reqGateHookBeforeLogin(storeId, mode) {
    try { const f = _reqGateHooks.beforeLogin; if (f) f({ storeId, mode }); } catch (e) { /* 頁面掛勾失敗不阻擋登入 */ }
  }

  function _readReqExtAttempt(storeId, mode) {
    let v = null;
    try { const raw = sessionStorage.getItem(REQ_EXT_ATTEMPT_KEY); v = raw ? JSON.parse(raw) : null; } catch (e) { v = null; }
    if (!v) v = _reqExtAttemptMem;
    if (!v || typeof v !== 'object') return null;
    const age = Date.now() - Number(v.at || 0);
    if (!v.at || age < 0 || age > REQ_EXT_ATTEMPT_MAX_AGE_MS || v.store_id !== storeId || v.mode !== mode
        || (v.kind !== 'open' && v.kind !== 'login')) {
      _clearReqExtAttempt(); // 過期、換店、換階段：舊嘗試失效，不影響新的 Gate
      return null;
    }
    return v;
  }
  function _writeReqExtAttempt(storeId, mode, kind) {
    const v = { v: 1, store_id: storeId, mode, kind, at: Date.now() };
    _reqExtAttemptMem = v;
    try { sessionStorage.setItem(REQ_EXT_ATTEMPT_KEY, JSON.stringify(v)); } catch (e) { /* 降級：只在記憶體 */ }
  }
  function _clearReqExtAttempt() {
    _reqExtAttemptMem = null;
    try { sessionStorage.removeItem(REQ_EXT_ATTEMPT_KEY); } catch (e) {}
  }
  function _cancelReqExtFallbackTimer() {
    if (_reqExtFallbackTimer) { clearTimeout(_reqExtFallbackTimer); _reqExtFallbackTimer = null; }
  }

  // Required Gate 外部開啟用的 LIFF 網址：以共用 buildLiffOpenUrl() 為基礎（目前店別 LIFF ID、store_id、
  // 既有白名單參數），移除登入返回標記（新入口不是登入返回）；補貨通知連結的公開定位參數只在格式驗證
  // 通過時轉傳（與 line-order.html _parseRestockLinkParams 相同規則）。forShare=true（複製連結）時再移除
  // cart_id／fbclid／gclid 這類個別訪客識別。絕不含 token／code／state／redirect_uri／cart_token。
  function buildRequiredGateLiffUrl(storeId, config, opts) {
    const raw = buildLiffOpenUrl(storeId, config, {});
    if (!raw) return '';
    let url;
    try { url = new URL(raw); } catch (e) { return ''; }
    url.searchParams.delete('line_gate_return');
    if (opts && opts.forShare) ['cart_id', 'fbclid', 'gclid'].forEach((k) => url.searchParams.delete(k));
    try {
      let loc = _parseRestockLocator(global.location && global.location.search);
      if (!loc && _initialRestockLocator && (!_initialRestockLocator.store_id || _initialRestockLocator.store_id === storeId)) loc = _initialRestockLocator;
      if (loc) {
        url.searchParams.set('product_ref', loc.product_ref);
        url.searchParams.set('src', 'restock');
        Object.keys(_RESTOCK_FORWARD_RULES).forEach((k) => { if (loc[k] !== undefined) url.searchParams.set(k, loc[k]); });
      }
    } catch (e) { /* 目前網址解析失敗：只用基本 LIFF 網址 */ }
    return url.toString();
  }

  // 「重新載入」用的乾淨網址：移除登入回呼／一次性參數與登入返回標記，避免帶著已用過的 code 再初始化。
  function _buildRequiredGateReloadUrl() {
    try {
      const u = new URL(global.location.href);
      TRANSIENT_RETURN_PARAMS.concat(['liffClientId', 'liffRedirectUri', 'error', 'error_description', 'line_gate_return'])
        .forEach((k) => u.searchParams.delete(k));
      u.hash = '';
      if (u.origin !== global.location.origin) return global.location.origin + global.location.pathname;
      return u.toString();
    } catch (e) { return global.location.pathname || '/'; }
  }

  // liff.login() 的 redirectUri 必須在 LIFF Endpoint URL 之下，否則 LINE 顯示錯誤畫面（官方 liff.login 文件）。
  // 用 liff.permanentLink.createUrlBy()（不在 Endpoint 之下時以 INVALID_ARGUMENT 拒絕）預先確認：
  // 'ok' 在 Endpoint 之下；'mismatch' 明確不在；'unknown'（方法不存在／其他錯誤／逾時）→ 照常提供登入。
  function _checkLoginReturnCovered() {
    return new Promise((resolve) => {
      let done = false;
      const fin = (v) => { if (!done) { done = true; resolve(v); } };
      try {
        const pl = global.liff && global.liff.permanentLink;
        if (!pl || typeof pl.createUrlBy !== 'function') return fin('unknown');
        setTimeout(() => fin('unknown'), REQ_EXT_ENDPOINT_CHECK_MS);
        Promise.resolve(pl.createUrlBy(global.location.origin + global.location.pathname + global.location.search))
          .then(() => fin('ok'), (e) => fin(e && e.code === 'INVALID_ARGUMENT' ? 'mismatch' : 'unknown'));
      } catch (e) { fin('unknown'); }
    });
  }

  async function _copyTextWithFallback(text) {
    try {
      if (global.navigator && global.navigator.clipboard && typeof global.navigator.clipboard.writeText === 'function') {
        await global.navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { /* 改用 execCommand */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text; ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:-1000px;left:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      const copied = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
      if (ta.parentNode) ta.parentNode.removeChild(ta);
      return copied === true;
    } catch (e) { return false; }
  }

  function _renderExternalBrowserRequiredModal(config, opts) {
    closeRequiredFriendGate();
    _cancelReqExtFallbackTimer();
    const gen = ++_reqExtGen;
    const o = opts || {};
    const storeId = o.storeId || (config && config.store_id) || getCurrentStoreId();
    const mode = o.mode === 'checkout' ? 'checkout' : 'entry';
    const env = detectBrowserEnvironment();
    requiredFriendGateEl = document.createElement('div');
    requiredFriendGateEl.id = 'lineRequiredFriendGate';
    requiredFriendGateEl.style.cssText = `position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.6);
      display:flex;align-items:center;justify-content:center;padding:16px;`;
    const hasLiff = !!(config && String(config.liff_id || '').trim());
    const liffReady = hasLiff && isLiffAvailable(storeId);
    const loginAllowedEnv = hasLiff && !env.isInAppBrowser; // FB／IG 內建瀏覽器：沿用既有保護，不在這裡登入
    const btn = 'width:100%;padding:12px;border-radius:10px;font-size:15px;font-weight:600;margin-bottom:8px;cursor:pointer;box-sizing:border-box';
    const helpSteps = env.isIOS
      ? ['點目前 App 畫面上的「⋯」、分享圖示或「在 Safari 開啟」（不同 App 的按鈕位置與名稱不同）。',
        '在 Safari 開啟本頁後，再按一次「使用 LINE 開啟」。',
        '也可以複製下方點餐連結，貼到 LINE 任一聊天室後點開。']
      : (env.isAndroid
        ? ['點右上角選單（⋮），選擇「在 Chrome 中開啟」或「以瀏覽器開啟」（不同 App 的名稱不同）。',
          '在 Chrome 開啟本頁後，再按一次「使用 LINE 開啟」。',
          '也可以複製下方點餐連結，貼到 LINE 任一聊天室後點開。']
        : ['建議改用手機開啟本頁，再按「使用 LINE 開啟」。',
          '也可以複製下方點餐連結，在手機的 LINE 聊天室貼上後點開。']);
    const inAppNote = env.isInAppBrowser
      ? '<p style="margin:0 0 8px;color:#991b1b;font-size:13px">目前在 Facebook／Instagram 內建瀏覽器，無法在這裡完成 LINE 登入，請先改用 Safari／Chrome 開啟本頁。</p>' : '';
    const helpHtml = `
        <details id="lrfgHelp" style="margin-top:6px;text-align:left">
          <summary style="cursor:pointer;color:#555;font-size:13px;padding:6px 0;text-align:center">LINE 沒有開啟？其他方式 ▾</summary>
          <div style="padding:6px 2px 0;font-size:13px;color:#555;line-height:1.6">
            ${inAppNote}
            <ol style="margin:0 0 10px;padding-left:20px">${helpSteps.map((t) => `<li>${escapeHtml(t)}</li>`).join('')}</ol>
            <button id="lrfgCopyBtn" type="button" style="${btn};background:#fff;color:#06C755;border:1px solid #06C755;font-size:14px">複製點餐連結</button>
            <div id="lrfgCopyResult" role="status" aria-live="polite" style="font-size:12px;color:#555;min-height:1em"></div>
            <input id="lrfgCopyText" type="text" readonly aria-label="點餐連結" style="display:none;width:100%;box-sizing:border-box;margin-top:6px;padding:8px;border:1px solid #ccc;border-radius:8px;font-size:12px">
          </div>
        </details>`;
    // 結帳階段一律提醒；進站階段只在頁面回報已有購物車時提醒（R1：審核發現進站階段沒有提醒）
    const showCartNote = mode === 'checkout' || !!_reqGateHookContext(storeId, mode).hasCart;
    const cartNoteText = loginAllowedEnv
      ? '提醒：改用 LINE App 開啟時，這個瀏覽器裡的購物車不會自動帶過去；改按「使用 LINE 登入繼續」會留在本頁，購物車保持不變。'
      : '提醒：改用 LINE App 開啟時，這個瀏覽器裡的購物車不會自動帶過去。';
    const body = hasLiff
      ? `<div id="lrfgStatus" role="status" aria-live="polite" style="font-size:13px;color:#666;margin:0 0 12px;white-space:pre-line"></div>
        <button id="lrfgOpenLiffBtn" type="button" style="${btn};border:0;background:#06C755;color:#fff">使用 LINE 開啟</button>
        ${loginAllowedEnv ? `<button id="lrfgLoginBtn" type="button" style="${btn};border:1px solid #06C755;background:#fff;color:#06C755">使用 LINE 登入繼續</button>` : ''}
        ${loginAllowedEnv ? `<button id="lrfgReloadBtn" type="button" style="${btn};display:none;border:1px solid #999;background:#fff;color:#333;font-size:14px">重新載入</button>` : ''}
        ${showCartNote ? `<p id="lrfgCartNote" style="margin:4px 0 8px;color:#888;font-size:12px;text-align:left">${escapeHtml(cartNoteText)}</p>` : ''}
        ${_fallbackNoteHtml(config)}
        ${helpHtml}`
      : (config && config.liff_config_error
        ? `<p id="lrfgConfigError" style="margin:0 0 8px;color:#c00;font-size:13px">這個頁面的 LINE 設定有誤（LIFF ID 不正確），目前無法確認好友狀態，請聯絡店家。</p>`
        : `<p style="margin:0 0 8px;color:#c00;font-size:13px">目前無法使用 LINE 好友驗證，請聯絡店家。</p>`);
    requiredFriendGateEl.innerHTML = `
      <div style="background:#fff;border-radius:16px;max-width:360px;width:100%;max-height:calc(100vh - 32px);overflow:auto;padding:24px;text-align:center;font-family:inherit;box-sizing:border-box" role="dialog" aria-modal="true" aria-labelledby="lrfgExtTitle">
        <div style="font-size:40px;line-height:1;margin-bottom:8px">📱</div>
        <h3 id="lrfgExtTitle" style="margin:0 0 8px;font-size:18px">請使用 LINE 開啟點餐</h3>
        <p style="margin:0 0 16px;color:#666;font-size:14px">此模式需要透過 LINE App 驗證官方帳號好友身份。</p>
        ${body}
        ${o.showCancel ? `<button id="lrfgCancelBtn" type="button" style="width:100%;padding:10px;border:0;background:transparent;color:#999;font-size:13px;cursor:pointer;margin-top:4px">返回購物車</button>` : ''}
      </div>`;
    document.body.appendChild(requiredFriendGateEl);
    const root = requiredFriendGateEl;
    const $ = (id) => (root.querySelector ? root.querySelector('#' + id) : null) || document.getElementById(id);
    const cancelBtn = $('lrfgCancelBtn');
    if (cancelBtn && typeof o.onCancel === 'function') cancelBtn.addEventListener('click', () => { _clearReqExtAttempt(); o.onCancel(); });
    if (!hasLiff) { _reqExtUi = null; return requiredFriendGateEl; }

    const alive = () => gen === _reqExtGen && requiredFriendGateEl === root;
    const statusEl = $('lrfgStatus');
    const helpEl = $('lrfgHelp');
    const openBtn = $('lrfgOpenLiffBtn');
    const loginBtn = $('lrfgLoginBtn');
    const reloadBtn = $('lrfgReloadBtn');
    const setStatus = (t) => { if (alive() && statusEl) statusEl.textContent = t || ''; };
    const showHelp = () => { if (alive() && helpEl) helpEl.open = true; };
    const show = (el, v) => { if (el && el.style) el.style.display = v ? '' : 'none'; };
    const ui = { gen, storeId, mode, openBusyUntil: 0, loginBusyUntil: 0 };
    const loginOn = () => !!(loginBtn && loginBtn.style && loginBtn.style.display !== 'none');
    const altText = () => (loginOn() ? '可以再試一次，或改按「使用 LINE 登入繼續」。' : '可以再試一次，或展開下方「其他方式」。');
    ui.showAttemptState = (when) => {
      if (!alive()) return;
      const att = _readReqExtAttempt(storeId, mode);
      if (when === 'stalled') { setStatus('LINE 沒有開啟嗎？' + altText()); showHelp(); return; }
      if (!att) return;
      if (att.kind === 'login') {
        setStatus('LINE 登入尚未完成（可能已取消或未同意）。' + (liffReady ? '可以再試一次，或改按「使用 LINE 開啟」。' : '請按「重新載入」後再試，或改按「使用 LINE 開啟」。'));
        return;
      }
      setStatus(when === 'resume'
        ? '回到這裡了嗎？若 LINE 沒有開啟點餐，' + altText()
        : '尚未在 LINE App 中開啟點餐（點餐頁仍在這個瀏覽器開啟）。' + altText());
      showHelp();
    };
    _reqExtUi = ui;

    // 登入備援是否可用：LIFF 未就緒 → 改顯示「重新載入」；登入返回網址明確不在 Endpoint 之下 → 不提供登入。
    if (loginBtn && !liffReady) { show(loginBtn, false); show(reloadBtn, true); if (!_readReqExtAttempt(storeId, mode)) setStatus('LINE 登入元件暫時無法使用，可按「重新載入」後再試，或改按「使用 LINE 開啟」。'); }
    if (loginBtn && liffReady) {
      _checkLoginReturnCovered().then((r) => {
        if (!alive() || r !== 'mismatch') return;
        show(loginBtn, false);
        const note = $('lrfgCartNote'); if (note) note.textContent = '提醒：改用 LINE App 開啟時，這個瀏覽器裡的購物車不會自動帶過去。';
        ui.showAttemptState('return');
      });
    }
    ui.showAttemptState('return');

    if (openBtn) openBtn.addEventListener('click', () => {
      if (!alive() || ui.openBusyUntil > Date.now()) return; // 防連點；期間過後可再明確重試（不形成永久鎖）
      ui.openBusyUntil = Date.now() + REQ_EXT_OPEN_BUSY_MS;
      const url = buildRequiredGateLiffUrl(storeId, config);
      if (!url) { setStatus('目前無法開啟 LINE，請改用下方其他方式。'); showHelp(); return; }
      _writeReqExtAttempt(storeId, mode, 'open');
      setStatus('正在嘗試開啟 LINE…');
      _cancelReqExtFallbackTimer();
      // 頁面若仍可見（LINE 沒有開啟、瀏覽器沒有離開）→ 只顯示備援說明；hidden 時由 visibilitychange 取消計時。
      _reqExtFallbackTimer = setTimeout(() => {
        _reqExtFallbackTimer = null;
        if (!alive()) return;
        if (document.visibilityState && document.visibilityState !== 'visible') return;
        ui.showAttemptState('stalled');
      }, REQ_EXT_FALLBACK_DELAY_MS);
      try { global.location.href = url; } catch (e) { setStatus('目前無法開啟 LINE，請改用下方其他方式。'); showHelp(); }
    });

    if (loginBtn) loginBtn.addEventListener('click', () => {
      if (!alive() || ui.loginBusyUntil > Date.now()) return;
      if (!isLiffAvailable(storeId)) { show(loginBtn, false); show(reloadBtn, true); setStatus('LINE 登入元件暫時無法使用，請按「重新載入」後再試。'); return; }
      try {
        if (global.liff.isLoggedIn()) {
          // 已登入：不再呼叫 liff.login()，直接重新向後端核對（由 Gate 核心決定放行或改顯示加入好友）。
          const g = _activeRequiredFriendGate;
          if (g && g.external && typeof g.reevaluate === 'function') { setStatus('正在向 LINE 確認好友狀態…'); g.reevaluate(); }
          return;
        }
      } catch (e) {}
      ui.loginBusyUntil = Date.now() + REQ_EXT_LOGIN_BUSY_MS;
      _cancelReqExtFallbackTimer();
      // R1：離開本頁前讓頁面保存自己的登入接續（補貨通知等），與頁面原本登入入口相同；必須在 liff.login() 導向之前同步完成
      _reqGateHookBeforeLogin(storeId, mode);
      _writeReqExtAttempt(storeId, mode, 'login');
      setStatus('正在前往 LINE 登入…');
      let p = null;
      try { p = loginWithLine(storeId, { gate_stage: mode === 'checkout' ? 'friend_checkout_required' : 'friend_entry_required' }); }
      catch (e) { p = Promise.reject(e); }
      Promise.resolve(p).then((res) => {
        if (!alive()) return;
        if (res && res.externalBrowserRequired) { ui.loginBusyUntil = 0; show(loginBtn, false); setStatus('目前的 App 內建瀏覽器無法完成 LINE 登入，請依下方說明改用 Safari／Chrome 開啟。'); showHelp(); }
        else if (res && res.alreadyLoggedIn) { ui.loginBusyUntil = 0; }
      }, () => {
        if (!alive()) return;
        ui.loginBusyUntil = 0; setStatus('目前無法前往 LINE 登入，請稍後再試，或改按「使用 LINE 開啟」。');
      });
    });

    if (reloadBtn) reloadBtn.addEventListener('click', () => {
      try { global.location.href = _buildRequiredGateReloadUrl(); } catch (e) {}
    });

    const copyBtn = $('lrfgCopyBtn');
    if (copyBtn) copyBtn.addEventListener('click', async () => {
      const text = buildRequiredGateLiffUrl(storeId, config, { forShare: true });
      const resEl = $('lrfgCopyResult');
      const input = $('lrfgCopyText');
      if (!text) { if (resEl) resEl.textContent = '目前無法產生點餐連結，請聯絡店家。'; return; }
      const copied = await _copyTextWithFallback(text);
      if (!alive()) return;
      if (copied) {
        if (resEl) resEl.textContent = '已複製點餐連結，可貼到 LINE 聊天室後點開。';
        if (input) input.style.display = 'none';
      } else {
        if (resEl) resEl.textContent = '無法自動複製，請長按下方連結手動複製。';
        if (input) { input.value = text; input.style.display = 'block'; try { input.focus(); input.select(); } catch (e) {} }
      }
    });
    return requiredFriendGateEl;
  }

  // ══════════════════════════════════════════════════════════════════
  // R54.4 冷藏宅配 LIFF／好友 Gate 復原
  //   真機症狀：LINE App 內開啟宅配，頁面卡在「目前無法確認 LINE 好友狀態」，只有「加入官方 LINE」（只回到聊天）。
  //   原始碼根因：宅配頁用一般點餐 LIFF ID 初始化（後端未提供宅配專用 ID）→ 本機替身證明 init 失敗時
  //   isInClient()=true 仍被當成可驗證環境，畫面只剩加入好友按鈕，返回後仍無法驗證。
  //   本段區分：初始化失敗（liff_init_failed）／LIFF 可用（liff）／外部瀏覽器（external），並提供使用者主動操作的
  //   重新連線、重新開啟正確 LIFF、手動重新確認；不自動重導、不自動登入、不把「已加入好友按鈕被點過」當成好友。
  // ══════════════════════════════════════════════════════════════════
  const REQ_STATUS_TIMEOUT_MS = 12000;      // 好友狀態查詢逾時 → 視為 unknown（可手動重試）
  const REQ_RECONNECT_KEY = 'line_required_gate_reconnect';
  const REQ_RECONNECT_MAX_AGE_MS = 15 * 60 * 1000;
  const REQ_ACTION_BUSY_MS = 4000;
  function _withTimeout(p, ms, fallback) {
    return new Promise((resolve) => {
      let done = false;
      const t = setTimeout(() => { if (!done) { done = true; resolve(fallback); } }, ms);
      Promise.resolve(p).then((v) => { if (!done) { done = true; clearTimeout(t); resolve(v); } },
        () => { if (!done) { done = true; clearTimeout(t); resolve(fallback); } });
    });
  }
  function _requiredGateEnv(storeId) {
    if (_isLiffInClient() && _liffKnownUnready(storeId)) return 'liff_init_failed';
    return _isSafeLiffEnvironmentForRequiredGate(storeId) ? 'liff' : 'external';
  }
  function _readReconnect(storeId, mode) {
    try {
      const v = JSON.parse(sessionStorage.getItem(REQ_RECONNECT_KEY) || 'null');
      if (!v || v.store_id !== storeId || v.mode !== mode || !v.at || Date.now() - Number(v.at) > REQ_RECONNECT_MAX_AGE_MS) return 0;
      return Math.max(0, Number(v.n) || 0);
    } catch (e) { return 0; }
  }
  function _writeReconnect(storeId, mode, n) {
    try { sessionStorage.setItem(REQ_RECONNECT_KEY, JSON.stringify({ v: 1, store_id: storeId, mode, n, at: Date.now() })); } catch (e) {}
  }
  function _clearReconnect() { try { sessionStorage.removeItem(REQ_RECONNECT_KEY); } catch (e) {} }
  // 宅配頁未設定專用 LIFF、沿用一般點餐 LIFF 時的如實說明（不承諾一定可登入）
  function _fallbackNoteHtml(config) {
    if (!config || config.liff_source !== 'member_fallback' || config.page_kind !== 'shipping') return '';
    return '<p id="lrfgFallbackNote" style="margin:4px 0 8px;color:#92400e;font-size:12px;text-align:left">此店家尚未設定冷藏宅配專用的 LINE 入口，目前沿用一般點餐的設定；在 LINE 內可能無法完成連線，若一直失敗請聯絡店家。</p>';
  }

  // LINE App 內、本頁 LIFF 初始化失敗：可復原的 Gate（不是只有加入好友）。
  function _renderLiffInitFailedModal(config, o) {
    closeRequiredFriendGate();
    const storeId = o.storeId; const mode = o.mode === 'checkout' ? 'checkout' : 'entry';
    const hasLiff = !!(config && String(config.liff_id || '').trim());
    const tries = _readReconnect(storeId, mode);
    const btn = 'width:100%;padding:12px;border-radius:10px;font-size:15px;font-weight:600;margin-bottom:8px;cursor:pointer;box-sizing:border-box';
    requiredFriendGateEl = document.createElement('div');
    requiredFriendGateEl.id = 'lineRequiredFriendGate';
    requiredFriendGateEl.setAttribute('data-gate-kind', 'liff_init_failed');
    requiredFriendGateEl.style.cssText = `position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.6);
      display:flex;align-items:center;justify-content:center;padding:16px;`;
    requiredFriendGateEl.innerHTML = `
      <div style="background:#fff;border-radius:16px;max-width:360px;width:100%;max-height:calc(100vh - 32px);overflow:auto;padding:24px;text-align:center;font-family:inherit;box-sizing:border-box" role="dialog" aria-modal="true" aria-labelledby="lrfgInitTitle">
        <div style="font-size:40px;line-height:1;margin-bottom:8px">🔄</div>
        <h3 id="lrfgInitTitle" style="margin:0 0 8px;font-size:18px">LINE 連線尚未完成</h3>
        <p style="margin:0 0 12px;color:#666;font-size:14px">目前無法在 LINE 內完成連線，所以還不能確認官方 LINE 好友狀態（這不代表您尚未加入好友）。</p>
        <div id="lrfgStatus" role="status" aria-live="polite" style="font-size:13px;color:#666;margin:0 0 12px;white-space:pre-line"></div>
        <button id="lrfgReconnectBtn" type="button" style="${btn};border:0;background:#06C755;color:#fff">重新連線</button>
        ${hasLiff ? `<button id="lrfgReopenLiffBtn" type="button" style="${btn};border:1px solid #06C755;background:#fff;color:#06C755">重新開啟 LINE 頁面</button>` : ''}
        ${_fallbackNoteHtml(config)}
        <button id="lrfgInitAddFriendBtn" type="button" style="width:100%;padding:10px;border:0;background:transparent;color:#06C755;font-size:13px;cursor:pointer">還沒加入官方 LINE？前往加入</button>
        ${o.showCancel ? `<button id="lrfgCancelBtn" type="button" style="width:100%;padding:10px;border:0;background:transparent;color:#999;font-size:13px;cursor:pointer">返回購物車</button>` : ''}
      </div>`;
    document.body.appendChild(requiredFriendGateEl);
    const root = requiredFriendGateEl;
    const $ = (id) => (root.querySelector ? root.querySelector('#' + id) : null);
    const alive = () => requiredFriendGateEl === root;
    const setStatus = (t) => { const el = $('lrfgStatus'); if (alive() && el) el.textContent = t || ''; };
    if (tries >= 2) setStatus(`已重新連線 ${tries} 次仍未完成。可改按「重新開啟 LINE 頁面」，或聯絡店家確認 LINE 設定。`);
    else if (tries === 1) setStatus('重新連線後仍未完成，可再試一次，或改按「重新開啟 LINE 頁面」。');
    let busyUntil = 0;
    const busy = () => { if (busyUntil > Date.now()) return true; busyUntil = Date.now() + REQ_ACTION_BUSY_MS; return false; };
    const rc = $('lrfgReconnectBtn');
    if (rc) rc.addEventListener('click', () => {
      if (!alive() || busy()) return;
      _writeReconnect(storeId, mode, tries + 1);
      setStatus('正在重新連線…');
      try { global.location.href = _buildRequiredGateReloadUrl(); } catch (e) { setStatus('無法重新載入，請關閉後重新開啟。'); }
    });
    const ro = $('lrfgReopenLiffBtn');
    if (ro) ro.addEventListener('click', () => {
      if (!alive() || busy()) return;
      const url = buildRequiredGateLiffUrl(storeId, config);
      if (!url) { setStatus('目前無法開啟 LINE 頁面，請聯絡店家。'); return; }
      _writeReconnect(storeId, mode, tries + 1);
      setStatus('正在重新開啟 LINE 頁面…');
      try { global.location.href = url; } catch (e) { setStatus('目前無法開啟 LINE 頁面，請聯絡店家。'); }
    });
    const af = $('lrfgInitAddFriendBtn');
    if (af) af.addEventListener('click', () => {
      markAwaitingFriendshipReturn();
      const r = openFriendGuideLink(config);
      setStatus(r && r.opened ? '加入後請回到這裡按「重新連線」完成好友確認。' : '目前無法開啟加入好友頁面，請聯絡店家。');
      _emitFriendGuideEvent(o.onEvent, 'line_friend_link_clicked', storeId, mode === 'checkout' ? 'friend_checkout_required' : 'friend_entry_required', o.ids);
    });
    const cancelBtn = $('lrfgCancelBtn');
    if (cancelBtn && typeof o.onCancel === 'function') cancelBtn.addEventListener('click', () => o.onCancel());
    return root;
  }

  // 是否處於「可以安全嘗試 authoritative friendship 驗證」的環境。純外部
  // 一般瀏覽器（沒有 liff 物件，或 liff 已載入但既不在 LINE App 內、也沒有
  // 既有登入態）視為不安全環境，走 external-browser fallback。
  function _isSafeLiffEnvironmentForRequiredGate(storeId) {
    try {
      if (!global.liff) return false;
      // R54.4：本店 LIFF 已知初始化失敗時，不論 isInClient()，都不是可驗證環境（見 _requiredGateEnv）。
      if (storeId && _liffKnownUnready(storeId)) return false;
      if (typeof global.liff.isInClient === 'function' && global.liff.isInClient()) return true;
      if (typeof global.liff.isLoggedIn === 'function' && global.liff.isLoggedIn()) return true;
      return false;
    } catch (e) { return false; }
  }

  // 回傳 'friend' / 'non_friend' / 'unknown'。依序：
  //   1) 本地已知 friend=true（不重打 API）
  //   2) Historical Friend Sync（backend 向 LINE Platform 驗證，補齊「早就
  //      是好友但 POS 沒 member」的情況，不需要重新加入／解除封鎖／重新登入）
  //   3) refreshAuthoritativeFriendState（backend member_session current
  //      friend=true ＞ LIFF trusted getFriendship() 訊號）
  // 三步都查不到 true 時，區分「明確 false」與「無法確認（timeout/error）」，
  // 讓 Required Gate 可以顯示不同文案，且絕不把 unknown 當成 non_friend 使用
  // ——两者都保持 Gate，但 unknown 顯示「無法確認」而不是「請加入好友」。
  async function _resolveRequiredFriendStatus(storeId) {
    // H1.4.10 BACKEND-RECONCILIATION：移除原本 `if (knownFriendStatus(storeId)
    // === 'friend') return 'friend';` 這行純本地快取 short-circuit——理由與
    // triggerHistoricalFriendSync() 的修正完全相同（見該函式內註解）：
    // member_session 簽章可能仍有效，但對應的 backend line_members row 可能
    // 已經被刪除，local cache 只能是 UX hint，不能是 Required Gate 的
    // security authority（見需求文件 Section 9）。一律先呼叫
    // triggerHistoricalFriendSync()——它本身已經是「backend reality
    // first」：真正 backend 確認 member_exists && is_friend=true 時才會
    // 用便宜的唯讀查詢直接 short-circuit（不打 LINE API、不會造成輪詢風暴），
    // 否則會繼續往下執行真正的 authoritative LINE Platform 驗證＋補建。
    let histRes = null;
    try { histRes = await triggerHistoricalFriendSync(storeId); } catch (e) {}
    if (histRes && histRes.friend_verified === true) return 'friend';
    try {
      const d = await _refreshAuthoritativeFriendStateDetailed(storeId);
      // R54.4：Required Gate 放行只接受可信來源（後端 /friend-state、已初始化 LIFF 的 getFriendship()）。
      // 只有本機 member_session 快取宣稱 friend（例如後端查詢失敗、或本機值被竄改）→ 視為 unknown，不放行、可重試。
      if (d.state === 'friend' && d.source !== 'session_cache') return 'friend';
      if (d.state === 'non_friend') return 'non_friend';
      return 'unknown';
    } catch (e) { return 'unknown'; }
  }

  // R54.4 iOS 外部瀏覽器 LIFF 備援：非 LIFF 瀏覽器（Safari／Chrome／App 內建瀏覽器，含外部登入後）只接受
  // 「後端可信驗證」的好友結果——/friend-state（後端以簽章 member_session 查 DB）或 Historical Sync
  // （後端以 access token 向 LINE Platform 驗證 client_id 與好友關係）。不採用：本機快取 friend=true、
  // 前端 liff.getFriendship()、單純 isLoggedIn()。查不到時回傳 non_friend／unknown，維持 Gate。
  // LIFF 瀏覽器（isInClient）沿用既有 _resolveRequiredFriendStatus()，行為不變。
  function _isLiffInClient() {
    try { return !!(global.liff && typeof global.liff.isInClient === 'function' && global.liff.isInClient()); } catch (e) { return false; }
  }
  async function _resolveRequiredFriendStatusBackendOnly(storeId) {
    let nonFriend = false;
    try {
      const session = getMemberSession(storeId);
      if (session && session.member_session) {
        const st = await _fetchBackendFriendState(storeId, session.member_session);
        if (st && st.success === true && st.member_exists !== false) {
          if (st.is_friend === true) {
            _updateCachedFriendStatus(storeId, true, st.last_friend_check_at);
            reconcileFriendGuide(storeId, true);
            return 'friend';
          }
          if (st.is_friend === false) { _updateCachedFriendStatus(storeId, false, st.last_friend_check_at); nonFriend = true; }
        }
      }
    } catch (e) { /* 後端查詢失敗 → 不放行 */ }
    try {
      if (isLiffAvailable(storeId) && typeof global.liff.isLoggedIn === 'function' && global.liff.isLoggedIn()) {
        const h = await triggerHistoricalFriendSync(storeId);
        if (h && h.friend_verified === true) { reconcileFriendGuide(storeId, true); return 'friend'; }
        if (h && h.success === true && (h.reason === 'NOT_FRIEND' || h.reason === 'FRIENDSHIP_CONFLICT')) return 'non_friend';
      }
    } catch (e) { /* 不放行 */ }
    return nonFriend ? 'non_friend' : 'unknown';
  }
  function _resolveRequiredFriendStatusForEnv(storeId) {
    return _isLiffInClient() ? _resolveRequiredFriendStatus(storeId) : _resolveRequiredFriendStatusBackendOnly(storeId);
  }

  function _showRequiredFriendModal(mode, storeId, config, ids, onEvent, opts, status, isRe) {
    const isCheckout = mode === 'checkout';
    const gateModeName = isCheckout ? 'friend_checkout_required' : 'friend_entry_required';
    const description = isCheckout
      ? '完成加入官方 LINE 後即可繼續結帳，\n並可接收訂單通知與購物車找回。'
      : '加入官方 LINE 後即可使用 LINE 點餐，\n並可接收訂單通知、優惠與購物車找回。';
    _renderRequiredFriendGateModal({
      title: '加入官方 LINE',
      description,
      primaryText: '加入官方 LINE',
      showCancel: isCheckout && !!(opts && opts.showCancel),
      cancelText: '返回購物車',
    });
    // R54.4：未知（LINE／網路暫時無法回應、逾時）與確定非好友分開說明；兩者都提供「重新確認好友狀態」
    // （使用者主動操作、單一進行中請求），不只把顧客送去已加入的聊天視窗。
    if (status === 'unknown') _setRequiredGateStatus('目前無法確認 LINE 好友狀態（LINE 或網路可能暫時無法回應）。請按「重新確認好友狀態」；若尚未加入，請先加入官方 LINE。');
    else if (status === 'non_friend' && isRe) _setRequiredGateStatus('LINE 目前回傳尚未加入（或仍封鎖）官方帳號。加入後回到這裡按「重新確認好友狀態」。');
    if (!isRe) _emitFriendGuideEvent(onEvent, 'line_friend_guide_view', storeId, gateModeName, ids);
    const addBtn = document.getElementById('lrfgAddFriendBtn');
    const cancelBtn = document.getElementById('lrfgCancelBtn');
    const card = addBtn && addBtn.parentNode;
    if (card) {
      const sec = 'width:100%;padding:10px;border-radius:10px;font-size:14px;margin-bottom:8px;cursor:pointer;box-sizing:border-box;background:#fff';
      // LINE App 內 LIFF 已初始化但尚未登入（取不到 access token）→ 提供使用者主動的 LINE 登入（同一 LIFF、返回本頁）
      let needLogin = false;
      try { needLogin = isLiffAvailable(storeId) && _isLiffInClient() && typeof global.liff.isLoggedIn === 'function' && !global.liff.isLoggedIn(); } catch (e) { needLogin = false; }
      const recheck = document.createElement('button');
      recheck.id = 'lrfgRecheckBtn'; recheck.type = 'button'; recheck.textContent = '重新確認好友狀態';
      recheck.style.cssText = sec + ';border:1px solid #06C755;color:#06C755';
      card.insertBefore(recheck, addBtn.nextSibling);
      recheck.addEventListener('click', () => {
        const g = _activeRequiredFriendGate;
        if (!g || g.storeId !== storeId || g.mode !== mode || typeof g.reevaluate !== 'function') return;
        if (g.checking) return; // 已有查詢進行中：不重複送出
        _setRequiredGateStatus('正在向 LINE 確認好友狀態…');
        g.reevaluate();
      });
      if (needLogin) {
        const lb = document.createElement('button');
        lb.id = 'lrfgLiffLoginBtn'; lb.type = 'button'; lb.textContent = '使用 LINE 登入以確認好友狀態';
        lb.style.cssText = sec + ';border:1px solid #999;color:#333';
        card.insertBefore(lb, recheck.nextSibling);
        let lbBusy = 0;
        lb.addEventListener('click', () => {
          if (lbBusy > Date.now()) return; lbBusy = Date.now() + REQ_ACTION_BUSY_MS;
          _reqGateHookBeforeLogin(storeId, mode);
          _setRequiredGateStatus('正在前往 LINE 登入…');
          Promise.resolve().then(() => loginWithLine(storeId, { gate_stage: gateModeName })).catch(() => { lbBusy = 0; _setRequiredGateStatus('目前無法前往 LINE 登入，請稍後再試。'); });
        });
      }
    }
    if (addBtn) addBtn.addEventListener('click', () => {
      // B5 semantics（與柔性引導一致）：點擊只代表「被導去加好友頁」，絕不
      // 直接 mark friend／關閉 Gate／放行——真正的解鎖只能靠下面
      // attemptRequiredFriendGateResume()（從加好友頁返回時）重新驗證。
      markAwaitingFriendshipReturn();
      openFriendGuideLink(config);
      _emitFriendGuideEvent(onEvent, 'line_friend_link_clicked', storeId, gateModeName, ids);
    });
    if (cancelBtn) cancelBtn.addEventListener('click', () => {
      closeRequiredFriendGate();
      const gate = _activeRequiredFriendGate;
      if (gate) gate.resolve({ ok: false, reason: 'cancelled' });
    });
  }

  // 核心：entry／checkout 共用同一套判斷＋Modal 邏輯，只差 mode 名稱與是否
  // 顯示「返回購物車」。回傳 Promise，只有 friend=true 才會 resolve
  // {ok:true}；使用者按「返回購物車」時 resolve {ok:false, reason:'cancelled'}
  // （呼叫端據此判斷不要進入 checkout stage、不要送 checkout_click）。
  function _requireFriendGateCore(mode, storeId, config, ids, onEvent, opts) {
    return new Promise((resolve) => {
      const wrappedResolve = (result) => { _activeRequiredFriendGate = null; resolve(result); };
      let gateObj = null;
      // R54.4：外部瀏覽器 Modal 中「已登入」時的重新核對也走這裡（isRe=true；只對仍是目前 Gate 的情況生效）。
      const run = async (isRe) => {
        // H1.4.10 BACKEND-RECONCILIATION：原本這裡是
        // `if (knownFriendStatus(storeId) === 'friend') { wrappedResolve({ok:
        // true}); return; }`——這是本輪修正裡最關鍵的一處，因為這是 Required
        // Gate 真正的「放行」決策點。純本地快取（member_session 簽章可能仍
        // 有效，但對應的 backend line_members row 可能已經被刪除）絕對不能
        // 單獨決定 Required Gate 放行，否則就是允許「local cache 自報
        // friend=true」繞過 Required Gate 的安全承諾（見需求文件 Section 9：
        // 「Required Gate 最終放行需要可信 friend truth」）。
        //
        // 改成：一律先呼叫 _resolveRequiredFriendStatus()（本輪已修正為
        // backend-reality-first：真正 backend 確認 member 存在且 friend=true
        // 才會用便宜的唯讀查詢直接判定，否則會執行真正的 authoritative LINE
        // Platform 驗證＋補建），只有這個權威結果是 'friend' 才放行。為了
        // 保留既有「已知好友完全不該看到任何 Gate UI／不送 friend_prompt_shown
        // 事件」的 UX 承諾，這裡把這次判定放在送出 friend_prompt_shown 事件
        // 之前，判定通過就直接放行、不進入下面任何顯示 Modal 的分支。
        // R54.4：非 LIFF 瀏覽器改用 _resolveRequiredFriendStatusBackendOnly()（見該函式）。
        // R54.4：查詢加上逾時（逾時＝unknown，可手動重試；不會無限 loading）。
        const preStatus = await _withTimeout(_resolveRequiredFriendStatusForEnv(storeId), REQ_STATUS_TIMEOUT_MS, 'unknown');
        if (isRe && _activeRequiredFriendGate !== gateObj) return; // 已被新 Gate 取代／已結束：晚到結果不改畫面
        if (preStatus === 'friend') { _clearReqExtAttempt(); _clearReconnect(); if (isRe) closeRequiredFriendGate(); wrappedResolve({ ok: true }); return; }
        if (!isRe) onEvent && onEvent('friend_prompt_shown');
        const env = _requiredGateEnv(storeId);
        if (env === 'liff_init_failed') {
          // R54.4：LINE App 內但本頁 LIFF 初始化失敗——不呼叫任何需要初始化的 SDK 方法，改顯示可復原畫面。
          gateObj = mkGate({ initFailed: true });
          _activeRequiredFriendGate = gateObj;
          _renderLiffInitFailedModal(config, {
            storeId, mode, ids, onEvent, showCancel: !!(opts && opts.showCancel),
            onCancel: () => { closeRequiredFriendGate(); wrappedResolve({ ok: false, reason: 'cancelled' }); },
          });
          return;
        }
        if (env === 'external') {
          gateObj = mkGate({ external: true });
          _renderExternalBrowserRequiredModal(config, {
            storeId, mode, showCancel: !!(opts && opts.showCancel),
            onCancel: () => { closeRequiredFriendGate(); wrappedResolve({ ok: false, reason: 'cancelled' }); },
          });
          _activeRequiredFriendGate = gateObj;
          return;
        }
        _clearReqExtAttempt(); // 已進入可驗證環境（LIFF 瀏覽器或外部已登入）：外部開啟嘗試結束
        _clearReconnect();
        gateObj = mkGate({});
        _activeRequiredFriendGate = gateObj;
        _showRequiredFriendModal(mode, storeId, config, ids, onEvent, opts, preStatus, isRe);
      };
      // R54.4：每個 Gate 物件的重新核對只允許一個進行中（手動「重新確認」、回到前景、外部已登入核對共用）。
      const mkGate = (extra) => {
        const g = Object.assign({ storeId, config, mode, ids, onEvent, resolve: wrappedResolve, checking: null }, extra);
        g.reevaluate = () => {
          if (g.checking) return g.checking;
          g.checking = Promise.resolve().then(() => run(true)).catch(() => {}).then(() => { g.checking = null; });
          return g.checking;
        };
        return g;
      };
      run(false);
    });
  }

  // 進站要求加入官方 LINE（免登入・不可略過）。呼叫端（line-order.html／
  // line-shipping.html bootstrap）沿用既有 requireMemberOnEntry() 的呼叫
  // 慣例（fire-and-forget，不 await），視覺上 Modal 會阻擋整頁互動，直到
  // resolve({ok:true})。
  function requireFriendOnEntryNoLogin(storeId, config, ids, onEvent) {
    return _requireFriendGateCore('entry', storeId, config, ids, onEvent, { showCancel: false });
  }

  // 結帳前要求加入官方 LINE（免登入・不可略過）。呼叫端必須在真正切換到
  // checkout stage／送出 checkout_click「之前」呼叫並 await 這個 Promise，
  // 只有 resolve({ok:true}) 才可以繼續（見 line-order.html／
  // line-shipping.html 的 openCheckoutStep() 修改）。
  function requireFriendBeforeCheckoutNoLogin(storeId, config, ids, onEvent) {
    return _requireFriendGateCore('checkout', storeId, config, ids, onEvent, { showCancel: true });
  }

  // 從加好友頁／解除封鎖頁返回時的自動重新驗證。刻意獨立於既有
  // attemptAutoFriendshipResume()（那支函式服務 login-based
  // showFriendRequiredGate／柔性 Guide，走 recheckFriendship()＝
  // verifyWithBackend()，需要 member_session／liff.login() 流程）——這裡的
  // Required Gate 免登入，重新驗證必須改用 _resolveRequiredFriendStatus()
  // （Historical Sync ＋ refreshAuthoritativeFriendState()），不能共用同一個
  // 函式本體，但沿用同一組 pageshow/visibilitychange/focus 監聽器（見下方
  // 註冊處），不建立第二組 lifecycle listener。
  let _requiredFriendResumeTimer = null;
  let _requiredFriendResumeInFlight = false;
  async function attemptRequiredFriendGateResume() {
    if (document.visibilityState && document.visibilityState !== 'visible') { _cancelReqExtFallbackTimer(); return; }
    const gate = _activeRequiredFriendGate;
    if (!gate) return;
    if (gate.initFailed) {
      // R54.4：初始化失敗畫面回到前景——不自動重新載入／導向，只提示下一步。
      if (isAwaitingFriendshipReturn()) _setRequiredGateStatus('已從加入好友頁返回？請按「重新連線」完成好友確認。');
      return;
    }
    if (gate.external) {
      // R54.4：外部瀏覽器 Modal 回到前景（含 bfcache 返回）——只更新畫面上的備援說明；
      // 不導向、不登入、不把「回來了」當成已開啟 LINE 或已是好友。
      try { if (_reqExtUi && _reqExtUi.storeId === gate.storeId && _reqExtUi.mode === gate.mode) _reqExtUi.showAttemptState('resume'); } catch (e) {}
      return;
    }
    clearTimeout(_requiredFriendResumeTimer);
    _requiredFriendResumeTimer = setTimeout(async () => {
      if (_requiredFriendResumeInFlight) return;
      _requiredFriendResumeInFlight = true;
      try {
        const target = _activeRequiredFriendGate;
        if (!target) return;
        if (target.checking) return; // R54.4：手動「重新確認」進行中，不重複查詢
        _setRequiredGateStatus('正在向 LINE 確認好友狀態…');
        const status = await _withTimeout(_resolveRequiredFriendStatusForEnv(target.storeId), REQ_STATUS_TIMEOUT_MS, 'unknown');
        const stillActive = _activeRequiredFriendGate === target;
        if (!stillActive) return; // 這期間已經被其他路徑 resolve（例如使用者自己重新整理頁面重跑 bootstrap）
        if (status === 'friend') {
          clearAwaitingFriendshipReturn();
          _clearReconnect();
          closeRequiredFriendGate();
          target.resolve({ ok: true });
        } else if (status === 'non_friend') {
          _setRequiredGateStatus('LINE 目前仍回傳尚未加入或仍在封鎖中，請完成加入後再重新確認。');
        } else {
          _setRequiredGateStatus('目前無法確認 LINE 好友狀態，請稍後按「重新確認好友狀態」再試。');
        }
      } finally {
        _requiredFriendResumeInFlight = false;
      }
    }, 500);
  }
  try {
    if (hasDOM && typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', attemptRequiredFriendGateResume);
    }
    if (typeof global.addEventListener === 'function') {
      global.addEventListener('pageshow', attemptRequiredFriendGateResume);
      global.addEventListener('focus', attemptRequiredFriendGateResume);
    }
  } catch (e) { /* 非標準瀏覽器環境，安全略過 */ }

  global.LineMemberGate = {
    // 既有 API（維持相容，勿刪除／勿變更行為）
    initLineMemberGate, isLiffAvailable, loginWithLine, getLineProfile,
    getFriendshipStatus, refreshFriendStatus, openFriendAddPage,
    buildReturnUrl, saveMemberSession, getMemberSession, clearMemberSession,
    showMemberGate, closeMemberGate, verifyWithBackend,
    requireMemberBeforeCheckout, requireMemberOnEntry,
    // fix18-10-hotfix25 新增（需求文件九命名的公開 API）
    getCurrentStoreId, saveLineMemberReturnUrl, getSavedLineMemberReturnUrl,
    clearSavedLineMemberReturnUrl, validateSafeInternalReturnUrl,
    startLineMemberLogin, handleLineMemberLoginCallback,
    getLineMemberSession: getMemberSession, renderLineMemberStatus,
    // fix18-10-hotfix26-B 新增：LINE Friendship Gate
    getClientFriendFlag, recheckFriendship, normalizeServerFriendStatus,
    normalizeRequireFollow, friendRequirementMet, ensureFriendRequirement,
    showFriendRequiredGate,
    // fix18-10-hotfix26-D 新增：供「LINE 設定診斷中心」重用，不重複寫一套 SDK 載入邏輯
    loadLiffSdk,
    // fix18-10-hotfix26-G 新增：ID Token 過期自動恢復 × 加好友返回自動重新確認
    getFreshLineIdToken, recoverLineLoginSession, decodeJwtPayloadSafely,
    markAwaitingFriendshipReturn, clearAwaitingFriendshipReturn, isAwaitingFriendshipReturn,
    // fix18-10-hotfix26-I 新增：Facebook／Instagram 內建瀏覽器環境修復
    detectBrowserEnvironment, detectTrafficSource, buildLiffOpenUrl, openInAndroidChrome,
    getSafeCurrentPageUrl, persistBeforeExternalLogin, readExternalLoginPending,
    clearExternalLoginPending, showExternalBrowserLoginGuide, closeExternalBrowserLoginGuide,
    trackLineEnvironmentEvent,
    // fix18-10-hotfix26-F8-B 新增：Messenger →「到 LINE 完成結帳」
    createLineCheckoutHandoff, copyToClipboard,
    // fix18-10-hotfix29-B 新增（需求文件十一，僅供 Node 測試環境使用）：
    // Response Normalize／Timeout／Retry／錯誤碼顯示 helper。
    normalizeHandoffResponse, fetchWithTimeout, handoffErrorCodeToDisplay,
    classifyHandoffDeviceBrowser, setHandoffDebugEnabled, shouldRetryHandoff,
    // H1.4.10 新增：LIFF 內被動辨識會員（不呼叫 liff.login()）
    tryPassiveLiffIdentification,
    // H1.4.10 Phase 2 新增：friend_entry／friend_checkout 免登入加好友引導
    maybeShowFriendEntryGuide, maybeShowFriendCheckoutGuide,
    closeFriendGuideModal, hasSeenFriendGuide, knownFriendStatus, openFriendGuideLink,
    // H1.4.10 HISTORICAL-FRIEND-FIRST-TOUCH 新增
    triggerHistoricalFriendSync,
    // H1.4.10 hotfix30-FRIEND-SECRET-UX 新增：Friend Guide race condition 修正
    // （Authoritative Priority／Modal Reconciliation，供頁面與測試共用）。
    refreshAuthoritativeFriendState, reconcileFriendGuide,
    // H1.4.10 hotfix30-B5-R5.4-FRIEND-LIVE 新增：TASK 4 真機診斷（只讀，
    // 不含任何 token／原始 LINE userId）、TASK 2 backend authoritative
    // refresh 內部 helper（供頁面／測試直接檢查，不改變既有公開行為）。
    getFriendDiagnosticSnapshot, _fetchBackendFriendState, _updateCachedFriendStatus,
    _reportFriendStateConflict,
    // H1.4.10 REQUIRED LINE FRIEND GATE 新增：friend_entry_required／
    // friend_checkout_required（免登入・不可略過）。
    requireFriendOnEntryNoLogin, requireFriendBeforeCheckoutNoLogin,
    closeRequiredFriendGate, attemptRequiredFriendGateResume,
    _resolveRequiredFriendStatus, _isSafeLiffEnvironmentForRequiredGate,
    // R54.4 iOS 外部瀏覽器 LIFF 備援（新增，不改既有 API）
    buildRequiredGateLiffUrl, _resolveRequiredFriendStatusBackendOnly,
    setRequiredGateHooks, // R1
    // R54.4 宅配 LIFF／好友 Gate 復原（新增，不改既有 API）
    getLiffInitInfo,
  };

})(window);
