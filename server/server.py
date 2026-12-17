"""WhatsApp 语音、来信、草稿翻译及客户初筛。不保存音频或在日志中写入原文。"""
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import hashlib
import io
import json
import subprocess
import logging
import os
import re
import secrets
import urllib.parse
import urllib.request
import threading
import time

from faster_whisper import WhisperModel, decode_audio

if __package__:
    from .chatgpt import ChatGPT, Problem
    from . import albums
else:
    from chatgpt import ChatGPT, Problem
    import albums

HOST = "127.0.0.1"
PORT = 8765
APP = Path(__file__).resolve().parent
BASE = f"http://{HOST}:{PORT}"
MAX_BYTES = 30 * 1024 * 1024
ASR_NAME = os.environ.get("V2T_MODEL", "small")
LANGS = os.environ.get("V2T_LANGS", "en,fr,sw,pt,ar,es,zh").split(",")
# 非洲口音英语偶尔会被误判成斯瓦希里语：斯瓦希里语要有过半把握才采用
CAUTIOUS = {"sw": 0.5}
# 用于口音和专有名词提示。识别结果始终按原样展示。
HOTWORDS = ("truck sales, car dealer, business, company, partnership, right-hand drive, "
            "left-hand drive, tractor head, dump truck, trailer, HOWO, SHACMAN, Sinotruk")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
log = logging.getLogger("v2t")


def recognize(model, data):
    audio = decode_audio(io.BytesIO(data), sampling_rate=16000)
    language = None
    try:
        detected, _, probabilities = model.detect_language(audio)
        ranked = sorted(((p, code) for code, p in probabilities if code in LANGS), reverse=True)
        ranked = [(p, code) for p, code in ranked if p >= CAUTIOUS.get(code, 0)] or ranked
        language = ranked[0][1] if ranked else detected
    except (AttributeError, ValueError):
        pass
    segments, info = model.transcribe(
        audio, language=language, beam_size=5, vad_filter=True,
        condition_on_previous_text=False,
        hotwords=HOTWORDS if language == "en" and len(audio) >= 5 * 16000 else None,
    )
    text = " ".join(segment.text.strip() for segment in segments).strip()
    return dict(lang=info.language, text=text, zh="", seconds=round(info.duration, 1))


def translate(text, lang):
    """保持原有的常规翻译服务。失败时留住原文，可单独重试。"""
    params = dict(client="gtx", sl="auto", tl="zh-CN", dt="t", q=text)
    url = "https://translate.googleapis.com/translate_a/single?" + urllib.parse.urlencode(params)
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(request, timeout=15) as response:
        data = json.loads(response.read().decode("utf-8"))
    zh = "".join(part[0] for part in data[0] if part and part[0]).strip()
    if not zh:
        raise ValueError("empty translation")
    return zh


class Jobs:
    """本地识别、手动翻译、来信翻译和初筛分别排队。"""

    def __init__(self, model):
        self.model = model
        self.pool = ThreadPoolExecutor(max_workers=1)
        self.gpt_pool = ThreadPoolExecutor(max_workers=1)
        self.inbox_pool = ThreadPoolExecutor(max_workers=2)
        self.lock = threading.Lock()
        self.finished = threading.Condition(self.lock)
        self.entries = OrderedDict()
        self.by_hash = {}

    def _expire(self):
        now = time.monotonic()
        for jid, entry in list(self.entries.items()):
            if entry["status"] not in ("done", "error"):
                continue
            if now - entry["updated"] > 1800 or len(self.entries) > 128:
                self.entries.pop(jid)
                if self.by_hash.get(entry["key"]) == jid:
                    self.by_hash.pop(entry["key"])

    @staticmethod
    def _public(entry):
        return {k: entry[k] for k in ("id", "status", "error", "result") if k in entry}

    def submit(self, data):
        key = hashlib.sha256(data).digest()
        with self.lock:
            self._expire()
            previous = self.entries.get(self.by_hash.get(key))
            if previous and previous["status"] != "error":
                if previous["status"] != "done" or previous["result"]["text"]:
                    return self._public(previous)
            if sum(e["status"] not in ("done", "error") and not isinstance(e["key"], tuple)
                   for e in self.entries.values()) >= 6:
                return None
            jid = secrets.token_hex(16)
            entry = dict(id=jid, key=key, status="queued", updated=time.monotonic())
            self.entries[jid] = entry
            self.by_hash[key] = jid
            # 译文失败时保留已识别原文，重试只重做翻译。
            original = previous.get("result") if previous else None
            self.pool.submit(self._process, jid, data, original)
            return self._public(entry)

    def _text_pool(self, mode):
        return self.inbox_pool if mode == "incoming" else self.gpt_pool

    def enhance(self, translator, pid, text, lang, mode=None):
        key = ("chatgpt", pid, lang, mode, hashlib.sha256(text.encode()).digest())
        with self.lock:
            self._expire()
            old = self.entries.get(self.by_hash.get(key))
            if old and old["status"] != "error":
                return self._public(old)
            pool = self._text_pool(mode)
            if sum(e["status"] not in ("done", "error") and isinstance(e["key"], tuple)
                   and self._text_pool(e["key"][3]) is pool
                   for e in self.entries.values()) >= 3:
                return None
            jid = secrets.token_hex(16)
            entry = dict(id=jid, key=key, status="queued", updated=time.monotonic())
            self.entries[jid] = entry
            self.by_hash[key] = jid
            pool.submit(self._enhance, jid, translator, pid, text, lang, mode)
            return self._public(entry)

    def _enhance(self, jid, translator, pid, text, lang, mode):
        self._update(jid, "working")
        try:
            if mode == "incoming":
                zh, model = translator.incoming(text, pid)
                self._update(jid, "done", result=dict(zh=zh, provider="ChatGPT", model=model))
                return
            if mode:
                output, model = translator.draft(text, pid, mode)
                self._update(jid, "done", result=dict(output=output, mode=mode,
                                                       provider="ChatGPT", model=model))
                return
            zh, model = translator.translate(text, pid)
            self._update(jid, "done", result=dict(text=text, lang=lang, zh=zh,
                                                   provider="ChatGPT", model=model))
        except Problem as exc:
            self._update(jid, "error", error=str(exc))
        except Exception as exc:
            log.error("增强翻译未完成 %s", type(exc).__name__)
            self._update(jid, "error", error="ChatGPT 暂时不可用，请检查网络后重试。")

    def get(self, jid, wait=0):
        with self.finished:
            self._expire()
            entry = self.entries.get(jid)
            if entry and wait:
                self.finished.wait_for(lambda: entry["status"] in ("done", "error"), timeout=wait)
            return self._public(entry) if entry else None

    def _update(self, jid, status, **fields):
        with self.finished:
            self.entries[jid].update(status=status, updated=time.monotonic(), **fields)
            if status in ("done", "error"):
                self.finished.notify_all()

    def _process(self, jid, data, previous):
        start = time.monotonic()
        stage = "识别"
        self._update(jid, "working")
        try:
            result = previous if previous and previous.get("text") else recognize(self.model, data)
            del data
            elapsed = time.monotonic() - start
            if result["text"] and result["lang"] != "zh":
                stage = "翻译"
                self._update(jid, "translating", result=result)
                result = {**result, "zh": translate(result["text"], result["lang"])}
            self._update(jid, "done", result=result)
            log.info("已完成 %s / %.1fs，识别 %.1fs，翻译 %.1fs", result["lang"],
                     result["seconds"], elapsed, time.monotonic() - start - elapsed)
        except Exception as exc:
            log.error("本机%s异常 %s", stage, type(exc).__name__)
            self._update(jid, "error", error=f"本机{stage}未完成，请重试。")


class Handler(BaseHTTPRequestHandler):
    def _json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _redirect(self, url):
        self.send_response(303)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Location", url)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        if self.headers.get("Host") != f"{HOST}:{PORT}":
            return self._json(403, {"error": "forbidden"})
        if self.path == "/health":
            return self._json(200, {"ok": True, "model": ASR_NAME,
                                    "translator": "Google", "optional": "ChatGPT", "version": "1.7.0"})
        gpt = self.server.chatgpt
        if self.path == "/settings":
            content = (APP / "settings.html").read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "same-origin")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; "
                "style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; "
                "img-src data:; form-action 'self' https://auth.openai.com https://*.openai.com https://chatgpt.com")
            self.send_header("Content-Length", str(len(content)))
            self.end_headers()
            self.wfile.write(content)
            return
        if self.path.startswith("/auth/callback?"):
            try:
                gpt.callback(dict(urllib.parse.parse_qsl(self.path.partition("?")[2])))
            except Problem as exc:
                gpt.notice = str(exc)
            except Exception as exc:
                log.error("登录未完成 %s", type(exc).__name__)
                gpt.notice = "没有完成账号验证，请检查网络后再次登录。"
            return self._redirect("/settings")
        if self.headers.get("X-V2T") != "1":
            return self._json(403, {"error": "forbidden"})
        if self.path == "/account":
            return self._json(200, gpt.public())
        if self.path == "/albums" or self.path.startswith("/albums/image?"):
            return self._album_get()
        match = re.fullmatch("/jobs/([a-f0-9]{32})", self.path)
        job = self.server.jobs.get(match.group(1)) if match else None
        if not job:
            return self._json(404, {"error": "任务已过期，请重试。"})
        self._json(200, job)

    def do_POST(self):
        if self.headers.get("Host") != f"{HOST}:{PORT}":
            return self._json(403, {"error": "forbidden"})
        if self.path in ("/connect", "/select", "/disconnect", "/welcome"):
            if self.headers.get("Origin") != BASE:
                return self._json(403, {"error": "forbidden"})
        if self.path != "/connect" and self.headers.get("X-V2T") != "1":
            return self._json(403, {"error": "forbidden"})
        try:
            size = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            size = -1
        audio = self.path in ("/jobs", "/transcribe")
        upload = self.path.startswith("/albums/upload?")
        if self.path == "/albums/op" or upload:
            if not re.fullmatch(r"chrome-extension://[a-p]{32}", self.headers.get("Origin", "")):
                return self._json(403, {"error": "请在 WhatsApp 插件中管理图库。"})
        limit = MAX_BYTES if audio else albums.MAX_IMAGE if upload else 128000
        if not 0 <= size <= limit or ((audio or upload) and not size):
            return self._json(400, {"error": "数据大小无效"})
        data = self.rfile.read(size)
        if len(data) != size:
            return self._json(400, {"error": "数据不完整"})
        if self.path == "/albums/op" or upload:
            return self._album_post(data, upload)
        gpt = self.server.chatgpt
        try:
            if audio:
                job = self.server.jobs.submit(data)
            elif self.path == "/connect":
                pid = urllib.parse.parse_qs(data.decode()).get("profile", [""])[0]
                return self._redirect(gpt.begin(pid))
            elif self.path in ("/select", "/disconnect", "/welcome"):
                gpt.manage(self.path, json.loads(data)["profile"])
                return self._json(200, {"ok": True})
            elif self.path in ("/enhance", "/draft", "/incoming"):
                if not re.fullmatch(r"chrome-extension://[a-p]{32}", self.headers.get("Origin", "")):
                    return self._json(403, {"error": "请在 WhatsApp 插件中使用翻译按钮。"})
                req = json.loads(data)
                text = req["text"]
                mode = None
                if self.path == "/incoming":
                    if set(req) != {"text"}:
                        return self._json(400, {"error": "无效的来信请求。"})
                    mode, lang = "incoming", "auto"
                elif self.path == "/draft":
                    mode = req["mode"]
                    if mode not in ("en", "fr", "sw", "polish") or set(req) != {"mode", "text"}:
                        return self._json(400, {"error": "无效的草稿请求。"})
                    lang = "auto"
                else:
                    lang = req["lang"]
                if not (isinstance(text, str) and text.strip() and len(text) <= 25000
                        and isinstance(lang, str) and re.fullmatch("[a-z-]{2,10}", lang)):
                    return self._json(400, {"error": "请检查原文长度和语言。"})
                account = gpt.public()
                pid = account["active"]
                if not any(p["id"] == pid and p["sharing"] for p in account["profiles"]):
                    return self._json(401, {"error": "请先在插件设置中登录并授权使用 ChatGPT。"})
                job = self.server.jobs.enhance(gpt, pid, text, lang, mode)
                # 短译文完成即返回。长任务仍用原来的轮询，低于扩展的 20 秒超时。
                if job and job["status"] not in ("done", "error"):
                    job = self.server.jobs.get(job["id"], wait=12) or job
            else:
                return self._json(404, {"error": "not found"})
        except Problem as exc:
            return self._json(400, {"error": str(exc)})
        except (ValueError, TypeError, KeyError, RecursionError):
            return self._json(400, {"error": "请求格式错误。"})
        if job is None:
            return self._json(429, {"error": "排队的任务较多，请稍后再试。"})
        # 更新扩展后仍打开的旧标签页可以继续调用原接口。
        if self.path == "/transcribe":
            while job["status"] not in ("done", "error"):
                time.sleep(0.35)
                job = self.server.jobs.get(job["id"])
            if "result" in job:
                return self._json(200, job["result"])
            return self._json(500, {"error": job["error"]})
        self._json(202, job)

    def _album_get(self):
        try:
            if self.path == "/albums":
                return self._json(200, albums.listing())
            q = dict(urllib.parse.parse_qsl(self.path.partition("?")[2]))
            body, mime = albums.read(q.get("album"), q.get("file"), q.get("thumb") == "1")
        except albums.AlbumError as exc:
            return self._json(404, {"error": str(exc)})
        except (OSError, subprocess.SubprocessError):
            return self._json(500, {"error": "读取图库失败。"})
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _album_post(self, data, upload):
        try:
            if upload:
                q = dict(urllib.parse.parse_qsl(self.path.partition("?")[2]))
                result = albums.upload(q.get("album"), q.get("name", ""), data)
            else:
                req = json.loads(data)
                if not isinstance(req, dict):
                    raise albums.AlbumError("无效的图库操作。")
                result = albums.operate(req)
        except albums.AlbumError as exc:
            return self._json(400, {"error": str(exc)})
        except (ValueError, OSError, subprocess.SubprocessError) as exc:
            log.error("图库操作失败 %s", type(exc).__name__)
            return self._json(500, {"error": "图库操作失败，请重试。"})
        self._json(200, result)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    log.info("加载本地识别模型 %s", ASR_NAME)
    asr = WhisperModel(ASR_NAME, device="cpu", compute_type="int8", cpu_threads=4, num_workers=1,
                       local_files_only=True)
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.jobs = Jobs(asr)
    server.chatgpt = ChatGPT()
    log.info("本机语音服务已就绪")
    server.serve_forever()
