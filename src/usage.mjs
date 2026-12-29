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

/** 只读 usage.jsonl 的尾部（按字节）：返回解析后的记录，按时间升序。覆盖不到窗口时由调用方决定是否回退全量。 */
export function readUsageRecent(busDir, maxBytes = 2 * 1024 * 1024) {
  const file = usagePath(busDir);
  let stat;
  try { stat = fs.statSync(file); } catch { return []; }
  const start = Math.max(0, stat.size - maxBytes);
  let text;
  try {
    const fd = fs.openSync(file, 'r');
    const len = stat.size - start;
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, start);
    fs.closeSync(fd);
    text = buf.toString('utf8');
  } catch { return []; }
  if (start > 0) {
    const nl = text.indexOf('\n');
    text = nl >= 0 ? text.slice(nl + 1) : '';
  }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* ignore */ }
  }
  return out;
}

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
