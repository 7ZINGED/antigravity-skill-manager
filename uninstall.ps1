param(
  [Parameter(ValueFromRemainingArguments = $true)][string[]]$Arguments
)
$ErrorActionPreference = 'Stop'
$candidates = @()
$cmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue
if ($cmd) { $candidates += $cmd.Source }
$appData = if ($env:APPDATA) { $env:APPDATA } else { Join-Path $env:USERPROFILE 'AppData\Roaming' }
$candidates += (Join-Path $appData 'Antigravity\bin\agy-node.cmd')
$runtime = $null
foreach ($c in $candidates) {
  if (-not (Test-Path -LiteralPath $c)) { continue }
  $ver = & $c --version 2>$null
  if ($LASTEXITCODE -eq 0 -and "$ver".Trim() -match '^v(\d+)\.(\d+)\.\d+') {
    $maj = [int]$Matches[1]
    $min = [int]$Matches[2]
    if ($maj -gt 22 -or ($maj -eq 22 -and $min -ge 12)) { $runtime = $c; break }
  }
}
if (-not $runtime) { throw '未找到可用的 Node.js（需要 >= 22.12.0）。' }
$bundled = Join-Path $PSScriptRoot 'dist\uninstall.mjs'
$fallback = Join-Path $PSScriptRoot 'src\uninstall-cli.mjs'
$scriptPath = if (Test-Path -LiteralPath $bundled) { $bundled } else { $fallback }
$tmpDir = if ($env:TEMP) { $env:TEMP } elseif ($env:TMP) { $env:TMP } else { $env:USERPROFILE }
if ($tmpDir -and (Test-Path -LiteralPath $tmpDir)) { Set-Location -LiteralPath $tmpDir }
& $runtime $scriptPath @Arguments
exit $LASTEXITCODE
