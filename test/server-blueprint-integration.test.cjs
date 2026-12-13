'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { getLocalMachineId } = require('../server/license-verify.cjs');
const { signLicensePayload } = require('../tools-dev-only/license-signer.cjs');
const { openDatabase, getSettings, saveSettings, upsertStore } = require('../server/db.cjs');
const { buildBuiltinBlueprints, compileScannedSchemaToBlueprint } = require('../server/category-blueprint.cjs');
const { inspectAndSanitizeListing, parseAndNormalizeAmzSize } = require('../server/lingerie-guard.cjs');
const {
  parseFactorySpreadsheet,
  buildBlueprintSampleXlsx,
  buildFactoryXlsxFromProducts,
  scanStyleImages
} = require('../server/excel-importer.cjs');
const { buildXlsxBuffer, parseSpreadsheetBuffer } = require('../server/spreadsheet.cjs');
const { syncStoreBridgeFolder, ingestBridgeReceipts } = require('../server/ziniao-bridge.cjs');
const { generateStoreTasksForStyle } = require('../server/ai-fission.cjs');
const { createAutoListerApp } = require('../server/index.cjs');

const categoryProfile = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'category-profiles', 'us-lingerie.json'), 'utf-8')
);

function makeSyntheticJpeg() {
  const soi = Buffer.from([0xff, 0xd8]);
  const dqt = Buffer.alloc(69);
  dqt[0] = 0xff; dqt[1] = 0xdb;
  dqt.writeUInt16BE(67, 2);
  dqt[4] = 0x00;
  for (let i = 0; i < 64; i++) dqt[5 + i] = 16 + i;
  const sof0 = Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x04, 0xb0, 0x04, 0xb0, 0x01, 0x01, 0x11, 0x00]);
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x9a, 0xbc, 0xff, 0xd9]);
  return Buffer.concat([soi, dqt, sof0, sos]);
}

function makeScannedFurnitureSchema(extraFieldLabel = '材质') {
  return {
    ok: true,
    schemaVersion: 2,
    complete: true,
    exportedAt: '2026-12-12T16:00:00Z',
    url: 'https://sellercentral.amazon.com/interactive/listing/workflow/create/product_details?productType=FURNITURE_LEG&itemType=furniture-legs&recommendedBrowseNodeId=3732841',
    pathname: '/interactive/listing/workflow/create/product_details',
    productType: 'FURNITURE_LEG',
    itemType: 'furniture-legs',
    browseNodeId: '3732841',
    hasHighlights: false,
    supportsVariations: true,
    variationThemes: ['尺寸', '颜色', '尺寸 + 颜色', '包装内数量', 'Team'],
    tabs: {
      product_identity: [
        { label: '* 商品名称 反馈', required: true, tag: 'kat-input', id: 'item_name-0-value', isDropdown: false, options: [] },
        { label: '* 品牌名称 反馈', required: true, tag: 'kat-predictive-input', id: 'brand-0-value', isDropdown: true, isPredictive: true, options: [] }
      ],
      product_details: [
        { label: '* 型号名称 反馈', required: true, tag: 'kat-input', id: 'model_name-0-value', isDropdown: false, options: [] },
        { label: `* ${extraFieldLabel} 反馈`, required: true, tag: 'kat-predictive-input', id: 'material-0-value', isDropdown: true, isPredictive: true, options: ['Oak', 'Walnut', 'Metal'] },
        { label: '* 安装方式 反馈', required: true, tag: 'kat-dropdown', id: 'mounting_type-0-value', isDropdown: true, options: ['Screw-In', 'Plate Mount'] },
        { label: '* 商品高度 反馈', required: true, tag: 'kat-input', id: 'item_height-0-value', isDropdown: false, options: [] },
        { label: '* 商品高度单位 反馈', required: true, tag: 'kat-dropdown', id: 'item_height-0-unit', isDropdown: true, currentValue: 'Inches', options: ['Inches', 'Centimeters'] },
        { label: '* 颜色 反馈', required: true, tag: 'kat-input', id: 'color-0-value', isDropdown: false, options: [] },
        { label: '* 尺寸 反馈', required: true, tag: 'kat-input', id: 'size-0-value', isDropdown: false, options: [] }
      ],
      safety_and_compliance: [
        { label: '* 原产国/原产地 反馈', required: true, tag: 'kat-dropdown', id: 'country_of_origin-0-value', isDropdown: true, options: ['China', 'United States'] },
        { label: '* 是否需要电池 反馈', required: true, tag: 'kat-radio-group', id: 'batteries_required-0-value', controlType: 'radio', type: 'radio', options: ['Yes', 'No'] }
      ]
    }
  };
}

test('1-2. 紫鸟跨栏扫描蓝图自动入库、归档与人工锁定保护', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'amz-bp-ingest-'));
  const dataDir = path.join(tmpRoot, 'data');
  const dbPath = path.join(dataDir, 'test.sqlite');
  const db = openDatabase(dbPath);
  const store = upsertStore(db, {
    store_name: '五金1店',
    sku_mask: 'HL-{RAND4}-{SEQ3}',
    brand_mode: 'GENERIC_EXEMPT',
    enabled: 1
  });
  const settings = getSettings(db);
  const bridgeDir = path.join(dataDir, 'ziniao-bridge', store.store_token);
  const bpDir = path.join(bridgeDir, 'blueprints');
  fs.mkdirSync(bpDir, { recursive: true });

  const scan1 = makeScannedFurnitureSchema('材质');
  fs.writeFileSync(path.join(bpDir, 'scan_1001_FURNITURE_LEG.json'), JSON.stringify(scan1, null, 2));

  const ingest1 = ingestBridgeReceipts({ db, categoryProfile, settings, dataDir });
  assert.equal(ingest1.ingestedBlueprints, 1);
  assert.deepEqual(ingest1.blueprintErrors, []);
  assert.equal(fs.existsSync(path.join(bpDir, 'scan_1001_FURNITURE_LEG.json')), false);
  assert.equal(fs.existsSync(path.join(bpDir, 'processed', 'scan_1001_FURNITURE_LEG.json')), true);

  const s1 = getSettings(db);
  assert.equal(s1.pendingScannedBlueprints.length, 1);
  assert.equal(s1.categoryBlueprints.length, 1);
  const savedBp = s1.categoryBlueprints[0];
  assert.equal(savedBp.approved, true);
  assert.equal(savedBp.productType, 'FURNITURE_LEG');
  assert.equal(savedBp.browseNodeId, '3732841');
  assert.equal(savedBp.domainType, 'HARDLINES');
  assert.deepEqual(savedBp.titlePolicy, { maxChars: 200, hasHighlights: false });
  assert.equal(s1.customSubCategories.length, 1);
  assert.equal(s1.customSubCategories[0].productType, 'FURNITURE_LEG');
  assert.notEqual(s1.customSubCategories[0].productType, 'UNDERPANTS');

  // 人工编辑锁定：修改 fixedDefaults 后再次扫入同品类，不能覆盖用户锁定的 categoryBlueprints
  const lockedBp = {
    ...savedBp,
    userEdited: true,
    fixedDefaults: [...savedBp.fixedDefaults, { tab: 'product_details', key: 'customLock', labelZh: '锁定标记', value: 'KEEP_ME', controlType: 'text', required: true }]
  };
  saveSettings(db, { categoryBlueprints: [lockedBp] });

  const scan2 = { ...makeScannedFurnitureSchema('材质'), exportedAt: '2026-12-12T17:00:00Z' };
  fs.writeFileSync(path.join(bpDir, 'scan_1002_FURNITURE_LEG.json'), JSON.stringify(scan2, null, 2));
  const ingest2 = ingestBridgeReceipts({ db, categoryProfile, dataDir });
  assert.equal(ingest2.ingestedBlueprints, 1);

  const s2 = getSettings(db);
  assert.equal(s2.pendingScannedBlueprints[0].scannedAt, '2026-12-12T17:00:00Z');
  assert.ok(s2.categoryBlueprints[0].fixedDefaults.some((f) => f.key === 'customLock' && f.value === 'KEEP_ME'));

  db.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('3. 家具腿动态 Excel 样表导出、人工填表覆盖 JSON、无内衣误报回读', () => {
  const builtins = buildBuiltinBlueprints(categoryProfile);
  const legBp = builtins.find((b) => b.id === 'us_furniture_legs');
  assert.ok(legBp);

  const sampleBuf = buildBlueprintSampleXlsx(legBp, categoryProfile);
  const parsedSample = parseFactorySpreadsheet(sampleBuf, {
    fileName: 'us_furniture_legs_factory_template.xlsx',
    categoryProfile,
    blueprints: builtins,
    forcedBlueprintId: 'us_furniture_legs'
  });
  assert.equal(parsedSample.totalStyles, 1);
  assert.equal(parsedSample.styles[0].subCategoryId, 'us_furniture_legs');
  assert.equal(parsedSample.styles[0].extraFacts.customAttributes.material, 'Wood');
  assert.deepEqual(parsedSample.styles[0].extraFacts.customAttributes.itemHeight, { value: '6', unit: 'Inches' });
  assert.equal(parsedSample.warnings.some((w) => /胸罩设计|腰型|面料成分/.test(w)), false);

  // 构造明确测试表：人手在「*材质(必填)」列填写 Oak，且补充属性 JSON 内为 Pine -> 人手显式列必须优先
  const editedXlsx = buildXlsxBuffer([
    {
      name: '家具腿表',
      headers: [
        '*款号(必填)', '中文品名(选填)', '细分品类(选填)', '变体主题', '尺寸', '颜色', '*美金售价(必填)',
        '*材质(必填)', '*表面工艺(必填)', '*安装方式(必填)', '*腿高(必填)', '*件数(必填)', '补充属性(JSON)',
        '*英文标题(必填)', '*要点1(必填)', '*产品描述(必填)'
      ],
      headerStyles: [2, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2],
      rows: [
        [
          'LEG-901', '实木沙发家具腿', 'us_furniture_legs', '尺寸 + 颜色', '6 Inch', '黑色', 28.99,
          'Oak', 'Painted', 'Screw-In', '6 Inches', '4', '{"material":"Pine"}',
          'Solid Oak Wood Furniture Legs 6 Inch Sofa Replacement Feet Set of 4 with Screw-In Mounting Hardware',
          'SOLID OAK WOOD: Crafted for sturdy support.', 'Durable 6 inch replacement furniture legs.'
        ],
        [
          'LEG-901', '', '', '', '8 Inch', '黑色', 32.99,
          '', '', '', '', '', '', '', '', ''
        ]
      ]
    }
  ]);

  const parsedEdited = parseFactorySpreadsheet(editedXlsx, {
    fileName: 'furniture_legs_edit.xlsx',
    categoryProfile,
    blueprints: builtins
  });
  assert.equal(parsedEdited.styles.length, 1);
  const st = parsedEdited.styles[0];
  assert.equal(st.subCategoryId, 'us_furniture_legs');
  assert.equal(st.extraFacts.customAttributes.material, 'Oak');
  assert.equal(st.extraFacts.explicitVariants.length, 2);
  assert.equal(st.extraFacts.explicitVariants[1].axisValues.size, '8 Inch');
  assert.equal(parsedEdited.warnings.filter((w) => /缺少必填/.test(w)).length, 0);
});

test('4-6. 净水滤芯 200 字符标题、EPA 杀菌风控、多轴裂变与非颜色图包桥接', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'amz-wf-e2e-'));
  const dataDir = path.join(tmpRoot, 'data');
  const imgDir = path.join(tmpRoot, 'images', 'WF-500');
  fs.mkdirSync(imgDir, { recursive: true });
  fs.writeFileSync(path.join(imgDir, '1.jpg'), makeSyntheticJpeg());

  const db = openDatabase(path.join(dataDir, 'wf.sqlite'));
  const store = upsertStore(db, {
    store_name: '滤芯专营店',
    sku_mask: 'WF-{RAND4}-{SEQ3}',
    brand_mode: 'BRAND_WITH_UPC',
    brand_name: 'PureFlow',
    enabled: 1
  });
  const settings = getSettings(db);
  const builtins = buildBuiltinBlueprints(categoryProfile);

  // 1) EPA 风控测试：未备案杀菌词被硬拦截，200 字符洁净标题放行且不被截断到 75
  const epaBlocked = inspectAndSanitizeListing(
    {
      enTitle: 'Replacement Refrigerator Water Filter Kills 99.9% Bacteria & Viruses Certified NSF',
      enHighlights: 'Should clear',
      enBullets: ['Removes germs and antimicrobial carbon block'],
      enDescription: 'Sterilizes drinking water safely.',
      enSearchTerms: 'water filter'
    },
    { guardProfile: 'EPA_FILTER', titlePolicy: { maxChars: 200, hasHighlights: false } }
  );
  assert.equal(epaBlocked.passed, false);
  assert.ok(epaBlocked.report.hardBlocks.some((b) => b.category === 'EPA_PESTICIDE'));

  const longTitle = 'PureFlow Replacement Refrigerator Water Filter Compatible with French Door Models Triple Action Activated Carbon Block Lead Chlorine Taste Odor Reduction';
  assert.ok(longTitle.length > 130 && longTitle.length < 200);
  const epaOk = inspectAndSanitizeListing(
    {
      enTitle: longTitle,
      enHighlights: 'Should be cleared',
      enBullets: ['CLEAN TASTE: Reduces chlorine taste and odor cleanly.'],
      enDescription: 'Replacement cartridge for standard household refrigerators.',
      enSearchTerms: 'refrigerator water filter replacement'
    },
    { guardProfile: 'EPA_FILTER', titlePolicy: { maxChars: 200, hasHighlights: false } }
  );
  assert.equal(epaOk.passed, true);
  assert.equal(epaOk.sanitized.enTitle, longTitle);
  assert.equal(epaOk.sanitized.enHighlights, '');
  assert.equal(parseAndNormalizeAmzSize('6 Inch', categoryProfile, 'GENERIC').mode, 'GENERIC');

  // 2) 多轴/包装数量 AI 裂变 + 指令编译 + 非颜色 __DEFAULT__ 配图桥接
  const scanImg = scanStyleImages(path.join(tmpRoot, 'images'), { styleNo: 'WF-500', colors: [] }, [store], categoryProfile);
  const now = new Date().toISOString();
  const extraFacts = {
    variationTheme: '包装内数量',
    variationMode: 'AUTO',
    hasVariations: true,
    customAttributes: {
      compatibleDevices: 'Model A / Model B',
      material: 'Activated Carbon',
      externalTestingCertification: 'NSF 42',
      productBenefits: 'Chlorine Reduction',
      unitCount: { value: '1', unit: 'Count' }
    },
    explicitVariants: [
      { axisValues: { itemPackageQuantity: '1' }, priceUsd: 19.99, gtinExempt: true },
      { axisValues: { itemPackageQuantity: '3' }, priceUsd: 49.99, gtinExempt: true }
    ]
  };
  const insStyle = db.prepare(`
    INSERT INTO source_styles (
      style_no, cn_name, sub_category_id, extra_facts_json, colors_json, sizes_json,
      price_map_json, base_price_usd, selling_points_cn, image_root_dir, image_map_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, '[]', '[]', '{}', ?, ?, ?, ?, ?, ?)
  `).run(
    'WF-500', 'Refrigerator Water Filter Cartridge', 'us_water_filter', JSON.stringify(extraFacts),
    19.99, 'Activated carbon filtration for refrigerator', path.join(tmpRoot, 'images'),
    JSON.stringify(scanImg.imageMap), now, now
  );
  const styleRow = db.prepare('SELECT * FROM source_styles WHERE id = ?').get(insStyle.lastInsertRowid);
  const created = await generateStoreTasksForStyle({
    db,
    styleRow,
    targetStores: [store],
    categoryProfile,
    settings
  });
  assert.equal(created.length, 1);
  const task = created[0];
  assert.equal(task.guard_passed, 1, task.guard_report_json);
  assert.equal(task.variation_theme, '包装内数量');
  assert.equal(task.size_mode, 'GENERIC');
  assert.equal(task.en_highlights, '');
  const fullText = [task.en_title, task.en_bullets_json, task.en_description, task.en_search_terms].join(' ').toLowerCase();
  for (const lingerieWord of ['intimates', 'hand wash', 'gusset', 'bralette', 'panties']) {
    assert.equal(fullText.includes(lingerieWord), false, `不应含内衣词: ${lingerieWord}`);
  }
  const attr = JSON.parse(task.attributes_json);
  assert.equal(attr.blueprintId, 'us_water_filter');
  assert.deepEqual(attr.titlePolicy, { maxChars: 200, hasHighlights: false });
  assert.equal(attr.variationPlan.themeLabel, '包装内数量');
  assert.ok(attr.fieldInstructions.some((i) => i.key === 'compatibleDevices' && i.value === 'Model A / Model B'));
  assert.equal(attr.department, undefined);

  const vars = JSON.parse(task.variants_json);
  assert.equal(vars.length, 2);
  assert.deepEqual(vars.map((v) => v.axisValues.itemPackageQuantity), ['1', '3']);
  assert.equal(vars[0].imageGroupKey, '1');

  // 入队并同步到紫鸟目录，验证 __DEFAULT__ 图片包正确分配给无颜色包装变体
  db.prepare(`UPDATE store_tasks SET status = 'QUEUED_BUILD' WHERE id = ?`).run(task.id);
  const bridgeDir = syncStoreBridgeFolder({ db, store, categoryProfile, settings, dataDir });
  const manifest = JSON.parse(fs.readFileSync(path.join(bridgeDir, 'store-manifest.json'), 'utf8'));
  assert.equal(manifest.tasks.length, 1);
  assert.equal(manifest.tasks[0].colorGroups.length, 2);
  assert.equal(manifest.tasks[0].colorGroups[0].slots.length, 1);
  assert.equal(manifest.tasks[0].colorGroups[1].slots.length, 1);

  db.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('7. HTTP 蓝图 CRUD 接口、Bootstrap、动态样表下载与传统 36 列样表兼容', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'amz-http-bp-'));
  const dataDir = path.join(tmpRoot, 'data');
  const app = createAutoListerApp({
    rootDir: path.join(__dirname, '..'),
    dataDir
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  try {
    const { token } = signLicensePayload({
      machineId: getLocalMachineId(),
      customerName: '蓝图API测试',
      days: 30,
      maxStores: 5
    });
    await fetch(`${base}/api/license/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token })
    });

    const boot = await fetch(`${base}/api/bootstrap`).then((r) => r.json());
    assert.equal(boot.ok, true);
    assert.ok(Array.isArray(boot.blueprints) && boot.blueprints.length >= 7);
    assert.ok(Array.isArray(boot.pendingScannedBlueprints));

    // 从扫描 JSON 编译并保存
    const fromScan = await fetch(`${base}/api/blueprints/from-scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scanPayload: makeScannedFurnitureSchema('材质'), save: true })
    }).then((r) => r.json());
    assert.equal(fromScan.ok, true);
    assert.equal(fromScan.blueprint.productType, 'FURNITURE_LEG');
    const savedId = fromScan.blueprint.id;

    // POST /api/blueprints 更新模板
    const edited = { ...fromScan.blueprint, label: '定制家具腿模板', defaultSizeMode: 'AUTO', isExotic: true };
    const savedRes = await fetch(`${base}/api/blueprints`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blueprint: edited })
    }).then((r) => r.json());
    assert.equal(savedRes.ok, true);
    assert.equal(savedRes.blueprints.find((b) => b.id === savedId).label, '定制家具腿模板');
    const reloaded = await fetch(`${base}/api/bootstrap`).then(r=>r.json());
    assert.equal(reloaded.blueprints.find(b=>b.id===savedId).defaultSizeMode,'AUTO');
    assert.equal(reloaded.blueprints.find(b=>b.id===savedId).isExotic,true);
    assert.equal(getSettings(app.db).categoryBlueprints.find(b=>b.id===savedId).defaultSizeMode,'AUTO');
    assert.equal(getSettings(app.db).categoryBlueprints.find(b=>b.id===savedId).isExotic,true);

    // 下载动态蓝图样表（家具腿）
    const dynRes = await fetch(`${base}/api/import/sample.xlsx?blueprintId=us_furniture_legs`);
    assert.equal(dynRes.status, 200);
    assert.match(String(dynRes.headers.get('content-disposition') || ''), /us_furniture_legs_factory_template\.xlsx/);
    const dynBuf = Buffer.from(await dynRes.arrayBuffer());
    const dynSheets = parseSpreadsheetBuffer(dynBuf, 'dyn.xlsx');
    assert.ok(dynSheets.sheets[0].rows[0].includes('*材质(必填)'));
    assert.equal(dynSheets.sheets[0].rows[0].includes('*胸罩设计(必填)'), false);

    // 无参数下载仍保持原 36 列《工厂内衣参数样表》
    const legacyRes = await fetch(`${base}/api/import/sample.xlsx`);
    assert.equal(legacyRes.status, 200);
    assert.match(String(legacyRes.headers.get('content-disposition') || ''), /lingerie_factory_template\.xlsx/);
    const legacyBuf = Buffer.from(await legacyRes.arrayBuffer());
    const legacySheets = parseSpreadsheetBuffer(legacyBuf, 'legacy.xlsx');
    assert.equal(legacySheets.sheets[0].rows[0].length, 36);

    // 粘贴导入后在待办中加一条再测试 dismiss & delete
    const listRes = await fetch(`${base}/api/blueprints`).then((r) => r.json());
    assert.equal(listRes.ok, true);

    const delRes = await fetch(`${base}/api/blueprints/${encodeURIComponent(savedId)}`, { method: 'DELETE' }).then((r) => r.json());
    assert.equal(delRes.ok, true);
    assert.equal(delRes.blueprints.some((b) => b.id === savedId), false);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
    app.db.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('远程蓝图 API：单店邮箱、前台与后台合并、回执归档、取消和跨店隔离',async()=>{
  const tmpRoot=fs.mkdtempSync(path.join(os.tmpdir(),'amz-remote-scan-'));
  const dataDir=path.join(tmpRoot,'data'), ziniaoRoot=path.join(tmpRoot,'ziniao');
  fs.mkdirSync(path.join(ziniaoRoot,'A店'),{recursive:true});fs.mkdirSync(path.join(ziniaoRoot,'B店'),{recursive:true});
  const front={ok:true,categoryPath:['Home & Kitchen','Furniture Legs'],categoryPathZh:['家居','家具腿'],browseNodeId:'900001',cnName:'家具腿',enName:'Furniture Legs'};
  let lookupCalls=0;
  const app=createAutoListerApp({rootDir:path.join(__dirname,'..'),dataDir,lookupAsinCategory:async()=>{lookupCalls++;return front;}});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+app.server.address().port;
  const req=async(url,body,method=body===undefined?'GET':'POST')=>{const res=await fetch(base+url,{method,headers:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});return {code:res.status,...await res.json()};};
  try{
    const {token}=signLicensePayload({machineId:getLocalMachineId(),customerName:'远程采集测试',days:30,maxStores:5});
    assert.equal((await req('/api/license/activate',{token})).ok,true);
    const a=upsertStore(app.db,{store_name:'A店',merchant_name_hint:'Merchant A',enabled:1}),b=upsertStore(app.db,{store_name:'B店',merchant_name_hint:'Merchant B',enabled:1});
    const settings=saveSettings(app.db,{ziniaoBrowserRoot:ziniaoRoot});
    for(const store of [a,b])syncStoreBridgeFolder({db:app.db,store,settings,categoryProfile,dataDir});
    const aDir=path.join(ziniaoRoot,'A店','自动上架队列'),bDir=path.join(ziniaoRoot,'B店','自动上架队列');
    assert.equal((await req('/api/blueprints/remote-scan',{storeId:a.id,asin:''})).code,400);
    const start=await req('/api/blueprints/remote-scan',{storeId:a.id,asin:'https://www.amazon.com/dp/B012345678'});
    assert.equal(start.ok,true,JSON.stringify(start));assert.equal(start.status,'QUEUED');assert.equal(lookupCalls,1);
    const name='req_'+start.requestId+'.json',file=path.join(aDir,'scan-requests',name),route='/api/blueprints/remote-scan/'+start.requestId;
    assert.equal(fs.existsSync(file),true);assert.equal(fs.existsSync(path.join(bDir,'scan-requests',name)),false);
    assert.equal(fs.existsSync(path.join(dataDir,'ziniao-bridge',a.store_token,'scan-requests',name)),false);
    const instruction=JSON.parse(fs.readFileSync(file,'utf8'));assert.equal(instruction.storeToken,a.store_token);assert.equal(instruction.asin,'B012345678');assert.equal(instruction.expandAllAttributes,false);
    assert.equal((await req(route)).status,'QUEUED');
    fs.unlinkSync(file);
    const raw={...makeScannedFurnitureSchema(),scanRequestId:start.requestId,itemTypeKeyword:'Home > Furniture > Legs',url:makeScannedFurnitureSchema().url+'&merchantId=SECRET&draft_id=PRIVATE'};
    raw.tabs.product_identity[0].currentValue='COMPETITOR TITLE';
    const bpName='scan_'+start.requestId+'.json';
    fs.writeFileSync(path.join(bDir,'blueprints',bpName),JSON.stringify(raw)); // Wrong mailbox must not be imported.
    const receiptDir=path.join(aDir,'scan-receipts');fs.mkdirSync(receiptDir,{recursive:true});
    const receipt=path.join(receiptDir,'receipt_'+start.requestId+'.json');
    const writeReceipt=(status,storeToken=a.store_token)=>fs.writeFileSync(receipt,JSON.stringify({requestId:start.requestId,storeToken,status,stageMessage:status}));
    writeReceipt('SCANNING',b.store_token);assert.equal((await req(route)).status,'QUEUED');
    writeReceipt('SCANNING');assert.equal((await req(route)).status,'SCANNING');
    fs.writeFileSync(path.join(aDir,'blueprints',bpName),JSON.stringify(raw));
    assert.equal((await req(route)).blueprint,null);
    writeReceipt('COMPLETED');const done=await req(route);
    assert.equal(done.status,'COMPLETED',JSON.stringify(done));assert.equal(done.blueprint.browseNodeId,'900001');assert.deepEqual(done.blueprint.categoryPath,front.categoryPath);
    assert.equal(done.blueprint.itemTypeKeyword,raw.itemTypeKeyword);assert.equal(done.blueprint.productType,'FURNITURE_LEG');
    assert.doesNotMatch(JSON.stringify(done.blueprint),/SECRET|PRIVATE|COMPETITOR TITLE/);
    assert.equal(done.blueprints.find(x=>x.id===done.blueprint.id).sourceStoreId,undefined);
    assert.ok(getSettings(app.db).customSubCategories.some(x=>x.id===done.blueprint.id));
    assert.ok(fs.existsSync(path.join(receiptDir,'processed',path.basename(receipt))));
    assert.doesNotMatch(fs.readFileSync(path.join(aDir,'blueprints','processed',bpName),'utf8'),/SECRET|PRIVATE|COMPETITOR TITLE/);
    const next=await req('/api/blueprints/remote-scan',{storeId:b.id,asin:'B012345678'});
    assert.equal(next.ok,true);
    const activeList=await req('/api/blueprints/remote-scan');
    assert.equal(activeList.ok,true);
    assert.equal(activeList.activeRequests.length,1);
    assert.equal(activeList.activeRequests[0].requestId,next.requestId);
    const replace=await req('/api/blueprints/remote-scan',{storeId:b.id,asin:'B098765432'});
    assert.equal(replace.ok,true);
    assert.equal(fs.existsSync(path.join(bDir,'scan-requests','req_'+next.requestId+'.json')),false);
    assert.equal((await req('/api/blueprints/remote-scan/'+next.requestId)).status,'CANCELLED');
    assert.equal((await req('/api/blueprints/remote-scan/'+replace.requestId+'/cancel',{})).ok,true);
    assert.equal(fs.existsSync(path.join(bDir,'scan-requests','req_'+replace.requestId+'.json')),false);
    assert.equal((await req('/api/blueprints/remote-scan/'+replace.requestId)).status,'CANCELLED');

    // 验证竞品前台变体轴 + 英文路径自动中文化 + 保养说明/单位计数必填在远程采集闭环中自动生效
    const frontLegs = {
      ok: true,
      categoryPath: ['Tools & Home Improvement', 'Hardware', 'Furniture Hardware', 'Furniture Legs'],
      categoryPathZh: ['工具与家居装修', '五金配件', '家具五金', '家具腿'],
      browseNodeId: '511274',
      cnName: '家具腿',
      enName: 'Furniture Legs',
      detectedVariationAxes: ['color', 'size'],
      detectedVariationLabels: ['Color', 'Size']
    };
    const app2 = createAutoListerApp({ rootDir: path.join(__dirname, '..'), dataDir: path.join(tmpRoot, 'data2'), lookupAsinCategory: async () => frontLegs });
    await new Promise(resolve => app2.server.listen(0, '127.0.0.1', resolve));
    const base2 = 'http://127.0.0.1:' + app2.server.address().port;
    const req2 = async (url, body, method = body === undefined ? 'GET' : 'POST') => {
      const r2 = await fetch(base2 + url, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { code: r2.status, ...await r2.json() };
    };
    try {
      const { token: t2 } = signLicensePayload({ machineId: getLocalMachineId(), customerName: '变体联动测试', days: 30, maxStores: 5 });
      assert.equal((await req2('/api/license/activate', { token: t2 })).ok, true);
      const store2 = upsertStore(app2.db, { store_name: 'A店', merchant_name_hint: 'Merchant A', enabled: 1 });
      saveSettings(app2.db, { ziniaoBrowserRoot: ziniaoRoot });
      syncStoreBridgeFolder({ db: app2.db, store: store2, settings: getSettings(app2.db), categoryProfile, dataDir: path.join(tmpRoot, 'data2') });
      const s2 = await req2('/api/blueprints/remote-scan', { storeId: store2.id, asin: 'B07NP1SC4M' });
      assert.equal(s2.ok, true);
      assert.deepEqual(s2.frontCategory.detectedVariationAxes, ['color', 'size']);
      const aDir2 = path.join(ziniaoRoot, 'A店', '自动上架队列');
      fs.unlinkSync(path.join(aDir2, 'scan-requests', 'req_' + s2.requestId + '.json'));
      const legScan = {
        ...makeScannedFurnitureSchema(),
        scanRequestId: s2.requestId,
        browseNodeId: '511274',
        tabs: {
          product_identity: [{ label: 'Item Name', id: 'item_name-0-value', required: true }],
          product_details: [
            { label: '保养说明', id: 'care_instructions-0-value', required: false, isPredictive: true },
            { label: '单位计数', id: 'unit_count-0-value', required: false },
            { label: '颜色', id: 'color-0-value', required: true },
            { label: '尺码', id: 'size-0-value', required: false }
          ],
          safety_and_compliance: [{ label: 'Country of Origin', id: 'country_of_origin-0-value', required: true, options: ['China'] }]
        }
      };
      fs.writeFileSync(path.join(aDir2, 'blueprints', 'scan_' + s2.requestId + '.json'), JSON.stringify(legScan));
      fs.writeFileSync(path.join(aDir2, 'scan-receipts', 'receipt_' + s2.requestId + '.json'), JSON.stringify({ requestId: s2.requestId, storeToken: store2.store_token, status: 'COMPLETED' }));
      const done2 = await req2('/api/blueprints/remote-scan/' + s2.requestId);
      assert.equal(done2.status, 'COMPLETED');
      assert.equal(done2.blueprint.defaultVariationTheme, '尺寸 + 颜色');
      assert.ok(done2.blueprint.variationThemes.length >= 4);
      assert.deepEqual(done2.blueprint.categoryPathZh, ['工具与家居装修', '五金配件', '家具五金', '家具腿']);
      assert.ok(done2.blueprint.perProductRequiredFields.some(f => f.key === 'careInstructions' && f.required));
      assert.ok(done2.blueprint.perProductRequiredFields.some(f => f.key === 'unitCount' && f.required && f.helpText));

      // 验证当 lookupAsinCategory 遇 CAPTCHA 失败时，可复用采集助手推送的同 ASIN 前台变体轴缓存
      const app3 = createAutoListerApp({ rootDir: path.join(__dirname, '..'), dataDir: path.join(tmpRoot, 'data3'), lookupAsinCategory: async () => ({ ok: false, blocked: true }) });
      await new Promise(resolve => app3.server.listen(0, '127.0.0.1', resolve));
      const base3 = 'http://127.0.0.1:' + app3.server.address().port;
      const req3 = async (url, body, method = body === undefined ? 'GET' : 'POST') => {
        const r3 = await fetch(base3 + url, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        return { code: r3.status, ...await r3.json() };
      };
      try {
        const { token: t3 } = signLicensePayload({ machineId: getLocalMachineId(), customerName: '采集助手缓存', days: 30, maxStores: 5 });
        assert.equal((await req3('/api/license/activate', { token: t3 })).ok, true);
        const store3 = upsertStore(app3.db, { store_name: 'A店', merchant_name_hint: 'Merchant A', enabled: 1 });
        saveSettings(app3.db, { ziniaoBrowserRoot: ziniaoRoot });
        syncStoreBridgeFolder({ db: app3.db, store: store3, settings: getSettings(app3.db), categoryProfile, dataDir: path.join(tmpRoot, 'data3') });
        const pushRes = await req3('/api/subcategories/from-collector', {
          asin: 'B07NP1SC4M',
          categoryPath: ['Tools & Home Improvement', 'Hardware', 'Furniture Hardware', 'Furniture Legs'],
          browseNodeId: '511274',
          detectedVariationAxes: ['color', 'size'],
          detectedVariationLabels: ['Color', 'Size']
        });
        assert.equal(pushRes.ok, true);
        const manual = await req3('/api/subcategories', {
          asin:'B012345678', cnName:'旧版测试睡衣', enName:'Legacy Sleepwear Test',
          categoryPath:'Clothing > Women > Legacy Sleepwear Test', categoryPathZh:'服饰 > 女士 > 旧版测试睡衣',
          browseNodeId:'98765001', defaultSizeMode:'ALPHA', isExotic:false,
          detectedVariationAxes:['size'], detectedVariationLabels:['Size']
        });
        assert.equal(manual.ok,true,JSON.stringify(manual));
        assert.ok(getSettings(app3.db).customSubCategories.some(c=>c.id===manual.preset.id));
        const manualScan=await req3('/api/blueprints/remote-scan',{storeId:store3.id,asin:'B012345678'});
        assert.equal(manualScan.ok,true,JSON.stringify(manualScan));
        assert.deepEqual(manualScan.frontCategory.categoryPath,['Clothing','Women','Legacy Sleepwear Test']);
        assert.deepEqual(manualScan.frontCategory.categoryPathZh,['服饰','女士','旧版测试睡衣']);
        assert.equal(manualScan.frontCategory.cnName,'旧版测试睡衣');
        assert.deepEqual(manualScan.frontCategory.detectedVariationAxes,['size']);
        assert.equal((await req3('/api/blueprints/remote-scan/'+manualScan.requestId+'/cancel',{})).ok,true);
        const s3 = await req3('/api/blueprints/remote-scan', { storeId: store3.id, asin: 'B07NP1SC4M' });
        assert.equal(s3.ok, true);
        assert.deepEqual(s3.frontCategory.detectedVariationAxes, ['color', 'size']);
      } finally {
        await new Promise(resolve => app3.server.close(resolve));
        app3.db.close();
      }
    } finally {
      await new Promise(resolve => app2.server.close(resolve));
      app2.db.close();
    }
  }finally{await new Promise(resolve=>app.server.close(resolve));app.db.close();fs.rmSync(tmpRoot,{recursive:true,force:true});}
});