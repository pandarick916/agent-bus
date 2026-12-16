// 把「全套 WorkBuddy 侧资产」装进去：3 个技能 + 1 个专家（单 agent 类型）。
// 全部来自 templates/workbuddy，可重复执行（幂等），写 JSON 前先备份。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WB_HOME } from './paths.mjs';
import { atomicWrite, ensureDir } from './store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TPL = path.join(HERE, '..', 'templates', 'workbuddy');
const EXPERT_ID = 'agent-bus-operator';
const MARKETPLACE = 'my-experts';
// 版本单一来源：包自身的 package.json；模板里的 version 只作兜底
const PKG = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(HERE, '..', 'package.json'), 'utf8')); } catch { return {}; }
})();
const EXPERT_VERSION = PKG.version || '1.0.0';

export const SKILL_NAMES = ['agent-bus', 'agent-bus-handoff', 'agent-bus-verify'];

function readJsonSafe(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function backupOnce(file) {
  if (!fs.existsSync(file)) return;
  const bak = `${file}.agent-bus.bak`;
  if (!fs.existsSync(bak)) fs.copyFileSync(file, bak);
}

function copyDir(src, dst) {
  ensureDir(dst);
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

/**
 * WorkBuddy 的专家列表读的是 marketplace 目录，不是 cache。
 * 少写这一层，专家装完也不会出现在列表里（已实测）。
 */
function installMarketplace(srcDir, version, description) {
  const mktRoot = path.join(WB_HOME, 'plugins', 'marketplaces', MARKETPLACE);
  const pluginDir = path.join(mktRoot, 'plugins', EXPERT_ID);
  copyDir(srcDir, pluginDir);

  // marketplace 目录里的 plugin.json 也要对齐当前版本（模板可能落后）
  const mktPlugin = path.join(pluginDir, '.codebuddy-plugin', 'plugin.json');
  try {
    const pm = JSON.parse(fs.readFileSync(mktPlugin, 'utf8'));
    if (pm.version !== version) {
      pm.version = version;
      fs.writeFileSync(mktPlugin, JSON.stringify(pm, null, 2) + '\n', 'utf8');
    }
  } catch { /* plugin.json 不存在或不可解析时跳过 */ }

  const mf = path.join(mktRoot, '.codebuddy-plugin', 'marketplace.json');
  const data = readJsonSafe(mf, { plugins: [] });
  data.plugins = Array.isArray(data.plugins) ? data.plugins : [];
  const entry = {
    name: EXPERT_ID,
    source: `./plugins/${EXPERT_ID}`,
    description,
    version,
  };
  const i = data.plugins.findIndex((p) => p && p.name === EXPERT_ID);
  if (i >= 0) data.plugins[i] = entry;
  else data.plugins.push(entry);
  ensureDir(path.dirname(mf));
  backupOnce(mf);
  atomicWrite(mf, JSON.stringify(data, null, 2) + '\n');
  return { pluginDir, manifest: mf, entries: data.plugins.length, added: i < 0 };
}

/** 装/修技能。force=false 时只在缺失时写，避免覆盖用户改过的版本。 */
export function installSkills({ force = false } = {}) {
  const results = [];
  for (const name of SKILL_NAMES) {
    const src = path.join(TPL, 'skills', name, 'SKILL.md');
    const dst = path.join(WB_HOME, 'skills', name, 'SKILL.md');
    if (!fs.existsSync(src)) { results.push({ name, action: 'template-missing' }); continue; }
    const exists = fs.existsSync(dst);
    if (exists && !force) { results.push({ name, action: 'present' }); continue; }
    ensureDir(path.dirname(dst));
    fs.copyFileSync(src, dst);
    results.push({ name, action: exists ? 'updated' : 'created' });
  }
  return results;
}

/** 装专家包并登记（installed_plugins.json + experts/custom/<user>/experts.json）。 */
export function installExpert({ force = false } = {}) {
  const srcDir = path.join(TPL, 'expert-operator');
  const installPath = path.join(WB_HOME, 'plugins', 'cache', MARKETPLACE, EXPERT_ID, EXPERT_VERSION);
  const srcPlugin = path.join(srcDir, '.codebuddy-plugin', 'plugin.json');
  const srcAgent = path.join(srcDir, 'agents', `${EXPERT_ID}.md`);
  if (!fs.existsSync(srcPlugin) || !fs.existsSync(srcAgent)) return { ok: false, reason: '模板缺失' };

  ensureDir(path.join(installPath, '.codebuddy-plugin'));
  ensureDir(path.join(installPath, 'agents'));
  fs.copyFileSync(srcPlugin, path.join(installPath, '.codebuddy-plugin', 'plugin.json'));
  fs.copyFileSync(srcAgent, path.join(installPath, 'agents', `${EXPERT_ID}.md`));
  fs.writeFileSync(path.join(installPath, '.downloaded_at'), String(Date.now()), 'utf8');

  // 0) marketplace 目录 + marketplace.json（WorkBuddy 专家列表真正读的地方）
  let manifest = {};
  try { manifest = JSON.parse(fs.readFileSync(srcPlugin, 'utf8')); } catch { manifest = {}; }
  // 模板里的 version 可能落后；安装时统一对齐到当前包版本
  if (manifest.version !== EXPERT_VERSION) {
    manifest.version = EXPERT_VERSION;
    fs.writeFileSync(path.join(installPath, '.codebuddy-plugin', 'plugin.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  }
  const mkt = installMarketplace(
    srcDir,
    EXPERT_VERSION,
    (manifest.displayDescription && (manifest.displayDescription.zh || manifest.displayDescription.en)) || manifest.description || '',
  );

  // 1) installed_plugins.json
  const pluginsFile = path.join(WB_HOME, 'plugins', 'installed_plugins.json');
  const plugins = readJsonSafe(pluginsFile, { version: 2, plugins: {} });
  plugins.plugins = plugins.plugins || {};
  const key = `${EXPERT_ID}@${MARKETPLACE}`;
  const now = new Date().toISOString();
  if (!plugins.plugins[key] || force) {
    plugins.plugins[key] = [{
      scope: 'user',
      installPath,
      version: EXPERT_VERSION,
      installedAt: plugins.plugins[key]?.[0]?.installedAt || now,
      lastUpdated: now,
    }];
    backupOnce(pluginsFile);
    atomicWrite(pluginsFile, JSON.stringify(plugins, null, 2) + '\n');
  }

  // 2) experts/custom/<userId>/experts.json
  const customRoot = path.join(WB_HOME, 'experts', 'custom');
  let userDir = null;
  try {
    userDir = fs.readdirSync(customRoot, { withFileTypes: true }).find((d) => d.isDirectory());
    userDir = userDir ? path.join(customRoot, userDir.name) : null;
  } catch { userDir = null; }
  if (!userDir) {
    userDir = path.join(customRoot, 'agent-bus');
    ensureDir(userDir);
  }
  const expertsFile = path.join(userDir, 'experts.json');
  const list = readJsonSafe(expertsFile, []);
  const arr = Array.isArray(list) ? list : [];
  if (!arr.includes(EXPERT_ID)) {
    arr.push(EXPERT_ID);
    backupOnce(expertsFile);
    atomicWrite(expertsFile, JSON.stringify(arr, null, 2) + '\n');
  }

  return { ok: true, installPath, key, expertsFile, marketplace: mkt };
}

export function ensureAll(opts = {}) {
  const skills = installSkills(opts);
  const expert = installExpert(opts);
  const missing = skills.filter((s) => s.action === 'template-missing').map((s) => s.name);
  return { skills, expert, ok: expert.ok && missing.length === 0, missing };
}

export function skillsState() {
  return SKILL_NAMES.map((name) => ({
    name,
    installed: fs.existsSync(path.join(WB_HOME, 'skills', name, 'SKILL.md')),
  }));
}

export function expertState() {
  const installPath = path.join(WB_HOME, 'plugins', 'cache', MARKETPLACE, EXPERT_ID, EXPERT_VERSION);
  const pluginsFile = path.join(WB_HOME, 'plugins', 'installed_plugins.json');
  const plugins = readJsonSafe(pluginsFile, { plugins: {} });
  const registered = !!plugins.plugins?.[`${EXPERT_ID}@${MARKETPLACE}`];
  return { installed: fs.existsSync(path.join(installPath, '.codebuddy-plugin', 'plugin.json')), registered, installPath };
}
