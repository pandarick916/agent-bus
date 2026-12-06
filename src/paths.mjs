// 发现两侧会话日志的位置，并把「项目目录」映射到各自的会话目录。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';

export const HOME = os.homedir();
export const DSH_HOME = process.env.DSH_HOME || path.join(HOME, '.dsh');
export const WB_HOME = process.env.AGENT_BUS_WORKBUDDY_HOME || path.join(HOME, '.workbuddy');

export const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

export function normalizeCwd(p) {
  if (!p) return '';
  return String(p).replace(/\//g, '\\').replace(/\\+$/, '');
}

export function sameCwd(a, b) {
  if (!a || !b) return false;
  return normalizeCwd(a).toLowerCase() === normalizeCwd(b).toLowerCase();
}

/** 从 buf 的 offset 开始，尽量解码若干个连续的 zstd 帧。返回已解码文本与安全游标。
 *  注意：Node 对「被截断的帧」不会报错，而是吐出半截内容，所以只接受以换行结尾的帧，
 *  否则游标停在帧首，等下一次追加后再试——避免把半条记录当完整记录吞掉。 */
export function decodeZstdFrames(buf, offset = 0) {
  let text = '';
  let pos = offset;
  let safe = offset;
  while (true) {
    const start = buf.indexOf(ZSTD_MAGIC, pos);
    if (start < 0) break;
    const next = buf.indexOf(ZSTD_MAGIC, start + 4);
    const end = next < 0 ? buf.length : next;
    let out;
    try {
      out = zlib.zstdDecompressSync(buf.subarray(start, end)).toString('utf8');
    } catch {
      pos = start + 4;
      continue;
    }
    if (end === buf.length && !out.endsWith('\n')) {
      // 最后一帧还没写完：不消费它
      break;
    }
    text += out;
    safe = end;
    pos = end;
  }
  return { text, safe };
}

/** DSH 会话文件头里的 cwd（用于确认该会话属于哪个项目）。 */
export function readDshCwd(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(Math.min(65536, fs.fstatSync(fd).size));
    fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const { text } = decodeZstdFrames(buf, 0);
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let o;
      try { o = JSON.parse(line); } catch { continue; }
      if (o.type === 'session' && o.cwd) return o.cwd;
    }
  } catch { /* ignore */ }
  return null;
}

/** WorkBuddy 会话文件里的 cwd（cwd 字段或 user_info 里的 Workspace Folder）。 */
export function readWorkbuddyCwd(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const size = Math.min(131072, fs.fstatSync(fd).size);
    const buf = Buffer.alloc(size);
    fs.readSync(fd, buf, 0, size, 0);
    fs.closeSync(fd);
    const lines = buf.toString('utf8').split('\n');
    lines.pop(); // 最后一行可能被截断
    for (const line of lines) {
      if (!line.trim()) continue;
      let o;
      try { o = JSON.parse(line); } catch { continue; }
      if (typeof o.cwd === 'string' && o.cwd) return o.cwd;
      if (o.type === 'message' && Array.isArray(o.content)) {
        const text = o.content.map((c) => c.text || '').join('\n');
        const m = text.match(/Workspace Folder:\s*([^\r\n<]+)/);
        if (m) return m[1].trim();
      }
    }
  } catch { /* ignore */ }
  return null;
}

export function listDir(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}

// 全量会话索引：扫一次两个根目录，所有工作区共用，避免每个项目各扫一遍
let indexCache = { at: 0, dsh: [], wb: [] };
const INDEX_TTL_MS = 60000;

export function clearSessionIndex() {
  indexCache = { at: 0, dsh: [], wb: [] };
}

function buildIndex() {
  const dsh = [];
  const root = path.join(DSH_HOME, 'sessions');
  for (const ent of listDir(root)) {
    if (!ent.isDirectory()) continue;
    const dir = path.join(root, ent.name);
    for (const f of listDir(dir)) {
      const p = path.join(dir, f.name);
      if (f.isFile() && f.name.endsWith('.zstd')) dsh.push({ file: p, session: path.basename(f.name, '.jsonl.zstd') });
      else if (f.isDirectory()) {
        for (const g of listDir(p)) {
          if (g.isFile() && g.name.endsWith('.zstd')) dsh.push({ file: path.join(p, g.name), session: f.name });
        }
      }
    }
  }
  const wb = [];
  const wroot = path.join(WB_HOME, 'projects');
  for (const ent of listDir(wroot)) {
    if (!ent.isDirectory()) continue;
    const dir = path.join(wroot, ent.name);
    for (const f of listDir(dir)) {
      if (f.isFile() && f.name.endsWith('.jsonl')) wb.push({ file: path.join(dir, f.name), session: path.basename(f.name, '.jsonl') });
    }
  }
  return { dsh, wb };
}

function sessionIndex() {
  if (Date.now() - indexCache.at < INDEX_TTL_MS && (indexCache.dsh.length || indexCache.wb.length)) return indexCache;
  const built = buildIndex();
  indexCache = { at: Date.now(), ...built };
  flushCwdCache();
  return indexCache;
}

/** 某个项目在 DSH 侧的全部会话文件（{file, session}）。 */
export function findDshSessions(projectDir) {
  return sessionIndex().dsh
    .filter((s) => sameCwd(cachedCwd(s.file, readDshCwd), projectDir))
    .sort((a, b) => a.file.localeCompare(b.file));
}

/** 某个项目在 WorkBuddy 侧的全部会话文件。 */
export function findWorkbuddySessions(projectDir) {
  return sessionIndex().wb
    .filter((s) => sameCwd(cachedCwd(s.file, readWorkbuddyCwd), projectDir))
    .sort((a, b) => a.file.localeCompare(b.file));
}

export function statOf(file) {
  try { const s = fs.statSync(file); return { size: s.size, mtimeMs: s.mtimeMs }; } catch { return { size: 0, mtimeMs: 0 }; }
}

// 会话文件的 cwd 一旦确定就不会再变：成功结果永久缓存，失败结果 30 秒后重试
const cwdCache = new Map();

// 跨进程缓存：status/brief 每次都是新进程，内存缓存等于没有。
// 按 (文件, size, mtime) 记 cwd，命中就不读文件头 —— 200 个会话从 ~700ms 降到几十毫秒。
const CWD_CACHE_FILE = path.join(HOME, '.agent-bus', 'cwd-cache.json');
let diskCache = null;
let diskDirty = false;

function loadDiskCache() {
  if (diskCache) return diskCache;
  try { diskCache = JSON.parse(fs.readFileSync(CWD_CACHE_FILE, 'utf8')); } catch { diskCache = {}; }
  return diskCache;
}

export function flushCwdCache() {
  if (!diskDirty || !diskCache) return;
  try {
    fs.mkdirSync(path.dirname(CWD_CACHE_FILE), { recursive: true });
    fs.writeFileSync(CWD_CACHE_FILE, JSON.stringify(diskCache));
    diskDirty = false;
  } catch { /* 缓存写失败不影响主流程 */ }
}

process.once('exit', flushCwdCache);

function cachedCwd(file, reader) {  const hit = cwdCache.get(file);
  if (hit && hit.cwd) return hit.cwd;
  const st = statOf(file);
  const disk = loadDiskCache()[file];
  if (disk && disk.size === st.size && disk.mtimeMs === st.mtimeMs && disk.cwd) {
    cwdCache.set(file, { cwd: disk.cwd, ...st, at: Date.now() });
    return disk.cwd;
  }
  const cwd = reader(file);
  cwdCache.set(file, { cwd, ...st, at: Date.now() });
  loadDiskCache()[file] = { cwd, size: st.size, mtimeMs: st.mtimeMs };
  diskDirty = true;
  return cwd;
}
