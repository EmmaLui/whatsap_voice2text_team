// 「客户业务与用车需求」（1.29.0）：客户详情里的可修改档案，和「客户记忆」面板里的补识别任务。
// 看这一块只读本机服务，不调用 AI；修改走 /crm/memory/edit（use_* 操作），只改这台电脑上的记录，不发消息、不改已读。
(() => {
  const CRM = globalThis.CRM;
  const M = CRM.model, U = CRM.ui, H = CRM.memory.helpers;
  const {make, button, icon} = U;
  const STATE = {ok:'', check:'待确认', candidate:'备选', ours:'我方建议'};
  const ASK_OPEN = new Set(['industry', 'business_role', 'cargo', 'trip_load', 'haul_distance', 'operation_country', 'port']);
  const HINT = {cargo:'例如：沙、copper ore、袋装水泥', trip_load:'例如：30 公吨每趟、25 tonnes per trip', haul_distance:'例如：单程 85 km、120 km round trip',
    haul_route:'例如：采石场 → 破碎站', road_conditions:'例如：碎石路、陡坡', utilization:'例如：每天 4 趟', operation_country:'例如：赞比亚', delivery_city:'例如：Ndola',
    port:'例如：Tanga', trade_term:'例如：CIF Tanga', business_location:'例如：赞比亚 Lusaka', vehicle:'例如：自卸车', quantity:'例如：2', country:'例如：赞比亚', purpose:'例如：工地吊装'};

  const ui = {chat:'', tab:'', editing:'', open:new Set(), all:false};
  function forChat(id) { if (ui.chat !== id) Object.assign(ui, {chat:id, tab:'', editing:'', open:new Set(), all:false}); }

  function source(x, ctx) {
    const box = make('span', 'us-src');
    const tag = H.srcTag(x, ctx.now);
    if (tag) box.append(tag);
    if (x.match) box.append(U.pill('src src-legacy', '地点匹配', '国家是程序按地名补的，不是客户原话'));
    if (x.locked) box.append(icon('lock', 12, 'pf-lock'));
    return box;
  }
  function evidence(x, ctx) {
    const li = make('li', 'us-ev');
    li.append(make('strong', '', x.label));
    if (x.raw) li.append(make('q', '', x.raw));
    li.append(source(x, ctx));
    const notes = [x.use && x.field === 'port' ? x.use : '', x.why, x.gap, x.until ? '到 ' + H.shortDay(x.until, ctx.now) + ' 为止' : '', x.confirmed ? x.confirmed + ' 又说过一次' : ''].filter(Boolean);
    if (notes.length) li.append(make('span', 'muted small', notes.join('；')));
    return li;
  }

  // 一个字段一行：每个值都能看原话、改、锁、删；新说法可以采用或忽略
  function fieldRow(row, r, c, ctx) {
    const data = ctx.mem.data, caseId = c?.id || '';
    const line = make('div', 'pf-row' + (r.items.length ? '' : ' is-missing'));
    line.append(make('span', 'pf-label', r.label));
    const body = make('div', 'pf-body');
    const send = (body2, done) => ctx.memEdit(row, {case:caseId, ...body2}, done);
    const openKey = caseId + ':' + r.field;
    const edit = (x, key) => H.editor({value:x?.label || '', choices:data.useChoices?.[r.field], size:100, placeholder:HINT[r.field] || '填你确认过的内容',
      onSave:async v => {
        if (!v) return ctx.toast('请填写内容，或者点「取消」。', 'error');
        if (await send({op:'use_set', field:r.field, value:v, ...(x ? {id:x.id} : {})}, r.label + '已保存并锁定，AI 之后不会改')) { ui.editing = ''; ctx.refresh(); }
      },
      onCancel:() => { if (ui.editing === key) ui.editing = ''; ctx.refresh(); }});
    for (const x of r.items) {
      if (ui.editing === x.id) { body.append(edit(x, x.id)); continue; }
      const value = make('div', 'pf-value');
      const show = button(x.label, () => { ui.open.has(openKey) ? ui.open.delete(openKey) : ui.open.add(openKey); ctx.refresh(); }, 'us-value', {title:'点一下看原话、日期和以前的说法'});
      value.append(show, source(x, ctx));
      if (STATE[x.status]) value.append(U.pill('src src-legacy', STATE[x.status], x.why || ''));
      if (x.field === 'port' && x.use && x.status !== 'ours') value.append(make('span', 'muted small', x.use));
      if (x.gap || x.status === 'check' && x.why) value.append(make('span', 'tone-warn small', x.gap || x.why));
      const tools = make('span', 'us-tools');
      tools.append(H.tool('edit', '修改', () => { ui.editing = x.id; ctx.refresh(); }));
      if (x.status !== 'ok') tools.append(H.tool('check', '采用：确认就是这个', () => send({op:'use_accept', id:x.id}, '已确认并锁定')));
      else tools.append(x.locked ? H.tool('unlock', '解锁：AI 可以再更新', () => send({op:'use_unlock', id:x.id}, '已解锁')) : H.tool('lock', '锁定：AI 之后不改', () => send({op:'use_lock', id:x.id}, '已锁定')));
      tools.append(H.tool('trash', '删除（AI 不会再把同样的内容加回来）', () => send({op:'use_delete', id:x.id}, '已删除，可以撤销'), 'is-danger'));
      value.append(tools);
      body.append(value);
    }
    for (const s of r.suggest) {
      const hint = make('div', 'pf-sugg');
      hint.append(icon('sparkles', 12), make('span', '', 'AI 发现新说法：'), make('strong', '', s.label), source(s, ctx),
        button('采用', () => send({op:'use_accept', id:s.id}, '已采用新说法，旧的留在以前的说法里'), 'btn btn-xs'),
        button('忽略', () => send({op:'use_dismiss', id:s.id}, '已忽略，同样的说法不再提示'), 'btn btn-xs btn-ghost'));
      body.append(hint);
    }
    const addKey = 'add:' + openKey;
    if (ui.editing === addKey) body.append(edit(null, addKey));
    else if (!r.items.length) body.append(make('span', 'pending', r.state === 'na' ? '不适用（' + r.na + '）' : '未提及'));
    if (ui.open.has(openKey)) {
      const list = make('ul', 'us-evs');
      for (const x of [...r.items, ...r.old]) list.append(evidence(x, ctx));
      body.append(list);
    }
    line.append(body);
    const tools = make('div', 'pf-tools');
    if (ui.editing !== addKey) tools.append(H.tool('plus', r.items.length ? '再加一个' : '填写', () => { ui.editing = addKey; ctx.refresh(); }));
    if (r.old.length) tools.append(button(String(r.old.length), () => { ui.open.has(openKey) ? ui.open.delete(openKey) : ui.open.add(openKey); ctx.refresh(); },
      'icon-btn mem-tool mem-count', {icon:'history', iconSize:14, title:'以前的说法（' + r.old.length + '）'}));
    line.append(tools);
    return line;
  }
  function group(title, rows, row, c, ctx) {
    const box = make('div', 'pf-group');
    box.append(make('h4', 'pf-title', title));
    const shown = rows.filter(r => r.items.length || r.suggest.length || r.old.length || ui.all || ASK_OPEN.has(r.field) && r.state !== 'na' || ui.editing === 'add:' + (c?.id || '') + ':' + r.field);
    for (const r of shown) box.append(fieldRow(row, r, c, ctx));
    return box;
  }

  function section(row, ctx) {
    forChat(row.id);
    const data = ctx.mem?.data, view = data?.doc?.useCases;
    if (!data) return null;
    const box = H.section('客户业务与用车需求', 'd-uses', view && !view.empty && view.suggestions ? U.pill('d-state', view.suggestions + ' 条新说法') : null);
    if (!view) {
      box.append(make('p', 'muted small', '还没有这位客户的档案。客户发来新消息、开着 AI 记忆分析时会自动建立，也可以点下面补识别。'), fillOne(row, ctx));
      return box;
    }
    const cases = view.cases, cur = cases.find(c => c.id === ui.tab) || cases[0];
    if (cases.length > 1) {
      const seg = make('div', 'seg us-cases');
      for (const c of cases) seg.append(button(c.title, () => { ui.tab = c.id; ui.editing = ''; ctx.refresh(); }, 'seg-btn' + (c === cur ? ' is-on' : ''), {pressed:c === cur}));
      box.append(seg);
    }
    if (cur.deal) box.append(make('p', 'muted small', '对应商机 ' + cur.deal.no));
    if (cur.ask) {
      const ask = make('div', 'd-question');
      const head = make('div', 'd-question-head');
      const copy = button('复制', () => U.copyText(cur.ask.text, copy), 'btn btn-ghost btn-xs', {icon:'copy', iconSize:14, title:'只复制给客户的那句话'});
      head.append(make('span', '', '建议追问：' + cur.ask.why), copy);
      ask.append(head, make('p', 'd-question-text', cur.ask.text));
      box.append(ask);
    }
    box.append(group('客户是谁', view.client, row, null, ctx), group('车怎么用', cur.transport, row, cur, ctx), group('车去哪里', cur.delivery, row, cur, ctx));
    if (cur.own?.length) box.append(group('这一批的车', cur.own, row, cur, ctx));
    if (view.loose.length) {
      const loose = make('div', 'pf-group');
      loose.append(make('h4', 'pf-title', '待归属（不知道说的是哪一批车）'));
      for (const x of view.loose) {
        const line = make('div', 'pf-sugg');
        line.append(make('strong', '', x.label), make('q', '', x.raw), source(x, ctx));
        for (const c of cases.filter(c => c.id)) line.append(button('归到「' + c.title + '」', () => ctx.memEdit(row, {op:'use_assign', id:x.id, case:c.id}, '已归到「' + c.title + '」'), 'btn btn-xs'));
        line.append(button('忽略', () => ctx.memEdit(row, {op:'use_dismiss', id:x.id}, '已忽略'), 'btn btn-xs btn-ghost'));
        loose.append(line);
      }
      box.append(loose);
    }
    const foot = make('div', 'd-actions');
    foot.append(button(ui.all ? '收起没提到的' : '显示全部项目', () => { ui.all = !ui.all; ctx.refresh(); }, 'btn btn-sm btn-ghost'), fillOne(row, ctx),
      button('加一个用车需求', () => ctx.memEdit(row, {op:'use_case', act:'new', name:'新的用车需求'}, '已加一个用车需求，填上车型或货物就好'), 'btn btn-sm btn-ghost', {icon:'plus', title:'客户另有一批车、另一条线路时用。不会新建商机'}));
    if (cur.id) foot.append(button('移入历史', () => {
      if (confirm('把「' + cur.title + '」移入历史？内容都保留，之后可以恢复。')) ctx.memEdit(row, {op:'use_case', act:'close', case:cur.id}, '已移入历史');
    }, 'btn btn-sm btn-ghost', {title:'客户明确取消了这一批'}));
    box.append(foot);
    for (const c of view.closed || []) {
      const line = make('p', 'muted small', '历史：' + c.title + (c.until ? '（' + c.until + '）' : '') + ' ');
      line.append(button('恢复', () => ctx.memEdit(row, {op:'use_case', act:'open', case:c.id}, '已恢复'), 'btn btn-xs btn-ghost'));
      box.append(line);
    }
    box.append(make('p', 'fine muted', '只记客户自己说过的和你确认的。「报价港」是客户指定按它报价，不等于订舱；我方建议的港口不算客户需求。没说的写「未提及」，不猜。'));
    return box;
  }
  function fillOne(row, ctx) {
    const b = button('补识别用车需求', () => ctx.fillOne?.(row), 'btn btn-sm', {icon:'sparkles', title:'读这位客户最近一年、最多 400 条聊天，只补这一块（1–7 次 AI 调用）。不改等级、阶段、约定和报价'});
    b.disabled = row.noai || !ctx.memoryEnabled || !ctx.fillOne;
    return b;
  }

  // —— 「客户记忆」面板里的一块：给以前的客户补识别 ——
  const STATES = {running:'进行中', paused:'已暂停', done:'已完成', cancelled:'已结束'};
  function jobView(job, ctx, active) {
    const box = make('div', 'mem-job state-' + job.state), top = make('div', 'mem-job-top');
    top.append(make('strong', '', STATES[job.state] || job.state), make('span', 'muted small', job.done + ' / ' + job.total + ' 位'));
    const bar = make('div', 'mem-progress'), fill = make('i');
    fill.style.width = Math.round(100 * job.done / Math.max(1, job.total)) + '%';
    bar.append(fill);
    box.append(top, bar);
    const line = (cls, text) => box.append(make('p', cls, text));
    if (job.currentName || job.current) line('small', (job.phase === 'analyzing' ? '正在识别：' : '正在读历史：') + (job.currentName || '未命名客户'));
    line('small', '处理 ' + job.done + ' 位，跳过 ' + job.skipped + ' 位，失败 ' + job.failed.length + ' 位；其中没读全的 ' + job.partial + ' 位。已用 ' + job.calls + ' 次 AI 调用' +
      (active ? '，还要约 ' + job.estimate.calls + ' 次、' + job.estimate.minutes + ' 分钟' : '') + '。');
    line('small', '新增 / 待确认：' + job.found.map(f => f.name + ' ' + f.new + ' / ' + f.check).join('，') + '。');
    if (job.partial) line('muted small', '没读全：网页版没载入最早的消息，或还有语音没转成文字。没识别到的不算识别成功。');
    if (job.note) line('tone-warn small', job.note);
    const actions = make('div', 'd-actions');
    if (job.state === 'running') actions.append(button('暂停', () => ctx.uses.act('pause'), 'btn btn-sm', {icon:'pause'}));
    if (job.state === 'paused' && active) actions.append(button('继续', () => ctx.uses.act('resume'), 'btn btn-sm btn-primary', {icon:'play'}));
    if (job.failed.length && job.state !== 'running') actions.append(button('重试失败的', () => ctx.uses.act('retry'), 'btn btn-sm', {icon:'refresh'}));
    if (active) actions.append(button('结束', () => { if (confirm('结束这一批补识别？已经补好的都保留。')) ctx.uses.act('cancel'); }, 'btn btn-sm btn-ghost'));
    if (job.changed && !job.undone && job.state !== 'running') actions.append(button('撤销这一批', () => {
      if (confirm('撤销这一批补识别写进去的内容（' + job.changed + ' 位客户）？\n你手动改过、锁定的都会留着。')) ctx.uses.act('undo');
    }, 'btn btn-sm btn-ghost', {icon:'undo'}));
    box.append(actions);
    if (job.failed.length) {
      const list = make('ul', 'mem-failed');
      for (const f of job.failed.slice(0, 20)) {
        const li = make('li');
        li.append(make('strong', '', f.name || '未命名客户'), make('span', 'muted', f.error));
        list.append(li);
      }
      box.append(list);
    }
    return box;
  }
  function panel(ctx) {
    const u = ctx.uses, info = ctx.memory || {}, job = info.uses;
    if (!u) return null;
    const box = make('section', 'mem-block');
    box.append(make('h3', '', '补识别用车需求'));
    const active = job && (job.state === 'running' || job.state === 'paused') && job.left > 0;
    if (job) box.append(jobView(job, ctx, active));
    if (active) return box;
    box.append(make('p', 'muted small', '给以前的客户补上「客户业务」和「用车需求」：拉什么、每趟多少、跑多远、在哪用、走哪个港。只补这几项，不改等级和阶段，不生成约定、报价和跟进，不发消息。'));
    const seg = make('div', 'seg');
    for (const [key, text, title] of [['focus', '重点客户', 'A/B 类、已报价、谈价格和你关注的'], ['all', '全部客户', '看板里的全部客户']]) {
      seg.append(button(text, () => u.estimate(key), 'seg-btn' + (u.scope === key ? ' is-on' : ''), {pressed:u.scope === key, title}));
    }
    box.append(seg);
    if (u.loading) box.append(make('p', 'muted small', '正在估算…'));
    else if (u.error) box.append(make('p', 'tone-error small', u.error));
    else if (u.est) {
      const est = u.est, skip = [est.skipped.done ? '已补过 ' + est.skipped.done + ' 位' : '', est.skipped.noai ? '设置了不分析 ' + est.skipped.noai + ' 位' : ''].filter(Boolean).join('、');
      const p = make('div', 'mem-estimate');
      p.append(make('strong', '', est.count + ' 位客户'), make('span', 'muted small', skip ? '（不含' + skip + '）' : ''));
      if (est.count) p.append(make('p', '', '预计 ' + est.calls[0] + '–' + est.calls[1] + ' 次 AI 调用（每位最多 7 次），约 ' + est.minutes[0] + '–' + est.minutes[1] + ' 分钟。'),
        make('p', 'muted small', '每位读最近一年、最多 ' + est.max + ' 条。额度用完或登录失效会自动暂停。'));
      box.append(p);
      const go = button('开始补识别', () => u.start(), 'btn btn-primary', {icon:'play'});
      go.disabled = !est.count || !info.enabled || !ctx.chatgpt || !info.account;
      if (!info.enabled) go.title = '请先打开「AI 记忆分析」';
      box.append(go);
    }
    return box;
  }
  CRM.uses = {section, panel, ui};
})();
