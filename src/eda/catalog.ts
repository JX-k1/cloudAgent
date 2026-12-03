export type EdaToolMode = "read" | "write";
export type EdaToolChannel = "project" | "schematic" | "pcb" | "supplier";

export interface EdaToolInfo {
  name: string;
  label: string;
  mode: EdaToolMode;
  channel: EdaToolChannel;
  description: string;
}

export interface EdaPluginInfo {
  name: string;
  kind: "kicad" | "connector" | "external";
  required: boolean;
  description: string;
  requirement: string;
}

/**
 * 本地 KiCad 工程问答实际暴露给模型的工具。
 * 新增/删除工具时同步维护这里，管理后台「工具与插件」会直接读取。
 */
export const EDA_TOOL_CATALOG: EdaToolInfo[] = [
  {
    name: "eda_project_overview",
    label: "工程概览",
    mode: "read",
    channel: "project",
    description: "读取页数、器件数、网络数、BOM 行数等工程摘要。",
  },
  {
    name: "eda_read_netlist",
    label: "读取网表",
    mode: "read",
    channel: "project",
    description: "读取当前工程的网络和连接关系。",
  },
  {
    name: "eda_read_bom",
    label: "读取 BOM",
    mode: "read",
    channel: "project",
    description: "读取 BOM 行（值、封装、数量、位号），用于物料统计和替代料讨论。",
  },
  {
    name: "kicad_run_erc",
    label: "运行 ERC",
    mode: "read",
    channel: "schematic",
    description: "在 KiCad 中运行电气规则检查。",
  },
  {
    name: "kicad_run_drc",
    label: "运行 DRC",
    mode: "read",
    channel: "pcb",
    description: "在 KiCad 中运行设计规则检查。",
  },
  {
    name: "kicad_get_selection",
    label: "读取当前选择",
    mode: "read",
    channel: "pcb",
    description: "读取 PCB 编辑器中当前选中的走线、器件或过孔。",
  },
  {
    name: "kicad_get_netclasses",
    label: "读取网络类",
    mode: "read",
    channel: "pcb",
    description: "读取网络类及其线宽/间距规则。",
  },
  {
    name: "kicad_read_schematic_geometry",
    label: "读取原理图坐标",
    mode: "read",
    channel: "schematic",
    description: "读取原理图器件/导线的坐标和几何信息，供移动/新增前定位。",
  },
  {
    name: "hq_part_search",
    label: "华秋器件搜索",
    mode: "read",
    channel: "supplier",
    description: "搜索可替代器件和供应商信息。",
  },
  {
    name: "kicad_propose_value_change",
    label: "修改器件值",
    mode: "write",
    channel: "schematic",
    description: "生成修改器件 Value/参数的确认计划。",
  },
  {
    name: "kicad_propose_symbol_delete",
    label: "删除原理图器件",
    mode: "write",
    channel: "schematic",
    description: "生成删除原理图器件的确认计划。",
  },
  {
    name: "kicad_propose_schematic_change",
    label: "原理图结构修改",
    mode: "write",
    channel: "schematic",
    description: "生成移动器件、增删导线、新增同类器件的确认计划。",
  },
  {
    name: "kicad_propose_batch",
    label: "批量修改",
    mode: "write",
    channel: "schematic",
    description: "把同一通道的多个修改合并成一个批量确认计划。",
  },
  {
    name: "kicad_propose_pcb_change",
    label: "PCB 修改",
    mode: "write",
    channel: "pcb",
    description: "生成移动/旋转器件、改线宽、删除走线/过孔等 PCB 修改计划。",
  },
  {
    name: "kicad_plan_drc_fix",
    label: "DRC 修复计划",
    mode: "write",
    channel: "pcb",
    description: "根据 DRC 结果生成线宽等修复计划。",
  },
  {
    name: "kicad_propose_footprint_field",
    label: "修改封装字段",
    mode: "write",
    channel: "pcb",
    description: "按封装批量修改 LCSC、MPN 等字段。",
  },
];

export const EDA_PLUGIN_CATALOG: EdaPluginInfo[] = [
  {
    name: "KiCad IPC API Server",
    kind: "kicad",
    required: true,
    description: "连接器通过该插件读取/修改当前打开的 KiCad 工程。",
    requirement: "KiCad → 偏好设置 → Plugins → 启用 API Server，并打开 PCB 编辑器。",
  },
  {
    name: "kipy / kicad-python",
    kind: "kicad",
    required: true,
    description: "KiCad 自带的 Python IPC 客户端，用于桥接原理图和 PCB 操作。",
    requirement: "KiCad 10 自带；官方版如缺失需安装 kicad-python。",
  },
  {
    name: "kicad-cli",
    kind: "kicad",
    required: true,
    description: "执行 ERC/DRC、导出网表和 BOM。",
    requirement: "随 KiCad 安装；默认路径 F:\\KiCad\\bin\\kicad-cli.exe。",
  },
  {
    name: "JxAgent KiCad Connector",
    kind: "connector",
    required: true,
    description: "本地 WebSocket 连接器，把设备上的 KiCad 工程接到云端小助手。",
    requirement: "小助手在线，且已打开目标 .kicad_pcb。",
  },
  {
    name: "华秋器件搜索",
    kind: "external",
    required: false,
    description: "为 hq_part_search 提供替代料和供应商数据。",
    requirement: "需要外网访问；未配置时该工具会返回不可用。",
  },
];
