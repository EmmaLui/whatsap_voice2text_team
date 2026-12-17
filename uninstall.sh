#!/bin/bash
# WhatsApp 语音转文字 · 停用并移除本机服务（macOS）
# 用法：bash uninstall.sh
set -uo pipefail

cd "$(dirname "$0")"
APP="$(pwd -P)"
LABEL="com.whatsapp-voice2text.server"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null && echo "已停止本机服务。"
if [ -f "$PLIST" ]; then
  rm -f "$PLIST" && echo "已移除开机自动运行。"
fi
if [ -d "$APP/.venv" ]; then
  rm -rf "$APP/.venv" && echo "已删除 Python 环境（.venv）。"
fi

cat <<EOF

还需要你手动处理：
  · Chrome 里打开 chrome://extensions，移除「WhatsApp 语音转文字」插件
  · （可选）ChatGPT 登录记录：$HOME/.config/whatsapp-voice2text
  · （可选）语音识别模型，约 500 MB：$HOME/.cache/huggingface/hub/models--Systran--faster-whisper-small
  · 图库图片在 $APP/图库，需要的话先备份再删除整个文件夹
EOF
