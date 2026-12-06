
// 新增能力（接力条 / 台账 / 交接包 / 角色 / 数据源）的回归测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { computeRelay, relayText, relayBlock } from '../src/relay.mjs';
import { parseManifest, verifyManifest, countGlob } from '../src/manifest.mjs';
import { newHandoff, listHandoffs, closeHandoff } from '../src/handoff.mjs';
import { resolveRole } from '../src/roles.mjs';
import { registerSource, listSources, collectFromSources } from '../src/sources.mjs';
import { renderDigest } from '../src/brief.mjs';
import { runGate } from '../src/gate.mjs';

const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-bus-feat-'));

// ===== 接力条 / 台账 / 交接包 / 角色 / 数据源 =====

test('接力条：从 note 里推断下一步与卡点，人工 relay 优先', () => {
  const now = Date.now();
  const events = [
    { id: 'n1', ts: now - 60000, agent: 'workbuddy', kind: 'note', text: '交差：做完了封面。下一步：等审稿' },
    { id: 'n2', ts: now - 30000, agent: 'dsh', kind: 'note', text: '卡在：缺正式 key' },
  ];
  const auto = computeRelay(events, { now });
  assert.match(auto.next, /等审稿/);
  assert.match(auto.blocked, /缺正式 key/);
  assert.equal(auto.source, 'auto');

  const manual = [...events, { id: 'r1', ts: now, agent: 'dsh', kind: 'relay', text: 'x', relay: { next: '人工定的下一步' } }];
  const r2 = computeRelay(manual, { now });
  assert.equal(r2.next, '人工定的下一步');
  assert.equal(r2.source, 'manual');
  assert.match(relayText(r2), /停在哪：/);
});

test('接力条：没有痕迹时也给三行占位，不崩', () => {
  const r = computeRelay([], { now: Date.now() });
  assert.equal(r.blocked, '无');
  assert.ok(r.stoppedAt.length > 0);
  assert.match(relayBlock(r), /### 接力条/);
});

test('清单台账：JSON 数组/TSV 都能读，缺项要点名', () => {
  const dir = tmpdir();
  fs.mkdirSync(path.join(dir, 'out'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'out', 'a.jpg'), 'x');
  fs.writeFileSync(path.join(dir, 'out', 'b.md'), '结论：通过');

  const json = path.join(dir, 'list.json');
  fs.writeFileSync(json, JSON.stringify([
    { id: '01', path: 'out/a.jpg' },
    { id: '02', path: 'out/b.md', kind: 'text', value: '通过' },
  ]));
  const items = parseManifest(json);
  assert.equal(items.length, 2);
  const r = verifyManifest(dir, items, () => ({ code: 0 }));
  assert.equal(r.ok, true, JSON.stringify(r.failed));

  const tsv = path.join(dir, 'list.tsv');
  fs.writeFileSync(tsv, '01\tout/a.jpg\n02\tout/b.md\n03\tout/missing.jpg\n');
  const r2 = verifyManifest(dir, parseManifest(tsv), () => ({ code: 0 }));
  assert.equal(r2.ok, false);
  assert.deepEqual(r2.failed.map((f) => f.id), ['03']);

  assert.equal(countGlob(dir, 'out/*.jpg'), 1);
});

test('门禁支持清单：数量与内容都要对上', () => {
  const dir = tmpdir();
  fs.mkdirSync(path.join(dir, 'shots'), { recursive: true });
  for (let i = 1; i <= 3; i++) fs.writeFileSync(path.join(dir, 'shots', `s${i}.jpg`), 'x');
  const list = path.join(dir, 'manifest.json');
  fs.writeFileSync(list, JSON.stringify([1, 2, 3].map((i) => ({ id: String(i), path: `shots/s${i}.jpg` }))));

  const ok = runGate({ project: dir, claim: '三张图都在', manifest: 'manifest.json', expect: 3, glob: 'shots/*.jpg', writeNote: false });
  assert.equal(ok.ok, true, ok.reasons.join('\n'));
  assert.equal(ok.manifest.passed, 3);
  assert.equal(ok.expect.got, 3);

  const bad = runGate({ project: dir, claim: '数量不对', expect: 27, glob: 'shots/*.jpg', writeNote: false });
  assert.equal(bad.ok, false);
  assert.match(bad.reasons.join('\n'), /数量不符/);
});

test('交接包：创建 → 列表 → 关闭，都落盘', () => {
  const dir = tmpdir();
  fs.mkdirSync(path.join(dir, '.agent-bus'), { recursive: true });
  const h = newHandoff(dir, path.join(dir, '.agent-bus'), { title: '素材交接', files: ['a.jpg', 'b.jpg'], next: '继续审' });
  assert.ok(fs.existsSync(path.join(h.dir, 'manifest.json')));
  assert.ok(fs.existsSync(path.join(h.dir, 'HANDOFF.md')));
  const list = listHandoffs(path.join(dir, '.agent-bus'));
  assert.equal(list.length, 1);
  assert.equal(list[0].status, 'open');

  const c = closeHandoff(path.join(dir, '.agent-bus'), h.id, { result: '已审完' });
  assert.equal(c.ok, true);
  assert.ok(fs.existsSync(path.join(h.dir, 'RESULT.md')));
  assert.equal(listHandoffs(path.join(dir, '.agent-bus'))[0].status, 'closed');
});

test('角色说明：默认按 Agent 分，可被 config 覆盖', () => {
  assert.match(resolveRole('dsh', {}).title, /执行/);
  assert.match(resolveRole('workbuddy', {}).title, /产出|交付/);
  const r = resolveRole('workbuddy', { roles: { workbuddy: { title: '只出图', lines: ['不要改代码'] } } });
  assert.equal(r.title, '只出图');
  assert.deepEqual(r.lines, ['不要改代码']);
  const s = resolveRole('dsh', { roles: { dsh: '你只做一件事' } });
  assert.deepEqual(s.lines, ['你只做一件事']);
});

test('数据源可插拔：新适配器注册后能收到 collect，坏了也不影响别人', () => {
  const calls = [];
  const off1 = registerSource({ name: 'fake-ok', collect: () => { calls.push('ok'); return [{ id: 'f1', ts: Date.now(), agent: 'fake', kind: 'note', text: 'hi' }]; } });
  const off2 = registerSource({ name: 'fake-bad', collect: () => { throw new Error('boom'); } });
  const out = collectFromSources('D:/x', { cursors: {} });
  assert.equal(out.length, 1);
  assert.deepEqual(calls, ['ok']);
  off1(); off2();
  assert.ok(!listSources().some((s) => s.name === 'fake-ok'));
});

test('简报与注入块都带接力条', () => {
  const now = Date.now();
  const events = [{ id: 'n', ts: now, agent: 'workbuddy', kind: 'note', text: '下一步：跑回归' }];
  const d = renderDigest({ events, viewer: 'dsh', project: 'D:/x', hours: 48, maxChars: 400 });
  assert.match(d.body, /停在哪：/);
  assert.match(d.body, /下一步：跑回归/);
});
