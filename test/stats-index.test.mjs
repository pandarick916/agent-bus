// stats 的交付/卡片计数：索引可用时结果必须与全量读一致；索引缺失时自动回退
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendEvents, buildIndex, readEvents, readEventsIndexed, countIndexedKind } from '../src/store.mjs';

test('delivered/card counts from index match a full scan', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-stats-'));
  try {
    const now = Date.now();
    appendEvents(dir, [
      { id: 'a', ts: now - 3000, agent: 'dsh', kind: 'note', text: '交差：前端完成了' },
      { id: 'b', ts: now - 2000, agent: 'dsh', kind: 'note', text: '普通记录' },
      { id: 'c', ts: now - 1000, agent: 'dsh', kind: 'note', text: '交差：后端也完成了' },
      { id: 'd', ts: now - 500, agent: 'dsh', kind: 'card', text: 'card' },
      { id: 'e', ts: now - 400, agent: 'dsh', kind: 'card', text: 'card' },
    ]);
    const all = readEvents(dir);
    const fullDelivered = all.filter((e) => e.kind === 'note' && /^交差：/.test(e.text || '')).length;
    const fullCards = all.filter((e) => e.kind === 'card').length;
    const notes = readEventsIndexed(dir, (ts, kind) => kind === 4);
    const delivered = notes.filter((e) => /^交差：/.test(e.text || '')).length;
    const cards = countIndexedKind(dir, 'card');
    assert.equal(delivered, fullDelivered);
    assert.equal(cards, fullCards);
    assert.equal(delivered, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
