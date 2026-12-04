#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-2-restock-android-open-timing-optimization-fix.js
// R54.4／MBV2-HF1-C6.2「Android 補貨通知開啟耗時分析與加速」（ALR5）—— 新驗收（同一份腳本、同一組業務斷言，先跑未修改 ALR4，再跑候選版）
// 標籤：[N] 本輪缺口（以基準實測決定）；[G] 既有行為保護；[DG] 診斷（計時欄位，不是業務缺口）；[V] 版本檢查。
// 測試層級：本機 Chrome（Playwright）實際載入「LIFF 一次導向網址 → SDK 替身二次導向 → 最終頁」或直接載入最終頁；
//   [ST] 頁面狀態／sessionStorage；[REQ] 瀏覽器送出的 /api/product-demand/track/open；[DB] 測試資料庫 restock_notify_clicks（含會員歸屬）；
//   [EV] 瀏覽器送出的 view_cart；[INIT] 每份文件的 liff.init 次數；[NET] 每份文件的讀取次數。
// 受控邊界（只控制這些，見 lib/alr5-open-timing.js）：LINE SDK 替身與其延遲／失敗、LINE 平台相關後端（verify、friend-state、
//   authoritative-friend-sync）替身、其他 /api/* 的延遲、暫停（hold）與失敗回應、Recovery 還原 API 的替身回應、
//   生命週期事件（pagehide／pageshow／visibilitychange）、以頁面既有購物車函式模擬同裝置的購物車變動、受控寫入較新的開啟紀錄。
//   不替換分流、去重、取消、會員防護、開啟紀錄、openCartSheet／openMyDemandsSheet 等待測函式。
// 未做真機 LINE／Android／iPhone；不呼叫真實 LINE／LINE Pay／Sandbox。
// 環境變數：R602_EXPECT_VER（R54.4-C6.2-ALR4｜R54.4-C6.2-ALR5）、R602_RESULT_FILE、R602_STEP（只跑符合的案例）
'use strict';
const fs = require('fs');
const RealDate = Date;
const TP = (h, m) => { const now = RealDate.now(); const tp = new Date(now + 8 * 3600e3); const cur = tp.getUTCHours() * 3600e3 + tp.getUTCMinutes() * 60e3 + tp.getUTCSeconds() * 1e3 + tp.getUTCMilliseconds(); return String(h * 3600e3 + m * 60e3 - cur); };
if (process.env.C4_CLOCK_OFFSET_MS === undefined) process.env.C4_CLOCK_OFFSET_MS = TP(11, 0);
require('./lib/c4-test-clock');
const T = require('./lib/alr5-open-timing');
const { H } = require('./lib/c45-common');
let chromium = null; try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }
const STEP_RE = process.env.R602_STEP ? new RegExp(process.env.R602_STEP) : null;
const EXPECT_VER = process.env.R602_EXPECT_VER || '';
const ok = (cond, name, cls, detail) => H.assert(!!cond, `${name} [${cls}]`, typeof detail === 'string' ? detail : JSON.stringify(detail));
async function step(name, cls, fn) { if (STEP_RE && !STEP_RE.test(name)) return; try { await fn(); } catch (e) { H.assert(false, `${name} [${cls}]（例外）`, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ERRS = []; const DGS = {};
const FAST = Object.assign({}, T.PROFILES.fast);

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.2 ALR5 Android 補貨通知開啟耗時與加速 驗收 ══════════');
  console.log('受測程式：' + H.ROOT + '；預期版本 ' + (EXPECT_VER || '（未指定）'));
  if (!chromium) { ok(false, 'BR0 瀏覽器工具不可用（未授權或未安裝），不得以其他方式替代', 'G'); }
  const envs = {};
  const browser = chromium ? await chromium.launch(require('./lib/c45-common').launchOpts()) : null;
  const getEnv = async (k) => {
    if (envs[k]) return envs[k];
    const settings = k === 'entry' ? { line_member_gate_enabled: '1', line_member_gate_mode: 'entry' } : (k === 'checkout' ? { line_member_gate_enabled: '1', line_member_gate_mode: 'checkout' } : {});
    envs[k] = await T.setup({ settings, batches: 60 }); envs[k].un = 1; return envs[k];
  };
  const sessOf = (env, u) => JSON.stringify({ member_session: env.S(u), display_name: '測試會員', is_friend: true, expires_at: RealDate.now() + Number(env.OFF) + 6 * 3600e3 });
  const cartOf = (env, map) => JSON.stringify({ version: 1, store_id: env.STORE, cart: map, order_mode: 'takeout', pickup_date: '', pickup_time: '', cart_created_at: RealDate.now() + Number(env.OFF), cart_updated_at: RealDate.now() + Number(env.OFF) });
  const newUser = async (env, reg = 7) => { const u = env.C45.U(500 + (env.un++) + (env === envs.entry ? 100 : 0) + (env === envs.checkout ? 200 : 0)); if (reg) await env.reg(u, 921, reg); return u; };
  const until = async (fn, ms = 8000) => { const t0 = RealDate.now(); for (;;) { let v = null; try { v = await fn(); } catch (e) { v = null; } if (v) return v; if (RealDate.now() - t0 > ms) return null; await sleep(60); } };
  const hasMark = (h, k, role = 'final') => h.marks.some((m) => m.k === k && (!role || m.role === role));
  const markT = (h, k, role = 'final') => { const m = h.marks.find((x) => x.k === k && (!role || x.role === role)); return m ? Math.round(m.hr - h.t0box.t0) : null; };
  const waitMark = (h, k, ms = 15000, role = 'final') => until(async () => hasMark(h, k, role), ms);
  const ui = (h) => h.page.evaluate(() => { try { const cs = document.getElementById('cartSheet'); const ov = document.getElementById('demandOverlay');
    return { cartOpen: !!(cs && cs.classList.contains('show')), stage: typeof cartUIStage !== 'undefined' ? cartUIStage : '', list: !!(ov && ov.classList.contains('show')), notice: !!document.getElementById('restockCartNotice'),
      qty: Object.fromEntries(Object.entries(cart).map(([k, v]) => [k, v.qty])), pin: Number(((document.querySelector('.dm-restock-pin') || {}).dataset || {}).pid || 0), rows: document.querySelectorAll('#dmList .dm-list-item').length,
      login: !!document.getElementById('dmLoginBtn'), note: ((document.getElementById('dmRestockNote') || {}).innerText || '').trim().slice(0, 60), ms: (_currentMemberSession() || '').slice(0, 10),
      stages: (_restockLinkDiag.stages || []).slice(), stop: _restockLinkDiag.stop || '', tm: _restockLinkDiag.tm || null, ver: _restockLinkDiag.ver, early: typeof window.__rlEarly !== 'undefined', mineState: typeof _pdMineState !== 'undefined' ? _pdMineState : '' }; } catch (e) { return { err: String(e) }; } });
  const diagHist = (h, env) => h.page.evaluate((k) => { try { return JSON.parse(localStorage.getItem(k) || '[]'); } catch (e) { return []; } }, 'restock_link_diag_hist_' + env.STORE);
  const done = async (env, h, settle = 800) => { const r = await T.finish(env, h, Object.assign({}, h.o, { waitFor: null, until: () => true, settleMs: settle })); r.clicks = await env.clicksRt(r.rt); r.ui = await ui(h).catch(() => ({})); return r; };
  const opens = (st) => (st || []).filter((x) => /^(cart_open|cart_attach|list_open)$/.test(x)).length;
  const fire = (h, seq) => h.page.evaluate((seq) => { for (const s of seq) {
    if (s === 'vh' || s === 'vv') { window.__visHidden = s === 'vh'; try { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (window.__visHidden ? 'hidden' : 'visible') }); } catch (e) {} document.dispatchEvent(new Event('visibilitychange')); }
    else { const t = s.startsWith('ph') ? 'pagehide' : 'pageshow'; window.dispatchEvent(new PageTransitionEvent(t, { persisted: s.endsWith('1') })); } } }, seq);
  const firstScreen = (h) => h.page.evaluate(() => { // 首屏顯示前送出的讀取次數（同一份文件）
    const vis = (window.__alr5visT != null) ? window.__alr5visT : Infinity;
    const res = performance.getEntriesByType('resource').filter((r) => /\/api\//.test(r.name));
    const c = (re) => res.filter((r) => re.test(r.name) && r.startTime <= vis).length;
    return { shop: c(/\/api\/line-shop/), menu: c(/\/api\/line-menu/), cal: c(/\/api\/settings\/business-calendar/), ref: c(/product-demand\/product-ref/), vis }; });
  const markVisT = async (h) => { const m = h.marks.find((x) => x.k === 'content_visible' && x.role === 'final'); if (m) await h.page.evaluate((t) => { window.__alr5visT = t; }, m.t).catch(() => {}); };
  const collectErrs = (r, tag) => { (r.errs || []).forEach((e) => ERRS.push(tag + ':' + e)); };

  if (browser) {
    try {
      // ═══════════ T1 正常已登入、購物車有通知商品（Gate 未啟用；一次導向 → 最終頁）═══════════
      await step('T1', 'G', async () => {
        const env = await getEnv('off'); const u = await newUser(env);
        const h = await T.start(env, { browser, profile: FAST, sess: sessOf(env, u), cart: cartOf(env, { 921: 4 }) });
        await waitMark(h, 'st_cart_shown'); await markVisT(h); const fsx = await firstScreen(h).catch(() => ({}));
        const r = await done(env, h, 1200); collectErrs(r, 'T1');
        DGS.T1 = { tm: r.ui.tm, hist: await diagHist(h, env) };
        ok(r.ui.cartOpen && r.ui.stage === 'cart' && r.ui.notice && r.ui.qty['921'] === 4 && opens(r.ui.stages) === 1 && r.track.length === 1 && r.track[0].m && r.clicks.length === 1 && !!r.clicks[0].line_user_id
          && r.events.filter((e) => e === 'view_cart').length === 1 && r.initCalls.primary === 1 && r.initCalls.final === 0 && (r.byDoc['primary /api/line-shop'] || 0) === 1 && (r.byDoc['primary /liff/edge/2/sdk.js'] || 0) === 1
          && fsx.shop === 1 && fsx.menu === 1 && fsx.cal === 1 && fsx.ref === 1,
        'T1 [BR][ST][REQ][DB][EV][INIT][NET] 已登入、購物車有通知商品 4 份：一次導向後開購物車摘要 1 次、維持 4 份；開啟請求／點擊（會員）／view_cart 各 1；一次導向頁 liff.init 1、店家設定與 SDK 各讀 1 次；最終頁首屏前店家／菜單／行事曆／商品對照各 1 次', 'G',
        { cart: r.ui.cartOpen, stage: r.ui.stage, qty: r.ui.qty, opens: opens(r.ui.stages), track: r.track, clicks: r.clicks.length, member: r.clicks.map((c) => !!c.line_user_id), vc: r.events.filter((e) => e === 'view_cart').length, init: r.initCalls, byDoc: r.byDoc, first: fsx, e2e: r.e2e });
        await T.closeRun(r);
      });
      // ═══════════ T2 正常未加入（清單、本人資料就緒）═══════════
      await step('T2', 'G', async () => {
        const env = await getEnv('off'); const u = await newUser(env);
        const h = await T.start(env, { browser, profile: FAST, sess: sessOf(env, u), cart: null });
        await waitMark(h, 'st_list_shown');
        const r = await done(env, h, 1200); collectErrs(r, 'T2');
        ok(r.ui.list && r.ui.pin === 921 && r.ui.rows >= 1 && r.ui.mineState === 'ready' && !r.ui.login && !r.ui.cartOpen && opens(r.ui.stages) === 1 && r.ui.stages.includes('list_shown') && r.track.length === 1 && r.clicks.length === 1 && !!r.clicks[0].line_user_id
          && r.events.filter((e) => e === 'view_cart').length === 0,
        'T2 [BR][ST][REQ][DB][EV] 未加入：開「我的補貨登記」並置頂通知商品，本人資料已就緒（list_shown）；點擊 1（會員）；無 view_cart', 'G',
        { list: r.ui.list, pin: r.ui.pin, rows: r.ui.rows, mine: r.ui.mineState, opens: opens(r.ui.stages), clicks: r.clicks.length, track: r.track.length });
        await T.closeRun(r);
      });
      // ═══════════ T3 背景 Gate 後段較慢、必要條件已完成（entry；session 已過期 → 登入返回驗證；歷史好友同步暫停）═══════════
      for (const [tag, dest] of [['T3a', 'cart'], ['T3b', 'list']]) {
        await step(tag, 'N', async () => {
          const env = await getEnv('entry'); const u = await newUser(env);
          const h = await T.start(env, { browser, profile: FAST, url: env.outerUrl, sess: null, cart: dest === 'cart' ? cartOf(env, { 921: 4 }) : null, identifyAs: u, friendKnown: false,
            hold: (p) => p === '/api/line-member/friend-state' || p === '/api/line-member/authoritative-friend-sync' });
          const idOk = await waitMark(h, 'st_member_first_id', 15000);
          const shownMark = dest === 'cart' ? 'st_cart_shown' : 'st_list_shown';
          await waitMark(h, shownMark, 4000);
          const tId = markT(h, 'st_member_first_id'), tShown = markT(h, shownMark);
          const heldFs = h.cur.held.some((x) => /friend-state|authoritative/.test(x.p));
          const before = await ui(h);
          await T.release(env, h); await sleep(400); await T.release(env, h); await sleep(1500);
          const r = await done(env, h, 800); collectErrs(r, tag);
          const gap = (tId != null && tShown != null) ? tShown - tId : null;
          const destOk = dest === 'cart' ? (before.cartOpen && before.stage === 'cart' && before.notice && before.qty['921'] === 4) : (before.list && before.pin === 921 && before.mineState === 'ready');
          ok(!!idOk && heldFs && tShown != null && gap != null && gap <= 1500 && destOk && opens(r.ui.stages) === 1 && r.clicks.length === 1 && !!r.clicks[0].line_user_id && r.track.length >= 1 && r.track.every((x) => x.m),
            `${tag} [BR][ST][REQ][DB] Gate entry、session 過期：會員驗證完成後，${dest === 'cart' ? '購物車摘要' : '本人清單（資料已就緒）'}在 1.5 秒內開啟——不等仍在進行的歷史好友同步；只開 1 次、點擊 1 次且歸屬會員`, 'N',
            { idOk: !!idOk, gap, tId, tShown, heldFriendSync: heldFs, before: { cart: before.cartOpen, stage: before.stage, list: before.list, pin: before.pin, mine: before.mineState }, opens: opens(r.ui.stages), clicks: r.clicks.length, member: r.clicks.map((c) => !!c.line_user_id), track: r.track, tm: r.ui.tm });
          await T.closeRun(r);
        });
      }
      // ═══════════ T4 會員尚未確認：不跳過必要辨識、不誤記匿名 ═══════════
      await step('T4a', 'G', async () => {
        const env = await getEnv('entry'); const u = await newUser(env);
        const h = await T.start(env, { browser, profile: FAST, url: env.outerUrl, sess: null, cart: cartOf(env, { 921: 4 }), identifyAs: u, hold: (p) => p === '/api/line-member/verify' });
        await until(async () => h.cur.held.some((x) => x.p === '/api/line-member/verify'), 15000);
        await sleep(2500);
        const mid = await ui(h);
        await T.release(env, h, (p) => p === '/api/line-member/verify');
        await waitMark(h, 'st_cart_shown', 9000);
        const r = await done(env, h, 1000); collectErrs(r, 'T4a');
        ok(!mid.cartOpen && opens(mid.stages) === 0 && mid.stages.includes('wait_gate') && !mid.ms && r.ui.cartOpen && r.ui.qty['921'] === 4 && opens(r.ui.stages) === 1 && r.clicks.length === 1 && !!r.clicks[0].line_user_id && r.track.every((x) => x.m),
          'T4a [BR][ST][REQ][DB] Gate entry、驗證回應暫停 2.5 秒：期間不開窗、不記錄；驗證完成後開購物車 1 次，點擊歸屬會員（沒有匿名開啟請求）', 'G',
          { mid: { cart: mid.cartOpen, opens: opens(mid.stages), wait: mid.stages.slice(-3), ms: mid.ms }, after: { cart: r.ui.cartOpen, qty: r.ui.qty }, clicks: r.clicks.map((c) => !!c.line_user_id), track: r.track });
        await T.closeRun(r);
      });
      await step('T4b', 'G', async () => {
        // checkout 模式剛完成登入返回自動驗證（Gate 後段會重開結帳）：不提前，維持等整段 Gate（最多 4 秒）
        const env = await getEnv('checkout'); const u = await newUser(env);
        const h = await T.start(env, { browser, profile: FAST, url: env.outerUrl, sess: null, cart: cartOf(env, { 921: 4 }), identifyAs: u, friendKnown: false,
          hold: (p) => p === '/api/line-member/friend-state' || p === '/api/line-member/authoritative-friend-sync' });
        await waitMark(h, 'st_member_first_id', 15000);
        const tId = markT(h, 'st_member_first_id');
        await sleep(2500);
        const mid = await ui(h);
        await until(async () => opens((await ui(h)).stages) > 0 || (await ui(h)).stages.includes('deferred'), 6000);
        const tAct = Math.min(...['st_cart_open', 'st_deferred', 'st_list_open'].map((k) => markT(h, k)).filter((x) => x != null));
        await T.release(env, h); await sleep(400); await T.release(env, h); await sleep(1500);
        const r = await done(env, h, 800); collectErrs(r, 'T4b');
        ok(opens(mid.stages) === 0 && !mid.stages.includes('deferred') && Number.isFinite(tAct) && tId != null && tAct - tId >= 3000 && r.clicks.length <= 1,
          'T4b [BR][ST] checkout 模式＋登入返回自動驗證（Gate 後段會重開結帳）：補貨通知仍等整段會員 Gate（上限 4 秒），不提前接續', 'G',
          { tId, tAct, waited: Number.isFinite(tAct) && tId != null ? tAct - tId : null, mid: opens(mid.stages), final: r.ui.stages.slice(-6), stage: r.ui.stage, clicks: r.clicks.length });
        await T.closeRun(r);
      });
      // ═══════════ T5 SDK／設定回應順序不同、初始化共用 ═══════════
      for (const [tag, o5, desc] of [
        ['T5a', { apiDelay: { '/api/line-shop': 1200 } }, '店家設定慢（1.2 秒）、SDK 快'],
        ['T5b', { sdkDelay: 1500 }, 'SDK 慢（1.5 秒）、店家設定快']]) {
        await step(tag, 'G', async () => {
          const env = await getEnv('off'); const u = await newUser(env);
          const h = await T.start(env, Object.assign({ browser, profile: FAST, sess: sessOf(env, u), cart: cartOf(env, { 921: 4 }) }, o5));
          await waitMark(h, 'st_cart_shown', 15000);
          const r = await done(env, h, 1000); collectErrs(r, tag);
          ok(r.ui.cartOpen && r.ui.qty['921'] === 4 && opens(r.ui.stages) === 1 && r.initCalls.primary === 1 && r.initCalls.final === 0 && (r.byDoc['primary /api/line-shop'] || 0) === 1 && (r.byDoc['primary /liff/edge/2/sdk.js'] || 0) === 1 && r.clicks.length === 1,
            `${tag} [BR][INIT][NET] ${desc}：一次導向頁店家設定、SDK 各只讀 1 次、liff.init 1 次；導向後開購物車 1 次`, 'G',
            { init: r.initCalls, byDoc: r.byDoc, opens: opens(r.ui.stages), clicks: r.clicks.length, e2e: r.e2e });
          await T.closeRun(r);
        });
      }
      await step('T5c', 'G', async () => {
        const env = await getEnv('off'); const u = await newUser(env);
        const h = await T.start(env, { browser, profile: FAST, sess: sessOf(env, u), cart: cartOf(env, { 921: 4 }), sdkAbort: 1 });
        await until(async () => { const x = await ui(h); return x.cartOpen || (x.stages || []).includes('primary_fallback'); }, 15000);
        await sleep(2500);
        const r = await done(env, h, 600); collectErrs(r, 'T5c');
        ok(r.ui.stages.includes('primary_fallback') && r.ui.cartOpen && r.ui.qty['921'] === 4 && opens(r.ui.stages) === 1 && r.initCalls.primary === 0 && (r.byDoc['primary /liff/edge/2/sdk.js'] || 0) === 1 && r.clicks.length === 1,
          'T5c [BR][INIT][NET] 一次導向頁 SDK 載入失敗：與原本相同改在本頁顯示並開購物車 1 次；SDK 只嘗試 1 次（不另外重試）、liff.init 0 次', 'G',
          { stages: r.ui.stages.slice(0, 8), cart: r.ui.cartOpen, init: r.initCalls, byDoc: r.byDoc, clicks: r.clicks.length });
        await T.closeRun(r);
      });
      await step('T5d', 'G', async () => {
        const env = await getEnv('off'); const u = await newUser(env);
        const h = await T.start(env, { browser, profile: FAST, url: env.outerUrl, sess: sessOf(env, u), cart: cartOf(env, { 921: 4 }), hold: (p) => p === '/api/line-menu' });
        await until(async () => h.cur.held.some((x) => x.p === '/api/line-menu'), 10000);
        await sleep(1500);
        const mid = { vis: hasMark(h, 'content_visible'), ui: await ui(h) };
        await T.release(env, h);
        await waitMark(h, 'st_cart_shown', 10000); await markVisT(h); const fsx = await firstScreen(h).catch(() => ({}));
        const r = await done(env, h, 800); collectErrs(r, 'T5d');
        ok(!mid.vis && opens(mid.ui.stages) === 0 && r.ui.cartOpen && opens(r.ui.stages) === 1 && fsx.shop === 1 && fsx.menu === 1 && fsx.cal === 1 && fsx.ref === 1 && r.clicks.length === 1,
          'T5d [BR][NET] 最終頁菜單回應較慢：首屏與通知都等必要資料齊全後才顯示／開啟；首屏前店家、菜單、行事曆、商品對照各只讀 1 次', 'G',
          { midVisible: mid.vis, midOpens: opens(mid.ui.stages), first: fsx, opens: opens(r.ui.stages) });
        await T.closeRun(r);
      });
      await step('T5e', 'G', async () => {
        const env = await getEnv('entry'); const u = await newUser(env);
        const h = await T.start(env, { browser, profile: FAST, sess: sessOf(env, u), cart: cartOf(env, { 921: 4 }) });
        await waitMark(h, 'st_cart_shown', 15000); await waitMark(h, 'liff_init_done', 5000);
        const r = await done(env, h, 1500); collectErrs(r, 'T5e');
        ok(r.ui.cartOpen && opens(r.ui.stages) === 1 && r.initCalls.primary === 1 && r.initCalls.final === 1 && (r.byDoc['final /liff/edge/2/sdk.js'] || 0) === 1 && (r.byDoc['primary /liff/edge/2/sdk.js'] || 0) === 1 && r.clicks.length === 1,
          'T5e [BR][INIT][NET] Gate entry、已登入：兩份文件各自只初始化 LIFF 1 次、各載入 SDK 1 次；開購物車 1 次', 'G', { init: r.initCalls, byDoc: r.byDoc, opens: opens(r.ui.stages) });
        await T.closeRun(r);
      });
      // ═══════════ T6 真正需要 Recovery：等權威還原完成後才依結果分流 ═══════════
      await step('T6', 'G', async () => {
        const env = await getEnv('off'); const u = await newUser(env);
        const url = (rt) => env.outerUrl(rt) + '&recovery_token=alr5RecoveryTokenTest0001';
        const h = await T.start(env, { browser, profile: FAST, url, sess: sessOf(env, u), cart: cartOf(env, { 911: 1 }),
          fail: (p) => p === '/api/cart-recovery/resolve-target' ? { status: 200, contentType: 'application/json', body: '{"success":false}' } : null,
          hold: (p) => p === '/api/cart-recovery/restore' });
        await until(async () => h.cur.held.some((x) => x.p === '/api/cart-recovery/restore'), 10000);
        await sleep(1500);
        const mid = await ui(h);
        const held = h.cur.held.splice(0);
        for (const x of held) await x.route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, resume_type: 'cart', cart: { items: [{ product_id: 921, qty: 4 }] } }) }).catch(() => {});
        await until(async () => { const x = await ui(h); return opens(x.stages) > 0 ? x : null; }, 8000); await sleep(800);
        const r = await done(env, h, 600); collectErrs(r, 'T6');
        ok(opens(mid.stages) === 0 && mid.stages.includes('wait_restore') && !mid.early && r.ui.cartOpen && r.ui.stage === 'cart' && r.ui.qty['921'] === 4 && r.ui.notice && opens(r.ui.stages) === 1 && r.clicks.length === 1,
          'T6 [BR][ST][DB] Recovery 連結：還原回應暫停期間不開窗（wait_restore）、不使用提前讀取；權威還原套用（通知商品 4 份）後依最新購物車開購物車 1 次', 'G',
          { mid: { opens: opens(mid.stages), st: mid.stages.slice(-3), early: mid.early }, after: { cart: r.ui.cartOpen, stage: r.ui.stage, qty: r.ui.qty, notice: r.ui.notice, st: r.ui.stages.slice(-4) }, clicks: r.clicks.length });
        await T.closeRun(r);
      });
      // ═══════════ T7 商品對照慢、失敗、逾時 ═══════════
      await step('T7a', 'G', async () => {
        const env = await getEnv('off'); const u = await newUser(env);
        const h = await T.start(env, { browser, profile: FAST, url: env.outerUrl, sess: sessOf(env, u), cart: cartOf(env, { 921: 4 }), fail: (p) => p === '/api/product-demand/product-ref' });
        await waitMark(h, 'st_list_open', 10000); await sleep(1500);
        const r = await done(env, h, 600); collectErrs(r, 'T7a');
        ok(r.ui.list && !r.ui.cartOpen && opens(r.ui.stages) === 1 && r.ui.qty['921'] === 4 && (r.ui.stages.includes('dest_list')),
          'T7a [BR][ST] 商品對照失敗：沿用既有規則開清單（不因購物車有該商品而開購物車），份數不變', 'G', { list: r.ui.list, cart: r.ui.cartOpen, st: r.ui.stages.slice(-5), note: r.ui.note, qty: r.ui.qty });
        await T.closeRun(r);
      });
      await step('T7b', 'G', async () => {
        const env = await getEnv('off'); const u = await newUser(env);
        const h = await T.start(env, { browser, profile: FAST, url: env.outerUrl, sess: sessOf(env, u), cart: cartOf(env, { 921: 4 }), apiDelay: { '/api/product-demand/product-ref': 2000 } });
        await waitMark(h, 'st_cart_shown', 12000);
        const r = await done(env, h, 800); collectErrs(r, 'T7b');
        const tVis = markT(h, 'content_visible'), tShown = markT(h, 'st_cart_shown');
        ok(r.ui.cartOpen && r.ui.qty['921'] === 4 && opens(r.ui.stages) === 1 && r.clicks.length === 1,
          'T7b [BR][ST][DB] 商品對照較慢（2 秒）：回應後開購物車 1 次', 'G', { cart: r.ui.cartOpen, tVis, tShown, clicks: r.clicks.length });
        await T.closeRun(r);
      });
      await step('T7c', 'G', async () => {
        const env = await getEnv('off'); const u = await newUser(env);
        const h = await T.start(env, { browser, profile: FAST, url: env.outerUrl, sess: sessOf(env, u), cart: cartOf(env, { 921: 4 }), hold: (p) => p === '/api/product-demand/product-ref' });
        await waitMark(h, 'st_wait_ref', 10000);
        const tW = markT(h, 'st_wait_ref');
        await waitMark(h, 'st_list_open', 9000);
        const tL = markT(h, 'st_list_open');
        const mid = await ui(h);
        await T.release(env, h); await sleep(800);
        const r = await done(env, h, 600); collectErrs(r, 'T7c');
        ok(mid.list && !mid.cartOpen && tW != null && tL != null && tL - tW >= 5800 && opens(r.ui.stages) === 1,
          'T7c [BR][ST] 商品對照逾時：維持 6 秒上限後依既有規則開清單；晚到的回應不再改變畫面', 'G', { waited: tL != null && tW != null ? tL - tW : null, list: mid.list, opens: opens(r.ui.stages) });
        await T.closeRun(r);
      });
      // ═══════════ T8 等待中加入或移除商品 ═══════════
      for (const [tag, start0, act, want] of [['T8a', {}, 'add', 'cart'], ['T8b', { 921: 4 }, 'remove', 'list']]) {
        await step(tag, 'G', async () => {
          const env = await getEnv('off'); const u = await newUser(env);
          const h = await T.start(env, { browser, profile: FAST, url: env.outerUrl, sess: sessOf(env, u), cart: cartOf(env, start0), hold: (p) => p === '/api/product-demand/product-ref' });
          await waitMark(h, 'st_wait_ref', 10000);
          await h.page.evaluate((act) => { if (act === 'add') { cart['921'] = { product: allProducts.find((p) => p.id == 921), qty: 4 }; } else { delete cart['921']; } updateBar(); persistCart(); }, act);
          await sleep(300); await T.release(env, h);
          await until(async () => opens((await ui(h)).stages) > 0, 8000); await sleep(1200);
          const r = await done(env, h, 600); collectErrs(r, tag);
          const good = want === 'cart' ? (r.ui.cartOpen && r.ui.stage === 'cart' && r.ui.qty['921'] === 4) : (r.ui.list && !r.ui.cartOpen && !r.ui.qty['921']);
          ok(good && opens(r.ui.stages) === 1 && r.clicks.length === 1, `${tag} [BR][ST][DB] 等待中${act === 'add' ? '加入' : '移除'}通知商品：依最新購物車開${want === 'cart' ? '購物車' : '清單'} 1 次`, 'G',
            { cart: r.ui.cartOpen, list: r.ui.list, qty: r.ui.qty, opens: opens(r.ui.stages), clicks: r.clicks.length });
          await T.closeRun(r);
        });
      }
      // ═══════════ T9 等待中取消、換會員、被取代：舊結果不開窗、不寫紀錄、不計數 ═══════════
      const OKEY = (env) => 'restock_link_opened_' + env.STORE;
      for (const [tag, kind, desc] of [['T9a', 'member', '換會員（A→B）'], ['T9b', 'supersede', '同一分頁較新的開啟紀錄（被取代）'], ['T9c', 'cancel', '顧客自行開關清單（取消）']]) {
        await step(tag, 'G', async () => {
          const env = await getEnv('off'); const u = await newUser(env); const u2 = await newUser(env, 0);
          const h = await T.start(env, { browser, profile: FAST, url: env.outerUrl, sess: sessOf(env, u), cart: cartOf(env, { 921: 4 }), hold: (p) => p === '/api/product-demand/product-ref' });
          await waitMark(h, 'st_wait_ref', 10000);
          if (kind === 'member') await h.page.evaluate(([k, v]) => localStorage.setItem(k, v), ['line_member_session_' + env.STORE, sessOf(env, u2)]);
          if (kind === 'supersede') await h.page.evaluate(([k]) => { const o = JSON.parse(sessionStorage.getItem(k) || 'null') || {}; sessionStorage.setItem(k, JSON.stringify({ k: o.k, at: Date.now(), st: 'pending', a: 'newerattempt0000000000000000000x', cf: 'f2:00000000000000aa' })); }, [OKEY(env)]);
          if (kind === 'cancel') { await h.page.evaluate(() => { openMyDemandsSheet(); }); await sleep(500); await h.page.evaluate(() => { try { closeDemandSheet(); } catch (e) { document.getElementById('dmClose') && document.getElementById('dmClose').click(); } }); }
          await sleep(300);
          const before = await ui(h);
          await T.release(env, h); await sleep(2500);
          const r = await done(env, h, 400); collectErrs(r, tag);
          ok(opens(r.ui.stages) === 0 && !(r.ui.cartOpen && r.ui.notice) && r.clicks.length === 0 && r.track.length === 0 && /^(member_changed|superseded|cancelled)$/.test(r.ui.stop || ''),
            `${tag} [BR][ST][REQ][DB] 等待商品對照期間${desc}：之後不開窗、不送開啟請求、不計數`, 'G', { stop: r.ui.stop, opens: opens(r.ui.stages), clicks: r.clicks.length, track: r.track.length, st: r.ui.stages.slice(-4), beforeSt: before.stages.slice(-2) });
          await T.closeRun(r);
        });
      }
      await step('T9d', 'G', async () => {
        // 會員身分剛確定（A）、Gate 後段仍在進行時換成 B：不替 B 開啟、不計數（ALR5 提前接續的路徑也套用原本的會員防護）
        const env = await getEnv('entry'); const u = await newUser(env); const u2 = await newUser(env, 0);
        const h = await T.start(env, { browser, profile: FAST, url: env.outerUrl, sess: null, cart: cartOf(env, { 921: 4 }), identifyAs: u, friendKnown: false,
          hold: (p) => p === '/api/line-member/friend-state' || p === '/api/line-member/authoritative-friend-sync' || p === '/api/product-demand/product-ref' });
        await waitMark(h, 'st_member_first_id', 15000);
        await sleep(200);
        await h.page.evaluate(([k, v]) => localStorage.setItem(k, v), ['line_member_session_' + env.STORE, sessOf(env, u2)]);
        await sleep(300); await T.release(env, h); await sleep(400); await T.release(env, h);
        await until(async () => ((await ui(h)).stages || []).some((x) => /^stop_/.test(x)), 10000); await sleep(1500);
        const r = await done(env, h, 400); collectErrs(r, 'T9d');
        ok(opens(r.ui.stages) === 0 && r.clicks.length === 0 && r.ui.stop === 'member_changed',
          'T9d [BR][ST][DB] Gate entry：會員辨識為 A 後、Gate 後段與商品對照仍在進行時換成 B → 不開窗、不計數（member_changed）', 'G', { stop: r.ui.stop, opens: opens(r.ui.stages), clicks: r.clicks.length, st: r.ui.stages.slice(-5) });
        await T.closeRun(r);
      });
      // ═══════════ T10 離頁與恢復：有效操作只接續一次 ═══════════
      await step('T10', 'G', async () => {
        const env = await getEnv('entry'); const u = await newUser(env);
        const h = await T.start(env, { browser, profile: FAST, url: env.outerUrl, sess: null, cart: cartOf(env, { 921: 4 }), identifyAs: u, hold: (p) => p === '/api/line-member/verify' });
        await until(async () => h.cur.held.some((x) => x.p === '/api/line-member/verify'), 15000);
        await fire(h, ['vh', 'ph1']);
        await T.release(env, h, (p) => p === '/api/line-member/verify');
        await sleep(2500);
        const mid = await ui(h);
        await fire(h, ['vv', 'ps1']);
        await until(async () => opens((await ui(h)).stages) > 0, 8000); await sleep(2000);
        await fire(h, ['vh', 'ph1']); await sleep(200); await fire(h, ['vv', 'ps1']); await sleep(1500);
        const r = await done(env, h, 400); collectErrs(r, 'T10');
        DGS.T10 = r.ui.tm;
        ok(opens(mid.stages) === 0 && mid.stages.some((x) => /^suspend_/.test(x)) && r.ui.cartOpen && opens(r.ui.stages) === 1 && r.clicks.length === 1 && !!r.clicks[0].line_user_id,
          'T10 [BR][ST][DB] 會員等待中離頁（pagehide＋不可見）：驗證完成也暫停不開；恢復後接續開購物車 1 次；之後再離頁／恢復不重開', 'G',
          { mid: { opens: opens(mid.stages), st: mid.stages.slice(-3) }, opens: opens(r.ui.stages), clicks: r.clicks.length });
        await T.closeRun(r);
      });
      // ═══════════ T11 舊控制及提示容器重用 ═══════════
      await step('T11', 'G', async () => {
        const env = await getEnv('off'); const u = await newUser(env);
        const h = await T.start(env, { browser, profile: FAST, url: env.outerUrl, sess: sessOf(env, u), cart: cartOf(env, { 921: 4 }), hold: (p) => p === '/api/product-demand/product-ref' });
        await waitMark(h, 'st_wait_ref', 10000);
        await h.page.evaluate(() => { openCartSheet(); }); await sleep(400); await h.page.evaluate(() => { closeSheet('cartSheet'); }); await sleep(300);
        await T.release(env, h);
        const has = await until(async () => h.page.evaluate(() => !!document.getElementById('restockOpenListBtn')), 9000);
        const res = await h.page.evaluate(() => { const b = document.getElementById('restockOpenListBtn'); const on = b && b.onclick; const x = b && b.parentNode && b.parentNode.lastElementChild; const xon = x && x.onclick;
          const el0 = document.getElementById('restockNotice'); _restockNotice('較新的提示（測試）'); const same = el0 === document.getElementById('restockNotice');
          if (on) on.call(b); if (xon) xon.call(x);
          const el = document.getElementById('restockNotice'); return { same, kept: !!el && el === el0, text: ((document.getElementById('restockNoticeText') || {}).textContent || '') }; });
        await sleep(1500);
        const r = await done(env, h, 400); collectErrs(r, 'T11');
        ok(!!has && res.same && res.kept && res.text === '較新的提示（測試）' && opens(r.ui.stages) === 0 && r.clicks.length === 0,
          'T11 [BR][DOM][DB] 延後入口：提示容器被較新提示重用後，觸發保留的舊「查看」與舊「✕」→ 較新提示保留、不開窗、不計數', 'G', { has: !!has, res, opens: opens(r.ui.stages), clicks: r.clicks.length });
        await T.closeRun(r);
      });
      // ═══════════ 診斷與版本 ═══════════
      await step('DG1', 'DG', async () => {
        const h = (DGS.T1 && DGS.T1.hist) || [];
        const fin = h.filter((x) => x.role === 'page').slice(-1)[0] || {}; const pri = h.filter((x) => x.role === 'liff_primary').slice(-1)[0] || {};
        const names = (rec) => (rec.tm || []).map((x) => String(x).split(':')[0]);
        const need = ['vis', 'dl_start', 'dest', 'open', 'shown', 'first', 'w_ref'];
        ok(need.every((k) => names(fin).includes(k)) && /re=\d+ sc=\d+ di=\d+/.test(fin.nv || '') && ['shop', 'sdk', 'liffinit'].every((k) => names(pri).includes(k)),
          'DG1 [DG] 診斷紀錄含階段計時：最終頁（首屏、通知開始、目的地、開始顯示、已就緒、商品對照、文件載入摘要），一次導向頁（店家設定、SDK、liff.init）', 'DG',
          { final: fin.tm || null, nv: fin.nv || null, primary: pri.tm || null });
      });
      await step('DG2', 'DG', async () => {
        const h = (DGS.T1 && DGS.T1.hist) || [];
        const txt = JSON.stringify(h);
        const bad = [/https?:\/\//, /product_ref=/, /00000000-0000-4000-8000-/, /alr5Track/, /eyJ/, /member_session/, /code=/, /access_token|id_token/i].filter((re) => re.test(txt)).map(String);
        ok(h.length > 0 && bad.length === 0, 'DG2 [DG] 診斷紀錄不含網址、商品／通知識別、會員憑證、授權碼或權杖', 'G', { n: h.length, bad });
      });
      await step('DG3', 'DG', async () => {
        const env = await getEnv('off');
        const ctx = await browser.newContext(); const page = await ctx.newPage();
        await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
        await page.goto(env.C.s.base + '/api/health');
        await page.evaluate(([k, v]) => localStorage.setItem(k, v), ['restock_link_diag_hist_' + env.STORE, JSON.stringify((DGS.T1 && DGS.T1.hist) || [])]);
        await page.goto(env.C.s.base + '/line-order.html?store_id=' + env.STORE + '&restock_diag=1', { waitUntil: 'domcontentloaded' });
        const t = await until(async () => page.evaluate(() => (document.getElementById('restockDiagText') || {}).textContent || ''), 8000) || '';
        ok(/版本 R54\.4-C6\.2-ALR5/.test(t) && /計時 /.test(t) && /文件 rs=/.test(t) && /不含 LINE 開啟視窗前/.test(t), 'DG3 [DG] 診斷檢視（restock_diag=1）顯示版本 ALR5、文件載入摘要與計時行，並註明計時範圍', 'DG', t.slice(0, 600));
        await ctx.close();
      });
      await step('VER', 'V', async () => {
        const v = (DGS.T1 && DGS.T1.hist || []).map((x) => x.ver);
        ok(!!EXPECT_VER && v.length > 0 && v.every((x) => x === EXPECT_VER), 'VER [DG] 版本檢查：診斷版本為 ' + (EXPECT_VER || '（未指定）'), 'V', { v });
      });
      await step('DG4', 'DG', async () => {
        const tm = DGS.T10 || [];
        ok(tm.some((x) => /^susp_/.test(x)) && tm.some((x) => /^w_gate:/.test(x)), 'DG4 [DG] 離頁暫停與會員等待留下實際耗時（susp_*、w_gate）', 'DG', { tm });
      });
    } catch (e) { H.assert(false, '（群組執行例外）', String(e && e.stack || e).split('\n').slice(0, 5).join(' | ')); }
    ok(ERRS.length === 0, 'BZ [BR] 前台沒有 JavaScript 錯誤（含未處理的 Promise rejection）', 'G', ERRS.slice(0, 8));
    await browser.close();
  }
  let real = 0, unexpected = 0, line = 0;
  for (const env of Object.values(envs)) { try { await env.C.s.stop(); } catch (e) {}
    real += fs.readFileSync(env.LP.real, 'utf8').split('\n').filter(Boolean).length; unexpected += fs.readFileSync(env.LP.unexpected, 'utf8').split('\n').filter(Boolean).length; line += env.C.mf.real(); }
  H.assert(real === 0 && unexpected === 0 && line === 0, 'Z1 [G] 外部呼叫：真實 LINE／LINE Pay／Sandbox 0 次', JSON.stringify({ real, unexpected, line }));
  const sm = H.summary();
  const out = { root: H.ROOT, expect_ver: EXPECT_VER, clock_offset_ms: Number(process.env.C4_CLOCK_OFFSET_MS), pass: sm.passCount, fail: sm.failCount, results: sm.results.map((r) => ({ ok: r.ok, name: r.name, detail: String(r.detail || '').slice(0, 6000) })) };
  if (process.env.R602_RESULT_FILE) fs.writeFileSync(process.env.R602_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${sm.passCount} 通過、${sm.failCount} 失敗`);
  console.log('R602_RESULT ' + JSON.stringify({ pass: sm.passCount, fail: sm.failCount }));
  process.exit(sm.failCount ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
