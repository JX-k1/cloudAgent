// SFC 模板语法校验。
//
// 为什么需要它：`vue-tsc` 对模板里「属性值中出现裸引号」这类语法错误不够敏感，
// 之前 `title="... \"关键词\" ..."` 就是 vue-tsc 通过、vite dev/build 才报错。
// 这个脚本用真正的 @vue/compiler-sfc 解析每个 .vue 的模板，几秒内扫完整个 src。
//
// 用法：npm run sfc-check（在 frontend/ 下）

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse, compileTemplate } from "@vue/compiler-sfc";

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(here, "../src");

function walk(dir) {
  const result = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...walk(full));
    else if (entry.name.endsWith(".vue")) result.push(full);
  }
  return result;
}

let failed = 0;
let checked = 0;

for (const file of walk(srcDir)) {
  checked += 1;
  const source = fs.readFileSync(file, "utf8");
  const { descriptor, errors } = parse(source, { filename: file });
  if (errors.length) {
    failed += 1;
    console.log(`FAIL ${path.relative(here, file)}`);
    for (const error of errors) console.log(`  parse: ${error.message}`);
    continue;
  }
  if (!descriptor.template) continue;
  const result = compileTemplate({
    source: descriptor.template.content,
    filename: file,
    id: path.basename(file),
  });
  if (result.errors.length) {
    failed += 1;
    console.log(`FAIL ${path.relative(here, file)}`);
    for (const error of result.errors) {
      console.log(`  template: ${typeof error === "string" ? error : error.message}`);
    }
  }
}

console.log(`\n检查 ${checked} 个 .vue，失败 ${failed} 个`);
if (failed) process.exitCode = 1;
