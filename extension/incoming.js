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
  toggle.title = '译中（圆点绿色＝开）。开启时，单聊里客户的外文来信和你发出的外文消息，都会交给 OpenAI 翻成中文，使用 ChatGPT 额度。点击切换。';
  toggle.addEventListener('click', async e => {
    e.preventDefault();
    e.stopPropagation();
    if (!e.isTrusted) return;
    if (!enabled) {
      // 还没连接 ChatGPT：不开启，直接打开登录页
      const account = await chrome.runtime.sendMessage({ type: 'account' }).catch(() => null);
      if (account && !account.ready) return chrome.runtime.sendMessage({ type: 'settings' }).catch(() => {});
    }
    chrome.storage.local.set({ autoIncoming: !enabled });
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
    // 自己发出的消息（团队版也翻译）。方向再交给网页侧按消息记录核对一次。
    const out = row.dataset.id.startsWith('true_') || row.matches('.message-out') ||
      Boolean(row.querySelector('.message-out,[data-icon="tail-out"]'));
    const node = [...row.querySelectorAll(BODY)].find(n => !n.closest(QUOTE));
    if (!node) return;
    const text = node.innerText.trim();
    if (!text || !needsTranslation(text)) return;
    return { node, text, out, anchor: node.closest('[data-pre-plain-text]') };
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
    box.title = s.out ? 'ChatGPT · 你发出的这条消息的中文译文' : 'ChatGPT · 中文译文';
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
    }
    s.box = box;
    s.anchor.after(box);
  }
  function probe(s) {
    const token = crypto.randomUUID();
    s.checks++;
    s.probing = true;
    const complete = value => {
      clearTimeout(timeout);
      probes.delete(token);
      if (!current(s)) return;
      s.probing = false;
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
    if (task && task.id === e.data.id) task.complete(e.data.type === 'direction' ? e.data.eligible : undefined);
  });
  async function translate(s) {
    s.busy = true;
    active++;
    display(s);
    try {
      const r = await v2tRunJob({ type: 'incoming', text: s.text });
      if (r?.provider !== 'ChatGPT' || !r.zh?.trim()) throw Error('没有收到完整译文');
      s.zh = r.zh.trim();
      if (cache.size >= 500) cache.delete(cache.keys().next().value);
      cache.set(s.text, s.zh);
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
      if (!s.zh && !s.busy && !s.error) s.zh = cache.get(s.text);
      if (s.zh || s.busy || s.error) display(s);
      else if (active < 2) translate(s);
    }
  }
  function schedule(delay = 150) {
    if (!timer) timer = setTimeout(scan, delay);
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.autoIncoming) setEnabled(changes.autoIncoming.newValue === true);
  });
  // 团队版默认关闭：登录 ChatGPT 后再点「译中」开启
  chrome.storage.local.get('autoIncoming').then(v => setEnabled(v.autoIncoming === true));
  new MutationObserver(() => schedule()).observe(document.body, {
    subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ['data-id', 'data-pre-plain-text', 'data-testid']
  });
  document.addEventListener('scroll', () => schedule(), true);
  document.addEventListener('visibilitychange', () => schedule());
  window.addEventListener('resize', () => schedule());
})();
