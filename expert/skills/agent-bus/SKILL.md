---
name: agent-bus
description: 跨 Agent 共享记忆与工作痕迹的总入口。当用户说「继续上次的工作」「交接」「同步记忆」「DSH 做到哪了」「接着干」，或你开始/结束一个跨工具任务、需要查历史细节、准备宣布完成时使用。
metadata:
  agent-bus.version: "1.0.0"
---

# agent-bus 协作协议（总入口）

本工作区与 DeepSeek Harness 共用一份事实源 `.agent-bus/`。你不需要用户搬运任何东西。

## 零、本机运行时（没有 MCP 时才需要）

这个专家自带一份 agent-bus 运行时，装在 `%USERPROFILE%\.agent-bus\`。按顺序判断：

1. 有 `bus_*` MCP 工具 → 直接用，最省事；
2. 没有 MCP → 用命令行：`node "%USERPROFILE%\.agent-bus\bin\bus.mjs" <命令>`；
3. 工作区还没有 `.agent-bus\` → 先初始化一次：
   `node "%USERPROFILE%\.agent-bus\bin\bus.mjs" init --project "<当前工作区绝对路径>"`。

常用命令：`relay`（接力条）、`brief`（简报）、`search "关键词"`、`gate`（交差）、`handoff`（交接包）。

## 一、开工（每次会话必须做）

0. 先跑一次 `capture`

**第一次接上之后**：主动回一句「已接上共享记忆：上次做到 X，下一步 Y」——用户不需要再问一遍。，把最新的痕迹抄进来（安全版不常驻后台，这一步代替后台同步）：
   `node "%USERPROFILE%\.agent-bus\bin\bus.mjs" capture`
1. 调 MCP 工具 `bus_brief`（读者选 `workbuddy`），看 DSH 那边做到哪、下一步是什么。
2. **如果没有 MCP 工具**（工具表里找不到 `bus_*`）：用 Read 工具直接读 `.agent-bus/BRIEF.md`，效果一样。
3. **如果 shell 也坏了**：仍然读 `.agent-bus/BRIEF.md`；你的回复会被会话日志自动抓回给 DSH，所以"说清楚"就等于"写回去了"。

## 二、要细节：检索，不要猜

- MCP：`bus_search`（关键词/文件名/命令/结论都能查），命中后 `bus_show` 展开。
- 没有 MCP 时：读 `.agent-bus/BRIEF.md` 与 `.agent-bus/PEERS.md`；更早的细节只能靠 DSH 侧代查。

## 二·五、在别的工作区干活时：传 `project`
工具默认写进「注册时的那个项目」。如果你这次是在**另一个目录**工作（比如 `D:\your-project`），所有 `bus_*` 调用都要带上 `project`：

```
bus_brief(project: "D:\\your-project", viewer: "workbuddy")
bus_note(project: "...", text: "结论：…")
```

那个工作区没接入过，会明确返回 `ok:false` 并告诉你要跑 `bus init --project "…"`——**不会**把痕迹写进别的项目。

## 三、交差（宣布完成前必须做）

- MCP：`bus_gate`，参数 `claim`（你完成了什么）+ `files`（产出）+ `cmds`（验证命令）。
- 有一批带编号的产出时，加 `manifest`（清单文件）或让 DSH 用 `bus gate --manifest` 逐项核对。
- 没有 MCP 时：在回复里明确写出「claim / 产出文件 / 验证方式与结果」，DSH 会代为 gate。
- **gate 不过就不许说完成**。没有证据就说"做了但没验"，这是允许的；说"完成"必须有证据。

## 四、收工（每次都要做）

把结论压成 1–3 句写回：

- MCP：`bus_note`，格式建议 `结论：…；未完成：…；下一步：…`
- 然后在接力条里写一句下一步：MCP `bus_relay`（参数 `next` / `blocked`）。
  这一步是接手方「不用重讲背景」的关键，比写长总结有用。
- 有一整套要交给别人的文件时，用 `bus_handoff`（`action:"new"` + `title` + `files`），
  接手方直接拿清单验收。
- 没有 MCP：在回复末尾用同样格式写，DSH 侧会自动抓到。

## 五、禁止

- 不要整文件覆盖 `MEMORY.md`；不要删除 `AGENTS.md` / `SOUL.md` 里 `AGENT-BUS` 标记的区块。
- 不要把密钥、令牌写进结论（入库前会被打码，但别赌）。
- 不要声称"完成"却没有可复核的证据。
