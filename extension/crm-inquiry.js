// 询盘分析页（1.21.0 改版）：给主管调 Facebook 广告用。数据来自本机服务的 /crm/inquiries（只读本机，打开页面不调用 AI）。
// 从上到下六层：① 指标带 → ② 投放洞察（日报摘要）→ ③ 非洲地图 45% + 国家表现 55% → ④ 趋势（每日、国家、星期 × 小时、时段、构成）
// → ⑤ 客户需求 → ⑥ 高质量客户 + 询盘明细。日期、来源、国家是全局筛选，整页一起变；点图只筛下面的明细。
// 日报（复制纯文本、导出长图、AI 深度分析）和广告花费在弹层里，你点了才做；AI 只收到汇总数字。
// 「初始化历史询盘」由你手动开始：先在本机核对聊天开头（不花钱），再可选让 AI 判断首日质量（每位 1 次 AI 调用）。
(() => {
  const CRM = globalThis.CRM;
  const M = CRM.model, U = CRM.ui, I = CRM.inq, X = CRM.inqx;
  const {make, button, icon} = U;
  const STORE = 'yuanqi.crm.inq.v1';
  const PAGE = 30;
  const SVGNS = 'http://www.w3.org/2000/svg';
  // 国家趋势线的颜色跟着国家走，不跟名次走（筛选后剩下的国家不换色）
  const TREND_COLORS = {TZ:1, ZW:2, ZM:3, UG:4, CD:5, KE:6, CI:7, SN:8, MZ:5, MW:6, NG:7, GH:8};
  const REPORT_KINDS = [['today', '今日日报'], ['yesterday', '昨日完整日报'], ['d7', '近 7 天周报'], ['d30', '近 30 天月报']];

  // —— 状态：筛选、选中的国家、布局记在本机浏览器里，从 WhatsApp 回来还在 ——
  const saved = (() => { try { return JSON.parse(localStorage.getItem(STORE) || '{}') || {}; } catch { return {}; } })();
  const pickKey = (v, list, d) => list.includes(v) ? v : d;
  const emptyList = () => ({q:'', level:'', effective:false, grade:'', engage:'', up:false, day:'', hour:'', heat:null, need:null, waiting:false});
  const SRC_KEYS = I.SOURCES.map(s => s.key);
  const st = {
    range:pickKey(saved.range, I.RANGES.map(r => r.key), 'today'),
    custom:{from:I.validDay(saved.custom?.from) ? saved.custom.from : '', to:I.validDay(saved.custom?.to) ? saved.custom.to : ''},
    src:pickKey(saved.src, SRC_KEYS, ''),
    mode:pickKey(saved.mode, I.MODES.map(m => m.key), 'new'),
    rankSort:pickKey(saved.rankSort, ['new', 'effective', 'high', 'highRate'], 'new'),
    iso:typeof saved.iso === 'string' ? saved.iso : '',
    tz:pickKey(saved.tz, ['bj', 'local'], 'bj'),
    demandSpan:pickKey(saved.demandSpan, ['range', 'd30'], 'range'),
    list:{...emptyList(), ...(saved.list && typeof saved.list === 'object' ? {
      q:typeof saved.list.q === 'string' ? saved.list.q : '', level:pickKey(saved.list.level, ['', ...I.LEVELS], ''),
      effective:saved.list.effective === true, grade:pickKey(saved.list.grade, ['', 'A', 'B', 'C', '-'], ''),
      engage:pickKey(saved.list.engage, ['', 'real', 'prefill', 'none', 'unknown'], ''),
      day:I.validDay(saved.list.day) ? saved.list.day : '', waiting:saved.list.waiting === true} : {})},
    tab:pickKey(saved.tab, ['new', 'unverified'], 'new'),
    sort:pickKey(saved.sort, ['quality', 'time', 'timeAsc', 'country'], 'quality'),
    layout:pickKey(saved.layout, ['compact', 'cards'], 'compact'),
    trendIsos:Array.isArray(saved.trendIsos) ? saved.trendIsos.filter(x => typeof x === 'string').slice(0, 4) : null,
    view:{}, limit:PAGE, hqOpen:false, rankOpen:false, customOpen:false,
    data:null, key:'', loading:false, error:'', fetchedAt:0,
    init:{open:false, days:30, kind:'read', estimate:null, loading:false, error:''},
    sheet:'',
    rep:{kind:pickKey(saved.repKind, REPORT_KINDS.map(k => k[0]), 'today'), src:pickKey(saved.repSrc, ['fb', ''], 'fb'),
      data:null, key:'', loading:false, error:'', busy:'',
      ai:{confirm:false, showData:false, state:'', text:'', error:'', checks:null, key:''}},
    spend:{entries:null, loading:false, error:'', saving:false, csv:null, form:{date:'', iso:'', campaign:'', spend:''}},
  };
  let C = null;            // 看板交来的上下文（行数据、时间、api、worker、选中、打开聊天…）
  let driving = false;

  function persist() {
    try {
      localStorage.setItem(STORE, JSON.stringify({range:st.range, custom:st.custom, src:st.src, mode:st.mode, rankSort:st.rankSort,
        iso:st.iso, tz:st.tz, demandSpan:st.demandSpan, list:{...st.list, heat:null, need:null, hour:'', up:false}, tab:st.tab,
        sort:st.sort, layout:st.layout, trendIsos:st.trendIsos, repKind:st.rep.kind, repSrc:st.rep.src}));
    } catch {}
  }
  const rerender = () => C?.rerender();
  function update(fn) { fn(); st.limit = PAGE; persist(); CRM.charts.hideTip(); rerender(); }
  const listOnly = patch => update(() => { st.tab = 'new'; st.list = {...emptyList(), ...patch}; setTimeout(scrollToList, 30); });

  // —— 取数据：所选时段 + 对比时段 + 近 62 天（建议、周报、月报要用），一次取回；看板刷新时跟着刷新 ——
  async function fetchData(span, key) {
    st.loading = true;
    st.key = key;
    try {
      const res = await C.api('/crm/inquiries?from=' + span.from + '&to=' + span.to);
      if (st.key !== key) return;
      st.data = {...res, key, from:span.from, to:span.to};
      st.error = '';
    } catch (err) {
      if (st.key === key) st.error = err.message || '读不到询盘数据';
    } finally {
      st.loading = false;
      st.fetchedAt = Date.now();
      if (st.key === key) rerender();
    }
  }

  // —— 小零件 ——
  const svg = (tag, attrs = {}, text) => {
    const n = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const LEVEL_ICON = {high:'gem', normal:'check', shallow:'more', pending:'clock'};
  function qualityBadge(level, opts = {}) {
    const node = make('span', 'qb qb-' + (level || 'none') + (opts.small ? ' qb-sm' : ''));
    node.append(make('i', 'qb-dot'), make('span', '', level ? (opts.short ? I.LEVEL_SHORT[level] : I.LEVEL_TEXT[level]) : '—'));
    if (opts.locked) node.append(icon('lock', 11));
    if (opts.title) node.title = opts.title;
    return node;
  }
  // 国家前面的小国旗（认不出的国家是虚线框问号）
  function isoChip(iso) {
    return U.flag(iso, 'iso-flag', iso ? I.geoOf(iso).zh : '未知国家');
  }
  function srcTag(rec) {
    const key = rec.source || I.srcOf(rec);
    if (!['fb', 'ig', 'ad', 'unknown'].includes(key)) return null;
    const tag = make('span', 'tag src-tag src-' + key);
    if (key !== 'unknown') tag.append(icon('megaphone', 12));
    tag.append(make('span', '', {fb:'Facebook', ig:'Instagram', ad:'广告', unknown:'来源未确认'}[key]));
    tag.title = I.SOURCE_TIP[key];
    return tag;
  }
  function engTag(rec) {
    const e = rec.eng || I.engageOf(rec);
    if (!e || e === 'none') return null;
    const tag = make('span', 'eng-tag eng-' + e, I.ENGAGE_TEXT[e]);
    tag.title = {real:'客户自己说出了需求', prefill:'只发了点广告时自带的那句话，没有继续说需求',
      unknown:'看不出是不是广告自带的那句话，不算进实质互动，也不算进仅广告话术'}[e];
    return tag;
  }
  const recRow = rec => ({id:rec.chat, name:rec.name, phone:rec.phone, iso:rec.iso, country:rec.country, av:{}});
  function scrollToList() {
    const target = document.querySelector('.inq-list-sec');
    target?.scrollIntoView?.({behavior:'smooth', block:'start'});
  }
  const fmtDT = t => I.shortDay(I.bjDay(t)) + ' ' + I.bjTime(t);
  const pct = r => r === null || r === undefined ? '—' : Math.round(r * 100) + '%';
  const cmpName = range => range.key === 'today' ? '较昨日同时段' : range.key === 'yesterday' ? '较前一天' : '较上一时段';
  function seg(list, value, onPick, cls = '', aria = '') {
    const box = make('div', 'seg ' + cls);
    box.setAttribute('role', 'group');
    if (aria) box.setAttribute('aria-label', aria);
    for (const [key, label, extra] of list) {
      const on = value === key;
      const b = button(label, () => onPick(key), 'seg-btn' + (on ? ' is-on' : ''), {pressed:on, title:extra?.title});
      if (extra?.count !== undefined) b.append(make('span', 'seg-count', extra.count));
      box.append(b);
    }
    return box;
  }
  // 图表格子：标题、说明、可以切换成表格（和数据概览的图一样）
  function cell(title, sub, table, extra, cls = '') {
    const box = make('div', 'tcell ' + cls);
    const head = make('div', 'chart-head');
    const t = make('div', 'chart-title');
    t.append(make('h3', '', title));
    if (sub) t.append(make('span', 'muted small', sub));
    const body = make('div', 'chart-body');
    const tableBox = make('div', 'chart-table');
    tableBox.hidden = true;
    const tools = make('div', 'cell-tools');
    if (extra) tools.append(extra);
    if (table) {
      const toggle = button('表格', () => {
        const showTable = tableBox.hidden;
        tableBox.hidden = !showTable;
        body.hidden = showTable;
        toggle.querySelector('.label').textContent = showTable ? '图表' : '表格';
      }, 'btn btn-ghost btn-xs', {title:'切换表格 / 图表'});
      tools.append(toggle);
      const tbl = make('table'), thead = make('thead'), tr = make('tr'), tbody = make('tbody');
      for (const h of table.head) tr.append(make('th', '', h));
      thead.append(tr);
      for (const row of table.rows) {
        const r = make('tr');
        for (const c of row) r.append(make('td', '', c));
        tbody.append(r);
      }
      tbl.append(thead, tbody);
      tableBox.append(tbl);
    }
    head.append(t, tools);
    box.append(head, body, tableBox);
    return {box, body};
  }
  function panelBar(kicker, title, sub, tools) {
    const bar = make('div', 'panel-bar');
    const t = make('div', 'panel-title');
    if (kicker) t.append(make('span', 'kicker', kicker));
    t.append(make('h2', '', title));
    if (sub) t.append(make('span', 'muted small', sub));
    bar.append(t);
    if (tools) bar.append(tools);
    return bar;
  }
  // 7 根迷你柱：没核对完的日子画斜纹短柱，今天的柱描边（只算到现在）
  function miniBars(points, rate, today) {
    const box = make('span', 'mini');
    box.setAttribute('aria-hidden', 'true');
    const max = rate ? 1 : Math.max(1, ...points.map(p => p.v || 0));
    for (const p of points) {
      const bar = make('i', 'mini-bar' + (p.v === null ? ' is-na' : '') + (p.day === today ? ' is-today' : '') + (p.v === 0 ? ' is-zero' : ''));
      bar.style.height = p.v === null ? '30%' : Math.max(p.v ? 8 : 4, p.v / max * 100).toFixed(0) + '%';
      box.append(bar);
    }
    return box;
  }

  // —— 0. 标题、日期、来源、数据状态 ——
  function header(range, ctx, cov, pending, srcCounts, others) {
    const top = make('div', 'inq-top');
    const bar = make('div', 'inq-head');
    const title = make('div', 'view-title');
    const when = range.from === range.to ? range.from + (range.partial ? ' · 00:00–' + I.bjTime(ctx.now) : '') : range.from + ' 至 ' + range.to;
    title.append(make('h2', '', '询盘分析'), make('span', 'muted', range.label + '（' + when + '）· 北京时间'));
    const tools = make('div', 'inq-tools');
    tools.append(seg(I.RANGES.map(r => [r.key, r.label]), st.range, key => {
      if (key === 'custom') { st.customOpen = !st.customOpen; if (!st.custom.from) st.custom = {from:I.addDays(range.today, -6), to:range.today}; }
      else st.customOpen = false;
      update(() => { st.range = key; st.list.day = ''; });
    }, 'seg-range', '日期范围'));
    if (st.range === 'custom' && st.customOpen) {
      const pick = make('div', 'custom-range');
      const from = make('input', 'date-input'), to = make('input', 'date-input');
      for (const [input, key] of [[from, 'from'], [to, 'to']]) {
        input.type = 'date';
        input.max = range.today;
        input.value = st.custom[key] || '';
        input.setAttribute('aria-label', key === 'from' ? '开始日期' : '结束日期');
        input.addEventListener('change', () => { if (I.validDay(input.value)) update(() => { st.custom[key] = input.value; }); });
      }
      pick.append(from, make('span', 'muted', '至'), to);
      tools.append(pick);
    }
    bar.append(title, tools);

    const line = make('div', 'inq-filterline');
    const srcBox = make('div', 'src-filter');
    srcBox.append(make('span', 'filter-label', '来源'));
    srcBox.append(seg(I.SOURCES.map(s => [s.key, s.short, {count:s.key ? srcCounts[s.key] : srcCounts.total,
      title:s.key ? I.SOURCE_TIP[s.key] : '全部广告进来的新客户（Facebook、Instagram、其他广告）'}]), st.src, key => update(() => { st.src = key; }), 'seg-src', '广告来源'));
    line.append(srcBox);
    if (st.iso) {
      const chip = button('', () => update(() => { st.iso = ''; }), 'chip chip-country', {title:'取消国家筛选'});
      chip.append(make('span', 'chip-k', '国家'), make('span', 'label', I.geoOf(st.iso === '?' ? '' : st.iso).zh), icon('x', 12));
      line.append(chip);
    }
    const actions = make('div', 'inq-head-actions');
    actions.append(
      button('广告日报', () => openSheet('report'), 'btn btn-sm btn-primary', {icon:'list', title:'Facebook 广告询盘分析日报：复制纯文本、导出长图、AI 深度分析'}),
      button('广告花费', () => openSheet('spend'), 'btn btn-sm', {icon:'tag', title:'手动录入或导入 Facebook 广告花费（可选）'}),
      button('初始化历史询盘', () => { st.init.open = !st.init.open; if (st.init.open) estimate(); rerender(); },
        'btn btn-sm btn-ghost' + (st.init.open ? ' is-on' : ''), {icon:'history', title:'核对更早的聊天是从哪天开始的，补齐历史统计'}));
    line.append(actions);

    const strip = make('div', 'inq-status');
    const item = (iconName, text, cls = '', tip = '') => {
      const s = make('span', 'inq-stat ' + cls);
      s.append(icon(iconName, 13), make('span', '', text));
      if (tip) s.title = tip;
      strip.append(s);
    };
    const synced = ctx.synced;
    item('refresh', synced ? '最后同步 ' + (ctx.now - synced < M.MINUTE ? '刚刚' : M.duration(ctx.now - synced) + '前') : '还没同步过',
      synced && ctx.now - synced > 30 * M.MINUTE ? 'is-warn' : '', 'WhatsApp 网页版开着时每 3 分钟同步一次，同步时顺带在本机核对新聊天是从哪天开始的');
    item(cov.complete ? 'checkCircle' : 'alert', cov.complete ? '数据完整' : cov.incomplete.length + ' 天没核对完',
      cov.complete ? 'is-ok' : 'is-warn', cov.complete ? '这段时间里有往来的聊天都核对过首次来信日期' :
        '有 ' + cov.unchecked + ' 个聊天还没核对首次来信日期。最近 14 天会在同步时自动补上；更早的请点「初始化历史询盘」。');
    item('history', '首次日期待核实 ' + pending.unverified, pending.unverified ? 'is-warn' : '',
      '读到了网页版最早的消息，但看不到聊天开头的标记，可能是手机上的老聊天。没有算进新增，可以在下面的「待核实」里确认。');
    item('clock', '质量待分析 ' + pending.quality, pending.quality ? '' : 'muted', '没有文字消息（只有图片、语音）或者还没分析的新客户');
    // 只分析广告客户：说清楚这段时间另有几位非广告客户没算进来（地推来的客户在「自然询盘」里）
    item('eyeOff', others?.total ? '只算广告客户 · 没算进来：' + I.othersText(others) : '只算广告客户', 'muted',
      '第一条来信带 Facebook / Instagram / 其他广告标记的才算。自然询盘（地推等客户自己发来的、没有广告标记）、来源未确认、' +
      '只打电话、我方主动开发的客户不在这里统计，在客户看板里照常跟进。');
    item('globe', '国家按号码所属国', 'muted', '按电话号码区号判断，不一定是客户的采购目的国；目的港见「客户需求」');
    top.append(bar, line, strip);
    return top;
  }

  // —— ① 指标带 ——
  const METRICS = [
    {key:'new', label:'新增客户', icon:'userPlus', tip:'首次真实来信在这段时间的新客户，每位只算一次', patch:{}},
    {key:'effective', label:'有效询盘', icon:'funnel', tip:'高质量 + 普通', patch:{effective:true}},
    {key:'real', label:'实质互动', icon:'chat', tip:'客户自己说出了需求，不只是广告自带的那句话；分不清的不算', patch:{engage:'real'}, tone:'cyan'},
    {key:'high', label:'高质量询盘', icon:'gem', tip:'客户说了具体车型、数量、运费、付款等', patch:{level:'high'}, tone:'green'},
    {key:'highRate', label:'高质量率', icon:'percent', rate:true, tip:'高质量 ÷ 新增', patch:{level:'high'}},
    {key:'shallow', label:'浅层线索', icon:'more', tip:'只打招呼、发表情或一个数字', patch:{level:'shallow'}},
  ];
  // 1.22.2 起只算广告客户：「仅来电客户」看不出广告来源，不再放在这里
  function metrics(cur, prev, cmpOk, scopedRecs, range, ctx) {
    const t = cur.total, p = prev.total;
    const days = range.days.length > 7 && range.days.length <= 31 ? range.days : I.daysBetween(I.addDays(range.to, -6), range.to);
    const daily = I.daily(scopedRecs, days, st.data.coverage, range.today, range.cutoff);
    const box = make('section', 'inq-metrics');
    box.setAttribute('aria-label', '核心指标，点击筛选下面的明细');
    for (const m of METRICS) {
      const on = st.tab === 'new' && m.key !== 'new' && Object.entries(m.patch).every(([k, v]) => st.list[k] === v);
      const b = make('button', 'metric imetric' + (on ? ' is-on' : '') + (m.tone ? ' tone-' + m.tone : ''));
      b.type = 'button';
      const head = make('span', 'metric-head');
      head.append(icon(m.icon, 15), make('span', 'metric-label', m.label));
      const value = make('span', 'metric-value');
      const v = m.rate ? I.fmtRate(t[m.key]) : t[m.key];
      value.append(make('strong', '', v));
      if (!m.rate) value.append(make('span', 'unit', '位'));
      const foot = make('span', 'imetric-foot');
      const cmp = I.compare(t[m.key], p[m.key], cmpOk, cmpOk, m.rate);
      const delta = make('span', 'delta' + (cmp.ok ? (cmp.dir > 0 ? ' is-up' : cmp.dir < 0 ? ' is-down' : ' is-flat') : ' is-na'),
        cmp.ok ? cmp.text.replace(' 个百分点', 'pt') : '—');
      delta.title = cmp.ok ? cmpName(range) + '：' + cmp.text : cmp.text;
      foot.append(delta);
      if (cmp.ok && !m.rate && p[m.key] >= 5 && cmp.diff) foot.append(make('span', 'delta-pct', I.fmtPct(cmp.diff / p[m.key])));
      foot.append(make('span', 'metric-aux', cmp.ok ? cmpName(range) : ''));
      b.append(head, value, foot);
      const series = daily.map(d => ({day:d.day, v:!d.complete && !d.partial ? null : m.rate ? d[m.key] : d[m.key]}));
      b.append(miniBars(series, m.rate, range.today));
      b.title = m.tip + '\n近 ' + days.length + ' 天：' + series.map(s => s.v === null ? '?' : m.rate ? pct(s.v) : s.v).join('、') +
        '\n' + (on ? '再点一次取消筛选' : '点击在下面的明细里只看这些客户');
      if (m.key === 'real' && t.new) {
        b.append(make('span', 'metric-sub', '仅广告话术 ' + t.prefill + ' · 未知 ' + t.unknown));
      }
      b.addEventListener('click', () => update(() => {
        st.tab = 'new'; st.list = on || m.key === 'new' ? emptyList() : {...emptyList(), ...m.patch};
        setTimeout(scrollToList, 30);
      }));
      box.append(b);
    }
    return box;
  }

  // —— ② 投放洞察：把日报的结论放到第一屏 ——
  function insight(A, range) {
    const sec = make('section', 'inq-insight');
    const scope = A.src ? I.SOURCE_TEXT[A.src] : '全部广告';
    const tools = make('div', 'ins-tools');
    const kind = REPORT_KINDS.some(k => k[0] === range.key) ? range.key : '';
    tools.append(
      button('打开完整日报', () => { if (kind) st.rep.kind = kind; st.rep.src = A.src === 'fb' || !A.src ? A.src : st.rep.src; openSheet('report'); },
        'btn btn-sm', {icon:'list'}),
      button('复制日报', () => U.copyText(X.plainText(X.report(A, {kind:kind || 'today'})), copyBtn), 'btn btn-sm btn-ghost', {icon:'copy'}),
      button('AI 深度分析', () => { if (kind) st.rep.kind = kind; st.rep.ai.confirm = true; openSheet('report'); }, 'btn btn-sm btn-ghost',
        {icon:'sparkles', title:'你点了才生成；只发汇总数字，不发客户名字、电话、头像和聊天原文'}));
    const copyBtn = tools.children[1];
    sec.append(panelBar('投放洞察', scope + ' · ' + range.label + (A.iso ? ' · ' + I.geoOf(A.iso).zh : ''),
      '本机按规则生成，不调用 AI', tools));
    const grid = make('div', 'ins-grid');
    const t = A.cur.total, p = A.prev.total;
    const c = (label, iconName, tone, main, subs, onClick) => {
      const node = make('div', 'ins-cell' + (tone ? ' tone-' + tone : '') + (onClick ? ' is-link' : ''));
      const l = make('span', 'ins-label');
      l.append(icon(iconName, 13), make('span', '', label));
      node.append(l);
      if (main.length) {
        const mainNode = make('p', 'ins-main');
        for (const part of main) mainNode.append(typeof part === 'string' ? make('span', '', part) : part);
        node.append(mainNode);
      }
      for (const s of subs.filter(Boolean)) node.append(make('p', 'ins-sub', s));
      if (onClick) CRM.charts.clickable(node, label, onClick);
      return node;
    };
    const num = (v, cls = '') => make('strong', 'ins-num ' + cls, v);
    // 1 表现
    const ch = I.change(t.new, p.new);
    grid.append(c((range.key === 'today' ? '今日' : range.label) + '表现', 'chart', '',
      t.new ? ['新增 ', num(t.new), ' 位 · 高质量 ', num(t.high, 'q-high'), '（' + I.fmtRate(t.highRate) + '）'] : ['还没有' + scope + '新询盘'],
      [A.cmpOk ? cmpName(range) + ' ' + I.fmtDiff(ch.diff) + (p.new >= 5 && ch.diff ? '（' + I.fmtPct(ch.pct) + '）' : '') + '，高质量率 ' +
        I.fmtRate(p.highRate) + ' → ' + I.fmtRate(t.highRate) : '对比时段数据没核对完，暂不对比',
      t.new ? '实质互动 ' + t.real + ' · 仅广告话术 ' + t.prefill + ' · 未知 ' + t.unknown : '',
      t.new && t.new < X.SAMPLE ? '样本少于 5 位，仅供参考' : '']));
    // 2 国家
    const lead = A.countries.find(x => x.cur.new);
    const second = A.countries.filter(x => x.cur.new)[1];
    grid.append(c('贡献最大的国家', 'globe', '', lead ? [lead.flag + ' ' + lead.zh + ' ', num(lead.cur.new), ' 位（' + pct(lead.cur.new / t.new) + '）'] : ['暂无'],
      lead ? ['高质量 ' + lead.cur.high + ' · ' + (A.range.partial ? '截至昨天' : '') + '近 7 天 ' + lead.w.d7.new + ' 位（高质量率 ' + I.fmtRate(lead.w.d7.highRate) + '）',
        second ? '其次 ' + second.zh + ' ' + second.cur.new + ' 位' + (second.cur.high ? '，高质量 ' + second.cur.high : '') : ''] : [],
      lead ? () => update(() => { st.iso = st.iso === lead.iso ? '' : lead.iso; }) : null));
    // 3 高质量来源（全部广告里看）
    const a = A.all.total;
    const hiBySrc = ['fb', 'ig', 'ad'].map(k => [k, a.list.filter(r => r.level === 'high' && r.source === k).length]).filter(([, n]) => n);
    const hiByIso = X.top(new Map(A.all.countries.size ? [...A.all.countries.values()].filter(x => x.high).map(x => [I.geoOf(x.iso).zh, x.high]) : []), 3);
    grid.append(c('高质量客户主要来源', 'gem', 'green', a.high ? ['全部广告高质量 ', num(a.high, 'q-high'), ' 位'] : ['广告客户里还没有高质量询盘'],
      [hiBySrc.map(([k, n]) => I.SOURCE_TEXT[k].replace(' 广告', '') + ' ' + n).join(' · '), hiByIso.length ? '按国家：' + hiByIso.map(([k, n]) => k + ' ' + n).join('、') : '']));
    // 4 异常
    const alert = A.recs.red[0] || A.recs.orange[0];
    grid.append(c('值得关注的变化', 'alert', alert ? alert.tone : '', alert ? [(alert.flag ? alert.flag + ' ' : '') + alert.zh + '：', make('span', '', alert.found)] :
      ['没有明显异常'], alert ? [alert.act] : ['各国近 7 天和前 7 天比没有大起大落'], () => openSheet('report')));
    // 5 建议
    const tips = [...A.recs.green, ...A.recs.orange, ...A.recs.red.filter(r => r !== alert), ...A.recs.yellow.filter(r => r.kind === 'potential')].slice(0, 3);
    const recCell = c('广告优化建议', 'target', '', tips.length ? [] : ['数据还不够下结论'], [], () => openSheet('report'));
    const ul = make('ul', 'ins-recs');
    for (const r of tips) {
      const li = make('li', 'tone-' + r.tone);
      li.append(make('i', 'tone-dot'), make('strong', '', r.zh), make('span', '', ' ' + shortAct(r)));
      li.title = '数据发现：' + r.found + '\n建议动作：' + r.act;
      ul.append(li);
    }
    if (tips.length) recCell.append(ul);
    grid.append(recCell);
    sec.append(grid);
    return sec;
  }
  const shortAct = r => ({grow:'可以评估小幅加投', fix:'优化素材或受众', drop:'核对投放状态', decline:'换素材、查受众',
    potential:'小预算测试', watch:'继续观察', data:'补齐数据', pending:'补上质量判断', source:'核对来源'})[r.kind] || '';

  // —— ③ 地图 45% + 国家表现 55% ——
  function geoPanel(geoCur, geoPrev, bySrc, range, rowsById, cmpOk) {
    const sec = make('section', 'inq-panel inq-geo');
    const left = make('div', 'geo-map');
    const modes = seg(I.MODES.map(m => [m.key, m.label]), st.mode, key => update(() => { st.mode = key; }), 'seg-sm', '地图显示');
    left.append(panelBar('', '非洲市场分布', '按号码所属国 · 点国家联动整页', modes));
    const mapBox = make('div', 'map-box');
    left.append(mapBox);
    CRM.renderMap(mapBox, {stats:geoCur.countries, total:geoCur.total.new, mode:st.mode, selected:st.iso, view:st.view,
      onSelect:iso => update(() => { st.iso = iso; }),
      rowsOf:iso => (geoCur.countries.get(iso)?.list || []).map(rec => rowsById.get(rec.chat) || recRow(rec))});

    const right = make('div', 'geo-rank inq-rank-card');
    const sortSel = make('select', 'select select-sm');
    sortSel.setAttribute('aria-label', '排行按什么排');
    for (const [k, label] of [['new', '按新增'], ['effective', '按有效'], ['high', '按高质量'], ['highRate', '按高质量率']]) {
      const o = make('option', '', label); o.value = k; sortSel.append(o);
    }
    sortSel.value = st.rankSort;
    sortSel.addEventListener('change', () => update(() => { st.rankSort = sortSel.value; }));
    right.append(panelBar('', '国家表现', (st.src ? I.SOURCE_TEXT[st.src] + ' · ' : '') + '点国家联动整页，点色条看那一类客户', sortSel));
    if (st.iso) right.append(selectedBox(geoCur));
    const rank = I.ranking(geoCur, st.rankSort);
    if (!rank.africa.length && !rank.other.length) {
      right.append(make('p', 'muted inq-empty-line', '这段时间还没有新询盘。'));
    } else {
      const list = [...rank.africa, ...rank.other];
      const days7 = I.daysBetween(I.addDays(range.to, -6), range.to);
      const trend = I.countryTrend(bySrc, days7, list.map(c => c.iso), st.data.coverage);
      const max = Math.max(1, ...list.map(c => c.new));
      const table = make('div', 'rank');
      const th = make('div', 'rank-row rank-headrow');
      for (const [h, tip] of [['#'], ['国家'], ['新增询盘', '色条：深绿高质量、蓝普通、灰浅层、橙待分析'], ['有效'], ['高质量'], ['普通'], ['浅层'],
        ['高质量率'], [range.key === 'today' ? '较昨日' : '较上期', cmpName(range)], ['7 日趋势', '最近 7 天每天新增']]) {
        const s = make('span', '', h);
        if (tip) s.title = tip;
        th.append(s);
      }
      table.append(th);
      const shown = st.rankOpen ? rank.africa : rank.africa.slice(0, 10);
      shown.forEach((c, i) => table.append(rankRow(c, i + 1, max, geoPrev, cmpOk, trend[c.iso], range)));
      if (rank.other.length) {
        table.append(make('div', 'rank-group muted', '非洲以外 / 未知国家（也算进总数）'));
        rank.other.forEach(c => table.append(rankRow(c, '', max, geoPrev, cmpOk, trend[c.iso], range)));
      }
      right.append(table);
      if (rank.africa.length > 10) {
        right.append(button(st.rankOpen ? '收起' : '展开全部 ' + rank.africa.length + ' 个国家', () => { st.rankOpen = !st.rankOpen; rerender(); },
          'btn btn-ghost btn-sm more', {icon:st.rankOpen ? 'chevronDown' : 'chevronRight'}));
      }
      const sum = list.reduce((n, c) => n + c.new, 0);
      right.append(make('p', 'muted small rank-foot', '合计 ' + sum + ' 位新增' + (sum === geoCur.total.new ? '，和上面的总数一致' : '') +
        ' · 样本少于 5 位的比率仅供参考'));
    }
    sec.append(left, right);
    return sec;
  }
  function stackBar(c, max, onPick) {
    const bar = make('div', 'qbar');
    bar.style.setProperty('--w', (c.new / max * 100).toFixed(1) + '%');
    for (const level of I.LEVELS) {
      if (!c[level]) continue;
      const s = make('span', 'qseg qseg-' + level);
      s.style.flex = String(c[level]);
      CRM.charts.tooltip(s, [c.zh || '', I.LEVEL_TEXT[level] + ' ' + c[level] + ' 位', '点击只看这些客户']);
      if (onPick) CRM.charts.clickable(s, (c.zh || '') + ' ' + I.LEVEL_TEXT[level] + ' ' + c[level] + ' 位', () => onPick(level));
      bar.append(s);
    }
    return bar;
  }
  function rankRow(c, n, max, prev, cmpOk, trend, range) {
    const on = st.iso === (c.iso || '?');
    const r = make('div', 'rank-row' + (on ? ' is-on' : '') + (c.new && c.new < 5 ? ' is-few' : ''));
    const name = make('span', 'rank-name');
    name.append(isoChip(c.iso), make('span', 'ellipsis', c.zh));
    const pick = level => update(() => { st.iso = c.iso || '?'; st.tab = 'new'; st.list = {...emptyList(), level}; setTimeout(scrollToList, 30); });
    const newCell = make('span', 'rank-new');
    newCell.append(make('strong', 'num', c.new), stackBar(c, max, pick));
    const p = prev.countries.get(c.iso)?.new || 0;
    const diff = c.new - p;
    const delta = make('span', 'num rank-delta' + (cmpOk ? (diff > 0 ? ' is-up' : diff < 0 ? ' is-down' : '') : ' muted'), cmpOk ? I.fmtDiff(diff) : '—');
    delta.title = cmpOk ? cmpName(range) + '：' + p + ' → ' + c.new : '对比时段的数据没核对完';
    const spark = miniBars((trend || []).map(x => ({day:x.day, v:x.value})), false, range.today);
    spark.classList.add('rank-spark');
    r.append(make('span', 'rank-n muted', n), name, newCell, make('span', 'num', c.effective), make('span', 'num q-high-text', c.high),
      make('span', 'num', c.normal), make('span', 'num muted', c.shallow), make('span', 'num' + (c.new < 5 ? ' muted' : ''), I.fmtRate(c.highRate)),
      delta, spark);
    r.title = c.zh + '：新增 ' + c.new + '，高质量 ' + c.high + '，实质互动 ' + c.real + (c.new && c.new < 5 ? '（样本少于 5 位，比率仅供参考）' : '') +
      '\n近 7 天：' + (trend || []).map(x => x.value === null ? '?' : x.value).join('、');
    CRM.charts.clickable(r, c.zh + ' 新增 ' + c.new + ' 位', () => update(() => { st.iso = on ? '' : (c.iso || '?'); }));
    r.setAttribute('aria-pressed', String(on));
    return r;
  }
  function selectedBox(cur) {
    const c = {...(cur.countries.get(st.iso === '?' ? '' : st.iso) || {new:0, high:0, normal:0, shallow:0, pending:0, effective:0,
      real:0, prefill:0, calls:0, effRate:null, highRate:null}), ...I.geoOf(st.iso === '?' ? '' : st.iso)};
    const box = make('div', 'sel-country');
    const top = make('div', 'sel-top');
    top.append(make('span', 'sel-flag', X.flagOf(c.iso)), make('strong', '', c.zh + (c.en ? ' ' + c.en : '')));
    const nums = make('div', 'sel-nums');
    for (const [label, v] of [['新增', c.new], ['有效', c.effective], ['实质互动', c.real], ['高质量', c.high], ['高质量率', I.fmtRate(c.highRate)]]) {
      const n = make('span', 'sel-num');
      n.append(make('strong', '', v), make('span', 'muted', label));
      nums.append(n);
    }
    top.append(nums, button('取消选择', () => update(() => { st.iso = ''; }), 'btn btn-ghost btn-xs', {icon:'x'}));
    box.append(top);
    if (c.new && c.new < 5) box.append(make('p', 'tip-warn small', '样本少于 5 位，比率仅供参考'));
    else if (!c.new) box.append(make('p', 'muted small', '这段时间这个国家没有新询盘。'));
    return box;
  }

  // —— ④ 趋势 ——
  function trendsPanel(scoped, cur, range) {
    const sec = make('section', 'inq-panel inq-trends');
    const tz = seg([['bj', '北京时间'], ['local', '客户当地时间', {title:'按号码区号推算客户所在时区'}]], st.tz, key => update(() => { st.tz = key; }), 'seg-sm', '时间');
    sec.append(panelBar('', '趋势分析', '按首次来信日期 · 没核对完的日子画缺口，不当成 0', tz));
    const grid = make('div', 'tgrid');
    const chartDays = range.days.length >= 7 ? range.days.slice(-62) : I.daysBetween(I.addDays(range.to, -13), range.to);
    const pat = patternOf(scoped, cur, range);
    grid.append(dailyCell(scoped, chartDays, range), countryCell(scoped, chartDays, range), heatCell(pat), hoursCell(pat), donutCell(cur.total));
    sec.append(grid);
    return sec;
  }
  function dailyCell(recs, days, range) {
    const data = I.daily(recs, days, st.data.coverage, range.today, range.cutoff);
    const max = Math.max(1, ...data.map(d => d.new));
    const rows = data.map(d => [d.day, d.complete || d.partial ? d.new : '未核对完', d.high, d.normal, d.shallow, d.pending, d.real]);
    const {box, body} = cell('每日新增询盘', days.length + ' 天 · 按质量堆叠', {head:['日期', '新增', '高质量', '普通', '浅层', '待分析', '实质互动'], rows},
      null, 'span-7');
    const plot = make('div', 'dplot');
    const axis = make('div', 'daxis');
    for (const v of [max, Math.round(max / 2), 0]) axis.append(make('span', '', v));
    const chart = make('div', 'dbars' + (days.length > 16 ? ' is-dense' : ''));
    data.forEach((d, i) => {
      const missing = !d.complete && !d.partial;
      const col = make('div', 'dbar' + (d.day === range.today ? ' is-today' : '') + (st.list.day === d.day ? ' is-on' : '') +
        (missing ? ' is-incomplete' : '') + (days.length > range.days.length && d.day >= range.from && d.day <= range.to ? ' is-range' : ''));
      const stack = make('div', 'dbar-stack');
      if (missing) stack.append(make('span', 'dbar-na', '?'));
      else {
        stack.style.height = (d.new / max * 100).toFixed(1) + '%';
        for (const level of ['pending', 'shallow', 'normal', 'high']) {
          if (!d[level]) continue;
          const s = make('span', 'dseg qseg-' + level);
          s.style.flex = String(d[level]);
          stack.append(s);
        }
      }
      const val = make('span', 'dbar-val', missing || !d.new ? '' : String(d.new));
      const label = make('span', 'dbar-label', days.length > 16 && i % Math.ceil(days.length / 10) && i !== days.length - 1 ? '' :
        d.day === range.today ? '今天' : I.shortDay(d.day));
      const track = make('div', 'dbar-track');
      track.append(stack);
      col.append(val, track, label);
      CRM.charts.tooltip(col, [d.day + (d.day === range.today ? '（今天，截至现在）' : '') + (d.day < range.from ? '（所选时段之前）' : ''),
        missing ? '这天还有聊天没核对首次来信日期，数字不完整' : '新增 ' + d.new + ' · 高质量 ' + d.high + ' · 普通 ' + d.normal,
        missing || !d.new ? '' : '浅层 ' + d.shallow + ' · 待分析 ' + d.pending + ' · 实质互动 ' + d.real, '点击只看这天的客户'].filter(Boolean));
      CRM.charts.clickable(col, d.day + ' 新增 ' + d.new + ' 位', () => update(() => {
        st.tab = 'new';
        st.list.day = st.list.day === d.day ? '' : d.day;
      }));
      chart.append(col);
    });
    plot.append(axis, chart);
    body.append(plot, qualityLegend());
    return box;
  }
  function qualityLegend() {
    const legend = make('div', 'q-legend');
    for (const level of I.LEVELS) {
      const k = make('span', 'q-key');
      k.append(make('i', 'qsw qseg-' + level), make('span', '', I.LEVEL_TEXT[level]));
      legend.append(k);
    }
    return legend;
  }
  function countryCell(recs, days, range) {
    const counts = new Map();
    for (const r of recs) if (r.type === 'inquiry' && r.iso && days.includes(r.day)) counts.set(r.iso, (counts.get(r.iso) || 0) + 1);
    const avail = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b));
    const chosen = (st.trendIsos || avail.slice(0, 3)).filter(iso => avail.includes(iso)).slice(0, 4);
    const trend = I.countryTrend(recs, days, chosen, st.data.coverage);
    const rows = days.map((d, i) => [d, ...chosen.map(iso => trend[iso][i].value === null ? '未核对完' : trend[iso][i].value)]);
    const {box, body} = cell('重点国家趋势', '每天新增 · 最多 4 个国家', {head:['日期', ...chosen.map(iso => I.geoOf(iso).zh)], rows}, null, 'span-5');
    const chips = make('div', 'trend-chips');
    for (const iso of avail.slice(0, 10)) {
      const on = chosen.includes(iso);
      const b = button('', () => update(() => {
        const base = st.trendIsos || chosen;
        st.trendIsos = on ? base.filter(x => x !== iso) : [...base.filter(x => avail.includes(x)), iso].slice(-4);
      }), 'chip-toggle' + (on ? ' is-on' : ''), {pressed:on});
      if (on) b.append(make('i', 'tsw ts-' + (TREND_COLORS[iso] || 7)));
      b.append(make('span', 'label', I.geoOf(iso).zh), make('span', 'seg-count', counts.get(iso)));
      chips.append(b);
    }
    body.append(chips);
    const W = 520, H = 170, P = {l:26, r:66, t:8, b:22};
    const plot = svg('svg', {viewBox:'0 0 ' + W + ' ' + H, class:'trend-svg', role:'img', 'aria-label':'重点国家每日新增趋势'});
    const values = chosen.flatMap(iso => trend[iso].map(p => p.value)).filter(v => v !== null);
    const max = Math.max(2, ...values);
    const x = i => P.l + (days.length === 1 ? 0.5 : i / (days.length - 1)) * (W - P.l - P.r);
    const y = v => H - P.b - v / max * (H - P.t - P.b);
    for (const v of [0, Math.ceil(max / 2), max]) {
      plot.append(svg('line', {x1:P.l, x2:W - P.r, y1:y(v), y2:y(v), class:'grid'}), svg('text', {x:P.l - 6, y:y(v) + 3, class:'axis', 'text-anchor':'end'}, String(v)));
    }
    days.forEach((d, i) => {
      if (days.length > 10 && i % Math.ceil(days.length / 6) && i !== days.length - 1) return;
      plot.append(svg('text', {x:x(i), y:H - 6, class:'axis', 'text-anchor':'middle'}, d === range.today ? '今天' : I.shortDay(d)));
    });
    days.forEach((d, i) => {
      if (st.data.coverage[d]?.complete || st.data.coverage[d]?.partial) return;
      const w = days.length > 1 ? (W - P.l - P.r) / (days.length - 1) : 20;
      plot.append(svg('rect', {x:x(i) - w / 2, y:P.t, width:w, height:H - P.t - P.b, class:'gap-band'}));
    });
    const ends = [];
    for (const iso of chosen) {
      let d = '', pen = false;
      trend[iso].forEach((p, i) => {
        if (p.value === null) { pen = false; return; }
        d += (pen ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p.value).toFixed(1);
        pen = true;
      });
      const cls = 'ts-' + (TREND_COLORS[iso] || 7);
      plot.append(svg('path', {d, class:'tline ' + cls}));
      trend[iso].forEach((p, i) => {
        if (p.value === null) return;
        const dot = svg('circle', {cx:x(i), cy:y(p.value), r:days.length > 20 ? 2.2 : 3, class:'tdot ' + cls});
        CRM.charts.tooltip(dot, [I.geoOf(iso).zh + ' · ' + p.day, '新增 ' + p.value + ' 位']);
        plot.append(dot);
      });
      const last = [...trend[iso]].reverse().find(p => p.value !== null);
      if (last) ends.push({iso, cls, y:y(last.value)});
    }
    ends.sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 13) ends[i].y = ends[i - 1].y + 13;
    for (const e of ends) plot.append(svg('text', {x:W - P.r + 6, y:e.y + 4, class:'tlabel ' + e.cls}, I.geoOf(e.iso).zh));
    body.append(plot);
    if (!chosen.length) body.append(make('p', 'muted small', avail.length ? '点上面的国家名加到图里。' : '这段时间没有新询盘。'));
    return box;
  }
  // 星期 × 小时、时段分布：所选时段不到 7 天时看不出规律，改看近 30 天（标题写明），点格子时切到近 30 天再筛选
  function patternOf(scoped, cur, range) {
    if (range.days.length >= 7) return {list:cur.total.list, label:range.label, wide:false};
    // 和点格子后切到的「近 30 天」是同一段（含今天到现在），格子里的数和明细条数对得上
    return {list:I.summarize(scoped, I.rangeOf('d30', C.now)).total.list, label:'近 30 天', wide:true};
  }
  const patternPick = (pat, patch) => update(() => {
    if (pat.wide) { st.range = 'd30'; st.customOpen = false; }
    st.tab = 'new';
    st.list = {...emptyList(), ...patch};
    setTimeout(scrollToList, 30);
  });
  function heatCell(pat) {
    const h = I.heat(pat.list, st.tz);
    const tzName = st.tz === 'local' ? '客户当地时间' : '北京时间';
    const rows = I.WEEK.map((w, d) => [w, ...h.all[d].map((v, k) => v ? v + (h.high[d][k] ? '（高 ' + h.high[d][k] + '）' : '') : '')]);
    const {box, body} = cell('星期 × 小时', pat.label + ' · 第一条消息的' + tzName + ' · 越深越多',
      {head:['', ...Array.from({length:24}, (_, k) => String(k))], rows}, null, 'span-6');
    const grid = make('div', 'heat');
    grid.append(make('span', 'heat-corner'));
    for (let k = 0; k < 24; k++) grid.append(make('span', 'heat-hour', k % 3 === 0 ? String(k) : ''));
    const lv = v => !v ? 'z' : h.max <= 4 ? String(Math.min(4, v - 1)) : String(Math.min(4, Math.floor((v - 1) / h.max * 5)));
    I.WEEK.forEach((w, d) => {
      grid.append(make('span', 'heat-day', w.slice(1)));
      for (let k = 0; k < 24; k++) {
        const v = h.all[d][k], hi = h.high[d][k];
        const on = st.list.heat && st.list.heat.wd === d && st.list.heat.hour === k && st.list.heat.tz === st.tz;
        const sq = make('span', 'heat-c h' + lv(v) + (hi ? ' has-high' : '') + (on ? ' is-on' : ''));
        CRM.charts.tooltip(sq, [w + ' ' + String(k).padStart(2, '0') + ':00–' + String(k).padStart(2, '0') + ':59（' + tzName + '，' + pat.label + '）',
          '新增 ' + v + ' 位' + (hi ? '，高质量 ' + hi : ''), v ? (pat.wide ? '点击切到近 30 天，只看这些客户' : '点击只看这些客户') : ''].filter(Boolean));
        if (v) CRM.charts.clickable(sq, w + ' ' + k + ' 点 新增 ' + v + ' 位', () => patternPick(pat, {heat:on ? null : {tz:st.tz, wd:d, hour:k}}));
        grid.append(sq);
      }
    });
    body.append(grid);
    const foot = make('div', 'heat-foot');
    const scale = make('span', 'heat-scale');
    scale.append(make('span', 'muted small', '少'));
    for (const k of ['z', '0', '1', '2', '3', '4']) scale.append(make('i', 'heat-c h' + k));
    scale.append(make('span', 'muted small', '多'), make('i', 'heat-c h2 has-high'), make('span', 'muted small', '含高质量'));
    foot.append(scale);
    if (h.skipped) foot.append(make('span', 'muted small', h.skipped + ' 位号码时区未知，没算进来'));
    body.append(foot);
    return box;
  }
  function hoursCell(pat) {
    const h = I.heat(pat.list, st.tz);
    const tzName = st.tz === 'local' ? '客户当地' : '北京时间';
    const rows = h.hours.map((x, k) => [String(k).padStart(2, '0') + ':00', x.all, x.high]);
    const {box, body} = cell('高质量询盘时段', pat.label + ' · ' + tzName + ' · 浅色全部、深色高质量', {head:['时段', '新增', '高质量'], rows}, null, 'span-3');
    const max = Math.max(1, ...h.hours.map(x => x.all));
    const chart = make('div', 'hbars24');
    h.hours.forEach((x, k) => {
      const col = make('div', 'h24' + (String(st.list.hour) === String(k) && st.list.tz === st.tz ? ' is-on' : ''));
      const bar = make('div', 'h24-bar');
      bar.style.height = (x.all / max * 100).toFixed(1) + '%';
      if (x.high) { const hi = make('span', 'h24-high qseg-high'); hi.style.height = (x.high / x.all * 100) + '%'; bar.append(hi); }
      const track = make('div', 'h24-track');
      track.append(bar);
      col.append(track, make('span', 'h24-label', k % 6 === 0 ? String(k) : ''));
      CRM.charts.tooltip(col, [String(k).padStart(2, '0') + ':00–' + String(k).padStart(2, '0') + ':59（' + tzName + '）',
        '新增 ' + x.all + ' 位' + (x.high ? '，高质量 ' + x.high : ''), x.all ? (pat.wide ? '点击切到近 30 天，只看这个时段' : '点击只看这个时段') : ''].filter(Boolean));
      if (x.all) CRM.charts.clickable(col, k + ' 点 新增 ' + x.all + ' 位', () => {
        const same = String(st.list.hour) === String(k) && st.list.tz === st.tz;
        patternPick(pat, {hour:same ? '' : k, tz:st.tz});
      });
      chart.append(col);
    });
    body.append(chart);
    const hiPeak = h.hours.reduce((best, x, k) => x.high > h.hours[best].high ? k : best, 0);
    body.append(make('p', 'muted small', h.hours[hiPeak].high ? '高质量最多：' + hiPeak + ':00–' + hiPeak + ':59（' + h.hours[hiPeak].high + ' 位）' :
      '这段时间还没有高质量询盘'));
    return box;
  }
  function donutCell(t) {
    const rows = I.LEVELS.map(l => [I.LEVEL_TEXT[l], t[l], I.fmtShare(I.rate(t[l], t.new))]);
    const {box, body} = cell('询盘质量构成', '首日质量 · 新增 ' + t.new + ' 位', {head:['质量', '人数', '占比'], rows}, null, 'span-3');
    const wrap = make('div', 'donut-wrap');
    const plot = svg('svg', {viewBox:'0 0 120 120', class:'donut', role:'img', 'aria-label':'高质量率 ' + I.fmtRate(t.highRate)});
    const R = 46, L = 2 * Math.PI * R;
    plot.append(svg('circle', {cx:60, cy:60, r:R, class:'donut-bg'}));
    let offset = 0;
    const gap = t.new > 1 ? 2 : 0;
    for (const level of I.LEVELS) {
      if (!t[level]) continue;
      const len = t[level] / t.new * L;
      const arc = svg('circle', {cx:60, cy:60, r:R, class:'donut-seg qstroke-' + level,
        'stroke-dasharray':Math.max(0.5, len - gap).toFixed(2) + ' ' + (L - Math.max(0.5, len - gap)).toFixed(2),
        'stroke-dashoffset':(-offset).toFixed(2), transform:'rotate(-90 60 60)'});
      offset += len;
      CRM.charts.tooltip(arc, [I.LEVEL_TEXT[level], t[level] + ' 位（' + I.fmtShare(I.rate(t[level], t.new)) + '）', '点击只看这些客户']);
      arc.addEventListener('click', () => listOnly({level}));
      plot.append(arc);
    }
    const center = make('div', 'donut-center');
    center.append(make('strong', '', I.fmtRate(t.highRate)), make('span', 'muted', '高质量率'));
    const holder = make('div', 'donut-holder');
    holder.append(plot, center);
    const legend = make('div', 'donut-legend');
    for (const level of I.LEVELS) {
      const item = button('', () => listOnly({level}), 'donut-key', {title:'只看' + I.LEVEL_TEXT[level]});
      item.append(make('i', 'qsw qseg-' + level), make('span', 'donut-key-name', I.LEVEL_SHORT[level]),
        make('strong', '', t[level]), make('span', 'muted', I.fmtShare(I.rate(t[level], t.new))));
      legend.append(item);
    }
    wrap.append(holder, legend);
    body.append(wrap);
    const up = button('', () => listOnly({up:true}), 'up-line', {title:'首日之后质量往上走了（销售跟进的结果，不算进获客质量）'});
    up.append(icon('arrowUpRight', 13), make('span', '', '首日之后质量提升 '), make('strong', '', t.up), make('span', '', ' 位'));
    body.append(up);
    if (t.new && t.new < 5) body.append(make('p', 'tip-warn small', '样本少于 5 位，比率仅供参考'));
    return box;
  }

  // —— ⑤ 客户需求 ——
  function demandPanel(scoped, range, rowsById) {
    const sec = make('section', 'inq-panel inq-demand');
    const span = st.demandSpan === 'd30' ? (() => {
      const end = range.partial ? I.addDays(range.to, -1) : range.to;
      const r = {key:'w', from:I.addDays(end, -29), to:end, cutoff:I.DAY};
      r.days = I.daysBetween(r.from, r.to);
      return r;
    })() : range;
    const list = I.summarize(scoped, span).total.list;
    const d = X.demand(list, rowsById);
    const toggle = seg([['range', '所选时段'], ['d30', '近 30 天']], st.demandSpan, key => update(() => { st.demandSpan = key; }), 'seg-sm', '需求统计时段');
    sec.append(panelBar('', '客户需求分析', d.customers + ' 位新客户，' + d.withData + ' 位说了具体需求，' + d.missing +
      ' 位待补充 · 只算客户自己说的，不含我方推荐', toggle));
    const grid = make('div', 'dgrid');
    const filterBy = (kind, value) => () => listOnly({need:{kind, value}});
    grid.append(
      barList('车型类别', '牵引、自卸、载货、半挂…', X.top(d.classes, 6), d.customers, filterBy.bind(null, 'classes')),
      barList('品牌', 'HOWO、SHACMAN 等', X.top(d.brands, 6), d.customers, filterBy.bind(null, 'brands')),
      rankList('咨询最多的车型', '品牌 · 类别 · 驱动 / 马力', X.top(d.models, 6), filterBy.bind(null, 'model')),
      pickCell(X.top(d.picks, 10), d, filterBy.bind(null, 'pick')),
      barList('客户关注点', '首日提到的价格、配置、运费、付款…', X.top(d.concerns, 7), d.customers, filterBy.bind(null, 'concerns')),
      matrixCell(d),
      intentCell(d, filterBy));
    sec.append(grid);
    if (!d.customers) sec.append(make('p', 'muted small inq-empty-line', '这段时间没有新增客户。'));
    return sec;
  }
  function dcell(title, sub, cls = '') {
    const box = make('div', 'dcell ' + cls);
    const head = make('div', 'dcell-head');
    head.append(make('h3', '', title));
    if (sub) head.append(make('span', 'muted small', sub));
    box.append(head);
    return box;
  }
  function barList(title, sub, items, total, pick) {
    const box = dcell(title, sub);
    if (!items.length) { box.append(make('p', 'muted small pend', '待补充')); return box; }
    const max = Math.max(1, ...items.map(([, n]) => n));
    const list = make('div', 'blist');
    for (const [name, n] of items) {
      const row = make('div', 'brow');
      const track = make('span', 'brow-track');
      const fill = make('i', 'brow-fill');
      fill.style.width = (n / max * 100).toFixed(1) + '%';
      track.append(fill);
      row.append(make('span', 'brow-name ellipsis', name), track, make('strong', 'num', n));
      row.title = name + '：' + n + ' 位客户（占 ' + pct(n / Math.max(1, total)) + '）\n点击只看这些客户';
      CRM.charts.clickable(row, name + ' ' + n + ' 位', pick(name));
      list.append(row);
    }
    box.append(list);
    return box;
  }
  function rankList(title, sub, items, pick) {
    const box = dcell(title, sub);
    if (!items.length) { box.append(make('p', 'muted small pend', '待补充')); return box; }
    const list = make('ol', 'mlist');
    items.forEach(([name, n], i) => {
      const li = make('li', 'mrow');
      li.append(make('span', 'mrow-n', i + 1), make('span', 'mrow-name ellipsis', name), make('strong', 'num', n));
      CRM.charts.clickable(li, name + ' ' + n + ' 位', pick(name));
      li.title = name + '：' + n + ' 位客户提到';
      list.append(li);
    });
    box.append(list);
    return box;
  }
  function pickCell(items, d, pick) {
    const box = dcell('海报车型编号', '客户在我们发海报后选的编号');
    if (!items.length) { box.append(make('p', 'muted small pend', '待补充（还没人选编号）')); return box; }
    const wrap = make('div', 'picks');
    const max = Math.max(...items.map(([, n]) => n));
    for (const [no, n] of items) {
      const chip = make('span', 'pick' + (n === max ? ' is-top' : ''));
      chip.append(make('strong', '', no + ' 号'), make('span', '', n));
      CRM.charts.clickable(chip, no + ' 号 ' + n + ' 位', pick(no));
      chip.title = no + ' 号：' + n + ' 位客户选了';
      wrap.append(chip);
    }
    box.append(wrap);
    void d;
    return box;
  }
  function matrixCell(d) {
    const box = dcell('各国车型偏好', '按号码所属国 · 数字是客户数', 'span-2');
    const classes = X.top(d.classes, 5).map(([k]) => k);
    const countries = [...d.byCountry.entries()].filter(([, c]) => c.classes.size).sort((a, b) => b[1].n - a[1].n).slice(0, 6);
    if (!classes.length || !countries.length) { box.append(make('p', 'muted small pend', '待补充（客户还没说具体车型）')); return box; }
    const max = Math.max(1, ...countries.flatMap(([, c]) => classes.map(k => c.classes.get(k) || 0)));
    const tbl = make('div', 'matrix');
    tbl.style.setProperty('--cols', String(classes.length));
    tbl.append(make('span', 'mx-h'));
    for (const k of classes) tbl.append(make('span', 'mx-h', k));
    for (const [iso, c] of countries) {
      const name = make('span', 'mx-name');
      name.append(isoChip(iso), make('span', 'ellipsis', I.geoOf(iso).zh));
      tbl.append(name);
      for (const k of classes) {
        const v = c.classes.get(k) || 0;
        const sq = make('span', 'mx-c h' + (!v ? 'z' : String(Math.min(4, Math.floor((v - 1) / max * 5)))), v || '');
        sq.title = I.geoOf(iso).zh + ' · ' + k + '：' + v + ' 位';
        tbl.append(sq);
      }
    }
    box.append(tbl);
    return box;
  }
  function intentCell(d, filterBy) {
    const box = dcell('明确采购意向', '客户自己说了数量、预算或采购时间');
    const big = make('div', 'intent-big');
    big.append(make('strong', '', d.intent.any), make('span', 'muted', '位 · 占 ' + pct(d.customers ? d.intent.any / d.customers : null)));
    box.append(big);
    const list = make('div', 'intent-list');
    for (const [k, label] of [['qty', '说了采购数量'], ['budget', '说了预算'], ['plan', '说了采购时间']]) {
      const row = make('div', 'irow-i');
      row.append(make('span', '', label), make('strong', 'num', d.intent[k]));
      if (d.intent[k]) CRM.charts.clickable(row, label + ' ' + d.intent[k] + ' 位', filterBy('intent', k));
      list.append(row);
    }
    box.append(list);
    if (d.used) box.append(make('p', 'muted small', '问二手 / 翻新车的 ' + d.used + ' 位'));
    return box;
  }

  // —— ⑥ 高质量客户卡片 ——
  function hqSection(cur, range, rowsById, ctx) {
    const list = I.sortList(cur.total.list.filter(r => r.level === 'high'), 'time');
    const sec = make('section', 'inq-hq');
    const head = make('div', 'view-bar');
    const t = make('div', 'view-title');
    t.append(make('h2', '', (range.key === 'today' ? '今日' : range.label) + '高质量客户'),
      make('span', 'muted', list.length + ' 位' + (st.iso ? ' · ' + I.geoOf(st.iso === '?' ? '' : st.iso).zh : '') + ' · 客户说了具体车型、数量、运费、付款等'));
    head.append(t);
    sec.append(head);
    if (!list.length) {
      sec.append(make('div', 'inq-empty-line muted', '这段时间还没有高质量询盘。'));
      return sec;
    }
    const grid = make('div', 'hq-cards');
    const shown = st.hqOpen ? list : list.slice(0, 8);
    for (const rec of shown) grid.append(hqCard(rec, rowsById.get(rec.chat), ctx));
    sec.append(grid);
    if (list.length > 8) sec.append(button(st.hqOpen ? '收起' : '还有 ' + (list.length - 8) + ' 位', () => { st.hqOpen = !st.hqOpen; rerender(); },
      'btn btn-ghost btn-sm more', {icon:st.hqOpen ? 'chevronDown' : 'chevronRight'}));
    return sec;
  }
  function hqCard(rec, row, ctx) {
    const r = row || recRow(rec);
    const id = M.identity(r);
    const card = make('article', 'hq-card' + (ctx.selected === rec.chat ? ' is-selected' : ''));
    const top = make('div', 'hq-top');
    const who = make('div', 'hq-who');
    const name = make('strong', 'ellipsis', id.title);
    const sub = make('div', 'muted small hq-sub');
    sub.append(make('span', '', I.geoOf(rec.iso).zh));
    const local = row ? U.localTag(row, ctx.now) : null;
    if (local) sub.append(local);
    who.append(name, sub);
    top.append(U.avatar(r, 'hq', {flag:true}), who);
    if (row) top.append(U.starButton(row, ctx.toggleStar, 15));
    const badges = make('div', 'hq-badges');
    badges.append(qualityBadge(rec.level, {short:true, title:rec.first?.reason || '', locked:rec.first?.source === 'manual'}));
    if (row) {
      badges.append(U.gradeBadge(row));
      const stage = U.stageChip(M.stageOf(row));
      if (stage) badges.append(stage);
    }
    const src = srcTag(rec);
    if (src) badges.append(src);
    const need = row ? M.needInfo(row) : null;
    const needLine = make('div', 'hq-line');
    needLine.append(icon('truck', 13), make('span', 'ellipsis', need?.main || rec.first?.reason || '需求待确认'));
    needLine.title = need?.main ? '客户原话里提到的需求' : '首日质量的依据';
    const mem = row ? M.memory(row) : {};
    const story = mem.note || mem.summary || mem.sentence || '';
    const memLine = story ? make('p', 'hq-story muted', story) : null;
    const foot = make('div', 'hq-foot');
    foot.append(make('span', 'muted small', '首次询盘 ' + fmtDT(rec.t)),
      button('详情', () => ctx.select(rec.chat), 'btn btn-ghost btn-sm'),
      button('打开聊天', () => ctx.openChat(row || recRow(rec)), 'btn btn-sm btn-chat', {icon:'chat'}));
    card.append(top, badges, needLine);
    if (memLine) card.append(memLine);
    card.append(foot);
    card.addEventListener('click', () => ctx.select(rec.chat));
    return card;
  }

  // —— ⑥ 询盘明细 ——
  function needMatch(rec, row, need) {
    if (!need) return true;
    const g = X.tagsOf(rec, row);
    if (need.kind === 'intent') return !!g[need.value];
    if (need.kind === 'model') return g.model === need.value;
    if (need.kind === 'pick') return g.pick === need.value;
    return (g[need.kind] || []).includes(need.value);
  }
  function listSection(cur, scopedAll, range, rowsById, ctx) {
    const sec = make('section', 'inq-list-sec');
    const unverified = scopedAll.filter(r => r.type === 'unverified');
    // 1.22.2 起只算广告客户：「仅来电」「主动开发」不在这里，在客户看板里看
    const lists = {new:cur.total.list, unverified};
    const head = make('div', 'view-bar');
    const tabs = make('div', 'seg seg-tabs');
    for (const [key, label] of [['new', '新增广告客户'], ['unverified', '首次日期待核实']]) {
      const on = st.tab === key;
      const b = button(label, () => update(() => { st.tab = key; }), 'seg-btn' + (on ? ' is-on' : ''), {pressed:on});
      b.append(make('span', 'seg-count', lists[key].length));
      tabs.append(b);
    }
    const layout = make('div', 'seg seg-sm');
    for (const [key, label, ic] of [['compact', '列表', 'rows'], ['cards', '卡片', 'grid']]) {
      const on = st.layout === key;
      layout.append(button('', () => update(() => { st.layout = key; }), 'seg-btn' + (on ? ' is-on' : ''), {icon:ic, aria:label, title:label, pressed:on}));
    }
    const title = make('div', 'view-title');
    title.append(make('h2', '', '询盘明细'));
    head.append(title, tabs, layout);
    sec.append(head);
    sec.append(listFilters(lists[st.tab]));
    const chips = activeChips();
    if (chips) sec.append(chips);
    const f = {...st.list, iso:'', src:''};
    const rows = I.sortList(lists[st.tab].filter(rec => I.matchList(rec, rowsById.get(rec.chat), st.tab === 'new' ? f :
      {...f, level:'', effective:false, engage:'', up:false}) && (st.tab !== 'new' || needMatch(rec, rowsById.get(rec.chat), st.list.need))), st.sort);
    if (!rows.length) {
      const empty = make('div', 'empty');
      empty.append(icon('inbox', 28), make('strong', '', lists[st.tab].length ? '没有符合筛选的客户' : {
        new:'这段时间没有新增的广告客户', unverified:'没有需要核实首次日期的广告客户'}[st.tab]));
      if (lists[st.tab].length) empty.append(button('清空筛选', clearList, 'btn btn-sm'));
      sec.append(empty);
      return sec;
    }
    const box = make('div', st.layout === 'cards' ? 'inq-cards' : 'list inq-rows');
    for (const rec of rows.slice(0, st.limit)) {
      box.append(st.layout === 'cards' ? hqCard(rec, rowsById.get(rec.chat), ctx) : listRow(rec, rowsById.get(rec.chat), ctx));
    }
    sec.append(box);
    if (rows.length > st.limit) {
      sec.append(button('显示更多（还有 ' + (rows.length - st.limit) + ' 位）', () => { st.limit += PAGE * 2; rerender(); },
        'btn btn-ghost more', {icon:'chevronDown'}));
    }
    sec.append(make('p', 'muted small inq-count', '共 ' + rows.length + ' 位' + (rows.length !== lists[st.tab].length ? '（筛选前 ' + lists[st.tab].length + ' 位）' : '')));
    return sec;
  }
  function listFilters(list) {
    const bar = make('div', 'filterbar inq-filters');
    const search = make('label', 'search');
    search.append(icon('search', 16));
    const q = make('input');
    q.type = 'search';
    q.placeholder = '搜名字、号码、国家、需求';
    q.value = st.list.q;
    q.setAttribute('aria-label', '搜索新增客户');
    let timer;
    q.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        st.list.q = q.value.trim();
        st.limit = PAGE;
        persist();
        rerender();
        const again = document.querySelector('.inq-filters input[type=search]');
        if (again) { again.focus(); again.setSelectionRange?.(again.value.length, again.value.length); }
      }, 200);
    });
    search.append(q);
    const select = (label, value, options, onChange) => {
      const s = make('select', 'select' + (value ? ' is-on' : ''));
      s.setAttribute('aria-label', label);
      for (const [k, text] of options) { const o = make('option', '', text); o.value = k; s.append(o); }
      s.value = value;
      s.addEventListener('change', () => update(() => onChange(s.value)));
      return s;
    };
    const isos = [...new Set(list.map(r => r.iso || '?'))].sort();
    const country = select('国家', st.iso, [['', '全部国家'], ...isos.map(i => [i, i === '?' ? '未知国家' : I.geoOf(i).zh])], v => { st.iso = v; });
    const level = select('询盘质量', st.list.effective ? 'effective' : st.list.level, [['', '全部质量'], ['effective', '有效（高质量 + 普通）'],
      ...I.LEVELS.map(l => [l, I.LEVEL_TEXT[l]])], v => { st.list.effective = v === 'effective'; st.list.level = v === 'effective' ? '' : v; });
    const eng = select('互动', st.list.engage, [['', '全部互动'], ['real', '实质互动'], ['prefill', '仅广告话术'], ['none', '无实质内容'], ['unknown', '互动未知']],
      v => { st.list.engage = v; });
    const grade = select('A/B/C 等级', st.list.grade, [['', '全部等级'], ['A', 'A 类'], ['B', 'B 类'], ['C', 'C 类'], ['-', '未打分']], v => { st.list.grade = v; });
    const sort = select('排序', st.sort, [['quality', '按质量'], ['time', '最新在前'], ['timeAsc', '最早在前'], ['country', '按国家']], v => { st.sort = v; });
    sort.classList.remove('is-on');
    const waiting = button('等我回复', () => update(() => { st.list.waiting = !st.list.waiting; }), 'btn btn-ghost' + (st.list.waiting ? ' is-on' : ''),
      {icon:'inbox', pressed:st.list.waiting, title:'只看客户发来消息、你还没回的'});
    bar.append(search, country, level, eng, grade, waiting, sort);
    return bar;
  }
  function activeChips() {
    const chips = [];
    const add = (text, clear) => chips.push([text, clear]);
    // 首日质量、实质互动、质量提升、需求这几个条件只用在「新增客户」栏（仅来电、主动开发、待核实的客户没有首日质量）
    const newTab = st.tab === 'new';
    const off = !newTab && (st.list.level || st.list.effective || st.list.engage || st.list.up || st.list.need);
    if (st.src) add(I.SOURCE_TEXT[st.src], () => { st.src = ''; });
    if (st.iso) add(I.geoOf(st.iso === '?' ? '' : st.iso).zh, () => { st.iso = ''; });
    if (newTab && st.list.level) add(I.LEVEL_TEXT[st.list.level], () => { st.list.level = ''; });
    if (newTab && st.list.effective) add('有效询盘', () => { st.list.effective = false; });
    if (newTab && st.list.engage) add(I.ENGAGE_TEXT[st.list.engage], () => { st.list.engage = ''; });
    if (newTab && st.list.up) add('首日之后质量提升', () => { st.list.up = false; });
    if (st.list.day) add(st.list.day, () => { st.list.day = ''; });
    if (st.list.hour !== '' && st.list.hour !== null && st.list.hour !== undefined) {
      add(st.list.hour + ':00 时段（' + (st.list.tz === 'local' ? '客户当地' : '北京时间') + '）', () => { st.list.hour = ''; });
    }
    if (st.list.heat) add(I.WEEK[st.list.heat.wd] + ' ' + st.list.heat.hour + ':00（' + (st.list.heat.tz === 'local' ? '客户当地' : '北京时间') + '）',
      () => { st.list.heat = null; });
    if (newTab && st.list.need) add({intent:{qty:'说了采购数量', budget:'说了预算', plan:'说了采购时间'}[st.list.need.value],
      pick:st.list.need.value + ' 号海报'}[st.list.need.kind] || String(st.list.need.value), () => { st.list.need = null; });
    if (st.list.grade) add(st.list.grade === '-' ? '未打分' : st.list.grade + ' 类', () => { st.list.grade = ''; });
    if (st.list.waiting) add('等我回复', () => { st.list.waiting = false; });
    if (st.list.q) add('搜索「' + st.list.q + '」', () => { st.list.q = ''; });
    if (!chips.length && !off) return null;
    const box = make('div', 'active-filters');
    if (chips.length) {
      box.append(make('span', 'chips-label', '筛选中'));
      for (const [text, clear] of chips) {
        const chip = button(text, () => update(clear), 'chip', {title:'去掉这个条件'});
        chip.append(icon('x', 12));
        box.append(chip);
      }
      box.append(button('清空', clearList, 'btn btn-ghost btn-xs'));
    }
    if (off) box.append(make('span', 'muted small', '这一栏的客户没有首日质量，质量和需求的筛选只用在「新增客户」栏。'));
    return box;
  }
  function clearList() { update(() => { st.list = emptyList(); st.iso = ''; }); }
  function listRow(rec, row, ctx) {
    const r = row || recRow(rec);
    const id = M.identity(r);
    const node = make('div', 'crow irow' + (ctx.selected === rec.chat ? ' is-selected' : ''));
    node.tabIndex = 0;
    node.setAttribute('role', 'button');
    node.setAttribute('aria-label', id.title);
    const when = make('div', 'cell irow-time');
    when.append(make('strong', 'mono', I.bjTime(rec.t)), make('span', 'muted small', I.shortDay(rec.day)));
    when.title = '首次来信（北京时间）' + rec.day + ' ' + I.bjTime(rec.t);
    const who = make('div', 'cell who');
    const l1 = make('div', 'line l1');
    l1.append(make('strong', 'name ellipsis', id.title));
    const src = srcTag(rec);
    if (src) l1.append(src);
    const l2 = make('div', 'line l2 muted');
    l2.append(make('span', 'country', I.geoOf(rec.iso).zh));
    const local = row ? U.localTag(row, ctx.now) : null;
    if (local) l2.append(local);
    if (!id.isPhone && id.tail) l2.append(make('span', 'tail', '尾号 ' + id.tail));
    who.append(l1, l2);
    const q = make('div', 'cell irow-q');
    if (rec.type === 'inquiry') {
      const line = make('div', 'q-line');
      line.append(qualityBadge(rec.level, {short:true, locked:rec.first?.source === 'manual',
        title:(rec.first?.reason || '') + (rec.first?.t ? '（依据：' + fmtDT(rec.first.t) + ' 的消息）' : '')}));
      const eng = engTag(rec);
      if (eng) line.append(eng);
      q.append(line);
      if (rec.nowLevel && rec.nowLevel !== rec.level) {
        const up = make('span', 'q-now muted small');
        up.append(icon('arrowRight', 11), make('span', '', '现在 ' + I.LEVEL_SHORT[rec.nowLevel]));
        up.title = '首日之后的进展：' + (rec.now?.reason || '');
        q.append(up);
      }
    } else if (rec.type === 'unverified') {
      const tag = make('span', 'tag tag-pending', '首次日期待核实');
      const note = rec.note || '';
      const short = note.split('，').pop() || '';
      tag.title = note || '还没确认第一次来信的日期';
      q.append(tag);
      if (short) {
        const why = make('span', 'muted small ellipsis q-why', short);
        why.title = note;
        q.append(why);
      }
    } else {
      q.append(make('span', 'muted small', {call:'只打了电话', outbound:'我方先联系'}[rec.type] || ''));
    }
    const tags = make('div', 'cell tags');
    const t1 = make('div', 'line l1');
    if (row) {
      t1.append(U.gradeBadge(row));
      const stage = U.stageChip(M.stageOf(row));
      if (stage) t1.append(stage);
    }
    tags.append(t1);
    const needCell = make('div', 'cell need');
    const need = row ? M.needInfo(row) : null;
    const nl = make('div', 'line l1' + (need?.main ? '' : ' muted'));
    nl.append(icon('truck', 13), make('span', 'ellipsis', need?.main || rec.first?.reason || '需求待确认'));
    needCell.append(nl);
    const status = make('div', 'cell state');
    if (row) {
      const info = M.statusInfo(row, ctx.now, ctx.intervals);
      status.append(U.statusLine(info, 'line l1'));
    }
    const actions = make('div', 'cell actions');
    if (rec.type === 'unverified') {
      actions.append(button('是新客户', () => ctx.inqEdit({id:rec.chat}, {op:'status', value:'new'}, '已确认是新客户'), 'btn btn-sm', {icon:'check'}),
        button('老客户', () => ctx.inqEdit({id:rec.chat}, {op:'status', value:'old'}, '已标为老客户'), 'btn btn-ghost btn-sm'));
    }
    actions.append(button('打开聊天', () => ctx.openChat(r), 'btn btn-sm btn-chat', {icon:'chat', title:'在 WhatsApp 网页版打开这个聊天'}));
    node.append(U.avatar(r, '', {flag:true}), when, who, q, tags, needCell, status, actions);
    node.addEventListener('click', () => ctx.select(rec.chat));
    node.addEventListener('dblclick', () => ctx.openChat(r));
    node.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target === node) ctx.openChat(r); });
    return node;
  }

  // —— 弹层：广告日报 / 广告花费 ——
  function openSheet(name) {
    st.sheet = name;
    if (name === 'report' || name === 'spend') loadSpend();
    rerender();
  }
  function closeSheet() { st.sheet = ''; st.rep.ai.confirm = false; st.rep.ai.showData = false; rerender(); }
  function sheetFrame(title, sub, body, foot, cls) {
    const scrim = make('div', 'sheet-scrim');
    scrim.addEventListener('click', e => { if (e.target === scrim) closeSheet(); });
    // 键盘留给弹层（方向键滚动报告），不让看板拿去切换客户
    scrim.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') closeSheet(); });
    const sheet = make('div', 'sheet ' + cls);
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-label', title);
    const head = make('div', 'sheet-head');
    const t = make('div', 'sheet-title');
    t.append(make('h2', '', title));
    if (sub) t.append(make('span', 'muted small', sub));
    head.append(t, button('', closeSheet, 'icon-btn', {icon:'x', aria:'关闭', title:'关闭（Esc）'}));
    sheet.append(head, body);
    if (foot) sheet.append(foot);
    scrim.append(sheet);
    return scrim;
  }
  // 日报要的数据：页面已经取到的够用就直接用，不够再单独取一次
  function reportData(range) {
    const span = I.fetchSpan(range);
    if (st.data && st.data.from <= span.from && st.data.to >= span.to) return st.data;
    const key = span.from + '|' + span.to;
    if (st.rep.key === key && st.rep.data) return st.rep.data;
    if (!(st.rep.loading && st.rep.key === key)) {
      st.rep.loading = true;
      st.rep.key = key;
      C.api('/crm/inquiries?from=' + span.from + '&to=' + span.to)
        .then(res => { if (st.rep.key === key) { st.rep.data = res; st.rep.error = ''; } })
        .catch(err => { if (st.rep.key === key) st.rep.error = err.message; })
        .finally(() => { st.rep.loading = false; rerender(); });
    }
    return null;
  }
  function reportAnalysis(ctx) {
    const range = I.rangeOf(st.rep.kind, ctx.now);
    const data = reportData(range);
    if (!data) return null;
    const raw = data.records.map(I.norm);
    const records = raw.filter(I.adOnly);
    const rowsById = new Map(ctx.rows.map(r => [r.id, r]));
    const pending = {unverified:records.filter(r => r.type === 'unverified').length};
    return X.analyze({records, rowsById, range, now:ctx.now, coverage:data.coverage || {}, src:st.rep.src, iso:'',
      calls:data.calls, pending, spend:st.spend.entries, others:I.others(raw, range)});
  }
  function reportSheet(ctx) {
    const body = make('div', 'sheet-body rep-body');
    const bar = make('div', 'rep-bar');
    bar.append(seg(REPORT_KINDS, st.rep.kind, key => { st.rep.kind = key; st.rep.ai = {...st.rep.ai, state:'', text:'', error:'', checks:null}; persist(); rerender(); }, 'seg-sm', '报告时段'),
      seg([['fb', 'Facebook 广告'], ['', '全部广告']], st.rep.src, key => { st.rep.src = key; st.rep.ai = {...st.rep.ai, state:'', text:'', error:'', checks:null}; persist(); rerender(); },
        'seg-sm', '统计口径'));
    body.append(bar);
    const A = reportAnalysis(ctx);
    if (!A) {
      body.append(make('p', 'muted rep-wait', st.rep.error ? '读不到数据：' + st.rep.error : '正在读取…'));
      return sheetFrame('广告询盘分析日报', '', body, null, 'report-sheet');
    }
    const blocks = X.report(A, {kind:st.rep.kind});
    const layout = make('div', 'rep-layout');
    layout.append(reportDoc(blocks));
    const side = make('div', 'rep-side');
    const copyBtn = button('复制纯文本', () => U.copyText(X.plainText(blocks), copyBtn), 'btn btn-primary', {icon:'copy', title:'适合直接粘贴到微信 / WhatsApp'});
    const imgBtn = button(st.rep.busy === 'png' ? '正在生成…' : '导出长图', async () => {
      st.rep.busy = 'png'; rerender();
      const ok = await CRM.inqExport?.exportPng(blocks, '元启_广告询盘' + (REPORT_KINDS.find(k => k[0] === st.rep.kind)?.[1] || '日报') + '_' + A.range.to + '.png').catch(() => false);
      st.rep.busy = '';
      if (!ok) C.toast('这个环境导出不了图片', 'error');
      rerender();
    }, 'btn', {icon:'download', title:'2 倍清晰度 PNG，宽 1080，本机生成'});
    imgBtn.disabled = st.rep.busy === 'png';
    side.append(copyBtn, imgBtn);
    side.append(make('p', 'muted small', '基础数据简报：本机按规则生成，不花 AI 额度。所有数字都来自左边的统计。'));
    side.append(aiBox(A));
    layout.append(side);
    body.append(layout);
    const scope = st.rep.src ? 'Facebook 广告口径（另附全部广告汇总）' : '全部广告口径（Facebook、Instagram、其他广告）';
    return sheetFrame('广告询盘分析日报', scope + ' · 国家按号码所属国', body, null, 'report-sheet');
  }
  function reportDoc(blocks) {
    const doc = make('article', 'rep-doc');
    for (const b of blocks) {
      if (b.t === 'head') {
        const h = make('header', 'rep-head');
        h.append(make('h3', '', b.title));
        for (const l of b.lines) h.append(make('p', '', l));
        doc.append(h);
      } else if (b.t === 'section') doc.append(make('h4', 'rep-sec', b.icon + ' ' + b.title));
      else if (b.t === 'kpis') {
        const g = make('div', 'rep-kpis');
        for (const [k, v] of b.items) { const it = make('div', 'rep-kpi'); it.append(make('span', 'muted', k), make('strong', '', v)); g.append(it); }
        doc.append(g);
      } else if (b.t === 'label') doc.append(make('p', 'rep-label', b.text));
      else if (b.t === 'text') doc.append(make('p', 'rep-text' + (b.muted ? ' muted' : ''), b.text));
      else if (b.t === 'bullets') { const ul = make('ul', 'rep-list'); for (const x of b.items) ul.append(make('li', '', x)); doc.append(ul); }
      else if (b.t === 'country') {
        const c = make('div', 'rep-country');
        const h = make('div', 'rep-c-head');
        h.append(make('strong', '', b.flag + ' ' + b.name), stackBar({...b.stack, new:b.stack.high + b.stack.normal + b.stack.shallow + b.stack.pending, zh:b.name}, 1));
        c.append(h);
        for (const l of b.lines) c.append(make('p', '', l));
        doc.append(c);
      } else if (b.t === 'rec') {
        const box = make('div', 'rep-rec tone-' + b.tone);
        box.append(make('h5', '', b.title));
        if (!b.items.length) box.append(make('p', 'muted small', '暂无'));
        for (const r of b.items) {
          const it = make('div', 'rep-rec-item');
          it.append(make('strong', '', (r.flag ? r.flag + ' ' : '') + r.zh));
          for (const [k, v] of [['数据发现', r.found], ['可能原因', r.why], ['建议动作', r.act]]) {
            const p = make('p', k === '建议动作' ? 'is-act' : '');
            p.append(make('span', 'rk', k), make('span', '', v));
            it.append(p);
          }
          box.append(it);
        }
        doc.append(box);
      }
    }
    return doc;
  }
  // AI 深度分析：你点了才做；先给你看要发什么
  function aiBox(A) {
    const ai = st.rep.ai;
    const box = make('div', 'ai-box');
    const head = make('div', 'ai-head');
    head.append(icon('sparkles', 15), make('strong', '', 'AI 深度广告分析'));
    box.append(head);
    const payload = X.aiPayload(A, st.rep.kind);
    const key = st.rep.kind + '|' + st.rep.src + '|' + A.range.to;
    if (ai.key !== key) Object.assign(ai, {key, state:'', text:'', error:'', checks:null});
    if (ai.state === 'done' && ai.text) {
      const out = make('div', 'ai-out');
      for (const line of ai.text.split('\n')) out.append(make('p', line.trim() ? '' : 'gap', line));
      box.append(make('p', 'muted small', 'AI 根据下面这份汇总数字写的分析，' + (ai.checks?.mismatch?.length ? '有 ' + ai.checks.mismatch.length +
        ' 处数字和输入对不上（已标出），请以统计为准。' : '引用的数字已和输入逐个核对。')), out);
      if (ai.checks?.mismatch?.length) box.append(make('p', 'tip-warn small', '对不上的数字：' + ai.checks.mismatch.join('、')));
      const copy = button('复制 AI 分析', () => U.copyText(ai.text, copy), 'btn btn-sm', {icon:'copy'});
      box.append(copy, button('重新生成', () => { ai.state = ''; ai.confirm = true; rerender(); }, 'btn btn-ghost btn-sm'));
      return box;
    }
    if (ai.state === 'running') {
      box.append(make('p', 'muted small', '正在生成，通常 20–60 秒…'), make('div', 'progress is-busy'));
      return box;
    }
    if (ai.error) box.append(make('p', 'error-text small', ai.error));
    box.append(make('p', 'muted small', '用你所选 AI 的额度，调用 1 次。AI 只拿到汇总数字，不允许编造成本、ROI 或比例。'));
    if (!ai.confirm) {
      box.append(button('生成 AI 深度分析', () => { ai.confirm = true; rerender(); }, 'btn btn-sm', {icon:'sparkles'}));
      return box;
    }
    const send = make('div', 'ai-confirm');
    send.append(make('p', '', '会发送：' + payload.countries.length + ' 个国家的汇总数字和趋势、首日质量构成、实质互动、需求分类计数、数据说明。'),
      make('p', '', '不会发送：客户名字、电话号码、头像、聊天原文。'));
    const view = button(ai.showData ? '收起要发送的数据' : '查看要发送的数据', () => { ai.showData = !ai.showData; rerender(); }, 'btn btn-ghost btn-xs');
    send.append(view);
    if (ai.showData) send.append(make('pre', 'ai-data', JSON.stringify(payload, null, 1)));
    const go = button('确认生成', () => runAi(payload, key), 'btn btn-primary btn-sm', {icon:'sparkles'});
    send.append(go, button('取消', () => { ai.confirm = false; rerender(); }, 'btn btn-ghost btn-sm'));
    box.append(send);
    return box;
  }
  async function runAi(payload, key) {
    const ai = st.rep.ai;
    Object.assign(ai, {state:'running', error:'', confirm:false, showData:false});
    rerender();
    try {
      let r = await C.api('/crm/inquiry/brief', {action:'start', kind:st.rep.kind, payload});
      for (let i = 0; i < 90 && r && r.state === 'running'; i++) {
        await new Promise(res => setTimeout(res, 2000));
        if (ai.key !== key) return;
        r = await C.api('/crm/inquiry/brief', {action:'status', id:r.id});
      }
      if (ai.key !== key) return;
      if (!r || r.state !== 'done' || !r.text) throw Error(r?.error || 'AI 没有返回结果，请稍后再试。');
      Object.assign(ai, {state:'done', text:r.text, checks:r.checks || null});
    } catch (err) {
      Object.assign(ai, {state:'', error:/404|没有响应|Not Found/i.test(err.message) ? '本机服务还没更新到 1.21.0（确认改版后会一起更新）。' : err.message});
    }
    rerender();
  }

  // 广告花费：手动录入或导入 CSV，只存在这台 Mac；没有花费时不算任何成本
  async function loadSpend(force = false) {
    const sp = st.spend;
    if (sp.loading || (sp.entries && !force)) return;
    sp.loading = true;
    try {
      const r = await C.api('/crm/ad-spend');
      sp.entries = Array.isArray(r.entries) ? r.entries : [];
      sp.error = '';
    } catch (err) {
      sp.error = /404|没有响应|Not Found/i.test(err.message) ? '本机服务还没更新到 1.21.0，花费功能确认改版后一起更新。' : err.message;
      sp.entries = sp.entries || null;
    } finally { sp.loading = false; rerender(); }
  }
  async function spendOp(body, done) {
    const sp = st.spend;
    sp.saving = true; rerender();
    try {
      const r = await C.api('/crm/ad-spend', body);
      sp.entries = Array.isArray(r.entries) ? r.entries : sp.entries;
      sp.error = '';
      // 同一天、同一国家、同一广告系列只留一行：重复导入同一份表不会算两遍
      if (r.replaced) C.toast((r.added ? '新增 ' + r.added + ' 行，' : '') + r.replaced + ' 行和已有的同一天、同一国家、同一广告系列重复，已改成新金额');
      if (done) done();
    } catch (err) { C.toast(err.message, 'error'); }
    finally { sp.saving = false; rerender(); }
  }
  function isoFromText(text) {
    const s = String(text || '').trim();
    if (!s) return '';
    if (/^[A-Za-z]{2}$/.test(s)) return s.toUpperCase();
    const low = s.toLowerCase();
    const hit = (CRM.geo?.countries || []).find(c => c.zh === s || (c.en || '').toLowerCase() === low);
    return hit ? hit.iso : null;
  }
  // CSV：日期,国家,广告系列,花费[,币种]；第一行是表头也行。看不懂的行列出来，不导入
  function parseCsv(text) {
    const rows = [];
    for (const raw of String(text).split(/\r?\n/)) {
      if (!raw.trim()) continue;
      const cells = [];
      let cur = '', q = false;
      for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (q) { if (ch === '"' && raw[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
        else if (ch === '"') q = true; else if (ch === ',' || ch === '\t' || ch === ';') { cells.push(cur.trim()); cur = ''; } else cur += ch;
      }
      cells.push(cur.trim());
      rows.push(cells);
    }
    const head = rows[0]?.map(x => x.toLowerCase()) || [];
    const find = (...names) => head.findIndex(h => names.some(n => h.includes(n)));
    let col = {date:find('date', '日期', 'day'), iso:find('country', '国家', 'region'), campaign:find('campaign', '广告系列', '系列'),
      spend:find('spend', 'amount', '花费', '金额', 'cost'), currency:find('currency', '币种')};
    let start = 1;
    if (col.date < 0 || col.spend < 0) { col = {date:0, iso:1, campaign:2, spend:3, currency:4}; start = 0; }
    const ok = [], bad = [];
    rows.slice(start).forEach((cells, k) => {
      const line = k + start + 1;
      const d = String(cells[col.date] || '').replace(/[./]/g, '-').replace(/^(\d{4})-(\d{1,2})-(\d{1,2})$/, (m, y, mo, da) => y + '-' + mo.padStart(2, '0') + '-' + da.padStart(2, '0'));
      const money = Number(String(cells[col.spend] || '').replace(/[$,\s]|USD/gi, ''));
      const iso = col.iso >= 0 ? isoFromText(cells[col.iso]) : '';
      if (!I.validDay(d) || !Number.isFinite(money) || money < 0) { bad.push(line + ' 行：日期或花费看不懂'); return; }
      if (iso === null) { bad.push(line + ' 行：国家「' + cells[col.iso] + '」认不出（可写两位代码，如 TZ）'); return; }
      ok.push({date:d, iso, campaign:col.campaign >= 0 ? String(cells[col.campaign] || '').slice(0, 80) : '', spend:Math.round(money * 100) / 100,
        currency:(col.currency >= 0 && cells[col.currency] ? cells[col.currency] : 'USD').toUpperCase().slice(0, 3)});
    });
    return {ok, bad};
  }
  function spendSheet() {
    const sp = st.spend;
    const body = make('div', 'sheet-body spend-body');
    body.append(make('p', 'muted small', '可选。录入 Facebook 广告后台的花费后，日报才会按「日期 × 国家」算单个新增 / 有效 / 高质量询盘成本。' +
      '广告系列只显示花费，不算单个询盘成本（询盘没有可靠的广告系列归因）。数据只存在这台 Mac。'));
    if (sp.error) body.append(make('p', 'tip-warn small', sp.error));
    if (sp.loading && !sp.entries) { body.append(make('p', 'muted', '正在读取…')); return sheetFrame('广告花费', '', body, null, 'spend-sheet'); }
    const form = make('div', 'spend-form');
    const f = sp.form;
    const input = (type, key, label, attrs = {}) => {
      const l = make('label', 'field');
      l.append(make('span', 'muted small', label));
      const n = make('input', 'date-input');
      n.type = type; n.value = f[key] || '';
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
      n.addEventListener('input', () => { f[key] = n.value; });
      l.append(n);
      return l;
    };
    const countryField = make('label', 'field');
    countryField.append(make('span', 'muted small', '国家（可不填）'));
    const sel = make('select', 'select select-sm');
    for (const [k, text] of [['', '全部国家 / 不分国家'], ...(CRM.geo?.countries || []).map(c => [c.iso, c.zh]).sort((a, b) => a[1].localeCompare(b[1], 'zh'))]) {
      const o = make('option', '', text); o.value = k; sel.append(o);
    }
    sel.value = f.iso || '';
    sel.addEventListener('change', () => { f.iso = sel.value; });
    countryField.append(sel);
    const add = button('添加', () => {
      const money = Number(f.spend);
      if (!I.validDay(f.date) || !Number.isFinite(money) || money < 0) { C.toast('请填日期和花费（美元）', 'error'); return; }
      spendOp({op:'add', entry:{date:f.date, iso:f.iso || '', campaign:(f.campaign || '').trim().slice(0, 80), spend:Math.round(money * 100) / 100, currency:'USD'}},
        () => { sp.form = {date:f.date, iso:f.iso, campaign:'', spend:''}; });
    }, 'btn btn-primary btn-sm', {icon:'check'});
    add.disabled = sp.saving || !!sp.error;
    form.append(input('date', 'date', '日期'), countryField, input('text', 'campaign', '广告系列（可不填）', {placeholder:'例如 TZ-自卸车-12月'}),
      input('number', 'spend', '花费（美元）', {min:'0', step:'0.01'}), add);
    body.append(form);
    const csv = make('div', 'spend-csv');
    const file = make('input');
    file.type = 'file';
    file.accept = '.csv,text/csv,text/plain';
    file.addEventListener('change', () => {
      const one = file.files?.[0];
      if (!one) return;
      const reader = new FileReader();
      reader.onload = () => { sp.csv = {name:one.name, ...parseCsv(reader.result)}; rerender(); };
      reader.readAsText(one);
    });
    const pickFile = button('导入 CSV…', () => file.click(), 'btn btn-sm', {icon:'upload', title:'列：日期, 国家, 广告系列, 花费[, 币种]'});
    pickFile.disabled = !!sp.error;
    csv.append(pickFile, make('span', 'muted small', 'CSV 列：日期, 国家, 广告系列, 花费（可从广告后台按天 × 国家导出）'));
    body.append(csv);
    if (sp.csv) {
      const pv = make('div', 'csv-preview');
      pv.append(make('p', '', sp.csv.name + '：能导入 ' + sp.csv.ok.length + ' 行' + (sp.csv.bad.length ? '，' + sp.csv.bad.length + ' 行看不懂（不导入）' : '')));
      for (const b of sp.csv.bad.slice(0, 5)) pv.append(make('p', 'tip-warn small', b));
      const go = button('导入这 ' + sp.csv.ok.length + ' 行', () => spendOp({op:'import', entries:sp.csv.ok}, () => { sp.csv = null; }), 'btn btn-primary btn-sm');
      go.disabled = !sp.csv.ok.length || sp.saving;
      pv.append(go, button('取消', () => { sp.csv = null; rerender(); }, 'btn btn-ghost btn-sm'));
      body.append(pv);
    }
    const entries = (sp.entries || []).slice().sort((a, b) => b.date.localeCompare(a.date));
    if (!entries.length) body.append(make('div', 'inq-empty-line muted', '还没有录入花费。没有花费时，页面和日报都不出现成本、ROI、点击率、转化率。'));
    else {
      const table = make('div', 'spend-table');
      const head = make('div', 'spend-row spend-headrow');
      for (const h of ['日期', '国家', '广告系列', '花费', '']) head.append(make('span', '', h));
      table.append(head);
      for (const e of entries.slice(0, 200)) {
        const row = make('div', 'spend-row');
        row.append(make('span', 'mono', e.date), make('span', '', e.iso ? I.geoOf(e.iso).zh : '不分国家'), make('span', 'ellipsis', e.campaign || '—'),
          make('span', 'num', X.money(e.spend, e.currency || 'USD')),
          button('', () => spendOp({op:'delete', id:e.id}), 'icon-btn', {icon:'x', aria:'删除这一行', title:'删除这一行'}));
        table.append(row);
      }
      body.append(table);
      const sum = entries.reduce((n, e) => n + Number(e.spend || 0), 0);
      body.append(make('p', 'muted small', '共 ' + entries.length + ' 行，合计 ' + X.money(sum, 'USD')));
    }
    return sheetFrame('广告花费', '可选 · 只存在本机', body, null, 'spend-sheet');
  }

  // —— 历史询盘初始化 ——
  async function estimate() {
    const it = st.init;
    Object.assign(it, {loading:true, error:'', estimate:null});
    try { it.estimate = await C.api('/crm/inquiry/job', {action:'estimate', kind:it.kind, days:it.days}); }
    catch (err) { it.error = err.message; }
    finally { it.loading = false; rerender(); }
  }
  function initPanel(job, ctx) {
    const it = st.init;
    const box = make('section', 'panel inq-init');
    const head = make('div', 'panel-head');
    head.append(make('h2', '', '初始化历史询盘'), make('span', 'muted', '补齐以前的统计；你不点开始就不会做'),
      button('', () => { it.open = false; rerender(); }, 'icon-btn inq-init-close', {icon:'x', aria:'关闭'}));
    box.append(head);
    if (job && ['running', 'paused'].includes(job.state)) {
      box.append(jobBox(job));
      return box;
    }
    const steps = make('div', 'init-steps');
    for (const [kind, title, text] of [
      ['read', '① 在本机核对首次来信', '让插件在 WhatsApp 网页版往前翻每个聊天，找到客户第一次来信的日子。只在这台电脑上读，不调用 AI，不花钱。'],
      ['ai', '② AI 判断首日询盘质量', '把每位新客户「首次来信那天」的聊天交给 AI 判断质量（每位 1 次调用）。只发那一天的文字，号码和邮箱先遮掉。'],
    ]) {
      const on = it.kind === kind;
      const b = button('', () => { it.kind = kind; estimate(); }, 'init-step' + (on ? ' is-on' : ''), {pressed:on});
      b.append(make('strong', '', title), make('span', 'muted small', text));
      steps.append(b);
    }
    box.append(steps);
    const days = make('div', 'seg');
    for (const [d, label] of [[7, '近 7 天'], [30, '近 30 天'], [90, '近 90 天'], [3650, '全部可读']]) {
      const on = it.days === d;
      days.append(button(label, () => { it.days = d; estimate(); }, 'seg-btn' + (on ? ' is-on' : ''), {pressed:on}));
    }
    box.append(days);
    const est = make('div', 'init-est');
    if (it.loading) est.append(make('span', 'muted', '正在估算…'));
    else if (it.error) est.append(make('span', 'error-text', it.error));
    else if (it.estimate) {
      const e = it.estimate;
      est.append(make('p', '', '要处理 ' + e.count + ' 位客户，约 ' + Math.max(1, e.minutes) + ' 分钟' +
        (e.kind === 'ai' ? '，' + e.calls + ' 次 AI 调用' : '，不调用 AI') + '。'));
      if (e.skipped?.done) est.append(make('p', 'muted small', e.skipped.done + ' 位已经做过，跳过。'));
      if (e.skipped?.noai) est.append(make('p', 'muted small', e.skipped.noai + ' 位你设了「不交给 AI」，跳过。'));
      if (e.kind === 'read' && !e.listed) est.append(make('p', 'tip-warn small', '插件的聊天列表只看最近 90 天有往来的单聊，更早的统计会缺少当时联系过、之后再没联系的客户。'));
      if (e.kind === 'ai' && !ctx.chatgpt) est.append(make('p', 'tip-warn small', '还没连接 AI，请先点插件图标连接自己的模型。'));
      const startBtn = button('开始', () => startJob(e), 'btn btn-primary btn-sm', {icon:'play'});
      startBtn.disabled = !e.count || (e.kind === 'ai' && !ctx.chatgpt);
      est.append(startBtn);
    }
    box.append(est);
    if (job && ['done', 'cancelled'].includes(job.state)) box.append(jobBox(job));
    box.append(make('p', 'fine muted', '读的时候 WhatsApp 网页版要开着。读历史只是让网页版多载入一些更早的消息，和你往上翻聊天一样，不会打开聊天、不标已读、不发消息。'));
    return box;
  }
  function jobBox(job) {
    const box = make('div', 'init-job');
    const p = job.total ? Math.round((job.done + job.failed.length) / job.total * 100) : 0;
    const bar = make('div', 'progress');
    const fill = make('i');
    fill.style.width = p + '%';
    bar.append(fill);
    const kind = job.kind === 'ai' ? 'AI 判断首日质量' : '本机核对首次来信';
    box.append(make('p', '', kind + '：' + {running:'进行中', paused:'已暂停', done:'已完成', cancelled:'已结束'}[job.state] +
      ' · ' + job.done + ' / ' + job.total + (job.failed.length ? ' · 失败 ' + job.failed.length : '') +
      (job.kind === 'ai' ? ' · 已调用 ' + job.calls + ' 次' : '')), bar);
    if (job.currentName || job.current) box.append(make('p', 'muted small', '正在处理：' + (job.currentName || '…')));
    if (job.left && job.state !== 'done') box.append(make('p', 'muted small', '还剩 ' + job.left + ' 位，约 ' + job.minutes + ' 分钟'));
    if (job.note) box.append(make('p', 'tip-warn small', job.note));
    const actions = make('div', 'd-actions');
    if (job.state === 'running') actions.append(button('暂停', () => jobAction('pause'), 'btn btn-sm', {icon:'pause'}));
    if (job.state === 'paused') actions.append(button('继续', () => jobAction('resume'), 'btn btn-primary btn-sm', {icon:'play'}));
    if (job.failed.length && job.state !== 'running') actions.append(button('重试失败的 ' + job.failed.length + ' 位', () => jobAction('retry'), 'btn btn-sm', {icon:'refresh'}));
    if (['running', 'paused'].includes(job.state)) actions.append(button('结束', () => jobAction('cancel'), 'btn btn-ghost btn-sm'));
    box.append(actions);
    if (job.failed.length) {
      const list = make('ul', 'init-failed');
      for (const f of job.failed.slice(0, 8)) list.append(make('li', 'small', (f.name || '客户') + '：' + f.error));
      box.append(list);
    }
    return box;
  }
  async function startJob(e) {
    const msg = e.kind === 'ai' ? '开始让 AI 判断 ' + e.count + ' 位新客户的首日询盘质量？\n会用 ' + e.calls + ' 次 AI 调用，随时可以暂停。' :
      '开始在本机核对 ' + e.count + ' 个聊天的首次来信日期？\n不调用 AI，约 ' + Math.max(1, e.minutes) + ' 分钟，随时可以暂停。';
    if (!confirm(msg)) return;
    await jobAction('start', {kind:e.kind, days:e.days});
    st.init.estimate = null;
  }
  async function jobAction(action, extra = {}) {
    try {
      const r = await C.api('/crm/inquiry/job', {action, ...extra});
      if (C.data) C.data.inquiry = {...(C.data.inquiry || {}), job:r.job};
      if (r.job?.state === 'running') drive();
      rerender();
      return r;
    } catch (err) {
      C.toast(err.message, 'error');
      return null;
    }
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // 看板开着时一位一位做：取下一位 → 插件读 → 交给本机服务；AI 那一步等本机服务分析完再取下一位
  async function drive() {
    if (driving || !C) return;
    driving = true;
    try {
      for (let guard = 0; guard < 20000; guard++) {
        const r = await C.api('/crm/inquiry/job', {action:'next'});
        if (C.data) C.data.inquiry = {...(C.data.inquiry || {}), job:r.job};
        if (r.wait) { await sleep(2000); continue; }
        if (!r.chat) {
          if (r.job?.state === 'done') { C.toast('历史询盘初始化完成'); st.fetchedAt = 0; }
          break;
        }
        const res = await C.worker({action:'inquiry-read', chat:r.chat, task:r.task});
        if (!res?.ok) {
          const error = res?.error || '读取没有成功。';
          await C.api('/crm/inquiry/job', {action:res?.noTab ? 'release' : 'failed', chat:r.chat, error});
          if (res?.noTab) { C.toast('初始化已暂停：' + error, 'error'); break; }
          continue;
        }
        if (r.task?.purpose === 'ai') {
          for (let wait = 0; wait < 200; wait++) {
            await sleep(2000);
            const s = await C.api('/crm/inquiry/job', {action:'status'});
            if (!s.job || s.job.current !== r.chat) break;
          }
        }
        if (guard % 5 === 0) { st.fetchedAt = 0; rerender(); }
      }
    } catch (err) {
      C?.toast('初始化中断：' + err.message + '。可以点「初始化历史询盘」继续。', 'error');
    } finally {
      driving = false;
      st.fetchedAt = 0;
      C?.reload();
    }
  }

  // —— 整页 ——
  function render(main, ctx) {
    C = ctx;
    // 弹层里正在输入（花费表单）时，后台刷新先不重画，免得打断输入；下次再画
    const oldSheet = main.querySelector?.('.sheet');
    const active = document.activeElement;
    if (st.sheet && oldSheet && active && ['INPUT', 'SELECT', 'TEXTAREA'].includes(active.tagName) && oldSheet.contains(active)) return;
    const keepScroll = main.querySelector?.('.sheet-body')?.scrollTop || 0;
    const range = I.rangeOf(st.range, ctx.now, st.custom);
    const span = I.fetchSpan(range);
    const key = span.from + '|' + span.to;
    if ((st.key !== key || ctx.dataNow > st.fetchedAt) && !(st.loading && st.key === key)) fetchData(span, key);
    const job = ctx.data?.inquiry?.job;
    if (job?.state === 'running' && !driving) drive();
    if (!st.data || st.data.key !== key) {
      const parts = [];
      const bar = make('div', 'inq-head');
      const title = make('div', 'view-title');
      title.append(make('h2', '', '询盘分析'), make('span', 'muted', range.label));
      bar.append(title);
      parts.push(bar);
      if (st.error) {
        const box = make('div', 'empty');
        box.append(icon('alert', 28), make('strong', '', '读不到询盘数据'), make('p', '', st.error + '。请确认本机服务在运行，并已更新到最新版本。'),
          button('重试', () => { st.key = ''; rerender(); }, 'btn btn-sm'));
        parts.push(box);
      } else {
        const sk = make('div', 'inq-skeleton');
        for (const cls of ['sk-metrics', 'sk-insight', 'sk-geo', 'sk-charts']) sk.append(make('div', 'skeleton ' + cls));
        parts.push(sk);
      }
      main.replaceChildren(...parts);
      return;
    }
    const data = st.data;
    // 1.22.2：只分析广告进来的客户。地推等自然询盘、来源未确认、仅来电、主动开发不进统计，只在顶上说一句
    const raw = data.records.map(I.norm);
    const all = raw.filter(I.adOnly);
    const others = I.others(raw, range, st.iso);
    const rowsById = new Map(ctx.rows.map(r => [r.id, r]));
    const prior = I.priorOf(range);
    // 全局筛选：来源 + 国家；地图和国家排行只跟来源走（选中的国家高亮）
    const scoped = I.scope(all, {src:st.src, iso:st.iso});
    const bySrc = I.scope(all, {src:st.src});
    const cur = I.summarize(scoped, range), prev = I.summarize(scoped, prior);
    const geoCur = I.summarize(bySrc, range), geoPrev = I.summarize(bySrc, prior);
    const cov = I.coverageOf(range, data.coverage), pcov = I.coverageOf(prior, data.coverage);
    const cmpOk = cov.complete && pcov.complete;
    const srcAll = I.summarize(I.scope(all, {iso:st.iso}), range).total;
    const srcCounts = {...srcAll.src, total:srcAll.new};
    const pending = {...(data.pending || {}), unverified:all.filter(r => r.type === 'unverified').length, quality:cur.total.pending};
    const vctx = {...ctx, synced:data.synced || ctx.synced, calls:data.calls};
    const A = X.analyze({records:all, rowsById, range, now:ctx.now, coverage:data.coverage, src:st.src, iso:st.iso,
      calls:data.calls, pending, spend:st.spend.entries, others});
    const parts = [header(range, vctx, cov, pending, srcCounts, others)];
    if (st.init.open) parts.push(initPanel(job || data.job, ctx));
    else if (job && ['running', 'paused'].includes(job.state)) {
      const mini = make('div', 'banner banner-info inq-job-mini');
      const text = make('div', 'banner-text');
      text.append(icon('history', 16), make('span', '', '历史询盘初始化' + (job.state === 'running' ? '进行中' : '已暂停') + '：' + job.done + ' / ' + job.total));
      mini.append(text, button('查看', () => { st.init.open = true; rerender(); }, 'btn btn-sm'));
      parts.push(mini);
    }
    parts.push(metrics(cur, prev, cmpOk, scoped, range, vctx));
    parts.push(insight(A, range));
    parts.push(geoPanel(geoCur, geoPrev, bySrc, range, rowsById, cmpOk));
    parts.push(trendsPanel(scoped, cur, range));
    parts.push(demandPanel(scoped, range, rowsById));
    parts.push(hqSection(cur, range, rowsById, ctx), listSection(cur, scoped, range, rowsById, ctx));
    if (st.sheet === 'report') parts.push(reportSheet(ctx));
    else if (st.sheet === 'spend') parts.push(spendSheet());
    main.replaceChildren(...parts);
    const body = main.querySelector?.('.sheet-body');
    if (body && keepScroll) body.scrollTop = keepScroll;
    const scrim = main.querySelector?.('.sheet-scrim');
    if (scrim) { scrim.tabIndex = -1; if (document.activeElement === document.body || !scrim.contains(document.activeElement)) scrim.focus?.(); }
  }

  CRM.inquiryView = {render, state:st, drive, refresh:() => { st.fetchedAt = 0; }, parseCsv};
})();
