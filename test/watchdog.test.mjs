// 守护自护（watchdog）回归：只测纯函数判定，重启副作用不测。
import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldRestart } from '../src/watchdog.mjs';

const H = 3600 * 1000;
const at = (h) => new Date(2026, 10, 28, h, 0, 0).getTime(); // 本地时间 2026-11-28 h:00

test('年轻进程不重启（即使到了低峰时段）', () => {
  const now = at(4);
  const r = shouldRestart({ now, startedAt: now - 2 * H, cfg: {}, rssBytes: 60 * 1024 * 1024 });
  assert.equal(r.restart, false);
  assert.equal(r.reason, 'young');
});

test('满 12 小时 + 低峰时段 4 点 → 重启', () => {
  const now = at(4);
  const r = shouldRestart({ now, startedAt: now - 13 * H, cfg: {}, rssBytes: 60 * 1024 * 1024 });
  assert.equal(r.restart, true);
  assert.match(r.reason, /daily restart/);
});

test('满时长但不在低峰时段 → 不重启', () => {
  const now = at(14);
  const r = shouldRestart({ now, startedAt: now - 30 * H, cfg: {}, rssBytes: 60 * 1024 * 1024 });
  assert.equal(r.restart, false);
  assert.equal(r.reason, 'off-hour');
});

test('内存超限 → 立刻重启，不看时段', () => {
  const now = at(14);
  const r = shouldRestart({ now, startedAt: now - 1 * H, cfg: { maxRssMb: 100 }, rssBytes: 200 * 1024 * 1024 });
  assert.equal(r.restart, true);
  assert.match(r.reason, /rss/);
});

test('显式关闭后永不重启', () => {
  const now = at(4);
  const r = shouldRestart({ now, startedAt: now - 100 * H, cfg: { restartDaily: false }, rssBytes: 900 * 1024 * 1024 });
  assert.equal(r.restart, false);
  assert.equal(r.reason, 'disabled');
});

test('自定义时段与阈值生效', () => {
  const now = at(2);
  const cfg = { restartHour: 2, restartAfterHours: 6, maxRssMb: 200 };
  const r = shouldRestart({ now, startedAt: now - 7 * H, cfg, rssBytes: 50 * 1024 * 1024 });
  assert.equal(r.restart, true);
});
