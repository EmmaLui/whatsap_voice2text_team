// 只处理当前聊天中有语音控件的消息。发送方向还会在网页侧按消息模型核对。
(() => {
  const VOICE = [
    '[data-testid="ptt_audio_body"]', '[data-testid="ptt-message-waveform"]',
    '[data-testid="audio-play"]', '[data-icon*="audio-play"]', '[data-icon*="ptt"]',
    'button[aria-label*="语音消息"]', '[aria-label*="voice message" i]',
    '[aria-label*="message vocal" i]', 'audio'
  ].join(',');
  const LANGS = { en: '英语', fr: '法语', pt: '葡萄牙语', ar: '阿拉伯语', es: '西班牙语', zh: '中文', sw: '斯瓦希里语' };
  const CACHE_VERSION = '1.2.0';
  const ENHANCE_HINT = '把这条语音的转写文字和这条之前最多 8 条正文交给 AI 结合上文翻译（不发音频、名字和号码），使用 AI 额度。';
  const states = new Map();
  let cache = {};
  const queue = [];
  let busy = 0, aiBusy = 0;
  // 给 context.js 用：已转好的语音文字可以当上文
  globalThis.v2tVoiceText = id => {
    const r = states.get(id)?.result || (Object.hasOwn(cache, id) ? cache[id] : null);
    return typeof r?.text === 'string' ? r.text.trim() : '';
  };

  function complete(r) {
    return r?.text?.trim() && (r.lang === 'zh' || r.zh?.trim() || r.enhanced?.zh?.trim());
  }

  function save(id, result) {
    cache[id] = { ...result, version: CACHE_VERSION, at: Date.now() };
    const keys = Object.keys(cache);
    if (keys.length > 3000) {
      keys.sort((a, b) => cache[a].at - cache[b].at);
      for (const k of keys.slice(0, keys.length - 3000)) delete cache[k];
    }
    chrome.storage.local.set({ v2t: cache }).catch(() => {});
  }

  function find(id) {
    return document.querySelector('#main [data-id="' + CSS.escape(id) + '"]');
  }

  function render(id, row = find(id)) {
    if (!row) return;
    const s = states.get(id);
    let box = row.querySelector(':scope > .v2t-box');
    if (!s || s.phase === 'skip') { box?.remove(); return; }
    if (!box) {
      box = document.createElement('div');
      box.className = 'v2t-box';
      box.setAttribute('role', 'status');
      box.dir = 'auto';
      row.append(box);
    }
    box.dataset.message = id;
    box.replaceChildren();
    function line(style, text) {
      const div = document.createElement('div');
      div.className = style;
      div.dir = 'auto';
      div.textContent = text;
      box.append(div);
    }
    function action(parent, label, onClick, hint = '') {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.title = hint;
      button.addEventListener('click', e => {
        e.stopPropagation();
        if (e.isTrusted && states.get(id) === s && find(id) === row && box.contains(button)) onClick();
      });
      parent.append(button);
    }
    const r = s.result;
    if (r?.text) line('v2t-orig', (LANGS[r.lang] || r.lang || '原文') + ' · ' + r.text);
    if (s.phase !== 'done' && s.phase !== 'error') {
      const status = { translating: '正在翻译成中文…', working: '正在转文字…' };
      return line('v2t-status', status[s.phase] || '正在读取语音…');
    }
    if (!complete(r) && !s.enhancing) {
      if (s.error) line('v2t-error', s.error);
      else line('v2t-status', r?.text ? '暂时未能翻译成中文' : '没有识别到说话内容');
      action(box, r?.text ? '重试翻译' : '重新转写', () => enqueue(id));
    }
    if (!r?.text?.trim() || r.lang === 'zh') return;

    // 1.23.0：默认显示 AI 结合上文的译文；AI 没完成时先显示谷歌机器翻译并标明
    const showGPT = r.enhanced?.zh && !s.showOriginal;
    if (showGPT || r.zh) line('v2t-zh', showGPT ? r.enhanced.zh : r.zh);
    if (s.enhancing) return line('v2t-status', 'AI 正在结合上文翻译…');
    if (s.enhanceError) line('v2t-error', s.enhanceError);
    const actions = document.createElement('div');
    actions.className = 'v2t-actions';
    actions.dir = 'ltr';
    box.append(actions);
    if (r.enhanced?.zh) {
      const source = document.createElement('span');
      source.textContent = showGPT ? 'AI · 结合上文' : '谷歌机器翻译';
      if (showGPT) source.title = r.enhanced.model || '';
      actions.append(source);
      if (r.zh) action(actions, showGPT ? '查看谷歌译文' : '查看 AI 译文', () => {
        s.showOriginal = !s.showOriginal;
        render(id);
      });
    } else {
      if (r.zh) {
        const source = document.createElement('span');
        source.textContent = '谷歌机器翻译';
        actions.append(source);
      }
      action(actions, 'AI 重译', () => enhance(id, s, true), ENHANCE_HINT);
      if (s.enhanceError) action(actions, '登录与设置', () => chrome.runtime.sendMessage({ type: 'settings' }));
    }
  }

  // 转好文字的外语语音自动交给 AI 结合上文翻译，最新的先翻，同时最多 2 条；每条只自动试一次
  function autoAI() {
    for (const [id, s] of [...states].reverse()) {
      if (aiBusy >= 2) return;
      const r = s.result;
      if (s.phase !== 'done' || s.aiTried || s.enhancing || !r?.text?.trim() || r.lang === 'zh' ||
          r.enhanced?.zh || !find(id)) continue;
      aiBusy++;
      enhance(id, s).finally(() => { aiBusy--; autoAI(); });
    }
  }

  function enqueue(id) {
    const job = { phase: 'queued', token: crypto.randomUUID(), attempts: 0 };
    states.set(id, job);
    queue.push(id);
    render(id);
    pump();
  }

  function finish(id, job, final) {
    if (states.get(id) !== job) return;
    clearTimeout(job.timer);
    states.set(id, final);
    busy--;
    render(id);
    pump();
    autoAI();
  }

  function fetchAudio(id, job) {
    if (states.get(id) !== job || job.phase !== 'fetch') return;
    if (!find(id)) return finish(id, job, { phase: 'away' });
    job.attempts++;
    window.postMessage({ src: 'v2t-content', type: 'fetch', id, token: job.token }, location.origin);
    job.timer = setTimeout(() => finish(id, job, {
      phase: 'error', error: '读取语音超时，请刷新 WhatsApp 或重试。'
    }), 25000);
  }

  function pump() {
    while (busy < 2 && queue.length) {
      const id = queue.shift();
      const job = states.get(id);
      if (job?.phase !== 'queued') continue;
      job.phase = 'fetch';
      busy++;
      fetchAudio(id, job);
    }
  }

  function b64(buf) {
    const bytes = new Uint8Array(buf);
    let ascii = '';
    for (let i = 0; i < bytes.length; i += 32768) {
      ascii += String.fromCharCode(...bytes.subarray(i, i + 32768));
    }
    return btoa(ascii);
  }

  async function enhance(id, s, manual = false) {
    if (s.enhancing || s.result?.enhanced?.zh || (!manual && s.aiTried)) return;
    s.aiTried = true;
    const { text, lang } = s.result;
    s.enhancing = true;
    s.enhanceError = '';
    render(id);
    try {
      const row = find(id);
      const context = row && typeof v2tContext === 'function' ? v2tContext(row) : [];
      const country = typeof v2tChatCountry === 'function' ? await v2tChatCountry() : '';
      const result = await v2tRunJob({ type: 'incoming', voice: true, text,
        ...(typeof lang === 'string' && /^[a-z-]{2,10}$/.test(lang) ? { lang } : {}),
        ...(country ? { country } : {}), ...(context.length ? { context } : {}) });
      if (states.get(id) !== s) return;
      if (!result?.zh?.trim() || (result.ai !== false && result.provider !== 'AI')) throw Error('没有收到译文');
      if (result.ai === false) {
        s.enhanceError = 'AI 没完成（' + (result.aiError || '原因不明') + '），先显示谷歌机器翻译';
        if (!s.result.zh?.trim()) {
          s.result = { ...s.result, zh: result.zh.trim() };
          save(id, s.result);
        }
      } else {
        s.result = { ...s.result, enhanced: { zh: result.zh.trim(), model: result.model } };
        s.phase = 'done';
        save(id, s.result);
      }
    } catch (err) {
      s.enhanceError = /failed to fetch/i.test(err.message) ? '连不上本机翻译服务' : err.message;
    } finally {
      s.enhancing = false;
      if (states.get(id) === s) render(id);
    }
  }

  async function transcribe(id, job, buf) {
    job.phase = 'working';
    render(id);
    try {
      if (!(buf instanceof ArrayBuffer) || !buf.byteLength) throw Error('音频为空');
      if (buf.byteLength > 30 * 1024 * 1024) throw Error('语音超过 30 MB');
      const result = await v2tRunJob({ type: 'transcribe', b64: b64(buf) }, (status, partial) => {
        if (partial?.text) job.result = partial;
        if (status === 'translating' && job.phase !== 'translating') {
          job.phase = 'translating';
          render(id);
        }
      });
      if (states.get(id) !== job) return;
      if (typeof result?.text !== 'string') throw Error('本机服务没有返回文字');
      // 翻译没完成也先存下转写：客户记忆用原文，下次打开只补译文，不重新转写
      if (result.text.trim()) save(id, result);
      finish(id, job, { phase: 'done', result });
    } catch (err) {
      const message = /failed to fetch/i.test(err.message) ? '连不上本机转文字服务' : err.message;
      const label = job.result?.text ? '翻译失败' : '转写失败';
      finish(id, job, { phase: 'error', result: job.result, error: label + ' · ' + message });
    }
  }

  window.addEventListener('message', e => {
    if (e.source !== window || e.origin !== location.origin || e.data?.src !== 'v2t-inject') return;
    const { type, id, token, reason, buf } = e.data;
    const job = states.get(id);
    if (job?.phase !== 'fetch' || job.token !== token || !['audio','manual','skip'].includes(type)) return;
    clearTimeout(job.timer);
    if (type === 'audio') return transcribe(id, job, buf);
    if (type === 'skip') return finish(id, job, { phase: 'skip' });
    if (job.attempts < 3 && ['message','modules','media','download'].includes(reason)) {
      job.timer = setTimeout(() => fetchAudio(id, job), 1100 * job.attempts);
      return;
    }
    const hint = {
      modules: 'WhatsApp 模块未就绪，请刷新网页。',
      message: '暂时找不到这条语音，请稍后重试。',
      direction: '无法确认语音的发送方。',
      ambiguous: '有多条语音使用同一编号，已暂停识别。',
    }[reason] || '无法读取语音，请点播放后重试。';
    finish(id, job, { phase: 'error', error: hint });
  });

  function scan() {
    const main = document.querySelector('#main');
    if (!main) return;
    for (const row of main.querySelectorAll('[data-id]')) {
      const id = row.dataset.id;
      const box = row.querySelector(':scope > .v2t-box');
      if (!id || id.startsWith('true_') || row.querySelector('.message-out, [data-icon="tail-out"]') ||
          !row.querySelector(VOICE)) {
        box?.remove();
        continue;
      }
      const s = states.get(id);
      if (!s || s.phase === 'away') {
        const hit = Object.hasOwn(cache, id) && cache[id];
        // 1.1.0 的完整结果没有版本字段，直接复用原文，避免重新下载和转写。
        if ((!hit?.version || hit.version === CACHE_VERSION) && (complete(hit) || (hit?.version && hit.text?.trim()))) {
          states.set(id, { phase: 'done', result: hit });
          render(id, row);
        } else enqueue(id);
      } else if (!box || box.dataset.message !== id) {
        render(id, row);
      }
    }
    // 整个聊天看完再排 AI 翻译，这样最新的先翻
    autoAI();
  }

  // 用户主动播放后重新检查媒体缓存。绝不把刚创建的任意音频挂到最近点击的消息上。
  document.addEventListener('click', e => {
    const row = e.target.closest?.('#main [data-id]');
    if (!row || e.target.closest('.v2t-box') || !e.target.closest('button,[role=button]')?.closest(VOICE)) return;
    const id = row.dataset.id;
    const s = states.get(id);
    if (s?.phase === 'error' && !s.enhancing) enqueue(id);
  }, true);

  let timer;
  function schedule() {
    if (timer) return;
    timer = setTimeout(() => { timer = null; scan(); }, 250);
  }
  chrome.storage.local.get('v2t').then(data => { cache = data?.v2t || {}; }).catch(() => {}).finally(() => {
    new MutationObserver(schedule).observe(document.body, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['data-id','data-testid']
    });
    scan();
  });
})();
