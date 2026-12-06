// 本地检索：BM25 倒排索引，零依赖、零联网、零向量库。
// 设计目标：常驻上下文只放几百 token，真正「事无巨细」的内容靠检索按需取。
import fs from 'node:fs';
import path from 'node:path';
import { EVENTS_FILE, readEvents } from './store.mjs';

const K1 = 1.2;
const B = 0.75;

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const ASCII_WORD = /[a-z0-9_.@-]+/gi;

/** 中文按二元组切（外加单字兜底），英文按词切。 */
export function tokenize(text) {
  const s = String(text || '').toLowerCase();
  const tokens = [];
  let cjkBuf = '';
  const flushCjk = () => {
    if (!cjkBuf) return;
    if (cjkBuf.length === 1) tokens.push(cjkBuf);
    else for (let i = 0; i < cjkBuf.length - 1; i++) tokens.push(cjkBuf.slice(i, i + 2));
    cjkBuf = '';
  };
  for (const ch of s) {
    if (CJK.test(ch)) { cjkBuf += ch; continue; }
    flushCjk();
    if (/[a-z0-9_.@-]/.test(ch)) tokens.push(ch);
  }
  flushCjk();
  // 英文按整词再补一遍（上面按字符收集，这里合并连续 ASCII）
  for (const w of s.match(ASCII_WORD) || []) if (w.length > 1) tokens.push(w);
  return tokens;
}

function docText(ev) {
  return [ev.text, ev.tool, ...(ev.files || [])].filter(Boolean).join(' ');
}

const cache = new Map(); // file -> {size, mtimeMs, docs, df, avgLen, postings}

function buildIndex(dir) {
  const file = path.join(dir, EVENTS_FILE);
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  const hit = cache.get(file);
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit;

  const events = readEvents(dir);
  const docs = [];
  const df = new Map();
  const postings = new Map(); // token -> Map(docIdx -> tf)
  let totalLen = 0;

  events.forEach((ev) => {
    if (!ev || !ev.id) return;
    const toks = tokenize(docText(ev));
    if (!toks.length) return;
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    const idx = docs.length;
    docs.push({ ev, len: toks.length });
    totalLen += toks.length;
    for (const [t, n] of tf) {
      if (!postings.has(t)) postings.set(t, new Map());
      postings.get(t).set(idx, n);
      df.set(t, (df.get(t) || 0) + 1);
    }
  });

  const snapshot = {
    size: st.size,
    mtimeMs: st.mtimeMs,
    docs,
    df,
    postings,
    avgLen: docs.length ? totalLen / docs.length : 1,
    builtAt: Date.now(),
  };
  cache.set(file, snapshot);
  return snapshot;
}

function snippet(ev, qTokens) {
  const text = String(ev.text || '').replace(/\s+/g, ' ');
  if (!text) return '';
  const lower = text.toLowerCase();
  let at = -1;
  for (const t of qTokens) {
    const i = lower.indexOf(t);
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  if (at < 0) at = 0;
  const start = Math.max(0, at - 40);
  const body = text.slice(start, start + 180);
  return (start > 0 ? '…' : '') + body + (start + 180 < text.length ? '…' : '');
}

/**
 * @returns {{total:number, hits:Array}}
 */
export function searchEvents(dir, query, opts = {}) {
  const limit = Math.max(1, Number(opts.limit) || 8);
  const idx = buildIndex(dir);
  if (!idx) return { total: 0, hits: [] };

  const qTokens = [...new Set(tokenize(query))];
  if (!qTokens.length) return { total: 0, hits: [] };

  const scores = new Map();
  const N = idx.docs.length;
  for (const t of qTokens) {
    const plist = idx.postings.get(t);
    if (!plist) continue;
    const df = idx.df.get(t) || 1;
    const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
    for (const [docIdx, tf] of plist) {
      const { len } = idx.docs[docIdx];
      const denom = tf + K1 * (1 - B + (B * len) / idx.avgLen);
      const score = idf * ((tf * (K1 + 1)) / denom);
      scores.set(docIdx, (scores.get(docIdx) || 0) + score);
    }
  }

  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  const filtered = [];
  for (const [docIdx, score] of ranked) {
    const ev = idx.docs[docIdx].ev;
    if (opts.agent && ev.agent !== opts.agent) continue;
    if (opts.day) {
      const d = new Date(ev.ts || 0);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      if (key !== opts.day) continue;
    }
    filtered.push({ ev, score });
    if (filtered.length >= limit) break;
  }

  return {
    total: ranked.length,
    hits: filtered.map(({ ev, score }) => ({
      id: ev.id,
      ts: ev.ts,
      agent: ev.agent,
      session: ev.session,
      kind: ev.kind,
      tool: ev.tool,
      files: ev.files,
      score: Math.round(score * 100) / 100,
      snippet: snippet(ev, qTokens),
    })),
  };
}

/** 按 id 取完整事件。老 id（`dsh:<seq>`）会撞车，这里优先精确匹配，其次退回最新一条。 */
export function getEvent(dir, id, { session } = {}) {
  const events = readEvents(dir);
  const exact = events.filter((e) => e.id === id);
  const pool = exact.length ? exact : events.filter((e) => e.id.endsWith(`:${id}`) || e.id.endsWith(`:${String(id).split(':').pop()}`));
  if (!pool.length) return null;
  const bySession = session ? pool.filter((e) => e.session === session) : pool;
  const chosen = (bySession.length ? bySession : pool).sort((a, b) => (b.ts || 0) - (a.ts || 0))[0];
  return {
    ...chosen,
    _matches: pool.length,                       // >1 说明这个 id 有歧义
    _sessions: [...new Set(pool.map((e) => e.session))].slice(0, 5),
  };
}
