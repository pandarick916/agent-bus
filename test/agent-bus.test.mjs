import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { decodeZstdFrames, normalizeCwd, sameCwd } from '../src/paths.mjs';
import { parseWorkbuddyRecord, parseDshRecord, cleanWorkbuddyUserText } from '../src/parse.mjs';
import { renderDigest } from '../src/brief.mjs';
import { makeBlock, upsertBlock, syncClaudeFromAgents, ensureChannel, BLOCK_START, BLOCK_END, CHANNEL_START, CHANNEL_END } from '../src/inject.mjs';
import { readNewLines, dedupe, defaultState, atomicWrite, pruneEvents, pruneBackups } from '../src/store.mjs';
import { memoryHeadings } from '../src/render.mjs';
import { parseSkillFrontmatter, catalogLines } from '../src/inventory.mjs';
import { createHandlers } from '../src/mcp.mjs';
import { tokenize, searchEvents, getEvent } from '../src/search.mjs';
import { runGate } from '../src/gate.mjs';
import { sessionCards, pendingCardEvents, cardSummary } from '../src/sessions.mjs';
import { redact, scanSecrets } from '../src/redact.mjs';
import { recordUsage, usageStats } from '../src/usage.mjs';
import { cheapStub } from '../src/capture.mjs';

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agent-bus-test-'));
}

test('zstd 多帧解码：能连续解出两帧，且部分帧不会让游标前进过头', () => {
  const a = zlib.zstdCompressSync(Buffer.from('{"type":"session","cwd":"D:\\\\x"}\n'));
  const b = zlib.zstdCompressSync(Buffer.from('{"type":"session/title","seq":1}\n'));
  const buf = Buffer.concat([a, b]);
  const { text, safe } = decodeZstdFrames(buf, 0);
  assert.match(text, /session\/title/);
  assert.equal(safe, buf.length);

  // 截断最后一帧：只能解出第一帧，游标停在第一帧末尾
  const cut = Buffer.concat([a, b.subarray(0, b.length - 5)]);
  const r2 = decodeZstdFrames(cut, 0);
  assert.doesNotMatch(r2.text, /session\/title/);
  assert.equal(r2.safe, a.length);
});

test('cwd 归一化：大小写、斜杠、尾部分隔符都不影响比较', () => {
  assert.equal(sameCwd('D:\\proj', 'd:/proj/'), true);
  assert.equal(sameCwd('D:\\proj', 'D:\\proj\\其他'), false);
  assert.equal(normalizeCwd('D:/a/b/'), 'D:\\a\\b');
});

test('WorkBuddy 用户消息：抽出 user_query，丢掉系统注入', () => {
  const raw = '<system-reminder data-role="user-context">\n<user_info>\nOS Version: win32\n</user_info>\n</system-reminder>\n<user_query>帮我把这个改成竖屏</user_query>';
  assert.equal(cleanWorkbuddyUserText(raw), '帮我把这个改成竖屏');
  assert.equal(cleanWorkbuddyUserText('<system-reminder>only noise</system-reminder>'), '');
});

test('WorkBuddy 记录解析：消息、工具调用、写文件工具带出路径', () => {
  const ctx = { session: 's1' };
  const user = parseWorkbuddyRecord({
    type: 'message', role: 'user', id: 'u1', timestamp: 1000,
    content: [{ type: 'input_text', text: '<user_query>做一张封面</user_query>' }],
  }, ctx);
  assert.equal(user.length, 1);
  assert.equal(user[0].kind, 'user');
  assert.equal(user[0].text, '做一张封面');

  const call = parseWorkbuddyRecord({
    type: 'function_call', id: 'c1', callId: 'k1', name: 'Write', timestamp: 1001,
    arguments: JSON.stringify({ file_path: 'D:\\p\\a.md', content: 'x' }),
  }, ctx);
  assert.equal(call[0].kind, 'tool');
  assert.equal(call[0].tool, 'Write');
  assert.deepEqual(call[0].files, ['D:\\p\\a.md']);
});

test('DSH 记录解析：过滤权限通知与时间采样，保留真实提问', () => {
  const ctx = { session: 's2' };
  assert.deepEqual(parseDshRecord({
    type: 'user/message', seq: 1, data: { id: 'a', content: [{ type: 'text', text: 'p' }], source: { kind: 'user-approval' } },
  }, ctx), []);
  assert.deepEqual(parseDshRecord({
    type: 'user/message', seq: 2, data: { id: 'b', content: [{ type: 'text', text: 'Time sampled while preparing turn 1' }] },
  }, ctx), []);
  const ok = parseDshRecord({
    type: 'user/message', seq: 3, time: 5, data: { id: 'c', content: [{ type: 'text', text: '把手尾接上' }] },
  }, ctx);
  assert.equal(ok[0].text, '把手尾接上');
  assert.equal(ok[0].kind, 'user');
});

test('摘要：包含结论与诉求，排除读文件这类无害工具，遵守字符预算', () => {
  const now = Date.now();
  const events = [
    { id: '1', ts: now - 4000, agent: 'workbuddy', kind: 'user', text: '用户诉求' },
    { id: '2', ts: now - 3000, agent: 'workbuddy', kind: 'tool', tool: 'Read', files: ['D:\\p\\a.md'], text: 'read' },
    { id: '3', ts: now - 2000, agent: 'workbuddy', kind: 'assistant', text: '这边的结论' },
    { id: '4', ts: now - 1000, agent: 'workbuddy', kind: 'tool', tool: 'Write', files: ['D:\\p\\b.md'], text: 'write' },
  ];
  const d = renderDigest({ events, viewer: 'dsh', project: 'D:\\p', now, hours: 1, maxChars: 400, maxItems: 10 });
  assert.match(d.body, /用户诉求/);
  assert.match(d.body, /这边的结论/);
  assert.match(d.body, /b\.md/);
  assert.doesNotMatch(d.body, /a\.md/); // Read 不应出现
  assert.ok(d.body.length < 400 + 600);
});

test('摘要：只有一侧有历史时，退回最近记录并标出跨天日期', () => {
  const now = Date.now();
  const old = now - 20 * 86400000;
  const d = renderDigest({
    events: [{ id: '9', ts: old, agent: 'workbuddy', kind: 'user', text: '很久以前' }],
    viewer: 'dsh', project: 'D:\\p', now, hours: 1, maxChars: 500,
  });
  assert.match(d.body, /很久以前/);
});

test('受控注入：只替换标记区块，原有内容逐字保留', () => {
  const dir = tmpdir();
  const file = path.join(dir, 'AGENTS.md');
  const original = '# 我的规则\n\n- 不许改原文\n';
  fs.writeFileSync(file, original, 'utf8');

  upsertBlock(file, '第一次内容');
  const after1 = fs.readFileSync(file, 'utf8');
  assert.ok(after1.startsWith(original));
  assert.ok(after1.includes(BLOCK_START));
  assert.ok(fs.existsSync(file + '.agent-bus.bak'));

  upsertBlock(file, '第二次内容');
  const after2 = fs.readFileSync(file, 'utf8');
  assert.ok(after2.startsWith(original));
  assert.ok(after2.includes('第二次内容'));
  assert.ok(!after2.includes('第一次内容'));
  assert.equal(after2.split(BLOCK_START).length, 2);
  assert.equal(after2.split(BLOCK_END).length, 2);
});

test('受控注入：文件不存在时创建，且重复写入幂等', () => {
  const dir = tmpdir();
  const file = path.join(dir, 'MEMORY.md');
  const r1 = upsertBlock(file, '区块');
  assert.equal(r1.created, true);
  const r2 = upsertBlock(file, '区块');
  assert.equal(r2.changed, false);
  assert.equal(makeBlock('x').includes(BLOCK_START), true);
});

test('CLAUDE.md 与 AGENTS.md 同步：内容一致后不再改写', () => {
  const dir = tmpdir();
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# A\n', 'utf8');
  const r1 = syncClaudeFromAgents(dir);
  assert.equal(r1.changed, true);
  const r2 = syncClaudeFromAgents(dir);
  assert.equal(r2.changed, false);
  assert.match(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'), /GENERATED FROM AGENTS\.md/);
});

test('增量读取：半行不吞，下一次能接上', () => {
  const dir = tmpdir();
  const file = path.join(dir, 'x.jsonl');
  fs.writeFileSync(file, '{"a":1}\n{"b":2}\n{"c":3', 'utf8');
  const first = readNewLines(file, 0);
  assert.deepEqual(first.added, ['{"a":1}', '{"b":2}']);
  fs.appendFileSync(file, '}\n', 'utf8');
  const second = readNewLines(file, first.offset);
  assert.deepEqual(second.added, ['{"c":3}']);
});

test('去重：同一批事件重复喂入只保留一次', () => {
  const state = defaultState();
  const evs = [{ id: 'a', ts: 1 }, { id: 'b', ts: 2 }, { id: 'a', ts: 1 }];
  assert.equal(dedupe(state, evs).length, 2);
  assert.equal(dedupe(state, evs).length, 0);
  assert.equal(state.seen.length, 2);
});

test('滚动窗口：过期流水被剪掉，手写结论永久保留', () => {
  const dir = tmpdir();
  const old = Date.now() - 60 * 86400000;
  const now = Date.now();
  atomicWrite(path.join(dir, 'events.ndjson'), [
    { id: 'o1', ts: old, agent: 'workbuddy', kind: 'user', text: '很久以前的流水' },
    { id: 'n1', ts: old, agent: 'dsh', kind: 'note', text: '很久以前写下的交接结论' },
    { id: 'r1', ts: now, agent: 'dsh', kind: 'assistant', text: '最近的结论' },
  ].map((e) => JSON.stringify(e)).join('\n') + '\n');

  const r = pruneEvents(dir, 30);
  assert.equal(r.before, 3);
  assert.equal(r.after, 2);
  assert.match(fs.readFileSync(path.join(dir, 'events.ndjson'), 'utf8'), /很久以前写下的交接结论/);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'events.ndjson'), 'utf8'), /很久以前的流水/);
});

test('身份文件通道：只写一次，且不动正文', () => {
  const dir = tmpdir();
  const file = path.join(dir, 'SOUL.md');
  const soul = '# SOUL\n\n你是有主见的助手。\n';
  fs.writeFileSync(file, soul, 'utf8');

  const r1 = ensureChannel(file);
  assert.equal(r1.changed, true);
  const after1 = fs.readFileSync(file, 'utf8');
  assert.ok(after1.startsWith(soul));
  assert.ok(after1.includes(CHANNEL_START));
  assert.ok(after1.includes('bus_brief'));

  const r2 = ensureChannel(file);
  assert.equal(r2.changed, false);
  assert.equal(fs.readFileSync(file, 'utf8'), after1);
  assert.ok(fs.existsSync(file + '.agent-bus.bak'));

  // 通道区块与数据区块必须互不干扰
  upsertBlock(file, '数据');
  const after3 = fs.readFileSync(file, 'utf8');
  assert.ok(after3.includes(CHANNEL_START));
  assert.ok(after3.includes(BLOCK_START));
  assert.ok(after3.includes(CHANNEL_END));
  assert.ok(after3.includes(BLOCK_END));
});

test('记忆目录：取二级标题，跳过自己的区块', () => {
  const dir = tmpdir();
  const file = path.join(dir, 'MEMORY.md');
  fs.writeFileSync(file, [
    '# 记忆', '', '## 铁律A', '内容', '## 共享痕迹（自动）', '内容', '## 铁律B', '内容',
  ].join('\n'), 'utf8');
  const h = memoryHeadings(file, 5);
  assert.deepEqual(h, ['铁律A', '铁律B']);
});

test('技能前置元数据：块标量、BOM、无描述都能正确取出', () => {
  const folded = '\uFEFF---\nname: cf-ai\ndescription: >-\n  Call Cloudflare Workers AI.\n  Second line.\n---\n\n# 标题\n';
  const a = parseSkillFrontmatter(folded);
  assert.equal(a.name, 'cf-ai');
  assert.equal(a.description, 'Call Cloudflare Workers AI. Second line.');

  const literal = '---\nname: x\ndescription: |\n  第一行\n  第二行\nmetadata:\n  x: 1\n---\n';
  assert.equal(parseSkillFrontmatter(literal).description, '第一行 第二行');

  const inline = '---\nname: y\ndescription: 一句话说明\n---\n';
  assert.equal(parseSkillFrontmatter(inline).description, '一句话说明');

  const none = '---\nname: z\n---\n\n# Z\n\n正文第一段。\n';
  assert.equal(parseSkillFrontmatter(none).description, '正文第一段。');
});

test('检索：中文二元组 + 英文词，能按语义线索命中并按分数排序', () => {
  const dir = tmpdir();
  const now = Date.now();
  atomicWrite(path.join(dir, 'events.ndjson'), [
    { id: 'e1', ts: now, agent: 'dsh', kind: 'assistant', text: 'EP08 第一幕动效已交付，60fps 与 30fps 两版' },
    { id: 'e2', ts: now, agent: 'workbuddy', kind: 'user', text: '帮我看一下 Shopify 店铺转化率' },
    { id: 'e3', ts: now, agent: 'dsh', kind: 'tool', tool: 'edit', files: ['D:/proj/ep08/motion.md'], text: '编辑动效决策表' },
  ].map((e) => JSON.stringify(e)).join('\n') + '\n');

  assert.ok(tokenize('动效 EP08').length > 2);

  const r1 = searchEvents(dir, '动效', { limit: 5 });
  assert.ok(r1.total >= 2);
  assert.match(r1.hits[0].snippet, /动效/);

  const r2 = searchEvents(dir, 'shopify', { limit: 5 });
  assert.equal(r2.hits[0].id, 'e2');

  const r3 = searchEvents(dir, 'motion.md', { limit: 5 });
  assert.equal(r3.hits[0].id, 'e3');

  const r4 = searchEvents(dir, '动效', { limit: 5, agent: 'dsh' });
  assert.ok(r4.hits.every((h) => h.agent === 'dsh'));
});

test('门禁：证据不全必须拦下，补齐后放行并自动登记', () => {
  const dir = tmpdir();
  const claim = '交付了说明文档';

  const blocked = runGate({ project: dir, claim, files: ['missing.md'], writeNote: false });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 3);
  assert.match(blocked.reasons.join('\n'), /文件不存在/);

  const noEvidence = runGate({ project: dir, claim, writeNote: false });
  assert.equal(noEvidence.ok, false);
  assert.match(noEvidence.reasons.join('\n'), /没有任何可复核证据/);

  fs.writeFileSync(path.join(dir, 'out.md'), 'ok', 'utf8');
  const pass = runGate({ project: dir, claim, files: ['out.md'], cmds: ['node -e "process.exit(0)"'], writeNote: false });
  assert.equal(pass.ok, true, pass.reasons.join('\n'));
  assert.equal(pass.code, 0);

  const failCmd = runGate({ project: dir, claim, files: ['out.md'], cmds: ['node -e "process.exit(7)"'], writeNote: false });
  assert.equal(failCmd.ok, false);
  assert.match(failCmd.reasons.join('\n'), /exit 7/);
});

test('会话卡：按会话聚合诉求、结论、改动文件与失败数', () => {
  const t = Date.now();
  const cards = sessionCards([
    { id: 'a1', ts: t, agent: 'dsh', session: 's1', kind: 'title', text: '做封面' },
    { id: 'a2', ts: t + 1000, agent: 'dsh', session: 's1', kind: 'user', text: '帮我做一张封面' },
    { id: 'a3', ts: t + 2000, agent: 'dsh', session: 's1', kind: 'assistant', text: '封面已完成，导出了 PNG' },
    { id: 'a4', ts: t + 3000, agent: 'dsh', session: 's1', kind: 'tool', tool: 'write', files: ['D:/p/cover.png'] },
    { id: 'a5', ts: t + 4000, agent: 'dsh', session: 's1', kind: 'tool-result', text: 'boom', failed: true },
    { id: 'b1', ts: t + 5000, agent: 'workbuddy', session: 's2', kind: 'user', text: '另一件事' },
  ]);

  assert.equal(cards.length, 2);
  const s1 = cards.find((c) => c.session === 's1');
  assert.equal(s1.title, '做封面');
  assert.equal(s1.userAsk, '帮我做一张封面');
  assert.match(s1.lastConclusion, /封面已完成/);
  assert.equal(s1.counts.failed, 1);
  assert.deepEqual(s1.files, ['D:/p/cover.png']);
  assert.equal(cards[0].session, 's2'); // 结束时间更晚的排前面
});

test('脱敏：常见密钥/令牌/密码打码，正常文本不受影响', () => {
  const key = 'sk-' + 'A'.repeat(24);
  const r1 = redact(`key 是 ${key} 别忘了`);
  assert.doesNotMatch(r1.text, new RegExp(key));
  assert.match(r1.text, /sk-AAA…AAAA/);

  const r2 = redact('Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456');
  assert.doesNotMatch(r2.text, /abcdefghijklmnopqrstuvwxyz123456/);

  const r3 = redact('password = "hunter2hunter2"');
  assert.doesNotMatch(r3.text, /hunter2hunter2/);

  const r4 = redact('postgres://user:supersecret@db.local:5432/x');
  assert.doesNotMatch(r4.text, /supersecret/);

  const clean = redact('今天改了三个文件，动效时长 0.28s');
  assert.equal(clean.text, '今天改了三个文件，动效时长 0.28s');
  assert.equal(clean.hits.length, 0);

  assert.ok(scanSecrets(`token=${'x'.repeat(20)}`).length > 0);
});

test('会话卡落库：静默够久才落，且只落一次', () => {
  const now = Date.now();
  const events = [
    { id: 'u1', ts: now - 30 * 60000, agent: 'dsh', session: 'sx', kind: 'user', text: '做封面' },
    { id: 'a1', ts: now - 25 * 60000, agent: 'dsh', session: 'sx', kind: 'assistant', text: '封面做好了' },
  ];
  const cards = sessionCards(events);
  assert.equal(cards.length, 1);
  assert.match(cardSummary(cards[0]), /诉求：做封面/);

  const pend = pendingCardEvents(events, { idleMs: 10 * 60000, now });
  assert.equal(pend.length, 1);
  assert.equal(pend[0].kind, 'card');
  assert.equal(pend[0].id, 'card:dsh:sx');

  // 已经有卡就不再落
  const again = pendingCardEvents([...events, pend[0]], { idleMs: 10 * 60000, now });
  assert.equal(again.length, 0);

  // 还在进行中的会话不落
  const active = [{ id: 'u2', ts: now - 60000, agent: 'dsh', session: 'live', kind: 'user', text: '还在做' }];
  assert.equal(pendingCardEvents(active, { idleMs: 10 * 60000, now }).length, 0);
});

test('使用统计：按天与按能力聚合', () => {
  const dir = tmpdir();
  recordUsage(dir, { source: 'cli', name: 'search' });
  recordUsage(dir, { source: 'mcp', name: 'bus_search' });
  recordUsage(dir, { source: 'cli', name: 'search' });
  const s = usageStats(dir, 7);
  assert.equal(s.total, 3);
  assert.equal(s.mcpCalls, 1);
  assert.equal(s.byName.search, 2);
  assert.equal(s.byName.bus_search, 1);
});

test('DSH 事件 id 必须带会话，避免跨会话序号撞车', () => {
  const a = parseDshRecord({
    type: 'tool/call', seq: 7, time: 1, data: { name: 'edit', arguments: JSON.stringify({ file_path: 'D:/a.md' }) },
  }, { session: 'session-A' });
  const b = parseDshRecord({
    type: 'tool/call', seq: 7, time: 2, data: { name: 'edit', arguments: JSON.stringify({ file_path: 'D:/b.md' }) },
  }, { session: 'session-B' });
  assert.equal(a[0].id, 'dsh:session-A:7');
  assert.equal(b[0].id, 'dsh:session-B:7');
  assert.notEqual(a[0].id, b[0].id);
});

test('getEvent 能按会话消歧，老 id 也能退到最新一条', () => {
  const dir = tmpdir();
  atomicWrite(path.join(dir, 'events.ndjson'), [
    { id: 'dsh:s1:5', ts: 100, agent: 'dsh', session: 's1', kind: 'assistant', text: '旧会话那条' },
    { id: 'dsh:s2:5', ts: 200, agent: 'dsh', session: 's2', kind: 'assistant', text: '新会话那条' },
    { id: 'dsh:9', ts: 50, agent: 'dsh', session: 's1', kind: 'assistant', text: '老格式 id' },
  ].map((e) => JSON.stringify(e)).join('\n') + '\n');

  assert.equal(getEvent(dir, 'dsh:s1:5').text, '旧会话那条');
  assert.equal(getEvent(dir, 'dsh:s2:5').text, '新会话那条');
  assert.equal(getEvent(dir, 'dsh:9').text, '老格式 id');
});
test('MCP 多工作区路由：传 project 就写到那个项目，未接入则拒绝而不污染', async () => {
  const base = tmpdir();
  const a = path.join(base, 'projA');
  const b = path.join(base, 'projB');
  for (const p of [a, b]) fs.mkdirSync(path.join(p, '.agent-bus'), { recursive: true });
  // 两个项目都初始化（有 config.json）
  for (const p of [a, b]) {
    fs.writeFileSync(path.join(p, '.agent-bus', 'config.json'), JSON.stringify({ version: 1, project: p, busDir: '.agent-bus' }));
  }

  const h = createHandlers(a);
  const r1 = await h.bus_note({ text: '写到 B 的结论', project: b });
  assert.equal(r1.content[0].text.includes('"ok": true'), true);
  const bEvents = fs.readFileSync(path.join(b, '.agent-bus', 'events.ndjson'), 'utf8');
  assert.match(bEvents, /写到 B 的结论/);
  assert.ok(!fs.existsSync(path.join(a, '.agent-bus', 'events.ndjson')), '不该写到默认项目');

  // 未接入的工作区：拒绝，且不落任何文件
  const c = path.join(base, 'projC');
  fs.mkdirSync(c, { recursive: true });
  const r2 = await h.bus_note({ text: '不该落盘', project: c });
  const txt = r2.content[0].text;
  assert.match(txt, /还没接入/);
  assert.ok(!fs.existsSync(path.join(c, '.agent-bus', 'events.ndjson')));
});
test('门禁支持指定 shell：pwsh 命令能通过，失败时带输出尾部与提示', () => {
  const dir = tmpdir();
  fs.writeFileSync(path.join(dir, 'out.md'), 'ok', 'utf8');

  const okRun = runGate({ project: dir, claim: 'pwsh 验证', files: ['out.md'], cmds: ['Write-Output hi'], shell: 'pwsh', writeNote: false });
  assert.equal(okRun.ok, true, okRun.reasons.join('\n'));

  const badRun = runGate({ project: dir, claim: '故意失败', cmds: ['cmd /c exit 3'], shell: 'cmd', writeNote: false });
  assert.equal(badRun.ok, false);
  assert.match(badRun.reasons.join('\n'), /exit 3/);

  const bashism = runGate({ project: dir, claim: 'bash 语法', cmds: ['echo a && exit 0 || exit 1'], writeNote: false });
  assert.equal(typeof bashism.ok, 'boolean');
});

test('备份清理：只删超过期限的 .bak', () => {
  const dir = tmpdir();
  const old = path.join(dir, 'old.json.bak');
  const fresh = path.join(dir, 'fresh.json.bak');
  fs.writeFileSync(old, 'x');
  fs.writeFileSync(fresh, 'x');
  const past = new Date(Date.now() - 30 * 86400000);
  fs.utimesSync(old, past, past);

  const r = pruneBackups(dir, 14);
  assert.equal(r.count, 1);
  assert.equal(fs.existsSync(old), false);
  assert.equal(fs.existsSync(fresh), true);
});

test('会话卡取「信息量最大的结论」，忽略限流类噪声', () => {
  const t = Date.now();
  const cards = sessionCards([
    { id: 'u', ts: t, agent: 'dsh', session: 's', kind: 'user', text: '做封面' },
    { id: 'a1', ts: t + 1, agent: 'dsh', session: 's', kind: 'assistant', text: '封面完成了，导出了 PNG 与 SVG 两版，并跑过 smoke' },
    { id: 'a2', ts: t + 2, agent: 'dsh', session: 's', kind: 'assistant', text: '429 您的使用量已超出频率限制，将在明天重置' },
  ]);
  assert.equal(cards.length, 1);
  assert.match(cards[0].keyConclusion, /封面完成了/);
  assert.doesNotMatch(cards[0].keyConclusion, /频率限制/);
});
test('超长工具输出走残桩：不 JSON.parse，也能记下类型/失败/省略提示', () => {
  const line = JSON.stringify({
    type: 'tool/result', seq: 42, time: 1795784527885,
    data: { content: [{ type: 'text', text: 'x'.repeat(80 * 1024) + '\nExit code: 3' }] },
  });
  assert.ok(line.length > 64 * 1024);

  const stub = cheapStub(line, { agent: 'dsh', session: 's9' });
  assert.equal(stub.length, 1);
  assert.equal(stub[0].id, 'dsh:s9:42');
  assert.equal(stub[0].kind, 'tool-result');
  assert.equal(stub[0].failed, true);
  assert.match(stub[0].text, /大输出 \d+KB 已省略/);
  assert.equal(stub[0].ts, 1795784527885);
});

test('能力目录：名字太多时截断，不撑爆注入区块', () => {
  const inv = {
    agent: 'workbuddy', version: '5.9.2',
    skills: Array.from({ length: 40 }, (_, i) => ({ name: `s${i}` })),
    experts: [{ name: 'e1' }], mcpServers: [{ name: 'm1' }], plugins: [],
  };
  const lines = catalogLines(inv, { max: 3 });
  const joined = lines.join('\n');
  assert.match(joined, /技能 40 个（前 3）/);
  assert.match(joined, /s0、s1、s2…/);
  assert.doesNotMatch(joined, /s5/);
  assert.ok(joined.length < 400, `目录太长: ${joined.length}`);
});
