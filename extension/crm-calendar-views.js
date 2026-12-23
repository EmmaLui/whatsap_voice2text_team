// 营销日历的页面：首页右边的「近期日历」，和单独一页「营销日历」（月历、本月事项、详情、待定）。
// 日期规则在 crm-calendar-model.js，事项在 crm-calendar-data.js。你的设置走本机服务 /crm/wb 保存。
// 独立运行：不读客户资料、不推荐客户、不生成消息、不发送。
(() => {
  const CRM = globalThis.CRM;
  const U = CRM.ui, K = CRM.cal;
  const {make, button} = U;

  // 页面自己的小状态（不存盘）
  const vs = {month:'', selected:'', scope:'all', adding:false, editing:'', card:null, forms:new Map()};
  const cal = ctx => ctx.wb?.calendar || {};
  const note = (text, cls = 'muted small') => make('p', cls, text);
  const kindChip = o => make('span', 'cal-kind is-' + o.kind, o.cat);
  const post = (ctx, body, done) => ctx.post({kind:'calendar', ...body}, done);
  const near = o => o.days <= 1 && o.left >= 0;
  const title = o => o.name + (o.guess ? '（预计）' : '');

  // 表单里填到一半的内容要留着：别处一刷新，整页会重画
  function keep(key, el, value) {
    el.value = vs.forms.has(key) ? vs.forms.get(key) : value;
    for (const type of ['input', 'change']) el.addEventListener(type, () => vs.forms.set(key, el.value));
    return el;
  }
  function input(key, type, value = '', attrs = {}) {
    const el = make(type === 'textarea' ? 'textarea' : 'input', 'input');
    if (type !== 'textarea') el.type = type;
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return keep(key, el, value);
  }
  function options(list) {
    const el = make('select', 'select');
    for (const [value, text] of list) { const o = make('option', '', text); o.value = value; el.append(o); }
    return el;
  }
  const field = (label, el, cls = '') => { const l = make('label', 'wb-field ' + cls); l.append(make('span', '', label), el); return l; };
  const forget = prefix => { for (const k of [...vs.forms.keys()]) if (k.startsWith(prefix)) vs.forms.delete(k); };
  // 开始日期必填时返回 [开始, 结束]；填错返回 null 并提示
  function readDays(ctx, from, to, blankOk = false) {
    if (blankOk && !from.value && !to.value) return ['', ''];
    if (!K.valid(from.value) || to.value && (!K.valid(to.value) || to.value < from.value)) {
      ctx.toast('请选正确的日期，结束日期不能早于开始日期。', 'error');
      return null;
    }
    return [from.value, to.value || from.value];
  }

  // ———————————————— 首页：近期日历 ————————————————
  const HOME = 5;
  function homePanel(ctx) {
    const box = make('section', 'panel wb-panel cal-home');
    const head = make('div', 'panel-head');
    const list = ctx.wb ? K.reminders(cal(ctx), ctx.now) : [];
    head.append(make('h2', '', '近期日历'), make('span', 'muted', !ctx.wb ? '—' : list.length ? list.length + ' 件' : ''));
    box.append(head);
    if (!ctx.wb) { box.append(note('工作台数据还没读到。', 'wb-empty')); return box; }
    for (const o of list.slice(0, HOME)) {
      const row = make('div', 'cal-due' + (near(o) ? ' is-near' : ''));
      const top = make('div', 'cal-due-top');
      top.append(button(title(o), () => open(ctx, o), 'link wb-name'), make('span', 'cal-when', K.whenText(o)));
      const sub = make('div', 'cal-due-sub');
      sub.append(kindChip(o), make('span', 'muted small', K.dateText(o) + ' · ' + K.areaText(o)),
        button('知道了', () => post(ctx, {op:'mark', key:o.key, on:true}, '「' + o.name + '」这次不再提醒'), 'btn btn-sm btn-ghost', {title:'这次不再提醒，明年照常'}));
      row.append(top, sub);
      box.append(row);
    }
    if (!list.length) {
      const next = K.upcoming(cal(ctx), ctx.now);
      box.append(note('近期没有日历事项。' + (next ? '下一个是' + K.areaText(next) + '的' + next.name + '，' + K.dateText(next) + '，' + K.whenText(next) + '。' : ''), 'wb-empty'));
    }
    const links = make('div', 'wb-inline');
    links.append(button(list.length > HOME ? '还有 ' + (list.length - HOME) + ' 件，打开日历' : '打开日历', () => ctx.go('calendar'), 'link'));
    box.append(links);
    return box;
  }
  function open(ctx, o) {
    vs.scope = 'all';
    vs.selected = o.key;
    vs.editing = '';
    vs.month = (o.days < 0 ? K.todayOf(ctx.now) : o.start).slice(0, 7);
    ctx.go('calendar');
  }
  function pick(ctx, key) {
    vs.selected = vs.selected === key ? '' : key;
    vs.editing = '';
    ctx.rerender();
    if (vs.selected) vs.card?.scrollIntoView?.({block:'nearest'});      // 窗口窄时详情在列表上面，滚过去
  }

  // ———————————————— 一个事项的详情 ————————————————
  function card(o, ctx) {
    const box = make('article', 'cal-card is-' + o.kind);
    const head = make('div', 'cal-card-head');
    head.append(kindChip(o), make('span', 'cal-when' + (near(o) ? ' is-near' : ''), K.whenText(o)));
    box.append(head, make('h3', '', o.name));
    const facts = make('dl', 'cal-tips');
    const row = (label, value) => {
      const dd = make('dd', '', typeof value === 'string' ? value : '');
      if (typeof value !== 'string') dd.append(value);
      facts.append(make('dt', '', label), dd);
    };
    row('当地日期', K.fullDate(o));
    row('地区', K.areaText(o, vs.scope));
    if (o.group && !K.isCountry(vs.scope)) row('适用国家', o.where.map(K.nameOf).join('、') + '。以各国当地公告为准');
    row('是否确定', make('span', o.guess ? 'cal-guess' : '', o.guess ? '预计，待当地确认' : o.moved ? '按你填的日期' + (o.original ? '，原来是 ' + K.dateText({start:o.original[0], end:o.original[1]}) : '') :
      o.custom ? '按你填的日期' : o.derived ? '这一年没有单独核对，按 ' + K.year + ' 年的资料推算' : '已核对'));
    if (o.src) {
      const a = make('a', 'link', o.src.name);
      a.href = o.src.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      row('日期依据', a);
    } else row('日期依据', o.custom ? '你自己加的' : '等当季公告');
    if (o.note) row(o.custom ? '备注' : o.kind === 'quiet' ? '注意' : '选题或注意', o.note);
    box.append(facts);

    const tools = make('div', 'wb-inline cal-tools');
    tools.append(button(o.bell ? '提醒：开' : '提醒：关', () => post(ctx, {op:'bell', id:o.id, on:!o.bell}, o.bell ? '「' + o.name + '」以后不再提醒' : '「' + o.name + '」以后会提醒'),
      'btn btn-sm btn-ghost', {icon:o.bell ? 'check' : 'pause', pressed:o.bell, title:'提前 ' + o.lead + ' 天出现在首页'}));
    tools.append(...editButtons(o, ctx));
    box.append(tools, note(o.bell ? o.done ? '这次点过「知道了」，首页不再提醒。' : '提前 ' + o.lead + ' 天出现在首页。' : '首页不提醒，月历里还能看到。'));
    if (o.done && o.bell) box.append(button('这次还是提醒我', () => post(ctx, {op:'mark', key:o.key, on:false}, '已恢复提醒'), 'link'));
    if (vs.editing === o.key) box.append(dateForm(o, ctx));
    return box;
  }
  function editButtons(o, ctx) {
    const out = [button(!o.start ? '定日期' : o.group ? '确认某国日期' : '修正日期', () => { vs.editing = vs.editing === o.key ? '' : o.key; forget('day:'); ctx.rerender(); },
      'btn btn-sm btn-ghost', {icon:'edit', pressed:vs.editing === o.key})];
    if (o.moved) out.push(button(o.original ? '恢复原来的日期' : '放回待定', async () => {
      const res = await post(ctx, {op:'date', key:o.key, from:'', to:''}, o.original ? '已恢复' : '已放回待定');
      if (!res) return;
      vs.selected = o.original ? o.key.replace(/\.[A-Z]{2}$/, '') : '';
      if (o.original) vs.month = o.original[0].slice(0, 7);
      ctx.rerender();
    }, 'btn btn-sm btn-ghost', {icon:'undo'}));
    if (o.custom) out.push(button('删除', () => { if (vs.selected === o.key) vs.selected = ''; post(ctx, {op:'remove', id:o.id}, '已删除「' + o.name + '」'); }, 'btn btn-sm btn-ghost', {icon:'trash'}));
    return out;
  }
  // 修正、确认、定日期共用。一组国家的日子只能一国一国确认，不改动其他国家
  function dateForm(o, ctx) {
    const box = make('div', 'wb-form cal-form cal-day-form');
    const country = o.group ? keep('day:iso', options(o.where.map(iso => [iso, K.nameOf(iso)])), o.where.includes(vs.scope) ? vs.scope : o.where[0]) : null;
    if (country) box.append(field('哪个国家', country));
    const from = input('day:from', 'date', o.start), to = input('day:to', 'date', o.end > o.start ? o.end : '');
    box.append(field('开始日期', from), field('结束日期（一天的不用填）', to));
    const row = make('div', 'wb-inline wide');
    row.append(button('保存', async () => {
      const days = readDays(ctx, from, to);
      if (!days) return;
      const key = country ? o.key + '.' + country.value : o.key;
      const res = await post(ctx, {op:'date', key, from:days[0], to:days[1]}, country ? '只更新了' + K.nameOf(country.value) : '日期已保存');
      if (!res) return;
      vs.editing = ''; vs.selected = key; vs.month = days[0].slice(0, 7); forget('day:');
      ctx.rerender();
    }, 'btn btn-sm btn-primary'), button('取消', () => { vs.editing = ''; forget('day:'); ctx.rerender(); }, 'btn btn-sm btn-ghost'));
    if (country) row.append(note('只改这一个国家，其他国家还是原来的日期。'));
    box.append(row);
    return box;
  }

  // ———————————————— 自己加一个日子 ————————————————
  function addForm(ctx) {
    const box = make('div', 'wb-form cal-form');
    const name = input('add:name', 'text', '', {maxlength:'40', placeholder:'例如：1 号厂春节停工'});
    const kind = keep('add:kind', options(K.OWN_KINDS.map(k => [k, K.KINDS[k]])), 'mine');
    const area = keep('add:area', options([['CNAF', '中国和非洲'], ['CN', '中国'], ['AF', '非洲（跨国）'], ...K.COUNTRIES.map(c => [c.iso, c.name])]), vs.scope === 'all' ? 'CNAF' : vs.scope);
    const from = input('add:from', 'date'), to = input('add:to', 'date');
    const lead = input('add:lead', 'number', '7', {min:'0', max:'90', step:'1'});
    const memo = input('add:note', 'textarea', '', {maxlength:'200', placeholder:'选题、注意事项（可不填）'});
    box.append(field('名称', name), field('类别', kind), field('地区', area), field('开始日期（不确定就留空，先放待定）', from), field('结束日期（一天的不用填）', to),
      field('提前几天提醒', lead), field('备注', memo, 'wide'));
    const row = make('div', 'wb-inline wide');
    row.append(button('保存', async () => {
      const days = Number(lead.value);
      if (!name.value.trim()) return ctx.toast('请写这个日子的名称。', 'error');
      const span = readDays(ctx, from, to, true);
      if (!span) return;
      if (lead.value === '' || !Number.isInteger(days) || days < 0 || days > 90) return ctx.toast('提前提醒的天数请填 0 到 90。', 'error');
      const res = await post(ctx, {op:'add', name:name.value.trim(), type:kind.value, area:area.value, from:span[0], to:span[1], lead:days, note:memo.value.trim()},
        span[0] ? '已加到日历' : '已放进待定');
      if (!res) return;
      vs.adding = false;
      if (span[0]) { vs.month = span[0].slice(0, 7); vs.selected = res.calendar?.custom?.at(-1)?.id || ''; }
      forget('add:');
      ctx.rerender();
    }, 'btn btn-sm btn-primary'), button('取消', () => { vs.adding = false; forget('add:'); ctx.rerender(); }, 'btn btn-sm btn-ghost'));
    box.append(row);
    return box;
  }

  // ———————————————— 月历 ————————————————
  function monthHead(ctx, today) {
    const head = make('div', 'cal-month-head');
    const go = ym => { vs.month = ym; vs.selected = ''; vs.editing = ''; ctx.rerender(); };
    const jump = make('input', 'input cal-jump');
    jump.type = 'month';
    jump.value = vs.month;
    jump.setAttribute('aria-label', '跳到哪个月');
    jump.title = '跳到指定月份';
    jump.addEventListener('change', () => { if (K.validMonth(jump.value) && jump.value !== vs.month) go(jump.value); });
    head.append(button('', () => go(K.shiftMonth(vs.month, -1)), 'icon-btn cal-prev', {icon:'chevronRight', title:'上个月', aria:'上个月'}),
      make('h2', '', vs.month.slice(0, 4) + ' 年 ' + +vs.month.slice(5) + ' 月'),
      button('', () => go(K.shiftMonth(vs.month, 1)), 'icon-btn', {icon:'chevronRight', title:'下个月', aria:'下个月'}),
      jump, button('回到今天', () => go(today.slice(0, 7)), 'btn btn-sm btn-ghost'));

    const scope = make('div', 'cal-scope');
    const set = s => { vs.scope = s; vs.editing = ''; ctx.rerender(); };
    const seg = make('div', 'seg');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', '显示范围');
    for (const [s, text] of [['all', '中国和非洲'], ['CN', '中国'], ['AF', '非洲']]) seg.append(button(text, () => set(s), 'seg-btn' + (vs.scope === s ? ' is-on' : ''), {pressed:vs.scope === s}));
    const one = options([['', '选一个非洲国家'], ...K.COUNTRIES.map(c => [c.iso, c.name])]);
    one.className = 'select select-sm' + (K.isCountry(vs.scope) ? ' is-on' : '');
    one.setAttribute('aria-label', '只看一个非洲国家');
    one.value = K.isCountry(vs.scope) ? vs.scope : '';
    one.addEventListener('change', () => set(one.value || 'AF'));
    scope.append(seg, one);
    head.append(scope);
    return head;
  }
  function monthView(ctx, items, today) {
    const box = make('section', 'panel cal-month');
    box.append(monthHead(ctx, today));
    const grid = make('div', 'cal-grid');
    for (const w of ['一', '二', '三', '四', '五', '六', '日']) grid.append(make('div', 'cal-wday', w));
    K.monthGrid(vs.month, items).forEach((c, i) => {
      const cell = make('div', 'cal-cell' + (c.inside ? '' : ' is-out') + (c.iso === today ? ' is-today' : ''));
      cell.dataset.day = c.iso;
      const num = make('span', 'cal-dnum', String(+c.iso.slice(8)));
      if (c.iso === today) num.title = '今天';
      cell.append(num);
      const ev = (o, cls, text) => {
        const say = title(o) + '，' + K.areaText(o, vs.scope) + '，' + K.dateText(o);
        const b = button(text, () => pick(ctx, o.key), 'cal-ev is-' + o.kind + cls + (o.bell ? '' : ' is-minor') + (vs.selected === o.key ? ' is-on' : ''), {title:say, aria:say});
        cell.append(b);
        return b;
      };
      for (const o of c.bars) {
        if (!o) { cell.append(make('span', 'cal-gap')); continue; }
        // 横条的名字写在开头和每周一，中间接着画，不重复写
        const first = o.start === c.iso, named = first || i % 7 === 0;
        const b = ev(o, ' is-bar' + (first ? ' is-start' : '') + (o.end === c.iso ? ' is-end' : ''), named ? K.label(o, vs.scope) : '\u00a0');
        if (!named) b.tabIndex = -1;
      }
      for (const o of c.singles) ev(o, '', K.label(o, vs.scope));
      grid.append(cell);
    });
    box.append(grid);
    const legend = make('div', 'cal-legend');
    for (const [kind, text] of Object.entries(K.KINDS)) if (items.some(o => o.kind === kind)) legend.append(make('span', 'cal-kind is-' + kind, text));
    if (items.some(o => !o.bell)) legend.append(make('span', 'muted small', '只有边框、字发灰的：已关提醒'));
    if (legend.children.length) box.append(legend);
    return box;
  }

  // ———————————————— 本月全部事项、待定 ————————————————
  function monthList(ctx, items) {
    const box = make('section', 'panel wb-panel cal-list');
    const head = make('div', 'panel-head');
    head.append(make('h2', '', +vs.month.slice(5) + ' 月全部事项'), make('span', 'muted', items.length + ' 项'));
    box.append(head);
    if (!items.length) box.append(note('这个月没有收录的事项。', 'wb-empty'));
    for (const o of items) {
      const row = make('button', 'cal-row' + (o.key === vs.selected ? ' is-on' : ''));
      row.type = 'button';
      const text = make('span', 'cal-row-text');
      text.append(make('strong', '', o.name), make('span', 'muted small', K.areaText(o, vs.scope)));
      if (o.guess) text.append(make('span', 'cal-guess small', '预计，待当地确认'));
      row.append(make('span', 'cal-row-date', K.dateText(o)), text, kindChip(o));
      row.addEventListener('click', () => pick(ctx, o.key));
      box.append(row);
    }
    return box;
  }
  function pendingBox(ctx) {
    const list = K.pending(cal(ctx), ctx.now).filter(o => K.inScope(o, vs.scope));
    if (!list.length) return null;
    const box = make('section', 'panel wb-panel cal-pending');
    const head = make('div', 'panel-head');
    head.append(make('h2', '', '待定'), make('span', 'muted', list.length + ' 项'));
    box.append(head, note('还没有准确日期，不在月历里。日期公布后点「定日期」。'));
    for (const o of list) {
      const row = make('div', 'cal-wait');
      const top = make('div', 'cal-due-top');
      top.append(make('strong', '', o.name), kindChip(o));
      row.append(top, note(K.areaText(o) + (o.note ? ' · ' + o.note : '')));
      const tools = make('div', 'wb-inline');
      tools.append(...editButtons(o, ctx));
      if (o.src) {
        const a = make('a', 'link small', '看' + o.src.name);
        a.href = o.src.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        tools.append(a);
      }
      row.append(tools);
      if (vs.editing === o.key) row.append(dateForm(o, ctx));
      box.append(row);
    }
    return box;
  }

  // ———————————————— 整页 ————————————————
  function renderCalendar(root, ctx) {
    const today = K.todayOf(ctx.now);
    vs.month ||= today.slice(0, 7);
    const {first, last, from, to} = K.monthRange(vs.month);
    const items = K.build(cal(ctx), ctx.now, from, to).filter(o => K.inScope(o, vs.scope));
    const inMonth = items.filter(o => o.start <= last && o.end >= first);
    const frag = [];
    const bar = make('div', 'view-bar');
    const heading = make('div', 'view-title');
    heading.append(make('h2', '', '营销日历'), make('span', 'muted', '中国和非洲 54 国的重要日期，按当地日期排列'));
    bar.append(heading, button('加一个日子', () => { vs.adding = !vs.adding; ctx.rerender(); }, 'btn btn-sm', {icon:'plus', pressed:vs.adding}));
    frag.push(bar);
    if (!ctx.wb) frag.push(note(ctx.wbError ? '工作台数据没读到（' + ctx.wbError + '）。日历照常能看，你加的日子和改过的日期暂时看不到，也存不了。' : '正在读取你的设置…', 'wb-warn'));
    if (vs.adding) frag.push(addForm(ctx));
    const y = vs.month.slice(0, 4);
    if (y !== String(K.year)) frag.push(note(y + ' 年没有单独核对：只显示每年固定的日子和能推算的节日。中国放假、补班和展会目前只有 ' + K.year + ' 年的。', 'cal-year muted small'));

    const layout = make('div', 'cal-layout');
    const side = make('div', 'cal-side');
    const picked = items.find(o => o.key === vs.selected);
    vs.card = picked ? card(picked, ctx) : null;
    side.append(vs.card || note('点月历或下面列表里的事项，这里显示日期、依据和选题。', 'cal-hint muted small'));
    const wait = pendingBox(ctx);
    if (wait) side.append(wait);
    layout.append(monthView(ctx, items, today), side, monthList(ctx, inMonth));
    frag.push(layout, note('资料核对到 ' + K.checked.replace(/^(\d+)-0?(\d+)-0?(\d+)$/, '$1 年 $2 月 $3 日') + '。节日当天和实际放假可能不同；工厂、港口、货代的停复工要分别确认。'));
    root.replaceChildren(...frag);
  }

  CRM.calViews = {homePanel, renderCalendar, state:vs};
})();
