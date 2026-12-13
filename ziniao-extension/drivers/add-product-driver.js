'use strict';

/**
 * 第一棒驱动（兼容旧任务与类目蓝图）：亚马逊美国站 2026 /interactive/listing/workflow/create/ 六栏全自动填表器
 *
 * 完整覆盖 6 个实时侧边栏步骤（支持中/英文 Seller Central 界面）：
 *   1. 产品识别 (#hub-item-box-product_identity): 按标题策略填写商品名称和亮点 + 变体开关 + 品牌自动联想/免品牌 + GTIN 豁免
 *   2. 描述     (#hub-item-box-description):      产品描述 + 动态扩充 5 条要点
 *   3. 产品详情 (#hub-item-box-product_details):  按栏指令或旧版内衣属性（含 內衣类型 / 保養說明 / 扣合類型 等真机实测字段）+ 搜索关键字
 *   4. 变种     (#hub-item-box-variations):       父 SKU → 变体主题与多轴选项 → 抽屉五级尺码(Cup Band / Alpha) → 颜色/色彩地图抽屉 → 确认父商品名称弹窗
 *   5. 报价     (#hub-item-box-offer):            子体卡片逐一抽屉(SKU + 卖家自配送MFN + 数量 + 锁定美金价格 + 商品状况New + 配送模板 + 包装尺寸重量)
 *   6. 安全与合规 (#hub-item-box-safety_and_compliance): 按栏合规指令或原内衣默认值
 */
(() => {
  if (window.__AMZ_ADD_DRIVER_INSTALLED__) return;
  window.__AMZ_ADD_DRIVER_INSTALLED__ = true;
  function base64ToFile(base64, fileName, mimeType) {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new File([bytes], fileName, { type: mimeType || 'image/jpeg', lastModified: Date.now() });
  }

  function injectFilesIntoInput(fileInputEl, files) {
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(f);
    fileInputEl.files = dt.files;
    fileInputEl.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    fileInputEl.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  }

  function dedupeShadowControls(els) {
    const set = new Set(els);
    return els.filter((el) => {
      const rootHost = el.getRootNode?.()?.host;
      return !(rootHost && set.has(rootHost));
    });
  }

  function buildChildTitle(baseTitle, variant, variationTheme = '', attr = {}) {
    const maxTitleChars = Number(attr.titlePolicy?.maxChars) || 75;
    const plan = planOf({ attributes: attr });
    const custom = String(variant?.customTitle || '').replace(/\s+/g, ' ').trim();
    if (custom) {
      return custom.slice(0, maxTitleChars);
    }
    const cleanBase = String(baseTitle || '').replace(/\s+/g, ' ').trim();
    const useColor = variationTheme !== 'SIZE_NAME';
    const useSize = variationTheme !== 'COLOR_NAME';
    const color = useColor ? String(variant?.enColor || '').trim() : '';
    const size = useSize ? String(variant?.sizeInfo?.displaySize || variant?.rawSize || '').trim() : '';
    const extras = [];
    if (plan) {
      for (const axis of plan.axes) {
        const value = axisValue(variant, axis);
        if (value && !boundedValue(cleanBase, value)) extras.push(value);
      }
    } else {
      if (color && !cleanBase.toLowerCase().includes(color.toLowerCase())) extras.push(color);
      if (size && !cleanBase.toLowerCase().includes(size.toLowerCase())) extras.push(size);
    }
    if (!extras.length) return cleanBase.slice(0, maxTitleChars);

    const suffix = `, ${extras.join(', ')}`;
    if (cleanBase.length + suffix.length <= maxTitleChars) {
      return `${cleanBase}${suffix}`;
    }
    const budget = Math.max(plan ? 0 : 20, maxTitleChars - suffix.length);
    let head = cleanBase.slice(0, budget).trim();
    const lastSpace = head.lastIndexOf(' ');
    if (lastSpace >= 20) head = head.slice(0, lastSpace).trim();
    return `${head}${suffix}`.slice(0, maxTitleChars);
  }

  async function closeLeftoverPanel(panel) {
    if (!panel) return;
    const dom = window.AMZ_KATANA_DOM;
    const saved = await dom.clickButton(['保存', '完成', 'Save', 'Done'], panel, { exact: true });
    if (!saved) {
      const closeBtn = dedupeShadowControls(
        dom.queryAllVisibleDeep('button, kat-button, [aria-label="close"], [aria-label="Close"]', panel)
      ).find((b) => /^(?:close|关闭|×|✕)$/i.test(
        String(b.getAttribute?.('aria-label') || b.getAttribute?.('label') || b.textContent || '').trim()
      ));
      closeBtn?.click?.();
      if (!dom.queryAllVisibleDeep('kat-side-panel', document).length) {
        try {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
        } catch {}
      }
    }
    await dom.sleep(500);
  }

  async function goToTab(tabKey) {
    const dom = window.AMZ_KATANA_DOM;
    if (location.pathname.includes(`/create/${tabKey}`)) {
      await dom.waitFor(() => {
        const rootEl = document.querySelector('#root') || document;
        return dom.queryAllVisibleDeep('kat-input, kat-textarea, kat-dropdown, input, textarea, button, kat-button', rootEl).length > 3;
      }, 4000, 200);
      return true;
    }

    const hub = document.querySelector(`#hub-item-box-${tabKey}`);
    if (!hub) return false;

    const clickable = hub.querySelector('a, button, [role="button"]') || hub;
    clickable.scrollIntoView({ block: 'center', behavior: 'instant' });
    clickable.click();
    await dom.waitFor(() => location.pathname.includes(`/create/${tabKey}`), 10000, 200);
    await dom.waitFor(() => {
      const rootEl = document.querySelector('#root') || document;
      return dom.queryAllVisibleDeep('kat-input, kat-textarea, kat-dropdown, input, textarea, button, kat-button', rootEl).length > 3;
    }, 4000, 200);
    await dom.sleep(450);
    return location.pathname.includes(`/create/${tabKey}`);
  }

  async function selectAttributeFilter(mode = 'all', scanning = false) {
    const dom = window.AMZ_KATANA_DOM;
    try {
      const btn = document.querySelector('#attribute-filter-button button, #attribute-filter-button');
      if (!btn) return false;
      const label = String(btn.textContent || '');
      const alreadyTarget = mode === 'required'
        ? /必填|必需|必要|\bRequired\b/i.test(label)
        : /全部|\bAll\b/i.test(label);
      if (alreadyTarget) return true;

      btn.click();
      await dom.sleep(scanning ? 120 : 450);
      if (scanning) ensurePageSafe();
      const optRegex = mode === 'required'
        ? /^(?:仅?必填(?:项|属性)?|必需(?:属性)?|必要(?:属性)?|(?:Only )?Required(?: attributes| only)?)$/i
        : /^(?:全部(?:属性)?|All(?:\s+attributes)?)$/i;
      const findOpt = () => dom.queryAllVisibleDeep('[role="listitem"], [role="option"], [role="menuitem"], li, kat-option, button', document)
        .find((el) => el !== btn && !btn.contains(el) && optRegex.test(String(el.textContent || '').trim()));
      const opt = scanning ? await dom.waitFor(findOpt, 700, 70) : findOpt();
      if (scanning) ensurePageSafe();
      if (opt) {
        opt.click();
        await dom.sleep(scanning ? 220 : 600);
        return true;
      }
      btn.click();
      return false;
    } catch (error) {
      if (error.blockedResult) throw error;
      return false;
    }
  }

  async function tryExpandAllAttributes() {
    return await selectAttributeFilter('all');
  }

  async function fillSafeInput(labelKeywords, value, scope = document, opts = {}) {
    if (value === undefined || value === null || String(value).trim() === '') return false;
    const dom = window.AMZ_KATANA_DOM;
    const ctrl = dom.findControlByLabels(labelKeywords, 'input', scope, opts);
    if (!ctrl) return false;
    if (opts.predictive) {
      return await dom.setPredictiveInput(ctrl, String(value), scope);
    }
    return await dom.setInputValue(ctrl, String(value), scope);
  }

  async function clearSafeInput(labelKeywords, scope = document, opts = {}) {
    const dom = window.AMZ_KATANA_DOM;
    const ctrl = dom.findControlByLabels(labelKeywords, 'input', scope, opts);
    if (!ctrl) return false;
    return await dom.clearInputControl(ctrl, scope);
  }

  async function fillSafeInputIfNeeded(labelKeywords, value, scope = document, opts = {}, isCopyMode = false) {
    if (value === undefined || value === null || String(value).trim() === '') return false;
    const dom = window.AMZ_KATANA_DOM;
    const ctrl = dom.findControlByLabels(labelKeywords, 'input', scope, opts);
    if (!ctrl) return false;
    if (isCopyMode && !opts.forceOverwrite) {
      const existing = dom.readControlValue(ctrl);
      if (existing) return true;
    }
    if (opts.predictive) {
      return await dom.setPredictiveInput(ctrl, String(value), scope);
    }
    return await dom.setInputValue(ctrl, String(value), scope);
  }

  async function selectSafeDropdown(labelKeywords, candidates, scope = document, opts = {}) {
    const dom = window.AMZ_KATANA_DOM;
    const ctrl = dom.findControlByLabels(labelKeywords, 'dropdown', scope, opts);
    if (!ctrl) return false;
    return await dom.selectDropdown(ctrl, candidates, scope, opts);
  }

  async function selectSafeDropdownIfNeeded(labelKeywords, candidates, scope = document, opts = {}, isCopyMode = false) {
    const dom = window.AMZ_KATANA_DOM;
    const ctrl = dom.findControlByLabels(labelKeywords, 'dropdown', scope, opts);
    if (!ctrl) return false;
    if (isCopyMode && !opts.forceOverwrite) {
      const existing = dom.readControlValue(ctrl);
      if (existing) return true;
    }
    return await dom.selectDropdown(ctrl, candidates, scope, opts);
  }

  async function fillSizeControlGroup(sz, scope = document) {
    if (!sz) return false;
    const dom = window.AMZ_KATANA_DOM;
    await selectSafeDropdown(['塑身衣尺码系统', '服装尺码系统', '裤子尺码系统', '下装尺码体系', '上装尺码体系', '服装尺码体系', '尺码体系', '尺码系统', 'Size System'], [sz.sizeSystem || 'US'], scope);
    const clsTarget = sz.mode === 'BRA_BAND_CUP' ? ['Cup Band', 'Numeric'] : ['Alpha'];
    await selectSafeDropdown(['塑身衣尺码等级', '服装尺码等级', '裤子尺码等级', '下装尺码类别', '上装尺码类别', '服装尺码类别', '尺码类别', '尺码等级', 'Size Class'], clsTarget, scope);
    await dom.sleep(450);

    if (sz.mode === 'BRA_BAND_CUP') {
      await selectSafeDropdown(['罩杯尺码数值', '罩杯尺码', 'Cup Size'], [sz.cupSize], scope);
      await selectSafeDropdown(['胸围尺码数值', '胸围尺码', 'Band Size'], [sz.bandSize], scope);
    } else {
      await selectSafeDropdown(['塑身衣尺码值', '服装尺码值', '裤子尺码值', '下装尺码数值', '上装尺码数值', '服装尺码数值', '尺码数值', '尺码值', 'Size Value'], [sz.sizeValue], scope);
      await selectSafeDropdown(['塑身衣体型', '服装体型', '下装体型分类', '上装体型分类', '体型分类', '体型', 'Body Type'], [sz.bodyType || 'Regular'], scope);
      await selectSafeDropdown(['塑身衣身高类型', '服装身高类型', '下装身高类型', '上装身高类型', '身高类型', 'Height Type'], [sz.heightType || 'Regular'], scope);
    }
    return true;
  }

  // 蓝图指令只在现有内容脚本内执行。所有查找均限定在指定表单或抽屉。
  const BP_RADIO = 'kat-radiobutton, input[type="radio"], [role="radio"]';
  const BP_FIELDS = 'kat-dropdown, kat-combobox, kat-select, kat-predictive-input, select, kat-input, kat-textarea, kat-radio-group, ' + BP_RADIO;
  const BP_INPUT = 'kat-input, kat-textarea, kat-predictive-input, input:not([type="hidden"]):not([type="radio"]):not([type="checkbox"]):not([type="file"]), textarea';
  const BP_BTNS = 'button, kat-button, [role="button"]';
  const tidy = value => String(value ?? '').replace(/\s+/g, ' ').trim();
  const cleanFieldLabel = value => tidy(value).replace(/(?:反馈|Feedback)\s*$/i, '').replace(/^[＊*\s]+|[＊*\s]+$/g, '').trim();
  const folded = value => tidy(value).normalize('NFKC').toLowerCase();
  const quoted = value => String(value).replace(/[.*+?^$()|[\]\\]/g, '\\$&');
  const up = el => el?.parentElement || el?.getRootNode?.()?.host || null;
  const visible = el => Boolean(el && el.isConnected !== false && window.AMZ_KATANA_DOM.isVisible(el));
  const enabled = el => visible(el) && !el.disabled && !el.hasAttribute?.('disabled') &&
    el.getAttribute?.('aria-disabled') !== 'true' && !el.shadowRoot?.querySelector?.(el.tagName === 'KAT-BUTTON' ? 'button:disabled' : 'input:disabled, select:disabled');
  const deepList = (sel, root) => dedupeShadowControls(window.AMZ_KATANA_DOM.queryAllVisibleDeep(sel, root));
  const textOf = el => tidy(el && (window.AMZ_KATANA_DOM.getDeepText(el) || el.getAttribute?.('label') || el.textContent));
  const isRadio = el => /^(KAT-RADIOBUTTON|KAT-RADIO-GROUP)$/.test(el?.tagName) ||
    el?.type === 'radio' || el?.getAttribute?.('role') === 'radio';
  const isDropdown = el => /^(KAT-DROPDOWN|KAT-SELECT|KAT-COMBOBOX|SELECT)$/.test(el?.tagName) || el?.getAttribute?.('role') === 'combobox';
  const isPredictive = el => el?.tagName === 'KAT-PREDICTIVE-INPUT';
  const blueprintEnabled = attr => Boolean(attr?.blueprintId) || Array.isArray(attr?.fieldInstructions);
  const planOf = task => blueprintEnabled(task?.attributes) && task.attributes.variationPlan?.hasVariations &&
    task.attributes.variationPlan.axes?.length ? task.attributes.variationPlan : null;
  const titleLimit = task => Number(task?.attributes?.titlePolicy?.maxChars) || 75;

  function ensurePageSafe() {
    const guard = window.AMZ_KATANA_DOM.detectAuthOrCaptchaBlock();
    if (guard.blocked) {
      const error = new Error(guard.reason);
      error.blockedResult = { ok: false, blockedByAuthOrCaptcha: true, blockReason: guard.reason };
      throw error;
    }
  }

  function inRoot(el, root) {
    if (root === document) return true;
    for (let cur = el; cur; cur = up(cur)) if (cur === root || root.contains?.(cur)) return true;
    return false;
  }

  function locateInstruction(ins, scope, kinds, excludedControl = null) {
    const dom = window.AMZ_KATANA_DOM;
    const id = tidy(ins.selectorId).replace(/^#/, '');
    const usable = el => el !== excludedControl && enabled(el) && inRoot(el, scope);
    if (id) {
      const el = document.getElementById(id);
      if (usable(el)) return el;
      const shadowHit = dom.queryAllVisibleDeep('[id]', scope).find(e => e.id === id && usable(e));
      if (shadowHit) return shadowHit;
    }
    const labels = (ins.amazonLabels || []).concat(ins.labelZh || '').map(cleanFieldLabel).filter(Boolean);
    if (!labels.length) return null;
    for (const kind of kinds) {
      const hit = dom.findControlByLabels(labels, kind, scope, { excludeLabels: ins.excludeLabels || [] });
      if (usable(hit)) return hit;
    }
    return null;
  }

  function radioGroup(ctrl, scope) {
    if (ctrl.tagName === 'KAT-RADIO-GROUP' || ctrl.getAttribute?.('role') === 'radiogroup') return ctrl;
    const name = ctrl.name || ctrl.getAttribute?.('name');
    for (let row = up(ctrl); row && row !== document.body && row !== scope; row = up(row)) {
      if (row.tagName === 'KAT-RADIO-GROUP' || row.getAttribute?.('role') === 'radiogroup') return row;
      const all = deepList(BP_RADIO, row);
      const top = all.filter(el => !all.some(other => other !== el && (other.contains?.(el) || up(el) === other)));
      const distinctVals = new Set(top.map(radioValue).filter(Boolean)).size;
      if (top.length > 1 && distinctVals > 1) {
        const names = new Set(top.map(x => x.name || x.getAttribute?.('name')).filter(Boolean));
        if (names.size > 1 && !name) return null;
        return row;
      }
    }
    // Native radios can be direct siblings without a row wrapper.
    if (name && deepList(BP_RADIO, scope).some(x => x !== ctrl && (x.name || x.getAttribute?.('name')) === name)) return scope;
    return null;
  }

  function radioContext(ctrl, group, root) {
    const ctx = findFieldRowContext(ctrl, root);
    const notChoiceText = s => {
      const t = tidy(s);
      if (!t || /^(?:是|否|yes|no|true|false)$/i.test(t)) return '';
      if (/^(?:kat-box|kat-radio-group|div|span|section|fieldset|popoverWrapper)$/i.test(t)) return '';
      return t;
    };
    const direct = notChoiceText(group !== root && (group.getAttribute?.('label') || group.getAttribute?.('aria-label')));
    const caption = group !== root && deepList('kat-label, label, legend, [role="heading"]', group)
      .find(label => !label.contains(ctrl) && !deepList(BP_RADIO, label).length &&
        !/^(?:是|否|yes|no|true|false)$/i.test(textOf(label)));
    const rawCaption = notChoiceText(caption && (caption.getAttribute?.('text') || textOf(caption)));
    const raw = direct || rawCaption || notChoiceText(ctx.label) || '';
    return { label: cleanFieldLabel(raw) || ctrl.getAttribute?.('name') || ctrl.id || 'radio', required: ctx.required || /[＊*]/.test(raw || '') ||
      Boolean(caption?.hasAttribute?.('required') || caption?.getAttribute?.('emphasis') === 'required' || hasRequiredCssIndicator(caption)),
      helpText: ctx.helpText || '' };
  }

  function radioValue(el) {
    return tidy(el.getAttribute?.('label') || el.getAttribute?.('aria-label') ||
      el.labels?.[0]?.textContent || el.closest?.('label')?.textContent || textOf(el) || el.value || el.getAttribute?.('value'));
  }

  function radioOptions(ctrl, group) {
    const name = ctrl.name || ctrl.getAttribute?.('name');
    const options = deepList(BP_RADIO, group);
    if (name && ctrl.tagName !== 'KAT-RADIO-GROUP') {
      const byName = options.filter(x => (x.name || x.getAttribute?.('name')) === name);
      if (byName.length >= 2) return byName;
      if (group && group !== document && group !== document.body && options.length >= 2) return options;
      return byName.length ? byName : options;
    }
    return options;
  }

  function checkedRadio(el) {
    return el.checked === true || el.getAttribute?.('aria-checked') === 'true' ||
      (el.checked == null && el.hasAttribute?.('checked') && el.getAttribute('checked') !== 'false');
  }

  async function fillRadio(ins, scope) {
    const dom = window.AMZ_KATANA_DOM;
    let ctrl = locateInstruction(ins, scope, ['kat-radio-group, [role="radiogroup"]', 'radio']);
    if (!ctrl) {
      const labels = (ins.amazonLabels || []).concat(ins.labelZh || '').map(folded).filter(Boolean);
      ctrl = deepList(BP_RADIO, scope).find(el => {
        const group = radioGroup(el, scope);
        return group && labels.includes(folded(radioContext(el, group, scope).label));
      });
    }
    if (!ctrl) return false;
    const group = radioGroup(ctrl, scope);
    if (!group) return false;
    const value = tidy(ins.value);
    const targets = /^(yes|true|是)$/i.test(value) ? ['是', 'Yes', 'true'] :
      /^(no|false|否)$/i.test(value) ? ['否', 'No', 'false'] : [value];
    const choices = radioOptions(ctrl, group);
    if (!choices.length) return ctrl.tagName === 'KAT-RADIO-GROUP' && dom.selectRadio(targets, group);
    const matches = choices.filter(el => enabled(el) && [radioValue(el), el.value, el.getAttribute?.('value')]
      .some(x => targets.some(t => folded(x) === folded(t))));
    if (matches.length !== 1) return false;
    const choice = matches[0];
    if (checkedRadio(choice)) return true;
    const target = choice.shadowRoot?.querySelector('label, input[type="radio"], [role="radio"]') || choice;
    target.click();
    await dom.sleep(200);
    return checkedRadio(choice) || targets.some(x => folded(group.value) === folded(x)) ||
      radioOptions(ctrl, group).some(el => checkedRadio(el) && targets.some(t => folded(radioValue(el)) === folded(t)));
  }

  async function fillMultiText(ins, scope) {
    const dom = window.AMZ_KATANA_DOM;
    const values = (Array.isArray(ins.value) ? ins.value : [ins.value]).map(tidy).filter(Boolean);
    if (!values.length) return false;
    const first = locateInstruction(ins, scope, ['input']);
    if (!first) return false;
    if (values.length === 1) return dom.setInputValue(first, values[0], scope);
    const stem = el => tidy(el.id || el.name).replace(/[-_.]\d+(?=[-_.]|$)/g, '');
    const label = el => folded(el.getAttribute?.('label') || el.getAttribute?.('aria-label'));
    const addButton = row => deepList(BP_BTNS, row).find(b => enabled(b) && /^(?:添加更多|Add more)$/i.test(textOf(b)));
    let group;
    for (let row = up(first); row && row !== document.body && row !== scope; row = up(row)) {
      const inputs = deepList(BP_INPUT, row).filter(enabled);
      const buttons = deepList(BP_BTNS, row).filter(b => /^(?:添加更多|Add more)$/i.test(textOf(b)));
      if (buttons.length > 1) break;
      if (inputs.some(x => x !== first && (stem(x) && stem(first) && stem(x) !== stem(first) ||
        label(x) && label(first) && label(x) !== label(first)))) break;
      if (buttons.length || inputs.length >= values.length) { group = row; break; }
    }
    if (!group) return false;
    const fields = () => deepList(BP_INPUT, group).filter(enabled);
    for (let i = 0; i < values.length; i++) {
      ensurePageSafe();
      if (fields().length <= i) {
        const btn = addButton(group);
        if (!btn) return false;
        btn.click();
        if (!await dom.waitFor(() => fields().length > i, 2000, 80)) return false;
      }
      const el = fields()[i];
      if (!el || !await dom.setInputValue(el, values[i], group)) return false;
    }
    return true;
  }

  async function executeFieldInstruction(ins, scope = document, opts = {}) {
    ensurePageSafe();
    const dom = window.AMZ_KATANA_DOM;
    const kind = ins.controlType || 'text';
    if (kind === 'multi_text') return fillMultiText(ins, scope);
    const value = tidy(ins.value);
    if (!value) return false;
    if (kind === 'radio') return fillRadio(ins, scope);
    if (kind === 'number_with_unit') {
      const excludeLabels = [...(ins.excludeLabels || []), ...(ins.unitAmazonLabels || [])];
      const number = locateInstruction({ ...ins, excludeLabels }, scope, ['input']);
      if (!number || isDropdown(number) || !await dom.setInputValue(number, value, scope)) return false;
      ensurePageSafe();
      const unit = { selectorId: ins.unitSelectorId, amazonLabels: ins.unitAmazonLabels };
      const ctrl = await dom.waitFor(() => locateInstruction(unit, scope, ['dropdown', 'kat-combobox'], number), 1800, 90);
      return Boolean(ctrl && tidy(ins.unitValue) && await dom.selectDropdown(ctrl, [tidy(ins.unitValue)], scope));
    }
    const kinds = kind === 'dropdown' ? ['dropdown', 'kat-combobox', 'input'] : ['input', 'dropdown', 'kat-combobox'];
    const ctrl = locateInstruction(ins, scope, kinds);
    if (!ctrl) return false;
    let ok;
    if (isPredictive(ctrl) || (kind === 'predictive' && !isDropdown(ctrl))) {
      ok = await dom.setPredictiveInput(ctrl, value, scope, { predictive: true });
    } else if (isDropdown(ctrl) || (kind === 'dropdown' && !/^(?:KAT-INPUT|KAT-TEXTAREA|INPUT|TEXTAREA)$/.test(ctrl.tagName))) {
      const exact = opts.exact ? new RegExp('^' + quoted(value) + '$', 'i') : value;
      ok = await dom.selectDropdown(ctrl, [exact], scope, { excludeLabels: ins.excludeLabels || [] });
    } else {
      ok = await dom.setInputValue(ctrl, value, scope);
    }
    if (ins.key === 'sizeClass') await dom.sleep(450);
    return Boolean(ok);
  }

  function axisLabels(axis) {
    const aliases = {
      color: ['颜色', '颜色名称', 'Color', 'Color Name', 'Colour'],
      size: ['尺码', '尺寸', 'Size', 'Size Name', '服装尺码', '裤子尺码', '塑身衣尺码', 'Apparel Size', '鞋码', 'Shoe Size'],
      itemPackageQuantity: ['包装内数量', '商品包装内数量', '包装数量', 'Item Package Quantity', 'Package Quantity'],
      numberOfItems: ['商品数量', 'Number of Items', 'Item Count'],
      sleeveType: ['袖长说明', '袖型', 'Sleeve Type'], itemLengthDescription: ['商品长度说明', '衣长说明', 'Item Length Description'],
      style: ['样式', 'Style', 'Style Name']
    };
    return [...new Set([axis.label, ...(Object.hasOwn(aliases, axis.key) ? aliases[axis.key] : []),
      axis.key.replace(/([a-z])([A-Z])/g, '$1 $2')].map(tidy).filter(Boolean))];
  }

  function activeAxisField(attr, field) {
    if (!attr.variationPlan?.hasVariations) return false;
    const norm = s => folded(s).replace(/[-_\s]/g, '');
    const label = norm(cleanFieldLabel(field.label));
    const id = norm(tidy(field.id).replace(/-\d+(?=-|$)/g, '').replace(/-value$/, ''));
    return (attr.variationPlan.axes || []).some(axis => {
      if (axisLabels(axis).some(name => [label, id].includes(norm(name)))) return true;
      if (axis.key === 'color') return /^(色彩地图|颜色映射|colou?rmap)$/.test(label) || id === 'colormap';
      if (axis.key !== 'size' || axis.drawerMode !== 'APPAREL_SIZE_DRAWER') return false;
      return /^(?:(?:塑身衣|服装|上装|下装|文胸|裤子|内衣|鞋|衬衫)?(?:尺码|尺寸)?(?:系统|体系|类别|等级|数值|值|体型(?:分类)?|身高类型)|(?:罩杯|胸围)尺码(?:数值)?|(?:apparel|shoe|shirt|pants)?(?:size)?(?:system|class|value|bodytype|heighttype)|(?:cup|band)size)$/.test(label) ||
        /^(apparelsize|shoesize|shirtsize|pantssize)/.test(id);
    });
  }

  async function executeTabInstructions(attr, tab, warnings) {
    const instructions = (attr.fieldInstructions || []).filter(ins => ins.tab === tab);
    const failed = [];
    const sizeKeys = ['sizeSystem', 'sizeClass', 'size', 'bodyType', 'heightType', 'cupSize', 'bandSize'];
    let filledSize = false;
    for (const ins of instructions) {
      ensurePageSafe();
      if (tab === 'product_details' && attr.fixedSizeInfo && sizeKeys.includes(ins.key) &&
          !attr.variationPlan?.axes?.some(a => a.key === 'size') && !ins.selectorId) {
        if (!filledSize) await fillSizeControlGroup(attr.fixedSizeInfo, document);
        filledSize = true;
        continue;
      }
      if (!await executeFieldInstruction(ins)) failed.push(ins.labelZh || ins.key);
    }
    if (failed.length) warnings.push(tab + ' 未执行成功的字段：' + failed.join('、'));
    return failed;
  }

  async function blueprintTabResult(tab, attr, warnings) {
    const failedInstructions = await executeTabInstructions(attr, tab, warnings);
    const fields = await readSchemaFields({ inspectOnly: true });
    const missingRequiredDetails = fields.filter(f => f.required && !tidy(f.currentValue) &&
      !activeAxisField(attr, f) && !/搜索任何内容|Search anything/i.test(f.label))
      .map(({ label, id, tag, isDropdown, isPredictive }) => ({ label, id, tag, isDropdown, isPredictive }));
    const missingRequired = [...new Set(missingRequiredDetails.map(f => f.label))];
    if (missingRequired.length) warnings.push(tab + ' 未填必填项：' + missingRequired.join('、'));
    return { ok: !failedInstructions.length, failedInstructions, missingRequired, missingRequiredDetails };
  }


  // ========== Tab 1: 产品识别 ==========
  async function fillProductIdentityTab(task, attr, warnings, opts = {}) {
    const dom = window.AMZ_KATANA_DOM;
    await goToTab('product_identity');

    const maxTitleChars = Number(attr.titlePolicy?.maxChars) || 75;
    const title = String(task.enTitle || '').slice(0, maxTitleChars).trim();
    const okTitle = await fillSafeInput(['商品名称', 'Item Name'], title);
    if (!okTitle) warnings.push('产品识别: 未定位到商品名称输入框');

    const useVariations = attr.hasVariations !== false && task.variants && task.variants.length > 0;
    const varToggle = dom.findControlByLabels(['此商品具有变体', 'This product has variations', 'variations'], 'checkbox');
    if (useVariations) {
      if (varToggle) {
        const flipped = await dom.setToggleState(varToggle, true, document, {
          verifyFn: () => Boolean(document.querySelector('#hub-item-box-variations'))
        });
        if (!flipped) {
          warnings.push(`产品识别: 变体开关未能激活 (${JSON.stringify(dom.getLastToggleDiag())})`);
        }
      } else {
        warnings.push('产品识别: 未定位到变体开关');
      }
    } else if (attr.hasVariations === false && varToggle) {
      await dom.setToggleState(varToggle, false, document);
      await dom.sleep(300);
    }

    if (attr.titlePolicy?.hasHighlights !== false && task.enHighlights) {
      await fillSafeInput(['商品亮点', 'Product Highlights'], String(task.enHighlights).slice(0, 125).trim());
    } else if (opts.isCopyMode) {
      await clearSafeInput(['商品亮点', 'Product Highlights']);
    }

    const noBrandToggle = dom.findControlByLabels(['此商品没有品牌名称', 'does not have a brand name'], 'checkbox');
    const isExemptVisible = () =>
      /无需提供商品编码|已针对此品牌和商品类型获得豁免|exempt/i.test(document.body?.innerText || '') ||
      dom.queryAllVisibleDeep('input, kat-input', document).some((el) =>
        /714532191586/.test(`${el.getAttribute?.('placeholder') || ''} ${el.getAttribute?.('aria-label') || ''}`) &&
        (el.disabled || el.hasAttribute?.('disabled'))
      );

    const effectiveExempt = typeof attr.gtinExempt === 'boolean'
      ? attr.gtinExempt
      : (attr.brandMode !== 'BRAND_WITH_UPC');

    if (attr.brandMode === 'GENERIC_EXEMPT') {
      if (noBrandToggle) {
        await dom.setToggleState(noBrandToggle, true);
        await dom.sleep(600);
      }
    } else {
      if (noBrandToggle) {
        await dom.setToggleState(noBrandToggle, false);
        await dom.sleep(300);
      }
      const brandOk = await fillSafeInput(['品牌名', 'Brand Name'], attr.brandName, document, { predictive: true });
      if (!brandOk && attr.brandName) warnings.push(`产品识别: 未填到品牌名 "${attr.brandName}"`);
      if (opts.isCopyMode) {
        const brandCtrl = dom.findControlByLabels(['品牌名', 'Brand Name'], 'input', document);
        const curBrand = brandCtrl ? dom.readControlValue(brandCtrl) : '';
        if (curBrand && attr.brandName && !curBrand.toLowerCase().includes(String(attr.brandName).trim().toLowerCase())) {
          await fillSafeInput(['品牌名', 'Brand Name'], attr.brandName, document, { predictive: true });
          const afterRetry = brandCtrl ? dom.readControlValue(brandCtrl) : '';
          if (afterRetry && !afterRetry.toLowerCase().includes(String(attr.brandName).trim().toLowerCase())) {
            warnings.push(`产品识别: 品牌名疑似仍残留竞品值 "${afterRetry}"，请人工核对`);
          }
        }
      }
    }

    const noIdToggle = dom.findControlByLabels(['此商品没有商品编码', "don't have a Product ID", 'do not have a Product ID'], 'checkbox');
    if (effectiveExempt) {
      if (noIdToggle) {
        const idFlipped = await dom.setToggleState(noIdToggle, true, document, { verifyFn: isExemptVisible });
        if (!idFlipped) warnings.push(`产品识别: 免商品编码开关未能激活 (${JSON.stringify(dom.getLastToggleDiag())})`);
        await dom.sleep(500);
      }
    } else {
      if (noIdToggle) {
        await dom.setToggleState(noIdToggle, false);
        await dom.sleep(300);
      }
      if (!useVariations && task.variants?.[0]?.barcode) {
        await selectSafeDropdown(['外部产品 ID', 'External Product ID', '示例： UPC'], [task.variants[0].barcodeType || 'UPC']);
        await fillSafeInput(['714532191586', '外部产品 ID', 'External Product ID'], task.variants[0].barcode);
      }
    }

    const failedInstructions = blueprintEnabled(attr)
      ? await executeTabInstructions(attr, 'product_identity', warnings) : [];

    // 点底部「继续 描述」解锁后续所有栏目（若仍禁用，退而用侧边栏点击）
    await dom.waitFor(() => {
      const btn = dom.queryAllVisibleDeep('button, kat-button', document)
        .find((b) => /继续\s*描述|Continue/i.test(String(b.textContent || b.getAttribute('label') || '')));
      return btn && !btn.disabled && !btn.hasAttribute('disabled') ? btn : null;
    }, 3500, 250);

    await dom.clickButton(['继续 描述', 'Continue']);
    await dom.waitFor(() => location.pathname.includes('/create/description'), 4500, 200);
    await dom.sleep(600);
    return blueprintEnabled(attr) ? { ok: !failedInstructions.length, failedInstructions } : true;
  }

  // ========== Tab 2: 描述 ==========
  async function fillDescriptionTab(task, warnings, opts = {}) {
    const dom = window.AMZ_KATANA_DOM;
    await goToTab('description');

    const okDesc = await fillSafeInput(['产品描述', 'Product Description'], task.enDescription);
    if (!okDesc) warnings.push('描述: 未定位到产品描述框');

    const bullets = Array.isArray(task.enBullets) ? task.enBullets.slice(0, 6) : [];
    const findBulletInputs = () =>
      dedupeShadowControls(
        dom.queryAllVisibleDeep('kat-input, kat-textarea, input[type="text"], textarea', document)
          .filter((el) => /要点|Bullet\s*Point|Breathable Leather Lining/i.test(
            `${el.getAttribute('aria-label') || ''} ${el.getAttribute('label') || ''} ${el.getAttribute('placeholder') || ''}`
          ))
      );

    let guard = 0;
    while (findBulletInputs().length < bullets.length && guard < 6) {
      const clicked = await dom.clickButton(['添加更多', 'Add more'], document);
      if (!clicked) break;
      await dom.sleep(350);
      guard++;
    }

    const bulletFields = findBulletInputs();
    for (let i = 0; i < Math.min(bullets.length, bulletFields.length); i++) {
      await dom.setInputValue(bulletFields[i], bullets[i]);
    }
    // 竞品复制模式下，清空多出来的竞品五点防止残留
    if (opts.isCopyMode && bulletFields.length > bullets.length) {
      for (let i = bullets.length; i < bulletFields.length; i++) {
        await dom.clearInputControl(bulletFields[i]);
      }
    }
    if (!bulletFields.length && bullets.length) {
      warnings.push('描述: 未定位到要点输入框');
    }

    await dom.clickButton(['继续 产品详情', 'Continue']);
    await dom.waitFor(() => location.pathname.includes('/create/product_details'), 4000, 200);
    await dom.sleep(500);
    return true;
  }

  // ========== Tab 3: 产品详情 ==========
  async function fillProductDetailsTab(task, attr, warnings, opts = {}) {
    const dom = window.AMZ_KATANA_DOM;
    const isCopyMode = Boolean(opts.isCopyMode);
    await goToTab('product_details');

    const hasSearchTerms = Boolean(String(task.enSearchTerms || '').trim());
    let clearedSiteLaunchDate = false;
    let siteLaunchDateAfter = '';

    const clearAndReadSiteLaunchDate = async () => {
      let cleared = await clearSafeInput(
        ['产品网站发布日期', '商品网站发布日期', '网站发布日期', '产品发布日期', 'Product Site Launch Date', 'Site Launch Date', 'Launch Date'],
        document
      );
      if (!cleared) {
        const psldWrap = document.querySelector('#product_site_launch_date-0-value');
        if (psldWrap) {
          const psldCtrl = dom.queryAllVisibleDeep('kat-date-picker, kat-datepicker, kat-input, input', psldWrap)[0];
          if (psldCtrl) cleared = await dom.clearInputControl(psldCtrl, psldWrap);
        }
      }
      const psldWrapAfter = document.querySelector('#product_site_launch_date-0-value');
      const psldCtrlAfter = psldWrapAfter
        ? dom.queryAllVisibleDeep('kat-date-picker, kat-datepicker, kat-input, input', psldWrapAfter)[0]
        : dom.findControlByLabels(['产品网站发布日期', 'Product Site Launch Date'], 'input', document);
      const afterVal = psldCtrlAfter ? dom.readControlValue(psldCtrlAfter) : '';
      return { cleared, afterVal };
    };

    const manufacturerVal = attr.brandMode === 'GENERIC_EXEMPT'
      ? 'Generic'
      : (String(attr.brandName || '').trim() || 'Generic');

    // 仅在复制模式或需要写后台搜索词时短暂展开「全部」完成清理与隐藏字段防残留，随后立即切回「仅必填项」
    if (isCopyMode || hasSearchTerms) {
      await selectAttributeFilter('all');
      const sdRes = await clearAndReadSiteLaunchDate();
      clearedSiteLaunchDate = sdRes.cleared;
      siteLaunchDateAfter = sdRes.afterVal;
      if (isCopyMode) {
        await fillSafeInputIfNeeded(['型号', 'Model Number'], attr.modelName || task.styleNo, document, { forceOverwrite: true, excludeLabels: ['型号名称', 'Model Name'] }, isCopyMode);
        await fillSafeInputIfNeeded(['零件编号', 'Part Number'], attr.modelName || task.styleNo, document, { forceOverwrite: true }, isCopyMode);
        await fillSafeInputIfNeeded(['制造商', 'Manufacturer'], manufacturerVal, document, { forceOverwrite: true }, isCopyMode);
      }
      if (hasSearchTerms) {
        await fillSafeInputIfNeeded(['搜索关键字', '通用关键词', 'Generic Keyword', 'Search Terms'], task.enSearchTerms, document, { forceOverwrite: true }, isCopyMode);
      }
    }

    // 核心策略：产品详情页只选择「仅必填项」
    await selectAttributeFilter('required');
    await dom.sleep(500);

    if (!isCopyMode && !hasSearchTerms) {
      const sdRes = await clearAndReadSiteLaunchDate();
      clearedSiteLaunchDate = sdRes.cleared;
      siteLaunchDateAfter = sdRes.afterVal;
    }
    if (siteLaunchDateAfter) {
      warnings.push(`产品详情: 产品网站发布日期未能清空 (当前值: ${siteLaunchDateAfter})`);
    }

    if (blueprintEnabled(attr)) {
      const result = await blueprintTabResult('product_details', attr, warnings);
      return { ...result, filterMode: 'required', clearedSiteLaunchDate, siteLaunchDateAfter };
    }

    // 1. 仅以下固定默认项由软件自动填写（均强制写入防止竞品残留）
    await fillSafeInputIfNeeded(['型号名称', 'Model Name'], attr.modelName || task.styleNo, document, { forceOverwrite: true }, isCopyMode);
    await fillSafeInputIfNeeded(['制造商', 'Manufacturer'], manufacturerVal, document, { forceOverwrite: true }, isCopyMode);
    await fillSafeInputIfNeeded(['部门名称', 'Department Name', 'Department'], attr.department || 'Womens', document, { forceOverwrite: true }, isCopyMode);
    const genderOk = await selectSafeDropdownIfNeeded(['目标性别', 'Target Gender'], [attr.targetGender || 'Female'], document, { forceOverwrite: true }, isCopyMode);
    if (!genderOk) {
      await fillSafeInputIfNeeded(['目标性别', 'Target Gender'], attr.targetGender || 'Female', document, { forceOverwrite: true }, isCopyMode);
    }
    await fillSafeInputIfNeeded(['年龄范围说明', 'Age Range Description'], attr.ageRangeDescription || 'Adult', document, { forceOverwrite: true }, isCopyMode);
    await fillSafeInputIfNeeded(['保養說明', '保养说明', 'Care Instructions'], attr.careInstructions || 'Hand Wash Only', document, { forceOverwrite: true }, isCopyMode);

    // 2. 其余所有带 * 必填项严格读取表格非空值写入（表格未填时不硬编码假值）
    async function fillExcelRequiredAttr(labels, val, fillOpts = {}) {
      const cleanVal = String(val ?? '').trim();
      if (!cleanVal) return false;
      const mergedOpts = { forceOverwrite: true, excludeLabels: fillOpts.excludeLabels };
      let ok = false;
      if (fillOpts.dropdownFirst) {
        ok = await selectSafeDropdownIfNeeded(labels, [cleanVal], document, mergedOpts, isCopyMode);
        if (!ok) ok = await fillSafeInputIfNeeded(labels, cleanVal, document, mergedOpts, isCopyMode);
      } else {
        ok = await fillSafeInputIfNeeded(labels, cleanVal, document, mergedOpts, isCopyMode);
        if (!ok) ok = await selectSafeDropdownIfNeeded(labels, [cleanVal], document, mergedOpts, isCopyMode);
      }
      if (!ok && fillOpts.fallbackSelector) {
        const directEl = document.querySelector(fillOpts.fallbackSelector);
        if (directEl) {
          if (/^(?:KAT-DROPDOWN|KAT-COMBOBOX|SELECT)$/i.test(directEl.tagName)) {
            ok = await dom.selectDropdown(directEl, [cleanVal], document, mergedOpts);
          } else if (directEl.tagName === 'KAT-PREDICTIVE-INPUT') {
            ok = await dom.setPredictiveInput(directEl, cleanVal, document);
          } else {
            ok = await dom.setInputValue(directEl, cleanVal, document);
          }
        }
      }
      return ok;
    }

    const LEGACY_CLOSURE_MAP = { 'Hook and Eye': 'Hook & Eye', 'Front Closure': 'Clips' };
    const LEGACY_WIRE_MAP = { 'Wire-Free': 'Wire Free' };
    const LEGACY_STRAP_MAP = { Basic: 'Non-Adjustable' };
    const LEGACY_ITEM_STYLE_MAP = { 'Full Coverage': 'Full-Coverage', Minimizer: 'Minimiser' };
    const LEGACY_BACK_MAP = { Strappy: 'Strappy Back', 'Open Back': 'Backless', 'Straight Back': 'U-Back' };
    const LEGACY_BRA_DESIGN_MAP = {
      Everyday: 'T-Shirt',
      Wirefree: 'Bralette',
      'Wire-Free': 'Bralette',
      Molded: 'Contour',
      Seamless: 'T-Shirt',
      'Lightly Lined': 'Contour',
      Padded: 'Contour'
    };

    const styleExclude = ['腰围款式', '背部样式', '商品款式', '领口样式', '袖型', 'Rise Style', 'Back Style', 'Bra Style', 'Neck Style', 'Sleeve Style', 'Toe Style'];
    await fillExcelRequiredAttr(['面料类型', 'Fabric Type'], attr.fabricType, { fallbackSelector: '#fabric_type-0-value' });
    await fillExcelRequiredAttr(['风格', 'Style'], attr.styleName, { excludeLabels: styleExclude, fallbackSelector: '#style-0-value' });
    await fillExcelRequiredAttr(['商品款式', 'Bra Style', 'Item Style', 'Underwear Style'], LEGACY_ITEM_STYLE_MAP[attr.itemStyle] || attr.itemStyle, { fallbackSelector: '#item_styling-0-value' });
    await fillExcelRequiredAttr(['特殊尺寸', 'Special Size'], attr.specialSize);

    if (Number(attr.unitCount) > 0) {
      await fillExcelRequiredAttr(['单位计数', 'Unit Count'], String(attr.unitCount), { excludeLabels: ['单位计数类型', 'Unit Count Type'] });
      await fillExcelRequiredAttr(['单位计数类型', 'Unit Count Type'], attr.unitCountType || 'Count', { dropdownFirst: true });
    }

    const closureText = LEGACY_CLOSURE_MAP[attr.closureType] || attr.closureType || '';
    const wireText = LEGACY_WIRE_MAP[attr.underwireType] || attr.underwireType || '';
    const strapText = LEGACY_STRAP_MAP[attr.strapType] || attr.strapType || '';
    const backText = LEGACY_BACK_MAP[attr.backStyle] || attr.backStyle || '';
    const braDesignText = LEGACY_BRA_DESIGN_MAP[attr.braDesign] || attr.braDesign || '';
    await fillExcelRequiredAttr(['扣合類型', '闭合类型', 'Closure Type'], closureText, { fallbackSelector: '#closure-0-type-0-value' });
    await fillExcelRequiredAttr(['肩带类型', 'Strap Type'], strapText, { fallbackSelector: '#strap_type-0-value' });
    await fillExcelRequiredAttr(['内衣类型', 'Underwire Type'], wireText, { fallbackSelector: '#underwire_type-0-value' });
    await fillExcelRequiredAttr(['背部样式', 'Back Style'], backText, { fallbackSelector: '#back-0-style-0-value' });
    await fillExcelRequiredAttr(['胸罩设计', 'Bra Design'], braDesignText, { dropdownFirst: true, fallbackSelector: '#bra_design-0-value' });
    await fillExcelRequiredAttr(['腰型', '腰围款式', 'Rise Style'], attr.riseStyle);

    // 2.5 若为单品无变体或单轴变体（仅尺码 / 仅颜色），在产品详情页补填非变体轴对应的固定颜色或固定尺码
    const useVariations = attr.hasVariations !== false && task.variants && task.variants.length > 0;
    if ((!useVariations || task.variationTheme === 'SIZE_NAME') && attr.fixedColor?.enColor) {
      const colorMapEl = document.querySelector('#color-0-standardized_values-0');
      const mapRect = colorMapEl?.getBoundingClientRect?.();
      let okMap = false;
      if (colorMapEl && mapRect && mapRect.width > 0 && mapRect.height > 0) {
        okMap = await dom.setPredictiveInput(colorMapEl, attr.fixedColor.colorMap, document);
      }
      if (!okMap) {
        okMap = await fillSafeInput(['色彩地图', 'Color Map'], attr.fixedColor.colorMap, document, { predictive: true });
      }
      if (!okMap) {
        await selectSafeDropdown(['色彩地图', 'Color Map'], [attr.fixedColor.colorMap], document);
      }

      const colorValEl = document.querySelector('#color-0-value');
      const valRect = colorValEl?.getBoundingClientRect?.();
      let okColor = false;
      if (colorValEl && valRect && valRect.width > 0 && valRect.height > 0) {
        okColor = await dom.setInputValue(colorValEl, attr.fixedColor.enColor, document);
      }
      if (!okColor) {
        await fillSafeInput(['颜色', 'Color'], attr.fixedColor.enColor, document, { excludeLabels: ['色彩地图', 'Color Map'] });
      }
    }
    if ((!useVariations || task.variationTheme === 'COLOR_NAME') && attr.fixedSizeInfo) {
      await fillSizeControlGroup(attr.fixedSizeInfo, document);
    }

    // 3. 在「仅必填项」视图下自动扫描是否仍有为空的带 * 必填项，便于客户精准补表
    const missingRequired = [];
    const missingRequiredDetails = [];
    try {
      const rootScope = document.querySelector('#root') || document.body;
      const starEls = dom.queryAllVisibleDeep('span, div, label, p', rootScope).filter((el) => {
        if (el.closest?.('#desktopSidebarHeader, #attribute-filter-button, [id^="hub-item-box-"]')) return false;
        return /^(?:[＊*]|[＊*].*|.*[＊*])$/.test(String(el.textContent || '').trim()) && (!el.children || el.children.length === 0);
      });
      const hasVars = Boolean(useVariations);
      const colorIsVar = hasVars && task.variationTheme !== 'SIZE_NAME';
      const sizeIsVar = hasVars && task.variationTheme !== 'COLOR_NAME';
      const seenLabels = new Set();
      for (const starEl of starEls) {
        let row = starEl.parentElement;
        let rowLabel = '';
        let controls = [];
        for (let d = 0; d < 6 && row && row !== rootScope; d++) {
          const foundCtrls = dom.queryAllVisibleDeep('kat-input, kat-textarea, kat-dropdown, select, input:not([type="hidden"]), textarea', row)
            .filter((c) => !c.disabled && !c.hasAttribute?.('disabled'));
          if (foundCtrls.length >= 1 && foundCtrls.length <= 3) {
            controls = foundCtrls;
            const texts = dom.queryAllVisibleDeep('span, label, div, p', row)
              .map((t) => String(t.textContent || '').replace(/[*\s]+/g, ' ').trim())
              .filter((t) => t && t !== '*' && t !== '反馈' && t.length <= 30);
            rowLabel = texts[0] || '';
            break;
          }
          if (foundCtrls.length > 3) break;
          row = row.parentElement;
        }
        if (!controls.length || !rowLabel || seenLabels.has(rowLabel)) continue;
        if (/搜索任何内容|Search/i.test(rowLabel)) continue;
        if (colorIsVar && /^(?:颜色|色彩地图|Color|Color Map)$/i.test(rowLabel)) continue;
        if (sizeIsVar && /^(?:塑身衣尺码.*|服装尺码.*|Apparel Size.*)$/i.test(rowLabel)) continue;
        const anyFilled = controls.some((c) => Boolean(dom.readControlValue(c)));
        if (!anyFilled) {
          seenLabels.add(rowLabel);
          missingRequired.push(rowLabel);
          const ctrl = controls[0];
          missingRequiredDetails.push({ label: rowLabel, id: ctrl.id || '', tag: ctrl.tagName.toLowerCase(),
            isDropdown: isDropdown(ctrl) || isPredictive(ctrl), isPredictive: isPredictive(ctrl) });
        }
      }
      if (missingRequired.length) {
        warnings.push(`产品详情: 以下带*必填项在表格未填且页面仍为空，请补充表格: ${missingRequired.join('、')}`);
      }
    } catch {}

    return { ok: true, filterMode: 'required', clearedSiteLaunchDate, siteLaunchDateAfter, missingRequired, missingRequiredDetails };
  }

  // ========== Tab 4: 变种三步向导 + 抽屉五级尺码 & 颜色 ==========
  // 通用变体。显示顺序、轴值和配图分组由任务快照决定。
  function axisValue(v, axis) {
    for (const value of [v.axisValues?.[axis.key], v[axis.key],
      axis.key === 'size' ? (v.sizeInfo?.displaySize || v.rawSize) : axis.key === 'color' ? v.enColor : '']) {
      if (tidy(value)) return tidy(value);
    }
    return '';
  }

  function axisChoices(v, a) {
    const primary = axisValue(v, a);
    if (!primary) return [];
    const aliases = a.drawerMode === 'APPAREL_SIZE_DRAWER' ?
      [v.sizeInfo?.sizeValue, v.sizeInfo?.displaySize, v.rawSize] : [];
    return [...new Set([primary, ...aliases].map(folded).filter(Boolean))];
  }

  function boundedValue(text, value) {
    if (!value) return false;
    const pattern = quoted(folded(value)).replace(/ +/g, '\\s+');
    return new RegExp('(?:^|[^\\p{L}\\p{N}._-])' + pattern + '(?=$|[^\\p{L}\\p{N}._-])', 'u').test(folded(text));
  }

  function matchesAxes(v, text, plan, title = false) {
    const header = title ? text : String(text || '').split(/(?:商品名称|Item Name|SKU|外部产品\s*ID|External Product ID|您的价格|Your Price|库存数量|Stock Quantity)\s*[:：]/i)[0];
    const tokens = header.split(/[|｜\n\r,，;；]+/).map(x => folded(x.replace(/^.*?[:：]\s*/, ''))).filter(Boolean);
    const seen = new Set();
    for (const axis of plan.axes) {
      const choices = axisChoices(v, axis);
      if (!choices.length) return false;
      const index = tokens.findIndex((token, i) => !seen.has(i) && choices.includes(token));
      if (index >= 0) { seen.add(index); continue; }
      if (axis.drawerMode === 'APPAREL_SIZE_DRAWER' && v.sizeInfo?.mode === 'BRA_BAND_CUP' &&
        tokens.includes(folded(v.sizeInfo.bandSize)) && tokens.includes(folded(v.sizeInfo.cupSize))) continue;
      if (!title && (tokens.length > 1 || seen.size)) return false;
      if (!choices.some(value => boundedValue(header, value))) return false;
    }
    return true;
  }

  function uniqueVariant(variants, text, plan) {
    const hits = variants.filter(v => matchesAxes(v, text, plan));
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) {
      const bySku = hits.filter(v => v.childSku && boundedValue(text, v.childSku));
      if (bySku.length === 1) return bySku[0];
    }
    return null;
  }

  function cardMatches(task, variant, text) {
    const plan = planOf(task);
    return plan ? uniqueVariant(task.variants, text, plan) === variant :
      matchVariantToText(variant, text, task.variationTheme);
  }

  function imageKeys(task, variant) {
    const plan = planOf(task);
    const keys = plan ? [variant.imageGroupKey, variant.cnColor, variant.axisValues?.[plan.imageGroupAxisKey], '__DEFAULT__']
      : [variant.cnColor, '__DEFAULT__'];
    return [...new Set(keys.map(tidy).filter(Boolean))];
  }

  function variantStep(n) {
    const re = n === 1 ? /1[.、]?\s*(?:选择变体主题|Select variation theme)/i :
      /2[.、]?\s*(?:添加变体选项|Add variation options)/i;
    return deepList('[role="listitem"], li', document).find(el => re.test(textOf(el))) || document;
  }

  function findThemeControl() {
    const root = variantStep(1);
    const labels = ['变体主题', 'Variation theme'];
    return locateInstruction({ amazonLabels: labels }, root, ['dropdown', 'kat-combobox']) ||
      deepList('kat-dropdown, kat-combobox, kat-select, select', root).find(el => enabled(el) && /variation[_-]?theme/i.test(el.id || el.name || ''));
  }

  function exactThemeRegex(plan) {
    const sep = '\\s*[+＋/／]\\s*';
    const literal = plan.themeLabel.split(/[+＋/／]/).map(x => quoted(tidy(x))).join(sep);
    const forms = plan.axes.map(a => '(?:' + axisLabels(a).map(quoted).join('|') + ')');
    const patterns = [literal, forms.join(sep)];
    if (forms.length === 2) patterns.push([...forms].reverse().join(sep));
    return new RegExp('^(?:' + patterns.join('|') + ')$', 'i');
  }

  function findAxisCard(axis) {
    const labels = axisLabels(axis).map(folded);
    const choices = [];
    for (const el of deepList('div, section, li, kat-box, kat-card, [data-axis]', variantStep(2))) {
      const actions = deepList(BP_BTNS, el).filter(b => /^(?:编辑|添加|Edit|Add)$/i.test(textOf(b)) && enabled(b));
      if (actions.length !== 1) continue;
      const text = folded(textOf(el));
      const direct = folded(el.getAttribute?.('data-axis'));
      const name = folded(text.replace(/(?:添加|编辑|add|edit)$/i, '').replace(/[:：*]+$/, ''));
      const score = direct === folded(axis.key) || labels.includes(name) ? 3 :
        deepList('label, kat-label, h3, h4, strong, span', el).some(x => labels.includes(folded(cleanFieldLabel(textOf(x))))) ? 2 :
          labels.some(x => text.startsWith(x + ' ') || text.startsWith(x + ':') || text.startsWith(x + '：')) ? 1 : 0;
      if (score) choices.push({ el, action: actions[0], score, length: text.length });
    }
    choices.sort((a, b) => b.score - a.score || a.length - b.length);
    if (!choices.length || choices.some(c => c.score === choices[0].score && c.action !== choices[0].action)) return null;
    return choices[0].el;
  }

  function chipHasAxisValue(text, v, axis) {
    const clean = text.replace(/(?:忽略|删除|移除|Dismiss|Delete|Remove|×|✕)\s*$/i, '');
    const tokens = clean.split(/[|｜]/).map(folded);
    if (axis.drawerMode === 'APPAREL_SIZE_DRAWER' && v.sizeInfo?.mode === 'BRA_BAND_CUP')
      return tokens.includes(folded(v.sizeInfo.bandSize)) && tokens.includes(folded(v.sizeInfo.cupSize)) ||
        tokens.includes(folded(axisValue(v, axis)));
    return axisChoices(v, axis).some(x => tokens.includes(x));
  }

  async function fillAxisControl(panel, axis, v) {
    const dom = window.AMZ_KATANA_DOM;
    const value = axisValue(v, axis);
    if (axis.drawerMode === 'APPAREL_SIZE_DRAWER') {
      const band = /^(\d{2})\s*([a-h]{1,3})$/i.exec(value);
      const info = v.sizeInfo || (band ? { mode: 'BRA_BAND_CUP', bandSize: band[1], cupSize: band[2] } :
        { mode: 'ALPHA', sizeValue: value });
      return fillSizeControlGroup(info, panel);
    }
    const color = axis.drawerMode === 'COLOR_MAP_TEXT';
    const mapLabels = ['色彩地图', '颜色映射', 'Color Map'];
    const map = color && locateInstruction({ amazonLabels: mapLabels }, panel, ['input', 'dropdown', 'kat-combobox']);
    if (map) {
      const mapped = v.colorMap || value;
      const ok = isDropdown(map) && !isPredictive(map) ? await dom.selectDropdown(map, [mapped], panel) :
        await dom.setPredictiveInput(map, mapped, panel);
      if (!ok) return false;
    }
    const dropdown = axis.drawerMode === 'GENERIC_DROPDOWN';
    const labels = axisLabels(axis);
    const ins = { amazonLabels: labels, excludeLabels: color ? mapLabels : [] };
    let ctrl = locateInstruction(ins, panel, dropdown ? ['dropdown', 'kat-combobox', 'input'] : ['input', 'dropdown', 'kat-combobox'], map);
    if (!ctrl) {
      const controls = schemaControls(panel).filter(el => !isRadio(el) && el !== map);
      if (controls.length === 1) ctrl = controls[0];
    }
    if (!ctrl) return false;
    if (isPredictive(ctrl)) return dom.setPredictiveInput(ctrl, value, panel);
    if (isDropdown(ctrl)) return dom.selectDropdown(ctrl, [new RegExp('^' + quoted(value) + '$', 'i')], panel);
    return dom.setInputValue(ctrl, value, panel);
  }

  async function addAxisOptions(axis, variants, copyMode) {
    const dom = window.AMZ_KATANA_DOM;
    const unique = new Map();
    for (const v of variants) {
      const key = folded(axisValue(v, axis));
      if (!key) throw new Error('变体轴缺少值：' + axis.label);
      if (!unique.has(key)) unique.set(key, v);
    }
    const card = await dom.waitFor(() => findAxisCard(axis), 3500, 120);
    ensurePageSafe();
    if (!card || !await dom.clickButton(['编辑', '添加', 'Edit', 'Add'], card, { exact: true }))
      throw new Error('未唯一定位变体选项卡：' + axis.label);
    const panel = await dom.waitFor(() => dom.findActivePanel(/添加变体详情|Add variation details/i) ||
      deepList('kat-side-panel', document).at(-1), 4500, 140);
    ensurePageSafe();
    if (!panel) throw new Error('未打开抽屉：' + axis.label);
    const selected = v => getAddedDrawerOptionChips(panel).some(chip => chipHasAxisValue(textOf(chip), v, axis));
    if (copyMode) await cleanupDrawerPrePopulatedChips(panel, text =>
      [...unique.values()].some(v => chipHasAxisValue(text, v, axis)));
    let added = 0;
    for (const v of unique.values()) {
      ensurePageSafe();
      if (selected(v)) continue;
      if (!await fillAxisControl(panel, axis, v)) throw new Error('未填入变体选项：' + axis.label);
      const ready = await dom.waitFor(() => deepList(BP_BTNS, panel)
        .find(b => enabled(b) && /^(?:添加|Add)$/i.test(textOf(b))), 4500, 120);
      ensurePageSafe();
      if (!ready || !await dom.clickButton(['添加', 'Add'], panel, { exact: true }))
        throw new Error('添加按钮不可用：' + axis.label);
      await dom.sleep(350);
      const accepted = await dom.waitFor(() => selected(v), 1600, 100);
      if (!accepted) throw new Error('未能核对已添加的选项：' + axis.label + ' ' + axisValue(v, axis));
      added++;
    }
    ensurePageSafe();
    if (!await dom.clickButton(['完成', 'Done'], panel, { exact: true })) throw new Error('抽屉无法完成：' + axis.label);
    await dom.sleep(450);
    return { key: axis.key, count: unique.size, added };
  }

  async function fillPlanVariations(task, groups, warnings, isCopyMode) {
    const dom = window.AMZ_KATANA_DOM;
    const plan = planOf(task);
    const pattern = exactThemeRegex(plan);
    const step1 = variantStep(1);
    let ctrl = findThemeControl();
    const currentMatches = () => deepList('span, strong, p, label, kat-tag', step1).some(el => pattern.test(textOf(el)));
    if (!ctrl && !currentMatches() && step1 !== document) {
      await dom.clickButton(['编辑', 'Edit'], step1, { exact: true });
      ctrl = await dom.waitFor(findThemeControl, 2200, 100);
    }
    ensurePageSafe();
    if (ctrl) {
      // Katana 内部有子串回退，先用反向白名单约束，再按官方文本精确匹配。
      const excludeRegex = new RegExp('^(?!' + pattern.source + ')', 'i');
      if (!await dom.selectDropdown(ctrl, [plan.themeLabel, pattern], document, { excludeRegex }))
        throw new Error('未找到对应变体主题：' + plan.themeLabel);
      await dom.sleep(350);
      ensurePageSafe();
      const step = variantStep(1);
      if (step === document) throw new Error('无法限定变体主题确认区域');
      await dom.clickButton(['确认', 'Confirm'], step, { exact: true });
      await dom.sleep(600);
    } else if (!currentMatches()) throw new Error('无法核对变体主题：' + plan.themeLabel);
    const axes = [];
    for (const axis of plan.axes) axes.push(await addAxisOptions(axis, task.variants, isCopyMode));
    ensurePageSafe();
    const step2 = variantStep(2);
    if (step2 === document) throw new Error('无法限定变体选项确认区域');
    await dom.clickButton(['确认', 'Confirm'], step2, { exact: true });
    const parent = await dom.waitFor(() => dom.findActivePanel(/确认父商品名称|Confirm parent/i), 3500, 200);
    ensurePageSafe();
    if (parent) {
      await fillSafeInput(['商品名称', 'Item Name'], String(task.enTitle || '').slice(0, titleLimit(task)), parent);
      await dom.clickButton(['确认', 'Confirm'], parent, { exact: true });
      await dom.sleep(800);
    }
    const result = await fillVariationsStep3Cards(task, groups || [], warnings, isCopyMode);
    return { ok: true, step2Diag: { axes }, addedSizes: axes.find(a => a.key === 'size')?.count || 0,
      addedColors: axes.find(a => a.key === 'color')?.count || 0, ...result };
  }

  function matchVariantToText(variant, cardText, variationTheme = '', plan = null) {
    if (plan?.axes?.length) return matchesAxes(variant, cardText, plan);
    const raw = String(cardText || '');
    if (variant?.childSku && raw.includes(variant.childSku)) {
      return true;
    }
    const lower = raw.toLowerCase();
    const tokens = raw
      .split(/[|｜\r\n]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const hasExactToken = (val) => {
      const target = String(val || '').trim().toLowerCase();
      if (!target) return false;
      return tokens.some((tok) => tok === target);
    };

    const needColor = variationTheme !== 'SIZE_NAME';
    const needSize = variationTheme !== 'COLOR_NAME';

    if (needColor) {
      const enCol = String(variant.enColor || '').trim().toLowerCase();
      const mapCol = String(variant.colorMap || '').trim().toLowerCase();
      const colorHit = hasExactToken(enCol) || hasExactToken(mapCol) || (enCol.length >= 3 && lower.includes(enCol));
      if (!colorHit) return false;
    }

    if (needSize) {
      const sz = variant.sizeInfo || {};
      if (sz.mode === 'BRA_BAND_CUP') {
        const band = String(sz.bandSize || '').trim().toLowerCase();
        const cup = String(sz.cupSize || '').trim().toLowerCase();
        const braHit = (hasExactToken(band) || new RegExp(`(?:^|[^0-9])${band}(?:$|[^0-9])`).test(lower)) &&
          (hasExactToken(cup) || hasExactToken(`${band}${cup}`));
        if (!braHit) return false;
      } else {
        const sv = String(sz.sizeValue || sz.displaySize || variant.rawSize || '').trim().toLowerCase();
        const escSv = sv.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const szHit = Boolean(sv) && (hasExactToken(sv) || (sv.length >= 2 && new RegExp(`(?:^|[^a-z0-9-])${escSv}(?:$|[^a-z0-9-])`).test(lower)));
        if (!szHit) return false;
      }
    }
    return needColor || needSize;
  }

  function getAddedDrawerOptionChips(panel) {
    if (!panel) return [];
    const dom = window.AMZ_KATANA_DOM;
    const btns = dedupeShadowControls(dom.queryAllVisibleDeep('button, kat-button', panel));
    const btnText = (b) => String(dom.getDeepText(b) || b.getAttribute?.('label') || b.textContent || '').replace(/\s+/g, ' ').trim();
    const addBtn = btns.find((b) => /^(?:添加|Add)$/i.test(btnText(b)));
    const addedHeading = !addBtn
      ? dom.queryAllVisibleDeep('div, span, p, label, strong', panel).find((el) => /^(?:已添加选项|Added options?)[:：]?$/i.test(dom.getDeepText(el).trim()))
      : null;
    const doneBtn = btns.find((b) => /^(?:完成|Done)$/i.test(btnText(b)));

    const anchorEl = addBtn || addedHeading;
    if (!anchorEl) return [];
    const minTop = anchorEl.getBoundingClientRect().bottom;
    if (!minTop || minTop <= 0) return [];
    const maxBottom = doneBtn ? doneBtn.getBoundingClientRect().top : Infinity;

    const dismissMatchRe = /忽略|移除|删除|Dismiss|Remove|Delete/i;
    const getDismissChild = (el) => {
      const candidates = [
        ...(el.shadowRoot ? dom.queryAllVisibleDeep('button, kat-button, [role="button"], kat-icon', el.shadowRoot) : []),
        ...dom.queryAllVisibleDeep('button, kat-button, [role="button"], kat-icon', el)
      ];
      return candidates.find((c) => {
        const sig = `${c.getAttribute?.('name') || ''} ${c.getAttribute?.('title') || ''} ${c.getAttribute?.('aria-label') || ''} ${c.getAttribute?.('label') || ''} ${c.textContent || ''}`.trim();
        return dismissMatchRe.test(sig) && !/close|关闭/i.test(sig);
      }) || null;
    };

    const raw = dom.queryAllVisibleDeep('kat-tag, kat-badge, kat-chip, [class*="tag"], [class*="chip"], [class*="pill"], [role="listitem"], li, button, [role="button"], div, span', panel)
      .filter((el) => {
        const rect = el.getBoundingClientRect?.();
        if (!rect || rect.width <= 0 || rect.height <= 0) return false;
        if (rect.top < minTop - 2 || rect.bottom > maxBottom + 2) return false;
        const txt = dom.getDeepText(el).replace(/\s+/g, ' ').trim();
        if (!txt) return false;
        if (/^(?:忽略|移除|删除|清除|关闭|×|✕|Dismiss|Remove|Delete|Clear|Close)$/i.test(txt)) return false;
        if (/已添加选项|Added options?|同一选项已添加|^(?:添加|完成|Add|Done)$/i.test(txt)) return false;
        return Boolean(getDismissChild(el));
      });

    raw.sort((a, b) => dom.getDeepText(a).length - dom.getDeepText(b).length);
    const distinct = [];
    for (const el of raw) {
      if (!distinct.some((kept) => kept.contains(el) || el.contains(kept))) {
        distinct.push(el);
      }
    }
    return distinct;
  }

  async function cleanupDrawerPrePopulatedChips(panel, keepMatcher) {
    if (!panel) return 0;
    const dom = window.AMZ_KATANA_DOM;
    let removed = 0;
    const dismissMatchRe = /忽略|移除|删除|Dismiss|Remove|Delete/i;

    for (let guard = 0; guard < 15; guard++) {
      const chips = getAddedDrawerOptionChips(panel);
      const targetChip = chips.find((el) => {
        const txt = dom.getDeepText(el).replace(/\s+/g, ' ').trim();
        return !keepMatcher(txt);
      });
      if (!targetChip) break;

      const beforeCount = chips.length;
      const btns = dedupeShadowControls(dom.queryAllVisibleDeep('button, kat-button', panel));
      const addBtn = btns.find((b) => /^(?:添加|Add)$/i.test(String(dom.getDeepText(b) || b.getAttribute?.('label') || '').trim()));
      const minTop = addBtn ? addBtn.getBoundingClientRect().bottom - 2 : 0;

      const innerBtns = [
        ...(targetChip.shadowRoot ? dom.queryAllVisibleDeep('button, kat-button, [role="button"], kat-icon', targetChip.shadowRoot) : []),
        ...dom.queryAllVisibleDeep('button, kat-button, [role="button"], kat-icon', targetChip)
      ].filter((c) => {
        const sig = `${c.getAttribute?.('name') || ''} ${c.getAttribute?.('title') || ''} ${c.getAttribute?.('aria-label') || ''} ${c.getAttribute?.('label') || ''} ${c.textContent || ''}`.trim();
        const r = c.getBoundingClientRect?.();
        return dismissMatchRe.test(sig) && !/close|关闭/i.test(sig) && (!minTop || !r || r.top >= minTop);
      });

      if (!innerBtns.length) break;

      let clicked = false;
      for (const btn of innerBtns) {
        btn.click?.();
        clicked = true;
        const delModal = await dom.waitFor(
          () => dom.findActivePanel(/是否确定要删除|确定要删除|Are you sure.*delete/i),
          1500,
          150
        );
        if (delModal) {
          await dom.clickButton(['是的，删除', '是，删除', '确认删除', 'Yes, delete'], delModal, { exact: true });
          await dom.sleep(500);
          break;
        }
        await dom.sleep(300);
        if (!targetChip.isConnected || getAddedDrawerOptionChips(panel).length < beforeCount) break;
      }

      if (!clicked || (targetChip.isConnected && getAddedDrawerOptionChips(panel).length >= beforeCount)) break;
      removed++;
    }
    return removed;
  }

  async function fillVariationsTab(task, colorGroups, warnings, opts = {}) {
    const dom = window.AMZ_KATANA_DOM;
    const isCopyMode = Boolean(opts.isCopyMode);
    const okNav = await goToTab('variations');
    if (!okNav) {
      if (planOf(task)) throw new Error('变体栏目不可用，未执行变体方案');
      warnings.push('变种: 侧边栏未出现变种栏目');
      return false;
    }

    const okParentSku = await fillSafeInput(['父 SKU', 'Parent SKU'], task.parentSku);
    if (!okParentSku && task.parentSku) {
      await dom.sleep(400);
      await fillSafeInput(['父 SKU', 'Parent SKU'], task.parentSku);
    }

    if (planOf(task)?.themeLabel) return fillPlanVariations(task, colorGroups, warnings, isCopyMode);

    const listItems = dom.queryAllVisibleDeep('[role="listitem"], li', document);
    const step1 = listItems.find((li) => /1\.\s*选择变体主题|1\.\s*Select variation theme/i.test(li.textContent || '')) || document;

    // 1. 选择变体主题
    const hasThemeEdit = dedupeShadowControls(dom.queryAllVisibleDeep('button, kat-button', step1))
      .some((b) => /^编辑$|^Edit$/i.test(String(b.textContent || b.getAttribute('label') || '').trim()));
    const step1Text = step1.textContent || '';
    const hasSizeLbl = /(?:塑身衣|服装|裤子|内衣|商品)?尺码|尺寸|\bSize\b/i.test(step1Text);
    const hasColorLbl = /颜色|\bColor\b/i.test(step1Text);
    const themeAlreadyMatches = task.variationTheme === 'COLOR_NAME'
      ? (hasColorLbl && !hasSizeLbl)
      : (task.variationTheme === 'SIZE_NAME'
        ? (hasSizeLbl && !hasColorLbl)
        : (hasSizeLbl && hasColorLbl));
    if (hasThemeEdit && !themeAlreadyMatches) {
      await dom.clickButton(['编辑', 'Edit'], step1, { exact: true });
      await dom.sleep(450);
    }

    const themeDropdown = dom.findControlByLabels(['变体主题', 'Variation theme'], 'dropdown', step1);
    if (themeDropdown) {
      let cands;
      let excludeRe = /包装|数量|球队|运动员|pack|team|athlete/i;
      if (task.variationTheme === 'COLOR_NAME') {
        cands = [/^颜色$/, /^Color$/i, '颜色', 'Color'];
        excludeRe = /尺码|尺寸|size|包装|数量|球队|运动员|pack|team|athlete/i;
      } else if (task.variationTheme === 'SIZE_NAME') {
        cands = [/^(?:塑身衣|服装|裤子|内衣|商品)?尺码$/, /^尺寸$/, /^Size$/i, '服装尺码', '塑身衣尺码', '尺码', 'Size'];
        excludeRe = /颜色|color|包装|数量|球队|运动员|pack|team|athlete/i;
      } else {
        cands = [
          '塑身衣尺码 + 颜色',
          '服装尺码 + 颜色',
          '裤子尺码 + 颜色',
          '内衣尺码 + 颜色',
          '尺码 + 颜色',
          '尺寸 + 颜色',
          'Size/Color',
          'Size + Color',
          'Color/Size',
          /(?:尺码|尺寸|Size).*?(?:颜色|Color)/i
        ];
      }
      await dom.selectDropdown(themeDropdown, cands, document, {
        excludeRegex: excludeRe
      });
      await dom.sleep(350);
      await dom.clickButton(['确认', 'Confirm'], step1);
      await dom.sleep(700);
    }

    // 2. 添加变体选项（尺码抽屉 & 颜色抽屉）
    const step2 = () => dom.queryAllVisibleDeep('[role="listitem"], li', document)
      .find((li) => /2\.\s*添加变体选项|2\.\s*Add variation options/i.test(li.textContent || '')) || document;

    function findStep2OptionCard(step2Root, includeRegex, excludeRegex = null) {
      const candidates = dom.queryAllVisibleDeep('div, section, li, kat-box, kat-card', step2Root).filter((el) => {
        const txt = String(el.textContent || '').replace(/\s+/g, ' ').trim();
        if (!txt || txt.length > 260) return false;
        if (!includeRegex.test(txt)) return false;
        if (excludeRegex && excludeRegex.test(txt)) return false;
        const actionBtns = dedupeShadowControls(dom.queryAllVisibleDeep('button, kat-button', el))
          .filter((b) => /^(?:编辑|添加|Edit|Add)$/i.test(String(b.textContent || b.getAttribute('label') || '').trim()));
        return actionBtns.length === 1;
      });
      candidates.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
      return candidates[0] || null;
    }

    const needsSize = task.variationTheme !== 'COLOR_NAME';
    const needsColor = task.variationTheme !== 'SIZE_NAME';
    let addedSizes = 0;
    let addedColors = 0;
    const step2Diag = {
      step1HasThemeEdit: hasThemeEdit,
      sizeCardFound: false,
      sizePanelFound: false,
      sizeChipsSeen: [],
      sizeChipsRemoved: 0,
      colorCardFound: false,
      colorPanelFound: false,
      colorChipsSeen: [],
      colorChipsRemoved: 0
    };

    const matchesSizeSpec = (chipText, sz) => {
      const cleanTxt = String(chipText || '').replace(/(?:忽略|移除|删除|Dismiss|Remove|Delete)\s*$/i, '').trim();
      const tokens = cleanTxt.split(/[|｜]/).map((s) => s.trim().toLowerCase()).filter(Boolean);
      if (sz.mode === 'BRA_BAND_CUP') {
        return tokens.includes(String(sz.bandSize || '').toLowerCase()) && tokens.includes(String(sz.cupSize || '').toLowerCase());
      }
      const sv = String(sz.sizeValue || sz.displaySize || '').trim().toLowerCase();
      return Boolean(sv && tokens.includes(sv));
    };

    const matchesColorSpec = (chipText, c) => {
      const cleanTxt = String(chipText || '').replace(/(?:忽略|移除|删除|Dismiss|Remove|Delete)\s*$/i, '').trim();
      const tokens = cleanTxt.split(/[|｜]/).map((s) => s.trim().toLowerCase()).filter(Boolean);
      const enCol = String(c.enColor || '').trim().toLowerCase();
      return Boolean(enCol && tokens.includes(enCol));
    };

    if (needsSize) {
      const uniqueSizes = [];
      const seenSz = new Set();
      for (const v of task.variants || []) {
        const key = v.sizeInfo?.displaySize || v.rawSize;
        if (seenSz.has(key)) continue;
        seenSz.add(key);
        if (v.sizeInfo) uniqueSizes.push(v.sizeInfo);
      }

      const sizeCard = findStep2OptionCard(step2(), /塑身衣尺码|服装尺码|裤子尺码|下装尺码|上装尺码|内衣尺码|商品尺码|尺码|尺寸|Size/i);
      step2Diag.sizeCardFound = Boolean(sizeCard);
      if (sizeCard && uniqueSizes.length) {
        await dom.clickButton(['编辑', '添加', 'Edit', 'Add'], sizeCard);
        const panel = await dom.waitFor(() => dom.findActivePanel(/添加变体详情|Add variation details/i), 4500, 200);
        step2Diag.sizePanelFound = Boolean(panel);
        if (panel) {
          step2Diag.sizeChipsSeen = getAddedDrawerOptionChips(panel).map((el) => dom.getDeepText(el).replace(/\s+/g, ' ').trim());
          if (isCopyMode) {
            step2Diag.sizeChipsRemoved = await cleanupDrawerPrePopulatedChips(panel, (txt) => uniqueSizes.some((sz) => matchesSizeSpec(txt, sz)));
          }
          for (const sz of uniqueSizes) {
            const existingTexts = getAddedDrawerOptionChips(panel).map((el) => dom.getDeepText(el).replace(/\s+/g, ' ').trim());
            if (existingTexts.some((t) => matchesSizeSpec(t, sz))) {
              addedSizes++;
              continue;
            }
            await fillSizeControlGroup(sz, panel);

            await dom.waitFor(() => {
              const addBtn = dedupeShadowControls(dom.queryAllVisibleDeep('button, kat-button', panel))
                .find((b) => /^(?:添加|Add)$/i.test(String(b.textContent || b.getAttribute('label') || '').trim()));
              return addBtn && !addBtn.disabled && !addBtn.hasAttribute('disabled') ? addBtn : null;
            }, 2500, 150);

            const clickedAdd = await dom.clickButton(['添加', 'Add'], panel, { exact: true });
            if (clickedAdd) addedSizes++;
            await dom.sleep(450);
          }
          await dom.clickButton(['完成', 'Done'], panel);
          await dom.sleep(600);
        }
      } else if (uniqueSizes.length) {
        warnings.push('变种: 未找到 Step 2 尺码选项卡片');
      }
    }

    if (needsColor) {
      const uniqueColors = [];
      const seenCol = new Set();
      for (const v of task.variants || []) {
        const key = `${v.enColor}|${v.colorMap}`;
        if (seenCol.has(key)) continue;
        seenCol.add(key);
        uniqueColors.push({ enColor: v.enColor, colorMap: v.colorMap });
      }

      const colorCard = findStep2OptionCard(step2(), /颜色|Color/i, /塑身衣尺码|服装尺码|裤子尺码|下装尺码|上装尺码|内衣尺码|商品尺码|尺码|尺寸|Size/i);
      step2Diag.colorCardFound = Boolean(colorCard);
      if (colorCard && uniqueColors.length) {
        await dom.clickButton(['编辑', '添加', 'Edit', 'Add'], colorCard);
        const panel = await dom.waitFor(() => dom.findActivePanel(/添加变体详情|Add variation details/i), 4500, 200);
        step2Diag.colorPanelFound = Boolean(panel);
        if (panel) {
          step2Diag.colorChipsSeen = getAddedDrawerOptionChips(panel).map((el) => dom.getDeepText(el).replace(/\s+/g, ' ').trim());
          if (isCopyMode) {
            step2Diag.colorChipsRemoved = await cleanupDrawerPrePopulatedChips(panel, (txt) => uniqueColors.some((c) => matchesColorSpec(txt, c)));
          }
          for (const c of uniqueColors) {
            const existingTexts = getAddedDrawerOptionChips(panel).map((el) => dom.getDeepText(el).replace(/\s+/g, ' ').trim());
            if (existingTexts.some((t) => matchesColorSpec(t, c))) {
              addedColors++;
              continue;
            }
            const okMap = await fillSafeInput(['色彩地图', 'Color Map'], c.colorMap, panel, { predictive: true });
            if (!okMap) {
              await selectSafeDropdown(['色彩地图', 'Color Map'], [c.colorMap], panel);
            }
            await fillSafeInput(['颜色', 'Color', 'Cranberry'], c.enColor, panel, { excludeLabels: ['色彩地图', 'Color Map'] });
            let readyAddBtn = await dom.waitFor(() => {
              const addBtn = dedupeShadowControls(dom.queryAllVisibleDeep('button, kat-button', panel))
                .find((b) => /^(?:添加|Add)$/i.test(String(b.textContent || b.getAttribute('label') || '').trim()));
              return addBtn && !addBtn.disabled && !addBtn.hasAttribute('disabled') ? addBtn : null;
            }, 4500, 180);
            if (!readyAddBtn) {
              const retryMap = await fillSafeInput(['色彩地图', 'Color Map'], c.colorMap, panel, { predictive: true });
              if (!retryMap) {
                await selectSafeDropdown(['色彩地图', 'Color Map'], [c.colorMap], panel);
              }
              await fillSafeInput(['颜色', 'Color', 'Cranberry'], c.enColor, panel, { excludeLabels: ['色彩地图', 'Color Map'] });
              readyAddBtn = await dom.waitFor(() => {
                const addBtn = dedupeShadowControls(dom.queryAllVisibleDeep('button, kat-button', panel))
                  .find((b) => /^(?:添加|Add)$/i.test(String(b.textContent || b.getAttribute('label') || '').trim()));
                return addBtn && !addBtn.disabled && !addBtn.hasAttribute('disabled') ? addBtn : null;
              }, 2500, 180);
            }
            const clickedAdd = await dom.clickButton(['添加', 'Add'], panel, { exact: true });
            if (clickedAdd) addedColors++;
            await dom.sleep(450);
          }
          if (uniqueColors.length > 0 && addedColors === 0) {
            warnings.push('变种: 未能添加任何颜色选项（色彩地图/颜色填写未生效）');
          }
          await dom.clickButton(['完成', 'Done'], panel);
          await dom.sleep(600);
        }
      } else if (uniqueColors.length) {
        warnings.push('变种: 未找到 Step 2 颜色选项卡片');
      }
    }

    // 点 Step 2「确认」并处理随后弹出的「确认父商品名称」弹窗
    await dom.clickButton(['确认', 'Confirm'], step2(), { exact: true });
    const parentModal = await dom.waitFor(() => dom.findActivePanel(/确认父商品名称|Confirm parent/i), 3500, 250);
    if (parentModal) {
      await fillSafeInput(['商品名称', 'Item Name'], String(task.enTitle || '').slice(0, titleLimit(task)), parentModal);
      await dom.clickButton(['确认', 'Confirm'], parentModal, { exact: true });
      await dom.sleep(1000);
    }

    const step3Res = await fillVariationsStep3Cards(task, colorGroups || [], warnings, isCopyMode);
    return { ok: true, addedSizes, addedColors, step2Diag, ...step3Res };
  }

  function findCardsByActionButton(scopeRoot, requireRegex = null) {
    const dom = window.AMZ_KATANA_DOM;
    const actionRegex = /^(?:编辑|添加详情|Edit|Add details?)$/i;
    const btns = dedupeShadowControls(dom.queryAllVisibleDeep('button, kat-button', scopeRoot))
      .filter((b) => actionRegex.test(String(b.textContent || b.getAttribute?.('label') || '').trim()));

    const cards = [];
    for (const btn of btns) {
      let cur = btn.parentElement;
      let best = null;
      for (let d = 0; d < 9 && cur && cur !== document.body; d++) {
        if (scopeRoot !== document && cur === scopeRoot) break;
        const txt = dom.getDeepText(cur).replace(/\s+/g, ' ').trim();
        if (txt.length > 750) break;
        const innerBtns = dedupeShadowControls(dom.queryAllVisibleDeep('button, kat-button', cur))
          .filter((b) => actionRegex.test(String(b.textContent || b.getAttribute?.('label') || '').trim()));
        if (innerBtns.length > 1) break;
        const matchesShape = requireRegex ? requireRegex.test(txt) : /[|｜]/.test(txt);
        if (innerBtns.length === 1 && matchesShape) {
          best = cur;
        }
        cur = cur.parentElement;
      }
      if (best && !cards.some((kept) => kept === best || kept.contains(best) || best.contains(kept))) {
        cards.push(best);
      }
    }
    return cards;
  }

  function countPanelUploadedImages(panel) {
    if (!panel) return 0;
    const dom = window.AMZ_KATANA_DOM;
    const anchor = dom.queryAllVisibleDeep('div, span, label, p, button, kat-button', panel).find((el) => {
      const txt = dom.getDeepText(el).replace(/\s+/g, ' ').trim();
      return /^(?:商品图片|上传图片|将图片拖到此处|商品图片上传指南|Product images|Upload images?)/i.test(txt);
    });
    const minTop = anchor ? (anchor.getBoundingClientRect?.().top || 0) : 0;

    const imgs = dom.queryAllVisibleDeep('img', panel).filter((img) => {
      const src = String(img.getAttribute?.('src') || '');
      const alt = String(img.getAttribute?.('alt') || '').trim();
      if (!src) return false;
      if (/^Product$/i.test(alt)) return false;
      if (/placeholder|no[-_]?img|no[-_]?image|empty|icon|sprite|svg|data:image\/svg/i.test(`${src} ${alt}`)) return false;
      const rect = img.getBoundingClientRect?.() || { top: 0, width: 0, height: 0 };
      if (minTop > 0 && rect.top < minTop - 4) return false;
      return (rect.width >= 32 && rect.height >= 32) || /^blob:|^data:image\/(?:jpeg|jpg|png|webp)/i.test(src);
    });
    return imgs.length;
  }

  function findDropzoneFileInput(panel) {
    const dom = window.AMZ_KATANA_DOM;
    const inputs = dom.queryAllDeep('input[type="file"]', panel);
    if (!inputs.length) return null;
    const multi = inputs.find((inp) => inp.multiple || inp.hasAttribute?.('multiple'));
    if (multi) return multi;
    const dropzoneInp = inputs.find((inp) => {
      let cur = inp.parentElement || inp.getRootNode?.()?.host;
      for (let d = 0; d < 6 && cur; d++) {
        const txt = dom.getDeepText(cur);
        if (/上传图片|拖到此处|upload|drop|drag/i.test(txt)) return true;
        cur = cur.parentElement || cur.getRootNode?.()?.host;
      }
      return false;
    });
    return dropzoneInp || inputs[0];
  }

  async function uploadImagesInVariationPanel(panel, inlineImages) {
    if (!panel || !inlineImages?.length) {
      return { attempted: 0, beforeCount: 0, afterCount: 0, ok: false, reason: 'no_images' };
    }
    const dom = window.AMZ_KATANA_DOM;
    const beforeCount = countPanelUploadedImages(panel);
    const desiredTotal = Math.min(8, inlineImages.length);
    if (beforeCount >= desiredTotal) {
      return { attempted: 0, beforeCount, afterCount: beforeCount, ok: true, skippedAlreadyUploaded: true };
    }

    const filesToUpload = inlineImages
      .slice(beforeCount, desiredTotal)
      .map((fp) => base64ToFile(fp.base64, fp.fileName, fp.mimeType));

    let initialInputs = dom.queryAllDeep('input[type="file"]', panel);
    if (!initialInputs.length) {
      await dom.sleep(400);
      initialInputs = dom.queryAllDeep('input[type="file"]', panel);
    }
    const firstInp = findDropzoneFileInput(panel);
    if (!firstInp) {
      return { attempted: filesToUpload.length, beforeCount, afterCount: beforeCount, ok: false, reason: 'no_file_input' };
    }

    const supportsMultiple = Boolean(firstInp.multiple || firstInp.hasAttribute?.('multiple'));
    const inputCount = initialInputs.length;
    let fatalError = '';

    for (let i = 0; i < filesToUpload.length; i++) {
      const inp = findDropzoneFileInput(panel);
      if (!inp) {
        fatalError = fatalError || 'missing_file_input_mid_upload';
        break;
      }
      const prevCount = countPanelUploadedImages(panel);
      try {
        inp.value = '';
      } catch {}
      injectFilesIntoInput(inp, [filesToUpload[i]]);

      let stepRes = await dom.waitFor(() => {
        const cur = countPanelUploadedImages(panel);
        const uploading = dom.queryAllVisibleDeep('[role="progressbar"], kat-spinner, [class*="spinner"], [class*="uploading"]', panel).length > 0;
        const fatalTxt = dom.queryAllVisibleDeep('kat-alert[variant="danger"], [role="alert"], [class*="error-message"]', panel)
          .map((e) => dom.getDeepText(e).replace(/\s+/g, ' ').trim())
          .find((t) => /上传失败|upload\s*failed|不支持的格式|invalid\s*format|exceeds|超过.*MB|too\s*large/i.test(t));
        if (fatalTxt) return { fatal: fatalTxt, count: cur };
        if (cur > prevCount && !uploading) return { uploaded: true, count: cur };
        return null;
      }, 30000, 250);

      if (!stepRes && countPanelUploadedImages(panel) === prevCount) {
        // 弱网环境下单图超时且未见致命报错时，重注单图重传 1 次
        const retryInp = findDropzoneFileInput(panel);
        if (retryInp) {
          try {
            retryInp.value = '';
          } catch {}
          injectFilesIntoInput(retryInp, [filesToUpload[i]]);
          stepRes = await dom.waitFor(() => {
            const cur = countPanelUploadedImages(panel);
            const uploading = dom.queryAllVisibleDeep('[role="progressbar"], kat-spinner, [class*="spinner"], [class*="uploading"]', panel).length > 0;
            const fatalTxt = dom.queryAllVisibleDeep('kat-alert[variant="danger"], [role="alert"], [class*="error-message"]', panel)
              .map((e) => dom.getDeepText(e).replace(/\s+/g, ' ').trim())
              .find((t) => /上传失败|upload\s*failed|不支持的格式|invalid\s*format|exceeds|超过.*MB|too\s*large/i.test(t));
            if (fatalTxt) return { fatal: fatalTxt, count: cur };
            if (cur > prevCount && !uploading) return { uploaded: true, count: cur };
            return null;
          }, 25000, 250);
        }
      }

      if (stepRes?.fatal) {
        fatalError = stepRes.fatal;
        break;
      }
      await dom.sleep(350);
    }

    await dom.sleep(300);
    const afterCount = countPanelUploadedImages(panel);
    const aiWarningEl = dom.queryAllVisibleDeep('button, kat-button, kat-alert, [role="alert"], span, div', panel)
      .find((el) => {
        const t = dom.getDeepText(el).replace(/\s+/g, ' ').trim();
        return t.length <= 80 && /检测到问题|Issue\s*detected/i.test(t);
      });
    const aiWarning = aiWarningEl ? dom.getDeepText(aiWarningEl).replace(/\s+/g, ' ').trim() : '';

    return {
      attempted: filesToUpload.length,
      supportsMultiple,
      inputCount,
      beforeCount,
      afterCount,
      aiWarning,
      error: fatalError,
      ok: !fatalError && afterCount >= Math.min(desiredTotal, beforeCount + filesToUpload.length)
    };
  }

  function parseCardImageCount(cardText) {
    const m = String(cardText || '').match(/(?:商品图片|Product images?)[:：]\s*(\d+)/i);
    return m ? Number(m[1]) : 0;
  }

  async function fillVariationsStep3Cards(task, imagesByColorOrGroups, warnings, isCopyMode = false) {
    const dom = window.AMZ_KATANA_DOM;
    const plan = planOf(task);
    const colorSlotCounts = new Map();
    const colorFilesCache = new Map();
    if (imagesByColorOrGroups instanceof Map) {
      for (const [cnCol, payload] of imagesByColorOrGroups.entries()) {
        const list = Array.isArray(payload) ? payload : [];
        colorSlotCounts.set(cnCol, list.length);
        colorFilesCache.set(cnCol, list);
      }
    } else if (Array.isArray(imagesByColorOrGroups)) {
      for (const cg of imagesByColorOrGroups) {
        const count = cg.filesPayload?.length ? cg.filesPayload.length : Number(cg.slotCount || 0);
        const keys = plan ? [cg.imageGroupKey, cg.cnColor].map(tidy).filter(Boolean) : [cg.cnColor];
        for (const key of keys) {
          colorSlotCounts.set(key, count);
          if (cg.filesPayload?.length) colorFilesCache.set(key, cg.filesPayload);
        }
      }
    }

    async function getInlineImagesForColor(v) {
      const cnColor = v.cnColor;
      const lookupKeys = [
        ...imageKeys(task, v),
        ...(!plan && task.variationTheme === 'SIZE_NAME' ? [...colorSlotCounts.keys()] : [])
      ].filter((k, i, arr) => k && arr.indexOf(k) === i);
      const targetKey = lookupKeys.find(k => (colorSlotCounts.get(k) || 0) > 0);
      if (plan && colorFilesCache.has(targetKey)) return colorFilesCache.get(targetKey);
      if (!plan) {
        for (const k of lookupKeys) {
          if (colorFilesCache.get(k)?.length) return colorFilesCache.get(k);
        }
      }
      if (!targetKey) {
        colorFilesCache.set(cnColor || '__DEFAULT__', []);
        return [];
      }
      try {
        const resp = await chrome.runtime.sendMessage({
          type: 'AMZ_FETCH_COLOR_IMAGES',
          taskId: task.id,
          cnColor: targetKey
        });
        const files = Array.isArray(resp?.filesPayload) ? resp.filesPayload : [];
        colorFilesCache.set(targetKey, files);
        return files;
      } catch (err) {
        warnings.push(`变种: 拉取颜色 [${targetKey}] 本地图片失败 (${err.message})`);
        colorFilesCache.set(targetKey, []);
        return [];
      }
    }

    await dom.waitFor(() => /(?:正在显示|Showing)\s+[1-9]\d*\s*(?:条|of)/i.test(document.body?.innerText || ''), 6000, 300);
    await dom.sleep(700);

    const isCardIncomplete = (cardText) => {
      const stripped = String(cardText || '').replace(/(?:主图像链接地址|Main\s*image)[^|\r\n]*?(?:字段错误|field\s*error)[:：]?\s*Issue\s*detected/gi, '');
      return /商品名称[:：]\s*---|Item Name[:：]\s*---|外部产品\s*ID[:：]\s*---|External Product ID[:：]\s*---|字段错误|个错误|\berrors?\b|添加详情|Add details?/i.test(stripped) ||
        !/商品名称[:：]\s*[^\s-]|Item Name[:：]\s*[^\s-]/i.test(stripped);
    };

    const hasDistinctChildTitle = (cardText, v) => {
      if (!cardText) return false;
      const flat = String(cardText).replace(/\s+/g, ' ').trim();
      const titleMatch = flat.match(/(?:商品名称|Item Name)[:：]\s*(.*?)(?=(?:外部产品|External Product|商品图片|待添加|$))/i);
      const curTitle = (titleMatch?.[1] || '').trim().toLowerCase();
      if (!curTitle || curTitle === '---') return false;
      const customExpected = String(v.customTitle || '').slice(0, titleLimit(task)).trim().toLowerCase();
      if (customExpected) {
        if (plan && !matchesAxes(v, curTitle, plan, true)) return false;
        return curTitle === customExpected || curTitle.includes(customExpected);
      }
      if (plan) return matchesAxes(v, curTitle, plan, true);
      const needCol = task.variationTheme !== 'SIZE_NAME';
      const needSz = task.variationTheme !== 'COLOR_NAME';
      const enColor = needCol ? String(v.enColor || '').trim().toLowerCase() : '';
      const dispSize = needSz ? String(v.sizeInfo?.displaySize || v.rawSize || '').trim().toLowerCase() : '';
      if (enColor && !curTitle.includes(enColor)) return false;
      if (dispSize && !curTitle.includes(dispSize)) return false;
      return true;
    };

    const cardNeedsWork = (cardText, v) => {
      if (isCardIncomplete(cardText)) return true;
      if (!hasDistinctChildTitle(cardText, v)) return true;
      const needBarcode = !v.gtinExempt && Boolean(v.barcode);
      if (needBarcode && /外部产品\s*ID[:：]\s*---|External Product ID[:：]\s*---/i.test(cardText)) return true;
      const expectedImgs = Math.min(
        8,
        imageKeys(task, v).map(k => colorSlotCounts.get(k)).find(n => n > 0) ||
        (!plan && task.variationTheme === 'SIZE_NAME' ? ([...colorSlotCounts.values()].find(n => n > 0) || 0) : 0)
      );
      if (expectedImgs > 0 && parseCardImageCount(cardText) < expectedImgs) return true;
      return false;
    };

    const step3El = dom.queryAllVisibleDeep('[role="listitem"], li, section, div', document)
      .find((el) => /^(?:3\.\s*管理变体|3\.\s*Manage variations)/i.test(String(el.textContent || '').trim()) && (el.textContent || '').length > 100);
    const getScope = () => step3El && step3El.isConnected ? step3El : document;
    const findStep3Cards = () =>
      findCardsByActionButton(getScope(), /商品名称|Item Name|外部产品|External Product|商品图片|Product images/i);

    const initialCards = findStep3Cards();
    if (plan && initialCards.length > task.variants.length) throw new Error('变体卡片多于任务子体，请检查轴值组合');
    const cardTexts = new Map(initialCards.map((c) => [c, dom.getDeepText(c).replace(/\s+/g, ' ').trim()]));
    const remaining = (task.variants || []).filter((v) => {
      const card = initialCards.find((c) => cardMatches(task, v, cardTexts.get(c) || ''));
      if (!card) return true;
      return cardNeedsWork(cardTexts.get(card) || '', v);
    });

    if (initialCards.length > 0 && remaining.length === 0 && initialCards.some((c) => isCardIncomplete(cardTexts.get(c) || ''))) {
      remaining.push(...(task.variants || []));
    }

    const step3Diag = {
      scopeTag: step3El ? step3El.tagName : 'DOCUMENT',
      cardsFound: initialCards.length,
      remCount: remaining.length,
      imagesAttemptedTotal: 0,
      imagesUploadedTotal: 0,
      imageUploadSample: null,
      sample0: String(cardTexts.get(initialCards[0]) || '').slice(0, 140),
      sample1: String(cardTexts.get(initialCards[1]) || '').slice(0, 140)
    };

    let step3Filled = 0;
    const visitedKeys = new Set();
    const maxStep3Loops = (task.variants?.length || 0) + 2;

    for (let step = 0; step < maxStep3Loops && remaining.length > 0; step++) {
      let panel = dom.findActivePanel(/添加变体详情|Add variation details/i);
      if (!panel) {
        const freshCards = findStep3Cards();
        const freshTexts = new Map(freshCards.map((c) => [c, dom.getDeepText(c).replace(/\s+/g, ' ').trim()]));
        const targetCard = freshCards.find((c) =>
          remaining.some((rv) => cardMatches(task, rv, freshTexts.get(c) || '') && cardNeedsWork(freshTexts.get(c) || '', rv))
        ) || freshCards.find((c) => {
          const txt = freshTexts.get(c) || '';
          return isCardIncomplete(txt) && remaining.some((rv) => cardMatches(task, rv, txt));
        }) || freshCards.find((c) => remaining.some((rv) => cardMatches(task, rv, freshTexts.get(c) || '')))
          || (!plan && freshCards.find((c) => isCardIncomplete(freshTexts.get(c) || '')));
        if (!targetCard) break;

        await dom.clickButton(['编辑', '添加详情', 'Edit', 'Add details', 'Add detail'], targetCard, { exact: true });
        panel = await dom.waitFor(() => dom.findActivePanel(/添加变体详情|Add variation details/i), 4500, 200);
        if (!panel) break;
      }

      if (plan) ensurePageSafe();
      const beforeHeader = readPanelVariantLabel(panel, task.variants, planOf(task));
      const remIdx = remaining.findIndex((rv) => cardMatches(task, rv, beforeHeader));
      if (plan && remIdx < 0) throw new Error('无法唯一匹配变体抽屉，已停止写入子体');
      let v = null;
      if (remIdx >= 0) {
        [v] = remaining.splice(remIdx, 1);
      } else {
        const matchedAny = (task.variants || []).find((tv) => cardMatches(task, tv, beforeHeader));
        if (matchedAny && visitedKeys.has(matchedAny.childSku)) {
          await closeLeftoverPanel(panel);
          continue;
        }
        v = matchedAny || remaining.shift();
      }
      if (!v) break;
      visitedKeys.add(v.childSku);

      const needBarcode = !v.gtinExempt && Boolean(v.barcode);
      const inlineImages = await getInlineImagesForColor(v);

      if (needBarcode) {
        const noCodeToggle = dom.findControlByLabels(['此商品没有商品编码', "don't have a Product ID", 'do not have a Product ID'], 'checkbox', panel);
        if (noCodeToggle) await dom.setToggleState(noCodeToggle, false, panel);
        await selectSafeDropdown(['外部产品 ID', 'External Product ID', '示例： UPC'], [v.barcodeType || 'UPC'], panel);
        await fillSafeInput(['714532191586', '外部产品 ID', 'External Product ID'], v.barcode, panel);
      } else if (v.gtinExempt) {
        const noCodeToggle = dom.findControlByLabels(['此商品没有商品编码', "don't have a Product ID", 'do not have a Product ID'], 'checkbox', panel);
        if (noCodeToggle) {
          await dom.setToggleState(noCodeToggle, true, panel, {
            verifyFn: () => /无需提供商品编码|已针对此品牌|豁免|exempt/i.test(panel.textContent || '') ||
              dom.queryAllVisibleDeep('input, kat-input', panel).some((el) =>
                /714532191586/.test(`${el.getAttribute?.('placeholder') || ''} ${el.getAttribute?.('aria-label') || ''}`) &&
                (el.disabled || el.hasAttribute?.('disabled'))
              )
          });
        }
      }

      await fillSafeInput(['商品名称', 'Item Name'], buildChildTitle(task.enTitle, v, task.variationTheme, task.attributes), panel);

      if (inlineImages.length) {
        const upRes = await uploadImagesInVariationPanel(panel, inlineImages);
        step3Diag.imagesAttemptedTotal += upRes.attempted;
        if (upRes.afterCount > upRes.beforeCount) {
          step3Diag.imagesUploadedTotal += (upRes.afterCount - upRes.beforeCount);
        } else if (upRes.skippedAlreadyUploaded) {
          step3Diag.imagesUploadedTotal += upRes.afterCount;
        }
        if (!step3Diag.imageUploadSample) {
          step3Diag.imageUploadSample = upRes;
        }
        if (upRes.aiWarning && !warnings.some((w) => w.includes('主图合规检测'))) {
          warnings.push(`变种: 亚马逊提示主图合规检测 (${upRes.aiWarning})`);
        }
        if (!upRes.ok) {
          warnings.push(`变种: 子体 ${v.childSku} 上传图片未确认 (${upRes.error || upRes.reason || `before=${upRes.beforeCount},after=${upRes.afterCount}`})`);
        }
      } else if (isCopyMode) {
        const copiedImgs = dom.queryAllVisibleDeep('img', panel).filter((img) => {
          const src = String(img.getAttribute?.('src') || '');
          const alt = String(img.getAttribute?.('alt') || '');
          if (!src || /placeholder|no[-_]?img|no[-_]?image|empty|icon|sprite|svg|data:image\/svg/i.test(`${src} ${alt}`)) return false;
          if (/^Product$/i.test(alt.trim())) return false;
          const rect = img.getBoundingClientRect?.() || { width: 0, height: 0 };
          if ((img.naturalWidth || 0) < 120 && rect.width < 60) return false;
          return /media-amazon|ssl-images-amazon|images-na/i.test(src);
        });
        if (copiedImgs.length > 0 && !warnings.some((w) => w.includes('疑似带入竞品图片'))) {
          warnings.push(`变种: 竞品复制模式下检测到抽屉疑似带入竞品图片 (${copiedImgs.length} 张)，请在绑定我方图片目录后覆盖或人工检查`);
        }
      }

      const panelSelectorRe = /添加变体详情|Add variation details/i;
      const saveBtnLabels = ['保存并继续下一步', '保存并关闭', '保存', '完成', 'Save and continue', 'Save and next', 'Save'];
      const findEnabledPanelBtn = (root) => {
        if (!root) return null;
        return dom.queryAllVisibleDeep('kat-button, button, [role="button"]', root).find((b) => {
          const innerB = b.shadowRoot?.querySelector('button');
          if (b.disabled || b.hasAttribute?.('disabled') || b.getAttribute?.('aria-disabled') === 'true') return false;
          if (innerB && (innerB.disabled || innerB.getAttribute('aria-disabled') === 'true')) return false;
          const txt = `${b.getAttribute?.('label') || ''} ${b.getAttribute?.('aria-label') || ''} ${dom.getDeepText(b)}`.replace(/\s+/g, ' ').trim();
          return saveBtnLabels.some((kw) => txt.toLowerCase().includes(kw.toLowerCase()));
        }) || null;
      };

      await dom.waitFor(() => {
        const curP = dom.findActivePanel(panelSelectorRe) || panel;
        const spinning = dom.queryAllVisibleDeep('[role="progressbar"], kat-spinner, [class*="spinner"], [class*="uploading"]', curP).length > 0;
        return !spinning && findEnabledPanelBtn(curP);
      }, 4000, 200);

      await dom.sleep(300);
      panel = dom.findActivePanel(panelSelectorRe) || panel;
      const readySaveBtn = findEnabledPanelBtn(panel);
      let clickedSave = false;
      if (readySaveBtn) {
        readySaveBtn.scrollIntoView({ block: 'center', behavior: 'instant' });
        await dom.humanJitter(60, 130);
        const innerSave = readySaveBtn.shadowRoot?.querySelector('button, a') || readySaveBtn;
        innerSave.click?.();
        clickedSave = true;
      } else {
        clickedSave = await dom.clickButton(saveBtnLabels, panel);
      }
      if (!clickedSave) {
        warnings.push(`变种: 子体 ${v.childSku} 未找到保存按钮，关闭后继续下一条`);
        await closeLeftoverPanel(dom.findActivePanel(panelSelectorRe));
        await dom.sleep(450);
        continue;
      }

      const waitPanelAdvance = (ms) => dom.waitFor(() => {
        const curPanel = dom.findActivePanel(panelSelectorRe);
        if (!curPanel) return 'closed';
        const curHeader = readPanelVariantLabel(curPanel, task.variants, planOf(task));
        if (beforeHeader && curHeader && curHeader !== beforeHeader) return 'advanced';
        return null;
      }, ms, 250);

      let settled = await waitPanelAdvance(14000);
      if (!settled) {
        const retryPanel = dom.findActivePanel(panelSelectorRe);
        const retryBtn = findEnabledPanelBtn(retryPanel);
        if (retryBtn) {
          const innerRetry = retryBtn.shadowRoot?.querySelector('button, a') || retryBtn;
          innerRetry.click?.();
          settled = await waitPanelAdvance(8000);
        }
      }

      if (!settled) {
        const curPanel = dom.findActivePanel(panelSelectorRe) || panel;
        const panelErrs = dom.queryAllDeep('kat-alert[variant="danger"], [role="alert"], .kat-input-error, [class*="error-message"]', curPanel)
          .filter((el) => dom.isVisible(el))
          .map((el) => String(el.textContent || '').replace(/\s+/g, ' ').trim())
          .filter(Boolean)
          .slice(0, 4);
        warnings.push(`变种: 子体 ${v.childSku} (${beforeHeader}) 保存后抽屉未推进${panelErrs.length ? ` [${panelErrs.join('; ')}]` : ''}，已关闭并继续`);
        await closeLeftoverPanel(dom.findActivePanel(panelSelectorRe));
        await dom.sleep(500);
        continue;
      }

      await dom.sleep(400);
      step3Filled++;
    }

    if (plan && step3Filled < step3Diag.remCount) throw new Error('变体卡片尚未全部匹配或保存，已停止后续填表');
    await closeLeftoverPanel(dom.findActivePanel(/添加变体详情|Add variation details/i));

    const step3Status = String(document.querySelector('#hub-item-box-variations')?.textContent || '')
      .replace(/\s+/g, ' ')
      .trim();
    return { step3Filled, step3Status, step3Diag };
  }

  // ========== Tab 5: 报价 ==========
  async function fillSingleOfferScope(scope, skuVal, v, attr) {
    const dom = window.AMZ_KATANA_DOM;
    const pkg = attr.packageDimensions || { lengthCm: 22, widthCm: 16, heightCm: 3, weightKg: 0.15 };

    const skuOk = await fillSafeInput(['SKU'], skuVal, scope, { exact: true });
    const mfnOk = await dom.selectRadio(['我想自行配送此商品', '卖家自配送', 'ship this item myself', 'MFN'], scope);
    await dom.waitFor(() => dom.findControlByLabels(
      ['数量', 'Quantity'],
      'input',
      scope,
      { excludeLabels: ['最大订单数量', 'Max Order', '最小订单数量', 'Maximum Order'] }
    ), 3000, 180);

    const qtyOk = await fillSafeInput(['数量', 'Quantity'], String(Array.isArray(attr.fieldInstructions) ? (v.stockQty ?? 80) : (v.stockQty || 80)), scope, {
      excludeLabels: ['最大订单数量', 'Max Order', '最小订单数量', 'Maximum Order']
    });
    const priceOk = await fillSafeInput(['您的价格', 'Your Price'], Number(v.priceUsd || 0).toFixed(2), scope, {
      excludeLabels: ['最低广告价格', '卖方允许', '销售价格', '不含税']
    });
    const condOk = await selectSafeDropdown(['商品状况', 'Condition'], ['New', '全新'], scope, {
      excludeLabels: ['功能状况', '补充状况', 'Condition Note']
    });
    const listPriceOk = await fillSafeInput(['不含税价目表', 'List Price'], Number(v.priceUsd || 0).toFixed(2), scope);
    const shipTplOk = await selectSafeDropdownIfNeeded(
      ['配送模板', 'Merchant Shipping Group', 'Shipping Template'],
      [attr.merchantShippingGroup, '已迁移的模板', 'Migrated Template', '默认模板', 'Default'].filter(Boolean),
      scope,
      {},
      true
    );
    await fillSafeInput(['处理时间', 'Handling Time'], String(attr.handlingTime || 5), scope);
    await fillSafeInput(['进口设定', 'Import Designation'], attr.importDesignation || 'Imported', scope);

    // 包装尺寸和重量兜底
    const pkgLenUnits = pkg.lengthUnit === 'Inches' ? ['Inches', '英寸'] : ['Centimeters', '厘米'];
    const pkgWtUnits = pkg.weightUnit === 'Pounds' ? ['Pounds', '磅'] : ['Kilograms', '千克'];
    await selectSafeDropdown(['包装高度单位', 'Package Height Unit'], pkgLenUnits, scope);
    await fillSafeInput(['商品包装高度', 'Package Height'], String(pkg.heightCm || 3), scope);
    await selectSafeDropdown(['包装长度单位', 'Package Length Unit'], pkgLenUnits, scope);
    await fillSafeInput(['商品包装长度', 'Package Length'], String(pkg.lengthCm || 22), scope);
    await selectSafeDropdown(['包装宽度单位', 'Package Width Unit'], pkgLenUnits, scope);
    await fillSafeInput(['商品包装宽度', 'Package Width'], String(pkg.widthCm || 16), scope);
    await fillSafeInput(['商品包装重量', 'Package Weight'], String(pkg.weightKg || 0.15), scope);
    const pkgWtUnitOk = await selectSafeDropdown(['包装重量单位', 'Package Weight Unit'], pkgWtUnits, scope);

    const itemDim = attr.itemDimensions;
    if (itemDim && (Number(itemDim.lengthCm) > 0 || Number(itemDim.widthCm) > 0 || Number(itemDim.heightCm) > 0 || Number(itemDim.weightKg) > 0)) {
      const exPkg = ['包装', 'Package', '包装长度', '包装宽度', '包装高度', '包装重量'];
      const itemLenUnits = itemDim.lengthUnit === 'Inches' ? ['Inches', '英寸'] : ['Centimeters', '厘米'];
      const itemWtUnits = itemDim.weightUnit === 'Pounds' ? ['Pounds', '磅'] : ['Kilograms', '千克'];
      if (Number(itemDim.lengthCm) > 0) {
        await selectSafeDropdown(['商品长度单位', 'Item Length Unit'], itemLenUnits, scope, { excludeLabels: exPkg });
        await fillSafeInput(['商品长度', 'Item Length'], String(itemDim.lengthCm), scope, { excludeLabels: exPkg });
      }
      if (Number(itemDim.widthCm) > 0) {
        await selectSafeDropdown(['商品宽度单位', 'Item Width Unit'], itemLenUnits, scope, { excludeLabels: exPkg });
        await fillSafeInput(['商品宽度', 'Item Width'], String(itemDim.widthCm), scope, { excludeLabels: exPkg });
      }
      if (Number(itemDim.heightCm) > 0) {
        await selectSafeDropdown(['商品高度单位', 'Item Height Unit'], itemLenUnits, scope, { excludeLabels: exPkg });
        await fillSafeInput(['商品高度', 'Item Height'], String(itemDim.heightCm), scope, { excludeLabels: exPkg });
      }
      if (Number(itemDim.weightKg) > 0) {
        await selectSafeDropdown(['商品重量单位', 'Item Weight Unit'], itemWtUnits, scope, { excludeLabels: exPkg });
        await fillSafeInput(['商品重量', 'Item Weight'], String(itemDim.weightKg), scope, { excludeLabels: exPkg });
      }
    }

    // 显式清空「提供发布日期」，确保报价即刻生效且不残留竞品发布日期，并回读校验
    let clearedOfferReleaseDate = await clearSafeInput(
      ['提供发布日期', '商品发布日期', '报价发布日期', 'Offering Release Date', 'Offer Release Date', 'Offering Start Date'],
      scope,
      { excludeLabels: ['发售日期', '销售开始日期', '销售截止日期', '重新库存日期', 'Merchant Release Date'] }
    );
    if (!clearedOfferReleaseDate) {
      const ordWrap = dom.queryDeep('[id*="purchasable_offer"][id*="start_at"], [id*="offering_release"]', scope);
      if (ordWrap) {
        const ordCtrl = dom.queryAllVisibleDeep('kat-date-picker, kat-datepicker, kat-input, input', ordWrap)[0];
        if (ordCtrl) clearedOfferReleaseDate = await dom.clearInputControl(ordCtrl, ordWrap);
      }
    }
    const ordWrapAfter = dom.queryDeep('[id*="purchasable_offer"][id*="start_at"], [id*="offering_release"]', scope);
    const ordCtrlAfter = ordWrapAfter
      ? dom.queryAllVisibleDeep('kat-date-picker, kat-datepicker, kat-input, input', ordWrapAfter)[0]
      : dom.findControlByLabels(
          ['提供发布日期', 'Offering Release Date', 'Offer Release Date'],
          'input',
          scope,
          { excludeLabels: ['发售日期', '销售开始日期', '销售截止日期', '重新库存日期', 'Merchant Release Date'] }
        );
    const offerReleaseDateAfter = ordCtrlAfter ? dom.readControlValue(ordCtrlAfter) : '';
    return {
      clearedOfferReleaseDate,
      offerReleaseDateAfter,
      fieldFlags: { skuOk, mfnOk, qtyOk, priceOk, condOk, listPriceOk, shipTplOk, pkgWtUnitOk }
    };
  }

  function readPanelVariantLabel(panel, variants = [], plan = null) {
    if (!panel) return '';
    const dom = window.AMZ_KATANA_DOM;
    if (plan) {
      const labels = dom.queryAllVisibleDeep('span, div, p, h2, h3, kat-badge, kat-chip, kat-tag, [data-variation-label]', panel)
        .map(textOf).filter(t => t && t.length <= 320 && !/SKU[:：]|您的价格|Your price|商品名称|Item Name|保存|Save|添加变体详情|Add variation|添加报价详情|Add offer/i.test(t));
      const matches = new Map();
      for (const label of labels) {
        const v = uniqueVariant(variants, label, plan);
        if (v) matches.set(v, label);
      }
      if (!matches.size) {
        const combined = [...new Set(labels)].join(' | ');
        if (uniqueVariant(variants, combined, plan)) return combined;
      }
      return matches.size === 1 ? [...matches.values()][0] : '';
    }
    const allTexts = dom.queryAllVisibleDeep('span, div, p, kat-badge, kat-chip, kat-tag', panel)
      .map((el) => dom.getDeepText(el).replace(/\s+/g, ' ').trim())
      .filter((t) =>
        t.length >= 1 &&
        t.length <= 120 &&
        !/SKU[:：]|您的价格|Your price|数量[:：]|Quantity[:：]|格式[:：]|文件大小|JPG|PNG|GIF|TIFF|file\s*size|\bMB\b|添加变体详情|Add variation|添加报价详情|Add offer|商品名称|Item Name|保存|Save/i.test(t)
      );

    const piped = allTexts.filter((t) => t.length >= 6 && /[|｜]/.test(t));
    if (piped.length) {
      piped.sort((a, b) => {
        const pipesDiff = (b.match(/[|｜]/g) || []).length - (a.match(/[|｜]/g) || []).length;
        return pipesDiff !== 0 ? pipesDiff : a.length - b.length;
      });
      return piped[0];
    }

    if (Array.isArray(variants) && variants.length) {
      const tokens = [];
      for (const v of variants) {
        if (v.enColor) tokens.push(String(v.enColor).trim().toLowerCase());
        if (v.sizeInfo?.displaySize) tokens.push(String(v.sizeInfo.displaySize).trim().toLowerCase());
        if (v.sizeInfo?.sizeValue) tokens.push(String(v.sizeInfo.sizeValue).trim().toLowerCase());
        if (v.rawSize) tokens.push(String(v.rawSize).trim().toLowerCase());
      }
      const singleMatches = allTexts.filter((t) => {
        const low = t.toLowerCase();
        return t.length <= 80 && tokens.some((tok) => tok && (low === tok || low.includes(tok)));
      });
      if (singleMatches.length) {
        singleMatches.sort((a, b) => a.length - b.length);
        return singleMatches[0];
      }
    }
    return '';
  }

  async function fillOfferTab(task, attr, warnings, opts = {}) {
    const dom = window.AMZ_KATANA_DOM;
    const onlyIncomplete = Boolean(opts.onlyIncomplete);
    const plan = planOf(task);
    await goToTab('offer');
    await tryExpandAllAttributes();

    const storeCb = dom.findControlByLabels(['我要开店', 'I want to sell on Amazon', 'Default'], 'checkbox');
    if (storeCb) await dom.setToggleState(storeCb, true);

    const findOfferCards = () => {
      const raw = dom.queryAllVisibleDeep('div, li, kat-card', document).filter((el) => {
        const txt = String(el.textContent || '').replace(/\s+/g, ' ').trim();
        if (!txt || txt.length > 480) return false;
        const hasSkuSummary = /SKU[:：]/i.test(txt) && /您的价格|Your price/i.test(txt);
        const editBtns = dedupeShadowControls(dom.queryAllVisibleDeep('button, kat-button', el))
          .filter((b) => /^(?:编辑|添加详情|Edit|Add details?)$/i.test(String(b.textContent || b.getAttribute('label') || '').trim()));
        return hasSkuSummary && editBtns.length === 1;
      });
      raw.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
      const distinct = [];
      for (const el of raw) {
        if (!distinct.some((kept) => el.contains(kept) || kept.contains(el))) {
          distinct.push(el);
        }
      }
      return distinct;
    };

    const isOfferCardIncomplete = (txt) => /SKU[:：]\s*---|您的价格[:：]\s*---|Your price[:：]\s*---|添加详情|Add details?|个错误|\berrors?\b|字段错误/i.test(String(txt || ''));

    const initialCards = findOfferCards();
    if (initialCards.length > 0 && task.variants?.length) {
      if (initialCards.length > task.variants.length) {
        if (plan) throw new Error('报价卡片多于任务子体，请检查轴值组合');
        warnings.push(`报价: 亚马逊页面生成了 ${initialCards.length} 张子体卡片，但任务仅包含 ${task.variants.length} 条变体（请核对颜色/尺码是否有手误多余项）`);
      }
      let filledCards = 0;
      let clearedOfferReleaseDates = 0;
      let offerReleaseDateAfterSample = '';
      let firstCardDiag = null;
      const remaining = onlyIncomplete
        ? task.variants.filter((tv) => {
            const card = initialCards.find((c) => cardMatches(task, tv, dom.getDeepText(c)));
            return !card || isOfferCardIncomplete(dom.getDeepText(card));
          })
        : [...task.variants];
      const maxSteps = remaining.length + 2;

      for (let step = 0; step < maxSteps && remaining.length > 0; step++) {
        let panel = dom.findActivePanel(/添加报价详情|Add offer details/i);
        if (!panel) {
          const freshCards = findOfferCards();
          const targetCard = plan ? freshCards.find(c => {
            const text = dom.getDeepText(c);
            return (!onlyIncomplete || isOfferCardIncomplete(text)) && remaining.some(v => cardMatches(task, v, text));
          }) : freshCards.find((c) => isOfferCardIncomplete(dom.getDeepText(c)))
            || (!onlyIncomplete ? freshCards.find((c) => remaining.some((rv) => cardMatches(task, rv, dom.getDeepText(c)))) : null)
            || (!onlyIncomplete ? freshCards[0] : null);
          if (!targetCard) break;

          await dom.clickButton(['编辑', '添加详情', 'Edit', 'Add details', 'Add detail'], targetCard, { exact: true });
          panel = await dom.waitFor(() => dom.findActivePanel(/添加报价详情|Add offer details/i), 4500, 200);
          if (!panel) break;
        }

        if (plan) ensurePageSafe();
        const beforeHeader = readPanelVariantLabel(panel, task.variants, planOf(task));
        let idx = remaining.findIndex((rv) => cardMatches(task, rv, beforeHeader));
        if (plan && idx < 0) throw new Error('无法唯一匹配报价抽屉，已停止写入 SKU 和价格');
        if (idx < 0) idx = 0;
        const [v] = remaining.splice(idx, 1);

        const singleRes = await fillSingleOfferScope(panel, v.childSku, v, attr);
        if (singleRes?.clearedOfferReleaseDate) clearedOfferReleaseDates++;
        if (singleRes?.offerReleaseDateAfter && !offerReleaseDateAfterSample) {
          offerReleaseDateAfterSample = singleRes.offerReleaseDateAfter;
          warnings.push(`报价: 子体 ${v.childSku} 提供发布日期未能清空 (当前值: ${singleRes.offerReleaseDateAfter})`);
        }
        await dom.sleep(300);

        panel = dom.findActivePanel(/添加报价详情|Add offer details/i) || panel;
        const saveBtnLabels = ['保存并继续下一步', '保存并关闭', '保存', '完成', 'Save and continue', 'Save and next', 'Save'];
        const findSaveBtnIn = (root) => {
          if (!root) return null;
          const btns = dom.queryAllVisibleDeep('kat-button, button, [role="button"]', root).filter((b) => {
            const innerBtn = b.shadowRoot?.querySelector('button');
            if (b.disabled || b.hasAttribute?.('disabled') || b.getAttribute?.('aria-disabled') === 'true') return false;
            if (innerBtn && (innerBtn.disabled || innerBtn.getAttribute('aria-disabled') === 'true')) return false;
            const txt = `${b.getAttribute?.('label') || ''} ${b.getAttribute?.('aria-label') || ''} ${dom.getDeepText(b)}`.replace(/\s+/g, ' ').trim();
            return saveBtnLabels.some((kw) => txt.toLowerCase().includes(kw.toLowerCase()));
          });
          return btns[0] || null;
        };
        const saveHit = await dom.waitFor(() => {
          const curPanel = dom.findActivePanel(/添加报价详情|Add offer details/i) || panel;
          const inPanel = findSaveBtnIn(curPanel);
          if (inPanel) return { scope: curPanel, btn: inPanel, from: 'panel' };
          const inDoc = findSaveBtnIn(document);
          if (inDoc) return { scope: document, btn: inDoc, from: 'document' };
          return null;
        }, 4000, 200);

        if (step === 0) {
          const allPanelBtns = panel
            ? dom.queryAllDeep('kat-button, button', panel).slice(-6).map((b) => ({
                tag: b.tagName,
                vis: dom.isVisible(b),
                dis: Boolean(b.disabled || b.hasAttribute?.('disabled') || b.getAttribute?.('aria-disabled') === 'true'),
                txt: `${b.getAttribute?.('label') || ''} ${b.textContent || ''}`.replace(/\s+/g, ' ').trim().slice(0, 32)
              }))
            : [];
          firstCardDiag = {
            panelTag: panel?.tagName || '',
            panelConnected: Boolean(panel?.isConnected),
            activePanelNow: Boolean(dom.findActivePanel(/添加报价详情|Add offer details/i)),
            saveFrom: saveHit?.from || 'none',
            fieldFlags: singleRes?.fieldFlags || null,
            tailPanelBtns: allPanelBtns
          };
        }

        let clickedSave = false;
        if (saveHit?.btn) {
          saveHit.btn.scrollIntoView({ block: 'center', behavior: 'instant' });
          await dom.humanJitter(80, 150);
          const innerSave = saveHit.btn.shadowRoot?.querySelector('button, a') || saveHit.btn;
          innerSave.click?.();
          await dom.sleep(280);
          clickedSave = true;
        } else {
          clickedSave = await dom.clickButton(saveBtnLabels, panel);
        }

        if (!clickedSave) {
          warnings.push(`报价: 子体 ${v.childSku} 未找到保存并继续下一步按钮，关闭后继续下一条`);
          await closeLeftoverPanel(dom.findActivePanel(/添加报价详情|Add offer details/i));
          await dom.sleep(450);
          continue;
        }

        const waitOfferAdvance = (ms) => dom.waitFor(() => {
          const curPanel = dom.findActivePanel(/添加报价详情|Add offer details/i);
          if (!curPanel) return 'closed';
          const curHeader = readPanelVariantLabel(curPanel, task.variants, planOf(task));
          if (beforeHeader && curHeader && curHeader !== beforeHeader) return 'advanced';
          return null;
        }, ms, 250);

        let settled = await waitOfferAdvance(12000);
        if (!settled) {
          const retryPanel = dom.findActivePanel(/添加报价详情|Add offer details/i);
          const retryBtn = findSaveBtnIn(retryPanel);
          if (retryBtn) {
            const innerRetry = retryBtn.shadowRoot?.querySelector('button, a') || retryBtn;
            innerRetry.click?.();
            settled = await waitOfferAdvance(8000);
          }
        }

        if (!settled) {
          const curPanel = dom.findActivePanel(/添加报价详情|Add offer details/i) || panel;
          const panelErrs = dom.queryAllDeep('kat-alert[variant="danger"], [role="alert"], .kat-input-error, [class*="error-message"]', curPanel)
            .filter((el) => dom.isVisible(el))
            .map((el) => String(el.textContent || '').replace(/\s+/g, ' ').trim())
            .filter(Boolean)
            .slice(0, 4);
          warnings.push(`报价: 子体 ${v.childSku} (${beforeHeader}) 保存后抽屉未推进${panelErrs.length ? ` [${panelErrs.join('; ')}]` : ''}，已关闭并继续`);
          await closeLeftoverPanel(dom.findActivePanel(/添加报价详情|Add offer details/i));
          await dom.sleep(500);
          continue;
        }

        await dom.sleep(450);
        filledCards++;
      }

      if (plan && (remaining.length || filledCards < maxSteps - 2))
        throw new Error('报价卡片尚未全部匹配或保存，已停止提交');
      await closeLeftoverPanel(dom.findActivePanel(/添加报价详情|Add offer details/i));

      const offerSample0 = String(dom.getDeepText(initialCards[0] || document.createElement('div'))).replace(/\s+/g, ' ').trim().slice(0, 140);
      if (!filledCards) warnings.push('报价: 找到子体卡片但未能保存报价抽屉');
      return { ok: filledCards > 0, offerCardsFound: initialCards.length, offerCardsFilled: filledCards, clearedOfferReleaseDates, offerReleaseDateAfterSample, firstCardDiag, offerSample0 };
    }

    if (plan) throw new Error('多轴变体未定位到报价卡片，已停止写入');
    // 非变体扁平报价页兜底
    const sampleV = task.variants?.[0] || { priceUsd: 19.99, stockQty: 80 };
    const flatRes = await fillSingleOfferScope(document, task.parentSku, sampleV, attr);
    if (flatRes?.offerReleaseDateAfter) {
      warnings.push(`报价: 提供发布日期未能清空 (当前值: ${flatRes.offerReleaseDateAfter})`);
    }
    return {
      ok: true,
      offerCardsFound: 0,
      offerCardsFilled: 0,
      clearedOfferReleaseDates: flatRes?.clearedOfferReleaseDate ? 1 : 0,
      offerReleaseDateAfterSample: flatRes?.offerReleaseDateAfter || ''
    };
  }

  // ========== Tab 6: 安全与合规 ==========
  async function fillSafetyTab(attr, warnings) {
    const dom = window.AMZ_KATANA_DOM;
    await goToTab('safety_and_compliance');

    if (blueprintEnabled(attr)) {
      if (filterButton()) await selectAttributeFilter('required');
      return blueprintTabResult('safety_and_compliance', attr, warnings);
    }

    const okOrigin = await selectSafeDropdown(['原产国/原产地', 'Country of Origin'], [attr.countryOfOrigin || 'China']);
    if (!okOrigin) warnings.push('安全与合规: 未定位到原产国下拉框');

    await dom.selectRadio(attr.batteriesRequired ? ['是', 'Yes'] : ['否', 'No'], document);
    await fillSafeInput(['内部材料', 'Inner Material'], attr.fabricType || 'Nylon, Spandex');
    return true;
  }

  // ========== 方案2 入口：竞品 ASIN 搜索并点「复制商品信息」 ==========
  async function runCopyFromAsin(refAsin, { strictAsin = false } = {}) {
    const dom = window.AMZ_KATANA_DOM;
    const guard = dom.detectAuthOrCaptchaBlock();
    if (guard.blocked) {
      return { ok: false, blockedByAuthOrCaptcha: true, blockReason: guard.reason };
    }

    const cleanAsin = String(refAsin || '').trim().toUpperCase();
    if (!cleanAsin) {
      return { ok: false, error: '未提供有效的竞品 ASIN' };
    }

    const findCopyAction = () => {
      const panel = dom.findActivePanel(/商品信息|Product information|复制商品信息|Copy listing/i) || document;
      const btns = dedupeShadowControls(dom.queryAllVisibleDeep('kat-button, button, [role="button"], a', panel));
      const hits = btns.filter((b) => /复制商品信息|Copy listing/i.test(
        `${b.textContent || ''} ${b.getAttribute?.('label') || ''} ${b.getAttribute?.('aria-label') || ''}`
      ));
      if(strictAsin){
        const deepContains = (rootNode, child) => {
          for (let cur = child; cur; cur = cur.parentElement || cur.getRootNode?.()?.host) {
            if (cur === rootNode) return true;
          }
          return false;
        };
        const exact=new RegExp('(?:^|[^A-Z0-9])'+cleanAsin+'(?:$|[^A-Z0-9])','i');
        const scoped=hits.flatMap(btn=>{
          for(let row=btn;row&&row!==document.body&&row!==document;row=row.parentElement||row.getRootNode?.()?.host){
            if(exact.test(String(dom.getDeepText(row)||row.innerText||row.textContent||''))&&hits.filter(b=>deepContains(row,b)).length===1)return [{panel:row,btn}];
            if(row===panel)break;
          }
          return [];
        });
        if(scoped.length===1)return scoped[0];
        if(hits.length===1&&exact.test(String(dom.getDeepText(panel)||document.body?.innerText||'')))return {panel,btn:hits[0]};
        return null;
      }
      return hits.length ? {panel,btn:hits[0]} : null;
    };

    // 等待 ?q=ASIN 页面自然加载出现结果，或出现搜索输入控件
    let found = await dom.waitFor(() => {
      if (findCopyAction()) return 'ready';
      const inp = dom.queryAllVisibleDeep('kat-input, input[type="search"], input[type="text"]', document)
        .find((el) => /search|搜索|asin|关键字/i.test(`${el.getAttribute?.('placeholder') || ''} ${el.getAttribute?.('aria-label') || ''} ${el.value || ''}`));
      return inp ? 'inputReady' : null;
    }, 10000, 300);

    // 若结果抽屉尚未出现指定 ASIN 的「复制商品信息」，主动在搜索框输入 ASIN 并点击搜索放大镜
    if(strictAsin && !findCopyAction()){
      // Remote collection starts from the exact ASIN search URL; never click an ambiguous search/submit control.
      found=await dom.waitFor(()=>{ensurePageSafe();return findCopyAction();},12000,350);
    } else if (!strictAsin && (!findCopyAction() || !String(document.body?.innerText || '').toUpperCase().includes(cleanAsin))) {
      const scope = dom.findActivePanel(/商品信息|Product information/i) || document;
      const searchInputs = dedupeShadowControls(
        dom.queryAllVisibleDeep('kat-input, input[type="search"], input[type="text"]', scope)
      ).filter((el) => !el.disabled && !el.hasAttribute?.('disabled'));
      const searchInput = searchInputs[0];
      if (searchInput) {
        await dom.setInputValue(searchInput, cleanAsin, scope);
        await dom.sleep(300);
        const searchBtn = dedupeShadowControls(
          dom.queryAllVisibleDeep('kat-button, button, [role="button"]', scope)
        ).find((b) => {
          const sig = `${b.textContent || ''} ${b.getAttribute?.('label') || ''} ${b.getAttribute?.('aria-label') || ''} ${b.getAttribute?.('icon') || ''} ${b.getAttribute?.('type') || ''}`;
          return /search|搜索|查找|submit|magnifying/i.test(sig) || (b.querySelector?.('svg') && String(b.textContent || '').trim() === '');
        });
        if (searchBtn) {
          const inner = searchBtn.shadowRoot?.querySelector('button') || searchBtn;
          inner.click?.();
        } else {
          const innerInp = searchInput.shadowRoot?.querySelector('input') || searchInput;
          innerInp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, composed: true }));
          innerInp.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, composed: true }));
        }
        await dom.sleep(1000);
      }
      found = await dom.waitFor(() => findCopyAction(), 12000, 350);
    }

    const actionCtx = findCopyAction();
    if (!actionCtx) {
      return {
        ok: false,
        error: `在亚马逊搜索页未找到竞品 ASIN [${cleanAsin}] 的「复制商品信息」按钮（请核对是否为有效子体 ASIN，且当前店铺可搜索到该商品）`
      };
    }

    // 步骤 3：若存在商品状况下拉框且尚未选择，默认选「新品 / New」
    const { panel, btn } = actionCtx;
    const condDropdown = dom.findControlByLabels(
      ['选择商品状况并开始销售', '选择商品状况', '商品状况', 'Select a condition', 'Condition'],
      'dropdown',
      panel
    );
    if (condDropdown) {
      const curCond = dom.readControlValue(condDropdown);
      if (!/new|全新|新品/i.test(curCond)) {
        await dom.selectDropdown(condDropdown, ['New', '全新', '新品'], panel);
        await dom.sleep(450);
      }
    }

    const innerBtn = btn.shadowRoot?.querySelector('button, a') || btn;
    const isDisabled = Boolean(
      btn.disabled ||
      btn.hasAttribute?.('disabled') ||
      btn.getAttribute?.('aria-disabled') === 'true' ||
      innerBtn?.disabled ||
      innerBtn?.getAttribute?.('aria-disabled') === 'true'
    );
    if (isDisabled) {
      return {
        ok: false,
        error: `竞品 ASIN [${cleanAsin}] 的「复制商品信息」按钮当前处于禁用状态（部分父体 ASIN 或受限品类不支持复制，请更换同款具体子体 ASIN 重试）`
      };
    }

    const rawHref =
      btn.getAttribute?.('href') ||
      btn.querySelector?.('a')?.getAttribute?.('href') ||
      btn.shadowRoot?.querySelector?.('a')?.getAttribute?.('href') ||
      '';
    const absHref = rawHref ? new URL(rawHref, location.origin).href : '';

    const panelRoot = panel === document ? (document.body || document.documentElement) : panel;
    const panelText = String(dom.getDeepText(panelRoot) || panelRoot?.innerText || panelRoot?.textContent || '').replace(/\s+/g, ' ');
    const axisSet = new Set();
    for (const m of panelText.matchAll(/(?:^|[\s|·•,，;；(（])(颜色|尺寸|尺码|样式|款式|包装内数量|商品数量|产品数量|材质|材料|图案|香味|口味|腿型|木材类型|家具饰面|Color|Size|Style|Material|Pattern|Scent|Flavor|Item Package Quantity|Number of Items|Leg Style|Wood Type|Furniture Finish)\s*[:：]/gi)) {
      const lbl = String(m[1] || '').trim();
      if (lbl) axisSet.add(lbl);
    }
    const searchVariationHints = {
      hasVariationsHint: /显示变体|查看(?:所有)?变体|Show\s+variations?|See\s+all\s+variations?/i.test(panelText) || axisSet.size > 0,
      axisLabels: [...axisSet]
    };

    btn.scrollIntoView({ block: 'center', behavior: 'instant' });
    await dom.humanJitter(80, 150);
    if(strictAsin){ensurePageSafe();if(findCopyAction()?.btn!==btn)throw new Error('搜索结果已变化，停止复制');}
    innerBtn.click?.();
    await dom.sleep(500);

    return { ok: true, clicked: true, asin: cleanAsin, href: absHref, foundState: Boolean(found), searchVariationHints };
  }

  function detectErroredSidebarTabs(useVariations) {
    const tabOrder = [
      'product_identity',
      'description',
      'product_details',
      ...(useVariations ? ['variations'] : []),
      'offer',
      'safety_and_compliance'
    ];
    const errored = [];
    for (const key of tabOrder) {
      const box = document.querySelector(`#hub-item-box-${key}`);
      if (!box) continue;
      const txt = String(box.textContent || '').replace(/\s+/g, ' ').trim();
      const isReady = /准备就绪|\bReady\b/i.test(txt);
      if (isReady) continue;
      const hasErrorTxt = /个错误|\berrors?\b|缺\s*\d+|待完善|incomplete/i.test(txt);
      const hasAlertIcon = Boolean(box.querySelector('[variant="danger"], [type="error"], [data-status="error"], .error-icon'));
      if (hasErrorTxt || hasAlertIcon) {
        errored.push({ key, statusText: txt });
      }
    }
    return errored;
  }

  function collectCurrentTabFieldErrors(dom, tabKey) {
    const out = [];
    const seen = new Set();
    const pushErr = (txt) => {
      const clean = String(txt || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      out.push(clean);
    };

    const invalidCtrls = dom.queryAllVisibleDeep('[aria-invalid="true"], [state="error"], [emphasis="error"]', document);
    for (const ctrl of invalidCtrls) {
      if (ctrl.closest?.('#desktopSidebarHeader, [id^="hub-item-box-"]')) continue;
      const ctx = findFieldRowContext(ctrl, document.querySelector('#root') || document.body);
      if (ctx?.label) pushErr(`${tabKey} > ${ctx.label}`);
    }

    const alertEls = dom.queryAllVisibleDeep('kat-alert[variant="danger"], [role="alert"], .kat-input-error, [class*="error-message"]', document);
    for (const el of alertEls) {
      if (el.closest?.('#desktopSidebarHeader, [id^="hub-item-box-"]')) continue;
      const txt = dom.getDeepText(el).replace(/\s+/g, ' ').trim();
      if (!txt || txt.length > 140) continue;
      let prefix = tabKey;
      let cur = el.parentElement;
      for (let d = 0; d < 4 && cur; d++) {
        const t = String(cur.textContent || '').replace(/\s+/g, ' ').trim();
        const skuM = t.match(/SKU[:：]\s*([A-Z0-9_-]+)/i);
        if (skuM) {
          prefix = `SKU:${skuM[1]}`;
          break;
        }
        cur = cur.parentElement;
      }
      pushErr(`${prefix} > ${txt}`);
    }
    return out.slice(0, 10);
  }

  // ========== 主流程入口 ==========
  async function runStage1Build(task, selectors, dryRunOnly = false, options = {}) {
    const dom = window.AMZ_KATANA_DOM;
    const runStartedAt = Date.now();
    let wasHiddenDuringRun = Boolean(document.hidden || document.visibilityState === 'hidden');
    const onVisChange = () => {
      if (document.hidden || document.visibilityState === 'hidden') {
        wasHiddenDuringRun = true;
      }
    };
    document.addEventListener('visibilitychange', onVisChange);

    try {
      const guard = dom.detectAuthOrCaptchaBlock();
      if (guard.blocked) {
        return { ok: false, blockedByAuthOrCaptcha: true, blockReason: guard.reason };
      }

      const ready = await dom.waitFor(() => document.querySelector('#hub-item-box-product_identity'), 15000, 300);
      if (!ready) {
        return {
          ok: false,
          error: '未检测到新版添加商品工作流侧边栏 (#hub-item-box-product_identity)',
          tabResults: { wasHiddenDuringRun, durationMs: Date.now() - runStartedAt, pageUrl: location.href }
        };
      }

      let attr = task.attributes || {};
      if (Array.isArray(attr.fieldInstructions)) {
        const variationPlan = attr.variationPlan;
        const policy = attr.titlePolicy || task.titlePolicy;
        if (variationPlan?.hasVariations && (!Array.isArray(variationPlan.axes) || !variationPlan.axes.length ||
          !tidy(variationPlan.themeLabel) || !task.variants?.length))
          throw new Error('变体方案缺少主题、轴或子体');
        if (variationPlan?.hasVariations) {
          const combinations = new Set();
          for (const v of task.variants) {
            const parts = variationPlan.axes.map(a => folded(axisValue(v, a)));
            const key = JSON.stringify(parts);
            if (parts.some(x => !x) || combinations.has(key)) throw new Error('子体轴值缺失或组合重复');
            combinations.add(key);
          }
        }
        task = { ...task, attributes: { ...attr, titlePolicy: policy,
          hasVariations: variationPlan?.hasVariations ?? attr.hasVariations } };
        attr = task.attributes;
      }
      const isCopyMode = Boolean(attr.referenceAsin) || /[?&]asin=B0/i.test(location.search);
      const warnings = [];
      const tabResults = { creationMode: isCopyMode ? 'COPY_ASIN' : 'PRESET_NODE' };

      const useVariations = attr.hasVariations !== false && task.variants && task.variants.length > 0;
      tabResults.product_identity = await fillProductIdentityTab(task, attr, warnings, { isCopyMode });
      if (Array.isArray(attr.fieldInstructions)) ensurePageSafe();
      tabResults.description = await fillDescriptionTab(task, warnings, { isCopyMode });
      if (Array.isArray(attr.fieldInstructions)) ensurePageSafe();
      tabResults.product_details = await fillProductDetailsTab(task, attr, warnings, { isCopyMode });
      if (Array.isArray(attr.fieldInstructions)) ensurePageSafe();
      if (useVariations) {
        tabResults.variations = await fillVariationsTab(task, options.colorGroups || [], warnings, { isCopyMode });
      }
      if (Array.isArray(attr.fieldInstructions)) ensurePageSafe();
      tabResults.offer = await fillOfferTab(task, attr, warnings);
      if (Array.isArray(attr.fieldInstructions)) ensurePageSafe();
      tabResults.safety_and_compliance = await fillSafetyTab(attr, warnings);

      // 离开安全与合规页以触发其校验标记更新为「准备就绪」，便于核对全部六栏状态
      if (Array.isArray(attr.fieldInstructions)) ensurePageSafe();
      await goToTab('offer');
      await dom.sleep(750);

      // 终检与红标自动复检补填（最多 2 轮）
      const repairedTabs = [];
      let roundsAttempted = 0;
      let remainingErrorTabs = detectErroredSidebarTabs(useVariations);

      for (let round = 1; round <= 2 && remainingErrorTabs.length > 0; round++) {
        roundsAttempted = round;
        for (const errTab of remainingErrorTabs) {
      if (Array.isArray(attr.fieldInstructions)) ensurePageSafe();
          repairedTabs.push(`${errTab.key}@r${round}`);
          if (errTab.key === 'product_identity') {
            tabResults.product_identity_heal = await fillProductIdentityTab(task, attr, warnings, { isCopyMode });
          } else if (errTab.key === 'description') {
            tabResults.description_heal = await fillDescriptionTab(task, warnings, { isCopyMode });
          } else if (errTab.key === 'product_details') {
            tabResults.product_details_heal = await fillProductDetailsTab(task, attr, warnings, { isCopyMode });
          } else if (errTab.key === 'variations') {
            await goToTab('variations');
            await dom.sleep(500);
            const hasStep3Cards = findCardsByActionButton(document, /商品名称|Item Name|外部产品|External Product|商品图片|Product images/i).length > 0;
            if (hasStep3Cards) {
              tabResults.variations_step3_sync = await fillVariationsStep3Cards(task, options.colorGroups || [], warnings, isCopyMode);
            } else {
              tabResults.variations_heal = await fillVariationsTab(task, options.colorGroups || [], warnings, { isCopyMode });
            }
          } else if (errTab.key === 'offer') {
            tabResults.offer_heal = await fillOfferTab(task, attr, warnings, { onlyIncomplete: true });
          } else if (errTab.key === 'safety_and_compliance') {
            tabResults.safety_heal = await fillSafetyTab(attr, warnings);
          }
        }
        const lastRepaired = remainingErrorTabs[remainingErrorTabs.length - 1].key;
        await goToTab(lastRepaired === 'offer' ? 'product_details' : 'offer');
        await dom.sleep(850);
        remainingErrorTabs = detectErroredSidebarTabs(useVariations);
      }

      let remainingFieldErrors = [];
      if (remainingErrorTabs.length > 0) {
        await goToTab(remainingErrorTabs[0].key);
        await dom.sleep(500);
        remainingFieldErrors = collectCurrentTabFieldErrors(dom, remainingErrorTabs[0].key);
      }

      tabResults.selfHeal = {
        roundsAttempted,
        repairedTabs,
        remainingErrorTabs: remainingErrorTabs.map((e) => e.statusText)
      };
      tabResults.remainingFieldErrors = remainingFieldErrors;
      tabResults.wasHiddenDuringRun = wasHiddenDuringRun;
      tabResults.durationMs = Date.now() - runStartedAt;
      tabResults.pageUrl = location.href;

      const inlineErrors = dom.collectPageValidationErrors();
      const sidebarErrors = dom.collectSidebarErrors();
      const allErrors = [...new Set([...inlineErrors, ...sidebarErrors, ...remainingFieldErrors])];
      if (blueprintEnabled(attr)) {
        for (const tab of ['product_identity', 'product_details', 'safety_and_compliance']) {
          const healed = tab === 'safety_and_compliance' ? 'safety_heal' : tab + '_heal';
          const result = tabResults[healed] || tabResults[tab];
          const pending = [...new Set([...(result?.failedInstructions || []), ...(result?.missingRequired || [])])];
          if (pending.length) allErrors.push(tab + '：' + pending.join('、'));
        }
      }

      if (dryRunOnly) {
        if (options.saveAsDraft) {
          const draftBtn = document.querySelector('#save-draft-button button, #save-draft-button');
          if (draftBtn && !draftBtn.disabled && !draftBtn.hasAttribute('disabled')) {
            draftBtn.click();
            await dom.sleep(1500);
          }
        }
        return { ok: true, dryRun: true, tabResults, warnings: [...warnings, ...allErrors] };
      }

      if (allErrors.length > 0) {
        return { ok: false, error: allErrors.join(' | '), tabResults, warnings };
      }

      if (Array.isArray(attr.fieldInstructions)) ensurePageSafe();
      const submitBtn = document.querySelector('#form-submit-button button, #form-submit-button') || dom.queryDeep(selectors?.saveAndFinishBtn);
      if (!submitBtn) {
        return { ok: false, error: '未找到最终提交按钮 (#form-submit-button)', tabResults };
      }
      submitBtn.click();
      await dom.sleep(3500);

      const postGuard = dom.detectAuthOrCaptchaBlock();
      if (postGuard.blocked) {
        return { ok: false, blockedByAuthOrCaptcha: true, blockReason: postGuard.reason, tabResults };
      }

      const postErrors = [...dom.collectPageValidationErrors(), ...dom.collectSidebarErrors()];
      if (postErrors.length > 0) {
        return { ok: false, error: postErrors.join(' | '), tabResults };
      }

      tabResults.durationMs = Date.now() - runStartedAt;
      return { ok: true, tabResults, warnings };
    } finally {
      document.removeEventListener('visibilitychange', onVisChange);
    }
  }

  // ========== 只读采集当前页全部表单字段与官方下拉选项（绝不修改任何已填值/不点提交） ==========
  function isInsideOtherDropdown(el, selfCtrl) {
    let cur = el;
    for (let guard = 0; guard < 24 && cur; guard++) {
      if (cur === selfCtrl) return false;
      const tag = cur.tagName;
      if (tag === 'KAT-DROPDOWN' || tag === 'KAT-COMBOBOX' || tag === 'KAT-PREDICTIVE-INPUT' || tag === 'SELECT') {
        return true;
      }
      cur = cur.parentElement || cur.getRootNode?.()?.host || null;
    }
    return false;
  }

  function hasRequiredCssIndicator(el) {
    try {
      if (!el) return false;
      const reqAttrRe = /\b(?:required|asterisk|mandatory)\b|required[-_]|[-_]required/i;
      const hasPseudoStar = node => {
        if (typeof window.getComputedStyle !== 'function') return false;
        for (const pseudo of ['::before', '::after']) {
          const content = String(window.getComputedStyle(node, pseudo)?.content || '');
          if (/[＊*]/.test(content)) return true;
        }
        return false;
      };
      const nodeMeta = node => [
        node.getAttribute?.('class') || node.className || '',
        node.getAttribute?.('part') || '',
        node.getAttribute?.('data-testid') || '',
        node.getAttribute?.('emphasis') || '',
        node.getAttribute?.('state') || '',
        node.getAttribute?.('name') || ''
      ].join(' ');
      if (el.hasAttribute?.('required') || el.getAttribute?.('aria-required') === 'true' ||
          el.getAttribute?.('data-required') === 'true' || reqAttrRe.test(nodeMeta(el)) || hasPseudoStar(el)) {
        return true;
      }
      if (el.shadowRoot) {
        for (const node of (el.shadowRoot.querySelectorAll?.('*') || [])) {
          const st = String(node.textContent || '').trim();
          if (st === '*' || st === '＊' || /^[＊*]\s*/.test(st)) return true;
          if (node.hasAttribute?.('required') || node.getAttribute?.('aria-required') === 'true' ||
              node.getAttribute?.('data-required') === 'true' || reqAttrRe.test(nodeMeta(node)) || hasPseudoStar(node)) {
            return true;
          }
          if (node.tagName === 'KAT-ICON' && /asterisk|star|required/i.test(node.getAttribute?.('name') || '')) return true;
        }
      }
    } catch {}
    return false;
  }

  function sanitizeHelpText(raw, currentValue = '', labelText = '') {
    let s = String(raw || '')
      .replace(/\s+/g, ' ')
      .replace(/^[＊*]+\s*/, '')
      .trim();
    if (!s) return '';
    // 若前 80 字符内包含 Katana 常见「<标签> 反馈 」前缀且后面还有正文，直接剥离到「反馈/Feedback」之后
    const fbMatch = s.match(/^.{0,80}?(?:反馈|Feedback)\s+([\s\S]+)$/i);
    if (fbMatch && fbMatch[1].trim().length >= 4) {
      s = fbMatch[1].trim();
    }
    for (let r = 0; r < 2; r++) {
      const dedup = s.replace(/^(.{2,}?)\s+\1$/, '$1').trim();
      if (dedup === s) break;
      s = dedup;
    }
    const lbl = String(labelText || '').replace(/^[＊*\s]+/, '').trim();
    for (let k = 0; k < 3 && lbl; k++) {
      if (s.toLowerCase() === lbl.toLowerCase()) { s = ''; break; }
      if (s.toLowerCase().startsWith(lbl.toLowerCase())) {
        const rest = s.slice(lbl.length).replace(/^[\s:：*＊]+/, '').trim();
        if (!rest || /^[\s]*(?:反馈|Feedback)?$/i.test(rest)) { s = ''; break; }
        s = rest;
      }
    }
    s = s.replace(/^(?:反馈|Feedback)\s*/i, '')
      .replace(/\s*(?:反馈|Feedback)$/i, '')
      .replace(/https?:\/\/\S+/gi, '')
      .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '')
      .replace(/\bB0[A-Z0-9]{8}\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    for (let r = 0; r < 2; r++) {
      const dedup = s.replace(/^(.{2,}?)\s+\1$/, '$1').trim();
      if (dedup === s) break;
      s = dedup;
    }
    const cur = String(currentValue || '').replace(/\s+/g, ' ').trim();
    if (!s || s.length < 4 || s.length > 280) return '';
    if (lbl && s.toLowerCase() === lbl.toLowerCase()) return '';
    if (cur && s.toLowerCase() === cur.toLowerCase()) return '';
    return s.slice(0, 260);
  }

  function findFieldRowContext(ctrl, rootScope) {
    const dom = window.AMZ_KATANA_DOM;
    const ctrlSel = BP_FIELDS + ', input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]), textarea';
    const curValLower = String(dom.readControlValue(ctrl) || '').toLowerCase();

    const sanitizeLabelCandidate = (s) => String(s || '')
      .replace(/\s+/g, ' ')
      .replace(/(?:反馈|Feedback)[\s\S]*$/i, '')
      .replace(/^\*+\s*|\s*\*+$/g, '')
      .replace(/^[＊]+|[＊]+$/g, '')
      .trim()
      .replace(/^(.{2,30}?)(?:\s+\1)+$/, '$1')
      .trim();

    const isUsableLabel = (txt, cvLower) => {
      if (!txt || txt === '*' || txt === '＊' || txt.length > 48) return false;
      if (/^(?:选择|请选择|Select(?:\s+an\s+option)?|反馈|Feedback|必填|Required|示例[:：]|Example[:：]|popoverWrapper|tooltipWrapper)$/i.test(txt)) return false;
      if (/(?:示例[:：]|Example[:：])/i.test(txt)) return false;
      if (/^(?:是|否|yes|no|true|false|Not Applicable|N\/A|YYYY-MM-DD)$/i.test(txt)) return false;
      if (/(?:此商品没有品牌名称|此商品没有商品编码|此商品具有变体|This product does not have a brand name|I don'?t have a product ID|This product has variations)/i.test(txt)) return false;
      if (/^(?:请提供|提供|指明|给定|指定|列出)/.test(txt) && txt.length > 10) return false;
      if (cvLower && txt.toLowerCase() === cvLower) return false;
      return true;
    };

    const isNoiseLabelContainer = (el, stopAt) => {
      for (let p = el; p && p !== stopAt; p = up(p)) {
        if (p === ctrl) return false;
        const tn = p.tagName || '';
        const role = p.getAttribute?.('role') || '';
        if (/^(KAT-CHECKBOX|KAT-SWITCH|KAT-TOGGLE|KAT-RADIOBUTTON|KAT-BUTTON|BUTTON|KAT-POPOVER|KAT-ALERT)$/.test(tn) ||
            /^(listbox|tooltip)$/.test(role)) {
          return true;
        }
        if (tn === 'KAT-RADIO-GROUP' && !p.contains?.(ctrl) && !isRadio(ctrl)) return true;
      }
      return false;
    };

    let bestRow = null;
    let cur = up(ctrl);
    for (let depth = 0; depth < 12 && cur && cur !== rootScope; depth++) {
      const inside = dedupeShadowControls(dom.queryAllVisibleDeep(ctrlSel, cur));
      if ((inside.length >= 1 && inside.length <= 3) || (isRadio(ctrl) && inside.length && inside.every(isRadio))) {
        bestRow = cur;
        if (cur.tagName === 'KAT-RADIO-GROUP' || dom.queryAllVisibleDeep('kat-label, label', cur)
          .some(el => !ctrl.contains(el) && !el.contains(ctrl) && !isNoiseLabelContainer(el, cur) &&
            isUsableLabel(sanitizeLabelCandidate(el.getAttribute?.('text') || dom.getDeepText(el)), curValLower))) break;
      } else if (inside.length > 3) {
        break;
      }
      cur = up(cur);
    }

    const innerCtrl = ctrl.shadowRoot?.querySelector?.('input, textarea, select, [role="combobox"]');
    let required = Boolean(
      ctrl.required ||
      ctrl.hasAttribute?.('required') ||
      ctrl.getAttribute?.('aria-required') === 'true' ||
      innerCtrl?.required ||
      innerCtrl?.hasAttribute?.('required') ||
      innerCtrl?.getAttribute?.('aria-required') === 'true' ||
      hasRequiredCssIndicator(ctrl)
    );
    let cleanLabel = '';

    if (bestRow) {
      const stars = dom.queryAllVisibleDeep('span, div, label, p, strong, kat-icon', bestRow)
        .filter((el) => {
          if (ctrl.contains(el) || el.contains(ctrl) || isNoiseLabelContainer(el, bestRow)) return false;
          if (dom.queryAllVisibleDeep(ctrlSel, el).length > 0) return false;
          if (hasRequiredCssIndicator(el)) return true;
          const t = String(el.textContent || '').trim();
          return (t === '*' || t === '＊' || /^[＊*]\s+\S/.test(t));
        });
      if (stars.length > 0) required = true;

      const katLabels = dom.queryAllVisibleDeep('kat-label', bestRow)
        .filter((kl) => !ctrl.contains(kl) && !kl.contains(ctrl) && !isNoiseLabelContainer(kl, bestRow));
      for (const kl of katLabels) {
        const rawTextAttr = kl.getAttribute?.('text') || '';
        const rawLabelAttr = kl.getAttribute?.('label') || '';
        const rawDeep = dom.getDeepText(kl) || '';
        const rawMeta = `${kl.getAttribute?.('emphasis') || ''} ${kl.getAttribute?.('state') || ''} ${kl.getAttribute?.('aria-label') || ''} ${kl.getAttribute?.('class') || ''} ${rawTextAttr} ${rawLabelAttr} ${rawDeep}`;
        const kt = sanitizeLabelCandidate(rawTextAttr || rawDeep || rawLabelAttr);
        if (kl.hasAttribute?.('required') || /required|[＊*]/i.test(rawMeta) || hasRequiredCssIndicator(kl)) {
          required = true;
        }
        if (isUsableLabel(kt, curValLower)) {
          cleanLabel = kt;
          break;
        }
      }

      if (!cleanLabel) {
        const labelNodes = dom.queryAllVisibleDeep('label, strong, span, div, p', bestRow)
          .filter((el) => {
            if (el === ctrl || ctrl.contains(el) || el.contains(ctrl) || isNoiseLabelContainer(el, bestRow)) return false;
            if (el.children && el.children.length > 3) return false;
            if (dom.queryAllVisibleDeep(ctrlSel, el).length > 0) return false;
            return true;
          });
        for (const node of labelNodes) {
          const rawStr = node.getAttribute?.('text') || dom.getDeepText(node) || node.textContent || '';
          const rawTxt = sanitizeLabelCandidate(rawStr);
          if (isUsableLabel(rawTxt, curValLower)) {
            if (/^[＊*]/.test(String(rawStr).trim()) || hasRequiredCssIndicator(node)) required = true;
            cleanLabel = rawTxt;
            break;
          }
        }
      }
    }

    if (!cleanLabel) {
      const attrLabel = sanitizeLabelCandidate(ctrl.getAttribute?.('label') || '');
      if (isUsableLabel(attrLabel, curValLower)) cleanLabel = attrLabel;
    }

    if (!cleanLabel) {
      const rawFallback = (typeof dom.getElementLabelText === 'function' ? dom.getElementLabelText(ctrl, rootScope) : '')
        .split('|')
        .map(sanitizeLabelCandidate)
        .filter((s) => isUsableLabel(s, curValLower));
      cleanLabel = rawFallback[0] || ctrl.getAttribute?.('name') || ctrl.id || ctrl.tagName.toLowerCase();
    }

    let helpText = '';
    const isNoiseHelp = (txt) => {
      if (!txt || txt.length < 4 || txt.length > 260) return true;
      if (cleanLabel && txt.toLowerCase() === cleanLabel.toLowerCase()) return true;
      if (curValLower && txt.toLowerCase() === curValLower) return true;
      if (/^(?:选择|请选择|Select(?:\s+an\s+option)?|反馈|Feedback|添加更多|Add\s*more|必填|Required|示例[:：]?|Example[:：]?|是|否|yes|no|true|false|Not Applicable|N\/A|YYYY-MM-DD|popoverWrapper|tooltipWrapper)$/i.test(txt)) return true;
      if (/^(?:此商品没有品牌名称|此商品没有商品编码|此商品具有变体|This product does not have a brand name|I don'?t have a product ID|This product has variations)$/i.test(txt)) return true;
      if (/^(?:示例[:：]|Example[:：])/i.test(txt) && txt.length <= 24) return true;
      return false;
    };
    const helpParts = [];
    const pushHelp = (rawCandidate) => {
      const cleaned = sanitizeHelpText(rawCandidate, curValLower, cleanLabel);
      if (isNoiseHelp(cleaned)) return;
      if (helpParts.some((h) => h === cleaned || cleaned.includes(h))) return;
      for (let i = helpParts.length - 1; i >= 0; i--) {
        if (helpParts[i].includes(cleaned)) helpParts.splice(i, 1);
      }
      helpParts.push(cleaned);
    };
    if (bestRow) {
      const helpNodes = dom.queryAllVisibleDeep('p, div, span, small, kat-label, label', bestRow)
        .filter((el) => {
          if (el === ctrl || ctrl.contains(el) || el.contains(ctrl) || isNoiseLabelContainer(el, bestRow)) return false;
          if (el.children && el.children.length > 2) return false;
          if (dom.queryAllVisibleDeep(ctrlSel, el).length > 0) return false;
          return true;
        });
      for (const node of helpNodes) {
        const subAttr = node.getAttribute?.('sub-label') || node.getAttribute?.('description') || node.getAttribute?.('help') || '';
        if (subAttr) pushHelp(subAttr);
        const rawTxt = node.getAttribute?.('text') || dom.getDeepText(node) || node.textContent || '';
        pushHelp(rawTxt);
      }
    }
    if (!helpParts.length) {
      const ctrlHint = ctrl.getAttribute?.('hint') || ctrl.getAttribute?.('help') || ctrl.getAttribute?.('sub-label') || '';
      if (ctrlHint) pushHelp(ctrlHint);
    }
    if (helpParts.length) {
      helpText = helpParts[0].slice(0, 260);
    }

    return { label: cleanLabel, required, helpText };
  }

  function cleanDropdownOptionTexts(rawTexts) {
    const seen = new Set();
    const out = [];
    for (const raw of rawTexts) {
      const t = String(raw || '').replace(/\s+/g, ' ').trim();
      if (!t || t.length > 140) continue;
      if (/^(?:选择|请选择|全部|Select(?:\s+an\s+option)?|Choose|搜索|Search|加载中|Loading\.{0,3}|无匹配结果|No\s+results?)$/i.test(t)) continue;
      const key = t.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(t);
    }
    return out;
  }

  async function extractDropdownOptionsReadOnly(ctrl, opts = {}) {
    const dom = window.AMZ_KATANA_DOM;
    const tag = ctrl.tagName;
    if (tag === 'SELECT') {
      return cleanDropdownOptionTexts([...ctrl.options].map((o) => o.text || o.label || o.value));
    }

    const collected = [];
    const pushRawOptionsProp = (val) => {
      if (!Array.isArray(val)) return;
      for (const o of val) {
        if (typeof o === 'string') collected.push(o);
        else if (o && typeof o === 'object') collected.push(o.label || o.name || o.text || o.value || '');
      }
    };

    for (const prop of ['options', 'values', 'items', 'suggestions', 'predictiveOptions', 'list']) {
      try {
        pushRawOptionsProp(ctrl[prop]);
      } catch {}
    }
    try {
      const optAttr = ctrl.getAttribute?.('options');
      if (optAttr && /^\s*\[/.test(optAttr)) {
        pushRawOptionsProp(JSON.parse(optAttr));
      }
    } catch {}

    const staticEls = [
      ...dom.queryAllDeep('kat-option, option, [role="option"]', ctrl, []),
      ...(ctrl.shadowRoot ? dom.queryAllDeep('kat-option, option, [role="option"]', ctrl.shadowRoot, []) : [])
    ];
    for (const el of staticEls) {
      collected.push(el.getAttribute?.('label') || el.textContent || '');
    }
    const cleanStatic = cleanDropdownOptionTexts(collected);
    // Published options are authoritative. Rendered children alone may be a virtualized window.
    const published = ['options', 'values', 'items'].some(key => {
      try { return Array.isArray(ctrl[key]) && ctrl[key].length > 0; } catch { return false; }
    });
    if (cleanStatic.length && (published || !opts.theme && (opts.fast || cleanStatic.length >= 2))) return cleanStatic;

    const boxSelector = '[role="listbox"], .select-options, [part*="options"]';
    const beforeBoxes = new Set(dom.queryAllVisibleDeep(boxSelector, document));
    const beforeGlobalSet = new Set(
      dom.queryAllVisibleDeep('[role="option"], kat-option, [role="listbox"] li, [role="listbox"] [role="listitem"], .option', document)
    );

    const isPredictive = tag === 'KAT-PREDICTIVE-INPUT';
    const innerInp = ctrl.shadowRoot?.querySelector('input:not([type="hidden"])') || ctrl.querySelector?.('input:not([type="hidden"])');
    const trigger = isPredictive && innerInp
      ? innerInp
      : (ctrl.shadowRoot?.querySelector('.select-header, [role="combobox"], [role="button"], button, .header, input:not([type="hidden"])') ||
         ctrl.querySelector?.('[role="combobox"], [role="button"], button, input:not([type="hidden"])') ||
         ctrl);

    ctrl.scrollIntoView({ block: 'center', behavior: 'instant' });
    if (!opts.fast) await dom.sleep(100);
    ensurePageSafe();
    if (isPredictive && innerInp) {
      try { innerInp.focus?.(); } catch {}
    }
    try {
      trigger.click?.();
      await dom.sleep(opts.fast ? 140 : 360);
      ensurePageSafe();

      const isOptionLeaf = (el) => {
        if (!el) return false;
        const nestedSel = 'kat-option, [role="option"], [role="listitem"], .option, li';
        if (el.querySelector?.(nestedSel)) return false;
        if (el.shadowRoot?.querySelector?.(nestedSel)) return false;
        return true;
      };

      const harvestVisible = () => {
        const ownEls = [
          ...dom.queryAllVisibleDeep('kat-option, [role="option"], [role="listitem"], .option, li', ctrl),
          ...(ctrl.shadowRoot ? dom.queryAllVisibleDeep('kat-option, [role="option"], [role="listitem"], .option, li', ctrl.shadowRoot) : [])
        ].filter(isOptionLeaf);
        for (const el of ownEls) {
          collected.push(el.getAttribute?.('label') || dom.getDeepText(el) || '');
        }

        const globalNewEls = dom.queryAllVisibleDeep('[role="option"], kat-option, [role="listbox"] li, [role="listbox"] [role="listitem"], .option', document)
          .filter((el) => !beforeGlobalSet.has(el) && !isInsideOtherDropdown(el, ctrl) && !el.closest?.('#desktopSidebarHeader, #attribute-filter-button, [id^="hub-item-box-"]') && isOptionLeaf(el));
        for (const el of globalNewEls) {
          collected.push(el.getAttribute?.('label') || dom.getDeepText(el) || '');
        }
      };

      harvestVisible();
      if (opts.fast && !collected.length) {
        await dom.sleep(170);
        ensurePageSafe();
        harvestVisible();
      }

      const scrollBox = dom.queryAllVisibleDeep('[role="listbox"], .select-options, [part*="options"], ul', ctrl.shadowRoot || ctrl)
        .concat(
          dom.queryAllVisibleDeep(boxSelector, document)
            .filter((b) => !beforeBoxes.has(b) && !isInsideOtherDropdown(b, ctrl) && !b.closest?.('#desktopSidebarHeader, #attribute-filter-button'))
        )
        .find((box) => box.scrollHeight > box.clientHeight + 24);
      if (scrollBox) {
        let lastTop = -1;
        for (let s = 0; s < (opts.theme ? 80 : 12); s++) {
          if (opts.deadline && Date.now() > opts.deadline) {
            opts.errors?.push('下拉选项未滚动到底部');
            break;
          }
          const nextTop = scrollBox.scrollTop + Math.max(120, Math.floor(scrollBox.clientHeight * 0.85));
          if (nextTop === lastTop) break;
          lastTop = scrollBox.scrollTop;
          scrollBox.scrollTop = nextTop;
          await dom.sleep(opts.fast ? 65 : 130);
          ensurePageSafe();
          harvestVisible();
          if (scrollBox.scrollTop + scrollBox.clientHeight >= scrollBox.scrollHeight - 4) break;
        }
      }

      return cleanDropdownOptionTexts(collected);
    } finally {
      ensurePageSafe();
      // 仅收起本控件，不向页面、侧滑抽屉或其它输入框派发按键。
      const expanded = trigger.getAttribute?.('aria-expanded') === 'true' || ctrl.getAttribute?.('aria-expanded') === 'true';
      const popup = dom.queryAllVisibleDeep('[role="listbox"], kat-option, [role="option"]', document)
        .some(el => !beforeBoxes.has(el) && !beforeGlobalSet.has(el) && !isInsideOtherDropdown(el, ctrl));
      if (!isPredictive && (expanded || popup) && trigger.isConnected !== false) trigger.click?.();
      innerInp?.blur?.();
      ctrl.blur?.();
      await dom.sleep(opts.fast ? 35 : 120);
    }
  }

  function schemaControls(root) {
    const raw = deepList(BP_FIELDS, root).filter(el => enabled(el) &&
      el.getAttribute?.('name') !== 'AttributeFilter' &&
      !el.closest?.('#desktopSidebarHeader, #attribute-filter-button, [id^="hub-item-box-"], nav, header'));
    const widgets = new Set(raw);
    return raw.filter(el => {
      for (let cur = up(el); cur && cur !== root; cur = up(cur)) if (widgets.has(cur)) return false;
      return true;
    });
  }

  async function readSchemaFields(opts = {}, root = document.querySelector('#root') || document.body) {
    const dom = window.AMZ_KATANA_DOM;
    const fields = [];
    const seen = new Set();
    for (const ctrl of schemaControls(root)) {
      ensurePageSafe();
      const tag = ctrl.tagName.toLowerCase();
      const radio = isRadio(ctrl);
      const group = radio && (radioGroup(ctrl, root) || ctrl);
      const name = ctrl.getAttribute?.('name') || ctrl.name || '';
      const groupKey = name || group;
      if (radio && seen.has(groupKey)) continue;
      if (radio) seen.add(groupKey);
      const ctx = radio ? radioContext(ctrl, group, root) : findFieldRowContext(ctrl, root);
      const explicit = radio ? ctx.label : ctrl.getAttribute?.('label') || ctrl.getAttribute?.('aria-label');
      const label = cleanFieldLabel(explicit || ctx.label);
      const predictive = isPredictive(ctrl);
      const dropdown = !radio && (predictive || isDropdown(ctrl) ||
        Boolean(ctrl.shadowRoot?.querySelector?.('[role="combobox"], .select-header')));
      const radios = radio ? radioOptions(ctrl, group) : [];
      if (radio && !radios.length && tag !== 'kat-radio-group') radios.push(ctrl);
      const required = Boolean(opts.forceRequired || ctx.required || ctrl.required || /[＊*]/.test(explicit || '') ||
        radios.some(el => el.required || el.hasAttribute?.('required') || el.getAttribute?.('aria-required') === 'true'));
      const checked = radios.find(checkedRadio);
      const currentValue = radio ? (checked ? radioValue(checked) : tidy(tag === 'kat-radio-group' ? group.value : ''))
        : dom.readControlValue(ctrl);
      let options = radio ? cleanDropdownOptionTexts(radios.map(radioValue)) : [];
      const skip = dropdown && (opts.inspectOnly || (opts.requiredOnly && !required));
      if (dropdown && !skip) {
        if (opts.deadline && Date.now() >= opts.deadline) {
          opts.errors?.push('已达快速扫描时限，未展开 ' + label);
        } else {
          try {
            options = await extractDropdownOptionsReadOnly(ctrl, opts);
            if (opts.fast && !predictive && required && !options.length) opts.errors?.push('未读取到下拉选项：' + label);
          } catch (err) {
            if (err.blockedResult || !opts.errors) throw err;
            opts.errors.push(label + '：' + err.message);
          }
        }
      }
      ensurePageSafe();
      const helpText = sanitizeHelpText(ctx.helpText, currentValue, label);
      fields.push({
        label, required, tag, id: ctrl.id || '', name, currentValue,
        isDropdown: dropdown, isPredictive: predictive, optionsCount: options.length, options,
        ...(helpText ? { helpText } : {}),
        ...(skip ? { optionsSkipped: true } : {}),
        ...(radio ? { controlType: 'radio', type: 'radio' } : {})
      });
    }
    return fields;
  }

  function scanTabKey() {
    const active = document.querySelector('[id^="hub-item-box-"].active, [id^="hub-item-box-"][aria-current="page"]');
    return location.pathname.match(/\/create\/([^/?#]+)/)?.[1] || active?.id?.replace(/^hub-item-box-/, '') || '';
  }

  const filterButton = () => document.querySelector('#attribute-filter-button button, #attribute-filter-button');
  const variationHub = () => document.querySelector('#hub-item-box-variations');
  const variationSwitch = () => window.AMZ_KATANA_DOM.findControlByLabels(
    ['此商品具有变体', 'This product has variations'], 'checkbox', document);

  // 采集不走填表导航的固定等待，先确认目标路由，再等可见控件挂载。
  async function scanGoTo(key) {
    const dom = window.AMZ_KATANA_DOM;
    ensurePageSafe();
    if (scanTabKey() !== key) {
      const hub = document.querySelector('#hub-item-box-' + key);
      if (!hub) throw new Error('未找到栏目 ' + key);
      const target = hub.querySelector?.('a, button, [role="button"]') || hub;
      if (!enabled(target)) throw new Error('栏目尚未解锁 ' + key + '（请先完成产品识别点继续进入产品详情页后再扫描）');
      target.click();
      const ready = await dom.waitFor(() => dom.detectAuthOrCaptchaBlock().blocked || scanTabKey() === key, 2200, 60);
      ensurePageSafe();
      if (!ready || scanTabKey() !== key) throw new Error('栏目切换失败 ' + key);
      await dom.sleep(140);
    }
    ensurePageSafe();
    await dom.waitFor(() => dom.detectAuthOrCaptchaBlock().blocked ||
      dom.queryAllVisibleDeep(BP_FIELDS + ', kat-checkbox, kat-switch', document.querySelector('#root') || document.body).length,
    950, 70);
    ensurePageSafe();
    if (scanTabKey() !== key) throw new Error('页面已离开 ' + key);
  }

  function blankVariationPage(identity, url, opts = {}) {
    if (!identity.length || !/\/create\//.test(url.pathname)) return false;
    if (opts.strictBlankOnly === true) {
      if ([...url.searchParams].some(([k, v]) => /^(?:asin|sku|copyAsin|parentSku|productId|listingId)$/i.test(k) && v)) return false;
      if (identity.some(f => tidy(f.currentValue) && (!f.isDropdown ||
          /父\s*SKU|Parent SKU|变体|Variation|颜色|Color|尺码|Size|数量|quantity|品牌|brand/i.test(f.label)))) return false;
    }
    const dom = window.AMZ_KATANA_DOM;
    if (dom.findActivePanel?.() || document.querySelector('[data-variation-id], [data-child-sku], [data-variant-id]')) return false;
    const blockPattern = opts.strictBlankOnly === true
      ? /variation|sku|child_asin|parent_asin|item_name|color_name|size_name/i
      : /variation|sku|child_asin|parent_asin/i;
    return !dom.queryAllDeep('input, textarea, kat-input, kat-textarea', document).some(el => {
      const attr = [el.id, el.name, el.getAttribute?.('aria-label')].join(' ');
      return blockPattern.test(attr) &&
        !/checkbox|radio/.test(el.type || '') && Boolean(tidy(el.value));
    });
  }

  function sampleOpenAxisControls() {
    // 只检查已显示的区域。采样不打开编辑、添加、删除或确认流程。
    const out = Object.create(null);
    const cards = deepList('kat-side-panel, [role="dialog"], kat-card, [data-axis], [data-axis-label]', document);
    for (const card of cards) {
      const label = cleanFieldLabel(card.getAttribute?.('data-axis-label') || card.getAttribute?.('data-axis') ||
        textOf(deepList('h2, h3, h4, [role="heading"], kat-label, label', card)[0]));
      if (!label || /变体主题|variation theme/i.test(label)) continue;
      const fields = schemaControls(card).map(ctrl => ({
        label: findFieldRowContext(ctrl, card).label, tag: ctrl.tagName.toLowerCase(),
        isDropdown: isDropdown(ctrl), isPredictive: isPredictive(ctrl),
        options: cleanDropdownOptionTexts(Array.from(ctrl.options || []).map(o => typeof o === 'string' ? o : o.label || o.text || o.value))
      }));
      if (fields.length) out[label] = { axisLabel: label, fields };
    }
    return out;
  }

  function extractPageProductType() {
    const dom = window.AMZ_KATANA_DOM;
    const root = document.querySelector('#root') || document.body;
    if (!root) return '';
    const dedupeRepeat = s => tidy(s).replace(/^(.{2,30}?)(?:\s+\1)+$/, '$1').trim();
    const hits = deepList('kat-label, label, span, div, p, strong', root).filter(el => {
      if (deepList(BP_FIELDS, el).length) return false;
      const raw = el.getAttribute?.('text') || el.getAttribute?.('label') || dom.getDeepText(el) || el.textContent || '';
      const cleaned = dedupeRepeat(cleanFieldLabel(String(raw).replace(/(?:反馈|Feedback)[\s\S]*$/i, '')));
      return /^(?:产品类型|Product Type)$/i.test(cleaned);
    });
    for (const hit of hits) {
      let row = null;
      let cur = up(hit);
      for (let d = 0; d < 12 && cur && cur !== root; d++) {
        if (deepList(BP_FIELDS, cur).length > 0) break;
        const hasActionOrText = cur.querySelector?.('button, kat-button') ||
          deepList('strong, span, div, p', cur).some(el => el !== hit && !hit.contains(el) && !el.contains(hit));
        if (hasActionOrText) row = cur;
        cur = up(cur);
      }
      if (!row) continue;
      const insideSkip = el => {
        for (let p = el; p && p !== row; p = up(p)) {
          if (p === hit || /^(BUTTON|KAT-BUTTON|KAT-LABEL|LABEL)$/.test(p.tagName || '')) return true;
        }
        return false;
      };
      const cleanPt = raw => tidy(String(raw || '')
        .replace(/编辑|(?:\b)Edit(?:\b)/gi, ' ')
        .replace(/(?:反馈|Feedback)[\s\S]*/gi, '')
        .replace(/(?:示例包括|Examples include|选择最适合商品|Select the most appropriate)[\s\S]*/gi, '')
        .replace(/[＊*]/g, ' '));
      const nodes = deepList('strong, span, div, p', row)
        .filter(el => el !== row && !el.contains(hit) && !hit.contains(el) && !insideSkip(el))
        .sort((a, b) => (a.children?.length || 0) - (b.children?.length || 0));
      for (const el of nodes) {
        const val = dedupeRepeat(cleanPt(dom.getDeepText(el) || el.textContent || ''));
        if (val && val.length <= 80 && !/^(?:产品类型|Product Type|编辑|Edit|反馈|Feedback)$/i.test(val)) return val;
      }
      const fallback = dedupeRepeat(cleanPt(String(dom.getDeepText(row) || row.textContent || '').replace(/(?:产品类型|Product Type)/gi, ' ')));
      if (fallback && fallback.length <= 80 && !/^(?:编辑|Edit|反馈|Feedback)$/i.test(fallback)) return fallback;
    }
    return '';
  }

  function schemaOnlyScanUrl(raw) {
    try {
      const input = new URL(raw);
      if(input.origin!=='https://sellercentral.amazon.com')return '';
      if(!/^\/interactive\/listing\/workflow\/create(?:\/(?:product_identity|product_details|variations|safety_and_compliance|description|offer))?\/?$/.test(input.pathname))return '';
      const result=new URL(input.pathname,input.origin);
      for(const k of ['productType','itemType','recommendedBrowseNodeId']){
        const v=input.searchParams.get(k);
        if(v&&/^[A-Za-z0-9_-]{1,160}$/.test(v)&&!/^(undefined|null)$/i.test(v))result.searchParams.set(k,v);
      }
      return result.pathname+result.search;
    }catch{return '';}
  }
  function structureOnlyFields(fields) {
    return fields.map(f=>{
      const {label,required,tag,id,name,isDropdown,isPredictive,optionsSkipped,controlType,type}=f;
      const privateField=/(?:brand|manufacturer|item.?name|title|bullet|description|search.?term|seller|merchant|sku|asin|product.?id|品牌|制造商|标题|商品名称|描述|要点|卖家|搜索词)/i.test([label,id,name].join(' '));
      const options=privateField||isPredictive?[]:(f.options||[]).filter(o=>typeof o==='string');
      const helpText=sanitizeHelpText(f.helpText,f.currentValue,label);
      return {label,required,tag,id,name,isDropdown,isPredictive,optionsSkipped,controlType,type,options,optionsCount:options.length,...(helpText?{helpText}:{})};
    });
  }

  async function scanBlueprint(opts) {
    const dom = window.AMZ_KATANA_DOM;
    const originalTab = scanTabKey();
    const url = new URL(location.href);
    const param = k => {
      const val = tidy(url.searchParams.get(k));
      return /^(?:undefined|null)$/i.test(val) ? '' : val;
    };
    const tabs = { product_identity: [], product_details: [], safety_and_compliance: [] };
    const errors = [];
    const fast = !opts.expandAllAttributes && opts.requiredOnly !== false;
    const deadline = fast ? Date.now() + (Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 25000) : 0;
    const mode = opts.expandAllAttributes ? 'all' : 'required';
    let hasHighlights = false, supportsVariations = false;
    let detectedProductType = '', detectedItemType = '', itemTypeKeyword = '';
    let variationThemes = [], sampledAxisDrawers = {};
    let temporary = false, allowToggle = false;
    const capture = async (key, work) => {
      try {
        ensurePageSafe();
        await work();
        ensurePageSafe();
      } catch (err) {
        if (err.blockedResult) throw err;
        ensurePageSafe();
        errors.push(key + '：' + err.message);
      }
    };
    async function collect(key) {
      await scanGoTo(key);
      let requiredFilterApplied = false;
      if (key !== 'product_identity' && filterButton()) {
        const changed = await selectAttributeFilter(mode, true);
        ensurePageSafe();
        if (!changed) errors.push(key + '：属性筛选未就绪');
        else if (mode === 'required') requiredFilterApplied = true;
      }
      tabs[key] = await readSchemaFields({ fast, requiredOnly: fast, deadline, errors });
      if (requiredFilterApplied && tabs[key].length > 0 && tabs[key].every(f => !f.required)) {
        tabs[key] = await readSchemaFields({ fast, requiredOnly: fast, forceRequired: true, deadline, errors });
      }
      if (!tabs[key].length) errors.push(key + '：没有可见字段');
    }
    async function restoreToggle() {
      if (!temporary) return;
      await scanGoTo('product_identity');
      const toggle = variationSwitch();
      if (!toggle) throw new Error('无法定位原变体开关，请人工确认状态');
      if (dom.readToggleState(toggle)) await dom.setToggleState(toggle, false, document);
      ensurePageSafe();
      if (dom.readToggleState(variationSwitch() || toggle)) throw new Error('未能恢复变体开关，请人工确认');
      temporary = false;
    }
    if (!originalTab) throw new Error('请先打开添加商品工作流');
    try {
      await capture('产品识别', async () => {
        await collect('product_identity');
        detectedProductType = extractPageProductType();
        const itemKwField = tabs.product_identity.find(f => f.id === 'item_type_keyword-0-value' || /产品类型关键字|Item Type Keyword/i.test(f.label));
        const kwCtrl=dom.queryAllDeep('#item_type_keyword-0-value',document)[0];
        const selectedLabel=tidy(kwCtrl?.getAttribute?.('selected-label')||kwCtrl?.shadowRoot?.querySelector?.('.select-header, [part*="selected"], .selected')?.textContent);
        const cleanKw = s => tidy(s).replace(/\s*(?:示例|Examples?\s*include|Example)[:：][\s\S]*$/i, '').trim();
        if(itemKwField){itemTypeKeyword=cleanKw(selectedLabel||tidy(itemKwField.currentValue));detectedItemType=tidy(itemKwField.currentValue);}
        if(/[>›]/.test(detectedItemType))detectedItemType='';
        hasHighlights = tabs.product_identity.some(f => /商品亮点|产品亮点|product[ _-]?highlights?/i.test(f.label + ' ' + f.id)) ||
          Boolean(dom.findControlByLabels(['商品亮点', 'Product Highlights'], 'input', document));
        const toggle = variationSwitch();
        supportsVariations = Boolean(variationHub() || toggle);
        allowToggle = !variationHub() && toggle && enabled(toggle) && !dom.readToggleState(toggle) &&
          blankVariationPage(tabs.product_identity, url, opts);
      });
      await capture('产品详情', () => collect('product_details'));
      supportsVariations ||= Boolean(variationHub());
      if (opts.collectVariationThemes !== false && supportsVariations) {
        await capture('变体主题', async () => {
          if (!variationHub()) {
            const detailBlocker = opts.strictBlankOnly === true
              ? /变体|variation|父\s*SKU|parent SKU|色彩地图|颜色|尺码|尺寸|color|size|包装内数量/i
              : /父\s*SKU|parent SKU/i;
            if (!allowToggle || !tabs.product_details.length || tabs.product_details.some(f =>
              tidy(f.currentValue) && detailBlocker.test(f.label)))
              throw new Error('已有数据或页面非空，未更改变体开关（如需采集变体主题，请先手动打开页面上的「此商品具有变体」开关后再点扫描）');
            await scanGoTo('product_identity');
            const toggle = variationSwitch();
            const current = await readSchemaFields({ inspectOnly: true });
            if (!variationHub()) {
              if (!toggle || !enabled(toggle) || dom.readToggleState(toggle) || !blankVariationPage(current, url, opts))
                throw new Error('页面状态已变化，未操作开关');
              temporary = true;
              await dom.setToggleState(toggle, true, document);
              ensurePageSafe();
              await dom.waitFor(() => variationHub() || dom.detectAuthOrCaptchaBlock().blocked, 1600, 80);
              ensurePageSafe();
              if (!variationHub()) throw new Error('临时开启后仍未出现变体栏目');
            }
          }
          await scanGoTo('variations');
          const ctrl = await dom.waitFor(() => findThemeControl(), 1000, 80);
          ensurePageSafe();
          if (opts.sampleAxisDrawers === true) sampledAxisDrawers = sampleOpenAxisControls();
          if (!ctrl) throw new Error('主题下拉框不可见，未更改现有主题');
          variationThemes = await extractDropdownOptionsReadOnly(ctrl, { fast, deadline, errors, theme: true });
          if (!variationThemes.length) throw new Error('未读到主题选项');
        });
        if (temporary) await capture('恢复变体开关', restoreToggle);
      }
      await capture('安全与合规', () => collect('safety_and_compliance'));
    } finally {
      // 登录或异常页面上绝不继续操作，包括导航和恢复动作。
      ensurePageSafe();
      if (temporary) await capture('恢复变体开关', restoreToggle);
      if (opts.restoreOriginalTab !== false && scanTabKey() !== originalTab)
        await capture('恢复原栏', () => scanGoTo(originalTab));
    }
    const THEME_AXIS_RE = /颜色|色彩|尺码|尺寸|样式|风格|数量|包装|材质|材料|图案|香味|口味|腿型|木材|饰面|表面處理|品項形狀|形状|长度|宽度|方向|集合|color|size|style|quantity|number_of_items|material|pattern|scent|flavor|leg|wood|finish|shape|length|width|orientation|collection/i;
    const copiedFilledAxisHints = [];
    const seenCopiedAxes = new Set();
    for (const f of tabs.product_details) {
      if (!tidy(f.currentValue)) continue;
      const rawSig = `${cleanFieldLabel(f.label)} ${f.id || ''} ${f.name || ''}`;
      if (!THEME_AXIS_RE.test(rawSig)) continue;
      const cleanLbl = cleanFieldLabel(f.label);
      const k = `${cleanLbl}|${f.id || ''}`;
      if (seenCopiedAxes.has(k)) continue;
      seenCopiedAxes.add(k);
      copiedFilledAxisHints.push({ label: cleanLbl, id: f.id || '', required: Boolean(f.required) });
    }
    if (opts.remoteSchemaOnly === true) {
      for (const key of Object.keys(tabs)) tabs[key] = structureOnlyFields(tabs[key]);
      sampledAxisDrawers = {}; // Do not export content from copied variation cards.
    }
    const fields = Object.values(tabs).flat();
    return {
      ok: true, schemaVersion: 2, complete: !errors.length && Object.values(tabs).every(list => list.length > 0),
      exportedAt: new Date().toISOString(), url: schemaOnlyScanUrl(url.href), pathname: url.pathname, originalTab,
      productType: param('productType') || detectedProductType, itemType: param('itemType') || detectedItemType, itemTypeKeyword, browseNodeId: param('recommendedBrowseNodeId'),
      hasHighlights, supportsVariations, variationThemes, sampledAxisDrawers,
      ...(copiedFilledAxisHints.length ? { copiedFilledAxisHints } : {}),
      tabs, fields,
      totalFields: fields.length, dropdownCount: fields.filter(f => f.isDropdown).length, errors: opts.remoteSchemaOnly === true ? errors.map(() => '部分栏目或选项未采集，请人工核对') : errors
    };
  }


  async function dumpCurrentPageSchema(opts = {}) {
    const dom = window.AMZ_KATANA_DOM;
    const guard = dom.detectAuthOrCaptchaBlock();
    if (guard.blocked) {
      return { ok: false, blockedByAuthOrCaptcha: true, blockReason: guard.reason };
    }

    if (opts.scope === 'CROSS_TAB') return scanBlueprint(opts);

    if (opts.expandAllAttributes === true) {
      await selectAttributeFilter('all');
      await dom.sleep(500);
    }

    const fields = await readSchemaFields();
    const activeHub = document.querySelector('[id^="hub-item-box-"].active, [id^="hub-item-box-"][aria-current="page"]');
    const headingEl = document.querySelector('#root h1, #root h2');
    const activeSection = String(activeHub?.textContent || headingEl?.textContent || '').replace(/\s+/g, ' ').trim();
    const filterBtn = document.querySelector('#attribute-filter-button button, #attribute-filter-button');
    const filterMode = String(filterBtn?.textContent || '').replace(/\s+/g, ' ').trim();

    return {
      ok: true,
      exportedAt: new Date().toISOString(),
      url: location.href,
      pathname: location.pathname,
      activeSection,
      filterMode,
      totalFields: fields.length,
      dropdownCount: fields.filter((f) => f.isDropdown).length,
      fields
    };
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return;
    if (message?.type === 'AMZ_DUMP_PAGE_SCHEMA') {
      (async () => {
        try {
          const res = await dumpCurrentPageSchema(message.options || {});
          sendResponse(res);
        } catch (err) {
          sendResponse(err.blockedResult || { ok: false, error: err.message });
        }
      })();
      return true;
    }
    if (message?.type === 'AMZ_COPY_FROM_ASIN') {
      (async () => {
        try {
          const res = await runCopyFromAsin(message.asin, {strictAsin:message.strictAsin===true});
          sendResponse(res);
        } catch (err) {
          sendResponse({ ok: false, error: err.message });
        }
      })();
      return true;
    }
    if (message?.type === 'AMZ_RUN_STAGE1_BUILD') {
      (async () => {
        try {
          const res = await runStage1Build(message.task, message.selectors, message.dryRunOnly, {
            saveAsDraft: Boolean(message.saveAsDraft),
            colorGroups: message.colorGroups || []
          });
          sendResponse(res);
        } catch (err) {
          sendResponse(err.blockedResult || { ok: false, error: err.message });
        }
      })();
      return true;
    }
  });
})();
