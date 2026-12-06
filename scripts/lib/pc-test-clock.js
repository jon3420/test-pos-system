// scripts/lib/pc-test-clock.js — R54.4／MBV2-HF1-C6.2 PREORDER_CUTOFF 測試專用時鐘（node -r；正式部署不載入）
// PC_CLOCK_FILE 指向 JSON：{ "frozen_ms": n }（固定在同一毫秒，用於截止前一毫秒／截止當下的邊界）
//                          或 { "offset_ms": n }（真實時間＋位移，時間持續流動）。
// 同一個檔案由測試程序寫入，伺服器（含 sql.js 的 datetime('now')）在執行期間讀取（最多每 15 毫秒重讀一次），
// 不必重新啟動即可移動時間。檔案不存在或內容不合法 → 使用真實時間。
'use strict';
const fs = require('fs');
const F = process.env.PC_CLOCK_FILE || '';
if (F) {
  const RD = Date;
  const realNow = RD.now.bind(RD);
  let cfg = {}; let last = -1e15;
  const cur = () => {
    const r = realNow();
    if (r - last > 15) { last = r; try { cfg = JSON.parse(fs.readFileSync(F, 'utf8')) || {}; } catch { cfg = {}; } }
    if (Number.isFinite(cfg.frozen_ms)) return cfg.frozen_ms;
    return r + (Number(cfg.offset_ms) || 0);
  };
  class D extends RD {
    constructor(...a) { if (a.length === 0) super(cur()); else super(...a); }
    static now() { return cur(); }
  }
  globalThis.Date = D;
}
