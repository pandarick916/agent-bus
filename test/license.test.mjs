// 离线许可证：签发/校验/篡改/换机/过期/水印/激活文件。
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'license-test-'));
process.env.AGENT_BUS_LICENSE = path.join(tmp, 'license.key');

const {
  encodeLicense, verifyLicense, machineId, licenseStatus, watermark, licensePath,
} = await import('../src/license.mjs');

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const pub = publicKey.export({ type: 'spki', format: 'pem' });
const priv = privateKey.export({ type: 'pkcs8', format: 'pem' });
const DAY = 86400000;
const payload = (over = {}) => ({
  v: 1, kind: 'pro', to: '测试买家', machine: machineId(),
  iat: new Date().toISOString(), exp: new Date(Date.now() + 365 * DAY).toISOString(),
  features: ['multi-workspace'], ...over,
});

test('机器码：16 位十六进制，且稳定', () => {
  assert.match(machineId(), /^[0-9a-f]{16}$/);
  assert.equal(machineId(), machineId());
});

test('签发 → 校验通过', () => {
  const token = encodeLicense(payload(), priv);
  const r = verifyLicense(token, pub);
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.payload.to, '测试买家');
});

test('篡改内容 → 签名失败', () => {
  const token = encodeLicense(payload(), priv);
  const [ver, body, sig] = token.split('.');
  const forged = JSON.parse(Buffer.from(body, 'base64url').toString());
  forged.to = '白嫖用户';
  const forgedBody = Buffer.from(JSON.stringify(forged)).toString('base64url');
  const r = verifyLicense(`${ver}.${forgedBody}.${sig}`, pub);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'signature');
});

test('换机器 → machine 拒绝', () => {
  const token = encodeLicense(payload(), priv);
  const r = verifyLicense(token, pub, { machine: 'ffffffffffffffff' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'machine');
});

test('过期 → expired；不限机器 → 通过', () => {
  const old = encodeLicense(payload({ exp: new Date(Date.now() - DAY).toISOString() }), priv);
  assert.equal(verifyLicense(old, pub).reason, 'expired');
  const any = encodeLicense(payload({ machine: '*' }), priv);
  assert.equal(verifyLicense(any, pub, { machine: 'ffffffffffffffff' }).ok, true);
});

test('无证/坏格式 → 明确原因', () => {
  assert.equal(verifyLicense('', pub).reason, 'empty');
  assert.equal(verifyLicense('not-a-token', pub).reason, 'format');
  assert.equal(licenseStatus({ publicKeyPem: pub }).reason, 'missing');
});

test('激活文件：写入后可读，水印含买主与到期日', () => {
  const token = encodeLicense(payload(), priv);
  fs.mkdirSync(path.dirname(licensePath()), { recursive: true });
  fs.writeFileSync(licensePath(), token + '\n');
  const st = licenseStatus({ publicKeyPem: pub });
  assert.equal(st.ok, true, st.reason);
  const wm = watermark(st);
  assert.match(wm, /测试买家/);
  assert.match(wm, /\d{4}-\d{2}-\d{2}/);
});

test('公钥不对 → 签名失败（防止换公钥绕过）', () => {
  const other = crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });
  const token = encodeLicense(payload(), priv);
  const r = verifyLicense(token, other);
  assert.equal(r.ok, false);
});
