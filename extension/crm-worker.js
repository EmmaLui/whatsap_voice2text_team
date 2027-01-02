// 客户看板后台：WhatsApp 网页版开着时，定时把单聊情况交给本机服务；本机服务挑出客户有新消息的聊天，
// 读上次分析之后的新消息（语音用已有的转写）交给它更新这位客户的长期记忆。
// 看板上开始「初始化客户记忆」后，看板一位一位让这里读历史；点「打开聊天」时切到 WhatsApp 打开那个聊天。
// 询盘分析：同步时顺带在本机核对新出现的聊天是从哪天开始的（只读 WhatsApp，不调用 AI）；
// 头像：看板要显示哪几位，这里才去读这几位的头像，缩小后存在本机服务（不交给 AI 或任何第三方）。
// 聊天侧栏「档案」：WhatsApp 页面只能通过这里拿当前这一位客户的对客资料（/crm/card），拿之前和保存之前都核对
// 现在打开的确实是这个单聊、这个 WhatsApp 账号。内部核算（成本、底价、毛利、内部备注）这里从不转给 WhatsApp 页面。
// 客户语音补转：同步之后接着做，一次一件（翻记录找语音 → 取音频交本机识别 → 读聊天重评），下一次同步开始就让开。
// 地推客户、历史补学（1.28.0，只有个人版的本机服务会派活）：每次同步只读一遍「地推」标签；要背调的客户读最近的聊天，
// 你开启补学后一位一位往前翻记录。都是读，交给本机服务整理，结果在看板和侧栏显示。
// 这里不发送任何消息，不标已读，不改 WhatsApp 标签。
(() => {
  const CRM_SERVER = 'http://127.0.0.1:18765';
  const BOARD = chrome.runtime.getURL('crm.html');
  const CHAT = /^\d{5,24}@(c\.us|lid)$/;
  // 自动接待发的海报和问候：不算我方人工消息（文案在 greeting-text.js，后台一起载入）
  const MARKS = typeof v2tGreetingMarks !== 'undefined' && Array.isArray(v2tGreetingMarks) ? v2tGreetingMarks : [];
  const ASKS = typeof v2tAskTexts !== 'undefined' && Array.isArray(v2tAskTexts) ? v2tAskTexts : [];
  let syncing = null;

  async function inPage(target, data) {
    // 你点「默认发送」发出的海报编号：算你本人的回复
    const {greetingByHand = []} = await chrome.storage.local.get('greetingByHand').catch(() => ({}));
    const [res] = await chrome.scripting.executeScript({target, world:'MAIN', func:crmPage, args:[{asks:ASKS, byHand:greetingByHand, ...data}]});
    if (!res?.result?.state) throw Error('page');
    return res.result;
  }
  async function post(path, body) {
    const response = await fetch(CRM_SERVER + path, {
      method:'POST', headers:{'X-V2T':'1', 'Content-Type':'application/json'}, body:JSON.stringify(body),
      cache:'no-store', redirect:'error', signal:AbortSignal.timeout(20000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(Error(data.error || 'HTTP ' + response.status), {status:response.status});
    return data;
  }
  // 截短到 800 字（语音转写整条都要，最多一万二千字），不留半个表情；去掉控制字符
  function clip(text) {
    const chars = Array.from(String(text || '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')).slice(0, /^\[语音\] /.test(text) ? 11900 : 790);
    return chars.join('').replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '').trim();
  }
  // 语音换成插件已经转好的文字。没转过的先写「[语音]」，本机服务会安排补转
  async function withTranscripts(lines) {
    if (!lines.some(l => l.voice?.length)) return;
    const {v2t = {}} = await chrome.storage.local.get('v2t');
    for (const line of lines) {
      const hit = (line.voice || []).map(id => v2t[id]).find(r => typeof r?.text === 'string' && r.text.trim());
      if (hit) line.text = '[语音] ' + hit.text.trim();
    }
  }
  function judge(tail) {
    if (!tail) return null;
    if (tail.no) return false;
    const texts = tail.texts.map(x => x.text.trim());
    if (texts.some(x => !x)) return null;
    if (v2tCourtesy.only(texts, tail.ours)) return true;
    // 客户在提问，或者话很长：肯定要你看，不用问 AI
    return texts.some(x => /[?？؟]/.test(x) || x.length > 300) ? false : 'ask';
  }
  // 几位合在一起问一次 AI：客户最后说的几句 + 你前面说的几句，不带名字和号码
  async function askCourtesy(rows, picks, account) {
    const byId = new Map(rows.map(r => [r.id, r]));
    const items = picks.map(p => ({p, tail:byId.get(p?.chat)?.tail})).filter(x => x.tail?.texts)
      .slice(0, 15).map(({p, tail}) => ({chat:p.chat, at:p.at, texts:tail.texts.map(x => clip(x.text)),
        ours:tail.ours.map(x => clip(x).slice(-300)).filter(Boolean)}));
    if (items.length) await post('/crm/courtesy', {account:account.id, items});
  }
  // 号码对应的国家和时区
  function place(phone) {
    const zones = phone ? (v2tRegionOf(phone) || []) : [];
    return {country:phone ? v2tCountryOf(phone) : '', iso:phone && typeof v2tIsoOf === 'function' ? v2tIsoOf(phone) : '',
      zones:zones.slice(0, 2).map(([name, zone]) => [zones.length > 1 ? name : '', zone])};
  }
  function describe(row) {
    // 最后是不是只回了客套话：词表认得的写 true（先移出，本机服务再请 AI 结合上文复核），明显不是的写 false，其余写 'ask'（先留着，等 AI 判断）。
    // 没看全、语音还没转写的不交，本机服务沿用原来的判断。这里只交结论，不交文字
    const {tail, ...rest} = row;
    const verdict = judge(tail);
    const courtesy = verdict === null ? {} : {courtesy:verdict};
    return {...rest, ...courtesy, ...place(row.phone)};
  }
  // 当前 WhatsApp 账号：只用自己号码的摘要区分账号，不把号码本身交出去；label 是最后 4 位，方便你认
  async function accountOf(me) {
    const user = String(me || '').split('@')[0];
    if (!/^\d{5,24}$/.test(user)) return null;
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('yuanqi-crm:' + user)));
    return {id:Array.from(hash.slice(0, 8), b => b.toString(16).padStart(2, '0')).join(''), label:user.slice(-4)};
  }
  const tidy = lines => lines.filter(l => l.t > 0 && typeof l.id === 'string' && /^[\w:.@-]{1,80}$/.test(l.id))
    .map(({id, role, t, text}) => ({id, role, t, text:clip(text) || '[消息]'}));
  // 读一位客户的消息。since：只要这个时间之后的；max、days：最多读几条、最远读到几天前
  // hear：客户刚发来的语音还没转写的，先在本机转好再一起分析（最多 5 条、一分钟，来不及的稍后补学）
  async function readHistory(target, chat, opts, hear) {
    const got = await inPage(target, {op:'history', chat, context:4, marks:MARKS, ...opts});
    if (got.state !== 'ok') return got;
    await withTranscripts([...got.lines, ...got.context]);
    if (hear) {
      const stop = Date.now() + 60000;
      const bare = got.lines.filter(l => l.role === 'customer' && l.text === '[语音]' && l.voice?.length).slice(-5);
      const {texts = {}} = bare.length ? await post('/crm/voice/texts', {account:hear.id, chat, ids:bare.map(l => l.id)}).catch(() => ({})) : {};
      for (const l of bare) {
        if (Date.now() > stop) break;
        try {
          const text = texts[l.id] || await transcribe(target, hear, {chat, id:l.id, key:l.voice[1] || '', t:l.t}, stop);
          if (text) l.text = '[语音] ' + text;
        } catch { break; }
      }
    }
    return {...got, lines:tidy(got.lines), context:tidy(got.context)};
  }
  // 日常更新：从上次分析到的那条往前多读 10 分钟（重复的本机服务会跳过），最多 120 条
  async function analyzeOne(target, item, account) {
    const opts = item.since ? {since:Math.max(0, item.since - 600000), max:120, days:90} : {since:0, max:40, days:90};
    const got = await readHistory(target, item.chat, opts, account);
    if (got.state !== 'ok') return;
    await post('/crm/memory/feed', {account:account.id, chat:item.chat, mode:'auto', lines:got.lines,
      context:got.context, coverage:got.coverage});
  }
  // —— 客户语音补转 ——
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function jobText(job, stop) {
    while (job?.id && ['queued', 'working', 'translating'].includes(job.status) && Date.now() < stop) {
      await sleep(1000);
      const response = await fetch(CRM_SERVER + '/jobs/' + job.id, {headers:{'X-V2T':'1'}, cache:'no-store', redirect:'error',
        signal:AbortSignal.timeout(10000)});
      if (!response.ok) return '';
      job = await response.json();
      if (job.result?.text) break;
    }
    return typeof job?.result?.text === 'string' ? job.result.text.trim() : '';
  }
  // 取一条语音交给本机识别。文字由本机服务自己记下，这里中断了也不会丢
  async function transcribe(target, account, item, stop) {
    const got = await inPage(target, {op:'audio', chat:item.chat, id:item.id, key:item.key});
    if (got.state !== 'ok' || (await accountOf(got.me))?.id !== account.id) throw Error('account');
    const job = await post('/crm/voice/audio', {account:account.id, chat:item.chat, id:item.id, t:item.t,
      ...(got.b64 ? {b64:got.b64} : {error:got.reason || 'media'})});
    if (['reload', 'offline'].includes(got.reason)) throw Error('account');       // 等刷新页面或网络恢复，这一轮先停
    return got.b64 ? jobText(job, stop) : '';
  }
  async function scanVoices(target, account, task) {
    const body = {account:account.id, chat:task.chat, error:'', reason:'error', complete:null, earliest:0, voices:[], lines:[]};
    const got = await inPage(target, {op:'voices', chat:task.chat, since:task.since || 0, ms:25000}).catch(() => ({state:'error'}));
    if (got.state === 'ok') {
      if ((await accountOf(got.me))?.id !== account.id) throw Error('account');
      const {v2t = {}} = await chrome.storage.local.get('v2t');
      Object.assign(body, {reason:got.reason, complete:got.complete, earliest:got.earliest, lines:tidy(got.lines).slice(-8000),
        voices:got.voices.slice(-3000).map(v => {
          // 聊天页已经转好的直接用
          const hit = [v2t[v.id], v2t[v.key]].find(r => typeof r?.text === 'string' && r.text.trim());
          return hit ? {...v, text:hit.text.trim(), lang:hit.lang || '', at:hit.at || 0} : v;
        })});
    } else {
      body.error = got.state === 'missing' ? '网页版里找不到这个聊天' : 'WhatsApp 还在加载';
    }
    await post('/crm/voice/scan', body);
  }
  let voicing = null;
  function voiceWork(target, account) {
    if (voicing) return voicing;
    voicing = (async () => {
      const stop = Date.now() + 150000;
      let idle = 0;
      while (Date.now() < stop && !syncing) {
        const {task, busy} = await post('/crm/voice/next', {account:account.id});
        if (!task) {
          // 本机正在学习：等它学完，接着做重评
          if (!busy || ++idle > 30) break;
          await sleep(4000);
          continue;
        }
        idle = 0;
        if (!CHAT.test(task.chat)) break;
        if (task.op === 'scan') await scanVoices(target, account, task);
        else if (task.op === 'audio') await transcribe(target, account, task, stop);
        else if (task.op === 'lead') {
          const body = {account:account.id, chat:task.chat, lines:[], coverage:{}, error:''};
          const got = await readHistory(target, task.chat, {since:0, max:200, days:365, ms:15000}).catch(() => ({state:'error'}));
          if (got.state === 'ok') {
            if ((await accountOf(got.me))?.id !== account.id) break;
            Object.assign(body, {lines:got.lines, coverage:got.coverage});
          } else body.error = got.state === 'missing' ? '网页版里找不到这个聊天' : 'WhatsApp 还在加载';
          await post('/crm/voice/lead', body);
        } else break;
      }
    })().catch(err => { if (err?.message !== 'account') report('补转客户语音', err?.message); }).finally(() => { voicing = null; });
    return voicing;
  }

  // —— 地推标签、地推背调、历史补学（1.28.0）——
  // 每次同步只读一遍「地推」标签，交给本机服务；再把地推名单存一份给自动接待用（本机服务没开时也认得）。
  async function scanLabels(target, account) {
    const got = await inPage(target, {op:'labels'}).catch(() => null);
    if (got?.state !== 'ok' || (await accountOf(got.me))?.id !== account.id) return;
    await post('/crm/field/scan', {account:account.id, state:got.kind, labels:got.labels,
      items:got.items.map(({labels, ...row}) => ({...row, ...place(row.phone), labels}))});
    const known = await get('/crm/field/known?account=' + account.id);
    await chrome.storage.local.set({fieldKnown:{account:known.account, chats:known.chats || {}, label:known.label || {}, at:Date.now()}});
  }
  // 读不到时怎么跟本机服务说。还在加载的不算次数，这一轮先停；找不到聊天、读出错的算一次
  const trouble = got => got.state === 'missing' ? {error:'网页版里找不到这个聊天', soft:false} :
    got.state === 'starting' ? {error:'WhatsApp 还在加载', soft:true} : {error:'读取聊天出错', soft:false};
  // 语音很长时别超过本机服务一次能收的大小：从旧到新装，装不下的算进 left，下次再交
  function fit(lines, size = 1200000) {
    let n = 0, used = 0;
    for (; n < lines.length; n++) if ((used += JSON.stringify(lines[n]).length * 3) > size && n) break;
    return n;
  }
  async function readFor(target, account, task, data, feed) {
    const got = await inPage(target, {marks:MARKS, chat:task.chat, also:Array.isArray(task.also) ? task.also : [], max:task.max, ...data})
      .catch(() => ({state:'starting'}));
    if (got.state !== 'ok') {
      await post(feed, {account:account.id, chat:task.chat, ...trouble(got)});
      if (got.state === 'starting') throw Error('account');
      return null;
    }
    if ((await accountOf(got.me))?.id !== account.id) throw Error('account');
    await withTranscripts(got.lines);
    return {...got, lines:tidy(got.lines)};
  }
  async function fieldTask(target, account, task) {
    const got = await readFor(target, account, task, {op:'tail', ms:12000}, '/crm/field/feed');
    if (!got) return;
    const keep = fit([...got.lines].reverse());            // 装不下就丢最早的几条，最近的一定要在
    await post('/crm/field/feed', {account:account.id, chat:task.chat, lines:got.lines.slice(got.lines.length - keep)});
  }
  async function backfillTask(target, account, task) {
    if (task.op === 'olds') {
      const got = await inPage(target, {op:'olds'}).catch(() => ({state:'starting'}));
      if (got.state !== 'ok' || (await accountOf(got.me))?.id !== account.id) throw Error('account');
      await post('/crm/backfill/olds', {account:account.id, chats:got.chats.map(row => ({...row, ...place(row.phone)}))});
      return;
    }
    const got = await readFor(target, account, task, {op:'deep', after:task.after, skip:task.skip, force:task.force === true, ms:25000}, '/crm/backfill/feed');
    if (!got) return;
    const n = fit(got.lines);
    await post('/crm/backfill/feed', {account:account.id, chat:task.chat, lines:got.lines.slice(0, n), left:got.left + got.lines.length - n,
      coverage:got.coverage, force:task.force === true});
  }
  // 一次一件，地推在前。下一次同步开始就让开；本机服务正在学上一批就等一等
  let studying = null;
  function studyWork(target, account) {
    if (studying) return studying;
    studying = (async () => {
      const stop = Date.now() + 150000;
      let idle = 0;
      while (Date.now() < stop && !syncing) {
        let did = false, wait = false;
        for (const [path, run] of [['/crm/field/next', fieldTask], ['/crm/backfill/next', backfillTask]]) {
          const {task, busy} = await post(path, {account:account.id});
          wait ||= busy === true;
          if (!task) continue;
          if (task.op !== 'olds' && !CHAT.test(task.chat)) return;
          await run(target, account, task);
          did = true;
          break;
        }
        if (did) { idle = 0; continue; }
        if (!wait || ++idle > 30) break;
        await sleep(4000);
      }
    })().catch(err => { if (err?.message !== 'account') report('地推背调和历史补学', err?.message); }).finally(() => { studying = null; });
    return studying;
  }

  // 看板上点了「重新背调」「开始补学」：不等下一次同步，马上开始（正在同步的话，同步完会接着做）
  async function studyNow(target) {
    const account = await accountOf((await inPage(target, {op:'active'})).me);
    if (!account) return {ok:false, error:'没能识别当前 WhatsApp 账号，请刷新 WhatsApp 网页版。'};
    if (!syncing) studyWork(target, account);
    return {ok:true};
  }

  // 初始化：看板交来一位客户，读最近一年、最多 400 条，交给本机服务从头整理
  async function memoryRead(tab, chat, read) {
    const target = {tabId:tab.id, frameIds:[0]};
    const got = await readHistory(target, chat, {since:0, max:Math.min(400, read?.max || 400),
      days:Math.min(365, read?.days || 365), ms:45000});
    if (got.state === 'missing') return {ok:false, error:'WhatsApp 网页版里找不到这个聊天。'};
    if (got.state !== 'ok') return {ok:false, error:got.detail || '请等待 WhatsApp 加载完成。'};
    const account = await accountOf(got.me);
    if (!account) return {ok:false, error:'没能识别当前 WhatsApp 账号，请刷新 WhatsApp 网页版。'};
    // 只有「[图片]」这类标记、没有一句文字的，交给 AI 也整理不出东西
    if (!got.lines.some(l => !/^\[[^\]]{1,6}\]$/.test(l.text.trim()))) {
      return {ok:false, error:got.coverage.unreadable ? '网页版里这位客户的消息还没解密完，请在手机上保持 WhatsApp 联网后再试。' :
        '网页版里读不到这位客户的文字消息（只有图片、语音等或没有聊天记录）。'};
    }
    // read.uses：只补「用车需求」，不从头整理记忆（1.29.0）
    if (read?.uses === true) await post('/crm/uses/feed', {account:account.id, chat, lines:got.lines, coverage:got.coverage});
    else await post('/crm/memory/feed', {account:account.id, chat, mode:'init', lines:got.lines, context:[], coverage:got.coverage});
    return {ok:true, count:got.lines.length, coverage:got.coverage};
  }
  // —— 询盘分析 ——
  // 读一位客户的聊天开头（probe）、新消息（recent）或首次来信那天（ai）
  async function inquiryRead(target, chat, task) {
    const got = await inPage(target, {op:'inquiry', chat, purpose:task.purpose, before:task.before || 0,
      since:task.since || 0, dayStart:task.dayStart || 0, ms:task.ms || 20000});
    if (got.state !== 'ok') return got;
    await withTranscripts([...got.day, ...got.recent]);
    return {...got, day:tidy(got.day), recent:tidy(got.recent)};
  }
  // 同步时：本机服务挑出来的几个聊天，读完交回去（每次最多 6 个，一个一个读，不拖慢 WhatsApp）
  async function inquireOne(target, item, account) {
    const got = await inquiryRead(target, item.chat, item);
    const body = {account:account.id, chat:item.chat, purpose:item.purpose};
    if (got.state === 'missing') body.purpose = 'missing';
    else if (got.state !== 'ok') return;
    else if (item.purpose === 'probe') Object.assign(body, {read:got.read, day:got.day, recent:got.recent});
    else body.recent = [...got.day, ...got.recent];
    await post('/crm/inquiry/feed', body);
  }
  // 历史询盘初始化：看板交来一位客户和要做的事（read 只在本机读；ai 读首次来信那天交给 AI 判断质量）
  async function inquiryJobRead(tab, chat, task) {
    const target = {tabId:tab.id, frameIds:[0]};
    const purpose = task?.purpose === 'ai' ? 'ai' : 'probe';
    const got = await inquiryRead(target, chat, {...task, purpose, ms:30000});
    if (got.state === 'missing') return {ok:false, error:'WhatsApp 网页版里找不到这个聊天。'};
    if (got.state !== 'ok') return {ok:false, error:got.detail || '请等待 WhatsApp 加载完成。'};
    const account = await accountOf(got.me);
    if (!account) return {ok:false, error:'没能识别当前 WhatsApp 账号，请刷新 WhatsApp 网页版。'};
    if (purpose === 'probe') {
      await post('/crm/inquiry/feed', {account:account.id, chat, purpose, job:true, read:got.read, day:got.day,
        recent:got.recent});
      return {ok:true, reason:got.read?.reason || ''};
    }
    if (!got.day.some(l => l.role === 'customer' && !/^\[[^\]]{1,6}\]$/.test(l.text.trim()))) {
      return {ok:false, error:'首次来信那天读不到客户的文字消息，保留规则判断。'};
    }
    await post('/crm/inquiry/feed', {account:account.id, chat, purpose, job:true, day:got.day});
    return {ok:true, count:got.day.length};
  }

  // —— 头像 ——
  function base64(buffer) {
    const bytes = new Uint8Array(buffer);
    let out = '';
    for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(out);
  }
  // 下载头像并缩小：只认 pps.whatsapp.net，不带 cookie；只缩小不放大，模糊的小图不会被拉大
  async function shrink(url, size, quality, maxBytes) {
    const href = new URL(url);
    if (href.protocol !== 'https:' || href.hostname !== 'pps.whatsapp.net') throw Error('host');
    const res = await fetch(href.href, {credentials:'omit', cache:'no-store', redirect:'error',
      referrerPolicy:'no-referrer', signal:AbortSignal.timeout(10000)});
    if (!res.ok) throw Object.assign(Error('HTTP ' + res.status), {status:res.status});
    const blob = await res.blob();
    if (!/^image\/(jpeg|png|webp)$/.test(blob.type) || blob.size > 4e6) throw Error('type');
    const bmp = await createImageBitmap(blob);
    try {
      const scale = Math.min(1, size / Math.max(bmp.width, bmp.height));
      const w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
      const canvas = new OffscreenCanvas(w, h);
      canvas.getContext('2d').drawImage(bmp, 0, 0, w, h);
      for (const q of [quality, quality - 0.12, quality - 0.24]) {
        const out = await canvas.convertToBlob({type:'image/jpeg', quality:q});
        if (out.size <= maxBytes) return base64(await out.arrayBuffer());
      }
      throw Error('size');
    } finally { bmp.close?.(); }
  }
  // 看板交来要看的几位（只有屏幕上看得到、缓存过期或没有的）；large：点开大图时只取这一位的大图
  async function avatarsRead(tab, list, large) {
    const target = {tabId:tab.id, frameIds:[0]};
    const want = new Map(list.map(x => [x.chat, x]));
    const got = await inPage(target, {op:'avatars', chats:[...want.keys()].map(chat => ({chat}))});
    if (got.state !== 'ok') return {ok:false, error:got.detail || '请等待 WhatsApp 加载完成。'};
    const account = await accountOf(got.me);
    if (!account) return {ok:false, error:'没能识别当前 WhatsApp 账号，请刷新 WhatsApp 网页版。'};
    const items = [];
    for (const r of got.items || []) {
      const ask = want.get(r.chat);
      if (!ask || !['ok', 'none', 'fail'].includes(r.state)) continue;     // 找不到聊天、网页版不支持：缓存不动
      if (r.state !== 'ok') { items.push({chat:r.chat, state:r.state}); continue; }
      const tag = /^[\w.:-]{1,64}$/.test(r.tag || '') ? r.tag : '';
      const changed = !ask.have || !tag || tag !== ask.tag;
      if (!large && !changed) { items.push({chat:r.chat, state:'same', tag}); continue; }
      try {
        const item = {chat:r.chat, state:'ok', ...(tag ? {tag} : {})};
        if (changed) item.small = await shrink(r.small, 144, 0.86, 78000);
        if (large) item.large = await shrink(r.large, 640, 0.88, 440000);
        items.push(item);
      } catch (err) {
        items.push({chat:r.chat, state:err.status === 404 ? 'none' : 'fail'});
      }
    }
    const avatars = {};
    for (let i = 0; i < items.length; i += 4) {
      Object.assign(avatars, (await post('/crm/avatars', {account:account.id, items:items.slice(i, i + 4)})).avatars);
    }
    return {ok:true, account:account.id, avatars};
  }

  // 同步没完成时，把原因（不含客户资料）记进本机服务日志，方便排查
  const report = (stage, detail) =>
    post('/crm/status', {error:(stage + '：' + String(detail || '')).slice(0, 200)}).catch(() => {});
  function sync(target) {
    if (syncing) return syncing;
    let more = null, study = null;
    syncing = (async () => {
      const list = await inPage(target, {op:'list', days:90, marks:MARKS}).catch(err => {
        report('读聊天列表', err.message === 'page' ? '页面没有返回结果' : err.message);
        throw err;
      });
      if (list.state !== 'ok') {
        report('读聊天列表', list.state + ' ' + (list.detail || ''));
        return {ok:false, error:list.detail || '请等待 WhatsApp 加载完成。'};
      }
      const account = await accountOf(list.me);
      // 客户最后发的是语音：用已经转好的文字判断
      const voices = list.rows.flatMap(r => r.tail?.texts || []).filter(x => x.voice);
      await withTranscripts(voices);
      for (const x of voices) x.text = x.text.replace(/^\[语音\] /, '');
      const older = Array.isArray(list.older) ? list.older.filter(p => Array.isArray(p) && CHAT.test(p[0])).slice(0, 3000) : [];
      const reply = await post('/crm/sync', {chats:list.rows.map(describe), days:90, older, ...(account ? {account} : {})}).catch(err => {
        if (err.status !== 403) report('上传到本机服务', err.message);
        throw err;
      });
      await chrome.storage.local.set({crmSynced:Date.now()});
      if (account && reply.voice === true) more = account;
      // 只有个人版的本机服务带这两项。标签先读，自动接待马上要用
      if (account && typeof reply.field === 'boolean') {
        try { await scanLabels(target, account); } catch (err) { report('读地推标签', err.message); }
        study = account;
      }
      if (account && Array.isArray(reply.courtesy)) {
        try { await askCourtesy(list.rows, reply.courtesy, account); } catch {}
      }
      const picks = account ? (reply.analyze || []).filter(x => CHAT.test(x?.chat) && Number.isFinite(x.since)) : [];
      for (const item of picks.slice(0, 2)) {
        try { await analyzeOne(target, item, account); } catch (err) { if (err.status === 401) break; }
      }
      // 询盘分析：核对新聊天从哪天开始（只在本机读，不调用 AI）
      const inquire = account ? (reply.inquire || []).filter(x => CHAT.test(x?.chat) &&
        ['probe', 'recent'].includes(x.purpose)) : [];
      for (const item of inquire.slice(0, 6)) {
        try { await inquireOne(target, item, account); } catch {}
      }
      // 历史客户：核对有没有发过自动接待、之后回没回（本机服务记着谁核对过，刷新网页也不会从头来）
      const greet = account ? (reply.greeting || []).filter(id => CHAT.test(id)).slice(0, 40) : [];
      if (greet.length) {
        try {
          const got = await inPage(target, {op:'greeting', chats:greet, marks:MARKS, ms:40000});
          if (got.state === 'ok' && got.items.length) await post('/crm/greeting', {account:account.id, items:got.items});
        } catch (err) { report('核对历史接待', err.message); }
      }
      // 全量重评进行中：只读几位客户的聊天交给本机服务核对（不打开聊天、不标已读），每次最多一分半
      let queue = account ? (reply.evidence || []).filter(id => CHAT.test(id)) : [];
      const stop = Date.now() + 90000, seen = new Set();
      while (queue.length && Date.now() < stop) {
        const chat = queue.shift();
        if (seen.has(chat)) continue;
        seen.add(chat);
        const body = {account:account.id, chat, lines:[], coverage:{}, error:''};
        try {
          const got = await readHistory(target, chat, {since:0, max:200, days:365, ms:15000});
          if (got.state !== 'ok') body.error = got.state === 'missing' ? '网页版里找不到这个聊天' : 'WhatsApp 还在加载';
          else if ((await accountOf(got.me))?.id !== account.id) break;
          else Object.assign(body, {lines:got.lines, coverage:got.coverage});
        } catch { body.error = '读取超时'; }
        try {
          const next = await post('/crm/regrade/feed', body);
          queue.push(...(next.next || []).filter(id => CHAT.test(id)));
        } catch (err) { report('读取重评证据', err.message); break; }
      }
      return {ok:true, count:list.rows.length, partial:list.partial === true};
    })().finally(() => {
      syncing = null;
      if (more) voiceWork(target, more).then(() => { if (study) studyWork(target, study); });
      else if (study) studyWork(target, study);
    });
    return syncing;
  }
  async function whatsappTab() {
    const tabs = await chrome.tabs.query({url:'https://web.whatsapp.com/*'});
    return tabs.sort((a, b) => (b.active - a.active) || ((b.lastAccessed || 0) - (a.lastAccessed || 0)))[0] || null;
  }
  async function withTab(fn) {
    const tab = await whatsappTab();
    if (!tab) return {ok:false, noTab:true, error:'请先打开 WhatsApp 网页版（web.whatsapp.com）并保持登录。'};
    return fn(tab);
  }
  async function openChat(tab, chat) {
    const res = await inPage({tabId:tab.id, frameIds:[0]}, {op:'open', chat});
    await chrome.tabs.update(tab.id, {active:true});
    await chrome.windows.update(tab.windowId, {focused:true}).catch(() => {});
    if (res.state === 'opened') return {ok:true};
    return {ok:false, error:res.state === 'missing' ? 'WhatsApp 里找不到这个聊天，请在左侧搜索客户名字或号码。' :
      res.state === 'starting' ? 'WhatsApp 还在加载，请稍后再点。' : '没能自动打开，请在 WhatsApp 左侧搜索这个客户。'};
  }
  // 打开或切回同一个工作台标签页。target：进哪一页（首页、某位客户的档案或报价）。只改地址里 # 后面的部分，
  // 看板不会重新加载，原来列表的筛选、选中和滚动位置都保留。
  const VIEWS = new Set(['home', 'today', 'quotes', 'revive', 'all', 'field', 'reports']);
  function hashOf(target) {
    const view = VIEWS.has(target?.view) ? target.view : 'home';
    const parts = ['view=' + view];
    if (CHAT.test(target?.chat || '')) parts.push('chat=' + encodeURIComponent(target.chat));
    if (['tasks', 'quotes', 'intent', 'profile', 'field', 'deals'].includes(target?.tab)) parts.push('tab=' + target.tab);
    parts.push('t=' + Date.now().toString(36));
    return '#' + parts.join('&');
  }
  async function openBoard(target) {
    const open = await chrome.tabs.query({url:BOARD + '*'}).catch(() => []);
    const url = BOARD + hashOf(target);
    if (open[0]) {
      await chrome.tabs.update(open[0].id, {active:true, url});
      await chrome.windows.update(open[0].windowId, {focused:true}).catch(() => {});
    } else {
      await chrome.tabs.create({url});
    }
    return {ok:true};
  }

  // —— 聊天侧栏 ——
  async function get(path) {
    const response = await fetch(CRM_SERVER + path, {headers:{'X-V2T':'1'}, cache:'no-store', redirect:'error',
      signal:AbortSignal.timeout(8000)});
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(Error(data.error || 'HTTP ' + response.status), {status:response.status});
    return data;
  }
  // 现在打开的聊天：只认唯一的单聊；账号用自己号码的摘要
  async function activeOf(target) {
    const got = await inPage(target, {op:'active'});
    const account = await accountOf(got.me);
    return {...got, account:account?.id || ''};
  }
  async function card(target, want) {
    const now = await activeOf(target);
    if (now.state !== 'ok') return {ok:true, state:now.state};
    if (!now.account) return {ok:true, state:'account'};
    if (want && want !== now.chat) return {ok:true, state:'moved', chat:now.chat};      // 你已经切到别的聊天
    try {
      const data = await get('/crm/card?chat=' + encodeURIComponent(now.chat) + '&account=' + now.account + (now.live > 0 ? '&live=' + now.live : ''));
      return {ok:true, state:'ok', chat:now.chat, account:now.account, card:data};
    } catch (err) {
      return {ok:false, state:err.status ? 'error' : 'offline', chat:now.chat,
        error:err.status ? err.message : '连不上本机服务，正在重连。没有保存任何内容。'};
    }
  }
  // 看板复制地推建议之前：WhatsApp 里这位客户最后一条消息的时间。账号对不上就不给
  async function lastSeen(tab, chat, account) {
    const got = await inPage({tabId:tab.id, frameIds:[0]}, {op:'last', chat});
    const me = await accountOf(got.me);
    return got.state === 'ok' && me && me.id === account ? {ok:true, live:got.live} : {ok:false, error:'WhatsApp 里没找到这位客户，或者账号不一致。'};
  }
  // 侧栏能做的改动：承诺、对客报价（不含成本）、还价、意向依据、备注、跟进日、本轮已处理、立即识别。内部核算不在其中。
  const SAVES = {
    task:['add', 'done', 'undo', 'confirm', 'reschedule', 'setdate', 'snooze', 'cancel', 'ignore'],
    quote:['add', 'confirm', 'ignore'],
    talk:['add'],
    intent:['ignore', 'restore', 'reviewed'],
  };
  const UPDATE_KEYS = new Set(['note', 'next', 'handled', 'rescore']);
  // 地推客户（1.28.0）：更新建议、标成或取消地推、暂停和恢复联系、核对一条事实。补充事实、关联商机在看板里做
  const FIELD_OPS = {want:['chat', 'full'], mark:['chat', 'on'], pause:['chat', 'why', 'until'], resume:['chat'], fact:['chat', 'rev', 'id', 'do']};
  async function cardSave(target, msg) {
    const chat = msg.chat;
    const now = await activeOf(target);
    // 保存前再核对一次：还是这个账号、这个单聊
    if (now.state !== 'ok' || now.chat !== chat || !now.account || now.account !== msg.account) {
      return {ok:false, error:'聊天已经切换或账号不一致，没有保存。请回到原来的聊天再试。'};
    }
    const body = msg.body && typeof msg.body === 'object' ? msg.body : {};
    try {
      if (msg.kind === 'update') {
        const keys = Object.keys(body);
        if (!keys.length || !keys.every(k => UPDATE_KEYS.has(k))) return {ok:false, error:'不支持的操作。'};
        await post('/crm/update', {chat, ...body});
        if (body.rescore) syncSoon(target);
        return {ok:true};
      }
      if (msg.kind === 'field') {
        const keys = FIELD_OPS[body.op];
        if (!keys || body.op === 'fact' && !['ok', 'no'].includes(body.do)) return {ok:false, error:'不支持的操作。'};
        const req = Object.fromEntries(keys.filter(k => k in body && k !== 'chat').map(k => [k, body[k]]));
        const res = await post('/crm/field/op', {account:now.account, op:body.op, ...req, chat});
        if (body.op === 'want') studyNow(target).catch(() => {});
        return {ok:true, clash:res.clash === true};
      }
      if (!SAVES[msg.kind]?.includes(body.op)) return {ok:false, error:'不支持的操作。'};
      const clean = {...body};
      if (msg.kind === 'quote') {
        // 侧栏只能记对客字段
        const q = clean.quote || {};
        clean.quote = Object.fromEntries(Object.entries(q).filter(([k]) =>
          ['vehicle', 'brand', 'config', 'drive', 'qty', 'currency', 'lines', 'total', 'extras', 'discount', 'terms', 'port',
            'payment', 'lead', 'valid'].includes(k)));
      }
      delete clean.kind;
      const res = await post('/crm/wb', {...clean, kind:msg.kind, chat, account:now.account});
      return {ok:true, item:res.item};
    } catch (err) {
      return {ok:false, error:err.status ? err.message : '连不上本机服务，没有保存。服务恢复后再点一次。'};
    }
  }
  let soon = null;
  function syncSoon(target) {
    clearTimeout(soon);
    soon = setTimeout(() => sync(target).catch(() => {}), 1500);
  }
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg?.type !== 'crm' || sender.id !== chrome.runtime.id) return;
    const fromWhatsApp = sender.origin === 'https://web.whatsapp.com' && sender.frameId === 0 &&
      Number.isInteger(sender.tab?.id);
    const fromBoard = typeof sender.url === 'string' && sender.url.startsWith(BOARD);
    let task;
    if (fromWhatsApp && msg.action === 'sync') {
      task = sync({tabId:sender.tab.id, ...(sender.documentId ? {documentIds:[sender.documentId]} : {frameIds:[0]})});
    } else if (fromWhatsApp && msg.action === 'board') {
      task = openBoard(msg.target);
    } else if (fromWhatsApp && msg.action === 'card') {
      const target = {tabId:sender.tab.id, ...(sender.documentId ? {documentIds:[sender.documentId]} : {frameIds:[0]})};
      task = card(target, typeof msg.chat === 'string' && CHAT.test(msg.chat) ? msg.chat : '');
    } else if (fromWhatsApp && msg.action === 'card-save' && typeof msg.chat === 'string' && CHAT.test(msg.chat)) {
      const target = {tabId:sender.tab.id, ...(sender.documentId ? {documentIds:[sender.documentId]} : {frameIds:[0]})};
      task = cardSave(target, msg);
    } else if (fromBoard && msg.action === 'sync') {
      task = withTab(tab => sync({tabId:tab.id, frameIds:[0]}));
    } else if (fromBoard && msg.action === 'study') {
      task = withTab(tab => studyNow({tabId:tab.id, frameIds:[0]}));
    } else if (fromBoard && msg.action === 'last' && typeof msg.chat === 'string' && CHAT.test(msg.chat)) {
      task = withTab(tab => lastSeen(tab, msg.chat, msg.account));
    } else if (fromBoard && msg.action === 'open' && typeof msg.chat === 'string' && CHAT.test(msg.chat)) {
      task = withTab(tab => openChat(tab, msg.chat));
    } else if (fromBoard && msg.action === 'memory-read' && typeof msg.chat === 'string' && CHAT.test(msg.chat)) {
      task = withTab(tab => memoryRead(tab, msg.chat, msg.read));
    } else if (fromBoard && msg.action === 'inquiry-read' && typeof msg.chat === 'string' && CHAT.test(msg.chat)) {
      task = withTab(tab => inquiryJobRead(tab, msg.chat, msg.task || {}));
    } else if (fromBoard && msg.action === 'avatars' && Array.isArray(msg.chats)) {
      const list = msg.chats.filter(x => CHAT.test(x?.chat)).slice(0, msg.large ? 1 : 12)
        .map(x => ({chat:x.chat, tag:typeof x.tag === 'string' ? x.tag : '', have:x.have === true}));
      task = withTab(tab => avatarsRead(tab, list, msg.large === true));
    } else {
      return;
    }
    task.then(reply, err => reply({ok:false, error:err?.message === 'page' ?
      '请刷新 WhatsApp 网页版后再试。' : '没有完成：' + (err?.message || '请确认 WhatsApp 网页版和本机服务都在运行。')}));
    return true;
  });
})();
