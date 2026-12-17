# 用户自选模型（对话 / 硬件设计）

## 功能

管理员在 **管理后台 → 平台配置 → 模型配置** 里维护可用模型和每个场景的默认模型；
普通用户可以在页面上切换自己实际使用的模型：

```text
对话页输入框底部操作栏： ＋ 对话模型 | 硬件设计模型  ↑
硬件设计 → 需求输入：硬件设计模型
```

- 只显示后台已启用的模型（缺少 API Key 的模型会在请求时返回明确提示）
- 选择按用户保存在服务端，换设备、刷新、重新登录都保持一致
- 下拉只列真实模型，不再提供「跟随默认」选项：没有个人选择时直接显示场景默认模型（带「· 默认」标记），
  选中它不会写入个人偏好；要清除个人选择、重新跟随管理员默认，调用 `PUT /api/model-preferences` 传 `modelConfigId: null`
- 用户选择的模型被停用/删除时自动回退场景默认模型，不需要手工清理
- 每次硬件生成任务会把当时使用的模型写入 `hardware_generation_jobs.model_name`；
  排队期间沿用，任务日志会记录「原模型已不可用，改用 xxx」的回退

## 后端

### 数据表

`user_model_preferences`（按用户 + 场景一行，服务首次使用模型配置时自动创建）：

| 字段 | 说明 |
| --- | --- |
| `user_id` | 用户 ID |
| `scope` | `chat` / `hardware` / `eda` |
| `model_config_id` | 用户选择的模型配置 ID |
| `updated_at` | 更新时间 |

`hardware_generation_jobs` 新增 `model_name VARCHAR(100) NULL`（迁移里自动加列）。

### 接口

```text
GET /api/model-preferences
```

```json
{
  "scopes": [
    {
      "scope": "chat",
      "label": "对话",
      "models": [
        { "id": 1, "displayName": "DeepSeek Pro", "modelName": "deepseek-v4-pro", "isDefault": false }
      ],
      "selectedModelConfigId": 1,
      "defaultModelConfigId": 2,
      "defaultModelName": "deepseek-flash",
      "defaultModelLabel": "DeepSeek Flash"
    }
  ]
}
```

```text
PUT /api/model-preferences
{ "scope": "chat", "modelConfigId": 1 }   # 切换模型
{ "scope": "chat", "modelConfigId": null } # 恢复跟随默认
```

- `modelConfigId` 不存在/未启用 → 400
- `scope` 不是 chat/hardware/eda → 400

### 生效范围

| 场景 | 生效位置 |
| --- | --- |
| `chat` | 对话回复 `streamChat`、需求简报、任务分类、硬件修改意图识别 |
| `hardware` | `POST /api/hardware/chat/start`、`POST /api/hardware/projects/:id/jobs`、对话里的硬件修改、任务 worker 里的选型/规划/生成/修复 |
| `eda` | 本地 KiCad 工程问答的默认模型；工程页仍可按工程覆盖并记忆（见 `docs/eda-model-selector.md`） |

硬件任务接口也接受显式 `modelConfigId`（前端工作台在切换后立即生成时使用）；
不传时用用户偏好，仍未选择则回退管理员默认。

## 前端

- `frontend/src/api/models.ts`：`getModelPreferences()` / `setModelPreference()`
- `frontend/src/stores/models.ts`：`useModelStore`（加载、切换、按场景取当前模型）
- `frontend/src/components/ModelSwitcher.vue`：通用下拉（对话页、硬件面板共用；下拉项只显示模型名称，不显示 `model_name` 标识）
- `frontend/src/views/ChatView.vue`：输入框底部操作栏里的两个下拉（与上传、发送同一行）
- `frontend/src/components/hardware/HardwareKicadPanel.vue`：需求输入区模型下拉；
  生成任务带上 `modelConfigId`

退出登录会清空前端缓存，避免同一浏览器换账号后沿用上一个人的选择。

## 验证

```bash
npm run typecheck
npm --prefix frontend run typecheck
npm test
```

接口/落库冒烟（会创建临时用户、项目与任务，结束后自动清理）：

```bash
node probe/model-pref-smoke.mjs
```

验证点：

- `GET /api/model-preferences` 返回 chat/hardware/eda 三个场景与默认模型
- `PUT` 切换后重新 `GET` 与 `user_model_preferences` 落库一致
- 不存在的模型返回 400
- 硬件任务 `modelConfigId` 非法返回 400；合法时 `hardware_generation_jobs.model_name` 正确落库
