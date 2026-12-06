// 渲染 + 双向注入：DSH 读 AGENTS.md，WorkBuddy 读 ~/.workbuddy/MEMORY.md。
import fs from 'node:fs';
import path from 'node:path';
import { WB_HOME } from './paths.mjs';
import { atomicWrite, ensureDir, readEvents, readEventsRecent } from './store.mjs';
import { ensureAgentsMd, ensureClaudeMd, syncClaudeFromAgents, upsertBlock, ensureChannel, channelBody } from './inject.mjs';
import { renderDigest } from './brief.mjs';
import { linkedProjects, eventsDir } from './linked.mjs';
import { workbuddyInventory, dshInventory, catalogLines } from './inventory.mjs';
import { readRegistry, projectLabel } from './registry.mjs';
import { computeRelay, relayBlock } from './relay.mjs';
import { resolveRole } from './roles.mjs';
import { licenseStatus, watermark } from './license.mjs';
import { PUBLIC_KEY } from './license-public.mjs';

// 能力速览要扫 50+ 个技能文件，很贵：缓存 10 分钟，只在简报级刷新时才重算
let wbCatalogCache = { at: 0, lines: [] };
function workbuddyCatalogCached() {
  if (Date.now() - wbCatalogCache.at < 10 * 60 * 1000 && wbCatalogCache.lines.length) return wbCatalogCache.lines;
  const lines = catalogLines(workbuddyInventory(), { max: 3 });
  wbCatalogCache = { at: Date.now(), lines };
  return lines;
}

function projectsLine() {
  const list = readRegistry();
  if (list.length <= 1) return '';
  return `已接入工作区：${list.map(projectLabel).join('、')}（在别的工作区干活时，所有 \`bus_*\` 调用请传 \`project: "<该目录绝对路径>"\`）`;
}

export function workbuddyMemoryFile() {
  return path.join(WB_HOME, 'MEMORY.md');
}

/** WorkBuddy 里「每轮逐字注入」的身份文件（SOUL.md 等）。这是唯一有硬证据的常驻通道。 */
export function channelFiles() {
  const out = [];
  const rootSoul = path.join(WB_HOME, 'SOUL.md');
  if (fs.existsSync(rootSoul)) out.push(rootSoul);
  try {
    for (const d of fs.readdirSync(WB_HOME, { withFileTypes: true })) {
      if (!d.isDirectory() || !/^user-/.test(d.name)) continue;
      const f = path.join(WB_HOME, d.name, 'SOUL.md');
      if (fs.existsSync(f)) out.push(f);
    }
  } catch { /* ignore */ }
  return out;
}

/** WorkBuddy 有两处 MEMORY.md：根目录的与身份工作区的（user-*-personal）。优先写身份工作区那份。 */
export function workbuddyMemoryTargets() {
  const root = path.join(WB_HOME, 'MEMORY.md');
  let identities = [];
  try {
    identities = fs.readdirSync(WB_HOME, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^user-/.test(d.name))
      .map((d) => path.join(WB_HOME, d.name, 'MEMORY.md'))
      .filter((f) => fs.existsSync(f))
      .map((f) => ({ f, m: fs.statSync(f).mtimeMs }))
      .sort((a, b) => b.m - a.m);
  } catch { /* ignore */ }
  const primary = identities.length ? identities[0].f : root;
  const secondary = primary !== root && fs.existsSync(root) ? root : null;
  return { primary, secondary };
}

const POINTER = [
  '## 跨 Agent 协作通道（agent-bus，自动生成）',
  '',
  '本工作区与 DeepSeek Harness 共用痕迹库 `.agent-bus/`：开工先读 `.agent-bus/BRIEF.md` 或调用 MCP 工具 `bus_brief`，收工用 `bus_note` 登记结论。',
  '完整说明见 `agent-bus/README.md`。',
].join('\n');

export function fullBrief(project, events, cfg, now = Date.now(), linked = []) {
  const hours = cfg.windowHours || 48;
  const a = renderDigest({ events, viewer: 'dsh', project, now, hours, maxChars: 6000, maxItems: 60 });
  const b = renderDigest({ events, viewer: 'workbuddy', project, now, hours, maxChars: 6000, maxItems: 60 });
  return [
    `# 跨 Agent 痕迹简报`,
    ``,
    `> 项目：\`${project}\`  ·  生成时间：${new Date(now).toLocaleString('zh-CN')}`,
    ...(linked.length > 1 ? [`> 合并空间：${linked.map((p) => `\`${p}\``).join(' + ')}`] : []),
    `> 本文件由 \`agent-bus\` 生成，请勿手改；手写的结论请用 \`bus note\` 写进事件库。`,
    ``,
    `## 给 DSH 的：WorkBuddy 最近做了什么`,
    ``,
    a.body,
    ``,
    `## 给 WorkBuddy 的：DSH 最近做了什么`,
    ``,
    b.body,
    ``,
  ].join('\n');
}

/** 读一份 Markdown 的二级标题（当作它的「目录 / 纪律清单」）。 */
export function memoryHeadings(file, max = 5) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    return text
      .split('\n')
      .filter((l) => /^##\s+\S/.test(l))
      .map((l) => l.replace(/^##\s+/, '').trim())
      .filter((l) => !l.startsWith('共享痕迹') && !l.startsWith('跨 Agent 协作约定'))
      .slice(0, max);
  } catch { return []; }
}

export function peersMarkdown(peers) {  const wb = peers.workbuddy;
  const dsh = peers.dsh;
  const table = (rows) => rows.map((r) => `| ${r.name} | ${r.description || r.version || ''} |`).join('\n');
  return [
    '# 两侧能力清单（agent-bus 生成，勿手改）',
    '',
    `> 扫描时间：${wb.scannedAt}`,
    '',
    '## WorkBuddy 那边有什么',
    '',
    `- 版本：${wb.version || '未知'}`,
    `- 技能 ${wb.skills.length} 个`,
    `- 专家 ${wb.experts.length} 个：${wb.experts.map((e) => e.name).join('、') || '—'}`,
    `- 插件 ${wb.plugins.length} 个`,
    `- MCP 服务：${wb.mcpServers.map((m) => m.name + (m.disabled ? '(停用)' : '')).join('、') || '—'}`,
    `- 工作区：${wb.projects.slice(0, 12).join('、') || '—'}`,
    '',
    '### 技能明细',
    '',
    '| 技能 | 说明 |',
    '| --- | --- |',
    table(wb.skills),
    '',
    '### 长期纪律（MEMORY.md 目录）',
    '',
    ...wb.memory.map((m) => `- ${m}`),
    '',
    '## DSH 那边能做什么',
    '',
    `- 版本：${dsh.version || '未知'}（profile ${dsh.profile}）`,
    `- 组合：${dsh.bundles.join('、') || '—'}`,
    `- 插件：${dsh.plugins.map((p) => `${p.name}@${p.version}`).join('、') || '—'}`,
    `- 挂载的自定义配置项 ${dsh.mounted.length} 个`,
    '',
    '### 技能',
    '',
    '| 技能 | 说明 |',
    '| --- | --- |',
    table(dsh.skills),
    '',
    '### 擅长',
    '',
    ...dsh.strengths.map((s) => `- ${s}`),
    '',
    '### 工具面（节选）',
    '',
    ...dsh.tools.map((t) => `- ${t}`),
    '',
  ].join('\n');
}

// 入口文件写入节流：写一次 AGENTS.md，DSH 就会把整篇重新灌进上下文——别为一行新痕迹付这个钱
let lastEntryWrite = 0;

export function renderAll(project, cfg, now = Date.now(), opts = {}) {
  const busDir = path.join(project, cfg.busDir || '.agent-bus');
  ensureDir(busDir);
  // 一个工作区树只有一份记忆库：统一从根空间读
  const evDir = eventsDir(project);
  const events = readEventsRecent(evDir);
  const hours = cfg.windowHours || 48;
  const result = { brief: null, agentsMd: null, claudeMd: null, workbuddyMemory: null };
  const throttle = opts.entryMinIntervalMs || 0;
  if (throttle && now - lastEntryWrite < throttle) {
    result.throttled = true;
    return result;
  }

  if (opts.writeBrief !== false) {
    // 父子工作空间：子空间的 BRIEF 也要带上主空间的进展，否则换个子目录就“看不到今天的活”
    const linked = linkedProjects(project);
    let briefEvents = events;
    if (linked.length > 1) {
      briefEvents = [];
      for (const p of linked) {
        briefEvents = briefEvents.concat(readEvents(eventsDir(p)).map((e) => ({ ...e, __project: p })));
      }
      briefEvents.sort((a, b) => (b.ts || 0) - (a.ts || 0));
    }
    atomicWrite(path.join(busDir, 'BRIEF.md'), fullBrief(project, briefEvents, cfg, now, linked));
    // 能力清单跟着简报一起刷新（它的成本是扫一两百个小文件，不必每次事件都做）
    const peers = { workbuddy: workbuddyInventory(), dsh: dshInventory() };
    atomicWrite(path.join(busDir, 'peers.json'), JSON.stringify(peers, null, 2) + '\n');
    atomicWrite(path.join(busDir, 'PEERS.md'), peersMarkdown(peers));
  }

  const inject = cfg.inject || {};
  if (inject.agentsMd !== false) {
    ensureAgentsMd(project);
    const digest = renderDigest({
      events, viewer: 'dsh', project, now, hours, maxChars: 420, maxItems: 6, stamp: false, noTools: true, includeRelay: false,
    });
    // 记忆互通：把对方长期纪律的目录也递过来，DSH 才知道「有哪些规矩不能用」
    const wbPrimary = workbuddyMemoryTargets().primary;
    const rules = memoryHeadings(wbPrimary, 3);
    const ruleLines = rules.length
      ? ['', `**WorkBuddy 的纪律（全文 \`${wbPrimary}\`）**`, ...rules.map((r) => `- ${r}`)]
      : [];
    const wbCatalog = workbuddyCatalogCached();
    const catalogBlock = wbCatalog.length
      ? ['', '**对方能力（清单 `.agent-bus/PEERS.md`）**', ...wbCatalog]
      : [];
    const inv = dshInventory();
    const staleBlock = inv.stale
      ? ['', '> ⚠️ **DSH 能力快照已过期**（检测到安装或配置变化）。请让 DSH 重新导出 `agent-bus/data/dsh-capabilities.json`，否则 WorkBuddy 对 DSH 的认知停留在旧版本。']
      : [];
    const relay = computeRelay(events, { now });
    const relayMd = relayBlock(relay, { heading: '接力条（停在哪 / 下一步 / 卡在哪）' });
    const lic = licenseStatus({ publicKeyPem: PUBLIC_KEY });
    const licLine = lic.ok && cfg?.license?.watermark !== false ? `> ${watermark(lic)}` : '';
    const role = resolveRole('dsh', cfg);
    const roleLines = ['', `**你的岗位：${role.title}**`, ...role.lines.map((l) => `- ${l}`)];
    const body = [
      '## 共享痕迹（WorkBuddy 那一侧留下的，自动生成，勿手改）',
      '',
      relayMd,
      '',
      ...(licLine ? [licLine, ''] : []),
      '---',
      '',
      digest.body,
      ...roleLines,
      ...ruleLines,
      ...catalogBlock,
      ...staleBlock,
      '',
      `> 完整简报：\`.agent-bus/BRIEF.md\` · 事件库：\`.agent-bus/events.ndjson\` · 收工登记：\`bus note "..."\``,
    ].join('\n');
    result.agentsMd = upsertBlock(path.join(project, 'AGENTS.md'), body);
  }
  if (inject.claudeMd !== false) result.claudeMd = syncClaudeFromAgents(project);
  if (inject.workbuddyMemory !== false && !opts.skipWorkbuddy && fs.existsSync(WB_HOME)) {
    // WorkBuddy 每次对话都会注入 MEMORY.md，这里必须比 AGENTS.md 更克制
    const relayBody = computeRelay(events, { now });
    const wbRole = resolveRole('workbuddy', cfg);
    const digest = renderDigest({
      events, viewer: 'workbuddy', project, now, hours, maxChars: 420, maxItems: 6, stamp: false, noTools: true, includeRelay: false,
    });
    const dshRules = memoryHeadings(path.join(project, 'AGENTS.md'), 2);
    const ruleLines = dshRules.length
      ? ['', '**DSH 的工程规约**', ...dshRules.map((r) => `- ${r}`)]
      : [];
    const body = [
      '## 共享痕迹（DSH 那一侧留下的，自动生成，勿手改）',
      '',
      '🔴 交差前先 `bus_gate`（不通过不算完）；查历史细节用 `bus_search`，别猜。',
      ...(projectsLine() ? ['', projectsLine()] : []),
      '',
      `**接力条**：${relayBody.stoppedAt}｜卡在：${relayBody.blocked}`,
      '',
      digest.body,
      ...ruleLines,
      '',
      `**你的岗位：${wbRole.title}**`,
      ...wbRole.lines.map((l) => `- ${l}`),
      '',
      `> 工作空间：\`${project}\`。完整简报见 \`.agent-bus/BRIEF.md\`。`,
    ].join('\n');
    const { primary, secondary } = workbuddyMemoryTargets();
    result.workbuddyMemory = upsertBlock(primary, body);
    // 另一份只放指针，避免两份大区块重复占上下文
    if (secondary) result.workbuddyMemoryAlt = upsertBlock(secondary, POINTER);
    lastEntryWrite = now;

    // 真正保证「每轮都读得到」的通道：SOUL.md 等身份文件是逐字注入的
    result.channel = [];
    const channelRules = memoryHeadings(path.join(project, 'AGENTS.md'), 3);
    const dshInv = dshInventory();
    const caps = [
      ...dshInv.strengths.slice(0, 2).map((s) => s.split('：')[0]),
      dshInv.skills.length ? `技能 ${dshInv.skills.map((s) => s.name).join('/')}` : '',
      '细项看 `bus_peer`',
    ].filter(Boolean);
    for (const f of channelFiles()) {
      const r = ensureChannel(f, channelBody({ project, rules: channelRules, capabilities: caps }));
      if (r.changed || r.skipped !== 'missing') result.channel.push({ file: f, ...r });
    }
  }
  return result;
}

/** 记忆目录：只做索引与指针，不搬运全文，避免把两侧记忆撑爆。 */
export function memoryIndex(project) {
  const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
  const headings = (text) => text
    .split('\n')
    .filter((l) => /^##\s+\S/.test(l))
    .map((l) => l.replace(/^##\s+/, '').trim())
    .slice(0, 40);

  const wbFile = workbuddyMemoryTargets().primary;
  const wbMemory = read(wbFile);
  const agents = read(path.join(project, 'AGENTS.md'));
  return {
    project,
    workbuddy: { file: wbFile, headings: headings(wbMemory) },
    dsh: { file: path.join(project, 'AGENTS.md'), headings: headings(agents) },
  };
}
