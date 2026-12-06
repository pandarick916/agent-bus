// 离线许可证：Ed25519 签名 + 机器码 + 有效期。不需要联网。
// 注意：它只控制「功能是否解锁」，**不隐藏源码**——本地交付的 JS 永远是明文。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const LICENSE_VERSION = 1;

export function licensePath() {
  return process.env.AGENT_BUS_LICENSE || path.join(os.homedir(), '.agent-bus', 'license.key');
}

/** 机器指纹：主机名 + CPU 型号 + 用户名。换机器/换用户会变。 */
export function machineId() {
  const cpu = os.cpus()?.[0]?.model || 'unknown';
  const user = (() => { try { return os.userInfo().username; } catch { return 'unknown'; } })();
  const raw = `${os.hostname()}|${cpu}|${user}`.toLowerCase();
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
}

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const unb64u = (s) => Buffer.from(s, 'base64url');

export function encodeLicense(payload, privateKeyPem) {
  const body = b64u(JSON.stringify(payload));
  const sig = crypto.sign(null, Buffer.from(body), crypto.createPrivateKey(privateKeyPem));
  return `BUS${LICENSE_VERSION}.${body}.${b64u(sig)}`;
}

/**
 * @param {string} token
 * @param {string} publicKeyPem
 * @param {{now?:number, machine?:string}} opts
 * @returns {{ok:boolean, reason:string, payload?:object}}
 */
export function verifyLicense(token, publicKeyPem, opts = {}) {
  const now = opts.now ?? Date.now();
  const machine = opts.machine ?? machineId();
  if (!token || typeof token !== 'string') return { ok: false, reason: 'empty' };
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== `BUS${LICENSE_VERSION}`) return { ok: false, reason: 'format' };
  const [, body, sig] = parts;
  let payload;
  try { payload = JSON.parse(unb64u(body).toString('utf8')); } catch { return { ok: false, reason: 'payload' }; }
  let good = false;
  try {
    good = crypto.verify(null, Buffer.from(body), crypto.createPublicKey(publicKeyPem), unb64u(sig));
  } catch { good = false; }
  if (!good) return { ok: false, reason: 'signature', payload };
  if (payload.machine && payload.machine !== '*' && payload.machine !== machine) {
    return { ok: false, reason: 'machine', payload };
  }
  if (payload.exp && now > Date.parse(payload.exp)) return { ok: false, reason: 'expired', payload };
  return { ok: true, reason: 'ok', payload };
}

export function loadPublicKey(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

export function readLicenseToken() {
  try { return fs.readFileSync(licensePath(), 'utf8').trim(); } catch { return ''; }
}

/** 当前授权状态（不依赖 config；config 只决定是否启用）。 */
export function licenseStatus({ publicKeyPem, now = Date.now(), machine } = {}) {
  const token = readLicenseToken();
  if (!token) return { present: false, ok: false, reason: 'missing', machine: machine || machineId() };
  if (!publicKeyPem) return { present: true, ok: false, reason: 'no-public-key' };
  const r = verifyLicense(token, publicKeyPem, { now, machine });
  return { present: true, ...r };
}

/** 人类可读的一行水印。 */
export function watermark(status) {
  if (!status?.ok || !status.payload) return '';
  const to = status.payload.to || '授权用户';
  const exp = status.payload.exp ? new Date(status.payload.exp).toISOString().slice(0, 10) : '永久';
  return `授权给：${to}（至 ${exp}）`;
}
