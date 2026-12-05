# vendor/productjson-ts — 上游来源与更新方式

这个目录是 **`tools/productjson-ts`（产品版本 JSON 生成器 / 校验器）的只读副本**，
用于「软件固件生成分支」：把需求编译成平台可导入的产品版本 JSON，并可继续在平台上
完成导入 → 云端训练 → 固件构建。

| 项 | 值 |
| --- | --- |
| 上游路径 | `G:\ruanjianshipengfei\zngy\php\api\tools\productjson-ts` |
| 版本 | `@aimachip/productjson` 0.1.0（`package.json`） |
| 最近同步 | 2026-12-05（上游 `_build_other()` 默认超时退出 10 → **15 秒**） |
| 复制范围 | `src/*.ts`、`data/*.json`、`examples/spec_ci03t_lamp.json` |
| 未复制 | `tests/`（fixtures 约 2.2MB）、`tools/`、`dist/`、`node_modules/` |

## 为什么是整目录拷贝而不是 npm 依赖

上游是零运行时依赖、用 Node 原生 TS 运行的项目；按包名 import 必须先 `npm run build` 出 `dist/`，
而本仓库用的是 `tsx` 运行（`npx tsx src/server.ts`），可以直接加载 `.ts` 源码。
所以这里保持「`src/` 与 `data/` 平级」的原始目录结构，运行时由
`src/software/productjson/lib.ts` 动态 import `src/index.ts`（找不到时退回 `dist/index.js`）。

- **不要**在 `src/` 里改动这里的文件：它们不在本项目的 `tsc --noEmit` 范围（`tsconfig.json` 只 include `src/**`），
  改动会与上游漂移。
- **不要**把 `data/*.json` 手工瘦身或改名：`data.ts` 按 `src/../data/` 解析路径，四个字典缺一不可。

## 更新步骤

```bash
# 1) 用上游最新源码覆盖（保留 UPSTREAM.md）
robocopy <上游>\src   vendor\productjson-ts\src   /MIR
robocopy <上游>\data  vendor\productjson-ts\data  /MIR
copy <上游>\examples\spec_ci03t_lamp.json vendor\productjson-ts\examples\

# 2) 回归（本仓库）
npm test                                  # 含 tests/productjson-branch.test.ts
node --import tsx --test tests/productjson-branch.test.ts

# 3) 需要的话更新本文件的「最近同步」日期与版本号
```

上游自带的回归（`node tests/golden.ts`，72 项金标准）在上游目录里跑；
拷贝过来的副本只覆盖 `src/` + `data/`，本仓库的回归以 `tests/productjson-branch.test.ts` 为准
（能力字典加载、模组匹配、示例 spec 编译校验、分支选择）。
