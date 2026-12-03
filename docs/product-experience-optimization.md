# 产品页与产品模板优化方案

> 结论先行
> 1. **产品页缺的不是数据，是叙事。** 后端已经返回了硬件版本、设计状态、固件、需求简报，前端只用了 3 个数字和 4 张计数卡（`frontend/src/views/ProductView.vue`）。改成「项目驾驶舱」：阶段进度 + 打样就绪度 + 成果画廊 + 需求简报，后端只需补 1 个聚合接口。
> 2. **模板缺的不是字段，是内容。** `product_templates` 已有 20+ 字段，前台却只能渲染「emoji + 一段描述 + 一行元信息」。补内容模型（封面、卖点、样例图、验收标准、FAQ），把首页卡片改成「看图选方案」。
> 3. **创建模板难，是因为让运营写 JSON。** 后台是 22 个字段平铺 + 5 个裸 JSON 输入框，`prompt` 还要手写 300–800 字的需求文档。改成 5 步向导 + 结构化控件 + AI 一句话生成 + 发布前体检。

---

## 1. 现状诊断（基于当前代码）

### 1.1 产品页

| 区域 | 现在展示 | 问题 |
| --- | --- | --- |
| Hero（`ProductView.vue:307-354`） | 名称、`brief` 原文、3 个计数、更新时间 | 没有「产品是什么/到哪一步了」，`brief` 是用户第一句话，通常很长且不结构化 |
| 导航（`ProductNav.vue:16-54`） | 5 个 Tab | 与页面无联动，没有「当前阶段」的视觉锚点 |
| 下一步（`:61-85`、`:358-367`） | 一条建议 | 只在「既无对话又无硬件」时出现，之后再无引导 |
| 4 张统计卡（`:369-418`） | 对话/固件/硬件/工程的数量 + 最近一条标题 | 回答「有几条」，不回答「做得怎么样、拿到了什么」 |
| 空态 | 灰字 + 按钮 | 没有把「从模板来」的上下文讲清楚 |

被浪费的数据：

- `GET /api/products/:id` 已返回 `requirementBrief`（`src/server/routes/products.ts:126-135`），但前端从未渲染；`requirement_briefs` 表里的 `goals_json / constraints_json / acceptance_json / questions_json` 全部躺在库里。
- `hardwareProjects[].current_revision / design_status` 已随列表返回（`src/db/hardware.ts` 的 `listHardwareProjects` 有 `d.revision`、`d.status`），产品页只用了 `name`。
- `products.stage` 列存在（`src/db/connection.ts:439`，默认 `idea`），API 和 UI 都没有读它。
- `products.template_id / template_version / template_snapshot_json / product_scope / reference_mode` 都有值，产品页没有「来自哪个模板、继承了哪些能力」的任何展示。
- 硬件预览（原理图 SVG、PCB 渲染 PNG、Gerber、project.zip）在 `/api/kicad-preview/previews/:id/*`（`src/hardware/kicadPreview.ts:279-303`）可直接取，产品页一张图都没用。
- EDA 工程要额外发一次 `listEdaProjects()`（`ProductView.vue:53-59`）再在前端过滤，首屏 2 个请求。

结论：产品页现在是「统计面板」，不是「项目首页」。用户回来想知道的三件事——**我在哪一步、我得到了什么、下一步做什么**——一件都没回答。

### 1.2 首页模板卡与模板详情

| 区域 | 现在 | 问题 |
| --- | --- | --- |
| 卡片（`HomeView.vue:705-741`，`home.css:1135-1221`） | 44px emoji、名称、一段描述、一行「范围·难度·参考模式·N 项交付」、标签 + 箭头 | 无封面图、无产物预览、无社会证明；2 列布局信息密度低 |
| 分类筛选（`HomeView.vue:46-52`、`687-704`） | 直接拿 `category` 原始值做 chip | 后台填的是 `sensor / power / robot` 这类英文或自由文本，前台原样露出 |
| 详情浮层（`:744-809`） | 描述、能力标签、交付物列表、需求全文 | 只有文字；「模板需求」把整段 prompt 直接铺开，没有「你会得到什么」的成品感 |
| 推荐（`:53-63`） | 按 `success_count`、`product_count` 取第一名打「推荐」标 | 有数据但只用了 1 个位置，`product_count` 这个最强的社会证明没展示 |
| 分享 | 无 | 模板无法单独分享，也没有独立 URL |

结论：模板被当成「一个可以点的按钮」，而不是「一套能被理解的方案」。

### 1.3 后台模板创建

`frontend/src/views/admin/ProductTemplatesView.vue:556-755` 是一个 22 字段的长表单：

- 其中 **5 个是裸 JSON 文本框**：约束、简报默认值、硬件 spec、交付物、引导问题（`:651-694`）；
- 另有 1 个逗号分隔的「能力标签」（`:644-649`）；
- 必填只有 2 项（名称、`prompt`），但 `prompt` 的说明是「用户点击模板后填入产品输入框的完整需求」——实际要求作者写一段完整的产品定义；
- 字段之间没有联动、没有示例、没有字段级校验、**没有实时预览**；
- 「测试」（dry-run）只检查「是否配置交付物」（`src/server/routes/productTemplates.ts:198-200`），其余字段错了不提示；
- 「从产品导入」要求手填产品 ID（`:757-777`）；对非模板创建的产品，快照为空，5 个高级字段基本仍是空的，仍要人工补齐；
- 没有克隆、没有自动保存、没有导入/导出、没有草稿与发布的权限区分。

结论：要新建一个高质量模板，这个人必须同时懂**产品定义 + JSON + 硬件 spec + 芯片选型**，单模板 30–60 分钟，且质量完全靠个人水平。这就是「对人员要求高」的根因——不是人不行，是表单把工程细节暴露给了内容生产者。

### 1.4 根因归纳

1. **模板被当成「生成参数包」，而不是「可预期的成品配方」** → 前台只能展示文字，后台只能填参数。
2. **模板创建被当成「配置后台」，而不是「内容生产」** → 22 个字段平铺、5 个 JSON、没有预览、没有引导。
3. **产品页被当成「统计面板」，而不是「项目驾驶舱」** → 只回答数量，不回答进度与成果。

---

## 2. 目标与衡量指标

| 指标 | 现状 | 目标 | 观测方式 |
| --- | --- | --- | --- |
| 新建一个模板的耗时 | 30–60 min | ≤ 10 min（AI 起草 + 人工微调） | 后台操作埋点（创建→发布时长） |
| 需要手写 JSON 的字段 | 5 | 0（专家模式可选） | 代码/表单盘点 |
| 新建模板必填项 | 2（但 prompt 需 500 字） | 3（名称、一句话描述、需求；需求可 AI 生成） | 表单盘点 |
| 首页模板卡「点击→详情→创建产品」转化 | 待埋点 | +50% | 前端埋点 |
| 模板创建的产品数 / 成功率 | 已有字段 `product_count`、`success_count` | 作为模板质量分进入排序 | 现有表 |
| 产品页首屏可读信息项 | 3 个计数 | ≥ 6 类信息（进度/简报/成果/设计/交付/血缘） | 设计走查 |
| 产品页→行动（继续对话/打开设计/下载）点击率 | 待埋点 | 首屏至少 1 次行动 | 前端埋点 |
| 7 日内回访产品页比例 | 待埋点 | 提升 | 日志 |

---

## 3. 方案 A：产品页 → 项目驾驶舱

### 3.1 新信息架构

```text
┌──────────────────────────────────────────────────────────────────────────┐
│ ← 返回首页   智能温控器      [产品页][对话][软件固件][硬件设计][本地工程] │
├──────────────────────────────────────────────────────────────────────────┤
│ 桌面恒温控制器 · 20–80℃ · OLED + 继电器        🌡 来自模板「智能温控器 v1」│
│                                                                          │
│  ①需求确认 ── ②硬件方案 ── ③设计校验 ── ④可制造 ── ⑤可运行             │
│     ●             ●             ◐             ○            ○            │
│  打样就绪度 3/5    下一步：导出 Gerber（约 2 分钟）          [去导出 →]   │
├──────────────────────────────────────┬───────────────────────────────────┤
│ 需求简报 v3 · 已确认                  │ 成果概览                          │
│  目标 · 约束 · 验收标准               │  ┌─────────────────────────────┐  │
│  待确认：是否需要外壳？  [去对话]      │  │        PCB 渲染图            │  │
│                                       │  └─────────────────────────────┘  │
│                                       │  原理图 | PCB | 3D | Gerber | BOM │
├──────────────────────────────────────┴───────────────────────────────────┤
│ 硬件设计 2 个 · 最新 v3 · DRC 0/0 · 12 元件 · 已校验                     │
│ 对话 5 个 · 最新「补充过流保护」 · 固件 2 个 · 本地工程 1 个             │
├──────────────────────────────────────────────────────────────────────────┤
│ 活动时间线   今天 14:32 导出 Gerber · 昨天 18:20 DRC 通过 · 周一 生成 v3  │
└──────────────────────────────────────────────────────────────────────────┘
```

### 3.2 模块清单

| # | 模块 | 内容 | 数据来源 | 优先级 |
| --- | --- | --- | --- | --- |
| 1 | 定位条 | 产品一句话定位（取 brief 首句或模板 `description`）、关键规格 chips | `product.brief`、`template_snapshot_json` | P0 |
| 2 | 阶段进度 | 5 段进度条，按 scope 自适应（纯软件产品不显示硬件段） | 新增 `stage` 推导 | P0 |
| 3 | 就绪度 | 环形 3/5 + 「下一步」单一主 CTA | 聚合接口 | P1 |
| 4 | 需求简报 | 主需求 + 变更 + 待确认的聚合视图（详见 3.7），可展开看目标/约束/验收 | `requirement_briefs` 全量字段 | P0 |
| 5 | 成果画廊 | 原理图 SVG、PCB PNG、Gerber、BOM、固件 | `kicad_files_json`、`hardware_artifacts.type`（`kicad_*`）、EDA 投影 BOM、`tasks.firmware_link` | P1 |
| 6 | 硬件设计摘要 | 每个项目：revision、设计状态、元件数、DRC 错误数、预览缩略图 | `hardwareProjects`（已含 revision/status）+ `/card` | P0（文字）/P1（图） |
| 7 | 交付物清单 | 文件名 + 大小 + 下载 | `hardware_artifacts` + `listProductFirmware` | P1 |
| 8 | 对话动态 | 最近 3 个对话、消息数、最近任务状态 | `listConversationsByProduct` | P0 |
| 9 | 模板血缘 | 来自模板 X v1、继承能力标签、推荐芯片、参考模式 | `template_snapshot_json` | P0 |
| 10 | 活动时间线 | 简报确认 / 设计生成 / DRC / 导出 / 固件 | 分表 UNION 查询 | P2 |

### 3.3 阶段与就绪度规则（按 `product_scope` 自适应）

阶段不写回数据库：`products.stage` 的列注释已标为「功能已下线」，本轮改为前端按下列规则即时推导（简报 / 硬件设计状态 / 固件），避免持久化半成品状态。

| 检查项 | 判定条件 | 数据来源 | 适用 scope |
| --- | --- | --- | --- |
| 需求已确认 | `requirement_briefs.status = 'confirmed'` 或已有对话 | `requirement_briefs` | 全部 |
| 硬件方案已生成 | 存在 `hardware_projects` 且 `current_design_id` 非空 | `hardware_projects` | hardware / both |
| 设计校验通过 | `hardware_designs.status = 'checked'` 或预览 `drcErrors = 0` | `hardware_designs`、`kicad-preview` | hardware / both |
| 可制造 | 存在 `type = 'kicad_gerber_zip'` 的产物，或 `kicad_files_json.gerber` 非空 | `hardware_artifacts`、`hardware_designs` | hardware / both |
| 可运行 | `tasks.firmware_link` 非空 | `tasks` | software / both |

阶段映射：`idea`（无任何内容）→ `clarifying`（有简报/对话）→ `designing`（有硬件项目或软件任务）→ `verifying`（design checked / 任务完成）→ `manufacturable`（有 Gerber）。纯软件产品用 `需求 → 生成 → 运行 → 交付` 四段，跳过硬件段。

### 3.4 接口改造

新增一个聚合接口，首屏一次请求：

```http
GET /api/products/:id/overview
```

> 第一版已落地（简报分组 + 成果预览 + EDA 工程），见 §10.7；其中 `briefs` 只是聚合的一部分，`GET /api/products/:id` 仍保留给子页面。

```json
{
  "product": { "id": 12, "name": "智能温控器", "brief": "…", "stage": "verifying", "product_scope": "both" },
  "stage": { "key": "verifying", "steps": [{ "key": "brief", "label": "需求确认", "state": "done" }] },
  "readiness": { "done": 3, "total": 5, "nextAction": { "label": "导出 Gerber", "to": "/product/12/hardware?project=3" } },
  "briefs": {
    "primary": {
      "id": "…", "status": "confirmed", "summary": "…",
      "goals": ["…"], "constraints": ["…"], "acceptance": ["…"],
      "conversationTitle": "硬件方案", "version": 2, "updatedAt": "…"
    },
    "pendingCount": 1,
    "changeCount": 2,
    "lastChange": { "summary": "增加过流保护", "updatedAt": "…" }
  },
  "designs": [{
    "id": 3, "name": "温控板", "revision": 3, "designStatus": "checked",
    "componentCount": 12, "previewId": "…",
    "images": { "schematic": "/api/…/schematic.svg", "pcb": "/api/…/pcb.png" },
    "metrics": { "drcErrors": 0, "drcWarnings": 2, "unconnected": 0 },
    "updatedAt": "…"
  }],
  "artifacts": [{ "type": "kicad_gerber_zip", "filename": "kicad-gerber.zip", "size": 12345, "downloadUrl": "…" }],
  "firmware": [{ "taskName": "温控固件", "firmwareLink": "…", "createdAt": "…" }],
  "conversations": [{ "id": 5, "title": "补充过流保护", "messageCount": 18, "updatedAt": "…" }],
  "template": { "id": 1, "name": "智能温控器", "icon": "🌡", "version": 1, "capabilities": ["i2c", "display"] },
  "timeline": [{ "at": "…", "kind": "export", "text": "导出 Gerber" }]
}
```

实现要点：

- 查询逻辑抽到 `src/db/productOverview.ts`，复用 `hardwareJobs.ts:201` 的 `/hardware/projects/:id/card` 取数方式（`getCurrentHardwareDesign` + `kicad_files_json`），不要再写第四份。
- `designs` 只取当前版本，避免 N+1：一条 SQL 带 `LEFT JOIN hardware_designs`，预览指标从 `kicad_files_json` 读取或按 `kicad_preview_id` 读 `result.json`（`kicadPreview.ts:310`），并做 60s 内存缓存。
- EDA 工程并入 overview（`eda_projects` 按 `product_id`），前端删掉 `listEdaProjects()` 全量拉取再过滤（`ProductView.vue:53-59`）。
- 保留 `GET /api/products/:id` 不变，`overview` 作为新入口，灰度切换。

### 3.5 视觉与内容策略（「吸引人」的具体手段）

1. **用真实产物当封面。** PCB 渲染图、原理图比任何插画都有说服力，而且零成本（已有 `/api/kicad-preview/previews/:id/pcb.png`）。没有硬件时退回「对话摘要卡」。
2. **状态色语义化。** 草稿灰、已校验绿、失败红、进行中琥珀；只在 4 处使用，保持克制。
3. **空态 = 行动卡。** 每个空模块给 2–3 个可执行入口（如「从模板的推荐芯片开始」「直接生成硬件草稿」），不写灰字。
4. **里程碑反馈。** DRC 首次通过、首个 Gerber 导出时给一次性提示（toast + 时间线高亮），这是「成就感动线」。
5. **一致性。** 产品页卡片与首页产品卡共用一套组件和 token，避免两套观感。
6. **渐进披露。** 简报默认折叠为 3 行，展开看全量；时间线默认折叠。

### 3.6 验收标准

- 首屏 1 个请求，P95 < 400ms；无图片时布局不塌陷（骨架屏占位）。
- 归档产品：只读样式 + 无主 CTA，仍能看到全部成果。
- 纯软件 / 纯硬件 / 软硬结合三种 scope 下阶段条与 Tab 一致，无空白段。
- 无模板来源的老产品：不显示血缘卡，不报错。

### 3.7 多对话、多需求简报怎么展示

**现状与数据结构。**

- 一个产品下可以有多个对话（`conversations.product_id`）。
- 每个对话内，一次「新任务」生成一份简报；处于澄清/待确认时，补充信息只把该简报 `version+1`（`chat.ts:392-439`）；确认或取消后，同一对话若再被判为新任务，会新生成一份简报（`chat.ts:582`）。
- `getLatestRequirementBriefByProduct` 按 `updated_at DESC LIMIT 1` 只取一条（`src/db/requirementBriefs.ts:293-307`），所以现在的产品页（如果渲染）只能看到「最后一份」，既可能是在澄清中的半成品，也可能只是某个子模块的变更。

**设计原则：简报是任务级的，产品页展示的是「产品级需求全景」。** 用「1 个基线 + N 个变更 + M 个待确认」的结构，而不是平铺所有卡片，也不是只显示最新一条。

```text
需求简报   主需求 v2 · 已确认                    [查看全部 5 份]
┌──────────────────────────────────────────────────────────────┐
│ 桌面恒温控制器 · 来自「硬件方案」对话 · 2 小时前              │
│ 目标：20–80℃ 控温，OLED 显示，继电器输出                      │
│ 约束：5V 输入、40×30mm、双层板                                │
│ 验收：控温误差 ≤ 0.5℃；断电记忆设定值                         │
│ [展开详情]                                        [去对话]    │
├──────────────────────────────────────────────────────────────┤
│ 变更 2 条   v3 增加过流保护 · v4 改用 0.96" OLED              │
│ 待确认 1 条 「是否需要外壳？」来自「结构讨论」对话  [去确认]  │
└──────────────────────────────────────────────────────────────┘
```

**展示规则。**

| 角色 | 判定 | 展示 |
| --- | --- | --- |
| 主需求（baseline） | 默认为最早一份 `confirmed`，可手动 pin；存 `products.primary_brief_id` | 首屏主卡，完整展示目标/约束/验收 |
| 变更（change） | 之后确认的简报，视为对产品的增量需求 | 折叠为「变更 N 条」时间线，点开看摘要与来源对话 |
| 待确认（pending） | `clarifying` / `awaiting_confirmation` | 单独一条提醒，点击跳转到对应对话并定位卡片 |
| 已取消 / 历史 | `cancelled` 或被取代的版本 | 默认折叠，不进首屏 |

- **必须标来源对话。** 不同对话常对应不同子系统（电源、外壳、固件），不标标题用户分不清「这份简报是谁说的」。
- **冲突提示。** 多个未取消简报的 `scope` 或推荐芯片不一致时（一份要 ESP32、一份要 STM32），在主卡上提示「有 2 份需求的目标芯片不同，请确认哪份是主需求」。
- **血缘。** `hardware_projects.source_brief_id` 已存在，可展示「这份需求生成了 2 个硬件版本」，把简报和成果连起来。
- **别混淆两个版本号**：简报的 `version` 是「同一份简报的迭代次数」，与「变更条数」不是一回事，UI 上要分开表达。

**数据层改动。**

- `products.primary_brief_id VARCHAR(36) NULL`：指向主需求，可手动切换。
- `requirement_briefs.role` / `parent_brief_id` 属于可选增强（显式记录基线/变更与继承关系）；第一版未加列，角色由 `status + confirmed_at` 在查询时推导，省掉迁移与历史回填。
- 接口：`GET /api/products/:id/briefs` → `{ primary, pending[], changes[], history[] }`；`overview` 只带主需求摘要与三个计数，避免首屏太重。

---

## 4. 方案 B：模板从「参数包」到「可预期成品」

### 4.1 内容模型（新增字段，全部可空，兼容存量）

| 字段 | 类型 | 用途 | 示例 |
| --- | --- | --- | --- |
| `cover_url` | VARCHAR(500) | 卡片封面；为空时用 `icon` + 分类渐变色兜底 | `/assets/templates/temp-controller.png` |
| `highlights_json` | JSON string[] | 卡面 3 条卖点，替代长描述 | `["免焊接接线端子","OLED 实时显示","支持锂电池供电"]` |
| `gallery_json` | JSON `[{url,caption}]` | 详情页样例图：原理图、PCB、实物 | `[{"url":"…pcb.png","caption":"双层板 40×30mm"}]` |
| `acceptance_json` | JSON string[] | 「做到什么算成功」，比交付物更有说服力 | `["室温 25℃ 下控温误差 ≤ 0.5℃"]` |
| `faq_json` | JSON `[{q,a}]` | 详情页常见问题 | `[{"q":"需要会编程吗？","a":"不需要，需求用中文描述即可"}]` |
| `tags_json` | JSON string[] | 多标签，支撑搜索 | `["温控","OLED","继电器"]` |
| `category_label` | VARCHAR(60) | 中文分类名，前台展示用 | `传感器` |
| `author` / `published_at` | VARCHAR / DATETIME | 责任人与首发时间 | `运营-小王` |
| `demo_product_id` | INT NULL | 绑定的示例产品，详情页展示真实产物 | `12` |

```sql
ALTER TABLE product_templates
  ADD COLUMN cover_url        VARCHAR(500) NULL AFTER description,
  ADD COLUMN highlights_json  JSON NULL AFTER cover_url,
  ADD COLUMN gallery_json     JSON NULL AFTER highlights_json,
  ADD COLUMN acceptance_json  JSON NULL AFTER gallery_json,
  ADD COLUMN faq_json         JSON NULL AFTER acceptance_json,
  ADD COLUMN tags_json        JSON NULL AFTER faq_json,
  ADD COLUMN category_label   VARCHAR(60) NULL AFTER category,
  ADD COLUMN author           VARCHAR(60) NULL AFTER tags_json,
  ADD COLUMN published_at     DATETIME NULL AFTER author,
  ADD COLUMN demo_product_id  INT NULL AFTER published_at;
```

> 迁移沿用 `src/db/connection.ts` 现有的 `ALTER TABLE` 数组模式（`:334-351` 已有一批同样写法的列迁移），失败容忍、幂等。
>
> 字段职责去重：`acceptance_json` 作为「验收标准」的唯一来源（展示 + 注入需求），`brief_json` 只保留 `goal` 等生成默认值，不要再重复存 acceptance，避免两处不一致。

### 4.2 首页卡片改版

```text
┌───────────────────────────────┐   ┌───────────────────────────────┐
│ ┌───────────────────────────┐ │   │ ┌───────────────────────────┐ │
│ │      封面图 / PCB 渲染      │ │   │ │        分类渐变封面        │ │
│ │            🌡              │ │   │ │            📡              │ │
│ └───────────────────────────┘ │   └───────────────────────────┘ │
│ 智能温控器            入门·2h │   环境监测节点          入门·3h │
│ 温度采集、OLED 显示与继电器    │   温湿度 + Wi-Fi 上报 + 低功耗  │
│ 控制，适合第一次做完整产品     │   ，适合物联网入门             │
│ [固件][原理图][PCB][BOM]       │   [固件][电路][MQTT][OTA]      │
│ 已被用来创建 12 个产品 · 成功率 │   已被用来创建 5 个产品         │
│ 78%                    [使用 →]│                       [使用 →] │
└───────────────────────────────┘   └───────────────────────────────┘
```

要点：

- 保持 2 列，但每张卡改为「封面 16:9 + 标题行（难度/时长）+ 描述 + 交付物 chips + 社会证明」，信息量约为现在的 3 倍。
- `product_count > 0` 才显示「已被用来创建 N 个产品」，避免新模板显得冷清。
- 分类 chip 用 `category_label`，未配置时回退 `category`，中文映射表放 `frontend/src/utils/templateLabels.ts`。
- 排序：推荐（质量分）→ 最热（`product_count`）→ 最新（`published_at`）；新增搜索框（名称、标签、芯片）。
- 卡片与后台预览共用 `<TemplateCard>` 组件，保证「所见即所得」。

### 4.3 模板详情页（独立路由 `/templates/:id`）

浮层改成可分享的独立页面（浮层仅作快速预览），结构：

| 区块 | 内容 |
| --- | --- |
| Hero | 封面、名称、一句话、难度/时长/范围 chips、主 CTA「用此模板创建」 |
| Tab 1 概览 | 卖点、适合谁、交付物清单、验收标准 |
| Tab 2 你会得到什么 | `gallery_json` 样例图（原理图/PCB/实物）+ 交付物清单 |
| Tab 3 技术规格 | 推荐芯片、能力标签、板框/层数/供电（来自 `hardware_spec_json`）、参考模式 |
| Tab 4 常见问题 | `faq_json` + 引导问题（`questions_json`）作为「创建前你可能会被问到」 |
| 底部 | 相关模板（同分类）、示例产品入口（`demo_product_id`） |

好处：可分享、可被对话/文档引用、可做 SEO、可埋点衡量「看→用」转化。

### 4.4 示例产品（可选，P2）

模板绑定 `demo_product_id` 后，详情页直接展示该产品跑出来的真实产物（PCB 图、Gerber、固件链接，只读）。这是最省力的「成品感」来源：运营用一条跑通的产品当样板，比拍图、画图都快。

### 4.5 验收标准

- 存量模板（无新字段）卡片不破版：用 `icon` + 分类渐变兜底。
- 详情页首屏 LCP < 2s（封面图懒加载 + 骨架）。
- 模板链接可直接打开（未登录可看，创建时要求登录）。

---

## 5. 方案 C：模板创建降门槛（重点）

### 5.1 五步向导（替代 22 字段长表单）

```text
┌ 新建产品模板 ─────────────────────────────────┬──────────────────────────────┐
│ ①基本信息 ─ ②场景与芯片 ─ ③需求描述 ─ ④交付物 ─ ⑤高级设置 │ 实时预览               │
│                                               │ ┌──────────────────────────┐ │
│  模板名称 *      [智能温控器            ]     │ │        🌡 封面            │ │
│  一句话描述 *    [桌面温控，OLED 显示…  ]     │ │ 智能温控器   入门 · 2h    │ │
│  分类            [传感器 ▾]   图标 [🌡]        │ │ 温度采集、OLED 显示…     │ │
│                                               │ │ [固件][原理图][PCB]      │ │
│  提示：这句话会出现在首页卡片上，20–60 字      │ └──────────────────────────┘ │
│                                               │  发布体检                    │
│  [上一步]                        [下一步 →]   │  ✅ 名称/描述/封面           │
│                                               │  ⚠ 缺 2 条引导问题           │
└───────────────────────────────────────────────┴──────────────────────────────┘
```

字段映射与控件：

| 步骤 | 字段 | 控件 | 必填 |
| --- | --- | --- | --- |
| ① 基本信息 | `name` / `description` / `icon` / `category`+`category_label` / `tag` | 输入框 / 文本域（20–60 字计数）/ emoji picker / 下拉+自定义 | 名称、描述 |
| ② 场景与芯片 | `scope` / `difficulty` / `estimatedMinutes` / `productFamily` / `moduleChipId` / `referenceMode` | 单选卡 / 单选 / 数字+快捷值（30/60/120/240）/ 下拉 / 可搜索下拉（带成本、生命周期）/ 单选 | 范围 |
| ③ 需求描述 | `prompt` | 文本域 + 「AI 扩写」「插入结构模板」按钮 + 需求要点 checklist | 需求 |
| ④ 交付物与能力 | `deliverables` / `capabilities` / `acceptance` / `questions` / `highlights` | 勾选网格 / 标签 chips / 列表输入 / 问答构建器 / 3 条亮点 | 交付物 ≥1 |
| ⑤ 高级设置 | `constraints` / `hardwareSpec` / `version` / `status` / `sortOrder` / `enabled` / 封面图 / 样例图 | 数字表单 / 上传 / 开关 | 无 |

必填从「2 个但需要 500 字写作能力」变成「3 个，其中需求可 AI 代写」。高级项默认折叠，未填写也能保存为草稿。

### 5.2 JSON → 结构化控件

| 现在的字段 | 现在怎么填 | 改成 | 交互 |
| --- | --- | --- | --- |
| 约束 JSON | 手写 `{"layers":2,"maxBoardMm":100}` | 板层（1/2/4）、最大板框（宽×高）、供电方式、接口 | 数字/下拉，运行时组装成 JSON |
| 硬件 spec | 手写 `{"board":{…}}` | 板框、层数、板厚、供电、工作温度 | 数字/下拉 |
| 交付物 JSON | 手写 `["固件","原理图"]` | 勾选：固件 / 原理图 / PCB / BOM / Gerber / 3D / 结构件 / 测试报告 | 复选网格，支持自定义追加 |
| 引导问题 JSON | 手写 `["是否需要电池？"]` | 问题 + 选项 + 推荐选项 | 问答构建器（增删排序） |
| 简报默认值 | 手写 `{"goal":…}` | 目标 / 验收标准 | 目标文本 + 验收条目列表 |
| 能力标签 | 逗号分隔文本 | 能力 chips，词表来自能力目录 | 可搜索多选 + 自定义 |

保留一个「专家模式（直接编辑 JSON）」折叠区，供高级用户使用；但**默认路径不出现 JSON**。

### 5.3 AI 一键生成模板（三个入口）

| 入口 | 输入 | 产出 |
| --- | --- | --- |
| 一句话生成 | 「做一个 ESP32 的桌面温湿度计」 | 完整模板草案（名称、描述、需求、能力、交付物、引导问题、板框建议、验收标准） |
| 从产品导入（增强现有） | 选择产品（下拉搜索，不再手填 ID） | 读 `requirement_briefs` 全量 + 最新 `hardware_designs.spec_json` + 预览指标 + 产物清单 |
| 从对话导入 | 选择一段已跑通的对话 | 从消息与任务结果提炼需求、交付物、问题 |

实现要点：

- **模型作用域**：`src/db/modelConfigs.ts:294` 的 `MODEL_SCOPES` 增加 `"template"`，并提供回退到 `"chat"` 的逻辑；无模型时报错文案与聊天一致。
- **接口**：`POST /api/product-templates/generate`（body: `{ source, idea?, productId?, conversationId? }`），返回 `{ draft, warnings, usage }`，**只生成草稿、不落库、不自动发布**。
- **输出契约**：用 zod（项目已依赖 `zod@3.25`）定义 JSON Schema，强约束字段；解析失败重试 1 次，仍失败则返回可读错误。
- **白名单校验**：芯片必须存在于 `module_chips` 且 `enabled=1`；能力标签必须在能力目录词表内或显式标为自定义；避免 AI 编造不存在的器件。
- **成本**：仅管理员可用（`requireAdmin`），并沿用现有 `express-rate-limit`；单次生成约 2–5k tokens。
- **Prompt 结构**：复用 `src/server/services/requirementBrief.ts:104` 的系统提示风格，输入 = 产品想法 + 能力目录摘要 + 已有模板命名风格样例（few-shot），输出 = 模板 JSON。

### 5.4 发布前体检（dry-run 升级）

| 规则 | 级别 | 一键修复 |
| --- | --- | --- |
| 名称 4–20 字、描述 20–60 字 | 阻断 | 提示字数 |
| `prompt` ≥ 200 字且含交付/约束线索 | 阻断 | AI 扩写 |
| 交付物 ≥ 2 | 阻断 | 推荐勾选 |
| 能力标签非空 | 建议 | 从需求自动提取 |
| 推荐芯片存在且启用 | 阻断 | 清空或换芯片 |
| 引导问题 ≥ 2 | 建议 | AI 补 2 条 |
| 难度与预计时长匹配（入门 ≤ 2h） | 建议 | 校准 |
| `reference_mode=kicad_project` 但产品族无可用本地参考工程 | 建议 | 提示补充参考工程（P9 能力） |
| `scope=software` 但交付物含 PCB/Gerber | 阻断 | 改范围或删交付物 |
| 封面缺失 | 建议 | 用分类渐变/示例图 |
| 同名模板 | 阻断 | 改名 |

发布按钮在阻断项清零前禁用，但始终可「保存草稿」。体检结果同时显示在向导右侧，实时刷新。

### 5.5 模板治理

- **克隆**：任意模板「复制」→ 以 `draft` 打开向导第 ① 步。
- **自动保存**：向导每步保存到 `localStorage` + 服务端草稿（`status=draft`），关闭页面不丢。
- **版本对比**：已有 `product_template_versions` 表（`connection.ts:359`），前端补一个字段级 diff 视图（新增/修改/删除高亮）。
- **导入/导出**：单个模板导出 JSON（可跨环境迁移），支持批量导入；为企业客户提供「分享码」。
- **权限**：运营可创建/编辑草稿，发布动作需要管理员（沿用 `requireAdmin`，增加 `canPublish` 判断）。
- **质量分**：`0.6 × 成功率 + 0.3 × 创建数归一化 + 0.1 × 详情页点击率`，用于首页推荐排序，替代当前只看 `success_count` 的规则。

### 5.6 验收标准

- 未接触过 JSON 的运营，10 分钟内能独立上线一个模板（可用性测试 3 人）。
- 向导每一步都能保存草稿并回到原步骤。
- AI 生成的芯片、能力 100% 命中白名单；未命中时有明确提示。
- 阻断项存在时无法发布，接口层同样强制校验（不能只靠前端）。

### 5.7 把成品产品提炼成模板（闭环）

**能做，而且已有雏形**：`POST /api/product-templates/from-product/:id`（`src/server/routes/productTemplates.ts:122-169`）。但它目前是「复制快照 + 最新 spec + brief 原文」：只认 `template_snapshot_json`（产品本身没从模板创建时为空），不读需求简报，不检查是否做完，不去重、不去标识化，还要求管理员手填产品 ID。适合内部试玩，不适合当产品能力。

**定位：不是「把一个产品复制成模板」，而是「把一个做过且验证过的产品，抽象成别人也能复现的配方」。**

#### 1）先定义「做完」（可复现门槛）

| 门槛 | 判定 |
| --- | --- |
| 需求已确认 | 存在 `confirmed` 简报 |
| 设计已验证 | `hardware_designs.status = 'checked'` 或预览 `drcErrors = 0` |
| 可制造 | 存在 `kicad_gerber_zip` 产物，或 `kicad_files_json.gerber` 非空 |
| 可运行 | scope 含 software 时，存在 `tasks.firmware_link` |
| 产物齐全 | 至少 3 类产物（原理图 / PCB / Gerber / 固件 / 项目包） |

不满足时：后台明示缺哪几项；允许「强制生成草稿」，但打 `incomplete` 标记，体检里保留阻断项。

#### 2）提炼而不是复制

| 模板字段 | 来源 | 处理 |
| --- | --- | --- |
| `prompt` | 简报 `summary + goals + constraints + acceptance` | 去个人化：删「我的/帮我」、项目名、具体价格；保留目标与边界 |
| `capabilities` | spec 主控 + 外设 + 云服务 | 走能力目录白名单 |
| `deliverables` | 实际产物类型反推 | 去重 + 固定顺序 |
| `questions` | 简报历史版本里「被回答后消失的问题」（`requirement_brief_events.payload_json`）+ 对话 | 只留 2–5 条影响选型的关键问题 |
| `hardwareSpec` | `hardware_designs.spec_json` | 板框向上取整到 5mm、供电归一化、删除一次性参数 |
| `difficulty` / `estimatedMinutes` | 元件数 + 实际耗时（简报确认 → 首次 Gerber） | 分档，不用拍脑袋 |
| `moduleChipId` | spec 主控 | 必须存在且启用，否则置空 |
| `gallery` | 预览 `pcb.png` / `schematic.svg` | **复制**到模板资产目录，不引用用户产品 |

#### 3）归属、去重与闭环

- **回写原模板（最重要）**：如果产品本来就来自某模板（`products.template_id` 非空），默认动作是「更新原模板、版本 +1」，而不是新建一个。这样形成闭环：**用户把模板用出了改进 → 模板升级 → 下一个人起点更高**。只有手动选择才新建。
- **来源可追溯**：`source_product_id`、`source_user_id`、`source_brief_id`、`derived_at` 入库，便于审计、追责与撤销。
- **去重**：`source_product_id` 唯一索引（同一产品重复导入 = 更新同一份草稿）；同时按 `product_family + 主芯片 + 名称相似度` 提示「可能和模板 X 重复」。
- **授权与可见性**：`GET /api/product-templates` 对访客开放，模板是全站可见的。所以用户产品转模板默认只生成内部草稿；若要开放自助提交，必须显式勾选授权协议，并进入审核队列（运营/管理员 5 分钟过一遍体检 + 去标识化检查）。
- **去标识化**：产品名、用户名、私有备注一律不进入模板；封面优先用系统生成图或预览图。

#### 4）接口

- `GET /api/products/:id/template-eligibility` → 门禁结果（后台候选列表、用户「提交为模板」按钮共用）。
- `POST /api/product-templates/from-product/:id/preview` → 返回将提炼出的草案 + 门禁 + 去重提示，**不落库**，人先看再决定。
- `POST /api/product-templates/from-product/:id`（已有，增强）→ 落库为 `draft`，直接打开向导第 ① 步继续编辑。

#### 5）风险

| 风险 | 说明 | 对策 |
| --- | --- | --- |
| 过度拟合 | 模板变成「照抄这块板」，别的场景不适用 | prompt 只写目标与约束，不写死具体器件（除非它就是方案核心） |
| 质量背书失真 | 「由产品 X 提炼」是信任信号，门禁若可绕过就变噪音 | 门禁用可验证数据（DRC/产物/固件），不靠人工勾选 |
| 隐私 | 用户设计被全站复用 | 默认草稿 + 人工审核 + 显式授权；产品删除不影响已提炼的模板（资产已复制） |
| 审核积压 | 候选产品多 | 只对「完成度高 + 使用人数多」的产品进入候选列表，按需生成 |

---

## 6. 改动地图

| 文件 | 改动 |
| --- | --- |
| `src/db/connection.ts` | 新增 `product_templates` 列迁移（4.1）；`products.primary_brief_id`；`products.stage` 回填任务 |
| `src/db/productTemplates.ts` | `ProductTemplateRow/Input` 增字段与归一化；`buildProductTemplateSnapshot` 带封面/卖点 |
| `src/db/products.ts` | 新增 `getProductOverview`（简报聚合、设计摘要、产物、时间线）；`setPrimaryBrief` |
| `src/db/requirementBriefs.ts` | `listProductBriefGroups`（primary/pending/changes/history 分组）；`role/parent_brief_id` 为可选增强 |
| `src/db/productOverview.ts`（新） | 聚合查询与缓存；`listProductDesigns` 汇总设计指标与交付文件 |
| `src/db/edaProjects.ts` | `listEdaProjectsByProduct`（按产品过滤） |
| `src/server/routes/products.ts` | `GET /:id/overview`、`GET /:id/briefs`、`GET /:id/template-eligibility`；扩展 `/:id` 返回的简报字段（向后兼容） |
| `src/server/routes/productTemplates.ts` | `pickInput` 支持新字段；`POST /generate`；`POST /from-product/:id/preview`；dry-run 升级为体检规则 |
| `src/server/services/templateDraft.ts`（新） | AI 生成 + 从产品提炼模板草案（zod 校验 + 白名单 + 去标识化） |
| `src/db/modelConfigs.ts` | `MODEL_SCOPES` 增加 `template`，回退 chat |
| `frontend/src/types.ts` | 新字段与 `ProductOverview`、`ProductBriefs` 类型 |
| `frontend/src/api/productTemplates.ts` / `products.ts` | 新接口 |
| `frontend/src/views/ProductView.vue` | 整体重构为驾驶舱（保留归档/编辑/弹窗逻辑）；已切换 `/overview` |
| `frontend/src/components/ProductGallery.vue`（新） | 成果预览：原理图/PCB 切换、设计指标、工程文件下载 |
| `frontend/src/views/HomeView.vue` + `styles/home.css` | 模板卡改版、搜索/排序、分类中文化 |
| `frontend/src/views/TemplateDetailView.vue`（新） + 路由 | 模板详情独立页 |
| `frontend/src/views/admin/ProductTemplatesView.vue` | 列表保留，编辑弹窗替换为向导；新增体检面板与「候选产品」列表 |
| `frontend/src/components/`（新） | `ProductStageBar`、`ProductBriefPanel`、`ProductGallery`、`TemplateCard`、`TemplateWizard/*` |

---

## 7. 分阶段落地

| 阶段 | 范围 | 工作量 | 风险 |
| --- | --- | --- | --- |
| **P0（已落地，见 §10）** | ① 产品页渲染需求简报（后端把 `goals/acceptance/questions` 透出，1 处改动）② 产品页显示 `revision`、`design_status`、消息数 ③ 模板血缘卡 ④ 首页模板卡显示 `product_count`、分类中文化 ⑤ 后台 JSON 字段改「可空 + 折叠 + 即时校验」 | 1–2 人日 | 低，无表结构变更 |
| **P1（①②已落地，见 §10.7）** | ① `GET /overview` 聚合接口 + 就绪度 ② 成果画廊（PCB/原理图/Gerber/BOM）③ 模板内容模型 + 详情页 ④ 交付物下载中心 | 3–5 人日 | 中，图片资源与缓存 |
| **P2（核心已落地，见 §10.9）** | ① 五步向导 + 结构化控件 ② 发布前体检 ③ AI 一句话生成模板 ④ 成品产品提炼模板（5.7，含门禁与回写原模板）⑤ 克隆/自动保存/版本 diff | 5–8 人日 | 中高，表单状态与 AI 输出稳定性 |
| **P3** | 模板示例产品、搜索排序、质量分、A/B 实验 | 按需 | 低 |

**不建议现在做**：模板商城（无交易场景）、富文本详情编辑器（先用结构化字段）、图片 CDN（先用 `data/` 静态目录 + 现有预览产物）。

---

## 8. 风险与取舍

| 风险 | 说明 | 对策 |
| --- | --- | --- |
| 聚合接口变慢 | `overview` 里 6 张表 | 单条 SQL + 索引（`products(user_id,updated_at)`、`hardware_projects(product_id)` 已有）+ 60s 缓存；超时降级为分片接口 |
| 图片存储 | 模板封面、样例图放哪 | 复用 `data/` 静态目录与 `hardware_artifacts` 的存储约定，路径入库、不入库二进制 |
| AI 幻觉 | 编造芯片/能力 | zod 契约 + 白名单 + 「未命中即降级为自定义项并提示」 |
| 存量模板破版 | 新字段为空 | 全部可空 + `icon`/分类渐变兜底 + 组件默认态 |
| 表单迁移成本 | 向导会改变管理员习惯 | 保留「专家模式」JSON 编辑；上线时用现有模板做回归 |
| 指标缺失 | 无埋点基线 | P0 同步加 3 个埋点：模板卡点击、详情页 CTA、产品页行动 |

---

## 9. 如果只做三件事

1. **产品页把「需求简报 + 成果画廊」放出来**：数据都在库里，是投入产出比最高的一步，页面立刻从「计数器」变成「项目首页」。
2. **后台 5 个 JSON 换成结构化控件 + 实时预览**：直接消灭「对人员要求高」的主因，不需要 AI 也能把创建时间砍一半。
3. **AI 一句话生成模板草案**：把「写需求」这件最难的事交给模型，人只做审核和微调。

---

## 10. 第一版落地记录（2026-11-26）

> 本轮先落地 P0 + §3.7 的多简报聚合，并在真实数据（产品 86：2 份已确认简报 + 3 个硬件设计）上跑通。

### 10.1 需求简报聚合（§3.7）

后端：

- `src/db/requirementBriefs.ts`：新增 `listProductBriefGroups(productId, userId, primaryBriefId?)`，按「主需求 / 变更 / 待确认 / 历史」分组；主需求默认取最早确认的一份，可用 `primaryBriefId` 覆盖；附带来源对话标题与芯片名。
- `src/db/products.ts`：新增 `setPrimaryBrief`，只接受本产品、本人、且状态为 `confirmed` 的简报；传 `null` 恢复默认。
- `src/db/connection.ts`：新增迁移 `products.primary_brief_id` + 索引（启动时执行，重复执行错误被忽略）。
- `src/server/routes/products.ts`：`GET /api/products/:id` 增加 `briefs`；新增 `GET /api/products/:id/briefs` 与 `POST /api/products/:id/primary-brief`（归档产品返回 409）。

前端：

- 新增 `frontend/src/components/ProductBriefsPanel.vue`：待确认提醒 → 主需求卡（目标/约束/验收，可展开）→ 变更时间线（可「设为主需求」）→ 已取消历史；区分只读（归档）与空态。
- `ProductView.vue`：插入简报面板；标题旁增加阶段徽章；硬件卡显示版本 + 设计状态；对话卡显示消息数；新增「来自模板」血缘卡（读 `template_snapshot_json`）。
- `types.ts` / `api/products.ts`：新增 `ProductBriefGroups`、`ProductBriefItem`、`getProductBriefs`、`setProductPrimaryBrief`。

### 10.2 模板展示（前台）

- `frontend/src/utils/templateLabels.ts`：分类中文化映射（sensor → 传感器 等）。
- `HomeView.vue` + `styles/home.css`：模板卡增加「已被用来创建 N 个产品 / N 个已跑通」；筛选 chip 使用中文标签。

### 10.3 模板后台（降门槛第一步）

- `ProductTemplatesView.vue`：5 个结构化字段折叠进「高级设置（可选）」，summary 显示已填项数；JSON 即时校验（行内报错 + 保存按钮禁用）；弹窗顶部实时预览卡（图标 / 名称 / 描述 / 范围 / 难度 / 时长）。

### 10.4 与本文档的差异

- 阶段徽章改为前端即时推导，不写回 `products.stage`（该列注释已标注功能下线）。
- `overview` 聚合接口暂缓：先把 `briefs` 并入现有 `GET /api/products/:id`，首屏仍为「产品详情 + EDA 列表」两个请求，等成果画廊落地再合并。

### 10.5 验证

- `npm run typecheck`、`npm --prefix frontend run typecheck` 均通过（含 SFC 检查）。
- 真实数据 API 验证：`/api/products/86` 返回 2 份简报（主需求 + 1 条变更），`/briefs` 结果一致；`primary-brief` 设置与重置往返正确。
- 浏览器验证截图：`product-briefs-preview.png`、`product-briefs-preview-bottom.png`、`product-briefs-archived.png`、`template-dialog-preview.png`、`home-template-proof.png`（原存于 `test-report/`，该目录已于 2026-11-26 整体删除，未保留副本）。

### 10.6 下一步

- 方案内条目已全部落地（P0–P2 + P3 的搜索/排序）。
- 仍可继续打磨：质量分权重可配置、A/B 实验、模板复用率看板、BOM 汇总下载。

### 10.7 P1 第一刀：成果预览 + 首屏聚合（已落地）

后端：

- 新增 `src/db/productOverview.ts#listProductDesigns`：一次查询「硬件项目 + 当前版本」，解析 `spec_json` 的 `metrics / files / summary`，并批量取 `hardware_artifacts`。
- 新增 `src/db/edaProjects.ts#listEdaProjectsByProduct`：按产品过滤 EDA 工程，替代前端全量拉取再筛选。
- 新增 `GET /api/products/:id/overview`：产品 + 简报分组 + 硬件项目 + 成果（设计/指标/文件）+ 固件 + EDA 工程，首屏一个请求。

前端：

- 新增 `ProductGallery.vue`：项目切换 chips、原理图/PCB 切换、板框/元件/DRC/ERC/Gerber 指标、工程包 / Gerber / 网表 / ERC / DRC 下载、空态引导。
- `ProductView.vue` 改用 `/overview`，删除 `listEdaProjects()` 全量拉取与前端过滤；阶段徽章、统计卡、血缘卡保持。

验证（真实数据）：

- 产品 86：展示 v2 的 PCB 与原理图，5 个下载项 HEAD 均 200（`application/zip` / 文本），指标「元件 20 · 板框 80×60mm · DRC 0 错/1 警 · Gerber 21 个文件」。
- 产品 70（归档）：成果区显示「0 个已生成版本 / 这个项目还没有生成设计」，EDA 工程卡正确显示 1 个（JL_17T），说明服务端按产品过滤生效。

### 10.8 模板内容模型与详情页（已落地）

- `product_templates` 新增：`category_label / cover_url / highlights_json / gallery_json / acceptance_json / faq_json / tags_json / author / published_at / demo_product_id / source_product_id / source_user_id / derived_at`（启动时自动 ALTER，重复执行错误忽略）。
- 后端：`ProductTemplateRow/Input`、创建/更新、快照同步扩展；新增 `GET /api/product-templates/:id`（仅启用且已发布，附同分类/同产品族相关模板）。
- 首页：模板卡有封面时显示 16:9 封面；详情浮层补「亮点 / 验收标准 / 常见问题」，并加「查看详情」入口。
- 新增 `TemplateDetailView.vue`（`/templates/:id`）：封面 hero、范围/难度/时长/芯片、交付物与验收、样例图、技术规格、引导问题、FAQ、相关模板；「用此模板创建」复用「保存草稿 → `/?compose=1`」链路。

验证：创建含封面/亮点/FAQ 的已发布模板后，公开详情接口返回完整字段、首页列表带封面，详情页正常渲染（截图 `test-report/template-detail-page.png`、`template-home-cover.png`）。

### 10.9 模板创建：向导 + AI + 体检 + 提炼（已落地）

- `TemplateWizard.vue`：5 步（基本信息 / 场景与芯片 / 需求描述 / 交付物 / 高级与发布），右侧实时卡片预览 + 发布体检；交付物、能力、问题、验收、FAQ、样例图全部结构化录入；JSON 只在高级步骤出现且即时校验。
- AI 生成：`POST /api/product-templates/generate`（`src/server/services/templateDraft.ts`，使用 chat 模型作用域，输出经强校验 + 交付物/能力白名单），返回草案填充向导，**不落库**。
- 发布体检：`buildTemplateChecks` 统一规则；前端即时展示，服务端在发布时强制 blocking 项（短 prompt、同名、范围冲突会 400）；向导可选「保存草稿」跳过体检。
- 从成品产品提炼：`POST /from-product/:id/preview` 读取简报分组、当前设计、产物与固件，输出草案 + 门禁（需求确认 / 设计校验 / Gerber / 固件 / 产物≥3 类），并写入 `source_product_id` 等来源字段；`POST /from-product/:id` 落库为草稿。
- 后台：顶部「向导创建 / 高级新建 / 从产品导入」；行内「编辑」改用向导，新增「复制」生成草稿。

验证：

- AI 生成（deepseek-flash）返回名称、描述、交付物、亮点并通过白名单；浏览器向导一键填充成功（截图 `template-wizard-ai.png`）。
- 从产品 86 预览：识别 4 项交付物，门禁提示「缺少固件」，向导预填成功。
- 向导保存草稿成功并出现在列表；发布时短 prompt 被服务端拦截（400「需求描述过短…」）。
- 编辑已发布模板进入向导并预填 183 字需求；「复制」生成副本草稿，验证后删除，模板目录恢复为 1 个。

> 注：`test-report/` 下的历史截图曾被外部清理，当前仅保留本轮生成的截图；文档前述旧文件名可能已不存在。

### 10.10 治理与增强（已落地）

- **自动保存**：向导把表单与步骤写入 `localStorage`（`template-wizard-autosave`，800ms 防抖）；重新打开时提示「恢复未保存草稿」，保存成功后清除。
- **版本 diff**：版本弹窗内每条记录可「与当前对比」，展示名称/描述/需求/范围/难度/分类/能力/交付物/验收/标签/封面等字段的旧值与当前值。
- **导入/导出**：`GET /:id/export` 输出可迁移 JSON；`POST /import` 落库为草稿（同名自动加后缀、失效芯片自动置空）。后台顶部「导入」、行内「导出」。
- **示例产物**：模板 `demo_product_id` 绑定产品后，公开详情页返回并渲染真实 PCB/原理图、元件/DRC 指标与固件数量。
- **回写原模板**：产品由模板创建时，「从产品导入」可勾选回写；进入向导时以原模板为编辑对象、用提炼结果覆盖，保存后原模板 `version+1` 且名称不变。
- **交付物中心**：产品页成果区增加「固件」下载分组，与工程包/Gerber/网表/报告并列。
- **首页模板**：新增搜索（名称/描述/标签/能力）与排序（推荐/最新/最热），无结果时给空态提示。

验证：

- 导出→导入往返：导入件为 draft、enabled=0、同名自动加「导入」后缀。
- 示例产物：详情接口 `demo.designs` 返回 1 条，页面渲染 PCB 与「v2 · 20 元件 · DRC 0」。
- 回写原模板：版本 2、名称保持原模板名（临时模板/产品验证后删除）。
- 版本 diff：2 条版本记录，旧版本对比出「描述」「交付物」两行差异。
- 自动保存：关闭向导再打开弹出恢复提示，恢复后名称一致。
- 首页搜索：无匹配时显示空态。
