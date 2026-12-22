// 客户最后只回了 OK / Thanks / Amen / 真主保佑 这类客套话：不用再回，不算「等我回复」。
// 只在本机按词表判断，不调用 AI。整段话的每个词都认得才算客套；多出一个别的词、数字或问号，就照旧算等我回复。
(() => {
  // good 先换成 gud，免得并成 god。
  // 统一写法：去掉重音，连续重复的字母并成一个（okkk、ameeen、inshaallah 都认得）
  const norm = s => String(s).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\bgo{2,}d\b/g, 'gud').replace(/(\p{L})\1+/gu, '$1').trim();
  const list = s => s.split('|').map(norm).filter(Boolean);
  // 应答：你刚问过「要不要 / 可不可以」时，这些就是答复，不能当客套
  const OK = list(`ok|okay|okey|oky|okie|k|kk|okk|alright|all right|sure|fine|good|great|nice|perfect|noted|well noted|understood|i understand|i see|
    got it|cool|no problem|it is ok|its ok|it's okay|that is fine|that's fine|very good|very well|well received|received|
    inshallah|insha allah|in sha allah|inchallah|incha allah|in cha allah|god willing|by god's grace|by the grace of god|
    d'accord|dacord|dac|entendu|bien reçu|bien compris|compris|j'ai compris|très bien|parfait|c'est bon|ça marche|pas de problème|pas de souci|
    si dieu le veut|s'il plaît à dieu|sawa|sawa sawa|sawa kabisa|haya|poa|nzuri|vizuri|hakuna shida|nimeelewa|mungu akipenda|
    tudo bem|está bem|tá bom|certo|entendi|beleza|se deus quiser|تمام|ماشي|طيب|حسنا|ان شاء الله|إن شاء الله`);
  const POLITE = list(`thanks|thank you|thank u|thanx|thx|tnx|tks|ty|many thanks|thanks a lot|thank you so much|appreciate it|appreciated|much appreciated|
    i appreciate|we appreciate|i am grateful|you are welcome|you're welcome|u are welcome|welcome|most welcome|my pleasure|same to you|you too|u too|and you too|likewise|
    good night|goodnight|have a good day|have a nice day|have a great day|have a good night|have a blessed day|bye|bye bye|goodbye|take care|see you|
    amen|amin|ameen|aamiin|amina|amine|ameena|amém|summa amen|thumma ameen|alhamdulillah|al hamdulillah|alhamdulilah|hamdulillah|hamdoulilah|alhamdoulillah|
    mashallah|masha allah|ma sha allah|machallah|macha allah|subhanallah|subhan allah|allahu akbar|jazakallah|jazak allah|jazakallahu|jazakumullah|jazakallah khair|jazakallahu khairan|
    khair|khairan|barakallah|barak allah|baraka allahu|barakallahu|fik|fikum|feek|feekum|ya allah|ya rabb|yarabi|hallelujah|alleluia|glory be to god|praise god|praise the lord|thank god|thanks be to god|bless you|god bless|stay blessed|be blessed|blessings|blessed|
    merci|merci beaucoup|merci bien|grand merci|mercie|je vous remercie|je te remercie|de rien|je vous en prie|avec plaisir|bonne nuit|bonne journée|bonne soirée|au revoir|à vous aussi|à toi aussi|vous aussi|toi aussi|à bientôt|dieu merci|grâce à dieu|
    asante|asante sana|asanteni|ahsante|ahsante sana|shukrani|shukran|shukrn|shukran jazilan|nashukuru|karibu|karibu sana|usiku mwema|siku njema|barikiwa|ubarikiwe|ubarikiwe sana|mungu akubariki|mungu awabariki|mungu ni mwema|na wewe pia|
    obrigado|obrigada|muito obrigado|muito obrigada|de nada|boa noite|bom dia para você|deus abençoe|deus te abençoe|igualmente|gracias|muchas gracias|
    tatenda|ndatenda|maita basa|maitabasa|mazvita|ngiyabonga|siyabonga|enkosi|dankie|zikomo|zikomo kwambiri|natotela|natotela sana|twatotela|nagode|na gode|mungode|ese|e se|daalu|imela|medaase|meda wo ase|
    mahadsanid|murakoze|webale|webale nyo|matondo|matondo mingi|galatoomi|misaotra|jerejef|
    شكرا|شكرا جزيلا|شكرا لك|امين|آمين|يا رب|الحمد لله|ما شاء الله|بارك الله فيك|بارك الله فيكم|جزاك الله خيرا|جزاك الله خير|عفوا|الله يبارك فيك|አመሰግናለሁ|አሜን`);
  // 称呼和语气词：只能陪衬，单独出现不算
  const FILL = new Set(list(`sir|madam|madame|ma|mam|boss|bro|brother|sister|sis|dear|friend|my|mr|mrs|miss|ms|emma|very|much|so|a lot|too|and|then|to|you|u|for|your|the|oh|ya|yah|lah|sana|
    monsieur|mon|ma|frère|soeur|chef|cher|chère|patron|ami|amie|et|beaucoup|bien|ndugu|dada|kaka|bosi|mkuu|rafiki|na|pia|senhor|senhora|amigo|amiga|muito|e|يا|اخي|أختي|جدا|و`)
    .flatMap(x => x.split(' ')));
  // 祝福句：出现了神的称呼时，其余词都在祝福用词里才算
  const GOD = new Set(list(`allah|allahu|allahumma|god|gods|lord|jesus|christ|almighty|dieu|seigneur|mungu|mwenyezi|yesu|deus|jah|الله|رب|nyambe|leza|mwari|chineke`));
  const BLESS = new Set(list(`may|bless|blesses|blessed|blessing|blessings|protect|protects|protection|guide|keep|help|helps|grant|give|gives|reward|increase|be|is|with|us|we|all|always|of|in|from|by|will|
    you|your|our|me|my|family|families|business|work|job|life|health|long|good|great|more|peace|happiness|success|strength|grace|mercy|love|hands|hand|name|day|night|today|everyone|both|
    que|te|vous|toi|nous|le|la|les|votre|vos|ta|ton|tes|famille|travail|affaires|santé|benisse|bénisse|bénir|bénit|bénédiction|bénédictions|protège|garde|aide|accorde|donne|longue|vie|paix|soit|avec|loué|tout|puissant|dans|de|des|du|
    akubariki|awabariki|atubariki|akulinde|awalinde|azidi|kukubariki|kubariki|akusaidie|akupe|familia|yako|yenu|kazi|biashara|baraka|afya|njema|
    abençoe|proteja|família|trabalho|sua|seu|você|vocês|o|يبارك|بارك|يحفظك|يحفظكم|يوفقك|فيك|فيكم|لك|لكم|خيرا|خير|في|yubarik|yubarikfik|fik|feek`).flatMap(x => x.split(' ')));
  const PHRASES = new Map();
  for (const p of POLITE) PHRASES.set(p, 'polite');
  for (const p of OK) PHRASES.set(p, 'ok');
  const LONGEST = Math.max(...[...PHRASES.keys()].map(p => p.split(' ').length));
  const HAN_OK = '好的|好滴|好吧|好|行|可以|收到|明白了|明白|知道了|了解|没问题|嗯嗯|嗯|哦';
  const HAN_POLITE = '谢谢你|谢谢您|谢谢|多谢|感谢|不客气|晚安|再见|阿门|阿敏|真主保佑你|真主保佑我|真主保佑|上帝保佑你|上帝保佑|感谢真主|感谢上帝';
  const HAN = new RegExp('^(?:' + HAN_POLITE + '|' + HAN_OK + '|[啊呀哈啦了])+$');
  const HAN_ANSWER = new RegExp(HAN_OK);
  const EMOJI_OK = /[👍👌✅🤝🫡💯✔☑🆗]/gu;
  const EMOJI_POLITE = /[🙏🙌👏❤♥💙💚💛🧡💜🤍🖤🤎💖💕😊🙂☺😀😁😃😄😆😂🤣🥰😍😎😇🤗🤲🌹💐🌸🎉🎊💪🔥✨⭐🌟🕊🕌☪✝]/gu;

  // 一条消息是不是纯客套：'ok'（应答）、'polite'（感谢、祝福、道别）、''（不是，要你看）
  function kind(raw) {
    let text = String(raw || '').trim();
    if (!text || text.length > 200 || /[?？؟]/.test(text) || /\p{N}/u.test(text)) return '';
    let ok = false, seen = false;
    text = text.replace(/[\u{1F3FB}-\u{1F3FF}\uFE0F\u200D\u200B-\u200F\u2060]/gu, '')
      .replace(EMOJI_OK, () => { ok = seen = true; return ' '; })
      .replace(EMOJI_POLITE, () => { seen = true; return ' '; });
    if (/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(text)) return '';
    if (/\p{Script=Han}/u.test(text)) {
      const han = text.replace(/[\s\p{P}]+/gu, '');
      if (!HAN.test(han)) return '';
      return ok || HAN_ANSWER.test(han) ? 'ok' : 'polite';
    }
    const words = norm(text).split(' ').filter(Boolean);
    if (!words.length) return seen ? (ok ? 'ok' : 'polite') : '';
    const holy = words.some(w => GOD.has(w));
    let real = seen;
    for (let i = 0; i < words.length;) {
      let n = Math.min(LONGEST, words.length - i), hit = '';
      for (; n > 0; n--) if ((hit = PHRASES.get(words.slice(i, i + n).join(' ')))) break;
      if (hit) { real = true; ok ||= hit === 'ok'; i += n; continue; }
      if (holy && (GOD.has(words[i]) || BLESS.has(words[i]))) { real = true; i++; continue; }
      if (!FILL.has(words[i])) return '';
      i++;
    }
    return real ? (ok ? 'ok' : 'polite') : '';
  }

  // 你最后那几句里有没有「是 / 否」问题（要不要发 PI？）。问数量、车型这类要具体回答的，客户回 OK 不算答复，球还在客户那边。
  const OPEN = new Set(list(`what|which|who|where|when|how|why|whats|quel|quelle|quels|quelles|combien|où|quand|comment|pourquoi|quoi|
    ngapi|gani|wapi|lini|nini|nani|qual|quais|quanto|quantos|quantas|onde|quando|como`));
  const OFFER = /\b(how about|what about|why not|shal|should i|can i|may i|do you want|would you|let me)\b/;
  function yesNo(ours) {
    return ours.some(text => (String(text || '').match(/[^.!?。！？؟\n]*[?？؟]/g) || []).some(q => {
      if (/\p{Script=Han}/u.test(q)) return !/什么|哪|多少|几|谁|怎么|何时/.test(q);
      const s = norm(q);
      return !s || OFFER.test(s) || !s.split(' ').some(w => OPEN.has(w));
    }));
  }

  // texts：你最后一次发言之后客户发的每一条；ours：你最后连着发的几条
  function only(texts, ours = []) {
    if (!Array.isArray(texts) || !texts.length) return false;
    const kinds = texts.map(kind);
    if (kinds.some(k => !k)) return false;
    return !(kinds.includes('ok') && yesNo(ours));
  }
  globalThis.v2tCourtesy = {kind, only, yesNo};
})();
