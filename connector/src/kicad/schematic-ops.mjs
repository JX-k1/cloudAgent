// Reversible schematic edits: change symbol values / fields by reference.
//
// Only string literals are spliced back into the original file, so formatting,
// UUIDs, layout and lib_symbols stay byte-identical elsewhere.

import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  child,
  children,
  escapeString,
  parseSexpr,
  textValue,
} from "./sexpr.mjs";

export const SUPPORTED_OPS = new Set([
  "set_value",
  "set_field",
  "delete_symbol",
  "move_symbol",
  "add_symbol",
  "add_wire",
  "delete_wire",
  "move_wire",
]);

function numeric(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function nodeNumber(node, index) {
  return numeric(textValue(node?.items?.[index] ?? null));
}

function formatNumber(value) {
  return String(Math.round(value * 10000) / 10000);
}

function shiftAts(text, dx, dy) {
  return text.replace(
    /\(at\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)(\s+-?\d+(?:\.\d+)?)?\)/g,
    (_match, rawX, rawY, angle) =>
      `(at ${formatNumber(Number(rawX) + dx)} ${formatNumber(
        Number(rawY) + dy,
      )}${angle ?? ""})`,
  );
}

function wirePoints(node) {
  const pts = child(node, "pts");
  return children(pts, "xy")
    .map((xy) => ({
      x: nodeNumber(xy, 1),
      y: nodeNumber(xy, 2),
      node: xy,
    }))
    .filter((point) => point.x !== null && point.y !== null);
}

function wireText(points, uuid) {
  const coords = points
    .map((point) => `(xy ${formatNumber(point.x)} ${formatNumber(point.y)})`)
    .join(" ");
  return `(wire
    (pts
      ${coords}
    )
    (stroke
      (width 0)
      (type default)
    )
    (uuid "${uuid}")
  )`;
}

function findWire(schematics, uuid) {
  for (const schematic of schematics) {
    for (const node of children(schematic.root, "wire")) {
      if (textValue(child(node, "uuid")) === uuid) {
        return { schematic, node, points: wirePoints(node) };
      }
    }
  }
  return null;
}

export async function readProjectSchematics(dir) {
  const entries = await fs.readdir(dir).catch(() => []);
  const files = entries.filter((name) => name.toLowerCase().endsWith(".kicad_sch"));

  const schematics = [];
  for (const name of files) {
    const file = path.join(dir, name);
    const text = await fs.readFile(file, "utf8");
    schematics.push({ name, file, text, root: parseSexpr(text) });
  }
  return schematics;
}

export function collectSymbols(schematic) {
  const symbols = [];
  for (const node of children(schematic.root, "symbol")) {
    const properties = new Map();
    for (const property of children(node, "property")) {
      const name = property.items[1];
      const value = property.items[2];
      if (name?.type !== "string" || !value) continue;
      properties.set(name.value, {
        value: value.type === "string" ? value.value : String(value.value ?? ""),
        node: value,
      });
    }

    const reference = properties.get("Reference")?.value;
    if (!reference) continue;

    symbols.push({
      schematic,
      node,
      ref: reference,
      libId: textValue(child(node, "lib_id")),
      unit: textValue(child(node, "unit")),
      properties,
    });
  }
  return symbols;
}

function fieldTarget(op) {
  if (op.op === "set_value") {
    return { field: "Value", value: String(op.value ?? "") };
  }
  const field = String(op.field ?? "").trim();
  if (!field || field === "Reference") return null;
  return { field, value: String(op.value ?? "") };
}

/**
 * Dry-run: compute a per-reference diff and the exact string spans to replace.
 * Never writes files.
 */
export function planSchematicOps(schematics, ops) {
  const allSymbols = schematics.flatMap((schematic) => collectSymbols(schematic));
  const byRef = new Map();
  for (const symbol of allSymbols) {
    const list = byRef.get(symbol.ref) ?? [];
    list.push(symbol);
    byRef.set(symbol.ref, list);
  }

  const changes = [];
  const diff = [];
  const errors = [];
  const warnings = [];

  for (const op of ops) {
    if (!op || !SUPPORTED_OPS.has(op.op)) {
      errors.push({ ref: null, message: `不支持的 op：${op?.op ?? "(empty)"}` });
      continue;
    }

    if (op.op === "delete_symbol") {
      const refs = Array.isArray(op.refs) ? op.refs.map(String) : [];
      if (!refs.length) {
        errors.push({ ref: null, message: "delete_symbol 需要 refs" });
        continue;
      }
      for (const ref of [...new Set(refs)]) {
        const symbols = byRef.get(ref);
        if (!symbols?.length) {
          errors.push({ ref, message: `找不到位号 ${ref}` });
          continue;
        }
        for (const symbol of symbols) {
          changes.push({
            file: symbol.schematic.file,
            start: symbol.node.start,
            end: symbol.node.end,
            value: "",
            delete: true,
          });
        }
        diff.push({
          ref,
          action: "delete",
          field: "Symbol",
          before: "存在",
          after: "删除",
          blocks: symbols.length,
        });
        warnings.push({
          ref,
          message: "删除器件不会自动删除相连导线；执行后请检查浮空连线并运行 ERC",
        });
      }
      continue;
    }

    if (op.op === "move_symbol") {
      const ref = String(op.ref ?? "").trim();
      const x = numeric(op.xMm);
      const y = numeric(op.yMm);
      if (!ref || x === null || y === null) {
        errors.push({ ref: ref || null, message: "move_symbol 需要 ref、xMm、yMm" });
        continue;
      }
      const symbols = byRef.get(ref);
      if (!symbols?.length) {
        errors.push({ ref, message: `找不到位号 ${ref}` });
        continue;
      }
      if (symbols.length > 1) {
        errors.push({ ref, message: `${ref} 是多单元符号，暂不支持整体移动` });
        continue;
      }
      const symbol = symbols[0];
      const at = child(symbol.node, "at");
      const oldX = nodeNumber(at, 1);
      const oldY = nodeNumber(at, 2);
      if (oldX === null || oldY === null) {
        errors.push({ ref, message: `${ref} 没有有效坐标` });
        continue;
      }
      const dx = x - oldX;
      const dy = y - oldY;
      if (Math.abs(dx) < 0.0001 && Math.abs(dy) < 0.0001) {
        warnings.push({ ref, message: `${ref} 已经在目标位置` });
        continue;
      }
      const text = shiftAts(
        symbol.schematic.text.slice(symbol.node.start, symbol.node.end),
        dx,
        dy,
      );
      changes.push({
        file: symbol.schematic.file,
        start: symbol.node.start,
        end: symbol.node.end,
        value: text,
        raw: true,
      });
      diff.push({
        ref,
        action: "move",
        field: "位置",
        before: `(${formatNumber(oldX)}, ${formatNumber(oldY)})`,
        after: `(${formatNumber(x)}, ${formatNumber(y)})`,
      });
      warnings.push({
        ref,
        message: "移动符号不会自动移动相连导线；执行后请检查连接并运行 ERC",
      });
      continue;
    }

    if (op.op === "add_symbol") {
      const libId = String(op.libId ?? "").trim();
      const ref = String(op.ref ?? "").trim();
      const value = String(op.value ?? "").trim();
      const x = numeric(op.xMm);
      const y = numeric(op.yMm);
      if (!libId || !ref || x === null || y === null) {
        errors.push({
          ref: ref || null,
          message: "add_symbol 需要 libId、ref、xMm、yMm",
        });
        continue;
      }
      if (byRef.has(ref)) {
        errors.push({ ref, message: `位号 ${ref} 已存在` });
        continue;
      }
      const template = allSymbols.find((symbol) => symbol.libId === libId);
      if (!template) {
        errors.push({
          ref,
          message: `工程里没有 libId=${libId} 的符号；请先在 KiCad 中放置一个同类器件`,
        });
        continue;
      }
      const templateAt = child(template.node, "at");
      const oldX = nodeNumber(templateAt, 1);
      const oldY = nodeNumber(templateAt, 2);
      if (oldX === null || oldY === null) {
        errors.push({ ref, message: `模板器件 ${template.ref} 没有有效坐标` });
        continue;
      }

      let text = shiftAts(
        template.schematic.text.slice(template.node.start, template.node.end),
        x - oldX,
        y - oldY,
      );
      text = text.replace(/\(uuid\s+"[^"]+"\)/g, `(uuid "${randomUUID()}")`);
      text = text.replaceAll(`"${template.ref}"`, `"${ref}"`);
      if (value) {
        text = text.replace(
          /(\(property\s+"Value"\s+)"(?:[^"\\]|\\.)*"/,
          `$1"${escapeString(value)}"`,
        );
      }
      changes.push({
        file: template.schematic.file,
        start: template.schematic.root.end - 1,
        end: template.schematic.root.end - 1,
        value: `\n  ${text.trim()}\n`,
        raw: true,
      });
      diff.push({
        ref,
        action: "add",
        field: "新增器件",
        before: "-",
        after: `${libId} @(${formatNumber(x)}, ${formatNumber(y)})`,
      });
      warnings.push({
        ref,
        message: "新增器件不会自动连线；请用导线/标签连接后运行 ERC",
      });
      continue;
    }

    if (op.op === "add_wire") {
      const x1 = numeric(op.x1Mm);
      const y1 = numeric(op.y1Mm);
      const x2 = numeric(op.x2Mm);
      const y2 = numeric(op.y2Mm);
      if (x1 === null || y1 === null || x2 === null || y2 === null) {
        errors.push({ ref: null, message: "add_wire 需要 x1Mm/y1Mm/x2Mm/y2Mm" });
        continue;
      }
      const target = op.file
        ? schematics.find((s) => s.name === op.file || s.file === op.file)
        : schematics[0];
      if (!target) {
        errors.push({ ref: null, message: "找不到目标原理图文件" });
        continue;
      }
      const uuid = randomUUID();
      changes.push({
        file: target.file,
        start: target.root.end - 1,
        end: target.root.end - 1,
        value: `\n  ${wireText([{ x: x1, y: y1 }, { x: x2, y: y2 }], uuid)}\n`,
        raw: true,
      });
      diff.push({
        ref: "wire",
        action: "add",
        field: "新增导线",
        before: "-",
        after: `(${formatNumber(x1)}, ${formatNumber(y1)}) → (${formatNumber(x2)}, ${formatNumber(y2)})`,
      });
      warnings.push({
        ref: "wire",
        message: "新增导线后请运行 ERC，确认连接到目标引脚/网络",
      });
      continue;
    }

    if (op.op === "delete_wire") {
      const uuid = String(op.uuid ?? "").trim();
      const found = uuid ? findWire(schematics, uuid) : null;
      if (!found) {
        errors.push({ ref: uuid || null, message: "找不到要删除的导线 uuid" });
        continue;
      }
      const before = found.points
        .map((point) => `(${formatNumber(point.x)}, ${formatNumber(point.y)})`)
        .join(" → ");
      changes.push({
        file: found.schematic.file,
        start: found.node.start,
        end: found.node.end,
        value: "",
        delete: true,
      });
      diff.push({
        ref: "wire",
        action: "delete",
        field: "删除导线",
        before,
        after: "-",
      });
      warnings.push({
        ref: "wire",
        message: "删除导线可能改变网络连接；执行后请运行 ERC",
      });
      continue;
    }

    if (op.op === "move_wire") {
      const uuid = String(op.uuid ?? "").trim();
      const x1 = numeric(op.x1Mm);
      const y1 = numeric(op.y1Mm);
      const x2 = numeric(op.x2Mm);
      const y2 = numeric(op.y2Mm);
      if (!uuid || x1 === null || y1 === null || x2 === null || y2 === null) {
        errors.push({ ref: uuid || null, message: "move_wire 需要 uuid 和四个坐标" });
        continue;
      }
      const found = findWire(schematics, uuid);
      if (!found) {
        errors.push({ ref: uuid, message: "找不到要移动的导线 uuid" });
        continue;
      }
      const before = found.points
        .map((point) => `(${formatNumber(point.x)}, ${formatNumber(point.y)})`)
        .join(" → ");
      changes.push({
        file: found.schematic.file,
        start: found.node.start,
        end: found.node.end,
        value: wireText(
          [{ x: x1, y: y1 }, { x: x2, y: y2 }],
          uuid,
        ),
        raw: true,
      });
      diff.push({
        ref: "wire",
        action: "move",
        field: "移动导线",
        before,
        after: `(${formatNumber(x1)}, ${formatNumber(y1)}) → (${formatNumber(x2)}, ${formatNumber(y2)})`,
      });
      warnings.push({
        ref: "wire",
        message: "移动导线后请运行 ERC，确认网络连接",
      });
      continue;
    }

    const target = fieldTarget(op);
    if (!target) {
      errors.push({ ref: null, message: "set_field 需要合法的 field（不能是 Reference）" });
      continue;
    }

    const refs = Array.isArray(op.refs) ? op.refs.map(String) : [];
    if (!refs.length && typeof op.footprint === "string" && op.footprint.trim()) {
      const footprint = op.footprint.trim();
      for (const symbol of allSymbols) {
        if ((symbol.properties.get("Footprint")?.value || "") === footprint) {
          refs.push(symbol.ref);
        }
      }
    }
    const uniqueRefs = [...new Set(refs)];
    if (!uniqueRefs.length) {
      errors.push({
        ref: null,
        message: `${op.op} 需要 refs，或一个能匹配到器件的 footprint`,
      });
      continue;
    }
    if (target.value.length > 200) {
      errors.push({ ref: null, message: "值过长（最多 200 字符）" });
      continue;
    }

    for (const ref of uniqueRefs) {
      const symbols = byRef.get(ref);
      if (!symbols?.length) {
        errors.push({ ref, message: `找不到位号 ${ref}` });
        continue;
      }

      const before = new Set(
        symbols.map((symbol) => symbol.properties.get(target.field)?.value ?? null),
      );
      if (before.size > 1) {
        errors.push({ ref, message: `${ref} 的 ${target.field} 在多个单元中不一致，拒绝修改` });
        continue;
      }

      const previous = [...before][0] ?? null;
      if (previous === target.value) {
        warnings.push({ ref, message: `${ref} 的 ${target.field} 已经是目标值` });
        continue;
      }

      const spans = [];
      let missing = false;
      for (const symbol of symbols) {
        const property = symbol.properties.get(target.field);
        if (!property) {
          missing = true;
          continue;
        }
        spans.push({
          file: symbol.schematic.file,
          start: property.node.start,
          end: property.node.end,
        });
      }

      if (missing || !spans.length) {
        errors.push({ ref, message: `${ref} 没有 ${target.field} 字段` });
        continue;
      }

      for (const span of spans) changes.push({ ...span, value: target.value });
      diff.push({
        ref,
        field: target.field,
        before: previous,
        after: target.value,
        blocks: spans.length,
      });
    }
  }

  return { diff, changes, errors, warnings };
}

export function describeSchematicGeometry(schematics) {
  const symbols = [];
  const wires = [];
  const labels = [];

  for (const schematic of schematics) {
    for (const symbol of collectSymbols(schematic)) {
      const at = child(symbol.node, "at");
      symbols.push({
        file: schematic.name,
        ref: symbol.ref,
        libId: symbol.libId,
        unit: symbol.unit,
        x: nodeNumber(at, 1),
        y: nodeNumber(at, 2),
        angle: nodeNumber(at, 3) ?? 0,
      });
    }
    for (const wire of children(schematic.root, "wire")) {
      wires.push({
        file: schematic.name,
        uuid: textValue(child(wire, "uuid")),
        points: wirePoints(wire).map((point) => ({ x: point.x, y: point.y })),
      });
    }
    for (const label of children(schematic.root, "label")) {
      const at = child(label, "at");
      labels.push({
        file: schematic.name,
        text: textValue(label),
        x: nodeNumber(at, 1),
        y: nodeNumber(at, 2),
      });
    }
  }

  return { symbols, wires, labels };
}

export function applyChanges(schematics, changes) {
  const byFile = new Map();
  for (const change of changes) {
    const list = byFile.get(change.file) ?? [];
    list.push(change);
    byFile.set(change.file, list);
  }

  const output = new Map();
  for (const schematic of schematics) {
    const list = byFile.get(schematic.file);
    if (!list?.length) continue;

    let text = schematic.text;
    const ordered = [...list].sort((a, b) => b.start - a.start);
    for (const change of ordered) {
      const literal = change.delete
        ? ""
        : change.raw
          ? String(change.value)
          : `"${escapeString(change.value)}"`;
      text = text.slice(0, change.start) + literal + text.slice(change.end);
    }
    output.set(schematic.file, text);
  }
  return output;
}

export async function writeFiles(output) {
  for (const [file, text] of output) {
    const temp = `${file}.jxagent.tmp`;
    await fs.writeFile(temp, text, "utf8");
    await fs.rename(temp, file);
  }
}
