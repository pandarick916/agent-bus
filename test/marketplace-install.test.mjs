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
  } finally {
    fs.rmSync(wb, { recursive: true, force: true });
    delete process.env.AGENT_BUS_WORKBUDDY_HOME;
  }
});
