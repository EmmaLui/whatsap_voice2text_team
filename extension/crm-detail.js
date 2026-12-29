// 客户看板右侧的客户详情：先告诉你下一步做什么，再看长期记忆（需求档案、报价、要点、时间轴）、跟进和备注。
// 只改看板里的资料（/crm/update、/crm/memory/edit），不发消息、不改 WhatsApp 的已读状态。
(() => {
  const CRM = globalThis.CRM;
  const M = CRM.model, U = CRM.ui;
  const {make, button, icon} = U;

  function section(title, cls, extra) {
    const box = make('section', 'd-sec ' + cls);
    const head = make('div', 'd-sec-head');
    head.append(make('h3', '', title));
    if (extra) head.append(extra);
    box.append(head);
    return box;
  }
  const kv = (label, value, cls = '') => {
    const item = make('div', 'kv ' + cls);
    item.append(make('dt', '', label));
    const dd = make('dd');
    if (value instanceof Node) dd.append(value); else dd.textContent = value;
    item.append(dd);
    return item;
  };

  // —— 头部：是谁 ——
  function identityBlock(row, ctx) {
    const id = M.identity(row);
    const box = make('section', 'd-id');
    const top = make('div', 'd-id-top');
    top.append(U.avatar(row, 'xl', {flag:true, preview:true}));
    const names = make('div', 'd-names');
    const title = make('h2', 'd-title', id.title);
    title.title = id.title;
    names.append(title);
    const phone = make('div', 'd-phone');
    if (!id.isPhone && id.phoneText) phone.append(make('span', 'mono', id.phoneText));
    if (id.phoneText) {
      const copy = button('复制号码', () => U.copyText(M.digitsOf(row.phone), copy), 'btn btn-ghost btn-xs', {icon:'copy', iconSize:14});
      phone.append(copy);
    }
    if (row.saved) phone.append(U.pill('tag', '已存通讯录', '这个号码已经存在你的手机通讯录'));
    names.append(phone);
    top.append(names, U.starButton(row, ctx.toggleStar, 18));
    box.append(top);

    const meta = make('div', 'd-meta');
    meta.append(U.gradeBadge(row, 'lg'));
    const stage = U.stageChip(M.stageOf(row), '未识别阶段');
    meta.append(stage);
    if (row.country) {
      const c = make('span', 'd-country');
      c.append(icon('globe', 14), make('span', '', row.country));
      c.title = '按号码区号判断的国家，不一定是目的国';
      meta.append(c);
    }
    const local = U.localTag(row, ctx.now, {prefix:'当地 '});
    if (local) meta.append(local);
    if (row.src === 'fb') {
      const ad = make('span', 'tag tag-ad');
      ad.append(icon('megaphone', 12), make('span', '', 'Facebook 广告'));
      meta.append(ad);
    }
    if (row.unread) meta.append(U.pill('tag tag-unread', '未读 ' + row.unread));
    box.append(meta);

    // 一句话记忆：优先你的备注，其次 AI 记忆摘要，再其次已有分析拼出来的事实；都没有就不写
    const mem = M.memory(row);
    if (mem.note || mem.summary || mem.sentence) {
      const m = make('div', 'd-memory');
      m.append(icon(mem.note ? 'note' : 'sparkles', 14));
      const text = make('p', '', mem.note || mem.summary || mem.sentence);
      m.title = mem.note ? '来自你的销售备注' : mem.summary ? 'AI 客户记忆的一句话摘要' : '根据已有分析整理，不含推测';
      m.append(text);
      box.append(m);
    }
    return box;
  }

  function staleNote() {
    const n = make('div', 'note-line tone-warn');
    n.append(icon('alert', 14), make('span', '', '待更新：有新转好的客户语音还没算进来，这条建议是之前的。'));
    return n;
  }
  // —— 下一步该做什么 ——
  function nextBlock(row, ctx) {
    const step = M.nextStep(row, ctx.now, ctx.intervals);
    const box = make('section', 'd-next tone-' + step.kind);
    const head = make('div', 'd-next-head');
    head.append(make('span', 'd-kicker', '下一步'), U.statusLine(M.statusInfo(row, ctx.now, ctx.intervals)));
    box.append(head, make('p', 'd-next-who', step.who), make('p', 'd-next-detail muted', step.detail));
    const advice = row.noai ? '' : row.mem?.next;
    if (advice) {
      const a = make('p', 'd-advice');
      a.append(icon('sparkles', 14), make('span', '', 'AI 建议：' + advice));
      a.title = '根据这位客户的长期记忆给的建议，只供参考';
      box.append(a);
    }
    const question = row.ai?.question;
    if (question) {
      const q = make('div', 'd-question');
      const qh = make('div', 'd-question-head');
      qh.append(make('span', '', 'AI 建议下一句问'));
      const copy = button('复制', () => U.copyText(question, copy), 'btn btn-ghost btn-xs', {icon:'copy', iconSize:14,
        title:'复制到剪贴板，到聊天里自己粘贴发送（看板不会替你发）'});
      qh.append(copy);
      q.append(qh);
      if (row.voice?.stale) q.append(staleNote());
      q.append(make('p', 'd-question-text', question));
      box.append(q);
    }
    const actions = make('div', 'd-actions');
    actions.append(button('打开聊天', () => ctx.openChat(row), 'btn btn-primary', {icon:'chat'}));
    if (row.bucket === 'reply') {
      actions.append(button('本轮已处理', () => ctx.markHandled(row), 'btn', {icon:'checkCircle',
        title:'客户只回了 OK / Thanks 这类话，不需要再回。只改看板：不发消息、不改已读；客户再来新消息会自动回到「等我回复」'}));
    } else if (row.handled) {
      actions.append(button(row.courtesy ? '还是要回' : '撤销本轮已处理', () => ctx.change(row, {handled:null}, '已撤销，客户回到「等我回复」'), 'btn btn-ghost', {icon:'undo'}));
    }
    box.append(actions);
    return box;
  }

  // —— 采购需求（客户原话里提到的；没提到的写「待确认」）——
  function needBlock(row) {
    const need = M.needInfo(row);
    const stateText = {unscored:'尚未分析', analyzing:'分析中', failed:'打分失败', empty:'暂未提取到需求',
      partial:'已知部分需求', full:'主要需求已知'}[need.state];
    const box = section('采购需求', 'd-need', U.pill('d-state state-' + need.state, stateText));
    const grid = make('dl', 'kv-grid');
    for (const key of M.FIELD_ORDER) {
      const value = need.fields[key];
      const v = value ? value : make('span', 'pending', need.state === 'unscored' || need.state === 'analyzing' ? '—' : '待确认');
      grid.append(kv(M.FIELD_LABELS[key], v, value ? '' : 'is-missing'));
    }
    box.append(grid);
    box.append(make('p', 'fine muted', '只摘客户自己说过的内容；我们推荐的车型和报价不算客户需求。'));
    return box;
  }

  // —— AI 分析 ——
  function aiBlock(row, ctx) {
    const ai = row.ai || {};
    const box = section('AI 分析', 'd-ai');
    if (row.aiStale) {
      const warn = make('div', 'note-line tone-warn');
      warn.append(icon('alert', 14), make('span', '', '分析之后客户又来了新消息，判断可能过时，开着 AI 打分会自动更新'));
      box.append(warn);
    }
    if (row.scoring === 'working' || row.scoring === 'queued') {
      const busy = make('div', 'note-line');
      busy.append(icon('refresh', 14), make('span', '', row.scoring === 'working' ? 'AI 正在分析…' : '已排队，等下次同步时分析'));
      box.append(busy);
    } else if (row.scoring === 'error') {
      const err = make('div', 'note-line tone-error');
      err.append(icon('alert', 14), make('span', '', '打分失败：' + (row.error || '原因未知') + '。稍后会自动重试，也可以点「重新打分」。'));
      box.append(err);
    }
    if (row.review) {
      const warn = make('div', 'note-line tone-warn');
      warn.append(icon('alert', 14), make('span', '', '待核实，等级还没按新规则重评：' + row.review));
      box.append(warn);
    }
    if (ai.at || ai.lead) {
      const dl = make('dl', 'kv-list');
      dl.append(kv('AI 等级', ai.grade ? ai.grade + ' 类' + (row.manual && row.manual !== ai.grade ? '（你改成了 ' + row.manual + ' 类）' : '') : '—'));
      dl.append(kv('阶段', ai.stage || '未识别'));
      if (ai.reason) dl.append(kv('评级依据', ai.reason));
      const lead = ai.lead;
      leadRows(dl, row);
      dl.append(kv('分析时间', M.stamp(lead?.at || ai.at, ctx.now)));
      box.append(dl);
    } else if (row.scoring !== 'error') {
      box.append(make('p', 'muted', row.scoring ? '' : '还没分析过。客户发来新消息、并且开着 AI 打分时会自动分析；也可以点下面的「重新打分」。'));
    }
    return box;
  }

  const leadRows = (dl, row) => {
    const lead = row.ai?.lead;
    if (lead?.outcome === 'nontarget') dl.append(kv('客户类型', '非目标客户，不计入 A/B/C'));
    if (!lead?.scores) return;
    if (row.priority) dl.append(kv('优先级', 'B 类优先跟进'));
    dl.append(kv('实力判断', lead.capacity || '资金未知'));
    dl.append(kv('距离定金的障碍', lead.blockers?.length ? lead.blockers.join('；') : '没有记录'));
    if (lead.askZh) dl.append(kv('下一步该问什么', lead.askZh));
    dl.append(kv('五项分数', '共 ' + lead.total + ' 分：' + [['capacity', '实力', 30], ['intent', '意愿', 25], ['timing', '时间', 20],
      ['need', '需求', 15], ['authority', '决策权', 10]].map(([k, label, max]) => label + ' ' +
      (lead.scores[k] ? lead.scores[k] + '/' + max : '未知')).join('，')));
    const said = (lead.evidence || []).slice(0, 5).map(e => (e.voice ? '客户语音转写' : '') + '「' + e.quote + '」').join(' ');
    if (said) dl.append(kv('客户原话', said));
    if (lead.dnc) dl.append(kv('勿扰', '客户要求不要再联系'));
  };
  // —— 分级依据：为什么是这个等级；语音补学后等级为什么变（或没变）——
  const KIND = {up:'升级', down:'降级', same:'维持', first:'首次分级', review:'待核实，保留原等级'};
  function leadBlock(row, ctx) {
    const ai = row.ai || {}, lead = ai.lead, log = row.change;
    if (!lead && !row.review && !log) return null;
    const box = section('分级依据', 'd-lead', row.manual ? U.pill('d-state', '你手动定的 ' + row.manual + ' 类') : null);
    if (row.review) {
      const warn = make('div', 'note-line tone-warn');
      warn.append(icon('alert', 14), make('span', '', (/未完成/.test(row.review) ? '' : '待核实，先保留原等级：') + row.review));
      box.append(warn);
    }
    const dl = make('dl', 'kv-list');
    if (lead) {
      dl.append(kv('AI 等级', ai.grade ? ai.grade + ' 类' : '未打分'));
      if (ai.reason) dl.append(kv('评级依据', ai.reason));
      leadRows(dl, row);
      dl.append(kv('评级时间', M.stamp(lead.at, ctx.now)));
    }
    if (log) {
      dl.append(kv('语音补学后重评', (KIND[log.kind] || '') + '：' + (log.from || '未打分') + ' → ' + (log.to || '未打分') + '，' + M.stamp(log.at, ctx.now)));
      if (log.voices?.length) dl.append(kv('依据的语音', log.voices.slice(-3).map(t => M.stamp(t, ctx.now)).join('、') + ' 发来'));
      if (log.why && log.why !== ai.reason) dl.append(kv('原因', log.why));
    }
    box.append(dl);
    return box;
  }

  // —— 客户语音：每条转成了什么、学没学进记忆，读不到的写明原因 ——
  const vui = {chat:'', edit:'', all:false};
  function voiceState(v, now) {
    if (v.state === 'gone') return ['读不到：' + (v.reason || '原因未知'), 'tone-warn'];
    if (v.state === 'empty') return ['没有听出说话内容', ''];
    if (v.state === 'queued') return [v.reason ? v.reason + (v.next > now ? '，' + M.stamp(v.next, now) + ' 再试' : '，等待重试') : '等待转文字', ''];
    return [v.learned ? (v.unsure ? '已学入记忆，听写不确定' : '已学入记忆') : '已转文字，等待学习', v.unsure ? 'tone-warn' : ''];
  }
  function voiceBlock(row, ctx) {
    const count = row.voice;
    if (!count?.found) return null;
    if (vui.chat !== row.id) Object.assign(vui, {chat:row.id, edit:'', all:false});
    const box = section('客户语音', 'd-voice', U.pill('d-state', count.found + ' 条，学入 ' + count.learned + ' 条'));
    const words = [['复用转写', count.reused], ['新转写', count.made], ['待处理', count.wait], ['读不到', count.failed], ['没听出内容', count.empty]]
      .filter(([, n]) => n).map(([label, n]) => label + ' ' + n).join(' · ');
    box.append(make('p', 'muted small', words));
    if (count.error) {
      const n = make('div', 'note-line tone-warn');
      n.append(icon('alert', 14), make('span', '', '上次没做完：' + count.error + '。转好的文字都在，稍后只重试这一步。'));
      box.append(n);
    }
    const data = ctx.voice?.data;
    if (!data) {
      box.append(make('p', 'muted small', ctx.voice?.error ? '读不到明细：' + ctx.voice.error : '正在读取…'));
      return box;
    }
    const list = make('ul', 'mem-items');
    const shown = vui.all ? data.voices : data.voices.slice(0, 5);
    for (const v of shown) {
      const li = make('li', 'mem-item d-voice-item');
      const [text, tone] = voiceState(v, ctx.now);
      li.append(make('span', 'src', M.stamp(v.t, ctx.now) + (v.sec ? ' · ' + v.sec + ' 秒' : '')), make('span', 'small ' + (tone || 'muted'), text));
      if (vui.edit === v.id) {
        const input = make('textarea', 'mem-input');
        input.rows = 3;
        input.value = v.text;
        li.append(input, button('保存', async () => {
          if (!input.value.trim()) return ctx.toast('请填写更正后的文字。', 'error');
          vui.edit = '';
          await ctx.voiceOp({op:'fix', chat:row.id, id:v.id, text:input.value.trim()}, '已更正，会按新文字重新学习');
        }, 'btn btn-xs btn-primary'), button('取消', () => { vui.edit = ''; ctx.refresh(); }, 'btn btn-xs btn-ghost'));
      } else {
        if (v.text) li.append(make('p', 'mem-item-text', v.text));
        if (v.fixes?.length) {
          const did = v.fixes.filter(f => f.applied), guess = v.fixes.filter(f => !f.applied);
          const say = list => list.map(f => '「' + f.from + '」→「' + f.to + '」').join('，');
          if (did.length) li.append(make('p', 'mem-item-text muted small', 'AI 结合上文纠正：' + say(did)), make('p', 'mem-item-text muted small', '原始转写：' + v.raw));
          if (guess.length) li.append(make('p', 'mem-item-text tone-warn small', '可能听错，没有改：' + say(guess)));
          if (did.length) li.append(button('改回原文', () => ctx.voiceOp({op:'fix', chat:row.id, id:v.id, text:v.raw}, '已改回原文，会重新学习'), 'btn btn-xs btn-ghost'));
        }
        if (v.unsure && v.text) li.append(button('核对无误', () => ctx.voiceOp({op:'fix', chat:row.id, id:v.id, text:v.text}, '已确认，会按这段文字重新学习'), 'btn btn-xs btn-ghost'));
        li.append(button('', () => { vui.edit = v.id; ctx.refresh(); }, 'icon-btn mem-tool', {icon:'edit', iconSize:14,
          aria:'更正这条转写', title:'听错了就改成你听到的内容，客户记忆会按更正后的重新整理'}));
      }
      list.append(li);
    }
    box.append(list);
    if (data.voices.length > 5) box.append(button(vui.all ? '收起' : '查看全部 ' + data.voices.length + ' 条', () => { vui.all = !vui.all; ctx.refresh(); }, 'btn btn-xs btn-ghost'));
    if (count.failed) box.append(button('重试读不到的', () => ctx.voiceOp({op:'retry', chat:row.id}, '下次同步时重试'), 'btn btn-xs', {icon:'refresh'}));
    const scan = data.scan;
    if (scan && scan.reason !== 'start') box.append(make('p', 'fine muted', '这位客户的聊天没能翻到开头，更早的语音可能还没找到。'));
    else if (scan && scan.complete !== true) box.append(make('p', 'fine muted', '已翻到网页版能读到的最早记录；手机上如果还有更早的，同步过来后会自动补查。'));
    return box;
  }

  // —— 成交阻碍（你自己选，AI 不替你下结论）——
  function blockerBlock(row, ctx) {
    const current = row.blockers || [];
    const box = section('成交阻碍', 'd-block', current.length ? U.pill('d-state', '已选 ' + current.length) : null);
    const chips = make('div', 'choice-chips');
    for (const name of ctx.blockers) {
      const on = current.includes(name);
      const b = button(name, () => {
        const next = on ? current.filter(x => x !== name) : [...current, name];
        ctx.change(row, {blockers:next}, on ? '已去掉「' + name + '」' : '已记下「' + name + '」');
      }, 'choice' + (on ? ' is-on' : ''), {pressed:on, icon:on ? 'check' : ''});
      chips.append(b);
    }
    box.append(chips);
    const hints = CRM.memory?.blockerHints(row, ctx);
    if (hints) box.append(hints);
    box.append(make('p', 'fine muted', '你判断客户卡在哪里。可多选，只存在看板里。AI 看到的只作提示，点了才算。'));
    return box;
  }

  // —— 跟进管理 ——
  function followBlock(row, ctx) {
    const box = section('跟进管理', 'd-follow');
    const now = ctx.now;
    const plan = make('div', 'd-plan');
    const when = row.bucket === 'reply' ? '先回复客户；回复后按 ' + M.ruleText(row, ctx.intervals) :
      M.dayLabel(row.due, now) + '（' + M.isoDay(row.due) + '）';
    const why = row.reason === 'date' ? '你预约的日期' : row.bucket === 'reply' ? '' : M.ruleText(row, ctx.intervals);
    plan.append(make('span', 'muted', '下次跟进'), make('strong', '', when));
    if (why) plan.append(make('span', 'muted small', why));
    box.append(plan);

    let alsoHandled = false;
    const apply = iso => {
      const fields = {next:iso};
      if (alsoHandled && row.bucket === 'reply') fields.handled = row.lastIn;
      ctx.change(row, fields, '已预约 ' + iso + ' 跟进' + (fields.handled ? '，本轮已处理' : ''));
    };
    const presets = make('div', 'presets');
    for (const p of M.quickDates(now)) {
      const on = row.next === p.iso;
      presets.append(button(p.label, () => apply(p.iso), 'preset' + (on ? ' is-on' : ''), {title:p.iso, pressed:on}));
    }
    const custom = make('input', 'date-input');
    custom.type = 'date';
    custom.min = M.isoDay(now);
    custom.value = row.next || '';
    custom.setAttribute('aria-label', '自定义跟进日期');
    custom.title = '自定义日期';
    custom.addEventListener('change', () => { if (custom.value) apply(custom.value); });
    presets.append(custom);
    box.append(presets);
    if (row.bucket === 'reply') {
      const label = make('label', 'check');
      const input = make('input');
      input.type = 'checkbox';
      input.addEventListener('change', () => { alsoHandled = input.checked; });
      label.append(input, make('span', '', '预约后同时结束本轮等待（客户这轮不需要再回）'));
      box.append(label);
    }
    if (row.next) {
      box.append(button('清除预约，按等级节奏跟进', () => ctx.change(row, {next:null}, '已清除预约'), 'btn btn-ghost btn-sm', {icon:'x'}));
    }
    box.append(make('p', 'fine muted', '你预约的日期在你下次联系客户后自动失效，之后回到按等级节奏。'));
    return box;
  }

  // —— 销售备注（没保存的内容在自动刷新时不会丢）——
  function noteBlock(row, ctx) {
    const status = make('span', 'd-state');
    const box = section('销售备注', 'd-note', status);
    const area = make('textarea', 'note-area');
    area.maxLength = 1000;
    area.rows = 4;
    area.placeholder = '客户背景、谈到哪了、要注意什么…（只存在这台电脑上）';
    const draft = ctx.drafts.get(row.id);
    area.value = draft !== undefined ? draft : row.note || '';
    const save = button('保存备注', async () => {
      save.disabled = true;
      const ok = await ctx.change(row, {note:area.value}, '备注已保存');
      // 保存成功后页面已经按新数据重画；这里把旧的这份也对齐，免得把草稿又记回去
      if (ok) { row.note = area.value.trim(); ctx.drafts.delete(row.id); }
      save.disabled = false;
      sync();
    }, 'btn btn-sm', {icon:'check'});
    const count = make('span', 'muted small');
    function sync() {
      // 服务那边会去掉首尾空白，比较时也去掉
      const dirty = area.value.trim() !== (row.note || '').trim();
      if (dirty) ctx.drafts.set(row.id, area.value); else ctx.drafts.delete(row.id);
      status.textContent = dirty ? '未保存' : row.note ? '已保存' : '';
      status.className = 'd-state' + (dirty ? ' is-dirty' : '');
      save.disabled = !dirty;
      count.textContent = area.value.length + ' / 1000';
    }
    area.addEventListener('input', sync);
    area.addEventListener('keydown', e => { if (e.key === 's' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (!save.disabled) save.click(); } });
    const foot = make('div', 'note-foot');
    foot.append(count, save);
    box.append(area, foot);
    sync();
    return box;
  }

  // —— 时间线：只列已有的时间，不补不编 ——
  function timelineBlock(row, ctx) {
    const box = section('往来时间', 'd-time');
    const events = [];
    if (row.first) events.push([row.first, '最近 90 天第一次往来', 'history']);
    if (row.lastIn) events.push([row.lastIn, '客户最后来信', 'inbox']);
    if (row.lastOut) events.push([row.lastOut, '你最后发消息', 'arrowUpRight']);
    if (row.ai?.at) events.push([row.ai.at, 'AI 记忆最近更新' + (row.ai.stage ? '：' + row.ai.stage : ''), 'sparkles']);
    events.sort((a, b) => b[0] - a[0]);
    const list = make('ol', 'timeline');
    if (row.bucket !== 'reply') {
      const due = make('li', 'tl-item is-future');
      due.append(icon('calendar', 14), make('span', 'tl-text', '计划跟进' + (row.reason === 'date' ? '（你预约的）' : '')),
        make('time', 'muted', M.dayLabel(row.due, ctx.now) + ' ' + M.clock(row.due)));
      list.append(due);
    }
    for (const [ms, text, iconName] of events) {
      const li = make('li', 'tl-item');
      li.append(icon(iconName, 14), make('span', 'tl-text', text), make('time', 'muted', M.stamp(ms, ctx.now)));
      li.title = new Date(ms).toLocaleString('zh-CN');
      list.append(li);
    }
    box.append(list);
    return box;
  }

  // —— 不常用的操作 ——
  // —— 询盘记录：第一次是哪天、怎么来的、首日质量和现在的质量；可以手动确认、改日期、排除、改质量 ——
  const INQ_TYPE = {inquiry:'新增询盘', call:'仅来电', outbound:'我方主动开发', old:'老客户', unverified:'首次日期待核实',
    excluded:'已排除，不算进统计', none:'还没有往来'};
  const INQ_LEVEL = {high:'高质量询盘', normal:'普通询盘', shallow:'浅层线索', pending:'待分析'};
  const INQ_SOURCE = {fb:'Facebook 广告', ig:'Instagram 广告', ad:'广告', organic:'自然询盘', call:'来电', outbound:'我方主动开发'};
  const bjText = t => {
    if (!t) return '';
    const d = new Date(t + 8 * M.HOUR);
    const p = n => String(n).padStart(2, '0');
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
  };
  function inqLevel(q, which, row, ctx, locked) {
    const line = make('div', 'inq-q');
    const badge = make('span', 'qb qb-' + (q?.level || 'none'));
    badge.append(make('i', 'qb-dot'), make('span', '', q ? INQ_LEVEL[q.level] : '—'));
    if (locked) badge.append(icon('lock', 11));
    line.append(badge);
    if (q?.reason) {
      const why = make('span', 'muted small', q.reason);
      line.append(why);
    }
    const src = q ? {manual:'你手动定的', ai:'AI 判断', rule:'按关键词判断'}[q.source] || '' : '';
    const when = q?.t ? '依据 ' + bjText(q.t) + ' 的消息' : '';
    if (src || when) line.append(make('span', 'fine muted', [src, when].filter(Boolean).join(' · ')));
    const sel = make('select', 'select select-sm');
    sel.setAttribute('aria-label', which === 'first' ? '手动改首日质量' : '手动改当前质量');
    for (const [k, text] of [['', locked ? '恢复自动判断' : '手动改…'], ['high', '高质量询盘'], ['normal', '普通询盘'],
      ['shallow', '浅层线索'], ['pending', '待分析']]) {
      const o = make('option', '', text); o.value = k; sel.append(o);
    }
    sel.value = '';
    sel.addEventListener('change', () => {
      const level = sel.value || null;
      if (!level && !locked) return;
      ctx.inqEdit(row, {op:'quality', which, level}, level ? '已手动设为' + INQ_LEVEL[level] + '并锁定' : '已恢复自动判断');
    });
    line.append(sel);
    return line;
  }
  function inquiryBlock(row, ctx) {
    const inq = row.inq;
    if (!inq || !ctx.inqEdit) return null;
    const type = inq.type || '';
    const head = U.pill('d-state inq-type inq-type-' + (type || 'none'), INQ_TYPE[type] || '还没核对');
    const box = section('询盘记录', 'd-inq', head);
    const list = make('dl', 'kv-list');
    if (inq.t) list.append(kv(type === 'call' ? '第一次来电' : type === 'outbound' ? '我方第一次联系后客户首次回复' : '首次来信',
      bjText(inq.t) + '（北京时间）' + (inq.manual?.t ? ' · 你改过' : '')));
    if (inq.src) list.append(kv('来源', INQ_SOURCE[inq.src] || inq.src));
    if (inq.evidence || inq.note) list.append(kv(inq.evidence ? '依据' : '说明', inq.evidence || inq.note));
    if (!type) list.append(kv('状态', '同步时会在本机核对这位客户是从哪天开始联系的（不调用 AI）'));
    box.append(list);
    if (type === 'inquiry' || (type === 'unverified' && inq.first) || inq.locked?.first) {
      box.append(make('div', 'inq-q-label muted small', '首日询盘质量（首次来信那天客户说了什么，之后不变）'));
      box.append(inqLevel(inq.first, 'first', row, ctx, inq.locked?.first));
      const now = inq.now;
      if (now && (now.level !== inq.first?.level || inq.locked?.now)) {
        box.append(make('div', 'inq-q-label muted small', '当前询盘质量（之后的聊天里有了更具体的需求）'));
        box.append(inqLevel(now, 'now', row, ctx, inq.locked?.now));
      }
    }
    const actions = make('div', 'd-actions inq-actions');
    const status = inq.manual?.status || '';
    if (status !== 'new' && ['unverified', 'old', ''].includes(type)) {
      actions.append(button('确认是新客户', () => ctx.inqEdit(row, {op:'status', value:'new'}, '已确认是新客户'), 'btn btn-sm', {icon:'check'}));
    }
    if (status !== 'old' && ['inquiry', 'call', 'outbound', 'unverified'].includes(type)) {
      actions.append(button('其实是老客户', () => ctx.inqEdit(row, {op:'status', value:'old'}, '已标为老客户，不算新增'), 'btn btn-ghost btn-sm'));
    }
    if (status !== 'excluded' && type !== 'excluded') {
      actions.append(button('不算进统计', () => ctx.inqEdit(row, {op:'status', value:'excluded'}, '已排除，不算进询盘统计'), 'btn btn-ghost btn-sm',
        {icon:'eyeOff', title:'比如同事、货代、供应商、测试号'}));
    }
    if (status) {
      actions.append(button('恢复自动判断', () => ctx.inqEdit(row, {op:'status', value:null}, '已恢复自动判断'), 'btn btn-ghost btn-sm', {icon:'undo'}));
    }
    const day = make('input', 'date-input');
    day.type = 'date';
    if (ctx.today) day.max = ctx.today;
    day.value = inq.day || '';
    day.setAttribute('aria-label', '改首次询盘日期');
    day.title = '改首次询盘日期（北京时间）';
    day.addEventListener('change', () => {
      if (day.value) ctx.inqEdit(row, {op:'day', value:day.value}, '首次询盘日期改为 ' + day.value);
    });
    const dayWrap = make('label', 'inq-day');
    dayWrap.append(make('span', 'muted small', '首次日期'), day);
    actions.append(dayWrap);
    if (inq.manual?.t) actions.append(button('恢复自动日期', () => ctx.inqEdit(row, {op:'day', value:null}, '已恢复自动日期'), 'btn btn-ghost btn-xs'));
    actions.append(button('重新核对', () => ctx.inqEdit(row, {op:'recheck'}, '下次同步时重新在本机核对这位客户的聊天开头'), 'btn btn-ghost btn-xs',
      {icon:'refresh', title:'下次同步时重新往前读这位客户的聊天，找第一次来信的日子'}));
    box.append(actions);
    if (inq.edits) box.append(make('p', 'fine muted', '改过 ' + inq.edits + ' 次。手动改的内容 AI 和自动核对都不会再改。'));
    return box;
  }

  function moreBlock(row, ctx) {
    const box = section('等级和其他操作', 'd-more');
    const line = make('div', 'd-grade-set');
    line.append(make('span', 'muted', '手动定等级'));
    const seg = make('div', 'seg');
    for (const g of ['A', 'B', 'C']) {
      const on = row.manual === g;
      seg.append(button(g, () => ctx.change(row, {grade:on ? null : g}, on ? '已恢复 AI 评级' : '已手动设为 ' + g + ' 类'),
        'seg-btn grade-chip-' + g + (on ? ' is-on' : ''), {pressed:on, title:on ? '再点一次恢复 AI 评级' : '手动设为 ' + g + ' 类，AI 不会再改'}));
    }
    line.append(seg);
    if (row.manual) line.append(button('恢复 AI 评级', () => ctx.change(row, {grade:null}, '已恢复 AI 评级'), 'btn btn-ghost btn-sm', {icon:'undo'}));
    box.append(line);
    const actions = make('div', 'd-actions');
    actions.append(button('不是客户，隐藏', () => {
      if (confirm('把「' + M.identity(row).title + '」标记为不是客户？\n只是从看板里隐藏，不会删除聊天，以后可以在「全部客户」底部恢复。')) {
        ctx.change(row, {hidden:true}, '已隐藏，可在「全部客户」底部恢复');
        ctx.close();
      }
    }, 'btn btn-sm btn-quiet', {icon:'eyeOff'}));
    box.append(actions);
    return box;
  }

  function renderDetail(root, row, ctx) {
    const sameRow = root.dataset.shown === row.id;
    const scroller = root.querySelector?.('.detail');
    const scrollTop = sameRow && scroller ? scroller.scrollTop : 0;
    root.dataset.shown = row.id;
    const box = make('div', 'detail');
    const bar = make('div', 'd-bar');
    const pos = make('span', 'muted small', ctx.position >= 0 ? (ctx.position + 1) + ' / ' + ctx.total : '');
    const nav = make('div', 'd-nav');
    nav.append(button('', ctx.prev, 'icon-btn', {icon:'chevronDown', aria:'上一位客户', title:'上一位（↑ 或 K）'}),
      button('', ctx.next, 'icon-btn', {icon:'chevronDown', aria:'下一位客户', title:'下一位（↓ 或 J）'}),
      button('', ctx.close, 'icon-btn', {icon:'x', aria:'关闭详情', title:'关闭（Esc）'}));
    nav.children[0].classList.add('flip');
    bar.append(make('span', 'd-bar-title', '客户详情'), pos, nav);
    const memory = CRM.memory;
    // 记忆还没读到时先显示看板里已有的需求，读到后换成完整的采购需求档案
    const top = memory ? memory.memorySections(row, ctx) : [aiBlock(row, ctx)];
    if (!ctx.mem?.data) top.splice(1, 0, needBlock(row));
    top.unshift(...[memory && leadBlock(row, ctx)].filter(Boolean));
    top.push(...[voiceBlock(row, ctx)].filter(Boolean));
    // 1.22.0：双方约定、意向分、报价（crm-wb-views.js），放在「下一步」后面
    const wbBlocks = ctx.wbSections ? ctx.wbSections(row) : [];
    box.append(bar, identityBlock(row, ctx), nextBlock(row, ctx), ...wbBlocks, ...top, blockerBlock(row, ctx),
      ...(memory ? memory.memoryDetailSections(row, ctx) : []), followBlock(row, ctx), noteBlock(row, ctx),
      timelineBlock(row, ctx), ...[inquiryBlock(row, ctx)].filter(Boolean), moreBlock(row, ctx));
    root.replaceChildren(box);
    if (scrollTop) box.scrollTop = scrollTop;
  }

  function renderDetailEmpty(root, ctx) {
    root.dataset.shown = '';
    const box = make('div', 'detail detail-empty');
    const inner = make('div', 'empty');
    inner.append(icon('users', 28), make('strong', '', ctx.hasSelection ? '这位客户不在当前列表里' : '选一位客户查看详情'));
    inner.append(make('p', '', '点左边任意一行看需求、AI 分析和跟进安排。双击或按 Enter 直接打开 WhatsApp 聊天。'));
    const keys = make('dl', 'keys');
    for (const [k, v] of [['↑ ↓ / J K', '切换客户'], ['Enter', '打开聊天'], ['/', '搜索'], ['Esc', '关闭']]) {
      const item = make('div');
      item.append(make('dt', '', k), make('dd', '', v));
      keys.append(item);
    }
    inner.append(keys);
    box.append(inner);
    root.replaceChildren(box);
  }

  CRM.renderDetail = renderDetail;
  CRM.renderDetailEmpty = renderDetailEmpty;
})();
