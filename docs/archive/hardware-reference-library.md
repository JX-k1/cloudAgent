# 硬件参考设计库（P1.5 / P2 / P3）

## 总体能力

- 参考设计按产品族、接口、电源、板框、器件角色做结构化硬过滤。
- 参考块（电源、主控、传感器、显示、驱动等）与主参考组成参考包。
- 可选向量召回：配置 OpenAI 兼容 `/embeddings` 接口后，参考/参考块会生成向量，检索时参与重排。
- 未配置向量时自动降级为结构化 + 关键词检索。

## 首批 ESP32 教学参考

已入库 12 个 ESP32 入门设计 + 15 个参考块（开发板、DHT22、SSD1306 OLED、按键/LED、天气钟、SG90 舵机、BME280、C3、S3、microSD、WS2812B、天气钟产品模板），
均带来源、许可证、必需网络/器件和已验证 TSX。详见
[hardware-reference-esp32.md](hardware-reference-esp32.md) 与
[hardware-product-esp32-weather-clock.md](../hardware-product-esp32-weather-clock.md)。

重新导入：

```bash
npm run hardware:seed-references -- --dry-run
npm run hardware:seed-references
```

## 数据模型

### `hardware_reference_designs`

在原有字段上新增：

```text
product_family        产品族：sensor_node / motor_driver / ai_toy / power_board / display_device
interfaces_json       接口：USB / I2C / SPI / UART / PWM
power_json            电源：{"input":"usb_5v","rails":["3v3"]}
board_json            板框：{"widthMm":50,"heightMm":40,"layers":2,"maxWidthMm":100}
component_roles_json  器件角色：mcu / sensor / display / motor / power / connector / audio / wireless
quality_score         人工质量分 0-100
embedding_json        参考文本向量
embedding_model       向量模型
embedding_updated_at  向量更新时间
success_stats_json    历史成功率统计
```

### `hardware_reference_blocks`

```text
reference_id, product_family, name, block_type, summary,
tags_json, capabilities_json, interfaces_json,
tsx_fragment, required_nets_json, required_components_json,
compatible_with_json, embedding_json, embedding_model,
quality_score, verified, enabled, sort_order
```

### `embedding_settings`

```text
enabled, model, base_url, api_key
```

## 检索流程

```text
用户需求 + design brief
  ↓
结构化查询画像：产品族、能力、接口、电源、板框、器件角色
  ↓
硬过滤：
  - 产品族不匹配的整板参考排除
  - 必需接口不支持的排除
  - 板框/层数超出排除
  ↓
候选打分：
  - 产品族/能力/接口/角色/电源
  - 关键词
  - 向量余弦（已配置时）
  - quality_score
  ↓
选主参考
  ↓
按产品族/关联参考选 0-5 个参考块（优先主参考自带块，无块时按产品族回退）
  ↓
注入提示词：主参考 TSX + 参考块 + 必需网络/器件
```

没有产品族候选时**不会跨族强行注入整板参考**，避免误导模型。

## 后台操作

### 参考库

路径：**管理后台 → 硬件参考库**

- 新增/编辑参考时填写：
  - 产品族、产品原型
  - 能力标签、接口
  - 电源 JSON、板框 JSON
  - 器件角色、质量分
  - 必需网络/器件
- URL 导入同样支持这些字段。
- 列表显示产品族、向量状态。
- 「向量设置」配置 embedding 模型、Base URL、API Key，并重建全部向量。

### 参考块

路径：**管理后台 → 硬件参考块**

- 新增/编辑块：类型、关联参考、产品族、能力、接口、TSX 片段、必需网络/器件、兼容产品族。
- 只有 `verified=1` 且 `enabled=1` 的块会参与生成。

## 向量配置

支持 OpenAI 兼容接口：

```text
POST {base_url}/embeddings
{
  "model": "text-embedding-3-small",
  "input": "..."
}
```

- `base_url` 可填 `https://api.openai.com/v1` 或兼容网关。
- 保存配置后点击「重建全部向量」。
- 新增/编辑参考和参考块时会自动尝试生成向量。
- 向量接口失败不会阻塞保存，只会标记为无向量；可稍后重建。

## P3 检索说明

当前实现是：

1. 结构化硬过滤；
2. 多信号加权召回；
3. 向量余弦作为召回/重排信号；
4. 按得分选主参考和参考块。

参考数量在数百到数千时，MySQL + Node 内存余弦足够；更大规模再考虑独立向量库。

## P4 反馈学习

新增 `hardware_reference_usage` 表，记录每次参考使用和最终结果：

```text
reference_id, block_ids_json, user_id, project_id, design_id,
product_family, model, retrieval_score,
drc_errors, drc_warnings, final_status,
exported, sent_to_kicad, created_at, finalized_at
```

流程：

```text
生成成功 → 插入 pending 使用记录
保存设计 → 根据 DRC 状态写 success / failed / draft
重新 DRC 检查 → 更新最终状态
导出制造文件 → exported=1
发送到 KiCad → sent_to_kicad=1
```

每次状态变化后聚合到参考的 `success_stats_json`：

```json
{
  "uses": 10,
  "successes": 7,
  "failures": 2,
  "drafts": 1,
  "successRate": 0.778,
  "avgDrcErrors": 1.2,
  "exports": 3,
  "sentToKicad": 2
}
```

排序会使用历史效果：

- 至少 3 次成功/失败后，成功率高于 50% 的参考加分，低于 50% 的降权；
- 平均 DRC 错误数会扣分；
- 新参考不会因为样本少被误伤。

没有匹配参考时，会自动写入现有「能力缺口」：

```text
source = hardware_reference
capability_key = hardware_reference_<product_family>
```

后台「能力缺口」可以直接看到哪个产品族缺少参考。

---

## 后期计划（提醒）

以下两项暂不实现，列入后续：

1. **独立向量库**
   - 当前是 MySQL + Node 内存余弦，适合数百到数千参考。
   - 触发条件：参考数量 > 1000，或 Recall@3 明显下降。
   - 候选：Qdrant / pgvector / Redis Vector。

2. **LLM 重排器**
   - 当前是规则 + 向量加权重排。
   - 触发条件：Top-5 候选经常选错，或不同产品族之间边界模糊。
   - 方案：取 Top-5 参考摘要交给小模型重排，输出选择理由和分数。

---

## 限制

- 参考 TSX 上限 16000 字符；参考块片段上限 8000 字符。
- 产品族识别目前使用关键词规则；特殊产品可在后台手动设置参考的产品族。
- 整板参考和参考块都需要人工审核后再启用。
- URL 导入依赖服务器外网访问。
