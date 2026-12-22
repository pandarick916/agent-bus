// 把事件库渲染成「接手摘要」：让人一打开就能看到另一个 Agent 做过什么、改过哪些文件。
import path from 'node:path';
import { computeRelay, relayText } from './relay.mjs';

const HOUR = 3600 * 1000;

export const LABEL = { dsh: 'DSH', workbuddy: 'WorkBuddy', claude: 'Claude Code', codex: 'Codex' };

// 只有这些工具真的会改文件，才值得出现在摘要里（Read/Glob/Grep 之类不出现）
// 只有这些工具真的会改文件，才值得出现在摘要里（Read/Glob/Grep 之类不出现）
const WRITE_TOOLS = new Set([
  'write', 'writefile', 'write_file', 'edit', 'multiedit', 'editfile', 'edit_file',
  'str_replace', 'str_replace_editor', 'str_replace_based_edit_tool', 'apply_patch',
  'notebookedit', 'notebook_edit', 'create_file', 'delete_file', 'move_file',
]);

export function isWriteTool(name) {
  return WRITE_TOOLS.has(String(name || '').toLowerCase());
}

// 这些路径出现在摘要里只会添乱（依赖包内部文件）
const NOISE_PATH = /app\.asar|[/\\]node_modules[/\\]/;

function sameDay(a, b) {
  const x = new Date(a); const y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}

export function fmtTs(ts, now = Date.now()) {
  if (!ts) return '--:--';
  const d = new Date(ts);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (sameDay(ts, now)) return hm;
  const md = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  if (d.getFullYear() === new Date(now).getFullYear()) return `${md} ${hm}`;
  return `${d.getFullYear()}-${md} ${hm}`;
}

function rel(project, file) {
  try {
    const r = path.relative(project, file);
    return r && !r.startsWith('..') ? r.split(path.sep).join('/') : file;
  } catch { return file; }
}

/** 字符二元组 Jaccard 相似度：中文句子没有空格，按 bigram 比更稳 */
function bigramSet(s) {
  const t = String(s || '').replace(/\s+/g, '');
  const set = new Set();
  for (let i = 0; i < t.length - 1; i++) set.add(t.slice(i, i + 2));
  return set;
}

export function textSimilar(a, b, threshold = 0.6) {
  const A = bigramSet(a);
  const B = bigramSet(b);
  if (!A.size || !B.size) return false;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter) >= threshold;
}

// 系统噪声：定时提醒、任务完成通知、系统注入块、模型切换提示——不是「人说的进度」，不进摘要/接力条
const NOISE_TEXT = /^(<task-notification>|\[SCHEDULE REMINDER|诉求：\s*\[?SCHEDULE REMINDER|<\s*system-reminder>|This is an automatically generated|\[model changed:)/i;
export function isNoiseText(text) {
  return NOISE_TEXT.test(String(text || '').trim());
}

/**
 * 同一侧、相邻时间、内容高度重合的记录并成一条（保留首条文本 + ×N）。
 * 只影响投影，不动原始事件库。
 */
export function collapseSimilar(rows, threshold = 0.6) {
  const out = [];
  for (const r of rows) {
    const prev = out[out.length - 1];
    if (prev && prev.kind === r.kind && prev.agent === r.agent && textSimilar(prev.text, r.text, threshold)) {
      prev.dup = (prev.dup || 1) + 1;
      continue;
    }
    out.push({ ...r });
  }
  return out.map((r) => (r.dup ? { ...r, text: `${r.text}（同类 ×${r.dup}）` } : r));
}

/** 单个事件 → 摘要行；返回 null 表示不展示。 */
function lineOf(ev, project, peerLabel, now) {
  const t = fmtTs(ev.ts, now);
  const short = (s, n) => (String(s || '').length > n ? String(s).slice(0, n - 1) + '…' : String(s || ''));
  switch (ev.kind) {
    case 'user':
      return { pri: 3, text: `- ${t} 👤 ${short(ev.text, 130)}` };
    case 'assistant':
      return { pri: 3, text: `- ${t} ${peerLabel}: ${short(ev.text, 170)}` };
    case 'note':
      return { pri: 3, text: `- ${t} 📝 [${LABEL[ev.agent] || ev.agent}] ${ev.verified ? '✅已验 ' : ''}${short(ev.text, 200)}` };
    case 'title':
      return { pri: 1, text: `- ${t} 🗂 会话「${ev.text}」` };
    case 'goal':
      return { pri: 2, text: `- ${t} 🎯 ${short(ev.text, 150)}` };
    case 'tool': {
      if (!ev.files?.length || !isWriteTool(ev.tool)) return null;
      return { pri: 2, text: `- ${t} ✏️ ${ev.tool} → ${ev.files.map((f) => '`' + rel(project, f) + '`').join(', ')}` };
    }
    case 'tool-result':
      if (ev.failed !== true) return null;
      return { pri: 2, text: `- ${t} ❌ ${ev.tool || '命令'}失败: ${short(ev.text, 150)}` };
    default:
      return null;
  }
}

/**
 * @param {object} opts
 * @param {Array} opts.events
 * @param {'dsh'|'workbuddy'|'both'} opts.viewer 读者是谁
 */
export function renderDigest(opts) {
  const out = renderDigestCore(opts);
  const relay = computeRelay(opts.events || [], { now: opts.now || Date.now() });
  if (opts.includeRelay === false) return { ...out, relay };
  return { ...out, relay, body: `${relayText(relay)}\n\n---\n\n${out.body}` };
}

function renderDigestCore(opts) {
  const {
    events, viewer, project, now = Date.now(),
    hours = 48, maxChars = 1400, maxItems = 20, stamp = true,
  } = opts;

  const peer = viewer === 'dsh' ? 'workbuddy' : viewer === 'workbuddy' ? 'dsh' : 'both';
  const peerLabel = peer === 'both' ? '对方' : LABEL[peer];
  const since = now - hours * HOUR;

  const pool = events.filter((e) => (peer === 'both' ? true : e.agent === peer));
  let windowed = pool.filter((e) => (e.ts || 0) >= since);

  // 窗口里几乎没东西时，退回「最近若干条」，但标注真实日期，避免误读成今天
  let fellBack = false;
  if (windowed.length < 3) {
    const sorted = [...pool].sort((a, b) => (a.ts || 0) - (b.ts || 0));
    windowed = sorted.slice(-Math.max(12, maxItems * 2));
    fellBack = true;
  }
  if (!windowed.length) {
    return { body: '_(另一侧最近没有留下任何痕迹)_', count: 0, files: [] };
  }

  const rows = [];
  for (const ev of windowed) {
    // 注入版（noTools）只要「诉求 / 结论 / 手写交接」，不要工具流水——它变化太快，会逼着宿主反复重投上下文
    if (opts.noTools && (ev.kind === 'tool' || ev.kind === 'tool-result')) continue;
    if (isNoiseText(ev.text)) continue;
    const line = lineOf(ev, project, peerLabel, now);
    if (line) rows.push({ ...line, ts: ev.ts || 0, kind: ev.kind, agent: ev.agent });
  }

  // 按种类配额选取：保证「结论」和「诉求」都能进来，而不是被最近的一串语气词淹没
  const buckets = { user: [], assistant: [], tool: [], note: [], other: [] };
  for (const r of rows) {
    const k = ['user', 'assistant', 'tool', 'note'].includes(r.kind) ? r.kind : 'other';
    buckets[k].push(r);
  }
  const quota = {
    user: Math.max(2, Math.round(maxItems * 0.35)),
    assistant: Math.max(2, Math.round(maxItems * 0.4)),
    tool: Math.max(1, Math.round(maxItems * 0.15)),
    note: 1, // 手写交接结论永远占一个位置
    other: Math.max(1, Math.round(maxItems * 0.1)),
  };
  let kept = [];
  for (const [k, list] of Object.entries(buckets)) {
    kept.push(...list.slice(-quota[k]));
  }
  kept = [...new Map(kept.map((r) => [r.text, r])).values()];
  kept.sort((a, b) => a.ts - b.ts);
  kept = collapseSimilar(kept);

  // 价值分层：结论/接力/交接 保留 7 天（窗口外也提出来），对话与工具只保留窗口内的。
  // 事件库按时间追加，倒序扫到 3 条就停，避免每次全量过滤。
  const longTermRaw = [];
  for (let i = pool.length - 1; i >= 0 && longTermRaw.length < 3; i--) {
    const e = pool[i];
    const ts = e.ts || 0;
    if (ts >= since || ts < now - 7 * 24 * HOUR) continue;
    if (['note', 'relay', 'handoff', 'card'].includes(e.kind) && !isNoiseText(e.text)) longTermRaw.push(e);
  }
  const longTerm = longTermRaw.reverse()
    .map((e) => `- ${fmtTs(e.ts, now)} 📌 [${LABEL[e.agent] || e.agent}] ${String(e.text || '').replace(/\s+/g, ' ').slice(0, 120)}`);

  // 负面知识：带 trap 标记的结论保留 30 天，单独成段（不随摘要截断丢掉）
  const traps = [];
  for (let i = events.length - 1; i >= 0 && traps.length < 3; i--) {
    const e = events[i];
    const ts = e.ts || 0;
    if (e.trap !== true || ts < now - 30 * 24 * HOUR) continue;
    traps.push(`- ${fmtTs(ts, now)} 🪤 [${LABEL[e.agent] || e.agent}] ${String(e.text || '').replace(/\s+/g, ' ').slice(0, 140)}`);
  }
  traps.reverse();

  // 字符预算：优先牺牲 tool，再牺牲 assistant，保留用户诉求
  let total = kept.reduce((n, r) => n + r.text.length + 1, 0);
  const weight = (r) => (r.kind === 'user' || r.kind === 'note' ? 3 : r.kind === 'assistant' ? 2 : 1);
  while (total > maxChars && kept.length > 1) {
    let worst = -1;
    for (let i = 0; i < kept.length; i++) {
      if (worst < 0) { worst = i; continue; }
      const a = weight(kept[i]); const b = weight(kept[worst]);
      if (a < b || (a === b && kept[i].ts < kept[worst].ts)) worst = i;
    }
    total -= kept[worst].text.length + 1;
    kept.splice(worst, 1);
  }
  kept.sort((a, b) => a.ts - b.ts);

  const fileMap = new Map();
  for (const ev of windowed) {
    if (ev.kind !== 'tool' || !ev.files?.length || !isWriteTool(ev.tool)) continue;
    for (const f of ev.files) {
      if (NOISE_PATH.test(f)) continue;
      const r = rel(project, f);
      const prev = fileMap.get(r);
      if (!prev || (ev.ts || 0) > prev.ts) fileMap.set(r, { ts: ev.ts || 0, agent: ev.agent });
    }
  }
  const files = [...fileMap.entries()].sort((a, b) => b[1].ts - a[1].ts).slice(0, 6);

  const lines = [];
  if (stamp) {
    const span = `${fmtTs(windowed[0].ts, now)} → ${fmtTs(windowed[windowed.length - 1].ts, now)}`;
    lines.push(fellBack
      ? `最近 ${windowed.length} 条记录（窗口 ${hours}h 内没有新足迹，跨到 ${span}）`
      : `窗口 ${hours}h（${span}） · ${windowed.length} 条原始记录`);
    lines.push('');
  }
  if (kept.length) lines.push(...kept.map((r) => r.text));
  if (traps.length) {
    lines.push('');
    lines.push('**已知的坑（30 天内，不删）**');
    lines.push(...traps);
  }
  if (longTerm.length) {
    lines.push('');
    lines.push('**更早的结论（7 天内）**');
    lines.push(...longTerm);
  }
  if (files.length) {
    lines.push('');
    lines.push('**对方最近改动的文件**');
    for (const [f, meta] of files) lines.push(`- \`${f}\` (${LABEL[meta.agent] || meta.agent})`);
  }

  let body = lines.join('\n');
  const hardCap = maxChars + 600;
  if (body.length > hardCap) body = body.slice(0, hardCap).replace(/\n[^\n]*$/, '') + '\n…（已截断，完整内容见 .agent-bus/BRIEF.md）';

  return { body, count: windowed.length, files: files.map(([f]) => f) };
}

/** 严格判断工具结果是否失败：宁可漏报，也不要把正常输出误标成错误。 */
export function isFailure(text) {
  const t = String(text || '');
  if (!t) return false;
  if (/^\s*error\b/im.test(t)) return true;
  if (/exit code:\s*[1-9]/i.test(t)) return true;
  if (/^\s*(Traceback|FATAL|FAILED)\b/im.test(t)) return true;
  return false;
}
