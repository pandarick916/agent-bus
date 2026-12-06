// 使用统计：记录每次 CLI / MCP 调用，用来回答「这些能力到底有没有被用」。
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir } from './store.mjs';

export const USAGE_FILE = 'usage.jsonl';

export function usagePath(busDir) {
  return path.join(busDir, USAGE_FILE);
}

/** 记录一次调用。失败不影响主流程。 */
export function recordUsage(busDir, entry) {
  try {
    ensureDir(busDir);
    const line = JSON.stringify({
      ts: Date.now(),
      source: entry.source || 'cli',
      name: entry.name || 'unknown',
      ok: entry.ok !== false,
      agent: entry.agent || '',
    });
    fs.appendFileSync(usagePath(busDir), line + '\n', 'utf8');
  } catch { /* 统计失败不算错误 */ }
}

export function readUsage(busDir) {
  try {
    const text = fs.readFileSync(usagePath(busDir), 'utf8');
    return text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

/** 按天 / 按能力聚合。 */
export function usageStats(busDir, days = 7) {
  const since = Date.now() - days * 86400000;
  const rows = readUsage(busDir).filter((r) => r.ts >= since);
  const byName = new Map();
  const byDay = new Map();
  for (const r of rows) {
    byName.set(r.name, (byName.get(r.name) || 0) + 1);
    const d = new Date(r.ts);
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (!byDay.has(day)) byDay.set(day, {});
    const bucket = byDay.get(day);
    bucket[r.name] = (bucket[r.name] || 0) + 1;
  }
  return {
    days,
    total: rows.length,
    byName: Object.fromEntries([...byName.entries()].sort((a, b) => b[1] - a[1])),
    byDay: Object.fromEntries([...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0]))),
    mcpCalls: rows.filter((r) => r.source === 'mcp').length,
  };
}
