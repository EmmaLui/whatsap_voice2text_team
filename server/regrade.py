"""全量重评（lead-grade-v2）：排队 → 插件只读取回聊天 → Claude 判断 → 本机核对 → 按批写回，可撤回。

- 手动定级的客户整位跳过：不进队列、不读聊天、不交出去、不写回，明细里也没有，只记人数。
- 只写 rec["lead"]（评级），不碰记忆、报价、承诺、跟进日、阶段。
- 聊天文字只在批次进行中暂存在本机，finish 之后清掉，只留每条依据的短引用和消息编号。"""
import json
import secrets
import time

if __package__:
    from . import grading, memory
else:
    import grading
    import memory

Problem = memory.Problem
MAX_LINES = 200
TRIES = 3
LEASE = 3 * 60000
HANDOUT = 8


class Regrade:
    def __init__(self, book):
        self.book, self.mem = book, book.memory
        with self.mem.lock:
            self.mem.db.executescript("""
                CREATE TABLE IF NOT EXISTS lead_batches (id TEXT PRIMARY KEY, account TEXT NOT NULL, created INTEGER NOT NULL,
                    state TEXT NOT NULL, info TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS lead_items (batch TEXT NOT NULL, chat TEXT NOT NULL, doc TEXT NOT NULL,
                    PRIMARY KEY (batch, chat));
            """)

    # —— 存取 ——
    def active(self):
        account = self.book.account
        if not account:
            return None
        with self.mem.lock:
            row = self.mem.db.execute("SELECT id, account, created, state, info FROM lead_batches WHERE account = ? AND state = 'open' "
                                      "ORDER BY created DESC LIMIT 1", (account["id"],)).fetchone()
        return self._batch(row)

    def get(self, bid):
        with self.mem.lock:
            row = self.mem.db.execute("SELECT id, account, created, state, info FROM lead_batches WHERE id = ?", (bid,)).fetchone()
        if not row:
            raise Problem("找不到这一批重评。")
        return self._batch(row)

    @staticmethod
    def _batch(row):
        return dict(zip(("id", "account", "created", "state"), row[:4]), info=json.loads(row[4])) if row else None

    def _put_batch(self, b):
        with self.mem.lock:
            self.mem.db.execute("INSERT OR REPLACE INTO lead_batches (id, account, created, state, info) VALUES (?, ?, ?, ?, ?)",
                                (b["id"], b["account"], b["created"], b["state"], json.dumps(b["info"], ensure_ascii=False)))

    def items(self, bid):
        with self.mem.lock:
            rows = self.mem.db.execute("SELECT chat, doc FROM lead_items WHERE batch = ?", (bid,)).fetchall()
        return {c: json.loads(d) for c, d in rows}

    def _put(self, bid, chat, item):
        with self.mem.lock:
            self.mem.db.execute("INSERT OR REPLACE INTO lead_items (batch, chat, doc) VALUES (?, ?, ?)",
                                (bid, chat, json.dumps(item, ensure_ascii=False)))

    def _del(self, bid, chat):
        with self.mem.lock:
            return self.mem.db.execute("DELETE FROM lead_items WHERE batch = ? AND chat = ?", (bid, chat)).rowcount

    # —— 分流 ——
    def _skip(self, chat, rec):
        """每一步之前都查：手动、隐藏、关了 AI。"""
        if self.book.manual(chat):
            return "manual"
        if not rec or rec.get("hidden"):
            return "hidden"
        return "noai" if rec.get("noai") else ""

    def drop_manual(self, chat):
        """刚被手动定级：移出进行中的批次，连同已存的评分一起删掉，不留明细。"""
        b = self.active()
        if not b:
            return
        gone = [c for c in self.items(b["id"]) if c == chat or self.book.manual(c)]
        for c in gone:
            self._del(b["id"], c)
        if gone:
            b["info"]["manualDuring"] = b["info"].get("manualDuring", 0) + len(gone)
            self._put_batch(b)

    def _local(self, rec):
        return self.book.ungraded(rec)

    def start(self):
        book, now = self.book, self.book.clock()
        with book.lock:
            account = book.account
            if not account:
                raise Problem("还没识别到当前 WhatsApp 账号。")
            if self.active():
                raise Problem("已经有一批重评在进行。")
            bid = time.strftime("%Y%m%d-%H%M%S", time.localtime(now / 1000)) + "-" + secrets.token_hex(2)
            info = {"rule": grading.RULE, "synced": book.data.get("synced", 0), "total": len(book.data["chats"]),
                    "manual": 0, "hidden": 0, "noai": 0, "manualDuring": 0, "dropped": 0}
            for chat, rec in book.data["chats"].items():
                why = self._skip(chat, rec)
                if why:
                    info[why] += 1
                    continue
                old = {"grade": book.board_ai(rec).get("grade", ""), "raw": (rec.get("ai") or {}).get("grade", ""),
                       "lead": rec.get("lead"), "review": rec.get("leadReview")}
                reason = self._local(rec)
                item = {"status": "local", "reason": reason} if reason else {"status": "queued", "tries": 0}
                self._put(bid, chat, dict(item, old=old, at=now))
            b = {"id": bid, "account": account["id"], "created": now, "state": "open", "info": info}
            self._put_batch(b)
        return self.status(bid)

    # —— 证据：插件同步时顺带读 ——
    def picks(self, now):
        b = self.active()
        if not b:
            return []
        out = []
        for chat, item in self.items(b["id"]).items():
            if item["status"] != "queued" or now - item.get("asked", 0) < LEASE:
                continue
            rec = self.book.data["chats"].get(chat)
            why = self._skip(chat, rec)
            if why == "manual":
                self.drop_manual(chat)
            elif why:
                self._put(b["id"], chat, dict(item, status=why))
            else:
                out.append((item["tries"], -rec.get("lastIn", 0), chat, item))
        got = sorted(out, key=lambda x: x[:3])[:HANDOUT]
        for *_, chat, item in got:
            self._put(b["id"], chat, dict(item, asked=now))
        return [x[2] for x in got]

    def feed(self, req):
        """插件交来一位客户的聊天（只读）。返回接着读谁。"""
        if not isinstance(req, dict) or set(req) != {"account", "chat", "lines", "coverage", "error"} \
                or not isinstance(req["chat"], str) or not memory.CHAT_ID.fullmatch(req["chat"]) \
                or not isinstance(req["error"], str):
            raise Problem("请求格式错误。")
        book, now, chat = self.book, self.book.clock(), req["chat"]
        with book.lock:
            b, account = self.active(), book.account
            if not b or not account or req["account"] != account["id"] or b["account"] != account["id"]:
                raise Problem("WhatsApp 账号和这一批重评的不一致，已停下。")
            rec, item = book.data["chats"].get(chat), self.items(b["id"]).get(chat)
            why = self._skip(chat, rec)
            if why == "manual":
                self.drop_manual(chat)
            elif item and item["status"] == "queued":
                if why:
                    item["status"] = why
                elif req["error"]:
                    item.pop("asked", None)
                    item["tries"] += 1
                    if item["tries"] >= TRIES:
                        item.update(status="review", reason="聊天没读成：" + req["error"][:60])
                else:
                    self._fed(account["id"], chat, rec, item, req, now)
                self._put(b["id"], chat, item)
            return {"ok": True, "next": self.picks(now)[:HANDOUT]}

    def _fed(self, account, chat, rec, item, req, now):
        lines = memory.check_lines(req["lines"], size=MAX_LINES)
        lines = self.book.voices.dress(account, chat, lines)
        cov = self.book.coverage(req["coverage"])
        self.book.note_greeting(rec, req["coverage"], lines, now)
        item.pop("asked", None)
        item.update(coverage=cov, fed=now, snap=self._snap(rec))
        said = [x for x in lines if x["role"] == "customer"]
        start = cov["reason"] == "start" and not cov["unreadable"]
        if start and lines and not said and not rec.get("inboundAt") and not self.book._spoke_before(account, chat, rec):
            rec["silentAt"] = now              # 翻到了开头，全是我方发的：客户从没说过话
        reason = self._local(rec)
        if reason:
            item.update(status="local", reason=reason)
        elif said and start and grading.prefill_only(said, self.book.shared_prefill(account)):
            item.update(status="prefill", reason=grading.PREFILL_ONLY)
        elif not said:
            item.update(status="review", reason="有 %d 条消息还没解密，读不到客户说的话。" % cov["unreadable"] if cov["unreadable"] else
                        "网页版里读不到客户说的话，记录不完整。")
        elif any(memory.INJECTION.search(x["text"]) for x in lines):
            item.update(status="review", reason="聊天里有试图干扰分析的内容，请人工看。")
        else:
            item.update(status="ready", lines=lines)

    @staticmethod
    def _snap(rec):
        return [max(rec.get("lastIn", 0), rec.get("inboundAt", 0)), rec.get("last", 0)]

    # —— 交给 Claude 判断 ——
    def export(self, bid, limit):
        """脱敏后的证据：临时编号代替客户，不带名字、号码、消息编号。"""
        book, now, out = self.book, self.book.clock(), []
        with book.lock:
            b = self._mine(bid)
            for chat, item in sorted(self.items(bid).items(), key=lambda x: -x[1].get("snap", [0])[0]):
                if item["status"] != "ready" or len(out) >= limit:
                    continue
                rec = book.data["chats"].get(chat)
                why = self._skip(chat, rec)
                if why == "manual":
                    self.drop_manual(chat)
                    continue
                if why or self._snap(rec) != item["snap"]:
                    self._requeue(bid, chat, item, why)
                    continue
                if not item.get("ref"):
                    b = self.get(bid)
                    b["info"]["seq"] = b["info"].get("seq", 0) + 1
                    self._put_batch(b)
                    item["ref"] = "c%03d" % b["info"]["seq"]
                    self._put(bid, chat, item)
                body, _ = self._input(b["account"], chat, rec, item, now)
                out.append(dict({"customerRef": item["ref"], "coverage": item["coverage"]["reason"],
                                 "unreadable": item["coverage"]["unreadable"]}, **body))
        return {"ok": True, "items": out}

    def _input(self, account, chat, rec, item, now):
        return grading.build(item["lines"], self.mem.get(account, chat), item["old"].get("lead"), rec, now)

    def _requeue(self, bid, chat, item, why=""):
        for key in ("lines", "result", "snap", "asked"):
            item.pop(key, None)
        item["status"] = why or "queued"
        self._put(bid, chat, item)

    def _mine(self, bid):
        b, account = self.get(bid), self.book.account
        if b["state"] != "open" or not account or b["account"] != account["id"]:
            raise Problem("这一批不在进行中，或 WhatsApp 账号变了，已停下。")
        return b

    def submit(self, bid, results):
        """核对 Claude 的结果，先存着（试算），不写回。"""
        if not isinstance(results, list) or len(results) > 60:
            raise Problem("请求格式错误。")
        book, now, ok, bad, dropped = self.book, self.book.clock(), 0, [], 0
        with book.lock:
            b = self._mine(bid)
            byref = {i["ref"]: (c, i) for c, i in self.items(bid).items() if i.get("ref")}
            for r in results:
                ref = r.get("customerRef") if isinstance(r, dict) else None
                chat, item = byref.get(ref, (None, None))
                if not item or item["status"] not in ("ready", "judged"):
                    dropped += 1                    # 已手动定级或已移出：丢弃
                    continue
                rec = book.data["chats"].get(chat)
                why = self._skip(chat, rec)
                if why == "manual":
                    self.drop_manual(chat)
                    dropped += 1
                    continue
                if why or self._snap(rec) != item["snap"]:
                    self._requeue(bid, chat, item, why)
                    dropped += 1
                    continue
                _, refs = self._input(b["account"], chat, rec, item, now)
                try:
                    lead = grading.evaluate({k: v for k, v in r.items() if k != "customerRef"}, refs, now)
                except Problem as exc:
                    bad.append([ref, str(exc)])
                    continue
                item.update(status="judged", result=lead, reason=lead["reason"])
                self._put(bid, chat, item)
                ok += 1
            b = self.get(bid)
            b["info"]["dropped"] += dropped
            self._put_batch(b)
        return {"ok": True, "saved": ok, "bad": bad, "dropped": dropped}

    # —— 写回和撤回 ——
    def commit(self, bid):
        book, now, wrote, again = self.book, self.book.clock(), 0, 0
        with book.lock:
            b = self._mine(bid)
            for chat, item in self.items(bid).items():
                if item["status"] not in ("judged", "prefill", "review"):
                    continue
                rec = book.data["chats"].get(chat)
                why = self._skip(chat, rec)
                if why == "manual":
                    self.drop_manual(chat)
                    continue
                if why:
                    self._requeue(bid, chat, item, why)
                    continue
                if item.get("snap") and self._snap(rec) != item["snap"]:
                    self._requeue(bid, chat, item)       # 期间来了新消息：旧结果作废，重新读
                    again += 1
                    continue
                if item["status"] == "review" or (item.get("result") or {}).get("outcome") == "review":
                    rec["leadReview"] = {"reason": item["reason"], "at": now, "batch": bid}
                else:
                    lead = item.get("result") or {"rule": grading.RULE, "outcome": "ungraded", "grade": "", "at": now,
                                                  "reason": item["reason"], "scores": None, "evidence": []}
                    rec["lead"] = dict(lead, batch=bid, basis=item["snap"][0], coverage=item["coverage"]["reason"])
                    rec.pop("leadReview", None)
                    rec.pop("leadPending", None)
                item["was"], item["status"] = item["status"], "done"
                self._put(bid, chat, item)
                wrote += 1
            book._save()
        return {"ok": True, "wrote": wrote, "requeued": again}

    def revert(self, bid):
        """只撤这一批写的评级；之后又重新评过的、手动改过的都不动。"""
        book, n = self.book, 0
        with book.lock:
            b = self.get(bid)
            if not book.account or b["account"] != book.account["id"]:
                raise Problem("WhatsApp 账号变了，没有撤回。")
            for chat, item in self.items(bid).items():
                rec = book.data["chats"].get(chat)
                if item["status"] != "done" or not rec or book.manual(chat):
                    continue
                if bid not in ((rec.get("lead") or {}).get("batch"), (rec.get("leadReview") or {}).get("batch")):
                    continue
                for key, old in (("lead", item["old"].get("lead")), ("leadReview", item["old"].get("review"))):
                    rec.pop(key, None)
                    if old:
                        rec[key] = old
                n += 1
            book._save()
            b["state"] = "reverted"
            self._put_batch(b)
        return {"ok": True, "reverted": n}

    def reread(self, bid):
        """本机规则改过之后：广告预填和读不到来信的，重新读一遍再判。"""
        with self.book.lock:
            self._mine(bid)
            for chat, item in self.items(bid).items():
                if item["status"] in ("prefill", "review") and not item.get("result"):
                    item["tries"] = 0
                    self._requeue(bid, chat, item)
        return self.status(bid)

    def finish(self, bid):
        with self.book.lock:
            b = self._mine(bid)
            for chat, item in self.items(bid).items():
                if item.pop("lines", None) is not None:
                    self._put(bid, chat, item)
            b["state"] = "done"
            self._put_batch(b)
        return self.status(bid)

    def status(self, bid):
        b, count = self.get(bid), {}
        for item in self.items(bid).values():
            count[item["status"]] = count.get(item["status"], 0) + 1
        return {"ok": True, "batch": b, "status": count}

    def report(self, bid):
        """本机报告用：每位一行（没有手动客户）。"""
        with self.book.lock:
            b, now, rows = self.get(bid), self.book.clock(), []
            for chat, item in self.items(bid).items():
                rec = self.book.data["chats"].get(chat) or {}
                if self.book.manual(chat):
                    continue
                ai = self.book.board_ai(rec)
                rows.append({"chat": chat, "ref": item.get("ref", ""), "status": item["status"], "was": item.get("was", ""),
                             "reason": item.get("reason", ""), "oldGrade": item["old"]["grade"], "newGrade": ai.get("grade", ""),
                             "lead": rec.get("lead"), "result": item.get("result"), "review": rec.get("leadReview"),
                             "coverage": item.get("coverage"), "fed": item.get("fed", 0), "lastIn": rec.get("lastIn", 0),
                             "next": rec.get("next", ""), "name": rec.get("name", ""), "phone": rec.get("phone", ""),
                             "country": rec.get("country", ""), "dnd": self.book.dnd(b["account"], chat, rec), "stage": ai.get("stage", "")})
            manual = {}
            for chat, rec in self.book.data["chats"].items():
                if rec.get("grade") and not rec.get("hidden"):
                    manual[rec["grade"]] = manual.get(rec["grade"], 0) + 1
        return {"ok": True, "batch": b, "now": now, "rows": rows, "manualGrades": manual}

    def op(self, req):
        op = req.get("op") if isinstance(req, dict) else None
        if op == "start":
            return self.start()
        if op == "active":
            return {"ok": True, "batch": self.active()}
        bid = req.get("batch") if isinstance(req, dict) else None
        if not isinstance(bid, str):
            raise Problem("请求格式错误。")
        if op == "export":
            return self.export(bid, min(60, max(1, int(req.get("limit", 20)))))
        if op == "submit":
            return self.submit(bid, req.get("results"))
        if op in ("commit", "revert", "finish", "status", "report", "reread"):
            return getattr(self, op)(bid)
        raise Problem("请求格式错误。")
