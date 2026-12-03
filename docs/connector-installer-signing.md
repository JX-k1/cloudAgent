# 安装器验证与代码签名状态

日期：2026-11-09

## 结论

| 项 | 状态 |
|---|---|
| Node 内置安装包（0.1.4 zip） | ✅ 已完成并验证 |
| 单文件安装器（Inno Setup） | ✅ 可编译，❌ 本机无法完成安装验证 |
| 自签名测试签名 | ✅ 已签名；加入本机信任根后 `Valid` |
| 正式代码签名 | ⛔ 缺少 CA 签发的代码签名证书，无法完成 |

## 安装器验证受阻原因

在本机运行 `jxagent-kicad-setup-0.1.4.exe` 时，Inno Setup 创建临时目录失败：

```text
安装程序无法创建目录 C:\Users\...\AppData\Local\Temp\is-XXXX.tmp
错误 5: 拒绝访问
```

排查结果：

- `%TEMP%` 权限正常（Administrators / 用户均为完全控制，磁盘剩余 26 GB）；
- 安装器已用自签名证书签名，问题不变；
- 把安装器加入腾讯电脑管家信任区后，问题不变；
- 把 `TEMP` 改到 `C:\Windows\Temp` 仍然报同样错误；
- 本机腾讯电脑管家服务 `QQPCRTP`/`qmbsrv` 仍在运行，停止服务被拒绝；
- 用同样的 Inno Setup 编译一个**只装 notepad 的最小安装器**可以正常打开向导；
- 编译一个**包含 83MB node.exe 的最小安装器**也可以正常打开向导；
- 但本项目的完整安装脚本始终在创建 `is-*.tmp` 时失败，尚未定位到具体指令。

判断：不是单纯的“腾讯拦截”或“临时目录权限”，更像是本安装脚本与当前环境的组合问题。**没有完成真实安装验证**。

## 在干净 Windows 上验证的步骤

```powershell
# 1. 静默安装到临时目录
.\jxagent-kicad-setup-0.1.4.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /DIR=C:\jx-test

# 2. 检查
Get-Content C:\jx-test\current.txt          # 0.1.4
Test-Path C:\jx-test\versions\0.1.4\runtime\node.exe
C:\jx-test\jxagent-kicad.cmd help

# 3. 启动 GUI
C:\jx-test\启动小助手.cmd

# 4. 卸载
C:\jx-test\unins000.exe /VERYSILENT
```

安装器脚本位于 `connector/packaging/installer.iss`，构建命令：

```powershell
cd connector
node scripts/build-installer.mjs
```

## 代码签名

### 已完成

- 生成自签名代码签名证书 `connector/certs/jxagent-dev.pfx`（仅测试）；
- 签名 `dist/jxagent-kicad-setup-0.1.4.exe`；
- 把证书加入当前用户信任根后，`Get-AuthenticodeSignature` 为 `Valid`；
- 验证后已从信任根移除该测试证书；
- 签名脚本：`connector/scripts/sign-installer.ps1`。

### 无法完成的部分

正式代码签名需要 **CA 签发的 OV/EV 代码签名证书**（DigiCert、Sectigo、Certum 等），
需要企业/个人身份审核与付费，无法在本地自行生成。自签名证书在其他电脑上仍显示
“未知发布者”，不能解决 SmartScreen。

拿到 PFX 后执行：

```powershell
powershell -ExecutionPolicy Bypass -File connector/scripts/sign-installer.ps1 `
  -PfxPath C:\secure\jxagent-ov.pfx -PfxPassword "<密码>"
Get-AuthenticodeSignature connector\dist\jxagent-kicad-setup-0.1.4.exe
```

## 当前发布策略

- **默认下载仍是 0.1.4 zip +「启动小助手」**（已验证，内置 Node）；
- 安装器 exe 暂不放入 `release.json`，避免用户下载到未验证、未受信任签名的版本；
- 等安装器在干净机器验证通过、并使用正式证书签名后，再切换为默认下载。
