// 号码区号 → 国家和时区。当地时间（localtime.js）和客户看板（后台）共用。
// 区号 → [中文国名, 时区]；横跨多个时区的国家列出主要城市
const v2tZones = {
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

// 横跨多个时区、表里只列了城市的国家
const v2tCountryNames = {'243':'刚果（金）'};

function v2tRegionOf(digits) {
  for (const n of [3, 2, 1]) {
    const entry = v2tZones[String(digits).slice(0, n)];
    if (entry) return Array.isArray(entry[0]) ? entry : [entry];
  }
  return null;
}

function v2tCountryOf(digits) {
  for (const n of [3, 2, 1]) {
    const code = String(digits).slice(0, n);
    const entry = v2tZones[code];
    if (entry) return v2tCountryNames[code] || (Array.isArray(entry[0]) ? entry[0][0] : entry[0]);
  }
  return '';
}

// 区号 → ISO 两位国家代码（询盘分析的地图和排行榜用）。刚果（金）CD、刚果（布）CG 分开。
const v2tIsoCodes = {
  '20':'EG', '211':'SS', '212':'MA', '213':'DZ', '216':'TN', '218':'LY', '220':'GM', '221':'SN', '222':'MR',
  '223':'ML', '224':'GN', '225':'CI', '226':'BF', '227':'NE', '228':'TG', '229':'BJ', '230':'MU', '231':'LR',
  '232':'SL', '233':'GH', '234':'NG', '235':'TD', '236':'CF', '237':'CM', '238':'CV', '239':'ST', '240':'GQ',
  '241':'GA', '242':'CG', '243':'CD', '244':'AO', '245':'GW', '248':'SC', '249':'SD', '250':'RW', '251':'ET',
  '252':'SO', '253':'DJ', '254':'KE', '255':'TZ', '256':'UG', '257':'BI', '258':'MZ', '260':'ZM', '261':'MG',
  '262':'RE', '263':'ZW', '264':'NA', '265':'MW', '266':'LS', '267':'BW', '268':'SZ', '269':'KM', '27':'ZA',
  '291':'ER',
  '971':'AE', '966':'SA', '968':'OM', '974':'QA', '965':'KW', '973':'BH', '964':'IQ', '963':'SY', '962':'JO',
  '961':'LB', '967':'YE', '98':'IR', '90':'TR', '92':'PK', '91':'IN', '880':'BD', '94':'LK', '977':'NP', '93':'AF',
  '95':'MM', '84':'VN', '66':'TH', '855':'KH', '856':'LA', '63':'PH', '60':'MY', '65':'SG', '62':'ID', '86':'CN',
  '852':'HK', '853':'MO', '886':'TW', '82':'KR', '81':'JP', '976':'MN', '998':'UZ', '996':'KG', '992':'TJ',
  '993':'TM', '994':'AZ', '995':'GE', '374':'AM', '44':'GB', '33':'FR', '49':'DE', '39':'IT', '34':'ES',
  '351':'PT', '32':'BE', '31':'NL', '41':'CH', '48':'PL', '380':'UA', '52':'MX', '55':'BR', '57':'CO', '51':'PE',
  '56':'CL', '54':'AR', '58':'VE', '593':'EC', '591':'BO', '595':'PY', '598':'UY', '509':'HT', '64':'NZ',
};

function v2tIsoOf(digits) {
  for (const n of [3, 2, 1]) {
    const iso = v2tIsoCodes[String(digits).slice(0, n)];
    if (iso) return iso;
  }
  return '';
}

if (typeof module === 'object' && module.exports) {
  module.exports = {v2tZones, v2tCountryNames, v2tRegionOf, v2tCountryOf, v2tIsoCodes, v2tIsoOf};
}
