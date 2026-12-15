#!/usr/bin/env node
// scripts/restock-merge-rollback-prepare.js — R54.4／MBV2-HF1-C6.3：回退到 R2 前的合併通知安全處理（運維工具；不是測試）
//
// 何時用：要把 C6.3 換回 R2（P3CD_DEPLOY_R54_4_MBV2_HF1_C6_2_UNIFIED_ADD_MODE_SHIPPING_POPUP_R2）之前，在「服務已停止」的狀態執行。
//   不執行也不會讓 R2 把合併成員當逐商品工作送出（見 OPS_ROLLBACK_GUIDE.md），但收集中／待重試的合併通知在 R2 期間會一直占用名額，
//   讓店家無法對那些登記週期手動補發；本工具把「從未交給 LINE」者作廢並釋放名額，「曾交給 LINE」者保留名額改為結果待確認。
//
// 用法（只對 POS_DB_PATH 指定的資料庫檔；服務必須先停止，避免兩個程序同時寫入同一個檔案）：
//   POS_DB_PATH=/data/pos.db node scripts/restock-merge-rollback-prepare.js            # 只列出將處理的數量（不寫入）
//   POS_DB_PATH=/data/pos.db node scripts/restock-merge-rollback-prepare.js --apply    # 實際執行（單一 durable 交易）
//   可加 --store=store_001 只處理單一店別。
//
// 處理規則（冪等；可重複執行，第二次起數量為 0；不刪除任何資料列）：
//   - 收集中／已到期、從未嘗試的合併群組 → 已取消（reason=rollback_prepare）；成員對應列 → cancelled 並釋放名額（claim=NULL）
//   - 待重試（曾交給 LINE、尚未受理）→ 群組與對應列改為結果待確認（error_code=rollback_prepare），保留名額與 retry key
//   - 尚未入組的合併事件（merge_queued／merge_processing）→ 已取消（不改走逐商品）
//   - 已受理、失敗、結果不明、暫停、已取消、匯入歷史 → 不動
// 注意：開啟資料庫時會執行與 C6.3 服務啟動相同的初始化（含「送出中被中斷 → 結果待確認」），不呼叫任何外部 API、不發送通知。
'use strict';
const path = require('path');

(async () => {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const storeArg = (args.find((a) => a.startsWith('--store=')) || '').slice(8) || null;
  if (!process.env.POS_DB_PATH) { console.error('請以 POS_DB_PATH 指定資料庫檔（服務需先停止）'); process.exit(2); }
  const D = require(path.join(__dirname, '..', 'utils', 'db.js'));
  await D.initDb();
  const db = D.getDb();
  const RM = require(path.join(__dirname, '..', 'utils', 'restockMerge.js'));
  const out = RM.prepareRollback(db, storeArg, { dryRun: !apply });
  const after = apply ? RM.prepareRollback(db, storeArg, { dryRun: true }) : null;
  process.stdout.write('\n@@RESULT@@' + JSON.stringify({ applied: apply, store: storeArg, plan: out, remaining_after_apply: after }) + '\n');
  process.exit(0);
})().catch((e) => { console.error('rollback prepare failed:', e && e.message); process.exit(1); });
