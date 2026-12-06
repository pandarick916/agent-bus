// doctor --json：必须报出本子大小、BRIEF 新鲜度、专家登记状态
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, '..', 'bin', 'bus.mjs');

test('doctor --json reports store size, brief freshness and expert registration', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-doctor-'));
  try {
    execFileSync(process.execPath, [cli, 'init', '--project', dir, '--no-daemon', '--no-wb'], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
    execFileSync(process.execPath, [cli, 'note', '结论：doctor 测试', '--project', dir], {
      encoding: 'utf8',
      stdio: 'pipe',
    });

    const out = execFileSync(process.execPath, [cli, 'doctor', '--project', dir, '--json'], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
    const j = JSON.parse(out);
    assert.ok(Array.isArray(j.checks) && j.checks.length >= 8, '应该有足够多的检查项');
    const names = j.checks.map((c) => c.name).join('|');
    assert.match(names, /事件库可读/);
    assert.match(names, /事件库未超限/);
    assert.match(names, /BRIEF 新鲜/);
    assert.match(names, /专家已登记 marketplace/);

    const store = j.checks.find((c) => c.name === '事件库可读');
    assert.match(store.detail, /\d+ 条 · [\d.]+ MB/, '本子检查应报条数与体积');
    assert.equal(typeof j.bad, 'number');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
