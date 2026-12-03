---
title: "嵌入式固件开发清单"
description: "从目标板到可烧录固件的实施流程：芯片、引脚、RTOS、资源、OTA、功耗与验证。"
type: knowledge
module: software
chip: none
framework: n/a
sdkVersion: n/a
kind: guide
provenance: curated
sources: [cloud-agent-software-knowledge]
reviewStatus: source-checked
---

## 适用场景

- MCU/SoC 固件开发、移植、量产准备。
- 需要从“能点亮”走到“可交付”。

## 步骤

1. **确认目标芯片/开发板、工具链和烧录方式**：型号、版本、调试口、量产工具。
2. **列出外设、引脚分配和总线地址，检查复用与冲突**：形成引脚表，核对 strapping/Flash 占用。
3. **确定裸机或 RTOS，划分任务/中断优先级与栈大小**：写清调度与共享资源保护。
4. **估算 RAM/Flash/主频预算并留出余量**：记录实际占用，不要压到极限。
5. **实现通信、采集/控制逻辑和异常恢复**：超时、重试、看门狗、掉电恢复。
6. **设计固件升级、启动失败回滚和看门狗策略**：OTA 分区、回滚、失败提示。
7. **输出烧录、调试、自检和可靠性测试步骤**：让别人能复现。

## 检查清单

- [ ] 引脚分配表完整且无冲突。
- [ ] 中断和任务优先级有说明。
- [ ] RAM/Flash 使用率有数据。
- [ ] 掉电/重启后能恢复。
- [ ] OTA 或烧录失败有回滚方案。
- [ ] 串口日志可定位启动和通信问题。
- [ ] 功耗模式与唤醒条件明确。
- [ ] 量产烧录与自检流程有文档。

## 调试顺序

```text
供电/时钟 → 启动日志 → 下载/烧录 → GPIO → 总线 → 外设 → 联网 → OTA → 功耗 → 老化
```

不要跳步；先证明最小系统，再叠加外设。

## 常见失败

- 引脚冲突到后期才发现，改板成本高。
- OTA 没有回滚，升级失败变砖。
- 栈溢出/内存碎片，运行几小时后死机。
- 只看平均电流，忽略峰值电流导致复位。
- 没有量产自检，坏板流入用户手里。

## 相关页面

- [嵌入式软件需求澄清基线](/software/knowledge/embedded-software-clarification)
- [ESP32 开发与核验流程](/esp32/guides/development-workflow)
- [STM32 入门指南](/stm32/guides/getting-started)
