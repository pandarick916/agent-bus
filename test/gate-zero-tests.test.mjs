// gate：exit 0 但 0 个用例 = 假通过，必须拦下（引号被 shell 改写时会出现）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runGate } from '../src/gate.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, '..', 'bin', 'bus.mjs');

test('gate rejects a command that exits 0 without running any test', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-gate0-'));
  try {
    spawnSync(process.execPath, [cli, 'init', '--project', dir, '--no-daemon', '--no-wb'], { encoding: 'utf8' });
    fs.writeFileSync(path.join(dir, 'out.txt'), 'ok');

    // 在 node --test 里跑测试时，子进程会继承 NODE_TEST_CONTEXT 变成测试 worker，输出格式不同；
    // 这里清掉它，模拟用户在普通终端里跑 gate 的环境。
    const saved = process.env.NODE_TEST_CONTEXT;
    delete process.env.NODE_TEST_CONTEXT;
    let result;
    try {
      result = runGate({
        project: dir,
        claim: 'fake pass should be blocked',
        files: ['out.txt'],
        cmds: [`node --test ${path.join(dir, 'none')}/*.test.mjs`],
        writeNote: false,
      });
    } finally {
      if (saved !== undefined) process.env.NODE_TEST_CONTEXT = saved;
    }
    assert.equal(result.ok, false, 'gate should fail');
    assert.match(result.reasons.join('\n'), /没有执行任何测试/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
