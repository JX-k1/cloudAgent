# 器件目录的数据来源：外部库能替我们做多少人工

> 承接 [hardware-spec-source-optimization.md](hardware-spec-source-optimization.md)（目录外置方案）。
> 本文回答：能不能不再手填器件，直接对接一个"稳定且准确"的线上库。

## 0. 结论

先拆开"人工维护一个器件"到底在维护什么：

| 要维护的内容 | 能不能自动拿到 | 来源 |
| --- | --- | --- |
| symbol id、footprint id | ✅ 能 | KiCad 官方库的 symbol 属性 / footprint 目录 |
| 引脚号集合（pins / nc 覆盖率） | ✅ 能 | `.kicad_sym` 里机械抽取（含 `extends` 派生符号） |
| 同一器件的别名、KiCad 版本改名 | ✅ 能 | 库内 Alias + 命名的规范化匹配 |
| **板框下限、去耦要求、哪个脚接哪个网** | ❌ 不能 | 设计知识，只能人工/模板 |
| 价格、库存、生命周期 | ⚠️ 需供应商数据 | Octopart/Nexar、LCSC 等，**不进 prompt** |

也就是说：**录入工作量（80%）可以自动化，设计意图（20%）不行**。所以"接一个线上库"的正确目标不是"全自动生成目录"，而是"把候选发现 + 引脚/封装提取自动化，人只做审核和 1–2 行设计提示"。

推荐组合：**KiCad 官方库做"准"，供应商数据只做"供"**。

## 1. 已实测：本机 KiCad 10 官方库能覆盖现有 7 类器件

新增探针 [`scripts/kicad-catalog-probe.ts`](../scripts/kicad-catalog-probe.ts)（`npm run kicad:catalog-probe`），把提示词里的 15 个 symbol/footprint 逐一对照已安装的 KiCad 官方库：

```
ok   ESP32-S3-WROOM-1   pins= 41  RF_Module:ESP32-S3-WROOM-1
ok   ESP32-S3-WROOM-1U  pins= 41  RF_Module:ESP32-S3-WROOM-1
ok   USB-C 16P          pins= 17  Connector:USB_C_Receptacle_USB2.0_16P
ok   3.3V LDO           pins=  5  Regulator_Linear:AP2112K-3.3   （extends AP2204K-1.5）
ok   74AHCT1G125        pins=  5  74xGxx:74AHCT1G125            （extends 74LVC1G125）
ok   电阻/电容/LED/保险丝/TVS/按键/排针/测试点 ...
合计 15 项，失败 0 项
```

两个必须知道的坑（第一版探针就踩到了）：

1. **派生符号 `extends`**：`AP2112K-3.3` 只是 `extends "AP2204K-1.5"` + 改属性，**引脚定义在父符号上**；直接抽当前 symbol 会得到 0 引脚。官方库里这类派生符号非常多（稳压器、74 系列、运放变体），自动抽取必须沿 `extends` 链解析（探针已实现，深度上限 5）。
2. **`design.yaml` 的 `pins` 是「引脚号 → 网络名」**，不是「引脚名 → 网络」。所以自动派生只需要**引脚号集合 + 类型**，不依赖引脚名——这反而降低了自动化难度（引脚名是各家最不统一的字段）。

另外：KiCad 10 的 git 仓库把 symbol 库改成了**未打包**的 `.kicad_symdir/` 目录结构（[kicad-symbols README](https://gitlab.com/kicad/libraries/kicad-symbols/-/raw/master/README.md)），安装版是打包的 `.kicad_sym`。采集器两种都要支持。

## 2. 候选数据源评估

评估维度只有 4 个字段（symbol、footprint、引脚号、可选板框），所以"准确"= 是否经 KLC 审核 + 引脚号是否完整；"稳定"= 版本是否可锁定、接口是否可依赖。

| 来源 | 提供什么 | 覆盖 | 准确度 | 稳定性 | 许可 | 适合我们吗 |
| --- | --- | --- | --- | --- | --- | --- |
| **KiCad 官方库**（[GitLab](https://gitlab.com/kicad/libraries/kicad-symbols) / GitHub 镜像） | symbol + footprint + 3D，KLC 审核，按版本发布 | 标准件/国际品牌为主，ESP32 等模组有 | 高 | **高**（git 版本化、可按 KiCad 版本锁快照） | [CC-BY-SA 4.0 + 设计例外](https://www.kicad.org/libraries/license/) | ✅ **主源** |
| **Digi-Key 原子库**（[GitHub](https://github.com/Digi-Key/digikey-kicad-library)） | 带料号的 symbol+footprint | 中等，偏 Digi-Key 在售 | 高 | 中 | KiCad 官方页称"类似官方库" | ✅ 补充源（需核对许可） |
| **LCSC / EasyEDA**（[easyeda2kicad](https://pypi.org/project/easyeda2kicad/)） | LCSC 料号 → symbol/footprint/3D | **广，国产料号强** | 中（作者明确"不保证正确，需复核"） | 中低（社区工具、数据随 EasyEDA 变动） | 工具 AGPL-3.0；数据受 EasyEDA/LCSC 条款约束 | ⚠️ 只做 Tier 2，必须审核 |
| SnapEDA / SnapMagic | 商业符号库，有 API | 广 | 高 | 中（商业服务） | 条款限制再分发，需商务确认 | ⚠️ 可选，不进关键路径 |
| SamacSys / Component Search Engine | 商业库，社区有 JSON API 封装 | 广 | 高 | 中 | 商业授权 | ⚠️ 可选 |
| Ultra Librarian | 商业库，按厂商合作分发 | 广 | 高 | 中 | 商业授权 | ⚠️ 可选 |
| Octopart / Nexar | **元数据**：价格、库存、生命周期 | 极广 | 高（元数据） | 高（付费 API） | 商业 API | ❌ 不提供模型，只用于选型展示 |
| PCB Libraries | 桌面工具导封装 | 中 | 高 | — | 商业 | ❌ 不适合服务端 |

**判断**：能同时满足"稳定、准确、许可清晰、可离线、可版本锁定"的只有 **KiCad 官方库**。这也解释了为什么现在的硬件链本来就是围绕 KiCad 官方库符号名设计的——只是把目录手抄进了提示词。

## 3. 推荐架构：三层来源 + 一份快照

```text
Tier 0  内置快照（代码常量）        空数据兜底，保证"清空 = 行为不变"
Tier 1  KiCad 官方库（自动派生）    标准件，只读，按 KiCad 版本打快照
Tier 2  curated 自建库（人工审核）  官方库没有的：国产模组、特定传感器、JLC 基础库
```

数据库表（沿用 [方案文档](hardware-spec-source-optimization.md) 的 `hardware_spec_parts`）增加来源字段：

```sql
source        VARCHAR(16)  NOT NULL,   -- builtin / kicad / digikey / lcsc / manual
source_ref    VARCHAR(160) NULL,       -- lib_id 或 LCSC C 号
source_version VARCHAR(64) NULL,       -- kicad-10.0.4 / easyeda2kicad-1.0.1
license       VARCHAR(64)  NULL,       -- CC-BY-SA-4.0 / AGPL-3.0 / commercial
imported_at   DATETIME     NULL,
verified_at   DATETIME     NULL,       -- 通过编译 + ERC/DRC 试跑的时间
```

关键设计：**"库里存在" ≠ "启用"**。Tier 1 采集进来的器件默认 `enabled=0`（候选），启用门槛是：编译能过 + ERC/DRC 能过 + 有板框下限 + 有 1 条设计提示。这条规则同时解决了提示词膨胀和选型发散。

## 4. 自动派生流水线（P0 已实现）

```text
scan → search → extract → validate → snapshot → publish
```

| 步骤 | 做法 | 实现位置 |
| --- | --- | --- |
| scan | 读安装目录的打包 `.kicad_sym`，或 v10 git 的 `.kicad_symdir` 目录 | [`kicadLibrary.ts`](../src/hardware/kicadLibrary.ts) `scanSymbolBlocks()` |
| search | 按名称/描述/关键词离线检索全库（234 MB / 223 个库，约 6 秒） | `KicadLibrary.search()`（语义同 traceforge `search_symbols`） |
| extract | 抽引脚（flatten `extends`）+ 默认 footprint | `KicadLibrary.read()` / `resolveFootprint()`（含 KiCad 改名反查） |
| validate | 引脚号唯一、footprint 文件存在、库版本匹配 | `scripts/kicad-catalog-probe.ts`（守门）+ ingest 的 `missing` 列表 |
| snapshot | 导出 JSON（含 `catalogVersion` 哈希），可回滚/可做测试夹具 | `scripts/kicad-catalog-ingest.ts` |
| publish | 写 `hardware_spec_parts`（P1 才接 DB；现在输出文件） | 待 P1 |

用法：

```bash
# 从需求关键词找候选（离线，不联网）
npm run kicad:catalog-ingest -- --query "humidity sensor" --limit 10

# 指定器件抠引脚
npm run kicad:catalog-ingest -- --ids "Device:R,RF_Module:ESP32-S3-WROOM-1"

# 现有目录基线（15 项），用于回归对比
npm run kicad:catalog-ingest -- --batch

# 核对提示词目录与本地库是否一致（KiCad 升级后跑一次）
npm run kicad:catalog-probe
```

输出示例（真实运行结果）：

```text
· Sensor_Humidity:HDC1080  pins=7  footprint=Package_SON:Texas_PWSON-N6
  Low Power,High Accuracy Digital Humidity Sensor with Temperature Sensor
· Sensor_Humidity:Si7021-A20  pins=7  footprint=Package_DFN_QFN:DFN-6-1EP_3x3mm_P1mm_EP1.5x2.4mm  ⚠ extends Si7020-A20
```

快照落在 `data/kicad-catalog-ingest.json`（已 gitignore），字段：`libId / pins / pinCount / footprint / footprintHint / extends / description / keywords`，外加 `library.formatVersion` 与 `catalogVersion`（同输入两次运行哈希一致，已验证）。

**实测覆盖缺口**：KiCad 官方库有 HDC1080、Si7020/7021、CHT11、SHT1x，但**没有 SHT30**——这正是 Tier 2（LCSC/自建库）要补的部分，也说明"只用官方库"覆盖不了全部选型。


`search_symbols()` 这一步很关键：**候选发现也不需要联网**。用户说"加个温湿度传感器"，直接从官方库里搜 `humidity sensor` 就能列出候选（SHT30、HDC1080 等），再人工点"收录"。全程离线、可复现、无第三方接口依赖。

## 5. 与编译链的衔接（工程上必须改的一处）

- Traceforge 的 `Libraries` 支持**多路径**并解析 `extends`（[libraries.py L39-L48](../deploy/kicad-generator/.venv/Lib/site-packages/traceforge/kicad/libraries.py#L39-L48)、[L370-L371](../deploy/kicad-generator/.venv/Lib/site-packages/traceforge/kicad/libraries.py#L370-L371)），`generate(..., libraries=...)` 可注入自定义库（[generate.py L1781-L1788](../deploy/kicad-generator/.venv/Lib/site-packages/traceforge/design/generate.py#L1781-L1788)）。
- 现在的 [`generate.py`](../deploy/kicad-generator/generate.py#L255-L269) 只通过环境变量传**单个** `KICAD10_SYMBOL_DIR` / `KICAD10_FOOTPRINT_DIR`。接 Tier 2 时要改成构造 `Libraries(symbol_paths=[curated, *official], footprint_paths=[...])` 再传给 `generate()`，否则自定义库里的器件编译时会找不到。
- 自定义库目录（`.kicad_sym` + `.pretty`）需要随镜像分发。若用 LCSC 通道，产物就是这个目录。

## 6. 许可与合规（上线前必须定，不能事后补）

| 内容 | 风险 | 建议 |
| --- | --- | --- |
| KiCad 官方库 | CC-BY-SA 4.0 **+ 设计例外**：用库生成的设计不受影响；但**再分发库集合**要同许可 + 署名（[官方说明](https://www.kicad.org/libraries/license/)） | 服务端自用没问题；若把 `.kicad_sym` 打包给用户/连接器，要附许可与署名 |
| 生成产物（project.zip 内含 KiCad 嵌入的符号） | 属于"generated files"，官方明确豁免 | 可直接给用户下载 |
| easyeda2kicad | AGPL-3.0；链接/修改会触发开源义务 | 以**独立 CLI 子进程**调用，不 vendored、不改源码；产物入库前人工审核 |
| LCSC/EasyEDA 数据 | 受其站点条款约束，批量抓取有风险 | 只按需转换单个料号，不批量镜像；上线前法务确认 |
| SnapEDA/SamacSys/UltraLibrarian | 条款通常禁止把模型再分发 | 只在不落库、仅"用户自选下载"的场景用；否则需商业合同 |

## 7. 分期与验收

| 期 | 内容 | 工时 | 验收 |
| --- | --- | --- | --- |
| ~~P0~~ ✅ 已完成 | 探针升级为 ingest：`search → extract → snapshot`，只做 KiCad 官方库，输出 JSON 基线 + 单测（[`kicadLibrary.ts`](../src/hardware/kicadLibrary.ts)、[`kicad-catalog-ingest.ts`](../scripts/kicad-catalog-ingest.ts)、[`kicad-library.test.ts`](../tests/kicad-library.test.ts)） | 已完成 | 给定"温湿度传感器"，能离线列出候选并导出 pins，无需人填 ✅ |
| ~~P1~~ ✅ 已完成 | 表 `hardware_spec_parts` + CRUD/导入接口 + 后台「器件目录」页 + 启用后写进提示词第 8 组（[`hardwareSpecParts.ts`](../src/db/hardwareSpecParts.ts)、[`hardwareSpecParts` 路由](../src/server/routes/hardwareSpecParts.ts)、[`HardwareSpecPartsView.vue`](../frontend/src/views/admin/HardwareSpecPartsView.vue)） | 已完成 | 导入快照 → 启用 → 下一次生成生效 ✅ |
| ~~P1.5~~ ✅ 已完成 | **试跑门禁**：单器件最小板编译 + DRC 校验，通过（`verify_status=ok`）才允许启用；未通过禁止启用（`force=true` 留运维应急）（[`specPartVerify.ts`](../src/hardware/specPartVerify.ts)、`POST /api/admin/hardware-spec-parts/:id/verify`） | 已完成 | 未过 DRC 的器件不能启用 ✅ |
| ~~P2~~ ✅ 已完成（通道 + 一键拉取） | LCSC/自建库走「额外库目录」：默认 `data/kicad-curated/`，或 `KICAD_EXTRA_LIB_DIRS` 指定多个；识别 `LCSC Part` 属性记为 `source=lcsc`，编译链（Traceforge）一并加载这些目录；后台「按料号拉取」直接调 `easyeda2kicad` 转换并导入。**待做**：生命周期/库存展示 | 已完成 | 转换出的器件可检索、可试跑、可生成 ✅ |

> 注：本文的 P0（目录 ingest）与[方案文档](hardware-spec-source-optimization.md)的 P0（Spec 规则外置）是两条并行线，互不依赖。

### P1 的实现要点

- **表结构**：`hardware_spec_parts`（`lib_id` + `footprint` 唯一），带 `source / source_ref / source_version / license / catalog_version`，满足追溯与许可合规；迁移在 `ensureHardwareSpecPartsTable()` 里，启动时自动建表。
- **三条录入路径**（后台「器件目录」页）：
  1. **从 KiCad 库导入**：`GET /library/search` 离线检索 → 勾选 → `POST /library/import`（后端直接读服务端 KiCad 库，不需要本地跑脚本）；
  2. **手工新增/编辑**：填 symbol/footprint/引脚行，适合无默认封装的器件和自建器件（`POST/PUT`）；
  3. **粘贴快照**：服务端没有 KiCad 库时用 `POST /import` 接收 ingest JSON。
  三条路径导入的都是候选（`enabled=0`），启用统一走试跑门禁。
- **接口**：`GET/POST /api/admin/hardware-spec-parts`、`PUT/DELETE /:id`、`POST /:id/verify`、`GET /library/status|search`、`POST /library/import`、`POST /import`。
- **提示词**：启用的器件渲染成「第 8 组」追加在硬性规则之前，**只增不减**；空表时提示词与改动前逐字一致（单测锁定）。先不替换内置 7 组，避免模型质量回退。
- **缓存**：生成链路同步读 `getEnabledSpecPartsSync()`，服务启动时加载、后台改动后立即刷新，不额外查库；`KicadLibrary` 进程内缓存 symbol 元数据与 block，首次检索约 6 秒、之后毫秒级。

### P1.5 的实现要点（试跑门禁）

- **试跑 = 单器件最小板**：120×100、2 层、所有引脚接 GND，调用现有 [`generateKicadPreview()`](../src/hardware/kicadPreview.ts) 走 Traceforge 编译 + `kicad-cli` ERC/DRC，产物立即删除。
- **判定口径**：器件数 ≥ 1、**DRC 错误扣除白名单后为 0**、无未连接焊盘；**ERC 不计入**。单器件板没有真实电路，任意连线都电气上说不通——实测 `AP2112K-3.3` 的 VOUT(power_out) 接 GND 会报 1 个 ERC 错误，但 DRC 干净，属接线假阳性，不能因此拦掉一个正常器件。
- **DRC 白名单**：只容忍 `malformed_courtyard`（封装外框自相交）。这是 EasyEDA→KiCad 转换库的高频问题——实测 LCSC `C2040`（RP2040）的 LQFN-56 封装报 4 个该错误，不影响生成与布线，但会让用户在 KiCad 里看到 DRC 提示；其余错误（短路、间距、未连接）照拦，被容忍的数量会记录在 `verify_metrics_json.toleratedDrc`。
- **门禁位置**：`PUT /api/admin/hardware-spec-parts/:id` 里，`enabled=true` 且 `verify_status !== 'ok'` 返回 409；`force=true` 留给运维应急。新建器件一律 `enabled=0`。
- **重验策略**：重新导入快照会把 `verify_status` 重置为 `unknown`（定义可能变了），强制重验。
- 新增四列：`verified_at / verify_status / verify_error / verify_metrics_json`。

实测（本机 KiCad 10 + Traceforge）：

| 器件 | ERC | DRC | 未连接 | 结论 |
| --- | --- | --- | --- | --- |
| `Sensor_Humidity:HDC1080` | 0 error / 4 warn | 0 / 0 | 0 | 通过 |
| `Regulator_Linear:AP2112K-3.3` | 1 error / 1 warn | 0 / 0 | 0 | 通过（ERC 为假阳性） |
| `RF_Module:ESP32-S3-WROOM-1` | 0 / 36 warn | 0 / 1 warn | 0 | 通过 |
| `easyeda2kicad:RP2040`（LCSC C2040） | 2 error / 55 warn | 4 / 1（全是 malformed_courtyard，已容忍） | 0 | 通过 |
| `easyeda2kicad:KT-0603R`（LCSC C2286） | 0 / 4 warn | 0 / 2 warn | 0 | 通过 |

> 已知限制：symbol 没有默认 footprint 的器件（如 `Connector:USB_C_Receptacle_USB2.0_16P`）无法自动试跑，需要先人工补 footprint 才能验证。

### P2 的实现要点（LCSC 通道）

不引入运行时网络依赖，走「转换好的库目录」这条路：

```bash
# 1. 服务端装一次（用户级安装即可；Windows 下用户 Scripts 目录会被自动探测）
pip install easyeda2kicad
#    也可显式指定：EASYEDA2KICAD_BIN=/opt/bin/easyeda2kicad

# 2. 服务端读取额外库：默认自动扫描 data/kicad-curated/
#    或显式指定（多个用系统路径分隔符）：KICAD_EXTRA_LIB_DIRS=/libs/a:/libs/b

# 3. 后台「器件目录 → 按料号拉取」，填 C2040 即可；也可用 CLI 手工转换
easyeda2kicad --full --lcsc_id=C2040 --output data/kicad-curated/easyeda2kicad
```

- **目录约定**：额外目录里放 `*.kicad_sym` 与 `*.pretty/`；同名库以官方目录优先（不覆盖官方库）。
- **料号识别**：`easyeda2kicad` 会写 `LCSC Part` 属性，导入时记为 `source=lcsc`、`source_ref=C 号`；检索支持按料号（`search("c2040")`）。
- **编译链**：`kicadPreview` 把 `KICAD_EXTRA_LIB_DIRS` 传给 Python，[`generate.py`](../deploy/kicad-generator/generate.py) 构造 `Libraries(symbol_paths=[官方, ...额外], footprint_paths=[...])` 交给 Traceforge（它支持多路径 + `extends` 展开）。
  已实测：把官方 `Device.kicad_sym` 复制成额外库里的 `MyLib.kicad_sym`，用 `symbol: MyLib:R` 编译 → `ok=true`，ERC 0 错误、DRC 0 错误、无未连接焊盘。
- **刷新**：`POST /api/admin/hardware-spec-parts/library/reload` 重新扫描目录，不用重启服务。
- **许可**：`easyeda2kicad` 是 AGPL-3.0——只作为独立 CLI 使用、不链接不修改；EasyEDA/LCSC 数据受其站点条款约束，批量镜像前需法务确认。

**后台「按料号拉取」**（[`lcscFetch.ts`](../src/hardware/lcscFetch.ts) + `POST /api/admin/hardware-spec-parts/lcsc/fetch`）：

1. `GET /lcsc/status` 探测 `easyeda2kicad --help`（可用 `EASYEDA2KICAD_BIN` 指定可执行文件）；
2. 逐个料号跑 `easyeda2kicad --full --lcsc_id=C2040 --output <dir>/easyeda2kicad --overwrite`
   —— `spawn` 直传参数、不走 shell，料号先过正则 `^C\d{3,12}$`；单次 ≤10 个、每个 180s 超时；
3. 转换完成后重置库单例、重新扫描，按 `LCSC Part` 找到 symbol → 解析引脚/封装 → 写入器件目录（候选，`source=lcsc`）；
4. 逐条返回结果：成功给 `lib_id`，失败给原因。

失败点与对策：没有二进制（503 + 安装提示）、联网失败（回传 stderr 尾部）、转换出的 symbol 没有 footprint（提示手工补）、
一次拉太多（前端限制 10 个）。因为仍是候选，任何质量问题都会被后面的试跑门禁拦住。

### 按需预筛（控 token）

启用器件多起来后，第 8 组会线性变长。生成前按需求文本预筛（[`selectSpecParts()`](../src/hardware/specCatalog.ts)）：

1. **打分**：型号出现在需求里 +120；名称命中词 +60；关键词 +30；描述 +12；库名 +6；
2. **预算**：默认 `maxParts=12`、`maxChars≈2600`（按渲染字符估算），超出即截断；
3. **兜底**：一个都不命中时按 `priority` 取 4 件，保证模型仍有可选器件（不会因为预筛把目录清空）；
4. 命中项按分数排序，未命中项只在兜底阶段按优先级补位。

测试覆盖：型号命中优先、关键词命中、无命中兜底、条数/字符预算、预筛后第 8 组 < 2200 字符。

## 8. 风险与对策

| 风险 | 说明 | 对策 |
| --- | --- | --- |
| 库版本漂移 | KiCad 11 改 footprint 名（如 `SOIC-8W_5.3x5.3mm` → `SOIC-8_5.3x5.3mm`） | 锁定 KiCad 版本 + `resolve_footprint_id()` 跟随 + catalog 快照/回滚 |
| 派生符号、多单元 | `extends` 已在探针解决；多单元 symbol（运放/门电路）当前 `design.yaml` 没有 unit 字段 | 只允许单单元器件入库；多单元作为后续 spec 扩展 |
| 别名 | 同一器件多个名字 | 采集时记录 canonical + alias，prompt 只写 canonical |
| 电气参数幻觉 | 库里只有"型号"，没有"参数" | 参数以 datasheet 为准，**不写进 prompt**；prompt 只给 symbol/footprint/引脚 |
| 供应链 | LCSC 料号会停产 | `lifecycle` 字段 + 定期刷新；生成不依赖在售状态 |
| 审核人力被低估 | 自动派生只省"录入"，不省"审核" | 启用门槛自动化（试跑编译 + DRC）；按品类批量审核而不是逐件 |

## 9. 一句话回答

"稳定且准确的线上库"其实是两件事：**KiCad 官方库负责"准"（KLC 审核 + 版本化）**，供应商/LCSC 负责"供"（能买到）。我们要来自动**生成目录**的只有前者；后者只做选型元数据，永远不进提示词。这样能省掉大部分录入工作，但"板框、去耦、接哪个网"这部分设计意图仍然需要人——这也是平台真正的差异点。
