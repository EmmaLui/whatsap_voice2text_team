# WhatsApp 翻译助手 · 同事版 · 本机服务安装脚本（Windows）
# 用法：双击项目文件夹里的 install-windows.bat
# 会做四件事：建 Python 环境 → 装依赖 → 下载语音识别模型（约 500 MB）→ 设为登录后自动运行的本机服务。
# 已经装过时再运行一次，就是重启服务（很快）。

$ErrorActionPreference = 'Continue'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
$env:PYTHONUTF8 = '1'

$App = Split-Path -Parent $PSScriptRoot
$Venv = Join-Path $App '.venv'
$VenvPy = Join-Path $Venv 'Scripts\python.exe'
$Requirements = Join-Path $App 'server\requirements.txt'
$StartCmd = Join-Path $PSScriptRoot 'start-server.cmd'
$Startup = [Environment]::GetFolderPath('Startup')
$Launcher = Join-Path $Startup 'wa-translate-team.vbs'
# 1.3.x 旧版的启动器（端口 8765）
$OldLauncher = Join-Path $Startup 'whatsapp-voice2text.vbs'
$LogFile = Join-Path $env:LOCALAPPDATA 'wa-translate-team\server.log'
$Port = 18765
$Gallery = Join-Path $env:USERPROFILE 'Documents\WhatsApp 图库'
$Model = 'small'

function Step($text) { Write-Host ""; Write-Host "==> $text" -ForegroundColor Green }
function Fail($text) { Write-Host ""; Write-Host "X $text" -ForegroundColor Red; Write-Host ""; exit 1 }

Step '1/4 查找 Python（需要 3.9 到 3.13）'
$candidates = @()
if (Get-Command py -ErrorAction SilentlyContinue) {
  foreach ($v in '3.12', '3.11', '3.13', '3.10', '3.9') { $candidates += , @('py', "-$v") }
}
foreach ($name in 'python', 'python3') {
  $cmd = Get-Command $name -ErrorAction SilentlyContinue
  # 跳过 Windows 自带的「应用商店」占位程序
  if ($cmd -and $cmd.Source -notlike '*\WindowsApps\*') { $candidates += , @($cmd.Source) }
}
$Py = $null; $PyArgs = @()
foreach ($c in $candidates) {
  $exe = $c[0]
  $rest = @($c | Select-Object -Skip 1)
  try {
    $ver = (& $exe @rest -c "import sys; print('%d%02d' % sys.version_info[:2])" 2>$null | Select-Object -First 1)
  } catch { continue }
  if ($LASTEXITCODE -eq 0 -and "$ver" -match '^\d+$' -and [int]$ver -ge 309 -and [int]$ver -le 313) {
    $Py = $exe; $PyArgs = $rest; break
  }
}
if (-not $Py) {
  Fail '没找到合适的 Python。请从 https://www.python.org/downloads/windows/ 安装 Python 3.12（安装界面勾选 "Add python.exe to PATH"），然后重新双击 install-windows.bat'
}
Write-Host ("使用 " + (& $Py @PyArgs --version 2>&1))

Step '2/4 建立独立环境并安装依赖（第一次需要几分钟）'
if (-not (Test-Path $VenvPy)) {
  & $Py @PyArgs -m venv $Venv
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path $VenvPy)) { Fail '建立 Python 环境失败。' }
}
& $VenvPy -m pip install --upgrade pip --quiet --disable-pip-version-check
& $VenvPy -m pip install --prefer-binary -r $Requirements --quiet --disable-pip-version-check
if ($LASTEXITCODE -ne 0) {
  Write-Host '下载失败，改用国内镜像重试…' -ForegroundColor Yellow
  & $VenvPy -m pip install --prefer-binary -r $Requirements --quiet --disable-pip-version-check -i https://pypi.tuna.tsinghua.edu.cn/simple
  if ($LASTEXITCODE -ne 0) { Fail '依赖安装失败，请检查网络后重新双击 install-windows.bat' }
}

Step "3/4 下载语音识别模型 $Model（约 500 MB，已下载过会跳过）"
$pyCode = @'
import os
from faster_whisper import WhisperModel
name = os.environ.get("V2T_MODEL", "small")
try:
    WhisperModel(name, device="cpu", compute_type="int8", local_files_only=True)
    print("模型已在本机。")
except Exception:
    WhisperModel(name, device="cpu", compute_type="int8")
    print("模型下载完成。")
'@
$tmp = Join-Path $env:TEMP 'v2t-download-model.py'
[System.IO.File]::WriteAllText($tmp, $pyCode, (New-Object System.Text.UTF8Encoding($false)))
$env:V2T_MODEL = $Model
& $VenvPy $tmp
if ($LASTEXITCODE -ne 0) {
  Write-Host '下载失败，改用国内镜像重试…' -ForegroundColor Yellow
  $env:HF_ENDPOINT = 'https://hf-mirror.com'
  & $VenvPy $tmp
  if ($LASTEXITCODE -ne 0) { Fail '模型下载失败，请检查网络后重新双击 install-windows.bat' }
}
Remove-Item $tmp -ErrorAction SilentlyContinue

Step '4/4 设为登录后自动运行的本机服务'
# 先停掉正在运行的服务：本版（18765 端口），以及 1.3.x 旧版（8765 端口，只在它的启动器指向这个文件夹时）
$oldHere = (Test-Path $OldLauncher) -and ((Get-Content $OldLauncher -Raw -ErrorAction SilentlyContinue) -like ('*' + $App + '*'))
$ports = @($Port)
if ($oldHere) { $ports += 8765 }
foreach ($p in $ports) {
  Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
    Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue
  }
}
if ($oldHere) { Remove-Item $OldLauncher -Force; Write-Host '已停用旧版（1.3.x）的本机服务。' }
# 旧版的图库在这个文件夹里；新版放在「文档\WhatsApp 图库」，升级时复制一份过去（原来的不删）
$OldGallery = Join-Path $App '图库'
if ((Test-Path $OldGallery) -and -not (Test-Path $Gallery)) {
  Copy-Item $OldGallery $Gallery -Recurse
  Write-Host ('已把图库复制到：' + $Gallery)
}
Start-Sleep -Seconds 1
# 「启动」文件夹里放一个隐藏窗口的启动器，登录 Windows 后自动运行
$q = '"'
$vbs = 'Set sh = CreateObject("WScript.Shell")' + "`r`n" +
       'sh.Run ' + $q + $q + $q + $StartCmd + $q + $q + $q + ', 0, False' + "`r`n"
[System.IO.File]::WriteAllText($Launcher, $vbs, [System.Text.Encoding]::Unicode)
Start-Process -FilePath 'wscript.exe' -ArgumentList ($q + $Launcher + $q)

Write-Host -NoNewline '等待服务就绪'
for ($i = 0; $i -lt 90; $i++) {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri ('http://127.0.0.1:' + $Port + '/health')
    if ($r.StatusCode -eq 200) {
      Write-Host ''
      Step '安装完成 ✓'
      Write-Host '本机服务已在运行，以后登录 Windows 会自动启动。'
      Write-Host ''
      Write-Host '接下来在 Chrome 里装插件：'
      Write-Host '  1. 地址栏打开 chrome://extensions'
      Write-Host '  2. 打开右上角「开发者模式」'
      Write-Host '  3. 点「加载已解压的扩展程序」，选择这个文件夹：'
      Write-Host ('     ' + (Join-Path $App 'extension')) -ForegroundColor Cyan
      Write-Host '  4. 刷新 WhatsApp 网页版（web.whatsapp.com）'
      Write-Host ''
      Write-Host '插件装好后会自动打开设置页：连接自己的 AI 模型（ChatGPT、DeepSeek、通义千问等）。'
      Write-Host ('以后点 Chrome 工具栏里的插件图标，或打开 http://127.0.0.1:' + $Port + '/settings 也能进设置页。')
      Write-Host '注意：装好后不要移动或重命名这个文件夹；移动了就再双击一次 install-windows.bat。'
      exit 0
    }
  } catch {}
  Write-Host -NoNewline '.'
  Start-Sleep -Seconds 1
}
Fail "服务没有按时启动，请查看日志：$LogFile"
