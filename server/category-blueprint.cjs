'use strict';

const { createHash } = require('node:crypto');
const { translateCategoryPathToZh, hasChineseText } = require('./asin-category-lookup.cjs');

const CONTROL_TYPES = Object.freeze([
  'text', 'dropdown', 'predictive', 'radio', 'number_with_unit', 'multi_text'
]);
const DRAWER_MODES = Object.freeze([
  'APPAREL_SIZE_DRAWER', 'COLOR_MAP_TEXT', 'GENERIC_TEXT', 'GENERIC_DROPDOWN'
]);
const ID = 'product_identity', D = 'product_details', S = 'safety_and_compliance';
const TABS = [ID, D, S];
const arr = x => Array.isArray(x) ? x : [];
const obj = x => x && typeof x === 'object' && !Array.isArray(x) ? x : {};
const get = (o, k) => o != null && Object.hasOwn(o, k) ? o[k] : undefined;
const str = x => x == null || typeof x === 'object' ? '' : String(x).trim();
const norm = x => str(x).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const clean = x => /^(undefined|null)$/i.test(str(x)) ? '' : str(x);
const uniq = a => [...new Set(a.filter(Boolean))];
const options = a => uniq(arr(a).map(x => str(x?.label ?? x?.text ?? x?.value ?? x)));
const camel = x => str(x).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
  .replace(/[^\p{L}\p{N}]+([\p{L}\p{N}])?/gu, (_, c) => c?.toUpperCase() || '');
const slug = x => str(x).replace(/^#/, '').replace(/^medeaForm[-_.]/i, '').replace(/[-_.]\d+(?=[-_.]|$)/g, '')
  .replace(/[-_.]value$/i, '').replace(/[-_.]language_tag$/i, '');
const split = x => str(x).split(/[+＋/／]/).map(str).filter(Boolean);
const policy = (hasHighlights, maxChars) => ({
  maxChars: Number.isSafeInteger(maxChars) && maxChars > 0 ? maxChars : hasHighlights ? 75 : 200,
  hasHighlights: !!hasHighlights
});

// 只转换数据，不持有数据库连接，不读写队列、草稿或店铺配置。
function decode(x, key, array = false) {
  if (x == null || (typeof x === 'string' && !x.trim())) return array ? [] : {};
  let value = x;
  if (typeof x === 'string') {
    try { value = JSON.parse(x.replace(/^\uFEFF/, '')); }
    catch (cause) { throw new TypeError(key + ' 不是有效 JSON', { cause }); }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) !== array)
    throw new TypeError(key + (array ? ' 必须是数组' : ' 必须是对象'));
  return value;
}

function categoryId(row) {
  const ids = uniq([row?.sub_category_id, row?.subCategoryId, row?.blueprintId].map(clean));
  if (ids.length > 1) throw new RangeError('品类 ID 不一致 ' + ids.join(' / '));
  return ids[0] || '';
}

function presetRows(profile, settings) {
  const presets = profile?.subCategoryPresets;
  const list = Array.isArray(presets) ? presets
    : Object.entries(obj(presets)).map(([id, p]) => ({ ...obj(p), id }));
  const custom = decode(settings?.customSubCategories, 'customSubCategories', true);
  return [...new Map([...list, ...custom].filter(x => clean(x?.id)).map(x => [clean(x.id), x])).values()];
}

// Normalize only the editable metadata; retain every historical schema field.
function normalizeBlueprint(bp) {
  const mode=clean(bp.defaultSizeMode).toUpperCase();
  return {...bp,isExotic:bp.isExotic===true||bp.isExotic===1||bp.isExotic==='true',
    defaultSizeMode:['AUTO','ALPHA','GENERIC'].includes(mode)?mode:(bp.domainType==='HARDLINES'?'GENERIC':bp.productType==='BRA'?'AUTO':'ALPHA')};
}

// 未接入模板的历史自定义品类返回 null，调用方保留原有处理分支。
function resolveCategoryBlueprint(product, context = {}) {
  const id = typeof product === 'string' ? clean(product) : categoryId(product);
  if (!id) return null;
  const profile = context.categoryProfile || {};
  const saved = context.blueprints ?? context.settings?.categoryBlueprints ?? context.settings?.customBlueprints;
  const list = decode(saved, 'categoryBlueprints', true);
  const builtin = buildBuiltinBlueprints(profile).find(x => x.id === id);
  // 老任务未写入蓝图标识时，先按下发当时的内衣协议解释。
  if (product?.attributes_json != null || product?.attributes != null) {
    const snapshot = decode(product.attributes ?? product.attributes_json, 'attributes_json');
    if (!snapshot.blueprintId && !snapshot.fieldInstructions) return builtin || null;
  }
  const custom = presetRows(profile, context.settings).find(x => x.id === id);
  const available = x => x && (x.scanInfo?.complete !== false || x.approved === true);
  const stored = list.find(x => x?.id === id && available(x)) ?? custom?.blueprint;
  if (available(stored)) {
    if (stored.id !== id || !Array.isArray(stored.perProductRequiredFields))
      throw new TypeError('保存的蓝图与品类不匹配 ' + id);
    return structuredClone(stored);
  }
  return builtin || null;
}

const pathParts = x => (Array.isArray(x) ? x : str(x).split(/[›>]/)).map(str).filter(Boolean);
const pathKey = x => pathParts(x).map(s => s.toLowerCase()).join('›');

function linkPreset(p, m, node, path) {
  const rows = presetRows(m.categoryProfile || { subCategoryPresets: buildBuiltinBlueprints().slice(0, 5) }, m.settings);
  const explicit = uniq([clean(m.id), categoryId(m), clean(m.preset?.id), categoryId(p)].filter(Boolean));
  if (explicit.length > 1) throw new RangeError('扫描指定了不同的品类 ID');
  const byId = explicit[0];
  const linked = rows.filter(r =>
    (node && clean(r.browseNodeId) === node) || (path.length && pathKey(r.categoryPath) === pathKey(path)));
  if (!byId && linked.length > 1) throw new RangeError('节点或路径关联了多个品类，请指定 subCategoryId');
  if (byId && linked.length && !linked.some(r => r.id === byId))
    throw new RangeError('扫描节点与指定品类不一致');
  const selected = obj(byId ? rows.find(r => r.id === byId) : linked[0]);
  const preset = { ...selected, ...obj(m.preset) };
  if (node && clean(preset.browseNodeId) && node !== clean(preset.browseNodeId))
    throw new RangeError('扫描 browseNodeId 与原品类不一致');
  return { ...preset, id: byId || clean(preset.id) };
}

function normalizeInput(bp, input) {
  const row = decode(input, 'productInput');
  const sourceData = decode(row.extra_facts_json, 'extra_facts_json');
  const taskData = decode(row.attributes_json, 'attributes_json');
  const extra = { ...sourceData, ...decode(row.extraFacts, 'extraFacts') };
  const task = { ...taskData, ...decode(row.attributes, 'attributes') };
  const id = categoryId(row) || categoryId(task) || categoryId(extra);
  if ([id, categoryId(task), categoryId(extra)].some(x => x && x !== bp.id))
    throw new RangeError('商品或任务的品类 ID 与蓝图不一致 ' + bp.id);
  const sourceCustom = {
    ...decode(sourceData.customAttributes, 'extra_facts_json.customAttributes'),
    ...decode(extra.customAttributes, 'extraFacts.customAttributes')
  };
  const direct = decode(row.customAttributes, 'customAttributes');
  const custom = {
    ...sourceCustom, ...decode(taskData.customAttributes, 'attributes_json.customAttributes'),
    ...decode(task.customAttributes, 'attributes.customAttributes'), ...direct
  };
  for (const k of Object.keys(custom)) {
    if (Object.hasOwn(Object.prototype, k) || k === 'prototype') throw new TypeError('不支持的属性键 ' + k);
  }
  extra.customAttributes = { ...sourceCustom, ...direct };
  const p = { ...extra, ...task, ...row };
  const taskRows = row.variants ?? row.variants_json;
  const rows = decode(taskRows ?? p.explicitVariants, 'variants_json', true);
  if (rows.some(v => v !== obj(v))) throw new TypeError('子体必须为对象');
  const colors = decode(row.colors_json, 'colors_json', true);
  const sizes = decode(row.sizes_json, 'sizes_json', true);
  p.colors ??= colors.length ? colors : undefined;
  p.sizes ??= sizes.length ? sizes : undefined;
  const savedTheme = row.variationTheme ?? row.variation_theme;
  p.variationTheme = savedTheme ?? p.variationTheme;
  if (savedTheme === '' && row.hasVariations == null && !task.hasVariations) p.hasVariations = false;
  p.sizeMode = row.sizeMode ?? row.size_mode ?? p.sizeMode;
  p.styleNo = row.styleNo ?? row.style_no ?? p.styleNo;
  p.referenceAsin = row.referenceAsin ?? row.reference_asin ?? p.referenceAsin;
  const dimensions = { ...obj(p.packageDimensions) };
  for (const k of ['lengthCm', 'widthCm', 'heightCm', 'weightKg']) {
    const v = row['pkg' + k[0].toUpperCase() + k.slice(1)];
    if (v != null && str(v) && Number.isFinite(Number(v))) dimensions[k] = Number(v);
  }
  if (row.pkgDimUnit === 'Inches') dimensions.lengthUnit = 'Inches';
  if (row.pkgWeightUnit === 'Pounds') dimensions.weightUnit = 'Pounds';
  if (Object.keys(dimensions).length) p.packageDimensions = dimensions;
  const itemDimensions = { ...obj(p.itemDimensions) };
  for (const k of ['lengthCm', 'widthCm', 'heightCm', 'weightKg']) {
    const v = row['item' + k[0].toUpperCase() + k.slice(1)];
    if (v != null && str(v) && Number(v) > 0) itemDimensions[k] = Number(v);
  }
  if (Object.keys(itemDimensions).length) {
    if (row.itemDimUnit === 'Inches') itemDimensions.lengthUnit = 'Inches';
    if (row.itemWeightUnit === 'Pounds') itemDimensions.weightUnit = 'Pounds';
    p.itemDimensions = itemDimensions;
  }
  return { p, custom, task, extra, rows, input: row };
}

// 字段定义共用于内置蓝图、扫描识别和执行端的双语定位。
const LABELS = {
  modelNumber: '型号|Model Number',
  modelName: '型号名称|Model Name', partNumber: '零件编号|Part Number',
  manufacturer: '制造商|Manufacturer',
  itemTypeKeyword: '产品类型关键字|Item Type Keyword',
  department: '部门名称|部门|Department Name|Department',
  targetGender: '目标性别|Target Gender',
  ageRangeDescription: '年龄范围说明|年龄范围|Age Range Description|Age Range',
  careInstructions: '保养说明|保養說明|洗涤方式|Care Instructions',
  countryOfOrigin: '原产国/原产地|原产国|原产地|Country of Origin',
  batteriesRequired: '是否需要电池|需要电池|需要电池吗？|需要电池吗|Batteries Required|Are Batteries Required',
  isExpirationDatedProduct: '产品是否过期|是否过期|是否为保质期商品|Is Expiration Dated Product|Expiration Dated Product',
  dangerousGoods: '危险品法规|适用的危险品法规|Dangerous Goods Regulations|Dangerous Goods Regulation|Supplier Declared DG HZ Regulation',
  innerMaterial: '内部材料|Inner Material',
  fabric: '面料类型|面料成分|Fabric Type|Fabric', styleName: '风格|Style|Style Name',
  itemStyle: '商品款式|Item Style|Item Styling|Bra Style|Underwear Style',
  specialSize: '特殊尺寸|Special Size', unitCount: '单位计数|Unit Count',
  unitCountType: '单位计数类型|Unit Count Type',
  closureType: '闭合类型|扣合類型|扣合类型|Closure Type',
  strapType: '肩带类型|Strap Type', underwireType: '内衣类型|钢圈类型|Underwire Type',
  backStyle: '背部样式|Back Style', braDesign: '胸罩设计|Bra Design',
  riseStyle: '腰型|腰围款式|Rise Style', material: '材质|材料|滤材|Material',
  finishType: '表面工艺|Finish Type', mountingType: '安装方式|Mounting Type',
  itemHeight: '腿高|商品高度|Item Height', numberOfPieces: '件数|Number of Pieces',
  compatibleDevices: '适配机型|Compatible Devices',
  externalTestingCertification: '外部认证|External Testing Certification',
  productBenefits: '产品功效|Product Benefits',
  color: '颜色|颜色名称|Color|Color Name|Colour', colorMap: '色彩地图|颜色映射|Color Map',
  size: '尺码|尺寸|服装尺码数值|塑身衣尺码值|服装尺码值|裤子尺码值|下装尺码数值|上装尺码数值|尺码值|尺码数值|Apparel Size Value|Size Value|Size|Size Name',
  sizeSystem: '尺码系统|尺码体系|服装尺码体系|服装尺码系统|塑身衣尺码系统|裤子尺码系统|下装尺码体系|上装尺码体系|Apparel Size System|Size System',
  sizeClass: '尺码类别|尺码等级|服装尺码类别|服装尺码等级|塑身衣尺码等级|裤子尺码等级|下装尺码类别|上装尺码类别|Apparel Size Class|Size Class',
  bodyType: '体型|体型分类|服装尺码体型|服装体型|塑身衣体型|下装体型分类|上装体型分类|Apparel Size Body Type|Body Type',
  heightType: '身高类型|身高|服装尺码身高类型|服装身高类型|塑身衣身高类型|下装身高类型|上装身高类型|Apparel Size Height Type|Height Type',
  cupSize: '罩杯尺码|罩杯尺码数值|Cup Size', bandSize: '胸围尺码|胸围尺码数值|Band Size',
  numberOfItems: '商品数量|产品数量|Number of Items|Item Count',
  itemPackageQuantity: '包装内数量|商品包装内数量|包装数量|Item Package Quantity|Package Quantity',
  sleeveType: '袖长说明|袖型|Sleeve Type',
  itemLengthDescription: '商品长度说明|衣长说明|Item Length Description',
  patternType: '图案|图案类型|Pattern|Pattern Type',
  scent: '香味|香型|Scent',
  flavor: '口味|Flavor',
  legStyle: '腿型|Leg Style',
  woodType: '木材类型|Wood Type',
  furnitureFinish: '家具饰面|家具表面处理|家具表面處理|Furniture Finish',
  itemShape: '商品形状|品项形状|品項形狀|Item Shape|Shape',
  collectionName: '集合名称|Collection Name',
  orientation: '方向|Orientation',
  baseMaterial: '底座材料|Base Material',
  surfaceMaterial: '表面材料|Surface Material',
  frameMaterial: '框架材质|Frame Material',
  itemWeight: '商品重量|Item Weight',
  gripType: '手握|Grip Type|Hand Orientation'
};

const DEFAULT_HELP_TEXT = Object.freeze({
  modelNumber: '提供制造商定义的产品型号',
  modelName: '指定由制造商或品牌定义的产品型号名称，不包括产品类型、颜色、品牌或尺寸',
  manufacturer: '指定产品的制造商（无品牌可填 Generic，有品牌一般填品牌名）',
  material: '指定用来制造产品的主要材料（如 Wood、Stainless Steel）',
  fabric: '列出所有面料或材质成分（服饰建议填写含 % 成分，非服饰按主要材质如 Solid Wood 填写）',
  numberOfItems: '说明销售单位中相同商品的数量（如 4 根套装填 4；由不同组件构成的套件请输入 1）',
  color: '提供产品颜色英文名称（如 Black、Brown、Walnut）',
  size: '提供产品尺码或规格（如 3 Inch、Medium）',
  styleName: '提供产品的样式/风格，描述产品的外观设计（如 Modern、Classic）',
  unitCount: '填入商品净重/数量及计数单位（如 4 Count、16 Ounce），影响单价对比显示',
  careInstructions: '说明产品的日常清洁与保养方式（服饰常用 Hand Wash Only，家具/五金常用 Wipe with Dry Cloth）',
  includedComponents: '列出包装内随附的所有组件或配件（如 Screws, Mounting Plates）',
  partNumber: '指定制造商为该商品分配的零件编号（通常可填款号）',
  itemShape: '描述商品的整体几何形状（如 Square、Round、Rectangle）',
  isAssemblyRequired: '指明买家收到后是否需要自行拼装',
  isFragile: '指明商品是否属于易碎物品',
  weightCapacityMaximum: '说明产品能够安全承受的最大重量及单位',
  itemHeight: '填写产品主体高度及对应长度单位',
  itemHeightThicknessHeight: '填写产品的高度尺寸及对应长度单位',
  itemHeightThicknessThickness: '填写产品的厚度或截面尺寸及对应长度单位',
  itemWeight: '填写单件或整套产品（不含运输外箱）的重量及单位',
  finishType: '描述表面处理工艺或涂层效果（如 Unfinished、Painted、Polished）',
  mountingType: '说明安装固定方式（如 Screw-In、Floor Mount、Wall Mount）',
  numberOfPieces: '说明包装内包含的独立部件数量',
  legStyle: '描述家具腿的外观样式（如 Tapered、Straight、Hairpin）',
  compatibleDevices: '列出该配件/耗材兼容的品牌或具体设备型号',
  externalTestingCertification: '填写通过的第三方安全或质量认证（如 NSF 42）；不适用填 Not Applicable',
  productBenefits: '简述产品的核心功能或使用益处',
  batteriesRequired: '指明使用本商品是否需要配备电池（大多数无电商品选“否”）',
  countryOfOrigin: '选择商品实际生产/制造的原产国（通常选 China）',
  dangerousGoods: '说明适用的危险品运输法规（常规日用商品选 Not Applicable）'
});

function cleanItemTypeKeyword(raw) {
  return str(raw).replace(/\s*(?:示例|Examples?\s*include|Example)[:：][\s\S]*$/i, '').trim();
}

function sanitizeHelpText(raw, blockedValue = '', labelText = '') {
  let s = str(raw)
    .replace(/\s+/g, ' ')
    .replace(/^[＊*]+\s*/, '')
    .trim();
  if (!s) return '';
  const fbMatch = s.match(/^.{0,80}?(?:反馈|Feedback)\s+([\s\S]+)$/i);
  if (fbMatch && fbMatch[1].trim().length >= 4) {
    s = fbMatch[1].trim();
  }
  for (let r = 0; r < 2; r++) {
    const dedup = s.replace(/^(.{2,}?)\s+\1$/, '$1').trim();
    if (dedup === s) break;
    s = dedup;
  }
  const lbl = str(labelText).replace(/^[＊*\s]+/, '').trim();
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
  const cur = str(blockedValue).replace(/\s+/g, ' ').trim();
  if (!s || s.length < 4 || (lbl && s.toLowerCase() === lbl.toLowerCase()) || (cur && s.toLowerCase() === cur.toLowerCase())) return '';
  return s.slice(0, 260);
}
const names = new Map();
for (const [k, labels] of Object.entries(LABELS))
  for (const label of [k, ...labels.split('|')]) names.set(norm(label), k);

const defaults = {
  modelName: '@styleNo', manufacturer: '@brandName', department: 'Womens', targetGender: 'Female',
  ageRangeDescription: 'Adult', careInstructions: 'Hand Wash Only',
  countryOfOrigin: 'China', batteriesRequired: 'No', isExpirationDatedProduct: '否', dangerousGoods: 'Not Applicable'
};
const safety = ['countryOfOrigin', 'batteriesRequired', 'dangerousGoods', 'innerMaterial'];
const sizeParts = ['sizeSystem', 'sizeClass', 'size', 'bodyType', 'heightType', 'cupSize', 'bandSize'];
const excludes = {
  styleName: ['商品款式', '腰围款式', '背部样式', 'Item Style', 'Rise Style', 'Back Style', 'Bra Style'],
  color: ['色彩地图', 'Color Map'],
  size: [
    '特殊尺寸', 'Special Size',
    '尺码体系', '尺码系统', 'Size System',
    '尺码类别', '尺码等级', 'Size Class',
    '体型', 'Body Type',
    '身高', 'Height Type',
    '胸围', 'Band Size',
    '罩杯', 'Cup Size'
  ]
};
function field(key, controlType = 'text', extra = {}) {
  const amazonLabels = (get(LABELS, key) || key).split('|');
  return {
    key, tab: safety.includes(key) ? S : D, labelZh: amazonLabels[0], amazonLabels,
    excludeLabels: [...(get(excludes, key) || [])], selectorId: '', controlType,
    required: true, options: [], ...extra
  };
}
function fixed(key, value = get(defaults, key)) {
  const type = ['batteriesRequired', 'isExpirationDatedProduct'].includes(key) ? 'radio'
    : ['targetGender', 'countryOfOrigin', 'dangerousGoods'].includes(key) ? 'dropdown' : 'text';
  return field(key, type, { value });
}
function measure(key, defaultUnit, unitAmazonLabels) {
  return field(key, 'number_with_unit', {
    defaultUnit, unitOptions: [], unitAmazonLabels, unitSelectorId: '', excludeLabels: [...unitAmazonLabels]
  });
}

function canonical(x) {
  const s = norm(x);
  const short = s.replace(/^(?:服装|服饰|塑身衣|裤子|下装|上装|衬衫|胸罩|文胸|内衣|鞋子?|apparel|clothing|shirt|pants|shoe|bottoms|tops|bra|shapewear)/, '');
  const sub = short.replace(/^(?:尺码|尺寸|size)(?=.+)/, '');
  return names.get(s) || names.get(short) || names.get(sub) || (/^(?:码|尺码|尺寸|size)$/.test(short) ? 'size' : '');
}
function axisKey(x) {
  const raw = str(x).replace(/_name$/i, '');
  const key = canonical(raw) || canonical(x);
  if (sizeParts.includes(key) || /^(?:服装|服饰|鞋码|尺码体系|apparelsize|shoesize|sizesystem)$/.test(norm(x))) return 'size';
  if (key === 'colorMap' || key === 'color') return 'color';
  if (key === 'styleName' || norm(x) === '样式') return 'style';
  return key || camel(raw);
}
const FRONT_AXIS_KEY_ALIASES = {
  color_name: 'color', colour_name: 'color', color: 'color', colour: 'color',
  size_name: 'size', size: 'size', apparel_size: 'size', shoe_size: 'size',
  style_name: 'style', style: 'style',
  item_package_quantity: 'itemPackageQuantity', package_quantity: 'itemPackageQuantity',
  number_of_items: 'numberOfItems', item_count: 'numberOfItems',
  material_type: 'material', material: 'material',
  pattern_name: 'patternType', pattern_type: 'patternType', pattern: 'patternType',
  scent_name: 'scent', scent: 'scent',
  flavor_name: 'flavor', flavor: 'flavor',
  leg_style: 'legStyle', wood_type: 'woodType',
  furniture_finish: 'furnitureFinish', finish_type: 'furnitureFinish',
  item_width: 'itemWidth', item_length: 'itemLength', item_shape: 'itemShape',
  collection_name: 'collectionName', grip_type: 'gripType', orientation: 'orientation',
  商品宽度: 'itemWidth', 商品长度: 'itemLength'
};
function normalizeFrontVariationAxis(token) {
  const s = str(token);
  if (!s) return '';
  const n = norm(s);
  if (FRONT_AXIS_KEY_ALIASES[n]) return FRONT_AXIS_KEY_ALIASES[n];
  const snake = s.toLowerCase().replace(/[\s-]+/g, '_').replace(/^_+|_+$/g, '');
  if (FRONT_AXIS_KEY_ALIASES[snake]) return FRONT_AXIS_KEY_ALIASES[snake];
  const base = snake.replace(/_name$/, '');
  if (FRONT_AXIS_KEY_ALIASES[base]) return FRONT_AXIS_KEY_ALIASES[base];
  return axisKey(s);
}
function matchDefaultVariationTheme(variationThemes, detectedAxes = [], detectedLabels = []) {
  const list = arr(variationThemes).filter(t => t && t.enabled !== false && arr(t.axes).length > 0);
  const rawTokens = arr(detectedAxes).length ? arr(detectedAxes) : arr(detectedLabels);
  const normKeys = uniq(rawTokens.map(normalizeFrontVariationAxis).filter(Boolean));
  if (!normKeys.length || !list.length) return 'NONE';
  const targetSig = [...normKeys].sort().join('|');
  const hits = list.filter(t => {
    const sig = [...new Set(arr(t.axes).map(a => normalizeFrontVariationAxis(a.key || a.label)).filter(Boolean))].sort().join('|');
    return sig && sig === targetSig;
  });
  return hits.length === 1 ? hits[0].label : 'NONE';
}
const CORE_VAR_AXES = new Set([
  'color', 'size', 'style', 'itemPackageQuantity', 'flavor', 'scent', 'patternType'
]);
function inferVariationThemeFromCopiedHints(variationThemes, copiedFilledAxisHints = [], searchVariationHints = null) {
  const list = arr(variationThemes).filter(t => t && t.enabled !== false && arr(t.axes).length > 0);
  if (!list.length) return 'NONE';
  const themeAxisSet = new Set(list.flatMap(t => arr(t.axes).map(a => normalizeFrontVariationAxis(a.key || a.label))).filter(Boolean));
  const allFilled = new Set();
  const optionalFilled = new Set();
  for (const h of arr(copiedFilledAxisHints)) {
    const candidates = [h?.label, slug(h?.id)].map(normalizeFrontVariationAxis).filter(Boolean);
    const key = candidates.find(k => themeAxisSet.has(k)) || '';
    if (!key) continue;
    allFilled.add(key);
    if (h?.required === false) optionalFilled.add(key);
  }
  if (!allFilled.size) return 'NONE';

  // 第一优先：只看核心变体轴（颜色/尺码/样式/包装内数量/口味/香味/图案），排除腿型/饰面/品项形状等干扰轴
  const coreFilled = [...allFilled].filter(k => CORE_VAR_AXES.has(k));
  const coreOptFilled = coreFilled.filter(k => optionalFilled.has(k));
  if (coreFilled.length && (coreFilled.length >= 2 || coreOptFilled.length > 0 || searchVariationHints?.hasVariationsHint === true)) {
    const exactCore = matchDefaultVariationTheme(list, coreFilled);
    if (exactCore !== 'NONE') return exactCore;
    let coreCands = list.filter(t => {
      const keys = arr(t.axes).map(a => normalizeFrontVariationAxis(a.key || a.label)).filter(Boolean);
      return keys.length > 0 && keys.every(k => coreFilled.includes(k));
    });
    if (coreOptFilled.length) {
      const withOpt = coreCands.filter(t => {
        const keys = arr(t.axes).map(a => normalizeFrontVariationAxis(a.key || a.label));
        return coreOptFilled.some(o => keys.includes(o));
      });
      if (withOpt.length) coreCands = withOpt;
    }
    if (coreCands.length) {
      const maxLen = Math.max(...coreCands.map(t => arr(t.axes).length));
      const top = coreCands.filter(t => arr(t.axes).length === maxLen);
      if (top.length === 1) return top[0].label;
    }
  }

  // 第二兜底（如类目无核心轴命中，例如仅材质/木型/腿型类目）：按命中选填数与轴数排序
  if (!optionalFilled.size && searchVariationHints?.hasVariationsHint !== true) return 'NONE';
  const scored = list.map(t => {
    const keys = arr(t.axes).map(a => normalizeFrontVariationAxis(a.key || a.label)).filter(Boolean);
    if (!keys.length || !keys.every(k => allFilled.has(k))) return null;
    const optHits = keys.filter(k => optionalFilled.has(k)).length;
    return { t, optHits, len: keys.length };
  }).filter(Boolean).filter(x => x.optHits > 0 || searchVariationHints?.hasVariationsHint === true);
  if (!scored.length) return 'NONE';
  scored.sort((a, b) => (b.optHits - a.optHits) || (b.len - a.len));
  const best = scored[0];
  const tied = scored.filter(x => x.optHits === best.optHits && x.len === best.len);
  return tied.length === 1 ? best.t.label : 'NONE';
}
function themes(labels, apparel, samples = {}) {
  const entries = Array.isArray(samples)
    ? samples.map(x => [x?.axisKey || x?.axisName || x?.axisLabel || x?.label || x?.name || x?.key, x])
    : Object.entries(obj(samples));
  const result = [{ key: 'NONE', label: '无变体', enabled: true, axes: [] }];
  for (const label of uniq(arr(labels).map(str))) {
    if (/^(none|novariations?|无变体|单品)$/.test(norm(label))) continue;
    const axes = split(label).map(name => {
      const key = axisKey(name);
      const sample = entries.find(([k]) => axisKey(k) === key)?.[1] ?? {};
      const controls = Array.isArray(sample) ? sample : arr(sample.fields);
      const hint = [name, sample.label, sample.axisLabel, ...controls.map(c => c?.label || c?.id || c)].join(' ');
      const list = options(sample.options ?? controls.find(c => c?.options)?.options);
      const mode = sample.drawerMode || sample.mode || str(sample);
      const drawerMode = key === 'color' ? 'COLOR_MAP_TEXT'
        : (key === 'size' && apparel) || /尺码体系|尺码系统|服装|鞋码|size[ _-]?system|apparel|shoe[ _-]?size/i.test(hint)
          ? 'APPAREL_SIZE_DRAWER'
          : DRAWER_MODES.includes(mode) ? mode
          : list.length || /dropdown|select/i.test(mode) || [sample, ...controls].some(c => c?.isDropdown || /dropdown|select/i.test(c?.tag || c?.controlType || c?.type))
            ? 'GENERIC_DROPDOWN' : 'GENERIC_TEXT';
      return { key, label: name, drawerMode, options: list };
    });
    if (!axes.length || axes.some(a => !a.key) || new Set(axes.map(a => a.key)).size !== axes.length) continue;
    result.push({ key: axes.map(a => a.key).join('+'), label, axes,
      enabled: !/球队|运动员|team|athlete|collection_item/i.test(label) });
  }
  return result;
}

function buildBuiltinBlueprints(lingerieProfile = {}) {
  const rows = presetRows(lingerieProfile);
  const bases = [
    ['active_leggings', '女士运动打底裤', 'PANTS', 'leggings', '1046592'],
    ['everyday_bras', '女士日常文胸', 'BRA', 'bras', '2376204011'],
    ['sports_bras', '女士运动文胸', 'BRA', 'sports-bras', '1044990'],
    ['shapewear_thigh_slimmers', '女士塑身束腿裤', 'UNDERGARMENT_SLIP', 'shapewear-thigh-slimmers', '1294872011'],
    ['womens_panties', '女士内裤', 'UNDERPANTS', 'panties', '20510777011']
  ];
  const count = () => measure('unitCount', 'Count', ['单位计数类型', 'Unit Count Type']);
  const common = () => [fixed('modelName'), fixed('countryOfOrigin'), fixed('batteriesRequired')];
  const axis = (key, axisFieldKey, required, type) => field(key, type, { axisFieldKey, required });
  const builtins = bases.map(([id, label, productType, itemType, browseNodeId]) => {
    const preset = { id, label, productType, itemType, browseNodeId,
      defaultVariationTheme: 'COLOR_NAME/SIZE_NAME', ...structuredClone(rows.find(p => p?.id === id) || {}) };
    const bra = preset.productType === 'BRA';
    const fields = ['fabric', 'styleName', 'itemStyle', 'specialSize'].map(k => field(k));
    fields.push(count());
    if (bra || id === 'shapewear_thigh_slimmers') fields.push(field('closureType'));
    if (bra) fields.push(field('strapType'), field('underwireType'), field('backStyle'), field('braDesign', 'dropdown'));
    else fields.push(field('riseStyle'));
    return {
      ...preset, isBuiltin: true, domainType: 'APPAREL', titlePolicy: policy(true),
      guardProfile: 'LINGERIE_AD_SAFE', supportsVariations: true,
      variationThemes: themes(['颜色', '尺码', '颜色 + 尺码'], true),
      axisFields: [axis('color', 'color', true), axis('colorMap', 'color', true, 'predictive'),
        ...sizeParts.map(k => axis(k, 'size', k === 'size', 'dropdown'))],
      fixedDefaults: [fixed('modelName'), fixed('manufacturer'), fixed('department', '@genderDept'), fixed('targetGender', '@gender'),
        fixed('ageRangeDescription'), fixed('careInstructions'), fixed('countryOfOrigin'),
        fixed('batteriesRequired'), fixed('innerMaterial', '@fabric')],
      perProductRequiredFields: fields, optionalFields: []
    };
  });
  const hard = (id, label, productType, guardProfile, labels, axes, fields, fixedDefaults) => ({
    id, label, productType, itemType: '', browseNodeId: '', isBuiltin: true, domainType: 'HARDLINES',
    titlePolicy: policy(false), guardProfile, supportsVariations: true, defaultVariationTheme: 'NONE',
    variationThemes: themes(labels, false), axisFields: axes, fixedDefaults,
    perProductRequiredFields: fields, optionalFields: []
  });
  const hardCommon = () => [fixed('modelName'), fixed('manufacturer'), fixed('countryOfOrigin')];
  const hardBattery = () => field('batteriesRequired', 'radio', { labelZh: '需要电池吗？', options: ['是', '否'], defaultValue: '否' });
  return [...builtins,
    hard('us_furniture_legs', '家具腿 Furniture Legs', 'FURNITURE_LEG', 'GENERAL_TRO',
      ['尺寸', '颜色', '尺寸 + 颜色', '商品数量'],
      [axis('size', 'size', false), axis('color', 'color', false), axis('numberOfItems', 'numberOfItems', false)],
      [field('material', 'predictive'), field('finishType', 'dropdown'), field('mountingType', 'dropdown'),
        measure('itemHeight', 'Inches', ['商品高度单位', 'Item Height Unit']), field('numberOfPieces'), hardBattery()], hardCommon()),
    hard('us_water_filter', '净水滤芯 Water Filter', 'WATER_PURIFICATION_UNIT', 'EPA_FILTER',
      ['包装内数量', '样式'], [axis('itemPackageQuantity', 'itemPackageQuantity', false), axis('style', 'style', false)],
      [field('compatibleDevices'), field('material', 'predictive', { labelZh: '滤材' }),
        field('externalTestingCertification'), field('productBenefits'), count(), hardBattery()],
      [...hardCommon(), fixed('partNumber', '@styleNo'), fixed('dangerousGoods')])
  ];
}

const BASE = /^(商品名称|产品名称|itemname|商品亮点|产品亮点|producthighlights?|品牌名(?:称)?|品牌|brand(?:name)?|产品描述|商品描述|productdescription|要点|bulletpoints?|父sku|parentsku|搜索关键[字词]|通用关键词|generickeywords?|searchterms|产品网站发布日期|商品网站发布日期|(?:product|merchant)?sitelaunchdate|外部产品id|外部商品id|externalproductid|externallyassignedproductidentifier|variationtheme|变体主题|hasvariations|是否有变体)\d*$/;
const cleanLabel = x => str(x)
  .replace(/^\*\s*/, '')
  .replace(/\s*(?:反馈|feedback)$/i, '')
  .replace(/[（(](?:必填|required|选填|optional)[）)]/gi, '')
  .trim();
function tokens(f) {
  const label = cleanLabel(f.label);
  return uniq([label, ...label.split(/[（()）|]/), slug(f.id), slug(f.name)].map(str));
}
function control(f) {
  if (CONTROL_TYPES.includes(f.controlType)) return f.controlType;
  const tag = str(f.tag);
  if (/radio/i.test(tag) || f.type === 'radio') return 'radio';
  if (f.isPredictive || /predictive/i.test(tag)) return 'predictive';
  if (/multi.?text/i.test(tag) || f.multiple) return 'multi_text';
  return f.isDropdown || /dropdown|select|combobox/i.test(tag) ? 'dropdown' : 'text';
}
function unitInfo(f) {
  const stems = [];
  for (const t of tokens(f)) {
    const m = t.match(/^(.*?)(?:\s*单位|[\s_.-]+units?|Units?|^units?)$/i);
    if (m) stems.push(norm(m[1]));
    if (/^(unitcounttype|单位计数类型)$/.test(norm(t))) stems.push('unitcount', '单位计数');
  }
  return stems;
}
function paired(raw) {
  const rows = raw.filter(f => tokens(f).length && !tokens(f).some(t => BASE.test(norm(t))));
  const units = rows.map(unitInfo);
  const byIndex = new Map(), used = new Set();
  // 先匹配完整前缀。独立的“单位”只允许向前匹配紧邻值，且不跨分栏。
  for (const exact of [true, false]) {
    for (let j = 0; j < rows.length; j++) {
      if (!units[j].length || used.has(j)) continue;
      let best = -1;
      for (let i = 0; i < rows.length; i++) {
        if (units[i].length || byIndex.has(i)) continue;
        const match = exact ? tokens(rows[i]).some(t => units[j].includes(norm(t)))
          : i === j - 1 && units[j].includes('') && control(rows[i]) === 'text';
        if (match && (best < 0 || Math.abs(i-j) < Math.abs(best-j))) best = i;
      }
      if (best >= 0) {
        byIndex.set(best, rows[j]);
        used.add(j);
      }
    }
  }
  return rows.flatMap((f, i) => used.has(i) ? [] : [[f, byIndex.get(i)]]);
}

function sanitizeBlueprintScanUrl(raw) {
  try {
    const input = new URL(str(raw), 'https://sellercentral.amazon.com');
    if (input.origin !== 'https://sellercentral.amazon.com') return '';
    const path = input.pathname.match(/^\/interactive\/listing\/workflow\/create(?:\/(?:product_identity|product_details|variations|safety_and_compliance|description|offer))?\/?$/);
    if (!path) return '';
    const safe = new URL(input.pathname, 'https://sellercentral.amazon.com');
    for (const key of ['productType','itemType','recommendedBrowseNodeId']) {
      const value = clean(input.searchParams.get(key));
      if (value && /^[a-zA-Z0-9_-]{1,160}$/.test(value)) safe.searchParams.set(key,value);
    }
    return safe.pathname + safe.search;
  } catch { return ''; }
}

function compileScannedSchemaToBlueprint(scanPayload, userMeta = {}) {
  const p = decode(scanPayload, 'schema-export.json'), m = { ...obj(userMeta), ...obj(userMeta?.frontCategory) };
  const front = obj(userMeta?.frontCategory);
  if (p.ok === false || p.blockedByAuthOrCaptcha) throw new Error('扫描失败，不能生成蓝图');
  let url;
  try { url = new URL(str(p.url), 'https://sellercentral.amazon.com'); }
  catch { url = new URL('https://sellercentral.amazon.com'); }
  const scannedNode = clean(p.browseNodeId) || clean(p.recommendedBrowseNodeId) ||
    clean(url.searchParams.get('recommendedBrowseNodeId'));
  const explicitNode = clean(m.browseNodeId) || clean(m.recommendedBrowseNodeId);
  if (scannedNode && explicitNode && scannedNode !== explicitNode && !front.browseNodeId) throw new RangeError('扫描节点与指定节点不一致');
  const itemTypeKeyword = cleanItemTypeKeyword(clean(p.itemTypeKeyword || m.itemTypeKeyword));
  const frontPath = pathParts(m.categoryPath ?? p.categoryPath);
  const path = frontPath.length ? frontPath : pathParts(itemTypeKeyword);
  const preset = linkPreset(p, m, explicitNode || scannedNode, path);
  const browseNodeId = explicitNode || scannedNode || clean(preset.browseNodeId);
  const param = k => clean(p[k]) || clean(url.searchParams.get(k)) || clean(m[k]);
  // 采集助手的旧记录可能把任何类目标为 UNDERPANTS，扫描结果优先。
  const productType = param('productType') || (preset.isCustom ? '' : clean(preset.productType));
  const itemType = param('itemType') || clean(preset.itemType);
  const section = str(p.activeSection);
  const single = TABS.find(t => (str(p.pathname) || url.pathname).split('/').includes(t)) ||
    (/安全与合规|safety/i.test(section) ? S : /产品识别|商品识别|product identity/i.test(section) ? ID : D);
  const legacy = Array.isArray(p.fields) && !p.tabs;
  const tabs = legacy ? { [single]: p.fields } : obj(p.tabs);
  if (!TABS.some(t => Array.isArray(tabs[t]))) throw new TypeError('需要 fields 数组或有效的 tabs 分栏');
  if (TABS.some(t => Object.hasOwn(tabs, t) && !Array.isArray(tabs[t]))) throw new TypeError('分栏必须是字段数组');
  const complete = !legacy && TABS.every(t => arr(tabs[t]).length > 0) &&
    p.complete !== false && p.partial !== true && !arr(p.errors).length;
  const raw = TABS.flatMap(t => arr(tabs[t]));
  if (raw.some(f => !f || typeof f !== 'object' || Array.isArray(f))) throw new TypeError('字段必须是对象');
  const has = re => raw.some(f => tokens(f).some(t => re.test(norm(t))));
  const apparel = /^(BRA|PANTS|UNDERPANTS|UNDERGARMENT_SLIP|DRESS|SHIRT|SHOES?|APPAREL|SKIRT|SHORTS|SWIMWEAR|COAT|SWEATER)$/i.test(productType)
    || has(/尺码体系|尺码系统|服装尺码|鞋码|apparelsize|shoesize|sizesystem/);
  const domainType = clean(m.domainType) || (apparel ? 'APPAREL' : 'HARDLINES');
  const highlights = m.hasHighlights ?? m.titlePolicy?.hasHighlights ?? p.hasHighlights ?? (has(/^(商品亮点|产品亮点|producthighlights?)$/) || domainType === 'APPAREL');
  const source = raw.find(f => tokens(f).some(t => /^(变体主题|variationtheme)$/.test(norm(t))));
  const labels = m.variationThemes ?? p.variationThemes ?? options(source?.options);
  const variationThemes = themes(labels, domainType === 'APPAREL', p.sampledAxisDrawers);
  const axes = variationThemes.flatMap(t => t.axes);
  let categoryPathZh = pathParts(m.categoryPathZh ?? p.categoryPathZh ?? preset.categoryPathZh);
  if (path.length && (!categoryPathZh.length || categoryPathZh.every(s => !hasChineseText(s)))) {
    categoryPathZh = translateCategoryPathToZh(path);
  }
  const translatedLeaf = categoryPathZh.length && hasChineseText(categoryPathZh.at(-1)) ? categoryPathZh.at(-1) : '';
  const enLeaf = path.at(-1) || itemType || productType || '';
  let cnName = clean(m.cnName) || clean(preset.cnName);
  if (!hasChineseText(cnName) && translatedLeaf) cnName = translatedLeaf;
  let bpLabel = clean(m.label) || clean(m.name) || clean(preset.label);
  if (!bpLabel || (!hasChineseText(bpLabel) && translatedLeaf)) {
    bpLabel = translatedLeaf && enLeaf && translatedLeaf !== enLeaf ? `${translatedLeaf} (${enLeaf})` : (translatedLeaf || enLeaf || '扫描类目');
  }
  const detectedAxes = arr(m.detectedVariationAxes).length ? arr(m.detectedVariationAxes) : arr(p.detectedVariationAxes);
  const detectedLabels = arr(m.detectedVariationLabels).length ? arr(m.detectedVariationLabels) : arr(p.detectedVariationLabels);
  const frontFetched = arr(front.categoryPath).length > 0;
  let matchedDefaultTheme = clean(m.defaultVariationTheme);
  if (!matchedDefaultTheme && (detectedAxes.length || detectedLabels.length)) {
    matchedDefaultTheme = matchDefaultVariationTheme(variationThemes, detectedAxes, detectedLabels);
  }
  // 仅当前台页明确未抓到（如 CAPTCHA）或非单品确认时，启用卖家后台无验证码变体线索兜底
  if ((!matchedDefaultTheme || matchedDefaultTheme === 'NONE') && !(frontFetched && !detectedAxes.length)) {
    const searchLabels = arr(p.searchVariationHints?.axisLabels);
    const fromSearch = searchLabels.length ? matchDefaultVariationTheme(variationThemes, [], searchLabels) : 'NONE';
    matchedDefaultTheme = fromSearch !== 'NONE'
      ? fromSearch
      : inferVariationThemeFromCopiedHints(variationThemes, p.copiedFilledAxisHints, p.searchVariationHints);
  }
  matchedDefaultTheme ||= 'NONE';
  const suffix = [productType, itemType, browseNodeId].map(norm).filter(Boolean).join('_') ||
    createHash('sha256').update(JSON.stringify(raw.map(tokens))).digest('hex').slice(0, 16);
  const bp = {
    id: preset.id || 'us_' + suffix,
    label: bpLabel,
    categoryPath: path.length ? path : pathParts(preset.categoryPath),
    categoryPathZh,
    cnName, enName: clean(m.enName) || clean(preset.enName),
    isCustom: preset.isCustom ?? true, isExotic: m.isExotic ?? preset.isExotic ?? false,
    defaultSizeMode: clean(m.defaultSizeMode) || (domainType === 'APPAREL' ? clean(preset.defaultSizeMode) || 'ALPHA' : ''),
    scanInfo: { complete, legacy, tabs: TABS.filter(t => Array.isArray(tabs[t])),
      exportedAt: str(p.exportedAt), activeSection: section, filterMode: str(p.filterMode), url: sanitizeBlueprintScanUrl(p.url) },
    productType, itemType, itemTypeKeyword, browseNodeId, backendBrowseNodeId: /^\d+$/.test(scannedNode) ? scannedNode : '', domainType, isBuiltin: false,
    guardProfile: clean(m.guardProfile) || clean(preset.guardProfile) ||
      (preset.id === 'us_water_filter' ? 'EPA_FILTER' :
        ['active_leggings', 'everyday_bras', 'sports_bras', 'shapewear_thigh_slimmers', 'womens_panties'].includes(preset.id)
          ? 'LINGERIE_AD_SAFE' : 'GENERAL_TRO'),
    titlePolicy: policy(highlights, m.maxChars ?? m.titlePolicy?.maxChars),
    supportsVariations: m.supportsVariations ?? p.supportsVariations ?? (axes.length > 0),
    defaultVariationTheme: matchedDefaultTheme, variationThemes,
    axisFields: [], fixedDefaults: [], perProductRequiredFields: [], optionalFields: []
  };
  const keys = new Set(), seen = new Map();
  for (const tab of TABS) {
    for (const [f, u] of paired(arr(tabs[tab]))) {
      const ts = tokens(f), known = ts.map(canonical).find(Boolean);
      const base = known || camel(slug(f.id) || slug(f.name)) || (norm(f.label) === '样式' ? 'style' : camel(f.label)) || 'field';
      const selectorId = str(f.id).replace(/^#/, '');
      const radio = control(f) === 'radio' && str(f.name);
      const sig = tab + ':' + (radio || selectorId || str(f.name) || norm(f.label));
      if (seen.has(sig)) {
        const old = seen.get(sig);
        old.required ||= f.required === true || u?.required === true;
        old.options = uniq([...old.options, ...options(f.options)]);
        continue;
      }
      let key = base, n = 2;
      while (keys.has(key) || Object.hasOwn(Object.prototype, key) || key === 'prototype') key = base + n++;
      keys.add(key);
      const fallback = Object.hasOwn(defaults, base) && !f.tag && !f.controlType && !f.isDropdown && !f.isPredictive;
      const def = field(key, u ? 'number_with_unit' : fallback ? fixed(base).controlType : control(f), {
        tab: !p.tabs && single === D && safety.includes(base) ? S : tab,
        selectorId, required: f.required === true || u?.required === true, options: options(f.options)
      });
      const helpText = sanitizeHelpText(f.helpText, p.scanRequestId ? '' : f.currentValue, cleanLabel(f.label)) || DEFAULT_HELP_TEXT[base] || '';
      if (helpText) def.helpText = helpText;
      if(p.scanRequestId && (f.isPredictive || /brand|manufacturer|item.?name|title|bullet|description|search.?term|seller|merchant|sku|asin|品牌|制造商|标题|商品名称|描述|要点|卖家|搜索词/i.test([f.label,f.id,f.name].join(' ')))) def.options=[];
      const rawCleanLabel = cleanLabel(f.label);
      def.amazonLabels = uniq([rawCleanLabel, ...(known ? def.amazonLabels : ts)]);
      if (!known || /\p{Script=Han}/u.test(rawCleanLabel)) def.labelZh = rawCleanLabel || key;
      if (u) {
        def.unitOptions = options(u.options);
        def.unitAmazonLabels = uniq([str(u.label), str(f.label) && f.label + ' Unit']);
        if (base === 'unitCount') def.unitAmazonLabels = uniq([...def.unitAmazonLabels, '单位计数类型', 'Unit Count Type']);
        def.unitSelectorId = str(u.id).replace(/^#/, '');
        def.excludeLabels.push(...def.unitAmazonLabels);
        const selected = (p.scanRequestId ? '' : str(u.currentValue)) || (p.scanRequestId ? '' : str(u.defaultUnit)) || (base === 'unitCount' ? 'Count' : '');
        const wanted = str(arr(u.options).find(o => selected && str(o?.value) === selected)?.label) || selected;
        def.defaultUnit = def.unitOptions.length
          ? def.unitOptions.find(v => norm(v) === norm(wanted)) || (def.unitOptions.length === 1 ? def.unitOptions[0] : '')
          : wanted;
      }
      const axis = axes.find(a => ts.some(t => norm(t) === norm(a.label) || axisKey(t) === a.key));
      if (axis || ['color', 'colorMap', 'itemPackageQuantity', 'numberOfItems', ...sizeParts].includes(base)) {
        def.axisFieldKey = axis?.key || axisKey(base);
        def.tab = D;
      }
      seen.set(sig, def);
    }
  }
  const pickNegRadio = (f, fallback = '否') => arr(f.options).find(o => /^(?:否|No)$/i.test(str(o))) || fallback;
  const isHardlines = domainType !== 'APPAREL';
  for (const f of seen.values()) {
    if (f.axisFieldKey) bp.axisFields.push(f);
    else if (f.key === 'itemTypeKeyword' && itemTypeKeyword) bp.fixedDefaults.push({ ...f, value: '@itemTypeKeyword' });
    else if (f.key === 'batteriesRequired') bp.perProductRequiredFields.push({ ...f, required: true, defaultValue: pickNegRadio(f, '否') });
    else if (f.key === 'unitCount') {
      const unitOpts = f.unitOptions?.length ? f.unitOptions : ['Count', 'Ounce', 'Fl Oz', 'Foot', 'Gram', 'Pound', 'Sq Ft', 'Piece'];
      bp.perProductRequiredFields.push({ ...f, required: true, defaultUnit: f.defaultUnit || 'Count', unitOptions: unitOpts });
    } else if (f.key === 'careInstructions') {
      if (isHardlines) bp.perProductRequiredFields.push({ ...f, required: true });
      else bp.fixedDefaults.push({ ...f, value: defaults.careInstructions });
    } else if (f.key === 'isExpirationDatedProduct') bp.fixedDefaults.push({ ...f, value: pickNegRadio(f, '否') });
    else if (Object.hasOwn(defaults, f.key) && (!isHardlines || !['department', 'targetGender', 'ageRangeDescription'].includes(f.key))) {
      bp.fixedDefaults.push({ ...f, value: defaults[f.key] });
    } else (f.required ? bp.perProductRequiredFields : bp.optionalFields).push(f);
  }
  return bp;
}


const dict = (map, value) => get(map, value) ??
  Object.entries(obj(map)).find(([k]) => k.toLowerCase() === str(value).toLowerCase())?.[1];
function fabric(value, profile) {
  const fibers = { nylon: 'Nylon', cotton: 'Cotton', spandex: 'Spandex', lycra: 'Spandex',
    polyester: 'Polyester', ...obj(profile.fabricNormalization) };
  const translate = s => str(dict(fibers, s)) || str(s);
  return str(value).normalize('NFKC').split(/[,、;+/]+/).map(str).filter(Boolean).map(part => {
    const before = /^\d/.test(part);
    const re = before ? /(\d+(?:\.\d+)?)\s*%\s*([^\d%]+)/g : /([^\d%]+?)\s*(\d+(?:\.\d+)?)\s*%/g;
    const pairs = [...part.matchAll(re)];
    if (!pairs.length || part.replace(re, '').trim()) {
      const words = part.split(/\s+/);
      return words.every(w => dict(fibers, w)) ? words.map(translate).join(', ') : translate(part);
    }
    return pairs.map(m => (before ? m[1] : m[2]) + '% ' + translate(str(before ? m[2] : m[1]))).join(', ');
  }).join(', ');
}
function values(x) {
  return uniq((Array.isArray(x) ? x : str(x).split(/[,，、;；\n]+/)).map(str));
}
function choose(bp, p, colors, sizes) {
  const all = arr(bp.variationThemes);
  let mode = str(p.variationMode).toUpperCase();
  if (/^(无|否|无变体|单品|FALSE|0|NO|N)$/.test(mode)) mode = 'NONE';
  if (/^(仅颜色|颜色变体|纯颜色|单颜色|只变颜色|COLOR[ _-]?ONLY)$/.test(mode)) mode = 'COLOR_ONLY';
  if (/^(仅尺码|仅尺寸|尺码变体|尺寸变体|纯尺码|单尺码|只变尺码|SIZE[ _-]?ONLY)$/.test(mode)) mode = 'SIZE_ONLY';
  if (/^(双变体|颜色[\s+＋/／&]*尺码|尺码[\s+＋/／&]*颜色|COLOR[\s/_+-]*SIZE)$/.test(mode)) mode = 'COLOR_SIZE';
  if (/^(有变体|有|是|TRUE|1|YES|Y)$/.test(mode)) mode = 'AUTO';
  const requested = str(p.variationTheme?.label ?? p.variationTheme) || str(p.themeLabel);
  const none = { hasVariations: false, themeLabel: '无变体', axes: [], imageGroupAxisKey: null };
  if (/^(false|no|0|否)$/i.test(str(p.hasVariations)) || /^(NONE|无变体|单品)$/.test(mode)) return none;
  let label = requested || (mode === 'AUTO' ? '' : mode);
  const signature = label => {
    const alias = get({ COLOR_ONLY: '颜色', SIZE_ONLY: '尺码', COLOR_SIZE: '颜色+尺码' }, label.toUpperCase());
    return split(alias || label).map(axisKey).sort().join('|');
  };
  const find = s => all.find(t => t.label === s || t.key === s) ||
    all.find(t => t.axes.map(a => a.key).sort().join('|') === signature(s));
  if (!label || label.toUpperCase() === 'AUTO') {
    const inferred = [
      (colors.length > 1 || (colors.length && !sizes.length)) && '颜色',
      (sizes.length > 1 || (sizes.length && !colors.length)) && '尺码'
    ].filter(Boolean).join('+');
    const legacyAuto = bp.isBuiltin && bp.domainType === 'APPAREL' && mode === 'AUTO';
    const match = inferred ? find(inferred) : legacyAuto ? find('尺码') : null;
    label = match?.enabled ? match.label : str(bp.defaultVariationTheme) || 'NONE';
    if (/^(true|yes|1|是)$/i.test(str(p.hasVariations)) && !find(label)?.axes.length)
      label = all.find(t => t.enabled && t.axes.length)?.label || '';
    if (bp.supportsVariations === false && !p.hasVariations) return none;
  }
  if (/^(NONE|无变体|单品|NO_VARIATIONS?)$/i.test(label)) return none;
  const selected = find(label);
  if (bp.supportsVariations === false || !selected?.enabled || !selected.axes.length)
    throw new RangeError('不支持或已禁用的变体主题 ' + label);
  const axes = structuredClone(selected.axes);
  return { hasVariations: true, themeLabel: selected.label, axes,
    imageGroupAxisKey: axes.find(a => a.key === 'color')?.key || axes[0].key };
}

function resolveProductExecutionPlan(blueprint, productInput = {}, context = {}) {
  const bp = obj(blueprint), profile = obj(context?.categoryProfile);
  if (!Array.isArray(bp.perProductRequiredFields)) throw new TypeError('无效的类目蓝图');
  const { p, custom: attrs, task, extra, rows, input } = normalizeInput(bp, productInput);
  const read = (...keys) => {
    for (const source of [attrs, p]) for (const k of keys)
      if (get(source, k) != null) return source[k];
  };
  const colors = values(read('colors') ?? rows.map(v => v.cnColor || v.color || v.enColor));
  const sizes = values(read('sizes') ?? rows.map(v => v.rawSize || v.size));
  const variationPlan = choose(bp, p, colors, sizes);
  const active = new Set(variationPlan.axes.map(a => a.key));
  const rules = obj(profile.sizeSystemRules);
  const singleColor = colors.length === 1 ? colors[0] : '';
  const sampleColor = singleColor && rows.find(v => v.enColor && v.colorMap && (v.cnColor || v.enColor) === singleColor);
  const color = read('color', 'fixedColor', 'colorName') || (sampleColor
    ? { cnColor: sampleColor.cnColor, enColor: sampleColor.enColor, colorMap: sampleColor.colorMap } : singleColor);
  const rawColor = str(color?.enColor ?? color?.cnColor ?? color?.value ?? color);
  const mapped = dict(profile.colorMapDictionary, rawColor);
  const singleSize = sizes.length === 1 ? sizes[0] : '';
  const info = read('size', 'fixedSizeInfo', 'fixedSize', 'sizeValue') ||
    (singleSize && rows.find(v => v.rawSize === singleSize && v.sizeInfo)?.sizeInfo) || singleSize;
  const rawSize = str(info?.sizeValue ?? info?.value ?? info);
  const apparel = bp.domainType === 'APPAREL';
  const bandPattern = /^(\d{2})\s*([A-H]{1,3})(?:\/[A-H]{1,3})?$/i;
  const band = apparel ? bandPattern.exec(rawSize) : null;
  const cupMode = !!(band || info?.mode === 'BRA_BAND_CUP' || read('cupSize') || read('bandSize'));
  const genderIn = str(read('gender', 'targetGender') ?? context?.gender ?? rules.defaultGender) || 'Female';
  const gender = /^(男|男性|男士|male|men|mens)$/i.test(genderIn) ? 'Male'
    : /^(女|女性|女士|female|women|womens)$/i.test(genderIn) ? 'Female' : genderIn;
  const isGenericBrand = String(context?.store?.brand_mode || read('brandMode', 'brand_mode') || '').toUpperCase() === 'GENERIC_EXEMPT';
  const rawBrand = isGenericBrand
    ? ''
    : str(read('brandName') ?? context?.brandName ?? context?.store?.brandName ?? context?.store?.brand_name);
  const vars = {
    styleNo: read('styleNo', 'style_no') ?? context?.styleNo,
    brandName: rawBrand || 'Generic',
    itemTypeKeyword: bp.itemTypeKeyword || '',
    gender, genderDept: read('genderDept') ?? context?.genderDept ??
      (gender === 'Male' ? 'Mens' : gender === 'Female' ? 'Womens' : 'Unisex Adults'),
    fabric: fabric(read('fabric', 'fabricType') ?? (read('fabricNormalized', 'fabric_normalized') ||
      read('fabricRaw', 'fabric_raw')), profile)
  };
  const alpha = apparel ? dict(rules.alphaAliases, rawSize) || rawSize : rawSize;
  const plus = cupMode ? Number(info?.bandSize || band?.[1]) >= 40 : /^(XX-Large|[2-5]X)/i.test(alpha);
  const derived = {
    color: mapped?.variants?.[0] || mapped?.colorMap || rawColor,
    colorMap: color?.colorMap || mapped?.colorMap || (typeof mapped === 'string' ? mapped : ''),
    size: alpha,
    sizeSystem: info?.sizeSystem || rules.apparelSizeSystem || 'US',
    sizeClass: info?.sizeClass || (cupMode ? rules.braSizeClass || 'Cup Band' : 'Alpha'),
    bodyType: info?.bodyType || (plus ? 'Plus' : rules.defaultBodyType || 'Regular'),
    heightType: info?.heightType || rules.defaultHeightType || 'Regular',
    bandSize: info?.bandSize || band?.[1],
    cupSize: info?.cupSize || (band && (dict(rules.braCupAliases || { E: 'DD', F: 'DDD' }, band[2]) || band[2].toUpperCase()))
  };
  const aliases = {
    careInstructions: ['care', 'careNormalized', 'care_normalized', 'careRaw', 'care_raw'], ageRangeDescription: ['ageRange', 'age_range'],
    closureType: ['closure', 'closure_type'], underwireType: ['underwire', 'underwire_type'],
    strapType: ['strap', 'strap_type'], riseStyle: ['rise', 'rise_style'], style: ['styleName']
  };
  const fieldInstructions = [], missingRequiredFields = [], seesawFixedFields = [];
  const miss = (f, key = f.key, labelZh = f.labelZh) =>
    missingRequiredFields.push({ key, labelZh, section: f.tab });
  function emit(f, isAxis = false) {
    const k = f.key;
    let input = read(k, ...(get(aliases, k) || []));
    if (k === 'fabric') input = vars.fabric;
    if (input === '' && (f.value != null || f.defaultValue != null)) input = undefined;
    if (isAxis && (k === 'color' || k === 'size')) input = derived[k];
    if (isAxis && input == null && f.axisFieldKey === 'style') input = read('style', 'styleName');
    if (isAxis && input == null && f.axisFieldKey === 'itemPackageQuantity') input = read('packageQuantity');
    if (isAxis && input == null && (k === 'colorMap' || rawSize || cupMode)) input = get(derived, k);
    let value = input ?? f.value ?? f.defaultValue;
    if (input == null && /^@\w+$/.test(str(value))) {
      const token = value.slice(1);
      value = get(vars, token) ?? read(token) ?? get(context, token);
    }
    let unitValue = '';
    if (f.controlType === 'number_with_unit') {
      const amount = str(value?.value ?? value?.number ?? value?.amount ?? value);
      const match = /^([+-]?(?:\d+\.?\d*|\.\d+))\s*(.*)$/.exec(amount);
      const unit = str(value?.unit ?? value?.unitValue ?? read(k + 'Unit', k + 'Type')) || match?.[2] || f.defaultUnit;
      unitValue = str(unit);
      if (!match || !Number.isFinite(Number(match[1])) ||
          (['unitCount', 'itemHeight'].includes(k) && Number(match[1]) <= 0)) {
        if (f.required || amount) miss(f);
        return;
      }
      value = match[1];
      if (f.unitOptions?.length) unitValue = f.unitOptions.find(u => norm(u) === norm(unitValue)) || '';
      if (!unitValue) return miss(f, k + 'Unit', f.unitAmazonLabels?.[0] || f.labelZh + '单位');
    }
    const translate = x => {
      if (typeof x === 'boolean' && f.controlType === 'radio') return x ? 'Yes' : 'No';
      const s = str(x);
      return str(dict(get(profile.attributeTranslations, k), s) ?? s);
    };
    value = f.controlType === 'multi_text' ? values(value).map(translate).filter(Boolean) : translate(value);
    if (!value.length) {
      if (f.required !== false) miss(f);
      return;
    }
    fieldInstructions.push({
      tab: f.tab, key: k, labelZh: f.labelZh, amazonLabels: [...arr(f.amazonLabels)],
      excludeLabels: [...arr(f.excludeLabels)], selectorId: str(f.selectorId),
      controlType: f.controlType, value, unitValue,
      unitAmazonLabels: [...arr(f.unitAmazonLabels)], unitSelectorId: str(f.unitSelectorId)
    });
  }
  for (const f of [...arr(bp.fixedDefaults), ...bp.perProductRequiredFields, ...arr(bp.optionalFields)]) emit(f);
  for (const f of arr(bp.axisFields)) {
    if (active.has(f.axisFieldKey)) continue;
    const parts = bp.isBuiltin && apparel && f.axisFieldKey === 'size';
    if (parts && (cupMode ? ['size', 'bodyType', 'heightType'] : ['cupSize', 'bandSize']).includes(f.key)) continue;
    const fixedField = { ...f, tab: D, required: f.required || (parts && ['cupSize', 'bandSize'].includes(f.key)) };
    if (fixedField.required) seesawFixedFields.push(structuredClone(fixedField));
    emit(fixedField, true);
  }
  fieldInstructions.sort((a, b) => TABS.indexOf(a.tab) - TABS.indexOf(b.tab));
  // variation_theme 使用旧驱动认识的值。中文展示名始终留在 variationPlan。
  const has = variationPlan.hasVariations;
  const legacy = apparel && (bp.isBuiltin || bp.guardProfile === 'LINGERIE_AD_SAFE') &&
    [...active].every(k => k === 'color' || k === 'size');
  const pair = active.has('color') && active.has('size');
  const mode = !has ? 'NONE' : pair ? 'COLOR_SIZE' :
    active.has('color') ? 'COLOR_ONLY' : active.has('size') ? 'SIZE_ONLY' : 'AUTO';
  const variationTheme = !has ? '' : legacy ? ({
    COLOR_ONLY: 'COLOR_NAME', SIZE_ONLY: 'SIZE_NAME', COLOR_SIZE: 'COLOR_NAME/SIZE_NAME'
  })[mode] : variationPlan.themeLabel;
  const sizeMode = str(p.sizeMode) || (apparel ?
    (cupMode || sizes.some(s => bandPattern.test(s)) || rows.some(r => r.sizeInfo?.mode === 'BRA_BAND_CUP')
      ? 'BRA_BAND_CUP' : 'ALPHA') : str(bp.defaultSizeMode));

  // 不用任务快照回写款式，也不把款式的显式变体当作已分配 SKU 的任务子体。
  const extraFacts = { ...extra };
  const taskOnly = (input.attributes_json != null || input.attributes != null) && input.extra_facts_json == null && input.extraFacts == null;
  if (!taskOnly) {
    for (const k of ['styleName', 'itemStyle', 'specialSize', 'unitCount', 'unitCountType',
      'backStyle', 'braDesign', 'batteriesRequired', 'fixedColor', 'fixedSize', 'gtinExempt', 'explicitVariants',
      'packageDimensions', 'itemDimensions', 'enTitle', 'enHighlights', 'enBullets', 'enDescription', 'enSearchTerms']) {
      if (get(input, k) !== undefined) extraFacts[k] = input[k];
    }
    if (input.attributes_json == null && input.attributes == null) {
      if (Array.isArray(input.variants) && input.variants_json == null && !input.variants.some(v => v.childSku))
        extraFacts.explicitVariants = structuredClone(input.variants);
      if (p.packageDimensions) extraFacts.packageDimensions = structuredClone(p.packageDimensions);
      if (p.itemDimensions) extraFacts.itemDimensions = structuredClone(p.itemDimensions);
      if (!bp.isBuiltin || !apparel) {
        for (const f of [...bp.perProductRequiredFields, ...arr(bp.optionalFields), ...arr(bp.axisFields)]) {
          for (const k of [f.key, f.key + 'Unit', f.key + 'Type']) {
            if (get(input, k) != null && get(extraFacts.customAttributes, k) == null)
              extraFacts.customAttributes[k] = input[k];
          }
        }
      }
    }
    if (extraFacts.variationMode == null || input.variationMode != null || input.hasVariations != null || !legacy)
      extraFacts.variationMode = legacy ? mode : has ? 'AUTO' : 'NONE';
    extraFacts.hasVariations = has;
    if (!legacy) extraFacts.variationTheme = variationTheme;
  }

  const attributes = {
    ...task,
    blueprintId: bp.id, customAttributes: attrs, hasVariations: has,
    variationMode: legacy ? (has && task.variationMode === 'AUTO' ? 'AUTO' : mode) : has ? 'AUTO' : 'NONE',
    variationPlan, fieldInstructions
  };
  for (const k of ['productType', 'itemType', 'itemTypeKeyword', 'browseNodeId', 'backendBrowseNodeId', 'categoryPath']) {
    const x = bp[k];
    if ((attributes[k] == null || (!bp.isBuiltin && !taskOnly)) && (Array.isArray(x) ? x.length : str(x))) attributes[k] = structuredClone(x);
  }
  for (const k of ['brandName', 'referenceAsin', 'gtinExempt', 'packageDimensions', 'itemDimensions']) {
    if (attributes[k] == null && p[k] != null) attributes[k] = structuredClone(p[k]);
  }
  for (const ins of fieldInstructions) {
    const k = ins.key;
    if (k === 'batteriesRequired') {
      if (/^(yes|no|是|否)$/i.test(ins.value)) attributes[k] = /^(yes|是)$/i.test(ins.value);
    } else if (k === 'fabric') attributes.fabricType = ins.value;
    else if (k === 'unitCount') {
      attributes.unitCount = Number(ins.value);
      attributes.unitCountType = ins.unitValue;
    } else if (Object.hasOwn(LABELS, k) && !sizeParts.includes(k) && !['color', 'colorMap'].includes(k)) {
      attributes[k] = ins.value;
    }
  }
  if (legacy) {
    attributes.fixedColor = active.has('color') || !rawColor ? null : {
      ...obj(color), cnColor: str(color?.cnColor) || rawColor,
      enColor: derived.color, colorMap: str(read('colorMap')) || derived.colorMap
    };
    attributes.fixedSizeInfo = active.has('size') || !(rawSize || cupMode) ? null : {
      ...obj(info), mode: cupMode ? 'BRA_BAND_CUP' : 'ALPHA',
      sizeSystem: derived.sizeSystem, sizeClass: derived.sizeClass, gender,
      ageRange: str(read('ageRange', 'age_range', 'ageRangeDescription')) || rules.defaultAgeRange || 'Adult',
      bodyType: derived.bodyType,
      ...(cupMode ? { bandSize: str(read('bandSize') || derived.bandSize), cupSize: str(read('cupSize') || derived.cupSize) }
        : { heightType: derived.heightType, sizeValue: derived.size }),
      displaySize: str(info?.displaySize) || (cupMode
        ? str(read('bandSize') || derived.bandSize) + str(read('cupSize') || derived.cupSize) : rawSize)
    };
  }

  // 仅提供原记录的局部更新值，调用方决定是否在事务内采用。
  const sourceStylePatch = input.extra_facts_json != null && input.attributes_json == null && input.attributes == null
    ? { sub_category_id: bp.id, extra_facts_json: JSON.stringify(extraFacts) } : null;
  const storeTaskPatch = input.attributes_json != null
    ? { sub_category_id: bp.id, variation_theme: variationTheme,
        size_mode: sizeMode, attributes_json: JSON.stringify(attributes) } : null;
  return {
    titlePolicy: { ...bp.titlePolicy }, variationPlan, seesawFixedFields, missingRequiredFields, fieldInstructions,
    subCategoryId: bp.id, variationTheme, sizeMode, attributes, extraFacts,
    variants: structuredClone(rows), sourceStylePatch, storeTaskPatch
  };
}

// 顺序、星号、列名和样式与旧版 STANDARD_FACTORY_HEADERS 保持一致。
const LEGACY_COLUMNS = [
  ['styleNo', '*款号(必填)', 2],
  ['cnName', '中文品名(选填)', 1],
  ['subCategory', '细分品类(选填)', 1],
  ['referenceAsin', '竞品ASIN(推荐)', 3],
  ['variationMode', '变体模式(选填)', 1],
  ['colors', '*颜色(必填)', 2],
  ['sizes', '*尺码(必填)', 2],
  ['priceUsd', '*美金售价(必填)', 2],
  ['variantTitle', '变体标题(选填)', 1],
  ['gtinExempt', '免UPC(选填)', 1],
  ['upcCode', 'UPC条码(选填)', 1],
  ['fabric', '*面料成分(必填)', 2],
  ['styleName', '*风格(必填)', 2],
  ['itemStyle', '*商品款式(必填)', 2],
  ['specialSize', '*特殊尺寸(必填)', 2],
  ['unitCount', '*单位计数(必填)', 2],
  ['closureType', '*扣合類型(必填)', 2],
  ['strapType', '*肩带类型(必填)', 2],
  ['underwireType', '*内衣类型(必填)', 2],
  ['backStyle', '*背部样式(必填)', 2],
  ['braDesign', '*胸罩设计(必填)', 2],
  ['riseStyle', '*腰型(内裤必填)', 2],
  ['pkgLength', '包装长(cm,选填)', 1],
  ['pkgWidth', '包装宽(cm,选填)', 1],
  ['pkgHeight', '包装高(cm,选填)', 1],
  ['pkgWeight', '包装重量(kg,选填)', 1],
  ['enTitle', '*英文标题(必填)', 2],
  ['enHighlights', '商品亮点(推荐)', 3],
  ['enBullet1', '*要点1(必填)', 2],
  ['enBullet2', '要点2(推荐)', 3],
  ['enBullet3', '要点3(推荐)', 3],
  ['enBullet4', '要点4(推荐)', 3],
  ['enBullet5', '要点5(推荐)', 3],
  ['enDescription', '*产品描述(必填)', 2],
  ['enSearchTerms', '后台搜索词(推荐)', 3],
  ['imageDir', '图片目录(选填)', 1]
];

function buildBlueprintExcelTemplateSpec(blueprint, { legacy36 = false } = {}) {
  const b = obj(blueprint);
  if (!Array.isArray(b.perProductRequiredFields)) throw new TypeError('无效的类目蓝图');
  const apparel = b.isBuiltin && b.domainType === 'APPAREL';
  if (legacy36 && !apparel) throw new RangeError('36 列旧模板仅适用于原内衣预设');
  const sheetName = legacy36 ? '工厂内衣参数样表' :
    ('工厂参数-' + (str(b.label) || str(b.id))).replace(/[\\/?*:[\]']/g, '_').slice(0, 31);
  const columns = legacy36 ? LEGACY_COLUMNS.slice() : LEGACY_COLUMNS.slice(0, 4);
  if (!legacy36) {
    if (apparel) columns.push(...LEGACY_COLUMNS.slice(4, 7));
    else {
      // 老版 mapColumns 把“变体模式”和“变体主题”映射到同一个键，不能同时放两列。
      columns.push(['variationTheme', '变体主题', 1]);
      const reserved = new Set([...LEGACY_COLUMNS.map(c => c[0]), ...b.perProductRequiredFields.map(f => f.key),
        'variationTheme', 'customAttributes']);
      for (const t of arr(b.variationThemes)) {
        if (!t.enabled || !b.supportsVariations) continue;
        for (const a of t.axes) {
          if (reserved.has(a.key)) continue;
          reserved.add(a.key);
          columns.push([a.key, a.label, 1]);
        }
      }
      columns.push(['customAttributes', '补充属性(JSON)', 1]);
    }
    columns.push(...LEGACY_COLUMNS.slice(7, 11),
      ...LEGACY_COLUMNS.slice(22).filter(([key]) => key !== 'enHighlights' || b.titlePolicy.hasHighlights));
    for (const f of b.perProductRequiredFields) {
      const old = apparel && LEGACY_COLUMNS.slice(11, 22).find(c => c[0] === f.key);
      columns.push(old || [f.key, '*' + f.labelZh + '(必填)', 2]);
    }
  }
  if (new Set(columns.map(c => c[0])).size !== columns.length) throw new Error('模板列键重复，请核对类目字段');
  const guideSheet = {
    name: '填写说明', headers: ['字段', '字段键', '类型', '填写说明', '扫描选项'], headerStyles: [1, 1, 1, 3, 1],
    rows: [
      ['英文标题', 'enTitle', 'text', '最多 ' + b.titlePolicy.maxChars + ' 字符', ''],
      apparel ? ['变体模式', 'variationMode', 'dropdown', '单轴时在另一列填写固定值', '无变体 | 仅颜色 | 仅尺码 | 颜色+尺码'] :
        ['变体主题', 'variationTheme', 'dropdown', '选择已启用的主题',
          arr(b.variationThemes).filter(t => t.enabled && (!t.axes.length || b.supportsVariations)).map(t => t.label).join(' | ')],
      apparel ? ['颜色与尺码', 'colors / sizes', 'text', '每个子体一行，同款号可重复', ''] :
        ['补充属性', 'customAttributes', 'JSON', '按字段键填写补充规格，已选变体轴无需重复填写', '']
    ]
  };
  const documented = new Set();
  for (const t of arr(b.variationThemes)) for (const a of arr(t.axes)) {
    if (!t.enabled || !a.options?.length || documented.has(a.key)) continue;
    documented.add(a.key);
    guideSheet.rows.push([a.label, a.key, a.drawerMode, '变体轴选项', a.options.join(' | ')]);
  }
  for (const group of ['perProductRequiredFields', 'axisFields', 'fixedDefaults', 'optionalFields']) {
    for (const f of arr(b[group])) {
      const note = group === 'axisFields' ? '变体轴 ' + f.axisFieldKey + (f.required ? '，未选时必填' : '，选填')
        : group === 'fixedDefaults' ? '默认 ' + f.value : f.required ? (f.defaultValue != null ? '必填（默认 ' + f.defaultValue + '）' : '必填') : '选填';
      const list = f.controlType === 'number_with_unit' ? f.unitOptions : f.options;
      const unit = f.controlType === 'number_with_unit' ? '，数值 + 单位，默认单位 ' + (f.defaultUnit || '需填写') : '';
      const choice = ['dropdown', 'number_with_unit'].includes(f.controlType);
      guideSheet.rows.push([f.labelZh, f.key, f.controlType, note + unit,
        arr(list).join(' | ') || (choice ? '尚未采集选项' : '')]);
    }
  }
  return {
    sheetName, headers: columns.map(([, label]) => label),
    headerStyles: columns.map(([, , style = 1]) => style), columnKeys: columns.map(([key]) => key), guideSheet
  };
}

module.exports = {
  CONTROL_TYPES, DRAWER_MODES, DEFAULT_HELP_TEXT,
  buildBuiltinBlueprints, resolveCategoryBlueprint, compileScannedSchemaToBlueprint, normalizeBlueprint,
  resolveProductExecutionPlan, buildBlueprintExcelTemplateSpec, sanitizeBlueprintScanUrl,
  matchDefaultVariationTheme, inferVariationThemeFromCopiedHints, sanitizeHelpText, cleanItemTypeKeyword
};
