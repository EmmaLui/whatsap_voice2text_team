// 中国与非洲营销日历：把 crm-calendar-data.js 里的事项变成某年某月的日子，和「什么时候提醒」。
// 只算日期：不读客户资料、不推荐客户、不生成消息、不联网、不调用 AI。
// 你的设置（这次知道了、改过或确认的日期、提醒开关、自己加的日子）存在本机服务里，这里只读：
//   {marks:{编号:时间}, dates:{编号:[开始, 结束]}, bells:{事项:开关}, custom:[…]}
// 编号：事项@年份（伊斯兰节日同一年第二次带 b）；一组国家共有的日子，某国单独确认后是 事项@年份.国家代码。
(() => {
  const CRM = globalThis.CRM = globalThis.CRM || {};
  const D = CRM.calData;
  const DAY = 86400000;

  // —— 日期小工具：全部用 YYYY-MM-DD 文字，不受时区和夏令时影响 ——
  const utc = iso => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
  const isoOf = ms => new Date(ms).toISOString().slice(0, 10);
  const add = (iso, n) => isoOf(utc(iso) + n * DAY);
  const diff = (a, b) => Math.round((utc(a) - utc(b)) / DAY);
  const pad = n => String(n).padStart(2, '0');
  const todayOf = now => { const d = new Date(now); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  const weekday = iso => new Date(utc(iso)).getUTCDay();
  const valid = iso => typeof iso === 'string' && /^20\d\d-\d\d-\d\d$/.test(iso) && isoOf(utc(iso)) === iso;
  const validMonth = ym => typeof ym === 'string' && /^20\d\d-(0[1-9]|1[0-2])$/.test(ym);
  const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  // 复活节星期日（公历，西方教会）
  function easter(y) {
    const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
    const g = Math.floor((8 * b + 13) / 25), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    const n = h + l - 7 * m + 114;
    return y + '-' + pad(Math.floor(n / 31)) + '-' + pad(n % 31 + 1);
  }
  // 某月第 n 个星期几
  function nth(y, month, day, n) {
    const first = y + '-' + pad(month) + '-01';
    return add(first, (day - weekday(first) + 7) % 7 + (n - 1) * 7);
  }
  // 伊斯兰历：把这一年每天换算一遍，记下每个「月-日」落在哪天（一年只算一次）
  const hijriCache = new Map();
  function hijri(y, key) {
    if (!hijriCache.has(y)) {
      const map = new Map();
      try {
        const f = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', {timeZone:'UTC', month:'numeric', day:'numeric'});
        if (f.resolvedOptions().calendar === 'islamic-umalqura') {
          for (let t = Date.UTC(y, 0, 1); t < Date.UTC(y + 1, 0, 1); t += DAY) {
            const p = Object.fromEntries(f.formatToParts(t).map(x => [x.type, x.value]));
            const k = +p.month + '-' + +p.day;
            map.set(k, [...(map.get(k) || []), isoOf(t)]);
          }
        }
      } catch {}
      hijriCache.set(y, map);
    }
    return hijriCache.get(y).get(key) || [];
  }

  // —— 国家和范围 ——
  // 国家表里的「中非」指中非共和国，写全名，免得和「中国和非洲」混淆
  const NAMES = new Map([...(CRM.geo?.countries || []).map(c => [c.iso, c.zh]), ['CN', '中国'], ['CF', '中非共和国']]);
  const nameOf = iso => NAMES.get(iso) || iso;
  const COUNTRIES = [...D.groups.all].sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'zh')).map(iso => ({iso, name:nameOf(iso)}));
  const AREA_NAMES = {CN:'中国', AF:'非洲（跨国）', CNAF:'中国和非洲'};
  const areaName = area => AREA_NAMES[area] || nameOf(area);
  const validArea = area => area === 'CN' || area === 'AF' || area === 'CNAF' || D.groups.all.includes(area);
  // 范围：all 中国和非洲，CN 中国，AF 非洲，其余是一个非洲国家（只看这个国家自己的，跨国主题不混进来）
  const isCountry = scope => D.groups.all.includes(scope);
  function inScope(o, scope) {
    if (scope === 'CN') return o.area === 'CN' || o.area === 'CNAF';
    if (scope === 'AF') return o.area !== 'CN';
    return isCountry(scope) ? o.where.includes(scope) : true;
  }

  const KINDS = {holiday:'放假与补班', nation:'国家纪念日', fest:'节日', fair:'展会', season:'收购与拍卖', theme:'主题', memory:'纪念', quiet:'宜肃静',
    factory:'工厂停工', cutoff:'货代截单', mine:'自己加的'};
  const OWN_KINDS = ['mine', 'factory', 'cutoff'];
  const LEAD = {holiday:14, nation:7, fest:7, fair:21, season:14, theme:7, memory:7, quiet:7};
  // 提前几天开始出现在首页
  const leadOf = row => row.lead ?? (row.cat === '补班' ? 3 : LEAD[row.kind]);
  // 日历格里的短名称：去掉括号和外文名
  const shortName = row => row.short || row.name.replace(/（.*?）/g, '').replace(/\s+[A-Za-z][A-Za-z’' ]*$/, '');

  // —— 某一年里这件事落在哪天（可能没有，也可能两次）——
  function daysOf(row, y) {
    if (y === D.year) return [[y + '-' + row.from, y + '-' + (row.to || row.from)]];
    const [rule, arg = ''] = (row.rule || '').split(':');
    const one = iso => [[iso, iso]];
    if (rule === 'year') return [];
    if (rule === 'easter') return one(add(easter(y), +arg));
    if (rule === 'hijri') return hijri(y, arg).map(iso => [iso, iso]);
    if (rule === 'nth') return one(nth(y, ...arg.split('-').map(Number)));
    if (rule === 'timket') return one(y + (y % 4 ? '-01-19' : '-01-20'));
    if (rule === 'enkutatash') return one(y + (y % 4 === 3 ? '-09-12' : '-09-11'));
    return [[y + '-' + row.from, y + '-' + (row.to || row.from)]];
  }
  const override = (cal, key) => {
    const d = cal?.dates?.[key];
    return Array.isArray(d) && valid(d[0]) && valid(d[1]) && d[1] >= d[0] ? d : null;
  };
  const source = row => row.src === undefined ? null : {name:D.sources[row.src][0], url:D.sources[row.src][1]};

  function item(row, key, area, where, days, moved, extra = {}) {
    const [start, end] = moved || days || ['', ''];
    return {key, id:row.id, name:row.name, short:shortName(row), kind:row.kind, cat:row.cat, area, where, start, end, note:row.note || '',
      guess:!moved && !!row.guess, moved:!!moved, original:days || null, lead:leadOf(row), src:source(row), ...extra};
  }
  function fromRows(cal, y) {
    const out = [];
    for (const row of D.rows) daysOf(row, y).forEach((days, i) => {
      const key = row.id + '@' + y + (i ? String.fromCharCode(97 + i) : '');
      const other = y !== D.year;
      // 推算到别的年份时，只有伊斯兰节日不确定；文档里写给 2027 年的说明不再适用
      const extra = other ? {derived:true, ...(row.guess ? {note:'按伊斯兰历推算，各地可能差一两天，以当地公告为准'} : {})} : {};
      if (!row.group) { out.push(item(row, key, row.area, row.area.length === 2 && row.area !== 'AF' ? [row.area] : [], days, override(cal, key), extra)); return; }
      // 一组国家：某国确认了日期就单独成一条，其余国家照旧
      const rest = [];
      for (const iso of D.groups[row.group]) {
        const moved = override(cal, key + '.' + iso);
        if (moved) out.push(item(row, key + '.' + iso, iso, [iso], days, moved, {...extra, single:true}));
        else rest.push(iso);
      }
      if (rest.length) out.push(item(row, key, 'group', rest, days, null, {...extra, group:true}));
    });
    return out;
  }
  // 没有准确日期的：文档里等公告的，和自己加的但没填日期的
  const fromPending = cal => D.pending.map(row => {
    const key = row.id + '@' + D.year;
    return item(row, key, row.area, [row.area], null, override(cal, key));
  });
  const fromCustom = cal => (cal?.custom || []).filter(c => c && typeof c.name === 'string').map(c => {
    const area = validArea(c.area) ? c.area : 'CNAF', kind = OWN_KINDS.includes(c.kind) ? c.kind : 'mine';
    const days = valid(c.from) ? [c.from, valid(c.to) && c.to > c.from ? c.to : c.from] : null;
    return item({id:c.id, name:c.name, short:c.name, kind, cat:KINDS[kind], note:c.note, lead:Number.isInteger(c.lead) ? c.lead : 7}, c.id, area,
      area === 'AF' || area === 'CNAF' ? [] : [area], days, override(cal, c.id), {custom:true});
  });
  // 编号的国家代码、日期之外，加上「还有几天」和你的设置
  function finish(o, cal, today) {
    o.bell = cal?.bells?.[o.id] !== false;
    o.done = !!cal?.marks?.[o.key];
    if (o.start) { o.days = diff(o.start, today); o.left = diff(o.end, today); }
    return o;
  }
  const order = (a, b) => a.start.localeCompare(b.start) || b.end.localeCompare(a.end) || (a.area === 'CN' ? 0 : 1) - (b.area === 'CN' ? 0 : 1) || a.key.localeCompare(b.key);

  // from 到 to 之间（只要有一天碰上）的全部日子
  function build(cal, now, from, to) {
    const today = todayOf(now), all = [...fromPending(cal), ...fromCustom(cal)];
    for (let y = +from.slice(0, 4) - 1; y <= +to.slice(0, 4) + 1; y++) all.push(...fromRows(cal, y));
    return all.filter(o => o.start && o.start <= to && o.end >= from).map(o => finish(o, cal, today)).sort(order);
  }
  const pending = (cal, now) => [...fromPending(cal), ...fromCustom(cal)].filter(o => !o.start).map(o => finish(o, cal, todayOf(now)));

  // 近期：到了提前天数、还没结束、没关提醒、这次没点「知道了」
  const live = o => o.bell && !o.done && o.left >= 0;
  function reminders(cal, now) {
    const today = todayOf(now);
    return build(cal, now, today, add(today, 90)).filter(o => live(o) && o.days <= o.lead);
  }
  const upcoming = (cal, now) => { const today = todayOf(now); return build(cal, now, today, add(today, 200)).find(o => live(o) && o.days > o.lead) || null; };

  // —— 月历格子：周一开头的整周。跨天的事项排成横条，同一周里占同一行，才能连起来 ——
  function monthRange(ym) {
    const first = ym + '-01', last = add(shiftMonth(ym, 1) + '-01', -1);
    return {first, last, from:add(first, -((weekday(first) + 6) % 7)), to:add(last, (7 - weekday(last)) % 7)};
  }
  const shiftMonth = (ym, n) => { const i = +ym.slice(0, 4) * 12 + +ym.slice(5) - 1 + n; return Math.floor(i / 12) + '-' + pad(i % 12 + 1); };
  function monthGrid(ym, items = []) {
    const {first, last, from, to} = monthRange(ym), cells = [];
    for (let monday = from; monday <= to; monday = add(monday, 7)) {
      const sunday = add(monday, 6), lanes = [];
      for (const o of items.filter(o => o.end > o.start && o.start <= sunday && o.end >= monday).sort(order)) {
        const lane = lanes.find(l => l.at(-1).end < o.start);
        if (lane) lane.push(o); else lanes.push([o]);
      }
      for (let i = 0; i < 7; i++) {
        const iso = add(monday, i);
        const bars = lanes.map(l => l.find(o => o.start <= iso && iso <= o.end) || null);
        while (bars.length && !bars.at(-1)) bars.pop();
        cells.push({iso, inside:iso >= first && iso <= last, bars, singles:items.filter(o => o.start === o.end && o.start === iso)});
      }
    }
    return cells;
  }

  // —— 文字 ——
  const md = iso => +iso.slice(5, 7) + ' 月 ' + +iso.slice(8, 10) + ' 日';
  const full = iso => iso.slice(0, 4) + ' 年 ' + md(iso) + ' ' + WEEK[weekday(iso)];
  const dateText = o => o.start === o.end ? md(o.start) + ' ' + WEEK[weekday(o.start)] :
    md(o.start) + ' – ' + (o.end.slice(0, 7) === o.start.slice(0, 7) ? +o.end.slice(8, 10) + ' 日' : md(o.end));
  const fullDate = o => o.start === o.end ? full(o.start) :
    full(o.start) + ' 至 ' + (o.end.slice(0, 4) === o.start.slice(0, 4) ? full(o.end).slice(7) : full(o.end)) + '，共 ' + (diff(o.end, o.start) + 1) + ' 天';
  const whenText = o => o.left < 0 ? '已过' : o.days > 1 ? '还有 ' + o.days + ' 天' : o.days === 1 ? '明天' : o.start === o.end ? '今天' :
    o.days === 0 ? '今天开始' : o.left === 0 ? '今天结束' : '进行中，还剩 ' + (o.left + 1) + ' 天';
  // 地区：单看一个国家时写这个国家；一组国家写「部分非洲市场」
  const areaText = (o, scope = 'all') => isCountry(scope) && o.where.includes(scope) ? nameOf(scope) : o.group ? '部分非洲市场' : areaName(o.area);
  // 格子里的文字：别的国家的日子前面加国名，名称里已经有的不重复
  function label(o, scope = 'all') {
    const name = o.short + (o.guess ? '（预计）' : '');
    if (isCountry(scope) || o.custom || o.group || ['CN', 'AF', 'CNAF'].includes(o.area) || o.kind === 'fair' && !o.single || name.includes(nameOf(o.area))) return name;
    return nameOf(o.area) + ' ' + name;
  }

  CRM.cal = {KINDS, OWN_KINDS, COUNTRIES, year:D.year, checked:D.checked, easter, nth, hijri, add, diff, valid, validMonth, validArea, todayOf, nameOf, areaName, isCountry,
    inScope, build, pending, reminders, upcoming, monthRange, monthGrid, shiftMonth, md, dateText, fullDate, whenText, areaText, label};
})();
