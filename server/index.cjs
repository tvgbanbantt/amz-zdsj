'use strict';

/**
 * 亚马逊美国站（内衣类目）多店裂变自动上架总控服务端
 * 监听地址: http://127.0.0.1:62280 (严格仅限本机回环，切断局域网/公网暴露面)
 */
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { URL } = require('node:url');

const {
  SKU_MASK_PRESETS,
  openDatabase,
  getMeta,
  setMeta,
  getSettings,
  saveSettings,
  maskSettingsForClient,
  generateHeterogeneousSku,
  listStores,
  upsertStore,
  deleteStore,
  importBarcodes,
  getBarcodeStats,
  searchSkuMappings
} = require('./db.cjs');
const { buildBuiltinBlueprints, DEFAULT_HELP_TEXT, resolveCategoryBlueprint, compileScannedSchemaToBlueprint, resolveProductExecutionPlan, sanitizeBlueprintScanUrl, sanitizeHelpText, cleanItemTypeKeyword, normalizeBlueprint } = require('./category-blueprint.cjs');
const { lookupAsinCategory, parseCategoryPathText, inferCategoryClassification, translateCategoryPathToZh, hasChineseText } = require('./asin-category-lookup.cjs');

const {
  getLocalMachineId,
  verifyLicenseToken,
  checkAndRecordClock
} = require('./license-verify.cjs');

const {
  normalizeAsin,
  parseFactorySpreadsheet,
  scanStyleImages,
  inspectProductImageFolders,
  buildFactoryXlsxFromProducts,
  buildSampleFactoryXlsx,
  buildBlueprintSampleXlsx
} = require('./excel-importer.cjs');

const { sanitizeImageForStore } = require('./image-sanitizer.cjs');
const { inspectAndSanitizeListing } = require('./lingerie-guard.cjs');
const { generateStoreTasksForStyle } = require('./ai-fission.cjs');
const { buildXlsxBuffer } = require('./spreadsheet.cjs');
const {
  resolveStoreRootDir,
  getStoreImageDir,
  getStoreBridgeDir,
  syncStoreBridgeFolder,
  syncAllStoresBridge,
  ingestBridgeReceipts,
  blueprintCategoryPreset,
  upsertBlueprintRecord,
  writeBlueprintScanRequest, cancelBlueprintScanRequest, readBlueprintScanReceipt, archiveBlueprintScanReceipt
} = require('./ziniao-bridge.cjs');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp'
};

const IMAGE_PREVIEW_MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp'
};
const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|bmp)$/i;

function sendJson(res, status, payload) {
  const buf = Buffer.from(JSON.stringify(payload), 'utf-8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(buf);
}

function isAllowedLocalRequest(req) {
  const host = String(req.headers.host || '').toLowerCase();
  if (host && !/^127\.0\.0\.1(:\d+)?$|^localhost(:\d+)?$/.test(host)) {
    return false;
  }
  const origin = String(req.headers.origin || '').toLowerCase();
  if (!origin) return true;
  if (/^http:\/\/127\.0\.0\.1(:\d+)?$|^http:\/\/localhost(:\d+)?$/.test(origin)) {
    return true;
  }
  const reqPath = String(req.url || '').split('?')[0];
  if (
    (reqPath === '/api/subcategories/from-collector' || reqPath === '/api/subcategories/check') &&
    /^(chrome-extension|extension):\/\/[a-z0-9]{16,}$/.test(origin)
  ) {
    return true;
  }
  return false;
}

function readJsonBody(req, maxBytes = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('请求体超出大小上限'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8')));
      } catch {
        reject(new Error('无效的 JSON 请求格式'));
      }
    });
    req.on('error', reject);
  });
}

function resolveExistingDir(candidate, fallback = '') {
  for (const raw of [candidate, fallback]) {
    const clean = String(raw || '').trim().replace(/^["']|["']$/g, '');
    if (!clean) continue;
    try {
      let cur = clean;
      while (cur) {
        if (fs.existsSync(cur) && fs.statSync(cur).isDirectory()) {
          return path.resolve(cur);
        }
        const parent = path.dirname(cur);
        if (!parent || parent === cur) break;
        cur = parent;
      }
    } catch {}
  }
  return '';
}

const SKIP_SYS_DIRS = new Set(['$recycle.bin', 'system volume information', 'recovery', 'config.msi', 'msocache']);

function listAvailableDrives() {
  if (process.platform !== 'win32') return ['/'];
  const drives = [];
  for (let c = 67; c <= 90; c++) {
    const drv = `${String.fromCharCode(c)}:\\`;
    try {
      if (fs.existsSync(drv)) drives.push(drv);
    } catch {}
  }
  return drives;
}

function buildBreadcrumbs(dirPath) {
  const abs = path.resolve(dirPath);
  const parsed = path.parse(abs);
  const crumbs = [{ name: parsed.root || abs, path: parsed.root || abs }];
  const rest = abs.slice((parsed.root || '').length).split(path.sep).filter(Boolean);
  let cur = parsed.root || '';
  for (const seg of rest) {
    cur = path.join(cur, seg);
    crumbs.push({ name: seg, path: cur });
  }
  return crumbs;
}

function peekFolderStats(dirPath) {
  let subDirCount = 0;
  let imageCount = 0;
  let xlsxCount = 0;
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const ent of entries) {
      const nameLower = ent.name.toLowerCase();
      if (SKIP_SYS_DIRS.has(nameLower) || nameLower.startsWith('.')) continue;
      if (ent.isDirectory()) subDirCount++;
      else if (ent.isFile()) {
        if (IMAGE_EXT_RE.test(ent.name)) imageCount++;
        else if (/\.(xlsx|csv|tsv)$/i.test(ent.name)) xlsxCount++;
      }
    }
  } catch {}
  return { subDirCount, imageCount, xlsxCount };
}

function listLocalDirectory(rawDir, settings = {}) {
  const drives = listAvailableDrives();
  const resolved = resolveExistingDir(rawDir, settings.ziniaoBrowserRoot) || drives[0] || os.homedir();
  const abs = path.resolve(resolved);
  const statsSelf = peekFolderStats(abs);
  const folders = [];
  const images = [];
  try {
    const entries = fs.readdirSync(abs, { withFileTypes: true });
    for (const ent of entries) {
      const lower = ent.name.toLowerCase();
      if (SKIP_SYS_DIRS.has(lower) || lower.startsWith('.')) continue;
      const fullPath = path.join(abs, ent.name);
      if (ent.isDirectory()) {
        const childStats = peekFolderStats(fullPath);
        folders.push({
          name: ent.name,
          path: fullPath,
          ...childStats
        });
      } else if (ent.isFile() && IMAGE_EXT_RE.test(ent.name)) {
        let sizeBytes = 0;
        try {
          sizeBytes = fs.statSync(fullPath).size;
        } catch {}
        images.push({
          name: ent.name,
          path: fullPath,
          sizeBytes
        });
      }
    }
  } catch (err) {
    throw new Error(`无法读取目录 ${abs}: ${err.message}`);
  }
  folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  images.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

  const parsed = path.parse(abs);
  const parentDir = abs !== parsed.root ? path.dirname(abs) : '';
  const quickRoots = [];
  const znRoot = resolveExistingDir(settings.ziniaoBrowserRoot);
  if (znRoot) {
    quickRoots.push({ label: '紫鸟店铺总目录', path: znRoot });
  }
  return {
    currentDir: abs,
    parentDir,
    breadcrumbs: buildBreadcrumbs(abs),
    drives,
    quickRoots,
    currentSummary: statsSelf,
    truncated: folders.length > 250,
    folders: folders.slice(0, 250),
    imagesTruncated: images.length > 60,
    images: images.slice(0, 60)
  };
}

function createAutoListerApp(options = {}) {
  const rootDir = options.rootDir || path.join(__dirname, '..');
  const dataDir = options.dataDir || path.join(rootDir, 'data');
  const webDir = options.webDir || path.join(rootDir, 'web');
  const profilePath = options.profilePath || path.join(rootDir, 'category-profiles', 'us-lingerie.json');

  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'auto-lister.sqlite');
  const licenseFilePath = path.join(dataDir, 'license.key');
  const clockGuardPath = path.join(dataDir, '.clock-guard');

  const db = openDatabase(dbPath);
  const scanRequests = new Map();
  const categoryProfile = JSON.parse(fs.readFileSync(profilePath, 'utf-8'));
  const baseSubCategoryPresets = Array.isArray(categoryProfile.subCategoryPresets)
    ? [...categoryProfile.subCategoryPresets]
    : [];

  const builtinBlueprints = buildBuiltinBlueprints({ ...categoryProfile, subCategoryPresets: baseSubCategoryPresets });
  function hydrateBlueprintPresentation(bp) {
    if (!bp || typeof bp !== 'object') return bp;
    const clone = normalizeBlueprint(structuredClone(bp));
    if (!clone.isBuiltin && clone.itemTypeKeyword) {
      clone.itemTypeKeyword = cleanItemTypeKeyword(clone.itemTypeKeyword);
    }
    const enPath = Array.isArray(clone.categoryPath)
      ? clone.categoryPath.map((s) => cleanItemTypeKeyword(s)).filter(Boolean)
      : [];
    if (!clone.isBuiltin && enPath.length) clone.categoryPath = enPath;
    const rawZhPath = Array.isArray(clone.categoryPathZh) ? clone.categoryPathZh.filter(Boolean) : [];
    if (!clone.isBuiltin && enPath.length && (!rawZhPath.length || rawZhPath.some((s) => /示例[:：]|Examples?\s*include/i.test(String(s))) || rawZhPath.every((s) => !hasChineseText(s)))) {
      clone.categoryPathZh = translateCategoryPathToZh(enPath);
    }
    const zhArr = Array.isArray(clone.categoryPathZh) ? clone.categoryPathZh : [];
    const translatedLeaf = zhArr.length && hasChineseText(zhArr[zhArr.length - 1]) ? zhArr[zhArr.length - 1] : '';
    const enLeaf = enPath[enPath.length - 1] || clone.enName || clone.productType || '';
    if (!clone.isBuiltin && !clone.userEdited && translatedLeaf) {
      if (!hasChineseText(clone.cnName) || /示例[:：]|Examples?\s*include/i.test(String(clone.cnName || ''))) clone.cnName = translatedLeaf;
      if (!hasChineseText(clone.label) || /示例[:：]|Examples?\s*include/i.test(String(clone.label || ''))) {
        clone.label = enLeaf && translatedLeaf !== enLeaf ? `${translatedLeaf} (${enLeaf})` : translatedLeaf;
      }
    }
    if (!clone.isBuiltin) {
      for (const group of ['perProductRequiredFields', 'axisFields', 'fixedDefaults', 'optionalFields']) {
        if (!Array.isArray(clone[group])) continue;
        clone[group] = clone[group].map((f) => {
          if (!f || typeof f !== 'object') return f;
          const cleaned = f.helpText ? sanitizeHelpText(f.helpText, '', f.labelZh || '') : '';
          const nextHelp = cleaned || DEFAULT_HELP_TEXT[f.key] || '';
          return nextHelp ? { ...f, helpText: nextHelp } : f;
        });
      }
    }
    return clone;
  }
  function getAllBlueprints(curSettings = getSettings(db)) {
    return [...new Map([...builtinBlueprints.map(normalizeBlueprint), ...curSettings.categoryBlueprints.filter(b => b?.id && b.approved === true).map(hydrateBlueprintPresentation)].map(b => [b.id,b])).values()];
  }
  function importOptions(body = {}, settings = getSettings(db)) {
    return { categoryProfile, settings, blueprints: getAllBlueprints(settings), forcedBlueprintId: body.blueprintId };
  }
  function syncCategoryProfilePresets() {
    const curSettings = getSettings(db);
    const customList = Array.isArray(curSettings.customSubCategories)
      ? curSettings.customSubCategories
      : [];
    const seenIds = new Set(baseSubCategoryPresets.map((p) => p.id));
    const seenPaths = new Set(
      baseSubCategoryPresets
        .map((p) => (p.categoryPath || []).join('›').toLowerCase())
        .filter(Boolean)
    );
    const merged = [...baseSubCategoryPresets];
    for (const item of customList) {
      if (!item || !item.id || seenIds.has(item.id)) continue;
      const normPath = (item.categoryPath || []).join('›').toLowerCase();
      if (normPath && seenPaths.has(normPath)) continue;
      seenIds.add(item.id);
      if (normPath) seenPaths.add(normPath);
      merged.push({ ...item, isCustom: true });
    }
    for (const bp of getAllBlueprints(curSettings)) {
      const index = merged.findIndex(p => p.id === bp.id);
      if (index < 0) merged.push(blueprintCategoryPreset(bp));
      else if (bp.approved) merged[index] = { ...merged[index], ...blueprintCategoryPreset(bp), isCustom: merged[index].isCustom };
    }
    categoryProfile.subCategoryPresets = merged;
    return merged;
  }

  syncCategoryProfilePresets();
  let lastCollectorPush = null;
  const collectorFrontCache = new Map();

  function withBridgeDirs(stores) {
    const curSettings = getSettings(db);
    return (stores || []).map((s) => ({
      ...s,
      bridge_dir: getStoreBridgeDir(dataDir, s, curSettings),
      store_root_dir: resolveStoreRootDir(s, curSettings),
      image_dir: getStoreImageDir(s, curSettings)
    }));
  }

  function normCompareDir(p) {
    return String(p || '')
      .trim()
      .replace(/\//g, '\\')
      .replace(/\\+$/, '')
      .replace(/．/g, '.')
      .toLowerCase();
  }

  function resolveScanScope(rawScope, allStores, settings) {
    const scope = String(rawScope || settings?.imageScope || 'ALL_STORES').trim();
    if (scope.startsWith('STORE:')) {
      const storeId = Number(scope.slice(6));
      const targetStore = (allStores || []).find((s) => s.id === storeId);
      if (targetStore) {
        return {
          scope: `STORE:${targetStore.id}`,
          mode: 'SINGLE_STORE',
          targetStore,
          scanStores: [targetStore]
        };
      }
    }
    if (scope === 'CUSTOM') {
      return {
        scope: 'CUSTOM',
        mode: 'CUSTOM',
        targetStore: null,
        scanStores: allStores || []
      };
    }
    return {
      scope: 'ALL_STORES',
      mode: 'ALL_STORES',
      targetStore: null,
      scanStores: allStores || []
    };
  }

  function resolveDefaultImageRoot(rawImageRoot, scopeInfo, settings) {
    const raw = String(rawImageRoot || '').trim();
    if (raw) return raw;
    if (scopeInfo?.mode === 'SINGLE_STORE' && scopeInfo.targetStore) {
      return getStoreImageDir(scopeInfo.targetStore, settings)
        || resolveStoreRootDir(scopeInfo.targetStore, settings)
        || settings?.globalImageRootDir
        || settings?.ziniaoBrowserRoot
        || '';
    }
    if (scopeInfo?.mode === 'ALL_STORES') {
      return settings?.ziniaoBrowserRoot || settings?.globalImageRootDir || '';
    }
    return settings?.globalImageRootDir || settings?.ziniaoBrowserRoot || '';
  }

  function refreshAllBridges() {
    try {
      syncAllStoresBridge({
        db,
        categoryProfile,
        settings: getSettings(db),
        dataDir
      });
    } catch {}
  }

  // 启动时立即为已有店铺生成本地紫鸟直通目录，并开启 2.5 秒非阻塞回执轮询
  refreshAllBridges();
  function reconcileRemoteScan(request, settings = getSettings(db)) {
    if(['COMPLETED','FAILED','CANCELLED'].includes(request.status)) return;
    const store=db.prepare('SELECT * FROM stores WHERE id = ?').get(request.storeId);
    if(!store||store.store_token!==request.storeToken){request.status='FAILED';request.error='店铺绑定已改变';return;}
    if(!request.mailboxDir)return;
    const ctx={store,settings,dataDir,requestId:request.requestId,mailboxDir:request.mailboxDir};
    const receipt=readBlueprintScanReceipt(ctx);
    if(receipt){
      request.status=receipt.status==='COMPLETED'&&!request.blueprint?'SCANNING':receipt.status;
      request.stageMessage=String(receipt.stageMessage||'').slice(0,200);
      request.error=String(receipt.error||'').slice(0,300);
      if(receipt.status==='COMPLETED'&&request.ingestError){request.status='FAILED';request.error='扫描蓝图校验或合并失败，请核对扫描包';}
      if(['COMPLETED','FAILED'].includes(request.status))archiveBlueprintScanReceipt(request.mailboxDir,request.requestId);
    }
    if(!['COMPLETED','FAILED','CANCELLED'].includes(request.status)&&Date.now()-Date.parse(request.createdAt)>30*60*1000){
      if(request.status==='QUEUED')cancelBlueprintScanRequest(ctx);
      request.status='FAILED';request.error='采集请求已超时，请检查插件控制台后重新发起';
    }
  }
  const receiptTimer = setInterval(() => {
    try {
      const receipt = ingestBridgeReceipts({ db, categoryProfile, settings: getSettings(db), dataDir, scanRequests });
      if (receipt.ingestedBlueprints > 0) syncCategoryProfilePresets();
      for(const request of scanRequests.values())reconcileRemoteScan(request);
    } catch {}
  }, 2500);
  receiptTimer.unref?.();

  function readStoredLicenseToken() {
    if (fs.existsSync(licenseFilePath)) {
      const fileTok = fs.readFileSync(licenseFilePath, 'utf-8').trim();
      if (fileTok) return fileTok;
    }
    return getMeta(db, 'license_token') || '';
  }

  function evaluateLicenseState() {
    const machineId = getLocalMachineId();
    const clockCheck = checkAndRecordClock({
      getMeta: (k) => getMeta(db, k),
      setMeta: (k, v) => setMeta(db, k, v),
      guardFilePath: clockGuardPath,
      machineId
    });
    if (!clockCheck.ok) {
      return {
        machineId,
        valid: false,
        code: clockCheck.code,
        reason: clockCheck.reason
      };
    }
    const token = readStoredLicenseToken();
    const res = verifyLicenseToken(token, { expectedMachineId: machineId });
    return {
      machineId,
      ...res
    };
  }

  function getDashboardStats() {
    const styleCount = db.prepare('SELECT COUNT(*) AS c FROM source_styles').get().c;
    const storeCount = db.prepare('SELECT COUNT(*) AS c FROM stores').get().c;
    const taskRows = db.prepare('SELECT status, COUNT(*) AS c FROM store_tasks GROUP BY status').all();
    const byStatus = {};
    let totalTasks = 0;
    for (const r of taskRows) {
      byStatus[r.status] = Number(r.c);
      totalTasks += Number(r.c);
    }
    return {
      styleCount: Number(styleCount),
      storeCount: Number(storeCount),
      totalTasks,
      byStatus,
      barcodeStats: getBarcodeStats(db)
    };
  }

  function authenticatePluginStore(req) {
    const token = String(req.headers['x-store-token'] || '').trim();
    if (!token) {
      throw Object.assign(new Error('缺少店铺绑定口令 (X-Store-Token)'), { statusCode: 401 });
    }
    const store = db.prepare('SELECT * FROM stores WHERE store_token = ? AND enabled = 1').get(token);
    if (!store) {
      throw Object.assign(new Error('无效或已停用的紫鸟店铺绑定口令，请核对工作台店铺档案'), { statusCode: 401 });
    }
    return store;
  }

  const server = http.createServer(async (req, res) => {
    try {
      // 防 DNS Rebinding 与外部普通浏览器网页跨站端口嗅探
      if (!isAllowedLocalRequest(req)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden Origin/Host');
        return;
      }

      const urlObj = new URL(req.url || '/', 'http://127.0.0.1:62280');
      const pathname = urlObj.pathname;

      // ========== 1. 公开授权状态与激活接口 ==========
      if (pathname === '/api/license/status' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, license: evaluateLicenseState() });
        return;
      }

      if (pathname === '/api/license/activate' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const token = String(body.token || '').trim();
        const machineId = getLocalMachineId();
        const clockCheck = checkAndRecordClock({
          getMeta: (k) => getMeta(db, k),
          setMeta: (k, v) => setMeta(db, k, v),
          guardFilePath: clockGuardPath,
          machineId
        });
        if (!clockCheck.ok) {
          sendJson(res, 403, { ok: false, error: clockCheck.reason, license: { machineId, valid: false, reason: clockCheck.reason } });
          return;
        }
        const check = verifyLicenseToken(token, { expectedMachineId: machineId });
        if (!check.valid) {
          sendJson(res, 400, { ok: false, error: check.reason, license: { machineId, ...check } });
          return;
        }
        fs.writeFileSync(licenseFilePath, token, 'utf-8');
        setMeta(db, 'license_token', token);
        sendJson(res, 200, { ok: true, license: { machineId, ...check } });
        return;
      }

      // ========== 2. 静态前端文件托管 ==========
      if (!pathname.startsWith('/api/')) {
        const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const safePath = path.normalize(path.join(webDir, relPath));
        if (!safePath.startsWith(path.normalize(webDir)) || !fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }
        const ext = path.extname(safePath).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'no-store'
        });
        res.end(fs.readFileSync(safePath));
        return;
      }

      // ========== 3. 全局离线授权强制闸门 ==========
      const licState = evaluateLicenseState();
      if (!licState.valid) {
        sendJson(res, 403, {
          ok: false,
          licenseLocked: true,
          error: licState.reason,
          license: licState
        });
        return;
      }

      // ========== 4. 总控工作台业务 API ==========
      if (pathname === '/api/bootstrap' && req.method === 'GET') {
        refreshAllBridges();
        sendJson(res, 200, {
          ok: true,
          license: licState,
          settings: maskSettingsForClient(getSettings(db)),
          stores: withBridgeDirs(listStores(db)),
          skuMaskPresets: SKU_MASK_PRESETS,
          categoryProfile: {
            profileId: categoryProfile.profileId,
            marketplace: categoryProfile.marketplace,
            subCategoryPresets: categoryProfile.subCategoryPresets,
            colorMapDictionary: categoryProfile.colorMapDictionary,
            attributeTranslations: categoryProfile.attributeTranslations
          },
          blueprints: getAllBlueprints(),
          pendingScannedBlueprints: getSettings(db).pendingScannedBlueprints,
          lastCollectorPush,
          stats: getDashboardStats()
        });
        return;
      }

      if (pathname === '/api/settings' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const saved = saveSettings(db, body);
        syncCategoryProfilePresets();
        refreshAllBridges();
        sendJson(res, 200, { ok: true, settings: maskSettingsForClient(saved) });
        return;
      }

      function saveBlueprint(bp) {
        if (!bp || typeof bp.id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(bp.id) ||
            !['APPAREL','HARDLINES'].includes(bp.domainType) ||
            !Array.isArray(bp.perProductRequiredFields) || !Array.isArray(bp.variationThemes) ||
            !Array.isArray(bp.axisFields) || !Array.isArray(bp.fixedDefaults) || !Array.isArray(bp.optionalFields) ||
            !Number.isSafeInteger(bp.titlePolicy?.maxChars) || bp.titlePolicy.maxChars < 1 ||
            typeof bp.titlePolicy.hasHighlights !== 'boolean') {
          throw Object.assign(new Error('无效蓝图结构'), { statusCode: 400 });
        }
        const settings = getSettings(db);
        const {sourceStoreId,sourceStoreName,sourceFile,scanRequestId,...publicFields}=bp;
        const saved = { ...normalizeBlueprint(publicFields), ...(bp.scanInfo ? {scanInfo:{...bp.scanInfo,url:sanitizeBlueprintScanUrl(bp.scanInfo.url)}} : {}), approved: true, userEdited: true };
        const patch = { categoryBlueprints: upsertBlueprintRecord(settings.categoryBlueprints, saved),
          pendingScannedBlueprints: settings.pendingScannedBlueprints.filter(x => x.id !== bp.id) };
        if (!baseSubCategoryPresets.some(p => p.id === bp.id))
          patch.customSubCategories = upsertBlueprintRecord(settings.customSubCategories, blueprintCategoryPreset(saved));
        saveSettings(db, patch);
        syncCategoryProfilePresets();
        return saved;
      }
      function blueprintResponse() {
        const settings = getSettings(db);
        return { ok: true, blueprints: getAllBlueprints(settings), pendingScannedBlueprints: settings.pendingScannedBlueprints };
      }
      if (pathname === '/api/blueprints/remote-scan' && req.method === 'GET') {
        const settings=getSettings(db);
        const ingested=ingestBridgeReceipts({db,categoryProfile,settings,dataDir,scanRequests});
        if(ingested.ingestedBlueprints>0)syncCategoryProfilePresets();
        const storeId=Number(urlObj.searchParams.get('storeId'))||0;
        const activeRequests=[];
        for(const request of scanRequests.values()){
          if(storeId&&request.storeId!==storeId)continue;
          reconcileRemoteScan(request,settings);
          if(!['COMPLETED','FAILED','CANCELLED'].includes(request.status)){
            activeRequests.push({
              requestId:request.requestId,storeId:request.storeId,storeName:request.storeName,asin:request.asin,
              status:request.status,stageMessage:request.stageMessage||'',error:request.error||'',
              frontCategory:request.frontCategory,createdAt:request.createdAt
            });
          }
        }
        sendJson(res,200,{ok:true,activeRequests});return;
      }
      if (pathname === '/api/blueprints/remote-scan' && req.method === 'POST') {
        const body=await readJsonBody(req), asinResult=normalizeAsin(body.asin);
        const store=db.prepare('SELECT * FROM stores WHERE id = ? AND enabled = 1').get(Number(body.storeId)||0);
        if(!store || !asinResult.valid || !asinResult.asin) { sendJson(res,400,{ok:false,error:'请选择有效店铺并输入 10 位 ASIN 或商品链接'}); return; }
        const curSettings=getSettings(db);
        for(const request of scanRequests.values())if(request.storeId===store.id)reconcileRemoteScan(request,curSettings);
        for(const request of scanRequests.values()){
          if(request.storeId===store.id && request.status==='QUEUED'){
            cancelBlueprintScanRequest({store,settings:curSettings,dataDir,requestId:request.requestId,mailboxDir:request.mailboxDir});
            request.status='CANCELLED';
          }
        }
        const active=[...scanRequests.values()].find(r=>r.storeId===store.id && !['COMPLETED','FAILED','CANCELLED'].includes(r.status));
        if(active) {
          sendJson(res,409,{
            ok:false,
            error:'该店正在采集中（'+active.asin+'），已自动恢复实时进度',
            activeRequest:{
              requestId:active.requestId,storeId:active.storeId,storeName:active.storeName,asin:active.asin,
              status:active.status,stageMessage:active.stageMessage||'',error:active.error||'',
              frontCategory:active.frontCategory,createdAt:active.createdAt
            }
          });return;
        }
        const requestId=require('node:crypto').randomUUID();
        const request={requestId,storeId:store.id,storeToken:store.store_token,storeName:store.store_name,asin:asinResult.asin,createdAt:new Date().toISOString(),status:'QUEUED',frontCategory:null};
        scanRequests.set(requestId,request);
        try {
          const found=await (options.lookupAsinCategory || lookupAsinCategory)(request.asin,{timeoutMs:8000});
          if(found?.ok) {
            const {categoryPath,categoryPathZh,browseNodeId,cnName,enName,detectedVariationAxes,detectedVariationLabels}=found;
            request.frontCategory={
              categoryPath,categoryPathZh,browseNodeId,cnName,enName,label:cnName||enName,
              ...(Array.isArray(detectedVariationAxes)&&detectedVariationAxes.length?{detectedVariationAxes}:{}),
              ...(Array.isArray(detectedVariationLabels)&&detectedVariationLabels.length?{detectedVariationLabels}:{})
            };
          } else if (collectorFrontCache.has(request.asin)) {
            request.frontCategory = structuredClone(collectorFrontCache.get(request.asin));
          }
        } catch {
          if (collectorFrontCache.has(request.asin)) {
            request.frontCategory = structuredClone(collectorFrontCache.get(request.asin));
          }
        }
        try { request.mailboxDir=writeBlueprintScanRequest({store,settings:getSettings(db),dataDir,request}); }
        catch(err){scanRequests.delete(requestId);throw err;}
        sendJson(res,200,{ok:true,requestId,storeId:store.id,storeName:store.store_name,asin:request.asin,frontCategory:request.frontCategory,status:'QUEUED'});return;
      }
      const scanRoute=pathname.match(/^\/api\/blueprints\/remote-scan\/([a-zA-Z0-9_-]{1,80})(\/cancel)?$/);
      if(scanRoute && ((!scanRoute[2] && req.method==='GET') || (scanRoute[2] && req.method==='POST'))) {
        const request=scanRequests.get(scanRoute[1]);
        if(!request){sendJson(res,404,{ok:false,error:'采集请求不存在或服务已重启'});return;}
        const store=db.prepare('SELECT * FROM stores WHERE id = ?').get(request.storeId);
        if(!store || store.store_token!==request.storeToken){sendJson(res,409,{ok:false,error:'店铺绑定已改变'});return;}
        const settings=getSettings(db), ctx={store,settings,dataDir,requestId:request.requestId,mailboxDir:request.mailboxDir};
        if(scanRoute[2]){
          if(request.status!=='QUEUED'||!cancelBlueprintScanRequest(ctx)){sendJson(res,409,{ok:false,error:'已接单或请求不存在，不能取消正在扫描的任务'});return;}
          request.status='CANCELLED';sendJson(res,200,{ok:true});return;
        }
        const ingested=ingestBridgeReceipts({db,categoryProfile,settings,dataDir,scanRequests});
        if(ingested.ingestedBlueprints>0)syncCategoryProfilePresets();
        reconcileRemoteScan(request,settings);
        sendJson(res,200,{...blueprintResponse(),requestId:request.requestId,status:request.status,stageMessage:request.stageMessage||'',error:request.error||'',frontCategory:request.frontCategory,blueprint:request.blueprint||null});return;
      }
      if (pathname === '/api/blueprints' && req.method === 'GET') {
        sendJson(res, 200, blueprintResponse()); return;
      }
      if (pathname === '/api/blueprints' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const blueprint = saveBlueprint(body.blueprint || body);
        sendJson(res, 200, { ...blueprintResponse(), blueprint }); return;
      }
      if (pathname === '/api/blueprints/from-scan' && req.method === 'POST') {
        const body = await readJsonBody(req), settings = getSettings(db);
        let blueprint;
        try {
          const id = body.pendingId || body.id;
          const pending = id && settings.pendingScannedBlueprints.find(x => x.id === id);
          const raw = body.scanPayload ?? body.schemaExport ?? body.rawJson ?? body.scan ?? body.schema;
          if (pending && raw == null) blueprint = pending;
          else blueprint = compileScannedSchemaToBlueprint(raw ?? body, { ...(body.meta || {}), categoryProfile, settings });
        } catch (err) { throw Object.assign(err, { statusCode: 400 }); }
        if (body.save === true) blueprint = saveBlueprint(blueprint);
        sendJson(res, 200, { ...blueprintResponse(), blueprint }); return;
      }
      if (pathname === '/api/blueprints/pending/dismiss' && req.method === 'POST') {
        const body = await readJsonBody(req), settings = getSettings(db);
        const id = body.id || body.pendingId || body.blueprintId;
        saveSettings(db, { pendingScannedBlueprints: settings.pendingScannedBlueprints.filter(x => x.id !== id) });
        sendJson(res, 200, blueprintResponse()); return;
      }
      if (pathname.startsWith('/api/blueprints/') && req.method === 'DELETE') {
        const id = decodeURIComponent(pathname.slice('/api/blueprints/'.length)), settings = getSettings(db);
        const existed = settings.categoryBlueprints.some(x => x.id === id) || settings.pendingScannedBlueprints.some(x => x.id === id);
        if (!existed) { sendJson(res, 404, { ok: false, error: '无自定义蓝图或待办记录' }); return; }
        const patch = { categoryBlueprints: settings.categoryBlueprints.filter(x => x.id !== id),
          pendingScannedBlueprints: settings.pendingScannedBlueprints.filter(x => x.id !== id) };
        if (!baseSubCategoryPresets.some(p => p.id === id)) patch.customSubCategories = settings.customSubCategories.filter(x => x.id !== id);
        if (settings.defaultSubCategoryId === id && !builtinBlueprints.some(x => x.id === id))
          patch.defaultSubCategoryId = baseSubCategoryPresets[0]?.id || 'womens_panties';
        saveSettings(db, patch); syncCategoryProfilePresets();
        sendJson(res, 200, blueprintResponse()); return;
      }

      if (pathname === '/api/subcategories/lookup-asin' && req.method === 'GET') {
        const asin = String(urlObj.searchParams.get('asin') || '').trim();
        const result = await lookupAsinCategory(asin);
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      if (pathname === '/api/subcategories/parse-path' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const result = parseCategoryPathText(body.categoryPath);
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      const saveCustomCategoryRecord = ({ cnName, enName, categoryPath, categoryPathZh = [], browseNodeId = '', defaultSizeMode = 'ALPHA', isExotic = false, productType = '', itemType = '' }) => {
        const slugBase = enName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_')
          .replace(/^_+|_+$/g, '') || 'category';
        const existingIds = new Set((categoryProfile.subCategoryPresets || []).map((p) => p.id));
        let newId = `custom_${slugBase}`;
        let seq = 2;
        while (existingIds.has(newId)) {
          newId = `custom_${slugBase}_${seq++}`;
        }

        const tailParts = (categoryPathZh.length ? categoryPathZh : categoryPath).slice(-3);
        const label = `${cnName} (${enName})｜${tailParts.join(' › ')}`;
        const classification = inferCategoryClassification(categoryPath, productType, defaultSizeMode);
        const preset = {
          id: newId,
          label,
          cnName,
          enName,
          browseNodeId: String(browseNodeId || '').trim(),
          categoryPath,
          categoryPathZh: categoryPathZh.length ? categoryPathZh : undefined,
          ...classification,
          itemType: itemType || (classification.domainType === 'APPAREL' ? slugBase.replace(/_/g, '-') : ''),
          isExotic: Boolean(isExotic),
          defaultVariationTheme: classification.domainType === 'APPAREL' ? 'COLOR_NAME/SIZE_NAME' : 'NONE',
          isCustom: true,
          createdAt: Date.now()
        };

        const curSettings = getSettings(db);
        const prevCustom = Array.isArray(curSettings.customSubCategories) ? curSettings.customSubCategories : [];
        saveSettings(db, { customSubCategories: [...prevCustom, preset] });
        const presets = syncCategoryProfilePresets();
        return { preset, presets };
      };

      if (pathname === '/api/subcategories/check' && req.method === 'GET') {
        const rawPath = String(urlObj.searchParams.get('categoryPath') || '');
        const browseNodeId = String(urlObj.searchParams.get('browseNodeId') || '').trim();
        const parsed = parseCategoryPathText(rawPath);
        const normPath = parsed.ok ? parsed.categoryPath.join('›').toLowerCase() : '';
        const existing = (categoryProfile.subCategoryPresets || []).find((p) => {
          const pPath = (p.categoryPath || []).join('›').toLowerCase();
          if (normPath && pPath && pPath === normPath) return true;
          return Boolean(browseNodeId && p.browseNodeId && String(p.browseNodeId) === browseNodeId);
        });
        sendJson(res, 200, { ok: true, exists: Boolean(existing), preset: existing || null });
        return;
      }

      if (pathname === '/api/subcategories/from-collector' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const rawPath = Array.isArray(body.categoryPath)
          ? body.categoryPath.join('›')
          : String(body.categoryPath || '');
        const parsed = parseCategoryPathText(rawPath);
        if (!parsed.ok) {
          sendJson(res, 400, parsed);
          return;
        }
        const browseNodeId = String(body.browseNodeId || '').trim();
        const pushAsin = String(body.asin || '').trim().toUpperCase();
        const detectedVariationAxes = Array.isArray(body.detectedVariationAxes)
          ? body.detectedVariationAxes.map((x) => String(x || '').trim()).filter((x) => /^[a-zA-Z0-9_]{1,40}$/.test(x))
          : [];
        const detectedVariationLabels = Array.isArray(body.detectedVariationLabels)
          ? body.detectedVariationLabels.map((x) => String(x || '').trim()).filter((x) => x && x.length <= 40)
          : [];
        if (/^[A-Z0-9]{10}$/.test(pushAsin)) {
          collectorFrontCache.set(pushAsin, {
            categoryPath: parsed.categoryPath,
            categoryPathZh: parsed.categoryPathZh,
            browseNodeId,
            cnName: parsed.cnName,
            enName: parsed.enName,
            label: parsed.cnName || parsed.enName,
            ...(detectedVariationAxes.length ? { detectedVariationAxes } : {}),
            ...(detectedVariationLabels.length ? { detectedVariationLabels } : {})
          });
        }
        const normPath = parsed.categoryPath.join('›').toLowerCase();
        const existing = (categoryProfile.subCategoryPresets || []).find((p) => {
          const pPath = (p.categoryPath || []).join('›').toLowerCase();
          if (pPath && pPath === normPath) return true;
          return Boolean(browseNodeId && p.browseNodeId && String(p.browseNodeId) === browseNodeId);
        });
        if (existing) {
          lastCollectorPush = { preset: existing, alreadyExists: true, ts: Date.now() };
          sendJson(res, 200, {
            ok: true,
            alreadyExists: true,
            preset: existing,
            subCategoryPresets: categoryProfile.subCategoryPresets
          });
          return;
        }

        const { preset, presets } = saveCustomCategoryRecord({
          cnName: parsed.cnName,
          enName: parsed.enName,
          categoryPath: parsed.categoryPath,
          categoryPathZh: parsed.categoryPathZh,
          browseNodeId,
          defaultSizeMode: parsed.defaultSizeMode,
          productType: body.productType || parsed.productType,
          itemType: body.itemType || '',
          isExotic: parsed.isExotic
        });
        lastCollectorPush = { preset, alreadyExists: false, ts: Date.now() };
        sendJson(res, 200, { ok: true, alreadyExists: false, preset, subCategoryPresets: presets });
        return;
      }

      if (pathname === '/api/subcategories' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const editId = String(body.editId || '').trim();
        const cnName = String(body.cnName || '').trim();
        const enName = String(body.enName || '').trim();
        const rawPathEn = body.categoryPath;
        const rawPathZh = body.categoryPathZh;
        const browseNodeId = String(body.browseNodeId || '').trim();
        const pushAsin = String(body.asin || '').trim().toUpperCase();
        const detectedVariationAxes = Array.isArray(body.detectedVariationAxes)
          ? body.detectedVariationAxes.map((x) => String(x || '').trim()).filter((x) => /^[a-zA-Z0-9_]{1,40}$/.test(x))
          : [];
        const detectedVariationLabels = Array.isArray(body.detectedVariationLabels)
          ? body.detectedVariationLabels.map((x) => String(x || '').trim()).filter((x) => x && x.length <= 40)
          : [];
        const requestedSizeMode = String(body.defaultSizeMode || 'ALPHA').trim().toUpperCase();
        const sizeMode = ['AUTO','ALPHA','GENERIC'].includes(requestedSizeMode) ? requestedSizeMode : 'ALPHA';
        const isExotic = Boolean(body.isExotic);

        const splitPath = (val) => {
          if (Array.isArray(val)) return val.map((x) => String(x || '').trim()).filter(Boolean);
          return String(val || '')
            .split(/[›>\/]+/)
            .map((x) => x.trim())
            .filter(Boolean);
        };

        const categoryPath = splitPath(rawPathEn);
        const categoryPathZh = splitPath(rawPathZh);
        if (!cnName || !enName || categoryPath.length === 0) {
          sendJson(res, 400, { ok: false, error: '请填写中文品名、英文品名以及完整英文类目路径' });
          return;
        }

        if (/^[A-Z0-9]{10}$/.test(pushAsin)) {
          collectorFrontCache.set(pushAsin, {
            categoryPath: categoryPath,
            categoryPathZh: categoryPathZh,
            browseNodeId,
            cnName: cnName,
            enName: enName,
            label: cnName || enName,
            ...(detectedVariationAxes.length ? { detectedVariationAxes } : {}),
            ...(detectedVariationLabels.length ? { detectedVariationLabels } : {})
          });
        }
        const normPath = categoryPath.join('›').toLowerCase();
        const existing = (categoryProfile.subCategoryPresets || []).find((p) => {
          if (editId && p.id === editId) return true;
          const pPath = (p.categoryPath || []).join('›').toLowerCase();
          if (pPath && pPath === normPath) return true;
          return Boolean(browseNodeId && p.browseNodeId && String(p.browseNodeId) === browseNodeId);
        });
        if (existing) {
          if (existing.isCustom) {
            const curSettings = getSettings(db);
            const prevCustom = Array.isArray(curSettings.customSubCategories) ? curSettings.customSubCategories : [];
            const tailParts = (categoryPathZh.length ? categoryPathZh : categoryPath).slice(-3);
            const updatedPreset = {
              ...existing,
              cnName,
              enName,
              label: `${cnName} (${enName})｜${tailParts.join(' › ')}`,
              browseNodeId,
              categoryPath,
              categoryPathZh: categoryPathZh.length ? categoryPathZh : existing.categoryPathZh,
              ...inferCategoryClassification(categoryPath, body.productType || '', sizeMode),
              itemType: body.itemType ?? existing.itemType,
              isExotic,
              isCustom: true,
              createdAt: existing.createdAt || Date.now()
            };
            const nextCustom = prevCustom.map((item) => (item && item.id === existing.id ? updatedPreset : item));
            saveSettings(db, { customSubCategories: nextCustom });
            const presets = syncCategoryProfilePresets();
            sendJson(res, 200, { ok: true, alreadyExists: true, updated: true, preset: updatedPreset, subCategoryPresets: presets });
            return;
          }
          sendJson(res, 200, { ok: true, alreadyExists: true, preset: existing, subCategoryPresets: categoryProfile.subCategoryPresets });
          return;
        }

        const { preset, presets } = saveCustomCategoryRecord({
          cnName,
          enName,
          categoryPath,
          categoryPathZh,
          browseNodeId,
          defaultSizeMode: sizeMode,
          productType: body.productType || '', itemType: body.itemType || '',
          isExotic
        });
        sendJson(res, 200, { ok: true, preset, subCategoryPresets: presets });
        return;
      }

      if (pathname.startsWith('/api/subcategories/') && req.method === 'DELETE') {
        const targetId = decodeURIComponent(pathname.slice('/api/subcategories/'.length)).trim();
        const curSettings = getSettings(db);
        const prevCustom = Array.isArray(curSettings.customSubCategories) ? curSettings.customSubCategories : [];
        const nextCustom = prevCustom.filter((p) => p && p.id !== targetId);
        if (nextCustom.length === prevCustom.length) {
          sendJson(res, 404, { ok: false, error: '未找到该自定义品类（系统预设不可删除）' });
          return;
        }
        const patch = { customSubCategories: nextCustom };
        if (curSettings.defaultSubCategoryId === targetId) {
          patch.defaultSubCategoryId = baseSubCategoryPresets[0]?.id || 'womens_panties';
        }
        saveSettings(db, patch);
        const presets = syncCategoryProfilePresets();
        sendJson(res, 200, { ok: true, subCategoryPresets: presets });
        return;
      }

      if (pathname === '/api/fs/list-dirs' && req.method === 'GET') {
        const dirParam = String(urlObj.searchParams.get('dir') || '').trim();
        const listing = listLocalDirectory(dirParam, getSettings(db));
        sendJson(res, 200, { ok: true, ...listing });
        return;
      }

      if (pathname === '/api/fs/inspect-product-images' && req.method === 'GET') {
        const dirParam = String(urlObj.searchParams.get('dir') || '').trim();
        const styleNo = String(urlObj.searchParams.get('styleNo') || '').trim();
        const rawImageRoot = String(urlObj.searchParams.get('imageRootDir') || '').trim();
        const rawScope = String(urlObj.searchParams.get('imageScope') || '').trim();
        const curSettings = getSettings(db);
        const allStores = db.prepare('SELECT * FROM stores WHERE enabled = 1 ORDER BY id ASC').all();
        const scopeInfo = resolveScanScope(rawScope, allStores, curSettings);
        const fallbackRootDir = resolveDefaultImageRoot(rawImageRoot, scopeInfo, curSettings);
        const info = inspectProductImageFolders(dirParam, {
          styleNo,
          fallbackRootDir,
          categoryProfile
        });
        sendJson(res, 200, { ok: true, ...info });
        return;
      }

      if (pathname === '/api/fs/mkdir' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const parentDir = resolveExistingDir(body.parentDir);
        const folderName = String(body.folderName || '').trim();
        if (!parentDir) {
          sendJson(res, 400, { ok: false, error: '上级目录不存在' });
          return;
        }
        if (!folderName || folderName === '.' || folderName === '..' || /[\\/:*?"<>|]/.test(folderName)) {
          sendJson(res, 400, { ok: false, error: '文件夹名称不能为空，且不能包含 \\ / : * ? " < > |' });
          return;
        }
        const targetDir = path.join(parentDir, folderName);
        fs.mkdirSync(targetDir, { recursive: true });
        sendJson(res, 200, { ok: true, path: targetDir });
        return;
      }

      if (pathname === '/api/fs/preview-image' && req.method === 'GET') {
        const rawPath = String(urlObj.searchParams.get('path') || '').trim();
        if (!rawPath) {
          sendJson(res, 400, { ok: false, error: '缺少图片路径' });
          return;
        }
        const absPath = path.resolve(rawPath);
        const ext = path.extname(absPath).toLowerCase();
        const mime = IMAGE_PREVIEW_MIME[ext];
        if (!mime) {
          sendJson(res, 403, { ok: false, error: '仅允许预览图片文件 (.jpg/.jpeg/.png/.webp/.gif/.bmp)' });
          return;
        }
        if (!fs.existsSync(absPath)) {
          sendJson(res, 404, { ok: false, error: '图片文件不存在' });
          return;
        }
        const st = fs.statSync(absPath);
        if (!st.isFile()) {
          sendJson(res, 404, { ok: false, error: '图片文件不存在' });
          return;
        }
        if (st.size > 25 * 1024 * 1024) {
          sendJson(res, 413, { ok: false, error: '图片文件超过 25MB 预览上限' });
          return;
        }
        res.writeHead(200, {
          'Content-Type': mime,
          'Content-Length': st.size,
          'Cache-Control': 'private, max-age=60',
          'X-Content-Type-Options': 'nosniff'
        });
        const stream = fs.createReadStream(absPath);
        stream.on('error', () => {
          if (!res.headersSent) res.writeHead(500);
          res.end();
        });
        stream.pipe(res);
        return;
      }

      if (pathname === '/api/stores' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, stores: withBridgeDirs(listStores(db)) });
        return;
      }

      if (pathname === '/api/stores' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const currentCount = listStores(db).length;
        const maxStores = licState.payload?.maxStores || 50;
        if (!body.id && currentCount >= maxStores) {
          sendJson(res, 403, { ok: false, error: `当前授权最多支持绑定 ${maxStores} 个店铺，如需扩容请联系开发者` });
          return;
        }
        const store = upsertStore(db, body);
        const curSettings = getSettings(db);
        syncStoreBridgeFolder({ db, store, categoryProfile, settings: curSettings, dataDir });
        sendJson(res, 200, {
          ok: true,
          store: { ...store, bridge_dir: getStoreBridgeDir(dataDir, store, curSettings) },
          stores: withBridgeDirs(listStores(db))
        });
        return;
      }

      if (pathname.startsWith('/api/stores/') && req.method === 'DELETE') {
        const id = Number(pathname.split('/').pop());
        deleteStore(db, id);
        sendJson(res, 200, { ok: true, stores: withBridgeDirs(listStores(db)) });
        return;
      }

      if (pathname === '/api/stores/preview-sku' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const mask = String(body.sku_mask || '{RAND4}-{DATE_MMDD}-{SEQ3}');
        const samples = [1, 2, 3].map((i) =>
          generateHeterogeneousSku(mask, { storeId: 1, seq: 18, variantIdx: i, seedStr: `DEMO_${i}` })
        );
        sendJson(res, 200, { ok: true, samples });
        return;
      }

      if (pathname === '/api/barcodes/import' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const result = importBarcodes(db, body.rawText || '');
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (pathname === '/api/import/sample.xlsx' && req.method === 'GET') {
        const id = urlObj.searchParams.get('blueprintId');
        const bp = id && getAllBlueprints().find(b => b.id === id);
        if (id && !bp) { sendJson(res, 404, { ok: false, error: '未知蓝图' }); return; }
        const buf = bp ? buildBlueprintSampleXlsx(bp, categoryProfile) : buildSampleFactoryXlsx();
        const safeName = bp ? `${String(bp.id).replace(/[^a-zA-Z0-9_-]+/g, '_')}_factory_template.xlsx` : 'lingerie_factory_template.xlsx';
        res.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="${safeName}"`
        });
        res.end(buf);
        return;
      }

      if (pathname === '/api/import/builder-xlsx' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const products = Array.isArray(body.products) ? body.products : [];
        if (!products.length) {
          sendJson(res, 400, { ok: false, error: '请至少填写 1 个有效产品再生成表格' });
          return;
        }
        const buf = buildFactoryXlsxFromProducts(products, importOptions(body));
        res.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': 'attachment; filename="online_products_factory.xlsx"'
        });
        res.end(buf);
        return;
      }

      if (pathname === '/api/import/builder-submit' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const products = Array.isArray(body.products) ? body.products : [];
        if (!products.length) {
          sendJson(res, 400, { ok: false, error: '请至少填写 1 个有效产品' });
          return;
        }
        const fileName = 'online_products_factory.xlsx';
        const settings = getSettings(db);
        const xlsxBuf = buildFactoryXlsxFromProducts(products, importOptions(body, settings));
        const parsed = parseFactorySpreadsheet(xlsxBuf, {
          fileName,
          ...importOptions(body, settings),
          defaultSubCategoryId: body.defaultSubCategoryId || settings.defaultSubCategoryId
        });
        const reqBatByStyle = new Map(
          products
            .filter((p) => p && String(p.styleNo || '').trim() && p.batteriesRequired != null && String(p.batteriesRequired).trim() !== '')
            .map((p) => [String(p.styleNo).trim().toUpperCase(), String(p.batteriesRequired).trim()])
        );
        const itemDimByStyle = new Map();
        const pkgUnitByStyle = new Map();
        const bullet6ByStyle = new Map();
        for (const p of products) {
          const stKey = String(p?.styleNo || '').trim().toUpperCase();
          if (!stKey) continue;
          const b6 = String(p.enBullets?.[5] ?? p.enBullet6 ?? '').trim();
          if (b6) bullet6ByStyle.set(stKey, b6);
          const dim = {
            lengthCm: Number(p.itemLengthCm) > 0 ? Number(p.itemLengthCm) : 0,
            widthCm: Number(p.itemWidthCm) > 0 ? Number(p.itemWidthCm) : 0,
            heightCm: Number(p.itemHeightCm) > 0 ? Number(p.itemHeightCm) : 0,
            weightKg: Number(p.itemWeightKg) > 0 ? Number(p.itemWeightKg) : 0,
            lengthUnit: p.itemDimUnit === 'Inches' ? 'Inches' : 'Centimeters',
            weightUnit: p.itemWeightUnit === 'Pounds' ? 'Pounds' : 'Kilograms'
          };
          if (dim.lengthCm || dim.widthCm || dim.heightCm || dim.weightKg) itemDimByStyle.set(stKey, dim);
          if (p.pkgDimUnit === 'Inches' || p.pkgWeightUnit === 'Pounds') {
            pkgUnitByStyle.set(stKey, {
              ...(p.pkgDimUnit === 'Inches' ? { lengthUnit: 'Inches' } : {}),
              ...(p.pkgWeightUnit === 'Pounds' ? { weightUnit: 'Pounds' } : {})
            });
          }
        }
        for (const st of parsed.styles || []) {
          const stKey = String(st.styleNo || '').trim().toUpperCase();
          const bat = reqBatByStyle.get(stKey);
          if (bat != null) {
            st.extraFacts ||= {};
            st.extraFacts.batteriesRequired = bat;
            st.extraFacts.customAttributes ||= {};
            if (st.extraFacts.customAttributes.batteriesRequired == null) st.extraFacts.customAttributes.batteriesRequired = bat;
          }
          const itemDim = itemDimByStyle.get(stKey);
          if (itemDim) {
            st.extraFacts ||= {};
            st.extraFacts.itemDimensions = itemDim;
          }
          const pkgUnits = pkgUnitByStyle.get(stKey);
          if (pkgUnits) {
            st.extraFacts ||= {};
            st.extraFacts.packageDimensions = { ...(st.extraFacts.packageDimensions || {}), ...pkgUnits };
          }
          const b6 = bullet6ByStyle.get(stKey);
          if (b6) {
            st.extraFacts ||= {};
            const baseBullets = Array.isArray(st.extraFacts.enBullets) ? st.extraFacts.enBullets.slice(0, 5) : [];
            if (baseBullets.length <= 5) {
              while (baseBullets.length < 5) baseBullets.push('');
              st.extraFacts.enBullets = [...baseBullets.slice(0, 5), b6].filter(Boolean).slice(0, 6);
            }
          }
        }
        const stores = listStores(db);
        const scopeInfo = resolveScanScope(body.imageScope, stores, settings);
        const rawImageRoot = String(body.imageRootDir || '').trim();
        const patchSettings = {};
        if (body.imageScope) patchSettings.imageScope = scopeInfo.scope;
        if (rawImageRoot) patchSettings.globalImageRootDir = rawImageRoot;
        const nextSettings = Object.keys(patchSettings).length ? saveSettings(db, patchSettings) : settings;
        const imageRootDir = resolveDefaultImageRoot(rawImageRoot, scopeInfo, nextSettings);
        const upRes = upsertParsedStyles(parsed, imageRootDir, stores, scopeInfo, nextSettings);
        refreshAllBridges();

        sendJson(res, 200, {
          ok: true,
          importedCount: upRes.importedCount,
          importedStyleNos: upRes.importedStyleNos,
          detectedColumns: parsed.detectedColumns,
          warnings: upRes.warnings,
          imageScope: scopeInfo.scope,
          stats: getDashboardStats(),
          fileName,
          xlsxBase64: body.alsoReturnXlsx ? xlsxBuf.toString('base64') : undefined
        });
        return;
      }

      function upsertParsedStyles(parsed, defaultImageRootDir, allStores, scopeInfo = null, settings = {}) {
        const now = new Date().toISOString();
        const hasAsinColumn = parsed.detectedColumns.includes('referenceAsin') ? 1 : 0;
        const hasImageDirColumn = parsed.detectedColumns.includes('imageDir') ? 1 : 0;
        const activeStores = scopeInfo?.scanStores?.length ? scopeInfo.scanStores : allStores;
        const znNorm = normCompareDir(settings?.ziniaoBrowserRoot);
        const upsertStmt = db.prepare(`
          INSERT INTO source_styles (
            style_no, cn_name, sub_category_id, fabric_raw, fabric_normalized,
            care_raw, care_normalized, underwire_type, closure_type, strap_type, rise_style,
            gender, age_range, reference_asin, selling_points_cn, extra_facts_json, colors_json, sizes_json,
            price_map_json, base_price_usd, image_root_dir, image_map_json, image_warnings_json,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(style_no) DO UPDATE SET
            cn_name = excluded.cn_name,
            sub_category_id = excluded.sub_category_id,
            fabric_raw = excluded.fabric_raw,
            fabric_normalized = excluded.fabric_normalized,
            care_raw = excluded.care_raw,
            care_normalized = excluded.care_normalized,
            underwire_type = excluded.underwire_type,
            closure_type = excluded.closure_type,
            strap_type = excluded.strap_type,
            rise_style = excluded.rise_style,
            gender = excluded.gender,
            reference_asin = CASE WHEN ${hasAsinColumn} = 1 OR excluded.reference_asin != '' THEN excluded.reference_asin ELSE source_styles.reference_asin END,
            selling_points_cn = excluded.selling_points_cn,
            extra_facts_json = excluded.extra_facts_json,
            colors_json = excluded.colors_json,
            sizes_json = excluded.sizes_json,
            price_map_json = excluded.price_map_json,
            base_price_usd = excluded.base_price_usd,
            image_root_dir = CASE WHEN (${hasImageDirColumn} = 1 AND excluded.image_root_dir != '') OR source_styles.image_root_dir = '' THEN excluded.image_root_dir ELSE source_styles.image_root_dir END,
            image_map_json = CASE WHEN excluded.image_root_dir != '' THEN excluded.image_map_json ELSE source_styles.image_map_json END,
            image_warnings_json = CASE WHEN excluded.image_root_dir != '' THEN excluded.image_warnings_json ELSE source_styles.image_warnings_json END,
            updated_at = excluded.updated_at
        `);

        const warnings = [...parsed.warnings];
        for (const st of parsed.styles) {
          const existing = db.prepare('SELECT image_root_dir, image_map_json FROM source_styles WHERE style_no = ?').get(st.styleNo);
          let styleImgDir = st.imageDir || '';
          if (!styleImgDir) {
            const existNorm = normCompareDir(existing?.image_root_dir);
            const existInsideZiniao = Boolean(znNorm && existNorm && existNorm.startsWith(`${znNorm}\\`));
            if (scopeInfo?.mode === 'ALL_STORES' && existInsideZiniao) {
              styleImgDir = defaultImageRootDir;
            } else {
              styleImgDir = (!hasImageDirColumn && existing?.image_root_dir) ? existing.image_root_dir : defaultImageRootDir;
            }
          }
          const imgRes = scanStyleImages(styleImgDir, st, activeStores, categoryProfile);
          let mergedImageMap = imgRes.imageMap;
          if (scopeInfo?.mode === 'SINGLE_STORE' && existing?.image_map_json) {
            try {
              const prevMap = JSON.parse(existing.image_map_json || '{}');
              if (prevMap && typeof prevMap === 'object') {
                mergedImageMap = { ...prevMap, ...imgRes.imageMap };
              }
            } catch {}
          }
          imgRes.warnings.forEach((w) => warnings.push(w));
          upsertStmt.run(
            st.styleNo, st.cnName, st.subCategoryId, st.fabricRaw, st.fabricNormalized,
            st.careRaw, st.careNormalized, st.underwireType, st.closureType, st.strapType, st.riseStyle,
            st.gender, st.ageRange, st.referenceAsin || '', st.sellingPointsCn,
            JSON.stringify(st.extraFacts || {}),
            JSON.stringify(st.colors), JSON.stringify(st.sizes),
            JSON.stringify(st.priceMap), st.basePriceUsd,
            styleImgDir, JSON.stringify(mergedImageMap), JSON.stringify(imgRes.warnings),
            now, now
          );
        }
        return {
          importedCount: parsed.styles.length,
          importedStyleNos: parsed.styles.map((s) => s.styleNo),
          warnings
        };
      }

      if (pathname === '/api/import/excel' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.fileBase64) {
          sendJson(res, 400, { ok: false, error: '请先选择要导入的 Excel 或 CSV 文件' });
          return;
        }
        const fileBuf = Buffer.from(body.fileBase64, 'base64');
        const settings = getSettings(db);
        const parsed = parseFactorySpreadsheet(fileBuf, {
          fileName: body.fileName || 'import.xlsx',
          ...importOptions(body, settings),
          defaultSubCategoryId: body.defaultSubCategoryId || settings.defaultSubCategoryId
        });

        const stores = listStores(db);
        const scopeInfo = resolveScanScope(body.imageScope, stores, settings);
        const rawImageRoot = String(body.imageRootDir || '').trim();
        const patchSettings = {};
        if (body.imageScope) patchSettings.imageScope = scopeInfo.scope;
        if (rawImageRoot) patchSettings.globalImageRootDir = rawImageRoot;
        const nextSettings = Object.keys(patchSettings).length ? saveSettings(db, patchSettings) : settings;
        const imageRootDir = resolveDefaultImageRoot(rawImageRoot, scopeInfo, nextSettings);
        const upRes = upsertParsedStyles(parsed, imageRootDir, stores, scopeInfo, nextSettings);
        refreshAllBridges();

        sendJson(res, 200, {
          ok: true,
          importedCount: upRes.importedCount,
          importedStyleNos: upRes.importedStyleNos,
          detectedColumns: parsed.detectedColumns,
          warnings: upRes.warnings,
          imageScope: scopeInfo.scope,
          stats: getDashboardStats()
        });
        return;
      }

      if (pathname === '/api/import/product-dir' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const targetDir = String(body.productDir || '').trim();
        if (!targetDir || !fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
          sendJson(res, 400, { ok: false, error: '产品目录不存在，请检查路径是否正确' });
          return;
        }
        const settings = getSettings(db);
        const stores = listStores(db);
        const scopeInfo = resolveScanScope(body.imageScope, stores, settings);
        if (body.imageScope) saveSettings(db, { imageScope: scopeInfo.scope });
        const isSheetFile = (f) => f.isFile() && !f.name.startsWith('~$') && /\.(xlsx|csv|tsv)$/i.test(f.name);

        const directSheets = fs.readdirSync(targetDir, { withFileTypes: true }).filter(isSheetFile);
        const jobs = [];
        if (directSheets.length) {
          for (const f of directSheets) {
            jobs.push({ filePath: path.join(targetDir, f.name), imageDir: targetDir });
          }
        } else {
          const subdirs = fs.readdirSync(targetDir, { withFileTypes: true }).filter((d) => d.isDirectory());
          for (const d of subdirs) {
            const subPath = path.join(targetDir, d.name);
            const subSheets = fs.readdirSync(subPath, { withFileTypes: true }).filter(isSheetFile);
            for (const f of subSheets) {
              jobs.push({ filePath: path.join(subPath, f.name), imageDir: subPath });
            }
          }
        }

        if (!jobs.length) {
          sendJson(res, 400, { ok: false, error: '在目录中未找到 .xlsx / .csv 产品表格（若要批量导表请用上方「选择工厂中文 Excel + 填图片总目录」）' });
          return;
        }

        let importedCount = 0;
        const importedDirs = new Set();
        const importedStyleNos = [];
        const allWarnings = [];
        for (const job of jobs) {
          const parsed = parseFactorySpreadsheet(fs.readFileSync(job.filePath), {
            fileName: path.basename(job.filePath),
            ...importOptions(body, settings),
            defaultSubCategoryId: body.defaultSubCategoryId || settings.defaultSubCategoryId
          });
          const upRes = upsertParsedStyles(parsed, job.imageDir, stores, scopeInfo, settings);
          importedCount += upRes.importedCount;
          for (const sn of (upRes.importedStyleNos || [])) {
            if (!importedStyleNos.includes(sn)) importedStyleNos.push(sn);
          }
          importedDirs.add(job.imageDir);
          allWarnings.push(...upRes.warnings);
        }
        refreshAllBridges();

        sendJson(res, 200, {
          ok: true,
          importedCount,
          importedStyleNos,
          importedDirs: [...importedDirs],
          warnings: allWarnings,
          imageScope: scopeInfo.scope,
          stats: getDashboardStats()
        });
        return;
      }

      if (pathname === '/api/styles/rescan-images' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const settings = getSettings(db);
        const stores = listStores(db);
        const scopeInfo = resolveScanScope(body.imageScope, stores, settings);
        const rawFallback = String(body.imageRootDir || '').trim();
        const patchSettings = {};
        if (body.imageScope) patchSettings.imageScope = scopeInfo.scope;
        if (rawFallback) patchSettings.globalImageRootDir = rawFallback;
        const nextSettings = Object.keys(patchSettings).length ? saveSettings(db, patchSettings) : settings;
        const fallbackDir = resolveDefaultImageRoot(rawFallback, scopeInfo, nextSettings);
        const targetStyleId = body.styleId ? Number(body.styleId) : 0;
        const overwriteAll = Boolean(body.overwriteAll);

        const styles = targetStyleId
          ? db.prepare('SELECT * FROM source_styles WHERE id = ?').all(targetStyleId)
          : db.prepare('SELECT * FROM source_styles ORDER BY id DESC').all();

        const upd = db.prepare(`
          UPDATE source_styles
          SET image_root_dir = ?, image_map_json = ?, image_warnings_json = ?, updated_at = ?
          WHERE id = ?
        `);
        const now = new Date().toISOString();
        const znNorm = normCompareDir(nextSettings.ziniaoBrowserRoot);
        const storeNorm = scopeInfo.targetStore
          ? normCompareDir(resolveStoreRootDir(scopeInfo.targetStore, nextSettings))
          : '';
        let warnCount = 0;
        for (const row of styles) {
          const rowNorm = normCompareDir(row.image_root_dir);
          let dirToScan = '';
          if (overwriteAll || !row.image_root_dir) {
            dirToScan = fallbackDir;
          } else if (scopeInfo.mode === 'ALL_STORES' && znNorm && rowNorm.startsWith(`${znNorm}\\`)) {
            dirToScan = fallbackDir;
          } else if (scopeInfo.mode === 'SINGLE_STORE') {
            dirToScan = (storeNorm && (rowNorm === storeNorm || rowNorm.startsWith(`${storeNorm}\\`)))
              ? row.image_root_dir
              : fallbackDir;
          } else {
            dirToScan = row.image_root_dir || fallbackDir;
          }
          if (!dirToScan) {
            warnCount++;
            continue;
          }
          const st = {
            styleNo: row.style_no,
            cnName: row.cn_name,
            extraFacts: JSON.parse(row.extra_facts_json || '{}'),
            colors: JSON.parse(row.colors_json || '[]')
          };
          const imgRes = scanStyleImages(dirToScan, st, scopeInfo.scanStores, categoryProfile);
          let mergedMap = imgRes.imageMap;
          if (scopeInfo.mode === 'SINGLE_STORE' && row.image_map_json) {
            try {
              const prevMap = JSON.parse(row.image_map_json || '{}');
              if (prevMap && typeof prevMap === 'object') {
                mergedMap = { ...prevMap, ...imgRes.imageMap };
              }
            } catch {}
          }
          warnCount += imgRes.warnings.length;
          upd.run(dirToScan, JSON.stringify(mergedMap), JSON.stringify(imgRes.warnings), now, row.id);
        }
        refreshAllBridges();
        sendJson(res, 200, {
          ok: true,
          rescannedStyles: styles.length,
          warningCount: warnCount,
          imageRootDir: fallbackDir,
          imageScope: scopeInfo.scope
        });
        return;
      }

      if (pathname === '/api/styles' && req.method === 'GET') {
        const rows = db.prepare(`
          SELECT s.*,
            (SELECT COUNT(*) FROM store_tasks t WHERE t.style_id = s.id) AS task_count
          FROM source_styles s
          ORDER BY s.id DESC
        `).all();
        sendJson(res, 200, { ok: true, styles: rows });
        return;
      }

      if (pathname.startsWith('/api/styles/') && req.method === 'PATCH') {
        const id = Number(pathname.split('/').pop());
        const existing = db.prepare('SELECT * FROM source_styles WHERE id = ?').get(id);
        if (!existing) {
          sendJson(res, 404, { ok: false, error: '款号不存在' });
          return;
        }
        const body = await readJsonBody(req);
        let nextAsin = existing.reference_asin || '';
        if ('referenceAsin' in body) {
          const resAsin = normalizeAsin(body.referenceAsin);
          if (!resAsin.valid) {
            sendJson(res, 400, { ok: false, error: '竞品 ASIN 格式无效，请输入 10 位 ASIN（如 B0HV7DDHZG）或完整亚马逊商品链接' });
            return;
          }
          nextAsin = resAsin.asin;
        }

        let nextImgDir = existing.image_root_dir || '';
        let nextImgMapJson = existing.image_map_json || '{}';
        let nextImgWarnJson = existing.image_warnings_json || '[]';
        let imageWarnings = null;

        if ('imageRootDir' in body) {
          nextImgDir = String(body.imageRootDir || '').trim();
          const st = {
            styleNo: existing.style_no,
            cnName: existing.cn_name,
            colors: JSON.parse(existing.colors_json || '[]')
          };
          const allStores = listStores(db);
          const scopeInfo = resolveScanScope(body.imageScope, allStores, getSettings(db));
          const imgRes = scanStyleImages(nextImgDir, st, scopeInfo.scanStores, categoryProfile);
          let mergedMap = imgRes.imageMap;
          if (scopeInfo.mode === 'SINGLE_STORE' && existing.image_map_json) {
            try {
              const prevMap = JSON.parse(existing.image_map_json || '{}');
              if (prevMap && typeof prevMap === 'object') {
                mergedMap = { ...prevMap, ...imgRes.imageMap };
              }
            } catch {}
          }
          nextImgMapJson = JSON.stringify(mergedMap);
          nextImgWarnJson = JSON.stringify(imgRes.warnings);
          imageWarnings = imgRes.warnings;
        }

        const now = new Date().toISOString();
        db.prepare(`
          UPDATE source_styles
          SET reference_asin = ?, image_root_dir = ?, image_map_json = ?, image_warnings_json = ?, updated_at = ?
          WHERE id = ?
        `).run(nextAsin, nextImgDir, nextImgMapJson, nextImgWarnJson, now, id);

        if ('imageRootDir' in body) {
          refreshAllBridges();
        }

        const updated = db.prepare(`
          SELECT s.*,
            (SELECT COUNT(*) FROM store_tasks t WHERE t.style_id = s.id) AS task_count
          FROM source_styles s
          WHERE s.id = ?
        `).get(id);
        sendJson(res, 200, { ok: true, style: updated, imageWarnings });
        return;
      }

      if (pathname.startsWith('/api/styles/') && req.method === 'DELETE') {
        const id = Number(pathname.split('/').pop());
        db.prepare('DELETE FROM source_styles WHERE id = ?').run(id);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (pathname === '/api/fission/generate' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const styleIds = Array.isArray(body.styleIds) ? body.styleIds.map(Number).filter(Boolean) : [];
        const storeIds = Array.isArray(body.storeIds) ? body.storeIds.map(Number).filter(Boolean) : [];
        if (!styleIds.length || !storeIds.length) {
          sendJson(res, 400, { ok: false, error: '请至少勾选 1 个款号与 1 家目标店铺' });
          return;
        }

        const allStores = listStores(db);
        const targetStores = allStores.filter((s) => storeIds.includes(s.id));
        const settings = getSettings(db);
        let generatedCount = 0;
        let blockedCount = 0;

        for (const sid of styleIds) {
          const styleRow = db.prepare('SELECT * FROM source_styles WHERE id = ?').get(sid);
          if (!styleRow) continue;
          const tasks = await generateStoreTasksForStyle({
            db,
            styleRow,
            targetStores,
            categoryProfile,
            settings
          });
          generatedCount += tasks.length;
          blockedCount += tasks.filter((t) => !t.guard_passed).length;
        }

        sendJson(res, 200, {
          ok: true,
          generatedCount,
          blockedCount,
          stats: getDashboardStats()
        });
        return;
      }

      if (pathname === '/api/tasks' && req.method === 'GET') {
        try {
          const receipt = ingestBridgeReceipts({ db, categoryProfile, settings: getSettings(db), dataDir, scanRequests });
          if (receipt.ingestedBlueprints > 0) syncCategoryProfilePresets();
        } catch {}
        const storeId = Number(urlObj.searchParams.get('storeId') || 0);
        const status = String(urlObj.searchParams.get('status') || '').trim();
        let sql = `
          SELECT t.*, st.store_name, st.brand_mode, st.brand_name, st.risk_mode, ss.cn_name, ss.image_map_json
          FROM store_tasks t
          JOIN stores st ON st.id = t.store_id
          JOIN source_styles ss ON ss.id = t.style_id
          WHERE 1=1
        `;
        const params = [];
        if (storeId > 0) {
          sql += ' AND t.store_id = ?';
          params.push(storeId);
        }
        if (status) {
          sql += ' AND t.status = ?';
          params.push(status);
        }
        sql += ' ORDER BY t.id DESC LIMIT 500';
        const tasks = db.prepare(sql).all(...params);
        sendJson(res, 200, { ok: true, tasks, stats: getDashboardStats() });
        return;
      }

      if (pathname === '/api/tasks/update' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const taskId = Number(body.id);
        const task = db.prepare('SELECT * FROM store_tasks WHERE id = ?').get(taskId);
        if (!task) {
          sendJson(res, 404, { ok: false, error: '未找到该任务' });
          return;
        }
        const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(task.store_id);
        const subCatPreset = (categoryProfile.subCategoryPresets || []).find((p) => p.id === task.sub_category_id);

        const nextListing = {
          enTitle: body.en_title ?? task.en_title,
          enHighlights: body.en_highlights ?? task.en_highlights,
          enBullets: Array.isArray(body.en_bullets) ? body.en_bullets : JSON.parse(task.en_bullets_json || '[]'),
          enDescription: body.en_description ?? task.en_description,
          enSearchTerms: body.en_search_terms ?? task.en_search_terms
        };
        const taskAttr = JSON.parse(task.attributes_json || '{}');
        const guardRes = inspectAndSanitizeListing(nextListing, {
          titlePolicy: taskAttr.titlePolicy, guardProfile: taskAttr.guardProfile,
          riskMode: store?.risk_mode || 'MAINSTREAM_AD_SAFE',
          subCategoryPreset: subCatPreset
        });

        let nextStatus = body.status || task.status;
        if (!guardRes.passed && nextStatus === 'QUEUED_BUILD') {
          sendJson(res, 400, {
            ok: false,
            error: `存在风控红线词未解除，无法入队：${guardRes.report.hardBlocks.map((b) => b.label).join(', ')}`
          });
          return;
        }
        if (!body.status) {
          nextStatus = guardRes.passed ? (task.status === 'GUARD_BLOCKED' ? 'DRAFT' : task.status) : 'GUARD_BLOCKED';
        }

        const now = new Date().toISOString();
        db.prepare(`
          UPDATE store_tasks SET
            en_title = ?, en_highlights = ?, en_bullets_json = ?, en_description = ?, en_search_terms = ?,
            guard_report_json = ?, guard_passed = ?, status = ?, error_message = '', updated_at = ?
          WHERE id = ?
        `).run(
          guardRes.sanitized.enTitle,
          guardRes.sanitized.enHighlights,
          JSON.stringify(guardRes.sanitized.enBullets),
          guardRes.sanitized.enDescription,
          guardRes.sanitized.enSearchTerms,
          JSON.stringify(guardRes.report),
          guardRes.passed ? 1 : 0,
          nextStatus,
          now,
          taskId
        );
        refreshAllBridges();

        sendJson(res, 200, {
          ok: true,
          task: db.prepare('SELECT * FROM store_tasks WHERE id = ?').get(taskId),
          stats: getDashboardStats()
        });
        return;
      }

      if (pathname === '/api/tasks/release' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const ids = Array.isArray(body.taskIds) ? body.taskIds.map(Number).filter(Boolean) : [];
        const now = new Date().toISOString();
        let released = 0;
        let skippedBlocked = 0;

        const stmt = db.prepare(`
          UPDATE store_tasks
          SET status = 'QUEUED_BUILD', error_message = '', updated_at = ?
          WHERE id = ? AND guard_passed = 1
        `);

        for (const id of ids) {
          const r = stmt.run(now, id);
          if (r.changes > 0) released++;
          else skippedBlocked++;
        }
        refreshAllBridges();
        sendJson(res, 200, { ok: true, released, skippedBlocked, stats: getDashboardStats() });
        return;
      }

      if (/^\/api\/tasks\/(\d+)$/.test(pathname) && req.method === 'DELETE') {
        const taskId = Number(pathname.match(/^\/api\/tasks\/(\d+)$/)[1]);
        db.prepare('DELETE FROM sku_mappings WHERE task_id = ?').run(taskId);
        const info = db.prepare('DELETE FROM store_tasks WHERE id = ?').run(taskId);
        refreshAllBridges();
        sendJson(res, 200, { ok: true, deletedId: taskId, changes: info.changes, stats: getDashboardStats() });
        return;
      }

      if (pathname === '/api/sku-mappings' && req.method === 'GET') {
        const q = urlObj.searchParams.get('q') || '';
        const storeId = Number(urlObj.searchParams.get('storeId') || 0);
        const statusFilter = urlObj.searchParams.get('status') || '';
        sendJson(res, 200, { ok: true, mappings: searchSkuMappings(db, q, storeId, statusFilter) });
        return;
      }

      if (pathname === '/api/sku-mappings/export.xlsx' && req.method === 'GET') {
        const q = urlObj.searchParams.get('q') || '';
        const storeId = Number(urlObj.searchParams.get('storeId') || 0);
        const statusFilter = urlObj.searchParams.get('status') || '';
        const statusLabelMap = {
          COMPLETED: '已上架完结',
          BUILT_WAITING_IMAGES: '已建档待配图',
          UPLOADING_IMAGES: '配图上传中',
          QUEUED_BUILD: '紫鸟排队中',
          BUILDING: '正在建档中',
          GUARD_BLOCKED: '风控拦截',
          FAILED_SKIPPED: '报错跳过',
          DRAFT: '草稿未提交'
        };
        const all = searchSkuMappings(db, q, storeId, statusFilter, 50000);
        const buf = buildXlsxBuffer([
          {
            name: '全店SKU与工厂款号对照表',
            headers: ['店铺名称', '亚马逊Seller SKU', '父/子类型', '所属父SKU', '执行状态', '亚马逊ASIN', '工厂原款号', '原中文颜色', '上架英文色', '标准ColorMap', '尺码', '锁死美金售价(USD)', '随机库存', '绑定UPC/EAN', '上架成功时间', '创建时间'],
            rows: all.map((r) => [
              r.store_name,
              r.seller_sku,
              r.is_parent ? '父体(Parent)' : '子体(Child)',
              r.parent_sku,
              statusLabelMap[r.task_status] || r.task_status || '草稿未提交',
              r.asin || '待上架回写',
              r.style_no,
              r.cn_color,
              r.en_color,
              r.color_map,
              r.raw_size,
              r.price_usd,
              r.stock_qty,
              r.barcode || 'GTIN豁免',
              ['BUILT_WAITING_IMAGES', 'UPLOADING_IMAGES', 'COMPLETED'].includes(r.task_status)
                ? (r.completed_at || r.built_at || '—')
                : '—',
              r.created_at
            ])
          }
        ]);
        res.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': 'attachment; filename="all_stores_sku_factory_mapping.xlsx"'
        });
        res.end(buf);
        return;
      }

      // ========== 5. 紫鸟自建私有插件专属 API（仅限插件 background.js 访问） ==========
      if (pathname.startsWith('/api/plugin/')) {
        const store = authenticatePluginStore(req);
        const settings = getSettings(db);

        if (pathname === '/api/plugin/handshake' && req.method === 'GET') {
          const detectedMerchant = String(urlObj.searchParams.get('merchantName') || '').trim();
          if (
            store.merchant_name_hint &&
            detectedMerchant &&
            !detectedMerchant.toLowerCase().includes(store.merchant_name_hint.toLowerCase())
          ) {
            sendJson(res, 409, {
              ok: false,
              code: 'CROSS_STORE_MISMATCH',
              error: `【防串店硬锁拦截】当前紫鸟窗口卖家名称为 "${detectedMerchant}"，与口令绑定的店铺标识 "${store.merchant_name_hint}" 不一致，已禁止执行！`
            });
            return;
          }

          const counts = db.prepare(`
            SELECT status, COUNT(*) AS c FROM store_tasks WHERE store_id = ? GROUP BY status
          `).all(store.id);
          const qMap = {};
          for (const c of counts) qMap[c.status] = Number(c.c);

          sendJson(res, 200, {
            ok: true,
            store: {
              id: store.id,
              storeName: store.store_name,
              merchantNameHint: store.merchant_name_hint,
              brandMode: store.brand_mode,
              brandName: store.brand_name
            },
            queue: {
              queuedBuild: qMap.QUEUED_BUILD || 0,
              building: qMap.BUILDING || 0,
              waitingImages: qMap.BUILT_WAITING_IMAGES || 0,
              completed: qMap.COMPLETED || 0,
              failedSkipped: qMap.FAILED_SKIPPED || 0
            },
            pacing: {
              minTaskIntervalSec: settings.minTaskIntervalSec,
              maxTaskIntervalSec: settings.maxTaskIntervalSec,
              imageWaitBufferSec: settings.imageWaitBufferSec
            },
            selectors: categoryProfile.sellerCentralSelectors
          });
          return;
        }

        // 第一棒：领取下一条待建父子体矩阵任务
        if (pathname === '/api/plugin/claim-next-build' && req.method === 'POST') {
          const task = db.prepare(`
            SELECT * FROM store_tasks
            WHERE store_id = ? AND status IN ('QUEUED_BUILD', 'BUILDING') AND guard_passed = 1
            ORDER BY CASE WHEN status = 'BUILDING' THEN 0 ELSE 1 END, id ASC
            LIMIT 1
          `).get(store.id);

          if (!task) {
            sendJson(res, 200, { ok: true, hasTask: false });
            return;
          }

          const now = new Date().toISOString();
          db.prepare(`UPDATE store_tasks SET status = 'BUILDING', updated_at = ? WHERE id = ?`).run(now, task.id);

          sendJson(res, 200, {
            ok: true,
            hasTask: true,
            task: {
              id: task.id,
              styleNo: task.style_no,
              parentSku: task.parent_sku,
              subCategoryId: task.sub_category_id,
              variationTheme: task.variation_theme,
              sizeMode: task.size_mode,
              enTitle: task.en_title,
              enHighlights: task.en_highlights || '',
              enBullets: JSON.parse(task.en_bullets_json || '[]'),
              enDescription: task.en_description,
              enSearchTerms: task.en_search_terms,
              attributes: JSON.parse(task.attributes_json || '{}'),
              variants: JSON.parse(task.variants_json || '[]')
            },
            selectors: categoryProfile.sellerCentralSelectors
          });
          return;
        }

        // 第一棒回执：保存成功转入待配图，单款表单报错自动记错跳过
        if (pathname === '/api/plugin/report-build' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const taskId = Number(body.taskId);
          const task = db.prepare('SELECT * FROM store_tasks WHERE id = ? AND store_id = ?').get(taskId, store.id);
          if (!task) {
            sendJson(res, 404, { ok: false, error: '未找到对应店铺任务' });
            return;
          }
          const now = new Date().toISOString();
          if (body.success) {
            db.prepare(`
              UPDATE store_tasks
              SET status = 'BUILT_WAITING_IMAGES', built_at = ?, error_message = '', updated_at = ?
              WHERE id = ?
            `).run(now, now, taskId);
          } else {
            db.prepare(`
              UPDATE store_tasks
              SET status = 'FAILED_SKIPPED', error_message = ?, error_screenshot = ?, updated_at = ?
              WHERE id = ?
            `).run(
              String(body.errorMessage || '网页表单红字校验未通过，已自动跳过'),
              String(body.errorScreenshot || ''),
              now,
              taskId
            );
          }
          sendJson(res, 200, { ok: true });
          return;
        }

        // 第二棒：领取下一条待进 Image Manager 按颜色配图的任务
        if (pathname === '/api/plugin/claim-next-image-task' && req.method === 'POST') {
          const task = db.prepare(`
            SELECT t.*, ss.image_map_json
            FROM store_tasks t
            JOIN source_styles ss ON ss.id = t.style_id
            WHERE t.store_id = ? AND t.status IN ('BUILT_WAITING_IMAGES', 'UPLOADING_IMAGES')
            ORDER BY t.built_at ASC, t.id ASC
            LIMIT 1
          `).get(store.id);

          if (!task) {
            sendJson(res, 200, { ok: true, hasTask: false });
            return;
          }

          const builtMs = task.built_at ? new Date(task.built_at).getTime() : 0;
          const waitBufferMs = Math.max(0, Number(settings.imageWaitBufferSec || 0)) * 1000;
          const elapsedMs = builtMs ? (Date.now() - builtMs) : waitBufferMs;
          const waitRemainingSec = elapsedMs < waitBufferMs ? Math.ceil((waitBufferMs - elapsedMs) / 1000) : 0;

          const variants = JSON.parse(task.variants_json || '[]');
          const fullImageMap = JSON.parse(task.image_map_json || '{}');
          const storeColorImages = fullImageMap[String(store.id)] || {};

          // 按颜色聚合子体（同颜色多尺码共享同一套颜色主附图）
          const colorGroupsMap = new Map();
          for (const v of variants) {
            if (!colorGroupsMap.has(v.cnColor)) {
              const slots = (storeColorImages[v.cnColor] || []).map((sl) => ({
                slot: sl.slot,
                fileName: `${v.childSku}_${sl.slot}${path.extname(sl.fileName) || '.jpg'}`
              }));
              colorGroupsMap.set(v.cnColor, {
                cnColor: v.cnColor,
                enColor: v.enColor,
                representativeSku: v.childSku,
                allColorSkus: [],
                slots
              });
            }
            colorGroupsMap.get(v.cnColor).allColorSkus.push(v.childSku);
          }

          db.prepare(`UPDATE store_tasks SET status = 'UPLOADING_IMAGES', updated_at = ? WHERE id = ?`)
            .run(new Date().toISOString(), task.id);

          sendJson(res, 200, {
            ok: true,
            hasTask: true,
            waitRemainingSec,
            imageTask: {
              taskId: task.id,
              styleNo: task.style_no,
              parentSku: task.parent_sku,
              colorGroups: [...colorGroupsMap.values()]
            }
          });
          return;
        }

        // 第二棒：按 (taskId, cnColor, slot) 实时吐出剥离 EXIF + 店铺哈希微扰后的干净图片二进制流
        if (pathname === '/api/plugin/image-bytes' && req.method === 'GET') {
          const taskId = Number(urlObj.searchParams.get('taskId'));
          const cnColor = String(urlObj.searchParams.get('cnColor') || '');
          const slot = String(urlObj.searchParams.get('slot') || 'MAIN');

          const row = db.prepare(`
            SELECT t.id, t.style_no, ss.image_map_json
            FROM store_tasks t
            JOIN source_styles ss ON ss.id = t.style_id
            WHERE t.id = ? AND t.store_id = ?
          `).get(taskId, store.id);

          if (!row) {
            sendJson(res, 404, { ok: false, error: '未找到对应图片任务' });
            return;
          }

          const imageMap = JSON.parse(row.image_map_json || '{}');
          const slots = imageMap[String(store.id)]?.[cnColor] || [];
          const hit = slots.find((s) => s.slot === slot);
          if (!hit || !fs.existsSync(hit.fullPath)) {
            sendJson(res, 404, { ok: false, error: `本地图片不存在 (${cnColor} / ${slot})` });
            return;
          }

          const cleanImg = sanitizeImageForStore(hit.fullPath, {
            storeId: store.id,
            styleNo: row.style_no,
            color: cnColor,
            slot
          });

          sendJson(res, 200, {
            ok: true,
            slot,
            mimeType: cleanImg.mimeType,
            ext: cleanImg.ext,
            width: cleanImg.width,
            height: cleanImg.height,
            sanitizedSha256: cleanImg.sanitizedSha256,
            base64: cleanImg.buffer.toString('base64')
          });
          return;
        }

        // 第二棒完结：回写父子 ASIN 并标记上架闭环完成
        if (pathname === '/api/plugin/report-complete' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const taskId = Number(body.taskId);
          const task = db.prepare('SELECT * FROM store_tasks WHERE id = ? AND store_id = ?').get(taskId, store.id);
          if (!task) {
            sendJson(res, 404, { ok: false, error: '未找到对应店铺任务' });
            return;
          }
          const now = new Date().toISOString();
          const parentAsin = String(body.parentAsin || '').trim().toUpperCase();
          const childAsins = body.childAsins && typeof body.childAsins === 'object' ? body.childAsins : {};

          db.prepare(`
            UPDATE store_tasks
            SET status = 'COMPLETED', parent_asin = ?, completed_at = ?, updated_at = ?
            WHERE id = ?
          `).run(parentAsin, now, now, taskId);

          if (parentAsin) {
            db.prepare('UPDATE sku_mappings SET asin = ? WHERE store_id = ? AND seller_sku = ?')
              .run(parentAsin, store.id, task.parent_sku);
          }
          const updChildStmt = db.prepare('UPDATE sku_mappings SET asin = ? WHERE store_id = ? AND seller_sku = ?');
          for (const [sku, asin] of Object.entries(childAsins)) {
            if (asin) updChildStmt.run(String(asin).toUpperCase(), store.id, sku);
          }

          sendJson(res, 200, { ok: true });
          return;
        }
      }

      sendJson(res, 404, { ok: false, error: `未知的 API 路径: ${pathname}` });
    } catch (err) {
      const code = Number(err.statusCode) || 500;
      sendJson(res, code, { ok: false, error: err.message || '服务端内部错误' });
    }
  });

  return { server, db, evaluateLicenseState };
}

if (require.main === module) {
  const port = Number(process.env.PORT || 62280);
  const { server, evaluateLicenseState } = createAutoListerApp();
  server.listen(port, '127.0.0.1', () => {
    const lic = evaluateLicenseState();
    console.log(`[amz-auto-lister] 本地总控台已启动: http://127.0.0.1:${port}/`);
    console.log(`[amz-auto-lister] 本机机器码: ${lic.machineId} | 授权状态: ${lic.valid ? `有效 (剩余 ${lic.daysRemaining} 天)` : lic.reason}`);
  });
}

module.exports = { createAutoListerApp };
