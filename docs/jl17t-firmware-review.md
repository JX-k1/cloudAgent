# JL-17T 对话生成固件评审

本文依据本地 newhome、php/api 和 cloudAgent 及下文列出的三个配套项目源码。路径相对各自仓库，PHP 控制器和模型分别在 application/home/controller 和 application/home/model。前四节保留改造前的分析。后续已在正式平台完成四版远程构建，构建结果见第五节。最新的智能体配置流程见第六节。

## 一、从配置到烧录包

| 阶段 | 调用和数据 | 对接时要注意的条件 |
| --- | --- | --- |
| 选择模组 | newhome 的 src/view/product/CreateProduct.vue:256 按 jl_ac791n 进入 sdkwhole/JlAc791n.vue。cloudAgent 模组表记录 module_id 52、JL-AC7911、中文、8192 KiB | 商品别名、芯片、平台系统名、小程序机型 ID 分开管理。模组库中的 25 条引脚配置不等于封装总脚数 |
| 编辑版本 | JlAc791n.vue:525–600 保存 LVGL 页面状态，将 signal、pin_config、wakeup、cmd、comm_config、action_config、var_config、audio_config、ext_config、pin_config_ext 等分别序列化提交 /sdk/upSdkConfig。页面另有 checkConfig、checkCode 和 UART 帧检查 | 发布先 save，再跳 SdkVersionList 触发生成。继承用 new 和源 id。SdkH.php:24 转 ProductSdk.php:98–118，在新行写 base_id 并生成日期序号 |
| 导入路径 | cloudAgent 的 vendor/productjson-ts/src/live.ts:330 用 UTF-8 JSON → gzip → Base64，表单字段 cfg 发 /product/importProduct。ProductH.php:175 起解包并新增产品及其版本 | 这条路径跳过 Vue 页面逻辑。要独立验证默认块、字段类型、控件引用、导入后再次编辑是否可用 |
| 请求语音 SDK | /sdk/generateSdk 传 SDK 版本 id。SdkH.php:127 分派到 SdkYzs.php:48。先判继承，需训练时转换命令和动作，做同产品并发及队列检查，再调用 Yzs::createAppKey 和 createSdk | mode 1 使用 HB_US726_lib500k_ssp，mode 2 使用 nothresh 变体，见 SdkYzs.php:562。队列拥堵可能消耗特权点，提交结果未知时先查状态 |
| 等待 SDK | Tool.php:43–100 调用 detectSdk，BUILDING 继续等待，SUCCESS 写 download_url 和状态 2。提交后处理中为 4 | 该成功分支还要求 module.is_firmware == 1 且 plan_id == 1 才自动建固件记录。upFirmware2 后用超时 1 秒的 HTTP 请求触发 generateFirmware。请求超时本身无法说明编译是否启动 |
| 生成固件 | FirmwareH.php:612 起按固件 ID 加文件锁，准备独立目录。:955 复制 jx_jl_ac791n_dev 并解压 jl_ac791n_sdk.tar.gz。:712、:1022 写 tools/scripts/model.json 和包内产品配置。:1053 进入 JL 目录执行 build.sh | 产品导入 JSON 和编译输入 model.json 是两个阶段的数据。诊断时按版本留存脱敏快照并做字段对比 |
| 编译及打包 | php/api/public/jx_dev/jx_jl_ac791n_dev/build.sh 调用 gen_code_jx.py、do_build.sh、gen_ota_jx.py。do_build.sh 在 apps/wifi_story_machine/board/wl82 执行 make，复制 jl_isd.fw 和 jl_isd.ufw 为 jx_jl_ac791n.fw 和 .ufw | gen_ota_jx.py:164 仅在 cmd.ota.enable 开启时封装专用 OTA，含 AU/UI 分区信息和升级数据。FirmwareH.php:1172 合入 uart 和文档，生成 jx_firm.tar.gz |
| 返回结果 | FirmwareH.php:1222 起检查主文件存在、大小大于 100 KiB 且小于 getFileMaxSize 返回值，成功写 firmware_status=2 和 firm_url，失败分支写 3 | JL 基准上限 8 MiB。主文件大小通过不能证明压缩包完整、OTA 可升级或设备行为正确 |

### 平台已有的复用条件

SdkYzs.php:147–299 要求 base_id 指向成功版本，比较 mode、signal、wakeup、acoustic_mode、custom_voice、other_config、study_config、help_config、命令灵敏度、免唤醒词、命令词、回复和播放内容等。JL 对单纯 pin_config 变化和部分 IoT 开关变化有豁免。命中时继承下载地址并置 SDK 成功，符合条件时直接走固件生成。部分字段直接比较序列化字符串，无意义的顺序、类型或默认值变化也可能影响判断。由平台做最终决策，客户端仅预测。

## 二、cloudAgent 的能力边界

1. src/server/services/productJsonFlow.ts:154 将需求、需求摘要、音色、会话和任务交给 service.ts。spec.ts:87、:286、:390 生成受能力字典约束的 spec，归一化型号、语言、模式、唤醒词，优化组合播报，编译失败时携带错误重试。compile.ts:239 负责生成平台文档，service.ts 保存中间产物并生成说明书。这样的分层便于重放失败案例，也能离线生成配置。
2. src/software/productjson/lib.ts:369 过滤显示、麦克风、USB 等专用功能，减少把专用脚当普通控制口的概率。voiceBudget.ts 提供提前估算。两者均不能替代实际板级接线和链接后的分区检查。
3. live.ts:106 起校验、登录、导入、提交、按 SDK ID 等待训练，再按产品查询固件。成功时返回 URL。service.ts:289 起向上返回产品和 SDK ID，但没有完整传递 firmwareId。失败路径保留配置文件，缺少分阶段恢复所需的远端标识。在线构建关闭时可仅交付配置，界面要明确区分。

### 风险按影响排序

| 优先级 | 证据及后果 | 推荐改造与验收 |
| --- | --- | --- |
| P0 需求被替换 | spec.ts:186–190 要求用 GPIO、UART 或播报近似 MCP、智能体、翻译、LVGL、LTE 等。配置合法也可能漏掉用户最重要的功能 | 为每条需求生成状态、实现路径和验证步骤。核心功能缺失时停在草案，保留已实现部分。仅在用户认可外部控制器方案且协议明确后启用 UART。测试“离线开灯并联网问答”，必须标出问答缺口 |
| 模组与设备标识 | 模组名、WiFi 和 BLE 默认名为 JL-17T。小程序页面及物模型 ID 为 JL_17T | 内置智能体默认关闭。开通小程序不自动开启智能体 |
| P0 错取固件 | live.ts:81–104 取同产品首条。SdkFirmware.php:9–30 已支持 sdk_id。每次新建产品时风险较低，继承版本后旧成功记录可能先于新记录出现 | 同传 p_id、sdk_id，客户端二次校验，首次确认后绑定 firmwareId。同 SDK 多次重建须记录提交前已有 ID 或使用平台回传的任务 ID。只出现旧记录时继续等待，不能交付旧包 |
| P0 构建结果可信度 | live.ts 以成功状态和非空链接交付。FirmwareH.php:517 附近自学习分支使用赋值表达式，可能让 JL 误扣 128 KiB。打包阶段还需独立检查退出码 | 修复判断并覆盖 JL 与 yzs1 开关组合。检查编译、打包退出码，解包核对主文件、升级文件、条件 OTA 和配置版本，计算 SHA-256。区分平台成功、包已验证、真机通过 |
| P1 重复提交及恢复 | 每次在线导入会新增产品。远端任务可在本地超时后继续运行。SDK 成功后也可能没有固件记录 | 导入、提交、首次发现固件时立即持久化 ID。超时先按阶段查询。平台提供幂等请求键及任务查询，解决响应丢失。将短超时 HTTP 触发改为持久队列加补偿扫描，保留固件锁 |
| P1 多轮回归 | 重新生成全量 spec 可能改变无关接线、音色、模式和自定义字段。normalizeSpec 还会修剪唤醒词、替换不支持的语言 | 保存已确认 spec 和完整平台文档，模型仅输出有类型的修改操作。展示归一化差异，对无法满足的语言显式提示。继承时保留未识别字段并校验引用。测试只改一根线时其他行为和字段不变 |

## 三、建议实施顺序

**第一批先保证不会交付错误版本。** 在 live.ts 和 service.ts 贯穿三个 ID，补假平台测试，覆盖两个 SDK 返回乱序、同一 SDK 再构建、旧成功新失败、SDK 成功但无固件、链接返回错误页。为 spec.ts 增加需求覆盖检查，检查对象是最终配置中的触发器、动作和资源，不能只相信模型自评。同步做历史设备兼容回归。

**第二批做版本继承和恢复。** 以用户、项目、目标板和平台账户隔离版本记录。保存 parentSdkId、productId、sdkId、firmwareId、规范化配置摘要、生成器版本、构建环境版本、阶段、最后查询时间、错误分类和包摘要。排除日期等纯展示字段时要保留会写入设备的版本信息。首次导入，后续使用 /sdk/upSdkConfig 的 new 分支，源 id 指向用户选定的成功版本。并发修改时校验父版本，避免覆盖。认证失败、队列拥堵、训练失败、构建缺失、包损坏分别处理。只在确认远端没有接收任务后重新提交。

**第三批扩展 JL 专属能力。** 从真实产品导出抽取最小样本，逐个打通联网、智能体与 MCP、显示和 OTA。每项都需要配置生成、页面回读、平台依赖、编译和设备用例。优先复用平台既有组件和代码生成器。对话侧只暴露已完成验证的参数，硬件侧共享引脚占用表，区分封装脚号、芯片端口和固件功能。

### 用同一台语音灯验收三轮对话

| 用户操作 | 预期变化 | 必须检查 |
| --- | --- | --- |
| 新建中文离线语音灯，指定已接线输出口、有效电平和上电默认关 | 导入新产品，生成语音 SDK 和固件 | 断网唤醒、开关、复位、上电电平、联网开关 |
| 只把输出改到另一可用口 | 同产品新 SDK 版本，预计可复用语音资源，重新编译 | 新口正确、旧口释放、命令和播报不变、固件 ID 对应新版本 |
| 把唤醒词改成另一组 | 再继承，预计重新训练 | 新词生效，旧词按配置失效，第二轮接线保持。中途断开后能恢复同一任务 |

上线指标按首次生成和迭代分开统计。关注版本错配数、核心需求静默遗漏数、重复导入率、可复用任务实际复用率、各阶段 P50/P95 耗时、恢复成功率、包验证通过率和真机用例通过率。错配和静默遗漏作为发布阻断项，其余先采集基线。

本地验证命令为 `node --import tsx --test tests/productjson-branch.test.ts tests/productjson-voice-budget.test.ts`。本次 70 项通过，涵盖多个模组，无法据此证明云端或真机通过。


## 四、跨项目设备身份与联调

- 固件模组只识别 JL-17T。硬件库的 JL-17T1 封装仍独立存在。内置智能体仅在本次需求明确要求时启用，未要求时清空工具并关闭。
- FirmwareH.php 的 upIotConfig 将产品 ID 用作 productKey，把物模型与控制配置发送至商城 admin/product/add。yoshop-master 的 app/admin/controller/Product.php 校验产品参数。联调时分别记录产品、版本、设备三个维度，不能把机型 ID 用作实例主键。
- yoshop2.0-uniapp-master 的 pagesA/wifi/bleWifiConfig.vue:1146 读取 deviceIdentification，缺失时取 header.udid。pagesA/device/detail.vue:4624 按 jl_ac791n 或 JL_17T 前缀识别 OTA。保留 jl17t-ota-progress-report 消息名。旧 JX 设备需验证 pSystem 存在时的识别及缺失时的回退行为。
- yoshop-master 的 app/api/controller/Device.php:47 在 bleAdd 保存完整 device_key。app/api/controller/mcp/Index.php 分开记录授权设备和被授权设备。切勿批量替换实例键。
- node_ws_station 的 utils/ws/cozeServer.ts:194 将设备 ID 作为 clientName，:448 以该键登记连接。验证同型号两台设备并发连接、断线重连和 MCP 定向控制，确保小程序绑定键与在线会话一致。
- 本次合并运行 productjson-branch、productjson-voice-budget、hardware-domain 共 113 项测试通过。PHP 身份函数、PHP 语法、Vue 模板和脚本解析、Python 语法检查通过。未执行数据库、真实配网、对话或 OTA 联调。

## 五、2026-12-19 分阶段实施和线上记录

测试账号下新建了独立的产品 410628。四版均使用中文命令“打开台灯”和“关闭台灯”，分别输出高、低电平。GPIO 名称是芯片端口。应用到具体板子前要核对接线和有效电平。没有执行烧录、OTA 推送、MCP 工具注册或真实设备控制。

| 版本 | 版本号 | SDK ID | 固件 ID | 改动 | 语音 SDK |
| --- | --- | --- | --- | --- | --- |
| V1 | 20261219001 | 1560126 | 696151 | PA10，唤醒词“你好小美”，开启小程序 | 新训练 |
| V2 | 20261219002 | 1560133 | 696152 | 只改为 PA09 | 复用 V1 |
| V3 | 20261219003 | 1560139 | 696158 | PA09，唤醒词“你好小智”，开启内置智能体和 GPIO 工具 | 新训练 |
| V4 | 20261219004 | 1560168 | 696169 | 继承 V3，加入 ST7789 字幕模板及 16 MB OTA 配置 | 复用 V3 |

云端验证使用结构化测试 spec、当前 TypeScript 编译器和 SmartPi HTTP 接口。SDK 复用依据各版本返回的 SDK 下载地址相同及平台状态判断。V2 提交等待超时后按版本查询确认成功，避免了重复训练。测试没有走浏览器里的完整大模型对话流程。线上平台执行的是其已部署版本，本地 PHP、Vue 与 Python 修改未部署。

### 当前交付范围

1. 云端按产品和 SDK 双重过滤，首次匹配后锁定 firmwareId。固件包按目标版本和 SDK ID 选择配置，核对 GPIO、联网和 OTA 选项。所有下载包都已计算 SHA-256。检查文件和配置无法证明二进制运行行为。
2. 同一账号、用户和会话使用成功版本继承。精确的单项指令如“只把PA10改成PA09，其他不变”和“唤醒词改为你好小智”可直接修改原 spec。复杂需求仍走模型，检查旧动作是否丢失。暂未实现任意多字段修改的等价性证明。
3. 任务状态保存在产物目录 .revisions 下。相同软件需求和音色选项重试可恢复远端 ID。导入响应丢失时按版本描述的 CA 标记查找，无法唯一定位时停止。只支持同一持久化文件系统，未部署跨节点任务队列或后台自动补偿。迁移时保留产物目录。版本描述含追踪标记。
4. 内置智能体配置支持无参数 GPIO 动作。明确要求“发布 MCP”时，生成开关或枚举控件中已绑定动作的控制工具。此次只做了 MCP 离线测试。云端智能体账号授权、真实对话和工具调用需设备联调。
5. ST7789 模板对应 2 英寸 320×240 四线 SPI 字幕屏。接线为 SDA PC10、SCL PC09、CS PC08、DC PC07。没有配置背光或复位脚。自定义表情和动画不在该模板范围。主固件 8 MiB 限制与 16 MB Flash 分区是不同约束。V4 为指定测试配置，不代表用户实际板子具有该容量。

### 固件使用与验收

每个目录的 manifest.json 包含平台包摘要、文件大小及各文件 SHA-256。FW、UFW 和专用 OTA 应使用与设备对应的烧录或升级工具。OTA 载荷来自 update-ota.ufw，不等同于单独提供的 UFW。V4 要求 AU 起始 0x009FE000、长度 0x00180000，UI 起始 0x00B7E000、长度 0x00280000。容量、分区或接线不匹配时请勿烧录。

实机验证按 V1 断网识别高低电平、V2 测量 PA09 并确认 PA10 不再动作、V3 验证新唤醒词和设备授权对话、V4 检查字幕与升级进度的顺序进行。还需两台设备验证小程序绑定、MCP 定向控制和重连隔离。

### 部署与回归

- cloudAgent 安装锁文件依赖，保留持久化软件产物目录。运行 tsc --noEmit 以及 node --import tsx --test tests/jl17t-revision.test.ts tests/productjson*.test.ts tests/hardware-domain.test.ts。
- SmartPi 前后端以维护者修正的版本为准。历史产品及已生成的四版测试包未修改。
- 小程序、商城和 node_ws_station 本轮仅核查现有协议。未更改原设备认证、MCP 授权和 OTA 消息标识。


## 六、JL-17T 云端智能体和固件内置智能体

仅要求联网聊天或大模型对话时，cloudAgent 保留小程序 WiFi 和 AI 能力并提供扫码说明。只有明确指定开启内置智能体时才设置 cmd.agent.agentserver 为 enable。MCP 工具发布也需单独指定。服务商偏好用于生成说明，不写入产品 JSON。历史 V3、V4 的内置开关无法证明已完成云端绑定。

| 选择 | SmartPi 配置步骤 |
| --- | --- |
| [百度](https://help.aimachip.com/docs/agent/agent-1hi944j238k33) | 系统预置模式填写名称、发音人和提示词，保存后显示二维码 |
| [京东 JoyInside](https://help.aimachip.com/docs/agent/agent-1hnur4nb5jt58) | 使用用户自己的企业、产品及凭据，在 SmartPi 配置页录入。要使用 MCP 时选 Lite 版 |
| [体验版](https://help.aimachip.com/docs/agent/tiyan) | 按维护者说明使用京东体验账号，用户无需提供密钥。JL-17T 入口调用 baiduExperienceQrcode，实际查询 is_experience=2，不能单凭函数名判定供应商 |

[扫码绑定](https://help.aimachip.com/docs/agent/agent-bind)在设备配网后完成。小程序 pagesA/agent/index.vue 调用 DeviceApi.bindAgent，将目标设备 ID 和扫码内容交给商城 app/api/model/Device.php。商城检查二维码时效和智能体记录，新增或更新设备关系。node_ws_station 的 utils/ws/cozeServer.ts 在连接时按智能体类型选择服务。单纯切换云端角色通常只需重新绑定。云端账号、二维码和绑定结果均不应写入固件或交付说明。

验收时先确保内置开关关闭，在同一台设备上分别扫码绑定两个云端角色并测试语音回复。还需确认过期码被拒、解绑后原会话失效，以及另一台设备的绑定未被改变。后续的创建和取码结果见第七节。


## 七、配置智能体与绑定码交付

在「产品 → 软件固件」选择含 JL-17T 产品 JSON 的版本，点击「配置智能体」。在对话里指定百度、京东或体验版可预选对应页签。未指定服务商时展示京东体验版。已生成的旧版产品 JSON 也可直接打开，前提是 cloudAgent 中保留了相应任务及文件。设备必须完成 WiFi 配网并在小程序中添加。

- 京东体验版使用平台配置的账号访问 /agent/experienceQrcode，根据维护者的京东体验版要求选择 is_experience=1 的通用接口。原 SmartPi 的 JL-17T 体验按钮调用另一个接口。未修改原平台行为。
- 百度支持预置模型。个人登录后从平台加载可选发音人，可以修改名称、角色提示词、音色、语速和音量。新任务从对话生成 cloudRole 草稿，旧任务按产品类型给出可编辑的初始文案。仅点击创建时提交。
- 京东使用用户自己的 JoyInside 企业、产品与密钥，角色、提示词和音色在 JoyInside 产品中维护。凭据提交给 SmartPi，cloudAgent 不将其写入产品配置或说明书。
- 个人账号下可选已有百度或京东角色。刷新二维码不会新建角色。设备绑定状态以小程序为准，平台取码成功只表示二维码已生成。二维码是绑定凭据，请不要发到共享群聊、工单或源码库。

### 运行条件与验收记录

安装根项目锁文件依赖，更新 cloudAgent 后端与 frontend 前端，使用 HTTPS 或本地安全上下文。核对后台 SmartPi 环境及体验账号。个人账号登录在服务端仅保留十分钟的内存会话，按 cloudAgent 用户和任务隔离，关闭窗口时请求释放。多实例部署需要会话粘滞或共享会话实现。

使用正式平台测试账号创建百度预置模型角色“小智语音灯410628”（ID 2561），读取百度音色列表、查询角色并重新取码。京东体验版和百度二维码均在本地解码验证。未用个人京东密钥新建 JoyInside 产品，也未操作真实设备扫码。浏览器使用模拟接口检查了 390 和 1100 像素窗口。测试命令包括 node --import tsx --test tests/smartpi-agents.test.ts tests/jl17t-revision.test.ts tests/productjson*.test.ts tests/hardware-domain.test.ts、tsc --noEmit 和 npm --prefix frontend run typecheck。
