'use strict';

/**
 * 美国站内衣类目专属「三合一」风控硬闸门 + 双尺码/颜色标准枚举引擎
 *
 * 三道本地硬闸门：
 * 1. TRO / 高危服饰商标词拦截与安全替换（Velcro / Lycra / Onesie / Skims / Spanx / Victoria's Secret 等）；
 * 2. 美国 EPA 农药法规杀菌词（Antibacterial / Antimicrobial 等必下架词）与 FDA 医疗宣称 / FTC 竹纤维合规清洗；
 * 3. 防成人用品误打标（Anti-Adult-Flag）双挡位开关：
 *    - MAINSTREAM_AD_SAFE（默认保站内 PPC 广告权）：严拦情色暗示词与 Exotic 节点错配；
 *    - EXOTIC_RELAXED（情趣节点模式）：放宽情趣描述词，但仍严格执行 TRO 商标与 EPA/FDA 法规红线。
 */

// 可安全自动替换为合规通用词的侵权/违规词表
const AUTO_REPLACE_RULES = [
  // Gate 1: 高频通用化商标词 -> 合规行业词
  { category: 'TRO_TRADEMARK', pattern: /\bvelcro\b/gi, replacement: 'hook and loop', label: 'Velcro(魔术贴注册商标)' },
  { category: 'TRO_TRADEMARK', pattern: /\blycra\b/gi, replacement: 'spandex', label: 'Lycra(莱卡注册商标)' },
  { category: 'TRO_TRADEMARK', pattern: /\bonesies?\b/gi, replacement: 'bodysuit', label: 'Onesie(Gerber童装/连体衣注册商标)' },
  { category: 'TRO_TRADEMARK', pattern: /\btencel\b/gi, replacement: 'lyocell', label: 'Tencel(天丝注册商标)' },
  { category: 'TRO_TRADEMARK', pattern: /\bmemory\s+foam\s+tempur\b/gi, replacement: 'soft foam', label: 'Tempur(注册商标)' },

  // Gate 2: EPA FIFRA 农药杀菌词 & FTC 竹纤维违规直写
  { category: 'EPA_PESTICIDE', pattern: /\banti[-\s]?bacterial\b/gi, replacement: 'breathable', label: 'Antibacterial(触发美国EPA农药下架)' },
  { category: 'EPA_PESTICIDE', pattern: /\banti[-\s]?microbial\b/gi, replacement: 'moisture-wicking', label: 'Antimicrobial(触发美国EPA农药下架)' },
  { category: 'EPA_PESTICIDE', pattern: /\bbacteriostatic\b/gi, replacement: 'fresh-feeling', label: 'Bacteriostatic(触发美国EPA农药下架)' },
  { category: 'EPA_PESTICIDE', pattern: /\banti[-\s]?fungal\b/gi, replacement: 'quick-dry', label: 'Antifungal(触发EPA/FDA下架)' },
  { category: 'EPA_PESTICIDE', pattern: /\bgerm[-\s]?proof\b/gi, replacement: 'hygienic comfort', label: 'Germ-proof(触发美国EPA农药下架)' },
  { category: 'EPA_PESTICIDE', pattern: /\bkills?\s+(?:odor\s+)?(?:bacteria|germs|microbes)\b/gi, replacement: 'keeps you fresh and dry', label: 'Kills bacteria/germs(EPA违规宣称)' },
  { category: 'FTC_TEXTILE', pattern: /\b100%\s*bamboo(?:\s+fiber)?\b/gi, replacement: '95% Viscose from Bamboo, 5% Spandex', label: '100% Bamboo(违反美国FTC纺织品标示法)' },
  { category: 'FTC_TEXTILE', pattern: /\bbamboo\s+cotton\b/gi, replacement: 'viscose cotton blend', label: 'Bamboo直写(FTC纺织品规范)' }
];

// 绝不允许自动放行、命中即硬阻断的品牌/医疗红线词
const HARD_BLOCK_PATTERNS = [
  { category: 'TRO_BRAND', pattern: /\bvictoria'?s?\s+secret\b/i, label: "Victoria's Secret" },
  { category: 'TRO_BRAND', pattern: /\bskims\b/i, label: 'SKIMS' },
  { category: 'TRO_BRAND', pattern: /\bspanx\b/i, label: 'SPANX' },
  { category: 'TRO_BRAND', pattern: /\blululemon\b/i, label: 'Lululemon' },
  { category: 'TRO_BRAND', pattern: /\bcalvin\s+klein\b/i, label: 'Calvin Klein' },
  { category: 'TRO_BRAND', pattern: /\bsavage\s+x\s+fenty\b/i, label: 'Savage X Fenty' },
  { category: 'TRO_BRAND', pattern: /\bwacoal\b/i, label: 'Wacoal' },
  { category: 'TRO_BRAND', pattern: /\btriumph\s+bra\b/i, label: 'Triumph' },
  { category: 'TRO_BRAND', pattern: /\bhoney\s+birdette\b/i, label: 'Honey Birdette' },
  { category: 'TRO_BRAND', pattern: /\bagent\s+provocateur\b/i, label: 'Agent Provocateur' },
  { category: 'TRO_BRAND', pattern: /\bthirdlove\b/i, label: 'ThirdLove' },
  { category: 'FDA_MEDICAL', pattern: /\b(?:cure|prevent|treat)s?\s+(?:uti|yeast\s+infection|vaginitis|eczema)\b/i, label: 'FDA医疗疾病治疗宣称' },
  { category: 'FDA_MEDICAL', pattern: /\blymphatic\s+drainage\b/i, label: 'FDA淋巴医疗宣称' }
];

// Gate 3: 主流内衣保广告权挡位下的「成人标触发词」(命中自动净化或阻断)
const ADULT_FLAG_REPLACE_RULES = [
  { pattern: /\berotic\b/gi, replacement: 'romantic', label: 'Erotic(成人标高危词)' },
  { pattern: /\bfetish\b/gi, replacement: 'fashion', label: 'Fetish(成人标高危词)' },
  { pattern: /\bnaughty\b/gi, replacement: 'charming', label: 'Naughty(成人标高危词)' },
  { pattern: /\bseductive\b/gi, replacement: 'flattering', label: 'Seductive(成人标擦边词)' },
  { pattern: /\bstripper\b/gi, replacement: 'party', label: 'Stripper(成人标高危词)' },
  { pattern: /\brole\s*play\b/gi, replacement: 'loungewear', label: 'Roleplay(成人标高危词)' }
];

const ADULT_FLAG_HARD_BLOCKS = [
  { pattern: /\bcrotchless\b|\bopen\s+crotch\b/i, label: 'Crotchless/开裆(必打Adult成人标禁广告)' },
  { pattern: /\bcupless\b|\bopen\s+cup\b|\bnippleless\b/i, label: 'Cupless/露点设计(必打Adult成人标禁广告)' },
  { pattern: /\bbdsm\b|\bbondage\b|\bdominatrix\b/i, label: 'BDSM/束缚成人词(必打Adult成人标)' },
  { pattern: /\bsex\s+(?:lingerie|toy|game|wear|outfit)\b|\bporno?\b|\borgasm\b/i, label: '显式Sex成人词(必打Adult成人标)' }
];

function sanitizeSingleText(text, riskMode = 'MAINSTREAM_AD_SAFE') {
  let out = String(text ?? '');
  const replacements = [];
  const hardBlocks = [];

  for (const rule of AUTO_REPLACE_RULES) {
    if (rule.pattern.test(out)) {
      rule.pattern.lastIndex = 0;
      out = out.replace(rule.pattern, rule.replacement);
      replacements.push({ category: rule.category, label: rule.label, replacedWith: rule.replacement });
    }
    rule.pattern.lastIndex = 0;
  }

  if (riskMode !== 'EXOTIC_RELAXED') {
    for (const rule of ADULT_FLAG_REPLACE_RULES) {
      if (rule.pattern.test(out)) {
        rule.pattern.lastIndex = 0;
        out = out.replace(rule.pattern, rule.replacement);
        replacements.push({ category: 'ANTI_ADULT_FLAG', label: rule.label, replacedWith: rule.replacement });
      }
      rule.pattern.lastIndex = 0;
    }
    for (const blk of ADULT_FLAG_HARD_BLOCKS) {
      if (blk.pattern.test(out)) {
        hardBlocks.push({ category: 'ANTI_ADULT_FLAG', label: blk.label });
      }
    }
  }

  for (const blk of HARD_BLOCK_PATTERNS) {
    if (blk.pattern.test(out)) {
      hardBlocks.push({ category: blk.category, label: blk.label });
    }
  }

  // 清理多余双空格与首尾空白
  out = out.replace(/\s{2,}/g, ' ').trim();
  return { text: out, replacements, hardBlocks };
}

function truncateAtWordBoundary(str, maxLen) {
  const clean = String(str ?? '').replace(/\s{2,}/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  let cut = clean.slice(0, maxLen);
  const lastBreak = Math.max(cut.lastIndexOf(' '), cut.lastIndexOf(','));
  if (lastBreak >= Math.floor(maxLen * 0.6)) {
    cut = cut.slice(0, lastBreak);
  }
  return cut.replace(/[\s,.;:-]+$/g, '').trim();
}

/**
 * 对整套店铺裂变 Listing 文案做内衣三合一风控清洗与闸门判定
 */
function inspectAndSanitizeListing(listing, options = {}) {
  const { subCategoryPreset = null } = options;
  const guardProfile = options.guardProfile || listing.guardProfile;
  const riskMode = guardProfile === 'EXOTIC_RELAXED' ? 'EXOTIC_RELAXED' : (options.riskMode || 'MAINSTREAM_AD_SAFE');
  const maxTitleChars = Number(options.titlePolicy?.maxChars ?? listing.titlePolicy?.maxChars) || 75;
  const general = ['GENERAL_TRO', 'EPA_FILTER'].includes(guardProfile);
  const sanitize = general ? (text) => sanitizeGeneralText(text, guardProfile) : (text) => sanitizeSingleText(text, riskMode);
  const allReplacements = [];
  const allHardBlocks = [];

  // 检查主流保广告挡位是否误选了 Exotic 节点
  if (!general && riskMode === 'MAINSTREAM_AD_SAFE' && subCategoryPreset?.isExotic) {
    allHardBlocks.push({
      field: 'subCategoryId',
      category: 'ANTI_ADULT_NODE',
      label: `当前店铺处于「主流保广告权」模式，禁止选用情趣成人节点 [${subCategoryPreset.label}]`
    });
  }

  const titleRes = sanitize(listing.enTitle || '');
  titleRes.replacements.forEach((r) => allReplacements.push({ field: '商品名称(Title)', ...r }));
  titleRes.hardBlocks.forEach((b) => allHardBlocks.push({ field: '商品名称(Title)', ...b }));

  const hlRes = sanitize(listing.enHighlights || '');
  hlRes.replacements.forEach((r) => allReplacements.push({ field: '商品亮点(Highlights)', ...r }));
  hlRes.hardBlocks.forEach((b) => allHardBlocks.push({ field: '商品亮点(Highlights)', ...b }));

  const cleanBullets = [];
  for (let i = 0; i < (listing.enBullets || []).length; i++) {
    const bRes = sanitize(listing.enBullets[i]);
    cleanBullets.push(bRes.text.slice(0, 480));
    bRes.replacements.forEach((r) => allReplacements.push({ field: `五点#${i + 1}`, ...r }));
    bRes.hardBlocks.forEach((b) => allHardBlocks.push({ field: `五点#${i + 1}`, ...b }));
  }

  const descRes = sanitize(listing.enDescription || '');
  descRes.replacements.forEach((r) => allReplacements.push({ field: '商品描述', ...r }));
  descRes.hardBlocks.forEach((b) => allHardBlocks.push({ field: '商品描述', ...b }));

  const stRes = sanitize(listing.enSearchTerms || '');
  stRes.replacements.forEach((r) => allReplacements.push({ field: '后台SearchTerms', ...r }));
  stRes.hardBlocks.forEach((b) => allHardBlocks.push({ field: '后台SearchTerms', ...b }));

  // 亚马逊美国站 2026 服饰双字段新规：商品名称 <= 75 字符、商品亮点 <= 125 字符、Search Terms < 249 Bytes
  const safeTitle = truncateAtWordBoundary(titleRes.text, maxTitleChars);
  const safeHighlights = (options.titlePolicy ?? listing.titlePolicy)?.hasHighlights === false ? '' : truncateAtWordBoundary(hlRes.text, 125);
  const safeSearchTerms = truncateUtf8Bytes(dedupWords(stRes.text), 245);

  return {
    passed: allHardBlocks.length === 0,
    sanitized: {
      enTitle: safeTitle,
      enHighlights: safeHighlights,
      enBullets: cleanBullets,
      enDescription: descRes.text.slice(0, 1950),
      enSearchTerms: safeSearchTerms
    },
    report: {
      riskMode,
      passed: allHardBlocks.length === 0,
      autoReplacedCount: allReplacements.length,
      hardBlockedCount: allHardBlocks.length,
      replacements: allReplacements,
      hardBlocks: allHardBlocks
    }
  };
}

// Hardlines claims are blocked rather than replaced by invented performance promises.
function sanitizeGeneralText(text, guardProfile) {
  let out = String(text ?? '');
  const replacements = [], hardBlocks = [];
  for (const rule of AUTO_REPLACE_RULES.filter(r => r.category === 'TRO_TRADEMARK' && !/Onesie/.test(r.label))) {
    rule.pattern.lastIndex = 0;
    const next = out.replace(rule.pattern, rule.replacement);
    if (next !== out) replacements.push({ category: rule.category, label: rule.label, replacedWith: rule.replacement });
    out = next;
  }
  for (const rule of HARD_BLOCK_PATTERNS) if (rule.pattern.test(out)) hardBlocks.push({ category: rule.category, label: rule.label });
  if (/\b(?:cures?|treats?|prevents?)\s+(?:cancer|diabetes|disease|infection|covid|arthritis)\b|\b(?:guaranteed|100%)\s+(?:cure|medical treatment)\b/i.test(out))
    hardBlocks.push({ category: 'FDA_MEDICAL', label: '未经核实的医疗宣称' });
  if (guardProfile === 'EPA_FILTER' && /\b(?:anti[-\s]?(?:bacterial|microbial|fungal)|bacteriostatic|germ[-\s]?proof|sterili[sz]\w*|disinfect\w*|(?:kill|remove|eliminate|destroy|inactivate|reduce)s?\s+(?:(?:up\s+to\s+)?\d+(?:\.\d+)?\s*%\s+(?:of\s+)?)?(?:bacteria|viruses?|germs|microbes|pathogens))\b/i.test(out))
    hardBlocks.push({ category: 'EPA_PESTICIDE', label: '杀菌/除病毒宣称需人工核验 EPA 合规依据' });
  return { text: out.replace(/\s{2,}/g, ' ').trim(), replacements, hardBlocks };
}

function dedupWords(str) {
  const seen = new Set();
  const out = [];
  for (const raw of String(str || '').toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/)) {
    const w = raw.trim();
    if (!w || w.length < 2 || seen.has(w)) continue;
    seen.add(w);
    out.push(w);
  }
  return out.join(' ');
}

function truncateUtf8Bytes(str, maxBytes) {
  const words = String(str || '').split(/\s+/).filter(Boolean);
  const kept = [];
  let bytes = 0;
  for (const w of words) {
    const add = Buffer.byteLength(kept.length ? ` ${w}` : w, 'utf-8');
    if (bytes + add > maxBytes) break;
    kept.push(w);
    bytes += add;
  }
  return kept.join(' ');
}

/**
 * 自适应解析尺码：自动识别「34B / 36DD 文胸下胸围+罩杯双控件」与「XS~5XL 常规字母码控件」
 */
function parseAndNormalizeAmzSize(rawSize, categoryProfile, gender = 'Female') {
  if (gender === 'GENERIC') {
    const clean = String(rawSize ?? '').trim();
    return { ok: true, mode: 'GENERIC', sizeValue: clean, displaySize: clean };
  }
  const s = String(rawSize || '').trim().toUpperCase();
  const rules = categoryProfile?.sizeSystemRules || {};
  const cupAliases = rules.braCupAliases || { AA: 'AA', A: 'A', B: 'B', C: 'C', D: 'D', DD: 'DD', E: 'DD', DDD: 'DDD', F: 'DDD', G: 'G' };

  // 1) 识别 32B / 34C / 36DD / 38DDD / 34D/DD 等文胸尺码
  const braMatch = /^(\d{2})\s*([A-H]{1,3})(?:\/[A-H]{1,3})?$/i.exec(s);
  if (braMatch) {
    const band = braMatch[1];
    const rawCup = braMatch[2].toUpperCase();
    const cup = cupAliases[rawCup] || rawCup;
    const isPlus = Number(band) >= 40;
    return {
      mode: 'BRA_BAND_CUP',
      sizeSystem: rules.apparelSizeSystem || 'US',
      ageRange: rules.defaultAgeRange || 'Adult',
      gender: gender || rules.defaultGender || 'Female',
      sizeClass: rules.braSizeClass || 'Cup Band',
      bodyType: isPlus ? 'Plus' : (rules.defaultBodyType || 'Regular'),
      bandSize: band,
      cupSize: cup,
      displaySize: `${band}${cup}`
    };
  }

  // 2) 常规字母码 S / M / L / XL / 2XL / 均码
  const alphaAliases = rules.alphaAliases || {
    XS: 'X-Small', S: 'Small', M: 'Medium', L: 'Large', XL: 'X-Large',
    XXL: 'XX-Large', '2XL': 'XX-Large', '3XL': '3X-Large', '4XL': '4X-Large', '5XL': '5X-Large',
    '均码': 'One Size', FREE: 'One Size', 'ONE SIZE': 'One Size'
  };
  const mappedAlpha = alphaAliases[s] || s || 'Medium';
  const isPlusAlpha = /^(XX-Large|2X|3X|4X|5X)/i.test(mappedAlpha);

  return {
    mode: 'ALPHA',
    sizeSystem: 'US',
    ageRange: 'Adult',
    gender: gender || 'Female',
    sizeClass: 'Alpha',
    bodyType: isPlusAlpha ? 'Plus' : 'Regular',
    heightType: 'Regular',
    sizeValue: mappedAlpha,
    displaySize: s.length <= 4 && /^[A-Z0-9]+$/.test(s) ? s : mappedAlpha
  };
}

const ENGLISH_COLOR_MAP_RULES = [
  { pattern: /\boff[-\s]?white\b/i, colorMap: 'Off White' },
  { pattern: /\b(black|onyx|ebony|jet|obsidian)\b/i, colorMap: 'Black' },
  { pattern: /\b(white|ivory|pearl|snow|cream)\b/i, colorMap: 'White' },
  { pattern: /\b(beige|nude|apricot|khaki|sand|tan|champagne|almond|oatmeal|taupe)\b/i, colorMap: 'Beige' },
  { pattern: /\b(red|crimson|ruby|scarlet|cherry|wine|burgundy|maroon|claret|bordeaux)\b/i, colorMap: 'Red' },
  { pattern: /\b(pink|blush|rose|coral|peach|magenta|fuchsia)\b/i, colorMap: 'Pink' },
  { pattern: /\bturquoise\b/i, colorMap: 'Turquoise' },
  { pattern: /\b(blue|navy|cobalt|sapphire|teal|cyan|aqua|indigo|sky)\b/i, colorMap: 'Blue' },
  { pattern: /\b(green|emerald|sage|olive|mint|forest|jade|lime)\b/i, colorMap: 'Green' },
  { pattern: /\b(purple|lavender|plum|lilac|violet|mauve|amethyst|orchid)\b/i, colorMap: 'Purple' },
  { pattern: /\bsilver\b/i, colorMap: 'Silver' },
  { pattern: /\b(grey|gray|ash|slate|charcoal)\b/i, colorMap: 'Grey' },
  { pattern: /\bbronze\b/i, colorMap: 'Bronze' },
  { pattern: /\b(brown|coffee|mocha|espresso|cocoa|camel|chocolate|chestnut)\b/i, colorMap: 'Brown' },
  { pattern: /\bgold\b/i, colorMap: 'Gold' },
  { pattern: /\b(yellow|lemon|mustard|amber|honey)\b/i, colorMap: 'Yellow' },
  { pattern: /\b(orange|rust|terracotta)\b/i, colorMap: 'Orange' },
  { pattern: /\b(clear|transparent)\b/i, colorMap: 'Clear' },
  { pattern: /\bmetallic\b/i, colorMap: 'Metallic' }
];

const EXTRA_CN_COMBO_TOKENS = {
  '酒红': 'Burgundy',
  '酒红色': 'Burgundy',
  '藏青': 'Navy',
  '宝蓝': 'Royal Blue',
  '杏色': 'Apricot',
  '卡其': 'Khaki',
  '咖色': 'Coffee',
  '肤色': 'Beige',
  '肤': 'Beige'
};

/**
 * 为不同店铺自动分配差异化英文颜色展示名，同时锁定亚马逊标准 Color Map
 * 支持：单色中文、纯英文色名（保留原英文并匹配官方 Color Map）、以及多色组合装（如 "黑+白" / "Black+White" / "3-Pack Black+White"）
 */
function resolveColorForStore(cnColor, storeIndex, categoryProfile) {
  const raw = String(cnColor ?? '').trim();
  if (!raw) {
    return { cnColor: '', enColor: '', colorMap: '' };
  }
  const dict = categoryProfile?.colorMapDictionary || {};
  const isAsciiOnly = (s) => /^[A-Za-z0-9\s\-+&/().]+$/.test(s);

  const countChineseColorHits = () => {
    const hits = new Set();
    for (const k of Object.keys(dict)) {
      if (raw.includes(k)) {
        hits.add(dict[k].colorMap || k);
      }
    }
    return hits.size;
  };

  const hasComboCue = /[+＋&]|拼|混|多色|\bmulti\b|\bpack\b/i.test(raw) || countChineseColorHits() >= 2;
  if (hasComboCue) {
    if (isAsciiOnly(raw)) {
      return { cnColor: raw, enColor: raw, colorMap: 'Multicolor' };
    }
    let translated = raw
      .replace(/(\d+)\s*(?:条|件|色|个|双)装/g, '$1-Pack ')
      .replace(/[＋]/g, '+')
      .replace(/[拼混]/g, '+');
    const tokenEntries = [];
    for (const [k, v] of Object.entries(dict)) {
      tokenEntries.push([k, EXTRA_CN_COMBO_TOKENS[k] || v.colorMap || k]);
    }
    for (const [k, v] of Object.entries(EXTRA_CN_COMBO_TOKENS)) {
      if (!dict[k]) tokenEntries.push([k, v]);
    }
    tokenEntries.sort((a, b) => b[0].length - a[0].length);
    for (const [cnTok, enTok] of tokenEntries) {
      if (translated.includes(cnTok)) {
        translated = translated.split(cnTok).join(` ${enTok} `);
      }
    }
    translated = translated
      .replace(/\s*\+\s*/g, '+')
      .replace(/\+{2,}/g, '+')
      .replace(/\s{2,}/g, ' ')
      .replace(/^\+|\+$/g, '')
      .trim();
    if (translated && isAsciiOnly(translated)) {
      return { cnColor: raw, enColor: translated, colorMap: 'Multicolor' };
    }
  }

  // 1) 中文单色精确 / 子串查表
  let hit = dict[raw];
  if (!hit) {
    const sortedEntries = Object.entries(dict).sort((a, b) => b[0].length - a[0].length);
    for (const [k, v] of sortedEntries) {
      if (raw.includes(k)) {
        hit = v;
        break;
      }
    }
  }
  if (hit) {
    const variants = Array.isArray(hit.variants) && hit.variants.length ? hit.variants : [hit.colorMap];
    const enColor = variants[storeIndex % variants.length].trim();
    return { cnColor: raw, enColor, colorMap: hit.colorMap };
  }

  // 2) 英文单色识别（保留用户输入英文名，匹配标准 Color Map）
  if (isAsciiOnly(raw)) {
    for (const rule of ENGLISH_COLOR_MAP_RULES) {
      if (rule.pattern.test(raw)) {
        return { cnColor: raw, enColor: raw, colorMap: rule.colorMap };
      }
    }
    return { cnColor: raw, enColor: raw, colorMap: 'Multicolor' };
  }

  // 3) 罕见非英文词兜底
  return { cnColor: raw, enColor: 'Classic Multi', colorMap: 'Multicolor' };
}

module.exports = {
  sanitizeSingleText,
  inspectAndSanitizeListing,
  inspectListingDraft: (draft, profile, options = {}) => inspectAndSanitizeListing(draft, options),
  parseAndNormalizeAmzSize,
  resolveColorForStore
};
