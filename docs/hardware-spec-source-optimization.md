# 硬件 Spec 生成规则与器件目录：数据外置方案

> 对象：AI 生成硬件设计的 Spec（`design.yaml`）。
> 现状代码：[`src/hardware/kicadSpec.ts`](../src/hardware/kicadSpec.ts#L6-L98) 的 `KICAD_SPEC_SYSTEM_PROMPT`。
> 配套文档：[器件目录的数据来源](hardware-spec-catalog-sources.md)（哪些能自动派生、用哪个库、许可怎么处理）。

## 1. 现状与问题

现在「Spec 生成规则 + 器件目录」是一段 91 行、约 3.4k 字符的模板字符串，直接写在 `kicadSpec.ts` 里：

| 内容 | 位置 | 形态 |
| --- | --- | --- |
| YAML 结构示例 | [L10-L35](../src/hardware/kicadSpec.ts#L10-L35) | 字符串 |
| 7 类器件目录（symbol / footprint / pin / nc / 板框下限） | [L37-L71](../src/hardware/kicadSpec.ts#L37-L71) | 字符串 |
| 硬性规则（只能用目录内器件、引脚必须列全、电源网络命名、去耦、LED 数据链、≤30 器件） | [L73-L83](../src/hardware/kicadSpec.ts#L73-L83) | 字符串 |
| 输出格式校验 | [L136-L139](../src/hardware/kicadSpec.ts#L136-L139) | 仅校验存在 `name:` / `parts:` |

**这个设计当初是合理的**：白名单 = 可复现、可控成本、模型不会瞎编料号。所以优化目标不是"取消白名单"，而是**把白名单变成数据 + 让校验确定性化**。

它带来的具体问题：

1. **改一个器件要发版**：想加 SHT30/DHT20/蜂鸣器，必须改代码 → 提交 → 部署 → 重启。运营/硬件同事无法自助。
2. **规则与校验脱节**：提示词要求"每个器件引脚必须列全、只能用目录内 symbol"，但生成本身不校验，只能等 Traceforge 编译报错或 DRC 兜底，一轮编译 20–40 秒 + 一次模型修复（token 白烧）。
3. **无法按产品/客户差异化**：不同产品线（消费级/工业级）想给不同器件集与不同板框规则，现在只能全局一套。
4. **排查困难**：某次生成用了哪版目录、哪版规则，`usage_json` 里看不出来，出问题无法回溯。

## 2. 目标

| # | 目标 | 验收方式 |
| --- | --- | --- |
| G1 | 器件目录成为数据，后台可增删改，**保存即生效，无需发版/重启** | 后台加 1 个器件 → 下一次生成能用上 |
| G2 | 生成前做**确定性校验**，不合法直接进修复，不再等编译 | 故意写错 symbol，第一轮就返回校验错误而不是编译错误 |
| G3 | 行为可回退：DB 空表/异常时用内置快照，结果与今天一致 | 清空目录表，生成的 prompt 与当前逐字一致 |
| G4 | 可追溯：每次生成记录目录版本 | `usage_json.catalogVersion` 可查 |
| G5 | 提示词体积不失控 | 同等需求下 prompt token 增幅 ≤ 10% |

非目标：不做任意型号/真实库存/价格采购；不让模型自由发挥料号（那会重新引入幻觉）。

## 3. 方案对比

| 方案 | 做法 | 优点 | 缺点 | 结论 |
| --- | --- | --- | --- | --- |
| **A. 内置快照 + DB 覆盖**（推荐） | 代码里保留结构化 `DEFAULT_SPEC_CATALOG`（纯 TS 常量，非字符串）；DB 表 `hardware_spec_parts` 非空时覆盖/追加；60s 内存缓存 + 保存即刷新 | 零数据也不坏；后台自助；与现有 `hardware_settings` / `module_chips` 的读取模式一致 | 需要一套 CRUD + 后台页 | ✅ 主线 |
| B. 纯 DB 驱动（一步到位） | 删掉内置目录，全部来自 DB + 迁移脚本初始化 | 最彻底 | 空表/迁移失败 = 全线不可用；回滚要重新灌数据 | ⚠️ 仅作为 A 的后续收敛 |
| C. 文件驱动（`data/spec-catalog.yaml`） | 目录放运行时文件，运维改文件 | 私有化部署友好、可进 git | 多实例要共享存储；改配置仍需 SSH；无审计 | 作为导出/备份格式，不做主存储 |

推荐 **A**，并把 C 的 YAML 作为"导出/导入快照"能力（既满足审计，也方便迁移）。

## 4. 推荐方案设计

### 4.1 数据模型（`src/db/connection.ts` 里加 `CREATE TABLE IF NOT EXISTS`，与现有迁移风格一致）

```sql
CREATE TABLE IF NOT EXISTS hardware_spec_parts (
  id            BIGINT AUTO_INCREMENT PRIMARY KEY,
  kind          VARCHAR(32)  NOT NULL,          -- mcu / usb / power / level / passive / switch / connector / sensor
  name          VARCHAR(120) NOT NULL,          -- 展示名：ESP32-S3-WROOM-1U（外部天线）
  symbol        VARCHAR(160) NOT NULL,          -- RF_Module:ESP32-S3-WROOM-1
  footprint     VARCHAR(160) NOT NULL,          -- RF_Module:ESP32-S3-WROOM-1U
  value_example VARCHAR(160) NULL,              -- ESP32-S3-WROOM-1U-N16R2
  pins_json     JSON NOT NULL,                  -- {"1":"GND","2":"+3V3"}，多单元用 {"A1":"GND"}
  nc_json       JSON NULL,                      -- ["5","6",...]（可空 = 除 pins 外全 nc）
  min_board_w_mm INT NULL, min_board_h_mm INT NULL,
  notes         VARCHAR(500) NULL,              -- 板框/布线约束等给模型看的补充
  keywords      VARCHAR(255) NULL,              -- 预筛用：wifi,usb,led...
  enabled       TINYINT(1) NOT NULL DEFAULT 1,
  priority      INT NOT NULL DEFAULT 100,
  sort_order    INT NOT NULL DEFAULT 0,
  version       INT NOT NULL DEFAULT 1,         -- 每次保存 +1，写进生成日志
  created_at / updated_at
  UNIQUE KEY uk_part (symbol, footprint)
);

-- P2 才需要：规则文本模板化
CREATE TABLE IF NOT EXISTS hardware_spec_rules (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  scope VARCHAR(32) NOT NULL DEFAULT 'global',  -- global / product:<id>
  title VARCHAR(120) NOT NULL,
  body  TEXT NOT NULL,                          -- 提示词片段（纯文本）
  sort_order INT NOT NULL DEFAULT 0,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  version INT NOT NULL DEFAULT 1
);
```

`pins_json` 是**启用硬门槛**：保存时校验 `pins_json` + `nc_json` 是否覆盖该 symbol 的全部引脚（引脚数从 KiCad 库读，见 4.5），不覆盖不允许 `enabled=1`——否则模型必写漏，编译必挂。

### 4.2 新的生成流水线

```
需求文本
  → buildSpecPrompt(catalog)         // 由数据渲染提示词（结构不变）
  → LLM → design.yaml
  → validateSpec(yaml, catalog)      // 新：确定性校验，不调模型
        ├─ 通过 → 编译（Traceforge）→ ERC/DRC → 通过则保存
        └─ 不通过 → repairKicadSpec(把校验错误当报告喂回，≤2 轮) → 再校验 → 编译
```

- 校验项（全部可测、无模型参与）：
  1. `parts[].symbol` / `footprint` 必须命中目录（`symbol` 可复用、`footprint` 必须对应）；
  2. 每个 part 的 `pins` + `nc` 覆盖该 symbol 全部引脚；
  3. 器件数 ≤ 目录规则里的上限（默认 30）；
  4. 板框 ≥ 目录中该器件的 `min_board_*`；
  5. 电源网络只用 `+5V / VCC / +3V3 / GND`；`parts` 非空。
- 收益：**省掉一轮 20–40 秒的编译 + 一次修复 token**；错误信息对模型更明确（"U1 缺 pin 5-26" 比 DRC 的 `unconnected` 好懂）。

### 4.3 代码改动清单

| 文件 | 改动 |
| --- | --- |
| `src/hardware/specCatalog.ts` | **新增**。`HardwareSpecPartDef` 类型 + `DEFAULT_SPEC_CATALOG`（把现在字符串里的 7 类器件转成结构化常量）+ `renderSpecPrompt(catalog)`。`KICAD_SPEC_SYSTEM_PROMPT` 改为 `renderSpecPrompt(DEFAULT_SPEC_CATALOG)`，保证输出与现在逐字一致（用快照测试锁住）。 |
| `src/db/hardwareSpecParts.ts` | **新增**。`listSpecParts()` / 同步缓存 `getSpecCatalogSync()` / `refreshSpecCatalog()`；仿 [`hardwareSettings.ts`](../src/db/hardwareSettings.ts#L46-L75) 的进程内缓存模式。 |
| `src/hardware/specValidate.ts` | **新增**。`validateSpec(yaml, catalog)` 返回 `{ ok, errors[], warnings[] }`；复用刚加的 [`specSummary.ts`](../src/hardware/specSummary.ts) 解析 YAML。 |
| `src/hardware/kicadSpec.ts` | 只保留"取目录 → 渲染 → 调模型 → 校验"；删除内联器件清单（迁到 `specCatalog.ts`）。 |
| `src/hardware/kicadAuto.ts` | 在 `compile` 之前插入 `validate` 阶段；校验失败走 repair（带上 errors）；`onPhase` 增加 `"validate"`。 |
| `src/server/routes/hardwareSpec.ts` | **新增**。目录 CRUD + 导入导出 JSON/YAML + `POST /:id/validate-symbol`（查 KiCad 库）。 |
| `frontend/src/views/admin/HardwareSpecCatalogView.vue` | **新增**。列表（按 kind 分组）+ 编辑抽屉 + 启停/排序 + "从 KiCad 库校验" + 导出。 |
| `src/db/connection.ts` | 建表 + 默认目录灌入（`INSERT IGNORE`，只灌一次，之后以 DB 为准）。 |
| `tests/kicad-spec-catalog.test.ts` | 快照测试（渲染结果 == 现行常量）、校验器单测、空表回退到内置目录。 |

### 4.4 提示词渲染示例

```ts
// specCatalog.ts
export function renderSpecPrompt(catalog: SpecCatalog): string {
  const groups = groupBy(catalog.parts, (p) => p.kind);
  return [
    HEADER,                                      // 角色 + YAML 结构示例（固定）
    "可用器件目录（symbol / footprint / pin 定义必须原样使用）：",
    ...groupedLines(groups),                     // 按 kind 分组，保持现有编号风格
    RULES,                                       // 硬性规则（P1 仍为常量，P2 可模板化）
    `目录版本：${catalog.version}`,              // 便于事后回溯
    "用户需求：",
  ].join("\n");
}
```

### 4.5 控制提示词膨胀（G5 的关键）

器件从 7 类涨到 50 个后，全量塞提示词会让 token 翻倍、模型注意力分散。做法：

1. **按需预筛**：`pickParts(catalog, requirement)` 用 `keywords` 打分（与 [`capabilityCatalog.ts`](../src/server/services/capabilityCatalog.ts) 的 scoring 同一套思路），只把命中的 + 始终保留的基础件（R/C/LED/排针）写进 prompt；
2. **每类上限**：如 passive ≤ 8、connector ≤ 6，超出按 `priority` 截断；
3. **编译前仍用全量目录校验**（预筛只影响提示词，不影响白名单）；
4. 实测基线：现有 `KICAD_SPEC_SYSTEM_PROMPT` 为 3400 字符 / 91 行（不含需求文本），目标"筛选后 ≤ 1.15 倍"。

## 5. 分期与工时

| 期 | 内容 | 工时 | 可独立上线 |
| --- | --- | --- | --- |
| **P0** | 抽 `specCatalog.ts`（结构不变）+ `specValidate.ts` + 校验前置于编译 + 快照测试 | 0.5–1 天 | ✅ 纯重构 + 质量提升，无数据迁移 |
| **P1** | 建表 + CRUD + 后台页 + 预筛 + `catalogVersion` 落日志 + 空表回退；器件来源按 [数据来源方案](hardware-spec-catalog-sources.md) 从 KiCad 官方库自动派生（默认 `enabled=0` 待审核）。**已落地**：表、导入/CRUD 接口、后台「器件目录」页、试跑门禁（编译 + DRC 通过才可启用）、提示词第 8 组（只增不减）；**待做**：按需求预筛、`catalogVersion` 写进生成日志、用 DB 完全替换内置 7 组 | 3–5 天 | ✅ 数据外置主目标（部分） |
| **P2** | 规则模板化（`hardware_spec_rules`，发布/回滚）+ 回归样例集（固定 3–5 个需求，比对 ERC/DRC 通过率与 token）+ 从 KiCad 官方库扫描候选件人工审核入库 | 1–2 周 | ✅ 质量与运营效率 |

**建议顺序**：P0 先做（风险最低、马上减少一轮编译和一次修复），P1 再看运营需求。P0 失败也能无条件回退——它不改变提示词内容。

## 6. 验收标准

1. 后台新增 SHT30（symbol/pin 填全）→ 不重启、不发版，生成一块带该器件的板子并通过 ERC/DRC；
2. 手工把某器件 `footprint` 写成不存在的库名 → **生成阶段**报"目录校验失败：未知 footprint"，而不是编译报错；
3. 目录表清空 → 提示词与今天逐字一致（快照测试），生成行为不变；
4. 相同需求，prompt token 增幅 ≤ 10%，ERC/DRC 一次通过率不下降（用 P2 的样例集回归）；
5. `hardware_generation_logs.usage_json` 可查到 `catalogVersion` / `catalogHash`。

## 7. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 模型质量因提示词结构变化而退化 | P0 用快照测试锁死"渲染 == 现行文本"；P1 正式切换前用样例集 A/B |
| 目录膨胀 → token 涨、选型发散 | 预筛 + 每类上限；超限只进校验白名单不进提示词 |
| 空表/脏数据导致全线不可用 | 内置快照兜底 + `enabled=1` 前强制引脚全覆盖校验 + 导入时整体校验 |
| 多实例缓存不一致 | 保存后 `refreshSpecCatalog()`；再叠加 60s TTL；不依赖启动时一次性加载 |
| 器件定义与 KiCad 版本不匹配 | 后台保存时调用 KiCad 库检查 symbol/footprint 是否存在（`symbols/*.kicad_sym`、`footprints/*.kicad_mod`，见 [`generate.py`](../deploy/kicad-generator/generate.py#L62-L75)）；部署时把 KiCad 版本写进镜像标签 |
| 回滚麻烦 | 每次保存写 `version`；提供导出 JSON 快照 + "恢复内置目录"按钮；P2 规则表同样发布/回滚 |

## 8. 低成本、可先做的 5 项（不改架构）

1. **校验前置**（P0 的第一半）：即使目录还硬编码，先把 `validateSpec` 加到编译前；
2. **目录版本号写日志**：现在 `usage_json` 已有 attempts，加一个 `catalogVersion` 不费力；
3. **后台只读目录页**：先把内置 7 类器件做成只读展示，让运营看到"能选什么"，收集缺口需求再决定 P1 范围；
4. **快照测试**：`renderSpecPrompt(DEFAULT) === KICAD_SPEC_SYSTEM_PROMPT`，为后续改动兜底；
5. **单点扩件**：短期若要加器件，按"先改 `specCatalog.ts` 常量"的方式集中改动，避免有人又往提示词里手写一行。

## 9. 不建议的做法

- ❌ 让模型在 Spec 阶段联网查料号/价格/库存：不可复现、易幻觉、每次结果不同，还会拖慢生成（编译 20–40s 已经是用户耐心的上限）。
- ❌ 直接放开"任意 KiCad 库器件"：引脚定义、板框下限、去耦要求都没人给，DRC 会大面积失败，修复轮次和 token 成本不可控。
- ❌ 把整段提示词做成后台自由文本框：规则一改就可能与校验器不一致，必须"提示词片段 + 对应校验规则"成对维护。
