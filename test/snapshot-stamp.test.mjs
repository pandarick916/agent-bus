// 快照过期时 `bus snapshot --stamp` 必须说明：盖章只刷新指纹，不会重写版本号/技能列表（那些要 DSH 重导）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, '..', 'bin', 'bus.mjs');
const snapFile = path.join(here, '..', 'data', 'dsh-capabilities.json');

test('snapshot --stamp warns that it only refreshes the fingerprint when the snapshot is stale', () => {
  const before = fs.existsSync(snapFile) ? fs.readFileSync(snapFile, 'utf8') : null;
  assert.ok(before, '仓库应已有 data/dsh-capabilities.json（若被删则本用例跳过）');
  let parsed;
  try { parsed = JSON.parse(before); } catch { parsed = null; }
  if (!parsed) return;
  try {
    // 故意把指纹弄旧，模拟「已过期」
    const stale = { ...parsed, _fingerprint: 'stale-fingerprint-for-test' };
    fs.writeFileSync(snapFile, JSON.stringify(stale, null, 2) + '\n', 'utf8');
    const out = execFileSync(process.execPath, [cli, 'snapshot', '--project', here, '--stamp'], {
      encoding: 'utf8', stdio: 'pipe',
    });
    assert.match(out, /已盖章/, '应输出盖章结果');
    assert.match(out, /只更新了指纹/, '过期时盖章应明确提示只刷新指纹');
  } finally {
    fs.writeFileSync(snapFile, before, 'utf8');
  }
});
