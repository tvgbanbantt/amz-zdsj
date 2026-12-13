'use strict';

/**
 * 紫鸟店铺窗口内置独立控制台 (runner.js v1.2.0)
 * 通过 Chromium File System Access API (FileSystemDirectoryHandle) 直接读写本机总控台生成的
 * <紫鸟店铺目录>\自动上架队列\（及 data/ziniao-bridge/<ZN_TOKEN>/）目录：
 * 零网络请求、零代理冲突、直链预选内衣类目打开 2026 新版六栏 SPA、双向回写 receipts/*.json！
 */

const IMAGE_MANAGER_URL = 'https://sellercentral.amazon.com/imaging/upload';
const IDB_NAME = 'amz_ziniao_bridge_db';
const IDB_STORE = 'handles';
const BASE_DOC_TITLE = '紫鸟本店自动上架控制台 (本地磁盘直通版)';

let dirHandle = null;
let fallbackFilesMap = null; // 兼容模式 Map<relPath, File>
let manifestData = null;
let isRunning = false;
let isScanningSchema = false;
let activeStage1Task = null;
let completedTaskIdsLocal = new Set();
let builtTaskIdsLocal = new Set();
let sharedAudioCtx = null;
let taskRunOutcomeMap = {};

function isNotifyEnabled() {
  const cb = document.getElementById('notifyEnabledCb');
  return cb ? Boolean(cb.checked) : true;
}

function unlockAudioContext() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

function playResultChime(isSuccess) {
  if (!isNotifyEnabled()) return;
  try {
    const ctx = unlockAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = isSuccess
      ? [
          { freq: 523.25, start: 0, dur: 0.14, gain: 0.18 },
          { freq: 659.25, start: 0.14, dur: 0.14, gain: 0.18 },
          { freq: 783.99, start: 0.28, dur: 0.26, gain: 0.22 }
        ]
      : [
          { freq: 440, start: 0, dur: 0.16, gain: 0.22 },
          { freq: 329.63, start: 0.2, dur: 0.16, gain: 0.22 },
          { freq: 329.63, start: 0.4, dur: 0.28, gain: 0.24 }
        ];
    for (const n of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = isSuccess ? 'triangle' : 'sawtooth';
      osc.frequency.setValueAtTime(n.freq, now + n.start);
      gain.gain.setValueAtTime(0.001, now + n.start);
      gain.gain.exponentialRampToValueAtTime(n.gain, now + n.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + n.start + n.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + n.start);
      osc.stop(now + n.start + n.dur + 0.02);
    }
  } catch {}
}

function setRunOutcomeBanner(kind, title, sub = '', { persist = true } = {}) {
  const el = document.getElementById('runOutcomeBanner');
  if (!el) return;
  const clsMap = {
    idle: 'outcome-idle',
    running: 'outcome-running',
    ok: 'outcome-ok',
    err: 'outcome-err'
  };
  el.className = `run-outcome-banner ${clsMap[kind] || 'outcome-idle'}`;
  const stamp = kind === 'idle' ? '' : ` · ${new Date().toTimeString().slice(0, 8)}`;
  el.innerHTML = `
    <div class="outcome-main">${escHtml(title)}<span style="font-size:12px;font-weight:500;opacity:0.8;">${escHtml(stamp)}</span></div>
    ${sub ? `<div class="outcome-sub">${escHtml(sub)}</div>` : ''}
  `;
  if (persist && kind !== 'running') {
    chrome.storage.local.set({
      lastRunOutcomeBanner: { kind, title, sub, updatedAt: new Date().toISOString() }
    }).catch(() => {});
  }
}

function updateExtensionStatusIndicator(state, shortTitle = '') {
  if (state === 'running') {
    document.title = `⏳ [执行中] ${shortTitle} - 紫鸟自动上架`;
    chrome.runtime.sendMessage({
      type: 'SET_RUN_BADGE',
      text: 'RUN',
      color: '#2563eb',
      title: `正在执行：${shortTitle}`
    }).catch(() => {});
  } else if (state === 'ok') {
    document.title = `✅ [成功] ${shortTitle} - 紫鸟自动上架`;
    chrome.runtime.sendMessage({
      type: 'SET_RUN_BADGE',
      text: 'OK',
      color: '#16a34a',
      title: `最近执行成功：${shortTitle}`
    }).catch(() => {});
  } else if (state === 'err') {
    document.title = `❌ [失败] ${shortTitle} - 紫鸟自动上架`;
    chrome.runtime.sendMessage({
      type: 'SET_RUN_BADGE',
      text: 'ERR',
      color: '#dc2626',
      title: `最近执行失败：${shortTitle}`
    }).catch(() => {});
  } else {
    document.title = BASE_DOC_TITLE;
    chrome.runtime.sendMessage({
      type: 'SET_RUN_BADGE',
      text: '',
      color: '#2563eb',
      title: '内衣自动上架队列助手'
    }).catch(() => {});
  }
}

async function sendDesktopNotification(title, message, isError = false, focusTabId = null) {
  if (!isNotifyEnabled()) return;
  try {
    const curTab = await chrome.tabs.getCurrent().catch(() => null);
    const res = await chrome.runtime.sendMessage({
      type: 'SHOW_RUN_NOTIFICATION',
      title,
      message,
      isError,
      tabId: focusTabId || curTab?.id || null,
      windowId: curTab?.windowId || null
    }).catch(() => null);
    if (!res?.ok && chrome.notifications?.create) {
      await chrome.notifications.create(`amz_direct_${Date.now()}`, {
        type: 'basic',
        iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
        title: String(title || '紫鸟 AMZ 自动上架提醒'),
        message: String(message || ''),
        priority: isError ? 2 : 1,
        requireInteraction: Boolean(isError)
      }).catch(() => {});
    }
  } catch {}
}

function setTaskOutcome(taskId, outcomeObj) {
  if (!taskId) return;
  taskRunOutcomeMap[String(taskId)] = outcomeObj;
  const keys = Object.keys(taskRunOutcomeMap);
  if (keys.length > 80) {
    keys
      .sort((a, b) => String(taskRunOutcomeMap[a]?.updatedAt || '').localeCompare(String(taskRunOutcomeMap[b]?.updatedAt || '')))
      .slice(0, keys.length - 80)
      .forEach((k) => delete taskRunOutcomeMap[k]);
  }
  chrome.storage.local.set({ taskRunOutcomes: taskRunOutcomeMap }).catch(() => {});
  renderStage1QueueTable();
}

function notifyTaskResult({
  ok,
  bannerTitle,
  bannerSub = '',
  notifTitle,
  notifMessage,
  tabTitleShort,
  focusTabId = null,
  playSound = true,
  sendDesktop = true
}) {
  setRunOutcomeBanner(ok ? 'ok' : 'err', bannerTitle, bannerSub);
  updateExtensionStatusIndicator(ok ? 'ok' : 'err', tabTitleShort);
  if (playSound) playResultChime(ok);
  if (sendDesktop) {
    sendDesktopNotification(notifTitle, notifMessage, !ok, focusTabId).catch(() => {});
  }
}

function log(msg) {
  const box = document.getElementById('logBox');
  if (!box) return;
  document.getElementById('logPlaceholder')?.remove();
  if (box.childNodes.length === 1 && box.firstChild?.nodeType === Node.TEXT_NODE) {
    box.textContent = '';
  }
  const stamp = new Date().toTimeString().slice(0, 8);
  const line = document.createElement('div');
  line.textContent = `[${stamp}] ${msg}`;
  box.prepend(line);
  while (box.children.length > 300) {
    box.lastElementChild?.remove();
  }
}

function setBanner(text, kind = '') {
  const el = document.getElementById('bindBanner');
  el.textContent = text;
  el.className = 'status-banner' + (kind ? ` ${kind}` : '');
}

function buildAddProductUrl(task) {
  const attr = task?.attributes || {};
  const qs = new URLSearchParams();
  if (attr.productType) qs.set('productType', attr.productType);
  if (attr.itemType) qs.set('itemType', attr.itemType);
  if (attr.backendBrowseNodeId || attr.browseNodeId) qs.set('recommendedBrowseNodeId', attr.backendBrowseNodeId || attr.browseNodeId);
  qs.set('listingLanguageCode', 'en_US');
  return `https://sellercentral.amazon.com/interactive/listing/workflow/create/product_identity?${qs.toString()}`;
}

// ========== IndexedDB 持久化 DirectoryHandle（下次开店一键恢复无需重选路径） ==========
function openIdb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveDirHandleToIdb(handle) {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(handle, 'storeBridgeDir');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function loadDirHandleFromIdb() {
  const db = await openIdb();
  return new Promise((resolve) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).get('storeBridgeDir');
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => resolve(null);
  });
}

async function clearDirHandleFromIdb() {
  try {
    const db = await openIdb();
    return new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete('storeBridgeDir');
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    return undefined;
  }
}

// ========== 本地磁盘读写封装 ==========
async function readRelativeFileFromDir(relPath) {
  const cleanRel = String(relPath).replace(/\\/g, '/').replace(/^\/+/, '');
  if (dirHandle) {
    const parts = cleanRel.split('/');
    let curr = dirHandle;
    for (let i = 0; i < parts.length - 1; i++) {
      curr = await curr.getDirectoryHandle(parts[i]);
    }
    const fh = await curr.getFileHandle(parts[parts.length - 1]);
    return await fh.getFile();
  }
  if (fallbackFilesMap && fallbackFilesMap.has(cleanRel)) {
    return fallbackFilesMap.get(cleanRel);
  }
  throw new Error(`本地同步目录中未找到文件: ${cleanRel}`);
}

async function fileToBase64(file) {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

async function hydrateTaskColorGroups(task) {
  const hydratedGroups = [];
  for (const cg of (task.colorGroups || [])) {
    const filesPayload = [];
    for (const sl of (cg.slots || [])) {
      try {
        const imgFile = await readRelativeFileFromDir(sl.relPath);
        const b64 = await fileToBase64(imgFile);
        filesPayload.push({
          slot: sl.slot,
          fileName: sl.uploadFileName,
          mimeType: sl.mimeType,
          base64: b64
        });
      } catch {
        // 某张缺失图片不阻塞填表主流程
      }
    }
    hydratedGroups.push({ ...cg, filesPayload });
  }
  return hydratedGroups;
}

async function hydrateSingleColorGroup(task, cnColor) {
  const groups = task?.colorGroups || [];
  const cg = groups.find((g) => g.imageGroupKey != null && String(g.imageGroupKey) === String(cnColor))
    || groups.find((g) => g.cnColor === cnColor)
    || groups.find((g) => g.cnColor === (cnColor || '__DEFAULT__'))
    || groups.find((g) => g.cnColor === '__DEFAULT__')
    || (groups.length === 1 ? groups[0] : null);
  if (!cg) return [];
  const filesPayload = [];
  for (const sl of (cg.slots || [])) {
    try {
      const imgFile = await readRelativeFileFromDir(sl.relPath);
      const b64 = await fileToBase64(imgFile);
      filesPayload.push({
        slot: sl.slot,
        fileName: sl.uploadFileName,
        mimeType: sl.mimeType,
        base64: b64
      });
    } catch {
      // 单张缺失或读取异常不阻塞其余图片
    }
  }
  return filesPayload;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message?.type !== 'AMZ_FETCH_COLOR_IMAGES') return;
  (async () => {
    try {
      const targetTask = (activeStage1Task && activeStage1Task.id === message.taskId)
        ? activeStage1Task
        : (manifestData?.tasks || []).find((t) => t.id === message.taskId) || activeStage1Task;
      const filesPayload = await hydrateSingleColorGroup(targetTask, message.cnColor);
      sendResponse({ ok: true, cnColor: message.cnColor, filesPayload });
    } catch (err) {
      sendResponse({ ok: false, cnColor: message.cnColor, filesPayload: [], error: err.message });
    }
  })();
  return true;
});

async function writeReceiptJson(fileName, payload) {
  if (!dirHandle) {
    log(`[兼容只读模式提示] 回执 ${fileName}: ${JSON.stringify(payload)}`);
    return;
  }
  try {
    const receiptsDir = await dirHandle.getDirectoryHandle('receipts', { create: true });
    const fh = await receiptsDir.getFileHandle(fileName, { create: true });
    const writable = await fh.createWritable();
    await writable.write(JSON.stringify({ ...payload, timestamp: new Date().toISOString() }, null, 2));
    await writable.close();
  } catch (err) {
    log(`写入本地回执警告: ${err.message}`);
  }
}

function syncUnlockButtonVisibility(lockedStoreName) {
  const btn = document.getElementById('unlockStoreLockBtn');
  if (!btn) return;
  if (lockedStoreName) {
    btn.classList.remove('hidden');
    btn.title = `当前已锁定店铺：${lockedStoreName}`;
  } else {
    btn.classList.add('hidden');
    btn.title = '';
  }
}

async function probeOpenSellerCentralMerchant() {
  try {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    for (const tab of tabs) {
      if (!/^https:\/\/sellercentral\.amazon\.com\//i.test(tab.url || '')) continue;
      const probe = await chrome.tabs.sendMessage(tab.id, { type: 'AMZ_PROBE_PAGE' }).catch(() => null);
      const name = String(probe?.merchantName || '').trim();
      if (name) return name;
    }
  } catch {}
  return '';
}

async function assertStoreIdentitySafe(incomingStore, { isUserBind = false } = {}) {
  const stored = await chrome.storage.local.get([
    'lockedStoreToken',
    'lockedStoreName',
    'storeToken',
    'boundStoreName',
    'lockedMerchantName'
  ]);
  const effectiveLockToken = String(stored?.lockedStoreToken || stored?.storeToken || '').trim();
  const effectiveLockName = String(stored?.lockedStoreName || stored?.boundStoreName || '').trim();

  // 第 1 层防串店硬锁：本紫鸟环境终身单店锁定，禁止把 B 店目录绑进已锁定的 A 店
  if (effectiveLockToken && incomingStore.storeToken !== effectiveLockToken) {
    throw new Error(
      `🚨【防串店终身锁拦截】当前紫鸟窗口已锁定店铺【${effectiveLockName}】（${effectiveLockToken}），严禁将【${incomingStore.storeName}】的目录绑入本店！若确需换绑，请先点「🔓 解除本店锁定」。`
    );
  }

  // 第 2 层防串店硬锁：核对已打开亚马逊卖家后台窗口的右上角卖家名
  const liveMerchant = await probeOpenSellerCentralMerchant();
  const hint = String(incomingStore.merchantNameHint || '').trim();
  if (hint && liveMerchant && !liveMerchant.toLowerCase().includes(hint.toLowerCase())) {
    throw new Error(
      `🚨【防串店硬锁拦截】当前紫鸟亚马逊后台卖家名 "${liveMerchant}" 与所选目录【${incomingStore.storeName}】的校验词 "${hint}" 不一致，已禁止绑定！`
    );
  }
  const lockedMerchant = String(stored?.lockedMerchantName || '').trim();
  if (lockedMerchant && liveMerchant && liveMerchant.toLowerCase() !== lockedMerchant.toLowerCase()) {
    throw new Error(
      `🚨【防串店硬锁拦截】当前紫鸟窗口卖家名 "${liveMerchant}" 与本环境已锁定卖家 "${lockedMerchant}" 不一致，已禁止绑定！`
    );
  }

  // 第 3 层防串店确认：首次绑定必须弹窗人工二次确认，防复制错路径
  if (isUserBind && !effectiveLockToken) {
    const ok = window.confirm(
      `⚠️ 请再次核对当前紫鸟窗口是否为以下店铺（绑定后将防串店锁定本店）：\n\n` +
        `• 所选目录店铺名：${incomingStore.storeName}\n` +
        `• 店铺口令：${incomingStore.storeToken}\n` +
        `• 当前打开亚马逊后台卖家名：${liveMerchant || '未检测到已打开的卖家后台页'}\n\n` +
        `确认一致点「确定」，若怀疑选错店请点「取消」！`
    );
    if (!ok) {
      throw new Error('已取消绑定（请确认当前紫鸟窗口与所选店铺一致后再绑定）');
    }
  }

  return { liveMerchant };
}

async function loadStoreManifest({ isUserBind = false } = {}) {
  const file = await readRelativeFileFromDir('store-manifest.json');
  const txt = await file.text();
  const candidate = JSON.parse(txt);
  if (!candidate?.store?.storeName) {
    throw new Error('所选文件夹不是有效的紫鸟店铺同步目录（缺少 store-manifest.json 店铺信息）');
  }

  const { liveMerchant } = await assertStoreIdentitySafe(candidate.store, { isUserBind });
  manifestData = candidate;

  const nextStorage = {
    boundStoreName: manifestData.store.storeName,
    storeToken: manifestData.store.storeToken,
    lockedStoreName: manifestData.store.storeName,
    lockedStoreToken: manifestData.store.storeToken
  };
  if (liveMerchant) {
    nextStorage.lockedMerchantName = liveMerchant;
  }
  await chrome.storage.local.set(nextStorage);
  syncUnlockButtonVisibility(manifestData.store.storeName);

  const syncTimeStr = formatShortTime(manifestData.syncedAt);
  setBanner(
    `✓ 已成功绑定并🔒防串店锁定本店：【${manifestData.store.storeName}】（口令 ${manifestData.store.storeToken} · v${manifestData.protocolVersion || '1.2'} 本地磁盘零网络直通${syncTimeStr ? ` · 最近同步 ${syncTimeStr}` : ''}）`,
    'ok'
  );

  refreshCounters();
  log(`已同步本店队列档案：待建矩阵 ${getStage1Tasks().length} 款，待配图 ${getStage2Tasks().length} 款`);
  if (!isRunning && !isScanningSchema) {
    setTimeout(() => { pollRemoteScanRequests().catch(() => {}); }, 200);
  }
}

function getStage1Tasks() {
  if (!manifestData?.tasks) return [];
  return manifestData.tasks.filter(
    (t) => (t.status === 'QUEUED_BUILD' || t.status === 'BUILDING') && !builtTaskIdsLocal.has(t.id)
  );
}

function getStage2Tasks() {
  if (!manifestData?.tasks) return [];
  return manifestData.tasks.filter(
    (t) =>
      (t.status === 'BUILT_WAITING_IMAGES' || t.status === 'UPLOADING_IMAGES' || builtTaskIdsLocal.has(t.id)) &&
      !completedTaskIdsLocal.has(t.id)
  );
}

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatShortTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(11, 19);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function getTaskImgTotal(t) {
  return (t?.colorGroups || []).reduce((acc, g) => acc + ((g.slots || []).length), 0);
}

function getTaskThemeText(t) {
  return t?.variationTheme === 'COLOR_NAME'
    ? '仅颜色'
    : (t?.variationTheme === 'SIZE_NAME' ? '仅尺码' : (!t?.variationTheme ? '单品' : '色×码'));
}

function getOrderedStage1Tasks(s1List) {
  if (!s1List?.length) return [];
  const selVal = String(document.getElementById('stage1TargetSelect')?.value || 'LATEST');
  if (selVal === 'FIFO') return [...s1List];
  if (/^\d+$/.test(selVal)) {
    const pickedId = Number(selVal);
    const picked = s1List.find((t) => t.id === pickedId);
    if (picked) {
      return [picked, ...[...s1List].reverse().filter((t) => t.id !== pickedId)];
    }
  }
  return [...s1List].reverse();
}

function getEffectiveTargetTaskId(s1List) {
  const ordered = getOrderedStage1Tasks(s1List);
  return ordered.length ? ordered[0].id : 0;
}

function syncDryRunSubOptionsUi() {
  const dryCb = document.getElementById('dryRunCb');
  const dryAllCb = document.getElementById('dryRunAllCb');
  const dryAllLabel = document.getElementById('dryRunAllLabel');
  if (dryCb && dryAllCb) {
    dryAllCb.disabled = !dryCb.checked;
    if (dryAllLabel) {
      dryAllLabel.style.opacity = dryCb.checked ? '1' : '0.5';
    }
  }
  renderStage1QueueTable();
}

function renderStage1QueueTable() {
  const sec = document.getElementById('stage1QueueSection');
  const tbody = document.getElementById('stage1QueueTbody');
  if (!sec || !tbody) return;
  const s1List = getStage1Tasks();
  if (!s1List.length) {
    sec.classList.add('hidden');
    tbody.innerHTML = '';
    return;
  }
  sec.classList.remove('hidden');
  const ordered = getOrderedStage1Tasks(s1List);
  const isDryRun = Boolean(document.getElementById('dryRunCb')?.checked);
  const isDryRunAll = isDryRun && Boolean(document.getElementById('dryRunAllCb')?.checked);
  tbody.innerHTML = [...s1List].reverse().map((t) => {
    const orderIdx = ordered.findIndex((x) => x.id === t.id) + 1;
    const isTarget = orderIdx === 1;
    const willRun = !isDryRun || isDryRunAll || isTarget;
    const targetBadgeHtml = (!isDryRun || isDryRunAll)
      ? `<span class="pill-info">🎯 第${orderIdx}款</span>`
      : (isTarget
        ? '<span class="pill-info">🎯 当前目标</span>'
        : '<span style="color:#94a3b8;font-size:11.5px;">仅测1款·暂不跑</span>');
    const imgCnt = getTaskImgTotal(t);
    const themeTxt = getTaskThemeText(t);
    const price = Number(t.variants?.[0]?.priceUsd || 0).toFixed(2);
    const titleShort = String(t.enTitle || '').slice(0, 26) + (String(t.enTitle || '').length > 26 ? '...' : '');
    const timeStr = formatShortTime(t.updatedAt || t.builtAt);
    const out = taskRunOutcomeMap[String(t.id)];
    const outHtml = out
      ? (out.state === 'running'
        ? `<span class="pill-running">🔄 执行中...</span>`
        : (out.state === 'ok'
          ? `<span class="pill-ok" title="${escHtml(out.detail || '')}">${escHtml(out.label || '✅ 成功')}</span>`
          : `<span class="pill-err" title="${escHtml(out.detail || '')}">${escHtml(out.label || '❌ 失败')}</span>`))
      : '<span style="color:#94a3b8;font-size:11.5px;">待执行</span>';
    return `
      <tr class="${willRun && (isTarget || isDryRunAll) ? 'queue-row-active' : ''}" data-task-id="${t.id}">
        <td>${targetBadgeHtml}</td>
        <td>
          <div><span class="task-id-pill">#${t.id}</span> <strong>${escHtml(t.styleNo)}</strong></div>
          ${t.cnName ? `<div style="font-size:11px;color:#64748b;margin-top:2px;">${escHtml(t.cnName)}</div>` : ''}
        </td>
        <td><code style="font-size:11.5px;">${escHtml(t.parentSku)}</code></td>
        <td>${escHtml(themeTxt)} · ${t.variants?.length || 0}子体<br/><strong>$${price}</strong></td>
        <td title="${escHtml(t.enTitle)}">${escHtml(titleShort)}</td>
        <td>${imgCnt > 0 ? `<span class="pill-ok">🖼 ${imgCnt}图</span>` : `<span class="pill-warn">⚠ 无图</span>`}</td>
        <td>${outHtml}</td>
        <td style="font-size:11.5px;color:#475569;">${escHtml(timeStr || '—')}</td>
      </tr>
    `;
  }).join('');
}

function renderStage1TaskSelector() {
  const sel = document.getElementById('stage1TargetSelect');
  if (!sel) return;
  const s1List = getStage1Tasks();
  if (!s1List.length) {
    sel.innerHTML = '<option value="LATEST">当前无待建任务（请先在总控台下发队列并点刷新）</option>';
    renderStage1QueueTable();
    return;
  }
  const prevVal = sel.value;
  const latest = s1List[s1List.length - 1];
  const opts = [
    `<option value="LATEST">★ 最新下发优先（当前: #${latest.id} ${latest.styleNo} · 父SKU ${latest.parentSku}）</option>`,
    `<option value="FIFO">按入队先后顺序（共 ${s1List.length} 款）</option>`
  ];
  for (const t of [...s1List].reverse()) {
    const imgCnt = getTaskImgTotal(t);
    const themeTxt = getTaskThemeText(t);
    const price = Number(t.variants?.[0]?.priceUsd || 0).toFixed(2);
    opts.push(
      `<option value="${t.id}">#${t.id} ${t.styleNo} · 父SKU ${t.parentSku} · ${themeTxt} ${t.variants?.length || 0}子体 $${price} · ${imgCnt}图</option>`
    );
  }
  sel.innerHTML = opts.join('');
  if ([...sel.options].some((o) => o.value === prevVal)) {
    sel.value = prevVal;
  } else {
    sel.value = 'LATEST';
  }
  renderStage1QueueTable();
}

function refreshCounters() {
  const q = manifestData?.queueSummary || {};
  document.getElementById('stQueuedBuild').textContent = getStage1Tasks().length;
  document.getElementById('stWaitingImages').textContent = getStage2Tasks().length;
  document.getElementById('stCompleted').textContent = (q.completed || 0) + completedTaskIdsLocal.size;
  document.getElementById('stFailed').textContent = q.failedSkipped || 0;
  renderStage1TaskSelector();
}

// ========== 查找或干净打开同窗口下的亚马逊美国站后台工作标签页 ==========
async function sendTabMessageWithRetry(tabId, payload, maxAttempts = 3) {
  let lastErr = null;
  let injected = false;
  for (let i = 0; i < maxAttempts; i++) {
    try {
      return await chrome.tabs.sendMessage(tabId, payload);
    } catch (err) {
      lastErr = err;
      const msg = String(err?.message || err || '');
      const disconnected = /Receiving end does not exist|Could not establish connection/i.test(msg);
      if (i < maxAttempts - 1 && disconnected) {
        if (!injected && chrome.scripting?.executeScript) {
          injected = true;
          try {
            await chrome.scripting.executeScript({
              target: { tabId },
              files: [
                'drivers/katana-dom.js',
                'drivers/add-product-driver.js',
                'drivers/image-mgr-driver.js'
              ]
            });
            await new Promise((r) => setTimeout(r, 400));
            continue;
          } catch {}
        }
        await new Promise((r) => setTimeout(r, 1200));
        continue;
      }
      throw err;
    }
  }
  if (/Receiving end does not exist|Could not establish connection/i.test(String(lastErr?.message || lastErr || ''))) {
    throw new Error('无法连接当前亚马逊后台标签页，请确认打开的是亚马逊卖家后台 (sellercentral.amazon.com) 并刷新该亚马逊标签页一次后重试。');
  }
  throw lastErr;
}

async function waitForTabReady(tabId, timeoutMs = 65000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) throw new Error('亚马逊卖家后台标签页被关闭');
    if (t.status === 'complete') {
      await new Promise((r) => setTimeout(r, 1500));
      return t;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('亚马逊后台页面加载超时');
}

async function openFreshListingTab(targetUrl, makeActive = true) {
  // 新建干净标签页直达 pre-categorized URL，彻底规避旧标签页修改表单后的「离开此网站？」beforeunload 弹窗
  const scTab = await chrome.tabs.create({ url: targetUrl, active: makeActive });
  await waitForTabReady(scTab.id);

  const deadline = Date.now() + 35000;
  while (Date.now() < deadline) {
    const probe = await chrome.tabs.sendMessage(scTab.id, { type: 'AMZ_PROBE_PAGE' }).catch(() => null);
    if (probe?.blockedByAuthOrCaptcha) {
      throw new Error(`🚨 检测到 ${probe.blockReason}，已紧急暂停队列，请切到亚马逊后台标签页人工处理！`);
    }
    if (probe?.hasWorkflowRoot) {
      await verifyTabSafetyAndMerchant(scTab.id, probe);
      return scTab;
    }
    await new Promise((r) => setTimeout(r, 700));
  }

  await verifyTabSafetyAndMerchant(scTab.id);
  return scTab;
}

async function openListingTabForTask(task, makeActive = true) {
  const refAsin = String(task?.attributes?.referenceAsin || '').trim().toUpperCase();
  if (!refAsin) {
    return await openFreshListingTab(buildAddProductUrl(task), makeActive);
  }

  const { targetTab } = await openCopyListingWorkflowForAsin(refAsin, { makeActive });
  return targetTab;
}

function isCopyWorkflowUrl(raw) {
  try { const u = new URL(raw); return u.origin === 'https://sellercentral.amazon.com' && u.pathname.startsWith('/interactive/listing/workflow/create/'); } catch { return false; }
}

async function openCopyListingWorkflowForAsin(refAsin, { makeActive = true, openedTabIds = new Set(), strictMerchant = false } = {}) {
  if (!/^[A-Z0-9]{10}$/.test(refAsin)) throw new Error('无效 ASIN');
  const searchUrl = `https://sellercentral.amazon.com/product-search/keywords/search?q=${encodeURIComponent(refAsin)}`;
  log(`方案2(竞品复制): 打开商品查找页搜索 ASIN ${refAsin} ...`);
  const beforeTabs = await chrome.tabs.query({ currentWindow: true });
  const beforeIds = new Set(beforeTabs.map((t) => t.id));

  const searchTab = await chrome.tabs.create({ url: searchUrl, active: makeActive });
  openedTabIds.add(searchTab.id);
  const trackOwned = tab => {
    const targetUrl = tab.pendingUrl || tab.url;
    const isFromSearch = tab.openerTabId === searchTab.id && (isCopyWorkflowUrl(targetUrl) || !tab.url || tab.url === 'about:blank');
    const isNoopenerWorkflow = tab.openerTabId == null && isCopyWorkflowUrl(targetUrl);
    if (!beforeIds.has(tab.id) && (searchTab.windowId == null || tab.windowId === searchTab.windowId) &&
      (isFromSearch || isNoopenerWorkflow)) openedTabIds.add(tab.id);
  };
  if(strictMerchant)chrome.tabs.onCreated?.addListener(trackOwned);
  try {
  await waitForTabReady(searchTab.id);
  if (strictMerchant) await verifyTabSafetyAndMerchant(searchTab.id, null, { requireMerchant: true });

  let copyRes = null;
  for (let attempt = 0; attempt < 15; attempt++) {
    copyRes = await chrome.tabs.sendMessage(searchTab.id, {
      type: 'AMZ_COPY_FROM_ASIN',
      asin: refAsin, strictAsin: strictMerchant
    }).catch(() => null);
    if (copyRes) break;
    await new Promise((r) => setTimeout(r, 700));
  }

  if (!copyRes) {
    throw new Error(`搜索页面脚本未响应 (${refAsin})，请确认紫鸟插件已刷新并重试`);
  }
  if (copyRes.blockedByAuthOrCaptcha) {
    throw new Error(`🚨 检测到 ${copyRes.blockReason}，已紧急暂停队列，请切到亚马逊后台标签页人工处理！`);
  }
  if (!copyRes.ok) {
    throw new Error(copyRes.error || `未能从竞品 ASIN ${refAsin} 触发「复制商品信息」`);
  }

  const searchVariationHints = copyRes?.searchVariationHints || null;
  log(`已点击「复制商品信息」，等待进入六栏建档工作流...`);

  let targetTab = null;
  let unexpectedUrl = '';
  const deadline = Date.now() + 28000;
  while (Date.now() < deadline) {
    const curTabs = await chrome.tabs.query({ currentWindow: true });
    const sameTab = curTabs.find((t) => t.id === searchTab.id);
    for(const child of curTabs)trackOwned(child);
    if (sameTab && isCopyWorkflowUrl(sameTab.url)) {
      targetTab = sameTab;
      break;
    }
    const openedTab = curTabs.find((t) => openedTabIds.has(t.id) && t.id !== searchTab.id && isCopyWorkflowUrl(t.url));
    if (openedTab) {
      openedTabIds.add(openedTab.id);
      const openedUrl = String(openedTab.url || '');
      if (isCopyWorkflowUrl(openedUrl)) {
        targetTab = openedTab;
        if(!strictMerchant)await chrome.tabs.remove(searchTab.id).catch(() => {});
        if (makeActive) {
          await chrome.tabs.update(openedTab.id, { active: true }).catch(() => {});
        }
        break;
      }
      if (openedUrl && !openedUrl.startsWith('about:blank') && !openedUrl.includes('product-search')) {
        unexpectedUrl = openedUrl;
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }

  if (!targetTab) {
    if (copyRes.href && isCopyWorkflowUrl(copyRes.href)) {
      await chrome.tabs.update(searchTab.id, { url: copyRes.href });
      targetTab = searchTab;
    } else {
      throw new Error(
        `点击「复制商品信息」后未能进入新版建档工作流 (/create/)${unexpectedUrl ? `，实际跳转: ${unexpectedUrl}` : ''} (${refAsin})`
      );
    }
  }

  await waitForTabReady(targetTab.id);

  const probeDeadline = Date.now() + 35000;
  while (Date.now() < probeDeadline) {
    const probe = await chrome.tabs.sendMessage(targetTab.id, { type: 'AMZ_PROBE_PAGE' }).catch(() => null);
    if (probe?.blockedByAuthOrCaptcha) {
      throw new Error(`🚨 检测到 ${probe.blockReason}，已紧急暂停队列，请切到亚马逊后台标签页人工处理！`);
    }
    if (probe?.hasWorkflowRoot) {
      await verifyTabSafetyAndMerchant(targetTab.id, probe, { requireMerchant: strictMerchant });
      return { targetTab, openedTabIds, searchVariationHints };
    }
    await new Promise((r) => setTimeout(r, 700));
  }

  if (strictMerchant) throw new Error('未检测到建档工作流');
  await verifyTabSafetyAndMerchant(targetTab.id);
  return { targetTab, openedTabIds, searchVariationHints };
  } finally {
    if(strictMerchant){
      try{for(const child of await chrome.tabs.query({currentWindow:true}))trackOwned(child);}catch{}
      chrome.tabs.onCreated?.removeListener(trackOwned);
    }
  }
}

async function ensureSellerCentralTab(targetUrl) {
  const tabs = await chrome.tabs.query({ currentWindow: true });
  let scTab = tabs.find((t) => String(t.url || '').includes('sellercentral.amazon.com/imaging/'));
  if (!scTab) {
    scTab = await chrome.tabs.create({ url: targetUrl, active: false });
  } else if (targetUrl && !String(scTab.url || '').includes(targetUrl.replace('https://sellercentral.amazon.com', ''))) {
    await chrome.tabs.update(scTab.id, { url: targetUrl });
  }
  await waitForTabReady(scTab.id);
  return scTab;
}

async function verifyTabSafetyAndMerchant(tabId, cachedProbe = null, { requireMerchant = false } = {}) {
  const probe = cachedProbe || (await chrome.tabs.sendMessage(tabId, { type: 'AMZ_PROBE_PAGE' }).catch(() => null));
  if (probe?.blockedByAuthOrCaptcha) {
    throw new Error(`🚨 检测到 ${probe.blockReason}，已紧急暂停队列，请切到亚马逊后台标签页人工处理！`);
  }
  const storedLock = await chrome.storage.local.get(['lockedStoreToken', 'lockedMerchantName']);
  const lockedToken = String(storedLock?.lockedStoreToken || '').trim();
  if (lockedToken && manifestData?.store?.storeToken && manifestData.store.storeToken !== lockedToken) {
    throw new Error('🚨【防串店硬锁拦截】当前任务队列店铺与本紫鸟锁定店铺不一致，已禁止执行！');
  }
  const hint = String(manifestData?.store?.merchantNameHint || '').trim();
  const actual = String(probe?.merchantName || '').trim();
  if (requireMerchant && (!probe || !lockedToken || lockedToken !== manifestData?.store?.storeToken)) throw new Error('无法核实当前卖家与本店绑定');
  if (hint && actual && !actual.toLowerCase().includes(hint.toLowerCase())) {
    throw new Error(`🚨【防串店硬锁拦截】当前窗口卖家名 "${actual}" 与绑定店铺校验词 "${hint}" 不一致，已禁止执行！`);
  }
  const lockedMerchant = String(storedLock?.lockedMerchantName || '').trim();
  if (lockedMerchant && actual && actual.toLowerCase() !== lockedMerchant.toLowerCase()) {
    throw new Error(`🚨【防串店硬锁拦截】当前窗口卖家名 "${actual}" 与本紫鸟锁定卖家 "${lockedMerchant}" 不一致，已禁止执行！`);
  }
  if (actual && !lockedMerchant) {
    await chrome.storage.local.set({ lockedMerchantName: actual }).catch(() => {});
  }
}

function collectClientEnvSnapshot() {
  let extVer = '1.2.0';
  try { extVer = chrome.runtime.getManifest?.().version || '1.2.0'; } catch {}
  const ua = String(navigator.userAgent || '');
  const chromeMatch = ua.match(/Chrome\/([\d.]+)/);
  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection || null;
  return {
    extensionVersion: extVer,
    chromeVersion: chromeMatch ? chromeMatch[1] : '',
    platform: navigator.platform || '',
    cpuCores: Number(navigator.hardwareConcurrency || 0),
    ramGb: Number(navigator.deviceMemory || 0),
    screen: typeof screen !== 'undefined' ? `${screen.width}x${screen.height}@${window.devicePixelRatio || 1}x` : '',
    netType: conn?.effectiveType || '',
    downlinkMbps: Number(conn?.downlink || 0),
    rttMs: Number(conn?.rtt || 0)
  };
}

let lastDiagnosticReportText = '';

function summarizeLocalFailureCategory(rec) {
  const txt = [rec.errorMessage, ...(rec.warnings || []), ...(rec.tabResults?.remainingFieldErrors || []), ...(rec.tabResults?.selfHeal?.remainingErrorTabs || [])]
    .filter(Boolean).join(' | ');
  if (/登录|二步验证|CAPTCHA|sign[-\s]?in/i.test(txt)) {
    return { label: '🔐 登录失效 / 验证码拦截', hint: '请在紫鸟窗口人工完成登录或验证码后重试' };
  }
  if (/防串店|卖家名.*不一致/i.test(txt)) {
    return { label: '🛡️ 防串店校验拦截', hint: '请核对打开的紫鸟店铺是否与绑定队列一致' };
  }
  if (/未找到竞品\s*ASIN|复制商品信息.*禁用/i.test(txt)) {
    return { label: '📋 竞品 ASIN 不可复制或未找到', hint: '请检查是否为具体子体 ASIN，或改走预设类目' };
  }
  if (rec.tabResults?.wasHiddenDuringRun && (!rec.success || /未推进|超时|个错误|errors?/i.test(txt))) {
    return { label: '🪟 窗口被最小化或切页休眠', hint: '执行期间请勿点右上角最小化，可缩小窗口用其他软件盖住' };
  }
  if (/超时|timeout|Receiving end|Could not establish|抽屉未推进|未检测到新版/i.test(txt)) {
    return { label: '🌐 代理网络延迟 / 页面超时', hint: '代理较慢或卡片响应超时，建议压缩实拍图或更换流畅节点后重跑' };
  }
  if (/上传失败|Issue\s*detected|主图合规/i.test(txt)) {
    return { label: '🖼 图片上传异常 / 主图检测告警', hint: '请检查本地实拍图格式/大小与类目一致性' };
  }
  if (!rec.success || (rec.tabResults?.selfHeal?.remainingErrorTabs?.length) || rec.errorMessage) {
    return { label: '📝 表单必填项 / 变体校验报错', hint: '请核对下方具体报错字段、缺填必填项或变体行数' };
  }
  return { label: '✅ 6/6 执行通过', hint: '全部栏目绿灯就绪，可直接正式批量跑或等待自动传图' };
}

function renderLastRunDiagnosticCard(rec, task = null, { persist = true } = {}) {
  const card = document.getElementById('lastRunDiagCard');
  const body = document.getElementById('lastRunDiagBody');
  const copyBtn = document.getElementById('copyLastDiagBtn');
  if (!card || !body || !rec) return;

  card.classList.remove('hidden');
  if (copyBtn) copyBtn.disabled = false;
  const cat = summarizeLocalFailureCategory(rec);
  const env = rec.clientEnv || collectClientEnvSnapshot();
  const fieldErrs = rec.tabResults?.remainingFieldErrors || [];
  const errTabs = rec.tabResults?.selfHeal?.remainingErrorTabs || [];
  const durSec = rec.durationMs ? `${(rec.durationMs / 1000).toFixed(1)}s` : '—';
  const hiddenTag = rec.tabResults?.wasHiddenDuringRun ? '<span class="pill-warn">⚠ 期间窗口曾最小化/切页</span>' : '<span class="pill-ok">窗口保持激活</span>';
  const envLine = `Chrome ${env.chromeVersion || '-'} | ${env.cpuCores || '-'}核/${env.ramGb || '-'}GB | 屏幕 ${env.screen || '-'} | 网络 ${env.netType || '-'}${env.rttMs ? ` (${env.rttMs}ms)` : ''}`;
  const isErr = !rec.success || errTabs.length > 0 || Boolean(rec.errorMessage);

  body.innerHTML = `
    <div class="status-banner ${isErr ? 'err' : 'ok'}" style="margin-top:0;">
      [${rec.dryRun ? '演练' : '正式'}] 任务 #${rec.taskId || '-'} ${task?.styleNo ? `(${escHtml(task.styleNo)})` : ''} · ${escHtml(cat.label)} · 耗时 ${durSec}
    </div>
    <div style="margin-top:8px;font-size:13px;line-height:1.65;color:#334155;">
      <div><strong>排查建议：</strong>${escHtml(cat.hint)}</div>
      ${rec.errorMessage ? `<div><strong>错误详情：</strong><span style="color:#b91c1c;">${escHtml(rec.errorMessage)}</span></div>` : ''}
      ${errTabs.length ? `<div><strong>红标栏目：</strong>${escHtml(errTabs.join(' | '))}</div>` : ''}
      ${fieldErrs.length ? `<div><strong>报错字段：</strong><code>${escHtml(fieldErrs.join(' ； '))}</code></div>` : ''}
      <div style="margin-top:4px;display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
        ${hiddenTag}
        <span style="font-size:12px;color:#64748b;">运行环境：${escHtml(envLine)}</span>
      </div>
    </div>
  `;

  lastDiagnosticReportText = [
    `【紫鸟AMZ自动上架诊断报告】`,
    `时间: ${rec.timestamp || new Date().toISOString()}`,
    `店铺: ${manifestData?.store?.storeName || '-'} (${manifestData?.store?.storeToken || '-'})`,
    `任务: #${rec.taskId || '-'} ${task?.styleNo || ''} | 模式: ${rec.dryRun ? '演练(DRY_RUN)' : (rec.stage || 'BUILD')} | 耗时: ${durSec}`,
    `归类: ${cat.label}`,
    `建议: ${cat.hint}`,
    `窗口状态: ${rec.tabResults?.wasHiddenDuringRun ? '运行期间曾被最小化或切页' : '保持可见'}`,
    `环境: ${envLine}`,
    rec.pageUrl ? `页面: ${rec.pageUrl}` : '',
    errTabs.length ? `红标栏目: ${errTabs.join(' | ')}` : '',
    fieldErrs.length ? `报错字段:\n  - ${fieldErrs.join('\n  - ')}` : '',
    rec.errorMessage ? `异常信息: ${rec.errorMessage}` : '',
    (rec.warnings || []).length ? `告警日志:\n  - ${rec.warnings.join('\n  - ')}` : ''
  ].filter(Boolean).join('\n');

  if (persist) {
    chrome.storage.local.set({
      lastRunDiagnostic: {
        rec,
        taskSummary: task ? { id: task.id, styleNo: task.styleNo, parentSku: task.parentSku } : null
      }
    }).catch(() => {});
  }
}

function renderIdleDiagnosticEnvPreview() {
  const body = document.getElementById('lastRunDiagBody');
  const copyBtn = document.getElementById('copyLastDiagBtn');
  if (!body) return;
  const env = collectClientEnvSnapshot();
  const envLine = `Chrome ${env.chromeVersion || '-'} | ${env.platform || '-'} | ${env.cpuCores || '-'}核 / ${env.ramGb || '-'}GB | 屏幕 ${env.screen || '-'} | 网络 ${env.netType || '-'}${env.rttMs ? ` (RTT ${env.rttMs}ms)` : ''}`;
  body.innerHTML = `
    <div style="padding:10px 12px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;line-height:1.6;">
      <div>尚未在本窗口执行演练或正式上架 —— <strong>运行一次后，这里会自动归类错误原因、报错红框字段、是否最小化及耗时</strong>，并同步回传总控台 Tab ③ / Tab ④。</div>
      <div style="margin-top:4px;font-size:12px;color:#475569;"><strong>当前本机与网络快照：</strong>${escHtml(envLine)}</div>
    </div>
  `;
  if (copyBtn) copyBtn.disabled = true;
}

async function sleepInterruptible(sec) {
  for (let i = 0; i < sec * 2; i++) {
    if (!isRunning) return false;
    await new Promise((r) => setTimeout(r, 500));
  }
  return isRunning;
}

// ========== 两段式主执行循环 ==========
async function runPipeline(startFromStage2 = false) {
  if (!manifestData) {
    alert('请先点击「📂 选择并绑定本店本地同步目录」');
    return;
  }
  if (isRunning || isScanningSchema) return;
  isRunning = true;

  let scTab = null;
  let stage1StartedAt = 0;
  let currentDryRun = true;
  let notifiedForCurrentError = false;
  let stage1OkCount = 0;
  let stage1ErrCount = 0;
  let stage2OkCount = 0;
  let dryOkCount = 0;
  let dryErrCount = 0;
  let lastDryTabId = null;
  try {
    await loadStoreManifest();
    const dryRunOnly = document.getElementById('dryRunCb').checked;
    const dryRunAll = dryRunOnly && Boolean(document.getElementById('dryRunAllCb')?.checked);
    currentDryRun = dryRunOnly;
    const saveAsDraft = Boolean(document.getElementById('saveDraftCb')?.checked);

    if (!startFromStage2) {
      let s1List = getOrderedStage1Tasks(getStage1Tasks());
      if (!s1List.length) {
        if (dryRunOnly) {
          log('ℹ 当前没有「待建变体矩阵 (QUEUED_BUILD)」任务可演练，请先在总控台 Tab ③ 下发紫鸟队列并点刷新');
          setRunOutcomeBanner('idle', '当前无待建任务可演练', '请先在总控台 Tab ③ 下发队列后点「↻ 刷新读取最新队列」', { persist: false });
          updateExtensionStatusIndicator('idle');
          isRunning = false;
          return;
        }
        log('ℹ 当前没有「待建变体矩阵 (QUEUED_BUILD)」任务，若刚改过任务请先在总控台点下发紫鸟队列并刷新');
      } else {
        if (dryRunOnly && !dryRunAll) {
          s1List = s1List.slice(0, 1);
        }
        log(
          `▶ 开始第一棒（2026 六栏父子变体自动填表），共 ${s1List.length} 款` +
          (dryRunOnly
            ? (dryRunAll ? ' [演练连跑全部待建款·保留每款页签·绝不点提交]' : ` [单款演练目标: #${s1List[0].id} ${s1List[0].styleNo}]`)
            : '')
        );
      }

      for (let i = 0; i < s1List.length; i++) {
        if (!isRunning) break;
        const task = s1List[i];
        activeStage1Task = task;
        stage1StartedAt = Date.now();
        setTaskOutcome(task.id, {
          state: 'running',
          label: '🔄 执行中...',
          detail: `${dryRunOnly ? '演练' : '正式'}建档进行中`,
          updatedAt: new Date().toISOString()
        });
        setRunOutcomeBanner(
          'running',
          `⏳ 正在执行${dryRunOnly ? '演练' : '建档'}：#${task.id} ${task.styleNo}（第 ${i + 1}/${s1List.length} 款）`,
          dryRunAll ? '演练连跑模式：每款填完后将保留独立页签，全部结束后统一汇总提醒' : '请保持当前紫鸟窗口未最小化（可缩小窗口用其他软件盖住）',
          { persist: false }
        );
        updateExtensionStatusIndicator('running', `#${task.id} ${task.styleNo}`);

        let res = null;
        let scTabForRun = null;
        let clientEnv = collectClientEnvSnapshot();
        try {
          const refAsin = String(task.attributes?.referenceAsin || '').trim();
          log(
            refAsin
              ? `正在通过竞品 ASIN [${refAsin}] 复制商品信息 (${i + 1}/${s1List.length}): 款号 ${task.styleNo}`
              : `正在打开预选类目工作流 (${i + 1}/${s1List.length}): 款号 ${task.styleNo} | ${task.attributes?.productType}/${task.attributes?.itemType}`
          );

          scTabForRun = await openListingTabForTask(task, dryRunOnly || i === 0);
          scTab = scTabForRun;
          stage1StartedAt = Date.now();
          clientEnv = collectClientEnvSnapshot();
          const colorGroupsMeta = (task.colorGroups || []).map((cg) => ({
            cnColor: cg.cnColor,
            imageGroupKey: cg.imageGroupKey,
            enColor: cg.enColor,
            slotCount: (cg.slots || []).length
          }));

          log(`正在填写 6 大栏目: 款号 ${task.styleNo} | 父SKU ${task.parentSku} (${task.variants.length} 个子体)...`);
          res = await sendTabMessageWithRetry(scTabForRun.id, {
            type: 'AMZ_RUN_STAGE1_BUILD',
            task,
            selectors: manifestData.selectors,
            dryRunOnly,
            saveAsDraft,
            colorGroups: colorGroupsMeta
          });
        } catch (taskErr) {
          const errText = String(taskErr?.message || taskErr || '未知异常');
          const isSecurityAbort = /安全验证|验证码|CAPTCHA|登录|防串店|卖家名.*不一致/i.test(errText);
          if (!(dryRunOnly && dryRunAll && s1List.length > 1) || isSecurityAbort || notifiedForCurrentError) {
            throw taskErr;
          }
          dryErrCount++;
          const failRec = {
            stage: 'DRY_RUN',
            dryRun: true,
            taskId: task.id,
            success: false,
            errorMessage: errText,
            warnings: [],
            tabResults: {},
            durationMs: Date.now() - stage1StartedAt,
            clientEnv,
            pageUrl: scTabForRun?.url || '',
            timestamp: new Date().toISOString()
          };
          await writeReceiptJson(`dryrun_${task.id}_${Date.now()}.json`, failRec).catch(() => {});
          renderLastRunDiagnosticCard(failRec, task);
          setTaskOutcome(task.id, {
            state: 'err',
            label: '❌ 演练报错',
            detail: errText,
            updatedAt: new Date().toISOString()
          });
          log(`⚠ 第 ${i + 1}/${s1List.length} 款 (#${task.id} ${task.styleNo}) 演练异常，已记错并继续下一款：${errText}`);
          playResultChime(false);
          activeStage1Task = null;
          if (i < s1List.length - 1 && isRunning) {
            setRunOutcomeBanner(
              'err',
              `⚠ 第 ${i + 1}/${s1List.length} 款演练异常：#${task.id} ${task.styleNo}`,
              `3 秒后继续演练第 ${i + 2} 款...`,
              { persist: false }
            );
            await sleepInterruptible(3);
          }
          continue;
        }

        const runDurationMs = res?.tabResults?.durationMs || (Date.now() - stage1StartedAt);
        const pageUrl = res?.tabResults?.pageUrl || scTabForRun?.url || '';
        if (dryRunOnly && scTabForRun?.id) {
          lastDryTabId = scTabForRun.id;
        }

        if (res?.blockedByAuthOrCaptcha) {
          const authRec = {
            stage: dryRunOnly ? 'DRY_RUN' : 'BUILD',
            dryRun: dryRunOnly,
            taskId: task.id,
            success: false,
            errorMessage: res.blockReason || '检测到登录或安全验证码',
            warnings: res?.warnings || [],
            tabResults: res?.tabResults || {},
            durationMs: runDurationMs,
            clientEnv,
            pageUrl,
            timestamp: new Date().toISOString()
          };
          await writeReceiptJson(`${dryRunOnly ? 'dryrun' : 'build'}_${task.id}_${Date.now()}.json`, authRec);
          renderLastRunDiagnosticCard(authRec, task);
          setTaskOutcome(task.id, {
            state: 'err',
            label: '❌ 验证码/登录中断',
            detail: res.blockReason || '检测到安全验证拦截',
            updatedAt: new Date().toISOString()
          });
          notifyTaskResult({
            ok: false,
            bannerTitle: `❌ 任务暂停：#${task.id} ${task.styleNo} 触发安全验证`,
            bannerSub: res.blockReason || '请切到亚马逊后台完成登录或验证码后重试',
            notifTitle: `❌ 需人工处理 · ${manifestData?.store?.storeName || ''}`,
            notifMessage: `#${task.id} ${task.styleNo}：${res.blockReason || '检测到登录或验证码，已自动暂停'}`,
            tabTitleShort: `#${task.id} 需处理`,
            focusTabId: scTabForRun.id
          });
          notifiedForCurrentError = true;
          throw new Error(`🚨 ${res.blockReason}（已立即停止保护现场）`);
        }

        if (dryRunOnly) {
          const dryRec = {
            stage: 'DRY_RUN',
            dryRun: true,
            taskId: task.id,
            success: Boolean(res?.ok),
            tabResults: res?.tabResults || {},
            warnings: res?.warnings || [],
            errorMessage: res?.error || '',
            durationMs: runDurationMs,
            clientEnv,
            pageUrl,
            timestamp: new Date().toISOString()
          };
          await writeReceiptJson(`dryrun_${task.id}_${Date.now()}.json`, dryRec);
          renderLastRunDiagnosticCard(dryRec, task);
          const heal = res?.tabResults?.selfHeal;
          const errTabs = heal?.remainingErrorTabs || [];
          const isDryOk = Boolean(res?.ok) && errTabs.length === 0 && !res?.error;
          const durSec = (runDurationMs / 1000).toFixed(1);
          const cat = summarizeLocalFailureCategory(dryRec);
          if (isDryOk) dryOkCount++;
          else dryErrCount++;

          setTaskOutcome(task.id, {
            state: isDryOk ? 'ok' : 'err',
            label: isDryOk ? `✅ 演练成功 (${durSec}s)` : '❌ 演练有报错',
            detail: isDryOk ? '6/6 全部绿灯就绪' : (errTabs.join(' | ') || dryRec.errorMessage || cat.label),
            updatedAt: new Date().toISOString()
          });

          if (heal) {
            if (!heal.roundsAttempted && !(heal.remainingErrorTabs?.length)) {
              log(`🎉 [#${task.id} ${task.styleNo}] 六栏终检结果：6/6 全部绿灯「准备就绪」，无需补填！`);
            } else if (heal.roundsAttempted > 0 && !(heal.remainingErrorTabs?.length)) {
              log(`🔧 [#${task.id} ${task.styleNo}] 终检自愈成功（复检 ${heal.roundsAttempted} 轮，已自动补填 [${heal.repairedTabs.join(', ')}]），现已 6/6 全绿就绪！`);
            } else if (heal.remainingErrorTabs?.length) {
              log(`⚠ [#${task.id} ${task.styleNo}] 终检补填 ${heal.roundsAttempted} 轮后仍余红标栏目：[${heal.remainingErrorTabs.join(' | ')}]，已停在该栏目方便直接核对`);
            }
          }
          if (res?.tabResults) {
            log(`📋 [#${task.id} ${task.styleNo}] 六栏填表回执: ${JSON.stringify(res.tabResults)}`);
          }
          if (res?.warnings?.length) {
            log(`⚠ [#${task.id} ${task.styleNo}] 字段提醒: ${res.warnings.join(' | ')}`);
          }

          if (!dryRunAll || s1List.length === 1) {
            notifyTaskResult({
              ok: isDryOk,
              bannerTitle: isDryOk
                ? `✅ 演练成功！#${task.id} ${task.styleNo} · 6/6 全绿就绪（耗时 ${durSec}s）`
                : `❌ 演练未通过：#${task.id} ${task.styleNo} · ${cat.label}`,
              bannerSub: isDryOk
                ? '已停留在亚马逊后台页签供逐栏核对（绝未点提交）；可直接取消「仅演练」正式批量跑'
                : (errTabs.length ? `残余红标栏目：${errTabs.join(' | ')}` : (dryRec.errorMessage || cat.hint)),
              notifTitle: isDryOk
                ? `✅ 演练成功 · ${manifestData?.store?.storeName || ''}`
                : `❌ 演练失败 · ${manifestData?.store?.storeName || ''}`,
              notifMessage: isDryOk
                ? `#${task.id} ${task.styleNo} 六栏 6/6 全绿就绪（耗时 ${durSec}s），点此切回查看`
                : `#${task.id} ${task.styleNo}：${errTabs.join(' | ') || dryRec.errorMessage || cat.label}`,
              tabTitleShort: `#${task.id} ${task.styleNo}`,
              focusTabId: scTabForRun.id
            });
            await chrome.tabs.update(scTabForRun.id, { active: true }).catch(() => {});
            log('✅ 演练填表完毕！已停留在亚马逊后台页签供逐栏核对（绝未点击提交，也未跳转图片管理器）');
            isRunning = false;
            return;
          }

          log(`✅ 第 ${i + 1}/${s1List.length} 款 (#${task.id} ${task.styleNo}) 演练完成，已保留独立后台页签（未关闭、未提交）`);
          activeStage1Task = null;
          if (i < s1List.length - 1 && isRunning) {
            setRunOutcomeBanner(
              isDryOk ? 'running' : 'err',
              `${isDryOk ? '✅' : '❌'} 第 ${i + 1}/${s1List.length} 款演练${isDryOk ? '通过' : '有报错'}：#${task.id} ${task.styleNo}（${durSec}s）`,
              `已保留该后台页签供核对，3 秒后自动继续演练第 ${i + 2}/${s1List.length} 款...`,
              { persist: false }
            );
            if (!isDryOk) playResultChime(false);
            await sleepInterruptible(3);
          }
          continue;
        }

        const buildRec = {
          stage: 'BUILD',
          taskId: task.id,
          success: Boolean(res?.ok),
          errorMessage: res?.error || '',
          warnings: res?.warnings || [],
          tabResults: res?.tabResults || {},
          durationMs: runDurationMs,
          clientEnv,
          pageUrl,
          timestamp: new Date().toISOString()
        };
        await writeReceiptJson(`build_${task.id}_${Date.now()}.json`, buildRec);
        renderLastRunDiagnosticCard(buildRec, task);
        const buildErrTabs = res?.tabResults?.selfHeal?.remainingErrorTabs || [];
        const isBuildOk = Boolean(res?.ok) && buildErrTabs.length === 0 && !res?.error;
        const buildDurSec = (runDurationMs / 1000).toFixed(1);
        const buildCat = summarizeLocalFailureCategory(buildRec);

        if (isBuildOk) {
          stage1OkCount++;
          builtTaskIdsLocal.add(task.id);
          task.builtAt = new Date().toISOString();
          setTaskOutcome(task.id, {
            state: 'ok',
            label: `✅ 建档成功 (${buildDurSec}s)`,
            detail: '第一棒建档完成，待进第二棒配图',
            updatedAt: new Date().toISOString()
          });
          setRunOutcomeBanner(
            'ok',
            `✅ 第一棒建档成功：#${task.id} ${task.styleNo}（${i + 1}/${s1List.length}，耗时 ${buildDurSec}s）`,
            '回执已写回总控台，继续处理后续任务'
          );
          updateExtensionStatusIndicator('ok', `#${task.id} ${task.styleNo}`);
          log(`✓ 款号 ${task.styleNo} 第一棒建档成功！回执已写回本地总控台`);
          // 正式批量上架完成后延迟关闭已完成标签页，防止低配置电脑跑千款时内存泄漏
          await new Promise((r) => setTimeout(r, 1500));
          await chrome.tabs.remove(scTabForRun.id).catch(() => {});
        } else {
          stage1ErrCount++;
          setTaskOutcome(task.id, {
            state: 'err',
            label: '❌ 建档报错跳过',
            detail: buildRec.errorMessage || buildErrTabs.join(' | ') || buildCat.label,
            updatedAt: new Date().toISOString()
          });
          notifyTaskResult({
            ok: false,
            bannerTitle: `❌ 任务报错跳过：#${task.id} ${task.styleNo} · ${buildCat.label}`,
            bannerSub: buildRec.errorMessage || buildErrTabs.join(' | ') || buildCat.hint,
            notifTitle: `❌ 建档失败 · ${manifestData?.store?.storeName || ''}`,
            notifMessage: `#${task.id} ${task.styleNo}：${buildRec.errorMessage || buildErrTabs.join(' | ') || buildCat.label}`,
            tabTitleShort: `#${task.id} 失败`
          });
          log(`⚠ 款号 ${task.styleNo} 单款表单报错已自动记错跳过: ${res?.error || '未知校验错误'}`);
        }
        activeStage1Task = null;
        refreshCounters();

        if (i < s1List.length - 1 && isRunning) {
          const minS = manifestData.pacing?.minTaskIntervalSec || 25;
          const maxS = Math.max(minS, manifestData.pacing?.maxTaskIntervalSec || 65);
          const rest = minS + Math.floor(Math.random() * (maxS - minS + 1));
          log(`拟人随机间隔休息 ${rest} 秒...`);
          await sleepInterruptible(rest);
        }
      }

      if (dryRunOnly) {
        if (!isRunning) {
          setRunOutcomeBanner(
            'idle',
            `⏸ 演练连跑已暂停（已完成 ${dryOkCount + dryErrCount}/${s1List.length} 款：通过 ${dryOkCount}、报错 ${dryErrCount}）`,
            '点击「▶ 启动两段式全流程自动上架」可重新演练或正式执行',
            { persist: false }
          );
          updateExtensionStatusIndicator('idle');
          log('⏸ 演练连跑已暂停');
          return;
        }
        const allDryOk = dryErrCount === 0;
        notifyTaskResult({
          ok: allDryOk,
          bannerTitle: allDryOk
            ? `✅ 演练连跑全部通过！（共 ${dryOkCount}/${s1List.length} 款 6/6 全绿）`
            : `❌ 演练连跑结束：通过 ${dryOkCount} 款，有报错 ${dryErrCount} 款（共 ${s1List.length} 款）`,
          bannerSub: '每款均已保留独立亚马逊后台页签供逐一核对（绝未点提交），详细报错原因已同步总控台 Tab ③ / Tab ④',
          notifTitle: `${allDryOk ? '✅ 演练连跑全部通过' : `❌ 演练连跑完成（${dryErrCount}款有报错）`} · ${manifestData?.store?.storeName || ''}`,
          notifMessage: `共演练 ${s1List.length} 款：通过 ${dryOkCount} 款，报错 ${dryErrCount} 款，已全部保留页签供核对`,
          tabTitleShort: allDryOk ? `演练${dryOkCount}款全绿` : `演练${dryErrCount}款报错`,
          focusTabId: lastDryTabId
        });
        if (lastDryTabId) {
          await chrome.tabs.update(lastDryTabId, { active: true }).catch(() => {});
        }
        log(`🎉 演练连跑全部结束！共演练 ${s1List.length} 款（通过 ${dryOkCount} 款，报错 ${dryErrCount} 款），全部独立后台页签均已保留且未点提交！`);
        isRunning = false;
        return;
      }
    }

    if (!isRunning) {
      setRunOutcomeBanner('idle', '⏸ 队列已手动暂停', '点击上方「▶ 启动两段式全流程自动上架」可随时继续执行剩余任务', { persist: false });
      updateExtensionStatusIndicator('idle');
      log('⏸ 队列已暂停');
      return;
    }

    // 第二棒：集中进 Image Manager 按颜色传已剥离 EXIF 的本地图片流
    await loadStoreManifest().catch(() => {});
    const s2List = getStage2Tasks();
    if (!s2List.length) {
      const totalHandled = stage1OkCount + stage1ErrCount;
      const allOk = stage1ErrCount === 0;
      notifyTaskResult({
        ok: allOk,
        bannerTitle: totalHandled > 0
          ? (allOk ? `✅ 本店队列全部执行成功（共 ${stage1OkCount} 款）！` : `⚠ 本店队列已跑完（成功 ${stage1OkCount} 款，失败跳过 ${stage1ErrCount} 款）`)
          : '✅ 本店当前队列已全部处理完毕',
        bannerSub: '详情已自动回传本地总控台 Tab ③ / Tab ④',
        notifTitle: `${allOk ? '✅ 队列全部完成' : `⚠ 队列完成（${stage1ErrCount}款失败）`} · ${manifestData?.store?.storeName || ''}`,
        notifMessage: totalHandled > 0 ? `成功 ${stage1OkCount} 款，失败跳过 ${stage1ErrCount} 款` : '当前队列已全部处理完毕',
        tabTitleShort: allOk ? '全部完成' : `${stage1ErrCount}款失败`
      });
      log('🎉 本店当前队列已全部处理完毕！');
      isRunning = false;
      return;
    }

    const waitBuf = Number(manifestData.pacing?.imageWaitBufferSec || 0);
    if (!dryRunOnly && waitBuf > 0 && builtTaskIdsLocal.size > 0) {
      log(`等待亚马逊后台生成子体索引缓冲 ${Math.min(waitBuf, 60)} 秒...`);
      await sleepInterruptible(Math.min(waitBuf, 60));
    }

    log(`▶ 开始第二棒（Image Manager 按颜色集中配图与回抓 ASIN），共 ${s2List.length} 款`);
    for (const task of s2List) {
      if (!isRunning) break;
      setRunOutcomeBanner(
        'running',
        `⏳ 第二棒配图中：#${task.id} ${task.styleNo}（${stage2OkCount + 1}/${s2List.length}）`,
        '正在向 Image Manager 上传去 EXIF 实拍图并回抓 ASIN',
        { persist: false }
      );
      updateExtensionStatusIndicator('running', `配图 #${task.id}`);
      const scTab = await ensureSellerCentralTab(IMAGE_MANAGER_URL);
      await verifyTabSafetyAndMerchant(scTab.id);

      const hydratedGroups = await hydrateTaskColorGroups(task);
      log(`正在为款号 ${task.styleNo} 注入 ${hydratedGroups.length} 个颜色组的本地去 EXIF 图片流...`);
      const upRes = await sendTabMessageWithRetry(scTab.id, {
        type: 'AMZ_RUN_STAGE2_IMAGES',
        parentSku: task.parentSku,
        colorGroups: hydratedGroups,
        dryRunOnly
      });

      if (upRes?.blockedByAuthOrCaptcha) {
        notifyTaskResult({
          ok: false,
          bannerTitle: `❌ 配图阶段暂停：#${task.id} ${task.styleNo} 触发安全验证`,
          bannerSub: upRes.blockReason || '请切到亚马逊后台完成登录或验证码',
          notifTitle: `❌ 配图需人工处理 · ${manifestData?.store?.storeName || ''}`,
          notifMessage: `#${task.id} ${task.styleNo}：${upRes.blockReason}`,
          tabTitleShort: '配图需处理',
          focusTabId: scTab.id
        });
        notifiedForCurrentError = true;
        throw new Error(`🚨 ${upRes.blockReason}`);
      }

      stage2OkCount++;
      completedTaskIdsLocal.add(task.id);
      await writeReceiptJson(`complete_${task.id}_${Date.now()}.json`, {
        stage: 'COMPLETE',
        taskId: task.id,
        parentAsin: upRes?.parentAsin || '',
        childAsins: upRes?.childAsins || {}
      });
      setTaskOutcome(task.id, {
        state: 'ok',
        label: '✅ 已上架完结',
        detail: upRes?.parentAsin ? `ASIN: ${upRes.parentAsin}` : '配图已完成',
        updatedAt: new Date().toISOString()
      });
      refreshCounters();
      log(`✅ 款号 ${task.styleNo} 配图完成${upRes?.parentAsin ? `，捕获 ASIN: ${upRes.parentAsin}` : ''}`);
      await sleepInterruptible(6);
    }

    const allFinalOk = stage1ErrCount === 0;
    notifyTaskResult({
      ok: allFinalOk,
      bannerTitle: allFinalOk
        ? `✅ 本店两段式上架与配图已 100% 全部成功（共 ${stage2OkCount} 款完结）！`
        : `⚠ 本店队列已跑完（完结 ${stage2OkCount} 款，第一棒失败跳过 ${stage1ErrCount} 款）`,
      bannerSub: '已将全部成功/失败回执与 ASIN 同步写回本地总控台',
      notifTitle: `${allFinalOk ? '✅ 上架全部成功' : `⚠ 队列结束（${stage1ErrCount}款失败）`} · ${manifestData?.store?.storeName || ''}`,
      notifMessage: `完结配图 ${stage2OkCount} 款${stage1ErrCount ? `，失败跳过 ${stage1ErrCount} 款` : '，0 失败'}`,
      tabTitleShort: allFinalOk ? '全部成功' : `${stage1ErrCount}款失败`
    });
    log('🎉 本店两段式上架与配图队列已 100% 执行完毕！');
  } catch (err) {
    if (activeStage1Task) {
      const errRec = {
        stage: currentDryRun ? 'DRY_RUN' : 'BUILD',
        dryRun: currentDryRun,
        taskId: activeStage1Task.id,
        success: false,
        errorMessage: String(err?.message || err || '未知中断异常'),
        warnings: [],
        tabResults: {},
        durationMs: stage1StartedAt ? (Date.now() - stage1StartedAt) : 0,
        clientEnv: collectClientEnvSnapshot(),
        pageUrl: scTab?.url || '',
        timestamp: new Date().toISOString()
      };
      await writeReceiptJson(`${currentDryRun ? 'dryrun' : 'build'}_${activeStage1Task.id}_${Date.now()}.json`, errRec).catch(() => {});
      renderLastRunDiagnosticCard(errRec, activeStage1Task);
      setTaskOutcome(activeStage1Task.id, {
        state: 'err',
        label: '❌ 中断失败',
        detail: String(err?.message || err || '未知中断'),
        updatedAt: new Date().toISOString()
      });
    }
    if (!notifiedForCurrentError) {
      notifyTaskResult({
        ok: false,
        bannerTitle: `❌ 执行中断失败${activeStage1Task ? `：#${activeStage1Task.id} ${activeStage1Task.styleNo}` : ''}`,
        bannerSub: String(err?.message || err || '未知错误'),
        notifTitle: `❌ 执行失败 · ${manifestData?.store?.storeName || ''}`,
        notifMessage: `${activeStage1Task ? `#${activeStage1Task.id} ${activeStage1Task.styleNo}：` : ''}${String(err?.message || err)}`,
        tabTitleShort: '执行失败'
      });
    }
    setBanner(err.message, 'err');
    log(`❌ 中断暂停: ${err.message}`);
  } finally {
    activeStage1Task = null;
    isRunning = false;
  }
}

// ========== 事件绑定 ==========
document.getElementById('pickDirBtn').addEventListener('click', async () => {
  if(isRunning || isScanningSchema) return alert('当前正在执行任务或采集，请稍后再切换目录');
  const prevHandle = dirHandle;
  const prevFallback = fallbackFilesMap;
  try {
    if (typeof window.showDirectoryPicker === 'function') {
      const pickedHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
      dirHandle = pickedHandle;
      fallbackFilesMap = null;
      await loadStoreManifest({ isUserBind: true });
      await saveDirHandleToIdb(dirHandle).catch(() => {});
    } else {
      document.getElementById('fallbackDirInput').click();
    }
  } catch (err) {
    dirHandle = prevHandle;
    fallbackFilesMap = prevFallback;
    if (err.name !== 'AbortError') {
      setBanner(`绑定目录被拦截或失败: ${err.message}`, 'err');
    }
  }
});

document.getElementById('fallbackDirInput').addEventListener('change', async (e) => {
  const files = [...(e.target.files || [])];
  if (!files.length) return;
  const prevHandle = dirHandle;
  const prevFallback = fallbackFilesMap;
  const nextMap = new Map();
  for (const f of files) {
    const rel = String(f.webkitRelativePath || f.name).replace(/^[^/\\]+[/\\]/, '').replace(/\\/g, '/');
    nextMap.set(rel, f);
  }
  fallbackFilesMap = nextMap;
  dirHandle = null;
  try {
    await loadStoreManifest({ isUserBind: true });
  } catch (err) {
    dirHandle = prevHandle;
    fallbackFilesMap = prevFallback;
    setBanner(`绑定目录被拦截或失败: ${err.message}`, 'err');
  }
});

document.getElementById('unlockStoreLockBtn')?.addEventListener('click', async () => {
  if(isRunning || isScanningSchema) return alert('当前正在执行任务或采集，不能解除店铺绑定');
  const stored = await chrome.storage.local.get(['lockedStoreName', 'boundStoreName']);
  const lockedName = String(stored?.lockedStoreName || stored?.boundStoreName || '').trim();
  if (!lockedName) {
    syncUnlockButtonVisibility('');
    return;
  }
  const typed = window.prompt(
    `⚠️ 危险操作：解除当前紫鸟窗口对店铺【${lockedName}】的防串店锁定。\n\n请准确输入当前锁定店铺名「${lockedName}」以确认解锁：`
  );
  if (typed === null) return;
  if (typed.trim() !== lockedName) {
    setBanner(`解锁失败：输入的店铺名 "${typed.trim()}" 与当前锁定店铺「${lockedName}」不一致！`, 'err');
    return;
  }
  await chrome.storage.local.remove([
    'lockedStoreToken',
    'lockedStoreName',
    'boundStoreName',
    'storeToken',
    'lockedMerchantName'
  ]);
  await clearDirHandleFromIdb();
  dirHandle = null;
  fallbackFilesMap = null;
  manifestData = null;
  syncUnlockButtonVisibility('');
  document.getElementById('reconnectDirBtn')?.classList.add('hidden');
  refreshCounters();
  setBanner('已解除本紫鸟窗口的店铺锁定，请重新选择正确的本店同步目录。', 'idle');
});

document.getElementById('reconnectDirBtn').addEventListener('click', async () => {
  if(isRunning || isScanningSchema)return;
  try {
    const saved = await loadDirHandleFromIdb();
    if (!saved) return;
    const perm = await saved.requestPermission({ mode: 'readwrite' });
    if (perm === 'granted') {
      dirHandle = saved;
      await loadStoreManifest();
      document.getElementById('reconnectDirBtn').classList.add('hidden');
    }
  } catch (err) {
    setBanner(`重连失败，请重新选择目录: ${err.message}`, 'err');
  }
});

document.getElementById('reloadManifestBtn').addEventListener('click', async () => {
  if(isRunning || isScanningSchema)return;
  if (!dirHandle && !fallbackFilesMap) return alert('请先绑定本店本地同步目录');
  try {
    await loadStoreManifest();
  } catch (err) {
    setBanner(err.message, 'err');
  }
});

document.getElementById('startFullBtn').addEventListener('click', () => {
  unlockAudioContext();
  runPipeline(false);
});
document.getElementById('startStage2Btn').addEventListener('click', () => {
  unlockAudioContext();
  runPipeline(true);
});
document.getElementById('pauseBtn').addEventListener('click', () => {
  isRunning = false;
  log('⏸ 正在安全停止当前步骤...');
});
document.getElementById('notifyEnabledCb')?.addEventListener('change', (e) => {
  chrome.storage.local.set({ notifyEnabled: Boolean(e.target.checked) }).catch(() => {});
});
document.getElementById('dryRunCb')?.addEventListener('change', () => {
  syncDryRunSubOptionsUi();
});
document.getElementById('dryRunAllCb')?.addEventListener('change', (e) => {
  chrome.storage.local.set({ dryRunAll: Boolean(e.target.checked) }).catch(() => {});
  syncDryRunSubOptionsUi();
});
document.getElementById('testNotifyBtn')?.addEventListener('click', async () => {
  unlockAudioContext();
  playResultChime(true);
  setRunOutcomeBanner(
    'ok',
    '✅ 提醒测试成功：桌面通知 + 声音提示 + 页签角标已全部就绪！',
    '以后无论成功还是失败，都会在页面顶部横幅、待建清单、扩展图标与 Windows 右下角同时提醒您',
    { persist: false }
  );
  updateExtensionStatusIndicator('ok', '提醒测试');
  await sendDesktopNotification(
    '✅ 提醒测试成功 · 紫鸟AMZ自动上架',
    '如果您看到此 Windows 弹窗并听到提示音，说明任务成功或失败实时提醒已完全生效！',
    false
  );
});

// ========== 方式 A：只读导出当前亚马逊页面全部官方下拉选项（校准老类目 / 拓展新类目通用） ==========
async function findOpenSellerCentralListingTab() {
  const tabs = await chrome.tabs.query({ currentWindow: true });
  return tabs.find((t) => /^https:\/\/sellercentral\.amazon\.com\/interactive\/listing\//i.test(t.url || ''))
    || tabs.find((t) => /^https:\/\/sellercentral\.amazon\.com\//i.test(t.url || ''))
    || null;
}

function formatSchemaReport(data) {
  if (data?.schemaVersion === 2) return formatBlueprintReport(data);
  const lines = [
    `# 亚马逊类目字段与官方下拉选项导出`,
    `时间: ${data.exportedAt}`,
    `页面: ${data.url}`,
    `当前分栏: ${data.activeSection || '-'} | 筛选视图: ${data.filterMode || '-'}`,
    `字段总数: ${data.totalFields} 个（其中下拉框 ${data.dropdownCount} 个）`,
    `---`
  ];
  for (const f of (data.fields || [])) {
    const reqMark = f.required ? '*' : ' ';
    const kind = f.isPredictive
      ? `联想输入 ${f.optionsCount}项`
      : (f.isDropdown ? `严格下拉 ${f.optionsCount}项` : f.tag);
    const curVal = f.currentValue ? ` [当前: ${f.currentValue}]` : '';
    const idNote = f.id ? ` (#${f.id})` : '';
    if (f.isDropdown) {
      const emptyNote = f.isPredictive
        ? '(可打字自由输入/动态联想，无静态固定列表)'
        : '(未能读取到弹出选项)';
      const optStr = f.options?.length ? f.options.join(' | ') : emptyNote;
      lines.push(`${reqMark} [${kind}] ${f.label}${idNote}${curVal}: ${optStr}`);
    } else {
      lines.push(`${reqMark} [${kind}] ${f.label}${idNote}${curVal}`);
    }
  }
  return lines.join('\n');
}

function formatBlueprintReport(data) {
  const lines = [
    '# 亚马逊类目必填蓝图 v2',
    '时间 ' + data.exportedAt + ' · ' + (data.complete ? '扫描完整' : '部分扫描，请核对'),
    '产品类型 productType = ' + (data.productType || '未识别'),
    '细分类目 itemType = ' + (data.itemType || '未识别'),
    '节点 browseNodeId = ' + (data.browseNodeId || '未识别'),
    '商品亮点 hasHighlights = ' + data.hasHighlights,
    '支持变体 supportsVariations = ' + data.supportsVariations,
    '变体主题 variationThemes = ' + (data.variationThemes?.join(' ｜ ') || '未采集到'),
    '字段总数 ' + data.totalFields + ' · 下拉框 ' + data.dropdownCount,
    '已跨栏扫描栏目：产品识别(' + (data.tabs?.product_identity?.length || 0) + ') / 产品详情(' + (data.tabs?.product_details?.length || 0) + ') / 安全与合规(' + (data.tabs?.safety_and_compliance?.length || 0) + ')' + (data.originalTab ? '（扫完已自动切回原栏目）' : '')
  ];
  for (const [key, title] of Object.entries({
    product_identity: '产品识别', product_details: '产品详情', safety_and_compliance: '安全与合规'
  })) {
    const fields = data.tabs?.[key] || [];
    lines.push('', '## ' + title + ' (' + key + ') · 必填 ' + fields.filter(f => f.required).length + ' / ' + fields.length);
    for (const f of fields) {
      const kind = f.isPredictive ? '联想' : f.isDropdown ? '下拉' : f.controlType || f.tag;
      const choices = f.options?.length ? ' — ' + f.options.join(' | ') :
        f.optionsSkipped ? ' — 未展开选填项' : f.isDropdown ? ' — 无静态选项或未读到' : '';
      lines.push((f.required ? '* ' : '  ') + '[' + kind + '] ' + f.label + (f.id ? ' (#' + f.id + ')' : '') + choices);
    }
  }
  if (data.errors?.length) lines.push('', '## 需核对', ...data.errors.map(e => String(e.message || e)));
  return lines.join('\n');
}


async function writeRemoteScanJson(root, folder, name, data) {
  const dir=await root.getDirectoryHandle(folder,{create:true});
  const handle=await dir.getFileHandle(name,{create:true});
  const writer=await handle.createWritable();
  try { await writer.write(JSON.stringify(data,null,2)); await writer.close(); }
  catch(err){try{await writer.abort?.();}catch{}throw err;}
}
function remoteScanStatus(text) {
  const el=document.getElementById('remoteScanListenerStatus');
  if(el)el.textContent=text;
}
async function pollRemoteScanRequests() {
  if(isRunning || isScanningSchema || !dirHandle || !manifestData?.store?.storeToken)return;
  const root=dirHandle;
  isScanningSchema=true;
  let req=null, openedTabIds=new Set(), claimed=false, receiptToken='', completed=false, failed=false;
  let runnerTab=null;
  const writeStatus=async(status,stageMessage,error='')=>writeRemoteScanJson(root,'scan-receipts','receipt_'+req.requestId+'.json',
    {requestId:req.requestId,storeToken:receiptToken,status,stageMessage,error,timestamp:new Date().toISOString()});
  try {
    if(await root.queryPermission({mode:'readwrite'})!=='granted'){remoteScanStatus('远程采集：需重新授权目录');return;}
    const lock=await chrome.storage.local.get(['lockedStoreToken','lockedMerchantName']);
    const token=String(lock.lockedStoreToken||'');
    const manifestToken=String(manifestData.store.storeToken||'');
    if(!token||token!==manifestToken){remoteScanStatus('远程采集：店铺绑定未核实');return;}
    remoteScanStatus('远程采集：监听本店请求中');
    let inbox;
    try{inbox=await root.getDirectoryHandle('scan-requests');}catch(err){if(err.name==='NotFoundError')return;throw err;}
    for await(const [name,entry] of inbox.entries()){
      const match=/^req_([A-Za-z0-9_-]{1,80})\.json$/.exec(name);
      if(!match||entry.kind!=='file')continue;
      let body;
      try{body=JSON.parse(await (await entry.getFile()).text());}catch{continue;}
      req={...body,requestId:match[1]};
      receiptToken=String(body.storeToken||'');
      if(dirHandle!==root||isRunning) return;
      // A removed request is the claim. Losing the delete race must not start a browser operation.
      try{await inbox.removeEntry(name);}catch(err){if(err.name==='NotFoundError')return;throw err;}
      claimed=true;
      const age=Date.now()-Date.parse(body.createdAt);
      if(body.requestId!==req.requestId||receiptToken!==token||!/^[A-Z0-9]{10}$/.test(String(body.asin||''))||body.expandAllAttributes!==false||!Number.isFinite(age)||age>30*60*1000||age< -60000){
        await writeStatus('FAILED','请求校验失败','店铺口令或请求格式不匹配');return;
      }
      const existing=await root.getDirectoryHandle('scan-receipts',{create:true});
      for(const folder of [existing,await existing.getDirectoryHandle('processed',{create:true})]){
        try{await folder.getFileHandle('receipt_'+req.requestId+'.json');return;}catch(err){if(err.name!=='NotFoundError')throw err;}
      }
      await writeStatus('ACCEPTED','本店已接单');
      runnerTab=await chrome.tabs.getCurrent().catch(()=>null);
      await writeStatus('COPYING_ASIN','正在打开商品查找与复制流程');
      remoteScanStatus('远程采集：正在读取竞品类目');
      const {targetTab,searchVariationHints}=await openCopyListingWorkflowForAsin(req.asin,{makeActive:true,openedTabIds,strictMerchant:true});
      if(dirHandle!==root||String((await chrome.storage.local.get(['lockedStoreToken'])).lockedStoreToken||'')!==token)throw new Error('店铺绑定已变化');
      await verifyTabSafetyAndMerchant(targetTab.id,null,{requireMerchant:true});
      await writeStatus('SCANNING','正在跨栏读取字段与变体主题');
      const scan=await sendTabMessageWithRetry(targetTab.id,{type:'AMZ_DUMP_PAGE_SCHEMA',options:{
        scope:'CROSS_TAB',requiredOnly:true,expandAllAttributes:false,collectVariationThemes:true,
        restoreOriginalTab:false,strictBlankOnly:false,remoteSchemaOnly:true
      }},1);
      if(!scan?.ok || scan.schemaVersion!==2)throw new Error('未能读取跨栏字段结构');
      if(dirHandle!==root||String((await chrome.storage.local.get(['lockedStoreToken'])).lockedStoreToken||'')!==token)throw new Error('店铺绑定已变化');
      await writeRemoteScanJson(root,'blueprints','scan_'+req.requestId+'.json',{...scan,...(searchVariationHints?{searchVariationHints}:{}),scanRequestId:req.requestId});
      completed=true;
      break;
    }
  } catch(err) {
    failed=true;
    remoteScanStatus('远程采集：已停止，请检查本店绑定和后台页面');
    log('远程蓝图采集未完成：'+String(err?.message||'异常').slice(0,160));
  } finally {
    let cleanupOk=true;
    for(const id of openedTabIds){
      try{await chrome.tabs.remove(id);}
      catch(err){if(!/No tab with id|not found/i.test(String(err?.message||'')))cleanupOk=false;}
    }
    if(runnerTab?.id)await chrome.tabs.update(runnerTab.id,{active:true}).catch(()=>{});
    if(completed)await writeStatus(cleanupOk?'COMPLETED':'FAILED',cleanupOk?'扫描结构已回传，临时页签已关闭':'页签清理未完成，请人工检查',cleanupOk?'':'临时页签清理失败').catch(()=>{});
    else if(failed&&claimed&&req)await writeStatus('FAILED','采集停止',cleanupOk?'采集未完成，请核对本店登录、卖家身份和后台页面':'采集失败且临时页签清理未完成，请人工检查').catch(()=>{});
    isScanningSchema=false;
  }
}

let lastScanTime = 0;
async function saveSchemaExportToBridge(data) {
  const root = dirHandle;
  if (!root) return false;
  const text = JSON.stringify(data, null, 2);
  async function writeFile(folder, name) {
    const handle = await folder.getFileHandle(name, { create: true });
    const stream = await handle.createWritable();
    try {
      await stream.write(text);
      await stream.close();
    } catch (err) {
      try { await stream.abort?.(); } catch {}
      throw err;
    }
  }
  await writeFile(root, 'schema-export.json');
  if (data?.schemaVersion === 2) {
    const dir = await root.getDirectoryHandle('blueprints', { create: true });
    const safeProductType = String(data.productType || '').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 80) || 'UNKNOWN';
    lastScanTime = Math.max(Date.now(), lastScanTime + 1);
    await writeFile(dir, 'scan_' + lastScanTime + '_' + safeProductType + '.json');
  }
  return true;
}


document.getElementById('dumpSchemaBtn')?.addEventListener('click', async () => {
  if (isRunning || isScanningSchema) return alert('当前正在处理任务，请结束后再扫描。');
  const btn = document.getElementById('dumpSchemaBtn');
  const single = Boolean(document.getElementById('dumpSingleTabOnlyCb')?.checked);
  const originalText = btn?.textContent;
  const copyBtn = document.getElementById('copySchemaBtn');
  const hintEl = document.getElementById('schemaExportHint');
  const textArea = document.getElementById('schemaExportText');
  const expandAllAttributes = Boolean(document.getElementById('dumpExpandAllCb')?.checked);

  const scTab = await findOpenSellerCentralListingTab();
  if (!scTab) {
    alert('当前紫鸟窗口里没有打开的亚马逊卖家后台 (sellercentral.amazon.com) 标签页，请先打开「添加商品 → 产品详情」页再点导出。');
    return;
  }

  const myTab = await chrome.tabs.getCurrent().catch(() => null);
  if (isRunning || isScanningSchema) return;
  isScanningSchema = true;
  let scanError = '';
  if (btn) {
    btn.disabled = true;
    btn.textContent = single ? '⏳ 正在扫描当前页…' : '⏳ 正在跨栏扫描，请勿操作后台页面…';
  }
  log(single ? '🧭 开始扫描当前页' : '🧭 开始跨栏扫描类目蓝图');

  try {
    // 激活亚马逊标签页以便 Katana 弹出层真实渲染，采集完自动切回控制台
    await chrome.tabs.update(scTab.id, { active: true }).catch(() => {});
    await new Promise((r) => setTimeout(r, 400));

    const res = await sendTabMessageWithRetry(scTab.id, {
      type: 'AMZ_DUMP_PAGE_SCHEMA',
      options: single ? { expandAllAttributes } : {
        scope: 'CROSS_TAB', requiredOnly: !expandAllAttributes, expandAllAttributes,
        collectVariationThemes: true, restoreOriginalTab: true
      }
    });


    if (!res?.ok) {
      throw new Error(res?.blockedByAuthOrCaptcha ? `检测到 ${res.blockReason}，已停止采集` : (res?.error || '未能读取当前页面控件'));
    }

    const reportText = formatSchemaReport(res);
    if (textArea) {
      textArea.value = reportText;
      textArea.classList.remove('hidden');
    }
    copyBtn?.classList.remove('hidden');

    const savedDisk = await saveSchemaExportToBridge(res);
    const summary = (res.complete === false ? '⚠ 部分扫描，请核对报告。' : '✓ 扫描完成。') +
      '字段 ' + res.totalFields + ' 个，下拉框 ' + res.dropdownCount + ' 个。' +
      (savedDisk ? (res.schemaVersion === 2 ? '已写入 schema-export.json 和 blueprints 目录。' : '已写入 schema-export.json。') :
        '尚未绑定可写目录，请复制导出文本。');
    if (hintEl) {
      hintEl.classList.remove('hidden');
      hintEl.textContent = summary;
    }
    log(summary);
  } catch (err) {
    if (hintEl) {
      hintEl.classList.remove('hidden');
      hintEl.textContent = '导出未完成，请核对目录和扫描报告。' + err.message;
    }
    log('⚠ 蓝图导出失败 ' + err.message);
    scanError = err.message;
  } finally {
    if (myTab?.id) await chrome.tabs.update(myTab.id, { active: true }).catch(() => {});
    isScanningSchema = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = originalText;
    }
  }
  if (scanError) alert('导出失败 ' + scanError);
});

document.getElementById('copySchemaBtn')?.addEventListener('click', async (e) => {
  const txt = document.getElementById('schemaExportText')?.value || '';
  if (!txt) return;
  await navigator.clipboard.writeText(txt);
  const btn = e.currentTarget;
  const oldText = btn.textContent;
  btn.textContent = '✓ 已复制！可直接粘贴发给助手';
  setTimeout(() => { btn.textContent = oldText; }, 2200);
});

document.getElementById('copyLastDiagBtn')?.addEventListener('click', async (e) => {
  if (!lastDiagnosticReportText) return;
  await navigator.clipboard.writeText(lastDiagnosticReportText);
  const btn = e.currentTarget;
  const old = btn.textContent;
  btn.textContent = '✓ 已复制诊断报告，可直接粘贴发给开发者';
  setTimeout(() => { btn.textContent = old; }, 2200);
});

// 下拉框或清单行点击切换演练/优先目标
document.getElementById('stage1TargetSelect')?.addEventListener('change', () => {
  renderStage1QueueTable();
});
document.getElementById('stage1QueueTbody')?.addEventListener('click', (e) => {
  const tr = e.target.closest?.('tr[data-task-id]');
  const sel = document.getElementById('stage1TargetSelect');
  if (!tr || !sel) return;
  sel.value = tr.dataset.taskId;
  renderStage1QueueTable();
});

setInterval(() => { pollRemoteScanRequests().catch(() => {}); }, 2500);

// 页面打开时恢复最近一次诊断记录、通知设置、逐条结果及持久化目录句柄
(async () => {
  try {
    const stored = await chrome.storage.local.get([
      'lastRunDiagnostic',
      'notifyEnabled',
      'dryRunAll',
      'taskRunOutcomes',
      'lastRunOutcomeBanner',
      'lockedStoreName',
      'boundStoreName'
    ]);
    syncUnlockButtonVisibility(String(stored?.lockedStoreName || stored?.boundStoreName || '').trim());
    const notifyCb = document.getElementById('notifyEnabledCb');
    if (notifyCb && typeof stored?.notifyEnabled === 'boolean') {
      notifyCb.checked = stored.notifyEnabled;
    }
    const dryAllCb = document.getElementById('dryRunAllCb');
    if (dryAllCb && typeof stored?.dryRunAll === 'boolean') {
      dryAllCb.checked = stored.dryRunAll;
    }
    syncDryRunSubOptionsUi();
    if (stored?.taskRunOutcomes && typeof stored.taskRunOutcomes === 'object') {
      taskRunOutcomeMap = stored.taskRunOutcomes;
    }
    if (stored?.lastRunOutcomeBanner?.title) {
      const b = stored.lastRunOutcomeBanner;
      setRunOutcomeBanner(b.kind || 'idle', b.title, b.sub || '', { persist: false });
    }
    if (stored?.lastRunDiagnostic?.rec) {
      renderLastRunDiagnosticCard(stored.lastRunDiagnostic.rec, stored.lastRunDiagnostic.taskSummary, { persist: false });
    } else {
      renderIdleDiagnosticEnvPreview();
    }
  } catch {
    renderIdleDiagnosticEnvPreview();
  }

  const saved = await loadDirHandleFromIdb().catch(() => null);
  if (saved) {
    const perm = await saved.queryPermission({ mode: 'readwrite' }).catch(() => 'prompt');
    if (perm === 'granted') {
      dirHandle = saved;
      await loadStoreManifest().catch(() => {});
    } else {
      document.getElementById('reconnectDirBtn').classList.remove('hidden');
      remoteScanStatus('远程采集：⚠️ 请先点击上方「🔄 一键重连上次绑定的目录」按钮恢复连接，才能自动接单');
      log('检测到上次已绑定的店铺目录，点击上方「🔄 一键重连上次绑定的目录」即可恢复连接');
    }
  } else {
    remoteScanStatus('远程采集：⚠️ 请先点击上方「📂 选择并绑定本店本地同步目录」');
  }
})();
