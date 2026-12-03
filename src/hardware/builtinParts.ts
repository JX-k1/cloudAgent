// 提示词里内置的器件基线清单（与 kicadSpec.ts 的 7 类目录一一对应）。
//
// 用途：
//   - scripts/kicad-catalog-probe.ts：核对内置目录与本地 KiCad 库是否一致
//   - scripts/kicad-catalog-ingest.ts：导出这 15 项的基线快照
//   - 后台「导入基线」时作为种子（后续可由 DB 完全接管）

export interface BuiltinPart {
  /** 提示词里的展示名 */
  name: string;
  /** KiCad 库 id，形如 Library:Symbol */
  symbol: string;
  /** 期望的 footprint id（KiCad 库 id） */
  footprint: string;
  /** 提示词里显式声明过的引脚号（design.yaml 的 pins 是「引脚号→网络名」） */
  expectedPins?: string[];
}

export const BUILTIN_PARTS: BuiltinPart[] = [
  {
    name: "ESP32-S3-WROOM-1",
    symbol: "RF_Module:ESP32-S3-WROOM-1",
    footprint: "RF_Module:ESP32-S3-WROOM-1",
    expectedPins: ["1", "2", "3", "4", "27", "40", "41"],
  },
  {
    name: "ESP32-S3-WROOM-1U",
    symbol: "RF_Module:ESP32-S3-WROOM-1",
    footprint: "RF_Module:ESP32-S3-WROOM-1U",
  },
  {
    name: "USB-C 16P",
    symbol: "Connector:USB_C_Receptacle_USB2.0_16P",
    footprint: "Connector_USB:USB_C_Receptacle_HRO_TYPE-C-31-M-12",
  },
  {
    name: "3.3V LDO",
    symbol: "Regulator_Linear:AP2112K-3.3",
    footprint: "Package_TO_SOT_SMD:SOT-23-5",
    expectedPins: ["1", "2", "3", "5"],
  },
  {
    name: "74AHCT1G125",
    symbol: "74xGxx:74AHCT1G125",
    footprint: "Package_TO_SOT_SMD:SOT-23-5",
    expectedPins: ["1", "2", "3", "4", "5"],
  },
  {
    name: "电阻",
    symbol: "Device:R",
    footprint: "Resistor_SMD:R_0402_1005Metric",
  },
  {
    name: "电容 0402",
    symbol: "Device:C",
    footprint: "Capacitor_SMD:C_0402_1005Metric",
  },
  {
    name: "电容 0805",
    symbol: "Device:C",
    footprint: "Capacitor_SMD:C_0805_2012Metric",
  },
  {
    name: "LED 0603",
    symbol: "Device:LED",
    footprint: "LED_SMD:LED_0603_1608Metric",
  },
  {
    name: "自恢复保险丝",
    symbol: "Device:Polyfuse",
    footprint: "Fuse:Fuse_1206_3216Metric",
  },
  {
    name: "TVS",
    symbol: "Device:D_TVS",
    footprint: "Diode_SMD:D_SMA",
  },
  {
    name: "按键",
    symbol: "Switch:SW_Push",
    footprint: "Button_Switch_SMD:SW_SPST_B3U-1000P",
  },
  {
    name: "2pin 排针",
    symbol: "Connector_Generic:Conn_01x02",
    footprint: "Connector_PinHeader_2.54mm:PinHeader_1x02_P2.54mm_Vertical",
  },
  {
    name: "3pin 排针",
    symbol: "Connector_Generic:Conn_01x03",
    footprint: "Connector_PinHeader_2.54mm:PinHeader_1x03_P2.54mm_Vertical",
  },
  {
    name: "测试点",
    symbol: "Connector:TestPoint",
    footprint: "TestPoint:TestPoint_Pad_D1.5mm",
  },
  {
    name: "OLED 0.91 I2C（SSD1306）",
    symbol: "Display_Graphic:ER_OLEDM0.91_1x-I2C",
    footprint: "Display:ER_OLEDM0.91_1x-I2C",
    expectedPins: ["1", "2", "3", "4"],
  },
  {
    name: "I2S MEMS 麦克风",
    symbol: "Sensor_Audio:SPH0645LM4H",
    footprint: "Sensor_Audio:Knowles_SPH0645LM4H-6_3.5x2.65mm",
    expectedPins: ["1", "2", "3", "4", "5", "6"],
  },
  {
    name: "舵机接口",
    symbol: "Motor:Motor_Servo",
    footprint: "Connector_PinHeader_2.54mm:PinHeader_1x03_P2.54mm_Vertical",
    expectedPins: ["1", "2", "3"],
  },
  {
    name: "单节锂电充电",
    symbol: "Battery_Management:MCP73831-2-OT",
    footprint: "Package_TO_SOT_SMD:SOT-23-5",
    expectedPins: ["1", "2", "3", "4", "5"],
  },
  {
    name: "肖特基二极管",
    symbol: "Device:D_Schottky",
    footprint: "Diode_SMD:D_SOD-123",
    expectedPins: ["1", "2"],
  },
];
