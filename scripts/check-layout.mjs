// 启动前布局自检：拦住「旧目录覆盖新模块」导致的启动崩溃。
//
// 背景：历史版本把配置放在 src/config/index.ts。若部署目录里残留了这个目录、同时又缺
// src/config.ts，tsx/Node 会解析到旧目录，启动时报
//   SyntaxError: The requested module '../config' does not provide an export named 'loadConfig'
// 这类错误发生在模块链接阶段，应用代码里无法捕获，所以放在启动前用文件系统检查。

import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const legacyDir = path.join(root, "src", "config");
const configFile = path.join(root, "src", "config.ts");

const problems = [];

if (fs.existsSync(legacyDir)) {
  problems.push(
    `检测到旧目录 src/config/（历史版本把配置放在 src/config/index.ts），它会和新模块 src/config.ts 冲突。请删除：rm -rf src/config`,
  );
}

if (!fs.existsSync(configFile)) {
  problems.push("缺少 src/config.ts（当前版本必须存在，且导出 loadConfig）。请用完整代码重新部署。");
} else {
  const text = fs.readFileSync(configFile, "utf8");
  if (!/export\s+function\s+loadConfig/.test(text)) {
    problems.push(
      "src/config.ts 不是当前版本（没有 `export function loadConfig`）。请用完整代码重新部署，不要只覆盖部分文件。",
    );
  }
}

if (problems.length) {
  console.error("\n启动自检失败：\n- " + problems.join("\n- ") + "\n");
  process.exit(1);
}

console.log("启动自检通过：src/config.ts 正常，没有残留的 src/config/ 目录");
