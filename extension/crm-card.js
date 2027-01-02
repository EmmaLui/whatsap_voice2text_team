// 聊天右侧「档案」：单聊工具栏点「档案」展开或收起（记住你的选择），展开时跟着当前单聊切换。
// 资料只通过扩展后台拿当前这一位客户的对客内容；成本、底价、毛利、内部备注从来不进这个页面。
// 不发送消息、不标已读、不切换聊天、不碰输入框和聊天滚动位置。未保存的输入只属于原来那位客户。
(() => {
  const OPEN_KEY = 'crmCardOpen';
  const {createCore} = globalThis.v2tCardCore || {};
  if (!createCore) return;
  const MINUTE = 60000, HOUR = 3600000, DAY = 86400000;
  const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const reload = '插件已更新，请刷新 WhatsApp 页面。';
  const ask = msg => new Promise(resolve => {
    try {
      chrome.runtime.sendMessage({type:'crm', ...msg}, reply => {
        resolve(chrome.runtime.lastError ? {ok:false, state:'reload', error:reload} : reply || {ok:false, state:'offline'});
      });
    } catch {
      resolve({ok:false, state:'reload', error:reload});
    }
  });

  // —— 小工具 ——
  const make = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null && text !== '') n.textContent = String(text);
    return n;
  };
  function btn(label, run, cls = 'v2tk-btn', title = '') {
    const b = make('button', cls, label);
    b.type = 'button';
    if (title) b.title = title;
    b.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      if (!b.disabled) run(e);
    });
    return b;
  }
  const pad = n => String(n).padStart(2, '0');
  function fmtIn(ms, tz) {
    try {
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {timeZone:tz, year:'numeric', month:'2-digit',
        day:'2-digit', hour:'2-digit', minute:'2-digit', weekday:'short', hourCycle:'h23'}).formatToParts(new Date(ms))
        .map(p => [p.type, p.value]));
      return {date:parts.year + '-' + parts.month + '-' + parts.day, time:parts.hour + ':' + parts.minute,
        hour:Number(parts.hour), week:WEEK[['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday)]};
    } catch {
      return null;
    }
  }
  const localDay = ms => { const d = new Date(ms); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  function dayWord(day, now) {
    const today = localDay(now);
    const diff = Math.round((new Date(day + 'T12:00') - new Date(today + 'T12:00')) / DAY);
    if (diff === 0) return '今天';
    if (diff === 1) return '明天';
    if (diff === -1) return '昨天';
    const d = new Date(day + 'T12:00');
    return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + WEEK[d.getDay()];
  }
  // 约定时间：客户的按客户当地，同时给出折算后的本机时间
  function dueText(t, now) {
    if (t.state === 'nodate') return '待补日期';
    if (!t.due && t.window) return t.window.replace('-', ' 年 ') + ' 月（大概）';
    if (!t.due) return '时间待确认';
    const mine = new Date(t.due);
    let text;
    if (t.owner === 'customer' && t.tz) {
      text = (t.day ? dayWord(t.day, now) : '') + (t.time ? ' ' + t.time : '') + '（客户当地' + (t.tzGuess ? '，推算' : '') + '）';
      if (t.dueKind === 'time') text += ' · 本机 ' + dayWord(localDay(t.due), now) + ' ' + pad(mine.getHours()) + ':' + pad(mine.getMinutes());
    } else {
      text = dayWord(t.day || localDay(t.due), now) + (t.time ? ' ' + t.time : '');
    }
    if (t.overdue) {
      const late = now - t.due;
      text = '逾期 ' + (late < HOUR ? Math.max(1, Math.round(late / MINUTE)) + ' 分钟' : late < DAY ? Math.round(late / HOUR) + ' 小时' :
        Math.round(late / DAY) + ' 天') + ' · ' + text;
    }
    return text;
  }
  const money = v => { const n = Number(v); return Number.isFinite(n) ? n.toLocaleString('en-US', {maximumFractionDigits:2}) : String(v || ''); };
  function needLine(need) {
    const qty = need.quantity?.value || '';
    const what = [need.brand?.value, need.vehicle?.value].filter(Boolean).join(' ');
    const parts = [];
    if (qty || what) parts.push([qty && (/^\d+$/.test(qty) ? qty + ' 台' : qty), what].filter(Boolean).join(' '));
    if (need.config?.value) parts.push(need.config.value);
    if (need.drive?.value) parts.push(need.drive.value);
    return parts.join(' · ');
  }

  // —— 面板 ——
  const panel = make('aside', 'v2tk-panel');
  panel.setAttribute('aria-label', '客户档案');
  panel.hidden = true;
  const head = make('div', 'v2tk-head');
  const title = make('strong', 'v2tk-title', '客户档案');
  const sub = make('span', 'v2tk-sub');
  const titles = make('div', 'v2tk-titles');
  titles.append(title, sub);
  const close = btn('收起', () => setOpen(false), 'v2tk-btn v2tk-ghost', '收起档案（会记住）');
  head.append(titles, close);
  const body = make('div', 'v2tk-body');
  const toast = make('div', 'v2tk-toast');
  toast.hidden = true;
  toast.setAttribute('role', 'status');
  panel.append(head, body, toast);
  let toastTimer;
  function say(text, kind = 'ok', action) {
    toast.className = 'v2tk-toast is-' + kind;
    toast.replaceChildren(make('span', '', text));
    if (action) toast.append(btn(action.label, () => { toast.hidden = true; action.run(); }, 'v2tk-link'));
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, kind === 'error' ? 7000 : 4500);
  }

  const ui = {form:'', showEvidence:false, deal:'', open:{}};
  const core = createCore({ask, render});

  function section(label, extra) {
    const box = make('section', 'v2tk-sec');
    const h = make('div', 'v2tk-sec-head');
    h.append(make('span', 'v2tk-sec-title', label));
    if (extra) h.append(extra);
    box.append(h);
    return box;
  }
  function row(label, value, cls = '') {
    const r = make('div', 'v2tk-row ' + cls);
    r.append(make('span', 'v2tk-key', label));
    const v = make('span', 'v2tk-val' + (value ? '' : ' is-empty'), value || '待确认');
    r.append(v);
    return r;
  }
  async function act(kind, body, done) {
    const res = await core.save(kind, body);
    if (res?.ok) { if (done) say(done); return res; }
    say(res?.error || '没有保存。', 'error');
    return res;
  }

  let shownToken = -1, shownChat = '';
  const formOf = new Map();
  function render(c) {
    if (!panel.isConnected) return;
    const switched = c.token !== shownToken;
    // 正在输入时不重画（后台刷新会打断你），等你离开输入框；换了客户就一定重画，旧客户的资料不留在屏幕上
    if (!switched && panel.contains(document.activeElement) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) {
      panel.dataset.pending = '1';
      return;
    }
    if (switched) {
      // 正在填的表单跟着原来的客户走，回到他时还在
      if (shownChat) formOf.set(shownChat, ui.form);
      ui.form = c.chat ? formOf.get(c.chat) || '' : '';
      ui.reviewing = null;
      ui.deal = '';
      ui.useCase = '';
      ui.open = {};
      ui.showEvidence = false;
      shownToken = c.token;
      shownChat = c.chat;
    }
    panel.dataset.pending = '';
    const keep = switched ? 0 : body.scrollTop;
    body.replaceChildren();
    sub.textContent = '';
    title.textContent = '客户档案';
    const msg = (text, extra) => {
      const box = make('div', 'v2tk-empty');
      box.append(make('p', '', text));
      if (extra) box.append(extra);
      body.append(box);
    };
    const homeBtn = () => btn('打开首页', () => ask({action:'board', target:{view:'home'}}), 'v2tk-btn');
    if (c.state === 'idle') return msg('正在读取…');
    if (c.state === 'reload') return msg(c.error || reload);
    if (c.state === 'none') return msg('没有打开单聊。打开一位客户的聊天，这里会显示他的档案。', homeBtn());
    if (c.state === 'other') return msg('群聊、广播或自己的聊天不显示客户资料。', homeBtn());
    if (c.state === 'ambiguous') return msg('这个号码在 WhatsApp 里对应不止一个聊天。为避免显示错人，先不显示资料，请在工作台里核对。', homeBtn());
    if (c.state === 'account') return msg('没能识别当前 WhatsApp 账号，请刷新 WhatsApp 网页版。');
    if (c.state === 'offline') return msg(c.error || '连不上本机服务，正在重连。没有保存任何内容。', btn('重试', () => core.check()));
    if (c.state === 'unknown') {
      return msg(c.card?.hidden ? '这个聊天在工作台里被标为「不是客户」，不显示档案。' :
        '这位客户还没同步到工作台。新聊天一般 3 分钟内自动出现，也可以现在同步一次。',
      c.card?.hidden ? null : btn('立即同步', async () => { await ask({action:'sync'}); core.check(); }));
    }
    const card = c.card;
    if (!card) return msg('正在读取…');
    const now = Date.now();
    if (c.state === 'stale') {
      const warn = make('div', 'v2tk-warn', '连不上本机服务，下面是之前读到的资料，暂时不能保存。');
      warn.append(btn('重试', () => core.check(), 'v2tk-link'));
      body.append(warn);
    }
    renderHead(card, now);
    renderField(card, now);
    renderIntent(card, now);
    renderNeed(card);
    renderTasks(card, now);
    renderQuotes(card);
    renderActions(card, now);
    renderForm(card, now);
    renderFoot(card, now);
    body.scrollTop = keep;
  }

  function renderHead(card, now) {
    title.textContent = card.name || (card.phone ? '+' + card.phone : '未命名客户');
    const zone = (card.zones || [])[0]?.[1];
    const local = zone ? fmtIn(now, zone) : null;
    const bits = [];
    if (card.phoneCountry) bits.push(card.phoneCountry + '号码');
    if (local) bits.push('当地 ' + local.time + (card.tzMulti ? '（多时区）' : '') + (local.hour < 7 || local.hour >= 21 ? ' · 夜间' : ''));
    else bits.push('时区不明');
    sub.textContent = bits.join(' · ');
    const line = make('div', 'v2tk-badges');
    line.append(make('span', 'v2tk-grade g-' + (card.grade || 'none'), card.grade ? card.grade + ' 类（' + (card.gradeManual ? '手动' : 'AI') + '）' : '未分级'));
    if (card.stage) line.append(make('span', 'v2tk-pill', card.stage));
    if (card.dnd) line.append(make('span', 'v2tk-pill is-warn', '勿扰'));
    body.append(line);
  }

  // 地推客户（1.28.0，个人版）：一句话、最值得弄清的一件事、建议原文和中文意思。完整依据、分支话术和历史在工作台里。
  // 只复制能发的外语正文；复制前再核对一次有没有新消息，过时的不给复制。复制不算已跟进。
  function renderField(card, now) {
    const f = card.field;
    if (!f) return;
    const a = f.advice || {}, pace = a.pace || {};
    const box = section('地推客户', btn('看依据', () => ask({action:'board', target:{view:'field', chat:card.chat, tab:'field'}}), 'v2tk-link'));
    const hint = (text, ...tools) => { const h = make('div', 'v2tk-hint', text); h.append(...tools); box.append(h); };
    if (f.doubt) {
      hint('贴了相近的标签，是地推客户吗？', btn('是', () => act('field', {op:'mark', on:true}, '已标为地推客户'), 'v2tk-link'),
        btn('不是', () => act('field', {op:'mark', on:false}, '好，不当成地推客户'), 'v2tk-link'));
    } else if (!f.on) hint('以前是地推客户，标签已经拿掉。', btn('重新标上', () => act('field', {op:'mark', on:true}, '已标为地推客户'), 'v2tk-link'));
    box.append(make('p', 'v2tk-judge', f.judge || '还没背调。点「背调」会读这位客户的聊天，整理出做什么生意、有没有合作可能。'));
    if (f.unknown?.[0]) box.append(row('最值得弄清', f.unknown[0]));
    if (f.buy) {
      hint('客户提到要买' + (f.buy.need ? '：' + f.buy.need : '车'), btn('去建商机', () => ask({action:'board', target:{view:'field', chat:card.chat, tab:'field'}}), 'v2tk-link'));
    }
    if (a.say) {
      const line = make('p', 'v2tk-say' + (a.ok ? '' : ' is-off'), a.say);
      line.dir = 'auto';
      box.append(line, make('p', 'v2tk-muted', a.zh));
    }
    if (!a.say && a.why && !a.block) box.append(make('p', 'v2tk-muted', a.why));
    if (a.block) box.append(make('div', 'v2tk-warn', a.block));
    else if (pace.why) box.append(make('p', 'v2tk-muted', [pace.day ? dayWord(pace.day, now) : '', pace.why].filter(Boolean).join(' · ')));
    const tools = make('div', 'v2tk-inline');
    if (a.say) {
      const copy = btn('复制建议', () => copyAdvice(card, a.say), 'v2tk-btn v2tk-mini', a.ok ? '只复制外语正文，发之前自己再看一眼' : a.block || '');
      copy.disabled = !a.ok;
      tools.append(copy);
    }
    const again = btn(f.want ? '正在排队…' : f.judge ? '更新建议' : '背调', () => act('field', {op:'want', full:!f.judge}, '正在读最新聊天，整理好会显示在这里'), 'v2tk-btn v2tk-mini');
    again.disabled = !!f.want;
    tools.append(again);
    if (f.pause) tools.append(btn('恢复联系', () => act('field', {op:'resume'}, '已恢复联系'), 'v2tk-link'));
    else tools.append(btn('暂停', () => act('field', {op:'pause', why:'先放一放', until:''}, '已暂停，不再给建议也不催'), 'v2tk-link'));
    box.append(tools);
    if (f.error && !f.want) box.append(make('p', 'v2tk-muted', '上次没整理成：' + f.error));
    body.append(box);
  }
  async function copyAdvice(card, text) {
    const token = core.token;
    await core.latest();
    if (core.token !== token || core.chat !== card.chat) return say('聊天已经切换，没有复制。', 'error');
    if (core.state !== 'ready') return say('没有复制：' + (core.error || '连不上本机服务。'), 'error');
    const a = core.card.field?.advice;
    if (!a?.ok) return say('没有复制：' + (a?.block || '这条建议已经用不了，请更新建议'), 'error');
    if (a.say !== text) return say('建议刚更新过，没有复制旧的。看一眼新的再点。', 'error');
    try { await navigator.clipboard.writeText(a.say); } catch { return say('没有复制成功，请自己选中文字复制。', 'error'); }
    say('已复制外语正文，发之前自己再看一眼');
  }

  const PARTS = [['need', '需求明确度', 25], ['price', '报价互动', 20], ['deal', '交易推进', 30], ['time', '采购时间', 15],
    ['recent', '近期有效互动', 10]];
  function renderIntent(card, now) {
    const it = card.intent || {};
    const deals = (it.deals || []).filter(d => d.base || d.last || d.state !== 'open');
    const open = deals.filter(d => d.state === 'open');
    const cur = deals.find(d => d.deal === ui.deal) || deals.find(d => d.deal === it.deal) || deals[0];
    const box = make('div', 'v2tk-intent');
    const score = make('div', 'v2tk-score');
    const statusText = {won:'已成交（不参与在谈排名）', none:'暂无有效采购信号', unknown:'资料不足 / 待更新',
      paused:'暂缓', closed:'客户已取消采购'}[it.status];
    if (it.lock) {
      score.append(make('b', '', '意向 ' + it.lock.score), make('span', 'v2tk-muted', '（手动锁定：' + it.lock.reason + '）'));
    } else if (cur && it.status === 'scored') {
      score.append(make('b', '', '意向 ' + cur.score));
      const ch = cur.change && now - cur.change.at <= 7 * DAY ? cur.change : null;
      if (ch && ch.first) score.append(make('span', 'v2tk-delta', '首次评估'));
      else if (ch && ch.delta) score.append(make('span', 'v2tk-delta ' + (ch.delta > 0 ? 'is-up' : 'is-down'), (ch.delta > 0 ? '↑' : '↓') + Math.abs(ch.delta)));
    } else {
      score.append(make('b', '', statusText || '资料不足 / 待更新'));
      if (it.at && it.status !== 'unknown') score.append(make('span', 'v2tk-muted', '评估于 ' + dayWord(localDay(it.at), now)));
    }
    score.append(btn(ui.showEvidence ? '收起依据' : '看依据', () => { ui.showEvidence = !ui.showEvidence; render(core); }, 'v2tk-link'));
    box.append(score);
    if (cur?.change?.reason || cur?.missing?.length) {
      const why = [cur.change?.reason, cur.missing?.length ? '仍需核实' + cur.missing[0].replace(/^明确|^询问/, '') : '']
        .filter(Boolean).join('，');
      const p = make('p', 'v2tk-why', why + (cur.change?.why ? '（' + cur.change.why + '）' : ''));
      box.append(p);
    }
    if (it.review) box.append(make('p', 'v2tk-warn', '锁定之后客户又有新说法，请核对。'));
    if (open.length > 1) {
      const chips = make('div', 'v2tk-chips');
      chips.append(make('span', 'v2tk-muted', '在谈 ' + open.length + ' 款：'));
      for (const d of open) {
        const b = btn((d.label || d.deal) + ' ' + d.score, () => { ui.deal = d.deal; render(core); },
          'v2tk-chip' + (d === cur ? ' is-on' : ''));
        chips.append(b);
      }
      box.append(chips);
    }
    if (ui.showEvidence && cur) {
      const ev = make('div', 'v2tk-evidence');
      const parts = make('div', 'v2tk-parts');
      for (const [k, label, max] of PARTS) {
        const p = make('div', 'v2tk-part');
        p.append(make('span', '', label), make('b', '', (cur.parts?.[k] || 0) + ' / ' + max));
        parts.append(p);
      }
      ev.append(parts);
      for (const e of (cur.evidence || []).slice(0, 10)) {
        const item = make('div', 'v2tk-ev' + (e.ignored ? ' is-ignored' : ''));
        const top = make('div', 'v2tk-ev-top');
        top.append(make('b', '', card.labels?.signal?.[e.kind] || e.kind), make('span', 'v2tk-muted', dayWord(localDay(e.t), now)));
        top.append(btn(e.ignored ? '恢复' : '忽略', () => act('intent', {op:e.ignored ? 'restore' : 'ignore', id:e.id, rev:it.rev},
          e.ignored ? '已恢复这条依据' : '已忽略这条依据'), 'v2tk-link'));
        item.append(top);
        if (e.quote) item.append(make('q', 'v2tk-quote', e.quote.slice(0, 120)));
        ev.append(item);
      }
      if (!(cur.evidence || []).length) ev.append(make('p', 'v2tk-muted', '还没有找到客户本人说的采购依据。'));
      if (cur.missing?.length) ev.append(make('p', 'v2tk-muted', '还缺：' + cur.missing.join('、')));
      ev.append(make('p', 'v2tk-muted', '分数用来比较谁更想买，不是成交概率。加星、我方发消息和推荐车型都不加分。'));
      box.append(ev);
    }
    body.append(box);
  }

  // 客户业务、运输任务、路线路况、用车与交付（1.29.0）。点一行看原话、日期、来源和以前的说法。
  // 展开、切换、复制都只用已经读到的内容：不调用 AI、不发送、不改已读。
  const SAID = {customer:'客户文字', manual:'人工', sales:'我方说的'};
  const PICK = {client:null, haul:['cargo', 'trip_load', 'haul_distance', 'utilization'], road:['haul_route', 'road_conditions'],
    deliver:['operation_country', 'delivery_city', 'port', 'trade_term']};
  function useCase(card) { const list = card.uses.cases; return list.find(c => c.id === ui.useCase) || list[0]; }
  function proof(x) {
    const item = make('div', 'v2tk-ev');
    const top = make('div', 'v2tk-ev-top');
    const from = x.source === 'customer' && x.voice ? '客户语音转写' : SAID[x.source] || '';
    top.append(make('b', '', x.label), make('span', 'v2tk-muted', [from, x.date, x.locked ? '已锁定' : ''].filter(Boolean).join(' · ')));
    item.append(top);
    if (x.raw) { const q = make('q', 'v2tk-quote', x.raw); q.dir = 'auto'; item.append(q); }
    const notes = [x.field === 'port' ? x.use : '', x.match ? '国家是按地名匹配的，不是客户原话' : '', x.why, x.gap,
      x.status === 'suggest' ? '新说法，等你在工作台采用或忽略' : x.status === 'old' ? '以前的说法' + (x.until ? '，到 ' + x.until : '') : ''].filter((t, i, all) => t && all.indexOf(t) === i);
    if (notes.length) item.append(make('div', 'v2tk-muted', notes.join('；')));
    return item;
  }
  function renderUses(box, card) {
    const uses = card.uses, cur = useCase(card);
    if (uses.cases.length > 1) {
      const chips = make('div', 'v2tk-chips');
      for (const c of uses.cases) chips.append(btn(c.title, () => { ui.useCase = c.id; render(core); }, 'v2tk-chip' + (c === cur ? ' is-on' : '')));
      box.append(chips);
    }
    if (cur.deal) box.append(row('关联商机', cur.deal.no));
    const all = [...uses.client, ...cur.transport, ...cur.delivery, ...(cur.own || [])];
    for (const line of cur.lines) {
      const r = make('div', 'v2tk-row'), key = 'use:' + line.key;
      const open = btn(line.text || '未提及', () => { ui.open[key] = !ui.open[key]; render(core); }, 'v2tk-val v2tk-use' + (line.text ? line.key === 'check' ? ' is-check' : '' : ' is-empty'), '看原话、日期和来源');
      open.setAttribute('aria-expanded', String(!!ui.open[key]));
      r.append(make('span', 'v2tk-key', line.label), open);
      box.append(r);
      if (!ui.open[key]) continue;
      const rows = line.key === 'client' ? uses.client : line.key === 'check' ? all : all.filter(x => PICK[line.key].includes(x.field));
      const more = make('div', 'v2tk-evidence');
      for (const f of rows) {
        for (const x of [...f.items, ...f.suggest, ...(line.key === 'check' ? [] : f.old)]) {
          if (line.key !== 'check' || x.status === 'check' || x.status === 'suggest' || x.gap) more.append(proof(x));
        }
        if (line.key !== 'check' && !f.items.length && f.state !== 'na') more.append(make('div', 'v2tk-muted', f.label + '：未提及'));
      }
      box.append(more);
    }
    if (uses.suggestions) box.append(make('div', 'v2tk-hint', '有 ' + uses.suggestions + ' 条新说法和你确认的不一样，点「修改」处理。'));
    if (uses.loose.length) {
      const loose = make('div', 'v2tk-warn', '待归属（不知道说的是哪一批车）');
      for (const x of uses.loose) loose.append(proof(x));
      box.append(loose);
    }
    renderAsk(box, card, cur);
  }
  function renderAsk(box, card, cur) {
    const q = cur?.ask;
    if (!q) return;
    const line = make('p', 'v2tk-say', q.text);
    line.dir = 'auto';
    const tools = make('div', 'v2tk-task-tools');
    tools.append(btn('复制追问', () => copyAsk(card, cur.id, q.text), 'v2tk-btn v2tk-mini', '只复制给客户的那句话，不会发送'));
    box.append(make('div', 'v2tk-sub-title', '建议追问：' + q.why), line, tools);
  }
  async function copyAsk(card, id, text) {
    const token = core.token;
    await core.latest();
    if (core.token !== token || core.chat !== card.chat) return say('聊天已经切换，没有复制。', 'error');
    if (core.state !== 'ready') return say('没有复制：' + (core.error || '连不上本机服务。'), 'error');
    const now = (core.card.uses?.cases || []).find(c => c.id === id)?.ask;
    if (now?.text !== text) return say('这个问题刚有了变化，没有复制旧的。看一眼新的再点。', 'error');
    try { await navigator.clipboard.writeText(text); } catch { return say('没有复制成功，请自己选中文字复制。', 'error'); }
    say('已复制，发之前自己再看一眼');
  }
  function renderNeed(card) {
    const box = section('采购需求');
    const need = card.need || {}, uses = card.uses, known = uses && !uses.empty;
    if (uses) box.children[0].append(btn('修改', () => ask({action:'board', target:{view:'all', chat:card.chat, tab:'profile'}}), 'v2tk-link', '在工作台里改、锁定、采用或忽略'));
    box.append(row('要买什么', needLine(need)));
    if (known) renderUses(box, card);
    else {
      box.append(row('目的港', need.port?.value || ''));
      if (need.country?.value) box.append(row('采购目的国', need.country.value));
      if (uses) {
        const none = row('用车需求', '未提及（拉什么、每趟多少、跑多远、在哪用）');
        none.children[1].classList.add('is-empty');
        box.append(none);
        renderAsk(box, card, uses.cases[0]);
      }
    }
    box.append(row('预算', need.budget?.value || ''));
    if (need.timing?.value) box.append(row('采购时间', need.timing.value));
    if (card.voiceStale) box.append(row('客户语音', '有新转好的语音还没算进来，下面的内容待更新'));
    const last = card.summary || card.lastTalk?.[card.lastTalk.length - 1]?.text || '';
    box.append(row(card.summarySource === 'note' ? '我的备注' : '上次谈到', last));
    if (card.requests?.length) box.append(row('客户要求', card.requests.map(r => r.text).join('；')));
    body.append(box);
  }

  function taskItem(t, card, now) {
    const item = make('div', 'v2tk-task' + (t.overdue ? ' is-late' : ''));
    const main = make('div', 'v2tk-task-main');
    main.append(make('span', 'v2tk-task-text', t.action));
    main.append(make('span', 'v2tk-task-due' + (t.overdue ? ' is-late' : ''), dueText(t, now)));
    item.append(main);
    const tools = make('div', 'v2tk-task-tools');
    if (t.state === 'open' || t.state === 'nodate') {
      tools.append(btn('完成', async () => {
        const res = await act('task', {op:'done', id:t.id, rev:t.rev});
        if (res?.ok) say('已完成：' + t.action, 'ok', {label:'撤销', run:() => act('task', {op:'undo', id:t.id, rev:res.item?.rev}, '已撤销')});
      }, 'v2tk-btn v2tk-mini'));
    }
    if (t.state === 'confirm' || t.state === 'history' || (t.source === 'ai' && !t.confirmed)) {
      if (t.due) tools.append(btn('确认', () => act('task', {op:'confirm', id:t.id, rev:t.rev}, '已确认'), 'v2tk-link'));
      tools.append(btn('忽略', () => act('task', {op:'ignore', id:t.id, rev:t.rev}, '已忽略，之后不会再加回来'), 'v2tk-link'));
    }
    tools.append(btn(ui.open[t.id] ? '收起' : '详情', () => { ui.open[t.id] = !ui.open[t.id]; render(core); }, 'v2tk-link'));
    item.append(tools);
    if (t.maybe) {
      const hint = make('div', 'v2tk-hint', (t.owner === 'customer' ? '客户说' : '你发了') + '「' + t.maybe.text.slice(0, 40) + '」，可能已完成？');
      if (t.owner === 'customer') hint.append(make('span', 'v2tk-muted', ' 付款请先核实到账。'));
      hint.append(btn('确认完成', () => act('task', {op:'done', id:t.id, rev:t.rev}, '已完成'), 'v2tk-link'));
      item.append(hint);
    }
    if (t.why) item.append(make('div', 'v2tk-muted', t.why));
    if (ui.open[t.id]) {
      const more = make('div', 'v2tk-task-more');
      if (t.quote) more.append(make('q', 'v2tk-quote', t.quote));
      more.append(make('div', 'v2tk-muted', (t.source === 'ai' ? 'AI 识别' : '手记') + (t.msg ? ' · 原消息 ' + dayWord(localDay(t.msg.t), now) : '')));
      for (const h of (t.history || []).filter(h => h.op === 'reschedule').slice(-3)) {
        more.append(make('div', 'v2tk-muted', '改期：' + (h.from || '未定') + ' → ' + (h.to || '未定')));
      }
      if (t.newer?.length) more.append(make('div', 'v2tk-warn', '你改过这条，之后客户有新说法：' + t.newer[t.newer.length - 1].text.slice(0, 60)));
      const re = make('div', 'v2tk-inline');
      const day = make('input');
      day.type = 'date';
      day.value = t.day || '';
      const time = make('input');
      time.type = 'time';
      time.value = t.time || '';
      re.append(day, time, btn('改期', () => {
        if (!day.value) return say('请先选日期。', 'error');
        act('task', {op:t.state === 'nodate' ? 'setdate' : 'reschedule', id:t.id, rev:t.rev, day:day.value, time:time.value}, '已改期，旧日期不再提醒');
      }, 'v2tk-btn v2tk-mini'), btn('稍后提醒', () => act('task', {op:'snooze', id:t.id, rev:t.rev, minutes:60}, '1 小时后再提醒（约定日期不变）'), 'v2tk-link'),
      btn('取消', () => act('task', {op:'cancel', id:t.id, rev:t.rev}, '已取消'), 'v2tk-link'));
      more.append(re);
      item.append(more);
    }
    return item;
  }

  function renderTasks(card, now) {
    const tasks = card.tasks || [];
    const mine = tasks.filter(t => t.owner === 'me' && t.kind !== 'contact' && ['open', 'nodate'].includes(t.state));
    const theirs = tasks.filter(t => t.owner === 'customer' && t.kind !== 'contact' && t.state === 'open');
    const contact = tasks.filter(t => t.kind === 'contact' && t.state === 'open');
    const check = tasks.filter(t => ['confirm', 'history'].includes(t.state) || (t.owner === 'customer' && t.state === 'nodate'));
    const sort = list => list.sort((a, b) => (a.due || 9e15) - (b.due || 9e15));
    const box = section('双方约定', make('span', 'v2tk-muted', mine.length + theirs.length ? '' : '没有未完成的约定'));
    const group = (label, list) => {
      if (!list.length) return;
      box.append(make('div', 'v2tk-sub-title', label));
      for (const t of sort(list)) box.append(taskItem(t, card, now));
    };
    group('我答应的', mine);
    group('客户答应的', theirs);
    group('联系约定（这之前不催客户）', contact);
    group('待确认', check);
    if (card.oldPromises?.length && !mine.length) {
      const old = make('details', 'v2tk-old');
      old.append(make('summary', '', '早先记忆里的我方承诺（AI 整理，待核对）'));
      for (const p of card.oldPromises) old.append(make('div', 'v2tk-muted', (p.date ? p.date + ' ' : '') + p.text));
      box.append(old);
    }
    body.append(box);
  }

  function renderQuotes(card) {
    const quotes = card.quotes || [];
    // 每笔采购的当前报价：已接受的那版；否则主方案最新的已发版本（没指定主方案就取最新已发）
    const deals = new Map();
    for (const q of quotes) { if (!deals.has(q.deal)) deals.set(q.deal, []); deals.get(q.deal).push(q); }
    const currentOf = list => {
      const acc = list.find(q => q.state === 'accepted');
      if (acc) return acc;
      const live = list.filter(q => ['sent', 'expired'].includes(q.state)).sort((a, b) => b.version - a.version);
      const opt = list.find(q => q.primary)?.option;
      return live.find(q => opt === undefined || (q.option || 'A') === (opt || 'A')) || live[0] || null;
    };
    const current = [...deals.values()].map(currentOf).filter(Boolean);
    const review = quotes.filter(q => q.state === 'review');
    const counter = [...(card.talks || [])].reverse().find(x => x.kind === 'counter');
    const budget = [...(card.talks || [])].reverse().find(x => x.kind === 'budget');
    const manage = btn('管理报价', () => ask({action:'board', target:{view:'quotes', chat:card.chat}}), 'v2tk-link');
    const box = section('报价', manage);
    if (!current.length) box.append(row('当前报价', '还没记录'));
    for (const cur of current.slice(0, 3)) {
      box.append(row(current.length > 1 ? cur.dealLabel || '当前报价' : '当前报价',
        cur.label + (cur.state === 'expired' ? '（已过期，需重新核价）' : cur.state === 'accepted' ? '（客户已接受）' : '')));
    }
    if (counter) box.append(row('客户还价', (counter.currency || '') + ' ' + money(counter.amount) + (counter.per === 'unit' ? '/台' : counter.per === 'total' ? '（整单）' : '')));
    if (budget) box.append(row('客户预算', (budget.currency || '') + ' ' + money(budget.amount)));
    for (const q of review.slice(0, 2)) {
      const r = make('div', 'v2tk-review');
      r.append(make('span', '', '待核对：' + (q.vehicle || '报价') + ' ' + (q.currency || '?') + ' ' + money(q.total || q.lines?.[0]?.unit || q.raw)));
      r.append(btn('核对', () => { ui.form = 'quote'; ui.reviewing = q; render(core); }, 'v2tk-link'),
        btn('忽略', () => act('quote', {op:'ignore', id:q.id, rev:q.rev}, '已忽略'), 'v2tk-link'));
      box.append(r);
    }
    if (!quotes.length && card.oldQuotes?.length) {
      const old = make('details', 'v2tk-old');
      old.append(make('summary', '', '早先记忆里的报价（AI 整理，不是正式报价）'));
      for (const q of card.oldQuotes) old.append(make('div', 'v2tk-muted', [q.date, q.item, q.price, q.terms].filter(Boolean).join(' · ')));
      box.append(old);
    }
    body.append(box);
  }

  function renderActions(card) {
    const bar = make('div', 'v2tk-actions');
    const pick = name => () => { ui.form = ui.form === name ? '' : name; ui.reviewing = null; render(core); };
    bar.append(btn('设跟进', pick('next'), 'v2tk-btn' + (ui.form === 'next' ? ' is-on' : '')),
      btn('记承诺', pick('task'), 'v2tk-btn' + (ui.form === 'task' ? ' is-on' : '')),
      btn('记报价', pick('quote'), 'v2tk-btn' + (ui.form === 'quote' ? ' is-on' : '')),
      btn('写备注', pick('note'), 'v2tk-btn' + (ui.form === 'note' ? ' is-on' : '')));
    body.append(bar);
    const nav = make('div', 'v2tk-nav');
    if (card.follow?.bucket === 'reply') {
      nav.append(btn('本轮已处理', () => act('update', {handled:card.lastIn}, '本轮已处理。客户再来新消息会回到「等我回复」'), 'v2tk-link',
        '只改工作台，不标已读、不发消息'));
    }
    // 个人版才有地推客户：不是的，给一个手动标记的入口
    if (card.field === null) nav.append(btn('标为地推', () => act('field', {op:'mark', on:true}, '已标为地推客户，不会再自动发通用问车'), 'v2tk-link', '在活动、市场或拜访时认识的客户'));
    nav.append(btn('完整档案', () => ask({action:'board', target:{view:'all', chat:card.chat, tab:'profile'}}), 'v2tk-link'),
      btn('首页', () => ask({action:'board', target:{view:'home'}}), 'v2tk-link'));
    body.append(nav);
  }

  function field(label, input) {
    const l = make('label', 'v2tk-field');
    l.append(make('span', '', label), input);
    return l;
  }
  function input(type, value, key, chat, placeholder = '') {
    const el = make(type === 'textarea' ? 'textarea' : type === 'select' ? 'select' : 'input', 'v2tk-input');
    if (type !== 'textarea' && type !== 'select') el.type = type;
    if (placeholder) el.placeholder = placeholder;
    const saved = core.draft(chat, key);
    el.value = saved !== undefined ? saved : value ?? '';
    el.addEventListener('input', () => core.setDraft(chat, key, el.value));
    el.addEventListener('change', () => core.setDraft(chat, key, el.value));
    return el;
  }
  function options(el, list, value) {
    for (const [v, t] of list) { const o = make('option', '', t); o.value = v; el.append(o); }
    const saved = el.value;
    el.value = saved || value;
    return el;
  }
  function clear(chat, keys) { for (const k of keys) core.setDraft(chat, k, undefined); }

  function renderForm(card) {
    if (!ui.form) return;
    const chat = card.chat;
    const box = make('div', 'v2tk-form');
    const done = keys => { clear(chat, keys); ui.form = ''; ui.reviewing = null; render(core); };
    if (ui.form === 'next') {
      const d = input('date', card.follow?.next || '', 'next', chat);
      box.append(field('下次跟进日期', d), make('p', 'v2tk-muted', '只记在工作台；客户说过「某天以后再联系」请用「记承诺 → 联系约定」。'));
      box.append(btn('保存', async () => {
        const res = await act('update', {next:d.value || null}, d.value ? '已预约 ' + d.value + ' 跟进' : '已取消预约');
        if (res?.ok) done(['next']);
      }, 'v2tk-btn v2tk-primary'));
    } else if (ui.form === 'task') {
      const who = options(input('select', '', 'task.who', chat), [['me', '我答应的'], ['customer', '客户答应的'], ['contact', '联系约定（客户说某天以后再联系）']], 'me');
      const what = input('text', '', 'task.what', chat, '例如：发发动机视频');
      const day = input('date', '', 'task.day', chat);
      const time = input('time', '', 'task.time', chat);
      const cond = input('text', '', 'task.cond', chat, '前提（可不填），例如：贷款获批');
      box.append(field('谁', who), field('做什么', what), field('日期', day), field('时刻（可不填）', time), field('前提', cond));
      box.append(make('p', 'v2tk-muted', '客户的日期按客户当地时间理解。没日期也能存，会放在「待补日期」。'));
      box.append(btn('保存', async () => {
        if (!what.value.trim()) return say('请写做什么。', 'error');
        const res = await act('task', {op:'add', owner:who.value === 'me' ? 'me' : 'customer', taskKind:who.value === 'contact' ? 'contact' : 'promise',
          action:what.value.trim(), day:day.value, time:time.value, condition:cond.value.trim()}, '已记下');
        if (res?.ok) done(['task.who', 'task.what', 'task.day', 'task.time', 'task.cond']);
      }, 'v2tk-btn v2tk-primary'));
    } else if (ui.form === 'quote') {
      const r = ui.reviewing;
      const unit0 = r ? (r.lines?.[0]?.unit || (r.raw && !r.total ? r.raw : '')) : '';
      const vehicle = input('text', r?.vehicle || '', 'q.vehicle', chat, '例如：HOWO 8×4 自卸车');
      const qty = input('number', r?.qty || '', 'q.qty', chat);
      const cur = options(input('select', '', 'q.cur', chat), [['USD', 'USD'], ['EUR', 'EUR'], ['CNY', 'CNY'], ['', '币种不清']], r ? r.currency : 'USD');
      const per = options(input('select', '', 'q.per', chat), [['unit', '每台单价'], ['total', '整单总价']], r?.total ? 'total' : 'unit');
      const amount = input('text', r?.total || unit0, 'q.amount', chat, '只填数字，例如 25000');
      const terms = options(input('select', '', 'q.terms', chat), [['', '条款'], ['FOB', 'FOB'], ['CFR', 'CFR'], ['CIF', 'CIF'], ['EXW', 'EXW'], ['DAP', 'DAP']], r?.terms || '');
      const port = input('text', r?.port || '', 'q.port', chat, '港口');
      const valid = input('date', '', 'q.valid', chat);
      const sent = make('input');
      sent.type = 'checkbox';
      sent.checked = true;
      const sentLabel = make('label', 'v2tk-check');
      sentLabel.append(sent, make('span', '', r ? '这条已经发给客户（按原消息时间记已发）' : '已经发给客户'));
      box.append(field('车型配置', vehicle), field('数量', qty), field('币种', cur), field('计价', per), field('金额', amount),
        field('贸易条款', terms), field('港口', port), field('有效期至', valid), sentLabel);
      if (r?.check?.length) box.append(make('p', 'v2tk-warn', 'AI 识别时没看清：' + r.check.join('、') + '，请补全，不确定就别存。'));
      box.append(make('p', 'v2tk-muted', '这里只记对客内容。成本、底价和毛利只在工作台「报价与利润」里填。'));
      box.append(btn('保存', async () => {
        const a = amount.value.replace(/,/g, '').trim();
        if (!/^\d{1,10}(\.\d{1,4})?$/.test(a)) return say('金额只填数字。', 'error');
        if (!cur.value) return say('请选币种。币种不清的报价不能存档。', 'error');
        const n = Number(qty.value) || 0;
        const quote = {vehicle:vehicle.value.trim(), qty:n, currency:cur.value, terms:terms.value, port:port.value.trim(), valid:valid.value,
          lines:per.value === 'unit' ? [{unit:a, qty:n}] : [], total:per.value === 'total' ? a : ''};
        const res = r ? await act('quote', {op:'confirm', id:r.id, rev:r.rev, quote, send:sent.checked}, '报价已存档') :
          await act('quote', {op:'add', quote, deal:vehicle.value.trim(), send:sent.checked}, '报价已存档');
        if (res?.ok) done(['q.vehicle', 'q.qty', 'q.cur', 'q.per', 'q.amount', 'q.terms', 'q.port', 'q.valid']);
      }, 'v2tk-btn v2tk-primary'));
    } else if (ui.form === 'note') {
      const note = input('textarea', card.note || '', 'note', chat, '只存在这台电脑上');
      note.rows = 4;
      box.append(field('备注（档案摘要优先用它）', note));
      box.append(btn('保存', async () => {
        const res = await act('update', {note:note.value}, '备注已保存');
        if (res?.ok) done(['note']);
      }, 'v2tk-btn v2tk-primary'));
    }
    box.append(btn('关闭', () => { ui.form = ''; ui.reviewing = null; render(core); }, 'v2tk-link'));
    body.append(box);
  }

  function renderFoot(card, now) {
    const foot = make('div', 'v2tk-foot');
    const a = card.analysis || {};
    const read = card.coverage?.to ? '上次读到 ' + dayWord(localDay(card.coverage.to), now) + ' ' +
      new Date(card.coverage.to).toTimeString().slice(0, 5) : '还没分析过';
    foot.append(make('span', '', a.noai ? '这位客户关闭了 AI 分析，可以手记' : a.busy ? 'AI 正在读新消息…' : a.queued ? '已排队，下一轮同步读' :
      a.error ? '上次分析没完成：' + a.error : read));
    if (!a.noai && !a.busy) {
      foot.append(btn('立即识别', () => act('update', {rescore:true}, '已排队，下一轮同步就读新消息'), 'v2tk-link',
        '把上次读到之后的新消息交给 AI（会用你的额度）'));
    }
    body.append(foot);
  }

  // —— 打开、收起、跟随切换聊天 ——
  const tab = make('button', 'v2tk-open', '档案');
  tab.type = 'button';
  tab.title = '在右边显示这位客户的档案（再点收起）';
  tab.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); setOpen(!core.open); });
  // 没打开聊天时：右下角一个小入口去首页，不挡 WhatsApp 自己的欢迎页
  const idle = make('button', 'v2tk-idle', '销售工作台');
  idle.type = 'button';
  idle.title = '打开销售工作台首页';
  idle.hidden = true;
  idle.addEventListener('click', e => { e.preventDefault(); ask({action:'board', target:{view:'home'}}); });

  // 宽屏：WhatsApp 整体往左让出档案的宽度，输入框、发送键和最新消息都不被挡。
  // 窄屏（或让位没生效）：抽屉，只盖住聊天区右边，停在输入框上方，可随时收起。
  const html = document.documentElement;
  let drawer = false, squeezeFailed = false;
  function layout() {
    const on = core.open;
    const wide = on && innerWidth >= 1100 && !squeezeFailed;
    html.classList.toggle('v2tk-squeeze', wide);
    drawer = on && !wide;
    panel.classList.toggle('is-drawer', drawer);
    if (!on) return;
    if (wide) {
      panel.style.top = panel.style.bottom = '';
      // 让位没生效（WhatsApp 改了页面结构）：改用抽屉，不硬盖在输入框上
      requestAnimationFrame(() => {
        const main = document.querySelector('#main');
        const edge = innerWidth - panel.getBoundingClientRect().width;
        if (main && main.getBoundingClientRect().right > edge + 4) { squeezeFailed = true; layout(); }
      });
      return;
    }
    const header = document.querySelector('#main header')?.getBoundingClientRect();
    const footer = document.querySelector('#main footer')?.getBoundingClientRect();
    panel.style.top = Math.max(0, header ? header.bottom + 6 : 8) + 'px';
    panel.style.bottom = Math.max(8, footer ? innerHeight - footer.top + 6 : 8) + 'px';
  }
  addEventListener('resize', () => { squeezeFailed = false; if (core.open) layout(); });

  function setOpen(on) {
    core.open = on;
    panel.hidden = !on;
    tab.classList.toggle('is-on', on);
    tab.setAttribute('aria-pressed', String(on));
    layout();
    try { chrome.storage.local.set({[OPEN_KEY]:on}); } catch {}
    if (on) { render(core); core.check(); }
  }

  let scheduled = false, lastHead = null, lastTitle = '';
  function mount() {
    scheduled = false;
    if (!panel.isConnected && document.body) document.body.append(panel);
    if (!idle.isConnected && document.body) document.body.append(idle);
    const main = document.querySelector('#main');
    idle.hidden = !!main;
    const bar = document.querySelector('#main .v2td-bar');
    if (bar) {
      const anchor = bar.querySelector(':scope > .v2tc-open');
      if (anchor && anchor.nextElementSibling !== tab) anchor.after(tab);
      else if (!anchor && tab.parentNode !== bar) bar.append(tab);
    }
    // 换聊天：标题区重新画了，或者整块 #main 换了
    const header = document.querySelector('#main header');
    const text = header?.textContent || '';
    if (core.open && (header !== lastHead || text !== lastTitle)) {
      lastHead = header;
      lastTitle = text;
      core.check();
      if (drawer) layout();
    }
  }
  new MutationObserver(() => {
    if (!scheduled) { scheduled = true; requestAnimationFrame(mount); }
  }).observe(document.documentElement, {childList:true, subtree:true});
  // 同名客户切换时标题可能一样：展开期间每 4 秒再核对一次现在打开的是谁
  setInterval(() => { if (core.open && !document.hidden) core.check(); }, 4000);
  panel.addEventListener('focusout', () => setTimeout(() => { if (panel.dataset.pending === '1') render(core); }, 0));
  // 在档案里打字不触发 WhatsApp 的快捷键，也不会被转进聊天输入框
  for (const type of ['keydown', 'keypress', 'keyup', 'paste']) panel.addEventListener(type, e => e.stopPropagation());
  try {
    chrome.storage.local.get(OPEN_KEY, got => { if (got?.[OPEN_KEY]) setOpen(true); });
  } catch {}
  mount();
})();
