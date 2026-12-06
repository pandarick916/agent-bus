// Codex（OpenAI Codex CLI / Codex 桌面端）适配器。
// 会话文件：~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl[.zst]
// 记录形状：{timestamp, ordinal, type, payload}；type = session_meta | response_item | event_msg | turn_context | ...
// 只读本地文件，不调用任何 API。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { registerSource } from './sources.mjs';
import { redact } from './redact.mjs';

const HOME = () => process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const SESSIONS = () => path.join(HOME(), 'sessions');

const clip = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

function walk(dir, out = []) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/^rollout-.*\.jsonl(\.zst)?$/.test(e.name)) out.push(p);
  }
  return out;
}

// 目录列表 + 每个文件的 cwd 缓存：避免每 tick 解压全部文件
const listCache = { at: 0, files: [] };
const cwdCache = new Map();
const LIST_TTL_MS = 60000;

function filesOnce() {
  if (Date.now() - listCache.at < LIST_TTL_MS && listCache.files.length) return listCache.files;
  listCache.files = walk(SESSIONS());
  listCache.at = Date.now();
  return listCache.files;
}

function readLines(file) {
  const buf = fs.readFileSync(file);
  const text = file.endsWith('.zst') ? zlib.zstdDecompressSync(buf).toString('utf8') : buf.toString('utf8');
  return text.split('\n').filter((l) => l.trim());
}

function parseSafe(line) {
  try { return JSON.parse(line); } catch { return null; }
}

function sigOf(file) {
  try {
    const st = fs.statSync(file);
    return `${st.size}:${Math.round(st.mtimeMs)}`;
  } catch { return ''; }
}

/** 会话的 cwd：取第一条 session_meta，按文件签名缓存。 */
export function codexSessionCwd(file) {
  const sig = sigOf(file);
  if (!sig) return null;
  const hit = cwdCache.get(file);
  if (hit && hit.sig === sig) return hit.cwd;
  let cwd = null;
  try {
    for (const line of readLines(file).slice(0, 8)) {
      const o = parseSafe(line);
      if (o?.type === 'session_meta' && o.payload?.cwd) { cwd = o.payload.cwd; break; }
    }
  } catch { cwd = null; }
  cwdCache.set(file, { sig, cwd });
  return cwd;
}

export function findCodexSessions(projectDir) {
  const want = path.resolve(String(projectDir)).toLowerCase();
  return filesOnce()
    .filter((f) => {
      const cwd = codexSessionCwd(f);
      return cwd && path.resolve(cwd).toLowerCase() === want;
    })
    .map((f) => ({ file: f, session: path.basename(f).replace(/\.jsonl(\.zst)?$/, '').replace(/^rollout-/, '') }));
}

function texts(content) {
  if (!Array.isArray(content)) return '';
  return content.map((c) => c?.text || c?.Text || '').filter(Boolean).join('\n');
}

/** 一条 Codex 记录 → 0..N 个事件。 */
export function parseCodexRecord(o, ctx = {}) {
  const ts = Date.parse(o?.timestamp || '') || 0;
  if (!ts) return [];
  const session = ctx.session || 'unknown';
  const id = (suffix) => `codex:${session}:${o.ordinal ?? 0}${suffix ? ':' + suffix : ''}`;
  const base = { ts, agent: 'codex', session };

  // 对话消息
  if (o.type === 'response_item' && o.payload?.type === 'message') {
    const role = o.payload.role;
    const text = redact(clip(texts(o.payload.content), 240)).text;
    if (!text) return [];
    if (role === 'assistant') return [{ id: id(), ...base, kind: 'assistant', text }];
    if (role === 'user') return [{ id: id(), ...base, kind: 'user', text }];
    return []; // developer/system 内容不进痕迹库
  }

  // 工具调用与结果
  if (o.type === 'event_msg' && o.payload?.type === 'item_completed') {
    const it = o.payload.item || {};
    switch (it.type) {
      case 'UserMessage': {
        const text = redact(clip(texts(it.content), 200)).text;
        return text ? [{ id: id(), ...base, kind: 'user', text }] : [];
      }
      case 'AgentMessage': {
        const text = redact(clip(texts(it.content), 240)).text;
        return text ? [{ id: id(), ...base, kind: 'assistant', text }] : [];
      }
      case 'CommandExecution': {
        const cmd = Array.isArray(it.command) ? it.command.join(' ') : String(it.command || '');
        const failed = it.status === 'failed' || (typeof it.exit_code === 'number' && it.exit_code !== 0);
        const out = [];
        out.push({
          id: id(), ...base,
          kind: failed ? 'tool-result' : 'tool',
          tool: 'shell',
          text: redact(clip(cmd, 200)).text,
          failed,
        });
        const output = clip(it.aggregated_output || it.output || '', 200);
        if (output) out.push({ id: id('out'), ...base, kind: 'tool-result', text: redact(output).text, failed });
        return out;
      }
      case 'McpToolCall': {
        const files = it.arguments?.uri?.startsWith('file://')
          ? [decodeURIComponent(it.arguments.uri.replace('file://', ''))]
          : [];
        return [{
          id: id(), ...base, kind: 'tool',
          tool: String(it.tool || 'mcp').slice(0, 60),
          text: redact(clip([it.server, it.tool, it.arguments?.uri].filter(Boolean).join(' · '), 160)).text,
          files: files.map((f) => redact(f).text),
          failed: it.status === 'failed',
        }];
      }
      case 'FileChange': {
        const files = Object.keys(it.changes || {});
        return [{
          id: id(), ...base, kind: 'tool', tool: 'edit',
          text: redact(clip(files.join(', '), 160)).text,
          files: files.map((f) => redact(f).text),
        }];
      }
      default:
        return []; // Reasoning 等内部记录不入库
    }
  }
  return [];
}

export function collectCodex(project, state) {
  const fresh = [];
  for (const s of findCodexSessions(project)) {
    const key = `codex:${s.file}`;
    const sig = sigOf(s.file);
    const cur = state.cursors[key] || {};
    if (sig && cur.sig === sig) continue; // 没变化：只 stat，不解压
    let lines;
    try { lines = readLines(s.file); } catch { continue; }
    const fromOrdinal = typeof cur.ordinal === 'number' ? cur.ordinal : -1;
    let maxOrdinal = fromOrdinal;
    for (const line of lines) {
      const o = parseSafe(line);
      if (!o) continue;
      if (typeof o.ordinal === 'number') {
        if (o.ordinal <= fromOrdinal) continue;
        maxOrdinal = Math.max(maxOrdinal, o.ordinal);
      }
      fresh.push(...parseCodexRecord(o, { session: s.session }));
    }
    state.cursors[key] = { sig, ordinal: maxOrdinal };
  }
  return fresh;
}

registerSource({ name: 'codex', label: 'Codex', sessions: findCodexSessions, collect: collectCodex });
