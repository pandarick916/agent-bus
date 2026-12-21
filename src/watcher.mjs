// 廉价轮询守护：主项目 15 秒一轮，其它工作区 60 秒一轮；有变化才增量读、才重算摘要。
// 关键性能约束：主 tick 只做「stat + 少量增量解析」，重活（简报/卡片/PEERS）放到 5 分钟或独立循环里。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { capture } from './capture.mjs';
import {
  appendEvents, ensureDir, loadConfig, loadState, loadStateCached,
  pruneBackups, pruneEvents, readEvents, readEventsRecent, saveStateCached,
} from './store.mjs';
import { renderAll } from './render.mjs';
import { pendingCardEvents } from './sessions.mjs';
import { ensureMcp } from './repair.mjs';
import { eventsDir } from './linked.mjs';
import { ensureAll } from './workbuddy.mjs';
import { shouldRestart, restartSelf } from './watchdog.mjs';
import { readRegistry } from './registry.mjs';

const MAIN_INTERVAL_MS = 15000;     // 主项目抓痕迹
const OTHERS_INTERVAL_MS = 60000;   // 其它工作区
const BRIEF_INTERVAL_MS = 5 * 60 * 1000;
const REPAIR_INTERVAL_MS = 30 * 60 * 1000;
const PRUNE_INTERVAL_MS = 10 * 60 * 1000;
const HEARTBEAT_INTERVAL_MS = 20000;
const RENDER_COOLDOWN_MS = 3000;
const MAX_STORE_BYTES = 64 * 1024 * 1024;

export function pidFile(busDir) {
  return path.join(busDir, 'watch.pid');
}

export function isAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

export function readPid(busDir) {
  try {
    const n = Number(fs.readFileSync(pidFile(busDir), 'utf8').trim());
    return Number.isFinite(n) ? n : null;
  } catch { return null; }
}

function ensureCards(busDir, quiet) {
  try {
    // 只读最近窗口：卡片在会话闲置 10 分钟后才会落库，超期会话不可能再产生新卡。
    // 若最近窗口还覆盖不到 24 小时（首次/长时间未跑），退回全量扫描，避免漏卡。
    const events = readEventsRecent(busDir, 2 * 1024 * 1024);
    const oldest = events.length ? (events[0].ts || 0) : Date.now();
    if (Date.now() - oldest < 24 * 3600000) {
      return ensureCardsFrom(readEvents(busDir), busDir, quiet);
    }
    return ensureCardsFrom(events, busDir, quiet);
  } catch { return 0; }
}

function ensureCardsFrom(events, busDir, quiet) {
  try {
    const cards = pendingCardEvents(events);
    if (!cards.length) return 0;
    appendEvents(busDir, cards);
    if (!quiet) console.log(`[agent-bus] 钀藉簱 ${cards.length} 寮犱細璇濆崱`);
    return cards.length;
  } catch { return 0; }
}

/** 事件库瘦身 + 旧备份清理（按体积兜底缩窗口 30 → 14 → 7 天）。 */
function maintainProject(busDir, cfg, log) {
  try {
    const evFile = path.join(busDir, 'events.ndjson');
    let sz = fs.statSync(evFile).size;
    for (const d of [Number(cfg.retentionDays) || 30, 14, 7]) {
      if (sz <= MAX_STORE_BYTES) break;
      const pr = pruneEvents(busDir, d);
      sz = fs.statSync(evFile).size;
      if (pr.pruned) {
        const st = loadState(busDir);
        st.seen = [];
        saveStateCached(busDir, st);
        log(`事件库超 ${Math.round(MAX_STORE_BYTES / 1048576)}MB，缩到 ${d} 天：${pr.before} → ${pr.after} 条`);
      }
    }
    const b = pruneBackups(busDir, Number(cfg.backupDays) || 14);
    if (b.count) log(`清理旧备份 ${b.count} 个`);
  } catch { /* 库不存在就跳过 */ }
}

export function startWatch({ project, intervalMs, quiet = false, once = false }) {
  const busDir = path.join(project, loadConfig(project)?.busDir || '.agent-bus');
  ensureDir(busDir);
  const lock = path.join(busDir, 'watch.lock');

  if (!once) {
    try {
      const fd = fs.openSync(lock, 'wx');
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
    } catch {
      let owner = null;
      try { owner = Number(fs.readFileSync(lock, 'utf8').trim()); } catch { owner = null; }
      if (owner && owner !== process.pid && isAlive(owner)) {
        console.log(`[agent-bus] 守护已在运行（pid ${owner}），本进程退出`);
        return;
      }
      try { fs.writeFileSync(lock, String(process.pid)); } catch { /* ignore */ }
    }
  }
  fs.writeFileSync(pidFile(busDir), String(process.pid), 'utf8');

  const log = (...a) => { if (!quiet) console.log(...a); };
  const ownsLock = () => {
    try { return Number(fs.readFileSync(lock, 'utf8').trim()) === process.pid; } catch { return false; }
  };
  const release = () => {
    if (!ownsLock()) return;
    try { fs.unlinkSync(lock); } catch { /* ignore */ }
    try { fs.unlinkSync(pidFile(busDir)); } catch { /* ignore */ }
  };

  const busCli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'bus.mjs');
  const startedAt = Date.now();
  const sweepMs = Math.max(Number(intervalMs) || MAIN_INTERVAL_MS, 1000);
  let running = false;
  let othersRunning = false;
  let lastBrief = 0;
  let lastRender = 0;
  let lastRepair = 0;
  let lastPrune = 0;
  let lastHeartbeat = 0;
  let avgTickMs = 0;
  let ticks = 0;
  let renders = 0;
  let dirty = false;
  let entryWrites = 0;
  let repairs = 0;
  let lastRenderMs = 0;

  const render = (r, forceBrief = false) => {
    const cfg = loadConfig(project);
    if (!cfg) return;
    const r0 = Date.now();
    const wantBrief = forceBrief || Date.now() - lastBrief > BRIEF_INTERVAL_MS;
    if (wantBrief) {
      ensureCards(busDir, quiet);
      lastBrief = Date.now();
    }
    const out = renderAll(project, cfg, Date.now(), { writeBrief: wantBrief, entryMinIntervalMs: 120000 });
    lastRenderMs = Date.now() - r0;
    if (out.throttled) { dirty = true; return; }
    lastRender = Date.now();
    dirty = false;
    renders++;
    const changed = [out.agentsMd, out.claudeMd, out.workbuddyMemory].filter((x) => x?.changed).length;
    if (changed) entryWrites++;
    if (r?.captured || changed) {
      log(`[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] +${r?.captured || 0} 事件, ${changed} 处注入更新`);
    }
  };

  // 主循环：只碰主项目
  const tick = () => {
    if (running) return;
    running = true;
    ticks++;
    const tickStart = Date.now();
    try {
      const cfg = loadConfig(project);
      if (!cfg) return;
      const state = loadStateCached(busDir);
      const t0 = Date.now();
      const r = capture(project, state, eventsDir(project), {});
      const ms = Date.now() - t0;
      if (r.changed || r.captured) saveStateCached(busDir, state);

      if (Date.now() - lastHeartbeat > HEARTBEAT_INTERVAL_MS) {
        lastHeartbeat = Date.now();
        const dur = Date.now() - tickStart;
        avgTickMs = avgTickMs ? Math.round(avgTickMs * 0.8 + dur * 0.2) : dur;
        try {
          fs.writeFileSync(
            path.join(busDir, 'watch.heartbeat.json'),
            JSON.stringify({
              ts: Date.now(), captured: r.captured || 0, changed: !!r.changed,
              ms, capMs: ms, renderMs: lastRenderMs, avgMs: avgTickMs, ticks, renders, entryWrites, repairs,
            }),
            'utf8',
          );
        } catch { /* ignore */ }
      }

      if (Date.now() - lastRepair > REPAIR_INTERVAL_MS) {
        lastRepair = Date.now();
        try {
          const rp = ensureMcp(project, busCli, { adoptOnlySelf: true });
          if (rp.action === 'foreign') {
            log(`[agent-bus] 全局 MCP 注册由 ${rp.reason.replace('注册由 ', '').replace(' 管理', '')} 管理，跳过`);
          } else if (rp.action === 'restored' || rp.action === 'created') {
            repairs++;
            log(`[agent-bus] MCP 注册被冲掉，已自动补回（${rp.action}）`);
          }
          const sk = ensureAll({ force: false });
          if (!sk.ok) log('[agent-bus] WorkBuddy 技能/专家有缺失，跑 bus repair 可补');
        } catch { /* ignore */ }
      }

      if (Date.now() - lastPrune > PRUNE_INTERVAL_MS) {
        lastPrune = Date.now();
        maintainProject(busDir, cfg, log);
      }

      if (process.env.AGENT_BUS_DEBUG) log(`[tick] captured=${r.captured || 0} ms=${ms}`);

      const briefDue = Date.now() - lastBrief > BRIEF_INTERVAL_MS;
      if (!r.captured && !r.changed) {
        if (briefDue && Date.now() - lastRender >= RENDER_COOLDOWN_MS) { render({}, true); return; }
        if (dirty && Date.now() - lastRender >= RENDER_COOLDOWN_MS) render({});
        return;
      }
      if (Date.now() - lastRender < RENDER_COOLDOWN_MS) { dirty = true; return; }
      render(r);
    } catch (err) {
      if (!quiet) console.error('[agent-bus] 同步失败:', err?.message || err);
    } finally {
      running = false;
      // 自护：每天低峰期或内存超限时换一次进程（重启无感：锁已释放，新进程立即接管）
      if (!once) {
        try {
          const cfg = loadConfig(project) || {};
          const d = shouldRestart({ now: Date.now(), startedAt, cfg, rssBytes: process.memoryUsage().rss });
          if (d.restart) restartSelf({ project, intervalMs: sweepMs, busDir, cliPath: busCli, log });
        } catch { /* 自护失败不影响主流程 */ }
      }
    }
  };

  // 低频循环：其它已登记工作区
  const sweepOthers = () => {
    if (othersRunning) return;
    othersRunning = true;
    try {
      const others = readRegistry()
        .filter((p) => path.resolve(p).toLowerCase() !== path.resolve(project).toLowerCase());
      for (const p of others) {
        try {
          const c = loadConfig(p);
          if (!c) continue;
          const dir = path.resolve(p, c.busDir || '.agent-bus');
          const st = loadStateCached(dir);
          const rr = capture(p, st, dir, {});
          if (rr.changed || rr.captured) {
            saveStateCached(dir, st);
            renderAll(p, c, Date.now(), { writeBrief: false, entryMinIntervalMs: 300000, skipWorkbuddy: true });
          }
          maintainProject(dir, c, log);
        } catch { /* 单个工作区失败不影响主流程 */ }
      }
    } catch { /* ignore */ } finally {
      othersRunning = false;
    }
  };

  tick();
  if (once) {
    release();
    return;
  }

  const mainTimer = setInterval(tick, sweepMs);
  const othersTimer = setInterval(sweepOthers, OTHERS_INTERVAL_MS);

  const stop = () => {
    clearInterval(mainTimer);
    clearInterval(othersTimer);
    release();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.on('exit', release);

  log(`agent-bus 守护已启动：主项目每 ${Math.round(sweepMs / 1000)}s，其它工作区每 ${OTHERS_INTERVAL_MS / 1000}s`);
}
