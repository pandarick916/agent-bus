// 价值分层：结论/接力保留更久（7 天），对话与工具只留当前窗口（48h）
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderDigest } from '../src/brief.mjs';

test('renderDigest keeps recent conclusions beyond the 48h window but drops old tool noise', () => {
  const now = Date.now();
  const H = 3600 * 1000;
  const events = [
    { ts: now - 5 * 24 * H, agent: 'dsh', kind: 'note', text: '结论：gate 必须要有文件证据' },
    { ts: now - 5 * 24 * H, agent: 'dsh', kind: 'tool', tool: 'write', files: ['D:/p/old.md'], text: '' },
    { ts: now - 2 * H, agent: 'workbuddy', kind: 'assistant', text: '刚写完商品页' },
    { ts: now - 1 * H, agent: 'workbuddy', kind: 'assistant', text: '正在检查文案' },
    { ts: now - 0.5 * H, agent: 'workbuddy', kind: 'assistant', text: '准备交付' },
  ];
  const out = renderDigest({ events, viewer: 'both', project: 'D:/p', now, hours: 48, stamp: false });
  assert.match(out.body, /结论：gate 必须要有文件证据/, '5 天前的结论应保留在「更早的结论」');
  assert.doesNotMatch(out.body, /old\.md/, '5 天前的工具记录不应出现');
});
