'use strict';

// Run from either the review tree or the merged project. Always use the installed compiler.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const base = path.join(__dirname, '..');
const project = path.basename(base) === '.gpt-staging' ? path.dirname(base) : base;
const blueprint = require(path.join(project, 'server/category-blueprint.cjs'));
const read = name => fs.readFileSync(path.join(base, 'ziniao-extension', name), 'utf8');
const driver = read('drivers/add-product-driver.js');
const runner = read('runner.js');
const html = read('runner.html');
const plain = x => JSON.parse(JSON.stringify(x));
const cross = { scope: 'CROSS_TAB' };
const listing = 'https://sellercentral.amazon.com/interactive/listing/workflow/create/';
const axes = [
  { key: 'itemPackageQuantity', label: '包装内数量', drawerMode: 'GENERIC_TEXT' },
  { key: 'color', label: '颜色', drawerMode: 'COLOR_MAP_TEXT' },
  { key: 'style', label: '样式', drawerMode: 'GENERIC_DROPDOWN' }
];
const plan = { hasVariations: true, axes, themeLabel: '包装内数量 + 颜色 + 样式', imageGroupAxisKey: 'color' };
const variants = ['1', '11'].map((qty, i) => ({
  axisValues: { itemPackageQuantity: qty, color: 'Red', style: 'Classic' },
  childSku: 'C-' + qty, stockQty: i * 3, priceUsd: 12 + i, enColor: 'Red'
}));
const task = () => ({ attributes: { fieldInstructions: [], variationPlan: plan, titlePolicy: { maxChars: 200 } },
  parentSku: 'PARENT', enTitle: 'Long product name '.repeat(12), variants: structuredClone(variants) });

function matches(e, selectors) {
  return selectors.split(',').some(s => {
    s = s.trim();
    if (s.includes(' ' ) && !s.includes('[')) s = s.split(' ').at(-1);
    for (const m of s.matchAll(/:not\(([^)]+)\)/g)) if (matches(e, m[1])) return false;
    s = s.replace(/:not\([^)]+\)/g, '');
    const tag = s.match(/^[\w-]+/)?.[0];
    const id = s.match(/^#([\w-]+)/)?.[1];
    if (tag && tag.toUpperCase() !== e.tagName || id && id !== e.id) return false;
    if (s.startsWith('.') || s.includes('].active')) return false;
    for (const [, k, op, value] of s.matchAll(/\[([\w-]+)(?:([*^$]?=)["']?([^\]"']*)["']?)?\]/g)) {
      const a = e.getAttribute(k);
      if (a == null || op && !a[({ '=': 'includes', '^=': 'startsWith', '*=': 'includes', '$=': 'endsWith' })[op]](value)) return false;
      if (op === '=' && a !== value) return false;
    }
    return !s.includes(':disabled') || e.disabled;
  });
}

function el(tag, props = {}, ...children) {
  const e = {
    tagName: tag.toUpperCase(), children: [], value: '', text: '', id: '', name: '', top: 10, isConnected: true,
    get textContent() { return [this.text, ...this.children.map(c => c.textContent)].filter(Boolean).join(' '); },
    get innerText() { return this.textContent; },
    append(...items) { items.forEach(c => { c.parentElement = this; this.children.push(c); }); return this; },
    remove() { this.parentElement.children = this.parentElement.children.filter(c => c !== this); this.isConnected = false; },
    getAttribute(k) { return this[k] == null || this[k] === false || this[k] === '' ? null : String(this[k]); },
    hasAttribute(k) { return this.getAttribute(k) != null; },
    getRootNode() { return this.rootNode || {}; },
    getBoundingClientRect() { return { top: this.top, bottom: this.top + 20, width: 100, height: 20, left: 1, right: 101 }; },
    contains(c) { return this === c || this.children.some(x => x.contains(c)); },
    closest(s) { return matches(this, s) ? this : this.parentElement?.closest(s); },
    querySelectorAll(s) { return this.children.flatMap(c => [...(matches(c, s) ? [c] : []), ...c.querySelectorAll(s)]); },
    querySelector(s) { return this.querySelectorAll(s)[0] || null; },
    scrollIntoView() {}, focus() {}, blur() {}, click() { return this.onclick?.(); },
    dispatchEvent(event) { assert.notEqual(event.key, 'Escape'); },
    ...props
  };
  return e.append(...children);
}
const input = (label, id, options = {}) => el('kat-input', { label, id, ...options });
const drop = (label, id, options, required = true) => el('kat-dropdown', { label, id, options, required });
const button = (text, onclick, top) => el('button', { text, onclick, top: top || 10 });
function radio(label, name, native = false) {
  const group = el(native ? 'div' : 'kat-radio-group', { label, id: name, required: true });
  for (const value of ['Yes', 'No']) {
    const choice = el(native ? 'input' : 'kat-radiobutton', { type: 'radio', label: value, name, id: name + value, value });
    choice.onclick = () => {
      for (const sibling of group.children) sibling.checked = sibling === choice;
      group.value = value;
    };
    group.append(choice);
  }
  return group;
}

function environment({ start = 'offer', hub = true, blank = false } = {}) {
  const log = { toggles: [], confirms: [], tabs: [], writes: [], sleeps: [], filters: [] };
  const pages = Object.fromEntries(['product_identity', 'product_details', 'safety_and_compliance', 'variations', 'offer', 'description']
    .map(key => [key, el('main', { id: 'root' })]));
  const location = new URL(listing + start + '?productType=TABLE&itemType=table-legs&recommendedBrowseNodeId=09189');
  const state = { tab: start, hub, blocked: '', panel: null };
  const nav = Object.fromEntries(Object.keys(pages).map(key => [key, button(key, () => {
    state.tab = key;
    location.pathname = '/interactive/listing/workflow/create/' + key;
    log.tabs.push(key);
    state.onTab?.(key);
  })]));
  const document = {
    get body() { return pages[state.tab]; },
    getElementById(id) { return this.body.querySelectorAll('[id]').find(x => x.id === id) || null; },
    querySelectorAll(sel) { return this.body.querySelectorAll(sel); },
    querySelector(s) {
      if (s.startsWith('#hub-item-box-')) {
        const key = s.slice('#hub-item-box-'.length);
        return key === 'variations' && !state.hub ? null : nav[key];
      }
      return s === '#root' ? this.body : this.body.querySelector(s);
    },
    addEventListener() {}, removeEventListener() {}
  };
  const all = (s, root = document) => root.querySelectorAll(s).filter(e => !e.hidden && e.isConnected);
  const write = (e, value, type) => {
    log.writes.push([e.id, value, type]);
    e.value = value;
    return true;
  };
  const dom = {
    queryAllVisibleDeep: all, queryAllDeep: all, queryDeep: (s, root) => all(s, root)[0],
    isVisible: e => !!e && !e.hidden && e.isConnected,
    sleep: async n => { log.sleeps.push(n); }, humanJitter: async () => {},
    waitFor: async callback => callback() || null, getDeepText: e => e.textContent || '',
    detectAuthOrCaptchaBlock: () => ({ blocked: !!state.blocked, reason: state.blocked }),
    readControlValue: e => e.value, readToggleState: e => !!e.checked,
    setToggleState: async (e, v) => {
      e.checked = v;
      if (e.id === 'variations') { state.hub = v; log.toggles.push(v); }
      return true;
    },
    findControlByLabels(labels, kind, root = document, opts = {}) {
      const sel = { input: 'kat-input,kat-predictive-input,kat-textarea,input,textarea', dropdown: 'kat-dropdown,select',
        checkbox: 'kat-checkbox', radio: 'input[type="radio"],kat-radiobutton' }[kind] || kind;
      const includes = (s, kw) => kw.test ? kw.test(s) : s.toLowerCase().includes(String(kw).toLowerCase());
      return all(sel, root).find(e => labels.some(x => includes(e.label || '', x)) &&
        !(opts.excludeLabels || []).some(x => includes(e.label || '', x))) || null;
    },
    setInputValue: async (e, value) => write(e, value, 'text'),
    clearInputControl: async e => write(e, '', 'clear'),
    setPredictiveInput: async (e, value) => write(e, value, 'predictive'),
    selectDropdown: async (e, candidates, root, opts = {}) => {
      for (const v of candidates) {
        const hit = e.options.find(x => !opts.excludeRegex?.test(x) && (v?.test ? v.test(x) : x === v));
        if (hit) return write(e, hit, 'dropdown');
      }
      return false;
    },
    selectRadio: async () => false,
    clickButton: async (labels, root = document) => {
      const hit = all('button,kat-button', root).find(b => !b.disabled && labels.some(s => s.test ? s.test(b.text) : s === b.text));
      if (!hit) return false;
      hit.click();
      return true;
    },
    findActivePanel: re => state.panel && (!re || re.test(state.panel.textContent)) ? state.panel : null,
    collectPageValidationErrors: () => [], collectSidebarErrors: () => []
  };
  const toggle = el('kat-checkbox', { label: 'This product has variations', id: 'variations', checked: hub });
  pages.product_identity.append(input('Item Name', 'item_name', { value: blank ? '' : 'Original' }),
    input('Product Highlights', 'highlights'), toggle);
  pages.product_details.append(input('型号名称', 'model_name-0-value', { required: true }),
    drop('* Finish Type Feedback', 'finish_type-0-value', ['Gloss', 'Matte']),
    input('Item Height', 'item_height-0-value', { required: true }),
    drop('Item Height Unit', 'item_height-0-unit', ['Inches', 'Feet']),
    drop('Optional', 'extra', ['A', 'B'], false));
  pages.safety_and_compliance.append(radio('Batteries Required', 'batteries_required-0-value'),
    drop('Country of Origin', 'country_of_origin-0-value', ['China', 'USA']));
  for (const key of ['product_details', 'safety_and_compliance']) {
    const filter = button('Recommended', () => {
      for (const text of ['Required', 'All']) pages[key].append(el('li', { text, onclick() {
        log.filters.push(text);
        filter.text = text;
        this.remove();
      } }));
    });
    filter.id = 'attribute-filter-button';
    pages[key].append(filter);
  }
  const theme = drop('Variation theme', 'variation_theme', ['包装内数量', '包装内数量 + 颜色', plan.themeLabel, 'Team']);
  const step1 = el('li', { text: '1. Select variation theme' }, theme, button('Confirm', () => log.confirms.push(1)));
  const step2 = el('li', { text: '2. Add variation options' }, button('Confirm', () => log.confirms.push(2)));
  pages.variations.append(step1, step2);
  let listener;
  const chrome = { runtime: { id: 'test', onMessage: { addListener(f) { listener = f; } } } };
  const context = { chrome, window: { AMZ_KATANA_DOM: dom }, document, location, console, URL, Event, MouseEvent: Event,
    KeyboardEvent: class { constructor(type, p) { Object.assign(this, p); } }, setTimeout: fn => fn() };
  // Only the VM gets references to closure-local helpers. The shipped driver has no test hooks.
  const names = ['executeFieldInstruction', 'fillProductIdentityTab', 'fillProductDetailsTab', 'fillSafetyTab',
    'fillVariationsTab', 'fillVariationsStep3Cards', 'fillOfferTab', 'fillAxisControl', 'addAxisOptions', 'imageKeys',
    'fillSizeControlGroup', 'getAddedDrawerOptionChips', 'matchVariantToText', 'cardMatches', 'axisValue',
    'buildChildTitle', 'extractDropdownOptionsReadOnly', 'readSchemaFields', 'readPanelVariantLabel'];
  vm.runInNewContext(driver.replace(/\}\)\(\);\s*$/, 'globalThis.api = {' + names.join(',') + '};})();'), context);
  const send = message => new Promise(resolve => assert.equal(listener(message, { id: 'test' }, resolve), true));
  const scan = options => send({ type: 'AMZ_DUMP_PAGE_SCHEMA', options });
  return { state, log, pages, nav, dom, document, location, send, scan, listener, api: context.api, theme, step1, step2 };
}

test('v2 → 正式蓝图编译器，保留原始参数、必填枚举、数值单位、单选及噪音主题', async () => {
  const h = environment();
  h.step2.append(el('kat-card', { 'data-axis-label': '样式' }, drop('样式', 'style', ['Classic', 'Other'])));
  const s = plain(await h.scan({ ...cross, sampleAxisDrawers: true }));
  assert.equal(s.ok, true, s.error);
  assert.equal(s.complete, true, JSON.stringify(s.errors));
  assert.equal(s.schemaVersion, 2);
  assert.deepEqual([s.productType, s.itemType, s.browseNodeId], ['TABLE', 'table-legs', '09189']);
  assert.ok(s.hasHighlights && s.supportsVariations && s.exportedAt);
  assert.equal(s.originalTab, 'offer');
  assert.equal(h.state.tab, 'offer');
  assert.deepEqual(h.log.tabs, ['product_identity', 'product_details', 'variations', 'safety_and_compliance', 'offer']);
  assert.deepEqual(h.log.filters, ['Required', 'Required']);
  assert.deepEqual(h.log.writes, []);
  assert.deepEqual(h.log.toggles, []);
  assert.deepEqual(h.log.confirms, []);
  assert.deepEqual(s.variationThemes, h.theme.options);
  assert.equal(s.sampledAxisDrawers['样式'].fields[0].isDropdown, true);
  assert.deepEqual(Object.values(s.tabs).flat(), s.fields);
  assert.equal(s.totalFields, s.fields.length);
  assert.equal(s.dropdownCount, 4);
  assert.ok(s.fields.find(f => f.id === 'extra').optionsSkipped);
  assert.deepEqual(s.fields.find(f => f.controlType === 'radio').options, ['Yes', 'No']);
  assert.ok(h.log.sleeps.reduce((a, b) => a + b, 0) < 10000);
  const bp = blueprint.compileScannedSchemaToBlueprint(s);
  assert.equal(bp.productType, 'TABLE');
  const height = bp.perProductRequiredFields.find(f => f.controlType === 'number_with_unit');
  assert.deepEqual(height.unitOptions, ['Inches', 'Feet']);
  assert.equal(height.unitSelectorId, 'item_height-0-unit');
  assert.deepEqual(bp.perProductRequiredFields.find(f => f.labelZh === 'Finish Type' || f.key === 'finishType').options, ['Gloss', 'Matte']);
  assert.ok(bp.perProductRequiredFields.some(f => f.controlType === 'radio' && f.key === 'batteriesRequired' && /^(?:No|否)$/i.test(f.defaultValue)));
  assert.equal(bp.variationThemes.find(t => t.label === 'Team').enabled, false);
  assert.equal(bp.variationThemes.find(t => t.label === plan.themeLabel).axes.length, 3);
});

test('单栏旧格式及原生 radio 同名归并，旧调用不跨栏', async () => {
  const h = environment({ start: 'safety_and_compliance' });
  const group = radio('Another question', 'other', true);
  group.children[1].click();
  h.document.body.append(group);
  const s = plain(await h.scan());
  assert.equal(s.schemaVersion, undefined);
  assert.equal(s.totalFields, 3);
  assert.deepEqual(s.fields.at(-1).options, ['Yes', 'No']);
  assert.equal(s.fields.at(-1).currentValue, 'No');
  assert.deepEqual(h.log.tabs, []);
  assert.ok(blueprint.compileScannedSchemaToBlueprint(s).fixedDefaults.length);
});

test('空白页临时开关开启、取主题、恢复，绝不确认', async () => {
  const h = environment({ start: 'description', hub: false, blank: true });
  const s = await h.scan(cross);
  assert.equal(s.complete, true, JSON.stringify(s.errors));
  assert.deepEqual(h.log.toggles, [true, false]);
  assert.equal(h.state.hub, false);
  assert.equal(h.state.tab, 'description');
  assert.equal(s.variationThemes.length, 4);
  assert.deepEqual(h.log.confirms, []);
});
test('主题消失也能恢复开关，保留部分成功与错误', async () => {
  const h = environment({ hub: false, blank: true });
  h.theme.remove();
  const s = await h.scan(cross);
  assert.equal(s.complete, false);
  assert.match(s.errors.join(' '), /主题/);
  assert.deepEqual(h.log.toggles, [true, false]);
  assert.equal(h.state.tab, 'offer');
  assert.ok(s.tabs.safety_and_compliance.length);
});
test('严格空白模式下有标题、复制来源、已填变体或编辑均禁止临时切换；默认测试模式可在有标题与ASIN页自动试探主题并恢复', async () => {
  for (const cause of ['title', 'asin', 'child', 'edit']) {
    const h = environment({ hub: false, blank: cause !== 'title' });
    if (cause === 'asin') h.location.searchParams.set('asin', 'B0TEST');
    if (cause === 'child') h.pages.product_details.append(input('包装内数量', 'qty', { value: '1' }));
    if (cause === 'edit') h.state.onTab = key => {
      if (key === 'product_details') h.pages.product_identity.children[0].value = 'typing';
    };
    const strict = await h.scan({ ...cross, strictBlankOnly: true });
    assert.equal(strict.complete, false, cause);
    assert.deepEqual(h.log.toggles, []);
    assert.deepEqual(h.log.writes, []);
  }
  for (const cause of ['title', 'asin']) {
    const h = environment({ hub: false, blank: cause !== 'title' });
    if (cause === 'asin') h.location.searchParams.set('asin', 'B0TEST');
    const res = await h.scan(cross);
    assert.equal(res.complete, true, cause);
    assert.ok(res.variationThemes.length > 0, cause);
    assert.deepEqual(h.log.toggles, [true, false]);
    assert.deepEqual(h.log.confirms, []);
    assert.deepEqual(h.log.writes, []);
  }
});
test('全属性、跳过主题、保留末栏及 URL 空值', async () => {
  const h = environment();
  h.location.searchParams.set('itemType', 'undefined');
  h.pages.product_identity.children[1].remove();
  const s = await h.scan({ ...cross, expandAllAttributes: true, collectVariationThemes: false, restoreOriginalTab: false });
  assert.equal(s.itemType, '');
  assert.equal(s.hasHighlights, false);
  assert.equal(s.fields.find(f => f.id === 'extra').options.length, 2);
  assert.deepEqual(h.log.filters, ['All', 'All']);
  assert.ok(!h.log.tabs.includes('variations'));
  assert.equal(h.state.tab, 'safety_and_compliance');
});
test('拒绝外部发送者，起始与中途守卫保持原错误结构，异常后不再导航或填值', async () => {
  const h = environment();
  const expected = { ok: false, blockedByAuthOrCaptcha: true, blockReason: 'captcha' };
  assert.equal(h.listener({ type: 'AMZ_DUMP_PAGE_SCHEMA' }, { id: 'foreign' }, assert.fail), undefined);
  h.state.blocked = 'captcha';
  for (const type of ['AMZ_DUMP_PAGE_SCHEMA', 'AMZ_RUN_STAGE1_BUILD', 'AMZ_COPY_FROM_ASIN']) {
    assert.deepEqual(plain(await h.send({ type, options: cross, task: task(), asin: 'B012345678' })), expected);
  }
  h.state.blocked = '';
  h.state.onTab = key => { if (key === 'product_details') h.state.blocked = 'captcha'; };
  assert.deepEqual(plain(await h.scan(cross)), expected);
  assert.deepEqual(h.log.tabs, ['product_identity', 'product_details']);
  assert.deepEqual(h.log.writes, []);
});
test('抽屉内动态下拉只读开合，无 Escape、无选择，排除页面既有选项', async () => {
  const h = environment();
  const d = drop('Dynamic', 'dynamic', []);
  const p = el('kat-side-panel', {}, d);
  h.state.panel = p;
  h.document.body.append(p, el('kat-option', { text: 'Other' }));
  let clicks = 0;
  d.onclick = () => {
    if (++clicks === 1) d.append(el('kat-option', { text: 'Small' }), el('kat-option', { text: 'Large' }));
    else d.children.length = 0;
  };
  assert.deepEqual(plain(await h.api.extractDropdownOptionsReadOnly(d, { fast: true })), ['Small', 'Large']);
  assert.equal(clicks, 2);
  assert.equal(d.value, '');
  assert.equal(p.isConnected, true);
});

const ins = (controlType, selectorId, value, label, extras) =>
  ({ controlType, selectorId, value, amazonLabels: [label], ...extras });
test('文本优先按 ID，禁用时按标签和排除项回退，文本/下拉双向容错', async () => {
  const h = environment();
  const execute = h.api.executeFieldInstruction;
  h.document.body.append(input('Size System', 'system'), input('Size', 'size'), input('Size', 'disabled', { disabled: true }),
    drop('Finish', 'fin', ['Matte', 'Gloss']), input('Serial', 'serial'));
  assert.ok(await execute(ins('text', 'serial', 'a', 'Size')));
  assert.ok(await execute(ins('text', 'disabled', 'M', 'Size', { excludeLabels: ['System'] })));
  assert.ok(await execute(ins('text', '', 'Gloss', 'Finish')));
  assert.ok(await execute(ins('dropdown', 'missing', 'b', 'Serial')));
  assert.deepEqual(h.log.writes, [['serial', 'a', 'text'], ['size', 'M', 'text'], ['fin', 'Gloss', 'dropdown'], ['serial', 'b', 'text']]);
});
test('联想候选、数值 0、单位选择、级联等待', async () => {
  const h = environment();
  const execute = h.api.executeFieldInstruction;
  h.document.body.append(el('kat-predictive-input', { label: 'Material', id: 'mat' }),
    drop('Height Unit', 'u', ['Inches', 'Feet']), input('Height', 'n'), drop('Class', 'cls', ['Alpha', 'Numeric']));
  assert.ok(await execute(ins('predictive', 'mat', 'Oak', 'Material')));
  assert.ok(await execute(ins('number_with_unit', '', 0, 'Height', { unitAmazonLabels: ['Height Unit'], unitValue: 'Feet' })));
  assert.ok(await execute(ins('number_with_unit', 'n', 3, 'Height', { unitSelectorId: 'u', unitValue: 'Inches' })));
  assert.ok(await execute(ins('dropdown', 'cls', 'Alpha', 'Class', { key: 'sizeClass' })));
  assert.deepEqual(h.log.writes.slice(0, 3), [['mat', 'Oak', 'predictive'], ['n', '0', 'text'], ['u', 'Feet', 'dropdown']]);
  assert.equal(h.document.getElementById('u').value, 'Inches');
  assert.equal(h.log.sleeps.at(-1), 450);
});
test('是/否、布尔和自定义单选限定当前行，找不到组选项绝不串写', async () => {
  const h = environment();
  const a = radio('Other', 'a'), b = radio('Battery', 'b'), c = radio('Type', 'c', true);
  c.children[1].label = 'Retail';
  h.document.body.append(a, b, c);
  for (const val of ['是', 'false', true, '否']) {
    assert.ok(await h.api.executeFieldInstruction(ins('radio', 'b', val, 'Other')));
    assert.equal(b.value, val === true || val === '是' ? 'Yes' : 'No');
  }
  assert.ok(await h.api.executeFieldInstruction(ins('radio', 'cYes', 'Retail', 'Type')));
  assert.equal(c.value, 'No');
  assert.equal(a.value, '');
  assert.equal(await h.api.executeFieldInstruction(ins('radio', '', 'Yes', 'Missing')), false);
});
test('多值字段仅在目标行添加输入框，数量不足时不写其他行', async () => {
  const h = environment();
  const row = el('section', {}, input('Benefits', 'b-0'));
  row.append(button('Add more', () => row.append(input('Benefits', 'b-' + row.children.length))));
  h.document.body.append(el('section', {}, input('Other', 'other'), button('Add more', assert.fail)), row);
  assert.ok(await h.api.executeFieldInstruction(ins('multi_text', 'b-0', ['A', 'B', 'C'], 'Benefits')));
  assert.deepEqual(h.log.writes.map(x => x[1]), ['A', 'B', 'C']);
  assert.equal(await h.api.executeFieldInstruction(ins('multi_text', 'unknown', ['A', 'B'], 'Missing')), false);
});

test('按栏执行复制任务，长标题、亮点清空、搜索词与发布日期处理，合规栏不注入服饰默认值', async () => {
  const h = environment();
  const extra = input('Identity extra', 'extra1');
  const highlights = h.pages.product_identity.children[1];
  highlights.value = 'competitor';
  h.pages.product_identity.append(extra);
  const terms = input('Generic Keyword', 'terms'), manufacturer = input('Manufacturer', 'maker');
  const date = input('Product Site Launch Date', 'launch', { value: '2099-03-04' });
  const inner = input('Inner Material', 'inner');
  h.pages.product_details.append(terms, manufacturer, date, input('Color Map', 'color_map', { required: true }),
    input('包装内数量', 'qty', { required: true }), input('未知项', 'unknown', { required: true }));
  h.pages.safety_and_compliance.append(inner);
  const attr = {
    titlePolicy: { maxChars: 200, hasHighlights: false }, variationPlan: plan, brandName: 'Our Brand',
    fieldInstructions: [
      { ...ins('text', 'extra1', 'X', 'New'), tab: 'product_identity' },
      { ...ins('text', 'model_name-0-value', 'Z', 'Model Name'), tab: 'product_details' },
      { ...ins('radio', 'batteries_required-0-value', 'No', 'Battery'), tab: 'safety_and_compliance' },
      { ...ins('dropdown', 'country_of_origin-0-value', 'China', 'Origin'), tab: 'safety_and_compliance' }
    ]
  };
  const t = { ...task(), enTitle: 'x'.repeat(240), enHighlights: 'ignore', enSearchTerms: 'furniture legs' };
  const opts = { isCopyMode: true };
  await h.api.fillProductIdentityTab(t, attr, [], opts);
  assert.equal(h.pages.product_identity.children[0].value.length, 200);
  assert.equal(highlights.value, '');
  assert.equal(extra.value, 'X');
  const details = await h.api.fillProductDetailsTab(t, attr, [], opts);
  assert.equal(terms.value, t.enSearchTerms);
  assert.equal(manufacturer.value, attr.brandName);
  assert.equal(date.value, '');
  assert.equal(details.filterMode, 'required');
  assert.deepEqual(plain(details.missingRequired), ['Finish Type', 'Item Height', 'Item Height Unit', '未知项']);
  assert.deepEqual(plain(details.missingRequiredDetails.at(-1)), {
    label: '未知项', id: 'unknown', tag: 'kat-input', isDropdown: false, isPredictive: false
  });
  const safety = await h.api.fillSafetyTab(attr, []);
  assert.deepEqual(plain(safety.missingRequiredDetails), []);
  assert.equal(inner.value, '');
});

function sizeControls() {
  return ['Size System', 'Size Class', 'Size Value', 'Body Type', 'Height Type']
    .map((name, i) => drop(name, 'size' + i, [['US'], ['Alpha', 'Cup Band'], ['M'], ['Regular'], ['Regular']][i]));
}
test('服饰尺码五级复用，固定尺码和抽屉均能完成级联，文胸用 Band/Cup', async () => {
  const h = environment();
  const controls = sizeControls();
  h.pages.product_details.append(...controls);
  const size = { mode: 'ALPHA', sizeValue: 'M', displaySize: 'M' };
  await h.api.fillProductDetailsTab({}, { fixedSizeInfo: size,
    fieldInstructions: [{ tab: 'product_details', key: 'sizeClass', controlType: 'dropdown', value: 'Alpha' }] }, []);
  assert.deepEqual(controls.map(x => x.value), ['US', 'Alpha', 'M', 'Regular', 'Regular']);
  const panel = el('kat-side-panel', {}, ...sizeControls(), drop('Band Size', 'band', ['34']), drop('Cup Size', 'cup', ['B']));
  const axis = { key: 'size', drawerMode: 'APPAREL_SIZE_DRAWER', label: '服装尺码' };
  assert.ok(await h.api.fillAxisControl(panel, axis, { rawSize: '34B' }));
  assert.equal(panel.children[1].value, 'Cup Band');
  assert.equal(panel.children.at(-1).value, 'B');
  assert.equal(panel.children.at(-2).value, '34');
  assert.ok(await h.api.fillAxisControl(panel, axis, { sizeInfo: size }));
  assert.equal(panel.children[2].value, 'M');
});
test('轴值兼容旧字段，硬百货单颜色框与带色彩地图的抽屉', async () => {
  const { api } = environment();
  const color = axes[1];
  assert.equal(api.axisValue({ axisValues: { color: 'A' }, color: 'B', enColor: 'C' }, color), 'A');
  assert.equal(api.axisValue({ color: 'B', enColor: 'C' }, color), 'B');
  assert.equal(api.axisValue({ rawSize: '6 Inch' }, { key: 'size' }), '6 Inch');
  for (const hasMap of [true, false]) {
    const c = input('Color', 'co');
    const map = el('kat-predictive-input', { label: 'Color Map', id: 'map' });
    const panel = el('kat-side-panel', {}, ...(hasMap ? [map] : []), c);
    assert.ok(await api.fillAxisControl(panel, color, { enColor: 'Light Red', colorMap: 'Red' }));
    assert.equal(c.value, 'Light Red');
    assert.equal(map.value, hasMap ? 'Red' : '');
  }
});

function chip(text, top = 80) {
  const c = el('kat-chip', { top, text });
  return c.append(el('button', { 'aria-label': 'Remove', onclick: () => c.remove() }));
}
test('芯片允许单字符和无竖线，删除图标与 Add/Done 区间缺一不可', () => {
  const { api } = environment();
  const p = el('kat-side-panel', {}, chip('before', 1), button('Add', null, 20),
    chip('1'), chip('3'), chip('6 Inch'), chip('Red | Red'), el('span', { top: 200, text: '2' }),
    button('Done', null, 300), chip('after', 400));
  assert.deepEqual(plain(api.getAddedDrawerOptionChips(p).map(x => x.text)).sort(), ['1', '3', '6 Inch', 'Red | Red']);
});
function addAxisCard(h, axis, bucket) {
  const action = button('Add', () => {
    const ctrl = axis.drawerMode === 'GENERIC_DROPDOWN' ? drop(axis.label, axis.key, ['Classic', 'New']) : input(axis.label, axis.key);
    const panel = el('kat-side-panel', { text: 'Add variation details' }, ctrl, button('Add', () => {
      bucket.push([axis.key, ctrl.value]);
      panel.append(chip(ctrl.value));
      ctrl.value = '';
    }, 20), button('Done', () => { h.state.panel = null; panel.remove(); }, 300));
    h.document.body.append(panel);
    h.state.panel = panel;
  });
  h.step2.append(el('kat-card', { 'data-axis': axis.key }, el('span', { text: axis.label }), action));
}
function addCards(h, t, offer, badHeader = false) {
  const saved = [];
  const root = offer ? h.pages.offer : h.pages.variations;
  for (const v of [...t.variants].reverse()) {
    const header = plan.axes.map(a => v.axisValues[a.key]).join(' | ');
    const card = el('kat-card', { text: header + (offer ? ' SKU: --- Your price: ---' : ' Item Name: ---') });
    card.append(button('Edit', () => {
      const fields = offer ? [input('SKU', 'sku'), input('Your Price', 'price'), input('Quantity', 'qty')] :
        [input('Item Name', 'item')];
      const panel = el('kat-side-panel', { text: offer ? 'Add offer details' : 'Add variation details' },
        el('span', { text: badHeader ? 'Red | Classic' : header }), ...fields, button('Save', () => {
          saved.push([v.childSku, ...fields.map(e => e.value)]);
          card.text = header + (offer ? ' SKU: ' + fields[0].value + ' Your price: ' + fields[1].value :
            ' Item Name: ' + fields[0].value + ' External Product ID: exempt');
          h.state.panel = null;
          panel.remove();
        }));
      root.append(panel);
      h.state.panel = panel;
    }));
    root.append(card);
  }
  return saved;
}
test('三轴执行完整流程，主题含包装数量，值去重，卡片乱序，子标题上限和重试跳过', async () => {
  const h = environment(), t = task(), bucket = [];
  h.step1.append(input('Parent SKU', 'parent'));
  for (const axis of axes) addAxisCard(h, axis, bucket);
  t.variants[1].customTitle = '11 Red Classic ' + 'z'.repeat(230);
  const saved = addCards(h, t, false);
  const result = await h.api.fillVariationsTab(t, [], []);
  assert.equal(h.theme.value, plan.themeLabel);
  assert.deepEqual(h.log.confirms, [1, 2]);
  assert.deepEqual(bucket, [['itemPackageQuantity', '1'], ['itemPackageQuantity', '11'], ['color', 'Red'], ['style', 'Classic']]);
  assert.equal(result.step3Filled, 2);
  assert.equal(saved[0][0], 'C-11');
  assert.equal(saved[0][1], t.variants[1].customTitle.slice(0, 200));
  assert.match(saved[1][1], /, 1, Red, Classic$/);
  const retry = await h.api.fillVariationsStep3Cards(t, [], []);
  assert.equal(retry.step3Filled, 0);
});
test('报价抽屉必须逐轴唯一匹配，1 与 11 不混同，零库存不被默认值覆盖', async () => {
  const h = environment(), t = task();
  const saved = addCards(h, t, true);
  const result = await h.api.fillOfferTab(t, t.attributes, []);
  assert.equal(result.offerCardsFilled, 2);
  assert.deepEqual(saved, [['C-11', 'C-11', '13.00', '3'], ['C-1', 'C-1', '12.00', '0']]);
});
test('卡片标题/价格中的数字不能冒充轴值，无法核对抽屉时停止写入', async () => {
  for (const offer of [true, false]) {
    const h = environment({ start: offer ? 'offer' : 'variations' }), t = task();
    assert.equal(h.api.cardMatches(t, t.variants[0], 'Red | Classic SKU: C-1 Your price: 1'), false);
    assert.equal(h.api.cardMatches(t, t.variants[0], '11 | Red | Classic Item Name: 1 Red Classic'), false);
    const saved = addCards(h, t, offer, true);
    await assert.rejects(offer ? h.api.fillOfferTab(t, t.attributes, []) :
      h.api.fillVariationsStep3Cards(t, [], []), /无法唯一匹配/);
    assert.deepEqual(h.log.writes, []);
    assert.deepEqual(saved, []);
  }
});
test('图片分组查找顺序、空键回退及旧主题匹配', () => {
  const { api } = environment(), t = task();
  assert.deepEqual(plain(api.imageKeys(t, { ...t.variants[0], cnColor: '红', imageGroupKey: 'group' })),
    ['group', '红', 'Red', '__DEFAULT__']);
  assert.deepEqual(plain(api.imageKeys(t, {})), ['__DEFAULT__']);
  const v = { enColor: 'Red', sizeInfo: { displaySize: 'M' } };
  assert.ok(api.matchVariantToText(v, 'Red', 'COLOR_NAME'));
  assert.ok(api.matchVariantToText(v, 'M', 'SIZE_NAME'));
  assert.ok(api.matchVariantToText(v, 'Red | M', 'COLOR_NAME/SIZE_NAME'));
  assert.ok(!api.matchVariantToText(v, 'Red | L', 'COLOR_NAME/SIZE_NAME'));
  assert.equal(api.buildChildTitle('Parent', { customTitle: 'X'.repeat(90) }).length, 75);
});
test('消息入口校验重复和缺失轴值，预检失败时零写入', async () => {
  for (const value of ['', '1']) {
    const h = environment(), t = task();
    t.variants[1].axisValues.itemPackageQuantity = value;
    const res = await h.send({ type: 'AMZ_RUN_STAGE1_BUILD', task: t, dryRunOnly: true });
    assert.equal(res.ok, false);
    assert.match(res.error, /轴值缺失或组合重复/);
    assert.deepEqual(h.log.writes, []);
  }
});
test('正式蓝图扫描→执行计划→驱动消息走完各栏，硬百货不写内部材料', async () => {
  const h = environment();
  const bp = blueprint.compileScannedSchemaToBlueprint(plain(await h.scan(cross)));
  const product = { styleNo: 'A1', hasVariations: false, variationTheme: '无变体', customAttributes: {} };
  for (const f of bp.perProductRequiredFields)
    if (f.defaultValue == null) product.customAttributes[f.key] = f.controlType === 'number_with_unit' ? { value: 6, unit: 'Inches' } : 'Matte';
  const exec = blueprint.resolveProductExecutionPlan(bp, product);
  assert.equal(exec.missingRequiredFields.length, 0);
  h.pages.safety_and_compliance.append(input('Inner Material', 'inner'));
  const t = { ...product, attributes: exec, enTitle: 'Table', variants: [] };
  const res = await h.send({ type: 'AMZ_RUN_STAGE1_BUILD', task: t, dryRunOnly: true });
  assert.equal(res.ok, true, res.error);
  assert.ok(res.dryRun);
  assert.deepEqual(plain(res.tabResults.product_details.missingRequired), []);
  assert.equal(h.pages.product_details.children[2].value, '6');
  assert.equal(h.pages.product_details.children[3].value, 'Inches');
  assert.equal(h.pages.safety_and_compliance.children[0].value, 'No');
  assert.equal(h.pages.safety_and_compliance.querySelector('#inner').value, '');
});
test('老内衣任务不含指令时走原消息流程，标题 75、亮点 125、部门和面料保留', async () => {
  const h = environment({ hub: false });
  const department = input('Department', 'department'), inner = input('Inner Material', 'inner');
  h.pages.product_details.append(department);
  h.pages.safety_and_compliance.append(inner);
  const t = { styleNo: 'A2', enTitle: 'x'.repeat(110), enHighlights: 'y'.repeat(220), variants: [],
    attributes: { fabricType: 'Cotton', hasVariations: false } };
  const res = await h.send({ type: 'AMZ_RUN_STAGE1_BUILD', task: t, dryRunOnly: true });
  assert.equal(res.ok, true, res.error);
  assert.ok(res.dryRun);
  assert.equal(h.pages.product_identity.children[0].value.length, 75);
  assert.equal(h.pages.product_identity.children[1].value.length, 125);
  assert.equal(department.value, 'Womens');
  assert.equal(inner.value, 'Cotton');
  assert.equal(res.tabResults.safety_and_compliance, true);
});

function runnerPage(h) {
  const events = {}, files = new Map(), sent = [], alerts = [], activated = [];
  const nodes = {};
  for (const id of ['dumpSchemaBtn', 'dumpSingleTabOnlyCb', 'dumpExpandAllCb', 'copySchemaBtn', 'schemaExportHint', 'schemaExportText']) {
    assert.ok(html.includes('id="' + id + '"'));
    nodes[id] = { classList: { remove() {} }, textContent: id, checked: false, addEventListener(k, fn) { events[id] = fn; } };
  }
  const folder = path => ({
    async getDirectoryHandle(name, opt) {
      assert.equal(opt.create, true);
      return folder(path + name + '/');
    },
    async getFileHandle(name, opt) {
      assert.equal(opt.create, true);
      let buffer;
      return { async createWritable() {
        return { async write(v) { buffer = v; }, async close() { files.set(path + name, JSON.parse(buffer)); } };
      } };
    }
  });
  const ctx = {
    dirHandle: folder(''), document: { getElementById: id => nodes[id] }, isRunning: false, isScanningSchema: false,
    chrome: { tabs: {
      query: async () => [{ id: 5, url: listing + 'offer' }],
      getCurrent: async () => ({ id: 8 }), update: async id => activated.push(id)
    } },
    Date: { now: () => 10000 }, log() {}, setTimeout: fn => fn(), alert: msg => alerts.push(msg),
    sendTabMessageWithRetry: async (id, msg) => {
      assert.equal(id, 5);
      sent.push(plain(msg));
      return h.send(msg);
    }
  };
  const start = runner.indexOf('async function findOpenSellerCentralListingTab');
  const end = runner.indexOf("document.getElementById('copySchemaBtn')?.addEventListener", start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(runner.slice(start, end), ctx);
  return { nodes, sent, files, activated, alerts, ctx, click: () => events.dumpSchemaBtn() };
}
test('原按钮默认跨栏，真实消息回调与模拟目录双写，同毫秒同类目保留两包', async () => {
  const h = environment(), r = runnerPage(h);
  assert.match(html, /🧭 类目必填蓝图与官方下拉采集工具/);
  assert.match(html, /🧭 一键跨栏扫描当前类目必填蓝图（自动同步总控台）/);
  assert.doesNotMatch(html, /<input[^>]*dumpSingleTabOnlyCb[^>]*checked/);
  await r.click();
  assert.deepEqual(r.alerts, []);
  assert.deepEqual(r.sent[0], { type: 'AMZ_DUMP_PAGE_SCHEMA', options: { scope: 'CROSS_TAB', requiredOnly: true,
    expandAllAttributes: false, collectVariationThemes: true, restoreOriginalTab: true } });
  assert.deepEqual(r.activated, [5, 8]);
  assert.deepEqual(r.files.get('schema-export.json'), r.files.get('blueprints/scan_10000_TABLE.json'));
  const report = r.nodes.schemaExportText.value;
  for (const s of ['productType', 'TABLE', 'itemType', '09189', 'hasHighlights', 'supportsVariations',
    'variationThemes', '包装内数量', 'product_identity', 'product_details', 'safety_and_compliance', 'Gloss | Matte'])
    assert.ok(report.includes(s), s);
  r.nodes.dumpExpandAllCb.checked = true;
  await r.click();
  assert.equal(r.sent[1].options.requiredOnly, false);
  assert.equal(r.files.size, 3);
  assert.ok(r.files.has('blueprints/scan_10001_TABLE.json'));
  h.location.searchParams.set('productType', '../T:A\\B');
  await r.click();
  assert.match([...r.files.keys()].at(-1), /^blueprints\/scan_\d+_[A-Za-z0-9_-]+\.json$/);
});
test('勾选单页仅写根文件，未授权目录不伪报成功，任务中拒绝扫描', async () => {
  const h = environment({ start: 'product_details' }), r = runnerPage(h);
  r.nodes.dumpSingleTabOnlyCb.checked = true;
  await r.click();
  assert.deepEqual(r.alerts, []);
  assert.deepEqual(r.sent[0].options, { expandAllAttributes: false });
  assert.deepEqual([...r.files.keys()], ['schema-export.json']);
  assert.match(r.nodes.schemaExportText.value, /亚马逊类目字段/);
  r.ctx.dirHandle = null;
  await r.click();
  assert.match(r.nodes.schemaExportHint.textContent, /尚未绑定/);
  r.ctx.isRunning = true;
  await r.click();
  assert.equal(r.sent.length, 2);
  assert.equal(r.alerts.length, 1);
});
test('页面守卫中止后不写文件，切回 runner，释放扫描状态', async () => {
  const h = environment(), r = runnerPage(h);
  h.state.blocked = 'captcha';
  await r.click();
  assert.deepEqual(r.activated, [5, 8]);
  assert.equal(r.activated.at(-1), 8);
  assert.equal(r.files.size, 0);
  assert.match(r.alerts[0], /captcha/);
  assert.equal(r.nodes.dumpSchemaBtn.disabled, false);
  assert.equal(r.ctx.isScanningSchema, false);
});
test('脚本可独立解析，扩展无网络 API，扫描器不派发 Escape、不注入界面', () => {
  new vm.Script(driver);
  new vm.Script(runner);
  assert.doesNotMatch(driver + runner + html, /\b(?:fetch|XMLHttpRequest|WebSocket)\s*\(/);
  const scanner = driver.slice(driver.indexOf('async function extractDropdownOptionsReadOnly'));
  assert.doesNotMatch(scanner, /Escape|\.createElement\(|\.appendChild\(|innerHTML\s*=/);
  assert.doesNotMatch(driver, /\.appendChild\(|insertAdjacentHTML\(|innerHTML\s*=/);
});

test('仅有行标签的原生 radio 在扫描和填表时都按行分组', async () => {
  const h = environment();
  const group = radio('', 'native', true);
  group.required = false;
  group.append(el('label', { text: '* Power Source Feedback' }));
  const other = radio('Unrelated', 'second');
  h.document.body.append(group, other);
  const s = await h.scan();
  assert.equal(s.fields[0].label, 'Power Source');
  assert.ok(s.fields[0].required);
  assert.ok(await h.api.executeFieldInstruction(ins('radio', '', 'Yes', 'Power Source')));
  assert.equal(group.value, 'Yes');
  assert.equal(other.value, '');
});
test('Shadow DOM 中按 ID 找到宿主，忽略隐藏和禁用控件，排除重复内层控件', async () => {
  const h = environment();
  const host = input('Finish', 'finish'), inner = input('Duplicate', 'nested');
  inner.rootNode = { host };
  host.append(inner);
  h.document.body.append(input('Invisible', 'hidden', { hidden: true }), host, input('Disabled', 'off', { disabled: true }));
  h.document.getElementById = () => null;
  assert.ok(await h.api.executeFieldInstruction(ins('text', 'finish', 'Oak', 'Unknown')));
  const s = await h.scan();
  assert.equal(s.totalFields, 1);
  assert.equal(s.fields[0].currentValue, 'Oak');
});
test('真实提交入口遇到缺失必填项必须返回诊断，不点击提交', async () => {
  const h = environment();
  const t = { styleNo: 'T', enTitle: 'Test', variants: [], attributes: { hasVariations: false,
    fieldInstructions: [{ tab: 'product_details', ...ins('text', 'model_name-0-value', 'Test', 'Model Name') }] } };
  h.dom.queryDeep = s => s === 'submit' ? button('Submit', assert.fail) : null;
  const result = await h.send({ type: 'AMZ_RUN_STAGE1_BUILD', task: t, selectors: { saveAndFinishBtn: 'submit' } });
  assert.equal(result.ok, false);
  assert.match(result.error, /Finish Type/);
  assert.ok(result.tabResults.product_details.missingRequiredDetails.length);
});
test('真实亚马逊双栏 Katana 布局：kat-label 星号必填、深层品牌与危化下拉、单选行标题及页面产品类型识别', async () => {
  const h = environment({ start: 'product_identity', hub: false });
  h.location.href = listing + 'product_identity?asin=B0DZ5GZZ1F&redirectedFrom=lyp';
  const wrap = (depth, inner) => {
    let node = inner;
    for (let i = 0; i < depth; i++) node = el('div', {}, node);
    return node;
  };
  h.pages.product_identity.children = [];
  const ptRow = el('div', {},
    wrap(3, el('kat-label', { text: '* 产品类型 反馈' })),
    wrap(3, el('div', {}, el('strong', { text: 'SPORTING GOODS' }), button('编辑', () => {})))
  );
  const titleRow = el('div', {},
    wrap(3, el('kat-label', { text: '* 商品名称' })),
    wrap(4, el('kat-textarea', { id: 'item_name-0-value', value: 'Existing Title' }))
  );
  const kwRow = el('div', {},
    wrap(2, el('kat-label', { text: '产品类型关键字' })),
    wrap(3, el('kat-dropdown', { id: 'item_type_keyword-0-value', value: 'hunting-accessories', options: ['hunting-accessories'] }))
  );
  const brandRow = el('div', {},
    wrap(4, el('kat-label', { text: '* 品牌名 反馈' })),
    wrap(5, el('div', {},
      el('kat-predictive-input', { id: 'brand-0-value' }),
      el('kat-checkbox', { label: '此商品没有品牌名称' })
    ))
  );
  h.pages.product_identity.append(
    ptRow,
    titleRow,
    kwRow,
    el('kat-checkbox', { label: '此商品具有变体', id: 'variations' }),
    brandRow
  );

  const customRow = el('div', {},
    wrap(4, el('kat-label', { text: '是否可定制？' })),
    wrap(4, el('div', {},
      el('kat-radiobutton', { type: 'radio', label: '是', name: 'cust_yes', value: '是' }),
      el('kat-radiobutton', { type: 'radio', label: '否', name: 'cust_no', value: '否' })
    ))
  );
  h.pages.product_details.append(customRow);

  const dgDrop = el('kat-dropdown', {
    id: 'supplier_declared_dg_hz_regulation-0-value',
    value: 'Not Applicable 示例： GHS, Storage, Transportation',
    options: ['Not Applicable', 'GHS']
  });
  const dgRow = el('div', {},
    wrap(4, el('kat-label', { text: '* 危险商品法规 反馈' })),
    wrap(5, dgDrop)
  );
  h.pages.safety_and_compliance.append(dgRow);

  const s = plain(await h.scan({ scope: 'CROSS_TAB', requiredOnly: true }));
  assert.equal(s.ok, true);
  assert.equal(s.complete, true, JSON.stringify(s.errors));
  assert.equal(s.productType, 'SPORTING GOODS');
  assert.equal(s.itemType, 'hunting-accessories');
  assert.ok(s.variationThemes.length > 0);
  assert.deepEqual(h.log.toggles, [true, false]);
  const titleF = s.tabs.product_identity.find(f => f.id === 'item_name-0-value');
  assert.equal(titleF.required, true);
  const brandF = s.tabs.product_identity.find(f => f.id === 'brand-0-value');
  assert.equal(brandF.label, '品牌名');
  assert.equal(brandF.required, true);
  const customF = s.tabs.product_details.find(f => f.controlType === 'radio');
  assert.equal(customF.label, '是否可定制？');
  assert.deepEqual(customF.options, ['是', '否']);
  const dgF = s.tabs.safety_and_compliance.find(f => f.id === 'supplier_declared_dg_hz_regulation-0-value');
  assert.equal(dgF.label, '危险商品法规');
  assert.equal(dgF.required, true);
  assert.deepEqual(dgF.options, ['Not Applicable', 'GHS']);
});
test('Katana 双重文本、kat-toggle、kat-box 单选包裹与 Required 筛选无星号兜底', async () => {
  const h = environment({ start: 'product_identity', hub: false });
  h.location.href = listing + 'product_identity?asin=B0DZ5GZZ1F&redirectedFrom=lyp';
  h.pages.product_identity.children = [];
  const ptRow = el('div', {},
    el('kat-label', { text: '产品类型 产品类型' }),
    el('kat-label', { text: '反馈' }),
    el('kat-label', { text: '选择最适合商品的合适产品类型' }),
    el('kat-label', { text: '示例包括: 训练护目镜' }),
    el('div', {}, el('strong', { text: 'SPORTING GOODS SPORTING GOODS SPORTING GOODS 编辑 编辑' }), button('编辑', () => {}))
  );
  const brandRow = el('div', {},
    el('kat-label', { text: '品牌名 品牌名', 'aria-required': 'true' }),
    el('kat-predictive-input', { id: 'brand-0-value' }),
    el('kat-toggle', { label: '此商品没有品牌名称 此商品没有品牌名称' })
  );
  h.pages.product_identity.append(
    ptRow,
    el('kat-textarea', { id: 'item_name-0-value', label: '商品名称', value: 'Demo' }),
    el('kat-checkbox', { label: '此商品具有变体', id: 'variations' }),
    brandRow
  );
  const customYes = el('kat-radiobutton', { type: 'radio', label: '是', name: 'k_1', value: '是' });
  const customNo = el('kat-radiobutton', { type: 'radio', label: '否', name: 'k_2', value: '否' });
  const radioRow = el('div', {},
    el('kat-label', { text: '是否可定制？' }),
    el('div', { id: 'popoverWrapper' },
      el('kat-box', {}, customYes, el('input', { type: 'radio', label: '是', name: 'k_1_in', value: '是' })),
      el('kat-box', {}, customNo, el('input', { type: 'radio', label: '否', name: 'k_2_in', value: '否' }))
    )
  );
  h.pages.product_details.children = [
    ...h.pages.product_details.children.filter(c => c.id === 'attribute-filter-button'),
    radioRow,
    drop('材料', 'material-0-value', ['Fiberglass', 'Nylon'], false)
  ];
  h.pages.safety_and_compliance.children = [
    ...h.pages.safety_and_compliance.children.filter(c => c.id === 'attribute-filter-button'),
    drop('危险商品规管', 'supplier_declared_dg_hz_regulation-0-value', ['Not Applicable', 'GHS'], false)
  ];

  const s = plain(await h.scan({ scope: 'CROSS_TAB', requiredOnly: true }));
  assert.equal(s.ok, true);
  assert.equal(s.productType, 'SPORTING GOODS');
  const brandF = s.tabs.product_identity.find(f => f.id === 'brand-0-value');
  assert.equal(brandF.label, '品牌名');
  const radioF = s.tabs.product_details.find(f => f.controlType === 'radio');
  assert.equal(radioF.label, '是否可定制？');
  assert.deepEqual(radioF.options, ['是', '否']);
  const matF = s.tabs.product_details.find(f => f.id === 'material-0-value');
  assert.equal(matF.required, true);
  assert.deepEqual(matF.options, ['Fiberglass', 'Nylon']);
  const dgF = s.tabs.safety_and_compliance.find(f => f.id === 'supplier_declared_dg_hz_regulation-0-value');
  assert.equal(dgF.required, true);
  assert.deepEqual(dgF.options, ['Not Applicable', 'GHS']);
});

test('远程扫描仅导出公开结构，不携带当前值或私有 URL，也不确认变体',async()=>{
  const h=environment();
  h.location.searchParams.set('merchantId','PRIVATE');h.location.searchParams.set('draft_id','SECRET');
  const data=plain(await h.scan({...cross,remoteSchemaOnly:true,strictBlankOnly:true}));
  assert.equal(data.ok,true);assert.doesNotMatch(JSON.stringify(data),/PRIVATE|SECRET|"currentValue"/);
  assert.match(data.url,/^\/interactive\/listing\/workflow\/create/);
  assert.deepEqual(h.log.confirms,[]);assert.deepEqual(h.log.writes,[]);
  assert.doesNotMatch(driver.slice(driver.indexOf('async function extractDropdownOptionsReadOnly')),/\.createElement\(|\.appendChild\(|innerHTML\s*=|insertAdjacentHTML\(/);
});
function remoteRunnerMock({wrongToken=false,failScan=false,failCopy=false}={}){
  const files=new Map(),folders=new Set(['','scan-requests']),stages=[],removed=[],messages=[],verified=[],tabMap=new Map([[1,{id:1,url:'https://sellercentral.amazon.com/home'}],[8,{id:8,url:'chrome-extension://runner'}]]);
  const id='remote-123',req={requestId:id,storeToken:wrongToken?'OTHER':'LOCK',asin:'B012345678',expandAllAttributes:false,createdAt:new Date().toISOString()};
  const reqFile='scan-requests/req_'+id+'.json';files.set(reqFile,JSON.stringify(req));
  const missing=()=>Object.assign(new Error('not found'),{name:'NotFoundError'});
  function handle(dir){
    return {kind:'directory',queryPermission:async()=>'granted',
      async getDirectoryHandle(name,opt={}){const key=dir?dir+'/'+name:name;if(!folders.has(key)&&!opt.create)throw missing();folders.add(key);return handle(key);},
      async getFileHandle(name,opt={}){const key=dir+'/'+name;if(!files.has(key)&&!opt.create)throw missing();return {kind:'file',getFile:async()=>({text:async()=>files.get(key)}),createWritable:async()=>({async write(text){files.set(key,text);if(key.includes('receipt_'))stages.push(JSON.parse(text).status);},async close(){}})};},
      async *entries(){for(const key of [...files.keys()])if(key.startsWith(dir+'/')&&!key.slice(dir.length+1).includes('/'))yield [key.slice(dir.length+1),await this.getFileHandle(key.slice(dir.length+1))];},
      async removeEntry(name){if(!files.delete(dir+'/'+name))throw missing();}
    };
  }
  const root=handle('');
  const chrome={storage:{local:{get:async()=>({lockedStoreToken:'LOCK',lockedMerchantName:'M'})}},tabs:{
    query:async()=>[...tabMap.values()],create:async()=>{const t={id:10,url:'https://sellercentral.amazon.com/product-search/keywords/search?q=B012345678'};tabMap.set(10,t);return t;},
    getCurrent:async()=>({id:8}),get:async id=>{if(!tabMap.has(id))throw missing();return tabMap.get(id);},
    update:async(id,props)=>Object.assign(tabMap.get(id)||{},props),
    remove:async id=>{removed.push(id);tabMap.delete(id);},
    sendMessage:async(id,msg)=>{messages.push(msg.type);if(msg.type==='AMZ_COPY_FROM_ASIN'){if(failCopy)return{ok:false};tabMap.set(11,{id:11,openerTabId:undefined,url:listing+'product_identity'});tabMap.set(12,{id:12,openerTabId:1,url:listing+'product_identity'});return{ok:true};}return{ok:true,merchantName:'M',hasWorkflowRoot:true};}
  }};
  const scanOptions=[];
  const ctx=vm.createContext({dirHandle:root,manifestData:{store:{storeToken:'LOCK'}},isRunning:false,isScanningSchema:false,chrome,document:{getElementById:()=>null},URL,Date,console,log:()=>{},
    waitForTabReady:async()=>{},verifyTabSafetyAndMerchant:async(id)=>verified.push(id),setTimeout:fn=>fn(),
    sendTabMessageWithRetry:async(id,msg)=>{messages.push(msg.type);if(msg.type==='AMZ_DUMP_PAGE_SCHEMA')scanOptions.push(msg.options);if(failScan)throw Error('scan failed');return{ok:true,schemaVersion:2,complete:true,tabs:{}};}});
  vm.runInContext(runner.slice(runner.indexOf('function isCopyWorkflowUrl'),runner.indexOf('async function ensureSellerCentralTab'))+'\n'+runner.slice(runner.indexOf('async function writeRemoteScanJson'),runner.indexOf('let lastScanTime = 0;')),ctx);
  return {ctx,files,stages,removed,messages,verified,tabMap,reqFile,id,scanOptions,run:()=>vm.runInContext('pollRemoteScanRequests()',ctx)};
}
test('远程接单：只复制指定店铺，跨栏扫描、清理本次标签，绝不关闭原页或用户新开页',async()=>{
  const h=remoteRunnerMock();await h.run();
  assert.deepEqual(h.stages,['ACCEPTED','COPYING_ASIN','SCANNING','COMPLETED']);
  assert.ok(h.messages.includes('AMZ_COPY_FROM_ASIN'));assert.ok(h.messages.includes('AMZ_DUMP_PAGE_SCHEMA'));
  assert.equal(h.scanOptions[0]?.strictBlankOnly,false);
  assert.equal(h.scanOptions[0]?.remoteSchemaOnly,true);
  assert.ok(!h.messages.some(x=>/SUBMIT|BUILD|DRAFT/i.test(x)));
  assert.ok(h.verified.includes(10)&&h.verified.includes(11));assert.deepEqual([...new Set(h.removed)].sort(),[10,11]);
  assert.ok(h.tabMap.has(1)&&h.tabMap.has(8)&&h.tabMap.has(12));assert.equal(h.files.has(h.reqFile),false);
  assert.equal(JSON.parse(h.files.get('blueprints/scan_'+h.id+'.json')).scanRequestId,h.id);
  assert.equal(h.ctx.isScanningSchema,false);await h.run();assert.equal(h.stages.length,4);
});
test('远程接单：店铺口令错直接拒绝，复制或扫描异常写失败回执并清理',async()=>{
  const wrong=remoteRunnerMock({wrongToken:true});await wrong.run();
  assert.deepEqual(wrong.stages,['FAILED']);assert.equal(wrong.messages.length,0);assert.equal(wrong.files.has(wrong.reqFile),false);
  for(const mode of [{failCopy:true},{failScan:true}]){
    const h=remoteRunnerMock(mode);await h.run();assert.equal(h.stages.at(-1),'FAILED');assert.ok(h.tabMap.has(1)&&h.tabMap.has(8));assert.ok(h.removed.includes(10));assert.equal(h.ctx.isScanningSchema,false);
    assert.ok(!h.files.has('blueprints/scan_'+h.id+'.json'));
  }
});
test('字段下方官方解释文本只读提取，清洗 Katana 双倍 反馈、导出纯结构轴线索并保持零网络零注入',async()=>{
  const h=environment();
  const row=el('div',{},
    el('kat-label',{text:'* 型号',required:''}),
    el('div',{},el('kat-label',{text:'型号 型号'}),el('span',{text:'反馈'}),el('p',{text:'提供制造商定义的产品型号 提供制造商定义的产品型号'})),
    el('kat-input',{id:'model_number-0-value',value:'HULI01'})
  );
  const colorRow=el('div',{},
    el('kat-label',{text:'* 颜色'}),
    el('p',{text:'提供产品颜色 B0NP1SC4M1 https://private.example.com'}),
    el('kat-input',{id:'color-0-value',value:'Brown'})
  );
  const sizeRow=el('div',{},
    el('kat-label',{text:'尺码'}),
    el('p',{text:'提供产品尺码'}),
    el('kat-input',{id:'size-0-value',value:'3 inch (4pcs)'})
  );
  const katHelpRow=el('div',{},
    el('kat-label',{text:'家具表面處理 家具表面處理'}),
    el('kat-label',{text:'反馈'}),
    el('kat-label',{text:'给出家具饰面说明 给出家具饰面说明'}),
    el('kat-predictive-input',{id:'furniture_finish-0-value',required:false})
  );
  h.pages.product_details.children=[
    ...h.pages.product_details.children.filter(c=>c.id==='attribute-filter-button'),
    row,
    colorRow,
    sizeRow,
    katHelpRow
  ];
  const res=plain(await h.scan({scope:'CROSS_TAB',requiredOnly:true,remoteSchemaOnly:true}));
  const modelField=res.tabs.product_details.find(f=>f.id==='model_number-0-value');
  const colorField=res.tabs.product_details.find(f=>f.id==='color-0-value');
  const finishField=res.tabs.product_details.find(f=>f.id==='furniture_finish-0-value');
  assert.equal(modelField.helpText,'提供制造商定义的产品型号');
  assert.equal(colorField.helpText,'提供产品颜色');
  assert.equal(finishField.helpText,'给出家具饰面说明');
  assert.deepEqual(res.copiedFilledAxisHints,[
    {label:'颜色',id:'color-0-value',required:true},
    {label:'尺码',id:'size-0-value',required:false}
  ]);
  assert.doesNotMatch(JSON.stringify(res),/HULI01|Brown|3 inch|B0NP1SC4M1|private\.example\.com/);

  // runCopyFromAsin 只读提取搜索页变体轴名，绝不携带属性值
  h.document.body.children.push(
    el('div',{},el('span',{text:'颜色: Walnut 尺寸: 6 Inch 显示变体'}),button('复制商品信息',()=>{}))
  );
  const copyRes=plain(await h.send({type:'AMZ_COPY_FROM_ASIN',asin:'B07NP1SC4M',strictAsin:false}));
  assert.equal(copyRes.ok,true);
  assert.equal(copyRes.searchVariationHints.hasVariationsHint,true);
  assert.deepEqual(copyRes.searchVariationHints.axisLabels,['颜色','尺寸']);
  assert.doesNotMatch(JSON.stringify(copyRes),/Walnut|6 Inch/);
});