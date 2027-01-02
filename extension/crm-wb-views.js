// 销售工作台的新页面：首页、今日待办里的约定列表、报价与利润、沉睡激活，以及客户详情里的约定 / 意向 / 报价。
// 只排版和收集你的操作；计算在 crm-wb-model.js，保存走本机服务 /crm/wb。不调用 AI，不发消息。
// 内部核算（成本、底价、毛利、内部备注）只在这个独立工作台里出现，不进 WhatsApp 页面、不进复制给客户的文字。
(() => {
  const CRM = globalThis.CRM;
  const M = CRM.model, U = CRM.ui, W = CRM.wb;
  const {make, button, icon} = U;
  const HOUR = W.HOUR, DAY = W.DAY;

  // 各页面自己的小状态（不存盘）
  const vs = {open:new Set(), forms:new Map(), quoteFilter:'all', quoteQ:'', profit:new Set(), custom:new Map(),
    costs:null, costsLoading:false, costsError:'', excludedOpen:false, homeAll:false, newQuote:false, reschedule:new Set()};

  // —— 小工具 ——
  const who = (row, now, size = 'sm') => {
    const box = make('div', 'wb-who');
    if (!row) { box.append(make('span', 'muted', '（客户不在列表里）')); return box; }
    box.append(U.avatar(row, size, {flag:true}));
    const text = make('div', 'wb-who-text');
    const name = make('strong', 'ellipsis', M.identity(row).title);
    const sub = make('span', 'muted small');
    if (row.country) sub.append(make('span', '', row.country));
    const local = U.localTag(row, now);
    if (local) sub.append(local);
    text.append(name, sub);
    box.append(text);
    return box;
  };
  const chip = (text, cls = '') => make('span', 'wb-chip ' + cls, text);
  const num = v => v === null || v === undefined ? '—' : String(v);
  // 表单输入：没保存的内容存在 vs.forms，重画、报错、版本冲突后都还在
  function input(key, type = 'text', value = '', attrs = {}) {
    const el = make(type === 'textarea' ? 'textarea' : type === 'select' ? 'select' : 'input', 'input');
    if (type !== 'textarea' && type !== 'select') el.type = type;
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'options') for (const [ov, ot] of v) { const o = make('option', '', ot); o.value = ov; el.append(o); }
      else el.setAttribute(k, v);
    }
    el.value = vs.forms.has(key) ? vs.forms.get(key) : value ?? '';
    if (type === 'select' && el.value === '' && value) el.value = value;
    el.addEventListener('input', () => vs.forms.set(key, el.value));
    el.addEventListener('change', () => vs.forms.set(key, el.value));
    return el;
  }
  const forget = prefix => { for (const k of [...vs.forms.keys()]) if (k.startsWith(prefix)) vs.forms.delete(k); };
  const labeled = (label, el, cls = '') => { const l = make('label', 'wb-field ' + cls); l.append(make('span', '', label), el); return l; };
  function section(title, extra, cls = '') {
    const box = make('section', 'panel wb-panel ' + cls);
    const head = make('div', 'panel-head');
    head.append(make('h2', '', title));
    if (extra) head.append(extra);
    box.append(head);
    return box;
  }
  function note(text, cls = 'muted small') { return make('p', cls, text); }

  // ———————————————— 一件约定（首页、今日待办、详情共用） ————————————————
  function taskRow(t, row, ctx, opts = {}) {
    const now = ctx.now;
    const when = W.timing(t, now);
    const node = make('div', 'wb-task is-' + when + ' owner-' + t.owner);
    const main = make('div', 'wb-task-main');
    const head = make('div', 'wb-task-head');
    head.append(chip(t.kind === 'contact' ? '联系约定' : t.owner === 'me' ? '我答应' : '客户答应',
      t.kind === 'contact' ? 'is-hold' : t.owner === 'me' ? 'is-me' : 'is-them'));
    head.append(make('strong', 'wb-task-text', t.action));
    if (t.condition) head.append(chip('前提：' + t.condition, 'is-cond'));
    main.append(head);
    const sub = make('div', 'wb-task-sub muted small');
    if (opts.showWho && row) sub.append(button(M.identity(row).title, () => ctx.select(row.id), 'link wb-name'), make('span', '', '·'));
    sub.append(make('span', 'wb-due' + (when === 'overdue' ? ' is-late' : when === 'soon' ? ' is-soon' : ''), W.dueText(t, now)));
    if (t.state === 'confirm' && t.why) sub.append(make('span', 'wb-why', '· ' + t.why));
    if (t.state === 'history') sub.append(make('span', 'wb-why', '· 历史待核实（很久以前的约定）'));
    if (opts.night) sub.append(make('span', 'wb-night', '· 客户那边是夜里，可先准备资料'));
    if (t.remindNow && when !== 'overdue') sub.append(make('span', 'wb-why', '· 到提醒时间了'));
    main.append(sub);
    if (t.maybe) {
      const hint = make('div', 'wb-hint');
      hint.append(icon('sparkles', 12), make('span', '', (t.owner === 'customer' ? '客户说' : '你发了') + '「' +
        t.maybe.text.slice(0, 50) + '」，可能已完成' + (t.owner === 'customer' ? '（付款先核实到账）' : '') + '。'));
      hint.append(button('确认完成', () => ctx.post({kind:'task', chat:t.chat, op:'done', id:t.id, rev:t.rev}, '已完成'), 'link'));
      main.append(hint);
    }
    if (t.newer?.length) main.append(note('你改过这条，之后客户又说：「' + t.newer[t.newer.length - 1].text.slice(0, 60) + '」', 'wb-warn'));
    const open = vs.open.has(t.id);
    if (open) {
      const more = make('div', 'wb-task-more');
      if (t.quote) more.append(make('q', 'wb-quote', t.quote));
      more.append(note((t.source === 'ai' ? 'AI 从聊天里识别' + (t.confirmed ? '，你确认过' : '，未确认') : '你手记的') +
        (t.msg?.t ? ' · 原消息 ' + M.stamp(t.msg.t, now) : '') + (t.tz ? ' · 客户时区 ' + t.tz + (t.tzGuess ? '（按号码推算）' : '') : '')));
      for (const h of (t.history || []).filter(h => ['reschedule', 'snooze', 'again'].includes(h.op)).slice(-4)) {
        more.append(note(h.op === 'reschedule' ? '改期：' + (h.from || '未定') + ' → ' + (h.to || '未定') + (h.by === 'ai' ? '（客户改的）' : '') :
          h.op === 'snooze' ? '稍后提醒到 ' + M.stamp(h.to, now) : '客户又提了一次：' + (h.quote || '').slice(0, 60)));
      }
      main.append(more);
    }
    node.append(main);
    const tools = make('div', 'wb-task-tools');
    const post = (body, done) => ctx.post({kind:'task', chat:t.chat, id:t.id, rev:t.rev, ...body}, done);
    if (t.state === 'open' || t.state === 'nodate') {
      tools.append(button('完成', async () => {
        const res = await post({op:'done'});
        if (res) ctx.toast('已完成：' + t.action, 'ok', {label:'撤销', run:() => ctx.post({kind:'task', chat:t.chat, op:'undo', id:t.id, rev:res.item.rev}, '已撤销')});
      }, 'btn btn-sm btn-primary', {icon:'check'}));
    }
    if (t.state === 'confirm' || t.state === 'history') {
      if (t.due) tools.append(button('确认', () => post({op:'confirm'}, '已确认'), 'btn btn-sm'));
    }
    const resKey = 're:' + t.id;
    tools.append(button(t.state === 'nodate' ? '补日期' : '改期', () => {
      vs.reschedule.has(t.id) ? vs.reschedule.delete(t.id) : vs.reschedule.add(t.id);
      ctx.rerender();
    }, 'btn btn-sm btn-ghost'));
    if (t.state === 'open' && t.due) tools.append(button('稍后', () => post({op:'snooze', minutes:60}, '1 小时后再提醒（约定日期不变）'), 'btn btn-sm btn-ghost',
      {title:'只推迟提醒，不改约定日期'}));
    tools.append(button(open ? '收起' : '看原话', () => { open ? vs.open.delete(t.id) : vs.open.add(t.id); ctx.rerender(); }, 'btn btn-sm btn-ghost'));
    // 取消：约定确实有过，但不用做了；忽略：AI 认错了，同一条消息不会再加回来。都不会通知客户
    tools.append(button('取消', () => post({op:'cancel'}, '已取消'), 'btn btn-sm btn-ghost', {title:'取消这件约定（不会通知客户）'}));
    if (t.source === 'ai' && !t.confirmed) {
      tools.append(button('忽略', () => post({op:'ignore'}, '已忽略，同一条消息不会再加回来'), 'btn btn-sm btn-ghost', {title:'AI 认错了'}));
    }
    node.append(tools);
    if (vs.reschedule.has(t.id)) {
      const re = make('div', 'wb-inline');
      const day = input(resKey + ':day', 'date', t.day || '');
      const time = input(resKey + ':time', 'time', t.time || '');
      re.append(make('span', 'muted small', t.owner === 'customer' ? '按客户当地时间' : '按本机时间'), day, time,
        button('保存', async () => {
          if (!day.value) return ctx.toast('请先选日期。', 'error');
          const res = await post({op:t.state === 'nodate' ? 'setdate' : 'reschedule', day:day.value, time:time.value}, '已改期，旧日期不再提醒');
          if (res) { vs.reschedule.delete(t.id); forget(resKey); ctx.rerender(); }
        }, 'btn btn-sm btn-primary'));
      node.append(re);
    }
    return node;
  }

  // ———————————————— 首页 ————————————————
  const FIRST_TEXT = {
    mine:(it, now) => '我答应：' + it.task.action + ' · ' + W.dueText(it.task, now),
    reply:(it, now) => '等我回复 · 已等 ' + M.duration(now - it.at),
    theirs:(it, now) => '客户答应：' + it.task.action + ' · ' + W.dueText(it.task, now) + '，看看兑现了没有',
    follow:(it, now, row) => (M.statusInfo(row, now, {}).kind === 'overdue' ? '跟进已逾期 ' : '今天该跟进 ') + '· ' + (row.reason === 'hold' ? '客户约的联系日到了' :
      row.reason === 'date' ? '你预约的日期' : '按等级节奏'),
  };
  // 周一开会前还没弄好的周报：没定稿、没送到、有冲突（1.28.0）
  function weeklyAlert(w, ctx) {
    const box = CRM.kit.line('alert', '上周的销售周报（' + w.label + '）还要处理：' + w.text.join('；'), 'is-warn');
    box.append(button('去处理', () => { CRM.reports.open(w.week); ctx.go('reports'); }, 'btn btn-sm'));
    return box;
  }
  function renderHome(root, ctx) {
    const {rows, wb, now} = ctx;
    const frag = [];
    const head = make('div', 'view-bar wb-home-head');
    const title = make('div', 'view-title');
    const d = new Date(now);
    const clockText = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    const pending = rows.filter(r => ['queued', 'busy'].includes(r.scoring)).length;
    const facts = ['本机时间 ' + clockText, ctx.synced ? (now - ctx.synced < W.MINUTE ? '刚刚同步' : W.ago(now - ctx.synced) + '前同步') : '还没同步过',
      pending ? pending + ' 位客户的新消息待分析' : '', '按整个账号算，不受列表筛选影响'].filter(Boolean);
    title.append(make('h2', '', '今天 · ' + (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日 ' + M.WEEK[d.getDay()]),
      make('span', 'muted', facts.join(' · ')));
    head.append(title);
    if (ctx.syncNow) head.append(button('立即同步', () => ctx.syncNow(), 'btn btn-sm', {icon:'refresh', title:'马上从 WhatsApp 网页版读一遍聊天列表（不发消息、不标已读）'}));
    frag.push(head);
    if (wb?.weekly && CRM.reports) frag.push(weeklyAlert(wb.weekly, ctx));
    if (!wb) frag.push(note(ctx.wbError ? '工作台数据没读到（' + ctx.wbError + '），承诺和复盘暂时显示「—」。' : '正在读取工作台数据…', 'wb-warn'));

    // 四个数
    const m = W.homeMetrics(rows, wb, now);
    const tiles = make('section', 'metrics wb-metrics');
    const tile = (key, label, iconName, unit, data, tone) => {
      const b = make('button', 'metric' + (data.value ? '' : ' is-zero') + (tone ? ' tone-' + tone : ''));
      b.type = 'button';
      b.title = '查看名单（临时筛选，随时一键退出）';
      const h = make('span', 'metric-head');
      h.append(icon(iconName, 16), make('span', 'metric-label', label));
      const v = make('span', 'metric-value');
      v.append(make('strong', '', num(data.value)), make('span', 'unit', data.value === null ? '' : unit));
      b.append(h, v, make('span', 'metric-aux', data.aux));
      b.addEventListener('click', () => ctx.drill(key));
      return b;
    };
    tiles.append(tile('reply', '等我回复', 'inbox', '位', m.reply, 'reply'), tile('due', '今天及逾期跟进', 'calendar', '位', m.due, 'due'),
      tile('mine', '我答应的', 'checkCircle', '件', m.mine, ''), tile('theirs', '等客户兑现', 'hourglass', '件', m.theirs, ''));
    frag.push(tiles);

    const grid = make('div', 'wb-home-grid');
    const left = make('div', 'wb-col'), right = make('div', 'wb-col wb-col-side');

    // 今天先处理
    const first = W.firstList(rows, wb, now, vs.homeAll ? 30 : 5);
    const firstBox = section('今天先处理', make('span', 'muted', first.total ? '共 ' + first.total + ' 位' : ''), 'wb-first');
    if (!first.list.length) firstBox.append(note(wb || !ctx.wbError ? '今天的紧急事项已处理完。' : '—', 'wb-empty'));
    first.list.forEach((e, i) => {
      const r = make('div', 'wb-first-row group-' + e.top.group);
      r.append(make('span', 'wb-rank', String(i + 1)), who(e.row, now));
      const what = make('div', 'wb-first-what');
      what.append(make('span', 'wb-first-text', FIRST_TEXT[e.top.kind](e.top, now, e.row)));
      if (e.more) {
        const more = make('span', 'wb-more', '另有 ' + e.more + ' 件');
        more.title = e.items.slice(1).map(it => FIRST_TEXT[it.kind](it, now, e.row)).join('\n');
        what.append(more);
      }
      const intent = e.row.wb?.intent;
      if (intent?.score !== null && intent?.score !== undefined && intent.status !== 'won') what.append(chip('意向 ' + intent.score, 'is-intent'));
      r.append(what, button('打开聊天', () => ctx.openChat(e.row), 'btn btn-sm btn-chat', {icon:'chat'}));
      r.addEventListener('click', () => ctx.select(e.row.id));
      firstBox.append(r);
    });
    const firstMore = make('div', 'wb-inline');
    if (first.total > 5) firstMore.append(button(vs.homeAll ? '只看前 5 位' : '还有 ' + (first.total - 5) + ' 位紧急客户，展开', () => { vs.homeAll = !vs.homeAll; ctx.rerender(); },
      'btn btn-ghost btn-sm more'));
    firstMore.append(button('查看全部待办', () => ctx.go('today'), 'link'));
    firstBox.append(firstMore);
    left.append(firstBox);

    // 今天的约定
    const tasks = W.todayTasks(wb, rows, now);
    const taskBox = section('今天的约定', make('span', 'muted', wb ? tasks.length + ' 件（含逾期）' : '—'), 'wb-today-tasks');
    if (wb && !tasks.length) taskBox.append(note('今天没有到期的约定。', 'wb-empty'));
    for (const x of tasks) taskBox.append(taskRow(x.task, x.row, ctx, {showWho:true, night:x.night && x.task.owner === 'me'}));
    if (wb) {
      const links = make('div', 'wb-inline');
      const confirmN = W.taskFilter(wb, 'confirm', now).length;
      links.append(button('查看全部约定', () => ctx.drill('mine'), 'link'));
      if (confirmN) links.append(button('待确认 ' + confirmN, () => ctx.drill('confirm'), 'link'));
      taskBox.append(links);
    }
    left.append(taskBox);

    // 近期日历（crm-calendar-views.js）
    if (CRM.calViews) right.append(CRM.calViews.homePanel(ctx));

    // 值得留意
    const notes = W.notices(wb, rows, now);
    const noteBox = section('值得留意', null, 'wb-notes');
    if (!notes.length) noteBox.append(note(wb ? '没有需要特别留意的。' : '—', 'wb-empty'));
    const byId = new Map(rows.map(r => [r.id, r]));
    for (const n of notes) {
      const item = make('div', 'wb-note tone-' + n.tone);
      const text = make('div', 'wb-note-text');
      const row = n.chat ? byId.get(n.chat) : null;
      if (row) text.append(button(M.identity(row).title, () => ctx.select(row.id), 'link wb-name'));
      text.append(make('span', '', n.text));
      item.append(icon({intent:'arrowUpRight', expire:'clock', review:'check', maybe:'sparkles', confirm:'alert', history:'history',
        revive:'refresh'}[n.kind] || 'flag', 14), text);
      if (n.filter) item.append(button('去看看', () => ctx.drill('confirm'), 'link'));
      if (n.kind === 'revive') item.append(button('去看看', () => ctx.go('revive'), 'link'));
      if (n.kind === 'review' || n.kind === 'expire') item.append(button('去看看', () => ctx.go('quotes'), 'link'));
      item.append(button('', () => ctx.post({kind:'dismiss', key:n.key}, ''), 'icon-btn', {icon:'x', title:'收起（30 天内不再出现）', aria:'收起'}));
      noteBox.append(item);
    }
    right.append(noteBox);

    // 今日复盘
    const rv = W.review(wb);
    const reviewBox = section('今日复盘', null, 'wb-review');
    const stats = make('div', 'wb-stats');
    const stat = (label, value, hint) => {
      const s = make('div', 'wb-stat');
      s.append(make('strong', '', num(value)), make('span', '', label));
      if (hint) s.title = hint;
      return s;
    };
    stats.append(stat('已回复客户', rv.replied, '今天人工回复过的客户，同一位只算一次；自动接待不算'),
      stat('完成承诺', rv.done, '今天点了完成的约定；撤销的不算'),
      stat('新发报价', rv.quotes, '今天第一次发出的报价版本；同一版重发不重复算'),
      stat('主动回访', rv.revive, '沉睡激活里今天实际发出消息的客户，单独计数'));
    reviewBox.append(stats);
    if (wb) {
      // 明日安排和还没做完的：逾期的保留原日期，不悄悄顺延
      const tomorrow = W.isoDay(W.startOfDay(now) + DAY + HOUR);
      const byChat = new Map(rows.map(r => [r.id, r]));
      const next = (wb.tasks || []).filter(t => t.state === 'open' && !t.ignored && t.kind !== 'contact' && W.isoDay(t.due || 0) === tomorrow);
      const late = (wb.tasks || []).filter(t => t.state === 'open' && !t.ignored && t.kind !== 'contact' && t.owner === 'me' && t.due && t.due < now);
      const line = (label, list) => {
        const p = make('p', 'muted small', label + ' ' + list.length + ' 件');
        if (list.length) p.append(make('span', '', '：' + list.slice(0, 4).map(t => (byChat.get(t.chat) ? M.identity(byChat.get(t.chat)).title : '') + ' ' +
          (t.owner === 'me' ? '我' : '客户') + '·' + t.action).join('；') + (list.length > 4 ? ' …' : '')));
        return p;
      };
      reviewBox.append(line('明天的约定', next), line('我逾期没做的', late));
      const links = make('div', 'wb-inline');
      links.append(button('查看未完成', () => ctx.drill('mine'), 'link'));
      reviewBox.append(links);
    }
    reviewBox.append(note('只按本机记录算，不调用 AI。看完整的激活效果去「沉睡激活」。'));
    right.append(reviewBox);

    grid.append(left, right);
    frag.push(grid);
    root.replaceChildren(...frag);
  }

  // ———————————————— 今日待办：约定列表（我的承诺 / 客户承诺 / 待确认） ————————————————
  const MODE_TEXT = {me:['我的承诺', '我答应客户的事，按到期时间排'], customer:['客户承诺', '客户答应的事，到点看看兑现了没有'],
    confirm:['待确认', '时间说法不清、没说日期或很久以前的约定，确认后才会按时提醒']};
  function renderTaskList(root, ctx, mode, lead = null) {
    const {wb, rows, now} = ctx;
    const byId = new Map(rows.map(r => [r.id, r]));
    const list = W.taskFilter(wb, mode, now);
    const box = make('section', 'wb-tasklist');
    if (lead) box.append(lead);
    const bar = make('div', 'view-bar');
    const title = make('div', 'view-title');
    title.append(make('h2', '', MODE_TEXT[mode][0]), make('span', 'muted', MODE_TEXT[mode][1]));
    bar.append(title, button('记一件约定', () => { vs.newTask = !vs.newTask; ctx.rerender(); }, 'btn btn-sm', {icon:'plus'}));
    box.append(bar);
    if (vs.newTask) box.append(newTaskForm(ctx, null, mode === 'customer' ? 'customer' : 'me'));
    if (!wb) box.append(note('工作台数据没读到，稍后重试。', 'wb-warn'));
    else if (!list.length) box.append(note('没有' + MODE_TEXT[mode][0] + '。', 'wb-empty'));
    const groups = new Map();
    for (const t of list) {
      const g = {overdue:'已逾期', soon:'2 小时内', today:'今天', later:'以后', nodate:'待补日期', confirm:'待确认'}[W.timing(t, now)];
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(t);
    }
    for (const [g, ts] of groups) {
      const sec = make('div', 'wb-task-group');
      sec.append(make('h3', 'wb-group-title', g + ' · ' + ts.length));
      for (const t of ts) {
        const row = byId.get(t.chat);
        const local = row ? M.localInfo(row.zones, now) : null;
        sec.append(taskRow(t, row, ctx, {showWho:true, night:!!local?.night && t.owner === 'me'}));
      }
      box.append(sec);
    }
    root.replaceChildren(box);
  }
  function newTaskForm(ctx, row, owner = 'me') {
    const key = 'nt:' + (row?.id || '*') + ':';
    const box = make('div', 'wb-form');
    let pick = null;
    if (!row) {
      const opts = [['', '选客户…'], ...[...ctx.rows].sort((a, b) => b.last - a.last).slice(0, 300).map(r => [r.id, M.identity(r).title])];
      pick = input(key + 'chat', 'select', '', {options:opts});
      box.append(labeled('客户', pick));
    }
    const ownerSel = input(key + 'owner', 'select', owner, {options:[['me', '我答应的'], ['customer', '客户答应的'],
      ['contact', '联系约定（客户说某天以后再联系）']]});
    const what = input(key + 'what', 'text', '', {placeholder:'例如：发发动机视频'});
    const day = input(key + 'day', 'date');
    const time = input(key + 'time', 'time');
    const cond = input(key + 'cond', 'text', '', {placeholder:'可不填，例如：贷款获批'});
    box.append(labeled('谁', ownerSel), labeled('做什么', what), labeled('日期', day), labeled('时刻', time), labeled('前提', cond),
      note('客户答应的日期按客户当地时间理解。没日期也能存，会放进「待补日期」。'));
    box.append(button('保存', async () => {
      const chat = row?.id || pick?.value;
      if (!chat) return ctx.toast('请选客户。', 'error');
      if (!what.value.trim()) return ctx.toast('请写做什么。', 'error');
      const res = await ctx.post({kind:'task', chat, op:'add', owner:ownerSel.value === 'me' ? 'me' : 'customer',
        taskKind:ownerSel.value === 'contact' ? 'contact' : 'promise', action:what.value.trim(), day:day.value, time:time.value,
        condition:cond.value.trim()}, '已记下');
      if (res) { forget(key); vs.newTask = false; vs.newTaskFor = null; ctx.rerender(); }
    }, 'btn btn-sm btn-primary'));
    return box;
  }

  // ———————————————— 详情面板里的三块：约定、意向、报价 ————————————————
  function intentBlock(row, ctx) {
    const it = ctx.wb?.intents?.[row.id];
    const light = row.wb?.intent;
    const box = make('section', 'd-sec wb-d-intent');
    const head = make('div', 'd-sec-head');
    head.append(make('h3', '', '采购意向'));
    box.append(head);
    if (!it && !light) {
      box.append(note(row.mem?.updated || row.ai ? '暂无有效采购信号' : '资料不足 / 待更新'));
      return box;
    }
    const v = it || light;
    const line = make('div', 'wb-intent-line');
    const status = {won:'已成交（不参与在谈排名）', none:'暂无有效采购信号', unknown:'资料不足 / 待更新', paused:'暂缓', closed:'客户已取消采购'}[v.status];
    if (v.lock) line.append(make('strong', 'wb-score', String(v.lock.score)), chip('手动锁定', 'is-lock'), make('span', 'muted small', v.lock.reason));
    else if (v.score !== null && v.score !== undefined) line.append(make('strong', 'wb-score', String(v.score)), make('span', 'muted', '/ 100'));
    else line.append(make('span', 'muted', status || '资料不足 / 待更新'));
    if (v.change && !v.lock) {
      const ch = v.change;
      line.append(ch.first ? chip('首次评估', '') : chip((ch.delta > 0 ? '↑' : '↓') + Math.abs(ch.delta) + ' · ' + ch.reason, ch.delta > 0 ? 'is-up' : 'is-down'));
    }
    if (v.review) line.append(chip('待复核：锁定后客户有新说法', 'is-warn'));
    box.append(line);
    box.append(note('分数只比较谁更想买，不是成交概率；A/B/C 等级不受影响。加星、你发的消息、推荐车型都不加分。'));
    if (!it) return box;
    const deals = (it.deals || []).filter(d => d.base || d.last || d.state !== 'open');
    for (const d of deals) {
      const dk = 'deal:' + row.id + ':' + d.deal;
      const open = vs.open.has(dk);
      const dbox = make('div', 'wb-deal' + (d.deal === it.deal ? ' is-main' : ''));
      const dh = make('div', 'wb-deal-head');
      dh.append(make('strong', '', d.label || (d.deal === 'main' ? '采购需求' : d.deal)), make('span', 'wb-score-sm', String(d.score)));
      if (d.state !== 'open') dh.append(chip({paused:'暂缓', closed:'已取消'}[d.state] || d.state, 'is-warn'));
      dh.append(button(open ? '收起依据' : '看依据', () => { open ? vs.open.delete(dk) : vs.open.add(dk); ctx.rerender(); }, 'link'));
      dbox.append(dh);
      if (open) {
        const parts = make('div', 'wb-parts');
        for (const [k, label, max] of [['need', '需求明确度', 25], ['price', '报价互动', 20], ['deal', '交易推进', 30], ['time', '采购时间', 15],
          ['recent', '近期有效互动', 10]]) {
          const p = make('div', 'wb-part');
          const bar = make('i', 'wb-part-bar');
          bar.style.setProperty('--w', Math.round(100 * (d.parts?.[k] || 0) / max) + '%');
          p.append(make('span', '', label), bar, make('b', '', (d.parts?.[k] || 0) + '/' + max));
          parts.append(p);
        }
        dbox.append(parts);
        for (const e of d.evidence || []) {
          const ev = make('div', 'wb-ev' + (e.ignored ? ' is-ignored' : ''));
          const top = make('div', 'wb-ev-top');
          top.append(make('b', '', ctx.wb.labels?.signal?.[e.kind] || e.kind), make('span', 'muted small', M.stamp(e.t, ctx.now)));
          top.append(button(e.ignored ? '恢复' : '忽略', () => ctx.post({kind:'intent', chat:row.id, op:e.ignored ? 'restore' : 'ignore', id:e.id, rev:it.rev},
            e.ignored ? '已恢复这条依据' : '已忽略这条依据，同一条消息不会再加回来'), 'link'));
          ev.append(top);
          if (e.quote) ev.append(make('q', 'wb-quote', e.quote));
          dbox.append(ev);
        }
        if (d.missing?.length) dbox.append(note('还缺：' + d.missing.join('、')));
      }
      box.append(dbox);
    }
    const tools = make('div', 'wb-inline');
    if (it.lock) {
      tools.append(button('解除锁定', () => ctx.post({kind:'intent', chat:row.id, op:'unlock', rev:it.rev}, '已解除锁定，按依据重新计算'), 'btn btn-sm btn-ghost'));
      if (it.review) tools.append(button('已复核', () => ctx.post({kind:'intent', chat:row.id, op:'reviewed', rev:it.rev}, '已复核'), 'btn btn-sm btn-ghost'));
    } else {
      const key = 'lock:' + row.id + ':';
      const score = input(key + 'score', 'number', '', {min:'0', max:'100', placeholder:'分数'});
      const reason = input(key + 'reason', 'text', '', {placeholder:'为什么（例如：电话里确认了预算）'});
      tools.append(score, reason, button('锁定分数', async () => {
        const n = Number(score.value);
        if (!(n >= 0 && n <= 100) || score.value === '') return ctx.toast('分数填 0–100。', 'error');
        if (!reason.value.trim()) return ctx.toast('请写一句锁定的原因。', 'error');
        const res = await ctx.post({kind:'intent', chat:row.id, op:'lock', score:Math.round(n), reason:reason.value.trim(), rev:it.rev}, '已锁定');
        if (res) forget(key);
      }, 'btn btn-sm btn-ghost', {icon:'lock'}));
    }
    box.append(tools);
    return box;
  }
  function tasksBlock(row, ctx) {
    const box = make('section', 'd-sec wb-d-tasks');
    const head = make('div', 'd-sec-head');
    head.append(make('h3', '', '双方约定'), button('记一件', () => { vs.newTaskFor = vs.newTaskFor === row.id ? null : row.id; ctx.rerender(); }, 'link'));
    box.append(head);
    if (vs.newTaskFor === row.id) box.append(newTaskForm(ctx, row));
    if (!ctx.wb) { box.append(note('—')); return box; }
    const list = (ctx.wb.tasks || []).filter(t => t.chat === row.id && W.isLive(t))
      .sort((a, b) => (a.due || 9e15) - (b.due || 9e15));
    if (!list.length) box.append(note('没有未完成的约定。'));
    for (const t of list) box.append(taskRow(t, row, ctx, {}));
    const done = (ctx.wb.tasks || []).filter(t => t.chat === row.id && t.state === 'done').slice(-3);
    if (done.length) {
      const old = make('details', 'wb-old');
      old.append(make('summary', '', '最近完成 ' + done.length + ' 件'));
      for (const t of done) {
        const r = make('div', 'wb-done');
        r.append(make('span', '', '✓ ' + t.action + ' · ' + M.stamp(t.doneAt, ctx.now)),
          button('撤销', () => ctx.post({kind:'task', chat:row.id, op:'undo', id:t.id, rev:t.rev}, '已撤销'), 'link'));
        old.append(r);
      }
      box.append(old);
    }
    return box;
  }
  function quotesBlock(row, ctx) {
    const box = make('section', 'd-sec wb-d-quotes');
    const head = make('div', 'd-sec-head');
    head.append(make('h3', '', '报价'), button('去报价与利润', () => ctx.go('quotes', row.id), 'link'));
    box.append(head);
    if (!ctx.wb) { box.append(note('—')); return box; }
    const qs = (ctx.wb.quotes || []).filter(q => q.chat === row.id).sort((a, b) => (b.sentAt || b.created) - (a.sentAt || a.created));
    if (!qs.length) box.append(note('还没有正式报价记录。早先 AI 记忆里的报价不算正式报价。'));
    for (const q of qs.slice(0, 4)) {
      const r = make('div', 'wb-qline');
      r.append(chip(ctx.wb.labels?.quote?.[q.state] || q.state, 'q-' + q.state), make('span', 'ellipsis', (q.dealLabel ? q.dealLabel + ' · ' : '') +
        (q.option ? '方案 ' + q.option + ' · ' : '') + q.label));
      box.append(r);
    }
    const talks = (ctx.wb.talks || []).filter(x => x.chat === row.id && x.state !== 'ignored').slice(-2);
    for (const x of talks) box.append(note((ctx.wb.labels?.talk?.[x.kind] || x.kind) + '：' + (x.currency || '') + ' ' + W.fmt(W.dec(x.amount)) +
      (x.per === 'unit' ? '/台' : x.per === 'total' ? '（整单）' : '')));
    return box;
  }
  function detailSections(row, ctx) {
    // 1.28.0：地推客户的背调放最上面，商机放在报价前面。本机服务有这两块时才读
    const more = !!ctx.wb?.field;
    return [more && CRM.field?.section(row, ctx), tasksBlock(row, ctx), intentBlock(row, ctx), more && CRM.deals?.section(row, ctx), quotesBlock(row, ctx)].filter(Boolean);
  }

  // ———————————————— 报价与利润 ————————————————
  function quoteForm(ctx, key, q, onSave) {
    const box = make('div', 'wb-form wb-quote-form');
    const f = (name, type, value, attrs) => input(key + name, type, value, attrs);
    const vehicle = f('vehicle', 'text', q?.vehicle || '', {placeholder:'例如：HOWO 8×4 自卸车'});
    const config = f('config', 'text', q?.config || '', {placeholder:'配置（可不填）'});
    const qty = f('qty', 'number', q?.qty || '', {min:'0'});
    const cur = f('cur', 'select', q?.currency || 'USD', {options:[['USD', 'USD'], ['EUR', 'EUR'], ['CNY', 'CNY'], ['', '币种不清']]});
    const unit = f('unit', 'text', q?.lines?.[0]?.unit || '', {placeholder:'每台单价'});
    const total = f('total', 'text', q?.total || '', {placeholder:'或整单总价'});
    const terms = f('terms', 'select', q?.terms || '', {options:[['', '条款'], ...['EXW', 'FOB', 'FCA', 'CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DDP'].map(x => [x, x])]});
    const port = f('port', 'text', q?.port || '', {placeholder:'港口'});
    const payment = f('payment', 'text', q?.payment || '', {placeholder:'付款方式（可不填）'});
    const lead = f('lead', 'text', q?.lead || '', {placeholder:'交期（可不填）'});
    const valid = f('valid', 'date', q?.valid || '');
    box.append(labeled('车型', vehicle), labeled('配置', config), labeled('数量', qty), labeled('币种', cur), labeled('单价', unit), labeled('整单价', total),
      labeled('条款', terms), labeled('港口', port), labeled('付款', payment), labeled('交期', lead), labeled('有效期至', valid));
    if (q?.check?.length) box.append(note('AI 识别时没看清：' + q.check.join('、') + '。补全后再保存。', 'wb-warn'));
    box.append(note('这里只填对客内容，会出现在「复制对客报价」里。成本和底价在下面的「内部核算」里填。'));
    const read = () => {
      const n = Number(qty.value) || 0;
      const u = unit.value.replace(/,/g, '').trim(), t = total.value.replace(/,/g, '').trim();
      return {vehicle:vehicle.value.trim(), config:config.value.trim(), qty:n, currency:cur.value, terms:terms.value, port:port.value.trim(),
        payment:payment.value.trim(), lead:lead.value.trim(), valid:valid.value, lines:u ? [{label:'Unit price', unit:u, qty:n}] : [], total:t};
    };
    box.append(button('保存', async () => {
      const data = read();
      if (!data.currency) return ctx.toast('请选币种。币种不清的报价不能存档。', 'error');
      if (!data.lines.length && !data.total) return ctx.toast('请填单价或整单价。', 'error');
      if ((data.lines[0] && W.dec(data.lines[0].unit) === null) || (data.total && W.dec(data.total) === null)) return ctx.toast('金额只填数字。', 'error');
      const ok = await onSave(data);
      if (ok) forget(key);
    }, 'btn btn-sm btn-primary'));
    return box;
  }
  function costsEditor(q, ctx, costs) {
    const key = 'cost:' + q.id + ':';
    const box = make('div', 'wb-costs');
    box.append(make('h4', '', '内部核算（只在工作台，不会发给客户）'));
    const lines = costs?.lines?.length ? costs.lines : [{label:'车辆及翻新', amount:'', currency:q.currency || 'USD', per:'unit', payer:'me', state:'todo'},
      {label:'海运费', amount:'', currency:q.currency || 'USD', per:'order', payer:'me', state:'todo'}];
    const n = Number(vs.forms.get(key + 'n')) || lines.length;
    const table = make('div', 'wb-cost-rows');
    for (let i = 0; i < n; i++) {
      const l = lines[i] || {label:'', amount:'', currency:q.currency || 'USD', per:'unit', payer:'me', state:'known'};
      const r = make('div', 'wb-cost-row');
      r.append(input(key + i + ':label', 'text', l.label, {placeholder:'项目'}),
        input(key + i + ':amount', 'text', l.amount, {placeholder:'金额'}),
        input(key + i + ':cur', 'select', l.currency, {options:[['USD', 'USD'], ['CNY', 'CNY'], ['EUR', 'EUR']]}),
        input(key + i + ':per', 'select', l.per, {options:[['unit', '每台'], ['order', '整单']]}),
        input(key + i + ':payer', 'select', l.payer, {options:[['me', '我方付'], ['customer', '客户付']]}),
        input(key + i + ':state', 'select', l.state, {options:[['known', '已知'], ['todo', '待补'], ['na', '不适用']]}));
      table.append(r);
    }
    box.append(table, button('加一行', () => { vs.forms.set(key + 'n', String(n + 1)); ctx.rerender(); }, 'link'));
    const fx = make('div', 'wb-inline');
    fx.append(make('span', 'muted small', '汇率 1'), input(key + 'fxbase', 'select', costs?.fx?.base || 'USD', {options:[['USD', 'USD'], ['EUR', 'EUR']]}),
      make('span', 'muted small', '='), input(key + 'fxrate', 'text', costs?.fx?.rate || '', {placeholder:'7.20', class:'input input-sm'}),
      input(key + 'fxquote', 'select', costs?.fx?.quote || 'CNY', {options:[['CNY', 'CNY'], ['USD', 'USD']]}),
      input(key + 'fxdate', 'date', costs?.fx?.date || ''), make('span', 'muted small', '（这一版锁定，不自动更新）'));
    const floor = make('div', 'wb-inline');
    floor.append(make('span', 'muted small', '底价'), input(key + 'floor', 'text', costs?.floor || '', {placeholder:'可不填'}),
      input(key + 'floorPer', 'select', costs?.floorPer || 'unit', {options:[['unit', '每台'], ['order', '整单']]}));
    const memo = input(key + 'note', 'textarea', costs?.note || '', {rows:'2', placeholder:'内部备注（只在工作台）'});
    box.append(fx, floor, memo);
    const read = () => {
      const out = [];
      for (let i = 0; i < n; i++) {
        const g = k => vs.forms.has(key + i + ':' + k) ? vs.forms.get(key + i + ':' + k) : (lines[i] || {})[{cur:'currency'}[k] || k] ?? '';
        const label = String(g('label')).trim();
        if (!label && !String(g('amount')).trim()) continue;
        out.push({label, amount:String(g('amount')).replace(/,/g, '').trim(), currency:g('cur') || q.currency, per:g('per') || 'unit',
          payer:g('payer') || 'me', state:g('state') || 'known'});
      }
      const v = k => vs.forms.has(key + k) ? vs.forms.get(key + k) : '';
      const rate = (v('fxrate') || costs?.fx?.rate || '').trim();
      return {lines:out, fx:rate ? {base:v('fxbase') || costs?.fx?.base || 'USD', quote:v('fxquote') || costs?.fx?.quote || 'CNY', rate,
        date:v('fxdate') || costs?.fx?.date || ''} : null,
      floor:(vs.forms.has(key + 'floor') ? v('floor') : costs?.floor || '').replace(/,/g, '').trim(),
      floorPer:v('floorPer') || costs?.floorPer || 'unit', note:vs.forms.has(key + 'note') ? v('note') : costs?.note || ''};
    };
    box.append(button('保存核算', async () => {
      const body = read();
      const res = await ctx.post({kind:'costs', chat:q.chat, op:'set', id:q.id, rev:costs?.rev, ...body}, '内部核算已保存');
      if (res) { forget(key); vs.costs = null; }
    }, 'btn btn-sm btn-primary'));
    return {box, read};
  }
  function profitPanel(q, ctx) {
    const costs = vs.costs?.[q.id] || null;
    const wrap = make('div', 'wb-profit');
    const editor = costsEditor(q, ctx, costs);
    const draft = editor.read();
    const counter = [...(ctx.wb.talks || [])].filter(x => x.chat === q.chat && x.kind === 'counter' && x.state !== 'ignored' &&
      (!x.deal || x.deal === q.deal)).pop() || null;
    const customKey = 'custom:' + q.id;
    const custom = vs.forms.get(customKey) || '';
    const result = make('div', 'wb-scenarios');
    for (const s of W.scenarios(q, draft, {counter, custom})) {
      const col = make('div', 'wb-scenario');
      col.append(make('h4', '', s.label));
      if (s.key === 'counter' && counter) col.append(note(counter.currency + ' ' + W.fmt(W.dec(counter.amount)) + (counter.per === 'total' ? '（整单）' : '/台')));
      if (!s.result) { col.append(note(s.note, 'wb-warn')); result.append(col); continue; }
      const r = s.result;
      const dl = make('dl', 'wb-dl');
      for (const [k, v] of [['收入', r.text.revenue], ['成本', r.text.cost], ['毛利', r.text.gross], ['毛利率', r.text.margin]]) {
        dl.append(make('dt', '', k), make('dd', k === '毛利' && r.gross !== null && r.gross < 0n ? 'is-loss' : '', v === '—' ? '—' : (k === '毛利率' ? v : r.currency + ' ' + v)));
      }
      col.append(dl);
      for (const w of r.warnings) col.append(note('⚠ ' + w, 'wb-warn'));
      if (r.missing.length) col.append(note('还缺：' + r.missing.join('、') + '（不当 0 算）', 'wb-warn'));
      result.append(col);
    }
    const cc = make('div', 'wb-scenario wb-custom');
    cc.append(make('h4', '', '自定义售价'), input(customKey, 'text', '', {placeholder:'每台 ' + (q.currency || '')}),
      button('试算', () => ctx.rerender(), 'btn btn-sm'));
    result.append(cc);
    wrap.append(result, note('按上面填的内容实时试算（未保存也算）。金额用十进制精确计算；缺的项目列出来，不当 0。'), editor.box);
    return wrap;
  }
  function quoteCard(q, ctx, row) {
    // 主方案按「方案」算：新版本标为已发后，主方案自然落到这个方案最新的那一版
    const mainOpt = (ctx.wb.quotes || []).find(x => x.chat === q.chat && x.deal === q.deal && x.primary)?.option;
    const isMain = mainOpt !== undefined && (q.option || 'A') === (mainOpt || 'A');
    const card = make('div', 'wb-qcard q-' + q.state + (isMain && q.state !== 'superseded' ? ' is-primary' : ''));
    const head = make('div', 'wb-qhead');
    head.append(chip(ctx.wb.labels?.quote?.[q.state] || q.state, 'q-' + q.state), make('strong', '', q.label));
    if (q.option) head.append(chip('方案 ' + q.option, ''));
    if (isMain && q.state !== 'superseded') head.append(chip('主方案', 'is-main'));
    if (q.recheck) head.append(chip('从过期报价复制，需重新核价', 'is-warn'));
    card.append(head);
    const meta = [q.vehicle, q.config, q.qty ? q.qty + ' 台' : '', q.port, q.valid ? '有效期至 ' + q.valid : '', q.sentAt ? '发出 ' + M.stamp(q.sentAt, ctx.now) : '']
      .filter(Boolean).join(' · ');
    if (meta) card.append(note(meta));
    if (q.state === 'review') {
      card.append(make('q', 'wb-quote', q.sourceQuote || q.raw || ''));
      if (q.check?.length) card.append(note('没看清：' + q.check.join('、'), 'wb-warn'));
    }
    const tools = make('div', 'wb-qtools');
    const post = (body, done) => ctx.post({kind:'quote', chat:q.chat, id:q.id, rev:q.rev, ...body}, done);
    const ek = 'qedit:' + q.id;
    if (q.state === 'review' || q.state === 'draft') {
      tools.append(button(q.state === 'review' ? '核对后存档' : '编辑', () => { vs.open.has(ek) ? vs.open.delete(ek) : vs.open.add(ek); ctx.rerender(); }, 'btn btn-sm'));
    }
    if (q.state === 'draft') tools.append(button('标为已发', () => post({op:'send'}, '已标为已发；同方案的旧版本标为已替代'), 'btn btn-sm btn-primary'));
    if (q.state === 'review') tools.append(button('忽略', () => post({op:'ignore'}, '已忽略'), 'btn btn-sm btn-ghost'));
    if (['sent', 'expired', 'superseded'].includes(q.state)) tools.append(button('复制为新版本', () => post({op:'copy'}, '已复制成草稿，改好后标为已发'), 'btn btn-sm btn-ghost'));
    if (['sent', 'expired'].includes(q.state)) {
      tools.append(button('客户接受', () => post({op:'accept'}, '已标为客户接受，其他版本保留备查'), 'btn btn-sm btn-ghost'),
        button('未成交', () => post({op:'lost'}, '已标为未成交'), 'btn btn-sm btn-ghost'));
    }
    if (['accepted', 'lost'].includes(q.state)) tools.append(button('撤回标记', () => post({op:'reopen'}, '已恢复为已发'), 'btn btn-sm btn-ghost'));
    if (!isMain && ['sent', 'draft', 'expired'].includes(q.state)) tools.append(button('设为主方案', () => post({op:'primary'}, '已设为这个采购需求的主方案'), 'btn btn-sm btn-ghost'));
    // 复制对客报价：先预览，确认后才放进剪贴板；你自己贴到 WhatsApp 发送
    const ck = 'qcopy:' + q.id;
    if (q.state !== 'review') tools.append(button(vs.open.has(ck) ? '收起对客报价' : '复制对客报价', () => {
      vs.open.has(ck) ? vs.open.delete(ck) : vs.open.add(ck);
      ctx.rerender();
    }, 'btn btn-sm btn-ghost', {icon:'copy', title:'先预览。只包含对客字段：车型、数量、单价、条款、港口、付款、交期、有效期。不含成本和底价。'}));
    if (q.state !== 'review') tools.append(button(vs.profit.has(q.id) ? '收起核算' : '利润试算', () => {
      vs.profit.has(q.id) ? vs.profit.delete(q.id) : vs.profit.add(q.id);
      ctx.rerender();
    }, 'btn btn-sm btn-ghost', {icon:'percent'}));
    if (q.state === 'draft') tools.append(button('', () => { if (confirm('删除这份草稿？')) post({op:'delete'}, '草稿已删除'); }, 'icon-btn', {icon:'trash', aria:'删除草稿'}));
    card.append(tools);
    if (vs.open.has(ek)) {
      card.append(quoteForm(ctx, 'qf:' + q.id + ':', q, async quote => {
        const res = q.state === 'review' ? await post({op:'confirm', quote, send:true}, '报价已存档（按原消息时间记已发）') :
          await post({op:'edit', quote}, '草稿已保存');
        if (res) { vs.open.delete(ek); ctx.rerender(); }
        return !!res;
      }));
    }
    if (vs.open.has(ck)) {
      const pv = make('div', 'wb-copy');
      pv.append(note('对客内容预览（只含允许的字段，没有成本、底价和内部备注）。复制后由你自己发给客户。'),
        make('pre', 'wb-copy-text', q.text || '（这份报价没有可复制的对客内容）'));
      const bar = make('div', 'wb-inline');
      bar.append(button('复制', async e => { if (q.text) await U.copyText(q.text, e.currentTarget); }, 'btn btn-sm btn-primary', {icon:'copy'}),
        button('关闭', () => { vs.open.delete(ck); ctx.rerender(); }, 'btn btn-sm btn-ghost'));
      pv.append(bar);
      card.append(pv);
    }
    if (vs.profit.has(q.id) && q.state !== 'review') card.append(profitPanel(q, ctx));
    void row;
    return card;
  }
  async function loadCosts(ctx) {
    if (vs.costs || vs.costsLoading) return;
    vs.costsLoading = true;
    try {
      const res = await ctx.api('/crm/wb', {kind:'costs', op:'all'});
      vs.costs = res.costs || {};
      vs.costsError = '';
    } catch (err) {
      vs.costsError = err.message;
      vs.costs = {};
    } finally {
      vs.costsLoading = false;
      ctx.rerender();
    }
  }
  function renderQuotes(root, ctx) {
    const {wb, rows, now} = ctx;
    const frag = [];
    const bar = make('div', 'view-bar');
    const title = make('div', 'view-title');
    title.append(make('h2', '', '报价与利润'), make('span', 'muted', '每位客户的报价版本和方案；成本、底价、毛利只在这一页。'));
    bar.append(title, button('记一条报价', () => { vs.newQuote = !vs.newQuote; ctx.rerender(); }, 'btn btn-sm', {icon:'plus'}));
    frag.push(bar);
    if (!wb) { frag.push(note('工作台数据没读到，稍后重试。', 'wb-warn')); root.replaceChildren(...frag); return; }
    if (vs.profit.size) loadCosts(ctx);
    if (vs.costsError) frag.push(note('内部核算没读到：' + vs.costsError, 'wb-warn'));
    if (vs.newQuote) {
      const box = make('div', 'panel wb-panel');
      const opts = [['', '选客户…'], ...[...rows].sort((a, b) => b.last - a.last).slice(0, 300).map(r => [r.id, M.identity(r).title])];
      const pick = input('nq:chat', 'select', ctx.focusChat || '', {options:opts});
      const opt = input('nq:option', 'select', 'A', {options:'ABCD'.split('').map(x => [x, '方案 ' + x])});
      const sent = make('input');
      sent.type = 'checkbox';
      sent.checked = vs.forms.get('nq:sent') !== '0';
      sent.addEventListener('change', () => vs.forms.set('nq:sent', sent.checked ? '1' : '0'));
      const sl = make('label', 'wb-check');
      sl.append(sent, make('span', '', '已经发给客户（不勾就存为草稿）'));
      box.append(labeled('客户', pick), labeled('方案', opt), sl, quoteForm(ctx, 'nq:', null, async quote => {
        if (!pick.value) { ctx.toast('请选客户。', 'error'); return false; }
        const res = await ctx.post({kind:'quote', chat:pick.value, op:'add', quote, deal:quote.vehicle, option:opt.value, send:sent.checked}, '报价已存档');
        if (res) { vs.newQuote = false; forget('nq:'); ctx.rerender(); }
        return !!res;
      }));
      frag.push(box);
    }
    const today = wb.today, soon = W.isoDay(W.startOfDay(now) + 3 * DAY);
    const counts = {};
    for (const k of Object.keys(W.QUOTE_FILTERS)) counts[k] = (wb.quotes || []).filter(q => W.QUOTE_FILTERS[k](q, today, soon)).length;
    const seg = make('div', 'seg wb-seg');
    for (const [k, label] of [['all', '全部'], ['review', '待核对'], ['draft', '草稿'], ['sent', '已发'], ['expiring', '3 天内到期'], ['expired', '已过期'], ['accepted', '已接受']]) {
      const b = button(label + ' ' + counts[k], () => { vs.quoteFilter = k; ctx.rerender(); }, 'seg-btn' + (vs.quoteFilter === k ? ' is-on' : ''));
      seg.append(b);
    }
    // 在谈汇总（预计金额，不是已实现利润）
    const pipe = W.pipeline(wb);
    const sum = make('div', 'wb-pipeline');
    const cell = (label, value, hint) => { const c = make('div', 'wb-stat'); c.append(make('strong', '', value), make('span', '', label)); c.title = hint; return c; };
    sum.append(cell('在谈 · ' + pipe.open.deals + ' 笔采购', pipe.open.text || '—', '每笔采购只算当前主方案最新的已发版本；草稿、过期、被替代和其他备选不重复累加。'),
      cell('已接受 · ' + pipe.accepted.deals + ' 笔', pipe.accepted.text || '—', '客户接受的那一版。是预计金额，不等于已实现利润。'));
    frag.push(sum);
    if (pipe.noPrimary.length) {
      const byChat = new Map(rows.map(r => [r.id, r]));
      const warn = make('p', 'wb-warn', '有 ' + pipe.noPrimary.length + ' 笔采购还没指定主方案，没算进在谈：' +
        pipe.noPrimary.slice(0, 3).map(x => (byChat.get(x.chat) ? M.identity(byChat.get(x.chat)).title : '') + ' ' + x.label).join('、') +
        '。在报价卡片上点「设为主方案」。');
      frag.push(warn);
    }
    const q = input('quoteQ', 'search', '', {placeholder:'搜客户、车型、港口'});
    q.addEventListener('input', () => { vs.quoteQ = q.value.trim().toLowerCase(); clearTimeout(vs.qt); vs.qt = setTimeout(ctx.rerender, 150); });
    const fbar = make('div', 'wb-filterbar');
    fbar.append(seg, q);
    frag.push(fbar);
    const byId = new Map(rows.map(r => [r.id, r]));
    const groups = W.quoteGroups(wb);
    const test = W.QUOTE_FILTERS[vs.quoteFilter];
    const chats = [...groups.keys()].filter(chat => {
      const all = [...groups.get(chat).values()].flat();
      if (!all.some(x => test(x, today, soon))) return false;
      if (ctx.focusChat && chat !== ctx.focusChat) return false;
      if (!vs.quoteQ) return true;
      const r = byId.get(chat);
      const hay = [r ? M.identity(r).title : '', r?.phone, ...all.map(x => [x.vehicle, x.port, x.label].join(' '))].join(' ').toLowerCase();
      return hay.includes(vs.quoteQ);
    }).sort((a, b) => Math.max(...[...groups.get(b).values()].flat().map(x => x.sentAt || x.created)) -
      Math.max(...[...groups.get(a).values()].flat().map(x => x.sentAt || x.created)));
    if (ctx.focusChat) {
      const r = byId.get(ctx.focusChat);
      const c = make('div', 'active-filters');
      c.append(make('span', 'chips-label', '只看'), button((r ? M.identity(r).title : ctx.focusChat), () => ctx.go('quotes'), 'chip', {title:'看全部客户'}));
      frag.push(c);
    }
    if (!chats.length) frag.push(note(vs.quoteFilter === 'all' && !vs.quoteQ ? '还没有报价记录。AI 从你发出的消息里看到报价时，会放进「待核对」等你确认。' :
      '没有符合条件的报价。', 'wb-empty'));
    for (const chat of chats.slice(0, 80)) {
      const row = byId.get(chat);
      const box = make('section', 'panel wb-panel wb-qcust');
      const head = make('div', 'panel-head');
      head.append(who(row, now), row ? button('打开聊天', () => ctx.openChat(row), 'btn btn-sm btn-chat', {icon:'chat'}) : make('span'));
      box.append(head);
      for (const [deal, list] of groups.get(chat)) {
        const shown = list.filter(x => test(x, today, soon) || vs.quoteFilter === 'all');
        if (!shown.length) continue;
        const dbox = make('div', 'wb-qdeal');
        dbox.append(make('h3', '', list[0].dealLabel || (deal === 'main' ? '采购需求' : deal)));
        for (const x of shown) dbox.append(quoteCard(x, ctx, row));
        box.append(dbox);
      }
      frag.push(box);
    }
    root.replaceChildren(...frag);
  }

  // ———————————————— 沉睡激活 ————————————————
  function renderRevive(root, ctx) {
    const {wb, rows, now} = ctx;
    const frag = [];
    const bar = make('div', 'view-bar');
    const title = make('div', 'view-title');
    title.append(make('h2', '', '沉睡激活'), make('span', 'muted', '值得重新联系的老客户。打开聊天、复制问候都不算联系；你实际发出消息才算一次尝试，之后 14 天不再推荐。'));
    bar.append(title);
    frag.push(bar);
    if (!wb) { frag.push(note('工作台数据没读到，稍后重试。', 'wb-warn')); root.replaceChildren(...frag); return; }
    const rv = wb.revive || {};
    const byId = new Map(rows.map(r => [r.id, r]));
    const review = rv.review || {};
    const stats = make('div', 'wb-stats wb-revive-stats');
    const stat = (label, value, hint) => { const s = make('div', 'wb-stat'); s.append(make('strong', '', num(value)), make('span', '', label)); if (hint) s.title = hint; return s; };
    stats.append(stat('近 30 天尝试', review.tried, '实际发出消息的客户数'), stat('客户回复', review.replied, '尝试后 14 天内回复的'),
      stat('恢复采购意向', review.resumed, '回复里有车型、数量、价格、日期等采购信号'), stat('客户主动回来', review.back, '没被激活、自己回来的，单独计数'));
    if (review.observing) stats.append(stat('观察中', review.observing, '发出不满 14 天，结果还在观察'));
    frag.push(stats);
    const cands = rv.candidates || [];
    if (!cands.length) frag.push(note('暂时没有值得重新联系的老客户。', 'wb-empty'));
    for (const c of cands) {
      const row = byId.get(c.chat);
      const card = make('section', 'panel wb-panel wb-revive' + (c.verified ? '' : ' is-unverified'));
      const head = make('div', 'panel-head');
      head.append(row ? who(row, now) : who({id:c.chat, name:c.name, phone:c.phone, country:c.country, iso:c.iso, zones:c.zones}, now));
      const tags = make('div', 'wb-tags');
      tags.append(chip(c.kindLabel, 'k-' + c.kind));
      if (!c.verified) tags.append(chip('待核实', 'is-warn'));
      if (c.grade) tags.append(chip(c.grade + ' 类', ''));
      head.append(tags);
      card.append(head);
      card.append(make('p', 'wb-why-line', c.why));
      card.append(note('切入点：' + c.hint));
      if (!c.verified) card.append(note(c.check, 'wb-warn'));
      const f = c.fields || {};
      const need = [f.quantity && f.quantity + ' 台', f.brand, f.vehicle, f.config, f.port && '→ ' + f.port].filter(Boolean).join(' ');
      if (need) card.append(note('需求：' + need));
      if (c.counter) card.append(note((c.counter.kind === 'counter' ? '客户还价' : '客户预算') + '：' + c.counter.currency + ' ' + W.fmt(W.dec(c.counter.amount))));
      if (c.blockers?.length) card.append(note('之前的阻碍：' + c.blockers.join('、')));
      card.append(note('上次客户来信 ' + (c.lastIn ? M.stamp(c.lastIn, now) : '—') + ' · 上次我方 ' + (c.lastOut ? M.stamp(c.lastOut, now) : '—')));
      if (c.opener?.text) {
        const op = make('div', 'wb-opener');
        op.append(chip({en:'英语', fr:'法语', sw:'斯瓦希里语'}[c.opener.lang] || c.opener.lang, ''), make('p', '', c.opener.text),
          button('复制问候', e => U.copyText(c.opener.text, e.currentTarget), 'btn btn-sm btn-ghost', {icon:'copy', title:'本地模板，不提价格、库存、船期。复制不算联系。'}));
        card.append(op);
      }
      const tools = make('div', 'wb-qtools');
      const post = (body, done) => ctx.post({kind:'revive', chat:c.chat, ...body}, done);
      if (row) tools.append(button('打开聊天', () => ctx.openChat(row), 'btn btn-sm btn-chat', {icon:'chat'}));
      tools.append(button('延后 7 天', () => post({op:'snooze', days:7}, '7 天后再推荐'), 'btn btn-sm btn-ghost'),
        button('延后 30 天', () => post({op:'snooze', days:30}, '30 天后再推荐'), 'btn btn-sm btn-ghost'));
      const until = input('rv:' + c.chat, 'date');
      tools.append(until, button('延到这天', () => until.value ? post({op:'snooze', until:until.value}, '已延后到 ' + until.value) :
        ctx.toast('请先选日期。', 'error'), 'btn btn-sm btn-ghost'));
      tools.append(button('不再推荐', () => post({op:'never'}, '不再推荐这位客户（可在下面的排除名单里恢复）'), 'btn btn-sm btn-ghost'),
        button('标记勿扰', () => { if (confirm('标记勿扰后，激活和跟进提醒都不会再推荐这位客户。确定？')) post({op:'dnd'}, '已标记勿扰'); }, 'btn btn-sm btn-ghost'));
      card.append(tools);
      frag.push(card);
    }
    const ex = rv.excluded || [];
    if (ex.length) {
      const box = make('details', 'panel wb-panel wb-excluded');
      if (vs.excludedOpen) box.open = true;
      box.addEventListener('toggle', () => { vs.excludedOpen = box.open; });
      box.append(make('summary', '', '没推荐的客户 ' + ex.length + ' 位（看原因）'));
      const counts = new Map();
      for (const x of ex) counts.set(x.reason, (counts.get(x.reason) || 0) + 1);
      box.append(note([...counts].map(([k, v]) => k + ' ' + v).join(' · ')));
      for (const x of ex.filter(x => ['已标勿扰', '不再推荐'].includes(x.reason) || x.reason.startsWith('延后'))) {
        const row = byId.get(x.chat);
        const r = make('div', 'wb-exrow');
        r.append(make('span', '', (row ? M.identity(row).title : x.chat) + ' · ' + x.reason),
          button('恢复推荐', () => ctx.post({kind:'revive', chat:x.chat, op:'restore'}, '已恢复'), 'link'));
        box.append(r);
      }
      frag.push(box);
    }
    if ((review.rows || []).length) {
      const box = section('激活记录（近 30 天）', null);
      for (const r of review.rows.slice(0, 20)) {
        const row = byId.get(r.chat);
        const line = make('div', 'wb-exrow');
        line.append(make('span', '', (row ? M.identity(row).title : r.chat) + ' · ' + M.stamp(r.at, now) + ' 联系'),
          make('span', 'muted small', r.resumed ? '已恢复采购意向' : r.replied ? '已回复' : r.observing ? '观察中' : '14 天内没回复'));
        box.append(line);
      }
      frag.push(box);
    }
    root.replaceChildren(...frag);
  }

  CRM.wbViews = {renderHome, renderTaskList, renderQuotes, renderRevive, detailSections, taskRow, vs};
})();
