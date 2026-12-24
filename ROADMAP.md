# ROADMAP (internal — not shipped in the buyer package)

## 迭代的三个长期目标（2026-12-12 用户定，优先级从高到低）

1. **性能越来越好**：`status` / `brief` / `search` / 注入写盘，每次改动都要给前后数字。
2. **长期记忆能力越来越合理**：不只是"记下来"，还要能压缩、归并、过期、追溯——让记忆像人一样有分层，而不是无限追加的流水账。
3. **架构越来越合理**：采集 / 存储 / 投影 / 入口四层边界清晰，新增 Agent 只写适配器，不动核心。

**每次迭代的顺序**：先问"这次改动服务哪个目标"，写清验证方式，再动手；三个目标都不服务的改动不做。
> Updated 2026-12-07 · current release 2.2.14 · pricing ¥15 one-off
> Constraint: WorkBuddy asset uploads are capped at **20 MB**, and every file inside the buyer zip is security-scanned.

## Done (main line)

| Version | Change |
|---|---|
| 2.2.6 | Expert installed but not listed: write the WorkBuddy marketplace directory and `marketplace.json` as well |
| 2.2.7 | Nested workspaces: `brief` / `BRIEF.md` in a subdirectory merges the root space |
| 2.2.8 | Global memory: one event store per workspace tree + `bus link-root` migration + archiving instead of deletion |
| 2.2.9 | Stripped `bus.mjs.bak` from the package (−29 KB), fixed doc escaping, added the "what to say first" prompt |
| 2.2.10 | `status` 1.1 s → 0.29 s (line counting + tail parsing + cwd disk cache) |
| 2.2.12 | `status --fast` (185 ms), skipping the session scan |
| 2.2.13 | `bus doctor` self-checks with `--json` |
| 2.2.14 | Documented the optional daemon mode; English docs and diagrams |

## Planned

### A. Offline semantic search (**experimented, verdict: deferred** — see `experiments/local-embed/FINDINGS.md`)

**Goal:** "search by meaning" without network access and without reading credentials.

**Hard constraints**
- Total upload ≤ 20 MB: the package is about 130 KB, so the model must be ≤ 19 MB. `onnxruntime` native dependencies push it over; pure JS or precompiled is required.
- No HTTP/`fetch` code anywhere in the package, or it fails the security scan — so the model ships with the package or the user drops it in by hand.
- The vector store is generated **locally by the user** and never ships.

**Candidate models (quantised)**

| Model | Params | int8 size | 384/512 dims | Note |
|---|---|---|---|---|
| bge-micro-zh | ~8M | **~8–10 MB** | 384 | First choice, size is workable |
| MiniLM-L3 | ~17M | ~12–17 MB | 384 | Second choice |
| bge-small-zh-v1.5 | ~24M | ~24 MB | 512 | Over budget, would need external hosting |

**Runtime dependency:** `onnxruntime-node` is a native module (~20 MB+) and blows the budget outright, so evaluate `onnxruntime-web` (WASM, ~2–5 MB) or pure-JS inference.

**Storage**
- Embed only `HIGH_VALUE` events (note / handoff / decision) — a few thousand rows.
- `vectors.ndjson`: 384 dims at float32 ≈ 1.5 KB/row → 5000 rows ≈ 7.5 MB; float16 halves that.

**Retrieval:** BM25 top 50 ∪ vector top 50 → RRF fusion; falls back to pure BM25 when the model is missing.

**Experiment result (run 2026-12-02):** technically sound (192 ms offline model load, 25 ms per 5-hit query, synonym 0.561 vs unrelated 0.364), but **the size budget fails**: model 22.9 MB + WASM 13.6 MB + code 1.3 MB ≈ **38 MB**, 1.9× the 20 MB ceiling. q4 made it worse (50 MB). Getting under 20 MB needs a Chinese model ≤ 5 MB, which does not exist today. **Revisit when:** ① the upload cap reaches ≥ 40 MB, ② a usable ≤ 5 MB Chinese model appears, ③ the platform allows distributing models separately.

**Acceptance test (once the constraints allow it)**
1. Take 500 real local events and craft 20 synonym-only queries.
2. Measure: BM25-only hit rate vs hybrid hit rate, index build time, per-query latency, package size delta.
3. Schedule only if the hit-rate gain is ≥ 15% **and** the delta stays ≤ 19 MB.

### B. Experience
- Setup guide: "common errors" (not initialised / runtime not found / WorkBuddy cannot see the memory).
- `bus doctor`: one-command self-check (runtime, event store, BRIEF freshness, expert registration).

### C. Performance
- `bus brief` 413 ms → target < 150 ms (derive the byte range from the 48 h window).
- Warn about the archiving policy when the store passes 64 MB.

### D. Commercial
- Watch conversion for 10–14 days after 2.2.10 ships; no price change.
- Only with volume: subscription / team edition / local-model edition.

## Explicitly out of scope

- Cloud model APIs (review red line: no network in the buyer package, no data leaving the machine).
- A resident daemon or autostart **inside the marketplace package** (review red line). The source tree offers it as an explicit opt-in; the packaged expert does not ship it.
- Rewriting the host's WorkBuddy `mcp.json` or trust file (review red line).

## 发版纪律（2026-12-12 用户定）

每次发 WorkBuddy 版本后，**必须**同步 GitHub 仓库：

1. 重跑 `python expert/maintain/export-github.py`（脱敏导出，命中私密字符串会报出来）
2. `git -C <repo-dir> add -A && commit`（版本号写进 message）
3. `github_push`（MCP 工具）推上去，确认 `Everything up-to-date` 或新提交已上远端
4. 仓库地址：https://github.com/pandarick916/agent-bus
   > 用户 2026-12-24 明确：**每次更新版本都要同步 GitHub**。发版后必须推上去并核对远端 HEAD；推不上不算发版完成。已写进每日定时任务提示词第 7 步。
5. **SEO**：调研结论（字段、官方做法、平台机制）见 `docs/WORKBUDDY-SEO.md`。每次发版前检查 `plugin.json` 的 `keywords`（唯一搜索标签字段，英文小写连字符）、`description`/`displayDescription` 是否覆盖用户会搜的词；`tags` 3 个、`quickPrompts` 3 个、`displayDescription.zh` 40–50 字的硬约束别破。
5. **本机同步**：powershell -File expert/maintain/local-publish.ps1（安装到本机 WorkBuddy 缓存 + 对齐 marketplace 版本），确认三处版本一致：marketplace.json / marketplace 副本 plugin.json / cache 目录
