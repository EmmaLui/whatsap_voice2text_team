// 客户看板的数据整理：只做计算，不碰页面。看板页面和自动测试共用。
// 跟进分组、到期时间以本机服务 server/crm.py 算好的 bucket / due / since / reason 为准，这里只负责换成好读的说法。
(() => {
  const CRM = globalThis.CRM = globalThis.CRM || {};
  const MINUTE = 60000, HOUR = 3600000, DAY = 86400000;
  const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const PIPELINE = ['新询盘', '问需求中', '已报价', '谈价格', '已下单', '已发货'];
  const SIDE = ['没下文', '不是买家'];
  const UNKNOWN_STAGE = '未识别';
  const FIELD_ORDER = ['vehicle', 'brand', 'quantity', 'country', 'port', 'budget', 'timing'];
  const FIELD_LABELS = {vehicle:'车型', brand:'品牌', quantity:'采购数量', country:'目的国家', port:'目的港',
    budget:'预算', timing:'采购时间'};
  const GRADE_RANK = {A:0, B:1, C:2, '':3};
  const STAGE_RANK = {'谈价格':0, '已报价':1, '已下单':2, '已发货':3, '问需求中':4, '新询盘':5, '没下文':6, '':7, '不是买家':8};
  const STAGE_SENTENCE = {'新询盘':'刚来询盘', '问需求中':'还在了解需求', '已报价':'已经报价', '谈价格':'正在谈价格',
    '已下单':'已经下单', '已发货':'已经发货', '没下文':'最近没有回音', '不是买家':'看起来不是买家'};
  const FOCUS_STAGES = ['已报价', '谈价格', '已下单'];
  const QUOTED = ['已报价', '谈价格'];

  // —— 时间 ——
  const startOfDay = ms => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
  const dayDiff = (ms, now) => Math.round((startOfDay(ms) - startOfDay(now)) / DAY);
  const pad = n => String(n).padStart(2, '0');
  const isoDay = ms => { const d = new Date(ms); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  const addDays = (now, n) => { const d = new Date(startOfDay(now)); d.setDate(d.getDate() + n); return d.getTime(); };
  const clock = ms => { const d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  function duration(ms) {
    const minutes = Math.floor(Math.max(0, ms) / MINUTE);
    if (minutes < 1) return '不到 1 分钟';
    if (minutes < 60) return minutes + ' 分钟';
    const hours = Math.floor(minutes / 60);
    if (hours < 48) return hours + ' 小时';
    return Math.floor(hours / 24) + ' 天';
  }
  function dayLabel(ms, now) {
    const diff = dayDiff(ms, now);
    const named = {'-2':'前天', '-1':'昨天', '0':'今天', '1':'明天', '2':'后天'}[diff];
    if (named) return named;
    const d = new Date(ms);
    if (diff > 2 && diff < 7) return WEEK[d.getDay()];
    // 跨年但离今天不远的（比如 12 月看 1 月）不写年份
    const year = d.getFullYear() !== new Date(now).getFullYear() && Math.abs(diff) > 120 ? d.getFullYear() + '年' : '';
    return year + (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }
  const stamp = (ms, now) => ms ? dayLabel(ms, now) + ' ' + clock(ms) : '';
  // 「下周一」：今天之后的第一个周一
  function nextMonday(now) {
    const d = new Date(startOfDay(now));
    const add = ((8 - d.getDay()) % 7) || 7;
    return addDays(now, add);
  }

  // 客户当地时间（沿用号码区号推算的时区，刚果（金）这类有两个时区）
  // 时区格式化器建一次反复用（排序时每位客户要算很多次）
  const zoneFormats = new Map();
  function formatsOf(zone) {
    let f = zoneFormats.get(zone);
    if (!f) {
      f = [new Intl.DateTimeFormat('en-GB', {timeZone:zone, hour:'numeric', hourCycle:'h23'}),
        new Intl.DateTimeFormat('zh-CN', {timeZone:zone, hour:'2-digit', minute:'2-digit', hourCycle:'h23'})];
      zoneFormats.set(zone, f);
    }
    return f;
  }
  function localInfo(zones, now) {
    if (!Array.isArray(zones) || !zones.length) return null;
    try {
      let night = false;
      const parts = zones.map(([, zone]) => {
        const [hourOf, timeOf] = formatsOf(zone);
        const hour = Number(hourOf.format(now));
        if (hour >= 22 || hour < 7) night = true;
        return timeOf.format(now);
      });
      const names = zones.map(([name]) => name).filter(Boolean);
      return {text:parts.join('/'), night, names};
    } catch { return null; }
  }

  // —— 客户是谁 ——
  const digitsOf = text => String(text || '').replace(/\D/g, '');
  function phoneLike(name) {
    const text = String(name || '').trim();
    return !text || (/^[+\d\s().\-~]+$/.test(text) && digitsOf(text).length >= 6);
  }
  function codeLength(digits) {
    // zones.js 用 const 定义区号表，只能按名字取，不在 globalThis 上
    // eslint-disable-next-line no-undef
    const table = (typeof v2tZones !== 'undefined' && v2tZones) || globalThis.v2tZones || {};
    for (const n of [3, 2, 1]) if (table[digits.slice(0, n)]) return n;
    return digits.length > 10 ? 3 : 0;
  }
  function formatPhone(phone) {
    const digits = digitsOf(phone);
    if (!digits) return '';
    const n = codeLength(digits);
    const rest = digits.slice(n);
    // 三位一组，余下的分给最后一两组，不留一两位的尾巴：712 345 678、138 0000 1234
    const sizes = Array(Math.floor(rest.length / 3)).fill(3);
    for (let i = 0; i < rest.length % 3; i++) sizes.length ? sizes[sizes.length - 1 - (i % sizes.length)]++ : sizes.push(rest.length);
    const groups = [];
    let i = 0;
    for (const size of sizes) { groups.push(rest.slice(i, i + size)); i += size; }
    return '+' + [digits.slice(0, n), ...groups].filter(Boolean).join(' ');
  }
  function hashOf(text) {
    let h = 0;
    for (const ch of String(text)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
    return h;
  }
  function initials(name) {
    const words = String(name).trim().split(/\s+/).filter(w => /\p{L}/u.test(w));
    if (!words.length) return '';
    if (/\p{Script=Han}/u.test(words[0][0])) return words[0][0];
    const letters = words.slice(0, 2).map(w => [...w].find(ch => /\p{L}/u.test(ch)) || '');
    return letters.join('').toUpperCase();
  }
  function identity(row) {
    const isPhone = phoneLike(row.name);
    const phoneText = formatPhone(row.phone);
    const title = isPhone ? (phoneText || String(row.name || '').trim() || '未命名') : String(row.name).trim();
    const digits = digitsOf(row.phone);
    return {
      title, isPhone, phoneText,
      tail: digits.slice(-4),
      avatar: isPhone ? (digits.slice(-2) || '#') : (initials(row.name) || '#'),
      tone: hashOf(row.id || row.phone || title) % 6,
    };
  }

  // —— 客户想要什么（只用客户原话里摘出来的字段，不把我方推荐或报价当成客户需求）——
  function needInfo(row) {
    const f = row.ai?.fields || {};
    const what = [f.brand, f.vehicle].filter(Boolean).join(' ');
    const main = what ? what + (f.quantity ? ' × ' + f.quantity : '') : f.quantity ? '数量 ' + f.quantity : '';
    const dest = f.port || f.country || '';
    const known = FIELD_ORDER.filter(k => f[k]);
    const missing = [];
    if (!f.vehicle && !f.brand) missing.push('车型');
    if (!f.quantity) missing.push('数量');
    if (!dest) missing.push('目的港');
    let state;
    if (!row.ai?.at) state = row.scoring === 'error' ? 'failed' : row.scoring ? 'analyzing' : 'unscored';
    else if (!known.length) state = 'empty';
    else state = missing.length ? 'partial' : 'full';
    return {main, dest, known, missing, state, fields:f, failed:row.scoring === 'error'};
  }
  // 目的地正好是一个国家名时写成中文（tanzania / ZIMBABWE → 坦桑尼亚 / 津巴布韦）；港口、城市照客户原话
  function placeText(raw) {
    const text = String(raw || '').trim();
    const key = text.toLowerCase().replace(/[.\s]+$/, '');
    return (key && (CRM.geo?.countries || []).find(c => c.en.toLowerCase() === key)?.zh) || text;
  }
  const NEED_STATE_TEXT = {unscored:'尚未分析', analyzing:'分析中…', failed:'打分失败', empty:'暂未提取到需求'};
  const noteLine = note => String(note || '').split(/\n/).map(s => s.trim()).find(Boolean) || '';

  // 一句话记忆：只用已有事实拼出来，没有可靠信息就留空，不编
  function memory(row) {
    const need = needInfo(row);
    const stage = row.ai?.stage || '';
    const blockers = row.blockers || [];
    const pieces = [];
    if (need.main) pieces.push('想要 ' + need.main + (need.dest ? '，到 ' + need.dest : ''));
    else if (need.dest) pieces.push('目的地 ' + need.dest);
    if (stage && STAGE_SENTENCE[stage]) pieces.push(STAGE_SENTENCE[stage]);
    if (blockers.length) pieces.push('卡在' + blockers.join('、'));
    const sentence = pieces.length ? (row.country ? row.country + '号码的客户，' : '客户') + pieces.join('，') + '。' : '';
    const note = noteLine(row.note);
    const summary = row.noai ? '' : row.mem?.summary || '';
    return {sentence, note, summary, reason:row.ai?.reason || ''};
  }

  // —— 跟进状态：红＝客户等我，橙＝已逾期，黄＝今天，蓝＝已预约，灰＝等客户 ——
  function ruleText(row, intervals) {
    const days = (intervals || {})[row.grade];
    return row.grade && days ? row.grade + ' 类 ' + days + ' 天一跟' : '未打分，按 ' + ((intervals || {}).C || 30) + ' 天一跟';
  }
  function statusInfo(row, now, intervals) {
    if (row.bucket === 'reply') {
      return {kind:'reply', label:'客户等我 ' + duration(now - row.since), sub:'来信 ' + stamp(row.since, now), wait:now - row.since};
    }
    const diff = dayDiff(row.due, now);
    const why = row.reason === 'date' ? '你预约的 ' + dayLabel(row.due, now) : ruleText(row, intervals);
    if (diff < 0) return {kind:'overdue', label:'已逾期 ' + (-diff) + ' 天', sub:why, wait:now - row.due};
    if (diff === 0) return {kind:'today', label:'今天跟进', sub:why, wait:0};
    if (row.handled) return {kind:'handled', label:row.courtesy ? '客套回复，不用回' : '本轮已处理', sub:dayLabel(row.due, now) + '跟进', wait:0};
    if (row.reason === 'date') return {kind:'scheduled', label:dayLabel(row.due, now) + '跟进', sub:'你预约的日期', wait:0};
    if (row.lastOut && row.lastOut >= row.lastIn) {
      return {kind:'waiting', label:'等待客户回复 ' + duration(now - row.lastOut), sub:dayLabel(row.due, now) + '跟进', wait:0};
    }
    return {kind:'idle', label:'上次联系 ' + duration(now - row.last) + '前', sub:dayLabel(row.due, now) + '跟进', wait:0};
  }
  // 今日待办分组
  function todayGroup(row, now) {
    if (row.bucket === 'reply') return 'reply';
    const diff = dayDiff(row.due, now);
    if (diff < 0) return 'overdue';
    if (diff === 0) return 'today';
    if (diff <= 7) return 'upcoming';
    return 'rest';
  }

  // 下一步该做什么（详情面板最上面）
  function nextStep(row, now, intervals) {
    const s = statusInfo(row, now, intervals);
    const due = dayLabel(row.due, now);
    switch (s.kind) {
      case 'reply': return {kind:s.kind, who:'客户在等你回复', detail:'已等 ' + duration(now - row.since) + '，最后来信 ' + stamp(row.since, now)};
      case 'overdue': return {kind:s.kind, who:'该你主动跟进了', detail:'已逾期 ' + s.label.replace(/\D/g, '') + ' 天（' + s.sub + '）'};
      case 'today': return {kind:s.kind, who:'今天该跟进', detail:s.sub};
      case 'handled': return {kind:s.kind, who:row.courtesy ? '客户只回了客套话，不用再回' : '本轮已处理', detail:'客户最后来信 ' + stamp(row.lastIn, now) + '，下次 ' + due + '跟进'};
      case 'scheduled': return {kind:s.kind, who:'已预约跟进', detail:due + '（' + isoDay(row.due) + '）'};
      case 'waiting': return {kind:s.kind, who:'你在等客户回复', detail:'已 ' + duration(now - row.lastOut) + '，按 ' + ruleText(row, intervals) + '，' + due + '跟进'};
      default: return {kind:s.kind, who:'暂时不用联系', detail:'上次联系 ' + duration(now - row.last) + '前，' + due + '跟进'};
    }
  }

  // —— 排序 ——
  // 综合优先：价值（等级、阶段、你的关注）加上紧急程度（客户等了多久），客户当地深夜往后放一点
  function priority(row, now, night) {
    let score = {A:30, B:20, C:6, '':10}[row.grade || ''] ?? 10;
    score += {'谈价格':15, '已报价':12, '已下单':10, '已发货':4, '问需求中':4, '新询盘':2, '没下文':0, '不是买家':-25}[row.ai?.stage || ''] || 0;
    if (row.star) score += 15;
    if (row.bucket === 'reply') score += Math.min((now - row.since) / HOUR, 48) / 48 * 12;
    if (night) score -= 6;
    return score;
  }
  const SORTS = {
    priority:{label:'综合优先', hint:'按等级、阶段、你的关注和等待时长综合排序；客户当地深夜的稍往后'},
    grade:{label:'客户等级', hint:'A → B → C → 未打分'},
    wait:{label:'等待最久', hint:'客户等你最久的在前；其余按最后联系时间从早到晚'},
    recent:{label:'最近来信', hint:'客户最近发来消息的在前'},
    due:{label:'跟进日期', hint:'跟进时间最早的在前'},
    name:{label:'客户名称', hint:'按名称或号码'},
  };
  function sortRows(rows, mode, now, nightOf = () => false) {
    const byGrade = r => GRADE_RANK[r.grade || ''] ?? 3;
    const cmp = {
      priority:(a, b) => priority(b, now, nightOf(b)) - priority(a, now, nightOf(a)) || a.due - b.due,
      grade:(a, b) => byGrade(a) - byGrade(b) || (STAGE_RANK[a.ai?.stage || ''] ?? 7) - (STAGE_RANK[b.ai?.stage || ''] ?? 7) || b.last - a.last,
      wait:(a, b) => (b.bucket === 'reply') - (a.bucket === 'reply') || (a.bucket === 'reply' ? a.since - b.since : a.last - b.last),
      recent:(a, b) => (b.lastIn || 0) - (a.lastIn || 0) || b.last - a.last,
      due:(a, b) => a.due - b.due || byGrade(a) - byGrade(b),
      name:(a, b) => identity(a).title.localeCompare(identity(b).title, 'zh'),
    }[mode] || (() => 0);
    return rows.slice().sort((a, b) => cmp(a, b) || String(a.id).localeCompare(String(b.id)));
  }
  // 重点客户：阶段越靠近成交越前，同阶段按等级，再看紧急程度
  function focusSort(rows, now) {
    return rows.slice().sort((a, b) =>
      (STAGE_RANK[a.ai?.stage || ''] ?? 7) - (STAGE_RANK[b.ai?.stage || ''] ?? 7) ||
      (GRADE_RANK[a.grade || ''] ?? 3) - (GRADE_RANK[b.grade || ''] ?? 3) ||
      !!b.priority - !!a.priority || (b.ai?.lead?.total || 0) - (a.ai?.lead?.total || 0) ||
      (b.bucket === 'reply') - (a.bucket === 'reply') || b.last - a.last || String(a.id).localeCompare(String(b.id)));
  }

  // —— 搜索和筛选 ——
  function haystack(row) {
    const f = row.ai?.fields || {};
    return [row.name, identity(row).title, row.phone, row.country, row.ai?.stage, row.ai?.reason, row.ai?.question,
      row.note, ...(row.blockers || []), ...Object.values(f)].filter(Boolean).join(' \u0001 ').toLowerCase();
  }
  function searchMatch(row, query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return true;
    // 号码：允许带空格、加号、横线、括号
    if (/^[\d\s+().\-]+$/.test(q) && digitsOf(q).length >= 3) return digitsOf(row.phone).includes(digitsOf(q));
    const hay = haystack(row);
    return q.split(/\s+/).every(word => hay.includes(word.replace(/^\+/, '')));
  }
  const stageOf = row => row.ai?.stage || '';
  function intentScore(r) {
    const i = r.wb?.intent;
    if (!i || i.status === 'won' || i.score === null || i.score === undefined) return null;
    return i.score;
  }
  const isFocus = row => row.grade === 'A' || row.grade === 'B' || FOCUS_STAGES.includes(stageOf(row)) || row.star === true;
  const METRIC_TEST = {
    all:() => true,
    reply:r => r.bucket === 'reply',
    followup:(r, now) => ['overdue', 'today'].includes(todayGroup(r, now)),
    A:r => r.grade === 'A',
    quoted:r => QUOTED.includes(stageOf(r)),
    cold:r => r.cold === true,
  };
  const FLAG_TEST = {
    star:r => r.star === true,
    reply:r => r.bucket === 'reply',
    overdue:(r, now) => todayGroup(r, now) === 'overdue',
    handled:r => r.handled === true,
    stale:r => r.aiStale === true,
    day:(r, now, local) => !!local && !local.night,
    night:(r, now, local) => !!local && local.night,
    // 采购意向（工作台算的 0–100，和 A/B/C 无关）
    iHigh:r => intentScore(r) >= 60,
    iLow:r => intentScore(r) !== null && intentScore(r) < 40,
    iUp:r => (r.wb?.intent?.change?.delta || 0) > 0 && !r.wb.intent.change.first,
    iDown:r => (r.wb?.intent?.change?.delta || 0) < 0,
    iReview:r => r.wb?.intent?.review === true,
  };
  const FLAG_LABELS = {star:'我的关注', reply:'等我回复', overdue:'已逾期', handled:'本轮已处理', stale:'分析待更新',
    day:'当地白天', night:'当地夜间', iHigh:'意向 60 分以上', iLow:'意向 40 分以下', iUp:'7 天内上升', iDown:'7 天内下降',
    iReview:'意向待复核'};
  function emptyFilter() {
    return {q:'', grades:[], country:'', stage:'', src:'', flags:[], metric:'', day:null};
  }
  function filterActive(f) {
    return !!(f.q || f.grades.length || f.country || f.stage || f.src || f.flags.length || f.metric || f.day !== null);
  }
  function calendarMatch(row, offset, now) {
    if (row.bucket === 'reply') return false;
    const diff = dayDiff(row.due, now);
    return offset === 0 ? diff <= 0 : diff === offset;
  }
  function matches(row, f, now) {
    if (f.grades.length && !f.grades.includes(row.grade || '')) return false;
    if (f.country && row.country !== f.country) return false;
    if (f.stage && (stageOf(row) || UNKNOWN_STAGE) !== f.stage) return false;
    if (f.src && (row.src === 'fb' ? 'fb' : 'other') !== f.src) return false;
    if (f.metric && !METRIC_TEST[f.metric]?.(row, now)) return false;
    if (f.day !== null && !calendarMatch(row, f.day, now)) return false;
    if (f.flags.length) {
      const local = localInfo(row.zones, now);
      if (!f.flags.every(flag => FLAG_TEST[flag]?.(row, now, local))) return false;
    }
    return searchMatch(row, f.q);
  }

  // —— 顶部指标（同一个客户可能同时算在几个指标里，不能相加）——
  function metrics(rows, now) {
    const count = test => rows.filter(test).length;
    const grade = (list, g) => list.filter(r => r.grade === g).length;
    const reply = rows.filter(r => r.bucket === 'reply');
    const groups = rows.map(r => todayGroup(r, now));
    const overdue = groups.filter(g => g === 'overdue').length, today = groups.filter(g => g === 'today').length;
    const A = rows.filter(r => r.grade === 'A');
    const quoted = rows.filter(r => QUOTED.includes(stageOf(r)));
    const cold = rows.filter(r => r.cold === true);
    const unscored = count(r => !r.grade);
    const longest = reply.reduce((m, r) => Math.max(m, now - r.since), 0);
    const ab = list => {
      const a = grade(list, 'A'), b = grade(list, 'B');
      return a || b ? '其中 ' + [a ? 'A 类 ' + a : '', b ? 'B 类 ' + b : ''].filter(Boolean).join(' · ') : '';
    };
    return [
      {key:'all', icon:'users', label:'全部客户', value:rows.length, aux:unscored ? unscored + ' 位未打分' : '全部已打分'},
      {key:'reply', icon:'inbox', label:'等我回复', value:reply.length, tone:'reply',
        aux:reply.length ? (ab(reply) || '最久等了 ' + duration(longest)) : '没有客户在等'},
      {key:'followup', icon:'calendar', label:'今日及逾期跟进', value:overdue + today, tone:'overdue',
        aux:overdue + today ? '逾期 ' + overdue + ' · 今天 ' + today : '今天没有要跟进的'},
      {key:'A', icon:'target', label:'A 类重点客户', value:A.length, tone:'brand',
        aux:A.length ? ['已报价', '谈价格'].map(s => s + ' ' + A.filter(r => stageOf(r) === s).length).join(' · ') : '暂无'},
      {key:'quoted', icon:'tag', label:'已报价 / 谈价格', value:quoted.length,
        aux:quoted.length ? ab(quoted) || '暂无 A/B 类' : '暂无'},
      {key:'cold', icon:'hourglass', label:'超过 14 天未联系', value:cold.length,
        aux:cold.length ? ab(cold) || '没有 A/B 类' : '没有'},
    ];
  }

  // —— 未来 7 天跟进计划（不含「等我回复」，那是回复任务，不是跟进）——
  function calendar(rows, now) {
    const days = [];
    for (let i = 0; i < 7; i++) {
      const ms = addDays(now, i);
      const list = rows.filter(r => calendarMatch(r, i, now));
      const overdue = i === 0 ? list.filter(r => r.bucket !== 'reply' && dayDiff(r.due, now) < 0).length : 0;
      days.push({offset:i, ms, iso:isoDay(ms), week:i === 0 ? '今天' : i === 1 ? '明天' : WEEK[new Date(ms).getDay()],
        date:(new Date(ms).getMonth() + 1) + '/' + new Date(ms).getDate(), count:list.length,
        a:list.filter(r => r.grade === 'A').length, overdue});
    }
    return days;
  }

  // —— 数据概览 ——
  function breakdown(rows) {
    const grades = {A:0, B:0, C:0, '':0};
    const countries = new Map(), stages = new Map(), sources = {fb:0, other:0};
    for (const r of rows) {
      grades[r.grade || '']++;
      const c = r.country || '未知国家';
      const entry = countries.get(c) || {name:c, iso:r.iso || '', count:0, A:0, B:0};
      if (!entry.iso && r.iso) entry.iso = r.iso;     // 国家排行前面画小国旗用
      entry.count++;
      if (r.grade === 'A' || r.grade === 'B') entry[r.grade]++;
      countries.set(c, entry);
      const s = stageOf(r) || UNKNOWN_STAGE;
      stages.set(s, (stages.get(s) || 0) + 1);
      sources[r.src === 'fb' ? 'fb' : 'other']++;
    }
    const countryList = [...countries.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh'));
    const stageList = [...PIPELINE, ...SIDE, UNKNOWN_STAGE].map(name => ({name, count:stages.get(name) || 0}));
    return {total:rows.length, grades, countries:countryList, stages:stageList, sources};
  }

  // 按阶段分列（看板视图）
  function stageColumns(rows) {
    const map = new Map([...PIPELINE, ...SIDE, UNKNOWN_STAGE].map(s => [s, []]));
    for (const r of rows) map.get(stageOf(r) || UNKNOWN_STAGE)?.push(r);
    return map;
  }

  // 预约跟进的快捷日期
  function quickDates(now) {
    return [
      {label:'明天', iso:isoDay(addDays(now, 1))},
      {label:'2 天后', iso:isoDay(addDays(now, 2))},
      {label:'3 天后', iso:isoDay(addDays(now, 3))},
      {label:'7 天后', iso:isoDay(addDays(now, 7))},
      {label:'下周一', iso:isoDay(nextMonday(now))},
    ];
  }

  CRM.model = {
    MINUTE, HOUR, DAY, WEEK, PIPELINE, SIDE, UNKNOWN_STAGE, FIELD_ORDER, FIELD_LABELS, GRADE_RANK, STAGE_RANK,
    SORTS, FLAG_LABELS, NEED_STATE_TEXT, FOCUS_STAGES, QUOTED,
    startOfDay, dayDiff, isoDay, addDays, clock, duration, dayLabel, stamp, nextMonday, localInfo,
    digitsOf, phoneLike, formatPhone, initials, identity, needInfo, placeText, noteLine, memory,
    ruleText, statusInfo, todayGroup, nextStep, priority, sortRows, focusSort,
    searchMatch, isFocus, stageOf, emptyFilter, filterActive, matches, calendarMatch,
    metrics, calendar, breakdown, stageColumns, quickDates,
  };
})();
