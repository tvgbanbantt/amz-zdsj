'use strict';

/**
 * 亚马逊卖家后台 2026 新版 Katana Web Components (<kat-*>) Shadow DOM 穿透操作库 (v1.2.0)
 * 兼容中英文 Seller Central 界面（按可见标签语义 / Help / ARIA 定位，不依赖动态 katal-id）。
 */
(() => {
  if (window.__AMZ_KATANA_DOM_INSTALLED__) return;
  window.__AMZ_KATANA_DOM_INSTALLED__ = true;
  const INPUT_SEL = [
    'kat-date-picker',
    'kat-datepicker',
    'kat-input',
    'kat-textarea',
    'kat-predictive-input',
    'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"])',
    'textarea'
  ].join(', ');

  const DROPDOWN_SEL = 'kat-dropdown, kat-select, select, [role="combobox"]';
  const CHECKBOX_SEL = 'kat-switch, kat-checkbox, kat-toggle, input[type="checkbox"], [role="checkbox"], [role="switch"]';
  const RADIO_SEL = 'kat-radiobutton, input[type="radio"], [role="radio"]';

  const WIDGET_MAP = {
    input: INPUT_SEL,
    dropdown: DROPDOWN_SEL,
    checkbox: CHECKBOX_SEL,
    radio: RADIO_SEL
  };

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  async function humanJitter(minMs = 140, maxMs = 300) {
    const wait = minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
    await sleep(wait);
  }

  async function waitFor(fn, timeoutMs = 8000, intervalMs = 250) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const res = await fn();
        if (res) return res;
      } catch {}
      await sleep(intervalMs);
    }
    return null;
  }

  /**
   * 严格安全红线：一旦识别到登录跳转或任何验证码挑战，立即返回阻断信号交由人工处理，绝不尝试绕过！
   */
  function detectAuthOrCaptchaBlock() {
    const href = String(location.href || '');
    if (/\/ap\/signin|\/ap\/mfa|\/ap\/cvf/i.test(href)) {
      return { blocked: true, reason: '卖家后台登录态已过期，需人工重新登录' };
    }
    const hasCaptcha = Boolean(
      document.querySelector('form[action*="validateCaptcha"], input[name="cvf_captcha_input"], #captchacharacters, iframe[src*="captcha"]')
    );
    if (hasCaptcha) {
      return { blocked: true, reason: '亚马逊安全验证码挑战 (CAPTCHA)' };
    }
    return { blocked: false, reason: '' };
  }

  function readCurrentMerchantName() {
    const candidates = [
      '#partner-switcher',
      '[data-testid="partner-switcher-button"]',
      '.partner-dropdown-button',
      '#sc-mkt-picker-switcher-select',
      '.sc-mkt-picker-LocateMe'
    ];
    for (const sel of candidates) {
      const el = document.querySelector(sel);
      if (el && el.textContent.trim()) {
        return el.textContent.replace(/\s+/g, ' ').trim().slice(0, 80);
      }
    }
    // 2026 顶部栏商家名称切换按钮，如 "FengJiWen 美国"
    for (const btn of document.querySelectorAll('header button, nav button, [role="banner"] button')) {
      const t = String(btn.textContent || '').replace(/\s+/g, ' ').trim();
      if (t && t.length <= 50 && /(美国|United States|\bUS\b)/i.test(t) && !/菜单|帮助|设置|账户/i.test(t)) {
        return t;
      }
    }
    return '';
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    let style;
    try {
      style = window.getComputedStyle(el);
    } catch {
      return true;
    }
    if (style.display === 'none' || style.visibility === 'hidden') {
      return false;
    }
    if (Number(style.opacity) === 0) {
      const rootHost = el.getRootNode?.()?.host;
      if (el.tagName === 'INPUT' && el.type === 'checkbox' && rootHost && isVisible(rootHost)) {
        return true;
      }
      return false;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0 || el.shadowRoot !== null) return true;
    const rootHost = el.getRootNode?.()?.host;
    return Boolean(el.tagName === 'INPUT' && el.type === 'checkbox' && rootHost && isVisible(rootHost));
  }

  function collectDeepElements(root = document, acc = []) {
    if (!root) return acc;
    let children;
    try {
      children = root.children || [];
    } catch {
      return acc;
    }
    for (const el of children) {
      const tag = el.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'SVG') continue;
      acc.push(el);
      if (el.shadowRoot) {
        collectDeepElements(el.shadowRoot, acc);
      }
      collectDeepElements(el, acc);
    }
    return acc;
  }

  function queryDeep(selectorList, root = document) {
    const list = Array.isArray(selectorList) ? selectorList : [selectorList];
    for (const item of list) {
      if (!item) continue;
      if (typeof item !== 'string') {
        if (item.nodeType === 1) return item;
        continue;
      }
      try {
        const direct = root.querySelector(item);
        if (direct) return direct;
      } catch {}
    }

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node = walker.currentNode;
    while (node) {
      if (node.shadowRoot) {
        const found = queryDeep(list, node.shadowRoot);
        if (found) return found;
      }
      node = walker.nextNode();
    }
    return null;
  }

  function queryAllDeep(selector, root = document, acc = []) {
    try {
      root.querySelectorAll(selector).forEach((el) => acc.push(el));
    } catch {}
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node = walker.currentNode;
    while (node) {
      if (node.shadowRoot) {
        queryAllDeep(selector, node.shadowRoot, acc);
      }
      node = walker.nextNode();
    }
    return acc;
  }

  function getDeepText(node, chunks = []) {
    if (!node) return '';
    if (node.nodeType === 3) {
      const t = String(node.nodeValue || '').trim();
      if (t) chunks.push(t);
      return chunks.join(' ');
    }
    if (node.nodeType !== 1 && node.nodeType !== 11) return chunks.join(' ');

    const tag = node.tagName || '';
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'SVG') {
      return chunks.join(' ');
    }

    if (/^KAT-/i.test(tag)) {
      for (const attr of ['label', 'text', 'title']) {
        const val = String(node.getAttribute?.(attr) || '').trim();
        if (val) chunks.push(val);
      }
    }

    if (node.shadowRoot) {
      for (const child of node.shadowRoot.childNodes || []) {
        getDeepText(child, chunks);
      }
    }
    for (const child of node.childNodes || []) {
      getDeepText(child, chunks);
    }

    return chunks.join('\n');
  }

  function queryAllVisibleDeep(selector, scopeRoot = document) {
    const all = queryAllDeep(selector, scopeRoot, []);
    // 去重并过滤可见元素，排除被包装在 Katana 宿主内部且外层已经有宿主代表的冗余节点（但仍保留可单独操作的节点）
    const seen = new Set();
    return all.filter((el) => {
      if (seen.has(el)) return false;
      seen.add(el);
      return isVisible(el);
    });
  }

  function matchesKeyword(text, keyword, { exactOnly = false } = {}) {
    const norm = String(text || '').replace(/\s+/g, ' ').trim();
    if (!norm) return false;
    if (keyword instanceof RegExp) {
      keyword.lastIndex = 0;
      return keyword.test(norm);
    }
    const kw = String(keyword || '').replace(/\s+/g, ' ').trim();
    if (!kw) return false;
    if (exactOnly) return norm.toLowerCase() === kw.toLowerCase();
    return norm.toLowerCase().includes(kw.toLowerCase());
  }

  function getElementLabelText(el, scopeRoot = document) {
    if (!el) return '';
    const parts = [
      el.getAttribute?.('aria-label'),
      el.getAttribute?.('label'),
      el.getAttribute?.('placeholder'),
      el.getAttribute?.('title'),
      el.getAttribute?.('name'),
      el.getAttribute?.('data-testid')
    ];

    const labelledBy = el.getAttribute?.('aria-labelledby');
    if (labelledBy) {
      for (const id of labelledBy.split(/\s+/)) {
        const ref = (scopeRoot.getElementById ? scopeRoot.getElementById(id) : null) || document.getElementById(id);
        if (ref) parts.push(ref.textContent);
      }
    }

    if (el.shadowRoot) {
      const innerLabel = el.shadowRoot.querySelector('label, [part="label"], .label, [id*="label"]');
      if (innerLabel) parts.push(innerLabel.textContent);
      const innerInp = el.shadowRoot.querySelector('input, textarea, select, [role="combobox"], [role="checkbox"], [role="switch"]');
      if (innerInp) {
        parts.push(innerInp.getAttribute('aria-label'), innerInp.getAttribute('placeholder'));
      }
    }

    if (el.tagName === 'KAT-SWITCH' || el.tagName === 'KAT-CHECKBOX' || el.tagName === 'KAT-TOGGLE' || el.tagName === 'KAT-RADIOBUTTON' || el.tagName === 'KAT-BUTTON' || el.tagName === 'BUTTON' || el.tagName === 'A') {
      parts.push(el.textContent);
    }

    return parts.filter(Boolean).join(' | ').replace(/\s+/g, ' ').trim();
  }

  function liftWidgetHost(el, widgetType) {
    if (!el) return el;
    if (widgetType === 'checkbox' && el.tagName === 'INPUT') {
      const rootHost = el.getRootNode?.()?.host;
      if (rootHost && /^KAT-/i.test(rootHost.tagName)) return rootHost;
    }
    if (widgetType === 'input') {
      let cur = el;
      for (let d = 0; d < 2 && cur; d++) {
        const host = cur.getRootNode?.()?.host;
        if (!host) break;
        if (host.tagName === 'KAT-DATE-PICKER' || host.tagName === 'KAT-DATEPICKER') return host;
        cur = host;
      }
    }
    return el;
  }

  function matchesAnyKeyword(text, keywords, exactOnly = false) {
    const list = Array.isArray(keywords) ? keywords : [keywords];
    return list.some((kw) => matchesKeyword(text, kw, { exactOnly }));
  }

  function filterWidgetsByExclude(widgets, excludeLabels = []) {
    if (!excludeLabels || !excludeLabels.length) return widgets;
    return widgets.filter((w) => {
      const lbl = getElementLabelText(w);
      return !matchesAnyKeyword(lbl, excludeLabels, false);
    });
  }

  function isSidebarWidget(el) {
    if (!el) return false;
    if (el.closest?.('#desktopSidebarHeader, [id^="hub-item-box-"]')) return true;
    const lbl = getElementLabelText(el);
    return /保存商品详情|Save product details/i.test(lbl);
  }

  /**
   * 按多语言关键字精确定位字段控件（优先精确标签匹配，其次模糊标签，再沿标签 DOM 向上找所属行控件）
   */
  function findControlByLabels(labelKeywords, widgetType = 'input', scopeRoot = document, opts = {}) {
    const sel = WIDGET_MAP[widgetType] || widgetType;
    const keywords = Array.isArray(labelKeywords) ? labelKeywords : [labelKeywords];
    const nth = Number(opts.nth || 0);
    const excludeLabels = opts.excludeLabels || [];
    const allowSidebarToggle = keywords.some((k) => /保存商品详情|Save product details/i.test(String(k)));

    let candidates = filterWidgetsByExclude(queryAllVisibleDeep(sel, scopeRoot), excludeLabels);
    if (scopeRoot === document && widgetType === 'checkbox' && !allowSidebarToggle) {
      candidates = candidates.filter((w) => !isSidebarWidget(w));
    }
    if (!candidates.length) return null;

    // Tier 1 & 2: 匹配控件自身/ShadowRoot 的标签或 aria-label / placeholder
    for (const exact of [true, false]) {
      for (const kw of keywords) {
        const hits = [];
        for (const w of candidates) {
          const text = getElementLabelText(w, scopeRoot);
          if (matchesKeyword(text, kw, { exactOnly: exact })) {
            hits.push(w);
          }
        }
        if (hits.length > nth) return liftWidgetHost(hits[nth], widgetType);
      }
    }

    // Tier 3: 在 scopeRoot 内找匹配的可见文本标签，向上追溯至所属字段行查找唯一匹配控件
    const allEls = collectDeepElements(scopeRoot);
    for (const exact of [true, false]) {
      for (const kw of keywords) {
        const rowHits = [];
        for (const el of allEls) {
          if (!isVisible(el)) continue;
          const ownText = String(el.textContent || '').replace(/[*\s]+/g, ' ').trim();
          if (!ownText || ownText.length > 60) continue;
          // 只认叶子级或小文本容器，防止命中整张大表单
          if (el.children && el.children.length > 3) continue;
          if (!matchesKeyword(ownText, kw, { exactOnly: exact })) continue;
          if (excludeLabels.length && matchesAnyKeyword(ownText, excludeLabels, false)) continue;

          let container = el.parentElement;
          for (let depth = 0; depth < 6 && container && container !== scopeRoot; depth++) {
            const inside = filterWidgetsByExclude(queryAllVisibleDeep(sel, container), excludeLabels);
            if (inside.length >= 1 && inside.length <= 3) {
              rowHits.push(liftWidgetHost(inside[0], widgetType));
              break;
            }
            if (inside.length > 3) break;
            container = container.parentElement;
          }
        }
        if (rowHits.length > nth) return rowHits[nth];
      }
    }

    return null;
  }

  const EDITABLE_INNER_SEL = 'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]), textarea';

  function findEditableInnerInput(host, selector = EDITABLE_INNER_SEL) {
    if (!host) return null;
    // 1. 优先直查 host.shadowRoot（亚马逊 Katana <kat-input>/<kat-textarea>/<kat-predictive-input> 真实可编辑框在 ShadowRoot，
    //    不能用 queryAllDeep 先扫 Light DOM，否则容易误命中表单代理隐藏/禁用 <input>）
    if (host.shadowRoot) {
      const directShadow = host.shadowRoot.querySelector(selector);
      if (directShadow && !directShadow.disabled) return directShadow;
      const deepShadow = queryAllDeep(selector, host.shadowRoot, []);
      const bestShadow = deepShadow.find((el) => !el.disabled && isVisible(el)) || deepShadow.find((el) => !el.disabled);
      if (bestShadow) return bestShadow;
    }
    // 2. 兜底查 Light DOM（跳过 hidden / disabled）
    const directLight = host.querySelector?.(selector);
    if (directLight && !directLight.disabled) return directLight;
    const deepLight = queryAllDeep(selector, host, []);
    return deepLight.find((el) => !el.disabled && isVisible(el))
      || deepLight.find((el) => !el.disabled)
      || host.shadowRoot?.querySelector(selector)
      || directLight
      || null;
  }

  function setNativeValue(inputEl, value) {
    try { inputEl.focus?.(); } catch {}
    const proto = inputEl.tagName === 'TEXTAREA'
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(inputEl, value);
    else inputEl.value = value;
    inputEl.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    inputEl.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    inputEl.dispatchEvent(new Event('blur', { bubbles: true, composed: true }));
  }

  async function setInputValue(hostOrSelector, value, scopeRoot = document, opts = {}) {
    const text = String(value ?? '');
    if (!text && !opts.allowEmpty) return false;
    const host = typeof hostOrSelector === 'string' || Array.isArray(hostOrSelector)
      ? queryDeep(hostOrSelector, scopeRoot)
      : hostOrSelector;
    if (!host) return false;

    host.scrollIntoView({ block: 'center', behavior: 'instant' });
    await humanJitter(80, 160);

    if (host.tagName === 'INPUT' || host.tagName === 'TEXTAREA') {
      if (host.disabled) return false;
      setNativeValue(host, text);
      if (text && !opts.skipVerify) {
        await sleep(80);
        if (!String(host.value || '').trim()) {
          await sleep(180);
          setNativeValue(host, text);
          await sleep(100);
        }
        return Boolean(String(host.value || '').trim());
      }
      return true;
    }

    if (host.hasAttribute?.('disabled')) return false;
    if ('value' in host) {
      try { host.value = text; } catch {}
    }
    const inner = findEditableInnerInput(host);
    if (inner) {
      if (inner.disabled) return false;
      setNativeValue(inner, text);
    }

    host.dispatchEvent(new CustomEvent('kat-change', { detail: { value: text }, bubbles: true, composed: true }));
    host.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    host.dispatchEvent(new Event('change', { bubbles: true, composed: true }));

    // 针对低配电脑/React 水合延迟：写入后回读校验，若仍为空则自动重试一次（含 InputEvent 兜底）
    if (text && !opts.skipVerify) {
      await sleep(80);
      const afterVal = String((inner?.value ?? readControlValue(host)) || '').trim();
      if (!afterVal) {
        await sleep(180);
        try {
          inner?.focus?.();
          inner?.select?.();
        } catch {}
        if ('value' in host) {
          try { host.value = text; } catch {}
        }
        if (inner && !inner.disabled) {
          setNativeValue(inner, text);
          try {
            inner.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, data: text, inputType: 'insertText' }));
          } catch {}
        }
        host.dispatchEvent(new CustomEvent('kat-change', { detail: { value: text }, bubbles: true, composed: true }));
        host.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        host.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
        await sleep(120);
      }
      const finalVal = String((inner?.value ?? readControlValue(host)) || '').trim();
      return Boolean(finalVal);
    }
    return true;
  }

  async function clearInputControl(hostOrSelector, scopeRoot = document) {
    const host = typeof hostOrSelector === 'string' || Array.isArray(hostOrSelector)
      ? queryDeep(hostOrSelector, scopeRoot)
      : hostOrSelector;
    if (!host) return false;
    if (host.disabled || host.hasAttribute?.('disabled')) return false;

    const curReadable = readControlValue(host);
    const nonHiddenInners = queryAllDeep(EDITABLE_INNER_SEL, host, []).filter((el) => !el.disabled);
    const anyInnerNonEmpty = nonHiddenInners.some((el) => String(el.value || '').trim() !== '');
    if (!curReadable && !anyInnerNonEmpty) {
      return true;
    }

    host.scrollIntoView({ block: 'center', behavior: 'instant' });
    await humanJitter(60, 120);

    const clearBtns = queryAllDeep('button, [role="button"], kat-icon', host).filter((el) => {
      if (!isVisible(el) || el.disabled || el.hasAttribute?.('disabled')) return false;
      const sig = `${el.getAttribute?.('aria-label') || ''} ${el.getAttribute?.('label') || ''} ${el.getAttribute?.('name') || ''} ${el.getAttribute?.('part') || ''} ${el.textContent || ''}`.trim();
      if (/calendar|日历|picker|date/i.test(sig) && !/clear|清除|reset/i.test(sig)) return false;
      return /clear|清除|close|移除|reset|×|✕/i.test(sig);
    });
    if (clearBtns.length) {
      clearBtns[0].click?.();
      await sleep(180);
    }

    for (const inner of nonHiddenInners) {
      setNativeValue(inner, '');
    }

    const targets = [host, ...queryAllDeep('kat-input, kat-textarea, kat-date-picker, kat-datepicker', host)];
    for (const t of targets) {
      if ('value' in t) {
        try { t.value = ''; } catch {}
      }
      try { t.removeAttribute('value'); } catch {}
      t.dispatchEvent(new CustomEvent('kat-change', { detail: { value: '' }, bubbles: true, composed: true }));
      t.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      t.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      t.dispatchEvent(new Event('blur', { bubbles: true, composed: true }));
    }

    await sleep(160);
    return true;
  }

  async function setPredictiveInput(host, value, scopeRoot = document) {
    const ok = await setInputValue(host, value, scopeRoot);
    if (!ok) return false;

    const text = String(value ?? '').trim();
    await sleep(260);

    // 品牌名 / Predictive 输入框弹出候选列表时，动态等待并点击精确匹配项（适应不同网络延迟）
    const targetLower = text.toLowerCase();
    const findMatch = () => {
      const optionEls = [
        ...queryAllVisibleDeep('kat-option, [role="option"], [role="listitem"], li', host),
        ...queryAllVisibleDeep('kat-option, [role="option"]', document)
      ];
      return optionEls.find((o) => String(o.textContent || o.getAttribute('label') || '').trim().toLowerCase() === targetLower)
        || optionEls.find((o) => String(o.textContent || o.getAttribute('label') || '').trim().toLowerCase().includes(targetLower))
        || null;
    };
    const match = await waitFor(findMatch, 2400, 180);

    if (match) {
      match.click?.();
      await sleep(380);
    }
    return true;
  }

  let lastToggleDiag = null;

  function getLastToggleDiag() {
    return lastToggleDiag;
  }

  function readControlValue(hostOrSelector, scopeRoot = document) {
    const rawHost = typeof hostOrSelector === 'string' || Array.isArray(hostOrSelector)
      ? queryDeep(hostOrSelector, scopeRoot)
      : hostOrSelector;
    if (!rawHost) return '';

    const placeholder = String(rawHost.getAttribute?.('placeholder') || '').trim();
    const labelAttr = String(rawHost.getAttribute?.('label') || '').trim();
    let raw = '';

    if (rawHost.tagName === 'SELECT') {
      raw = rawHost.options?.[rawHost.selectedIndex]?.text || rawHost.value || '';
    } else if (rawHost.tagName === 'INPUT' || rawHost.tagName === 'TEXTAREA') {
      raw = rawHost.value || '';
    } else {
      const inner = findEditableInnerInput(rawHost, 'input:not([type="hidden"]), textarea, select');
      const innerVal = inner
        ? (inner.tagName === 'SELECT' ? (inner.options?.[inner.selectedIndex]?.text || inner.value) : inner.value)
        : '';
      const hostVal = rawHost.value ?? rawHost.getAttribute?.('value') ?? rawHost.getAttribute?.('selected-label') ?? '';
      if (rawHost.tagName === 'KAT-INPUT' || rawHost.tagName === 'KAT-TEXTAREA' || rawHost.tagName === 'KAT-DATE-PICKER' || rawHost.tagName === 'KAT-DATEPICKER') {
        raw = String(hostVal || innerVal || '');
      } else {
        const headerEl = rawHost.shadowRoot?.querySelector('.select-header, [part*="selected"], [role="combobox"], .selected');
        const headerTxt = headerEl ? getDeepText(headerEl) : '';
        raw = String(hostVal || innerVal || headerTxt || '');
      }
    }

    const clean = String(raw || '')
      .replace(/(?:清除|Clear)\s*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean) return '';
    if (placeholder && clean.toLowerCase() === placeholder.toLowerCase()) return '';
    if (labelAttr && clean.toLowerCase() === labelAttr.toLowerCase()) return '';
    if (/^(?:选择|请选择|状态|Select(?:\s+an\s+option)?|示例[:：].*|Example[:：].*|-+)$/i.test(clean)) return '';
    return clean;
  }

  function readToggleState(host) {
    if (!host) return false;
    if (host.tagName === 'INPUT') return Boolean(host.checked);
    if (typeof host.checked === 'boolean') return host.checked;
    const attrChecked = host.getAttribute?.('checked');
    if (attrChecked !== null && attrChecked !== undefined) {
      return attrChecked !== 'false';
    }
    const hostAria = host.getAttribute?.('aria-checked');
    if (hostAria === 'true' || hostAria === 'false') return hostAria === 'true';

    const inner = host.shadowRoot?.querySelector('input[type="checkbox"], [role="checkbox"], [role="switch"]')
      || host.querySelector?.('input[type="checkbox"], [role="checkbox"], [role="switch"]');
    if (inner) {
      const aria = inner.getAttribute('aria-checked');
      if (aria === 'true' || aria === 'false') return aria === 'true';
      if (typeof inner.checked === 'boolean') return inner.checked;
    }
    return false;
  }

  async function isToggleConfirmed(rootHost, want, verifyFn) {
    if (verifyFn) {
      for (let i = 0; i < 6; i++) {
        try {
          if (verifyFn()) return true;
        } catch {}
        if (i > 0 && readToggleState(rootHost) !== want) break;
        await sleep(200);
      }
      return false;
    }
    if (readToggleState(rootHost) !== want) return false;
    await sleep(350);
    return readToggleState(rootHost) === want;
  }

  function dispatchSinglePointerClick(el) {
    if (!el) return;
    const rect = el.getBoundingClientRect?.() || { left: 0, top: 0, width: 0, height: 0 };
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const baseOpts = { bubbles: true, composed: true, cancelable: true, clientX: cx, clientY: cy, button: 0, buttons: 1 };
    for (const evtName of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      try {
        el.dispatchEvent(new MouseEvent(evtName, baseOpts));
      } catch {}
    }
  }

  async function setToggleState(hostOrSelector, desired = true, scopeRoot = document, opts = {}) {
    const rawHost = typeof hostOrSelector === 'string' || Array.isArray(hostOrSelector)
      ? queryDeep(hostOrSelector, scopeRoot)
      : hostOrSelector;
    if (!rawHost) return false;

    const rootHost = liftWidgetHost(rawHost, 'checkbox');
    const want = Boolean(desired);
    const verifyFn = typeof opts.verifyFn === 'function' ? opts.verifyFn : null;

    const attrs = {};
    for (const a of (rootHost.attributes || [])) {
      attrs[a.name] = String(a.value || '').slice(0, 80);
    }
    lastToggleDiag = {
      tag: rootHost.tagName,
      id: rootHost.id || '',
      hasShadow: Boolean(rootHost.shadowRoot),
      attrs,
      shadowHtml: (rootHost.shadowRoot?.innerHTML || '').replace(/\s+/g, ' ').slice(0, 320),
      attempts: []
    };

    rootHost.scrollIntoView({ block: 'center', behavior: 'instant' });
    await humanJitter(80, 160);

    if (readToggleState(rootHost) === want && (!verifyFn || verifyFn())) {
      lastToggleDiag.attempts.push('alreadyConfirmed');
      return true;
    }

    const innerInput =
      rootHost.shadowRoot?.querySelector('input[type="checkbox"], [role="switch"], [role="checkbox"]') ||
      rootHost.querySelector?.('input[type="checkbox"], [role="switch"], [role="checkbox"]');
    const visualSwitch = rootHost.shadowRoot?.querySelector(
      'label, [part*="toggle"], [part*="switch"], [part*="indicator"], [part*="track"], [part*="container"], .toggle, .switch, .indicator, div[role="checkbox"], div[role="switch"]'
    );

    // Attempt 1: 单击 ShadowRoot 内可视开关轨道 / label（绝不双点）
    if (visualSwitch) {
      lastToggleDiag.attempts.push('shadowVisual');
      visualSwitch.click?.();
      await sleep(450);
      if (await isToggleConfirmed(rootHost, want, verifyFn)) return true;
    }

    // Attempt 2: 单击宿主本身
    lastToggleDiag.attempts.push('hostClick');
    rootHost.click?.();
    await sleep(450);
    if (await isToggleConfirmed(rootHost, want, verifyFn)) return true;

    // Attempt 3: 单击内部原生 input（仅当与 visualSwitch 不同节点时）
    if (innerInput && innerInput !== visualSwitch) {
      lastToggleDiag.attempts.push('innerInputClick');
      innerInput.click?.();
      await sleep(450);
      if (await isToggleConfirmed(rootHost, want, verifyFn)) return true;
    }

    // Attempt 4: Space 键盘切换（无障碍组件常响应空格键）
    lastToggleDiag.attempts.push('spaceKey');
    const focusTarget = innerInput || rootHost;
    try { focusTarget.focus?.(); } catch {}
    for (const type of ['keydown', 'keyup']) {
      try {
        focusTarget.dispatchEvent(new KeyboardEvent(type, { key: ' ', code: 'Space', keyCode: 32, bubbles: true, composed: true, cancelable: true }));
      } catch {}
    }
    await sleep(450);
    if (await isToggleConfirmed(rootHost, want, verifyFn)) return true;

    // Attempt 5: 单次带坐标 pointer/mouse 序列（不额外调 .click()）
    lastToggleDiag.attempts.push('singlePointerSeq');
    dispatchSinglePointerClick(visualSwitch || innerInput || rootHost);
    await sleep(450);
    if (await isToggleConfirmed(rootHost, want, verifyFn)) return true;

    // Attempt 6: 原生 setter + Katana 自定义事件兜底
    lastToggleDiag.attempts.push('katalEventFallback');
    if (innerInput) {
      if (innerInput.tagName === 'INPUT') {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'checked')?.set;
        if (setter) setter.call(innerInput, want);
        else innerInput.checked = want;
      }
      innerInput.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      innerInput.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    }
    try { rootHost.checked = want; } catch {}
    rootHost.dispatchEvent(new CustomEvent('change', { detail: { checked: want }, bubbles: true, composed: true }));
    rootHost.dispatchEvent(new CustomEvent('kat-toggle', { detail: { checked: want }, bubbles: true, composed: true }));
    rootHost.dispatchEvent(new CustomEvent('kat-change', { detail: { checked: want, value: want }, bubbles: true, composed: true }));
    await sleep(500);

    if (verifyFn) {
      return await isToggleConfirmed(rootHost, want, verifyFn);
    }
    return readToggleState(rootHost) === want;
  }

  function findOptionMatch(options, candidates, excludeRegex = null) {
    const list = Array.isArray(candidates) ? candidates : [candidates];
    const filtered = options.filter((o) => {
      const txt = String(o.getAttribute?.('label') || o.textContent || '').replace(/\s+/g, ' ').trim();
      if (!txt) return false;
      if (excludeRegex && excludeRegex.test(txt)) return false;
      return true;
    });

    for (const exact of [true, false]) {
      for (const cand of list) {
        for (const o of filtered) {
          const txt = String(o.getAttribute?.('label') || o.textContent || '').replace(/\s+/g, ' ').trim();
          const val = String(o.getAttribute?.('value') || o.value || '').trim();
          if (cand instanceof RegExp) {
            cand.lastIndex = 0;
            if (!exact && (cand.test(txt) || cand.test(val))) return o;
          } else {
            const c = String(cand || '').trim().toLowerCase();
            if (!c) continue;
            if (exact) {
              if (txt.toLowerCase() === c || val.toLowerCase() === c) return o;
            } else {
              if (txt.toLowerCase().includes(c) || val.toLowerCase().includes(c)) return o;
            }
          }
        }
      }
    }
    return null;
  }

  async function selectDropdown(hostOrSelector, candidates, scopeRoot = document, opts = {}) {
    const host = typeof hostOrSelector === 'string' || Array.isArray(hostOrSelector)
      ? queryDeep(hostOrSelector, scopeRoot)
      : hostOrSelector;
    if (!host) return false;

    const candList = Array.isArray(candidates) ? candidates : [candidates];
    if (!candList.length) return false;
    const excludeRegex = opts.excludeRegex || null;

    host.scrollIntoView({ block: 'center', behavior: 'instant' });
    await humanJitter(80, 160);

    // 若当前显示值已经精确命中首个期望项，直接跳过避免无谓重选（剥离尾部 "清除"/"Clear" 按钮文字）
    const currentText = String(host.value || host.getAttribute?.('value') || host.textContent || '')
      .replace(/(?:清除|Clear)\s*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (typeof candList[0] === 'string' && currentText.toLowerCase() === candList[0].toLowerCase()) {
      return true;
    }

    if (host.tagName === 'SELECT') {
      const matchedOpt = findOptionMatch([...host.options], candList, excludeRegex);
      if (matchedOpt) {
        host.value = matchedOpt.value;
        host.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
        return true;
      }
      return false;
    }

    // 1. 先检查无需展开即存在的选项
    const staticOpts = [
      ...queryAllDeep('kat-option, option, [role="option"]', host, []),
      ...(host.shadowRoot ? queryAllDeep('kat-option, option, [role="option"]', host.shadowRoot, []) : [])
    ];
    let hit = findOptionMatch(staticOpts, candList, excludeRegex);

    // 2. 展开 Katana 下拉面板（2026 SPA 多数选项在点击展开后才渲染）
    let openedTrigger = null;
    if (!hit) {
      const trigger =
        host.shadowRoot?.querySelector('.select-header, [role="combobox"], [role="button"], button, .header') ||
        host.querySelector?.('[role="combobox"], [role="button"], button') ||
        host;
      openedTrigger = trigger;
      trigger.click?.();
      await sleep(420);

      // 若弹出内带搜索框（如 #search-input），先输入首个文本候选过滤
      const plainCand = candList.find((c) => typeof c === 'string' && c.trim().length >= 2);
      const searchInp =
        queryDeep('#search-input, input[placeholder*="搜索"], input[placeholder*="Search"]', host) ||
        queryDeep('#search-input, input[placeholder*="搜索"], input[placeholder*="Search"]', scopeRoot);
      if (plainCand && searchInp && isVisible(searchInp)) {
        setNativeValue(searchInp, plainCand.trim());
        await sleep(320);
      }

      const openOpts = [
        ...queryAllVisibleDeep('kat-option, [role="option"], [role="listitem"]', host),
        ...(host.shadowRoot ? queryAllVisibleDeep('kat-option, [role="option"], [role="listitem"]', host.shadowRoot) : []),
        ...queryAllVisibleDeep('kat-option, [role="option"], ul[role="listbox"] li, [role="listbox"] [role="listitem"]', scopeRoot),
        ...queryAllVisibleDeep('kat-option, [role="option"]', document)
      ];
      hit = findOptionMatch(openOpts, candList, excludeRegex);

      if (!hit && plainCand && searchInp && isVisible(searchInp)) {
        setNativeValue(searchInp, '');
        await sleep(280);
        const unfilteredOpts = [
          ...queryAllVisibleDeep('kat-option, [role="option"], [role="listitem"]', host),
          ...(host.shadowRoot ? queryAllVisibleDeep('kat-option, [role="option"], [role="listitem"]', host.shadowRoot) : []),
          ...queryAllVisibleDeep('kat-option, [role="option"], ul[role="listbox"] li, [role="listbox"] [role="listitem"]', scopeRoot),
          ...queryAllVisibleDeep('kat-option, [role="option"]', document)
        ];
        hit = findOptionMatch(unfilteredOpts, candList, excludeRegex);
      }
    }

    if (hit) {
      const chosenVal = hit.getAttribute?.('value') || hit.value || hit.textContent?.trim() || '';
      hit.click?.();
      try {
        if (chosenVal && 'value' in host) host.value = chosenVal;
      } catch {}
      host.dispatchEvent(new CustomEvent('kat-change', { detail: { value: chosenVal }, bubbles: true, composed: true }));
      host.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      await sleep(360);
      return true;
    }

    // 没匹配到时仅关闭当前下拉浮层，严禁向 document 派发 Escape（否则会连带关闭整个右侧抽屉 kat-side-panel）
    try {
      if (openedTrigger && openedTrigger !== host) {
        openedTrigger.click?.();
      } else {
        host.blur?.();
      }
    } catch {}
    await sleep(180);
    return false;
  }

  async function selectRadio(labelKeywords, scopeRoot = document) {
    const keywords = Array.isArray(labelKeywords) ? labelKeywords : [labelKeywords];
    const radios = queryAllVisibleDeep(RADIO_SEL, scopeRoot);
    let target = findControlByLabels(keywords, 'radio', scopeRoot);

    if (!target) {
      // 许多 Katana 单选一行文字在外层容器上，RadioButton 在旁边
      for (const r of radios) {
        const containerText = String(r.parentElement?.parentElement?.textContent || r.parentElement?.textContent || '').replace(/\s+/g, ' ');
        if (keywords.some((kw) => matchesKeyword(containerText, kw))) {
          target = r;
          break;
        }
      }
    }
    if (!target) return false;

    const already = Boolean(target.checked || target.getAttribute?.('aria-checked') === 'true' || target.hasAttribute?.('checked'));
    if (!already) {
      const clickEl = target.shadowRoot?.querySelector('label, input, [role="radio"]') || target;
      clickEl.click?.();
      await sleep(320);
      if (!target.checked && target.getAttribute?.('aria-checked') !== 'true') {
        target.click?.();
        await sleep(250);
      }
    }
    return true;
  }

  async function clickButton(labelKeywords, scopeRoot = document, opts = {}) {
    const keywords = Array.isArray(labelKeywords) ? labelKeywords : [labelKeywords];
    const exactOnly = Boolean(opts.exact);
    const nth = Number(opts.nth || 0);
    const includeDisabled = Boolean(opts.includeDisabled);

    const btns = queryAllVisibleDeep('kat-button, button, [role="button"], a', scopeRoot).filter((b) => {
      if (includeDisabled) return true;
      const innerBtn = b.shadowRoot?.querySelector('button');
      if (b.disabled || b.hasAttribute?.('disabled') || b.getAttribute?.('aria-disabled') === 'true') return false;
      if (innerBtn && (innerBtn.disabled || innerBtn.getAttribute('aria-disabled') === 'true')) return false;
      return true;
    });

    for (const exact of exactOnly ? [true] : [true, false]) {
      for (const kw of keywords) {
        const hits = btns.filter((b) => {
          const t = getElementLabelText(b, scopeRoot);
          return matchesKeyword(t, kw, { exactOnly: exact });
        });
        if (hits.length > nth) {
          const btn = hits[nth];
          btn.scrollIntoView({ block: 'center', behavior: 'instant' });
          await humanJitter(80, 150);
          const inner = btn.shadowRoot?.querySelector('button, a') || btn;
          inner.click?.();
          await sleep(280);
          return true;
        }
      }
    }
    return false;
  }

  /**
   * 定位当前最前方的右侧抽屉（添加变体详情 / 添加报价详情）或居中的确认弹窗（确认父商品名称）
   */
  function findActivePanel(keywordHint = null) {
    const panelSelectors = [
      'kat-side-panel',
      'kat-modal',
      '[role="dialog"]',
      '[aria-modal="true"]'
    ].join(', ');
    const panels = queryAllVisibleDeep(panelSelectors, document);
    for (let i = panels.length - 1; i >= 0; i--) {
      const p = panels[i];
      if (!keywordHint || matchesKeyword(p.textContent || '', keywordHint)) {
        return p;
      }
    }

    // 兜底：Katana 有时使用带标题头的自定义弹窗容器
    const headingRegex = keywordHint instanceof RegExp
      ? keywordHint
      : /^(?:添加变体详情|添加报价详情|确认父商品名称|Add variation details|Add offer details|Confirm parent)/i;

    for (const el of queryAllVisibleDeep('h1, h2, h3, [role="heading"], div, span', document)) {
      const txt = String(el.textContent || '').trim();
      if (txt.length > 50 || !headingRegex.test(txt)) continue;
      let cur = el.parentElement;
      for (let d = 0; d < 6 && cur && cur !== document.body; d++) {
        const rect = cur.getBoundingClientRect();
        if (rect.width >= 300 && rect.height >= 200 && cur.querySelector('button, kat-button')) {
          return cur;
        }
        cur = cur.parentElement;
      }
    }
    return null;
  }

  function collectPageValidationErrors() {
    const errNodes = queryAllDeep('kat-alert[variant="danger"], [role="alert"], .kat-input-error, [class*="error-message"]');
    const msgs = [];
    for (const n of errNodes) {
      if (!isVisible(n)) continue;
      const txt = String(n.textContent || n.getAttribute('description') || '').replace(/\s+/g, ' ').trim();
      if (txt && txt.length > 2 && !msgs.includes(txt)) {
        msgs.push(txt);
      }
    }
    return msgs.slice(0, 8);
  }

  function collectSidebarErrors() {
    const out = [];
    for (const box of document.querySelectorAll('[id^="hub-item-box-"]')) {
      const txt = String(box.textContent || '').replace(/\s+/g, ' ').trim();
      if (/个错误|\berrors?\b/i.test(txt)) {
        out.push(txt);
      }
    }
    return out;
  }

  window.AMZ_KATANA_DOM = {
    sleep,
    humanJitter,
    waitFor,
    detectAuthOrCaptchaBlock,
    readCurrentMerchantName,
    isVisible,
    queryDeep,
    queryAllDeep,
    queryAllVisibleDeep,
    getDeepText,
    getElementLabelText,
    findControlByLabels,
    readControlValue,
    readToggleState,
    setNativeValue,
    setInputValue,
    clearInputControl,
    setPredictiveInput,
    setToggleState,
    getLastToggleDiag,
    selectDropdown,
    selectRadio,
    clickButton,
    findActivePanel,
    fillKatanaInput: setInputValue,
    setKatanaCheckbox: setToggleState,
    selectKatanaDropdown: selectDropdown,
    collectPageValidationErrors,
    collectSidebarErrors
  };

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return;
    if (message?.type === 'AMZ_PROBE_PAGE') {
      const blk = detectAuthOrCaptchaBlock();
      sendResponse({
        ok: true,
        blockedByAuthOrCaptcha: blk.blocked,
        blockReason: blk.reason,
        merchantName: readCurrentMerchantName(),
        hasWorkflowRoot: Boolean(document.querySelector('#hub-item-box-product_identity, #desktopSidebarHeader, #root')),
        url: location.href
      });
      return false;
    }
  });
})();
