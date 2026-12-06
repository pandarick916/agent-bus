// 可选语义层：用 TokenHub 的向量模型给「高价值事件」建本地向量库，检索时做余弦精排。
// 原则：默认不联网、不建库；建库一次不到一块钱；任何失败都自动降级回 BM25。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { atomicWrite, ensureDir } from './store.mjs';

const API = 'https://tokenhub.tencentmaas.com/v1/embeddings';
const MODEL = 'kinfra-text-embedding-0.6b';
const DIM = 1024;
const VECTORS_FILE = 'vectors.json';
const HIGH_VALUE = new Set(['user', 'assistant', 'note', 'card']);

export function vectorsPath(busDir) {
  return path.join(busDir, VECTORS_FILE);
}

/** 解析 key：优先环境变量，其次 DSH 的凭据文件。绝不打印。 */
export function resolveKey() {
  const env = process.env.TOKENHUB_API_KEY || process.env.TENCENT_POSTPAID_API_KEY;
  if (env) return { key: env, from: 'env' };
  try {
    const text = fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8');
    const m = text.match(/TENCENT_POSTPAID_API_KEY:\s*(\S+)/);
    if (m) return { key: m[1], from: 'dsh-credentials' };
  } catch { /* ignore */ }
  return { key: '', from: 'none' };
}

export async function embedTexts(texts, { timeoutMs = 30000 } = {}) {
  const { key } = resolveKey();
  if (!key) throw new Error('没有可用的 TokenHub key（设 TOKENHUB_API_KEY，或在 ~/.dsh/.credentials.yaml 里）');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(API, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: MODEL, input: texts, encoding_format: 'float' }),
      signal: ctrl.signal,
    });
    if (!resp.ok) throw new Error(`embedding HTTP ${resp.status}`);
    const json = await resp.json();
    if (!Array.isArray(json.data)) throw new Error('embedding 响应格式异常');
    return { vectors: json.data.map((d) => d.embedding), tokens: json.usage?.total_tokens || 0 };
  } finally {
    clearTimeout(timer);
  }
}

export function loadVectors(busDir) {
  try {
    const j = JSON.parse(fs.readFileSync(vectorsPath(busDir), 'utf8'));
    if (j?.model !== MODEL) return { model: MODEL, dim: DIM, items: {} };
    return j;
  } catch {
    return { model: MODEL, dim: DIM, items: {} };
  }
}

function saveVectors(busDir, store) {
  ensureDir(busDir);
  atomicWrite(vectorsPath(busDir), JSON.stringify(store));
}

/** 估算建库成本（按 ¥0.7/百万 token）。 */
export function estimateCost(docs, avgTokens = 130) {
  const tokens = docs * avgTokens;
  return { tokens, cny: (tokens / 1e6) * 0.7 };
}

/**
 * 建/增量更新向量库。
 * @param {Array} events
 * @param {{busDir:string, limit?:number, batch?:number, kinds?:Set<string>, onProgress?:Function}} opts
 */
export async function buildVectors(events, opts) {
  const { busDir, limit = 2000, batch = 48, kinds = HIGH_VALUE, onProgress = () => {} } = opts;
  const store = loadVectors(busDir);
  const seenIds = new Set();
  const targets = events
    .filter((e) => kinds.has(e.kind) && (e.text || '').trim().length > 8 && !store.items[e.id])
    .filter((e) => (seenIds.has(e.id) ? false : (seenIds.add(e.id), true)))
    .slice(-limit);

  let done = 0;
  let tokens = 0;
  for (let i = 0; i < targets.length; i += batch) {
    const chunk = targets.slice(i, i + batch);
    const { vectors, tokens: used } = await embedTexts(chunk.map((e) => e.text.slice(0, 2000)));
    tokens += used;
    chunk.forEach((e, k) => {
      if (vectors[k]) store.items[e.id] = vectors[k].map((v) => Math.round(v * 1e5) / 1e5);
    });
    done += chunk.length;
    saveVectors(busDir, store); // 断点续跑：每批落盘
    onProgress({ done, total: targets.length, tokens });
  }
  return { added: done, tokens, total: Object.keys(store.items).length };
}

function cosine(a, b) {
  let dot = 0; let na = 0; let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** 真正的精排实现（busDir 明确）。失败返回 null，调用方降级 BM25。 */
export async function rerank(busDir, events, candidateIds, query) {
  try {
    const store = loadVectors(busDir);
    const withVec = candidateIds.filter((id) => store.items[id]);
    if (!withVec.length) return null;
    const { vectors } = await embedTexts([query]);
    const q = vectors[0];
    const scored = withVec.map((id) => ({ id, score: cosine(q, store.items[id]) }));
    scored.sort((a, b) => b.score - a.score);
    return scored;
  } catch {
    return null; // 网络/额度/格式任何问题 → 降级 BM25
  }
}

export { cosine };
