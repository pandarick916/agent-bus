// 集成测试：init 生成的「同步一次.cmd」必须带运行时兜底，换目录也不至于失效
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, '..', 'bin', 'bus.mjs');

test('init writes a sync script with runtime fallback', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-sync-'));
  try {
    execFileSync(process.execPath, [cli, 'init', '--project', dir, '--no-daemon', '--no-wb'], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
    const file = path.join(dir, '.agent-bus', '同步一次.cmd');
    assert.ok(fs.existsSync(file), '同步一次.cmd 应该生成');
    const body = fs.readFileSync(file, 'utf8');
    assert.match(body, /set "BUS=/, '应把运行时路径写进 BUS 变量');
    assert.match(body, /%USERPROFILE%\\\.agent-bus\\bin\\bus\.mjs/, '应有用户目录兜底路径');
    assert.match(body, /if not exist "%BUS%"/, '运行时应先检查存在');
    assert.match(body, /capture/);
    assert.match(body, /brief/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
