'use strict';

/**
 * 【开发者专用 · 严禁打包发给客户】
 * Ed25519 离线激活码签发工具
 *
 * 用法示例：
 *   1) 给客户机器码签发 365 天授权（最多 20 个店铺）：
 *      node tools-dev-only/license-signer.cjs --machine AMZ8-1A2B-3C4D-5E6F --days 365 --customer "内衣客户A" --max-stores 20
 *   2) 给开发者本机一键签发自测激活码并自动写入本地 data/license.key：
 *      node tools-dev-only/license-signer.cjs --self --days 365 --activate
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { getLocalMachineId, verifyLicenseToken } = require('../server/license-verify.cjs');

const PRIV_KEY_PATH = path.join(__dirname, '.license-private.pem');

function signLicensePayload({ machineId, customerName = 'VIP客户', days = 365, expireAt = '', maxStores = 50, privateKeyPem = '' }) {
  const pem = privateKeyPem || fs.readFileSync(PRIV_KEY_PATH, 'utf-8');
  const normMachine = String(machineId || '').trim().toUpperCase();
  if (!normMachine) {
    throw new Error('必须提供客户机器码 (--machine AMZ8-XXXX-XXXX-XXXX 或 --self)');
  }
  const now = Date.now();
  const expireAtMs = expireAt
    ? new Date(expireAt).getTime()
    : now + Math.max(1, Number(days) || 365) * 24 * 60 * 60 * 1000;

  if (!Number.isFinite(expireAtMs) || expireAtMs <= now) {
    throw new Error('无效的到期时间');
  }

  const payload = {
    v: 1,
    machineId: normMachine,
    customerName: String(customerName).trim(),
    maxStores: Math.max(1, Number(maxStores) || 50),
    issuedAtMs: now,
    expireAtMs,
    expireDate: new Date(expireAtMs).toISOString().slice(0, 10)
  };

  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto.sign(null, Buffer.from(`AMZLIC1.${payloadB64}`, 'utf-8'), pem);
  const sigB64 = sig.toString('base64url');
  const token = `AMZLIC1.${payloadB64}.${sigB64}`;

  // 立即用客户端公钥自检一次确保配对无误
  const check = verifyLicenseToken(token, { expectedMachineId: normMachine === 'ANY' ? 'AMZ8-0000-0000-0000' : normMachine, nowMs: now });
  if (!check.valid) {
    throw new Error(`签发后公钥自检失败: ${check.reason}`);
  }
  return { token, payload };
}

function parseCliArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--self') out.self = true;
    else if (a === '--activate') out.activate = true;
    else if (a === '--machine') out.machineId = argv[++i];
    else if (a === '--days') out.days = Number(argv[++i]);
    else if (a === '--expire') out.expireAt = argv[++i];
    else if (a === '--customer') out.customerName = argv[++i];
    else if (a === '--max-stores') out.maxStores = Number(argv[++i]);
  }
  return out;
}

if (require.main === module) {
  const args = parseCliArgs(process.argv.slice(2));
  const machineId = args.self ? getLocalMachineId() : args.machineId;
  if (!machineId) {
    console.log('本机机器码:', getLocalMachineId());
    console.log('用法: node tools-dev-only/license-signer.cjs --machine AMZ8-XXXX-XXXX-XXXX --days 365 --customer "客户名" --max-stores 20');
    console.log('自测: node tools-dev-only/license-signer.cjs --self --days 365 --activate');
    process.exit(1);
  }
  const { token, payload } = signLicensePayload({
    machineId,
    customerName: args.customerName || (args.self ? '开发者本机自测' : '定制客户'),
    days: args.days || 365,
    expireAt: args.expireAt || '',
    maxStores: args.maxStores || 50
  });

  console.log('====================================================');
  console.log('  授权客户  :', payload.customerName);
  console.log('  绑定机器码:', payload.machineId);
  console.log('  店铺上限  :', payload.maxStores);
  console.log('  到期日期  :', payload.expireDate);
  console.log('----------------------------------------------------');
  console.log('激活码（复制发给客户粘贴到软件激活框）：\n');
  console.log(token);
  console.log('\n====================================================');

  if (args.activate) {
    const dataDir = path.join(__dirname, '..', 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'license.key'), token, 'utf-8');
    console.log('[已自动写入本机 data/license.key]');
  }
}

module.exports = { signLicensePayload };
