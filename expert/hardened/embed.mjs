// 安全版：不做任何云端语义检索。
// 不读取任何凭据文件，不发起任何网络请求，纯本地 BM25 检索。
export function vectorsPath(busDir) {
  return busDir + '/vectors.ndjson';
}

export function resolveKey() {
  return null;
}

export async function embedTexts() {
  throw new Error('安全版不含云端语义检索：不读取凭据、不联网');
}

export function loadVectors() {
  return { items: {}, dim: 0 };
}

export function estimateCost(docs = 0, avgTokens = 130) {
  const tokens = docs * avgTokens;
  return { tokens, cny: 0 };
}

export async function buildVectors() {
  throw new Error('安全版不含云端语义检索：不读取凭据、不联网');
}

export async function rerank() {
  return null;
}

export function cosine() {
  return 0;
}
