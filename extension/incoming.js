// 只翻译当前单聊中出现在屏幕上的正文：客户的来信和自己发出的消息都翻。网页侧只核对方向，不提供待译文字。
(() => {
  const ROW = '#main [data-id]';
  const BODY = '[data-pre-plain-text] span.selectable-text, [data-pre-plain-text] [data-testid="selectable-text"]';
  const QUOTE = '[data-testid*="quoted"], [data-testid*="reply-preview"], blockquote';
  const states = new Map(), probes = new Map(), cache = new Map();
  let enabled = false, timer, active = 0;
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'v2ti-toggle';
  toggle.title = '译中（圆点绿色＝开）。开启时，单聊里客户的外文来信和你发出的外文消息，都会交给 AI 结合上文翻成中文：附带这条之前最多 8 条正文和对方号码所属国家名，帮它看懂语音输入、打错字和指代（不发名字和号码），使用 AI 额度。AI 没登录或出错时先显示谷歌机器翻译并标明。点击切换。';
  toggle.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    if (e.isTrusted) chrome.storage.local.set({ autoIncoming: !enabled });
  });
  function setEnabled(on) {
    enabled = on;
    toggle.textContent = '译中';
    toggle.setAttribute('aria-pressed', String(on));
    if (!on) {
      for (const s of states.values()) s.box?.remove();
      states.clear();
    }
    schedule();
  }
  function needsTranslation(text) {
    const words = text.replace(/(?:https?:\/\/|www\.)\S+|\S+@\S+\.\S+/gi, '')
      .replace(/[\p{Script=Han}\p{N}\p{P}\p{S}\s]/gu, '');
    if (!/\p{L}/u.test(words)) return false;
    // 已是中文的消息常夹有英文品牌或币种。
    if (/\p{Script=Han}/u.test(text) && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)
        && !/[a-z]{2}/.test(words) && /^[A-Za-z]+$/.test(words)) return false;
    return !/(?:verification code|one.time (?:code|password)|验证码|\bOTP\b)/i.test(text);
  }
  function message(row) {
    if (!row.dataset.id || row.querySelector('[data-testid="ptt_audio_body"]')) return;
    // 自己发出的消息也翻。页面上看得出的方向，再交给网页侧按消息记录核对一次，对不上就不翻。
    // 连发几条时 WhatsApp 只给第一条画小尾巴，后面几条看不出方向：out 记为 null，由消息记录决定。
    const id = row.dataset.id;
    const mine = id.startsWith('true_') || row.matches('.message-out') ||
      Boolean(row.querySelector('.message-out,[data-icon="tail-out"]'));
    const theirs = id.startsWith('false_') || row.matches('.message-in') ||
      Boolean(row.querySelector('.message-in,[data-icon="tail-in"]'));
    const out = mine === theirs ? null : mine;
    const node = [...row.querySelectorAll(BODY)].find(n => !n.closest(QUOTE));
    if (!node) return;
    const text = node.innerText.trim();
    if (!text || !needsTranslation(text)) return;
    return { node, text, out, anchor: node.closest('[data-pre-plain-text]') };
  }
  // 1.23.0 起结合上文翻译，同一句话在不同聊天里意思可能不同：缓存按「消息编号 + 原文」区分
  const key = s => s.id + '\n' + s.text;
  // 谷歌机器翻译（AI 没完成）的结果只留 5 分钟，之后再看到这条会重新找 AI
  const FALLBACK_MS = 300000;
  function fromCache(s) {
    const hit = cache.get(key(s));
    if (!hit || (hit.fallback && Date.now() - hit.at > FALLBACK_MS)) return;
    s.zh = hit.zh;
    s.fallback = hit.fallback || '';
  }
  function current(s) {
    return enabled && s.row.isConnected && states.get(s.row) === s &&
      s.id === s.row.dataset.id && s.node.isConnected && s.text === s.node.innerText.trim();
  }
  function visible(s) {
    if (document.hidden || !current(s)) return false;
    const r = s.node.getBoundingClientRect();
    const panel = s.row.closest('[data-testid="conversation-panel-messages"]') ||
      document.querySelector('#main');
    if (!panel) return false;
    const p = panel.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > Math.max(p.top, 0) &&
      r.top < Math.min(p.bottom, innerHeight) && r.right > 0 && r.left < innerWidth;
  }
  function display(s) {
    if (!current(s) || !s.anchor.isConnected || s.box?.isConnected) return;
    const box = document.createElement('div');
    box.className = 'v2ti-zh';
    box.dir = 'ltr';
    box.translate = false;
    box.title = s.out ? 'AI · 结合上文的中文译文（你发出的这条）' : 'AI · 结合上文的中文译文';
    if (s.error) {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.textContent = '翻译失败 · 重试';
      retry.title = s.error;
      retry.addEventListener('click', e => {
        e.stopPropagation();
        if (!e.isTrusted || !current(s)) return;
        box.remove();
        s.error = '';
        schedule();
      });
      box.append(retry);
    } else {
      box.textContent = s.zh || '翻译中…';
      box.classList.toggle('v2ti-wait', !s.zh);
      if (s.zh && s.fallback) {
        // AI 没完成：先显示谷歌机器翻译，标明来源，可以再找 AI 翻一次
        box.title = '谷歌机器翻译，没有结合上文。AI 没完成：' + s.fallback;
        box.classList.toggle('v2ti-fallback', true);
        const note = document.createElement('span');
        note.className = 'v2ti-src';
        note.textContent = '谷歌机器翻译';
        note.title = 'AI 没完成：' + s.fallback;
        const again = document.createElement('button');
        again.type = 'button';
        again.textContent = 'AI 重译';
        again.title = '再交给 AI 结合上文翻译一次';
        again.addEventListener('click', e => {
          e.stopPropagation();
          if (!e.isTrusted || !current(s) || s.busy) return;
          cache.delete(key(s));
          s.zh = '';
          s.fallback = '';
          box.remove();
          translate(s);
        });
        box.append(note, again);
      }
    }
    s.box = box;
    s.anchor.after(box);
  }
  function probe(s) {
    const token = crypto.randomUUID();
    s.checks++;
    s.probing = true;
    const complete = (value, out, prefix) => {
      clearTimeout(timeout);
      probes.delete(token);
      if (!current(s)) return;
      s.probing = false;
      if (typeof out === 'boolean') s.out = out;
      // 只拿号码前 4 位换算国家名（例如「坦桑尼亚」），号码本身不交给 AI
      if (typeof prefix === 'string' && /^\d{1,4}$/.test(prefix)) s.country = v2tCountryOf(prefix);
      if (typeof value === 'boolean') s.eligible = value;
      else if (s.checks >= 3) s.eligible = false;
      else s.next = Date.now() + 700;
      schedule();
    };
    const timeout = setTimeout(complete, 2500);
    probes.set(token, { id: s.id, complete });
    window.postMessage({ src: 'v2t-content', type: 'direction', id: s.id, out: s.out, token }, location.origin);
  }
  window.addEventListener('message', e => {
    if (e.source !== window || e.origin !== location.origin || e.data?.src !== 'v2t-inject') return;
    const task = probes.get(e.data.token);
    if (task && task.id === e.data.id) {
      const direction = e.data.type === 'direction';
      task.complete(direction ? e.data.eligible : undefined, direction ? e.data.out : undefined,
        direction ? e.data.prefix : undefined);
    }
  });
  async function translate(s) {
    s.busy = true;
    active++;
    display(s);
    try {
      // 上文：这条之前最多 8 条正文（客户 / 我方），帮 AI 看懂语音输入、打错字和指代
      const context = typeof v2tContext === 'function' ? v2tContext(s.row) : [];
      const r = await v2tRunJob({ type: 'incoming', text: s.text, ...(s.country ? { country: s.country } : {}),
        ...(context.length ? { context } : {}), ...(s.out === true ? { mine: true } : {}) });
      if (!r?.zh?.trim() || (r.ai !== false && r.provider !== 'AI')) throw Error('没有收到完整译文');
      s.zh = r.zh.trim();
      s.fallback = r.ai === false ? (r.aiError || 'AI 没完成') : '';
      if (cache.size >= 500) cache.delete(cache.keys().next().value);
      cache.set(key(s), { zh: s.zh, fallback: s.fallback, at: Date.now() });
    } catch (e) {
      s.error = e.message || '翻译未完成';
    } finally {
      active--;
      s.busy = false;
      s.box?.remove();
      if (current(s)) display(s);
      schedule();
    }
  }
  function scan() {
    timer = null;
    const bar = document.querySelector('#main .v2td-bar');
    if (bar && toggle.parentNode !== bar) bar.append(toggle);
    if (!enabled || document.hidden) return;
    for (const [row, s] of states) {
      if (!current(s) || !row.matches(ROW) || message(row)?.node !== s.node) {
        s.box?.remove();
        states.delete(row);
      }
    }
    // 从最新消息开始，不为已滚走或已切换的会话排队。
    for (const row of [...document.querySelectorAll(ROW)].reverse()) {
      let s = states.get(row);
      if (!s) {
        const m = message(row);
        if (!m) continue;
        s = { ...m, row, id: row.dataset.id, checks: 0 };
        states.set(row, s);
      }
      if (s.eligible === false || !visible(s)) continue;
      if (s.eligible !== true) {
        if (!s.probing) {
          if (s.next > Date.now()) schedule(750);
          else probe(s);
        }
        continue;
      }
      if (!s.zh && !s.busy && !s.error) fromCache(s);
      if (s.zh || s.busy || s.error) display(s);
      else if (active < 2) translate(s);
    }
  }
  function schedule(delay = 150) {
    if (!timer) timer = setTimeout(scan, delay);
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.autoIncoming) setEnabled(changes.autoIncoming.newValue !== false);
  });
  chrome.storage.local.get('autoIncoming').then(v => setEnabled(v.autoIncoming !== false));
  new MutationObserver(() => schedule()).observe(document.body, {
    subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ['data-id', 'data-pre-plain-text', 'data-testid']
  });
  document.addEventListener('scroll', () => schedule(), true);
  document.addEventListener('visibilitychange', () => schedule());
  window.addEventListener('resize', () => schedule());
})();
