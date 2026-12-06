// 把两侧会话日志里的新增内容，抽取成事件写入事件库（幂等，可重复执行）。
import fs from 'node:fs';
import path from 'node:path';
import { decodeZstdFrames, findDshSessions, findWorkbuddySessions, statOf } from './paths.mjs';
import { parseDshRecord, parseWorkbuddyRecord } from './parse.mjs';
import { appendEvents, dedupe, readNewLines } from './store.mjs';
import { registerSource, collectFromSources } from './sources.mjs';
import './claude-code.mjs'; // 注册 Claude Code 适配器（没有该客户端时零成本）
import './codex.mjs';       // 注册 Codex 适配器（同上）
import { redact } from './redact.mjs';

/** 入库前统一脱敏：文字、文件路径、工具名都过一遍。 */
function sanitize(ev) {
  const text = redact(ev.text || '').text;
  const tool = ev.tool ? redact(ev.tool).text : ev.tool;
  const files = Array.isArray(ev.files) ? ev.files.map((f) => redact(f).text) : ev.files;
  return { ...ev, text, tool, files };
}

const BIG_LINE = 64 * 1024;

/** 大行（>64KB 的工具输出）不做 JSON.parse：抽最小可用信息，正文省略。 */
export function cheapStub(line, ctx) {
  const type = line.match(/"type"\s*:\s*"([^"]+)"/)?.[1];
  if (!type) return null;
  const seq = line.match(/"seq"\s*:\s*(\d+)/)?.[1];
  const time = line.match(/"time"\s*:\s*(\d+)/)?.[1];
  const lid = line.match(/"id"\s*:\s*"([^"]+)"/)?.[1];
  const id = ctx.agent === 'dsh'
    ? (seq ? `dsh:${ctx.session}:${seq}` : null)
    : (lid ? `workbuddy:big:${lid}` : null);
  if (!id) return null;
  return [{
    id,
    ts: time ? Number(time) : 0,
    agent: ctx.agent,
    session: ctx.session,
    kind: /tool.result/i.test(type) || /function_call_result/.test(type) ? 'tool-result' : 'tool',
    text: `[大输出 ${Math.round(line.length / 1024)}KB 已省略]`,
    failed: /exit code:\s*[1-9]/i.test(line),
  }];
}

// 会话文件列表不常变：活跃项目 60 秒重新发现一次，闲着（10 分钟没新会话）的项目 5 分钟一次
const ACTIVE_TTL_MS = 60000;
const IDLE_TTL_MS = 300000;
const IDLE_AFTER_MS = 10 * 60 * 1000;
const discovery = new Map();

function newestMtime(list) {
  let m = 0;
  for (const s of list) {
    try { m = Math.max(m, fs.statSync(s.file).mtimeMs); } catch { /* ignore */ }
  }
  return m;
}

function sessionsOf(project) {
  const hit = discovery.get(project);
  if (hit && Date.now() - hit.at < hit.ttl) return hit;
  const dsh = findDshSessions(project);
  const workbuddy = findWorkbuddySessions(project);
  const newest = Math.max(newestMtime(dsh), newestMtime(workbuddy));
  const idle = !newest || Date.now() - newest > IDLE_AFTER_MS;
  const entry = { at: Date.now(), ttl: idle ? IDLE_TTL_MS : ACTIVE_TTL_MS, dsh, workbuddy, idle };
  discovery.set(project, entry);
  return entry;
}

function collectDsh(project, state) {
  const fresh = [];
  for (const s of sessionsOf(project).dsh) {
    const key = `dsh:${s.file}`;
    const cur = state.cursors[key] || { offset: 0 };
    const st = statOf(s.file);
    // 关键优化：大小与修改时间都没变的会话文件直接跳过，不读那几十 MB
    if (cur.offset && cur.size === st.size && cur.mtimeMs === st.mtimeMs) continue;
    let buf;
    try { buf = fs.readFileSync(s.file); } catch { continue; }
    let offset = cur.offset || 0;
    if (buf.length < offset) offset = 0; // 文件被重写/截断
    if (buf.length <= offset) {
      state.cursors[key] = { ...st, offset: buf.length };
      continue;
    }
    const { text, safe } = decodeZstdFrames(buf, offset);
    if (safe <= offset) continue; // 还没有完整的新帧
    state.cursors[key] = { ...st, offset: safe };
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      if (line.length > BIG_LINE) {
        const stub = cheapStub(line, { agent: 'dsh', session: s.session });
        if (stub) fresh.push(...stub);
        continue;
      }
      let o;
      try { o = JSON.parse(line); } catch { continue; }
      fresh.push(...parseDshRecord(o, { session: s.session }));
    }
  }
  return fresh;
}

function collectWorkbuddy(project, state) {
  const fresh = [];
  for (const s of sessionsOf(project).workbuddy) {
    const key = `workbuddy:${s.file}`;
    const cur = state.cursors[key] || { offset: 0 };
    const { added, offset } = readNewLines(s.file, cur.offset || 0);
    if (!added.length) continue;
    state.cursors[key] = { ...statOf(s.file), offset };
    for (const line of added) {
      if (line.length > BIG_LINE) {
        const stub = cheapStub(line, { agent: 'workbuddy', session: s.session });
        if (stub) fresh.push(...stub);
        continue;
      }
      let o;
      try { o = JSON.parse(line); } catch { continue; }
      fresh.push(...parseWorkbuddyRecord(o, { session: s.session }));
    }
  }
  return fresh;
}

/**
 * @param {object} opts
 * @param {number} [opts.sinceTs] 只收录该时间之后的事件（初次导入用）
 */
export function capture(project, state, busDir, opts = {}) {
  const before = { ...state.cursors };
  const raw = collectFromSources(project, state);
  let events = raw
    .filter((e) => e.ts && (!opts.sinceTs || e.ts >= opts.sinceTs))
    .map(sanitize);
  events = dedupe(state, events);
  events.sort((a, b) => a.ts - b.ts);
  appendEvents(busDir, events);
  return { captured: events.length, raw: raw.length, cursors: state.cursors, changed: JSON.stringify(before) !== JSON.stringify(state.cursors) };
}

export function resetCursors(state) {
  state.cursors = {};
  state.seen = [];
}

// —— 内置适配器：把两侧的读取逻辑注册进可插拔表 ——
registerSource({
  name: 'dsh',
  label: 'DSH',
  sessions: findDshSessions,
  collect: collectDsh,
});
registerSource({
  name: 'workbuddy',
  label: 'WorkBuddy',
  sessions: findWorkbuddySessions,
  collect: collectWorkbuddy,
});
