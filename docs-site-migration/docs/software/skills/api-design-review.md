---
title: "API 设计与评审"
description: "设计清晰、稳定、可测试的 HTTP API：资源、错误码、认证、分页、幂等与限流。"
type: knowledge
module: software
chip: none
framework: n/a
sdkVersion: n/a
kind: guide
provenance: curated
sources: [cloud-agent-software-knowledge]
reviewStatus: source-checked
---

## 适用场景

- 新增或修改对外/对内 HTTP API。
- 需要评审接口是否稳定、可测试、可演进。

## 步骤

1. **列出资源和核心操作**：用名词表示资源，用 HTTP 方法表示动作。
2. **确定请求/响应结构与错误码**：成功、参数错误、未登录、无权限、不存在、冲突、限流、服务端错误。
3. **补充认证、权限、分页和幂等**：列表必须分页；写操作考虑幂等键。
4. **定义超时、重试和限流策略**：对外接口尤其要防重放。
5. **输出接口文档与示例**：每个接口给请求、响应、错误码和 curl 示例。
6. **评审兼容性**：新增字段是否可选；删除/改名字段是否破坏旧客户端。

## 统一错误结构

```json
{
  "error": {
    "code": "RESOURCE_NOT_FOUND",
    "message": "项目不存在",
    "requestId": "req_123"
  }
}
```

## 检查清单

- [ ] 每个接口有明确输入输出。
- [ ] 错误响应结构统一，错误码可枚举。
- [ ] 权限边界清晰，资源级校验。
- [ ] 列表接口有分页、排序和过滤上限。
- [ ] 关键写操作考虑幂等。
- [ ] 有超时、重试、限流说明。
- [ ] 有请求 ID，便于排障。
- [ ] 文档与实现同步。

## 常见失败

- 用动词命名资源（`/getUser`、`/doUpdate`），后续无法扩展。
- 所有错误都返回 200 + `success:false`，网关和客户端无法区分。
- 列表不分页，数据量上来后超时。
- 修改字段类型不兼容旧客户端，没有版本策略。

## 相关页面

- [认证、权限与安全基线](/software/knowledge/auth-security)
- [第三方集成](/software/knowledge/third-party-integration)
- [代码评审清单](/software/skills/code-review)
