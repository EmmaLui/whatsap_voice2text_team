"""个人销售工作台：双方承诺、当前购买意向、报价版本与内部核算、沉睡客户激活、今日复盘。

数据放在 memory.sqlite3 的新表（wb_*）里，按「WhatsApp 账号 + 聊天编号」存，每条记录有独立编号和版本号。
旧表结构不改；换回 1.21.0 的代码时这些表只是没人读。

内部核算（成本、底价、汇率、内部备注）单独放 wb_costs，只有看板「报价与利润」用 costs_get 读。
聊天侧栏（card）、模型请求、复制对客报价、日志都不读这张表，也不读报价里的任何内部字段。

本机规则说了算：AI 只交回「原话里找到了什么」（承诺、意向依据、报价金额），日期、分数、状态都在这里按固定规则算。
"""
import copy
import hashlib
import json
import os
import re
import sqlite3
import sys
import time
from datetime import datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from pathlib import Path

try:
    from zoneinfo import ZoneInfo
except ImportError:          # pragma: no cover
    ZoneInfo = None

if __package__:
    from . import edition
    from .chatgpt import Problem
else:
    import edition
    from chatgpt import Problem

DAY = 86400000
HOUR = 3600000
MINUTE = 60000

# —— 首版默认值，集中在这里，按实际使用再调 ——
CONFIG = {
    "remindBefore": 30,          # 有具体时刻的约定，提前 30 分钟提醒
    "remindHour": 9,             # 只有日期的约定，约定方当地当天 9:00 提醒
    "soonHours": 2,              # 「今天先处理」先列已逾期和 2 小时内到期的我方承诺
    "historyDays": 14,           # 过期超过 14 天又没结果的旧约定，单列「历史待核实」
    "homeFirst": 5,              # 「今天先处理」默认列 5 位
    "quoteWarnDays": 1,          # 报价到期前 1 天在首页提示
    "analyzeGap": 30,            # 同一客户两次记忆分析至少间隔 30 分钟
    "analyzeQuiet": 2,           # 聊天安静 2 分钟后再读，连续短消息合并分析
    "intent": {"vehicle": 10, "quantity": 5, "config": 5, "port": 5, "price": 10, "budget": 10,
               "inspect": 15, "payment": 15, "date": 15, "month": 8, "recent7": 10, "recent14": 5},
    "intentCaps": {"need": 25, "price": 20, "deal": 30, "time": 15, "recent": 10},
    "revive": {"quoteSilent": 14, "serious": 30, "repurchase": 90, "recentContact": 14, "cooldown": 14,
               "home": 3, "observe": 14, "snooze": [7, 30]},
}

CHAT_ID = re.compile(r"\d{5,24}@(?:c\.us|lid)")
DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
MONTH = re.compile(r"\d{4}-\d{2}")
CLOCK = re.compile(r"(?:[01]\d|2[0-3]):[0-5]\d")
BAD_TEXT = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff]")
AMOUNT = re.compile(r"\d{1,10}(?:\.\d{1,4})?")
CURRENCY = re.compile(r"[A-Z]{3}")
RATE = re.compile(r"\d{1,6}(?:\.\d{1,6})?")


def _clean(value, size):
    if not isinstance(value, str):
        return ""
    return BAD_TEXT.sub("", value).strip()[:size]


def _int(value):
    return int(value) if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0 else 0


def _key(*parts):
    return hashlib.sha1("\u0001".join(str(p) for p in parts).encode()).hexdigest()[:16]


# 营销日历里一个日子的编号：事项@年份（同一年两次的第二次带 b），某国单独确认的再加 .国家代码；或自己加的 c_…
CAL_KEY = re.compile(r"[a-z][a-z0-9-]{1,40}@20\d\d[b-d]?(?:\.[A-Z]{2})?|c_[0-9a-f]{16}")
CAL_ID = re.compile(r"[a-z][a-z0-9-]{1,40}|c_[0-9a-f]{16}")
CAL_TYPES = ("mine", "factory", "cutoff")     # 自己加的、工厂停工、货代截单


def _real_day(text):
    if not isinstance(text, str) or not re.fullmatch(r"20\d\d-\d\d-\d\d", text):
        return False
    try:
        datetime.strptime(text, "%Y-%m-%d")
    except ValueError:
        return False
    return True


def _norm(text):
    return re.sub(r"[\W_]+", "", str(text or "").casefold())


# ———————————————————————————— 时区和相对时间 ————————————————————————————
def zone(name):
    """时区名 → tzinfo；不认识的返回 None。"""
    if not name or not ZoneInfo:
        return None
    try:
        return ZoneInfo(name)
    except Exception:
        return None


def here_zone(name=None):
    """本机时区：测试时指定名字，平时用系统当前时区。"""
    return zone(name) or datetime.now().astimezone().tzinfo


def customer_zone(rec):
    """按号码推算的客户时区。返回（tzinfo 或 None，时区名，是否有多个时区）。"""
    names = []
    for z in (rec or {}).get("zones") or []:
        if isinstance(z, (list, tuple)) and len(z) == 2 and isinstance(z[1], str) and z[1] not in names:
            names.append(z[1])
    if not names:
        return None, "", False
    return zone(names[0]), names[0], len(names) > 1


def dt_of(ms, tz):
    return datetime.fromtimestamp(ms / 1000, tz)


def ms_of(dt):
    return int(dt.timestamp() * 1000)


def day_of(ms, tz):
    return dt_of(ms, tz).strftime("%Y-%m-%d")


def describe_time(ms, tz, guess=False, label="本机"):
    """给模型看的消息时间：发送方当地的日期、星期、时刻。"""
    d = dt_of(ms, tz)
    week = "一二三四五六日"[d.weekday()]
    return d.strftime("%Y-%m-%d %H:%M") + " 周" + week + "（" + label + ("，按号码推算" if guess else "") + "）"


NUM = {"a": 1, "an": 1, "one": 1, "two": 2, "three": 3, "une": 1, "un": 1, "deux": 2, "trois": 3,
       "moja": 1, "mbili": 2, "tatu": 3, "一": 1, "两": 2, "二": 2, "三": 3, "半": 0.5}
WEEKDAYS = {}
for i, words in enumerate((("monday", "lundi", "jumatatu", "一"), ("tuesday", "mardi", "jumanne", "二"),
                           ("wednesday", "mercredi", "jumatano", "三"), ("thursday", "jeudi", "alhamisi", "四"),
                           ("friday", "vendredi", "ijumaa", "五"), ("saturday", "samedi", "jumamosi", "六"),
                           ("sunday", "dimanche", "jumapili", "日", "天"))):
    for w in words:
        WEEKDAYS[w] = i
MONTHS = {}
for i, words in enumerate((("jan", "january", "janvier", "januari"), ("feb", "february", "février", "fevrier", "februari"),
                           ("mar", "march", "mars", "machi"), ("apr", "april", "avril", "aprili"),
                           ("may", "mai", "mei"), ("jun", "june", "juin", "juni"), ("jul", "july", "juillet", "julai"),
                           ("aug", "august", "août", "aout", "agosti"), ("sep", "sept", "september", "septembre", "septemba"),
                           ("oct", "october", "octobre", "oktoba"), ("nov", "november", "novembre", "novemba"),
                           ("dec", "december", "décembre", "decembre", "desemba")), 1):
    for w in words:
        MONTHS[w] = i
MONTH_WORDS = "|".join(sorted(MONTHS, key=len, reverse=True))
WD_LATIN = "monday|tuesday|wednesday|thursday|friday|saturday|sunday|lundi|mardi|mercredi|jeudi|vendredi|samedi|" \
           "dimanche|jumatatu|jumanne|jumatano|alhamisi|ijumaa|jumamosi|jumapili"
AFTER = re.compile(r"\bafter\b|apr[eè]s|baada ya|之后|以后|过了|后再", re.I)


def _num(word):
    word = (word or "").strip().lower()
    if word.isdigit():
        return int(word)
    return NUM.get(word)


def resolve(text, base):
    """把一句里的时间说法换成日期（按 base：原消息发出时发送方当地的时间）。

    返回 {date, time, window, exact, ambiguous, why}。看不出时间返回 None。
    只认常见说法（英、法、斯瓦希里、中文），认不准的标 ambiguous，交给你确认，不猜。
    """
    if not text:
        return None
    s = text.lower()
    out = {"date": None, "time": "", "window": "", "exact": None, "ambiguous": False, "why": ""}

    # 1. 「一小时后」「in 2 hours」：精确到分钟
    m = (re.search(r"\bin\s+(\d{1,2}|an?|one|two|three)\s+(?:hours?|hrs?)\b", s)
         or re.search(r"\bdans\s+(\d{1,2}|une|deux|trois)\s+heures?\b", s)
         or re.search(r"\bbaada ya\s+saa\s+(\d{1,2}|moja|mbili|tatu)\b", s)
         or re.search(r"(\d{1,2}|一|两|二|三|半)\s*个?\s*(?:小时|钟头)(?:后|之后|以内|内)", s))
    if m and _num(m.group(1)):
        exact = base + timedelta(hours=_num(m.group(1)))
        out.update(date=exact.date(), time=exact.strftime("%H:%M"), exact=exact)
        return out
    m = re.search(r"\bin\s+(\d{1,3})\s+min(?:ute)?s?\b", s) or re.search(r"(\d{1,3})\s*分钟(?:后|之后|内)", s)
    if m:
        exact = base + timedelta(minutes=int(m.group(1)))
        out.update(date=exact.date(), time=exact.strftime("%H:%M"), exact=exact)
        return out

    # 2. 日期
    day = None
    m = re.search(r"\b(20\d\d)-(\d{1,2})-(\d{1,2})\b", s)
    if m:
        try:
            day = datetime(int(m.group(1)), int(m.group(2)), int(m.group(3))).date()
        except ValueError:
            day = None
    if day is None:
        m = re.search(r"(\d{1,2})\s*月\s*(\d{1,2})\s*[日号號]", s) or \
            re.search(r"\b(" + MONTH_WORDS + r")\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b", s) or \
            re.search(r"\b(\d{1,2})(?:st|nd|rd|th|er)?\s+(?:of\s+)?(" + MONTH_WORDS + r")\b", s)
        if m:
            a, b = m.group(1), m.group(2)
            month, dd = (int(a), int(b)) if a.isdigit() and b.isdigit() else \
                (MONTHS[a], int(b)) if not a.isdigit() else (MONTHS[b], int(a))
            for year in (base.year, base.year + 1):
                try:
                    cand = datetime(year, month, dd).date()
                except ValueError:
                    cand = None
                if cand and cand >= base.date() - timedelta(days=1):
                    day = cand
                    break
    if day is None:
        for words, delta in ((r"day after tomorrow|apr[eè]s[- ]demain|\bkeshokutwa\b|后天", 2),
                             (r"\btomorrow\b|\btmrw?\b|\bdemain\b|\bkesho\b|明天|明日", 1),
                             (r"\btoday\b|\btonight\b|aujourd'?hui|\bce soir\b|\bleo\b|今天|今日|今晚", 0)):
            if re.search(words, s):
                day = base.date() + timedelta(days=delta)
                break
    if day is None:
        m = re.search(r"\bin\s+(\d{1,2}|two|three)\s+days\b", s) or re.search(r"\bdans\s+(\d{1,2}|deux|trois)\s+jours\b", s) \
            or re.search(r"(\d{1,2}|两|三)\s*天(?:后|之后)", s)
        if m and _num(m.group(1)):
            day = base.date() + timedelta(days=_num(m.group(1)))
    if day is None:
        nxt = False
        m = re.search(r"(下个?|下下个?)?(?:周|星期|礼拜)([一二三四五六日天])", s)
        if m:
            wd, nxt = WEEKDAYS[m.group(2)], bool(m.group(1))
        else:
            m = re.search(r"\b(next\s+)?(" + WD_LATIN + r")\b(\s+prochain|\s+ijayo)?", s)
            wd = WEEKDAYS[m.group(2)] if m else None
            nxt = bool(m and (m.group(1) or m.group(3)))
        if wd is not None:
            today = base.date()
            if nxt:
                monday = today - timedelta(days=today.weekday()) + timedelta(days=7)
                day = monday + timedelta(days=wd)
            else:
                ahead = (wd - today.weekday()) % 7
                if ahead == 0:
                    out["ambiguous"], out["why"] = True, "说的是星期几，不确定是今天还是下周"
                    ahead = 7
                day = today + timedelta(days=ahead)
    if day is None:
        # 「下月 5 日」「the 5th of next month」：月份说清了，日期是确定的
        m = re.search(r"下个?月\s*(\d{1,2})\s*[日号號]", s) or \
            re.search(r"\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?next month\b", s) or \
            re.search(r"\bnext month\s+(?:on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\b", s) or \
            re.search(r"\ble\s+(\d{1,2})\s+du mois prochain\b", s) or re.search(r"\btarehe\s+(\d{1,2})\s+mwezi ujao\b", s)
        if m and 1 <= int(m.group(1)) <= 31:
            first = (base.replace(day=1) + timedelta(days=32)).replace(day=1)
            try:
                day = first.replace(day=int(m.group(1))).date()
            except ValueError:
                day = None
    if day is None:
        m = re.search(r"(?:\bthe\s+|\b)(\d{1,2})(?:st|nd|rd|th)\b", s) or re.search(r"(?<!月)(?<!\d)(\d{1,2})\s*[号號日](?!本)", s) \
            or re.search(r"\b(?:le\s+)(\d{1,2})\b", s) or re.search(r"\btarehe\s+(\d{1,2})\b", s)
        if m and 1 <= int(m.group(1)) <= 31:
            dd = int(m.group(1))
            month, year = base.month, base.year
            for _ in range(3):
                try:
                    cand = datetime(year, month, dd).date()
                    if cand >= base.date():
                        day = cand
                        break
                except ValueError:
                    pass
                month, year = (1, year + 1) if month == 12 else (month + 1, year)
            if day:
                out["ambiguous"], out["why"] = True, "只说了几号，月份要核对"

    # 3. 月份或时间窗口（采购窗口、「下个月」）
    if day is None:
        win = None
        if re.search(r"next month|le mois prochain|mwezi ujao|下个?月", s):
            win = (base.replace(day=1) + timedelta(days=32)).strftime("%Y-%m")
        elif re.search(r"this month|ce mois|mwezi huu|本月|这个月|月底|end of (?:the )?month|fin du mois", s):
            win = base.strftime("%Y-%m")
        else:
            m = re.search(r"\b(?:in\s+|en\s+|mwezi wa\s+)?(" + MONTH_WORDS + r")\b(?!\s*\d)", s) or \
                re.search(r"(?<!\d)(\d{1,2})\s*月(?!\s*\d)", s)
            if m:
                word = m.group(1)
                month = int(word) if word.isdigit() else MONTHS.get(word)
                if month and 1 <= month <= 12 and not (word in ("may", "mar", "mai") and not re.search(r"\bin\s+" + word, s)):
                    year = base.year + (1 if month < base.month else 0)
                    win = "%04d-%02d" % (year, month)
        if win:
            out["window"] = win
            return out

    # 4. 时刻
    hhmm = ""
    m = re.search(r"\b([01]?\d|2[0-3])[:h]([0-5]\d)\b", s)
    if m:
        hhmm = "%02d:%s" % (int(m.group(1)), m.group(2))
    else:
        m = re.search(r"\b(1[0-2]|0?[1-9])\s*(am|pm)\b", s)
        if m:
            h = int(m.group(1)) % 12 + (12 if m.group(2) == "pm" else 0)
            hhmm = "%02d:00" % h
        else:
            m = re.search(r"(上午|早上|中午|下午|晚上)?\s*(\d{1,2})\s*[点點](半|(\d{1,2})分?)?", s)
            if m and int(m.group(2)) <= 23:
                h = int(m.group(2))
                if m.group(1) in ("下午", "晚上") and h < 12:
                    h += 12
                mm = 30 if m.group(3) == "半" else int(m.group(4) or 0)
                hhmm = "%02d:%02d" % (h, min(mm, 59))
    if day is None and hhmm:
        day = base.date()
        h, mi = map(int, hhmm.split(":"))
        if (h, mi) <= (base.hour, base.minute):
            day += timedelta(days=1)
    if day is None:
        return None
    out["date"], out["time"] = day, hhmm
    return out


def schedule(found, tz, cfg=CONFIG):
    """约定日期 → 截止和提醒（毫秒）。有时刻：到点算逾期，提前 30 分钟提醒；只有日期：当天 9:00 提醒，当天结束才逾期。"""
    if not found or not found.get("date"):
        return 0, 0
    if found.get("exact"):
        due = ms_of(found["exact"])
        return due, due - cfg["remindBefore"] * MINUTE
    d = found["date"]
    if found.get("time"):
        h, mi = map(int, found["time"].split(":"))
        due = ms_of(datetime(d.year, d.month, d.day, h, mi, tzinfo=tz))
        return due, due - cfg["remindBefore"] * MINUTE
    end = ms_of(datetime(d.year, d.month, d.day, tzinfo=tz) + timedelta(days=1)) - 1
    remind = ms_of(datetime(d.year, d.month, d.day, cfg["remindHour"], tzinfo=tz))
    return end, remind


# ———————————————————————————— 金额 ————————————————————————————
def money(value, allow_zero=True):
    """金额字符串 → Decimal（最多 4 位小数）。不合规返回 None，空白返回 None（不当 0）。"""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        value = str(value)
    if not isinstance(value, str):
        return None
    value = value.replace(",", "").strip()
    if not AMOUNT.fullmatch(value):
        return None
    try:
        d = Decimal(value)
    except InvalidOperation:
        return None
    if d < 0 or (d == 0 and not allow_zero):
        return None
    return d


def money_text(d):
    return format(d.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP), "f") if d is not None else ""


# ———————————————————————————— 存取 ————————————————————————————
TABLES = ("wb_tasks", "wb_quotes", "wb_talks", "wb_costs", "wb_intent", "wb_revive")


class Store:
    """工作台记录。和长期记忆共用一个 SQLite 连接和锁。每条记录有 rev：旧版本提交会被拒，不覆盖别处的修改。"""

    def __init__(self, mem, here=None):
        self.db, self.lock, self.clock = mem.db, mem.lock, mem.clock
        self.here = here_zone(here)
        with self.lock:
            self.backup = self._backup_once(mem)
            for table in TABLES:
                self.db.execute("CREATE TABLE IF NOT EXISTS %s (account TEXT NOT NULL, chat TEXT NOT NULL, id TEXT NOT NULL, "
                                "state TEXT NOT NULL DEFAULT '', doc TEXT NOT NULL, updated INTEGER NOT NULL, "
                                "PRIMARY KEY (account, id))" % table)
                self.db.execute("CREATE INDEX IF NOT EXISTS %s_chat ON %s (account, chat)" % (table, table))
            self.db.execute("CREATE TABLE IF NOT EXISTS wb_log (account TEXT NOT NULL, day TEXT NOT NULL, kind TEXT NOT NULL, "
                            "chat TEXT NOT NULL, ref TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL, "
                            "PRIMARY KEY (account, day, kind, chat, ref))")
            self.db.execute("CREATE TABLE IF NOT EXISTS wb_meta (account TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, "
                            "PRIMARY KEY (account, key))")
            self.db.execute("INSERT INTO meta (key, value) VALUES ('wb_schema', '1') ON CONFLICT(key) DO NOTHING")

    def _backup_once(self, mem):
        """第一次启用工作台、建新表之前，把整个 memory.sqlite3 备份一份（同一文件夹，只有你能读）。
        之后再启动不重复备份。新表只是追加，旧表一点不改；备份失败也不影响原有功能，只在日志里记一笔。"""
        if self.db.execute("SELECT value FROM meta WHERE key = 'wb_schema'").fetchone():
            return ""
        path = getattr(mem, "path", None)
        if not path or not Path(path).exists():
            return ""
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        backup = Path(path).with_name(Path(path).stem + ".backup-before-1.22.0-" + stamp + ".sqlite3")
        try:
            dest = sqlite3.connect(str(backup))
            try:
                self.db.backup(dest)
            finally:
                dest.close()
            os.chmod(backup, 0o600)
            self.db.execute("INSERT INTO meta (key, value) VALUES ('wb_backup', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                            (backup.name,))
            return backup.name
        except (OSError, sqlite3.Error) as err:
            print("工作台启用前的备份没做成：%s" % type(err).__name__, file=sys.stderr)
            return ""

    # 通用
    def get(self, table, account, rid):
        with self.lock:
            row = self.db.execute("SELECT doc FROM %s WHERE account = ? AND id = ?" % table, (account, rid)).fetchone()
        return json.loads(row[0]) if row else None

    def list(self, table, account, chat=None):
        with self.lock:
            if chat:
                rows = self.db.execute("SELECT doc FROM %s WHERE account = ? AND chat = ?" % table, (account, chat)).fetchall()
            else:
                rows = self.db.execute("SELECT doc FROM %s WHERE account = ?" % table, (account,)).fetchall()
        return [json.loads(r[0]) for r in rows]

    def put(self, table, account, doc, expect=None):
        """存一条。expect 是你编辑时看到的版本号：期间别处改过就拒绝，原输入留在页面上。"""
        with self.lock:
            self.db.execute("BEGIN IMMEDIATE")
            try:
                row = self.db.execute("SELECT doc FROM %s WHERE account = ? AND id = ?" % table,
                                      (account, doc["id"])).fetchone()
                rev = json.loads(row[0]).get("rev", 0) if row else 0
                if expect is not None and rev != expect:
                    raise Problem("这条记录在别处改过了（可能是另一个页面），请核对后再保存。你刚才填的内容还在。")
                doc = dict(doc, rev=rev + 1, updated=self.clock())
                self.db.execute("INSERT INTO %s (account, chat, id, state, doc, updated) VALUES (?, ?, ?, ?, ?, ?) "
                                "ON CONFLICT(account, id) DO UPDATE SET chat = excluded.chat, state = excluded.state, "
                                "doc = excluded.doc, updated = excluded.updated" % table,
                                (account, doc.get("chat", ""), doc["id"], doc.get("state", ""),
                                 json.dumps(doc, ensure_ascii=False, separators=(",", ":")), doc["updated"]))
                self.db.execute("COMMIT")
            except BaseException:
                self.db.execute("ROLLBACK")
                raise
        return doc

    def delete(self, table, account, rid):
        with self.lock:
            self.db.execute("DELETE FROM %s WHERE account = ? AND id = ?" % table, (account, rid))

    def log(self, account, day, kind, chat, ref="", at=0):
        with self.lock:
            self.db.execute("INSERT INTO wb_log (account, day, kind, chat, ref, at) VALUES (?, ?, ?, ?, ?, ?) "
                            "ON CONFLICT DO NOTHING", (account, day, kind, chat, ref, at or self.clock()))

    def unlog(self, account, kind, chat, ref):
        with self.lock:
            self.db.execute("DELETE FROM wb_log WHERE account = ? AND kind = ? AND chat = ? AND ref = ?",
                            (account, kind, chat, ref))

    def logs(self, account, start, end):
        with self.lock:
            rows = self.db.execute("SELECT day, kind, chat, ref, at FROM wb_log WHERE account = ? AND day >= ? AND day <= ?",
                                   (account, start, end)).fetchall()
        return [{"day": d, "kind": k, "chat": c, "ref": r, "at": a} for d, k, c, r, a in rows]

    def meta(self, account, key, default=None):
        with self.lock:
            row = self.db.execute("SELECT value FROM wb_meta WHERE account = ? AND key = ?", (account, key)).fetchone()
        return json.loads(row[0]) if row else default

    def set_meta(self, account, key, value):
        with self.lock:
            self.db.execute("INSERT INTO wb_meta (account, key, value) VALUES (?, ?, ?) "
                            "ON CONFLICT(account, key) DO UPDATE SET value = excluded.value",
                            (account, key, json.dumps(value, ensure_ascii=False)))

    def day(self, ms=None):
        return day_of(ms if ms is not None else self.clock(), self.here)


# ———————————————————————————— 双方承诺 ————————————————————————————
TASK_STATES = ("open", "nodate", "confirm", "done", "cancelled", "history")
TASK_STATE_LABELS = {"open": "进行中", "nodate": "待补日期", "confirm": "待确认", "done": "已完成", "cancelled": "已取消",
                     "history": "历史待核实"}
TASK_KINDS = ("promise", "contact", "condition")
LIVE = ("open", "nodate", "confirm", "history")


def task_view(t, now):
    """给页面看的状态：逾期、今天、提醒到了没。"""
    t = dict(t)
    t["overdue"] = t["state"] == "open" and bool(t.get("due")) and now > t["due"]
    t["remindNow"] = t["state"] == "open" and bool(t.get("remind")) and t["remind"] <= now
    return t


def build_task(owner, kind, action, line, when, rec, here, now, model_date="", model_time="", window="",
               condition="", source="ai", cfg=CONFIG):
    """一条承诺：用原消息发出时发送方当地的时间解释「明天」「周五」。时区不明、多时区或说法有歧义的标「待确认」。"""
    if owner == "me":
        tz, tz_name, multi, guess = here, "", False, False
    else:
        tz, tz_name, multi = customer_zone(rec)
        guess = True
    t = line["t"] if line else now
    why = []
    found = None
    if when and line and when.casefold() in line["text"].casefold():
        found = resolve(when, dt_of(t, tz or here))
    elif when:
        why.append("时间说法和原话对不上")
    if not found and (model_date or window):
        # 模型给了日期但本机认不出原话的说法：不采用，作为建议日期交给你确认
        try:
            d = datetime.strptime(model_date, "%Y-%m-%d").date() if model_date and DATE.fullmatch(model_date) else None
        except ValueError:
            d = None
        found = {"date": d, "time": model_time if model_time and CLOCK.fullmatch(model_time) else "",
                 "window": window if window and MONTH.fullmatch(window) else "", "exact": None,
                 "ambiguous": True, "why": "AI 推算的日期，原话里没有明确说法"}
    if found and found.get("ambiguous"):
        why.append(found["why"])
    if owner == "customer" and found and found.get("date"):
        if tz is None:
            why.append("客户时区不明")
        elif multi:
            # 一个号码对应几个时区：几个时区里原消息的日期不同，就不能确定「明天」是哪天
            names = [z[1] for z in rec.get("zones") or [] if isinstance(z, (list, tuple)) and len(z) == 2]
            days = {day_of(t, zone(n) or tz) for n in names}
            if len(days) > 1:
                why.append("这个号码的国家有几个时区，日期要核对")
    if kind == "contact" and found and found.get("date") and when and AFTER.search(when) and not found.get("exact"):
        found = dict(found, date=found["date"] + timedelta(days=1), time="")     # 「5 日后再联系」→ 最早 6 日
    due, remind = schedule(found, tz or here, cfg) if found and found.get("date") else (0, 0)
    if condition or kind == "condition":
        state = "confirm"
        why.append("有前提：" + condition if condition else "有前提条件")
    elif why:
        state = "confirm"
    elif due:
        state = "open"
    elif found and found.get("window"):
        state = "confirm"
        why.append("只说了大概时间")
    else:
        state = "nodate" if kind == "promise" else "confirm"
    if state == "open" and due and now - due > cfg["historyDays"] * DAY:
        state = "history"
    return {
        "owner": owner, "kind": kind, "action": action, "quote": (line["text"][:160] if line else ""),
        "msg": {"id": line["id"], "t": line["t"]} if line else None, "when": when,
        "due": due, "remind": remind, "dueKind": ("time" if found and (found.get("time") or found.get("exact")) else
                                                  "date" if due else "window" if found and found.get("window") else ""),
        "day": found["date"].isoformat() if found and found.get("date") else "",
        "time": (found.get("time") or "") if found else "", "window": (found.get("window") or "") if found else "",
        "tz": tz_name if owner == "customer" else "", "tzGuess": guess and bool(tz_name),
        "state": state, "why": "；".join(dict.fromkeys(w for w in why if w)), "condition": condition,
        "source": source, "confirmed": source == "manual", "locked": False, "newer": [], "history": [],
        "created": now, "doneAt": 0,
    }


def same_task(a, b):
    """同一件事：同一责任方、同类，动作说法一样（去掉标点、空格、大小写）。"""
    return a["owner"] == b["owner"] and a["kind"] == b["kind"] and _norm(a["action"])[:12] == _norm(b["action"])[:12]


# ———————————————————————————— 当前购买意向 ————————————————————————————
SIGNALS = ("vehicle", "quantity", "config", "port", "price", "budget", "inspect", "pi", "payment", "date", "month",
           "cancel", "delay")
SIGNAL_LABELS = {"vehicle": "明确车型", "quantity": "明确数量", "config": "明确配置", "port": "目的港或交付地",
                 "price": "询问具体价格或运费", "budget": "明确预算或还价", "inspect": "要求验车或视频看车",
                 "pi": "索要形式发票", "payment": "确认付款安排或定金计划", "date": "具体采购或付款日期",
                 "month": "明确采购月份", "cancel": "明确取消采购", "delay": "明确延期"}
NEWS = {"pi": "刚索要形式发票", "inspect": "刚要求视频看车", "payment": "开始谈付款", "budget": "给出预算或还价",
        "price": "开始问价", "date": "说了采购日期", "month": "说了采购月份", "quantity": "说了数量",
        "vehicle": "说了车型", "config": "说了配置", "port": "说了目的港"}
DIMENSIONS = (("need", ("vehicle", "quantity", "config", "port")), ("price", ("price", "budget")),
              ("deal", ("inspect", "pi", "payment")), ("time", ("date", "month")))
BRANDS = r"howo|sinotruk|shacman|sitrak|faw|dongfeng|foton|beiben|hongyan|camc|man|volvo|scania|mercedes|benz|isuzu"
AXLES = r"[468]\s*[x×*]\s*[24]"
TYPES = (("dump", r"dump|tipper|benne|tipa|自卸"), ("tractor", r"tractor|prime mover|head|tracteur|牵引|车头"),
         ("mixer", r"mixer|malaxeur|搅拌"), ("cargo", r"cargo|lorry|camion plateau|载货|货车"),
         ("tanker", r"tank|citerne|罐"), ("trailer", r"trailer|remorque|挂"))


def deal_key(label):
    """采购事项的归类：品牌 + 驱动 + 车型类别。认不出就按名字。"""
    s = (label or "").lower()
    if not s.strip():
        return "main"
    parts = []
    m = re.search(BRANDS, s)
    if m:
        parts.append({"sinotruk": "howo", "sitrak": "howo", "benz": "mercedes"}.get(m.group(0), m.group(0)))
    m = re.search(AXLES, s)
    if m:
        parts.append(re.sub(r"\s|[×*]", "x", m.group(0)).replace("xx", "x"))
    for name, rx in TYPES:
        if re.search(rx, s):
            parts.append(name)
            break
    return "-".join(parts) if parts else (_norm(s)[:16] or "main")


def _merge_deal(keys, key):
    """同一辆车不同说法：已有「howo-8x4-dump」时「howo-dump」归进去；只有一个在谈的就归给它。"""
    if key in keys or key == "main":
        return key
    mine = set(key.split("-"))
    for k in keys:
        if k != "main" and (mine <= set(k.split("-")) or set(k.split("-")) <= mine):
            return k
    return key


def score_deal(evidence, now, cfg=CONFIG, today=""):
    """按计分表算一个采购需求的分。同一项只算一次；采购日期过期又没被付款证实的不加分。返回（基础分，分项，最近一次实质表达）。"""
    pts, caps = cfg["intent"], cfg["intentCaps"]
    kinds = {}
    for e in evidence:
        if not e.get("ignored"):
            kinds.setdefault(e["kind"], []).append(e)

    def live(k):
        if k not in kinds:
            return False
        if k == "date":
            return "payment" in kinds or any(not e.get("on") or e["on"] >= today for e in kinds[k])
        if k == "month":
            return any(not e.get("window") or e["window"] >= today[:7] for e in kinds[k])
        return True
    parts = {
        "need": min(sum(pts[k] for k in ("vehicle", "quantity", "config", "port") if live(k)), caps["need"]),
        "price": min(sum(pts[k] for k in ("price", "budget") if live(k)), caps["price"]),
        # 验车、视频看车、形式发票三选一，只算一次
        "deal": min((pts["inspect"] if live("inspect") or live("pi") else 0) + (pts["payment"] if live("payment") else 0),
                    caps["deal"]),
        "time": min(pts["date"] if live("date") else pts["month"] if live("month") else 0, caps["time"]),
    }
    last = max((e["t"] for e in evidence if not e.get("ignored") and e["kind"] not in ("cancel", "delay")), default=0)
    return sum(parts.values()), parts, last


def recency(last, now, cfg=CONFIG):
    if not last:
        return 0
    days = (now - last) / DAY
    return cfg["intent"]["recent7"] if days <= 7 else cfg["intent"]["recent14"] if days <= 14 else 0


def intent_view(doc, now, today, stage="", cfg=CONFIG):
    """一位客户的意向：每个采购需求一份，列表用最高的有效意向并附车型。"""
    doc = doc or {}
    evidence = doc.get("evidence") or []
    deals = doc.get("deals") or {}
    lock = doc.get("lock")
    out = []
    for key in sorted({e.get("deal", "main") for e in evidence} | set(deals)):
        meta = deals.get(key) or {}
        since = meta.get("since", 0)
        ev = [e for e in evidence if e.get("deal", "main") == key and e["t"] >= since]
        base, parts, last = score_deal(ev, now, cfg, today)
        recent = recency(last, now, cfg)
        parts = dict(parts, recent=recent)
        state = meta.get("state", "open")
        if state == "paused" and meta.get("until") and meta["until"] < today:
            state = "open"
        hist = [h for h in doc.get("history") or [] if h.get("deal") == key]
        change = hist[-1] if hist else None
        missing = [SIGNAL_LABELS[k] for dim, keys in DIMENSIONS for k in keys
                   if k not in ("month", "pi") and not any(e["kind"] == k and not e.get("ignored") for e in ev)]
        out.append({"deal": key, "label": meta.get("label") or (key if key != "main" else ""), "base": base,
                    "score": base + recent, "parts": parts, "last": last, "state": state, "until": meta.get("until", ""),
                    "change": change, "missing": missing[:6],
                    "evidence": sorted(ev, key=lambda e: e["t"], reverse=True)[:30]})
    live = [d for d in out if d["state"] == "open" and (d["base"] or d["last"])]
    best = max(live, key=lambda d: (d["score"], d["last"]), default=None)
    analyzed = bool(doc.get("analyzed"))
    status = "won" if stage in ("已下单", "已发货") else "locked" if lock else "scored" if best else \
        "paused" if any(d["state"] == "paused" for d in out) else "closed" if out and all(d["state"] == "closed" for d in out) else \
        "none" if analyzed else "unknown"
    score = lock["score"] if lock else best["score"] if best else None
    change = best["change"] if best and best.get("change") and now - best["change"]["at"] <= 7 * DAY else None
    return {"status": status, "score": score, "deal": best["deal"] if best else "", "label": best["label"] if best else "",
            "change": change, "lock": lock, "deals": out, "at": doc.get("at", 0), "review": bool(doc.get("review"))}


# ———————————————————————————— 报价 ————————————————————————————
QUOTE_STATES = ("review", "draft", "sent", "superseded", "expired", "accepted", "lost")
QUOTE_STATE_LABELS = {"review": "待核对", "draft": "草稿", "sent": "已发", "superseded": "已替代", "expired": "已过期",
                      "accepted": "已接受", "lost": "未成交"}
TERMS = ("EXW", "FOB", "FCA", "CFR", "CIF", "CPT", "CIP", "DAP", "DDP")
PUBLIC_QUOTE = ("vehicle", "brand", "config", "drive", "qty", "currency", "lines", "total", "extras", "discount",
                "terms", "port", "payment", "lead", "valid")
TALK_KINDS = ("budget", "counter", "rival", "final")
TALK_LABELS = {"budget": "客户预算", "counter": "客户还价", "rival": "同行报价", "final": "最终确认价"}


def quote_state(q, today):
    """已发的报价过了有效期显示「已过期」（记录本身不改，方便你复制后重新核价）。"""
    if q["state"] == "sent" and q.get("valid") and q["valid"] < today:
        return "expired"
    return q["state"]


def quote_label(q):
    """侧栏和列表上的一行：V2 · CIF · USD 25,000/台。"""
    parts = ["V%d" % q.get("version", 1)]
    if q.get("terms"):
        parts.append(q["terms"])
    unit = q["lines"][0]["unit"] if q.get("lines") else ""
    amount = q.get("total") or unit
    if amount:
        d = money(amount)
        text = "{:,.2f}".format(d).rstrip("0").rstrip(".") if d is not None else amount
        parts.append((q.get("currency") or "") + " " + text + ("/台" if not q.get("total") and unit else "（整单）"))
    return " · ".join(p.strip() for p in parts if p.strip())


def public_quote(q, today):
    """对客字段：可以出现在侧栏和「复制对客报价」里。内部核算不在报价记录里，另存 wb_costs。"""
    out = {k: q.get(k) for k in ("id", "chat", "deal", "dealLabel", "option", "version", "rev", "created", "sentAt",
                                 "acceptedAt", "primary", "source") if k in q}
    out.update({k: q.get(k) for k in PUBLIC_QUOTE})
    out["state"] = quote_state(q, today)
    out["label"] = quote_label(q)
    return out


def clean_quote_fields(req, partial=False):
    """核对对客报价的字段。金额用十进制字符串，空白就是没填，不当 0。"""
    out = {}
    for k in ("vehicle", "brand", "config", "port", "payment", "lead"):
        if k in req or not partial:
            out[k] = _clean(req.get(k), 80)
    if "drive" in req or not partial:
        out["drive"] = req.get("drive") if req.get("drive") in ("左舵", "右舵") else ""
    if "terms" in req or not partial:
        terms = str(req.get("terms") or "").upper().strip()
        out["terms"] = terms if terms in TERMS else ""
    if "currency" in req or not partial:
        cur = str(req.get("currency") or "").upper().strip()
        out["currency"] = cur if CURRENCY.fullmatch(cur) else ""
    if "qty" in req or not partial:
        qty = req.get("qty")
        out["qty"] = int(qty) if isinstance(qty, int) and 0 < qty <= 9999 else \
            int(qty) if isinstance(qty, str) and qty.isdigit() and 0 < int(qty) <= 9999 else 0
    if "lines" in req or not partial:
        lines = []
        for line in (req.get("lines") or [])[:10]:
            if not isinstance(line, dict):
                raise Problem("报价明细格式不对。")
            unit = money(line.get("unit"))
            qty = line.get("qty")
            qty = int(qty) if isinstance(qty, (int, str)) and str(qty).isdigit() and 0 < int(qty) <= 9999 else 0
            if line.get("unit") not in (None, "") and unit is None:
                raise Problem("单价只能填数字，最多 4 位小数。")
            lines.append({"label": _clean(line.get("label"), 60), "unit": format(unit, "f") if unit is not None else "",
                          "qty": qty})
        out["lines"] = lines
    if "total" in req or not partial:
        total = money(req.get("total"))
        if req.get("total") not in (None, "") and total is None:
            raise Problem("整单价只能填数字。")
        out["total"] = format(total, "f") if total is not None else ""
    if "extras" in req or not partial:
        extras = []
        for x in (req.get("extras") or [])[:8]:
            amt = money((x or {}).get("amount"))
            if amt is None:
                raise Problem("另收费用请填金额。")
            extras.append({"label": _clean(x.get("label"), 40), "amount": format(amt, "f")})
        out["extras"] = extras
    if "discount" in req or not partial:
        disc = money(req.get("discount"))
        if req.get("discount") not in (None, "") and disc is None:
            raise Problem("折扣只能填金额。")
        out["discount"] = format(disc, "f") if disc is not None else ""
    if "valid" in req or not partial:
        valid = req.get("valid") or ""
        out["valid"] = valid if isinstance(valid, str) and DATE.fullmatch(valid) else ""
    return out


def client_text(q):
    """「复制对客报价」：只按允许的字段拼，不读内部核算。"""
    lines = []
    head = " ".join(x for x in (q.get("brand"), q.get("vehicle")) if x)
    if q.get("config"):
        head += (" · " if head else "") + q["config"]
    if q.get("drive"):
        head += (" · " if head else "") + {"左舵": "LHD", "右舵": "RHD"}[q["drive"]]
    if head:
        lines.append(head)
    cur = q.get("currency") or ""
    for line in q.get("lines") or []:
        if line.get("unit"):
            qty = line.get("qty") or q.get("qty") or 0
            lines.append((line.get("label") or "Unit price") + ": " + cur + " " + _fmt(line["unit"]) +
                         (" x " + str(qty) if qty else ""))
    for x in q.get("extras") or []:
        lines.append((x.get("label") or "Other charges") + ": " + cur + " " + _fmt(x["amount"]))
    if q.get("discount"):
        lines.append("Discount: -" + cur + " " + _fmt(q["discount"]))
    if q.get("total"):
        lines.append("Total: " + cur + " " + _fmt(q["total"]))
    if q.get("qty") and not q.get("lines"):
        lines.append("Quantity: " + str(q["qty"]))
    if q.get("terms"):
        lines.append("Terms: " + q["terms"] + (" " + q["port"] if q.get("port") else ""))
    elif q.get("port"):
        lines.append("Port: " + q["port"])
    if q.get("payment"):
        lines.append("Payment: " + q["payment"])
    if q.get("lead"):
        lines.append("Delivery: " + q["lead"])
    if q.get("valid"):
        lines.append("Valid until: " + q["valid"])
    return "\n".join(lines)


def _fmt(amount):
    d = money(amount)
    return "{:,.2f}".format(d) if d is not None else str(amount)


# ———————————————————————————— 内部核算（只在工作台） ————————————————————————————
COST_PER = ("unit", "order")
COST_PAYER = ("me", "customer")
COST_STATE = ("known", "todo", "na")


def clean_costs(req):
    lines = []
    for line in (req.get("lines") or [])[:20]:
        if not isinstance(line, dict):
            raise Problem("成本明细格式不对。")
        state = line.get("state") if line.get("state") in COST_STATE else "known"
        amt = money(line.get("amount"))
        if state == "known" and amt is None:
            raise Problem("「" + (_clean(line.get("label"), 20) or "成本") + "」标了已知，请填金额，或改成待补 / 不适用。")
        cur = str(line.get("currency") or "").upper()
        lines.append({"label": _clean(line.get("label"), 40), "amount": format(amt, "f") if amt is not None else "",
                      "currency": cur if CURRENCY.fullmatch(cur) else "",
                      "per": line.get("per") if line.get("per") in COST_PER else "unit",
                      "payer": line.get("payer") if line.get("payer") in COST_PAYER else "me", "state": state})
    fx = req.get("fx") or {}
    rate = str(fx.get("rate") or "").strip()
    out_fx = None
    if rate:
        if not RATE.fullmatch(rate) or Decimal(rate) <= 0:
            raise Problem("汇率只能填正数，例如 7.20。")
        base, quote = str(fx.get("base") or "").upper(), str(fx.get("quote") or "").upper()
        if not (CURRENCY.fullmatch(base) and CURRENCY.fullmatch(quote)) or base == quote:
            raise Problem("汇率要写清两种币种，例如 1 USD = 7.20 CNY。")
        out_fx = {"base": base, "quote": quote, "rate": rate,
                  "date": fx.get("date") if isinstance(fx.get("date"), str) and DATE.fullmatch(fx["date"]) else ""}
    floor = money(req.get("floor"))
    if req.get("floor") not in (None, "") and floor is None:
        raise Problem("底价只能填金额。")
    return {"lines": lines, "fx": out_fx, "floor": format(floor, "f") if floor is not None else "",
            "floorPer": req.get("floorPer") if req.get("floorPer") in COST_PER else "unit",
            "note": _clean(req.get("note"), 500)}


# ———————————————————————————— 沉睡激活 ————————————————————————————
REVIVE_KINDS = {"window": "采购窗口已到", "quote": "报价后沉默", "serious": "曾认真询价", "repurchase": "老客户复购"}
REVIVE_ORDER = ("window", "quote", "serious", "repurchase")
FRENCH = {"科特迪瓦", "塞内加尔", "马里", "布基纳法索", "几内亚", "贝宁", "多哥", "尼日尔", "喀麦隆", "加蓬", "刚果（布）", "刚果（金）",
          "乍得", "中非", "马达加斯加", "吉布提", "毛里塔尼亚", "布隆迪", "卢旺达", "科摩罗"}
STOP_STAGES = ("不是买家",)


def revive_hint(kind, fields, quote_expired=False):
    """推荐原因后面的一句联系切入点（中文，给你看的）。不编新货、降价、库存、船期。"""
    vehicle = fields.get("vehicle") or fields.get("brand") or ""
    if kind == "quote":
        return ("他问过" + (vehicle or "车价") + "，旧价已过期。先确认目的港和需求是否有变化" if quote_expired else
                "报过价后一直没回。先问问对报价还有什么顾虑")
    if kind == "window":
        return "上次提到这个时间采购，可以先核对计划是否有变"
    if kind == "repurchase":
        return "上次买过" + (vehicle or "车") + "，先了解使用情况"
    return "上次关注" + (vehicle or "具体车型") + "，可以先问是否还在找这款车"


OPENERS = {
    "en": "Hi{name}, this is {who}Yuanqi Trucks. Last time we talked about {topic}. Are you still looking for it? "
          "I'm happy to check the details for you again.",
    "fr": "Bonjour{name}, c'est {who}Yuanqi Trucks. La dernière fois, nous avons parlé de {topic}. "
          "Cherchez-vous toujours ce camion ? Je peux revérifier les détails pour vous.",
    "sw": "Habari{name}, ni {who}Yuanqi Trucks. Mara ya mwisho tuliongea kuhusu {topic}. "
          "Bado unatafuta gari hili? Naweza kukuangalizia tena maelezo.",
}


def opener(lang, name, fields):
    """一句和历史需求有关的问候，你复制后自己决定发不发。不提价格、库存、船期、优惠。"""
    code = {"英语": "en", "法语": "fr", "斯瓦希里语": "sw"}.get(lang, "en")
    topic = " ".join(x for x in (fields.get("brand"), fields.get("vehicle")) if x) or \
        {"en": "the trucks", "fr": "les camions", "sw": "malori"}[code]
    if fields.get("port") and code == "en":
        topic += " for " + fields["port"]
    name = " " + name.split()[0] if name and not re.search(r"\d", name) else ""
    # 个人版写「Emma from」；同事版不写名字，同事复制前可以自己加
    who = (edition.SELLER + {"en": " from ", "fr": " de ", "sw": " kutoka "}[code]) if edition.SELLER else ""
    return {"lang": code, "text": OPENERS[code].format(name=name, topic=topic, who=who)}


# ———————————————————————————— 和客户资料拼在一起 ————————————————————————————
PAID = re.compile(r"\b(?:paid|have paid|has been paid|payment (?:is )?(?:done|made|sent)|transferred|sent the money|"
                  r"j'ai pay[ée]|paiement (?:fait|effectu[ée])|nimelipa|nimetuma pesa|imelipwa)\b|已付|已经付|付过了|打款了|转账了", re.I)
ATTACH = {"[视频]": re.compile(r"video|视频|vidéo|vidio"), "[文件]": re.compile(r"\bpi\b|invoice|proforma|发票|报价单|合同|文件|"
                                                                            r"catalog|spec|配置表|document"),
          "[图片]": re.compile(r"photo|picture|image|pic|照片|图片|图")}


def _line_dt(line, tz):
    return dt_of(line["t"], tz)


class Bench:
    """工作台的业务规则。Book（crm.py）在锁外调用这里；chats 是 customers.json 里的客户资料。"""

    def __init__(self, mem, here=None, cfg=CONFIG):
        self.store = Store(mem, here)
        self.mem = mem
        self.cfg = cfg

    @property
    def here(self):
        return self.store.here

    def today(self, now):
        return day_of(now, self.here)

    # —— AI 分析结果进来 ——
    def ingest(self, account, chat, rec, found, lines, mode, mem_rev, now):
        """记忆分析顺带找到的承诺、意向依据、报价。重复同步、重启、重新分析都不会重复建。"""
        found = found or {}
        self._ingest_tasks(account, chat, rec, found.get("tasks") or [], mem_rev, now)
        self._ingest_signals(account, chat, rec, found.get("signals") or [], mode, mem_rev, now, analyzed=True)
        self._ingest_offers(account, chat, found.get("offers") or [], mem_rev, now)
        self._hints(account, chat, lines or [], now)

    def _ingest_tasks(self, account, chat, rec, items, mem_rev, now):
        st = self.store
        existing = st.list("wb_tasks", account, chat)
        seen = {}
        for item in items:
            line = item["line"]
            t = build_task(item["owner"], item["kind"], item["action"], line, item.get("when", ""), rec, self.here, now,
                           item.get("date", ""), item.get("time", ""), item.get("window", ""), item.get("condition", ""),
                           cfg=self.cfg)
            # 改期：找到原来那件，改日期、留历史，只提醒新日期一次
            if item.get("replaces"):
                old = next((x for x in existing if x["state"] in LIVE and x["owner"] == t["owner"] and
                            _norm(x["action"])[:8] == _norm(item["replaces"])[:8]), None)
                if old:
                    self._reschedule_ai(account, old, t, line, now)
                    continue
            slot = (line["id"], t["owner"], t["day"])
            seen[slot] = seen.get(slot, 0) + 1
            rid = _key(account, chat, line["id"], t["owner"], t["day"], seen[slot])
            cur = st.get("wb_tasks", account, rid)
            if cur:
                continue                         # 同一条消息已经建过（重新分析、重复同步）
            again = next((x for x in existing if x["state"] in LIVE and same_task(x, t) and
                          (x.get("msg") or {}).get("id") != line["id"]), None)
            if again:
                # 对话里再次确认同一件事：更新依据；原来没日期、这次有了，补上（人工锁定的只提示有新说法）
                again = copy.deepcopy(again)
                if again.get("locked"):
                    again["newer"] = (again.get("newer") or [])[-4:] + [{"text": t["quote"], "t": line["t"], "day": t["day"]}]
                else:
                    again["history"].append({"op": "again", "at": now, "quote": t["quote"], "t": line["t"]})
                    if not again.get("due") and t["due"]:
                        again.update({k: t[k] for k in ("due", "remind", "dueKind", "day", "time", "tz", "tzGuess")})
                        again["state"] = t["state"]
                st.put("wb_tasks", account, again)
                continue
            doc = dict(t, id=rid, chat=chat, aiRev=mem_rev)
            st.put("wb_tasks", account, doc)
            existing.append(doc)

    def _reschedule_ai(self, account, old, new, line, now):
        old = copy.deepcopy(old)
        if old.get("locked"):
            old["newer"] = (old.get("newer") or [])[-4:] + [{"text": new["quote"], "t": line["t"], "day": new["day"]}]
        else:
            old["history"].append({"op": "reschedule", "at": now, "from": old.get("day") or old.get("window") or "",
                                   "fromTime": old.get("time", ""), "to": new["day"] or new["window"], "toTime": new["time"],
                                   "quote": new["quote"], "t": line["t"], "by": "ai"})
            old.update({k: new[k] for k in ("due", "remind", "dueKind", "day", "time", "window", "tz", "tzGuess")})
            old["state"] = new["state"] if new["state"] != "history" else "open"
            if new["why"]:
                old["why"] = new["why"]
        self.store.put("wb_tasks", account, old)

    def _hints(self, account, chat, lines, now):
        """「可能已完成」只是提示：客户说已付款、我发了附件。由你确认，不自动销项。"""
        tasks = [x for x in self.store.list("wb_tasks", account, chat) if x["state"] in ("open", "nodate")]
        if not tasks:
            return
        for line in lines:
            hits = []
            if line["role"] == "customer" and PAID.search(line["text"]):
                hits = [x for x in tasks if x["owner"] == "customer" and re.search(r"付|定金|款|pay|deposit", x["action"], re.I)]
            elif line["role"] == "sales":
                tag = next((k for k in ATTACH if line["text"].startswith(k)), None)
                if tag:
                    hits = [x for x in tasks if x["owner"] == "me" and ATTACH[tag].search(x["action"].lower())]
            for x in hits:
                if x.get("created", 0) <= line["t"] + HOUR and not x.get("maybe"):
                    x = dict(x, maybe={"t": line["t"], "text": line["text"][:80]})
                    self.store.put("wb_tasks", account, x)

    def _ingest_signals(self, account, chat, rec, items, mode, mem_rev, now, analyzed=False):
        st = self.store
        rid = "intent:" + chat
        doc = st.get("wb_intent", account, rid) or {"id": rid, "chat": chat, "evidence": [], "history": [], "deals": {},
                                                     "lock": None, "ignored": []}
        doc = copy.deepcopy(doc)
        today = self.today(now)
        tz, _, _ = customer_zone(rec)
        before = {d["deal"]: d["base"] for d in intent_view(doc, now, today, cfg=self.cfg)["deals"]}
        added = []
        for s in items:
            line = s["line"]
            keys = set(doc["deals"]) | {e.get("deal", "main") for e in doc["evidence"]}
            key = _merge_deal(keys, deal_key(s.get("deal", "")))
            if key not in doc["deals"] and key != "main":
                doc["deals"][key] = {"label": _clean(s.get("deal"), 40), "state": "open", "at": line["t"]}
            eid = _key(line["id"], s["kind"], key)
            if eid in doc["ignored"] or any(e["id"] == eid for e in doc["evidence"]):
                continue
            e = {"id": eid, "kind": s["kind"], "deal": key, "text": _clean(s.get("text"), 40),
                 "quote": line["text"][:160], "t": line["t"], "msg": line["id"], "source": "ai", "aiRev": mem_rev}
            if s["kind"] in ("date", "month", "delay"):
                found = resolve(s.get("when") or line["text"], dt_of(line["t"], tz or self.here)) \
                    if (s.get("when") or "").casefold() in line["text"].casefold() else None
                if found and found.get("date"):
                    e["on"] = found["date"].isoformat()
                    if s["kind"] == "month":
                        e["kind"] = "date"
                elif found and found.get("window"):
                    e["window"] = found["window"]
                    if s["kind"] == "date":
                        e["kind"] = "month"
                elif s["kind"] in ("date", "month"):
                    e["kind"] = "month" if s["kind"] == "month" else "date"
            meta = doc["deals"].setdefault(key, {"label": "", "state": "open", "at": line["t"]})
            # 晚转好的旧语音：之后客户又有更新的表示，就不能拿以前的取消、延期盖掉现在的状态
            newer = any(x["t"] > line["t"] and x.get("deal", "main") == key and not x.get("ignored") and
                        x["kind"] in ("vehicle", "quantity", "price", "payment", "date", "month") for x in doc["evidence"])
            if e["kind"] in ("cancel", "delay") and newer:
                pass
            elif e["kind"] == "cancel":
                meta.update(state="closed", closedAt=line["t"])
            elif e["kind"] == "delay":
                meta.update(state="paused", until=e.get("on") or ((e.get("window") or "") + "-31" if e.get("window") else ""))
            elif meta.get("state") == "closed" and e["kind"] in ("vehicle", "quantity", "price") and \
                    line["t"] > meta.get("closedAt", 0):
                meta.update(state="open", since=line["t"])           # 取消后又来新需求：新一轮重新判断
            doc["evidence"].append(e)
            added.append(e)
        doc["evidence"] = sorted(doc["evidence"], key=lambda e: e["t"])[-120:]
        if analyzed:
            doc["analyzed"] = True
        doc["at"] = now
        if added:
            if doc.get("lock"):
                doc["review"] = True
            after = intent_view(doc, now, today, cfg=self.cfg)["deals"]
            for d in after:
                prev = before.get(d["deal"], 0)
                if d["base"] != prev:
                    newest = sorted((e for e in added if e["deal"] == d["deal"]), key=lambda e: e["t"])
                    kinds = [e["kind"] for e in newest if e["kind"] in NEWS]
                    reason = NEWS[kinds[-1]] if kinds else "新依据"
                    doc["history"].append({"at": now, "deal": d["deal"], "base": d["base"], "delta": d["base"] - prev,
                                           "reason": reason, "first": d["deal"] not in before or not prev,
                                           "why": "补录历史" if mode == "init" else ""})
            doc["history"] = doc["history"][-40:]
        st.put("wb_intent", account, doc)

    def _ingest_offers(self, account, chat, items, mem_rev, now):
        st = self.store
        for o in items:
            line = o["line"]
            if o["who"] == "me":
                rid = _key(account, chat, "offer", line["id"], o["amount"])
                if st.get("wb_quotes", account, rid):
                    continue
                per = o.get("per") if o.get("per") in ("unit", "total") else ""
                qty = o.get("qty") if isinstance(o.get("qty"), int) else 0
                doc = {"id": rid, "chat": chat, "state": "review", "deal": deal_key(o.get("item")),
                       "dealLabel": _clean(o.get("item"), 60), "option": "A", "version": 0, "vehicle": _clean(o.get("item"), 80),
                       "brand": "", "config": "", "drive": "", "qty": qty, "currency": o.get("currency") or "",
                       "lines": [{"label": "", "unit": o["amount"], "qty": qty}] if per == "unit" else [],
                       "total": o["amount"] if per == "total" else "", "extras": [], "discount": "",
                       "terms": o.get("terms") if o.get("terms") in TERMS else "", "port": _clean(o.get("port"), 60),
                       "payment": "", "lead": "", "valid": "", "created": now, "aiRev": mem_rev,
                       "source": {"from": "ai", "quote": line["text"][:160], "t": line["t"], "msg": line["id"]},
                       "check": [w for w, bad in (("币种不清", not o.get("currency")), ("单价还是总价不清", not per)) if bad],
                       "history": []}
                if not per:
                    doc["raw"] = o["amount"]
                st.put("wb_quotes", account, doc)
            else:
                kind = {"customer": "counter", "rival": "rival"}.get(o["who"], "counter")
                if o.get("kind") in TALK_KINDS:
                    kind = o["kind"]
                rid = _key(account, chat, "talk", line["id"], kind, o["amount"])
                if st.get("wb_talks", account, rid):
                    continue
                st.put("wb_talks", account, {
                    "id": rid, "chat": chat, "state": "ai", "kind": kind, "deal": deal_key(o.get("item")),
                    "amount": o["amount"], "currency": o.get("currency") or "", "per": o.get("per") or "",
                    "qty": o.get("qty") if isinstance(o.get("qty"), int) else 0,
                    "terms": o.get("terms") if o.get("terms") in TERMS else "", "text": _clean(o.get("item"), 60),
                    "quote": line["text"][:160], "t": line["t"], "msg": line["id"], "aiRev": mem_rev, "source": "ai"})

    def forget_ai(self, account, chat, after_rev=None):
        """撤销或清除 AI 记忆时：删掉依赖这些记忆的未确认 AI 建议。你手记或确认过的都保留。"""
        st = self.store
        newer = (lambda d: True) if after_rev is None else (lambda d: d.get("aiRev", 0) > after_rev)
        removed = 0
        for t in st.list("wb_tasks", account, chat):
            if t.get("source") == "ai" and not t.get("confirmed") and not t.get("locked") and t["state"] in LIVE and newer(t):
                st.delete("wb_tasks", account, t["id"])
                removed += 1
        for q in st.list("wb_quotes", account, chat):
            if q["state"] == "review" and newer(q):
                st.delete("wb_quotes", account, q["id"])
                removed += 1
        for x in st.list("wb_talks", account, chat):
            if x.get("source") == "ai" and x.get("state") == "ai" and newer(x):
                st.delete("wb_talks", account, x["id"])
                removed += 1
        doc = st.get("wb_intent", account, "intent:" + chat)
        if doc:
            keep = [e for e in doc["evidence"] if e.get("source") != "ai" or e.get("confirmed") or not newer(e)]
            removed += len(doc["evidence"]) - len(keep)
            doc = dict(doc, evidence=keep)
            if after_rev is None:
                doc["analyzed"] = False
                doc["history"] = [h for h in doc["history"] if h.get("manual")]
            st.put("wb_intent", account, doc)
        return removed

    def forget_msgs(self, account, chat, ids):
        """语音转写更正后：依据是这几条消息、你还没确认的 AI 建议先删掉，再按新文字识别。"""
        st = self.store
        for t in st.list("wb_tasks", account, chat):
            if t.get("source") == "ai" and not t.get("confirmed") and not t.get("locked") and (t.get("msg") or {}).get("id") in ids:
                st.delete("wb_tasks", account, t["id"])
        for x in st.list("wb_talks", account, chat):
            if x.get("source") == "ai" and x.get("state") == "ai" and x.get("msg") in ids:
                st.delete("wb_talks", account, x["id"])
        doc = st.get("wb_intent", account, "intent:" + chat)
        if doc:
            keep = [e for e in doc["evidence"] if e.get("msg") not in ids or e.get("source") != "ai" or e.get("confirmed")]
            if len(keep) != len(doc["evidence"]):
                st.put("wb_intent", account, dict(doc, evidence=keep))

    # —— 你在侧栏或看板上操作承诺 ——
    def task_op(self, account, chat, rec, req, now):
        st = self.store
        op = req.get("op")
        if op == "add":
            owner = req.get("owner") if req.get("owner") in ("me", "customer") else None
            # 约定类型用 taskKind（kind 是接口里区分「约定 / 报价 / 意向」的字段）
            kind = req.get("taskKind") if req.get("taskKind") in TASK_KINDS else "promise"
            action = _clean(req.get("action"), 60)
            if not owner or not action:
                raise Problem("请写清谁做、做什么。")
            t = build_task(owner, kind, action, None, "", rec, self.here, now, source="manual", cfg=self.cfg)
            self._set_when(t, req, rec, now)
            t["state"] = "open" if t["due"] else "nodate" if kind == "promise" else "confirm"
            t["why"] = "" if t["due"] else t["why"]
            t["condition"] = _clean(req.get("condition"), 60)
            if t["condition"]:
                t["state"] = "confirm"
                t["why"] = "有前提：" + t["condition"]
            doc = dict(t, id=_key(account, chat, "manual", action, now), chat=chat, aiRev=0)
            return st.put("wb_tasks", account, doc)
        t = st.get("wb_tasks", account, req.get("id") if isinstance(req.get("id"), str) else "")
        if not t or t["chat"] != chat:
            raise Problem("这条约定已经不在了，请刷新。")
        expect = req.get("rev") if isinstance(req.get("rev"), int) else None
        t = copy.deepcopy(t)
        hist = t.setdefault("history", [])
        if op == "done":
            if t["state"] not in LIVE:
                raise Problem("这条已经处理过了。")
            hist.append({"op": "done", "at": now, "prev": t["state"]})
            t.update(state="done", doneAt=now, confirmed=True, maybe=None)
            st.log(account, self.today(now), "done", chat, t["id"], now)
        elif op == "cancel":
            if t["state"] not in LIVE:
                raise Problem("这条已经处理过了。")
            hist.append({"op": "cancel", "at": now, "prev": t["state"], "note": _clean(req.get("note"), 60)})
            t.update(state="cancelled", confirmed=True)
        elif op == "ignore":
            # AI 识别错了：留个记录（不显示），之后重新分析也不再加回来
            hist.append({"op": "ignore", "at": now, "prev": t["state"]})
            t.update(state="cancelled", ignored=True, confirmed=True)
        elif op == "undo":
            last = next((h for h in reversed(hist) if h["op"] in ("done", "cancel", "ignore")), None)
            if not last or t["state"] not in ("done", "cancelled"):
                raise Problem("没有可以撤销的操作。")
            hist.append({"op": "undo", "at": now, "undid": last["op"]})
            t.update(state=last.get("prev") or "open", doneAt=0, ignored=False)
            st.unlog(account, "done", chat, t["id"])
        elif op == "confirm":
            t["confirmed"] = True
            if t["state"] == "confirm" and t.get("due"):
                t["state"], t["why"] = "open", ""
            elif t["state"] == "history":
                t["state"] = "open"
            hist.append({"op": "confirm", "at": now})
        elif op in ("reschedule", "setdate", "edit"):
            before = (t.get("day") or t.get("window") or "", t.get("time", ""))
            if op == "edit":
                if req.get("action"):
                    t["action"] = _clean(req["action"], 60)
                if req.get("owner") in ("me", "customer"):
                    t["owner"] = req["owner"]
            if any(k in req for k in ("day", "time", "window")):
                self._set_when(t, req, rec, now)
            if t.get("due") and t["state"] in ("nodate", "confirm", "history"):
                t["state"], t["why"] = "open", ""
            t.update(confirmed=True, locked=True, newer=[])
            hist.append({"op": "reschedule" if op != "edit" else "edit", "at": now, "from": before[0], "fromTime": before[1],
                         "to": t.get("day") or t.get("window") or "", "toTime": t.get("time", ""), "by": "manual"})
        elif op == "snooze":
            # 稍后提醒：只改提醒时间，约定日期不变
            minutes = req.get("minutes")
            if not isinstance(minutes, int) or not 5 <= minutes <= 7 * 24 * 60:
                raise Problem("稍后提醒的时间不对。")
            t["remind"] = now + minutes * MINUTE
            hist.append({"op": "snooze", "at": now, "to": t["remind"]})
        else:
            raise Problem("请求格式错误。")
        return st.put("wb_tasks", account, t, expect)

    def _set_when(self, t, req, rec, now):
        day, hhmm, window = req.get("day") or "", req.get("time") or "", req.get("window") or ""
        if day and not DATE.fullmatch(day) or hhmm and not CLOCK.fullmatch(hhmm) or window and not MONTH.fullmatch(window):
            raise Problem("日期或时间格式不对。")
        if t["owner"] == "customer":
            tz, name, _ = customer_zone(rec)
            if req.get("tz") == "here" or not tz:
                tz, name = self.here, ""
        else:
            tz, name = self.here, ""
        if day:
            d = datetime.strptime(day, "%Y-%m-%d").date()
            t["due"], t["remind"] = schedule({"date": d, "time": hhmm, "exact": None}, tz, self.cfg)
            t.update(day=day, time=hhmm, window="", dueKind="time" if hhmm else "date", tz=name, tzGuess=bool(name))
        elif window:
            t.update(due=0, remind=0, day="", time="", window=window, dueKind="window")
        else:
            t.update(due=0, remind=0, day="", time="", window="", dueKind="")

    # —— 意向分：纠正、忽略、锁定 ——
    def intent_op(self, account, chat, req, now):
        st = self.store
        rid = "intent:" + chat
        doc = copy.deepcopy(st.get("wb_intent", account, rid) or {"id": rid, "chat": chat, "evidence": [], "history": [],
                                                                     "deals": {}, "lock": None, "ignored": []})
        op = req.get("op")
        if op == "lock":
            score = req.get("score")
            reason = _clean(req.get("reason"), 60)
            if not isinstance(score, int) or not 0 <= score <= 100 or not reason:
                raise Problem("请填 0–100 的分数和原因。")
            doc["lock"] = {"score": score, "reason": reason, "at": now}
            doc["review"] = False
        elif op == "unlock":
            doc["lock"] = None
            doc["review"] = False
        elif op in ("ignore", "restore"):
            e = next((x for x in doc["evidence"] if x["id"] == req.get("id")), None)
            if not e:
                raise Problem("这条依据已经不在了，请刷新。")
            e["ignored"] = op == "ignore"
            if op == "ignore" and e["id"] not in doc["ignored"]:
                doc["ignored"].append(e["id"])
            elif op == "restore":
                doc["ignored"] = [x for x in doc["ignored"] if x != e["id"]]
            doc["history"].append({"at": now, "deal": e.get("deal", "main"), "manual": True, "delta": 0,
                                   "reason": ("忽略" if op == "ignore" else "恢复") + "依据：" + SIGNAL_LABELS.get(e["kind"], ""),
                                   "base": None})
        elif op == "add":
            kind = req.get("kind")
            if kind not in SIGNALS:
                raise Problem("请选择依据类型。")
            text = _clean(req.get("text"), 60)
            key = deal_key(req.get("deal", "")) if req.get("deal") else "main"
            e = {"id": _key("manual", chat, kind, now), "kind": kind, "deal": key, "text": text or SIGNAL_LABELS[kind],
                 "quote": text, "t": now, "msg": "", "source": "manual", "confirmed": True}
            if kind == "date" and isinstance(req.get("on"), str) and DATE.fullmatch(req["on"]):
                e["on"] = req["on"]
            doc["evidence"].append(e)
        elif op == "reviewed":
            doc["review"] = False
        elif op == "deal":
            key = req.get("deal") if isinstance(req.get("deal"), str) else ""
            meta = doc["deals"].setdefault(key or "main", {"label": "", "state": "open", "at": now})
            if "label" in req:
                meta["label"] = _clean(req.get("label"), 40)
            if req.get("state") in ("open", "closed", "paused"):
                meta["state"] = req["state"]
                if req["state"] == "paused":
                    until = req.get("until") or ""
                    meta["until"] = until if DATE.fullmatch(until) else ""
                if req["state"] == "open":
                    meta["since"] = now if req.get("fresh") else meta.get("since", 0)
        else:
            raise Problem("请求格式错误。")
        expect = req.get("rev") if isinstance(req.get("rev"), int) else None
        return st.put("wb_intent", account, doc, expect)

    # —— 报价 ——
    def quote_op(self, account, chat, req, now):
        st = self.store
        op = req.get("op")
        today = self.today(now)
        if op == "add":
            fields = clean_quote_fields(req.get("quote") or {})
            if not (fields["total"] or any(x["unit"] for x in fields["lines"])):
                raise Problem("请至少填一个单价或整单价。")
            if not fields["currency"]:
                raise Problem("请选币种，没写币种的报价不能存档。")
            deal = deal_key(req.get("deal") or fields["vehicle"])
            option = req.get("option") if isinstance(req.get("option"), str) and re.fullmatch(r"[A-Z]", req["option"]) else "A"
            same = [q for q in st.list("wb_quotes", account, chat) if q["deal"] == deal and q.get("option") == option
                    and q["state"] != "review"]
            doc = dict(fields, id=_key(account, chat, "quote", now, deal, option), chat=chat, deal=deal,
                       dealLabel=_clean(req.get("dealLabel") or fields["vehicle"], 60), option=option,
                       version=max((q.get("version", 0) for q in same), default=0) + 1, state="draft", created=now,
                       source={"from": "manual"}, history=[], primary=not same and not any(
                           q.get("primary") for q in st.list("wb_quotes", account, chat) if q["deal"] == deal))
            doc = st.put("wb_quotes", account, doc)
            if req.get("send"):
                return self.quote_op(account, chat, {"op": "send", "id": doc["id"], "rev": doc["rev"]}, now)
            return doc
        q = st.get("wb_quotes", account, req.get("id") if isinstance(req.get("id"), str) else "")
        if not q or q["chat"] != chat:
            raise Problem("这份报价已经不在了，请刷新。")
        expect = req.get("rev") if isinstance(req.get("rev"), int) else None
        q = copy.deepcopy(q)
        hist = q.setdefault("history", [])
        if op == "edit":
            if q["state"] not in ("review", "draft"):
                raise Problem("已发出的版本不能改，请「复制为新版本」后修改。")
            q.update(clean_quote_fields(req.get("quote") or {}, partial=True))
            hist.append({"op": "edit", "at": now})
        elif op == "confirm":
            # 待核对 → 草稿（或直接记为已发）：必须有币种和金额
            if q["state"] != "review":
                raise Problem("这份不是待核对的报价。")
            q.update(clean_quote_fields(req.get("quote") or {}, partial=True))
            if not q.get("currency") or not (q.get("total") or any(x.get("unit") for x in q.get("lines") or [])):
                raise Problem("币种、单价或总价还不清楚，请补全后再存档。")
            same = [x for x in st.list("wb_quotes", account, chat) if x["deal"] == q["deal"] and x.get("option") == q.get("option")
                    and x["state"] != "review"]
            q["version"] = max((x.get("version", 0) for x in same), default=0) + 1
            q["primary"] = not any(x.get("primary") for x in st.list("wb_quotes", account, chat) if x["deal"] == q["deal"])
            q["state"] = "draft"
            q.pop("check", None)
            q.pop("raw", None)
            hist.append({"op": "confirm", "at": now})
            q = st.put("wb_quotes", account, q, expect)
            if req.get("send"):
                return self.quote_op(account, chat, {"op": "send", "id": q["id"], "rev": q["rev"],
                                                     "at": q["source"].get("t")}, now)
            return q
        elif op == "ignore":
            if q["state"] != "review":
                raise Problem("只有待核对的报价可以忽略。")
            st.delete("wb_quotes", account, q["id"])
            return {"id": q["id"], "deleted": True}
        elif op == "delete":
            if q["state"] not in ("draft", "review"):
                raise Problem("已发出的报价保留备查，不能删除，可以标「未成交」。")
            st.delete("wb_quotes", account, q["id"])
            return {"id": q["id"], "deleted": True}
        elif op == "copy":
            same = [x for x in st.list("wb_quotes", account, chat) if x["deal"] == q["deal"] and x.get("option") == q.get("option")
                    and x["state"] != "review"]
            new = {k: copy.deepcopy(q[k]) for k in PUBLIC_QUOTE if k in q}
            new.update(id=_key(account, chat, "copy", q["id"], now), chat=chat, deal=q["deal"], dealLabel=q.get("dealLabel", ""),
                       option=q.get("option", "A"), version=max(x.get("version", 0) for x in same) + 1, state="draft",
                       created=now, source={"from": "copy", "of": q["id"]}, history=[], primary=False,
                       recheck=quote_state(q, today) == "expired")
            if req.get("option") and re.fullmatch(r"[A-Z]", str(req["option"])):
                new["option"] = req["option"]
                new["version"] = 1 + max((x.get("version", 0) for x in st.list("wb_quotes", account, chat)
                                          if x["deal"] == q["deal"] and x.get("option") == req["option"]), default=0)
            if req.get("costs"):
                costs = st.get("wb_costs", account, "costs:" + q["id"])
                if costs:
                    st.put("wb_costs", account, dict(copy.deepcopy(costs), id="costs:" + new["id"], chat=chat))
            return st.put("wb_quotes", account, new)
        elif op == "send":
            # 你确认已经发给客户：同一方案里旧的已发版本被替代
            if q["state"] not in ("draft",):
                raise Problem("只有草稿可以记为已发。")
            at = req.get("at") if _int(req.get("at")) and req["at"] <= now else now
            for x in st.list("wb_quotes", account, chat):
                if x["id"] != q["id"] and x["deal"] == q["deal"] and x.get("option") == q.get("option") and x["state"] == "sent":
                    x = dict(x, state="superseded", history=x.get("history", []) + [{"op": "superseded", "at": now, "by": q["id"]}])
                    st.put("wb_quotes", account, x)
            q.update(state="sent", sentAt=at)
            hist.append({"op": "send", "at": now})
            st.log(account, day_of(at, self.here), "quote", chat, q["id"], at)
        elif op == "accept":
            if q["state"] not in ("sent", "draft"):
                raise Problem("只有已发的报价可以标为客户已接受。")
            q.update(state="accepted", acceptedAt=now)
            hist.append({"op": "accept", "at": now})
        elif op == "lost":
            if q["state"] in ("accepted",):
                raise Problem("已接受的报价不能标未成交，请先撤销。")
            hist.append({"op": "lost", "at": now, "prev": q["state"]})
            q["state"] = "lost"
        elif op == "reopen":
            last = next((h for h in reversed(hist) if h["op"] in ("lost", "accept")), None)
            if q["state"] not in ("lost", "accepted"):
                raise Problem("没有可以撤销的操作。")
            q["state"] = (last or {}).get("prev") or "sent"
            hist.append({"op": "reopen", "at": now})
        elif op == "primary":
            for x in st.list("wb_quotes", account, chat):
                if x["deal"] == q["deal"] and x.get("primary") and x["id"] != q["id"]:
                    st.put("wb_quotes", account, dict(x, primary=False))
            q["primary"] = True
        else:
            raise Problem("请求格式错误。")
        return st.put("wb_quotes", account, q, expect)

    def talk_op(self, account, chat, req, now):
        st = self.store
        if req.get("op") == "add":
            kind = req.get("kind") if req.get("kind") in TALK_KINDS else None
            amount = money(req.get("amount"))
            cur = str(req.get("currency") or "").upper()
            if not kind or amount is None:
                raise Problem("请选类型并填金额。")
            per = req.get("per") if req.get("per") in ("unit", "total") else ""
            doc = {"id": _key(account, chat, "talk", now), "chat": chat, "state": "manual", "kind": kind,
                   "deal": deal_key(req.get("deal") or ""), "amount": format(amount, "f"),
                   "currency": cur if CURRENCY.fullmatch(cur) else "", "per": per,
                   "qty": req.get("qty") if isinstance(req.get("qty"), int) and 0 < req["qty"] < 10000 else 0,
                   "terms": str(req.get("terms") or "").upper() if str(req.get("terms") or "").upper() in TERMS else "",
                   "text": _clean(req.get("text"), 80), "quote": "", "t": now, "msg": "", "source": "manual"}
            return st.put("wb_talks", account, doc)
        x = st.get("wb_talks", account, req.get("id") if isinstance(req.get("id"), str) else "")
        if not x or x["chat"] != chat:
            raise Problem("这条记录已经不在了，请刷新。")
        if req.get("op") == "delete":
            st.delete("wb_talks", account, x["id"])
            return {"id": x["id"], "deleted": True}
        if req.get("op") == "confirm":
            return st.put("wb_talks", account, dict(x, state="manual"))
        raise Problem("请求格式错误。")

    def costs_get(self, account, qid):
        return self.store.get("wb_costs", account, "costs:" + qid)

    def costs_all(self, account):
        return {c["id"][6:]: c for c in self.store.list("wb_costs", account)}

    def costs_set(self, account, chat, qid, req):
        q = self.store.get("wb_quotes", account, qid)
        if not q or q["chat"] != chat:
            raise Problem("这份报价已经不在了，请刷新。")
        doc = dict(clean_costs(req), id="costs:" + qid, chat=chat, quote=qid)
        expect = req.get("rev") if isinstance(req.get("rev"), int) else None
        return self.store.put("wb_costs", account, doc, expect)

    # —— 沉睡激活 ——
    def revive_op(self, account, chat, req, now):
        st = self.store
        rid = "revive:" + chat
        doc = copy.deepcopy(st.get("wb_revive", account, rid) or {"id": rid, "chat": chat, "attempts": [], "back": [],
                                                                    "log": []})
        op = req.get("op")
        if op == "snooze":
            days = req.get("days")
            until = req.get("until") or ""
            if isinstance(days, int) and 1 <= days <= 365:
                doc["snooze"] = self.today(now + days * DAY)
            elif DATE.fullmatch(until):
                doc["snooze"] = until
            else:
                raise Problem("延后时间不对。")
        elif op == "never":
            doc["never"] = True
        elif op == "dnd":
            doc["dnd"] = True
        elif op == "restore":
            for k in ("never", "dnd", "snooze"):
                doc.pop(k, None)
        elif op == "attempt":
            doc["attempts"].append({"at": now, "src": "manual"})
            doc.pop("cand", None)
        else:
            raise Problem("请求格式错误。")
        doc["log"] = (doc.get("log") or [])[-20:] + [{"op": op, "at": now}]
        return st.put("wb_revive", account, doc)

    # —— 同步时的记账：今日复盘的「已回复」，激活的尝试、回复、恢复采购意向 ——
    def on_sync(self, account, chats, synced, now, candidates=None):
        st = self.store
        for chat, rec in chats.items():
            at = _int(rec.get("replyAt"))
            if at:
                st.log(account, day_of(at, self.here), "reply", chat, "", at)
        revive = {d["chat"]: d for d in st.list("wb_revive", account)}
        intents = {d["chat"]: d for d in st.list("wb_intent", account)}
        cands = {c["chat"]: c for c in (candidates or [])}
        for chat, rec in chats.items():
            doc = revive.get(chat)
            cand = cands.get(chat)
            if not doc and not cand:
                continue
            doc = copy.deepcopy(doc or {"id": "revive:" + chat, "chat": chat, "attempts": [], "back": [], "log": []})
            before = json.dumps(doc, sort_keys=True)
            out = _int(rec.get("outManual"))
            last_in = _int(rec.get("lastIn"))
            if cand and not doc.get("cand"):
                doc["cand"] = {"at": now, "kind": cand["kind"]}
            c = doc.get("cand")
            if c:
                if out > c["at"]:
                    doc["attempts"].append({"at": out, "src": "auto", "kind": c["kind"]})
                    doc.pop("cand", None)
                elif last_in > c["at"]:
                    doc["back"].append({"at": last_in, "kind": c["kind"]})       # 你联系之前客户主动回来了
                    doc.pop("cand", None)
                elif not cand and now - c["at"] > 30 * DAY:
                    doc.pop("cand", None)
            ev = (intents.get(chat) or {}).get("evidence") or []
            for a in doc["attempts"]:
                if not a.get("replied") and last_in > a["at"]:
                    a["replied"] = last_in
                if not a.get("resumed"):
                    hit = min((e["t"] for e in ev if e["t"] > a["at"] and not e.get("ignored") and
                               e["kind"] in ("vehicle", "quantity", "price", "budget", "inspect", "pi", "payment", "date")),
                              default=0)
                    if hit:
                        a["resumed"] = hit
            doc["attempts"] = doc["attempts"][-20:]
            doc["back"] = doc["back"][-20:]
            if json.dumps(doc, sort_keys=True) != before:
                st.put("wb_revive", account, doc)

    def revive_candidates(self, account, chats, synced, now, rows_follow, lights=None):
        """谁值得重新联系：只在本机能核实的历史客户里挑，排除的写明原因。"""
        cfg = self.cfg["revive"]
        today = self.today(now)
        st = self.store
        tasks = {}
        for t in st.list("wb_tasks", account):
            if t["state"] in LIVE:
                tasks.setdefault(t["chat"], []).append(t)
        quotes = {}
        for q in st.list("wb_quotes", account):
            if q["state"] != "review":
                quotes.setdefault(q["chat"], []).append(q)
        talks = {}
        for x in st.list("wb_talks", account):
            talks.setdefault(x["chat"], []).append(x)
        revive = {d["chat"]: d for d in st.list("wb_revive", account)}
        intents = {d["chat"]: d for d in st.list("wb_intent", account)}
        out, excluded = [], []
        for chat, rec in chats.items():
            if rec.get("hidden"):
                continue
            ai = rec.get("ai") or {}
            stage = ai.get("stage", "")
            fields = {k: v for k, v in (ai.get("fields") or {}).items() if v}
            rv = revive.get(chat) or {}
            last_in, last_out = _int(rec.get("lastIn")), _int(rec.get("lastOut"))
            last = max(last_in, last_out, _int(rec.get("last")))
            if not last_in:
                continue

            def skip(reason):
                excluded.append({"chat": chat, "reason": reason})
            if stage in STOP_STAGES:
                skip("不是买家")
                continue
            if rv.get("dnd"):
                skip("已标勿扰")
                continue
            if rv.get("never"):
                skip("不再推荐")
                continue
            if rv.get("snooze") and rv["snooze"] > today:
                skip("延后到 " + rv["snooze"])
                continue
            follow = rows_follow.get(chat) or {}
            if follow.get("bucket") == "reply":
                skip("客户在等你回复")
                continue
            live = tasks.get(chat) or []
            if any(t["kind"] == "contact" and (t.get("due") or 0) > now for t in live) or \
                    (rec.get("next") and rec["next"] > today and follow.get("reason") == "date"):
                skip("已约定联系日期")
                continue
            if any(t["owner"] == "me" for t in live) or any(t["owner"] == "customer" and t.get("due") for t in live):
                skip("有未完成的约定，在待办里跟进")
                continue
            if stage == "已下单":
                skip("仍在履约")
                continue
            if last_out and now - last_out < cfg["recentContact"] * DAY:
                skip("近 14 天已联系过")
                continue
            tried = [a for a in rv.get("attempts") or [] if now - a["at"] < cfg["cooldown"] * DAY]
            if tried:
                skip("14 天内已尝试联系")
                continue
            idoc = intents.get(chat) or {}
            view = intent_view(idoc, now, today, stage, self.cfg)
            if view["deals"] and any(d["state"] == "open" and d["last"] and now - d["last"] < cfg["serious"] * DAY
                                     for d in view["deals"]):
                skip("还在正常沟通")
                continue
            kind, why, extra = "", "", {}
            ev = [e for e in idoc.get("evidence") or [] if not e.get("ignored")]
            reached = [e for e in ev if (e["kind"] == "date" and e.get("on") and e["on"] <= today) or
                       (e["kind"] == "month" and e.get("window") and e["window"] <= today[:7])]
            sent = sorted((q for q in quotes.get(chat) or [] if q["state"] in ("sent", "superseded")),
                          key=lambda q: q.get("sentAt", 0))
            if reached and not any(e["kind"] == "payment" for e in ev):
                e = max(reached, key=lambda e: e["t"])
                kind, why = "window", "上次说 " + (e.get("on") or e.get("window")) + " 采购，时间已到"
            elif sent and last_in < sent[-1].get("sentAt", 0) and now - sent[-1]["sentAt"] >= cfg["quoteSilent"] * DAY:
                q = sent[-1]
                kind = "quote"
                expired = quote_state(q, today) == "expired" or q["state"] == "superseded"
                why = "报价后 " + str((now - q["sentAt"]) // DAY) + " 天没有实质回复（" + quote_label(q) + "）"
                extra = {"quote": public_quote(q, today), "expired": expired}
            elif stage in ("已报价", "谈价格") and last_out > last_in and now - last_out >= cfg["quoteSilent"] * DAY and \
                    (lights or {}).get(chat, {}).get("quotes"):
                kind = "quote"
                why = "记忆里有报价记录（AI 历史，未核对），之后 " + str((now - last_out) // DAY) + " 天没回"
                extra = {"aiQuote": (lights or {}).get(chat, {}).get("lastQuote", "")}
            elif stage == "已发货" and now - last >= cfg["repurchase"] * DAY:
                kind, why = "repurchase", "已发货 " + str((now - last) // DAY) + " 天"
            elif now - last_in >= cfg["serious"] * DAY and (fields.get("vehicle") or fields.get("brand")) and \
                    (fields.get("quantity") or fields.get("port") or any(e["kind"] in ("config", "price", "budget") for e in ev)):
                kind, why = "serious", "距上次有效沟通 " + str((now - last_in) // DAY) + " 天，要过具体车型"
            if not kind:
                continue
            counter = [x for x in talks.get(chat) or [] if x["kind"] in ("counter", "budget")]
            # 最近一次同步在网页版的聊天列表里看到过它（90 天以上的只报编号和最后时间），才算核实过没有新消息
            verified = bool(synced) and _int(rec.get("seen")) >= synced
            tz, tzname, multi = customer_zone(rec)
            out.append({
                "chat": chat, "kind": kind, "kindLabel": REVIVE_KINDS[kind], "why": why,
                "hint": revive_hint(kind, fields, extra.get("expired", False)),
                "rank": (REVIVE_ORDER.index(kind) if kind != "serious" or not counter else 1,
                         -(view.get("score") or 0), -last_in),
                "lastIn": last_in, "lastOut": last_out, "last": last, "fields": fields, "stage": stage,
                "blockers": rec.get("blockers") or [], "verified": verified,
                "check": "" if verified else "最近一次同步没在网页版列表里看到这个聊天，联系前先在手机上核对有没有新消息",
                "name": rec.get("name", ""), "phone": rec.get("phone", ""), "country": rec.get("country", ""),
                "iso": rec.get("iso", ""), "zones": rec.get("zones", []), "tzUnknown": tz is None, "tzMulti": multi,
                "grade": follow.get("grade", rec.get("grade") or ai.get("grade", "")),
                "historyScore": max((d["base"] for d in view["deals"]), default=0),
                "counter": counter[-1] if counter else None, **extra,
            })
        out.sort(key=lambda c: (not c["verified"], c["rank"]))
        for c in out:
            c.pop("rank")
            # 一句本地模板问候（不调用 AI，不提价格、库存、船期）：按记忆里客户常用的语言
            doc = self.mem.get(account, c["chat"]) or {}
            lang = (doc.get("language") or {}).get("value", "") if isinstance(doc.get("language"), dict) else ""
            if not lang and c["country"] in FRENCH:
                lang = "法语"
            c["opener"] = opener(lang, c["name"], c["fields"])
        return out, excluded

    def revive_review(self, account, start, end, now):
        """激活复盘：所选期间内尝试、回复、恢复采购意向的人数（同一客户每项只算一次），观察未满 14 天的注明。"""
        st = self.store
        obs = self.cfg["revive"]["observe"] * DAY
        tried, replied, resumed, back, rows = set(), set(), set(), set(), []
        for doc in st.list("wb_revive", account):
            for a in doc.get("attempts") or []:
                d = day_of(a["at"], self.here)
                if start <= d <= end:
                    tried.add(doc["chat"])
                    win = a["at"] + obs
                    if a.get("replied") and a["replied"] <= win:
                        replied.add(doc["chat"])
                    if a.get("resumed") and a["resumed"] <= win:
                        resumed.add(doc["chat"])
                    rows.append({"chat": doc["chat"], "at": a["at"], "src": a.get("src"), "replied": a.get("replied", 0),
                                 "resumed": a.get("resumed", 0), "observing": now < win})
            for b in doc.get("back") or []:
                if start <= day_of(b["at"], self.here) <= end:
                    back.add(doc["chat"])
        return {"tried": len(tried), "replied": len(replied), "resumed": len(resumed), "back": len(back),
                "observing": sum(1 for r in rows if r["observing"]), "rows": sorted(rows, key=lambda r: -r["at"])}

    # —— 今日复盘 ——
    def review(self, account, day, now):
        logs = self.store.logs(account, day, day)
        done_ids = {x["ref"] for x in logs if x["kind"] == "done"}
        live_done = {t["id"] for t in self.store.list("wb_tasks", account) if t["id"] in done_ids and t["state"] == "done"}
        return {"day": day,
                "replied": sorted({x["chat"] for x in logs if x["kind"] == "reply"}),
                "done": sorted(live_done),
                "quotes": sorted({x["ref"] for x in logs if x["kind"] == "quote"})}

    # —— 给看板的全部工作台数据 ——
    def board(self, account, chats, synced, now, rows_follow, lights=None):
        st = self.store
        today = self.today(now)
        tasks = [task_view(t, now) for t in st.list("wb_tasks", account)
                 if not t.get("ignored") and (t["state"] in LIVE or now - max(t.get("doneAt", 0), t.get("updated", 0)) < 14 * DAY)]
        quotes = [public_quote(q, today) | {"check": q.get("check", []), "raw": q.get("raw", ""),
                                            "sourceQuote": (q.get("source") or {}).get("quote", ""),
                                            "sourceT": (q.get("source") or {}).get("t", 0), "recheck": q.get("recheck", False),
                                            "history": q.get("history", []), "text": client_text(q)}
                  for q in st.list("wb_quotes", account)]
        talks = st.list("wb_talks", account)
        intents = {}
        for d in st.list("wb_intent", account):
            stage = ((chats.get(d["chat"]) or {}).get("ai") or {}).get("stage", "")
            intents[d["chat"]] = dict(intent_view(d, now, today, stage, self.cfg), rev=d.get("rev", 0),
                                      history=d.get("history", [])[-12:])
        cands, excluded = self.revive_candidates(account, chats, synced, now, rows_follow, lights)
        revive = {d["chat"]: {k: d.get(k) for k in ("snooze", "never", "dnd", "attempts", "back", "cand")}
                  for d in st.list("wb_revive", account)}
        return {"ok": True, "now": now, "today": today, "here": str(self.here), "config": self.cfg,
                "tasks": tasks, "quotes": quotes, "talks": talks, "intents": intents,
                "revive": {"candidates": cands, "excluded": excluded, "state": revive,
                           "review": self.revive_review(account, self.today(now - 29 * DAY), today, now)},
                "review": self.review(account, today, now),
                "dismissed": st.meta(account, "dismissed", {}),
                "calendar": self.calendar(account),
                "labels": {"task": TASK_STATE_LABELS, "quote": QUOTE_STATE_LABELS, "signal": SIGNAL_LABELS,
                           "talk": TALK_LABELS, "revive": REVIVE_KINDS}}

    def dismiss(self, account, key, now):
        if not isinstance(key, str) or not re.fullmatch(r"[\w:.@-]{1,80}", key):
            raise Problem("请求格式错误。")
        d = {k: v for k, v in (self.store.meta(account, "dismissed", {}) or {}).items() if now - v < 30 * DAY}
        d[key] = now
        self.store.set_meta(account, "dismissed", d)
        return {"ok": True}

    # —— 营销日历：事项和日期都在插件里，这里只存你的设置和自己加的日子。不读客户资料、不调用 AI、不发消息 ——
    def calendar(self, account):
        doc = self.store.meta(account, "calendar", {}) or {}
        return {k: doc.get(k) or ([] if k == "custom" else {}) for k in ("marks", "dates", "bells", "custom")}

    def cal_op(self, account, req, now):
        """mark：这次知道了；date：修正 / 确认 / 定日期（空 = 恢复原来的）；bell：以后要不要提醒；add / remove：自己加的日子。"""
        op = req.get("op")

        def days(blank):
            start, end = req.get("from") or "", req.get("to") or ""
            if blank and not start and not end:
                return "", ""
            end = end or start
            if not _real_day(start) or not _real_day(end) or end < start:
                raise Problem("请选正确的日期，结束日期不能早于开始日期。")
            return start, end

        with self.store.lock:
            doc = self.calendar(account)
            if op in ("mark", "date"):
                key = req.get("key")
                if not isinstance(key, str) or not CAL_KEY.fullmatch(key):
                    raise Problem("请求格式错误。")
                if op == "mark":
                    if not isinstance(req.get("on"), bool):
                        raise Problem("请求格式错误。")
                    doc["marks"] = {k: v for k, v in doc["marks"].items() if now - v < 500 * DAY and k != key}
                    if req["on"]:
                        doc["marks"][key] = now
                else:
                    start, end = days(True)
                    doc["dates"].pop(key, None)
                    if start:
                        doc["dates"][key] = [start, end]
            elif op == "bell":
                eid = req.get("id")
                if not isinstance(eid, str) or not CAL_ID.fullmatch(eid) or not isinstance(req.get("on"), bool):
                    raise Problem("请求格式错误。")
                doc["bells"].pop(eid, None)
                if not req["on"]:
                    doc["bells"][eid] = False
            elif op == "add":
                name, note = _clean(req.get("name"), 40), _clean(req.get("note"), 200)
                kind, area, lead = req.get("type", "mine"), req.get("area", "CNAF"), req.get("lead", 7)
                if not name:
                    raise Problem("请写这个日子的名称。")
                start, end = days(True)          # 没有准确日期的先放「待定」
                if isinstance(lead, bool) or not isinstance(lead, int) or not 0 <= lead <= 90:
                    raise Problem("提前提醒的天数请填 0 到 90。")
                if kind not in CAL_TYPES or not isinstance(area, str) or not re.fullmatch(r"[A-Z]{2}|CNAF", area):
                    raise Problem("请求格式错误。")
                if len(doc["custom"]) >= 200:
                    raise Problem("自己加的日子最多 200 个，请先删掉一些旧的。")
                item = {"id": "c_" + _key(account, name, start, now), "name": name, "note": note, "kind": kind, "area": area,
                        "from": start, "to": end, "lead": lead, "at": now}
                doc["custom"] = [c for c in doc["custom"] if c["id"] != item["id"]] + [item]
            elif op == "remove":
                rid = req.get("id")
                if not any(c["id"] == rid for c in doc["custom"]):
                    raise Problem("这个日子已经删掉了，请刷新。")
                doc["custom"] = [c for c in doc["custom"] if c["id"] != rid]
                for part in ("marks", "dates", "bells"):
                    doc[part].pop(rid, None)
            else:
                raise Problem("请求格式错误。")
            self.store.set_meta(account, "calendar", doc)
        return {"ok": True, "calendar": doc}

    # —— 客户列表每行带的一小份 ——
    def lights(self, account, chats, now):
        today = self.today(now)
        out = {}
        for t in self.store.list("wb_tasks", account):
            if t["state"] not in LIVE or t.get("ignored"):
                continue
            o = out.setdefault(t["chat"], {"me": 0, "customer": 0, "confirm": 0, "overdue": 0, "next": 0, "hold": 0})
            if t["state"] in ("confirm", "nodate", "history"):
                o["confirm"] += 1
            elif t["kind"] == "contact":
                o["hold"] = max(o["hold"], t.get("due") or 0)
            else:
                o["me" if t["owner"] == "me" else "customer"] += 1
                if t.get("due") and t["due"] < now:
                    o["overdue"] += 1
                if t.get("due") and (not o["next"] or t["due"] < o["next"]):
                    o["next"] = t["due"]
        for d in self.store.list("wb_intent", account):
            stage = ((chats.get(d["chat"]) or {}).get("ai") or {}).get("stage", "")
            v = intent_view(d, now, today, stage, self.cfg)
            o = out.setdefault(d["chat"], {"me": 0, "customer": 0, "confirm": 0, "overdue": 0, "next": 0, "hold": 0})
            o["intent"] = {k: v[k] for k in ("status", "score", "label", "change", "review")}
            o["intent"]["deals"] = sum(1 for x in v["deals"] if x["state"] == "open" and x["base"])
        for q in self.store.list("wb_quotes", account):
            if q["state"] == "review":
                o = out.setdefault(q["chat"], {"me": 0, "customer": 0, "confirm": 0, "overdue": 0, "next": 0, "hold": 0})
                o["reviewQuotes"] = o.get("reviewQuotes", 0) + 1
        for d in self.store.list("wb_revive", account):
            if d.get("dnd") or d.get("never"):
                o = out.setdefault(d["chat"], {"me": 0, "customer": 0, "confirm": 0, "overdue": 0, "next": 0, "hold": 0})
                o["dnd"] = bool(d.get("dnd"))
        return out

    def holds(self, account, now):
        """联系约定：客户说过「X 日后再联系」，跟进日不早于这一天。"""
        out = {}
        for t in self.store.list("wb_tasks", account):
            if t["kind"] == "contact" and t["state"] == "open" and (t.get("due") or 0) > now:
                start = t.get("remind") or t["due"]        # 只有日期的：当天 9:00 起可以联系
                out[t["chat"]] = max(out.get(t["chat"], 0), start)
        return out

    def live_chats(self, account):
        """有未完成约定或在谈报价的客户：超过 90 天也要留在看板上。"""
        chats = {t["chat"] for t in self.store.list("wb_tasks", account) if t["state"] in LIVE and not t.get("ignored")}
        chats |= {q["chat"] for q in self.store.list("wb_quotes", account) if q["state"] in ("sent", "draft", "review")}
        return chats

    # —— 聊天侧栏：只给当前这一位客户、对客能看的内容 ——
    def card(self, account, chat, rec, mem, now, follow_row=None):
        st = self.store
        today = self.today(now)
        ai = rec.get("ai") or {}
        stage = ai.get("stage", "")
        tz, tzname, multi = customer_zone(rec)
        tasks = [task_view(t, now) for t in st.list("wb_tasks", account, chat) if t["state"] in LIVE and not t.get("ignored")]
        for t in tasks:
            t.pop("aiRev", None)
        idoc = st.get("wb_intent", account, "intent:" + chat)
        intent = intent_view(idoc, now, today, stage, self.cfg)
        intent["rev"] = (idoc or {}).get("rev", 0)
        # 待核对的报价带上「没看清的地方」和原始金额（都是你发给客户的对客内容），侧栏能直接核对
        quotes = sorted((public_quote(q, today) | ({"check": q.get("check", []), "raw": q.get("raw", "")}
                                                   if q["state"] == "review" else {})
                         for q in st.list("wb_quotes", account, chat)),
                        key=lambda q: (q.get("sentAt") or q.get("created") or 0))
        for q in quotes:
            q.pop("chat", None)
        talks = sorted(({k: x.get(k) for k in ("id", "kind", "deal", "amount", "currency", "per", "qty", "terms", "text", "t",
                                                "source", "state")} for x in st.list("wb_talks", account, chat)),
                       key=lambda x: x["t"])
        facts = (mem or {}).get("facts") or {}
        need = {}
        for k in ("vehicle", "brand", "config", "drive", "quantity", "country", "port", "budget", "timing", "payment"):
            f = facts.get(k) or {}
            if f.get("value") and f.get("source") in ("customer", "manual"):
                need[k] = {"value": f["value"], "source": f["source"], "date": f.get("date", "")}
        items = (mem or {}).get("items") or {}
        events = (mem or {}).get("events") or []
        cov = (mem or {}).get("coverage") or {}
        rv = st.get("wb_revive", account, "revive:" + chat) or {}
        return {
            "ok": True, "chat": chat, "account": account,
            "name": rec.get("name", ""), "phone": rec.get("phone", ""), "saved": rec.get("saved", False),
            "phoneCountry": rec.get("country", ""), "iso": rec.get("iso", ""), "zones": rec.get("zones", []),
            "tzUnknown": tz is None, "tzMulti": multi,
            "grade": (follow_row or {}).get("grade", rec.get("grade") or ai.get("grade", "")),
            "gradeManual": bool(rec.get("grade")),
            "stage": stage, "intent": intent, "need": need,
            "summary": rec.get("note") or ((mem or {}).get("summary") or {}).get("text", ""),
            "summarySource": "note" if rec.get("note") else "ai",
            "note": rec.get("note", ""),
            "lastTalk": ([{"text": e["text"], "date": e.get("date", "")} for e in events[-2:]]),
            "requests": [{"text": x["text"], "date": x.get("date", "")} for x in (items.get("request") or [])[-3:]],
            "oldPromises": [{"text": x["text"], "date": x.get("date", "")} for x in (items.get("promise") or [])[-3:]],
            "oldQuotes": [{"item": x.get("item", ""), "price": x.get("price", ""), "terms": x.get("terms", ""),
                           "date": x.get("date", "")} for x in ((mem or {}).get("quotes") or [])[-3:]],
            "tasks": tasks, "quotes": quotes, "talks": talks,
            "follow": {k: (follow_row or {}).get(k) for k in ("bucket", "due", "since", "reason", "next", "handled", "courtesy")},
            "coverage": {"to": cov.get("to", 0), "at": (mem or {}).get("updated", 0)},
            "analysis": {"busy": bool(rec.get("busy")), "queued": rec.get("want") is True, "error": rec.get("error", ""),
                         "noai": rec.get("noai") is True},
            "dnd": bool(rec.get("dnd") or rv.get("dnd")),
            "lastIn": rec.get("lastIn", 0), "lastOut": rec.get("lastOut", 0),
            "labels": {"task": TASK_STATE_LABELS, "quote": QUOTE_STATE_LABELS, "signal": SIGNAL_LABELS, "talk": TALK_LABELS},
        }
