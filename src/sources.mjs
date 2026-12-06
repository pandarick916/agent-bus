// 数据源适配器注册表：把「从某个 Agent 的会话文件里捞痕迹」做成可插拔。
// 内置 dsh / workbuddy 两个；未来接 Claude Code、Cursor、自研 Agent 只需 registerSource 一个对象。
//
// 适配器契约（全部可选，给了就用）：
//   name           唯一名字，会写进事件 agent 字段
//   sessions(project) -> [{ file, session }]   发现该项目的会话文件
//   collect(project, state) -> events[]        读新增内容，推进 state.cursors
//   label          界面展示名
import { findDshSessions, findWorkbuddySessions } from './paths.mjs';

const registry = new Map();

export function registerSource(adapter) {
  if (!adapter || !adapter.name) throw new Error('适配器必须有 name');
  if (typeof adapter.collect !== 'function') throw new Error(`适配器 ${adapter.name} 必须有 collect()`);
  registry.set(adapter.name, {
    label: adapter.label || adapter.name,
    sessions: adapter.sessions || (() => []),
    collect: adapter.collect,
  });
  return () => registry.delete(adapter.name);
}

export function listSources() {
  return [...registry.entries()].map(([name, a]) => ({ name, label: a.label }));
}

export function collectFromSources(project, state) {
  const out = [];
  for (const [, adapter] of registry) {
    try {
      const events = adapter.collect(project, state);
      if (Array.isArray(events) && events.length) out.push(...events);
    } catch (err) {
      // 单个适配器失败不影响其它来源
      if (process.env.AGENT_BUS_DEBUG) console.error(`[source] ${adapter.label} 失败:`, err?.message || err);
    }
  }
  return out;
}

/** 给适配器用的默认实现，省得每个新适配器都重写一遍。 */
export const builtinSessions = { dsh: findDshSessions, workbuddy: findWorkbuddySessions };
