# 归档：一次性检索（P1）已下线

> 归档日期：2026-12-03
> 原因：P1「服务端按块搜 top-5 候选 → 一次生成整份 design.yaml」在语义校验失败后重试，
> 成功率低、失败还要多花约 10 分钟（单 worker 串行会连累其他用户）。现在工具循环
> （`search_parts` / `get_part`）是唯一选型路径。

## 行为变化

| 场景 | 之前 | 现在 |
|---|---|---|
| 工具循环通过 | 用结果 | 不变 |
| 工具循环校验失败 / 超时 / 未检索 | 回退 P1 再生成一次 | **直接失败**（保留失败原因与最佳 JSON） |
| `KICAD_SPEC_AGENT=0` | 走 P1 | 回退写死目录 `catalog` |
| KiCad 库未安装 | 走 P1（通常也搜不到） | 回退 `catalog`（`autonomous` 模式下直接报错） |

## 被删除的代码（如实恢复用）

### 1) `src/hardware/kicadSpecPlan.ts`

```ts
export interface BlockCandidates {
  block: FunctionalBlock;
  candidates: PartCandidate[];
}

const CANDIDATES_PER_BLOCK = 5;
const MAX_PINS_IN_PROMPT = 24;

/** 逐功能块检索；命中为空时退化成用功能块名再搜一次（类别词更可靠） */
export function searchBlocks(blocks: FunctionalBlock[]): BlockCandidates[] {
  return blocks.map((block) => {
    let candidates = searchPartCandidates(block.query, {
      limit: CANDIDATES_PER_BLOCK,
      minPins: block.minPins,
    });
    if (!candidates.length && block.block) {
      candidates = searchPartCandidates(block.block, {
        limit: CANDIDATES_PER_BLOCK,
        minPins: block.minPins,
      });
    }
    return { block, candidates };
  });
}

export function renderCandidates(
  results: BlockCandidates[],
  domain: DesignDomain = "low-voltage",
): string {
  const lines: string[] = ["可用候选器件（libId 必须原样照抄；引脚号必须用下面列出的）：", ""];
  let index = 0;
  for (const { block, candidates } of results) {
    if (!candidates.length) {
      lines.push(`【${block.block}】${block.need} —— 库里没有检索到合适器件`);
      lines.push("");
      continue;
    }
    for (const candidate of candidates) {
      index += 1;
      const pins = candidate.pins.slice(0, MAX_PINS_IN_PROMPT).map((pin) => `${pin.number} ${pin.name}`.trim());
      const more = candidate.pins.length > MAX_PINS_IN_PROMPT ? ` …共 ${candidate.pinCount} 脚` : "";
      lines.push(
        `[${index}] ${candidate.libId}  |  ${candidate.description || candidate.name}  |  pins: ${pins.join(", ")}${more}`,
      );
    }
    lines.push("");
  }
  lines.push(
    `通用件（可直接使用，引脚/封装服务端回填）：${genericPartLibIds(domain).join("、")}`,
  );
  return lines.join("\n");
}

export function buildAutonomousDesignPrompt(
  results: BlockCandidates[],
  domain: DesignDomain = "low-voltage",
): string {
  const mains = domain === "mains";
  return [
    "你是资深硬件工程师，负责把需求整理成 Traceforge/KiCad 的 design.yaml 数据。",
    "只输出一个 JSON 对象，不要 Markdown、不要解释：",
    '{"name":"board-name","board":{"width":80,"height":60,"layers":2,"thickness":1.6,"corner_radius":2,"ground_plane":"GND","margin":3},',
    ' "power_nets":["+5V","VCC","GND"],"net_classes":{"Power":{"nets":["+5V","VCC"],"track_width":0.8}},',
    ' "parts":[{"ref":"U1","libId":"RF_Module:ESP32-S3-WROOM-1","value":"ESP32-S3-WROOM-1","pins":{"1":"GND","2":"+3V3"},"nc":["5"]}]}',
    "",
    "硬性规则：",
    "- 每个 part 的 libId 必须从下面候选或通用件里原样照抄，禁止写其它 symbol / footprint；",
    "- 不要输出 footprint 字段，服务端会按库回填；",
    "- pins 的键必须是该器件候选里列出的引脚号，值是网络名；未连接的引脚放进 nc；",
    "- 每条 net 至少 2 个引脚；",
    mains
      ? "- 电源网写 +24V / +12V / GND / PE 这类真实轨名并放进 power_nets，不要硬套 +5V/+3V3；"
      : "- 电源网只用上面列的 +5V/VCC/+3V3/GND；",
    mains
      ? "- 需求里的输入端保护、整流滤波、隔离变压器、光耦+基准反馈、输出整流滤波、端子等功能块都要落到具体器件上；"
      : "- 需求里的屏幕/麦克风/舵机/锂电/触摸等功能块都要落到具体器件上；USB 输入用 Connector:USB_C_Receptacle_USB2.0_16P，舵机接口用 Motor:Motor_Servo，不要用普通排针代替；",
    "- 最多 48 个器件；同等功能优先选引脚少、外围简单的候选，便于布线与 DRC 通过；",
    mains
      ? "- 板框严格按需求给的上限（例如 50x50），不要自动放大；放不下时精简外围元件；"
      : "- 器件 ≥28 个时板框用 100x80，否则 80x60；",
    "- 必须输出 parts 数组：即使候选与需求有差异（例如只有 0.91 寸屏、只有某型号充电 IC），也要先给出可编译的初版，把差异写进 value 或省略该细节；不允许输出 blockers / status / hardware_plan / enclosure / firmware 等字段；",
    "",
    ...boardRulesLines(domain),
    "",
    renderCandidates(results, domain),
  ].join("\n");
}
```

> 恢复时还需在文件头补回导入：`import { searchPartCandidates, type PartCandidate } from "./kicadPartSearch";`
> 和 `import { genericPartLibIds } from "./designDomain";`

### 2) `src/hardware/kicadSpec.ts`（`generateAutonomousSpec` 的旧兜底分支）

```ts
  const results = searchBlocks(blocks);
  const candidateCount = results.reduce((sum, item) => sum + item.candidates.length, 0);
  if (!candidateCount) return null;

  const system = buildAutonomousDesignPrompt(results, domain);
  const design = await invokeHardwareModel(
    config,
    [new SystemMessage(system), new HumanMessage(text)],
    {
      temperature: 0,
      maxTokens: 8000,
      modelCandidates: [plan.model],
      modelLabel: "kicad_spec_autonomous",
    },
  );
  return materializeDesign(
    config,
    plan.model,
    String(design.content ?? ""),
    addUsage(plan.usage, design.usage),
    blocks,
    hooks?.signal,
    (line) => specLog(hooks, line),
    domain,
  );
```

以及 catch 里原来的「不抛错、记日志后落到 P1」逻辑：

```ts
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const validationFailure = /校验失败|不是有效 JSON|缺少 name|没有连接任何引脚/.test(message);
      const reason = validationFailure
        ? `器件选型结果未通过校验，回退一次性检索：${message}`
        : `工具循环不可用，回退一次性检索：${message}`;
      console.warn(`[kicad-spec] ${reason}`);
      specLog(hooks, reason);
    }
```

## 如果以后想恢复

1. 把上面的 `searchBlocks` / `renderCandidates` / `buildAutonomousDesignPrompt` 放回 `kicadSpecPlan.ts`（含导入）；
2. 在 `generateAutonomousSpec` 的 catch 里恢复「不抛错」的分支，并在函数末尾接回 P1 生成块；
3. 注意：恢复后要重新跑 `tests/kicad-spec-autonomous.test.ts` 与域（domain）相关测试（原测试已删除/改写）。
