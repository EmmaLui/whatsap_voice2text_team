// 询盘分析的「投放洞察」和《元启重卡｜广告询盘分析日报》（1.21.0）。不碰页面，方便测试。
// 只用手上真有的数，本机按下面写明的固定规则算，不调用 AI：
// - 样本门槛：近 7 天少于 8 位的国家不说「量高」；少于 5 位只描述、不下结论，更不建议停投。
// - 建议优先看近 7 天、近 30 天（「今天」只算到昨天为止的完整日子），单日波动只作提示。
// - 没有广告花费时不出现成本、ROI、点击率、转化率、预算比例；有了也只按「日期 × 国家」算，不评价具体广告。
// - 客户需求只用客户自己说的（客户记忆里客户原话 / 人工确认的字段、首日质量的依据），不把我方推荐当成客户需求。
(() => {
  const CRM = globalThis.CRM = globalThis.CRM || {};
  const I = CRM.inq;
  const SAMPLE = 5, ENOUGH = 8;
  const {fmtRate, rate} = I;
  const pct = r => r === null || r === undefined ? '—' : Math.round(r * 100) + '%';

  // —— 车型、品牌（英语、法语、斯瓦希里语、中文）——
  const CLASSES = [
    ['tractor', '牵引车', /tractor|prime\s?mover|truck\s?head|\bhorse\b|tracteur|t[eê]te\s+de\s+tracteur|trekta|牵引|车头/i],
    ['dump', '自卸车', /dump|tipper|\btipa\b|benne|自卸|翻斗/i],
    ['trailer', '半挂车', /trailer|remorque|low[\s-]?bed|semi[\s-]?trailer|半挂|挂车/i],
    ['cargo', '载货车', /cargo|\blorr(?:y|ies)\b|box\s?truck|flat\s?bed|stake|camion\s+plateau|载货|货车/i],
    ['mixer', '搅拌车', /mixer|b[ée]tonni[eè]re|搅拌/i],
    ['tanker', '罐车', /tanker|tank\s?truck|citerne|油罐|水罐|罐车/i],
    ['bus', '客车', /\bbus(?:es)?\b|coach|autobus|客车/i],
    ['machine', '工程机械', /excavator|loader|crane|grader|bulldozer|挖掘|装载机|吊车/i],
  ];
  const CLASS_TEXT = Object.fromEntries(CLASSES.map(([k, t]) => [k, t]));
  const BRANDS = [
    ['HOWO', /howo|sinotruk|sino\s?truk|豪沃|重汽/i], ['SITRAK', /sitrak|汕德卡|\bc7h\b|\bt7h\b/i],
    ['SHACMAN', /shacman|shaanxi|陕汽|德龙|\b[xfhm]3000\b|\bx[56]000\b/i], ['FAW', /\bfaw\b|jiefang|解放/i],
    ['Dongfeng', /dongfeng|东风/i], ['Foton', /foton|auman|福田/i], ['Beiben', /beiben|北奔/i],
    ['奔驰', /mercedes|\bbenz\b|actros/i], ['斯堪尼亚', /scania/i], ['沃尔沃', /volvo/i], ['MAN', /\bman\s?tg[asx]\b/i],
    ['五十铃', /isuzu/i], ['日野', /\bhino\b/i],
  ];
  const USED = /\bused\b|second[\s-]?hand|refurb|occasion|二手|翻新|mitumba/i;
  const DRIVE = /\b([468])\s?[x×*]\s?([24])\b/i;
  const HP = /\b(\d{3})\s?(?:hp|ps|cv|ch)\b|(\d{3})\s?马力/i;
  function vehicleOf(text) {
    const s = String(text || '');
    const drive = s.match(DRIVE);
    const hp = s.match(HP);
    return {
      classes:CLASSES.filter(([, , rx]) => rx.test(s)).map(([k]) => k),
      brands:BRANDS.filter(([, rx]) => rx.test(s)).map(([k]) => k),
      used:USED.test(s), drive:drive ? drive[1] + 'x' + drive[2] : '', hp:hp ? (hp[1] || hp[2]) + 'hp' : '',
    };
  }
  // 客户关注点：首日质量的依据类别（本机服务第二步会给出首日提到的全部类别 cats）
  const CONCERN = {price:'价格', price_general:'价格', negotiate:'还价 / 折扣', config:'配置参数', model:'具体品牌型号',
    shipping:'运费 / 港口 / 清关', payment:'付款方式 / 贷款', quantity:'采购数量', video:'视频看车', delivery:'交期',
    plan:'采购计划 / 预算', poster:'选了海报车型'};
  const pickOf = rec => {
    if (Number.isInteger(rec.pick) && rec.pick > 0) return rec.pick;
    for (const q of [rec.first, rec.now]) {
      if (q?.cat !== 'poster') continue;
      const m = String(q.reason || '').match(/(\d{1,2})\s*号/);
      if (m) return Number(m[1]);
    }
    return 0;
  };
  const bump = (map, key, n = 1) => { if (key) map.set(key, (map.get(key) || 0) + n); };
  const top = (map, n = 99) => [...map.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]), 'zh')).slice(0, n);

  // 一位客户提到了什么（页面上点需求条筛明细也用这个）
  function tagsOf(rec, row) {
    const f = row?.ai?.fields || {};
    // 只发了广告预填话术的客户：首日依据就是那句广告话，里面的车型、价格不算客户需求（之后自己说的照算）
    const prefill = (rec.eng || I.engageOf(rec)) === 'prefill';
    const quals = prefill ? [rec.now].filter(q => q && q.t && q.t !== rec.first?.t) : [rec.first, rec.now];
    const reasons = quals.filter(q => q && q.reason).map(q => q.reason).join(' ');
    const v = vehicleOf([f.vehicle, f.brand, reasons].filter(Boolean).join(' '));
    const cats = new Set(Array.isArray(rec.cats) ? rec.cats : [rec.first?.cat, rec.now?.cat].filter(Boolean));
    if (f.port) cats.add('shipping');
    if (f.budget) cats.add('plan');
    const concerns = [...new Set([...cats].map(c => CONCERN[c]).filter(Boolean))];
    const qty = !!f.quantity || cats.has('quantity'), budget = !!f.budget, plan = !!f.timing || cats.has('plan');
    const classes = v.classes.map(k => CLASS_TEXT[k]);
    const model = v.classes.length || v.brands.length ? [v.brands[0], classes[0] || '', v.drive || v.hp].filter(Boolean).join(' · ') : '';
    return {classes, brands:v.brands, model, used:v.used, pick:pickOf(rec), concerns, qty, budget, plan, port:f.port || ''};
  }
  // 一批新增客户想要什么。每位客户每一类只算一次
  function demand(list, rowsById) {
    const out = {customers:list.length, withData:0, classes:new Map(), brands:new Map(), models:new Map(), picks:new Map(),
      concerns:new Map(), used:0, intent:{any:0, qty:0, budget:0, plan:0}, dest:new Map(), byCountry:new Map()};
    for (const rec of list) {
      const g = tagsOf(rec, rowsById?.get?.(rec.chat));
      const v = {classes:g.classes, brands:g.brands, used:g.used};
      const {concerns, pick, qty, budget, plan} = g;
      for (const k of v.classes) bump(out.classes, k);
      for (const b of v.brands) bump(out.brands, b);
      bump(out.models, g.model);
      if (v.used) out.used++;
      if (pick) bump(out.picks, pick);
      for (const c of concerns) bump(out.concerns, c);
      if (qty) out.intent.qty++;
      if (budget) out.intent.budget++;
      if (plan) out.intent.plan++;
      if (qty || budget || plan) out.intent.any++;
      bump(out.dest, g.port);
      const has = v.classes.length || v.brands.length || pick || concerns.length || qty || budget || plan;
      if (has) out.withData++;
      const iso = rec.iso || '';
      if (!out.byCountry.has(iso)) out.byCountry.set(iso, {n:0, classes:new Map(), brands:new Map(), concerns:new Map(), used:0, withData:0});
      const c = out.byCountry.get(iso);
      c.n++;
      if (has) c.withData++;
      if (v.used) c.used++;
      for (const k of v.classes) bump(c.classes, k);
      for (const b of v.brands) bump(c.brands, b);
      for (const x of concerns) bump(c.concerns, x);
    }
    out.missing = out.customers - out.withData;
    return out;
  }

  // —— 时间窗口：「今天」只算到昨天（完整日子），免得拿半天和整天比 ——
  function windowsOf(recs, range, coverage) {
    const end = range.partial ? I.addDays(range.to, -1) : range.to;
    const mk = (a, b) => {
      const r = {key:'w', from:I.addDays(end, a), to:I.addDays(end, b), cutoff:I.DAY};
      r.days = I.daysBetween(r.from, r.to);
      return {range:r, sum:I.summarize(recs, r), cov:I.coverageOf(r, coverage)};
    };
    return {end, d7:mk(-6, 0), p7:mk(-13, -7), q7:mk(-20, -14), d30:mk(-29, 0), p30:mk(-59, -30)};
  }
  const flagOf = iso => /^[A-Z]{2}$/.test(iso || '') ? String.fromCodePoint(...[...iso].map(c => 0x1F1A5 + c.charCodeAt(0))) : '🌐';
  const lowShare = s => s.new ? (s.shallow + s.prefill) / s.new : null;

  // 一个国家落在哪一类建议（每个国家只进一类）：🔴 排查 > 🟠 优化 > 🟢 加投 > 🟡 观察
  function judgeCountry(c, base) {
    const d7 = c.w.d7, p7 = c.w.p7, q7 = c.w.q7, d30 = c.w.d30;
    const n7 = d7.new, np7 = p7.new, n30 = d30.new;
    const h7 = d7.highRate, h30 = d30.highRate;
    const covOk = c.cov.d7 && c.cov.p7;
    const say = (tone, kind, found, why, act) => ({tone, kind, iso:c.iso, zh:c.zh, flag:c.flag, found, why, act});
    if (covOk && np7 >= ENOUGH && n7 <= np7 * 0.5) {
      return say('red', 'drop', '近 7 天新增 ' + n7 + ' 位，比前 7 天（' + np7 + ' 位）少 ' + pct((np7 - n7) / np7) + '。',
        '可能是这个国家的广告预算或排期变了、广告被拒、受众疲劳；也可能是 WhatsApp 网页版没开，同步缺了。',
        '先核对广告后台这个国家的投放状态和花费，再确认看板数据完整。');
    }
    if (c.cov.q7 && covOk && n7 >= SAMPLE && np7 >= SAMPLE && q7.new >= SAMPLE && h7 < p7.highRate && p7.highRate < q7.highRate &&
      q7.highRate - h7 >= 0.1) {
      return say('red', 'decline', '高质量率连续三周下降：' + fmtRate(q7.highRate) + ' → ' + fmtRate(p7.highRate) + ' → ' + fmtRate(h7) +
        '（每周新增 ' + q7.new + ' / ' + np7 + ' / ' + n7 + ' 位）。',
        '素材疲劳或受众被放宽，吸引来的客户需求越来越笼统。', '换一批车型实拍素材，检查受众设置有没有被放宽。');
    }
    if (n7 >= ENOUGH) {
      const low = lowShare(d7);
      if ((base.h7 !== null && h7 < base.h7 * 0.6) || h7 < 0.1 || low >= 0.5) {
        const prefillHeavy = d7.prefill >= d7.shallow && d7.prefill > 0;
        return say('orange', 'fix', '近 7 天新增 ' + n7 + ' 位，高质量只有 ' + d7.high + ' 位（' + fmtRate(h7) + '，整体 ' + fmtRate(base.h7) +
          '）；浅层和只发广告话术的共 ' + (d7.shallow + d7.prefill) + ' 位（' + pct(low) + '）。',
          prefillHeavy ? '不少客户点广告后只发了自带的那句话，没有继续说需求。' : '素材吸引了点击，但客户需求不明确，受众可能偏宽。',
          '测试更具体的车型、价格区间或实拍素材；在开场问候里引导客户说车型和数量；可以试着收窄受众。先不减预算，观察 3–7 天。');
      }
      if (h7 >= Math.max(base.h7 ?? 0, 0.2) && !(np7 >= ENOUGH && n7 < np7 * 0.6)) {
        return say('green', 'grow', '近 7 天新增 ' + n7 + ' 位，高质量 ' + d7.high + ' 位（' + fmtRate(h7) + '，整体 ' + fmtRate(base.h7) +
          '）；近 30 天 ' + n30 + ' 位。', '广告受众和需求对得上，客户主动问具体车型、价格或运费。',
          '保持现有素材和受众，可以评估小幅加投；加投后看高质量率能不能保持在 ' + fmtRate(Math.max(0.2, (base.h7 ?? 0.2))) +
          ' 以上（预算以广告后台的花费数据为准）。');
      }
    }
    if (n30 >= 3 && d30.high >= 2 && h30 >= Math.max(base.h30 ?? 0, 0.3) && n7 < ENOUGH) {
      return say('yellow', 'potential', '近 30 天新增 ' + n30 + ' 位，其中高质量 ' + d30.high + ' 位（' + fmtRate(h30) + '），量还少。',
        '需求明确，但量少，可能是预算或覆盖不够。', '保持投放、继续积累，到 ' + ENOUGH + ' 位以上再判断；可以小预算单独测试这个国家。');
    }
    if (n7 || n30) {
      return say('yellow', 'watch', '近 7 天新增 ' + n7 + ' 位（近 30 天 ' + n30 + ' 位），' +
        (n7 >= ENOUGH ? '高质量率 ' + fmtRate(h7) + '，和整体差不多。' : '样本少于 ' + ENOUGH + ' 位，仅供参考。'),
        n7 >= ENOUGH ? '表现平稳，没有明显信号。' : '样本少，单日波动大。', '保持现状，不据此停投，继续观察。');
    }
    return null;
  }

  // 素材建议：某个国家近 30 天提到最多的车型类别（至少 3 位、占提到车型的 40% 以上）
  const CREATIVE = {
    '自卸车':'自卸车实拍视频、满载 / 载重能力展示、矿区或工地运输场景', '牵引车':'牵引车长途运输场景、马力和油耗、驾驶室实拍',
    '半挂车':'半挂车装载展示、轴数和承重、牵引车 + 半挂整套方案', '载货车':'载货车货箱尺寸、城际配送场景',
    '搅拌车':'搅拌车工地作业实拍、罐体容量', '罐车':'罐车容量、材质和安全配置', '客车':'客车内饰和座位数实拍',
    '工程机械':'工程机械作业实拍、配套重卡方案',
  };

  // —— 汇总：给页面的洞察带、日报、AI 深度分析共用 ——
  // input: {records（已 norm，1.22.2 起页面只传广告客户）, rowsById, range, now, coverage, src（'' = 全部广告）, iso, calls, pending, spend,
  //   others（这段时间没算进来的非广告客户：自然询盘含地推、来源未确认、仅来电、主动开发）}
  function analyze(input) {
    const {records, rowsById, range, now, coverage = {}} = input;
    const src = input.src || '', iso = input.iso || '';
    const scoped = I.scope(records, {src, iso});
    const allCh = I.scope(records, {iso});
    const prior = I.priorOf(range);
    const cur = I.summarize(scoped, range), prev = I.summarize(scoped, prior);
    const all = I.summarize(allCh, range), allPrev = I.summarize(allCh, prior);
    const cov = I.coverageOf(range, coverage), pcov = I.coverageOf(prior, coverage);
    const cmpOk = cov.complete && pcov.complete;
    const w = windowsOf(scoped, range, coverage);
    const base = {h7:w.d7.sum.total.highRate, h30:w.d30.sum.total.highRate};
    const rank = I.ranking(cur, 'new');
    const isos = new Set([...rank.africa, ...rank.other].map(c => c.iso));
    for (const k of w.d7.sum.countries.keys()) if (w.d7.sum.countries.get(k).new) isos.add(k);
    const zero = {new:0, high:0, normal:0, shallow:0, pending:0, effective:0, real:0, prefill:0, none:0, unknown:0, up:0,
      calls:0, effRate:null, highRate:null, list:[]};
    const countries = [...isos].map(k => {
      const g = I.geoOf(k);
      const get = s => s.countries.get(k) || zero;
      const c = {iso:k, zh:g.zh, en:g.en, africa:g.africa, flag:flagOf(k), cur:get(cur), prev:get(prev),
        w:{d7:get(w.d7.sum), p7:get(w.p7.sum), q7:get(w.q7.sum), d30:get(w.d30.sum), p30:get(w.p30.sum)},
        cov:{d7:w.d7.cov.complete, p7:w.p7.cov.complete, q7:w.q7.cov.complete}};
      c.dem = demand(c.w.d30.list.length ? c.w.d30.list : c.cur.list, rowsById);
      c.trend7 = I.daysBetween(I.addDays(range.to, -6), range.to).map(day => {
        const ok = coverage[day]?.complete || coverage[day]?.partial;
        if (!ok) return {day, v:null};
        return {day, v:scoped.filter(r => r.type === 'inquiry' && (r.iso || '') === k && r.day === day &&
          I.within(r, {from:day, to:day, cutoff:day === range.today ? range.cutoff : I.DAY})).length};
      });
      c.verdict = judgeCountry(c, base);
      return c;
    }).sort((a, b) => b.cur.new - a.cur.new || b.w.d7.new - a.w.d7.new || b.cur.high - a.cur.high || a.zh.localeCompare(b.zh, 'zh'));

    const dem = demand(cur.total.list, rowsById);
    const dem30 = demand(w.d30.sum.total.list, rowsById);
    const local = I.heat(w.d30.sum.total.list, 'local');
    const recs = {green:[], yellow:[], orange:[], red:[]};
    for (const c of countries) if (c.verdict) recs[c.verdict.tone].push(c.verdict);
    // 数据本身的问题也放进 🔴
    if (!cov.complete) recs.red.unshift({tone:'red', kind:'data', zh:'数据', flag:'⚠️', found:cov.incomplete.length + ' 天的聊天还没核对完首次来信日期。',
      why:'数字可能偏少。', act:'打开 WhatsApp 网页版让看板同步；更早的点「初始化历史询盘」。'});
    if (cur.total.pending >= 3 && cur.total.pending / Math.max(1, cur.total.new) >= 0.3) {
      recs.red.push({tone:'red', kind:'pending', zh:'待分析', flag:'⚠️', found:'待分析 ' + cur.total.pending + ' 位（占新增 ' +
        pct(cur.total.pending / cur.total.new) + '），质量还判断不了。', why:'只发了图片或语音，或者还没分析。',
        act:'看一下这些客户的聊天；开着「AI 记忆分析」时会自动补上。'});
    }
    // 来源未确认的客户不在广告统计里；多了说明广告询盘可能被算少了
    const unknownSrc = input.others?.unknown || 0;
    if (!src || src === 'fb') {
      const base = all.total.new + unknownSrc;
      if (unknownSrc >= 3 && unknownSrc / Math.max(1, base) >= 0.2) {
        recs.red.push({tone:'red', kind:'source', zh:'来源', flag:'⚠️', found:'来源未确认 ' + unknownSrc + ' 位（广告客户加上它们共 ' + base +
          ' 位，占 ' + pct(unknownSrc / base) + '），没算进广告数据。', why:'没读到第一条来信上的广告标记（待核实或旧数据）。',
          act:'广告询盘可能偏少；核对这些客户是不是点广告进来的。'});
      }
    }
    const adEng = w.d7.sum.total.real + w.d7.sum.total.prefill;
    const prefillShare = adEng ? w.d7.sum.total.prefill / adEng : null;
    const creative = [];
    if (adEng >= ENOUGH && prefillShare >= 0.5) {
      creative.push({text:'在开场问候或广告预填消息里直接问「要什么车、几台、到哪个港」', basis:'近 7 天能分清的客户里，' +
        pct(prefillShare) + ' 只发了广告自带的那句话（' + w.d7.sum.total.prefill + ' / ' + adEng + ' 位）'});
    }
    for (const c of countries) {
      const [name, n] = top(c.dem.classes, 1)[0] || [];
      const mentioned = [...c.dem.classes.values()].reduce((a, b) => a + b, 0);
      if (name && n >= 3 && n / mentioned >= 0.4 && CREATIVE[name]) {
        creative.push({text:c.zh + '：测试' + CREATIVE[name], basis:'近 30 天' + c.zh + ' ' + n + ' 位客户提到' + name + '（占提到车型的 ' + pct(n / mentioned) + '）'});
      }
      if (c.dem.used >= 3 && c.dem.used / Math.max(1, c.dem.n) >= 0.4) {
        creative.push({text:c.zh + '：测试翻新前后对比、实车检测视频', basis:'近 30 天' + c.zh + ' ' + c.dem.used + ' 位客户问二手 / 翻新车'});
      }
    }
    const [topConcern, tcN] = top(dem30.concerns, 1)[0] || [];
    if (topConcern === '价格' && tcN >= 5) creative.push({text:'素材或问候里给出价格区间和付款方式说明', basis:'近 30 天 ' + tcN + ' 位客户首日就问价格'});
    if (topConcern === '运费 / 港口 / 清关' && tcN >= 5) creative.push({text:'加一条到港价（CIF / CFR）和清关流程说明的素材', basis:'近 30 天 ' + tcN + ' 位客户问运费或港口'});
    const vehicle = top(dem30.models, 3).filter(([, n]) => n >= 2).map(([name, n]) => ({text:'重点推 ' + name, basis:'近 30 天 ' + n + ' 位客户提到'}));
    let timing;
    if (local.counted >= 20) {
      const win3 = arr => {
        let best = 0, at = 0;
        for (let h = 0; h < 24; h++) { const s = arr[h] + arr[(h + 1) % 24] + arr[(h + 2) % 24]; if (s > best) { best = s; at = h; } }
        return {at, n:best};
      };
      const a = win3(local.hours.map(x => x.all)), b = win3(local.hours.map(x => x.high));
      const hh = h => String(h % 24).padStart(2, '0') + ':00';
      timing = {ok:true, text:'近 30 天客户当地 ' + hh(a.at) + '–' + hh(a.at + 3) + ' 来信最多（' + a.n + ' 位，占 ' + pct(a.n / local.counted) + '）' +
        (b.n >= 3 ? '，高质量询盘集中在 ' + hh(b.at) + '–' + hh(b.at + 3) + '（' + b.n + ' 位）' : '') + '。',
        act:'可以测试在这段时间加强广告排期，用广告后台的分时数据验证。'};
    } else {
      timing = {ok:false, text:'近 30 天能确定当地时间的样本只有 ' + local.counted + ' 位，不足 20 位，暂不建议调整投放时间。', act:''};
    }
    const watch = [];
    for (const r of [...recs.red, ...recs.orange].filter(r => r.iso !== undefined).slice(0, 3)) {
      const c = countries.find(x => x.iso === r.iso);
      if (!c) continue;
      watch.push(r.kind === 'drop' ? c.zh + '：每天新增能否回到近 30 天日均（' + (c.w.d30.new / 30).toFixed(1) + ' 位）' :
        c.zh + '：高质量率能否回到 ' + fmtRate(Math.max(0.2, base.h7 ?? 0.2)) + ' 以上');
    }
    for (const r of recs.green.slice(0, 2)) watch.push(r.zh + '：高质量率是否保持（近 7 天 ' + fmtRate(countries.find(c => c.iso === r.iso)?.w.d7.highRate ?? null) + '）');
    if (cur.total.pending) watch.push(cur.total.pending + ' 位待分析客户的询盘质量');
    if (adEng) watch.push('广告客户里实质互动的占比（近 7 天 ' + pct(1 - prefillShare) + '）');

    return {range, prior, now, src, iso, scoped, cur, prev, all, allPrev, cov, pcov, cmpOk, w, base, countries, others:input.others || null,
      dem, dem30, local, recs, creative, vehicle, timing, watch, calls:input.calls || {}, pending:input.pending || {},
      spend:costs(input.spend, records, range, iso)};
  }

  // —— 广告花费（手动录入 / CSV 导入）：只按「日期 × 国家」算单个询盘成本；广告系列只显示花费 ——
  function costs(spend, records, range, iso) {
    const rows = (Array.isArray(spend) ? spend : []).filter(x => x && I.validDay(x.date) && x.date >= range.from && x.date <= range.to &&
      Number.isFinite(Number(x.spend)) && Number(x.spend) >= 0 && (!iso || x.iso === iso));
    if (!rows.length) return null;
    // 只和「有花费记录的那几天」的 Facebook 广告询盘比，没录花费的日子不摊进来
    const fbAll = I.scope(records, {src:'fb', iso});
    const fbOn = (days, k) => I.summarize(fbAll.filter(r => days.has(r.day) && (!k || (r.iso || '') === k)), range).total;
    const isoDays = new Map();
    for (const x of rows) if (x.iso) { if (!isoDays.has(x.iso)) isoDays.set(x.iso, new Set()); isoDays.get(x.iso).add(x.date); }
    const total = rows.reduce((n, x) => n + Number(x.spend), 0);
    const currency = rows[0].currency || 'USD';
    const byIso = new Map(), byCampaign = new Map();
    for (const x of rows) { if (x.iso) bump(byIso, x.iso, Number(x.spend)); if (x.campaign) bump(byCampaign, x.campaign, Number(x.spend)); }
    const each = (money, s) => ({spend:money, new:s.new, effective:s.effective, high:s.high,
      perNew:s.new ? money / s.new : null, perEff:s.effective ? money / s.effective : null, perHigh:s.high ? money / s.high : null});
    // 国家级花费只和同一国家、同一时段的 Facebook 广告询盘比；没写国家的花费只进总数
    const countries = [...byIso.entries()].map(([k, money]) => ({iso:k, zh:I.geoOf(k).zh, ...each(money, fbOn(isoDays.get(k), k))}));
    const allDays = new Set(rows.map(x => x.date));
    return {currency, days:allDays.size, total:each(total, fbOn(allDays, '')), countries, campaigns:top(byCampaign).map(([name, money]) => ({name, spend:money}))};
  }
  const money = (v, cur) => v === null || v === undefined ? '—' : (cur === 'USD' ? '$' : cur + ' ') + (Math.round(v * 100) / 100).toLocaleString('en-US');

  // —— 日报：一组「块」，页面、纯文本、长图都从这里画 ——
  const KIND = {today:'日报', yesterday:'日报', d7:'周报', d30:'月报'};
  function periodText(A) {
    const r = A.range;
    const cn = day => Number(day.slice(5, 7)) + '月' + Number(day.slice(8, 10)) + '日';
    const ymd = day => day.slice(0, 4) + '年' + day.slice(5, 7) + '月' + day.slice(8, 10) + '日';
    if (r.from === r.to) {
      return {date:ymd(r.to), time:'00:00—' + (r.partial ? I.bjTime(A.now) : '24:00') + '（北京时间）'};
    }
    return {date:ymd(r.from) + '—' + ymd(r.to), time:cn(r.from) + ' 00:00—' + cn(r.to) + ' ' + (r.partial ? I.bjTime(A.now) : '24:00') + '（北京时间）'};
  }
  const scopeName = src => src ? I.SOURCE_TEXT[src] : '全部广告';
  function report(A, opts = {}) {
    const kind = opts.kind || 'today';
    const t = A.cur.total, p = A.prev.total, a = A.all.total;
    const per = periodText(A);
    const label = A.range.key === 'today' ? '今日' : A.range.key === 'yesterday' ? '昨日' : A.range.label;
    const cmpLabel = A.range.key === 'today' ? '较昨日同时段' : A.range.key === 'yesterday' ? '较前一天' : '较上一时段';
    const blocks = [];
    blocks.push({t:'head', title:'元启重卡｜' + (A.src === 'fb' ? 'Facebook 广告' : A.src ? I.SOURCE_TEXT[A.src] : '广告') + '询盘分析' + (KIND[kind] || '日报'),
      lines:['日期：' + per.date, '统计时间：' + per.time, '统计口径：' + scopeName(A.src) + '询盘 · 国家按号码所属国' + (A.iso ? ' · 只看' + I.geoOf(A.iso).zh : '')]});

    // 一、整体表现
    blocks.push({t:'section', icon:'📊', title:'一、' + label + '整体表现'});
    const ch = I.change(t.new, p.new);
    const cmpText = !A.cmpOk ? '—（对比时段的数据没核对完，暂不对比）' : !p.new && !t.new ? '持平（都是 0）' :
      I.fmtDiff(ch.diff) + (ch.pct !== null ? '（' + I.fmtPct(ch.pct) + '）' : '（上一时段为 0）');
    const engKnown = t.real + t.prefill;
    blocks.push({t:'kpis', items:[
      ['新增询盘', t.new + ' 位'], [cmpLabel, cmpText], ['有效询盘', t.effective + ' 位' + (t.new ? '（' + fmtRate(t.effRate) + '）' : '')],
      ['实质互动询盘', t.real + ' 位' + (t.new ? '（仅广告话术 ' + t.prefill + '，未知 ' + t.unknown + '）' : '')],
      ['高质量询盘', t.high + ' 位'], ['高质量询盘率', fmtRate(t.highRate) + (t.new && t.new < SAMPLE ? '（样本少，仅供参考）' : '')],
      ['浅层线索', t.shallow + ' 位'],
    ]});
    if (A.src) {
      blocks.push({t:'text', text:'全部广告：新增 ' + a.new + ' 位，高质量 ' + a.high + ' 位；' + scopeName(A.src) + '占新增 ' +
        pct(rate(t.new, a.new)) + '。', muted:true});
    }
    blocks.push({t:'label', text:'核心结论'});
    blocks.push({t:'text', text:conclusion(A, cmpLabel, engKnown)});

    // 二、各国反馈
    blocks.push({t:'section', icon:'🌍', title:'二、各国投放反馈'});
    const shown = A.countries.filter(c => c.cur.new || c.w.d7.new).slice(0, kind === 'today' || kind === 'yesterday' ? 6 : 8);
    if (!shown.length) blocks.push({t:'text', text:'这段时间没有' + scopeName(A.src) + '询盘。', muted:true});
    for (const c of shown) {
      const s = c.cur, cc = I.change(s.new, c.prev.new);
      const needs = top(c.dem.classes, 2).map(([n, k]) => n + ' ' + k).concat(top(c.dem.concerns, 2).map(([n]) => n));
      const lines = [
        '新增 ' + s.new + '｜高质量 ' + s.high + '｜普通 ' + s.normal + '｜浅层 ' + s.shallow + (s.pending ? '｜待分析 ' + s.pending : ''),
        '高质量率：' + fmtRate(s.highRate) + (s.new && s.new < SAMPLE ? '（样本少于 5 位，仅供参考）' : ''),
        cmpLabel.replace('同时段', '') + '变化：' + (A.cmpOk ? I.fmtDiff(cc.diff) : '—'),
        '近 7 天表现：新增 ' + c.w.d7.new + ' 位，高质量率 ' + fmtRate(c.w.d7.highRate) + '（前 7 天 ' + c.w.p7.new + ' 位，' + fmtRate(c.w.p7.highRate) + '）',
        '客户主要需求：' + (needs.length ? needs.join('、') : '待补充（客户还没说具体车型）'),
        '投放观察：' + (c.verdict ? c.verdict.found.replace(/。$/, '') + '。' : '暂无足够数据。'),
      ];
      blocks.push({t:'country', flag:c.flag, name:c.zh, lines, stack:{high:s.high, normal:s.normal, shallow:s.shallow, pending:s.pending}});
    }

    // 三、需求与素材
    blocks.push({t:'section', icon:'🚛', title:'三、客户需求与广告素材反馈'});
    const d = A.dem, d30 = A.dem30;
    const list = (m, n) => top(m, n).map(([k, v]) => k + '（' + v + '）').join('、');
    blocks.push({t:'kpis', items:[
      [label + '热门车型', list(d.models, 3) || '待补充'], ['客户关注的品牌', list(d.brands, 4) || '待补充'],
      ['客户最关心的问题', list(d.concerns, 4) || '待补充'],
      ['明确采购意向', d.intent.any ? d.intent.any + ' 位（说了数量 ' + d.intent.qty + '、预算 ' + d.intent.budget + '、采购时间 ' + d.intent.plan + '）' : '暂无'],
      ['海报编号', top(d.picks, 5).map(([k, v]) => k + ' 号（' + v + '）').join('、') || '暂无'],
    ]});
    if (d.missing) blocks.push({t:'text', text:d.missing + ' 位客户还没说具体需求（待补充）。需求只算客户自己说的，不含我方推荐的车型。', muted:true});
    blocks.push({t:'label', text:'建议测试的广告素材方向'});
    blocks.push({t:'bullets', items:A.creative.length ? A.creative.map(x => x.text + '（依据：' + x.basis + '）') :
      ['近 30 天还没有足够集中的车型需求（' + d30.withData + ' 位有需求记录），暂不建议换素材方向。']});

    // 四、质量分析
    blocks.push({t:'section', icon:'🎯', title:'四、广告质量分析'});
    const by = kindName => A.countries.filter(c => c.verdict?.kind === kindName);
    const names = cs => cs.map(c => c.zh + '（近 7 天 ' + c.w.d7.new + ' 位，高质量率 ' + fmtRate(c.w.d7.highRate) + '）').join('；');
    const w7 = A.w.d7.sum.total;
    blocks.push({t:'bullets', items:[
      '量高、质量也高：' + (names(by('grow')) || '暂无'),
      '量高、质量偏低：' + (names(by('fix')) || '暂无'),
      '量少但有潜力：' + (by('potential').map(c => c.zh + '（近 30 天 ' + c.w.d30.new + ' 位，高质量 ' + c.w.d30.high + ' 位）').join('；') || '暂无'),
      '近期质量持续下降：' + (by('decline').map(c => c.zh).join('、') || '暂无'),
      '只发广告预填消息、没有后续实质需求：' + (w7.real + w7.prefill ? w7.prefill + ' 位，占能分清的 ' + pct(w7.prefill / (w7.real + w7.prefill)) +
        '（近 7 天；另有 ' + w7.unknown + ' 位分不清）' : '近 7 天没有能分清的客户'),
      '浅层线索和真实需求的区别：浅层是只打招呼、发表情或一个数字；实质互动是客户自己说出车型、数量、价格、运费、付款等。',
    ]});

    // 五、建议
    blocks.push({t:'section', icon:'📈', title:'五、广告优化建议'});
    for (const [tone, title] of [['green', '🟢 值得继续测试或评估加投的市场'], ['yellow', '🟡 建议保持观察的市场'],
      ['orange', '🟠 建议优化素材或受众的市场'], ['red', '🔴 建议重点排查的异常情况']]) {
      blocks.push({t:'rec', tone, title, items:A.recs[tone]});
    }
    blocks.push({t:'label', text:'车型推广建议'});
    blocks.push({t:'bullets', items:A.vehicle.length ? A.vehicle.map(x => x.text + '（' + x.basis + '）') : ['近 30 天车型需求还不集中，暂无。']});
    blocks.push({t:'label', text:'投放时间测试建议'});
    blocks.push({t:'bullets', items:[A.timing.text + (A.timing.act ? A.timing.act : '')]});
    blocks.push({t:'label', text:'明天需要重点观察的数据'});
    blocks.push({t:'bullets', items:A.watch.length ? A.watch : ['各国新增和高质量率']});

    if (A.spend) {
      const s = A.spend, cur = s.currency;
      blocks.push({t:'section', icon:'💰', title:'广告花费与询盘成本（手动录入，' + s.days + ' 天）'});
      blocks.push({t:'kpis', items:[['Facebook 广告花费', money(s.total.spend, cur)],
        ['单个新增询盘成本', money(s.total.perNew, cur)], ['单个有效询盘成本', money(s.total.perEff, cur)], ['单个高质量询盘成本', money(s.total.perHigh, cur)]]});
      if (s.countries.length) blocks.push({t:'bullets', items:s.countries.map(c => c.zh + '：花费 ' + money(c.spend, cur) + '，新增 ' + c.new +
        ' 位，单个新增 ' + money(c.perNew, cur) + '，单个高质量 ' + money(c.perHigh, cur))});
      if (s.campaigns.length) blocks.push({t:'text', text:'广告系列只显示花费（' + s.campaigns.map(c => c.name + ' ' + money(c.spend, cur)).join('、') +
        '）：询盘没有可靠的广告系列归因，不评价具体广告。', muted:true});
    }

    // 六、数据说明
    blocks.push({t:'section', icon:'⚠️', title:'六、数据说明'});
    const notes = [];
    notes.push('统计口径：' + scopeName(A.src) + '；只算广告进来的客户（只认 WhatsApp 第一条来信上的广告标记）。' +
      (A.others?.total ? '这段时间另有' + I.othersText(A.others) + '，不算在内。' : '自然询盘（含地推）、来源未确认、仅来电、主动开发的客户不算在内。'));
    if (A.pending.unverified) notes.push('首次日期待核实 ' + A.pending.unverified + ' 位，没有算进新增。');
    if (t.pending) notes.push('质量待分析 ' + t.pending + ' 位（只有图片 / 语音，或还没分析）。');
    if (!A.cov.complete) notes.push('有 ' + A.cov.incomplete.length + ' 天的聊天还没核对完，数字可能偏少。');
    if (A.range.partial) notes.push('「近 7 天 / 近 30 天」按完整的日子算，截至 ' + A.w.end + '（今天还没过完，不算在内）；样本少于 ' + SAMPLE + ' 位的比率仅供参考。');
    if (!A.w.d30.cov.complete) notes.push('近 30 天里有 ' + A.w.d30.cov.incomplete.length + ' 天没核对完，趋势判断仅供参考。');
    if (t.unknown) notes.push('实质互动分不清的 ' + t.unknown + ' 位（广告客户只说了「想了解 / 多少钱」，看不出是不是广告自带的那句话）。');
    notes.push('国家按电话号码区号判断，不一定是采购目的国。');
    if (!A.spend) notes.push('没有录入广告花费：本报告不计算成本、ROI、点击率、转化率，也不给具体预算比例。');
    blocks.push({t:'bullets', items:notes});
    return blocks;
  }
  function conclusion(A, cmpLabel, engKnown) {
    const t = A.cur.total, p = A.prev.total;
    if (!t.new) return '这段时间没有' + scopeName(A.src) + '新询盘' + (A.cmpOk && p.new ? '（上一时段 ' + p.new + ' 位）' : '') + '。';
    const parts = [];
    const ch = I.change(t.new, p.new);
    parts.push('新增 ' + t.new + ' 位' + (A.cmpOk ? '，' + cmpLabel + (ch.diff === 0 ? '持平' : (ch.diff > 0 ? '多 ' : '少 ') + Math.abs(ch.diff) + ' 位') : '') +
      '，高质量 ' + t.high + ' 位（' + fmtRate(t.highRate) + '）' + (A.cmpOk && p.new ? '，上一时段 ' + fmtRate(p.highRate) : '') + '。');
    const lead = A.countries[0];
    if (lead?.cur.new) parts.push(lead.zh + '贡献最多（' + lead.cur.new + ' 位，占 ' + pct(lead.cur.new / t.new) + '）' +
      (lead.cur.high ? '，其中高质量 ' + lead.cur.high + ' 位' : '') + '。');
    if (engKnown) parts.push('能分清的 ' + engKnown + ' 位里，实质互动 ' + t.real + ' 位、只发广告话术 ' + t.prefill + ' 位。');
    if (t.new < SAMPLE) parts.push('样本少，结论仅供参考。');
    return parts.join('');
  }

  // 纯文本：适合微信 / WhatsApp 转发
  const RULE = '━━━━━━━━━━━━━━━━';
  function plainText(blocks) {
    const out = [];
    for (const b of blocks) {
      if (b.t === 'head') out.push(RULE, b.title, ...b.lines, RULE, '');
      else if (b.t === 'section') out.push('', b.icon + ' ' + b.title, '');
      else if (b.t === 'kpis') out.push(...b.items.map(([k, v]) => k + '：' + v));
      else if (b.t === 'label') out.push('', b.text + '：');
      else if (b.t === 'text') out.push(b.text);
      else if (b.t === 'bullets') out.push(...b.items.map(x => '· ' + x));
      else if (b.t === 'country') out.push('', b.flag + ' ' + b.name, ...b.lines);
      else if (b.t === 'rec') {
        out.push('', b.title);
        if (!b.items.length) out.push('· 暂无');
        for (const r of b.items) out.push('· ' + r.zh, '  数据发现：' + r.found, '  可能原因：' + r.why, '  建议动作：' + r.act);
      }
    }
    out.push('', RULE);
    return out.join('\n').replace(/\n{3,}/g, '\n\n');
  }

  // AI 深度分析要发的东西：只有汇总数字、国家趋势、质量构成、需求分类计数；没有头像、电话、名字、聊天原文
  function aiPayload(A, kind) {
    const s = x => ({new:x.new, effective:x.effective, high:x.high, normal:x.normal, shallow:x.shallow, pending:x.pending,
      substantive:x.real, adPrefillOnly:x.prefill, engagementUnknown:x.unknown, highRate:x.highRate === null ? null : Math.round(x.highRate * 1000) / 10});
    const m = (map, n = 6) => top(map, n).map(([k, v]) => ({name:String(k), customers:v}));
    return {
      report:KIND[kind] || '日报', period:periodText(A), scope:scopeName(A.src), countryRule:'按电话号码区号，不是采购目的国',
      comparable:A.cmpOk, total:s(A.cur.total), prior:s(A.prev.total), allAds:s(A.all.total),
      adSplit:{facebook:A.all.total.src.fb, instagram:A.all.total.src.ig, otherAds:A.all.total.src.ad},
      trend:{last7:s(A.w.d7.sum.total), prev7:s(A.w.p7.sum.total), last30:s(A.w.d30.sum.total), prev30:s(A.w.p30.sum.total)},
      countries:A.countries.slice(0, 10).map(c => ({country:c.zh, now:s(c.cur), prior:s(c.prev), last7:s(c.w.d7), prev7:s(c.w.p7),
        last30:s(c.w.d30), demand:{vehicle:m(c.dem.classes, 3), concerns:m(c.dem.concerns, 3)}, ruleSays:c.verdict ? c.verdict.kind : ''})),
      demand:{models:m(A.dem30.models), classes:m(A.dem30.classes), brands:m(A.dem30.brands), concerns:m(A.dem30.concerns),
        posterNumbers:m(A.dem30.picks), intent:A.dem30.intent, missing:A.dem30.missing},
      timing:A.timing.ok ? A.timing.text : '样本不足', spend:A.spend ? {currency:A.spend.currency, total:A.spend.total,
        countries:A.spend.countries.map(c => ({country:c.zh, spend:c.spend, perNew:c.perNew, perHigh:c.perHigh}))} : null,
      dataNotes:{unverified:A.pending.unverified || 0, pending:A.cur.total.pending, incompleteDays:A.cov.incomplete.length,
        unknownSourceExcluded:A.others?.unknown || 0, nonAdExcluded:A.others?.total || 0},
    };
  }

  CRM.inqx = {SAMPLE, ENOUGH, CLASSES, BRANDS, CONCERN, vehicleOf, pickOf, tagsOf, demand, windowsOf, analyze, costs, report, plainText,
    aiPayload, flagOf, top, money};
  if (typeof module === 'object' && module.exports) module.exports = CRM.inqx;
})();
