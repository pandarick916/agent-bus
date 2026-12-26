// 事件库：追加式 events.ndjson + 游标 state.json（保证重复 capture 不产生重复事件）。
import fs from 'node:fs';
import path from 'node:path';
import { redact } from './redact.mjs';
import { eventsDir } from './linked.mjs';

export const STATE_FILE = 'state.json';
export const EVENTS_FILE = 'events.ndjson';
export const INDEX_FILE = 'events.index.bin';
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
  const evFile = path.join(dir, EVENTS_FILE);
  const idxFile = path.join(dir, INDEX_FILE);
  let startOffset = null;
  let indexValid = false;
  try { startOffset = fs.statSync(evFile).size; } catch { startOffset = 0; }
  try {
    const st = fs.statSync(idxFile);
    // 索引必须「接得上」事件文件：最后一条记录的末尾正好等于当前事件文件大小。
    // 否则（索引陈旧、被截断或格式不符）宁可这次不更新索引，让 readIndexBuf 下次自动重建。
    if (st.size > 0 && st.size % REC === 0) {
      const fh = fs.openSync(idxFile, 'r');
      const tail = Buffer.alloc(REC);
      fs.readSync(fh, tail, 0, REC, st.size - REC);
      fs.closeSync(fh);
      const lastEnd = tail.readUInt32LE(8) + tail.readUInt32LE(12) + 1;
      indexValid = lastEnd === startOffset;
    }
  } catch { indexValid = false; }
  fs.appendFileSync(evFile, body, 'utf8');

  // 事件索引（ts/kind/agent/offset/len/trap）：给 brief 按窗口取事件用，可有可无
  if (indexValid) {
    try {
      const parts = body.split('\n').filter(Boolean);
      let off = startOffset;
      const recs = [];
      for (let i = 0; i < parts.length; i++) {
        const len = Buffer.byteLength(parts[i], 'utf8');
        let meta;
        try { meta = JSON.parse(parts[i]); } catch { meta = null; }
        if (meta) {
          const rec = Buffer.alloc(REC);
          rec.writeDoubleLE(meta.ts || 0, 0);
          rec.writeUInt32LE(off, 8);
          rec.writeUInt32LE(len, 12);
          rec[16] = kindCode(meta.kind);
          rec[17] = agentCode(meta.agent);
          rec[18] = meta.trap === true ? 1 : 0;
          recs.push(rec);
        }
        off += len + 1;
      }
      if (recs.length) fs.appendFileSync(idxFile, Buffer.concat(recs));
    } catch { /* 索引写失败不影响主流程 */ }
  }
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

/** 重建事件索引：扫一遍 events.ndjson，记下每行的 ts/kind/agent/偏移/长度/trap。 */
const REC = 24; // ts(8) + off(4) + len(4) + kind(1) + agent(1) + trap(1) + pad(5)
const KINDS = ['user', 'assistant', 'tool', 'tool-result', 'note', 'relay', 'handoff', 'card', 'goal', 'title'];
export const VALUABLE_KIND_CODES = new Set([4, 5, 6, 7]);
const kindCode = (k) => { const n = KINDS.indexOf(k); return n < 0 ? 255 : n; };
const agentCode = (a) => (a === 'dsh' ? 0 : a === 'workbuddy' ? 1 : 2);

function writeRecords(dir, records) {
  const idxFile = path.join(dir, INDEX_FILE);
  const tmp = idxFile + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, records);
  fs.renameSync(tmp, idxFile);
}

/** 扫一遍 events.ndjson 重建二进制索引（每条 24 字节）。 */
export function buildIndex(dir) {
  const evFile = path.join(dir, EVENTS_FILE);
  let buf;
  try { buf = fs.readFileSync(evFile); } catch { return 0; }
  const metas = [];
  let start = 0;
  for (let i = 0; i <= buf.length; i++) {
    if (i === buf.length || buf[i] === 10) {
      const len = i - start;
      if (len > 0) {
        let e = null;
        try { e = JSON.parse(buf.toString('utf8', start, i)); } catch { e = null; }
        if (e) metas.push([e.ts || 0, kindCode(e.kind), agentCode(e.agent), start, len, e.trap === true ? 1 : 0]);
      }
      start = i + 1;
    }
  }
  const out = Buffer.alloc(metas.length * REC);
  metas.forEach((m, n) => {
    const o = n * REC;
    out.writeDoubleLE(m[0], o);
    out.writeUInt32LE(m[3], o + 8);
    out.writeUInt32LE(m[4], o + 12);
    out[o + 16] = m[1];
    out[o + 17] = m[2];
    out[o + 18] = m[5];
  });
  try { writeRecords(dir, out); } catch { /* 索引可选 */ }
  return metas.length;
}

function readIndexBuf(dir) {
  const evFile = path.join(dir, EVENTS_FILE);
  const idxFile = path.join(dir, INDEX_FILE);
  let size;
  try { size = fs.statSync(evFile).size; } catch { return null; }
  let buf = null;
  try { buf = fs.readFileSync(idxFile); } catch { /* 首次：重建 */ }
  const valid = (b) => {
    if (!b || b.length === 0 || b.length % REC !== 0) return false;
    const n = b.length / REC;
    const last = b.length - REC;
    return b.readUInt32LE(last + 8) + b.readUInt32LE(last + 12) + 1 === size;
  };
  if (!valid(buf)) {
    buildIndex(dir);
    try { buf = fs.readFileSync(idxFile); } catch { return null; }
    if (!valid(buf)) return null;
  }
  return buf;
}

/** 按索引统计某类事件的数量（不对原文 JSON 做解析）；索引不可用时返回 -1，由调用方回退。 */
export function countIndexedKind(dir, kind) {
  const idx = readIndexBuf(dir);
  if (!idx) return -1;
  const code = kindCode(kind);
  let n = 0;
  for (let k = 0; k < idx.length / REC; k++) if (idx[k * REC + 16] === code) n++;
  return n;
}

/** 按索引取事件：pick(ts, kindCode, agentCode, trap) 为真才解析那一行。 */
export function readEventsIndexed(dir, pick) {
  const idx = readIndexBuf(dir);
  if (!idx) return readEvents(dir);
  const evFile = path.join(dir, EVENTS_FILE);
  let fd;
  try { fd = fs.openSync(evFile, 'r'); } catch { return []; }
  const out = [];
  try {
    const n = idx.length / REC;
    for (let k = 0; k < n; k++) {
      const o = k * REC;
      if (!pick(idx.readDoubleLE(o), idx[o + 16], idx[o + 17], idx[o + 18])) continue;
      const off = idx.readUInt32LE(o + 8);
      const len = idx.readUInt32LE(o + 12);
      if (len <= 0) continue;
      const buf = Buffer.allocUnsafe(len);
      const got = fs.readSync(fd, buf, 0, len, off);
      if (got <= 0) continue;
      try { out.push(JSON.parse(buf.toString('utf8', 0, got))); } catch { /* skip */ }
    }
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }
  }
  return out;
}

/**
 * 只取「最近窗口」的事件：从索引尾部按时间戳向前走，遇到早于 since 的记录就停。
 * 前提：事件库按时间追加、ts 基本递增（实际如此）；遇到个别乱序会多退几步直到找到。
 */
export function readIndexTail(dir, since) {
  const idx = readIndexBuf(dir);
  if (!idx) return [];
  const evFile = path.join(dir, EVENTS_FILE);
  let fd;
  try { fd = fs.openSync(evFile, 'r'); } catch { return []; }
  const out = [];
  try {
    const n = idx.length / REC;
    for (let k = n - 1; k >= 0; k--) {
      const o = k * REC;
      const ts = idx.readDoubleLE(o);
      if (ts < since) break; // 时间基本递增：更早的记录不用再看
      const off = idx.readUInt32LE(o + 8);
      const len = idx.readUInt32LE(o + 12);
      if (len <= 0) continue;
      const buf = Buffer.allocUnsafe(len);
      const got = fs.readSync(fd, buf, 0, len, off);
      if (got <= 0) continue;
      try { out.push(JSON.parse(buf.toString('utf8', 0, got))); } catch { /* skip */ }
    }
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }
  }
  return out;
}

/**
 * 只数行数、不解析 JSON：大库（几十 MB）下 status 从 ~1.1s 降到几十毫秒。
 * 末行没有换行也算一条。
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
