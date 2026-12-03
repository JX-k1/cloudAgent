param(
  [string]$ZipPath = "",
  [string]$InstallDir = "$env:LOCALAPPDATA\JxAgent\KiCadConnector"
)

$ErrorActionPreference = "Stop"

function Get-PackageVersion([string]$fileName) {
  if ($fileName -match '(\d+\.\d+\.\d+)') {
    return $Matches[1]
  }
  return ""
}

$version = ""
$payloadDir = ""
$tempDir = ""

if ($ZipPath) {
  # 仓库/运维用法：install.ps1 -ZipPath .\jxagent-kicad-<version>.zip
  if (-not (Test-Path $ZipPath)) {
    throw "找不到安装包：$ZipPath"
  }
  $version = Get-PackageVersion ([IO.Path]::GetFileNameWithoutExtension($ZipPath))
  if (-not $version) {
    throw "安装包文件名必须是 jxagent-kicad-<version>.zip"
  }
  $tempDir = Join-Path ([IO.Path]::GetTempPath()) ("jxagent-kicad-" + [guid]::NewGuid().ToString("N"))
  Expand-Archive -Path $ZipPath -DestinationPath $tempDir -Force
  $payloadDir = $tempDir
} else {
  # 用户用法：解压安装包后运行 install.cmd / install.ps1，脚本所在目录就是安装内容
  $payloadDir = $PSScriptRoot
  $versionFile = Join-Path $payloadDir "VERSION"
  if (-not (Test-Path $versionFile)) {
    throw "当前目录不是小助手安装包（缺少 VERSION）。请先解压 zip，再运行 install.cmd。"
  }
  $version = (Get-Content $versionFile -TotalCount 1).Trim()
  if ($version -notmatch '^\d+\.\d+\.\d+$') {
    throw "VERSION 文件内容无效：$version"
  }
}

if (-not (Test-Path (Join-Path $payloadDir "src\index.mjs"))) {
  throw "安装包缺少 src/index.mjs，请重新下载完整安装包。"
}

$versionsDir = Join-Path $InstallDir "versions"
$targetDir = Join-Path $versionsDir $version
New-Item -ItemType Directory -Force -Path $targetDir | Out-Null

Write-Host "正在安装小助手 $version 到 $targetDir ..."
Copy-Item (Join-Path $payloadDir "*") -Destination $targetDir -Recurse -Force

Set-Content -Path (Join-Path $InstallDir "current.txt") -Value $version -Encoding ASCII

$launcher = Join-Path $targetDir "jxagent-kicad.cmd"
if (Test-Path $launcher) {
  Copy-Item $launcher (Join-Path $InstallDir "jxagent-kicad.cmd") -Force
}

$guiLauncher = Join-Path $targetDir "启动小助手.cmd"
if (Test-Path $guiLauncher) {
  Copy-Item $guiLauncher (Join-Path $InstallDir "启动小助手.cmd") -Force
}

if ($tempDir) {
  Remove-Item -Recurse -Force $tempDir -ErrorAction SilentlyContinue
}

Write-Host ""
Write-Host "小助手 $version 安装完成"
Write-Host "安装目录：$InstallDir"
Write-Host ""
Write-Host "下一步："
Write-Host "  双击「$InstallDir\启动小助手.cmd」"
Write-Host "  在窗口里粘贴网页上的配对码，点「配对并启动」即可。"
Write-Host ""
Write-Host "命令行用户仍可使用：jxagent-kicad pair / run"
