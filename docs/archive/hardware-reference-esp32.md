# ESP32 入门参考库（教学模板）

> 目标：用 12 个简单、可核对的 ESP32 教学设计 + 15 个可复用参考块，验证参考库的检索、注入和 tscircuit 执行链路。
>
> 这些是**教学简化模板**，不是厂商开发板的逐器件复刻，也不是可量产设计。

## 1. 已入库内容

### 参考设计（`hardware_reference_designs`）

| ID | 名称 | 产品族 | 核心内容 |
|---:|---|---|---|
| 12 | ESP32 入门开发板：5V 输入 / 3.3V LDO / LED | `power_board` | 5V→3.3V、EN/BOOT 上拉、GPIO2 LED |
| 13 | ESP32 + DHT22 温湿度传感器节点 | `sensor_node` | DHT22 三针、GPIO4、10k 上拉 |
| 14 | ESP32 + SSD1306 I2C OLED 显示节点 | `display_device` | SDA=GPIO21、SCL=GPIO22、4.7k 上拉 |
| 15 | ESP32 按键 + LED 交互模板 | `sensor_node` | GPIO0 按键、10k 上拉、100nF、GPIO2 LED |
| 16 | ESP32 温湿度天气钟（DHT22 + SSD1306） | `display_device` | DHT22 + OLED 组合产品，GPIO4/21/22 |
| 17 | ESP32 舵机控制板（SG90 5V 舵机） | `motor_driver` | 5V 舵机、GPIO13 PWM、470uF 母线电容 |
| 18 | ESP32 + BME280 环境传感器节点 | `sensor_node` | BME280 I2C、GPIO21/22、4.7k 上拉 |
| 19 | ESP32-C3 入门开发板 | `power_board` | C3、GPIO2 LED、GPIO9 BOOT |
| 20 | ESP32-S3 入门开发板 | `power_board` | S3、GPIO38 LED（v1.1）、GPIO0 BOOT |
| 23 | ESP32 + microSD 数据记录节点 | `sensor_node` | microSD SPI、GPIO18/19/23/5、3.3V |
| 24 | ESP32 + WS2812B 灯带控制器 | `display_device` | 74AHCT125 5V 电平转换、GPIO18、1000uF |
| 25 | ESP32 桌面温湿度天气钟（产品模板） | `display_device` | DHT22 + OLED + GPIO5 按键 + 4×M3 孔，90×60 |

### 参考块（`hardware_reference_blocks`）

| ID | 名称 | 类型 | 关联设计 |
|---:|---|---|---|
| 3 | 5V 输入转 3.3V（AMS1117 + 10uF/100nF） | `power` | 12 |
| 4 | ESP32 最小系统（EN/BOOT 上拉 + 去耦） | `mcu` | 12 |
| 5 | DHT22 温湿度接口（GPIO4 + 10k 上拉） | `sensor` | 13 |
| 6 | SSD1306 I2C OLED 接口（GPIO21/22 + 4.7k 上拉） | `display` | 14 |
| 7 | LED 指示（GPIO2 + 330Ω） | `indicator` | 12 |
| 8 | 按键输入（GPIO0 + 10k 上拉 + 100nF） | `input` | 15 |
| 10 | BME280 I2C 接口（GPIO21/22 + 4.7k 上拉） | `sensor` | 18 |
| 11 | DHT22 温湿度接口（天气钟） | `sensor` | 16 |
| 12 | SSD1306 I2C OLED 接口（天气钟） | `display` | 16 |
| 13 | SG90 舵机接口（5V + GPIO13 PWM + 470uF） | `motor` | 17 |
| 14 | ESP32-C3 最小系统（EN/BOOT + GPIO2 LED） | `mcu` | 19 |
| 15 | ESP32-S3 最小系统（EN/BOOT + GPIO38 LED） | `mcu` | 20 |
| 18 | microSD SPI 接口（GPIO18/19/23/5） | `storage` | 23 |
| 19 | WS2812B 接口（74AHCT125 + 330Ω + 1000uF） | `led` | 24 |
| 20 | 天气钟产品按键（GPIO5 + 10k + 100nF） | `input` | 25 |

所有条目均为 `verified=1`、`enabled=1`，并带有：

- `source_url` / `source_commit` / `license_spdx` / `attribution`；
- `product_family` / `interfaces` / `power` / `board` / `component_roles` / `quality_score`；
- `required_nets` / `required_components`；
- `tsx` 或 `tsx_fragment`。

## 2. 依据与准确性

| 设计 | 关键事实 | 参考来源 |
|---|---|---|
| DevKitC 风格 | 3V3/EN/GND/5V、IO0=BOOT、IO2、IO4、IO21/IO22；EN/BOOT 上拉 | [ESP32-DevKitC V4 官方文档](https://docs.espressif.com/projects/esp-dev-kits/en/latest/esp32/esp32-devkitc/user_guide.html) |
| 电源/布局 | 3.3V 供电、去耦、RF/晶振布局原则 | [ESP Hardware Design Guidelines](https://documentation.espressif.com/esp-hardware-design-guidelines/en/latest/esp32/index.html) |
| DHT22 | 3.3V 供电、DATA=GPIO4、10k 上拉到 VCC、100nF 去耦 | [Random Nerd Tutorials: ESP32 + DHT22](https://randomnerdtutorials.com/esp32-dht11-dht22-temperature-humidity-sensor-arduino-ide/) |
| SSD1306 OLED | 4-pin I2C、Vin=3.3V、SDA=GPIO21、SCL=GPIO22、4.7k 上拉 | [Random Nerd Tutorials: ESP32 + SSD1306 OLED](https://randomnerdtutorials.com/esp32-ssd1306-oled-display-arduino-ide/) |
| 按键 | GPIO0 是 BOOT strapping；10k 上拉 + 100nF 去抖 | DevKitC 官方文档 + 通用按键实践 |
| SG90 舵机 | 5V 供电、PWM 信号、共地；启动/堵转电流需留余量 | [Random Nerd Tutorials: ESP32 Servo](https://randomnerdtutorials.com/esp32-servo-motor-web-server-arduino-ide/) |
| BME280 | 3.3V（最大 3.6V）、4-pin I2C、SDA=GPIO21、SCL=GPIO22 | [Bosch BME280 产品页](https://www.bosch-sensortec.com/products/environmental-sensors/humidity-sensors-bme280/) |
| ESP32-C3 | 3.3V LDO、GPIO9 BOOT；DevKitM-1 RGB LED 在 GPIO8；模板用 GPIO2 单颗 LED 避开 strapping | [ESP32-C3-DevKitM-1 官方文档](https://docs.espressif.com/projects/esp-dev-kits/en/latest/esp32c3/esp32-c3-devkitm-1/user_guide.html) |
| ESP32-S3 | 3.3V LDO、GPIO38 LED（v1.1）、GPIO0 BOOT | [ESP32-S3-DevKitC-1 v1.1 文档](https://docs.espressif.com/projects/esp-dev-kits/en/latest/esp32s3/esp32-s3-devkitc-1/user_guide_v1.1.html) |
| microSD | 3.3V、SPI：SCK=GPIO18、MISO=GPIO19、MOSI=GPIO23、CS=GPIO5 | [Random Nerd Tutorials: ESP32 microSD](https://randomnerdtutorials.com/esp32-microsd-card-arduino/) |
| WS2812B | 5V 灯带、3.3V 数据需电平转换、330Ω、1000uF、共地 | [Adafruit NeoPixel Uberguide](https://learn.adafruit.com/adafruit-neopixel-uberguide/best-practices) |

说明：

- TSX 是**原创简化电路**，只参考公开的引脚/连接事实，不复制厂商原理图或教程图片。
- `source_url` 用于溯源；`license_spdx=MIT` 指的是本仓库原创 TSX，不是第三方页面的再授权。
- 5V 输入使用 2-pin 抽象端子，未包含 USB-C CC/ESD、USB-UART 自动下载、LiPo 充电等复杂电路。

## 3. 验证结果

### 3.1 tscircuit 执行

用 `frontend/node_modules/@tscircuit/core` 对 12 个参考 TSX 执行 `Circuit`，结果：

| 设计 | Circuit JSON 元素 | error | warning |
|---|---:|---:|---:|
| 入门开发板 | 329 | 0 | 1（refdes convention） |
| DHT22 节点 | 368 | 0 | 1（refdes convention） |
| OLED 节点 | 412 | 0 | 3（refdes / connector orientation） |
| 按键 LED | 381 | 0 | 4（refdes / switch 无 power 定义） |
| 温湿度天气钟 | 519 | 0 | 3（refdes / 连接器方向） |
| 舵机控制板 | 363 | 0 | 3（refdes / 大电容/连接器方向） |
| BME280 节点 | 410 | 0 | 1（refdes convention） |
| ESP32-C3 开发板 | 327 | 0 | 1（refdes convention） |
| ESP32-S3 开发板 | 329 | 0 | 1（refdes convention） |
| microSD 节点 | 419 | 0 | 1（refdes convention） |
| WS2812B 控制器 | 528 | 0 | 3（refdes / 连接器方向） |
| 天气钟产品模板 | 606 | 0 | 1（refdes convention） |

结论：12 个 TSX 均可被 tscircuit core 解析、布局并生成 PCB trace，无 error。warning 是命名/连接器方向/无源开关的提示，不影响作为提示词参考。

### 3.2 参考库检索

用 `findHardwareReference()` + `formatHardwareReference()` 验证：

| 查询 | 命中 | 块数 | 结果 |
|---|---|---:|---|
| ESP32 入门开发板（5V/LDO/LED） | #12 | 3 | 含参考 TSX（约 5977 字符） |
| ESP32 + DHT22 温湿度 | #13 | 1 | 含参考 TSX（约 4626 字符） |
| ESP32 + SSD1306 OLED | #14 | 1 | 含参考 TSX（约 5322 字符） |
| ESP32 按键 + LED | #15 | 1 | 含参考 TSX（约 4434 字符） |
| ESP32 温湿度天气钟 | #16 | 2 | 含参考 TSX（约 7103 字符） |
| ESP32 SG90 舵机 | #17 | 1 | 含参考 TSX（约 4513 字符） |
| ESP32 BME280 | #18 | 1 | 含参考 TSX（约 5304 字符） |
| ESP32-C3 开发板 | #19 | 1 | C3 最小系统块 |
| ESP32-S3 开发板 | #20 | 1 | S3 最小系统块 |
| ESP32 microSD | #23 | 1 | microSD SPI 块 |
| ESP32 WS2812B | #24 | 1 | WS2812B 电平转换块 |
| ESP32 天气钟产品模板 | #25 | 1 | 产品按键块 |

> 板框是硬过滤：查询板框大于模板时不会命中（例如 70×45 的查询不会选 60×40 的模板），这是预期行为；测试时按各模板实际板框传入。

同时修正了三个检索问题：

1. **电源输入不再参与产品族判定**：`5V USB` 不会把按键/传感器板误判成 `power_board`。
2. **参考块只取主参考自己的块**：避免把 DHT22 块注入按键板、把按键块注入 DHT22 节点。
3. **显示类优先于传感器类**：`ESP32 OLED 显示温湿度` 优先命中显示模板，而不是传感器模板。

## 4. 如何重新导入

```bash
# 预览，不写库
npm run hardware:seed-references -- --dry-run

# 幂等写入（按 name / (reference_id,name) 更新）
npm run hardware:seed-references
```

脚本：[scripts/seed-hardware-references.ts](../scripts/seed-hardware-references.ts)  
数据：[scripts/hardware-reference-data.ts](../scripts/hardware-reference-data.ts)

## 5. 使用建议与限制

- 适合：ESP32 入门教学、参考库检索/注入验证、生成冷启动。
- 不适合：直接量产、EMC/安规、USB-C 全功能、电池充电、自动下载电路。
- 生成时应保留 `required_nets`/`required_components`，只改参数或增加模块；不要通过删器件/断网络来消 DRC。
- 舵机模板的 5V 电源必须能承受 SG90 启动/堵转电流；USB 5V 不一定够，量产应独立供电。
- BME280 最大 3.6V，必须用 3.3V。
- C3 的 GPIO8/GPIO9 是 strapping；模板把指示 LED 放在 GPIO2，避开 GPIO8 的上电电平影响。
- S3 v1.1 用 GPIO38 LED，早期 v1.0 为 GPIO48；按具体板卡修改。
- 天气钟组合 DHT22 + OLED；若 OLED 模块自带上拉，外部 4.7k 可省略。
- microSD 模块必须用 3.3V；部分模块自带 5V 稳压/电平转换，接线前确认；CS 10k 上拉。
- WS2812B 5V 灯带电流可达数安培，长灯带分段注入电源并共地；数据线必须经 74AHCT125 电平转换（或等效 5V 缓冲）。
- 产品模板见 [hardware-product-esp32-weather-clock.md](../hardware-product-esp32-weather-clock.md)；含 BOM、结构、验收和量产缺口。
- 后续可补充：
  - USB-C CC/ESD + USB-UART 自动下载块；
  - WS2812/继电器等产品模板（需额外电源/隔离检查）；
  - 从公开开源硬件（明确许可证）导入更完整的整板参考。
