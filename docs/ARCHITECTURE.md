# 架构说明

> 4 层，单向流动；每层只依赖上一层。新增一个 Agent 只需要写一个适配器，不动核心。

## 分层

```
① 采集层   各 Agent 的会话文件（只读）
              ↓ 适配器：游标 + 解析 + 归一化
② 存储层   .agent-bus/events.ndjson（只追加，按 id 去重）
              ↓ 投影策略
③ 投影层   窗口 / 分层 / 合并 / 过滤 / 陷阱 → 摘要
              ↓ 写入各自入口文件
④ 入口层   AGENTS.md · MEMORY.md / SOUL.md · BRIEF.md · MCP
```

## 各层职责

| 层 | 文件 | 只做 | 不做 |
|---|---|---|---|
| ① 采集 | `src/sources.mjs` + `dsh.mjs`/`workbuddy.mjs`/`codex.mjs`/`claude-code.mjs` | 读会话、记游标、产出统一事件 | 不写宿主文件、不联网 |
| ② 存储 | `src/store.mjs`、`src/linked.mjs` | 追加写、去重、归档、找到根空间、维护二进制事件索引 `events.index.bin` | 不决定“给谁看什么” |
| ③ 投影 | `src/brief.mjs`、`src/relay.mjs` | 摘要、优先级、合并、过滤、陷阱 | 不改原始事件 |
| ④ 入口 | `src/render.mjs`、`src/inject.mjs`、`src/mcp.mjs` | 把摘要写进入口文件的标记区块 | 不写标记外的内容 |

## 投影策略（③ 的核心，按优先级）

1. **窗口**：默认 48h；窗口内太少时退化为“最近 N 条”并注明真实日期。
2. **配额**：用户 35% / 助手 40% / 工具 15% / 结论 1 条 / 其它 10%。
3. **字符预算**：超预算时先丢工具，再丢助手，保用户诉求与结论。
4. **合并**：同一侧、相邻、字符二元组 Jaccard ≥ 0.6 → 合并为一条并标注「同类 ×N」。
5. **过滤**：`<task-notification>`、`[SCHEDULE REMINDER …]`、`<system-reminder>` 等系统噪声不进摘要、不进接力条。
6. **价值分层**：`note` / `relay` / `handoff` / `card` 保留 7 天，窗口外最多提 3 条。
7. **负面知识**：带 `trap: true` 的结论（`bus note --trap`）保留 30 天，单独成段、不随预算裁剪丢掉。

所有策略只影响投影，**原始事件库永远保留**（只追加、超期归档不删除）。

## 新增一个 Agent 需要什么

1. 写 `src/<agent>.mjs`，实现 `collect(project, state)`，把原生会话记录归一化成：
   `{ id, ts, agent, kind, text, tool?, files?, failed? }`；
2. 在 `src/sources.mjs` 里 `registerSource({ name, label, sessions, collect })`；
3. 若它需要被注入：在 `render.mjs` 的入口目标里加一份文件路径（只写标记区块）。

核心的存储、投影、gate 不需要改。

## 三条不变量

- **只追加**：事件库不改历史；修正用新事件表达。
- **证据闸门**：`bus gate` 必须拿到真实文件 + 真实命令退出码；0 个用例的“通过”判失败。
- **不越界**：不写宿主配置、不读凭据、不联网；入口文件只改 AGENT-BUS 标记之间。

## 当前已知的债

- Gemini CLI 适配器未接（需要真实样例数据验证格式）。
- 事件索引 `events.index.bin` 已上线（brief 432ms → 约 130ms）；索引是派生物，缺失/过期自动重建。下一步可按月分片，避免单文件无限增长。
