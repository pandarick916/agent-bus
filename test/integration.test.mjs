// 端到端：用真实子进程跑 CLI，在隔离的假 DSH/WorkBuddy 家目录上验证整条链路。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { approvalKeyFor } from '../src/trust.mjs';

const CLI = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'bin', 'bus.mjs');

function frame(objOrText) {
  const text = typeof objOrText === 'string' ? objOrText : JSON.stringify(objOrText) + '\n';
  return zlib.zstdCompressSync(Buffer.from(text, 'utf8'));
}

function buildFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-bus-e2e-'));
  const dshHome = path.join(base, 'dsh');
  const wbHome = path.join(base, 'wb');
  const project = path.join(base, 'proj');
  fs.mkdirSync(project, { recursive: true });

  const t = Date.now();

  // DSH 侧：一个会话文件，两帧
  const dshDir = path.join(dshHome, 'sessions', '--FIX--', 'session-a');
  fs.mkdirSync(dshDir, { recursive: true });
  fs.writeFileSync(path.join(dshDir, 'session.v4.jsonl.zstd'), Buffer.concat([
    frame({ type: 'session', version: 4, id: 'session-a', cwd: project, agentPreset: 'standard' }),
    frame(Buffer.concat([
      Buffer.from(JSON.stringify({
        type: 'user/message', seq: 3, time: t,
        data: { id: 'u1', content: [{ type: 'text', text: '把手尾接上' }], source: { kind: 'user' } },
      }) + '\n'),
      Buffer.from(JSON.stringify({
        type: 'tool/call', seq: 4, time: t + 1,
        data: { name: 'edit', arguments: JSON.stringify({ file_path: path.join(project, 'code.mjs') }) },
      }) + '\n'),
    ]).toString('utf8')),
  ]));

  // WorkBuddy 侧：一个会话文件 + 一份身份工作区 MEMORY.md
  const wbProj = path.join(wbHome, 'projects', 'p1');
  fs.mkdirSync(wbProj, { recursive: true });
  fs.writeFileSync(path.join(wbProj, 's1.jsonl'), [
    { type: 'ai-title', aiTitle: '示例会话', cwd: project },
    { type: 'message', role: 'user', id: 'w1', timestamp: t + 2, content: [{ type: 'input_text', text: '<user_query>给封面加个标题</user_query>' }] },
    { type: 'function_call', id: 'c1', callId: 'k1', name: 'Write', timestamp: t + 3, arguments: JSON.stringify({ file_path: path.join(project, 'cover.md') }) },
  ].map((o) => JSON.stringify(o)).join('\n') + '\n');

  const ident = path.join(wbHome, 'user-abc-personal');
  fs.mkdirSync(ident, { recursive: true });
  fs.writeFileSync(path.join(ident, 'MEMORY.md'), '# 记忆\n\n## 铁律A：不得改写用户原文\n内容\n\n## 铁律B：先看真实状态\n内容\n', 'utf8');
  fs.writeFileSync(path.join(wbHome, 'MEMORY.md'), '# 旧记忆\n\n## 旧条目\n', 'utf8');

  return { base, dshHome, wbHome, project };
}

function run(args, fixture) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      DSH_HOME: fixture.dshHome,
      AGENT_BUS_WORKBUDDY_HOME: fixture.wbHome,
    },
  });
}

test('端到端：init 抓两侧痕迹、注入三个入口、越界内容零改动', () => {
  const fx = buildFixture();
  const r = run(['init', '--project', fx.project, '--no-daemon', '--all'], fx);
  assert.equal(r.status, 0, r.stderr || r.stdout);

  const events = fs.readFileSync(path.join(fx.project, '.agent-bus', 'events.ndjson'), 'utf8');
  assert.match(events, /把手尾接上/);
  assert.match(events, /给封面加个标题/);
  assert.match(events, /"agent":"dsh"/);
  assert.match(events, /"agent":"workbuddy"/);

  const agents = fs.readFileSync(path.join(fx.project, 'AGENTS.md'), 'utf8');
  assert.match(agents, /AGENT-BUS:START/);
  assert.match(agents, /给封面加个标题/);        // DSH 能看到 WorkBuddy 的诉求
  assert.match(agents, /WorkBuddy 的纪律/);   // 记忆目录互通
  assert.match(agents, /铁律A/);
  assert.match(agents, /cover\.md/);              // 对方改动的文件

  const primary = path.join(fx.wbHome, 'user-abc-personal', 'MEMORY.md');
  const wbMem = fs.readFileSync(primary, 'utf8');
  assert.match(wbMem, /AGENT-BUS:START/);
  assert.match(wbMem, /把手尾接上/);              // WorkBuddy 能看到 DSH 的进展
  assert.match(wbMem, /## 铁律A：不得改写用户原文/); // 原文保留

  const rootMem = fs.readFileSync(path.join(fx.wbHome, 'MEMORY.md'), 'utf8');
  assert.match(rootMem, /## 旧条目/);
  assert.match(rootMem, /跨 Agent 协作通道/);      // 第二份只有指针
});

test('端到端：重复 init 不产生重复事件，也不重复堆区块', () => {
  const fx = buildFixture();
  run(['init', '--project', fx.project, '--no-daemon', '--all'], fx);
  const first = fs.readFileSync(path.join(fx.project, '.agent-bus', 'events.ndjson'), 'utf8');
  const agents1 = fs.readFileSync(path.join(fx.project, 'AGENTS.md'), 'utf8');

  const r2 = run(['init', '--project', fx.project, '--no-daemon'], fx);
  assert.equal(r2.status, 0, r2.stderr || r2.stdout);
  const second = fs.readFileSync(path.join(fx.project, '.agent-bus', 'events.ndjson'), 'utf8');
  const agents2 = fs.readFileSync(path.join(fx.project, 'AGENTS.md'), 'utf8');

  assert.equal(second, first, '第二次 init 不应重复写入事件');
  assert.equal(agents2.split('AGENT-BUS:START').length, 2, '区块只能有一个');
  assert.equal(agents1.split('AGENT-BUS:START').length, 2);
});

test('端到端：brief 与 verify 都能跑出两侧内容', () => {
  const fx = buildFixture();
  run(['init', '--project', fx.project, '--no-daemon', '--all'], fx);

  const brief = run(['brief', '--project', fx.project, '--agent', 'dsh', '--hours', '24'], fx);
  assert.equal(brief.status, 0, brief.stderr);
  assert.match(brief.stdout, /给封面加个标题/);

  const verify = run(['verify', '--project', fx.project], fx);
  assert.match(verify.stdout, /DSH 入口 AGENTS.md 有共享区块/);
  assert.match(verify.stdout, /本项目痕迹已入库/);
  // 守护没启动，这一项应为 ❌，但不能让命令崩
  assert.match(verify.stdout, /后台守护在跑/);
});

test('端到端：MCP 注册被冲掉 / 被改坏时能自动补回，且不碰别人的 server', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-bus-repair-'));
  const project = path.join(base, 'proj');
  const wbHome = path.join(base, 'wb');
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(wbHome, { recursive: true });
  const mcpFile = path.join(wbHome, 'mcp.json');
  const env = { ...process.env, DSH_HOME: path.join(base, 'dsh'), AGENT_BUS_WORKBUDDY_HOME: wbHome };

  // WorkBuddy 自己的另一个 server
  fs.writeFileSync(mcpFile, JSON.stringify({ mcpServers: { other: { command: 'node', args: ['x.js'] } } }, null, 2));

  const r1 = spawnSync(process.execPath, [CLI, 'repair', '--project', project, '--json'], { encoding: 'utf8', env });
  assert.equal(r1.status, 0, r1.stderr);
  let j = JSON.parse(fs.readFileSync(mcpFile, 'utf8'));
  assert.ok(j.mcpServers['agent-bus'], '应创建 agent-bus');
  assert.ok(j.mcpServers.other, '不能动别人的 server');
  assert.ok(fs.existsSync(mcpFile + '.agent-bus.bak'), '应留备份');

  // 信任条目必须同时写入，否则 WorkBuddy 不会加载工具
  const approvals = JSON.parse(fs.readFileSync(path.join(wbHome, 'mcp-approvals.json'), 'utf8'));
  const wantKey = approvalKeyFor('agent-bus', j.mcpServers['agent-bus']);
  assert.ok(approvals[wantKey], '应写入 MCP 信任条目');

  // 模拟 WorkBuddy 覆写：把 agent-bus 冲掉
  delete j.mcpServers['agent-bus'];
  fs.writeFileSync(mcpFile, JSON.stringify(j, null, 2));
  const r2 = spawnSync(process.execPath, [CLI, 'repair', '--project', project, '--json'], { encoding: 'utf8', env });
  assert.equal(r2.status, 0, r2.stderr);
  j = JSON.parse(fs.readFileSync(mcpFile, 'utf8'));
  assert.ok(j.mcpServers['agent-bus'], '应补回 agent-bus');

  // 模拟被改坏：指向别的项目
  j.mcpServers['agent-bus'].args = ['x', 'mcp', '--project', 'D:\\wrong'];
  fs.writeFileSync(mcpFile, JSON.stringify(j, null, 2));
  spawnSync(process.execPath, [CLI, 'repair', '--project', project, '--json'], { encoding: 'utf8', env });
  j = JSON.parse(fs.readFileSync(mcpFile, 'utf8'));
  assert.ok(j.mcpServers['agent-bus'].args.includes(project), '参数应修正回本项目');
});

test('端到端：connect 装齐 3 个技能 + 1 个专家，repair 能补回被删的技能', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-bus-wb-'));
  const project = path.join(base, 'proj');
  const wbHome = path.join(base, 'wb');
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(wbHome, { recursive: true });
  const env = { ...process.env, DSH_HOME: path.join(base, 'dsh'), AGENT_BUS_WORKBUDDY_HOME: wbHome };

  const r = spawnSync(process.execPath, [CLI, 'connect', '--project', project], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr || r.stdout);

  for (const name of ['agent-bus', 'agent-bus-handoff', 'agent-bus-verify']) {
    assert.ok(fs.existsSync(path.join(wbHome, 'skills', name, 'SKILL.md')), `应装技能 ${name}`);
  }

  const pkgVersion = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  const expertDir = path.join(wbHome, 'plugins', 'cache', 'my-experts', 'agent-bus-operator', pkgVersion);
  assert.ok(fs.existsSync(path.join(expertDir, '.codebuddy-plugin', 'plugin.json')), '应装专家 manifest');
  assert.ok(fs.existsSync(path.join(expertDir, 'agents', 'agent-bus-operator.md')), '应装专家 agent 定义');

  const plugins = JSON.parse(fs.readFileSync(path.join(wbHome, 'plugins', 'installed_plugins.json'), 'utf8'));
  assert.ok(plugins.plugins['agent-bus-operator@my-experts'], '应登记到 installed_plugins.json');

  const expertsFiles = fs.readdirSync(path.join(wbHome, 'experts', 'custom'), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => path.join(wbHome, 'experts', 'custom', d.name, 'experts.json'))
    .filter((f) => fs.existsSync(f));
  assert.ok(expertsFiles.length > 0, '应有 experts.json');
  const list = JSON.parse(fs.readFileSync(expertsFiles[0], 'utf8'));
  assert.ok(list.includes('agent-bus-operator'), '专家应出现在 experts.json');

  // 删掉一个技能，让 repair 补回
  fs.rmSync(path.join(wbHome, 'skills', 'agent-bus-handoff'), { recursive: true, force: true });
  const r2 = spawnSync(process.execPath, [CLI, 'repair', '--project', project, '--json'], { encoding: 'utf8', env });
  assert.equal(r2.status, 0, r2.stderr);
  assert.ok(fs.existsSync(path.join(wbHome, 'skills', 'agent-bus-handoff', 'SKILL.md')), 'repair 应补回技能');
});

test('端到端：安全审计能发现明文密钥，--fix 就地打码并留备份', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-bus-audit-'));
  const project = path.join(base, 'proj');
  const busDir = path.join(project, '.agent-bus');
  fs.mkdirSync(busDir, { recursive: true });
  const secret = 'sk-' + 'Z'.repeat(24);
  const events = [
    { id: 'x1', ts: Date.now(), agent: 'dsh', kind: 'assistant', session: 's1', text: `我的 key 是 ${secret}` },
    { id: 'x2', ts: Date.now(), agent: 'dsh', kind: 'user', session: 's1', text: '正常的一句话' },
  ];
  fs.writeFileSync(path.join(busDir, 'events.ndjson'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');

  const env = { ...process.env, DSH_HOME: path.join(base, 'dsh'), AGENT_BUS_WORKBUDDY_HOME: path.join(base, 'wb') };
  const audit = spawnSync(process.execPath, [CLI, 'audit', '--project', project], { encoding: 'utf8', env });
  assert.equal(audit.status, 0, audit.stderr);
  assert.match(audit.stdout, /命中 1 条/);

  const fix = spawnSync(process.execPath, [CLI, 'audit', '--project', project, '--fix'], { encoding: 'utf8', env });
  assert.equal(fix.status, 0, fix.stderr);
  const after = fs.readFileSync(path.join(busDir, 'events.ndjson'), 'utf8');
  assert.doesNotMatch(after, new RegExp(secret));
  assert.match(after, /正常的一句话/);
  assert.ok(fs.existsSync(path.join(busDir, 'events.ndjson.bak')), '应留备份');
});
