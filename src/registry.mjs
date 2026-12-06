// 已接入工作区的登记表：让 WorkBuddy 的常驻便签知道「这台机器上还有哪些工作区接了 bus」。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { atomicWrite } from './store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export function registryPath() {
  return process.env.AGENT_BUS_REGISTRY || path.join(HERE, '..', 'data', 'projects.json');
}

let cache = { at: 0, list: [] };
export function readRegistry() {
  if (Date.now() - cache.at < 30000) return cache.list;
  try {
    const list = JSON.parse(fs.readFileSync(registryPath(), 'utf8'));
    cache = { at: Date.now(), list: Array.isArray(list) ? list.filter((p) => typeof p === 'string') : [] };
  } catch {
    cache = { at: Date.now(), list: [] };
  }
  return cache.list;
}

/** 测试用的临时目录不该进登记表。 */
function isJunk(p) {
  const t = String(p).toLowerCase();
  return t.startsWith(os.tmpdir().toLowerCase()) || /[\\/]tmp[\\/]/i.test(t) || t.includes('agent-bus-e2e');
}

export function registerProject(project) {
  if (isJunk(project)) return readRegistry();
  const list = readRegistry().filter((x) => !isJunk(x));
  if (!list.some((p) => path.resolve(p).toLowerCase() === path.resolve(project).toLowerCase())) {
    list.push(path.resolve(project));
    atomicWrite(registryPath(), JSON.stringify(list, null, 2) + '\n');
  } else if (list.length !== readRegistry().length) {
    atomicWrite(registryPath(), JSON.stringify(list, null, 2) + '\n');
  }
  cache = { at: 0, list }; // 写完立刻失效缓存
  return list;
}

export function projectLabel(p) {
  const parts = String(p).split(/[\\/]/).filter(Boolean);
  return parts.slice(-2).join('/') || p;
}
