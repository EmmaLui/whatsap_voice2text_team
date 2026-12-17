// 在每条客户来信旁边显示客户发送这条消息时的当地时间（按号码国家区号推算）。
(() => {
  // 区号 → [中文国名, 时区]；横跨多个时区的国家列出主要城市
  const ZONES = {
    '20':['埃及','Africa/Cairo'], '211':['南苏丹','Africa/Juba'], '212':['摩洛哥','Africa/Casablanca'],
    '213':['阿尔及利亚','Africa/Algiers'], '216':['突尼斯','Africa/Tunis'], '218':['利比亚','Africa/Tripoli'],
    '220':['冈比亚','Africa/Banjul'], '221':['塞内加尔','Africa/Dakar'], '222':['毛里塔尼亚','Africa/Nouakchott'],
    '223':['马里','Africa/Bamako'], '224':['几内亚','Africa/Conakry'], '225':['科特迪瓦','Africa/Abidjan'],
    '226':['布基纳法索','Africa/Ouagadougou'], '227':['尼日尔','Africa/Niamey'], '228':['多哥','Africa/Lome'],
    '229':['贝宁','Africa/Porto-Novo'], '230':['毛里求斯','Indian/Mauritius'], '231':['利比里亚','Africa/Monrovia'],
    '232':['塞拉利昂','Africa/Freetown'], '233':['加纳','Africa/Accra'], '234':['尼日利亚','Africa/Lagos'],
    '235':['乍得','Africa/Ndjamena'], '236':['中非','Africa/Bangui'], '237':['喀麦隆','Africa/Douala'],
    '238':['佛得角','Atlantic/Cape_Verde'], '239':['圣多美','Africa/Sao_Tome'], '240':['赤道几内亚','Africa/Malabo'],
    '241':['加蓬','Africa/Libreville'], '242':['刚果（布）','Africa/Brazzaville'],
    '243':[['金沙萨','Africa/Kinshasa'],['卢本巴希','Africa/Lubumbashi']],
    '244':['安哥拉','Africa/Luanda'], '245':['几内亚比绍','Africa/Bissau'], '248':['塞舌尔','Indian/Mahe'],
    '249':['苏丹','Africa/Khartoum'], '250':['卢旺达','Africa/Kigali'], '251':['埃塞俄比亚','Africa/Addis_Ababa'],
    '252':['索马里','Africa/Mogadishu'], '253':['吉布提','Africa/Djibouti'], '254':['肯尼亚','Africa/Nairobi'],
    '255':['坦桑尼亚','Africa/Dar_es_Salaam'], '256':['乌干达','Africa/Kampala'], '257':['布隆迪','Africa/Bujumbura'],
    '258':['莫桑比克','Africa/Maputo'], '260':['赞比亚','Africa/Lusaka'], '261':['马达加斯加','Indian/Antananarivo'],
    '262':['留尼汪','Indian/Reunion'], '263':['津巴布韦','Africa/Harare'], '264':['纳米比亚','Africa/Windhoek'],
    '265':['马拉维','Africa/Blantyre'], '266':['莱索托','Africa/Maseru'], '267':['博茨瓦纳','Africa/Gaborone'],
    '268':['斯威士兰','Africa/Mbabane'], '269':['科摩罗','Indian/Comoro'], '27':['南非','Africa/Johannesburg'],
    '291':['厄立特里亚','Africa/Asmara'],
    '971':['阿联酋','Asia/Dubai'], '966':['沙特','Asia/Riyadh'], '968':['阿曼','Asia/Muscat'], '974':['卡塔尔','Asia/Qatar'],
    '965':['科威特','Asia/Kuwait'], '973':['巴林','Asia/Bahrain'], '964':['伊拉克','Asia/Baghdad'],
    '963':['叙利亚','Asia/Damascus'], '962':['约旦','Asia/Amman'], '961':['黎巴嫩','Asia/Beirut'],
    '967':['也门','Asia/Aden'], '98':['伊朗','Asia/Tehran'], '90':['土耳其','Europe/Istanbul'],
    '92':['巴基斯坦','Asia/Karachi'], '91':['印度','Asia/Kolkata'], '880':['孟加拉','Asia/Dhaka'],
    '94':['斯里兰卡','Asia/Colombo'], '977':['尼泊尔','Asia/Kathmandu'], '93':['阿富汗','Asia/Kabul'],
    '95':['缅甸','Asia/Yangon'], '84':['越南','Asia/Ho_Chi_Minh'], '66':['泰国','Asia/Bangkok'],
    '855':['柬埔寨','Asia/Phnom_Penh'], '856':['老挝','Asia/Vientiane'], '63':['菲律宾','Asia/Manila'],
    '60':['马来西亚','Asia/Kuala_Lumpur'], '65':['新加坡','Asia/Singapore'], '62':['印尼（雅加达）','Asia/Jakarta'],
    '86':['中国','Asia/Shanghai'], '852':['香港','Asia/Hong_Kong'], '853':['澳门','Asia/Macau'], '886':['台湾','Asia/Taipei'],
    '82':['韩国','Asia/Seoul'], '81':['日本','Asia/Tokyo'], '976':['蒙古','Asia/Ulaanbaatar'],
    '998':['乌兹别克斯坦','Asia/Tashkent'], '996':['吉尔吉斯斯坦','Asia/Bishkek'], '992':['塔吉克斯坦','Asia/Dushanbe'],
    '993':['土库曼斯坦','Asia/Ashgabat'], '994':['阿塞拜疆','Asia/Baku'], '995':['格鲁吉亚','Asia/Tbilisi'],
    '374':['亚美尼亚','Asia/Yerevan'], '44':['英国','Europe/London'], '33':['法国','Europe/Paris'],
    '49':['德国','Europe/Berlin'], '39':['意大利','Europe/Rome'], '34':['西班牙','Europe/Madrid'],
    '351':['葡萄牙','Europe/Lisbon'], '32':['比利时','Europe/Brussels'], '31':['荷兰','Europe/Amsterdam'],
    '41':['瑞士','Europe/Zurich'], '48':['波兰','Europe/Warsaw'], '380':['乌克兰','Europe/Kyiv'],
    '52':['墨西哥（墨西哥城）','America/Mexico_City'], '55':['巴西（圣保罗）','America/Sao_Paulo'],
    '57':['哥伦比亚','America/Bogota'], '51':['秘鲁','America/Lima'], '56':['智利','America/Santiago'],
    '54':['阿根廷','America/Argentina/Buenos_Aires'], '58':['委内瑞拉','America/Caracas'],
    '593':['厄瓜多尔','America/Guayaquil'], '591':['玻利维亚','America/La_Paz'], '595':['巴拉圭','America/Asuncion'],
    '598':['乌拉圭','America/Montevideo'], '509':['海地','America/Port-au-Prince'], '64':['新西兰','Pacific/Auckland'],
  };

  function regionOf(digits) {
    for (const n of [3, 2, 1]) {
      const entry = ZONES[digits.slice(0, n)];
      if (entry) return Array.isArray(entry[0]) ? entry : [entry];
    }
    return null;
  }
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

  // 当地发送时间文字，例如「当地 08:28」；刚果（金）两个时区「当地 07:28/08:28」
  function label(seconds) {
    const at = new Date(seconds * 1000);
    const night = region.some(([, z]) => { const h = hourOf(z, at); return h >= 22 || h < 7; });
    const text = (night ? '🌙 ' : '') + '当地 ' + region.map(([, z]) => hm(z, at)).join('/');
    const now = new Date();
    const where = region.map(([name, z]) => name + ' 现在 ' + hm(z, now)).join('，');
    const hint = '客户发这条消息时的当地时间（按号码区号推算，' + diffText(offset(region[0][1], now)) +
      '）。' + where + '。' + (night ? '发送时对方那边是夜里。' : '');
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

  const incoming = row => !row.dataset.id.startsWith('true_') && !row.matches('.message-out') &&
    !row.querySelector('.message-out,[data-icon="tail-out"]');
  function rows() {
    return [...document.querySelectorAll('#main [data-id]')].filter(r => !r.parentElement?.closest('[data-id]') && incoming(r));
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
      const {text, hint, night} = label(t);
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
      window.removeEventListener('message', listener);
      for (const one of missing) {
        pending.delete(one);
        let t = got?.[one];
        // 网页版回答了就以它为准：没给时间的是自己发的消息，不显示。
        // 只有完全没回答时，才对明确是对方来信（.message-in）的文字消息用备用解析。
        if (!Number.isFinite(t)) {
          const row = got ? null : document.querySelector('#main [data-id="' + CSS.escape(one) + '"]');
          t = row && (row.matches('.message-in') || row.querySelector('.message-in')) ? fromPlainText(row) : 0;
        }
        times.set(one, t || 0);
      }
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
