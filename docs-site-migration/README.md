# 叙述型知识迁移包（docs-site-migration）

本目录是可直接并入 `JX-t11/code-documentation` 的**叙述型知识**迁移包，覆盖：

- 软件知识库 7 页
- 软件 Skill 5 页
- 平台指南 7 页
- 硬件设计说明 4 页
- 示例产品 5 页
- 4 个模块首页

芯片文档（ESP32/STM32）已经在现有文档站，**不重复迁移**；新页面通过 `/esp32`、`/stm32` 链接复用。

> 域名尚未确定：所有站内链接都使用 `/route` 相对形式，不写死域名。等最终域名确定后，只需在部署环境设置 `DOCS_SITE_URL`，再重新构建；不需要改页面内容。
>
> 源 → 目标路由的完整映射见 [`MIGRATION-MATRIX.md`](MIGRATION-MATRIX.md)。

## 1. 目录结构

```text
docs-site-migration/
├── docs/                     # 直接复制到 code-documentation/docs/
│   ├── software/
│   │   ├── index.md
│   │   ├── knowledge/*.md    # 7 页
│   │   └── skills/*.md       # 5 页
│   ├── platform/*.md         # 7 页 + index
│   ├── hardware/*.md         # 4 页 + index
│   └── examples/*.md         # 5 页 + index
├── modules/                  # 合并到 code-documentation/modules/
│   ├── software.json
│   ├── platform.json
│   ├── hardware.json
│   └── examples.json
├── sources/                  # 合并到 code-documentation/sources/
│   ├── software.json
│   ├── platform.json
│   ├── hardware.json
│   └── examples.json
├── templates/knowledge.md    # 新页面模板（可直接替换现有模板）
└── scripts/verify-migration.mjs
```

## 2. 合并步骤

### 2.1 复制页面

```bash
# 在 code-documentation 仓库根目录执行
cp -r /path/to/docs-site-migration/docs/* docs/
```

不要覆盖现有 `docs/esp32`、`docs/stm32`、`docs/index.md`、`docs/getting-started.md` 等页面。

### 2.2 合并模块与来源

- 把 `modules/*.json` 放入 `modules/`。
- 把 `sources/*.json` 放入 `sources/`。
- 本包已按 `code-documentation` 的 schema 生成：模块使用 `schemaVersion/title/sidebar`，来源使用 `schemaVersion/module/sources`（`local` 带 `sha256` 和 `note`）；frontmatter 不含 Blume 不支持的 `updatedAt`。
- 在站点导航中增加：

```text
软件知识  /software
平台指南  /platform
硬件设计  /hardware
示例产品  /examples
```

如果现有 `blume.config` 使用显式侧栏，按 `modules/*.json` 里的 `sidebar` 配置合并；如果是自动扫描，确认新模块被加载。

### 2.3 facet 兼容

本迁移包沿用现有 facets：`module / chip / framework / sdkVersion / kind / provenance / reviewStatus`。

新增页面使用了三个新值：

| facet | 新值 | 用途 |
| --- | --- | --- |
| `module` | `software`、`platform`、`hardware`、`examples` | 新增四个模块 |
| `chip` | `none` | 软件/平台类页面不绑定芯片 |
| `framework` | `n/a`、`tscircuit` | 不绑定框架；硬件页使用 tscircuit |
| `sdkVersion` | `n/a` | 不绑定 SDK 基线 |

如果 `blume.config` 对 facet 值做了白名单，需要把这三个值加入；如果没有白名单，直接构建即可。`kind` 只使用了现有值（`overview / guide / standard / example-index`），没有引入新枚举，降低构建风险。

### 2.4 域名未定时的处理

- 页面内不写 `https://<域名>`，只用 `/software/...` 这类站内路由。
- 部署环境先留空 `DOCS_SITE_URL` 也能构建；但 `llms.txt`、JSON API、MCP 的绝对链接会退回 `localhost`。
- 最终域名确定后设置：

```bash
DOCS_SITE_URL=https://<最终域名>
```

重新构建，并检查：

```bash
curl -s https://<最终域名>/llms.txt | grep -n localhost   # 应无输出
curl -s https://<最终域名>/api/docs/pages.json | grep -n localhost
```

### 2.5 校验

```bash
npm run check
npm test
npm run build
DOCS_BASE_URL=https://<最终域名> npm run test:smoke
```

另外可以运行迁移包自带的静态检查：

```bash
node docs-site-migration/scripts/verify-migration.mjs
```

它会检查：

- 每个页面的 frontmatter 是否包含必需字段；
- `sources` 引用的 ID 是否在 `sources/*.json` 中存在；
- 站内链接是否指向本包或已知现有页面；
- 是否出现 `localhost` 或未替换的域名占位符。

## 3. 内容边界

- 软件知识与 Skill 来自 `cloudAgent/src/db/softwareKnowledge.ts` 的默认种子，并做了面向页面的扩写；没有引入未经验证的第三方结论。
- 平台指南来自 `cloudAgent/readme.md` 与相关服务代码；只描述当前已实现行为，未实现的能力明确写“未实现/后续”。
- 硬件设计说明来自 `docs/hardware-reference-library.md`、`docs/hardware-reference-esp32.md`、`docs/hardware-mvp-plan.md`，保留“教学简化模板、非量产”的边界。
- 示例产品是**方案示例**，不是已量产或已硬件实测的产品；每页都标注了未验证项。
- 芯片资料不重复：示例页链接到现有 `/esp32`、`/stm32` 页面，具体引脚/版本以芯片页为准。

## 4. 来源与核验

`sources/*.json` 使用 `kind: local`，记录源文件相对路径和 SHA-256，便于在没有 Git 固定提交时也能追溯。建议后续改为 `kind: git` 并填写 40 位 `ref`。

页面默认核验状态：

| 页面 | reviewStatus | 原因 |
| --- | --- | --- |
| 软件知识/Skill | `source-checked` | 事实来自当前代码种子，已做静态核对 |
| 平台指南 | `source-checked` | 来自 readme/服务代码，已做静态核对 |
| 硬件设计说明 | `source-checked` | 来自参考库文档，保留原始验证边界 |
| 示例产品 | `needs-review` | 方案示例，未做整机编译/烧录/硬件实测 |

不要为了“看起来完成”把示例产品改成 `source-checked`；等实际验证后再升级。

## 5. 需要维护者确认

1. 最终域名（决定 `DOCS_SITE_URL`）。
2. 文档站公开还是内网/登录可见（决定 `stability` 与代理鉴权）。
3. 软件知识/Skill 由工程师 Git 维护，还是运营在后台维护（本包按 Git 维护设计）。
4. 是否保留 `chip: none / framework: n/a / sdkVersion: n/a` 这三个 facet 值，或改成站点约定的通用值。
5. 示例产品是否要配对应的 `hardware_reference_designs` 详情页；当前只链接到参考库总览，没有为每个产品单独建参考详情页。

## 6. 已在目标仓库验证

迁移包已并入 `G:\ruanjianshipengfei\ruanjian\node_work\code-documentation`：

```text
新增页面：32（software 13、platform 8、hardware 5、examples 6）
新增模块：4（software / platform / hardware / examples）
新增来源清单：4
仓库页面：51
```

已验证：

- `blume validate --strict`：通过，无断链。
- `node scripts/check-sources.mjs`：通过（6 modules / 22 sources / 51 pages；仅有既有 `stm32/bluepill-board` 的 pending 警告）。
- `blume build`：52 页构建完成。
- `node scripts/smoke.mjs`：通过，覆盖页面、Markdown、LLM 索引、MCP 4 个工具、module/framework/version/chip 筛选、中文搜索、Release 时间线。
- 中文检索抽查：`验收清单` → `/software/skills/acceptance-checklist`；`天气钟` → `/examples/esp32-weather-clock`；`参考设计` → `/hardware/reference-library`；`平台能力` → `/platform/overview`。
- 示例页 `/examples/esp32-weather-clock`：BOM/内容渲染正常，HTML 只有一个 H1（来自 frontmatter）。
- 顶部导航：Guides / 软件知识 / 平台指南 / 硬件设计 / 示例产品 / ESP32 / STM32 / Changelog。

未完成/环境限制：

- `npm test` 22/23 通过；唯一失败是既有测试在 Windows 上创建 symlink 触发 `EPERM`，与本次内容无关。
- 最终域名未定，`DOCS_SITE_URL` 仍为空；`llms.txt` / JSON API / MCP 的绝对链接目前会退回 `localhost`，域名确定后必须重建。
- 来源使用 `kind: local` + SHA-256；后续建议改为固定 Git 提交，并处理 `stm32/bluepill-board` 的 pending 来源。
