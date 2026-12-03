# 文档站作为对话知识源：产品设计与迁移改造方案

> 对象：SmartPi Code Documentation（Blume 2.2.4，`/mcp`） + cloudAgent
> 日期：2026-11-23
> 结论：**“把文档站作为对话的知识入口”可行；“把系统里的能力、知识、硬件参考库全量搬到文档站”不可行。** 正确做法是分层迁移：叙述型知识进文档站，结构化数据保留数据库，文档站做“知识平面”，cloudAgent 做“执行平面”。

---

## 0. 结论先行

### 0.1 问题一：作为对话的知识来源站，产品上怎么设计

不要把它设计成“另一个 Wiki”，而要设计成对话的**知识供给层**，同时满足四个动作：

| 动作 | 产品要求 | 对应能力 |
| --- | --- | --- |
| 可发现 | 用户和 Agent 都能用自然语言/筛选找到正确页面 | 搜索、导航、facet、`llms.txt`、MCP |
| 可取证 | 每个结论都能回到来源、版本和核验状态 | frontmatter、sources、reviewStatus、最后核对时间 |
| 可引用 | 回答里带可点击的来源，而不是“模型记忆” | 引用对象、SSE 事件、来源抽屉 |
| 可反馈 | 答错/过期/缺失能回到内容生产 | 点踩原因、缺口表、内容运营看板 |

产品设计的关键不是页面长什么样，而是建立一份**对话侧内容契约**：

1. 每个页面必须回答五个问题：**适用什么、结论是什么、依据是什么、边界是什么、下一步是什么**。
2. 每个回答必须能落到 `route + 版本 + 核验状态`；没有来源时明确说“平台资料未覆盖”，不允许编造。
3. 文档站只承载“说明、结论、来源、索引、边界”，不承载事务数据、账号数据、实时状态。
4. 一份内容只有一个“作者源”（Git 或数据库），另一方只能是生成镜像，禁止双写。

### 0.2 问题二：全量转换是否可行

**按字面“全量”不可行；按“统一知识入口”可行。**

- 叙述型知识（软件知识、Skill、平台指南、芯片文档、硬件设计说明）：**可以迁移**，而且应该迁。
- 能力目录（芯片/模组/云服务/产品模板）：**描述可以迁移，状态和参数不能**；建议“数据库为源，文档站生成镜像”。
- 硬件参考库（12 个整板 + 15 个参考块，TSX + 结构化元数据 + 向量 + 成功率）：**展示和索引可以迁移，检索/生成数据源不能**；当前 Blume MCP 不支持数值范围过滤、向量召回和运行时统计。
- 元件库、模型配置、用户/会话/任务/用量/审计：**不迁移**。

按页面量估算，当前约 20 页，迁移后可到 **70–90 页**；其中约 60%–70% 可直接文档化，30%–40% 需要“生成镜像”或保留结构化形态。真正不能进文档站的是**运行时数据**，不是知识本身。

### 0.3 必须先修的 P0 问题

当前文档站没有配置公开站点地址，导致 `llms.txt`、`/api/docs/pages.json` 和 MCP 返回的所有绝对链接都是：

```text
http://localhost:4322/...
```

这会让对话引用、Agent 深链、RSS 全部指向用户打不开的地址。上线前必须在文档站部署环境设置：

```bash
DOCS_SITE_URL=https://<正式域名>
```

并重新构建，然后用 `llms.txt`、`/api/docs/pages.json`、MCP `search_docs` 三处验收，确保不再出现 `localhost`。

> 当前域名尚未确定：页面内统一使用 `/route` 站内相对链接，不写死域名；等域名确定后再设置 `DOCS_SITE_URL` 并重建。这样域名变更不需要改内容。

### 0.4 本次已产出的迁移包

按“先迁移叙述型知识，再补示例产品”的范围，已经产出可直接并入文档站的迁移包：

```text
docs-site-migration/
├── docs/software/        # 7 篇知识 + 5 个 Skill + 首页
├── docs/platform/        # 7 篇平台指南 + 首页
├── docs/hardware/        # 4 篇硬件设计说明 + 首页
├── docs/examples/        # 5 个示例产品 + 索引
├── modules/              # software / platform / hardware 模块清单
├── sources/              # 12 个来源（含 SHA-256）
├── templates/knowledge.md
└── scripts/verify-migration.mjs
```

共 32 页。该包已并入 `code-documentation`，并通过 `blume validate --strict`、`blume build`（52 页）和 `node scripts/smoke.mjs`；中文检索、模块筛选和示例页渲染均已验证。芯片文档已在现有文档站，本次不重复迁移，只做交叉链接。能力目录、硬件参考库详情、元件库和运行时数据仍按“分层迁移”保留在数据库，见第 3 节。

迁移包说明：[docs-site-migration/README.md](docs-site-migration/README.md)；映射矩阵：[docs-site-migration/MIGRATION-MATRIX.md](docs-site-migration/MIGRATION-MATRIX.md)。

---

## 1. 现状与证据

### 1.1 文档站现状

实测（2026-11-23）：

| 项目 | 现状 |
| --- | --- |
| 框架 | Blume 2.2.4，`X-Powered-By: Blume` |
| 页面 | 20 页：`knowledge` 13、`doc` 6、`changelog` 1 |
| 模块 | ESP32、STM32；尚无软件、硬件参考、平台能力模块 |
| MCP 工具 | `search_docs`、`get_page`、`list_pages`、`get_navigation` |
| 检索 | 全文检索；`filters` 精确匹配、区分大小写；`search_docs` 最多返回 20 条 |
| facets | `module`、`chip`、`framework`、`sdkVersion`、`kind`、`provenance`、`reviewStatus` |
| 写入能力 | 无。内容来自 Git + 构建，运行中改 Markdown 需重启重建 |
| 鉴权 | 无应用层账号体系；只能在反向代理层做访问控制 |
| 时效字段 | 文件页面的 `lastModified` 为 `null`；只有 changelog 有日期 |
| 冷启动耗时 | `tools/list` 约 4.5s；`list_pages` 约 0.8s；`search_docs` 约 1.6s；`get_page` 约 2.2s |

已有的 Agent 友好能力做得不错：`llms.txt`、`llms-full.txt`、页面 `.md`、JSON API、MCP、Agent Skill 都有。这说明它已经是一个“可被 Agent 读取的文档库”，但还不是一个“对话知识源”——缺引用、缺结构化检索、缺反馈闭环、缺时效标识。

### 1.2 cloudAgent 现状

对话侧目前注册了 5 类工具（`src/mcp/index.ts`、`src/mcp/policy.ts`）：

| 工具 | 数据来源 | 说明 |
| --- | --- | --- |
| `list_chip_docs` / `search_chip_docs` / `read_chip_doc` | 文档站 MCP | 只读，ESP32/STM32 芯片资料 |
| `search_software_knowledge` | MySQL `software_knowledge` | 软件知识，默认 7 条种子 |
| `get_software_skill` | MySQL `software_skills` | 软件 Skill，默认 5 条种子 |
| `web_search` / `get_current_time` | 外部 | 通用工具 |

知识/能力/参考库的实际位置：

| 资产 | 存储 | 当前用途 |
| --- | --- | --- |
| 软件知识 | `software_knowledge` | 需求简报时拼接 `getSoftwareGuidance`，也供工具检索 |
| 软件 Skill | `software_skills` | 同上 |
| 能力目录 | `module_chips`、`cloud_services`、`product_templates` | 需求简报的 `capabilityContext`，推荐芯片/云服务/模板 |
| 硬件参考设计 | `hardware_reference_designs` | 仅硬件生成管线 `findHardwareReference`，对话不可见 |
| 参考块 | `hardware_reference_blocks` | 同上 |
| 元件库 | `component_library` | 生成时选型，动态缓存 |
| 芯片文档 | 文档站 | 对话工具可读 |
| 生成 Skill/Prompt | `src/hardware/skill/tscircuit.ts`、`src/hardware/prompt.ts` | 代码内提示词，运行时使用 |

关键缺口：

1. **对话没有引用 UI**：工具结果只回传文本，`ChatFrame` 没有 `citations` 字段，前端无法展示来源。
2. **能力目录只进简报，不进对话**：普通问答不知道平台“能做什么/不能做什么”。
3. **硬件参考库对对话完全不可见**：用户问“有没有类似参考设计”时，只能靠模型记忆。
4. **知识双轨**：软件知识在 MySQL，芯片知识在文档站，Agent 要调不同工具，引用标准不一致。
5. **没有反馈闭环**：点踩只落到通用 `feedback`，不能定位到具体文档页或知识缺口。

---

## 2. 产品设计（问题一）

### 2.1 定位

一句话：

> **文档站是对话的“可引用知识平面”：它不负责执行，但负责让每一个平台相关结论都有出处、有版本、有边界。**

三层价值：

| 层 | 价值 | 衡量 |
| --- | --- | --- |
| 可信答案 | 用户敢按回答去接线、选型、烧录 | 引用覆盖率、点踩率、返工率 |
| 可复用资产 | 参考设计、Skill、能力目录能被反复检索和复用 | 检索命中率、参考使用率 |
| 可运营供给 | 缺口能变成内容任务，内容能持续更新 | 缺口关闭时长、过期页面占比 |

### 2.2 用户与任务

| 角色 | 核心任务 | 成功标准 |
| --- | --- | --- |
| 硬件开发者/创客 | “这块板怎么接”“这个芯片能不能做”“有没有现成参考” | 拿到有出处的步骤/引脚/版本，能复现 |
| 软件开发者 | “这个平台支持什么”“这个方案有什么坑” | 拿到平台边界和验收清单 |
| 内部内容运营 | 新增/修订页面，处理反馈和缺口 | 发布一次通过校验，缺口按时关闭 |
| 对话 Agent | 在正确时机检索、读取、引用 | 不编造、少打扰、延迟可接受 |
| 平台管理员 | 知道哪些能力有资料、哪些没有 | 覆盖率看板、审计可追溯 |

### 2.3 设计原则

1. **先发现，再回答**：平台事实类问题先检索，不允许直接凭记忆回答。
2. **无来源，不作答**：至少给出一条 `route`；没有就明确说“未覆盖”，并记录缺口。
3. **版本和边界是一等公民**：每页必须写适用的芯片/框架/SDK/工具版本，以及“未验证什么”。
4. **一处维护，多处消费**：同一内容只允许一个作者源，其他形态是生成物。
5. **人类可读，Agent 可解析**：页面既要有导语和表格，也要有稳定 frontmatter 和 JSON sidecar。
6. **缺口驱动内容路线图**：用户问不到的内容，应该自动变成待办，而不是消失在对话里。

### 2.4 信息架构

建议把顶层从“芯片站”扩展为“平台知识站”，模块如下：

| 模块 | 路由前缀 | 内容 | 优先级 |
| --- | --- | --- | --- |
| 平台 | `/platform` | 平台能力、限制、模型/硬件/KiCad 使用说明、计费与配额 | P1 |
| 软件 | `/software` | 技术选型、安全、验收、部署、集成、软件 Skill | P1 |
| 硬件 | `/hardware` | 硬件设计流程、参考设计、参考块、元件选型、DRC/制造 | P2 |
| 芯片 | `/esp32`、`/stm32` | 现有芯片资料，继续扩展 | 已有 |
| KiCad | `/kicad` | 连接器、工程分析、修改/导出、限制 | P2 |
| 变更 | `/changelog` | 项目 Release 与知识库变更 | 已有 |

内容类型（`type`）建议从 3 类扩展到 7 类：

| type | 用途 | 典型页面 |
| --- | --- | --- |
| `doc` | 操作指南、接入说明 | `/platform/quickstart` |
| `knowledge` | 事实、结论、边界 | `/esp32/boards/third-party-esp32-s3` |
| `capability` | 平台能力与约束 | `/platform/capabilities/esp32-s3` |
| `reference` | 整板参考设计 | `/hardware/reference/esp32-weather-clock` |
| `block` | 可复用电路块 | `/hardware/blocks/ssd1306-i2c` |
| `skill` | 步骤 + 检查清单 | `/software/skills/acceptance-checklist` |
| `changelog` | 版本发布 | `/changelog/v0-1-0` |

Facet 建议控制在 8–10 个，避免筛选组合爆炸：

| facet | 取值示例 | 说明 |
| --- | --- | --- |
| `module` | `platform`、`software`、`hardware`、`esp32`、`stm32`、`kicad` | 一级模块 |
| `domain` | `software`、`hardware`、`chip`、`platform` | 跨模块检索 |
| `chip` | `esp32-s3`、`esp32-family`、`stm32f1` | 芯片/系列 |
| `framework` | `esp-idf`、`stm32cube`、`tscircuit`、`mixed` | 框架 |
| `sdkVersion` | `v5.5.4`、`v1.8.7`、`tscircuit-0.x`、`n/a` | 资料基线，不用于软件版本 |
| `kind` | `overview`、`guide`、`board`、`troubleshooting`、`reference-design`、`capability` | 页面形态 |
| `provenance` | `curated`、`local-note`、`official-excerpt`、`generated` | 证据来源 |
| `reviewStatus` | `needs-review`、`source-checked`、`runtime-verified`、`deprecated` | 核验等级 |
| `productFamily` | `sensor_node`、`display_device`、`motor_driver`、`power_board`、`ai_toy` | 硬件产品族 |
| `stability` | `stable`、`beta`、`internal` | 对外/对内可见性 |

注意：

- `sdkVersion` 不要拿来装“软件版本/平台版本”，否则会和芯片基线混在一起；软件侧用 `toolVersion` 或正文说明。
- `generated` 页面默认 `reviewStatus: needs-review`，不能因为“从数据库生成”就标成 `source-checked`。
- 现有 `esp32`/`stm32` 页面保持原 facet 值，新增 `domain` 做兼容扩展，避免旧链接和查询失效。

### 2.5 内容模型：每页回答五个问题

建议统一页面骨架：

```markdown
## 适用条件
- 芯片/板卡/框架/版本：
- 不适用于：

## 结论
- 可以直接采用的结论（3–7 条）

## 依据
- 官方文档/源码/实测记录，固定到提交或页码

## 边界与未验证
- 静态核对 ≠ 编译通过 ≠ 硬件实测
- 已知缺口：

## 下一步
- 相关页面、示例工程、排错入口
```

frontmatter 模板（叙述型）：

```yaml
---
title: "第三方 ESP32-S3 板接入记录"
description: "保留本地板卡记录的来源性质，区分 GPIO48、官方示例与芯片限制。"
type: knowledge
module: esp32
domain: chip
chip: esp32-s3
framework: esp-idf
sdkVersion: v5.5.4
kind: board
provenance: local-note
sources: [board-info, esp-idf]
reviewStatus: source-checked
owner: hardware-team
---
```

生成型（能力目录/参考库镜像）：

```yaml
---
title: "ESP32-S3 模组能力与约束"
description: "平台已配置的芯片能力、接口、约束与适用产品族。"
type: capability
module: platform
domain: platform
kind: capability
capabilityKey: "chip:esp32-s3"
provenance: generated
reviewStatus: needs-review
generatedFrom: "module_chips#19"
generatedAt: "2026-11-23T10:00:00+08:00"
---
```

证据等级要写清楚，避免过度承诺：

| 标记 | 含义 | 可以怎么说 |
| --- | --- | --- |
| `source-checked` | 已静态核对来源、路径、版本 | “资料已核对到固定提交” |
| `runtime-verified` | 实际编译/烧录/DRC/硬件测试通过 | “已在某板某版本验证” |
| `needs-review` | 只有草稿或生成内容 | “待核实，不要据此下定论” |
| `deprecated` | 已被新版本替代 | “仅用于历史版本排错” |

### 2.6 对话侧体验设计

#### 三种对话模式

| 模式 | 触发 | 检索策略 | 输出 |
| --- | --- | --- | --- |
| 查资料 | “ESP32-S3 的 GPIO48 怎么用” | 必须检索，读 1–3 页 | 结论 + 引用 + 边界 |
| 做方案 | “做个温湿度天气钟” | 检索知识 + 能力目录 + 参考库 | 简报 + 推荐 + 缺口 |
| 做任务 | 用户确认执行 | 检索约束，执行走执行器 | 任务卡 + 结果 + 引用 |

#### 检索流程

```text
用户问题
  ↓
查询改写：提取芯片/板卡/框架/版本/产品族
  ↓
facet 推断：module / chip / sdkVersion / kind / productFamily
  ↓
search_docs(top 8) → 按 reviewStatus、版本、权威性重排
  ↓
get_page(top 2–3) → 截断到 token 预算（建议 6k–8k tokens）
  ↓
生成答案 → 抽取 citations → SSE 推送 → 落库
  ↓
无命中：明确“未覆盖” → 记录 knowledge_gap → 给替代入口
```

实现上不要把“检索”完全交给模型自由决定。平台事实类问题应由服务端先做一次**强制检索**，再把结果作为上下文；模型仍可追加工具调用，但不能绕过引用要求。

#### 回答状态

前端/协议建议统一四种状态：

| 状态 | 触发 | UI |
| --- | --- | --- |
| `grounded` | ≥1 条引用，版本匹配 | 正常回答 + 来源 chips |
| `partial` | 有相关页面但版本/板卡不完全匹配 | 回答 + 黄色提示“资料基线不一致” |
| `unsupported` | 没有命中 | “平台资料暂未覆盖” + 建议问题 + “提交缺口” |
| `stale` | 页面超过 TTL 或标记 deprecated | 回答 + “资料可能过期，最后核对于 …” |

#### 引用体验

每条回答下方展示：

```text
来源：ESP32 常见问题排查 · 基线 v5.5.4 · 已静态核对   [查看原文]
```

点开是右侧抽屉，包含：

- 标题、route、最后更新时间
- 适用芯片/框架/版本
- `reviewStatus` 与“未验证什么”
- 来源 ID 列表（Git 提交/本地文件 SHA-256）
- “复制引用”“报告问题”

协议上新增 SSE 帧：

```json
{
  "citations": [
    {
      "id": "c1",
      "route": "/esp32/boards/third-party-esp32-s3",
      "title": "第三方 ESP32-S3 板接入记录",
      "sdkVersion": "v5.5.4",
      "reviewStatus": "source-checked",
      "sourceIds": ["board-info", "esp-idf"],
      "quote": "GPIO0、3、45、46 是启动配置脚……"
    }
  ]
}
```

#### 反馈闭环

点踩时让用户选原因（单选）：

- 内容错误/过时
- 没有回答我的问题
- 版本/板卡不匹配
- 答案太泛，缺少步骤

服务端落 `knowledge_feedback`，同时：

- `unsupported` 或“没有回答” → 写 `capability_gaps`（`source='doc_gap'`），带 query、命中页面、用户问题摘要。
- “内容错误/过时” → 生成 GitHub Issue 或内容任务，带 route 和引用片段。
- 每周运营看板：Top 缺口、Top 点踩页面、零命中查询。

#### 版本与时效

- 对话开始时可从产品/项目/芯片选择器拿到 `chip`、`board`、`sdkVersion`；没有就问一次，不要猜。
- 检索时把版本作为 filter；没有精确版本时先查 `mixed` 并在回答中标注。
- 页面上展示“最后核对时间”；超过 TTL（建议：芯片资料 90 天、平台能力 30 天、参考设计 180 天）标 `stale`。
- 版本冲突时给“你可能在看 v5.4，本文基线是 v5.5.4”的提示，而不是混用。

#### 延迟与降级

- MCP 客户端常驻、握手复用；首次冷启动 4–5s，对话内要预热或做健康检查。
- 单次检索超时 8s；超时后使用 10 分钟缓存或返回“资料服务暂不可用”，不允许编造。
- `search_docs` 与 `get_page` 并行/流水线化；页面正文截断到 20k 字符（现有实现）后再做摘要。
- 连续失败 3 次熔断 60s（现有 `ChipDocsGateway` 已有），保留。

### 2.7 作者与运营

| 环节 | 设计 |
| --- | --- |
| 写作 | Git PR；`templates/knowledge.md`；必填 frontmatter；一页一事 |
| 预览 | 每个 PR 生成预览站点；MCP 指向预览，Agent 可先验 |
| 审核 | 模块 owner 审核；`needs-review → source-checked` 必须附来源核对记录 |
| 发布 | 合并即构建；Release 记录项目版本，不把每次内容修改都发 Release |
| 归属 | 每个模块一个 owner；每页 `owner` 字段；季度盘点 |
| 退役 | `deprecated` + 保留历史路由；不直接删除被引用页面 |
| 运营 | 缺口看板、零命中查询、点踩 Top、过期页面清单 |

内容生产不要只“搬现有 7 条软件知识”。现有种子内容每条只有一段话，直接搬过去不会提升回答质量；应该借迁移做一次扩写：

- 每条知识扩成“结论 + 适用 + 反例 + 验收”；
- 每个 Skill 补“输入/步骤/检查清单/失败处理”；
- 每个能力页补“支持什么/不支持什么/约束/替代方案”。

### 2.8 治理、权限与合规

- **公开/内部分层**：文档站默认公开；内部能力、成本、客户信息用 `stability: internal`，部署在受控域名或代理鉴权后。
- **许可证**：官方摘录保留来源、版本、许可证；自有 TSX 标 MIT/内部许可；不复制厂商原理图。
- **敏感信息**：不写 API Key、手机号、客户项目名、未脱敏日志；示例用占位符。
- **引用边界**：`source-checked` 只代表静态核对，不能写成“已编译/已实测”；`runtime-verified` 必须有环境、命令、结果。
- **滥用与配额**：MCP 端点做 rate limit；对话工具审计保留；文档站代理层限制外网抓取频率。

### 2.9 指标与 MVP

| 指标 | 目标（MVP 后 4 周） |
| --- | --- |
| 平台事实类回答引用覆盖率 | ≥ 80% |
| 零命中率 | ≤ 10% |
| 点踩率 | ≤ 8% |
| 引用点击率 | ≥ 15% |
| 过期页面占比 | ≤ 5% |
| 检索 p95 | ≤ 2s（不含模型生成） |
| 缺口 30 天关闭率 | ≥ 50% |

MVP 范围：

- 模块：`software`、`platform`、`hardware`（先做目录和 8–10 个样板页）。
- 页面：现有 13 页芯片资料 + 12 页软件知识/Skill + 10 页平台能力/限制 + 8 页硬件参考样板。
- 功能：强制检索、引用 chips/抽屉、点踩原因、缺口表、管理后台“知识源”配置。
- 验收：30 条中文 golden query，recall@3 ≥ 0.9；引用可点开；无 localhost。

---

## 3. 可行性评估（问题二）

### 3.1 资产盘点

| # | 资产 | 现有位置 | 规模 | 性质 | 能否文档化 | 建议归属 |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | 芯片知识（ESP32/STM32） | 文档站 | 13 页 | 叙述 + 索引 | 已文档化 | 文档站 |
| 2 | 软件知识 | MySQL `software_knowledge` | 默认 7 条 + 运营新增 | 叙述 | 可以，且应迁 | 文档站（Git 源） |
| 3 | 软件 Skill | MySQL `software_skills` | 默认 5 条 | 步骤 + 清单 | 可以 | 文档站（Git 源）+ JSON |
| 4 | 能力目录-芯片/模组 | MySQL `module_chips` | 以库为准 | 结构化 + 描述 | 描述可以 | 数据库为源，文档生成镜像 |
| 5 | 能力目录-云服务 | MySQL `cloud_services` | 以库为准 | 结构化 + 描述 | 描述可以 | 数据库为源，文档生成镜像 |
| 6 | 产品模板 | MySQL `product_templates` | 默认 5 个 + 功能模板 | Prompt/规格/交付物 | 摘要可以，完整配置不建议 | 数据库为源，文档只发布摘要 |
| 7 | 硬件参考设计 | MySQL `hardware_reference_designs` | 12 个 | TSX + 结构化元数据 + 向量/统计 | 展示可以，检索不行 | 文档做目录/详情，DB 做检索 |
| 8 | 参考块 | MySQL `hardware_reference_blocks` | 15 个 | TSX 片段 + 元数据 | 展示可以 | 文档做目录/详情，DB 做检索 |
| 9 | 元件库 | MySQL `component_library` | 动态，持续增长 | 供应商缓存 | 不建议 | 数据库/供应商接口 |
| 10 | 生成 Skill/Prompt | 代码 `src/hardware/skill`、`prompt.ts` | 代码 | 可执行配置 | 只做说明 | 代码仓库 |
| 11 | KiCad/连接器能力 | 代码 + `docs/` | 多页 | 操作指南 + 接口 | 可以 | 文档站 |
| 12 | 平台操作手册 | `readme.md`、`docs/` | 约 10 个主题 | 叙述 | 可以 | 文档站 |
| 13 | 用户/会话/任务/用量/审计 | MySQL | 持续增长 | 事务/隐私 | 不可以 | 数据库，不出站 |
| 14 | 发布记录 | GitHub Releases | 少量 | 版本说明 | 可以 | 文档站 changelog |

### 3.2 四类处置

| 类别 | 判定标准 | 资产 | 做法 |
| --- | --- | --- | --- |
| A 直接迁移 | 叙述型、稳定、可审核 | 软件知识、软件 Skill、平台手册、KiCad 指南、芯片文档扩展 | Git 写 Markdown，文档站原生承载 |
| B 生成镜像 | 结构化、需要运营后台维护，但描述可公开 | 能力目录、产品模板摘要、硬件参考目录 | 数据库为作者源，脚本生成页面 + JSON；页面标 `generated` |
| C 仅索引/链接 | 代码/配置/动态数据，不适合复制 | 生成 Prompt、模型配置、元件库、运行时接口 | 文档只解释“是什么/怎么用/限制”，正文链接到后台或 API |
| D 不迁移 | 事务、隐私、实时状态 | 用户、会话、任务、Job、用量、审计、密钥 | 留在数据库；最多在文档里给脱敏截图/字段说明 |

### 3.3 为什么“全量”不可行

1. **检索模型不匹配**：Blume MCP 的 filters 是字符串精确匹配，不支持 `layers <= 2`、`width <= 100`、按成功率排序、向量召回；硬件参考库的 `findHardwareReference` 依赖这些能力（`src/hardware/reference.ts`）。
2. **运行时状态无法静态化**：`enabled`、`priority`、`verified`、`embedding_json`、`success_stats_json` 会随运营和生成结果变化；文档站是构建产物，不能承载实时状态。
3. **没有写路径**：文档站没有管理 API，内容只能走 Git + 构建；而能力目录/参考库现在由管理后台维护。
4. **时效性不够**：元件库、供应商料号、成功率每天变化；文档站要重启重建，且构建依赖 GitHub Releases API。
5. **权限与合规**：文档站默认公开，没有应用层账号；用户/项目/成本数据不能上去。
6. **内容体积与 token 成本**：参考设计 TSX 上限 14k 字符、页面 20k 字符；把 27 个参考全部塞进对话上下文不现实，必须结构化筛选后再读。
7. **双源漂移**：如果同一份知识既在 MySQL 又在 Markdown 手改，很快会出现“后台改了、文档没改”或反之。

### 3.4 可行边界

把“全量转换”拆成两个命题：

| 命题 | 结论 |
| --- | --- |
| 所有**知识**都能通过文档站被检索、引用、深链 | **可行**（叙述型原生 + 结构化生成镜像 + 运行时深链） |
| 所有**数据和执行能力**都搬到文档站，文档站成为唯一数据源 | **不可行**，也不应做 |

因此建议的目标不是“文档站替代数据库”，而是：

> **文档站成为唯一的知识入口；数据库继续做运行时事实源；两者通过生成/深链连接。**

### 3.5 目标架构

```text
                     ┌──────────────────────────────────────────┐
                     │ 文档站（知识平面）                        │
                     │ Blume: HTML / .md / JSON / llms.txt / MCP │
                     └───────────────▲──────────────────────────┘
                                     │ build
        ┌────────────────────────────┴───────────────────────────┐
        │ 作者源                                                  │
        │  ├─ Git: software/**、platform/**、hardware/** 叙述内容 │
        │  └─ MySQL: capability / reference / component 结构化数据│
        │        └─ 发布任务生成 Markdown + JSON sidecar           │
        └────────────────────────────▲───────────────────────────┘
                                     │ export
┌────────────────────────────────────┴───────────────────────────┐
│ cloudAgent（执行平面）                                          │
│  Chat → Docs Gateway → MCP(search/get) → citations → 前端       │
│  Brief → capability snapshot（DB） + docs 页面                  │
│  Hardware → DB reference library（检索/评分/统计）              │
│  DB: users / conversations / tasks / jobs / usage / audits      │
└────────────────────────────────────────────────────────────────┘
```

所有权建议：

| 内容 | 作者源 | 运行时读模型 | 说明 |
| --- | --- | --- | --- |
| 软件知识/Skill | Git（文档站仓库） | 文档站 MCP | 编辑走 PR；后台只读/跳转 |
| 能力目录 | MySQL（管理后台） | 文档站生成页 + `GET /api/capabilities` | 后台发布触发重建/生成 PR |
| 硬件参考设计/块 | 短期 MySQL；中期可迁 Git | MySQL（检索/生成）+ 文档站详情页 | 先做镜像，不急着迁源 |
| 元件库 | 供应商接口 + MySQL | 无 | 文档只做选型指南 |
| Prompt/Skill 代码 | 代码仓库 | 代码 | 文档只做版本说明 |
| 用户/会话/任务 | MySQL | 无 | 不进文档站 |

---

## 4. 修改方案

> **范围调整（2026-11-23）**：本轮先做“叙述型知识 + 示例产品”，即软件知识/Skill、平台指南、硬件设计说明、5 个示例产品；能力目录镜像与硬件参考库详情页暂缓。迁移包见 `docs-site-migration/`。

### 4.1 P0：修引用链路（约 3–5 天）

目标：让文档站返回的链接可用，让对话能显示来源。

**文档站**

1. 部署环境设置 `DOCS_SITE_URL=https://<正式域名>`，重建容器。
2. 验收：
   - `curl -s https://<域名>/llms.txt | grep localhost` 无输出；
   - `/api/docs/pages.json` 的 `url` 全是正式域名；
   - MCP `search_docs` 返回的 `url` 是正式域名；
   - `/changelog/rss.xml` 链接正确。
3. CI 增加检查：构建产物中禁止出现 `http://localhost:4322`（除非显式本地模式）。

**cloudAgent**

1. `.env.example` 增加 `DOCS_SITE_URL`，保留 `SMARTPI_DOCS_MCP_URL` 兼容。
2. `src/mcp/chipDocs.ts` 的 `read_chip_doc` 结果保留 frontmatter，不要只回正文；为引用提取 `route/title/sdkVersion/reviewStatus/sourceIds`。
3. `src/server/routes/chat.ts` 在工具调用后收集引用，SSE 增加 `citations` 帧。
4. 前端 `ChatFrame` 增加 `citations`，`ChatMessageItem` 增加 `citations` 字段，先做只读 chips（抽屉可下一阶段）。

验收：

- 问一个 ESP32 问题，回答下出现至少 1 个来源；
- 点击来源能打开正式域名页面；
- `npm run docs:smoke` 通过；
- `npm run typecheck` 通过。

### 4.2 P1：软件知识与 Skill 迁移（2–3 周）

**文档站**

新增 `software` 模块：

```text
modules/software.json
sources/software.json
docs/software/index.md
docs/software/knowledge/software-stack.md
docs/software/knowledge/auth-security.md
docs/software/knowledge/acceptance-testing.md
docs/software/knowledge/deployment-observability.md
docs/software/knowledge/third-party-integration.md
docs/software/knowledge/data-privacy.md
docs/software/knowledge/embedded-software-clarification.md
docs/software/skills/software-project-scaffold.md
docs/software/skills/api-design-review.md
docs/software/skills/acceptance-checklist.md
docs/software/skills/code-review.md
docs/software/skills/embedded-firmware-development.md
```

每页补：

- 适用场景与不适用场景；
- 可执行步骤/检查清单；
- 常见反例；
- 相关能力目录/芯片页链接；
- 来源与核验状态。

**cloudAgent**

1. 新增 `src/mcp/docsKnowledge.ts`（由 `chipDocs.ts` 泛化），工具名改为：
   - `list_knowledge`
   - `search_knowledge`
   - `read_knowledge`
   - 保留旧名作为别名一个版本，审计里记录 `tool_alias`。
2. `src/mcp/index.ts` 用文档工具替换 `search_software_knowledge` / `get_software_skill`；保留数据库函数作为 `DOCS_SOURCE_MODE=db` 的回退。
3. `src/mcp/policy.ts` 注册新工具。
4. `src/db/softwareKnowledge.ts` 标记为 legacy；管理后台 `KnowledgeToolsView.vue` 的“新增/编辑/删除”改为只读 + “去文档站编辑”链接。
5. 新增 `docs_route` 字段到 `software_knowledge`、`software_skills`，迁移脚本回填。
6. 需求简报的 `getSoftwareGuidance` 改为读文档站（或读缓存快照），保留本地兜底。

验收：

- 文档站 `module=software` 可检索到 12 页；
- 对话问“验收清单怎么做”能引用 `/software/skills/acceptance-checklist`；
- 后台不能再改已迁移内容（避免双源）；
- 关闭文档站时，对话明确提示不可用，不静默改用旧库。

### 4.3 P2：能力目录生成镜像（3–4 周）

**数据与生成**

新增 `docs_publications` 表：

```sql
CREATE TABLE docs_publications (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  entity_type VARCHAR(32) NOT NULL,      -- module_chip / cloud_service / product_template
  entity_id INT NOT NULL,
  route VARCHAR(300) NOT NULL,
  content_hash CHAR(64) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'published',
  published_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_docs_publication (entity_type, entity_id, route)
);
```

生成脚本 `scripts/publish-capabilities.ts`：

```text
读 module_chips / cloud_services / product_templates
  → 生成 docs/platform/capabilities/<type>-<slug>.md
  → 生成 docs/platform/capabilities/<type>-<slug>.json（机器可读 sidecar）
  → 计算 content_hash，写 docs_publications
  → 触发文档站重建（webhook 或 PR）
```

页面内容：

```markdown
## 平台是否支持
- 类型：芯片/模组/云服务/模板
- 当前状态：启用/停用
- 适用产品族：

## 能力
- 接口/协议/外设：

## 约束
- 电压/功耗/尺寸/层数/环境：

## 替代方案
- 未覆盖时用什么：

## 来源
- 后台配置项、数据手册、移植记录
```

**cloudAgent**

1. 需求简报的 `capabilityContext` 继续读 DB（实时），同时把每项的 `docs_route` 附上；模型推荐时能引用页面。
2. `validateBriefRecommendations` 的 AI 补充项写缺口时带 `docs_route`（如果有）。
3. 新增 `GET /api/capabilities` 返回当前启用项 + `docsRoute`，供前端/文档站/Agent 共用。
4. 管理后台增加“发布到文档站”按钮：保存后入队生成，显示 `published_at` 和 `content_hash`。
5. 文档站页面标 `provenance: generated`、`reviewStatus: needs-review`，审核后才升级。

验收：

- 新增一个模组，后台发布后文档站出现页面，`search_docs` 能命中；
- 停用后页面显示“已停用”，但历史引用仍可打开；
- 页面与 DB 的 `name/description/capabilities/constraints` 一致（hash 校验）；
- 生成页面不冒充 `source-checked`。

### 4.4 P3：硬件参考库目录（3–4 周）

**原则**：参考库继续以 MySQL 为运行时源；文档站做“可浏览、可引用、可下载”的目录，不做检索源。

每个参考设计生成：

```text
docs/hardware/reference/<slug>.md
docs/hardware/reference/<slug>.json
docs/hardware/reference/<slug>.tsx       # 可选，作为静态 artifact
docs/hardware/blocks/<slug>.md
docs/hardware/blocks/<slug>.json
```

页面内容：

- 产品族、接口、电源、板框、层数；
- 必需网络/器件；
- BOM 表（MPN、封装、数量、供应商）；
- DRC 结果（error/warning、执行环境）；
- 参考 TSX（折叠代码块 + 下载）；
- 来源、许可证、归属；
- “在平台中使用”深链（`/hardware?reference=<id>`）。

sidecar JSON 示例：

```json
{
  "id": 25,
  "slug": "esp32-weather-clock",
  "productFamily": "display_device",
  "interfaces": ["i2c", "gpio"],
  "power": { "input": "usb_5v", "rails": ["3v3"] },
  "board": { "widthMm": 90, "heightMm": 60, "layers": 2 },
  "requiredNets": ["V5", "V3_3", "GND", "SDA", "SCL"],
  "requiredComponents": ["U1", "U2", "R1", "R2"],
  "hardwareRefId": 25,
  "docsRoute": "/hardware/reference/esp32-weather-clock",
  "reviewStatus": "source-checked",
  "provenance": "local-note"
}
```

**cloudAgent**

1. `hardware_reference_designs` / `hardware_reference_blocks` 增加 `docs_route`、`docs_hash`、`docs_published_at`。
2. 生成页发布后，对话工具新增 `get_reference`（读 DB + 返回 docsRoute），让用户能问“有没有类似参考”。
3. 生成管线不变：仍用 `findHardwareReference` 的硬过滤/打分/向量；文档页只做展示和引用。
4. 如果未来要“文档站直接驱动检索”，需要给 MCP 增加数值过滤/排序/向量能力，不建议在 Blume 里硬做。

验收：

- 12 个设计 + 15 个块都有页面；
- 页面 TSX 与 DB `tsx` 的 hash 一致；
- 对话能回答“有没有天气钟参考”并引用页面；
- 生成管线回归测试通过（参考检索结果不变）。

### 4.5 P4：可选增强（2–3 周）

- 元件选型指南（不迁元件库，只做“怎么选/怎么验”的页面）。
- 文档版本化（Blume `versions`）：芯片 SDK 大版本归档；先完成 `AGENTS.md` 第 8 节适配。
- 混合检索：如果中文 recall 不达标，在 cloudAgent 侧对页面摘要做 embedding 重排，不改变文档站。
- 反馈分析：点踩/零命中/引用点击看板，自动生成内容任务。
- 私有知识：代理层鉴权 + `stability: internal` 页面。

### 4.6 文档站具体改动清单

| 文件/目录 | 改动 |
| --- | --- |
| `.env` / `compose` | `DOCS_SITE_URL` 必填；验收脚本检查 |
| `modules/software.json`、`hardware.json`、`platform.json`、`kicad.json` | 新模块与侧栏 |
| `sources/software.json`、`hardware.json`、`platform.json` | 来源 ID、仓库、提交、路径、SHA-256 |
| `docs/software/**`、`docs/platform/**`、`docs/hardware/**` | 新页面 |
| `templates/knowledge.md` | 新 frontmatter 字段与“五问”骨架 |
| `blume.config.*` | `contentTypes`、facets、导航、站点 URL、搜索配置 |
| `scripts/publish-*.mjs` | 从 cloudAgent DB 导出 Markdown/JSON；生成 hash |
| `scripts/check-docs.mjs` | 必填字段、路由唯一、来源存在、禁止 localhost、过期检查 |
| `.github/workflows` | `check`、`check:sources`、`build`、`test:smoke`、link check |
| `docs/agent-access.md` | 更新工具说明、引用约定、版本/facet 示例 |
| `docs/contributing.md` | 新模块流程、生成页规则、审核等级 |

### 4.7 cloudAgent 具体改动清单

| 文件/模块 | 改动 |
| --- | --- |
| `.env.example` | `DOCS_MCP_URL`、`DOCS_SITE_URL`、`DOCS_PUBLIC_BASE_URL`、`DOCS_SOURCE_MODE`、`DOCS_CACHE_TTL_MS`、`DOCS_MAX_PAGES`、`DOCS_TIMEOUT_MS` |
| `src/mcp/chipDocs.ts` → `src/mcp/docsKnowledge.ts` | 泛化工具、缓存、引用抽取、错误分类 |
| `src/mcp/index.ts` | 注册新工具；旧工具别名；按 `DOCS_SOURCE_MODE` 切换 |
| `src/mcp/policy.ts` | 新工具权限与审计字段 |
| `src/server/services/chatService.ts` | 强制检索、引用收集、token 预算、工具循环上限 |
| `src/server/routes/chat.ts` | `citations` SSE、落库、缺口记录 |
| `src/server/services/capabilityCatalog.ts` | 输出 `docsRoute`；生成缺口时带页面 |
| `src/hardware/reference.ts` | 返回 `docsRoute`；不改变检索算法 |
| `src/db/softwareKnowledge.ts` | legacy 标记；导出/迁移脚本 |
| `src/db/*` 新表/字段 | `docs_publications`、`message_citations`、`knowledge_feedback`、`docs_route` |
| `src/server/routes/knowledge.ts`（新增） | `GET /api/knowledge/search`、`GET /api/knowledge/page`、`POST /api/knowledge/feedback`、`GET /api/knowledge/health` |
| `frontend/src/types.ts` | `Citation`、`ChatFrame.citations`、`ChatMessageItem.citations` |
| `frontend/src/stores/chat.ts` | 处理 `citations` 帧、历史消息回填 |
| `frontend/src/views/ChatView.vue` | 引用 chips、来源抽屉、反馈入口 |
| `frontend/src/views/admin/KnowledgeToolsView.vue` | 只读 + 发布状态 + 文档站链接 |
| `frontend/src/views/admin/KnowledgeSourceView.vue`（新增） | MCP URL、站点 URL、开关、缓存、健康检查 |
| `tests/docs-knowledge.test.ts`（新增） | 契约测试、超时/熔断、引用解析 |

### 4.8 数据迁移与映射

| 源 | 目标 | 规则 |
| --- | --- | --- |
| `software_knowledge.slug` | `/software/knowledge/<slug>` | 保留 slug；冲突加后缀；旧 URL 301 |
| `software_skills.slug` | `/software/skills/<slug>` | steps/checklist 转有序列表/清单；同时输出 JSON |
| `module_chips.id` | `/platform/capabilities/<type>-<slug>` | `type: chip/module`；slug 由 name 生成；保留 `id` 映射 |
| `cloud_services.code` | `/platform/cloud/<code>` | code 作为稳定 ID |
| `product_templates.id` | `/platform/templates/<slug>` | 只发布摘要/交付物，不发布完整 prompt |
| `hardware_reference_designs.id` | `/hardware/reference/<slug>` | 保留 `hardwareRefId`；TSX 单独 artifact |
| `hardware_reference_blocks.id` | `/hardware/blocks/<slug>` | 保留 `blockId`；关联主参考 |
| `version_updates` | `/changelog/...` | 与 GitHub Releases 统一；不要双写 |

转换规则：

1. **不丢来源**：每条迁移内容必须能追溯到原表 `id` + 更新时间 + 作者（如果有）。
2. **不伪造核验**：迁移默认 `reviewStatus: needs-review`；只有人工核对后才改 `source-checked`。
3. **不复制密钥/PII**：导出脚本白名单字段，禁止 `SELECT *` 直接渲染。
4. **ID 稳定**：frontmatter 写入 `legacyId`（如 `software_knowledge:12`），便于回链和回滚。
5. **幂等**：生成脚本以 `content_hash` 判断是否变更；未变不产生 diff。
6. **可回滚**：保留 `docs_publications` 与旧表；功能开关可切回 DB。

### 4.9 接口契约

建议对话侧统一为 4 个工具（底层仍调 Blume MCP），避免工具数量膨胀：

```text
list_knowledge(contentTypes?, filters?, limit?)
search_knowledge(query, contentTypes?, filters?, limit?)
read_knowledge(route)
get_navigation()
```

结构化资产用单独工具，避免把 DB 数据硬塞进文档 MCP：

```text
get_capability(key)        -> 文档页 + 当前 DB 快照（enabled/priority/constraints）
get_reference(idOrSlug)    -> 文档页 + TSX artifact + 元数据（不返回成功率给用户）
```

返回对象建议：

```ts
interface KnowledgePage {
  route: string;
  title: string;
  contentType: "doc" | "knowledge" | "capability" | "reference" | "block" | "skill" | "changelog";
  facets: Record<string, string>;
  lastModified: string | null;
  reviewStatus: "needs-review" | "source-checked" | "runtime-verified" | "deprecated";
  sourceIds: string[];
  excerpt: string;
  content?: string;      // read_knowledge 才返回
  url: string;           // 必须是公开地址
  citations: Citation[];
}
```

错误与降级：

| 情况 | 行为 |
| --- | --- |
| MCP 超时 | 用缓存；无缓存则“资料服务暂不可用”，不编造 |
| 连续失败 3 次 | 熔断 60s，返回可读提示 |
| 无命中 | `unsupported` + 建议关键词 + 记录缺口 |
| 版本不匹配 | `partial` + 明确提示基线差异 |
| 页面过大 | 截断 + 摘要；保留 route 供深链 |
| 页面已废弃 | `stale/deprecated` + 指向替代页 |

### 4.10 测试与验收

**文档站**

```bash
npm run check          # 内容、链接、frontmatter、来源
npm test
npm run build
DOCS_BASE_URL=https://<域名> npm run test:smoke
```

新增检查：

- 禁止 `localhost` 绝对链接；
- `type` 与必填 facet 匹配；
- `sources` 引用的 ID 存在；
- 生成页 `provenance: generated` 不得是 `source-checked`；
- TSX 代码块能通过静态语法/白名单校验；
- 过期页面清单（按正文/来源页记录的最后核对时间或来源 `ref` 时间判断 TTL）。

**cloudAgent**

```bash
npm run typecheck
npm run docs:smoke
npm test
```

新增：

- MCP 契约测试：工具名、参数 schema、`filters` 精确匹配、`get_page` frontmatter。
- 30 条中文 golden query：`query -> expectedRoute`，recall@3 ≥ 0.9。
- 引用 e2e：回答含 citations，route 可 200，正文包含 quote。
- 熔断/超时：模拟 500/超时，确认不阻塞对话。
- 生成回归：硬件参考检索结果与改造前一致（同一 spec 同一参考）。

**验收清单（P0/P1）**

- [ ] `llms.txt`、`pages.json`、MCP 结果无 `localhost`
- [ ] 软件知识 12 页可在文档站与 MCP 检索
- [ ] 对话回答带来源 chips，点击可打开
- [ ] 无命中时明确说“未覆盖”，并写入缺口
- [ ] 管理后台不能再编辑已迁移内容
- [ ] `docs:smoke`、`typecheck`、`test` 通过
- [ ] 关闭文档站时降级可读，不编造

### 4.11 发布与回滚

- 功能开关：`DOCS_SOURCE_MODE=docs|db|hybrid`，默认 `hybrid`（先 docs，失败回 db）。
- 灰度：先内部账号/管理员，再全量。
- 回滚：切 `db` 模式即可恢复旧工具；文档站页面保留，不影响执行。
- 数据：迁移脚本只读源表；新表可 drop；`docs_route` 可空。
- 监控：MCP 成功率、p95、熔断次数、零命中率、引用点击率。

---

## 5. 里程碑与工作量

| 阶段 | 周期 | 交付 | 出口标准 |
| --- | --- | --- | --- |
| P0 引用链路 | 3–5 天 | 站点 URL 修复、citations 帧、前端 chips | 引用可点开，无 localhost |
| P1 软件+平台叙述内容 | 2–3 周 | 7 篇知识 + 5 个 Skill + 7 篇平台指南；工具切换、后台只读 | 检索命中，回答有引用 |
| P2 硬件说明+示例产品 | 2–3 周 | 4 篇硬件设计说明 + 5 个示例产品；参考库交叉链接 | 页面可浏览，示例可复现 |
| P3 能力目录镜像（暂缓） | 3–4 周 | 生成脚本、15–25 页、发布按钮 | DB 与页面 hash 一致 |
| P4 硬件参考库详情（暂缓） | 3–4 周 | 27 页 + TSX artifact + sidecar | 页面可浏览，生成回归通过 |
| P5 增强（可选） | 2–3 周 | 版本化/混合检索/反馈看板 | 指标达标 |

> P1/P2 的页面已经在 `docs-site-migration/docs/` 产出，共 32 页；P3/P4 保留为后续结构化镜像。

建议配置：1 名全栈（cloudAgent + 脚本）、1 名前端/内容工程、1 名兼职内容审核；总计约 8–11 周。内容扩写工作量单独估算，不要低估。

---

## 6. 风险与对策

| 风险 | 影响 | 对策 |
| --- | --- | --- |
| 双源漂移 | 后台与文档不一致 | 一资产一作者源；生成脚本 hash 校验；后台只读 |
| 文档站构建依赖 GitHub API | 构建失败/旧缓存 | 缓存、重试、changlog 解耦；健康检查 |
| 中文检索召回不足 | 答非所问 | 30–50 条 golden set；关键词/别名；必要时 embedding 重排 |
| 引用造假/过度承诺 | 用户按错误信息操作 | 强制 citation；`source-checked` 与 `runtime-verified` 分离 |
| Token/延迟 | 对话变慢/贵 | top-k 限制、页面截断、缓存、并行 |
| 生成页质量低 | 文档站变垃圾场 | `generated` + `needs-review`；人工审核后才索引推荐 |
| 权限/隐私 | 数据泄露 | 公开/内部页面分离；代理鉴权；导出白名单 |
| MCP 能力受限 | 结构化检索做不了 | 保持 DB 检索；文档站只做展示/引用 |
| 迁移丢来源 | 无法追溯 | 保留 legacyId、原表快照、来源 ID |

---

## 7. 附录

### A. 页面 frontmatter 模板

叙述型：

```yaml
---
title: ""
description: ""
type: knowledge
module: ""
domain: ""
chip: ""
framework: ""
sdkVersion: ""
kind: guide
provenance: curated
sources: []
reviewStatus: needs-review
owner: ""
stability: stable
---
```

能力型：

```yaml
---
title: ""
description: ""
type: capability
module: platform
domain: platform
kind: capability
capabilityKey: ""
provenance: generated
reviewStatus: needs-review
generatedFrom: ""
generatedAt: ""
---
```

参考型：

```yaml
---
title: ""
description: ""
type: reference
module: hardware
domain: hardware
kind: reference-design
productFamily: ""
chip: ""
framework: tscircuit
sdkVersion: "tscircuit-0.x"
provenance: local-note
sources: []
reviewStatus: source-checked
hardwareRefId: 0
---
```

### B. 对话引用对象

```ts
export interface Citation {
  id: string;
  route: string;
  title: string;
  sdkVersion: string | null;
  reviewStatus: "needs-review" | "source-checked" | "runtime-verified" | "deprecated";
  sourceIds: string[];
  quote?: string;
  url: string;
}
```

### C. 需要确认的 5 个决策

1. 文档站最终域名是什么？（决定 `DOCS_SITE_URL` 和引用链接）
2. 文档站是公开还是仅内网/登录可见？（决定 `stability` 与代理鉴权）
3. 软件知识/Skill 的作者是工程师还是运营？（决定 Git PR 还是后台编辑）
4. 硬件参考库是否允许把 TSX 和元数据迁到 Git 作为作者源？（决定 P3 是“镜像”还是“迁源”）
5. 是否需要按客户/租户隔离知识？（决定是否要做私有集合与权限模型）

---

## 8. 一句话总结

**文档站适合做“知识入口”，不适合做“运行时数据库”。** 先把软件知识/Skill 和引用链路做通，再把能力目录和硬件参考库做成“数据库为源、文档站为镜像”的目录；芯片资料继续扩。这样既能拿到统一知识入口的产品价值，又不会把执行系统绑死在静态站点上。
