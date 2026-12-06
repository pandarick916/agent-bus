// 配置迁移回归：老 config 不炸，新字段自动补齐，用户自定义不丢。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadConfig, migrateConfig, CONFIG_SCHEMA } from '../src/store.mjs';

const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cfg-'));

test('migrateConfig：纯函数补字段、保留用户值', () => {
  const r = migrateConfig({ version: 1, windowHours: 12, inject: { agentsMd: true }, mine: 7 }, 'D:/p');
  assert.equal(r.changed, true);
  assert.equal(r.from, 0);
  assert.equal(r.config.schemaVersion, CONFIG_SCHEMA);
  assert.equal(r.config.windowHours, 12);
  assert.equal(r.config.mine, 7);
  assert.equal(r.config.inject.claudeMd, true);
  assert.equal(r.config.inject.agentsMd, true);
});

test('loadConfig：老文件读一次就落盘升级，二次读取稳定', () => {
  const dir = tmpdir();
  fs.mkdirSync(path.join(dir, '.agent-bus'), { recursive: true });
  const file = path.join(dir, '.agent-bus', 'config.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, project: dir, windowHours: 12, inject: { agentsMd: true }, myCustom: 'keep-me' }));

  const cfg = loadConfig(dir);
  assert.equal(cfg.schemaVersion, CONFIG_SCHEMA);
  assert.equal(cfg.windowHours, 12, '用户值必须赢');
  assert.equal(cfg.myCustom, 'keep-me');
  assert.equal(cfg.inject.claudeMd, true);

  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(onDisk.schemaVersion, CONFIG_SCHEMA, '迁移结果要写回磁盘');
  assert.equal(onDisk.myCustom, 'keep-me');

  const again = loadConfig(dir);
  assert.equal(again.schemaVersion, CONFIG_SCHEMA);
});

test('migrateConfig：当前版本再跑不产生变化', () => {
  const dir = tmpdir();
  fs.mkdirSync(path.join(dir, '.agent-bus'), { recursive: true });
  const file = path.join(dir, '.agent-bus', 'config.json');
  loadConfig(dir); // 不存在 -> null
  fs.writeFileSync(file, JSON.stringify({ schemaVersion: CONFIG_SCHEMA, version: 1, project: dir, busDir: '.agent-bus', windowHours: 48, briefMinutes: 5, retentionDays: 30, backupDays: 14, digestChars: 1400, restartDaily: true, restartHour: 4, restartAfterHours: 12, maxRssMb: 384, inject: { agentsMd: true, claudeMd: true, workbuddyMemory: true } }));
  const before = fs.readFileSync(file, 'utf8');
  loadConfig(dir);
  assert.equal(fs.readFileSync(file, 'utf8'), before, '已是当前版本时不应重写');
});
