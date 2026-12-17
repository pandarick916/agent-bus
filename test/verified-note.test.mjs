// 记忆的信任层：gate 通过后写入的事件带 verified: true，摘要里标「✅已验」
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runGate } from '../src/gate.mjs';
import { renderDigest } from '../src/brief.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, '..', 'bin', 'bus.mjs');

test('runGate marks the completion note as verified, and digest shows the badge', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-ver-'));
  try {
    spawnSync(process.execPath, [cli, 'init', '--project', dir, '--no-daemon', '--no-wb'], { encoding: 'utf8' });
    fs.writeFileSync(path.join(dir, 'out.txt'), 'ok');
    const r = runGate({
      project: dir, claim: 'verified note test', files: ['out.txt'], cmds: ['node -e "process.exit(0)"'], writeNote: true,
    });
    assert.equal(r.ok, true);

    const store = fs.readFileSync(path.join(dir, '.agent-bus', 'events.ndjson'), 'utf8')
      .split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const note = store.find((e) => e.kind === 'note' && e.verified === true);
    assert.ok(note, 'gate 应写入 verified:true 的 note');

    const digest = renderDigest({ events: store, viewer: 'both', project: dir, hours: 48, stamp: false });
    assert.match(digest.body, /✅已验/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
