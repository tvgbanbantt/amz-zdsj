'use strict';

/**
 * 竞品 ASIN 类目自动读取与中英翻译助手
 * 1. 从亚马逊前台商品页提取顶部面包屑类目路径 (#wayfinding-breadcrumbs_feature_div) 与 Browse Node ID；
 * 2. 若遇到 CAPTCHA / 反爬拦截，明确返回 blocked 提示，绝不绕过验证；
 * 3. 内置常见美国站服饰/内衣节点中英对照词典，自动填充中文品名、英文品名、中英完整路径与尺码制式。
 */

const EN_TO_ZH_NODE_MAP = {
  'Clothing, Shoes & Jewelry': '服饰鞋包',
  Women: '女士',
  Men: '男士',
  Clothing: '服装',
  Active: '运动服饰',
  'Activewear': '运动服饰',
  Leggings: '打底裤',
  'Lingerie, Sleep & Lounge': '内衣睡衣家居服',
  Lingerie: '内衣',
  Bras: '文胸',
  'Everyday Bras': '日常文胸',
  'Sports Bras': '运动文胸',
  'Minimizer Bras': '显瘦文胸',
  'Push-Up Bras': '聚拢文胸',
  'Strapless Bras': '无肩带文胸',
  'Bralettes': '无钢圈背心式文胸',
  Panties: '女士内裤',
  'G-Strings & Thongs': '丁字裤',
  Bikinis: '比基尼内裤',
  Briefs: '高腰三角裤',
  Boyshorts: '平角安全裤',
  Hipsters: '低腰内裤',
  'Control Panties': '收腹内裤',
  Shapewear: '塑身衣',
  'Thigh Slimmers': '束腿塑身裤',
  'Bodysuits': '连体塑身衣',
  'Waist Cinchers': '束腰带',
  'Control Slips': '塑身衬裙',
  'Chemises & Negligees': '吊带睡裙',
  'Sleep & Lounge': '睡衣家居服',
  'Nightgowns & Sleepshirts': '睡裙',
  'Pajama Sets': '睡衣套装',
  'Robes': '睡袍',
  'Bustiers & Corsets': '束胸衣/马甲',
  'Lingerie Sets': '内衣套装',
  'Bodystockings': '连体网袜',
  'Novelty & More': '新奇特服饰',
  'Exotic Apparel': '情趣服饰',
  'Clothing Sets': '服装套装',
  Skirts: '半身裙',
  Tops: '上衣',
  Dresses: '连衣裙',
  'Socks & Hosiery': '袜类',
  'Camisoles & Tanks': '打底吊带背心',
  'Thermal Underwear': '保暖内衣',
  'Baby Dolls & Chemises': '娃娃装吊带睡裙',
  'Babydolls, Chemises & Negligees': '娃娃装与吊带睡裙',
  'Teddies & Bodysuits': '连体情调内衣',
  Underwear: '贴身内衣',
  'Garters & Garter Belts': '吊袜带',
  'Lingerie Accessories': '内衣配件',
  Slips: '衬裙',
  'Half Slips': '半身衬裙',
  'Full Slips': '全身衬裙',
  Camisoles: '吊带背心',
  'T-Shirt Bras': 'T恤无痕文胸',
  'Adhesive Bras': '隐形粘贴文胸',
  'Nursing & Maternity Bras': '哺乳孕妇文胸',
  Maternity: '孕妇装',
  'Plus-Size': '大码',
  Petite: '娇小码',
  Boxers: '宽松平角内裤',
  'Boxer Briefs': '紧身平角内裤',
  Trunks: '低腰平角内裤',
  Jockstraps: '后空丁字裤',
  'Bikini Briefs': '比基尼三角裤',
  Thongs: '丁字裤',
  Stockings: '长筒袜',
  'Thigh Highs': '过膝长袜',
  Corsets: '束腰马甲',
  Costumes: '角色扮演服',
  Swimwear: '泳装',
  'Swimsuits & Cover Ups': '泳装与防晒罩衫',
  // 亚马逊美国站一级大类与高频硬百货类目节点
  'Tools & Home Improvement': '工具与家居装修',
  Hardware: '五金配件',
  'Furniture Hardware': '家具五金',
  'Furniture Legs': '家具腿',
  'Table Legs': '桌腿',
  'Sofa Legs': '沙发腿',
  'Cabinet Hardware': '橱柜五金',
  'Door Hardware': '门用五金',
  'Power & Hand Tools': '电动与手动工具',
  'Hand Tools': '手动工具',
  'Power Tools': '电动工具',
  'Building Supplies': '建材用品',
  Electrical: '电工电气',
  'Light Bulbs': '灯泡',
  'Lighting & Ceiling Fans': '灯具与吊扇',
  'Rough Plumbing': '管道五金',
  'Kitchen & Bath Fixtures': '厨卫洁具',
  'Safety & Security': '安全防护',
  'Measuring & Layout Tools': '测量与定位工具',
  'Paint, Wall Treatments & Supplies': '油漆与墙面用品',
  'Home & Kitchen': '家居与厨房',
  'Kitchen & Dining': '厨房与餐饮',
  'Kitchen Utensils & Gadgets': '厨房小工具',
  'Cookware': '锅具',
  'Bakeware': '烘焙用具',
  'Storage & Organization': '收纳整理',
  'Home Storage & Organization': '家居收纳整理',
  'Kitchen Storage & Organization': '厨房收纳整理',
  'Closet Storage & Organization': '衣柜收纳整理',
  Furniture: '家具',
  'Living Room Furniture': '客厅家具',
  'Bedroom Furniture': '卧室家具',
  'Home Office Furniture': '书房办公家具',
  'Dining Room Furniture': '餐厅家具',
  'Entryway Furniture': '玄关家具',
  Bedding: '床上用品',
  Bath: '卫浴用品',
  'Bathroom Accessories': '浴室配件',
  'Home Décor Products': '家居装饰',
  'Home Decor Products': '家居装饰',
  'Home Decor': '家居装饰',
  'Wall Art': '墙面装饰画',
  'Candles & Holders': '蜡烛与烛台',
  'Curtains & Drapes': '窗帘',
  'Rugs, Pads & Protectors': '地毯与防滑垫',
  'Vacuum Cleaners & Floor Care': '吸尘器与地面清洁',
  'Heating, Cooling & Air Quality': '冷暖与空气净化',
  'Irons & Steamers': '熨斗与挂烫机',
  'Water Filtration & Softeners': '净水与软水设备',
  'Water Filters': '净水滤芯',
  'Replacement Water Filters': '替换净水滤芯',
  'Under-Sink & Countertop Filtration': '厨下与台面净水过滤',
  'Refrigerator Water Filters': '冰箱滤芯',
  'Pitcher Water Filters': '滤水壶滤芯',
  'Faucet Mount Water Filters': '水龙头过滤器',
  'Water Purification': '净水过滤',
  'Sports & Outdoors': '运动与户外',
  'Sports & Fitness': '运动健身',
  'Exercise & Fitness': '运动器材',
  'Outdoor Recreation': '户外休闲',
  'Camping & Hiking': '露营与徒步',
  'Cycling': '骑行',
  'Hunting & Fishing': '狩猎与垂钓',
  Hunting: '狩猎',
  'Hunting Accessories': '狩猎配件',
  'Camouflage Accessories': '迷彩配件',
  'Gun & Rifle Accessories': '枪械配件',
  Fishing: '垂钓',
  'Water Sports': '水上运动',
  'Team Sports': '团队运动',
  Golf: '高尔夫',
  'Fan Shop': '球迷周边',
  'Patio, Lawn & Garden': '庭院草坪与园艺',
  'Patio Furniture & Accessories': '户外庭院家具及配件',
  'Gardening & Lawn Care': '园艺与草坪护理',
  'Outdoor Power Tools': '户外电动工具',
  'Grills & Outdoor Cooking': '烧烤与户外烹饪',
  'Pest Control': '驱虫灭害',
  'Pools, Hot Tubs & Supplies': '泳池与温泉配件',
  'Beauty & Personal Care': '美妆与个护',
  'Skin Care': '面部护肤',
  'Hair Care': '护发美发',
  'Makeup': '彩妆',
  'Fragrance': '香水',
  'Personal Care': '个人护理',
  'Shave & Hair Removal': '剃须与脱毛',
  'Tools & Accessories': '工具与配件',
  'Health & Household': '健康与家庭护理',
  'Household Supplies': '家居日用',
  'Household Cleaning': '家居清洁',
  'Health Care': '健康护理',
  'Medical Supplies & Equipment': '医疗护理器械',
  'Vitamins & Dietary Supplements': '营养保健品',
  'Baby & Child Care': '婴幼儿护理',
  'Sexual Wellness': '两性健康',
  'Pet Supplies': '宠物用品',
  Dogs: '狗狗用品',
  'Dog Supplies': '狗狗用品',
  Cats: '猫咪用品',
  'Cat Supplies': '猫咪用品',
  'Fish & Aquatic Pets': '水族用品',
  Birds: '鸟类用品',
  'Small Animals': '小宠用品',
  Automotive: '汽车用品',
  'Car Care': '汽车美容养护',
  'Exterior Accessories': '汽车外饰配件',
  'Interior Accessories': '汽车内饰配件',
  'Lights & Lighting Accessories': '车灯及配件',
  'Replacement Parts': '替换配件',
  'Tools & Equipment': '汽修工具与设备',
  'Motorcycle & Powersports': '摩托车及配件',
  'Car Electronics & Accessories': '车载电子及配件',
  Electronics: '电子产品',
  'Accessories & Supplies': '配件与耗材',
  'Camera & Photo': '摄影摄像',
  'Computers & Accessories': '电脑与配件',
  'Headphones, Earbuds & Accessories': '耳机与配件',
  'Home Audio': '家庭音响',
  'Portable Audio & Video': '便携音视频',
  'Television & Video': '电视与影音',
  'Wearable Technology': '智能穿戴',
  'Cell Phones & Accessories': '手机与配件',
  'Cases, Holsters & Sleeves': '手机保护壳与套',
  'Chargers & Power Adapters': '充电器与电源适配器',
  'Screen Protectors': '屏幕保护膜',
  'Office Products': '办公用品',
  'Office & School Supplies': '办公与学习用品',
  'Office Electronics': '办公电子设备',
  'Office Furniture & Lighting': '办公家具与照明',
  'Toys & Games': '玩具与游戏',
  'Action Figures & Statues': '手办与模型',
  'Arts & Crafts': '手工艺术玩具',
  'Building Toys': '积木玩具',
  'Dolls & Accessories': '玩偶与配件',
  'Games & Accessories': '桌游与益智游戏',
  'Puzzles': '拼图',
  'Baby Products': '母婴用品',
  'Baby Gear': '婴儿出行装备',
  'Feeding': '喂养用品',
  'Nursery': '婴儿房用品',
  'Diapering': '纸尿裤与护理',
  'Industrial & Scientific': '工业与科研',
  'Fasteners': '紧固件',
  'Lab & Scientific Products': '实验室与科研用品',
  'Occupational Health & Safety Products': '职业防护用品',
  'Packaging & Shipping Supplies': '包装与物流耗材',
  'Material Handling Products': '物料搬运设备',
  'Arts, Crafts & Sewing': '艺术手工与缝纫',
  'Sewing': '缝纫用品',
  'Knitting & Crochet': '编织与钩针',
  'Beading & Jewelry Making': '串珠与饰品制作',
  'Painting, Drawing & Art Supplies': '绘画美术用品',
  'Scrapbooking & Stamping': '手账与印章',
  Appliances: '家用电器',
  'Small Kitchen Appliances': '厨房小家电',
  'Large Appliances': '大家电',
  'Parts & Accessories': '零配件',
  'Grocery & Gourmet Food': '食品与生鲜',
  'Musical Instruments': '乐器',
  'Luggage & Travel Gear': '箱包与旅行装备',
  'Shoes': '鞋靴',
  'Jewelry': '珠宝首饰',
  'Watches': '手表',
  'Handbags & Wallets': '手袋与钱包',
  'Video Games': '电子游戏',
  Books: '图书',
  'Collectibles & Fine Art': '收藏品与艺术品',
  'Handmade Products': '手工艺品',
  'Gift Cards': '礼品卡',
  Accessories: '配件'
};

const EN_TO_ZH_WORD_MAP = {
  accessories: '配件',
  accessory: '配件',
  apparel: '服饰',
  appliance: '电器',
  appliances: '电器',
  art: '艺术',
  arts: '艺术',
  audio: '音频',
  auto: '汽车',
  automotive: '汽车',
  baby: '母婴',
  bag: '包袋',
  bags: '包袋',
  bath: '卫浴',
  bathroom: '浴室',
  bed: '床',
  bedding: '床品',
  bedroom: '卧室',
  belt: '腰带',
  belts: '腰带',
  bike: '自行车',
  bicycle: '自行车',
  bottle: '水瓶',
  bottles: '水瓶',
  box: '盒',
  boxes: '盒',
  bracket: '支架',
  brackets: '支架',
  brush: '刷',
  brushes: '刷',
  bulb: '灯泡',
  bulbs: '灯泡',
  cabinet: '橱柜',
  cabinets: '橱柜',
  cable: '线缆',
  cables: '线缆',
  camera: '相机',
  camouflage: '迷彩',
  camping: '露营',
  car: '汽车',
  care: '护理',
  case: '保护壳',
  cases: '保护壳',
  cat: '猫咪',
  cats: '猫咪',
  ceiling: '吸顶',
  chair: '椅子',
  chairs: '椅子',
  charger: '充电器',
  chargers: '充电器',
  cleaning: '清洁',
  closet: '衣柜',
  clothing: '服装',
  coffee: '咖啡',
  computer: '电脑',
  computers: '电脑',
  cooking: '烹饪',
  cooling: '制冷',
  cover: '保护套',
  covers: '保护套',
  craft: '手工',
  crafts: '手工',
  cup: '杯',
  cups: '杯',
  curtain: '窗帘',
  curtains: '窗帘',
  cycling: '骑行',
  decor: '装饰',
  decoration: '装饰',
  desk: '书桌',
  dining: '餐饮',
  dog: '狗狗',
  dogs: '狗狗',
  door: '门用',
  doors: '门用',
  drawer: '抽屉',
  drawers: '抽屉',
  equipment: '设备',
  exercise: '运动',
  exterior: '外饰',
  fan: '风扇',
  fans: '风扇',
  fastener: '紧固件',
  fasteners: '紧固件',
  filter: '滤芯',
  filters: '滤芯',
  filtration: '过滤',
  fishing: '垂钓',
  fitness: '健身',
  fixture: '洁具',
  fixtures: '洁具',
  floor: '地板',
  food: '食品',
  frame: '框架',
  frames: '框架',
  furniture: '家具',
  gadget: '小工具',
  gadgets: '小工具',
  game: '游戏',
  games: '游戏',
  garden: '园艺',
  gardening: '园艺',
  gear: '装备',
  glass: '玻璃',
  gloves: '手套',
  golf: '高尔夫',
  grill: '烧烤炉',
  grills: '烧烤炉',
  hair: '美发',
  hand: '手动',
  handbag: '手袋',
  handbags: '手袋',
  handle: '把手',
  handles: '把手',
  hardware: '五金',
  headphone: '耳机',
  headphones: '耳机',
  health: '健康',
  heating: '取暖',
  hiking: '徒步',
  hinge: '铰链',
  hinges: '铰链',
  holder: '支架',
  holders: '支架',
  home: '家居',
  hook: '挂钩',
  hooks: '挂钩',
  household: '家用',
  hunting: '狩猎',
  improvement: '装修',
  indoor: '室内',
  industrial: '工业',
  interior: '内饰',
  jewelry: '首饰',
  kids: '儿童',
  kit: '套装',
  kits: '套装',
  kitchen: '厨房',
  knob: '拉手',
  knobs: '拉手',
  lamp: '灯',
  lamps: '灯',
  lawn: '草坪',
  leg: '腿',
  legs: '腿',
  light: '灯',
  lighting: '照明',
  lights: '灯具',
  living: '客厅',
  lock: '锁具',
  locks: '锁具',
  luggage: '箱包',
  makeup: '彩妆',
  mat: '垫',
  mats: '垫',
  measuring: '测量',
  men: '男士',
  mount: '支架',
  mounts: '支架',
  mounting: '安装',
  mug: '马克杯',
  mugs: '马克杯',
  music: '音乐',
  musical: '乐器',
  office: '办公',
  organization: '整理',
  organizer: '收纳盒',
  organizers: '收纳盒',
  outdoor: '户外',
  outdoors: '户外',
  packaging: '包装',
  pad: '护垫',
  pads: '护垫',
  paint: '油漆',
  part: '配件',
  parts: '配件',
  patio: '庭院',
  personal: '个人',
  pet: '宠物',
  pets: '宠物',
  phone: '手机',
  phones: '手机',
  photo: '摄影',
  pillow: '枕头',
  pillows: '枕头',
  plumbing: '管道',
  pool: '泳池',
  pools: '泳池',
  portable: '便携',
  power: '电动',
  product: '产品',
  products: '用品',
  protection: '防护',
  protector: '保护器',
  protectors: '保护器',
  pull: '拉手',
  pulls: '拉手',
  purification: '净化',
  purifier: '净化器',
  rack: '置物架',
  racks: '置物架',
  replacement: '替换',
  room: '房间',
  rug: '地毯',
  rugs: '地毯',
  safety: '安全',
  school: '学习',
  scientific: '科研',
  screen: '屏幕',
  screw: '螺丝',
  screws: '螺丝',
  seat: '座椅',
  security: '安防',
  set: '套装',
  sets: '套装',
  sewing: '缝纫',
  shelf: '置物架',
  shelves: '置物架',
  shoe: '鞋靴',
  shoes: '鞋靴',
  shower: '淋浴',
  sink: '水槽',
  skin: '护肤',
  sleep: '睡眠',
  small: '小型',
  sofa: '沙发',
  sport: '运动',
  sports: '运动',
  stand: '支架',
  stands: '支架',
  storage: '收纳',
  supplies: '用品',
  supply: '用品',
  support: '支撑',
  supports: '支撑',
  table: '桌子',
  tables: '桌子',
  tea: '茶具',
  tool: '工具',
  tools: '工具',
  towel: '毛巾',
  towels: '毛巾',
  toy: '玩具',
  toys: '玩具',
  travel: '旅行',
  tray: '托盘',
  trays: '托盘',
  utensil: '用具',
  utensils: '用具',
  video: '视频',
  wall: '墙面',
  wallet: '钱包',
  wallets: '钱包',
  watch: '手表',
  watches: '手表',
  water: '净水',
  wear: '穿戴',
  window: '窗户',
  women: '女士',
  wood: '木制',
  wooden: '木制',
  work: '工作',
  workshop: '车间'
};

function normalizeLookupText(str) {
  return String(str || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const EN_TO_ZH_NODE_MAP_LOWER = Object.fromEntries(
  Object.entries(EN_TO_ZH_NODE_MAP).flatMap(([k, v]) => {
    const low = k.toLowerCase();
    const ascii = normalizeLookupText(k).toLowerCase();
    return ascii && ascii !== low ? [[low, v], [ascii, v]] : [[low, v]];
  })
);

function hasChineseText(str) {
  return /[\u4e00-\u9fff]/.test(String(str || ''));
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&rsaquo;/g, '›')
    .replace(/\s+/g, ' ')
    .trim();
}

function isAmazonCaptchaHtml(html) {
  const s = String(html || '');
  return (
    /validateCaptcha/i.test(s) ||
    /Type the characters you see in this image/i.test(s) ||
    /Sorry, we just need to make sure you're not a robot/i.test(s)
  );
}

function translateWordsFallback(phrase) {
  const cleaned = normalizeLookupText(phrase).replace(/['’]s\b/gi, '');
  if (!cleaned) return '';
  const direct = EN_TO_ZH_NODE_MAP_LOWER[cleaned.toLowerCase()];
  if (direct) return direct;
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 5) return '';
  const mapped = [];
  for (const w of words) {
    const lw = w.toLowerCase().replace(/[^a-z0-9-]/g, '');
    if (!lw || /^(?:for|of|in|on|with|to|by|the|a|an)$/.test(lw)) continue;
    const hit = EN_TO_ZH_WORD_MAP[lw]
      || (lw.endsWith('s') && EN_TO_ZH_WORD_MAP[lw.slice(0, -1)])
      || (lw.endsWith('es') && EN_TO_ZH_WORD_MAP[lw.slice(0, -2)]);
    if (!hit) return '';
    if (mapped.at(-1) !== hit) mapped.push(hit);
  }
  return mapped.length ? mapped.join('') : '';
}

function lookupZhSegment(seg) {
  const s = String(seg || '').trim();
  if (!s) return '';
  if (hasChineseText(s)) return s;
  if (EN_TO_ZH_NODE_MAP[s]) return EN_TO_ZH_NODE_MAP[s];
  const normalized = normalizeLookupText(s);
  const lowerHit = EN_TO_ZH_NODE_MAP_LOWER[s.toLowerCase()] || EN_TO_ZH_NODE_MAP_LOWER[normalized.toLowerCase()];
  if (lowerHit) return lowerHit;
  const stripped = normalized.replace(/^(Women's|Men's)\s+/i, '').trim();
  const strippedHit = EN_TO_ZH_NODE_MAP[stripped] || EN_TO_ZH_NODE_MAP_LOWER[stripped.toLowerCase()];
  if (strippedHit) return strippedHit;

  // 对带 & / and / 逗号 的组合类目尝试分段组合翻译（如 "Table & Chair Legs"）
  if (/[&,]|\band\b/i.test(normalized)) {
    const commaParts = normalized.split(/\s*,\s*/).map((p) => p.trim()).filter(Boolean);
    const zhCommaParts = commaParts.map((part) => {
      const ampParts = part.split(/\s*(?:&|\band\b)\s*/i).map((x) => x.trim()).filter(Boolean);
      const translatedAmp = ampParts.map((sub) => {
        const subHit = EN_TO_ZH_NODE_MAP[sub] || EN_TO_ZH_NODE_MAP_LOWER[sub.toLowerCase()] || translateWordsFallback(sub);
        return subHit || '';
      });
      if (translatedAmp.every(Boolean)) return translatedAmp.join('与');
      return EN_TO_ZH_NODE_MAP[part] || EN_TO_ZH_NODE_MAP_LOWER[part.toLowerCase()] || translateWordsFallback(part) || '';
    });
    if (zhCommaParts.every(Boolean)) return zhCommaParts.join('、');
  }

  return translateWordsFallback(normalized) || s;
}

function translateCategoryPathToZh(segments) {
  return (Array.isArray(segments) ? segments : [segments])
    .map((s) => String(s || '').trim())
    .filter(Boolean)
    .map(lookupZhSegment);
}

function inferCategoryClassification(categoryPath, productType = '', defaultSizeMode = '') {
  const joined = (Array.isArray(categoryPath) ? categoryPath : [categoryPath]).join(' > ');
  const explicit = String(productType || '').trim();
  const apparel = /clothing|apparel|服饰鞋包|服装|内衣/i.test(joined) ||
    /^(BRA|PANTS|UNDERPANTS|UNDERGARMENT_SLIP|DRESS|SHIRT|SHOES?|APPAREL|SKIRT|SHORTS|SWIMWEAR|COAT|SWEATER)$/i.test(explicit);
  const bra = /\bbras?\b|corset|bustier|文胸/i.test(joined) && !/exotic/i.test(joined);
  return { domainType: apparel ? 'APPAREL' : 'HARDLINES',
    productType: explicit || (apparel ? (bra || defaultSizeMode === 'AUTO' ? 'BRA' : 'UNDERPANTS') : ''),
    defaultSizeMode: apparel ? (defaultSizeMode || (bra ? 'AUTO' : 'ALPHA')) : 'GENERIC' };
}

function buildCategorySuggestionFromSegments(segments, lastNodeId = '') {
  const cleanSegments = (segments || []).map((s) => decodeHtmlEntities(s)).filter(Boolean);
  if (!cleanSegments.length) {
    return { ok: false, error: '类目路径不能为空' };
  }
  const enName = cleanSegments[cleanSegments.length - 1];
  const cnSegments = translateCategoryPathToZh(cleanSegments);
  const classification = inferCategoryClassification(cleanSegments);
  const isMens = cleanSegments.some((seg) => /^men('s)?$/i.test(seg)) || /^men's\s+/i.test(enName);
  const genderPrefix = isMens ? '男士' : '女士';
  const mappedLeaf = lookupZhSegment(enName);
  const cnName = mappedLeaf !== enName
    ? (classification.domainType === 'APPAREL'
      ? `${genderPrefix}${mappedLeaf}`.replace(/^(女士|男士){2}/, '$1')
      : mappedLeaf)
    : enName;
  const joinedLower = cleanSegments.join(' > ').toLowerCase();
  const isExotic = /exotic\s*apparel|novelty/.test(joinedLower);

  return {
    ok: true,
    categoryPath: cleanSegments,
    categoryPathZh: cnSegments,
    enName,
    cnName,
    browseNodeId: lastNodeId || '',
    ...classification,
    isExotic
  };
}

const FRONT_AXIS_ALIAS_MAP = {
  color_name: 'color',
  colour_name: 'color',
  color: 'color',
  colour: 'color',
  size_name: 'size',
  size: 'size',
  apparel_size: 'size',
  shoe_size: 'size',
  style_name: 'style',
  style: 'style',
  item_package_quantity: 'itemPackageQuantity',
  package_quantity: 'itemPackageQuantity',
  number_of_items: 'numberOfItems',
  item_count: 'numberOfItems',
  material_type: 'material',
  material: 'material',
  pattern_name: 'patternType',
  pattern_type: 'patternType',
  pattern: 'patternType',
  scent_name: 'scent',
  scent: 'scent',
  flavor_name: 'flavor',
  flavor: 'flavor',
  leg_style: 'legStyle',
  wood_type: 'woodType',
  furniture_finish: 'furnitureFinish',
  finish_type: 'furnitureFinish',
  item_width: 'itemWidth',
  item_length: 'itemLength',
  item_shape: 'itemShape',
  collection_name: 'collectionName',
  grip_type: 'gripType',
  hand_orientation: 'handOrientation',
  orientation: 'orientation'
};

function normalizeFrontAxisKey(rawKey) {
  const s = decodeHtmlEntities(rawKey).trim();
  if (!s) return '';
  const snake = s.toLowerCase().replace(/[\s-]+/g, '_').replace(/^_+|_+$/g, '');
  if (!snake || /^(?:twister|container|all|none|button|selected|loading|undefined|null)$/.test(snake)) return '';
  if (FRONT_AXIS_ALIAS_MAP[snake]) return FRONT_AXIS_ALIAS_MAP[snake];
  const baseSnake = snake.replace(/_name$/, '');
  if (FRONT_AXIS_ALIAS_MAP[baseSnake]) return FRONT_AXIS_ALIAS_MAP[baseSnake];
  return baseSnake.replace(/_([a-z0-9])/g, (_, ch) => ch.toUpperCase());
}

function defaultLabelForFrontAxis(axisKey) {
  const defaults = {
    color: 'Color',
    size: 'Size',
    style: 'Style',
    itemPackageQuantity: 'Item Package Quantity',
    numberOfItems: 'Number of Items',
    material: 'Material',
    patternType: 'Pattern',
    scent: 'Scent',
    flavor: 'Flavor',
    legStyle: 'Leg Style',
    woodType: 'Wood Type',
    furnitureFinish: 'Furniture Finish',
    itemWidth: 'Item Width',
    itemLength: 'Item Length',
    itemShape: 'Item Shape',
    collectionName: 'Collection Name',
    gripType: 'Grip Type',
    handOrientation: 'Hand Orientation',
    orientation: 'Orientation'
  };
  return defaults[axisKey] || axisKey.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()).trim();
}

/**
 * 仅从亚马逊前台商品页 HTML 提取纯变体维度轴名（如 Color / Size -> ['color', 'size']），
 * 严禁采集竞品属性值（如 Brown / 3 Inches）、价格、图片或子体 ASIN。
 */
function parseAmazonVariationAxesFromHtml(html) {
  const raw = String(html || '');
  if (!raw || isAmazonCaptchaHtml(raw)) {
    return { detectedVariationAxes: [], detectedVariationLabels: [] };
  }

  let dims = [];
  let displayList = [];
  let displayLabelsObj = null;

  const parseJsonArray = (regex) => {
    const m = raw.match(regex);
    if (!m) return [];
    try {
      const parsed = JSON.parse(`[${m[1]}]`);
      return Array.isArray(parsed) ? parsed.map((x) => decodeHtmlEntities(String(x || ''))).filter(Boolean) : [];
    } catch {
      return [];
    }
  };

  dims = parseJsonArray(/"dimensions"\s*:\s*\[([^\[\]]{1,600})\]/);
  displayList = parseJsonArray(/"dimensionsDisplay"\s*:\s*\[([^\[\]]{1,600})\]/);

  const labelMapMatch = raw.match(/"variationDisplayLabels"\s*:\s*\{([^{}]{1,1800})\}/);
  if (labelMapMatch) {
    try {
      const obj = JSON.parse(`{${labelMapMatch[1]}}`);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        displayLabelsObj = obj;
      }
    } catch {}
  }

  // 若未提取到 JSON dimensions，兜底读取 variationDisplayLabels 的 key 或 DOM 维度容器 ID/data-dimension
  if (!dims.length && displayLabelsObj) {
    dims = Object.keys(displayLabelsObj);
  }
  if (!dims.length) {
    const domMatches = [
      ...raw.matchAll(/id=["'](?:variation_|inline-twister-row-)([a-z0-9_-]{2,60})["']/gi),
      ...raw.matchAll(/data-dimension=["']([a-z0-9_-]{2,60})["']/gi)
    ];
    for (const m of domMatches) {
      const candidate = String(m[1] || '').trim();
      if (!candidate || /container|wrapper|expander|header|tooltip|matrix|popover|swatch/i.test(candidate)) continue;
      dims.push(candidate);
    }
  }

  const axes = [];
  const labels = [];
  const seenAxes = new Set();

  const pushAxis = (rawDim, rawLabel = '') => {
    const axis = normalizeFrontAxisKey(rawDim || rawLabel);
    if (!axis || seenAxes.has(axis)) return;
    seenAxes.add(axis);
    axes.push(axis);
    const cleanedLabel = decodeHtmlEntities(String(rawLabel || ''))
      .replace(/[:：]\s*$/, '')
      .trim();
    labels.push(cleanedLabel && cleanedLabel.length <= 40 ? cleanedLabel : defaultLabelForFrontAxis(axis));
  };

  if (dims.length) {
    dims.forEach((dimKey, idx) => {
      const fromMap = displayLabelsObj?.[dimKey];
      const fromDisplay = displayList[idx];
      pushAxis(dimKey, fromMap || fromDisplay || '');
    });
  } else if (displayList.length) {
    displayList.forEach((lbl) => pushAxis(lbl, lbl));
  }

  return {
    detectedVariationAxes: axes,
    detectedVariationLabels: labels
  };
}

function parseCategoryPathText(rawPath) {
  const text = decodeHtmlEntities(rawPath);
  const segments = text
    .split(/[›>\n\r]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!segments.length) {
    return { ok: false, error: '请先粘贴英文类目路径' };
  }
  return buildCategorySuggestionFromSegments(segments, '');
}

function parseAmazonCategoryFromHtml(html) {
  const raw = String(html || '');
  if (!raw) return { ok: false, error: '页面内容为空' };
  if (isAmazonCaptchaHtml(raw)) {
    return {
      ok: false,
      blocked: true,
      error: '亚马逊返回了人机验证（CAPTCHA），无法直接抓取该 ASIN。请用浏览器打开该商品页，复制顶部面包屑类目路径粘贴到下方即可。'
    };
  }

  // 优先解析 #wayfinding-breadcrumbs_feature_div
  const wfMatch = raw.match(/id=["']wayfinding-breadcrumbs_feature_div["'][\s\S]*?<\/div>\s*<\/div>?/i)
    || raw.match(/id=["']wayfinding-breadcrumbs_container["'][\s\S]*?<\/ul>/i);

  const searchBlock = wfMatch ? wfMatch[0] : raw;
  const linkRegex = /<a[^>]+class=["'][^"']*a-link-normal[^"']*["'][^>]*href=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const segments = [];
  let lastNodeId = '';
  let m;

  while ((m = linkRegex.exec(searchBlock)) !== null) {
    const href = decodeHtmlEntities(m[1]);
    const text = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, ''));
    if (!text) continue;
    // 只收集带 node= 参数的面包屑链接（在未命中 wayfinding 容器时过滤无关链接）
    const nodeMatch = href.match(/[?&]node=(\d+)/i);
    if (!wfMatch && !nodeMatch) continue;
    segments.push(text);
    if (nodeMatch) lastNodeId = nodeMatch[1];
  }

  if (!segments.length) {
    return {
      ok: false,
      error: '未在该 ASIN 页面中解析到类目面包屑（可能已下架、非标准类目或页面结构不同）。'
    };
  }

  const suggestion = buildCategorySuggestionFromSegments(segments, lastNodeId);
  if (!suggestion.ok) return suggestion;
  const variationInfo = parseAmazonVariationAxesFromHtml(raw);
  return {
    ...suggestion,
    ...variationInfo
  };
}

async function lookupAsinCategory(asin, { fetchImpl = globalThis.fetch, timeoutMs = 12000 } = {}) {
  const cleanAsin = String(asin || '').trim().toUpperCase();
  if (!/^B0[A-Z0-9]{8}$/.test(cleanAsin) && !/^[A-Z0-9]{10}$/.test(cleanAsin)) {
    return { ok: false, error: '请输入有效的 10 位亚马逊 ASIN（如 B0HPXJC87W）' };
  }

  const url = `https://www.amazon.com/dp/${encodeURIComponent(cleanAsin)}?th=1&psc=1`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchImpl(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9'
      }
    });
    const html = await resp.text();
    if (resp.status === 404) {
      return { ok: false, error: `亚马逊返回 404，未找到 ASIN ${cleanAsin}` };
    }
    if (resp.status === 503 || isAmazonCaptchaHtml(html)) {
      return {
        ok: false,
        blocked: true,
        error: '亚马逊返回了人机验证（CAPTCHA/503），无法直接读取该 ASIN。请用浏览器打开该商品页，复制顶部面包屑类目路径粘贴到下方即可。'
      };
    }
    const parsed = parseAmazonCategoryFromHtml(html);
    if (!parsed.ok) return parsed;
    return { ...parsed, asin: cleanAsin };
  } catch (err) {
    return {
      ok: false,
      error: `读取 ASIN 失败：${err.name === 'AbortError' ? '请求超时' : err.message}`
    };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  EN_TO_ZH_NODE_MAP,
  hasChineseText,
  translateCategoryPathToZh,
  inferCategoryClassification,
  parseCategoryPathText,
  parseAmazonVariationAxesFromHtml,
  parseAmazonCategoryFromHtml,
  lookupAsinCategory
};
