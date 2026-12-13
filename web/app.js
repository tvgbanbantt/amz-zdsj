'use strict';

const LAST_IMPORT_CTX_KEY = 'amz_last_import_ctx_v1';
const UI_THEME_STORAGE_KEY = 'amz_ui_theme';
const UI_THEMES = {
  'pine-dual': {
    scheme: 'light',
    ribbonLabel: '🌲 松墨双栏 · 清爽松绿护眼模式'
  },
  'harbor-erp': {
    scheme: 'light',
    ribbonLabel: '📊 港蓝矩阵 · 高密度 ERP 矩阵模式'
  },
  'amber-night': {
    scheme: 'dark',
    ribbonLabel: '🕯️ 琥珀夜班 · 暖炭低蓝光夜班模式'
  },
  dark: {
    scheme: 'dark',
    ribbonLabel: '🌙 方案 H · 低蓝光暖墨护眼模式'
  },
  light: {
    scheme: 'light',
    ribbonLabel: '☀️ 方案 A · 日间暖灰护眼模式'
  }
};

function applyUiTheme(theme, { persist = true } = {}) {
  const resolved = Object.prototype.hasOwnProperty.call(UI_THEMES, theme) ? theme : 'dark';
  const metaInfo = UI_THEMES[resolved];
  document.documentElement.dataset.theme = resolved;
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) meta.setAttribute('content', metaInfo.scheme);
  if (persist) {
    try { localStorage.setItem(UI_THEME_STORAGE_KEY, resolved); } catch {}
  }
  const select = document.getElementById('themeTemplateSelect');
  if (select && select.value !== resolved) {
    select.value = resolved;
  }
  const dotsWrap = document.getElementById('themeSwatchDots');
  if (dotsWrap) {
    dotsWrap.querySelectorAll('.theme-swatch-dot[data-theme-val]').forEach((btn) => {
      const isAct = btn.dataset.themeVal === resolved;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-pressed', isAct ? 'true' : 'false');
    });
  }
  const pill = document.getElementById('storesThemeRibbonPill');
  if (pill) {
    pill.textContent = metaInfo.ribbonLabel;
  }
}

function initUiThemeToggle() {
  let saved = 'dark';
  try { saved = localStorage.getItem(UI_THEME_STORAGE_KEY) || 'dark'; } catch {}
  applyUiTheme(saved, { persist: false });

  const select = document.getElementById('themeTemplateSelect');
  if (select && !select.dataset.themeBound) {
    select.dataset.themeBound = '1';
    select.addEventListener('change', () => {
      applyUiTheme(select.value);
    });
  }

  const dotsWrap = document.getElementById('themeSwatchDots');
  if (dotsWrap && !dotsWrap.dataset.themeBound) {
    dotsWrap.dataset.themeBound = '1';
    dotsWrap.addEventListener('click', (e) => {
      const btn = e.target.closest('.theme-swatch-dot[data-theme-val]');
      if (!btn) return;
      applyUiTheme(btn.dataset.themeVal);
    });
  }

  window.addEventListener('storage', (e) => {
    if (e.key === UI_THEME_STORAGE_KEY && Object.prototype.hasOwnProperty.call(UI_THEMES, e.newValue)) {
      applyUiTheme(e.newValue, { persist: false });
    }
  });
}

function loadLastImportContext() {
  try {
    const raw = sessionStorage.getItem(LAST_IMPORT_CTX_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' ? obj : null;
  } catch {
    return null;
  }
}

const state = {
  license: null,
  stores: [],
  styles: [],
  tasks: [],
  subCategories: [],
  blueprints: [],
  pendingScannedBlueprints: [],
  colorMapDictionary: {},
  attributeTranslations: {},
  settings: {},
  skuExpandedGroups: new Set(),
  importMode: 'builder',
  builderProducts: [],
  lastImportContext: loadLastImportContext(),
  fissionManualTouched: false,
  lastGeneratedTaskKeys: new Set()
};

const liveSync = {
  initialized: false,
  fingerprints: new Map(),
  lastAllSignature: '',
  timerId: null,
  inFlight: false,
  baseTitle: document.title,
  allTasksCache: [],
  topLastTaskId: 0
};

async function api(url, opts = {}) {
  const res = await fetch(url, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  const data = await res.json().catch(() => ({ ok: false, error: '响应解析失败' }));
  if (res.status === 403 && data.licenseLocked) {
    showLicenseLock(data.license);
    throw new Error(data.error || '软件未激活');
  }
  if (!res.ok || !data.ok) {
    const err = new Error(data.error || `请求失败 (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showLicenseLock(lic) {
  const overlay = document.getElementById('licenseOverlay');
  overlay.classList.remove('hidden');
  document.getElementById('machineIdText').textContent = lic?.machineId || '未知';
  document.getElementById('licenseReasonText').textContent = lic?.reason || '请输入离线授权激活码解锁';
  document.getElementById('topLicenseBadge').textContent = '🔒 未激活';
}

async function checkLicenseAndBoot() {
  const res = await fetch('/api/license/status').then((r) => r.json());
  const lic = res.license;
  state.license = lic;
  document.getElementById('machineIdText').textContent = lic.machineId;
  if (!lic.valid) {
    showLicenseLock(lic);
    return;
  }
  document.getElementById('licenseOverlay').classList.add('hidden');
  document.getElementById('topLicenseBadge').textContent =
    `✓ 已授权: ${lic.payload.customerName} (剩余 ${lic.daysRemaining} 天)`;
  await loadBootstrap();
}

async function loadBootstrap() {
  const data = await api('/api/bootstrap');
  state.stores = data.stores || [];
  state.settings = data.settings || {};
  state.subCategories = data.categoryProfile?.subCategoryPresets || [];
  state.blueprints = data.blueprints || [];
  state.pendingScannedBlueprints = data.pendingScannedBlueprints || [];
  renderBlueprintCenter();
  state.colorMapDictionary = data.categoryProfile?.colorMapDictionary || {};
  state.attributeTranslations = data.categoryProfile?.attributeTranslations || {};

  const unusedBarcodes = data.stats?.barcodeStats?.unused || 0;
  const claimedBarcodes = data.stats?.barcodeStats?.claimed || 0;
  document.getElementById('topBarcodeBadge').textContent =
    `UPC 余量: ${unusedBarcodes} (已核销 ${claimedBarcodes})`;
  const upcBadge = document.getElementById('upcPoolSummaryBadge');
  if (upcBadge) upcBadge.textContent = `余量 ${unusedBarcodes}`;

  const subSel = document.getElementById('importSubCatSelect');
  subSel.innerHTML = buildSubCategorySelectHtml(state.settings.defaultSubCategoryId || '');
  if (state.settings.defaultSubCategoryId && state.subCategories.some((p) => p.id === state.settings.defaultSubCategoryId)) {
    subSel.value = state.settings.defaultSubCategoryId;
  }
  const navBadgeEl = document.getElementById('navSubCatCountBadge');
  if (navBadgeEl) navBadgeEl.textContent = String(state.subCategories.length);
  const syncImportSubCatPreview = () => {
    const box = document.getElementById('importSubCatPathPreview');
    if (box) box.innerHTML = renderSubCatPathPreview(subSel.value);
    syncSampleXlsxLink();
  };
  syncImportSubCatPreview();
  if (!subSel.dataset.previewBound) {
    subSel.addEventListener('change', syncImportSubCatPreview);
    subSel.dataset.previewBound = '1';
  }

  document.getElementById('llmBaseUrl').value = state.settings.llmBaseUrl || '';
  document.getElementById('llmModel').value = state.settings.llmModel || '';
  document.getElementById('llmApiKey').value = state.settings.llmApiKey || '';
  document.getElementById('minTaskIntervalSec').value = state.settings.minTaskIntervalSec ?? 25;
  document.getElementById('maxTaskIntervalSec').value = state.settings.maxTaskIntervalSec ?? 65;
  document.getElementById('imageWaitBufferSec').value = state.settings.imageWaitBufferSec ?? 180;
  document.getElementById('ziniaoBrowserRoot').value = state.settings.ziniaoBrowserRoot || '';
  const activeScope = renderImageScopeSelect(state.settings.imageScope || 'ALL_STORES');
  const imgRootInput = document.getElementById('imageRootDirInput');
  if (imgRootInput) {
    if (activeScope.startsWith('STORE:')) {
      const st = state.stores.find((x) => `STORE:${x.id}` === activeScope);
      const savedNorm = normPathForCompare(state.settings.globalImageRootDir);
      const stRootNorm = normPathForCompare(st?.store_root_dir);
      const savedMatchesStore = Boolean(savedNorm && stRootNorm && (savedNorm === stRootNorm || savedNorm.startsWith(`${stRootNorm}\\`)));
      imgRootInput.value = (savedMatchesStore ? state.settings.globalImageRootDir : '')
        || st?.image_dir
        || st?.store_root_dir
        || state.settings.ziniaoBrowserRoot
        || '';
    } else if (activeScope === 'CUSTOM') {
      const savedCustom = String(state.settings.customImageRootDir || '').trim();
      const globalCustom = inferImageScopeForPath(state.settings.globalImageRootDir) === 'CUSTOM'
        ? String(state.settings.globalImageRootDir || '').trim()
        : '';
      imgRootInput.value = savedCustom || globalCustom || '';
    } else {
      imgRootInput.value = state.settings.ziniaoBrowserRoot || state.settings.globalImageRootDir || '';
    }
  }

  initOnlineBuilder();
  if (activeScope.startsWith('STORE:')) {
    syncBuilderCardImageDirsForScope(activeScope, imgRootInput?.value || '', { onlyRewriteOtherStore: true });
  }
  if (state.stores.length && !Number(document.getElementById('storeId')?.value || 0)) {
    window.editStore(state.stores[0].id);
  } else {
    renderStores();
  }
  await Promise.all([loadStyles(), loadTasks(), loadSkuLookup()]);
  applyImportContextToFissionSelection({ preferLastImport: true });
  startLiveTaskResultPolling();
  restoreActiveRemoteScan().catch(() => {});
}

const IMAGE_SUBDIR_NAMES = ['产品图片', '商品图片', '图片', 'images', 'image', 'pics', '主图'];

function extractZiniaoStoreRelativeTail(dirPath) {
  const clean = String(dirPath || '').trim().replace(/\//g, '\\').replace(/\\+$/, '');
  if (!clean) return { insideZiniao: false, storeId: 0, relTail: '' };
  const cleanSegs = clean.split('\\').filter(Boolean);
  const dirNorm = normPathForCompare(clean);

  const stripLeadingImgContainer = (segs) => {
    if (!segs.length) return '';
    const firstLower = segs[0].toLowerCase();
    const rest = IMAGE_SUBDIR_NAMES.some((n) => n.toLowerCase() === firstLower) ? segs.slice(1) : segs;
    return rest.join('\\');
  };

  for (const st of (state.stores || [])) {
    const imgDirNorm = normPathForCompare(st.image_dir);
    const rootNorm = normPathForCompare(st.store_root_dir);
    if (imgDirNorm && (dirNorm === imgDirNorm || dirNorm.startsWith(`${imgDirNorm}\\`))) {
      const baseCount = String(st.image_dir || '').replace(/\//g, '\\').replace(/\\+$/, '').split('\\').filter(Boolean).length;
      return { insideZiniao: true, storeId: st.id, relTail: cleanSegs.slice(baseCount).join('\\') };
    }
    if (rootNorm && (dirNorm === rootNorm || dirNorm.startsWith(`${rootNorm}\\`))) {
      const baseCount = String(st.store_root_dir || '').replace(/\//g, '\\').replace(/\\+$/, '').split('\\').filter(Boolean).length;
      return { insideZiniao: true, storeId: st.id, relTail: stripLeadingImgContainer(cleanSegs.slice(baseCount)) };
    }
  }

  const znRoot = String(state.settings?.ziniaoBrowserRoot || '').trim().replace(/\//g, '\\').replace(/\\+$/, '');
  const znNorm = normPathForCompare(znRoot);
  if (znNorm && (dirNorm === znNorm || dirNorm.startsWith(`${znNorm}\\`))) {
    const znCount = znRoot.split('\\').filter(Boolean).length;
    const afterStore = cleanSegs.slice(znCount + 1);
    return { insideZiniao: true, storeId: 0, relTail: stripLeadingImgContainer(afterStore) };
  }

  return { insideZiniao: false, storeId: 0, relTail: '' };
}

function clearAutoFilledStyleNo(p, pIdx, prevDir) {
  const prevInferred = extractStyleNoFromDirPath(prevDir);
  const curNo = String(p.styleNo || '').trim();
  if (p.styleNoAutoFilled || (prevInferred && curNo && curNo.toUpperCase() === prevInferred.toUpperCase())) {
    p.styleNo = '';
    p.styleNoAutoFilled = false;
    const styleInp = document.getElementById(`b-${pIdx}-styleNo`);
    if (styleInp) styleInp.value = '';
    updateCardSummaryDom(pIdx);
  }
}

function syncBuilderCardImageDirsForScope(scope, topDir, { onlyRewriteOtherStore = false } = {}) {
  if (!Array.isArray(state.builderProducts) || !state.builderProducts.length) return false;
  const val = String(scope || 'ALL_STORES');
  let changed = false;

  if (val.startsWith('STORE:')) {
    const st = (state.stores || []).find((x) => `STORE:${x.id}` === val);
    const targetBase = String(st?.image_dir || st?.store_root_dir || topDir || '').trim().replace(/[\\/]+$/, '');
    if (!st || !targetBase) return false;

    state.builderProducts.forEach((p, pIdx) => {
      const curDir = String(p.imageDir || '').trim();
      if (!curDir) return;
      const info = extractZiniaoStoreRelativeTail(curDir);
      if (!info.insideZiniao) return;
      if (info.storeId === st.id) return;
      if (targetBase !== curDir) {
        p.imageDir = targetBase;
        const inp = document.getElementById(`b-${pIdx}-imageDir`);
        if (inp) inp.value = targetBase;
        changed = true;
      }
      clearAutoFilledStyleNo(p, pIdx, curDir);
    });
  } else if (!onlyRewriteOtherStore) {
    state.builderProducts.forEach((p, pIdx) => {
      const curDir = String(p.imageDir || '').trim();
      if (!curDir) return;
      const info = extractZiniaoStoreRelativeTail(curDir);
      if (!info.insideZiniao) return;
      p.imageDir = '';
      const inp = document.getElementById(`b-${pIdx}-imageDir`);
      if (inp) inp.value = '';
      clearAutoFilledStyleNo(p, pIdx, curDir);
      changed = true;
    });
  }

  if (changed) saveBuilderDraft();
  return changed;
}

function getSelectedImageScope() {
  return document.getElementById('imageScopeSelect')?.value || state.settings?.imageScope || 'ALL_STORES';
}

function normPathForCompare(p) {
  return String(p || '')
    .trim()
    .replace(/\//g, '\\')
    .replace(/\\+$/, '')
    .replace(/．/g, '.')
    .toLowerCase();
}

function inferImageScopeForPath(dirPath) {
  const norm = normPathForCompare(dirPath);
  const znNorm = normPathForCompare(state.settings?.ziniaoBrowserRoot);
  if (!norm || (znNorm && norm === znNorm)) return 'ALL_STORES';
  for (const st of (state.stores || [])) {
    const imgDirNorm = normPathForCompare(st.image_dir);
    const rootNorm = normPathForCompare(st.store_root_dir);
    if ((imgDirNorm && (norm === imgDirNorm || norm.startsWith(`${imgDirNorm}\\`)))
      || (rootNorm && (norm === rootNorm || norm.startsWith(`${rootNorm}\\`)))) {
      return `STORE:${st.id}`;
    }
  }
  return 'CUSTOM';
}

function updateImageScopeHint(scope) {
  const hintEl = document.getElementById('imageScopeHint');
  if (!hintEl) return;
  const val = String(scope || 'ALL_STORES');
  if (val.startsWith('STORE:')) {
    const st = (state.stores || []).find((x) => String(x.id) === val.slice(6));
    hintEl.textContent = st
      ? `单店模式：仅扫描并体检「${st.store_name}」专属图片目录`
      : '单店模式：仅扫描并体检选定店铺的专属图片目录';
    return;
  }
  if (val === 'CUSTOM') {
    hintEl.textContent = '自定义图库：按 款号\\颜色\\ 自动匹配（多店共用时自动去 EXIF 与哈希微扰）';
    return;
  }
  hintEl.textContent = '多店防关联：按各店紫鸟目录自动隔离读 店铺\\产品图片\\款号\\颜色\\';
}

function renderImageScopeSelect(preferredScope = undefined) {
  const sel = document.getElementById('imageScopeSelect');
  if (!sel) return 'ALL_STORES';
  const targetScope = String(
    preferredScope !== undefined ? preferredScope : (sel.value || state.settings?.imageScope || 'ALL_STORES')
  );
  const opts = [
    `<option value="ALL_STORES">🏪 全部店铺独立套图（防关联）</option>`,
    ...(state.stores || []).map((s) => `<option value="STORE:${s.id}">📌 仅 ${esc(s.store_name)}</option>`),
    `<option value="CUSTOM">📂 自定义外部图库目录</option>`
  ];
  sel.innerHTML = opts.join('');
  const validValues = new Set(['ALL_STORES', 'CUSTOM', ...(state.stores || []).map((s) => `STORE:${s.id}`)]);
  sel.value = validValues.has(targetScope) ? targetScope : 'ALL_STORES';
  updateImageScopeHint(sel.value);
  return sel.value;
}

function getStyleStoreImageCount(style, storeId) {
  if (!style) return 0;
  let map = {};
  try { map = JSON.parse(style.image_map_json || '{}') || {}; } catch {}
  const storeColors = map[String(storeId)];
  if (!storeColors || typeof storeColors !== 'object') return 0;
  let total = 0;
  for (const slots of Object.values(storeColors)) {
    if (Array.isArray(slots)) total += slots.length;
  }
  return total;
}

function getStyleVariationMiniSummary(style) {
  let colors = [];
  let sizes = [];
  let extra = {};
  try { colors = JSON.parse(style.colors_json || '[]') || []; } catch {}
  try { sizes = JSON.parse(style.sizes_json || '[]') || []; } catch {}
  try { extra = JSON.parse(style.extra_facts_json || '{}') || {}; } catch {}
  if (extra.hasVariations === false || extra.variationMode === 'NONE') return '单品无变体';
  if (extra.variationMode === 'COLOR_ONLY') return `仅颜色 · ${colors.length}色`;
  if (extra.variationMode === 'SIZE_ONLY') return `仅尺码 · ${sizes.length}码`;
  return `${colors.length}色×${sizes.length}码`;
}

function getScopeDisplayInfo(scopeStr) {
  const scope = String(scopeStr || getSelectedImageScope() || 'ALL_STORES');
  if (scope.startsWith('STORE:')) {
    const storeId = Number(scope.slice(6));
    const st = (state.stores || []).find((x) => x.id === storeId);
    return {
      scope,
      storeId: st ? st.id : storeId,
      storeName: st?.store_name || `店铺#${storeId}`,
      label: st ? `📌 仅 ${st.store_name}` : `📌 指定店铺 #${storeId}`
    };
  }
  if (scope === 'CUSTOM') {
    return { scope, storeId: 0, storeName: '', label: '📂 自定义外部图库目录' };
  }
  return { scope: 'ALL_STORES', storeId: 0, storeName: '', label: '🏪 全部店铺独立套图（防关联）' };
}

function recordLastImportContext({ styleNos = [], imageScope = '', sourceLabel = '' } = {}) {
  const uniqStyleNos = [...new Set((styleNos || []).map((x) => String(x || '').trim()).filter(Boolean))];
  const scopeInfo = getScopeDisplayInfo(imageScope || getSelectedImageScope());
  const ctx = {
    styleNos: uniqStyleNos,
    imageScope: scopeInfo.scope,
    storeId: scopeInfo.storeId,
    storeName: scopeInfo.storeName,
    sourceLabel: String(sourceLabel || '导表入库').trim(),
    importedAt: new Date().toISOString()
  };
  state.lastImportContext = ctx;
  state.fissionManualTouched = false;
  try {
    sessionStorage.setItem(LAST_IMPORT_CTX_KEY, JSON.stringify(ctx));
  } catch {}
  return ctx;
}

function renderFissionStoresChecklist(preserveChecked = true) {
  const storeCheck = document.getElementById('fissionStoresChecklist');
  if (!storeCheck) return;
  if (!state.stores.length) {
    storeCheck.innerHTML = `<span class="muted">请先在页签 ① 添加店铺</span>`;
    updateFissionSelectionSummary();
    return;
  }

  const activeScope = getSelectedImageScope();
  const activeScopeStoreId = activeScope.startsWith('STORE:') ? Number(activeScope.slice(6)) : 0;
  const ctxStoreId = state.lastImportContext?.storeId || activeScopeStoreId;

  const prevCheckedEls = [...storeCheck.querySelectorAll('.fission-store-cb')];
  const prevStoreChecked = new Map(prevCheckedEls.map((cb) => [String(cb.value), cb.checked]));
  const hasPrev = preserveChecked && prevCheckedEls.length > 0;

  storeCheck.innerHTML = state.stores.map((s) => {
    let isChecked = true;
    if (hasPrev && prevStoreChecked.has(String(s.id))) {
      isChecked = prevStoreChecked.get(String(s.id));
    } else if (activeScopeStoreId) {
      isChecked = s.id === activeScopeStoreId;
    } else if (state.lastImportContext?.storeId) {
      isChecked = s.id === state.lastImportContext.storeId;
    }
    const isScopeMatch = (activeScopeStoreId && s.id === activeScopeStoreId) || (ctxStoreId && s.id === ctxStoreId);
    const scopeTag = activeScopeStoreId === s.id
      ? `<span class="badge badge-info">📌 ②步配图店</span>`
      : (ctxStoreId === s.id ? `<span class="badge badge-info">📌 最近导入店</span>` : '');
    return `
      <label class="fission-check-item ${isScopeMatch ? 'is-scope-store' : ''}">
        <input type="checkbox" class="fission-store-cb" value="${s.id}" ${isChecked ? 'checked' : ''} />
        <div class="fission-check-main">
          <div class="fission-check-title">
            <strong>${esc(s.store_name)}</strong>
            <small class="muted">(${esc(s.sku_mask)})</small>
            ${scopeTag}
          </div>
          <div class="fission-check-sub">
            <span class="fission-mini-pill" data-store-img-pill="${s.id}">配图状态检测中...</span>
          </div>
        </div>
      </label>
    `;
  }).join('');

  updateFissionSelectionSummary();
}

function renderFissionStylesChecklist(preserveChecked = true) {
  const checkBox = document.getElementById('fissionStylesChecklist');
  if (!checkBox) return;
  if (!state.styles.length) {
    checkBox.innerHTML = `<span class="muted">请先在页签 ② 导入工厂表格</span>`;
    updateFissionSelectionSummary();
    return;
  }

  const recentSet = new Set(state.lastImportContext?.styleNos || []);
  const prevEls = [...checkBox.querySelectorAll('.fission-style-cb')];
  const prevStyleChecked = new Map(prevEls.map((cb) => [String(cb.value), cb.checked]));
  const hasPrev = preserveChecked && prevEls.length > 0;
  const hasRecentInPool = recentSet.size > 0 && state.styles.some((s) => recentSet.has(s.style_no));

  const sortedStyles = [...state.styles].sort((a, b) => {
    const ar = recentSet.has(a.style_no) ? 0 : 1;
    const br = recentSet.has(b.style_no) ? 0 : 1;
    if (ar !== br) return ar - br;
    return 0;
  });

  checkBox.innerHTML = sortedStyles.map((s) => {
    const isRecent = recentSet.has(s.style_no);
    let isChecked = true;
    if (hasPrev && prevStyleChecked.has(String(s.id))) {
      isChecked = prevStyleChecked.get(String(s.id));
    } else if (hasRecentInPool) {
      isChecked = isRecent;
    }

    const varMini = getStyleVariationMiniSummary(s);
    const storeImgPills = (state.stores || []).map((st) => {
      const cnt = getStyleStoreImageCount(s, st.id);
      return `<span class="fission-mini-pill ${cnt > 0 ? 'ok' : 'miss'}">${esc(st.store_name)}: ${cnt > 0 ? `${cnt}图 ✓` : '无图'}</span>`;
    }).join('');

    return `
      <label class="fission-check-item ${isRecent ? 'is-recent' : ''}">
        <input type="checkbox" class="fission-style-cb" value="${s.id}" ${isChecked ? 'checked' : ''} />
        <div class="fission-check-main">
          <div class="fission-check-title">
            <strong>${esc(s.style_no)}</strong>
            <span>- ${esc(s.cn_name)}</span>
            <span class="muted">($${Number(s.base_price_usd).toFixed(2)})</span>
            ${isRecent ? '<span class="badge badge-ok">★ 刚导入</span>' : ''}
          </div>
          <div class="fission-check-sub">
            <span class="fission-mini-pill">${esc(varMini)}</span>
            ${storeImgPills}
          </div>
        </div>
      </label>
    `;
  }).join('');

  updateFissionSelectionSummary();
}

function applyImportContextToFissionSelection({ syncStyles = true, syncStores = true, preferLastImport = true } = {}) {
  const ctx = state.lastImportContext;
  const activeScope = getSelectedImageScope();
  const recentSet = new Set(preferLastImport && ctx?.styleNos?.length ? ctx.styleNos : []);

  if (syncStyles) {
    const styleCbs = [...document.querySelectorAll('.fission-style-cb')];
    const matchedIds = styleCbs
      .filter((cb) => {
        const st = state.styles.find((x) => x.id === Number(cb.value));
        return st && recentSet.has(st.style_no);
      })
      .map((cb) => cb.value);

    if (matchedIds.length) {
      const idSet = new Set(matchedIds);
      styleCbs.forEach((cb) => { cb.checked = idSet.has(cb.value); });
    } else if (!preferLastImport) {
      styleCbs.forEach((cb) => { cb.checked = true; });
    }
  }

  if (syncStores) {
    const storeCbs = [...document.querySelectorAll('.fission-store-cb')];
    const effectiveScope = (preferLastImport && ctx?.imageScope) ? ctx.imageScope : activeScope;
    const scopeStoreId = effectiveScope.startsWith('STORE:') ? Number(effectiveScope.slice(6)) : 0;

    if (scopeStoreId && storeCbs.some((cb) => Number(cb.value) === scopeStoreId)) {
      storeCbs.forEach((cb) => { cb.checked = Number(cb.value) === scopeStoreId; });
    } else {
      const checkedStyles = [...document.querySelectorAll('.fission-style-cb:checked')]
        .map((cb) => state.styles.find((x) => x.id === Number(cb.value)))
        .filter(Boolean);
      if (checkedStyles.length) {
        const storesWithImgs = storeCbs.filter((cb) => {
          const sid = Number(cb.value);
          return checkedStyles.some((st) => getStyleStoreImageCount(st, sid) > 0);
        });
        if (storesWithImgs.length > 0 && storesWithImgs.length < storeCbs.length) {
          const withSet = new Set(storesWithImgs.map((cb) => cb.value));
          storeCbs.forEach((cb) => { cb.checked = withSet.has(cb.value); });
        } else {
          storeCbs.forEach((cb) => { cb.checked = true; });
        }
      } else {
        storeCbs.forEach((cb) => { cb.checked = true; });
      }
    }
  }

  updateFissionSelectionSummary();
}

function updateFissionSelectionSummary() {
  const banner = document.getElementById('fissionContextBanner');
  const summaryEl = document.getElementById('fissionSelectionSummary');
  const runBtn = document.getElementById('runFissionBtn');

  const selectedStyleIds = new Set([...document.querySelectorAll('.fission-style-cb:checked')].map((cb) => Number(cb.value)));
  const selectedStoreIds = new Set([...document.querySelectorAll('.fission-store-cb:checked')].map((cb) => Number(cb.value)));
  const selectedStyles = (state.styles || []).filter((s) => selectedStyleIds.has(s.id));
  const selectedStores = (state.stores || []).filter((s) => selectedStoreIds.has(s.id));

  // 更新右侧每个店铺下的实时配图统计胶囊
  document.querySelectorAll('[data-store-img-pill]').forEach((pill) => {
    const sid = Number(pill.getAttribute('data-store-img-pill'));
    if (!selectedStyles.length) {
      pill.className = 'fission-mini-pill';
      pill.textContent = '请先在左侧选款';
      return;
    }
    let withImg = 0;
    let totalImgs = 0;
    for (const st of selectedStyles) {
      const cnt = getStyleStoreImageCount(st, sid);
      if (cnt > 0) withImg++;
      totalImgs += cnt;
    }
    if (withImg === selectedStyles.length) {
      pill.className = 'fission-mini-pill ok';
      pill.textContent = `✓ 所选 ${selectedStyles.length} 款均有图 (共 ${totalImgs} 张)`;
    } else if (withImg > 0) {
      pill.className = 'fission-mini-pill miss';
      pill.textContent = `⚠ ${withImg}/${selectedStyles.length} 款有图 (缺 ${selectedStyles.length - withImg} 款)`;
    } else {
      pill.className = 'fission-mini-pill miss';
      pill.textContent = `⚠ 所选款本店暂无图`;
    }
  });

  // 更新顶部上下文来源条
  const ctx = state.lastImportContext;
  const activeScopeInfo = getScopeDisplayInfo(getSelectedImageScope());
  if (banner) {
    const recentInPool = (ctx?.styleNos || []).filter((no) => (state.styles || []).some((s) => s.style_no === no));
    if (recentInPool.length || activeScopeInfo.storeId || state.styles.length) {
      const ctxScopeInfo = ctx?.imageScope ? getScopeDisplayInfo(ctx.imageScope) : activeScopeInfo;
      const parts = [];
      if (recentInPool.length) {
        parts.push(`第 ② 步刚刚（${esc(ctx?.sourceLabel || '导表')}）导入款号：<strong>${recentInPool.map(esc).join('、')}</strong>`);
      } else if (state.styles.length) {
        parts.push(`当前货盘共 <strong>${state.styles.length}</strong> 款`);
      }
      parts.push(`第 ② 步配图范围：<strong>${esc(ctxScopeInfo.label)}</strong>`);

      banner.classList.remove('hidden');
      banner.innerHTML = `
        <div>💡 ${parts.join(' &nbsp;|&nbsp; ')}</div>
        <div class="inline-row" style="gap:6px;">
          <button type="button" class="btn btn-sm btn-primary" id="bannerSyncBtn">🎯 一键只选第 ② 步款号与店铺</button>
        </div>
      `;
      document.getElementById('bannerSyncBtn')?.addEventListener('click', () => {
        state.fissionManualTouched = false;
        applyImportContextToFissionSelection({ syncStyles: true, syncStores: true, preferLastImport: true });
      });
    } else {
      banner.classList.add('hidden');
      banner.innerHTML = '';
    }
  }

  // 更新生成预览条与生成按钮文案
  if (runBtn) {
    runBtn.textContent = (selectedStyles.length && selectedStores.length)
      ? `⚡ 一键生成任务包 (${selectedStyles.length} 款 × ${selectedStores.length} 店)`
      : '⚡ 一键生成多店差异化任务包';
  }

  if (!summaryEl) return;
  if (!selectedStyles.length || !selectedStores.length) {
    summaryEl.className = 'fission-selection-summary has-warn';
    summaryEl.textContent = '⚠ 请至少勾选 1 个源款号和 1 家目标店铺后再生成任务包。';
    return;
  }

  const missingPairs = [];
  for (const st of selectedStyles) {
    for (const store of selectedStores) {
      if (getStyleStoreImageCount(st, store.id) === 0) {
        missingPairs.push(`${st.style_no} @ ${store.store_name}`);
      }
    }
  }
  const totalTasks = selectedStyles.length * selectedStores.length;
  const styleLabel = selectedStyles.slice(0, 4).map((s) => s.style_no).join('、') + (selectedStyles.length > 4 ? ` 等${selectedStyles.length}款` : '');
  const storeLabel = selectedStores.map((s) => s.store_name).join('、');

  if (missingPairs.length) {
    summaryEl.className = 'fission-selection-summary has-warn';
    summaryEl.innerHTML =
      `本次将生成 <strong>${totalTasks} 条</strong>任务：款号【<strong>${esc(styleLabel)}</strong>】 × 店铺【<strong>${esc(storeLabel)}</strong>】` +
      `<br/>⚠ 提示：${missingPairs.slice(0, 4).map(esc).join('；')}${missingPairs.length > 4 ? ` 等 ${missingPairs.length} 组` : ''} 在该店铺下暂无配图（请确认第 ② 步是否选错店铺或忘记扫图）。`;
  } else {
    summaryEl.className = 'fission-selection-summary';
    summaryEl.innerHTML =
      `✓ 即将生成 <strong>${totalTasks} 条</strong>任务：款号【<strong>${esc(styleLabel)}</strong>】 × 店铺【<strong>${esc(storeLabel)}</strong>】（所选「款 × 店」全部配图齐备）`;
  }
}

function updateReleaseButtonLabel() {
  const btn = document.getElementById('releaseAllPassedBtn');
  if (!btn) return;
  const checkedCnt = document.querySelectorAll('.task-row-cb:checked').length;
  btn.textContent = checkedCnt > 0
    ? `🚀 将已勾选草稿一键下发紫鸟队列 (${checkedCnt} 条)`
    : '🚀 将勾选/通过风控的草稿一键下发紫鸟队列';
}

function syncStoreFormModeUi() {
  const id = Number(document.getElementById('storeId')?.value || 0);
  const s = id ? state.stores.find((x) => x.id === id) : null;
  const heading = document.getElementById('storeFormHeading');
  const modeHint = document.getElementById('storeFormModeHint');
  const submitBtn = document.getElementById('saveStoreSubmitBtn');
  if (heading) {
    heading.textContent = s ? `编辑紫鸟店铺：${s.store_name}` : '新建紫鸟店铺隔离档案';
  }
  if (modeHint) {
    modeHint.textContent = s ? `当前模式：编辑已有店铺（ID #${s.id}）` : '当前模式：新建紫鸟店铺档案';
  }
  if (submitBtn) {
    submitBtn.textContent = s ? '💾 保存店铺修改' : '✓ 创建并保存店铺';
  }
  const hintInp = document.getElementById('merchantNameHint');
  if (hintInp) {
    hintInp.classList.toggle('input-warn-hint', !String(hintInp.value || '').trim());
  }
}

function renderStores() {
  syncRemoteScanStores();
  renderImageScopeSelect();
  const box = document.getElementById('storesList');
  const filterSel = document.getElementById('filterTaskStore');
  const countPill = document.getElementById('storesCountPill');
  const ribbonSummary = document.getElementById('storesRibbonSummary');
  const editingId = Number(document.getElementById('storeId')?.value || 0);

  if (countPill) countPill.textContent = String(state.stores.length);
  if (ribbonSummary) {
    const unhinted = state.stores.filter((s) => !String(s.merchant_name_hint || '').trim()).length;
    ribbonSummary.innerHTML = state.stores.length
      ? `已配置 <strong>${state.stores.length}</strong> 家紫鸟店铺 · ${
        unhinted > 0
          ? `<span style="color:var(--warn-ink);font-weight:600;">${unhinted} 家待补防串店校验词</span>`
          : `<span style="color:var(--ok-ink);font-weight:600;">防串店校验词已全覆盖</span>`
      }`
      : '暂未配置店铺，请在右侧创建第 1 家紫鸟店铺档案';
  }

  filterSel.innerHTML = `<option value="">全部店铺</option>` +
    state.stores.map((s) => `<option value="${s.id}">${esc(s.store_name)}</option>`).join('');

  if (!state.stores.length) {
    box.innerHTML = `<p class="muted" style="padding:10px 4px;">暂未添加店铺，请点击上方「＋ 新增店铺」并在右侧保存第 1 家紫鸟店铺档案。</p>`;
    syncStoreFormModeUi();
    renderFissionStoresChecklist(false);
    return;
  }

  box.innerHTML = state.stores.map((s) => {
    const modeLabel = s.brand_mode === 'GENERIC_EXEMPT'
      ? 'Generic 免码'
      : (s.brand_mode === 'BRAND_EXEMPT' ? `品牌免码(${s.brand_name})` : `品牌+UPC码池(${s.brand_name})`);
    const hasHint = Boolean(String(s.merchant_name_hint || '').trim());
    const isEditing = editingId > 0 && editingId === s.id;
    return `
      <div class="store-rail-card ${isEditing ? 'is-editing' : ''}">
        <button type="button" class="store-rail-select-btn" onclick="editStore(${s.id})" title="点击在右侧编辑该店铺参数">
          <div class="store-rail-name-row">
            <span class="store-rail-name">${esc(s.store_name)}</span>
            ${isEditing ? '<span class="badge badge-info">编辑中</span>' : ''}
          </div>
          <div class="store-rail-badges">
            <span class="badge badge-ok">${esc(modeLabel)}</span>
            <span class="badge ${hasHint ? 'badge-ok' : 'badge-warn'}">${hasHint ? `🛡️ ${esc(s.merchant_name_hint)}` : '⚠ 未填校验词'}</span>
          </div>
        </button>
        <div class="store-rail-meta">
          <span class="store-rail-mask" title="${esc(s.sku_mask)}">${esc(s.sku_mask || '自动分配掩码')}</span>
          <span style="flex-shrink:0;">备货 ${Number(s.handling_time || 5)} 天</span>
        </div>
        <div class="muted" style="font-size:11.5px;margin:0;word-break:break-all;">
          目录: <code>${esc(s.bridge_dir || s.store_token)}</code>
        </div>
        <div class="store-rail-actions">
          <button type="button" class="btn btn-sm btn-soft btn-copy-dir" onclick="copyStoreBridgeDir(${s.id})">📂 复制紫鸟绑定目录</button>
          <button type="button" class="btn btn-sm btn-danger" onclick="removeStore(${s.id})">删</button>
        </div>
      </div>
    `;
  }).join('');

  syncStoreFormModeUi();
  renderFissionStoresChecklist(true);
}

window.copyText = function (txt) {
  navigator.clipboard.writeText(txt);
  alert('已复制: ' + txt);
};

window.copyStoreBridgeDir = function (storeId) {
  const s = state.stores.find((x) => x.id === storeId);
  if (!s) return;
  const dir = String(s.bridge_dir || s.store_token || '').trim();
  navigator.clipboard.writeText(dir);
  showLiveResultToast({
    ok: true,
    title: `已复制【${s.store_name}】专属绑定目录`,
    body: `请仅粘入【${s.store_name}】的紫鸟插件，严禁贴给其他店铺！${s.merchant_name_hint ? '' : '（建议点左侧卡片填写防串店校验词开启卖家名硬锁）'}`
  });
};

window.editStore = function (id) {
  const s = state.stores.find((x) => x.id === id);
  if (!s) return;
  document.getElementById('storeId').value = s.id;
  document.getElementById('storeName').value = s.store_name;
  document.getElementById('merchantNameHint').value = s.merchant_name_hint || '';
  document.getElementById('brandMode').value = s.brand_mode;
  document.getElementById('brandName').value = s.brand_name;
  document.getElementById('riskMode').value = s.risk_mode;
  document.getElementById('skuMask').value = s.sku_mask;
  document.getElementById('copyAngle').value = s.copy_angle || '';
  document.getElementById('handlingTime').value = s.handling_time;
  document.getElementById('shippingTemplate').value = s.shipping_template;
  document.getElementById('stockMin').value = s.stock_min;
  document.getElementById('stockMax').value = s.stock_max;
  renderStores();
};

window.removeStore = async function (id) {
  if (!confirm('确认删除该店铺及其关联待执行任务？')) return;
  const data = await api(`/api/stores/${id}`, { method: 'DELETE' });
  state.stores = data.stores;
  if (Number(document.getElementById('storeId')?.value || 0) === id) {
    document.getElementById('resetStoreFormBtn')?.click();
  }
  renderStores();
  await loadTasks();
};

async function loadStyles() {
  const data = await api('/api/styles');
  state.styles = data.styles || [];
  document.getElementById('stylesCountLabel').textContent = state.styles.length;
  const modeCntEl = document.getElementById('modeExcelStylesCount');
  if (modeCntEl) modeCntEl.textContent = state.styles.length;

  const tbody = document.getElementById('stylesTableBody');

  if (!state.styles.length) {
    tbody.innerHTML = `<tr><td colspan="9" class="muted">当前货盘为空，请在上方导入 Excel/目录，或切到「📝 在线填款录入」填写后点击「🚀 一键生成表格并导入货盘」。</td></tr>`;
    renderFissionStylesChecklist(false);
    return;
  }

  tbody.innerHTML = state.styles.map((s) => {
    const colors = JSON.parse(s.colors_json || '[]');
    const sizes = JSON.parse(s.sizes_json || '[]');
    const warnings = JSON.parse(s.image_warnings_json || '[]');
    const imageMap = JSON.parse(s.image_map_json || '{}');

    const activeScope = getSelectedImageScope();
    const activeStoreId = activeScope.startsWith('STORE:') ? Number(activeScope.slice(6)) : 0;
    let totalImgs = 0;
    const colorSummaryParts = [];
    let resolvedProductDir = '';
    const perStoreStats = [];

    const orderedStores = activeStoreId
      ? state.stores.filter((st) => st.id === activeStoreId)
      : state.stores;

    for (const st of orderedStores) {
      const storeColors = imageMap[String(st.id)];
      let storeCnt = 0;
      if (storeColors && typeof storeColors === 'object') {
        for (const [colName, slots] of Object.entries(storeColors)) {
          const cnt = Array.isArray(slots) ? slots.length : 0;
          if (cnt > 0) {
            storeCnt += cnt;
            if (!totalImgs) colorSummaryParts.push(`${colName}:${cnt}`);
            if (!resolvedProductDir && slots[0]?.fullPath) {
              const p = String(slots[0].fullPath);
              const parts = p.split(/[\\/]/);
              if (parts.length >= 3) {
                resolvedProductDir = parts.slice(0, -2).join('\\');
              }
            }
          }
        }
      }
      totalImgs += storeCnt;
      perStoreStats.push({ storeName: st.store_name, count: storeCnt });
    }
    if (!orderedStores.length) {
      for (const storeColors of Object.values(imageMap)) {
        if (!storeColors || typeof storeColors !== 'object') continue;
        for (const [colName, slots] of Object.entries(storeColors)) {
          const cnt = Array.isArray(slots) ? slots.length : 0;
          if (cnt > 0) {
            totalImgs += cnt;
            colorSummaryParts.push(`${colName}:${cnt}`);
          }
        }
        if (totalImgs > 0) break;
      }
    }

    const displayImgDir = resolvedProductDir || s.image_root_dir || '';
    const summaryText = colorSummaryParts.length ? ` (${colorSummaryParts.join(' / ')})` : '';
    const imgBadge = warnings.length
      ? `<span class="badge badge-warn" title="${esc(warnings.join('\n'))}">⚠ ${warnings.length}项提醒${totalImgs ? ` · 已扫${totalImgs}张` : ''}</span>`
      : (totalImgs > 0
        ? `<span class="badge badge-ok" title="${esc(displayImgDir)}">✓ 已配图 ${totalImgs}张${esc(summaryText)}</span>`
        : `<span class="badge badge-info">未绑目录</span>`);
    const storePillsHtml = (perStoreStats.length > 1 || (activeStoreId && perStoreStats.length === 1))
      ? `<div class="store-img-pills">${perStoreStats.map((ps) =>
          `<span class="store-img-pill ${ps.count > 0 ? 'store-img-pill-ok' : 'store-img-pill-miss'}">${esc(ps.storeName)}: ${ps.count > 0 ? `✓${ps.count}张` : '未配图'}</span>`
        ).join('')}</div>`
      : '';
    const imgDirEditorHtml = `
      <div class="inline-row" style="margin-top:4px; gap:4px; flex-wrap:nowrap;">
        <input type="text" id="imgDirInput-${s.id}" value="${esc(displayImgDir)}" placeholder="填本款产品图片目录（含颜色文件夹）" style="width:185px; padding:3px 6px; font-size:12px;" />
        <button type="button" class="btn btn-sm" onclick="pickStyleImageDir(${s.id}, this)" title="选择文件夹路径">📂</button>
        <button type="button" class="btn btn-sm" onclick="saveStyleImageDir(${s.id})">保存扫描</button>
      </div>`;

    const refAsin = String(s.reference_asin || '').trim();
    const modeHtml = refAsin
      ? `<div><span class="badge badge-ok">📋 复制ASIN: ${esc(refAsin)}</span></div>`
      : `<div><span class="badge badge-info">🧭 预设类目: ${esc(s.sub_category_id)}</span></div>`;
    const asinEditorHtml = `
      <div class="inline-row" style="margin-top:4px; gap:4px; flex-wrap:nowrap;">
        <input type="text" id="refAsinInput-${s.id}" value="${esc(refAsin)}" placeholder="留空用预设 / 填竞品ASIN" style="width:142px; padding:3px 6px; font-size:12px;" />
        <button type="button" class="btn btn-sm" onclick="saveStyleReferenceAsin(${s.id})">保存</button>
        ${refAsin ? `<button type="button" class="btn btn-sm" onclick="saveStyleReferenceAsin(${s.id}, '')">切回预设</button>` : ''}
      </div>`;
    let extraFacts = {};
    try { extraFacts = JSON.parse(s.extra_facts_json || '{}') || {}; } catch {}
    const styleSummary = [extraFacts.styleName, extraFacts.itemStyle, extraFacts.specialSize].filter(Boolean).join(' · ');
    const styleBadge = styleSummary
      ? `<div class="muted" style="font-size:11.5px;margin-top:2px;">🏷 ${esc(styleSummary)}</div>`
      : '';
    const pkgDims = extraFacts.packageDimensions || {};
    const pkgLenUnitShort = pkgDims.lengthUnit === 'Inches' ? 'in' : 'cm';
    const pkgWtUnitShort = pkgDims.weightUnit === 'Pounds' ? 'lb' : 'kg';
    const pkgBadge = (pkgDims.lengthCm || pkgDims.weightKg)
      ? `<div class="muted" style="font-size:11.5px;margin-top:2px;">📦 ${esc(pkgDims.lengthCm || 22)}×${esc(pkgDims.widthCm || 16)}×${esc(pkgDims.heightCm || 3)}${pkgLenUnitShort} / ${esc(pkgDims.weightKg || 0.15)}${pkgWtUnitShort}</div>`
      : '';
    const copyBadge = extraFacts.hasDirectCopy
      ? `<div style="margin-top:3px;"><span class="badge badge-info">✍ 表格英文直填</span></div>`
      : '';

    let varScopeSummary = '';
    if (extraFacts.hasVariations === false || extraFacts.variationMode === 'NONE') {
      varScopeSummary = `单品无变体${colors[0] ? ` (${colors[0]}${sizes[0] ? `/${sizes[0]}` : ''})` : ''}`;
    } else if (extraFacts.variationMode === 'COLOR_ONLY') {
      varScopeSummary = `仅颜色 · ${colors.length}色 (${colors.slice(0, 4).join('/')})`;
    } else if (extraFacts.variationMode === 'SIZE_ONLY') {
      varScopeSummary = `仅尺码 · ${sizes.length}码 (${sizes.slice(0, 4).join('/')})`;
    } else {
      varScopeSummary = `${colors.length}色 × ${sizes.length}码 (${sizes.slice(0, 4).join('/')})`;
    }

    return `
      <tr>
        <td><strong>${esc(s.style_no)}</strong></td>
        <td>${esc(s.cn_name)}${copyBadge}${styleBadge}${pkgBadge}</td>
        <td>${modeHtml}${asinEditorHtml}</td>
        <td>${esc(s.fabric_normalized)}</td>
        <td>${esc(varScopeSummary)}</td>
        <td><strong>$${Number(s.base_price_usd).toFixed(2)}</strong></td>
        <td><div>${imgBadge}</div>${storePillsHtml}${imgDirEditorHtml}</td>
        <td>${s.task_count || 0} 店</td>
        <td>
          <div class="inline-row" style="gap:4px;">
            <button type="button" class="btn btn-sm" onclick="editStyleInBuilder(${s.id})">✏️ 编辑</button>
            <button type="button" class="btn btn-sm btn-danger" onclick="removeStyle(${s.id})">删除</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  renderFissionStylesChecklist(true);
}

window.saveStyleReferenceAsin = async function (styleId, overrideVal = undefined) {
  const input = document.getElementById(`refAsinInput-${styleId}`);
  const val = overrideVal !== undefined ? String(overrideVal) : String(input?.value || '').trim();
  try {
    const res = await api(`/api/styles/${styleId}`, {
      method: 'PATCH',
      body: { referenceAsin: val }
    });
    const savedAsin = res.style?.reference_asin || '';
    const wBox = document.getElementById('importWarningsBox');
    if (wBox) {
      wBox.classList.remove('hidden');
      wBox.innerHTML = savedAsin
        ? `✓ 已将款号 <strong>${esc(res.style?.style_no)}</strong> 切换为「方案2 · 查竞品 ASIN (${esc(savedAsin)}) 复制商品信息」。若之前已生成过任务，请到 ③ 重新点「一键生成」并「下发紫鸟队列」同步给插件。`
        : `✓ 已将款号 <strong>${esc(res.style?.style_no)}</strong> 切换为「方案1 · 内置预设类目直链 (${esc(res.style?.sub_category_id)})」。若之前已生成过任务，请到 ③ 重新点「一键生成」并「下发紫鸟队列」同步给插件。`;
    }
    await Promise.all([loadStyles(), loadTasks()]);
  } catch (err) {
    alert(err.message);
  }
};

window.pickStyleImageDir = async function (styleId, btnEl) {
  const input = document.getElementById(`imgDirInput-${styleId}`);
  const fallback = document.getElementById('imageRootDirInput')?.value?.trim() || '';
  const chosen = await pickLocalFolder({
    initialDir: input?.value?.trim() || fallback,
    title: '选择本款图片文件夹',
    hintMode: 'singleStyle',
    buttonEl: btnEl
  });
  if (chosen && input) {
    input.value = chosen;
  }
};

window.saveStyleImageDir = async function (styleId) {
  const input = document.getElementById(`imgDirInput-${styleId}`);
  const val = String(input?.value || '').trim();
  try {
    const res = await api(`/api/styles/${styleId}`, {
      method: 'PATCH',
      body: { imageRootDir: val, imageScope: getSelectedImageScope() }
    });
    const wBox = document.getElementById('importWarningsBox');
    if (wBox) {
      wBox.classList.remove('hidden');
      const warns = res.imageWarnings || [];
      wBox.innerHTML = warns.length
        ? `✓ 已更新款号 <strong>${esc(res.style?.style_no)}</strong> 的图片目录并完成同步，提醒：${warns.map(esc).join('；')}`
        : `✓ 已将款号 <strong>${esc(res.style?.style_no)}</strong> 绑定到独立图片目录（<code>${esc(val)}</code>）并同步至紫鸟队列！`;
    }
    await Promise.all([loadStyles(), loadTasks()]);
  } catch (err) {
    alert(err.message);
  }
};

window.removeStyle = async function (id) {
  if (!confirm('确认删除该款号？')) return;
  await api(`/api/styles/${id}`, { method: 'DELETE' });
  await Promise.all([loadStyles(), loadTasks()]);
};

async function loadTasks({ preserveChecked = false } = {}) {
  const checkedIds = preserveChecked
    ? new Set([...document.querySelectorAll('.task-row-cb:checked')].map((el) => Number(el.value)))
    : null;
  const storeId = document.getElementById('filterTaskStore').value;
  const status = document.getElementById('filterTaskStatus').value;
  const qs = new URLSearchParams();
  if (storeId) qs.set('storeId', storeId);
  if (status) qs.set('status', status);

  const data = await api(`/api/tasks?${qs.toString()}`);
  state.tasks = data.tasks || [];
  if (!storeId && !status) {
    liveSync.allTasksCache = state.tasks;
  }
  const unusedBarcodes = data.stats?.barcodeStats?.unused || 0;
  const claimedBarcodes = data.stats?.barcodeStats?.claimed || 0;
  document.getElementById('topBarcodeBadge').textContent =
    `UPC 余量: ${unusedBarcodes} (已核销 ${claimedBarcodes})`;
  const upcBadge = document.getElementById('upcPoolSummaryBadge');
  if (upcBadge) upcBadge.textContent = `余量 ${unusedBarcodes}`;

  const tbody = document.getElementById('tasksTableBody');
  if (!state.tasks.length) {
    tbody.innerHTML = `<tr><td colspan="10" class="muted">暂无裂变任务，请在上方勾选款号与店铺后点击「一键生成多店差异化任务包」。</td></tr>`;
  } else {
    tbody.innerHTML = state.tasks.map((t) => {
      const variants = JSON.parse(t.variants_json || '[]');
      const attr = JSON.parse(t.attributes_json || '{}');
      const modeBadge = attr.referenceAsin
        ? `<div><span class="badge badge-ok">📋 复制 ${esc(attr.referenceAsin)}</span></div>`
        : `<div><span class="badge badge-info">🧭 预设类目</span></div>`;
      const report = JSON.parse(t.guard_report_json || '{}');
      const guardHtml = t.guard_passed
        ? `<span class="badge badge-ok">✓ 通过${report.autoReplacedCount ? ` (已净化${report.autoReplacedCount}处)` : ''}</span>`
        : `<span class="badge badge-err">✕ 拦截 (${report.hardBlockedCount}处违规)</span>`;
      const statusLabelMap = {
        DRAFT: '草稿待下发',
        GUARD_BLOCKED: '风控拦截',
        QUEUED_BUILD: '待紫鸟建档',
        BUILDING: '建档中',
        BUILT_WAITING_IMAGES: '已建档待传图',
        UPLOADING_IMAGES: '传图中',
        COMPLETED: '已上架完结',
        FAILED_SKIPPED: '报错跳过'
      };
      const statusText = statusLabelMap[t.status] || t.status;
      const statusBadgeClass = t.status === 'COMPLETED'
        ? 'badge-ok'
        : (t.status === 'FAILED_SKIPPED' || t.status === 'GUARD_BLOCKED'
          ? 'badge-err'
          : (t.status === 'DRAFT' ? 'badge-warn' : 'badge-info'));
      const themeBadge = t.variation_theme === 'COLOR_NAME'
        ? '<span class="badge badge-info">仅颜色</span>'
        : (t.variation_theme === 'SIZE_NAME'
          ? '<span class="badge badge-info">仅尺码</span>'
          : (!t.variation_theme ? '<span class="badge badge-info">单品</span>' : ''));

      let taskImgCount = 0;
      try {
        const imgMap = JSON.parse(t.image_map_json || '{}') || {};
        const storeImgs = imgMap[String(t.store_id)] || {};
        if (t.variation_theme === 'SIZE_NAME' || !t.variation_theme) {
          const fc = String(attr?.fixedColor?.cnColor || '').trim();
          const slots = (fc && storeImgs[fc]) || storeImgs['__DEFAULT__'] || (Object.keys(storeImgs).length === 1 ? Object.values(storeImgs)[0] : []);
          taskImgCount = Array.isArray(slots) ? slots.length : 0;
        } else {
          const seenCols = new Set();
          for (const v of variants) {
            const k = v.cnColor || '__DEFAULT__';
            if (seenCols.has(k)) continue;
            seenCols.add(k);
            const slots = storeImgs[v.cnColor] || storeImgs['__DEFAULT__'] || [];
            if (Array.isArray(slots)) taskImgCount += slots.length;
          }
        }
      } catch {}
      const imgPill = taskImgCount > 0
        ? `<span class="badge badge-ok">🖼 ${taskImgCount}图</span>`
        : `<span class="badge badge-warn">⚠ 无图</span>`;
      const diag = parseTaskDiagnostic(t);
      const outcome = classifyTaskOutcomeDisplay(t, diag);
      const hasDiag = Boolean(diag?.category || t.error_message);
      const outcomeBannerHtml = outcome.kind === 'ok'
        ? `<div class="result-banner-inline result-ok" title="${esc(outcome.shortReason)}">${esc(outcome.badgeText)}</div>`
        : (outcome.kind === 'err'
          ? `<div class="result-banner-inline result-err" title="${esc(outcome.shortReason)}">${esc(outcome.badgeText)}</div>`
          : '');
      const diagHintHtml = (() => {
        if (diag && diag.category && diag.category !== 'OK') {
          return `<div class="muted" style="color:#b91c1c;margin-top:3px;font-size:11.5px;"><strong>${esc(diag.categoryLabel)}</strong>${diag.summary ? `：${esc(diag.summary.slice(0, 48))}` : ''}</div>`;
        }
        if (t.error_message) {
          return `<div class="muted" style="color:#dc2626;margin-top:3px;font-size:11.5px;">${esc(t.error_message.slice(0, 64))}</div>`;
        }
        return '';
      })();
      const isRecentGen = state.lastGeneratedTaskKeys.has(`${t.store_id}:${t.style_no}`);
      const rowOutcomeCls = outcome.kind === 'ok' ? 'task-row-ok' : (outcome.kind === 'err' ? 'task-row-err' : '');
      const isChecked = checkedIds ? checkedIds.has(t.id) : (t.guard_passed && t.status === 'DRAFT');
      return `
        <tr class="${[isRecentGen ? 'task-row-recent' : '', rowOutcomeCls].filter(Boolean).join(' ')}">
          <td><input type="checkbox" class="task-row-cb" value="${t.id}" ${isChecked ? 'checked' : ''} /></td>
          <td><strong>${esc(t.store_name)}</strong>${isRecentGen ? ' <span class="badge badge-ok">新生成</span>' : ''}</td>
          <td>
            <div><span class="badge badge-dark">#${t.id}</span> <strong>${esc(t.style_no)}</strong></div>
            ${t.cn_name ? `<div class="muted" style="font-size:11.5px;margin-top:2px;">${esc(t.cn_name)}</div>` : ''}
            ${modeBadge}
          </td>
          <td><code>${esc(t.parent_sku)}</code></td>
          <td><span class="badge badge-info">${t.size_mode === 'BRA_BAND_CUP' ? '文胸罩杯双控件' : '字母码 Alpha'}</span> ${themeBadge}</td>
          <td title="${esc(t.en_title)}">${esc(t.en_title.slice(0, 56))}...</td>
          <td>${variants.length} 子体 / $${Number(variants[0]?.priceUsd || 0).toFixed(2)}<div style="margin-top:3px;">${imgPill}</div></td>
          <td>${guardHtml}</td>
          <td>
            ${outcomeBannerHtml}
            <div><span class="badge ${statusBadgeClass}" title="${esc(t.status)}">${esc(statusText)}</span></div>
            <div class="muted" style="font-size:11px;margin-top:3px;">${esc(formatLocalDateTime(t.updated_at || t.created_at))}</div>
            ${t.parent_asin ? `<div><code>${esc(t.parent_asin)}</code></div>` : ''}
            ${diagHintHtml}
          </td>
          <td>
            <div class="inline-row" style="gap:4px;flex-wrap:wrap;">
              <button class="btn btn-sm" onclick="openTaskModal(${t.id})">审阅/手改</button>
              ${hasDiag ? `<button class="btn btn-sm" onclick="openDiagModal(${t.id})">🔍 诊断</button>` : ''}
              <button class="btn btn-sm btn-danger" onclick="removeTask(${t.id}, '${esc(t.style_no)}', '${esc(t.store_name)}')">删除</button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  const globalTasks = (!storeId && !status) ? state.tasks : (liveSync.allTasksCache.length ? liveSync.allTasksCache : state.tasks);
  updateTopLastResultBadge(globalTasks);
  renderStoreQueueCards(globalTasks);
  renderQueueDiagnosticsTable();
  updateReleaseButtonLabel();
}

function parseTaskDiagnostic(t) {
  if (!t || !t.last_diagnostic_json) return null;
  try {
    const obj = JSON.parse(t.last_diagnostic_json);
    return obj && obj.category ? obj : null;
  } catch {
    return null;
  }
}

function classifyTaskOutcomeDisplay(t, cachedDiag = null) {
  const d = cachedDiag || parseTaskDiagnostic(t);
  const sortTime = String(d?.timestamp || t.completed_at || t.built_at || t.updated_at || t.created_at || '');
  const durStr = d?.durationMs ? `${(d.durationMs / 1000).toFixed(1)}s` : '';

  if (t.status === 'FAILED_SKIPPED') {
    return {
      kind: 'err',
      badgeText: '❌ 执行失败已跳过',
      shortReason: d?.summary || t.error_message || '网页表单校验报错',
      sortTime
    };
  }
  if (t.status === 'GUARD_BLOCKED') {
    return {
      kind: 'err',
      badgeText: '❌ 合规风控拦截',
      shortReason: t.error_message || '命中内衣三合一敏感词规则',
      sortTime
    };
  }
  if (d && d.category && d.category !== 'OK') {
    return {
      kind: 'err',
      badgeText: d.dryRun ? '❌ 演练失败' : '❌ 执行异常',
      shortReason: d.summary || t.error_message || d.categoryLabel || '未通过校验',
      sortTime
    };
  }
  if (t.error_message) {
    return {
      kind: 'err',
      badgeText: '❌ 执行失败',
      shortReason: t.error_message,
      sortTime
    };
  }
  if (t.status === 'COMPLETED') {
    return {
      kind: 'ok',
      badgeText: `✅ 上架成功${t.parent_asin ? ` (${t.parent_asin})` : ''}`,
      shortReason: t.parent_asin ? `已配图并回抓 ASIN: ${t.parent_asin}` : '两段式上架与配图已全部完成',
      sortTime
    };
  }
  if (t.status === 'BUILT_WAITING_IMAGES' || t.status === 'UPLOADING_IMAGES') {
    return {
      kind: 'ok',
      badgeText: `✅ 建档成功${durStr ? ` (${durStr})` : ''}`,
      shortReason: '第一棒 6/6 绿灯建档成功，等待/正在执行第二棒配图',
      sortTime
    };
  }
  if (d?.category === 'OK') {
    return {
      kind: 'ok',
      badgeText: d.dryRun
        ? `✅ 演练成功 (6/6${durStr ? ` · ${durStr}` : ''})`
        : `✅ 建档成功${durStr ? ` (${durStr})` : ''}`,
      shortReason: d.summary || '6 大栏目全部绿灯就绪',
      sortTime
    };
  }
  return {
    kind: 'pending',
    badgeText: '⏳ 待执行',
    shortReason: '',
    sortTime
  };
}

function getLatestExecutedTask(tasksList) {
  const executed = (tasksList || [])
    .map((t) => ({ task: t, outcome: classifyTaskOutcomeDisplay(t) }))
    .filter((x) => x.outcome.kind === 'ok' || x.outcome.kind === 'err');
  if (!executed.length) return null;
  executed.sort((a, b) => String(b.outcome.sortTime).localeCompare(String(a.outcome.sortTime)) || (b.task.id - a.task.id));
  return executed[0];
}

function updateTopLastResultBadge(tasksList) {
  const badge = document.getElementById('topLastResultBadge');
  if (!badge) return;
  const latest = getLatestExecutedTask(tasksList);
  if (!latest) {
    badge.classList.add('hidden');
    liveSync.topLastTaskId = 0;
    return;
  }
  const { task, outcome } = latest;
  liveSync.topLastTaskId = task.id;
  badge.classList.remove('hidden', 'pill-result-idle', 'pill-result-ok', 'pill-result-err');
  badge.classList.add(outcome.kind === 'ok' ? 'pill-result-ok' : 'pill-result-err');
  badge.textContent = outcome.kind === 'ok'
    ? `✅ 最近成功: #${task.id} ${task.styleNo || task.style_no} (${task.store_name || ''})`
    : `❌ 最近失败: #${task.id} ${task.styleNo || task.style_no} (${task.store_name || ''})`;
  badge.title = `${outcome.badgeText} · ${outcome.shortReason}（点击查看诊断详情）`;
}

function showLiveResultToast({ ok, title, body, taskId = 0 }) {
  const stack = document.getElementById('liveToastStack');
  if (!stack) return;
  while (stack.children.length >= 4) {
    stack.firstElementChild?.remove();
  }
  const toast = document.createElement('div');
  toast.className = `live-toast ${ok ? 'toast-ok' : 'toast-err'}`;
  toast.innerHTML = `
    <div class="live-toast-head">
      <span>${esc(title)}</span>
      <button type="button" class="live-toast-close" title="关闭">✕</button>
    </div>
    ${body ? `<div class="live-toast-body">${esc(body)}</div>` : ''}
    <div class="live-toast-actions">
      <span class="muted" style="font-size:11px;">${new Date().toTimeString().slice(0, 8)}</span>
      ${taskId ? `<button type="button" class="btn btn-sm toast-diag-btn">🔍 查看原因 / 详情</button>` : ''}
    </div>
  `;
  toast.querySelector('.live-toast-close')?.addEventListener('click', () => toast.remove());
  toast.querySelector('.toast-diag-btn')?.addEventListener('click', () => {
    toast.remove();
    if (taskId) openDiagModal(taskId);
  });
  stack.appendChild(toast);
  if (ok) {
    setTimeout(() => {
      if (toast.isConnected) toast.remove();
    }, 12000);
  }
}

function buildTaskLiveFingerprint(t) {
  const d = parseTaskDiagnostic(t);
  return `${t.status}|${d?.timestamp || ''}|${t.error_message || ''}|${t.completed_at || ''}|${t.built_at || ''}`;
}

function hasAnyOpenModal() {
  return ['licenseOverlay', 'taskModal', 'diagModal', 'folderPickerModal', 'blueprintEditorModal', 'scanJsonModal'].some((id) => {
    const el = document.getElementById(id);
    return el && !el.classList.contains('hidden');
  });
}

async function pollLiveTaskUpdates() {
  if (liveSync.inFlight || !state.license?.valid) return;
  if (document.visibilityState !== 'visible' || hasAnyOpenModal()) return;
  liveSync.inFlight = true;
  try {
    const data = await api('/api/tasks');
    await refreshBlueprints().catch(() => {});
    const allTasks = data.tasks || [];
    liveSync.allTasksCache = allTasks;
    const ind = document.getElementById('liveSyncIndicator');
    if (ind) {
      ind.textContent = `🟢 自动同步 · ${new Date().toTimeString().slice(0, 8)}`;
    }

    const sigParts = [];
    const nextMap = new Map();
    const changedOutcomes = [];

    for (const t of allTasks) {
      const fp = buildTaskLiveFingerprint(t);
      nextMap.set(t.id, fp);
      sigParts.push(`${t.id}:${fp}`);
      if (liveSync.initialized) {
        const prevFp = liveSync.fingerprints.get(t.id);
        if (prevFp !== undefined && prevFp !== fp) {
          const outcome = classifyTaskOutcomeDisplay(t);
          if (outcome.kind === 'ok' || outcome.kind === 'err') {
            changedOutcomes.push({ task: t, outcome });
          }
        }
      }
    }

    const allSig = sigParts.join('||');
    liveSync.fingerprints = nextMap;

    if (!liveSync.initialized) {
      liveSync.initialized = true;
      liveSync.lastAllSignature = allSig;
      updateTopLastResultBadge(allTasks);
      return;
    }

    if (allSig !== liveSync.lastAllSignature) {
      liveSync.lastAllSignature = allSig;
      updateTopLastResultBadge(allTasks);

      for (const { task, outcome } of changedOutcomes.slice(0, 3)) {
        const isOk = outcome.kind === 'ok';
        showLiveResultToast({
          ok: isOk,
          title: `${isOk ? '✅ 任务成功' : '❌ 任务失败'} · #${task.id} ${task.style_no}（${task.store_name}）`,
          body: `${outcome.badgeText}${outcome.shortReason ? `：${outcome.shortReason}` : ''}`,
          taskId: task.id
        });
      }

      if (changedOutcomes.length) {
        const latest = changedOutcomes[changedOutcomes.length - 1];
        document.title = `${latest.outcome.kind === 'ok' ? '✅' : '❌'} #${latest.task.id} ${latest.task.style_no} - ${liveSync.baseTitle}`;
      }

      await loadTasks({ preserveChecked: true });
      const activeLookup = document.getElementById('tab-lookup')?.classList.contains('active');
      if (activeLookup) {
        await loadSkuLookup();
      }
    }
  } catch {
    // 静默忽略单次轮询超时，等待下个周期自动恢复
  } finally {
    liveSync.inFlight = false;
  }
}

function startLiveTaskResultPolling() {
  if (liveSync.timerId) return;
  pollLiveTaskUpdates().catch(() => {});
  liveSync.timerId = setInterval(() => {
    pollLiveTaskUpdates().catch(() => {});
  }, 5000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      pollLiveTaskUpdates().catch(() => {});
    }
  });
  window.addEventListener('focus', () => {
    if (document.title !== liveSync.baseTitle) {
      setTimeout(() => { document.title = liveSync.baseTitle; }, 2500);
    }
  });
}

function formatDiagEnvShort(diag) {
  const env = diag?.clientEnv;
  const parts = [];
  if (env?.chromeVersion) parts.push(`Chrome ${env.chromeVersion}`);
  if (env?.cpuCores || env?.ramGb) parts.push(`${env.cpuCores || '-'}核/${env.ramGb || '-'}G`);
  if (env?.netType) parts.push(`${env.netType}${env.rttMs ? `(${env.rttMs}ms)` : ''}`);
  if (diag?.wasHiddenDuringRun) parts.push('⚠曾最小化/切页');
  return parts.join(' · ') || '暂无环境指纹';
}

function buildPlainDiagnosticReport(t) {
  const d = parseTaskDiagnostic(t);
  const env = d?.clientEnv || {};
  const lines = [
    `【任务诊断报告 #${t.id} · ${t.store_name || ''} · ${t.style_no || ''}】`,
    `父SKU: ${t.parent_sku || '-'} | 当前状态: ${t.status}`,
    d ? `触发阶段: ${d.dryRun ? '演练(DRY_RUN)' : (d.stage || 'BUILD')} | 耗时: ${d.durationMs ? `${(d.durationMs / 1000).toFixed(1)}s` : '-'}` : '',
    d ? `错误归类: ${d.categoryLabel}` : (t.error_message ? `错误信息: ${t.error_message}` : ''),
    d?.summary ? `原因摘要: ${d.summary}` : '',
    d?.suggestion ? `排查建议: ${d.suggestion}` : '',
    d ? `窗口状态: ${d.wasHiddenDuringRun ? '⚠ 运行期间曾被最小化或切走标签页' : '保持激活未最小化'}` : '',
    env.chromeVersion || env.cpuCores
      ? `电脑与网络环境: ${env.platform || ''} | Chrome ${env.chromeVersion || '-'} | ${env.cpuCores || '-'}核/${env.ramGb || '-'}GB | 屏幕 ${env.screen || '-'} | 网络 ${env.netType || '-'} 下行${env.downlinkMbps || '-'}Mbps RTT:${env.rttMs || '-'}ms`
      : '',
    d?.pageUrl ? `当时页面: ${d.pageUrl}` : '',
    (d?.failedTabs || []).length ? `红标栏目: ${d.failedTabs.join(' | ')}` : '',
    (d?.fieldErrors || []).length ? `具体报错字段:\n  - ${d.fieldErrors.join('\n  - ')}` : '',
    (d?.selfHeal?.roundsAttempted > 0)
      ? `终检自愈: 复检 ${d.selfHeal.roundsAttempted} 轮，修复动作 [${(d.selfHeal.repairedTabs || []).join(', ')}]`
      : '',
    (d?.warnings || []).length ? `完整告警:\n  - ${d.warnings.join('\n  - ')}` : '',
    !d && t.error_message ? `原始错误: ${t.error_message}` : '',
    `记录时间: ${d?.timestamp || t.updated_at || ''}`
  ];
  return lines.filter(Boolean).join('\n');
}

function renderQueueDiagnosticsTable() {
  const tbody = document.getElementById('queueDiagTableBody');
  if (!tbody) return;
  const mode = document.getElementById('diagFilterSelect')?.value || 'ISSUES';

  const rows = (state.tasks || []).filter((t) => {
    const d = parseTaskDiagnostic(t);
    const hasIssue = Boolean(
      t.error_message ||
      t.status === 'FAILED_SKIPPED' ||
      t.status === 'GUARD_BLOCKED' ||
      (d && (d.severity !== 'ok' || (d.warnings || []).length > 0))
    );
    if (mode === 'ISSUES') return hasIssue;
    return Boolean(d || t.error_message || t.status === 'FAILED_SKIPPED' || t.status === 'GUARD_BLOCKED');
  });

  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="muted">${mode === 'ISSUES' ? '当前暂无任务报错或异常告警（所有演练/运行均正常）。' : '暂无已收集的电脑/网络执行记录，在紫鸟插件运行一次演练或正式上架后会自动回传至此。'}</td></tr>`;
    return;
  }

  tbody.innerHTML = rows.map((t) => {
    const d = parseTaskDiagnostic(t);
    const catLabel = d?.categoryLabel || (t.status === 'GUARD_BLOCKED' ? '🛡 内衣风控红线拦截' : '📝 任务异常');
    const badgeCls = d?.severity === 'ok' ? 'badge-ok' : (d?.severity === 'warn' ? 'badge-warn' : 'badge-err');
    const summaryText = d?.summary || t.error_message || '未知异常';
    const suggestionText = d?.suggestion || '';
    const durText = d?.durationMs ? `${(d.durationMs / 1000).toFixed(1)}s` : '—';
    const timeText = formatLocalDateTime(d?.timestamp || t.updated_at);
    const envShort = formatDiagEnvShort(d);
    const canRequeue = t.guard_passed && ['FAILED_SKIPPED', 'DRAFT'].includes(t.status);

    return `
      <tr>
        <td><strong>${esc(t.store_name)}</strong></td>
        <td>
          <div><span class="badge badge-dark">#${t.id}</span> <strong>${esc(t.style_no)}</strong></div>
          <div class="muted" style="font-size:11px;"><code>${esc(t.parent_sku)}</code></div>
        </td>
        <td>
          <span class="badge ${badgeCls}">${esc(catLabel)}</span>
          ${d?.dryRun ? '<div class="muted" style="font-size:11px;margin-top:2px;">(演练记录)</div>' : ''}
        </td>
        <td style="max-width:340px;">
          <div style="font-weight:600;color:var(--text);">${esc(summaryText)}</div>
          ${suggestionText ? `<div class="muted" style="font-size:11.5px;margin-top:2px;">💡 ${esc(suggestionText)}</div>` : ''}
        </td>
        <td style="font-size:12px;">${esc(envShort)}</td>
        <td style="font-size:12px;white-space:nowrap;">${esc(durText)}<div class="muted" style="font-size:11px;">${esc(timeText)}</div></td>
        <td>
          <div class="inline-row" style="gap:4px;flex-wrap:wrap;">
            <button type="button" class="btn btn-sm" onclick="openDiagModal(${t.id})">🔍 详情</button>
            ${canRequeue ? `<button type="button" class="btn btn-sm btn-primary" onclick="requeueTask(${t.id})">🔄 重跑</button>` : ''}
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

let activeDiagTaskId = 0;

window.openDiagModal = function (taskId) {
  const t = (state.tasks || []).find((x) => x.id === Number(taskId))
    || (liveSync.allTasksCache || []).find((x) => x.id === Number(taskId));
  if (!t) return;
  activeDiagTaskId = t.id;
  const d = parseTaskDiagnostic(t);
  const titleEl = document.getElementById('diagModalTitle');
  const contentEl = document.getElementById('diagModalContent');
  const requeueBtn = document.getElementById('requeueFromDiagBtn');

  if (titleEl) {
    titleEl.textContent = `🩺 任务诊断详情：#${t.id} ${t.style_no}（${t.store_name}）`;
  }

  const sevCls = d?.severity === 'ok' ? 'diag-ok' : (d?.severity === 'warn' ? 'diag-warn' : 'diag-err');
  const env = d?.clientEnv || {};
  const fieldErrs = d?.fieldErrors || [];
  const warns = d?.warnings || [];

  if (contentEl) {
    contentEl.innerHTML = `
      <div class="diag-summary-box ${sevCls}">
        <div><strong>分类结论：</strong>${esc(d?.categoryLabel || (t.error_message ? '⚠ 异常记录' : '正常'))} ${d?.dryRun ? '（演练不提交模式）' : ''}</div>
        <div style="margin-top:4px;"><strong>原因摘要：</strong>${esc(d?.summary || t.error_message || '无')}</div>
        ${d?.suggestion ? `<div style="margin-top:4px;"><strong>处理建议：</strong>${esc(d.suggestion)}</div>` : ''}
      </div>

      <div class="diag-env-grid">
        <div class="diag-env-item"><strong>耗时 / 阶段：</strong>${d?.durationMs ? `${(d.durationMs / 1000).toFixed(1)} 秒` : '—'} · ${esc(d?.stage || t.status)}</div>
        <div class="diag-env-item"><strong>窗口可见性：</strong>${d ? (d.wasHiddenDuringRun ? '<span style="color:#b91c1c;font-weight:700;">⚠ 运行时曾最小化或切页</span>' : '<span style="color:#166534;">✓ 全程保持未最小化</span>') : '—'}</div>
        <div class="diag-env-item"><strong>电脑配置：</strong>${esc(env.platform || '-')} · Chrome ${esc(env.chromeVersion || '-')} · ${env.cpuCores || '-'}核 / ${env.ramGb || '-'}GB</div>
        <div class="diag-env-item"><strong>代理网络与屏幕：</strong>${esc(env.netType || '-')} (下行 ${env.downlinkMbps || '-'}Mbps / RTT ${env.rttMs || '-'}ms) · ${esc(env.screen || '-')}</div>
      </div>

      ${d?.pageUrl ? `<div class="muted" style="margin-top:8px;word-break:break-all;font-size:12px;"><strong>页面 URL：</strong><code>${esc(d.pageUrl)}</code></div>` : ''}

      ${fieldErrs.length ? `
        <div style="margin-top:10px;">
          <strong>具体报错字段 / 红框提示：</strong>
          <ul class="diag-list">${fieldErrs.map((fe) => `<li><code>${esc(fe)}</code></li>`).join('')}</ul>
        </div>
      ` : ''}

      ${d?.selfHeal?.roundsAttempted ? `
        <div style="margin-top:10px;font-size:12.5px;">
          <strong>自动终检自愈记录：</strong>复检 ${d.selfHeal.roundsAttempted} 轮，执行动作 [${esc((d.selfHeal.repairedTabs || []).join(', '))}]，残余红标 [${esc((d.selfHeal.remainingErrorTabs || []).join(' | ') || '无')}]
        </div>
      ` : ''}

      ${warns.length ? `
        <div style="margin-top:10px;">
          <strong>完整告警日志：</strong>
          <ul class="diag-list">${warns.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>
        </div>
      ` : ''}
    `;
  }

  if (requeueBtn) {
    const canRequeue = t.guard_passed && ['FAILED_SKIPPED', 'DRAFT'].includes(t.status);
    requeueBtn.classList.toggle('hidden', !canRequeue);
  }
  document.getElementById('diagModal')?.classList.remove('hidden');
};

window.requeueTask = async function (taskId) {
  const res = await api('/api/tasks/release', { method: 'POST', body: { taskIds: [Number(taskId)] } });
  if (res.released) {
    alert('已重新放行该任务到紫鸟队列，请在紫鸟插件点「↻ 刷新读取最新队列」后重试！');
  } else {
    alert('该任务未通过合规风控检查，请先点「审阅/手改」修正后再放行。');
  }
  await loadTasks();
};

function renderStoreQueueCards(tasksSource = null) {
  const box = document.getElementById('storeQueueCards');
  if (!state.stores.length) {
    box.innerHTML = `<p class="muted">暂无店铺数据</p>`;
    return;
  }
  const sourceTasks = Array.isArray(tasksSource) ? tasksSource : state.tasks;
  box.innerHTML = state.stores.map((s) => {
    const stTasks = sourceTasks.filter((t) => t.store_id === s.id);
    const countBy = (code) => stTasks.filter((t) => t.status === code).length;
    const safeBridgeJs = String(s.bridge_dir || '').replace(/\\/g, '\\\\');
    const latest = getLatestExecutedTask(stTasks);
    const latestHtml = latest
      ? `<div class="store-last-result ${latest.outcome.kind === 'ok' ? 'ok' : 'err'}" onclick="openDiagModal(${latest.task.id})" title="点击查看诊断报告详情">
          <strong>${latest.outcome.kind === 'ok' ? '✅ 最近成功' : '❌ 最近失败'}：#${latest.task.id} ${esc(latest.task.style_no)}</strong>
          <div>${esc(latest.outcome.badgeText)}${latest.outcome.shortReason ? ` · ${esc(latest.outcome.shortReason.slice(0, 44))}` : ''}</div>
        </div>`
      : `<div class="store-last-result muted">⏳ 尚无在本机执行过演练/上架的回执</div>`;
    return `
      <div class="card queue-store-card">
        <div class="section-head">
          <strong>${esc(s.store_name)}</strong>
          <button class="btn btn-sm btn-primary" onclick="copyStoreBridgeDir(${s.id})">📂 复制紫鸟绑定目录</button>
        </div>
        <p class="muted" style="word-break:break-all;">本地直通目录: <code>${esc(s.bridge_dir || s.store_token)}</code></p>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:6px; margin-top:8px; font-size:13px;">
          <div>第一棒·待建档: <strong>${countBy('QUEUED_BUILD')}</strong></div>
          <div>第一棒·建档中: <strong>${countBy('BUILDING')}</strong></div>
          <div>第二棒·待配图: <strong>${countBy('BUILT_WAITING_IMAGES') + countBy('UPLOADING_IMAGES')}</strong></div>
          <div>✅ 已完结回写: <strong style="color:var(--ok-ink)">${countBy('COMPLETED')}</strong></div>
          <div style="grid-column:1/-1; color:var(--danger);">⚠ 单款报错跳过: <strong>${countBy('FAILED_SKIPPED')}</strong></div>
        </div>
        ${latestHtml}
      </div>
    `;
  }).join('');
}

window.removeTask = async function (id, styleNo, storeName) {
  if (!confirm(`确认删除任务「${storeName} · ${styleNo}」吗？\n删除后会同步从紫鸟队列中移除，不再执行。`)) return;
  await api(`/api/tasks/${id}`, { method: 'DELETE' });
  await Promise.all([loadStyles(), loadTasks(), loadSkuLookup()]);
};

window.openTaskModal = function (id) {
  const t = state.tasks.find((x) => x.id === id);
  if (!t) return;
  document.getElementById('editTaskId').value = t.id;
  document.getElementById('modalTitle').textContent = `审阅任务 [${t.store_name}] - 原款号 ${t.style_no} (父SKU: ${t.parent_sku})`;
  let taskAttributes = {};
  try { taskAttributes = JSON.parse(t.attributes_json || '{}'); } catch {}
  const titlePolicy = taskAttributes.titlePolicy || {};
  document.getElementById('editEnTitleLabel').textContent = '英文商品名称 (Item Name, ≤' + (Number(titlePolicy.maxChars) || 75) + ' 字符)';
  document.getElementById('editEnHighlightsWrap').classList.toggle('hidden', titlePolicy.hasHighlights === false);
  document.getElementById('editEnTitle').value = t.en_title;
  document.getElementById('editEnHighlights').value = t.en_highlights || '';
  document.getElementById('editEnBullets').value = JSON.parse(t.en_bullets_json || '[]').join('\n');
  document.getElementById('editEnDesc').value = t.en_description;
  document.getElementById('editEnSearchTerms').value = t.en_search_terms;

  const rep = JSON.parse(t.guard_report_json || '{}');
  const lines = [];
  if (rep.replacements?.length) {
    lines.push('【已自动净化项】: ' + rep.replacements.map((r) => `${r.field} "${r.label}" → "${r.replacedWith}"`).join('；'));
  }
  if (rep.hardBlocks?.length) {
    lines.push('【硬拦截待删除项】: ' + rep.hardBlocks.map((b) => `${b.field} 命中 "${b.label}"`).join('；'));
  }
  if (!lines.length) lines.push('✓ 内衣三合一风控体检全部绿灯通过（零 TRO 商标词 / 零 EPA 杀菌词 / 零成人标触发词）');
  document.getElementById('modalGuardReport').textContent = lines.join('\n');

  const variants = JSON.parse(t.variants_json || '[]');
  document.getElementById('modalVariantsPreview').innerHTML =
    `<strong>子体变体矩阵 (${variants.length} 个子体)：</strong><br/>` +
    variants.map((v) =>
      `<code>${esc(v.childSku)}</code> | ${esc(v.cnColor)}→${esc(v.enColor)}(${esc(v.colorMap)}) | ${esc(v.rawSize)} [${esc(v.sizeInfo?.mode || '')}] | <strong>$${Number(v.priceUsd).toFixed(2)}</strong> | 库存:${v.stockQty} | ${v.gtinExempt ? '免UPC' : 'UPC:' + esc(v.barcode)}`
    ).join('<br/>');

  document.getElementById('taskModal').classList.remove('hidden');
};

function formatLocalDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16).replace('T', ' ');
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function renderSkuTaskStatusBadge(status) {
  switch (status) {
    case 'COMPLETED':
      return '<span class="badge badge-ok">✓ 已上架</span>';
    case 'BUILT_WAITING_IMAGES':
    case 'UPLOADING_IMAGES':
      return '<span class="badge badge-ok">✓ 已建档</span>';
    case 'QUEUED_BUILD':
    case 'BUILDING':
      return '<span class="badge badge-info">排队中</span>';
    case 'GUARD_BLOCKED':
      return '<span class="badge badge-err">风控拦截</span>';
    case 'FAILED_SKIPPED':
      return '<span class="badge badge-err">报错跳过</span>';
    default:
      return '<span class="badge badge-warn">草稿未提交</span>';
  }
}

function formatSkuDateCell(m) {
  const isSucceeded = ['BUILT_WAITING_IMAGES', 'UPLOADING_IMAGES', 'COMPLETED'].includes(m.task_status);
  const doneAt = isSucceeded ? (m.completed_at || m.built_at) : '';
  return doneAt
    ? `<span style="color:#166534;font-weight:600;">上架 ${esc(formatLocalDateTime(doneAt))}</span>`
    : `<span class="muted">生成 ${esc(formatLocalDateTime(m.created_at))}</span>`;
}

function setAllSkuGroupsExpanded(expand) {
  const body = document.getElementById('skuLookupBody');
  if (!body) return;
  body.querySelectorAll('tr.sku-parent-row').forEach((tr) => {
    const key = tr.dataset.groupKey;
    if (expand && key) state.skuExpandedGroups.add(key);
    else if (key) state.skuExpandedGroups.delete(key);
    const btn = tr.querySelector('.sku-toggle-btn');
    if (btn) {
      btn.textContent = expand ? '▼' : '▶';
      btn.setAttribute('aria-expanded', expand ? 'true' : 'false');
    }
  });
  body.querySelectorAll('tr.sku-child-row').forEach((tr) => {
    tr.classList.toggle('hidden', !expand);
  });
}

async function loadSkuLookup() {
  const q = document.getElementById('skuSearchInput').value.trim();
  const statusFilter = document.getElementById('skuStatusFilter')?.value || '';
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (statusFilter) params.set('status', statusFilter);
  const qs = params.toString();

  const exportLink = document.getElementById('exportSkuMappingsLink');
  if (exportLink) {
    exportLink.href = `/api/sku-mappings/export.xlsx${qs ? `?${qs}` : ''}`;
  }

  const data = await api(`/api/sku-mappings${qs ? `?${qs}` : ''}`);
  const body = document.getElementById('skuLookupBody');
  const list = data.mappings || [];
  if (!list.length) {
    body.innerHTML = `<tr><td colspan="8" class="muted">暂无匹配的 SKU 映射记录</td></tr>`;
    return;
  }

  // 按店铺 + 父 SKU 归组，默认折叠所有子体；搜索具体单号时自动展开命中父组
  const groups = new Map();
  for (const m of list) {
    const key = `${m.store_id}::${m.parent_sku || m.seller_sku}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(m);
  }

  const rowsHtml = [];
  for (const [key, items] of groups.entries()) {
    const children = items.filter((x) => !x.is_parent);
    const parent = items.find((x) => x.is_parent) || {
      ...children[0],
      seller_sku: children[0].parent_sku || children[0].seller_sku,
      is_parent: 1,
      asin: ''
    };
    const isExpanded = Boolean(q) || state.skuExpandedGroups.has(key);
    if (q) state.skuExpandedGroups.add(key);

    rowsHtml.push(`
      <tr class="sku-parent-row" data-group-key="${esc(key)}">
        <td>
          <button type="button" class="sku-toggle-btn" aria-expanded="${isExpanded ? 'true' : 'false'}" title="展开/收起子体">${isExpanded ? '▼' : '▶'}</button>${esc(parent.store_name)}
        </td>
        <td><code>${esc(parent.seller_sku)}</code> <span class="badge badge-info">父</span> <span class="muted">(${children.length}子体)</span></td>
        <td>${renderSkuTaskStatusBadge(parent.task_status)}</td>
        <td>${parent.asin ? `<code>${esc(parent.asin)}</code>` : '<span class="muted">待回写</span>'}</td>
        <td><strong>${esc(parent.style_no)}</strong></td>
        <td class="muted">${children.length ? `共 ${children.length} 个子体` : '—'}</td>
        <td>$${Number(parent.price_usd).toFixed(2)} / ${esc(parent.barcode || '免码')}</td>
        <td>${formatSkuDateCell(parent)}</td>
      </tr>
    `);

    for (const c of children) {
      rowsHtml.push(`
        <tr class="sku-child-row${isExpanded ? '' : ' hidden'}" data-parent-group="${esc(key)}">
          <td class="sku-child-indent"><span class="sku-tree-branch">└</span>${esc(c.store_name)}</td>
          <td><code>${esc(c.seller_sku)}</code></td>
          <td>${renderSkuTaskStatusBadge(c.task_status)}</td>
          <td>${c.asin ? `<code>${esc(c.asin)}</code>` : '<span class="muted">待回写</span>'}</td>
          <td><strong>${esc(c.style_no)}</strong></td>
          <td>${esc(c.cn_color)} (${esc(c.en_color)}) / ${esc(c.raw_size)}</td>
          <td>$${Number(c.price_usd).toFixed(2)} / ${esc(c.barcode || '免码')}</td>
          <td>${formatSkuDateCell(c)}</td>
        </tr>
      `);
    }
  }

  body.innerHTML = rowsHtml.join('');
}

const folderPickerState = {
  inited: false,
  resolve: null,
  currentDir: '',
  parentDir: '',
  selectedDir: '',
  folders: [],
  images: [],
  imagesTruncated: false,
  hintMode: ''
};

function formatFileSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function initFolderPickerModal() {
  if (folderPickerState.inited) return;
  folderPickerState.inited = true;

  const modal = document.getElementById('folderPickerModal');
  const closeBtn = document.getElementById('folderPickerCloseBtn');
  const cancelBtn = document.getElementById('folderPickerCancelBtn');
  const confirmBtn = document.getElementById('folderPickerConfirmBtn');
  const upBtn = document.getElementById('folderPickerUpBtn');
  const mkdirBtn = document.getElementById('folderPickerMkdirBtn');
  const goBtn = document.getElementById('folderPickerGoBtn');
  const pathInp = document.getElementById('folderPickerPathInput');
  const filterInp = document.getElementById('folderPickerFilterInput');
  const listEl = document.getElementById('folderPickerList');
  const crumbsEl = document.getElementById('folderPickerCrumbs');
  const quickEl = document.getElementById('folderPickerQuickBar');
  const statusEl = document.getElementById('folderPickerStatus');
  const previewEl = document.getElementById('folderPickerSelectedPreview');
  const lightbox = document.getElementById('folderPickerLightbox');
  const lightboxImg = document.getElementById('folderPickerLightboxImg');
  const lightboxName = document.getElementById('folderPickerLightboxName');
  const lightboxClose = document.getElementById('folderPickerLightboxClose');
  if (!modal) return;

  const closeLightbox = () => {
    if (lightbox) lightbox.classList.add('hidden');
    if (lightboxImg) lightboxImg.removeAttribute('src');
  };

  const openLightbox = (imgPath, imgName) => {
    if (!lightbox || !lightboxImg || !imgPath) return;
    lightboxImg.src = `/api/fs/preview-image?path=${encodeURIComponent(imgPath)}`;
    if (lightboxName) lightboxName.textContent = imgName || imgPath;
    lightbox.classList.remove('hidden');
  };

  const finishPick = (chosenPath) => {
    closeLightbox();
    modal.classList.add('hidden');
    const resolver = folderPickerState.resolve;
    folderPickerState.resolve = null;
    if (resolver) resolver(chosenPath || '');
  };

  const updatePreview = () => {
    const val = folderPickerState.selectedDir || folderPickerState.currentDir || '';
    if (previewEl) {
      previewEl.textContent = val;
      previewEl.title = val;
    }
  };

  const renderFolderRows = () => {
    if (!listEl) return;
    const q = String(filterInp?.value || '').trim().toLowerCase();
    const visibleFolders = q
      ? folderPickerState.folders.filter((f) => f.name.toLowerCase().includes(q))
      : folderPickerState.folders;
    const visibleImages = q
      ? folderPickerState.images.filter((img) => img.name.toLowerCase().includes(q))
      : folderPickerState.images;

    if (!visibleFolders.length && !visibleImages.length) {
      const hasAny = folderPickerState.folders.length || folderPickerState.images.length;
      listEl.innerHTML = `<div class="muted" style="padding:20px;text-align:center;">${
        hasAny ? '未找到匹配该关键词的文件夹或图片，可点击上方「＋ 新建文件夹」或清空筛选' : '当前目录无子文件夹，也未发现图片文件（.jpg / .jpeg / .png / .webp / .gif / .bmp）'
      }</div>`;
      return;
    }

    const sections = [];
    if (visibleFolders.length) {
      if (visibleImages.length) {
        sections.push(`<div class="fp-section-label">📁 子文件夹 (${visibleFolders.length})</div>`);
      }
      sections.push(visibleFolders.map((f) => {
        const isSel = folderPickerState.selectedDir === f.path;
        const badges = [];
        if (f.subDirCount > 0) badges.push(`<span class="fp-badge">${f.subDirCount} 个子目录</span>`);
        if (f.imageCount > 0) badges.push(`<span class="fp-badge fp-badge-img">🖼 ${f.imageCount} 张图</span>`);
        if (f.xlsxCount > 0) badges.push(`<span class="fp-badge fp-badge-xls">📊 ${f.xlsxCount} 表格</span>`);
        return `
          <div class="fp-row ${isSel ? 'selected' : ''}" role="option" aria-selected="${isSel ? 'true' : 'false'}" data-path="${esc(f.path)}">
            <div class="fp-row-name"><span>📁</span><span>${esc(f.name)}</span></div>
            <div class="fp-row-right">
              ${badges.join('')}
              <button type="button" class="btn btn-sm fp-enter-btn" data-path="${esc(f.path)}">进入 →</button>
            </div>
          </div>
        `;
      }).join(''));
    }

    if (visibleImages.length) {
      if (!visibleFolders.length) {
        let tipText = `💡 本层无下级子文件夹，共找到 ${visibleImages.length} 张图片，点击缩略图可放大预览。`;
        if (folderPickerState.hintMode === 'globalRoot') {
          tipText = '💡 当前已进入底层实拍图文件夹。选「全局图片总目录」建议点击上方路径里的「产品图片」或「ziniao browser」退回上级再点「✓ 选择此文件夹」。';
        } else if (folderPickerState.hintMode === 'singleStyle') {
          tipText = `💡 本层直接放有 ${visibleImages.length} 张图片：若本款有多个颜色文件夹（如黑色/红色），请点「⬆ 上一级」退回款号层再确认；若只有单色/单品，可直接选本层。`;
        }
        sections.push(`<div class="fp-level-tip">${tipText}</div>`);
      }
      sections.push(`<div class="fp-section-label">🖼 本层图片预览（${visibleImages.length} 张${folderPickerState.imagesTruncated ? '，仅展示前 60 张' : ''} · 点击可放大）</div>`);
      sections.push(`<div class="fp-images-grid">${visibleImages.map((img) => `
        <button type="button" class="fp-img-card" data-img-path="${esc(img.path)}" data-img-name="${esc(img.name)}" title="点击放大预览 ${esc(img.name)}">
          <img class="fp-img-thumb" loading="lazy" decoding="async" src="/api/fs/preview-image?path=${encodeURIComponent(img.path)}" alt="${esc(img.name)}" />
          <span class="fp-img-name">${esc(img.name)}</span>
          <span class="fp-img-meta">${esc(formatFileSize(img.sizeBytes))}</span>
        </button>
      `).join('')}</div>`);
    }

    listEl.innerHTML = sections.join('');
  };

  const loadDirectory = async (dirPath) => {
    if (statusEl) statusEl.textContent = '正在读取本地目录...';
    try {
      const qs = dirPath ? `?dir=${encodeURIComponent(dirPath)}` : '';
      const data = await api(`/api/fs/list-dirs${qs}`);
      folderPickerState.currentDir = data.currentDir || '';
      folderPickerState.parentDir = data.parentDir || '';
      folderPickerState.selectedDir = data.currentDir || '';
      folderPickerState.folders = Array.isArray(data.folders) ? data.folders : [];
      folderPickerState.images = Array.isArray(data.images) ? data.images : [];
      folderPickerState.imagesTruncated = Boolean(data.imagesTruncated);

      if (pathInp) pathInp.value = folderPickerState.currentDir;
      if (filterInp) filterInp.value = '';
      if (upBtn) upBtn.disabled = !folderPickerState.parentDir;

      if (quickEl) {
        const chips = [];
        for (const qr of (data.quickRoots || [])) {
          chips.push(`<button type="button" class="fp-chip fp-chip-highlight" data-dir="${esc(qr.path)}">⭐ ${esc(qr.label)}</button>`);
        }
        for (const drv of (data.drives || [])) {
          chips.push(`<button type="button" class="fp-chip" data-dir="${esc(drv)}">💽 ${esc(drv.replace(/\\$/, ''))}</button>`);
        }
        quickEl.innerHTML = chips.join('');
      }

      if (crumbsEl) {
        const crumbs = Array.isArray(data.breadcrumbs) ? data.breadcrumbs : [];
        crumbsEl.innerHTML = crumbs.map((c, idx) =>
          `${idx > 0 ? '<span class="fp-crumb-sep">›</span>' : ''}<button type="button" class="fp-crumb" data-dir="${esc(c.path)}">${esc(c.name)}</button>`
        ).join('');
      }

      const cs = data.currentSummary || {};
      const parts = [`当前目录共 ${folderPickerState.folders.length} 个子文件夹`];
      if (cs.imageCount > 0) parts.push(`含 ${cs.imageCount} 张图片`);
      if (cs.xlsxCount > 0) parts.push(`含 ${cs.xlsxCount} 个表格`);
      if (data.truncated) parts.push('仅显示前 250 个，可用筛选框快速定位');
      parts.push('单击选中，双击或点「进入 →」打开下一级');
      if (statusEl) statusEl.textContent = parts.join(' · ');

      renderFolderRows();
      updatePreview();
    } catch (err) {
      if (statusEl) statusEl.textContent = `⚠ ${err.message}`;
    }
  };

  modal._loadDirectory = loadDirectory;

  closeBtn?.addEventListener('click', () => finishPick(''));
  cancelBtn?.addEventListener('click', () => finishPick(''));
  modal.addEventListener('click', (e) => {
    if (e.target === modal) finishPick('');
  });
  confirmBtn?.addEventListener('click', () => {
    finishPick(folderPickerState.selectedDir || folderPickerState.currentDir || '');
  });
  upBtn?.addEventListener('click', () => {
    if (folderPickerState.parentDir) loadDirectory(folderPickerState.parentDir);
  });
  goBtn?.addEventListener('click', () => {
    const val = String(pathInp?.value || '').trim();
    if (val) loadDirectory(val);
  });
  pathInp?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const val = String(pathInp.value || '').trim();
      if (val) loadDirectory(val);
    }
  });
  filterInp?.addEventListener('input', renderFolderRows);
  quickEl?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-dir]');
    if (btn) loadDirectory(btn.dataset.dir);
  });
  crumbsEl?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-dir]');
    if (btn) loadDirectory(btn.dataset.dir);
  });
  lightboxClose?.addEventListener('click', closeLightbox);
  lightbox?.addEventListener('click', (e) => {
    if (e.target === lightbox) {
      e.stopPropagation();
      closeLightbox();
    }
  });

  listEl?.addEventListener('click', (e) => {
    const imgCard = e.target.closest('.fp-img-card');
    if (imgCard) {
      openLightbox(imgCard.dataset.imgPath, imgCard.dataset.imgName);
      return;
    }
    const enterBtn = e.target.closest('.fp-enter-btn');
    if (enterBtn) {
      e.stopPropagation();
      loadDirectory(enterBtn.dataset.path);
      return;
    }
    const row = e.target.closest('.fp-row');
    if (!row) return;
    folderPickerState.selectedDir = row.dataset.path;
    listEl.querySelectorAll('.fp-row').forEach((r) => {
      const sel = r === row;
      r.classList.toggle('selected', sel);
      r.setAttribute('aria-selected', sel ? 'true' : 'false');
    });
    updatePreview();
  });
  listEl?.addEventListener('dblclick', (e) => {
    const row = e.target.closest('.fp-row');
    if (row) loadDirectory(row.dataset.path);
  });
  mkdirBtn?.addEventListener('click', async () => {
    const name = prompt(`在「${folderPickerState.currentDir}」下新建文件夹名称：`, '');
    if (!name || !name.trim()) return;
    try {
      const res = await api('/api/fs/mkdir', {
        method: 'POST',
        body: { parentDir: folderPickerState.currentDir, folderName: name.trim() }
      });
      if (res.path) await loadDirectory(res.path);
    } catch (err) {
      alert(err.message);
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (lightbox && !lightbox.classList.contains('hidden')) {
      closeLightbox();
      return;
    }
    if (!modal.classList.contains('hidden')) {
      finishPick('');
    }
  });
}

async function pickLocalFolder({ initialDir = '', title = '请选择本地文件夹', hintMode = '' } = {}) {
  initFolderPickerModal();
  const modal = document.getElementById('folderPickerModal');
  const titleEl = document.getElementById('folderPickerTitle');
  if (!modal || !modal._loadDirectory) return '';
  folderPickerState.hintMode = hintMode;
  if (titleEl) titleEl.textContent = `📂 ${title}`;
  modal.classList.remove('hidden');
  await modal._loadDirectory(initialDir);
  return await new Promise((resolve) => {
    if (folderPickerState.resolve) folderPickerState.resolve('');
    folderPickerState.resolve = resolve;
  });
}

function bindEvents() {
  // 页签切换
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
      if (btn.dataset.tab === 'blueprints') {
        renderBlueprintCenter();
        refreshBlueprints().catch(() => {});
        window.openSubCatTab?.();
      } else if (btn.dataset.tab === 'fission') {
        renderFissionStylesChecklist(true);
        renderFissionStoresChecklist(true);
        if (!state.fissionManualTouched) {
          applyImportContextToFissionSelection({ preferLastImport: true });
        } else {
          updateFissionSelectionSummary();
        }
      }
    });
  });

  document.getElementById('gotoFissionBtn').addEventListener('click', () => {
    document.querySelector('.tab[data-tab="fission"]').click();
  });

  // 离线授权激活
  document.getElementById('copyMachineBtn').addEventListener('click', () => {
    copyText(document.getElementById('machineIdText').textContent);
  });

  document.getElementById('activateBtn').addEventListener('click', async () => {
    const token = document.getElementById('licenseTokenInput').value.trim();
    const msgEl = document.getElementById('licenseActivateMsg');
    msgEl.textContent = '';
    try {
      const res = await fetch('/api/license/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token })
      }).then((r) => r.json());
      if (!res.ok) {
        msgEl.textContent = res.error || '激活失败';
        return;
      }
      await checkLicenseAndBoot();
    } catch (err) {
      msgEl.textContent = err.message;
    }
  });

  // 店铺表单
  document.getElementById('storeForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const payload = {
        id: Number(document.getElementById('storeId').value || 0),
        store_name: document.getElementById('storeName').value,
        folder_alias: '',
        merchant_name_hint: document.getElementById('merchantNameHint').value,
        brand_mode: document.getElementById('brandMode').value,
        brand_name: document.getElementById('brandName').value,
        risk_mode: document.getElementById('riskMode').value,
        sku_mask: document.getElementById('skuMask').value,
        copy_angle: document.getElementById('copyAngle').value,
        handling_time: Number(document.getElementById('handlingTime').value),
        shipping_template: document.getElementById('shippingTemplate').value,
        stock_min: Number(document.getElementById('stockMin').value),
        stock_max: Number(document.getElementById('stockMax').value)
      };
      const data = await api('/api/stores', { method: 'POST', body: payload });
      state.stores = data.stores;
      const savedStore = state.stores.find((s) =>
        (payload.id && s.id === payload.id) || s.store_name === payload.store_name
      );
      if (savedStore) {
        window.editStore(savedStore.id);
      } else {
        document.getElementById('resetStoreFormBtn').click();
      }
      showLiveResultToast({
        ok: true,
        title: payload.id ? `已保存【${payload.store_name}】修改` : `已新增紫鸟店铺【${payload.store_name}】`,
        body: '左侧店铺列表、SKU 掩码与防串店校验状态已实时同步。'
      });
    } catch (err) {
      alert(err.message);
    }
  });

  document.getElementById('resetStoreFormBtn').addEventListener('click', () => {
    document.getElementById('storeForm').reset();
    document.getElementById('storeId').value = '';
    document.getElementById('handlingTime').value = '5';
    renderStores();
    document.getElementById('storeName')?.focus();
  });

  document.getElementById('newStoreQuickBtn')?.addEventListener('click', () => {
    document.getElementById('resetStoreFormBtn')?.click();
  });

  document.getElementById('merchantNameHint')?.addEventListener('input', syncStoreFormModeUi);

  document.getElementById('previewSkuBtn').addEventListener('click', async () => {
    const mask = document.getElementById('skuMask').value;
    const data = await api('/api/stores/preview-sku', { method: 'POST', body: { sku_mask: mask } });
    document.getElementById('skuPreviewHint').textContent = '示例生成结果: ' + data.samples.join(' , ');
  });

  // 条码导入
  document.getElementById('importBarcodesBtn').addEventListener('click', async () => {
    try {
      const rawText = document.getElementById('barcodeInput').value;
      const res = await api('/api/barcodes/import', { method: 'POST', body: { rawText } });
      document.getElementById('barcodeImportMsg').textContent =
        `新增 ${res.inserted} 个，跳过重复 ${res.duplicateSkipped} 个，格式不符 ${res.invalidCount} 个`;
      document.getElementById('barcodeInput').value = '';
      document.getElementById('topBarcodeBadge').textContent =
        `UPC 余量: ${res.stats.unused} (已核销 ${res.stats.claimed})`;
      const upcBadge = document.getElementById('upcPoolSummaryBadge');
      if (upcBadge) upcBadge.textContent = `余量 ${res.stats.unused}`;
    } catch (err) {
      alert(err.message);
    }
  });

  // Excel 导入
  document.getElementById('importExcelBtn').addEventListener('click', async () => {
    const fileInput = document.getElementById('excelFileInput');
    const file = fileInput.files?.[0];
    if (!file) return alert('请先选择 Excel 或 CSV 文件');
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      const fileBase64 = btoa(bin);

      const res = await api('/api/import/excel', {
        method: 'POST',
        body: {
          fileName: file.name,
          fileBase64,
          imageRootDir: document.getElementById('imageRootDirInput').value.trim(),
          imageScope: getSelectedImageScope(),
          defaultSubCategoryId: document.getElementById('importSubCatSelect').value
        }
      });

      const importedNos = res.importedStyleNos || [];
      const ctx = recordLastImportContext({
        styleNos: importedNos,
        imageScope: res.imageScope || getSelectedImageScope(),
        sourceLabel: `Excel 表 (${file.name})`
      });
      const scopeInfo = getScopeDisplayInfo(ctx.imageScope);
      const wBox = document.getElementById('importWarningsBox');
      if (res.warnings?.length) {
        wBox.classList.remove('hidden');
        wBox.innerHTML = `<strong>导入成功 (${res.importedCount} 款${importedNos.length ? `：${importedNos.map(esc).join('、')}` : ''}) · 当前配图范围【${esc(scopeInfo.label)}】，检测到以下提醒：</strong><br/>` +
          res.warnings.map(esc).join('<br/>');
      } else {
        wBox.classList.remove('hidden');
        wBox.innerHTML = `✓ 成功导入 ${res.importedCount} 款商品${importedNos.length ? `（${importedNos.map(esc).join('、')}）` : ''}，配图范围【<strong>${esc(scopeInfo.label)}</strong>】，全部本地颜色图片包校验通过！`;
      }
      await loadStyles();
      applyImportContextToFissionSelection({ syncStyles: true, syncStores: true, preferLastImport: true });
    } catch (err) {
      alert(err.message);
    }
  });

  async function persistImageScopeAndDir(scopeVal, dirVal, extra = {}) {
    const scope = String(scopeVal || 'ALL_STORES').trim();
    const val = String(dirVal || '').trim();
    try {
      const res = await api('/api/settings', {
        method: 'POST',
        body: { imageScope: scope, globalImageRootDir: val, ...extra }
      });
      if (res?.settings) state.settings = res.settings;
    } catch {}
  }

  function syncFissionAfterScopeChange(nextScope) {
    if (state.lastImportContext) {
      const info = getScopeDisplayInfo(nextScope);
      state.lastImportContext.imageScope = info.scope;
      state.lastImportContext.storeId = info.storeId;
      state.lastImportContext.storeName = info.storeName;
      try { sessionStorage.setItem(LAST_IMPORT_CTX_KEY, JSON.stringify(state.lastImportContext)); } catch {}
    }
    const preserve = Boolean(state.fissionManualTouched);
    renderFissionStoresChecklist(preserve);
    if (!preserve) {
      applyImportContextToFissionSelection({ syncStyles: false, syncStores: true, preferLastImport: false });
    }
  }

  document.getElementById('imageScopeSelect')?.addEventListener('change', async (e) => {
    const scope = e.target.value;
    const inp = document.getElementById('imageRootDirInput');
    const sel = document.getElementById('imageScopeSelect');
    updateImageScopeHint(scope);

    if (scope === 'ALL_STORES') {
      const nextDir = state.settings?.ziniaoBrowserRoot || inp?.value?.trim() || '';
      if (inp) inp.value = nextDir;
      syncBuilderCardImageDirsForScope(scope, nextDir);
      await persistImageScopeAndDir(scope, nextDir);
      await loadStyles();
      syncFissionAfterScopeChange(scope);
      return;
    }

    if (scope.startsWith('STORE:')) {
      const st = (state.stores || []).find((x) => `STORE:${x.id}` === scope);
      const nextDir = st?.image_dir || st?.store_root_dir || state.settings?.ziniaoBrowserRoot || inp?.value?.trim() || '';
      if (inp) inp.value = nextDir;
      syncBuilderCardImageDirsForScope(scope, nextDir);
      await persistImageScopeAndDir(scope, nextDir);
      await loadStyles();
      syncFissionAfterScopeChange(scope);
      return;
    }

    // CUSTOM 模式：恢复已记忆的自定义外部目录；若首次切换尚未设置，清空原店铺路径并自动弹出选择窗
    const savedCustom = String(state.settings?.customImageRootDir || '').trim();
    if (savedCustom) {
      if (inp) inp.value = savedCustom;
      syncBuilderCardImageDirsForScope('CUSTOM', savedCustom);
      await persistImageScopeAndDir('CUSTOM', savedCustom, { customImageRootDir: savedCustom });
      await loadStyles();
      return;
    }

    if (inp) {
      inp.value = '';
      inp.placeholder = '请点击右侧「📂 选择路径」或粘贴自定义图库目录...';
    }
    syncBuilderCardImageDirsForScope('CUSTOM', '');
    await persistImageScopeAndDir('CUSTOM', '');

    const chosen = await pickLocalFolder({
      initialDir: '',
      title: '选择自定义外部图库目录（可点上方盘符切换到任意目录）',
      hintMode: 'globalRoot',
      buttonEl: sel
    });
    if (chosen && inp) {
      inp.value = chosen;
      const inferred = inferImageScopeForPath(chosen);
      if (inferred === 'CUSTOM') {
        syncBuilderCardImageDirsForScope('CUSTOM', chosen);
        await persistImageScopeAndDir('CUSTOM', chosen, { customImageRootDir: chosen });
      } else {
        if (sel) sel.value = inferred;
        updateImageScopeHint(inferred);
        syncBuilderCardImageDirsForScope(inferred, chosen);
        await persistImageScopeAndDir(inferred, chosen);
      }
    }
    await loadStyles();
  });

  document.getElementById('imageRootDirInput')?.addEventListener('change', async (e) => {
    const val = String(e.target.value || '').trim();
    const nextScope = val ? inferImageScopeForPath(val) : (document.getElementById('imageScopeSelect')?.value || 'CUSTOM');
    const sel = document.getElementById('imageScopeSelect');
    if (sel) sel.value = nextScope;
    updateImageScopeHint(nextScope);
    syncBuilderCardImageDirsForScope(nextScope, val);
    const extra = nextScope === 'CUSTOM' ? { customImageRootDir: val } : {};
    await persistImageScopeAndDir(nextScope, val, extra);
    await loadStyles();
    syncFissionAfterScopeChange(nextScope);
  });

  document.getElementById('pickImageRootBtn')?.addEventListener('click', async (e) => {
    const inp = document.getElementById('imageRootDirInput');
    const chosen = await pickLocalFolder({
      initialDir: inp?.value?.trim() || '',
      title: '选择全局图片总目录（紫鸟总目录或大类图库目录）',
      hintMode: 'globalRoot',
      buttonEl: e.currentTarget
    });
    if (chosen && inp) {
      inp.value = chosen;
      const nextScope = inferImageScopeForPath(chosen);
      const sel = document.getElementById('imageScopeSelect');
      if (sel) sel.value = nextScope;
      updateImageScopeHint(nextScope);
      syncBuilderCardImageDirsForScope(nextScope, chosen);
      const extra = nextScope === 'CUSTOM' ? { customImageRootDir: chosen } : {};
      await persistImageScopeAndDir(nextScope, chosen, extra);
      await loadStyles();
      syncFissionAfterScopeChange(nextScope);
    }
  });

  document.getElementById('pickProductDirBtn')?.addEventListener('click', async (e) => {
    const inp = document.getElementById('productDirInput');
    const chosen = await pickLocalFolder({
      initialDir: inp?.value?.trim() || document.getElementById('imageRootDirInput')?.value?.trim() || '',
      title: '选择「表 + 图放一起」的产品目录',
      hintMode: 'productDir',
      buttonEl: e.currentTarget
    });
    if (chosen && inp) inp.value = chosen;
  });

  document.getElementById('pickZiniaoRootBtn')?.addEventListener('click', async (e) => {
    const inp = document.getElementById('ziniaoBrowserRoot');
    const chosen = await pickLocalFolder({
      initialDir: inp?.value?.trim() || '',
      title: '选择紫鸟各店铺本地主目录 (ziniao browser)',
      hintMode: 'ziniaoRoot',
      buttonEl: e.currentTarget
    });
    if (chosen && inp) inp.value = chosen;
  });

  document.getElementById('rescanImagesBtn').addEventListener('click', async () => {
    try {
      const dir = document.getElementById('imageRootDirInput').value.trim();
      const imageScope = getSelectedImageScope();
      const res = await api('/api/styles/rescan-images', {
        method: 'POST',
        body: { imageRootDir: dir, imageScope }
      });
      if (res.imageRootDir && !dir) {
        document.getElementById('imageRootDirInput').value = res.imageRootDir;
      }
      state.builderProducts.forEach((bp, idx) => {
        if (bp.open !== false && (String(bp.imageDir || '').trim() || String(bp.styleNo || '').trim())) {
          inspectBuilderProductImages(idx, { force: true, showFeedback: true }).catch(() => {});
        }
      });
      if (!res.rescannedStyles) {
        const draftCount = (state.builderProducts || []).length;
        alert(
          `当前「已入库货盘」里有 0 款商品（下方在线填款区里的 ${draftCount} 张卡片是未入库草稿），因此本次扫描 0 款。\n\n` +
          `👉 操作步骤：\n` +
          `1. 删掉多余的测试草稿，把要上架款的必填项填完；\n` +
          `2. 点击蓝色按钮「🚀 一键生成表格并导入货盘」（或切到「导入 Excel」导入表格）；\n` +
          `3. 入库时会自动扫描全部图片！以后新增或更换图片后，再点此按钮即可重新扫描。`
        );
      } else {
        alert(`已重新扫描 ${res.rescannedStyles} 款并自动同步进紫鸟队列目录，共 ${res.warningCount} 条配图提醒`);
      }
      await Promise.all([loadStyles(), loadTasks()]);
    } catch (err) {
      alert(err.message);
    }
  });

  document.getElementById('importProductDirBtn')?.addEventListener('click', async () => {
    const productDir = document.getElementById('productDirInput').value.trim();
    if (!productDir) return alert('请填写包含产品表格和颜色图包的目录路径');
    try {
      const res = await api('/api/import/product-dir', {
        method: 'POST',
        body: {
          productDir,
          imageScope: getSelectedImageScope(),
          defaultSubCategoryId: document.getElementById('importSubCatSelect').value
        }
      });
      const importedNos = res.importedStyleNos || [];
      const ctx = recordLastImportContext({
        styleNos: importedNos,
        imageScope: res.imageScope || getSelectedImageScope(),
        sourceLabel: '产品目录导入'
      });
      const scopeInfo = getScopeDisplayInfo(ctx.imageScope);
      const wBox = document.getElementById('importWarningsBox');
      wBox.classList.remove('hidden');
      wBox.innerHTML = res.warnings?.length
        ? `<strong>已从目录导入 ${res.importedCount} 款（${importedNos.map(esc).join('、')} · 配图范围【${esc(scopeInfo.label)}】），提醒：</strong><br/>` + res.warnings.map(esc).join('<br/>')
        : `✓ 已从产品目录一键导入 ${res.importedCount} 款商品（${importedNos.map(esc).join('、')} · 配图范围【<strong>${esc(scopeInfo.label)}</strong>】）并自动绑定各自颜色图片！`;
      await Promise.all([loadStyles(), loadTasks()]);
      applyImportContextToFissionSelection({ syncStyles: true, syncStores: true, preferLastImport: true });
    } catch (err) {
      alert(err.message);
    }
  });

  // Tab 3 上下文勾选联动与快捷操作
  document.getElementById('fissionStylesChecklist')?.addEventListener('change', (e) => {
    if (e.target.classList?.contains('fission-style-cb')) {
      state.fissionManualTouched = true;
      updateFissionSelectionSummary();
    }
  });
  document.getElementById('fissionStoresChecklist')?.addEventListener('change', (e) => {
    if (e.target.classList?.contains('fission-store-cb')) {
      state.fissionManualTouched = true;
      updateFissionSelectionSummary();
    }
  });
  document.getElementById('fissionSelectRecentStylesBtn')?.addEventListener('click', () => {
    state.fissionManualTouched = false;
    applyImportContextToFissionSelection({ syncStyles: true, syncStores: false, preferLastImport: true });
  });
  document.getElementById('fissionSelectAllStylesBtn')?.addEventListener('click', () => {
    state.fissionManualTouched = true;
    document.querySelectorAll('.fission-style-cb').forEach((cb) => { cb.checked = true; });
    updateFissionSelectionSummary();
  });
  document.getElementById('fissionClearStylesBtn')?.addEventListener('click', () => {
    state.fissionManualTouched = true;
    document.querySelectorAll('.fission-style-cb').forEach((cb) => { cb.checked = false; });
    updateFissionSelectionSummary();
  });
  document.getElementById('fissionSyncScopeStoreBtn')?.addEventListener('click', () => {
    state.fissionManualTouched = false;
    applyImportContextToFissionSelection({ syncStyles: false, syncStores: true, preferLastImport: false });
  });
  document.getElementById('fissionSelectAllStoresBtn')?.addEventListener('click', () => {
    state.fissionManualTouched = true;
    document.querySelectorAll('.fission-store-cb').forEach((cb) => { cb.checked = true; });
    updateFissionSelectionSummary();
  });

  // 一货多店裂变
  document.getElementById('runFissionBtn').addEventListener('click', async () => {
    const styleIds = [...document.querySelectorAll('.fission-style-cb:checked')].map((el) => Number(el.value));
    const storeIds = [...document.querySelectorAll('.fission-store-cb:checked')].map((el) => Number(el.value));
    if (!styleIds.length || !storeIds.length) {
      return alert('请先勾选至少 1 个源款号和 1 家目标店铺');
    }
    const msg = document.getElementById('fissionStatusMsg');
    msg.textContent = '正在执行多店裂变、UPC核销与内衣三合一风控清洗...';
    try {
      const res = await api('/api/fission/generate', { method: 'POST', body: { styleIds, storeIds } });
      state.lastGeneratedTaskKeys = new Set();
      for (const sid of storeIds) {
        for (const stId of styleIds) {
          const st = state.styles.find((x) => x.id === stId);
          if (st) state.lastGeneratedTaskKeys.add(`${sid}:${st.style_no}`);
        }
      }
      // 若下方筛选器筛选了别的店铺或非草稿状态，自动放开以免刚生成的任务看不见
      const fStoreSel = document.getElementById('filterTaskStore');
      const fStatusSel = document.getElementById('filterTaskStatus');
      if (fStoreSel && fStoreSel.value && !storeIds.includes(Number(fStoreSel.value))) {
        fStoreSel.value = '';
      }
      if (fStatusSel && fStatusSel.value && fStatusSel.value !== 'DRAFT') {
        fStatusSel.value = '';
      }
      msg.textContent = `✓ 已生成 ${res.generatedCount} 套店铺任务（风控拦截 ${res.blockedCount} 套），下方已自动勾选可直接点绿色按钮下发！`;
      await Promise.all([loadStyles(), loadTasks(), loadSkuLookup()]);
    } catch (err) {
      msg.textContent = '';
      alert(err.message);
    }
  });

  document.getElementById('selectAllTasksCb').addEventListener('change', (e) => {
    document.querySelectorAll('.task-row-cb').forEach((cb) => { cb.checked = e.target.checked; });
    updateReleaseButtonLabel();
  });

  document.getElementById('tasksTableBody')?.addEventListener('change', (e) => {
    if (e.target.classList?.contains('task-row-cb')) {
      updateReleaseButtonLabel();
    }
  });

  document.getElementById('releaseAllPassedBtn').addEventListener('click', async () => {
    const taskIds = [...document.querySelectorAll('.task-row-cb:checked')].map((el) => Number(el.value));
    if (!taskIds.length) return alert('请先在下方列表勾选要下发紫鸟队列的任务');
    const res = await api('/api/tasks/release', { method: 'POST', body: { taskIds } });
    document.getElementById('fissionStatusMsg').textContent =
      `🚀 已下发 ${res.released} 条任务至各店紫鸟队列` + (res.skippedBlocked ? `（跳过未过风控 ${res.skippedBlocked} 条）` : '');
    await loadTasks();
  });

  document.getElementById('filterTaskStore').addEventListener('change', loadTasks);
  document.getElementById('filterTaskStatus').addEventListener('change', loadTasks);
  document.getElementById('refreshQueueBtn').addEventListener('click', loadTasks);
  document.getElementById('diagFilterSelect')?.addEventListener('change', renderQueueDiagnosticsTable);
  document.getElementById('copyAllDiagBtn')?.addEventListener('click', async () => {
    const issueRows = (state.tasks || []).filter((t) => {
      const d = parseTaskDiagnostic(t);
      return Boolean(t.error_message || t.status === 'FAILED_SKIPPED' || t.status === 'GUARD_BLOCKED' || (d && d.severity !== 'ok'));
    });
    if (!issueRows.length) return alert('当前没有异常或报错记录可复制');
    const txt = issueRows.map(buildPlainDiagnosticReport).join('\n\n------------------------------\n\n');
    await navigator.clipboard.writeText(txt);
    alert(`已复制 ${issueRows.length} 条任务诊断报告，可直接粘贴发给技术支持！`);
  });

  // 弹窗保存
  document.getElementById('closeModalBtn').addEventListener('click', () => {
    document.getElementById('taskModal').classList.add('hidden');
  });
  document.getElementById('closeDiagModalBtn')?.addEventListener('click', () => {
    document.getElementById('diagModal')?.classList.add('hidden');
  });
  document.getElementById('copySingleDiagBtn')?.addEventListener('click', async () => {
    const t = (state.tasks || []).find((x) => x.id === activeDiagTaskId)
      || (liveSync.allTasksCache || []).find((x) => x.id === activeDiagTaskId);
    if (!t) return;
    await navigator.clipboard.writeText(buildPlainDiagnosticReport(t));
    alert('✓ 已复制完整诊断报告，可直接粘贴发送！');
  });
  document.getElementById('topLastResultBadge')?.addEventListener('click', () => {
    if (liveSync.topLastTaskId) openDiagModal(liveSync.topLastTaskId);
  });
  document.getElementById('requeueFromDiagBtn')?.addEventListener('click', async () => {
    if (!activeDiagTaskId) return;
    document.getElementById('diagModal')?.classList.add('hidden');
    await requeueTask(activeDiagTaskId);
  });

  async function saveModalTask(statusOverride) {
    const id = Number(document.getElementById('editTaskId').value);
    try {
      await api('/api/tasks/update', {
        method: 'POST',
        body: {
          id,
          en_title: document.getElementById('editEnTitle').value,
          en_highlights: document.getElementById('editEnHighlightsWrap').classList.contains('hidden') ? '' : document.getElementById('editEnHighlights').value,
          en_bullets: document.getElementById('editEnBullets').value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean),
          en_description: document.getElementById('editEnDesc').value,
          en_search_terms: document.getElementById('editEnSearchTerms').value,
          status: statusOverride
        }
      });
      document.getElementById('taskModal').classList.add('hidden');
      await loadTasks();
    } catch (err) {
      alert(err.message);
    }
  }

  document.getElementById('saveTaskDraftBtn').addEventListener('click', () => saveModalTask(undefined));
  document.getElementById('saveAndQueueTaskBtn').addEventListener('click', () => saveModalTask('QUEUED_BUILD'));

  // SKU 反查与大模型配置
  document.getElementById('skuSearchBtn').addEventListener('click', loadSkuLookup);
  document.getElementById('skuStatusFilter')?.addEventListener('change', loadSkuLookup);
  document.getElementById('expandAllSkuBtn')?.addEventListener('click', () => setAllSkuGroupsExpanded(true));
  document.getElementById('collapseAllSkuBtn')?.addEventListener('click', () => setAllSkuGroupsExpanded(false));
  document.getElementById('skuLookupBody').addEventListener('click', (e) => {
    const parentTr = e.target.closest('tr.sku-parent-row');
    if (!parentTr) return;
    const key = parentTr.dataset.groupKey;
    if (!key) return;
    const expand = !state.skuExpandedGroups.has(key);
    if (expand) state.skuExpandedGroups.add(key);
    else state.skuExpandedGroups.delete(key);
    const btn = parentTr.querySelector('.sku-toggle-btn');
    if (btn) {
      btn.textContent = expand ? '▼' : '▶';
      btn.setAttribute('aria-expanded', expand ? 'true' : 'false');
    }
    document.getElementById('skuLookupBody').querySelectorAll('tr.sku-child-row').forEach((row) => {
      if (row.dataset.parentGroup === key) {
        row.classList.toggle('hidden', !expand);
      }
    });
  });
  document.getElementById('skuSearchInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') loadSkuLookup();
  });

  document.querySelectorAll('.llm-preset').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById('llmBaseUrl').value = btn.dataset.url;
      document.getElementById('llmModel').value = btn.dataset.model;
    });
  });

  document.getElementById('settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    await api('/api/settings', {
      method: 'POST',
      body: {
        llmBaseUrl: document.getElementById('llmBaseUrl').value.trim(),
        llmModel: document.getElementById('llmModel').value.trim(),
        llmApiKey: document.getElementById('llmApiKey').value.trim(),
        minTaskIntervalSec: Number(document.getElementById('minTaskIntervalSec').value),
        maxTaskIntervalSec: Number(document.getElementById('maxTaskIntervalSec').value),
        imageWaitBufferSec: Number(document.getElementById('imageWaitBufferSec').value),
        ziniaoBrowserRoot: document.getElementById('ziniaoBrowserRoot').value.trim()
      }
    });
    document.getElementById('settingsSaveMsg').textContent = '✓ 配置已保存';
    setTimeout(() => { document.getElementById('settingsSaveMsg').textContent = ''; }, 2500);
  });

  bindOnlineBuilderEvents();
  bindSubCatModalEvents();
  bindBlueprintEvents();
}

// ========== Tab 2 方案 A：在线按款填表器（免做表格，支持变体关系、变体标题、免 UPC） ==========
const BUILDER_STORAGE_KEY = 'amz_online_builder_v1';

function renderSubCatPathPreview(subCatId) {
  const preset = state.subCategories.find((s) => s.id === subCatId) || getBlueprintById(subCatId);
  if (!preset) return '';
  const zh = Array.isArray(preset.categoryPathZh) ? preset.categoryPathZh.join(' › ') : '';
  const en = Array.isArray(preset.categoryPath) ? preset.categoryPath.join(' › ') : '';
  if (!zh && !en) return '';
  const hasZh = /[\u4e00-\u9fff]/.test(zh);
  const zhLine = zh
    ? (hasZh || zh !== en
      ? `<div class="path-line"><span class="path-tag">中文路径</span><span>${esc(zh)}</span></div>`
      : `<div class="path-line"><span class="path-tag">中文路径</span><span class="muted">暂未翻译（可在 Tab ⑥「编辑模板」补充）</span></div>`)
    : '';
  return [
    zhLine,
    en ? `<div class="path-line"><span class="path-tag">英文路径</span><span>${esc(en)}</span></div>` : ''
  ].join('');
}

function isBraSubCat(subCatId) {
  const preset = state.subCategories.find((s) => s.id === subCatId);
  if (preset?.defaultSizeMode) return preset.defaultSizeMode === 'AUTO' || preset.defaultSizeMode === 'BRA';
  return ['everyday_bras', 'sports_bras', 'bustiers_corsets'].includes(String(subCatId || ''));
}

function isPantySubCat(subCatId) {
  const preset = state.subCategories.find((s) => s.id === subCatId);
  if (preset?.defaultSizeMode) return preset.defaultSizeMode === 'ALPHA';
  return ['womens_panties', 'shapewear_bodysuits', 'shapewear_thigh_slimmers', 'active_leggings'].includes(String(subCatId || ''));
}

function matchesSubCategoryQuery(cat, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  const hay = [
    cat.label,
    cat.cnName,
    cat.enName,
    cat.browseNodeId,
    ...(Array.isArray(cat.categoryPath) ? cat.categoryPath : []),
    ...(Array.isArray(cat.categoryPathZh) ? cat.categoryPathZh : [])
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return hay.includes(q);
}

function getOrderedCustomSubCategories(list = state.subCategories) {
  return (list || [])
    .map((c, idx) => ({ c, idx }))
    .filter(({ c }) => c && c.isCustom)
    .sort((a, b) => {
      const ta = Number(a.c.createdAt) || 0;
      const tb = Number(b.c.createdAt) || 0;
      if (tb !== ta) return tb - ta;
      return b.idx - a.idx;
    })
    .map(({ c }) => c);
}

function getNewestCustomSubCatIds(limit = 3) {
  return new Set(getOrderedCustomSubCategories(state.subCategories).slice(0, limit).map((c) => c.id));
}

function formatSubCatShortTime(ts) {
  const n = Number(ts);
  if (!n) return '';
  const d = new Date(n);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (v) => String(v).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function buildSubCategorySelectHtml(selId = '', query = '') {
  const rawList = state.subCategories.length
    ? state.subCategories
    : [{ id: 'everyday_bras', label: '日常文胸' }, { id: 'womens_panties', label: '女士内裤' }];
  const list = query ? rawList.filter((s) => matchesSubCategoryQuery(s, query)) : rawList;
  if (!list.length) {
    return '<option value="" disabled>未找到匹配的类目节点</option>';
  }
  const newestIds = getNewestCustomSubCatIds(3);
  const renderOpts = (arr) =>
    arr
      .map((s) => {
        const prefix = s.isCustom && newestIds.has(s.id) ? '[NEW] ' : '';
        return `<option value="${esc(s.id)}" ${s.id === selId ? 'selected' : ''}>${esc(prefix + s.label)}</option>`;
      })
      .join('');
  const bpMap = new Map((state.blueprints || []).map((b) => [b.id, b]));
  if (bpMap.size) {
    const customBps = getOrderedCustomSubCategories(list.filter((s) => bpMap.has(s.id) && !bpMap.get(s.id).isBuiltin));
    const customBpIds = new Set(customBps.map((s) => s.id));
    const scannedRest = list.filter((s) => bpMap.has(s.id) && !bpMap.get(s.id).isBuiltin && !customBpIds.has(s.id));
    const scannedGroup = [...customBps, ...scannedRest];
    const builtinBps = list.filter((s) => bpMap.has(s.id) && bpMap.get(s.id).isBuiltin);
    const plainCustoms = getOrderedCustomSubCategories(list.filter((s) => !bpMap.has(s.id) && s.isCustom));
    const plainPresets = list.filter((s) => !bpMap.has(s.id) && !s.isCustom);
    const plainGroup = [...plainCustoms, ...plainPresets];
    const groups = [];
    if (scannedGroup.length) groups.push(`<optgroup label="📐 自定义 / 已扫描必填模板">${renderOpts(scannedGroup)}</optgroup>`);
    if (builtinBps.length) groups.push(`<optgroup label="📦 内置类目必填模板">${renderOpts(builtinBps)}</optgroup>`);
    if (plainGroup.length) groups.push(`<optgroup label="🏷 仅类目节点（沿用服饰通用表单）">${renderOpts(plainGroup)}</optgroup>`);
    return groups.join('');
  }
  const presets = list.filter((s) => !s.isCustom);
  const customs = getOrderedCustomSubCategories(list);
  const groups = [];
  if (presets.length) groups.push(`<optgroup label="系统预设品类">${renderOpts(presets)}</optgroup>`);
  if (customs.length) groups.push(`<optgroup label="自定义新增品类">${renderOpts(customs)}</optgroup>`);
  return groups.join('');
}

function buildBlueprintTemplateOptionsHtml(selId = '') {
  const bps = state.blueprints || [];
  if (!bps.length) return '<option value="everyday_bras">女士日常文胸</option>';
  const customBps = bps.filter((b) => !b.isBuiltin);
  const builtinBps = bps.filter((b) => b.isBuiltin);
  const renderOpts = (arr) =>
    arr.map((b) => `<option value="${esc(b.id)}" ${b.id === selId ? 'selected' : ''}>${esc(b.label || b.id)}${b.categoryPathZh?.length ? ' · '+esc(b.categoryPathZh.join(' › ')) : b.categoryPath?.length ? ' · '+esc(b.categoryPath.join(' › ')) : ''}</option>`).join('');
  const groups = [];
  if (customBps.length) groups.push(`<optgroup label="📐 自定义 / 紫鸟扫描模板">${renderOpts(customBps)}</optgroup>`);
  if (builtinBps.length) groups.push(`<optgroup label="📦 内置类目必填模板">${renderOpts(builtinBps)}</optgroup>`);
  return groups.join('');
}

function formatBlueprintDefaultTheme(bp) {
  if (!bp) return '无变体';
  const cur = String(bp.defaultVariationTheme || 'NONE').trim();
  if (!cur || cur === 'NONE') return '无变体';
  const themes = (bp.variationThemes || []).filter((t) => t && t.enabled !== false && t.axes?.length);
  const hit = themes.find((t) => t.label === cur || t.key === cur || (cur === 'COLOR_NAME/SIZE_NAME' && t.key === 'color+size'));
  return hit ? hit.label : cur;
}

function updateBuilderSelectedTemplateMeta() {
  const sel = document.getElementById('builderAddTemplateSelect');
  const metaEl = document.getElementById('builderSelectedTemplateMeta');
  if (!sel || !metaEl) return;
  const bp = getBlueprintById(sel.value);
  if (!bp) {
    metaEl.textContent = '';
    return;
  }
  const themeCnt = (bp.variationThemes || []).filter((t) => t.enabled !== false).length;
  metaEl.textContent = `${bp.domainType === 'APPAREL' ? '服饰' : '硬百货'} · 标题 ≤${bp.titlePolicy?.maxChars || 75} 字符 · 变体主题 ${themeCnt} · 默认变体：${formatBlueprintDefaultTheme(bp)} · 单款必填 ${(bp.perProductRequiredFields || []).length}`;
}

function syncBuilderAddTemplateSelect(preferredId = '') {
  const sel = document.getElementById('builderAddTemplateSelect');
  if (!sel) return;
  const bps = state.blueprints || [];
  const candidate = preferredId || sel.value || state.settings?.defaultSubCategoryId || bps[0]?.id || 'everyday_bras';
  const target = bps.some((b) => b.id === candidate) ? candidate : (bps[0]?.id || candidate);
  sel.innerHTML = buildBlueprintTemplateOptionsHtml(target);
  if (target) sel.value = target;
  updateBuilderSelectedTemplateMeta();
}

function syncAllSubCategorySelects(preferredId = '') {
  const navBadgeEl = document.getElementById('navSubCatCountBadge');
  if (navBadgeEl) navBadgeEl.textContent = String(state.subCategories.length);
  const subSel = document.getElementById('importSubCatSelect');
  if (subSel) {
    const prevVal = preferredId || subSel.value || state.settings?.defaultSubCategoryId || '';
    subSel.innerHTML = buildSubCategorySelectHtml(prevVal);
    if (prevVal && state.subCategories.some((p) => p.id === prevVal)) {
      subSel.value = prevVal;
    }
    const box = document.getElementById('importSubCatPathPreview');
    if (box) box.innerHTML = renderSubCatPathPreview(subSel.value);
  }
  syncBuilderAddTemplateSelect(preferredId);
  syncSampleXlsxLink();
  renderBuilderProducts();
}

function bindSubCatModalEvents() {
  const tabPanel = document.getElementById('tab-blueprints');
  if (!tabPanel || tabPanel.dataset.subcatBound) return;
  tabPanel.dataset.subcatBound = '1';
  let targetPIdx = null;
  let editingSubCatId = '';

  const renderCustomList = () => renderBlueprintCenter();

  let lastHandledCollectorTs = 0;
  const refreshSubCategoriesFromServer = async () => {
    try {
      const data = await api('/api/bootstrap');
      const next = data.categoryProfile?.subCategoryPresets || [];
      const changed = JSON.stringify(next) !== JSON.stringify(state.subCategories || []);
      const blueprintChanged = JSON.stringify(data.blueprints || []) !== JSON.stringify(state.blueprints);
      state.blueprints = data.blueprints || [];
      state.pendingScannedBlueprints = data.pendingScannedBlueprints || [];
      if (changed || blueprintChanged) {
        state.subCategories = next;
        syncAllSubCategorySelects();
      }
      renderBlueprintCenter();
      const pushInfo = data.lastCollectorPush;
      if (pushInfo && pushInfo.ts && pushInfo.ts > lastHandledCollectorTs && pushInfo.preset) {
        lastHandledCollectorTs = pushInfo.ts;
        editingSubCatId = '';
        document.getElementById('subCatSaveBtn').textContent = '✓ 保存并立即生效';
        applySuggestedCategoryFields(pushInfo.preset, '采集助手');
        renderCustomList();
      } else if (changed) {
        renderCustomList();
      }
    } catch {
      // 忽略后台刷新失败
    }
  };

  window.openSubCatTab = async () => {
    renderCustomList();
    await refreshSubCategoriesFromServer();
    renderBlueprintCenter();
  };

  window.openSubCatModal = (pIdx = null) => {
    targetPIdx = Number.isInteger(pIdx) ? pIdx : null;
    document.querySelector('.tab[data-tab="blueprints"]')?.click();
  };

  const masterSearchEl = document.getElementById('blueprintCenterSearch');
  const masterClearBtn = document.getElementById('blueprintCenterSearchClear');
  masterSearchEl?.addEventListener('input', () => {
    masterClearBtn?.classList.toggle('hidden', !String(masterSearchEl.value || '').trim());
    renderCustomList();
  });
  masterClearBtn?.addEventListener('click', () => {
    if (!masterSearchEl) return;
    masterSearchEl.value = '';
    masterClearBtn.classList.add('hidden');
    renderCustomList();
    masterSearchEl.focus();
  });

  document.getElementById('blueprintCenterFilterBar')?.addEventListener('click', e => {
    const button=e.target.closest('[data-bp-filter]');
    if(!button||!['all','custom','builtin','legacy'].includes(button.dataset.bpFilter))return;
    blueprintCenterFilter=button.dataset.bpFilter;
    document.querySelectorAll('#blueprintCenterFilterBar [data-bp-filter]').forEach(el=>{
      const active=el.dataset.bpFilter===blueprintCenterFilter;
      el.classList.toggle('active',active);el.setAttribute('aria-pressed',String(active));
    });
    renderBlueprintCenter();
  });

  const importSearchEl = document.getElementById('importSubCatSearch');
  const importClearBtn = document.getElementById('importSubCatSearchClear');
  importSearchEl?.addEventListener('input', (e) => {
    const subSel = document.getElementById('importSubCatSelect');
    if (!subSel) return;
    const kw = String(e.target.value || '').trim();
    importClearBtn?.classList.toggle('hidden', !kw);
    const prev = subSel.value;
    subSel.innerHTML = buildSubCategorySelectHtml(prev, kw);
    const firstOpt = subSel.querySelector('option:not([disabled])');
    if (kw && firstOpt && ![...subSel.options].some((o) => !o.disabled && o.value === prev)) {
      subSel.value = firstOpt.value;
    }
    const box = document.getElementById('importSubCatPathPreview');
    if (box) box.innerHTML = renderSubCatPathPreview(subSel.value);
    syncSampleXlsxLink();
  });
  importClearBtn?.addEventListener('click', () => {
    if (!importSearchEl) return;
    importSearchEl.value = '';
    importClearBtn.classList.add('hidden');
    importSearchEl.dispatchEvent(new Event('input', { bubbles: true }));
    importSearchEl.focus();
  });

  window.addEventListener('focus', refreshSubCategoriesFromServer);
  renderCustomList();

  const applySuggestedCategoryFields = (data, sourceLabel = '') => {
    document.getElementById('legacyCategoryToolsDetails').open = true;
    document.getElementById('subCatCnName').value = data.cnName || '';
    document.getElementById('subCatEnName').value = data.enName || '';
    document.getElementById('subCatPathEn').value = (data.categoryPath || []).join('›');
    document.getElementById('subCatPathZh').value = (data.categoryPathZh || []).join('›');
    document.getElementById('subCatBrowseNodeId').value = data.browseNodeId || '';
    document.getElementById('subCatSizeMode').value = data.defaultSizeMode === 'GENERIC' ? 'GENERIC' : data.defaultSizeMode === 'AUTO' ? 'AUTO' : 'ALPHA';
    document.getElementById('subCatIsExotic').checked = Boolean(data.isExotic);
    const msgEl = document.getElementById('subCatModalMsg');
    msgEl.style.color = '#166534';
    msgEl.textContent = sourceLabel
      ? `✓ 已自动读取 ${sourceLabel} 的类目信息！请核对后点击「保存并立即生效」。`
      : '✓ 已根据英文路径自动补全中文品名、英文品名、中文路径与尺码制式！';
  };

  document.getElementById('subCatOpenBrowserBtn')?.addEventListener('click', () => {
    const raw = String(document.getElementById('subCatCompetitorAsin')?.value || '').trim().toUpperCase();
    const msgEl = document.getElementById('subCatModalMsg');
    const asins = [...new Set((raw.match(/\b[A-Z0-9]{10}\b/g) || []))];
    if (!asins.length) {
      msgEl.style.color = '#dc2626';
      msgEl.textContent = '请先输入至少 1 个有效的 10 位 ASIN 码（支持逗号、空格或换行隔开多个）';
      return;
    }
    if (asins.length === 1) {
      window.open(`https://www.amazon.com/dp/${encodeURIComponent(asins[0])}?th=1&psc=1`, '_blank', 'noopener');
      msgEl.style.color = '#0369a1';
      msgEl.textContent = `已打开 ${asins[0]} 商品页：点右下角「🏷️ 类目采集助手」推送回来即可自动回填并入库。`;
      return;
    }
    const batch = asins.slice(0, 10);
    let opened = 0;
    for (const asin of batch) {
      const win = window.open(
        `https://www.amazon.com/dp/${encodeURIComponent(asin)}?th=1&psc=1&amz_cat_batch=1`,
        '_blank',
        'noopener'
      );
      if (win) opened += 1;
    }
    msgEl.style.color = opened === batch.length ? '#0369a1' : '#b45309';
    msgEl.textContent =
      opened === batch.length
        ? `已打开 ${batch.length} 个商品标签页${asins.length > 10 ? '（单次最多同时打开 10 个）' : ''}，采集助手将自动推送类目并关闭临时标签页。`
        : `已尝试打开 ${batch.length} 个标签页，部分被浏览器拦截（请在地址栏右侧允许弹出窗口后重试）。`;
  });

  const handlePathEnAutoFill = async () => {
    const raw = String(document.getElementById('subCatPathEn')?.value || '').trim();
    if (!raw || (!raw.includes('›') && !raw.includes('>') && !raw.includes('\n'))) return;
    try {
      const data = await api('/api/subcategories/parse-path', {
        method: 'POST',
        body: { categoryPath: raw }
      });
      if (data?.ok) applySuggestedCategoryFields(data, '');
    } catch {
      // 忽略临时输入中的格式错误
    }
  };
  document.getElementById('subCatPathEn')?.addEventListener('paste', () => {
    setTimeout(handlePathEnAutoFill, 0);
  });
  document.getElementById('subCatPathEn')?.addEventListener('change', handlePathEnAutoFill);

  document.getElementById('openSubCatModalBtn')?.addEventListener('click', () => window.openSubCatModal(null));

  document.getElementById('subCatSaveBtn')?.addEventListener('click', async () => {
    const msgEl = document.getElementById('subCatModalMsg');
    const cnName = document.getElementById('subCatCnName').value.trim();
    const enName = document.getElementById('subCatEnName').value.trim();
    const categoryPath = document.getElementById('subCatPathEn').value.trim();
    const categoryPathZh = document.getElementById('subCatPathZh').value.trim();
    const browseNodeId = document.getElementById('subCatBrowseNodeId').value.trim();
    const defaultSizeMode = document.getElementById('subCatSizeMode').value;
    const isExotic = Boolean(document.getElementById('subCatIsExotic').checked);

    try {
      const data = await api('/api/subcategories', {
        method: 'POST',
        body: { editId: editingSubCatId, cnName, enName, categoryPath, categoryPathZh, browseNodeId, defaultSizeMode, isExotic }
      });
      state.subCategories = data.subCategoryPresets || [];
      if (targetPIdx !== null && state.builderProducts[targetPIdx] && data.preset?.id) {
        state.builderProducts[targetPIdx].subCategoryId = data.preset.id;
        saveBuilderDraft();
      }
      syncAllSubCategorySelects(targetPIdx === null ? data.preset?.id : '');
      renderCustomList();
      const wasEditing = Boolean(editingSubCatId);
      editingSubCatId = '';
      document.getElementById('subCatSaveBtn').textContent = '✓ 保存并立即生效';
      document.getElementById('subCatCnName').value = '';
      document.getElementById('subCatEnName').value = '';
      document.getElementById('subCatPathEn').value = '';
      document.getElementById('subCatPathZh').value = '';
      document.getElementById('subCatBrowseNodeId').value = '';
      document.getElementById('subCatIsExotic').checked = false;
      msgEl.style.color = '#166534';
      msgEl.textContent = wasEditing
        ? `✓ 已更新「${data.preset?.cnName || cnName}」并立即生效！`
        : `✓ 已新增「${data.preset?.cnName || cnName}」并立即生效！`;
    } catch (err) {
      msgEl.style.color = '#dc2626';
      msgEl.textContent = err.message || '保存失败';
    }
  });

  document.getElementById('blueprintTemplatesList')?.addEventListener('click', async (e) => {
    const applyBtn = e.target.closest('.subcat-apply-btn');
    if (applyBtn) {
      const id = applyBtn.dataset.id;
      const msgEl = document.getElementById('blueprintCenterMsg');
      const selected = (state.builderProducts || []).filter((p) => p.selected !== false);
      if (!selected.length) {
        msgEl.style.color = '#dc2626';
        msgEl.textContent = '当前没有勾选任何在线产品，请先在列表左侧勾选款式后再批量套用。';
        return;
      }
      selected.forEach((p) => {
        p.subCategoryId = id;
      });
      saveBuilderDraft();
      renderBuilderProducts();
      const cat = state.subCategories.find((s) => s.id === id);
      msgEl.style.color = '#166534';
      msgEl.textContent = `✓ 已将「${cat?.label || id}」批量套用到已勾选的 ${selected.length} 款产品！`;
      return;
    }

    const editBtn = e.target.closest('.subcat-edit-btn');
    if (editBtn) {
      const cat = state.subCategories.find((s) => s.id === editBtn.dataset.id);
      if (!cat) return;
      editingSubCatId = cat.id;
      document.getElementById('legacyCategoryToolsDetails').open = true;
      document.getElementById('subCatCnName').value = cat.cnName || cat.label?.split('(')?.[0]?.trim() || '';
      document.getElementById('subCatEnName').value = cat.enName || (cat.categoryPath || []).slice(-1)[0] || '';
      document.getElementById('subCatPathEn').value = (cat.categoryPath || []).join('›');
      document.getElementById('subCatPathZh').value = (cat.categoryPathZh || []).join('›');
      document.getElementById('subCatBrowseNodeId').value = cat.browseNodeId || '';
      document.getElementById('subCatSizeMode').value = cat.defaultSizeMode === 'GENERIC' ? 'GENERIC' : cat.defaultSizeMode === 'AUTO' ? 'AUTO' : 'ALPHA';
      document.getElementById('subCatIsExotic').checked = Boolean(cat.isExotic);
      document.getElementById('subCatSaveBtn').textContent = '✓ 保存修改';
      const msgEl = document.getElementById('subCatModalMsg');
      msgEl.style.color = '#0369a1';
      msgEl.textContent = `正在编辑「${cat.cnName || cat.label}」，修改下方进阶工具字段后点击「✓ 保存修改」即可原地更新。`;
      document.getElementById('subCatCnName').focus();
      return;
    }

    const btn = e.target.closest('.subcat-del-btn');
    if (!btn) return;
    const id = btn.dataset.id;
    const msgEl = document.getElementById('blueprintCenterMsg');
    try {
      const data = await api(`/api/subcategories/${encodeURIComponent(id)}`, { method: 'DELETE' });
      state.subCategories = data.subCategoryPresets || [];
      const fallbackId = state.subCategories[0]?.id || 'womens_panties';
      state.builderProducts.forEach((p) => {
        if (p.subCategoryId === id) p.subCategoryId = fallbackId;
      });
      saveBuilderDraft();
      syncAllSubCategorySelects();
      renderCustomList();
      msgEl.style.color = '#166534';
      msgEl.textContent = '✓ 已删除该自定义品类';
    } catch (err) {
      msgEl.style.color = '#dc2626';
      msgEl.textContent = err.message || '删除失败';
    }
  });
}

function getProductVariationMode(p) {
  if (isDynamicProduct(p)) return getSelectedBlueprintTheme(p)?.axes?.length ? 'AUTO' : 'NONE';
  const vm = String(p?.variationMode || '').toUpperCase();
  if (['COLOR_SIZE', 'COLOR_ONLY', 'SIZE_ONLY', 'NONE'].includes(vm)) return vm;
  return p?.hasVariations === false ? 'NONE' : 'COLOR_SIZE';
}

function createEmptyBuilderProduct(subCatId = '') {
  return {
    id: `p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    open: true,
    selected: true,
    subCategoryId: subCatId || state.settings?.defaultSubCategoryId || 'everyday_bras',
    styleNo: '',
    styleNoAutoFilled: false,
    cnName: '',
    referenceAsin: '',
    imageDir: '',
    variationTheme: '',
    customAttributes: {},
    quickAxisValues: {},
    variationMode: 'COLOR_SIZE',
    hasVariations: true,
    fixedColor: '',
    fixedSize: '均码',
    gtinExempt: true,
    quickColors: '',
    quickSizes: '',
    quickPrice: '',
    variants: [
      { color: '', size: '', priceUsd: '', variantTitle: '', gtinExempt: true, barcode: '' }
    ],
    fabric: '',
    styleName: '',
    itemStyle: '',
    specialSize: '标准',
    unitCount: '1',
    closureType: '',
    strapType: '',
    underwireType: '',
    backStyle: '',
    braDesign: '',
    riseStyle: '',
    batteriesRequired: '否',
    itemDimUnit: 'Centimeters',
    itemWeightUnit: 'Kilograms',
    itemLengthCm: '',
    itemWidthCm: '',
    itemHeightCm: '',
    itemWeightKg: '',
    pkgDimUnit: 'Centimeters',
    pkgWeightUnit: 'Kilograms',
    pkgLengthCm: '',
    pkgWidthCm: '',
    pkgHeightCm: '',
    pkgWeightKg: '',
    dimsOpen: false,
    enTitle: '',
    enHighlights: '',
    enBullet1: '',
    enBullet2: '',
    enBullet3: '',
    enBullet4: '',
    enBullet5: '',
    enBullet6: '',
    enDescription: '',
    enSearchTerms: ''
  };
}

function saveBuilderDraft() {
  try {
    localStorage.setItem(BUILDER_STORAGE_KEY, JSON.stringify(state.builderProducts || []));
  } catch {}
}

function setImportMode(mode) {
  state.importMode = mode === 'excel' ? 'excel' : 'builder';
  const isBuilder = state.importMode === 'builder';
  document.getElementById('importModeBuilder')?.classList.toggle('hidden', !isBuilder);
  document.getElementById('importModeExcel')?.classList.toggle('hidden', isBuilder);
  document.getElementById('importedStylesCard')?.classList.toggle('hidden', isBuilder);
  const bBtn = document.getElementById('modeBtnBuilder');
  const eBtn = document.getElementById('modeBtnExcel');
  if (bBtn) {
    bBtn.classList.toggle('active', isBuilder);
    bBtn.setAttribute('aria-pressed', isBuilder ? 'true' : 'false');
  }
  if (eBtn) {
    eBtn.classList.toggle('active', !isBuilder);
    eBtn.setAttribute('aria-pressed', !isBuilder ? 'true' : 'false');
  }
}

function guessEnglishColor(rawColor) {
  const c = String(rawColor || '').trim();
  if (!c) return '';
  const hit = state.colorMapDictionary?.[c];
  if (hit?.variants?.[0]) return hit.variants[0];
  for (const [k, v] of Object.entries(state.colorMapDictionary || {})) {
    if (c.includes(k) && v?.variants?.[0]) return v.variants[0];
  }
  return /^[A-Za-z0-9\s\-&/]+$/.test(c) ? c : c;
}

function buildAutoVariantTitle(baseTitle, colorStr, sizeStr, variationMode = 'COLOR_SIZE', maxTitleChars = 75, axisValues = null) {
  if (axisValues) return buildDynamicVariantTitle(baseTitle, axisValues, maxTitleChars);
  const cleanBase = String(baseTitle || '').replace(/\s+/g, ' ').trim();
  if (!cleanBase) return '';
  const useColor = variationMode !== 'SIZE_ONLY';
  const useSize = variationMode !== 'COLOR_ONLY';
  const enColor = useColor ? guessEnglishColor(colorStr) : '';
  const sz = useSize ? String(sizeStr || '').trim().toUpperCase() : '';
  const extras = [];
  if (enColor && !cleanBase.toLowerCase().includes(enColor.toLowerCase())) extras.push(enColor);
  if (sz && !cleanBase.toLowerCase().includes(sz.toLowerCase())) extras.push(sz);
  if (!extras.length) return cleanBase.slice(0, maxTitleChars);
  const suffix = `, ${extras.join(', ')}`;
  if (cleanBase.length + suffix.length <= maxTitleChars) return `${cleanBase}${suffix}`;
  const budget = Math.max(20, maxTitleChars - suffix.length);
  let head = cleanBase.slice(0, budget).trim();
  const sp = head.lastIndexOf(' ');
  if (sp >= 20) head = head.slice(0, sp).trim();
  return `${head}${suffix}`.slice(0, maxTitleChars);
}

function getProductMissingFields(p) {
  const bp = getProductBlueprint(p);
  const maxTitleChars = productTitleLimit(p);
  const dynamic = isDynamicProduct(p);
  const missing = [];
  const need = (cond, key, label) => { if (!cond) missing.push({ key, label }); };
  // 1. 基础信息、品类与款号
  need(Boolean(String(p.styleNo || '').trim()), 'styleNo', '款号');

  // 2. 英文文案直填
  const title = String(p.enTitle || '').trim();
  need(Boolean(title), 'enTitle', '商品名称');
  if (title.length > maxTitleChars) missing.push({ key: 'enTitle', label: '商品名称超' + maxTitleChars + '字符' });

  const hl = String(p.enHighlights || '').trim();
  if (bp?.titlePolicy?.hasHighlights !== false && hl.length > 125) missing.push({ key: 'enHighlights', label: '商品亮点超125字符' });

  need(Boolean(String(p.enDescription || '').trim()), 'enDescription', '产品描述');
  need(Boolean(String(p.enBullet1 || '').trim()), 'enBullet1', '要点1');

  // 3. 变体关系、配图颜色与免 UPC 设置
  if (dynamic) validateDynamicProduct(p, missing);
  else {
  const mode = getProductVariationMode(p);
  const needColor = mode === 'COLOR_SIZE' || mode === 'COLOR_ONLY' || mode === 'NONE';
  const needSize = mode === 'COLOR_SIZE' || mode === 'SIZE_ONLY' || mode === 'NONE';
  if (mode === 'SIZE_ONLY') {
    need(Boolean(String(p.fixedColor || '').trim()), 'fixedColor', '固定颜色（产品详情页必填）');
  }
  if (mode === 'COLOR_ONLY') {
    need(Boolean(String(p.fixedSize || '').trim()), 'fixedSize', '固定尺码（产品详情页必填）');
  }
  const activeVars = mode !== 'NONE'
    ? (Array.isArray(p.variants) ? p.variants : [])
    : (Array.isArray(p.variants) && p.variants.length ? [p.variants[0]] : []);
  if (!activeVars.length) {
    missing.push({ key: needSize && !needColor ? 'variantSize-0' : 'variantColor-0', label: '至少1条变体/价格行' });
  } else {
    activeVars.forEach((v, vIdx) => {
      if (needColor && !String(v.color || '').trim()) missing.push({ key: `variantColor-${vIdx}`, label: `变体${vIdx + 1}颜色` });
      if (needSize && !String(v.size || '').trim()) missing.push({ key: `variantSize-${vIdx}`, label: `变体${vIdx + 1}尺码` });
      if (!(Number(v.priceUsd) > 0)) missing.push({ key: `variantPrice-${vIdx}`, label: `变体${vIdx + 1}美金售价` });
      if (String(v.variantTitle || '').trim().length > maxTitleChars) missing.push({ key: `variantTitle-${vIdx}`, label: `变体${vIdx + 1}标题超${maxTitleChars}字符` });
    });
  }

  const fields = bp?.perProductRequiredFields || legacyDetailFields(p);
  for (const f of fields) {
    if (f.required === false) continue;
    const value = p[f.key] ?? p.customAttributes?.[f.key];
    need(f.key === 'unitCount' ? Number.parseFloat(value) > 0 : fieldValuePresent(value, f), f.key, f.labelZh || f.key);
  }
  }
  return missing;
}

function isFieldRequiredForProduct(p, fieldName) {
  if (['styleNo','enTitle','enBullet1','enDescription'].includes(fieldName)) return true;
  const bp = getProductBlueprint(p);
  return (bp?.perProductRequiredFields || legacyDetailFields(p)).some(f => f.key === fieldName && f.required !== false);
}

function syncToggleAllBtnLabel() {
  const btn = document.getElementById('builderToggleAllBtn');
  if (!btn) return;
  const allOpen = state.builderProducts.length > 0 && state.builderProducts.every((p) => p.open !== false);
  btn.textContent = allOpen ? '全部收起' : '全部展开';
  btn.setAttribute('aria-expanded', allOpen ? 'true' : 'false');
}

function syncBuilderSelectionUi() {
  const products = state.builderProducts || [];
  const total = products.length;
  const selectedCount = products.filter((p) => p.selected !== false).length;
  const readyCount = products.filter((p) => getProductMissingFields(p).length === 0).length;

  const selectAllCb = document.getElementById('builderSelectAllCb');
  if (selectAllCb) {
    selectAllCb.checked = total > 0 && selectedCount === total;
    selectAllCb.indeterminate = selectedCount > 0 && selectedCount < total;
  }
  const countText = document.getElementById('builderSelectedCountText');
  if (countText) countText.textContent = `已选 ${selectedCount} / ${total} 款`;

  const readyBtn = document.getElementById('builderSelectReadyBtn');
  if (readyBtn) readyBtn.textContent = `✓ 只选已填完 (${readyCount})`;

  const dlBtn = document.getElementById('builderDownloadXlsxBtn');
  if (dlBtn) dlBtn.textContent = `⬇ 仅生成并下载 Excel (${selectedCount} 款)`;

  const subBtn = document.getElementById('builderSubmitBtn');
  if (subBtn) subBtn.textContent = `🚀 导入已选 ${selectedCount} 款到货盘`;
}

// ========== 本款本地颜色文件夹探测 & 实时防拼错校正 ==========
const builderDetectedImageCache = new Map();

function levenshteinDistance(a, b) {
  const s = String(a || '');
  const t = String(b || '');
  if (!s) return t.length;
  if (!t) return s.length;
  const dp = Array.from({ length: s.length + 1 }, (_, i) => i);
  for (let j = 1; j <= t.length; j++) {
    let prev = dp[0];
    dp[0] = j;
    for (let i = 1; i <= s.length; i++) {
      const cur = dp[i];
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      dp[i] = Math.min(dp[i] + 1, dp[i - 1] + 1, prev + cost);
      prev = cur;
    }
  }
  return dp[s.length];
}

function normFolderNameClient(name) {
  return String(name ?? '')
    .trim()
    .replace(/．/g, '.')
    .replace(/—/g, '--')
    .replace(/\s+/g, '')
    .toLowerCase();
}

function getClientColorCandidates(rawColor) {
  const raw = String(rawColor || '').trim();
  if (!raw) return [];
  const out = [raw];
  const dict = state.colorMapDictionary || {};
  const direct = dict[raw] || Object.entries(dict).find(([k]) => raw.includes(k))?.[1];
  if (direct) {
    if (direct.colorMap) out.push(direct.colorMap);
    if (Array.isArray(direct.variants)) out.push(...direct.variants);
  }
  const low = raw.toLowerCase();
  const altLow = low.includes('gray')
    ? low.replace(/gray/g, 'grey')
    : (low.includes('grey') ? low.replace(/grey/g, 'gray') : '');
  for (const [cnKey, entry] of Object.entries(dict)) {
    const mapLow = String(entry?.colorMap || '').trim().toLowerCase();
    const vars = Array.isArray(entry?.variants) ? entry.variants : [];
    const hit = (mapLow && (mapLow === low || (altLow && mapLow === altLow)))
      || vars.some((v) => {
        const vl = String(v || '').trim().toLowerCase();
        return vl && (vl === low || (altLow && vl === altLow));
      });
    if (hit) {
      out.push(cnKey);
      if (entry.colorMap) out.push(entry.colorMap);
      out.push(...vars);
    }
  }
  return [...new Set(out.map((x) => String(x || '').trim()).filter(Boolean))];
}

function matchColorToFolder(rawColor, colorFolders) {
  const cands = getClientColorCandidates(rawColor).map(normFolderNameClient).filter(Boolean);
  if (!cands.length || !Array.isArray(colorFolders) || !colorFolders.length) return null;
  for (const c of cands) {
    const exact = colorFolders.find((f) => {
      const fCands = [f.name, ...(f.candidates || [])].map(normFolderNameClient).filter(Boolean);
      return fCands.includes(c);
    });
    if (exact) return exact;
  }
  for (const c of cands) {
    if (c.length < 2) continue;
    const fuzzy = colorFolders.find((f) => {
      const fn = normFolderNameClient(f.name);
      return fn && (fn.includes(c) || c.includes(fn));
    });
    if (fuzzy) return fuzzy;
  }
  return null;
}

function suggestClosestColorFolder(rawColor, colorFolders) {
  const rawLow = String(rawColor || '').trim().toLowerCase();
  if (!rawLow || !Array.isArray(colorFolders) || !colorFolders.length) return null;
  let best = null;
  let bestDist = Infinity;
  for (const f of colorFolders) {
    const tokens = [f.name, f.enColor, f.colorMap, ...(f.candidates || [])]
      .map((x) => String(x || '').trim().toLowerCase())
      .filter(Boolean);
    for (const tok of tokens) {
      const d = levenshteinDistance(rawLow, tok);
      const maxAllow = tok.length <= 4 ? 1 : 2;
      if (d <= maxAllow && d < bestDist) {
        bestDist = d;
        best = f;
      }
    }
  }
  return best;
}

function getEffectiveColorValuesForProduct(p) {
  if (isDynamicProduct(p)) { const axes = getSelectedBlueprintTheme(p)?.axes || []; return axes.some(a => a.key === 'color') ? [...new Set((p.variants || []).map(v => v.axisValues?.color ?? v.color).filter(Boolean))] : p.customAttributes?.color ? [p.customAttributes.color] : []; }
  const mode = getProductVariationMode(p);
  if (mode === 'SIZE_ONLY') {
    const fc = String(p.fixedColor || '').trim();
    return fc ? [fc] : [];
  }
  if (mode === 'NONE') {
    const sc = String(p.variants?.[0]?.color || '').trim();
    return sc ? [sc] : [];
  }
  const seen = new Set();
  const list = [];
  for (const v of (p.variants || [])) {
    const c = String(v.color || '').trim();
    if (!c) continue;
    const key = c.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(c);
  }
  if (!list.length && String(p.quickColors || '').trim()) {
    for (const qc of String(p.quickColors).split(/[,，、/／;；|]+/).map((x) => x.trim()).filter(Boolean)) {
      const key = qc.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(qc);
    }
  }
  return list;
}

function evaluateProductColorMatches(p, info) {
  const folders = info?.colorFolders || [];
  const colors = getEffectiveColorValuesForProduct(p);
  const matched = [];
  const mismatches = [];
  const usedFolderNames = new Set();
  if (!info?.exists || !folders.length) {
    return { matched, mismatches, usedFolderNames };
  }
  for (const raw of colors) {
    const folder = matchColorToFolder(raw, folders);
    if (folder) {
      matched.push({ raw, folder });
      usedFolderNames.add(folder.name);
    } else {
      mismatches.push({
        raw,
        suggestion: suggestClosestColorFolder(raw, folders)
      });
    }
  }
  return { matched, mismatches, usedFolderNames };
}

function renderBuilderImageColorAssist(pIdx) {
  const p = state.builderProducts[pIdx];
  const bar = document.getElementById(`imgColorBar-${pIdx}`);
  const hint = document.getElementById(`colorMatchHint-${pIdx}`);
  if (!p || !bar) return;

  const cached = builderDetectedImageCache.get(p.id);
  const info = cached?.info || null;
  const mode = getProductVariationMode(p);

  if (!info) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    if (hint) {
      hint.classList.add('hidden');
      hint.innerHTML = '';
    }
    return;
  }

  const evalRes = evaluateProductColorMatches(p, info);
  const folders = info.colorFolders || [];
  const emptyFolders = info.emptyFolders || [];
  const justScanned = Boolean(cached?.justScanned);
  const scannedAt = cached?.scannedAt || '';
  const rescanBtnHtml = justScanned
    ? `<button type="button" class="btn btn-sm btn-soft builder-rescan-imgdir-btn" data-pidx="${pIdx}">✓ 已重扫${scannedAt ? ` (${scannedAt})` : ''}</button>`
    : `<button type="button" class="btn btn-sm builder-rescan-imgdir-btn" data-pidx="${pIdx}" title="重新读取本地文件夹">🔄 重扫</button>`;
  const emptyHtml = emptyFolders.length > 0
    ? `<span class="badge badge-warn" title="以下子文件夹内暂无图片文件，放入图片后再点「🔄 重扫」即可识别：${esc(emptyFolders.join('、'))}">⚠ ${emptyFolders.length}个空文件夹无图: ${esc(emptyFolders.slice(0, 3).join('、'))}${emptyFolders.length > 3 ? '…' : ''}</span>`
    : '';

  if (folders.length > 0) {
    const totalImgs = folders.reduce((acc, f) => acc + (Number(f.imageCount) || 0), 0);
    bar.className = 'img-color-assist-bar bar-ok full-span';
    bar.innerHTML = `
      <span>✓ 已关联图库：检测到 <strong>${folders.length} 个</strong>颜色文件夹（共 <strong>${totalImgs} 张</strong>图）${emptyHtml ? ` · ${emptyHtml}` : ''}</span>
      <a href="#p-${pIdx}-sec-3" class="btn btn-sm btn-soft product-step-jump" data-pidx="${pIdx}" data-sec="3">🎨 去第 3 步配颜色与变体 ↘</a>
    `;
  } else if (info.directImageCount > 0) {
    bar.className = 'img-color-assist-bar bar-ok full-span';
    bar.innerHTML = `
      <span>✓ 已关联图库：检测到 <strong>${info.directImageCount} 张</strong>直放图片（单色/无变体自动共用）${emptyHtml ? ` · ${emptyHtml}` : ''}</span>
      <a href="#p-${pIdx}-sec-3" class="btn btn-sm btn-soft product-step-jump" data-pidx="${pIdx}" data-sec="3">🎨 去第 3 步查看 ↘</a>
    `;
  } else if (String(p.imageDir || '').trim()) {
    bar.className = 'img-color-assist-bar bar-warn full-span';
    bar.innerHTML = `
      <span>⚠ ${info.exists ? (emptyFolders.length ? `目录下仅检测到空文件夹（${esc(emptyFolders.join('、'))}），请放入图片后再重扫` : '所选目录下暂未检测到图片或颜色子文件夹，上架时将提示无图') : '所填图片目录不存在，请重新选择路径'}</span>
      <a href="#p-${pIdx}-sec-3" class="btn btn-sm product-step-jump" data-pidx="${pIdx}" data-sec="3">去第 3 步重扫 ↘</a>
    `;
  } else {
    bar.classList.add('hidden');
    bar.innerHTML = '';
  }

  // 高亮标红拼错的颜色输入框
  const mismatchSet = new Set(evalRes.mismatches.map((m) => m.raw.toLowerCase()));
  const fixedInp = document.getElementById(`b-${pIdx}-fixedColor`);
  if (fixedInp) {
    fixedInp.classList.toggle('input-color-mismatch', mismatchSet.has(String(fixedInp.value || '').trim().toLowerCase()));
  }
  (p.variants || []).forEach((v, vIdx) => {
    const vInp = document.getElementById(`b-${pIdx}-variantColor-${vIdx}`);
    if (vInp) {
      vInp.classList.toggle('input-color-mismatch', mismatchSet.has(String(vInp.value || '').trim().toLowerCase()));
    }
  });

  if (!hint) return;
  if (folders.length > 0) {
    const chipsHtml = folders.map((f) => {
      const active = evalRes.usedFolderNames.has(f.name);
      const fillColor = f.enColor || f.name;
      const enTxt = f.enColor && f.enColor.toLowerCase() !== f.name.toLowerCase() ? ` (${f.enColor})` : '';
      return `<button type="button" class="color-folder-chip ${active ? 'chip-active' : ''} builder-pick-color-chip" data-pidx="${pIdx}" data-color="${esc(fillColor)}" data-folder="${esc(f.name)}" title="点击填入英文颜色「${esc(fillColor)}」（对应本地「${esc(f.name)}」文件夹）">${active ? '✓ ' : ''}${esc(f.name)}${esc(enTxt)} · ${f.imageCount}图</button>`;
    }).join('');
    const applyAllBtn = (mode === 'COLOR_ONLY' || mode === 'COLOR_SIZE')
      ? `<button type="button" class="btn btn-sm btn-soft builder-apply-all-colors-btn" data-pidx="${pIdx}">✨ 一键全部填入变体</button>`
      : '';
    const modeHintText = mode === 'SIZE_ONLY'
      ? '当前「仅尺码」：点击标签单选固定颜色'
      : (mode === 'NONE' ? '当前「单品」：点击标签选定本款颜色' : '点击颜色标签逐个追加，或直接点「一键全部填入变体」');

    let matchHtml = '';
    if (evalRes.mismatches.length > 0) {
      const itemsHtml = evalRes.mismatches.map((m) => {
        const fixTarget = m.suggestion ? (m.suggestion.enColor || m.suggestion.name) : '';
        const fixLabel = m.suggestion
          ? (m.suggestion.name !== fixTarget ? `${fixTarget} / ${m.suggestion.name}` : fixTarget)
          : '';
        const fixBtn = m.suggestion
          ? `<button type="button" class="btn-fix-typo builder-fix-color-btn" data-pidx="${pIdx}" data-from="${esc(m.raw)}" data-to="${esc(fixTarget)}">✨ 一键修正为「${esc(fixLabel)}」</button>`
          : '';
        return `<span>「<strong>${esc(m.raw)}</strong>」找不到对应文件夹 ${fixBtn}</span>`;
      }).join('；');
      matchHtml = `
        <div class="color-gallery-match match-warn">
          <strong>⚠ 颜色与本地图库不匹配（继续导入会提示「无图」）：</strong>
          <span>${itemsHtml}</span>
        </div>
      `;
    } else if (evalRes.matched.length > 0) {
      matchHtml = `
        <div class="color-gallery-match match-ok">
          <strong>✓ 配图颜色核对通过：</strong>
          <span>${evalRes.matched.map((m) => `${esc(m.raw)} → ${esc(m.folder.name)}(${m.folder.imageCount}图)`).join('、')}</span>
        </div>
      `;
    } else {
      matchHtml = `
        <div class="color-gallery-match match-info">
          <span>💡 点击上方本地颜色标签即可一键填入，防止颜色拼写出错。</span>
        </div>
      `;
    }

    hint.className = 'color-gallery-panel';
    hint.innerHTML = `
      <div class="color-gallery-head">
        <div class="color-gallery-head-left">
          <strong>📁 本地颜色图库（点击一键填入，防拼错）</strong>
          <span class="color-gallery-mode-hint">${modeHintText}</span>
        </div>
        <div class="color-gallery-head-right">
          ${emptyHtml}
          ${rescanBtnHtml}
        </div>
      </div>
      <div class="color-gallery-chips">${chipsHtml}${applyAllBtn}</div>
      ${matchHtml}
    `;
  } else if (info.directImageCount > 0) {
    hint.className = 'color-gallery-panel panel-ok';
    hint.innerHTML = `
      <span>✓ 已在图片目录内检测到 <strong>${info.directImageCount} 张</strong>直放图片（单色/无变体自动共用）${emptyHtml ? ` · ${emptyHtml}` : ''}</span>
      ${rescanBtnHtml}
    `;
  } else if (String(p.imageDir || '').trim()) {
    hint.className = 'color-gallery-panel panel-warn';
    hint.innerHTML = `
      <span>⚠ ${info.exists ? (emptyFolders.length ? `目录下仅检测到空文件夹（${esc(emptyFolders.join('、'))}），请放入图片后再重扫` : '所选目录下暂未检测到图片或颜色子文件夹，上架时将提示无图') : '所填图片目录不存在，请重新选择路径'}</span>
      ${rescanBtnHtml}
    `;
  } else {
    hint.classList.add('hidden');
    hint.innerHTML = '';
  }
}

async function inspectBuilderProductImages(pIdx, { force = false, showFeedback = false } = {}) {
  const p = state.builderProducts[pIdx];
  if (!p) return null;
  const dir = String(p.imageDir || '').trim();
  const styleNo = String(p.styleNo || '').trim();
  const globalRoot = String(document.getElementById('imageRootDirInput')?.value || '').trim();
  const scope = getSelectedImageScope();
  const cacheKey = `${dir}|${styleNo}|${globalRoot}|${scope}`;

  if (!dir && !styleNo) {
    builderDetectedImageCache.delete(p.id);
    renderBuilderImageColorAssist(pIdx);
    return null;
  }

  const prev = builderDetectedImageCache.get(p.id);
  if (!force && prev && prev.key === cacheKey) {
    renderBuilderImageColorAssist(pIdx);
    return prev.info;
  }

  if (showFeedback) {
    const btn = document.querySelector(`#colorMatchHint-${pIdx} .builder-rescan-imgdir-btn`);
    if (btn) {
      btn.disabled = true;
      btn.textContent = '⏳ 扫描中...';
    }
  }

  try {
    const qs = new URLSearchParams({
      dir,
      styleNo,
      imageRootDir: globalRoot,
      imageScope: scope,
      _t: String(Date.now())
    });
    const res = await api(`/api/fs/inspect-product-images?${qs.toString()}`);
    if (state.builderProducts[pIdx]?.id !== p.id) return res;
    const scannedAt = new Date().toTimeString().slice(0, 8);
    builderDetectedImageCache.set(p.id, {
      key: cacheKey,
      info: res,
      scannedAt,
      justScanned: Boolean(showFeedback)
    });
    renderBuilderImageColorAssist(pIdx);
    if (showFeedback) {
      setTimeout(() => {
        const entry = builderDetectedImageCache.get(p.id);
        if (entry && entry.justScanned) {
          entry.justScanned = false;
          const btnNow = document.querySelector(`#colorMatchHint-${pIdx} .builder-rescan-imgdir-btn`);
          if (btnNow) {
            btnNow.style.background = '';
            btnNow.style.borderColor = '';
            btnNow.style.color = '';
            btnNow.textContent = '🔄 重扫';
          }
        }
      }, 2500);
    }
    return res;
  } catch (err) {
    if (showFeedback) {
      alert(`重扫目录失败: ${err.message}`);
    }
    return null;
  }
}

function extractStyleNoFromDirPath(dirPath) {
  const clean = String(dirPath || '').trim().replace(/[\\/]+$/, '');
  if (!clean) return '';
  const segs = clean.split(/[\\/]/).filter(Boolean);
  const tail = String(segs[segs.length - 1] || '').trim();
  if (!tail || /^[A-Za-z]:$/.test(tail)) return '';
  if (/^(?:产品图片|商品图片|图片|图库|images?|source-images|ziniao\s*browser|自动上架队列)$/i.test(tail)) {
    return '';
  }
  return tail;
}

function getMissingFieldSection(fieldKey) {
  const k = String(fieldKey || '');
  if (k === 'styleNo') return 1;
  if (k.startsWith('custom-')) return 4;
  if (k.startsWith('fixed-') || k === 'variationTheme') return 3;
  if (['enTitle', 'enHighlights', 'enBullet1', 'enDescription'].includes(k)) return 2;
  if (k === 'fixedColor' || k === 'fixedSize' || k.startsWith('variant')) return 3;
  if ([
    'fabric', 'styleName', 'itemStyle', 'specialSize', 'unitCount',
    'closureType', 'strapType', 'underwireType', 'backStyle', 'braDesign', 'riseStyle'
  ].includes(k)) return 4;
  if (['itemLengthCm', 'itemWidthCm', 'itemHeightCm', 'itemWeightKg', 'pkgLengthCm', 'pkgWidthCm', 'pkgHeightCm', 'pkgWeightKg'].includes(k)) return 5;
  return 1;
}

const builderStepClickLocks = new Map();
let builderStepScrollBound = false;
let builderStepScrollRaf = 0;

function setCardStepActive(pIdx, secNum, opts = {}) {
  const idx = Number(pIdx);
  const targetSec = Number(secNum);
  if (opts && opts.lockMs > 0 && Number.isFinite(idx) && Number.isFinite(targetSec)) {
    builderStepClickLocks.set(idx, { secNum: targetSec, until: Date.now() + Number(opts.lockMs) });
  }
  const nav = document.querySelector(`details.product-card[data-pidx="${pIdx}"] .product-step-nav`);
  if (!nav) return;
  nav.querySelectorAll('.product-step-link').forEach((lk) => {
    const active = Number(lk.dataset.sec) === targetSec;
    lk.classList.toggle('target-current', active);
    lk.setAttribute('aria-current', active ? 'true' : 'false');
  });
}

function syncBuilderStepOnScroll() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const vh = window.innerHeight || document.documentElement?.clientHeight || 800;
  const now = Date.now();
  document.querySelectorAll('#builderProductsList details.product-card[open]').forEach((card) => {
    const pIdx = Number(card.dataset.pidx);
    const lock = builderStepClickLocks.get(pIdx);
    if (lock && now < lock.until) return;
    if (lock && now >= lock.until) builderStepClickLocks.delete(pIdx);
    const cardRect = card.getBoundingClientRect?.();
    if (cardRect && (cardRect.bottom <= 0 || cardRect.top >= vh)) return;
    const sections = card.querySelectorAll('fieldset.builder-fieldset[id^="p-"]');
    if (!sections.length) return;
    let activeSec = 1;
    sections.forEach((secEl) => {
      const m = /^p-\d+-sec-(\d+)$/.exec(secEl.getAttribute('id') || '');
      if (!m) return;
      const top = secEl.getBoundingClientRect?.().top;
      if (typeof top === 'number' && top <= 120) activeSec = Number(m[1]);
    });
    setCardStepActive(pIdx, activeSec);
  });
}

function scheduleBuilderStepScrollSync() {
  if (typeof requestAnimationFrame === 'function') {
    if (builderStepScrollRaf) return;
    builderStepScrollRaf = requestAnimationFrame(() => {
      builderStepScrollRaf = 0;
      syncBuilderStepOnScroll();
    });
  } else {
    syncBuilderStepOnScroll();
  }
}

function initBuilderStepScrollspy() {
  document.querySelectorAll('#builderProductsList .product-step-nav').forEach((nav) => {
    const hasCurrent = nav.querySelector('.product-step-link.target-current');
    if (!hasCurrent) {
      const first = nav.querySelector('.product-step-link');
      if (first) {
        first.classList.add('target-current');
        first.setAttribute('aria-current', 'true');
      }
    }
  });
  if (typeof window !== 'undefined' && !builderStepScrollBound) {
    builderStepScrollBound = true;
    window.addEventListener('scroll', scheduleBuilderStepScrollSync, { passive: true });
  }
  if (typeof window !== 'undefined') syncBuilderStepOnScroll();
}

function focusBuilderMissingField(pIdx, fieldKey) {
  const p = state.builderProducts[pIdx];
  if (!p || !fieldKey) return;
  const cardEl = document.querySelector(`details.product-card[data-pidx="${pIdx}"]`);
  const wasClosed = cardEl && !cardEl.open;
  if (wasClosed) {
    p.open = true;
    cardEl.open = true;
    saveBuilderDraft();
    syncToggleAllBtnLabel();
  }
  const el = document.getElementById(`b-${pIdx}-${fieldKey}`);
  if (!el) return;
  const optDet = el.closest('details.opt-details');
  if (optDet) optDet.open = true;
  setCardStepActive(pIdx, getMissingFieldSection(fieldKey), { lockMs: 800 });

  const doFocus = () => {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.focus?.({ preventScroll: true });
    el.classList.remove('field-locate-pulse');
    void el.offsetWidth;
    el.classList.add('field-locate-pulse');
    setTimeout(() => el.classList.remove('field-locate-pulse'), 1800);
  };
  if (wasClosed) {
    setTimeout(doFocus, 40);
  } else {
    doFocus();
  }
}

function updateCardSummaryDom(pIdx) {
  const p = state.builderProducts[pIdx];
  if (!p) return;
  const titleEl = document.getElementById(`pSummaryTitle-${pIdx}`);
  const metaEl = document.getElementById(`pSummaryMeta-${pIdx}`);
  const badgeEl = document.getElementById(`pSummaryBadge-${pIdx}`);
  const missingBarEl = document.getElementById(`pMissingBar-${pIdx}`);
  const letter = String.fromCharCode(65 + (pIdx % 26));
  const subLabel = state.subCategories.find((s) => s.id === p.subCategoryId)?.label?.split('(')[0]?.trim() || p.subCategoryId;
  if (titleEl) {
    titleEl.textContent = p.styleNo
      ? `${p.styleNo}${p.cnName ? ` · ${p.cnName}` : ''}`
      : `产品 ${letter}（待填款号）`;
  }
  const mode = getProductVariationMode(p);
  const activeVars = mode !== 'NONE' ? (p.variants || []) : (p.variants || []).slice(0, 1);
  const prices = activeVars.map((v) => Number(v.priceUsd)).filter((n) => n > 0);
  const priceText = prices.length ? `$${Math.min(...prices).toFixed(2)}` : '未定价';
  const varText = isDynamicProduct(p) && mode !== 'NONE' ? (getSelectedBlueprintTheme(p)?.label || '请选择主题') + ' · ' + activeVars.length + '条变体' : mode === 'NONE'
    ? '单品无变体'
    : (mode === 'COLOR_ONLY'
      ? `仅颜色 · ${activeVars.length}色`
      : (mode === 'SIZE_ONLY' ? `仅尺码 · ${activeVars.length}码` : `色×码 · ${activeVars.length}条变体`));
  const exemptCount = activeVars.filter((v) => v.gtinExempt !== false).length;
  const upcText = exemptCount === activeVars.length ? '免UPC' : (exemptCount === 0 ? '填UPC/店码池' : '混合UPC');
  if (metaEl) metaEl.textContent = `${subLabel} · ${varText} · ${priceText} · ${upcText}`;

  const missing = getProductMissingFields(p);
  if (badgeEl) {
    if (missing.length) {
      badgeEl.className = 'badge badge-warn badge-jump-missing';
      badgeEl.textContent = `缺 ${missing.length} 项必填 ↗`;
      badgeEl.title = `点击快速定位下一处必填项：${missing.map((m) => m.label).join('、')}`;
    } else {
      badgeEl.className = 'badge badge-ok';
      badgeEl.textContent = '✓ 必填项齐全';
      badgeEl.title = '可直接生成表格并导入';
      delete badgeEl.dataset.cycleIdx;
    }
  }

  // 实时用柔和琥珀边框标出所有空白必填项，肉眼一眼看清缺哪格
  const cardEl = document.querySelector(`details.product-card[data-pidx="${pIdx}"]`);
  if (cardEl) {
    cardEl.querySelectorAll('.builder-req-empty').forEach((el) => el.classList.remove('builder-req-empty'));
    for (const m of missing) {
      document.getElementById(`b-${pIdx}-${m.key}`)?.classList.add('builder-req-empty');
    }
  }

  // 同步左侧 5 步导航栏每步的就绪 / 缺项徽章
  const secMissingCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const m of missing) {
    const secNum = getMissingFieldSection(m.key);
    secMissingCounts[secNum] = (secMissingCounts[secNum] || 0) + 1;
  }
  for (let sec = 1; sec <= 5; sec++) {
    const stepBadge = document.getElementById(`pStepBadge-${pIdx}-${sec}`);
    if (!stepBadge) continue;
    const cnt = secMissingCounts[sec] || 0;
    if (cnt > 0) {
      stepBadge.className = 'product-step-pill step-warn';
      stepBadge.textContent = `缺 ${cnt} 项`;
    } else {
      stepBadge.className = 'product-step-pill step-ok';
      stepBadge.textContent = '✓ 就绪';
    }
  }
  const dimCountEl = document.getElementById(`pDimCount-${pIdx}`);
  if (dimCountEl) {
    const dimCnt = ['itemLengthCm', 'itemWidthCm', 'itemHeightCm', 'itemWeightKg', 'pkgLengthCm', 'pkgWidthCm', 'pkgHeightCm', 'pkgWeightKg']
      .filter((k) => Number(p[k]) > 0).length;
    dimCountEl.textContent = `已填 ${dimCnt} 项`;
    dimCountEl.classList.toggle('hidden', dimCnt === 0);
  }

  // 在卡片最顶部显示可点击直达标签条 + 批量生成提示
  if (missingBarEl) {
    if (!missing.length) {
      missingBarEl.classList.add('hidden');
      missingBarEl.innerHTML = '';
    } else {
      const chipsHtml = missing.slice(0, 8).map((m) =>
        `<button type="button" class="missing-jump-chip" data-pidx="${pIdx}" data-mkey="${esc(m.key)}" title="点击立即滚动定位并高亮「${esc(m.label)}」">${esc(m.label)} ↗</button>`
      ).join('');
      const moreHtml = missing.length > 8
        ? `<span class="muted">…等共 ${missing.length} 项</span>`
        : '';
      const hasVarCellMissing = missing.some((m) => m.key.startsWith('variantSize-') || m.key.startsWith('variantColor-'));
      const canBatchGenVars = mode !== 'NONE' && hasVarCellMissing && (
        (mode === 'COLOR_SIZE' && String(p.quickColors || '').trim() && String(p.quickSizes || '').trim()) ||
        (mode === 'SIZE_ONLY' && String(p.quickSizes || '').trim()) ||
        (mode === 'COLOR_ONLY' && String(p.quickColors || '').trim())
      );
      const batchHintBtn = canBatchGenVars
        ? `<button type="button" class="btn btn-sm btn-primary builder-gen-vars-btn" data-pidx="${pIdx}" title="上方已填批量色/码，点此一键生成完整变体行补齐空位">⚡ 按上方批量色/码一键生成</button>`
        : '';
      missingBarEl.className = 'builder-missing-bar';
      missingBarEl.innerHTML = `
        <strong>🎯 待补 ${missing.length} 项必填（点标签直达定位）：</strong>
        ${chipsHtml}
        ${moreHtml}
        ${batchHintBtn}
      `;
    }
  }

  const footerLbl = document.getElementById(`pFooterLabel-${pIdx}`);
  if (footerLbl) {
    footerLbl.textContent = `第 ${pIdx + 1} 款${p.styleNo ? `（${p.styleNo}）` : ''}区域结束`;
  }
  syncBuilderSelectionUi();
}

function getTextLimitSpec(fieldName, p = null) {
  switch (fieldName) {
    case 'enTitle':
      return { max: productTitleLimit(p), unit: '字符', label: '商品名称', isBytes: false };
    case 'enHighlights':
      if (getProductBlueprint(p)?.titlePolicy?.hasHighlights === false) return null;
      return { max: 125, unit: '字符', label: '商品亮点', isBytes: false };
    case 'enBullet1':
    case 'enBullet2':
    case 'enBullet3':
    case 'enBullet4':
    case 'enBullet5':
    case 'enBullet6':
      return { max: 500, unit: '字符', label: '要点描述', isBytes: false };
    case 'enDescription':
      return { max: 2000, unit: '字符', label: '产品描述', isBytes: false };
    case 'enSearchTerms':
      return { max: 250, unit: '字节', label: '后台搜索词', isBytes: true };
    default:
      return null;
  }
}

function measureLimitValueLength(rawVal, isBytes = false) {
  const s = String(rawVal || '');
  if (!isBytes) return s.length;
  return new TextEncoder().encode(s).length;
}

function syncFieldLimitWarning(pIdx, fieldName, rawVal) {
  const spec = getTextLimitSpec(fieldName, state.builderProducts[pIdx]);
  if (!spec) return false;
  const len = measureLimitValueLength(rawVal, spec.isBytes);
  const cntEl = document.getElementById(`cnt-${pIdx}-${fieldName}`);
  if (cntEl) {
    cntEl.textContent = `${len} / ${spec.max}${spec.isBytes ? ' 字节' : ''}`;
    cntEl.classList.toggle('over-limit', len > spec.max);
  }
  const inpEl = document.getElementById(`b-${pIdx}-${fieldName}`);
  const errEl = document.getElementById(`err-${pIdx}-${fieldName}`);
  const over = len > spec.max;
  if (over) {
    inpEl?.setAttribute('aria-invalid', 'true');
    if (errEl) {
      errEl.textContent = `⚠ ${spec.label}已超出 ${len - spec.max} ${spec.unit}（当前 ${len} / 上限 ${spec.max} ${spec.unit}），请精简！`;
      errEl.dataset.limitWarn = '1';
      errEl.classList.remove('hidden');
    }
  } else if (errEl?.dataset.limitWarn === '1') {
    delete errEl.dataset.limitWarn;
    errEl.textContent = '';
    errEl.classList.add('hidden');
    inpEl?.setAttribute('aria-invalid', 'false');
  }
  return over;
}

function renderBuilderProducts() {
  const container = document.getElementById('builderProductsList');
  if (!container) return;
  if (!state.builderProducts.length) {
    state.builderProducts.push(createEmptyBuilderProduct());
  }

  const subCatOptions = (selId) => buildSubCategorySelectHtml(selId);

  const LEGACY_FIELD_HELP_TEXT = {
    fabric: '列出所有面料成分并用 % 表示（如 85% Nylon, 15% Spandex；中文可写 85%锦纶 15%氨纶 自动转换）',
    styleName: '提供产品的样式/风格描述（如 日常 / 蕾丝 / 运动 / 无痕）',
    itemStyle: '填写细分类目对应的款式词（如 Briefs、Bikini、Thong、Push-Up）',
    specialSize: '填写尺码适用人群或特殊尺码分类（常规通常填 标准 / Standard）',
    unitCount: '填入商品计价数量与单位（如 1、3 Count 或 2 4 Ounce）',
    closureType: '说明产品闭合或穿着方式（如 后排扣 / 套头 / 前扣）',
    strapType: '说明文胸肩带类型（如 可调节 / 固定肩带 / 无肩带）',
    underwireType: '指明是否有钢圈支撑（如 无钢圈 / 有钢圈）',
    backStyle: '描述文胸或上装背部设计样式（如 U Back / Racerback）',
    braDesign: '描述罩杯版型设计（如 T-Shirt / Push-Up / Full Coverage）',
    riseStyle: '描述内裤或下装腰位高度（如 高腰 / 中腰 / 低腰）',
    batteriesRequired: '指明使用本商品是否需要电池（服饰内衣通常选“否”）'
  };

  const renderLabelWithTip = (req, labelText, tipText) => {
    const reqMark = req ? '<span class="req-mark" aria-hidden="true">*</span>' : '';
    const tip = String(tipText || '').trim();
    if (!tip) return `<span>${reqMark}${esc(labelText)}</span>`;
    return `<span class="field-label-tip" tabindex="0">${reqMark}${esc(labelText)}<span class="field-tip-icon" aria-hidden="true">?</span><span class="field-tip-popover" role="tooltip">${esc(tip)}</span></span>`;
  };

  const fieldInput = (pIdx, p, fieldName, labelText, opts = {}) => {
    const req = isFieldRequiredForProduct(p, fieldName);
    const id = `b-${pIdx}-${fieldName}`;
    const errId = `err-${pIdx}-${fieldName}`;
    const suggestAttr = opts.datalist
      ? `data-suggest="${opts.datalist}" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="comboMenu"`
      : '';
    const extraAttrs = opts.type === 'number'
      ? `type="number" step="${opts.step || '0.01'}" min="0"`
      : `type="text"`;
    const val = esc(p[fieldName] ?? '');
    const suffixTag = req ? '<span class="badge badge-req-soft">必填</span>' : '<span class="muted">选填</span>';
    const limitSpec = getTextLimitSpec(fieldName, p);
    const curLen = limitSpec ? measureLimitValueLength(p[fieldName] || '', limitSpec.isBytes) : String(p[fieldName] || '').length;
    const counterHtml = opts.maxLen
      ? `<span id="cnt-${pIdx}-${fieldName}" class="char-counter ${curLen > opts.maxLen ? 'over-limit' : ''}">${curLen} / ${opts.maxLen}${limitSpec?.isBytes ? ' 字节' : ''}</span>`
      : suffixTag;
    const inpHtml = `<input id="${id}" name="${fieldName}" class="builder-control" data-pidx="${pIdx}" data-field="${fieldName}"
          ${extraAttrs} ${suggestAttr} value="${val}" placeholder="${esc(opts.placeholder || '')}"
          ${req ? 'required' : ''} ${opts.noSpell ? 'autocorrect="off" autocapitalize="none" spellcheck="false"' : ''}
          data-error="${errId}" aria-invalid="false" />`;
    const controlBlock = opts.datalist
      ? `<div class="combo-wrap">${inpHtml}<button type="button" class="combo-caret" tabindex="-1" aria-hidden="true" title="选择常用项">▾</button></div>`
      : (opts.pickDirBtn
        ? `<div class="inline-row" style="gap:6px;">${inpHtml}<button type="button" class="btn btn-sm builder-pick-dir-btn" data-pidx="${pIdx}">📂 选择路径</button></div>`
        : inpHtml);
    const tipText = opts.helpText || LEGACY_FIELD_HELP_TEXT[fieldName] || '';
    return `
      <div class="builder-field ${opts.fullSpan ? 'full-span' : ''}">
        <label for="${id}">
          ${renderLabelWithTip(req, labelText, tipText)}
          ${counterHtml}
        </label>
        ${controlBlock}
        <span id="${errId}" class="field-error-text hidden"></span>
      </div>
    `;
  };

  container.innerHTML = state.builderProducts.map((p, pIdx) => {
    const bp = getProductBlueprint(p);
    const dynamic = isDynamicProduct(p);
    const maxTitleChars = productTitleLimit(p);
    const hasHighlights = bp?.titlePolicy?.hasHighlights !== false;
    const pantyReq = isPantySubCat(p.subCategoryId);
    const mode = getProductVariationMode(p);
    const hasVar = mode !== 'NONE';
    const showColorCol = mode === 'COLOR_SIZE' || mode === 'COLOR_ONLY' || mode === 'NONE';
    const showSizeCol = mode === 'COLOR_SIZE' || mode === 'SIZE_ONLY' || mode === 'NONE';
    const colorReq = mode === 'COLOR_SIZE' || mode === 'COLOR_ONLY' || mode === 'NONE';
    const sizeReq = mode === 'COLOR_SIZE' || mode === 'SIZE_ONLY' || mode === 'NONE';
    const activeVars = hasVar ? (p.variants || []) : (p.variants || []).slice(0, 1);
    const vtPlaceholder = mode === 'COLOR_ONLY'
      ? '留空自动生成：父标题, 英文色'
      : (mode === 'SIZE_ONLY'
        ? '留空自动生成：父标题, 尺码'
        : (mode === 'NONE' ? '单品可留空' : '留空自动生成：父标题, 英文色, 码'));
    const hasOptValues = Boolean(
      String(p.enHighlights || '').trim() || String(p.enBullet2 || '').trim() ||
      String(p.enBullet3 || '').trim() || String(p.enBullet4 || '').trim() ||
      String(p.enBullet5 || '').trim() || String(p.enBullet6 || '').trim() || String(p.enSearchTerms || '').trim()
    );

    const isSelected = p.selected !== false;
    return `
      <details class="product-card product-theme-${pIdx % 6} ${isSelected ? '' : 'product-unselected'}" data-pidx="${pIdx}" ${p.open !== false ? 'open' : ''}>
        <summary class="product-card-summary">
          <div class="product-summary-left">
            <label class="product-select-wrap" title="勾选后参与导出表格或导入货盘（不勾则暂存保留）">
              <input type="checkbox" class="builder-select-cb" data-pidx="${pIdx}" ${isSelected ? 'checked' : ''} aria-label="选择第 ${pIdx + 1} 款" />
            </label>
            <span class="product-chevron" aria-hidden="true">▸</span>
            <span class="product-index-pill">第 ${pIdx + 1} 款</span>
            <strong id="pSummaryTitle-${pIdx}"></strong>
            <span id="pSummaryMeta-${pIdx}" class="muted"></span>
            <button type="button" id="pSummaryBadge-${pIdx}" class="badge badge-warn" data-pidx="${pIdx}"></button>
          </div>
          <div class="product-summary-actions">
            <button type="button" class="btn btn-sm builder-dup-btn" data-pidx="${pIdx}" title="复制本款参数创建下一款">📋 复制为新款</button>
            ${state.builderProducts.length > 1
              ? `<button type="button" class="btn btn-sm btn-danger builder-del-btn" data-pidx="${pIdx}">删除款</button>`
              : ''}
          </div>
        </summary>

        <div class="product-card-body">
          <div class="product-card-layout">
            <aside class="product-step-aside">
              <nav class="product-step-nav" aria-label="第 ${pIdx + 1} 款填款步骤导航">
                <div class="product-step-nav-title">填款步骤导航</div>
                <a href="#p-${pIdx}-sec-1" class="product-step-link" data-pidx="${pIdx}" data-sec="1" aria-current="true">
                  <span class="product-step-label">1. 基础与图库</span>
                  <span id="pStepBadge-${pIdx}-1" class="product-step-pill step-ok">✓ 就绪</span>
                </a>
                <a href="#p-${pIdx}-sec-2" class="product-step-link" data-pidx="${pIdx}" data-sec="2" aria-current="false">
                  <span class="product-step-label">2. 英文文案</span>
                  <span id="pStepBadge-${pIdx}-2" class="product-step-pill step-ok">✓ 就绪</span>
                </a>
                <a href="#p-${pIdx}-sec-3" class="product-step-link" data-pidx="${pIdx}" data-sec="3" aria-current="false">
                  <span class="product-step-label">3. 变体与配图</span>
                  <span id="pStepBadge-${pIdx}-3" class="product-step-pill step-ok">✓ 就绪</span>
                </a>
                <a href="#p-${pIdx}-sec-4" class="product-step-link" data-pidx="${pIdx}" data-sec="4" aria-current="false">
                  <span class="product-step-label">4. 产品详情</span>
                  <span id="pStepBadge-${pIdx}-4" class="product-step-pill step-ok">✓ 就绪</span>
                </a>
                <a href="#p-${pIdx}-sec-5" class="product-step-link" data-pidx="${pIdx}" data-sec="5" aria-current="false">
                  <span class="product-step-label">5. 尺寸和重量</span>
                  <span id="pStepBadge-${pIdx}-5" class="product-step-pill step-ok">✓ 就绪</span>
                </a>
              </nav>
            </aside>
            <div class="product-step-content">
              <div id="pMissingBar-${pIdx}" class="builder-missing-bar hidden"></div>
              <!-- 1. 基础信息、品类与款号 -->
              <fieldset id="p-${pIdx}-sec-1" class="builder-fieldset" tabindex="-1">
                <legend class="sr-only">1. 基础信息、品类与款号</legend>
                <div class="builder-sec-head">
                  <div class="builder-sec-head-left">
                    <span class="builder-sec-num">01</span>
                    <span class="builder-sec-title">基础信息、品类与款号</span>
                  </div>
                  <span class="builder-sec-sub">选图片目录自动提取款号</span>
                </div>
                <div class="builder-sec-body">
                  <div class="builder-grid-2">
                    ${fieldInput(pIdx, p, 'cnName', '中文品名', { placeholder: '如：无钢圈聚拢文胸（内部辨识用）' })}
                    ${fieldInput(pIdx, p, 'referenceAsin', '竞品 ASIN（推荐）', { placeholder: '填子体ASIN复制类目，留空走预设类目', noSpell: true })}
                    <div class="builder-field full-span">
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
                        <label for="b-${pIdx}-subCategoryId" style="margin:0;"><span><span class="req-mark" aria-hidden="true">*</span>产品品类（决定必填蓝图）</span></label>
                        <span class="subcat-search-wrap" style="width:240px;max-width:100%;">
                          <input type="text" class="builder-subcat-search" data-pidx="${pIdx}" placeholder="🔍 搜索类目（中文 / 英文 / 节点ID）..." style="padding:4px 8px;font-size:12px;" />
                          <button type="button" class="subcat-search-clear builder-subcat-clear hidden" data-pidx="${pIdx}" title="清空搜索" aria-label="清空搜索">✕</button>
                        </span>
                      </div>
                      <select id="b-${pIdx}-subCategoryId" class="builder-control builder-subcat" data-pidx="${pIdx}" data-field="subCategoryId">
                        ${subCatOptions(p.subCategoryId)}
                      </select>
                      <div class="subcat-path-preview">${renderSubCatPathPreview(p.subCategoryId)}</div>
                    </div>
                    <div class="builder-dir-style-row full-span">
                      ${fieldInput(pIdx, p, 'imageDir', '本款独立图片目录（留空按全局总目录）', { placeholder: '如 G:\\...\\产品图片\\BR-2603', noSpell: true, pickDirBtn: true })}
                      ${fieldInput(pIdx, p, 'styleNo', '款号（自动填入）', { placeholder: '如 BR-2603', noSpell: true })}
                    </div>
                    <div id="imgColorBar-${pIdx}" class="img-color-assist-bar full-span hidden"></div>
                  </div>
                </div>
              </fieldset>

              <!-- 2. 英文文案直填（不自动生成） -->
              <fieldset id="p-${pIdx}-sec-2" class="builder-fieldset" tabindex="-1">
                <legend class="sr-only">2. 英文文案直填</legend>
                <div class="builder-sec-head">
                  <div class="builder-sec-head-left">
                    <span class="builder-sec-num">02</span>
                    <span class="builder-sec-title">英文文案直填</span>
                  </div>
                  <span class="builder-sec-sub">表格填好后软件原样直填，绝不自动乱改</span>
                </div>
                <div class="builder-sec-body">
                  ${fieldInput(pIdx, p, 'enTitle', '商品名称（英文，≤' + maxTitleChars + ' 字符）', { placeholder: '英文商品名称', maxLen: maxTitleChars })}
                  ${hasHighlights ? fieldInput(pIdx, p, 'enHighlights', '商品亮点 (Product Highlights，选填 ≤125字符)', { placeholder: '逗号分隔英文短语', maxLen: 125 }) : '<p class="muted">该类目无商品亮点字段</p>'}
                  <div class="builder-field">
                    <label for="b-${pIdx}-enDescription">
                      <span><span class="req-mark" aria-hidden="true">*</span>产品描述 (Product Description，≤2000 字符)</span>
                      <span id="cnt-${pIdx}-enDescription" class="char-counter ${String(p.enDescription || '').length > 2000 ? 'over-limit' : ''}">${String(p.enDescription || '').length} / 2000</span>
                    </label>
                    <textarea id="b-${pIdx}-enDescription" name="enDescription" class="builder-control" rows="2"
                      data-pidx="${pIdx}" data-field="enDescription" required
                      placeholder="英文产品描述正文" data-error="err-${pIdx}-enDescription" aria-invalid="false">${esc(p.enDescription || '')}</textarea>
                    <span id="err-${pIdx}-enDescription" class="field-error-text hidden"></span>
                  </div>
                  <div class="builder-grid-2">
                    ${fieldInput(pIdx, p, 'enBullet1', '要点 1（五点描述至少填第 1 条，≤500 字符）', { placeholder: '英文核心卖点 1', maxLen: 500 })}
                    ${fieldInput(pIdx, p, 'enBullet2', '要点 2 (推荐，≤500 字符)', { placeholder: '英文卖点 2', maxLen: 500 })}
                    ${fieldInput(pIdx, p, 'enBullet3', '要点 3 (推荐，≤500 字符)', { placeholder: '英文卖点 3', maxLen: 500 })}
                    ${fieldInput(pIdx, p, 'enBullet4', '要点 4 (推荐，≤500 字符)', { placeholder: '英文卖点 4', maxLen: 500 })}
                    ${fieldInput(pIdx, p, 'enBullet5', '要点 5 (推荐，≤500 字符)', { placeholder: '英文卖点 5', maxLen: 500 })}
                    ${fieldInput(pIdx, p, 'enBullet6', '要点 6 (推荐，≤500 字符，选填，留空不填)', { placeholder: '英文卖点 6（选填，留空不填）', maxLen: 500 })}
                  </div>
                  ${fieldInput(pIdx, p, 'enSearchTerms', '后台搜索词 (Search Terms 推荐，≤250 字节)', { placeholder: '空格分隔英文关键词', maxLen: 250 })}
                </div>
              </fieldset>

              <!-- 3. 变体关系、配图颜色与免 UPC -->
              <fieldset id="p-${pIdx}-sec-3" class="builder-fieldset" tabindex="-1">
                <legend class="sr-only">3. 变体关系、配图颜色与免 UPC 设置</legend>
                <div class="builder-sec-head">
                  <div class="builder-sec-head-left">
                    <span class="builder-sec-num">03</span>
                    <span class="builder-sec-title">变体关系、配图颜色与免 UPC 设置</span>
                  </div>
                  <span class="builder-sec-sub">图库颜色同屏联控 · 支持一键填入与配图核对</span>
                </div>
                <div class="builder-sec-body">
                  ${dynamic ? renderDynamicVariation(p, pIdx) : `
                  <div class="variant-toolbar">
                    <div class="radio-pills" role="radiogroup" aria-label="变体模式">
                      <span>变体类型：</span>
                      <label>
                        <input type="radio" name="varMode-${pIdx}" value="COLOR_SIZE" ${mode === 'COLOR_SIZE' ? 'checked' : ''} class="builder-varmode-radio" data-pidx="${pIdx}" />
                        颜色 + 尺码
                      </label>
                      <label>
                        <input type="radio" name="varMode-${pIdx}" value="COLOR_ONLY" ${mode === 'COLOR_ONLY' ? 'checked' : ''} class="builder-varmode-radio" data-pidx="${pIdx}" />
                        仅颜色变体
                      </label>
                      <label>
                        <input type="radio" name="varMode-${pIdx}" value="SIZE_ONLY" ${mode === 'SIZE_ONLY' ? 'checked' : ''} class="builder-varmode-radio" data-pidx="${pIdx}" />
                        仅尺码变体
                      </label>
                      <label>
                        <input type="radio" name="varMode-${pIdx}" value="NONE" ${mode === 'NONE' ? 'checked' : ''} class="builder-varmode-radio" data-pidx="${pIdx}" />
                        无变体（单品）
                      </label>
                    </div>
                    <div class="inline-row" style="gap:10px;flex-wrap:wrap;">
                      <label class="inline-row builder-check-label">
                        <input type="checkbox" class="builder-product-exempt-cb" data-pidx="${pIdx}" ${p.gtinExempt !== false ? 'checked' : ''} />
                        <span>整款免 UPC (GTIN 豁免)</span>
                      </label>
                      ${hasVar ? `<button type="button" class="btn btn-sm builder-fill-vtitles-btn" data-pidx="${pIdx}">✨ 按父标题自动填充变体标题</button>` : ''}
                    </div>
                  </div>

                  <div id="colorMatchHint-${pIdx}" class="color-gallery-panel hidden"></div>

                  ${hasVar ? `
                    <div class="variant-quick-gen">
                      ${mode === 'SIZE_ONLY' ? `
                        <label><span><span class="req-mark">*</span>固定颜色（必填 · 填详情页与配图）</span>
                          <input id="b-${pIdx}-fixedColor" type="text" class="builder-quick-input" data-pidx="${pIdx}" data-field="fixedColor" data-error="err-${pIdx}-fixedColor" aria-invalid="false" value="${esc(p.fixedColor || '')}" placeholder="如 黑色 / Black（产品详情页必填）" />
                          <span id="err-${pIdx}-fixedColor" class="field-error-text hidden"></span>
                        </label>
                      ` : `
                        <label>批量颜色（逗号隔开）
                          <input id="b-${pIdx}-quickColors" type="text" class="builder-quick-input" data-pidx="${pIdx}" data-field="quickColors" value="${esc(p.quickColors || '')}" placeholder="${mode === 'COLOR_ONLY' ? '例如：黑色, 白色, 粉色, 肤色 或 Black, White, Black+White' : '例如：黑色, 杏色'}" />
                        </label>
                      `}
                      ${mode === 'COLOR_ONLY' ? `
                        <label><span><span class="req-mark">*</span>固定尺码（必填 · 填详情页）</span>
                          <input id="b-${pIdx}-fixedSize" type="text" class="builder-quick-input" data-pidx="${pIdx}" data-field="fixedSize" data-error="err-${pIdx}-fixedSize" aria-invalid="false" value="${esc(p.fixedSize || '')}" placeholder="如 均码 / M / 34B（产品详情页必填）" />
                          <span id="err-${pIdx}-fixedSize" class="field-error-text hidden"></span>
                        </label>
                      ` : `
                        <label>批量尺码（逗号隔开）
                          <input type="text" class="builder-quick-input" data-pidx="${pIdx}" data-field="quickSizes" value="${esc(p.quickSizes || '')}" placeholder="例如：34B, 34C, 36B 或 S, M, L" />
                        </label>
                      `}
                      <label>统一美金价 ($)
                        <input type="number" step="0.01" min="0" class="builder-quick-input" data-pidx="${pIdx}" data-field="quickPrice" value="${esc(p.quickPrice || '')}" placeholder="22.99" />
                      </label>
                      <button type="button" class="btn btn-sm btn-primary builder-gen-vars-btn" data-pidx="${pIdx}">⚡ 生成变体行</button>
                      <button type="button" class="btn btn-sm builder-add-var-btn" data-pidx="${pIdx}">＋ 加1行</button>
                    </div>
                  ` : ''}

                  <table class="variant-editor-table">
                    <thead>
                      <tr>
                        ${showColorCol ? `<th style="width:14%;">${colorReq ? '<span class="req-mark">*</span>颜色' : '颜色(选填)'}</th>` : ''}
                        ${showSizeCol ? `<th style="width:11%;">${sizeReq ? '<span class="req-mark">*</span>尺码' : '尺码(选填)'}</th>` : ''}
                        <th style="width:11%;"><span class="req-mark">*</span>美金售价($)</th>
                        <th style="width:${showColorCol && showSizeCol ? '32%' : '42%'};">变体标题 (≤${maxTitleChars}字符，留空自动拼色码)</th>
                        <th style="width:9%;">免UPC</th>
                        <th style="width:17%;">UPC/EAN 条码</th>
                        ${hasVar ? '<th style="width:6%;">删</th>' : ''}
                      </tr>
                    </thead>
                    <tbody>
                      ${activeVars.map((v, vIdx) => {
                        const vtLen = String(v.variantTitle || '').length;
                        const exempt = v.gtinExempt !== false;
                        return `
                          <tr>
                            ${showColorCol ? `
                              <td>
                                <input type="text" id="b-${pIdx}-variantColor-${vIdx}" class="builder-control builder-var-input"
                                  data-pidx="${pIdx}" data-vidx="${vIdx}" data-vfield="color"
                                  value="${esc(v.color || '')}" placeholder="${colorReq ? '如 黑色' : '如 黑色(选填)'}" ${colorReq ? 'required' : ''} aria-invalid="false" />
                              </td>
                            ` : ''}
                            ${showSizeCol ? `
                              <td>
                                <input type="text" id="b-${pIdx}-variantSize-${vIdx}" class="builder-control builder-var-input"
                                  data-pidx="${pIdx}" data-vidx="${vIdx}" data-vfield="size"
                                  value="${esc(v.size || '')}" placeholder="${sizeReq ? '34B / M' : '如 M / 均码(选填)'}" ${sizeReq ? 'required' : ''} autocorrect="off" spellcheck="false" aria-invalid="false" />
                              </td>
                            ` : ''}
                            <td>
                              <input type="number" step="0.01" min="0" id="b-${pIdx}-variantPrice-${vIdx}" class="builder-control builder-var-input"
                                data-pidx="${pIdx}" data-vidx="${vIdx}" data-vfield="priceUsd"
                                value="${esc(v.priceUsd || '')}" placeholder="22.99" required aria-invalid="false" />
                            </td>
                            <td>
                              <div class="inline-row" style="gap:4px;">
                                <input type="text" id="b-${pIdx}-variantTitle-${vIdx}" class="builder-control builder-var-input"
                                  data-pidx="${pIdx}" data-vidx="${vIdx}" data-vfield="variantTitle"
                                  value="${esc(v.variantTitle || '')}" placeholder="${esc(vtPlaceholder)}" aria-invalid="false" />
                                <span id="vcnt-${pIdx}-${vIdx}" class="char-counter ${vtLen > maxTitleChars ? 'over-limit' : ''}" style="white-space:nowrap;">${vtLen}/${maxTitleChars}</span>
                              </div>
                            </td>
                            <td>
                              <input type="checkbox" class="builder-var-exempt-cb" data-pidx="${pIdx}" data-vidx="${vIdx}" ${exempt ? 'checked' : ''} title="勾选则免UPC" />
                            </td>
                            <td>
                              <input type="text" id="b-${pIdx}-variantBarcode-${vIdx}" class="builder-control builder-var-input"
                                data-pidx="${pIdx}" data-vidx="${vIdx}" data-vfield="barcode"
                                value="${exempt ? '' : esc(v.barcode || '')}" ${exempt ? 'disabled' : ''}
                                placeholder="${exempt ? '免UPC豁免' : '填UPC或留空领店码池'}" autocorrect="off" spellcheck="false" aria-invalid="false" />
                            </td>
                            ${hasVar ? `
                              <td>
                                <button type="button" class="btn btn-sm btn-danger builder-del-var-btn" data-pidx="${pIdx}" data-vidx="${vIdx}" ${activeVars.length <= 1 ? 'disabled' : ''}>×</button>
                              </td>
                            ` : ''}
                          </tr>
                        `;
                      }).join('')}
                    </tbody>
                  </table>
                  `}
                </div>
              </fieldset>

              <!-- 4. 产品详情：仅必填项 -->
              <fieldset id="p-${pIdx}-sec-4" class="builder-fieldset" tabindex="-1">
                <legend class="sr-only">4. 产品详情 · 带 * 必填项</legend>
                <div class="builder-sec-head">
                  <div class="builder-sec-head-left">
                    <span class="builder-sec-num">04</span>
                    <span class="builder-sec-title">产品详情 · 带 * 必填项</span>
                  </div>
                  <span class="builder-sec-sub">${dynamic ? "按当前类目蓝图显示" : "<code>型号名称 / 制造商(品牌名或Generic) / 部门 / 目标性别 / 年龄 / 保養說明</code> 软件自动填"}</span>
                </div>
                <div class="builder-sec-body">
                  ${dynamic ? renderDynamicDetails(p, pIdx) : `
                  <div class="builder-grid-4">
                    ${fieldInput(pIdx, p, 'fabric', '面料成分', { datalist: 'dl-fabric', placeholder: '如 82%锦纶, 18%氨纶' })}
                    ${fieldInput(pIdx, p, 'styleName', '风格 (Style)', { datalist: 'dl-style', placeholder: '无痕 / 日常 / 波西米亚' })}
                    ${fieldInput(pIdx, p, 'itemStyle', '商品款式', { datalist: 'dl-item-style', placeholder: '比基尼内裤 / 无钢圈背心文胸 / 吊带背心文胸' })}
                    ${fieldInput(pIdx, p, 'specialSize', '特殊尺寸', { datalist: 'dl-special-size', placeholder: '标准 / 大码' })}
                    ${fieldInput(pIdx, p, 'unitCount', '单位计数', { placeholder: '1 或 3 Count' })}
                    ${fieldInput(pIdx, p, 'closureType', '扣合類型 (闭合方式)', { datalist: 'dl-closure', placeholder: '如 后排扣 / 套头 / 前扣' })}
                    ${fieldInput(pIdx, p, 'strapType', '肩带类型', { datalist: 'dl-strap', placeholder: '如 可调节肩带 / 无肩带' })}
                    ${fieldInput(pIdx, p, 'underwireType', '内衣类型 (钢圈)', { datalist: 'dl-underwire', placeholder: '如 无钢圈 / 有钢圈' })}
                    ${fieldInput(pIdx, p, 'backStyle', '背部样式', { datalist: 'dl-back-style', placeholder: '如 U型背 / 工字背 / 交叉背' })}
                    ${fieldInput(pIdx, p, 'braDesign', '胸罩设计', { datalist: 'dl-bra-design', placeholder: '如 T恤日常文胸 / 定型模杯文胸 / 聚拢文胸' })}
                    ${fieldInput(pIdx, p, 'riseStyle', pantyReq ? '腰型(内裤必填)' : '腰型', { datalist: 'dl-rise', placeholder: pantyReq ? '高腰 / 中腰 / 低腰' : '文胸可留空' })}
                    <div class="builder-field">
                      <label for="b-${pIdx}-batteriesRequired">
                        <span><span class="req-mark" aria-hidden="true">*</span>需要电池吗？</span>
                        <span class="field-tag field-tag-req">必填</span>
                      </label>
                      <select id="b-${pIdx}-batteriesRequired" class="builder-control" data-pidx="${pIdx}" data-field="batteriesRequired">
                        <option value="否" ${(p.batteriesRequired || '否') !== '是' ? 'selected' : ''}>否</option>
                        <option value="是" ${p.batteriesRequired === '是' ? 'selected' : ''}>是</option>
                      </select>
                    </div>
                  </div>`}
                </div>
              </fieldset>

              <!-- 5. 尺寸和重量：产品尺寸和重量 + 包装长宽高和重量（默认收缩） -->
              <fieldset id="p-${pIdx}-sec-5" class="builder-fieldset" tabindex="-1">
                <legend class="sr-only">5. 尺寸和重量</legend>
                ${(() => {
                  const filledDimCount = ['itemLengthCm', 'itemWidthCm', 'itemHeightCm', 'itemWeightKg', 'pkgLengthCm', 'pkgWidthCm', 'pkgHeightCm', 'pkgWeightKg']
                    .filter((k) => Number(p[k]) > 0).length;
                  const itemDimUnit = p.itemDimUnit === 'Inches' ? 'Inches' : 'Centimeters';
                  const itemWeightUnit = p.itemWeightUnit === 'Pounds' ? 'Pounds' : 'Kilograms';
                  const pkgDimUnit = p.pkgDimUnit === 'Inches' ? 'Inches' : 'Centimeters';
                  const pkgWeightUnit = p.pkgWeightUnit === 'Pounds' ? 'Pounds' : 'Kilograms';
                  const itemLenShort = itemDimUnit === 'Inches' ? 'in' : 'cm';
                  const itemWtShort = itemWeightUnit === 'Pounds' ? 'lb' : 'kg';
                  const pkgLenShort = pkgDimUnit === 'Inches' ? 'in' : 'cm';
                  const pkgWtShort = pkgWeightUnit === 'Pounds' ? 'lb' : 'kg';
                  return `
                <details class="builder-sec-collapse" data-pidx="${pIdx}" ${p.dimsOpen ? 'open' : ''}>
                  <summary class="builder-sec-head builder-sec-summary">
                    <div class="builder-sec-head-left">
                      <span class="builder-sec-num">05</span>
                      <span class="builder-sec-title">尺寸和重量</span>
                      <span class="field-tag field-tag-opt">选填</span>
                      <span id="pDimCount-${pIdx}" class="badge badge-ok${filledDimCount ? '' : ' hidden'}" style="font-size:11px;padding:1px 7px;">已填 ${filledDimCount} 项</span>
                    </div>
                    <span class="builder-sec-sub">产品：尺寸和重量 / 包装：尺寸和重量 · <span class="collapse-action-text">${p.dimsOpen ? '点击收起' : '点击展开'}</span><span class="collapse-chevron" aria-hidden="true">▸</span></span>
                  </summary>
                  <div class="builder-sec-body builder-dim-groups">
                    <div class="builder-dim-group">
                      <div class="builder-dim-group-head">
                        <div class="builder-dim-group-title">产品：尺寸和重量 <span class="muted" style="font-weight:400;">（选填，留空不填）</span></div>
                        <div class="builder-dim-units">
                          <label class="builder-dim-unit-item" for="b-${pIdx}-itemDimUnit">尺寸单位
                            <select id="b-${pIdx}-itemDimUnit" class="builder-control builder-dim-unit-select" data-pidx="${pIdx}" data-field="itemDimUnit">
                              <option value="Centimeters" ${itemDimUnit === 'Centimeters' ? 'selected' : ''}>Centimeters (厘米)</option>
                              <option value="Inches" ${itemDimUnit === 'Inches' ? 'selected' : ''}>Inches (英寸)</option>
                            </select>
                          </label>
                          <label class="builder-dim-unit-item" for="b-${pIdx}-itemWeightUnit">重量单位
                            <select id="b-${pIdx}-itemWeightUnit" class="builder-control builder-dim-unit-select" data-pidx="${pIdx}" data-field="itemWeightUnit">
                              <option value="Kilograms" ${itemWeightUnit === 'Kilograms' ? 'selected' : ''}>Kilograms (千克)</option>
                              <option value="Pounds" ${itemWeightUnit === 'Pounds' ? 'selected' : ''}>Pounds (磅)</option>
                            </select>
                          </label>
                        </div>
                      </div>
                      <div class="builder-grid-4">
                        ${fieldInput(pIdx, p, 'itemLengthCm', `产品长 (${itemLenShort})`, { type: 'number', step: '0.1', placeholder: itemDimUnit === 'Inches' ? '如 8' : '如 20' })}
                        ${fieldInput(pIdx, p, 'itemWidthCm', `产品宽 (${itemLenShort})`, { type: 'number', step: '0.1', placeholder: itemDimUnit === 'Inches' ? '如 6' : '如 15' })}
                        ${fieldInput(pIdx, p, 'itemHeightCm', `产品高 (${itemLenShort})`, { type: 'number', step: '0.1', placeholder: itemDimUnit === 'Inches' ? '如 1' : '如 2' })}
                        ${fieldInput(pIdx, p, 'itemWeightKg', `产品重量 (${itemWtShort})`, { type: 'number', step: '0.001', placeholder: itemWeightUnit === 'Pounds' ? '如 0.26' : '如 0.12' })}
                      </div>
                    </div>
                    <div class="builder-dim-group">
                      <div class="builder-dim-group-head">
                        <div class="builder-dim-group-title">包装：尺寸和重量 <span class="muted" style="font-weight:400;">（选填，留空按默认包装参数兜底）</span></div>
                        <div class="builder-dim-units">
                          <label class="builder-dim-unit-item" for="b-${pIdx}-pkgDimUnit">尺寸单位
                            <select id="b-${pIdx}-pkgDimUnit" class="builder-control builder-dim-unit-select" data-pidx="${pIdx}" data-field="pkgDimUnit">
                              <option value="Centimeters" ${pkgDimUnit === 'Centimeters' ? 'selected' : ''}>Centimeters (厘米)</option>
                              <option value="Inches" ${pkgDimUnit === 'Inches' ? 'selected' : ''}>Inches (英寸)</option>
                            </select>
                          </label>
                          <label class="builder-dim-unit-item" for="b-${pIdx}-pkgWeightUnit">重量单位
                            <select id="b-${pIdx}-pkgWeightUnit" class="builder-control builder-dim-unit-select" data-pidx="${pIdx}" data-field="pkgWeightUnit">
                              <option value="Kilograms" ${pkgWeightUnit === 'Kilograms' ? 'selected' : ''}>Kilograms (千克)</option>
                              <option value="Pounds" ${pkgWeightUnit === 'Pounds' ? 'selected' : ''}>Pounds (磅)</option>
                            </select>
                          </label>
                        </div>
                      </div>
                      <div class="builder-grid-4">
                        ${fieldInput(pIdx, p, 'pkgLengthCm', `包装长 (${pkgLenShort})`, { type: 'number', step: '0.1', placeholder: pkgDimUnit === 'Inches' ? '如 10' : '如 25' })}
                        ${fieldInput(pIdx, p, 'pkgWidthCm', `包装宽 (${pkgLenShort})`, { type: 'number', step: '0.1', placeholder: pkgDimUnit === 'Inches' ? '如 8' : '如 20' })}
                        ${fieldInput(pIdx, p, 'pkgHeightCm', `包装高 (${pkgLenShort})`, { type: 'number', step: '0.1', placeholder: pkgDimUnit === 'Inches' ? '如 1.5' : '如 4' })}
                        ${fieldInput(pIdx, p, 'pkgWeightKg', `包装重量 (${pkgWtShort})`, { type: 'number', step: '0.001', placeholder: pkgWeightUnit === 'Pounds' ? '如 0.4' : '如 0.18' })}
                      </div>
                    </div>
                  </div>
                </details>`;
                })()}
              </fieldset>

              <div class="product-card-footer">
                <span id="pFooterLabel-${pIdx}">第 ${pIdx + 1} 款${p.styleNo ? `（${esc(p.styleNo)}）` : ''}区域结束</span>
                <button type="button" class="btn btn-sm builder-collapse-btn" data-pidx="${pIdx}">▲ 收起本款</button>
              </div>
            </div>
          </div>
        </div>
      </details>
    `;
  }).join('');

  state.builderProducts.forEach((bp, idx) => {
    updateCardSummaryDom(idx);
    ['enTitle', 'enHighlights', 'enDescription', 'enBullet1', 'enBullet2', 'enBullet3', 'enBullet4', 'enBullet5', 'enBullet6', 'enSearchTerms'].forEach((fk) => {
      syncFieldLimitWarning(idx, fk, bp[fk] || '');
    });
    if (bp.open !== false && (String(bp.imageDir || '').trim() || String(bp.styleNo || '').trim())) {
      renderBuilderImageColorAssist(idx);
      inspectBuilderProductImages(idx).catch(() => {});
    }
  });
  syncToggleAllBtnLabel();
  syncBuilderSelectionUi();
  initBuilderStepScrollspy();
}

function normalizeDatalistValueToZh(listId, rawVal) {
  const raw = String(rawVal || '').trim();
  if (!raw) return '';
  const dl = document.getElementById(listId);
  if (!dl) return raw;
  const lower = raw.toLowerCase();
  for (const opt of dl.querySelectorAll('option')) {
    const val = String(opt.getAttribute('value') || '').trim();
    const hint = String(opt.textContent || '').trim();
    if (hint && hint.toLowerCase() === lower && val) return val;
  }
  return raw;
}

function initOnlineBuilder() {
  if (!state.builderProducts.length) {
    try {
      const saved = JSON.parse(localStorage.getItem(BUILDER_STORAGE_KEY) || 'null');
      if (Array.isArray(saved) && saved.length) {
        saved.forEach((bp) => {
          if (bp && typeof bp === 'object') {
            bp.styleName = normalizeDatalistValueToZh('dl-style', bp.styleName);
            bp.itemStyle = normalizeDatalistValueToZh('dl-item-style', bp.itemStyle);
          }
        });
        state.builderProducts = saved;
      }
    } catch {}
  }
  if (!state.builderProducts.length) {
    state.builderProducts = [createEmptyBuilderProduct()];
  }
  setImportMode(state.importMode || 'builder');
  renderBuilderProducts();
}

function validateAndCollectBuilderProducts() {
  const statusBox = document.getElementById('builderStatusBox');
  const seenStyleNos = new Set();
  const errorMessages = [];
  let firstInvalidSelector = null;
  let firstInvalidPIdx = -1;

  const selectedEntries = state.builderProducts
    .map((p, pIdx) => ({ p, pIdx }))
    .filter(({ p }) => p.selected !== false);

  if (!selectedEntries.length) {
    if (statusBox) {
      statusBox.className = 'alert-box alert-error';
      statusBox.textContent = '请先在下方勾选至少 1 款要处理的产品，再生成表格或导入货盘。';
    }
    return null;
  }

  state.builderProducts.forEach((p, idx) => {
    if (p.selected === false) {
      const card = document.querySelector(`.product-card[data-pidx="${idx}"]`);
      card?.querySelectorAll('[aria-invalid="true"]').forEach((el) => el.setAttribute('aria-invalid', 'false'));
      card?.querySelectorAll('.field-error-text').forEach((el) => el.classList.add('hidden'));
    }
  });

  const markError = (pIdx, key, msg) => {
    const id = key.startsWith('variant') ? `b-${pIdx}-${key}` : `b-${pIdx}-${key}`;
    const el = document.getElementById(id);
    const errEl = document.getElementById(`err-${pIdx}-${key}`);
    if (el) {
      el.setAttribute('aria-invalid', 'true');
      if (!firstInvalidSelector) {
        firstInvalidSelector = `#${id}`;
        firstInvalidPIdx = pIdx;
      }
    }
    if (errEl) {
      errEl.textContent = msg;
      errEl.classList.remove('hidden');
    }
  };

  selectedEntries.forEach(({ p, pIdx }) => {
    const missing = getProductMissingFields(p);
    const stNo = String(p.styleNo || '').trim();
    if (stNo) {
      if (seenStyleNos.has(stNo.toUpperCase())) {
        missing.push({ key: 'styleNo', label: `款号 ${stNo} 重复` });
      }
      seenStyleNos.add(stNo.toUpperCase());
    }
    if (!missing.length && !isDynamicProduct(p) && getProductVariationMode(p) === 'COLOR_SIZE') {
      const vars = Array.isArray(p.variants) ? p.variants : [];
      const pairSet = new Set();
      let dupPairIdx = -1;
      const colorCounts = new Map();
      const sizeCounts = new Map();
      vars.forEach((v, idx) => {
        const cKey = String(v.color || '').trim();
        const sKey = String(v.size || '').trim().toUpperCase();
        const pk = `${cKey.toLowerCase()}::${sKey}`;
        if (dupPairIdx < 0 && pairSet.has(pk)) dupPairIdx = idx;
        pairSet.add(pk);
        if (cKey) colorCounts.set(cKey, (colorCounts.get(cKey) || 0) + 1);
        if (sKey) sizeCounts.set(sKey, (sizeCounts.get(sKey) || 0) + 1);
      });
      if (dupPairIdx >= 0) {
        missing.push({ key: `variantSize-${dupPairIdx}`, label: `存在重复的颜色/尺码变体行（第 ${dupPairIdx + 1} 行）` });
      } else {
        const uniqColors = [...colorCounts.keys()];
        const uniqSizes = [...sizeCounts.keys()];
        const expectedTotal = uniqColors.length * uniqSizes.length;
        if (expectedTotal !== vars.length) {
          const oddIdx = vars.findIndex((v) => {
            const c = String(v.color || '').trim();
            const s = String(v.size || '').trim().toUpperCase();
            return (sizeCounts.get(s) || 0) < uniqColors.length || (colorCounts.get(c) || 0) < uniqSizes.length;
          });
          const markIdx = oddIdx >= 0 ? oddIdx : 0;
          const oddSz = String(vars[markIdx]?.size || '').trim();
          const oddCol = String(vars[markIdx]?.color || '').trim();
          missing.push({
            key: `variantSize-${markIdx}`,
            label: `颜色×尺码组合不完整（含 ${uniqColors.length} 色 × ${uniqSizes.length} 码 = 应有 ${expectedTotal} 行，当前 ${vars.length} 行；第 ${markIdx + 1} 行「${oddCol} / ${oddSz}」疑似手误多出或缺少对应组合，会导致亚马逊生成多余空卡片报错）`
          });
        }
      }
    }
    if (missing.length) {
      errorMessages.push(`第 ${pIdx + 1} 款 (${stNo || '未命名'}): ${missing.map((m) => m.label).join('、')}`);
      missing.forEach((m) => markError(pIdx, m.key, m.label));
    }
  });

  if (errorMessages.length) {
    if (statusBox) {
      statusBox.className = 'alert-box alert-error';
      statusBox.innerHTML = `<strong>以下已勾选产品的必填项或格式尚未通过检查：</strong><br/>` + errorMessages.map(esc).join('<br/>');
    }
    if (firstInvalidPIdx >= 0 && state.builderProducts[firstInvalidPIdx]) {
      state.builderProducts[firstInvalidPIdx].open = true;
      saveBuilderDraft();
      const cardEl = document.querySelector(`.product-card[data-pidx="${firstInvalidPIdx}"]`);
      if (cardEl) cardEl.open = true;
      syncToggleAllBtnLabel();
    }
    if (firstInvalidSelector) {
      setTimeout(() => {
        const target = document.querySelector(firstInvalidSelector);
        target?.focus?.();
        target?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
      }, 30);
    }
    return null;
  }

  if (statusBox) {
    statusBox.classList.add('hidden');
    statusBox.textContent = '';
  }

  return selectedEntries.map(({ p }) => {
    const mode = getProductVariationMode(p);
    const subLabel = state.subCategories.find((s) => s.id === p.subCategoryId)?.label || p.subCategoryId;
    const rawVars = mode !== 'NONE' ? (p.variants || []) : (p.variants || []).slice(0, 1);
    if (isDynamicProduct(p)) return collectDynamicProduct(p, rawVars);
    return {
      styleNo: String(p.styleNo || '').trim(),
      cnName: String(p.cnName || '').trim(),
      subCategory: subLabel,
      subCategoryId: p.subCategoryId,
      referenceAsin: String(p.referenceAsin || '').trim(),
      imageDir: String(p.imageDir || '').trim(),
      variationMode: mode,
      hasVariations: mode !== 'NONE',
      fixedColor: String(p.fixedColor || '').trim(),
      fixedSize: String(p.fixedSize || '').trim(),
      gtinExempt: p.gtinExempt !== false,
      variants: rawVars.map((v) => ({
        color: mode === 'SIZE_ONLY' ? '' : String(v.color || '').trim(),
        size: mode === 'COLOR_ONLY' ? '' : String(v.size || '').trim(),
        priceUsd: Number(v.priceUsd || 0),
        variantTitle: String(v.variantTitle || '').trim(),
        gtinExempt: v.gtinExempt !== false,
        barcode: v.gtinExempt === false ? String(v.barcode || '').trim() : ''
      })),
      fabric: String(p.fabric || '').trim(),
      styleName: String(p.styleName || '').trim(),
      itemStyle: String(p.itemStyle || '').trim(),
      specialSize: String(p.specialSize || '').trim(),
      unitCount: String(p.unitCount || '').trim(),
      closureType: String(p.closureType || '').trim(),
      strapType: String(p.strapType || '').trim(),
      underwireType: String(p.underwireType || '').trim(),
      backStyle: String(p.backStyle || '').trim(),
      braDesign: String(p.braDesign || '').trim(),
      riseStyle: String(p.riseStyle || '').trim(),
      batteriesRequired: String(p.batteriesRequired || '否').trim(),
      itemDimUnit: p.itemDimUnit === 'Inches' ? 'Inches' : 'Centimeters',
      itemWeightUnit: p.itemWeightUnit === 'Pounds' ? 'Pounds' : 'Kilograms',
      itemLengthCm: Number(p.itemLengthCm || 0),
      itemWidthCm: Number(p.itemWidthCm || 0),
      itemHeightCm: Number(p.itemHeightCm || 0),
      itemWeightKg: Number(p.itemWeightKg || 0),
      pkgDimUnit: p.pkgDimUnit === 'Inches' ? 'Inches' : 'Centimeters',
      pkgWeightUnit: p.pkgWeightUnit === 'Pounds' ? 'Pounds' : 'Kilograms',
      pkgLengthCm: Number(p.pkgLengthCm || 0),
      pkgWidthCm: Number(p.pkgWidthCm || 0),
      pkgHeightCm: Number(p.pkgHeightCm || 0),
      pkgWeightKg: Number(p.pkgWeightKg || 0),
      enTitle: String(p.enTitle || '').trim(),
      enHighlights: String(p.enHighlights || '').trim(),
      enBullets: [
        ...[p.enBullet1, p.enBullet2, p.enBullet3, p.enBullet4, p.enBullet5].map((x) => String(x || '').trim()),
        ...(String(p.enBullet6 || '').trim() ? [String(p.enBullet6 || '').trim()] : [])
      ],
      enDescription: String(p.enDescription || '').trim(),
      enSearchTerms: String(p.enSearchTerms || '').trim()
    };
  });
}

function downloadBlobFile(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadBase64Xlsx(b64, fileName) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  downloadBlobFile(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), fileName);
}

window.editStyleInBuilder = function (styleId) {
  const s = state.styles.find((x) => x.id === styleId);
  if (!s) return;
  let extra = {};
  try { extra = JSON.parse(s.extra_facts_json || '{}') || {}; } catch {}
  const colors = JSON.parse(s.colors_json || '[]');
  const sizes = JSON.parse(s.sizes_json || '[]');
  const priceMap = JSON.parse(s.price_map_json || '{}');
  const pkg = extra.packageDimensions || {};
  const itemDim = extra.itemDimensions || {};
  const bullets = Array.isArray(extra.enBullets) ? extra.enBullets : [];

  let restoredMode = String(extra.variationMode || '').toUpperCase();
  if (!['COLOR_SIZE', 'COLOR_ONLY', 'SIZE_ONLY', 'NONE'].includes(restoredMode)) {
    if (extra.hasVariations === false) restoredMode = 'NONE';
    else if (colors.length && !sizes.length) restoredMode = 'COLOR_ONLY';
    else if (sizes.length && !colors.length) restoredMode = 'SIZE_ONLY';
    else restoredMode = 'COLOR_SIZE';
  }

  let variants = [];
  if (Array.isArray(extra.explicitVariants) && extra.explicitVariants.length) {
    variants = extra.explicitVariants.map((ev) => ({
      axisValues: ev.axisValues || {}, imageGroupKey: ev.imageGroupKey,
      color: restoredMode === 'SIZE_ONLY' ? '' : (ev.color || ''),
      size: restoredMode === 'COLOR_ONLY' ? '' : (ev.size || ''),
      priceUsd: String(ev.priceUsd || s.base_price_usd || ''),
      variantTitle: ev.variantTitle || '',
      gtinExempt: typeof ev.gtinExempt === 'boolean' ? ev.gtinExempt : (extra.gtinExempt !== false),
      barcode: ev.barcode || ''
    }));
  } else {
    const loopColors = restoredMode === 'SIZE_ONLY' ? [''] : (colors.length ? colors : ['']);
    const loopSizes = restoredMode === 'COLOR_ONLY' ? [''] : (sizes.length ? sizes : ['']);
    for (const c of loopColors) {
      for (const sz of loopSizes) {
        variants.push({
          color: c,
          size: sz,
          priceUsd: String(priceMap[`${c}::${sz}`] ?? s.base_price_usd ?? ''),
          variantTitle: '',
          gtinExempt: extra.gtinExempt !== false,
          barcode: ''
        });
      }
    }
  }

  const allExempt = variants.length > 0 && variants.every((v) => v.gtinExempt !== false);
  const mappedProduct = {
    id: `p_edit_${s.id}_${Date.now()}`,
    open: true,
    selected: true,
    subCategoryId: s.sub_category_id || 'everyday_bras',
    styleNo: s.style_no || '',
    cnName: s.cn_name || '',
    referenceAsin: s.reference_asin || '',
    imageDir: s.image_root_dir || '',
    variationTheme: extra.variationTheme || '',
    customAttributes: extra.customAttributes || {},
    quickAxisValues: {},
    variationMode: restoredMode,
    hasVariations: restoredMode !== 'NONE',
    fixedColor: extra.fixedColor || (restoredMode === 'SIZE_ONLY' ? (colors[0] || '') : ''),
    fixedSize: extra.fixedSize || (restoredMode === 'COLOR_ONLY' ? (sizes[0] || '') : ''),
    gtinExempt: allExempt,
    quickColors: restoredMode === 'SIZE_ONLY' ? '' : colors.join(', '),
    quickSizes: restoredMode === 'COLOR_ONLY' ? '' : sizes.join(', '),
    quickPrice: String(s.base_price_usd || ''),
    variants,
    fabric: s.fabric_raw || s.fabric_normalized || '',
    styleName: normalizeDatalistValueToZh('dl-style', extra.styleName || ''),
    itemStyle: normalizeDatalistValueToZh('dl-item-style', extra.itemStyle || ''),
    specialSize: extra.specialSize || '标准',
    unitCount: extra.unitCount ? `${extra.unitCount}${extra.unitCountType && extra.unitCountType !== 'Count' ? ` ${extra.unitCountType}` : ''}` : '1',
    closureType: s.closure_type || '',
    strapType: s.strap_type || '',
    underwireType: s.underwire_type || '',
    backStyle: extra.backStyle || '',
    braDesign: extra.braDesign || '',
    riseStyle: s.rise_style || '',
    itemDimUnit: itemDim.lengthUnit === 'Inches' ? 'Inches' : 'Centimeters',
    itemWeightUnit: itemDim.weightUnit === 'Pounds' ? 'Pounds' : 'Kilograms',
    itemLengthCm: itemDim.lengthCm ? String(itemDim.lengthCm) : '',
    itemWidthCm: itemDim.widthCm ? String(itemDim.widthCm) : '',
    itemHeightCm: itemDim.heightCm ? String(itemDim.heightCm) : '',
    itemWeightKg: itemDim.weightKg ? String(itemDim.weightKg) : '',
    pkgDimUnit: pkg.lengthUnit === 'Inches' ? 'Inches' : 'Centimeters',
    pkgWeightUnit: pkg.weightUnit === 'Pounds' ? 'Pounds' : 'Kilograms',
    pkgLengthCm: pkg.lengthCm ? String(pkg.lengthCm) : '',
    pkgWidthCm: pkg.widthCm ? String(pkg.widthCm) : '',
    pkgHeightCm: pkg.heightCm ? String(pkg.heightCm) : '',
    pkgWeightKg: pkg.weightKg ? String(pkg.weightKg) : '',
    dimsOpen: false,
    enTitle: extra.enTitle || '',
    enHighlights: extra.enHighlights || '',
    enBullet1: bullets[0] || '',
    enBullet2: bullets[1] || '',
    enBullet3: bullets[2] || '',
    enBullet4: bullets[3] || '',
    enBullet5: bullets[4] || '',
    enBullet6: bullets[5] || '',
    enDescription: extra.enDescription || '',
    enSearchTerms: extra.enSearchTerms || ''
  };

  const existingIdx = state.builderProducts.findIndex((bp) => String(bp.styleNo || '').trim() === mappedProduct.styleNo);
  if (existingIdx >= 0) {
    state.builderProducts[existingIdx] = mappedProduct;
  } else {
    state.builderProducts.forEach((bp) => { bp.open = false; });
    if (state.builderProducts.length === 1 && !String(state.builderProducts[0].styleNo || '').trim()) {
      state.builderProducts[0] = mappedProduct;
    } else {
      state.builderProducts.unshift(mappedProduct);
    }
  }
  saveBuilderDraft();
  setImportMode('builder');
  renderBuilderProducts();
  document.getElementById('onlineBuilderForm')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
};

function bindOnlineBuilderEvents() {
  document.getElementById('modeBtnBuilder')?.addEventListener('click', () => setImportMode('builder'));
  document.getElementById('modeBtnExcel')?.addEventListener('click', () => setImportMode('excel'));

  document.getElementById('builderAddTemplateSelect')?.addEventListener('change', () => {
    updateBuilderSelectedTemplateMeta();
  });

  document.getElementById('builderGotoBlueprintsBtn')?.addEventListener('click', () => {
    document.querySelector('.tab[data-tab="blueprints"]')?.click?.();
  });

  document.getElementById('builderAddProductBtn')?.addEventListener('click', () => {
    const tplId = document.getElementById('builderAddTemplateSelect')?.value || '';
    state.builderProducts.forEach((bp) => { bp.open = false; });
    state.builderProducts.push(createEmptyBuilderProduct(tplId));
    saveBuilderDraft();
    renderBuilderProducts();
    const lastIdx = state.builderProducts.length - 1;
    setTimeout(() => document.getElementById(`b-${lastIdx}-styleNo`)?.focus?.(), 20);
  });

  document.getElementById('builderToggleAllBtn')?.addEventListener('click', () => {
    const allOpen = state.builderProducts.every((p) => p.open !== false);
    const nextOpen = !allOpen;
    state.builderProducts.forEach((p) => { p.open = nextOpen; });
    saveBuilderDraft();
    document.querySelectorAll('#builderProductsList details.product-card').forEach((d) => { d.open = nextOpen; });
    syncToggleAllBtnLabel();
  });

  document.getElementById('builderClearDraftBtn')?.addEventListener('click', () => {
    if (!confirm('确认清空当前在线填款草稿并重置为 1 款空白表单？')) return;
    state.builderProducts = [createEmptyBuilderProduct()];
    saveBuilderDraft();
    const statusBox = document.getElementById('builderStatusBox');
    statusBox?.classList.add('hidden');
    renderBuilderProducts();
  });

  document.getElementById('builderProductsList')?.addEventListener('click', (e) => {
    const clearSubBtn = e.target.closest('.builder-subcat-clear');
    if (clearSubBtn) {
      const searchInput = clearSubBtn.parentElement?.querySelector('.builder-subcat-search');
      if (searchInput) {
        searchInput.value = '';
        clearSubBtn.classList.add('hidden');
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        searchInput.focus();
      }
      return;
    }
    const addSubBtn = e.target.closest('.builder-add-subcat-btn');
    if (addSubBtn) {
      window.openSubCatModal?.(Number(addSubBtn.dataset.pidx));
      return;
    }
  });

  document.getElementById('builderSelectAllCb')?.addEventListener('change', (e) => {
    const checked = Boolean(e.target.checked);
    state.builderProducts.forEach((p, idx) => {
      p.selected = checked;
      const card = document.querySelector(`.product-card[data-pidx="${idx}"]`);
      if (card) card.classList.toggle('product-unselected', !checked);
      const cb = card?.querySelector('.builder-select-cb');
      if (cb) cb.checked = checked;
    });
    saveBuilderDraft();
    syncBuilderSelectionUi();
  });

  document.getElementById('builderSelectReadyBtn')?.addEventListener('click', () => {
    const readyFlags = state.builderProducts.map((p) => getProductMissingFields(p).length === 0);
    const readyTotal = readyFlags.filter(Boolean).length;
    const statusBox = document.getElementById('builderStatusBox');
    if (!readyTotal) {
      if (statusBox) {
        statusBox.className = 'alert-box alert-error';
        statusBox.textContent = '当前还没有必填项全部填完的产品，可先展开卡片补全缺项后再点「✓ 只选已填完」。';
      }
      return;
    }
    state.builderProducts.forEach((p, idx) => {
      const checked = readyFlags[idx];
      p.selected = checked;
      const card = document.querySelector(`.product-card[data-pidx="${idx}"]`);
      if (card) card.classList.toggle('product-unselected', !checked);
      const cb = card?.querySelector('.builder-select-cb');
      if (cb) cb.checked = checked;
    });
    if (statusBox) statusBox.classList.add('hidden');
    saveBuilderDraft();
    syncBuilderSelectionUi();
  });

  const listEl = document.getElementById('builderProductsList');
  if (!listEl) return;

  // <details> 原生展开/收起同步
  listEl.addEventListener('toggle', (e) => {
    if (e.target.matches('details.product-card')) {
      const pIdx = Number(e.target.dataset.pidx);
      const bp = state.builderProducts[pIdx];
      if (bp) {
        bp.open = e.target.open;
        saveBuilderDraft();
        syncToggleAllBtnLabel();
        if (e.target.open && (String(bp.imageDir || '').trim() || String(bp.styleNo || '').trim())) {
          inspectBuilderProductImages(pIdx).catch(() => {});
        }
      }
    } else if (e.target.matches('details.builder-sec-collapse')) {
      const pIdx = Number(e.target.dataset.pidx);
      const bp = state.builderProducts[pIdx];
      if (bp) {
        bp.dimsOpen = e.target.open;
        const txt = e.target.querySelector('.collapse-action-text');
        if (txt) txt.textContent = e.target.open ? '点击收起' : '点击展开';
        saveBuilderDraft();
      }
    }
  }, true);

  // 输入过程不销毁 DOM、只清除当前字段错误并刷新字符计数和摘要
  listEl.addEventListener('input', (e) => {
    const t = e.target;
    const pIdx = Number(t.dataset.pidx);
    const p = state.builderProducts[pIdx];
    if (!p) return;

    if (t.classList?.contains('builder-subcat-search')) {
      const sel = document.getElementById(`b-${pIdx}-subCategoryId`);
      if (!sel) return;
      const kw = String(t.value || '').trim();
      t.parentElement?.querySelector('.builder-subcat-clear')?.classList.toggle('hidden', !kw);
      sel.innerHTML = buildSubCategorySelectHtml(p.subCategoryId, kw);
      const firstValid = sel.querySelector('option:not([disabled])');
      if (kw && firstValid && ![...sel.options].some((o) => !o.disabled && o.value === p.subCategoryId)) {
        sel.value = firstValid.value; // Search previews only; commit on explicit change.
      }
      const preview = sel.parentElement?.querySelector('.subcat-path-preview');
      if (preview) preview.innerHTML = renderSubCatPathPreview(sel.value || p.subCategoryId);
      return;
    }

    if (updateDynamicInput(p, t)) {
      t.setAttribute('aria-invalid', 'false');
      if (t.dataset.error) document.getElementById(t.dataset.error)?.classList.add('hidden');
      saveBuilderDraft();
      updateCardSummaryDom(pIdx);
      return;
    }
    let isOverLimit = false;
    if (t.classList.contains('builder-var-input')) {
      const vIdx = Number(t.dataset.vidx);
      const vf = t.dataset.vfield;
      if (p.variants?.[vIdx]) {
        p.variants[vIdx][vf] = t.value;
        if (vf === 'variantTitle') {
          const cntEl = document.getElementById(`vcnt-${pIdx}-${vIdx}`);
          const len = t.value.length;
          const maxTitleChars = productTitleLimit(p);
          isOverLimit = len > maxTitleChars;
          if (cntEl) {
            cntEl.textContent = isOverLimit ? `⚠ ${len}/${maxTitleChars}（超${len - maxTitleChars}）` : `${len}/${maxTitleChars}`;
            cntEl.classList.toggle('over-limit', isOverLimit);
          }
          t.setAttribute('aria-invalid', isOverLimit ? 'true' : 'false');
        }
      }
    } else if (t.classList.contains('builder-quick-input')) {
      p[t.dataset.field] = t.value;
    } else if (t.dataset.field) {
      const f = t.dataset.field;
      const prevVal = p[f];
      p[f] = t.value;
      if (f === 'styleNo') {
        p.styleNoAutoFilled = false;
      } else if (f === 'imageDir' && prevVal && !String(t.value || '').trim()) {
        clearAutoFilledStyleNo(p, pIdx, prevVal);
      }
      isOverLimit = syncFieldLimitWarning(pIdx, f, t.value);
    }

    if (!isOverLimit) {
      if (t.hasAttribute('aria-invalid')) t.setAttribute('aria-invalid', 'false');
      if (t.dataset.error) document.getElementById(t.dataset.error)?.classList.add('hidden');
    }
    saveBuilderDraft();
    updateCardSummaryDom(pIdx);
    if (
      t.dataset.field === 'fixedColor' ||
      t.dataset.field === 'quickColors' ||
      (t.classList.contains('builder-var-input') && t.dataset.vfield === 'color')
    ) {
      renderBuilderImageColorAssist(pIdx);
    }
  });

  // 失焦后单字段温和提醒
  listEl.addEventListener('blur', (e) => {
    const t = e.target;
    if (!t.classList?.contains('builder-control')) return;
    const pIdx = Number(t.dataset.pidx);
    const p = state.builderProducts[pIdx];
    if (!p) return;

    if (t.dataset.field) {
      const f = t.dataset.field;
      const req = isFieldRequiredForProduct(p, f);
      const valStr = String(t.value || '').trim();
      let badMsg = '';
      if (req && !valStr) badMsg = '必填';
      else if (f === 'enTitle' && valStr.length > productTitleLimit(p)) badMsg = '不能超过 ' + productTitleLimit(p) + ' 字符';
      else if (f === 'enHighlights' && valStr.length > 125) badMsg = '不能超过 125 字符';
      else if (['itemLengthCm', 'itemWidthCm', 'itemHeightCm', 'itemWeightKg', 'pkgLengthCm', 'pkgWidthCm', 'pkgHeightCm', 'pkgWeightKg'].includes(f) && valStr && !(Number(valStr) > 0)) badMsg = '须大于 0';
      t.setAttribute('aria-invalid', badMsg ? 'true' : 'false');
      if (t.dataset.error) {
        const errEl = document.getElementById(t.dataset.error);
        if (errEl) {
          errEl.textContent = badMsg;
          errEl.classList.toggle('hidden', !badMsg);
        }
      }
      if (f === 'imageDir' && valStr && !String(p.styleNo || '').trim()) {
        const inferredNo = extractStyleNoFromDirPath(valStr);
        if (inferredNo) {
          p.styleNo = inferredNo;
          p.styleNoAutoFilled = true;
          const styleInp = document.getElementById(`b-${pIdx}-styleNo`);
          if (styleInp) {
            styleInp.value = inferredNo;
            styleInp.setAttribute('aria-invalid', 'false');
          }
          document.getElementById(`err-${pIdx}-styleNo`)?.classList.add('hidden');
          saveBuilderDraft();
          updateCardSummaryDom(pIdx);
        }
      }
      if (f === 'imageDir' || f === 'styleNo') {
        inspectBuilderProductImages(pIdx, { force: true }).catch(() => {});
      }
    }
  }, true);

  listEl.addEventListener('focusin', (e) => {
    const secEl = e.target?.closest?.('fieldset.builder-fieldset[id^="p-"]');
    if (!secEl) return;
    const m = /^p-(\d+)-sec-(\d+)$/.exec(secEl.getAttribute('id') || '');
    if (!m) return;
    const pIdx = Number(m[1]);
    const secNum = Number(m[2]);
    const lock = builderStepClickLocks.get(pIdx);
    if (lock && Date.now() < lock.until && lock.secNum !== secNum) return;
    setCardStepActive(pIdx, secNum);
  });

  listEl.addEventListener('change', (e) => {
    const t = e.target;
    const pIdx = Number(t.dataset.pidx);
    const p = state.builderProducts[pIdx];
    if (!p) return;

    if (t.classList.contains('builder-select-cb')) {
      p.selected = t.checked;
      const cardEl = t.closest('details.product-card');
      if (cardEl) cardEl.classList.toggle('product-unselected', !t.checked);
      saveBuilderDraft();
      syncBuilderSelectionUi();
      return;
    }

    if (updateDynamicInput(p, t)) {
      t.setAttribute('aria-invalid', 'false');
      if (t.dataset.error) document.getElementById(t.dataset.error)?.classList.add('hidden');
      saveBuilderDraft();
      updateCardSummaryDom(pIdx);
      return;
    }
    if (t.classList.contains('builder-vartheme-select')) {
      p.variationTheme = t.value;
      saveBuilderDraft(); renderBuilderProducts(); return;
    }
    if (t.classList.contains('builder-subcat')) {
      p.subCategoryId = t.value;
      p.variationTheme = '';
      saveBuilderDraft();
      renderBuilderProducts();
    } else if (t.tagName === 'SELECT' && t.dataset.field) {
      p[t.dataset.field] = t.value;
      saveBuilderDraft();
      if (['itemDimUnit', 'itemWeightUnit', 'pkgDimUnit', 'pkgWeightUnit'].includes(t.dataset.field)) {
        renderBuilderProducts();
      } else {
        updateCardSummaryDom(pIdx);
      }
    } else if (t.classList.contains('builder-varmode-radio')) {
      p.variationMode = t.value;
      p.hasVariations = t.value !== 'NONE';
      saveBuilderDraft();
      renderBuilderProducts();
    } else if (t.classList.contains('builder-product-exempt-cb')) {
      const checked = t.checked;
      p.gtinExempt = checked;
      (p.variants || []).forEach((v) => {
        v.gtinExempt = checked;
        if (checked) v.barcode = '';
      });
      saveBuilderDraft();
      renderBuilderProducts();
    } else if (t.classList.contains('builder-var-exempt-cb')) {
      const vIdx = Number(t.dataset.vidx);
      if (p.variants?.[vIdx]) {
        p.variants[vIdx].gtinExempt = t.checked;
        if (t.checked) p.variants[vIdx].barcode = '';
        p.gtinExempt = p.variants.every((v) => v.gtinExempt !== false);
        saveBuilderDraft();
        renderBuilderProducts();
      }
    }
  });

  listEl.addEventListener('click', async (e) => {
    const stepLink = e.target.closest('a.product-step-link, a.product-step-jump');
    if (stepLink) {
      e.preventDefault();
      const targetId = stepLink.getAttribute('href')?.slice(1);
      const secEl = targetId ? document.getElementById(targetId) : null;
      if (secEl) {
        secEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        secEl.focus({ preventScroll: true });
      }
      setCardStepActive(Number(stepLink.dataset.pidx), Number(stepLink.dataset.sec), { lockMs: 800 });
      return;
    }
    if (e.target.closest('.product-select-wrap')) {
      e.stopPropagation();
      return;
    }
    const btn = e.target.closest('button');
    if (!btn) return;
    const pIdx = Number(btn.dataset.pidx);
    const p = state.builderProducts[pIdx];
    if (!p) return;

    if (handleDynamicBuilderClick(p, btn)) { saveBuilderDraft(); renderBuilderProducts(); return; }
    if (btn.classList.contains('badge-jump-missing')) {
      e.preventDefault();
      e.stopPropagation();
      const missing = getProductMissingFields(p);
      if (!missing.length) return;
      const curCycle = Number(btn.dataset.cycleIdx || 0);
      const target = missing[curCycle % missing.length];
      btn.dataset.cycleIdx = String((curCycle + 1) % missing.length);
      focusBuilderMissingField(pIdx, target.key);
      return;
    }

    if (btn.classList.contains('missing-jump-chip')) {
      focusBuilderMissingField(pIdx, btn.dataset.mkey);
      return;
    }

    if (btn.classList.contains('builder-pick-dir-btn')) {
      const chosen = await pickLocalFolder({
        initialDir: p.imageDir || document.getElementById('imageRootDirInput')?.value?.trim() || '',
        title: `选择款号 ${p.styleNo || `第${pIdx + 1}款`} 的图片目录`,
        hintMode: 'singleStyle',
        buttonEl: btn
      });
      if (chosen) {
        p.imageDir = chosen;
        const inp = document.getElementById(`b-${pIdx}-imageDir`);
        if (inp) {
          inp.value = chosen;
          inp.setAttribute('aria-invalid', 'false');
        }
        const inferredNo = extractStyleNoFromDirPath(chosen);
        if (inferredNo) {
          p.styleNo = inferredNo;
          p.styleNoAutoFilled = true;
          const styleInp = document.getElementById(`b-${pIdx}-styleNo`);
          if (styleInp) {
            styleInp.value = inferredNo;
            styleInp.setAttribute('aria-invalid', 'false');
          }
          document.getElementById(`err-${pIdx}-styleNo`)?.classList.add('hidden');
        }
        saveBuilderDraft();
        updateCardSummaryDom(pIdx);
        inspectBuilderProductImages(pIdx, { force: true }).catch(() => {});
      }
    } else if (btn.classList.contains('builder-rescan-imgdir-btn')) {
      inspectBuilderProductImages(pIdx, { force: true, showFeedback: true }).catch(() => {});
    } else if (btn.classList.contains('builder-pick-color-chip')) {
      const colorName = String(btn.dataset.color || '').trim();
      const folderName = String(btn.dataset.folder || '').trim();
      if (!colorName) return;
      const folders = builderDetectedImageCache.get(p.id)?.info?.colorFolders || [];
      const mode = getProductVariationMode(p);
      if (mode === 'SIZE_ONLY') {
        p.fixedColor = colorName;
        const fcInp = document.getElementById(`b-${pIdx}-fixedColor`);
        if (fcInp) {
          fcInp.value = colorName;
          fcInp.setAttribute('aria-invalid', 'false');
        }
        document.getElementById(`err-${pIdx}-fixedColor`)?.classList.add('hidden');
        saveBuilderDraft();
        updateCardSummaryDom(pIdx);
        renderBuilderImageColorAssist(pIdx);
      } else if (mode === 'NONE') {
        p.variants = p.variants?.length ? p.variants : [{ color: '', size: '', priceUsd: p.quickPrice || '', variantTitle: '', gtinExempt: p.gtinExempt !== false, barcode: '' }];
        p.variants[0].color = colorName;
        const scInp = document.getElementById(`b-${pIdx}-variantColor-0`);
        if (scInp) {
          scInp.value = colorName;
          scInp.setAttribute('aria-invalid', 'false');
        }
        saveBuilderDraft();
        updateCardSummaryDom(pIdx);
        renderBuilderImageColorAssist(pIdx);
      } else {
        const curList = String(p.quickColors || '').split(/[,，、/／;；|]+/).map((x) => x.trim()).filter(Boolean);
        const alreadyMappedInQuick = curList.some((x) =>
          x.toLowerCase() === colorName.toLowerCase() ||
          (folderName && matchColorToFolder(x, folders)?.name === folderName)
        );
        if (!alreadyMappedInQuick) {
          curList.push(colorName);
        }
        p.quickColors = curList.join(', ');
        if (mode === 'COLOR_ONLY') {
          p.variants = p.variants || [];
          const emptyRow = p.variants.find((v) => !String(v.color || '').trim());
          const alreadyHasVar = p.variants.some((v) => {
            const vc = String(v.color || '').trim();
            return vc.toLowerCase() === colorName.toLowerCase() ||
              (folderName && matchColorToFolder(vc, folders)?.name === folderName);
          });
          if (emptyRow) {
            emptyRow.color = colorName;
            if (!emptyRow.variantTitle && p.enTitle) {
              emptyRow.variantTitle = buildAutoVariantTitle(p.enTitle, colorName, '', mode, productTitleLimit(p));
            }
          } else if (!alreadyHasVar) {
            const basePrice = p.quickPrice || p.variants[0]?.priceUsd || '';
            p.variants.push({
              color: colorName,
              size: '',
              priceUsd: basePrice,
              variantTitle: p.enTitle ? buildAutoVariantTitle(p.enTitle, colorName, '', mode, productTitleLimit(p)) : '',
              gtinExempt: p.gtinExempt !== false,
              barcode: ''
            });
          }
        }
        saveBuilderDraft();
        renderBuilderProducts();
      }
    } else if (btn.classList.contains('builder-apply-all-colors-btn')) {
      const folders = builderDetectedImageCache.get(p.id)?.info?.colorFolders || [];
      if (!folders.length) return;
      const seenNames = new Set();
      const names = [];
      for (const f of folders) {
        const colVal = String(f.enColor || f.name || '').trim();
        if (!colVal) continue;
        const low = colVal.toLowerCase();
        if (seenNames.has(low)) continue;
        seenNames.add(low);
        names.push(colVal);
      }
      if (!names.length) return;
      const mode = getProductVariationMode(p);
      p.quickColors = names.join(', ');
      const priceVal = String(p.quickPrice || p.variants?.[0]?.priceUsd || '').trim();
      if (mode === 'COLOR_ONLY') {
        const prevMap = new Map((p.variants || []).map((v) => [String(v.color || '').trim().toLowerCase(), v]));
        p.variants = names.map((c) => {
          const prev = prevMap.get(c.toLowerCase());
          return {
            color: c,
            size: '',
            priceUsd: priceVal || prev?.priceUsd || '',
            variantTitle: prev?.variantTitle || (p.enTitle ? buildAutoVariantTitle(p.enTitle, c, '', mode, productTitleLimit(p)) : ''),
            gtinExempt: typeof prev?.gtinExempt === 'boolean' ? prev.gtinExempt : (p.gtinExempt !== false),
            barcode: prev?.barcode || ''
          };
        });
        saveBuilderDraft();
        renderBuilderProducts();
      } else {
        const sizes = String(p.quickSizes || '').split(/[,，、/／;；|\s]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);
        if (sizes.length) {
          const prevMap = new Map((p.variants || []).map((v) => [`${String(v.color || '').trim().toLowerCase()}::${String(v.size || '').toUpperCase()}`, v]));
          const nextVars = [];
          for (const c of names) {
            for (const sz of sizes) {
              const prev = prevMap.get(`${c.toLowerCase()}::${sz}`);
              nextVars.push({
                color: c,
                size: sz,
                priceUsd: priceVal || prev?.priceUsd || '',
                variantTitle: prev?.variantTitle || (p.enTitle ? buildAutoVariantTitle(p.enTitle, c, sz, mode, productTitleLimit(p)) : ''),
                gtinExempt: typeof prev?.gtinExempt === 'boolean' ? prev.gtinExempt : (p.gtinExempt !== false),
                barcode: prev?.barcode || ''
              });
            }
          }
          p.variants = nextVars;
        }
        saveBuilderDraft();
        renderBuilderProducts();
      }
    } else if (btn.classList.contains('builder-fix-color-btn')) {
      const fromColor = String(btn.dataset.from || '').trim();
      const toColor = String(btn.dataset.to || '').trim();
      if (!fromColor || !toColor) return;
      const fromLow = fromColor.toLowerCase();
      if (String(p.fixedColor || '').trim().toLowerCase() === fromLow) {
        p.fixedColor = toColor;
      }
      if (String(p.quickColors || '').trim()) {
        const parts = String(p.quickColors).split(/[,，、/／;；|]+/).map((x) => x.trim()).filter(Boolean);
        p.quickColors = parts.map((x) => (x.toLowerCase() === fromLow ? toColor : x)).join(', ');
      }
      const mode = getProductVariationMode(p);
      (p.variants || []).forEach((v) => {
        if (String(v.color || '').trim().toLowerCase() === fromLow) {
          v.color = toColor;
          if (p.enTitle) {
            v.variantTitle = buildAutoVariantTitle(p.enTitle, toColor, v.size, mode, productTitleLimit(p));
          }
        }
      });
      saveBuilderDraft();
      renderBuilderProducts();
    } else if (btn.classList.contains('builder-dup-btn')) {
      e.preventDefault();
      e.stopPropagation();
      const copy = JSON.parse(JSON.stringify(p));
      copy.id = `p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      copy.open = true;
      copy.selected = true;
      copy.imageDir = '';
      copy.styleNo = '';
      copy.styleNoAutoFilled = false;
      state.builderProducts.forEach((bp) => { bp.open = false; });
      state.builderProducts.splice(pIdx + 1, 0, copy);
      saveBuilderDraft();
      renderBuilderProducts();
    } else if (btn.classList.contains('builder-del-btn')) {
      e.preventDefault();
      e.stopPropagation();
      if (state.builderProducts.length <= 1) return;
      state.builderProducts.splice(pIdx, 1);
      saveBuilderDraft();
      renderBuilderProducts();
    } else if (btn.classList.contains('builder-collapse-btn')) {
      p.open = false;
      saveBuilderDraft();
      const cardEl = btn.closest('details.product-card');
      if (cardEl) cardEl.open = false;
      syncToggleAllBtnLabel();
      cardEl?.querySelector('summary')?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    } else if (btn.classList.contains('builder-gen-vars-btn')) {
      const mode = getProductVariationMode(p);
      const colors = String(p.quickColors || '').split(/[,，、/／;；|]+/).map((x) => x.trim()).filter(Boolean);
      const sizes = String(p.quickSizes || '').split(/[,，、/／;；|\s]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);
      const priceVal = String(p.quickPrice || p.variants?.[0]?.priceUsd || '').trim();
      const nextVars = [];

      if (mode === 'COLOR_ONLY') {
        if (!colors.length) {
          alert('请先在「批量颜色（逗号隔开）」填入颜色，再生成仅颜色变体行');
          return;
        }
        const prevMap = new Map((p.variants || []).map((v) => [String(v.color || '').trim(), v]));
        for (const c of colors) {
          const prev = prevMap.get(c);
          nextVars.push({
            color: c,
            size: '',
            priceUsd: priceVal || prev?.priceUsd || '',
            variantTitle: prev?.variantTitle || (p.enTitle ? buildAutoVariantTitle(p.enTitle, c, '', mode, productTitleLimit(p)) : ''),
            gtinExempt: typeof prev?.gtinExempt === 'boolean' ? prev.gtinExempt : (p.gtinExempt !== false),
            barcode: prev?.barcode || ''
          });
        }
      } else if (mode === 'SIZE_ONLY') {
        if (!sizes.length) {
          alert('请先在「批量尺码（逗号隔开）」填入尺码，再生成仅尺码变体行');
          return;
        }
        const prevMap = new Map((p.variants || []).map((v) => [String(v.size || '').toUpperCase(), v]));
        for (const sz of sizes) {
          const prev = prevMap.get(sz);
          nextVars.push({
            color: '',
            size: sz,
            priceUsd: priceVal || prev?.priceUsd || '',
            variantTitle: prev?.variantTitle || (p.enTitle ? buildAutoVariantTitle(p.enTitle, '', sz, mode, productTitleLimit(p)) : ''),
            gtinExempt: typeof prev?.gtinExempt === 'boolean' ? prev.gtinExempt : (p.gtinExempt !== false),
            barcode: prev?.barcode || ''
          });
        }
      } else {
        if (!colors.length || !sizes.length) {
          alert('「颜色 + 尺码」双变体模式请先填写批量颜色和批量尺码（如果只有颜色或只有尺码，请在上方改选「仅颜色变体」或「仅尺码变体」）');
          return;
        }
        const prevMap = new Map((p.variants || []).map((v) => [`${v.color}::${String(v.size || '').toUpperCase()}`, v]));
        for (const c of colors) {
          for (const sz of sizes) {
            const prev = prevMap.get(`${c}::${sz}`);
            nextVars.push({
              color: c,
              size: sz,
              priceUsd: priceVal || prev?.priceUsd || '',
              variantTitle: prev?.variantTitle || (p.enTitle ? buildAutoVariantTitle(p.enTitle, c, sz, mode, productTitleLimit(p)) : ''),
              gtinExempt: typeof prev?.gtinExempt === 'boolean' ? prev.gtinExempt : (p.gtinExempt !== false),
              barcode: prev?.barcode || ''
            });
          }
        }
      }
      p.variants = nextVars;
      saveBuilderDraft();
      renderBuilderProducts();
    } else if (btn.classList.contains('builder-add-var-btn')) {
      const mode = getProductVariationMode(p);
      const last = p.variants?.[p.variants.length - 1] || {};
      p.variants = p.variants || [];
      p.variants.push({
        color: mode === 'SIZE_ONLY' ? '' : (mode === 'COLOR_ONLY' ? '' : (last.color || '')),
        size: mode === 'COLOR_ONLY' ? '' : (mode === 'SIZE_ONLY' ? '' : ''),
        priceUsd: last.priceUsd || p.quickPrice || '',
        variantTitle: '',
        gtinExempt: p.gtinExempt !== false,
        barcode: ''
      });
      saveBuilderDraft();
      renderBuilderProducts();
    } else if (btn.classList.contains('builder-del-var-btn')) {
      const vIdx = Number(btn.dataset.vidx);
      if ((p.variants || []).length <= 1) return;
      p.variants.splice(vIdx, 1);
      saveBuilderDraft();
      renderBuilderProducts();
    } else if (btn.classList.contains('builder-fill-vtitles-btn')) {
      const mode = getProductVariationMode(p);
      if (!String(p.enTitle || '').trim()) {
        alert('请先在上方的「2. 英文文案直填」填入主「商品名称」，再一键生成各变体标题。');
        return;
      }
      (p.variants || []).forEach((v) => {
        v.variantTitle = buildAutoVariantTitle(p.enTitle, v.color, v.size, mode, productTitleLimit(p));
      });
      saveBuilderDraft();
      renderBuilderProducts();
    }
  });

  // 仅生成并下载 Excel (.xlsx)
  document.getElementById('builderDownloadXlsxBtn')?.addEventListener('click', async () => {
    const payloadProducts = validateAndCollectBuilderProducts();
    if (!payloadProducts) return;
    const statusBox = document.getElementById('builderStatusBox');
    try {
      const resp = await fetch('/api/import/builder-xlsx', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ products: payloadProducts })
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.error || '生成表格失败');
      }
      const blob = await resp.blob();
      downloadBlobFile(blob, 'online_products_factory.xlsx');
      if (statusBox) {
        statusBox.className = 'alert-box';
        statusBox.innerHTML = `✓ 已生成包含 ${payloadProducts.length} 款产品的类目适配 Excel（<code>online_products_factory.xlsx</code>）并开始下载。`;
      }
    } catch (err) {
      alert(err.message);
    }
  });

  // 主提交：一键生成表格并直接导入货盘 + 扫图
  document.getElementById('onlineBuilderForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const payloadProducts = validateAndCollectBuilderProducts();
    if (!payloadProducts) return;

    const selectedIndices = state.builderProducts
      .map((p, idx) => ({ p, idx }))
      .filter(({ p }) => p.selected !== false);
    const mismatchSummaries = [];
    let firstMismatchPIdx = -1;
    for (const { p, idx } of selectedIndices) {
      let info = null;
      if (String(p.imageDir || '').trim() || String(p.styleNo || '').trim()) {
        info = await inspectBuilderProductImages(idx, { force: true });
      }
      const evalRes = evaluateProductColorMatches(p, info);
      if (evalRes.mismatches.length > 0) {
        if (firstMismatchPIdx < 0) firstMismatchPIdx = idx;
        const details = evalRes.mismatches
          .map((m) => `「${m.raw}」${m.suggestion ? `（疑为「${m.suggestion.name}」）` : ''}`)
          .join('、');
        mismatchSummaries.push(`第 ${idx + 1} 款 (${p.styleNo || '未命名'})：${details}`);
      }
    }
    if (mismatchSummaries.length > 0) {
      const proceed = confirm(
        `检测到以下颜色与本地图片目录不匹配（继续导入后这些颜色会提示「无图」）：\n\n` +
        mismatchSummaries.map((s) => `• ${s}`).join('\n') +
        `\n\n点「取消」返回表单，点【✨ 一键修正】即可自动改对颜色；点「确定」忽略并继续导入。`
      );
      if (!proceed) {
        if (firstMismatchPIdx >= 0 && state.builderProducts[firstMismatchPIdx]) {
          state.builderProducts[firstMismatchPIdx].open = true;
          saveBuilderDraft();
          const cardEl = document.querySelector(`.product-card[data-pidx="${firstMismatchPIdx}"]`);
          if (cardEl) cardEl.open = true;
          syncToggleAllBtnLabel();
          document.getElementById(`colorMatchHint-${firstMismatchPIdx}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        return;
      }
    }

    const submitBtn = document.getElementById('builderSubmitBtn');
    const statusBox = document.getElementById('builderStatusBox');
    const wBox = document.getElementById('importWarningsBox');
    const alsoDownload = Boolean(document.getElementById('builderAlsoDownloadCb')?.checked);
    const imageRootDir = String(document.getElementById('imageRootDirInput')?.value || '').trim();
    const defaultSubCategoryId = String(document.getElementById('importSubCatSelect')?.value || '').trim();

    if (submitBtn) submitBtn.disabled = true;
    try {
      const res = await api('/api/import/builder-submit', {
        method: 'POST',
        body: {
          products: payloadProducts,
          defaultSubCategoryId,
          imageRootDir,
          imageScope: getSelectedImageScope(),
          alsoReturnXlsx: alsoDownload
        }
      });
      if (alsoDownload && res.xlsxBase64) {
        downloadBase64Xlsx(res.xlsxBase64, res.fileName || 'online_products_factory.xlsx');
      }
      const importedNos = res.importedStyleNos || payloadProducts.map((p) => p.styleNo);
      const ctx = recordLastImportContext({
        styleNos: importedNos,
        imageScope: res.imageScope || getSelectedImageScope(),
        sourceLabel: '在线填款导入'
      });
      const scopeInfo = getScopeDisplayInfo(ctx.imageScope);
      if (statusBox) {
        const unselectedRemain = Math.max(0, state.builderProducts.length - payloadProducts.length);
        const remainNote = unselectedRemain > 0 ? `（其余 ${unselectedRemain} 款未勾选草稿已保留）` : '';
        statusBox.className = 'alert-box';
        statusBox.innerHTML = `
          <div class="inline-row" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
            <span>✓ 已成功导入 <strong>${res.importedCount}</strong> 款【<strong>${importedNos.map(esc).join('、')}</strong>】，当前配图范围【<strong>${esc(scopeInfo.label)}</strong>】${alsoDownload ? '（并已下载 .xlsx 备份）' : ''}${remainNote}！点右侧直接进入第 ③ 步已为您自动勾选。</span>
            <div class="inline-row" style="gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn btn-sm" id="statusViewStylesBtn">📦 查看已入库货盘与配图</button>
              <button type="button" class="btn btn-sm btn-primary" id="statusGoFissionBtn">下一步：去 ③ 生成英文文案并选店下发 →</button>
            </div>
          </div>`;
        document.getElementById('statusViewStylesBtn')?.addEventListener('click', () => {
          setImportMode('excel');
          document.getElementById('importedStylesCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
        document.getElementById('statusGoFissionBtn')?.addEventListener('click', () => {
          document.querySelector('.tab[data-tab="fission"]')?.click();
        });
      }
      if (wBox) {
        wBox.classList.remove('hidden');
        wBox.innerHTML = res.warnings?.length
          ? `<strong>导入成功 (${res.importedCount} 款：${importedNos.map(esc).join('、')})，检测到以下配图/参数提醒：</strong><br/>` + res.warnings.map(esc).join('<br/>')
          : `✓ 在线填款导入 ${res.importedCount} 款商品（${importedNos.map(esc).join('、')}）完成，全部本地颜色图片包校验通过！`;
      }
      await Promise.all([loadStyles(), loadTasks()]);
      applyImportContextToFissionSelection({ syncStyles: true, syncStores: true, preferLastImport: true });
    } catch (err) {
      if (statusBox) {
        statusBox.className = 'alert-box alert-error';
        statusBox.textContent = err.message;
      }
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  initInlineComboMenu();
}

function initInlineComboMenu() {
  const menu = document.getElementById('comboMenu');
  const container = document.getElementById('builderProductsList');
  if (!menu || !container) return;

  let activeInput = null;
  let activeItems = [];
  let activeIdx = -1;

  const getDatalistOptions = (listId) => {
    const dl = document.getElementById(listId);
    if (!dl) return [];
    return [...dl.querySelectorAll('option')].map((opt) => ({
      value: String(opt.getAttribute('value') || '').trim(),
      hint: String(opt.textContent || '').trim()
    })).filter((o) => o.value);
  };

  const closeMenu = () => {
    if (activeInput) {
      activeInput.setAttribute('aria-expanded', 'false');
    }
    activeInput = null;
    activeItems = [];
    activeIdx = -1;
    menu.classList.add('hidden');
    menu.innerHTML = '';
  };

  const positionMenu = (inp) => {
    const rect = inp.getBoundingClientRect();
    const width = Math.max(rect.width, 190);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    menu.style.width = `${Math.round(width)}px`;
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(rect.bottom + 4)}px`;

    const menuHeight = Math.min(240, menu.scrollHeight || 160);
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    const spaceAbove = rect.top - 8;
    if (spaceBelow < menuHeight && spaceAbove > spaceBelow) {
      menu.style.top = `${Math.max(8, Math.round(rect.top - menuHeight - 4))}px`;
    }
  };

  const renderMenu = (inp, filterText = '') => {
    const allOpts = getDatalistOptions(inp.dataset.suggest);
    const q = String(filterText || '').trim().toLowerCase();
    const filtered = q
      ? allOpts.filter((o) => o.value.toLowerCase().includes(q) || o.hint.toLowerCase().includes(q))
      : allOpts;

    activeItems = filtered.length ? filtered : allOpts;
    if (!activeItems.length) {
      closeMenu();
      return;
    }

    activeInput = inp;
    inp.setAttribute('aria-expanded', 'true');
    const curVal = String(inp.value || '').trim().toLowerCase();
    activeIdx = activeItems.findIndex((o) => o.value.toLowerCase() === curVal);

    menu.innerHTML = activeItems.map((o, idx) => `
      <button type="button" class="combo-option ${idx === activeIdx ? 'active' : ''}" role="option" data-idx="${idx}" aria-selected="${idx === activeIdx ? 'true' : 'false'}">
        <span>${esc(o.value)}</span>
        ${o.hint && o.hint !== o.value ? `<span class="combo-option-hint">${esc(o.hint)}</span>` : ''}
      </button>
    `).join('');

    menu.classList.remove('hidden');
    positionMenu(inp);
  };

  const pickOption = (idx) => {
    if (!activeInput || idx < 0 || idx >= activeItems.length) return;
    const inp = activeInput;
    inp.value = activeItems[idx].value;
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    closeMenu();
  };

  container.addEventListener('mousedown', (e) => {
    const caret = e.target.closest('.combo-caret');
    if (caret) {
      e.preventDefault();
      const inp = caret.parentElement?.querySelector('input[data-suggest]');
      if (!inp) return;
      if (activeInput === inp && !menu.classList.contains('hidden')) {
        closeMenu();
      } else {
        inp.focus();
        renderMenu(inp, '');
      }
      return;
    }
    const inp = e.target.closest('input[data-suggest]');
    if (inp) {
      setTimeout(() => {
        if (document.activeElement === inp) renderMenu(inp, '');
      }, 0);
    }
  });

  container.addEventListener('focusin', (e) => {
    const inp = e.target.closest('input[data-suggest]');
    if (inp) renderMenu(inp, '');
  });

  container.addEventListener('input', (e) => {
    const inp = e.target.closest('input[data-suggest]');
    if (inp) renderMenu(inp, inp.value);
  });

  container.addEventListener('focusout', () => {
    setTimeout(() => {
      if (!activeInput) return;
      if (document.activeElement !== activeInput && !menu.contains(document.activeElement)) {
        closeMenu();
      }
    }, 120);
  });

  container.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    const inp = e.target.closest('input[data-suggest]');
    if (!inp || menu.classList.contains('hidden')) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIdx = (activeIdx + 1) % activeItems.length;
      menu.querySelectorAll('.combo-option').forEach((el, i) => el.classList.toggle('active', i === activeIdx));
      menu.querySelectorAll('.combo-option')[activeIdx]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIdx = activeIdx <= 0 ? activeItems.length - 1 : activeIdx - 1;
      menu.querySelectorAll('.combo-option').forEach((el, i) => el.classList.toggle('active', i === activeIdx));
      menu.querySelectorAll('.combo-option')[activeIdx]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && activeIdx >= 0) {
      e.preventDefault();
      pickOption(activeIdx);
    } else if (e.key === 'Escape') {
      closeMenu();
    }
  });

  menu.addEventListener('mousedown', (e) => {
    const optBtn = e.target.closest('.combo-option');
    if (!optBtn) return;
    e.preventDefault();
    pickOption(Number(optBtn.dataset.idx));
  });

  window.addEventListener('scroll', () => {
    if (!activeInput || menu.classList.contains('hidden')) return;
    if (!activeInput.isConnected) return closeMenu();
    positionMenu(activeInput);
  }, true);

  window.addEventListener('resize', () => {
    if (!activeInput || menu.classList.contains('hidden')) return;
    if (!activeInput.isConnected) return closeMenu();
    positionMenu(activeInput);
  });
}


/* Blueprint-driven builder. Keep dormant draft values intact; only active axes are submitted. */
function getBlueprintById(id) { return state.blueprints.find(b => b.id === id) || null; }
function getProductBlueprint(p) { return getBlueprintById(p?.subCategoryId); }
function isDynamicProduct(p) { const bp = getProductBlueprint(p); return Boolean(bp && !(bp.isBuiltin && bp.domainType === 'APPAREL')); }
function productTitleLimit(p) { const n = Number(getProductBlueprint(p)?.titlePolicy?.maxChars); return Number.isSafeInteger(n) && n > 0 ? n : 75; }
function safeFieldKey(k) { return typeof k === 'string' && k !== 'prototype' && !Object.hasOwn(Object.prototype, k); }
function legacyDetailFields(p) {
  const fields = ['fabric','styleName','itemStyle','specialSize','unitCount','closureType'];
  if (isBraSubCat(p.subCategoryId)) fields.push('strapType','underwireType','backStyle','braDesign');
  if (isPantySubCat(p.subCategoryId)) fields.push('riseStyle');
  return fields.map(key => ({key,labelZh:key,required:true}));
}
function getSelectedBlueprintTheme(p) {
  const bp = getProductBlueprint(p);
  if (!bp) return null;
  const all = (bp.variationThemes || []).filter(t => t.enabled && (bp.supportsVariations !== false || !t.axes?.length));
  const none = {key:'NONE',label:'无变体',axes:[],enabled:true};
  const themes = [none,...all.filter(t => t.axes?.length)];
  const requested = p.variationTheme || bp.defaultVariationTheme || 'NONE';
  return themes.find(t => t.key === requested || t.label === requested) || (/^(NONE|无变体|单品)$/i.test(requested) ? none : null);
}
function getFixedBlueprintFields(p) {
  const active = new Set((getSelectedBlueprintTheme(p)?.axes || []).map(a => a.key));
  return (getProductBlueprint(p)?.axisFields || []).filter(f => f.required && !active.has(f.axisFieldKey || f.key));
}
function fieldValuePresent(value, field) {
  if (field.controlType === 'number_with_unit') {
    if (value && typeof value === 'object') return Number.isFinite(Number(value.value)) && Number(value.value) > 0 && Boolean(String(value.unit || field.defaultUnit || '').trim());
    const m = /^(\d+(?:\.\d+)?)\s*(.*)$/.exec(String(value ?? '').trim());
    return !!m && Number(m[1]) > 0 && Boolean(m[2] || field.defaultUnit);
  }
  if (Array.isArray(value)) return value.some(x => String(x ?? '').trim());
  return value != null && String(value).trim() !== '';
}
function axisValue(v, key) { return v?.axisValues?.[key] ?? (key === 'color' ? v?.color : key === 'size' ? v?.size : '') ?? ''; }
function validateDynamicProduct(p, missing) {
  const bp = getProductBlueprint(p), theme = getSelectedBlueprintTheme(p), axes = theme?.axes || [];
  const add = (key,label) => missing.push({key,label});
  if (!theme) add('variationTheme','请选择已启用的变体主题');
  const vars = axes.length ? p.variants || [] : (p.variants || []).slice(0,1);
  if (!vars.length) add('variantPrice-0','至少一条报价行');
  const seen = new Set();
  for (let i=0; i<vars.length; i++) {
    const v = vars[i];
    for (const a of axes) if (!String(axisValue(v,a.key)).trim()) add('variantAxis-'+i+'-'+a.key,'变体 '+(i+1)+' '+a.label);
    const key = JSON.stringify(axes.map(a => String(axisValue(v,a.key)).trim().toLowerCase()));
    if (axes.length && seen.has(key)) add('variantAxis-'+i+'-'+axes[0].key,'重复变体 '+(i+1));
    seen.add(key);
    if (!(Number(v.priceUsd)>0)) add('variantPrice-'+i,'变体 '+(i+1)+' 美金售价');
    if (String(v.variantTitle || '').length > productTitleLimit(p)) add('variantTitle-'+i,'变体 '+(i+1)+' 标题超 '+productTitleLimit(p)+' 字符');
  }
  for (const f of bp.perProductRequiredFields || []) if (f.required !== false && !fieldValuePresent(p.customAttributes?.[f.key] ?? f.defaultValue, f)) add('custom-'+f.key, f.labelZh);
  for (const f of getFixedBlueprintFields(p)) if (!fieldValuePresent(p.customAttributes?.[f.key],f)) add('fixed-'+f.key,f.labelZh);
}
function buildDynamicVariantTitle(base, axes, max) {
  const clean = String(base || '').trim().replace(/\s+/g,' ');
  if (!clean) return '';
  const values = Object.entries(axes || {}).map(([k,v]) => k === 'color' ? guessEnglishColor(v) : String(v ?? '').trim()).filter(v => v && !clean.toLowerCase().includes(v.toLowerCase()));
  const suffix = values.length ? ', '+values.join(', ') : '';
  const budget = Math.max(0,max-suffix.length);
  let head = clean.slice(0,budget).trim();
  if (clean.length>budget && head.lastIndexOf(' ')>budget*0.6) head=head.slice(0,head.lastIndexOf(' '));
  return (head+suffix).slice(0,max).replace(/[\s,]+$/,'');
}
function optionHtml(values, value) {
  const opts = [...new Set((values || []).map(String))];
  if (value != null && String(value) && !opts.includes(String(value))) opts.unshift(String(value));
  return '<option value="">请选择</option>'+opts.map(o=>'<option value="'+esc(o)+'" '+(String(value??'')===o?'selected':'')+'>'+esc(o)+'</option>').join('');
}
function cleanFieldHelpTip(raw, labelText = '') {
  let s = String(raw || '').replace(/\s+/g, ' ').replace(/^[＊*]+\s*/, '').trim();
  if (!s) return '';
  const fbMatch = s.match(/^.{0,80}?(?:反馈|Feedback)\s+([\s\S]+)$/i);
  if (fbMatch && fbMatch[1].trim().length >= 4) s = fbMatch[1].trim();
  for (let r = 0; r < 2; r++) {
    const dedup = s.replace(/^(.{2,}?)\s+\1$/, '$1').trim();
    if (dedup === s) break;
    s = dedup;
  }
  const lbl = String(labelText || '').replace(/^[＊*\s]+/, '').trim();
  for (let k = 0; k < 3 && lbl; k++) {
    if (s.toLowerCase() === lbl.toLowerCase()) return '';
    if (s.toLowerCase().startsWith(lbl.toLowerCase())) {
      s = s.slice(lbl.length).replace(/^[\s:：*＊]+/, '').trim();
    }
  }
  for (let r = 0; r < 2; r++) {
    const dedup = s.replace(/^(.{2,}?)\s+\1$/, '$1').trim();
    if (dedup === s) break;
    s = dedup;
  }
  return lbl && s.toLowerCase() === lbl.toLowerCase() ? '' : s;
}

function renderBlueprintControl(p, idx, f, fixed = false) {
  if (!safeFieldKey(f.key)) return '';
  const id = 'b-'+idx+'-'+(fixed?'fixed-':'custom-')+f.key;
  const raw = p.customAttributes?.[f.key] ?? f.defaultValue;
  const base = ' data-pidx="'+idx+'" data-custom-key="'+esc(f.key)+'" data-error="err-'+esc(id.slice(2))+'" ';
  const value = raw ?? '';
  let html;
  if (f.controlType === 'number_with_unit') {
    const m = /^(\d+(?:\.\d+)?)\s*(.*)$/.exec(String(value));
    const amount = typeof value==='object' && value!==null ? value.value : m?.[1] || '';
    const unit = (typeof value==='object' && value!==null ? value.unit : m?.[2]) || f.defaultUnit || '';
    html='<div class="blueprint-unit"><input id="'+esc(id)+'" type="number" min="0" step="any" '+base+' data-custom-part="value" data-default-unit="'+esc(f.defaultUnit||'')+'" value="'+esc(amount??'')+'"><select '+base+' data-custom-part="unit" data-default-unit="'+esc(f.defaultUnit||'')+'" aria-label="单位">'+optionHtml(f.unitOptions?.length?f.unitOptions:[f.defaultUnit||''].filter(Boolean),unit)+'</select></div>';
  } else if (f.controlType==='radio') {
    html='<select id="'+esc(id)+'" '+base+'>'+optionHtml(f.options?.length?f.options:['Yes','No'],value)+'</select>';
  } else if (f.controlType==='multi_text') {
    html='<textarea id="'+esc(id)+'" '+base+' data-custom-part="multi">'+esc(Array.isArray(value)?value.join('\n'):value)+'</textarea>';
  } else if (['dropdown','predictive'].includes(f.controlType) && f.options?.length) {
    const dl=id+'-options';
    html='<div class="combo-wrap"><input id="'+esc(id)+'" type="text" '+base+' data-suggest="'+esc(dl)+'" autocomplete="off" role="combobox" aria-controls="comboMenu" aria-expanded="false" value="'+esc(value)+'"><button type="button" class="combo-caret" title="官方选项">▾</button></div><datalist id="'+esc(dl)+'">'+f.options.map(o=>'<option value="'+esc(o)+'"></option>').join('')+'</datalist>';
  } else {
    html='<input id="'+esc(id)+'" type="text" '+base+' value="'+esc(value)+'">';
  }
  const reqMark = (f.required!==false||fixed)?'<span class="req-mark">*</span>':'';
  const tip = cleanFieldHelpTip(f.helpText, f.labelZh || f.key);
  const labelInner = tip
    ? '<span class="field-label-tip" tabindex="0">'+reqMark+esc(f.labelZh||f.key)+'<span class="field-tip-icon" aria-hidden="true">?</span><span class="field-tip-popover" role="tooltip">'+esc(tip)+'</span></span>'
    : '<span>'+reqMark+esc(f.labelZh||f.key)+'</span>';
  return '<div class="builder-field blueprint-dynamic-field"><label for="'+esc(id)+'">'+labelInner+'</label>'+html+'<span id="err-'+esc(id.slice(2))+'" class="field-error-text hidden"></span></div>';
}
function renderDynamicDetails(p,idx) {
  const bp=getProductBlueprint(p);
  return '<div class="builder-grid-4">'+(bp.perProductRequiredFields||[]).map(f=>renderBlueprintControl(p,idx,f)).join('')+'</div><details class="blueprint-fixed-summary"><summary>🤖 已由模板自动填好的固定项（'+(bp.fixedDefaults||[]).length+' 项）</summary><p>'+esc((bp.fixedDefaults||[]).map(f=>(f.labelZh||f.key)+'='+String(f.value??'')).join('、'))+'</p><span class="muted">去 Tab ⑥「类目必填模板总览」修改默认值</span></details>';
}
function renderDynamicVariation(p,idx) {
  const bp=getProductBlueprint(p), theme=getSelectedBlueprintTheme(p), axes=theme?.axes||[], max=productTitleLimit(p);
  const themes=[{key:'NONE',label:'无变体',axes:[]},...(bp.variationThemes||[]).filter(t=>t.enabled&&t.axes?.length&&bp.supportsVariations!==false)];
  const at=' data-pidx="'+idx+'" ';
  const vars=axes.length?(p.variants||[]):(p.variants||[]).slice(0,1);
  let html='<div class="variant-toolbar"><div class="inline-row variant-toolbar-left" style="gap:10px;flex-wrap:wrap;align-items:center;"><label class="inline-row" style="gap:8px;white-space:nowrap;"><span>变体主题</span><select id="b-'+idx+'-variationTheme" class="builder-vartheme-select"'+at+'>'+(!theme?'<option value="" selected disabled>请选择已启用主题</option>':'')+themes.map(t=>'<option value="'+esc(t.label)+'" '+(theme?.key===t.key?'selected':'')+'>'+esc(t.label)+'</option>').join('')+'</select></label><button type="button" class="btn bp-fill-titles"'+at+'style="white-space:nowrap;">✨ 按父标题自动填充变体标题</button></div><label class="inline-row"><input type="checkbox" class="builder-product-exempt-cb"'+at+(p.gtinExempt!==false?'checked':'')+'>整款免UPC</label></div>';
  if(axes.length) html+='<div class="variant-quick-gen'+(axes.length===1?' bp-axes-1':axes.length>=3?' bp-axes-3':'')+'">'+axes.map(a=>'<label>批量 '+esc(a.label)+'<input type="text"'+at+'data-quick-axis="'+esc(a.key)+'" value="'+esc(p.quickAxisValues?.[a.key]||'')+'" placeholder="逗号分隔"></label>').join('')+'<label>统一美金价 ($)<input type="number" min="0" step="0.01" class="builder-quick-input"'+at+'data-field="quickPrice" value="'+esc(p.quickPrice||'')+'"></label><button type="button" class="btn btn-primary bp-gen-vars"'+at+'>⚡ 生成组合变体行</button><button type="button" class="btn bp-add-var"'+at+'>＋ 加1行</button></div>';
  const axisHeadersHtml = axes.map(a => {
    const af = (bp.axisFields || []).find(f => (f.axisFieldKey || f.key) === a.key && f.helpText);
    const axisTip = af?.helpText ? cleanFieldHelpTip(af.helpText, af.labelZh || a.label) : '';
    const tipAttr = axisTip ? ' title="'+esc(axisTip)+'" style="cursor:help;text-decoration:underline dotted;"' : '';
    return '<th'+tipAttr+'>*'+esc(a.label)+'</th>';
  }).join('');
  html+='<div class="blueprint-axis-table"><table class="variant-editor-table"><thead><tr>'+axisHeadersHtml+'<th style="width:130px;">*美金售价($)</th><th>变体标题 (≤'+max+'字符)</th><th style="width:70px;text-align:center;">免UPC</th><th style="width:200px;">UPC/EAN 条码</th>'+(axes.length?'<th style="width:46px;text-align:center;">删</th>':'')+'</tr></thead><tbody>';
  vars.forEach((v,i)=>{
    const va=at+' data-vidx="'+i+'" ';
    html+='<tr>'+axes.map(a=>{
      const id='b-'+idx+'-variantAxis-'+i+'-'+a.key;
      const attrs=' id="'+esc(id)+'" class="builder-control"'+va+'data-axis-key="'+esc(a.key)+'" ';
      return '<td>'+(a.options?.length?'<select'+attrs+'>'+optionHtml(a.options,axisValue(v,a.key))+'</select>':'<input type="text"'+attrs+'value="'+esc(axisValue(v,a.key))+'">')+'</td>';
    }).join('')+'<td><input id="b-'+idx+'-variantPrice-'+i+'" type="number" min="0" step="0.01" class="builder-control builder-var-input"'+va+'data-vfield="priceUsd" value="'+esc(v.priceUsd||'')+'"></td><td><div class="inline-row" style="gap:6px;flex-wrap:nowrap;"><input id="b-'+idx+'-variantTitle-'+i+'" type="text" class="builder-control builder-var-input"'+va+'data-vfield="variantTitle" value="'+esc(v.variantTitle||'')+'"><span id="vcnt-'+idx+'-'+i+'" class="char-counter '+(String(v.variantTitle||'').length>max?'over-limit':'')+'" style="white-space:nowrap;">'+String(v.variantTitle||'').length+'/'+max+'</span></div></td><td style="text-align:center;"><input type="checkbox" class="builder-var-exempt-cb"'+va+(v.gtinExempt!==false?'checked':'')+'></td><td><input type="text" class="builder-control builder-var-input"'+va+'data-vfield="barcode" value="'+esc(v.barcode||'')+'" '+(v.gtinExempt!==false?'disabled':'')+'></td>'+(axes.length?'<td style="text-align:center;"><button type="button" class="btn btn-sm btn-danger builder-del-var-btn"'+va+(vars.length<=1?'disabled':'')+'>×</button></td>':'')+'</tr>';
  });
  html+='</tbody></table></div>';
  const fixed=getFixedBlueprintFields(p);
  if(fixed.length) html+='<h4>当前未作变体的必填规格（填整款固定值）</h4><div class="builder-grid-4">'+fixed.map(f=>renderBlueprintControl(p,idx,f,true)).join('')+'</div>';
  return html;
}
function updateDynamicInput(p,t) {
  const d=t.dataset||{};
  if(d.customKey && safeFieldKey(d.customKey)) {
    p.customAttributes ||= {};
    const k=d.customKey;
    if(d.customPart==='value'||d.customPart==='unit') {
      const old=p.customAttributes[k];
      const match=/^(\d+(?:\.\d+)?)\s*(.*)$/.exec(String(old??''));
      const parts=typeof old==='object'&&old!==null&&!Array.isArray(old)?old:{value:match?.[1]||'',unit:match?.[2]||d.defaultUnit||''};
      p.customAttributes[k]={...parts,[d.customPart]:t.value};
    } else p.customAttributes[k]=d.customPart==='multi'?String(t.value).split(/[,，\n]+/).map(x=>x.trim()).filter(Boolean):t.value;
    return true;
  }
  if(d.axisKey && safeFieldKey(d.axisKey)) {
    const v=p.variants?.[Number(d.vidx)];
    if(v){v.axisValues||={};v.axisValues[d.axisKey]=t.value;}
    return true;
  }
  if(d.quickAxis && safeFieldKey(d.quickAxis)){p.quickAxisValues||={};p.quickAxisValues[d.quickAxis]=t.value;return true;}
  return false;
}
function handleDynamicBuilderClick(p,btn) {
  if(!isDynamicProduct(p))return false;
  const axes=getSelectedBlueprintTheme(p)?.axes||[];
  const has=c=>btn.classList.contains(c);
  if(has('bp-add-var')) {p.variants||=[];p.variants.push({axisValues:{},priceUsd:p.quickPrice||'',variantTitle:'',gtinExempt:p.gtinExempt!==false,barcode:''});return true;}
  if(has('bp-fill-titles')){for(const v of p.variants||[])v.variantTitle=buildDynamicVariantTitle(p.enTitle,Object.fromEntries(axes.map(a=>[a.key,axisValue(v,a.key)])),productTitleLimit(p));return true;}
  if(!has('bp-gen-vars'))return false;
  const lists=axes.map(a=>[a.key,[...new Set(String(p.quickAxisValues?.[a.key]||'').split(/[,，、;；|\n]+/).map(x=>x.trim()).filter(Boolean))]]);
  if(!lists.length||lists.some(([,v])=>!v.length)){alert('请填写所有变体轴的批量规格');return true;}
  if(lists.reduce((n,[,v])=>n*v.length,1)>1000){alert('组合数超过 1000，请缩小范围');return true;}
  let rows=[{}];for(const [k,values]of lists)rows=rows.flatMap(x=>values.map(v=>({...x,[k]:v})));
  const identity=v=>JSON.stringify(axes.map(a=>String(axisValue(v,a.key)).trim()));
  const old=new Map((p.variants||[]).map(v=>[identity(v),v]));
  if ((p.variants||[]).some(v=>axes.some(a=>String(axisValue(v,a.key)).trim())&&!rows.some(a=>identity({axisValues:a})===identity(v))) && !confirm('生成组合将替换当前不匹配的变体行，是否继续？'))return true;
  p.variants=rows.map(axisValues=>{const prior=old.get(identity({axisValues}));return {...prior,axisValues,priceUsd:prior?.priceUsd||p.quickPrice||'',variantTitle:prior?.variantTitle||buildDynamicVariantTitle(p.enTitle,axisValues,productTitleLimit(p)),gtinExempt:prior?.gtinExempt??(p.gtinExempt!==false),barcode:prior?.barcode||''};});
  return true;
}
function collectDynamicProduct(p,vars) {
  const bp=getProductBlueprint(p), theme=getSelectedBlueprintTheme(p), axes=theme?.axes||[];
  const group=axes.find(a=>a.key==='color')?.key||axes[0]?.key;
  const custom=structuredClone(p.customAttributes||{});
  // Keep draft-only dormant attributes locally; send only fields relevant to this blueprint.
  const allowed=new Set([...(bp.perProductRequiredFields||[]),...(bp.optionalFields||[]),...(bp.axisFields||[])].map(f=>f.key));
  const activeCustom=Object.fromEntries(Object.entries(custom).filter(([k])=>allowed.has(k)&&!axes.some(a=>a.key===k)));
  for(const f of bp.perProductRequiredFields||[])if((activeCustom[f.key]==null||activeCustom[f.key]==='')&&f.defaultValue!=null)activeCustom[f.key]=f.defaultValue;
  for(const f of [...(bp.perProductRequiredFields||[]),...getFixedBlueprintFields(p)])if(f.controlType==='number_with_unit'&&activeCustom[f.key]&&typeof activeCustom[f.key]==='object')activeCustom[f.key].unit ||= f.defaultUnit||'';
  return {styleNo:String(p.styleNo||'').trim(),cnName:p.cnName||'',subCategoryId:bp.id,subCategory:bp.id,referenceAsin:p.referenceAsin||'',imageDir:p.imageDir||'',
    variationTheme:theme?.label||'NONE',variationMode:axes.length?'AUTO':'NONE',hasVariations:!!axes.length,customAttributes:activeCustom,gtinExempt:p.gtinExempt!==false,
    variants:vars.map(v=>{const axisValues=Object.fromEntries(axes.map(a=>[a.key,axisValue(v,a.key)]));return {axisValues,color:axisValues.color||'',size:axisValues.size||'',imageGroupKey:group?axisValues[group]||'__DEFAULT__':'__DEFAULT__',priceUsd:Number(v.priceUsd),variantTitle:v.variantTitle||'',gtinExempt:v.gtinExempt!==false,barcode:v.gtinExempt===false?v.barcode||'':''};}),
    itemDimUnit:p.itemDimUnit==='Inches'?'Inches':'Centimeters',itemWeightUnit:p.itemWeightUnit==='Pounds'?'Pounds':'Kilograms',
    itemLengthCm:Number(p.itemLengthCm||0),itemWidthCm:Number(p.itemWidthCm||0),itemHeightCm:Number(p.itemHeightCm||0),itemWeightKg:Number(p.itemWeightKg||0),
    pkgDimUnit:p.pkgDimUnit==='Inches'?'Inches':'Centimeters',pkgWeightUnit:p.pkgWeightUnit==='Pounds'?'Pounds':'Kilograms',
    pkgLengthCm:Number(p.pkgLengthCm||0),pkgWidthCm:Number(p.pkgWidthCm||0),pkgHeightCm:Number(p.pkgHeightCm||0),pkgWeightKg:Number(p.pkgWeightKg||0),
    enTitle:String(p.enTitle||'').trim(),enHighlights:bp.titlePolicy?.hasHighlights===false?'':String(p.enHighlights||'').trim(),enBullets:[...[p.enBullet1,p.enBullet2,p.enBullet3,p.enBullet4,p.enBullet5].map(x=>String(x||'').trim()),...(String(p.enBullet6||'').trim()?[String(p.enBullet6||'').trim()]:[])],enDescription:p.enDescription||'',enSearchTerms:p.enSearchTerms||''};
}
function syncSampleXlsxLink() {
  const link=document.getElementById('sampleXlsxDownloadLink'),sel=document.getElementById('importSubCatSelect');if(!link||!sel)return;
  const bp=getBlueprintById(sel.value);
  const dynamic=bp&&!(bp.isBuiltin&&bp.domainType==='APPAREL');
  link.href='/api/import/sample.xlsx'+(dynamic?'?blueprintId='+encodeURIComponent(bp.id):'');
  link.textContent=dynamic?'⬇ 下载「'+bp.label+'」专属样表 (.xlsx)':'⬇ 下载标准 36 列样表 (.xlsx)';
}
function formatZhDateTime(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
// Prefer recorded collection time; never substitute an edit time or Date.now().
function blueprintCenterTimestamp(raw) {
  if(raw==null||raw==='')return 0;
  const value=typeof raw==='number'||/^\d{13}$/.test(String(raw))?Number(raw):Date.parse(String(raw));
  return Number.isFinite(value)&&value>0&&Number.isFinite(new Date(value).getTime())?value:0;
}
function blueprintCenterTimeInfo(item) {
  const scanned=blueprintCenterTimestamp(item.scannedAt)||blueprintCenterTimestamp(item.scanInfo?.exportedAt);
  if(scanned)return {rank:2,time:scanned,label:'采集时间'};
  const created=blueprintCenterTimestamp(item.createdAt);
  if(created&&!item.isBuiltin)return {rank:1,time:created,label:'创建时间'};
  return {rank:0,time:0,label:item.isBuiltin&&!item.scanInfo&&!item.userEdited?'系统内置 · 无采集时间':'采集时间未记录'};
}
function compareBlueprintCenterTime(a,b) {
  const x=blueprintCenterTimeInfo(a),y=blueprintCenterTimeInfo(b);
  return y.rank-x.rank||y.time-x.time;
}
function renderBlueprintCenterTime(item) {
  const info=blueprintCenterTimeInfo(item);
  return '<div class="blueprint-card-time'+(info.rank===2?' blueprint-card-time-scanned':'')+'">'+esc(info.label)+(info.time?'：'+esc(formatZhDateTime(new Date(info.time).toISOString())):'')+'</div>';
}
let blueprintCenterFilter='all';
function renderBlueprintCenter() {
  syncRemoteScanStores();
  const navBadge=document.getElementById('navBlueprintCountBadge');
  if(navBadge)navBadge.textContent=state.pendingScannedBlueprints.length?(state.blueprints.length+' · '+state.pendingScannedBlueprints.length+'待核对'):String(state.blueprints.length);
  const pending=document.getElementById('pendingBlueprintsBanner'), list=document.getElementById('blueprintTemplatesList');
  const btn=(action,id,label,extraCls='')=>'<button type="button" class="btn btn-sm'+extraCls+'" data-bp-action="'+action+'" data-bp-id="'+esc(id)+'">'+label+'</button>';
  if(pending){pending.classList.toggle('hidden',!state.pendingScannedBlueprints.length);pending.innerHTML=state.pendingScannedBlueprints.length?'<h3>🧭 已从紫鸟收到 '+state.pendingScannedBlueprints.length+' 个新类目必填蓝图扫描结果！</h3>'+[...state.pendingScannedBlueprints].sort(compareBlueprintCenterTime).map(b=>{const incomplete=b.scanInfo?.complete===false?' <span class="badge badge-warn">⚠️ 仅扫部分 Tab'+(b.scanInfo?.missingTabs?.length?'（缺 '+esc(b.scanInfo.missingTabs.join('、'))+'）':'')+'</span>':'';const info=blueprintCenterTimeInfo(b);const timeStr=info.time?info.label+'：'+formatZhDateTime(new Date(info.time).toISOString()):info.label;return '<div class="blueprint-scan-row"><strong>'+esc(b.label||b.id)+incomplete+'</strong><span>'+esc([b.sourceStoreName||'未知店铺',timeStr,b.productType||'',b.browseNodeId||'无节点'].filter(Boolean).join(' · '))+' · 必填 '+(b.perProductRequiredFields||[]).length+' · 主题 '+(b.variationThemes||[]).length+' · 默认变体：'+esc(formatBlueprintDefaultTheme(b))+'</span><div class="inline-row blueprint-actions">'+btn('review',b.id,'🔍 核对并编辑保存')+btn('dismiss',b.id,'忽略')+'</div></div>';}).join(''):'';}
  const hint=document.getElementById('subCatSelectedHint');
  const selected=(state.builderProducts||[]).filter(p=>p.selected!==false).length;
  if(hint)hint.textContent=selected?'当前已勾选 '+selected+' 款在线产品':'未勾选在线产品';
  if(list){
    const q=String(document.getElementById('blueprintCenterSearch')?.value||'').trim(),filter=blueprintCenterFilter;
    const blueprints=[...new Map((state.blueprints||[]).filter(b=>b?.id).map(b=>[b.id,b])).values()];
    const bpIdSet=new Set(blueprints.map(b=>b.id));
    const presetMap=new Map((state.subCategories||[]).map(c=>[c.id,c]));
    const match=b=>matchesSubCategoryQuery(b,q)||matchesSubCategoryQuery(presetMap.get(b.id)||{},q);
    const custom=b=>!b.isBuiltin||b.userEdited===true;
    const visible=blueprints.filter(b=>match(b)&&(filter==='all'||(filter==='custom'&&custom(b))||(filter==='builtin'&&!custom(b))));
    const legacy=[...new Map(getOrderedCustomSubCategories(state.subCategories).filter(c=>c.id&&!bpIdSet.has(c.id)).map(c=>[c.id,c])).values()].filter(c=>matchesSubCategoryQuery(c,q)&&(filter==='all'||filter==='legacy'));
    const legacyBtn=(cls,id,label)=>'<button type="button" class="btn btn-sm '+cls+'" data-id="'+esc(id)+'">'+label+'</button>';
    const pathText=c=>(c.categoryPathZh?.length?c.categoryPathZh:c.categoryPath||[]).join(' › ');
    const renderLegacy=c=>'<article class="blueprint-template" data-center-id="'+esc(c.id)+'"><strong>'+esc(c.label||c.cnName||c.id)+'</strong>'+renderBlueprintCenterTime(c)+'<span class="badge badge-dark">🏷 旧版纯节点 · 沿用服饰表单</span><span class="muted">'+esc(pathText(c))+(c.browseNodeId?' · 节点 '+esc(c.browseNodeId):'')+'</span><div class="inline-row blueprint-actions">'+legacyBtn('subcat-apply-btn',c.id,'套用到已选款式')+legacyBtn('subcat-edit-btn',c.id,'编辑节点')+legacyBtn('subcat-del-btn btn-danger',c.id,'删除')+'</div></article>';
    const renderFull=b=>'<article class="blueprint-template" data-center-id="'+esc(b.id)+'"><strong>'+esc(b.label||b.id)+'</strong>'+renderBlueprintCenterTime(b)+((b.categoryPathZh?.length||b.categoryPath?.length)?'<span class="muted">'+esc((b.categoryPathZh?.length?b.categoryPathZh:b.categoryPath).join(' › '))+'</span>':'')+'<span class="badge badge-info">'+(b.userEdited?'已锁定自定义':b.scanInfo?'紫鸟扫描':b.isBuiltin?(b.domainType==='APPAREL'?'内置服饰':'内置硬百货'):'自定义')+'</span><span class="muted">标题 ≤'+esc(b.titlePolicy?.maxChars||75)+' 字符 · 变体主题 '+(b.variationThemes||[]).length+' · 默认变体：'+esc(formatBlueprintDefaultTheme(b))+' · 单款必填 '+(b.perProductRequiredFields||[]).length+'</span><div class="inline-row blueprint-actions">'+btn('use-new',b.id,'＋ 用此模板新增产品',' btn-primary')+btn('apply-selected',b.id,'套用到已选款式')+btn('edit',b.id,'⚙️ 编辑模板')+'<a class="btn btn-sm" href="/api/import/sample.xlsx?blueprintId='+esc(encodeURIComponent(b.id))+'">⬇ 下载专属样表</a>'+btn('export',b.id,'📤 导出 JSON')+((!b.isBuiltin||b.userEdited)?btn('delete',b.id,'🗑 删除 / 恢复默认'):'')+'</div></article>';
    list.innerHTML=[...visible.map(item=>({item,render:renderFull})),...legacy.map(item=>({item,render:renderLegacy}))].sort((a,b)=>compareBlueprintCenterTime(a.item,b.item)).map(({item,render})=>render(item)).join('')||'<p class="muted">没有找到匹配的类目或模板，请更换关键词或筛选条件。</p>';
  }
  syncBuilderAddTemplateSelect();
}
let editingBlueprint=null;
function renderBlueprintEditor() {
  const b=editingBlueprint, root=document.getElementById('blueprintEditorBody');if(!b||!root)return;
  const input=(key,label,value,type='text')=>'<label>'+label+'<input type="'+type+'" data-bp-key="'+key+'" value="'+esc(value??'')+'"></label>';
  const select=(key,label,values,value)=>'<label>'+label+'<select data-bp-key="'+key+'">'+optionHtml(values,value)+'</select></label>';
  const enabledThemes=(b.variationThemes||[]).filter(t=>t&&t.enabled!==false&&t.axes?.length);
  const rawDefault=String(b.defaultVariationTheme||'NONE').trim();
  const resolvedDefault=(enabledThemes.find(t=>t.label===rawDefault||t.key===rawDefault||(rawDefault==='COLOR_NAME/SIZE_NAME'&&t.key==='color+size'))?.label)||'NONE';
  const defaultThemeSelect='<label>默认变体主题（新增产品预选）<select data-bp-key="defaultVariationTheme"><option value="NONE" '+(resolvedDefault==='NONE'?'selected':'')+'>无变体 (NONE)</option>'+enabledThemes.map(t=>'<option value="'+esc(t.label)+'" '+(resolvedDefault===t.label?'selected':'')+'>'+esc(t.label)+'</option>').join('')+'</select></label>';
  let html='<div class="blueprint-editor-fields">'+input('label','显示名称',b.label)+defaultThemeSelect+input('categoryPathZh','中文路径（用 › 分隔）',(b.categoryPathZh||[]).join(' › '))+input('categoryPath','英文路径（用 › 分隔）',(b.categoryPath||[]).join(' › '))+input('productType','Product Type',b.productType)+input('itemType','Item Type',b.itemType)+input('itemTypeKeyword','Item Type Keyword（后台产品类型关键字）',b.itemTypeKeyword)+input('browseNodeId','Browse Node ID',b.browseNodeId)+select('domainType','类目领域',['APPAREL','HARDLINES'],b.domainType)+'<label>尺码制式<select data-bp-key="defaultSizeMode">'+[['AUTO','文胸码'],['ALPHA','字母码'],['GENERIC','通用非服饰']].map(([v,l])=>'<option value="'+v+'" '+((b.defaultSizeMode||(b.domainType==='HARDLINES'?'GENERIC':b.productType==='BRA'?'AUTO':'ALPHA'))===v?'selected':'')+'>'+v+' · '+l+'</option>').join('')+'</select></label><label>成人情趣受限节点<input type="checkbox" data-bp-key="isExotic" '+(b.isExotic?'checked':'')+'></label>'+input('maxChars','标题字符上限',b.titlePolicy.maxChars,'number')+select('guardProfile','风控档位',['LINGERIE_AD_SAFE','EXOTIC_RELAXED','GENERAL_TRO','EPA_FILTER'],b.guardProfile)+'<label>商品亮点<input type="checkbox" data-bp-key="hasHighlights" '+(b.titlePolicy.hasHighlights?'checked':'')+'></label></div>';
  html+='<section class="blueprint-editor-section"><h4>可用变体主题（保留官方全部主题，可勾选启用范围）</h4><div class="radio-pills">'+(b.variationThemes||[]).map((t,i)=>'<label><input type="checkbox" data-bp-theme="'+i+'" '+(t.enabled?'checked':'')+'>'+esc(t.label)+'</label>').join('')+'</div></section>';
  for(const [group,title] of [['fixedDefaults','整类固定默认项'],['perProductRequiredFields','每款必填项']]){
    html+='<section class="blueprint-editor-section"><h4>'+title+'</h4>';
    (b[group]||[]).forEach((f,i)=>{
      const at=' data-bp-group="'+group+'" data-bp-index="'+i+'" ';
      const field=(key,label,val)=>'<label>'+label+'<input type="text"'+at+'data-bp-field="'+key+'" value="'+esc(val??'')+'"></label>';
      html+='<div class="blueprint-editor-field"><strong>'+esc(f.key)+'</strong><div class="blueprint-editor-fields">'+field('labelZh','中文显示名',f.labelZh)+'<label>控件类型<select'+at+'data-bp-field="controlType">'+optionHtml(['text','dropdown','predictive','radio','number_with_unit','multi_text'],f.controlType)+'</select></label>'+field('defaultUnit','默认单位',f.defaultUnit)+field('unitOptions','单位选项（逗号分隔）',(f.unitOptions||[]).join(', '))+field('options','官方枚举（逗号分隔）',(f.options||[]).join(', '))+(group==='fixedDefaults'?field('value','固定值',typeof f.value==='object'?JSON.stringify(f.value):f.value):field('defaultValue','默认值（可选）',typeof f.defaultValue==='object'?JSON.stringify(f.defaultValue):f.defaultValue))+field('helpText','字段说明（鼠标悬停提示）',f.helpText)+'</div><button type="button" class="btn btn-sm"'+at+'data-bp-move="1">'+(group==='fixedDefaults'?'转为每款必填':'设为整类固定项')+'</button></div>';
    });
    html+='</section>';
  }
  root.innerHTML=html;
}
function openBlueprintEditor(bp) {
  editingBlueprint=structuredClone(bp);
  editingBlueprint.titlePolicy={maxChars:75,hasHighlights:true,...(editingBlueprint.titlePolicy||{})};
  editingBlueprint.variationThemes||=[];
  editingBlueprint.fixedDefaults||=[];
  editingBlueprint.perProductRequiredFields||=[];
  document.getElementById('blueprintEditorTitle').textContent='编辑蓝图 · '+(bp.label||bp.id);
  document.getElementById('blueprintEditorMsg').textContent='';
  renderBlueprintEditor();document.getElementById('blueprintEditorModal').classList.remove('hidden');
}
function applyBlueprintEditorInput(t) {
  const b=editingBlueprint,d=t.dataset||{};if(!b)return;
  if(d.bpKey){
    if(d.bpKey==='maxChars')b.titlePolicy.maxChars=Number(t.value);
    else if(d.bpKey==='hasHighlights')b.titlePolicy.hasHighlights=t.checked;
    else if(d.bpKey==='isExotic')b.isExotic=Boolean(t.checked);
    else if(d.bpKey==='categoryPathZh'||d.bpKey==='categoryPath')b[d.bpKey]=String(t.value||'').split(/[›>]+/).map(x=>x.trim()).filter(Boolean);
    else b[d.bpKey]=t.value;
  }
  if(d.bpTheme!=null&&b.variationThemes[Number(d.bpTheme)]){
    const theme=b.variationThemes[Number(d.bpTheme)];
    theme.enabled=t.checked;
    if(!t.checked&&(b.defaultVariationTheme===theme.label||b.defaultVariationTheme===theme.key||(b.defaultVariationTheme==='COLOR_NAME/SIZE_NAME'&&theme.key==='color+size'))){
      b.defaultVariationTheme='NONE';
    }
    renderBlueprintEditor();
  }
  if(d.bpField&&b[d.bpGroup]?.[Number(d.bpIndex)]) {
    const f=b[d.bpGroup][Number(d.bpIndex)];
    f[d.bpField]=['options','unitOptions'].includes(d.bpField)?String(t.value).split(/[,，\n]+/).map(x=>x.trim()).filter(Boolean):t.value;
  }
}
async function refreshBlueprints(response=null) {
  const data=response||await api('/api/blueprints');
  const before=JSON.stringify(state.blueprints),after=JSON.stringify(data.blueprints||[]);
  const pendingBefore=JSON.stringify(state.pendingScannedBlueprints);
  if(before!==after) {
    // Fetch authoritative presets; do not run loadBootstrap() and reset the user's active draft/selection.
    const boot=await api('/api/bootstrap');
    state.blueprints=boot.blueprints||data.blueprints||[];
    state.pendingScannedBlueprints=boot.pendingScannedBlueprints||[];
    state.subCategories=boot.categoryProfile?.subCategoryPresets||state.subCategories;
    syncAllSubCategorySelects();
  } else state.pendingScannedBlueprints=data.pendingScannedBlueprints||[];
  if(before!==after||pendingBefore!==JSON.stringify(state.pendingScannedBlueprints))renderBlueprintCenter();
}
async function saveEditingBlueprint() {
  if(!editingBlueprint)return;
  const b=editingBlueprint;
  if(!String(b.label||'').trim()||!Number.isSafeInteger(b.titlePolicy.maxChars)||b.titlePolicy.maxChars<1)throw Error('请填写有效模板名称和标题上限');
  const data=await api('/api/blueprints',{method:'POST',body:{blueprint:{...b,approved:true,userEdited:true}}});
  await refreshBlueprints(data);document.getElementById('blueprintEditorModal').classList.add('hidden');editingBlueprint=null;
}
function createOrApplyBlueprintProduct(bp, mode = 'new') {
  if (!bp) return;
  const tplSel = document.getElementById('builderAddTemplateSelect');
  if (tplSel) {
    tplSel.value = bp.id;
    updateBuilderSelectedTemplateMeta();
  }
  if (mode === 'apply-selected') {
    const selected = (state.builderProducts || []).filter((p) => p.selected !== false);
    if (!selected.length) {
      const msgEl = document.getElementById('blueprintCenterMsg');
      if (msgEl) msgEl.textContent = '当前没有勾选任何在线产品，请先在 ② 选品与表格录入 勾选产品后再套用，或直接点击「＋ 用此模板新增产品」。';
      return;
    }
    selected.forEach((p) => { p.subCategoryId = bp.id; p.variationTheme = ''; p.open = true; });
    saveBuilderDraft();
    renderBuilderProducts();
    document.querySelector('.tab[data-tab="import"]')?.click?.();
    setImportMode('builder');
    return;
  }
  let targetIdx = 0;
  const single = state.builderProducts.length === 1 ? state.builderProducts[0] : null;
  const isSingleBlank = single
    && !String(single.styleNo || '').trim()
    && !String(single.enTitle || '').trim()
    && !String(single.cnName || '').trim();
  if (isSingleBlank) {
    state.builderProducts[0] = createEmptyBuilderProduct(bp.id);
    targetIdx = 0;
  } else {
    state.builderProducts.forEach((p) => { p.open = false; });
    state.builderProducts.push(createEmptyBuilderProduct(bp.id));
    targetIdx = state.builderProducts.length - 1;
  }
  saveBuilderDraft();
  renderBuilderProducts();
  document.querySelector('.tab[data-tab="import"]')?.click?.();
  setImportMode('builder');
  setTimeout(() => document.getElementById(`b-${targetIdx}-styleNo`)?.focus?.(), 20);
}
async function dispatchBlueprintAction(action,id) {
  const bp=action==='review'?state.pendingScannedBlueprints.find(b=>b.id===id):getBlueprintById(id);
  if(action==='use-new'||action==='apply-selected'){createOrApplyBlueprintProduct(bp,action);return;}
  if(action==='review'||action==='edit'){if(bp)openBlueprintEditor(bp);return;}
  if(action==='export'){if(bp)downloadBlobFile(new Blob([JSON.stringify(bp,null,2)],{type:'application/json'}),bp.id+'.json');return;}
  if(action==='dismiss'){await refreshBlueprints(await api('/api/blueprints/pending/dismiss',{method:'POST',body:{id}}));return;}
  if(action==='delete'&&confirm('删除此模板或恢复系统默认？已填写的草稿不会自动清空。'))await refreshBlueprints(await api('/api/blueprints/'+encodeURIComponent(id),{method:'DELETE'}));
}

let remoteScanJob=null, remoteScanTimer=null, remoteScanBusy=false;
function syncRemoteScanStores() {
  const sel=document.getElementById('remoteScanStoreSelect'); if(!sel)return;
  const old=sel.value;
  const stores=(state.stores||[]).filter(s=>s.enabled!==0&&s.enabled!==false);
  sel.innerHTML='<option value="">请选择已打开紫鸟的店铺</option>'+stores.map(s=>'<option value="'+esc(s.id)+'">'+esc(s.store_name)+'</option>').join('');
  if(stores.some(s=>String(s.id)===String(old)))sel.value=old;
  else if(stores.length===1)sel.value=String(stores[0].id);
}
function renderRemoteScanSteps(stage, data = {}) {
  const box=document.getElementById('remoteScanSteps');if(!box)return;
  if(stage==='CANCELLED'){box.classList.add('hidden');box.innerHTML='';return;}
  const steps=[
    {key:'FRONT',label:'① 前台路径'},
    {key:'QUEUED',label:'② 等待紫鸟接单'},
    {key:'COPYING_ASIN',label:'③ 后台复制 ASIN'},
    {key:'SCANNING',label:'④ 跨栏扫必填项'},
    {key:'COMPLETED',label:'⑤ 模板入库'}
  ];
  const order={QUEUED:1,ACCEPTED:2,COPYING_ASIN:2,SCANNING:3,COMPLETED:5,FAILED:1};
  const idx=order[stage]??1;
  box.classList.remove('hidden');
  box.innerHTML=steps.map((s,i)=>{
    let cls='step-wait', icon='○';
    if(stage==='FAILED'&&i===Math.min(idx,4)){cls='step-fail';icon='✕';}
    else if(i<idx||(stage==='COMPLETED'&&i===4)){cls='step-done';icon='✓';}
    else if(i===idx){cls='step-active';icon='⏳';}
    return `<div class="remote-scan-step ${cls}"><span>${icon}</span><span>${s.label}</span></div>`;
  }).join('');
}
function renderRemoteScanProgress(data) {
  const status=document.getElementById('remoteScanProgress'), actions=document.getElementById('remoteScanActions');
  const start=document.getElementById('remoteScanStartBtn'),cancel=document.getElementById('remoteScanCancelBtn');
  const stage=data.status||'QUEUED';
  const labels={QUEUED:'等待本店插件接单',ACCEPTED:'已接单',COPYING_ASIN:'正在打开后台与复制商品信息',SCANNING:'正在读取必填项与变体主题',COMPLETED:'已收到扫描结果',FAILED:'采集失败',CANCELLED:'已取消'};
  const terminal=['COMPLETED','FAILED','CANCELLED'].includes(stage);
  renderRemoteScanSteps(stage, data);
  if(start)start.disabled=remoteScanBusy&&!terminal;
  if(cancel)cancel.disabled=stage!=='QUEUED'||!remoteScanJob?.requestId;
  let msg=labels[stage]||stage;
  if(data.stageMessage)msg+=' · '+data.stageMessage;
  if(data.frontCategory?.categoryPath?.length)msg+=' · '+(data.frontCategory.categoryPathZh?.length?data.frontCategory.categoryPathZh:data.frontCategory.categoryPath).join(' › ');
  if(data.frontCategory?.detectedVariationLabels?.length)msg+=' · 竞品变体：'+data.frontCategory.detectedVariationLabels.join(' + ');
  if(stage==='COMPLETED'&&data.blueprint?.defaultVariationTheme&&data.blueprint.defaultVariationTheme!=='NONE')msg+=' · 默认预选：'+data.blueprint.defaultVariationTheme;
  if(data.error)msg+=' · '+data.error;
  if(stage==='QUEUED'&&Date.now()-(remoteScanJob?.startedAt||Date.now())>=10000)msg+='。未检测到【'+(remoteScanJob?.storeName||'目标店铺')+'】紫鸟插件接单，请确认已在该店紫鸟中点击扩展图标打开「队列助手控制台」页面，若顶部有「🔄 一键重连上次绑定的目录」请点一下后再试。';
  if(data.blueprint?.scanInfo?.complete===false)msg+='。仅取得部分栏目，请核对模板后再使用。';
  if(status){status.textContent=msg;status.classList.toggle('hidden',false);}
  if(actions){
    actions.innerHTML='';
    if(stage==='COMPLETED'&&data.blueprint){
      const id=esc(data.blueprint.id);
      const saved=state.blueprints.some(b=>b.id===data.blueprint.id&&b.approved!==false);
      actions.innerHTML=(saved?'<button type="button" class="btn btn-primary" data-remote-action="use-new" data-bp-id="'+id+'">＋ 立即用此模板新增产品</button>':'')+'<button type="button" class="btn" data-remote-action="edit" data-bp-id="'+id+'">⚙️ 编辑模板</button>';
    }
  }
  if(terminal){remoteScanBusy=false;if(remoteScanTimer!==null)clearTimeout(remoteScanTimer);remoteScanTimer=null;}
}
function scheduleRemoteScanPoll(){
  if(remoteScanTimer!==null)clearTimeout(remoteScanTimer);
  if(remoteScanBusy&&remoteScanJob?.requestId)remoteScanTimer=setTimeout(()=>pollRemoteScanStatus(),2000);
}
async function pollRemoteScanStatus(){
  const job=remoteScanJob;if(!job?.requestId||!remoteScanBusy)return;
  try{
    const data=await api('/api/blueprints/remote-scan/'+encodeURIComponent(job.requestId));
    if(remoteScanJob!==job||!remoteScanBusy)return;
    if(data.blueprints)await refreshBlueprints(data);
    if(remoteScanJob!==job||!remoteScanBusy)return;
    job.blueprint=data.blueprint||null;job.status=data.status;
    renderRemoteScanProgress(data);
  }catch(err){
    if(remoteScanJob!==job||!remoteScanBusy)return;
    document.getElementById('remoteScanProgress').textContent='轮询暂时失败：'+err.message+'；将继续查询，不重复发起采集。';
  }finally{if(remoteScanJob===job)scheduleRemoteScanPoll();}
}
async function restoreActiveRemoteScan(){
  if(typeof fetch!=='function'||remoteScanBusy)return;
  const data=await api('/api/blueprints/remote-scan');
  const active=Array.isArray(data?.activeRequests)?data.activeRequests[0]:null;
  if(!active)return;
  const sel=document.getElementById('remoteScanStoreSelect'),asinInp=document.getElementById('remoteScanAsin');
  if(sel&&active.storeId)sel.value=String(active.storeId);
  if(asinInp&&active.asin&&!asinInp.value.trim())asinInp.value=active.asin;
  remoteScanBusy=true;
  remoteScanJob={...active,startedAt:Date.parse(active.createdAt)||Date.now()};
  renderRemoteScanProgress(active);
  scheduleRemoteScanPoll();
}
async function startRemoteBlueprintScan(){
  if(remoteScanBusy)return;
  const storeId=Number(document.getElementById('remoteScanStoreSelect').value),asin=document.getElementById('remoteScanAsin').value.trim();
  if(!storeId||!asin){renderRemoteScanProgress({status:'FAILED',error:'请选择采集店铺并填写 ASIN 或商品链接'});return;}
  remoteScanBusy=true;remoteScanJob={startedAt:Date.now(),storeName:state.stores.find(s=>Number(s.id)===storeId)?.store_name||''};
  renderRemoteScanProgress({status:'QUEUED',stageMessage:'正在获取前台类目路径'});
  try{
    const data=await api('/api/blueprints/remote-scan',{method:'POST',body:{storeId,asin}});
    Object.assign(remoteScanJob,data);
    renderRemoteScanProgress(data);scheduleRemoteScanPoll();
  }catch(err){
    const active=err?.data?.activeRequest;
    if(active?.requestId){
      remoteScanJob={...active,startedAt:Date.parse(active.createdAt)||Date.now()};
      renderRemoteScanProgress(active);scheduleRemoteScanPoll();
    }else{
      renderRemoteScanProgress({status:'FAILED',error:err.message});
    }
  }
}
async function cancelRemoteBlueprintScan(){
  const job=remoteScanJob;if(!remoteScanBusy||!job?.requestId||job.status!=='QUEUED')return;
  try{
    await api('/api/blueprints/remote-scan/'+encodeURIComponent(job.requestId)+'/cancel',{method:'POST'});
    if(remoteScanJob===job)renderRemoteScanProgress({status:'CANCELLED'});
  }catch(err){document.getElementById('remoteScanProgress').textContent=err.message;scheduleRemoteScanPoll();}
}
function bindRemoteBlueprintEvents(){
  const el=id=>document.getElementById(id);
  el('remoteScanStartBtn')?.addEventListener('click',startRemoteBlueprintScan);
  el('remoteScanCancelBtn')?.addEventListener('click',cancelRemoteBlueprintScan);
  el('remoteScanActions')?.addEventListener('click',e=>{
    const btn=e.target.closest('[data-remote-action]');if(!btn)return;
    const bp=getBlueprintById(btn.dataset.bpId)||remoteScanJob?.blueprint;
    if(!bp||bp.id!==btn.dataset.bpId)return;
    if(btn.dataset.remoteAction==='use-new'&&getBlueprintById(bp.id))createOrApplyBlueprintProduct(bp,'use-new');
    else if(btn.dataset.remoteAction==='edit')openBlueprintEditor(bp);
  });
}

function bindBlueprintEvents() {
  bindRemoteBlueprintEvents();
  const el=id=>document.getElementById(id);
  for(const id of ['pendingBlueprintsBanner','blueprintTemplatesCard'])el(id)?.addEventListener('click',async e=>{const b=e.target.closest('[data-bp-action]');if(!b)return;try{await dispatchBlueprintAction(b.dataset.bpAction,b.dataset.bpId);}catch(err){el('blueprintCenterMsg').textContent=err.message;}});
  el('importScanJsonBtn')?.addEventListener('click',()=>{el('scanJsonMsg').textContent='';el('scanJsonModal').classList.remove('hidden');});
  el('closeScanJsonBtn')?.addEventListener('click',()=>el('scanJsonModal').classList.add('hidden'));
  el('scanJsonFile')?.addEventListener('change',async e=>{try{if(e.target.files?.[0])el('scanJsonText').value=await e.target.files[0].text();}catch(err){el('scanJsonMsg').textContent=err.message;}});
  el('compileScanJsonBtn')?.addEventListener('click',async()=>{try{const scanPayload=JSON.parse(el('scanJsonText').value);const data=await api('/api/blueprints/from-scan',{method:'POST',body:{scanPayload}});el('scanJsonModal').classList.add('hidden');openBlueprintEditor(data.blueprint);}catch(err){el('scanJsonMsg').textContent=err.message;}});
  el('closeBlueprintEditorBtn')?.addEventListener('click',()=>{el('blueprintEditorModal').classList.add('hidden');editingBlueprint=null;});
  el('blueprintEditorBody')?.addEventListener('input',e=>applyBlueprintEditorInput(e.target));
  el('blueprintEditorBody')?.addEventListener('change',e=>applyBlueprintEditorInput(e.target));
  el('blueprintEditorBody')?.addEventListener('click',e=>{
    const t=e.target.closest('[data-bp-move]');if(!t||!editingBlueprint)return;
    const group=t.dataset.bpGroup,i=Number(t.dataset.bpIndex),f=editingBlueprint[group]?.[i];if(!f)return;
    if(group==='fixedDefaults'){const next={...f,required:true};delete next.value;editingBlueprint.fixedDefaults.splice(i,1);editingBlueprint.perProductRequiredFields.push(next);}
    else{const value=prompt('输入整类固定默认值：',f.defaultUnit||'');if(value===null||!value.trim())return;editingBlueprint.perProductRequiredFields.splice(i,1);editingBlueprint.fixedDefaults.push({...f,value});}
    renderBlueprintEditor();
  });
  el('saveBlueprintBtn')?.addEventListener('click',async()=>{const btn=el('saveBlueprintBtn');btn.disabled=true;try{await saveEditingBlueprint();}catch(err){el('blueprintEditorMsg').textContent=err.message;}finally{btn.disabled=false;}});
}

initUiThemeToggle();
bindEvents();
checkLicenseAndBoot();
