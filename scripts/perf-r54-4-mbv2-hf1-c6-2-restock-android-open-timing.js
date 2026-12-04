#!/usr/bin/env node
// scripts/perf-r54-4-mbv2-hf1-c6-2-restock-android-open-timing.js
// R54.4／MBV2-HF1-C6.2 ALR5「Android 補貨通知開啟耗時」本機效能比較（同一份腳本、同一組受控延遲，分別在未修改 ALR4 與候選版執行）。
// 這是本機 Chrome（Playwright）＋受控延遲的實驗室結果，不是 Android／iPhone 真機結果。延遲設定見 lib/alr5-open-timing.js PROFILES。
// 情境（每個情境冷啟動 3 次、暖啟動 3 次）：
//   P1 Gate 未啟用、已登入、購物車有通知商品 4 份 → 購物車摘要
//   P2 Gate 未啟用、已登入、未加入 → 我的補貨登記（置頂）
//   P3 Gate entry、session 已過期（LINE 已登入 → 登入返回驗證）、購物車 4 份 → 購物車摘要（歷史好友同步需呼叫 LINE 平台）
//   P4 同 P3、未加入 → 我的補貨登記
// 冷＝新的瀏覽器環境（SDK 未快取、無分頁狀態）；暖＝同一瀏覽器環境內已開過一次後再開（SDK 已快取）。
// 輸出：ALR5_PERF_OUT（JSON）。每次開啟另外核對：開啟目的地、份數不變、開啟請求、資料庫點擊（含會員歸屬）、view_cart、
//       每頁 liff.init 次數、每頁店家設定讀取次數、JS 錯誤。
'use strict';
const fs = require('fs');
const path = require('path');
const RealDate = Date;
const TP = (h, m) => { const now = RealDate.now(); const tp = new Date(now + 8 * 3600e3); const cur = tp.getUTCHours() * 3600e3 + tp.getUTCMinutes() * 60e3 + tp.getUTCSeconds() * 1e3 + tp.getUTCMilliseconds(); return String(h * 3600e3 + m * 60e3 - cur); };
if (process.env.C4_CLOCK_OFFSET_MS === undefined) process.env.C4_CLOCK_OFFSET_MS = TP(11, 0);
require('./lib/c4-test-clock');
const T = require('./lib/alr5-open-timing');
let chromium = null; try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }
const PROFILE = process.env.ALR5_PROFILE || 'lab_android';
const RUNS = Number(process.env.ALR5_RUNS || 3);
const ONLY = process.env.ALR5_ONLY ? new RegExp(process.env.ALR5_ONLY) : null;

(async () => {
  if (!chromium) { console.error('playwright 不可用'); process.exit(2); }
  const out = { profile: PROFILE, prof: T.PROFILES[PROFILE], runs: RUNS, started: new RealDate().toISOString(), scenarios: {} };
  const prof = T.PROFILES[PROFILE];
  const groups = [
    { gate: 'off', settings: {}, sc: [['P1', 'cart', false], ['P2', 'list', false]] },
    { gate: 'entry', settings: { line_member_gate_enabled: '1', line_member_gate_mode: 'entry' }, sc: [['P3', 'cart', true], ['P4', 'list', true]] },
  ];
  for (const g of groups) {
    if (ONLY && !g.sc.some(([id]) => ONLY.test(id))) continue;
    const env = await T.setup({ settings: g.settings });
    const browser = await chromium.launch(env.C45.launchOpts());
    const sessVal = (u) => JSON.stringify({ member_session: env.S(u), display_name: '測試會員', is_friend: true, expires_at: RealDate.now() + Number(env.OFF) + 6 * 3600e3 });
    const cartVal = (map) => JSON.stringify({ version: 1, store_id: env.STORE, cart: map, order_mode: 'takeout', pickup_date: '', pickup_time: '', cart_created_at: RealDate.now() + Number(env.OFF), cart_updated_at: RealDate.now() + Number(env.OFF) });
    let un = g.gate === 'off' ? 1 : 40;
    for (const [id, dest, expired] of g.sc) {
      if (ONLY && !ONLY.test(id)) continue;
      const rows = [];
      for (const mode of ['cold', 'warm']) {
        for (let i = 0; i < RUNS; i++) {
          const u = env.C45.U(un++); await env.reg(u, 921, 7);
          const base = { browser, profile: prof, identifyAs: u, friendKnown: false, waitFor: dest, sess: expired ? null : sessVal(u), cart: dest === 'cart' ? cartVal({ 921: 4 }) : null };
          let ctx = null;
          if (mode === 'warm') { // 同一瀏覽器環境先開一次（不計），再開本次
            const w = await T.openOnce(env, Object.assign({}, base, { settleMs: 300 })); ctx = w.context; await T.closeRun(w, true);
          }
          const r = await T.openOnce(env, Object.assign({}, base, ctx ? { context: ctx, sess: expired ? null : sessVal(u) } : {}));
          const clicks = await env.clicksRt(r.rt);
          const fs1 = r.finalStages; const ps = r.primaryStages;
          const okDest = dest === 'cart' ? (r.state.cart && r.state.notice && r.state.qty && r.state.qty['921'] === 4) : (r.state.list && r.state.pin === 921);
          const row = { id, mode, i: i + 1, rt: r.rt.slice(-6),
            e2e: r.e2e,
            primary: { script_init: ps.primary_text ?? null, liff_init_call: ps.liff_init_call ?? null, liff_init_done: ps.liff_init_done ?? null, replace: ps.primary_replace ?? null,
              wait_before_init: (ps.liff_init_call != null && ps.primary_text != null) ? ps.liff_init_call - ps.primary_text : null },
            final: { content_visible: fs1.content_visible ?? null, open: fs1.st_cart_open ?? fs1.st_list_open ?? null, shown: fs1.st_cart_shown ?? fs1.st_list_shown ?? null, wait_gate: fs1.st_wait_gate ?? null, member_first_id: fs1.st_member_first_id ?? null,
              visible_to_shown: (fs1.content_visible != null && (fs1.st_cart_shown ?? fs1.st_list_shown) != null) ? (fs1.st_cart_shown ?? fs1.st_list_shown) - fs1.content_visible : null },
            diagTm: r.state.diagTm || null, ver: r.state.ver,
            check: { dest_ok: !!okDest, track_requests: r.track.length, track_with_member: r.track.filter((x) => x.m).length, db_clicks: clicks.length, db_member: clicks.filter((c) => !!c.line_user_id).length,
              view_cart: r.events.filter((e) => e === 'view_cart').length, init_primary: r.initCalls.primary, init_final: r.initCalls.final,
              shop_primary: r.byDoc['primary /api/line-shop'] || 0, shop_final: r.byDoc['final /api/line-shop'] || 0, ref_final: r.byDoc['final /api/product-demand/product-ref'] || 0,
              sdk_primary: r.byDoc['primary /liff/edge/2/sdk.js'] || 0, sdk_final: r.byDoc['final /liff/edge/2/sdk.js'] || 0, errs: r.errs } };
          rows.push(row);
          console.log(`${id} ${mode}#${i + 1} visible=${r.e2e.visible} ready=${r.e2e.ready} primary_wait=${row.primary.wait_before_init} vis→shown=${row.final.visible_to_shown} dest_ok=${okDest} clicks=${clicks.length}/${row.check.db_member} track=${r.track.length} init=${r.initCalls.primary}/${r.initCalls.final} shop=${row.check.shop_primary}/${row.check.shop_final} errs=${r.errs.length}`);
          await T.closeRun(r);
          if (ctx) { try { await ctx.close(); } catch (e) {} }
        }
      }
      const agg = {};
      for (const mode of ['cold', 'warm']) {
        const rs = rows.filter((x) => x.mode === mode);
        const pick = (f) => { const v = rs.map(f).filter((x) => typeof x === 'number'); return v.length ? { median: T.median(v), min: Math.min(...v), max: Math.max(...v), n: v.length } : null; };
        agg[mode] = { e2e_visible: pick((x) => x.e2e.visible), e2e_ready: pick((x) => x.e2e.ready), final_doc_start: pick((x) => x.e2e.final_doc),
          primary_wait_before_init: pick((x) => x.primary.wait_before_init), final_content_visible: pick((x) => x.final.content_visible), final_visible_to_shown: pick((x) => x.final.visible_to_shown),
          all_dest_ok: rs.every((x) => x.check.dest_ok), all_one_click: rs.every((x) => x.check.db_clicks === 1), all_member: rs.every((x) => x.check.db_member === 1),
          errs: rs.reduce((a, x) => a + x.check.errs.length, 0) };
      }
      out.scenarios[id] = { gate: g.gate, dest, expired, rows, agg };
    }
    await browser.close(); await env.C.s.stop();
  }
  out.finished = new RealDate().toISOString();
  if (process.env.ALR5_PERF_OUT) fs.writeFileSync(process.env.ALR5_PERF_OUT, JSON.stringify(out, null, 1));
  console.log('ALR5_PERF_DONE');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
