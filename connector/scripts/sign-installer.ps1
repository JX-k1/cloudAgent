param(
  [Parameter(Mandatory = $true)][string]$PfxPath,
  [Parameter(Mandatory = $true)][string]$PfxPassword,
  [string]$TimestampUrl = "http://timestamp.digicert.com",
  [string]$SetupPath = ""
)

$ErrorActionPreference = "Stop"

$signtool = Get-ChildItem "C:\Program Files (x86)\Windows Kits\10\bin" -Recurse -Filter signtool.exe -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -like "*\x64\signtool.exe" } |
  Sort-Object FullName -Descending |
  Select-Object -First 1

if (-not $signtool) {
  throw "找不到 signtool.exe。请安装 Windows SDK Signing Tools。"
}

if (-not $SetupPath) {
  $SetupPath = Get-ChildItem (Join-Path $PSScriptRoot "..\dist") -Filter "jxagent-kicad-setup-*.exe" |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1 -ExpandProperty FullName
}

if (-not $SetupPath -or -not (Test-Path $SetupPath)) {
  throw "找不到安装器 exe，请先运行 node scripts/build-installer.mjs"
}

& $signtool.FullName sign /f $PfxPath /p $PfxPassword /fd SHA256 /tr $TimestampUrl /td SHA256 $SetupPath
if ($LASTEXITCODE -ne 0) {
  throw "签名失败（signtool exit $LASTEXITCODE）"
}

Get-AuthenticodeSignature $SetupPath | Select-Object Status, StatusMessage, SignerCertificate
