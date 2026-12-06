# agent-bus · 多 Agent 共享记忆体

> 让 Codex、Claude Code、WorkBuddy、DeepSeek Harness 共用**一份本地记忆**：一个 Agent 干到哪，换另一个接着干，不用重讲背景。

![三个 Agent + 一个本地记忆库](docs/principle-3agents.png)

## 它解决什么

换一个 AI 继续同一件事，你得把之前的对话、文件、进度重新讲一遍——讲了它也不一定照着做。

agent-bus 在本地做三件事：

1. **读**：只读各 Agent 自己的会话日志（DSH 的 `*.jsonl.zstd`、WorkBuddy 的 `*.jsonl`、Codex/Claude 的 `*.jsonl`），记游标，只抓新增；
2. **存**：归一化成一条条事件，写进**一个工作区树一份**的事件库 `.agent-bus/events.ndjson`；
3. **回写**：把摘要压成一段「共享痕迹」，写回每个 Agent **开工必读的那个文件**（`AGENTS.md` / `MEMORY.md` / `CLAUDE.md`）。

于是：**不用你复制粘贴，也不用 AI 记得去查**——它一开工读自己的入口文件，就已经知道上一任干到哪了。

![原理](docs/principle-metaphor.png)

## 快速开始

要求：**Node.js ≥ 22.15**（用到内置 zstd），Windows / macOS / Linux 均可。

```bash
git clone <this-repo> agent-bus
cd agent-bus
node bin/bus.mjs init --project /path/to/your/project
```

之后：

```bash
node bin/bus.mjs brief        # 看两侧最近痕迹：停在哪 / 下一步 / 卡在哪
node bin/bus.mjs note "结论：xxx"   # 登记一条结论
node bin/bus.mjs search "关键词"     # 本地检索（BM25，不联网）
node bin/bus.mjs status       # 状态（加 --fast 跳过会话扫描）
node bin/bus.mjs doctor       # 一条命令自检：库大小、BRIEF 新鲜度、专家登记
```

## 支持的 Agent

| Agent | 读它的日志 | 回写到它必读的文件 |
|---|---|---|
| DeepSeek Harness | `~/.dsh/sessions/**/*.jsonl.zstd` | `AGENTS.md`（+ `CLAUDE.md` 副本） |
| WorkBuddy | `~/.workbuddy/projects/**/*.jsonl` | `MEMORY.md`、`SOUL.md`（存在时） |
| Codex | `~/.codex/sessions/**/rollout-*.jsonl[.zst]` | `AGENTS.md` |
| Claude Code | `~/.claude/projects/**/*.jsonl` | `AGENTS.md` / `CLAUDE.md` |

## 关键机制

| 机制 | 作用 |
|---|---|
| **接力条 relay** | 全树只有一条：停在哪 / 下一步 / 卡在哪，谁都能改写 |
| **交差 gate** | 宣布完成前必须给出「产出文件存在 + 验证命令退出码 0」 |
| **交接包 handoff** | 文件 + 清单 + 说明打包，下一个人直接接手 |
| **本地事件库** | 只追加、按 id 去重、超期归档到 `events.archive.ndjson`（不删除） |
| **父子工作空间** | 子目录自动归到根空间的那一份库，换目录也读同一份 |

## 安全边界（刻意为之）

- **不联网**：没有 HTTP 客户端，没有任何云端调用；
- **不读凭据**：不碰 `~/.dsh` 的 credentials、不碰浏览器 cookie；
- **不开机自启**：不写注册表、不建计划任务、不常驻后台；
- **不派生子进程**：不做守护进程、不自重启；
- **不改宿主配置**：不写 WorkBuddy 的 `mcp.json` 与信任文件（需要 MCP 时由你自己添加）。

所有数据只在你自己的电脑上。`bus verify-security` 与 `expert/verify-security.mjs` 会在构建时强制检查这些边界。

## 目录结构

```
bin/           CLI 入口（bus.mjs）
src/           采集适配器、事件库、渲染注入、接力条、gate、handoff、MCP
templates/     WorkBuddy 技能与守护模板
test/          Node 原生测试（81 项）
expert/        WorkBuddy 专家包源码（可打包上架）
docs/          原理图与示意图
```

## 开发

```bash
node --test "test/*.test.mjs"     # 81/81
node expert/verify-manifest.mjs   # 专家包字段校验
```

## 和付费版的关系

这个仓库是**源码与原理**，MIT 许可，随便用、随便改。

如果你想省掉自己搭的功夫，作者在 WorkBuddy 专家市场上架了**一键安装版**（专家 + 技能 + 运行时打包），价格与购买方式见仓库外的商店页。付费买的是**打包与支持**，不是代码许可。

## 许可

MIT © 十六在思考

## 联系

- 邮箱：pandaricklehe@gmail.com
- 微信：pandarick916
