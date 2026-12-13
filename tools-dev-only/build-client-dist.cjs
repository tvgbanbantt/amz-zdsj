'use strict';

/**
 * 【开发者专用 · 客户单机交付打包器】
 * 一键构建发给客户的脱敏交付包：dist-client/amz-auto-lister-client/
 *
 * 自动执行：
 * 1. 严格物理隔离 tools-dev-only/ 及私钥 .license-private.pem、本地测试库 data/；
 * 2. 将 ziniao-extension/ 自动打包为可直接上传紫鸟管理后台「自建插件」的 ziniao-extension.zip；
 * 3. 生成清理过开发脚本的客户端 package.json 与《客户单机部署与使用说明.txt》；
 * 4. 打包后自动执行私钥零残留扫描断言，防止误发私钥。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { buildZipBuffer } = require('../server/spreadsheet.cjs');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'dist-client', 'amz-auto-lister-client');
const CRX_PEM_PATH = path.join(__dirname, '.extension-crx-key.pem');

function encodeVarint(num) {
  const bytes = [];
  let n = num >>> 0;
  while (n >= 0x80) {
    bytes.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  bytes.push(n);
  return Buffer.from(bytes);
}

function pbBytesField(fieldNum, buf) {
  const tag = encodeVarint((fieldNum << 3) | 2);
  const len = encodeVarint(buf.length);
  return Buffer.concat([tag, len, buf]);
}

function buildCrx3FromZip(zipBuf) {
  let privPem;
  if (fs.existsSync(CRX_PEM_PATH)) {
    privPem = fs.readFileSync(CRX_PEM_PATH, 'utf-8');
  } else {
    const pair = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' }
    });
    privPem = pair.privateKey;
    fs.writeFileSync(CRX_PEM_PATH, privPem, 'utf-8');
  }
  const pubDer = crypto.createPublicKey(privPem).export({ type: 'spki', format: 'der' });
  const crxId = crypto.createHash('sha256').update(pubDer).digest().subarray(0, 16);
  const signedHeaderData = pbBytesField(1, crxId);

  const signPrefix = Buffer.from('CRX3 SignedData\x00', 'utf-8');
  const shdLenBuf = Buffer.alloc(4);
  shdLenBuf.writeUInt32LE(signedHeaderData.length, 0);

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signPrefix);
  signer.update(shdLenBuf);
  signer.update(signedHeaderData);
  signer.update(zipBuf);
  const signature = signer.sign(privPem);

  const rsaProof = Buffer.concat([pbBytesField(1, pubDer), pbBytesField(2, signature)]);
  const fileHeader = Buffer.concat([pbBytesField(2, rsaProof), pbBytesField(10000, signedHeaderData)]);

  const magic = Buffer.from('Cr24', 'ascii');
  const ver = Buffer.alloc(4);
  ver.writeUInt32LE(3, 0);
  const hdrLen = Buffer.alloc(4);
  hdrLen.writeUInt32LE(fileHeader.length, 0);

  return Buffer.concat([magic, ver, hdrLen, fileHeader, zipBuf]);
}

function collectFilesRecursive(baseDir, relPrefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    const full = path.join(baseDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFilesRecursive(full, rel));
    } else if (entry.isFile()) {
      out.push({ name: rel, fullPath: full, data: fs.readFileSync(full) });
    }
  }
  return out;
}

function copyDirClean(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const s = path.join(srcDir, entry.name);
    const d = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirClean(s, d);
    } else if (entry.isFile()) {
      fs.copyFileSync(s, d);
    }
  }
}

function buildClientDist() {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  // 1. 复制客户端运行目录、操作工作手册与客户工作流程思维图
  fs.copyFileSync(path.join(ROOT, '启动自动上架总控台.cmd'), path.join(OUT_DIR, '启动自动上架总控台.cmd'));
  if (fs.existsSync(path.join(ROOT, '紫鸟AMZ亚马逊自动上架.md'))) {
    fs.copyFileSync(path.join(ROOT, '紫鸟AMZ亚马逊自动上架.md'), path.join(OUT_DIR, '紫鸟AMZ亚马逊自动上架.md'));
  }
  for (const extraDoc of ['紫鸟AMZ自动上架-客户工作流程思维图.png', '紫鸟AMZ自动上架-客户工作流程思维图.html']) {
    if (fs.existsSync(path.join(ROOT, extraDoc))) {
      fs.copyFileSync(path.join(ROOT, extraDoc), path.join(OUT_DIR, extraDoc));
    }
  }
  copyDirClean(path.join(ROOT, 'server'), path.join(OUT_DIR, 'server'));
  copyDirClean(path.join(ROOT, 'web'), path.join(OUT_DIR, 'web'));
  copyDirClean(path.join(ROOT, 'category-profiles'), path.join(OUT_DIR, 'category-profiles'));

  // 2. 生成不含开发者命令的客户端 package.json
  const rawPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
  const clientPkg = {
    name: rawPkg.name,
    version: rawPkg.version,
    description: rawPkg.description,
    main: 'server/index.cjs',
    scripts: {
      start: 'node server/index.cjs'
    },
    engines: rawPkg.engines
  };
  fs.writeFileSync(path.join(OUT_DIR, 'package.json'), JSON.stringify(clientPkg, null, 2), 'utf-8');

  // 3. 自动打包紫鸟团队自建私有插件包 (文件名自动带上版本号，如 ziniao-extension-v1.1.0.zip)
  const extManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'ziniao-extension', 'manifest.json'), 'utf-8'));
  const extVer = extManifest.version || '1.0.0';
  const extFiles = collectFilesRecursive(path.join(ROOT, 'ziniao-extension'));
  const zipBuf = buildZipBuffer(extFiles, true);
  const zipOutPath = path.join(OUT_DIR, `ziniao-extension-v${extVer}.zip`);
  const crxOutPath = path.join(OUT_DIR, `ziniao-extension-v${extVer}.crx`);
  fs.writeFileSync(zipOutPath, zipBuf);
  fs.writeFileSync(crxOutPath, buildCrx3FromZip(zipBuf));
  const icon128Src = path.join(ROOT, 'ziniao-extension', 'icons', 'icon-128.png');
  if (fs.existsSync(icon128Src)) {
    fs.copyFileSync(icon128Src, path.join(OUT_DIR, 'icon-128.png'));
  }

  // 3.5 打包客户普通浏览器用「亚马逊前台类目采集助手」扩展
  const collectorSrcDir = path.join(ROOT, 'collector-extension');
  let collectorZipOutPath = '';
  if (fs.existsSync(collectorSrcDir)) {
    const colManifest = JSON.parse(fs.readFileSync(path.join(collectorSrcDir, 'manifest.json'), 'utf-8'));
    const colVer = colManifest.version || '1.0.0';
    const colFiles = collectFilesRecursive(collectorSrcDir);
    collectorZipOutPath = path.join(OUT_DIR, `amz-collector-extension-v${colVer}.zip`);
    fs.writeFileSync(collectorZipOutPath, buildZipBuffer(colFiles, true));
    copyDirClean(collectorSrcDir, path.join(OUT_DIR, 'collector-extension'));
  }

  // 4. 写入客户快速部署说明（完整图文细则见同目录《紫鸟AMZ亚马逊自动上架.md》）
  const guide = [
    '====================================================================',
    `  紫鸟AMZ亚马逊自动上架（全类目动态模板 + 多店防关联版）v${rawPkg.version || extVer} · 单机部署说明`,
    '====================================================================',
    '',
    '【一图看懂流程】推荐先看同目录高清图《紫鸟AMZ自动上架-客户工作流程思维图.png》（或双击同名 .html 交互版）！',
    '【完整工作手册】详细字段、跨类目采集与排查见同目录下的《紫鸟AMZ亚马逊自动上架.md》！',
    '',
    '【第一步：安装基础运行环境（仅首次需要）】',
    '  1. 在本台 Windows 10/11 64位电脑上安装 Node.js 官方长期支持版（版本 >= v22.5.0）。',
    '',
    '【第二步：启动总控台并激活授权】',
    '  1. 双击文件夹内的「启动自动上架总控台.cmd」，浏览器会自动打开 http://127.0.0.1:62280/ ；',
    '  2. 点击「复制机器码」发给开发者获取专属离线激活码，粘贴解锁即可使用（上架期间请勿关闭黑色后台窗口）。',
    '  3. 切换到页签 ⑤ 最下方填写「紫鸟各店铺本地主目录」（如 G:\\11.23紫鸟\\ziniao browser）并保存。',
    '',
    '【第三步：安装两个浏览器扩展（注意隔离，切勿装反）】',
    '  1. 紫鸟私有上架插件（仅装在紫鸟浏览器）：',
    '     使用紫鸟管理员/BOSS账号进入紫鸟客户端「插件中心 -> 团队自建插件 -> 上传插件」，',
    `     上传本目录下的 \`ziniao-extension-v${extVer}.zip\`（或 \`.crx\`）并授权给对应美国站店铺；`,
    '     日后若升级覆盖文件，请到紫鸟 `chrome://extensions/` 点击卡片「🔄 重新加载」。',
    '  2. 前台类目采集助手（仅装在本机普通 Chrome/Edge，严禁装进紫鸟店铺环境）：',
    '     打开普通浏览器 `chrome://extensions/` 开启开发者模式，加载 `collector-extension` 文件夹（或解压 `amz-collector-extension-v1.0.0.zip`），',
    '     用于普通浏览器前台辅助采类目与防验证码兜底缓存。',
    '',
    '【第四步：日常全类目多店防关联上架流程】',
    '  1. 页签 ① 建立各紫鸟店铺档案（品牌模式、SKU 掩码、备货期、运费模板、卖家名校验词）；',
    '  2. 做新类目（跨类目）先到页签 ⑥「类目与必填模板中心」：选已打开控制台的紫鸟店铺，输入 1 个竞品 ASIN',
    '     点「🚀 一键自动打开紫鸟后台并采集模板」（约 10 秒采完且绝不保存草稿/不提交；同模板所有店铺永久复用）；',
    '     内置 5 个常用内衣类目直接选模板即可，无需重复采集。',
    '  3. 页签 ② 先选模板点「＋ 按此模板新增产品」（或下载对应类目专属 .xlsx 样表批量导入），按图片目录结构',
    '     `<紫鸟店铺目录>\\产品图片\\<款号>\\<颜色或主变体分组>\\1..5.jpg` 存放实拍图，补齐待补必填项；',
    '  4. 页签 ③ 勾选源款号与目标店铺，生成差异化任务包并过风控后下发紫鸟队列；',
    '  5. 打开对应店铺紫鸟窗口，点扩展打开「紫鸟本店自动上架控制台」，绑定本店 `\\自动上架队列` 目录；',
    '     强烈建议新店/新类目首次勾选「仅演练自动填表不点最终提交」跑 1 款，核对各栏全绿且发布日期留空后再正式批量跑；',
    '  6. 页签 ⑤ 支持按父体折叠反查异构 SKU、按成功状态筛选与导出全店对照表。',
    ''
  ].join('\r\n');
  fs.writeFileSync(path.join(OUT_DIR, '客户单机部署与使用说明.txt'), guide, 'utf-8');

  // 5. 安全断言：确保私钥绝未混入交付包
  const distAllFiles = collectFilesRecursive(OUT_DIR);
  for (const f of distAllFiles) {
    if (f.name.includes('license-private') || f.name.includes('license-signer')) {
      throw new Error(`严重安全阻断：检测到开发者私钥/签发器混入客户交付目录 (${f.name})`);
    }
    const text = f.data.toString('utf-8');
    if (text.includes('BEGIN PRIVATE KEY')) {
      throw new Error(`严重安全阻断：文件 ${f.name} 中包含 PRIVATE KEY 内容！`);
    }
  }

  return {
    outDir: OUT_DIR,
    extensionZipPath: zipOutPath,
    collectorZipPath: collectorZipOutPath,
    fileCount: distAllFiles.length
  };
}

if (require.main === module) {
  const res = buildClientDist();
  console.log('✓ 客户单机脱敏交付包构建完成:', res.outDir);
  console.log('✓ 紫鸟自建私有插件包已生成  :', res.extensionZipPath);
  console.log(`✓ 共输出 ${res.fileCount} 个文件，已通过「零私钥残留」安全核验。`);
}

module.exports = { buildClientDist };
