# WhatsApp 语音转文字 · 停用并移除本机服务（Windows）
# 用法：双击项目文件夹里的 uninstall-windows.bat

$ErrorActionPreference = 'Continue'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$App = Split-Path -Parent $PSScriptRoot
$Launcher = Join-Path ([Environment]::GetFolderPath('Startup')) 'whatsapp-voice2text.vbs'

$listening = Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue
foreach ($c in $listening) { Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue }
if ($listening) { Write-Host '已停止本机服务。' }
if (Test-Path $Launcher) { Remove-Item $Launcher -Force; Write-Host '已移除登录后自动运行。' }
$venv = Join-Path $App '.venv'
if (Test-Path $venv) { Remove-Item $venv -Recurse -Force; Write-Host '已删除 Python 环境（.venv）。' }

Write-Host ''
Write-Host '还需要你手动处理：'
Write-Host '  · Chrome 里打开 chrome://extensions，移除「WhatsApp 语音转文字」插件'
Write-Host ('  · （可选）ChatGPT 登录记录：' + (Join-Path $env:USERPROFILE '.config\whatsapp-voice2text'))
Write-Host ('  · （可选）语音识别模型，约 500 MB：' + (Join-Path $env:USERPROFILE '.cache\huggingface\hub\models--Systran--faster-whisper-small'))
Write-Host ('  · （可选）日志：' + (Join-Path $env:LOCALAPPDATA 'whatsapp-voice2text'))
Write-Host ('  · 图库图片在 ' + (Join-Path $App '图库') + '，需要的话先备份再删除')
