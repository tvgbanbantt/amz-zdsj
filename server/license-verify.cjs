'use strict';

/**
 * 客户端离线授权守卫（仅内嵌 Ed25519 公钥，绝对不含私钥）
 * 能力：
 * 1. 读取 Windows 硬件特征生成稳定 16 位分组机器码 (AMZ8-XXXX-XXXX-XXXX)，不依赖已弃用的 wmic；
 * 2. Ed25519 非对称签名离线验签 + 机器码强绑定 + 到期时间核验；
 * 3. 双落盘防系统时钟向后回拨保护（SQLite system_meta + 隐藏状态文件 HMAC 校验）。
 */
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execSync } = require('node:child_process');

const EMBEDDED_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAEczmZgBCeT9uNpFqy0jIxfHT0T+WCumAG+xkRVza34c=
-----END PUBLIC KEY-----`;

const CLOCK_TOLERANCE_MS = 5 * 60 * 1000; // 允许 5 分钟正常 NTP 微调，超过即判定人为回拨系统时间
let cachedMachineId = null;

function readWindowsRegistryMachineGuid() {
  if (process.platform !== 'win32') return '';
  try {
    const out = execSync('reg query "HKLM\\SOFTWARE\\Microsoft\\Cryptography" /v MachineGuid', {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000
    });
    const m = /MachineGuid\s+REG_SZ\s+([^\r\n\s]+)/i.exec(out);
    return m ? m[1].trim().toUpperCase() : '';
  } catch {
    return '';
  }
}

function getLocalMachineId() {
  if (cachedMachineId) return cachedMachineId;
  const regGuid = readWindowsRegistryMachineGuid();
  const cpuModel = (os.cpus()?.[0]?.model || process.env.PROCESSOR_IDENTIFIER || 'GENERIC_CPU').trim();
  const rawSeed = [
    'AMZ_AUTO_LISTER_V1',
    process.platform,
    os.arch(),
    regGuid || os.hostname()
  ].join('|') + '|' + cpuModel;

  const hex = crypto.createHash('sha256').update(rawSeed, 'utf-8').digest('hex').slice(0, 12).toUpperCase();
  cachedMachineId = `AMZ8-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}`;
  return cachedMachineId;
}

function verifyLicenseToken(tokenStr, opts = {}) {
  const raw = String(tokenStr || '').trim();
  if (!raw) {
    return { valid: false, code: 'NO_LICENSE', reason: '尚未输入软件授权激活码' };
  }
  const parts = raw.split('.');
  if (parts.length !== 3 || parts[0] !== 'AMZLIC1') {
    return { valid: false, code: 'MALFORMED_TOKEN', reason: '激活码格式无效，请检查是否复制完整' };
  }

  const [, payloadB64, sigB64] = parts;
  const pubPem = opts.publicKeyPem || EMBEDDED_PUBLIC_KEY_PEM;

  let sigValid = false;
  try {
    sigValid = crypto.verify(
      null,
      Buffer.from(`AMZLIC1.${payloadB64}`, 'utf-8'),
      pubPem,
      Buffer.from(sigB64, 'base64url')
    );
  } catch {
    sigValid = false;
  }
  if (!sigValid) {
    return { valid: false, code: 'BAD_SIGNATURE', reason: '激活码数字签名校验失败（伪造或已损坏）' };
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8'));
  } catch {
    return { valid: false, code: 'BAD_PAYLOAD', reason: '激活码载荷解析失败' };
  }

  const expectedMachine = String(opts.expectedMachineId || getLocalMachineId()).trim().toUpperCase();
  const licMachine = String(payload.machineId || '').trim().toUpperCase();
  if (licMachine !== 'ANY' && licMachine !== expectedMachine) {
    return {
      valid: false,
      code: 'MACHINE_MISMATCH',
      reason: `该激活码绑定的是其他电脑 (${licMachine})，无法在本机 (${expectedMachine}) 使用`,
      payload
    };
  }

  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  if (!Number.isFinite(payload.expireAtMs) || nowMs > payload.expireAtMs) {
    return {
      valid: false,
      code: 'EXPIRED',
      reason: `软件授权已于 ${payload.expireDate || new Date(payload.expireAtMs || 0).toISOString().slice(0, 10)} 到期，请联系开发者续期`,
      payload
    };
  }

  if (Number.isFinite(payload.issuedAtMs) && nowMs + CLOCK_TOLERANCE_MS < payload.issuedAtMs) {
    return {
      valid: false,
      code: 'CLOCK_BEFORE_ISSUE',
      reason: '检测到本机系统时间早于激活码签发时间，请恢复正确的 Windows 系统时间',
      payload
    };
  }

  const daysRemaining = Math.max(0, Math.ceil((payload.expireAtMs - nowMs) / (24 * 60 * 60 * 1000)));
  return {
    valid: true,
    code: 'OK',
    reason: '授权有效',
    daysRemaining,
    payload
  };
}

function clockHmac(epochMs, machineId) {
  return crypto
    .createHmac('sha256', `CLOCK_GUARD::${machineId}::AMZ_LISTER`)
    .update(String(epochMs))
    .digest('hex')
    .slice(0, 24);
}

function checkAndRecordClock({ getMeta, setMeta, guardFilePath, nowMs = Date.now(), machineId = getLocalMachineId() }) {
  let maxSeen = 0;

  // 1) 从 SQLite 读取历史最高时间戳
  try {
    const dbVal = Number(getMeta?.('max_seen_epoch_ms') || 0);
    if (Number.isFinite(dbVal) && dbVal > maxSeen) maxSeen = dbVal;
  } catch {}

  // 2) 从独立隐藏文件读取历史最高时间戳（防删库绕过）
  if (guardFilePath && fs.existsSync(guardFilePath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(guardFilePath, 'utf-8'));
      const ts = Number(raw.ts || 0);
      if (Number.isFinite(ts) && raw.sig === clockHmac(ts, machineId)) {
        if (ts > maxSeen) maxSeen = ts;
      } else {
        // 状态文件被人为篡改
        return {
          ok: false,
          code: 'CLOCK_GUARD_TAMPERED',
          reason: '检测到离线时间校验文件被篡改，授权已保护性锁定'
        };
      }
    } catch {}
  }

  if (maxSeen > 0 && nowMs + CLOCK_TOLERANCE_MS < maxSeen) {
    return {
      ok: false,
      code: 'CLOCK_ROLLBACK',
      reason: `检测到本机系统时间被向后回拨（当前时间早于历史运行记录 ${new Date(maxSeen).toISOString().slice(0, 16).replace('T', ' ')}），请恢复正确时间后重启`
    };
  }

  const nextMax = Math.max(maxSeen, nowMs);
  try {
    setMeta?.('max_seen_epoch_ms', String(nextMax));
  } catch {}
  if (guardFilePath) {
    try {
      fs.mkdirSync(path.dirname(guardFilePath), { recursive: true });
      fs.writeFileSync(
        guardFilePath,
        JSON.stringify({ ts: nextMax, sig: clockHmac(nextMax, machineId) }),
        'utf-8'
      );
    } catch {}
  }

  return { ok: true, maxSeenEpochMs: nextMax };
}

module.exports = {
  EMBEDDED_PUBLIC_KEY_PEM,
  getLocalMachineId,
  verifyLicenseToken,
  checkAndRecordClock
};
