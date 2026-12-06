// Claude Code 适配器：把 ~/.claude/projects/<mangled>/<session>.jsonl 接进同一个事件库。
// 只读本地文件，不调用任何 Claude API。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readNewLines } from './store.mjs';
import { statOf } from './paths.mjs';
import { registerSource } from './sources.mjs';
import { redact } from './redact.mjs';

const HOME = () => process.env.CLAUDE_HOME || path.join(os.homedir(), '.claude');
const PROJECTS = () => path.join(HOME(), 'projects');

const dirCache = new Map();
export function claudeProjectDir(projectDir) {
  const hit = dirCache.get(projectDir);
  if (hit && Date.now() - hit.at < 60000) return hit.dir;
  const dir = resolveClaudeProjectDir(projectDir);
  dirCache.set(projectDir, { at: Date.now(), dir });
  return dir;
}

function resolveClaudeProjectDir(projectDir) {
  if (!fs.existsSync(PROJECTS())) return null; // 没装 Claude Code：一次 existsSync 就返回
  // Claude Code 用路径替换分隔符做目录名：D:\proj → D--proj
  const flat = String(projectDir).replace(/[\\/]+/g, '-').replace(/^([A-Za-z]):/, '$1-');
  const guess = path.join(PROJECTS(), flat);
  if (fs.existsSync(guess)) return guess;
  // 兜底：扫一遍目录，匹配 cwd（目录名规则可能变）
  try {
    for (const d of fs.readdirSync(PROJECTS())) {
      const dir = path.join(PROJECTS(), d);
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'));
      if (!files.length) continue;
      const head = fs.readFileSync(path.join(dir, files[0]), 'utf8').slice(0, 4000);
      const m = head.match(/"cwd"\s*:\s*"((?:[^"\\]|\\.)*)"/);
      if (m) {
        const cwd = m[1].replace(/\\\\/g, '\\');
        if (cwd.toLowerCase() === String(projectDir).toLowerCase()) return dir;
      }
    }
  } catch { /* 没有 Claude Code 项目目录 */ }
  return null;
}

export function findClaudeSessions(projectDir) {
  const dir = claudeProjectDir(projectDir);
  if (!dir) return [];
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'))
      .sort()
      .map((f) => ({ file: path.join(dir, f), session: path.basename(f, '.jsonl') }));
  } catch { return []; }
}

function clip(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

/** 一条 Claude Code JSONL → 事件（可能 0–2 条）。 */
export function parseClaudeRecord(o, ctx = {}) {
  if (!o || typeof o !== 'object') return [];
  const ts = Date.parse(o.timestamp || '') || 0;
  if (!ts) return [];
  const session = o.sessionId || ctx.session || 'unknown';
  const base = { ts, agent: 'claude', session };
  const msg = o.message || {};
  const role = msg.role || o.type;
  const blocks = Array.isArray(msg.content) ? msg.content : (typeof msg.content === 'string' ? [{ type: 'text', text: msg.content }] : []);
  const out = [];

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i] || {};
    const id = `claude:${session}:${o.uuid || ctx.seq || ''}${blocks.length > 1 ? `:${i}` : ''}`;
    if (b.type === 'text' && b.text) {
      const kind = role === 'assistant' ? 'assistant' : 'user';
      const text = redact(clip(b.text, kind === 'assistant' ? 240 : 200)).text;
      if (text) out.push({ id, ...base, kind, text });
    } else if (b.type === 'tool_use') {
      const input = b.input || {};
      const files = [input.file_path, input.notebook_path, input.path].filter((x) => typeof x === 'string');
      out.push({
        id, ...base, kind: 'tool',
        tool: String(b.name || 'tool'),
        text: redact(clip([b.name, input.command, input.description, input.pattern].filter(Boolean).join(' · '), 160)).text,
        files: files.map((f) => redact(f).text),
      });
    } else if (b.type === 'tool_result') {
      const content = Array.isArray(b.content) ? b.content.map((c) => c?.text || '').join('\n') : String(b.content || '');
      const failed = b.is_error === true || /exit code:\s*[1-9]/i.test(content);
      out.push({
        id, ...base, kind: failed ? 'tool-result' : 'tool-result',
        text: redact(clip(content, 200)).text,
        failed,
      });
    }
  }
  return out.filter((e) => e.id);
}

export function collectClaude(project, state) {
  const fresh = [];
  const sessions = findClaudeSessions(project);
  for (const s of sessions) {
    const key = `claude:${s.file}`;
    const cur = state.cursors[key] || { offset: 0 };
    const { added, offset } = readNewLines(s.file, cur.offset || 0);
    if (!added.length) continue;
    state.cursors[key] = { ...statOf(s.file), offset };
    for (const line of added) {
      if (line.length > 64 * 1024) continue; // 超长行跳过，避免解析开销
      let o;
      try { o = JSON.parse(line); } catch { continue; }
      fresh.push(...parseClaudeRecord(o, { session: s.session }));
    }
  }
  return fresh;
}

registerSource({ name: 'claude', label: 'Claude Code', sessions: findClaudeSessions, collect: collectClaude });
