// 交接包（handoff）：把「一个文件夹 + 一份说明 + 一份清单」做成可创建、可接续、可验收的实体。
// 和 note 的区别：note 是文本留言，handoff 是带目录、清单、结果的交付单元，gate 可以直接验清单。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const slugify = (s) => String(s || '').toLowerCase()
  .replace(/[^\w\u4e00-\u9fa5-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'handoff';

export function handoffRoot(busDir) {
  return path.join(busDir, 'handoff');
}

export function newHandoff(project, busDir, { title, agent = 'dsh', next = '', blocked = '', files = [], note = '' }) {
  const ts = new Date();
  const stamp = `${ts.getFullYear()}${String(ts.getMonth() + 1).padStart(2, '0')}${String(ts.getDate()).padStart(2, '0')}-${String(ts.getHours()).padStart(2, '0')}${String(ts.getMinutes()).padStart(2, '0')}`;
  const id = `${stamp}-${crypto.createHash('sha1').update(String(title) + Math.random()).digest('hex').slice(0, 6)}`;
  const dir = path.join(handoffRoot(busDir), `${id}-${slugify(title)}`);
  fs.mkdirSync(dir, { recursive: true });

  const manifest = {
    id,
    title: String(title || '').trim() || '(未命名交接)',
    from: agent,
    createdAt: ts.toISOString(),
    status: 'open',
    items: files.map((f, i) => (typeof f === 'string' ? { id: String(i + 1).padStart(2, '0'), path: f } : f)),
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'HANDOFF.md'), handoffDoc(manifest, { next, blocked, note }), 'utf8');
  return { id, dir, manifest };
}

function handoffDoc(m, { next = '', blocked = '', note = '', result = '' } = {}) {
  const lines = [
    `# 交接：${m.title}`,
    '',
    `- 交接号：\`${m.id}\``,
    `- 交出方：${m.from}`,
    `- 创建时间：${m.createdAt}`,
    `- 状态：${m.status}`,
    '',
    '## 停在哪',
    `- 本包 ${m.items.length} 项产出，清单见 \`manifest.json\``,
    '',
    '## 下一步',
    next ? `- ${next}` : '- （接手方自行判断）',
    '',
    '## 卡在哪',
    blocked ? `- ${blocked}` : '- 无',
  ];
  if (note) lines.push('', '## 备注', note);
  if (result) lines.push('', '## 结果', result);
  lines.push('', '## 接手方式', '', '1. 读本文件与 `manifest.json`；', '2. 逐项核对，缺项写出原因；', '3. 完成后用 `bus handoff close <交接号> --result "..."` 关闭。');
  return lines.join('\n') + '\n';
}

export function listHandoffs(busDir) {
  const root = handoffRoot(busDir);
  let dirs = [];
  try { dirs = fs.readdirSync(root).filter((d) => fs.statSync(path.join(root, d)).isDirectory()); } catch { return []; }
  const out = [];
  for (const d of dirs) {
    const mf = path.join(root, d, 'manifest.json');
    try {
      const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
      out.push({ id: m.id, dir: path.join(root, d), title: m.title, status: m.status, from: m.from, createdAt: m.createdAt, items: (m.items || []).length });
    } catch { /* 跳过坏包 */ }
  }
  return out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export function findHandoff(busDir, id) {
  return listHandoffs(busDir).find((h) => h.id === id || h.id.startsWith(id));
}

export function closeHandoff(busDir, id, { result = '', agent = 'dsh' } = {}) {
  const h = findHandoff(busDir, id);
  if (!h) return { ok: false, reason: `找不到交接号 ${id}` };
  const mf = path.join(h.dir, 'manifest.json');
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  m.status = 'closed';
  m.closedAt = new Date().toISOString();
  m.closedBy = agent;
  fs.writeFileSync(mf, JSON.stringify(m, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(h.dir, 'RESULT.md'), `# 交接结果：${m.title}\n\n- 交接号：\`${m.id}\`\n- 关闭方：${agent}\n- 关闭时间：${m.closedAt}\n\n${result || '（未填写）'}\n`, 'utf8');
  return { ok: true, id: m.id, dir: h.dir };
}
