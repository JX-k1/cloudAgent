# 本地 KiCad 工程模型选择器

## 功能

本地 KiCad 工程问答支持按工程选择模型：

```text
设备 → 工程 → AI 修改 → 模型下拉
```

- 仅显示后台已启用且配置了 API Key 的模型
- 默认选中后台设置的默认模型；若用户在模型偏好里选了「工程问答」模型，则以该模型为默认（见 [user-model-switcher.md](user-model-switcher.md)）
- 选择结果按工程保存在浏览器 localStorage：
  `eda-model:<projectId>`
- 切换模型只影响当前工程后续问答，不影响其他工程
- 模型被禁用/删除时，自动回退到默认模型

## 后端

### `GET /api/eda/models`

返回：

```json
{
  "models": [
    {
      "id": 2,
      "displayName": "DeepSeek Flash",
      "modelName": "deepseek-flash",
      "isDefault": true
    }
  ],
  "defaultModelId": 2
}
```

### `POST /api/eda/projects/:id/chat`

新增可选字段：

```json
{
  "message": "把 U1 周围去耦改成 100nF",
  "modelConfigId": 1
}
```

- 不传：使用默认模型
- 传了不存在/已禁用的 ID：返回 400

## 前端

- `frontend/src/api/eda.ts`
  - `getEdaModelOptions()`
  - `streamProjectChat(..., { modelConfigId })`
- `frontend/src/views/eda/DeviceProjectsView.vue`
  - 模型下拉
  - 按工程记忆
  - 加载中/对话中禁用

## 验证

```bash
npm run typecheck
npm --prefix frontend run typecheck
npm --prefix frontend run build
npm test
```

接口验证：

```text
GET /api/eda/models → 200，返回已启用模型
POST chat + 不存在的 modelConfigId → 400
```

## 管理后台：工具与插件

管理后台 → 工程问答 → 「工具与插件」标签页展示：

- 16 个模型工具
- 只读/写入权限
- 工程/原理图/PCB/供应商通道
- 依赖插件：KiCad IPC API Server、kipy、kicad-cli、JxAgent Connector、华秋器件搜索
- 每个插件的必需性、用途和配置要求

接口：

```text
GET /api/admin/eda-tools
```

数据源：`src/eda/catalog.ts`

