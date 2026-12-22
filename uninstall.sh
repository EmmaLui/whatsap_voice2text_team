#!/bin/bash
# WhatsApp 翻译助手 · 同事版 · 停用并移除本机服务（macOS）
# 用法：bash uninstall.sh
set -uo pipefail

cd "$(dirname "$0")"
APP="$(pwd -P)"
LABEL="com.wa-translate-team.server"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
OLD_LABEL="com.whatsapp-voice2text.server"   # 1.3.x 旧版
OLD_PLIST="$HOME/Library/LaunchAgents/$OLD_LABEL.plist"

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null && echo "已停止本机服务。"
if [ -f "$PLIST" ]; then
  rm -f "$PLIST" && echo "已移除开机自动运行。"
fi
# 只移除指向这个文件夹的旧版服务
if [ -f "$OLD_PLIST" ] && grep -q "<string>$APP/server/server.py</string>" "$OLD_PLIST"; then
  launchctl bootout "gui/$(id -u)/$OLD_LABEL" 2>/dev/null || true
  rm -f "$OLD_PLIST" && echo "已移除旧版（1.3.x）的本机服务。"
fi
if [ -d "$APP/.venv" ]; then
  rm -rf "$APP/.venv" && echo "已删除 Python 环境（.venv）。"
fi

cat <<EOF

还需要你手动处理：
  · Chrome 里打开 chrome://extensions，移除「WhatsApp 翻译助手 · 同事版」插件
  · （可选）AI 登录记录、客户资料和记忆：$HOME/.config/wa-translate-team
  · （可选）日志：$HOME/Library/Logs/wa-translate-team.log
  · （可选）语音识别模型，约 500 MB：$HOME/.cache/huggingface/hub/models--Systran--faster-whisper-small
  · 图库图片在 $HOME/Documents/WhatsApp 图库，需要的话先备份再删除
EOF
