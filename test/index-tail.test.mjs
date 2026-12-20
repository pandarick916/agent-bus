// 索引的“尾部优先”读取：窗口过滤只依赖索引头几字节，不需要解析整份索引
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendEvents, buildIndex, readEvents, readIndexTail } from '../src/store.mjs';

test('readIndexTail returns only records matching a time window and matches full scan', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-tail-'));
  try {
    const now = 1700000000000;
    const evs = [];
    for (let i = 0; i < 50; i++) {
      evs.push({ id: `e${i}`, ts: now - (50 - i) * 1000, agent: 'dsh', kind: 'note', text: `text ${i}` });
    }
    appendEvents(dir, evs);
    buildIndex(dir);
    const since = now - 5000;
    const tail = readIndexTail(dir, since);
    const expect = evs.filter((e) => e.ts >= since).map((e) => e.id);
    assert.deepEqual(tail.map((e) => e.id).reverse(), expect);
    assert.ok(tail.length < evs.length);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
