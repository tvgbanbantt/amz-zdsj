'use strict';

/**
 * 工厂中文基础参数 Excel 弹性解析器 + 双目录约定多店本地图片自动挂载引擎
 *
 * 兼容特性：
 * 1. 同时支持「单行汇总表」（1 行 = 1 个父款，颜色/尺码以逗号或斜杠分隔）与「多行子体明细表」（多行同款号，每行不同颜色/尺码/对应美金价）；
 * 2. 严格保留表格中人工定死的美金最终售价（支持全款统一价与按子体尺码/颜色独立定价），绝不自动改价；
 * 3. 同时支持两种美工图片目录结构：
 *    - 模式 A: <图片根目录>/<款号>/<店名或套号>/<颜色>/1..7.jpg
 *    - 模式 B: <图片根目录>/<店名或套号>/<款号>/<颜色>/1..7.jpg
 *    - 兜底 C: <图片根目录>/<款号>/<颜色>/1..7.jpg（未分店通用目录，自动附加多店共用原图提醒）
 */
const fs = require('node:fs');
const path = require('node:path');
const { parseSpreadsheetBuffer, buildXlsxBuffer } = require('./spreadsheet.cjs');
const { buildBuiltinBlueprints, resolveCategoryBlueprint, resolveProductExecutionPlan, buildBlueprintExcelTemplateSpec } = require('./category-blueprint.cjs');
const { inspectImageFile } = require('./image-sanitizer.cjs');

const COLUMN_RULES = [
  { key: 'styleNo', label: '款号', patterns: [/^(工厂)?款号$/i, /^货号$/i, /^产品编号$/i, /^款编$/i, /^style\s*(no\.?|id|code|num|number)$/i, /^parent\s*sku$/i] },
  { key: 'enTitle', label: '英文标题', patterns: [/^英文(商品|产品)?(标题|名称|品名)$/i, /^(商品|产品)?(标题|名称)\s*[\(（]?英/i, /^item\s*name$/i, /^english\s*title$/i, /^product\s*title$/i, /^title$/i] },
  { key: 'cnName', label: '中文品名', patterns: [/^(中文)?品名$/i, /^商品名称$/i, /^产品名称$/i, /^款式名称$/i, /^标题$/i, /^名称$/i] },
  { key: 'subCategory', label: '细分品类', patterns: [/^(细分)?(内衣)?(子)?(类目|品类)$/i, /^款式类型$/i, /^分类$/i, /^category$/i] },
  { key: 'colors', label: '颜色', patterns: [/^颜色(列表)?$/i, /^色系$/i, /^花色$/i, /^color(s)?$/i] },
  { key: 'sizes', label: '尺码', patterns: [/^尺码(列表)?$/i, /^尺寸$/i, /^规格$/i, /^码数$/i, /^size(s)?$/i] },
  { key: 'priceUsd', label: '美金售价', patterns: [/美金/i, /美元/i, /\busd\b/i, /^(最终)?售价$/i, /^销售价$/i, /^价格$/i, /^price$/i] },
  { key: 'fabric', label: '面料成分', patterns: [/面料/i, /材质/i, /成分/i, /fabric/i, /material/i] },
  { key: 'care', label: '洗涤方式', patterns: [/洗涤/i, /洗护/i, /保养/i, /care/i] },
  { key: 'underwire', label: '内衣类型/钢圈', patterns: [/钢圈/i, /内衣类型/i, /underwire/i] },
  { key: 'closure', label: '扣合類型/闭合', patterns: [/闭合/i, /扣合/i, /排扣/i, /搭扣/i, /扣型/i, /开扣/i, /closure/i] },
  { key: 'strap', label: '肩带类型', patterns: [/肩带/i, /strap/i] },
  { key: 'rise', label: '腰型', patterns: [/腰型/i, /高低腰/i, /rise/i] },
  { key: 'styleName', label: '风格', patterns: [/^(产品|商品|服装|款式)?风格$/i, /^样式$/i, /^product\s*style$/i, /^style(\s*name)?$/i] },
  { key: 'itemStyle', label: '商品款式', patterns: [/^(商品|产品|内衣|文胸|内裤)?款式$/i, /^(bra|item|panty|apparel|underwear)\s*style$/i] },
  { key: 'specialSize', label: '特殊尺寸', patterns: [/特殊尺寸/i, /特殊尺码/i, /special\s*size/i] },
  { key: 'unitCount', label: '单位计数', patterns: [/单位(计数|数量)/i, /unit\s*count/i] },
  { key: 'backStyle', label: '背部样式', patterns: [/背部(样式|款式|类型)?/i, /后背(样式|款式)?/i, /back\s*style/i] },
  { key: 'braDesign', label: '胸罩设计', patterns: [/胸罩设计/i, /文胸设计/i, /bra\s*design/i] },
  { key: 'gender', label: '适用性别', patterns: [/性别/i, /人群/i, /gender/i, /department/i] },
  { key: 'referenceAsin', label: '竞品ASIN', patterns: [/^(竞品|参考|对标|复制|模板|来源)?\s*asin$/i, /^reference\s*asin$/i, /^copy\s*asin$/i] },
  { key: 'hasVariations', label: '变体模式', patterns: [/^(有无|是否)?变体(模式|类型|主题)?$/i, /^has\s*variations?$/i, /^variation\s*(mode|theme)$/i] },
  { key: 'variantTitle', label: '变体标题', patterns: [/^(变体|子体)(商品|产品)?(标题|名称)$/i, /^(child|variant)\s*title$/i] },
  { key: 'gtinExempt', label: '免UPC', patterns: [/^免\s*(upc|gtin|条码|商品编码)$/i, /^gtin\s*exempt$/i, /^no\s*product\s*id$/i] },
  { key: 'upcCode', label: 'UPC条码', patterns: [/^(upc|ean|gtin)(条码|码|编码)?$/i, /^外部产品\s*id$/i, /^external\s*product\s*id$/i, /^barcode$/i] },
  { key: 'imageDir', label: '图片目录', patterns: [/^(本地)?(产品|商品)?图片(目录|路径|文件夹)$/i, /^图库(目录|路径)$/i, /^image\s*(dir|path|folder)$/i] },
  { key: 'pkgLength', label: '包装长(cm)', patterns: [/^(商品)?包装长(度)?(\s*[\(（].*[\)）])?$/i, /^package\s*length/i] },
  { key: 'pkgWidth', label: '包装宽(cm)', patterns: [/^(商品)?包装宽(度)?(\s*[\(（].*[\)）])?$/i, /^package\s*width/i] },
  { key: 'pkgHeight', label: '包装高(cm)', patterns: [/^(商品)?包装高(度)?(\s*[\(（].*[\)）])?$/i, /^package\s*height/i] },
  { key: 'pkgWeight', label: '包装重量(kg)', patterns: [/^(商品)?包装重(量)?(\s*[\(（].*[\)）])?$/i, /^(单件)?毛重(\s*[\(（].*[\)）])?$/i, /^重量(\s*[\(（].*[\)）])?$/i, /^package\s*weight/i, /^weight/i] },
  { key: 'enHighlights', label: '商品亮点', patterns: [/^(英文)?(商品|产品)?亮点$/i, /^(product\s*)?highlights?$/i] },
  { key: 'enBullet1', label: '要点1', patterns: [/^(英文)?(要点|五点|卖点|特性|bullet(\s*point)?)\s*1$/i] },
  { key: 'enBullet2', label: '要点2', patterns: [/^(英文)?(要点|五点|卖点|特性|bullet(\s*point)?)\s*2$/i] },
  { key: 'enBullet3', label: '要点3', patterns: [/^(英文)?(要点|五点|卖点|特性|bullet(\s*point)?)\s*3$/i] },
  { key: 'enBullet4', label: '要点4', patterns: [/^(英文)?(要点|五点|卖点|特性|bullet(\s*point)?)\s*4$/i] },
  { key: 'enBullet5', label: '要点5', patterns: [/^(英文)?(要点|五点|卖点|特性|bullet(\s*point)?)\s*5$/i] },
  { key: 'enBullet6', label: '要点6', patterns: [/^(英文)?(要点|五点|卖点|特性|bullet(\s*point)?)\s*6$/i] },
  { key: 'enBulletsAll', label: '五点描述', patterns: [/^(英文)?(五点描述|五点|要点列表)$/i, /^bullet\s*points?$/i] },
  { key: 'enDescription', label: '产品描述', patterns: [/^(英文)?(产品|商品)?描述$/i, /^(product\s*)?description$/i] },
  { key: 'enSearchTerms', label: '后台搜索词', patterns: [/^(后台)?搜索(词|关键字|关键词)$/i, /^通用关键词$/i, /^(generic\s*)?keywords?$/i, /^search\s*terms?$/i] },
  { key: 'sellingPoints', label: '款式卖点/细节', patterns: [/卖点/i, /细节/i, /描述/i, /特点/i, /版型/i, /备注/i, /说明/i] }
];

const IMG_EXT_RE = /\.(jpe?g|png|webp)$/i;

function normStr(v) {
  return String(v ?? '').replace(/\uFEFF/g, '').replace(/\s+/g, ' ').trim();
}

function normalizeAsin(raw) {
  const s = normStr(raw);
  if (!s) return { asin: '', valid: true };
  const dpMatch = /(?:\/dp\/|\/gp\/product\/|[?&]asin=)([A-Z0-9]{10})(?=[/?&#\s]|$)/i.exec(s);
  if (dpMatch) {
    return { asin: dpMatch[1].toUpperCase(), valid: true };
  }
  const plainMatch = /^(?:ASIN[:：\s]*)?([A-Z0-9]{10})$/i.exec(s);
  if (plainMatch) {
    return { asin: plainMatch[1].toUpperCase(), valid: true };
  }
  return { asin: '', valid: false };
}

function splitListValues(raw) {
  return normStr(raw)
    .split(/[,，、/／;；|\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function splitColorValues(raw) {
  // 颜色允许中间带空格（如 "酒红 / 浅粉, 藏青"），仅按常见分隔符切分
  return normStr(raw)
    .split(/[,，、/／;；|]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function parseUsdPrice(raw) {
  const s = normStr(raw).replace(/^(US\$|\$|USD)/i, '').replace(/,/g, '').trim();
  const m = /(\d+(?:\.\d+)?)/.exec(s);
  if (!m) return 0;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? Number(n.toFixed(2)) : 0;
}

function parseDimensionCm(rawVal, headerText = '') {
  const s = normStr(rawVal);
  if (!s) return 0;
  const m = /(\d+(?:\.\d+)?)/.exec(s);
  if (!m) return 0;
  let val = Number(m[1]);
  if (!Number.isFinite(val) || val <= 0) return 0;
  const unitHint = `${s} ${headerText}`.toLowerCase();
  if (/mm|毫米/.test(unitHint)) {
    val /= 10;
  } else if (/(?<![a-z])in\b|inch|英寸/.test(unitHint)) {
    val *= 2.54;
  }
  return Number(val.toFixed(2));
}

function parseWeightKg(rawVal, headerText = '') {
  const s = normStr(rawVal);
  if (!s) return 0;
  const m = /(\d+(?:\.\d+)?)/.exec(s);
  if (!m) return 0;
  let val = Number(m[1]);
  if (!Number.isFinite(val) || val <= 0) return 0;
  const cellLower = s.toLowerCase();
  const hdrLower = String(headerText || '').toLowerCase();
  const unitSource = /(kg|千克|公斤|gram|克|(?<![a-z])g\b|\blb|\boz|磅|盎司)/i.test(cellLower) ? cellLower : hdrLower;
  if (/kg|千克|公斤/.test(unitSource)) {
    // keep kg
  } else if (/gram|克|(?<![a-z])g\b/.test(unitSource)) {
    val /= 1000;
  } else if (/\blb|磅/.test(unitSource)) {
    val *= 0.453592;
  } else if (/\boz|盎司/.test(unitSource)) {
    val *= 0.0283495;
  }
  return Number(val.toFixed(3));
}

function parseBoolOptional(raw) {
  const s = normStr(raw).toLowerCase();
  if (!s) return null;
  if (/^(?:是|有|免|免\s*upc|免码|有变体|true|1|yes|y|exempt)$/i.test(s)) return true;
  if (/^(?:否|无|无变体|不免|单品|不豁免|false|0|no|n)$/i.test(s)) return false;
  return null;
}

function parseVariationMode(raw) {
  const s = normStr(raw).toLowerCase();
  if (!s) return null;
  if (/^(?:无变体|无|否|单品|none|false|0|no|n)$/i.test(s)) return 'NONE';
  if (/^(?:仅颜色|颜色变体|纯颜色|单颜色|只变颜色|color[\s_-]*only|color[\s_-]*name|color)$/i.test(s)) return 'COLOR_ONLY';
  if (/^(?:仅尺码|仅尺寸|尺码变体|尺寸变体|纯尺码|单尺码|只变尺码|size[\s_-]*only|size[\s_-]*name|size)$/i.test(s)) return 'SIZE_ONLY';
  if (/^(?:颜色[\s+＋/／&]*尺码|尺码[\s+＋/／&]*颜色|双变体|color[\s/_+-]*size|color_name\/size_name)$/i.test(s)) return 'COLOR_SIZE';
  if (/^(?:有变体|有|是|true|1|yes|y)$/i.test(s)) return 'AUTO';
  return null;
}

function parseUnitCount(rawVal) {
  const s = normStr(rawVal);
  if (!s) return { unitCount: 0, unitCountType: '' };
  const m = /(\d+(?:\.\d+)?)/.exec(s);
  if (!m) return { unitCount: 0, unitCountType: '' };
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return { unitCount: 0, unitCountType: '' };
  let unitCountType = 'Count';
  if (/fl\.?\s*oz|fluid/i.test(s)) unitCountType = 'Fl Oz';
  else if (/ounce|\boz\b/i.test(s)) unitCountType = 'Ounce';
  else if (/gram|\bg\b/i.test(s)) unitCountType = 'Gram';
  return { unitCount: n, unitCountType };
}

function detectSubCategoryId(rawText, cnName = '', categoryProfile = 'womens_panties', blueprints = [], defaultSubCat = 'womens_panties') {
  if (typeof categoryProfile === 'string') defaultSubCat = categoryProfile;
  else {
    const candidates = allImportBlueprints({ categoryProfile, blueprints });
    const norm = x => normStr(x).toLowerCase();
    const names = bp => [bp.id, bp.label, bp.cnName, bp.enName, bp.productType].filter(Boolean).map(norm);
    const exact = candidates.find(bp => names(bp).includes(norm(rawText)));
    if (exact) return exact.id;
    const match = candidates.find(bp => names(bp).some(n => n.length >= 3 && (norm(rawText).includes(n) || norm(cnName).includes(n))));
    if (match) return match.id;
  }
  const combined = `${rawText} ${cnName}`.toLowerCase();
  if (/打底裤|瑜伽裤|运动裤|紧身裤|legging/.test(combined)) return 'active_leggings';
  if (/运动文胸|运动内衣|瑜伽文胸|sports\s*bra/.test(combined)) return 'sports_bras';
  if (/束腿|塑身|收腹|连体|美体|thigh\s*slimmer|shapewear|bodysuit/.test(combined)) return 'shapewear_thigh_slimmers';
  if (/文胸|胸罩|内衣套装|聚拢|抹胸|\bbra\b/.test(combined)) return 'everyday_bras';
  if (/内裤|三角裤|平角裤|丁字裤|无痕裤|panty|panties|brief|bikini|thong|g-string/.test(combined)) return 'womens_panties';
  return defaultSubCat || 'womens_panties';
}

function normalizeFabricText(rawFabric, categoryProfile) {
  let text = normStr(rawFabric);
  if (!text) return '85% Nylon, 15% Spandex';

  // 将 "锦纶85% 氨纶15%" 翻转为标准 "85% Nylon, 15% Spandex"
  const dict = categoryProfile?.fabricNormalization || {};
  const pairs = [];
  const cnPctAfterRe = /([\u4e00-\u9fa5A-Za-z]+)\s*(\d{1,3}(?:\.\d+)?)\s*%/g;
  const pctBeforeRe = /(\d{1,3}(?:\.\d+)?)\s*%\s*([\u4e00-\u9fa5A-Za-z]+)/g;

  const mapFiber = (f) => {
    const clean = f.trim();
    if (dict[clean]) return dict[clean];
    for (const [cn, en] of Object.entries(dict)) {
      if (clean.includes(cn)) return en;
    }
    if (/bamboo/i.test(clean)) return 'Viscose'; // FTC 竹纤维强制合规转换
    if (/lycra/i.test(clean)) return 'Spandex';  // 规避 Lycra 商标侵权
    return clean;
  };

  let m;
  while ((m = pctBeforeRe.exec(text))) {
    pairs.push(`${m[1]}% ${mapFiber(m[2])}`);
  }
  if (!pairs.length) {
    while ((m = cnPctAfterRe.exec(text))) {
      pairs.push(`${m[2]}% ${mapFiber(m[1])}`);
    }
  }
  if (pairs.length) {
    return pairs.join(', ');
  }

  // 无百分比纯中文材质词兜底
  for (const [cn, en] of Object.entries(dict)) {
    if (text.includes(cn)) {
      return en === 'Cotton' ? '95% Cotton, 5% Spandex' : `85% ${en}, 15% Spandex`;
    }
  }
  if (/bamboo/i.test(text)) return '95% Viscose, 5% Spandex';
  return text.replace(/lycra/gi, 'Spandex');
}

function mapSimpleAttribute(rawVal, dictObj, fallback = '') {
  const s = normStr(rawVal);
  if (!s) return fallback;
  const entries = Object.entries(dictObj || {});
  if (dictObj?.[s]) return dictObj[s];
  const lower = s.toLowerCase();
  for (const [k, v] of entries) {
    if (k.toLowerCase() === lower) return v;
  }
  const sortedEntries = entries.sort((a, b) => b[0].length - a[0].length);
  for (const [k, v] of sortedEntries) {
    if (!/^[A-Za-z0-9\s\-&'/]+$/.test(k) && s.includes(k)) return v;
  }
  return /^[A-Za-z0-9\s\-&'/]+$/.test(s) ? s : fallback;
}

function stripHeaderAnnotations(h) {
  return normStr(h)
    .replace(/^[\*＊★•\s]+/, '')
    .replace(/[\s]*[\(（]\s*(?:(?:亚马逊|文胸|内裤)?必填|选填|推荐|建议填?|非必填|可留空|required|optional)\s*[\)）][\s]*$/gi, '')
    .replace(/[\(（]([^()（）]*?)[,，/／\s]+(?:(?:亚马逊|文胸|内裤)?必填|选填|推荐|建议填?|非必填|可留空|required|optional)[\)）]/gi, '($1)')
    .replace(/[\(（](?:(?:亚马逊|文胸|内裤)?必填|选填|推荐|建议填?|非必填|可留空|required|optional)[,，/／\s]+([^()（）]*?)[\)）]/gi, '($1)')
    .replace(/[\*＊★\s]+$/, '')
    .trim();
}

function mapColumns(headerRow, customAliases = {}) {
  const colIdx = {};
  const headers = (headerRow || []).map(normStr);
  headers.forEach((h, idx) => {
    if (!h) return;
    const cleanH = stripHeaderAnnotations(h);
    // 客户自定义表头映射最高优先（同时兼容带标记与不带标记表头）
    for (const [fieldKey, aliasHeader] of Object.entries(customAliases || {})) {
      const aliasClean = stripHeaderAnnotations(aliasHeader);
      if (aliasHeader && (
        normStr(aliasHeader).toLowerCase() === h.toLowerCase() ||
        (aliasClean && aliasClean.toLowerCase() === cleanH.toLowerCase())
      )) {
        colIdx[fieldKey] = idx;
      }
    }
    for (const rule of COLUMN_RULES) {
      if (colIdx[rule.key] !== undefined) continue;
      if (rule.patterns.some((re) => re.test(cleanH) || re.test(h))) {
        colIdx[rule.key] = idx;
        break;
      }
    }
  });
  return { colIdx, headers };
}

function parseFactorySpreadsheet(bufferOrString, options = {}) {
  const { fileName = '', categoryProfile, defaultSubCategoryId = 'womens_panties', customAliases = {} } = options;
  const parsed = parseSpreadsheetBuffer(bufferOrString, fileName);
  const rows = parsed.primaryRows || [];
  if (rows.length < 2) {
    throw new Error('导入表格为空或仅有表头，未检测到有效商品行');
  }

  let headerRowIdx = 0;
  let mapping = mapColumns(rows[0], customAliases);
  for (let i = 0; i < Math.min(5, rows.length); i++) {
    const candidate = mapColumns(rows[i], customAliases);
    if (candidate.colIdx.styleNo !== undefined) {
      headerRowIdx = i;
      mapping = candidate;
      break;
    }
  }

  if (mapping.colIdx.styleNo === undefined) {
    throw new Error(`未能识别「款号/货号」列（当前首行表头：${mapping.headers.filter(Boolean).join(' | ')}）`);
  }

  const ci = mapping.colIdx;
  const cell = (r, key) => (ci[key] !== undefined ? normStr(r[ci[key]]) : '');
  const cellRaw = (r, key) => (ci[key] !== undefined ? String(r[ci[key]] ?? '').replace(/\uFEFF/g, '').trim() : '');
  const colHeader = (key) => (ci[key] !== undefined ? mapping.headers[ci[key]] || '' : '');

  const grouped = new Map();
  const warnings = [];

  for (let i = headerRowIdx + 1; i < rows.length; i++) {
    const r = rows[i] || [];
    const styleNo = cell(r, 'styleNo');
    if (!styleNo || /^(合计|总计|示例|说明|total)$/i.test(styleNo)) continue;

    let item = grouped.get(styleNo);
    if (!item) {
      const directTitle = cell(r, 'enTitle');
      const cnName = cell(r, 'cnName') || directTitle || styleNo;
      const subCatRaw = cell(r, 'subCategory');
      const fabricRaw = cell(r, 'fabric');
      const careRaw = cell(r, 'care');
      const unitParsed = parseUnitCount(cell(r, 'unitCount'));
      item = {
        styleNo,
        cnName,
        subCategoryId: options.forcedBlueprintId || detectSubCategoryId(subCatRaw, cnName, categoryProfile || {}, allImportBlueprints(options), defaultSubCategoryId),
        fabricRaw,
        fabricNormalized: fabricRaw ? normalizeFabricText(fabricRaw, categoryProfile) : '',
        careRaw,
        careNormalized: mapSimpleAttribute(careRaw, categoryProfile?.attributeTranslations?.careInstructions, 'Hand Wash Only'),
        underwireType: mapSimpleAttribute(cell(r, 'underwire'), categoryProfile?.attributeTranslations?.underwireType, ''),
        closureType: mapSimpleAttribute(cell(r, 'closure'), categoryProfile?.attributeTranslations?.closureType, ''),
        strapType: mapSimpleAttribute(cell(r, 'strap'), categoryProfile?.attributeTranslations?.strapType, ''),
        riseStyle: mapSimpleAttribute(cell(r, 'rise'), categoryProfile?.attributeTranslations?.riseStyle, ''),
        styleName: mapSimpleAttribute(cell(r, 'styleName'), categoryProfile?.attributeTranslations?.styleName, ''),
        itemStyle: mapSimpleAttribute(cell(r, 'itemStyle'), categoryProfile?.attributeTranslations?.itemStyle, ''),
        specialSize: mapSimpleAttribute(cell(r, 'specialSize'), categoryProfile?.attributeTranslations?.specialSize, ''),
        unitCount: unitParsed.unitCount,
        unitCountType: unitParsed.unitCountType,
        backStyle: mapSimpleAttribute(cell(r, 'backStyle'), categoryProfile?.attributeTranslations?.backStyle, ''),
        braDesign: mapSimpleAttribute(cell(r, 'braDesign'), categoryProfile?.attributeTranslations?.braDesign, ''),
        gender: /男|men|male/i.test(cell(r, 'gender') + cnName) ? 'Male' : 'Female',
        ageRange: 'Adult',
        referenceAsin: '',
        imageDir: '',
        sellingPointsCn: cell(r, 'sellingPoints'),
        enTitle: directTitle,
        enHighlights: cell(r, 'enHighlights'),
        enBullets: [],
        enDescription: cell(r, 'enDescription'),
        enSearchTerms: cell(r, 'enSearchTerms'),
        pkgLengthCm: parseDimensionCm(cell(r, 'pkgLength'), colHeader('pkgLength')),
        pkgWidthCm: parseDimensionCm(cell(r, 'pkgWidth'), colHeader('pkgWidth')),
        pkgHeightCm: parseDimensionCm(cell(r, 'pkgHeight'), colHeader('pkgHeight')),
        pkgWeightKg: parseWeightKg(cell(r, 'pkgWeight'), colHeader('pkgWeight')),
        colorsSet: new Set(),
        sizesSet: new Set(),
        variationMode: null,
        hasVariations: null,
        gtinExempt: null,
        pairMap: new Map(),
        priceMap: {}, // "${color}::${size}" or "*::${size}" or "*::*" -> usd
        basePriceUsd: 0
      };
      const rowBullets = [
        cell(r, 'enBullet1'),
        cell(r, 'enBullet2'),
        cell(r, 'enBullet3'),
        cell(r, 'enBullet4'),
        cell(r, 'enBullet5'),
        cell(r, 'enBullet6')
      ].filter(Boolean);
      if (rowBullets.length) {
        item.enBullets = rowBullets.slice(0, 6);
      } else {
        const mergedBullets = cellRaw(r, 'enBulletsAll');
        if (mergedBullets) {
          item.enBullets = mergedBullets
            .split(/\r?\n|\|/)
            .map((x) => normStr(x))
            .filter(Boolean)
            .slice(0, 6);
        }
      }
      grouped.set(styleNo, item);
    } else {
      if (!item.enTitle) item.enTitle = cell(r, 'enTitle');
      if (!item.enHighlights) item.enHighlights = cell(r, 'enHighlights');
      if (!item.enDescription) item.enDescription = cell(r, 'enDescription');
      if (!item.enSearchTerms) item.enSearchTerms = cell(r, 'enSearchTerms');
      if (!item.styleName) item.styleName = mapSimpleAttribute(cell(r, 'styleName'), categoryProfile?.attributeTranslations?.styleName, '');
      if (!item.itemStyle) item.itemStyle = mapSimpleAttribute(cell(r, 'itemStyle'), categoryProfile?.attributeTranslations?.itemStyle, '');
      if (!item.specialSize) item.specialSize = mapSimpleAttribute(cell(r, 'specialSize'), categoryProfile?.attributeTranslations?.specialSize, '');
      if (!item.unitCount) {
        const u = parseUnitCount(cell(r, 'unitCount'));
        if (u.unitCount) {
          item.unitCount = u.unitCount;
          item.unitCountType = u.unitCountType;
        }
      }
      if (!item.backStyle) item.backStyle = mapSimpleAttribute(cell(r, 'backStyle'), categoryProfile?.attributeTranslations?.backStyle, '');
      if (!item.braDesign) item.braDesign = mapSimpleAttribute(cell(r, 'braDesign'), categoryProfile?.attributeTranslations?.braDesign, '');
      if (!item.pkgLengthCm) item.pkgLengthCm = parseDimensionCm(cell(r, 'pkgLength'), colHeader('pkgLength'));
      if (!item.pkgWidthCm) item.pkgWidthCm = parseDimensionCm(cell(r, 'pkgWidth'), colHeader('pkgWidth'));
      if (!item.pkgHeightCm) item.pkgHeightCm = parseDimensionCm(cell(r, 'pkgHeight'), colHeader('pkgHeight'));
      if (!item.pkgWeightKg) item.pkgWeightKg = parseWeightKg(cell(r, 'pkgWeight'), colHeader('pkgWeight'));
    }

    const rawRefAsin = cell(r, 'referenceAsin');
    if (rawRefAsin && !item.referenceAsin) {
      const asinRes = normalizeAsin(rawRefAsin);
      if (asinRes.valid) {
        item.referenceAsin = asinRes.asin;
      } else {
        warnings.push(`款号 [${styleNo}] 的竞品ASIN格式无效 ("${rawRefAsin}")，需为 10 位 ASIN 或包含 /dp/ASIN 的亚马逊链接`);
      }
    }

    const rowImgDir = cell(r, 'imageDir');
    if (rowImgDir && !item.imageDir) {
      item.imageDir = rowImgDir;
    }

    const rowColors = splitColorValues(cell(r, 'colors'));
    const rowSizes = splitListValues(cell(r, 'sizes'));
    const rowPrice = parseUsdPrice(cell(r, 'priceUsd'));
    const rowVarMode = parseVariationMode(cell(r, 'hasVariations'));
    const rowGtinExempt = parseBoolOptional(cell(r, 'gtinExempt'));
    const rowVariantTitle = cell(r, 'variantTitle');
    const rowUpc = cell(r, 'upcCode').replace(/\s+/g, '');

    if (rowVarMode && !item.variationMode) {
      item.variationMode = rowVarMode;
      item.hasVariations = rowVarMode !== 'NONE';
    }
    if (rowGtinExempt !== null && item.gtinExempt === null) {
      item.gtinExempt = rowGtinExempt;
    }

    const effColors = rowColors.length ? rowColors : [''];
    const effSizes = rowSizes.length ? rowSizes : [''];

    if (rowPrice > 0 && !item.basePriceUsd) {
      item.basePriceUsd = rowPrice;
    }

    for (const c of effColors) {
      if (c) item.colorsSet.add(c);
      for (const s of effSizes) {
        const upSize = s ? s.toUpperCase() : '';
        if (upSize) item.sizesSet.add(upSize);
        const pKey = `${c}::${upSize}`;
        if (rowPrice > 0) {
          item.priceMap[pKey] = rowPrice;
        }
        const prevPair = item.pairMap.get(pKey) || {};
        item.pairMap.set(pKey, {
          color: c,
          size: upSize,
          priceUsd: rowPrice > 0 ? rowPrice : (prevPair.priceUsd || 0),
          variantTitle: rowVariantTitle || prevPair.variantTitle || '',
          gtinExempt: rowGtinExempt !== null ? rowGtinExempt : (prevPair.gtinExempt ?? null),
          barcode: rowGtinExempt === true ? '' : (rowUpc || prevPair.barcode || '')
        });
      }
    }
  }

  const styles = [];
  for (const item of grouped.values()) {
    const colors = [...item.colorsSet];
    const sizes = [...item.sizesSet];
    let resolvedMode = item.variationMode;
    if (!resolvedMode || resolvedMode === 'AUTO') {
      if (colors.length >= 1 && sizes.length === 0) resolvedMode = 'COLOR_ONLY';
      else if (sizes.length >= 1 && colors.length === 0) resolvedMode = 'SIZE_ONLY';
      else resolvedMode = 'COLOR_SIZE';
    }
    const fixedColor = (resolvedMode === 'SIZE_ONLY' || resolvedMode === 'NONE') ? (colors[0] || '') : '';
    const fixedSize = (resolvedMode === 'COLOR_ONLY' || resolvedMode === 'NONE') ? (sizes[0] || '') : '';
    if (item.basePriceUsd <= 0) {
      warnings.push(`款号 [${item.styleNo}] 未检测到大于 0 的美金售价，请核对价格列`);
    }
    styles.push({
      styleNo: item.styleNo,
      cnName: item.cnName,
      subCategoryId: item.subCategoryId,
      fabricRaw: item.fabricRaw,
      fabricNormalized: item.fabricNormalized,
      careRaw: item.careRaw,
      careNormalized: item.careNormalized,
      underwireType: item.underwireType,
      closureType: item.closureType,
      strapType: item.strapType,
      riseStyle: item.riseStyle,
      gender: item.gender,
      ageRange: item.ageRange,
      referenceAsin: item.referenceAsin,
      imageDir: item.imageDir,
      sellingPointsCn: item.sellingPointsCn,
      extraFacts: {
        variationMode: resolvedMode,
        hasVariations: resolvedMode !== 'NONE',
        fixedColor,
        fixedSize,
        gtinExempt: item.gtinExempt,
        explicitVariants: [...item.pairMap.values()].map((ev) => ({
          ...ev,
          priceUsd: ev.priceUsd > 0 ? ev.priceUsd : item.basePriceUsd
        })),
        styleName: item.styleName || '',
        itemStyle: item.itemStyle || '',
        specialSize: item.specialSize || '',
        unitCount: item.unitCount || 0,
        unitCountType: item.unitCountType || '',
        backStyle: item.backStyle || '',
        braDesign: item.braDesign || '',
        enTitle: item.enTitle || '',
        enHighlights: item.enHighlights || '',
        enBullets: item.enBullets || [],
        enDescription: item.enDescription || '',
        enSearchTerms: item.enSearchTerms || '',
        hasDirectCopy: Boolean(
          item.enTitle ||
          item.enHighlights ||
          (item.enBullets && item.enBullets.length) ||
          item.enDescription ||
          item.enSearchTerms
        ),
        packageDimensions: {
          lengthCm: item.pkgLengthCm || 0,
          widthCm: item.pkgWidthCm || 0,
          heightCm: item.pkgHeightCm || 0,
          weightKg: item.pkgWeightKg || 0
        }
      },
      colors,
      sizes,
      priceMap: item.priceMap,
      basePriceUsd: item.basePriceUsd
    });
  }

  applyBlueprintRows(styles, rows.slice(headerRowIdx + 1), mapping, options, warnings);
  return {
    fileName,
    detectedColumns: Object.keys(ci),
    headers: mapping.headers,
    totalStyles: styles.length,
    warnings,
    styles
  };
}

function listSubdirs(dirPath) {
  try {
    return fs.readdirSync(dirPath, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return [];
  }
}

function isMainImageName(fileName) {
  const base = path.basename(fileName, path.extname(fileName)).trim();
  return /^(0*1|main|主图|1_main|01_main)(?:[_\-\s.]|$)/i.test(base);
}

function sortImageFilesForSlots(dirPath) {
  let files = [];
  try {
    files = fs.readdirSync(dirPath, { withFileTypes: true })
      .filter((f) => f.isFile() && IMG_EXT_RE.test(f.name))
      .map((f) => f.name);
  } catch {
    return [];
  }
  if (!files.length) return [];

  files.sort((a, b) => {
    const aMain = isMainImageName(a) ? 0 : 1;
    const bMain = isMainImageName(b) ? 0 : 1;
    if (aMain !== bMain) return aMain - bMain;
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  });

  return files.slice(0, 8).map((name, idx) => {
    const fullPath = path.join(dirPath, name);
    let meta = { width: 0, height: 0, format: 'jpeg' };
    try {
      meta = inspectImageFile(fullPath);
    } catch {}
    return {
      slot: idx === 0 ? 'MAIN' : `PT0${idx}`,
      fileName: name,
      fullPath,
      width: meta.width || 0,
      height: meta.height || 0
    };
  });
}

const IMAGE_CONTAINER_SUBDIRS = ['产品图片', '商品图片', '图片', '图库', 'source-images', 'images'];

function normFolderName(name) {
  return String(name ?? '')
    .trim()
    .replace(/．/g, '.')
    .replace(/—/g, '--')
    .replace(/\s+/g, '')
    .toLowerCase();
}

function matchFolderIgnoreCase(subdirs, targetNames) {
  const cleanTargets = targetNames.map((t) => normFolderName(t)).filter(Boolean);
  for (const t of cleanTargets) {
    const exact = subdirs.find((d) => normFolderName(d) === t);
    if (exact) return exact;
  }
  for (const t of cleanTargets) {
    if (t.length < 2) continue;
    const fuzzy = subdirs.find((d) => {
      const dn = normFolderName(d);
      return dn && (dn.includes(t) || t.includes(dn));
    });
    if (fuzzy) return fuzzy;
  }
  return null;
}

function getColorMatchCandidates(cnColor, categoryProfile = null) {
  const raw = String(cnColor || '').trim();
  const out = raw ? [raw] : [];
  const dict = categoryProfile?.colorMapDictionary;
  if (dict && raw) {
    const entry = dict[raw] || Object.entries(dict).find(([k]) => raw.includes(k))?.[1];
    if (entry) {
      if (entry.colorMap) out.push(entry.colorMap);
      if (Array.isArray(entry.variants)) out.push(...entry.variants);
    }

    // 反向英文 -> 中文文件夹映射（例如填写 "Black" / "Red" / "Blue" 时匹配本地 "黑色" / "红色" / "蓝色" 目录）
    const low = raw.toLowerCase();
    const altLow = low.includes('gray')
      ? low.replace(/gray/g, 'grey')
      : (low.includes('grey') ? low.replace(/grey/g, 'gray') : '');
    let exactMatched = false;
    for (const [cnKey, dictEntry] of Object.entries(dict)) {
      const mapLow = String(dictEntry?.colorMap || '').trim().toLowerCase();
      const vars = Array.isArray(dictEntry?.variants) ? dictEntry.variants : [];
      const varsLow = vars.map((v) => String(v || '').trim().toLowerCase());
      const hitExact = (mapLow && (mapLow === low || (altLow && mapLow === altLow)))
        || varsLow.some((vl) => vl && (vl === low || (altLow && vl === altLow)));
      if (hitExact) {
        exactMatched = true;
        out.push(cnKey);
        if (dictEntry.colorMap) out.push(dictEntry.colorMap);
        out.push(...vars);
      }
    }
    if (!exactMatched) {
      for (const [cnKey, dictEntry] of Object.entries(dict)) {
        const mapLow = String(dictEntry?.colorMap || '').trim().toLowerCase();
        if (!mapLow) continue;
        const wordRe = new RegExp(`\\b${mapLow.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
        if (wordRe.test(low) || (altLow && wordRe.test(altLow))) {
          out.push(cnKey);
          if (dictEntry.colorMap) out.push(dictEntry.colorMap);
        }
      }
    }
  }
  return [...new Set(out.map((x) => String(x || '').trim()).filter(Boolean))];
}

function findStyleDirInsideStore(storePath, styleNo, cnName = '') {
  const styleTargets = [styleNo, cnName].map(normStr).filter(Boolean);
  const storeSubdirs = listSubdirs(storePath);
  for (const imgSub of IMAGE_CONTAINER_SUBDIRS) {
    const matchedSub = matchFolderIgnoreCase(storeSubdirs, [imgSub]);
    if (matchedSub) {
      const subPath = path.join(storePath, matchedSub);
      const matchedStyle = matchFolderIgnoreCase(listSubdirs(subPath), styleTargets);
      if (matchedStyle) return path.join(subPath, matchedStyle);
    }
  }
  const directStyle = matchFolderIgnoreCase(storeSubdirs, styleTargets);
  if (directStyle) return path.join(storePath, directStyle);
  return null;
}

function resolveColorRootInsideProductDir(productDir, colors = [], categoryProfile = null) {
  const dirs = listSubdirs(productDir);
  if (colors.length === 0) {
    if (sortImageFilesForSlots(productDir).length > 0) {
      return productDir;
    }
    for (const imgSub of IMAGE_CONTAINER_SUBDIRS) {
      const matchedSub = matchFolderIgnoreCase(dirs, [imgSub]);
      if (matchedSub) {
        const subPath = path.join(productDir, matchedSub);
        const subDirs = listSubdirs(subPath);
        if (sortImageFilesForSlots(subPath).length > 0 || (subDirs.length === 1 && sortImageFilesForSlots(path.join(subPath, subDirs[0])).length > 0)) {
          return subPath;
        }
      }
    }
    if (dirs.length === 1 && sortImageFilesForSlots(path.join(productDir, dirs[0])).length > 0) {
      return productDir;
    }
    return null;
  }
  const allColorTargets = [];
  for (const c of colors) {
    allColorTargets.push(...getColorMatchCandidates(c, categoryProfile));
  }
  if (allColorTargets.length && matchFolderIgnoreCase(dirs, allColorTargets)) {
    return productDir;
  }
  for (const imgSub of IMAGE_CONTAINER_SUBDIRS) {
    const matchedSub = matchFolderIgnoreCase(dirs, [imgSub]);
    if (matchedSub) {
      const subPath = path.join(productDir, matchedSub);
      if (!allColorTargets.length || matchFolderIgnoreCase(listSubdirs(subPath), allColorTargets)) {
        return subPath;
      }
    }
  }
  if (colors.length <= 1 && sortImageFilesForSlots(productDir).length > 0) {
    return productDir;
  }
  return null;
}

/**
 * 双模式 + 一款一目录自动扫描某款号在各店铺、各颜色下的本地图片包
 * 支持结构：
 *   1) <图片总目录>/<款号>/<颜色>/1..7.jpg（1张批量Excel里1000+产品自动按款号1对1挂接）
 *   2) <紫鸟根目录>/<店名>/[产品图片/]<款号>/<颜色>/1..7.jpg
 *   3) <根目录>/<款号>/<店名或套号>/<颜色>/1..7.jpg
 *   4) 直接指向单款产品目录（<产品目录>/<颜色>/1..7.jpg 或 <产品目录>/图片/<颜色>/）
 * 返回 { imageMap, resolvedDirs, warnings }
 */
function scanStyleImages(imageRootDir, style, stores = [], categoryProfile = null) {
  const root = normStr(imageRootDir);
  if (!root || !fs.existsSync(root)) {
    return {
      imageMap: {},
      resolvedDirs: {},
      warnings: root ? [`图片根目录不存在: ${root}`] : ['尚未填写本地图片根目录，稍后可在任务配图前补绑']
    };
  }

  const rootDirs = listSubdirs(root);
  const rootBase = path.basename(root);
  const parentBase = path.basename(path.dirname(root));
  const styleNo = style.styleNo;
  const cnName = style.cnName || '';
  const styleTargets = [styleNo, cnName].map(normStr).filter(Boolean);
  const groups = [...new Set((style.extraFacts?.explicitVariants || []).map(v => v.imageGroupKey).filter(k => k && k !== '__DEFAULT__'))];
  const nonColorGroups = !(style.colors || []).length && groups.length > 0;
  const colors = (style.colors || []).length ? style.colors : groups;
  const imageMap = {};
  const resolvedDirs = {};
  const warnings = [];

  const styleDirNameInRoot = matchFolderIgnoreCase(rootDirs, styleTargets);
  const directProductColorRoot = resolveColorRootInsideProductDir(root, colors, categoryProfile);
  const rootMatchesStyleName = styleTargets.some((t) => {
    const nt = normFolderName(t);
    const nr = normFolderName(rootBase);
    return nt && nr && (nr === nt || nr.includes(nt) || nt.includes(nr));
  });

  for (let sIdx = 0; sIdx < stores.length; sIdx++) {
    const store = stores[sIdx];
    const storeCandidates = [
      store.folder_alias,
      store.store_name,
      `套${sIdx + 1}`,
      `店${sIdx + 1}`,
      `店铺${sIdx + 1}`,
      `set${sIdx + 1}`,
      `store${sIdx + 1}`
    ].filter(Boolean);
    const normCandidates = storeCandidates.map(normFolderName).filter(Boolean);

    let storeStyleColorRoot = null;
    let isSharedFallback = false;

    // 模式 0: 用户直接把根目录指向了某单店目录 (<storePath> 或 <storePath>\产品图片)
    if (normCandidates.includes(normFolderName(rootBase))) {
      storeStyleColorRoot = findStyleDirInsideStore(root, styleNo, cnName);
    } else if (
      IMAGE_CONTAINER_SUBDIRS.some((s) => normFolderName(s) === normFolderName(rootBase)) &&
      normCandidates.includes(normFolderName(parentBase)) &&
      styleDirNameInRoot
    ) {
      storeStyleColorRoot = path.join(root, styleDirNameInRoot);
    }

    // 模式 A: <root>/<款号>/<店名或套号>/<颜色>/
    if (!storeStyleColorRoot && styleDirNameInRoot) {
      const stylePath = path.join(root, styleDirNameInRoot);
      const underStyleDirs = listSubdirs(stylePath);
      const matchedStoreUnderStyle = matchFolderIgnoreCase(underStyleDirs, storeCandidates);
      if (matchedStoreUnderStyle) {
        storeStyleColorRoot = path.join(stylePath, matchedStoreUnderStyle);
      }
    }

    // 模式 B (含紫鸟单店统一存放): <root>/<店名或套号>/[产品图片/]<款号>/<颜色>/
    if (!storeStyleColorRoot) {
      const matchedStoreInRoot = matchFolderIgnoreCase(rootDirs, storeCandidates);
      if (matchedStoreInRoot) {
        const storePath = path.join(root, matchedStoreInRoot);
        storeStyleColorRoot = findStyleDirInsideStore(storePath, styleNo, cnName);
      }
    }

    // 兜底 C: <root>/<款号>/<颜色>/ （一款产品一个独立大目录，自动按款号 1 对 1 挂接）
    if (!storeStyleColorRoot && styleDirNameInRoot) {
      const stylePath = path.join(root, styleDirNameInRoot);
      storeStyleColorRoot = resolveColorRootInsideProductDir(stylePath, colors, categoryProfile) || stylePath;
      isSharedFallback = stores.length > 1;
    }

    // 模式 D: 传入的路径本身就是单个产品目录 (<productDir>/<店名>/<颜色>/ 或 <productDir>/<颜色>/)
    if (!storeStyleColorRoot) {
      const matchedStoreInsideProduct = matchFolderIgnoreCase(rootDirs, storeCandidates);
      if (matchedStoreInsideProduct) {
        storeStyleColorRoot = path.join(root, matchedStoreInsideProduct);
      } else if (directProductColorRoot || rootMatchesStyleName) {
        storeStyleColorRoot = directProductColorRoot || root;
        const normRootFull = normFolderName(root);
        const insideOwnStoreDir = normCandidates.some((nc) => nc && normRootFull.includes(nc));
        isSharedFallback = stores.length > 1 && !insideOwnStoreDir;
      }
    }

    const storeKey = String(store.id);
    imageMap[storeKey] = {};

    if (!storeStyleColorRoot) {
      warnings.push(`款号 [${styleNo}] 店铺 [${store.store_name}] 未匹配到本地图片目录`);
      continue;
    }
    resolvedDirs[storeKey] = storeStyleColorRoot;

    if (isSharedFallback && stores.length > 1) {
      warnings.push(`款号 [${styleNo}] 店铺 [${store.store_name}] 使用了共用款号图包（建议美工按店铺分目录做视觉差异化；系统仍会自动做去 EXIF 与哈希微扰）`);
    }

    const colorDirs = listSubdirs(storeStyleColorRoot);
    const scanColors = colors.length ? colors : ['__DEFAULT__'];
    for (const color of scanColors) {
      let targetDir = null;
      if (color === '__DEFAULT__') {
        if (sortImageFilesForSlots(storeStyleColorRoot).length > 0) {
          targetDir = storeStyleColorRoot;
        } else if (colorDirs.length === 1) {
          targetDir = path.join(storeStyleColorRoot, colorDirs[0]);
        }
      } else {
        const matchedColorDir = matchFolderIgnoreCase(colorDirs, getColorMatchCandidates(color, categoryProfile));
        if (matchedColorDir) {
          targetDir = path.join(storeStyleColorRoot, matchedColorDir);
        } else if (scanColors.length === 1 || nonColorGroups) {
          if (sortImageFilesForSlots(storeStyleColorRoot).length > 0) {
            targetDir = storeStyleColorRoot;
          } else if (!nonColorGroups && colorDirs.length === 1) {
            targetDir = path.join(storeStyleColorRoot, colorDirs[0]);
          }
        }
      }

      if (!targetDir) {
        warnings.push(`款号 [${styleNo}] 店铺 [${store.store_name}] ${color === '__DEFAULT__' ? '默认图包' : `颜色 [${color}]`} 缺少对应图片文件夹`);
        continue;
      }

      const slots = sortImageFilesForSlots(targetDir);
      if (!slots.length) {
        warnings.push(`款号 [${styleNo}] 店铺 [${store.store_name}] ${color === '__DEFAULT__' ? '默认图包' : `颜色 [${color}]`} 文件夹内没有图片`);
        continue;
      }

      const mainImg = slots[0];
      if (mainImg.width > 0 && (mainImg.width < 1000 || mainImg.height < 1000)) {
        warnings.push(`款号 [${styleNo}] 店铺 [${store.store_name}] ${color === '__DEFAULT__' ? '默认图包' : `颜色 [${color}]`} 主图分辨率 ${mainImg.width}x${mainImg.height} 低于亚马逊推荐 1000x1000px`);
      }

      imageMap[storeKey][nonColorGroups && targetDir === storeStyleColorRoot ? '__DEFAULT__' : color] = slots;
    }
  }

  return { imageMap, resolvedDirs, warnings };
}

function resolveColorDictDisplay(folderName, categoryProfile = null) {
  const dict = categoryProfile?.colorMapDictionary;
  if (!dict || !folderName) return { enColor: '', colorMap: '' };
  const raw = String(folderName).trim();
  const exactEntry = dict[raw] || Object.entries(dict).find(([k]) => raw.includes(k))?.[1];
  if (exactEntry) {
    return {
      enColor: String(exactEntry.enDefault || exactEntry.colorMap || ''),
      colorMap: String(exactEntry.colorMap || '')
    };
  }
  const low = raw.toLowerCase();
  for (const [, entry] of Object.entries(dict)) {
    const mapLow = String(entry?.colorMap || '').trim().toLowerCase();
    const vars = Array.isArray(entry?.variants) ? entry.variants : [];
    const hit = (mapLow && mapLow === low) || vars.some((v) => String(v || '').trim().toLowerCase() === low);
    if (hit) {
      return {
        enColor: String(entry.enDefault || entry.colorMap || ''),
        colorMap: String(entry.colorMap || '')
      };
    }
  }
  return { enColor: '', colorMap: '' };
}

function inspectProductImageFolders(rawDir, { styleNo = '', fallbackRootDir = '', categoryProfile = null } = {}) {
  let targetDir = '';
  const cleanRaw = normStr(rawDir);
  if (cleanRaw && fs.existsSync(cleanRaw)) {
    try {
      if (fs.statSync(cleanRaw).isDirectory()) {
        targetDir = path.resolve(cleanRaw);
      }
    } catch {}
  }

  if (!targetDir && fallbackRootDir && styleNo) {
    const cleanFallback = normStr(fallbackRootDir);
    if (cleanFallback && fs.existsSync(cleanFallback)) {
      const styleTargets = [styleNo].map(normStr).filter(Boolean);
      const topSubs = listSubdirs(cleanFallback);
      const directStyle = matchFolderIgnoreCase(topSubs, styleTargets);
      if (directStyle) {
        targetDir = path.join(cleanFallback, directStyle);
      } else {
        targetDir = findStyleDirInsideStore(cleanFallback, styleNo) || '';
      }
    }
  }

  if (!targetDir || !fs.existsSync(targetDir)) {
    return {
      exists: false,
      resolvedDir: cleanRaw || '',
      directImageCount: 0,
      colorFolders: [],
      emptyFolders: []
    };
  }

  let scanRoot = targetDir;
  const subdirs = listSubdirs(targetDir);
  const directHasColorWithImgs = subdirs.some((d) => sortImageFilesForSlots(path.join(targetDir, d)).length > 0);
  if (!directHasColorWithImgs) {
    for (const imgSub of IMAGE_CONTAINER_SUBDIRS) {
      const matchedSub = matchFolderIgnoreCase(subdirs, [imgSub]);
      if (matchedSub) {
        const candRoot = path.join(targetDir, matchedSub);
        const candSubs = listSubdirs(candRoot);
        if (
          candSubs.some((d) => sortImageFilesForSlots(path.join(candRoot, d)).length > 0) ||
          sortImageFilesForSlots(candRoot).length > 0
        ) {
          scanRoot = candRoot;
          break;
        }
      }
    }
  }

  const directImageCount = sortImageFilesForSlots(scanRoot).length;
  const colorFolders = [];
  const emptyFolders = [];
  for (const sub of listSubdirs(scanRoot)) {
    if (sub.startsWith('.') || /^(?:receipts|processed|自动上架队列)$/i.test(sub)) continue;
    const fullSub = path.join(scanRoot, sub);
    const slots = sortImageFilesForSlots(fullSub);
    if (!slots.length) {
      emptyFolders.push(sub);
      continue;
    }
    const { enColor, colorMap } = resolveColorDictDisplay(sub, categoryProfile);
    colorFolders.push({
      name: sub,
      imageCount: slots.length,
      enColor,
      colorMap,
      candidates: getColorMatchCandidates(sub, categoryProfile)
    });
  }

  return {
    exists: true,
    resolvedDir: scanRoot,
    directImageCount,
    colorFolders,
    emptyFolders
  };
}

const STANDARD_FACTORY_HEADERS = [
  '*款号(必填)', '中文品名(选填)', '细分品类(选填)', '竞品ASIN(推荐)',
  '变体模式(选填)', '*颜色(必填)', '*尺码(必填)', '*美金售价(必填)', '变体标题(选填)', '免UPC(选填)', 'UPC条码(选填)',
  '*面料成分(必填)', '*风格(必填)', '*商品款式(必填)', '*特殊尺寸(必填)', '*单位计数(必填)', '*扣合類型(必填)',
  '*肩带类型(必填)', '*内衣类型(必填)', '*背部样式(必填)', '*胸罩设计(必填)', '*腰型(内裤必填)',
  '包装长(cm,选填)', '包装宽(cm,选填)', '包装高(cm,选填)', '包装重量(kg,选填)',
  '*英文标题(必填)', '商品亮点(推荐)', '*要点1(必填)', '要点2(推荐)', '要点3(推荐)', '要点4(推荐)', '要点5(推荐)',
  '*产品描述(必填)', '后台搜索词(推荐)', '图片目录(选填)'
];

// 2 = 红底红字(亚马逊必填 18 列), 3 = 黄底棕字(强烈推荐 7 列), 1 = 蓝底深字(选填 11 列)
const STANDARD_FACTORY_HEADER_STYLES = [
  2, 1, 1, 3,
  1, 2, 2, 2, 1, 1, 1,
  2, 2, 2, 2, 2, 2,
  2, 2, 2, 2, 2,
  1, 1, 1, 1,
  2, 3, 2, 3, 3, 3, 3,
  2, 3, 1
];

const STANDARD_GUIDE_SHEET = {
  name: '亚马逊必填项说明',
  headers: ['亚马逊栏目', '亚马逊页面字段', '是否必填', '在表格怎么处理', '填写说明 / 规则'],
  headerStyles: [1, 1, 2, 3, 1],
  rows: [
    ['1. 产品识别', '商品名称 (Item Name)', '亚马逊必填（表格红标 22 列之一）', '填表：*英文标题(必填)', '严格 <= 75 字符（2026 服饰新规）；未填独立变体标题时，子体会自动拼上英文颜色+尺码并截断在 75 字符内'],
    ['1. 产品识别', '商品亮点 (Product Highlights)', '亚马逊推荐（表格黄标 7 列之一）', '填表：商品亮点(推荐)', '严格 <= 125 字符，逗号分隔短语（材质/版型/卖点）；如不需要可留空'],
    ['1. 产品识别', '免品牌 / 品牌名 / 商品编码 (免UPC)', '亚马逊必填（支持整款或单行覆写）', '默认按 Tab ① 店铺档案；也可填：免UPC(选填) + UPC条码(选填)', '「免UPC」填 是/否（留空按店铺默认）；选 否 且填了 UPC条码 则写入手填 12/13 位条码，未填则自动领用店铺条码池'],
    ['1. 产品识别', '此商品具有变体开关', '亚马逊必填（支持单品/单轴/双轴）', '填表：变体模式(选填)', '支持填：颜色+尺码 (默认双变体)、仅颜色 (单颜色轴)、仅尺码 (单尺码轴)、无变体 (单品)；也兼容旧表写 有变体/是/否'],
    ['2. 描述', '产品描述 (Product Description)', '亚马逊必填（表格红标 22 列之一）', '填表：*产品描述(必填)', '填完整英文产品描述；严禁出现 Velcro/Lycra/Antibacterial/100% Bamboo 等违规词'],
    ['2. 描述', '五点卖点 (Bullet Point 1~5)', '第 1 点必填；第 2~5 点强烈推荐', '填表：*要点1(必填) + 要点2~5(推荐)', '至少填写 要点1；建议 5 条写满以保转化和搜索权重'],
    ['3. 产品详情（仅选必填）', '型号名称 / 部门名称 / 目标性别 / 年龄范围说明 / 保養說明', '亚马逊必填（免填表 · 5 项全自动）', '软件自动填（页面切换「仅必填项」）', '型号名称=款号、部门=Womens/Mens、目标性别=Female/Male、年龄=Adult、保養說明=Hand Wash Only（不再填任何非必填推荐字段，且自动清空产品网站发布日期）'],
    ['3. 产品详情（仅选必填）', '面料类型 (Fabric Type)', '亚马逊必填（表格红标 22 列之一）', '填表：*面料成分(必填)', '必须填；支持写中文（如 85%锦纶, 15%氨纶），软件会自动翻为 FTC 合规英文（85% Nylon, 15% Spandex）'],
    ['3. 产品详情（仅选必填）', '风格 (Style)', '亚马逊必填（表格红标 22 列之一）', '填表：*风格(必填)', '必须填；支持中文（无痕/日常/蕾丝/运动/复古/波西米亚等）或英文（Classic/Casual/Modern/Bikini/Push-Up/Bohemian），按款强制覆盖'],
    ['3. 产品详情（仅选必填）', '商品款式 / 特殊尺寸 / 单位计数 / 扣合類型', '亚马逊必填（表格红标 22 列）', '填表：*商品款式(必填) + *特殊尺寸(必填) + *单位计数(必填) + *扣合類型(必填)', '例如：Bikini / Bralette / Demi / Full-Coverage；标准 / 大码(Plus Size)；1 或 3 Count；套头(Pull-On) / 后排扣(Hook & Eye) / 前卡扣(Clips) / 前磁扣(Magnetic)'],
    ['3. 产品详情（仅选必填）', '肩带类型 / 内衣类型 / 背部样式 / 胸罩设计', '亚马逊必填（表格红标 22 列）', '填表：*肩带类型(必填) + *内衣类型(必填) + *背部样式(必填) + *胸罩设计(必填)', '例如：可调节肩带(Adjustable)/固定双肩带(Non-Adjustable)、无钢圈(Wire Free)/有钢圈(Wired)、U型背(U-Back)/交叉背(Criss-Cross Back)/系带背(Strappy Back)、T恤日常文胸(T-Shirt)/定型模杯文胸(Contour)/聚拢文胸(Push-Up)'],
    ['3. 产品详情（仅选必填）', '腰型 (Rise Style)', '内裤类目必填（表格红标 22 列）', '填表：*腰型(内裤必填)', '内裤/塑身裤必须填（文胸可留空）：高腰(High Rise) / 中腰(Mid Rise) / 低腰(Low Rise)'],
    ['3. 产品详情', '通用搜索关键词 (Search Terms)', '亚马逊推荐（表格黄标 7 列之一）', '填表：后台搜索词(推荐)', '选填；填了会在保存前自动补填入后台搜索关键字，提高自然搜索流量'],
    ['4. 变种', '颜色 / 尺码 / 变体标题 / 变体主图与附图', '亚马逊必填（表格红标 22 列之一）', '填表：*款号 + *颜色 + *尺码 + 可选 变体标题(<=75字符)', '同款多变体可写多行（支持残码与独立售价/独立变体标题/独立免UPC，第 2 行起公共列可留空）；实拍图放 产品图片\\款号\\颜色\\1..7.jpg'],
    ['4. 变种', '父 SKU / 变体主题 / 默认子体标题', '亚马逊必填（免填表兜底）', '软件自动生成并填写', '自动生成跨店防关联异构父/子 SKU；未填 变体标题 时自动生成不超过 75 字符的子体标题'],
    ['5. 报价', '您的价格 (Your Price)', '亚马逊必填（表格红标 22 列之一）', '填表：*美金售价(必填)', '填写美元数字如 16.99 或 22.99；严格锁死人工售价，软件绝不自动改价'],
    ['5. 报价', '商品包装长 / 宽 / 高 / 重量', '选填（留空按默认包装参数兜底）', '填表：包装长/宽/高(cm,选填) + 包装重量(kg,选填)', '支持写 kg 或直接带单位如 150g；自动写入每个子体报价抽屉计算 FBM/运费参数'],
    ['5. 报价', 'SKU / 卖家自配送(MFN) / 数量 / 商品状况(New) / 价目表 / 配送模板 / 处理时间 / 进口设定', '亚马逊必填（免填表）', '软件自动填', '自动填入异构子 SKU、自配送、随机库存、New、保留店铺默认配送模板，并自动清空提供发布日期'],
    ['6. 安全与合规', '原产国 (China) / 是否需要电池 (否) / 内部材料', '亚马逊必填（免填表）', '软件自动填', '原产国固定填 China，电池选 否，内部材料按面料成分自动填充'],
    ['表头颜色图例', 'Sheet1 表头 36 列汇总：红底 18 列必填 · 黄底 7 列推荐 · 蓝底 11 列选填', '汇总说明', '共 36 列全部支持中英文/带标记自动识别', '实际传给软件的只有第 1 个工作表（工厂内衣参数样表），本说明页仅作对照参考']
  ]
};

function buildFactoryXlsxFromProducts(products = [], options = {}) {
  const ctx = { ...options, blueprints: allImportBlueprints(options) };
  const resolved = products.map(p => resolveCategoryBlueprint(options.forcedBlueprintId || p.blueprintId || p.subCategoryId || '', ctx));
  if (options.forcedBlueprintId && !resolved.every(Boolean)) throw new Error('未知蓝图 ' + options.forcedBlueprintId);
  if (resolved.some(isDynamicBlueprint) || products.some(p => p.customAttributes || p.variationTheme || p.variants?.some(v => v.axisValues)))
    return buildDynamicFactoryXlsx(products, resolved, ctx);
  const rows = [];
  for (const p of (products || [])) {
    const styleNo = normStr(p.styleNo);
    if (!styleNo) continue;
    const mode = p.variationMode || (p.hasVariations === false ? 'NONE' : 'COLOR_SIZE');
    const hasVar = mode !== 'NONE';
    const varFlagText = mode === 'NONE'
      ? '无变体'
      : (mode === 'COLOR_ONLY' ? '仅颜色' : (mode === 'SIZE_ONLY' ? '仅尺码' : '颜色+尺码'));
    const bullets = Array.isArray(p.enBullets) ? p.enBullets : [];
    const subCatLabel = p.subCategoryLabel || p.subCategory || p.subCategoryId || '';
    const vList = Array.isArray(p.variants) && p.variants.length
      ? (hasVar ? p.variants : [p.variants[0]])
      : [{
          color: normStr(p.fixedColor || p.colors),
          size: normStr(p.fixedSize || p.sizes),
          priceUsd: p.priceUsd || p.basePriceUsd || 0,
          variantTitle: p.variantTitle || '',
          gtinExempt: p.gtinExempt,
          barcode: p.upcCode || ''
        }];

    vList.forEach((v, idx) => {
      const exemptText = v.gtinExempt === true ? '是' : (v.gtinExempt === false ? '否' : '');
      const barcodeText = v.gtinExempt === true ? '' : normStr(v.barcode);
      const priceNum = Number(v.priceUsd || p.priceUsd || p.basePriceUsd || 0);
      const priceCell = Number.isFinite(priceNum) && priceNum > 0 ? Number(priceNum.toFixed(2)) : '';
      const colCell = mode === 'SIZE_ONLY'
        ? normStr(v.color || p.fixedColor)
        : (mode === 'NONE' ? normStr(v.color || p.fixedColor) : normStr(v.color));
      const sizeCell = mode === 'COLOR_ONLY'
        ? normStr(v.size || p.fixedSize)
        : (mode === 'NONE' ? normStr(v.size || p.fixedSize) : normStr(v.size));
      if (idx === 0) {
        rows.push([
          styleNo, normStr(p.cnName), normStr(subCatLabel), normStr(p.referenceAsin),
          varFlagText, colCell, sizeCell, priceCell, normStr(v.variantTitle), exemptText, barcodeText,
          normStr(p.fabric), normStr(p.styleName), normStr(p.itemStyle), normStr(p.specialSize), normStr(p.unitCount), normStr(p.closureType),
          normStr(p.strapType), normStr(p.underwireType), normStr(p.backStyle), normStr(p.braDesign), normStr(p.riseStyle),
          Number(p.pkgLengthCm) > 0 ? Number(p.pkgLengthCm) : '',
          Number(p.pkgWidthCm) > 0 ? Number(p.pkgWidthCm) : '',
          Number(p.pkgHeightCm) > 0 ? Number(p.pkgHeightCm) : '',
          Number(p.pkgWeightKg) > 0 ? Number(p.pkgWeightKg) : '',
          normStr(p.enTitle), normStr(p.enHighlights),
          normStr(bullets[0] ?? p.enBullet1), normStr(bullets[1] ?? p.enBullet2), normStr(bullets[2] ?? p.enBullet3),
          normStr(bullets[3] ?? p.enBullet4), normStr(bullets[4] ?? p.enBullet5),
          normStr(p.enDescription), normStr(p.enSearchTerms), normStr(p.imageDir)
        ]);
      } else {
        rows.push([
          styleNo, '', '', '',
          varFlagText, colCell, sizeCell, priceCell, normStr(v.variantTitle), exemptText, barcodeText,
          '', '', '', '', '', '',
          '', '', '', '', '',
          '', '', '', '',
          '', '', '', '', '', '', '',
          '', '', ''
        ]);
      }
    });
  }

  return buildXlsxBuffer([
    {
      name: '工厂内衣参数样表',
      headers: STANDARD_FACTORY_HEADERS,
      headerStyles: STANDARD_FACTORY_HEADER_STYLES,
      rows
    },
    STANDARD_GUIDE_SHEET
  ]);
}

function allImportBlueprints(options = {}) {
  const builtins = buildBuiltinBlueprints(options.categoryProfile || {});
  const saved = options.blueprints || options.settings?.categoryBlueprints || [];
  return [...new Map([...builtins, ...saved.filter(b => b?.id && (b.scanInfo?.complete !== false || b.approved === true))].map(b => [b.id, b])).values()];
}
const isDynamicBlueprint = bp => bp && (!bp.isBuiltin || bp.domainType !== 'APPAREL');
const headerKey = h => stripHeaderAnnotations(h).normalize('NFKC').toLowerCase().replace(/[\s_-]+/g, '');
function findHeader(headers, aliases) {
  const keys = aliases.filter(Boolean).map(headerKey);
  return headers.findIndex(h => keys.includes(headerKey(h)));
}
function readJsonObject(raw, label) {
  if (!String(raw ?? '').trim()) return {};
  const x = JSON.parse(String(raw));
  if (!x || typeof x !== 'object' || Array.isArray(x) || Object.keys(x).some(k => k === 'prototype' || Object.hasOwn(Object.prototype, k)))
    throw new TypeError(label + ' 必须为安全的 JSON 对象');
  return x;
}
function applyBlueprintRows(styles, rows, mapping, options, warnings) {
  const ctx = { ...options, blueprints: allImportBlueprints(options) };
  if (options.forcedBlueprintId && !resolveCategoryBlueprint(options.forcedBlueprintId, ctx))
    throw new Error('未知蓝图 ' + options.forcedBlueprintId);
  const { headers, colIdx } = mapping;
  const get = (r, k) => r[colIdx[k]];
  const hget = (r, aliases) => r[findHeader(headers, aliases)];
  const rowGroups = new Map();
  for (const r of rows) {
    const id = normStr(get(r, 'styleNo'));
    if (!rowGroups.has(id)) rowGroups.set(id, []);
    rowGroups.get(id).push(r);
  }
  for (const st of styles) {
    const bp = resolveCategoryBlueprint(st.subCategoryId, ctx);
    const matching = rowGroups.get(st.styleNo) || [];
    const customCol = findHeader(headers, ['补充属性(JSON)', 'customAttributes']);
    const variantCol = findHeader(headers, ['变体属性(JSON)', 'axisValues']);
    const themeCol = findHeader(headers, ['变体主题', 'variationTheme']);
    if (!bp || (!isDynamicBlueprint(bp) && customCol < 0 && variantCol < 0 && themeCol < 0)) continue;
    const customAttributes = {};
    let theme = '';
    for (const r of matching) {
      Object.assign(customAttributes, readJsonObject(r[customCol], '补充属性'));
      const nextTheme = normStr(r[themeCol]);
      if (theme && nextTheme && nextTheme !== theme) throw new Error(st.styleNo + ' 变体主题不一致');
      theme ||= nextTheme;
    }
    const fields = [...(bp.perProductRequiredFields || []), ...(bp.optionalFields || []), ...(bp.axisFields || [])];
    const axisDefs = [...new Map((bp.variationThemes || []).flatMap(t => t.axes || []).map(a => [a.key, a])).values()];
    const rowAxes = r => {
      const values = readJsonObject(r[variantCol], '变体属性');
      for (const a of axisDefs) {
        const value = hget(r, [a.key, a.label, ...(a.key === 'size' ? ['尺码','尺寸'] : a.key === 'color' ? ['颜色'] : [])]);
        if (normStr(value)) values[a.key] = normStr(value);
      }
      return values;
    };
    const observed = new Set(matching.flatMap(r => Object.keys(rowAxes(r))));
    if (!theme && observed.size) {
      const t = (bp.variationThemes || []).find(t => t.enabled && t.axes.length === observed.size && t.axes.every(a => observed.has(a.key)));
      theme = t?.label || '';
    }
    theme ||= bp.defaultVariationTheme || 'NONE';
    const plan = resolveProductExecutionPlan(bp, { styleNo: st.styleNo, variationTheme: theme, customAttributes }, ctx).variationPlan;
    const active = new Set(plan.axes.map(a => a.key));
    for (const f of fields) {
      if (active.has(f.axisFieldKey || f.key)) continue;
      const raw = matching.map(r => hget(r, [f.key, f.labelZh, ...(f.amazonLabels || [])])).find(v => normStr(v));
      if (raw == null) continue;
      let value = normStr(raw);
      if (f.controlType === 'number_with_unit') {
        const m = /^([+-]?\d+(?:\.\d+)?)\s*(.*)$/.exec(value);
        if (m) value = { value: m[1], unit: m[2] || f.defaultUnit || '' };
      }
      customAttributes[f.key] = value;
    }
    const variants = [];
    const seen = new Set();
    for (const r of matching) {
      const src = rowAxes(r);
      const choices = plan.axes.map(a => {
        const val = src[a.key];
        if (val == null || !normStr(val)) throw new Error(st.styleNo + ' 缺少变体轴 ' + a.label);
        return [a.key, Array.isArray(val) ? val : String(val).split(/[,，、;；|]+/).map(x => x.trim()).filter(Boolean)];
      });
      let matrix = [{}];
      for (const [key, vals] of choices) matrix = matrix.flatMap(x => vals.map(v => ({ ...x, [key]: v })));
      for (const axisValues of matrix) {
        const key = JSON.stringify(axisValues);
        if (seen.has(key)) throw new Error(st.styleNo + ' 重复子体 ' + key);
        seen.add(key);
        variants.push({ axisValues, color: axisValues.color || '', size: axisValues.size || '',
          imageGroupKey: axisValues[plan.imageGroupAxisKey] || '__DEFAULT__',
          priceUsd: parseUsdPrice(get(r, 'priceUsd')) || st.basePriceUsd,
          variantTitle: normStr(get(r, 'variantTitle')), gtinExempt: parseBoolOptional(get(r, 'gtinExempt')),
          barcode: normStr(get(r, 'upcCode')) });
      }
    }
    st.colors = [...new Set(variants.map(v => v.color).filter(Boolean))];
    st.sizes = [...new Set(variants.map(v => v.size).filter(Boolean))];
    st.priceMap = Object.fromEntries(variants.map(v => [JSON.stringify(v.axisValues), v.priceUsd]));
    if (bp.domainType !== 'APPAREL') {
      Object.assign(st, { fabricRaw: '', fabricNormalized: '', careRaw: '', careNormalized: '', underwireType: '', closureType: '', strapType: '', riseStyle: '' });
      if (!bp.titlePolicy.hasHighlights) st.extraFacts.enHighlights = '';
    }
    Object.assign(st.extraFacts, { variationTheme: theme, variationMode: plan.hasVariations ? 'AUTO' : 'NONE', hasVariations: plan.hasVariations,
      customAttributes, explicitVariants: variants, fixedColor: customAttributes.color || '', fixedSize: customAttributes.size || '' });
    const compiled = resolveProductExecutionPlan(bp, st, { ...ctx, brandName: 'Generic' });
    for (const f of compiled.missingRequiredFields) warnings.push('款号 [' + st.styleNo + '] 缺少必填字段: ' + f.labelZh);
  }
}

function dynamicColumns(bp) {
  const spec = buildBlueprintExcelTemplateSpec(bp);
  const cols = spec.columnKeys.map((key, i) => ({ key, header: spec.headers[i], style: spec.headerStyles[i] }));
  const add = (key, header, style = 1) => { if (!cols.some(c => c.key === key)) cols.push({ key, header, style }); };
  add('variationTheme', '变体主题'); add('customAttributes', '补充属性(JSON)'); add('axisValues', '变体属性(JSON)');
  add('sellingPoints', '款式卖点');
  for (const t of bp.variationThemes || []) for (const a of t.axes || []) {
    if (a.key === 'color' && cols.some(c => c.key === 'colors') || a.key === 'size' && cols.some(c => c.key === 'sizes')) continue;
    add(a.key, a.label);
  }
  for (const f of bp.optionalFields || []) add(f.key, f.labelZh);
  return { cols, guide: spec.guideSheet, sheetName: spec.sheetName };
}
function buildDynamicFactoryXlsx(products, resolved, options) {
  const plans = resolved.map((bp, i) => {
    if (!bp) throw new Error('缺少蓝图: ' + (products[i].subCategoryId || products[i].styleNo));
    return dynamicColumns(bp);
  });
  const cols = [...new Map(plans.flatMap(p => p.cols).map(c => [c.key, c])).values()];
  const rows = [];
  for (let i = 0; i < products.length; i++) {
    const p = products[i], bp = resolved[i];
    if (!normStr(p.styleNo)) continue;
    const custom = { ...(p.extraFacts?.customAttributes || {}), ...(p.customAttributes || {}) };
    const theme = p.variationTheme || p.extraFacts?.variationTheme || (p.hasVariations === false ? 'NONE' : bp.defaultVariationTheme || 'NONE');
    const plan = resolveProductExecutionPlan(bp, { ...p, subCategoryId: bp.id, variationTheme: theme, customAttributes: custom }, options).variationPlan;
    const list = p.variants?.length ? p.variants : p.extraFacts?.explicitVariants?.length ? p.extraFacts.explicitVariants : [p];
    for (const v of list) {
      const axis = { ...(v.axisValues || {}) };
      for (const a of plan.axes) if (axis[a.key] == null && v[a.key] != null) axis[a.key] = v[a.key];
      const vals = { ...p, ...custom, ...axis, subCategory: bp.id, variationTheme: theme,
        customAttributes: options.omitJsonCols ? '' : JSON.stringify(custom),
        axisValues: options.omitJsonCols ? '' : JSON.stringify(axis),
        colors: axis.color ?? v.color ?? p.fixedColor ?? p.colors, sizes: axis.size ?? v.size ?? p.fixedSize ?? p.sizes,
        priceUsd: v.priceUsd ?? p.priceUsd ?? p.basePriceUsd, gtinExempt: (v.gtinExempt ?? p.gtinExempt) === true ? '是' : (v.gtinExempt ?? p.gtinExempt) === false ? '否' : '',
        upcCode: v.barcode ?? p.upcCode, variantTitle: v.variantTitle ?? p.variantTitle,
        sellingPoints: p.sellingPointsCn ?? p.sellingPoints,
        pkgLength: Number(p.pkgLengthCm) > 0 ? Number(p.pkgLengthCm) : '',
        pkgWidth: Number(p.pkgWidthCm) > 0 ? Number(p.pkgWidthCm) : '',
        pkgHeight: Number(p.pkgHeightCm) > 0 ? Number(p.pkgHeightCm) : '',
        pkgWeight: Number(p.pkgWeightKg) > 0 ? Number(p.pkgWeightKg) : '' };
      for (let n = 1; n <= 6; n++) vals['enBullet' + n] = p.enBullets?.[n-1] ?? p['enBullet'+n];
      rows.push(cols.map(c => {
        const v = vals[c.key];
        if (v == null) return '';
        if (typeof v === 'object') return v.value != null && v.unit != null ? v.value + ' ' + v.unit : Array.isArray(v) ? v.join(', ') : JSON.stringify(v);
        return v;
      }));
    }
  }
  const guide = plans[0].guide;
  return buildXlsxBuffer([{ name: plans.length === 1 ? plans[0].sheetName : '工厂参数', headers: cols.map(c => c.header), headerStyles: cols.map(c => c.style), rows },
    { ...guide, rows: [...new Map(plans.flatMap(p => p.guide.rows).map(r => [JSON.stringify(r), r])).values()] }]);
}
function buildBlueprintSampleXlsx(blueprint, categoryProfile) {
  if (!isDynamicBlueprint(blueprint)) return buildSampleFactoryXlsx();
  const bp = blueprint;
  const sampleFacts = bp.id === 'us_furniture_legs' ? { material: 'Wood', finishType: 'Unfinished', mountingType: 'Screw-In', itemHeight: {value:'6',unit:'Inches'}, numberOfPieces: '4' }
    : bp.id === 'us_water_filter' ? { compatibleDevices: 'Example Model', material: 'Activated Carbon', externalTestingCertification: 'Not Applicable', productBenefits: 'Replacement Filter', unitCount: {value:'1',unit:'Count'} } : {};
  for (const f of bp.perProductRequiredFields || []) {
    if (f.defaultValue != null && sampleFacts[f.key] == null) sampleFacts[f.key] = f.defaultValue;
  }
  const defaultTheme = (bp.variationThemes || []).find((t) =>
    t && t.enabled !== false && Array.isArray(t.axes) && t.axes.length > 0 &&
    (t.label === bp.defaultVariationTheme || t.key === bp.defaultVariationTheme)
  );
  const axisSamples = defaultTheme
    ? Object.fromEntries(defaultTheme.axes.map((a) => [
        a.key,
        a.key === 'color' ? 'Black' : a.key === 'size' ? '6 Inch' : (a.options?.[0] || 'Example')
      ]))
    : null;
  const p = { styleNo: 'EXAMPLE-01', cnName: bp.cnName || bp.label, subCategoryId: bp.id, variationTheme: defaultTheme ? defaultTheme.label : 'NONE', hasVariations: Boolean(defaultTheme),
    ...(axisSamples ? { variants: [{ axisValues: axisSamples, priceUsd: 24.99 }] } : {}),
    customAttributes: sampleFacts, priceUsd: 24.99, enTitle: bp.enName || bp.productType.replace(/_/g,' '),
    enBullets: ['Example only: replace with verified product specifications.'], enDescription: 'Example only: enter actual product details.' };
  return buildDynamicFactoryXlsx([p], [bp], { categoryProfile, omitJsonCols: true });
}

function buildSampleFactoryXlsx() {
  return buildFactoryXlsxFromProducts([
    {
      styleNo: 'UW-2601',
      cnName: '女士冰丝无痕蕾丝边三角内裤',
      subCategory: '女士内裤',
      referenceAsin: '',
      hasVariations: true,
      colors: '黑色, 红色, 蓝色',
      sizes: 'S, M, L, XL',
      priceUsd: 16.99,
      gtinExempt: true,
      fabric: '85%锦纶, 15%氨纶',
      styleName: '无痕',
      itemStyle: 'Bikini',
      specialSize: '标准',
      unitCount: 1,
      closureType: '套头',
      riseStyle: '中腰',
      pkgLengthCm: 22,
      pkgWidthCm: 16,
      pkgHeightCm: 3,
      pkgWeightKg: 0.15,
      enTitle: "Women's Ice Silk Seamless Lace Trim Bikini Panties Mid Rise Breathable",
      enHighlights: '85% Nylon 15% Spandex, Mid Rise, Cotton Gusset, Smooth Edges, Breathable Comfort',
      enBullets: [
        'SILKY SEAMLESS FIT: Soft nylon-spandex blend moves smoothly with your body without pinching or riding up.',
        'SOFT COTTON GUSSET: Double-layer cotton crotch lining provides clean, breathable everyday comfort.',
        'DELICATE LACE TRIM: Flat stretch lace waistband lies smoothly under jeans, skirts, or loungewear.',
        'LIGHTWEIGHT & BREATHABLE: Quick-drying knit keeps you cool and fresh from morning to evening.',
        'EASY HAND WASH CARE: Crafted for lasting softness and color retention; hand wash recommended.'
      ],
      enDescription: "Elevate your everyday underwear drawer with these women's ice silk bikini panties featuring soft stretch lace trim, a breathable cotton gusset, and flat seams for invisible comfort under clothes.",
      enSearchTerms: 'womens bikini panties seamless ice silk underwear lace trim mid rise everyday briefs',
      imageDir: ''
    },
    {
      styleNo: 'BR-2602',
      cnName: '无钢圈轻薄透气聚拢日常文胸',
      subCategory: '日常文胸',
      referenceAsin: '',
      hasVariations: true,
      colors: '黑色, 杏色',
      sizes: '34B, 34C, 36B, 36C, 38C',
      priceUsd: 22.99,
      gtinExempt: true,
      fabric: '82%锦纶, 18%氨纶',
      styleName: '日常',
      itemStyle: 'Bralette',
      specialSize: '标准',
      unitCount: 1,
      closureType: '后排扣',
      strapType: '可调节肩带',
      underwireType: '无钢圈',
      backStyle: 'U型背',
      braDesign: 'T恤日常文胸',
      pkgLengthCm: 25,
      pkgWidthCm: 20,
      pkgHeightCm: 4,
      pkgWeightKg: 0.18,
      enTitle: "Women's Wireless Everyday Comfort T-Shirt Bra Full Coverage Soft Support",
      enHighlights: '82% Nylon 18% Spandex, Wire-Free Support, Adjustable Straps, Hook and Eye Back Closure',
      enBullets: [
        'WIRE-FREE LIFT & SHAPE: Molded soft foam cups provide gentle natural shaping without rigid underwire.',
        'SMOOTH UNDER TEES: Seamless cup edges and wide side wings create a sleek silhouette under fitted tops.',
        'CUSTOM BACK CLOSURE: Adjustable shoulder straps paired with 3-row hook-and-eye back closure for secure fit.',
        'BREATHABLE ALL-DAY FABRIC: Lightweight nylon-spandex knit stays soft and comfortable against skin.',
        'CARE INSTRUCTIONS: Hand wash only in cold water and lay flat to dry to preserve cup shape.'
      ],
      enDescription: "Enjoy wire-free everyday support with our seamless T-shirt bra made from silky 82% Nylon and 18% Spandex, designed with adjustable straps, wide smoothing side bands, and a comfortable hook-and-eye closure.",
      enSearchTerms: 'womens wireless bra seamless t shirt bra everyday comfort full coverage adjustable straps',
      imageDir: ''
    }
  ]);
}

module.exports = {
  COLUMN_RULES,
  STANDARD_FACTORY_HEADERS,
  STANDARD_FACTORY_HEADER_STYLES,
  normalizeAsin,
  normalizeFabricText,
  detectSubCategoryId,
  parseFactorySpreadsheet,
  scanStyleImages,
  inspectProductImageFolders,
  getColorMatchCandidates,
  buildFactoryXlsxFromProducts,
  buildSampleFactoryXlsx,
  buildBlueprintSampleXlsx
};
