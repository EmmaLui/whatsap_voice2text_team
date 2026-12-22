# WhatsApp 翻译助手 · 同事版 · 停用并移除本机服务（Windows）
# 用法：双击项目文件夹里的 uninstall-windows.bat

$ErrorActionPreference = 'Continue'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$App = Split-Path -Parent $PSScriptRoot
$Startup = [Environment]::GetFolderPath('Startup')
$Launcher = Join-Path $Startup 'wa-translate-team.vbs'
$OldLauncher = Join-Path $Startup 'whatsapp-voice2text.vbs'
$oldHere = (Test-Path $OldLauncher) -and ((Get-Content $OldLauncher -Raw -ErrorAction SilentlyContinue) -like ('*' + $App + '*'))

$ports = @(18765)
if ($oldHere) { $ports += 8765 }
$listening = @(foreach ($p in $ports) { Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue })
foreach ($c in $listening) { Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue }
if ($listening) { Write-Host '已停止本机服务。' }
if (Test-Path $Launcher) { Remove-Item $Launcher -Force; Write-Host '已移除登录后自动运行。' }
if ($oldHere) { Remove-Item $OldLauncher -Force; Write-Host '已移除旧版（1.3.x）的登录后自动运行。' }
$venv = Join-Path $App '.venv'
if (Test-Path $venv) { Remove-Item $venv -Recurse -Force; Write-Host '已删除 Python 环境（.venv）。' }

Write-Host ''
Write-Host '还需要你手动处理：'
Write-Host '  · Chrome 里打开 chrome://extensions，移除「WhatsApp 翻译助手 · 同事版」插件'
Write-Host ('  · （可选）AI 登录记录、客户资料和记忆：' + (Join-Path $env:USERPROFILE '.config\wa-translate-team'))
Write-Host ('  · （可选）旧版 1.3.x 的 ChatGPT 登录记录：' + (Join-Path $env:USERPROFILE '.config\whatsapp-voice2text'))
Write-Host ('  · （可选）语音识别模型，约 500 MB：' + (Join-Path $env:USERPROFILE '.cache\huggingface\hub\models--Systran--faster-whisper-small'))
Write-Host ('  · （可选）日志：' + (Join-Path $env:LOCALAPPDATA 'wa-translate-team'))
Write-Host ('  · 图库图片在 ' + (Join-Path $env:USERPROFILE 'Documents\WhatsApp 图库') + '，需要的话先备份再删除')
