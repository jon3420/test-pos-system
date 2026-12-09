// public/js/product-detail-modal.js
// H1.4.6-PRODUCT-DETAIL-CHECKOUT-FLOW
//
// 共用的「商品詳情」Modal / Bottom Sheet 元件，供 LINE 外帶/外送點餐頁
// (public/line-order.html) 與宅配商品頁 (public/line-shipping.html) 共同載入。
//
// 設計原則（對應需求文件三～五）：
//   1. 這個檔案只負責「畫面與互動」（開/關、數量增減、即時小計、呼叫加入購物車），
//      不重建計價公式、不建立第二套商品資料——所有欄位（圖片/名稱/介紹/價格/
//      是否可加入）一律由呼叫端（line-order.html / line-shipping.html）用既有
//      商品資料算好、傳進來，本檔案不向後端另外打 API 取商品資料。
//   2. 目前專案商品資料沒有「規格(spec)/加料(addon)」選項系統（見各頁 Reality
//      Audit 註記），所以本元件不假造一套規格/加料 UI；只有在呼叫端真的傳入
//      options（見 openProductDetail 的 options 參數）時才會渲染對應區塊，
//      未來若商品資料表新增規格/加料欄位，只需要讓呼叫端把資料整理好傳進來，
//      不需要重寫本元件。
//   3. 開啟(open)只能由使用者主動點擊觸發一次；同一次開啟期間內部任何重繪
//      （數量增減、視窗尺寸/裝置旋轉造成的 resize）都不得重新呼叫 onOpen。
//
'use strict';
(function (global) {
  let overlayEl = null;
  let sheetEl = null;
  let bodyEl = null;
  let footerEl = null;
  let closeBtnEl = null;

  let _state = null; // 目前開啟中的商品詳情狀態
  let _scrollY = 0;
  let _lastAddClickTs = 0; // 防止快速連點重複觸發加入購物車
  let _openSeq = 0; // R54.4／MBV2-HF1-C6.2：每次 open() 的識別，供呼叫端晚到資料只更新「同一次開啟」

  function _ensureDom() {
    if (overlayEl) return;
    overlayEl = document.createElement('div');
    overlayEl.className = 'pdm-overlay';
    overlayEl.setAttribute('role', 'presentation');
    overlayEl.innerHTML =
      '<div class="pdm-sheet" role="dialog" aria-modal="true" aria-labelledby="pdmName">' +
        '<button type="button" class="pdm-close" aria-label="關閉">&times;</button>' +
        '<div class="pdm-scroll">' +
          '<div class="pdm-imgbox"></div>' +
          '<div class="pdm-body"></div>' +
        '</div>' +
        '<div class="pdm-footer"></div>' +
      '</div>';
    document.body.appendChild(overlayEl);
    sheetEl = overlayEl.querySelector('.pdm-sheet');
    bodyEl = overlayEl.querySelector('.pdm-body');
    footerEl = overlayEl.querySelector('.pdm-footer');
    closeBtnEl = overlayEl.querySelector('.pdm-close');

    // 點背景遮罩關閉（點 sheet 本身不關閉，靠 stopPropagation 這裡改成判斷 target）
    overlayEl.addEventListener('click', function (e) {
      if (e.target === overlayEl) close();
    });
    closeBtnEl.addEventListener('click', function () { close(); });
    // Esc 關閉（桌機）
    document.addEventListener('keydown', _onKeydown);
  }

  function _onKeydown(e) {
    if (e.key === 'Escape' && overlayEl && overlayEl.classList.contains('pdm-open')) {
      close();
    }
  }

  function _lockScroll() {
    _scrollY = window.scrollY || window.pageYOffset || 0;
    document.documentElement.classList.add('pdm-scroll-lock');
  }
  function _unlockScroll() {
    document.documentElement.classList.remove('pdm-scroll-lock');
    // 關閉後恢復頁面可捲動，且保持在原本瀏覽位置
    window.scrollTo(0, _scrollY);
  }

  function _escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // product: {
  //   id, name, price(number), image(url|''), description(string|''),
  //   startQty(number, 預設 1), maxQty(number|null, 份數/庫存上限，null=不限),
  //   blocked(bool, 是否完全無法加入), blockedLabel(string),
  //   demand(null|{label}) — R54.4／MBV2-HF1-C3：想買登記入口（選用；C3.1 起可與加入按鈕並存）
  //   R54.4／MBV2-HF1-C6.2（皆選用；未提供時畫面與既有行為完全相同）：
  //   demandNote([{text, tone}]) — 補貨登記提示（例如「你尚有 5 份補貨登記」）
  //   qtyInLabel(bool)           — 加入按鈕顯示明確份數（「加入購物車 5 份」）
  //   bundle(null|{label})       — 「其他登記商品一起加入」入口（opts.onBundle）
  //   R54.4 RESTOCK_DETAIL_NOTIFY_QTY_CAPSULE_BUNDLE_AVAILABILITY_FIX（選用；未提供時畫面與既有行為完全相同）：
  //   demandNoteAction(null|{label, state}) — 補貨登記提示框底部的次要按鈕（opts.onDemandNoteAction；只有 demandNote 顯示時才出現）
  //   R54.4 DETAIL_CART_QTY_SYNC（選用；只有呼叫端明確提供時才啟用，宅配頁等未提供的呼叫端行為完全不變）：
  //   editCart(null|{cartQty, maxTotal, incBlocked, incReason, overReason}) — 「調整購物車份數」模式：
  //     數量＝購物車目前總份數（可減到 0）；maxTotal＝允許的「總份數」上限（null＝不設限），不是還能再加幾份；
  //     incBlocked＝目前不能增加（暫停販售、額度已滿、日期失效等），仍可減少或移除；overReason＝已超過最新上限的說明。
  //     底部按鈕：未變更「購物車已有 N 份」（按下只關閉）／「更新購物車為 N 份」／0 份「移除商品」；
  //     按下才呼叫 opts.onSetCartQty(product, 目標總份數, 開啟時的購物車份數)。關閉詳情＝不變更。
  //   R54.4 UNIFIED_ADD_MODE（選用；未提供時畫面與既有行為完全相同）：
  //   spec(string) — 規格文字（例如冷藏宅配的商品規格），顯示在名稱下方
  // }
  // opts: {
  //   onOpen(product)          — 開啟成功時觸發一次（用於 view_item 追蹤），
  //                               只在 open() 被呼叫時觸發一次，內部重繪不會再觸發
  //   onAddToCart(product,qty) — 回傳 true/false（或 boolean 的 truthy 值）代表
  //                               是否真的成功加入購物車；由呼叫端沿用既有驗證
  //                               （例如份數不足、售完、必選規格未選等）
  //                               R54.4 UNIFIED_ADD_MODE：也可回傳（或 Promise 解析為）物件 {ok:true}／{ok:false, message, patch}：
  //                               ok:false → 不加入、保留顧客選的數量，在詳情內顯示 message；patch 只更新 maxQty／maxReason／
  //                               blocked／blockedLabel 的顯示，不截短顧客已選的數量（數量高於新上限時「＋」停用，可自行按 − 調整）。
  //   onDemand(product)        — R54.4／MBV2-HF1-C3：點擊想買登記入口（有 demand 時）
  //   onDemandNoteAction(product) — R54.4 RESTOCK_DETAIL_NOTIFY_…（選用）：點擊提示框內的按鈕；先關閉詳情再交給呼叫端，
  //                               不經過加入購物車流程、不觸發 onAddToCart。
  //   bundleGuard(product)     — R54.4 RESTOCK_ENTRY_CARD_DETAIL_UI_FIX（選用）：按下「一起加入」時先由呼叫端重新確認；
  //                               回傳 false → 不關閉詳情、不呼叫 onBundle（呼叫端自行以 update() 更新入口）。未提供時行為不變。
  //   onSetCartQty(product, qty, baseQty) — R54.4 DETAIL_CART_QTY_SYNC（editCart 模式）：把購物車總份數設為 qty。
  //                               回傳（或 Promise 解析為）{ok:true} 成功；{ok:false, conflict:true, cartQty, message} 購物車已被其他入口改變
  //                               （顯示新份數與說明，請顧客重新確認）；{ok:false, message} 驗證未通過（保留顧客選的數量並顯示原因）；
  //                               false＝舊操作已失效（不提示）。結果另可帶 editCart（最新上限）。
  // }
  function open(product, opts) {
    if (!product || product.id == null) return;
    _ensureDom();
    opts = opts || {};
    const edit = !!(product.editCart && typeof opts.onSetCartQty === 'function'); // R54.4 DETAIL_CART_QTY_SYNC：呼叫端明確啟用
    const startQty = edit ? Math.max(0, Math.trunc(Number(product.editCart.cartQty) || 0)) : Math.max(1, Number(product.startQty) || 1);
    _state = {
      product: product,
      opts: opts,
      qty: startQty,
      added: false,
      token: ++_openSeq,  // C6.2
      qtyTouched: false,  // C6.2：顧客是否已自行調整數量（調整後晚到資料不再改動數量）
      edit: edit,         // 調整購物車份數模式
      base: startQty,     // 開啟（或最後一次重新確認）時的購物車份數
      msg: '',            // 驗證或購物車變動的說明
    };
    _render();
    overlayEl.classList.add('pdm-open');
    _lockScroll();
    // 只在「這一次 open() 呼叫」觸發一次 onOpen，不因為後續 _render() 重繪而重複觸發
    if (typeof opts.onOpen === 'function') {
      try { opts.onOpen(product); } catch (e) { /* 追蹤失敗不影響商品詳情本身 */ }
    }
    return _state.token;
  }

  // R54.4／MBV2-HF1-C6.2：目前開啟中的詳情（id、開啟識別、數量是否已被顧客調整）
  function current() {
    if (!_state || !isOpen()) return null;
    return { id: _state.product.id, token: _state.token, qtyTouched: !!_state.qtyTouched, qty: _state.qty, added: !!_state.added, edit: !!_state.edit, base: _state.base };
  }
  // R54.4／MBV2-HF1-C6.2：只更新「同一次開啟」（token 相同）的顯示資料；顧客已調整數量時不改數量；已加入時不更新
  function update(token, patch) {
    const s = _state;
    if (!s || !isOpen() || s.token !== token || s.added || !patch) return false;
    const p = s.product;
    if (s.edit) {
      // 調整購物車份數模式：只更新說明與上限；數量只在購物車份數真的改變時才跟著改（顧客已調整則保留並提示）
      ['demandNote', 'demandNoteAction', 'bundle', 'demand'].forEach(function (k) { if (Object.prototype.hasOwnProperty.call(patch, k)) p[k] = patch[k]; });
      if (patch.editCart) _applyEditCart(patch.editCart, null);
      s.qty = _clampQty(s.qty);
      _render();
      return true;
    }
    ['demandNote', 'demandNoteAction', 'qtyInLabel', 'bundle', 'maxQty', 'maxReason', 'blocked', 'blockedLabel', 'demand'].forEach(function (k) { if (Object.prototype.hasOwnProperty.call(patch, k)) p[k] = patch[k]; });
    if (patch.startQty != null && !s.qtyTouched) { p.startQty = patch.startQty; s.qty = Math.max(1, Number(patch.startQty) || 1); }
    s.qty = _clampQty(s.qty);
    _render();
    return true;
  }

  function close() {
    if (!overlayEl) return;
    overlayEl.classList.remove('pdm-open');
    _unlockScroll();
    _state = null;
  }

  function isOpen() {
    return !!(overlayEl && overlayEl.classList.contains('pdm-open'));
  }

  // R54.4 DETAIL_CART_QTY_SYNC：更新上限；購物車份數改變（cartQty 與目前基準不同）→ 以新份數為基準並說明
  function _applyEditCart(ec, msg) {
    const s = _state; if (!s || !s.edit || !ec) return;
    const cur = s.product.editCart || {};
    s.product.editCart = Object.assign({}, cur, ec);
    if (ec.cartQty != null) {
      const nb = Math.max(0, Math.trunc(Number(ec.cartQty) || 0));
      if (nb !== s.base) {
        s.base = nb;
        if (!s.qtyTouched || msg) { s.qty = nb; s.qtyTouched = false; }
        s.msg = msg || ('購物車中的份數已變更為 ' + nb + ' 份，請重新確認');
      }
    }
    if (msg) s.msg = msg;
  }
  // 調整模式可選的最大總份數：不能增加 → 目前份數；有總份數上限 → max(上限, 目前份數)（超量時不自動截短）；否則不限
  function _editUpper() {
    const s = _state; const ec = (s && s.product.editCart) || {};
    if (ec.incBlocked) return s.base;
    if (ec.maxTotal != null && Number.isFinite(Number(ec.maxTotal))) return Math.max(Number(ec.maxTotal), s.base);
    return Infinity;
  }
  // R54.4 DETAIL_EDIT_TARGET_PRESERVE：目標是「增加」且高於最新可選上限（含不能增加）→ 不可提交，保留目標並說明
  function _editTargetBlocked() {
    const s = _state; if (!s || !s.edit) return false;
    return s.qty > s.base && s.qty > _editUpper();
  }
  function _clampQty(q) {
    const s = _state;
    if (!s) return q;
    // R54.4 DETAIL_EDIT_TARGET_PRESERVE：調整模式不以上限截短顧客的目標份數（上限只限制「＋」與是否可提交）
    if (s.edit) return Math.max(0, Math.trunc(Number(q) || 0));
    let v = Math.max(1, Math.trunc(Number(q) || 1));
    if (Number.isFinite(s.product.maxQty) && s.product.maxQty != null) {
      v = Math.min(v, Math.max(1, Number(s.product.maxQty)));
    }
    return v;
  }

  // 加入模式的上限（null＝不限）
  function _addCap() {
    const s = _state;
    if (!s || s.edit) return null;
    const m = s.product.maxQty;
    return (m != null && Number.isFinite(Number(m))) ? Math.max(1, Number(m)) : null;
  }
  function _addOverCap() { const c = _addCap(); return c != null && _state && _state.qty > c; }

  function _changeQty(delta) {
    if (!_state) return;
    _state.qtyTouched = true; // C6.2
    if (_state.edit) {
      _state.msg = '';
      // ＋：已達（或高於）可選上限就不再增加；−：每次只減 1（目標高於上限時也不跳到上限）
      if (delta > 0 && _state.qty >= _editUpper()) { _renderFooter(); _renderQtyRow(); return; }
      _state.qty = Math.max(0, _state.qty + (delta > 0 ? 1 : -1));
      _renderFooter(); _renderQtyRow();
      return;
    }
    // UNIFIED_ADD_MODE 補修：加入模式被拒絕後可能保留了「高於新上限」的份數（見 _applyAddPatch）。
    // −：每次只減 1（不直接跳到上限）；＋：已達或高於上限不再增加；在上限內的一般情況與原本相同。
    const cap = _addCap();
    if (delta > 0) {
      if (cap != null && _state.qty >= cap) { _renderFooter(); _renderQtyRow(); return; }
      _state.qty = _clampQty(_state.qty + 1);
    } else {
      _state.qty = Math.max(1, Math.trunc(Number(_state.qty) || 1) - 1);
    }
    _state.msg = ''; // UNIFIED_ADD_MODE：顧客重新調整數量後清除上次未加入的說明
    _renderFooter();
    _renderQtyRow();
  }

  function _renderQtyRow() {
    const s = _state;
    const row = bodyEl.querySelector('.pdm-qty-row');
    if (!row) return;
    if (s.edit) { _renderEditQtyRow(row); return; }
    const atMax = Number.isFinite(s.product.maxQty) && s.product.maxQty != null && s.qty >= s.product.maxQty;
    row.querySelector('.pdm-qty-num').textContent = String(s.qty);
    row.querySelector('.pdm-plus').disabled = !!atMax || s.product.blocked || !!s.pending;
    row.querySelector('.pdm-minus').disabled = s.qty <= 1 || s.product.blocked || !!s.pending;
    // R54.4／MBV2-HF1-C6.2：加號停用時顯示原因（例如目前最多只能再加入 N 份）；仍可減少本次選量
    const why = bodyEl.querySelector('.pdm-qty-reason');
    if (why) {
      const txt = atMax && !s.product.blocked ? String(s.product.maxReason || ('目前最多只能加入 ' + s.product.maxQty + ' 份')) : '';
      why.textContent = txt;
      why.hidden = !txt;
    }
    _renderAddMsg();
  }
  // R54.4 UNIFIED_ADD_MODE：加入模式的「未加入」說明（只有呼叫端回傳 {ok:false, message} 時才出現）
  function _renderAddMsg() {
    const s = _state; if (!s || s.edit || !bodyEl) return;
    const m = bodyEl.querySelector('.pdm-add-msg');
    if (m) { m.textContent = s.msg || ''; m.hidden = !s.msg; }
  }
  // 只更新顯示用上限／阻擋狀態，不截短顧客已選的數量
  function _applyAddPatch(patch) {
    const s = _state; if (!s || s.edit || !patch) return;
    ['maxQty', 'maxReason', 'blocked', 'blockedLabel'].forEach(function (k) { if (Object.prototype.hasOwnProperty.call(patch, k)) s.product[k] = patch[k]; });
  }

  // R54.4 DETAIL_CART_QTY_SYNC：調整購物車份數模式的數量列
  function _renderEditQtyRow(row) {
    const s = _state; const ec = s.product.editCart || {};
    const upper = _editUpper();
    row.querySelector('.pdm-qty-num').textContent = String(s.qty);
    row.querySelector('.pdm-plus').disabled = s.qty >= upper || !!s.pending;
    row.querySelector('.pdm-minus').disabled = s.qty <= 0 || !!s.pending;
    const why = bodyEl.querySelector('.pdm-qty-reason');
    if (why) {
      let txt = '';
      const lim = ec.incBlocked ? String(ec.incReason || '目前無法增加份數') : String(ec.incReason || ('目前最多 ' + upper + ' 份'));
      if (_editTargetBlocked()) txt = lim + '；你選的 ' + s.qty + ' 份目前無法更新，購物車維持 ' + s.base + ' 份（可按 − 調整）';
      else if (ec.overReason && s.qty > Number(ec.maxTotal)) txt = String(ec.overReason);
      else if (s.qty >= upper) txt = ec.incBlocked ? String(ec.incReason || '目前無法增加份數；仍可減少或移除') : String(ec.incReason || ('目前最多 ' + upper + ' 份'));
      why.textContent = txt; why.hidden = !txt;
    }
    const hint = bodyEl.querySelector('.pdm-edit-hint');
    if (hint) hint.textContent = '購物車目前有 ' + s.base + ' 份；調整後按下方按鈕才會更新購物車';
    const m = bodyEl.querySelector('.pdm-edit-msg');
    if (m) { m.textContent = s.msg || ''; m.hidden = !s.msg; }
  }
  function _renderEditFooter() {
    const s = _state;
    const price = Number(s.product.price) || 0;
    const same = s.qty === s.base;
    const blk = _editTargetBlocked();
    const lbl = s.added ? (s.qty === 0 ? '已移除 ✓' : '已更新 ✓') : (s.pending ? '確認中…' : (same ? ('購物車已有 ' + s.qty + ' 份') : (blk ? ('無法更新為 ' + s.qty + ' 份') : (s.qty === 0 ? '移除商品' : ('更新購物車為 ' + s.qty + ' 份')))));
    footerEl.innerHTML =
      '<div class="pdm-subtotal">小計 <b>$' + (price * s.qty) + '</b></div>' +
      '<button type="button" class="pdm-add-btn pdm-edit-btn' + (s.qty === 0 && !same ? ' pdm-remove' : '') + (same ? ' pdm-edit-same' : '') + '"' +
        (s.qty === 0 && !same ? ' style="background:#d32f2f"' : '') + ((s.pending || blk) ? ' disabled' : '') + '>' + _escapeHtml(lbl) + '</button>';
    const btn = footerEl.querySelector('.pdm-add-btn');
    if (btn) btn.addEventListener('click', _onEditClick);
  }
  function _onEditClick() {
    const now = Date.now();
    if (now - _lastAddClickTs < 300) return; // 快速連點防護
    _lastAddClickTs = now;
    const s = _state;
    if (!s || !s.edit || s.pending || s.added) return;
    if (_editTargetBlocked()) { _render(); return; } // 不提交、不改數量
    if (s.qty === s.base) { close(); return; } // 數量未變更：不修改購物車、不記錄事件
    const tok = s.token;
    let ret = false;
    try { ret = s.opts.onSetCartQty(s.product, s.qty, s.base); } catch (e) { ret = false; }
    const apply = function (r) {
      const cur = _state;
      if (!cur || cur.token !== tok) return;
      cur.pending = false;
      if (!isOpen()) return;
      if (r && r.ok) {
        cur.added = true; _renderFooter(); _renderQtyRow();
        setTimeout(function () { if (_state && _state.token === tok) close(); }, 450);
        return;
      }
      if (r && r.conflict) _applyEditCart(Object.assign({}, r.editCart || {}, { cartQty: r.cartQty }), String(r.message || ''));
      else if (r) { if (r.editCart) _applyEditCart(r.editCart, null); cur.msg = String(r.message || ''); }
      cur.qty = _clampQty(cur.qty);
      _render();
    };
    if (ret && typeof ret.then === 'function') {
      s.pending = true; _renderFooter(); _renderQtyRow();
      ret.then(function (v) { return v; }, function () { return false; }).then(apply);
      return;
    }
    apply(ret);
  }

  function _renderFooter() {
    const s = _state;
    if (s.edit) { _renderEditFooter(); _renderExtra(); return; }
    const price = Number(s.product.price) || 0;
    const subtotal = price * s.qty;
    footerEl.innerHTML =
      '<div class="pdm-subtotal">小計 <b>$' + subtotal + '</b></div>' +
      '<button type="button" class="pdm-add-btn' + (s.product.qtyInLabel && !s.product.blocked ? ' pdm-qty-label' : '') + '" ' + (s.product.blocked || s.pending || _addOverCap() ? 'disabled' : '') + '>' +
        (s.product.blocked ? (s.product.blockedLabel || '無法加入') : (s.added ? '已加入 ✓' : (s.pending ? '確認中…' : (s.product.qtyInLabel ? '加入購物車 ' + s.qty + ' 份' : '加入購物車')))) +
      '</button>';
    const btn = footerEl.querySelector('.pdm-add-btn');
    if (btn && !s.product.blocked) {
      btn.addEventListener('click', _onAddClick);
    }
    _renderExtra();
  }
  function _renderExtra() {
    const s = _state;
    // R54.4／MBV2-HF1-C6.2（手機排版）：登記管理／一起加入等次要按鈕不放在固定底部，改放在可捲動內容區
    //（數量列下方），固定底部只保留小計與加入按鈕，避免底部區塊變高後遮住數量列或把加入按鈕擠出畫面。
    const extraEl = bodyEl.querySelector('.pdm-extra');
    if (extraEl) extraEl.innerHTML = '';
    const extraHost = extraEl || footerEl;
    // R54.4／MBV2-HF1-C3：無法加入時的想買登記入口。獨立按鈕、不經過加入購物車流程，
    // 不觸發 onAddToCart；點擊先關閉詳情再交給呼叫端開啟登記表單。
    // R54.4／MBV2-HF1-C3.1：呼叫端決定是否提供（無法加入時的新增入口，或本人既有登記的管理入口）
    if (s.product.demand && typeof s.opts.onDemand === 'function') {
      const d = document.createElement('button');
      d.type = 'button';
      d.className = 'pdm-demand-btn';
      d.textContent = String(s.product.demand.label || '補貨登記');
      d.addEventListener('click', function (e) {
        e.stopPropagation();
        const cb = s.opts.onDemand; const prod = s.product;
        close();
        try { cb(prod); } catch (err) { /* 登記入口失敗不影響詳情 */ }
      });
      extraHost.appendChild(d);
    }
    // R54.4／MBV2-HF1-C6.2：其他登記商品一起加入（獨立入口；不經過本商品的加入流程）
    if (s.product.bundle && typeof s.opts.onBundle === 'function') {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pdm-bundle-btn';
      b.textContent = String(s.product.bundle.label || '其他登記商品一起加入');
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        const cb = s.opts.onBundle; const prod = s.product;
        if (typeof s.opts.bundleGuard === 'function') {
          let go = true;
          try { go = s.opts.bundleGuard(prod) !== false; } catch (err) { go = true; }
          if (!go) return; // 呼叫端判定已不需要：維持詳情畫面
        }
        close();
        try { cb(prod); } catch (err) { /* 入口失敗不影響詳情 */ }
      });
      extraHost.appendChild(b);
    }
  }

  function _onAddClick() {
    const now = Date.now();
    // 快速連點防護：300ms 內只處理一次，避免冒泡或連點造成重複加入
    if (now - _lastAddClickTs < 300) return;
    _lastAddClickTs = now;
    const s = _state;
    if (!s || s.product.blocked || s.pending || s.added) return;
    if (!s.edit && _addOverCap()) { _renderFooter(); _renderQtyRow(); return; } // 補修：高於上限的份數不可提交
    let ret = false;
    try {
      ret = (typeof s.opts.onAddToCart === 'function') ? s.opts.onAddToCart(s.product, s.qty) : false;
    } catch (e) { ret = false; }
    // R54.4／MBV2-HF1-C6.2：呼叫端可回傳 Promise（送出時重新確認可加入量）。等待期間停用按鈕與加減，
    // 只有同一次開啟（token 相同）且仍開啟中才套用結果；舊回應不改動新開啟的詳情。
    if (ret && typeof ret.then === 'function') {
      const tok = s.token;
      s.pending = true;
      _renderFooter(); _renderQtyRow();
      ret.then(function (v) { return v; }, function () { return false; }).then(function (v) {
        const cur = _state;
        if (!cur || cur.token !== tok) return;
        cur.pending = false;
        if (!isOpen()) return;
        if (v && typeof v === 'object') { // UNIFIED_ADD_MODE：結果物件
          if (v.ok) { cur.added = true; cur.msg = ''; _renderFooter(); _renderQtyRow(); setTimeout(function () { if (_state && _state.token === tok) close(); }, 450); return; }
          cur.msg = String(v.message || ''); _applyAddPatch(v.patch); _render(); return;
        }
        if (v) { cur.added = true; _renderFooter(); _renderQtyRow(); setTimeout(function () { if (_state && _state.token === tok) close(); }, 450); }
        else { _renderFooter(); _renderQtyRow(); }
      });
      return;
    }
    if (ret && typeof ret === 'object') { // UNIFIED_ADD_MODE：同步回傳的結果物件
      if (!ret.ok) { s.msg = String(ret.message || ''); _applyAddPatch(ret.patch); _render(); return; }
      s.msg = '';
    } else if (!ret) return; // 呼叫端既有驗證會自行提示錯誤（例如 alert），詳情視窗保持開啟，不誤導使用者「已加入」
    s.added = true;
    _renderFooter();
    // 加入成功後短暫顯示「已加入 ✓」再關閉，避免使用者誤以為尚未加入
    setTimeout(function () { close(); }, 450);
  }

  function _render() {
    const s = _state;
    const p = s.product;
    const imgBox = overlayEl.querySelector('.pdm-imgbox');
    if (p.image) {
      imgBox.innerHTML = '<div class="pdm-img-wrap"><img src="' + _escapeHtml(p.image) + '" alt="' + _escapeHtml(p.name) + '" ' +
        'onerror="this.closest(\'.pdm-img-wrap\').classList.add(\'pdm-ph\');this.remove()"></div>';
    } else {
      // 沒有圖片：使用預設 placeholder，不顯示破圖
      imgBox.innerHTML = '<div class="pdm-img-wrap pdm-ph">🍽️</div>';
    }
    const descText = (p.description && String(p.description).trim())
      ? _escapeHtml(p.description)
      : ''; // 沒有介紹：隱藏介紹區塊，不顯示 undefined/null/空白大區塊
    bodyEl.innerHTML =
      (p.blocked && p.blockedLabel && !s.edit ? '<span class="pdm-badge pdm-badge-block">' + _escapeHtml(p.blockedLabel) + '</span><br>' : '') +
      '<h3 class="pdm-name" id="pdmName">' + _escapeHtml(p.name) + '</h3>' +
      (p.spec && String(p.spec).trim() ? '<p class="pdm-spec" style="margin:0 0 6px;font-size:13px;color:#555">規格：' + _escapeHtml(String(p.spec).trim()) + '</p>' : '') +
      (descText ? '<p class="pdm-desc">' + descText + '</p>' : '') +
      '<div class="pdm-price-row">基本價格 <span class="pdm-price">$' + (Number(p.price) || 0) + '</span></div>' +
      // R54.4／MBV2-HF1-C6.2：補貨登記提示（只有呼叫端提供時才顯示）
      (Array.isArray(p.demandNote) && p.demandNote.length ? '<div class="pdm-demand-note" role="status">' + p.demandNote.map(function (n) {
        return '<div class="pdm-demand-line' + (n && n.tone ? ' pdm-tone-' + _escapeHtml(n.tone) : '') + '">' + _escapeHtml(n && n.text) + '</div>';
      }).join('') +
      // R54.4 RESTOCK_DETAIL_NOTIFY_…：提示框底部的次要按鈕（與該商品的登記資訊放在一起；不放在固定底部）
      (p.demandNoteAction && typeof s.opts.onDemandNoteAction === 'function'
        ? '<button type="button" class="pdm-demand-note-btn"' + (p.demandNoteAction.state ? ' data-state="' + _escapeHtml(p.demandNoteAction.state) + '"' : '') + '>' + _escapeHtml(p.demandNoteAction.label || '') + '</button>' : '') +
      '</div>' : '') +
      (p.blocked && !s.edit ? '' :
        '<div class="pdm-qty-row">' +
          '<span class="pdm-qty-label">' + (s.edit ? '購物車份數' : '數量') + '</span>' +
          '<div class="pdm-qty-ctrl">' +
            '<button type="button" class="pdm-minus" aria-label="減少">&minus;</button>' +
            '<span class="pdm-qty-num">' + s.qty + '</span>' +
            '<button type="button" class="pdm-plus" aria-label="增加">+</button>' +
          '</div>' +
        '</div>' +
        '<p class="pdm-qty-reason" role="status" hidden></p>' +
        (s.edit ? '<p class="pdm-edit-hint" style="margin:4px 0 0;font-size:13px;color:#555"></p><p class="pdm-edit-msg" role="alert" style="margin:4px 0 0;font-size:13px;color:#c62828;font-weight:700" hidden></p>' : '')) +
      (s.edit ? '' : '<p class="pdm-add-msg" role="alert" style="margin:4px 0 0;font-size:13px;color:#c62828;font-weight:700" hidden></p>') +
      '<div class="pdm-extra"></div>';
    const noteBtn = bodyEl.querySelector('.pdm-demand-note-btn');
    if (noteBtn) {
      noteBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        const cb = s.opts.onDemandNoteAction; const prod = s.product;
        close();
        try { cb(prod); } catch (err) { /* 入口失敗不影響詳情 */ }
      });
    }
    if (!p.blocked || s.edit) {
      bodyEl.querySelector('.pdm-minus').addEventListener('click', function () { _changeQty(-1); });
      bodyEl.querySelector('.pdm-plus').addEventListener('click', function () { _changeQty(1); });
      // 初始渲染時就套用一次數量上下限狀態（例如 maxQty=1 或起始數量已達下限 1），
      // 不能只靠使用者點擊過一次 +/- 才第一次套用 disabled 狀態。
      _renderQtyRow();
    }
    _renderAddMsg();
    _renderFooter();
  }

  global.ProductDetailModal = { open: open, close: close, isOpen: isOpen, current: current, update: update };
})(window);
