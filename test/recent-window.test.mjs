// 最近窗口读取：窗口覆盖够旧（≥24h）时只读尾部；覆盖不够时命令应回退全量（这里验证数据与判定条件）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendEvents, readEventsRecent } from '../src/store.mjs';

test('readEventsRecent returns the newest events only and keeps chronological order', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-recent-'));
  try {
    const now = Date.now();
    const evs = [];
    for (let i = 0; i < 2000; i++) {
      evs.push({ id: `e${i}`, ts: now - (2000 - i) * 1000, agent: 'dsh', kind: 'assistant', session: 's', text: `t${i}` });
    }
    appendEvents(dir, evs);
    const recent = readEventsRecent(dir, 64 * 1024);
    assert.ok(recent.length > 0 && recent.length < evs.length, '窗口应只读尾部');
    assert.equal(recent[recent.length - 1].id, 'e1999', '最后一条应是最新事件');
    assert.equal(recent[0].id, `e${2000 - recent.length}`, '应连续取到窗口起点之后的全部事件');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
