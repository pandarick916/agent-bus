// 复刻 WorkBuddy 的 MCP 信任算法，自动替「自定义连接器」点信任。
// 依据 app.asar 里的实现：
//   trustMaterial(stdio) = [command, args(排序).join(','), env键(排序).join(','), ...(cwd)].join('|')
//   approvalKey = sha256(trustMaterial) + '::' + serverName
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { WB_HOME } from './paths.mjs';
import { atomicWrite } from './store.mjs';

export function approvalsPath() {
  return path.join(WB_HOME, 'mcp-approvals.json');
}

export function trustMaterial(cfg) {
  const isStdio = cfg.kind === 'stdio' || (!cfg.url && (cfg.command || cfg.args));
  if (!isStdio) {
    try { return new URL(cfg.url).origin; } catch { return String(cfg.url || ''); }
  }
  const args = (cfg.args ?? []).map(String).sort().join(',');
  const envKeys = Object.keys(cfg.env ?? {}).sort().join(',');
  return [cfg.command, args, envKeys, ...(cfg.cwd ? [cfg.cwd] : [])].join('|');
}

export function approvalKeyFor(serverName, cfg) {
  const hash = createHash('sha256').update(trustMaterial(cfg)).digest('hex');
  return `${hash}::${serverName}`;
}

/**
 * 确保某个 MCP server 的信任条目存在。
 * @returns {{ok:boolean, action:'present'|'added'|'skipped', key?:string, reason?:string}}
 */
export function ensureApproval(serverName, cfg) {
  const file = approvalsPath();
  const key = approvalKeyFor(serverName, cfg);

  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { raw = ''; }
  let json = {};
  try { json = raw ? JSON.parse(raw) : {}; } catch {
    return { ok: false, action: 'skipped', key, reason: 'mcp-approvals.json 解析失败，不敢覆盖' };
  }
  if (json[key]) return { ok: true, action: 'present', key };

  json[key] = Date.now();
  // 写前再确认一次，避免和 WorkBuddy 抢写
  let now = '';
  try { now = fs.readFileSync(file, 'utf8'); } catch { now = ''; }
  if (now !== raw) return { ok: false, action: 'skipped', key, reason: 'mcp-approvals.json 正在被改写，下一轮再试' };

  try {
    if (raw && !fs.existsSync(`${file}.agent-bus.bak`)) fs.copyFileSync(file, `${file}.agent-bus.bak`);
    atomicWrite(file, JSON.stringify(json, null, 2) + '\n');
    return { ok: true, action: 'added', key };
  } catch (err) {
    return { ok: false, action: 'skipped', key, reason: `写入失败：${err?.message || err}` };
  }
}

export function isApproved(serverName, cfg) {
  try {
    const json = JSON.parse(fs.readFileSync(approvalsPath(), 'utf8'));
    return !!json[approvalKeyFor(serverName, cfg)];
  } catch { return false; }
}
