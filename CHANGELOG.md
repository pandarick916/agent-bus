# CHANGELOG

## 2.2.42 — 2027-01-02

- 体验：`bus verify` 的心跳提示更清楚——心跳过期（>40s）时统一显示「已停 N 小时（上次时间）」，并给出对应命令：守护已停 → `bus init --project`，在跑但心跳旧 → `bus stop 后重新 bus init`。
- 体验：`bus verify` 的「DSH 能力快照新鲜」失败时附上一句可执行提示（先 `bus snapshot` 看差异，重导后再 `bus snapshot --stamp`）。
- 测试：verify-heartbeat 放宽命令匹配以兼容托管场景；98/98。

## 2.2.41 — 2027-01-02

- 版本升级（用户要求）：2.2.40 → 2.2.41，重打包。
- SEO：`expert/.codebuddy-plugin/plugin.json` 的 `description` 末尾补一句用户真实搜索说法——「换 AI 接着干、上下文太长、新窗口不记得、AI 交接、交付清单，都靠这一份本机记忆」。`keywords` 10 个、`tags` 3 个、`quickPrompts` 3 个、`displayDescription.zh` 50 字均保持不变。
- 测试 98/98；clean-room ALL PASSED；安全扫描无高风险。

## 2.2.40 — 2027-01-01

- 体验/修复：守护进程已停止时，`bus verify` 的「守护心跳正常」不再显示「92 小时前…单次检查 43ms」这种毫秒级的时间，而改成「已停 92 小时（上次 2026/12/29 00:39:01）」并给 `bus init --project` 启动命令。
- 缘由：今日巡检发现本机守护已停 92 小时（pid 12960 不存在，心跳停留在 12-29 00:39）；原来的提示会让人以为守护没事。
- 测试：新增 verify-heartbeat 用例（守护停 3 小时 → 输出「已停 3 小时」和启动命令），98/98。

## 2.2.39 — 2026-12-31

- 体验：`bus doctor` 在全部检查通过时多给一行下一步——`然后可以：bus brief — 看看上次做到哪、下一步做什么`；`--json` 增加 `nextStep`（有异常时为 null）。
- 测试：doctor-version 增加 nextStep 与 bad 的一致性断言，97/97。

## 2.2.38 — 2026-12-30

- 性能：`bus stats` 不再全量读事件库算「交付数/卡片数」——卡片数走索引计数（`countIndexedKind`），交付数只按索引筛 kind=note 再判断「交差：」前缀（索引不可用时回退全量）。实测命令 468ms → 约 180ms。
- 校验：与全量读逐项一致（cards 270、delivered 383）；新增 stats-index 测试，97/97。

## 2.2.37 — 2026-12-29

- 性能：`bus stats` 的「使用统计」改尾部优先——先读 usage.jsonl 尾部 256KB；若最旧一条已早于统计周期起点，就只聚合这批尾部记录（实测 1/3/7/14/30 天窗口与全量 usageStats 结果逐一相同），否则回退全量。usageStats 全量 21ms → 尾部 3ms（命令整体仍受事件库全量读影响）。
- 新增 usage-tail 测试，96/96。

## 2.2.36 — 2026-12-27

- 体验：`bus snapshot --stamp` 在快照已过期时多打一行说明——「盖章只更新了指纹，不会重写快照里的版本号/技能列表，那些要由 DSH 重新导出」。避免新手以为盖章就能消警告。
- 新增 snapshot-stamp 测试（故意弄旧指纹后 stamp，必须出现该提示），95/95。

## 2.2.35 — 2026-12-26

- 性能：`bus cards` 的「累计卡数」不再全量解析事件库，改用索引统计（`countIndexedKind`，索引不可用才回退全量）；实测命令 508ms → 约 190ms。
- 修复（P0）：`appendEvents` 追加索引前先核对索引最后一条是否正好接到事件文件末尾；接不上（索引陈旧/被截断/格式不符）就这次不写索引，让下次读取自动重建——今天就是这样一个陈旧索引把卡数算少了 1 张（235 vs 真实 236）。
- 测试：store-index 增加「陈旧索引→自动重建且不错位」回归用例，94/94。

## 2.2.34 — 2026-12-25

- 体验：`bus doctor` 在存在失败项时给出可行动的第一条：`N 项异常，先修第一项：<检查项>（详情）`；`--json` 增加 `firstBad`（全绿时为 null），便于脚本消费。
- 测试：doctor-version 增加 firstBad 断言，94/94。

## 2.2.33 — 2026-12-24

- 性能：`bus cards` 改用尾部窗口读取（8MB，实测覆盖最近约 23,700 条 / 575 小时）；窗口覆盖不足 24 小时或为空时回退全量扫描，避免漏卡。
- 实测：全量读 89,050 条 422ms → 尾部读 23,686 条 44ms（命令整体 579ms，时间主要花在「累计卡数」那次全量统计上，已记为下一处可优化点）。
- 新增 recent-window 测试（窗口只取尾部且连续），94/94。

## 2.2.32 — 2026-12-23

- 体验：`bus doctor` 的 DSH 能力快照提示从「让 DSH 重新导出 data/dsh-capabilities.json」升级为可直接执行的下一步：`bus snapshot` 看差异 → 确认后 `bus snapshot --stamp` 刷新指纹。`bus snapshot` 的过期结论句也补了同一句。
- 新增 0 依赖；测试 93/93。

## 2.2.31 — 2026-12-22

- 修复：定时提醒的服务端原文被会话卡压缩成「诉求：[SCHEDULE REMINDER] This is a scheduled message…」后仍会进摘要（「停在哪」），因为噪声过滤只认行首的 `[SCHEDULE REMINDER`。现在加了一条 `诉求：SCHEDULE REMINDER…` 的规则。
- 测试：relay-noise 新增一条同款输入，93/93 全绿。

## 2.2.30 — 2026-12-21（21:00 补发）

- 性能：watcher 的 `ensureCards` 不再每 5 分钟读整库（34MB），改为先读尾部 2MB（约 5900 条、覆盖 128 小时），窗口够新就用它建卡；窗口不够新（首次/长时间未跑）才退回全量。
- 实测本机：`ensureCards` 读库 266ms → 约 5ms（tail 覆盖 24h 以上时）；整段 tick 的 avgMs 维持 7ms 左右。
- 无新增测试（既有 93/93 全绿），无新增依赖。旧版本 2.2.29 未删。

## 2.2.29 补充（2026-12-21）— WorkBuddy SEO 调研 + keywords 字段

- 调研：确认官方字段规范里有唯一搜索标签字段 `keywords: string[]`（「搜索标签」）；官方 27 个专家里只有 2 个填了，全英文。之前我们没填。
- 已给 `expert/.codebuddy-plugin/plugin.json` 与模板各加 10 个英文 keywords（shared-memory / task-handoff / multi-agent 等）。
- 调研文档 `docs/WORKBUDDY-SEO.md`：确定事实与推断分开标注；平台排序权重无公开文档，不做保证。
- 测试新增 keywords 断言（数组、≥5、无重复、英文小写连字符）。

## 2.2.29 补充（2026-12-21）— SEO 词面

- 商品页新增「用户会搜的词」表；专家英文简介补搜索词；使用说明加 3 条按搜法写的 FAQ；测试锁定 tags/quickPrompts 各 3 条。
- 版本号不变。

## 2.2.29 — 2026-12-20

- 性能：索引读取改为「边扫索引边取事件」单遍完成（不再二次遍历），并新增 `readIndexTail`：从索引尾部按时间戳向前走，遇到早于窗口的记录即停。
- 实测：bus brief 130ms → 128ms（基本持平，收益主要在超大库时分摊索引扫描）；93/93。
- 测试新增 index-tail（尾部窗口读取与全量过滤一致）。

## 2.2.28 — 2026-12-19

- 体验：使用说明补一句 events.index.bin 是「目录」不是业务数据、可随时删、下次自动重建。
- 体验：us doctor 增加「事件索引健康」项（文件大小/未生成状态）。
- 修复：系统噪声过滤补 [model changed: ...]（模型切换提示曾被当成「停在哪」）。
- 测试 92/92。

## 2.2.27 — 2026-12-18

- 性能（目标①）：事件库新增二进制索引 events.index.bin（每条 24 字节：ts/偏移/长度/kind/agent/trap），brief 只解析窗口内需要的行。
- 实测：bus brief 432ms → 130ms（约 3.3×），索引冷启动一次约 400ms 属一次性成本；索引缺失或与事件文件对不上会自动重建，appendEvents 增量维护。
- 新增 store-index 测试（与全量读取结果一致、增量追加、删索引自动重建），92/92。
- 文档：ARCHITECTURE 更新存储层职责与已知债。

## 2.2.26 — 2026-12-17

- 记忆（目标②）：新增「信任层」——`bus gate` 通过后写入的结论事件带 `verified: true`，摘要里显示「✅已验」；未验过的结论保持原样。这样长期记忆不只记得结论，还记得「当时验过没有」。
- 新增 verified-note 测试，91/91。

## 2.2.25 — 2026-12-16（本机同步修复）

- 修复：`workbuddy.mjs` 里的专家版本写死 `1.0.0`，与模板里的 version 都不跟随 `package.json`，导致本机 WorkBuddy 一直显示旧版（1.0.0）而包已到 2.2.x。现在版本单一来源 = `package.json`；安装时 marketplace.json、marketplace 副本 plugin.json、cache 目录三处对齐。
- 新增：`expert/maintain/local-publish.ps1`（install.ps1 + bus connect 一条命令）；ROADMAP 发版纪律加第 5 步「本机同步」。
- 测试：integration 测试不再写死 1.0.0，改为读取 package.json；marketplace-install 测试加版本断言；90/90。

## 2.2.24 — 2026-12-16

- 记忆（目标②）：新增「负面知识」层级——`bus note --trap`（MCP `bus_note` 也支持 `trap:true`）标记的坑会保留 30 天、单独成段「已知的坑（30 天内，不删）」，且对所有 Agent 共享（不受 peer 过滤），并在注入 AGENTS.md 时排在「更早的结论」之前。
- 性能（目标①）：价值分层扫描从全量 filter 改为倒序扫描、收够 3 条即停；`bus brief` 475ms → 432ms（3 次中位）。
- 架构（目标③）：新增 `docs/ARCHITECTURE.md`（4 层职责、投影 7 条策略、新增 Agent 的最小学法、3 条不变量、已知债）。
- 新增 traps 测试，90/90。

## 2.2.23 — 2026-12-15

- 记忆（目标②）：开始「按价值分层」——摘要窗口仍 48h（对话/工具），但结论/接力/交接/卡片类事件保留 7 天，窗口外的最多再提 3 条到「更早的结论（7 天内）」。目的：上次的决定不会因为超过 48h 就消失。
- 实测：真实数据里 12-08 的两条交差结论重新出现在摘要中；`bus brief` 415→475ms（+60ms，来自多扫一遍 7 天窗口的过滤，待后续优化）。
- 新增 memory-tiers 测试，88/88。

## 2.2.22 — 2026-12-14

- 记忆（目标②）：`relay` 与 `brief` 过滤系统噪声——`[SCHEDULE REMINDER …]`、`<task-notification>`、`<system-reminder>` 不再占据「停在哪」，也不再占摘要名额。实测前 48h 摘要里 5 条任务通知消失，接力条从「定时提醒原文」恢复成真实进度。
- 新增 `isNoiseText` 与测试，87/87。

## 2.2.21 — 2026-12-13

- 记忆（投影层合并）：同一侧、相邻、内容高度重合的记录（字符二元组 Jaccard ≥ 0.6）在摘要里并成一条并标注「同类 ×N」，只影响投影，原始事件库不变。目的：让"最近痕迹"像人写的笔记，而不是流水账。
- 实测：真实 240h 窗口里出现 `（同类 ×2）`；`bus brief` 413ms → 415ms（+2ms，噪声级）。
- 新增 `textSimilar` / `collapseSimilar` 与测试，85/85。

## 2.2.20 — 2026-12-12

- 修复（记忆类）：`bus gate` 存在假通过——验证命令 exit 0 但一个用例都没跑（最常见原因：引号被 shell 改写，`node --test " test/*.test.mjs"` 会匹配不到任何文件却退出 0）。现在检测到「0 个用例」即判失败，并提示检查引号。
- 新增测试：`gate-zero-tests`（0 用例必须拦下，83/83）。
- 记录：ROADMAP 写入迭代的三个长期目标（性能 / 长期记忆 / 架构）与「每次发版后同步 GitHub」纪律。

## 2.2.19 — 2026-12-11

- 修复（审核驳回）：Windows PowerShell 5.1 的 Compress-Archive 把 zip 条目名写成反斜杠（agent-bus-operator\\...），平台判为「路径包含不支持的反斜杠」并因此找不到 plugin.json。
  构建改为用 .NET ZipArchive 逐条写入，条目名一律正斜杠（agent-bus-operator/...）。
- 加构建闸：打包后自动检查「无反斜杠」且「agent-bus-operator/.codebuddy-plugin/plugin.json 存在」，不满足直接构建失败。
- 测试 82/82；clean-room 安装验证通过（52 条目，0 反斜杠）。

## 2.2.18 — 2026-12-10

- 文档：README 补 us doctor --json（含输出形状与「失败也返回 0，看 bad 字段」的说明），实测 bad=6 时 exit 0，文档与行为一致
- 修复：README 里被误编码的破折号（鈥? → —）
- 测试 82/82

## 2.2.17 — 2026-12-09

- 体验：使用说明「常见报错」补一段 us doctor 的**正常输出样例**（脱敏数字），小白能对照「全绿=没事、❌ 那行有问题」
- 测试 82/82

## 2.2.16 — 2026-12-08

- 修复：us doctor 只查「专家有没有登记」，不查「登记的版本和包内 plugin.json 是否一致」，列表里版本对不上时查不出来；现在多一项对比，不一致直接 ❌ 并列出两个版本
- 测试 82/82（新增 doctor-version：一致放行、不一致报错）

## 2.2.15 — 2026-12-07

- 体验：使用说明「常见报错」顶部加自检引导——不确定哪出问题就让 AI 跑一次 us doctor，看 ✅/❌ 即可定位（买家不用自己敲命令）
- 修复：安全边界那行反引号不配对（us watch；→ us watch；）
- 修复：包内混入 in/bus.mjs.backup-daemon（48KB，体积 131→147KB），构建清理规则从 *.bak/*.tmp 扩到 *.backup*/*.orig
- 测试 81/81

## 2.2.14 — 2026-12-07

- Docs: README gains a **Daemon mode (optional)** section covering `watch` / `autostart` / `stop`, and the trade-off between "no daemon by default" and "resident on request".
- Clarified the security boundaries: the old "no autostart / no child processes" wording now reads as **default** behaviour, so it no longer contradicts the daemon that was already implemented.
- CLI: `bus autostart [--off]` now appears in usage (the feature existed; it simply was not listed).
- Docs: every diagram and example uses an English path placeholder (`D:\your-project`).
- Docs: README, CHANGELOG and ROADMAP rewritten in English.

## 2.2.13 — 2026-12-06

- Improvement: `bus doctor` gained five key self-checks (event count and size, the 64 MB ceiling, the archive file, BRIEF freshness, whether the expert is actually registered in the marketplace) and supports `--json` for scripting.
- Fix: the build was packing the `docs/` diagrams into the package (130 KB → 1.6 MB); excluded.
- Tests 81/81 (new `doctor.test`).

## 2.2.12 — 2026-12-05 (second release that day)

- New `bus status --fast`: skips the session scan, 185 ms versus 307 ms full. Aimed at scripts, status bars and heartbeats.
- Tried and reverted: cutting the session-header read from 128 KB to 16 KB — no measurable cold-start gain, reverted to keep the code simple.
- Tests 80/80 (new `status-fast`).

## 2.2.11 — 2026-12-05

- UX: the setup guide gained a six-row "common errors" table (not initialised / expert not listed / sync script broken / reading stale records / claimed done verbally / Node version).
- Fix: double backslashes in Windows paths across the docs (`.agent-bus\\同步一次.cmd`).
- Tests 79/79.

## 2.2.10 — 2026-12-02

- Performance: `bus status` no longer parses the whole store — it counts lines and parses only the tail. Session cwd lookups now use a cross-process disk cache (`~/.agent-bus/cwd-cache.json`).
- Measured: status 1,131 ms → 288 ms (the first cold start still needs about a second to build the cache).
- `status` now labels its event breakdown as "within the last N" so partial counts are not mistaken for totals.
- New `countEvents` unit test (79 passing).

## 2.2.9 — 2026-12-01

- Fix: `bin/bus.mjs.bak` and `bus.mjs.bak2` had slipped into the package (+29 KB of dead weight). The build now strips `*.bak` / `*.tmp`; package size 158.1 → 129.2 KB.
- Fix: control characters (`\b`) and missing backticks in CHANGELOG, the setup guide and README, introduced by shell escaping.
- UX: the setup guide gained "what to say first"; on first use the skill now opens with "Connected — last time you got to X, next step is Y".

## 2.2.8 — 2026-11-30

- Global memory: one event store per workspace tree (writes land in the root space, BRIEF merges the root space), so any subdirectory continues the same task.
- New `bus link-root` one-off migration (idempotent, with backup); 65k+ historical events merged on the author's machine.
- Fix: when the store exceeded its limit, old events used to be deleted; they are now archived to `events.archive.ndjson`. Threshold raised from 20 MB to 64 MB.
- Tests 78/78.

## 2.2.7 — 2026-11-30

- Fix nested workspaces: running `brief` or reading `BRIEF.md` inside a sub-project now merges the parent (root space) events and labels the header "merged space". `--no-link` disables it.
- New `src/linked.mjs` (ancestor discovery) plus regression test `linked-brief.test.mjs` (76 passing).

## 2.2.6 — 2026-11-30

- Real bug fix: `installExpert` only wrote the cache and `experts.json`, missing the `plugins/marketplaces/my-experts/plugins/<id>` path and `marketplace.json` that WorkBuddy actually reads — so the expert installed but never appeared. Both layers are written now, with idempotent upserts.
- New regression test `marketplace-install.test.mjs` (75 passing).

## 2.2.5 — 2026-11-30

- Fix: the "sync once" `.cmd` generated by `init` hard-coded the runtime path at creation time, so it broke when the folder moved. It now falls back to `%USERPROFILE%` and prints a clear message.
- New test `sync-cmd.test.mjs` (74 passing).

## 2.2.4 — 2026-11-29

- Buyer package cleanup: removed `harden.mjs`, `verify-*.mjs` and the internal `hardened` tools; dropped the "pricing reference" section from the README.
- README switched from "resident daemon" to "how to stay in sync (without a daemon)".
- Pricing finalised at ¥15 one-off (internal listing docs only; not shipped in the package).

## 2.2.3 — 2026-11-29

- UX restored: `init` now generates `.agent-bus\同步一次.cmd` (double-click to sync and read the brief); step 0 of the skill runs `capture` first.
- Safe build retained: no host config writes, no daemon, no network, no autostart.

## 2.2.2 — 2026-11-29

- Safe build, round two: removed host-config writes from `repair.mjs` / `trust.mjs`; `connect` now prints the configuration for you to add manually.

## 2.2.1 — 2026-11-29

- Safe build: removed credential reads, network requests, autostart, background process spawning and external command execution.
- Avatars: the three agents redrawn as solid shapes, stray pixels removed from the triangle vertices.
- Naming: expert profession = 多agent共享记忆体 (Multi-Agent Shared Memory); expert nickname = 任务无缝接力 (Seamless Task Handoff).
