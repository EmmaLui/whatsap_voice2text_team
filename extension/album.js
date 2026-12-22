// 图库：从 ＋ 菜单或按钮栏的「图库」打开。可以新建、改名图库，添加图片，
// 选中图片一键发给当前打开的聊天。图片存在本机「图库」文件夹，每个子文件夹是一个图库。
(() => {
  const reload = '插件已更新，请刷新 WhatsApp 页面。';
  const bg = msg => new Promise(resolve => {
    try {
      chrome.runtime.sendMessage(msg, reply => {
        resolve(chrome.runtime.lastError ? { ok: false, error: reload } : reply || { ok: false, error: '没有响应，请重试。' });
      });
    } catch {
      resolve({ ok: false, error: reload });
    }
  });
  const make = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  };
  function button(parent, label, click, cls, hint) {
    const b = make('button', cls, label);
    b.type = 'button';
    if (hint) b.title = hint;
    b.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      if (e.isTrusted && !b.disabled) click(e);
    });
    parent?.append(b);
    return b;
  }
  function toBase64(buffer) {
    const data = new Uint8Array(buffer);
    if (data.toBase64) return data.toBase64();
    let raw = '';
    for (let i = 0; i < data.length; i += 16384) raw += String.fromCharCode(...data.subarray(i, i + 16384));
    return btoa(raw);
  }
  const ICON = '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path fill="#00a884" d="M6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 13.5v-8A2.5 2.5 0 0 1 6.5 3Zm.5 10.5h10l-3.3-4.4-2.6 3.3-1.8-2.2L7 13.5Zm2-5.6a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2ZM6 18h12a1.25 1.25 0 0 1 0 2.5H6A1.25 1.25 0 0 1 6 18Z"/></svg>';
  // 显示用的文件名：去掉添加时自动加的时间前缀（如 261217-163108-00 ）和扩展名
  const shownName = file => file.replace(/^\d{6}-\d{6}-\d{2} /, '').replace(/\.(jpe?g|png|webp|heic|heif)$/i, '') || file;
  const chatTitle = () => document.querySelector('#main header [data-testid="conversation-info-header-chat-title"]')?.textContent?.trim() ||
    document.querySelector('#main header span[dir="auto"]')?.textContent?.trim() || '';

  let albums = [], view = null, sending = false, busy = false, loaded = false, asking = null;
  const picks = new Map();
  const pick = name => picks.get(name) || picks.set(name, new Set()).get(name);

  // —— 面板 ——
  const panel = make('div', 'v2ta-panel');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', '图库');
  panel.hidden = true;
  const head = make('div', 'v2ta-head');
  const back = button(head, '‹', () => { view = null; asking = null; render(); }, 'v2ta-back', '返回图库列表');
  const title = make('strong', 'v2ta-title', '图库');
  head.append(title, make('span', 'v2ta-space'));
  const create = button(head, '＋ 新建图库', newAlbum, 'v2ta-link');
  const finder = button(head, '打开文件夹', () => bg({ type: 'albumOp', op: 'open', album: view || '' }), 'v2ta-link',
    '打开图库文件夹，也可以直接往里面放图片');
  button(head, '✕', close, 'v2ta-close', '关闭');
  const body = make('div', 'v2ta-body');
  const foot = make('div', 'v2ta-foot');
  const status = make('span', 'v2ta-status');
  status.setAttribute('role', 'status');
  const actions = make('span', 'v2ta-actions');
  foot.append(status, actions);
  const input = make('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = 'image/*,.heic,.heif';
  input.hidden = true;
  input.addEventListener('change', () => { const files = [...input.files]; input.value = ''; addFiles(files); });
  panel.append(head, body, foot, input);

  // 面板里的小输入框，代替浏览器自带的弹框
  function ask(label, value, done) {
    const form = make('form', 'v2ta-ask');
    const field = make('input');
    field.value = value || '';
    field.placeholder = label;
    field.maxLength = 40;
    const yes = make('button', 'v2ta-primary', '确定');
    yes.type = 'submit';
    form.append(field, yes);
    button(form, '取消', () => { asking = null; render(); }, 'v2ta-link');
    form.addEventListener('submit', e => {
      e.preventDefault();
      const text = field.value.trim();
      if (!text) return field.focus();
      asking = null;
      done(text);
    });
    asking = form;
    render();
    field.focus();
    field.select();
  }
  // 删除类按钮点两次才执行：第一次变成「确认删除？」，4 秒内再点一次
  function twice(b, action) {
    const label = b.textContent;
    let timer;
    return () => {
      if (b.dataset.armed) { clearTimeout(timer); delete b.dataset.armed; b.textContent = label; action(); return; }
      b.dataset.armed = '1';
      b.textContent = label === '×' ? '删' : '确认删除？';
      timer = setTimeout(() => { delete b.dataset.armed; b.textContent = label; }, 4000);
    };
  }

  let sayTimer;
  function say(text, kind = '') {
    clearTimeout(sayTimer);
    status.textContent = text || '';
    status.dataset.kind = kind;
    if (text && kind === 'ok') sayTimer = setTimeout(() => { status.textContent = ''; }, 6000);
  }

  // —— 缩略图（本机服务用 sips 生成，最多同时取 4 张）——
  const thumbs = new Map();
  let running = 0;
  const waiting = [];
  function pump() {
    while (running < 4 && waiting.length) {
      const job = waiting.shift();
      running++;
      bg({ type: 'albumThumb', album: job.album, file: job.file }).then(reply => {
        let url = '';
        if (reply.ok && reply.b64) {
          const raw = atob(reply.b64);
          const bytes = new Uint8Array(raw.length);
          for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
          url = URL.createObjectURL(new Blob([bytes], { type: reply.mime || 'image/jpeg' }));
        }
        thumbs.set(job.key, url);
        job.done(url);
      }).finally(() => { running--; pump(); });
    }
  }
  function thumb(album, image) {
    const img = make('img');
    img.alt = '';
    img.decoding = 'async';
    img.draggable = false;
    const key = album + '\n' + image.file + '\n' + image.mtime;
    const hit = thumbs.get(key);
    if (typeof hit === 'string') { if (hit) img.src = hit; return img; }
    const task = hit || new Promise(done => waiting.push({ key, album, file: image.file, done }));
    if (!hit) { thumbs.set(key, task); pump(); }
    task.then(url => { if (url) img.src = url; });
    return img;
  }

  // —— 界面 ——
  function render() {
    const album = albums.find(a => a.name === view);
    if (view && !album) view = null;
    back.hidden = !view;
    create.hidden = Boolean(view);
    title.textContent = view || '图库';
    finder.title = view ? '打开这个图库的文件夹' : '打开图库文件夹，也可以直接往里面放图片';
    body.replaceChildren();
    actions.replaceChildren();
    if (asking) body.append(asking);
    if (!loaded) { body.append(make('p', 'v2ta-empty', '正在读取图库…')); return; }
    view ? renderAlbum(album) : renderList();
  }

  function renderList() {
    if (!albums.length) {
      const tip = make('div', 'v2ta-empty');
      tip.append(make('p', '', '还没有图库。'),
        make('p', '', '点右上角「＋ 新建图库」，起个名字（比如：翻新标准），再添加图片。'),
        make('p', '', '也可以点「打开文件夹」，直接把图片放进文件夹：每个子文件夹就是一个图库。'));
      body.append(tip);
      return;
    }
    for (const album of albums) {
      const row = make('div', 'v2ta-row');
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      row.title = '打开「' + album.name + '」，选择要发的图片';
      const strip = make('div', 'v2ta-strip');
      for (const image of album.images.slice(0, 3)) strip.append(thumb(album.name, image));
      if (!album.images.length) strip.append(make('span', 'v2ta-none', '空'));
      const info = make('div', 'v2ta-info');
      info.append(make('b', '', album.name), make('small', '', album.images.length + ' 张'));
      row.append(strip, info);
      if (album.images.length) {
        button(row, '发送全部', () => send(album.name, album.images.map(i => i.file)), 'v2ta-send',
          '把「' + album.name + '」的 ' + album.images.length + ' 张图片发给当前聊天');
      }
      const enter = () => openAlbum(album.name);
      row.addEventListener('click', e => { if (e.isTrusted) enter(); });
      row.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target === row) enter(); });
      body.append(row);
    }
  }

  function renderAlbum(album) {
    const chosen = pick(album.name);
    const tools = make('div', 'v2ta-tools');
    button(tools, '＋ 添加图片', () => input.click(), 'v2ta-chip', '可以一次选多张，也可以直接把图片拖进来');
    button(tools, '改名', () => renameAlbum(album), 'v2ta-chip');
    const drop = button(tools, '删除图库', () => run(), 'v2ta-chip v2ta-danger', '删除后移到「文稿/WhatsApp 图库回收站」文件夹，可以找回');
    const run = twice(drop, () => deleteAlbum(album));
    body.append(tools);
    if (!album.images.length) {
      body.append(make('div', 'v2ta-drop', '把图片拖到这里，或点「＋ 添加图片」'));
    } else {
      const grid = make('div', 'v2ta-grid');
      for (const image of album.images) {
        const tile = make('div', 'v2ta-tile');
        tile.classList.toggle('v2ta-on', chosen.has(image.file));
        const name = shownName(image.file);
        tile.title = name + '\n点一下选中或取消';
        const pic = make('div', 'v2ta-pic');
        pic.append(thumb(album.name, image), make('span', 'v2ta-check', '✓'));
        tile.append(pic, make('div', 'v2ta-name', name));
        const remove = button(pic, '×', () => go(), 'v2ta-remove', '删除这张图片（点两次）');
        const go = twice(remove, () => removeImage(album, image));
        tile.addEventListener('click', e => {
          if (!e.isTrusted) return;
          chosen.has(image.file) ? chosen.delete(image.file) : chosen.add(image.file);
          render();
        });
        grid.append(tile);
      }
      body.append(grid);
    }
    const files = album.images.map(i => i.file).filter(f => chosen.has(f));
    const all = files.length === album.images.length;
    if (album.images.length) {
      button(actions, all ? '全不选' : '全选', () => {
        all ? chosen.clear() : album.images.forEach(i => chosen.add(i.file));
        render();
      }, 'v2ta-link');
    }
    const who = chatTitle();
    const go = button(actions, sending ? '发送中…' : '发送选中的 ' + files.length + ' 张', () => send(album.name, files),
      'v2ta-primary', who ? '发给：' + who : '先打开要发送的客户聊天');
    go.disabled = sending || busy || !files.length;
  }

  // —— 操作 ——
  async function refresh() {
    const reply = await bg({ type: 'albumList' });
    loaded = true;
    if (!reply.ok) { say(reply.error, 'error'); render(); return; }
    albums = reply.albums || [];
    for (const album of albums) {
      const set = picks.get(album.name);
      if (set) for (const file of [...set]) if (!album.images.some(i => i.file === file)) set.delete(file);
    }
    render();
  }
  function openAlbum(name) {
    asking = null;
    const album = albums.find(a => a.name === name);
    if (album && !picks.has(name)) album.images.forEach(i => pick(name).add(i.file));
    view = name;
    say('');
    render();
  }
  function newAlbum() {
    view = null;
    ask('新图库的名字，比如：翻新标准', '', createAlbum);
  }
  async function createAlbum(name) {
    const reply = await bg({ type: 'albumOp', op: 'create', name });
    if (!reply.ok) { say(reply.error, 'error'); return ask('新图库的名字，比如：翻新标准', name, createAlbum); }
    picks.set(name, new Set());
    view = name;
    await refresh();
    say('图库已建好，点「＋ 添加图片」或把图片拖进来', 'ok');
  }
  function renameAlbum(album) {
    ask('图库的新名字', album.name, name => applyRename(album, name));
  }
  async function applyRename(album, name) {
    if (name === album.name) return render();
    const reply = await bg({ type: 'albumOp', op: 'rename', album: album.name, name });
    if (!reply.ok) return say(reply.error, 'error');
    picks.set(name, picks.get(album.name) || new Set());
    picks.delete(album.name);
    view = name;
    await refresh();
    say('已改名为「' + name + '」', 'ok');
  }
  async function deleteAlbum(album) {
    const reply = await bg({ type: 'albumOp', op: 'delete', album: album.name });
    if (!reply.ok) return say(reply.error, 'error');
    picks.delete(album.name);
    view = null;
    await refresh();
    say('已删除「' + album.name + '」，可在「文稿/WhatsApp 图库回收站」文件夹找回', 'ok');
  }
  async function removeImage(album, image) {
    const reply = await bg({ type: 'albumOp', op: 'remove', album: album.name, file: image.file });
    if (!reply.ok) return say(reply.error, 'error');
    await refresh();
  }
  async function addFiles(list) {
    const album = view;
    if (!album || busy) return;
    const files = list.filter(f => /^image\//.test(f.type) || /\.(heic|heif)$/i.test(f.name));
    if (!files.length) return say('只能添加图片。', 'error');
    busy = true;
    render();
    let done = 0, problem = '';
    for (const [n, file] of files.entries()) {
      say('正在添加 ' + (n + 1) + '/' + files.length + '…');
      if (file.size > 20 * 1024 * 1024) { problem = '「' + file.name + '」超过 20 MB，已跳过。'; continue; }
      const reply = await bg({ type: 'albumUpload', album, name: file.name, b64: toBase64(await file.arrayBuffer()) });
      if (!reply.ok) { problem = reply.error; continue; }
      pick(album).add(reply.file);
      done++;
    }
    busy = false;
    await refresh();
    say(problem ? '已添加 ' + done + ' 张。' + problem : '已添加 ' + done + ' 张图片', problem ? 'error' : 'ok');
  }

  async function send(album, files) {
    if (sending || busy || !files.length) return;
    // 先锁定点击这一刻打开的聊天，后面切换聊天也只发给它
    const target = await bg({ type: 'albumTarget' });
    if (target.state !== 'ready') return say(target.detail || target.error || '请先打开要发送的客户聊天。', 'error');
    const who = target.title || '当前聊天';
    sending = true;
    render();
    let sent = 0, problem = '';
    for (const file of files) {
      say('正在发给 ' + who + '：' + (sent + 1) + '/' + files.length);
      const reply = await bg({ type: 'albumSendOne', chat: target.chat, album, file });
      if (reply.state !== 'sent') { problem = reply.detail || reply.error || '发送失败。'; break; }
      sent++;
    }
    sending = false;
    render();
    if (problem) return say((sent ? '已发出 ' + sent + ' 张。' : '') + problem, 'error');
    say('已把 ' + sent + ' 张图片发给 ' + who, 'ok');
    setTimeout(() => { if (!sending && !busy) close(); }, 1500);
  }

  // —— 打开与关闭 ——
  function place() {
    const box = document.querySelector('#main footer')?.getBoundingClientRect();
    if (box?.width) {
      panel.style.left = Math.max(8, box.left + 12) + 'px';
      panel.style.bottom = Math.max(8, innerHeight - box.top + 6) + 'px';
    } else {
      panel.style.left = '24px';
      panel.style.bottom = '24px';
    }
  }
  function open() {
    if (!panel.isConnected) document.body.append(panel);
    place();
    panel.hidden = false;
    say('');
    render();
    refresh();
  }
  function close() {
    panel.hidden = true;
    asking = null;
  }
  window.addEventListener('keydown', e => {
    if (panel.hidden || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close();
  }, true);
  document.addEventListener('pointerdown', e => {
    if (panel.hidden || !e.isTrusted || panel.contains(e.target) || e.target.closest?.('.v2ta-open, .v2ta-menuitem')) return;
    close();
  }, true);
  addEventListener('resize', () => { if (!panel.hidden) place(); });
  for (const kind of ['dragenter', 'dragover']) {
    panel.addEventListener(kind, e => {
      e.stopPropagation();
      if (!view || !e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      panel.classList.add('v2ta-dragging');
    });
  }
  panel.addEventListener('dragleave', e => { if (!panel.contains(e.relatedTarget)) panel.classList.remove('v2ta-dragging'); });
  panel.addEventListener('drop', e => {
    e.stopPropagation();
    panel.classList.remove('v2ta-dragging');
    if (!view) return;
    e.preventDefault();
    addFiles([...(e.dataTransfer?.files || [])]);
  });
  // 面板里的按键不交给 WhatsApp（避免误触快捷键）
  for (const kind of ['keydown', 'keypress', 'keyup']) panel.addEventListener(kind, e => { if (e.key !== 'Escape') e.stopPropagation(); });

  // —— 入口一：WhatsApp 的 ＋ 菜单里加一项「图库」——
  function findMenu() {
    const found = document.evaluate(
      "//*[not(*) and (normalize-space(text())='文档' or normalize-space(text())='Document')]",
      document.body, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
    for (let i = 0; i < found.snapshotLength; i++) {
      const label = found.snapshotItem(i);
      if (label.closest('[data-id], #pane-side, #side, .v2ta-panel, .v2td-dialog')) continue;
      let list = label.parentElement;
      for (let depth = 0; list && list !== document.body && depth < 8; depth++, list = list.parentElement) {
        const text = list.textContent;
        if (/照片和视频|照片与视频|Photos (&|and) videos/i.test(text) && /相机|联系人|Camera|Contact/i.test(text)) break;
      }
      if (!list || list === document.body) continue;
      let item = label;
      while (item.parentElement !== list) item = item.parentElement;
      return { list, item, label };
    }
    return null;
  }
  function closeMenu(ours) {
    const target = document.activeElement || document.body;
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true }));
    setTimeout(() => {
      if (!ours.isConnected) return;
      const plus = document.querySelector('#main footer [data-icon*="plus"], #main footer [data-icon="attach-menu-plus"]');
      plus?.closest('button, [role="button"]')?.click();
    }, 120);
  }
  function addMenuItem() {
    const menu = findMenu();
    if (!menu || menu.list.querySelector(':scope > .v2ta-menuitem')) return Boolean(menu);
    const ours = menu.item.cloneNode(true);
    ours.classList.add('v2ta-menuitem');
    for (const node of [ours, ...ours.querySelectorAll('*')]) {
      node.removeAttribute('id');
      node.removeAttribute('data-testid');
      for (const attr of [...node.attributes]) if (attr.name.startsWith('aria-')) node.removeAttribute(attr.name);
    }
    ours.setAttribute('role', 'button');
    ours.setAttribute('aria-label', '图库');
    ours.title = '打开图库，选图片一键发给客户';
    const text = document.evaluate(".//*[not(*) and (normalize-space(text())='文档' or normalize-space(text())='Document')]",
      ours, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue;
    if (text) text.textContent = '图库';
    const icon = make('span', 'v2ta-icon');
    icon.innerHTML = ICON;
    const old = ours.querySelector('svg, img');
    if (old) {
      const size = menu.item.querySelector('svg, img')?.getBoundingClientRect();
      if (size?.width) { icon.style.width = size.width + 'px'; icon.style.height = size.height + 'px'; }
      old.replaceWith(icon);
    } else if (text) {
      text.before(icon);
    }
    ours.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      if (!e.isTrusted) return;
      closeMenu(ours);
      open();
    });
    for (const kind of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) ours.addEventListener(kind, e => e.stopPropagation());
    const peers = [...menu.list.children].filter(c => c.tagName === menu.item.tagName && c !== ours);
    (peers.at(-1) || menu.item).after(ours);
    return true;
  }
  let menuTimer;
  document.addEventListener('click', e => {
    if (!e.isTrusted || !e.target.closest?.('#main footer') || e.target.closest('.v2td-bar')) return;
    clearInterval(menuTimer);
    let tries = 0;
    menuTimer = setInterval(() => {
      if (addMenuItem() || ++tries > 25) clearInterval(menuTimer);
    }, 80);
  }, true);

  // —— 入口二：按钮栏里的「图库」（＋ 菜单找不到时也能用）——
  const barButton = button(null, '图库', () => (panel.hidden ? open() : close()), 'v2ta-open', '图库：选图片一键发给客户');
  let scheduled = false;
  function mount() {
    scheduled = false;
    const bar = document.querySelector('#main .v2td-bar');
    if (!bar) return;
    const first = bar.querySelector(':scope > .v2ti-toggle, :scope > .v2tg-toggle');
    if (barButton.parentNode === bar && (!first || barButton.nextElementSibling === first ||
        barButton.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING)) return;
    first ? bar.insertBefore(barButton, first) : bar.append(barButton);
  }
  new MutationObserver(() => {
    if (!scheduled) { scheduled = true; requestAnimationFrame(mount); }
  }).observe(document.body, { childList: true, subtree: true });
  mount();
})();
