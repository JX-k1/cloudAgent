param(
  [switch]$NoRoute,
  [switch]$NoCheck
)

$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $here

$kicadCandidates = @(
  $env:KICAD_CLI,
  "F:\KiCad\bin\kicad-cli.exe",
  "C:\Program Files\KiCad\10.0\bin\kicad-cli.exe",
  "C:\Program Files\KiCad\9.0\bin\kicad-cli.exe",
  "C:\Program Files\KiCad\8.0\bin\kicad-cli.exe"
) | Where-Object { $_ -and (Test-Path $_) }

if (-not $kicadCandidates) {
  throw "kicad-cli not found. Install KiCad 9/10 or set KICAD_CLI."
}
$kicadCli = @($kicadCandidates)[0]
$kicadDir = Split-Path -Parent $kicadCli
$env:PATH = "$kicadDir;$env:PATH"
$env:KICAD_CLI = $kicadCli
Write-Host "kicad-cli: $kicadCli"

$venv = Join-Path $here ".venv"
$python = Join-Path $venv "Scripts\python.exe"
if (-not (Test-Path $python)) {
  python -m venv --system-site-packages $venv
}

$traceforge = Join-Path $venv "Scripts\traceforge.exe"
if (-not (Test-Path $traceforge)) {
  & (Join-Path $venv "Scripts\pip.exe") install --no-deps --no-input --disable-pip-version-check -r requirements.txt
}

# Windows: Python-spawned kicad-cli cannot create its temp file in this sandbox.
# Let Python do build/route/ERC/DRC/netlist, then export Gerber from PowerShell.
$argsList = @("generate.py", "--skip-gerber")
if ($NoRoute) { $argsList += "--no-route" }
if ($NoCheck) { $argsList += "--no-check" }

& $python @argsList
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$build = Join-Path $here "build"
$pcb = Get-ChildItem $build -Filter "*.kicad_pcb" -File | Select-Object -First 1
if (-not $pcb) { throw "No .kicad_pcb generated" }

$gerber = Join-Path $build "gerber"
New-Item -ItemType Directory -Force -Path $gerber | Out-Null

Write-Host "[5/5] gerber: $kicadCli pcb export gerbers $($pcb.FullName) -o $gerber\"
& $kicadCli pcb export gerbers $pcb.FullName -o "$gerber\"
$gerberExit = $LASTEXITCODE

$reportPath = Join-Path $build "report.json"
if (Test-Path $reportPath) {
  $report = Get-Content $reportPath -Raw | ConvertFrom-Json
  $report.files | Add-Member -NotePropertyName gerber -NotePropertyValue $gerber -Force
  $report | Add-Member -NotePropertyName gerber_export -NotePropertyValue @{
    returncode = $gerberExit
    output = $gerber
  } -Force
  $report.ok = ($gerberExit -eq 0) -and ($report.ok -ne $false)
  $report | ConvertTo-Json -Depth 20 | Set-Content -Encoding UTF8 $reportPath
}

exit $gerberExit
