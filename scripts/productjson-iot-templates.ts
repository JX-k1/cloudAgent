// 抽取平台「小程序 · 产品模板」目录，生成 vendor 可用的 iot 模板数据。
//
// 平台的小程序界面设计器在前端 `addons/control/modules` 里：
//   - `templates/catalog.js`：14 个品类模板（空调/风扇/窗帘/…）；
//   - `templates/normalize.js`：按模板展开控件（标识 = 类型_序号）；
//   - `components/control.js`：控件默认值（defaultData）与 `convertor`
//     （ui_data → iotserverJson.properties + iot_act_items）。
//
// 生成器（vendor/productjson-ts）运行在 Node 里，不能直接 import 这些 Vue 源码，
// 所以这里在开发/构建期把 14 个模板展开、转换，落成一份纯 JSON 数据：
//   vendor/productjson-ts/data/iot_templates.json
//
// 用法（PLATFORM_FRONT_DIR 指向平台的 `view/product/component` 目录）：
//   $env:PLATFORM_FRONT_DIR="G:\ruanjianshipengfei\zngy\front\newhome\src\view\product\component"
//   npx tsx scripts/productjson-iot-templates.ts

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_FRONT_DIR = String.raw`G:\ruanjianshipengfei\zngy\front\newhome\src\view\product\component`;
const OUT_FILE = path.resolve(
  process.cwd(),
  "vendor/productjson-ts/data/iot_templates.json",
);

function frontDir(): string {
  const raw = process.env.PLATFORM_FRONT_DIR?.trim() || DEFAULT_FRONT_DIR;
  const dir = path.resolve(raw);
  if (!fs.existsSync(dir)) throw new Error(`平台前端目录不存在：${dir}`);
  return dir;
}

/** control.js 顶部是 Vue/图标/校验工具三个仅运行时依赖。生成 JSON 只需要
 * defaultData / updateVersion / convertor，用等价桩替换即可。 */
function controlModuleSource(source: string): string {
  const stubbed = source
    .replace("import Vue from 'vue';", "const Vue = { set: (o, k, v) => { o[k] = v; } };")
    .replace("import * as Icon from './icon'", "const Icon = new Proxy({}, { get: () => '' });")
    .replace("import checkUtil from '@/utils/check.js'", "const checkUtil = {};");
  if (stubbed.includes("import ")) {
    throw new Error("control.js 的 import 结构变了，请同步更新抽取脚本");
  }
  return stubbed;
}

function copyAs(sourceFile: string, targetFile: string): void {
  fs.writeFileSync(targetFile, fs.readFileSync(sourceFile, "utf8"), "utf8");
}

async function main(): Promise<void> {
  const front = frontDir();
  const modulesDir = path.join(front, "addons/control/modules");
  const controlFile = path.join(modulesDir, "components/control.js");
  const catalogFile = path.join(modulesDir, "templates/catalog.js");
  const normalizeFile = path.join(modulesDir, "templates/normalize.js");
  for (const file of [controlFile, catalogFile, normalizeFile]) {
    if (!fs.existsSync(file)) throw new Error(`平台前端缺少文件：${file}`);
  }

  // 写到临时目录再 import：这些是平台源码，不能留在仓库里被 tsc/eslint 扫描。
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "productjson-iot-"));
  const controlCopy = path.join(tmp, "control.mjs");
  const catalogCopy = path.join(tmp, "catalog.mjs");
  const normalizeCopy = path.join(tmp, "normalize.mjs");
  try {
    fs.writeFileSync(controlCopy, controlModuleSource(fs.readFileSync(controlFile, "utf8")), "utf8");
    copyAs(catalogFile, catalogCopy);
    copyAs(normalizeFile, normalizeCopy);

    process.env.DEF_IMG = process.env.DEF_IMG || "";
    const control = (await import(pathToFileURL(controlCopy).href)).default;
    const { PRODUCT_TEMPLATES } = await import(pathToFileURL(catalogCopy).href);
    const { buildTemplateItems } = await import(pathToFileURL(normalizeCopy).href);

    if (!control?.defaultData?.page || !control?.convertor?.all) {
      throw new Error("平台控件模块结构变了：缺 defaultData / convertor.all");
    }
    if (!Array.isArray(PRODUCT_TEMPLATES) || PRODUCT_TEMPLATES.length === 0) {
      throw new Error("产品模板目录为空");
    }

    const templates: Record<string, any> = {};
    for (const tpl of PRODUCT_TEMPLATES) {
      const items = buildTemplateItems(tpl, control.defaultData, []);
      // 与前端 onUiAddTemplate 一致：插入后先补齐历史字段，再转换。
      control.updateVersion.all({ items });
      const page = JSON.parse(JSON.stringify(control.defaultData.page));
      if (tpl.page) Object.assign(page.params, tpl.page);

      const converted = control.convertor.all({ page, items });
      templates[tpl.key] = {
        key: tpl.key,
        name: tpl.name,
        family: tpl.family,
        desc: tpl.desc || "",
        page,
        items,
        profile: converted.profile,
        properties: converted.properties,
        act_items: converted.act_items,
      };
      console.log(
        `  ${tpl.key.padEnd(14)} ${tpl.name.padEnd(6)} 控件 ${String(items.length).padStart(2)} 个` +
          ` · 物模型 ${converted.properties.length} 项 · 动作 ${converted.act_items.length} 组`,
      );
    }

    const payload = {
      version: 1,
      source: "platform front-end: view/product/component/addons/control/modules",
      generatedAt: new Date().toISOString().slice(0, 10),
      templates,
    };
    fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
    fs.writeFileSync(OUT_FILE, `${JSON.stringify(payload, null, 1)}\n`, "utf8");
    const size = fs.statSync(OUT_FILE).size;
    console.log(`\n已写入 ${OUT_FILE}（${(size / 1024).toFixed(1)} KB，${Object.keys(templates).length} 个模板）`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

await main();
