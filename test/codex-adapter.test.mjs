// Codex 适配器回归：会话发现、记录映射、增量幂等。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-'));
process.env.CODEX_HOME = home;

const { findCodexSessions, collectCodex, parseCodexRecord } = await import('../src/codex.mjs');

const project = path.join(home, 'proj');
fs.mkdirSync(project, { recursive: true });
const sdir = path.join(home, 'sessions', '2026', '11', '28');
fs.mkdirSync(sdir, { recursive: true });

const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const rec = (ordinal, type, payload, ms = now) => ({ timestamp: iso(ms), ordinal, type, payload });

const records = [
  rec(0, 'session_meta', { session_id: 's1', id: 's1', cwd: project }),
  rec(1, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '帮我改一下接口' }] }),
  rec(2, 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '先看现有实现' }] }),
  rec(3, 'event_msg', { type: 'item_completed', item: { type: 'CommandExecution', command: ['pwsh.exe', '-Command', 'node -v'], exit_code: 0, status: 'success' } }),
  rec(4, 'event_msg', { type: 'item_completed', item: { type: 'CommandExecution', command: ['pwsh.exe', '-Command', 'npm test'], exit_code: 2, status: 'failed', aggregated_output: 'Exit code: 2' } }),
  rec(5, 'event_msg', { type: 'item_completed', item: { type: 'FileChange', changes: { [path.join(project, 'a.ts')]: { type: 'update' } } } }),
  rec(6, 'event_msg', { type: 'item_completed', item: { type: 'Reasoning', summary_text: [], raw_content: ['内部推理'] } }),
];
const file = path.join(sdir, 'rollout-2026-11-28T10-00-00-s1.jsonl');
fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

// 另一个项目的会话，不应进入本项目
const otherDir = path.join(home, 'sessions', '2026', '11', '27');
fs.mkdirSync(otherDir, { recursive: true });
fs.writeFileSync(path.join(otherDir, 'rollout-2026-11-27T10-00-00-s2.jsonl'), [
  rec(0, 'session_meta', { session_id: 's2', id: 's2', cwd: path.join(home, 'other') }),
  rec(1, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '别的项目' }] }),
].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

test('Codex：按 cwd 发现会话，不串项目', () => {
  const sessions = findCodexSessions(project);
  assert.equal(sessions.length, 1);
  assert.match(sessions[0].file, /rollout-.*s1\.jsonl$/);
});

test('Codex：消息/命令/文件改动都能映射，推理记录不进库', () => {
  const events = collectCodex(project, { cursors: {} });
  const kinds = events.map((e) => e.kind);
  assert.ok(kinds.includes('user'));
  assert.ok(kinds.includes('assistant'));
  assert.ok(kinds.includes('tool'));
  assert.ok(kinds.includes('tool-result'));
  assert.ok(!events.some((e) => String(e.text).includes('内部推理')), 'Reasoning 不应入库');

  const failed = events.find((e) => e.failed === true);
  assert.ok(failed, '失败命令要标记 failed');

  const edit = events.find((e) => e.tool === 'edit');
  assert.ok(edit && edit.files.length === 1, 'FileChange 要带文件路径');

  const ids = new Set(events.map((e) => e.id));
  assert.equal(ids.size, events.length, 'ids 必须唯一');
});

test('Codex：文件没变就不重复解压（增量幂等）', () => {
  const state = { cursors: {} };
  const first = collectCodex(project, state);
  assert.ok(first.length > 0);
  const second = collectCodex(project, state);
  assert.equal(second.length, 0);
});

test('Codex：追加新记录后只取新增部分', () => {
  const state = { cursors: {} };
  collectCodex(project, state);
  const extra = rec(7, 'event_msg', { type: 'item_completed', item: { type: 'AgentMessage', content: [{ type: 'Text', text: '补完了' }] } }, now + 1000);
  fs.appendFileSync(file, JSON.stringify(extra) + '\n', 'utf8');
  const more = collectCodex(project, state);
  assert.equal(more.length, 1);
  assert.equal(more[0].kind, 'assistant');
});

test('parseCodexRecord：developer 消息不入库', () => {
  const out = parseCodexRecord(rec(9, 'response_item', { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'sandbox 规则' }] }), { session: 's' });
  assert.deepEqual(out, []);
});
