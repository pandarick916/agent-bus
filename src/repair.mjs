// 自愈：WorkBuddy 会在自己的 UI 里覆写 mcp.json，可能把 agent-bus 这条冲掉。
// 这里定期核对「注册项是否还在、参数是否还指向本项目」，不对就补回去（保留其它 server）。
import fs from 'node:fs';
import path from 'node:path';
import { WB_HOME } from './paths.mjs';
import { atomicWrite } from './store.mjs';
import { ensureApproval } from './trust.mjs';

export function mcpFilePath() {
  return path.join(WB_HOME, 'mcp.json');
}

export function skillFilePath() {
  return path.join(WB_HOME, 'skills', 'agent-bus', 'SKILL.md');
}

/** 我们期望的注册项。 */
export function expectedEntry(project, busCli) {
  return {
    command: process.execPath,
    args: [busCli, 'mcp', '--project', project],
    env: {},
  };
}

function sameEntry(a, b) {
  if (!a || !b) return false;
  if (a.command !== b.command) return false;
  const aa = Array.isArray(a.args) ? a.args : [];
  const bb = Array.isArray(b.args) ? b.args : [];
  if (aa.length !== bb.length) return false;
  return aa.every((v, i) => v === bb[i]);
}

/** 当前 mcp.json 里 agent-bus 指向哪个项目（没有则 null）。 */
export function currentMcpProject() {
  try {
    const j = JSON.parse(fs.readFileSync(mcpFilePath(), 'utf8'));
    const a = j.mcpServers?.['agent-bus']?.args;
    if (!Array.isArray(a)) return null;
    const i = a.indexOf('--project');
    return i >= 0 ? a[i + 1] : null;
  } catch { return null; }
}

/**
 * 确保 mcp.json 里有正确指向本项目的 agent-bus。
 * @param {{repair?:boolean, adoptOnlySelf?:boolean}} opts
 *   repair=false：只检查不写；
 *   adoptOnlySelf=true：若注册已指向**别的项目**，不抢（返回 action:'foreign'）。
 */
export function ensureMcp(project, busCli, { repair = true, adoptOnlySelf = false } = {}) {
  const file = mcpFilePath();
  const want = expectedEntry(project, busCli);

  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { raw = ''; }

  let json;
  try { json = raw ? JSON.parse(raw) : { mcpServers: {} }; } catch {
    return { ok: false, action: 'skipped', reason: 'mcp.json 解析失败，不敢覆盖' };
  }
  json.mcpServers = json.mcpServers || {};

  const cur = json.mcpServers['agent-bus'];
  if (cur && adoptOnlySelf) {
    const args = Array.isArray(cur.args) ? cur.args : [];
    const idx = args.indexOf('--project');
    const target = idx >= 0 ? args[idx + 1] : '';
    if (target && path.resolve(target).toLowerCase() !== path.resolve(project).toLowerCase()) {
      // 已经有别的项目在管全局注册：本项目的守护不要抢
      return { ok: true, action: 'foreign', reason: `注册由 ${target} 管理`, approval: { ok: true, action: 'foreign' } };
    }
  }
  if (sameEntry(cur, want)) {
    if (!repair) return { ok: true, action: 'ok', approval: { ok: true, action: 'present' } };
    // 条目对，还要保证它被「信任」过，否则 WorkBuddy 不会加载
    const ap = ensureApproval('agent-bus', want);
    return { ok: true, action: 'ok', approval: ap };
  }
  if (!repair) {
    const args = Array.isArray(cur?.args) ? cur.args : [];
    const idx = args.indexOf('--project');
    return {
      ok: false,
      action: 'mismatch',
      reason: cur ? `注册指向 ${idx >= 0 ? args[idx + 1] : '其它项目'}` : '没有注册',
      approval: { ok: false, action: 'unknown' },
    };
  }

  const next = { ...json, mcpServers: { ...json.mcpServers, 'agent-bus': want } };
  const nextText = JSON.stringify(next, null, 2) + '\n';

  // 乐观并发：写回前再确认一次原始内容没被别人改
  let now = '';
  try { now = fs.readFileSync(file, 'utf8'); } catch { now = ''; }
  if (now !== raw) return { ok: false, action: 'skipped', reason: 'mcp.json 正在被改写，下一轮再试' };

  try {
    if (raw && !fs.existsSync(`${file}.agent-bus.bak`)) fs.copyFileSync(file, `${file}.agent-bus.bak`);
    atomicWrite(file, nextText);
    const ap = ensureApproval('agent-bus', want);
    return { ok: true, action: cur ? 'restored' : 'created', approval: ap };
  } catch (err) {
    return { ok: false, action: 'skipped', reason: `写入失败：${err?.message || err}` };
  }
}

/** 技能文件丢了就补回来（内容由 connect 生成，这里只判断存在性并报警）。 */
export function ensureSkill() {
  const file = skillFilePath();
  return fs.existsSync(file) ? { ok: true, action: 'ok' } : { ok: false, action: 'missing', file };
}
