// 系统噪声（定时提醒、任务完成通知）不该占据接力条的「停在哪」，也不该占摘要名额
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeRelay } from '../src/relay.mjs';
import { isNoiseText } from '../src/brief.mjs';

test('isNoiseText recognises scheduler and task notifications', () => {
  assert.equal(isNoiseText('[SCHEDULE REMINDER BATCH] This is a scheduled message'), true);
  assert.equal(isNoiseText('<task-notification> <task-id>X</task-id>'), true);
  assert.equal(isNoiseText('<system-reminder>...'), true);
  assert.equal(isNoiseText('2.2.21 已就绪：投影层相似合并'), false);
});

test('computeRelay ignores noise when choosing the last meaningful stop point', () => {
  const now = Date.now();
  const events = [
    { ts: now - 60000, agent: 'dsh', kind: 'note', text: '2.2.21 已发并同步 GitHub' },
    { ts: now - 30000, agent: 'dsh', kind: 'user', text: '[SCHEDULE REMINDER BATCH] This is a scheduled message' },
    { ts: now - 10000, agent: 'workbuddy', kind: 'user', text: '<task-notification> <status>completed</status>' },
  ];
  const relay = computeRelay(events, { now });
  assert.match(relay.stoppedAt, /2\.2\.21 已发并同步 GitHub/);
  assert.doesNotMatch(relay.stoppedAt, /SCHEDULE REMINDER|task-notification/);
});
