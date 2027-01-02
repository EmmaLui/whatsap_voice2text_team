// 客户看板：扩展后台把它注入 WhatsApp 网页版的顶层页面。
// 只读聊天列表和消息，不发送、不标已读、不改列表。只有看板上点「打开聊天」才会打开聊天。
// 读历史（history）只是让网页版从本机记录里多载入一些更早的消息，和你往上翻聊天记录一样，不会打开聊天。
// 1.28.0：读「地推」标签（labels）只看名字和贴了哪些单聊，不加、不删、不改任何标签；历史补学（olds、deep）和地推背调（tail）也只是读。
async function crmPage(req) {
  try {
    const mod = name => { try { return window.require(name); } catch { return null; } };
    const store = mod('WAWebCollections');
    const {Chat, Msg} = store || {};
    if (!Chat?.getModelsArray || (!document.querySelector('#pane-side, #side') && !Chat.getModelsArray().length)) {
      return {state:'starting', detail:'正在等待 WhatsApp 登录并加载聊天列表。'};
    }
    const DAY = 86400000;
    const serial = id => (id?._serialized || (id?.user && id?.server ?
      id.user + '@' + id.server : String(id || ''))).replace(/@s\.whatsapp\.net$/, '@c.us');
    // 和本机服务的格式一致：WhatsApp 官方账号 0@c.us 这类短编号不算客户
    const direct = id => /^\d{5,24}@(c\.us|lid)$/.test(id);
    const stamp = x => !x?.t ? 0 : x.t > 1e12 ? x.t : x.t * 1000;
    const mine = m => m?.id?.fromMe ?? m?.fromMe;
    const msgId = m => m?.id?.id || m?.id?._serialized;
    // 不算聊天往来的系统消息。还在解密的（ciphertext）算往来，但读不到文字。
    const SYSTEM = new Set(['e2e_notification','notification_template','notification','gp2','biz_notification',
      'biz_privacy_mode','business_privacy_mode_toggle','ctwa_notification','protocol','revoked','reaction',
      'call_log','unknown','debug','pinned_message','poll_update','keep_in_chat','encrypted_reaction']);
    const activity = m => !!m && !SYSTEM.has(m.type) && m.isNotification !== true &&
      m.isBizNotification !== true && !m.isStatus && !m.broadcast && typeof mine(m) === 'boolean';
    // 我方消息只算发送成功的（ack ≥ 1）；发送中、发送失败的不算。自动接待的海报也不算我方人工消息。
    const sentOk = m => mine(m) !== true || !(typeof m.ack === 'number' && m.ack < 1);
    const marks = Array.isArray(req.marks) ? req.marks.filter(x => typeof x === 'string' && x) : [];
    // 看问候模板，不能只凭图片说明里有公司名就把人工报价当成自动接待。
    // 自动问话（1.27.0）按整条文字认；你点「默认发送」发出的海报是你决定发的，算人工回复。
    const asks = new Set(Array.isArray(req.asks) ? req.asks : []), byHand = new Set(Array.isArray(req.byHand) ? req.byHand : []);
    const asked = m => mine(m) === true && m.type === 'chat' && asks.has(String(m.body || '').trim());
    const greet = m => asked(m) || mine(m) === true && m.type === 'image' && !byHand.has(m.id?.id) && typeof m.caption === 'string' &&
      (/^(?:Welcome to|Karibu|Bonjour, merci de contacter) Yuanqi Trucks\b/i.test(m.caption.trim()) ||
       marks.some(x => m.caption.trim().startsWith(x)));
    function autoOf(list) {
      const auto = new Set();
      let poster, welcome, incoming;
      for (const m of list) {
        if (mine(m) === false) { incoming = m; continue; }
        if (!sentOk(m)) continue;
        if (greet(m)) {
          poster ||= m;
          auto.add(m);
          // 同批无字海报不算人工消息，也不单独用作已接待的证据。
          for (const x of list) if (!asked(m) && mine(x) === true && x.type === 'image' && !x.caption && !byHand.has(x.id?.id) &&
              Math.abs(stamp(x) - stamp(m)) < 180000) auto.add(x);
        } else {
          const ad = incoming?.ctwaContext || incoming?.externalAdReply || incoming?.referral;
          const adWelcome = m.type === 'chat' && ad?.automatedGreetingMessageShown === true &&
            stamp(m) - stamp(incoming) <= 90000 && typeof m.body === 'string' && m.body.trim() &&
            m.body.trim() === String(ad.greetingMessageBody || '').trim();
          if (/^automated_gree/i.test(m.type || '') || adWelcome) {
            auto.add(m);
            if (incoming) welcome ||= m;
          }
        }
      }
      // 广告欢迎语之后还可能再发两张海报，以带问话的海报为准。时间只精确到秒，同秒按聊天顺序。
      const g = poster || welcome;
      const evidence = {inboundAt:stamp(incoming)};
      if (g && stamp(g)) {
        evidence.greetingAt = stamp(g);
        if (stamp(incoming) === stamp(g) && list.indexOf(incoming) > list.indexOf(g)) {
          evidence.sameSecondReply = stamp(g);
        }
      }
      return {auto, evidence};
    }
    const readable = m => activity(m) && m.type !== 'ciphertext' && sentOk(m);
    const aliases = chat => [...new Set([chat.id, chat.contact?.id, chat.contact?.phoneNumber,
      chat.contact?.lid, chat.phoneNumber].map(serial).filter(direct))];
    const find = id => Chat.get?.(id) || Chat.getModelsArray().find(c => aliases(c).includes(id)) || null;
    // 这位客户在列表里的样子：名字、号码、存没存通讯录、是不是归档了
    const who = chat => {
      const contact = chat.contact || {};
      const name = [contact.name, chat.formattedTitle, contact.pushname, contact.verifiedName, chat.name]
        .find(s => typeof s === 'string' && s.trim()) || '';
      return {phone:(aliases(chat).find(s => s.endsWith('@c.us')) || '').split('@')[0], name:name.trim().slice(0, 80),
        saved:contact.isMyContact === true, archived:chat.archive === true};
    };
    const single = (chat, me) => direct(serial(chat.id)) && serial(chat.id) !== me && !chat.isGroup && !chat.isBroadcast && !chat.isNewsletter;
    function limit(promise, ms) {
      let timer;
      return Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('timeout')), ms);
      })]).finally(() => clearTimeout(timer));
    }
    function selfId() {
      const prefs = mod('WAWebUserPrefsMeUser');
      try {
        return serial(prefs?.getMaybeMePnUser?.() || prefs?.getMaybeMeUser?.() ||
          prefs?.getMaybeMeLidUser?.() || mod('WAWebConnModel')?.Conn?.wid ||
          store.Contact?.getModelsArray?.().find(c => c.isMe === true)?.id);
      } catch { return ''; }
    }
    // 没显示到的聊天，消息可能还没读进内存：从本机记录取「最后收到的那条」
    async function fetchLast(chat) {
      const key = chat.lastReceivedKey;
      if (!key) return null;
      const have = Msg?.get?.(key);
      if (have || typeof Msg?.getMessagesById !== 'function') return have || null;
      const ids = [String(key._serialized || key)];
      try {
        const alt = mod('WAWebLidMigrationUtils')?.getAlternateMsgKey?.(key);
        if (alt) ids.push(String(alt._serialized || alt));
      } catch {}
      try {
        const got = await limit(Msg.getMessagesById(ids.filter(x => /^(true|false)_/.test(x))), 4000);
        return Msg.get?.(key) || got?.messages?.find(m => m && msgId(m) === key.id) || null;
      } catch { return null; }
    }

    // 聊天侧栏：现在打开的是哪个聊天。只认唯一的单聊；群聊、广播、自己、对应多个聊天的号码都不给资料。
    if (req.op === 'active') {
      const me = selfId();
      const chat = Chat.getActive?.();
      if (!chat) return {state:'none', me};
      const id = serial(chat.id);
      if (!direct(id) || id === me || chat.isGroup || chat.isBroadcast || chat.isNewsletter) return {state:'other', me};
      const al = aliases(chat);
      const twins = Chat.getModelsArray().filter(c => c !== chat && aliases(c).some(a => al.includes(a)));
      // live：页面上看到的最后一条消息。同步还没轮到时，也知道刚才那句建议已经过时
      const live = (chat.msgs?.getModelsArray?.() || []).filter(activity).reduce((max, m) => Math.max(max, stamp(m)), 0);
      return {state:twins.length ? 'ambiguous' : 'ok', chat:id, me, live};
    }
    // 看板里复制地推建议之前问一句（1.28.0）：这位客户最后一条消息是什么时候。只回时间，不带内容，也不打开聊天。
    if (req.op === 'last') {
      const me = selfId(), chat = find(req.chat);
      if (!chat || !single(chat, me)) return {state:'missing', me};
      return {state:'ok', me, live:(chat.msgs?.getModelsArray?.() || []).filter(activity).reduce((max, m) => Math.max(max, stamp(m)), 0)};
    }

    // 地推标签（1.28.0）：只读。带回名字里有「地推」的标签，和贴了这些标签的单聊（归档的、很久没联系的也算）。
    // 标签读不到时写 unreadable，不当成「没有地推客户」；个人号没有标签写 personal。
    if (req.op === 'labels') {
      const me = selfId();
      const conn = mod('WAWebConnModel')?.Conn;
      const business = conn?.isSMB ?? ['smba', 'smbi'].includes(conn?.platform);
      const all = store.Label?.getModelsArray?.();
      if (!Array.isArray(all) || !all.length) return {state:'ok', me, kind:business || !conn ? 'unreadable' : 'personal', labels:[], items:[]};
      const labels = all.filter(l => l?.id != null && typeof l.name === 'string' && l.name.includes('地推')).slice(0, 50)
        .map(l => ({id:String(l.id), name:l.name.trim().slice(0, 60), model:l}));
      if (!labels.length) return {state:'ok', me, kind:business ? 'ok' : 'personal', labels:[], items:[]};
      // 聊天自己记着贴了哪些标签；标签那边也有一份名单。哪边有都算
      const listed = new Map();
      for (const l of labels) {
        for (const x of l.model.labelItemCollection?.getModelsArray?.() || []) {
          const id = serial(x?.parentId);
          if (direct(id)) listed.set(id, (listed.get(id) || new Set()).add(l.id));
        }
      }
      const items = [];
      for (const chat of Chat.getModelsArray()) {
        try {
          if (items.length >= 5000 || !single(chat, me)) continue;
          const own = new Set((Array.isArray(chat.labels) ? chat.labels : []).map(x => String(x?.id ?? x)));
          const on = labels.map(l => l.id).filter(id => own.has(id) || aliases(chat).some(a => listed.get(a)?.has(id)));
          if (on.length) items.push({chat:serial(chat.id), ...who(chat), last:stamp(chat), labels:on});
        } catch { continue; }
      }
      return {state:'ok', me, kind:'ok', labels:labels.map(({id, name}) => ({id, name})), items};
    }

    // 历史补学第一步：90 天以上没动静的单聊，只列名字、号码和最后时间，由你在看板上说哪些是客户。不读消息。
    if (req.op === 'olds') {
      const me = selfId(), before = Date.now() - 90 * DAY, chats = [];
      for (const chat of Chat.getModelsArray()) {
        try {
          const last = stamp(chat);
          if (chats.length < 3000 && last > 0 && last < before && single(chat, me)) chats.push({chat:serial(chat.id), ...who(chat), last});
        } catch { continue; }
      }
      return {state:'ok', me, chats};
    }

    if (req.op === 'list') {
      const memo = window[Symbol.for('yuanqi.crm.1')] ||= new Map();
      const now = Date.now(), since = now - (req.days || 90) * DAY, deadline = now + 15000;
      const me = selfId();
      const rows = [], slow = [], older = [];
      const loadEarlier = mod('WAWebChatLoadMessages')?.loadEarlierMsgs;
      const checked = window[Symbol.for('yuanqi.crm.greeting.1')] ||= new Set();
      let checks = 8;
      for (const chat of Chat.getModelsArray()) {
        // 个别聊天读不了就跳过，不影响其他客户
        try {
          const id = serial(chat.id);
          if (!direct(id) || id === me || chat.isGroup || chat.isBroadcast || chat.isNewsletter) continue;
          const last = stamp(chat);
          // 90 天以上的单聊：只报编号和最后时间，用来核实老客户最近确实没有新消息（不读名字、消息）
          if (!(last >= since)) { if (last > 0 && older.length < 3000) older.push([id, last]); continue; }
          const row = {id, ...who(chat), unread:Math.max(0, Number(chat.unreadCount) || 0),
            last, lastIn:0, lastOut:0, src:'', outManual:0, replyAt:0};
          const messages = () => (chat.msgs?.getModelsArray?.() || []).filter(activity).sort((a, b) => stamp(a) - stamp(b));
          let loaded = messages();
          // 旧聊天可能只载入了最后一两条。每次同步限量往前读一批，不打开聊天、不改已读。
          const state = chat.msgs?.msgLoadState;
          if (marks.length && loadEarlier && state && !state.noEarlierMsgs && !state.isLoadingEarlierMsgs &&
              checks && !checked.has(id) && loaded.length < 16 && !loaded.some(greet) && Date.now() < now + 4000) {
            checks--;
            checked.add(id);
            try {
              await limit(loadEarlier({chat}), 4000);
              loaded = messages();
            } catch { /* 不用残缺记录猜测是否接待过 */ }
          }
          const {auto, evidence} = autoOf(loaded);
          Object.assign(row, evidence);
          let prev = '';
          for (const m of loaded) {
            if (mine(m) === false) row.lastIn = Math.max(row.lastIn, stamp(m));
            else row.lastOut = Math.max(row.lastOut, stamp(m));
            if (!row.src && (m.ctwaContext || m.externalAdReply || m.referral)) row.src = 'fb';
            if (auto.has(m)) continue;
            // 我方人工发出、发送成功的最后一条；紧跟在客户来信后面的，算「人工回复了客户」
            if (mine(m) === true && sentOk(m) && m.type !== 'ciphertext') {
              row.outManual = Math.max(row.outManual, stamp(m));
              if (prev === 'customer') row.replyAt = Math.max(row.replyAt, stamp(m));
            }
            prev = mine(m) === true ? 'sales' : 'customer';
          }
          const got = chat.lastReceivedKey && Msg?.get?.(chat.lastReceivedKey);
          if (activity(got) && mine(got) === false) {
            row.inboundAt = Math.max(row.inboundAt, stamp(got));
            row.lastIn = Math.max(row.lastIn, stamp(got));
          }
          const old = memo.get(id);
          if (old?.last === last) {
            row.lastIn = Math.max(row.lastIn, old.lastIn);
            row.lastOut = Math.max(row.lastOut, old.lastOut);
            row.outManual = Math.max(row.outManual, old.outManual || 0);
            row.replyAt = Math.max(row.replyAt, old.replyAt || 0);
            row.src ||= old.src;
          } else if (Math.max(row.lastIn, row.lastOut) < last - 60000 && chat.lastReceivedKey) {
            slow.push([chat, row]);
          }
          rows.push(row);
        } catch { continue; }
      }
      // 最新一条不在内存里的：读最后收到的那条，比最新活动早就说明最新那条是我方发的
      let next = 0;
      await Promise.all(Array.from({length:Math.min(4, slow.length)}, async () => {
        while (next < slow.length && Date.now() < deadline) {
          const [chat, row] = slow[next++];
          const got = await fetchLast(chat).catch(() => null);
          if (!activity(got) || mine(got) !== false) continue;
          row.inboundAt = Math.max(row.inboundAt, stamp(got));
          row.lastIn = Math.max(row.lastIn, stamp(got));
          if (stamp(got) < row.last - 60000) row.lastOut = Math.max(row.lastOut, row.last);
        }
      }));
      for (const row of rows) {
        // 待办沿用未读估算，分级只用实际见到的 inboundAt。
        if (row.unread > 0) row.lastIn = Math.max(row.lastIn, row.last);
        if (Math.max(row.lastIn, row.lastOut) >= row.last - 60000) {
          memo.set(row.id, {last:row.last, lastIn:row.lastIn, lastOut:row.lastOut, src:row.src,
            outManual:row.outManual, replyAt:row.replyAt});
        }
      }
      // 最后是客户说话的：带回你最后一次发言之后客户说的每一句，由插件后台判断是不是只有客套话（词表先看，拿不准的再问 AI）。
      // 看不全（找不到你上一条、还没解密）就不带，照旧算等你回复。
      const words = m => typeof (m.type === 'chat' ? m.body : m.caption) === 'string' ? (m.type === 'chat' ? m.body : m.caption) : '';
      function tailOf(chat, row) {
        const all = (chat.msgs?.getModelsArray?.() || [])
          .filter(m => activity(m) || (m?.type === 'call_log' && mine(m) === false)).sort((a, b) => stamp(a) - stamp(b));
        const texts = [];
        let i = all.length - 1;
        for (; i >= 0; i--) {
          const m = all[i];
          if (mine(m) === true) { if (sentOk(m)) break; continue; }
          if (m.type === 'ciphertext') return null;
          // 图片、来电都要你看；语音带编号，后台换成已转写的文字
          const voice = ['ptt', 'audio'].includes(m.type);
          if ((m.type !== 'chat' && !voice) || texts.length >= 6 || words(m).length > 300) return {no:true};
          if (!texts.length && Math.abs(stamp(m) - row.lastIn) > 2000) return null;
          texts.unshift(voice ? {text:'', voice:[msgId(m), m.id?._serialized].filter(Boolean)} : {text:words(m)});
        }
        if (!texts.length) return null;
        if (i < 0) return {more:true, last:texts.at(-1).text};
        const ours = [];
        for (; i >= 0 && ours.length < 4 && mine(all[i]) === true; i--) ours.unshift(words(all[i]).slice(-600));
        return {texts, ours};
      }
      const tried = window[Symbol.for('yuanqi.crm.tail.1')] ||= new Map();
      let budget = 12;
      for (const row of rows.filter(r => r.lastIn > r.lastOut).sort((a, b) => b.lastIn - a.lastIn)) {
        try {
          const chat = find(row.id);
          if (!chat) continue;
          let tail = tailOf(chat, row);
          // 你上一条不在内存里：从本机记录往前载一两批。每位客户每条新消息只试一次，每次同步最多 12 位
          const short = !tail || (tail.more && !/[?？؟\d]/.test(tail.last));
          if (short && loadEarlier && budget > 0 && tried.get(row.id) !== row.lastIn && Date.now() < deadline) {
            budget--;
            tried.set(row.id, row.lastIn);
            for (let n = 0; n < 2 && (!tail || tail.more) && !chat.msgs?.msgLoadState?.noEarlierMsgs &&
              !chat.msgs?.msgLoadState?.isLoadingEarlierMsgs; n++) {
              await limit(loadEarlier({chat}), 4000);
              tail = tailOf(chat, row);
            }
          }
          if (tail && !tail.more) row.tail = tail;
        } catch {}
      }
      return {state:'ok', rows, older, partial:next < slow.length, me};
    }

    // 历史客户补核对「有没有发过自动接待、客户之后回没回」：往前翻到接待海报、聊天开头，或翻够 8 批为止。
    // 只读本机记录，不打开聊天、不改已读，只交回时间，不交正文。
    if (req.op === 'greeting') {
      const loader = mod('WAWebChatLoadMessages')?.loadEarlierMsgs;
      const queue = (Array.isArray(req.chats) ? req.chats : []).slice(0, 40), items = [];
      const deadline = Date.now() + Math.max(1000, Math.min(45000, Number(req.ms) || 40000));
      let next = 0;
      const one = async id => {
        const chat = find(id);
        if (!chat) return {chat:id, state:'retry'};
        const read = () => autoOf((chat.msgs?.getModelsArray?.() || []).filter(activity)
          .sort((a, b) => stamp(a) - stamp(b))).evidence;
        let evidence = read(), state = '', stalls = 0;
        for (let n = 0; !state; n++) {
          const load = chat.msgs?.msgLoadState;
          if (evidence.greetingAt) state = 'found';
          else if (load?.noEarlierMsgs || n >= 8) state = 'none';
          else if (!loader || Date.now() > deadline || stalls >= 2) state = 'retry';
          if (state) break;
          const before = chat.msgs.getModelsArray().length;
          if (!load?.isLoadingEarlierMsgs) {
            try { await limit(loader({chat}), 6000); } catch { state = 'retry'; break; }
          }
          if (chat.msgs.getModelsArray().length === before) {
            stalls++;
            await new Promise(r => setTimeout(r, 300));
          }
          evidence = read();
        }
        // 翻到了聊天开头，有我方发的消息，却没有一条客户消息：客户从没说过话
        const silent = state === 'none' && chat.msgs?.msgLoadState?.noEarlierMsgs === true && !evidence.inboundAt &&
          chat.msgs.getModelsArray().some(m => activity(m) && mine(m) === true);
        return {chat:id, state, ...(state === 'none' ? {silent} : {}), ...evidence};
      };
      await Promise.all([0, 1].map(async () => {
        while (next < queue.length && Date.now() < deadline) {
          const id = queue[next++];
          items.push(await one(id).catch(() => ({chat:id, state:'retry'})));
        }
      }));
      return {state:'ok', me:selfId(), items};
    }

    const tags = {image:'[图片]', video:'[视频]', document:'[文件]', sticker:'[贴图]', location:'[位置]',
      vcard:'[名片]', multi_vcard:'[名片]', ptt:'[语音]', audio:'[语音]', poll_creation:'[投票]', gif:'[动图]'};
    // 图片、语音等的 body 可能是缩略图数据，只有文字消息才读 body；附件只留标记和说明文字
    function line(m) {
      const caption = typeof m.caption === 'string' && !['vcard','multi_vcard','location'].includes(m.type) ?
        m.caption.trim() : '';
      const text = m.type === 'chat' ? String(m.body || '') : (tags[m.type] || '[消息]') + (caption ? ' ' + caption : '');
      return {id:String(msgId(m) || ''), role:mine(m) === true ? 'sales' : 'customer', t:stamp(m), text,
        voice:['ptt','audio'].includes(m.type) ? [msgId(m), m.id?._serialized].filter(Boolean) : []};
    }

    // 长期记忆用：一批一批往前载入历史，直到够了、到头了或超时。停下的原因如实带回去。
    if (req.op === 'history') {
      const chat = find(req.chat);
      if (!chat) return {state:'missing'};
      const now = Date.now();
      const since = Math.max(0, Number(req.since) || 0);
      const max = Math.max(1, Math.min(400, Number(req.max) || 120));
      const floor = Math.max(since, now - Math.max(1, Math.min(365, Number(req.days) || 90)) * DAY);
      const deadline = now + Math.max(5000, Math.min(60000, Number(req.ms) || 30000));
      const keep = Math.max(0, Math.min(4, Number(req.context) || 4));
      const loader = mod('WAWebChatLoadMessages');
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const all = () => (chat.msgs?.getModelsArray?.() || []).filter(activity);
      const earliest = () => all().reduce((min, m) => Math.min(min, stamp(m) || Infinity), Infinity);
      const inRange = () => all().filter(m => readable(m) && stamp(m) >= floor).length;
      if (!all().length) await fetchLast(chat);
      let reason = '', stalls = 0, rounds = 0;
      while (!reason) {
        const load = chat.msgs?.msgLoadState;
        if (all().length && earliest() <= floor) reason = since ? 'since' : 'days';
        else if (inRange() >= max + keep) reason = 'max';
        else if (load?.noEarlierMsgs) reason = 'start';
        else if (!loader?.loadEarlierMsgs) reason = 'unsupported';
        else if (Date.now() > deadline || rounds >= 60) reason = 'time';
        if (reason) break;
        if (load?.isLoadingEarlierMsgs) { await sleep(300); continue; }
        const before = all().length;
        rounds++;
        try { await limit(loader.loadEarlierMsgs({chat}), 8000); }
        catch (err) { reason = err?.message === 'timeout' ? 'time' : 'error'; break; }
        if (all().length === before) {
          // 网页版有时要多试一次才会去手机上要更早的
          if (++stalls >= 3) reason = chat.msgs?.msgLoadState?.noEarlierMsgs ? 'start' : 'stalled';
          else await sleep(600);
        } else {
          stalls = 0;
          await sleep(200);     // 一批之间歇一下，不拖慢 WhatsApp
        }
      }
      const sorted = all().sort((a, b) => stamp(a) - stamp(b));
      const {auto, evidence} = autoOf(sorted);
      const usable = sorted.filter(m => readable(m) && stamp(m) > 0 && msgId(m) && !auto.has(m));
      const fresh = usable.filter(m => stamp(m) >= floor);
      const picked = fresh.slice(-max);
      const first = picked.length ? usable.indexOf(picked[0]) : usable.length;
      const context = since ? usable.slice(Math.max(0, first - keep), first) : [];
      const low = earliest();
      return {state:'ok', me:selfId(), lines:picked.map(line), context:context.map(line),
        coverage:{...evidence, earliest:Number.isFinite(low) ? low : 0, reason:picked.length < fresh.length ? 'max' : reason,
          loaded:usable.length, media:picked.filter(m => m.type !== 'chat').length,
          unreadable:sorted.filter(m => m.type === 'ciphertext' && stamp(m) >= floor).length}};
    }

    // 往前翻到开头（同一位客户的几个聊天编号一起）。enough：够了就停。停下的原因如实带回，不打开聊天、不标已读。
    async function rewind(chats, deadline, enough = () => false) {
      const loader = mod('WAWebChatLoadMessages');
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const seen = [];
      for (const chat of chats) {
        const count = () => (chat.msgs?.getModelsArray?.() || []).length;
        if (!count()) await fetchLast(chat);
        let reason = '', stalls = 0;
        while (!reason) {
          const load = chat.msgs?.msgLoadState;
          if (load?.noEarlierMsgs) reason = 'start';
          else if (enough()) reason = 'enough';
          else if (!loader?.loadEarlierMsgs) reason = 'unsupported';
          else if (Date.now() > deadline) reason = 'time';
          if (reason) break;
          if (load?.isLoadingEarlierMsgs) { await sleep(300); continue; }
          const before = count();
          try { await limit(loader.loadEarlierMsgs({chat}), 8000); }
          catch (err) { reason = err?.message === 'timeout' ? 'time' : 'error'; break; }
          if (count() === before) {
            if (++stalls >= 3) reason = chat.msgs?.msgLoadState?.noEarlierMsgs ? 'start' : 'stalled';
            else await sleep(600);
          } else {
            stalls = 0;
            await sleep(150);     // 一批之间歇一下，不拖慢 WhatsApp
          }
        }
        const eoh = chat.endOfHistoryTransferType;
        seen.push({reason, complete:reason !== 'start' ? null : eoh === 1 ? true : (eoh === 0 || eoh === 2) ? false : null});
      }
      const why = ['time', 'error', 'unsupported', 'stalled', 'enough', 'start'].find(r => seen.some(x => x.reason === r)) || 'start';
      return {reason:why, complete:why !== 'start' || seen.some(x => x.complete === null) ? null : seen.every(x => x.complete)};
    }
    // 这位客户的几个聊天（电话号码和 LID 可能各有一个），读到的消息合在一起按时间排。自动接待不算聊天内容
    const group = () => [...new Set([req.chat, ...(Array.isArray(req.also) ? req.also : []).slice(0, 6)].filter(x => typeof x === 'string' && direct(x)).map(find).filter(Boolean))];
    function merged(chats) {
      const all = chats.flatMap(chat => {
        const sorted = (chat.msgs?.getModelsArray?.() || []).filter(m => activity(m) && stamp(m) > 0).sort((a, b) => stamp(a) - stamp(b));
        const {auto} = autoOf(sorted);
        return sorted.map(m => ({m, t:stamp(m), id:String(msgId(m) || ''), ok:readable(m) && !!msgId(m) && !auto.has(m)}));
      });
      return all.sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    }

    // 历史补学：一直往前翻到开头，不限条数、不限年份。时间不够就只报翻到哪了，下次接着翻；
    // 翻到头（或本机服务说就这些了）才按时间顺序交，一次最多 max 条，剩几条写在 left。
    if (req.op === 'deep') {
      const chats = group();
      if (!chats.length) return {state:'missing'};
      const deadline = Date.now() + Math.max(3000, Math.min(45000, Number(req.ms) || 25000));
      const {reason, complete} = await rewind(chats, deadline);
      const all = merged(chats), usable = all.filter(x => x.ok);
      const coverage = {reason, complete, earliest:all[0]?.t || 0, loaded:usable.length,
        unreadable:all.filter(x => x.m.type === 'ciphertext').length, media:usable.filter(x => x.m.type !== 'chat').length};
      if (reason === 'time' && req.force !== true) return {state:'ok', me:selfId(), lines:[], left:0, coverage};
      const after = Math.max(0, Number(req.after) || 0), skip = new Set(Array.isArray(req.skip) ? req.skip : []);
      const rest = usable.filter(x => x.t >= after && !skip.has(x.id));
      const max = Math.max(1, Math.min(240, Number(req.max) || 240));
      return {state:'ok', me:selfId(), lines:rest.slice(0, max).map(x => line(x.m)), left:Math.max(0, rest.length - max), coverage};
    }

    // 地推背调：最近的聊天，最多 max 条。内存里不够才往前载几批。
    if (req.op === 'tail') {
      const chats = group();
      if (!chats.length) return {state:'missing'};
      const max = Math.max(1, Math.min(160, Number(req.max) || 160));
      const count = () => merged(chats).filter(x => x.ok).length;
      await rewind(chats, Date.now() + Math.max(3000, Math.min(30000, Number(req.ms) || 12000)), () => count() >= max);
      return {state:'ok', me:selfId(), lines:merged(chats).filter(x => x.ok).slice(-max).map(x => line(x.m))};
    }

    // 客户语音补查：一直往前翻到网页版能读到的开头（或上次查到的地方），列出客户发来的每一条语音，
    // 连同前后几条文字（理解问答用）。不限条数、不限年份；时间不够就先交这些，下次接着翻。不打开聊天、不标已读、不播放。
    if (req.op === 'voices') {
      const chat = find(req.chat);
      if (!chat) return {state:'missing'};
      const since = Math.max(0, Number(req.since) || 0);
      const deadline = Date.now() + Math.max(3000, Math.min(45000, Number(req.ms) || 25000));
      const loader = mod('WAWebChatLoadMessages');
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const msgs = () => (chat.msgs?.getModelsArray?.() || []).filter(m => stamp(m) > 0);
      const earliest = () => msgs().reduce((min, m) => Math.min(min, stamp(m)), Infinity);
      if (!msgs().length) await fetchLast(chat);
      let reason = '', stalls = 0;
      while (!reason) {
        const load = chat.msgs?.msgLoadState;
        if (since && msgs().length && earliest() <= since) reason = 'since';
        else if (load?.noEarlierMsgs) reason = 'start';
        else if (!loader?.loadEarlierMsgs) reason = 'unsupported';
        else if (Date.now() > deadline) reason = 'time';
        if (reason) break;
        if (load?.isLoadingEarlierMsgs) { await sleep(300); continue; }
        const count = msgs().length;
        try { await limit(loader.loadEarlierMsgs({chat}), 8000); }
        catch (err) { reason = err?.message === 'timeout' ? 'time' : 'error'; break; }
        if (msgs().length === count) {
          if (++stalls >= 3) reason = chat.msgs?.msgLoadState?.noEarlierMsgs ? 'start' : 'stalled';
          else await sleep(600);
        } else {
          stalls = 0;
          await sleep(150);
        }
      }
      const sorted = msgs().filter(activity).sort((a, b) => stamp(a) - stamp(b));
      const {auto} = autoOf(sorted);
      const usable = sorted.filter(m => readable(m) && msgId(m) && !auto.has(m));
      const voices = [], near = new Set();
      usable.forEach((m, i) => {
        if (mine(m) !== false || !['ptt', 'audio'].includes(m.type) || (since && stamp(m) < since)) return;
        voices.push({id:String(msgId(m)), key:String(m.id?._serialized || ''), t:stamp(m), sec:Math.round(Number(m.duration) || 0),
          once:m.isViewOnce === true || m.isViewOnceV2 === true});
        for (let k = Math.max(0, i - 6); k <= Math.min(usable.length - 1, i + 3); k++) near.add(k);
      });
      const low = earliest(), eoh = chat.endOfHistoryTransferType;
      return {state:'ok', me:selfId(), reason, complete:reason !== 'start' ? null : eoh === 1 ? true : (eoh === 0 || eoh === 2) ? false : null,
        earliest:Number.isFinite(low) ? low : 0, voices, lines:[...near].sort((a, b) => a - b).map(k => line(usable[k]))};
    }

    // 取一条客户语音的音频（聊天不用在屏幕上）。读法和聊天页共用 inject.js，音频只交给这台电脑的语音识别。
    if (req.op === 'audio') {
      const chat = find(req.chat);
      const fail = reason => ({state:'ok', me:selfId(), reason});
      const read = window[Symbol.for('yuanqi.v2t.audio')];
      if (typeof read !== 'function') return fail('reload');
      if (!chat) return fail('message');
      // 必须就是这个聊天里、这个编号、客户发来的那一条
      const same = m => !!m && msgId(m) === req.id && mine(m) === false && ['ptt', 'audio'].includes(m.type) &&
        (!m.id?.remote || aliases(chat).includes(serial(m.id.remote)) || serial(m.id.remote) === serial(chat.id));
      let msg = (chat.msgs?.getModelsArray?.() || []).find(same);
      if (!msg && /^false_/.test(req.key || '')) {
        msg = Msg?.get?.(req.key);
        if (!same(msg) && typeof Msg?.getMessagesById === 'function') {
          try { msg = (await limit(Msg.getMessagesById([req.key]), 6000))?.messages?.find(same); } catch { msg = null; }
        }
      }
      if (!same(msg)) return fail('message');
      if (window.navigator?.onLine === false) return fail('offline');
      let got;
      try { got = await limit(read(msg), 40000); } catch { return fail('download'); }
      if (!got?.buf) return fail(got?.reason || 'media');
      if (got.buf.byteLength > 16 * 1024 * 1024) return fail('large');
      const bytes = new Uint8Array(got.buf);
      let text = '';
      for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return {state:'ok', me:selfId(), b64:btoa(text)};
    }

    if (req.op === 'messages') {
      const chat = find(req.chat);
      if (!chat) return {state:'missing'};
      const want = Math.min(20, req.limit || 20);
      const usable = () => (chat.msgs?.getModelsArray?.() || []).filter(readable);
      const loader = mod('WAWebChatLoadMessages');
      if (!usable().length) await fetchLast(chat);
      for (let i = 0; i < 3 && usable().length < want; i++) {
        const load = chat.msgs?.msgLoadState;
        if (!loader?.loadEarlierMsgs || load?.noEarlierMsgs || load?.isLoadingEarlierMsgs) break;
        const before = usable().length;
        try { await limit(loader.loadEarlierMsgs({chat}), 5000); } catch { break; }
        if (usable().length === before) break;
      }
      const lines = usable().slice(-want).map(m => {
        const {role, t, text, voice} = line(m);
        return {role, t, text, voice};
      });
      return {state:'ok', lines};
    }

    // 询盘分析：往前载入到聊天开头（或 before 之前），找客户第一次来信、第一次来电、我方第一次主动发消息，
    // 和聊天开头的系统提示（加密提示、商家提示）。只读，不打开聊天、不标已读。
    // purpose：probe 核对开头；recent 只取 since 之后的新消息；ai 取 dayStart 那天（北京时间）的消息。
    if (req.op === 'inquiry') {
      const chat = find(req.chat);
      if (!chat) return {state:'missing'};
      const now = Date.now();
      const purpose = ['probe', 'recent', 'ai'].includes(req.purpose) ? req.purpose : 'probe';
      const before = Math.max(0, Number(req.before) || 0);
      const deadline = now + Math.max(5000, Math.min(45000, Number(req.ms) || 20000));
      const loader = mod('WAWebChatLoadMessages');
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const BJ = 8 * 3600000;
      const bjStart = t => Math.floor((t + BJ) / DAY) * DAY - BJ;
      const msgs = () => (chat.msgs?.getModelsArray?.() || []).filter(m => stamp(m) > 0);
      const earliest = () => msgs().reduce((min, m) => Math.min(min, stamp(m)), Infinity);
      if (!msgs().length) await fetchLast(chat);
      let reason = purpose === 'recent' ? 'start' : '', stalls = 0, rounds = 0;
      while (!reason) {
        const load = chat.msgs?.msgLoadState;
        if (before && msgs().length && earliest() < before) reason = 'before';
        else if (load?.noEarlierMsgs) reason = 'start';
        else if (!loader?.loadEarlierMsgs) reason = 'unsupported';
        else if (Date.now() > deadline || rounds >= 40) reason = 'time';
        else if (msgs().length > 3000) reason = 'max';
        if (reason) break;
        if (load?.isLoadingEarlierMsgs) { await sleep(300); continue; }
        const count = msgs().length;
        rounds++;
        try { await limit(loader.loadEarlierMsgs({chat}), 8000); }
        catch (err) { reason = err?.message === 'timeout' ? 'time' : 'error'; break; }
        if (msgs().length === count) {
          if (++stalls >= 3) reason = chat.msgs?.msgLoadState?.noEarlierMsgs ? 'start' : 'stalled';
          else await sleep(600);
        } else {
          stalls = 0;
          await sleep(200);
        }
      }
      const sorted = msgs().sort((a, b) => stamp(a) - stamp(b));
      const usable = sorted.filter(m => readable(m) && msgId(m));
      const normalize = s => String(s || '').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();
      const adData = m => m.ctwaContext || m.externalAdReply || m.referral;
      // 广告来源：facebook / instagram / 其他广告
      const adOf = m => {
        const ad = adData(m);
        if (!ad) return '';
        const said = [ad.sourceApp, ad.conversionSource, m.conversionSource, m.entryPointConversionSource,
          ad.sourceUrl, ad.sourceType].map(s => String(s || '')).join(' ');
        return /instagram|\big\b/i.test(said) ? 'ig' : /facebook|\bfb\b|fb\.me/i.test(said) ? 'fb' : 'ad';
      };
      // 和自动接待（greeting-media.js）同样的认法：点广告进来时 WhatsApp 自动发的欢迎语不算我方先发
      const stock = m => /^Hello! Please (?:don['’]t hesitate|feel free) to let us know if you have any questions\.$/i
        .test(normalize(m.body));
      const welcome = m => mine(m) === true && m.type === 'chat' && sorted.some(x => {
        const ad = adData(x);
        if (!ad || Math.abs(stamp(x) - stamp(m)) > 90000) return false;
        return (ad.automatedGreetingMessageShown === true && normalize(m.body) === normalize(ad.greetingMessageBody)) ||
          stock(m);
      });
      const firstIn = sorted.find(m => activity(m) && mine(m) === false);
      // 来电记录：网页版有的版本不显示，读不到时 calls 为 0，看板显示「暂无来电数据」
      const callLogs = sorted.filter(m => m.type === 'call_log');
      const firstCall = callLogs.find(m => mine(m) === false);
      const firstOut = sorted.find(m => activity(m) && mine(m) === true && !welcome(m));
      const contact = Math.min(firstIn ? stamp(firstIn) : Infinity, firstCall ? stamp(firstCall) : Infinity);
      // 聊天开头的系统提示：读到网页版最早的消息、并且最前面是加密/商家提示，才算读到了真正的开头
      const START = new Set(['e2e_notification', 'notification_template', 'biz_privacy_mode',
        'business_privacy_mode_toggle', 'ctwa_notification', 'biz_notification']);
      const marker = reason === 'start' && sorted.slice(0, 3).some(m => START.has(m.type) &&
        !/identity|change|verif|security/i.test(String(m.subtype || '')) && stamp(m) <= contact);
      // 网页版自己记的「历史同步完了没有」：1 = 手机上也没有更早的，0 / 2 = 手机上还有
      const eoh = chat.endOfHistoryTransferType;
      const complete = reason !== 'start' ? null : eoh === 1 ? true : (eoh === 0 || eoh === 2) ? false : null;
      const low = earliest();
      let day = [], recent = [];
      if (purpose === 'recent') {
        const since = Math.max(0, Number(req.since) || 0);
        recent = usable.filter(m => stamp(m) > since).slice(-60);
      } else if (purpose === 'ai') {
        const start = Number(req.dayStart) || (Number.isFinite(contact) ? bjStart(contact) : 0);
        day = usable.filter(m => stamp(m) >= start - 3 * 3600000 && stamp(m) < start + DAY).slice(0, 120);
      } else if (Number.isFinite(contact) && reason !== 'before') {
        const end = bjStart(contact) + DAY;
        day = usable.filter(m => stamp(m) < end).slice(0, 120);
        recent = usable.filter(m => stamp(m) >= end).slice(-40);
      } else {
        recent = usable.filter(m => !before || stamp(m) >= before).slice(-40);
      }
      const point = (m, extra) => m ? {t:stamp(m), ...extra} : null;
      // 广告信息有时不在第一条，而在紧接着的客户消息上（10 分钟内）
      const adMsg = firstIn && sorted.find(m => mine(m) === false && adData(m) &&
        Math.abs(stamp(m) - stamp(firstIn)) < 600000);
      const adIn = adMsg ? adOf(adMsg) : '';
      return {state:'ok', me:selfId(), day:day.map(line), recent:recent.map(line),
        read:purpose === 'recent' ? null : {reason, before:reason === 'before' ? before : 0,
          earliest:Number.isFinite(low) ? low : 0, loaded:sorted.length, marker, complete,
          firstIn:point(firstIn, {ad:adIn}),
          firstCall:point(firstCall), firstOut:point(firstOut), calls:callLogs.length,
          aliases:aliases(chat).slice(0, 6)}};
    }

    // 头像：只取当前账号在网页版本来就能看到的头像地址。对方隐私设置不让你看的，网页版也拿不到，这里不绕。
    // 地址只认 pps.whatsapp.net（WhatsApp 的头像服务器）。图片由扩展后台去下载、缩小后存在本机。
    if (req.op === 'avatars') {
      const Thumb = store.ProfilePicThumb;
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const safe = u => {
        try {
          const x = new URL(String(u || ''));
          return x.protocol === 'https:' && x.hostname === 'pps.whatsapp.net' ? x.href : '';
        } catch { return ''; }
      };
      const items = [];
      for (const ask of (Array.isArray(req.chats) ? req.chats : []).slice(0, 12)) {
        const id = String(ask?.chat || '');
        if (!direct(id)) continue;
        const chat = find(id);
        if (!chat) { items.push({chat:id, state:'missing'}); continue; }
        let pic = null, state = '';
        try {
          pic = chat.contact?.profilePicThumb || Thumb?.get?.(chat.id) || null;
          if ((!pic || (!pic.eurl && !pic.img && !pic.imgFull)) && typeof Thumb?.find === 'function') {
            pic = await limit(Promise.resolve(Thumb.find(chat.id)), 6000);
          }
        } catch (err) {
          const said = String(err?.status || err?.message || '');
          state = /404|401|not.?found|item-not-found|not-authorized/i.test(said) ? 'none' : 'fail';
        }
        if (!state && !pic) state = Thumb ? 'none' : 'unsupported';
        if (state) { items.push({chat:id, state}); continue; }
        const small = safe(pic.img || pic.previewEurl), large = safe(pic.imgFull || pic.eurl);
        const tag = String(pic.tag ?? '').slice(0, 64);
        // 没有头像，或者对方设置了不让你看：网页版里也是默认头像
        if (!small && !large) items.push({chat:id, state:pic.stale === true ? 'fail' : 'none'});
        else items.push({chat:id, state:'ok', tag, small:small || large, large:large || small});
        await sleep(120);
      }
      return {state:'ok', me:selfId(), items};
    }

    if (req.op === 'open') {
      const chat = find(req.chat);
      if (!chat) return {state:'missing'};
      const cmd = mod('WAWebCmd')?.Cmd;
      const opened = () => Chat.getActive?.() === chat;
      // 网页版不同版本的参数写法不一样，依次试
      const ways = [c => cmd.openChatBottom({chat:c}), c => cmd.openChatBottom(c),
        c => cmd.openChatFromUnread({chat:c}), c => cmd.openChatFromUnread(c), c => cmd.openChatAt({chat:c})];
      for (const way of ways) {
        if (opened()) break;
        try { await limit(Promise.resolve(way(chat)), 4000); } catch {}
        for (let n = 0; n < 5 && !opened(); n++) await new Promise(r => setTimeout(r, 100));
      }
      return {state:opened() ? 'opened' : 'failed'};
    }
    return {state:'error', detail:'未知操作'};
  } catch (err) {
    // 出错时把原因带回去（看板和本机日志会显示），不让整次同步悄悄失败
    return {state:'error', detail:'读取 WhatsApp 出错：' + String(err?.name || '') + ' ' + String(err?.message || '').slice(0, 120)};
  }
}
