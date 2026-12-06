// 迁移测试：子空间历史事件能并入根空间库，且不删除子空间数据。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, '..', 'bin', 'bus.mjs');
const run = (args, cwd) =>
  execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8', stdio: 'pipe', cwd });

test('link-root merges child events into root without deleting child data', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-root-'));
  const root = path.join(base, 'root');
  const child = path.join(root, 'child');
  fs.mkdirSync(child, { recursive: true });
  try {
    run(['init', '--project', root, '--no-daemon', '--no-wb'], base);
    run(['init', '--project', child, '--no-daemon', '--no-wb'], base);

    // 造一条“历史遗留”数据：直接写进子空间库（模拟迁移前）
    const legacy = { id: 'legacy:1', ts: Date.now() - 1000, agent: 'dsh', session: 's', kind: 'note', text: 'LEGACY-CHILD-MARKER' };
    fs.appendFileSync(path.join(child, '.agent-bus', 'events.ndjson'), JSON.stringify(legacy) + '\n', 'utf8');

    const out = run(['link-root', '--project', child], base);
    assert.match(out, /合并完成/, '应报告合并完成');

    const rootEvents = fs.readFileSync(path.join(root, '.agent-bus', 'events.ndjson'), 'utf8');
    assert.match(rootEvents, /LEGACY-CHILD-MARKER/, '根库应包含子空间历史事件');

    const childEvents = fs.readFileSync(path.join(child, '.agent-bus', 'events.ndjson'), 'utf8');
    assert.match(childEvents, /LEGACY-CHILD-MARKER/, '子空间原文件不应被删除');

    // 幂等：再跑一次不应重复
    const before = fs.readFileSync(path.join(root, '.agent-bus', 'events.ndjson'), 'utf8').split('\n').filter(Boolean).length;
    run(['link-root', '--project', child], base);
    const after = fs.readFileSync(path.join(root, '.agent-bus', 'events.ndjson'), 'utf8').split('\n').filter(Boolean).length;
    assert.equal(after, before, '重复迁移不应增加事件');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
