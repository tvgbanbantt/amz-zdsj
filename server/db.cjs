'use strict';

/**
 * 本地 SQLite 核心数据底座（Node >= 22.5 内置 node:sqlite，零外部依赖）
 * 包含：
 * 1. 系统配置与时钟防回拨元数据；
 * 2. 多店铺隔离档案（三种品牌/条码模式、异构 SKU 掩码、FBM 报价参数、风控挡位）；
 * 3. 本地 UPC/EAN 条码池管理与 (store_id, seller_sku) 幂等事务核销；
 * 4. 工厂源款式档案、各店裂变任务队列（两段式状态流转）、全店异构 SKU ↔ 工厂原款号永久反查表。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_SETTINGS = {
  llmBaseUrl: 'https://api.deepseek.com/v1',
  llmApiKey: '',
  llmModel: 'deepseek-chat',
  defaultSubCategoryId: 'womens_panties',
  minTaskIntervalSec: 25,
  maxTaskIntervalSec: 65,
  imageWaitBufferSec: 180,
  ziniaoBrowserRoot: fs.existsSync('G:\\11.23紫鸟\\ziniao browser') ? 'G:\\11.23紫鸟\\ziniao browser' : '',
  globalImageRootDir: '',
  imageScope: 'ALL_STORES',
  customImageRootDir: '',
  customSubCategories: [],
  categoryBlueprints: [],
  pendingScannedBlueprints: []
};

const SKU_MASK_PRESETS = [
  '{RAND4}-{DATE_MMDD}-{SEQ3}',
  'UW_{HASH6}_{IDX2}',
  '{YEAR}{SEQ5}{CHAR2}',
  '{CHAR3}-{RAND5}-{IDX2}',
  'M{DATE_MMDD}X{HASH5}'
];

function openDatabase(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS system_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stores (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_name TEXT NOT NULL UNIQUE,
      folder_alias TEXT NOT NULL DEFAULT '',
      merchant_name_hint TEXT NOT NULL DEFAULT '',
      store_token TEXT NOT NULL UNIQUE,
      sku_mask TEXT NOT NULL DEFAULT '{RAND4}-{DATE_MMDD}-{SEQ3}',
      sku_seq INTEGER NOT NULL DEFAULT 1,
      brand_mode TEXT NOT NULL DEFAULT 'GENERIC_EXEMPT',
      brand_name TEXT NOT NULL DEFAULT 'Generic',
      handling_time INTEGER NOT NULL DEFAULT 5,
      shipping_template TEXT NOT NULL DEFAULT 'Migrated Template',
      stock_min INTEGER NOT NULL DEFAULT 55,
      stock_max INTEGER NOT NULL DEFAULT 135,
      risk_mode TEXT NOT NULL DEFAULT 'MAINSTREAM_AD_SAFE',
      copy_angle TEXT NOT NULL DEFAULT '日常无痕贴身与透气舒适体验',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS barcode_pool (
      barcode TEXT PRIMARY KEY,
      barcode_type TEXT NOT NULL DEFAULT 'UPC',
      status TEXT NOT NULL DEFAULT 'UNUSED',
      claimed_store_id INTEGER,
      claimed_seller_sku TEXT,
      claimed_style_no TEXT,
      claimed_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_barcode_status ON barcode_pool(status);
    CREATE INDEX IF NOT EXISTS idx_barcode_claim_lookup ON barcode_pool(claimed_store_id, claimed_seller_sku);

    CREATE TABLE IF NOT EXISTS source_styles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      style_no TEXT NOT NULL UNIQUE,
      cn_name TEXT NOT NULL,
      sub_category_id TEXT NOT NULL DEFAULT 'womens_panties',
      fabric_raw TEXT NOT NULL DEFAULT '',
      fabric_normalized TEXT NOT NULL DEFAULT '',
      care_raw TEXT NOT NULL DEFAULT '',
      care_normalized TEXT NOT NULL DEFAULT 'Hand Wash Only',
      underwire_type TEXT NOT NULL DEFAULT '',
      closure_type TEXT NOT NULL DEFAULT '',
      strap_type TEXT NOT NULL DEFAULT '',
      rise_style TEXT NOT NULL DEFAULT '',
      gender TEXT NOT NULL DEFAULT 'Female',
      age_range TEXT NOT NULL DEFAULT 'Adult',
      reference_asin TEXT NOT NULL DEFAULT '',
      selling_points_cn TEXT NOT NULL DEFAULT '',
      extra_facts_json TEXT NOT NULL DEFAULT '{}',
      colors_json TEXT NOT NULL DEFAULT '[]',
      sizes_json TEXT NOT NULL DEFAULT '[]',
      price_map_json TEXT NOT NULL DEFAULT '{}',
      base_price_usd REAL NOT NULL DEFAULT 0,
      image_root_dir TEXT NOT NULL DEFAULT '',
      image_map_json TEXT NOT NULL DEFAULT '{}',
      image_warnings_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS store_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      style_id INTEGER NOT NULL,
      style_no TEXT NOT NULL,
      store_id INTEGER NOT NULL,
      parent_sku TEXT NOT NULL,
      sub_category_id TEXT NOT NULL,
      variation_theme TEXT NOT NULL DEFAULT 'COLOR_NAME/SIZE_NAME',
      size_mode TEXT NOT NULL DEFAULT 'ALPHA',
      en_title TEXT NOT NULL DEFAULT '',
      en_highlights TEXT NOT NULL DEFAULT '',
      en_bullets_json TEXT NOT NULL DEFAULT '[]',
      en_description TEXT NOT NULL DEFAULT '',
      en_search_terms TEXT NOT NULL DEFAULT '',
      attributes_json TEXT NOT NULL DEFAULT '{}',
      variants_json TEXT NOT NULL DEFAULT '[]',
      guard_report_json TEXT NOT NULL DEFAULT '{}',
      guard_passed INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      parent_asin TEXT NOT NULL DEFAULT '',
      error_message TEXT NOT NULL DEFAULT '',
      error_screenshot TEXT NOT NULL DEFAULT '',
      last_diagnostic_json TEXT NOT NULL DEFAULT '{}',
      built_at TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(style_id, store_id),
      FOREIGN KEY(style_id) REFERENCES source_styles(id) ON DELETE CASCADE,
      FOREIGN KEY(store_id) REFERENCES stores(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_tasks_store_status ON store_tasks(store_id, status);

    CREATE TABLE IF NOT EXISTS sku_mappings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL,
      store_name TEXT NOT NULL,
      task_id INTEGER NOT NULL,
      seller_sku TEXT NOT NULL,
      is_parent INTEGER NOT NULL DEFAULT 0,
      parent_sku TEXT NOT NULL,
      asin TEXT NOT NULL DEFAULT '',
      style_no TEXT NOT NULL,
      cn_color TEXT NOT NULL DEFAULT '',
      en_color TEXT NOT NULL DEFAULT '',
      color_map TEXT NOT NULL DEFAULT '',
      raw_size TEXT NOT NULL DEFAULT '',
      amz_size_json TEXT NOT NULL DEFAULT '{}',
      price_usd REAL NOT NULL DEFAULT 0,
      stock_qty INTEGER NOT NULL DEFAULT 0,
      barcode TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      UNIQUE(store_id, seller_sku)
    );

    CREATE INDEX IF NOT EXISTS idx_sku_map_lookup ON sku_mappings(seller_sku);
    CREATE INDEX IF NOT EXISTS idx_sku_map_style ON sku_mappings(style_no);
  `);

  // 幂等兼容旧库升级：补充 2026 服饰双标题商品亮点字段 en_highlights、竞品复制字段 reference_asin 与跨环境诊断字段 last_diagnostic_json
  const taskCols = db.prepare('PRAGMA table_info(store_tasks)').all().map((c) => c.name);
  if (!taskCols.includes('en_highlights')) {
    db.exec("ALTER TABLE store_tasks ADD COLUMN en_highlights TEXT NOT NULL DEFAULT ''");
  }
  if (!taskCols.includes('last_diagnostic_json')) {
    db.exec("ALTER TABLE store_tasks ADD COLUMN last_diagnostic_json TEXT NOT NULL DEFAULT '{}'");
  }
  const styleCols = db.prepare('PRAGMA table_info(source_styles)').all().map((c) => c.name);
  if (!styleCols.includes('reference_asin')) {
    db.exec("ALTER TABLE source_styles ADD COLUMN reference_asin TEXT NOT NULL DEFAULT ''");
  }

  return db;
}

function getMeta(db, key) {
  const row = db.prepare('SELECT value FROM system_meta WHERE key = ?').get(String(key));
  return row ? row.value : null;
}

function setMeta(db, key, value) {
  db.prepare(`
    INSERT INTO system_meta (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(String(key), String(value));
}

function getSettings(db) {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = { ...DEFAULT_SETTINGS };
  for (const r of rows) {
    if (r.key in out) {
      const defVal = DEFAULT_SETTINGS[r.key];
      if (typeof defVal === 'number') {
        out[r.key] = Number(r.value);
      } else if (Array.isArray(defVal)) {
        try {
          const parsed = JSON.parse(r.value);
          out[r.key] = Array.isArray(parsed) ? parsed : [];
        } catch {
          out[r.key] = [];
        }
      } else {
        out[r.key] = r.value;
      }
    } else {
      out[r.key] = r.value;
    }
  }
  return out;
}

function saveSettings(db, partial) {
  const cur = getSettings(db);
  const next = { ...cur, ...partial };
  const stmt = db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);
  for (const [k, v] of Object.entries(next)) {
    if (v === undefined) continue;
    // 若前端传回脱敏占位掩码，则保留原密钥不覆盖
    if (k === 'llmApiKey' && /^\*+/.test(String(v))) continue;
    const serialized = typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v ?? '');
    stmt.run(k, serialized);
  }
  return getSettings(db);
}

function maskSettingsForClient(settings) {
  const s = { ...settings };
  const rawKey = String(s.llmApiKey || '');
  s.hasLlmApiKey = rawKey.length > 5;
  s.llmApiKey = rawKey.length > 8 ? `********${rawKey.slice(-4)}` : (rawKey ? '********' : '');
  return s;
}

function randomAlphaNum(len) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += chars[bytes[i] % chars.length];
  return out;
}

function randomAlpha(len) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += chars[bytes[i] % chars.length];
  return out;
}

/**
 * 按店铺专属掩码生成异构 Seller SKU（彻底切断多店 SKU 结构关联）
 */
function generateHeterogeneousSku(mask, { storeId, seq, variantIdx = 0, seedStr = '' }) {
  const now = new Date();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const yy = String(now.getFullYear()).slice(-2);
  const hashHex = crypto
    .createHash('sha256')
    .update(`${storeId}|${seq}|${variantIdx}|${seedStr}|${crypto.randomBytes(4).toString('hex')}`)
    .digest('hex')
    .toUpperCase();

  const tpl = String(mask || '{RAND4}-{DATE_MMDD}-{SEQ3}').trim();
  let result = tpl
    .replace(/\{RAND(\d)\}/g, (_, n) => randomAlphaNum(Math.min(9, Math.max(1, Number(n)))))
    .replace(/\{CHAR(\d)\}/g, (_, n) => randomAlpha(Math.min(6, Math.max(1, Number(n)))))
    .replace(/\{HASH(\d)\}/g, (_, n) => hashHex.slice(0, Math.min(10, Math.max(2, Number(n)))))
    .replace(/\{DATE_MMDD\}/g, `${mm}${dd}`)
    .replace(/\{YEAR\}/g, yy)
    .replace(/\{SEQ(\d)\}/g, (_, n) => String(seq).padStart(Math.min(8, Math.max(1, Number(n))), '0'))
    .replace(/\{IDX(\d)?\}/g, (_, n) => String(variantIdx).padStart(Math.max(1, Number(n || 2)), '0'));

  // 保底确保即使客户手写静态掩码也不会撞号
  if (result === tpl) {
    result = `${tpl}-${randomAlphaNum(4)}-${String(variantIdx).padStart(2, '0')}`;
  }
  return result.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 38);
}

function generateStoreToken() {
  return 'ZN_' + randomAlphaNum(16);
}

function listStores(db) {
  return db.prepare('SELECT * FROM stores ORDER BY id ASC').all();
}

function upsertStore(db, payload) {
  const now = new Date().toISOString();
  const id = Number(payload.id || 0);
  const storeName = String(payload.store_name || '').trim();
  if (!storeName) throw new Error('店铺名称不能为空');

  const brandMode = ['GENERIC_EXEMPT', 'BRAND_EXEMPT', 'BRAND_WITH_UPC'].includes(payload.brand_mode)
    ? payload.brand_mode
    : 'GENERIC_EXEMPT';
  const brandName = brandMode === 'GENERIC_EXEMPT'
    ? 'Generic'
    : (String(payload.brand_name || '').trim() || 'Generic');
  const riskMode = payload.risk_mode === 'EXOTIC_RELAXED' ? 'EXOTIC_RELAXED' : 'MAINSTREAM_AD_SAFE';
  const stockMin = Math.max(1, Number(payload.stock_min) || 50);
  const stockMax = Math.max(stockMin, Number(payload.stock_max) || 120);
  const handlingTime = Math.max(1, Math.min(30, Number(payload.handling_time) || 5));
  const shippingTemplate = String(payload.shipping_template || 'Migrated Template').trim();
  const folderAlias = String(payload.folder_alias || '').trim();
  const merchantHint = String(payload.merchant_name_hint || '').trim();
  const copyAngle = String(payload.copy_angle || '日常无痕贴身与透气舒适体验').trim();

  if (id > 0) {
    const existing = db.prepare('SELECT * FROM stores WHERE id = ?').get(id);
    if (!existing) throw new Error('未找到指定店铺');
    const skuMask = String(payload.sku_mask || existing.sku_mask).trim();
    const token = payload.regenerate_token ? generateStoreToken() : existing.store_token;
    db.prepare(`
      UPDATE stores SET
        store_name = ?, folder_alias = ?, merchant_name_hint = ?, store_token = ?,
        sku_mask = ?, brand_mode = ?, brand_name = ?, handling_time = ?,
        shipping_template = ?, stock_min = ?, stock_max = ?, risk_mode = ?,
        copy_angle = ?, enabled = ?, updated_at = ?
      WHERE id = ?
    `).run(
      storeName, folderAlias, merchantHint, token,
      skuMask, brandMode, brandName, handlingTime,
      shippingTemplate, stockMin, stockMax, riskMode,
      copyAngle, payload.enabled === false || payload.enabled === 0 ? 0 : 1, now,
      id
    );
    return db.prepare('SELECT * FROM stores WHERE id = ?').get(id);
  }

  const count = db.prepare('SELECT COUNT(*) AS c FROM stores').get().c;
  const defaultMask = SKU_MASK_PRESETS[count % SKU_MASK_PRESETS.length];
  const skuMask = String(payload.sku_mask || defaultMask).trim();
  const token = generateStoreToken();

  const res = db.prepare(`
    INSERT INTO stores (
      store_name, folder_alias, merchant_name_hint, store_token, sku_mask,
      brand_mode, brand_name, handling_time, shipping_template,
      stock_min, stock_max, risk_mode, copy_angle, enabled, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `).run(
    storeName, folderAlias, merchantHint, token, skuMask,
    brandMode, brandName, handlingTime, shippingTemplate,
    stockMin, stockMax, riskMode, copyAngle, now, now
  );
  return db.prepare('SELECT * FROM stores WHERE id = ?').get(res.lastInsertRowid);
}

function deleteStore(db, id) {
  db.prepare('DELETE FROM stores WHERE id = ?').run(Number(id));
}

function importBarcodes(db, rawText) {
  const tokens = String(rawText || '')
    .split(/[\r\n,;\t\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);

  const valid = [];
  const invalid = [];
  for (const t of tokens) {
    if (/^\d{12}$/.test(t)) valid.push({ code: t, type: 'UPC' });
    else if (/^\d{13}$/.test(t)) valid.push({ code: t, type: 'EAN' });
    else invalid.push(t);
  }

  const now = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO barcode_pool (barcode, barcode_type, status, created_at)
    VALUES (?, ?, 'UNUSED', ?)
  `);

  let inserted = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const item of valid) {
      const r = stmt.run(item.code, item.type, now);
      if (r.changes > 0) inserted++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return {
    totalInput: tokens.length,
    inserted,
    duplicateSkipped: valid.length - inserted,
    invalidCount: invalid.length,
    invalidSample: invalid.slice(0, 10),
    stats: getBarcodeStats(db)
  };
}

function getBarcodeStats(db) {
  const row = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN status = 'UNUSED' THEN 1 ELSE 0 END) AS unused,
      SUM(CASE WHEN status = 'CLAIMED' THEN 1 ELSE 0 END) AS claimed
    FROM barcode_pool
  `).get();
  return {
    total: Number(row?.total || 0),
    unused: Number(row?.unused || 0),
    claimed: Number(row?.claimed || 0)
  };
}

/**
 * 幂等领用 UPC/EAN 条码：同一 (store_id, seller_sku) 重试时永远返回原绑定条码，绝不浪费码池
 */
function claimBarcodeForSku(db, storeId, sellerSku, styleNo = '') {
  const sid = Number(storeId);
  const sku = String(sellerSku || '').trim();
  if (!sid || !sku) throw new Error('领用条码必须提供 storeId 与 sellerSku');

  const existing = db.prepare(
    `SELECT barcode, barcode_type FROM barcode_pool WHERE claimed_store_id = ? AND claimed_seller_sku = ? LIMIT 1`
  ).get(sid, sku);
  if (existing) {
    return { barcode: existing.barcode, barcodeType: existing.barcode_type, reused: true };
  }

  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const again = db.prepare(
      `SELECT barcode, barcode_type FROM barcode_pool WHERE claimed_store_id = ? AND claimed_seller_sku = ? LIMIT 1`
    ).get(sid, sku);
    if (again) {
      db.exec('COMMIT');
      return { barcode: again.barcode, barcodeType: again.barcode_type, reused: true };
    }

    const free = db.prepare(
      `SELECT barcode, barcode_type FROM barcode_pool WHERE status = 'UNUSED' ORDER BY created_at ASC, barcode ASC LIMIT 1`
    ).get();
    if (!free) {
      db.exec('ROLLBACK');
      throw new Error('本地 UPC/EAN 条码池余量不足，请先补充导入条码');
    }

    db.prepare(`
      UPDATE barcode_pool
      SET status = 'CLAIMED', claimed_store_id = ?, claimed_seller_sku = ?, claimed_style_no = ?, claimed_at = ?
      WHERE barcode = ? AND status = 'UNUSED'
    `).run(sid, sku, String(styleNo || ''), now, free.barcode);

    db.exec('COMMIT');
    return { barcode: free.barcode, barcodeType: free.barcode_type, reused: false };
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }
}

function searchSkuMappings(db, query = '', storeId = 0, statusFilter = '', limit = 2000) {
  const q = String(query || '').trim();
  const sid = Number(storeId || 0);
  const st = String(statusFilter || '').trim().toUpperCase();
  const clauses = [];
  const params = [];

  if (sid) {
    clauses.push('m.store_id = ?');
    params.push(sid);
  }
  if (q) {
    const like = `%${q}%`;
    clauses.push('(m.seller_sku LIKE ? OR m.parent_sku LIKE ? OR m.style_no LIKE ? OR m.asin LIKE ?)');
    params.push(like, like, like, like);
  }
  if (st === 'SUCCESS') {
    clauses.push("t.status IN ('BUILT_WAITING_IMAGES', 'UPLOADING_IMAGES', 'COMPLETED')");
  } else if (st === 'COMPLETED') {
    clauses.push("t.status = 'COMPLETED'");
  }

  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const lim = Math.max(1, Number(limit || 2000));
  return db.prepare(`
    SELECT m.*,
      COALESCE(t.status, 'DRAFT') AS task_status,
      COALESCE(t.built_at, '') AS built_at,
      COALESCE(t.completed_at, '') AS completed_at
    FROM sku_mappings m
    LEFT JOIN store_tasks t ON t.id = m.task_id
    ${whereSql}
    ORDER BY m.task_id DESC, m.is_parent DESC, m.id ASC LIMIT ?
  `).all(...params, lim);
}

module.exports = {
  SKU_MASK_PRESETS,
  openDatabase,
  getMeta,
  setMeta,
  getSettings,
  saveSettings,
  maskSettingsForClient,
  generateHeterogeneousSku,
  generateStoreToken,
  listStores,
  upsertStore,
  deleteStore,
  importBarcodes,
  getBarcodeStats,
  claimBarcodeForSku,
  searchSkuMappings
};
