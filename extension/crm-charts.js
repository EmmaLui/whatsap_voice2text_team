// 客户看板的图：未来 7 天跟进日历（今日待办里）和数据概览。全部用 HTML/CSS 画，点一下就筛选客户列表。
// 只画手上真有的数据：等级、国家、阶段、跟进日期、来源。不画增长率、转化率、ROI 这类算不出来的数。
(() => {
  const CRM = globalThis.CRM;
  const M = CRM.model, U = CRM.ui;
  const {make, icon} = U;

  // 悬停提示：一个共用的小浮层
  let tip;
  function tooltip(node, lines) {
    node.addEventListener('mouseenter', () => {
      if (!tip) { tip = make('div', 'chart-tip'); tip.setAttribute('role', 'tooltip'); document.body.append(tip); }
      tip.replaceChildren(...lines.map((text, i) => make(i ? 'span' : 'strong', '', text)));
      tip.hidden = false;
    });
    node.addEventListener('mousemove', e => {
      if (!tip) return;
      const x = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8);
      tip.style.left = x + 'px';
      tip.style.top = (e.clientY + 16) + 'px';
    });
    node.addEventListener('mouseleave', () => { if (tip) tip.hidden = true; });
  }
  // 内容是几个节点（比如带头像）的提示：悬停时才生成
  function richTip(node, build) {
    const place = e => {
      if (!tip || tip.hidden) return;
      const x = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8);
      const y = e.clientY + 16 + tip.offsetHeight > innerHeight - 8 ? e.clientY - tip.offsetHeight - 12 : e.clientY + 16;
      tip.style.left = x + 'px';
      tip.style.top = y + 'px';
    };
    node.addEventListener('mouseenter', e => {
      if (!tip) { tip = make('div', 'chart-tip'); tip.setAttribute('role', 'tooltip'); document.body.append(tip); }
      tip.replaceChildren(...build().map(x => typeof x === 'string' ? make('span', '', x) : x));
      tip.hidden = false;
      place(e);
    });
    node.addEventListener('mousemove', place);
    node.addEventListener('mouseleave', () => { if (tip) tip.hidden = true; });
    node.addEventListener('focus', () => {
      const r = node.getBoundingClientRect?.();
      if (r) { node.dispatchEvent(new MouseEvent('mouseenter', {clientX:r.left + r.width / 2, clientY:r.top + r.height / 2})); }
    });
    node.addEventListener('blur', () => { if (tip) tip.hidden = true; });
  }
  // 点了以后图会重画，旧的悬停提示要先收起来
  const hideTip = () => { if (tip) tip.hidden = true; };
  function clickable(node, label, run) {
    node.tabIndex = 0;
    node.setAttribute('role', 'button');
    node.setAttribute('aria-label', label);
    node.addEventListener('click', () => { hideTip(); run(); });
    node.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); hideTip(); run(); } });
  }

  // —— 未来 7 天跟进日历 ——
  function renderCalendar(box, days, selected, pick) {
    hideTip();
    const max = Math.max(1, ...days.map(d => d.count));
    const strip = make('div', 'cal');
    for (const d of days) {
      const on = selected === d.offset;
      const cell = make('div', 'cal-day' + (on ? ' is-on' : '') + (d.count ? '' : ' is-zero') + (d.offset === 0 ? ' is-today' : ''));
      const head = make('div', 'cal-head');
      head.append(make('span', 'cal-week', d.week), make('span', 'cal-date muted', d.date));
      const num = make('div', 'cal-num');
      num.append(make('strong', '', d.count), make('span', 'unit', '位'));
      const bar = make('div', 'cal-bar');
      const fill = make('i', '');
      fill.style.width = (d.count / max * 100) + '%';
      bar.append(fill);
      const foot = make('div', 'cal-foot');
      if (d.a) foot.append(U.pill('cal-a', 'A 类 ' + d.a));
      if (d.overdue) {
        const o = make('span', 'cal-overdue');
        o.append(icon('alert', 12), make('span', '', '含逾期 ' + d.overdue));
        foot.append(o);
      }
      if (!foot.children.length) foot.append(make('span', 'muted', d.count ? '无 A 类' : '无安排'));
      cell.append(head, num, bar, foot);
      clickable(cell, d.week + ' ' + d.date + ' 跟进 ' + d.count + ' 位', () => pick(d.offset));
      cell.setAttribute('aria-pressed', String(on));
      tooltip(cell, [d.week + ' ' + d.iso, '要跟进 ' + d.count + ' 位' + (d.a ? '，其中 A 类 ' + d.a : ''),
        d.offset === 0 ? '包括之前没跟进、已经逾期的 ' + d.overdue + ' 位' : '', on ? '再点一次取消筛选' : '点击只看这天的客户'].filter(Boolean));
      strip.append(cell);
    }
    box.append(strip);
  }

  // —— 卡片外壳：图 / 表切换 ——
  // extra：放在标题右边、「表格」按钮前面的控件（比如下拉框）
  function chartCard(title, sub, table, extra) {
    const card = make('section', 'chart-card');
    const head = make('div', 'chart-head');
    const t = make('div', 'chart-title');
    t.append(make('h3', '', title));
    if (sub) t.append(make('span', 'muted small', sub));
    const body = make('div', 'chart-body');
    const tableBox = make('div', 'chart-table');
    tableBox.hidden = true;
    const toggle = U.button('表格', () => {
      const showTable = tableBox.hidden;
      tableBox.hidden = !showTable;
      body.hidden = showTable;
      toggle.querySelector('.label').textContent = showTable ? '图表' : '表格';
    }, 'btn btn-ghost btn-xs', {title:'切换表格 / 图表'});
    head.append(t);
    if (extra) head.append(extra);
    head.append(toggle);
    const tbl = make('table');
    const thead = make('thead'), tr = make('tr');
    for (const h of table.head) tr.append(make('th', '', h));
    thead.append(tr);
    const tbody = make('tbody');
    for (const row of table.rows) {
      const r = make('tr');
      for (const cell of row) r.append(make('td', '', cell));
      tbody.append(r);
    }
    tbl.append(thead, tbody);
    tableBox.append(tbl);
    card.append(head, body, tableBox);
    return {card, body};
  }
  const pct = (n, total) => total ? Math.round(n / total * 100) + '%' : '0%';

  // 等级分布：一根高的分段条 + 图例（同一个客户只属于一个等级，可以相加）
  function gradeChart(data, pick) {
    const order = [['A', 'A 类'], ['B', 'B 类'], ['C', 'C 类'], ['', '未打分']];
    const total = data.total;
    const {card, body} = chartCard('客户等级', '共 ' + total + ' 位', {head:['等级', '人数', '占比'],
      rows:order.map(([g, label]) => [label, data.grades[g], pct(data.grades[g], total)])});
    const bar = make('div', 'seg-bar');
    for (const [g, label] of order) {
      const n = data.grades[g];
      if (!n) continue;
      const part = make('div', 'seg-part fill-' + (g || 'none'));
      part.style.flexGrow = String(n);
      if (n / Math.max(total, 1) >= 0.08) part.append(make('span', 'seg-label', n));
      clickable(part, label + ' ' + n + ' 位', () => pick({grades:[g]}, label));
      tooltip(part, [label, n + ' 位 · ' + pct(n, total), '点击筛选']);
      bar.append(part);
    }
    if (!total) bar.append(make('div', 'seg-part fill-empty'));
    const legend = make('div', 'legend');
    for (const [g, label] of order) {
      const item = make('button', 'legend-item');
      item.type = 'button';
      item.append(make('i', 'swatch fill-' + (g || 'none')), make('span', '', label), make('strong', '', data.grades[g]));
      item.addEventListener('click', () => { hideTip(); pick({grades:[g]}, label); });
      legend.append(item);
    }
    body.append(bar, legend);
    return card;
  }

  // 横向条：国家、阶段
  function barList(items, opts) {
    const list = make('div', 'hbars');
    const max = Math.max(1, ...items.map(i => i.value));
    for (const item of items) {
      const line = make('div', 'hbar' + (item.value ? '' : ' is-zero') + (item.cls ? ' ' + item.cls : ''));
      const label = make('span', 'hbar-label ellipsis', item.label);
      const track = make('span', 'hbar-track');
      const fill = make('i', 'hbar-fill');
      fill.style.width = (item.value / max * 100) + '%';
      track.append(fill);
      const value = make('span', 'hbar-value', item.value);
      line.append(label, track, value);
      if (item.extra) line.append(make('span', 'hbar-extra muted', item.extra));
      else if (opts.extraCol) line.append(make('span', 'hbar-extra'));
      if (item.value && item.pick) {
        clickable(line, item.label + ' ' + item.value + ' 位', item.pick);
        tooltip(line, [item.label, item.value + ' 位' + (item.extra ? ' · ' + item.extra : ''), '点击筛选']);
      }
      list.append(line);
    }
    if (opts.extraCol) list.classList.add('has-extra');
    return list;
  }
  function countryChart(data, pick) {
    const top = data.countries.slice(0, 10);
    const rest = data.countries.slice(10);
    const abText = c => [c.A ? 'A ' + c.A : '', c.B ? 'B ' + c.B : ''].filter(Boolean).join(' · ');
    const {card, body} = chartCard('国家排行', '按号码区号 · 前 ' + top.length + ' 个', {head:['国家', '客户', 'A 类', 'B 类'],
      rows:data.countries.map(c => [c.name, c.count, c.A, c.B])});
    const flagged = c => (CRM.ui.flagEmoji?.(c.iso) ? CRM.ui.flagEmoji(c.iso) + ' ' : '') + c.name;
    body.append(barList(top.map(c => ({label:flagged(c), value:c.count, extra:abText(c),
      pick:c.name === '未知国家' ? null : () => pick({country:c.name}, c.name)})), {extraCol:true}));
    if (rest.length) body.append(make('p', 'muted small', '另有 ' + rest.length + ' 个国家共 ' + rest.reduce((s, c) => s + c.count, 0) + ' 位，见表格'));
    return card;
  }
  function stageChart(data, pick) {
    const main = data.stages.filter(s => M.PIPELINE.includes(s.name));
    const side = data.stages.filter(s => !M.PIPELINE.includes(s.name));
    const {card, body} = chartCard('销售阶段分布', '各阶段现在有多少客户（不是转化漏斗）', {head:['阶段', '客户'],
      rows:data.stages.map(s => [s.name === M.UNKNOWN_STAGE ? '尚未识别' : s.name, s.count])});
    body.append(barList(main.map(s => ({label:s.name, value:s.count, pick:() => pick({stage:s.name}, s.name)})), {}));
    body.append(make('div', 'chart-divider'));
    body.append(barList(side.map(s => ({label:s.name === M.UNKNOWN_STAGE ? '尚未识别' : s.name, value:s.count, cls:'is-side',
      pick:() => pick({stage:s.name}, s.name === M.UNKNOWN_STAGE ? '尚未识别阶段' : s.name)})), {}));
    return card;
  }
  function planChart(rows, now, pick) {
    const days = M.calendar(rows, now);
    const max = Math.max(1, ...days.map(d => d.count));
    const {card, body} = chartCard('未来 7 天跟进计划', '不含等我回复 · 今天含逾期', {head:['日期', '跟进', 'A 类', '逾期'],
      rows:days.map(d => [d.week + ' ' + d.date, d.count, d.a, d.offset === 0 ? d.overdue : '—'])});
    const cols = make('div', 'vbars');
    for (const d of days) {
      const col = make('div', 'vbar' + (d.count ? '' : ' is-zero'));
      const value = make('span', 'vbar-value', d.count || '');
      const track = make('div', 'vbar-track');
      const fill = make('i', 'vbar-fill');
      fill.style.height = (d.count / max * 100) + '%';
      track.append(fill);
      const label = make('span', 'vbar-label');
      label.append(make('strong', '', d.week), make('span', 'muted', d.date));
      col.append(value, track, label);
      if (d.a) col.append(make('span', 'vbar-a', 'A ' + d.a)); else col.append(make('span', 'vbar-a muted', ''));
      if (d.count) {
        clickable(col, d.week + ' 跟进 ' + d.count + ' 位', () => pick({day:d.offset}, d.week + ' ' + d.date + ' 的跟进'));
        tooltip(col, [d.week + ' ' + d.iso, '跟进 ' + d.count + ' 位' + (d.a ? '，A 类 ' + d.a : ''), d.overdue ? '含逾期 ' + d.overdue : '', '点击筛选'].filter(Boolean));
      }
      cols.append(col);
    }
    body.append(cols);
    return card;
  }
  function sourceChart(data, pick) {
    const total = data.total;
    const {card, body} = chartCard('询盘来源', '能识别的只有 Facebook / Instagram 广告', {head:['来源', '客户', '占比'],
      rows:[['Facebook 广告', data.sources.fb, pct(data.sources.fb, total)], ['未识别', data.sources.other, pct(data.sources.other, total)]]});
    const bar = make('div', 'seg-bar');
    for (const [key, label, cls] of [['fb', 'Facebook 广告', 'fill-src'], ['other', '未识别', 'fill-C']]) {
      const n = data.sources[key];
      if (!n) continue;
      const part = make('div', 'seg-part ' + cls);
      part.style.flexGrow = String(n);
      if (n / Math.max(total, 1) >= 0.08) part.append(make('span', 'seg-label', n));
      clickable(part, label + ' ' + n + ' 位', () => pick({src:key}, label));
      tooltip(part, [label, n + ' 位 · ' + pct(n, total), '点击筛选']);
      bar.append(part);
    }
    const legend = make('div', 'legend');
    for (const [key, label, cls] of [['fb', 'Facebook 广告', 'fill-src'], ['other', '未识别', 'fill-C']]) {
      const item = make('button', 'legend-item');
      item.type = 'button';
      item.append(make('i', 'swatch ' + cls), make('span', '', label), make('strong', '', data.sources[key]));
      item.addEventListener('click', () => { hideTip(); pick({src:key}, label); });
      legend.append(item);
    }
    body.append(bar, legend, make('p', 'muted small', '其他来源（转介绍、展会、老客户）WhatsApp 不会标记，暂时分不出来。'));
    return card;
  }

  function renderStats(box, {rows, now, pick}) {
    hideTip();
    if (!rows.length) {
      const empty = make('div', 'empty');
      empty.append(icon('chart', 28), make('strong', '', '没有可以统计的客户'), make('p', '', '换个筛选条件看看。'));
      box.replaceChildren(empty);
      return;
    }
    const data = M.breakdown(rows);
    box.replaceChildren(gradeChart(data, pick), sourceChart(data, pick), planChart(rows, now, pick),
      countryChart(data, pick), stageChart(data, pick));
  }

  CRM.renderCalendar = renderCalendar;
  CRM.charts = {tooltip, richTip, hideTip, clickable, chartCard};
  CRM.renderStats = renderStats;
})();
