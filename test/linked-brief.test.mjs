// 父子工作空间：子空间里跑 brief，默认应能看到主空间（上级）的事件；--no-link 只看本空间。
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

test('child workspace brief includes parent events, --no-link excludes them', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-link-'));
  const parent = path.join(root, 'parent');
  const child = path.join(parent, 'child');
  fs.mkdirSync(child, { recursive: true });
  try {
    run(['init', '--project', parent, '--no-daemon', '--no-wb'], root);
    run(['init', '--project', child, '--no-daemon', '--no-wb'], root);
    run(['note', '父空间专属结论：P-ONLY-MARKER', '--project', parent], root);

    const merged = run(['brief', '--project', child, '--hours', '72'], root);
    assert.match(merged, /P-ONLY-MARKER/, '子空间 brief 应该看到父空间的事件');
    assert.match(merged, /合并 2 个空间/, '页脚应提示合并了几个空间');

    const only = run(['brief', '--project', child, '--hours', '72', '--no-link'], root);
    assert.doesNotMatch(only, /P-ONLY-MARKER/, '--no-link 时不应出现父空间事件');

    // 子空间的 BRIEF.md 也要带上主空间内容（WorkBuddy 读的是这个文件）
    run(['render', '--project', child], root);
    const briefFile = fs.readFileSync(path.join(child, '.agent-bus', 'BRIEF.md'), 'utf8');
    assert.match(briefFile, /P-ONLY-MARKER/, '子空间 BRIEF.md 应包含主空间事件');
    assert.match(briefFile, /合并空间/, 'BRIEF 头部应标注合并了哪些空间');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
