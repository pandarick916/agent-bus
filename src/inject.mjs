// 受控注入：只替换 AGENT-BUS 标记之间的内容，绝不碰文件其余部分。
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite, ensureDir } from './store.mjs';

export const BLOCK_START = '<!-- AGENT-BUS:START -->';
export const BLOCK_END = '<!-- AGENT-BUS:END -->';

// SOUL.md / 身份文件是 WorkBuddy **每轮逐字注入**的通道，用独立标记避免和数据区块混在一起
export const CHANNEL_START = '<!-- AGENT-BUS:CHANNEL:START -->';
export const CHANNEL_END = '<!-- AGENT-BUS:CHANNEL:END -->';

export const CHANNEL_BODY = `## 跨 Agent 协作通道（自动生成）

与 DSH 共用 \`.agent-bus/\`：开工调 \`bus_brief\`（或读 BRIEF.md）；**宣布完成前必须调 \`bus_gate\`**，不通过不算完；查历史细节用 \`bus_search\`，别猜。`;

/** 生成通道正文：项目路径 + DSH 规约标题 + DSH 能力一句话（控制在 260 字符内）。 */
export function channelBody({ project, rules = [], capabilities = [] }) {
  const shown = String(project || '').replace(/\//g, '\\\\');
  const lines = [CHANNEL_BODY];
  const tail = [];
  if (rules.length) tail.push(`规约：${rules.join('；')}`);
  tail.push(`工作区 \`${shown}\``);
  if (capabilities.length) tail.push(`DSH 可代办：${capabilities.slice(0, 3).join(' · ')}`);
  lines.push(tail.join('　|　'));
  return lines.join('\n');
}

/** 给「每轮逐字注入」的身份文件加通道说明。返回是否新增/更新。 */
export function ensureChannel(file, body = CHANNEL_BODY) {
  if (!file || !fs.existsSync(file)) return { changed: false, skipped: 'missing' };
  return upsertBlock(file, body, { start: CHANNEL_START, end: CHANNEL_END });
}

export function makeBlock(body) {
  return `${BLOCK_START}\n${String(body).trim()}\n${BLOCK_END}`;
}

/** 有同名备份就不再重复备份。 */
export function backupOnce(file) {
  if (!fs.existsSync(file)) return null;
  const bak = `${file}.agent-bus.bak`;
  if (!fs.existsSync(bak)) {
    fs.copyFileSync(file, bak);
    return bak;
  }
  return bak;
}

/**
 * 把 block 写进 file：已有区块就替换，没有就追加到末尾。
 * @returns {{changed:boolean, created:boolean, file:string}}
 */
export function upsertBlock(file, body, { start = BLOCK_START, end = BLOCK_END } = {}) {
  const block = `${start}\n${String(body).trim()}\n${end}`;
  let text = '';
  let created = false;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    created = true;
  }
  const si = text.indexOf(start);
  const ei = text.indexOf(end);
  let next;
  if (si >= 0 && ei > si) {
    next = text.slice(0, si) + block + text.slice(ei + end.length);
  } else if (si >= 0) {
    // 只有 START 没有 END：从 START 起全部替换，避免残留半截
    next = text.slice(0, si) + block + '\n';
  } else {
    const sep = text.trim() ? '\n\n' : '';
    next = `${text}${text.endsWith('\n') || !text ? '' : '\n'}${sep}${block}\n`;
  }
  if (next === text) return { changed: false, created: false, file };
  if (!created) {
    // 乐观并发：写回前再确认文件没被别人改过，降低与 WorkBuddy 自身写入抢写的概率
    let now = '';
    try { now = fs.readFileSync(file, 'utf8'); } catch { now = ''; }
    if (now !== text) return { changed: false, created: false, file, skipped: 'concurrent-change' };
    backupOnce(file);
  }
  ensureDir(path.dirname(file));
  atomicWrite(file, next);
  return { changed: true, created, file };
}

export const AGENTS_HEADER = `# AGENTS

> 本文件由 \`agent-bus\` 维护跨 Agent 共享区。
> 你可以自由编辑本文件其余部分；只有 AGENT-BUS 标记之间的内容会被自动重写。

## 跨 Agent 协作约定

1. 开工前先读本文件底部的「共享痕迹」区块，再读 \`.agent-bus/BRIEF.md\`。
2. 查历史细节用 \`bus search "关键词"\`（本地检索，不联网、不花 token 除非命中）。
3. **宣布完成前必须跑 \`bus gate --claim "..." --file 产出 --cmd "验证命令"\`；不通过就不许说完成。**
4. 收工前把你的关键结论登记进事件库：\`node <repo>/agent-bus/bin/bus.mjs note "结论" --agent dsh\`。
5. 不要删除或重排 AGENT-BUS 区块；删了会在下次同步时被重新写回。
`;

export function ensureAgentsMd(projectDir) {
  const file = path.join(projectDir, 'AGENTS.md');
  if (fs.existsSync(file)) return { file, created: false };
  atomicWrite(file, AGENTS_HEADER);
  return { file, created: true };
}

export function ensureClaudeMd(projectDir) {
  // Windows 上软链接常常需要管理员权限，这里用带来源标记的副本
  const agents = path.join(projectDir, 'AGENTS.md');
  const claude = path.join(projectDir, 'CLAUDE.md');
  if (fs.existsSync(claude)) return { file: claude, created: false };
  if (!fs.existsSync(agents)) return { file: claude, created: false };
  const body = `<!-- GENERATED FROM AGENTS.md by agent-bus. 请改 AGENTS.md，勿手改本文件。 -->\n\n` +
    fs.readFileSync(agents, 'utf8');
  atomicWrite(claude, body);
  return { file: claude, created: true };
}

/** 判断两个文件的主体内容（去掉生成标记与协同区块）是否一致。 */
export function syncClaudeFromAgents(projectDir) {
  const agents = path.join(projectDir, 'AGENTS.md');
  const claude = path.join(projectDir, 'CLAUDE.md');
  if (!fs.existsSync(agents)) return { changed: false, reason: 'no-agents' };
  const src = fs.readFileSync(agents, 'utf8');
  const want = `<!-- GENERATED FROM AGENTS.md by agent-bus. 请改 AGENTS.md，勿手改本文件。 -->\n\n` + src;
  if (!fs.existsSync(claude)) {
    atomicWrite(claude, want);
    return { changed: true, reason: 'created' };
  }
  const cur = fs.readFileSync(claude, 'utf8');
  if (cur === want) return { changed: false, reason: 'same' };
  atomicWrite(claude, want);
  return { changed: true, reason: 'updated' };
}
