# 归档文档（TSX/tscircuit 时代）

这些文档描述的是已停用的 tscircuit TSX 链（元件库、硬件参考库、MVP 方案与
tscircuit MCP 评估），仅作历史留档，**不要按其中的脚本或表结构操作**：

- `hardware-mvp-plan.md`
- `hardware-reference-candidates.md`
- `hardware-reference-esp32.md`
- `hardware-reference-library.md`
- `kicad-tscircuit-mcp-evaluation.md`

当前链路见根目录 [readme.md](../../readme.md) 的「硬件设计（KiCad 链，现行）」：

```text
需求 → design.yaml → Traceforge 编译 KiCad 工程 → kicad-cli ERC/DRC
     → 自动修复（≤3 轮）→ 保存版本（工程 / Gerber / SVG / PNG / 网表）
```

对应的库表只剩 `hardware_projects` / `hardware_designs` / `hardware_artifacts` /
`hardware_generation_jobs` / `hardware_generation_logs` / `hardware_settings`；
旧表（元件库、参考设计/块/用量、消息、DRC、分享）已删除，备份见
`data/legacy-admin-backup-*.json`。
