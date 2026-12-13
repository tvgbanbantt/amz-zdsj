(function () {
  'use strict';

  const BAR_ID = 'amz-cat-collector-bar';
  const clean = (s) => String(s || '').replace(/[\u200e\u200f]/g, '').replace(/\s+/g, ' ').trim();

  function isProductPage() {
    if (/\/dp\/[A-Z0-9]{10}|\/gp\/product\/[A-Z0-9]{10}/i.test(location.pathname)) return true;
    return Boolean(document.querySelector('#wayfinding-breadcrumbs_feature_div, #ASIN'));
  }

  function extractAsin() {
    const m = location.pathname.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i);
    if (m) return m[1].toUpperCase();
    const input = document.querySelector('#ASIN, input[name="ASIN"]');
    return clean(input?.value || '').toUpperCase();
  }

  function extractBsrDeepestLeaf(topDepartment) {
    const containers = [
      ...document.querySelectorAll('#detailBulletsWrapper_feature_div, #productDetails_detailBullets_sections1, #SalesRank, #prodDetails')
    ];
    const candidates = [];
    for (const box of containers) {
      const links = [...box.querySelectorAll('a[href*="bestsellers"], a[href*="zgbs"], a[href*="node="]')];
      for (const a of links) {
        const text = clean(a.textContent).replace(/^in\s+/i, '');
        if (!text || /see top 100/i.test(text)) continue;
        if (topDepartment && text.toLowerCase() === topDepartment.toLowerCase()) continue;
        const href = a.getAttribute('href') || '';
        const nm = href.match(/[?&]node=(\d+)|\/(\d{6,})(?:[/?#]|$)/i);
        const nodeId = nm ? nm[1] || nm[2] || '' : '';
        candidates.push({ name: text, nodeId });
      }
    }
    return candidates.length ? candidates[candidates.length - 1] : null;
  }

  function extractVariationAxesFromPage() {
    const aliasMap = {
      color_name: 'color', colour_name: 'color', color: 'color',
      size_name: 'size', size: 'size', style_name: 'style', style: 'style',
      item_package_quantity: 'itemPackageQuantity', package_quantity: 'itemPackageQuantity',
      number_of_items: 'numberOfItems', material_type: 'material', material: 'material',
      pattern_name: 'patternType', pattern_type: 'patternType', scent_name: 'scent', flavor_name: 'flavor'
    };
    const defaultLbl = { color: 'Color', size: 'Size', style: 'Style', itemPackageQuantity: 'Package Quantity', material: 'Material' };
    const axes = [];
    const labels = [];
    const seen = new Set();
    const push = (rawDim, rawLabel = '') => {
      const snake = clean(rawDim).toLowerCase().replace(/[\s-]+/g, '_').replace(/^_+|_+$/g, '');
      if (!snake || /container|wrapper|expander|header|tooltip|matrix|popover|swatch|all|selected/.test(snake)) return;
      const key = aliasMap[snake] || aliasMap[snake.replace(/_name$/, '')] || snake.replace(/_name$/, '').replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
      if (!key || seen.has(key)) return;
      seen.add(key);
      axes.push(key);
      const lbl = clean(rawLabel).replace(/[:：]\s*[\s\S]*$/, '').trim();
      labels.push(lbl && lbl.length <= 30 ? lbl : (defaultLbl[key] || key));
    };
    for (const row of document.querySelectorAll('[id^="inline-twister-row-"], [id^="variation_"], [data-dimension]')) {
      const dim = row.getAttribute('data-dimension') || (row.id || '').replace(/^(?:inline-twister-row-|variation_)/, '');
      const lblEl = row.querySelector('label, .a-form-label, [class*="dimension-label"], .selection');
      const rawTxt = lblEl ? clean(lblEl.textContent) : '';
      const axisNameOnly = rawTxt.includes(':') ? rawTxt.split(':')[0] : rawTxt.includes('：') ? rawTxt.split('：')[0] : '';
      push(dim, axisNameOnly);
    }
    return { detectedVariationAxes: axes, detectedVariationLabels: labels };
  }

  function extractCategoryInfo() {
    const links = [...document.querySelectorAll('#wayfinding-breadcrumbs_feature_div a.a-link-normal')];
    const segments = [];
    let browseNodeId = '';
    let bsrEnhanced = false;

    for (const a of links) {
      const text = clean(a.textContent);
      if (!text) continue;
      segments.push(text);
      const href = a.getAttribute('href') || '';
      const nm = href.match(/[?&]node=(\d+)/i);
      if (nm) browseNodeId = nm[1];
    }

    const bsrLeaf = extractBsrDeepestLeaf(segments[0] || '');
    if (!segments.length && bsrLeaf) {
      segments.push(bsrLeaf.name);
      if (bsrLeaf.nodeId) browseNodeId = bsrLeaf.nodeId;
      bsrEnhanced = true;
    } else if (segments.length && bsrLeaf) {
      const lastSeg = segments[segments.length - 1].toLowerCase();
      const bsrLower = bsrLeaf.name.toLowerCase();
      const sameNode = Boolean(bsrLeaf.nodeId && browseNodeId && bsrLeaf.nodeId === browseNodeId);
      const sameName =
        bsrLower === lastSeg ||
        bsrLower === `women's ${lastSeg}` ||
        bsrLower === `men's ${lastSeg}` ||
        bsrLower.endsWith(` ${lastSeg}`);
      // 当顶部面包屑偏浅（如只到 Lingerie/Bras/Panties/Shapewear），且 BSR 给出不同且更深的节点时，自动补全叶节点
      const isBroadContainer = /^(lingerie|bras|panties|shapewear|sleep & lounge|active|clothing|women|men)$/i.test(lastSeg);
      if (!sameNode && !sameName && (isBroadContainer || segments.length <= 5)) {
        segments.push(bsrLeaf.name);
        if (bsrLeaf.nodeId) browseNodeId = bsrLeaf.nodeId;
        bsrEnhanced = true;
      }
    }

    const varInfo = extractVariationAxesFromPage();
    return {
      asin: extractAsin(),
      categoryPath: segments,
      browseNodeId,
      bsrEnhanced,
      ...varInfo,
      sourceUrl: location.href
    };
  }

  function renderFloatingBar() {
    if (!isProductPage() || document.getElementById(BAR_ID)) return;
    const info = extractCategoryInfo();
    if (!info.categoryPath.length) return;

    const bar = document.createElement('div');
    bar.id = BAR_ID;
    bar.style.cssText = [
      'position:fixed',
      'right:18px',
      'bottom:18px',
      'z-index:2147483647',
      'width:360px',
      'max-width:calc(100vw - 32px)',
      'background:#ffffff',
      'border:1px solid #bfdbfe',
      'border-radius:12px',
      'box-shadow:0 10px 28px rgba(15,23,42,0.18)',
      'padding:12px 14px',
      'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif',
      'color:#0f172a',
      'font-size:12px',
      'line-height:1.45'
    ].join(';');

    const titleRow = document.createElement('div');
    titleRow.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;';
    titleRow.innerHTML = `<strong style="font-size:13px;color:#1d4ed8;">🏷️ 类目采集助手${info.bsrEnhanced ? ' <span style="font-size:11px;font-weight:500;color:#0369a1;">(已补全BSR深层节点)</span>' : ''}</strong><button type="button" id="amz-cat-close" style="border:none;background:transparent;cursor:pointer;color:#64748b;font-size:14px;">✕</button>`;

    const pathBox = document.createElement('div');
    pathBox.style.cssText = 'background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:6px 8px;margin-bottom:8px;word-break:break-word;color:#334155;';
    pathBox.textContent = info.categoryPath.join(' › ')
      + (info.browseNodeId ? ` (节点 ${info.browseNodeId})` : '')
      + (info.detectedVariationLabels?.length ? ` · 变体轴: ${info.detectedVariationLabels.join(' + ')}` : '');

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '📥 推送类目到自动上架总控台';
    btn.style.cssText = 'width:100%;padding:8px 10px;border:none;border-radius:8px;background:#2563eb;color:#fff;font-weight:600;font-size:12px;cursor:pointer;';

    const statusEl = document.createElement('div');
    statusEl.style.cssText = 'margin-top:6px;font-size:12px;min-height:16px;color:#475569;';

    bar.appendChild(titleRow);
    bar.appendChild(pathBox);
    bar.appendChild(btn);
    bar.appendChild(statusEl);
    document.body.appendChild(bar);

    bar.querySelector('#amz-cat-close').addEventListener('click', () => bar.remove());

    const safeSendMessage = (msg, cb) => {
      try {
        if (!chrome?.runtime?.id) {
          cb?.({ ok: false, error: '扩展刚更新过，请刷新当前商品页面 (F5) 后重试' });
          return;
        }
        chrome.runtime.sendMessage(msg, (resp) => {
          if (chrome.runtime.lastError) {
            cb?.({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          cb?.(resp);
        });
      } catch (err) {
        cb?.({ ok: false, error: err?.message || '扩展连接已断开，请刷新页面 (F5)' });
      }
    };

    let alreadyInConsole = false;
    const isBatchMode = new URLSearchParams(location.search).get('amz_cat_batch') === '1';

    const markExistsUi = (preset) => {
      alreadyInConsole = true;
      btn.style.background = '#16a34a';
      btn.textContent = '✓ 总控台已有该类目（点此切回查看）';
      statusEl.style.color = '#166534';
      statusEl.textContent = `✓ 已收录：${preset?.cnName || preset?.label || ''}`;
    };

    const pushCategory = (autoCloseTab = false) => {
      if (alreadyInConsole && !autoCloseTab) {
        safeSendMessage({ type: 'FOCUS_CONSOLE_TAB' });
        return;
      }
      const latest = extractCategoryInfo();
      btn.disabled = true;
      btn.textContent = '推送中...';
      statusEl.style.color = '#475569';
      statusEl.textContent = autoCloseTab ? '批量自动采集推送中...' : '正在发送到本地总控台...';

      safeSendMessage({ type: 'PUSH_CATEGORY_TO_CONSOLE', payload: { ...latest, autoCloseTab } }, (resp) => {
        btn.disabled = false;
        if (!resp || !resp.ok) {
          btn.textContent = '📥 推送类目到自动上架总控台';
          statusEl.style.color = '#dc2626';
          statusEl.textContent = resp?.error || '推送失败';
          return;
        }
        markExistsUi(resp.preset);
        if (resp.alreadyExists) {
          statusEl.textContent = `✓ 总控台已存在该类目：${resp.preset?.cnName || resp.preset?.label}`;
        } else {
          statusEl.textContent = `✓ 已新增到总控台：${resp.preset?.cnName || resp.preset?.label}`;
        }
      });
    };

    btn.addEventListener('click', () => pushCategory(false));

    // 页面打开时立即检查总控台是否已收录该类目（带超时兜底，防止后台休眠卡死）
    let checkDone = false;
    const checkFallbackTimer = setTimeout(() => {
      if (checkDone) return;
      checkDone = true;
      if (isBatchMode) pushCategory(true);
    }, 2000);

    safeSendMessage({ type: 'CHECK_CATEGORY_IN_CONSOLE', payload: info }, (checkResp) => {
      if (checkDone) return;
      checkDone = true;
      clearTimeout(checkFallbackTimer);
      if (!checkResp || !checkResp.ok) {
        if (isBatchMode) pushCategory(true);
        return;
      }
      if (checkResp.exists) {
        markExistsUi(checkResp.preset);
        if (isBatchMode) {
          setTimeout(() => safeSendMessage({ type: 'CLOSE_SELF_TAB' }), 250);
        }
        return;
      }
      statusEl.style.color = '#0369a1';
      statusEl.textContent = '🆕 总控台尚未收录该类目，可点击上方按钮推送';
      if (isBatchMode) {
        setTimeout(() => pushCategory(true), 300);
      }
    });
  }

  renderFloatingBar();
})();
