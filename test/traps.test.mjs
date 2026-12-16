// 负面知识：带 trap 标记的结论单独成段、保留更久
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderDigest } from '../src/brief.mjs';

test('renderDigest lists traps even when older than the 48h window', () => {
  const now = Date.now();
  const H = 3600 * 1000;
  const events = [
    { ts: now - 10 * 24 * H, agent: 'dsh', kind: 'note', trap: true, text: '坑：PowerShell 的 Compress-Archive 会写出反斜杠路径' },
    { ts: now - 2 * H, agent: 'workbuddy', kind: 'assistant', text: '刚写完商品页' },
    { ts: now - 1 * H, agent: 'workbuddy', kind: 'assistant', text: '检查文案' },
    { ts: now - 0.5 * H, agent: 'workbuddy', kind: 'assistant', text: '准备交付' },
  ];
  const out = renderDigest({ events, viewer: 'both', project: 'D:/p', now, hours: 48, stamp: false });
  assert.match(out.body, /已知的坑（30 天内，不删）/);
  assert.match(out.body, /Compress-Archive/);
});

test('renderDigest hides traps older than 30 days', () => {
  const now = Date.now();
  const H = 3600 * 1000;
  const events = [
    { ts: now - 40 * 24 * H, agent: 'dsh', kind: 'note', trap: true, text: '坑：很久以前的坑' },
    { ts: now - 2 * H, agent: 'workbuddy', kind: 'assistant', text: 'a' },
    { ts: now - 1 * H, agent: 'workbuddy', kind: 'assistant', text: 'b' },
    { ts: now - 0.5 * H, agent: 'workbuddy', kind: 'assistant', text: 'c' },
  ];
  const out = renderDigest({ events, viewer: 'both', project: 'D:/p', now, hours: 48, stamp: false });
  assert.doesNotMatch(out.body, /很久以前的坑/);
});
