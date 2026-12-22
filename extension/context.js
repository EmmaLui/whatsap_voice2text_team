// 1.23.0：AI 翻译时带上同一单聊里这条消息之前的几条（上文），帮 AI 看懂语音输入、打错字和指代。
// 只取正文和「客户 / 我方」，不取名字、头像、号码；正文里像电话号码的长数字串换成「[号码]」。
const V2T_CONTEXT = { max: 8, each: 400, total: 2400 };
const V2T_BODY = '[data-pre-plain-text] span.selectable-text, [data-pre-plain-text] [data-testid="selectable-text"]';
const V2T_QUOTE = '[data-testid*="quoted"], [data-testid*="reply-preview"], blockquote';

function v2tMaskNumbers(text) {
  return String(text).replace(/\+\d[\d\s().-]{6,}\d/g, '[号码]').replace(/\d{11,}/g, '[号码]');
}

// 'm'＝我方发出，'c'＝客户发来，''＝看不出来（不放进上文）
function v2tRowRole(row) {
  const id = row?.dataset?.id || '';
  if (id.startsWith('true_')) return 'm';
  if (id.startsWith('false_')) return 'c';
  const out = row.matches?.('.message-out') || Boolean(row.querySelector?.('.message-out,[data-icon="tail-out"]'));
  const inn = row.matches?.('.message-in') || Boolean(row.querySelector?.('.message-in,[data-icon="tail-in"]'));
  return out === inn ? '' : out ? 'm' : 'c';
}

// 文字消息取正文（不含引用）；语音取本机已转好的文字
function v2tRowText(row) {
  const node = [...(row.querySelectorAll?.(V2T_BODY) || [])].find(n => !n.closest?.(V2T_QUOTE));
  const text = node?.innerText?.trim();
  if (text) return text;
  const voice = typeof globalThis.v2tVoiceText === 'function' ? globalThis.v2tVoiceText(row.dataset?.id) : '';
  return voice ? '（语音）' + voice : '';
}

// row 之前最多 8 条，按时间从早到晚；每条最多 400 字，合计最多 2400 字
function v2tContext(row, rows = [...document.querySelectorAll('#main [data-id]')]) {
  const at = rows.indexOf(row);
  if (at < 0) return [];
  const out = [];
  let total = 0;
  for (let k = at - 1; k >= 0 && out.length < V2T_CONTEXT.max; k--) {
    const r = rows[k];
    if (r === row || r.contains?.(row) || row.contains?.(r)) continue;
    const who = v2tRowRole(r);
    if (!who) continue;
    let text = v2tRowText(r);
    if (!text) continue;
    text = v2tMaskNumbers(text).replace(/\s+/g, ' ').trim().slice(0, V2T_CONTEXT.each);
    if (!text) continue;
    if (total + text.length > V2T_CONTEXT.total) break;
    total += text.length;
    out.unshift({ who, text });
  }
  return out;
}

// 当前单聊的国家名（只用号码前 4 位换算，号码不出本机）。给语音翻译用；拿不到就空着。
function v2tChatCountry() {
  return new Promise(resolve => {
    const token = crypto.randomUUID();
    const done = value => {
      clearTimeout(timer);
      window.removeEventListener('message', listen);
      resolve(value);
    };
    const listen = e => {
      if (e.source !== window || e.origin !== location.origin || e.data?.src !== 'v2t-inject' ||
          e.data.type !== 'chat-region' || e.data.token !== token) return;
      const prefix = e.data.prefix;
      done(!e.data.group && typeof prefix === 'string' && /^\d{1,4}$/.test(prefix) &&
        typeof v2tCountryOf === 'function' ? v2tCountryOf(prefix) || '' : '');
    };
    const timer = setTimeout(() => done(''), 2000);
    window.addEventListener('message', listen);
    window.postMessage({ src: 'v2t-content', type: 'chat-region', id: 'active', token }, location.origin);
  });
}
