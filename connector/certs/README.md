# 代码签名证书

本目录只放**开发/测试**证书，正式发布请使用 CA 签发的代码签名证书。

## 开发证书（自签名）

`jxagent-dev.pfx` 密码为本地测试口令，仅用于验证签名流程：

```powershell
# 重新生成（如丢失）
$cert = New-SelfSignedCertificate -Type CodeSigningCert `
  -Subject "CN=JxAgent Dev, O=JxAgent, C=CN" `
  -CertStoreLocation Cert:\CurrentUser\My -KeyUsage DigitalSignature
$pwd = ConvertTo-SecureString 'JxAgentDev!2026' -AsPlainText -Force
Export-PfxCertificate -Cert $cert -FilePath .\certs\jxagent-dev.pfx -Password $pwd
Export-Certificate -Cert $cert -FilePath .\certs\jxagent-dev.cer
```

签名：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/sign-installer.ps1 `
  -PfxPath certs/jxagent-dev.pfx -PfxPassword "JxAgentDev!2026"
```

自签名证书**不会被其他电脑信任**，Windows 仍会显示“未知发布者”。要消除此提示，必须购买
OV/EV 代码签名证书（DigiCert、Sectigo、Certum 等），把 PFX 和密码交给上面的脚本。

## 正式签名

```powershell
powershell -ExecutionPolicy Bypass -File scripts/sign-installer.ps1 `
  -PfxPath C:\secure\jxagent-ov.pfx -PfxPassword "<密码>"
```

签名后检查：

```powershell
Get-AuthenticodeSignature dist\jxagent-kicad-setup-<version>.exe
# Status 应为 Valid
```

> 不要把正式 PFX/密码提交到仓库；`certs/*.pfx` 已加入 `.gitignore`。
