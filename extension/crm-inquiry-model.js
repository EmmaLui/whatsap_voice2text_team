// 询盘分析的数据计算（不碰页面，方便测试）。日期一律按北京时间（UTC+8），每天 00:00 到次日 00:00 前。
// 新增客户 = 高质量 + 普通 + 浅层 + 待分析（首次来信那天的质量，之后的进展不改它）。
// 有效询盘 = 高质量 + 普通；比率都除以新增客户，新增为 0 时显示「—」，不当成 0%。
// 仅来电客户、我方主动开发的客户单独统计，不算进新增客户。
// 没核对完的日子标成「不完整」：趋势图上画成缺口，不画成 0，也不拿来做环比。
// 1.21.0：来源分六类（只认第一条来信上的广告标记，认不出的算「来源未确认」，不猜成广告）；
// 实质互动（客户自己说出需求）和「只发了广告自带那句话」分开，分不清的记「未知」，不算进任何一边。
// 1.22.2：询盘分析只分析广告进来的客户（Facebook / Instagram / 其他广告）。自然询盘（含地推来的客户）、来源未确认、
// 仅来电、主动开发都不算进来，页面只说一句这段时间另有几位（others）；他们在客户看板里照常跟进。
(() => {
  const CRM = globalThis.CRM = globalThis.CRM || {};
  const DAY = 86400000, HOUR = 3600000, BJ = 8 * HOUR;
  const LEVELS = ['high', 'normal', 'shallow', 'pending'];
  const LEVEL_TEXT = {high:'高质量询盘', normal:'普通询盘', shallow:'浅层线索', pending:'待分析'};
  const LEVEL_SHORT = {high:'高质量', normal:'普通', shallow:'浅层', pending:'待分析'};
  const SOURCE_TEXT = {fb:'Facebook 广告', ig:'Instagram 广告', ad:'其他广告', organic:'自然询盘', unknown:'来源未确认',
    call:'来电', outbound:'主动开发'};
  // 全局来源筛选。key 为空 = 全部广告（页面拿到的数据已经只剩广告客户）
  const SOURCES = [
    {key:'', label:'全部广告', short:'全部广告'}, {key:'fb', label:'Facebook 广告', short:'Facebook'},
    {key:'ig', label:'Instagram 广告', short:'Instagram'}, {key:'ad', label:'其他广告', short:'其他广告'},
  ];
  const SOURCE_TIP = {
    fb:'第一条来信带 Facebook 广告标记', ig:'第一条来信带 Instagram 广告标记', ad:'第一条来信带广告标记，但看不出是哪个平台',
    organic:'读到了聊天开头，第一条来信上没有广告标记（WhatsApp 个别情况下可能不带标记）',
    unknown:'没读到广告标记的依据（只打电话、待核实或旧数据），不当成广告也不当成自然询盘',
  };
  const ENGAGE_TEXT = {real:'实质互动', prefill:'仅广告话术', none:'无实质内容', unknown:'未知'};
  const KEY_MARKETS = ['TZ', 'ZW', 'ZM', 'UG', 'CD', 'KE', 'CI', 'SN'];
  const MODES = [
    {key:'new', label:'新增数量', rate:false}, {key:'high', label:'高质量数量', rate:false},
    {key:'highRate', label:'高质量率', rate:true},
  ];
  const WEEK = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  const RANGES = [
    {key:'today', label:'今天'}, {key:'yesterday', label:'昨天'}, {key:'d7', label:'近 7 天'},
    {key:'d14', label:'近 14 天'}, {key:'d30', label:'近 30 天'}, {key:'month', label:'本月'},
    {key:'lastMonth', label:'上月'}, {key:'custom', label:'自定义'},
  ];

  const pad = n => String(n).padStart(2, '0');
  function bjDay(t) {
    const d = new Date(t + BJ);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }
  function bjStart(day) {
    const [y, m, d] = day.split('-').map(Number);
    return Date.UTC(y, m - 1, d) - BJ;
  }
  const addDays = (day, n) => bjDay(bjStart(day) + n * DAY + HOUR);
  const bjHour = t => new Date(t + BJ).getUTCHours();
  const bjTime = t => { const d = new Date(t + BJ); return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()); };
  const shortDay = day => Number(day.slice(5, 7)) + '/' + Number(day.slice(8, 10));
  function daysBetween(from, to) {
    const out = [];
    for (let d = from; d <= to && out.length < 800; d = addDays(d, 1)) out.push(d);
    return out;
  }
  const validDay = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && bjDay(bjStart(s) + HOUR) === s;

  // 日期范围。cutoff：只算到这一天的这个时刻（今天截至现在；和昨天比时昨天也截到同一时刻）
  function rangeOf(key, now, custom = {}) {
    const today = bjDay(now);
    const month = today.slice(0, 8) + '01';
    let from = today, to = today, label = '今天';
    if (key === 'yesterday') { from = to = addDays(today, -1); label = '昨天'; }
    else if (key === 'd7') { from = addDays(today, -6); label = '近 7 天'; }
    else if (key === 'd14') { from = addDays(today, -13); label = '近 14 天'; }
    else if (key === 'd30') { from = addDays(today, -29); label = '近 30 天'; }
    else if (key === 'month') { from = month; label = '本月'; }
    else if (key === 'lastMonth') { to = addDays(month, -1); from = to.slice(0, 8) + '01'; label = '上月'; }
    else if (key === 'custom' && validDay(custom.from) && validDay(custom.to)) {
      from = custom.from <= custom.to ? custom.from : custom.to;
      to = custom.from <= custom.to ? custom.to : custom.from;
      if (to > today) to = today;
      if (from > to) from = to;
      label = from === to ? shortDay(from) : shortDay(from) + ' – ' + shortDay(to);
    } else key = key === 'custom' ? 'today' : key;
    const days = daysBetween(from, to);
    const cutoff = to === today ? now - bjStart(today) : DAY;
    return {key, from, to, days, label, today, cutoff, partial:to === today};
  }
  // 对比的上一个时段：一样长、紧挨在前面；包含今天时，上一段的最后一天也只算到同一时刻（同时段对比）
  function priorOf(range) {
    const n = range.days.length;
    const to = addDays(range.from, -1), from = addDays(range.from, -n);
    return {key:'prior', from, to, days:daysBetween(from, to), label:range.key === 'today' ? '昨天同一时段' : '上一时段',
      today:range.today, cutoff:range.key === 'today' ? range.cutoff : DAY, partial:false};
  }
  // 一次要向本机服务要哪段：所选时段 + 对比时段 + 「今天」时的 7 天趋势
  function fetchSpan(range) {
    const prior = priorOf(range);
    let from = prior.from;
    if (range.days.length < 7) { const d = addDays(range.to, -6); if (d < from) from = d; }
    if (range.days.length < 14) { const d = addDays(range.to, -13); if (d < from) from = d; }
    // 建议和周报、月报要看近 7 / 30 天和它们前一段，往前多取 62 天
    const d62 = addDays(range.to, -62);
    if (d62 < from) from = d62;
    return {from, to:range.to};
  }

  // —— 记录 ——
  function isoOf(rec) {
    if (rec.iso) return rec.iso;
    const phone = rec.phone || '';
    return phone && typeof v2tIsoOf === 'function' ? v2tIsoOf(phone) : '';
  }
  function geoOf(iso) {
    const hit = (CRM.geo?.countries || []).find(c => c.iso === iso);
    if (hit) return {iso, zh:hit.zh, en:hit.en, africa:true};
    // 非洲以外：用 zones.js 的区号表找中文名
    const codes = typeof v2tIsoCodes === 'object' ? v2tIsoCodes : {};
    const code = Object.keys(codes).find(k => codes[k] === iso);
    const zh = code && typeof v2tCountryOf === 'function' ? v2tCountryOf(code) : '';
    return {iso, zh:iso ? (zh || iso) : '未知国家', en:'', africa:false};
  }
  function norm(rec) {
    const level = rec.type === 'inquiry' ? (rec.first?.level || 'pending') : '';
    const out = {...rec, iso:isoOf(rec), level, nowLevel:rec.now?.level || level || ''};
    out.source = srcOf(out);
    out.eng = engageOf(out);
    return out;
  }
  // 来源：只认 WhatsApp 第一条来信带的广告标记；没有依据的一律「来源未确认」
  function srcOf(rec) {
    if (rec.type === 'outbound') return 'outbound';
    if (['fb', 'ig', 'ad'].includes(rec.src)) return rec.src;
    if (rec.src === 'organic' && rec.type !== 'call') return 'organic';
    return 'unknown';
  }
  const isAd = key => key === 'fb' || key === 'ig' || key === 'ad';
  // 广告进来的客户（含首次日期待核实里认得出广告的）
  const adOnly = rec => isAd(rec.source || srcOf(rec));
  // 这段时间没算进广告分析的客户：自然询盘（含地推）、来源未确认、仅来电、主动开发；iso 跟着页面的国家筛选
  function others(records, range, iso = '') {
    const rest = records.map(r => r.level !== undefined ? r : norm(r)).filter(r => !adOnly(r) &&
      (!iso || (r.iso || '') === (iso === '?' ? '' : iso)));
    const t = summarize(rest, range).total;
    const out = {organic:t.src.organic, unknown:t.src.unknown, calls:t.calls, outbound:t.outbound};
    out.total = out.organic + out.unknown + out.calls + out.outbound;
    return out;
  }
  const OTHER_TEXT = [['organic', '自然询盘（含地推）'], ['outbound', '主动开发'], ['calls', '仅来电'], ['unknown', '来源未确认']];
  const othersText = o => OTHER_TEXT.filter(([k]) => o?.[k]).map(([k, label]) => label + (label.endsWith('）') ? '' : ' ') + o[k] + ' 位').join('、');
  const matchSrc = (rec, key) => !key || (rec.source || srcOf(rec)) === key;
  // 实质互动：本机服务按客户每条消息判断后给 engage（1.21.0 第二步）；没有时按首日质量推：
  // 高质量 = 客户自己说了具体需求；浅层 = 没有实质内容；广告客户只有那句广告原话（cat=ad）= 仅广告话术；
  // 广告客户的「想了解 / 问价」分不清是不是广告自带的那句话 → 未知；自然询盘客户自己打的字 = 实质互动。
  function engageOf(rec) {
    if (rec.type !== 'inquiry') return '';
    const given = typeof rec.engage === 'string' ? rec.engage : rec.engage?.state;
    if (['real', 'prefill', 'none', 'unknown'].includes(given)) return given;
    const level = rec.level ?? rec.first?.level ?? 'pending';
    if (level === 'high') return 'real';
    if (level === 'shallow') return 'none';
    if (level !== 'normal') return 'unknown';
    if (rec.first?.cat === 'ad') return 'prefill';
    const src = rec.source || srcOf(rec);
    return src === 'organic' ? 'real' : 'unknown';
  }
  const LEVEL_UP = {pending:0, shallow:1, normal:2, high:3};
  const upgraded = rec => rec.type === 'inquiry' && rec.nowLevel && rec.level && LEVEL_UP[rec.nowLevel] > LEVEL_UP[rec.level];

  // 客户当地时间：按号码区号找时区（刚果（金）这类跨时区的取第一个城市）
  const zoneMemo = new Map();
  function zoneOf(rec) {
    const digits = String(rec.phone || '').replace(/\D/g, '');
    const key = digits.slice(0, 4) + '|' + (rec.iso || '');
    if (zoneMemo.has(key)) return zoneMemo.get(key);
    let region = digits && typeof v2tRegionOf === 'function' ? v2tRegionOf(digits) : null;
    if (!region && rec.iso && typeof v2tIsoCodes === 'object' && typeof v2tRegionOf === 'function') {
      const code = Object.keys(v2tIsoCodes).find(k => v2tIsoCodes[k] === rec.iso);
      region = code ? v2tRegionOf(code) : null;
    }
    const zone = region?.[0]?.[1] || '';
    zoneMemo.set(key, zone);
    return zone;
  }
  const clockMemo = new Map();
  const WD = {Mon:0, Tue:1, Wed:2, Thu:3, Fri:4, Sat:5, Sun:6};
  // 某一时刻是星期几（0 = 周一）、几点。tz = 'bj' 北京时间；'local' 客户当地时间（时区未知返回 null）
  function clockOf(rec, tz = 'bj') {
    if (tz !== 'local') { const d = new Date(rec.t + BJ); return {hour:d.getUTCHours(), wd:(d.getUTCDay() + 6) % 7}; }
    const zone = zoneOf(rec);
    if (!zone || typeof Intl === 'undefined') return null;
    try {
      let f = clockMemo.get(zone);
      if (!f) { f = new Intl.DateTimeFormat('en-US', {timeZone:zone, hour:'numeric', hourCycle:'h23', weekday:'short'}); clockMemo.set(zone, f); }
      const parts = Object.fromEntries(f.formatToParts(rec.t).map(p => [p.type, p.value]));
      const hour = Number(parts.hour) % 24, wd = WD[parts.weekday];
      return Number.isFinite(hour) && wd !== undefined ? {hour, wd} : null;
    } catch { return null; }
  }
  // 星期 × 小时：每格多少位新增、多少位高质量；时区不明的单独数出来，不硬塞进某一格
  function heat(list, tz = 'bj') {
    const all = Array.from({length:7}, () => Array(24).fill(0)), high = Array.from({length:7}, () => Array(24).fill(0));
    const hours = Array.from({length:24}, () => ({all:0, high:0}));
    let skipped = 0, max = 0;
    for (const rec of list) {
      const c = clockOf(rec, tz);
      if (!c) { skipped++; continue; }
      all[c.wd][c.hour]++;
      hours[c.hour].all++;
      if (rec.level === 'high') { high[c.wd][c.hour]++; hours[c.hour].high++; }
      max = Math.max(max, all[c.wd][c.hour]);
    }
    return {all, high, hours, max, skipped, counted:list.length - skipped};
  }
  // 在这个时段里（含同一时刻截止）
  function within(rec, range) {
    if (!rec.day || rec.day < range.from || rec.day > range.to) return false;
    if (rec.day === range.to && range.cutoff < DAY) return rec.t - bjStart(rec.day) <= range.cutoff;
    return true;
  }
  function empty() {
    return {new:0, high:0, normal:0, shallow:0, pending:0, effective:0, calls:0, outbound:0, effRate:null, highRate:null,
      real:0, prefill:0, none:0, unknown:0, up:0, src:{fb:0, ig:0, ad:0, organic:0, unknown:0},
      list:[], callList:[]};
  }
  function finish(s) {
    s.effective = s.high + s.normal;
    s.effRate = s.new ? s.effective / s.new : null;
    s.highRate = s.new ? s.high / s.new : null;
    return s;
  }
  // 汇总：总数、按国家、按天、按小时。只算 type 为 inquiry（新增）、call（仅来电）、outbound（主动开发）的
  function summarize(records, range) {
    const total = empty();
    const countries = new Map(), days = new Map(), hours = Array.from({length:24}, () => ({...empty()}));
    for (const d of range.days) days.set(d, empty());
    for (const raw of records) {
      const rec = raw.level !== undefined ? raw : norm(raw);
      if (!within(rec, range)) continue;
      const iso = rec.iso || '';
      if (!countries.has(iso)) countries.set(iso, {...empty(), iso});
      const c = countries.get(iso), d = days.get(rec.day);
      if (rec.type === 'inquiry') {
        const eng = rec.eng || engageOf(rec), src = rec.source || srcOf(rec), up = upgraded(rec);
        for (const s of [total, c, d, hours[bjHour(rec.t)]]) {
          if (!s) continue;
          s.new++; s[rec.level]++; s.list.push(rec);
          if (eng) s[eng]++;
          if (up) s.up++;
          if (src in s.src) s.src[src]++;
        }
      } else if (rec.type === 'call') {
        for (const s of [total, c, d]) { if (!s) continue; s.calls++; s.callList.push(rec); }
      } else if (rec.type === 'outbound') {
        for (const s of [total, c, d]) if (s) s.outbound++;
      }
    }
    for (const s of [total, ...countries.values(), ...days.values(), ...hours]) finish(s);
    for (const [iso, c] of countries) if (!c.new && !c.calls && !c.outbound) countries.delete(iso);
    return {total, countries, days, hours};
  }
  // 全局筛选：来源 + 国家（'?' = 未知国家）
  function scope(records, f = {}) {
    return records.filter(rec => matchSrc(rec, f.src) && (!f.iso || (rec.iso || '') === (f.iso === '?' ? '' : f.iso)));
  }
  const rate = (a, b) => b ? a / b : null;
  // 变化幅度：+3（+27%）；上一段是 0 时只写差值
  function change(cur, prev) {
    if (cur === null || prev === null || cur === undefined || prev === undefined) return null;
    const diff = cur - prev;
    return {diff, pct:prev ? diff / prev : null, dir:Math.sign(diff)};
  }
  const fmtPct = r => r === null || r === undefined ? '' : (r > 0 ? '+' : r < 0 ? '−' : '') + Math.round(Math.abs(r) * 100) + '%';
  const fmtDiff = n => n > 0 ? '+' + n : n < 0 ? '−' + Math.abs(n) : '持平';
  const fmtRate = r => r === null || r === undefined ? '—' : (Math.round(r * 1000) / 10).toFixed(1) + '%';
  const fmtShare = r => r === null || r === undefined ? '—' : Math.round(r * 100) + '%';

  // 数据是否完整：时段里每一天都核对完了
  function coverageOf(range, coverage = {}) {
    const bad = range.days.filter(d => !coverage[d]?.complete);
    const unchecked = Math.max(0, ...range.days.map(d => coverage[d]?.unchecked || 0));
    return {complete:!bad.length, incomplete:bad, unchecked};
  }
  // 环比：两段都完整才比较
  function compare(cur, prev, curOk, prevOk, isRate = false) {
    if (!curOk || !prevOk) return {ok:false, text:'历史数据不完整，暂不对比'};
    if (cur === null || prev === null) return {ok:false, text:'没有可对比的数据'};
    const diff = cur - prev;
    if (isRate) {
      const pts = Math.round(diff * 1000) / 10;
      return {ok:true, diff, dir:Math.sign(pts), text:(pts > 0 ? '+' : '') + pts.toFixed(1) + ' 个百分点'};
    }
    return {ok:true, diff, dir:Math.sign(diff), text:diff === 0 ? '持平' : (diff > 0 ? '+' : '') + diff};
  }

  // 每天的堆叠数据；没核对完的那天 complete=false（图上画成缺口，不画 0）
  function daily(records, days, coverage = {}, cutoffDay = '', cutoff = DAY) {
    return days.map(day => {
      const r = {key:'d', from:day, to:day, days:[day], cutoff:day === cutoffDay ? cutoff : DAY};
      const s = summarize(records, r).total;
      return {day, ...s, complete:!!coverage[day]?.complete, partial:!!coverage[day]?.partial};
    });
  }
  function countryTrend(records, days, isos, coverage = {}) {
    const out = {};
    for (const iso of isos) out[iso] = days.map(day => ({day, value:coverage[day]?.complete ? 0 : null}));
    const index = new Map(days.map((d, i) => [d, i]));
    for (const raw of records) {
      const rec = raw.level !== undefined ? raw : norm(raw);
      if (rec.type !== 'inquiry' || !(rec.iso in out) || !index.has(rec.day)) continue;
      const p = out[rec.iso][index.get(rec.day)];
      p.value = (p.value || 0) + 1;
    }
    return out;
  }
  // 国家排行：新增多的在前；非洲以外和未知国家放在后面单独一组，但都算进总数
  function ranking(summary, sort = 'new') {
    const list = [...summary.countries.values()].filter(c => c.new || c.calls).map(c => ({...c, ...geoOf(c.iso)}));
    const key = {new:c => c.new, effective:c => c.effective, high:c => c.high, effRate:c => c.effRate ?? -1,
      highRate:c => c.highRate ?? -1, calls:c => c.calls}[sort] || (c => c.new);
    list.sort((a, b) => key(b) - key(a) || b.new - a.new || b.high - a.high || a.zh.localeCompare(b.zh, 'zh'));
    return {africa:list.filter(c => c.africa), other:list.filter(c => !c.africa)};
  }
  // 地图上色：数量按最大值分 5 档；比率按固定的 0–100% 分 5 档。0 和未知（没有新增，比率无从算起）分开
  function mapValue(c, mode) {
    // 比率模式下没有新增的国家算不出比率：是「未知」，不是 0%
    if (!c) return mode === 'effRate' || mode === 'highRate' ? {value:null, unknown:true} : {value:0, unknown:false};
    if (mode === 'effRate' || mode === 'highRate') return {value:c[mode], unknown:c[mode] === null, few:c.new < 5};
    return {value:c[mode] || 0, unknown:false};
  }
  function bin(value, mode, max) {
    if (value === null || value === undefined) return -2;
    if (mode === 'effRate' || mode === 'highRate') return Math.min(4, Math.floor(value * 5 - 1e-9 < 0 ? 0 : value * 5 - 1e-9));
    if (!value) return -1;
    if (max <= 5) return Math.min(4, value - 1);
    return Math.min(4, Math.floor((value - 1) / max * 5));
  }
  // 每一档实际包含哪些数（按 bin 的算法数出来，不会和上色对不上）
  function legend(mode, max) {
    if (mode === 'effRate' || mode === 'highRate') return ['0–20%', '20–40%', '40–60%', '60–80%', '80–100%'];
    const groups = Array.from({length:5}, () => []);
    for (let v = 1; v <= Math.max(1, max); v++) groups[bin(v, mode, max)].push(v);
    return groups.map(g => !g.length ? '' : g.length === 1 ? String(g[0]) : g[0] + '–' + g[g.length - 1]);
  }

  // 简报：只用手上真有的数，不推算成本、ROI、成交；样本少时说明仅供参考
  function brief(cur, prior, ctx) {
    const t = cur.total, lines = [];
    const when = ctx.range.key === 'today' ? '今天（截至 ' + bjTime(ctx.now) + '）' : ctx.range.label;
    if (!t.new && !t.calls) {
      lines.push(when + '还没有新客户来询盘。');
    } else {
      lines.push(when + '新增 ' + t.new + ' 位客户，有效询盘 ' + t.effective + ' 位（' + fmtRate(t.effRate) +
        '），其中高质量 ' + t.high + ' 位（' + fmtRate(t.highRate) + '）。');
      const rank = ranking(cur).africa.concat(ranking(cur).other);
      const top = rank[0];
      if (top && t.new) {
        let s = top.zh + '最多，' + top.new + ' 位';
        if (top.high) s += '，高质量 ' + top.high + ' 位';
        s += '（占新增 ' + fmtShare(rate(top.new, t.new)) + '）';
        const second = rank[1];
        if (second?.new) s += '；其次是' + second.zh + ' ' + second.new + ' 位' + (second.high ? '' : (second.normal === second.new ? '，都是普通询盘' : ''));
        lines.push(s + '。');
      }
      const hq = rank.filter(c => c.high).map(c => c.zh + ' ' + c.high);
      if (hq.length > 1) lines.push('高质量询盘来自：' + hq.join('、') + '。');
      if (t.pending) lines.push(t.pending + ' 位还没判断询盘质量（没有文字消息或待 AI 分析）。');
      if (t.calls) lines.push('另有 ' + t.calls + ' 位只打了电话、没发消息。');
      if (t.outbound) lines.push('我方主动开发并得到回复的 ' + t.outbound + ' 位，单独统计。');
    }
    if (ctx.unverified) lines.push(ctx.unverified + ' 位客户首次日期待核实，没有算进新增。');
    if (!ctx.complete) lines.push('这段时间有 ' + ctx.incomplete + ' 天的聊天还没核对完，数字可能偏少。');
    if (t.new && t.new < 5) lines.push('样本只有 ' + t.new + ' 位，比率仅供参考。');
    else if (ctx.priorComplete && ctx.complete && prior.total.new) {
      const d = t.new - prior.total.new;
      lines.push('和' + (ctx.range.key === 'today' ? '昨天同一时段' : '上一时段') + '比，新增' +
        (d === 0 ? '持平' : (d > 0 ? '多 ' : '少 ') + Math.abs(d) + ' 位') + '。');
    }
    return lines;
  }

  // —— 新增客户列表 ——
  const LEVEL_RANK = {high:0, normal:1, shallow:2, pending:3, '':4};
  function sortList(list, key = 'quality') {
    const by = {
      quality:(a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level] || b.t - a.t,
      time:(a, b) => b.t - a.t,
      timeAsc:(a, b) => a.t - b.t,
      country:(a, b) => (a.iso || 'ZZ').localeCompare(b.iso || 'ZZ') || LEVEL_RANK[a.level] - LEVEL_RANK[b.level] || b.t - a.t,
    }[key] || ((a, b) => b.t - a.t);
    return list.slice().sort(by);
  }
  function matchList(rec, row, f) {
    if (f.iso && (rec.iso || '') !== (f.iso === '?' ? '' : f.iso)) return false;
    if (f.level && rec.level !== f.level) return false;
    if (f.effective && !['high', 'normal'].includes(rec.level)) return false;
    if (f.day && rec.day !== f.day) return false;
    if (f.hour !== undefined && f.hour !== null && f.hour !== '') {
      const c = clockOf(rec, f.tz || 'bj');
      if (!c || c.hour !== Number(f.hour)) return false;
    }
    if (f.src && !matchSrc(rec, f.src)) return false;
    if (f.engage && (rec.eng || engageOf(rec)) !== f.engage) return false;
    if (f.up && !upgraded(rec)) return false;
    if (f.heat && (() => { const c = clockOf(rec, f.heat.tz); return !c || c.wd !== f.heat.wd || (f.heat.hour !== undefined && c.hour !== f.heat.hour); })()) return false;
    if (f.grade !== undefined && f.grade !== '' && f.grade !== null) {
      if ((row?.grade || '-') !== f.grade) return false;
    }
    if (f.waiting && row?.bucket !== 'reply') return false;
    if (f.q) {
      const q = f.q.toLowerCase();
      const hay = [rec.name, rec.phone, rec.country, geoOf(rec.iso).zh, rec.first?.reason, row?.ai?.reason,
        ...Object.values(row?.ai?.fields || {}), row?.note].filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }

  const api = {DAY, HOUR, BJ, LEVELS, LEVEL_TEXT, LEVEL_SHORT, SOURCE_TEXT, SOURCES, SOURCE_TIP, ENGAGE_TEXT, KEY_MARKETS,
    MODES, RANGES, WEEK, bjDay, bjStart, addDays, bjHour, bjTime, shortDay, daysBetween, validDay, rangeOf, priorOf, fetchSpan,
    isoOf, geoOf, norm, srcOf, isAd, adOnly, others, othersText, matchSrc, engageOf, upgraded, zoneOf, clockOf, heat, scope, change, fmtPct, fmtDiff,
    within, summarize, rate, fmtRate, fmtShare, coverageOf, compare, daily, countryTrend,
    ranking, mapValue, bin, legend, brief, sortList, matchList};
  CRM.inq = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})();
