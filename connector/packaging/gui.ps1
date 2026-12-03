param([switch]$Check, [int]$AutoCloseMs = 0, [switch]$BuildOnly)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$ErrorActionPreference = "Stop"

$root = $PSScriptRoot
$entry = Join-Path $root "src\index.mjs"
$configFile = Join-Path $HOME ".jxagent-connector\config.json"
$logDir = Join-Path $env:LOCALAPPDATA "JxAgent"
$logFile = Join-Path $logDir "connector.log"
$errFile = Join-Path $logDir "connector.err.log"

# 当前安装版本：打包后 VERSION 与 gui.ps1 同级；源码目录回退到 package.json
$version = "dev"
$versionFile = Join-Path $root "VERSION"
if (Test-Path $versionFile) {
  $rawVersion = Get-Content $versionFile -Raw -ErrorAction SilentlyContinue
  if ($rawVersion) { $version = $rawVersion.Trim() }
} else {
  $packageFile = Join-Path $root "..\package.json"
  if (Test-Path $packageFile) {
    try { $version = [string](Get-Content $packageFile -Raw | ConvertFrom-Json).version } catch {}
  }
}
if (-not $version) { $version = "dev" }

$bundledNode = Join-Path $root "runtime\node.exe"
$node = $null
if (Test-Path $bundledNode) {
  $node = $bundledNode
} else {
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($nodeCmd) { $node = $nodeCmd.Source }
}
$script:runProc = $null

if ($Check) {
  Write-Host "root=$root"
  Write-Host "version=$version"
  Write-Host "entry=$(Test-Path $entry)"
  Write-Host "node=$node"
  Write-Host "config=$(Test-Path $configFile)"
  exit 0
}

function Get-ConfigApi {
  try {
    if (Test-Path $configFile) {
      $cfg = Get-Content $configFile -Raw | ConvertFrom-Json
      if ($cfg.apiUrl) { return [string]$cfg.apiUrl }
    }
  } catch {}
  return "https://agent.aimachip.com"
}

function Get-ConfigCloud {
  try {
    if (Test-Path $configFile) {
      $cfg = Get-Content $configFile -Raw | ConvertFrom-Json
      if ($cfg.cloudUrl) { return [string]$cfg.cloudUrl }
    }
  } catch {}
  return ""
}

# 根据 API 地址推导连接器 WebSocket 地址：
#   https://域名            -> wss://域名/ws/connector
#   http://域名             -> ws://域名/ws/connector
#   http://IP:3000（直连）  -> ws://IP:3012/ws/connector
function Get-DerivedCloud([string]$api) {
  $text = "$api".Trim()
  if (-not $text) { return "wss://agent.aimachip.com/ws/connector" }
  if ($text -notmatch '^[a-zA-Z][a-zA-Z0-9+.-]*://') { $text = "http://$text" }

  $uri = $null
  if (-not [System.Uri]::TryCreate($text, [System.UriKind]::Absolute, [ref]$uri)) {
    return ""
  }

  $scheme = $uri.Scheme.ToLowerInvariant()
  $hostName = $uri.Host
  if (-not $hostName) { return "" }
  $port = $uri.Port

  # 本机/直连后端：API 3000 对应连接器网关 3012
  if ($port -eq 3000) {
    if ($hostName -eq "localhost" -or $hostName -eq "127.0.0.1") {
      return "ws://127.0.0.1:3012/ws/connector"
    }
    return "ws://${hostName}:3012/ws/connector"
  }

  $wsScheme = if ($scheme -eq "https") { "wss" } else { "ws" }
  $defaultPort = if ($wsScheme -eq "wss") { 443 } else { 80 }
  if ($port -gt 0 -and $port -ne $defaultPort) {
    return "${wsScheme}://${hostName}:${port}/ws/connector"
  }
  return "${wsScheme}://${hostName}/ws/connector"
}

# 已配对（config.json 存在）时，把界面上修改后的 API/连接地址写回配置，
# 这样不重新配对也能让新地址在下次启动时继续生效。写入不带 BOM 的 UTF-8。
function Save-GuiConfig([string]$api, [string]$cloud) {
  if (-not (Test-Path $configFile)) { return }
  try {
    $cfg = Get-Content $configFile -Raw | ConvertFrom-Json
    $cfg | Add-Member -NotePropertyName apiUrl -NotePropertyValue $api -Force
    $cfg | Add-Member -NotePropertyName cloudUrl -NotePropertyValue $cloud -Force
    $json = $cfg | ConvertTo-Json -Depth 10
    [System.IO.File]::WriteAllText($configFile, $json, (New-Object System.Text.UTF8Encoding($false)))
  } catch {}
}

function Add-Log([string]$text) {
  if (-not $text) { return }
  $logBox.AppendText($text.TrimEnd() + "`r`n")
  $logBox.SelectionStart = $logBox.TextLength
  $logBox.ScrollToCaret()
}

function Update-RunState {
  if ($script:runProc -and -not $script:runProc.HasExited) {
    $statusLabel.Text = "小助手正在运行，可以最小化这个窗口"
    $statusLabel.ForeColor = [System.Drawing.Color]::FromArgb(22, 140, 90)
    $startBtn.Enabled = $false
    $stopBtn.Enabled = $true
  } else {
    if ($node -and (Test-Path $entry)) {
      if (Test-Path $configFile) {
        $statusLabel.Text = "已配对，可以直接点「启动」"
      } else {
        $statusLabel.Text = "把网页上的配对码粘贴到下面"
      }
      $statusLabel.ForeColor = [System.Drawing.Color]::FromArgb(80, 80, 80)
    } else {
      $statusLabel.Text = "安装包缺少运行环境，请重新解压完整安装包"
      $statusLabel.ForeColor = [System.Drawing.Color]::FromArgb(190, 50, 50)
    }
    $startBtn.Enabled = [bool]($node -and (Test-Path $entry))
    $stopBtn.Enabled = $false
  }

  if (Test-Path $logFile) {
    # 运行日志持续写入文件；这里只在出错时提示，避免刷屏。
    if ((Get-Item $logFile).Length -eq 0) { return }
  }
}

function Start-Connector {
  if (-not $node) {
    [System.Windows.Forms.MessageBox]::Show("安装包缺少运行环境（runtime\node.exe）。请重新解压完整安装包。", "JxAgent 小助手") | Out-Null
    return
  }
  if (-not (Test-Path $entry)) {
    [System.Windows.Forms.MessageBox]::Show("安装文件不完整：缺少 src\index.mjs。请重新解压安装包。", "JxAgent 小助手") | Out-Null
    return
  }
  if ($script:runProc -and -not $script:runProc.HasExited) { return }

  $api = $apiBox.Text.Trim()
  $cloud = $cloudBox.Text.Trim()
  if (-not $cloud) { $cloud = Get-DerivedCloud $api }
  Save-GuiConfig $api $cloud
  $runArgs = @("`"$entry`"", "run")
  if ($api) { $runArgs += "--api=$api" }
  if ($cloud) { $runArgs += "--cloud=$cloud" }

  New-Item -ItemType Directory -Force -Path $logDir | Out-Null
  $script:runProc = Start-Process -FilePath $node `
    -ArgumentList $runArgs `
    -WorkingDirectory $root `
    -WindowStyle Hidden `
    -RedirectStandardOutput $logFile `
    -RedirectStandardError $errFile `
    -PassThru

  Add-Log "已启动小助手（PID $($script:runProc.Id)）"
  Update-RunState
}

function Stop-Connector {
  if ($script:runProc -and -not $script:runProc.HasExited) {
    Stop-Process -Id $script:runProc.Id -Force -ErrorAction SilentlyContinue
    Add-Log "已停止小助手"
  }
  $script:runProc = $null
  Update-RunState
}

[System.Windows.Forms.Application]::EnableVisualStyles()

$form = New-Object System.Windows.Forms.Form
$form.Text = "JxAgent 小助手 v$version"
$form.Size = New-Object System.Drawing.Size(560, 590)
$form.StartPosition = "CenterScreen"
$form.BackColor = [System.Drawing.Color]::White
$form.FormBorderStyle = "FixedSingle"
$form.MaximizeBox = $false

$title = New-Object System.Windows.Forms.Label
$title.Text = "连接你的 KiCad"
$title.Font = New-Object System.Drawing.Font("Microsoft YaHei UI", 16, [System.Drawing.FontStyle]::Bold)
$title.AutoSize = $true
$title.Location = New-Object System.Drawing.Point(24, 18)
$form.Controls.Add($title)

$versionLabel = New-Object System.Windows.Forms.Label
$versionLabel.Text = "版本 $version"
$versionLabel.Font = New-Object System.Drawing.Font("Microsoft YaHei UI", 9)
$versionLabel.ForeColor = [System.Drawing.Color]::FromArgb(130, 130, 130)
$versionLabel.AutoSize = $true
$versionLabel.Anchor = "Top,Right"
$versionLabel.Location = New-Object System.Drawing.Point(460, 24)
$form.Controls.Add($versionLabel)

$subtitle = New-Object System.Windows.Forms.Label
$subtitle.Text = "三步：粘贴配对码 → 配对 → 保持这个窗口打开。"
$subtitle.Font = New-Object System.Drawing.Font("Microsoft YaHei UI", 9)
$subtitle.ForeColor = [System.Drawing.Color]::FromArgb(110, 110, 110)
$subtitle.AutoSize = $true
$subtitle.Location = New-Object System.Drawing.Point(27, 52)
$form.Controls.Add($subtitle)

$statusLabel = New-Object System.Windows.Forms.Label
$statusLabel.Text = ""
$statusLabel.Font = New-Object System.Drawing.Font("Microsoft YaHei UI", 9, [System.Drawing.FontStyle]::Bold)
$statusLabel.AutoSize = $false
$statusLabel.Size = New-Object System.Drawing.Size(500, 24)
$statusLabel.Location = New-Object System.Drawing.Point(27, 82)
$form.Controls.Add($statusLabel)

$codeLabel = New-Object System.Windows.Forms.Label
$codeLabel.Text = "配对码（网页上生成的 8 位字符）"
$codeLabel.AutoSize = $true
$codeLabel.Location = New-Object System.Drawing.Point(27, 116)
$form.Controls.Add($codeLabel)

$codeBox = New-Object System.Windows.Forms.TextBox
$codeBox.Font = New-Object System.Drawing.Font("Consolas", 14)
$codeBox.Location = New-Object System.Drawing.Point(27, 140)
$codeBox.Size = New-Object System.Drawing.Size(480, 32)
$codeBox.CharacterCasing = "Upper"
$form.Controls.Add($codeBox)

$apiLabel = New-Object System.Windows.Forms.Label
$apiLabel.Text = "服务器地址（一般不用改）"
$apiLabel.AutoSize = $true
$apiLabel.Location = New-Object System.Drawing.Point(27, 184)
$form.Controls.Add($apiLabel)

$apiBox = New-Object System.Windows.Forms.TextBox
$apiBox.Font = New-Object System.Drawing.Font("Consolas", 10)
$apiBox.Location = New-Object System.Drawing.Point(27, 206)
$apiBox.Size = New-Object System.Drawing.Size(480, 26)
$apiBox.Text = Get-ConfigApi
$form.Controls.Add($apiBox)

$cloudLabel = New-Object System.Windows.Forms.Label
$cloudLabel.Text = "连接地址（远程服务器填 wss://域名/ws/connector）"
$cloudLabel.AutoSize = $true
$cloudLabel.Location = New-Object System.Drawing.Point(27, 240)
$form.Controls.Add($cloudLabel)

$cloudBox = New-Object System.Windows.Forms.TextBox
$cloudBox.Font = New-Object System.Drawing.Font("Consolas", 10)
$cloudBox.Location = New-Object System.Drawing.Point(27, 262)
$cloudBox.Size = New-Object System.Drawing.Size(480, 26)
$form.Controls.Add($cloudBox)

$storedCloud = Get-ConfigCloud
$derivedCloud = Get-DerivedCloud $apiBox.Text
$script:cloudAuto = (-not $storedCloud) -or ($storedCloud.TrimEnd('/') -eq $derivedCloud.TrimEnd('/'))
if ($storedCloud) { $cloudBox.Text = $storedCloud } else { $cloudBox.Text = $derivedCloud }

$script:settingCloud = $false
$apiBox.Add_TextChanged({
  if ($script:cloudAuto) {
    $script:settingCloud = $true
    $cloudBox.Text = Get-DerivedCloud $apiBox.Text
    $script:settingCloud = $false
  }
})
$cloudBox.Add_TextChanged({
  if (-not $script:settingCloud) { $script:cloudAuto = $false }
})

$pairBtn = New-Object System.Windows.Forms.Button
$pairBtn.Text = "配对并启动"
$pairBtn.Font = New-Object System.Drawing.Font("Microsoft YaHei UI", 10, [System.Drawing.FontStyle]::Bold)
$pairBtn.Size = New-Object System.Drawing.Size(150, 38)
$pairBtn.Location = New-Object System.Drawing.Point(27, 300)
$pairBtn.BackColor = [System.Drawing.Color]::FromArgb(45, 120, 220)
$pairBtn.ForeColor = [System.Drawing.Color]::White
$pairBtn.FlatStyle = "Flat"
$form.Controls.Add($pairBtn)

$startBtn = New-Object System.Windows.Forms.Button
$startBtn.Text = "启动"
$startBtn.Size = New-Object System.Drawing.Size(90, 38)
$startBtn.Location = New-Object System.Drawing.Point(187, 300)
$form.Controls.Add($startBtn)

$stopBtn = New-Object System.Windows.Forms.Button
$stopBtn.Text = "停止"
$stopBtn.Size = New-Object System.Drawing.Size(90, 38)
$stopBtn.Location = New-Object System.Drawing.Point(287, 300)
$stopBtn.Enabled = $false
$form.Controls.Add($stopBtn)

$helpLink = New-Object System.Windows.Forms.LinkLabel
$helpLink.Text = "查看运行日志"
$helpLink.AutoSize = $true
$helpLink.Location = New-Object System.Drawing.Point(400, 312)
$form.Controls.Add($helpLink)

$logLabel = New-Object System.Windows.Forms.Label
$logLabel.Text = "运行记录"
$logLabel.AutoSize = $true
$logLabel.Location = New-Object System.Drawing.Point(27, 350)
$form.Controls.Add($logLabel)

$logBox = New-Object System.Windows.Forms.TextBox
$logBox.Multiline = $true
$logBox.ReadOnly = $true
$logBox.ScrollBars = "Vertical"
$logBox.Font = New-Object System.Drawing.Font("Consolas", 8)
$logBox.Location = New-Object System.Drawing.Point(27, 372)
$logBox.Size = New-Object System.Drawing.Size(480, 150)
$logBox.BackColor = [System.Drawing.Color]::FromArgb(248, 248, 248)
$form.Controls.Add($logBox)

$pairBtn.Add_Click({
  if (-not $node) {
    [System.Windows.Forms.MessageBox]::Show("安装包缺少运行环境（runtime\node.exe）。请重新解压完整安装包。", "JxAgent 小助手") | Out-Null
    return
  }
  $code = $codeBox.Text.Trim()
  if (-not $code) {
    [System.Windows.Forms.MessageBox]::Show("请先在网页「我的设备」生成配对码，粘贴到这里。", "JxAgent 小助手") | Out-Null
    return
  }

  $api = $apiBox.Text.Trim()
  if (-not $api) { $api = "https://agent.aimachip.com" }
  $cloud = $cloudBox.Text.Trim()
  if (-not $cloud) { $cloud = Get-DerivedCloud $api }
  if (-not $cloud) {
    [System.Windows.Forms.MessageBox]::Show("连接地址无效，请检查服务器地址，或手动填写连接地址。", "JxAgent 小助手") | Out-Null
    return
  }

  $pairBtn.Enabled = $false
  $statusLabel.Text = "正在配对…"
  $statusLabel.ForeColor = [System.Drawing.Color]::FromArgb(45, 120, 220)
  $logBox.Clear()

  try {
    Add-Log "配对中：$api"
    Add-Log "连接地址：$cloud"
    $pairOut = Join-Path $logDir "pair.out.log"
    $pairErr = Join-Path $logDir "pair.err.log"
    Remove-Item $pairOut, $pairErr -Force -ErrorAction SilentlyContinue
    $pairProc = Start-Process -FilePath $node `
      -ArgumentList @("`"$entry`"", "pair", "--api=$api", "--cloud=$cloud", "--code=$code") `
      -WindowStyle Hidden `
      -RedirectStandardOutput $pairOut `
      -RedirectStandardError $pairErr `
      -PassThru -Wait
    $output = ""
    if (Test-Path $pairOut) { $output += (Get-Content $pairOut -Raw -Encoding UTF8) }
    if (Test-Path $pairErr) { $output += (Get-Content $pairErr -Raw -Encoding UTF8) }
    Add-Log $output
    if ($pairProc.ExitCode -eq 0) {
      $statusLabel.Text = "配对成功，正在启动…"
      Start-Connector
    } else {
      $statusLabel.Text = "配对失败，请检查配对码是否过期"
      $statusLabel.ForeColor = [System.Drawing.Color]::FromArgb(190, 50, 50)
    }
  } catch {
    Add-Log $_.Exception.Message
    $statusLabel.Text = "配对失败"
    $statusLabel.ForeColor = [System.Drawing.Color]::FromArgb(190, 50, 50)
  } finally {
    $pairBtn.Enabled = $true
  }
})

$startBtn.Add_Click({ Start-Connector })
$stopBtn.Add_Click({ Stop-Connector })

$helpLink.Add_LinkClicked({
  if (Test-Path $logFile) {
    Start-Process notepad.exe $logFile
  } else {
    [System.Windows.Forms.MessageBox]::Show("还没有日志，先启动小助手。", "JxAgent 小助手") | Out-Null
  }
})

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 2000
$timer.Add_Tick({ Update-RunState })
$timer.Start()

$form.Add_Shown({
  Update-RunState
  try {
    $clip = [System.Windows.Forms.Clipboard]::GetText().Trim()
    if ($clip -match '^[A-Z0-9]{6,12}$') { $codeBox.Text = $clip }
  } catch {}
  if ($AutoCloseMs -gt 0) {
    $auto = New-Object System.Windows.Forms.Timer
    $auto.Interval = $AutoCloseMs
    $auto.Add_Tick({ $auto.Stop(); $form.Close() })
    $auto.Start()
  }
})

$form.Add_FormClosing({
  param($sender, $eventArgs)
  if ($script:runProc -and -not $script:runProc.HasExited) {
    $answer = [System.Windows.Forms.MessageBox]::Show(
      "关闭窗口会停止小助手，KiCad 将无法连接。确定关闭吗？",
      "JxAgent 小助手",
      [System.Windows.Forms.MessageBoxButtons]::YesNo,
      [System.Windows.Forms.MessageBoxIcon]::Question
    )
    if ($answer -ne [System.Windows.Forms.DialogResult]::Yes) {
      $eventArgs.Cancel = $true
      return
    }
    Stop-Connector
  }
})

if ($BuildOnly) {
  $form.Dispose()
  Write-Host "form ok"
  exit 0
}

[void]$form.ShowDialog()
