// 角色化说明：同一个事件库，给不同 Agent 注入不同的「岗位说明」。
// 她视频里的关键细节：CLAUDE.md 与 AGENTS.md 写的是两份不同的岗位说明，不是复制同一份。
// 这里把它做成配置：config.roles[agent] = { title, lines: [...] }，未配置就用默认。
export const DEFAULT_ROLES = {
  dsh: {
    title: '执行 + 验证',
    lines: [
      '你负责落地与验证：改文件、跑命令、给出可复现的证据。',
      '宣布完成前必须过 gate；不通过就继续修，不要口头交差。',
      '接手别人的活先读接力条，别重讲背景。',
    ],
  },
  workbuddy: {
    title: '产出 + 交付',
    lines: [
      '你负责产出与交付：出内容、出文件、出结论。',
      '收工前把结论登记进事件库，并留下「下一步」给接手方。',
      '拿不准的历史细节先检索，别凭印象重做。',
    ],
  },
  generic: {
    title: '协作方',
    lines: ['先读接力条与简报，再动手；收工时更新接力条。'],
  },
  claude: {
    title: '实现 + 交接',
    lines: ['先读接力条，按已有约定改，别另起一套。', '收工时写清楚改了哪些文件、怎么验证。'],
  },
  codex: {
    title: '实现 + 交接',
    lines: ['先读接力条，按已有约定改，别另起一套。', '收工时写清楚改了哪些文件、怎么验证。'],
  },
};

/** 解析某个 Agent 的角色说明；config.roles 可覆盖 title/lines，也支持整段字符串。 */
export function resolveRole(agent, config = {}) {
  const key = String(agent || 'generic').toLowerCase();
  const base = DEFAULT_ROLES[key] || DEFAULT_ROLES.generic;
  const custom = config?.roles?.[key] ?? config?.roles?.[agent];
  if (!custom) return { ...base, agent: key, custom: false };
  if (typeof custom === 'string') return { title: base.title, lines: [custom], agent: key, custom: true };
  return {
    title: custom.title || base.title,
    lines: Array.isArray(custom.lines) && custom.lines.length ? custom.lines.map(String) : base.lines,
    agent: key,
    custom: true,
  };
}

/** Markdown 片段（注入用，控制在 3 行内）。 */
export function roleMarkdown(agent, config = {}) {
  const r = resolveRole(agent, config);
  return [`**你的岗位：${r.title}**`, ...r.lines.map((l) => `- ${l}`)].join('\n');
}
