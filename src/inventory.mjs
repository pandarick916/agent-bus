// 双向能力盘点：把「对方有什么技能/专家/插件/记忆」摸清楚，而不是只留一张便签。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { WB_HOME, DSH_HOME } from './paths.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const list = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };

/** 从 SKILL.md 的前置元数据里抽出 name / description（支持 | > |- >- 块，容忍 BOM）。 */
export function parseSkillFrontmatter(text) {
  const src = String(text || '').replace(/^\uFEFF/, '');
  const lines = src.split('\n');
  const meta = { name: '', description: '' };

  const firstParagraph = (arr) => {
    for (const raw of arr) {
      const l = raw.trim();
      if (!l || l === '---' || l.startsWith('#') || /^[a-zA-Z_][\w.-]*:\s/.test(l)) continue;
      return l;
    }
    return '';
  };

  if (lines[0].trim() !== '---') {
    meta.description = firstParagraph(lines);
    return meta;
  }

  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') { end = i; break; }
  }
  if (end < 0) end = Math.min(lines.length, 60);
  const fm = lines.slice(1, end);

  for (let i = 0; i < fm.length; i++) {
    const m = fm[i].match(/^([a-zA-Z_][\w.-]*):\s*(.*)$/);
    if (!m) continue;
    const key = m[1];
    let value = m[2].trim();
    if (key !== 'name' && key !== 'description') continue;

    if (/^[|>][+-]?$/.test(value)) {
      const block = [];
      for (let j = i + 1; j < fm.length; j++) {
        if (/^\s+\S/.test(fm[j]) || fm[j].trim() === '') block.push(fm[j].trim());
        else break;
      }
      value = block.join(' ').trim();
      i += block.length;
    }
    meta[key] = value.replace(/^['"]|['"]$/g, '').trim();
  }

  if (!meta.description) meta.description = firstParagraph(lines.slice(end + 1));
  return meta;
}

function summarize(text, n = 90) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

function readSkills(dir) {
  const out = [];
  for (const ent of list(dir)) {
    if (!ent.isDirectory()) continue;
    if (ent.name.startsWith('_') || /\.bak-/.test(ent.name)) continue;
    const f = path.join(dir, ent.name, 'SKILL.md');
    if (!fs.existsSync(f)) continue;
    const meta = parseSkillFrontmatter(read(f));
    out.push({ name: meta.name || ent.name, dir: ent.name, description: summarize(meta.description) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function dedupeByName(items) {
  const seen = new Set();
  return items.filter((x) => {
    if (seen.has(x.name)) return false;
    seen.add(x.name);
    return true;
  });
}

/** WorkBuddy 侧的完整盘点。 */
export function workbuddyInventory() {
  const skills = readSkills(path.join(WB_HOME, 'skills'));

  const installed = readJson(path.join(WB_HOME, 'plugins', 'installed_plugins.json'));
  const plugins = [];
  const experts = [];
  for (const [key, arr] of Object.entries(installed?.plugins || {})) {
    const [name, marketplace = ''] = key.split('@');
    const item = Array.isArray(arr) ? arr[0] : arr;
    const entry = { name, marketplace, version: item?.version || '' };
    if (/experts?$/i.test(marketplace) || marketplace === 'my-experts') experts.push(entry);
    else plugins.push(entry);
  }
  for (const ent of list(path.join(WB_HOME, 'experts'))) {
    if (ent.isDirectory() && ent.name !== 'custom') experts.push({ name: ent.name, marketplace: 'local', version: '' });
  }

  const mcp = readJson(path.join(WB_HOME, 'mcp.json'));
  const mcpServers = Object.keys(mcp?.mcpServers || {}).map((k) => ({
    name: k,
    disabled: mcp.mcpServers[k]?.disabled === true,
  }));

  const memoryFile = (() => {
    const ident = list(WB_HOME).find((d) => d.isDirectory() && /^user-/.test(d.name));
    const f = ident ? path.join(WB_HOME, ident.name, 'MEMORY.md') : path.join(WB_HOME, 'MEMORY.md');
    return fs.existsSync(f) ? f : null;
  })();
  const memory = memoryFile
    ? read(memoryFile).split('\n').filter((l) => /^##\s+\S/.test(l)).map((l) => l.replace(/^##\s+/, '').trim()).slice(0, 12)
    : [];

  const appVersion = (() => {
    const launch = readJson(path.join(WB_HOME, 'last-launch.json'));
    if (launch?.version) return launch.version;
    const s = readJson(path.join(WB_HOME, 'sessions', '20556.json'));
    if (s?.version) return s.version;
    try {
      const f = list(path.join(WB_HOME, 'sessions')).filter((e) => e.name.endsWith('.json'))[0];
      return f ? readJson(path.join(WB_HOME, 'sessions', f.name))?.version || '' : '';
    } catch { return ''; }
  })();

  const projects = list(path.join(WB_HOME, 'projects')).filter((e) => e.isDirectory()).map((e) => e.name);

  return {
    agent: 'workbuddy',
    version: appVersion,
    skills,
    experts: dedupeByName(experts).sort((a, b) => a.name.localeCompare(b.name)),
    plugins: dedupeByName(plugins).sort((a, b) => a.name.localeCompare(b.name)),
    mcpServers,
    memory,
    memoryFile,
    projects,
    scannedAt: new Date().toISOString(),
  };
}

/** DSH 侧所有「能从磁盘读到」的升级/配置信号。用来判断能力快照是否过期。 */
export function dshFingerprintInputs() {
  const profileDir = path.join(DSH_HOME, 'profiles', process.env.DSH_PROFILE || 'desktop');
  const runtime = readJson(path.join(DSH_HOME, 'dsh-runtimes', 'dsh-primary-runtime', 'runtime.json')) || {};
  const pkg = readJson(path.join(profileDir, 'package.json')) || {};
  const hash = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 16);
  return {
    desktopVersion: runtime.desktopVersion || null,
    payloadDigest: runtime.payloadDigest || null,
    profileHash: hash(JSON.stringify({ bundles: pkg?.dsh?.profile?.bundles || [], deps: pkg.dependencies || {} })),
    patchHash: hash(read(path.join(profileDir, 'cordis.patch.yml'))),
    plugins: Object.keys(pkg.dependencies || {}).sort().join(','),
  };
}

export function dshFingerprint() {
  return createHash('sha256').update(JSON.stringify(dshFingerprintInputs())).digest('hex').slice(0, 16);
}

export function snapshotPath() {
  return path.join(HERE, '..', 'data', 'dsh-capabilities.json');
}

export function readSnapshot() {
  return readJson(snapshotPath()) || {};
}

/** DSH 侧盘点：静态能力快照 + 动态读取当前 profile 的插件组合。 */
export function dshInventory() {
  const profileDir = path.join(DSH_HOME, 'profiles', process.env.DSH_PROFILE || 'desktop');
  const pkg = readJson(path.join(profileDir, 'package.json'));
  const bundles = pkg?.dsh?.profile?.bundles || [];
  const dependencies = Object.entries(pkg?.dependencies || {}).map(([name, ver]) => ({ name, version: String(ver) }));

  const patch = read(path.join(profileDir, 'cordis.patch.yml'));
  const mounted = [...patch.matchAll(/^-\s+id:\s*([\w-]+)/gm)].map((m) => m[1]);

  const snapshotFile = path.join(HERE, '..', 'data', 'dsh-capabilities.json');
  const snapshot = readJson(snapshotFile) || {};
  const fp = dshFingerprint();

  return {
    agent: 'dsh',
    version: snapshot.version || '',
    profile: process.env.DSH_PROFILE || 'desktop',
    bundles,
    plugins: dependencies,
    mounted,
    skills: snapshot.skills || [],
    tools: snapshot.tools || [],
    strengths: snapshot.strengths || [],
    fingerprint: fp,
    snapshotAt: snapshot.generatedAt || null,
    stale: !!(snapshot._fingerprint && snapshot._fingerprint !== fp),
    scannedAt: new Date().toISOString(),
  };
}

/** 给注入用的一句话目录（严格控制长度）。 */
export function catalogLines(inv, { max = 6 } = {}) {
  const head = (arr, pick) => {
    const names = arr.slice(0, max).map(pick);
    return names.join('、') + (arr.length > max ? '…' : '');
  };
  const lines = [];
  if (inv.agent === 'workbuddy') {
    if (inv.version) lines.push(`- 版本 ${inv.version}`);
    if (inv.skills.length) lines.push(`- 技能 ${inv.skills.length} 个（前 ${Math.min(max, inv.skills.length)}）：${head(inv.skills, (s) => s.name)}`);
    if (inv.experts.length) lines.push(`- 专家 ${inv.experts.length} 个：${head(inv.experts, (e) => e.name)}`);
    if (inv.mcpServers.length) {
      const live = inv.mcpServers.filter((m) => !m.disabled);
      lines.push(`- 已接 MCP ${live.length} 个：${head(live, (m) => m.name)}`);
    }
  } else {
    if (inv.version) lines.push(`- 版本 ${inv.version}（profile ${inv.profile}）`);
    if (inv.bundles.length) lines.push(`- 组合：${inv.bundles.join('、')}`);
    if (inv.skills.length) lines.push(`- 技能：${head(inv.skills, (s) => s.name)}`);
    if (inv.strengths.length) lines.push(`- 擅长：${inv.strengths.slice(0, 3).join('；')}`);
  }
  return lines;
}
