'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { getLocalMachineId, verifyLicenseToken, checkAndRecordClock } = require('../server/license-verify.cjs');
const { signLicensePayload } = require('../tools-dev-only/license-signer.cjs');
const { inspectAndSanitizeListing, parseAndNormalizeAmzSize, resolveColorForStore } = require('../server/lingerie-guard.cjs');
const { inspectImageBuffer, sanitizeImageForStore } = require('../server/image-sanitizer.cjs');
const { buildXlsxBuffer, parseSpreadsheetBuffer } = require('../server/spreadsheet.cjs');
const { scanStyleImages } = require('../server/excel-importer.cjs');
const { syncStoreBridgeFolder } = require('../server/ziniao-bridge.cjs');
const { createAutoListerApp } = require('../server/index.cjs');
const { buildClientDist } = require('../tools-dev-only/build-client-dist.cjs');

const categoryProfile = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'category-profiles', 'us-lingerie.json'), 'utf-8')
);

/**
 * 构造一张包含模拟 APP1(EXIF) 与 COM 注释段、64 字节 DQT 量化表与 1200x1200 SOF0 头的合法测试 JPEG 二进制
 */
function makeSyntheticJpegWithExif() {
  const soi = Buffer.from([0xff, 0xd8]);
  // APP1 EXIF 模拟隐私拍摄设备信息
  const exifPayload = Buffer.from('Exif\0\0Canon EOS R5 Secret Studio Serial 998877', 'ascii');
  const app1 = Buffer.alloc(4 + exifPayload.length);
  app1[0] = 0xff; app1[1] = 0xe1;
  app1.writeUInt16BE(2 + exifPayload.length, 2);
  exifPayload.copy(app1, 4);

  // COM 注释段
  const comPayload = Buffer.from('Photoshop Export Store Shared', 'ascii');
  const com = Buffer.alloc(4 + comPayload.length);
  com[0] = 0xff; com[1] = 0xfe;
  com.writeUInt16BE(2 + comPayload.length, 2);
  comPayload.copy(com, 4);

  // DQT 量化表 (len = 67: 2 len + 1 info + 64 table bytes)
  const dqt = Buffer.alloc(69);
  dqt[0] = 0xff; dqt[1] = 0xdb;
  dqt.writeUInt16BE(67, 2);
  dqt[4] = 0x00; // 8-bit precision, table 0
  for (let i = 0; i < 64; i++) dqt[5 + i] = 16 + i;

  // SOF0 1200x1200 (len = 11: 2 len + 1 precision + 2 H + 2 W + 1 components + 3 comp)
  const sof0 = Buffer.from([
    0xff, 0xc0, 0x00, 0x0b,
    0x08,
    0x04, 0xb0, // height = 1200
    0x04, 0xb0, // width  = 1200
    0x01, 0x01, 0x11, 0x00
  ]);

  // SOS + 模拟扫描数据 + EOI
  const sosAndScan = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x9a, 0xbc, 0xff, 0xd9]);
  return Buffer.concat([soi, app1, com, dqt, sof0, sosAndScan]);
}

test('1. Ed25519 离线机器码授权锁与系统时钟回拨守卫', () => {
  const localMachine = getLocalMachineId();
  assert.match(localMachine, /^AMZ8-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);

  const { token } = signLicensePayload({
    machineId: localMachine,
    customerName: '内衣大卖测试客户',
    days: 180,
    maxStores: 15
  });

  // 本机验签通过
  const okRes = verifyLicenseToken(token, { expectedMachineId: localMachine });
  assert.equal(okRes.valid, true);
  assert.equal(okRes.payload.customerName, '内衣大卖测试客户');

  // 拷到其他电脑立即拒绝
  const wrongPc = verifyLicenseToken(token, { expectedMachineId: 'AMZ8-DEAD-BEEF-9999' });
  assert.equal(wrongPc.valid, false);
  assert.equal(wrongPc.code, 'MACHINE_MISMATCH');

  // 篡改激活码中间载荷或签名字节立即验签失败（修改中间字符避免仅改 base64url 尾部 padding 未使用比特）
  const parts = token.split('.');
  const mid = Math.floor(parts[2].length / 2);
  parts[2] = parts[2].slice(0, mid) + (parts[2][mid] === 'A' ? 'B' : 'A') + parts[2].slice(mid + 1);
  const tampered = parts.join('.');
  assert.equal(verifyLicenseToken(tampered, { expectedMachineId: localMachine }).valid, false);

  // 到期后拒绝
  const futureMs = Date.now() + 200 * 24 * 3600 * 1000;
  const expired = verifyLicenseToken(token, { expectedMachineId: localMachine, nowMs: futureMs });
  assert.equal(expired.valid, false);
  assert.equal(expired.code, 'EXPIRED');

  // 防系统时间向后回拨保护
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amz-clock-'));
  const guardFile = path.join(tmpDir, '.clock-guard');
  const metaStore = new Map();
  const baseNow = Date.now();

  const step1 = checkAndRecordClock({
    getMeta: (k) => metaStore.get(k),
    setMeta: (k, v) => metaStore.set(k, v),
    guardFilePath: guardFile,
    nowMs: baseNow,
    machineId: localMachine
  });
  assert.equal(step1.ok, true);

  // 模拟客户把 Windows 时间往回调 2 小时
  const rollback = checkAndRecordClock({
    getMeta: (k) => metaStore.get(k),
    setMeta: (k, v) => metaStore.set(k, v),
    guardFilePath: guardFile,
    nowMs: baseNow - 2 * 3600 * 1000,
    machineId: localMachine
  });
  assert.equal(rollback.ok, false);
  assert.equal(rollback.code, 'CLOCK_ROLLBACK');
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('2. 美国站内衣三合一风控硬闸门与双制式尺码解析（字母码 + 文胸下胸围罩杯码）', () => {
  // 自动净化 Velcro / Lycra / Antibacterial / 100% Bamboo / Naughty + 校验 2026 75/125 双标题截断
  const dirtyListing = {
    enTitle: "Women's Naughty Lace Bra with Velcro Strap and Lycra Antibacterial Lining",
    enHighlights: 'Velcro closure, breathable antibacterial fit, 100% Bamboo softness',
    enBullets: [
      'Made of 100% Bamboo and Lycra for antimicrobial odor protection.',
      'Soft onesies inspired comfort.'
    ],
    enDescription: 'Kills odor bacteria all day.',
    enSearchTerms: 'erotic bra velcro antibacterial'
  };

  const cleanRes = inspectAndSanitizeListing(dirtyListing, {
    riskMode: 'MAINSTREAM_AD_SAFE',
    subCategoryPreset: categoryProfile.subCategoryPresets[0]
  });
  assert.equal(cleanRes.passed, true);
  assert.ok(cleanRes.sanitized.enTitle.length <= 75);
  assert.ok(cleanRes.sanitized.enHighlights.length <= 125);
  assert.doesNotMatch(cleanRes.sanitized.enTitle, /velcro|lycra|antibacterial|naughty/i);
  assert.doesNotMatch(cleanRes.sanitized.enHighlights, /velcro|antibacterial|100%\s*bamboo/i);
  assert.doesNotMatch(cleanRes.sanitized.enBullets[0], /100%\s*bamboo|antimicrobial/i);
  assert.match(cleanRes.sanitized.enBullets[0], /Viscose from Bamboo/i);
  assert.ok(cleanRes.report.autoReplacedCount >= 7);

  // 硬阻断 SKIMS / Crotchless 成人词
  const blockedRes = inspectAndSanitizeListing({
    enTitle: 'SKIMS Style Crotchless Mesh Panties',
    enBullets: ['Soft fit'],
    enDescription: 'Nice',
    enSearchTerms: 'panties'
  }, { riskMode: 'MAINSTREAM_AD_SAFE' });
  assert.equal(blockedRes.passed, false);
  assert.ok(blockedRes.report.hardBlockedCount >= 2);

  // 双尺码识别：36DD / 34E -> BRA_BAND_CUP (Cup Band)；2XL / S -> ALPHA
  const braSize = parseAndNormalizeAmzSize('34E', categoryProfile, 'Female');
  assert.equal(braSize.mode, 'BRA_BAND_CUP');
  assert.equal(braSize.sizeClass, 'Cup Band');
  assert.equal(braSize.bandSize, '34');
  assert.equal(braSize.cupSize, 'DD');

  const alphaSize = parseAndNormalizeAmzSize('2XL', categoryProfile, 'Female');
  assert.equal(alphaSize.mode, 'ALPHA');
  assert.equal(alphaSize.sizeValue, 'XX-Large');
  assert.equal(alphaSize.bodyType, 'Plus');

  // 多店颜色差异化展示名 + 统一 Color Map（含英文单色 & 多色组合装）
  const c1 = resolveColorForStore('酒红', 0, categoryProfile);
  const c2 = resolveColorForStore('酒红', 1, categoryProfile);
  assert.notEqual(c1.enColor, c2.enColor);
  assert.equal(c1.colorMap, 'Red');
  assert.equal(c2.colorMap, 'Red');

  assert.deepEqual(resolveColorForStore('Black', 0, categoryProfile), { cnColor: 'Black', enColor: 'Black', colorMap: 'Black' });
  assert.equal(resolveColorForStore('White', 0, categoryProfile).colorMap, 'White');
  assert.deepEqual(resolveColorForStore('Black+White', 0, categoryProfile), { cnColor: 'Black+White', enColor: 'Black+White', colorMap: 'Multicolor' });
  const cnCombo = resolveColorForStore('黑+白', 0, categoryProfile);
  assert.equal(cnCombo.colorMap, 'Multicolor');
  assert.match(cnCombo.enColor, /Black/i);
  assert.match(cnCombo.enColor, /White/i);
});

test('3. 图片去 EXIF 隐私剥离与多店二进制哈希唯一化微扰', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amz-img-'));
  const rawJpeg = makeSyntheticJpegWithExif();
  const imgPath = path.join(tmpDir, '1_main.jpg');
  fs.writeFileSync(imgPath, rawJpeg);

  assert.equal(rawJpeg.includes(Buffer.from('Canon EOS R5')), true);
  assert.equal(rawJpeg.includes(Buffer.from('Photoshop Export')), true);

  const store1Img = sanitizeImageForStore(imgPath, { storeId: 1, styleNo: 'BR-01', color: '黑色', slot: 'MAIN' });
  const store2Img = sanitizeImageForStore(imgPath, { storeId: 2, styleNo: 'BR-01', color: '黑色', slot: 'MAIN' });

  // EXIF 与注释 100% 抹除
  assert.equal(store1Img.buffer.includes(Buffer.from('Canon EOS R5')), false);
  assert.equal(store1Img.buffer.includes(Buffer.from('Photoshop Export')), false);

  // 尺寸结构依然合法可读 (1200x1200)
  const meta1 = inspectImageBuffer(store1Img.buffer);
  assert.equal(meta1.valid, true);
  assert.equal(meta1.width, 1200);
  assert.equal(meta1.height, 1200);

  // 即使源图片完全相同，不同店铺输出的二进制哈希也必须 100% 不同！
  assert.notEqual(store1Img.sanitizedSha256, store1Img.originalSha256);
  assert.notEqual(store1Img.sanitizedSha256, store2Img.sanitizedSha256);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('4. 全链路 HTTP 总控服务 + 导表配图 + 幂等领 UPC + 紫鸟两段式插件闭环与客户打包自检', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'amz-e2e-'));
  const dataDir = path.join(tmpRoot, 'data');
  const imgRoot = path.join(tmpRoot, 'images');

  // 准备双模式本地图片目录: <imgRoot>/BR-8801/套1/黑色/1.jpg & <imgRoot>/套2/BR-8801/黑色/1.jpg
  const dir1 = path.join(imgRoot, 'BR-8801', '套1', '黑色');
  const dir2 = path.join(imgRoot, '套2', 'BR-8801', '黑色');
  fs.mkdirSync(dir1, { recursive: true });
  fs.mkdirSync(dir2, { recursive: true });
  const sampleJpeg = makeSyntheticJpegWithExif();
  fs.writeFileSync(path.join(dir1, '1.jpg'), sampleJpeg);
  fs.writeFileSync(path.join(dir2, '1.jpg'), sampleJpeg);

  const app = createAutoListerApp({
    rootDir: path.join(__dirname, '..'),
    dataDir
  });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1) 未激活前业务接口必须被 403 硬件授权锁拦截
    const lockedRes = await fetch(`${base}/api/bootstrap`);
    assert.equal(lockedRes.status, 403);
    const lockedJson = await lockedRes.json();
    assert.equal(lockedJson.licenseLocked, true);

    const lockedListRes = await fetch(`${base}/api/fs/list-dirs`);
    assert.equal(lockedListRes.status, 403);

    const lockedPreviewRes = await fetch(`${base}/api/fs/preview-image?path=${encodeURIComponent(path.join(dir1, '1.jpg'))}`);
    assert.equal(lockedPreviewRes.status, 403);

    // 2) 签发本机离线激活码并激活
    const { token } = signLicensePayload({
      machineId: getLocalMachineId(),
      customerName: 'E2E集成测试客户',
      days: 90,
      maxStores: 10
    });
    const actRes = await fetch(`${base}/api/license/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token })
    }).then((r) => r.json());
    assert.equal(actRes.ok, true);

    // 2.1) 验证授权后 /api/fs/list-dirs 与 /api/fs/mkdir 可正常浏览本地文件夹与防路径穿越
    const listRootRes = await fetch(`${base}/api/fs/list-dirs?dir=${encodeURIComponent(imgRoot)}`).then((r) => r.json());
    assert.equal(listRootRes.ok, true);
    assert.ok(listRootRes.drives.length >= 1);
    assert.ok(listRootRes.breadcrumbs.length >= 1);
    const brFolder = listRootRes.folders.find((f) => f.name === 'BR-8801');
    assert.ok(brFolder && brFolder.subDirCount >= 1);

    const listColorRes = await fetch(`${base}/api/fs/list-dirs?dir=${encodeURIComponent(dir1)}`).then((r) => r.json());
    assert.equal(listColorRes.ok, true);
    assert.equal(listColorRes.currentSummary.imageCount, 1);
    assert.equal(listColorRes.images.length, 1);
    assert.equal(listColorRes.images[0].name, '1.jpg');
    assert.equal(listColorRes.images[0].sizeBytes, sampleJpeg.length);

    const imgPreviewRes = await fetch(`${base}/api/fs/preview-image?path=${encodeURIComponent(path.join(dir1, '1.jpg'))}`);
    assert.equal(imgPreviewRes.status, 200);
    assert.ok(String(imgPreviewRes.headers.get('content-type') || '').includes('image/jpeg'));
    const previewBuf = Buffer.from(await imgPreviewRes.arrayBuffer());
    assert.equal(previewBuf.length, sampleJpeg.length);

    const nonImgPreviewRes = await fetch(`${base}/api/fs/preview-image?path=${encodeURIComponent(path.join(__dirname, '..', 'server', 'index.cjs'))}`);
    assert.equal(nonImgPreviewRes.status, 403);

    const mkOk = await fetch(`${base}/api/fs/mkdir`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentDir: imgRoot, folderName: '测试新建目录' })
    }).then((r) => r.json());
    assert.equal(mkOk.ok, true);
    assert.equal(fs.existsSync(path.join(imgRoot, '测试新建目录')), true);

    const mkBad = await fetch(`${base}/api/fs/mkdir`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentDir: imgRoot, folderName: '../evil' })
    });
    assert.equal(mkBad.status, 400);

    // 3) 创建 2 家不同条码与异构 SKU 模式的紫鸟店铺（并调零配图等待缓冲便于秒级跑完测试），同时验证全局图片总目录持久化
    await fetch(`${base}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageWaitBufferSec: 0, globalImageRootDir: imgRoot })
    });
    const bootAfterSettings = await fetch(`${base}/api/bootstrap`).then((r) => r.json());
    assert.equal(bootAfterSettings.settings.globalImageRootDir, imgRoot);

    const st1Res = await fetch(`${base}/api/stores`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        store_name: '美站内衣1店',
        folder_alias: '套1',
        merchant_name_hint: 'LingerieStoreOne',
        brand_mode: 'GENERIC_EXEMPT',
        sku_mask: '{RAND4}-{DATE_MMDD}-{SEQ3}'
      })
    }).then((r) => r.json());
    const store1 = st1Res.store;

    const st2Res = await fetch(`${base}/api/stores`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        store_name: '美站内衣2店',
        folder_alias: '套2',
        merchant_name_hint: 'LingerieStoreTwo',
        brand_mode: 'BRAND_WITH_UPC',
        brand_name: 'VelvetCloud',
        sku_mask: 'VC_{HASH6}_{IDX2}'
      })
    }).then((r) => r.json());
    const store2 = st2Res.store;

    // 4) 导入 5 个 12 位 UPC 条码
    const bcRes = await fetch(`${base}/api/barcodes/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rawText: '712345678901\n712345678902\n712345678903\n712345678904\n712345678905'
      })
    }).then((r) => r.json());
    assert.equal(bcRes.inserted, 5);

    // 5) 构造并导入工厂中文 Excel（文胸罩杯尺码 34B, 36C，人工定死售价 $21.89）
    const xlsxBuf = buildXlsxBuffer([
      {
        name: 'Sheet1',
        headers: ['款号', '中文品名', '细分品类', '面料成分', '钢圈类型', '闭合方式', '颜色', '尺码', '美金售价'],
        rows: [
          ['BR-8801', '无钢圈竹纤维透气聚拢文胸', '日常文胸', '100%竹纤维', '无钢圈', '后排扣', '黑色', '34B, 36C', 21.89]
        ]
      }
    ]);

    const impRes = await fetch(`${base}/api/import/excel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: 'factory.xlsx',
        fileBase64: xlsxBuf.toString('base64'),
        imageRootDir: imgRoot
      })
    }).then((r) => r.json());
    assert.equal(impRes.ok, true);
    assert.equal(impRes.importedCount, 1);

    const stylesList = await fetch(`${base}/api/styles`).then((r) => r.json());
    const styleId = stylesList.styles[0].id;

    // 5.1) 验证单店配图模式 (STORE:<id>) 仅体检目标店且保留其他店既有映射，再切回全部店铺模式 (ALL_STORES)
    const rescanSingle = await fetch(`${base}/api/styles/rescan-images`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageRootDir: dir1, imageScope: `STORE:${store1.id}` })
    }).then((r) => r.json());
    assert.equal(rescanSingle.ok, true);
    assert.equal(rescanSingle.imageScope, `STORE:${store1.id}`);
    assert.equal(rescanSingle.warningCount, 0);

    const afterSingleStyles = await fetch(`${base}/api/styles`).then((r) => r.json());
    const afterSingleMap = JSON.parse(afterSingleStyles.styles[0].image_map_json || '{}');
    assert.ok(afterSingleMap[String(store1.id)]);
    assert.ok(afterSingleMap[String(store2.id)]);

    const rescanAll = await fetch(`${base}/api/styles/rescan-images`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageRootDir: imgRoot, imageScope: 'ALL_STORES' })
    }).then((r) => r.json());
    assert.equal(rescanAll.ok, true);
    assert.equal(rescanAll.imageScope, 'ALL_STORES');

    // 6) 执行一货多店裂变（1 款 × 2 店 = 2 套完全不同的 Listing + 2店消耗 2 个 UPC）
    const fis1 = await fetch(`${base}/api/fission/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ styleIds: [styleId], storeIds: [store1.id, store2.id] })
    }).then((r) => r.json());
    assert.equal(fis1.generatedCount, 2);
    assert.equal(fis1.stats.barcodeStats.claimed, 2);

    // 再次重跑裂变：验证 UPC 幂等复用，绝不多消耗第 3 个条码！
    const fis2 = await fetch(`${base}/api/fission/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ styleIds: [styleId], storeIds: [store1.id, store2.id] })
    }).then((r) => r.json());
    assert.equal(fis2.stats.barcodeStats.claimed, 2);

    const tasksData = await fetch(`${base}/api/tasks`).then((r) => r.json());
    assert.equal(tasksData.tasks.length, 2);
    const t1 = tasksData.tasks.find((t) => t.store_id === store1.id);
    const t2 = tasksData.tasks.find((t) => t.store_id === store2.id);
    assert.notEqual(t1.en_title, t2.en_title);
    assert.ok(t1.en_title.length <= 75);
    assert.ok(t2.en_title.length <= 75);
    assert.ok(t1.en_highlights.length > 0 && t1.en_highlights.length <= 125);
    assert.notEqual(t1.parent_sku, t2.parent_sku);
    assert.equal(t1.size_mode, 'BRA_BAND_CUP');

    // 验证人工定死美金价 $21.89 分毫不差
    const t2Variants = JSON.parse(t2.variants_json);
    assert.equal(t2Variants[0].priceUsd, 21.89);
    assert.match(t2Variants[0].barcode, /^71234567890\d$/);

    // 7) 批量放行入紫鸟队列
    const relRes = await fetch(`${base}/api/tasks/release`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskIds: [t1.id, t2.id] })
    }).then((r) => r.json());
    assert.equal(relRes.released, 2);

    // 8) 验证紫鸟插件防串店硬锁：拿 2 店口令在 1 店窗口握手必须 409 硬阻断！
    const crossCheck = await fetch(`${base}/api/plugin/handshake?merchantName=LingerieStoreOne`, {
      headers: { 'X-Store-Token': store2.store_token }
    });
    assert.equal(crossCheck.status, 409);

    // 正确窗口握手通过
    const okHs = await fetch(`${base}/api/plugin/handshake?merchantName=LingerieStoreTwo`, {
      headers: { 'X-Store-Token': store2.store_token }
    }).then((r) => r.json());
    assert.equal(okHs.ok, true);
    assert.equal(okHs.queue.queuedBuild, 1);

    // 9) 模拟紫鸟插件跑完第一棒建档 + 第二棒拉取去 EXIF 图片流并回写 ASIN
    const claimBuild = await fetch(`${base}/api/plugin/claim-next-build`, {
      method: 'POST',
      headers: { 'X-Store-Token': store2.store_token }
    }).then((r) => r.json());
    assert.equal(claimBuild.hasTask, true);
    assert.equal(claimBuild.task.id, t2.id);

    await fetch(`${base}/api/plugin/report-build`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Store-Token': store2.store_token },
      body: JSON.stringify({ taskId: t2.id, success: true })
    });

    const claimImg = await fetch(`${base}/api/plugin/claim-next-image-task`, {
      method: 'POST',
      headers: { 'X-Store-Token': store2.store_token }
    }).then((r) => r.json());
    assert.equal(claimImg.hasTask, true);
    assert.equal(claimImg.waitRemainingSec, 0);

    const imgBytes = await fetch(
      `${base}/api/plugin/image-bytes?taskId=${t2.id}&cnColor=${encodeURIComponent('黑色')}&slot=MAIN`,
      { headers: { 'X-Store-Token': store2.store_token } }
    ).then((r) => r.json());
    assert.equal(imgBytes.ok, true);
    assert.equal(Buffer.from(imgBytes.base64, 'base64').includes(Buffer.from('Canon EOS R5')), false);

    const repSku = claimImg.imageTask.colorGroups[0].representativeSku;
    await fetch(`${base}/api/plugin/report-complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Store-Token': store2.store_token },
      body: JSON.stringify({
        taskId: t2.id,
        parentAsin: 'B0PARENT88',
        childAsins: { [repSku]: 'B0CHILD881' }
      })
    });

    // 10) 验证异构子 SKU 秒查工厂原款号与 ASIN 回写
    const lookup = await fetch(`${base}/api/sku-mappings?q=${encodeURIComponent(repSku)}`).then((r) => r.json());
    assert.equal(lookup.mappings.length, 1);
    assert.equal(lookup.mappings[0].style_no, 'BR-8801');
    assert.equal(lookup.mappings[0].asin, 'B0CHILD881');

    // 11) 验证双模式共存：竞品 ASIN 表格解析 (/dp/链接提取) + PATCH 切换回预设模式
    const dualXlsxBuf = buildXlsxBuffer([
      {
        name: 'Sheet1',
        headers: ['款号', '中文品名', '细分品类', '面料成分', '颜色', '尺码', '美金售价', '竞品ASIN'],
        rows: [
          ['LG-9901', '高腰罗纹瑜伽运动打底裤', '日常文胸', '80%锦纶, 20%氨纶', '黑色', 'S, M', 19.99, 'https://www.amazon.com/dp/B0HV7DDHZG?th=1'],
          ['UW-9902', '无痕冰丝女士三角内裤', '女士内裤', '85%锦纶, 15%氨纶', '肤色', 'M', 15.99, '']
        ]
      }
    ]);
    const impDualRes = await fetch(`${base}/api/import/excel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: 'dual_mode.xlsx',
        fileBase64: dualXlsxBuf.toString('base64')
      })
    }).then((r) => r.json());
    assert.equal(impDualRes.ok, true);
    assert.equal(impDualRes.importedCount, 2);

    const allStylesAfterDual = (await fetch(`${base}/api/styles`).then((r) => r.json())).styles;
    const copyStyle = allStylesAfterDual.find((s) => s.style_no === 'LG-9901');
    const presetStyle = allStylesAfterDual.find((s) => s.style_no === 'UW-9902');
    assert.equal(copyStyle.reference_asin, 'B0HV7DDHZG');
    assert.equal(presetStyle.reference_asin, '');

    await fetch(`${base}/api/fission/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ styleIds: [copyStyle.id, presetStyle.id], storeIds: [store1.id] })
    });
    const dualTasks = (await fetch(`${base}/api/tasks?storeId=${store1.id}`).then((r) => r.json())).tasks;
    const copyTask = dualTasks.find((t) => t.style_no === 'LG-9901');
    const presetTask = dualTasks.find((t) => t.style_no === 'UW-9902');
    const copyAttr = JSON.parse(copyTask.attributes_json);
    const presetAttr = JSON.parse(presetTask.attributes_json);
    assert.equal(copyAttr.creationMode, 'COPY_ASIN');
    assert.equal(copyAttr.referenceAsin, 'B0HV7DDHZG');
    assert.equal(presetAttr.creationMode, 'PRESET_NODE');
    assert.equal(presetAttr.referenceAsin, '');

    // 验证 PATCH /api/styles/:id 清空竞品 ASIN 可随时切回方案1预设模式，并可重新指定新 ASIN
    const clearedStyle = await fetch(`${base}/api/styles/${copyStyle.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ referenceAsin: '' })
    }).then((r) => r.json());
    assert.equal(clearedStyle.ok, true);
    assert.equal(clearedStyle.style.reference_asin, '');

    const reboundStyle = await fetch(`${base}/api/styles/${presetStyle.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ referenceAsin: 'b0h7r7r42g' })
    }).then((r) => r.json());
    assert.equal(reboundStyle.ok, true);
    assert.equal(reboundStyle.style.reference_asin, 'B0H7R7R42G');

    // 12) 验证紫鸟店铺统一存图目录 (<紫鸟根目录>/<全半角店名>/产品图片/<款号>/<颜色>/) 与换图热更新覆盖
    const znImgRoot = path.join(tmpRoot, 'ziniao-root');
    const znStoreProductImg = path.join(znImgRoot, '文--FS．YUNWEN', '产品图片', 'BR-8801', '黑色');
    fs.mkdirSync(znStoreProductImg, { recursive: true });
    fs.writeFileSync(path.join(znStoreProductImg, '1.jpg'), sampleJpeg);
    const znScan = scanStyleImages(
      znImgRoot,
      { styleNo: 'BR-8801', colors: ['黑色'] },
      [{ id: 9, store_name: '文--FS.YUNWEN', folder_alias: '' }]
    );
    assert.equal(znScan.warnings.length, 0);
    assert.equal(znScan.imageMap['9']['黑色'].length, 1);
    assert.equal(znScan.imageMap['9']['黑色'][0].width, 1200);

    // 12.1) 验证英文颜色名 (Black) 可反向匹配本地中文颜色文件夹 (黑色)
    const znEnColorScan = scanStyleImages(
      znImgRoot,
      { styleNo: 'BR-8801', colors: ['Black'] },
      [{ id: 9, store_name: '文--FS.YUNWEN', folder_alias: '' }],
      categoryProfile
    );
    assert.equal(znEnColorScan.warnings.length, 0);
    assert.equal(znEnColorScan.imageMap['9'].Black.length, 1);
    assert.equal(znEnColorScan.imageMap['9'].Black[0].width, 1200);

    // 验证源图更新后脱敏图片缓存即时同步覆盖（不因旧文件已存在而跳过）
    const store1DirBefore = fs.readFileSync(
      path.join(dataDir, 'ziniao-bridge', store1.store_token, 'images', `task_${t1.id}`, 'c0_MAIN.jpg')
    );
    const modifiedJpeg = Buffer.from(sampleJpeg);
    modifiedJpeg[modifiedJpeg.length - 5] ^= 0x0f;
    fs.writeFileSync(path.join(dir1, '1.jpg'), modifiedJpeg);
    const rescanSwap = await fetch(`${base}/api/styles/rescan-images`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageRootDir: imgRoot })
    }).then((r) => r.json());
    assert.equal(rescanSwap.ok, true);
    const store1DirAfter = fs.readFileSync(
      path.join(dataDir, 'ziniao-bridge', store1.store_token, 'images', `task_${t1.id}`, 'c0_MAIN.jpg')
    );
    assert.equal(store1DirBefore.equals(store1DirAfter), false);

    // 12.5) 验证 1000+ 款批量总表自动按款号对图 + 「一款一目录」表图一体导入 + 单款 PATCH 独立图片目录覆盖
    const customProductDir = path.join(tmpRoot, 'standalone-product-BR9901');
    const customBlackDir = path.join(customProductDir, 'Black');
    fs.mkdirSync(customBlackDir, { recursive: true });
    fs.writeFileSync(path.join(customBlackDir, '1.jpg'), sampleJpeg);
    const singleProdXlsx = buildXlsxBuffer([
      {
        name: 'Sheet1',
        headers: ['款号', '中文品名', '细分品类', '面料成分', '颜色', '尺码', '美金售价'],
        rows: [
          ['BR-9901', '单款目录直导文胸', '日常文胸', '82%锦纶, 18%氨纶', '黑色', '34B', 23.5]
        ]
      }
    ]);
    fs.writeFileSync(path.join(customProductDir, 'BR-9901.xlsx'), singleProdXlsx);
    const prodDirImpRes = await fetch(`${base}/api/import/product-dir`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ productDir: customProductDir })
    }).then((r) => r.json());
    assert.equal(prodDirImpRes.ok, true);
    assert.equal(prodDirImpRes.importedCount, 1);

    const br9901 = (await fetch(`${base}/api/styles`).then((r) => r.json())).styles.find((s) => s.style_no === 'BR-9901');
    assert.equal(br9901.image_root_dir, customProductDir);
    const br9901Map = JSON.parse(br9901.image_map_json);
    assert.equal(br9901Map[String(store1.id)]['黑色'].length, 1);

    const customRedDir = path.join(tmpRoot, 'override-BR9902', '黑色');
    fs.mkdirSync(customRedDir, { recursive: true });
    fs.writeFileSync(path.join(customRedDir, '1.jpg'), sampleJpeg);
    const patchedImgStyle = await fetch(`${base}/api/styles/${presetStyle.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageRootDir: path.join(tmpRoot, 'override-BR9902') })
    }).then((r) => r.json());
    assert.equal(patchedImgStyle.ok, true);
    const patchedMap = JSON.parse(patchedImgStyle.style.image_map_json);
    assert.equal(patchedMap[String(store1.id)]['肤色'] || undefined, undefined);

    // 12.6) 验证「表格现成英文文案直填（跳过自动生成）」+「独立包装尺寸重量(含 g→kg 转换)」透传到任务与 manifest
    const directPkgXlsx = buildXlsxBuffer([
      {
        name: 'Sheet1',
        headers: [
          '款号', '中文品名', '细分品类', '面料成分', '风格', '商品款式', '特殊尺寸', '单位计数',
          '闭合方式', '肩带类型', '内衣类型', '背部样式', '胸罩设计', '颜色', '尺码', '美金售价',
          '包装长(cm)', '包装宽(cm)', '包装高(cm)', '包装重量(g)',
          '英文标题', '商品亮点', '要点1', '要点2', '要点3', '产品描述', '后台搜索词'
        ],
        rows: [
          [
            'DIRECT-901', '表格直填文胸测试款', '日常文胸', '82%锦纶, 18%氨纶', 'Bohemian', 'Push-Up', '大码', '3 Count',
            '前扣', '无肩带', '有钢圈', '交叉背', '聚拢', '黑色', '34B', 24.5,
            28, 19.5, 4.5, 160,
            'Direct Exact Bra Title Test Only',
            'Custom Highlight Phrase',
            'Exact bullet one from sheet.',
            'Exact bullet two from sheet.',
            'Exact bullet three from sheet.',
            'Exact product description written by operator.',
            'direct bra keyword exact'
          ]
        ]
      }
    ]);
    const directImpRes = await fetch(`${base}/api/import/excel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: 'direct.xlsx', fileBase64: directPkgXlsx.toString('base64') })
    }).then((r) => r.json());
    assert.equal(directImpRes.ok, true);
    const directStyle = (await fetch(`${base}/api/styles`).then((r) => r.json())).styles.find((s) => s.style_no === 'DIRECT-901');
    const directFis = await fetch(`${base}/api/fission/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ styleIds: [directStyle.id], storeIds: [store1.id] })
    }).then((r) => r.json());
    assert.equal(directFis.generatedCount, 1);
    const directTask = (await fetch(`${base}/api/tasks`).then((r) => r.json())).tasks.find((t) => t.style_no === 'DIRECT-901');
    assert.equal(directTask.en_title, 'Direct Exact Bra Title Test Only');
    assert.equal(directTask.en_highlights, 'Custom Highlight Phrase');
    assert.deepEqual(JSON.parse(directTask.en_bullets_json), [
      'Exact bullet one from sheet.',
      'Exact bullet two from sheet.',
      'Exact bullet three from sheet.'
    ]);
    assert.equal(directTask.en_description, 'Exact product description written by operator.');
    assert.equal(directTask.en_search_terms, 'direct bra keyword exact');
    const directReport = JSON.parse(directTask.guard_report_json);
    assert.equal(directReport.copyProvider, 'excel-direct');
    const directAttr = JSON.parse(directTask.attributes_json);
    assert.deepEqual(directAttr.packageDimensions, { lengthCm: 28, widthCm: 19.5, heightCm: 4.5, weightKg: 0.16 });
    assert.equal(directAttr.styleName, 'Bohemian');
    assert.equal(directAttr.styleNameCustom, true);
    assert.equal(directAttr.itemStyle, 'Push-Up');
    assert.equal(directAttr.specialSize, 'Plus Size');
    assert.equal(directAttr.unitCount, 3);
    assert.equal(directAttr.unitCountType, 'Count');
    assert.equal(directAttr.backStyle, 'Criss-Cross Back');
    assert.equal(directAttr.braDesign, 'Push-Up');
    assert.equal(directAttr.strapType, 'Strapless');
    assert.equal(directAttr.underwireType, 'Wired');
    assert.equal(directAttr.closureType, 'Clips');
    assert.equal(directAttr.department, 'Womens');

    // 12.6b) 验证 1:1 校准后的亚马逊官方 enum（固定双肩带 -> Non-Adjustable, 系带背 -> Strappy Back, 及旧英文别名自动纠偏）
    const officialEnumXlsx = buildXlsxBuffer([
      {
        name: 'Sheet1',
        headers: [
          '款号', '中文品名', '细分品类', '面料成分', '风格', '商品款式', '特殊尺寸', '单位计数',
          '扣合類型', '肩带类型', '内衣类型', '背部样式', '胸罩设计', '颜色', '尺码', '美金售价'
        ],
        rows: [
          [
            'ENUM-902', '官方枚举校验文胸', '日常文胸', '85%锦纶, 15%氨纶', '日常', 'Full Coverage', '标准', '1',
            'Hook and Eye', '固定双肩带', '无钢圈', '系带背', '日常', '黑色', '34B', 21.99
          ]
        ]
      }
    ]);
    const enumImpRes = await fetch(`${base}/api/import/excel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: 'enum-check.xlsx', fileBase64: officialEnumXlsx.toString('base64') })
    }).then((r) => r.json());
    assert.equal(enumImpRes.ok, true);
    const enumStyle = (await fetch(`${base}/api/styles`).then((r) => r.json())).styles.find((s) => s.style_no === 'ENUM-902');
    const enumExtra = JSON.parse(enumStyle.extra_facts_json);
    assert.equal(enumStyle.closure_type, 'Hook & Eye');
    assert.equal(enumStyle.strap_type, 'Non-Adjustable');
    assert.equal(enumStyle.underwire_type, 'Wire Free');
    assert.equal(enumExtra.itemStyle, 'Full-Coverage');
    assert.equal(enumExtra.backStyle, 'Strappy Back');

    // 12.7) 验证带红/黄/蓝必填标记的 36 列 sample.xlsx 导出与回环重新导入 100% 兼容
    const sampleResp = await fetch(`${base}/api/import/sample.xlsx`);
    assert.equal(sampleResp.status, 200);
    const sampleBuf = Buffer.from(await sampleResp.arrayBuffer());
    const parsedSample = parseSpreadsheetBuffer(sampleBuf, 'sample.xlsx');
    assert.equal(parsedSample.sheets.length, 2);
    assert.equal(parsedSample.sheets[0].name, '工厂内衣参数样表');
    assert.equal(parsedSample.sheets[1].name, '亚马逊必填项说明');
    const hdr0 = parsedSample.primaryRows[0];
    assert.equal(hdr0.length, 36);
    assert.ok(hdr0.includes('*款号(必填)'));
    assert.ok(hdr0.includes('变体模式(选填)'));
    assert.ok(hdr0.includes('变体标题(选填)'));
    assert.ok(hdr0.includes('免UPC(选填)'));
    assert.ok(hdr0.includes('UPC条码(选填)'));
    assert.ok(hdr0.includes('*风格(必填)'));
    assert.ok(hdr0.includes('*商品款式(必填)'));
    assert.ok(hdr0.includes('*特殊尺寸(必填)'));
    assert.ok(hdr0.includes('*单位计数(必填)'));
    assert.ok(hdr0.includes('*扣合類型(必填)'));
    assert.ok(hdr0.includes('*肩带类型(必填)'));
    assert.ok(hdr0.includes('*内衣类型(必填)'));
    assert.ok(hdr0.includes('*背部样式(必填)'));
    assert.ok(hdr0.includes('*胸罩设计(必填)'));
    assert.ok(hdr0.includes('*腰型(内裤必填)'));
    assert.ok(hdr0.includes('*英文标题(必填)'));
    assert.ok(hdr0.includes('包装长(cm,选填)'));
    assert.ok(hdr0.includes('包装重量(kg,选填)'));
    assert.ok(hdr0.includes('竞品ASIN(推荐)'));

    const sampleImpRes = await fetch(`${base}/api/import/excel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: 'sample-marked.xlsx', fileBase64: sampleBuf.toString('base64') })
    }).then((r) => r.json());
    assert.equal(sampleImpRes.ok, true);
    assert.equal(sampleImpRes.importedCount, 2);
    assert.deepEqual(sampleImpRes.importedStyleNos, ['UW-2601', 'BR-2602']);
    const allStylesAfterSample = (await fetch(`${base}/api/styles`).then((r) => r.json())).styles;
    const uwSample = allStylesAfterSample.find((s) => s.style_no === 'UW-2601');
    const brSample = allStylesAfterSample.find((s) => s.style_no === 'BR-2602');
    assert.equal(uwSample.sub_category_id, 'womens_panties');
    assert.equal(brSample.sub_category_id, 'everyday_bras');
    assert.equal(uwSample.closure_type, 'Pull-On');
    assert.equal(uwSample.rise_style, 'Mid Rise');
    assert.equal(brSample.closure_type, 'Hook & Eye');
    assert.equal(brSample.strap_type, 'Adjustable');
    assert.equal(brSample.underwire_type, 'Wire Free');
    const uwExtra = JSON.parse(uwSample.extra_facts_json);
    const brExtra = JSON.parse(brSample.extra_facts_json);
    assert.equal(uwExtra.styleName, 'Seamless');
    assert.equal(uwExtra.itemStyle, 'Bikini');
    assert.equal(uwExtra.specialSize, 'Standard');
    assert.equal(uwExtra.unitCount, 1);
    assert.equal(uwExtra.unitCountType, 'Count');
    assert.equal(uwExtra.hasVariations, true);
    assert.equal(uwExtra.gtinExempt, true);
    assert.equal(brExtra.styleName, 'Everyday');
    assert.equal(brExtra.itemStyle, 'Bralette');
    assert.equal(brExtra.specialSize, 'Standard');
    assert.equal(brExtra.unitCount, 1);
    assert.equal(brExtra.backStyle, 'U-Back');
    assert.equal(brExtra.braDesign, 'T-Shirt');
    assert.equal(uwExtra.hasDirectCopy, true);
    assert.equal(brExtra.hasDirectCopy, true);
    assert.equal(uwExtra.enBullets.length, 5);
    assert.equal(brExtra.enBullets.length, 5);
    assert.deepEqual(uwExtra.packageDimensions, { lengthCm: 22, widthCm: 16, heightCm: 3, weightKg: 0.15 });
    assert.deepEqual(brExtra.packageDimensions, { lengthCm: 25, widthCm: 20, heightCm: 4, weightKg: 0.18 });

    // 12.8) 验证方案A「在线填表器」：稀疏残码变体、自定义变体标题、整款/单行免UPC与独立UPC、单品无变体直接生成.xlsx与入库闭环
    const onlineProductsPayload = [
      {
        styleNo: 'ONLINE-A1',
        cnName: '在线填款稀疏变体文胸',
        subCategory: '日常文胸',
        hasVariations: true,
        gtinExempt: true,
        variants: [
          { color: '黑色', size: '34B', priceUsd: 21.99, variantTitle: 'Custom Child Black 34B Only', gtinExempt: true, barcode: '' },
          { color: '黑色', size: '34C', priceUsd: 21.99, variantTitle: 'Custom Child Black 34C Only', gtinExempt: true, barcode: '' },
          { color: '红色', size: '36B', priceUsd: 23.99, variantTitle: 'Custom Child Red 36B Only', gtinExempt: false, barcode: '012345678905' }
        ],
        fabric: '82%锦纶, 18%氨纶',
        styleName: '日常',
        itemStyle: 'Bralette',
        specialSize: '标准',
        unitCount: '1',
        closureType: '后排扣',
        strapType: '可调节肩带',
        underwireType: '无钢圈',
        backStyle: 'U型背',
        braDesign: '日常',
        pkgLengthCm: 25,
        pkgWidthCm: 20,
        pkgHeightCm: 4,
        pkgWeightKg: 0.18,
        enTitle: 'Online Bra Parent Exact Title',
        enHighlights: 'Wire-Free Soft Knit, Back Closure',
        enBullets: ['Bullet 1 exact line', 'Bullet 2 exact line'],
        enDescription: 'Online builder direct description for A1.',
        enSearchTerms: 'online bra sparse'
      },
      {
        styleNo: 'ONLINE-B2',
        cnName: '在线填款单品无变体内裤',
        subCategory: '女士内裤',
        hasVariations: false,
        gtinExempt: true,
        variants: [
          { color: '黑色', size: 'M', priceUsd: 15.99, variantTitle: '', gtinExempt: true, barcode: '' }
        ],
        fabric: '85%锦纶, 15%氨纶',
        styleName: '无痕',
        itemStyle: 'Bikini',
        specialSize: '标准',
        unitCount: '1',
        closureType: '套头',
        riseStyle: '中腰',
        pkgLengthCm: 20,
        pkgWidthCm: 15,
        pkgHeightCm: 3,
        pkgWeightKg: 0.12,
        enTitle: 'Online Single Panty Exact Title',
        enBullets: ['Single bullet one'],
        enDescription: 'Online builder single item B2.'
      }
    ];

    const builderXlsxResp = await fetch(`${base}/api/import/builder-xlsx`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ products: onlineProductsPayload })
    });
    assert.equal(builderXlsxResp.status, 200);
    const builderXlsxBuf = Buffer.from(await builderXlsxResp.arrayBuffer());
    const builderParsed = parseSpreadsheetBuffer(builderXlsxBuf, 'online.xlsx');
    assert.equal(builderParsed.sheets.length, 2);
    assert.equal(builderParsed.primaryRows[0].length, 36);
    assert.equal(builderParsed.primaryRows.length, 5); // 1 header + 3 A1 rows + 1 B2 row

    const builderSubRes = await fetch(`${base}/api/import/builder-submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ products: onlineProductsPayload, alsoReturnXlsx: true })
    }).then((r) => r.json());
    assert.equal(builderSubRes.ok, true);
    assert.equal(builderSubRes.importedCount, 2);
    assert.deepEqual(builderSubRes.importedStyleNos, ['ONLINE-A1', 'ONLINE-B2']);
    assert.ok(builderSubRes.xlsxBase64);

    const stylesAfterBuilder = (await fetch(`${base}/api/styles`).then((r) => r.json())).styles;
    const stA1 = stylesAfterBuilder.find((s) => s.style_no === 'ONLINE-A1');
    const stB2 = stylesAfterBuilder.find((s) => s.style_no === 'ONLINE-B2');
    assert.ok(stA1 && stB2);

    const fisBuilder = await fetch(`${base}/api/fission/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ styleIds: [stA1.id, stB2.id], storeIds: [store1.id] })
    }).then((r) => r.json());
    assert.equal(fisBuilder.generatedCount, 2);

    const tasksAfterBuilder = (await fetch(`${base}/api/tasks`).then((r) => r.json())).tasks;
    const tA1 = tasksAfterBuilder.find((t) => t.style_no === 'ONLINE-A1');
    const tB2 = tasksAfterBuilder.find((t) => t.style_no === 'ONLINE-B2');
    const a1Vars = JSON.parse(tA1.variants_json);
    assert.equal(a1Vars.length, 3); // 精确残码：3行即3个子体，绝不捏造 红色/34B 等幻影组合
    assert.equal(a1Vars[0].customTitle, 'Custom Child Black 34B Only');
    assert.equal(a1Vars[1].customTitle, 'Custom Child Black 34C Only');
    assert.equal(a1Vars[2].customTitle, 'Custom Child Red 36B Only');
    assert.equal(a1Vars[0].gtinExempt, true);
    assert.equal(a1Vars[0].barcode, '');
    assert.equal(a1Vars[1].gtinExempt, true);
    assert.equal(a1Vars[1].barcode, '');
    assert.equal(a1Vars[2].gtinExempt, false);
    assert.equal(a1Vars[2].barcode, '012345678905');
    assert.equal(a1Vars[2].barcodeType, 'UPC');

    const b2Attr = JSON.parse(tB2.attributes_json);
    assert.equal(b2Attr.hasVariations, false);
    assert.equal(b2Attr.gtinExempt, true);

    // 12.9) 验证单轴变体：「仅颜色变体 (COLOR_ONLY)」与「仅尺码变体 (SIZE_ONLY)」（含无固定颜色时从 <款号>/1.jpg 直扫配图）
    const szOnlyDir = path.join(imgRoot, 'ONLINE-S2');
    fs.mkdirSync(szOnlyDir, { recursive: true });
    fs.writeFileSync(path.join(szOnlyDir, '1.jpg'), sampleJpeg);
    const colOnlyRedDir = path.join(imgRoot, 'ONLINE-C1', '红色');
    const colOnlyBeigeDir = path.join(imgRoot, 'ONLINE-C1', '肤色');
    const colOnlyBlackDir = path.join(imgRoot, 'ONLINE-C1', 'Black');
    const colOnlyComboDir = path.join(imgRoot, 'ONLINE-C1', '黑+白');
    fs.mkdirSync(colOnlyRedDir, { recursive: true });
    fs.mkdirSync(colOnlyBeigeDir, { recursive: true });
    fs.mkdirSync(colOnlyBlackDir, { recursive: true });
    fs.mkdirSync(colOnlyComboDir, { recursive: true });
    fs.writeFileSync(path.join(colOnlyRedDir, '1.jpg'), sampleJpeg);
    fs.writeFileSync(path.join(colOnlyBeigeDir, '1.jpg'), sampleJpeg);
    fs.writeFileSync(path.join(colOnlyBlackDir, '1.jpg'), sampleJpeg);
    fs.writeFileSync(path.join(colOnlyComboDir, '1.jpg'), sampleJpeg);

    const singleAxisPayload = [
      {
        styleNo: 'ONLINE-C1',
        cnName: '仅颜色变体多色内裤',
        subCategory: '女士内裤',
        variationMode: 'COLOR_ONLY',
        hasVariations: true,
        fixedSize: '均码',
        gtinExempt: true,
        variants: [
          { color: '红色', size: '', priceUsd: 16.99, variantTitle: '', gtinExempt: true, barcode: '' },
          { color: '肤色', size: '', priceUsd: 17.99, variantTitle: '', gtinExempt: true, barcode: '' },
          { color: 'Black', size: '', priceUsd: 16.99, variantTitle: '', gtinExempt: true, barcode: '' },
          { color: '黑+白', size: '', priceUsd: 18.99, variantTitle: '', gtinExempt: true, barcode: '' }
        ],
        fabric: '85%锦纶, 15%氨纶',
        styleName: '无痕',
        itemStyle: 'Bikini',
        specialSize: '标准',
        unitCount: '1',
        closureType: '套头',
        strapType: '可调节肩带',
        underwireType: '无钢圈',
        backStyle: 'U型背',
        braDesign: '无钢圈',
        riseStyle: '中腰',
        pkgLengthCm: 22,
        pkgWidthCm: 16,
        pkgHeightCm: 3,
        pkgWeightKg: 0.15,
        enTitle: 'Single Axis Color Only Bikini',
        enBullets: ['Color only bullet 1'],
        enDescription: 'Color only panty test.'
      },
      {
        styleNo: 'ONLINE-S2',
        cnName: '仅尺码变体文胸',
        subCategory: '日常文胸',
        variationMode: 'SIZE_ONLY',
        hasVariations: true,
        fixedColor: '',
        gtinExempt: true,
        variants: [
          { color: '', size: 'S', priceUsd: 21.99, variantTitle: '', gtinExempt: true, barcode: '' },
          { color: '', size: 'M', priceUsd: 21.99, variantTitle: '', gtinExempt: true, barcode: '' },
          { color: '', size: 'L', priceUsd: 22.99, variantTitle: '', gtinExempt: true, barcode: '' }
        ],
        fabric: '82%锦纶, 18%氨纶',
        styleName: '日常',
        itemStyle: 'Bralette',
        specialSize: '标准',
        unitCount: '1',
        closureType: '后排扣',
        strapType: '可调节肩带',
        underwireType: '无钢圈',
        backStyle: 'U型背',
        braDesign: '无钢圈',
        pkgLengthCm: 25,
        pkgWidthCm: 20,
        pkgHeightCm: 4,
        pkgWeightKg: 0.18,
        enTitle: 'Single Axis Size Only Bra',
        enBullets: ['Size only bullet 1'],
        enDescription: 'Size only bra test.'
      },
      {
        styleNo: 'ONLINE-S3',
        cnName: '仅尺码变体含固定色',
        subCategory: '日常文胸',
        variationMode: 'SIZE_ONLY',
        hasVariations: true,
        fixedColor: '黑色',
        gtinExempt: true,
        variants: [
          { color: '', size: '34B', priceUsd: 24.99, variantTitle: '', gtinExempt: true, barcode: '' },
          { color: '', size: '36C', priceUsd: 24.99, variantTitle: '', gtinExempt: true, barcode: '' }
        ],
        fabric: '82%锦纶, 18%氨纶',
        styleName: '日常',
        itemStyle: 'Bralette',
        specialSize: '标准',
        unitCount: '1',
        closureType: '后排扣',
        strapType: '可调节肩带',
        underwireType: '无钢圈',
        backStyle: 'U型背',
        braDesign: '无钢圈',
        pkgLengthCm: 25,
        pkgWidthCm: 20,
        pkgHeightCm: 4,
        pkgWeightKg: 0.18,
        enTitle: 'Single Axis Size Only Fixed Color Bra',
        enBullets: ['Fixed color bullet 1'],
        enDescription: 'Size only fixed black bra test.'
      }
    ];

    const singleAxisSub = await fetch(`${base}/api/import/builder-submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ products: singleAxisPayload, imageRootDir: imgRoot })
    }).then((r) => r.json());
    assert.equal(singleAxisSub.ok, true);
    assert.equal(singleAxisSub.importedCount, 3);

    const stylesSingleAxis = (await fetch(`${base}/api/styles`).then((r) => r.json())).styles;
    const stC1 = stylesSingleAxis.find((s) => s.style_no === 'ONLINE-C1');
    const stS2 = stylesSingleAxis.find((s) => s.style_no === 'ONLINE-S2');
    const stS3 = stylesSingleAxis.find((s) => s.style_no === 'ONLINE-S3');
    assert.equal(JSON.parse(stC1.sizes_json).length, 1); // 仅固定尺码 均码
    assert.equal(JSON.parse(stS2.colors_json).length, 0); // 绝不捏造默认黑色
    const s2ImgMap = JSON.parse(stS2.image_map_json);
    assert.equal(s2ImgMap[String(store1.id)]['__DEFAULT__']?.length, 1);

    await fetch(`${base}/api/fission/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ styleIds: [stC1.id, stS2.id, stS3.id], storeIds: [store1.id] })
    });
    const saTasks = (await fetch(`${base}/api/tasks`).then((r) => r.json())).tasks;
    const tC1 = saTasks.find((t) => t.style_no === 'ONLINE-C1');
    const tS2 = saTasks.find((t) => t.style_no === 'ONLINE-S2');
    const tS3 = saTasks.find((t) => t.style_no === 'ONLINE-S3');
    assert.equal(tC1.variation_theme, 'COLOR_NAME');
    assert.equal(tS2.variation_theme, 'SIZE_NAME');
    assert.equal(tS3.variation_theme, 'SIZE_NAME');
    const c1Vars = JSON.parse(tC1.variants_json);
    assert.equal(c1Vars.length, 4);
    assert.equal(new Set(c1Vars.map((v) => v.enColor.toLowerCase())).size, 4);
    assert.equal(c1Vars[2].colorMap, 'Black');
    assert.equal(c1Vars[3].colorMap, 'Multicolor');
    assert.equal(JSON.parse(tS2.variants_json).length, 3);
    assert.equal(JSON.parse(tC1.attributes_json).fixedSizeInfo?.sizeValue, 'One Size');
    assert.equal(JSON.parse(tS3.attributes_json).fixedColor?.colorMap, 'Black');

    await fetch(`${base}/api/tasks/release`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskIds: [tS2.id] })
    });
    const manifestS2 = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'ziniao-bridge', store1.store_token, 'store-manifest.json'), 'utf-8')
    ).tasks.find((t) => t.styleNo === 'ONLINE-S2');
    assert.equal(manifestS2.colorGroups[0].cnColor, '__DEFAULT__');
    assert.equal(manifestS2.colorGroups[0].slots.length, 1);

    // 验证 DELETE /api/tasks/:id 删除任务并同步移除 store-manifest.json 中的队列记录
    const delTaskRes = await fetch(`${base}/api/tasks/${tS2.id}`, { method: 'DELETE' }).then((r) => r.json());
    assert.equal(delTaskRes.ok, true);
    assert.equal(delTaskRes.changes, 1);
    const manifestAfterDel = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'ziniao-bridge', store1.store_token, 'store-manifest.json'), 'utf-8')
    ).tasks;
    assert.equal(manifestAfterDel.some((t) => t.id === tS2.id), false);

    // 12.9) 验证跨环境错误诊断归类与演练/建档回执入库（窗口最小化识别 & 代理超时识别）
    await fetch(`${base}/api/tasks/release`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskIds: [tC1.id] })
    });
    const bridgeRecDir = path.join(dataDir, 'ziniao-bridge', store1.store_token, 'receipts');
    fs.writeFileSync(
      path.join(bridgeRecDir, `dryrun_${tC1.id}_1.json`),
      JSON.stringify({
        stage: 'DRY_RUN',
        dryRun: true,
        taskId: tC1.id,
        success: true,
        durationMs: 42300,
        clientEnv: { chromeVersion: '132.0.0.0', cpuCores: 4, ramGb: 8, netType: '4g', rttMs: 280 },
        tabResults: {
          wasHiddenDuringRun: true,
          remainingFieldErrors: ['variations > SKU:TEST1 > 商品名称 字段错误'],
          selfHeal: { roundsAttempted: 2, repairedTabs: ['variations@r1'], remainingErrorTabs: ['变种 1 个错误'] }
        },
        warnings: ['变种 1 个错误']
      })
    );
    const tasksAfterDryDiag = (await fetch(`${base}/api/tasks`).then((r) => r.json())).tasks;
    const c1AfterDry = tasksAfterDryDiag.find((t) => t.id === tC1.id);
    assert.equal(c1AfterDry.status, 'QUEUED_BUILD'); // 演练绝不改变队列状态
    const c1DryDiag = JSON.parse(c1AfterDry.last_diagnostic_json);
    assert.equal(c1DryDiag.category, 'WINDOW_HIDDEN_THROTTLE');
    assert.equal(c1DryDiag.wasHiddenDuringRun, true);
    assert.equal(c1DryDiag.clientEnv.ramGb, 8);
    assert.match(c1AfterDry.error_message, /演练/);

    fs.writeFileSync(
      path.join(bridgeRecDir, `build_${tC1.id}_2.json`),
      JSON.stringify({
        stage: 'BUILD',
        dryRun: false,
        taskId: tC1.id,
        success: false,
        durationMs: 65200,
        errorMessage: 'Could not establish connection. Receiving end does not exist.',
        clientEnv: { chromeVersion: '132.0.0.0', cpuCores: 4, ramGb: 8, netType: '3g', rttMs: 650 }
      })
    );
    const tasksAfterBuildErr = (await fetch(`${base}/api/tasks`).then((r) => r.json())).tasks;
    const c1AfterErr = tasksAfterBuildErr.find((t) => t.id === tC1.id);
    assert.equal(c1AfterErr.status, 'FAILED_SKIPPED');
    const c1ErrDiag = JSON.parse(c1AfterErr.last_diagnostic_json);
    assert.equal(c1ErrDiag.category, 'NETWORK_OR_TIMEOUT');
    assert.equal(c1ErrDiag.clientEnv.rttMs, 650);

    // 12.10) 验证本款本地颜色文件夹探测接口与多色缺图零误用防护
    const colDirA = path.join(imgRoot, 'ONLINE-C1');
    const inspectRes = await fetch(`${base}/api/fs/inspect-product-images?dir=${encodeURIComponent(colDirA)}`).then((r) => r.json());
    assert.equal(inspectRes.ok, true);
    assert.equal(inspectRes.exists, true);
    assert.equal(inspectRes.colorFolders.length, 4);
    assert.equal(inspectRes.colorFolders.some((f) => f.name === 'Black' && f.enColor === 'Black' && f.imageCount === 1), true);

    const partialColorDir = path.join(imgRoot, 'PARTIAL-COLOR');
    fs.mkdirSync(path.join(partialColorDir, '黑色'), { recursive: true });
    fs.writeFileSync(path.join(partialColorDir, '黑色', '1.jpg'), sampleJpeg);
    const partialRes = await fetch(`${base}/api/import/builder-submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imageRootDir: imgRoot,
        products: [
          {
            styleNo: 'PARTIAL-COLOR',
            cnName: '部分缺图防误配款',
            subCategory: '日常文胸',
            variationMode: 'COLOR_ONLY',
            fixedSize: 'M',
            gtinExempt: true,
            variants: [
              { color: 'Black', size: '', priceUsd: 21.99, variantTitle: '', gtinExempt: true, barcode: '' },
              { color: 'White', size: '', priceUsd: 21.99, variantTitle: '', gtinExempt: true, barcode: '' }
            ],
            fabric: '82%锦纶, 18%氨纶',
            styleName: '无痕',
            itemStyle: 'T-Shirt',
            specialSize: '标准',
            unitCount: '1',
            closureType: '后排扣',
            strapType: '可调节肩带',
            underwireType: '无钢圈',
            backStyle: 'U型背',
            braDesign: 'T恤日常文胸',
            pkgLengthCm: 25,
            pkgWidthCm: 20,
            pkgHeightCm: 4,
            pkgWeightKg: 0.18,
            enTitle: 'Wireless Everyday Comfort Bra',
            enBullets: ['Soft breathable everyday bra.'],
            enDescription: 'Comfortable everyday bra.'
          }
        ]
      })
    }).then((r) => r.json());
    assert.equal(partialRes.ok, true);
    const stPartial = (await fetch(`${base}/api/styles`).then((r) => r.json())).styles.find((s) => s.style_no === 'PARTIAL-COLOR');
    assert.ok(stPartial);
    await fetch(`${base}/api/fission/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ styleIds: [stPartial.id], storeIds: [store1.id] })
    });
    const partialTask = (await fetch(`${base}/api/tasks`).then((r) => r.json())).tasks.find((t) => t.style_no === 'PARTIAL-COLOR');
    assert.ok(partialTask);
    await fetch(`${base}/api/tasks/release`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskIds: [partialTask.id] })
    });
    const partialManifest = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'ziniao-bridge', store1.store_token, 'store-manifest.json'), 'utf-8')
    ).tasks.find((t) => t.id === partialTask.id);
    const blackGroup = partialManifest.colorGroups.find((g) => g.cnColor === 'Black');
    const whiteGroup = partialManifest.colorGroups.find((g) => g.cnColor === 'White');
    assert.equal(blackGroup.slots.length, 1);
    assert.equal(whiteGroup.slots.length, 0); // 缺失的白色绝不能错配成黑色的图

    // 13) 验证客户脱敏交付打包器（生成 ziniao-extension-v1.2.0.zip 且 0 私钥残留）
    const distInfo = buildClientDist();
    assert.equal(fs.existsSync(distInfo.extensionZipPath), true);
    assert.ok(distInfo.extensionZipPath.endsWith('ziniao-extension-v1.2.0.zip'));
    assert.equal(fs.existsSync(distInfo.collectorZipPath), true);
    assert.ok(distInfo.collectorZipPath.endsWith('amz-collector-extension-v1.0.0.zip'));
    assert.equal(fs.existsSync(path.join(distInfo.outDir, 'tools-dev-only')), false);

    // 14) 验证采集插件查重 + 推送接口与防重复去重（含浏览器扩展 Origin 放行）
    const checkBefore = await fetch(
      `${base}/api/subcategories/check?categoryPath=${encodeURIComponent('Clothing, Shoes & Jewelry›Women›Clothing›Lingerie, Sleep & Lounge›Lingerie')}&browseNodeId=14333511`,
      { headers: { Origin: 'chrome-extension://abcdefghijklmnopqrstuvwxyzabcdef' } }
    ).then((r) => r.json());
    assert.equal(checkBefore.ok, true);
    assert.equal(checkBefore.exists, false);

    const collectorPush1 = await fetch(`${base}/api/subcategories/from-collector`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'chrome-extension://abcdefghijklmnopqrstuvwxyzabcdef'
      },
      body: JSON.stringify({
        asin: 'B0FCFRVM2D',
        browseNodeId: '14333511',
        categoryPath: ['Clothing, Shoes & Jewelry', 'Women', 'Clothing', 'Lingerie, Sleep & Lounge', 'Lingerie']
      })
    }).then((r) => r.json());
    assert.equal(collectorPush1.ok, true);
    assert.equal(collectorPush1.alreadyExists, false);
    assert.equal(collectorPush1.preset.browseNodeId, '14333511');

    const collectorPush2 = await fetch(`${base}/api/subcategories/from-collector`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        asin: 'B0FCFRVM2D',
        browseNodeId: '14333511',
        categoryPath: ['Clothing, Shoes & Jewelry', 'Women', 'Clothing', 'Lingerie, Sleep & Lounge', 'Lingerie']
      })
    }).then((r) => r.json());
    assert.equal(collectorPush2.ok, true);
    assert.equal(collectorPush2.alreadyExists, true);

    await fetch(`${base}/api/subcategories/${encodeURIComponent(collectorPush1.preset.id)}`, {
      method: 'DELETE'
    });

    // 14) 验证自定义品类新增与删除热更新接口
    const addSubRes = await fetch(`${base}/api/subcategories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cnName: '女士吊带睡裙',
        enName: 'Chemises & Negligees',
        categoryPath: 'Clothing, Shoes & Jewelry›Women›Clothing›Lingerie, Sleep & Lounge›Lingerie›Chemises & Negligees',
        categoryPathZh: '服饰鞋包›女士›服装›内衣睡衣家居服›内衣›吊带睡裙',
        browseNodeId: '1044968',
        defaultSizeMode: 'ALPHA'
      })
    }).then((r) => r.json());
    assert.equal(addSubRes.ok, true);
    assert.equal(addSubRes.preset.isCustom, true);
    const bootAfterAdd = await fetch(`${base}/api/bootstrap`).then((r) => r.json());
    assert.ok(bootAfterAdd.categoryProfile.subCategoryPresets.some((p) => p.id === addSubRes.preset.id));

    const delSubRes = await fetch(`${base}/api/subcategories/${encodeURIComponent(addSubRes.preset.id)}`, {
      method: 'DELETE'
    }).then((r) => r.json());
    assert.equal(delSubRes.ok, true);
    assert.equal(delSubRes.subCategoryPresets.some((p) => p.id === addSubRes.preset.id), false);

    // 15) 验证竞品 ASIN HTML 类目解析器（含正常面包屑解析与 CAPTCHA 拦截识别）
    const { parseAmazonCategoryFromHtml } = require('../server/asin-category-lookup.cjs');
    const sampleHtml = `
      <div id="wayfinding-breadcrumbs_feature_div">
        <ul>
          <li><a class="a-link-normal a-color-tertiary" href="/b?node=7141124011">Clothing, Shoes &amp; Jewelry</a></li>
          <li><a class="a-link-normal a-color-tertiary" href="/b?node=7147440011">Women</a></li>
          <li><a class="a-link-normal a-color-tertiary" href="/b?node=1040660">Clothing</a></li>
          <li><a class="a-link-normal a-color-tertiary" href="/b?node=9522931011">Lingerie, Sleep &amp; Lounge</a></li>
          <li><a class="a-link-normal a-color-tertiary" href="/b?node=14333511">Lingerie</a></li>
          <li><a class="a-link-normal a-color-tertiary" href="/b?node=1044968">Chemises &amp; Negligees</a></li>
        </ul>
      </div>`;
    const parsedCat = parseAmazonCategoryFromHtml(sampleHtml);
    assert.equal(parsedCat.ok, true);
    assert.equal(parsedCat.browseNodeId, '1044968');
    assert.equal(parsedCat.enName, 'Chemises & Negligees');
    assert.equal(parsedCat.cnName, '女士吊带睡裙');
    assert.equal(parsedCat.defaultSizeMode, 'ALPHA');
    const captchaParsed = parseAmazonCategoryFromHtml('<form action="/errors/validateCaptcha"></form>');
    assert.equal(captchaParsed.ok, false);
    assert.equal(captchaParsed.blocked, true);

    const parsePathRes = await fetch(`${base}/api/subcategories/parse-path`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        categoryPath: 'Clothing, Shoes & Jewelry › Women › Clothing › Lingerie, Sleep & Lounge › Lingerie › Bras › Push-Up Bras'
      })
    }).then((r) => r.json());
    assert.equal(parsePathRes.ok, true);
    assert.equal(parsePathRes.enName, 'Push-Up Bras');
    assert.equal(parsePathRes.cnName, '女士聚拢文胸');
    assert.equal(parsePathRes.defaultSizeMode, 'AUTO');

    const { parseAmazonVariationAxesFromHtml } = require('../server/asin-category-lookup.cjs');
    const legHtml = `
      <div id="wayfinding-breadcrumbs_feature_div">
        <ul>
          <li><a class="a-link-normal a-color-tertiary" href="/b?node=228013">Tools &amp; Home Improvement</a></li>
          <li><a class="a-link-normal a-color-tertiary" href="/b?node=511228">Hardware</a></li>
          <li><a class="a-link-normal a-color-tertiary" href="/b?node=511270">Furniture Hardware</a></li>
          <li><a class="a-link-normal a-color-tertiary" href="/b?node=511274">Furniture Legs</a></li>
        </ul>
      </div>
      <script>
        var dataToReturn = {
          "dimensions": ["color_name", "size_name"],
          "dimensionsDisplay": ["Color", "Size"],
          "variationDisplayLabels": {"color_name": "Color", "size_name": "Size"},
          "variationValues": {"color_name": ["Brown", "Black"], "size_name": ["3 Inches", "4 Inches"]}
        };
      </script>`;
    const parsedLegs = parseAmazonCategoryFromHtml(legHtml);
    assert.equal(parsedLegs.ok, true);
    assert.equal(parsedLegs.domainType, 'HARDLINES');
    assert.equal(parsedLegs.enName, 'Furniture Legs');
    assert.equal(parsedLegs.cnName, '家具腿');
    assert.doesNotMatch(parsedLegs.cnName, /女士/);
    assert.deepEqual(parsedLegs.categoryPathZh, ['工具与家居装修', '五金配件', '家具五金', '家具腿']);
    assert.deepEqual(parsedLegs.detectedVariationAxes, ['color', 'size']);
    assert.deepEqual(parsedLegs.detectedVariationLabels, ['Color', 'Size']);
    assert.doesNotMatch(JSON.stringify(parsedLegs), /Brown|3 Inches|Black|4 Inches/);

    const inlineDom = parseAmazonVariationAxesFromHtml('<div id="inline-twister-row-size_name"></div><div id="variation_color_name"></div>');
    assert.deepEqual(inlineDom.detectedVariationAxes, ['size', 'color']);
    const singleDom = parseAmazonVariationAxesFromHtml('<html><body><div>Single ASIN</div></body></html>');
    assert.deepEqual(singleDom.detectedVariationAxes, []);

    const customPhrase = await fetch(`${base}/api/subcategories/parse-path`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ categoryPath: 'Home & Kitchen › Furniture › Table & Chair Legs' })
    }).then((r) => r.json());
    assert.equal(customPhrase.ok, true);
    assert.deepEqual(customPhrase.categoryPathZh, ['家居与厨房', '家具', '桌子与椅子腿']);
    assert.equal(customPhrase.cnName, '桌子与椅子腿');
  } finally {
    app.server.close();
    try { app.db.close(); } catch {}
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
