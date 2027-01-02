// 客户长期记忆：详情面板里的「AI 客户记忆」「采购需求档案」「历史报价」「沟通要点」「关键沟通时间轴」，
// 和顶栏「客户记忆」面板（历史初始化、开关、发给 AI 的内容说明）。
// 看记忆只读本机服务（GET /crm/memory），不会调用 AI；改记忆走 /crm/memory/edit，只改这台电脑上的记录。
(() => {
  const CRM = globalThis.CRM;
  const M = CRM.model, U = CRM.ui;
  const {make, button, icon} = U;

  const SOURCES = {
    customer:['客户说', '客户在 WhatsApp 里亲口说的'],
    sales:['我方说', '我们在聊天里说的'],
    ai:['AI 推测', 'AI 推测的，没有客户原话做依据，请自己核实'],
    manual:['人工', '你手动填写或确认的，AI 之后不会改'],
  };
  const GROUPS = [
    ['客户', ['identity', 'buyer_type', 'purpose']],
    ['车辆', ['vehicle', 'brand', 'config', 'drive', 'quantity']],
    ['交付', ['country', 'port', 'timing']],
    ['商务', ['budget', 'freight', 'payment']],
  ];
  const POINTS = ['concern', 'request', 'promise', 'material'];
  const REASONS = {
    start:'已读到网页版能载入的最早一条。手机上更早的记录如果没有同步到电脑，这里读不到。',
    days:'读到一年前为止，更早的没有读。',
    max:'只读了最近 400 条，更早的没有读。',
    time:'网页版载入更早的消息超时，更早的没有读到。',
    stalled:'网页版没有再给出更早的消息，更早的没有读到。',
    error:'载入历史时出错，更早的没有读到。',
    unsupported:'这个版本的网页版不支持往前载入，只读了已经显示的消息。',
  };
  const JOB_STATE = {running:'进行中', paused:'已暂停', done:'已完成', cancelled:'已结束'};

  // 详情面板里正在编辑哪一项、展开了哪些（换客户时清空）
  const mui = {chat:'', editing:'', adding:'', open:new Set(), allEvents:false};
  function forChat(id) {
    if (mui.chat !== id) Object.assign(mui, {chat:id, editing:'', adding:'', open:new Set(), allEvents:false});
  }

  function section(title, cls, extra) {
    const box = make('section', 'd-sec ' + cls);
    const head = make('div', 'd-sec-head');
    head.append(make('h3', '', title));
    if (extra) head.append(extra);
    box.append(head);
    return box;
  }
  function shortDay(iso, now) {
    if (!iso) return '';
    return iso.slice(0, 4) === M.isoDay(now).slice(0, 4) ? iso.slice(5) : iso;
  }
  function srcTag(item, now, role) {
    const source = item?.source === 'manual-old' ? 'manual' : role || item?.source;
    const [label, title] = SOURCES[source] || ['', ''];
    if (!label) return null;
    const tag = make('span', 'src src-' + source);
    tag.append(make('span', '', item.voice && source === 'customer' ? '客户语音转写' : label));
    const day = shortDay(item.date, now);
    if (day) tag.append(make('span', 'src-day', day));
    tag.title = title + (item.date ? '，' + item.date : '') + (item.confirmed ? '；' + item.confirmed + ' 又确认过' : '');
    return tag;
  }
  const tool = (iconName, title, run, cls = '') => button('', run, 'icon-btn mem-tool ' + cls, {icon:iconName, iconSize:14, aria:title, title});
  function refresh(ctx) { ctx.refresh(); }
  function editor({value = '', choices, multiline, size = 100, placeholder = '', onSave, onCancel}) {
    const wrap = make('div', 'mem-editor' + (multiline ? ' is-multi' : ''));
    let input;
    if (choices) {
      input = make('select', 'mem-input');
      for (const c of choices) { const o = make('option', '', c); o.value = c; input.append(o); }
      input.value = choices.includes(value) ? value : choices[0];
    } else {
      input = make(multiline ? 'textarea' : 'input', 'mem-input');
      if (!multiline) input.type = 'text';
      else input.rows = 2;
      input.maxLength = size;
      input.value = value;
      input.placeholder = placeholder;
    }
    const save = button('保存', () => onSave(input.value.trim()), 'btn btn-primary btn-xs');
    const cancel = button('取消', onCancel, 'btn btn-ghost btn-xs');
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && (!multiline || e.metaKey || e.ctrlKey)) { e.preventDefault(); save.click(); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); }
    });
    const actions = make('div', 'mem-editor-actions');
    actions.append(save, cancel);
    wrap.append(input, actions);
    setTimeout(() => input.focus?.(), 0);
    return wrap;
  }

  // —— 记忆状态和覆盖范围 ——
  function status(row, data) {
    const doc = data?.doc;
    if (row.noai) return {kind:'off', label:'不做 AI 分析'};
    if (row.scoring === 'working') return {kind:'busy', label:'分析中'};
    if (!doc) return {kind:'none', label:'还没有记忆'};
    if (doc.legacy) return {kind:'legacy', label:'旧版记忆'};
    const cov = doc.coverage || {};
    if (cov.mode === 'init') return cov.complete ? {kind:'full', label:'已读完历史'} : {kind:'init', label:'已初始化'};
    return {kind:'recent', label:'只看过近期消息'};
  }
  function coverage(doc) {
    const cov = doc?.coverage;
    if (!cov) return null;
    if (cov.mode === 'legacy') {
      return {text:'旧版：只看过当时最近 20 条消息', detail:'这是升级前的打分结果。点「初始化这位客户」读完整历史后会被取代。'};
    }
    const range = cov.from && cov.to ? M.isoDay(cov.from) + ' 至 ' + M.isoDay(cov.to) : '';
    const text = [range, (cov.count || 0) + ' 条消息'].filter(Boolean).join(' · ');
    let detail = cov.mode === 'init' ? (REASONS[cov.reason] || '') :
      '还没做历史初始化：只看过最近的消息，更早的聊天没读。';
    if (cov.gaps) detail += ' 有一段时间新消息太多，中间有一部分没读到，建议重新初始化。';
    return {text, detail};
  }

  // —— AI 客户记忆：一句话摘要、阶段、覆盖范围、操作 ——
  function summarySection(row, ctx) {
    forChat(row.id);
    const mem = ctx.mem || {};
    const data = mem.data, doc = data?.doc;
    const st = status(row, data);
    const box = section('AI 客户记忆', 'd-mem', U.pill('d-state mem-state-' + st.kind, st.label));
    if (!data) {
      if (mem.error) {
        const err = make('div', 'note-line tone-error');
        err.append(icon('alert', 14), make('span', '', '读不到记忆：' + mem.error));
        box.append(err, button('重试', () => ctx.reloadMemory(row), 'btn btn-sm'));
      } else {
        box.append(make('p', 'muted small', '正在读取记忆…'));
      }
      return box;
    }
    const notes = [];
    if (row.noai) notes.push(['shield', '', '这位客户设置了不做 AI 分析：不会再把他的聊天交给 AI。已存的记忆保留，可以手动修改。']);
    if (row.scoring === 'working') notes.push(['refresh', '', 'AI 正在更新这位客户的记忆…']);
    else if (row.scoring === 'queued') notes.push(['refresh', '', '已排队，下次同步时读新消息更新记忆。']);
    else if (data.error && row.scoring === 'error') notes.push(['alert', 'tone-error', '上次更新没完成：' + data.error + '。原来的记忆没有改动，稍后会自动重试。']);
    if (doc?.legacy) notes.push(['alert', 'tone-warn', '这是升级前的旧版记忆，只看过当时最近 20 条消息。点「初始化这位客户」读完整历史。']);
    if (row.aiStale && !row.scoring) notes.push(['alert', 'tone-warn', '上次更新之后客户又发了新消息，记忆可能没跟上。开着 AI 记忆分析会自动更新。']);
    for (const n of doc?.notes || []) notes.push(['alert', 'tone-warn', n.text]);
    for (const [name, tone, text] of notes) {
      const line = make('div', 'note-line ' + tone);
      line.append(icon(name, 14), make('span', '', text));
      box.append(line);
    }

    // 一句话摘要
    const sum = doc?.summary;
    if (mui.editing === 'summary') {
      box.append(editor({value:sum?.text || '', multiline:true, size:120, placeholder:'一句话写清：什么客户、要什么、谈到哪一步',
        onSave:async v => { if (await ctx.memEdit(row, {op:'set', field:'summary', value:v}, '摘要已保存，AI 之后不会改')) { mui.editing = ''; refresh(ctx); } },
        onCancel:() => { mui.editing = ''; refresh(ctx); }}));
    } else if (sum?.text) {
      const s = make('div', 'mem-summary');
      s.append(make('p', 'mem-summary-text', sum.text));
      const foot = make('div', 'mem-line-foot');
      const src = srcTag({source:sum.source, date:sum.at ? M.isoDay(sum.at) : ''}, ctx.now);
      if (src) foot.append(src);
      if (sum.locked) foot.append(U.pill('lock-tag', '已锁定', 'AI 不会再改这句摘要'));
      foot.append(tool('edit', '修改摘要', () => { mui.editing = 'summary'; refresh(ctx); }));
      if (sum.locked) foot.append(tool('unlock', '解锁：让 AI 之后可以更新', () => ctx.memEdit(row, {op:'unlock', field:'summary'}, '已解锁摘要')));
      else foot.append(tool('lock', '锁定：AI 之后不改', () => ctx.memEdit(row, {op:'lock', field:'summary'}, '已锁定摘要')));
      s.append(foot);
      box.append(s);
    } else {
      const empty = make('div', 'mem-summary is-empty');
      empty.append(make('p', 'muted', doc ? '还没有摘要。' : '还没有这位客户的记忆。客户发来新消息、开着 AI 记忆分析时会自动建立；也可以点「初始化这位客户」读历史。'));
      empty.append(button('自己写一句', () => { mui.editing = 'summary'; refresh(ctx); }, 'btn btn-ghost btn-xs', {icon:'edit', iconSize:14}));
      box.append(empty);
    }

    // 等级、阶段、语言、更新时间、覆盖范围
    const dl = make('dl', 'kv-list mem-meta');
    const kv = (label, value) => {
      const item = make('div', 'kv');
      item.append(make('dt', '', label));
      const dd = make('dd');
      if (value instanceof Node) dd.append(value); else dd.textContent = value;
      item.append(dd);
      dl.append(item);
    };
    if (doc?.grade) kv('AI 等级', doc.grade + ' 类' + (doc.reason ? ' · ' + doc.reason : ''));
    const stage = doc?.stage;
    const stageBox = make('span', 'mem-inline');
    if (mui.editing === 'stage') {
      stageBox.append(editor({value:stage?.value || '', choices:data.stages,
        onSave:async v => { if (await ctx.memEdit(row, {op:'set', field:'stage', value:v}, '阶段已改为「' + v + '」，AI 之后不会改')) { mui.editing = ''; refresh(ctx); } },
        onCancel:() => { mui.editing = ''; refresh(ctx); }}));
    } else {
      stageBox.append(make('span', '', stage?.value || '未识别'));
      if (stage?.source === 'manual' && stage.locked) stageBox.append(U.pill('lock-tag', '人工', '你定的阶段，AI 不会改'));
      stageBox.append(tool('edit', '手动改阶段', () => { mui.editing = 'stage'; refresh(ctx); }));
      if (stage?.locked) stageBox.append(tool('undo', '恢复由 AI 判断阶段', () => ctx.memEdit(row, {op:'unlock', field:'stage'}, '阶段交回 AI 判断')));
    }
    kv('阶段', stageBox);
    if (doc?.language?.value) kv('常用语言', doc.language.value);
    if (doc?.updated) kv('最后更新', M.stamp(doc.updated, ctx.now) + (doc.edited ? '（你在 ' + M.stamp(doc.edited, ctx.now) + ' 改过）' : ''));
    const cov = coverage(doc);
    if (cov) {
      const c = make('div', 'mem-cov');
      c.append(make('span', '', cov.text));
      if (cov.detail) c.append(make('span', 'muted small', cov.detail));
      kv('覆盖范围', c);
    }
    box.append(dl);

    // 操作
    const actions = make('div', 'd-actions');
    const off = row.noai || !ctx.memoryEnabled;
    const init = button('初始化这位客户', () => ctx.initOne(row), 'btn btn-sm', {icon:'history',
      title:off ? (row.noai ? '这位客户设置了不做 AI 分析' : '请先打开「AI 记忆分析」') :
        '读这位客户最近一年、最多 400 条聊天记录，从头整理记忆（约 1–7 次 AI 调用）。你填的和锁定的内容会保留'});
    init.disabled = off || row.scoring === 'working';
    const update = button('读新消息', () => ctx.rescore(row), 'btn btn-sm btn-ghost', {icon:'refresh',
      title:'读上次分析之后的新消息更新记忆。没有新消息就不会调用 AI'});
    update.disabled = off || !!row.scoring && row.scoring !== 'error';
    actions.append(init, update);
    if (data.revisions) {
      actions.append(button('撤销上次更新', () => {
        if (confirm('撤销这位客户记忆的最近一次更新（AI 分析或你的修改）？')) ctx.memEdit(row, {op:'undo'}, '已撤销上次更新');
      }, 'btn btn-sm btn-ghost', {icon:'undo', title:'每位客户保留最近 15 个版本'}));
    }
    box.append(actions);

    // 隐私：这位客户不做 AI 分析；清除记忆
    const privacy = make('div', 'mem-privacy');
    const label = make('label', 'check');
    const input = make('input');
    input.type = 'checkbox';
    input.checked = !!row.noai;
    input.addEventListener('change', () => ctx.change(row, {noai:input.checked},
      input.checked ? '这位客户不再做 AI 分析' : '已恢复这位客户的 AI 记忆分析'));
    label.append(input, make('span', '', '不对这位客户做 AI 分析（不再把他的聊天发给 AI）'));
    privacy.append(label);
    if (doc && !doc.legacy && data.revisions !== undefined && (doc.rev || data.revisions)) {
      privacy.append(button('清除这位客户的记忆', () => {
        if (confirm('清除「' + M.identity(row).title + '」的全部 AI 记忆？\n人工填写的也会一起清掉。清除后还能用「撤销上次更新」找回。')) {
          ctx.memEdit(row, {op:'wipe'}, '已清除这位客户的记忆');
        }
      }, 'btn btn-xs btn-quiet', {icon:'trash', iconSize:14}));
    }
    box.append(privacy);
    return box;
  }

  // —— 采购需求档案：每一项写清来源、日期，可以改、锁、删，旧说法留在变更记录里 ——
  function factRow(row, key, f, suggs, ctx) {
    const data = ctx.mem.data;
    const label = data.labels.facts[key];
    const line = make('div', 'pf-row' + (f?.value ? '' : ' is-missing') + (f?.locked ? ' is-locked' : ''));
    line.append(make('span', 'pf-label', label));
    const body = make('div', 'pf-body');
    const editKey = 'fact:' + key;
    if (mui.editing === editKey) {
      body.append(editor({value:f?.value || '', choices:data.choices[key], size:100,
        placeholder:'填你确认过的内容',
        onSave:async v => {
          if (!v) return ctx.toast('请填写内容，或者点「取消」。', 'error');
          if (await ctx.memEdit(row, {op:'set', field:key, value:v}, label + '已保存，AI 之后不会改')) { mui.editing = ''; refresh(ctx); }
        },
        onCancel:() => { mui.editing = ''; refresh(ctx); }}));
      line.append(body);
      return line;
    }
    const value = make('div', 'pf-value');
    if (f?.value) {
      value.append(make('span', 'pf-text', f.value));
      const src = srcTag(f, ctx.now);
      if (src) value.append(src);
      if (f.locked) { const l = icon('lock', 12, 'pf-lock'); value.append(l); }
      if (f.unsure) value.append(U.pill('src src-legacy', '听写不确定，待核实', '这条语音听不太清，请向客户核实，或在「客户语音」里更正'));
      else if (f.stale) value.append(U.pill('src src-legacy', '以前的说法，待核实', '客户很久没再确认过，不当作现在的需求'));
      if (f.legacy) value.append(U.pill('src src-legacy', '旧版', '升级前从最近 20 条里摘的'));
    } else {
      value.append(make('span', 'pending', '待确认'));
    }
    body.append(value);
    for (const s of suggs) {
      const hint = make('div', 'pf-sugg');
      hint.append(icon('sparkles', 12), make('span', '', 'AI 发现新说法：'), make('strong', '', s.value));
      const src = srcTag(s, ctx.now);
      if (src) hint.append(src);
      hint.append(button('采用', () => ctx.memEdit(row, {op:'accept', id:s.id}, '已采用新说法，旧的留在变更记录里'), 'btn btn-xs'),
        button('忽略', () => ctx.memEdit(row, {op:'dismiss', id:s.id}, '已忽略'), 'btn btn-xs btn-ghost'));
      body.append(hint);
    }
    const history = f?.history || [];
    if (history.length && mui.open.has(editKey)) {
      const list = make('ol', 'pf-history');
      for (const h of history.slice().reverse()) {
        const li = make('li');
        li.append(make('span', h.removed ? 'is-removed' : '', h.value));
        const src = srcTag({source:h.source, date:h.date}, ctx.now);
        if (src) li.append(src);
        li.append(make('span', 'muted small', h.removed ? '你在 ' + shortDay(h.until, ctx.now) + ' 删掉' :
          h.until ? '到 ' + shortDay(h.until, ctx.now) + ' 为止' : ''));
        list.append(li);
      }
      body.append(list);
    }
    line.append(body);
    const tools = make('div', 'pf-tools');
    tools.append(tool('edit', f?.value ? '修改' : '填写', () => { mui.editing = editKey; refresh(ctx); }));
    if (f?.value) {
      tools.append(f.locked ? tool('unlock', '解锁：AI 可以再更新这一项', () => ctx.memEdit(row, {op:'unlock', field:key}, '已解锁「' + label + '」'))
        : tool('lock', '锁定：AI 之后不改这一项', () => ctx.memEdit(row, {op:'lock', field:key}, '已锁定「' + label + '」')));
      tools.append(tool('trash', '删除这项（AI 不会再把同样的内容加回来）', () =>
        ctx.memEdit(row, {op:'clear', field:key}, '已删除「' + label + '」，可以撤销'), 'is-danger'));
    }
    if (history.length) {
      const on = mui.open.has(editKey);
      const h = button(String(history.length), () => { on ? mui.open.delete(editKey) : mui.open.add(editKey); refresh(ctx); },
        'icon-btn mem-tool mem-count' + (on ? ' is-on' : ''), {icon:'history', iconSize:14, title:(on ? '收起' : '查看') + '以前的说法（' + history.length + '）'});
      tools.append(h);
    }
    line.append(tools);
    return line;
  }
  function profileSection(row, ctx) {
    const data = ctx.mem.data;
    const doc = data.doc || {facts:{}, suggestions:[], items:{}};
    const facts = doc.facts || {};
    const known = data.fields.filter(k => facts[k]?.value).length;
    const box = section('采购需求档案', 'd-profile', U.pill('d-state' + (known >= 6 ? ' state-full' : ''), '已知 ' + known + ' / ' + data.fields.length));
    for (const [title, keys] of GROUPS) {
      const group = make('div', 'pf-group');
      group.append(make('h4', 'pf-title', title));
      for (const key of keys) group.append(factRow(row, key, facts[key], (doc.suggestions || []).filter(s => s.field === key), ctx));
      box.append(group);
    }
    const recs = doc.items?.recommend || [];
    if (recs.length) {
      const group = make('div', 'pf-group');
      group.append(make('h4', 'pf-title', '我方推荐（不是客户确认的需求）'));
      group.append(itemList(row, recs, ctx));
      box.append(group);
    }
    box.append(make('p', 'fine muted', '「客户说」是客户原话，「我方说」是我们说的，「AI 推测」没有原话依据，「人工」是你确认的、AI 不会改。' +
      '我方报价不会记成客户预算，我方推荐的车型不会记成客户需求，只是问价也不算确认购买。'));
    return box;
  }

  // —— 列表项：关注点、要求、承诺、资料、推荐 ——
  function itemList(row, items, ctx) {
    const list = make('ul', 'mem-items');
    for (const item of items.slice().reverse()) {
      const li = make('li', 'mem-item');
      li.append(make('span', 'mem-item-text', item.text));
      const src = srcTag(item, ctx.now);
      if (src) li.append(src);
      li.append(tool('x', '删除（AI 不会再把它加回来）', () => ctx.memEdit(row, {op:'delete', id:item.id}, '已删除，可以撤销'), 'is-danger'));
      list.append(li);
    }
    return list;
  }
  function addRow(row, key, label, payload, ctx, opts = {}) {
    if (mui.adding !== key) {
      return button(label, () => { mui.adding = key; refresh(ctx); }, 'btn btn-ghost btn-xs mem-add', {icon:'plus', iconSize:14});
    }
    return editor({choices:opts.choices, size:opts.size || 80, placeholder:opts.placeholder || '',
      onSave:async v => {
        if (!v) return ctx.toast('请填写内容。', 'error');
        if (await ctx.memEdit(row, payload(v), '已添加')) { mui.adding = ''; refresh(ctx); }
      },
      onCancel:() => { mui.adding = ''; refresh(ctx); }});
  }
  function pointsSection(row, ctx) {
    const data = ctx.mem.data;
    const items = data.doc?.items || {};
    const count = POINTS.reduce((n, k) => n + (items[k]?.length || 0), 0);
    const box = section('沟通要点', 'd-points', count ? U.pill('d-state', count + ' 条') : null);
    for (const kind of POINTS) {
      const group = make('div', 'pf-group');
      group.append(make('h4', 'pf-title', data.labels.items[kind]));
      if (items[kind]?.length) group.append(itemList(row, items[kind], ctx));
      group.append(addRow(row, 'item:' + kind, '添加', v => ({op:'add', kind, text:v}), ctx, {placeholder:'简短写一句'}));
      box.append(group);
    }
    return box;
  }

  // —— 历史报价：只记我方在聊天里真正发出的金额 ——
  function quotesSection(row, ctx) {
    const quotes = (ctx.mem.data.doc?.quotes || []).slice().sort((a, b) => (b.t || 0) - (a.t || 0));
    const box = section('历史报价', 'd-quotes', quotes.length ? U.pill('d-state', quotes.length + ' 次') : null);
    if (quotes.length) {
      const list = make('ul', 'mem-quotes');
      for (const q of quotes) {
        const li = make('li', 'mem-quote');
        const day = make('time', 'mem-day', shortDay(q.date, ctx.now) || '—');
        const what = make('div', 'mem-quote-main');
        what.append(make('strong', 'mem-price', q.price));
        if (q.item) what.append(make('span', '', q.item));
        if (q.terms) what.append(make('span', 'muted small', q.terms));
        li.append(day, what);
        if (q.source === 'manual') li.append(U.pill('src src-manual', '人工'));
        li.append(tool('x', '删除这笔报价', () => ctx.memEdit(row, {op:'delete', id:q.id}, '已删除，可以撤销'), 'is-danger'));
        list.append(li);
      }
      box.append(list);
    } else {
      box.append(make('p', 'muted small', '还没有记录到我方报价。AI 只记我们在聊天里真正发出的金额。'));
    }
    if (mui.adding === 'quote') {
      const form = make('div', 'mem-form');
      const field = (ph, size, type = 'text') => { const i = make('input', 'mem-input'); i.type = type; i.placeholder = ph; i.maxLength = size; return i; };
      const item = field('车型或项目，例如 HOWO 6x4 自卸', 80), price = field('金额和币种，例如 USD 38,500', 60),
        terms = field('条件，例如 FOB 青岛', 80), date = field('', 10, 'date');
      date.value = M.isoDay(ctx.now);
      const save = button('保存', async () => {
        if (!price.value.trim()) return ctx.toast('请填写报价金额。', 'error');
        if (await ctx.memEdit(row, {op:'add', kind:'quote', item:item.value.trim(), price:price.value.trim(),
          terms:terms.value.trim(), date:date.value}, '已记下这笔报价')) { mui.adding = ''; refresh(ctx); }
      }, 'btn btn-primary btn-xs');
      const cancel = button('取消', () => { mui.adding = ''; refresh(ctx); }, 'btn btn-ghost btn-xs');
      const actions = make('div', 'mem-editor-actions');
      actions.append(save, cancel);
      form.append(price, item, terms, date, actions);
      setTimeout(() => price.focus?.(), 0);
      box.append(form);
    } else {
      box.append(button('手动记一笔报价', () => { mui.adding = 'quote'; refresh(ctx); }, 'btn btn-ghost btn-xs mem-add', {icon:'plus', iconSize:14}));
    }
    return box;
  }

  // —— 关键沟通时间轴 ——
  function eventsSection(row, ctx) {
    const data = ctx.mem.data;
    const events = (data.doc?.events || []).slice().sort((a, b) => (b.t || 0) - (a.t || 0));
    const box = section('关键沟通时间轴', 'd-events', events.length ? U.pill('d-state', events.length + ' 件') : null);
    if (events.length) {
      const list = make('ol', 'mem-events');
      const shown = mui.allEvents ? events : events.slice(0, 10);
      for (const e of shown) {
        const li = make('li', 'mem-event kind-' + e.kind);
        li.append(make('time', 'mem-day', shortDay(e.date, ctx.now) || '—'));
        const body = make('div', 'mem-event-body');
        body.append(make('span', 'mem-kind', data.labels.events[e.kind] || '其他'), make('span', '', e.text));
        const who = e.source === 'manual' ? srcTag({source:'manual'}, ctx.now) :
          srcTag({source:e.source, date:''}, ctx.now);
        if (who) body.append(who);
        li.append(body, tool('x', '删除这件事', () => ctx.memEdit(row, {op:'delete', id:e.id}, '已删除，可以撤销'), 'is-danger'));
        list.append(li);
      }
      box.append(list);
      if (events.length > 10) {
        box.append(button(mui.allEvents ? '收起' : '显示全部 ' + events.length + ' 件', () => { mui.allEvents = !mui.allEvents; refresh(ctx); }, 'btn btn-ghost btn-xs'));
      }
    } else {
      box.append(make('p', 'muted small', '还没有记下关键节点。询价、报价、还价、付款、发货等会在分析时记进来。'));
    }
    box.append(addRow(row, 'event', '手动记一件事', v => ({op:'add', kind:'event', text:v, date:M.isoDay(ctx.now)}), ctx,
      {size:60, placeholder:'例如：客户说下周来工厂看车'}));
    return box;
  }

  // 成交阻碍：AI 从聊天里看到的，给你一键加入（你选的才算数）
  function blockerHints(row, ctx) {
    const items = ctx.mem?.data?.doc?.items?.blocker || [];
    const chosen = row.blockers || [];
    const hints = items.filter(x => !chosen.includes(x.text));
    if (!hints.length) return null;
    const box = make('div', 'mem-hints');
    box.append(make('span', 'muted small', 'AI 从聊天里看到：'));
    for (const h of hints) {
      const b = button(h.text, () => ctx.change(row, {blockers:[...chosen, h.text]}, '已记下「' + h.text + '」'),
        'choice is-hint', {icon:'plus', iconSize:12, title:(h.source === 'customer' ? '客户说过' : 'AI 推测') + (h.date ? '，' + h.date : '') + '。点一下加入'});
      box.append(b);
    }
    return box;
  }

  function memorySections(row, ctx) {
    const parts = [summarySection(row, ctx)];
    if (ctx.mem?.data) parts.push(...[profileSection(row, ctx), CRM.uses?.section(row, ctx)].filter(Boolean));
    return parts;
  }
  function memoryDetailSections(row, ctx) {
    if (!ctx.mem?.data) return [];
    return [quotesSection(row, ctx), pointsSection(row, ctx), eventsSection(row, ctx)];
  }

  // —— 顶栏「客户记忆」面板：初始化任务、开关、隐私说明 ——
  function renderMemoryPanel(root, ctx) {
    const info = ctx.memory || {};
    const job = info.job;
    const box = make('div', 'mem-panel-inner');
    const head = make('div', 'mem-panel-head');
    head.append(make('h2', '', '客户记忆'), button('', ctx.close, 'icon-btn', {icon:'x', aria:'关闭', title:'关闭（Esc）'}));
    box.append(head);

    const acc = make('p', 'mem-acc');
    if (info.account) {
      acc.append(icon('phone', 14), make('span', '', '当前 WhatsApp 账号：尾号 ' + (info.account.label || '未知')));
      acc.title = '记忆按 WhatsApp 账号分开存。只用号码的摘要区分账号，不存你的号码';
    } else {
      acc.classList.add('tone-warn');
      acc.append(icon('alert', 14), make('span', '', '还没识别到当前 WhatsApp 账号。请打开 WhatsApp 网页版，等聊天列表出来后点「立即同步」。'));
    }
    box.append(acc);

    // 开关
    const sw = make('div', 'mem-switch');
    const label = make('label', 'switch');
    const input = make('input');
    input.type = 'checkbox';
    input.checked = !!info.enabled;
    input.addEventListener('change', () => ctx.toggle(input.checked));
    label.append(input, make('span', 'switch-track'), make('span', 'switch-text', 'AI 记忆分析'));
    sw.append(label, make('p', 'muted small', '开着时，客户发来新消息，会把上次分析之后的新消息交给 AI，更新这位客户的记忆。关掉后不再发送任何聊天内容。' +
      (ctx.chatgpt ? '' : '（还没连接 AI）')));
    box.append(sw);

    // 初始化
    const init = make('section', 'mem-block');
    init.append(make('h3', '', '历史初始化'));
    const active = job && (job.state === 'running' || job.state === 'paused') && job.left > 0;
    if (job && (active || job.state === 'done' || job.state === 'cancelled')) init.append(jobView(job, ctx, active));
    if (!active) {
      init.append(make('p', 'muted small', '把客户的聊天历史读一遍，整理成长期记忆。只在你点「开始」后才会做，先做 A 类，再做 B 类、已报价和谈价格的客户。'));
      const seg = make('div', 'seg');
      for (const [key, text, title] of [['focus', '重点客户', 'A/B 类、已报价、谈价格、已下单和你关注的'], ['all', '全部客户', '最近 90 天有来信的全部客户']]) {
        seg.append(button(text, () => ctx.estimate(key), 'seg-btn' + (ctx.scope === key ? ' is-on' : ''), {pressed:ctx.scope === key, title}));
      }
      init.append(seg);
      const est = ctx.estimateResult;
      if (ctx.estimateLoading) init.append(make('p', 'muted small', '正在估算…'));
      else if (ctx.estimateError) init.append(make('p', 'tone-error small', ctx.estimateError));
      else if (est) {
        const p = make('div', 'mem-estimate');
        const skipped = [est.skipped?.done ? '已初始化过的 ' + est.skipped.done + ' 位' : '', est.skipped?.noai ? '设置了不分析的 ' + est.skipped.noai + ' 位' : '']
          .filter(Boolean).join('、');
        p.append(make('strong', '', est.count + ' 位客户'), make('span', 'muted small', skipped ? '（不含' + skipped + '）' : ''));
        if (est.count) {
          p.append(make('p', '', '预计 ' + est.calls[0] + '–' + est.calls[1] + ' 次 AI 调用（每位 1–' + (est.calls[2] / Math.max(1, est.count)) +
            ' 次），约 ' + est.minutes[0] + '–' + est.minutes[1] + ' 分钟。'));
          p.append(make('p', 'muted small', '每位读最近一年、最多 ' + est.max + ' 条消息，每次最多交 ' + est.batch + ' 条给 AI。额度用完会自动暂停。'));
        }
        init.append(p);
        const go = button('开始初始化', () => ctx.start(ctx.scope), 'btn btn-primary', {icon:'play'});
        go.disabled = !est.count || !info.enabled || !ctx.chatgpt || !info.account;
        if (!info.enabled) go.title = '请先打开「AI 记忆分析」';
        else if (!ctx.chatgpt) go.title = '请先连接 AI';
        init.append(go);
      }
    }
    box.append(init);

    const uses = CRM.uses?.panel(ctx);
    if (uses) box.append(uses);

    if (ctx.voice) box.append(voicePanel(ctx.voice, ctx));

    // 读不到的情况
    const limits = make('section', 'mem-block');
    limits.append(make('h3', '', '能读到多少'));
    const ul = make('ul', 'mem-bullets');
    for (const t of ['只能读到 WhatsApp 网页版在这台电脑上能载入的记录。读到最早一条会标「已读完历史」；没读完会写明原因，不会当成读完。',
      '图片、视频、文件只记「[图片]」这类标记；客户语音在本机转成文字后再学；还在解密的消息读不到内容。',
      '初始化时请保持看板和 WhatsApp 网页版开着。关掉看板会自动暂停，回来点「继续」。读历史只是让网页版载入更早的消息，不会打开聊天、不会标已读。']) {
      ul.append(make('li', '', t));
    }
    limits.append(ul);
    box.append(limits);

    // 发给 AI 的内容
    const privacy = make('section', 'mem-block');
    privacy.append(make('h3', '', '发给 AI 的内容'));
    const yes = make('ul', 'mem-bullets is-yes');
    for (const t of ['这位客户已保存的记忆（文字摘要、需求、报价、时间轴）', '新增的聊天文字：谁说的、日期、内容；客户语音只发转好的文字',
      '电话号码和邮箱会先换成 [号码]、[邮箱]']) yes.append(make('li', '', t));
    const no = make('ul', 'mem-bullets is-no');
    for (const t of ['不发客户名字、号码、头像', '不发图片、视频、音频和文件', '不替你发消息，不标已读']) no.append(make('li', '', t));
    privacy.append(yes, no, make('p', 'muted small', '记忆只存在这台电脑上（个人目录 .config/wa-translate-team/memory.sqlite3）。每位客户保留最近 15 个版本，可以撤销。单个客户可以在详情里设为「不做 AI 分析」或清除记忆。'));
    box.append(privacy);

    // 头像缓存
    if (CRM.avatars) {
      const av = make('section', 'mem-block');
      av.append(make('h3', '', '客户头像'));
      av.append(make('p', 'muted small', '头像只读你在 WhatsApp 网页版本来就能看到的（客户设了隐私的不读），缓存在这台电脑上 7 天，不交给 AI 或任何第三方。' +
        '换了头像的客户可以在详情里点头像，再点「重新读取」。'));
      const clearBtn = button('清除头像缓存', async () => {
        if (!confirm('清除这台电脑上缓存的所有客户头像？\n之后看板会在你看到客户时重新去 WhatsApp 网页版读。')) return;
        clearBtn.disabled = true;
        try {
          const n = await CRM.avatars.clear();
          ctx.toast?.('已清除 ' + n + ' 张头像缓存');
        } catch (err) {
          ctx.toast?.(err.message, 'error');
        } finally {
          clearBtn.disabled = false;
        }
      }, 'btn btn-sm', {icon:'trash'});
      av.append(clearBtn);
      box.append(av);
    }
    root.replaceChildren(box);
  }
  // 客户语音补学的总进度：自动进行，可以暂停、继续；读不到的列出时间和原因
  function voicePanel(v, ctx) {
    const box = make('section', 'mem-block');
    box.append(make('h3', '', '客户语音补学'));
    const job = make('div', 'mem-job' + (v.paused ? ' state-paused' : ''));
    const n = v.voices || {}, left = v.chats - v.scanned;
    const top = make('div', 'mem-job-top');
    top.append(make('strong', '', v.paused ? '已暂停' : v.blocked ? '暂时停下' : left || n.wait ? '自动进行中' : '都处理完了'),
      make('span', 'muted small', '已查 ' + v.scanned + ' / ' + v.chats + ' 位客户'));
    const bar = make('div', 'mem-progress'), fill = make('i');
    fill.style.width = Math.round(100 * v.scanned / Math.max(1, v.chats)) + '%';
    bar.append(fill);
    job.append(top, bar);
    const line = (cls, text) => job.append(make('p', cls, text));
    line('small', '发现语音 ' + (n.found || 0) + ' 条：复用转写 ' + (n.reused || 0) + '，新转写 ' + (n.made || 0) + '，已学入记忆 ' + (n.learned || 0) +
      '，待处理 ' + (n.wait || 0) + '，读不到 ' + (n.failed || 0) + (n.empty ? '，没听出内容 ' + n.empty : ''));
    const g = v.grades || {};
    line('small', '重评客户：升级 ' + (g.up || 0) + '，降级 ' + (g.down || 0) + '，维持 ' + (g.same || 0) + '，首次分级 ' + (g.first || 0) + '，待核实 ' +
      (g.review || 0) + '，没评成 ' + (v.retry || 0) + '，手动定级跳过 ' + (v.manual || 0));
    if (v.held) line('muted small', '另有 ' + v.held + ' 位还没回自动欢迎语，按现行规则不分级。');
    if (v.partial) line('muted small', v.partial + ' 位客户的聊天没翻到开头，稍后会再试。');
    if (v.outside) line('muted small', '另有 ' + v.outside + ' 个 90 天以前的单聊不在客户看板里，分不清是不是客户，没有读。');
    if (v.blocked && !v.paused) line('tone-warn small', v.blocked);
    if (v.error) line('tone-warn small', '上次学习没完成：' + v.error + '。转好的文字都在，稍后只重试学习。');
    const actions = make('div', 'd-actions');
    actions.append(v.paused ? button('继续', () => ctx.voiceOp({op:'resume'}, '继续补学客户语音'), 'btn btn-sm btn-primary', {icon:'play'})
      : button('暂停', () => ctx.voiceOp({op:'pause'}, '已暂停，正在做的这一条做完后停下'), 'btn btn-sm', {icon:'pause'}));
    if (n.failed || v.retry) actions.append(button('重试没成的', () => ctx.voiceOp({op:'retry'}, '下次同步时重试'), 'btn btn-sm', {icon:'refresh'}));
    if (n.failed || ctx.voiceProblems) actions.append(button(ctx.voiceProblems ? '收起清单' : '查看读不到的', ctx.toggleProblems, 'btn btn-sm btn-ghost'));
    job.append(actions);
    if (ctx.voiceProblems) {
      const list = make('ul', 'mem-failed');
      for (const x of ctx.voiceProblems.slice(0, 50)) {
        const li = make('li');
        li.append(make('strong', '', x.name || M.identity({id:x.chat, phone:x.chat.split('@')[0], name:''}).title),
          make('span', 'muted', M.stamp(x.t, Date.now()) + '：' + x.reason + (x.state === 'queued' ? '，还会再试' : '')));
        list.append(li);
      }
      if (ctx.voiceProblems.length > 50) list.append(make('li', 'muted', '还有 ' + (ctx.voiceProblems.length - 50) + ' 条…'));
      job.append(list);
    }
    box.append(job, make('p', 'muted small', 'WhatsApp 网页版开着时，会在每次同步后自动翻找以前漏掉的客户语音，在这台电脑上转成文字，再更新客户记忆和 AI 等级。' +
      '不打开聊天、不标已读、不标已播放、不发消息，音频不上传也不保存。'));
    return box;
  }
  function jobView(job, ctx, active) {
    const box = make('div', 'mem-job state-' + job.state);
    const top = make('div', 'mem-job-top');
    const scopeText = {one:'单个客户', focus:'重点客户', all:'全部客户'}[job.scope] || '';
    top.append(make('strong', '', scopeText + ' · ' + (JOB_STATE[job.state] || '')),
      make('span', 'muted small', job.done + ' / ' + job.total + ' 位'));
    box.append(top);
    const bar = make('div', 'mem-progress');
    const fill = make('i');
    fill.style.width = Math.round(100 * (job.done + job.failed.length) / Math.max(1, job.total)) + '%';
    bar.append(fill);
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuenow', String(job.done + job.failed.length));
    bar.setAttribute('aria-valuemax', String(job.total));
    box.append(bar);
    if (job.current) {
      box.append(make('p', 'small', (job.phase === 'analyzing' ? 'AI 正在整理：' : '正在读取聊天记录：') + (job.currentName || '一位客户')));
    }
    const facts = ['已用 ' + job.calls + ' 次 AI 调用'];
    if (active && job.left) facts.push('剩下 ' + job.left + ' 位，约 ' + job.estimate.calls + ' 次、' + job.estimate.minutes + ' 分钟');
    if (job.skipped) facts.push('跳过 ' + job.skipped + ' 位（已隐藏或设为不分析）');
    box.append(make('p', 'muted small', facts.join(' · ')));
    if (job.note) {
      const n = make('div', 'note-line tone-warn');
      n.append(icon('alert', 14), make('span', '', job.note));
      box.append(n);
    }
    const actions = make('div', 'd-actions');
    if (job.state === 'running') actions.append(button('暂停', ctx.pause, 'btn btn-sm', {icon:'pause', title:'正在做的这位做完后停下'}));
    if (job.state === 'paused' && job.left) actions.append(button('继续', ctx.resume, 'btn btn-sm btn-primary', {icon:'play'}));
    if (job.failed.length) actions.append(button('重试失败的 ' + job.failed.length + ' 位', ctx.retry, 'btn btn-sm', {icon:'refresh'}));
    if (active) actions.append(button('结束', () => { if (confirm('结束这次初始化？已经做完的客户记忆都会保留。')) ctx.cancel(); }, 'btn btn-sm btn-ghost'));
    if (actions.children.length) box.append(actions);
    if (job.failed.length) {
      const list = make('ul', 'mem-failed');
      for (const f of job.failed.slice(0, 20)) {
        const li = make('li');
        li.append(make('strong', '', f.name || M.identity({id:f.chat, phone:f.chat.split('@')[0], name:''}).title), make('span', 'muted', f.error));
        list.append(li);
      }
      if (job.failed.length > 20) list.append(make('li', 'muted', '还有 ' + (job.failed.length - 20) + ' 位…'));
      box.append(list);
    }
    return box;
  }
  function jobBadge(job) {
    if (!job || !(job.state === 'running' || job.state === 'paused') || !job.left) return '';
    return (job.state === 'paused' ? '已暂停 ' : '初始化 ') + job.done + '/' + job.total;
  }

  CRM.memory = {summarySection, profileSection, quotesSection, pointsSection, eventsSection, blockerHints,
    memorySections, memoryDetailSections, renderMemoryPanel, jobBadge, status, coverage, mui,
    helpers:{section, srcTag, tool, editor, shortDay}};
})();
