// 事件库：追加式 events.ndjson + 游标 state.json（保证重复 capture 不产生重复事件）。
import fs from 'node:fs';
import path from 'node:path';
import { redact } from './redact.mjs';
import { eventsDir } from './linked.mjs';

export const STATE_FILE = 'state.json';
export const EVENTS_FILE = 'events.ndjson';
export const SEEN_LIMIT = 400;

export function busDir(project, config) {
  return path.join(project, config?.busDir || '.agent-bus');
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

export function atomicWrite(file, text) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

// 配置结构版本：升级时按这个做迁移，避免老配置直接炸
export const CONFIG_SCHEMA = 2;

export function configDefaults(project) {
  return {
    schemaVersion: CONFIG_SCHEMA,
    version: 1,
    project,
    busDir: '.agent-bus',
    windowHours: 48,
    briefMinutes: 5,
    retentionDays: 30,
    backupDays: 14,
    digestChars: 1400,
    restartDaily: true,
    restartHour: 4,
    restartAfterHours: 12,
    maxRssMb: 384,
    inject: { agentsMd: true, claudeMd: true, workbuddyMemory: true },
  };
}

/**
 * 把任意旧版本的 config 迁移到当前结构。
 * 规则：只补缺字段、不改用户显式设置；`version`（旧的 1）保留不动。
 * @returns {{config:object, changed:boolean, from:number}}
 */
export function migrateConfig(cfg, project) {
  const from = Number(cfg?.schemaVersion) || 0;
  if (!cfg) return { config: null, changed: false, from };
  const out = { ...cfg };
  const def = configDefaults(cfg.project || project);
  let changed = false;
  for (const [k, v] of Object.entries(def)) {
    if (k === 'inject') {
      const merged = { ...def.inject, ...(out.inject || {}) };
      if (JSON.stringify(merged) !== JSON.stringify(out.inject)) { out.inject = merged; changed = true; }
      continue;
    }
    if (out[k] === undefined) { out[k] = v; changed = true; }
  }
  if (from < CONFIG_SCHEMA) { out.schemaVersion = CONFIG_SCHEMA; changed = true; }
  return { config: out, changed, from };
}

export function loadConfig(project) {
  return loadConfigCached(project);
}

// config.json 很少改：带 mtime 检查的内存缓存，省掉每轮读盘+parse
const configCache = new Map();
export function loadConfigCached(project) {
  const file = path.join(project, '.agent-bus', 'config.json');
  let mtime = 0;
  try { mtime = fs.statSync(file).mtimeMs; } catch { return null; }
  const hit = configCache.get(project);
  if (hit && hit.mtime === mtime) return hit.config;
  let config = null;
  try { config = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { config = null; }
  if (config) {
    const m = migrateConfig(config, project);
    if (m.changed) {
      config = m.config;
      try { atomicWrite(file, JSON.stringify(config, null, 2) + '\n'); } catch { /* 只读时忽略 */ }
      try { mtime = fs.statSync(file).mtimeMs; } catch { /* ignore */ }
    }
  }
  configCache.set(project, { mtime, config });
  return config;
}

export function saveConfig(project, config) {
  atomicWrite(path.join(project, '.agent-bus', 'config.json'), JSON.stringify(config, null, 2) + '\n');
}

export function defaultState() {
  return { version: 1, cursors: {}, seen: [], lastRender: 0, sourceIndex: {} };
}

export function loadState(dir) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(dir, STATE_FILE), 'utf8'));
    return { ...defaultState(), ...s };
  } catch {
    return defaultState();
  }
}

// 守护进程专用：state.json 没被别人改过就复用内存里的对象，省掉每轮几十 KB 的 JSON.parse
const stateCache = new Map();
export function loadStateCached(dir) {
  const file = path.join(dir, STATE_FILE);
  let mtime = 0;
  try { mtime = fs.statSync(file).mtimeMs; } catch { mtime = 0; }
  const hit = stateCache.get(dir);
  if (hit && hit.mtime === mtime) return hit.state;
  const state = loadState(dir);
  stateCache.set(dir, { mtime, state });
  return state;
}

export function saveStateCached(dir, state) {
  saveState(dir, state);
  const file = path.join(dir, STATE_FILE);
  try { stateCache.set(dir, { mtime: fs.statSync(file).mtimeMs, state }); } catch { /* ignore */ }
}

export function saveState(dir, state) {
  if (Array.isArray(state.seen) && state.seen.length > SEEN_LIMIT) {
    state.seen = state.seen.slice(-SEEN_LIMIT);
  }
  // 紧凑 JSON：state 只给机器读，省一半字节和解析时间
  atomicWrite(path.join(dir, STATE_FILE), JSON.stringify(state) + '\n');
}

export function appendEvents(dir, events) {
  if (!events.length) return 0;
  ensureDir(dir);
  const body = events.map((e) => JSON.stringify(e)).join('\n') + '\n';
  fs.appendFileSync(path.join(dir, EVENTS_FILE), body, 'utf8');
  return events.length;
}

export function readEvents(dir) {
  let text = '';
  try { text = fs.readFileSync(path.join(dir, EVENTS_FILE), 'utf8'); } catch { return []; }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* 跳过坏行 */ }
  }
  return out;
}

/** 只读文件尾部（按字节），用于高频渲染，避免每次解析整库。 */
/**
 * 只数行数，不解析 JSON：大库（几十 MB）下 status 从 ~1.1s 降到几十毫秒。
 * 末行没有换行时也算一条。
 */
export function countEvents(dir) {
  const file = path.join(dir, EVENTS_FILE);
  let stat;
  try { stat = fs.statSync(file); } catch { return 0; }
  if (!stat.size) return 0;
  const fd = fs.openSync(file, 'r');
  try {
    const CHUNK = 1024 * 1024;
    const buf = Buffer.alloc(CHUNK);
    let pos = 0;
    let lines = 0;
    let last = 0;
    while (pos < stat.size) {
      const n = fs.readSync(fd, buf, 0, Math.min(CHUNK, stat.size - pos), pos);
      if (!n) break;
      for (let i = 0; i < n; i++) if (buf[i] === 10) lines++;
      last = buf[n - 1];
      pos += n;
    }
    if (last !== 10) lines++;
    return lines;
  } finally {
    fs.closeSync(fd);
  }
}

export function readEventsRecent(dir, maxBytes = 512 * 1024) {  const file = path.join(dir, EVENTS_FILE);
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

/** 读取文件自 offset 起的新增部分。返回 {added: [...], offset: 新游标}。 */
export function readNewLines(file, offset) {
  let stat;
  try { stat = fs.statSync(file); } catch { return { added: [], offset }; }
  if (stat.size <= offset) return { added: [], offset };
  const fd = fs.openSync(file, 'r');
  try {
    const len = stat.size - offset;
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, offset);
    const text = buf.toString('utf8');
    const lastNl = text.lastIndexOf('\n');
    if (lastNl < 0) return { added: [], offset };
    const complete = text.slice(0, lastNl + 1);
    const consumed = Buffer.byteLength(complete, 'utf8');
    const lines = complete.split('\n').filter(Boolean);
    return { added: lines, offset: offset + consumed };
  } finally {
    fs.closeSync(fd);
  }
}

export function dedupe(state, events) {
  const seen = new Set(state.seen);
  const fresh = [];
  for (const e of events) {
    if (!e?.id) continue;
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    state.seen.push(e.id);
    fresh.push(e);
  }
  return fresh;
}

/** 保留最近 days 天的事件；手写的交接结论（note）永久保留，不随时间流失。 */
export function pruneEvents(dir, days = 30) {
  const cutoff = Date.now() - days * 86400000;
  const events = readEvents(dir);
  const removed = [];
  const kept = events.filter((e) => {
    if (e.kind === 'note' || (e.ts || 0) >= cutoff) return true;
    removed.push(e);
    return false;
  });
  if (!removed.length) return { before: events.length, after: kept.length, pruned: 0, archived: 0 };
  // 归档而不是丢弃：老事件进 events.archive.ndjson，历史仍可检索
  const archive = path.join(dir, 'events.archive.ndjson');
  const prev = fs.existsSync(archive) ? fs.readFileSync(archive, 'utf8') : '';
  atomicWrite(archive, prev + removed.map((e) => JSON.stringify(e)).join('\n') + '\n');
  atomicWrite(path.join(dir, EVENTS_FILE), kept.map((e) => JSON.stringify(e)).join('\n') + (kept.length ? '\n' : ''));
  return { before: events.length, after: kept.length, pruned: removed.length, archived: removed.length };
}

/** 清理目录里的 .bak 备份：超过 days 天的直接删（备份是应急用，不做长期归档）。 */
export function pruneBackups(dir, days = 14) {
  const cutoff = Date.now() - days * 86400000;
  const removed = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.bak')) continue;
    const file = path.join(dir, name);
    let st;
    try { st = fs.statSync(file); } catch { continue; }
    if (st.mtimeMs < cutoff) {
      try { fs.rmSync(file); removed.push(name); } catch { /* ignore */ }
    }
  }
  return { removed, count: removed.length };
}

export function noteEvent(project, text, agent = 'dsh', extra = {}) {  const dir = eventsDir(project);
  ensureDir(dir);
  const ev = {
    id: `note:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
    ts: Date.now(),
    agent,
    session: 'note',
    kind: 'note',
    text: redact(String(text).trim()).text,
    ...extra,
  };
  appendEvents(dir, [ev]);
  return ev;
}
