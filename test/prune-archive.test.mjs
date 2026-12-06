// 归档而不是丢弃：超期事件应从主库移到 events.archive.ndjson，历史不丢。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pruneEvents } from '../src/store.mjs';

test('pruneEvents archives removed events instead of dropping them', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-prune-'));
  try {
    const now = Date.now();
    const old = { id: 'old:1', ts: now - 60 * 86400000, agent: 'dsh', kind: 'message', text: 'OLD-EVENT' };
    const note = { id: 'note:1', ts: now - 60 * 86400000, agent: 'dsh', kind: 'note', text: 'OLD-NOTE-KEPT' };
    const fresh = { id: 'new:1', ts: now, agent: 'dsh', kind: 'message', text: 'FRESH' };
    fs.writeFileSync(
      path.join(dir, 'events.ndjson'),
      [old, note, fresh].map((e) => JSON.stringify(e)).join('\n') + '\n',
      'utf8',
    );

    const r = pruneEvents(dir, 30);
    assert.equal(r.pruned, 1, '只有一条超期普通事件被移出');
    assert.equal(r.archived, 1);

    const main = fs.readFileSync(path.join(dir, 'events.ndjson'), 'utf8');
    assert.doesNotMatch(main, /OLD-EVENT/, '主库不应再有超期事件');
    assert.match(main, /OLD-NOTE-KEPT/, 'note 永远保留');
    assert.match(main, /FRESH/);

    const archive = fs.readFileSync(path.join(dir, 'events.archive.ndjson'), 'utf8');
    assert.match(archive, /OLD-EVENT/, '超期事件应进归档文件');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
