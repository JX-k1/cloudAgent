/** 命令行入口（TypeScript 移植版，对齐 pj/cli.py）。
 *
 * 用法（在本目录下）：
 *   node src/cli.ts generate examples/spec_ci03t_lamp.json -o out.json
 *   node src/cli.ts validate out.json
 *   node src/cli.ts validate out.json --strict --json
 *   node src/cli.ts capability CI-03T
 *   node src/cli.ts selftest
 */

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { capability } from "./data.ts";
import { DataError, SpecError } from "./errors.ts";
import { build } from "./normalize.ts";
import type { ProductJson } from "./types.ts";
import { validate } from "./validate.ts";
import { realSamples, sampleRoots, wrapModelJson } from "./wrap.ts";

// 与 Python 版 pj/__init__.py 的 __version__ 对齐。
const VERSION = "0.1.0";

// parity 测试从 ../src/wrap.ts 直接取，这里再导出一次，方便调用方只 import cli.ts。
export { realSamples, sampleRoots, wrapModelJson } from "./wrap.ts";

// ------------------------------------------------------------------ 小工具

function out(line: string): void {
  process.stdout.write(line + "\n");
}

function err(line: string): void {
  process.stderr.write(line + "\n");
}

function msg(e: unknown): string {
  if (e && typeof (e as Error).message === "string") return (e as Error).message;
  return String(e);
}

function readJson(path: string): any {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJson(path: string, obj: any, pretty = false): void {
  const d = dirname(resolve(path));
  if (d && !existsSync(d)) mkdirSync(d, { recursive: true });
  // Python: ensure_ascii=False + 紧凑分隔符（或 indent=2），末尾补一个换行。
  const text = pretty ? JSON.stringify(obj, null, 2) : JSON.stringify(obj);
  writeFileSync(path, text + "\n", "utf8");
}

/** Python ``len()`` 的语义（对象按 key 数）。 */
function pyLen(v: any): number {
  if (v === null || v === undefined) return 0;
  if (typeof v === "string" || Array.isArray(v)) return v.length;
  if (typeof v === "object") return Object.keys(v).length;
  return 0;
}

// ------------------------------------------------------------------ 参数解析

class UsageError extends Error {}

interface ParsedArgs {
  cmd: string | null;
  pos: string[];
  out: string;
  pretty: boolean;
  validate: boolean;
  strict: boolean;
  json: boolean;
  help: boolean;
}

/** 手写解析，行为对齐 argparse：``-o X`` / ``--out X`` / ``--out=X`` 都支持。 */
function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = {
    cmd: null,
    pos: [],
    out: "out.json",
    pretty: false,
    validate: false,
    strict: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      parsed.help = true;
      continue;
    }
    if (a === "-o" || a === "--out") {
      if (i + 1 >= argv.length) throw new UsageError(`参数 ${a}: 需要值`);
      parsed.out = argv[++i];
      continue;
    }
    if (a.startsWith("--out=")) {
      parsed.out = a.slice("--out=".length);
      continue;
    }
    if (a.startsWith("-o=")) {
      parsed.out = a.slice("-o=".length);
      continue;
    }
    if (a === "--pretty") {
      parsed.pretty = true;
      continue;
    }
    if (a === "--validate") {
      parsed.validate = true;
      continue;
    }
    if (a === "--strict") {
      parsed.strict = true;
      continue;
    }
    if (a === "--json") {
      parsed.json = true;
      continue;
    }
    if (a.startsWith("-") && a !== "-") throw new UsageError(`无法识别的参数: ${a}`);
    if (parsed.cmd === null) parsed.cmd = a;
    else parsed.pos.push(a);
  }
  return parsed;
}

const USAGE =
  "usage: pj [-h] {generate,validate,capability,selftest} ...\n" +
  "\n" +
  `产品版本 JSON 生成器/校验器 v${VERSION}\n` +
  "\n" +
  "命令:\n" +
  "  generate    spec -> 可导入 JSON\n" +
  "  validate    校验可导入 JSON\n" +
  "  capability  打印模组能力字典\n" +
  "  selftest    自检：生成+校验+真实样本回归\n" +
  "\n" +
  "用法:\n" +
  "  pj generate <spec> [-o out.json] [--pretty] [--validate] [--strict]\n" +
  "  pj validate <file> [--strict] [--json]\n" +
  "  pj capability <module>\n" +
  "  pj selftest\n";

// --------------------------------------------------------------------- 命令

function cmdGenerate(args: ParsedArgs): number {
  const specPath = args.pos[0];
  if (!specPath) {
    err("pj: error: 缺少参数: spec");
    return 2;
  }
  let spec: any;
  try {
    spec = readJson(specPath);
  } catch (e) {
    err(`读取 spec 失败: ${msg(e)}`);
    return 2;
  }
  let doc: ProductJson;
  try {
    doc = build(spec);
  } catch (e) {
    if (e instanceof SpecError) {
      err(`生成失败: ${e.message}`);
      return 3;
    }
    if (e instanceof DataError) {
      err(`字典错误: ${e.message}`);
      return 4;
    }
    throw e;
  }
  writeJson(args.out, doc, args.pretty);
  out(`已生成: ${args.out}`);
  if (args.validate) {
    const rep = validate(doc, args.strict);
    out(rep.formatText());
    return rep.ok ? 0 : 5;
  }
  return 0;
}

function cmdValidate(args: ParsedArgs): number {
  const file = args.pos[0];
  if (!file) {
    err("pj: error: 缺少参数: file");
    return 2;
  }
  let doc: any;
  try {
    doc = readJson(file);
  } catch (e) {
    err(`读取文件失败: ${msg(e)}`);
    return 2;
  }
  const rep = validate(doc, args.strict);
  if (args.json) {
    out(JSON.stringify({ ok: rep.ok, items: rep.items }, null, 2));
  } else {
    out(rep.formatText());
    out(`\n结论: ${rep.ok ? "通过" : "不通过"}（错误 ${rep.errors().length}，告警 ${rep.warnings().length}）`);
  }
  return rep.ok ? 0 : 5;
}

function cmdCapability(args: ParsedArgs): number {
  const name = args.pos[0];
  if (!name) {
    err("pj: error: 缺少参数: module");
    return 2;
  }
  const cap = capability(name);
  out(JSON.stringify(cap, null, 2));
  return 0;
}

function mutateBlock(doc: any, name: string, fn: (o: any) => void): void {
  const ver = doc._ver_list[0];
  const obj = JSON.parse(ver[name]);
  fn(obj);
  ver[name] = JSON.stringify(obj);
}

function cmdSelftest(_args: ParsedArgs): number {
  // Python: here = dirname(dirname(abspath(__file__))) —— src/cli.ts 的上一级就是项目根。
  const here = dirname(dirname(fileURLToPath(import.meta.url)));
  const failures: string[] = [];

  const specPath = join(here, "examples", "spec_ci03t_lamp.json");
  out("== 1) 用示例 spec 生成 ==");
  const spec = readJson(specPath);
  const doc = build(spec);
  const ver0 = doc._ver_list![0];
  out(
    `   产品=${doc.p_name} 版本=${ver0.version} 行为数=${pyLen(JSON.parse(ver0.action_config as string))} 引脚数=${pyLen(JSON.parse(ver0.pin_config as string))}`,
  );

  out("== 2) 校验生成结果 ==");
  const rep = validate(doc);
  out(rep.formatText());
  if (!rep.ok) failures.push("示例 spec 生成结果未通过校验");

  out("== 3) 反向校验：故意破坏后应报错 ==");
  const cases: Array<[string, (d: any) => void]> = [
    ["缺 _export_product_", (d: any) => void delete d._export_product_],
    [
      "cmdWord 引用不存在的行为",
      (d: any) => mutateBlock(d, "cmd", (o: any) => void (o.cmdWord[0].action = "NoSuchAction")),
    ],
    [
      "引脚功能越界",
      (d: any) => mutateBlock(d, "pin_config", (o: any) => void (o[0].function = "UART9_TX")),
    ],
    [
      "唤醒词含数字",
      (d: any) => mutateBlock(d, "wakeup", (o: any) => void (o.wakeupWord[0].word = "你好2号")),
    ],
    ["配置块被写成对象", (d: any) => void (d._ver_list[0].signal = { number: "1" })],
  ];
  for (const [name, mutate] of cases) {
    const broken = JSON.parse(JSON.stringify(doc));
    mutate(broken);
    const r = validate(broken);
    const ok = !r.ok;
    out("   " + name.padEnd(28) + " " + (ok ? "已拦截" : "!!! 未拦截"));
    if (!ok) failures.push("未拦截: " + name);
  }

  out("== 4) 真实样本回归（chip/**/model.json 转导入格式后校验）==");
  const real = realSamples();
  if (!real.length) out("   跳过：未找到样本目录");
  for (const samplePath of real) {
    let wrapped: ProductJson;
    try {
      wrapped = wrapModelJson(samplePath);
    } catch (e) {
      out(`   ${basename(dirname(samplePath))} 转换失败: ${msg(e)}`);
      failures.push("样本转换失败: " + samplePath);
      continue;
    }
    const r = validate(wrapped);
    let tag = samplePath;
    for (const root of sampleRoots()) {
      if (root && isAbsolute(samplePath) && samplePath.startsWith(root)) {
        tag = relative(dirname(root), samplePath);
        break;
      }
    }
    out("   " + tag.padEnd(70) + " " + (r.ok ? "OK" : `FAIL(${r.errors().length})`));
    for (const e of r.errors().slice(0, 5)) {
      out(`      [${e.code}] ${e.path}: ${e.message}`);
    }
    if (!r.ok) failures.push("真实样本校验失败: " + tag);
  }

  out("\n== 结论 ==");
  if (failures.length) {
    for (const f of failures) out(" - " + f);
    return 5;
  }
  out("全部通过");
  return 0;
}

// --------------------------------------------------------------------- 入口

export function main(argv: string[] = process.argv.slice(2)): number {
  let args: ParsedArgs;
  try {
    args = parseArgs(argv);
  } catch (e) {
    err("pj: error: " + msg(e));
    err(USAGE.trimEnd());
    return 2;
  }
  if (args.help) {
    out(USAGE.trimEnd());
    return 0;
  }
  if (args.cmd === null) {
    out(USAGE.trimEnd());
    return 1;
  }
  switch (args.cmd) {
    case "generate":
      return cmdGenerate(args);
    case "validate":
      return cmdValidate(args);
    case "capability":
      return cmdCapability(args);
    case "selftest":
      return cmdSelftest(args);
    default:
      err(`pj: error: 未知子命令: ${args.cmd}`);
      err(USAGE.trimEnd());
      return 2;
  }
}

/** ``import.meta.main`` 在 Node 里没有，用 argv[1] 与模块路径比对（都取真实路径）。 */
function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const self = fileURLToPath(import.meta.url);
  try {
    return realpathSync(entry) === realpathSync(self);
  } catch {
    return resolve(entry) === resolve(self);
  }
}

if (isMain()) {
  // 用 exitCode 而不是 process.exit()：后者会立刻终止进程，管道上的大段输出可能被截断
  // （capability 一次要打 ~590 行）。语义上等同 Python 的 sys.exit(main())。
  process.exitCode = main();
}
