// 只操作选中的会话草稿。插件没有发送动作，也不模拟按键。
(() => {
  const MODES = { en: '译成英文', fr: '译成法语', sw: '译成斯瓦希里语', polish: 'AI 润色' };
  const TARGETS = { en: '英文', fr: '法语', sw: '斯瓦希里语', polish: '原语言润色' };
  const INPUT = '#main footer [data-testid="conversation-compose-box-input"][contenteditable="true"]';
  const compose = () => document.querySelector(INPUT) ||
    document.querySelector('#main footer [contenteditable="true"][role="textbox"]');
  const title = () => document.querySelector('#main header [data-testid="conversation-info-header-chat-title"]');
  let session, undo;

  // Lexical 把换行存成段落或 br，表情也可能是图片。
  function read(editor) {
    function text(node) {
      if (node.nodeType === 3) return node.nodeValue;
      if (node.tagName === 'IMG') return node.alt || '';
      if (node.tagName === 'BR') return node.parentNode.childNodes.length === 1 ? '' : '\n';
      return Array.from(node.childNodes, text).join('');
    }
    return Array.from(editor.childNodes, text).join('\n').replace(/\u00a0/g, ' ').replace(/\u200b/g, '');
  }

  function snapshot(editor) {
    const heading = title();
    return { editor, heading, name: heading?.textContent, label: editor.getAttribute('aria-label'), before: read(editor) };
  }

  function sameChat(s) {
    return s.editor.isConnected && s.editor === compose() && s.heading === title() &&
      s.name === s.heading?.textContent && s.label === s.editor.getAttribute('aria-label') &&
      Boolean(s.name || s.label);
  }

  const make = (tag, cls, value) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (value) node.textContent = value;
    return node;
  };
  function button(parent, label, click, cls, hint) {
    const b = make('button', cls, label);
    b.type = 'button';
    if (hint) b.title = hint;
    b.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      if (e.isTrusted && !b.disabled) click();
    });
    parent.append(b);
    return b;
  }

  const bar = make('div', 'v2td-bar');
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'ChatGPT 草稿助手');
  const brand = make('span', 'v2td-brand', '✦');
  brand.title = 'ChatGPT 草稿助手';
  bar.append(brand);
  // 没连接 ChatGPT 时显示，点了打开登录页；连上以后自动隐藏
  const connect = button(bar, '连接 ChatGPT', () => chrome.runtime.sendMessage({ type: 'settings' }), 'v2td-connect');
  connect.hidden = true;
  let ready = null, service = true, checkedAt = 0, checking = null;
  function checkAccount(force = false) {
    if (checking) return checking;
    if (!force && Date.now() - checkedAt < 5000) return Promise.resolve();
    checkedAt = Date.now();
    checking = chrome.runtime.sendMessage({ type: 'account' }).then(a => {
      if (!a) return;
      ready = a.ready;
      service = a.service;
      connect.hidden = a.ready;
      connect.textContent = a.service ? '连接 ChatGPT' : '本机服务未运行';
      connect.title = a.service
        ? '英文 / 法语 / 斯语 / 润色和「译中」要用你自己的 ChatGPT 账号。点这里登录，语音转文字不需要。'
        : '本机服务没有运行，语音转文字和翻译都用不了。点这里查看怎么启动。';
    }).catch(() => {}).finally(() => { checking = null; });
    return checking;
  }
  function nudge() {
    connect.classList.remove('v2td-nudge');
    void connect.offsetWidth;
    connect.classList.add('v2td-nudge');
  }
  window.addEventListener('focus', () => checkAccount());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkAccount(); });
  const SHORT = { en: '英文', fr: '法语', sw: '斯语', polish: '润色' };
  const quick = {};
  for (const [mode, label] of Object.entries(MODES)) {
    quick[mode] = button(bar, SHORT[mode] || label, () => direct(mode), '', label + '：直接把输入框里的文字换成' +
      (mode === 'polish' ? '润色后的版本（保留原语言）' : TARGETS[mode]) + '，不会发送。可点「撤销」恢复原文。');
  }
  const status = make('span', 'v2td-status');
  status.setAttribute('role', 'status');
  status.hidden = true;
  bar.append(status);
  let statusTimer;
  function say(text, ms = 5000) {
    clearTimeout(statusTimer);
    status.textContent = text;
    status.hidden = !text;
    if (text && ms) statusTimer = setTimeout(() => { status.hidden = true; }, ms);
  }
  const restore = button(bar, '撤销', async () => {
    if (!undo || !sameChat(undo) || read(undo.editor) !== undo.after) return;
    const old = undo;
    await replace(old, old.after, old.before);
    if (undo === old && sameChat(old) && read(old.editor) === old.before) clearUndo();
  }, 'v2td-restore', '恢复成替换前的原文');
  function clearUndo() {
    undo = null;
    restore.hidden = true;
  }
  clearUndo();

  const dialog = make('dialog', 'v2td-dialog');
  dialog.setAttribute('aria-label', 'ChatGPT 草稿预览');
  const heading = make('div', 'v2td-head');
  heading.append(make('strong', '', '✦  ChatGPT 草稿助手'));
  const cancel = () => { session = null; dialog.close(); original.value = preview.value = ''; };
  button(heading, '关闭', cancel, 'v2td-link');
  const modes = make('div', 'v2td-modes');
  const tabs = {};
  for (const [mode, name] of Object.entries(MODES)) {
    tabs[mode] = button(modes, name, () => choose(mode));
  }
  const columns = make('div', 'v2td-columns');
  function field(name, placeholder) {
    const wrap = make('label');
    const label = make('span', '', name);
    const input = make('textarea');
    input.dir = 'auto';
    input.setAttribute('aria-label', name);
    input.placeholder = placeholder;
    wrap.append(label, input);
    columns.append(wrap);
    return input;
  }
  const original = field('原文', '输入想对客户说的话，回车可以换行');
  const preview = field('预览 · 可编辑', '生成后可在这里修改');
  const notice = make('div', 'v2td-notice');
  notice.setAttribute('role', 'status');
  const actions = make('div', 'v2td-controls');
  const settings = button(actions, '登录与设置', () => chrome.runtime.sendMessage({ type: 'settings' }), 'v2td-link');
  const copy = button(actions, '复制结果', async () => {
    try {
      await navigator.clipboard.writeText(preview.value);
      notice.textContent = '已复制。';
    } catch {
      preview.select();
      notice.textContent = '已选中结果，请按 ⌘C（Windows 按 Ctrl+C）复制。';
    }
  }, 'v2td-link');
  const generate = button(actions, '生成', run, 'v2td-secondary');
  const apply = button(actions, '确认填入', commit, 'v2td-primary');
  dialog.append(heading, modes, columns, notice, actions);
  // 原生模态窗口会使 WhatsApp 的输入框和发送按钮在预览期间不可交互。
  for (const kind of ['keydown', 'keypress', 'keyup']) {
    window.addEventListener(kind, e => {
      if (dialog.open && dialog.contains(e.target)) e.stopPropagation();
      if ((session?.applying || directBusy) && e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);
  }
  dialog.addEventListener('cancel', e => { e.preventDefault(); cancel(); });

  // 点窗口外面的空白处（暗色背景）就关闭。按下和松开都在外面才算，避免拖选文字时误关。
  let downOutside = false;
  const outside = e => {
    if (e.target !== dialog) return false;
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  dialog.addEventListener('pointerdown', e => { downOutside = outside(e); });
  dialog.addEventListener('click', e => {
    const close = downOutside && outside(e) && e.isTrusted;
    downOutside = false;
    if (close) cancel();
  });

  function update() {
    const s = session;
    if (!s) return;
    const busy = s.busy;
    const ready = Boolean(preview.value.trim());
    original.readOnly = busy;
    preview.readOnly = busy || !s.generated;
    copy.disabled = busy || !ready;
    apply.disabled = busy || !ready || !s.generated || s.blocked;
    generate.disabled = busy || !original.value.trim();
    generate.textContent = busy ? '生成中…' : s.mode === 'polish' ? '润色原文' : '生成' + TARGETS[s.mode];
    for (const [mode, tab] of Object.entries(tabs)) {
      tab.disabled = busy;
      tab.setAttribute('aria-pressed', String(mode === s.mode));
    }
  }
  function resetPreview() {
    session.generated = false;
    preview.value = '';
    settings.hidden = true;
    notice.textContent = '只将本次原文交给 ChatGPT。确认填入后，由你手动发送。';
    update();
  }
  original.addEventListener('input', resetPreview);
  preview.addEventListener('input', update);

  function choose(mode) {
    if (session.busy || mode === session.mode) return;
    // 同一原文的不同预览独立保留，切回时无需再次请求。
    if (session.generated) session.versions[session.mode] = preview.value;
    session.mode = mode;
    resetPreview();
    if (original.value.trim()) run();
    else original.focus();
  }
  original.addEventListener('input', () => { session.versions = {}; });

  function open(mode) {
    const editor = compose();
    if (!editor || dialog.open || session?.applying) return;
    session = { ...snapshot(editor), mode, versions: {}, busy: false, blocked: false };
    original.value = session.before;
    resetPreview();
    dialog.showModal();
    original.focus();
    if (original.value.trim()) run();
  }

  async function run() {
    const s = session;
    if (!s || s.busy || !original.value.trim()) return;
    if (!sameChat(s)) return cancel();
    s.busy = true;
    settings.hidden = true;
    notice.textContent = 'ChatGPT 正在处理草稿…';
    update();
    try {
      if (!s.versions[s.mode]) {
        const result = await v2tRunJob({ type: 'draft', text: original.value, mode: s.mode });
        if (session !== s) return;
        if (result?.mode !== s.mode || !result.output?.trim()) throw Error('没有收到完整结果，请重试。');
        s.versions[s.mode] = result.output;
      }
      preview.value = s.versions[s.mode];
      s.generated = true;
      notice.textContent = '请核对数字和条件。确认填入只会更新草稿，不会发送。';
    } catch (err) {
      if (session !== s) return;
      settings.hidden = false;
      notice.textContent = /fetch/i.test(err.message) ? '连不上本机翻译服务，请重试。' : err.message;
    } finally {
      if (session === s) { s.busy = false; update(); }
    }
  }

  // 通过编辑器支持的纯文本粘贴更新 Lexical 状态，避免直接改动 React 管理的 DOM。
  const settle = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function replace(target, expected, value) {
    const { editor } = target;
    const unchanged = () => sameChat(target) && read(editor) === expected;
    if (!unchanged()) return '草稿已变动';
    editor.focus({ preventScroll: true });
    await settle(50);
    if (!unchanged() || document.activeElement !== editor) return '未能定位原输入框';
    if (expected) {
      // 等待 Lexical 消化浏览器的 selectionchange，再用粘贴替换所选文字。
      // 选中范围未同步时直接粘贴，Lexical 会把文本追加到旧光标位置。
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      const first = walker.nextNode();
      if (!first) return '草稿含特殊内容';
      let last = first;
      while (walker.nextNode()) last = walker.currentNode;
      const selection = window.getSelection();
      selection.setBaseAndExtent(first, 0, last, last.length);
      await settle(80);
      const normalized = t => t.replace(/[\s\u200b]/g, '');
      if (!unchanged() || document.activeElement !== editor || selection.isCollapsed ||
          !editor.contains(selection.anchorNode) || !editor.contains(selection.focusNode) ||
          normalized(selection.toString()) !== normalized(editor.textContent)) return '未能选中完整原文';
    }
    if (!value) {
      // 交由编辑器自己的 beforeinput 处理器清空已选中的整段草稿。
      const deletion = new InputEvent('beforeinput', {
        inputType: 'deleteContentBackward', bubbles: true, cancelable: true
      });
      if (editor.dispatchEvent(deletion) && unchanged() && document.activeElement === editor) {
        document.execCommand('delete', false);
      }
      return;
    }
    const data = new DataTransfer();
    data.setData('text/plain', value);
    const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
    const before = read(editor);
    editor.dispatchEvent(event);
    if (!event.defaultPrevented && read(editor) === before && document.activeElement === editor) {
      document.execCommand('insertText', false, value);
    }
  }

  // 点语言按钮：把输入框里的文字直接换成译文，不弹窗。出问题时才退回预览窗口。
  let directBusy = false;
  async function direct(mode) {
    const editor = compose();
    if (!editor || directBusy || dialog.open || session?.applying) return;
    const target = snapshot(editor);
    const text = target.before.trim();
    if (!text) { say('先在输入框里写好中文，再点语言', 3000); editor.focus(); return; }
    if (ready === false) await checkAccount(true);
    if (ready === false) {
      say(service ? '先点左边的「连接 ChatGPT」登录你的账号' : '本机服务没有运行，点左边的按钮看怎么启动', 6000);
      nudge();
      return;
    }
    if (editor.querySelector('[data-mention-jid], [data-lexical-decorator]')) return open(mode);
    directBusy = true;
    const btn = quick[mode];
    const label = btn.textContent;
    for (const b of Object.values(quick)) b.disabled = true;
    btn.textContent = mode === 'polish' ? '润色中…' : '翻译中…';
    say('');
    let output;
    try {
      const result = await v2tRunJob({ type: 'draft', text: target.before, mode });
      if (result?.mode !== mode || !result.output?.trim()) throw Error('没有收到完整结果，请重试。');
      output = result.output.trim();
    } catch (err) {
      say(/fetch/i.test(err.message) ? '连不上本机翻译服务，请稍后重试' : err.message, 8000);
      checkAccount(true);
      return done();
    }
    // 等待期间换了聊天或改了草稿：不覆盖，改用预览窗口让你复制
    if (!sameChat(target) || read(target.editor) !== target.before) {
      done();
      return showResult(mode, target.before, output, '翻译期间草稿或聊天有变化，没有自动替换。');
    }
    clearUndo();
    const reason = await replace(target, target.before, output).catch(() => '写入时遇到错误');
    await settle(150);
    done();
    if (!sameChat(target)) return;
    if (read(target.editor).trim() !== output.replace(/\u00a0/g, ' ').replace(/\u200b/g, '')) {
      return showResult(mode, target.before, output, (reason || '无法确认全文已替换') + '，请复制结果并检查输入框。');
    }
    undo = { ...snapshot(target.editor), before: target.before, after: read(target.editor) };
    restore.hidden = false;
    function done() {
      directBusy = false;
      btn.textContent = label;
      for (const b of Object.values(quick)) b.disabled = false;
    }
  }
  function showResult(mode, before, output, message) {
    const editor = compose();
    if (!editor || dialog.open) return;
    session = { ...snapshot(editor), before: read(editor), mode, versions: { [mode]: output }, busy: false, blocked: false };
    original.value = before;
    preview.value = output;
    session.generated = true;
    update();
    notice.textContent = message;
    dialog.showModal();
  }

  async function commit() {
    const s = session;
    if (!s || !s.generated || s.busy || !preview.value.trim()) return;
    if (!sameChat(s) || read(s.editor) !== s.before || s.editor.querySelector('[data-mention-jid], [data-lexical-decorator]')) {
      notice.textContent = '会话或原草稿有变化，或包含特殊内容。请复制结果后手动粘贴。';
      s.blocked = true;
      update();
      return;
    }
    const value = preview.value.trim();
    clearUndo();
    s.applying = true;
    dialog.close();
    await settle(30);
    const reason = await replace(s, s.before, value).catch(() => '写入时遇到错误');
    window.setTimeout(() => {
      if (session !== s || !sameChat(s)) return;
      s.applying = false;
      if (read(s.editor).trim() !== value.replace(/\u00a0/g, ' ').replace(/\u200b/g, '')) {
        notice.textContent = (reason || '无法确认全文已填入') + '，请复制结果并检查输入框。';
        s.blocked = true;
        update();
        dialog.showModal();
        return;
      }
      undo = { ...snapshot(s.editor), before: s.before, after: read(s.editor) };
      restore.hidden = false;
      cancel();
    }, 150);
  }

  let scheduled = false;
  function sync() {
    scheduled = false;
    const editor = compose();
    if (session && !sameChat(session)) cancel();
    if (undo && (!sameChat(undo) || read(editor) !== undo.after)) clearUndo();
    if (!editor) { bar.remove(); return; }
    const footer = editor.closest('footer');
    if (bar.parentNode !== footer) { footer.prepend(bar); checkAccount(); }
    if (!dialog.isConnected) document.body.append(dialog);
  }
  new MutationObserver(() => {
    if (!scheduled) { scheduled = true; requestAnimationFrame(sync); }
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
  sync();
})();
