'use strict';

/**
 * 纯文本多店差异化 AI 裂变引擎（兼容 DeepSeek / 通义千问 / Gemini / OpenAI 等接口 + 零 Key 高保真规则裂变兜底）
 *
 * 严格红线：
 * 1. 纯文本输入（绝不上传客户私有原图给外部大模型，且严格基于表格已有事实生成，杜绝视觉胡编）；
 * 2. 一货多店裂变：每家店铺采用独立的叙事切入角、不同句式词序、不同异构 Seller SKU、不同展示色名与随机库存，但严格锁定表格人工定死的美金售价；
 * 3. 输出后强制过 `lingerie-guard.cjs` 内衣三合一风控硬闸门，写库并同步更新 `sku_mappings` 永久反查表。
 */
const crypto = require('node:crypto');
const { resolveCategoryBlueprint, resolveProductExecutionPlan } = require('./category-blueprint.cjs');
const {
  generateHeterogeneousSku,
  claimBarcodeForSku
} = require('./db.cjs');
const {
  inspectAndSanitizeListing,
  parseAndNormalizeAmzSize,
  resolveColorForStore
} = require('./lingerie-guard.cjs');

const STORE_PERSONA_ANGLES = [
  {
    name: '无痕亲肤日常派',
    leadAdj: ['Seamless Comfort', 'Soft Second-Skin', 'Everyday Smooth', 'Ultra-Soft Cloud'],
    bulletAnchors: ['SECOND-SKIN SOFTNESS', 'INVISIBLE UNDER CLOTHES', 'STAY-PUT COMFORT FIT', 'BREATHABLE ALL-DAY WEAR', 'EASY CARE & DURABLE']
  },
  {
    name: '高弹塑形剪裁派',
    leadAdj: ['Flattering Stretch', 'Flexible Contour', 'Lightweight Support', 'Tailored Smooth'],
    bulletAnchors: ['CONTOURED FLATTERING FIT', 'FOUR-WAY STRETCH FABRIC', 'NO-DIG GENTLE EDGES', 'LIGHTWEIGHT BREATHABILITY', 'VERSATILE WARDROBE STAPLE']
  },
  {
    name: '透气轻盈居家派',
    leadAdj: ['Breathable Airy', 'Featherlight Silky', 'Cooling Smooth', 'Gentle Stretch'],
    bulletAnchors: ['FEATHERLIGHT BREATHABLE FEEL', 'SMOOTH NO-SHOW SILHOUETTE', 'FLEXIBLE MOVE-WITH-YOU FIT', 'THOUGHTFUL CRAFTED DETAILS', 'WASH-AND-WEAR RELIABILITY']
  },
  {
    name: '精致蕾丝优雅派',
    leadAdj: ['Delicate Chic', 'Refined Smooth', 'Modern Classic', 'Graceful Fit'],
    bulletAnchors: ['REFINED MODERN DESIGN', 'SKIN-FRIENDLY FABRIC BLEND', 'COMFORTABLE SECURE FIT', 'ALL-SEASON BREATHABILITY', 'GENTLE CARE LONGEVITY']
  },
  {
    name: '全天候零束缚派',
    leadAdj: ['All-Day Ease', 'Zero-Pinch Soft', 'Effortless Fit', 'Silky Stretch'],
    bulletAnchors: ['ZERO-PINCH WAIST & EDGES', 'SILKY MOISTURE-BALANCED KNIT', 'FLATTERING NATURAL SHAPE', 'MADE FOR DAILY MOVEMENT', 'LONG-LASTING SHAPE RETENTION']
  }
];

const PRODUCT_NOUN_BY_SUBCAT = {
  active_leggings: ['Active Leggings', 'Workout Yoga Leggings', 'High-Waist Leggings', 'Compression Athletic Leggings', 'Seamless Fitness Tights'],
  everyday_bras: ['Everyday Bra', 'Comfort Bra', 'T-Shirt Bra', 'Full Coverage Bra', 'Daily Lounge Bra'],
  sports_bras: ['Workout Sports Bra', 'Athletic Lounge Bra', 'Yoga Support Bra', 'Active Fitness Bra', 'Training Crop Bra'],
  womens_panties: ['G-String Thong Panties', 'Seamless Thong Underwear', 'Low-Rise Thong Briefs', 'Lace G-String Panties', 'Intimate Thong Underpants'],
  shapewear_thigh_slimmers: ['Thigh Slimmer Shapewear', 'Tummy Control Shorts', 'High-Waist Thigh Shaper', 'Smoothing Shaper Shorts', 'Seamless Body Slimmer'],
  shapewear_bodysuits: ['Shapewear Bodysuit', 'Tummy Smoothing Shaper', 'Contouring Bodysuit', 'Sculpting Slip Shaper', 'Seamless Body Shaper'],
  chemises_negligees: ['Nightgown Chemise', 'Sleepwear Slip Dress', 'Lounge Nightdress', 'Soft Babydoll Sleepwear', 'Evening Lounge Slip'],
  bustiers_corsets: ['Bustier Corset Top', 'Boned Bodice Corset', 'Waist Cincher Bustier', 'Structured Corset Top', 'Lace-Up Bustier'],
  exotic_lingerie_sets: ['Lingerie Set', 'Boudoir Lingerie Two-Piece', 'Lace Intimate Set', 'Romantic Lingerie Outfit', 'Mesh Babydoll Set']
};

function randomIntBetween(min, max) {
  const lo = Math.ceil(Math.min(min, max));
  const hi = Math.floor(Math.max(min, max));
  if (hi <= lo) return lo;
  return lo + crypto.randomInt(hi - lo + 1);
}

/**
 * 内置零 Key 高保真规则裂变生成器（无大模型 Key 或接口离线时 100% 可跑通多店差异化英文文案）
 */
function buildHardlinesCopy(style, store, storeIdx, blueprint) {
  const english = v => String(v ?? '').trim().replace(/[^\x20-\x7e]/g, ' ').replace(/\s+/g,' ').trim();
  const noun = english(blueprint.enName || blueprint.label) || english(blueprint.productType.replace(/_/g, ' ')) || 'Product';
  const attrs = style.customAttributes || {};
  const fields = [...(blueprint.perProductRequiredFields || []), ...(blueprint.optionalFields || [])];
  const facts = fields.flatMap(f => {
    const raw = attrs[f.key];
    const value = english(raw && typeof raw === 'object' && !Array.isArray(raw) ? [raw.value, raw.unit].filter(Boolean).join(' ') : Array.isArray(raw) ? raw.join(', ') : raw);
    return value ? [{ label: english((f.amazonLabels || []).find(l => /^[\x20-\x7e]+$/.test(l)) || f.key.replace(/([a-z])([A-Z])/g,'$1 $2')), value }] : [];
  });
  const name = english(style.cnName);
  const points = english(style.sellingPointsCn);
  const rotated = facts.length ? [...facts.slice(storeIdx % facts.length), ...facts.slice(0, storeIdx % facts.length)] : [];
  const title = [store.brand_mode === 'GENERIC_EXEMPT' ? '' : store.brand_name, name || noun, ...rotated.map(f => f.value)].filter(Boolean).join(', ');
  const bulletFacts = rotated.map(f => f.label.toUpperCase() + ': ' + f.value);
  if (points) bulletFacts.push('PRODUCT DETAILS: ' + points);
  const safe = [
    'PRODUCT TYPE: ' + noun,
    'SPECIFICATIONS: Refer to the listed product dimensions and attributes before ordering.',
    'FIT CHECK: Compare the stated specifications with your application before purchase.',
    'SELECTION: Review the selected option and package quantity before checkout.',
    'PRODUCT INFORMATION: Refer to the product details for the supplied configuration.'
  ];
  return { provider: 'rule_template', enTitle: title, enHighlights: blueprint.titlePolicy.hasHighlights ? rotated.map(f => f.value).join(', ') : '',
    enBullets: [...bulletFacts, ...safe].slice(0,5),
    enDescription: [name || noun, ...facts.map(f => f.label + ': ' + f.value), points].filter(Boolean).join('. ') + '.',
    enSearchTerms: [noun, name, ...facts.map(f => f.value)].filter(Boolean).join(' ') };
}
function buildRuleBasedFissionCopy(style, store, storeIdx, categoryProfile, blueprint = null) {
  if (blueprint && blueprint.domainType !== 'APPAREL') return buildHardlinesCopy(style, store, storeIdx, blueprint);
  const angle = STORE_PERSONA_ANGLES[storeIdx % STORE_PERSONA_ANGLES.length];
  const preset = (categoryProfile?.subCategoryPresets || []).find((p) => p.id === style.subCategoryId);
  const fallbackNoun = preset?.enName || preset?.categoryPath?.slice(-1)?.[0] || '';
  const nouns = PRODUCT_NOUN_BY_SUBCAT[style.subCategoryId] || (fallbackNoun ? [fallbackNoun] : PRODUCT_NOUN_BY_SUBCAT.womens_panties);
  const mainNoun = nouns[storeIdx % nouns.length];
  const lead = angle.leadAdj[storeIdx % angle.leadAdj.length];

  const brandPrefix = store.brand_mode === 'GENERIC_EXEMPT' ? '' : `${store.brand_name} `;
  const genderWord = style.gender === 'Male' ? "Men's" : "Women's";
  const wireShort = (style.underwireType === 'Wire Free' || style.underwireType === 'Wire-Free')
    ? (storeIdx % 2 === 0 ? 'Wireless' : 'Wire-Free')
    : (style.underwireType === 'Wired' ? 'Underwire' : '');
  const riseTag = style.riseStyle ? `${style.riseStyle}` : '';
  const strapTag = style.strapType === 'Adjustable' ? 'Adjustable Strap' : '';
  const closureTag = style.closureType && style.closureType !== 'Pull-On' ? `${style.closureType} Closure` : '';
  const fabricText = style.fabricNormalized || '85% Nylon, 15% Spandex';

  const featureParts = [wireTagFromStyle(style, storeIdx), riseTag, strapTag, closureTag].filter(Boolean);

  // 2026 服饰类目双字段：商品名称 strict <= 75 字符（品牌+性别+核心定位词+品类核心词+可选简洁无钢圈标签）
  let enTitle = `${brandPrefix}${genderWord} ${lead} ${mainNoun}${wireShort ? ` ${wireShort}` : ''}`
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (enTitle.length > 75 && wireShort) {
    enTitle = `${brandPrefix}${genderWord} ${lead} ${mainNoun}`.replace(/\s{2,}/g, ' ').trim();
  }
  if (enTitle.length > 75) {
    enTitle = enTitle.slice(0, 75).replace(/\s+\S*$/, '').trim();
  }

  // 商品亮点 strict <= 125 字符：用短语逗号拼接材质、结构与场景，绝不写成整句、不重复标题词汇
  const highlightPools = [
    [fabricText, closureTag || 'Pull-On Fit', strapTag || 'Soft Straps', 'Full Coverage', 'Breathable Smooth Knit'],
    [fabricText, 'Four-Way Stretch', riseTag || 'Contour Support', 'No-Dig Edges', 'Daily Wear Comfort'],
    [fabricText, strapTag || 'Flexible Straps', closureTag || 'Easy Fit', 'Featherlight Airflow', 'Soft Touch'],
    [fabricText, 'Refined Silhouette', strapTag || 'Comfort Fit', 'Skin-Friendly Blend', 'All-Season Comfort'],
    [fabricText, 'Zero-Pinch Design', 'Moisture-Balanced Knit', closureTag || 'Smooth Finish', 'Daily Movement']
  ];
  const rawHighlightTags = highlightPools[storeIdx % highlightPools.length].filter(Boolean);
  let enHighlights = '';
  for (const tag of rawHighlightTags) {
    const candidate = enHighlights ? `${enHighlights}, ${tag}` : tag;
    if (candidate.length <= 125) {
      enHighlights = candidate;
    }
  }

  const anchors = angle.bulletAnchors;
  const enBullets = [
    `${anchors[0]}: Crafted from a smooth ${fabricText} blend that feels gentle against the skin without scratchy irritation during extended daily wear.`,
    `${anchors[1]}: Thoughtfully tailored ${mainNoun.toLowerCase()} silhouette lies flat under tees, dresses, or loungewear for a clean, no-bulk look.`,
    `${anchors[2]}: ${featureParts.length ? `Designed with ${featureParts.join(', ').toLowerCase()} to stay comfortably in place` : 'Flexible stretch recovery hugs your natural curves'} without rolling, digging, or pinching.`,
    `${anchors[3]}: Airy knit construction promotes comfortable airflow from morning errands to evening relaxation across all seasons.`,
    `${anchors[4]}: Recommended ${style.careNormalized.toLowerCase()} to preserve elasticity, color vibrancy, and shape wash after wash.`
  ];

  const enDescription = `Upgrade your everyday essentials with our ${genderWord} ${lead} ${mainNoun}. Made with ${fabricText}, this piece balances gentle stretch, reliable coverage, and breathable comfort. ${featureParts.length ? `Key construction details include ${featureParts.join(', ').toLowerCase()}. ` : ''}Care instructions: ${style.careNormalized}.`;

  const searchWords = [
    genderWord.replace("'s", 's').toLowerCase(),
    mainNoun.toLowerCase(),
    lead.toLowerCase(),
    wireShort.toLowerCase(),
    riseTag.toLowerCase(),
    'soft stretch breathable comfortable intimates loungewear everyday fit',
    style.subCategoryId === 'everyday_bras' || style.subCategoryId === 'sports_bras'
      ? 'wireless bralette support smooth cup no show'
      : 'seamless brief bikini hipster underwear soft waistband'
  ].join(' ');

  return {
    provider: 'rule_template',
    enTitle,
    enHighlights,
    enBullets,
    enDescription,
    enSearchTerms: searchWords
  };
}

function wireTagFromStyle(style, storeIdx) {
  if (style.underwireType === 'Wire Free' || style.underwireType === 'Wire-Free') return storeIdx % 2 === 0 ? 'Wireless' : 'Wire-Free';
  if (style.underwireType === 'Wired') return 'Underwire';
  return '';
}

/**
 * 调用 OpenAI 兼容纯文本大模型生成多店差异化英文 Listing 文案
 */
async function callLlmFissionCopy(style, store, storeIdx, settings, blueprint = null) {
  const apiKey = String(settings.llmApiKey || '').trim();
  const baseUrl = String(settings.llmBaseUrl || '').trim().replace(/\/+$/, '');
  const model = String(settings.llmModel || 'deepseek-chat').trim();
  if (!apiKey || !baseUrl) {
    return null;
  }

  const angle = STORE_PERSONA_ANGLES[storeIdx % STORE_PERSONA_ANGLES.length];
  const brandPrefix = store.brand_mode === 'GENERIC_EXEMPT' ? '(无品牌，标题开头禁止加品牌名)' : `标题开头使用品牌名 "${store.brand_name}"`;
  const adultRule = store.risk_mode === 'EXOTIC_RELAXED'
    ? '允许使用浪漫情趣服饰修饰词，但严禁出现任何他人注册商标与 EPA 杀菌/FDA 医疗宣称。'
    : '【严防成人标红线】严禁出现 erotic, fetish, crotchless, cupless, naughty, sex, roleplay, bdsm 等任何成人暗示词，确保100%符合亚马逊美国站主流日常内衣PPC广告规范！';

  const hardlines = blueprint && blueprint.domainType !== 'APPAREL';
  const systemPrompt = hardlines ? `You write US Amazon product listings for ${blueprint.label}. Use only supplied facts, translate Chinese to English, no invented specs or claims, no medical or pesticidal promises, no unrelated apparel terms. Title at most ${blueprint.titlePolicy.maxChars} characters. ${blueprint.titlePolicy.hasHighlights ? 'Highlights at most 125 characters.' : 'enHighlights must be empty.'} Return JSON only: enTitle, enHighlights, enBullets (5 strings), enDescription, enSearchTerms.` : [
    '你是资深亚马逊美国站（US）内衣类目英文文案专家。',
    '请严格基于用户提供的中文款式参数事实（严禁虚构表格未提及的配件、赠品或功能），为当前指定店铺撰写一套与其他店铺词序、句式切入角完全不同的地道英文 Listing。',
    '【合规死命令】：',
    '1. 严格遵循 2026 亚马逊美国站服饰双标题新规：enTitle(商品名称) 必须严格 <= 75 个字符（品牌+性别+核心款式+品类词）；enHighlights(商品亮点) 必须 <= 125 个字符，用逗号分隔短语说明材质/使用场景/结构特征，禁止写成完整句子，也不要重复 enTitle 中已有的词；',
    '2. 严禁出现 Velcro, Lycra, Onesie, Tencel, Skims, Spanx, Victoria\'s Secret 等任何品牌商标词；',
    '3. 严禁出现 Antibacterial, Antimicrobial, Anti-fungal, Kills bacteria/germs 等触发美国 EPA 农药下架的杀菌词；严禁直接写 100% Bamboo；',
    `4. ${adultRule}`,
    '5. 必须严格只输出合法 JSON 对象，格式为：{"enTitle":"...","enHighlights":"...","enBullets":["...","...","...","...","..."],"enDescription":"...","enSearchTerms":"..."}，不加任何解释文字。'
  ].join('\n');

  const userPrompt = JSON.stringify(hardlines ? { brandInstruction: brandPrefix, productFacts: { cnName: style.cnName, subCategoryId: style.subCategoryId, customAttributes: style.customAttributes, sellingPointsCn: style.sellingPointsCn }, copyAngle: storeIdx } : {
    storePersonaAngle: store.copy_angle || angle.name,
    bulletLeadStyleHint: angle.bulletAnchors,
    brandInstruction: brandPrefix,
    productFacts: {
      cnName: style.cnName,
      subCategoryId: style.subCategoryId,
      gender: style.gender,
      fabricType: style.fabricNormalized,
      careInstructions: style.careNormalized,
      underwireType: style.underwireType || undefined,
      closureType: style.closureType || undefined,
      strapType: style.strapType || undefined,
      riseStyle: style.riseStyle || undefined,
      sellingPointsCn: style.sellingPointsCn || undefined
    }
  });

  const endpoint = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      temperature: 0.78,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ]
    }),
    signal: AbortSignal.timeout(35000)
  });

  if (!resp.ok) {
    const errTxt = await resp.text().catch(() => '');
    throw new Error(`LLM 接口响应异常 (${resp.status}): ${errTxt.slice(0, 180)}`);
  }

  const data = await resp.json();
  let content = String(data?.choices?.[0]?.message?.content || '').trim();
  content = content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const jsonMatch = /\{[\s\S]*\}/.exec(content);
  if (!jsonMatch) {
    throw new Error('LLM 未返回有效 JSON 结构');
  }
  const parsed = JSON.parse(jsonMatch[0]);
  if (!parsed.enTitle || !Array.isArray(parsed.enBullets) || parsed.enBullets.length < 3) {
    throw new Error('LLM 返回字段不完整');
  }
  const fallbackHighlights = `${style.fabricNormalized || 'Soft Nylon Spandex'}, Breathable Stretch Knit, Smooth Daily Comfort`;
  return {
    provider: 'llm',
    enTitle: String(parsed.enTitle),
    enHighlights: hardlines ? (blueprint.titlePolicy.hasHighlights ? String(parsed.enHighlights || '') : '') : String(parsed.enHighlights || fallbackHighlights),
    enBullets: parsed.enBullets.slice(0, 5).map(String),
    enDescription: String(parsed.enDescription || ''),
    enSearchTerms: String(parsed.enSearchTerms || '')
  };
}

/**
 * 为指定款号向选定的 N 家店铺批量生成全套防关联裂变上架任务包（含异构 SKU、幂等领 UPC、三合一风控体检）
 */
async function generateStoreTasksForStyle({
  db,
  styleRow,
  targetStores,
  categoryProfile,
  settings,
  preferRuleFallbackOnError = true
}) {
  const colors = JSON.parse(styleRow.colors_json || '[]');
  const sizes = JSON.parse(styleRow.sizes_json || '[]');
  const priceMap = JSON.parse(styleRow.price_map_json || '{}');
  const subCatPreset = (categoryProfile.subCategoryPresets || []).find((p) => p.id === styleRow.sub_category_id)
    || categoryProfile.subCategoryPresets?.[0];

  const blueprint = resolveCategoryBlueprint(styleRow, { categoryProfile, settings });
  const hardlines = blueprint && blueprint.domainType !== 'APPAREL';
  const dynamic = blueprint && (!blueprint.isBuiltin || hardlines);
  const createdTasks = [];

  for (let sIdx = 0; sIdx < targetStores.length; sIdx++) {
    const store = targetStores[sIdx];

    // 检查是否已有该店任务（若已有则保留已绑定的异构父子 SKU 与已领用的 UPC，做到完全幂等重生成！）
    const prevTask = db.prepare(
      'SELECT * FROM store_tasks WHERE style_id = ? AND store_id = ?'
    ).get(styleRow.id, store.id);

    const prevVariantsMap = new Map();
    if (prevTask) {
      try {
        for (const pv of JSON.parse(prevTask.variants_json || '[]')) {
          prevVariantsMap.set(dynamic && pv.axisValues ? JSON.stringify(Object.entries(pv.sourceAxisValues || pv.axisValues).sort()) : `${pv.cnColor}::${pv.rawSize}`, pv);
        }
      } catch {}
    }

    // 递增店铺 SKU 流水号
    let storeSeq = store.sku_seq || 1;
    let parentSku = prevTask?.parent_sku;
    if (!parentSku) {
      parentSku = generateHeterogeneousSku(store.sku_mask, {
        storeId: store.id,
        seq: storeSeq,
        variantIdx: 0,
        seedStr: `${styleRow.style_no}|PARENT`
      });
      storeSeq++;
      db.prepare('UPDATE stores SET sku_seq = ? WHERE id = ?').run(storeSeq, store.id);
    }

    // 1) 若表格已填写现成英文文案，原样直用、彻底跳过自动改写与大模型生成；否则再走 LLM/内置规则引擎
    let extraFacts = {};
    try {
      extraFacts = JSON.parse(styleRow.extra_facts_json || '{}') || {};
    } catch {}
    const executionContext = { categoryProfile, settings, store, brandName: store.brand_mode === 'GENERIC_EXEMPT' ? 'Generic' : (String(store.brand_name || '').trim() || 'Generic') };
    const initialPlan = dynamic ? resolveProductExecutionPlan(blueprint, styleRow, executionContext) : null;
    const guardOptions = { riskMode: store.risk_mode, titlePolicy: blueprint?.titlePolicy,
      guardProfile: blueprint?.guardProfile === 'LINGERIE_AD_SAFE' && store.risk_mode === 'EXOTIC_RELAXED' ? 'EXOTIC_RELAXED' : blueprint?.guardProfile };
    const directBullets = Array.isArray(extraFacts.enBullets)
      ? extraFacts.enBullets.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 6)
      : [];
    const hasDirectCopy = Boolean(
      String(extraFacts.enTitle || '').trim() ||
      String(extraFacts.enHighlights || '').trim() ||
      directBullets.length ||
      String(extraFacts.enDescription || '').trim() ||
      String(extraFacts.enSearchTerms || '').trim()
    );

    let rawCopy = null;
    let llmFallbackWarning = '';
    if (hasDirectCopy) {
      rawCopy = {
        enTitle: String(extraFacts.enTitle || '').trim(),
        enHighlights: String(extraFacts.enHighlights || '').trim(),
        enBullets: directBullets,
        enDescription: String(extraFacts.enDescription || '').trim(),
        enSearchTerms: String(extraFacts.enSearchTerms || '').trim(),
        provider: 'excel-direct'
      };
    } else if (String(settings.llmApiKey || '').trim()) {
      try {
        rawCopy = await callLlmFissionCopy({
          styleNo: styleRow.style_no,
          cnName: styleRow.cn_name,
          subCategoryId: styleRow.sub_category_id,
          gender: styleRow.gender,
          fabricNormalized: styleRow.fabric_normalized,
          careNormalized: styleRow.care_normalized,
          underwireType: styleRow.underwire_type,
          closureType: styleRow.closure_type,
          strapType: styleRow.strap_type,
          riseStyle: styleRow.rise_style,
          sellingPointsCn: styleRow.selling_points_cn,
          customAttributes: extraFacts.customAttributes
        }, store, sIdx, settings, blueprint);
      } catch (err) {
        if (!preferRuleFallbackOnError) throw err;
        llmFallbackWarning = err.message;
      }
    }
    if (!rawCopy) {
      rawCopy = buildRuleBasedFissionCopy({
        styleNo: styleRow.style_no,
        cnName: styleRow.cn_name,
        subCategoryId: styleRow.sub_category_id,
        gender: styleRow.gender,
        fabricNormalized: styleRow.fabric_normalized,
        careNormalized: styleRow.care_normalized,
        underwireType: styleRow.underwire_type,
        closureType: styleRow.closure_type,
        strapType: styleRow.strap_type,
        riseStyle: styleRow.rise_style,
        sellingPointsCn: styleRow.selling_points_cn,
        customAttributes: extraFacts.customAttributes
      }, store, sIdx, categoryProfile, blueprint);
    }

    // 2) 过内衣三合一风控硬闸门（若指定竞品ASIN复制模式，保留全部文案风控，不按默认预设节点误拦）
    const referenceAsin = String(styleRow.reference_asin || '').trim().toUpperCase();
    const guardRes = inspectAndSanitizeListing(rawCopy, {
      ...guardOptions,
      subCategoryPreset: referenceAsin ? null : subCatPreset
    });
    if (llmFallbackWarning) {
      guardRes.report.llmFallbackWarning = llmFallbackWarning;
    }
    guardRes.report.copyProvider = rawCopy.provider;

    // 3) 组装父子多变体矩阵（支持颜色+尺码 / 仅颜色 / 仅尺码 / 无变体）
    const variants = [];
    let detectedSizeMode = hardlines ? 'GENERIC' : 'ALPHA';
    let vCounter = 1;
    const rawVarMode = String(extraFacts.variationMode || '').toUpperCase();
    const hasVariations = dynamic ? initialPlan.variationPlan.hasVariations : rawVarMode === 'NONE' ? false : (extraFacts.hasVariations !== false);
    const variationMode = !hasVariations
      ? 'NONE'
      : (['COLOR_ONLY', 'SIZE_ONLY', 'COLOR_SIZE'].includes(rawVarMode) ? rawVarMode : 'AUTO');

    const explicitList = Array.isArray(extraFacts.explicitVariants) && extraFacts.explicitVariants.length
      ? extraFacts.explicitVariants
      : null;
    let pairSource;
    if (explicitList) {
      pairSource = explicitList;
    } else if (colors.length && sizes.length) {
      pairSource = colors.flatMap((cnColor) =>
        sizes.map((rawSize) => ({
          color: cnColor,
          size: rawSize,
          priceUsd: Number(priceMap[`${cnColor}::${rawSize}`] ?? styleRow.base_price_usd ?? 0)
        }))
      );
    } else if (colors.length) {
      pairSource = colors.map((cnColor) => ({
        color: cnColor,
        size: extraFacts.fixedSize || '',
        priceUsd: Number(priceMap[`${cnColor}::`] ?? styleRow.base_price_usd ?? 0)
      }));
    } else if (sizes.length) {
      pairSource = sizes.map((rawSize) => ({
        color: extraFacts.fixedColor || '',
        size: rawSize,
        priceUsd: Number(priceMap[`::${rawSize}`] ?? styleRow.base_price_usd ?? 0)
      }));
    } else {
      pairSource = [{
        color: extraFacts.fixedColor || '',
        size: extraFacts.fixedSize || '',
        priceUsd: Number(styleRow.base_price_usd || 0)
      }];
    }

    if (dynamic) {
      const axes = initialPlan.variationPlan.axes;
      if (!hasVariations) {
        if (explicitList && explicitList.length > 1) throw new Error('单品不可包含多个子体');
        pairSource = [pairSource[0]];
      } else if (!explicitList) {
        let rows = [{}];
        for (const a of axes) {
          const raw = a.key === 'color' ? colors : a.key === 'size' ? sizes : extraFacts.customAttributes?.[a.key];
          const vals = Array.isArray(raw) ? raw : String(raw ?? '').split(/[,，、;；|]+/).map(x => x.trim()).filter(Boolean);
          if (!vals.length) throw new Error('缺少变体轴 ' + a.label);
          rows = rows.flatMap(row => vals.map(v => ({ ...row, [a.key]: v })));
        }
        pairSource = rows.map(axisValues => ({ axisValues, priceUsd: priceMap[JSON.stringify(axisValues)] ?? styleRow.base_price_usd }));
      }
      const keys = new Set();
      pairSource = pairSource.map(pair => {
        const av = {};
        for (const a of axes) {
          const value = pair.axisValues?.[a.key] ?? pair[a.key];
          if (value == null || !String(value).trim() || Array.isArray(value) || typeof value === 'object') throw new Error('缺少或无效的变体轴 ' + a.label);
          av[a.key] = value;
        }
        const key = JSON.stringify(Object.entries(av).sort());
        if (keys.has(key)) throw new Error('重复变体 ' + key);
        keys.add(key);
        return { ...pair, axisValues: av, color: av.color ?? pair.color ?? '', size: av.size ?? pair.size ?? '' };
      });
    }
    const storeColorCache = new Map();
    const usedEnColors = new Set();
    for (const pair of pairSource) {
      const cnColor = String(
        pair.color || (
          variationMode === 'SIZE_ONLY'
            ? (extraFacts.fixedColor || colors[0] || '')
            : (variationMode === 'COLOR_SIZE' || variationMode === 'AUTO'
              ? (colors[0] || '')
              : (extraFacts.fixedColor || ''))
        )
      ).trim();
      const rawSize = String(
        pair.size || (
          variationMode === 'COLOR_ONLY'
            ? (extraFacts.fixedSize || sizes[0] || '')
            : (variationMode === 'COLOR_SIZE' || variationMode === 'AUTO'
              ? (sizes[0] || '')
              : (extraFacts.fixedSize || ''))
        )
      ).trim();
      const key = dynamic ? JSON.stringify(Object.entries(pair.axisValues).sort()) : `${cnColor}::${rawSize}`;
      const prevV = prevVariantsMap.get(key);
      let colorObj = { cnColor: '', enColor: '', colorMap: '' };
      if (cnColor) {
        if (!storeColorCache.has(cnColor)) {
          const resolved = resolveColorForStore(cnColor, sIdx, categoryProfile);
          let uniqueEn = String(resolved.enColor || '').trim();
          if (uniqueEn && usedEnColors.has(uniqueEn.toLowerCase())) {
            const dictEntry = categoryProfile?.colorMapDictionary?.[cnColor]
              || Object.entries(categoryProfile?.colorMapDictionary || {}).find(([k]) => cnColor.includes(k))?.[1];
            const alt = Array.isArray(dictEntry?.variants)
              ? dictEntry.variants.find((v) => v && !usedEnColors.has(String(v).trim().toLowerCase()))
              : null;
            if (alt) {
              uniqueEn = String(alt).trim();
            } else {
              let suffix = 2;
              while (usedEnColors.has(`${uniqueEn} ${suffix}`.toLowerCase())) suffix++;
              uniqueEn = `${uniqueEn} ${suffix}`;
            }
          }
          if (uniqueEn) usedEnColors.add(uniqueEn.toLowerCase());
          storeColorCache.set(cnColor, { ...resolved, enColor: uniqueEn });
        }
        colorObj = storeColorCache.get(cnColor);
      }
      const sizeObj = rawSize ? parseAndNormalizeAmzSize(rawSize, categoryProfile, hardlines ? 'GENERIC' : styleRow.gender) : null;
      if (sizeObj?.mode === 'BRA_BAND_CUP') detectedSizeMode = 'BRA_BAND_CUP';

      const childSku = prevV?.childSku || generateHeterogeneousSku(store.sku_mask, {
        storeId: store.id,
        seq: storeSeq,
        variantIdx: vCounter,
        seedStr: `${styleRow.style_no}|${key}`
      });
      vCounter++;

      // 严格读取表格人工定死的美金售价，绝不自动改价
      const exactPrice = Number(pair.priceUsd || priceMap[key] || styleRow.base_price_usd || 0);
      const stockQty = prevV?.stockQty || randomIntBetween(store.stock_min, store.stock_max);

      const effectiveExempt = typeof pair.gtinExempt === 'boolean'
        ? pair.gtinExempt
        : (typeof extraFacts.gtinExempt === 'boolean'
          ? extraFacts.gtinExempt
          : (store.brand_mode !== 'BRAND_WITH_UPC'));

      let barcode = '';
      let barcodeType = '';
      if (!effectiveExempt) {
        const manualCode = String(pair.barcode || '').replace(/\s+/g, '');
        if (manualCode) {
          barcode = manualCode;
          barcodeType = manualCode.length === 13 ? 'EAN' : 'UPC';
        } else if (prevV?.barcode) {
          barcode = prevV.barcode;
          barcodeType = prevV.barcodeType || (barcode.length === 13 ? 'EAN' : 'UPC');
        } else {
          const claimed = claimBarcodeForSku(db, store.id, childSku, styleRow.style_no);
          barcode = claimed.barcode;
          barcodeType = claimed.barcodeType;
        }
      }

      let customTitle = '';
      const rawVarTitle = String(pair.variantTitle || '').trim();
      if (rawVarTitle) {
        const titleCheck = inspectAndSanitizeListing({ enTitle: rawVarTitle, enHighlights: '', enBullets: [], enDescription: '', enSearchTerms: '' }, {
          ...guardOptions,
          subCategoryPreset: referenceAsin ? null : subCatPreset
        });
        customTitle = String(titleCheck.sanitized.enTitle || rawVarTitle).slice(0, blueprint?.titlePolicy?.maxChars || 75).trim();
        if (!titleCheck.passed) {
          guardRes.passed = guardRes.report.passed = false;
          guardRes.report.hardBlocks.push(...titleCheck.report.hardBlocks);
          guardRes.report.hardBlockedCount = guardRes.report.hardBlocks.length;
        }
      }

      variants.push({
        childSku,
        ...(dynamic ? { axisValues: { ...pair.axisValues, ...(Object.hasOwn(pair.axisValues, 'color') ? { color: colorObj.enColor || pair.axisValues.color } : {}) },
          sourceAxisValues: pair.axisValues, imageGroupKey: String(pair.imageGroupKey || pair.axisValues[initialPlan.variationPlan.imageGroupAxisKey] || '__DEFAULT__') } : {}),
        cnColor,
        enColor: colorObj.enColor,
        colorMap: colorObj.colorMap,
        rawSize,
        sizeInfo: sizeObj,
        priceUsd: exactPrice,
        stockQty,
        gtinExempt: effectiveExempt,
        barcode,
        barcodeType,
        customTitle,
        conditionType: 'New'
      });
    }

    const uniqColors = new Set(variants.map((v) => v.cnColor).filter(Boolean));
    const uniqSizes = new Set(variants.map((v) => v.rawSize).filter(Boolean));
    let variationTheme = '';
    if (!hasVariations) {
      variationTheme = '';
    } else if (variationMode === 'COLOR_ONLY') {
      variationTheme = 'COLOR_NAME';
    } else if (variationMode === 'SIZE_ONLY') {
      variationTheme = 'SIZE_NAME';
    } else if (uniqColors.size > 1 && uniqSizes.size > 1) {
      variationTheme = 'COLOR_NAME/SIZE_NAME';
    } else if (uniqColors.size >= 1 && uniqSizes.size === 0) {
      variationTheme = 'COLOR_NAME';
    } else if (uniqSizes.size >= 1 && uniqColors.size === 0) {
      variationTheme = 'SIZE_NAME';
    } else if (uniqColors.size > 1) {
      variationTheme = 'COLOR_NAME';
    } else {
      variationTheme = 'SIZE_NAME';
    }

    const fixedColorRaw = String(
      extraFacts.fixedColor || ((variationTheme === 'SIZE_NAME' || !hasVariations) ? (variants[0]?.cnColor || '') : '')
    ).trim();
    const fixedColor = (variationTheme === 'SIZE_NAME' || !hasVariations) && fixedColorRaw
      ? resolveColorForStore(fixedColorRaw, sIdx, categoryProfile)
      : null;

    const fixedSizeRaw = String(
      extraFacts.fixedSize || ((variationTheme === 'COLOR_NAME' || !hasVariations) ? (variants[0]?.rawSize || '') : '')
    ).trim();
    const fixedSizeInfo = (variationTheme === 'COLOR_NAME' || !hasVariations) && fixedSizeRaw
      ? parseAndNormalizeAmzSize(fixedSizeRaw, categoryProfile, hardlines ? 'GENERIC' : styleRow.gender)
      : null;

    const styleNameBySubCat = {
      active_leggings: 'Leggings',
      everyday_bras: 'Everyday',
      sports_bras: 'Sports',
      womens_panties: 'Thong',
      shapewear_thigh_slimmers: 'Thigh Slimmer',
      shapewear_bodysuits: 'Shapewear',
      chemises_negligees: 'Nightgown',
      bustiers_corsets: 'Bustier',
      exotic_lingerie_sets: 'Lingerie'
    };

    const customStyleName = String(extraFacts.styleName || '').trim();
    const unitCountVal = Number(extraFacts.unitCount) > 0 ? Number(extraFacts.unitCount) : 0;
    const unitCountTypeVal = String(extraFacts.unitCountType || (unitCountVal > 0 ? 'Count' : '')).trim();
    const rawBat = extraFacts.batteriesRequired ?? extraFacts.customAttributes?.batteriesRequired;
    const batteriesRequiredBool = rawBat === true || /^(?:是|yes|true|1)$/i.test(String(rawBat ?? '').trim());
    const attributesObj = {
      referenceAsin,
      creationMode: referenceAsin ? 'COPY_ASIN' : 'PRESET_NODE',
      browseNodeId: subCatPreset?.browseNodeId || '',
      categoryPath: subCatPreset?.categoryPath || [],
      productType: subCatPreset?.productType || 'UNDERPANTS',
      itemType: subCatPreset?.itemType || 'bras',
      brandMode: store.brand_mode,
      brandName: store.brand_mode === 'GENERIC_EXEMPT' ? 'Generic' : (String(store.brand_name || '').trim() || 'Generic'),
      hasVariations,
      variationMode,
      fixedColor,
      fixedSizeInfo,
      gtinExempt: variants.length > 0 && variants.every((v) => v.gtinExempt),
      // 产品详情页 5 个软件自动填写的必填项
      modelName: styleRow.style_no,
      department: styleRow.gender === 'Male' ? 'Mens' : 'Womens',
      targetGender: styleRow.gender || 'Female',
      ageRangeDescription: styleRow.age_range || 'Adult',
      careInstructions: styleRow.care_normalized || 'Hand Wash Only',
      // 其余产品详情带 * 必填项严格读取表格，不做硬编码兜底
      fabricType: styleRow.fabric_normalized || '',
      styleName: customStyleName,
      styleNameCustom: Boolean(customStyleName),
      itemStyle: String(extraFacts.itemStyle || '').trim(),
      specialSize: String(extraFacts.specialSize || '').trim(),
      unitCount: unitCountVal,
      unitCountType: unitCountTypeVal,
      underwireType: styleRow.underwire_type || '',
      closureType: styleRow.closure_type || '',
      strapType: styleRow.strap_type || '',
      backStyle: String(extraFacts.backStyle || '').trim(),
      braDesign: String(extraFacts.braDesign || '').trim(),
      riseStyle: styleRow.rise_style || '',
      handlingTime: store.handling_time,
      merchantShippingGroup: store.shipping_template,
      countryOfOrigin: 'China',
      importDesignation: 'Imported',
      batteriesRequired: batteriesRequiredBool,
      packageDimensions: (() => {
        const pd = extraFacts.packageDimensions || {};
        const hasPkgLen = Number(pd.lengthCm) > 0 || Number(pd.widthCm) > 0 || Number(pd.heightCm) > 0;
        const hasPkgWt = Number(pd.weightKg) > 0;
        const usePkgInches = hasPkgLen && pd.lengthUnit === 'Inches';
        const usePkgPounds = hasPkgWt && pd.weightUnit === 'Pounds';
        return {
          lengthCm: Number(pd.lengthCm) > 0 ? Number(pd.lengthCm) : (usePkgInches ? 8.5 : 22),
          widthCm: Number(pd.widthCm) > 0 ? Number(pd.widthCm) : (usePkgInches ? 6.3 : 16),
          heightCm: Number(pd.heightCm) > 0 ? Number(pd.heightCm) : (usePkgInches ? 1.2 : 3),
          weightKg: Number(pd.weightKg) > 0 ? Number(pd.weightKg) : (usePkgPounds ? 0.33 : 0.15),
          ...(usePkgInches ? { lengthUnit: 'Inches' } : {}),
          ...(usePkgPounds ? { weightUnit: 'Pounds' } : {})
        };
      })(),
      ...(extraFacts.itemDimensions && (
        Number(extraFacts.itemDimensions.lengthCm) > 0 ||
        Number(extraFacts.itemDimensions.widthCm) > 0 ||
        Number(extraFacts.itemDimensions.heightCm) > 0 ||
        Number(extraFacts.itemDimensions.weightKg) > 0
      ) ? {
        itemDimensions: {
          lengthCm: Number(extraFacts.itemDimensions.lengthCm) > 0 ? Number(extraFacts.itemDimensions.lengthCm) : 0,
          widthCm: Number(extraFacts.itemDimensions.widthCm) > 0 ? Number(extraFacts.itemDimensions.widthCm) : 0,
          heightCm: Number(extraFacts.itemDimensions.heightCm) > 0 ? Number(extraFacts.itemDimensions.heightCm) : 0,
          weightKg: Number(extraFacts.itemDimensions.weightKg) > 0 ? Number(extraFacts.itemDimensions.weightKg) : 0,
          lengthUnit: extraFacts.itemDimensions.lengthUnit === 'Inches' ? 'Inches' : 'Centimeters',
          weightUnit: extraFacts.itemDimensions.weightUnit === 'Pounds' ? 'Pounds' : 'Kilograms'
        }
      } : {})
    };

    if (blueprint) {
      const selectedMode = !hasVariations ? 'NONE' : variationTheme === 'COLOR_NAME/SIZE_NAME' ? 'COLOR_SIZE' : variationTheme === 'COLOR_NAME' ? 'COLOR_ONLY' : 'SIZE_ONLY';
      const customAttrsForPlan = { ...(extraFacts.customAttributes || {}) };
      if (rawBat != null && customAttrsForPlan.batteriesRequired == null) {
        customAttrsForPlan.batteriesRequired = batteriesRequiredBool ? '是' : '否';
      }
      const planInput = { ...styleRow, variants, ...(!dynamic ? { variationMode: selectedMode, hasVariations } : {}), customAttributes: customAttrsForPlan,
        attributes: { ...attributesObj, ...(hardlines ? { productType: blueprint.productType || '', itemType: blueprint.itemType || '', browseNodeId: blueprint.browseNodeId || '', categoryPath: blueprint.categoryPath || [] } : {}),
          ...(dynamic ? { variationMode: hasVariations ? 'AUTO' : 'NONE', hasVariations, variationTheme: initialPlan.variationPlan.themeLabel } : { variationMode: selectedMode }) } };
      if (hardlines) {
        for (const k of ['department','targetGender','ageRangeDescription','careInstructions','fabricType','styleName','styleNameCustom','itemStyle','specialSize','underwireType','closureType','strapType','backStyle','braDesign','riseStyle','fixedColor','fixedSizeInfo','unitCount','unitCountType']) delete planInput.attributes[k];
      }
      const compiled = resolveProductExecutionPlan(blueprint, planInput, executionContext);
      Object.assign(attributesObj, compiled.attributes, { titlePolicy: compiled.titlePolicy, guardProfile: blueprint.guardProfile });
      if (hardlines) {
        for (const k of ['department','targetGender','ageRangeDescription','careInstructions','fabricType','styleName','styleNameCustom','itemStyle','specialSize','underwireType','closureType','strapType','backStyle','braDesign','riseStyle','fixedColor','fixedSizeInfo','unitCount','unitCountType'])
          if (!Object.hasOwn(compiled.attributes, k)) delete attributesObj[k];
      }
      if (dynamic) {
        variationTheme = compiled.variationTheme;
        detectedSizeMode = compiled.sizeMode || (hardlines ? 'GENERIC' : detectedSizeMode);
        if (compiled.missingRequiredFields.length) {
          guardRes.passed = guardRes.report.passed = false;
          guardRes.report.hardBlocks.push(...compiled.missingRequiredFields.map(f => ({ category: 'BLUEPRINT_REQUIRED', field: f.key, label: f.labelZh })));
          guardRes.report.hardBlockedCount = guardRes.report.hardBlocks.length;
        }
      }
    }
    const nextStatus = guardRes.passed ? 'DRAFT' : 'GUARD_BLOCKED';
    const now = new Date().toISOString();

    let taskId;
    if (prevTask) {
      db.prepare(`
        UPDATE store_tasks SET
          parent_sku = ?, sub_category_id = ?, variation_theme = ?, size_mode = ?,
          en_title = ?, en_highlights = ?, en_bullets_json = ?, en_description = ?, en_search_terms = ?,
          attributes_json = ?, variants_json = ?, guard_report_json = ?, guard_passed = ?,
          status = ?, updated_at = ?
        WHERE id = ?
      `).run(
        parentSku, styleRow.sub_category_id, variationTheme, detectedSizeMode,
        guardRes.sanitized.enTitle,
        guardRes.sanitized.enHighlights,
        JSON.stringify(guardRes.sanitized.enBullets),
        guardRes.sanitized.enDescription,
        guardRes.sanitized.enSearchTerms,
        JSON.stringify(attributesObj),
        JSON.stringify(variants),
        JSON.stringify(guardRes.report),
        guardRes.passed ? 1 : 0,
        nextStatus,
        now,
        prevTask.id
      );
      taskId = prevTask.id;
    } else {
      const ins = db.prepare(`
        INSERT INTO store_tasks (
          style_id, style_no, store_id, parent_sku, sub_category_id, variation_theme, size_mode,
          en_title, en_highlights, en_bullets_json, en_description, en_search_terms,
          attributes_json, variants_json, guard_report_json, guard_passed,
          status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        styleRow.id, styleRow.style_no, store.id, parentSku, styleRow.sub_category_id, variationTheme, detectedSizeMode,
        guardRes.sanitized.enTitle,
        guardRes.sanitized.enHighlights,
        JSON.stringify(guardRes.sanitized.enBullets),
        guardRes.sanitized.enDescription,
        guardRes.sanitized.enSearchTerms,
        JSON.stringify(attributesObj),
        JSON.stringify(variants),
        JSON.stringify(guardRes.report),
        guardRes.passed ? 1 : 0,
        nextStatus,
        now, now
      );
      taskId = Number(ins.lastInsertRowid);
    }

    // 4) 写入全店铺异构 SKU ↔ 工厂原款号永久双向反查表
    const upsertMapStmt = db.prepare(`
      INSERT INTO sku_mappings (
        store_id, store_name, task_id, seller_sku, is_parent, parent_sku,
        style_no, cn_color, en_color, color_map, raw_size, amz_size_json,
        price_usd, stock_qty, barcode, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(store_id, seller_sku) DO UPDATE SET
        store_name = excluded.store_name,
        task_id = excluded.task_id,
        en_color = excluded.en_color,
        price_usd = excluded.price_usd,
        stock_qty = excluded.stock_qty,
        barcode = excluded.barcode
    `);

    db.exec('BEGIN IMMEDIATE');
    try {
      upsertMapStmt.run(
        store.id, store.store_name, taskId, parentSku, 1, parentSku,
        styleRow.style_no, '', '', '', '', '{}',
        Number(styleRow.base_price_usd || 0), 0, '', now
      );
      for (const v of variants) {
        upsertMapStmt.run(
          store.id, store.store_name, taskId, v.childSku, 0, parentSku,
          styleRow.style_no, v.cnColor, v.enColor, v.colorMap, v.rawSize, JSON.stringify(v.sizeInfo || {}),
          v.priceUsd, v.stockQty, v.barcode || '', now
        );
      }
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch {}
      throw err;
    }

    createdTasks.push(db.prepare('SELECT * FROM store_tasks WHERE id = ?').get(taskId));
  }

  return createdTasks;
}

module.exports = {
  STORE_PERSONA_ANGLES,
  buildRuleBasedFissionCopy,
  callLlmFissionCopy,
  generateStoreTasksForStyle
};
