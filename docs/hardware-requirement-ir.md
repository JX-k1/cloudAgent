# 硬件需求快照 v2

## 数据流

`planFunctionalBlocks` 先通过 `kicad_plan` 获取功能块和事实，再通过 `kicad_requirement_review` 独立提取验收清单。第二次调用使用同一已选模型、独立消息上下文，只读原文，不接收首次结果或模组提示。相对 v1，每次正常规划增加一次模型调用。每个阶段格式失败最多补试一次，所有调用都记录用量。字段、引用、数量或市电归属冲突会在选型前阻断，不能回退为低压板。

[ir.ts](../src/hardware/requirement/ir.ts) 定义规划事实，决定接口实现。[inventory.ts](../src/hardware/requirement/inventory.ts) 定义主控、端口、输入输出、电池、板内稳压和板框等独立验收项。仅要求接口存在时按至少一路验收，明确数量时按原文验收。两次都遗漏的要求仍可能无法被发现。

同一轮任务复用冻结的 `RequirementIR`。选型、接线和修复提示使用 `decisionPrompt`，不把模型返回的原文引用拼入系统指令。预览电气检查使用同一设计域及接口，独立核对器件、引脚和网络。工程复核仍会收到原始需求。自动设计入口同时提供需求和 YAML 时，只将需求发往规划模型。手动提交的纯 YAML 和历史无快照预览保留兼容路径。

## 验收与阻断

[acceptance.ts](../src/hardware/requirement/acceptance.ts) 按项返回 PASS、FAIL、UNKNOWN 或 NOT_APPLICABLE。FAIL 和 UNKNOWN 均阻断验收。仅缺少证据时跳过自动改线。每次候选电路修改以及正式归档前重新核验。成功预览的 quality.json 保存验收表及快照摘要，重新打开时核对 YAML 与快照。工作台工程检查与失败任务卡片展示逐项结果。

低压侧区分数字、电池、电机和直流变换，市电侧区分电源变换、通断、采集、调功和多功能。细分类型决定规划提示及部分检查规则，底层电气检查仍保留两大隔离域。通断板不套用固定反激电源模板。市电检查涵盖端子、保护路径、隔离器件接线的部分特征，不能证明实际保护能力或满足安规。

## 规则边界

- 规划用 `power.inputs`，复核用 `powerDomains` 的 `input` 和 `battery` 项。每路保留来源、标称电压和原文依据。比较时忽略顺序，保留重复次数，禁止把电压和来源分开比较。单个 `input` 仅兼容旧数据。任一路交流市电都参与设计域判断。屏幕排母针数由 `headerPins` 和 `displayPins` 分别提取，快照继续使用 `display.size` 表示针数。
- [acceptance.ts](../src/hardware/requirement/acceptance.ts) 按直流网络去重，核对 USB 供电脚和电池端子。自动生成时，对唯一连接到受支持充电芯片电池脚、没有电压标注的双针电池端子，可补写需求中的电池标称电压。此值记录外接电池规格，无法证明电池实物、充电曲线或额定参数符合要求。已有冲突标注不改写。手动 YAML 不补标。双电源和 8P 屏幕座回归见 [hardware-dual-supply.test.ts](../tests/hardware-dual-supply.test.ts)。
- 本板直接开断市电，即使控制电源为 5 V 也进入市电检查。明确由外板处理的负载不触发市电供电规则。当前将标称超过 60 V 的非市电输入排除在低压生成路径之外。这个值是软件支持范围的保守选择，不代表电气安全认证。
- 麦克风有明确偏好时按允许的偏好选择。无偏好且允许外接时优先采用 2P。CI-03T 自动补座要求已明确通道、正负端网络和偏置电阻，且无已有咪头或冲突端子。补座后重建并重新校验。
- [ports.ts](../src/hardware/requirement/ports.ts) 按实际引脚、网络和同座参考地计数，排除已占用的烧录口。覆盖 PWM、GPIO、UART、SPI、I²C、ADC、DAC、CAN。支持多级串联电阻，识别 CI-03T 特定 UART1 电平转换网络。未建立完整的有源器件传输模型。接口额定参数缺乏证据时返回 UNKNOWN。连通性不是信号质量证明。
- [verify.ts](../src/hardware/requirement/verify.ts) 检查板框、层数、烧录接线及特定通道。多路供电按可导通的直流网络去重，内部稳压轨需有输出及负载。电压检查使用网名、端子标注和已有器件规则，不能替代量测。
- 引文存在性校验不能证明语义提取一定正确。供电、音频及接口之外的部分专项检查仍使用原有模块，例如条形板布局和部分器件可行性规则。

## P1 器件能力、拓扑与自动修复

- [器件能力表](../src/hardware/requirement/capabilities.ts) 记录 CI-03T、SU-03T、JL-17T1、ESP32-S3-WROOM-1 和 STM32F103C8T6 的已知引脚和通道。各型号只覆盖表中列出的功能。STM32 按具体物料型号和符号匹配，引脚依据见 [ST DS5319 表 5](https://www.st.com/resource/en/datasheet/stm32f103c8.pdf#page=28)。接口分配先保留烧录和屏幕资源，再核对全部需求能否同时满足。不同插座复用同一信号或定时器通道时，不重复计数。
- 低压 v2 需求可用 `powerPaths` 单独描述每个输入给主控供电或给电池充电的用途，规划和独立复核都要保留原文依据。[拓扑检查](../src/hardware/requirement/topology.ts) 从端子追踪到负载，区分直流导通、二极管方向、稳压和充电路径，检查地回路、使能、反灌风险及禁接脚。未知有源器件不按导线处理。无法证明必需路径时阻断，仍需人工核实额定值、温升和瞬态表现。
- [自动修复](../src/hardware/requirement/repair.ts) 仅用于自动生成的低压 v2 设计。已有引脚分配和网络能唯一确定接法时，可补齐缺少的外接接口或烧录测试点。遇到歧义、引脚占用或复验退步时保留原设计，不推测电源接法。手动 YAML 沿用原输入。
- [JL-17T1 天线禁布区](../deploy/kicad-generator/antenna.py) 随正面模块的位置和直角旋转更新。在全部铜层禁止走线、过孔、焊盘和覆铜，布线重试时保留避让，铺铜后核对规则区。预览保存和重开均检查 `quality.antennaZones`，缺少证据的旧预览需重新生成。禁布区覆盖封装标注的 17.6 × 6.8 mm 天线区域，周围 3 mm 净空、外壳和金属件仍需实物复核。升级 Traceforge 后应复测路由器的 `_build_fixed` 接口。

### 回归验证

在仓库根目录的 PowerShell 运行以下命令。开启 PCB 测试需配置 KiCad 生成器，会生成独立预览。MySQL 测试需要创建和清理临时库的权限。仅运行常规单元测试时可省略两项环境变量。

```powershell
node node_modules/typescript/bin/tsc --noEmit
deploy/kicad-generator/.venv/Scripts/python.exe -m unittest discover -s tests -p "test_*.py"
$env:HW_TEST_PCB = '1'
$env:HW_TEST_MYSQL = '1'
node --require dotenv/config --import tsx --test tests/hardware*.test.ts
```

[P1 回归](../tests/hardware-p1.test.ts) 覆盖错误接线和资源冲突，并使用 JL-17T 双电源、四舵机和 STM32 样板验证编译、预览重开及归档条件。样板测试使用固定输入，不能据此推算模型首次生成的成功率。

## 持久化及变更

任务使用 `result_json.requirementIR`，已有快照的预览在后端保存 `requirement.json`，不开放为下载资源。版本归档到 `spec_json.requirementIR`。修改设计时读取当前版本快照、工程与本次指令，合并后重新规划。旧任务不回填，也不跨项目缓存结果。

新增约束时同步修改规划、独立复核、决策和验收。执行 `node --import tsx --test tests/hardware-p0.test.ts tests/hardware-requirement-ir.test.ts` 可回放通用主控及 CI-03T 案例。离线测试使用构造的模型响应，网表测试需要本机 KiCad 及项目器件库。
