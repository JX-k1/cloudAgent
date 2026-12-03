import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

// MySQL 8.0.22+ 收紧了 prepared statement 的参数类型推断：mysql2 把 JS number 当 DOUBLE 发送，
// 而 LIMIT/OFFSET 只接受整数，于是 execute 会报 "Incorrect arguments to mysqld_stmt_execute"。
// 分页查询一律用 query()（客户端转义、文本协议）或把整数直接拼进 SQL。

const ROOT = path.join(process.cwd(), "src");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

test("分页查询不再通过 execute 绑定 LIMIT/OFFSET 占位符", () => {
  const problems: string[] = [];
  for (const file of walk(ROOT)) {
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      if (!/\.execute(<[^>]*>)?\(/.test(lines[index])) continue;
      for (let j = index + 1; j <= Math.min(index + 30, lines.length - 1); j += 1) {
        const text = lines[j].trim();
        // 注释里提到 LIMIT ? 不算（本文件就在说明原因）
        if (/^(\/\/|\*|\/\*)/.test(text)) continue;
        if (/LIMIT \?|OFFSET \?/.test(text)) {
          problems.push(`${path.relative(ROOT, file)}:${index + 1}`);
          break;
        }
        if (/^\)/.test(text)) break;
      }
    }
  }
  assert.deepEqual(problems, [], `这些地方仍用 execute 绑定 LIMIT/OFFSET：\n${problems.join("\n")}`);
});
