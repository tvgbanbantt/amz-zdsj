'use strict';

/**
 * 紫鸟云设备零网络直通桥（Local Disk Mailbox Bridge · 原生紫鸟单店目录自动投递版）
 *
 * 核心升级：
 * 紫鸟默认会为每个店铺分配独立的本地文件夹（如 `G:\...\ziniao browser\文--FS．YUNWEN`），
 * 且在店铺内打开文件夹选择框时默认直接停在该店自己的目录下。
 *
 * 当配置了 `ziniaoBrowserRoot` 时，本模块自动匹配对应店铺的紫鸟原生目录（兼容全半角符号如 `.` 与 `．`），
 * 直接将任务与脱敏图片投递进 `<紫鸟该店目录>\自动上架队列\`：
 * 1. 严格遵循紫鸟单店原生文件边界，绝不跨目录访问；
 * 2. 运营在紫鸟内点「选择目录」弹窗一开就能直接看到 `自动上架队列` 文件夹，零路径粘贴、物理级杜绝绑错他店目录！
 */
const fs = require('node:fs');
const path = require('node:path');
const { getSettings, saveSettings } = require('./db.cjs');
const { compileScannedSchemaToBlueprint, buildBuiltinBlueprints } = require('./category-blueprint.cjs');
const { sanitizeImageForStore } = require('./image-sanitizer.cjs');

function normStoreFolderName(name) {
  return String(name || '')
    .trim()
    .replace(/．/g, '.')
    .replace(/—/g, '--')
    .replace(/\s+/g, '')
    .toLowerCase();
}

const STORE_IMAGE_SUBDIRS = ['产品图片', '商品图片', '图片', 'images', 'image', 'pics', '主图'];

function resolveStoreRootDir(store, settings) {
  const ziniaoRoot = String(settings?.ziniaoBrowserRoot || '').trim();
  if (!ziniaoRoot || !fs.existsSync(ziniaoRoot) || !store) {
    return '';
  }

  try {
    const subdirs = fs.readdirSync(ziniaoRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);

    const candidates = [store.store_name, store.folder_alias]
      .map(normStoreFolderName)
      .filter(Boolean);

    for (const targetNorm of candidates) {
      const exact = subdirs.find((d) => normStoreFolderName(d) === targetNorm);
      if (exact) return path.join(ziniaoRoot, exact);
    }
    for (const targetNorm of candidates) {
      if (targetNorm.length < 2) continue;
      const fuzzy = subdirs.find((d) => {
        const dn = normStoreFolderName(d);
        return dn && (dn.includes(targetNorm) || targetNorm.includes(dn));
      });
      if (fuzzy) return path.join(ziniaoRoot, fuzzy);
    }
  } catch {}

  return '';
}

function getStoreImageDir(store, settings) {
  const storeRoot = resolveStoreRootDir(store, settings);
  if (!storeRoot) return '';
  try {
    const subdirs = fs.readdirSync(storeRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    for (const cand of STORE_IMAGE_SUBDIRS) {
      const hit = subdirs.find((d) => d.toLowerCase() === cand.toLowerCase());
      if (hit) return path.join(storeRoot, hit);
    }
  } catch {}
  return path.join(storeRoot, '产品图片');
}

function resolveStoreBridgeDir(store, settings, dataDir) {
  const fallbackDir = path.join(dataDir, 'ziniao-bridge', String(store?.store_token || '').trim());
  const storeRoot = resolveStoreRootDir(store, settings);
  return storeRoot ? path.join(storeRoot, '自动上架队列') : fallbackDir;
}

function getStoreBridgeDir(dataDir, storeOrToken, settings = null) {
  if (typeof storeOrToken === 'object' && storeOrToken !== null) {
    return resolveStoreBridgeDir(storeOrToken, settings, dataDir);
  }
  return path.join(dataDir, 'ziniao-bridge', String(storeOrToken || '').trim());
}

function writeBridgeToDir(bridgeDir, manifest, imageJobs) {
  const imagesRoot = path.join(bridgeDir, 'images');
  const receiptsDir = path.join(bridgeDir, 'receipts');
  fs.mkdirSync(imagesRoot, { recursive: true });
  fs.mkdirSync(receiptsDir, { recursive: true });
  fs.mkdirSync(path.join(bridgeDir, 'blueprints'), { recursive: true });

  for (const job of imageJobs) {
    const outFull = path.join(bridgeDir, job.relPath);
    fs.mkdirSync(path.dirname(outFull), { recursive: true });
    let needWrite = !fs.existsSync(outFull);
    if (!needWrite) {
      try {
        const existing = fs.readFileSync(outFull);
        if (!existing.equals(job.buffer)) needWrite = true;
      } catch {
        needWrite = true;
      }
    }
    if (needWrite) {
      fs.writeFileSync(outFull, job.buffer);
    }
  }

  const manifestPath = path.join(bridgeDir, 'store-manifest.json');
  const tmpPath = `${manifestPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(manifest, null, 2), 'utf-8');
  fs.renameSync(tmpPath, manifestPath);
}

function syncStoreBridgeFolder({ db, store, categoryProfile, settings, dataDir }) {
  if (!store || !store.store_token) return null;

  const primaryBridgeDir = resolveStoreBridgeDir(store, settings, dataDir);
  const fallbackBridgeDir = path.join(dataDir, 'ziniao-bridge', String(store.store_token).trim());

  const taskRows = db.prepare(`
    SELECT t.*, ss.cn_name, ss.image_map_json
    FROM store_tasks t
    JOIN source_styles ss ON ss.id = t.style_id
    WHERE t.store_id = ?
    ORDER BY t.id ASC
  `).all(store.id);

  const counts = {
    queuedBuild: 0,
    building: 0,
    waitingImages: 0,
    completed: 0,
    failedSkipped: 0
  };

  const activeTasks = [];
  const imageJobs = [];

  for (const t of taskRows) {
    if (t.status === 'QUEUED_BUILD') counts.queuedBuild++;
    else if (t.status === 'BUILDING') counts.building++;
    else if (t.status === 'BUILT_WAITING_IMAGES' || t.status === 'UPLOADING_IMAGES') counts.waitingImages++;
    else if (t.status === 'COMPLETED') counts.completed++;
    else if (t.status === 'FAILED_SKIPPED') counts.failedSkipped++;

    if (!['QUEUED_BUILD', 'BUILDING', 'BUILT_WAITING_IMAGES', 'UPLOADING_IMAGES'].includes(t.status)) {
      continue;
    }
    if (!t.guard_passed) continue;

    const variants = JSON.parse(t.variants_json || '[]');
    const parsedAttr = JSON.parse(t.attributes_json || '{}');
    const fixedCnColor = String(parsedAttr?.fixedColor?.cnColor || '').trim();
    const isSingleColorTask = t.variation_theme === 'SIZE_NAME' || !t.variation_theme;
    const fullImageMap = JSON.parse(t.image_map_json || '{}');
    const storeColorImages = fullImageMap[String(store.id)] || {};

    const colorGroupsMap = new Map();
    let colorIdx = 0;

    const variantsForGroups = variants.length
      ? variants
      : (storeColorImages['__DEFAULT__']?.length ? [{ childSku: t.parent_sku, cnColor: '', enColor: '', imageGroupKey: '__DEFAULT__' }] : []);
    for (const v of variantsForGroups) {
      const plan = parsedAttr.variationPlan;
      const groupKey = v.imageGroupKey || v.cnColor || (plan?.imageGroupAxisKey ? v.axisValues?.[plan.imageGroupAxisKey] : '') || '__DEFAULT__';
      if (!colorGroupsMap.has(groupKey)) {
        const cIdx = colorIdx++;
        const rawSlots = storeColorImages[groupKey] || storeColorImages[v.cnColor]
          || (fixedCnColor ? storeColorImages[fixedCnColor] : null)
          || storeColorImages['__DEFAULT__']
          || (isSingleColorTask && Object.keys(storeColorImages).length === 1 ? Object.values(storeColorImages)[0] : [])
          || [];
        const bridgeSlots = [];

        for (const sl of rawSlots) {
          if (!sl.fullPath || !fs.existsSync(sl.fullPath)) continue;
          const clean = sanitizeImageForStore(sl.fullPath, {
            storeId: store.id,
            styleNo: t.style_no,
            color: groupKey,
            slot: sl.slot
          });
          const outName = `c${cIdx}_${sl.slot}${clean.ext}`;
          const relPath = `images/task_${t.id}/${outName}`;
          imageJobs.push({ relPath, buffer: clean.buffer });

          const numSeed = ((store.id * 917 + t.id * 131 + cIdx * 37 + bridgeSlots.length * 17) % 8900) + 1000;
          const naturalNames = [
            `IMG_${numSeed}${clean.ext}`,
            `DSC0${numSeed}${clean.ext}`,
            `P${20260000 + numSeed}${clean.ext}`,
            `photo_${numSeed}${clean.ext}`
          ];
          bridgeSlots.push({
            slot: sl.slot,
            relPath,
            uploadFileName: naturalNames[store.id % naturalNames.length],
            mimeType: clean.mimeType
          });
        }

        colorGroupsMap.set(groupKey, {
          cnColor: groupKey,
          imageGroupKey: groupKey,
          enColor: v.enColor || '',
          representativeSku: v.childSku,
          allColorSkus: [],
          slots: bridgeSlots
        });
      }
      colorGroupsMap.get(groupKey).allColorSkus.push(v.childSku);
    }

    activeTasks.push({
      id: t.id,
      status: t.status,
      builtAt: t.built_at || '',
      updatedAt: t.updated_at || '',
      styleNo: t.style_no,
      cnName: t.cn_name || '',
      parentSku: t.parent_sku,
      subCategoryId: t.sub_category_id,
      variationTheme: t.variation_theme,
      sizeMode: t.size_mode,
      enTitle: t.en_title,
      enHighlights: t.en_highlights || '',
      enBullets: JSON.parse(t.en_bullets_json || '[]'),
      enDescription: t.en_description,
      enSearchTerms: t.en_search_terms,
      attributes: parsedAttr,
      variants,
      colorGroups: [...colorGroupsMap.values()]
    });
  }

  const manifest = {
    protocolVersion: '1.2.0',
    syncedAt: new Date().toISOString(),
    store: {
      id: store.id,
      storeName: store.store_name,
      storeToken: store.store_token,
      merchantNameHint: store.merchant_name_hint || '',
      brandMode: store.brand_mode,
      brandName: store.brand_name
    },
    pacing: {
      minTaskIntervalSec: settings.minTaskIntervalSec ?? 25,
      maxTaskIntervalSec: settings.maxTaskIntervalSec ?? 65,
      imageWaitBufferSec: settings.imageWaitBufferSec ?? 180
    },
    queueSummary: counts,
    selectors: categoryProfile.sellerCentralSelectors,
    tasks: activeTasks
  };

  // 优先投递进紫鸟该店原生专属目录，同时保持 fallback 目录镜像兼容
  writeBridgeToDir(primaryBridgeDir, manifest, imageJobs);
  if (primaryBridgeDir !== fallbackBridgeDir) {
    writeBridgeToDir(fallbackBridgeDir, manifest, imageJobs);
  }

  return primaryBridgeDir;
}

function syncAllStoresBridge({ db, categoryProfile, settings, dataDir }) {
  const stores = db.prepare('SELECT * FROM stores WHERE enabled = 1').all();
  const dirs = {};
  for (const store of stores) {
    dirs[store.id] = syncStoreBridgeFolder({ db, store, categoryProfile, settings, dataDir });
  }
  return dirs;
}

function classifyTaskDiagnostic(rec = {}) {
  const errMsg = String(rec.errorMessage || '').trim();
  const warnings = Array.isArray(rec.warnings) ? rec.warnings.map((w) => String(w || '').trim()).filter(Boolean) : [];
  const tabRes = rec.tabResults && typeof rec.tabResults === 'object' ? rec.tabResults : {};
  const selfHeal = tabRes.selfHeal && typeof tabRes.selfHeal === 'object' ? tabRes.selfHeal : null;

  const failedTabsSet = new Set();
  for (const s of (selfHeal?.remainingErrorTabs || [])) {
    if (s) failedTabsSet.add(String(s).trim());
  }
  for (const w of warnings) {
    if (/个错误|\berrors?\b/i.test(w) && w.length <= 40) {
      failedTabsSet.add(w);
    }
  }
  const failedTabs = [...failedTabsSet];

  const fieldErrorsSet = new Set();
  for (const fe of (tabRes.remainingFieldErrors || [])) {
    if (fe) fieldErrorsSet.add(String(fe).trim());
  }
  for (const mr of (tabRes.product_details?.missingRequired || [])) {
    if (mr) fieldErrorsSet.add(`产品详情缺必填: ${mr}`);
  }
  const fieldErrors = [...fieldErrorsSet];

  const wasHiddenDuringRun = Boolean(tabRes.wasHiddenDuringRun ?? rec.wasHiddenDuringRun);
  const durationMs = Number(rec.durationMs ?? tabRes.durationMs ?? 0) || 0;
  const allText = [errMsg, ...warnings, ...failedTabs, ...fieldErrors].filter(Boolean).join(' | ');
  const hasProblems = !rec.success || Boolean(errMsg) || failedTabs.length > 0 || fieldErrors.length > 0;

  let category = 'OK';
  let categoryLabel = rec.dryRun ? '✅ 演练全绿通过' : '✅ 建档执行成功';
  let severity = 'ok';
  let summary = rec.dryRun ? '6 大栏目全部「准备就绪」，未发现红标报错' : '已成功通过表单校验并进入下一阶段';
  let suggestion = '可直接正式批量执行或等待下一棒自动配图。';

  if (/登录|密码|二步验证|两步验证|验证码|CAPTCHA|sign[-\s]?in|session.*expired/i.test(allText)) {
    category = 'AUTH_OR_CAPTCHA';
    categoryLabel = '🔐 登录失效 / 验证码拦截';
    severity = 'error';
    summary = errMsg || warnings[0] || '检测到亚马逊登录页、二步验证或 CAPTCHA 安全挑战';
    suggestion = '请切到该店铺紫鸟窗口人工完成登录/验证码校验，确认进入卖家后台后再继续执行（严禁自动绕过）。';
  } else if (/防串店|卖家名.*不一致|merchant.*mismatch/i.test(allText)) {
    category = 'MERCHANT_MISMATCH';
    categoryLabel = '🛡️ 防串店校验拦截';
    severity = 'error';
    summary = errMsg || '当前紫鸟窗口店铺卖家名与绑定店铺档案不一致';
    suggestion = '请核对打开的紫鸟店铺窗口是否正确，或在总控台 Tab ① 检查该店的「后台卖家名称防串店校验词」。';
  } else if (/未找到竞品\s*ASIN|复制商品信息.*禁用/i.test(allText)) {
    category = 'ASIN_COPY_ERROR';
    categoryLabel = '📋 竞品 ASIN 不可复制或未找到';
    severity = 'error';
    summary = errMsg || warnings.find((w) => /ASIN|复制/i.test(w)) || '竞品 ASIN 无法复制';
    suggestion = '请确认填的是有效「子体 ASIN」而非父体 ASIN，且当前美国站店铺可搜到该商品；也可清空竞品 ASIN 改走预设类目节点。';
  } else if (wasHiddenDuringRun && (hasProblems || /抽屉未推进|超时|未找到/i.test(allText))) {
    category = 'WINDOW_HIDDEN_THROTTLE';
    categoryLabel = '🪟 窗口最小化或切页休眠';
    severity = 'error';
    summary = `执行期间窗口曾被最小化/切离，导致浏览器冻结渲染 (${failedTabs.join('、') || errMsg || '步骤中断'})`;
    suggestion = '切勿点击紫鸟窗口右上角「— 最小化」，也勿在同窗口切走当前标签页；可把窗口缩小放角落并用其他办公软件直接遮挡。';
  } else if (/超时|timeout|Receiving end does not exist|Could not establish connection|net::|ERR_|加载.*失败|抽屉未推进|未检测到新版/i.test(allText)) {
    category = 'NETWORK_OR_TIMEOUT';
    categoryLabel = '🌐 代理网络延迟 / 页面超时';
    severity = 'error';
    summary = errMsg || warnings.find((w) => /超时|抽屉未推进|未检测到|Receiving end/i.test(w)) || '网络加载或卡片保存切换超时';
    suggestion = '不同客户代理节点延迟与电脑性能差异较大：建议测速/更换流畅紫鸟代理，把实拍图压缩为 .jpg（500KB~1.5MB），避免同时开过多店铺窗口。';
  } else if (/上传失败|upload\s*failed|Issue\s*detected|主图合规检测|no_file_input|上传图片未确认/i.test(allText)) {
    category = 'IMAGE_UPLOAD_ERROR';
    categoryLabel = '🖼 图片上传失败 / 主图告警';
    severity = 'warn';
    summary = warnings.find((w) => /图片|Issue|upload/i.test(w)) || errMsg || '图片上传或主图检测提示异常';
    suggestion = '请检查本地图片体积与格式（推荐 .jpg 1000×1000px 以上、500KB~1.5MB），并确认图片实拍内容与标题类目一致。';
  } else if (hasProblems) {
    category = 'FORM_VALIDATION';
    categoryLabel = '📝 表单必填项 / 变体校验报错';
    severity = 'error';
    const detail = fieldErrors[0] || failedTabs.join('、') || errMsg || warnings[0] || '表单校验未通过';
    summary = detail;
    suggestion = '请对照下方「具体报错字段」检查 Tab ② 必填项与颜色×尺码变体行数；若是新品类下拉报错，可用紫鸟扩展「一键导出官方下拉选项」校准。';
  } else if (warnings.length) {
    category = 'OK';
    categoryLabel = '✅ 通过（含普通提醒）';
    severity = 'warn';
    summary = warnings[0];
    suggestion = '主要栏目已通过，可留意上方提醒信息。';
  }

  return {
    category,
    categoryLabel,
    severity,
    summary: String(summary).slice(0, 260),
    suggestion,
    failedTabs,
    fieldErrors: fieldErrors.slice(0, 12),
    warnings: warnings.slice(0, 20),
    selfHeal: selfHeal || null,
    durationMs,
    wasHiddenDuringRun,
    clientEnv: rec.clientEnv && typeof rec.clientEnv === 'object' ? rec.clientEnv : null,
    pageUrl: String(rec.pageUrl || tabRes.pageUrl || ''),
    stage: String(rec.stage || (rec.dryRun ? 'DRY_RUN' : 'BUILD')),
    dryRun: Boolean(rec.dryRun),
    timestamp: rec.timestamp || new Date().toISOString()
  };
}

function consumeReceiptsInDir(receiptsDir, store, db) {
  if (!fs.existsSync(receiptsDir)) return { count: 0, dirty: false };
  const files = fs.readdirSync(receiptsDir, { withFileTypes: true })
    .filter((f) => f.isFile() && f.name.endsWith('.json'))
    .map((f) => f.name)
    .sort();
  if (!files.length) return { count: 0, dirty: false };

  const archiveDir = path.join(receiptsDir, 'processed');
  fs.mkdirSync(archiveDir, { recursive: true });

  let count = 0;
  let dirty = false;

  for (const fname of files) {
    const full = path.join(receiptsDir, fname);
    try {
      const rec = JSON.parse(fs.readFileSync(full, 'utf-8'));
      const taskId = Number(rec.taskId);
      const task = db.prepare('SELECT * FROM store_tasks WHERE id = ? AND store_id = ?').get(taskId, store.id);
      const now = rec.timestamp || new Date().toISOString();

      if (task) {
        if (rec.dryRun || rec.stage === 'DRY_RUN') {
          // 演练模式绝不推进任务状态，但归档错误分类与环境诊断便于排查多机差异
          const diag = classifyTaskDiagnostic(rec);
          const dryErrText = diag.severity === 'error'
            ? `[演练-${diag.categoryLabel}] ${diag.summary}`
            : '';
          db.prepare(`
            UPDATE store_tasks
            SET error_message = ?, last_diagnostic_json = ?, updated_at = ?
            WHERE id = ?
          `).run(dryErrText, JSON.stringify(diag), now, taskId);
        } else if (rec.stage === 'BUILD') {
          const diag = classifyTaskDiagnostic(rec);
          if (rec.success) {
            db.prepare(`
              UPDATE store_tasks
              SET status = 'BUILT_WAITING_IMAGES', built_at = ?, error_message = '', last_diagnostic_json = ?, updated_at = ?
              WHERE id = ?
            `).run(now, JSON.stringify(diag), now, taskId);
          } else {
            const errText = `[${diag.categoryLabel}] ${diag.summary || rec.errorMessage || '网页表单校验未过已跳过'}`;
            db.prepare(`
              UPDATE store_tasks
              SET status = 'FAILED_SKIPPED', error_message = ?, last_diagnostic_json = ?, updated_at = ?
              WHERE id = ?
            `).run(errText, JSON.stringify(diag), now, taskId);
          }
          dirty = true;
        } else if (rec.stage === 'COMPLETE') {
          const parentAsin = String(rec.parentAsin || '').trim().toUpperCase();
          const childAsins = rec.childAsins && typeof rec.childAsins === 'object' ? rec.childAsins : {};
          db.prepare(`
            UPDATE store_tasks
            SET status = 'COMPLETED', parent_asin = ?, completed_at = ?, updated_at = ?
            WHERE id = ?
          `).run(parentAsin, now, now, taskId);

          if (parentAsin) {
            db.prepare('UPDATE sku_mappings SET asin = ? WHERE store_id = ? AND seller_sku = ?')
              .run(parentAsin, store.id, task.parent_sku);
          }
          const updChild = db.prepare('UPDATE sku_mappings SET asin = ? WHERE store_id = ? AND seller_sku = ?');
          for (const [sku, asin] of Object.entries(childAsins)) {
            if (asin) updChild.run(String(asin).toUpperCase(), store.id, sku);
          }
          dirty = true;
        }
      }

      fs.renameSync(full, path.join(archiveDir, fname));
      count++;
    } catch {}
  }

  return { count, dirty };
}

function blueprintCategoryPreset(bp) {
  return { id: bp.id, label: bp.label, cnName: bp.cnName || bp.label, enName: bp.enName || bp.productType,
    categoryPath: bp.categoryPath || [], categoryPathZh: bp.categoryPathZh || [],
    productType: bp.productType, itemType: bp.itemType, browseNodeId: bp.browseNodeId,
    domainType: bp.domainType, defaultSizeMode: bp.defaultSizeMode || (bp.domainType === 'APPAREL' ? 'ALPHA' : 'GENERIC'),
    isExotic: Boolean(bp.isExotic), isCustom: !bp.isBuiltin };
}
function upsertBlueprintRecord(list, bp) {
  return [...(Array.isArray(list) ? list : []).filter(x => x?.id !== bp.id), bp];
}
// One mailbox per request: never mirror a runnable instruction.
function scanRequestId(value) {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(String(value || ''))) throw new Error('无效采集请求 ID');
  return String(value);
}
function scanMailboxDirs(store, settings, dataDir) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(String(store?.store_token || ''))) throw new Error('无效店铺绑定');
  const fallback = getStoreBridgeDir(dataDir, store.store_token);
  const primary = getStoreBridgeDir(dataDir, store, settings);
  return [...new Set([primary, fallback])].filter(dir => {
    try {
      if(dir!==fallback){
        const parent=path.dirname(dir);
        const exact=[store.store_name,store.folder_alias].map(normStoreFolderName).filter(Boolean);
        if(!exact.includes(normStoreFolderName(path.basename(parent))))return false;
        if(path.dirname(fs.realpathSync(parent))!==fs.realpathSync(String(settings.ziniaoBrowserRoot)))return false;
      }
      if(fs.lstatSync(dir).isSymbolicLink())return false;
      const manifest = JSON.parse(fs.readFileSync(path.join(dir,'store-manifest.json'),'utf8'));
      return manifest.store?.storeToken === store.store_token;
    } catch { return false; }
  });
}
function writeBlueprintScanRequest({store,settings,dataDir,request}) {
  const id = scanRequestId(request.requestId);
  const dir = scanMailboxDirs(store,settings,dataDir)[0];
  if (!dir) throw new Error('目标店铺尚无有效绑定目录');
  if (request.storeToken !== store.store_token || !/^[A-Z0-9]{10}$/.test(request.asin)) throw new Error('请求与店铺不匹配');
  const folder = path.join(dir,'scan-requests');
  fs.mkdirSync(folder,{recursive:true});
  const target = path.join(folder,'req_'+id+'.json');
  const tmp = target+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify({requestId:id,storeToken:store.store_token,storeName:store.store_name,asin:request.asin,expandAllAttributes:false,createdAt:request.createdAt}),{flag:'wx'});
  try { fs.renameSync(tmp,target); } catch(e) { fs.rmSync(tmp,{force:true}); throw e; }
  return dir;
}
function cancelBlueprintScanRequest({store,settings,dataDir,requestId,mailboxDir}) {
  const id = scanRequestId(requestId);
  for (const dir of scanMailboxDirs(store,settings,dataDir)) {
    if (mailboxDir && dir !== mailboxDir) continue;
    try { fs.unlinkSync(path.join(dir,'scan-requests','req_'+id+'.json')); return true; }
    catch(e) { if(e.code !== 'ENOENT') throw e; }
  }
  return false;
}
function readBlueprintScanReceipt({store,settings,dataDir,requestId,mailboxDir}) {
  const id = scanRequestId(requestId);
  for (const dir of scanMailboxDirs(store,settings,dataDir)) {
    if (mailboxDir && dir !== mailboxDir) continue;
    const folder=path.join(dir,'scan-receipts'), name='receipt_'+id+'.json';
    for(const file of [path.join(folder,name),path.join(folder,'processed',name)]) {
      try {
        const receipt=JSON.parse(fs.readFileSync(file,'utf8'));
        if(receipt.requestId===id && receipt.storeToken===store.store_token &&
          ['ACCEPTED','COPYING_ASIN','SCANNING','COMPLETED','FAILED'].includes(receipt.status)) return receipt;
      } catch {}
    }
  }
  return null;
}
function archiveBlueprintScanReceipt(dir,id) {
  const folder=path.join(dir,'scan-receipts'), name='receipt_'+scanRequestId(id)+'.json';
  const file=path.join(folder,name);
  if(!fs.existsSync(file)) return;
  fs.mkdirSync(path.join(folder,'processed'),{recursive:true});
  fs.renameSync(file,path.join(folder,'processed',name));
}

function consumeBlueprints(dir, store, db, categoryProfile, errors, scanRequests, dataDir) {
  if (!fs.existsSync(dir)) return 0;
  let count = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile() && /\.json$/i.test(e.name)).sort((a,b) => a.name.localeCompare(b.name))) {
    const source = path.join(dir, entry.name);
    let remote=null, verifiedRequest=false;
    try {
      const raw = JSON.parse(fs.readFileSync(source, 'utf8').replace(/^\uFEFF/, ''));
      const settings = getSettings(db);
      remote = raw.scanRequestId ? scanRequests?.get(String(raw.scanRequestId)) : null;
      if (raw.scanRequestId && (!remote || remote.storeId !== store.id || remote.storeToken !== store.store_token ||
        remote.mailboxDir !== path.dirname(dir) || ['CANCELLED','FAILED'].includes(remote.status))) throw new Error('无法核对远程采集请求归属');
      verifiedRequest=Boolean(remote);
      if (remote?.blueprint) { fs.unlinkSync(source); continue; }
      if(remote){
        const receipt=readBlueprintScanReceipt({store,settings,dataDir,requestId:remote.requestId,mailboxDir:remote.mailboxDir});
        if(receipt?.status==='FAILED'){fs.unlinkSync(source);continue;}
        if(receipt?.status!=='COMPLETED')continue;
      }
      const bp = { ...compileScannedSchemaToBlueprint(raw, { categoryProfile, settings, ...(remote?.frontCategory ? {frontCategory:remote.frontCategory} : {}) }),
        sourceStoreId: store.id, sourceStoreName: store.store_name, sourceFile: entry.name,
        scannedAt: raw.exportedAt || new Date().toISOString(), ...(remote ? {scanRequestId:remote.requestId} : {}) };
      const patch = { pendingScannedBlueprints: upsertBlueprintRecord(settings.pendingScannedBlueprints, bp) };
      const existing = settings.categoryBlueprints.find(x => x.id === bp.id);
      if (bp.scanInfo?.complete === true && !existing?.userEdited) {
        const {sourceStoreId,sourceStoreName,sourceFile,scanRequestId:sourceRequestId,...publicBlueprint}=bp;
        patch.categoryBlueprints = upsertBlueprintRecord(settings.categoryBlueprints, { ...(remote ? publicBlueprint : bp), approved: true });
        if (!buildBuiltinBlueprints(categoryProfile).some(x => x.domainType === 'APPAREL' && x.id === bp.id))
          patch.customSubCategories = upsertBlueprintRecord(settings.customSubCategories, blueprintCategoryPreset(bp));
      }
      saveSettings(db, patch);
      if(remote) remote.blueprint = bp.scanInfo?.complete && !existing?.userEdited ? patch.categoryBlueprints.find(x=>x.id===bp.id) : existing?.userEdited ? existing : bp;
      const archive = path.join(dir, 'processed');
      fs.mkdirSync(archive, { recursive: true });
      let target = path.join(archive, entry.name);
      if (fs.existsSync(target)) target = path.join(archive, require('node:crypto').randomUUID() + '-' + entry.name);
      if(remote){
        const scanMeta = {
          searchVariationHints: raw.searchVariationHints || null,
          copiedFilledAxisHints: Array.isArray(raw.copiedFilledAxisHints) ? raw.copiedFilledAxisHints : []
        };
        fs.writeFileSync(target,JSON.stringify({scanRequestId:remote.requestId,blueprint:remote.blueprint,scanMeta},null,2),{flag:'wx'});
        fs.unlinkSync(source);
      }else fs.renameSync(source, target);
      count++;
    } catch (err) { if(verifiedRequest&&remote)remote.ingestError=true; errors.push(store.store_name + '/' + entry.name + ': ' + err.message); }
  }
  return count;
}
function ingestBridgeReceipts({ db, categoryProfile, settings, dataDir, scanRequests }) {
  categoryProfile ||= JSON.parse(fs.readFileSync(path.join(__dirname, '../category-profiles/us-lingerie.json'), 'utf8'));
  settings ||= getSettings(db);
  let ingestedBlueprints = 0;
  const blueprintErrors = [];
  const stores = db.prepare('SELECT * FROM stores').all();
  let processedCount = 0;

  for (const store of stores) {
    const primaryDir = resolveStoreBridgeDir(store, settings, dataDir);
    const fallbackDir = path.join(dataDir, 'ziniao-bridge', String(store.store_token).trim());

    const r1 = consumeReceiptsInDir(path.join(primaryDir, 'receipts'), store, db);
    const r2 = primaryDir !== fallbackDir
      ? consumeReceiptsInDir(path.join(fallbackDir, 'receipts'), store, db)
      : { count: 0, dirty: false };

    processedCount += r1.count + r2.count;
    ingestedBlueprints += consumeBlueprints(path.join(primaryDir, 'blueprints'), store, db, categoryProfile, blueprintErrors, scanRequests, dataDir);
    if (primaryDir !== fallbackDir) ingestedBlueprints += consumeBlueprints(path.join(fallbackDir, 'blueprints'), store, db, categoryProfile, blueprintErrors, scanRequests, dataDir);
    if (r1.dirty || r2.dirty) {
      syncStoreBridgeFolder({ db, store, categoryProfile, settings, dataDir });
    }
  }

  return { processedCount, ingestedBlueprints, blueprintErrors };
}

module.exports = {
  resolveStoreRootDir,
  getStoreImageDir,
  resolveStoreBridgeDir,
  getStoreBridgeDir,
  syncStoreBridgeFolder,
  syncAllStoresBridge,
  ingestBridgeReceipts,
  classifyTaskDiagnostic,
  blueprintCategoryPreset,
  upsertBlueprintRecord,
  writeBlueprintScanRequest, cancelBlueprintScanRequest, readBlueprintScanReceipt, archiveBlueprintScanReceipt
};
