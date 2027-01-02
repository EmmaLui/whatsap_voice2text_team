"""WhatsApp 语音、来信、草稿翻译和客户看板。不保存音频或在日志中写入原文。"""
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import hashlib
import hmac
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

try:
    from faster_whisper import WhisperModel, decode_audio
except ImportError:  # 同事版选了文字版、没装语音组件
    WhisperModel = decode_audio = None

if __package__:
    from .chatgpt import ChatGPT, Problem
    from . import albums, crm, edition
else:
    from chatgpt import ChatGPT, Problem
    import albums
    import crm
    import edition
if edition.TEAM:  # 同事版：ChatGPT 之外还能用自己的接口
    if __package__:
        from .providers import Translator
    else:
        from providers import Translator

HOST = "127.0.0.1"
PORT = edition.PORT
APP = Path(__file__).resolve().parent
BASE = f"http://{HOST}:{PORT}"
MAX_BYTES = 30 * 1024 * 1024
MAX_SYNC = 2 * 1024 * 1024
EXTENSION = re.compile(r"chrome-extension://[a-p]{32}")
COUNTRY = re.compile(r"[\u4e00-\u9fff（）]{1,12}")
ASR_NAME = os.environ.get("V2T_MODEL", "small")
LANGS = os.environ.get("V2T_LANGS", "en,fr,sw,pt,ar,es,zh").split(",")
# 非洲口音英语偶尔会被误判成斯瓦希里语：斯瓦希里语要有过半把握才采用
CAUTIOUS = {"sw": 0.5}
# 用于口音和专有名词提示。识别结果始终按原样展示。
HOTWORDS = ("truck sales, car dealer, business, company, partnership, right-hand drive, "
            "left-hand drive, tractor head, dump truck, trailer, HOWO, SHACMAN, Sinotruk")
# 拿不准语言时，第一遍可能把斯瓦希里语按英语等拼写记下来；看到这些斯语词才在本机按斯语再听一遍
SW_CLUE = re.compile(r"\b(?:habari|a[sç]ante|tafadhali|naomba|ningependa|nahitaji|ninahitaji|nataka|ninataka|"
                     r"mnaweza|unaweza|shilingi|malori|magari|ngapi|bei\s+(?:ya\w*|gani|ni))\b", re.I)
# 斯语重听时的提示词：只放专有名词和行业词，不放整句，免得提示的话被写进识别结果
SW_HOTWORDS = "HOWO, SHACMAN, Sinotruk, lori, malori, gari, magari, bei, shilingi, Dar es Salaam, Mombasa"
CJK = re.compile(r"[\u4e00-\u9fff]")
# 来信译中可带的上文（1.23.0）：同一单聊里前几条，只有「客户 / 我方」和正文
CONTEXT_MAX, CONTEXT_EACH, CONTEXT_TOTAL = 8, 600, 5000


def regrade_token(path=None):
    """本机重评工具的钥匙：只有这台 Mac 上你自己的账户能读。"""
    path = path or edition.DATA / "regrade.token"
    try:
        return path.read_text().strip()
    except FileNotFoundError:
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(secrets.token_hex(24))
        return path.read_text().strip()


def check_context(items):
    if not isinstance(items, list) or len(items) > CONTEXT_MAX:
        raise ValueError("context")
    total = 0
    out = []
    for item in items:
        if not isinstance(item, dict) or set(item) != {"who", "text"} or item["who"] not in ("c", "m") \
                or not isinstance(item["text"], str) or not item["text"].strip() or len(item["text"]) > CONTEXT_EACH:
            raise ValueError("context")
        total += len(item["text"])
        out.append({"who": item["who"], "text": item["text"].strip()})
    if total > CONTEXT_TOTAL:
        raise ValueError("context")
    return tuple(out)
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
log = logging.getLogger("v2t")


UNSURE = -0.8


def recognize(model, data):
    decode = decode_audio
    if decode is None:  # 同事版 Mac 应用的语音组件是开启语音时才装的
        from faster_whisper import decode_audio as decode
    audio = decode(io.BytesIO(data), sampling_rate=16000)
    language = None
    confidence = 0.0  # 读不到把握度时当作拿不准
    try:
        detected, _, probabilities = model.detect_language(audio)
        ranked = sorted(((p, code) for code, p in probabilities if code in LANGS), reverse=True)
        ranked = [(p, code) for p, code in ranked if p >= CAUTIOUS.get(code, 0)] or ranked
        if ranked:
            confidence, language = ranked[0]
        else:
            language = detected
    except (AttributeError, ValueError):
        pass

    def transcribe(code, hints):
        segments, info = model.transcribe(
            audio, language=code, beam_size=5, vad_filter=True,
            condition_on_previous_text=False, hotwords=hints,
        )
        segments = list(segments)
        text = " ".join(segment.text.strip() for segment in segments).strip()
        out = dict(lang=info.language, text=text, zh="", seconds=round(info.duration, 1))
        sure = [s.avg_logprob for s in segments if isinstance(getattr(s, "avg_logprob", None), (int, float))]
        if sure and sum(sure) / len(sure) < UNSURE:
            out["unsure"] = True             # 识别把握低：里面的数字、否定词要向客户核实
        return out

    result = transcribe(language, HOTWORDS if language == "en" and len(audio) >= 5 * 16000 else None)
    # 有把握的英语等照原样用；拿不准、而且第一遍里有斯语词时，才在本机按斯语再听一遍（不上传、不多花钱）
    if ("sw" in LANGS and result["lang"] != "sw" and confidence < CAUTIOUS["sw"]
            and SW_CLUE.search(result["text"])):
        try:
            retry = transcribe("sw", SW_HOTWORDS)
        except Exception as exc:
            log.info("斯语重听没完成 %s，保留第一遍结果", type(exc).__name__)
            return result
        # 重听的结果里也有斯语词才采用，否则保留第一遍
        if SW_CLUE.search(retry["text"]):
            return retry
    return result


def translate(text, lang):
    """保持原有的常规翻译服务。失败时留住原文，可单独重试。"""
    # 斯语短句容易被 Google 自动检测成别的语言：识别结果是斯语时先说明原文是斯语；
    # 没翻出中文（出错、原样返回）就退回自动检测再试一次
    if lang == "sw":
        try:
            zh = _google(text, "sw")
            if CJK.search(zh):
                return zh
        except Exception as exc:
            log.info("按斯语翻译没完成 %s，改用自动检测", type(exc).__name__)
    return _google(text, "auto")


def _google(text, source):
    params = dict(client="gtx", sl=source, tl="zh-CN", dt="t", q=text)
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

    def __init__(self, model, translator=None):
        # translator 只为兼容同事版 Mac 应用的旧调用；翻译时由请求传入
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
                done = previous.get("result") or {}
                # 谷歌翻译没完成的（zhError）可以重试，只重做翻译
                if previous["status"] != "done" or (done.get("text") and not done.get("zhError")):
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

    def listen(self, data, done):
        """历史语音补转：只在本机识别，不翻译。和聊天页共用同一个队列；同一段音频识别过就直接用。
        done(结果, 出错原因) 在识别完成后调用一次。返回 None 表示队列满了。"""
        key = hashlib.sha256(data).digest()
        with self.lock:
            self._expire()
            entry = self.entries.get(self.by_hash.get(key))
            result = (entry or {}).get("result")
            ready = bool(result and result.get("text")) or bool(entry and entry["status"] == "done")
            if entry and entry["status"] in ("queued", "working") and not ready:
                entry.setdefault("waiters", []).append(done)
                return self._public(entry)
            if not ready:
                if sum(e["status"] not in ("done", "error") and not isinstance(e["key"], tuple) for e in self.entries.values()) >= 6:
                    return None
                jid = secrets.token_hex(16)
                entry = dict(id=jid, key=key, status="queued", updated=time.monotonic(), quiet=True, waiters=[done])
                self.entries[jid] = entry
                self.by_hash[key] = jid
                self.pool.submit(self._process, jid, data, None)
                return self._public(entry)
            out = dict(self._public(entry), status="done")
        done(result, "")
        return out

    def _text_pool(self, mode):
        return self.inbox_pool if mode == "incoming" else self.gpt_pool

    def enhance(self, translator, pid, text, lang, mode=None, country="", context=(), voice=False, mine=False):
        # 国家、上文不同，同一句话可能理解得不同，所以都算进去重的键
        ctx = hashlib.sha256(json.dumps(context, ensure_ascii=False).encode()).digest() if context else b""
        key = ("chatgpt", pid, lang, mode, hashlib.sha256(text.encode()).digest(), country, ctx, voice, mine)
        with self.lock:
            self._expire()
            old = self.entries.get(self.by_hash.get(key))
            # 上次是谷歌机器翻译（AI 没完成）的不复用，再请求就重新找 AI
            if old and old["status"] != "error" and (old.get("result") or {}).get("ai") is not False:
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
            pool.submit(self._enhance, jid, translator, pid, text, lang, mode, country, context, voice, mine)
            return self._public(entry)

    def _incoming(self, jid, translator, pid, text, lang, country, context, voice, mine):
        """AI 结合上文翻译；没登录或 AI 出错时退回谷歌机器翻译，结果里写明 ai=False 和原因。"""
        reason = edition.NO_AI
        if pid:
            try:
                zh, model = translator.incoming(text, pid, country, context, voice, mine)
                return self._update(jid, "done", result=dict(zh=zh, provider=edition.AI, model=model, ai=True))
            except Problem as exc:
                reason = str(exc)
            except Exception as exc:
                log.error("来信 AI 翻译未完成 %s", type(exc).__name__)
                reason = edition.AI + " 暂时不可用"
        try:
            zh = translate(text, lang if lang != "auto" else "auto")
            self._update(jid, "done", result=dict(zh=zh, provider="Google", model="", ai=False, aiError=reason))
        except Exception as exc:
            log.error("来信谷歌翻译也没完成 %s", type(exc).__name__)
            self._update(jid, "error", error=reason + "；谷歌机器翻译也没完成，请重试。")

    def _enhance(self, jid, translator, pid, text, lang, mode, country="", context=(), voice=False, mine=False):
        self._update(jid, "working")
        try:
            if mode == "incoming":
                return self._incoming(jid, translator, pid, text, lang, country, context, voice, mine)
            if mode:
                output, model = translator.draft(text, pid, mode)
                self._update(jid, "done", result=dict(output=output, mode=mode,
                                                       provider=edition.AI, model=model))
                return
            zh, model = translator.translate(text, pid)
            self._update(jid, "done", result=dict(text=text, lang=lang, zh=zh,
                                                   provider=edition.AI, model=model))
        except Problem as exc:
            self._update(jid, "error", error=str(exc))
        except Exception as exc:
            log.error("增强翻译未完成 %s", type(exc).__name__)
            self._update(jid, "error", error=edition.AI + " 暂时不可用，请检查网络后重试。")

    def get(self, jid, wait=0):
        with self.finished:
            self._expire()
            entry = self.entries.get(jid)
            if entry and wait:
                self.finished.wait_for(lambda: entry["status"] in ("done", "error"), timeout=wait)
            return self._public(entry) if entry else None

    def _update(self, jid, status, **fields):
        with self.finished:
            entry = self.entries[jid]
            entry.update(status=status, updated=time.monotonic(), **fields)
            # 识别出文字（翻译还没做完也行）或者出错，就告诉等着的补转任务
            waiters = entry.pop("waiters", []) if status in ("translating", "done", "error") else []
            if status in ("done", "error"):
                self.finished.notify_all()
        for done in waiters:
            try:
                done(entry.get("result"), entry.get("error", "") if status == "error" else "")
            except Exception as exc:
                log.error("保存语音转写没完成 %s", type(exc).__name__)

    def _process(self, jid, data, previous):
        start = time.monotonic()
        stage = "识别"
        self._update(jid, "working")
        try:
            result = previous if previous and previous.get("text") else recognize(self.model, data)
            result = {k: v for k, v in result.items() if k != "zhError"}
            del data
            elapsed = time.monotonic() - start
            if self.entries[jid].get("quiet") and result["text"] and result["lang"] != "zh":
                # 历史补转只要原文；以后你在聊天里看到这条时再翻译
                result = {**result, "zhError": "还没翻译"}
            elif result["text"] and result["lang"] != "zh":
                stage = "翻译"
                self._update(jid, "translating", result=result)
                try:
                    result = {**result, "zh": translate(result["text"], result["lang"])}
                except Exception as exc:
                    # 1.23.0：谷歌翻译连不上（例如没开 VPN）时照样交出转写，插件接着用 AI 结合上文翻译
                    log.warning("语音的谷歌翻译没完成 %s，先交出原文", type(exc).__name__)
                    result = {**result, "zh": "", "zhError": "谷歌翻译没完成"}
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

    def _reply(self, out):
        """周报、地推这些页面的回答：普通数据，或者一份要下载的 Excel。"""
        if isinstance(out, dict):
            return self._json(200, out)
        self.send_response(200)
        self.send_header("Content-Type", out.mime)
        self.send_header("Content-Disposition", "attachment; filename*=UTF-8''" + urllib.parse.quote(out.name))
        self.send_header("Access-Control-Expose-Headers", "Content-Disposition")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Length", str(len(out.data)))
        self.end_headers()
        self.wfile.write(out.data)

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
            return self._json(200, {"ok": True, "model": ASR_NAME, "voice": self._voice(),
                                    "translator": "Google", "optional": edition.AI, "version": "1.29.0",
                                    "app": edition.NAME})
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
            return self._json(200, dict(gpt.public(), voice=self._voice()))
        if self.path == "/albums" or self.path.startswith("/albums/image?"):
            return self._album_get()
        if self.path == "/crm/data":
            return self._json(200, self.server.book.view(self._can_score()))
        if self.path == "/crm/voice":
            return self._json(200, self.server.book.voices.problems())
        if self.path == "/crm/ad-spend":
            # 广告花费：只读本机 ad-spend.json
            return self._json(200, self.server.book.ad_spend())
        if self.path == "/crm/wb":
            # 个人销售工作台：承诺、报价（对客字段）、意向、激活、今日复盘。只读本机，不调用 ChatGPT
            return self._json(200, self.server.book.wb_data())
        suite = self.server.book.suite
        if suite and suite.handles(self.path):
            # 销售周报、商机、历史补学、地推客户（1.28.0，只有个人版有）
            try:
                return self._reply(suite.get(self.path, self._can_score()))
            except Problem as exc:
                return self._json(400, {"error": str(exc)})
            except (OSError, ValueError, TypeError, KeyError) as exc:
                log.error("读取没完成 %s：%s", self.path.partition("?")[0], type(exc).__name__)
                return self._json(500, {"error": "读取没有完成，请重试。"})
        match = re.fullmatch(r"/crm/voice\?chat=(\d{5,24})%40(c\.us|lid)", self.path)
        if match:
            return self._json(200, self.server.book.voices.detail(match.group(1) + "@" + match.group(2)))
        match = re.fullmatch(r"/crm/card\?chat=(\d{5,24})%40(c\.us|lid)&account=([a-f0-9]{16})(?:&live=(\d{1,15}))?", self.path)
        if match:
            # 聊天侧栏：只给当前这一位客户的对客资料
            try:
                return self._json(200, self.server.book.card(match.group(1) + "@" + match.group(2), match.group(3), int(match.group(4) or 0)))
            except Problem as exc:
                return self._json(400, {"error": str(exc)})
        match = re.fullmatch(r"/crm/inquiries\?from=(\d{4}-\d{2}-\d{2})&to=(\d{4}-\d{2}-\d{2})", self.path)
        if match:
            # 询盘分析：只读本机记录，不调用 ChatGPT
            try:
                return self._json(200, self.server.book.inquiries(match.group(1), match.group(2)))
            except Problem as exc:
                return self._json(400, {"error": str(exc)})
        match = re.fullmatch(r"/crm/avatar\?chat=(\d{5,24})%40(c\.us|lid)&size=([sl])(?:&v=\d{1,15})?", self.path)
        if match:
            body = self.server.book.avatar_get(match.group(1) + "@" + match.group(2), match.group(3))
            if not body:
                return self._json(404, {"error": "没有头像"})
            self.send_response(200)
            self.send_header("Content-Type", crm.inquiry.mime_of(body))
            self.send_header("Cache-Control", "private, no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        match = re.fullmatch(r"/crm/memory\?chat=(\d{5,24})%40(c\.us|lid)", self.path)
        if match:
            try:
                return self._json(200, self.server.book.memory_get(match.group(1) + "@" + match.group(2)))
            except Problem as exc:
                return self._json(400, {"error": str(exc)})
        match = re.fullmatch("/jobs/([a-f0-9]{32})", self.path)
        job = self.server.jobs.get(match.group(1)) if match else None
        if not job:
            return self._json(404, {"error": "任务已过期，请重试。"})
        self._json(200, job)

    def do_POST(self):
        if self.headers.get("Host") != f"{HOST}:{PORT}":
            return self._json(403, {"error": "forbidden"})
        if self.path in ("/connect", "/select", "/disconnect", "/welcome", "/api-save", "/api-remove"):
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
        board = self.path.startswith("/crm/")
        if board and not EXTENSION.fullmatch(self.headers.get("Origin", "")):
            return self._json(403, {"error": "请从 WhatsApp 插件打开客户看板。"})
        limit = (MAX_BYTES if audio else 24 * 1024 * 1024 if self.path == "/crm/voice/audio" else
                 8 * 1024 * 1024 if self.path == "/crm/voice/scan" else albums.MAX_IMAGE if upload else
                 MAX_SYNC if self.path in ("/crm/sync", "/crm/memory/feed", "/crm/uses/feed", "/crm/inquiry/feed", "/crm/avatars", "/crm/ad-spend", "/crm/courtesy", "/crm/regrade/feed", "/crm/voice/lead")
                 or self.path == "/regrade/op" or board and self.server.book.suite and self.path in self.server.book.suite.BIG
                 else 128000)
        if not 0 <= size <= limit or ((audio or upload) and not size):
            return self._json(400, {"error": "数据大小无效"})
        data = self.rfile.read(size)
        if len(data) != size:
            return self._json(400, {"error": "数据不完整"})
        if self.path == "/albums/op" or upload:
            return self._album_post(data, upload)
        if board:
            return self._crm_post(data)
        if self.path == "/regrade/op":
            return self._regrade_post(data)
        gpt = self.server.chatgpt
        try:
            if audio and not self._voice():
                return self._json(503, {"error": "现在是文字版，没有语音识别。要转写语音，请关掉启动窗口，重新启动时选 2。"})
            if audio:
                job = self.server.jobs.submit(data)
            elif self.path in ("/api-save", "/api-remove") and edition.TEAM:
                # 同事版：用自己的接口（密钥只在这次运行的内存里）
                if self.path == "/api-save":
                    gpt.use_api(json.loads(data))
                else:
                    gpt.clear_api()
                return self._json(200, {"ok": True})
            elif self.path == "/connect":
                pid = urllib.parse.parse_qs(data.decode()).get("profile", [""])[0]
                return self._redirect(gpt.begin(pid))
            elif self.path in ("/select", "/disconnect", "/welcome"):
                gpt.manage(self.path, json.loads(data)["profile"])
                if self.path == "/select" and edition.TEAM:
                    gpt.clear_api()
                return self._json(200, {"ok": True})
            elif self.path in ("/enhance", "/draft", "/incoming"):
                if not re.fullmatch(r"chrome-extension://[a-p]{32}", self.headers.get("Origin", "")):
                    return self._json(403, {"error": "请在 WhatsApp 插件中使用翻译按钮。"})
                req = json.loads(data)
                text = req["text"]
                mode = None
                country = ""
                context, voice, mine = (), False, False
                if self.path == "/incoming":
                    # 可附带对方号码所属国家名（只有国名，例如「坦桑尼亚」），帮 ChatGPT 判断语言；
                    # 1.23.0 起还可带上文（同一单聊前几条正文）、是不是语音转写、是不是我方发出的
                    country = req.get("country", "")
                    voice, mine = req.get("voice", False), req.get("mine", False)
                    if "text" not in req or set(req) - {"text", "country", "context", "voice", "mine", "lang"} \
                            or not isinstance(country, str) or not COUNTRY.fullmatch(country or "无") \
                            or not isinstance(voice, bool) or not isinstance(mine, bool):
                        return self._json(400, {"error": "无效的来信请求。"})
                    context = check_context(req.get("context", []))
                    mode, lang = "incoming", req.get("lang", "auto")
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
                pid = self._active_profile()
                if not pid:
                    # 来信译中没登录时先用谷歌机器翻译，插件里标明（1.23.0）
                    if self.path != "/incoming":
                        return self._json(401, {"error": edition.LOGIN})
                    pid = None
                job = self.server.jobs.enhance(gpt, pid, text, lang, mode, country, context, voice, mine)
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

    def _voice(self):
        return getattr(getattr(self.server, "jobs", None), "model", None) is not None

    def _active_profile(self):
        if edition.TEAM:
            # 同事版：自己登录的 ChatGPT，或者自己测试过的接口（DeepSeek、通义千问、Ollama 等）
            try:
                return self.server.chatgpt.active()
            except Problem:
                return None
        account = self.server.chatgpt.public()
        pid = account["active"]
        return pid if any(p["id"] == pid and p["sharing"] for p in account["profiles"]) else None

    def _can_score(self):
        try:
            return self._active_profile() is not None
        except Exception:
            return False

    def _regrade_post(self, data):
        """本机重评工具（tools/regrade.py）用：网页和插件都拿不到这把本机钥匙。"""
        if self.headers.get("Origin") or not hmac.compare_digest(self.headers.get("X-Regrade", ""), regrade_token()):
            return self._json(403, {"error": "forbidden"})
        try:
            req = json.loads(data)
            result = self.server.book.regrade.op(req)
            log.info("重评：%s", req.get("op"))
            return self._json(200, result)
        except Problem as exc:
            return self._json(400, {"error": str(exc)})
        except (ValueError, TypeError, KeyError) as exc:
            log.warning("重评请求格式错误：%s", type(exc).__name__)
            return self._json(400, {"error": "请求格式错误。"})

    def _voice_post(self, req):
        """客户语音补转、补学、重评（voices.py）。音频只在本机识别，不保存、不上传。"""
        voices, gpt = self.server.book.voices, self.server.chatgpt
        pid = self._active_profile()
        complete = (lambda t, ins: gpt._complete(t, pid, ins)[0]) if pid else None
        name = self.path.rsplit("/", 1)[1]
        if name == "next":
            return self._json(200, voices.next(req, complete, self._voice()))
        if name == "texts":
            return self._json(200, voices.texts(req))
        if name == "scan":
            return self._json(200, voices.scanned(req))
        if name == "audio":
            if not self._voice():
                return self._json(503, {"error": "本机服务没有语音识别组件。"})
            job = voices.audio(req, self.server.jobs.listen)
            return self._json(202, job) if job else self._json(429, {"error": "语音识别正忙，稍后再试。"})
        if name == "lead":
            return self._json(200, voices.lead(req, complete))
        if name == "op":
            result = voices.op(req)
            log.info("客户语音：%s", req.get("op"))
            return self._json(200, result)
        return self._json(404, {"error": "not found"})

    def _crm_post(self, data):
        book = self.server.book
        try:
            req = json.loads(data)
            if self.path == "/crm/sync":
                result = book.sync(req, self.headers.get("Origin"), self._can_score())
                log.info("客户看板同步 %d 个聊天，跳过 %d 个，待更新记忆 %d 个",
                         result["count"], result["skipped"], len(result["analyze"]))
                return self._json(200, result)
            if self.path == "/crm/status":
                # 插件同步没完成时报的原因，只记日志（不含客户资料）
                detail = req.get("error") if isinstance(req, dict) else ""
                detail = crm._clean(detail, 200).replace("\n", " ").replace("\r", " ")
                log.warning("客户看板同步没完成：%s", detail or "未知原因")
                return self._json(200, {"ok": True})
            if self.path == "/crm/update":
                return self._json(200, book.update(req))
            if self.path == "/crm/memory/job":
                return self._json(200, book.job(req, self._can_score()))
            if self.path == "/crm/uses/job":
                result = book.uses.op(req, self._can_score())
                if req.get("action") not in ("status", "next", "estimate"):
                    log.info("补识别用车需求：%s", req.get("action"))
                return self._json(200, result)
            if self.path == "/crm/uses/feed":
                pid = self._active_profile()
                if not pid:
                    return self._json(401, {"error": edition.LOGIN})
                gpt = self.server.chatgpt
                book.uses.feed(req, lambda t, ins: gpt._complete(t, pid, ins)[0])
                return self._json(202, {"ok": True})
            if self.path == "/crm/memory/edit":
                return self._json(200, book.memory_edit(req))
            if self.path == "/crm/inquiry/job":
                return self._json(200, book.inquiry_job(req, self._can_score()))
            if self.path == "/crm/inquiry/edit":
                return self._json(200, book.inquiry_edit(req))
            if self.path == "/crm/avatars":
                return self._json(200, book.avatars_put(req))
            if self.path == "/crm/avatars/clear":
                result = book.avatars_clear(req)
                log.info("清除客户头像缓存 %d 张", result["removed"])
                return self._json(200, result)
            if self.path == "/crm/inquiry/feed":
                if isinstance(req, dict) and req.get("purpose") == "ai":
                    pid = self._active_profile()
                    if not pid:
                        return self._json(401, {"error": edition.LOGIN})
                    gpt = self.server.chatgpt
                    book.inquiry_feed(req, lambda t, ins: gpt._complete(t, pid, ins)[0])
                    return self._json(202, {"ok": True})
                return self._json(200, book.inquiry_feed(req))
            if self.path == "/crm/ad-spend":
                result = book.ad_spend(req)
                log.info("广告花费：%s，现在共 %d 行", req.get("op"), len(result["entries"]))
                return self._json(200, result)
            if self.path == "/crm/inquiry/brief":
                # AI 深度分析：只有 start 调用 ChatGPT（一次），status 只读结果
                if isinstance(req, dict) and req.get("action") == "start":
                    pid = self._active_profile()
                    if not pid:
                        return self._json(401, {"error": edition.LOGIN})
                    gpt = self.server.chatgpt
                    result = book.inquiry_brief(req, lambda t, ins: gpt._complete(t, pid, ins)[0])
                    log.info("询盘分析：开始生成 AI 深度分析（%s，只发汇总数字，调用 1 次）", req.get("kind"))
                    return self._json(200, result)
                return self._json(200, book.inquiry_brief(req))
            if self.path == "/crm/wb":
                result = book.wb_post(req)
                log.info("工作台：%s %s", req.get("kind"), req.get("op"))
                return self._json(200, result)
            if book.suite and book.suite.handles(self.path):
                # 销售周报、商机、历史补学、地推客户：写请求都要带 WhatsApp 账号，对不上就不执行
                pid, gpt = self._active_profile(), self.server.chatgpt
                return self._reply(book.suite.post(self.path, req, (lambda t, ins: gpt._complete(t, pid, ins)[0]) if pid else None))
            if self.path == "/crm/score":
                return self._json(410, {"error": "插件版本旧了，请在 Chrome 扩展程序页面重新加载 WhatsApp 插件。"})
            if self.path == "/crm/greeting":
                result = book.greeting(req)
                log.info("核对历史接待：完成 %d 位，其中 %d 位没回过消息，%d 位没读成，%s", result["done"], result["silent"],
                         result["retry"], "还有没核对的" if result["more"] else "全部核对完")
                return self._json(200, result)
            if self.path == "/crm/courtesy":
                pid = self._active_profile()
                if not pid:
                    return self._json(401, {"error": edition.LOGIN})
                gpt = self.server.chatgpt
                book.courtesy(req, lambda t, ins: gpt._complete(t, pid, ins)[0])
                return self._json(202, {"ok": True})
            if self.path.startswith("/crm/voice/"):
                return self._voice_post(req)
            if self.path == "/crm/regrade/feed":
                return self._json(200, book.regrade.feed(req))
            if self.path != "/crm/memory/feed":
                return self._json(404, {"error": "not found"})
            pid = self._active_profile()
            if not pid:
                return self._json(401, {"error": edition.LOGIN})
            gpt = self.server.chatgpt
            book.feed(req, lambda t, ins: gpt._complete(t, pid, ins)[0])
            mode = req.get("mode") if isinstance(req, dict) else ""
            log.info("客户记忆：收到 %d 条消息（%s），排队分析", len(req.get("lines") or []), mode)
            return self._json(202, {"ok": True})
        except Problem as exc:
            log.warning("客户看板请求被拒 %s：%s", self.path, exc)
            return self._json(400, {"error": str(exc)})
        except (ValueError, TypeError, KeyError, RecursionError) as exc:
            log.warning("客户看板请求格式错误 %s：%s", self.path, type(exc).__name__)
            return self._json(400, {"error": "请求格式错误。"})
        except OSError as exc:
            log.error("客户看板保存失败 %s", type(exc).__name__)
            return self._json(500, {"error": "客户资料保存失败，请重试。"})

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


def main(argv):
    """个人版：launchd 常驻，一直带语音识别。同事版：启动窗口里选文字版 / 语音版（--voice），启动后打开设置页。"""
    import webbrowser
    asr = None
    if not edition.TEAM or "--voice" in argv:
        try:
            log.info("加载本地识别模型 %s", ASR_NAME)
            if edition.TEAM:
                print("正在加载本地语音模型，首次使用需要联网下载。", flush=True)
            asr = WhisperModel(ASR_NAME, device="cpu", compute_type="int8", cpu_threads=4, num_workers=1,
                               local_files_only=not edition.TEAM)
        except Exception as exc:
            if not edition.TEAM:
                raise
            print("语音模型未就绪，先用文字版。请检查网络和依赖后再启动语音版。", type(exc).__name__)
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.jobs = Jobs(asr)
    server.chatgpt = Translator() if edition.TEAM else ChatGPT()
    server.book = crm.Book()
    if server.book.suite:
        server.book.suite.start()           # 到点生成周报、送达；关机漏掉的，启动后补
    log.info("本机语音服务已就绪")
    if edition.TEAM:
        print("助手已启动，请保持本窗口打开。停止服务请按 Ctrl+C。", flush=True)
        print(BASE + "/settings", flush=True)
        if "--no-browser" not in argv:
            threading.Timer(0.5, webbrowser.open, args=(BASE + "/settings",)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    import sys
    main(sys.argv)
