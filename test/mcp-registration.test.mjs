// MCP 全局注册的归属保护：次要项目的守护不能抢主项目的注册。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const wb = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-home-'));
process.env.AGENT_BUS_WORKBUDDY_HOME = wb; // 必须在 import 之前设置
fs.writeFileSync(path.join(wb, 'mcp.json'), JSON.stringify({
  mcpServers: {
    'agent-bus': { command: 'node', args: ['C:/repo/bin/bus.mjs', 'mcp', '--project', 'D:/projA'], env: {} },
  },
}, null, 2));

const { ensureMcp, currentMcpProject } = await import('../src/repair.mjs');

const cli = 'C:/repo/bin/bus.mjs';
const before = fs.readFileSync(path.join(wb, 'mcp.json'), 'utf8');

test('currentMcpProject 能读出现有注册目标', () => {
  assert.equal(currentMcpProject(), 'D:/projA');
});

test('adoptOnlySelf：别的项目在管时，本项目的守护不抢', () => {
  const r = ensureMcp('D:/projB', cli, { adoptOnlySelf: true });
  assert.equal(r.action, 'foreign');
  assert.equal(fs.readFileSync(path.join(wb, 'mcp.json'), 'utf8'), before, '文件必须保持不变');
});

test('显式 repair（用户意图）可以改注册', () => {
  const r = ensureMcp('D:/projB', cli, {});
  assert.ok(['restored', 'created'].includes(r.action), JSON.stringify(r));
  assert.equal(currentMcpProject(), 'D:/projB');
});

test('repair=false 只读检查，不写文件', () => {
  const snap = fs.readFileSync(path.join(wb, 'mcp.json'), 'utf8');
  const r = ensureMcp('D:/projC', cli, { repair: false });
  assert.equal(r.action, 'mismatch');
  assert.equal(fs.readFileSync(path.join(wb, 'mcp.json'), 'utf8'), snap);
});
