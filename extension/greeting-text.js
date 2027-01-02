// 1.27.0 起分两步，都不调用模型：
// 第一步 自动接待：新客户首次来信后，用客户国家的语言发一句「你对什么车感兴趣？」（V2T_FIRST_ASK）。
// 第二步「默认发送」：你在聊天里点按钮才发两张海报，第二张下面附招呼语 + 问喜欢哪个编号、做什么行业（英语、法语或斯瓦希里语）。

const V2T_FR_CODES = ['225','237','221','243','242','241','228','229','226','223','227','224','235','236',
  '261','257','253','269','222','212','213','216','509','33','32','41','352','377'];

// Facebook 广告预填的英文句子不代表客户的语言
const V2T_PREFILL = /^(?:hello|hi)[!.,]?\s*(?:can i get more info(?:rmation)?(?: on| about)? this\??|i(?:'| a)m interested in (?:this|your (?:ad|product))[.!]?)$/i;

const V2T_FR_WORDS = new Set(('bonjour bonsoir salut merci je vous nous est suis voudrais veux besoin camion camions prix ' +
  'combien pour avec les des une svp plait plaît oui quel quelle quels livraison benne tracteur monsieur madame ' +
  'ça cest c\'est mon mes votre vos avez faire coût cout coute coûte du de et la le cher chers ami amis dans pays').split(' '));
const V2T_EN_WORDS = new Set(('hello hi hey good morning evening afternoon thanks thank i im i\'m you we need want would like ' +
  'truck trucks price how much many the is are for with please pls yes my your have do can what cost sir madam ' +
  'dear friend country send interested').split(' '));
const V2T_GREETING_ONLY = new Set(['hello','hi','hey','bonjour','bonsoir','salut','good','morning','evening',
  'afternoon','merci','thanks','thank','sir','madam','monsieur','madame','dear','friend','ami','cher','please','svp']);

// 斯瓦希里语只看来信文字（坦桑尼亚、肯尼亚客户也常写英语，不按区号猜）
const V2T_SW_WORDS = new Set(('habari mambo jambo salama shikamoo vipi poa mzima karibu asante sana bei gari magari ' +
  'lori malori nataka ninataka natafuta ninatafuta nahitaji ninahitaji naomba ngapi tafadhali ndiyo ndio hapana ' +
  'rafiki ndugu kaka dada shilingi pesa kiasi gani nini hii hizi yako wako lako zako mnauza unauza kununua nunua ' +
  'kwa sasa mzigo hapa bado leo kesho').split(' '));

function v2tLanguage(texts, phone) {
  let en = 0, fr = 0, sw = 0, informative = 0;
  for (const text of texts) {
    if (/[éèêàçùûôî]/.test(text)) fr += 1;
    for (const word of text.toLowerCase().split(/[^a-zà-ÿ']+/)) {
      if (!word) continue;
      const isFr = V2T_FR_WORDS.has(word), isEn = V2T_EN_WORDS.has(word);
      if (V2T_SW_WORDS.has(word)) sw++;
      if (isFr) fr++;
      if (isEn) en++;
      if ((isFr || isEn) && !V2T_GREETING_ONLY.has(word)) informative++;
    }
  }
  if (sw > en && sw > fr) return 'sw';
  const frPhone = typeof phone === 'string' && V2T_FR_CODES.some(code => phone.startsWith(code));
  // 只有「hello / bonjour」这类招呼语时，按电话区号判断更准
  if (informative < 2) return frPhone ? 'fr' : fr > en ? 'fr' : 'en';
  if (fr > en) return 'fr';
  if (en > fr) return 'en';
  return frPhone ? 'fr' : 'en';
}

// facts 来自网页：{texts: 客户来信文字[], phone: 号码数字}
function v2tGreetingFacts(facts) {
  const texts = (Array.isArray(facts?.texts) ? facts.texts : [])
    .filter(s => typeof s === 'string').map(s => s.slice(0, 2000)).slice(-40)
    .filter(s => !V2T_PREFILL.test(s.trim()));
  const phone = typeof facts?.phone === 'string' && /^\d{6,15}$/.test(facts.phone) ? facts.phone : '';
  return {lang: v2tLanguage(texts, phone)};
}

// 招呼语，放在第二张海报下面的第一行
const V2T_HELLO = {
  en: 'Hello my friend 👋',
  fr: 'Bonjour mon ami 👋',
  sw: 'Habari rafiki 👋',
};
const V2T_ASK = {
  en: 'Which truck number do you like?\nWhat business are you in? We\'ll recommend the right truck for you.',
  fr: 'Quel numéro de camion vous plaît ?\nDans quel secteur travaillez-vous ? Nous vous recommanderons le camion adapté.',
  sw: 'Unapenda gari namba ngapi?\nUnafanya biashara gani? Tutakupendekezea gari linalokufaa.',
};
// 以前版本发过的问话，用来识别「这张图是插件发的」
const V2T_OLD_ASK = ['Which one do you want?', 'Lequel voulez-vous ?', 'Unataka gari lipi?',
  'What business are you in? We\'ll recommend the right truck for you.',
  'Dans quel secteur travaillez-vous ? Nous vous recommanderons le camion adapté.',
  'Unafanya biashara gani? Tutakupendekezea gari linalokufaa.'];
const V2T_LANG_NAMES = {en: '英语', fr: '法语', sw: '斯瓦希里语'};

function v2tComposeGreeting(f) {
  const lang = V2T_ASK[f?.lang] ? f.lang : 'en';
  return V2T_HELLO[lang] + '\n' + V2T_ASK[lang];
}

function v2tGreetingSummary(f) {
  return V2T_LANG_NAMES[f?.lang] || V2T_LANG_NAMES.en;
}

// 用来识别「这张图是插件发的」，包括以前版本发出的问候
const v2tGreetingMarks = [...['en', 'fr', 'sw'].map(l => v2tComposeGreeting({lang: l})),
  V2T_ASK.en, V2T_ASK.fr, V2T_ASK.sw, ...Object.values(V2T_HELLO), ...V2T_OLD_ASK,
  'Hi my friend 👋 Thanks for contacting Yuanqi Trucks!', 'Here are our popular trucks from Yuanqi Trucks 👆',
  'Bonjour 👋 Merci d\'avoir contacté Yuanqi Trucks !', 'Voici nos camions les plus demandés chez Yuanqi Trucks 👆'];

// 第一步的问话。按客户号码的国家选语言；说英语的国家、认不出国家的，看客户来信是英语、法语还是斯瓦希里语。
const V2T_FIRST_ASK = {
  en: 'Hello 👋\nWhat truck are you interested in?',
  fr: 'Bonjour 👋\nQuel camion vous intéresse ?',
  sw: 'Habari 👋\nUnavutiwa na lori gani?',
  pt: 'Olá 👋\nQue camião lhe interessa?',
  ar: 'مرحبًا 👋\nما هي الشاحنة التي تهمّك؟',
  es: 'Hola 👋\n¿Qué camión le interesa?',
  ru: 'Здравствуйте 👋\nКакой грузовик вас интересует?',
  am: 'ሰላም 👋\nየትኛውን የጭነት መኪና ይፈልጋሉ?',
  so: 'Salaan 👋\nNooca gaariga xamuulka ah ee aad rabto waa kee?',
};
const V2T_ASK_NAMES = {...V2T_LANG_NAMES, pt: '葡萄牙语', ar: '阿拉伯语', es: '西班牙语', ru: '俄语', am: '阿姆哈拉语', so: '索马里语'};
// 电话区号 → 国家语言。国际区号互不为前缀，按开头匹配即可。
const V2T_COUNTRY_LANG = {
  sw: ['255','254'],                                             // 坦桑尼亚、肯尼亚
  pt: ['244','258','245','238','239','351','55'],                // 安哥拉、莫桑比克、几内亚比绍、佛得角、圣多美、葡萄牙、巴西
  ar: ['20','212','213','216','218','222','249','966','971','964','965','968','973','974','962','961','963','967','970'],
  es: ['240','34','52','53','54','56','57','58','51','591','593','595','598','502','503','504','505','506','507'],
  ru: ['7','375','996','992','998'],
  am: ['251'],                                                   // 埃塞俄比亚
  so: ['252'],                                                   // 索马里
  // 法语区（摩洛哥、阿尔及利亚、突尼斯、毛里塔尼亚归阿拉伯语）
  fr: V2T_FR_CODES.filter(c => !['212','213','216','222'].includes(c)),
};
function v2tCountryLang(phone) {
  if (typeof phone !== 'string' || !/^\d{6,15}$/.test(phone)) return '';
  return Object.keys(V2T_COUNTRY_LANG).find(l => V2T_COUNTRY_LANG[l].some(c => phone.startsWith(c))) || '';
}
// facts 同 v2tGreetingFacts
function v2tFirstAsk(facts) {
  const lang = v2tCountryLang(facts?.phone) || v2tGreetingFacts(facts).lang;
  return {lang, name: V2T_ASK_NAMES[lang], text: V2T_FIRST_ASK[lang]};
}
// 客户看板用：聊天里整条等于这几句的，是自动接待发的，不算人工回复
const v2tAskTexts = Object.values(V2T_FIRST_ASK);

// 开启前的预览（固定文字，开启时会核对）
const v2tDefaultText = '第一张海报不带字，第二张下面附：\n\n' +
  '英语客户：\n' + v2tComposeGreeting({lang: 'en'}) + '\n\n' +
  '法语客户：\n' + v2tComposeGreeting({lang: 'fr'}) + '\n\n' +
  '斯瓦希里语客户：\n' + v2tComposeGreeting({lang: 'sw'});
const v2tGreetingText = '【第一步 · 自动发】按客户国家的语言问一句，不带海报：\n\n' +
  Object.entries(V2T_FIRST_ASK).map(([l, s]) => V2T_ASK_NAMES[l] + '：' + s.replace('\n', ' ')).join('\n') +
  '\n\n【第二步 · 你点「默认发送」才发】上面两张海报。' + v2tDefaultText;
