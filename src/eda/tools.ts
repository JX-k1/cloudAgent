// Project-scoped LangChain tools for the KiCad assistant.
//
// Everything here is read-only. Tools never touch files directly: structural
// reads come from the stored projection, checks go through the connector.

import { DynamicStructuredTool } from "@langchain/core/tools";
import type { StructuredToolInterface } from "@langchain/core/tools";
import { z } from "zod/v3";
import type { EdaProjectRow } from "../db/edaProjects";
import { buildDrcAdvice } from "./drcAdvisor";
import { searchParts } from "./vendors/huaqiu/parts";
import { requestDevice } from "../ws/connector";

export interface EdaProjection {
  counts?: { sheets?: number; components?: number; nets?: number; bomLines?: number };
  sheets?: Array<{ number?: string; name?: string; title?: string | null; revision?: string | null }>;
  components?: Array<{
    ref: string;
    value: string;
    footprint: string;
    lib?: string | null;
    part?: string | null;
  }>;
  nets?: Array<{ name: string; code?: string; nodes?: Array<{ ref: string; pin: string }>; nodeCount?: number }>;
  bom?: Array<{ value: string; footprint: string; qty: number; refs: string[] }>;
  truncated?: boolean;
}

export interface ProjectToolContext {
  userId: number;
  project: EdaProjectRow;
  projection: EdaProjection;
  /** Creates a confirmed-later edit plan; provided by the project chat route. */
  proposePlan?: (
    ops: Array<Record<string, unknown>>,
    channel?: "schematic" | "pcb",
  ) => Promise<{
    planId: string;
    diff: Array<Record<string, unknown>>;
    warnings?: Array<{ ref: string; message: string }>;
  }>;

  /** Runs DRC and proposes a width-fix plan for `track_width` violations. */
  planDrcFix?: (targetWidthMm?: number) => Promise<{
    planId: string;
    diff: Array<Record<string, unknown>>;
  }>;
}

const MAX_COMPONENTS = 30;
const MAX_NETS = 30;

function overviewText(ctx: ProjectToolContext): string {
  const { project, projection } = ctx;
  const counts = projection.counts ?? {};
  const components = (projection.components ?? [])
    .slice(0, MAX_COMPONENTS)
    .map((item) => `${item.ref}=${item.value || "?"}${item.footprint ? ` [${item.footprint}]` : ""}`);

  const nets = (projection.nets ?? [])
    .slice(0, MAX_NETS)
    .map((net) => `${net.name || "(unnamed)"}(${net.nodeCount ?? net.nodes?.length ?? 0})`);

  const sheets = (projection.sheets ?? []).map((sheet) => sheet.name || "/");

  return [
    `工程：${project.name}`,
    `规模：${counts.sheets ?? 0} 页 / ${counts.components ?? 0} 器件 / ${counts.nets ?? 0} 网络 / ${counts.bomLines ?? 0} 个 BOM 行`,
    `页面：${sheets.join(", ") || "—"}`,
    `器件样本：${components.join("; ") || "—"}`,
    `网络样本：${nets.join(", ") || "—"}`,
    projection.truncated ? "注意：投影已截断，只包含部分器件/网络。" : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function drcItemText(item: any): string {
  if (!item || typeof item !== "object") return "";
  const parts: string[] = [];
  if (item.description) parts.push(String(item.description));
  if (item.uuid) parts.push(`id=${String(item.uuid)}`);
  const pos = item.pos ?? item.position;
  if (pos && typeof pos.x === "number" && typeof pos.y === "number") {
    parts.push(`@(${pos.x}, ${pos.y})`);
  }
  return parts.join(" ");
}

function checkText(kind: "ERC" | "DRC", result: any): string {
  const summary = result?.summary ?? {};
  const lines = [
    `${kind} 结果：错误 ${summary.error ?? 0}，警告 ${summary.warning ?? 0}，总计 ${summary.total ?? 0}` +
      (typeof summary.unconnected === "number" ? `，未连接 ${summary.unconnected}` : ""),
  ];
  const violations = Array.isArray(result?.violations) ? result.violations : [];
  for (const item of violations.slice(0, 12)) {
    const where = item.sheet ? ` @${item.sheet}` : "";
    lines.push(`- [${item.severity}] ${item.description}${where}`);
    const detailItems = Array.isArray(item.items) ? item.items.slice(0, 2) : [];
    for (const detail of detailItems) {
      const text = drcItemText(detail);
      if (text) lines.push(`  - ${text}`);
    }
  }
  if (violations.length > 12) lines.push(`…… 其余 ${violations.length - 12} 条省略`);
  if (!violations.length) lines.push("没有发现违规项。");

  if (kind === "DRC") {
    const advice = buildDrcAdvice(violations);
    if (advice.length) {
      lines.push("", "处理建议（仅供参考）：");
      for (const group of advice.slice(0, 5)) {
        lines.push(`- ${group.type} ×${group.count}：${group.advice}`);
      }
    }
  }

  return lines.join("\n");
}

async function runCheck(ctx: ProjectToolContext, kind: "erc" | "drc"): Promise<string> {
  try {
    const result = await requestDevice(
      ctx.userId,
      ctx.project.device_id,
      `project.${kind}`,
      { pathHash: ctx.project.path_hash },
      kind === "erc" ? 300000 : 360000,
    );
    return checkText(kind === "erc" ? "ERC" : "DRC", result);
  } catch (err) {
    return `${kind.toUpperCase()} 执行失败：${err instanceof Error ? err.message : String(err)}`;
  }
}

export function buildProjectTools(ctx: ProjectToolContext): StructuredToolInterface[] {
  const overview = new DynamicStructuredTool({
    name: "eda_project_overview",
    description:
      "读取当前 KiCad 工程的总体信息：页数、器件数、网络数、BOM 行数，以及页面、器件和网络样本。回答工程概况时先调用它。",
    schema: z.object({}),
    func: async () => overviewText(ctx),
  });

  const readNetlist = new DynamicStructuredTool({
    name: "eda_read_netlist",
    description:
      "按网络名或位号查询连接关系。参数 query 可以是网络名（如 VCC、GND、SDA）或器件位号（如 U1）的子串。返回匹配的网络及其连接引脚。",
    schema: z.object({
      query: z.string().describe("网络名或位号，支持子串匹配"),
      limit: z.number().int().min(1).max(50).optional().describe("最多返回条数，默认 10"),
    }),
    func: async ({ query, limit }) => {
      const needle = String(query).toLowerCase();
      const max = limit ?? 10;
      const nets = (ctx.projection.nets ?? []).filter((net) =>
        String(net.name || "")
          .toLowerCase()
          .includes(needle),
      );
      const pins = (ctx.projection.nets ?? []).filter((net) =>
        (net.nodes ?? []).some((node) => String(node.ref).toLowerCase().includes(needle)),
      );

      const lines: string[] = [];
      for (const net of [...nets, ...pins].slice(0, max)) {
        const nodes = (net.nodes ?? []).map((node) => `${node.ref}.${node.pin}`).join(", ");
        lines.push(`${net.name || "(unnamed)"}: ${nodes || "无节点"}`);
      }

      if (!lines.length) {
        const components = (ctx.projection.components ?? []).filter((item) =>
          String(item.ref).toLowerCase().includes(needle),
        );
        if (components.length) {
          return components
            .map((item) => `${item.ref} = ${item.value} (${item.footprint})`)
            .join("\n");
        }
        return `没有找到与 "${query}" 匹配的网络或器件。`;
      }
      return lines.join("\n");
    },
  });

  const readBom = new DynamicStructuredTool({
    name: "eda_read_bom",
    description: "读取当前工程的 BOM 行（值、封装、数量、位号），用于物料统计或替代料讨论。",
    schema: z.object({
      limit: z.number().int().min(1).max(200).optional().describe("最多返回行数，默认 50"),
    }),
    func: async ({ limit }) => {
      const rows = (ctx.projection.bom ?? []).slice(0, limit ?? 50);
      if (!rows.length) return "BOM 为空。";
      return rows
        .map((line) => `${line.value} | ${line.footprint || "无封装"} | x${line.qty} | ${line.refs.join(",")}`)
        .join("\n");
    },
  });

  const runErc = new DynamicStructuredTool({
    name: "kicad_run_erc",
    description:
      "对当前原理图运行 KiCad ERC（电气规则检查），返回错误/警告统计和主要违规项。运行需要连接器在线，通常几秒到一分钟。",
    schema: z.object({}),
    func: async () => runCheck(ctx, "erc"),
  });

  const runDrc = new DynamicStructuredTool({
    name: "kicad_run_drc",
    description:
      "对当前 PCB 运行 KiCad DRC（设计规则检查），返回错误/警告/未连接项统计和主要违规项。运行需要连接器在线，通常十几秒。",
    schema: z.object({}),
    func: async () => runCheck(ctx, "drc"),
  });

  const proposeValueChange = new DynamicStructuredTool({
    name: "kicad_propose_value_change",
    description:
      "为当前工程生成一个可回滚的原理图修改计划：按位号修改 Value 或其它字段（如 MPN）。只会生成计划并展示差异，不会直接写入；用户必须在卡片里确认后才会执行。当前不支持增删原理图器件或连线。",
    schema: z.object({
      refs: z.array(z.string()).min(1).max(20).describe("要修改的位号，例如 [\"R1\",\"R2\"]"),
      value: z.string().min(1).max(200).describe("新的值"),
      field: z.string().optional().describe("字段名，默认 Value；也可以传 MPN、Footprint 等"),
    }),
    func: async ({ refs, value, field }) => {
      if (!ctx.proposePlan) {
        return "当前会话不支持修改，只能在工程详情页手动发起。";
      }
      const targetField = (field || "Value").trim();
      if (targetField === "Reference") {
        return "不支持修改位号（Reference）。";
      }

      const ops =
        targetField === "Value"
          ? [{ op: "set_value", refs, value }]
          : [{ op: "set_field", field: targetField, refs, value }];

      try {
        const plan = await ctx.proposePlan(ops);
        const lines = plan.diff.map(
          (item: any) => `${item.ref} ${item.field}: ${item.before ?? "(空)"} → ${item.after}`,
        );
        return [
          `已生成修改计划（${plan.planId}），等待用户在卡片确认：`,
          ...lines,
          "注意：确认前不会写入任何文件。",
        ].join("\n");
      } catch (err) {
        return `无法生成修改计划：${err instanceof Error ? err.message : String(err)}`;
      }
    },
  });

  const proposeSymbolDelete = new DynamicStructuredTool({
    name: "kicad_propose_symbol_delete",
    description:
      "删除原理图中的指定器件（按位号），生成可回滚计划。不会自动删除相连导线；确认前不写入。当前只支持删除器件，不支持新增器件或改连线。",
    schema: z.object({
      refs: z
        .array(z.string())
        .min(1)
        .max(20)
        .describe("要删除的位号，例如 [\"R1\",\"C2\"]"),
    }),
    func: async ({ refs }) => {
      if (!ctx.proposePlan) {
        return "当前会话不支持修改，只能在工程详情页手动发起。";
      }
      try {
        const plan = await ctx.proposePlan([{ op: "delete_symbol", refs }]);
        const lines = plan.diff.map((item: any) => `删除器件 ${item.ref}`);
        return [
          `已生成原理图删除计划（${plan.planId}），等待用户在卡片确认：`,
          ...lines,
          "注意：相连导线不会自动删除，执行后请检查浮空连线并运行 ERC。",
        ].join("\n");
      } catch (err) {
        return `无法生成删除计划：${err instanceof Error ? err.message : String(err)}`;
      }
    },
  });

  const getSelection = new DynamicStructuredTool({
    name: "kicad_get_selection",
    description:
      "读取 KiCad 当前选中的对象（走线、器件等），用于回答“我选了什么”或执行“把选中的走线改成 0.3mm”之前的确认。",
    schema: z.object({}),
    func: async () => {
      try {
        const result = (await requestDevice(
          ctx.userId,
          ctx.project.device_id,
          "pcb.selection",
          {},
          20000,
        )) as any;

        if (!result?.count) return "当前没有选中对象。";
        return result.items
          .map((item: any) => {
            const bits = [item.type];
            if (item.id) bits.push(`id=${item.id}`);
            if (item.ref) bits.push(item.ref);
            if (item.net) bits.push(`net=${item.net}`);
            if (typeof item.widthMm === "number") bits.push(`width=${item.widthMm}mm`);
            if (typeof item.x === "number") bits.push(`@(${item.x}, ${item.y})`);
            return bits.join(" ");
          })
          .join("\n");
      } catch (err) {
        return `读取选择失败：${err instanceof Error ? err.message : String(err)}`;
      }
    },
  });

  const getNetclasses = new DynamicStructuredTool({
    name: "kicad_get_netclasses",
    description:
      "读取当前 PCB 的网络类（netclass）及默认线宽，用于“按网络类统一线宽”这类批量修改。",
    schema: z.object({}),
    func: async () => {
      try {
        const result = (await requestDevice(
          ctx.userId,
          ctx.project.device_id,
          "pcb.netclasses",
          { pathHash: ctx.project.path_hash },
          30000,
        )) as any;

        const classes = result?.netclasses ?? [];
        if (!classes.length) return "没有读到网络类。";
        return classes
          .map(
            (item: any) =>
              `${item.name}: ${item.nets} 个网络${item.trackWidthMm ? `，默认 ${item.trackWidthMm}mm` : ""}`,
          )
          .join("\n");
      } catch (err) {
        return `读取网络类失败：${err instanceof Error ? err.message : String(err)}`;
      }
    },
  });

  const readSchematicGeometry = new DynamicStructuredTool({
    name: "kicad_read_schematic_geometry",
    description:
      "读取原理图几何：器件位号/库 ID/坐标、导线 uuid/端点、标签。移动器件、增删导线前先调用它获取当前坐标。",
    schema: z.object({}),
    func: async () => {
      try {
        const result = (await requestDevice(
          ctx.userId,
          ctx.project.device_id,
          "schematic.geometry",
          { pathHash: ctx.project.path_hash },
          30000,
        )) as any;
        const symbols = Array.isArray(result?.symbols) ? result.symbols : [];
        const wires = Array.isArray(result?.wires) ? result.wires : [];
        const labels = Array.isArray(result?.labels) ? result.labels : [];
        const lines: string[] = [];
        lines.push(
          `器件 ${symbols.length} 个，导线 ${wires.length} 根，标签 ${labels.length} 个`,
        );
        for (const symbol of symbols.slice(0, 120)) {
          lines.push(
            `- ${symbol.file ? `[${symbol.file}] ` : ""}${symbol.ref} ${symbol.libId || "?"} @(${symbol.x}, ${symbol.y})${
              symbol.angle ? ` ${symbol.angle}°` : ""
            }`,
          );
        }
        for (const wire of wires.slice(0, 80)) {
          const points = Array.isArray(wire.points) ? wire.points : [];
          lines.push(
            `- wire ${wire.uuid}${wire.file ? ` [${wire.file}]` : ""}: ${points
              .map((point: any) => `(${point.x}, ${point.y})`)
              .join(" → ")}`,
          );
        }
        for (const label of labels.slice(0, 40)) {
          lines.push(`- label ${label.text} @(${label.x}, ${label.y})`);
        }
        return lines.join("\n");
      } catch (err) {
        return `读取原理图几何失败：${err instanceof Error ? err.message : String(err)}`;
      }
    },
  });

  const proposeSchematicChange = new DynamicStructuredTool({
    name: "kicad_propose_schematic_change",
    description:
      "生成原理图结构修改计划：move_symbol=移动器件；add_symbol=新增一个与工程已有器件同 libId 的器件；add_wire/delete_wire/move_wire=增删改导线。只生成计划，用户在卡片确认后才写入。新增器件不会自动连线，移动器件不会自动移动导线。",
    schema: z.object({
      kind: z.enum([
        "move_symbol",
        "add_symbol",
        "add_wire",
        "delete_wire",
        "move_wire",
      ]),
      ref: z.string().optional().describe("move_symbol/add_symbol 的位号"),
      libId: z
        .string()
        .optional()
        .describe("add_symbol 的库 ID，例如 Device:R；必须是工程中已存在的 libId"),
      value: z.string().optional().describe("add_symbol 的 Value"),
      xMm: z.number().optional().describe("move_symbol/add_symbol 的目标 X"),
      yMm: z.number().optional().describe("move_symbol/add_symbol 的目标 Y"),
      x1Mm: z.number().optional().describe("导线起点 X"),
      y1Mm: z.number().optional().describe("导线起点 Y"),
      x2Mm: z.number().optional().describe("导线终点 X"),
      y2Mm: z.number().optional().describe("导线终点 Y"),
      uuid: z.string().optional().describe("delete_wire/move_wire 的导线 uuid"),
      file: z.string().optional().describe("add_wire 的目标原理图文件名，默认第一张"),
    }),
    func: async (input) => {
      if (!ctx.proposePlan) {
        return "当前会话不支持修改，只能在工程详情页手动发起。";
      }
      let op: Record<string, unknown>;
      if (input.kind === "move_symbol") {
        if (!input.ref || input.xMm === undefined || input.yMm === undefined) {
          return "move_symbol 需要 ref、xMm、yMm。";
        }
        op = { op: "move_symbol", ref: input.ref, xMm: input.xMm, yMm: input.yMm };
      } else if (input.kind === "add_symbol") {
        if (
          !input.libId ||
          !input.ref ||
          input.xMm === undefined ||
          input.yMm === undefined
        ) {
          return "add_symbol 需要 libId、ref、xMm、yMm。";
        }
        op = {
          op: "add_symbol",
          libId: input.libId,
          ref: input.ref,
          value: input.value || "",
          xMm: input.xMm,
          yMm: input.yMm,
        };
      } else if (input.kind === "add_wire") {
        if (
          input.x1Mm === undefined ||
          input.y1Mm === undefined ||
          input.x2Mm === undefined ||
          input.y2Mm === undefined
        ) {
          return "add_wire 需要 x1Mm、y1Mm、x2Mm、y2Mm。";
        }
        op = {
          op: "add_wire",
          x1Mm: input.x1Mm,
          y1Mm: input.y1Mm,
          x2Mm: input.x2Mm,
          y2Mm: input.y2Mm,
          file: input.file,
        };
      } else if (input.kind === "delete_wire") {
        if (!input.uuid) return "delete_wire 需要 uuid。";
        op = { op: "delete_wire", uuid: input.uuid };
      } else {
        if (
          !input.uuid ||
          input.x1Mm === undefined ||
          input.y1Mm === undefined ||
          input.x2Mm === undefined ||
          input.y2Mm === undefined
        ) {
          return "move_wire 需要 uuid 和四个坐标。";
        }
        op = {
          op: "move_wire",
          uuid: input.uuid,
          x1Mm: input.x1Mm,
          y1Mm: input.y1Mm,
          x2Mm: input.x2Mm,
          y2Mm: input.y2Mm,
        };
      }

      try {
        const plan = await ctx.proposePlan([op]);
        const lines = plan.diff.map(
          (item: any) =>
            `${item.ref || ""} ${item.field || ""}: ${item.before ?? "-"} → ${item.after ?? "-"}`.trim(),
        );
        return [
          `已生成原理图修改计划（${plan.planId}），等待用户在卡片确认：`,
          ...lines,
          ...(plan.warnings ?? []).map(
            (warning: any) =>
              `注意：${warning.ref ? `${warning.ref}：` : ""}${warning.message}`,
          ),
          "确认前不会写入任何文件。",
        ].join("\n");
      } catch (err) {
        return `无法生成原理图修改计划：${err instanceof Error ? err.message : String(err)}`;
      }
    },
  });

  const proposeBatch = new DynamicStructuredTool({
    name: "kicad_propose_batch",
    description:
      "把同一通道的多个修改合并成一个计划，用户一次确认就全部执行。修改请求应优先用这个工具，不要把一个完整修复拆成很多小计划。原理图 ops 支持 set_value/set_field/delete_symbol/move_symbol/add_symbol/add_wire/delete_wire/move_wire；PCB ops 支持 set_track_width/move_footprint/rotate_footprint/delete_items/refill_zones。",
    schema: z.object({
      channel: z.enum(["schematic", "pcb"]),
      ops: z
        .array(z.record(z.any()))
        .min(1)
        .max(50)
        .describe(
          "op 对象数组；例如原理图 [{op:'move_symbol',ref:'U1',xMm:120,yMm:80},{op:'add_wire',x1Mm:0,y1Mm:0,x2Mm:10,y2Mm:0}]；PCB [{op:'move_footprint',ref:'C1',dxMm:-2,dyMm:0}]",
        ),
    }),
    func: async ({ channel, ops }) => {
      if (!ctx.proposePlan) {
        return "当前会话不支持修改，只能在工程详情页手动发起。";
      }
      try {
        const plan = await ctx.proposePlan(ops as Array<Record<string, unknown>>, channel);
        const lines = plan.diff.map(
          (item: any) =>
            `${item.ref || ""} ${item.field || ""}: ${item.before ?? "-"} → ${item.after ?? "-"}`.trim(),
        );
        const shown = lines.slice(0, 40);
        return [
          `已生成${channel === "pcb" ? " PCB " : "原理图"}批量修改计划（${plan.planId}），共 ${plan.diff.length} 项，等待用户确认：`,
          ...shown,
          lines.length > shown.length ? `…… 其余 ${lines.length - shown.length} 项省略` : "",
          ...(plan.warnings ?? []).map(
            (warning: any) =>
              `注意：${warning.ref ? `${warning.ref}：` : ""}${warning.message}`,
          ),
          "确认一次即可执行全部修改；确认前不会写入任何文件。",
        ]
          .filter(Boolean)
          .join("\n");
      } catch (err) {
        return `无法生成批量修改计划：${err instanceof Error ? err.message : String(err)}`;
      }
    },
  });

  const proposePcbChange = new DynamicStructuredTool({
    name: "kicad_propose_pcb_change",
    description:
      "为当前工程的 PCB 生成可回滚的修改计划：按网络或当前选中走线批量改线宽，按位号移动/旋转器件，删除当前选中对象，按 DRC/选中对象 id 删除指定对象（走线/过孔/器件/焊盘，需用户明确要求），或重灌覆铜。只生成计划，用户在卡片确认后才写入。需要 KiCad 正在打开该工程的 PCB。",
    schema: z.object({
      kind: z.enum([
        "track_width",
        "move_footprint",
        "rotate_footprint",
        "delete_selection",
        "delete_items",
        "refill_zones",
      ]),
      scope: z
        .enum(["net", "netclass", "selected"])
        .optional()
        .describe("track_width 的匹配方式：net 按网络名，netclass 按网络类，selected 用当前选中走线"),
      net: z.string().optional().describe("scope=net 时的网络名，例如 V3_3"),
      netclass: z.string().optional().describe("scope=netclass 时的网络类名，例如 POWER"),
      widthMm: z.number().optional().describe("track_width 的新线宽，单位 mm"),
      ref: z.string().optional().describe("器件位号，例如 U1"),
      dxMm: z.number().optional().describe("move_footprint 的 X 位移（mm）"),
      dyMm: z.number().optional().describe("move_footprint 的 Y 位移（mm）"),
      angleDeg: z.number().optional().describe("rotate_footprint 的目标角度（度）"),
      ids: z
        .array(z.string())
        .max(20)
        .optional()
        .describe(
          "delete_items 要删除的对象 id；来自 kicad_run_drc 违规项的 item.uuid，或 kicad_get_selection 的 id。用户明确要求时可以删除走线、过孔、器件或焊盘；必须说明将删除的对象。",
        ),
    }),
    func: async ({ kind, scope, net, netclass, widthMm, ref, dxMm, dyMm, angleDeg, ids }) => {
      if (!ctx.proposePlan) return "当前会话不支持修改，只能在工程详情页手动发起。";

      let op: Record<string, unknown>;
      if (kind === "track_width") {
        if (typeof widthMm !== "number") return "改线宽需要 widthMm。";
        if (scope === "selected") {
          op = { op: "set_track_width", scope: "selected", widthMm };
        } else if (scope === "netclass") {
          if (!netclass) return "按网络类改线宽需要 netclass；可先调用 kicad_get_netclasses。";
          op = { op: "set_track_width", scope: "netclass", netclass, widthMm };
        } else {
          if (!net) return "按网络改线宽需要 net；也可以传 scope=selected 或 netclass。";
          op = { op: "set_track_width", scope: "net", net, widthMm };
        }
      } else if (kind === "move_footprint") {
        if (!ref) return "移动器件需要 ref。";
        if (Math.abs(dxMm ?? 0) < 0.001 && Math.abs(dyMm ?? 0) < 0.001) {
          return "移动器件需要非零 dxMm 或 dyMm；请根据 DRC 坐标估算避让距离。";
        }
        op = { op: "move_footprint", ref, dxMm: dxMm ?? 0, dyMm: dyMm ?? 0 };
      } else if (kind === "rotate_footprint") {
        if (!ref || typeof angleDeg !== "number") return "旋转器件需要 ref 与 angleDeg。";
        op = { op: "rotate_footprint", ref, angleDeg };
      } else if (kind === "delete_selection") {
        op = { op: "delete_items", scope: "selected" };
      } else if (kind === "delete_items") {
        const cleanIds = (ids ?? [])
          .map((id) => String(id).trim())
          .filter(Boolean);
        if (!cleanIds.length) {
          return "按 id 删除对象需要 ids；可先调用 kicad_run_drc 或 kicad_get_selection 获取。";
        }
        op = { op: "delete_items", ids: cleanIds };
      } else {
        op = { op: "refill_zones" };
      }

      try {
        const plan = await ctx.proposePlan([op], "pcb");
        const lines = plan.diff.slice(0, 10).map((item: any) => {
          if (item.kind === "track") {
            return `${item.net || "(无网络)"}: ${item.beforeMm} → ${item.afterMm} mm`;
          }
          if (item.kind === "delete") {
            return `删除 ${item.type} ${item.ref || item.net || item.id}`;
          }
          if (item.kind === "zone_refill") {
            return `重灌 ${item.zones} 个覆铜区`;
          }
          if (typeof item.afterX === "number") {
            return `${item.ref}: (${item.beforeX}, ${item.beforeY}) → (${item.afterX}, ${item.afterY})`;
          }
          return `${item.ref}: ${item.beforeDeg ?? "?"}° → ${item.afterDeg ?? "?"}°`;
        });
        return [
          `已生成 PCB 修改计划（${plan.planId}），共 ${plan.diff.length} 项，等待用户确认：`,
          ...lines,
          plan.diff.length > 10 ? `…… 其余 ${plan.diff.length - 10} 项省略` : "",
          "确认前不会保存任何修改。",
        ]
          .filter(Boolean)
          .join("\n");
      } catch (err) {
        return `无法生成 PCB 计划：${err instanceof Error ? err.message : String(err)}`;
      }
    },
  });

  const planDrcFixTool = new DynamicStructuredTool({
    name: "kicad_plan_drc_fix",
    description:
      "运行 DRC，针对“线宽低于最小值”（track_width）类违规生成可回滚修复计划：按违规对象 id 把线宽提到目标值。只生成计划，用户在卡片确认后才写入。",
    schema: z.object({
      targetWidthMm: z
        .number()
        .optional()
        .describe("目标线宽（mm）；不传时使用工程设计规则里的最小线宽"),
    }),
    func: async ({ targetWidthMm }) => {
      if (!ctx.planDrcFix) return "当前会话不支持自动修复，请在工程详情页手动发起。";
      try {
        const plan = await ctx.planDrcFix(targetWidthMm);
        const lines = plan.diff.slice(0, 10).map((item: any) => {
          if (item.kind === "track") {
            return `${item.net || "(无网络)"}: ${item.beforeMm} → ${item.afterMm} mm`;
          }
          return JSON.stringify(item);
        });
        return [
          `已生成 DRC 线宽修复计划（${plan.planId}），共 ${plan.diff.length} 项：`,
          ...lines,
          plan.diff.length > 10 ? `…… 其余 ${plan.diff.length - 10} 项省略` : "",
          "确认前不会写入；执行后可对比 DRC 新增/消除。",
        ]
          .filter(Boolean)
          .join("\n");
      } catch (err) {
        return `无法生成修复计划：${err instanceof Error ? err.message : String(err)}`;
      }
    },
  });

  const proposeFootprintField = new DynamicStructuredTool({
    name: "kicad_propose_footprint_field",
    description:
      "按封装批量修改原理图字段：例如给某个封装的所有器件统一 MPN、Description 或 Footprint。只生成计划，用户在卡片确认后才写入。",
    schema: z.object({
      footprint: z.string().min(1).describe("完整封装名，例如 Resistor_THT:R_Axial_DIN0207..."),
      field: z.string().min(1).describe("字段名，例如 MPN、Description；不能是 Reference"),
      value: z.string().min(0).max(200).describe("新的字段值"),
    }),
    func: async ({ footprint, field, value }) => {
      if (!ctx.proposePlan) return "当前会话不支持修改，只能在工程详情页手动发起。";
      if (field === "Reference") return "不支持按封装修改位号。";

      try {
        const plan = await ctx.proposePlan([
          { op: "set_field", footprint, field, value },
        ]);
        const lines = plan.diff.slice(0, 12).map((item: any) => {
          return `${item.ref} ${item.field}: ${item.before ?? "(空)"} → ${item.after}`;
        });
        return [
          `已生成按封装的字段修改计划（${plan.planId}），共 ${plan.diff.length} 项：`,
          ...lines,
          plan.diff.length > 12 ? `…… 其余 ${plan.diff.length - 12} 项省略` : "",
          "确认前不会写入文件。",
        ]
          .filter(Boolean)
          .join("\n");
      } catch (err) {
        return `无法生成修改计划：${err instanceof Error ? err.message : String(err)}`;
      }
    },
  });

  const partSearch = new DynamicStructuredTool({
    name: "hq_part_search",
    description:
      "通过华秋 EDA 公共器件库搜索电子元器件（无需登录）。返回 MPN、厂商、封装、描述，以及是否有符号/封装。用于选型、替代料、给 BOM 补真实料号。",
    schema: z.object({
      query: z.string().min(1).max(200).describe("型号/描述关键词，例如 STM32F103、0402 10k 电阻"),
      limit: z.number().int().min(1).max(20).optional().describe("返回条数，默认 8"),
      requireEdaModel: z.boolean().optional().describe("只返回有符号/封装的器件，默认 false"),
    }),
    func: async ({ query, limit, requireEdaModel }) => {
      try {
        const result = await searchParts(query, {
          limit: limit ?? 8,
          requireEdaModel: requireEdaModel ?? false,
        });
        if (!result.parts.length) return `没有找到与 "${query}" 匹配的器件。`;

        const lines = result.parts.map((part) => {
          const flags = [part.hasSymbol ? "符号" : "", part.hasFootprint ? "封装" : ""]
            .filter(Boolean)
            .join("/");
          return [
            `${part.mpn}`,
            part.manufacturer,
            part.package || "-",
            flags || "无EDA模型",
            part.description || "",
          ].join(" | ");
        });

        return [`共 ${result.total} 条，前 ${result.parts.length} 条：`, ...lines].join("\n");
      } catch (err) {
        return `器件搜索失败：${err instanceof Error ? err.message : String(err)}`;
      }
    },
  });

  return [
    overview,
    readNetlist,
    readBom,
    partSearch,
    runErc,
    runDrc,
    getSelection,
    getNetclasses,
    readSchematicGeometry,
    proposeValueChange,
    proposeSymbolDelete,
    proposeFootprintField,
    proposeSchematicChange,
    proposeBatch,
    proposePcbChange,
    planDrcFixTool,
  ];
}

export function buildProjectSystemPrompt(ctx: ProjectToolContext): string {
  const counts = ctx.projection.counts ?? {};
  return [
    "你是 KiCad 工程助手，围绕用户当前导入的 KiCad 工程回答问题。",
    `当前工程：${ctx.project.name}（${counts.sheets ?? 0} 页 / ${counts.components ?? 0} 器件 / ${counts.nets ?? 0} 网络）。`,
    "事实来源：下面的投影摘要，以及 eda_project_overview / eda_read_netlist / eda_read_bom / kicad_run_erc / kicad_run_drc 五个工具。",
    "规则：",
    "1. 涉及具体位号、网络、封装、数量时必须先查工具或引用摘要，不确定就说不确定，禁止编造料号或连接。",
    "2. 把“网表事实”和“设计建议”分开表述；建议要说明依据。",
    "3. 默认只能读取和检查；用户明确要求修改值时，调用 kicad_propose_value_change 生成计划；涉及 PCB 线宽/移动/旋转/删除时，调用 kicad_propose_pcb_change；删除原理图器件时调用 kicad_propose_symbol_delete。多个同通道修改必须优先合并成一个 kicad_propose_batch 计划。所有写入都必须在卡片里确认后才会执行。",
    "4. 用户提到“选中的走线/器件”时，先调用 kicad_get_selection 确认当前选择，再用 scope=selected 生成计划；提到“按网络类统一线宽”时，先调用 kicad_get_netclasses，再用 scope=netclass。",
    "5. 用户要求“修复 DRC 线宽问题”时，调用 kicad_plan_drc_fix 生成计划。",
    "6. 其它 DRC（短路、间距等）只有在用户明确要求修复、且 kicad_run_drc 返回了具体 item uuid 时，才可以用 kicad_propose_pcb_change(kind=\"delete_items\", ids=[...]) 生成计划。必须逐条说明要删除的对象、位置和风险；禁止猜测 id、禁止批量删除、禁止自动执行。焊盘-焊盘短路优先用 move_footprint 微调较小的无源器件（电阻/电容），避免移动大芯片或连接器，不要删除焊盘。",
    "7. delete_items 可删除走线/过孔，也可在用户明确要求时删除器件/焊盘；必须逐条说明对象和影响，删除后检查 DRC。",
    "8. 用户要求“按封装统一字段/料号”时，调用 kicad_propose_footprint_field 生成计划。",
    "9. 回答使用中文，尽量引用位号（如 U1）、网络名（如 V3_3）和页码。",
    "10. ERC/DRC 结果只代表规则检查，不代表电气设计一定正确。",
    "11. 能力边界：原理图支持改 Value/字段、删除器件、移动器件、新增同类器件（libId 必须已存在于工程）、新增/删除/移动导线；暂不支持改网络名、自动布线、新增库中不存在的器件。结构操作前先用 kicad_read_schematic_geometry 查坐标；新增器件不会自动连线，移动器件不会自动移动导线，必须提示用户检查连接并运行 ERC。",
    "12. 用户要求“修复/优化/全部改完”时，先完整分析所有可修项，用 kicad_propose_batch 把所有能确定的修改放进同一个计划，一次确认全部执行；不要修一个点就生成一个计划让用户反复确认。确实无法确定的项单独列出，不要硬猜。跨原理图和 PCB 时最多分别生成两个计划。",
    "13. 同一轮回答最多生成一个计划（跨通道最多两个）；严禁对同一通道连续调用多次单 op 工具生成多个计划。",
    "14. 生成计划时，回答开头必须明确写“原理图修改计划”或“PCB 修改计划”，并说明修改对象；不要让用户猜是改原理图还是 PCB。",
    "",
    "修改请求的处理流程（必须遵守）：",
    "A. 用户提出修改、修复、调整、优化、删除、移动、改值等诉求时，不能只解释限制或回答“做不了”；必须给出至少一个具体方案。",
    "B. 先收集必要信息（kicad_get_selection / kicad_get_netclasses / kicad_run_drc / kicad_read_schematic_geometry），然后调用工具生成计划：改值/字段用 kicad_propose_value_change / kicad_propose_footprint_field；删器件用 kicad_propose_symbol_delete；移动器件、增删改导线、新增同类器件用 kicad_propose_schematic_change；多个同通道修改用 kicad_propose_batch 合并；线宽/移动/旋转/删除用 kicad_propose_pcb_change；线宽 DRC 用 kicad_plan_drc_fix。",
    "C. 只要存在受支持的操作，就必须实际调用工具生成计划，不能只停留在文字建议；存在多个方案时，为推荐方案生成计划，同时列出备选方案和风险，不要等用户再问一次。一次请求应尽量把所有能确定的修改合并成一个计划，只有跨原理图/PCB 时才拆成两个计划。",
    "D. 缺少关键参数时，采用最保守的默认假设生成计划，并在回答中明确假设；只有无法安全假设时才问一个最小问题。",
    "E. 确实没有对应能力时（如重新布线、改封装库），明确说明限制，并给出可执行的替代方案（移动器件、删除走线、手动步骤）或最接近的计划。",
    "F. 所有计划都必须在卡片确认后才执行；高风险操作不得自动执行。",
    "",
    "投影摘要：",
    overviewText(ctx),
    "",
    "再次强调：涉及修改/修复的请求，必须实际调用工具生成计划；不能只解释原因或给文字建议。",
  ].join("\n");
}
