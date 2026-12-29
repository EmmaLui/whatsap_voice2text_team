// 客户看板的页面小零件：建元素、线性图标、等级/阶段/状态标签、头像。
// 客户资料一律用 textContent 写进页面，不拼 HTML 字符串。
(() => {
  const CRM = globalThis.CRM = globalThis.CRM || {};
  const M = CRM.model;
  const SVG = 'http://www.w3.org/2000/svg';

  // 线性图标（24 网格、1.75 描边），参考 Lucide（ISC 许可）的造型手绘
  const ICONS = {
    users:'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2|c9,7,4|M22 21v-2a4 4 0 0 0-3-3.87|M16 3.13a4 4 0 0 1 0 7.75',
    inbox:'M22 12h-6l-2 3h-4l-2-3H2|M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z',
    calendar:'M8 2v4|M16 2v4|r3,4,18,18,2|M3 10h18',
    target:'c12,12,10|c12,12,6|c12,12,2',
    tag:'M12.59 2.59A2 2 0 0 0 11.17 2H4a2 2 0 0 0-2 2v7.17a2 2 0 0 0 .59 1.42l8.7 8.7a2.43 2.43 0 0 0 3.42 0l6.58-6.58a2.43 2.43 0 0 0 0-3.42z|c7.5,7.5,1',
    hourglass:'M5 22h14|M5 2h14|M17 22v-4.17a2 2 0 0 0-.59-1.42L12 12l-4.41 4.41A2 2 0 0 0 7 17.83V22|M7 2v4.17a2 2 0 0 0 .59 1.42L12 12l4.41-4.41A2 2 0 0 0 17 6.17V2',
    list:'M8 6h13|M8 12h13|M8 18h13|M3 6h.01|M3 12h.01|M3 18h.01',
    star:'M11.48 3.5a.56.56 0 0 1 1.04 0l2.13 5.11a.56.56 0 0 0 .47.34l5.52.44a.56.56 0 0 1 .32.99l-4.2 3.6a.56.56 0 0 0-.18.56l1.28 5.38a.56.56 0 0 1-.84.61l-4.73-2.88a.56.56 0 0 0-.58 0l-4.73 2.88a.56.56 0 0 1-.84-.61l1.28-5.38a.56.56 0 0 0-.18-.56l-4.2-3.6a.56.56 0 0 1 .32-.99l5.52-.44a.56.56 0 0 0 .47-.34z',
    kanban:'r3,3,18,18,2|M8 7v7|M12 7v4|M16 7v9',
    chart:'M3 3v18h18|M18 17V9|M13 17V5|M8 17v-3',
    today:'r3,4,18,18,2|M16 2v4|M8 2v4|M3 10h18|M9 16l2 2 4-4',
    search:'c11,11,8|M21 21l-4.3-4.3',
    sliders:'M4 21v-7|M4 10V3|M12 21v-9|M12 8V3|M20 21v-5|M20 12V3|M2 14h4|M10 8h4|M18 16h4',
    x:'M18 6 6 18|M6 6l12 12',
    chevronDown:'M6 9l6 6 6-6',
    chevronRight:'M9 18l6-6-6-6',
    chat:'M7.9 20A9 9 0 1 0 4 16.1L2 22z',
    check:'M20 6 9 17l-5-5',
    checkCircle:'c12,12,10|M8.5 12.5l2.5 2.5 5-5.5',
    moon:'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z',
    sun:'c12,12,4|M12 2v2|M12 20v2|M4.93 4.93l1.41 1.41|M17.66 17.66l1.41 1.41|M2 12h2|M20 12h2|M6.34 17.66l-1.41 1.41|M19.07 4.93l-1.41 1.41',
    refresh:'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8|M21 3v5h-5|M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16|M8 16H3v5',
    sparkles:'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z|M19 15l.7 2.3L22 18l-2.3.7L19 21l-.7-2.3L16 18l2.3-.7z',
    copy:'r9,9,13,13,2|M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1',
    download:'M12 3v12|M7 10l5 5 5-5|M5 21h14',
    upload:'M12 21V9|M7 14l5-5 5 5|M5 3h14',
    pin:'M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0z|c12,10,3',
    truck:'M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2|M15 18H9|M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.62L18.3 9.38a1 1 0 0 0-.78-.38H14|c17,18,2|c7,18,2',
    note:'M12 20h9|M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z',
    flag:'M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z|M4 22v-7',
    megaphone:'M3 11l18-5v12L3 14v-3z|M11.6 16.8a3 3 0 1 1-5.8-1.6',
    phone:'M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z',
    history:'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8|M3 3v5h5|M12 7v5l4 2',
    arrowRight:'M5 12h14|M12 5l7 7-7 7',
    arrowUpRight:'M7 17 17 7|M7 7h10v10',
    eyeOff:'M9.88 9.88a3 3 0 1 0 4.24 4.24|M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68|M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61|M2 2l20 20',
    alert:'c12,12,10|M12 8v4|M12 16h.01',
    clock:'c12,12,10|M12 6v6l4 2',
    globe:'c12,12,10|M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20|M2 12h20',
    map:'M14.1 6.1 9.9 3.9a2 2 0 0 0-1.8 0L3.6 6.2A1 1 0 0 0 3 7.1v12.3a1 1 0 0 0 1.4.9l3.7-1.9a2 2 0 0 1 1.8 0l4.2 2.2a2 2 0 0 0 1.8 0l4.5-2.3a1 1 0 0 0 .6-.9V5.1a1 1 0 0 0-1.4-.9l-3.7 1.9a2 2 0 0 1-1.8 0z|M15 6v15|M9 3v15',
    radar:'M19.07 4.93A10 10 0 0 0 6.99 3.34|M4 6h.01|M2.29 9.62A10 10 0 1 0 21.31 8.35|M16.24 7.76A6 6 0 1 0 8.23 16.67|M12 18h.01|M17.99 11.66A6 6 0 0 1 15.77 16.67|c12,12,2|M13.41 10.59l5.66-5.66',
    funnel:'M3 4h18l-7 8.5V19l-4 2v-8.5z',
    gem:'M6 3h12l4 6-10 13L2 9z|M11 3 8 9l4 13 4-13-3-6|M2 9h20',
    percent:'M19 5 5 19|c6.5,6.5,2.5|c17.5,17.5,2.5',
    userPlus:'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2|c9,7,4|M19 8v6|M22 11h-6',
    phoneIn:'M16 2v6h6|M22 2l-6 6|M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z',
    zoomIn:'c11,11,8|M21 21l-4.3-4.3|M11 8v6|M8 11h6',
    zoomOut:'c11,11,8|M21 21l-4.3-4.3|M8 11h6',
    maximize:'M8 3H5a2 2 0 0 0-2 2v3|M21 8V5a2 2 0 0 0-2-2h-3|M3 16v3a2 2 0 0 0 2 2h3|M16 21h3a2 2 0 0 0 2-2v-3',
    grid:'r3,3,7,7,1|r14,3,7,7,1|r14,14,7,7,1|r3,14,7,7,1',
    rows:'r3,4,18,6,1|r3,14,18,6,1',
    undo:'M3 7v6h6|M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13',
    more:'c12,12,1|c19,12,1|c5,12,1',
    lock:'r4,11,16,10,2|M8 11V7a4 4 0 0 1 8 0v4',
    unlock:'r4,11,16,10,2|M8 11V7a4 4 0 0 1 7.75-1.4',
    trash:'M3 6h18|M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6|M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2',
    plus:'M12 5v14|M5 12h14',
    edit:'M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z',
    shield:'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z',
    memory:'M9 3H7a2 2 0 0 0-2 2v2|M15 3h2a2 2 0 0 1 2 2v2|M9 21H7a2 2 0 0 1-2-2v-2|M15 21h2a2 2 0 0 0 2-2v-2|M9 9h6|M9 12h6|M9 15h4',
    pause:'r6,4,4,16,1|r14,4,4,16,1',
    play:'M7 4v16l13-8z',
  };

  function icon(name, size = 16, cls = '') {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', size);
    svg.setAttribute('height', size);
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.75');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'icon' + (cls ? ' ' + cls : ''));
    for (const part of (ICONS[name] || '').split('|').filter(Boolean)) {
      let el;
      if (part[0] === 'c') {
        const [cx, cy, r] = part.slice(1).split(',');
        el = document.createElementNS(SVG, 'circle');
        el.setAttribute('cx', cx); el.setAttribute('cy', cy); el.setAttribute('r', r);
      } else if (part[0] === 'r') {
        const [x, y, w, h, rx] = part.slice(1).split(',');
        el = document.createElementNS(SVG, 'rect');
        el.setAttribute('x', x); el.setAttribute('y', y); el.setAttribute('width', w); el.setAttribute('height', h);
        el.setAttribute('rx', rx);
      } else {
        el = document.createElementNS(SVG, 'path');
        el.setAttribute('d', part);
      }
      svg.append(el);
    }
    return svg;
  }

  function make(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null && text !== '') node.textContent = String(text);
    return node;
  }
  function button(text, onClick, cls = '', opts = {}) {
    const b = make('button', cls);
    b.type = 'button';
    if (opts.icon) b.append(icon(opts.icon, opts.iconSize || 16));
    if (text) b.append(make('span', 'label', text));
    if (opts.title) b.title = opts.title;
    if (opts.aria) b.setAttribute('aria-label', opts.aria);
    if (opts.pressed !== undefined) b.setAttribute('aria-pressed', String(!!opts.pressed));
    b.addEventListener('click', e => { e.stopPropagation(); onClick(e); });
    return b;
  }
  const pill = (cls, text, title) => { const s = make('span', cls, text); if (title) s.title = title; return s; };

  // 等级：A 深绿实心、B 蓝、C 中性灰、未打分虚线；手动定的带一个「手」角标
  function gradeBadge(row, size = '') {
    const g = row.grade || '';
    const node = make('span', 'grade grade-' + (g || 'none') + (size ? ' ' + size : ''), g || '未打分');
    if (!g) node.textContent = size === 'lg' ? '未打分' : '–';
    if (row.manual) node.append(make('i', 'grade-manual', '手'));
    node.title = row.manual ? '你手动定的 ' + g + ' 类（AI 不会改）' :
      g ? 'AI 按分级规则判断的 ' + g + ' 类' + (row.priority ? '，优先跟进' : '') : row.ai?.reason || '还没打分';
    if (row.priority && !row.manual) node.append(make('i', 'grade-manual', '优'));
    if (row.review) node.title += '（待核实：' + row.review + '）';
    if (row.scoring === 'working' || row.scoring === 'queued') node.title += '，正在重新分析';
    return node;
  }
  const STAGE_KEYS = {'新询盘':'new', '问需求中':'ask', '已报价':'quote', '谈价格':'talk', '已下单':'order', '已发货':'ship',
    '没下文':'cold', '不是买家':'not', '未识别':'none'};
  function stageChip(stage, empty = '') {
    if (!stage && !empty) return null;
    const key = STAGE_KEYS[stage || '未识别'] || 'none';
    const node = make('span', 'stage stage-' + key);
    node.append(make('i', 'dot'), make('span', '', stage || empty));
    return node;
  }
  const STATUS_ICON = {reply:'inbox', overdue:'alert', today:'calendar', scheduled:'calendar', waiting:'hourglass',
    idle:'clock', handled:'checkCircle'};
  function statusLine(info, cls = '') {
    const node = make('span', 'status status-' + info.kind + (cls ? ' ' + cls : ''));
    node.append(icon(STATUS_ICON[info.kind] || 'clock', 14), make('span', '', info.label));
    return node;
  }
  // 有头像模块（crm-avatar.js）时用 WhatsApp 真实头像，没有时退回首字母
  function avatar(row, size = '', opts = {}) {
    if (CRM.avatars) return CRM.avatars.node(row, size, opts);
    const id = M.identity(row);
    const node = make('span', 'avatar tone-' + id.tone + (id.isPhone ? ' is-phone' : '') + (size ? ' ' + size : ''), id.avatar);
    node.setAttribute('aria-hidden', 'true');
    return node;
  }
  function localTag(row, now, opts = {}) {
    const local = M.localInfo(row.zones, now);
    if (!local) return null;
    const node = make('span', 'local' + (local.night ? ' is-night' : ''));
    node.append(icon(local.night ? 'moon' : 'clock', 12), make('span', '', (opts.prefix || '') + local.text));
    node.title = (local.night ? '客户当地深夜（22:00–07:00），消息可能明早才看到。' : '客户当地现在的时间。') +
      '按号码区号推算' + (local.names.length ? '（' + local.names.join(' / ') + '）' : '') + '。';
    return node;
  }
  function starButton(row, onToggle, size = 16) {
    const b = button('', () => onToggle(row), 'star-btn' + (row.star ? ' is-on' : ''), {
      icon:'star', iconSize:size, pressed:row.star,
      title:row.star ? '取消关注' : '加入我的关注（只在看板里，和等级无关）',
      aria:row.star ? '取消关注' : '关注这个客户'});
    return b;
  }
  async function copyText(text, buttonNode) {
    const label = buttonNode?.querySelector?.('.label');
    const old = label?.textContent;
    try {
      await navigator.clipboard.writeText(text);
      if (label) label.textContent = '已复制';
    } catch {
      if (label) label.textContent = '复制失败';
    }
    if (label) setTimeout(() => { label.textContent = old; }, 1600);
  }

  // 小国旗：用系统自带的国旗表情（Mac 上是彩色小国旗），不加载图片、不连网；两位代码留在悬停提示和读屏里
  const flagEmoji = iso => /^[A-Z]{2}$/.test(iso || '') ? String.fromCodePoint(...[...iso].map(c => 0x1F1A5 + c.charCodeAt(0))) : '';
  function flag(iso, cls = '', name = '') {
    const emoji = flagEmoji(iso);
    const node = make('span', 'flag' + (emoji ? '' : ' is-unknown') + (cls ? ' ' + cls : ''), emoji || '?');
    const label = emoji ? (name ? name + '（' + iso + '）' : iso) : (name || '未知国家');
    node.title = label;
    node.setAttribute('role', 'img');
    node.setAttribute('aria-label', label);
    return node;
  }
  CRM.ui = {icon, make, button, pill, gradeBadge, stageChip, statusLine, avatar, localTag, starButton, copyText, flag, flagEmoji, STAGE_KEYS};
})();
