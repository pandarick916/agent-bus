// 回归测试：专家必须同时装进 marketplace 目录并登记 marketplace.json，
// 否则 WorkBuddy 的专家列表里看不到（实测踩过）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('installExpert writes marketplace dir and marketplace.json entry', async () => {
  const wb = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-home-'));
  process.env.AGENT_BUS_WORKBUDDY_HOME = wb;
  try {
    const { installExpert } = await import('../src/workbuddy.mjs');
    const r = installExpert({ force: true });
    assert.equal(r.ok, true, 'installExpert 应该成功');

    const pluginDir = path.join(wb, 'plugins', 'marketplaces', 'my-experts', 'plugins', 'agent-bus-operator');
    assert.ok(
      fs.existsSync(path.join(pluginDir, '.codebuddy-plugin', 'plugin.json')),
      'marketplace 的插件目录里应该有 plugin.json',
    );

    const mf = path.join(wb, 'plugins', 'marketplaces', 'my-experts', '.codebuddy-plugin', 'marketplace.json');
    const data = JSON.parse(fs.readFileSync(mf, 'utf8'));
    const entry = data.plugins.find((p) => p.name === 'agent-bus-operator');
    assert.ok(entry, 'marketplace.json 应该有 agent-bus-operator 条目');
    assert.equal(entry.source, './plugins/agent-bus-operator');
    assert.ok(entry.version, '条目要有版本');

    // 版本单一来源：marketplace 副本与条目都必须等于 package.json 的版本（不能停在模板的 1.0.0）
    const pkgVersion = JSON.parse(
      fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ).version;
    assert.equal(entry.version, pkgVersion, 'marketplace.json 版本应对齐 package.json');
    const mktPlugin = JSON.parse(
      fs.readFileSync(path.join(pluginDir, '.codebuddy-plugin', 'plugin.json'), 'utf8'),
    );
    assert.equal(mktPlugin.version, pkgVersion, 'marketplace 副本的 plugin.json 版本应对齐 package.json');

    // 幂等：再装一次不应重复添加
    installExpert({ force: true });
    const again = JSON.parse(fs.readFileSync(mf, 'utf8'));
    assert.equal(again.plugins.filter((p) => p.name === 'agent-bus-operator').length, 1, '不应重复条目');

    // 上架字段硬约束：职业名非空，tags 3 个、quickPrompts 3 个、头像存在
    const j = mktPlugin;
    const prof = j.profession?.zh || j.profession?.en || '';
    assert.ok(prof.length >= 3 && prof.length <= 100, `职业名长度异常: ${prof.length}`);
    assert.equal((j.tags || []).length, 3, 'tags 应保持 3 个');
    assert.equal((j.quickPrompts || []).length, 3, 'quickPrompts 应保持 3 个');
    if (j.avatar) assert.ok(fs.existsSync(path.join(pluginDir, j.avatar)), '头像文件应存在');

    // SEO：官方搜索标签 keywords 必须是非空、无重复的英文小写数组
    assert.ok(Array.isArray(j.keywords) && j.keywords.length >= 5, 'keywords 搜索标签至少 5 个');
    assert.equal(new Set(j.keywords).size, j.keywords.length, 'keywords 不应重复');
    assert.ok(j.keywords.every((k) => /^[a-z][a-z0-9-]*$/.test(k)), 'keywords 应为英文小写连字符');
  } finally {
    fs.rmSync(wb, { recursive: true, force: true });
    delete process.env.AGENT_BUS_WORKBUDDY_HOME;
  }
});
