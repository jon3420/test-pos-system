#!/usr/bin/env node
// scripts/smoke-r54-4-mbv2-hf1-c6-3-batch-sale-status-ui.js
// R54.4／MBV2-HF1-C6.3 延伸：後台「LINE 商品管理 → 今日販售管理」批次販售狀態區塊 —— 真實瀏覽器驗收（同一份腳本先跑未修改 R1，再跑候選）
//   N＝本輪新增（未修改 R1 沒有此區塊，失敗為預期差異）；G＝既有單品 LINE 設定與既有批次按鈕（兩版都必須通過）。
// 層級：[UI] 真實 Chrome 操作後台頁；[NET] 攔截／延遲／中斷實際請求；[DB] 暫存資料庫檔；[API] 正式路由
// 環境變數：BSSU_RESULT_FILE（結果 JSON）、BSSU_SHOTS（截圖輸出目錄）
'use strict';
const fs = require('fs');
const path = require('path');
const B = require('./lib/bss-common').make('bssu');
const { H, STORE, U, sleep, adm, pub, q, calls, waitFor, env, RealDate } = B;
const { META, EVID, ok, step } = require('./lib/bss-common').cases(H);
let chromium = null; try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }
const SHOTS = process.env.BSSU_SHOTS || H.tmpDir('bssu-shots');

const PA = 971, PB = 972, PC = 973, PD = 974, PE = 975, PF = 976, PG = 977;
const PRODUCTS = [[701, '測試招牌飯', 0, 'available'], [PA, '介面測試A', 1, 'paused', { quota: 50 }], [PB, '介面測試B', 2, 'paused', { quota: 50 }], [PC, '介面測試C', 3, 'paused', { quota: 50 }],
  [PD, '介面測試D', 4, 'paused', { quota: 50 }], [PE, '介面測試E', 5, 'paused', { quota: 50 }], [PF, '介面測試F', 6, 'paused', { quota: 50 }], [PG, '介面測試G', 7, 'paused', { quota: 50 }]];

(async () => {
  console.log('══════════ R54.4／MBV2-HF1-C6.3 延伸 批次販售狀態 後台介面驗收 ══════════');
  console.log('受測程式：' + H.ROOT + '　截圖：' + SHOTS);
  fs.mkdirSync(SHOTS, { recursive: true });
  const dir = H.tmpDir('bssu'); const dbf = path.join(dir, 'pos.db');
  let browser = null;
  try {
    if (!chromium) throw new Error('playwright 不可用');
    await B.seedDb(dbf, { products: PRODUCTS, members: 20, settings: { restock_notify_enabled: '1' } });
    await B.start(H.ROOT, dbf);
    await adm('PATCH', '/api/product-demand-admin/restock/auto', { enabled: true });
    await adm('PATCH', '/api/product-demand-admin/restock/auto/merge', { enabled: true });
    for (const p of [PA, PB, PE]) await adm('PATCH', `/api/product-demand-admin/restock/auto/products/${p}`, { enabled: true });
    // E：有效登記 4 份但未同意通知（截圖情境）
    await pub('POST', '/api/product-demand/register', { member_session: B.S(U(5)), product_id: PE, desired_qty: 4, fulfillment_pref: 'takeout' });
    await B.reg(U(1), PA); await B.reg(U(1), PB);
    const statusOf = async (ids) => Object.fromEntries((await q(`SELECT id, sale_status FROM products WHERE id IN (${ids.map(() => '?').join(',')})`, ids)).map((r) => [r.id, r.sale_status]));
    browser = await chromium.launch(B.C45.launchOpts());
    async function openAdmin(viewport) {
      const ctx = await browser.newContext({ viewport: viewport || { width: 1440, height: 1000 } });
      await ctx.addInitScript(([t]) => { if (!sessionStorage.getItem('__seeded')) { localStorage.setItem('pos_store_token', t); localStorage.setItem('pos_store_info', JSON.stringify({ store_id: 'store_001', store_name: '測試店' })); sessionStorage.setItem('__seeded', '1'); } }, [env.tok]);
      const page = await ctx.newPage();
      const errors = []; page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(env.base + '/');
      await page.waitForFunction(() => typeof window.showPage === 'function' && typeof window.lpmSwitchTab === 'function', null, { timeout: 15000 });
      await page.evaluate(() => { window.__toasts = []; const o = window.showToast; window.showToast = function (m, t) { window.__toasts.push(String(m)); return o.apply(this, arguments); }; });
      await page.evaluate(() => showPage('line_products'));
      await page.waitForSelector(`#lpm-row-${PA}`, { timeout: 15000 });
      await sleep(600);
      return { ctx, page, errors };
    }
    const check = async (page, ids) => { for (const id of ids) await page.check(`#lpm-row-${id} .lpm-chk`); };
    const shot = async (page, name, sel) => { const p = path.join(SHOTS, name); if (sel) await page.locator(sel).screenshot({ path: p }); else await page.screenshot({ path: p }); return p; };
    const hasBlock = async (page) => page.evaluate(() => !!document.getElementById('lpm-bss'));

    // ═══════════════ G0：既有單品 LINE 設定（四種販售狀態）與既有批次按鈕 ═══════════════
    await step('G0', 'G', async (E) => {
      const { ctx, page } = await openAdmin();
      const btns = await page.evaluate(() => [...document.querySelectorAll('#lpm-today-controls button')].map((b) => b.textContent.trim()));
      await page.evaluate((id) => openLineSettingsModal(id), PG); await page.waitForSelector('#lineSaleStatus', { state: 'visible', timeout: 8000 }); await sleep(500);
      const opts = await page.evaluate(() => [...document.querySelectorAll('#lineSaleStatus option')].map((o) => o.value));
      await shot(page, 'single_item_line_settings_preserved.png');
      await page.selectOption('#lineSaleStatus', 'sold_out_indefinitely');
      await page.evaluate(() => saveLineSettings()); await sleep(1200);
      const st = (await statusOf([PG]))[PG];
      E.btns = btns; E.opts = opts; E.st = st;
      ok(['只更新份數', '只更新快售完門檻', '只更新充足門檻', '只更新販售時段', '⟳ 重置已售', '✅ 開啟 LINE 販售', '❌ 關閉 LINE 販售', '只啟用份數管理', '只停用份數管理'].every((t) => btns.includes(t))
        && JSON.stringify(opts) === JSON.stringify(['available', 'sold_out_today', 'paused', 'sold_out_indefinitely']) && st === 'sold_out_indefinitely',
      'G0 [UI][DB] 既有批次份數／門檻／時段／LINE 販售／份數管理按鈕保留；單品 LINE 設定四種販售狀態可照常儲存', 'G', JSON.stringify(E));
      await adm('PATCH', `/api/products/${PG}/line-status`, { sale_status: 'paused' });
      await ctx.close();
    });

    // ═══════════════ U1：新區塊、選取數量、三種通知方式；合併關閉時受限 ═══════════════
    await step('U1', 'N', async (E) => {
      const { ctx, page, errors } = await openAdmin();
      E.block = await hasBlock(page);
      await check(page, [PA, PB]);
      const info = await page.evaluate(() => ({
        count: (document.getElementById('lpm-bss-count') || {}).textContent, statuses: [...document.querySelectorAll('input[name="lpm-bss-status"]')].map((r) => [r.value, r.checked]),
        modes: [...document.querySelectorAll('input[name="lpm-bss-mode"]')].map((r) => [r.value, r.checked, r.disabled]), apply: !!document.getElementById('lpm-bss-apply'),
      }));
      await shot(page, 'batch_status_block.png', '#lpm-batch-panel');
      E.info = info;
      ok(E.block && /本次選取 2 項/.test(info.count) && info.statuses.map((x) => x[0]).join() === 'available,sold_out_today,paused,sold_out_indefinitely' && info.statuses.every((x) => !x[1])
        && info.modes.map((x) => x[0]).join() === 'inherit,batch_merge,per_item' && info.modes[0][1] && info.modes.every((x) => !x[2]) && info.apply && !errors.length,
      'U1a [UI] 今日販售管理新增「批次販售狀態」：顯示本次選取數量、四種互斥狀態（預設不選）、三種本次通知方式（預設沿用）與確認按鈕', 'N', JSON.stringify(E));
      await adm('PATCH', '/api/product-demand-admin/restock/auto/merge', { enabled: false });
      await page.evaluate(() => loadLineProductsPage()); await sleep(1200);
      const lim = await page.evaluate(() => ({ merge: document.querySelector('input[name="lpm-bss-mode"][value="batch_merge"]')?.disabled, hint: document.getElementById('lpm-bss-hint')?.textContent }));
      await shot(page, 'batch_status_merge_restricted.png', '#lpm-batch-panel');
      E.lim = lim;
      ok(lim.merge === true && /合併/.test(lim.hint || ''), 'U1b [UI] 全店合併關閉時「本批次合併通知」停用並提示先開啟（不默默改成逐品）', 'N', JSON.stringify(lim));
      await adm('PATCH', '/api/product-demand-admin/restock/auto/merge', { enabled: true });
      await ctx.close();
    });

    // ═══════════════ U2：沒有勾選／沒有選狀態不可提交；取消不變 ═══════════════
    await step('U2', 'N', async (E) => {
      const { ctx, page } = await openAdmin();
      if (!(await hasBlock(page))) throw new Error('沒有批次販售狀態區塊');
      const reqs = []; page.on('request', (r) => { if (/batch-sale-status/.test(r.url())) reqs.push(r.url()); });
      await page.click('#lpm-bss-apply'); await sleep(300);
      await check(page, [PA]); await page.click('#lpm-bss-apply'); await sleep(300);
      const t = await page.evaluate(() => window.__toasts.slice());
      await page.check('input[name="lpm-bss-status"][value="available"]');
      await page.click('#lpm-bss-apply'); await page.waitForSelector('#lpm-bss-confirm', { timeout: 8000 });
      await page.click('#lpm-bss-cancel'); await sleep(400);
      const st = await statusOf([PA]);
      E.toasts = t; E.reqs = reqs.length; E.st = st;
      ok(t.length >= 2 && /勾選/.test(t[0]) && /狀態/.test(t[1]) && reqs.length === 1 && st[PA] === 'paused',
        'U2 [UI][NET][DB] 未勾選或未選狀態：不送出；開啟確認後按取消：只呼叫預覽、商品不變', 'N', JSON.stringify(E));
      await ctx.close();
    });

    // ═══════════════ U3：確認視窗 → 套用 → 結果分項；未同意通知的實際排除原因 ═══════════════
    await step('U3', 'N', async (E) => {
      const { ctx, page } = await openAdmin();
      if (!(await hasBlock(page))) throw new Error('沒有批次販售狀態區塊');
      await check(page, [PA, PB, PE, PD]);
      await page.check('input[name="lpm-bss-status"][value="available"]');
      await page.check('input[name="lpm-bss-mode"][value="batch_merge"]');
      await page.click('#lpm-bss-apply'); await page.waitForSelector('#lpm-bss-confirm', { timeout: 8000 });
      const cf = await page.evaluate(() => ({ n: document.getElementById('lpm-bss-n')?.textContent, mode: document.getElementById('lpm-bss-mode-label')?.textContent,
        rows: [...document.querySelectorAll('#lpm-bss-list tbody tr')].map((tr) => tr.textContent.replace(/\s+/g, ' ').trim()) }));
      await shot(page, 'batch_status_confirm_dialog.png', '#lpm-bss-box');
      await page.click('#lpm-bss-confirm');
      await page.waitForSelector('#lpm-bss-result', { timeout: 8000 });
      await page.waitForSelector('#lpm-bss-events li', { timeout: 10000 }).catch(() => {});
      await waitFor(async () => page.evaluate(() => !/處理中/.test(document.getElementById('lpm-bss-events')?.textContent || 'x')), 10000);
      const res = await page.evaluate(() => ({ applied: document.getElementById('lpm-bss-r-applied')?.textContent, pending: document.getElementById('lpm-bss-r-pending')?.textContent,
        none: document.getElementById('lpm-bss-r-none')?.textContent, events: document.getElementById('lpm-bss-events')?.textContent, toasts: window.__toasts.slice() }));
      await shot(page, 'batch_status_result_no_consent_reason.png', '#lpm-bss-box');
      const st = await statusOf([PA, PB, PE, PD, PC]);
      E.cf = cf; E.res = res; E.st = st;
      ok(cf.n === '4' && /本批次合併通知/.test(cf.mode) && cf.rows.length === 4 && cf.rows.some((r) => /介面測試A.*暫停販售 → 正常販售/.test(r)),
        'U3a [UI] 確認視窗列出商品名稱／數量、原狀態→新狀態與本次通知方式', 'N', JSON.stringify(cf));
      ok(['available'].every((x) => st[PA] === x && st[PB] === x && st[PE] === x && st[PD] === x) && st[PC] === 'paused' && /狀態已套用（4）/.test(res.applied) && /待處理通知（3）/.test(res.pending) && /介面測試D.*未參與/.test(res.none),
        'U3b [UI][DB] 套用後分開呈現「狀態已套用」「待處理通知」「未排定通知／原因」；未勾選商品不變', 'N', JSON.stringify({ st, res }));
      ok(/介面測試E/.test(res.events) && /未同意通知 1/.test(res.events), 'U3c [UI][API] 結果以後端實際事件狀態顯示 E 被「未同意通知」排除（不是假成功）', 'N', JSON.stringify(res.events));
      await page.click('#lpm-bss-done'); await ctx.close();
      for (const p of [PA, PB, PE, PD]) await adm('PATCH', `/api/products/${p}/line-status`, { sale_status: 'paused' });
    });

    // ═══════════════ U4：確認後衝突 → 重新確認 ═══════════════
    await step('U4', 'N', async (E) => {
      const { ctx, page } = await openAdmin();
      if (!(await hasBlock(page))) throw new Error('沒有批次販售狀態區塊');
      await check(page, [PC, PD]);
      await page.check('input[name="lpm-bss-status"][value="sold_out_today"]');
      await page.click('#lpm-bss-apply'); await page.waitForSelector('#lpm-bss-confirm', { timeout: 8000 });
      await adm('PATCH', `/api/products/${PD}/line-status`, { sale_status: 'sold_out_indefinitely' }); // 他人修改
      await page.click('#lpm-bss-confirm'); await page.waitForSelector('#lpm-bss-reconfirm', { timeout: 8000 });
      const msg = await page.evaluate(() => document.getElementById('lpm-bss-conflict')?.textContent);
      const st1 = await statusOf([PC, PD]);
      await page.click('#lpm-bss-reconfirm'); await page.waitForSelector('#lpm-bss-confirm', { timeout: 8000 });
      const rows = await page.evaluate(() => [...document.querySelectorAll('#lpm-bss-list tbody tr')].map((tr) => tr.textContent.replace(/\s+/g, ' ').trim()));
      await page.click('#lpm-bss-confirm'); await page.waitForSelector('#lpm-bss-result', { timeout: 8000 });
      const st2 = await statusOf([PC, PD]);
      E.msg = msg; E.st1 = st1; E.rows = rows; E.st2 = st2;
      ok(/介面測試D/.test(msg || '') && st1[PC] === 'paused' && st1[PD] === 'sold_out_indefinitely' && rows.some((r) => /介面測試D.*長期下架 → 今日完售/.test(r)) && st2[PC] === 'sold_out_today' && st2[PD] === 'sold_out_today',
        'U4 [UI][DB] 確認後他人修改商品：提交回報衝突且整批不寫入；重新確認顯示最新原狀態後才套用', 'N', JSON.stringify(E));
      await ctx.close();
      for (const p of [PC, PD]) await adm('PATCH', `/api/products/${p}/line-status`, { sale_status: 'paused' });
    });

    // ═══════════════ U5：延遲的舊回應不污染重開後的畫面（成功回應／換店） ═══════════════
    await step('U5', 'N', async (E) => {
      const { ctx, page } = await openAdmin();
      if (!(await hasBlock(page))) throw new Error('沒有批次販售狀態區塊');
      let held = null;
      await page.route('**/api/products/batch-sale-status', async (route) => { if (route.request().method() === 'POST' && !held) { const resp = await route.fetch(); held = { route, resp }; return; } route.continue(); });
      await check(page, [PC]);
      await page.check('input[name="lpm-bss-status"][value="sold_out_indefinitely"]');
      await page.click('#lpm-bss-apply'); await page.waitForSelector('#lpm-bss-confirm', { timeout: 8000 });
      await page.click('#lpm-bss-confirm');
      await waitFor(async () => !!held, 8000);
      // 伺服器已處理，回應被扣住；使用者關閉視窗並重新勾選另一個操作
      await page.evaluate(() => lpmBssClose());
      await page.evaluate(() => { document.querySelectorAll('.lpm-chk').forEach((c) => { c.checked = false; }); lpmUpdateCount(); });
      await check(page, [PF]);
      await page.check('input[name="lpm-bss-status"][value="sold_out_today"]');
      await page.click('#lpm-bss-apply'); await page.waitForSelector('#lpm-bss-confirm', { timeout: 8000 });
      const toastsBefore = await page.evaluate(() => window.__toasts.length);
      await held.route.fulfill({ response: held.resp }); await sleep(1200);
      const after = await page.evaluate(() => ({ confirm: !!document.getElementById('lpm-bss-confirm'), result: !!document.getElementById('lpm-bss-result'),
        rows: [...document.querySelectorAll('#lpm-bss-list tbody tr')].map((tr) => tr.textContent.replace(/\s+/g, ' ').trim()), checked: [...document.querySelectorAll('.lpm-chk:checked')].map((c) => Number(c.dataset.id)), toasts: window.__toasts.slice() }));
      E.after = after; E.newToasts = after.toasts.length - toastsBefore;
      ok(after.confirm && !after.result && after.rows.length === 1 && /介面測試F/.test(after.rows[0]) && JSON.stringify(after.checked) === JSON.stringify([PF]) && E.newToasts === 0,
        'U5a [UI][NET] 舊的成功回應晚到：不顯示在重新開啟的確認視窗、不提示成功、不清除新的勾選', 'N', JSON.stringify(E));
      await page.evaluate(() => lpmBssClose());
      // 預覽回應延遲期間換店 → 舊回應丟棄（不顯示他店的清單）
      await page.unroute('**/api/products/batch-sale-status');
      let heldPv = null;
      await page.route('**/api/products/batch-sale-status/preview', async (route) => { if (!heldPv) { const resp = await route.fetch(); heldPv = { route, resp }; return; } route.continue(); });
      await page.click('#lpm-bss-apply'); await waitFor(async () => !!heldPv, 8000);
      await page.evaluate(() => { window.currentStore = Object.assign({}, window.currentStore || {}, { store_id: 'store_002' }); });
      await heldPv.route.fulfill({ response: heldPv.resp }); await sleep(800);
      const sw = await page.evaluate(() => ({ confirm: !!document.getElementById('lpm-bss-confirm'), list: !!document.getElementById('lpm-bss-list') }));
      E.switch = sw;
      ok(!sw.confirm && !sw.list, 'U5b [UI][NET] 預覽回應晚到但已換店：舊回應不寫入新店畫面（不出現確認清單）', 'N', JSON.stringify(sw));
      const st = await statusOf([PC, PF]);
      E.st = st;
      ok(st[PC] === 'sold_out_indefinitely' && st[PF] === 'paused', 'U5c [DB] 丟棄回應不等於撤回：第一個操作已在伺服器完成（C 暫停→長期下架）照實保留；未確認的第二個操作沒有寫入', 'N', JSON.stringify(st));
      await adm('PATCH', `/api/products/${PC}/line-status`, { sale_status: 'paused' });
      await ctx.close();
    });

    // ═══════════════ U6：成功但回應遺失 → 重試（同一操作識別）只取回第一次結果 ═══════════════
    await step('U6', 'N', async (E) => {
      const { ctx, page } = await openAdmin();
      if (!(await hasBlock(page))) throw new Error('沒有批次販售狀態區塊');
      let n = 0; const keys = [];
      await page.route('**/api/products/batch-sale-status', async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        n++; try { keys.push(JSON.parse(route.request().postData()).op_key); } catch {}
        if (n === 1) { await route.fetch(); return route.abort('failed'); } // 伺服器已處理，回應遺失
        return route.continue();
      });
      await check(page, [PD]);
      await page.check('input[name="lpm-bss-status"][value="sold_out_today"]');
      await page.click('#lpm-bss-apply'); await page.waitForSelector('#lpm-bss-confirm', { timeout: 8000 });
      await page.click('#lpm-bss-confirm'); await page.waitForSelector('#lpm-bss-retry', { timeout: 8000 });
      const unk = await page.evaluate(() => document.getElementById('lpm-bss-unknown')?.textContent);
      await page.click('#lpm-bss-retry'); await page.waitForSelector('#lpm-bss-result', { timeout: 8000 });
      const title = await page.evaluate(() => document.getElementById('lpm-bss-title')?.textContent);
      const ops = await q('SELECT op_key FROM restock_batch_ops WHERE op_key=?', [keys[0] || '']);
      E.unk = unk; E.title = title; E.keys = keys; E.ops = ops.length; E.st = (await statusOf([PD]))[PD];
      ok(/重試/.test(unk || '') && keys.length === 2 && keys[0] === keys[1] && ops.length === 1 && /先前已完成/.test(title || '') && E.st === 'sold_out_today',
        'U6 [UI][NET][DB] 套用成功但回應遺失：畫面顯示「結果未確認」，重試沿用同一操作識別，只取回第一次結果（操作紀錄 1 筆）', 'N', JSON.stringify(E));
      await ctx.close();
    });

    // ═══════════════ U7：較窄畫面可換行、看得到按鈕與確認內容 ═══════════════
    await step('U7', 'N', async (E) => {
      const { ctx, page } = await openAdmin({ width: 390, height: 860 });
      if (!(await hasBlock(page))) throw new Error('沒有批次販售狀態區塊');
      await page.evaluate(() => document.getElementById('lpm-bss').scrollIntoView());
      const box = await page.evaluate(() => { const b = document.getElementById('lpm-bss-apply').getBoundingClientRect(); const blk = document.getElementById('lpm-bss').getBoundingClientRect(); return { btnRight: b.right, btnW: b.width, vw: window.innerWidth, blkW: blk.width, blkH: blk.height }; });
      await shot(page, 'batch_status_block_narrow.png', '#lpm-bss');
      await check(page, [PA]); await page.check('input[name="lpm-bss-status"][value="paused"]');
      await page.click('#lpm-bss-apply'); await page.waitForSelector('#lpm-bss-confirm', { timeout: 8000 });
      const m = await page.evaluate(() => { const b = document.getElementById('lpm-bss-box').getBoundingClientRect(); const c = document.getElementById('lpm-bss-confirm').getBoundingClientRect(); return { boxW: b.width, cRight: c.right, vw: window.innerWidth }; });
      await shot(page, 'batch_status_confirm_narrow.png');
      E.box = box; E.modal = m;
      ok(box.btnW > 0 && box.btnRight <= box.vw + 1 && m.boxW <= m.vw && m.cRight <= m.vw + 1, 'U7 [UI] 390px 寬：區塊換行、確認按鈕與確認視窗都在畫面內', 'N', JSON.stringify(E));
      await page.click('#lpm-bss-cancel'); await ctx.close();
    });
    ok(B.mf.real() === 0, 'U8 [TX] 真實 LINE 呼叫 0', 'G', JSON.stringify({ real: B.mf.real() }));
  } catch (e) {
    H.fail('腳本例外', String(e && e.stack || e));
  } finally {
    try { if (browser) await browser.close(); } catch {}
    await B.stop();
  }
  const s = H.summary();
  const out = { script: path.basename(__filename), root: H.ROOT, pass: s.passCount, fail: s.failCount, results: s.results, cases: META, evidence: EVID, shots: SHOTS, real_line_calls: B.mf.real() };
  if (process.env.BSSU_RESULT_FILE) fs.writeFileSync(process.env.BSSU_RESULT_FILE, JSON.stringify(out, null, 2));
  console.log(`\n結果：${s.passCount} 通過／${s.failCount} 失敗`);
  process.exit(s.failCount ? 1 : 0);
})();
