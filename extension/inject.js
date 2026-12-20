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
        const serial = x => x?._serialized || (x?.user && x?.server ? x.user + '@' + x.server : typeof x === 'string' ? x : '');
        const pn = [chat?.id, chat?.contact?.id, chat?.contact?.phoneNumber, chat?.phoneNumber]
          .map(serial).find(s => /^\d{6,}@(c\.us|s\.whatsapp\.net)$/.test(s));
        return reply('chat-region', { prefix: pn ? pn.slice(0, 4) : '', group: !!chat?.isGroup });
      }
      // 客户来信的发送时间（秒）。只返回对方发来的消息，不返回正文。
      if (e.data.type === 'msg-times') {
        const ids = Array.isArray(e.data.ids) ? e.data.ids.filter(x => typeof x === 'string' && x).slice(0, 80) : [];
        const times = {};
        for (const one of ids) {
          try {
            const { msg } = await lookup(one);
            const fromMe = msg?.id?.fromMe ?? msg?.fromMe;
            if (msg && fromMe === false && Number.isFinite(msg.t)) times[one] = msg.t > 1e12 ? Math.round(msg.t / 1000) : msg.t;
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
        // 谁发的以消息记录为准（新版页面上已经看不出）。两种标记对不上就不翻。
        const mine = fromMe === true || /^true_/.test(full);
        const theirs = fromMe === false || /^false_/.test(full);
        // 你自己发的：单聊和群聊都翻；客户来信：只翻单聊
        const places = mine ? ['c.us', 's.whatsapp.net', 'lid', 'g.us'] : ['c.us', 's.whatsapp.net', 'lid'];
        const eligible = mine !== theirs && places.includes(server) &&
          !msg.isViewOnce && !msg.isViewOnceV2 &&
          ['chat', 'image', 'video', 'document'].includes(msg.type);
        return reply('direction', { eligible, mine });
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
