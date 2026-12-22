// 在每条消息旁边显示发送时客户那边的当地时间（按号码国家区号推算）：客户来信和你发出的都显示。
(() => {
  // 区号和时区表在 zones.js（客户看板也用）
  const regionOf = v2tRegionOf;
  const hm = (zone, now) => new Intl.DateTimeFormat('zh-CN', {timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}).format(now);
  const hourOf = (zone, now) => Number(new Intl.DateTimeFormat('en-GB', {timeZone: zone, hour: 'numeric', hourCycle: 'h23'}).format(now));
  // 与这台电脑所在时区相差几小时（可能有半小时）
  function offset(zone, now) {
    const at = z => {
      const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {timeZone: z, hourCycle: 'h23',
        year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric'})
        .formatToParts(now).map(x => [x.type, x.value]));
      return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    };
    return (at(zone) - at(Intl.DateTimeFormat().resolvedOptions().timeZone)) / 3600000;
  }
  function diffText(h) {
    if (!h) return '与你同一时间';
    const n = Math.abs(h);
    return (h < 0 ? '晚 ' : '早 ') + (Number.isInteger(n) ? n : n.toFixed(1)) + ' 小时';
  }

  let region = null, lastKey = '', asking = 0, timesAsking = 0, chatKey = '';
  const times = new Map();      // data-id → 发送时间（秒）
  const pending = new Set();    // 已在查询中的 data-id
  const tries = new Map();      // 你刚发出、暂时查不到时间的消息，稍后再查几次

  // 当地发送时间文字，例如「当地 08:28」；刚果（金）两个时区「当地 07:28/08:28」
  function label(seconds, out) {
    const at = new Date(seconds * 1000);
    const night = region.some(([, z]) => { const h = hourOf(z, at); return h >= 22 || h < 7; });
    const text = (night ? '🌙 ' : '') + '当地 ' + region.map(([, z]) => hm(z, at)).join('/');
    const now = new Date();
    const where = region.map(([name, z]) => name + ' 现在 ' + hm(z, now)).join('，');
    const hint = (out ? '你发这条消息时客户那边的当地时间' : '客户发这条消息时的当地时间') +
      '（按号码区号推算，' + diffText(offset(region[0][1], now)) + '）。' + where + '。' +
      (night ? '发送时对方那边是夜里。' : '');
    return {text, hint, night};
  }

  // 找到气泡：行里第一个明显比整行窄的块
  function bubbleOf(row, rowRect) {
    for (const el of row.querySelectorAll('div')) {
      if (el.classList.contains('v2tl-msg') || el.closest('.v2t-box,.v2ti-zh')) continue;
      const r = el.getBoundingClientRect();
      if (r.width >= 50 && r.width <= rowRect.width - 60 && r.height >= 20) return r;
    }
    return null;
  }
  function place(row, tag) {
    const rowRect = row.getBoundingClientRect();
    const bubble = bubbleOf(row, rowRect);
    if (!bubble || !rowRect.width) { tag.hidden = true; return; }
    if (getComputedStyle(row).position === 'static') row.style.position = 'relative';
    tag.hidden = false;
    const rtl = bubble.left - rowRect.left > rowRect.right - bubble.right; // 气泡在右侧时放左边
    tag.style.left = rtl ? '' : Math.round(bubble.right - rowRect.left + 8) + 'px';
    tag.style.right = rtl ? Math.round(rowRect.right - bubble.left + 8) + 'px' : '';
    tag.style.top = Math.max(0, Math.round(bubble.bottom - rowRect.top - 20)) + 'px';
  }

  const outgoing = row => row.dataset.id.startsWith('true_') || row.matches('.message-out') ||
    !!row.querySelector('.message-out,[data-icon="tail-out"]');
  function rows() {
    return [...document.querySelectorAll('#main [data-id]')].filter(r => !r.parentElement?.closest('[data-id]'));
  }

  function paint() {
    const list = region ? rows() : [];
    const keep = new Set();
    for (const row of list) {
      const t = times.get(row.dataset.id);
      if (!t) continue;
      let tag = row.querySelector(':scope > .v2tl-msg');
      if (!tag) {
        tag = document.createElement('span');
        tag.className = 'v2tl-msg';
        row.appendChild(tag);
      }
      const {text, hint, night} = label(t, outgoing(row));
      if (tag.textContent !== text) tag.textContent = text;
      tag.title = hint;
      tag.classList.toggle('v2tl-night', night);
      place(row, tag);
      keep.add(tag);
    }
    for (const tag of document.querySelectorAll('.v2tl-msg')) if (!keep.has(tag)) tag.remove();
  }

  // 备用：文字消息带有「[14:28, 2026/12/17] 名字:」，按这台电脑的时间解析
  function fromPlainText(row) {
    const raw = row.querySelector('[data-pre-plain-text]')?.getAttribute('data-pre-plain-text') || '';
    const m = raw.match(/^\[(上午|下午|凌晨|早上|中午|晚上)?\s*(\d{1,2}):(\d{2})\s*(AM|PM|am|pm)?/);
    if (!m) return 0;
    let h = Number(m[2]);
    if ((/下午|晚上/.test(m[1] || '') || /pm/i.test(m[4] || '')) && h < 12) h += 12;
    if ((m[1] === '凌晨' || /am/i.test(m[4] || '')) && h === 12) h = 0;
    const d = new Date();
    d.setHours(h, Number(m[3]), 0, 0);
    if (d > new Date(Date.now() + 60000)) d.setDate(d.getDate() - 1); // 时间只用于显示时分
    return Math.round(d / 1000);
  }

  function fetchTimes() {
    if (!region) return paint();
    const missing = rows().map(r => r.dataset.id).filter(id => !times.has(id) && !pending.has(id)).slice(0, 80);
    if (!missing.length) return paint();
    missing.forEach(id => pending.add(id));
    const token = Math.random().toString(36).slice(2);
    const id = 'times-' + (++timesAsking);
    let done = false;
    const finish = got => {
      if (done) return;
      done = true;
      let retry = false;
      window.removeEventListener('message', listener);
      for (const one of missing) {
        pending.delete(one);
        let t = got?.[one];
        const row = document.querySelector('#main [data-id="' + CSS.escape(one) + '"]');
        // 网页版回答了就以它为准；没给时间的（系统提示等）不显示。
        // 只有完全没回答时，才对文字消息用备用解析（只看时分）。
        if (!Number.isFinite(t)) {
          // 你刚发出的消息可能还没登记好，过 2 秒再查，最多 3 次
          if (row && outgoing(row) && (tries.get(one) || 0) < 3) {
            tries.set(one, (tries.get(one) || 0) + 1);
            retry = true;
            continue;
          }
          t = !got && row && (outgoing(row) || row.matches('.message-in') || row.querySelector('.message-in')) ? fromPlainText(row) : 0;
        }
        tries.delete(one);
        times.set(one, t || 0);
      }
      if (retry) { clearTimeout(timer); timer = setTimeout(check, 2000); }
      paint();
    };
    const listener = e => {
      if (e.source !== window || e.data?.src !== 'v2t-inject' || e.data.type !== 'msg-times' ||
          e.data.id !== id || e.data.token !== token) return;
      finish(e.data.times || {});
    };
    window.addEventListener('message', listener);
    window.postMessage({src: 'v2t-content', type: 'msg-times', id, token, ids: missing}, location.origin);
    setTimeout(() => finish(null), 4000);
  }

  // 备用：从聊天标题（未存名的号码）或消息 data-id 里取号码
  function fallbackDigits() {
    const title = document.querySelector('#main header [data-testid="conversation-info-header-chat-title"]')?.textContent?.trim() || '';
    if (/^\+[\d\s()-]{7,}$/.test(title)) return title.replace(/\D/g, '');
    for (const row of document.querySelectorAll('#main [data-id]')) {
      const m = row.dataset.id.match(/^(?:true|false)_(\d{6,})@c\.us/);
      if (m) return m[1];
    }
    return '';
  }
  function ask() {
    const token = Math.random().toString(36).slice(2);
    const id = 'region-' + (++asking);
    let done = false;
    const finish = digits => {
      if (done || id !== 'region-' + asking) return;
      done = true;
      window.removeEventListener('message', listener);
      region = digits ? regionOf(digits) : null;
      fetchTimes();
    };
    const listener = e => {
      if (e.source !== window || e.data?.src !== 'v2t-inject' || e.data.type !== 'chat-region' ||
          e.data.id !== id || e.data.token !== token) return;
      if (e.data.group) return finish('');
      finish(/^\d{1,4}$/.test(e.data.prefix || '') ? e.data.prefix : fallbackDigits());
    };
    window.addEventListener('message', listener);
    window.postMessage({src: 'v2t-content', type: 'chat-region', id, token}, location.origin);
    setTimeout(() => finish(fallbackDigits()), 1500);
  }

  function check() {
    if (!document.querySelector('#main')) { region = null; return paint(); }
    const title = document.querySelector('#main header [data-testid="conversation-info-header-chat-title"]')?.textContent || '';
    if (title !== chatKey) {
      chatKey = title;
      region = null;
      paint();
      ask();
    } else {
      fetchTimes();
    }
  }
  let timer;
  new MutationObserver(records => {
    if (records.every(r => [...r.addedNodes, ...r.removedNodes].every(n => n.classList?.contains('v2tl-msg')))) return;
    clearTimeout(timer);
    timer = setTimeout(check, 300);
  }).observe(document.body, {childList: true, subtree: true});
  addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(paint, 200); });
  check();
})();
