#!/bin/bash
# WhatsApp 翻译助手 · 同事版 · 本机服务安装脚本（macOS）
# 用法：在终端进入本文件夹，运行  bash install.sh
# 会做四件事：建 Python 环境 → 装依赖 → 下载语音识别模型（约 500 MB）→ 设为开机自动运行的本机服务。
set -euo pipefail

cd "$(dirname "$0")"
APP="$(pwd -P)"
LABEL="com.wa-translate-team.server"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
# 1.3.x 旧版用的服务名（端口 8765），升级时停掉指向这个文件夹的那一个
OLD_LABEL="com.whatsapp-voice2text.server"
OLD_PLIST="$HOME/Library/LaunchAgents/$OLD_LABEL.plist"
LOG="$HOME/Library/Logs/wa-translate-team.log"
PORT=18765
GALLERY="$HOME/Documents/WhatsApp 图库"
VENV="$APP/.venv"
MODEL="${V2T_MODEL:-small}"

step() { printf '\n\033[1;32m==> %s\033[0m\n' "$1"; }
fail() { printf '\n\033[1;31m✗ %s\033[0m\n\n' "$1"; exit 1; }

[ "$(uname)" = "Darwin" ] || fail "只支持 macOS。"
case "$APP" in
  *"<"*|*">"*|*"&"*) fail "文件夹路径里不能有 < > & 符号，请换个位置再运行。" ;;
esac

# 已经在别的位置装过：先确认要不要改用这里
if [ -f "$PLIST" ] && ! grep -q "<string>$APP/server/server.py</string>" "$PLIST"; then
  old=$(grep -o '<string>[^<]*server\.py</string>' "$PLIST" | sed 's/<[^>]*>//g' || true)
  echo "这台电脑已经装过本机服务：${old:-（未知位置）}"
  read -r -p "改用当前文件夹（$APP）吗？[y/N] " answer
  [ "$answer" = "y" ] || [ "$answer" = "Y" ] || fail "已取消，原来的服务没有改动。"
fi

step "1/4 查找 Python（需要 3.9 到 3.13）"
PY=""
CANDIDATES=()
for c in python3.12 python3.11 python3.13 python3.10 python3 python3.9; do
  path=$(command -v "$c" 2>/dev/null) && CANDIDATES+=("$path")
done
for v in 3.12 3.11 3.13 3.10; do CANDIDATES+=("/Library/Frameworks/Python.framework/Versions/$v/bin/python3"); done
CANDIDATES+=(/opt/homebrew/bin/python3 /usr/local/bin/python3 /usr/bin/python3)
for path in "${CANDIDATES[@]}"; do
  [ -x "$path" ] || continue
  # 没装开发者工具时，系统自带的 python3 只是个占位程序，运行会弹窗，跳过
  if [ "$path" = "/usr/bin/python3" ] && ! xcode-select -p >/dev/null 2>&1; then continue; fi
  v=$("$path" -c 'import sys; print("%d%02d" % sys.version_info[:2])' 2>/dev/null || echo 0)
  if [ "$v" -ge 309 ] && [ "$v" -le 313 ]; then PY="$path"; break; fi
done
[ -n "$PY" ] || fail "没找到合适的 Python。请先从 https://www.python.org/downloads/macos/ 安装 Python 3.12，再重新运行 bash install.sh"
echo "使用 $PY（$("$PY" --version 2>&1)）"

step "2/4 建立独立环境并安装依赖（第一次需要几分钟）"
if [ ! -x "$VENV/bin/python" ]; then
  "$PY" -m venv "$VENV" || fail "建立 Python 环境失败。"
fi
"$VENV/bin/python" -m pip install --upgrade pip --quiet
if ! "$VENV/bin/python" -m pip install --prefer-binary -r "$APP/server/requirements.txt" --quiet; then
  echo "下载失败，改用国内镜像重试…"
  "$VENV/bin/python" -m pip install --prefer-binary -r "$APP/server/requirements.txt" --quiet \
    -i https://pypi.tuna.tsinghua.edu.cn/simple || fail "依赖安装失败，请检查网络后重新运行 bash install.sh"
fi

step "3/4 下载语音识别模型 $MODEL（约 500 MB，已下载过会跳过）"
download_model() {
V2T_MODEL="$MODEL" "$VENV/bin/python" - <<'PY'
import os
from faster_whisper import WhisperModel
name = os.environ["V2T_MODEL"]
try:
    WhisperModel(name, device="cpu", compute_type="int8", local_files_only=True)
    print("模型已在本机。")
except Exception:
    WhisperModel(name, device="cpu", compute_type="int8")
    print("模型下载完成。")
PY
}
if ! download_model; then
  echo "下载失败，改用国内镜像重试…"
  HF_ENDPOINT=https://hf-mirror.com download_model || fail "模型下载失败，请检查网络后重新运行 bash install.sh"
fi

step "4/4 设为开机自动运行的本机服务"
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
if [ -f "$OLD_PLIST" ] && grep -q "<string>$APP/server/server.py</string>" "$OLD_PLIST"; then
  launchctl bootout "gui/$(id -u)/$OLD_LABEL" 2>/dev/null || true
  rm -f "$OLD_PLIST"
  echo "已停用旧版（1.3.x）的本机服务。"
fi
# 旧版的图库在这个文件夹里；新版放在「文稿/WhatsApp 图库」，升级时复制一份过去（原来的不删）
if [ -d "$APP/图库" ] && [ ! -e "$GALLERY" ]; then
  cp -R "$APP/图库" "$GALLERY" && echo "已把图库复制到：$GALLERY"
fi
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$VENV/bin/python</string>
    <string>-u</string>
    <string>$APP/server/server.py</string>
    <string>--voice</string>
    <string>--no-browser</string>
  </array>
  <key>WorkingDirectory</key><string>$APP/server</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HF_HUB_OFFLINE</key><string>1</string>
    <key>V2T_MODEL</key><string>$MODEL</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
EOF
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
sleep 1
launchctl bootstrap "gui/$(id -u)" "$PLIST" || fail "服务启动失败，请查看日志：$LOG"

printf '等待服务就绪'
for _ in $(seq 1 60); do
  if curl -s -m 2 "http://127.0.0.1:$PORT/health" >/dev/null; then
    printf '\n'
    step "安装完成 ✓"
    cat <<EOF
本机服务已在运行，以后开机会自动启动。

接下来在 Chrome 里装插件：
  1. 地址栏打开 chrome://extensions
  2. 打开右上角「开发者模式」
  3. 点「加载已解压的扩展程序」，选择这个文件夹：
     $APP/extension
  4. 刷新 WhatsApp 网页版（web.whatsapp.com）

插件装好后会自动打开设置页：连接自己的 AI 模型（ChatGPT、DeepSeek、通义千问等）。
以后点 Chrome 工具栏里的插件图标，或打开 http://127.0.0.1:$PORT/settings 也能进设置页。
注意：装好后不要移动或重命名这个文件夹；移动了就再运行一次 bash install.sh。
EOF
    exit 0
  fi
  printf '.'
  sleep 1
done
fail "服务没有按时启动，请查看日志：$LOG"
