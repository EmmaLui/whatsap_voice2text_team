"""Per-user ChatGPT or an explicitly tested OpenAI-compatible endpoint. No API keys on disk."""
import re
import secrets
from urllib.parse import urlsplit

import requests
if __package__:
    from .chatgpt import ChatGPT, Problem
else:
    from chatgpt import ChatGPT, Problem


def config(data):
    if not isinstance(data, dict) or set(data) != {"base", "model", "key"} or not all(
            isinstance(v, str) for v in data.values()):
        raise Problem("请检查接口配置。")
    base, model, key = (data[k].strip() for k in ("base", "model", "key"))
    base = base.rstrip("/")
    if base.endswith("/chat/completions"):
        base = base[:-len("/chat/completions")]
    if len(base) > 512 or not re.fullmatch(r"https?://[A-Za-z0-9.:-]+(?:/[\w.-]+)*", base, re.ASCII):
        raise Problem("请填写服务商提供的 Base URL，不要在网址中附带密钥或参数。")
    try:
        u = urlsplit(base)
        port = u.port
    except ValueError:
        raise Problem("接口端口无效。") from None
    if not u.hostname or port == 0 or u.netloc.endswith(":") or ".." in base:
        raise Problem("请检查接口地址。")
    local = u.hostname in {"127.0.0.1", "localhost"}
    if u.scheme != "https" and not local:
        raise Problem("远程接口必须使用 HTTPS。")
    if not re.fullmatch(r"[\w.:/-]{1,160}", model, re.ASCII):
        raise Problem("请填写服务商的模型 ID。")
    if not key and not local:
        raise Problem("请填写这个服务商的 API Key。")
    if key and not re.fullmatch(r"[\x21-\x7e]{1,2048}", key):
        raise Problem("密钥格式不正确。")
    return base, model, key


def complete(conf, text, instructions):
    base, model, key = conf
    headers = {"Authorization": "Bearer " + key} if key else {}
    payload = dict(model=model, stream=False, messages=[
        {"role": "system", "content": instructions}, {"role": "user", "content": text}])
    if base == "https://api.deepseek.com":
        payload["thinking"] = {"type": "disabled"}
    elif base == "https://api.meta.ai/v1" and model.startswith("muse-"):
        payload["messages"][0]["role"] = "developer"
        if model.startswith(("muse-ember-", "muse-spark-", "muse-wonder-")):
            payload["reasoning_effort"] = "minimal"
    try:
        # Do not forward a secret to a redirect target or use unrelated machine credentials.
        with requests.Session() as session:
            session.trust_env = False
            r = session.post(base + "/chat/completions", headers=headers, json=payload,
                             allow_redirects=False, timeout=(8, 90))
        if r.status_code in (401, 403):
            raise Problem("密钥无效或无权使用该模型，请重新连接。")
        if r.status_code in (402, 429):
            raise Problem("接口余额、额度不足或请求太频繁，请到服务商后台检查。")
        if r.status_code != 200:
            raise Problem(f"接口返回 HTTP {r.status_code}，请核对地址、模型 ID 和接口兼容性。")
        choice = r.json()["choices"][0]
        result = choice["message"]["content"]
        if choice.get("finish_reason") not in ("stop", None) or not isinstance(result, str) or not result.strip():
            raise Problem("未收到完整的纯文本回复。")
        return result.strip(), model
    except requests.RequestException:
        raise Problem("接口连接失败，请检查网络、地址和本机模型服务。") from None
    except (TypeError, ValueError, IndexError, KeyError, AttributeError):
        raise Problem("需要兼容 OpenAI Chat Completions 的文本接口。") from None


class Translator(ChatGPT):
    api = None

    def active(self):
        with self.lock:
            if self.api:
                return self.api[0]
            state = super().public()
            for p in state["profiles"]:
                if p["id"] == state["active"] and p["sharing"]:
                    return p["id"]
        raise Problem("请点插件图标，先连接自己的模型。")

    def public(self):
        with self.lock:
            account = super().public()
            account["api"] = None
            if self.api:
                base, model, _ = self.api[1]
                account["api"] = {"base": base, "model": model}
            return account

    def use_api(self, data):
        conf = config(data)
        complete(conf, "Hello", "Translate into Simplified Chinese. Output only the translation.")
        with self.lock:
            # A restart must not silently switch an API user back to their ChatGPT account.
            state = self.load()
            state["active"] = ""
            self.save(state)
            self.api = ("api-" + secrets.token_hex(16), conf)
            self.pending.clear()
            self.notice = ""

    def clear_api(self):
        with self.lock:
            self.api = None

    def callback(self, params):
        with self.lock:
            super().callback(params)
            self.clear_api()

    def _complete(self, text, pid, instructions):
        if not isinstance(text, str) or not text.strip() or len(text) > 25000:
            raise Problem("请检查文字长度。")
        with self.lock:
            if pid != self.active():
                raise Problem("模型已切换，请重试。")
            api = self.api
        if api:
            return complete(api[1], text, instructions)
        return super()._complete(text, pid, instructions)

    def _authorize(self, expected):
        with self.lock:
            if self.api:
                raise Problem("模型已切换，请重试。")
            return super()._authorize(expected)
