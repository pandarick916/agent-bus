// 投影层相似合并：同一侧、相邻、内容高度重合的记录并成一条（不动原始库）
import test from 'node:test';
import assert from 'node:assert/strict';
import { collapseSimilar, textSimilar } from '../src/brief.mjs';

test('textSimilar matches near-duplicate Chinese sentences but not unrelated ones', () => {
  assert.equal(textSimilar('正在写商品页的第三版文案', '正在写商品页的第四版文案'), true);
  assert.equal(textSimilar('正在写商品页', '今天要给甲油胶写描述'), false);
});

test('collapseSimilar merges consecutive near-duplicates and keeps the count', () => {
  const rows = [
    { kind: 'assistant', agent: 'workbuddy', ts: 1, text: '上传了 3 张 Pinterest 卡片，全部 200' },
    { kind: 'assistant', agent: 'workbuddy', ts: 2, text: '上传了 3 张 Pinterest 卡片，全部 200 OK' },
    { kind: 'assistant', agent: 'workbuddy', ts: 3, text: '今天天气不错' },
    { kind: 'note', agent: 'dsh', ts: 4, text: '上传了 3 张 Pinterest 卡片，全部 200' },
  ];
  const out = collapseSimilar(rows);
  assert.equal(out.length, 3, '前两条应被合并');
  assert.match(out[0].text, /同类 ×2/);
  assert.equal(out[1].text, '今天天气不错');
  assert.equal(out[2].text.includes('同类'), false, '不同 kind 不合并');
});
