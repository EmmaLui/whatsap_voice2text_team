// 语音请求只返回对应的音频。文字请求只判断方向和类型，不返回正文或联系人。
(() => {
  const origin = location.origin;
  function req(name) {
    try { return window.require(name); } catch { return null; }
  }

  // 新版 conv-msg 的 data-id 只有 id.id，旧版使用完整的序列化键。
  function matches(m, id) {
    const key = m?.id;
    if (!key) return false;
    if (key.id === id || key === id) return true;
    return [key._serialized, key.$1, String(key)].some(k =>
      typeof k === 'string' && (k === id ||
        (!id.includes('_') && /^(true|false)_/.test(k) && k.split('_')[2] === id))
    );
  }

  async function lookup(id) {
    const collections = req('WAWebCollections');
    const msgs = collections?.Msg;
    if (!msgs) return { reason: 'modules' };
    let msg;
    if (/^(true|false)_/.test(id)) {
      try { msg = msgs.get(id); } catch {}
      if (matches(msg, id)) return { msg };
    }
    // 优先匹配当前会话。不同会话中出现相同短 ID 时不能凭顺序猜测。
    const active = collections.Chat?.getActive?.();
    for (const store of [active?.msgs, msgs]) {
      if (!store?.getModelsArray) continue;
      const candidates = store.getModelsArray().filter(m => matches(m, id));
      if (candidates.length === 1) return { msg: candidates[0] };
      if (candidates.length > 1) return { reason: 'ambiguous' };
    }
    if (/^false_/.test(id)) {
      try { msg = (await msgs.getMessagesById([id]))?.messages?.[0]; } catch {}
      if (matches(msg, id)) return { msg };
    }
    return { reason: 'message' };
  }

  // 单聊对方号码的前 4 位：只用来按区号推算国家和当地时间，不返回完整号码。
  function prefixOf(chat) {
    const serial = x => x?._serialized || (x?.user && x?.server ? x.user + '@' + x.server : typeof x === 'string' ? x : '');
    const pn = [chat?.id, chat?.contact?.id, chat?.contact?.phoneNumber, chat?.phoneNumber]
      .map(serial).find(s => /^\d{6,}@(c\.us|s\.whatsapp\.net)$/.test(s));
    return pn ? pn.slice(0, 4) : '';
  }

  async function bytes(value) {
    const v = await value;
    if (!v) return null;
    if (v instanceof ArrayBuffer) return v;
    if (ArrayBuffer.isView(v)) return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
    if (v instanceof Blob) return v.arrayBuffer();
    if (typeof v.forceToBlob === 'function') {
      const blob = await v.forceToBlob();
      if (blob instanceof Blob) return blob.arrayBuffer();
    }
    return null;
  }

  async function cachedAudio(msg) {
    const cache = req('WAWebMediaInMemoryBlobCache');
    const store = cache?.InMemoryMediaBlobCache || cache?.default;
    const hashes = new Set([msg.mediaObject?.filehash, msg.mediaData?.filehash, msg.filehash]);
    const getters = [
      () => msg.mediaObject?.mediaBlob,
      () => msg.mediaData?.mediaBlob,
      ...[...hashes].filter(Boolean).map(hash => () => store?.get(hash)),
    ];
    for (const get of getters) {
      try {
        const buf = await bytes(get());
        if (buf?.byteLength) return buf;
      } catch {}
    }
    return null;
  }

  async function download(msg) {
    // RESOLVED 只表示之前下载过，内存缓存可能已经被清掉。
    const hit = await cachedAudio(msg);
    if (hit) return hit;
    if (typeof msg.downloadMedia === 'function') {
      try {
        await msg.downloadMedia({ downloadEvenIfExpensive: true, rmrReason: 1, isUserInitiated: true });
      } catch {}
      const buf = await cachedAudio(msg);
      if (buf) return buf;
    }
    const library = req('WAWebDownloadManager');
    const manager = library?.downloadManager || library?.default;
    if (!manager?.downloadAndMaybeDecrypt || !msg.directPath) return null;
    const { directPath, encFilehash, filehash, mediaKey, mediaKeyTimestamp, type } = msg;
    return bytes(await manager.downloadAndMaybeDecrypt({
      directPath, encFilehash, filehash, mediaKey, mediaKeyTimestamp, type,
      signal: AbortSignal.timeout(18000),
    }));
  }

  // 给 crm-page.js（客户语音补转）用：聊天不在屏幕上也能取音频。只取客户发来的，不播放、不改已读和已播放。
  window[Symbol.for('yuanqi.v2t.audio')] = async msg => {
    const key = msg?.id, fromMe = key?.fromMe ?? msg?.fromMe;
    if (fromMe !== false || !['ptt', 'audio'].includes(msg.type)) return { reason: 'direction' };
    if (msg.isViewOnce || msg.isViewOnceV2) return { reason: 'once' };
    try {
      const buf = await download(msg);
      if (buf?.byteLength) return { buf };
    } catch (err) {
      const said = [err?.name, err?.message, err?.status].join(' ');
      return { reason: /\b(404|410)\b|not.?found|expired|missing/i.test(said) ? 'expired' : 'download' };
    }
    return { reason: /MISSING/i.test(String(msg.mediaData?.mediaStage || '')) ? 'expired' : 'media' };
  };

  window.addEventListener('message', async e => {
    if (e.source !== window || e.origin !== origin || e.data?.src !== 'v2t-content' ||
        !['fetch', 'direction', 'chat-region', 'msg-times'].includes(e.data.type)) return;
    const { id, token } = e.data;
    if (typeof id !== 'string' || !id || !token) return;
    const reply = (type, info = {}) => window.postMessage(
      { src: 'v2t-inject', type, id, token, ...info }, origin, info.buf ? [info.buf] : []
    );
    try {
      // 当前单聊号码的前 4 位，只用来按国家区号推算客户当地时间，不返回完整号码。
      if (e.data.type === 'chat-region') {
        const chat = req('WAWebCollections')?.Chat?.getActive?.();
        return reply('chat-region', { prefix: prefixOf(chat), group: !!chat?.isGroup });
      }
      // 消息的发送时间（秒），客户来信和你发出的都返回。只返回时间，不返回正文。
      if (e.data.type === 'msg-times') {
        const ids = Array.isArray(e.data.ids) ? e.data.ids.filter(x => typeof x === 'string' && x).slice(0, 80) : [];
        const times = {};
        for (const one of ids) {
          try {
            const { msg } = await lookup(one);
            const fromMe = msg?.id?.fromMe ?? msg?.fromMe;
            if (msg && typeof fromMe === 'boolean' && Number.isFinite(msg.t)) times[one] = msg.t > 1e12 ? Math.round(msg.t / 1000) : msg.t;
          } catch {}
        }
        return reply('msg-times', { times });
      }
      const { msg, reason } = await lookup(id);
      if (!msg) return reply('manual', { reason });
      const key = msg.id;
      const fromMe = key.fromMe ?? msg.fromMe;
      const full = key._serialized || key.$1 || String(key);
      if (e.data.type === 'direction') {
        const server = key.remote?.server || full.match(/@([^_]+)_/)?.[1];
        // 页面看得出方向（out 为 true＝自己发的，false＝对方发的）时，必须和消息记录一致才翻译。
        // 连发几条时只有第一条带小尾巴，页面常常看不出方向（out 为 null），这时以消息记录为准。
        const mine = fromMe === true || /^true_/.test(full);
        const theirs = fromMe === false || /^false_/.test(full);
        const seen = e.data.out;
        const eligible = mine !== theirs && (typeof seen !== 'boolean' || seen === mine) &&
          !msg.isViewOnce && !msg.isViewOnceV2 &&
          ['c.us', 's.whatsapp.net', 'lid'].includes(server) &&
          ['chat', 'image', 'video', 'document'].includes(msg.type);
        // 顺带给出这条消息所在单聊的号码前 4 位，插件据此换算国家名，帮 AI 判断语言
        let chat = null;
        if (eligible) {
          try { chat = req('WAWebCollections')?.Chat?.get?.(key.remote) || null; } catch {}
        }
        const prefix = eligible ? prefixOf(chat || { id: key.remote }) : '';
        return reply('direction', { eligible, out: mine && !theirs, prefix });
      }
      if (fromMe === true || /^true_/.test(full) || !['ptt', 'audio'].includes(msg.type) ||
          msg.isViewOnce || msg.isViewOnceV2) return reply('skip');
      if (fromMe !== false && !/^false_/.test(full)) return reply('manual', { reason: 'direction' });
      const buf = await download(msg);
      if (buf?.byteLength) return reply('audio', { buf });
      reply('manual', { reason: 'media' });
    } catch {
      reply('manual', { reason: 'download' });
    }
  });
})();
