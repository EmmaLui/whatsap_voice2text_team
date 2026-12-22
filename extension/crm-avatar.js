// 客户头像：WhatsApp 里你本来就看得到的头像 → 本机缓存 → 名字首字母 → 号码尾号。
// - 只有出现在屏幕上的头像才去取；同一张在这次打开看板期间只下载一次（按账号 + 客户 + 版本缓存）。
// - 缓存过期（7 天）、没有缓存、上次没取到（过一阵）才请插件后台去 WhatsApp 网页版读，一次最多 12 位。
// - 图片按「账号 + 客户」绑定：异步回来的图片和当前节点对不上就丢掉，不会串到别的客户。
// - 读不到、加载失败都显示首字母，不会出现裂图；不放大模糊的小图；不把头像交给 AI 或任何第三方。
(() => {
  const CRM = globalThis.CRM = globalThis.CRM || {};
  const M = CRM.model;
  const SERVER = 'http://127.0.0.1:18765';
  const ASK_GAP = 10 * 60000;          // 同一位客户：这次打开看板 10 分钟内只问一次 WhatsApp
  const BATCH = 12;
  const cfg = {account:'', worker:null, api:null};
  const blobs = new Map();             // 账号|客户|大小|版本 → Promise<blob 地址 | null>
  const asked = new Map();             // 客户 → 上次请后台去读的时间
  const rows = new Map();              // 客户 → 最新一份行数据（头像状态 av 在里面）
  const nodes = new Map();             // 客户 → 显示这位客户头像的节点
  const queue = new Map();
  let timer = null, busy = false, observer = null, open = null;

  const make = (tag, cls, text) => CRM.ui.make(tag, cls, text);
  const keyOf = chat => cfg.account + '|' + chat;
  const revoke = p => p.then(url => { if (url && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url); });

  // 看板每次读到数据时调用：换了 WhatsApp 账号就清掉内存里的头像，免得串号
  function setup({account = '', worker = null, api = null} = {}) {
    if (account !== cfg.account) {
      for (const p of blobs.values()) revoke(p);
      blobs.clear();
      asked.clear();
      queue.clear();
      nodes.clear();
      rows.clear();
    }
    // 看板每分钟重画一次：上一轮之前、已经不在页面上的头像节点放掉，免得越积越多
    for (const [chat, set] of nodes) {
      for (const el of set) if (el.isConnected === false) { set.delete(el); observer?.unobserve(el); }
      if (!set.size) nodes.delete(chat);
    }
    Object.assign(cfg, {account, worker, api});
  }
  function remember(row) {
    if (!row?.id) return;
    const old = rows.get(row.id);
    // 新读到的数据里头像版本更旧时，保留后台刚取回的那份
    if (old?.av && row.av && (old.av.v || 0) > (row.av.v || 0) && old !== row) row.av = old.av;
    rows.set(row.id, row);
  }
  function blobUrl(chat, size, v) {
    const key = keyOf(chat) + '|' + size + '|' + v;
    if (!blobs.has(key)) {
      blobs.set(key, (async () => {
        try {
          const res = await fetch(SERVER + '/crm/avatar?chat=' + encodeURIComponent(chat) + '&size=' + size + '&v=' + (v || 0),
            {headers:{'X-V2T':'1'}, cache:'no-store', signal:AbortSignal.timeout(10000)});
          if (!res.ok) return null;
          const blob = await res.blob();
          if (!/^image\/(jpeg|png|webp)$/.test(blob.type || '')) return null;
          return URL.createObjectURL(blob);
        } catch { return null; }
      })());
      if (blobs.size > 800) {
        const [first, p] = blobs.entries().next().value;
        blobs.delete(first);
        revoke(p);
      }
    }
    return blobs.get(key);
  }

  // 一个头像节点：圆形；国家用一面小国旗放在右下角外沿，不挡脸
  function node(row, size = '', opts = {}) {
    remember(row);
    const id = M.identity(row);
    const el = make('span', 'avatar tone-' + id.tone + (id.isPhone ? ' is-phone' : '') + (size ? ' ' + size : ''));
    const face = make('span', 'avatar-face');
    face.append(make('span', 'avatar-text', id.avatar));
    el.append(face);
    el.dataset.chat = row.id;
    el.dataset.key = keyOf(row.id);
    const iso = opts.flag && (row.iso || row.inq?.iso);
    if (iso) el.append(CRM.ui.flag(iso, 'avatar-flag', row.country || ''));
    if (opts.preview) {
      el.classList.add('can-preview');
      el.addEventListener('click', e => {
        if (!el.classList.contains('has-img')) return;
        e.stopPropagation();
        preview(rows.get(row.id) || row);
      });
      el.addEventListener('keydown', e => {
        if ((e.key === 'Enter' || e.key === ' ') && el.classList.contains('has-img')) {
          e.preventDefault();
          e.stopPropagation();
          preview(rows.get(row.id) || row);
        }
      });
    } else {
      el.setAttribute('aria-hidden', 'true');
    }
    let set = nodes.get(row.id);
    if (!set) nodes.set(row.id, set = new Set());
    set.add(el);
    watch(el);
    return el;
  }
  function watch(el) {
    if (typeof IntersectionObserver !== 'function') { Promise.resolve().then(() => show(el)); return; }
    observer ||= new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        show(entry.target);
      }
    }, {rootMargin:'160px'});
    observer.observe(el);
  }
  function show(el) {
    const chat = el.dataset.chat;
    const row = rows.get(chat);
    if (!row || el.dataset.key !== keyOf(chat)) return;
    const av = row.av || {};
    if (av.s === 'ok' && av.v) {
      const expect = el.dataset.key, version = av.v;
      blobUrl(chat, 's', version).then(url => {
        // 回来的时候节点已经换了客户或账号、或者头像又更新了：丢掉
        if (url && el.dataset.key === expect && (rows.get(chat)?.av?.v || 0) === version) setImage(el, url);
      });
    } else if (av.s === 'none') {
      clearImage(el);
    }
    if (cfg.worker && cfg.account && (av.due || !av.s)) want(chat, av);
  }
  function setImage(el, url) {
    const face = el.querySelector('.avatar-face') || el;
    const old = face.querySelector('img');
    if (old?.dataset.src === url) return;
    const img = make('img', 'avatar-img');
    img.alt = '';
    img.decoding = 'async';
    img.draggable = false;
    img.dataset.src = url;
    img.addEventListener('load', () => {
      if (img.dataset.src !== url) return;
      old?.remove();
      el.classList.add('has-img');
      if (el.classList.contains('can-preview')) {
        el.tabIndex = 0;
        el.setAttribute('role', 'button');
        el.setAttribute('aria-label', '查看头像大图');
        el.removeAttribute('aria-hidden');
      }
    });
    // 图片坏了：退回首字母，不显示裂图
    img.addEventListener('error', () => { img.remove(); if (!face.querySelector('img')) el.classList.remove('has-img'); });
    img.src = url;
    face.append(img);
  }
  function clearImage(el) {
    for (const img of el.querySelectorAll('img')) img.remove();
    el.classList.remove('has-img');
  }

  // 请插件后台去 WhatsApp 网页版读这几位的头像（攒一小会儿一起读，一次最多 12 位，一批做完再下一批）
  function want(chat, av) {
    if (Date.now() - (asked.get(chat) || 0) < ASK_GAP || queue.has(chat)) return;
    queue.set(chat, {chat, tag:av.t || '', have:av.s === 'ok'});
    clearTimeout(timer);
    timer = setTimeout(flush, 400);
  }
  async function flush() {
    if (busy || !queue.size || !cfg.worker) return;
    busy = true;
    const batch = [...queue.values()].slice(0, BATCH);
    for (const item of batch) { queue.delete(item.chat); asked.set(item.chat, Date.now()); }
    const account = cfg.account;
    try {
      const res = await cfg.worker({action:'avatars', chats:batch});
      if (res?.ok && res.account === account && account === cfg.account) apply(res.avatars || {});
    } catch {} finally {
      busy = false;
      if (queue.size) timer = setTimeout(flush, 800);
    }
  }
  // 后台取回的新状态：更新这位客户所有正在显示的头像节点
  function apply(avatars) {
    for (const [chat, light] of Object.entries(avatars)) {
      if (!light) continue;
      const row = rows.get(chat);
      if (row) row.av = {...light, due:false};
      for (const el of nodes.get(chat) || []) {
        if (el.isConnected === false) { nodes.get(chat).delete(el); continue; }
        if (light.s === 'ok') show(el); else if (light.s === 'none') clearImage(el);
      }
    }
  }

  // 点头像看大图：先显示小图，再换成大图；按图片原本大小显示，不拉大
  async function preview(row) {
    close();
    const shade = make('div', 'avatar-preview');
    shade.setAttribute('role', 'dialog');
    shade.setAttribute('aria-modal', 'true');
    const title = M.identity(row).title;
    shade.setAttribute('aria-label', title + ' 的头像');
    const box = make('div', 'avatar-preview-box');
    const head = make('div', 'avatar-preview-head');
    head.append(make('strong', 'ellipsis', title),
      CRM.ui.button('', close, 'icon-btn', {icon:'x', aria:'关闭', title:'关闭（Esc）'}));
    const holder = make('div', 'avatar-preview-img');
    const note = make('p', 'avatar-preview-note muted', '头像来自 WhatsApp 网页版，只缓存在这台 Mac 上，不交给 AI 或任何第三方。');
    const tools = make('div', 'avatar-preview-tools');
    tools.append(CRM.ui.button('重新读取', () => refresh(row.id), 'btn btn-sm', {icon:'refresh',
      title:'客户换了头像时用：去 WhatsApp 网页版重新读一次'}));
    box.append(head, holder, note, tools);
    shade.append(box);
    shade.addEventListener('click', e => { if (e.target === shade) close(); });
    const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    document.addEventListener('keydown', onKey, true);
    open = {shade, onKey, chat:row.id};
    document.body.append(shade);
    const av = row.av || {};
    const expect = keyOf(row.id);
    const put = url => {
      if (!url || open?.chat !== row.id || keyOf(row.id) !== expect) return;
      const img = make('img', 'avatar-big');
      img.alt = title + ' 的头像';
      img.addEventListener('error', () => img.remove());
      img.src = url;
      holder.replaceChildren(img);
    };
    if (av.s === 'ok') put(await blobUrl(row.id, 's', av.v));
    let large = av.large ? await blobUrl(row.id, 'l', av.v) : null;
    if (!large && cfg.worker) {
      const res = await cfg.worker({action:'avatars', large:true, chats:[{chat:row.id, tag:av.t || '', have:av.s === 'ok'}]})
        .catch(() => null);
      if (res?.ok && res.account === cfg.account) {
        apply(res.avatars || {});
        const now = rows.get(row.id)?.av || {};
        if (now.large) large = await blobUrl(row.id, 'l', now.v);
      }
    }
    if (large) put(large);
    else if (av.s !== 'ok') holder.replaceChildren(make('span', 'muted', '没有读到头像'));
  }
  function close() {
    if (!open) return;
    document.removeEventListener('keydown', open.onKey, true);
    open.shade.remove();
    open = null;
  }
  // 客户换了头像：强制重新读这一位
  async function refresh(chat) {
    asked.delete(chat);
    const row = rows.get(chat);
    if (!cfg.worker || !row) return false;
    const res = await cfg.worker({action:'avatars', chats:[{chat, tag:'', have:false}]}).catch(() => null);
    if (res?.ok && res.account === cfg.account) { apply(res.avatars || {}); return true; }
    return false;
  }
  // 清空本机头像缓存（看板设置里的按钮）
  async function clear() {
    if (!cfg.api) return 0;
    const res = await cfg.api('/crm/avatars/clear', {});
    for (const p of blobs.values()) revoke(p);
    blobs.clear();
    asked.clear();
    for (const row of rows.values()) row.av = {s:'', due:true};
    for (const set of nodes.values()) for (const el of set) clearImage(el);
    return res.removed || 0;
  }

  CRM.avatars = {setup, node, preview, close, refresh, clear, apply, remember,
    _debug:{blobs, asked, rows, nodes, queue, flush, show}};
})();
