// 事件索引：按窗口过滤的后台读，结果必须与全量过滤一致；索引缺失/过期时自动重建
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendEvents, buildIndex, readEvents, readEventsIndexed, INDEX_FILE } from '../src/store.mjs';

test('indexed read matches full read and survives appends + missing index', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-idx-'));
  try {
    const now = Date.now();
    appendEvents(dir, [
      { id: 'a', ts: now - 1000, agent: 'dsh', kind: 'note', text: 'old note', trap: true },
      { id: 'b', ts: now - 500, agent: 'workbuddy', kind: 'assistant', text: 'hi' },
    ]);
    buildIndex(dir);
    assert.ok(fs.existsSync(path.join(dir, INDEX_FILE)), 'index file should exist');

    // 增量：索引存在时追加，偏移必须继续正确
    appendEvents(dir, [{ id: 'c', ts: now - 100, agent: 'dsh', kind: 'note', text: 'new note' }]);

    const pickAll = () => true;
    const viaIndex = readEventsIndexed(dir, pickAll);
    const full = readEvents(dir);
    assert.deepEqual(viaIndex.map((e) => e.id), full.map((e) => e.id), '索引读取与全量一致');

    const onlyTraps = readEventsIndexed(dir, (ts, kind, agent, trap) => trap === 1);
    assert.deepEqual(onlyTraps.map((e) => e.id), ['a']);

    // 删掉索引 → 自动重建
    fs.rmSync(path.join(dir, INDEX_FILE));
    const again = readEventsIndexed(dir, pickAll);
    assert.deepEqual(again.map((e) => e.id), full.map((e) => e.id));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
