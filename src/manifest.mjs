// 编号台账：把「27 个编号逐个对上」这种人工验收，变成机器可查的清点。
// 支持三种清单格式（都按顺序解析，谁先认出来用谁）：
//   1. JSON 数组：[{"id":"01","path":"a.jpg"}, ...]
//   2. JSON Lines：每行 {"id":..,"path":..}
//   3. 制表符/竖线文本：`01<TAB>a.jpg` 或 `01|a.jpg`
// 条目字段（都可选，除 id/path）：
//   check  —— 额外验证命令（shell 可执行）
//   kind   —— 'file'（默认，必须存在）| 'dir' | 'text'（文件里必须包含 value）
//   value  —— 配合 kind=text 的必需子串
import fs from 'node:fs';
import path from 'node:path';

export function parseManifest(file) {
  const raw = fs.readFileSync(file, 'utf8').trim();
  if (!raw) return [];
  if (raw.startsWith('[')) {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) throw new Error('清单不是数组');
    return arr.map(normalizeItem);
  }
  const lines = raw.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#'));
  const jsonl = lines.every((l) => l.trim().startsWith('{'));
  if (jsonl) return lines.map((l) => normalizeItem(JSON.parse(l)));
  return lines.map((l) => {
    const parts = l.split(/\t|\|/).map((x) => x.trim());
    return normalizeItem({ id: parts[0], path: parts[1] || parts[0], check: parts[2] });
  });
}

function normalizeItem(o) {
  if (!o || typeof o !== 'object') throw new Error('清单条目必须是对象');
  const id = String(o.id ?? o.编号 ?? '').trim();
  const p = String(o.path ?? o.file ?? o.文件 ?? '').trim();
  if (!id) throw new Error('清单条目缺少 id');
  if (!p) throw new Error(`清单条目 ${id} 缺少 path`);
  return { id, path: p, check: o.check ? String(o.check) : '', kind: o.kind || 'file', value: o.value ? String(o.value) : '' };
}

const exists = (abs, kind) => {
  try { return kind === 'dir' ? fs.statSync(abs).isDirectory() : fs.statSync(abs).isFile(); } catch { return false; }
};

/** 逐项验证；返回 {ok,total,passed,failed,items}。runCmd 由 gate 注入，便于统一 shell。 */
export function verifyManifest(project, items, runCmd = () => ({ code: 0 })) {
  const failed = [];
  const results = [];
  for (const it of items) {
    const abs = path.isAbsolute(it.path) ? it.path : path.join(project, it.path);
    let ok = true;
    let reason = '';
    if (it.kind === 'text') {
      try {
        const text = fs.readFileSync(abs, 'utf8');
        ok = !it.value || text.includes(it.value);
        if (!ok) reason = `缺少必需内容「${it.value}」`;
      } catch { ok = false; reason = '文件读不到'; }
    } else if (!exists(abs, it.kind)) {
      ok = false;
      reason = it.kind === 'dir' ? '目录不存在' : '文件不存在';
    }
    if (ok && it.check) {
      const r = runCmd(it.check);
      if (r.code !== 0) { ok = false; reason = `验证命令失败（exit ${r.code}）：${it.check}`; }
    }
    results.push({ id: it.id, path: it.path, ok, reason });
    if (!ok) failed.push({ id: it.id, path: it.path, reason });
  }
  return { ok: failed.length === 0, total: items.length, passed: items.length - failed.length, failed, items: results };
}

/** 从 glob 统计数量，例如 --expect 27 --glob "shots/*.jpg"。 */
export function countGlob(project, pattern) {
  const abs = path.isAbsolute(pattern) ? pattern : path.join(project, pattern);
  const dir = path.dirname(abs);
  const base = path.basename(abs);
  let re;
  try { re = new RegExp('^' + base.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$'); } catch { return 0; }
  try { return fs.readdirSync(dir).filter((f) => re.test(f)).length; } catch { return 0; }
}
