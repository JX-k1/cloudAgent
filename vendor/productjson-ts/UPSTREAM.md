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

## 本地补丁（与上游的差异，重新同步后要保留）

上游只覆盖 CI-03T。本仓库在此基础上接了 SU-03T / SU-23T / SU-63T / CI-95C1/C2 / CI-73T1/T2 /
JL-17T
（外加 SU-63T 默认小程序与控件绑定），对 vendor 目录只有四处代码改动 + 两个数据文件：

| 位置 | 改了什么 | 为什么 |
| --- | --- | --- |
| `src/data.ts` | 新增 `registerModules()`，`modules()` 在基础字典上合并注册的扩展模组 | 扩展数据放本仓库 `src/software/productjson/modules/productjson-modules.json`，上游 `data/` 被整目录覆盖也不会丢 |
| `src/normalize.ts` | 自学习模板按 `capability.family` 选：qytl 用 `(CWSL_*)` 9 条，yzs 用 `startStudy` 等 6 条 | 平台版本详情页按族读取固定动作名，混用会让页面读不到预期动作 |
| `src/normalize.ts` | 新增 `_build_iot()`：按 `defaults.iot.enable` / `spec.iot.enable` 写 `cmd.iot`（小程序页面、物模型、动作、profile） | SU-63T 默认要开小程序；开关同时决定平台 SDK 的 appType（HB_B_BT 才有蓝牙） |
| `src/normalize.ts` | 新增 JL-17T（`p_system=jl_ac791n`）支持：`_build_comm()` 输出 wifi/ble/links/trans_rules/topics 全量 `comm_config`（设备名取能力字典 `defaults.comm`）；`cmd` 补 `cmdOnlineDisable`/`cmdPlayingDo`/`iot`（关闭态：空页面 + 空控件，不能是 `[]`/`null`）/`agent`/`mcp`/`lvgl`/`lte`/`ota`（后四项默认关闭）；`mode` 不强制 1；`_build_iot()` 补机型 id（能力字典 `defaults.iot.profileId`，机型 ID `JL_17T`）与 `ble/wifi/ai=enable` | 平台 JL 版本页（`CmdJlAc791n.vue`/`CommJlAc791n.vue`）硬读这些字段，缺了页面打不开；MCP/智能体/翻译/屏/4G 平台能力默认关闭；JL 走云知声 appType 表（`HB_US726_*`），mode 1/2 都合法，不能套蜂鸟B/LPro 的强制 1 |
| `src/iotBinding.ts`（新增） | 把模板控件按语义绑到已生成的行为/变量：`do_items[].doAction` + `iot_act_items` 的 `oprMode=2/4` 条目 | 模板只摆控件不绑行为，不补绑定则小程序按钮点了不动 |
| `data/iot_templates.json`（新增） | 平台「小程序 · 产品模板」14 个品类的控件/物模型/动作快照 | 生成器运行在 Node 里不能 import 平台前端 Vue 源码；由 `scripts/productjson-iot-templates.ts` 抽取 |
| 扩展字典（不在本目录） | `src/software/productjson/modules/productjson-modules.json` | 由 `scripts/productjson-modules.ts` 从平台前端/接口抽取 |

同步上游后跑一遍：`npx tsx scripts/productjson-modules.ts` 与
`npx tsx scripts/productjson-iot-templates.ts`（都需 `PLATFORM_FRONT_DIR`），
再 `node --import tsx --test tests/productjson-branch.test.ts`。

注意：`robocopy /MIR` 会把 `data/iot_templates.json` 删掉（上游没有这个文件），
重新同步后必须再跑一次 `productjson-iot-templates.ts`，否则 SU-63T 的小程序控件会静默缺失
（`_build_iot()` 找不到模板时返回 null，等价于关闭小程序）。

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
