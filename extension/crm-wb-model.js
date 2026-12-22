// 销售工作台：首页排序、双方约定分组、报价利润试算。只做计算，不碰页面，不调用 AI（tests/crm-wb.test.js）。
// 数据来自本机服务 /crm/wb（承诺、意向、报价、激活、复盘）和 /crm/data（客户列表）。
(() => {
  const CRM = globalThis.CRM = globalThis.CRM || {};
  const MINUTE = 60000, HOUR = 3600000, DAY = 86400000;
  const LIVE = ['open', 'nodate', 'confirm', 'history'];
  const pad = n => String(n).padStart(2, '0');
  const startOfDay = ms => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
  const isoDay = ms => { const d = new Date(ms); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  const GRADE = {A:0, B:1, C:2, '':3};
  const isLive = t => LIVE.includes(t.state) && !t.ignored;
  const isWork = t => t.kind !== 'contact';

  // —— 一件约定现在算哪一档 ——
  // overdue 已过期；soon 2 小时内到期（只对有具体时刻的）；today 今天要办（提醒时间在今天之内）；later 以后；
  // nodate 没日期；confirm 待确认 / 历史待核实
  function timing(t, now) {
    if (t.state === 'confirm' || t.state === 'history') return 'confirm';
    if (t.state === 'nodate' || !t.due) return 'nodate';
    if (t.due < now) return 'overdue';
    if (t.dueKind === 'time' && t.due - now <= 2 * HOUR) return 'soon';
    const end = startOfDay(now) + DAY;
    if ((t.remind || t.due) < end) return 'today';
    return 'later';
  }

  // —— 首页四个数：不受列表筛选影响，整个账号算 ——
  function homeMetrics(rows, wb, now) {
    const tasks = wb ? (wb.tasks || []).filter(t => isLive(t) && isWork(t)) : null;
    const M = CRM.model;
    const mine = tasks ? tasks.filter(t => t.owner === 'me' && (t.state === 'open' || t.state === 'nodate')) : null;
    const theirs = tasks ? tasks.filter(t => t.owner === 'customer' && t.state === 'open') : null;
    return {
      reply:{value:rows.filter(r => r.bucket === 'reply').length, aux:''},
      due:{value:rows.filter(r => ['overdue', 'today'].includes(M.todayGroup(r, now))).length, aux:''},
      mine:mine ? {value:mine.length, aux:(n => n ? '其中逾期 ' + n : '')(mine.filter(t => timing(t, now) === 'overdue').length)} :
        {value:null, aux:'工作台数据没读到'},
      theirs:theirs ? {value:theirs.length,
        aux:(n => n ? '今天到期 ' + n : '')(theirs.filter(t => ['overdue', 'soon', 'today'].includes(timing(t, now))).length)} :
        {value:null, aux:'工作台数据没读到'},
    };
  }

  // —— 今天先处理：一位客户一行，最多 5 位 ——
  // 先排我逾期或 2 小时内到期的承诺，再排等我回复，再排其他今天的事（今天要办的承诺、客户今天该兑现的、今天及逾期跟进）
  function firstList(rows, wb, now, limit = 5) {
    const byId = new Map(rows.map(r => [r.id, r]));
    const entries = new Map();
    const add = (chat, item) => {
      const row = byId.get(chat);
      if (!row || row.hidden) return;
      let e = entries.get(chat);
      if (!e) entries.set(chat, e = {row, items:[]});
      e.items.push(item);
    };
    for (const t of (wb?.tasks || []).filter(t => isLive(t) && isWork(t))) {
      const when = timing(t, now);
      if (t.owner === 'me' && (when === 'overdue' || when === 'soon')) add(t.chat, {group:0, kind:'mine', task:t, at:t.due});
      else if (t.owner === 'me' && when === 'today') add(t.chat, {group:2, kind:'mine', task:t, at:t.due});
      else if (t.owner === 'customer' && t.state === 'open' && ['overdue', 'soon', 'today'].includes(when)) {
        add(t.chat, {group:2, kind:'theirs', task:t, at:t.due});
      }
    }
    for (const r of rows) {
      if (r.hidden) continue;
      if (r.bucket === 'reply') add(r.id, {group:1, kind:'reply', at:r.since || r.lastIn});
      else if (['overdue', 'today'].includes(CRM.model.todayGroup(r, now))) add(r.id, {group:2, kind:'follow', at:r.due});
    }
    const list = [...entries.values()].map(e => {
      e.items.sort((a, b) => a.group - b.group || a.at - b.at);
      return {row:e.row, top:e.items[0], more:e.items.length - 1, items:e.items};
    });
    list.sort((a, b) => a.top.group - b.top.group ||
      (a.top.group === 1 ? (GRADE[a.row.grade || ''] - GRADE[b.row.grade || '']) || a.top.at - b.top.at : a.top.at - b.top.at));
    return {list:list.slice(0, limit), total:list.length};
  }

  // —— 今天的约定：今天到期和已经逾期的，双方都列；客户那边是夜里时提示可先准备资料 ——
  function todayTasks(wb, rows, now) {
    const byId = new Map(rows.map(r => [r.id, r]));
    return (wb?.tasks || []).filter(t => isLive(t) && t.state === 'open' && ['overdue', 'soon', 'today'].includes(timing(t, now)))
      .map(t => {
        const row = byId.get(t.chat) || null;
        const local = row ? CRM.model.localInfo(row.zones, now) : null;
        return {task:t, row, when:timing(t, now), night:!!local?.night};
      })
      .sort((a, b) => a.task.due - b.task.due);
  }

  // —— 值得留意：可以点 × 收起，收起的 30 天内不再出现 ——
  function notices(wb, rows, now) {
    if (!wb) return [];
    const byId = new Map(rows.map(r => [r.id, r]));
    const today = wb.today || isoDay(now);
    const tomorrow = isoDay(startOfDay(now) + DAY + HOUR);
    const out = [];
    for (const [chat, it] of Object.entries(wb.intents || {})) {
      const best = (it.deals || []).find(d => d.deal === it.deal);
      const ch = best?.change;
      if (ch && !ch.first && ch.delta >= 10 && now - ch.at <= 2 * DAY && byId.has(chat)) {
        out.push({key:'intent:' + chat + ':' + ch.at, chat, kind:'intent', tone:'up',
          text:'意向 ' + best.score + '（↑' + ch.delta + '）· ' + ch.reason, at:ch.at});
      }
    }
    for (const q of wb.quotes || []) {
      if (q.state === 'sent' && q.valid && (q.valid === today || q.valid === tomorrow)) {
        out.push({key:'exp:' + q.id, chat:q.chat, kind:'expire', tone:'warn',
          text:'报价 ' + q.label + ' ' + (q.valid === today ? '今天' : '明天') + '到期', at:now});
      }
      if (q.state === 'review') {
        out.push({key:'qrev:' + q.id, chat:q.chat, kind:'review', tone:'check',
          text:'AI 从聊天里看到一条报价，待你核对：' + (q.raw || q.sourceQuote || '').slice(0, 40), at:q.sourceT || q.created});
      }
    }
    for (const t of (wb.tasks || []).filter(isLive)) {
      if (t.maybe) {
        out.push({key:'maybe:' + t.id, chat:t.chat, kind:'maybe', tone:'check', task:t,
          text:'「' + t.action + '」可能已完成（' + (t.owner === 'customer' ? '客户说' : '你发了') + '「' + t.maybe.text.slice(0, 24) + '」）',
          at:t.maybe.t || t.updated});
      }
    }
    const confirm = (wb.tasks || []).filter(t => isLive(t) && t.state === 'confirm');
    if (confirm.length) out.push({key:'confirm:' + confirm.map(t => t.id).sort().join('.').slice(0, 60), kind:'confirm', tone:'check',
      text:confirm.length + ' 条约定时间说法不清，待确认', at:now, filter:'confirm'});
    const history = (wb.tasks || []).filter(t => isLive(t) && t.state === 'history');
    if (history.length) out.push({key:'hist:' + history.length + ':' + today, kind:'history', tone:'check',
      text:history.length + ' 条很久以前的约定（历史待核实），看一眼还要不要办', at:now - DAY, filter:'confirm'});
    for (const c of (wb.revive?.candidates || []).filter(c => c.verified).slice(0, 3)) {
      out.push({key:'revive:' + c.chat, chat:c.chat, kind:'revive', tone:'revive', text:c.kindLabel + '：' + c.why, at:c.lastIn, revive:c});
    }
    const gone = wb.dismissed || {};
    return out.filter(n => byId.has(n.chat) || !n.chat).filter(n => !gone[n.key]).sort((a, b) => b.at - a.at).slice(0, 8);
  }

  // —— 今日复盘 ——
  function review(wb) {
    if (!wb?.review) return {replied:null, done:null, quotes:null, revive:null};
    const today = wb.today;
    const revive = (wb.revive?.review?.rows || []).filter(r => isoDay(r.at) === today).length;
    return {replied:wb.review.replied.length, done:wb.review.done.length, quotes:wb.review.quotes.length, revive};
  }

  // —— 今日待办的约定筛选 ——
  function taskFilter(wb, mode, now) {
    const all = (wb?.tasks || []).filter(isLive);
    const pick = {
      me:t => t.owner === 'me' && isWork(t) && (t.state === 'open' || t.state === 'nodate'),
      customer:t => t.owner === 'customer' && isWork(t) && t.state === 'open',
      confirm:t => t.state === 'confirm' || t.state === 'history' || (t.state === 'nodate' && t.owner === 'customer'),
    }[mode] || (() => false);
    const order = {overdue:0, soon:1, today:2, later:3, nodate:4, confirm:5};
    return all.filter(pick).sort((a, b) => order[timing(a, now)] - order[timing(b, now)] || (a.due || 9e15) - (b.due || 9e15));
  }
  function taskCounts(wb) {
    if (!wb) return {me:null, customer:null, confirm:null};
    const now = Date.now();
    return {me:taskFilter(wb, 'me', now).length, customer:taskFilter(wb, 'customer', now).length,
      confirm:taskFilter(wb, 'confirm', now).length};
  }

  // —— 意向分筛选（「更多筛选」里的几项）——
  const intentOf = row => row.wb?.intent || null;

  // ———————————— 报价与利润：十进制定点数，不用浮点 ————————————
  const SCALE = 10000n;                       // 4 位小数
  function dec(text) {
    if (text === null || text === undefined) return null;
    const s = String(text).replace(/,/g, '').trim();
    if (!s) return null;
    const m = /^(-)?(\d{1,13})(?:\.(\d{1,4}))?$/.exec(s);
    if (!m) return null;
    const v = BigInt(m[2]) * SCALE + BigInt((m[3] || '').padEnd(4, '0'));
    return m[1] ? -v : v;
  }
  function divRound(a, b) {
    // 四舍五入（远离 0）
    const neg = (a < 0n) !== (b < 0n);
    const x = a < 0n ? -a : a, y = b < 0n ? -b : b;
    const q = (x * 2n + y) / (2n * y);
    return neg ? -q : q;
  }
  function fmt(v, digits = 2) {
    if (v === null || v === undefined) return '—';
    const neg = v < 0n;
    let x = neg ? -v : v;
    const unit = 10n ** BigInt(4 - digits);
    x = divRound(x, unit);
    const base = 10n ** BigInt(digits);
    const int = (x / base).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const frac = digits ? '.' + (x % base).toString().padStart(digits, '0') : '';
    return (neg ? '-' : '') + int + frac;
  }
  // 汇率：1 base = rate quote。把 amount（cur 币种）换成 to 币种；换不了返回 null
  function convert(amount, cur, to, fx) {
    if (!cur || cur === to) return amount;
    const rate = fx ? dec(fx.rate) : null;
    if (!rate || rate <= 0n) return null;
    if (fx.base === cur && fx.quote === to) return divRound(amount * rate, SCALE);
    if (fx.base === to && fx.quote === cur) return divRound(amount * SCALE, rate);
    return null;
  }
  // 一种情形下的毛利。unit：这种情形的每台售价（null = 用报价本身）。payerOverride：{行号: 'me'|'customer'}
  function profit(quote, costs, {unit = null, total = null, payer = {}} = {}) {
    const cur = quote.currency || '';
    const qty = BigInt(Math.max(0, Number(quote.qty) || Number(quote.lines?.[0]?.qty) || 0));
    const missing = [], warnings = [];
    let revenue = null;
    if (total !== null) {
      revenue = dec(total);
    } else if (unit !== null) {
      const u = dec(unit);
      revenue = u === null || !qty ? null : u * qty;
      if (u !== null && !qty) missing.push('数量');
    } else if (quote.lines?.length) {
      revenue = 0n;
      for (const l of quote.lines) {
        const u = dec(l.unit), n = BigInt(Math.max(0, Number(l.qty) || Number(quote.qty) || 0));
        if (u === null || !n) { revenue = null; missing.push(u === null ? '售价' : '数量'); break; }
        revenue += u * n;
      }
    } else if (quote.total) {
      revenue = dec(quote.total);
    }
    if (revenue === null && !missing.length) missing.push('售价');
    if (revenue !== null && total === null) {
      for (const x of quote.extras || []) { const a = dec(x.amount); if (a !== null) revenue += a; }
      const d = dec(quote.discount);
      if (d !== null) revenue -= d;
    }
    if (!cur) missing.push('报价币种');
    let cost = 0n;
    const rows = [];
    const units = qty;
    (costs?.lines || []).forEach((l, i) => {
      const who = payer[i] || l.payer || 'me';
      const row = {label:l.label || '成本', per:l.per, payer:who, state:l.state, currency:l.currency || cur, amount:null, converted:null};
      rows.push(row);
      if (l.state === 'na') return;
      if (who === 'customer') return;
      const a = dec(l.amount);
      if (l.state === 'todo' || a === null) { missing.push(row.label + '（待补）'); return; }
      const each = l.per === 'order' ? a : (units ? a * units : null);
      if (each === null) { missing.push('数量'); return; }
      const conv = convert(each, l.currency || cur, cur, costs.fx);
      row.amount = each;
      if (conv === null) { missing.push(row.label + '的汇率'); return; }
      row.converted = conv;
      cost += conv;
    });
    const uniq = [...new Set(missing)];
    const complete = !uniq.length && revenue !== null;
    const gross = complete ? revenue - cost : null;
    // 毛利率以 0.01% 为单位；收入为 0 时不算
    const bp = complete && revenue > 0n ? divRound(gross * 10000n * SCALE, revenue * SCALE) : null;
    let perUnit = null;
    if (unit !== null) perUnit = dec(unit);
    else if (quote.lines?.length === 1) perUnit = dec(quote.lines[0].unit);
    const floor = dec(costs?.floor);
    if (floor !== null && perUnit !== null) {
      const floorUnit = costs.floorPer === 'order' ? (units ? divRound(floor * SCALE, units * SCALE) : null) : floor;
      if (floorUnit !== null && perUnit < floorUnit) warnings.push('低于底价 ' + cur + ' ' + fmt(floorUnit));
    }
    if (gross !== null && gross < 0n) warnings.push('亏损');
    return {currency:cur, qty:Number(qty), revenue, cost, gross, bp, missing:uniq, warnings, rows,
      text:{revenue:fmt(revenue), cost:complete ? fmt(cost) : '—', gross:fmt(gross),
        margin:bp === null ? '—' : fmt(bp * 100n, 2) + '%'}};
  }
  // 三种情形并排：我方报价、客户还价、自定义
  function scenarios(quote, costs, {counter = null, custom = '', payer = {}} = {}) {
    const out = [{key:'quote', label:'我方报价', result:profit(quote, costs, {payer})}];
    if (counter) {
      const per = counter.per === 'total' ? {total:counter.amount} : {unit:counter.amount};
      const same = !counter.currency || counter.currency === quote.currency;
      out.push({key:'counter', label:'客户还价', note:same ? '' : '还价币种和报价不同，没有换算',
        result:same ? profit(quote, costs, {...per, payer}) : null});
    }
    if (custom) out.push({key:'custom', label:'自定义', result:profit(quote, costs, {unit:custom, payer})});
    return out;
  }

  // —— 报价按客户、采购需求、方案分组 ——
  function quoteGroups(wb) {
    const byChat = new Map();
    for (const q of wb?.quotes || []) {
      if (!byChat.has(q.chat)) byChat.set(q.chat, new Map());
      const deals = byChat.get(q.chat);
      const key = q.deal || 'main';
      if (!deals.has(key)) deals.set(key, []);
      deals.get(key).push(q);
    }
    for (const deals of byChat.values()) {
      for (const list of deals.values()) list.sort((a, b) => (a.option || '').localeCompare(b.option || '') || a.version - b.version);
    }
    return byChat;
  }
  // 在谈汇总：每笔采购只算当前主方案最新的已发版本；草稿、过期、被替代和其他备选不累加。
  // 任一方案已接受，整笔采购移出在谈，只把接受的那版记进「已接受」。按币种分开加，不换算；这是预计金额，不是已实现利润。
  function pipeline(wb) {
    const out = {open:{deals:0, sums:{}}, accepted:{deals:0, sums:{}}, noPrimary:[], unknown:0};
    const add = (bucket, q) => {
      const r = profit(q, null);
      if (r.revenue === null || !q.currency) { out.unknown++; return; }
      bucket.sums[q.currency] = (bucket.sums[q.currency] || 0n) + r.revenue;
    };
    for (const [chat, deals] of quoteGroups(wb)) {
      for (const [deal, list] of deals) {
        const acc = list.filter(q => q.state === 'accepted');
        if (acc.length) { out.accepted.deals++; add(out.accepted, acc.sort((a, b) => (b.acceptedAt || 0) - (a.acceptedAt || 0))[0]); continue; }
        const sent = list.filter(q => q.state === 'sent');
        if (!sent.length) continue;
        const primary = list.find(q => q.primary);
        const current = primary ? sent.filter(q => (q.option || 'A') === (primary.option || 'A')).sort((a, b) => b.version - a.version)[0] : null;
        if (!current) { out.noPrimary.push({chat, deal, label:list[0].dealLabel || deal}); continue; }
        out.open.deals++;
        add(out.open, current);
      }
    }
    out.open.text = Object.entries(out.open.sums).map(([c, v]) => c + ' ' + fmt(v)).join(' + ');
    out.accepted.text = Object.entries(out.accepted.sums).map(([c, v]) => c + ' ' + fmt(v)).join(' + ');
    return out;
  }
  const QUOTE_FILTERS = {
    all:() => true,
    review:q => q.state === 'review',
    draft:q => q.state === 'draft',
    sent:q => q.state === 'sent',
    expiring:(q, today, soon) => q.state === 'sent' && q.valid && q.valid <= soon,
    expired:q => q.state === 'expired',
    accepted:q => q.state === 'accepted',
  };

  // —— 约定的时间怎么显示：客户的按客户当地，标明「推算」；有具体时刻的同时给出本机时间 ——
  const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  function dayWord(day, now) {
    const diff = Math.round((new Date(day + 'T12:00').getTime() - new Date(isoDay(now) + 'T12:00').getTime()) / DAY);
    if (diff === 0) return '今天';
    if (diff === 1) return '明天';
    if (diff === -1) return '昨天';
    const d = new Date(day + 'T12:00');
    return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + WEEK[d.getDay()];
  }
  function ago(ms) {
    return ms < HOUR ? Math.max(1, Math.round(ms / MINUTE)) + ' 分钟' : ms < DAY ? Math.round(ms / HOUR) + ' 小时' : Math.round(ms / DAY) + ' 天';
  }
  function dueText(t, now) {
    if (t.state === 'nodate') return '待补日期';
    if (!t.due && t.window) return t.window.replace('-', ' 年 ') + ' 月（大概）';
    if (!t.due) return '时间待确认';
    let text;
    const mine = new Date(t.due);
    if (t.owner === 'customer' && t.tz) {
      text = (t.day ? dayWord(t.day, now) : '') + (t.time ? ' ' + t.time : '') + '（客户当地' + (t.tzGuess ? '，推算' : '') + '）';
      if (t.dueKind === 'time') text += ' · 本机 ' + dayWord(isoDay(t.due), now) + ' ' + pad(mine.getHours()) + ':' + pad(mine.getMinutes());
    } else {
      text = dayWord(t.day || isoDay(t.due), now) + (t.time ? ' ' + t.time : '');
    }
    if (t.due < now && t.state === 'open') text = '逾期 ' + ago(now - t.due) + ' · ' + text;
    return text;
  }

  CRM.wb = {dueText, dayWord, ago, MINUTE, HOUR, DAY, LIVE, isLive, timing, homeMetrics, firstList, todayTasks, notices, review, taskFilter, taskCounts,
    intentOf, dec, fmt, convert, profit, scenarios, quoteGroups, pipeline, QUOTE_FILTERS, isoDay, startOfDay};
})();
