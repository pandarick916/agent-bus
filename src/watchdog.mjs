// 守护进程自护：每天低峰期重启一次，并在内存异常时兜底重启。
// 设计约束：
//  1. 纯函数判定（shouldRestart）便于测试，副作用集中在 restartSelf；
//  2. 重启前释放单实例锁，否则新进程会把自己当成"重复实例"退出；
//  3. 只在 tick 边界触发，避免打断正在进行的渲染。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const HOUR = 3600 * 1000;

/**
 * @param {object} o
 * @param {number} o.now          当前时间
 * @param {number} o.startedAt    进程启动时间
 * @param {object} o.cfg          config.json
 * @param {number} o.rssBytes     当前内存占用
 * @returns {{restart:boolean, reason:string}}
 */
export function shouldRestart({ now, startedAt, cfg = {}, rssBytes = 0 }) {
  if (cfg.restartDaily === false) return { restart: false, reason: 'disabled' };
  const uptimeH = (now - startedAt) / HOUR;
  const afterH = Number(cfg.restartAfterHours ?? 12);
  const hour = Number(cfg.restartHour ?? 4);
  const maxMb = Number(cfg.maxRssMb ?? 384);

  if (maxMb > 0 && rssBytes > maxMb * 1024 * 1024) {
    return { restart: true, reason: `rss ${Math.round(rssBytes / 1048576)}MB > ${maxMb}MB` };
  }
  if (uptimeH < afterH) return { restart: false, reason: 'young' };
  if (new Date(now).getHours() !== hour) return { restart: false, reason: 'off-hour' };
  return { restart: true, reason: `daily restart at ${hour}:00 (uptime ${uptimeH.toFixed(1)}h)` };
}

/** 释放锁 + 起新进程 + 退出。调用后本进程不再返回。 */
export function restartSelf({ project, intervalMs, busDir, cliPath, log = () => {} }) {
  const lock = path.join(busDir, 'watch.lock');
  try {
    const owner = Number(fs.readFileSync(lock, 'utf8').trim());
    if (owner === process.pid) fs.unlinkSync(lock);
  } catch { /* 没锁也继续 */ }
  try { fs.unlinkSync(path.join(busDir, 'watch.pid')); } catch { /* ignore */ }

  const child = spawn(
    process.execPath,
    [cliPath, 'watch', '--project', project, '--interval', String(intervalMs), '--quiet'],
    { detached: true, stdio: 'ignore', windowsHide: true, cwd: project },
  );
  child.unref();
  log(`[watchdog] 重启：pid ${process.pid} → ${child.pid}`);
  process.exit(0);
}
