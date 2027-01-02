// 守护停止时：verify 的「守护心跳正常」应显示「已停 N 小时」并给出 bus init 命令（而不是显示一个毫秒级的心跳时间）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, '..', 'bin', 'bus.mjs');

test('verify explains a stopped daemon in hours and tells how to restart it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-verify-'));
  try {
    execFileSync(process.execPath, [cli, 'init', '--project', dir, '--no-daemon', '--no-wb'], { encoding: 'utf8', stdio: 'pipe' });
    const hb = { ts: Date.now() - 3 * 3600000, ms: 5, ticks: 1 };
    fs.writeFileSync(path.join(dir, '.agent-bus', 'watch.heartbeat.json'), JSON.stringify(hb), 'utf8');
    let out = '';
    try {
      out = execFileSync(process.execPath, [cli, 'verify', '--project', dir], { encoding: 'utf8', stdio: 'pipe' });
    } catch (e) {
      out = String(e.stdout || '') + String(e.stderr || '');
    }
    assert.match(out, /已停 3 小时/);
    assert.match(out, /bus (init --project|stop 后重新 bus init)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
