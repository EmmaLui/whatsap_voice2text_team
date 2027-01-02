// 图库：图片存放在本机服务的「图库」文件夹。只接受 WhatsApp 页面里本扩展内容脚本的请求，
// 发送时先锁定点击那一刻打开的聊天，之后切换聊天也不会发错人。
(() => {
  const SERVER = 'http://127.0.0.1:18765';
  const offline = '连不上本机服务，请稍等几秒再试。';

  function toBase64(buffer) {
    const data = new Uint8Array(buffer);
    if (data.toBase64) return data.toBase64();
    let raw = '';
    for (let i = 0; i < data.length; i += 16384) raw += String.fromCharCode(...data.subarray(i, i + 16384));
    return btoa(raw);
  }
  function fromBase64(text) {
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(text);
    const raw = atob(text);
    const data = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i);
    return data;
  }
  async function call(path, init = {}) {
    let response;
    try {
      response = await fetch(SERVER + path, { ...init, headers: { 'X-V2T': '1', ...(init.headers || {}) } });
    } catch {
      throw Error(offline);
    }
    if (!response.ok) {
      let error = '图库出错，请重试。';
      try { error = (await response.json()).error || error; } catch {}
      throw Error(error);
    }
    return response;
  }
  const query = values => new URLSearchParams(values).toString();
  const text = value => typeof value === 'string' && value.length <= 300 ? value : '';

  async function image(album, file, thumb) {
    const response = await call('/albums/image?' + query({ album, file, ...(thumb ? { thumb: 1 } : {}) }));
    const mime = response.headers.get('Content-Type') || 'image/jpeg';
    return { mime, b64: toBase64(await response.arrayBuffer()) };
  }
  async function page(sender, data) {
    const target = { tabId: sender.tab.id, ...(sender.documentId ? { documentIds: [sender.documentId] } : { frameIds: [0] }) };
    const [reply] = await chrome.scripting.executeScript({ target, world: 'MAIN', func: albumPage, args: [data] });
    return reply?.result || { state: 'error', detail: 'WhatsApp 页面没有响应，请刷新后重试。' };
  }

  async function handle(msg, sender) {
    switch (msg.type) {
      case 'albumList':
        return (await call('/albums')).json();
      case 'albumThumb':
        return { ok: true, ...(await image(text(msg.album), text(msg.file), true)) };
      case 'albumOp': {
        const body = JSON.stringify({ op: text(msg.op), album: text(msg.album), name: text(msg.name), file: text(msg.file) });
        return (await call('/albums/op', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })).json();
      }
      case 'albumUpload': {
        if (typeof msg.b64 !== 'string' || msg.b64.length > 28e6) throw Error('单张图片不能超过 20 MB。');
        return (await call('/albums/upload?' + query({ album: text(msg.album), name: text(msg.name) }), {
          method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: fromBase64(msg.b64)
        })).json();
      }
      case 'albumTarget':
        return page(sender, { op: 'target' });
      case 'albumSendOne': {
        const chat = text(msg.chat);
        if (!/^[\w.-]+@(c\.us|lid|g\.us)$/.test(chat)) throw Error('请先打开要发送的客户聊天。');
        const file = text(msg.file);
        const { mime, b64 } = await image(text(msg.album), file, false);
        const name = file.replace(/\.(heic|heif)$/i, '.jpg');
        return page(sender, { op: 'send', chat, mime, b64, name });
      }
    }
    throw Error('无效的图库请求。');
  }

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (sender.id !== chrome.runtime.id || sender.origin !== 'https://web.whatsapp.com' || sender.frameId !== 0 ||
        typeof msg?.type !== 'string' || !msg.type.startsWith('album')) return;
    handle(msg, sender).then(reply, error => reply({ ok: false, state: 'error', error: error.message || '图库出错，请重试。' }));
    return true;
  });
})();

// 在 WhatsApp 网页里运行：target 返回当前打开的聊天；send 用网页版自己的图片接口发一张图并确认送出。
async function albumPage(req) {
  const mod = name => { try { return window.require(name); } catch { return null; } };
  const { Chat } = mod('WAWebCollections') || {};
  const serial = id => (id?._serialized || (id?.user && id?.server ? id.user + '@' + id.server : String(id || '')))
    .replace(/@s\.whatsapp\.net$/, '@c.us');
  const allowed = id => /^[\w.-]+@(c\.us|lid|g\.us)$/.test(id);
  const limit = (promise, ms) => {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('timeout')), ms); })])
      .finally(() => clearTimeout(timer));
  };
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  if (!Chat?.getModelsArray) return { state: 'error', detail: 'WhatsApp 还没加载好，请稍后再试。' };

  if (req.op === 'target') {
    const chat = Chat.getActive?.();
    const id = serial(chat?.id);
    if (!chat || !allowed(id)) return { state: 'error', detail: '请先打开要发送的客户聊天。' };
    const title = chat.formattedTitle || chat.name || chat.contact?.name || chat.contact?.pushname || '';
    return { state: 'ready', chat: id, title: String(title).slice(0, 80) };
  }
  if (req.op !== 'send') return { state: 'error', detail: '无效的图库请求。' };

  const chat = Chat.getModelsArray().find(c => serial(c.id) === req.chat);
  if (!chat) return { state: 'error', detail: '找不到这个聊天，没有发送。' };
  const opaque = mod('WAWebMediaOpaqueData');
  const factory = opaque?.default || opaque?.OpaqueData || opaque;
  const prep = mod('WAWebPrepRawMedia')?.prepRawMedia || mod('WAWebMediaPrep')?.prepRawMedia;
  if (!factory?.createFromData || !prep) return { state: 'error', detail: '网页版的图片接口还没就绪，请刷新 WhatsApp 后重试。' };

  let prepared, filehash;
  try {
    const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(req.b64) : Uint8Array.from(atob(req.b64), c => c.charCodeAt(0));
    const file = new File([bytes], req.name || 'image.jpg', { type: req.mime || 'image/jpeg' });
    const data = await factory.createFromData(file, file.type);
    prepared = prep(data, { maxDimension: 2560 });
    const ready = await limit(prepared.waitForPrep(), 20000);
    const media = prepared._mediaData || prepared.mediaData || ready;
    filehash = media?.filehash;
    if (media?.type !== 'image' || !filehash || typeof prepared.sendToChat !== 'function') throw Error('prep');
  } catch {
    return { state: 'error', detail: 'WhatsApp 无法处理这张图片，没有发送。' };
  }
  const mine = m => m.id?.fromMe ?? m.fromMe;
  try {
    // 只调用一次发送；结果不确定时停下，不自动重发，避免客户收到重复图片。
    const options = { addEvenWhilePreparing: false, ...(req.caption ? { caption: req.caption } : {}) };
    const send = prepared.sendToChat.length === 1 ? prepared.sendToChat({ chat, options }) : prepared.sendToChat(chat, options);
    const result = await limit(send, 30000);
    let confirmed = result?.messageSendResult === 'OK';
    for (let n = 0; !confirmed && n < 24; n++) {
      const match = chat.msgs?.getModelsArray?.().find(m => mine(m) === true && m.type === 'image' &&
        (m.filehash || m.mediaData?.filehash) === filehash);
      if (match?.ack > 0) { confirmed = true; break; }
      if (match?.ack < 0 || result?.messageSendResult) break;
      await delay(250);
    }
    return confirmed ? { state: 'sent' } : { state: 'unconfirmed', detail: '这张图片的发送结果不确定，已停止，请看一下聊天。' };
  } catch {
    return { state: 'unconfirmed', detail: '这张图片的发送结果不确定，已停止，请看一下聊天。' };
  }
}
