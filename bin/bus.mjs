#!/usr/bin/env node
// agent-bus 命令行入口。
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  ensureDir, loadConfig, saveConfig, loadState, saveState, readEvents, noteEvent, appendEvents, pruneBackups,
  countEvents, readEventsRecent, readEventsIndexed, VALUABLE_KIND_CODES, countIndexedKind,
} from '../src/store.mjs';
import { capture, resetCursors } from '../src/capture.mjs';
import { linkedProjects, eventsDir, rootProject } from '../src/linked.mjs';
import { renderAll, memoryIndex, workbuddyMemoryTargets, channelFiles } from '../src/render.mjs';
import { ensureAgentsMd, ensureClaudeMd } from '../src/inject.mjs';
import { startWatch, readPid, isAlive } from '../src/watcher.mjs';
import { renderDigest } from '../src/brief.mjs';
import { startMcp } from '../src/mcp.mjs';
import { searchEvents, getEvent } from '../src/search.mjs';
import { sessionCards, formatCard, pendingCardEvents } from '../src/sessions.mjs';
import { runGate } from '../src/gate.mjs';
import { redact, scanSecrets } from '../src/redact.mjs';
import { recordUsage, usageStats, readUsageRecent } from '../src/usage.mjs';
import { buildVectors, loadVectors, estimateCost, rerank } from '../src/embed.mjs';
import { ensureMcp } from '../src/repair.mjs';
import { ensureAll, skillsState, expertState } from '../src/workbuddy.mjs';
import { registerProject, readRegistry, projectLabel } from '../src/registry.mjs';
import { atomicWrite, CONFIG_SCHEMA } from '../src/store.mjs';
import { workbuddyInventory, dshInventory, catalogLines, dshFingerprint, dshFingerprintInputs, readSnapshot, snapshotPath } from '../src/inventory.mjs';
import { cmdVerify, cmdAutostart } from '../src/verify.mjs';
import { DSH_HOME, WB_HOME, findDshSessions, findWorkbuddySessions } from '../src/paths.mjs';
import { computeRelay, setRelay, relayText } from '../src/relay.mjs';
import {
  machineId, licensePath, encodeLicense, licenseStatus, watermark,
} from '../src/license.mjs';
import { PUBLIC_KEY } from '../src/license-public.mjs';
import { newHandoff, listHandoffs, closeHandoff } from '../src/handoff.mjs';
import { parseManifest, verifyManifest, countGlob } from '../src/manifest.mjs';

const CLI = fileURLToPath(import.meta.url);
const DAY = 86400000;

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      const val = next !== undefined && !next.startsWith('--') ? (i++, next) : true;
      if (key in out) out[key] = [].concat(out[key], val);
      else out[key] = val;
    } else {
      out._.push(a);
    }
  }
  return out;
}

function defaultConfig(project) {
  return {
    version: 1,
    project,
    busDir: '.agent-bus',
    windowHours: 48,
    digestChars: 1400,
    restartDaily: true,
    restartHour: 4,
    restartAfterHours: 12,
    maxRssMb: 384,
    inject: { agentsMd: true, claudeMd: true, workbuddyMemory: true },
  };
}

function projectOf(args) {
  return path.resolve(args.project || process.cwd());
}

function busDirOf(project) {
  return path.join(project, loadConfig(project)?.busDir || '.agent-bus');
}

function startDaemon(project, intervalMs = 15000) {
  const busDir = busDirOf(project);
  const evDir = eventsDir(project);
  ensureDir(busDir);
  const pid = readPid(busDir);
  if (pid && isAlive(pid)) return { started: false, pid };
  // 锁文件里的 pid 也算（pid 文件可能还没落盘）
  try {
    const owner = Number(fs.readFileSync(path.join(busDir, 'watch.lock'), 'utf8').trim());
    if (owner && isAlive(owner)) return { started: false, pid: owner };
  } catch { /* 没锁就继续 */ }
  const child = spawn(
    process.execPath,
    [CLI, 'watch', '--project', project, '--interval', String(intervalMs), '--quiet'],
    { detached: true, stdio: 'ignore', windowsHide: true, cwd: project },
  );
  child.unref();
  return { started: true, pid: child.pid };
}

function stopDaemon(project) {
  const busDir = busDirOf(project);
  const evDir = eventsDir(project);
  const pid = readPid(busDir);
  if (!pid || !isAlive(pid)) return { stopped: false };
  try { process.kill(pid); } catch { /* ignore */ }
  try { fs.unlinkSync(path.join(busDir, 'watch.pid')); } catch { /* ignore */ }
  return { stopped: true, pid };
}

function cmdInit(args) {
  const project = projectOf(args);
  const days = args.all ? 0 : Number(args.days || 14);
  const busDir = path.join(project, '.agent-bus');
  ensureDir(busDir);
  const evDir = eventsDir(project);

  const cfg = { ...defaultConfig(project), ...(loadConfig(project) || {}) };
  cfg.project = project;
  if (args['no-wb']) cfg.inject = { ...(cfg.inject || {}), workbuddyMemory: false };
  saveConfig(project, cfg);
  registerProject(project);

  const agents = ensureAgentsMd(project);
  if (cfg.inject?.claudeMd !== false) ensureClaudeMd(project);

  const state = loadState(busDir);
  if (args.all) resetCursors(state);
  const sinceTs = days > 0 ? Date.now() - days * DAY : 0;
  const r = capture(project, state, evDir, { sinceTs });
  if (r.changed || r.captured) saveState(busDir, state);

  const out = renderAll(project, cfg);
  try { writeSyncCmd(project); } catch { /* 便利脚本写失败不影响初始化 */ }

  let daemon = { started: false };
  if (!args['no-daemon']) daemon = startDaemon(project, Number(args.interval || 15000));

  console.log(`\n✅ agent-bus 已就绪：${project}`);
  console.log(`   事件库      ${path.join(busDir, 'events.ndjson')}`);
  console.log(`   导入事件    ${r.captured} 条（回看 ${days || '全部'} 天）`);
  console.log(`   AGENTS.md   ${agents.created ? '已创建' : '已存在'}${out.agentsMd?.changed ? ' · 已写入共享痕迹区块' : ''}`);
  console.log(`   CLAUDE.md   ${out.claudeMd?.changed ? '已同步副本' : '未变化'}`);
  console.log(`   WorkBuddy   ${out.workbuddyMemory?.changed ? 'MEMORY.md 已写入共享痕迹区块' : 'MEMORY.md 未变化'}`);
  console.log(`   后台同步    ${daemon.started ? `已启动 (pid ${daemon.pid})` : daemon.pid ? `已在运行 (pid ${daemon.pid})` : '未启动'}`);
  console.log(`\n下一步：\n  node ${CLI} brief            看两侧最近痕迹\n  node ${CLI} status           看状态\n  node ${CLI} note "结论"       登记一条结论\n`);
}

function writeSyncCmd(project) {
  const file = path.join(project, '.agent-bus', '同步一次.cmd');
  const fallback = '%USERPROFILE%\\.agent-bus\\bin\\bus.mjs';
  const body = [
    '@echo off',
    'chcp 65001 >nul',
    'cd /d "%~dp0.."',
    `set "BUS=${CLI}"`,
    `if not exist "%BUS%" set "BUS=${fallback}"`,
    'if not exist "%BUS%" (',
    '  echo 找不到 agent-bus 运行时，请重新运行安装包里的 安装.cmd 后再试。',
    '  pause >nul',
    '  exit /b 1',
    ')',
    'node "%BUS%" capture',
    'node "%BUS%" brief',
    'echo.',
    'echo 已同步，按任意键关闭。',
    'pause >nul',
    '',
  ].join('\r\n');
  fs.writeFileSync(file, body, 'utf8');
}

function cmdLinkRoot(args) {
  const project = projectOf(args);
  const root = rootProject(project);
  const localDir = path.join(project, '.agent-bus');
  const rootDir = path.join(root, '.agent-bus');
  if (root.toLowerCase() === path.resolve(project).toLowerCase()) {
    console.log('当前已是根空间，无需迁移：' + root);
    return;
  }
  const localEvents = readEvents(localDir);
  const rootEvents = readEvents(rootDir);
  const have = new Set(rootEvents.map((e) => e.id));
  const add = localEvents.filter((e) => !have.has(e.id));
  console.log('根空间：' + root);
  console.log('子空间：' + project);
  console.log('子空间事件 ' + localEvents.length + ' 条，其中未并入 ' + add.length + ' 条');
  if (!add.length) return;
  const evFile = path.join(rootDir, 'events.ndjson');
  if (fs.existsSync(evFile)) {
    const bak = evFile + '.bak_' + new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    fs.copyFileSync(evFile, bak);
    console.log('已备份根库：' + bak);
  }
  appendEvents(rootDir, add);
  const after = readEvents(rootDir).length;
  console.log('合并完成：根库 ' + rootEvents.length + ' -> ' + after + ' 条（+ ' + add.length + '）');
}

function cmdCapture(args) {
  const project = projectOf(args);
  const busDir = busDirOf(project);
  const evDir = eventsDir(project);
  const cfg = loadConfig(project);
  if (!cfg) { console.error('未初始化：先运行 bus init'); process.exit(1); }
  const state = loadState(busDir);
  if (args.all) resetCursors(state);
  const r = capture(project, state, evDir, {});
  if (r.changed || r.captured) saveState(busDir, state);
  const out = renderAll(project, cfg);
  console.log(JSON.stringify({ captured: r.captured, injected: out }, null, 2));
}

function cmdBrief(args) {
  const project = projectOf(args);
  const cfg = loadConfig(project) || defaultConfig(project);
  // 父子工作空间：默认把上级（主空间）的事件也并进来，--no-link 可关闭
  const linked = args['no-link'] ? [project] : linkedProjects(project);
  let events = [];
  const viewer = args.agent || args.viewer || 'both';
  const hours = Number(args.hours || cfg.windowHours || 48);
  const nowTs = Date.now();
  const HOUR = 3600000;
  const sinceWin = nowTs - hours * HOUR;
  const since7d = nowTs - 7 * 24 * HOUR;
  const since30d = nowTs - 30 * 24 * HOUR;
  // 按索引取：窗口内全部 + 7 天内的结论类 + 30 天内的 trap
  const pick = (ts, kind, agent, trap) => (ts >= sinceWin)
    || (ts >= since7d && VALUABLE_KIND_CODES.has(kind))
    || (ts >= since30d && trap === 1);
  for (const p of linked) {
    const dir = busDirOf(p);
    const part = readEventsIndexed(dir, pick).map((e) => ({ ...e, __project: p }));
    events = events.concat(part);
  }
  events.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  const d = renderDigest({
    events, viewer, project, hours,
    maxChars: Number(args.chars || 3000),
    maxItems: Number(args.items || 24),
  });
  console.log(d.body);
  console.log('');
  console.log(`—— ${d.count} 条记录 · 窗口 ${hours}h · 读者 ${viewer}${linked.length > 1 ? ` · 合并 ${linked.length} 个空间` : ''}`);
}

function cmdRender(args) {
  const project = projectOf(args);
  const cfg = loadConfig(project) || defaultConfig(project);
  const out = renderAll(project, cfg);
  console.log(JSON.stringify(out, null, 2));
}

function cmdWatch(args) {
  const project = projectOf(args);
  startWatch({
    project,
    intervalMs: args.interval ? Number(args.interval) : undefined,
    quiet: !!args.quiet,
    once: !!args.once,
  });
  if (!args.once) console.log('agent-bus 守护已启动（文件事件驱动 + 60s 兜底巡检，Ctrl+C 停止）');
}

function cmdPeer(args) {
  const project = projectOf(args);
  const inv = args.who === 'workbuddy' ? workbuddyInventory() : dshInventory();
  if (args.json) { console.log(JSON.stringify(inv, null, 2)); return; }
  const lines = catalogLines(inv, { max: 40 });
  console.log(`# ${inv.agent} 能力概览\n`);
  console.log(lines.join('\n'));
  const detail = inv.agent === 'dsh'
    ? inv.skills.map((s) => `- ${s.name}：${s.description}`)
    : inv.skills.slice(0, 40).map((s) => `- ${s.name}：${s.description}`);
  if (detail.length) { console.log('\n## 技能'); console.log(detail.join('\n')); }
  if (inv.experts?.length) { console.log('\n## 专家'); console.log(inv.experts.map((e) => `- ${e.name} (${e.version || '—'})`).join('\n')); }
  console.log(`\n完整清单：${path.join(project, '.agent-bus', 'PEERS.md')}`);
}

function cmdNote(args) {
  const project = projectOf(args);
  const text = args._.slice(1).join(' ') || args.text;
  if (!text) { console.error('用法: bus note "一句话结论" [--agent dsh|workbuddy] [--trap]'); process.exit(1); }
  const ev = noteEvent(project, text, args.agent || 'dsh', args.trap ? { trap: true } : {});
  renderAll(project, loadConfig(project) || defaultConfig(project));
  console.log(`已登记 ${ev.id}`);
}

function relayEvent(project, relay, agent) {
  const ts = Date.now();
  return {
    id: `relay:${ts}:${Math.random().toString(36).slice(2, 7)}`,
    ts,
    agent,
    kind: 'relay',
    text: `接力条：${relay.next || '—'}${relay.blocked && relay.blocked !== '无' ? `（卡在：${relay.blocked}）` : ''}`,
    relay,
  };
}

function cmdRelay(args) {
  const project = projectOf(args);
  const busDir = busDirOf(project);
  const evDir = eventsDir(project);
  const events = readEvents(evDir);
  const patch = {};
  if (typeof args.stopped === 'string') patch.stoppedAt = args.stopped;
  if (typeof args.next === 'string') patch.next = args.next;
  if (typeof args.blocked === 'string') patch.blocked = args.blocked;

  if (Object.keys(patch).length) {
    const agent = args.agent || 'dsh';
    const { relay } = setRelay(events, patch, agent);
    appendEvents(evDir, [relayEvent(project, relay, agent)]);
    renderAll(project, loadConfig(project) || defaultConfig(project));
    if (!args.json) console.log(`✅ 接力条已更新（${agent}）`);
  }

  const relay = computeRelay(readEvents(evDir), {});
  if (args.json) { console.log(JSON.stringify(relay, null, 2)); return; }
  console.log(relayText(relay));
  console.log(`（来源：${relay.source === 'manual' ? '人工设置' : '自动推断'}）`);
}

function cmdHandoff(args) {
  const project = projectOf(args);
  const busDir = busDirOf(project);
  const evDir = eventsDir(project);
  const sub = args._[1] || 'list';

  if (sub === 'new') {
    const title = args.title || args._.slice(2).join(' ');
    if (!title) { console.error('用法: bus handoff new --title "交接标题" [--file 产出]... [--next "下一步"]'); process.exit(1); }
    const files = [].concat(args.file || []).filter((x) => typeof x === 'string');
    const h = newHandoff(project, busDir, {
      title, agent: args.agent || 'dsh', next: args.next || '', blocked: args.blocked || '', files, note: args.note || '',
    });
    appendEvents(evDir, [{
      id: `handoff:${h.id}`, ts: Date.now(), agent: args.agent || 'dsh', kind: 'handoff',
      text: `交接包 ${h.id}：${h.manifest.title}（${h.manifest.items.length} 项待接）`, files,
    }]);
    renderAll(project, loadConfig(project) || defaultConfig(project));
    console.log(`📦 交接包已创建\n  交接号：${h.id}\n  目录：${h.dir}\n  清单：${h.manifest.items.length} 项`);
    return;
  }

  if (sub === 'close') {
    const id = args.id || args._[2];
    if (!id) { console.error('用法: bus handoff close <交接号> --result "结果"'); process.exit(1); }
    const r = closeHandoff(busDir, id, { result: args.result || '', agent: args.agent || 'dsh' });
    if (!r.ok) { console.error(`❌ ${r.reason}`); process.exit(1); }
    console.log(`✅ 已关闭 ${r.id}\n  结果：${r.dir}\\RESULT.md`);
    return;
  }

  const list = listHandoffs(busDir);
  if (args.json) { console.log(JSON.stringify(list, null, 2)); return; }
  if (!list.length) { console.log('还没有交接包。用 `bus handoff new --title "..."` 创建。'); return; }
  console.log('交接包：');
  for (const h of list) {
    const mark = h.status === 'open' ? '🟡' : '✅';
    console.log(`  ${mark} ${h.id}  ${h.title}（${h.items} 项，${h.from}，${h.createdAt.slice(0, 16)}）`);
  }
}

function cmdPrune(args) {
  const project = projectOf(args);
  const busDir = busDirOf(project);
  const evDir = eventsDir(project);
  const days = Number(args.days || 30);
  const cutoff = Date.now() - days * DAY;
  const events = readEvents(evDir);
  const kept = events.filter((e) => e.kind === 'note' || (e.ts || 0) >= cutoff);
  const name = path.join(busDir, 'events.ndjson');
  if (kept.length !== events.length) {
    fs.writeFileSync(name, kept.map((e) => JSON.stringify(e)).join('\n') + (kept.length ? '\n' : ''), 'utf8');
    const state = loadState(busDir);
    state.seen = [];
    saveState(busDir, state);
    console.log(`已清理 ${events.length - kept.length} 条事件（保留 ${days} 天内 ${kept.length} 条 + 全部手写结论）`);
  } else {
    console.log(`没有需要清理的事件（共 ${events.length} 条）`);
  }
  const b = pruneBackups(busDir, Number(args.backupDays || 14));
  console.log(`备份清理：删除 ${b.count} 个超过 ${args.backupDays || 14} 天的 .bak${b.count ? '（' + b.removed.slice(0, 3).join('、') + (b.count > 3 ? '…' : '') + '）' : ''}`);
}

const SKILL = `---
name: agent-bus
description: 跨 Agent 共享记忆与工作痕迹。当用户说「继续上次的工作」「交接」「同步记忆」「DSH 做到哪了」「接着干」或开始/结束一个跨工具任务时使用，先读 bus_brief，收工时用 bus_note 登记结论。
---

# agent-bus 协作协议

本工作区（{PROJECT}）与 DeepSeek Harness 共用同一份事实源，双方通过 agent-bus 事件库互通。

## 开工（每次都要做）

1. 调用 \`bus_brief\`（或运行 \`node {CLI} brief --agent workbuddy\`）读另一侧最近做了什么。
2. 若摘要里提到未完成的验收项或失败命令，先处理它，不要从头重做。
3. 需要更早的历史，看 \`.agent-bus/BRIEF.md\`。

## 收工（每次都要做）

1. 把你这次的关键结论、改过的文件、未完成项，用 \`bus_note\` 写进事件库（一两句话，写结论不写过程）。
2. 若留下未完成的事，明确写「下一步该做什么」，让 DSH 能直接接续。

## 禁止

- 不要声称「完成」却没有留下可复核的证据（命令输出、文件路径、测试结果）。
- 不要删除 \`AGENTS.md\` 里的 \`<!-- AGENT-BUS:START -->\` 区块，也不要整文件覆盖 \`MEMORY.md\`。
`;

function cmdRepair(args) {
  const project = projectOf(args);
  const mcp = ensureMcp(project, CLI);
  const wb = ensureAll({ force: false });
  const ap = mcp.approval || { action: 'unknown' };
  if (args.json) { console.log(JSON.stringify({ mcp, approval: ap, workbuddy: wb }, null, 2)); return; }
  const m = mcp.action === 'ok' ? '正常' : mcp.action === 'restored' ? '被冲掉过，已补回' : mcp.action === 'created' ? '原本没有，已创建' : `跳过（${mcp.reason}）`;
  const t = ap.action === 'present' ? '已信任' : ap.action === 'added' ? '刚补上信任' : ap.action === 'skipped' ? `跳过（${ap.reason}）` : '未检查';
  console.log(`\nMCP 注册：${m}`);
  console.log(`MCP 信任：${t}`);
  console.log(`技能：${wb.skills.map((s) => `${s.name}=${s.action}`).join(' · ')}`);
  console.log(`专家：${wb.expert.ok ? (wb.expert.installPath ? '已就位' : '已登记') : `异常（${wb.expert.reason || ''}）`}`);
  if (!mcp.ok || !wb.ok) process.exitCode = 2;
}

function cmdConnect(args) {
  const project = projectOf(args);
  const mcpFile = path.join(WB_HOME, 'mcp.json');
  const r = ensureMcp(project, CLI);
  const wb = ensureAll({ force: true });

  console.log(`${r.action === 'ok' ? '✅ 已注册' : '✅ 已修复注册'}：${mcpFile}（备份 .agent-bus.bak）`);
  console.log(`✅ MCP 信任：${(r.approval || {}).action === 'present' ? '已在' : '已补写'}（否则 WorkBuddy 不会加载工具）`);
  for (const s of wb.skills) console.log(`✅ 技能 ${s.name}：${s.action}`);
  console.log(`✅ 专家 agent-bus-operator：${wb.expert.ok ? wb.expert.installPath : '失败 ' + (wb.expert.reason || '')}`);
  console.log('   重开 WorkBuddy 会话后应能看到 bus_* 工具与「跨 Agent 接续专员」专家。');
}

function cmdRebuild(args) {
  const project = projectOf(args);
  const busDir = busDirOf(project);
  const evDir = eventsDir(project);
  const cfg = loadConfig(project) || defaultConfig(project);
  const days = Number(args.days || 30);
  const evFile = path.join(busDir, 'events.ndjson');
  if (fs.existsSync(evFile)) fs.rmSync(evFile);
  const state = loadState(busDir);
  resetCursors(state);
  const r = capture(project, state, evDir, { sinceTs: Date.now() - days * DAY });
  saveState(busDir, state);
  renderAll(project, cfg);
  console.log(`已重建事件库：${r.captured} 条（回看 ${days} 天）`);
}

function cmdSnapshot(args) {
  const snap = readSnapshot();
  const now = dshFingerprintInputs();
  const was = snap._fingerprintInputs || {};
  const rows = [];
  const keys = ['desktopVersion', 'payloadDigest', 'profileHash', 'patchHash', 'plugins'];
  let diff = 0;
  for (const k of keys) {
    const a = String(was[k] ?? '—');
    const b = String(now[k] ?? '—');
    const same = a === b;
    if (!same) diff++;
    rows.push(`${same ? '  ' : '⚠️'} ${k.padEnd(15)} ${same ? b : `${a}  →  ${b}`}`);
  }
  console.log(`  快照时间   ${snap.generatedAt || '未生成'}`);
  console.log(`  快照版本   ${snap.version || '—'}（指纹 ${snap._fingerprint || '—'}）`);
  console.log(`  当前指纹   ${dshFingerprint()}`);
  console.log(`\n逐项对比：\n${rows.join('\n')}`);
  const fpNow = dshFingerprint();
  const stale = diff > 0 || snap._fingerprint !== fpNow;

  if (args.stamp) {
    const file = snapshotPath();
    const next = { ...snap, _fingerprint: fpNow, _fingerprintInputs: now };
    fs.writeFileSync(file, JSON.stringify(next, null, 2) + '\n', 'utf8');
    console.log(`已盖章：${file}`);
    console.log(`  指纹 ${fpNow}`);
    if (stale) {
      console.log('  ⚠️ 盖章只更新了指纹，不会重写快照里的版本号/技能列表——那些要由 DSH 重新导出。');
    }
  }

  console.log(diff
    ? `\n结论：**已过期**（${diff} 项变化）。让 DSH 重新导出 agent-bus/data/dsh-capabilities.json（重导后用 bus snapshot --stamp 刷新指纹）。`
    : stale
      ? '\n结论：**已过期**（指纹不一致）。让 DSH 重新导出 agent-bus/data/dsh-capabilities.json（重导后用 bus snapshot --stamp 刷新指纹）。'
      : '\n结论：**新鲜**，WorkBuddy 对 DSH 的认知与当前安装一致。');
}

function estimateTokens(s) {
  let cjk = 0; let other = 0;
  for (const ch of String(s)) {
    if (/[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/.test(ch)) cjk++; else other++;
  }
  return Math.round(cjk / 1.6 + other / 4);
}

function blockOf(file, start, end) {
  try {
    const t = fs.readFileSync(file, 'utf8');
    const i = t.indexOf(start);
    const j = t.indexOf(end);
    return i < 0 || j < 0 ? '' : t.slice(i, j + end.length);
  } catch { return ''; }
}

function cmdCost(args) {
  const project = projectOf(args);
  const busDir = busDirOf(project);
  const evDir = eventsDir(project);
  const wb = workbuddyMemoryTargets();
  const soul = channelFiles()[0] || '';
  const rows = [
    ['DSH 入口 AGENTS.md 区块', blockOf(path.join(project, 'AGENTS.md'), '<!-- AGENT-BUS:START -->', '<!-- AGENT-BUS:END -->'), '会话启动注入；之后每次改写会整篇重发'],
    ['WorkBuddy 常驻 SOUL 通道', soul ? blockOf(soul, '<!-- AGENT-BUS:CHANNEL:START -->', '<!-- AGENT-BUS:CHANNEL:END -->') : '', 'WorkBuddy 每轮注入'],
    ['WorkBuddy MEMORY 区块', blockOf(wb.primary, '<!-- AGENT-BUS:START -->', '<!-- AGENT-BUS:END -->'), 'WorkBuddy 载入记忆时注入'],
    ['完整简报 BRIEF.md', (() => { try { return fs.readFileSync(path.join(busDir, 'BRIEF.md'), 'utf8'); } catch { return ''; } })(), '不自动注入，按需读'],
    ['能力清单 PEERS.md', (() => { try { return fs.readFileSync(path.join(busDir, 'PEERS.md'), 'utf8'); } catch { return ''; } })(), '不自动注入，按需读'],
  ];
  console.log(`\n上下文成本（按 CJK≈1.6 字/token、ASCII≈4 字/token 估算）\n`);
  console.log('注入项'.padEnd(30) + '字符'.padStart(8) + '≈token'.padStart(9) + '   说明');
  let auto = 0;
  for (const [name, text, note] of rows) {
    const tk = estimateTokens(text);
    const isAuto = /注入/.test(note) && !/不自动/.test(note);
    if (isAuto) auto += tk;
    console.log(name.padEnd(30) + String(text.length).padStart(8) + String(tk).padStart(9) + '   ' + note);
  }
  let evSize = 0;
  try { evSize = fs.statSync(path.join(busDir, 'events.ndjson')).size; } catch { /* ignore */ }
  console.log(`\n自动注入合计 ≈ ${auto} token / 次（DSH 每会话一次；WorkBuddy 每轮约 ${estimateTokens(rows[1][1])}）`);
  console.log(`事件库 ${(evSize / 1024 / 1024).toFixed(1)}MB（不进上下文，只在本地解析）`);
  console.log('\n省 token 的开关：config.json 的 windowHours（回看窗口）、digestChars；入口写入节流 30 秒/次。');
}

function cmdCards(args) {
  const project = projectOf(args);
  const busDir = busDirOf(project);
  const evDir = eventsDir(project);
  // 只读最近窗口：会话卡在闲置 10 分钟后落库，超期会话不会再产生新卡。
  // 若窗口覆盖不到 24 小时（首次/长时间未跑），退回全量扫描，避免漏卡。
  let events = readEventsRecent(evDir, 8 * 1024 * 1024);
  const oldest = events.length ? (events[0].ts || 0) : Date.now();
  if (Date.now() - oldest < 24 * 3600000) events = readEvents(evDir);
  const cards = pendingCardEvents(events, { idleMs: Number(args.idle || 10) * 60000 });
  if (cards.length) appendEvents(evDir, cards);
  let total = countIndexedKind(evDir, 'card');
  if (total < 0) total = readEvents(evDir).filter((e) => e.kind === 'card').length;
  console.log(`新增会话卡 ${cards.length} 张，累计 ${total} 张`);
}

function cmdSessions(args) {
  const project = projectOf(args);
  const busDir = busDirOf(project);
  const evDir = eventsDir(project);
  const cards = sessionCards(readEvents(evDir));
  let list = cards;
  if (typeof args.agent === 'string') list = list.filter((c) => c.agent === args.agent);
  if (typeof args.grep === 'string') {
    const q = args.grep.toLowerCase();
    list = list.filter((c) => c.summaryText.toLowerCase().includes(q));
  }
  const limit = Number(args.limit || 15);
  const shown = list.slice(0, limit);
  if (args.json) { console.log(JSON.stringify(shown, null, 2)); return; }
  console.log(`\n会话卡 ${list.length} 张（显示 ${shown.length}）\n`);
  for (const c of shown) { console.log(formatCard(c)); console.log(''); }
}

function cmdLicense(args) {
  const sub = args._[1] || 'show';
  const keyFile = process.env.AGENT_BUS_SIGNING_KEY || path.join(os.homedir(), '.agent-bus', 'signing-key.pem');

  if (sub === 'machine') { console.log(machineId()); return; }

  if (sub === 'show') {
    const st = licenseStatus({ publicKeyPem: PUBLIC_KEY });
    if (!st.present) { console.log(`未激活（机器码 ${st.machine}）\n激活：bus license activate <许可证>\n签发：bus license issue --to 名字 --days 365`); return; }
    if (st.ok) {
      console.log(`✅ ${watermark(st)}`);
      console.log(`   机器码 ${st.payload.machine === '*' ? '不限' : st.payload.machine} · 功能 ${(st.payload.features || []).join(',') || '全部'}`);
    } else {
      console.log(`❌ 许可证无效：${st.reason}（机器码 ${st.machine}）`);
    }
    return;
  }

  if (sub === 'activate') {
    const token = args._[2] || args.token;
    if (!token || typeof token !== 'string') { console.error('用法: bus license activate "BUS1.xxx.yyy"'); process.exit(1); }
    const r = licenseStatus({ publicKeyPem: PUBLIC_KEY });
    const file = licensePath();
    ensureDir(path.dirname(file));
    fs.writeFileSync(file, token.trim() + '\n', { mode: 0o600 });
    console.log(`已写入 ${file}`);
    cmdLicense({ _: ['license', 'show'] });
    return;
  }

  if (sub === 'init-key') {
    if (fs.existsSync(keyFile) && !args.force) { console.error(`私钥已存在：${keyFile}（加 --force 覆盖）`); process.exit(1); }
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    ensureDir(path.dirname(keyFile));
    fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    const pub = publicKey.export({ type: 'spki', format: 'pem' });
    const mod = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'license-public.mjs');
    fs.writeFileSync(mod, '// Public key for offline license verification. Private key never ships with the package.\nexport const PUBLIC_KEY = ' + JSON.stringify(pub) + ';\n', 'utf8');
    console.log(`✅ 新密钥对已生成\n   私钥：${keyFile}（不要发布）\n   公钥：${mod}（随包分发）`);
    return;
  }

  if (sub === 'issue') {
    const to = args.to || args._[2];
    if (!to) { console.error('用法: bus license issue --to "买家名字" [--days 365] [--machine <机器码>|*]'); process.exit(1); }
    let priv;
    try { priv = fs.readFileSync(keyFile, 'utf8'); } catch { console.error(`找不到私钥：${keyFile}（先跑 bus license init-key）`); process.exit(1); }
    const days = Number(args.days || 365);
    const payload = {
      v: 1,
      kind: args.kind || 'pro',
      to: String(to),
      machine: typeof args.machine === 'string' ? args.machine : machineId(),
      iat: new Date().toISOString(),
      exp: new Date(Date.now() + days * DAY).toISOString(),
      features: typeof args.features === 'string' ? String(args.features).split(',').filter(Boolean) : [],
    };
    const token = encodeLicense(payload, priv);
    if (typeof args.out === 'string') { fs.writeFileSync(args.out, token + '\n', 'utf8'); console.log(`已写入 ${args.out}`); }
    console.log(token);
    return;
  }

  console.error('用法: bus license show|machine|activate <token>|init-key|issue --to 名字 [--days 365]');
  process.exit(1);
}

async function cmdEmbed(args) {
  const project = projectOf(args);
  const busDir = busDirOf(project);
  const evDir = eventsDir(project);
  const cfgLic = loadConfig(project)?.license;
  if (cfgLic?.enforce) {
    const st = licenseStatus({ publicKeyPem: PUBLIC_KEY });
    if (!st.ok) {
      console.error(`❌ 语义检索需要有效许可证（当前：${st.reason}，机器码 ${st.machine}）`);
      console.error('   激活：bus license activate <许可证>；或关掉 config.license.enforce');
      process.exit(1);
    }
  }
  const events = readEvents(evDir);
  const kinds = new Set(String(args.kinds || 'user,assistant,note,card').split(',').map((s) => s.trim()).filter(Boolean));
  const targets = events.filter((e) => kinds.has(e.kind) && (e.text || '').trim().length > 8);
  const existing = loadVectors(busDir).items;
  const todo = targets.filter((e) => !existing[e.id]).length;
  const est = estimateCost(todo);

  console.log(`\n语义索引（可选）\n`);
  console.log(`  高价值事件 ${targets.length} 条，其中未建向量 ${todo} 条`);
  console.log(`  预计 ${(est.tokens / 1e6).toFixed(2)}M token ≈ ¥${est.cny.toFixed(2)}（model ${'kinfra-text-embedding-0.6b'}）`);
  if (args['dry-run']) { console.log('  --dry-run：不实际调用\n'); return; }
  if (!todo) { console.log('  已经全建好了，无需更新\n'); return; }

  const r = await buildVectors(events, {
    busDir,
    limit: Number(args.limit || 2000),
    batch: Number(args.batch || 48),
    kinds,
    onProgress: ({ done, total, tokens }) => {
      if (!process.stdout.isTTY) return;
      process.stdout.write(`\r  进度 ${done}/${total} · 已用 ${tokens} token   `);
    },
  });
  if (process.stdout.isTTY) process.stdout.write('\n');
  console.log(`  ✅ 新增 ${r.added} 条向量，库内共 ${r.total} 条，本次用 ${r.tokens} token\n`);
}

async function cmdSearch(args) {
  const project = projectOf(args);
  const busDir = busDirOf(project);
  const evDir = eventsDir(project);
  const q = args._.slice(1).join(' ').trim();
  if (!q) { console.error('用法: bus search "关键词" [--limit 8] [--agent dsh|workbuddy] [--day YYYY-MM-DD] [--semantic]'); process.exit(1); }
  const limit = Number(args.limit || 8);
  const semantic = !!args.semantic;
  const r = searchEvents(busDir, q, {
    limit: semantic ? Math.max(50, limit) : limit,
    agent: typeof args.agent === 'string' ? args.agent : undefined,
    day: typeof args.day === 'string' ? args.day : undefined,
  });

  let ordered = r.hits;
  let reranked = null;
  if (semantic && r.hits.length) {
    reranked = await rerank(busDir, readEvents(evDir), r.hits.map((h) => h.id), q);
    if (reranked) {
      const rank = new Map(reranked.map((x, i) => [x.id, i]));
      const score = new Map(reranked.map((x) => [x.id, x.score]));
      ordered = [...r.hits]
        .sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999))
        .map((h) => ({ ...h, semantic: score.get(h.id) ?? null }));
    }
    ordered = ordered.slice(0, limit); // 降级时也按 limit 截断
  }

  if (args.json) { console.log(JSON.stringify({ ...r, hits: ordered, semantic: !!reranked }, null, 2)); return; }
  const ql = q.toLowerCase();
  const cards = sessionCards(readEvents(evDir))
    .filter((c) => c.summaryText && c.summaryText.toLowerCase().includes(ql))
    .slice(0, 2);
  console.log(`\n命中 ${r.total} 条（显示 ${ordered.length}）· 查询「${q}」${semantic ? (reranked ? ' · 语义精排' : ' · 语义不可用，已降级 BM25') : ''}\n`);
  if (cards.length) {
    console.log('— 会话卡（先看这一层）—');
    for (const c of cards) {
      const d = new Date(c.end || 0);
      console.log(`${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} [${c.agent}] ${c.title || ''}`);
      if (c.userAsk) console.log(`   诉求：${c.userAsk}`);
      if (c.lastConclusion) console.log(`   结论：${c.lastConclusion}`);
      console.log(`   key=${c.key}（展开：bus sessions --grep "${q}"）`);
    }
    console.log('');
  }
  console.log('— 原始片段 —');
  for (const h of ordered) {
    const d = new Date(h.ts || 0);
    const t = `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    console.log(`${t} [${h.agent}] ${h.snippet}`);
    console.log(`   id=${h.id}  score=${h.score}${h.files ? '  files=' + h.files.join(',') : ''}`);
    console.log('');
  }
  if (r.hits.length) console.log('展开全文：bus show <id>');
}

function cmdShow(args) {
  const project = projectOf(args);
  const id = args._[1];
  if (!id) { console.error('用法: bus show <事件id> [--session <会话id>]'); process.exit(1); }
  const ev = getEvent(eventsDir(project), id, { session: typeof args.session === 'string' ? args.session : undefined });
  if (!ev) { console.error(`没找到事件 ${id}（老数据的 dsh:<序号> 可能跨会话重复，加 --session 精确指定）`); process.exit(1); }
  if (ev._matches > 1) console.error(`⚠️ 这个 id 有 ${ev._matches} 条重名（会话：${ev._sessions.join(' / ')}），已返回最新一条；要精确请加 --session`);
  console.log(JSON.stringify(ev, null, 2));
}

function cmdGate(args) {
  const project = projectOf(args);
  const shell = ['cmd', 'pwsh', 'bash'].includes(args.shell) ? args.shell : 'cmd';
  const r = runGate({
    project,
    claim: typeof args.claim === 'string' ? args.claim : '',
    files: [].concat(args.file || []).filter((x) => typeof x === 'string'),
    cmds: [].concat(args.cmd || []).filter((x) => typeof x === 'string'),
    shell,
    agent: typeof args.agent === 'string' ? args.agent : 'dsh',
    writeNote: !args['no-note'],
    manifest: typeof args.manifest === 'string' ? args.manifest : '',
    expect: args.expect === undefined ? null : args.expect,
    glob: typeof args.glob === 'string' ? args.glob : '',
  });
  if (args.json) { console.log(JSON.stringify(r, null, 2)); process.exit(r.code); }
  if (!r.ok) {
    console.log('\n❌ 交差被拦下：\n');
    for (const why of r.reasons) console.log(`  · ${why}`);
    console.log('\n补齐证据后重试：bus gate --claim "..." --file 产出路径 --cmd "验证命令" [--shell cmd|pwsh|bash]\n');
    process.exit(r.code);
  }
  console.log(args['no-note'] ? '\n✅ 交差通过：证据齐全（--no-note，未登记）\n' : '\n✅ 交差通过：证据齐全，已登记到事件库\n');
  for (const f of r.files) console.log(`  · 文件 ${f.file} 存在`);
  for (const c of r.cmds) console.log(`  · 命令 ${c.cmd} — ${c.shell} exit 0（${c.ms}ms）`);
  if (r.manifest) console.log(`  · 清单 ${r.manifest.passed}/${r.manifest.total} 项对上`);
  if (r.expect) console.log(`  · 数量 ${r.expect.got}/${r.expect.want}（${r.expect.glob}）`);
  console.log('');
}

function cmdAudit(args) {
  const project = projectOf(args);
  const busDir = busDirOf(project);
  const evDir = eventsDir(project);
  const events = readEvents(evDir);
  const byRule = {};
  const hits = [];
  for (const e of events) {
    const blob = [e.text, e.tool, ...(e.files || [])].filter(Boolean).join('\n');
    const found = scanSecrets(blob);
    if (!found.length) continue;
    hits.push({ id: e.id, kind: e.kind, agent: e.agent, hits: found });
    for (const h of found) byRule[h.rule] = (byRule[h.rule] || 0) + h.count;
  }

  const files = [path.join(project, 'AGENTS.md'), workbuddyMemoryTargets().primary, ...channelFiles()].filter(Boolean);
  const fileHits = [];
  for (const f of files) {
    try {
      const found = scanSecrets(fs.readFileSync(f, 'utf8'));
      if (found.length) fileHits.push({ file: f, hits: found });
    } catch { /* ignore */ }
  }

  console.log(`\n安全审计 · ${project}\n`);
  console.log(`  扫描事件 ${events.length} 条 → 命中 ${hits.length} 条`);
  for (const [rule, n] of Object.entries(byRule)) console.log(`    · ${rule}: ${n} 处`);
  console.log(`  扫描注入文件 ${files.length} 个 → 命中 ${fileHits.length} 个`);
  for (const f of fileHits) console.log(`    · ${f.file} — ${f.hits.map((h) => h.rule).join(', ')}`);

  if (args.fix && hits.length) {
    const idSet = new Set(hits.map((h) => h.id));
    const backup = path.join(busDir, 'events.ndjson.bak');
    if (!fs.existsSync(backup)) fs.copyFileSync(path.join(busDir, 'events.ndjson'), backup);
    const fixed = events.map((e) => {
      if (!idSet.has(e.id)) return e;
      return {
        ...e,
        text: redact(e.text || '').text,
        files: Array.isArray(e.files) ? e.files.map((f) => redact(f).text) : e.files,
      };
    });
    atomicWrite(path.join(busDir, 'events.ndjson'), fixed.map((e) => JSON.stringify(e)).join('\n') + '\n');
    console.log(`\n  ✅ 已就地打码 ${hits.length} 条事件（备份：events.ndjson.bak）`);
  } else if (hits.length) {
    console.log('\n  修复：bus audit --fix（会就地打码事件库，先备份）');
  } else {
    console.log('\n  ✅ 没发现明文密钥');
  }
}

function cmdStats(args) {
  const project = projectOf(args);
  const busDir = busDirOf(project);
  const evDir = eventsDir(project);
  const days = Number(args.days || 7);
  // 统计窗口：先用尾部 256KB 判断是否覆盖整个周期；覆盖则只聚合尾部，否则回退全量。
  let s = null;
  {
    const since = Date.now() - days * 86400000;
    const recentRows = readUsageRecent(busDir, 256 * 1024);
    if (recentRows.length && recentRows[0].ts <= since) {
      const rows = recentRows.filter((r) => r.ts >= since);
      const byName = new Map();
      const byDay = new Map();
      for (const r of rows) {
        byName.set(r.name, (byName.get(r.name) || 0) + 1);
        const d = new Date(r.ts);
        const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        if (!byDay.has(day)) byDay.set(day, {});
        byDay.get(day)[r.name] = (byDay.get(day)[r.name] || 0) + 1;
      }
      s = {
        days,
        total: rows.length,
        byName: Object.fromEntries([...byName.entries()].sort((a, b) => b[1] - a[1])),
        byDay: Object.fromEntries([...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0]))),
        mcpCalls: rows.filter((r) => r.source === 'mcp').length,
      };
    } else {
      s = usageStats(busDir, days);
    }
  }
  // 卡片数走索引；交付数只需要读 note 事件（按索引筛 kind=note），不再全量解析事件库。
  let cards = countIndexedKind(evDir, 'card');
  let delivered = -1;
  if (cards < 0) {
    // 索引不可用：退回一次全量读
    const all = readEvents(evDir);
    cards = all.filter((e) => e.kind === 'card').length;
    delivered = all.filter((e) => e.kind === 'note' && /^交差：/.test(e.text || '')).length;
  } else {
    const notes = readEventsIndexed(evDir, (ts, kind) => kind === 4); // 4 = 'note'（KINDS 索引）
    delivered = notes.filter((e) => /^交差：/.test(e.text || '')).length;
  }

  if (args.json) { console.log(JSON.stringify({ ...s, cards, delivered }, null, 2)); return; }
  console.log(`\n使用统计 · 最近 ${days} 天\n`);
  console.log(`  调用合计 ${s.total} 次（其中 MCP ${s.mcpCalls} 次）`);
  for (const [name, n] of Object.entries(s.byName)) console.log(`    · ${name.padEnd(12)} ${n}`);
  console.log(`\n  按天：`);
  for (const [day, bucket] of Object.entries(s.byDay)) {
    console.log(`    ${day}  ${Object.entries(bucket).map(([k, v]) => `${k}×${v}`).join('  ')}`);
  }
  console.log(`\n  落库会话卡 ${cards} 张 · gate 通过 ${delivered} 次`);

  const used = new Set(Object.keys(s.byName));
  const expect = ['search', 'sessions', 'gate', 'note', 'brief'];
  const missing = expect.filter((x) => !used.has(x) && !used.has('bus_' + x));
  if (missing.length) console.log(`\n  ⚠️ 还没被用过：${missing.join('、')} —— 说明这些能力目前靠人用，agent 没主动用`);
}

function cmdMigrateIds(args) {
  const project = projectOf(args);
  const busDir = busDirOf(project);
  const evDir = eventsDir(project);
  const events = readEvents(evDir);
  let changed = 0;
  const fixed = events.map((e) => {
    if (!e.session) return e;
    // dsh:<序号> / dsh:<uuid> → dsh:<会话>:<原后缀>
    const m = String(e.id).match(/^dsh:((?:\d+)|(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))$/);
    if (m) {
      changed++;
      return { ...e, id: `dsh:${e.session}:${m[1]}` };
    }
    return e;
  });
  if (!changed) { console.log('没有需要迁移的旧 id'); return; }
  const backup = path.join(busDir, 'events.ndjson.bak');
  if (!fs.existsSync(backup)) fs.copyFileSync(path.join(busDir, 'events.ndjson'), backup);
  atomicWrite(path.join(busDir, 'events.ndjson'), fixed.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const state = loadState(busDir);
  state.seen = [];
  saveState(busDir, state);
  console.log(`已迁移 ${changed} 条事件 id（补上会话前缀），备份 events.ndjson.bak`);
}

function cmdDedupe(args) {
  const project = projectOf(args);
  const busDir = busDirOf(project);
  const evDir = eventsDir(project);
  const events = readEvents(evDir);
  const seen = new Map();
  const kept = [];
  let dropped = 0;
  for (const e of events) {
    const k = e.id;
    if (seen.has(k)) { dropped++; continue; }
    seen.set(k, true);
    kept.push(e);
  }
  if (!dropped) { console.log(`没有重复 id（${events.length} 条）`); return; }
  const backup = path.join(busDir, 'events.ndjson.bak');
  if (!fs.existsSync(backup)) fs.copyFileSync(path.join(busDir, 'events.ndjson'), backup);
  atomicWrite(path.join(busDir, 'events.ndjson'), kept.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const state = loadState(busDir);
  state.seen = [];
  saveState(busDir, state);
  console.log(`去重完成：${events.length} → ${kept.length} 条（删掉 ${dropped} 条重复 id），备份 events.ndjson.bak`);
}

function cmdStatus(args) {
  const project = projectOf(args);
  const busDir = busDirOf(project);
  const evDir = eventsDir(project);
  const cfg = loadConfig(project);
  // 只数行 + 只解析尾部：大库下 status 从 ~1.1s 降到几十毫秒
  const total = countEvents(evDir);
  const events = readEventsRecent(evDir, 2 * 1024 * 1024);
  const pid = readPid(busDir);
  const byAgent = {};
  for (const e of events) byAgent[e.agent] = (byAgent[e.agent] || 0) + 1;
  const newest = events.reduce((m, e) => Math.max(m, e.ts || 0), 0);
  const info = {
    project,
    initialized: !!cfg,
    busDir,
    events: total,
    byAgent,
    newestEvent: newest ? new Date(newest).toISOString() : null,
    daemon: pid && isAlive(pid) ? { running: true, pid } : { running: false },
    sessions: args.fast
      ? { dsh: -1, workbuddy: -1 }
      : {
        dsh: findDshSessions(project).length,
        workbuddy: findWorkbuddySessions(project).length,
      },
  };
  if (args.json) { console.log(JSON.stringify(info, null, 2)); return; }
  console.log(`项目        ${project}`);
  console.log(`初始化      ${info.initialized ? '是' : '否'}`);
  console.log(`事件        ${info.events} 条（近 ${events.length} 条内：${Object.entries(byAgent).map(([k, v]) => `${k}:${v}`).join(', ') || '空'}）`);
  console.log(`最新事件    ${info.newestEvent || '—'}`);
  console.log(`会话         ${info.sessions.dsh < 0 ? '已跳过（--fast）' : `DSH ${info.sessions.dsh} · WorkBuddy ${info.sessions.workbuddy}`}`);
  console.log(`守护        ${info.daemon.running ? `运行中 (pid ${info.daemon.pid})` : '未运行'}`);
}

function cmdMemory(args) {
  const project = projectOf(args);
  const idx = memoryIndex(project);
  console.log(JSON.stringify(idx, null, 2));
}

function cmdDoctor(args = {}) {
  const project = projectOf(args);
  const evDir = eventsDir(project);
  const checks = [];
  const push = (name, ok, detail = '') => checks.push({ name, ok, detail });

  push('node >= 22.15（需要 zstd）', process.versions.node.split('.').map(Number)[0] >= 22, process.version);
  push('DSH 家目录', fs.existsSync(DSH_HOME), DSH_HOME);
  push('WorkBuddy 家目录', fs.existsSync(WB_HOME), WB_HOME);
  push('WorkBuddy MEMORY.md', fs.existsSync(path.join(WB_HOME, 'MEMORY.md')), path.join(WB_HOME, 'MEMORY.md'));

  // 本子（事件库）大小与条数
  const evFile = path.join(evDir, 'events.ndjson');
  const count = countEvents(evDir);
  const bytes = fs.existsSync(evFile) ? fs.statSync(evFile).size : 0;
  const mb = bytes / 1048576;
  push('事件库可读', fs.existsSync(evFile), count + ' 条 · ' + mb.toFixed(1) + ' MB');
  push('事件库未超限（64MB）', mb < 64, mb.toFixed(1) + ' MB');
  const arch = path.join(evDir, 'events.archive.ndjson');
  if (fs.existsSync(arch)) push('归档文件（超期不删）', true, (fs.statSync(arch).size / 1048576).toFixed(1) + ' MB');

  // BRIEF 新鲜度
  const brief = path.join(evDir, 'BRIEF.md');
  if (fs.existsSync(brief)) {
    const ageH = (Date.now() - fs.statSync(brief).mtimeMs) / 3600000;
    push('BRIEF 新鲜（<24h）', ageH < 24, ageH.toFixed(1) + ' 小时前更新');
  } else {
    push('BRIEF.md 存在', false, brief);
  }

  // 事件索引健康度（events.index.bin 是派生物，删了会自动重建；这里只报状态，不算异常）
  const idxFile = path.join(evDir, 'events.index.bin');
  if (fs.existsSync(idxFile)) {
    const idxMb = fs.statSync(idxFile).size / 1048576;
    push('事件索引健康', true, `events.index.bin · ${idxMb.toFixed(1)} MB（派生物，删了会自动重建）`);
  } else {
    push('事件索引健康', true, `尚未生成（首次运行 brief 时自动创建）`);
  }

  // 专家是否真的进了 marketplace（WorkBuddy 列表读这里）
  const mkt = path.join(WB_HOME, 'plugins', 'marketplaces', 'my-experts');
  const mf = path.join(mkt, '.codebuddy-plugin', 'marketplace.json');
  let registered = false;
  let mktVersion = null;
  try {
    const j = JSON.parse(fs.readFileSync(mf, 'utf8'));
    const entry = (j.plugins || []).find((x) => x && x.name === 'agent-bus-operator');
    registered = !!entry;
    mktVersion = entry?.version || null;
  } catch { registered = false; }
  push('专家已登记 marketplace', registered, registered ? 'agent-bus-operator' : '缺登记：重跑 安装.cmd 或 bus connect');
  const pluginJson = path.join(mkt, 'plugins', 'agent-bus-operator', '.codebuddy-plugin', 'plugin.json');
  push('专家文件已落盘', fs.existsSync(pluginJson), '');
  let diskVersion = null;
  try { diskVersion = JSON.parse(fs.readFileSync(pluginJson, 'utf8')).version || null; } catch { diskVersion = null; }
  if (registered) {
    push('登记版本与包内一致', !!mktVersion && mktVersion === diskVersion,
      `登记 ${mktVersion || '?'} / 包内 ${diskVersion || '?'}`);
  }

  const dshCount = fs.existsSync(DSH_HOME) ? findDshSessions(project).length : 0;
  push('当前项目 DSH 会话', true, dshCount + ' 条');

  const bad = checks.filter((c) => !c.ok).length;
  const firstBad = checks.find((c) => !c.ok) || null;
  if (args.json) {
    const nextStep = bad ? null : { cmd: 'bus brief', why: '看看上次做到哪、下一步做什么' };
    console.log(JSON.stringify({ project, checks, bad, firstBad, nextStep }, null, 2));
    return;
  }
  for (const c of checks) console.log((c.ok ? '✅' : '❌') + ' ' + c.name + (c.detail ? ' — ' + c.detail : ''));
  const snap = dshInventory();
  console.log('\nDSH 能力快照：' + (snap.stale ? '⚠️ 已过期，先跑 `bus snapshot` 看差异；确认后 `bus snapshot --stamp` 刷新指纹' : '新鲜') +
    (snap.snapshotAt ? '（快照于 ' + snap.snapshotAt.slice(0, 16) + '）' : ''));
  if (bad) {
    console.log('\n' + bad + ' 项异常，先修第一项：' + firstBad.name + (firstBad.detail ? '（' + firstBad.detail + '）' : ''));
  } else {
    console.log('\n全部正常');
    console.log('然后可以：`bus brief` — 看看上次做到哪、下一步做什么');
  }
}

const USAGE = `
agent-bus — DSH 与 WorkBuddy 共享工作空间 / 记忆 / 痕迹

  bus init [--project <dir>] [--days 14|--all] [--no-daemon]
  bus capture [--all]
  bus brief [--agent dsh|workbuddy|both] [--hours 48] [--chars 6000]
  bus render
  bus watch [--interval 2000] [--once]     后台常驻，持续采集
  bus note "结论" [--agent dsh|workbuddy] [--trap 记一条「坑」，保留 30 天]
  bus status [--json]
  bus peer [--who dsh|workbuddy] [--json]
  bus snapshot
  bus cost
  bus search "关键词" [--limit 8] [--agent dsh|workbuddy] [--day YYYY-MM-DD]
  bus sessions [--agent dsh|workbuddy] [--grep 词] [--limit 15]
  bus cards [--idle 10]
  bus show <事件id>
  bus gate --claim "完成了什么" [--file 产出]... [--cmd "验证命令"]...
  bus audit [--fix]
  bus stats [--days 7]
  bus embed [--dry-run] [--limit 2000] [--batch 48]
  bus memory
  bus prune [--days 30]
  bus connect
  bus repair [--json]
  bus mcp
  bus doctor
  bus stop                                  停掉守护
  bus autostart [--off]                     开机自启 / 取消
`;

function cmdVersion() {
  const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'));
  console.log(`agent-bus ${pkg.version}（配置 schema v${CONFIG_SCHEMA}，Node ${process.versions.node}）`);
  console.log(`运行位置：${path.dirname(fileURLToPath(import.meta.url))}`);
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const args = parseArgs(argv);
  if (cmd === 'version' || cmd === '--version' || cmd === '-v') return cmdVersion();
  try {
    const p = projectOf(args);
    const dir = path.join(p, '.agent-bus');
    // mcp 是常驻服务启动，不算「用了一次能力」，不记入统计
    if (cmd && cmd !== 'mcp' && fs.existsSync(dir)) recordUsage(dir, { source: 'cli', name: cmd });
  } catch { /* 统计失败不影响命令 */ }
  switch (cmd) {
    case 'init': return cmdInit(args);
    case 'capture': return cmdCapture(args);
    case 'brief': return cmdBrief(args);
    case 'render': return cmdRender(args);
    case 'watch': return cmdWatch(args);
    case 'note': return cmdNote(args);
    case 'relay': return cmdRelay(args);
    case 'handoff': return cmdHandoff(args);
    case 'license': return cmdLicense(args);
    case 'status': return cmdStatus(args);
    case 'memory': return cmdMemory(args);
    case 'verify': return cmdVerify(projectOf(args));
    case 'peer': return cmdPeer(args);
    case 'snapshot': return cmdSnapshot(args);
    case 'cost': return cmdCost(args);
    case 'search': return cmdSearch(args);
    case 'sessions': return cmdSessions(args);
    case 'cards': return cmdCards(args);
    case 'show': return cmdShow(args);
    case 'gate': return cmdGate(args);
    case 'audit': return cmdAudit(args);
    case 'migrate-ids': return cmdMigrateIds(args);
    case 'dedupe': return cmdDedupe(args);
    case 'stats': return cmdStats(args);
    case 'embed': return cmdEmbed(args);
    case 'autostart': return cmdAutostart(projectOf(args), !args.off);
    case 'prune': return cmdPrune(args);
    case 'rebuild': return cmdRebuild(args);
    case 'link-root': return cmdLinkRoot(args);
    case 'connect': return cmdConnect(args);
    case 'repair': return cmdRepair(args);
    case 'mcp': return startMcp({ project: projectOf(args) });
    case 'doctor': return cmdDoctor(args);
    case 'stop': {
      const r = stopDaemon(projectOf(args));
      console.log(r.stopped ? `已停止 pid ${r.pid}` : '没有在运行');
      return;
    }
    case undefined:
    case '-h':
    case '--help':
      console.log(USAGE);
      return;
    default:
      console.error(`未知命令: ${cmd}`);
      console.log(USAGE);
      process.exit(1);
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
