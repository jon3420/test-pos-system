// scripts/lib/c63-step-clock.js — R54.4／MBV2-HF1-C6.3 測試專用可控時鐘（node -r；正式部署不載入）
//
// 與 c4-test-clock.js 相同的取代方式（取代全域 Date；sql.js 的 datetime('now') 也經 Date.now() 取時間），
// 差別：時間來源是控制檔 C63_CLOCK_FILE（JSON），測試程序、受測伺服器（含重啟後的新程序）共用同一個檔案：
//   { "off": <毫秒> }      → Date.now() = 真實時間 + off（一般情境）
//   { "frozen": <毫秒> }   → Date.now() 固定為此值（60 秒窗口邊界：0、59,999、60,000ms 精確控制，不靠真實 sleep）
// 每次呼叫都重新讀檔（測試用；檔案很小），因此測試寫入後下一個 Date.now() 立即一致。
// 控制檔不存在時退回 C4_CLOCK_OFFSET_MS（與 c4-test-clock 相同）。
'use strict';
const fs = require('fs');
const F = process.env.C63_CLOCK_FILE || '';
const OFF = Number(process.env.C4_CLOCK_OFFSET_MS || 0);
if (F || OFF) {
  const RD = Date;
  const realNow = RD.now.bind(RD);
  const cur = () => {
    if (F) {
      try {
        const c = JSON.parse(fs.readFileSync(F, 'utf8'));
        if (c && c.frozen != null) return Number(c.frozen);
        if (c && c.off != null) return realNow() + Number(c.off);
      } catch {}
    }
    return realNow() + OFF;
  };
  class D extends RD {
    constructor(...a) { if (a.length === 0) super(cur()); else super(...a); }
    static now() { return cur(); }
  }
  D.__c63 = true;
  globalThis.Date = D;
}
