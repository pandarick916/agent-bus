// 自检：证明「两侧自然读到对方痕迹」这条链路的每一环都在位。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WB_HOME, findWorkbuddySessions } from '../src/paths.mjs';
import { loadConfig, readEvents } from '../src/store.mjs';
import { readPid, isAlive } from '../src/watcher.mjs';
import { workbuddyMemoryTargets, channelFiles } from '../src/render.mjs';
import { dshInventory } from '../src/inventory.mjs';
import { BLOCK_START, CHANNEL_START } from '../src/inject.mjs';
import { ensureMcp } from '../src/repair.mjs';
import { skillsState, expertState } from '../src/workbuddy.mjs';
import { readRegistry } from '../src/registry.mjs';

const CLI = fileURLToPath(import.meta.url);

function hasBlock(file) {
  try { return fs.readFileSync(file, 'utf8').includes(BLOCK_START); } catch { return false; }
}

/** 最近几次 WorkBuddy 会话的正文里是否出现过我们的区块（证明它真的被喂给了模型） */
function workbuddySawBlock(project) {
  const sessions = findWorkbuddySessions(project)
    .map((s) => ({ ...s, m: fs.statSync(s.file).mtimeMs }))
    .sort((a, b) => b.m - a.m)
    .slice(0, 3);
  for (const s of sessions) {
    try {
      const size = Math.min(fs.statSync(s.file).size, 4 * 1024 * 1024);
      const fd = fs.openSync(s.file, 'r');
      const buf = Buffer.alloc(size);
      fs.readSync(fd, buf, 0, size, 0);
      fs.closeSync(fd);
      if (buf.toString('utf8').includes('AGENT-BUS:START')) {
        return { hit: true, file: s.file, at: new Date(s.m).toISOString() };
      }
    } catch { /* ignore */ }
  }
  return { hit: false };
}

export function cmdVerify(project) {
  const busDir = path.join(project, loadConfig(project)?.busDir || '.agent-bus');
  const cfg = loadConfig(project);
  const events = readEvents(busDir);
  const pid = readPid(busDir);
  const lines = [];
  let bad = 0;
  const ok = (name, pass, detail = '', fix = '') => {
    if (!pass) bad++;
    lines.push(`${pass ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
    if (!pass && fix) lines.push(`     → ${fix}`);
  };

  ok('项目已初始化', !!cfg, busDir, 'bus init --project ' + project);

  const agents = path.join(project, 'AGENTS.md');
  ok('DSH 入口 AGENTS.md 有共享区块', hasBlock(agents), agents, 'bus render');

  const wb = workbuddyMemoryTargets();
  if (cfg?.inject?.workbuddyMemory !== false) {
    ok('WorkBuddy 记忆文件有共享区块', hasBlock(wb.primary), wb.primary, 'bus render');
    if (wb.secondary) {
      ok('另一份 MEMORY.md 只有指针（不重复占上下文）', hasBlock(wb.secondary), wb.secondary, 'bus render');
    }
  } else {
    ok('WorkBuddy 全局便签由主项目维护', true, '本工作区配置了不写全局 MEMORY（避免多项目互相覆盖）');
  }

  // 这是唯一有硬证据的常驻通道：身份文件（SOUL.md）每轮逐字注入
  const channels = channelFiles();
  const chan = channels.map((f) => {
    try { return { file: f, ok: fs.readFileSync(f, 'utf8').includes(CHANNEL_START) }; } catch { return { file: f, ok: false }; }
  });
  ok('WorkBuddy 身份文件已写协作通道', chan.length > 0 && chan.every((c) => c.ok),
    chan.map((c) => path.basename(path.dirname(c.file)) + '/' + path.basename(c.file)).join(' · '),
    'bus render');

  const byAgent = {};
  for (const e of events) byAgent[e.agent] = (byAgent[e.agent] || 0) + 1;
  const oneSide = (byAgent.dsh || 0) > 0 || (byAgent.workbuddy || 0) > 0;
  ok('本项目痕迹已入库', oneSide,
    `dsh ${byAgent.dsh || 0} 条 · workbuddy ${byAgent.workbuddy || 0} 条${!byAgent.dsh ? '（DSH 还没在这个目录工作过，正常）' : ''}${!byAgent.workbuddy ? '（WorkBuddy 还没在这里工作过，正常）' : ''}`,
    'bus capture');

  // 多工作区：非主项目由主守护代管，没有自己的 pid 也不算错
  let primaryPid = pid && isAlive(pid) ? pid : null;
  let hostedBy = null;
  if (!primaryPid) {
    for (const other of readRegistry()) {
      if (path.resolve(other).toLowerCase() === path.resolve(project).toLowerCase()) continue;
      const oc = loadConfig(other);
      if (!oc) continue;
      const op = readPid(path.resolve(other, oc.busDir || '.agent-bus'));
      if (op && isAlive(op)) { primaryPid = op; hostedBy = other; break; }
    }
  }
  ok('后台守护在跑', !!primaryPid,
    primaryPid ? (hostedBy ? `由主守护托管（${hostedBy} · pid ${primaryPid}）` : `pid ${primaryPid}`) : '未运行',
    'bus init --project ' + project);

  let hb = null;
  try { hb = JSON.parse(fs.readFileSync(path.join(busDir, 'watch.heartbeat.json'), 'utf8')); } catch { /* ignore */ }
  if (hb) {
    const age = Math.round((Date.now() - hb.ts) / 1000);
    if (age > 40) {
      // 心跳过期：不管是「守护已停」还是「本工作区的心跳旧了」，都把毫秒数换成小时并给出对应命令
      const hours = Math.round(age / 3600);
      ok('守护心跳正常', false, `已停 ${hours} 小时（上次 ${new Date(hb.ts).toLocaleString('zh-CN', { hour12: false })}）`,
        primaryPid ? 'bus stop 后重新 bus init' : 'bus init --project ' + project);
    } else {
    ok('守护心跳正常', age <= 40, `${age}s 前，单次检查 ${hb.ms ?? '?'}ms`, 'bus stop 后重新 bus init');
    }
  } else if (hostedBy) {
    ok('守护心跳正常', true, '由主守护托管，本工作区无独立心跳');
  }

  // 全局只有一个 MCP 注册：核对它是否指向某个已接入工作区（主项目优先）
  const isPrimary = !!(pid && isAlive(pid)) || readRegistry().length <= 1;
  const mcpTarget = isPrimary ? project : (hostedBy || project);
  const rp = ensureMcp(mcpTarget, path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'bus.mjs'), { repair: isPrimary });
  ok('WorkBuddy 已注册 agent-bus 工具',
    rp.ok,
    rp.ok ? (isPrimary ? '注册指向本项目' : `注册指向主项目（本工作区共用）`) : (rp.reason || rp.action),
    'bus repair');
  const ap = rp.approval || {};
  ok('MCP 已被 WorkBuddy 信任（否则不会加载工具）',
    isPrimary ? ap.ok === true : true,
    isPrimary ? (ap.action === 'present' ? '信任条目在' : ap.action === 'added' ? '刚补写信任条目' : (ap.reason || '未知')) : '由主项目维护，本工作区共用',
    'bus repair');

  const skill = path.join(WB_HOME, 'skills', 'agent-bus', 'SKILL.md');
  ok('WorkBuddy 协作技能已安装', fs.existsSync(skill), skill, 'bus connect');

  const sk = skillsState();
  const skBad = sk.filter((s) => !s.installed).map((s) => s.name);
  ok('WorkBuddy 技能套件（3 个）', skBad.length === 0,
    skBad.length ? `缺 ${skBad.join('、')}` : sk.map((s) => s.name).join(' · '), 'bus connect');

  const ex = expertState();
  ok('WorkBuddy 专家 agent-bus-operator 已装并登记', ex.installed && ex.registered,
    ex.installed ? (ex.registered ? ex.installPath : '文件在但没登记') : '未安装', 'bus connect');

  const seen = workbuddySawBlock(project);
  if (isPrimary) {
    ok('WorkBuddy 上次会话确实读到了区块', seen.hit,
      seen.hit ? `命中 ${path.basename(seen.file)}` : '还没有新会话可验证',
      '打开一次 WorkBuddy 会话后再跑 bus verify');
  } else {
    ok('WorkBuddy 全局通道（由主项目验证）', true, '本工作区共用全局 SOUL/MEMORY 通道');
  }

  const dsh = dshInventory();
  ok('DSH 能力快照新鲜', !dsh.stale,
    (dsh.snapshotAt ? `快照 ${dsh.snapshotAt.slice(0, 16)}` : '未生成快照') +
      (dsh.stale ? '（先跑 bus snapshot 看差异，重导后再 bus snapshot --stamp）' : ''),
    '让 DSH 重新导出 agent-bus/data/dsh-capabilities.json');

  console.log(`\nagent-bus 链路自检 · ${project}\n`);
  console.log(lines.join('\n'));
  console.log(bad ? `\n${bad} 项未通过` : '\n全部通过：两侧都能在不惊动你的情况下读到对方痕迹。');
  return bad;
}

export const TASK_NAME = 'agent-bus-watch';

export function cmdAutostart(project, enable) {
  const busCli = path.join(path.dirname(CLI), '..', 'bin', 'bus.mjs');
  const vbsFile = path.join(path.dirname(path.dirname(CLI)), 'start-watch.vbs');
  const startupDir = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
  const startupVbs = path.join(startupDir, 'agent-bus-watch.vbs');
  const legacy = [path.join(startupDir, 'agent-bus-watch.cmd'), path.join(path.dirname(path.dirname(CLI)), 'start-watch.cmd')];

  // .vbs 用 UTF-16LE 存：既支持中文路径，也能无窗口启动（cmd 批处理在这里会因代码页把路径读乱）
  const vbs = [
    'Set sh = CreateObject("WScript.Shell")',
    'Do',
    `  sh.Run """${process.execPath}"" ""${busCli}"" watch --project ""${project}"" --quiet", 0, True`,
    '  WScript.Sleep 5000',
    'Loop',
    '',
  ].join('\r\n');

  if (!enable) {
    let removed = 0;
    for (const f of [startupVbs, ...legacy]) {
      if (fs.existsSync(f)) { fs.rmSync(f); removed++; }
    }
    const q = spawnSync('schtasks', ['/Query', '/TN', TASK_NAME], { encoding: 'utf8' });
    if (q.status === 0) { spawnSync('schtasks', ['/Delete', '/TN', TASK_NAME, '/F'], { encoding: 'utf8' }); removed++; }
    console.log(removed ? '已取消开机自启' : '本来就没有开机自启');
    return 0;
  }

  fs.writeFileSync(vbsFile, '\uFEFF' + vbs, 'utf16le');
  for (const f of legacy) { if (fs.existsSync(f)) fs.rmSync(f); }
  fs.mkdirSync(startupDir, { recursive: true });
  fs.writeFileSync(startupVbs, '\uFEFF' + vbs, 'utf16le');

  console.log('✅ 已登记开机自启（启动文件夹 · 无窗口 · 崩溃自动重启）');
  console.log(`   ${startupVbs}`);
  console.log(`   它直接跑：node "${busCli}" watch --project "${project}"`);
  return 0;
}
