// 极简 stdio MCP 服务：把 bus 的能力暴露成 WorkBuddy / 其他 MCP 客户端可调用的工具。
// 每个工具都接受可选的 project 参数：多工作区时按「你正在干活的那个目录」路由，
// 不传才退回注册时的默认项目（避免在别的项目里干活却把痕迹写进这一个项目）。
import readline from 'node:readline';
import path from 'node:path';
import { capture } from './capture.mjs';
import { renderDigest } from './brief.mjs';
import { loadConfig, loadState, noteEvent, readEvents, saveState, appendEvents } from './store.mjs';
import { memoryIndex, renderAll } from './render.mjs';
import { workbuddyInventory, dshInventory } from './inventory.mjs';
import { searchEvents, getEvent } from './search.mjs';
import { runGate } from './gate.mjs';
import { recordUsage } from './usage.mjs';
import { findWorkbuddySessions, findDshSessions } from './paths.mjs';
import { computeRelay, setRelay, relayText } from './relay.mjs';
import { newHandoff, listHandoffs, closeHandoff } from './handoff.mjs';

const PROJECT_PROP = {
  type: 'string',
  description: '你当前干活的工作区绝对路径（如 D:\\your-project）。不传就用注册时的默认项目。',
};

const AGENT_PROP = { type: 'string', description: '写作者，默认 workbuddy' };

export const TOOLS = [
  {
    name: 'bus_status',
    description: '当前项目的共享状态：事件数、两侧最近活动、发现了几条会话。开工前先调用它。',
    inputSchema: { type: 'object', properties: { project: PROJECT_PROP } },
  },
  {
    name: 'bus_brief',
    description: '读取「另一侧 Agent 最近做了什么」的简报：最近的用户诉求、结论、改动的文件。开工前必读。',
    inputSchema: {
      type: 'object',
      properties: {
        viewer: { type: 'string', enum: ['workbuddy', 'dsh', 'both'], description: '你是哪一侧，默认 workbuddy' },
        hours: { type: 'number', description: '回看窗口小时数，默认 48' },
        project: PROJECT_PROP,
      },
    },
  },
  {
    name: 'bus_capture',
    description: '把两侧会话日志里的新增内容抓进共享事件库（幂等）。可在开工时调用一次。',
    inputSchema: { type: 'object', properties: { project: PROJECT_PROP } },
  },
  {
    name: 'bus_note',
    description: '把你的关键结论 / 未完成事项登记进共享事件库，让另一侧 Agent 下次能看到。收工前调用。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要留给另一侧的话，一两句话即可' },
        trap: { type: 'boolean', description: '标为「坑」（负面经验）：会保留 30 天并在摘要单独列出' },
        agent: AGENT_PROP,
        project: PROJECT_PROP,
      },
      required: ['text'],
    },
  },
  {
    name: 'bus_search',
    description: '在本项目全部历史痕迹里检索（本地 BM25，不联网、不花 token 除非命中）：关键词、文件名、命令、结论都能查。想知道「这件事以前怎么做的/当时结论是什么」就调它，别靠猜。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '关键词，中文或英文都行' },
        limit: { type: 'number', description: '返回条数，默认 8' },
        agent: { type: 'string', enum: ['dsh', 'workbuddy'], description: '只看某一侧' },
        day: { type: 'string', description: '只查某天，格式 YYYY-MM-DD' },
        project: PROJECT_PROP,
      },
      required: ['query'],
    },
  },
  {
    name: 'bus_show',
    description: '展开一条检索命中的完整记录（配合 bus_search 的 id 使用）。返回里 _matches>1 表示这个 id 有多个会话重名，加 session 参数。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'bus_search 返回的 id' },
        session: { type: 'string', description: '可选，精确指定会话（id 重名时用）' },
        project: PROJECT_PROP,
      },
      required: ['id'],
    },
  },
  {
    name: 'bus_gate',
    description: '交付门禁：宣布「完成」前必须调用。提交 claim + 产出文件 + 验证命令；只要有一项不通过就返回 ok=false，此时不许宣布完成。',
    inputSchema: {
      type: 'object',
      properties: {
        claim: { type: 'string', description: '你要宣布的完成内容，一句话' },
        files: { type: 'array', items: { type: 'string' }, description: '声称产出的文件路径（相对项目根）' },
        cmds: { type: 'array', items: { type: 'string' }, description: '验证命令，必须全部 exit 0（在 cmd.exe 下执行；bash 语法请设 shell 参数）' },
        shell: { type: 'string', enum: ['cmd', 'pwsh', 'bash'], description: '命令解释器，默认 cmd' },
        agent: AGENT_PROP,
        project: PROJECT_PROP,
      },
      required: ['claim'],
    },
  },
  {
    name: 'bus_peer',
    description: '查看对方 Agent 的完整能力清单：技能、专家、插件、MCP 服务、记忆目录、擅长领域。想知道「对方能替我做什么」时调用。',
    inputSchema: {
      type: 'object',
      properties: { who: { type: 'string', enum: ['dsh', 'workbuddy'], description: '要查哪一侧，默认 dsh' } },
    },
  },
  {
    name: 'bus_relay',
    description: '三行接力条（停在哪 / 下一步 / 卡在哪）。开工先读；收工前把「下一步」写进去，接手方就不用重讲背景。',
    inputSchema: {
      type: 'object',
      properties: {
        next: { type: 'string', description: '下一步要做什么（不传则只读）' },
        blocked: { type: 'string', description: '卡在哪（没有就留空/写"无"）' },
        stoppedAt: { type: 'string', description: '停在哪（一般不用手填，自动推断）' },
        project: PROJECT_PROP,
      },
    },
  },
  {
    name: 'bus_handoff',
    description: '交接包（一个目录 + manifest 清单 + 结果）。action=new 创建并写清单；list 看未接；close 关闭并写 RESULT.md。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'new', 'close'], description: '默认 list' },
        title: { type: 'string', description: 'new 时必填：交接标题' },
        files: { type: 'array', items: { type: 'string' }, description: 'new 时：产出清单（相对项目根）' },
        next: { type: 'string', description: 'new 时：下一步' },
        blocked: { type: 'string', description: 'new 时：卡在哪' },
        id: { type: 'string', description: 'close 时：交接号' },
        result: { type: 'string', description: 'close 时：结果说明' },
        project: PROJECT_PROP,
      },
    },
  },
  {
    name: 'bus_sync_memory',
    description: '把当前事件库重新渲染进两侧的入口文件（AGENTS.md / WorkBuddy MEMORY.md）并返回记忆目录。',
    inputSchema: { type: 'object', properties: { project: PROJECT_PROP } },
  },
];

function ok(text) {
  return { content: [{ type: 'text', text: typeof text === 'string' ? text : JSON.stringify(text, null, 2) }] };
}

const notInitialized = (ctx, action) => ok({
  ok: false,
  project: ctx.project,
  error: `这个工作区还没接入 agent-bus（找不到 .agent-bus/config.json），所以 ${action} 不会写到它自己的痕迹库里，避免污染别的项目。`,
  fix: `运行一次：node <agent-bus>/bin/bus.mjs init --project "${ctx.project}"`,
});

export function createHandlers(defaultProject) {
  const resolve = (args = {}) => {
    const raw = typeof args.project === 'string' && args.project.trim() ? args.project : '';
    const project = raw ? path.resolve(raw) : defaultProject;
    const cfg = loadConfig(project);
    return {
      project,
      cfg,
      initialized: !!cfg,
      explicit: !!raw,
      busDir: path.resolve(project, cfg?.busDir || '.agent-bus'),
    };
  };

  return {
    async bus_status(args = {}) {
      const ctx = resolve(args);
      if (!ctx.initialized) return notInitialized(ctx, 'bus_status');
      const events = readEvents(ctx.busDir);
      const byAgent = {};
      let newest = 0;
      for (const e of events) {
        byAgent[e.agent] = (byAgent[e.agent] || 0) + 1;
        if (e.ts > newest) newest = e.ts;
      }
      return ok({
        project: ctx.project,
        busDir: ctx.busDir,
        events: events.length,
        byAgent,
        latest: newest ? new Date(newest).toISOString() : null,
        workbuddySessions: findWorkbuddySessions(ctx.project).length,
        dshSessions: findDshSessions(ctx.project).length,
        windowHours: ctx.cfg.windowHours || 48,
      });
    },
    async bus_brief(args = {}) {
      const ctx = resolve(args);
      if (ctx.explicit && !ctx.initialized) return notInitialized(ctx, 'bus_brief');
      const viewer = args.viewer || 'workbuddy';
      const hours = Number(args.hours || ctx.cfg?.windowHours || 48);
      const events = readEvents(ctx.busDir);
      const d = renderDigest({ events, viewer, project: ctx.project, hours, maxChars: 2500, maxItems: 30 });
      return ok(`窗口 ${hours}h · ${d.count} 条（项目 ${ctx.project}）\n\n${d.body}`);
    },
    async bus_capture(args = {}) {
      const ctx = resolve(args);
      if (ctx.explicit && !ctx.initialized) return notInitialized(ctx, 'bus_capture');
      const state = loadState(ctx.busDir);
      const r = capture(ctx.project, state, ctx.busDir, {});
      saveState(ctx.busDir, state);
      if (ctx.cfg && ctx.cfg.inject !== false) renderAll(ctx.project, ctx.cfg);
      return ok({ captured: r.captured, project: ctx.project });
    },
    async bus_note(args = {}) {
      const ctx = resolve(args);
      if (ctx.explicit && !ctx.initialized) return notInitialized(ctx, 'bus_note');
      const ev = noteEvent(ctx.project, String(args.text || '').trim(), args.agent || 'workbuddy', args.trap ? { trap: true } : {});
      if (ctx.cfg) renderAll(ctx.project, ctx.cfg);
      return ok({ ok: true, id: ev.id, project: ctx.project });
    },
    async bus_peer(args = {}) {
      const who = args.who || 'dsh';
      return ok(who === 'workbuddy' ? workbuddyInventory() : dshInventory());
    },
    async bus_search(args = {}) {
      const ctx = resolve(args);
      if (ctx.explicit && !ctx.initialized) return notInitialized(ctx, 'bus_search');
      const r = searchEvents(ctx.busDir, String(args.query || ''), {
        limit: Number(args.limit || 8),
        agent: args.agent,
        day: args.day,
      });
      return ok(r);
    },
    async bus_show(args = {}) {
      const ctx = resolve(args);
      if (ctx.explicit && !ctx.initialized) return notInitialized(ctx, 'bus_show');
      const ev = getEvent(ctx.busDir, String(args.id || ''), { session: args.session ? String(args.session) : undefined });
      return ok(ev || { error: 'not found' });
    },
    async bus_gate(args = {}) {
      const ctx = resolve(args);
      if (ctx.explicit && !ctx.initialized) return notInitialized(ctx, 'bus_gate');
      const r = runGate({
        project: ctx.project,
        claim: String(args.claim || ''),
        files: Array.isArray(args.files) ? args.files.map(String) : [],
        cmds: Array.isArray(args.cmds) ? args.cmds.map(String) : [],
        shell: ['cmd', 'pwsh', 'bash'].includes(args.shell) ? args.shell : 'cmd',
        agent: args.agent || 'workbuddy',
      });
      return ok({
        ok: r.ok,
        project: ctx.project,
        reasons: r.reasons,
        files: r.files,
        cmds: r.cmds.map((c) => ({ cmd: c.cmd, shell: c.shell, code: c.code, ms: c.ms, tail: c.code ? c.tail : undefined })),
      });
    },
    async bus_relay(args = {}) {
      const ctx = resolve(args);
      if (ctx.explicit && !ctx.initialized) return notInitialized(ctx, 'bus_relay');
      const patch = {};
      if (typeof args.next === 'string') patch.next = args.next;
      if (typeof args.blocked === 'string') patch.blocked = args.blocked;
      if (typeof args.stoppedAt === 'string') patch.stoppedAt = args.stoppedAt;
      if (Object.keys(patch).length) {
        const { relay } = setRelay(readEvents(ctx.busDir), patch, 'workbuddy');
        appendEvents(ctx.busDir, [{
          id: `relay:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`,
          ts: Date.now(), agent: 'workbuddy', kind: 'relay',
          text: `接力条：${relay.next}${relay.blocked && relay.blocked !== '无' ? `（卡在：${relay.blocked}）` : ''}`,
          relay,
        }]);
        if (ctx.cfg) renderAll(ctx.project, ctx.cfg);
      }
      const relay = computeRelay(readEvents(ctx.busDir), {});
      return ok({ ...relay, text: relayText(relay) });
    },
    async bus_handoff(args = {}) {
      const ctx = resolve(args);
      if (ctx.explicit && !ctx.initialized) return notInitialized(ctx, 'bus_handoff');
      const action = args.action || 'list';
      if (action === 'new') {
        const h = newHandoff(ctx.project, ctx.busDir, {
          title: String(args.title || ''), agent: 'workbuddy',
          next: String(args.next || ''), blocked: String(args.blocked || ''),
          files: Array.isArray(args.files) ? args.files.map(String) : [],
        });
        appendEvents(ctx.busDir, [{
          id: `handoff:${h.id}`, ts: Date.now(), agent: 'workbuddy', kind: 'handoff',
          text: `交接包 ${h.id}：${h.manifest.title}（${h.manifest.items.length} 项待接）`,
        }]);
        return ok({ ok: true, id: h.id, dir: h.dir, items: h.manifest.items.length });
      }
      if (action === 'close') {
        return ok(closeHandoff(ctx.busDir, String(args.id || ''), { result: String(args.result || ''), agent: 'workbuddy' }));
      }
      return ok(listHandoffs(ctx.busDir));
    },
    async bus_sync_memory(args = {}) {
      const ctx = resolve(args);
      if (ctx.explicit && !ctx.initialized) return notInitialized(ctx, 'bus_sync_memory');
      const r = renderAll(ctx.project, ctx.cfg || {});
      return ok({ ok: true, project: ctx.project, injected: r, memory: memoryIndex(ctx.project) });
    },
  };
}

export async function startMcp({ project }) {
  const handlers = createHandlers(project);
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
  const defaultBusDir = path.resolve(project, loadConfig(project)?.busDir || '.agent-bus');

  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    const { id, method, params } = msg;
    if (id === undefined || id === null) return; // 通知，不回包
    try {
      if (method === 'initialize') {
        send({
          jsonrpc: '2.0', id,
          result: {
            protocolVersion: params?.protocolVersion || '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'agent-bus', version: '0.2.0' },
          },
        });
      } else if (method === 'tools/list') {
        send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      } else if (method === 'tools/call') {
        const name = params?.name;
        const fn = handlers[name];
        if (!fn) throw new Error(`未知工具: ${name}`);
        try {
          const result = await fn(params?.arguments || {});
          recordUsage(defaultBusDir, { source: 'mcp', name, ok: true });
          send({ jsonrpc: '2.0', id, result });
        } catch (err) {
          recordUsage(defaultBusDir, { source: 'mcp', name, ok: false });
          throw err;
        }
      } else if (method === 'ping') {
        send({ jsonrpc: '2.0', id, result: {} });
      } else {
        send({ jsonrpc: '2.0', id, error: { code: -32601, message: `未知方法: ${method}` } });
      }
    } catch (err) {
      send({ jsonrpc: '2.0', id, error: { code: -32000, message: String(err?.message || err) } });
    }
  });
}
