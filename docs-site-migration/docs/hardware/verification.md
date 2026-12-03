---
title: "DRC 与制造验证"
description: "DRC error/warning 的处理顺序、自动修复边界、制造文件导出和验证证据要求。"
type: knowledge
module: hardware
chip: esp32-family
framework: tscircuit
sdkVersion: n/a
kind: guide
provenance: curated
sources: [hardware-reference-library-doc, cloud-agent-readme]
reviewStatus: source-checked
---

## DRC 结果怎么读

| 级别 | 含义 | 处理 |
| --- | --- | --- |
| error | 连接/布局/规则不满足，可能导致不可制造或功能错误 | 必须修复；自动修复只处理 error |
| warning | 规范/命名/方向等提示，不一定不可制造 | 记录并人工判断，不阻塞保存 |

常见 error 方向：

- 未连接端口、缺失走线、单端网络。
- 器件重叠、板外、courtyard/clearance 冲突。
- 电源/地网络悬空。

## 自动修复循环

```text
渲染 → DRC
  → 有 error：AI 修复（只做最小改动）
  → 重新渲染 → 再 DRC
  → 最多 3 轮
  → 仍有 error：打开 DRC 面板，人工处理
```

规则：

- 修复不能通过删除功能器件、断开网络来“消错”。
- 自动修复不自动保存；通过后仍需人工检查并保存正式版本。
- warning 不阻塞，但要保留在结果里。

## 制造文件导出

导出前检查：

- [ ] 板框尺寸、层数、板厚正确。
- [ ] Gerber 层完整（铜层、阻焊、丝印、钻孔、外形）。
- [ ] 钻孔/槽孔单位与格式正确。
- [ ] BOM 的 MPN/封装/数量与设计一致；没有编造料号。
- [ ] 坐标文件（PnP）的原点、旋转、面别正确。
- [ ] 极性器件（二极管、LED、电解电容、连接器）方向正确。
- [ ] 丝印不压焊盘，位号可读。

## 验证证据等级

| 等级 | 证据 | 可以怎么说 |
| --- | --- | --- |
| 静态 | TSX/电路 JSON 检查通过 | “静态检查通过” |
| DRC | 服务端 DRC 0 error | “DRC 通过，warning 已记录” |
| 制造 | Gerber/BOM 已导出并核对 | “制造文件已导出” |
| 实物 | 打样、焊接、上电、功能测试 | “硬件实测通过（环境/版本/现象）” |

不要用“DRC 通过”代替“硬件实测通过”。

## 限制

- DRC 不能发现所有电气/热/EMC 问题。
- 教学模板的 DRC 结果不等于量产可制造。
- 打样前仍需人工复核封装、极性、BOM 和制造参数。

## 相关页面

- [设计流程与边界](/hardware/overview)
- [布局与电源检查](/hardware/design-guidelines)
- [参考设计库](/hardware/reference-library)
