#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-3-batch-consent-diagnosis.js
// R54.4／MBV2-HF1-C6.3 延伸：「有效登記 1 人／4 份、已同意 0、排除未同意通知 1」的同意查核（同一份腳本先跑未修改 R1，再跑候選）
//
// 以真實顧客頁（line-order.html，真實 Chrome＋LIFF SDK 替身）操作，攔截實際送出的 API 請求內容，再讀資料庫核對同意與登記週期；
// 後台「登記明細與預覽」走正式 API。全部為 G 類（既有規格；兩版都必須相同）。
// 層級：[UI] 真實瀏覽器操作顧客頁；[NET] 攔截到的實際請求本文；[API] 正式路由；[DB] 暫存資料庫檔；[FX] 只用於「匯入後待重新確認」這種無法由顧客頁產生的資料
// 環境變數：BSSC_RESULT_FILE（結果 JSON）、BSSC_SHOTS（截圖輸出目錄，可省略）
'use strict';
const fs = require('fs');
const path = require('path');
const B = require('./lib/bss-common').make('bssc');
const { H, STORE, U, sleep, adm, pub, q, calls, waitFor, env, RealDate } = B;
const { META, EVID, ok, step } = require('./lib/bss-common').cases(H);
let chromium = null; try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }

const PA = 951, PB = 952, PC = 953, PD = 954, PE = 955, PF = 956;
const PRODUCTS = [[701, '測試招牌飯', 0, 'available'], [PA, '同意查核A', 1, 'paused', { quota: 50 }], [PB, '同意查核B', 2, 'paused', { quota: 50 }], [PC, '同意查核C', 3, 'paused', { quota: 50 }],
  [PD, '同意查核D', 4, 'paused', { quota: 50 }], [PE, '同意查核E', 5, 'paused', { quota: 50 }], [PF, '同意查核F', 6, 'paused', { quota: 50 }]];
const FAKE_LIFF = `window.liff={init:async()=>{},ready:Promise.resolve(),isLoggedIn:()=>true,isInClient:()=>true,
  getIDToken:()=>'fake.id.token',getAccessToken:()=>'fake-access-token',getProfile:async()=>({userId:'Ufakeprofile',displayName:'Fake'}),
  getFriendship:async()=>({friendFlag:true}),requestFriendship:async()=>({}),login:()=>{},logout:()=>{},openWindow:()=>{},
  getOS:()=>'web',getLanguage:()=>'zh-TW',getContext:()=>({}),isApiAvailable:()=>true};`;
const SKEY = 'line_member_session_store_001';
const SHOTS = process.env.BSSC_SHOTS || '';

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.3 延伸 補貨通知同意查核（真實顧客頁） ══════════');
  console.log('受測程式：' + H.ROOT);
  const dir = H.tmpDir('bssc'); const dbf = path.join(dir, 'pos.db');
  let browser = null;
  try {
    if (!chromium) throw new Error('playwright 不可用');
    await B.seedDb(dbf, { products: PRODUCTS, members: 30, settings: { restock_notify_enabled: '1', line_member_gate_enabled: '1', line_member_gate_mode: 'checkout' } });
    await B.start(H.ROOT, dbf);
    browser = await chromium.launch(B.C45.launchOpts());
    const setPD = (b) => adm('PATCH', '/api/product-demand-admin/settings', b);
    const consents = async (u, pid) => q('SELECT status, reconfirm_required, consent_source, consent_text_version, request_uuid FROM product_demand_consents WHERE line_user_id=? AND product_id=? ORDER BY id', [u, pid]);
    const reqs = async (u, pid) => q('SELECT request_uuid, status, cycle_no, desired_qty FROM product_demand_requests WHERE line_user_id=? AND product_id=? ORDER BY id', [u, pid]);
    const day = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
    const adminPreview = async (pid) => { const r = await adm('POST', '/api/product-demand-admin/restock/preview', { product_id: pid, fulfillment_mode: 'takeout', supply_date: day() }); return r.json && r.json.data; };
    const adminDetail = async (pid) => { const r = await adm('GET', `/api/product-demand-admin/products/${pid}`); return r.json && r.json.data; };
    // 真實顧客頁：會員工作階段放在 localStorage（與 LINE 登入後相同的保存格式），開啟商品的補貨登記表單
    async function openSheet(u, pid) {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 860 } });
      await ctx.addInitScript(([sk, sv]) => { if (!sessionStorage.getItem('__seeded')) { localStorage.setItem(sk, sv); sessionStorage.setItem('__seeded', '1'); } },
        // 草稿 2：expires_at 由瀏覽器以真實時鐘判斷，必須用真實時間（受測服務與本程序的時鐘已平移到台北 10:30；草稿 1 在真實時間晚於 10:30 時判為已過期）
        [SKEY, JSON.stringify({ member_session: B.S(u), display_name: '測試會員', is_friend: true, expires_at: RealDate.now() + 3600e3 })]);
      const page = await ctx.newPage();
      const posts = [];
      await page.route('https://static.line-scdn.net/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: FAKE_LIFF }));
      page.on('request', (r) => { if (r.method() === 'POST' && /\/api\/product-demand\/(register|subscribe|revoke-consent|consent\/revoke|revoke)/.test(r.url())) { let b = null; try { b = JSON.parse(r.postData() || '{}'); } catch {} if (b) delete b.member_session; posts.push({ url: r.url().replace(/^.*\/api/, '/api').split('?')[0], body: b }); } });
      const errors = []; page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(`${env.base}/line-order.html?store_id=${STORE}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector(`#dr-${pid} button.demand-btn`, { timeout: 15000 });
      await sleep(400);
      await page.click(`#dr-${pid} button.demand-btn`);
      await page.waitForSelector('#dmSubmit, #dmSubscribe', { timeout: 10000 });
      await sleep(400);
      return { ctx, page, posts, errors };
    }
    const ui = (page) => page.evaluate(() => ({
      checkbox: !!document.getElementById('dmConsent'), checked: !!(document.getElementById('dmConsent') || {}).checked,
      consentText: (document.querySelector('label.dm-consent span') || {}).textContent || '',
      promise: (document.getElementById('dmRegisterPromise') || {}).textContent || '', subscribed: !!document.getElementById('dmSubscribed'),
      subscribeBtn: (document.getElementById('dmSubscribe') || {}).textContent || '', submit: (document.getElementById('dmSubmit') || {}).textContent || '',
      revoke: !!document.getElementById('dmRevoke'),
    }));
    const submitAndWait = async (s, sel = '#dmSubmit') => { const n = s.posts.length; await s.page.click(sel); await waitFor(async () => s.posts.length > n, 6000); await sleep(1200); };
    const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name), fullPage: false }); } };

    // ═══════════════ C1：opt_in —— 顧客勾選同意 ═══════════════
    await step('C1', 'G', async (E) => {
      const u = U(1);
      const s = await openSheet(u, PA);
      const v0 = await ui(s.page);
      await s.page.check('#dmConsent'); await submitAndWait(s);
      const c = await consents(u, PA); const r = await reqs(u, PA);
      E.ui = v0; E.post = s.posts[0]; E.db = { c, r };
      await shot(s.page, 'consent_optin_checked.png');
      await s.ctx.close();
      ok(v0.checkbox && !v0.checked && s.posts[0] && s.posts[0].body.notify_consent === true && s.posts[0].body.consent_mode === 'opt_in' && s.posts[0].body.consent_text_version === 'restock-notify-c4-v1'
        && r.length === 1 && c.length === 1 && c[0].status === 'granted' && c[0].consent_source === 'customer_checkbox' && c[0].request_uuid === r[0].request_uuid,
      'C1 [UI][NET][DB] 自行勾選（opt_in）：表單顯示預設未勾選的同意文案；勾選後送出 notify_consent=true、consent_mode=opt_in、文案版本；資料庫建立綁定本次登記週期的 granted', 'G', JSON.stringify(E));
    });
    // ═══════════════ C2：opt_in —— 未勾選 ═══════════════
    await step('C2', 'G', async (E) => {
      const u = U(2);
      const s = await openSheet(u, PA);
      await s.page.click('#dmPlus').catch(() => {}); await s.page.click('#dmPlus').catch(() => {}); await s.page.click('#dmPlus').catch(() => {});
      await submitAndWait(s);
      const c = await consents(u, PA); const r = await reqs(u, PA);
      E.post = s.posts[0]; E.db = { c, r };
      await s.ctx.close();
      const pv = await adminPreview(PA);
      E.preview = pv && pv.stats;
      ok(s.posts[0] && !('notify_consent' in s.posts[0].body) && r.length === 1 && c.length === 0, 'C2a [UI][NET][DB] 未勾選：送出的請求沒有 notify_consent，資料庫沒有任何同意紀錄（有登記≠已同意）', 'G', JSON.stringify({ post: E.post, db: E.db }));
      ok(pv && pv.stats && pv.stats.exclusions && Number(pv.stats.exclusions.no_consent) >= 1, 'C2b [API] 後台預覽把此登記列為「未同意通知」排除', 'G', JSON.stringify(E.preview));
    });
    // ═══════════════ C3：register_subscribe —— 通知可用、正確揭露並送出 ═══════════════
    await step('C3', 'G', async (E) => {
      const u = U(3);
      const st = await setPD({ subscribe_mode: 'register_subscribe' });
      const s = await openSheet(u, PB);
      const v0 = await ui(s.page);
      await shot(s.page, 'consent_register_subscribe.png');
      await submitAndWait(s);
      const c = await consents(u, PB); const r = await reqs(u, PB);
      E.mode = st.json && st.json.data && st.json.data.subscribe_mode; E.ui = v0; E.post = s.posts[0]; E.db = { c, r };
      await s.ctx.close();
      ok(E.mode === 'register_subscribe' && v0.promise && /登記並通知我/.test(v0.submit) && !v0.checkbox && s.posts[0] && s.posts[0].body.notify_consent === true && s.posts[0].body.consent_action === 'register_subscribe' && s.posts[0].body.consent_mode === 'register_subscribe'
        && c.length === 1 && c[0].status === 'granted' && c[0].consent_source === 'register_submit' && c[0].request_uuid === r[0].request_uuid,
      'C3 [UI][NET][DB] 登記即訂閱：表單揭露「送出即訂閱」並以「登記並通知我」送出（consent_action=register_subscribe）；資料庫建立綁定本週期的 granted（register_submit）', 'G', JSON.stringify(E));
    });
    // ═══════════════ C4：register_subscribe —— 通知不可用時登記（截圖情境的可重現原因之一） ═══════════════
    await step('C4', 'G', async (E) => {
      const u = U(4);
      await setPD({ notify_enabled: false });
      const s = await openSheet(u, PC);
      const v0 = await ui(s.page);
      await shot(s.page, 'consent_notify_unavailable.png');
      for (let i = 0; i < 3; i++) await s.page.click('#dmPlus').catch(() => {});
      await submitAndWait(s);
      await s.ctx.close();
      const c0 = await consents(u, PC); const r = await reqs(u, PC);
      await setPD({ notify_enabled: true }); // 之後才打開總開關：不會替既有登記補同意
      const c1 = await consents(u, PC);
      const det = await adminDetail(PC); const pv = await adminPreview(PC);
      const row = det && (det.rows || []).find((x) => x.status === 'active' && Number(x.desired_qty) === 4);
      E.ui = v0; E.post = s.posts[0]; E.db = { r, c0, c1 }; E.detail = det && { active_users: det.active_users, total_qty: det.total_qty, row: row && { qty: row.desired_qty, consent: row.notify_consent } }; E.preview = pv && pv.stats;
      ok(!v0.checkbox && !v0.promise && s.posts[0] && !('notify_consent' in s.posts[0].body) && r.length === 1 && r[0].desired_qty === 4 && c0.length === 0 && c1.length === 0,
        'C4a [UI][NET][DB] 總開關關閉時登記（4 份）：顧客頁不顯示任何訂閱說明、不送同意；之後打開總開關也不會替這筆登記補寫同意', 'G', JSON.stringify({ ui: v0, post: E.post, db: E.db }));
      ok(row && row.notify_consent === 'none' && det.active_users === 1 && det.total_qty === 4 && pv && pv.stats && pv.stats.active_users === 1 && pv.stats.total_qty === 4
        && pv.stats.consented_users === 0 && pv.stats.eligible_count === 0 && Number(pv.stats.exclusions.no_consent) === 1,
        'C4b [API] 後台登記明細：1 人／4 份、通知同意「—」；預覽：符合資格 0、排除「未同意通知」1（與截圖二相同的組合）', 'G', JSON.stringify({ detail: E.detail, preview: E.preview }));
    });
    // ═══════════════ C5：既有未訂閱登記 —— 顧客明確按「訂閱通知」 ═══════════════
    await step('C5', 'G', async (E) => {
      const u = U(4); // 接續 C4 的登記（register_subscribe、通知已可用）
      const s = await openSheet(u, PC);
      const v0 = await ui(s.page);
      await shot(s.page, 'consent_existing_subscribe_button.png');
      await submitAndWait(s, '#dmSubscribe');
      await s.ctx.close();
      const c = await consents(u, PC); const r = await reqs(u, PC);
      const pv = await adminPreview(PC);
      E.ui = v0; E.post = s.posts[0]; E.db = { c, r }; E.preview = pv && pv.stats;
      ok(/訂閱/.test(v0.subscribeBtn) && s.posts[0] && /subscribe/.test(s.posts[0].url) && s.posts[0].body.request_uuid === r[0].request_uuid && c.length === 1 && c[0].status === 'granted' && c[0].consent_source === 'customer_subscribe' && c[0].request_uuid === r[0].request_uuid
        && pv && Number(pv.stats.exclusions.no_consent || 0) === 0,
      'C5 [UI][NET][DB][API] 既有未訂閱登記：顯示「訂閱通知」按鈕；按下後只新增本週期同意（customer_subscribe），預覽不再排除', 'G', JSON.stringify(E));
    });
    // ═══════════════ C6：已撤回 ═══════════════
    await step('C6', 'G', async (E) => {
      const u = U(1); // C1 已同意 A
      const s = await openSheet(u, PA);
      const v0 = await ui(s.page);
      s.page.on('dialog', (d) => d.accept().catch(() => {}));
      if (v0.revoke) await submitAndWait(s, '#dmRevoke');
      await sleep(800);
      await s.ctx.close();
      const c = await consents(u, PA); const pv = await adminPreview(PA);
      E.ui = v0; E.post = s.posts.slice(-1)[0]; E.c = c; E.preview = pv && pv.stats;
      ok(v0.subscribed && v0.revoke && c.slice(-1)[0].status === 'revoked' && pv && Number(pv.stats.exclusions.consent_revoked) >= 1,
        'C6 [UI][DB][API] 顧客撤回：同意改為 revoked，後台預覽列為「已撤回同意」（不會被當成同意）', 'G', JSON.stringify(E));
    });
    // ═══════════════ C7：搬家後待重新確認（[FX] 匯入資料無法由顧客頁產生） ═══════════════
    await step('C7', 'G', async (E) => {
      const u = U(7);
      const s = await openSheet(u, PD); await submitAndWait(s); await s.ctx.close(); // register_subscribe 新登記 → granted
      await B.stop();
      { const db = await H.openDbFile(dbf); db.run("UPDATE product_demand_consents SET reconfirm_required=1, consent_source='import' WHERE line_user_id=? AND product_id=?", [u, PD]); H.saveDbFile(db, dbf); db.close(); }
      await B.start(H.ROOT, dbf);
      const pv = await adminPreview(PD);
      const s2 = await openSheet(u, PD); const v = await ui(s2.page); await s2.ctx.close();
      E.preview = pv && pv.stats; E.ui = v;
      ok(pv && Number(pv.stats.exclusions.consent_reconfirm_required) === 1 && /重新訂閱|訂閱/.test(v.subscribeBtn),
        'C7 [FX][API][UI] 匯入後需重新確認的同意：預覽列為「同意需重新確認」，顧客頁顯示「重新訂閱」按鈕；不會被當成已同意', 'G', JSON.stringify(E));
    });
    // ═══════════════ C8：舊週期／新週期；切換訂閱方式不追改舊同意 ═══════════════
    await step('C8', 'G', async (E) => {
      const u = U(8);
      await setPD({ subscribe_mode: 'opt_in' });
      const s = await openSheet(u, PE); await s.page.check('#dmConsent'); await submitAndWait(s); await s.ctx.close();
      const c1 = await consents(u, PE);
      await setPD({ subscribe_mode: 'register_subscribe' }); await setPD({ subscribe_mode: 'opt_in' });
      const c2 = await consents(u, PE);
      await pub('POST', '/api/product-demand/cancel', { member_session: B.S(u), product_id: PE });
      const s2 = await openSheet(u, PE); await submitAndWait(s2); await s2.ctx.close(); // 新週期、未勾選
      const c3 = await consents(u, PE); const r = await reqs(u, PE);
      const pv = await adminPreview(PE);
      E.c1 = c1; E.c2 = c2; E.c3 = c3; E.r = r; E.preview = pv && pv.stats;
      ok(JSON.stringify(c1) === JSON.stringify(c2), 'C8a [API][DB] 後台切換訂閱方式（opt_in → 登記即訂閱 → opt_in）：既有同意紀錄完全不變', 'G', JSON.stringify({ c1, c2 }));
      const newCycle = r.slice(-1)[0];
      ok(r.length === 2 && newCycle.cycle_no === 2 && !c3.some((c) => c.request_uuid === newCycle.request_uuid && c.status === 'granted') && c3.some((c) => c.request_uuid === r[0].request_uuid && c.status !== 'granted')
        && pv && Number(pv.stats.exclusions.no_consent) >= 1,
      'C8b [UI][DB][API] 取消後重新登記（新週期、未勾選）：舊週期同意不沿用到新週期，預覽列為「未同意通知」', 'G', JSON.stringify({ r, c3, preview: E.preview }));
    });
    // ═══════════════ C9：沒有真正恢復事件就不推播（正常→正常） ═══════════════
    await step('C9', 'G', async (E) => {
      const u = U(9);
      await adm('PATCH', '/api/product-demand-admin/restock/auto', { enabled: true });
      await adm('PATCH', `/api/product-demand-admin/restock/auto/products/${PF}`, { enabled: true });
      const s = await openSheet(u, PF); await s.page.check('#dmConsent'); await submitAndWait(s); await s.ctx.close();
      await adm('PATCH', `/api/products/${PF}/line-status`, { sale_status: 'available' }); await sleep(1500);
      const n1 = calls(u).length;
      await adm('PATCH', `/api/products/${PF}/line-status`, { sale_status: 'available' }); // 重複儲存正常販售
      await adm('PATCH', '/api/product-demand-admin/restock/auto', { enabled: false }); await adm('PATCH', '/api/product-demand-admin/restock/auto', { enabled: true }); // 重新開啟＝新基線
      await sleep(1500);
      const ev = await q('SELECT status FROM restock_auto_events WHERE product_id=?', [PF]);
      E.calls = [n1, calls(u).length]; E.ev = ev;
      ok(n1 === 1 && calls(u).length === 1 && ev.length === 1, 'C9 [API][DB][TX] 暫停→正常（已同意）推播 1 則；之後重複儲存正常販售、重新開啟自動通知（新基線）都不會建立新事件或補發', 'G', JSON.stringify(E));
    });
    ok(B.mf.real() === 0, 'C10 [TX] 真實 LINE 呼叫 0', 'G', JSON.stringify({ real: B.mf.real() }));
  } catch (e) {
    H.fail('腳本例外', String(e && e.stack || e));
  } finally {
    try { if (browser) await browser.close(); } catch {}
    await B.stop();
  }
  const s = H.summary();
  const out = { script: path.basename(__filename), root: H.ROOT, pass: s.passCount, fail: s.failCount, results: s.results, cases: META, evidence: EVID, real_line_calls: B.mf.real() };
  if (process.env.BSSC_RESULT_FILE) fs.writeFileSync(process.env.BSSC_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${s.passCount} 通過／${s.failCount} 失敗`);
  process.exit(s.failCount ? 1 : 0);
})();
