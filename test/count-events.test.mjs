// countEvents 必须只数行、不解析，且末行无换行也要算上
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { countEvents, readEvents } from '../src/store.mjs';

test('countEvents matches real line count including trailing partial line', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-count-'));
  try {
    const ev = (i) => JSON.stringify({ id: `e:${i}`, ts: Date.now(), agent: 'dsh', kind: 'note', text: 'x'.repeat(50) });
    // 正常结尾
    fs.writeFileSync(path.join(dir, 'events.ndjson'), [1, 2, 3].map(ev).join('\n') + '\n', 'utf8');
    assert.equal(countEvents(dir), 3);
    assert.equal(countEvents(dir), readEvents(dir).length);

    // 末行没有换行
    fs.writeFileSync(path.join(dir, 'events.ndjson'), [1, 2].map(ev).join('\n'), 'utf8');
    assert.equal(countEvents(dir), 2);

    // 空文件
    fs.writeFileSync(path.join(dir, 'events.ndjson'), '', 'utf8');
    assert.equal(countEvents(dir), 0);

    // 不存在
    fs.rmSync(path.join(dir, 'events.ndjson'));
    assert.equal(countEvents(dir), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
