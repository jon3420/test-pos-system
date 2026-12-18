// scripts/lib/r544-ios-line-auth-mock.js — R54.4 iOS 外部瀏覽器 LIFF 備援驗收專用 preload（node -r）
//
// 只在測試子程序載入；正式部署不載入此檔。必須排在 hf1c3-net-mock.js 之後載入。
// 用途：讓「LINE 登入身分 / 好友狀態」的後端驗證路徑真的被執行（routes/line-member.js 的
//   /verify、/authoritative-friend-sync、utils/lineMemberAuth.js 原樣），只把 LINE 平台本身換成替身：
//   - POST https://api.line.me/oauth2/v2.1/verify（id_token）
//   - GET  https://api.line.me/oauth2/v2.1/verify?access_token=…
//   - GET  https://api.line.me/v2/profile
//   - GET  https://api.line.me/friendship/v1/status
// 測試用 token 格式：r54ios~<channelId>~<lineUserId>（不是 JWT；不含任何真實憑證）。
// 好友狀態由控制檔決定（R544IOS_AUTH_CTRL：{ friends:{uid:true|false}, down:bool, delayMs:number }），
// 預設 false（非好友）。每次呼叫寫一行到 R544IOS_AUTH_LOG（只記端點與 uid，不記 token）。
// 其餘網址一律交回前一層替身（hf1c3-net-mock：外部網路一律拒絕）。
'use strict';
const fs = require('fs');
const Module = require('module');

const CTRL = process.env.R544IOS_AUTH_CTRL || '';
const LOG = process.env.R544IOS_AUTH_LOG || '';
function ctrl() { try { return JSON.parse(fs.readFileSync(CTRL, 'utf8')); } catch (e) { return {}; } }
function log(o) { if (!LOG) return; try { fs.appendFileSync(LOG, JSON.stringify(o) + '\n'); } catch (e) {} }
function parseTok(t) { const m = /^r54ios~(\d+)~(U[0-9A-Za-z]+)$/.exec(String(t || '')); return m ? { ch: m[1], uid: m[2] } : null; }
function headersObj() { return { get() { return null; }, forEach() {}, raw() { return {}; }, entries() { return [][Symbol.iterator](); } }; }
function resp(status, body) {
  return { ok: status >= 200 && status < 300, status, headers: headersObj(), json: async () => body, text: async () => JSON.stringify(body) };
}
function bearer(opts) {
  const h = (opts && opts.headers) || {};
  const v = h.Authorization || h.authorization || '';
  return String(v).replace(/^Bearer\s+/i, '');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function wrap(inner) {
  return async function r544LineAuthFetch(url, opts) {
    const u = String(url || '');
    if (!/^https:\/\/api\.line\.me\/(oauth2\/v2\.1\/verify|v2\/profile|friendship\/v1\/status)/.test(u)) return inner(url, opts);
    const c = ctrl();
    if (c.delayMs) await sleep(Number(c.delayMs));
    const method = String((opts && opts.method) || 'GET').toUpperCase();
    if (c.down) { log({ ep: u.slice(23, 60), r: 'down' }); return resp(503, { message: 'service unavailable (test)' }); }
    if (u.startsWith('https://api.line.me/oauth2/v2.1/verify') && method === 'POST') {
      const p = new URLSearchParams(String((opts && opts.body) || ''));
      const t = parseTok(p.get('id_token'));
      log({ ep: 'verify_id', uid: t && t.uid, aud: t && t.ch, client: p.get('client_id') });
      if (!t) return resp(400, { error: 'invalid_request', error_description: 'Invalid IdToken.' });
      const now = Math.floor(Date.now() / 1000);
      return resp(200, { iss: 'https://access.line.me', sub: t.uid, aud: t.ch, exp: now + 3600, iat: now, name: '測試' + t.uid.slice(-4), picture: '' });
    }
    if (u.startsWith('https://api.line.me/oauth2/v2.1/verify?')) {
      let at = ''; try { at = new URL(u).searchParams.get('access_token') || ''; } catch (e) {}
      const t = parseTok(at);
      log({ ep: 'verify_at', uid: t && t.uid });
      if (!t) return resp(400, { error: 'invalid_request', error_description: 'invalid access token' });
      return resp(200, { client_id: t.ch, scope: 'profile openid', expires_in: 3600 });
    }
    const t = parseTok(bearer(opts));
    if (u.startsWith('https://api.line.me/v2/profile')) {
      log({ ep: 'profile', uid: t && t.uid });
      if (!t) return resp(401, { message: 'invalid token' });
      return resp(200, { userId: t.uid, displayName: '測試' + t.uid.slice(-4), pictureUrl: '' });
    }
    // friendship/v1/status
    log({ ep: 'friendship', uid: t && t.uid });
    if (!t) return resp(401, { message: 'invalid token' });
    if (c.friendDown) return resp(500, { message: 'error (test)' });
    const f = c.friends && Object.prototype.hasOwnProperty.call(c.friends, t.uid) ? !!c.friends[t.uid] : false;
    return resp(200, { friendFlag: f });
  };
}

let wrapped = null;
const prevLoad = Module._load;
Module._load = function (request) {
  const r = prevLoad.apply(this, arguments);
  if (request === 'node-fetch') { if (!wrapped) wrapped = wrap(r); return wrapped; }
  return r;
};
