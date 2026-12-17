# 硬件 Agent 分阶段设计与电气回归

2026-12-15 · 本地工作区验收

## 本次变化

硬件设计主流程按功能规划、器件选型、证据提取、详细接线、编译验收、独立复核运行。移除了旧的静态参考电路配置和加载器。型号级硬校验保留独立实现。生成、编译和验收不读取历史测试标签。

- [选型与接线](../src/hardware/designStages.ts)分开调用模型。自主模式的空搜索不计为有效命中。实选符号缺引脚或封装时最多补检两轮。接线阶段只允许引用已选位号，锁定器件、标称值与板框。目录模式在有本地 KiCad 库时同样分阶段执行。无库时保留原有的离线目录草稿路径。后续草稿修复仍能补缺失功能块。
- [器件证据](../src/hardware/partEvidence.ts)按符号和封装去重，从 KiCad 及后台目录读取引脚编号、类型和来源。实选型号缺引脚证据时阻止自动接线。先读取受信任的原厂 PDF，未命中可用已有芯片文档站。搜索仅提交器件名称。文档无法读取时保留引脚表和待核实提示，不把资料 URL 当成已验证的工作条件。
- [原厂 PDF 读取](../src/hardware/datasheet.ts)限制 HTTPS 主机、最大 10 MiB、禁重定向、超时和每次取证最多 6 种 U 位号器件。[文本提取](../deploy/kicad-generator/datasheet.py)核对前三页的型号，扫描最多 48 页，保留页码、主题、短摘录及文件 SHA-256。扫描件、仅列系列名、多封装差异等需要人工核对。仅本进程缓存，最多 128 项、有效期一小时。限制值是本次工程默认值。
- [电路分析](../src/hardware/electricalGraph.ts)沿保险丝、磁珠和电感追踪直流路径。结合电源端点、肖特基方向、输出驱动类型、具体元件规格进行判断。未建模的有源开关不视为导线。已知工作电压优先于网名。未知电压或工作状态保留复核项。名义电压不足以确定容差、纹波和瞬态。
- [独立检查](../deploy/kicad-generator/quality.py)结合导出网表和 PCB 交叉核对。共享时钟别名仅在对应端点与控制器一致且未与相反功能冲突时接受。布局优先使用已核实的供电脚角色，未知符号读取真实库引脚名，复核读取导出网表的 pinfunction。
- [修复工具](../src/hardware/repairTools.ts)允许受限的本机检索、位号取证和网络端点查询。每次补丁交互最多 3 次只读调用，重复调用停止。编译后的引脚补丁只能修改结构化错误及 ERC 错误指向的明确端点。电源回灌涉及供电架构变更，不授予自动改线权限。相同输入和布线策略不重复编译。
- [独立审查](../src/hardware/engineeringReview.ts)在自动设计通过硬性检查后，单独调用一次模型，对照需求、设计、实测几何和校验数据。模型可以提出复核建议，不能改变评分和放行状态。超预算、调用失败和无额外意见分别展示。直接提供 YAML 的本地预览跳过模型复核和联网取证。
- [工程报告](../frontend/src/components/hardware/HardwareQualityReport.vue)展示器件资料、检查依据与复核意见。编译后的质量报告随工程 ZIP 保存。旧预览归档和制造文件下载重新核对新增电气规则。历史工程与数据库本次保持原样。

## 已验证结果

| 样本 | 检查结果 |
|---|---|
| 18 份冻结原板 | 已知 16 处冲突、18 份缺铜、32 处引脚错误全部按位置检出。另有 7 条电池到 USB 受电口的通路 |
| 18 份原始规格重建 | 11 份通过，7 份阻断，全部有地铜。保留原 74 个去耦检查目标，现为 78 个 |
| 5 份 E1 | 再读保存的 PCB、网表和 DRC 数据，均无阻断问题，40 组去耦配对与距离保持一致 |
| 30 个隔离用例 | 修改前漏检 15 个、误拦 5 个。修改后 20 个异常均命中指定规则与端点，10 个正常与等价改名对照均通过 |
| 5 份 E1 接线回放 | 按实际库重建 631 个端点，零换料，全部连接一致。仍有低电量稳压余量警告 |
| 本机模型接口模拟 | 通过 7 次本地固定响应验证规划、真实器件检索、两种选型路径、接线、用量记录和独立复核 |
| 公开 PDF 读取 | 实际提取 MAX98357A 第 15 页、ICS-43434 第 10 页、DW01A 第 4 页引脚资料 |

历史 13 份通过的结果采用了较早的判据。新增阻断的 3503d3d7 和 4fe46f85 均为 AI-toy-esp32s3，ERC、DRC 错误数为零。两份电路的 J1 两个 CC 均有 5.1 kΩ 下拉，且电池正端可沿 D1、L1、F1 接到 USB VBUS。该判定是基于元件方向和网表的静态路径分析，未测量反向电流。应复核电源选择与反向隔离、二极管压降和稳压余量，在 USB 单供、电池单供和双输入切换时分别验证。旧版未覆盖，当前不建议直接投板。其余五份为已在 E1 修复的原始语音板。

换用 E1 后可合并统计为 16/18 通过。此数不能代表新需求的首轮生成准确率。测试不包含线上付费模型、样板或制造工艺验收。项目尚未实现通用动态器件仿真、完整热模型、采购优化和实物试验自动回写。

## 运行与复查

生成器虚拟环境需安装 [requirements.txt](../deploy/kicad-generator/requirements.txt) 中的 pypdf。设置 `KICAD_DATASHEET_FETCH=0` 可关闭原厂 PDF 请求。芯片文档服务由后台配置或 `SMARTPI_DOCS_ENABLED` 控制。公开手册内容只用于辅助判断。

在项目根目录运行。下方最后两个命令要求各自的新输出目录。模型接口脚本使用本机临时回环服务，不依赖生产 API 密钥。

```powershell
$py = 'deploy/kicad-generator/.venv/Scripts/python.exe'
$root = 'out/hardware-regression-20261215'
npm run typecheck
npm test
npm --prefix frontend run build
& $py -m unittest discover -s tests -p 'test_*.py'
& $py scripts/probe_e1_rules.py "$root/repairs/E1" --strict
node --import tsx scripts/replay_hardware_stages.ts
node --import tsx scripts/verify_staged_agent.ts
& $py scripts/hardware_regression.py --samples "$root/samples" --out "$root/audit-rerun"
& $py scripts/hardware_regression.py --samples "$root/samples" --out "$root/rebuild-rerun" --rebuild
```

## 规格依据

- [TDK ICS-43434，表 1 和表 8](https://product.tdk.com/system/files/dam/doc/product/sw_piezo/mic/mems-mic/data_sheet/ds-000069-ics-43434-v1.2.pdf#page=10)用于麦克风电源范围校验。
- [Fortune DW01A，第 5 页](https://www.ic-fortune.com/upload/Download/DW01A-DS-13_EN.pdf#page=5)用于电芯正端至 VCC 串联电阻的推荐范围检查。采用其他厂商的同名器件前应核实采购版本。
- [Microchip MCP73831/2，电流设定范围](https://www.microchip.com/content/dam/mchp/documents/APID/ProductDocuments/DataSheets/MCP73831-Family-Data-Sheet-DS20001984H.pdf#page=1)用于核对 PROG 设定上限。
- [TI USB Type-C 连接检测与电源方向](https://www.ti.com/lit/ds/symlink/tps25751.pdf#page=37)用于复核受电端角色。当前规则仅覆盖固定下拉和已建模的导通路径。
