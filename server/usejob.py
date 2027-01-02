"""补识别用车需求（1.29.0）：给以前分析过的客户补上「客户业务」和「用车需求」。由你在看板上点开始，一位一位做。

只补档：不评级、不改等级和阶段，不生成约定、报价、跟进和商机，不动「看到哪条消息」的记号，也不发任何消息。
每位客户单独保存；每一批有编号，可以整批撤销，之后你手动改过的留着。
"""
import json
import math
import os
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

if __package__:
    from . import edition, memory, usecase, workbench
    from .chatgpt import Problem
else:
    import edition
    import memory
    import usecase
    import workbench
    from chatgpt import Problem

DAY = 86400000
LEASE = 5 * 60000        # 看板读一位客户的历史，最多等 5 分钟
IDLE = 10 * 60000        # 看板关了 10 分钟：自动暂停
NAMES = {"cargo": "货物", "distance": "运距", "industry": "行业", "country": "用车国", "port": "港口"}


def prepare(mem):
    """第一次用 1.29.0 打开旧的记忆库：先整个备份一份。表结构没有变，换回旧版本也能照常读。"""
    with mem.lock:
        if mem.meta("uses_schema"):
            return
        path = Path(mem.path)
        if path.exists() and mem.db.execute("SELECT EXISTS (SELECT 1 FROM memory)").fetchone()[0]:
            backup = path.with_name(path.stem + ".backup-before-1.29.0-" + datetime.now().strftime("%Y%m%d-%H%M%S") + ".sqlite3")
            try:
                dest = sqlite3.connect(str(backup))
                try:
                    mem.db.backup(dest)
                finally:
                    dest.close()
                os.chmod(backup, 0o600)
            except (OSError, sqlite3.Error) as err:
                print("用车需求启用前的备份没做成：%s" % type(err).__name__, file=sys.stderr)
                return                                   # 下次启动再试
        mem.set_meta("uses_schema", 1)


class UseJob:
    def __init__(self, book):
        self.book = book
        prepare(book.memory)
        for acc in book.memory.accounts():               # 本机服务重启过：没做完的放回队列，改成暂停
            job = self.get(acc["id"])
            if job and job.get("current"):
                job["queue"].insert(0, job["current"]["chat"])
                job["current"] = None
                if job["state"] == "running":
                    job["state"], job["note"] = "paused", "本机服务重启过，已暂停。点「继续」接着做。"
                self.put(acc["id"], job)

    def get(self, aid):
        job = self.book.memory.meta("ujob:" + aid)
        return job if isinstance(job, dict) else None

    def put(self, aid, job):
        job["touched"] = self.book.clock()
        self.book.memory.set_meta("ujob:" + aid, job)

    def marks(self, aid):
        """哪些客户按现在的规则补过：{聊天: [规则, 什么时候, 是否读全]}。"""
        return self.book.memory.meta("ufill:" + aid) or {}

    def running(self):
        account = self.book.account
        job = self.get(account["id"]) if account else None
        return bool(job and job["state"] == "running")

    def tidy(self, job, now):
        cur, changed = job.get("current"), False
        if cur and not cur.get("fed") and now - cur["at"] > LEASE:
            job["queue"].insert(0, cur["chat"])
            job["current"], changed = None, True
        if job["state"] == "running" and not job.get("current") and now - job.get("touched", now) > IDLE:
            job["state"], job["note"], changed = "paused", "看板关闭或电脑休眠过，已暂停。点「继续」接着做。", True
        return changed

    def scope(self, aid, scope, chat, now):
        book, rows = self.book, []
        skipped, done = {"noai": 0, "done": 0}, self.marks(aid)
        for cid, rec in book.data["chats"].items():
            if scope == "one" and cid != chat or rec.get("hidden") or not rec.get("lastIn"):
                continue
            if rec.get("noai"):
                skipped["noai"] += 1
                continue
            ai = book.board_ai(rec)
            grade, stage = rec.get("grade") or ai.get("grade") or "", ai.get("stage") or ""
            if scope == "focus" and not (grade in ("A", "B") or stage in ("已报价", "谈价格") or rec.get("star") is True):
                continue
            if scope != "one" and (done.get(cid) or [""])[0] == usecase.RULES:
                skipped["done"] += 1
                continue
            rows.append(({"A": 0, "B": 1}.get(grade, 2), -rec.get("lastIn", 0), cid))
        return [c for *_, c in sorted(rows)], skipped

    def public(self, job, now=None):
        if not job:
            return None
        chats, done = self.book.data["chats"], len(job["done"])
        left = len(job["queue"]) + bool(job.get("current"))
        per = job["calls"] / done if done >= 3 else 2
        cur = job.get("current") or {}
        name = lambda c: (chats.get(c) or {}).get("name", "")
        return {"id": job["id"], "rule": job["rule"], "scope": job["scope"], "state": job["state"], "total": job["total"], "done": done, "left": left, "calls": job["calls"],
                "skipped": job.get("skipped", 0), "failed": [{"chat": c, "name": name(c), "error": e} for c, e in job["failed"].items()], "current": cur.get("chat", ""),
                "currentName": name(cur["chat"]) if cur else "", "phase": "analyzing" if cur.get("fed") else "reading" if cur else "", "changed": len(job["changed"]),
                "partial": len(job["partial"]), "found": [dict(job["found"][k], key=k, name=NAMES[k]) for k in NAMES], "note": job.get("note", ""), "created": job["created"],
                "finished": job.get("finished", 0), "undone": job.get("undone", 0),
                "estimate": {"calls": round(left * per), "minutes": math.ceil(left * per * memory.CALL_SECONDS / 60)}}

    def op(self, req, can):
        """estimate / start / next / failed / release / pause / resume / retry / cancel / status / undo。"""
        if not isinstance(req, dict) or not isinstance(req.get("action"), str):
            raise Problem("请求格式错误。")
        action, book, now = req["action"], self.book, self.book.clock()
        with book.lock:
            account = book.account
            if not account:
                raise Problem("还没识别到当前 WhatsApp 账号。请打开 WhatsApp 网页版，等左侧聊天列表出来后再试。")
            if req.get("account") not in (None, account["id"]):
                raise Problem("WhatsApp 账号和看板记录的不一致，没有执行。")
            aid = account["id"]
            job = self.get(aid)
            if job and self.tidy(job, now):
                self.put(aid, job)
            out = lambda **kw: dict({"ok": True, "job": self.public(job)}, **kw)
            if action in ("estimate", "start"):
                scope, chat = req.get("scope"), req.get("chat")
                if scope not in ("one", "focus", "all") or (scope == "one") != isinstance(chat, str) or scope == "one" and chat not in book.data["chats"]:
                    raise Problem("请选择补识别的范围。")
                if scope == "one" and book.data["chats"][chat].get("noai"):
                    raise Problem("这位客户设置了不做 AI 分析，请先在详情里打开。")
                queue, skipped = self.scope(aid, scope, chat, now)
                n = len(queue)
                if action == "estimate":
                    return {"ok": True, "count": n, "skipped": skipped, "calls": [n, n * 3, n * memory.MAX_BATCHES], "max": memory.INIT_MAX, "days": memory.INIT_DAYS,
                            "minutes": [math.ceil(n * memory.CALL_SECONDS / 60), math.ceil(n * 3 * memory.CALL_SECONDS / 60)]}
                self.ready(can)
                if book._init_running() or book._ijob_running() or book.regrade.active():
                    raise Problem("还有别的历史任务在读 WhatsApp，请等它做完或先暂停。")
                if not queue:
                    raise Problem("这个范围里没有需要补识别的客户。")
                if job and job["state"] in ("running", "paused") and (job["queue"] or job.get("current")):
                    raise Problem("还有一批补识别没做完，请先继续或结束它。")
                job = {"id": "u" + os.urandom(5).hex(), "rule": usecase.RULES, "scope": scope, "state": "running", "created": now, "queue": queue, "done": [], "failed": {}, "current": None,
                       "total": n, "calls": 0, "skipped": sum(skipped.values()), "changed": [], "partial": [], "found": {k: {"new": 0, "check": 0} for k in NAMES}, "note": ""}
                self.put(aid, job)
                return out()
            if not job:
                if action == "status":
                    return {"ok": True, "job": None}
                raise Problem("没有补识别任务。")
            cur = job.get("current") or {}
            if action == "status":
                return out()
            if action == "next":
                if job["state"] != "running":
                    return out()
                if cur:
                    return out(wait=True)
                if not book.settings["scoring"]:
                    job["state"], job["note"] = "paused", "AI 记忆分析已关闭，已暂停。"
                while job["state"] == "running" and job["queue"]:
                    chat = job["queue"].pop(0)
                    rec = book.data["chats"].get(chat)
                    if not rec or rec.get("hidden") or rec.get("noai"):
                        job["skipped"] += 1
                        continue
                    job["current"] = {"chat": chat, "at": now, "fed": False}
                    self.put(aid, job)
                    return out(chat=chat, read={"max": memory.INIT_MAX, "days": memory.INIT_DAYS, "uses": True})
                if job["state"] == "running":
                    job["state"], job["finished"] = "done", now
            elif action == "failed":
                if cur.get("chat") == req.get("chat") and not cur.get("fed"):
                    self._close(job, cur["chat"], memory._clean(req.get("error"), 120) or "读取聊天记录没有成功。", 0)
            elif action == "release":
                if cur.get("chat") == req.get("chat") and not cur.get("fed"):
                    job["queue"].insert(0, cur["chat"])
                    job.update(current=None, state="paused", note="已暂停：" + (memory._clean(req.get("error"), 120) or "WhatsApp 网页版没有打开。"))
            elif action == "pause":
                if job["state"] == "running":
                    job["state"], job["note"] = "paused", "已暂停。正在做的这位做完后停下。"
            elif action in ("resume", "retry"):
                self.ready(can)
                if book._init_running() or book._ijob_running() or book.regrade.active():
                    raise Problem("还有别的历史任务在读 WhatsApp，请等它做完或先暂停。")
                if action == "retry":
                    if not job["failed"]:
                        raise Problem("没有失败的客户。")
                    job["queue"], job["failed"] = list(job["failed"]) + [c for c in job["queue"] if c not in job["failed"]], {}
                elif job["state"] not in ("running", "paused") or not (job["queue"] or cur):
                    raise Problem("没有可以继续的客户。")
                job.update(state="running", note="", finished=0)
            elif action == "cancel":
                job.update(state="cancelled", queue=[], finished=now, note="已结束。已经补好的都保留。")
            elif action == "undo":
                if job["state"] == "running" or cur:
                    raise Problem("还在进行中，请先暂停，等正在做的这位做完再撤销。")
                if job.get("undone") or not job["changed"]:
                    raise Problem("这一批没有可以撤销的改动。")
                n, marks = 0, self.marks(aid)
                for chat in job["changed"]:
                    doc = book.memory.get(aid, chat)
                    if doc and usecase.undo_batch(doc, job["id"], now):
                        usecase.settle(doc)
                        self.save(aid, chat, doc)
                        n += 1
                for chat in job["done"]:
                    marks.pop(chat, None)
                book.memory.set_meta("ufill:" + aid, marks)
                book._save()
                job.update(undone=now, state="cancelled", queue=[], note="已撤销这一批：%d 位客户回到补识别之前，你手动改过的都留着。" % n)
            else:
                raise Problem("请求格式错误。")
            self.put(aid, job)
            return out()

    def ready(self, can):
        if not self.book.settings["scoring"]:
            raise Problem("请先打开「AI 记忆分析」开关。")
        if not can:
            raise Problem(edition.LOGIN)

    def save(self, aid, chat, doc, expect=None):
        """存档案。看板列表只更新需求和追问两栏，等级、阶段、理由都不动。"""
        saved = self.book.memory.put(aid, chat, doc, "edit", expect=expect)
        rec = self.book.data["chats"].get(chat)
        if rec and (rec.get("ai") or {}).get("at"):
            new = memory.board_ai(saved, 0)
            rec["ai"] = dict(rec["ai"], fields=new["fields"], question=new["question"])
        return saved

    def feed(self, req, complete):
        """看板读到的一位客户的历史。"""
        if not isinstance(req, dict) or set(req) != {"account", "chat", "lines", "coverage"} or not isinstance(req["chat"], str):
            raise Problem("请求格式错误。")
        book, chat = self.book, req["chat"]
        lines, info = memory.check_lines(req["lines"], size=memory.INIT_MAX), book.coverage(req["coverage"])
        with book.lock:
            account = book.account
            if not account or req["account"] != account["id"]:
                raise Problem("WhatsApp 账号和看板记录的不一致，请刷新 WhatsApp 网页版后再试。")
            aid, rec = account["id"], book.data["chats"].get(chat)
            job = self.get(aid)
            cur = (job or {}).get("current") or {}
            if not rec or rec.get("noai") or cur.get("chat") != chat or cur.get("fed") or job["state"] == "cancelled":
                raise Problem("这位客户现在不在补识别队列里。")
            if rec.get("busy"):
                raise Problem("这位客户正在分析，请稍后。")
            cur["fed"] = True
            self.put(aid, job)
        return book.pool.submit(self._run, aid, chat, lines, info, complete, job["id"])

    def _run(self, aid, chat, lines, info, complete, batch):
        book, calls, error, done, kept = self.book, 0, "", None, []

        def counted(text, instructions):
            nonlocal calls
            calls += 1
            kept.append(complete(text, instructions))
            return kept[-1]
        try:
            lines = book.voices.dress(aid, chat, lines)
            if not lines:
                raise Problem("网页版读不到这位客户的文字消息，档案没有改动。")
            with book.lock:
                rec = dict(book.data["chats"].get(chat) or {})
            tz, _, _ = workbench.customer_zone(rec)
            now, ask = book.clock(), counted
            for attempt in range(3):
                old = book.memory.get(aid, chat)
                legacy = rec.get("ai") or {}
                base = old or (memory.from_legacy(aid, chat, legacy) if legacy.get("at") else memory.new_doc(aid, chat))
                doc, _ = memory.fill(base, lines, [], ask, now, batch, zone=(tz, True))
                changed = json.dumps([doc.get("uses"), doc["facts"]], sort_keys=True) != json.dumps([base.get("uses"), base["facts"]], sort_keys=True)
                try:
                    with book.lock:
                        if not (book.account and book.account["id"] == aid):
                            raise Problem("WhatsApp 账号换了，这位没有保存。")
                        if changed and usecase.tally(doc, batch) is not None:
                            self.save(aid, chat, doc, expect=old.get("rev", 0) if old else 0)
                            book._save()
                    break
                except Problem as exc:
                    if "修改过" not in str(exc) or attempt == 2:
                        raise
                    answers = iter(list(kept))           # 期间你改过这位的档案：用同样的回答，按最新档案重新合并
                    ask = lambda *_: next(answers)
            waiting = book.voices.pending(aid, chat)
            done = {"changed": changed, "found": usecase.tally(doc, batch), "partial": info["reason"] != "start" or bool(info["unreadable"] or waiting)}
        except Problem as exc:
            error = str(exc)[:120]
        except Exception:
            error = edition.AI + " 暂时不可用，稍后会再试。"
        with book.lock:
            job = self.get(aid)
            if not job or job["id"] != batch or (job.get("current") or {}).get("chat") != chat:
                return
            if done:
                for k, v in done["found"].items():
                    for s in v:
                        job["found"][k][s] += v[s]
                if done["changed"] and chat not in job["changed"]:
                    job["changed"].append(chat)
                if done["partial"] and chat not in job["partial"]:
                    job["partial"].append(chat)
                marks = self.marks(aid)
                marks[chat] = [usecase.RULES, book.clock(), not done["partial"]]
                book.memory.set_meta("ufill:" + aid, marks)
            self._close(job, chat, error, calls)
            self.put(aid, job)

    def _close(self, job, chat, error, calls):
        job["current"] = None
        job["calls"] += calls
        if error:
            job["failed"][chat] = error
        else:
            job["failed"].pop(chat, None)
            if chat not in job["done"]:
                job["done"].append(chat)
        if error and memory.is_quota(error):
            if job["state"] == "running":
                job["state"], job["note"] = "paused", "已自动暂停：" + error
        elif not job["queue"] and job["state"] in ("running", "paused"):
            job["state"], job["finished"] = "done", self.book.clock()
