"""同事版设置。由 tools/make_team.py 生成，不要手改：改个人版 server/ 以后重新生成。"""
from pathlib import Path

TEAM = True
NAME = "wa-translate-team"            # 数据目录 ~/.config/wa-translate-team
PORT = 18765
DATA = Path.home() / ".config" / NAME
AI = "AI"                             # 同事可以选 ChatGPT、DeepSeek、通义千问、Ollama 等
NO_AI = "还没有连接 AI 模型"
LOGIN = "请先点插件图标，连接自己的 AI 模型。"
AGENT = "WhatsApp 翻译助手 · 同事版"
SELLER = ""                           # 沉睡激活问候草稿不写名字（写「this is Yuanqi Trucks」），同事复制前可自己加
GALLERY = Path.home() / "Documents" / "WhatsApp 图库"          # 升级换文件夹也不会丢图
GALLERY_BIN = Path.home() / "Documents" / "WhatsApp 图库回收站"
