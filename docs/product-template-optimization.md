# 产品模板优化（P1 / P2 核心）

## 已实现

### 模板结构化

`product_templates` 新增：

```text
category, scope, product_family, preferred_reference_id,
capabilities_json, constraints_json, brief_json, hardware_spec_json,
deliverables_json, questions_json, difficulty, estimated_minutes,
version, status, usage_count, product_count, success_count
```

模板不再只是 Prompt + 芯片，而是包含：

- 产品范围：software / hardware / both
- 产品族：sensor_node / motor_driver / ai_toy 等
- 首选硬件参考设计
- 能力标签
- 结构化简报/硬件 spec 默认值
- 交付物
- 引导问题
- 难度、预计时间、版本、发布状态

### 产品模板快照

`products` 新增：

```text
template_id, template_version, template_snapshot_json, product_family
```

创建产品时把模板内容固化为快照；以后修改模板不会影响已有产品。

### 模板驱动创建

首页模板卡片会显示：

- 产品范围
- 难度
- 交付物数量

点击模板创建产品时：

- 产品记录 `template_id` / `template_version`
- 保存完整 `template_snapshot_json`
- 写入 `product_family`
- 模板使用次数 +1、创建产品数 +1

### 首选参考设计

模板可以绑定 `preferred_reference_id`。

创建产品后，硬件生成/修复会读取产品模板快照：

- 优先使用模板绑定的参考设计；
- 参考设计必须仍是启用且已审核状态；
- 如果参考不可用，回退到 P1.5 的结构化检索。

## 后台

路径：**平台配置 → 产品模板**

新增配置：

- 分类、范围、产品族
- 首选参考
- 能力标签
- 约束 JSON
- 简报默认值 JSON
- 硬件 spec JSON
- 交付物 JSON
- 引导问题 JSON
- 难度、预计时间
- 版本、发布状态

列表显示范围、难度、发布状态、创建产品数。

## P3 已实现

### 模板详情与分类

- 首页点击模板打开详情浮层，展示范围、难度、产品族、能力、交付物、模板需求。
- 支持「填入需求」和「用此模板创建」。
- 支持按分类筛选模板。

### 从现有产品生成模板

后台「产品模板」页新增「从产品导入」：

- 输入产品 ID；
- 后端读取产品 briefing、模板快照、产品族、首选参考、交付物；
- 生成未发布的模板草稿；
- 管理员修改后发布。

### 模板测试运行

后台模板操作新增「测试」：

- 不创建产品，不调用模型；
- 返回模板快照、产品预览、警告；
- 检查产品族、首选参考、交付物是否缺失。

### 版本历史

新增 `product_template_versions` 表。

- 创建/保存模板时记录版本快照；
- 后台「版本」查看历史；
- 已有产品仍使用创建时的模板快照。

### 模板成功统计

- 产品首次保存 DRC 通过的硬件设计时，模板 `success_count` +1；
- 同一产品只累计一次；
- 后台显示模板创建产品数。

### 结构化默认值注入

首页使用模板时，生成的起始需求会拼接：

- 模板 Prompt；
- `brief_json` 结构化默认要求；
- `deliverables_json` 期望交付物。

### Scope 生效

- 模板 `scope=software`：产品导航隐藏硬件设计、本地 KiCad；
- `scope=hardware`：隐藏软件固件；
- 已有产品没有模板快照时保持全部工作区。

> 当前 scope 是前端工作区隐藏，不是后端路由强制拦截。

## P4 已实现

### Scope 持久化与强制

新增 `products.product_scope`：

- 创建产品时从模板范围写入；
- 旧产品默认 `both`；
- 后端硬件项目创建、生成、修复都会拒绝 `software` 范围产品；
- 前端直链进入硬件/本地 KiCad 会跳回产品页；
- `hardware` 范围产品直链进入软件固件会跳回产品页。

### 模板效果看板

后台产品模板页新增：

- 模板总数；
- 创建产品数；
- 成功产品数；
- 成功率；
- 推荐模板。

产品首次保存 DRC 通过的硬件设计时，模板 `success_count` +1（同一产品只累计一次）。

### 从产品导入补充硬件 spec

「从产品导入」现在会：

- 优先使用产品模板快照里的硬件 spec；
- 没有快照时读取该产品最新硬件设计版本的 `spec_json`；
- 生成模板草稿，管理员审核后发布。

## P5 已实现

### BOM 与参考块提取

模板新增：

```text
bom_json
reference_block_ids_json
```

「从产品导入」会：

- 读取最新硬件设计 `circuit_json`；
- 转成 BOM 行；
- 读取首选参考/产品族对应的参考块 ID；
- 写入模板；
- 后台列表显示 BOM 行数与参考块数。

### 模板事件与来源统计

新增 `product_template_events`：

```text
template_id, product_id, source, created_at
```

记录来源：

- `product`：模板创建产品
- `hardware`：DRC 通过
- `export`：导出制造文件
- `kicad`：发送到 KiCad

模板新增 `success_by_source_json`，后台显示：

- 创建
- DRC 通过
- 导出
- 发送 KiCad

### 趋势

后台版本弹窗增加近 14 天事件趋势。

接口：`GET /api/product-templates/:id/trend`

### 推荐

首页根据模板的：

1. 成功产品数；
2. 创建产品数；

计算推荐模板并显示「推荐」标记。

### 事件清理

删除模板时，版本和事件通过外键级联删除；迁移会先清理历史孤儿记录。

## P6 已实现

### 软件任务成功来源

任务完成时（WS `updateTaskStatus(..., "completed")`）：

- 查找任务所属对话；
- 定位产品与模板；
- 写入 `source=software` 事件；
- 后台来源统计增加「软件完成」。

### 当前完整来源

```text
product / hardware / software / export / kicad
```

## P8 已实现：本地 KiCad 参考工程模式

模板和产品新增：

```text
reference_mode: tsx | kicad_project
```

- `tsx`：原参考库 + TSX 生成
- `kicad_project`：产品走本地 KiCad 工程修改，不生成 TSX

行为：

- 模板创建产品时写入 `reference_mode`
- `kicad_project` 产品会隐藏「硬件设计」入口
- 直接访问硬件设计会跳转到「本地 KiCad 工程」
- 后端创建硬件项目、生成、修复都会被拒绝并提示走本地工程
- 本地工程页显示参考工程模式提示

示例工程只读分析：`docs/jl-17t-readonly-analysis.md`

## 后续（P9）

- 本地参考工程与产品模板绑定
- 修改计划关联产品/模板
- ERC/DRC 基线快照
- 参考工程版本记录
- 软件任务创建侧 scope 强制


- 更细的个性化推荐；
- BOM 自动生成参考块；
- 图形化趋势图；
- 软件任务创建侧的 scope 强制。
