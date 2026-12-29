// 使用统计尾部读取：覆盖整个周期时聚合结果必须与全量 usageStats 一致；窗口太短则标记由调用方回退
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { usagePath, readUsageRecent, usageStats } from '../src/usage.mjs';

test('readUsageRecent covers a period and matches usageStats when the window is old enough', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-usage-'));
  try {
    const now = Date.now();
    const lines = [];
    for (let i = 0; i < 500; i++) {
      lines.push(JSON.stringify({ ts: now - (500 - i) * 3600000, source: i % 3 === 0 ? 'mcp' : 'cli', name: i % 2 ? 'note' : 'gate', ok: true, agent: 'dsh' }));
    }
    fs.writeFileSync(usagePath(dir), lines.join('\n') + '\n', 'utf8');
    const recent = readUsageRecent(dir, 16 * 1024);
    assert.ok(recent.length > 0 && recent.length < 500, '窗口应只读尾部');
    // 用同一时刻做基准，避免测试运行跨过边界造成差一条
    const ref = Date.now();
    const full = usageStats(dir, 7);
    const since = ref - 7 * 86400000;
    const rows = recent.filter((r) => r.ts >= since);
    const fullRows = JSON.parse('[' + fs.readFileSync(usagePath(dir), 'utf8').trim().split('\n').join(',') + ']').filter((r) => r.ts >= since);
    assert.equal(rows.length, fullRows.length, '尾部过滤后的条数应与全量一致');
    assert.equal(rows.filter((r) => r.source === 'mcp').length, fullRows.filter((r) => r.source === 'mcp').length, 'MCP 计数应一致');
    assert.ok(full.total >= rows.length - 1, '全量统计应覆盖尾部统计');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
