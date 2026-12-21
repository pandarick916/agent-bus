# WorkBuddy 专家搜索与 SEO 调研（2026-12-21）

> 对象：WorkBuddy 专家中心里「用户搜关键词 → 看到我的专家」这条链路。
> 依据：本机官方专家管理技能（`skill-expert-manager` v5.9.2）、官方推荐技能（`skill-recommend-experts`）、6 个 marketplace 清单的实际字段、2 个带 `keywords` 的官方专家。
> 没拿到的东西也写在最后（平台排序权重没有公开）。

## 一、结论先看

| 问题 | 结论 |
|---|---|
| 有「关键词」专用字段吗？ | **有**：`plugin.json` 的 `keywords`（字符串数组），官方字段规范表原文「搜索标签」。 |
| 官方专家用了吗？ | 官方专家清单 27 个，**只有 2 个**写了 `keywords`（`lighthouse-ops`、`remotion-video-generator`），且 5 个词全是英文。**大多数官方专家也没填。** |
| 字段值是中文还是英文？ | 官方规范没写语言；实际样本全是英文（`lighthouse`,`tencent-cloud`,...）。我们也应该用英文，中文词靠 `description`/`displayDescription`。 |
| 我们 2.2.29 填了吗？ | **没填**。上一轮只改了描述和指南，漏了这个唯一被官方承认的搜索字段。已补。 |
| 平台怎么排？ | **没有公开文档，无法验证权重**。下面是能确定的和推断的，分开标。 |

## 二、确定的事实（有依据）

### 1. `plugin.json` 有 `keywords: string[]` —— 官方承认的搜索字段

出处：`skill-expert-manager/references/plugin-json-spec.md`：

```
| `keywords` | string[] | 搜索标签 |
```

它是**可选基础字段**，在 `homepage`、`license` 之后。官方校验脚本 `validate_expert.py` **没有**检查它（也不拒绝它），所以填错不报错——更要自己管。

### 2. 实际用法：`plugin.json` 里写，marketplace 清单里不带

两个带 `keywords` 的专家（`lighthouse-ops`、`remotion-video-generator`）只在自己的 `plugin.json` 里写；官方专家市场的 `marketplace.json` 条目**不含 `keywords`**（27 个里 0 个带）。说明搜索读的是插件自己的元数据，不是 marketplace 清单条目。

### 3. 官方专家界的搜索字段分层（越多层覆盖越好）

| 字段 | 例子（`lighthouse-ops`） | 谁在展示 |
|---|---|---|
| `keywords[]` | `lighthouse`, `tencent-cloud`, `server-management`, `firewall`, `snapshot` | 搜索标签（唯一搜索专用字段） |
| `description` | "Tencent Lighthouse Expert: quickly create Lighthouse servers with instance queries, firewall configuration, snapshot backups..." | 详情页 |
| `displayDescription` | "Tencent Lighthouse Expert: helps you quickly create Lighthouse servers, supporting common cloud resource management features..." | 卡片/详情 |
| `tags[]` | `实例查询`, `防火墙管理`, `运维排障` | 标签区 |
| `profession` / `displayName` | `腾讯轻量云专家` | 标题 |

### 4. 平台的「专家推荐」有 AI 参与（推断，不是秘密）

`skill-recommend-experts` 的流程是：

1. 用户任务需要专家判断 → 调用 `search_plugins`，`type="expert"`，把**用户的请求原文**放进 `userIntent`，`keywords` 只在有用时加。
2. 用当前任务去匹配候选描述（"Match the current task against the ... candidate descriptions"）。
3. 用当前任务匹配到的 `id` 渲染推荐卡片。

→ 意味着除了关键词命中，**`description` / `displayDescription` 要能用用户的原话对上**（如"AI说做完了但没文件"）。纯堆词不如把真实痛点写进描述。

### 5. 专家中心的检索范围（推断）

`marketplace.json` 条目的 `description` 就是英文一句话说明（27 个官方专家全是英文）；中文搜索要能命中，中文描述必须写在 `plugin.json` 的 `displayDescription.zh` / `description` 里。**命中的是插件元数据，不是我的 `STORE-PAGE.md`**（那个文件不被打包、不进库里，只给人看）。

## 三、我们 2.2.29 之前的状态

- `plugin.json` 有：`description`(中文一句) / `displayDescription`(中英) / `tags`(3) / `quickPrompts`(3)。
- **没有 `keywords`**。
- 商品页文案里写的「用户会搜的词」表，平台读不到。

## 四、2.2.29 SEO 补丁（本次做）

给 `plugin.json` 加 `keywords`，10 个，英文（跟官方样本一致），覆盖：

| 用户搜索意图 | 关键词 |
|---|---|
| 共享记忆 | `shared-memory`, `cross-agent-memory`, `ai-memory` |
| 任务接力 | `task-handoff`, `ai-handoff` |
| 多 AI 协作 | `multi-agent`, `agent-collaboration` |
| 上下文 | `conversation-memory`, `context-handoff`, `resume-task` |

同时 `marketplace.json` 条目的 `description` 保持英文一句话（搜索用），中文靠 `displayDescription`。

### 怎么验证（可复现）

1. `node -e "const j=require('./expert/.codebuddy-plugin/plugin.json'); console.log(j.keywords)"` → 必须是数组、非空、无重复。
2. 测试新增断言：`keywords` 存在、是字符串数组、至少 5 个、无重复、全英文小写带连字符。
3. 装到本机后用 `bus doctor` 看版本一致；关键词进了 cache 与 marketplace 副本两处。

## 五、没法验证的部分（诚实说明）

- 平台搜索排序用什么权重、`keywords` 命中给多大加成——**无公开文档，我无法从本机证实**。
- 也没有线上搜索日志可查（用户搜了什么不会落本地）。
- 所以做的是「把能影响的字段都填对」，不是「保证被搜到」。

## 六、以后每次发版要做的（已写进 ROADMAP）

1. 检查 `plugin.json` 的 `keywords` 是否覆盖了最近说的痛点和同义词（每季度看一次词库，别天天改）。
2. 检查 `displayName` / `profession` / `displayDescription` 是否还是用户会搜的说法。
3. `tags` 3 个、`quickPrompts` 3 个、`displayDescription.zh` 40–50 字，三个硬约束别破。
4. 改完重打包、clean-room、安全扫描，再同步 GitHub + 本机。
