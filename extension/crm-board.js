// 客户看板：销售工作台。数据来自本机服务（/crm/data、/crm/update、/crm/memory、/crm/wb），打开聊天、同步和读历史交给扩展后台。
// 1.22.0：默认打开「首页」；新增「报价与利润」「沉睡激活」；今日待办加了约定筛选（页面在 crm-wb-views.js）。
// 1.28.0：新增「地推客户」「销售周报」（crm-field.js、crm-reports.js，只有个人版有；没有这几个文件就不显示）。
// 跟进分组用本机服务算好的 bucket / due / since / reason；这里只负责排版、筛选和操作。
// 历史初始化由你在「客户记忆」面板里开始，看板开着时一位一位做；看客户详情只读本机，不调用 AI。
(() => {
  const CRM = globalThis.CRM;
  const M = CRM.model, U = CRM.ui;
  const {make, button, icon} = U;
  const SERVER = 'http://127.0.0.1:18765';
  const STORE_KEY = 'yuanqi.crm.ui.v2';
  const PAGE = 60;

  // group：标签按组排，组之间有分隔；屏幕窄时一组一行
  const VIEWS = [
    {key:'home', label:'首页', icon:'sun', wide:true, own:true, group:'home'},
    {key:'today', label:'今日待办', icon:'today', group:'work'},
    {key:'focus', label:'重点客户', icon:'target', group:'work'},
    {key:'stage', label:'销售阶段', icon:'kanban', wide:true, group:'work'},
    {key:'all', label:'全部客户', icon:'list', group:'work'},
    {key:'field', label:'地推客户', icon:'tag', own:true, group:'work', needs:'field'},
    {key:'reports', label:'销售周报', icon:'note', wide:true, own:true, group:'deal', needs:'reports'},
    {key:'quotes', label:'报价与利润', icon:'percent', wide:true, own:true, group:'deal'},
    {key:'revive', label:'沉睡激活', icon:'refresh', wide:true, own:true, group:'deal'},
    {key:'calendar', label:'营销日历', icon:'calendar', wide:true, own:true, group:'deal'},
    {key:'inquiry', label:'询盘分析', icon:'radar', wide:true, own:true, group:'data'},
    {key:'stats', label:'数据概览', icon:'chart', wide:true, group:'data'},
  ].filter(v => !v.needs || CRM[v.needs]);
  const TODAY_MODES = [['follow', '客户跟进'], ['me', '我的承诺'], ['customer', '客户承诺'], ['confirm', '待确认']];
  const FOCUS_TABS = [
    {key:'all', label:'全部重点', test:M.isFocus},
    {key:'A', label:'A 类', test:r => r.grade === 'A'},
    {key:'B', label:'B 类', test:r => r.grade === 'B'},
    {key:'quote', label:'已报价', test:r => M.stageOf(r) === '已报价'},
    {key:'talk', label:'谈价格', test:r => M.stageOf(r) === '谈价格'},
    {key:'order', label:'已下单', test:r => M.stageOf(r) === '已下单'},
    {key:'star', label:'我的关注', test:r => r.star === true},
  ];
  const TODAY_GROUPS = [
    {key:'reply', title:'等我回复', hint:'客户发来消息，你还没回', empty:'没有客户在等你回复'},
    {key:'overdue', title:'已逾期跟进', hint:'过了该跟进的日子', empty:'没有逾期的跟进'},
    {key:'today', title:'今天需要跟进', hint:'按等级节奏或你预约的日期', empty:'今天没有要跟进的客户'},
    {key:'upcoming', title:'近期需要跟进', hint:'未来 7 天', empty:'未来 7 天没有安排'},
    {key:'rest', title:'暂无待办', hint:'还没到跟进时间', fold:true},
  ];
  const ALL_COLUMNS = [
    {label:'客户', sort:'name'}, {label:'等级 · 阶段', sort:'grade'}, {label:'需求'},
    {label:'跟进状态', sort:'due'}, {label:'', sort:''},
  ];

  // —— 状态（筛选、视图、选中的客户会记在本机浏览器里，刷新后还原）——
  const saved = (() => { try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch { return {}; } })();
  const arr = (x, ok) => Array.isArray(x) ? x.filter(ok) : [];
  const restoredFilter = {
    ...M.emptyFilter(),
    grades:arr(saved.filter?.grades, g => ['A', 'B', 'C', ''].includes(g)),
    country:typeof saved.filter?.country === 'string' ? saved.filter.country : '',
    stage:typeof saved.filter?.stage === 'string' ? saved.filter.stage : '',
    src:['fb', 'other'].includes(saved.filter?.src) ? saved.filter.src : '',
    flags:arr(saved.filter?.flags, f => f in M.FLAG_LABELS),
    metric:['reply', 'followup', 'A', 'quoted', 'cold'].includes(saved.filter?.metric) ? saved.filter.metric : '',
  };
  const state = {
    data:null, error:'', loading:false, staleSince:0,
    // 工作台默认打开首页（从 WhatsApp 的「客户」进来也是首页）；地址里带了 #view=… 就进那一页
    view:'home',
    todayMode:'follow', temp:null, focusChat:'', wb:null, wbError:'',
    stamp:0, showBlock:'',                 // 读过几次（商机和地推跟着重新读）；进来以后要滚到详情里的哪一块
    focusTab:FOCUS_TABS.some(t => t.key === saved.focusTab) ? saved.focusTab : 'all',
    sort:{today:M.SORTS[saved.sort?.today] ? saved.sort.today : 'priority', all:M.SORTS[saved.sort?.all] ? saved.sort.all : 'priority'},
    filter:restoredFilter,
    selected:typeof saved.selected === 'string' ? saved.selected : null,
    showRest:false, showHidden:false, showUnknown:false, moreOpen:false,
    limits:{}, drafts:new Map(), order:[], anchor:-1, lastOpened:null,
    memPanel:{open:false, scope:'focus', estimate:null, loading:false, error:''},
  };
  const rowNodes = new Map();
  const ui = {};

  function persist() {
    // 从首页点数字进来的临时筛选不存盘，存的是你原来的筛选
    const {q, day, ...filter} = state.temp ? state.temp.saved.filter : state.filter;
    void q; void day;
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({view:state.view, focusTab:state.focusTab, sort:state.sort,
        filter, selected:state.selected}));
    } catch {}
  }

  // —— 和本机服务、扩展后台通信 ——
  async function api(path, body) {
    const options = body ? {method:'POST', headers:{'X-V2T':'1', 'Content-Type':'application/json'}, body:JSON.stringify(body)}
      : {headers:{'X-V2T':'1'}};
    const response = await fetch(SERVER + path, {...options, cache:'no-store', signal:AbortSignal.timeout(15000)});
    const json = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(json.error || '本机服务没有响应（HTTP ' + response.status + '）');
    return json;
  }
  const worker = message => chrome.runtime.sendMessage({type:'crm', ...message})
    .catch(() => ({ok:false, error:'插件后台没有响应，请在 chrome://extensions 重新加载插件。'}));

  // —— 小工具 ——
  const option = (value, text) => { const o = make('option', '', text); o.value = value; return o; };
  function setOptions(select, list, value) {
    const key = list.map(([v, t]) => v + '\u0001' + t).join('|');
    if (select.dataset.key !== key) {
      select.dataset.key = key;
      select.replaceChildren(...list.map(([v, t]) => option(v, t)));
    }
    select.value = value;
  }
  let toastTimer;
  function toast(text, kind = 'ok', action = null) {
    if (!text) { ui.toast.hidden = true; return; }
    ui.toast.className = 'toast toast-' + kind;
    ui.toast.replaceChildren(icon(kind === 'error' ? 'alert' : 'check', 16), make('span', '', text));
    if (action) ui.toast.append(button(action.label, () => { ui.toast.hidden = true; action.run(); }, 'btn btn-sm btn-ghost toast-action'));
    ui.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { ui.toast.hidden = true; }, kind === 'error' ? 8000 : action ? 6000 : 3200);
  }
  function banner(content, kind = 'error', action) {
    if (!content) { ui.banner.hidden = true; ui.banner.replaceChildren(); return; }
    ui.banner.className = 'banner banner-' + kind;
    const text = make('div', 'banner-text');
    text.append(icon(kind === 'error' ? 'alert' : 'sparkles', 16));
    if (typeof content === 'string') text.append(make('span', '', content)); else text.append(content);
    ui.banner.replaceChildren(text);
    if (action) ui.banner.append(button(action.label, action.run, 'btn btn-sm'));
    ui.banner.hidden = false;
  }
  function whatsappLink(text, phone) {
    const link = make('a', 'link', text);
    link.href = phone ? 'https://web.whatsapp.com/send?phone=' + encodeURIComponent(phone) : 'https://web.whatsapp.com/';
    link.target = '_blank';
    link.rel = 'noopener';
    return link;
  }
  const isNarrow = () => typeof matchMedia === 'function' && matchMedia('(max-width: 1179px)').matches;
  const drawerMode = () => !!VIEWS.find(v => v.key === state.view)?.wide || isNarrow();
  const editing = node => {
    const el = document.activeElement;
    return !!el && !!node?.contains?.(el) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
  };

  // —— 页面骨架（只建一次，之后只更新内容）——
  function buildShell() {
    const root = document.getElementById('app');
    const top = make('header', 'topbar');
    const brand = make('div', 'brand');
    const mark = make('span', 'brand-mark');
    mark.append(icon('truck', 18));
    const names = make('div', 'brand-names');
    names.append(make('strong', '', '元启重卡'), make('span', 'brand-sep', '/'), make('span', 'brand-sub', '销售工作台'));
    brand.append(mark, names);
    const tools = make('div', 'top-tools');
    ui.sync = make('span', 'sync-state');
    ui.sync.append(make('i', 'sync-dot'), make('span', 'sync-text', '正在读取…'));
    ui.scoringWrap = make('label', 'switch');
    ui.scoring = make('input');
    ui.scoring.type = 'checkbox';
    ui.scoring.addEventListener('change', toggleScoring);
    ui.scoringText = make('span', 'switch-text', 'AI 记忆分析');
    ui.scoringWrap.append(ui.scoring, make('span', 'switch-track'), ui.scoringText);
    ui.scoringWrap.title = '客户发来新消息时，把上次分析之后的新消息交给 AI，更新这位客户的长期记忆和 A/B/C 等级。会用你的 AI 额度。打开看板和看详情不会调用 AI。';
    ui.memBtn = button('客户记忆', toggleMemPanel, 'btn', {icon:'memory', title:'历史初始化、发给 AI 的内容说明'});
    ui.memBadge = make('span', 'mem-badge');
    ui.memBtn.append(ui.memBadge);
    ui.login = make('a', 'link login', '去连接 AI');
    ui.login.href = SERVER + '/settings';
    ui.login.target = '_blank';
    ui.login.rel = 'noopener';
    ui.login.hidden = true;
    ui.syncBtn = button('立即同步', syncNow, 'btn', {icon:'refresh', title:'马上从 WhatsApp 网页版读一遍聊天列表'});
    tools.append(ui.sync, ui.scoringWrap, ui.login, ui.memBtn, ui.syncBtn);
    top.append(brand, tools);
    ui.memPanel = make('div', 'mem-panel');
    ui.memPanel.setAttribute('role', 'dialog');
    ui.memPanel.setAttribute('aria-label', '客户记忆');
    ui.memPanel.hidden = true;
    ui.memPanel.addEventListener('click', e => e.stopPropagation());

    ui.banner = make('div', 'banner');
    ui.banner.hidden = true;
    ui.metrics = make('section', 'metrics');
    ui.metrics.setAttribute('aria-label', '核心数据，点击可筛选');

    ui.controls = make('div', 'controls');
    ui.tabs = make('nav', 'tabs');
    ui.tabs.setAttribute('aria-label', '视图');
    ui.tabButtons = new Map();
    let group = '';
    for (const view of VIEWS) {
      if (group && view.group !== group) ui.tabs.append(make('i', 'tab-sep'));
      group = view.group;
      const b = button(view.label, () => switchView(view.key), 'tab tab-g-' + view.group, {icon:view.icon});
      const count = make('span', 'tab-count');
      b.append(count);
      b.dataset.view = view.key;
      ui.tabButtons.set(view.key, {b, count});
      ui.tabs.append(b);
    }
    ui.filters = buildFilters();
    ui.chips = make('div', 'active-filters');
    ui.controls.append(ui.tabs, ui.filters, ui.chips);

    ui.workspace = make('div', 'workspace');
    ui.main = make('main', 'pane-main');
    ui.detail = make('aside', 'pane-detail');
    ui.detail.setAttribute('aria-label', '客户详情');
    ui.workspace.append(ui.main, ui.detail);
    ui.scrim = make('div', 'scrim');
    ui.scrim.addEventListener('click', () => select(null));
    ui.footer = make('footer', 'foot',
      '客户资料只存在这台电脑上（个人目录 .config/wa-translate-team）。WhatsApp 网页版开着时每 3 分钟自动同步一次，只看最近 90 天有往来的单聊。' +
      'A 类 2 天、B 类 7 天、C 类和未打分 30 天没回音就提醒跟进。等级和阶段是 AI 的参考判断，以你和客户的实际沟通为准。');
    ui.toast = make('div', 'toast');
    ui.toast.setAttribute('role', 'status');
    ui.toast.hidden = true;
    root.replaceChildren(top, ui.banner, ui.metrics, ui.controls, ui.workspace, ui.footer, ui.scrim, ui.memPanel, ui.toast);
  }

  function buildFilters() {
    const bar = make('div', 'filterbar');
    const search = make('label', 'search');
    search.append(icon('search', 16));
    ui.q = make('input');
    ui.q.type = 'search';
    ui.q.placeholder = '搜名字、号码、国家、车型、品牌、港口、备注、AI 判断';
    ui.q.autocomplete = 'off';
    ui.q.setAttribute('aria-label', '搜索客户');
    let timer;
    ui.q.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => { state.filter.q = ui.q.value.trim(); state.limits = {}; render(); }, 120);
    });
    search.append(ui.q);

    ui.gradeChips = make('div', 'seg');
    ui.gradeChips.setAttribute('role', 'group');
    ui.gradeChips.setAttribute('aria-label', '按等级筛选，可多选');
    ui.gradeButtons = new Map();
    for (const [g, text] of [['A', 'A'], ['B', 'B'], ['C', 'C'], ['', '未打分']]) {
      const b = button(text, () => {
        const list = state.filter.grades;
        state.filter.grades = list.includes(g) ? list.filter(x => x !== g) : [...list, g];
        state.limits = {};
        render();
      }, 'seg-btn grade-chip-' + (g || 'none'));
      ui.gradeButtons.set(g, b);
      ui.gradeChips.append(b);
    }
    const selectBox = (label, key) => {
      const s = make('select', 'select');
      s.setAttribute('aria-label', label);
      s.addEventListener('change', () => { state.filter[key] = s.value; state.limits = {}; render(); });
      return s;
    };
    ui.country = selectBox('按号码所属国家筛选', 'country');
    ui.stage = selectBox('按销售阶段筛选', 'stage');
    ui.src = selectBox('按来源筛选', 'src');

    const moreWrap = make('div', 'more-wrap');
    ui.moreBtn = button('更多筛选', () => { state.moreOpen = !state.moreOpen; renderMore(); }, 'btn btn-ghost', {icon:'sliders'});
    ui.moreBadge = make('span', 'badge');
    ui.moreBtn.append(ui.moreBadge);
    ui.morePanel = make('div', 'popover');
    ui.morePanel.hidden = true;
    ui.morePanel.addEventListener('click', e => e.stopPropagation());
    moreWrap.append(ui.moreBtn, ui.morePanel);

    const right = make('div', 'filter-meta');
    ui.count = make('span', 'result-count');
    ui.clear = button('清空筛选', clearFilters, 'btn btn-ghost btn-sm', {icon:'x'});
    right.append(ui.count, ui.clear);
    bar.append(search, ui.gradeChips, ui.country, ui.stage, ui.src, moreWrap, right);
    return bar;
  }
  function renderMore() {
    ui.morePanel.hidden = !state.moreOpen;
    ui.moreBtn.setAttribute('aria-expanded', String(state.moreOpen));
    if (!state.moreOpen) return;
    const groups = [
      ['跟进', ['reply', 'overdue', 'handled']],
      ['客户', ['star', 'stale']],
      ['客户当地时间', ['day', 'night']],
      ['采购意向', ['iHigh', 'iLow', 'iUp', 'iDown', 'iReview']],
    ];
    ui.morePanel.replaceChildren();
    for (const [title, flags] of groups) {
      const box = make('div', 'pop-group');
      box.append(make('div', 'pop-title', title));
      for (const flag of flags) {
        const on = state.filter.flags.includes(flag);
        const b = button(M.FLAG_LABELS[flag], () => toggleFlag(flag), 'pop-item' + (on ? ' is-on' : ''),
          {icon:on ? 'check' : '', pressed:on});
        box.append(b);
      }
      ui.morePanel.append(box);
    }
  }
  function toggleFlag(flag) {
    const flags = state.filter.flags;
    let next = flags.includes(flag) ? flags.filter(f => f !== flag) : [...flags, flag];
    // 白天和夜间互斥
    if (flag === 'day' && next.includes('day')) next = next.filter(f => f !== 'night');
    if (flag === 'night' && next.includes('night')) next = next.filter(f => f !== 'day');
    state.filter.flags = next;
    state.limits = {};
    render();
  }
  function clearFilters() {
    state.filter = M.emptyFilter();
    ui.q.value = '';
    state.limits = {};
    render();
  }
  function switchView(key) {
    if (state.view === key) return;
    // 离开临时筛选：还原你原来的筛选
    if (state.temp && key !== 'today') exitTemp(false);
    if (key !== 'quotes') state.focusChat = '';
    state.view = key;
    state.moreOpen = false;
    if (typeof scrollTo === 'function') scrollTo(0, 0);
    render();
  }

  // —— 顶栏 ——
  function renderTop(now) {
    const data = state.data;
    const dot = ui.sync.children[0], text = ui.sync.children[1];
    let tone = 'off', words = '还没同步过';
    if (data?.synced) {
      const age = now - data.synced;
      tone = age < 5 * M.MINUTE ? 'ok' : age < 30 * M.MINUTE ? 'late' : 'off';
      words = (age < M.MINUTE ? '刚刚' : M.duration(age) + '前') + '同步';
    }
    if (state.error) { tone = 'error'; words = '连不上本机服务'; }
    dot.className = 'sync-dot sync-' + tone;
    text.textContent = words;
    ui.sync.title = data?.synced ? '上次从 WhatsApp 网页版同步：' + M.stamp(data.synced, now) +
      (tone === 'off' ? '。WhatsApp 网页版没开着时不会更新。' : '') : '打开 WhatsApp 网页版后会自动同步';
    if (data) {
      ui.scoring.checked = !!data.settings?.scoring;
      ui.scoringText.textContent = data.chatgpt ? 'AI 记忆分析' : 'AI 记忆分析（未登录）';
      ui.login.hidden = !!data.chatgpt;
      const badge = CRM.memory.jobBadge(data.memory?.job) || CRM.memory.jobBadge(data.memory?.uses).replace('初始化', '补识别');
      ui.memBadge.textContent = badge;
      ui.memBadge.hidden = !badge;
      ui.memBtn.classList.toggle('is-on', state.memPanel.open);
    }
    renderMemPanel();
  }

  // —— 顶部指标 ——
  function renderMetrics(rows, now) {
    ui.metrics.replaceChildren();
    for (const m of M.metrics(rows, now)) {
      const on = m.key === 'all' ? false : state.filter.metric === m.key;
      const b = make('button', 'metric' + (on ? ' is-on' : '') + (m.value ? '' : ' is-zero') + (m.tone ? ' tone-' + m.tone : ''));
      b.type = 'button';
      b.setAttribute('aria-pressed', String(on));
      b.title = m.key === 'all' ? '清空筛选，查看全部客户' : on ? '再点一次取消筛选' : '只看这些客户';
      const head = make('span', 'metric-head');
      head.append(icon(m.icon, 16), make('span', 'metric-label', m.label));
      const value = make('span', 'metric-value');
      value.append(make('strong', '', m.value), make('span', 'unit', '位'));
      b.append(head, value, make('span', 'metric-aux', m.aux));
      b.addEventListener('click', () => {
        if (m.key === 'all') { clearFilters(); switchView('all'); return; }
        state.filter.metric = on ? '' : m.key;
        state.limits = {};
        render();
      });
      ui.metrics.append(b);
    }
  }

  // —— 视图标签和筛选栏 ——
  function renderTabs(visible, now) {
    const counts = {
      today:visible.filter(r => ['reply', 'overdue', 'today'].includes(M.todayGroup(r, now))).length,
      focus:visible.filter(M.isFocus).length,
      all:visible.length,
    };
    // 询盘分析：今天（北京时间）新增的客户数
    const today = state.data?.inquiry?.today;
    if (today) counts.inquiry = (state.data.rows || []).filter(r => r.inq?.type === 'inquiry' && r.inq.day === today).length;
    if (state.wb) {
      counts.quotes = (state.wb.quotes || []).filter(q => q.state === 'review').length || undefined;
      counts.revive = (state.wb.revive?.candidates || []).length || undefined;
      if (state.wb.weekly) counts.reports = '!';           // 上周周报没定稿、没送到或有冲突
    }
    for (const [key, {b, count}] of ui.tabButtons) {
      b.classList.toggle('is-on', key === state.view);
      b.setAttribute('aria-current', key === state.view ? 'page' : 'false');
      count.textContent = counts[key] !== undefined ? String(counts[key]) : '';
      count.hidden = counts[key] === undefined;
    }
  }
  function renderFilters(rows, visible) {
    const f = state.filter;
    for (const [g, b] of ui.gradeButtons) {
      const on = f.grades.includes(g);
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', String(on));
      b.title = (g ? g + ' 类 ' : '未打分 ') + rows.filter(r => (r.grade || '') === g).length + ' 位';
    }
    const countries = new Map();
    for (const r of rows) if (r.country) countries.set(r.country, (countries.get(r.country) || 0) + 1);
    const countryList = [...countries].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'));
    if (f.country && !countries.has(f.country)) countryList.push([f.country, 0]);
    setOptions(ui.country, [['', '全部国家'], ...countryList.map(([c, n]) => [c, c + '  ' + n])], f.country);
    const stages = [...M.PIPELINE, ...M.SIDE, M.UNKNOWN_STAGE];
    setOptions(ui.stage, [['', '全部阶段'], ...stages.map(s => [s, s === M.UNKNOWN_STAGE ? '尚未识别阶段' : s])], f.stage);
    setOptions(ui.src, [['', '全部来源'], ['fb', 'Facebook 广告'], ['other', '来源未识别']], f.src);
    ui.country.classList.toggle('is-on', !!f.country);
    ui.stage.classList.toggle('is-on', !!f.stage);
    ui.src.classList.toggle('is-on', !!f.src);
    ui.moreBadge.textContent = f.flags.length ? String(f.flags.length) : '';
    ui.moreBadge.hidden = !f.flags.length;
    ui.moreBtn.classList.toggle('is-on', f.flags.length > 0);
    const active = M.filterActive(f);
    ui.count.replaceChildren(make('strong', '', visible.length), make('span', '', ' / ' + rows.length + ' 位客户'));
    ui.count.classList.toggle('is-filtered', active);
    ui.clear.hidden = !active;
    if (ui.q.value.trim() !== f.q && document.activeElement !== ui.q) ui.q.value = f.q;
    renderMore();
  }
  function renderChips(now) {
    const f = state.filter;
    const chips = [];
    if (state.temp && state.view === 'today') {
      ui.chips.replaceChildren();
      ui.chips.hidden = false;
      const t = make('span', 'chips-label temp-label', '从首页进入：' + state.temp.label + '（整个账号，暂时没用你原来的筛选）');
      ui.chips.append(icon('funnel', 14), t, button('退出临时筛选', () => exitTemp(false), 'chip chip-temp', {icon:'x'}),
        button('回首页', () => exitTemp(true), 'btn btn-ghost btn-sm'));
      return;
    }
    const add = (text, clear) => chips.push([text, clear]);
    const metricNames = {reply:'等我回复', followup:'今日及逾期跟进', A:'A 类重点客户', quoted:'已报价 / 谈价格', cold:'超过 14 天未联系'};
    if (f.metric) add(metricNames[f.metric], () => { f.metric = ''; });
    if (f.day !== null) {
      const day = M.calendar([], now)[f.day];
      add((f.day === 0 ? '今天及逾期' : day.week + ' ' + day.date) + ' 的跟进', () => { f.day = null; });
    }
    if (f.q) add('搜索「' + f.q + '」', () => { f.q = ''; ui.q.value = ''; });
    for (const g of f.grades) add(g ? g + ' 类' : '未打分', () => { f.grades = f.grades.filter(x => x !== g); });
    if (f.country) add(f.country, () => { f.country = ''; });
    if (f.stage) add(f.stage === M.UNKNOWN_STAGE ? '尚未识别阶段' : f.stage, () => { f.stage = ''; });
    if (f.src) add(f.src === 'fb' ? 'Facebook 广告' : '来源未识别', () => { f.src = ''; });
    for (const flag of f.flags) add(M.FLAG_LABELS[flag], () => { f.flags = f.flags.filter(x => x !== flag); });
    ui.chips.replaceChildren();
    ui.chips.hidden = !chips.length;
    if (!chips.length) return;
    ui.chips.append(make('span', 'chips-label', '筛选中'));
    for (const [text, clear] of chips) {
      const chip = button(text, () => { clear(); state.limits = {}; render(); }, 'chip', {title:'去掉这个条件'});
      chip.append(icon('x', 12));
      ui.chips.append(chip);
    }
  }

  // —— 一行客户（今日待办、全部客户共用）——
  function needCell(row) {
    const cell = make('div', 'cell need');
    const need = M.needInfo(row);
    const mem = M.memory(row);
    // 没有图标的第二行缩进到和上一行文字对齐；鼠标停上去能看到没显示完的全文
    const line = (cls, iconName, text, title) => {
      const l = make('div', 'line ' + cls + (iconName ? '' : ' no-icon'));
      if (iconName) l.append(icon(iconName, 14));
      l.append(make('span', 'ellipsis', text));
      if (title) l.title = text + '\n' + title;
      return l;
    };
    const destLine = cls => line(cls, 'pin', M.placeText(need.dest),
      '目的港 / 目的国家（客户原话' + (M.placeText(need.dest) === need.dest ? '' : '：' + need.dest) + '）');
    const pending = need.missing.filter(x => !(need.main && x === '车型'));
    if (need.main) {
      cell.append(line('l1', 'truck', need.main, '客户原话里提到的需求'));
      cell.append(need.dest ? destLine('l2') : line('l2 muted', '', '待确认：' + pending.join(' · ')));
    } else if (need.dest) {
      cell.append(destLine('l1'), line('l2 muted', '', '待确认：车型 · 数量'));
    } else if (mem.note) {
      cell.append(line('l1 note', 'note', mem.note, '你的备注'), line('l2 muted', '', M.NEED_STATE_TEXT[need.state] || '需求待确认'));
    } else if (need.state === 'empty' || need.state === 'partial') {
      // 没提取到需求时，把 AI 的判断放宽到两行；连判断也没有就写清楚还差什么
      if (row.ai?.reason) {
        const why = line('l1 muted need-why', 'sparkles', row.ai.reason, 'AI 的判断。暂未提取到需求');
        why.querySelector('.ellipsis').className = 'clamp2';
        cell.append(why);
      } else {
        cell.append(line('l1 muted', 'sparkles', '暂未提取到需求'), line('l2 muted', '', '待确认：' + need.missing.join(' · ')));
      }
    } else {
      cell.append(line('l1 muted state-' + need.state, need.state === 'failed' ? 'alert' : need.state === 'analyzing' ? 'refresh' : '',
        M.NEED_STATE_TEXT[need.state]), line('l2 muted', '', need.state === 'failed' ? row.error || '稍后会自动重试' : need.state === 'unscored' ? '有新来信时会自动分析' : ''));
    }
    return cell;
  }
  function whoCell(row, now) {
    const id = M.identity(row);
    const cell = make('div', 'cell who');
    const l1 = make('div', 'line l1');
    l1.append(make('strong', 'name ellipsis', id.title));
    if (row.src === 'fb') {
      const ad = make('span', 'tag tag-ad');
      ad.append(icon('megaphone', 12), make('span', '', '广告'));
      ad.title = '从 Facebook / Instagram 广告来的询盘';
      l1.append(ad);
    }
    if (row.unread) l1.append(U.pill('tag tag-unread', '未读 ' + row.unread, 'WhatsApp 里还有 ' + row.unread + ' 条未读'));
    const l2 = make('div', 'line l2 muted');
    if (row.country) l2.append(make('span', 'country', row.country));
    const local = U.localTag(row, now);
    if (local) l2.append(local);
    if (!id.isPhone && id.tail) l2.append(make('span', 'tail', '尾号 ' + id.tail));
    cell.append(l1, l2);
    cell.title = id.isPhone ? id.title : id.title + '  ' + id.phoneText;
    return cell;
  }
  function tagCell(row) {
    const cell = make('div', 'cell tags');
    const l1 = make('div', 'line l1');
    l1.append(U.gradeBadge(row));
    const stage = U.stageChip(M.stageOf(row));
    if (stage) l1.append(stage);
    cell.append(l1);
    // 第二行：意向分在最前面，后面是约定、分析状态、成交阻碍；放不下就换行，不压到旁边的「需求」
    const l2 = make('div', 'line l2 muted');
    const intent = row.wb?.intent;
    if (intent && intent.score !== null && intent.score !== undefined && intent.status !== 'won') {
      const ch = intent.change && !intent.change.first && intent.change.delta ? (intent.change.delta > 0 ? ' ↑' : ' ↓') + Math.abs(intent.change.delta) : '';
      l2.append(U.pill('intent-pill' + (ch.includes('↑') ? ' is-up' : ch ? ' is-down' : ''), '意向 ' + intent.score + ch,
        '采购意向 0–100（按客户原话里的采购信号算，不是成交概率）' + (intent.change?.reason ? '：' + intent.change.reason : '')));
    }
    const lights = row.wb || {};
    if (lights.me || lights.customer) {
      const text = [lights.me ? '我答应 ' + lights.me : '', lights.customer ? '客户答应 ' + lights.customer : '']
        .filter(Boolean).join(' · ') + (lights.overdue ? '（逾期 ' + lights.overdue + '）' : '');
      l2.append(U.pill('task-pill' + (lights.overdue ? ' is-late' : ''), text, text + '\n双方未完成的约定'));
    }
    if (row.aiStale) l2.append(U.pill('flag-stale', '分析待更新', '有新来信：上次分析之后客户又发了消息'));
    else if (row.scoring === 'working' || row.scoring === 'queued') l2.append(make('span', '', '分析中…'));
    else if (row.blockers?.length) {
      const block = make('span', 'blk');
      block.append(icon('flag', 12), make('span', 'ellipsis', row.blockers.join('、')));
      block.title = '成交阻碍：' + row.blockers.join('、');
      l2.append(block);
    }
    if (l2.children.length) cell.append(l2);
    return cell;
  }
  function statusCell(row, now) {
    const cell = make('div', 'cell state');
    const info = M.statusInfo(row, now, state.data.intervals);
    const l2 = make('div', 'line l2 muted ellipsis', info.sub);
    cell.append(U.statusLine(info, 'line l1'), l2);
    cell.title = [info.label, info.sub].filter(Boolean).join('\n');
    return cell;
  }
  function actionCell(row) {
    const cell = make('div', 'cell actions');
    if (row.bucket === 'reply') {
      cell.append(button('', () => markHandled(row), 'icon-btn handled-btn', {icon:'checkCircle',
        title:'本轮已处理：客户只回了 OK / Thanks 这类话，不用再回。只改看板，不发消息、不改已读；客户再来新消息会自动回到「等我回复」',
        aria:'标记本轮已处理'}));
    }
    cell.append(button('打开聊天', () => openChat(row), 'btn btn-sm btn-chat', {icon:'chat', title:'在 WhatsApp 网页版打开这个聊天'}));
    return cell;
  }
  function rowNode(row, now) {
    const node = make('div', 'crow' + (row.id === state.selected ? ' is-selected' : '') +
      (row.id === state.lastOpened ? ' was-opened' : '') + (row.grade === 'A' ? ' is-a' : ''));
    node.dataset.id = row.id;
    node.tabIndex = 0;
    node.setAttribute('role', 'button');
    node.setAttribute('aria-label', M.identity(row).title);
    node.append(U.starButton(row, toggleStar, 15), U.avatar(row, '', {flag:true}), whoCell(row, now), tagCell(row), needCell(row),
      statusCell(row, now), actionCell(row));
    node.addEventListener('click', () => select(row.id));
    node.addEventListener('dblclick', () => openChat(row));
    node.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target === node) openChat(row); });
    rowNodes.set(row.id, node);
    state.order.push(row.id);
    return node;
  }
  function moreButton(key, total, label = '显示更多') {
    const shown = state.limits[key] || PAGE;
    if (total <= shown) return null;
    return button(label + '（还有 ' + (total - shown) + ' 位）', () => { state.limits[key] = shown + PAGE * 2; render(); },
      'btn btn-ghost more', {icon:'chevronDown'});
  }
  function listBox(rows, now, key) {
    const box = make('div', 'list');
    const shown = state.limits[key] || PAGE;
    for (const row of rows.slice(0, shown)) box.append(rowNode(row, now));
    const more = moreButton(key, rows.length);
    if (more) box.append(more);
    return box;
  }
  function emptyBox(title, text, action) {
    const box = make('div', 'empty');
    box.append(icon('inbox', 28), make('strong', '', title));
    if (text) box.append(make('p', '', text));
    if (action) box.append(button(action.label, action.run, 'btn btn-sm'));
    return box;
  }
  const filteredEmpty = () => emptyBox('没有符合筛选的客户', '换个条件，或者清空筛选看看。', {label:'清空筛选', run:clearFilters});
  function abSummary(rows) {
    const a = rows.filter(r => r.grade === 'A').length, b = rows.filter(r => r.grade === 'B').length;
    return [a ? 'A 类 ' + a : '', b ? 'B 类 ' + b : ''].filter(Boolean).join(' · ');
  }
  function sortSelect(scope) {
    const s = make('select', 'select select-sm');
    s.setAttribute('aria-label', '排序');
    setOptions(s, Object.entries(M.SORTS).filter(([k]) => scope === 'all' || k !== 'name').map(([k, v]) => [k, '排序：' + v.label]), state.sort[scope]);
    s.title = M.SORTS[state.sort[scope]].hint;
    s.addEventListener('change', () => { state.sort[scope] = s.value; render(); });
    return s;
  }
  const nightOf = now => r => !!M.localInfo(r.zones, now)?.night;

  // —— 视图一：今日待办 ——
  function todayModeBar() {
    const counts = CRM.wb.taskCounts(state.wb);
    const bar = make('div', 'seg today-modes');
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', '今日待办看什么');
    for (const [key, label] of TODAY_MODES) {
      const n = key === 'follow' ? '' : counts[key] === null ? ' —' : ' ' + counts[key];
      bar.append(button(label + n, () => {
        state.todayMode = key;
        if (state.temp) state.temp.label = label;
        render();
      }, 'seg-btn' + (state.todayMode === key ? ' is-on' : ''), {pressed:state.todayMode === key}));
    }
    return bar;
  }
  function renderToday(visible, rows, now) {
    if (state.todayMode !== 'follow') {
      CRM.wbViews.renderTaskList(ui.main, wbCtx(now), state.todayMode, todayModeBar());
      return;
    }
    const frag = [todayModeBar()];
    const noDay = rows.filter(r => M.matches(r, {...state.filter, day:null}, now));
    const calendarBox = make('section', 'panel calendar-panel');
    const head = make('div', 'panel-head');
    head.append(make('h2', '', '未来 7 天跟进'), make('span', 'muted', '点日期只看那天要跟进的客户（不含等我回复）'));
    calendarBox.append(head);
    CRM.renderCalendar(calendarBox, M.calendar(noDay, now), state.filter.day, offset => {
      state.filter.day = state.filter.day === offset ? null : offset;
      state.limits = {};
      render();
    });
    frag.push(calendarBox);

    const groups = Object.fromEntries(TODAY_GROUPS.map(g => [g.key, []]));
    for (const r of visible) groups[M.todayGroup(r, now)].push(r);
    const bar = make('div', 'view-bar');
    const summary = make('div', 'view-title');
    summary.append(make('h2', '', '今日待办'));
    const todo = groups.overdue.length + groups.today.length;
    summary.append(make('span', 'muted', groups.reply.length || todo ?
      '先回复 ' + groups.reply.length + ' 位，再跟进 ' + todo + ' 位' : '眼下没有必须处理的客户'));
    bar.append(summary, sortSelect('today'));
    frag.push(bar);

    const active = M.filterActive(state.filter);
    for (const g of TODAY_GROUPS) {
      const list = M.sortRows(groups[g.key], state.sort.today, now, nightOf(now));
      if (g.key === 'rest' && !list.length && !active) continue;
      const section = make('section', 'group group-' + g.key);
      const gh = make('div', 'group-head');
      const title = make('div', 'group-title');
      title.append(make('i', 'group-dot'), make('h3', '', g.title), make('span', 'group-count', list.length));
      const ab = abSummary(list);
      if (ab) title.append(make('span', 'group-ab', '其中 ' + ab));
      if (g.key === 'reply' && list.length) {
        const longest = Math.max(...list.map(r => now - r.since));
        title.append(make('span', 'group-hint', '等得最久 ' + M.duration(longest)));
      } else {
        title.append(make('span', 'group-hint', g.hint));
      }
      gh.append(title);
      const open = !g.fold || state.showRest || active;
      if (g.fold && list.length) {
        if (!active) gh.append(button(state.showRest ? '收起' : '展开', () => { state.showRest = !state.showRest; render(); },
          'btn btn-ghost btn-sm', {icon:state.showRest ? 'chevronDown' : 'chevronRight'}));
        const unscored = list.filter(r => !r.grade).length;
        if (unscored && !state.filter.grades.includes('')) {
          gh.append(button('其中 ' + unscored + ' 位未打分 · 只看这些', () => {
            state.filter.grades = [''];
            state.limits = {};
            render();
          }, 'btn btn-ghost btn-sm'));
        }
      }
      section.append(gh);
      if (!list.length) {
        const none = make('div', 'group-empty');
        none.append(icon('check', 14), make('span', '', active ? '没有符合筛选的客户' : g.empty));
        section.append(none);
      } else if (open) {
        section.append(listBox(list, now, 'today-' + g.key));
      }
      frag.push(section);
    }
    if (!visible.length && active) frag.push(filteredEmpty());
    ui.main.replaceChildren(...frag);
  }

  // —— 视图二：重点客户 ——
  function cardNode(row, now) {
    const id = M.identity(row);
    const card = make('article', 'card' + (row.id === state.selected ? ' is-selected' : '') + (row.grade === 'A' ? ' is-a' : ''));
    card.dataset.id = row.id;
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', id.title);
    const top = make('div', 'card-top');
    const who = make('div', 'card-who');
    const name = make('div', 'card-name');
    name.append(make('strong', 'ellipsis', id.title));
    if (row.src === 'fb') name.append(U.pill('tag tag-ad', '广告', '广告来的询盘'));
    const sub = make('div', 'card-sub muted');
    if (row.country) sub.append(make('span', '', row.country));
    const local = U.localTag(row, now);
    if (local) sub.append(local);
    who.append(name, sub);
    const badges = make('div', 'card-badges');
    badges.append(U.gradeBadge(row));
    const stage = U.stageChip(M.stageOf(row));
    if (stage) badges.append(stage);
    top.append(U.avatar(row, 'md', {flag:true}), who, badges, U.starButton(row, toggleStar, 15));
    card.append(top);

    const need = M.needInfo(row);
    const needLine = make('div', 'card-need');
    if (need.main || need.dest) {
      needLine.append(icon('truck', 14), make('span', 'ellipsis', [need.main, M.placeText(need.dest)].filter(Boolean).join('  →  ')));
    } else {
      needLine.classList.add('muted');
      needLine.append(icon('truck', 14), make('span', '', need.state === 'empty' || need.state === 'partial' ? '需求待确认' : M.NEED_STATE_TEXT[need.state]));
    }
    card.append(needLine);
    const mem = M.memory(row);
    const story = mem.note || mem.reason;
    if (story) {
      const p = make('p', 'card-story' + (mem.note ? ' is-note' : ''), story);
      p.title = mem.note ? '你的备注' : 'AI 的判断';
      card.append(p);
    }
    if (row.blockers?.length) {
      const b = make('div', 'card-block muted');
      b.append(icon('flag', 12), make('span', 'ellipsis', '阻碍：' + row.blockers.join('、')));
      card.append(b);
    }
    const foot = make('div', 'card-foot');
    const info = M.statusInfo(row, now, state.data.intervals);
    const meta = make('div', 'card-meta');
    meta.append(U.statusLine(info));
    const when = [row.last ? '上次联系 ' + M.dayLabel(row.last, now) : '',
      info.kind === 'reply' ? '' : '下次 ' + M.dayLabel(row.due, now)].filter(Boolean).join(' · ');
    meta.append(make('span', 'muted small', when));
    foot.append(meta, button('打开聊天', () => openChat(row), 'btn btn-sm btn-chat', {icon:'chat'}));
    card.append(foot);
    card.addEventListener('click', () => select(row.id));
    card.addEventListener('dblclick', () => openChat(row));
    card.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target === card) openChat(row); });
    rowNodes.set(row.id, card);
    state.order.push(row.id);
    return card;
  }
  function renderFocus(visible, now) {
    const bar = make('div', 'view-bar');
    const tabs = make('div', 'seg seg-tabs');
    tabs.setAttribute('role', 'tablist');
    for (const t of FOCUS_TABS) {
      const n = visible.filter(r => M.isFocus(r) && t.test(r)).length;
      const b = button(t.label, () => { state.focusTab = t.key; state.limits = {}; render(); },
        'seg-btn' + (state.focusTab === t.key ? ' is-on' : ''), {pressed:state.focusTab === t.key});
      b.append(make('span', 'seg-count', n));
      tabs.append(b);
    }
    bar.append(tabs);
    const tab = FOCUS_TABS.find(t => t.key === state.focusTab);
    const list = M.focusSort(visible.filter(r => M.isFocus(r) && tab.test(r)), now);
    const hint = make('p', 'view-hint muted',
      'A/B 类、已报价、谈价格、已下单和你关注的客户。不管要不要跟进都在这里，按离成交远近排。');
    const grid = make('div', 'cards');
    const shown = state.limits.focus || PAGE;
    for (const row of list.slice(0, shown)) grid.append(cardNode(row, now));
    const parts = [bar, hint];
    if (list.length) parts.push(grid); else parts.push(M.filterActive(state.filter) ? filteredEmpty() :
      emptyBox('这里还没有客户', '客户打分后，A/B 类和已报价、谈价格的客户会出现在这里；也可以在客户详情里点星标关注任何客户。'));
    const more = moreButton('focus', list.length);
    if (more) parts.push(more);
    ui.main.replaceChildren(...parts);
  }

  // —— 视图三：销售阶段 ——
  function miniCard(row, now) {
    const id = M.identity(row);
    const card = make('div', 'kcard' + (row.id === state.selected ? ' is-selected' : '') + (row.grade === 'A' ? ' is-a' : ''));
    card.dataset.id = row.id;
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', id.title);
    const l1 = make('div', 'kcard-top');
    l1.append(U.avatar(row, 'sm'), make('strong', 'ellipsis', id.title), U.gradeBadge(row));
    if (row.star) { const s = icon('star', 12, 'star-mark'); l1.append(s); }
    const l2 = make('div', 'kcard-sub muted');
    if (row.country) l2.append(make('span', '', row.country));
    const local = U.localTag(row, now);
    if (local) l2.append(local);
    card.append(l1, l2);
    const need = M.needInfo(row);
    if (need.main) {
      const n = make('div', 'kcard-need');
      n.append(icon('truck', 12), make('span', 'ellipsis', need.main));
      card.append(n);
    }
    const info = M.statusInfo(row, now, state.data.intervals);
    const foot = make('div', 'kcard-foot');
    foot.append(U.statusLine(info, 'small'), make('span', 'muted small', M.dayLabel(row.last, now)));
    card.append(foot);
    card.addEventListener('click', () => select(row.id));
    card.addEventListener('dblclick', () => openChat(row));
    card.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target === card) openChat(row); });
    rowNodes.set(row.id, card);
    state.order.push(row.id);
    return card;
  }
  function column(stage, list, now, cls = '') {
    const col = make('section', 'kcol ' + cls);
    const head = make('div', 'kcol-head');
    head.append(U.stageChip(stage), make('span', 'kcol-count', list.length));
    const ab = abSummary(list);
    if (ab) head.append(make('span', 'kcol-ab muted', ab));
    col.append(head);
    const body = make('div', 'kcol-body');
    const key = 'stage-' + stage;
    const shown = state.limits[key] || 30;
    for (const r of list.slice(0, shown)) body.append(miniCard(r, now));
    if (!list.length) body.append(make('div', 'kcol-empty muted', '暂无'));
    const more = list.length > shown ? button('还有 ' + (list.length - shown) + ' 位', () => { state.limits[key] = shown + 60; render(); }, 'btn btn-ghost btn-sm more') : null;
    if (more) body.append(more);
    col.append(body);
    return col;
  }
  function renderStage(visible, now) {
    const cols = M.stageColumns(visible);
    const sortList = list => M.sortRows(list, 'priority', now, nightOf(now));
    const bar = make('div', 'view-bar');
    const title = make('div', 'view-title');
    title.append(make('h2', '', '销售阶段'), make('span', 'muted', '阶段来自 AI 对聊天的判断，这里只展示，暂不支持手动拖动修改'));
    bar.append(title);
    const board = make('div', 'kanban');
    for (const s of M.PIPELINE) board.append(column(s, sortList(cols.get(s)), now));
    const side = make('div', 'kanban kanban-side');
    for (const s of M.SIDE) side.append(column(s, sortList(cols.get(s)), now, 'is-side'));
    const unknown = sortList(cols.get(M.UNKNOWN_STAGE));
    const holder = make('section', 'unknown');
    const uh = make('div', 'group-head');
    const ut = make('div', 'group-title');
    ut.append(U.stageChip('', '尚未识别阶段'), make('span', 'group-count', unknown.length),
      make('span', 'group-hint', '多数是还没打分的客户，打分后会自动归到上面的阶段'));
    uh.append(ut);
    if (unknown.length) {
      uh.append(button(state.showUnknown ? '收起' : '展开', () => { state.showUnknown = !state.showUnknown; render(); },
        'btn btn-ghost btn-sm', {icon:state.showUnknown ? 'chevronDown' : 'chevronRight'}));
    }
    holder.append(uh);
    if (state.showUnknown && unknown.length) {
      const grid = make('div', 'kgrid');
      const shown = state.limits.unknown || PAGE;
      for (const r of unknown.slice(0, shown)) grid.append(miniCard(r, now));
      holder.append(grid);
      const more = moreButton('unknown', unknown.length);
      if (more) holder.append(more);
    }
    const sideWrap = make('div', 'kanban-bottom');
    sideWrap.append(side, holder);
    ui.main.replaceChildren(bar, board, sideWrap);
  }

  // —— 视图四：全部客户 ——
  function renderAll(visible, now) {
    const bar = make('div', 'view-bar');
    const title = make('div', 'view-title');
    title.append(make('h2', '', '全部客户'), make('span', 'muted', '最近 90 天有往来的单聊，包括还不用跟进的客户'));
    bar.append(title, sortSelect('all'));
    const parts = [bar];
    if (!visible.length) parts.push(M.filterActive(state.filter) ? filteredEmpty() : emptyBox('还没有客户', ''));
    else {
      const head = make('div', 'crow crow-head');
      head.append(make('span', ''), make('span', ''));
      for (const col of ALL_COLUMNS) {
        if (!col.sort) { head.append(make('span', 'th', col.label)); continue; }
        const on = state.sort.all === col.sort;
        const b = button(col.label, () => { state.sort.all = col.sort; render(); }, 'th th-sort' + (on ? ' is-on' : ''),
          {title:'按' + M.SORTS[col.sort].label + '排序'});
        if (on) b.append(icon('chevronDown', 12));
        head.append(b);
      }
      parts.push(head, listBox(M.sortRows(visible, state.sort.all, now, nightOf(now)), now, 'all'));
    }
    const hidden = state.data.hidden || [];
    if (hidden.length) {
      const box = make('section', 'hidden-box');
      box.append(button((state.showHidden ? '收起' : '查看') + '已隐藏的 ' + hidden.length + ' 位（标记为不是客户）',
        () => { state.showHidden = !state.showHidden; render(); }, 'btn btn-ghost btn-sm', {icon:'eyeOff'}));
      if (state.showHidden) {
        const list = make('div', 'list list-compact');
        for (const item of hidden) {
          const line = make('div', 'hidden-line');
          const id = M.identity(item);
          line.append(U.avatar(item, '', {flag:true}), make('span', 'ellipsis', id.title), make('span', 'muted', item.country || ''),
            button('恢复', () => change(item, {hidden:false}, '已恢复「' + id.title + '」'), 'btn btn-sm', {icon:'undo'}));
          list.append(line);
        }
        box.append(list);
      }
      parts.push(box);
    }
    ui.main.replaceChildren(...parts);
  }

  // —— 视图五：数据概览 ——
  function renderStats(visible, rows, now) {
    const bar = make('div', 'view-bar');
    const title = make('div', 'view-title');
    title.append(make('h2', '', '数据概览'), make('span', 'muted', M.filterActive(state.filter) ?
      '基于当前筛选的 ' + visible.length + ' / ' + rows.length + ' 位客户' : '全部 ' + rows.length + ' 位客户 · 点图表可以筛选客户列表'));
    bar.append(title);
    const box = make('div', 'stats');
    CRM.renderStats(box, {rows:visible, now, intervals:state.data.intervals, pick:(patch, label) => {
      Object.assign(state.filter, patch);
      state.limits = {};
      state.view = 'all';
      toast('已筛选：' + label + '，在「全部客户」里查看');
      render();
    }});
    ui.main.replaceChildren(bar, box);
  }

  // —— 视图六：询盘分析（crm-inquiry.js）——
  function renderInquiry(rows, now) {
    CRM.inquiryView.render(ui.main, {
      rows, now, dataNow:state.data.now || 0, data:state.data, synced:state.data.synced, intervals:state.data.intervals,
      chatgpt:!!state.data.chatgpt, selected:state.selected, api, worker, toast, select, openChat, toggleStar, inqEdit,
      rerender:() => { if (state.view === 'inquiry') render(); }, reload:load,
    });
  }

  // —— 详情面板 ——
  function renderDetail(now, force = false) {
    const row = state.data?.rows.find(r => r.id === state.selected) || null;
    const drawer = drawerMode();
    document.body.classList.toggle('drawer-open', drawer && !!row);
    document.body.classList.toggle('drawer-mode', drawer);
    if (!force && editing(ui.detail) && ui.detail.dataset.id === (row?.id || '')) return;
    ui.detail.dataset.id = row?.id || '';
    if (!row) {
      CRM.renderDetailEmpty(ui.detail, {now, rows:state.data?.rows || [], hasSelection:!!state.selected});
      return;
    }
    CRM.renderDetail(ui.detail, row, {
      now, intervals:state.data.intervals, blockers:state.data.blockers || [], drafts:state.drafts,
      change, toggleStar, markHandled, rescore, openChat, close:() => select(null),
      next:() => step(1), prev:() => step(-1), toast,
      position:state.order.indexOf(row.id), total:state.order.length,
      mem:memFor(row), voice:voiceFor(row), voiceOp, memEdit, initOne, fillOne, reloadMemory:r => { memo.delete(r.id); renderDetail(Date.now(), true); },
      refresh:() => renderDetail(Date.now(), true), memoryEnabled:!!state.data.settings?.scoring,
      inqEdit, today:state.data.inquiry?.today || '',
      wbSections:r => CRM.wbViews.detailSections(r, wbCtx(now)),
    });
  }

  // —— 工作台（约定、意向、报价、激活）共用的上下文 ——
  function wbCtx(now) {
    return {rows:state.data?.rows || [], wb:state.wb, wbError:state.wbError, now, api, worker, toast, select, openChat,
      post:wbPost, drill, go, rerender:() => render(), focusChat:state.focusChat, synced:state.data?.synced || 0, syncNow,
      account:state.data?.memory?.account?.id || '', stamp:state.stamp, selected:state.selected, change, changed:load,
      track:(id, node) => { rowNodes.set(id, node); state.order.push(id); }, untrack:() => { rowNodes.clear(); state.order = []; },
      current:() => state.selected,
      redraw:(chat, force = false) => { if (state.selected === chat) { renderDetail(Date.now(), force); showBlock(); } }};
  }
  // 从侧栏点「看依据」进来：详情里那一块画出来以后滚过去，只滚一次
  function showBlock() {
    const node = state.showBlock && ui.detail.querySelector(state.showBlock);
    if (!node) return;
    state.showBlock = '';
    node.scrollIntoView?.({block:'start'});
  }
  async function wbPost(body, done = '已保存') {
    try {
      const res = await api('/crm/wb', body);
      if (done) toast(done);
      await load();
      return res;
    } catch (err) {
      // 版本冲突等：你填的内容还留在输入框里，重新读一遍最新数据
      toast(err.message, 'error');
      load();
      return null;
    }
  }
  // 首页的数字：进入对应名单，用临时筛选（整个账号），一键退出还原你原来的筛选
  const DRILL = {reply:['等我回复', 'follow', 'reply'], due:['今天及逾期跟进', 'follow', 'followup'], mine:['我答应的', 'me', ''],
    theirs:['等客户兑现', 'customer', ''], confirm:['待确认的约定', 'confirm', '']};
  function drill(key) {
    const [label, mode, metric] = DRILL[key];
    const saved = state.temp?.saved || {filter:state.filter, todayMode:state.todayMode};
    state.temp = {key, label, saved};
    state.filter = {...M.emptyFilter(), metric};
    state.todayMode = mode;
    state.limits = {};
    ui.q.value = '';
    state.view = 'today';
    if (typeof scrollTo === 'function') scrollTo(0, 0);
    render();
  }
  function exitTemp(home) {
    if (!state.temp) return;
    state.filter = state.temp.saved.filter;
    state.todayMode = state.temp.saved.todayMode;
    state.temp = null;
    ui.q.value = state.filter.q || '';
    if (home) state.view = 'home';
    render();
  }
  function go(view, chat = '') {
    if (state.temp && view !== 'today') exitTemp(false);
    state.focusChat = view === 'quotes' ? chat : '';
    state.view = view;
    if (typeof scrollTo === 'function') scrollTo(0, 0);
    render();
  }
  // WhatsApp 里的「客户」「完整档案」「管理报价」：地址 # 后面带要去的页面和客户
  function applyHash() {
    const hash = typeof location === 'object' ? String(location.hash || '').slice(1) : '';
    if (!hash) return false;
    const p = new URLSearchParams(hash);
    const view = p.get('view');
    if (!VIEWS.some(v => v.key === view)) return false;
    const chat = p.get('chat') || '';
    if (state.temp) exitTemp(false);
    state.view = view;
    state.focusChat = view === 'quotes' && /^\d{5,24}@(c\.us|lid)$/.test(chat) ? chat : '';
    if (/^\d{5,24}@(c\.us|lid)$/.test(chat) && view !== 'quotes') state.selected = chat;
    state.showBlock = {field:'.sr-d-field', deals:'.sr-d-deals', profile:'.d-uses'}[p.get('tab')] || '';
    try { history.replaceState(null, '', location.pathname + location.search); } catch {}
    return true;
  }

  // —— 整页 ——
  function render() {
    if (!state.data) return;
    const now = Date.now();
    const rows = state.data.rows;
    const visible = rows.filter(r => M.matches(r, state.filter, now));
    const y = typeof scrollY === 'number' ? scrollY : 0;
    rowNodes.clear();
    state.order = [];
    renderTop(now);
    renderMetrics(rows, now);
    renderTabs(visible, now);
    renderFilters(rows, visible);
    renderChips(now);
    ui.workspace.classList.toggle('is-wide', !!VIEWS.find(v => v.key === state.view)?.wide);
    // 询盘分析有自己的指标和筛选，上面的客户指标和筛选栏先收起来（切回别的视图还在）
    const own = !!VIEWS.find(v => v.key === state.view)?.own;
    // 约定列表不按客户筛选：上面的客户指标和筛选栏先收起来
    const tasksOnly = state.view === 'today' && state.todayMode !== 'follow';
    ui.metrics.hidden = own || tasksOnly;
    ui.filters.hidden = own || tasksOnly;
    if (own || (tasksOnly && !state.temp)) ui.chips.hidden = true;
    ui.main.dataset.view = state.view;
    if (!rows.length && !['inquiry', 'home', 'quotes', 'revive', 'calendar', 'reports', 'field'].includes(state.view)) renderNoData();
    else ({home:() => CRM.wbViews.renderHome(ui.main, wbCtx(now)), quotes:() => CRM.wbViews.renderQuotes(ui.main, wbCtx(now)),
      revive:() => CRM.wbViews.renderRevive(ui.main, wbCtx(now)),
      calendar:() => CRM.calViews.renderCalendar(ui.main, wbCtx(now)),
      reports:() => CRM.reports.render(ui.main, wbCtx(now)), field:() => CRM.field.render(ui.main, wbCtx(now)),
      today:() => renderToday(visible, rows, now), focus:() => renderFocus(visible, now), stage:() => renderStage(visible, now),
      all:() => renderAll(visible, now), inquiry:() => renderInquiry(rows, now), stats:() => renderStats(visible, rows, now)})[state.view]();
    if (state.selected && state.order.includes(state.selected)) state.anchor = state.order.indexOf(state.selected);
    renderDetail(now);
    if (typeof scrollTo === 'function' && typeof scrollY === 'number' && Math.abs(scrollY - y) > 1) scrollTo(0, y);
    measure();
    persist();
  }
  function renderNoData() {
    const synced = state.data.synced;
    ui.main.replaceChildren(emptyBox(synced ? '最近 90 天没有单聊往来' : '还没有客户数据',
      '打开 WhatsApp 网页版（web.whatsapp.com）并保持登录，大约 1 分钟内会自动同步；也可以点右上角「立即同步」。',
      {label:'立即同步', run:syncNow}));
  }
  function renderLoading() {
    const box = make('div', 'loading');
    for (let i = 0; i < 6; i++) box.append(make('div', 'skeleton'));
    ui.main.replaceChildren(box);
  }
  function measure() {
    const h = ui.controls.offsetHeight;
    if (h && document.documentElement?.style?.setProperty) document.documentElement.style.setProperty('--controls-h', h + 'px');
  }

  // —— 选中、上下切换 ——
  function select(id) {
    state.selected = id;
    for (const [rid, node] of rowNodes) node.classList.toggle('is-selected', rid === id);
    if (id && state.order.includes(id)) state.anchor = state.order.indexOf(id);
    renderDetail(Date.now(), true);
    if (id) rowNodes.get(id)?.scrollIntoView?.({block:'nearest'});
    persist();
  }
  // 回复完客户后回到看板：从刚才的位置继续处理下一位（即使那位已经离开了这个分组）
  function step(dir) {
    const order = state.order;
    if (!order.length) return;
    let i = order.indexOf(state.selected);
    if (i < 0) i = dir > 0 ? Math.min(Math.max(state.anchor, 0), order.length) - 1 : Math.min(state.anchor, order.length);
    const next = order[Math.max(0, Math.min(order.length - 1, i + dir))];
    if (next) select(next);
  }

  // —— 操作 ——
  // 同一时间只读一次；读的过程中又有人要刷新（比如刚保存完），读完再读一遍，保证拿到最新的
  let inflight = null, again = false;
  async function load() {
    if (inflight) { again = true; return inflight; }
    inflight = (async () => {
      do { again = false; await loadOnce(); } while (again);
    })();
    try { await inflight; } finally { inflight = null; }
  }
  async function loadOnce() {
    state.loading = true;
    try {
      const [data, wb] = await Promise.all([api('/crm/data'),
        api('/crm/wb').catch(err => ({ok:false, error:err.message}))]);
      // 工作台数据读不到时，首页和约定显示「—」，其他照常
      if (wb?.ok) { state.wb = wb; state.wbError = ''; } else state.wbError = wb?.error || '读不到';
      // 头像按 WhatsApp 账号分开缓存；换了账号就清掉内存里的头像
      CRM.avatars?.setup({account:data.memory?.account?.id || '', worker, api});
      state.data = data;
      state.stamp++;
      if (state.error) banner('');
      state.error = '';
      render();
      // 刷新看板前正在做的初始化：接着做（关掉看板超过 3 分钟的，本机服务已经改成暂停，要你点继续）
      if (data.memory?.job?.state === 'running' && !driving) driveJob();
      if (data.memory?.uses?.state === 'running' && !filling) driveUses();
    } catch (err) {
      state.error = err.message || '连不上';
      const help = '请确认本机服务在运行（状态：http://127.0.0.1:18765/health）。';
      if (state.data) {
        banner('连不上本机服务，下面是 ' + M.duration(Date.now() - state.data.now) + '前的数据。' + help, 'error', {label:'重试', run:load});
        renderTop(Date.now());
      } else {
        banner('连不上本机服务：' + state.error + '。' + help, 'error', {label:'重试', run:load});
        ui.main.replaceChildren(emptyBox('连不上本机服务', '本机服务没开时看板读不到客户资料。服务恢复后点重试。', {label:'重试', run:load}));
        renderTop(Date.now());
      }
    } finally {
      state.loading = false;
    }
  }
  async function change(row, fields, done = '已保存') {
    try {
      await api('/crm/update', {chat:row.id, ...fields});
      if (done) toast(done);
      await load();
      return true;
    } catch (err) {
      toast(err.message, 'error');
      return false;
    }
  }
  async function toggleStar(row) {
    const on = !row.star;
    row.star = on;
    render();
    const ok = await change(row, {star:on}, on ? '已加入我的关注' : '已取消关注');
    if (!ok) { row.star = !on; render(); }
  }
  async function markHandled(row, extra = {}) {
    const title = M.identity(row).title;
    await change(row, {handled:row.lastIn, ...extra}, extra.next ? '已预约 ' + extra.next + ' 跟进，本轮已处理' :
      '「' + title + '」本轮已处理。客户再来新消息会自动回到「等我回复」');
  }
  async function rescore(row) {
    try {
      await api('/crm/update', {chat:row.id, rescore:true});
      toast('已排队，正在读新消息…');
      await load();
      const result = await worker({action:'sync'});
      if (!result?.ok) return toast(result?.error || '同步没有完成。', 'error');
      toast('有新消息会交给 AI 更新记忆，大约半分钟后自动刷新。');
      setTimeout(load, 15000);
      setTimeout(load, 40000);
    } catch (err) {
      toast(err.message, 'error');
    }
  }
  async function openChat(row) {
    state.lastOpened = row.id;
    if (state.selected !== row.id) select(row.id);
    const result = await worker({action:'open', chat:row.id});
    if (result?.ok) return;
    if (result?.noTab) {
      const box = make('span');
      box.append(make('span', '', result.error + ' '), whatsappLink('打开 WhatsApp 网页版', row.phone));
      return banner(box, 'error');
    }
    toast(result?.error || '没能打开聊天。', 'error');
  }
  async function syncNow() {
    const b = ui.syncBtn, label = b.children[1];
    b.disabled = true;
    if (label) label.textContent = '同步中…';
    try {
      const result = await worker({action:'sync'});
      if (!result?.ok) {
        if (result?.noTab) {
          const box = make('span');
          box.append(make('span', '', result.error + ' '), whatsappLink('打开 WhatsApp 网页版'));
          banner(box, 'error');
        } else {
          toast(result?.error || '同步没有完成。', 'error');
        }
      } else {
        toast('已同步 ' + result.count + ' 个聊天' + (result.partial ? '，还有一些聊天在读，下次同步补上' : ''));
      }
      await load();
    } finally {
      b.disabled = false;
      if (label) label.textContent = '立即同步';
    }
  }
  async function toggleScoring() {
    const on = ui.scoring.checked;
    try {
      await api('/crm/update', {settings:{scoring:on}});
      toast(on ? '已开启 AI 记忆分析：客户发来新消息时会交给 AI 更新记忆' : '已关闭 AI 记忆分析，不再把聊天发给 AI');
      await load();
    } catch (err) {
      ui.scoring.checked = !on;
      toast(err.message, 'error');
    }
  }

  // —— 长期记忆：详情里按需读本机，改动走 /crm/memory/edit ——
  const memo = new Map();
  const memKey = row => [row.mem?.updated || 0, row.mem?.suggestions || 0, row.scoring || '', row.noai ? 1 : 0].join('|');
  function memFor(row) {
    let m = memo.get(row.id);
    const key = memKey(row);
    if (m && (m.key === key || m.loading)) return m;
    m = {key, data:m?.data || null, loading:true, error:''};
    memo.set(row.id, m);
    if (memo.size > 40) memo.delete(memo.keys().next().value);
    api('/crm/memory?chat=' + encodeURIComponent(row.id))
      .then(data => { m.data = data; m.error = ''; }, err => { m.error = err.message; })
      .finally(() => { m.loading = false; if (state.selected === row.id) renderDetail(Date.now()); });
    return m;
  }
  // 客户语音明细：同样按需读本机
  const heard = new Map();
  function voiceFor(row) {
    if (!row.voice?.found) return null;
    const key = JSON.stringify([row.voice, row.change?.at || 0]);
    let v = heard.get(row.id);
    if (v && (v.key === key || v.loading)) return v;
    v = {key, data:v?.data || null, loading:true, error:''};
    heard.set(row.id, v);
    if (heard.size > 40) heard.delete(heard.keys().next().value);
    api('/crm/voice?chat=' + encodeURIComponent(row.id))
      .then(data => { v.data = data; }, err => { v.error = err.message; })
      .finally(() => { v.loading = false; if (state.selected === row.id) renderDetail(Date.now()); });
    return v;
  }
  async function voiceOp(body, done) {
    try {
      await api('/crm/voice/op', body);
      heard.clear();
      if (done) toast(done);
      await load();
    } catch (err) {
      toast(err.message, 'error');
    }
  }
  async function toggleProblems() {
    const mp = state.memPanel;
    if (mp.problems) mp.problems = null;
    else {
      try { mp.problems = (await api('/crm/voice')).items; } catch (err) { toast(err.message, 'error'); }
    }
    renderTop(Date.now());
  }
  async function memEdit(row, payload, done) {
    try {
      const data = await api('/crm/memory/edit', {chat:row.id, ...payload});
      memo.set(row.id, {key:memKey(row), data, loading:false, error:''});
      if (done) toast(done);
      await load();
      return true;
    } catch (err) {
      toast(err.message, 'error');
      return false;
    }
  }

  // —— 询盘记录的手动修改：确认新/老客户、改首次日期、排除、改质量并锁定 ——
  async function inqEdit(row, payload, done) {
    try {
      await api('/crm/inquiry/edit', {chat:row.id, ...payload});
      if (done) toast(done);
      CRM.inquiryView?.refresh();
      await load();
      return true;
    } catch (err) {
      toast(err.message, 'error');
      return false;
    }
  }

  // —— 历史初始化：你开始后，看板一位一位让插件读历史、交给本机服务整理 ——
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  let driving = false;
  function applyJob(job) {
    if (!state.data) return;
    state.data.memory = {...(state.data.memory || {}), job};
    renderTop(Date.now());
  }
  const jobApi = body => api('/crm/memory/job', body);
  async function driveJob() {
    if (driving) return;
    driving = true;
    try {
      for (let guard = 0; guard < 5000; guard++) {
        const r = await jobApi({action:'next'});
        applyJob(r.job);
        if (r.wait) { await sleep(2500); continue; }
        if (!r.chat) {
          if (r.job?.state === 'done') { toast('客户记忆初始化完成'); }
          break;
        }
        const res = await worker({action:'memory-read', chat:r.chat, read:r.read});
        if (!res?.ok) {
          const error = res?.error || '读取聊天记录没有成功。';
          if (res?.noTab) {
            // WhatsApp 网页版没开：这位放回队列，整个任务暂停
            applyJob((await jobApi({action:'release', chat:r.chat, error})).job);
            const box = make('span');
            box.append(make('span', '', '初始化已暂停：' + error + ' '), whatsappLink('打开 WhatsApp 网页版'));
            banner(box, 'error');
            break;
          }
          applyJob((await jobApi({action:'failed', chat:r.chat, error})).job);
          continue;
        }
        // 等本机服务分析完这一位
        for (let wait = 0; wait < 400; wait++) {
          await sleep(2500);
          const st = await jobApi({action:'status'});
          applyJob(st.job);
          if (!st.job || st.job.current !== r.chat) break;
        }
        load();
      }
    } catch (err) {
      toast('初始化中断：' + err.message + '。可以在「客户记忆」里点继续。', 'error');
    } finally {
      driving = false;
      load();
    }
  }
  async function jobAction(action, extra = {}, done = '') {
    try {
      const r = await jobApi({action, ...extra});
      applyJob(r.job);
      if (done) toast(done);
      if (r.job?.state === 'running') driveJob();
      return r;
    } catch (err) {
      toast(err.message, 'error');
      return null;
    }
  }
  async function initOne(row) {
    const title = M.identity(row).title;
    if (!confirm('读「' + title + '」最近一年、最多 400 条聊天记录，从头整理这位客户的记忆？\n' +
      '会用 1–7 次 AI 额度。你手动填写和锁定的内容会保留；整理失败时原来的记忆不变。')) return;
    const r = await jobAction('start', {scope:'one', chat:row.id}, '开始读取「' + title + '」的历史…');
    if (r) { state.memPanel.open = true; renderTop(Date.now()); }
  }
  async function estimate(scope) {
    const mp = state.memPanel;
    Object.assign(mp, {scope, loading:true, error:'', estimate:null});
    renderMemPanel();
    try {
      mp.estimate = await jobApi({action:'estimate', scope});
    } catch (err) {
      mp.error = err.message;
    } finally {
      mp.loading = false;
      renderMemPanel();
    }
  }
  async function startJob(scope) {
    const est = state.memPanel.estimate;
    if (!est?.count) return;
    if (!confirm('开始初始化 ' + est.count + ' 位客户的记忆？\n预计 ' + est.calls[0] + '–' + est.calls[1] +
      ' 次 AI 调用，约 ' + est.minutes[0] + '–' + est.minutes[1] + ' 分钟。随时可以暂停。')) return;
    const r = await jobAction('start', {scope}, '已开始初始化，可以随时暂停');
    if (r) state.memPanel.estimate = null;
  }
  // —— 补识别用车需求（1.29.0）：同样一位一位读历史，只补这一块，不改等级和阶段 ——
  const usesPanel = {scope:'focus', est:null, loading:false, error:''};
  const usesApi = body => api('/crm/uses/job', {account:state.data?.memory?.account?.id, ...body});
  let filling = false;
  function applyUses(job) {
    if (!state.data) return;
    state.data.memory = {...(state.data.memory || {}), uses:job};
    renderTop(Date.now());
  }
  async function driveUses() {
    if (filling) return;
    filling = true;
    try {
      for (let guard = 0; guard < 5000; guard++) {
        const r = await usesApi({action:'next'});
        applyUses(r.job);
        if (r.wait) { await sleep(2500); continue; }
        if (!r.chat) {
          if (r.job?.state === 'done') toast('补识别完成：处理 ' + r.job.done + ' 位，失败 ' + r.job.failed.length + ' 位');
          break;
        }
        const res = await worker({action:'memory-read', chat:r.chat, read:r.read});
        if (!res?.ok) {
          applyUses((await usesApi({action:res?.noTab ? 'release' : 'failed', chat:r.chat, error:res?.error || '读取聊天记录没有成功。'})).job);
          if (res?.noTab) break;
          continue;
        }
        for (let wait = 0; wait < 400; wait++) {
          await sleep(2500);
          const st = await usesApi({action:'status'});
          applyUses(st.job);
          if (!st.job || st.job.current !== r.chat) break;
        }
        memo.delete(r.chat);
        load();
      }
    } catch (err) {
      toast('补识别中断：' + err.message + '。可以在「客户记忆」里点继续。', 'error');
    } finally {
      filling = false;
      load();
    }
  }
  async function usesAction(action, extra = {}) {
    try {
      const r = await usesApi({action, ...extra});
      applyUses(r.job);
      if (action === 'undo') { memo.clear(); load(); }
      if (r.job?.state === 'running') driveUses();
      return r;
    } catch (err) {
      toast(err.message, 'error');
      return null;
    }
  }
  async function estimateUses(scope) {
    Object.assign(usesPanel, {scope, loading:true, error:'', est:null});
    renderMemPanel();
    try { usesPanel.est = await usesApi({action:'estimate', scope}); } catch (err) { usesPanel.error = err.message; }
    usesPanel.loading = false;
    renderMemPanel();
  }
  async function startUses() {
    const est = usesPanel.est;
    if (!est?.count || !confirm('给 ' + est.count + ' 位客户补识别用车需求？\n预计 ' + est.calls[0] + '–' + est.calls[1] + ' 次 AI 调用，约 ' + est.minutes[0] + '–' + est.minutes[1] +
      ' 分钟。只补客户业务和用车需求，不改等级、阶段、约定和报价。随时可以暂停，做完还能整批撤销。')) return;
    if (await usesAction('start', {scope:usesPanel.scope})) usesPanel.est = null;
  }
  async function fillOne(row) {
    const title = M.identity(row).title;
    if (!confirm('读「' + title + '」最近一年、最多 400 条聊天，补上客户业务和用车需求？\n会用 1–7 次 AI 调用。不改等级、阶段、约定和报价，你填的和锁定的都保留。')) return;
    if (await usesAction('start', {scope:'one', chat:row.id})) { state.memPanel.open = true; toast('开始读取「' + title + '」的历史…'); renderTop(Date.now()); }
  }
  function toggleMemPanel() {
    const mp = state.memPanel;
    mp.open = !mp.open;
    if (mp.open && !mp.estimate && !mp.loading) estimate(mp.scope);
    if (mp.open && !usesPanel.est && !usesPanel.loading) estimateUses(usesPanel.scope);
    renderTop(Date.now());
  }
  function renderMemPanel() {
    const mp = state.memPanel;
    ui.memPanel.hidden = !mp.open || !state.data;
    if (ui.memPanel.hidden) return;
    CRM.memory.renderMemoryPanel(ui.memPanel, {
      voice:state.data.voice, voiceOp, voiceProblems:mp.problems, toggleProblems,
      memory:state.data.memory || {}, chatgpt:!!state.data.chatgpt, scope:mp.scope,
      estimateResult:mp.estimate, estimateLoading:mp.loading, estimateError:mp.error,
      close:() => { mp.open = false; renderTop(Date.now()); }, estimate, start:startJob, toast,
      toggle:on => { ui.scoring.checked = on; toggleScoring(); },
      pause:() => jobAction('pause', {}, '已暂停，正在做的这位做完后停下'),
      resume:() => jobAction('resume', {}, '继续初始化'),
      retry:() => jobAction('retry', {}, '重试失败的客户'),
      uses:{...usesPanel, estimate:estimateUses, start:startUses, act:usesAction},
      cancel:() => jobAction('cancel', {}, '已结束初始化，做完的客户记忆都保留'),
    });
  }

  // —— 键盘：↑↓ 或 J/K 切换客户，Enter 打开聊天，/ 搜索，Esc 关闭 ——
  function onKey(e) {
    if (document.querySelector('.sheet-scrim')) return;          // 询盘分析的日报 / 花费弹层开着：键盘留给弹层
    const tag = e.target?.tagName;
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || e.target?.isContentEditable;
    if (e.key === 'Escape') {
      if (state.memPanel.open && !typing) { state.memPanel.open = false; renderTop(Date.now()); return; }
      if (state.moreOpen) { state.moreOpen = false; renderMore(); return; }
      if (typing) { e.target.blur?.(); return; }
      if (drawerMode() && state.selected) select(null);
      return;
    }
    if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === '/') {
      e.preventDefault();
      (state.view === 'inquiry' ? document.querySelector('.inq-filters input[type=search]') : ui.q)?.focus();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); step(1); return; }
    if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); step(-1); return; }
    if (e.key === 'Enter' && state.selected && (tag === 'BODY' || !tag)) {
      const row = state.data?.rows.find(r => r.id === state.selected);
      if (row) openChat(row);
    }
  }

  function start() {
    // 窄屏或宽视图里详情是抽屉：重新打开看板时不自动弹出上次选的客户
    if (drawerMode()) state.selected = null;
    applyHash();
    buildShell();
    renderLoading();
    document.addEventListener('keydown', onKey);
    document.addEventListener('click', e => {
      if (state.moreOpen) { state.moreOpen = false; renderMore(); }
      if (state.memPanel.open && !ui.memBtn.contains(e.target)) { state.memPanel.open = false; renderTop(Date.now()); }
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
    addEventListener('hashchange', () => { if (applyHash() && state.data) { render(); if (state.selected) renderDetail(Date.now(), true); } });
    addEventListener('resize', () => { measure(); if (state.data) renderDetail(Date.now(), true); });
    // 有没保存的备注时，关页面前提醒
    addEventListener('beforeunload', e => {
      const rows = state.data?.rows || [];
      const dirty = [...state.drafts].some(([id, text]) => text.trim() !== (rows.find(r => r.id === id)?.note || '').trim());
      if (dirty) { e.preventDefault(); e.returnValue = ''; }
    });
    setInterval(() => { if (!document.hidden) load(); }, 60000);
    load();
  }
  CRM.board = {state, render, load, select, step, start, drill, exitTemp, go, applyHash};
  if (!globalThis.CRM_NO_AUTOSTART) start();
})();
