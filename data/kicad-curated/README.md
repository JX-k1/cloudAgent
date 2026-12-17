# data/kicad-curated —— 额外器件库（Tier-2）

这个目录是**本地补充库**：放 KiCad 官方库里没有、或需要自建的符号与封装。
选型检索（`search_parts` / `get_part`）会把这里的库和官方库一起索引，**同名库以官方库优先**。

## 放什么

| 内容 | 说明 |
|---|---|
| `*.kicad_sym` | KiCad 符号库（放在本目录根下，不要建子目录） |
| `*.pretty/` | 对应的封装库目录，里面是 `*.kicad_mod` |
| `*.3dshapes/` | 可选，封装引用的 3D 模型（.step/.wrl） |

典型来源：

1. **网络器件库按需导入**：生成过程中模型对 `search_parts` 返回的 `networkResults` 调用
   `import_part(candidateId)`，服务端从 Huaqiu 拉取 KiCad 符号/封装，写成
   `huaqiu_<mpn>.kicad_sym` + `huaqiu_<mpn>.pretty/`（每次生成有下载配额，管理后台可调）；
   同一颗料第二次生成直接命中，不再联网。
2. **LCSC 料号现场转换**：生成过程中模型调用 `fetch_lcsc_part(C12345)`，由 easyeda2kicad
   转换成 `easyeda2kicad.kicad_sym` / `.pretty` / `.3dshapes` 写到这里（每次生成最多 2 次），
   之后 `search_parts` 就能搜到这颗料。
3. **自建/定制件**：反激变压器、带 3C/CQC 认证的安规件、特殊端子等官方库没有的器件。
4. **项目覆盖**：需要固定某颗料的符号/引脚定义时，自建同名 symbol 放在别的库里，
   再通过 `KICAD_EXTRA_LIB_DIRS` 指过来（不要和官方库重名，重名官方优先）。

> 管理后台 → 硬件 → 器件目录顶部的「库数据」面板可以看到这里有哪些库/符号
> （`GET /api/admin/hardware-library`），不用登录服务器翻目录。

> 网络库导入前会核对下载到的符号名/Value 与请求的 MPN 是否是同一颗料（忽略大小写、分隔符
> 和常见订购后缀）。例如请求 `74AHCT1G125DBVTG4` 却返回 `NLVVHC1G125DFT2G` 会直接拒绝，
> 不写入本目录，也不会进入设计。遇到这类错配请改用 KiCad 官方库里的真实符号（例如
> `74xGxx:74AHCT1G125`）。
>
> 已收录的自建件：
> - `ci03t`（`CI-03T` 离线语音模组，22 脚半孔焊盘）→ 见 `docs/ci03t-module.md`
>   `ci03t-preview.png` 是它的焊盘示意图（非 KiCad 依赖文件，可随时重新生成）。
> - `su03t`（`SU-03T` 离线语音模组，18 脚半孔焊盘，15 × 21 mm）→ 见 `docs/su03t-module.md`
>   `su03t-preview.png` 是它的焊盘示意图。
> - `jl17t`（`JL-17T1` 离线语音+大模型模组，36 脚半孔焊盘，19 × 36 mm）→ 见 `docs/jl17t-module.md`
>   `jl17t-preview.png` 是它的焊盘示意图；封装焊盘坐标取自厂家 Altium PcbDoc。
> - `ci73t`（`CI-73T` 离线语音模组，22 脚半孔焊盘，15 × 25 mm）→ 见 `docs/ci73t-module.md`
>   `ci73t-preview.png` 是它的焊盘示意图；注意厂家给的封装图与 CI-03T 是同一个文件（同封装）。
> - `ci95c`（`CI-95C` 离线语音模组，39 × 29 mm 小板，3 个母座 + 3 个 Ø3.5 定位孔）→ 见 `docs/ci95c-module.md`
>   `ci95c-preview.png` 是它的参考焊盘/定位孔示意；**不是半孔焊盘模组**，载板一般只走电源 + UART0。
> - `su23t`（`SU-23T` 超低功耗离线语音模组，18 脚半孔焊盘，15 × 21 mm，与 SU-03T 同封装）→ 见 `docs/su23t-module.md`
>   `su23t-preview.png` 是它的焊盘示意图；3.3V 供电，1 脚 3V3 是**输入**。
> - `su63t`（`SU-63T` 蓝牙双模语音模组，18 脚半孔焊盘，15 × 26 mm，底部 7.5 mm 蓝牙天线区）→ 见 `docs/su63t-module.md`
>   `su63t-preview.png` 是它的焊盘/天线区示意；天线区 3 mm 内禁布金属。
> - `Connector_Pluggable.kicad_sym`（`Pluggable_Terminal_01x02`…`01x09`，2–9 脚可插拔板端针座）
>   → 符号结构取自 KiCad 官方 `Connector_Generic:Conn_01xNN`，Footprint 回填 KiCad 官方
>   `Connector_Phoenix_MC` 里的 Phoenix MCV 1.5 / 3.5 mm 板端针座封装。用于「可插拔接线端子」
>   需求，**不要用螺钉端子 `Screw_Terminal_*` 或 2.54 mm 排针替代**；配套插头不在 PCB BOM 内。

## 目录是怎么被读到的

`src/hardware/kicadLibrary.ts` 的 `findExtraLibraryDirs()` 顺序：

1. 显式参数（脚本里传 `extras`）
2. 环境变量 `KICAD_EXTRA_LIB_DIRS`（多个目录用系统路径分隔符：Windows `;` / Linux `:`）
3. 默认兜底：本目录 `data/kicad-curated`

扫描规则：只读目录根下的 `*.kicad_sym` 与 `*.pretty/`；新增/修改文件后需要重启服务，
或调用 `POST /api/admin/hardware-spec-parts/library/reload` 重新扫描（全库扫描约 6 秒）。

## Docker 部署

`docker-compose.kicad.yml` 把本目录挂成命名卷 `kicad_curated`：

```yaml
volumes:
  - kicad_curated:/app/data/kicad-curated
```

所以容器重建不会丢；在宿主机上只能通过卷访问：

```bash
docker compose exec app ls /app/data/kicad-curated
docker cp $(docker compose ps -q app):/app/data/kicad-curated ./kicad-curated-backup
```

## 注意

- 官方 KiCad 库在镜像内 `/usr/share/kicad/{symbols,footprints}`，**不在**本目录；
- 本目录里没有库时检索照常工作（只用官方库），不会报错；
- 这里只放"库里缺的器件"，不要整库复制官方库（会让索引变慢、且官方优先覆盖同名的）；
- 符号是 Y 向上、封装是 Y 向下（KiCad 两个文件的坐标约定相反）：手绘封装时 1 脚要落在
  **负 X、负 Y**（左上），不能直接把符号坐标抄进 `.kicad_mod`，否则 PCB 上整颗模组会上下颠倒。
  `tests/kicad-library.test.ts` 里有一条守卫测试检查 7 个自建模组的「1 脚在左上、焊盘编号与符号一致」；
- 封装改动后 `tests/kicad-library.test.ts` + 一次小规模编译（`generateKicadPreview`）就能确认没问题；
- 预览图（`*-preview.png`）由 `scripts/gen-module-previews.py` **直接从 `.kicad_mod`/`.kicad_sym`
  画出来**（焊盘坐标、1 脚标记、定位孔、焊盘尺寸/间距/每边引脚范围），所以封装改了要重新跑：
  `python scripts/gen-module-previews.py`（只重画某几个：`MODULE_PREVIEW_ONLY=su03t,ci73t python ...`）；
- **删除后台「器件目录」条目时会连带清理这里的库文件**：只删对应的 symbol 块；
  库里没有别的 symbol 了才删 `.kicad_sym` 以及同名的 `.pretty` / `.3dshapes`；
  官方库器件（库名在 `/usr/share/kicad/symbols` 里）只删目录条目，绝不改动官方库文件。
