#!/usr/bin/env node
// scripts/restock-batch-op-rollback-prepare.js — R54.4／MBV2-HF1-C6.3 延伸：回退到 C6.3 R1 前的「批次販售狀態／本次通知方式」安全處理（運維工具；不是測試）
//
// 為什麼需要：R1 不認得本輪新增的「本次操作」邊界（restock_merge_groups.status='op_collecting'）與操作事件（restock_auto_events.status='op_*'）。
//   直接回退時 R1 不會把它們當成一般事件或一般群組處理（不混組、不改走逐品、不換 key），但：
//   - 收集中的本批次群組永遠不會到期處理，名額會一直被占用（店家無法對那些登記週期手動補發）；
//   - 本批次逐品的自動批次在 R1 沒有「發送總開關世代」核對。
//   本工具把這些工作在回退前收斂成 R1 能正確理解的狀態。屬於回退到 R1 的必要步驟（見 OPS_ROLLBACK_GUIDE）。
//
// 用法（服務必須先停止；只對 POS_DB_PATH 指定的資料庫檔）：
//   POS_DB_PATH=/data/pos.db node scripts/restock-batch-op-rollback-prepare.js            # 乾跑：只列出將處理的數量（不寫入）
//   POS_DB_PATH=/data/pos.db node scripts/restock-batch-op-rollback-prepare.js --apply    # 實際執行（單一 durable 交易）
//   可加 --store=store_001 只處理單一店別。
//
// 處理規則（冪等；第二次起數量為 0；不刪除任何資料列）：
//   - 本次操作專屬、從未嘗試的合併群組（op_collecting，及已到期 due 而 attempt_count=0 者）→ 已取消（rollback_prepare），成員對應列 cancelled 並釋放名額
//   - 尚未處理的操作事件（op_queued／op_processing／op_merge_queued／op_merge_processing）→ 已取消（不改走一般佇列或逐商品）
//   - 本批次逐品已建立、未被店家接手、未完成的自動批次 → 依 C6.1 既有落地規則暫停（pause_reason=rollback_prepare）：
//       從未交給 LINE 的項目釋放名額；曾交給 LINE 的項目保留 retry key、嘗試次數與名額；預覽中的批次作廢。R1 不會自動續送。
//   - 已受理、失敗、結果不明、已取消、匯入歷史 → 不動；曾嘗試（送出中／待重試）的本批次合併群組 → 不動（R1 以同一把 key、同一則內容處理）
// 注意：開啟資料庫時會執行與本版服務啟動相同的初始化（含「送出中被中斷 → 結果待確認」），不呼叫任何外部 API、不發送通知。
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
  const BO = require(path.join(__dirname, '..', 'utils', 'restockBatchOps.js'));
  const out = BO.prepareRollbackToR1(db, storeArg, { dryRun: !apply });
  const after = apply ? BO.prepareRollbackToR1(db, storeArg, { dryRun: true }) : null;
  process.stdout.write('\n@@RESULT@@' + JSON.stringify({ applied: apply, store: storeArg, plan: out, remaining_after_apply: after }) + '\n');
  process.exit(0);
})().catch((e) => { console.error('rollback prepare failed:', e && e.message); process.exit(1); });
