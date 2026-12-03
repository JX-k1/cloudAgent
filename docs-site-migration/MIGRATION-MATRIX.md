# 迁移矩阵（叙述型知识）

范围：**只迁移叙述型知识**，不含能力目录、硬件参考库检索数据、元件库、用户/会话/任务等运行时数据。

## 1. 页面清单

| 模块 | 页面 | 数量 |
| --- | --- | ---: |
| 软件 | 7 篇知识 + 5 个 Skill + 1 个模块首页 | 13 |
| 平台 | 7 篇指南 + 1 个模块首页 | 8 |
| 硬件 | 4 篇设计说明 + 1 个模块首页 | 5 |
| 示例产品 | 5 个示例 + 1 个索引页（独立 `examples` 模块） | 6 |
| **合计** |  | **32** |

## 2. 源 → 目标映射

### 2.1 软件知识

| 源 | 目标路由 |
| --- | --- |
| `software_knowledge` / `software-stack` | `/software/knowledge/software-stack` |
| `software_knowledge` / `auth-security` | `/software/knowledge/auth-security` |
| `software_knowledge` / `acceptance-testing` | `/software/knowledge/acceptance-testing` |
| `software_knowledge` / `deployment-observability` | `/software/knowledge/deployment-observability` |
| `software_knowledge` / `third-party-integration` | `/software/knowledge/third-party-integration` |
| `software_knowledge` / `data-privacy` | `/software/knowledge/data-privacy` |
| `software_knowledge` / `embedded-software-clarification` | `/software/knowledge/embedded-software-clarification` |

### 2.2 软件 Skill

| 源 | 目标路由 |
| --- | --- |
| `software_skills` / `software-project-scaffold` | `/software/skills/software-project-scaffold` |
| `software_skills` / `api-design-review` | `/software/skills/api-design-review` |
| `software_skills` / `acceptance-checklist` | `/software/skills/acceptance-checklist` |
| `software_skills` / `code-review` | `/software/skills/code-review` |
| `software_skills` / `embedded-firmware-development` | `/software/skills/embedded-firmware-development` |

### 2.3 平台指南

| 源 | 目标路由 |
| --- | --- |
| `readme.md` / 平台范围 + `capabilityCatalog.ts` | `/platform/overview` |
| `readme.md` / 对话与需求简报 | `/platform/chat-and-brief` |
| `readme.md` / 工具与知识库 + `chipDocs.ts` | `/platform/knowledge-and-tools` |
| `readme.md` / 硬件 Prompt 与 DRC | `/platform/hardware-workflow` |
| `readme.md` / 模型配置与 Token 用量 | `/platform/models` |
| `readme.md` / 小助手与 KiCad 后端 | `/platform/kicad` |
| `readme.md` / Docker 部署 | `/platform/deployment` |

### 2.4 硬件设计说明

| 源 | 目标路由 |
| --- | --- |
| `docs/hardware-mvp-plan.md` + `hardware/prompt.ts` | `/hardware/overview` |
| `docs/hardware-reference-library.md` + `hardware-reference-esp32.md` + `hardware/reference.ts` | `/hardware/reference-library` |
| `docs/hardware-reference-esp32.md` 使用建议 + `hardware/prompt.ts` | `/hardware/design-guidelines` |
| `docs/hardware-reference-library.md` 限制 + `readme.md` DRC | `/hardware/verification` |

### 2.5 示例产品

| 示例 | 参考库 | 目标路由 |
| --- | --- | --- |
| 桌面温湿度天气钟 | `#25`（派生 `#16`） | `/examples/esp32-weather-clock` |
| 环境监测节点 | `#18` | `/examples/esp32-env-sensor` |
| OLED 显示节点 | `#14` | `/examples/esp32-display-node` |
| SG90 舵机控制板 | `#17` | `/examples/esp32-servo-controller` |
| WS2812B 灯带控制器 | `#24` | `/examples/esp32-ws2812-controller` |

## 3. 未迁移内容（有意保留）

| 内容 | 原因 | 后续 |
| --- | --- | --- |
| 芯片文档（ESP32/STM32） | 已在文档站 | 继续扩，不重复 |
| 能力目录（芯片/云服务/模板） | 结构化、需实时状态 | 后续“数据库为源、文档站生成镜像” |
| 硬件参考库 27 条详情 | TSX/向量/成功率/检索需要 DB | 后续做目录页 + sidecar JSON |
| 元件库 / 供应商料号 | 动态缓存 | 只写选型指南 |
| 用户/会话/任务/用量/审计 | 事务与隐私 | 不进文档站 |

## 4. 核验状态

| 页面类别 | reviewStatus | 说明 |
| --- | --- | --- |
| 软件知识/Skill | `source-checked` | 来自当前代码种子，已静态核对 |
| 平台指南 | `source-checked` | 来自 readme/服务代码，已静态核对 |
| 硬件设计说明 | `source-checked` | 来自参考库文档，保留原始验证边界 |
| 示例产品 | `needs-review` | 方案示例，未做整机编译/烧录/硬件实测 |

## 5. 站点合并检查

- [x] `docs/*` 已复制，未覆盖现有芯片页面。
- [x] `modules/*.json` 已合并，导航出现软件/平台/硬件/示例（4 个模块）。
- [x] `sources/*.json` 已合并，来源 ID 可解析。
- [x] facet 值 `chip: none`、`framework: n/a`、`sdkVersion: n/a`、`framework: tscircuit` 已允许。
- [x] frontmatter 不含 `updatedAt`（Blume 会拒绝未知键）；最后核对时间写在正文或来源页。
- [x] `blume validate --strict` 通过。
- [x] `blume build` 通过（52 页）。
- [x] `node scripts/check-sources.mjs` 通过（6 modules / 22 sources / 51 pages）。
- [x] `node scripts/smoke.mjs` 通过。
- [ ] 域名确定后设置 `DOCS_SITE_URL`，重建并确认 `llms.txt` / `pages.json` / MCP 无 `localhost`。
- [ ] 将 `kind: local` 来源升级为固定 Git 提交，并补齐 `stm32/bluepill-board` 的 pending 来源。
