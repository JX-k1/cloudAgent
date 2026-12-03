#!/usr/bin/env node
/**
 * 迁移包静态检查：
 * - frontmatter 必需字段
 * - sources 引用是否存在
 * - 站内链接是否有对应页面
 * - 是否残留 localhost / 域名占位符
 *
 * 用法：node docs-site-migration/scripts/verify-migration.mjs
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const docsRoot = path.join(root, "docs");
const sourcesRoot = path.join(root, "sources");

const REQUIRED = [
  "title",
  "description",
  "type",
  "module",
  "chip",
  "framework",
  "sdkVersion",
  "kind",
  "provenance",
  "sources",
  "reviewStatus",
];

const EXISTING_ROUTES = new Set([
  "/",
  "/getting-started",
  "/agent-access",
  "/contributing",
  "/releases",
  "/deployment",
  "/changelog",
  "/esp32",
  "/esp32/versions",
  "/esp32/examples",
  "/esp32/troubleshooting",
  "/esp32/boards/third-party-esp32-s3",
  "/esp32/guides/coding-style",
  "/esp32/guides/development-workflow",
  "/esp32/official/esp-idf",
  "/esp32/official/esp-iot-solution",
  "/esp32/official/esp-box",
  "/stm32",
  "/stm32/versions",
  "/stm32/guides/getting-started",
]);

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else if (entry.name.endsWith(".md")) out.push(full);
  }
  return out;
}

function routeOf(file) {
  let rel = path.relative(docsRoot, file).replace(/\\/g, "/").replace(/\.md$/, "");
  if (rel === "index") return "/";
  if (rel.endsWith("/index")) rel = rel.slice(0, -"/index".length);
  return `/${rel}`;
}

function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) return null;
  const fields = {};
  for (const line of match[1].split(/\r?\n/)) {
    const m = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line.trim());
    if (m) fields[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return fields;
}

function sourceIds(value) {
  const inner = String(value || "").trim().replace(/^\[|\]$/g, "");
  return inner
    .split(",")
    .map((s) => s.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
}

const files = await walk(docsRoot);
const routes = new Set(files.map(routeOf));
const allRoutes = new Set([...EXISTING_ROUTES, ...routes]);

const sourceFiles = (await readdir(sourcesRoot)).filter((f) => f.endsWith(".json"));
const knownSources = new Set();
for (const file of sourceFiles) {
  const data = JSON.parse(await readFile(path.join(sourcesRoot, file), "utf8"));
  for (const source of data.sources || []) knownSources.add(source.id);
}

const errors = [];
const warnings = [];

for (const file of files) {
  const rel = path.relative(root, file).replace(/\\/g, "/");
  const text = await readFile(file, "utf8");
  const fm = parseFrontmatter(text);
  if (!fm) {
    errors.push(`${rel}: 缺少 frontmatter`);
    continue;
  }
  for (const key of REQUIRED) {
    if (!fm[key]) errors.push(`${rel}: 缺少字段 ${key}`);
  }
  const ids = sourceIds(fm.sources);
  if (!ids.length) errors.push(`${rel}: sources 为空`);
  for (const id of ids) {
    if (!knownSources.has(id)) errors.push(`${rel}: 未知来源 ${id}`);
  }
  if (fm.reviewStatus === "source-checked" && fm.provenance === "generated") {
    errors.push(`${rel}: generated 页面不应标 source-checked`);
  }
  if ((text.match(/localhost/g) || []).length) {
    errors.push(`${rel}: 含 localhost`);
  }
  if (/<[^>]*域名[^>]*>/.test(text)) {
    errors.push(`${rel}: 含未替换的域名占位符`);
  }
  for (const m of text.matchAll(/\]\((\/[^)\s#]+)(?:#[^)]*)?\)/g)) {
    const target = decodeURIComponent(m[1]).replace(/\/$/, "") || "/";
    if (!allRoutes.has(target)) warnings.push(`${rel}: 站内链接可能不存在 ${target}`);
  }
}

if (warnings.length) {
  console.log(`warnings: ${warnings.length}`);
  for (const w of warnings) console.log(`  - ${w}`);
}
if (errors.length) {
  console.error(`errors: ${errors.length}`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exitCode = 1;
} else {
  console.log(`ok: ${files.length} pages, ${knownSources.size} sources, ${routes.size} routes`);
}
