// Claude Code 适配器回归：只读本地 JSONL，能解析文本/工具/失败，且不污染 ids。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-adapter-'));
process.env.CLAUDE_HOME = tmp;

const { collectClaude, findClaudeSessions } = await import('../src/claude-code.mjs');

const project = path.join(tmp, 'proj');
fs.mkdirSync(project, { recursive: true });
const dir = path.join(tmp, 'projects', 'some-mangled-dir');
fs.mkdirSync(dir, { recursive: true });
const sessionFile = path.join(dir, 'abc-123.jsonl');

const now = Date.now();
const lines = [
  { type: 'user', uuid: 'u1', sessionId: 'abc-123', timestamp: new Date(now - 5000).toISOString(),
    cwd: project, message: { role: 'user', content: [{ type: 'text', text: '把这个接口补完' }] } },
  { type: 'assistant', uuid: 'a1', sessionId: 'abc-123', timestamp: new Date(now - 4000).toISOString(),
    message: { role: 'assistant', content: [{ type: 'text', text: '先看现有实现，再补测试' }] } },
  { type: 'assistant', uuid: 'a2', sessionId: 'abc-123', timestamp: new Date(now - 3000).toISOString(),
    message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Edit', input: { file_path: path.join(project, 'src/api.ts') } }] } },
  { type: 'user', uuid: 'u2', sessionId: 'abc-123', timestamp: new Date(now - 2000).toISOString(),
    message: { role: 'user', content: [{ type: 'tool_result', is_error: true, content: 'Exit code: 2' }] } },
];
fs.writeFileSync(sessionFile, lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');

test('Claude Code：能发现会话并按 cwd 匹配', () => {
  const sessions = findClaudeSessions(project);
  assert.equal(sessions.length, 1);
  assert.match(sessions[0].file, /abc-123\.jsonl$/);
});

test('Claude Code：文本/工具/失败都能解析成事件', () => {
  const state = { cursors: {} };
  const events = collectClaude(project, state);
  assert.equal(events.length, 4, JSON.stringify(events.map((e) => e.kind)));
  assert.deepEqual(events.map((e) => e.kind), ['user', 'assistant', 'tool', 'tool-result']);
  assert.equal(events[2].tool, 'Edit');
  assert.ok(events[2].files[0].endsWith(path.join('src', 'api.ts')), events[2].files[0]);
  assert.equal(events[3].failed, true);
  assert.match(events[1].text, /先看现有实现/);
  const ids = new Set(events.map((e) => e.id));
  assert.equal(ids.size, events.length, 'ids 必须唯一');
});

test('Claude Code：增量游标，第二次不重复读', () => {
  const state = { cursors: {} };
  collectClaude(project, state);
  const again = collectClaude(project, state);
  assert.equal(again.length, 0);
});
