// status --fast：跳过会话扫描，sessions 用 -1 表示“未统计”
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, '..', 'bin', 'bus.mjs');
const run = (args, cwd) => execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8', stdio: 'pipe', cwd });

test('status --fast skips session scan', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-fast-'));
  try {
    run(['init', '--project', dir, '--no-daemon', '--no-wb'], dir);
    const out = run(['status', '--project', dir, '--fast'], dir);
    assert.match(out, /已跳过（--fast）/, '应提示会话统计已跳过');

    const full = run(['status', '--project', dir], dir);
    assert.doesNotMatch(full, /已跳过/, '不加 --fast 时应统计会话');
    assert.match(full, /DSH \d+ · WorkBuddy \d+/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
