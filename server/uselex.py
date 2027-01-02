"""用车需求的本地词典（1.29.0）：货物、行业、路况、港口、国家、城市的多语言写法。

只在本机用，不联网、不查地图。对不上词典的保留客户原话，不强行纠正。
"""
import re


def rx(text):
    return re.compile(text, re.I)


# —— 货物：标准中文名 ← 各语言写法。长的、具体的在前 ——
CARGO = [(zh, rx(p)) for zh, p in (
    ("袋装水泥", r"\bbagged cement\b|\bcement (?:in )?bags\b|\bbags? of cement\b|\bciment en sacs?\b|\bsacs? de ciment\b|\bcimento ensacado\b|\bsacos? de cimento\b|\bmifuko ya (?:saruji|simenti)\b|\bsaruji ya mifuko\b|袋装水泥"),
    ("散装水泥", r"\bbulk cement\b|\bciment (?:en )?vrac\b|\bcimento a granel\b|散装水泥"),
    ("水泥", r"\bcement\b|\bciment\b|\bcimento\b|\bsaruji\b|\bsimenti\b|水泥"),
    ("铜矿石", r"\bcopper (?:ore|concentrate)s?\b|\bminerai de cuivre\b|\bmin[ée]rio de cobre\b|\bmadini ya shaba\b|铜矿石?"),
    ("铁矿石", r"\biron ore\b|\bminerai de fer\b|\bmin[ée]rio de ferro\b|铁矿石?"),
    ("金矿石", r"\bgold ore\b|\bminerai d['’]or\b|\bmin[ée]rio de ouro\b|金矿石?"),
    ("锰矿石", r"\bmanganese(?: ore)?\b|锰矿石?"),
    ("铬矿石", r"\bchrome(?: ore)?\b|\bchromite\b|铬矿石?"),
    ("钴矿石", r"\bcobalt(?: ore)?\b|钴矿石?"),
    ("铝土矿", r"\bbauxite\b|铝土矿"),
    ("矿石", r"\bores?\b|\bminerais?\b|\bmin[ée]rios?\b|\bmadini\b|矿石"),
    ("煤", r"\bcoal\b|\bcharbon\b|\bcarv[ãa]o\b|\bmakaa ya mawe\b|煤炭?"),
    ("沙", r"\bsands?\b|\bsable\b|\bareia\b|\bmchanga\b|沙子?|砂"),
    ("碎石", r"\bgravels?\b|\bcrushed stones?\b|\baggregates?\b|\bballast\b|\bgravier\b|\bgravillons?\b|\bcascalho\b|\bbrita\b|\bkokoto\b|\bchangarawe\b|碎石|石子"),
    ("石料", r"\bstones?\b|\brocks?\b|\bpierres?\b|\bpedras?\b|\bmawe\b|石头|石料"),
    ("土方", r"\b(?:soil|earth|laterite|murram|overburden)\b|\bterre\b|\budongo\b|土方|渣土"),
    ("砖块", r"\bbricks?\b|\bbriques?\b|\btijolos?\b|\bmatofali\b|砖"),
    ("钢材", r"\bsteel\b|\brebars?\b|\bacier\b|\ba[çc]o\b|\bnondo\b|钢材|钢筋"),
    ("集装箱", r"\bcontainers?\b|\bconteneurs?\b|\bcont[êe]iner(?:es)?\b|\bkontena\b|集装箱"),
    ("燃油", r"\bfuels?\b|\bdiesel\b|\bpetrol\b|\bgasoline\b|\bcarburants?\b|\bcombust[íi]ve(?:l|is)\b|\bmafuta\b|燃油|柴油|汽油"),
    ("水", r"\bwater\b|\bmaji\b|运水"),
    ("玉米", r"\bmaize\b|\bcorn\b|\bma[ïi]s\b|\bmilho\b|\bmahindi\b|玉米"),
    ("粮食", r"\bgrains?\b|\bwheat\b|\brice\b|\bc[ée]r[ée]ales\b|\bnafaka\b|粮食|大米|小麦"),
    ("甘蔗", r"\bsugar ?cane\b|\bcanne [àa] sucre\b|\bcana(?: de a[çc][úu]car)?\b|\bmiwa\b|甘蔗"),
    ("木材", r"\btimber\b|\blogs\b|\bwood\b|\bbois\b|\bmadeira\b|\bmbao\b|木材|原木"),
    ("化肥", r"\bfertili[sz]ers?\b|\bengrais\b|\bfertilizantes?\b|\bmbolea\b|化肥"),
    ("垃圾", r"\bgarbage\b|\bwaste\b|\btrash\b|\bd[ée]chets\b|\blixo\b|\btaka\b|垃圾"),
    ("牲畜", r"\b(?:livestock|cattle|cows|goats)\b|\bb[ée]tail\b|\bgado\b|\bng['’]ombe\b|牲畜"),
    ("普货", r"\bgeneral (?:cargo|goods)\b|\bmarchandises? g[ée]n[ée]rales?\b|\bcarga geral\b|普货|百货"),
)]
FORMS = [(zh, rx(p)) for zh, p in (
    ("散装", r"\b(?:in )?bulk\b|\ben vrac\b|\ba granel\b|散装"), ("袋装", r"\bbagged\b|\bin bags\b|\ben sacs?\b|\bensacad[oa]s?\b|袋装"),
    ("冷藏", r"\b(?:refrigerated|frozen|chilled)\b|\br[ée]frig[ée]r[ée]e?s?\b|\bcongelad[oa]s?\b|冷藏|冷冻"), ("液体", r"\bliquids?\b|\bliquides?\b|\bl[íi]quid[oa]s?\b|液体"),
    ("40 尺", r"\b40 ?(?:ft|feet|foot|['’])|40 ?尺"), ("20 尺", r"\b20 ?(?:ft|feet|foot|['’])|20 ?尺"))]

# —— 行业、角色、采购动因：原话里要有对应的说法才算客户明确 ——
HAULER = (r"\bhaul(?:age|ier|iers)\b|\blogistics?\b|\btransport(?:ation|ing)? (?:company|business|firm|services?)\b|\btransporters?\b|\btrucking\b|\bfreight\b"
          r"|\btransporteurs?\b|\b(?:soci[ée]t[ée]|entreprise) de transport\b|\blogistique\b|\btransportadora\b|\bempresa de transportes?\b|\blog[íi]stica\b"
          r"|\b(?:kampuni ya |biashara ya )?usafirishaji\b|物流|运输公司|货运|跑运输")
SELLER = (r"\b(?:sell|sells|selling|deal in|deals in|dealing in|trade|trading|dealers?|showroom|import|importing)\b.{0,24}\b(?:trucks?|cars?|vehicles?|trailers?)\b"
          r"|\b(?:trucks?|cars?|vehicles?)\b.{0,12}\b(?:dealers?|dealership|sales|traders?|showroom|business)\b"
          r"|\b(?:vends?|vendons|vendeur|concessionnaire)\b.{0,24}\b(?:camions?|v[ée]hicules?|voitures?)\b|\b(?:vendo|vendemos|vendedor|revendedor)\b.{0,24}\b(?:caminh\w+|carros?|ve[íi]culos?)\b"
          r"|\b(?:nauza|tunauza)\b.{0,16}\b(?:magari|malori|lori)\b|卖(?:卡|货|重|二手)?车|车商|汽贸|车辆(?:贸易|经销)")
INDUSTRY = {k: rx(p) for k, p in {
    "物流运输": HAULER,
    "工程建筑": r"\bconstruction\b|\bcontractors?\b|\bcivil (?:works|engineering)\b|\bbuilding company\b|\bbuilders?\b|\broad works\b|\bbtp\b|\bentrepreneur\b|\bconstrutora\b|\bconstru[çc][ãa]o\b|\bempreiteir\w+\b|\bujenzi\b|\bmkandarasi\b|工程|建筑|施工",
    "采矿采石": r"\bmin(?:e|es|ing|ers?)\b|\bquarr(?:y|ies)\b|\bcarri[èe]res?\b|\bminier\w*\b|\bminera[çc][ãa]o\b|\bminas?\b|\bpedreiras?\b|\bmgodi\b|\bmigodi\b|\buchimbaji\b|矿|采石",
    "建材生产或贸易": r"\bbuilding materials?\b|\bhardware (?:shop|store|business)\b|\bcement (?:factory|plant|dealer|business)\b|\bbrick (?:factory|maker)\w*\b|\bblock (?:factory|making)\b|\btiles?\b|\bmat[ée]riaux de construction\b|\bmateria(?:l|is) de constru[çc][ãa]o\b|\bvifaa vya ujenzi\b|建材|水泥厂|砖厂|瓷砖",
    "农业林业": r"\bfarm(?:s|er|ers|ing)?\b|\bagri\w*\b|\btimber\b|\blogging\b|\bforest\w*\b|\bplantations?\b|\bagricol\w+\b|\bferme\b|\bfazenda\b|\bkilimo\b|\bmkulima\b|农场|农业|林业|种植",
    "油气能源": r"\boil (?:and|&) gas\b|\bpetroleum\b|\bfuel (?:station|business|company|distribut\w+)\b|\bpower plant\b|\benergy\b|\bsolar\b|\bp[ée]trol\w+\b|\bpetr[óo]leo\b|\benergia\b|石油|油气|能源|加油站",
    "车辆贸易": SELLER,
    "设备租赁": r"\b(?:equipment|truck|machine\w*|plant) (?:rental|hire|leasing)\b|\brent(?:ing)? out\b|\bleasing\b|\blocation d['’](?:engins|[ée]quipements?)\b|\blocation de camions?\b|\baluguel\b|\blocadora\b|\bkukodisha\b|租赁|出租",
    "环卫市政": r"\bmunicipal\w*\b|\b(?:city|town|county) council\b|\bwaste (?:management|collection)\b|\bgarbage collection\b|\bsanitation\b|\bvoirie\b|\bprefeitura\b|环卫|市政",
    "其他": r"(?!x)x"}.items()}
ROLE = {k: rx(p) for k, p in {
    "运输服务商": HAULER,
    "工程承包商": r"\b(?:sub)?contractors?\b|\bconstruction company\b|\bentrepreneur\b|\bempreiteir\w+\b|\bconstrutora\b|\bmkandarasi\b|承包|工程公司",
    "货主自运": r"\bour own (?:goods|products?|cargo|materials?|stones?|cement)\b|\bnos propres (?:marchandises|produits)\b|\bnossos? pr[óo]prios? (?:produtos?|carga)\b|自己的货|自产自运",
    "车队经营者": r"\b(?:own|our|my) (?:own )?fleet\b|\bfleet (?:owner|operator)\b|\b(?:i|we) (?:have|own|run|operate) \w+ (?:trucks|lorries)\b|\b(?:notre|ma) flotte\b|\b(?:nossa|minha) frota\b|车队",
    "车辆经销商": SELLER,
    "采购代理": r"\bagents?\b|\bon behalf\b|\bprocurement\b|\bbuying for (?:my|a|our) (?:client|customer|boss|friend)\b|\bfor my (?:client|customer|boss|friend)\b|\bmandataire\b|\bpour mon (?:client|patron|ami)\b|\bpara (?:o )?meu (?:cliente|patr[ãa]o|amigo)\b|\bwakala\b|代购|代理|帮(?:朋友|客户|老板)",
    "设备出租方": r"\brent(?:ing)? out\b|\b(?:equipment|truck) (?:rental|hire)\b|\bfor hire\b|\bleasing\b|\blocadora\b|出租",
    "个人车主": r"\bowner[- ]?(?:driver|operator)\b|\bi (?:drive|own) (?:my|a) (?:own )?truck\b|\bchauffeur propri[ée]taire\b|个人车主|自己开车"}.items()}
REASON = {k: rx(p) for k, p in {
    "首购": r"\b(?:my|our) first (?:truck|time|one)\b|\bfirst[- ]time (?:buyer|buying)\b|\bpremier camion\b|\bprimeir[oa] (?:caminh[ãa]o|vez)\b|\bmara ya kwanza\b|首次买|第一(?:台|次买)",
    "扩充车队": r"\b(?:\w+ )?more (?:trucks?|units?|for)\b|\b(?:one|two|three|four|five|\d+) more\b|\bexpand\w*\b|\badd(?:itional|ing)?\b.{0,20}\b(?:trucks?|fleet|units?)\b|\bgrow\w* (?:my|our) fleet\b|\bagrandir\b|\b\w+ camions? de plus\b|\bampliar\b|\bmais (?:um|dois|tr[êe]s|\d+)\b|\bkuongeza\b|扩(?:充|大)?车队|加车|再(?:买|加)\w?台",
    "替换旧车": r"\breplac(?:e|ing|ement)\b|\bremplacer\b|\bsubstituir\b|\bkubadilisha\b|替换|换掉|淘汰旧车",
    "新项目": r"\bnew (?:projects?|contracts?|sites?|job)\b|\bnouveaux? (?:projets?|contrats?|chantiers?)\b|\bnov[oa]s? (?:projetos?|contratos?|obras?)\b|\bmradi mpya\b|新(?:项目|合同|工地)",
    "转售": r"\bre-?s(?:ale|ell\w*)\b|\bfor (?:my )?stock\b|\bto sell\b|\brevendre\b|\brevend\w+\b|\bestoque\b|\bkuuza\b|转售|倒卖|备库存|备货",
    "出租": r"\bto rent out\b|\bfor (?:hire|rental)\b|\blease (?:them )?out\b|\bpour (?:la )?location\b|\bpara alugar\b|\bkukodisha\b|用来出租|拿去出租",
    "其他": r"(?!x)x"}.items()}

ROAD = [(zh, rx(p)) for zh, p in (
    ("平路", r"\bflat\b|\bno (?:steep )?(?:hills?|slopes?|climbs?)\b|\bnot? (?:very )?(?:steep|hilly)\b|\bplat(?:e|es)?\b|\bplan[oa]s?\b|\btambarare\b|平路|没有(?:陡|长)?坡"),
    ("铺装路", r"\b(?:paved|tarmac(?:ked)?|tarred?|asphalt\w*|sealed|highway)\b|\bgoudron\w*\b|\basfalt\w+\b|\bpavimentad\w+\b|\blami\b|柏油|沥青|水泥路|铺装"),
    ("土路", r"\b(?:dirt|earth|unpaved|dusty|murram|off[- ]?road)\b|\bpiste\b|\bterra batida\b|\bvumbi\b|土路|非铺装"),
    ("碎石路", r"\bgravel\b(?=.{0,12}\b(?:roads?|tracks?|surface)\b)|\broutes? (?:en|de) gravier\b|\bestradas? de (?:cascalho|brita)\b|\bbarabara ya (?:changarawe|kokoto)\b|碎石路|砂石路"),
    ("泥泞", r"\bmudd?y?\b|\bboue(?:use)?s?\b|\blama(?:cent[oa])?s?\b|\bmatope\b|泥泞|烂泥"),
    ("矿区道路", r"\b(?:mine|mining|quarry) (?:roads?|site|area|pit)\b|\bin(?:side)? the (?:mine|quarry|pit)\b|矿区|采石场内"),
    ("山区", r"\bmountain\w*\b|\bhill(?:y|s)\b|\bmontagn\w+\b|\bmontanh\w+\b|\bmilima\b|山区|山路"),
    ("陡坡/长坡", r"\bsteep\b|\bslopes?\b|\b(?:long )?climbs?\b|\bgradients?\b|\bpentes?\b|\bsubidas?\b|\bmteremko\b|陡坡|长坡|爬坡"),
    ("颠簸烂路", r"\b(?:rough|bad|bumpy|poor|terrible)\b|\bpotholes?\b|\bmauvais\w*\b|\bruins?\b|\bburac\w+\b|\bmbaya\b|\bmbovu\b|烂路|颠簸|坑洼|路况差"),
    ("城区", r"\b(?:in|inside|around) (?:the )?(?:city|town)\b|\ben ville\b|\bna cidade\b|\bmjini\b|城区|市内"),
    ("混合路面", r"\bmixed\b|\bmixte\b|\bmist[oa]\b|混合路"),
)]

SITES = [(zh, rx(p)) for zh, p in (
    ("采石场", r"\bquarry\b|\bcarri[èe]re\b|\bpedreira\b|\bmachimbo\b|采石场"), ("破碎站", r"\bcrusher\b|\bcrushing plant\b|\bconcasseur\b|\bbritador\b|破碎站"),
    ("矿区", r"\bmines?\b|\bmine site\b|\bmina\b|\bmgodi\b|矿区|矿山"), ("工地", r"\b(?:construction )?site\b|\bchantier\b|\bobra\b|工地"),
    ("选厂", r"\b(?:processing )?plant\b|\busine\b|\bf[áa]brica\b|\bkiwanda\b|工厂|选厂"), ("港口", r"\bport\b|\bporto\b|\bbandari\b|港口"),
    ("农场", r"\bfarm\b|\bferme\b|\bfazenda\b|\bshamba\b|农场"), ("仓库", r"\bwarehouse\b|\bdepot\b|\bentrep[ôo]t\b|\barmaz[ée]m\b|\bghala\b|仓库"),
    ("市区", r"\b(?:town|city)\b|\bville\b|\bcidade\b|\bmji\b|市区|城里"), ("冶炼厂", r"\bsmelter\b|\bfonderie\b|冶炼厂"))]

VEHICLE = [(zh, rx(p)) for zh, p in (
    ("自卸车", r"\btippers?\b|\bdump(?:er|ers|ing)?(?: trucks?)?\b|\bbennes?\b|\bbasculantes?\b|\bca[çc]amba\b|\bmabehewa ya kumwaga\b|自卸|翻斗|泥头"),
    ("牵引车", r"\btractor(?:s| heads?| units?| trucks?)?\b|\btruck heads?\b|\bprime movers?\b|\btracteurs?(?: routiers?)?\b|\bcavalo mec[âa]nico\b|\btratores?\b|牵引|车头"),
    ("随车吊", r"\btruck[- ]mounted crane\b|\bcrane trucks?\b|\bcamions? grue\b|\bcaminh[ãa]o munck\b|随车吊"),
    ("吊车", r"\bcranes?\b|\bgrues?\b|\bguindastes?\b|吊车|起重机"),
    ("搅拌车", r"\b(?:concrete )?mixers?\b|\btoupies?\b|\bmalaxeur\b|\bbetoneiras?\b|搅拌"),
    ("洒水车", r"\bwater (?:trucks?|bowsers?|tankers?)\b|\bciterne [àa] eau\b|\bcaminh[ãa]o[- ]pipa\b|洒水"),
    ("油罐车", r"\b(?:fuel|oil) (?:tankers?|bowsers?|trucks?)\b|\btankers?\b|\bciternes?\b|\btanque\b|油罐|罐车"),
    ("半挂车", r"\b(?:semi[- ]?)?trailers?\b|\bremorques?\b|\bsemi[- ]remorques?\b|\breboques?\b|\bcarretas?\b|\btrela\b|\btela\b|半挂|挂车|低板"),
    ("载货车", r"\b(?:cargo|flatbed|box|lorry) trucks?\b|\blorr(?:y|ies)\b|\bcamions? plateau\b|\bcaminh[ãa]o de carga\b|\blori\b|载货|平板车|厢货"),
    ("垃圾车", r"\bgarbage trucks?\b|垃圾车"),
)]
WORK = [(zh, rx(p)) for zh, p in (
    ("吊装作业", r"\blift(?:ing)?\b|\bhoist\w*\b|\bcranes?\b|\blevage\b|\bgrues?\b|\bi[çc]amento\b|\bkuinua\b|吊装|起重"),
    ("混凝土搅拌", r"\b(?:concrete )?mix(?:er|ing)\b|\bb[ée]ton\b|\bconcreto\b|\bbet[ãa]o\b|搅拌"),
    ("洒水", r"\bwater(?:ing)? (?:the )?roads?\b|\bspray\w* water\b|\bdust (?:control|suppression)\b|\barrosage\b|洒水"))]

# —— 国家：中文名 ← 各语言写法 ——
COUNTRY = [(zh, rx(p)) for zh, p in (
    ("坦桑尼亚", r"\btanzani[ae]n?\b|坦桑尼亚|坦桑"), ("肯尼亚", r"\bkenyan?\b|\bqu[êe]nia\b|肯尼亚"), ("乌干达", r"\bugandan?\b|\bouganda\b|乌干达"),
    ("卢旺达", r"\brwandan?\b|\bruanda\b|卢旺达"), ("布隆迪", r"\bburundi\b|布隆迪"), ("赞比亚", r"\bzambian?\b|\bzambie\b|\bz[âa]mbia\b|赞比亚"),
    ("津巴布韦", r"\bzimbabwe(?:an)?\b|\bzimb[áa]bue\b|津巴布韦"), ("马拉维", r"\bmalawi(?:an)?\b|马拉维"), ("莫桑比克", r"\bmozambi(?:que|can)\b|\bmo[çc]ambique\b|\bmsumbiji\b|莫桑比克"),
    ("刚果（金）", r"\bdr ?congo\b|\bd\.?r\.?c\.?\b|\brdc\b|\bcongo[- ]kinshasa\b|\bdemocratic republic of (?:the )?congo\b|刚果[（(]?金"), ("刚果（布）", r"\bcongo[- ]brazzaville\b|\brepublic of (?:the )?congo\b|刚果[（(]?布"),
    ("安哥拉", r"\bangolan?\b|安哥拉"), ("纳米比亚", r"\bnamibian?\b|\bnamibie\b|\bnam[íi]bia\b|纳米比亚"), ("博茨瓦纳", r"\bbotswana\b|博茨瓦纳"),
    ("南非", r"\bsouth africa\b|\bafrique du sud\b|\b[áa]frica do sul\b|\bafrika kusini\b|南非"), ("马达加斯加", r"\bmadagascar\b|马达加斯加"),
    ("埃塞俄比亚", r"\bethiopian?\b|\b[ée]thiopie\b|\beti[óo]pia\b|埃塞俄比亚"), ("吉布提", r"\bdjibouti\b|吉布提"), ("索马里", r"\bsomali(?:a|land)\b|\bsomalie\b|索马里"),
    ("南苏丹", r"\bsouth sudan\b|\bsoudan du sud\b|南苏丹"), ("苏丹", r"(?<!south )\bsudan\b|\bsoudan\b(?! du sud)|(?<!南)苏丹"), ("厄立特里亚", r"\beritrea\b|厄立特里亚"),
    ("尼日利亚", r"\bnigerian?\b|\bnig[ée]ria\b|尼日利亚"), ("尼日尔", r"\bniger\b|尼日尔"), ("加纳", r"\bghana(?:ian)?\b|\bgana\b|加纳"), ("科特迪瓦", r"\bc[ôo]te d['’]?ivoire\b|\bivory coast\b|\bcosta do marfim\b|科特迪瓦"),
    ("塞内加尔", r"\bs[ée]n[ée]gal\b|塞内加尔"), ("马里", r"\bmali\b|(?<!索)马里"), ("布基纳法索", r"\bburkina(?: faso)?\b|布基纳"), ("几内亚比绍", r"\bguinea[- ]bissau\b|\bguin[ée][e]?[- ]bissau\b|几内亚比绍"),
    ("赤道几内亚", r"\bequatorial guinea\b|\bguin[ée]e [ée]quatoriale\b|赤道几内亚"), ("几内亚", r"(?<!equatorial )\bguin(?:ea|[ée]e?|[ée])\b(?![- ]bissau| [ée]quatoriale)|(?<!赤道)几内亚(?!比绍)"),
    ("塞拉利昂", r"\bsierra leone\b|塞拉利昂"), ("利比里亚", r"\bliberia\b|利比里亚"), ("多哥", r"\btogo\b|多哥"), ("贝宁", r"\bb[ée]nin\b|贝宁"),
    ("喀麦隆", r"\bcamero(?:on|un)\b|\bcamar[õo]es\b|喀麦隆"), ("加蓬", r"\bgabon\b|\bgab[ãa]o\b|加蓬"), ("乍得", r"\b(?:tchad|chad)\b|乍得"), ("中非", r"\bcentral african republic\b|\bcentrafrique\b|中非共和国"),
    ("冈比亚", r"\b(?:the )?gambia\b|\bgambie\b|冈比亚"), ("毛里塔尼亚", r"\bmauritani[ae]\b|毛里塔尼亚"), ("毛里求斯", r"\bmauritius\b|毛里求斯"),
    ("埃及", r"\begypt(?:ian)?\b|\b[ée]gypte\b|\begi?to\b|埃及"), ("利比亚", r"\blibyan?\b|\blibye\b|利比亚"), ("突尼斯", r"\btunisi[ae]\b|突尼斯"), ("阿尔及利亚", r"\balgeri[ae]\b|\balg[ée]rie\b|阿尔及利亚"), ("摩洛哥", r"\bmorocco\b|\bmaroc\b|\bmarrocos\b|摩洛哥"),
    ("莱索托", r"\blesotho\b|莱索托"), ("斯威士兰", r"\b(?:eswatini|swaziland)\b|斯威士兰"), ("阿联酋", r"\b(?:uae|dubai|united arab emirates)\b|阿联酋|迪拜"), ("沙特", r"\bsaudi(?: arabia)?\b|沙特"),
    ("中国", r"\b(?:china|chine|uchina)\b|中国"), ("菲律宾", r"\bphilippines\b|菲律宾"), ("越南", r"\bvietnam\b|越南"), ("巴基斯坦", r"\bpakistan\b|巴基斯坦"), ("俄罗斯", r"\brussia\b|俄罗斯"), ("乌兹别克斯坦", r"\buzbekistan\b|乌兹别克"), ("哈萨克斯坦", r"\bkazakhstan\b|哈萨克"),
)]
# —— 港口：标准名 → (所在国, 写法)。中国港口是起运港 ——
PORT = [(name, where, rx(p)) for name, where, p in (
    ("Dar es Salaam", "坦桑尼亚", r"\bdar[- ]es[- ]salaam?\b|\bdar\b|\bdsm\b|达累斯萨拉姆|达市"), ("Tanga", "坦桑尼亚", r"\btanga\b|坦噶"), ("Mtwara", "坦桑尼亚", r"\bmtwara\b"), ("Zanzibar", "坦桑尼亚", r"\bzanzibar\b|桑给巴尔"),
    ("Mombasa", "肯尼亚", r"\bmombas+a\b|蒙巴萨"), ("Lamu", "肯尼亚", r"\blamu\b"), ("Beira", "莫桑比克", r"\bbeira\b|贝拉"), ("Maputo", "莫桑比克", r"\bmaputo\b|马普托"), ("Nacala", "莫桑比克", r"\bnacala\b|纳卡拉"),
    ("Durban", "南非", r"\bdurban\b|德班"), ("Cape Town", "南非", r"\bcape town\b|开普敦"), ("Walvis Bay", "纳米比亚", r"\bwalvis(?: ?bay)?\b|鲸湾|沃尔维斯"), ("Luanda", "安哥拉", r"\bluanda\b|罗安达"), ("Lobito", "安哥拉", r"\blobito\b|洛比托"),
    ("Matadi", "刚果（金）", r"\bmatadi\b|马塔迪"), ("Boma", "刚果（金）", r"\bboma\b"), ("Pointe-Noire", "刚果（布）", r"\bpointe[- ]noire\b|黑角"), ("Libreville", "加蓬", r"\blibreville\b"), ("Owendo", "加蓬", r"\bowendo\b"),
    ("Douala", "喀麦隆", r"\bdouala\b|杜阿拉"), ("Kribi", "喀麦隆", r"\bkribi\b|克里比"), ("Lagos", "尼日利亚", r"\blagos\b|拉各斯"), ("Apapa", "尼日利亚", r"\bapapa\b"), ("Tin Can Island", "尼日利亚", r"\btin ?can\b"), ("Lekki", "尼日利亚", r"\blekki\b"), ("Onne", "尼日利亚", r"\bonne\b"), ("Port Harcourt", "尼日利亚", r"\bport harcourt\b"),
    ("Cotonou", "贝宁", r"\bcotonou\b|科托努"), ("Lomé", "多哥", r"\blom[ée]\b|洛美"), ("Tema", "加纳", r"\btema\b|特马"), ("Takoradi", "加纳", r"\btakoradi\b"), ("Abidjan", "科特迪瓦", r"\babidjan\b|阿比让"), ("San Pédro", "科特迪瓦", r"\bsan p[ée]dro\b"),
    ("Monrovia", "利比里亚", r"\bmonrovia\b|蒙罗维亚"), ("Freetown", "塞拉利昂", r"\bfreetown\b|弗里敦"), ("Conakry", "几内亚", r"\bconakry\b|科纳克里"), ("Bissau", "几内亚比绍", r"(?<!guinea[- ])(?<!guin[ée]e[- ])\bbissau\b"), ("Dakar", "塞内加尔", r"\bdakar\b|达喀尔"), ("Banjul", "冈比亚", r"\bbanjul\b"), ("Nouakchott", "毛里塔尼亚", r"\bnouakchott\b"),
    ("Djibouti", "吉布提", r"\bdjibouti\b|吉布提"), ("Berbera", "索马里", r"\bberbera\b"), ("Mogadishu", "索马里", r"\bmogadishu\b|摩加迪沙"), ("Port Sudan", "苏丹", r"\bport sudan\b|苏丹港"), ("Massawa", "厄立特里亚", r"\bmassawa\b"),
    ("Toamasina", "马达加斯加", r"\b(?:toamasina|tamatave)\b"), ("Port Louis", "毛里求斯", r"\bport louis\b"), ("Alexandria", "埃及", r"\balexandria\b|亚历山大"), ("Port Said", "埃及", r"\bport said\b|塞得港"), ("Sokhna", "埃及", r"\b(?:ain )?sokhna\b"),
    ("Casablanca", "摩洛哥", r"\bcasablanca\b|卡萨布兰卡"), ("Algiers", "阿尔及利亚", r"\balg(?:iers|er)\b"), ("Tripoli", "利比亚", r"\btripoli\b"), ("Jebel Ali", "阿联酋", r"\bjebel ali\b"), ("Jeddah", "沙特", r"\bjeddah\b"), ("Karachi", "巴基斯坦", r"\bkarachi\b"), ("Manila", "菲律宾", r"\bmanila\b"),
    ("青岛", "中国", r"\bqingdao\b|青岛"), ("上海", "中国", r"\bshanghai\b|上海"), ("天津", "中国", r"\b(?:tianjin|xingang)\b|天津"), ("连云港", "中国", r"\blianyungang\b|连云港"), ("宁波", "中国", r"\bningbo\b|宁波"), ("广州", "中国", r"\b(?:guangzhou|nansha|huangpu)\b|广州|南沙"), ("深圳", "中国", r"\b(?:shenzhen|yantian|shekou)\b|深圳"), ("烟台", "中国", r"\byantai\b|烟台"),
)]
# —— 内陆城市 → 所在国：用来标「地点匹配」的国家，也用来认出「内陆城市被说成海港」 ——
CITY = [(name, where, rx(r"\b(?:" + p + r")\b")) for name, where, p in (
    ("Ndola", "赞比亚", "ndola"), ("Lusaka", "赞比亚", "lusaka"), ("Kitwe", "赞比亚", "kitwe"), ("Solwezi", "赞比亚", "solwezi"), ("Chingola", "赞比亚", "chingola"), ("Nakonde", "赞比亚", "nakonde"), ("Livingstone", "赞比亚", "livingstone"),
    ("Lubumbashi", "刚果（金）", "lubumbashi"), ("Kolwezi", "刚果（金）", "kolwezi"), ("Likasi", "刚果（金）", "likasi"), ("Goma", "刚果（金）", "goma"), ("Bukavu", "刚果（金）", "bukavu"), ("Kinshasa", "刚果（金）", "kinshasa"), ("Brazzaville", "刚果（布）", "brazzaville"),
    ("Kampala", "乌干达", "kampala"), ("Kigali", "卢旺达", "kigali"), ("Bujumbura", "布隆迪", "bujumbura"), ("Nairobi", "肯尼亚", "nairobi"), ("Kisumu", "肯尼亚", "kisumu"), ("Nakuru", "肯尼亚", "nakuru"), ("Eldoret", "肯尼亚", "eldoret"),
    ("Dodoma", "坦桑尼亚", "dodoma"), ("Arusha", "坦桑尼亚", "arusha"), ("Mwanza", "坦桑尼亚", "mwanza"), ("Mbeya", "坦桑尼亚", "mbeya"), ("Morogoro", "坦桑尼亚", "morogoro"), ("Tunduma", "坦桑尼亚", "tunduma"), ("Geita", "坦桑尼亚", "geita"),
    ("Harare", "津巴布韦", "harare"), ("Bulawayo", "津巴布韦", "bulawayo"), ("Mutare", "津巴布韦", "mutare"), ("Lilongwe", "马拉维", "lilongwe"), ("Blantyre", "马拉维", "blantyre"), ("Tete", "莫桑比克", "tete"), ("Nampula", "莫桑比克", "nampula"),
    ("Johannesburg", "南非", "johannesburg|joburg"), ("Gaborone", "博茨瓦纳", "gaborone"), ("Windhoek", "纳米比亚", "windhoek"), ("Huambo", "安哥拉", "huambo"), ("Addis Ababa", "埃塞俄比亚", "addis(?: ababa)?"), ("Juba", "南苏丹", "juba"), ("Khartoum", "苏丹", "khartoum"), ("Hargeisa", "索马里", "hargeisa"),
    ("Bamako", "马里", "bamako"), ("Ouagadougou", "布基纳法索", "ouaga(?:dougou)?"), ("Niamey", "尼日尔", "niamey"), ("N'Djamena", "乍得", "n['’]?djamena"), ("Bangui", "中非", "bangui"), ("Yaoundé", "喀麦隆", "yaound[ée]"), ("Kumasi", "加纳", "kumasi"), ("Accra", "加纳", "accra"), ("Tamale", "加纳", "tamale"),
    ("Abuja", "尼日利亚", "abuja"), ("Kano", "尼日利亚", "kano"), ("Ibadan", "尼日利亚", "ibadan"), ("Yamoussoukro", "科特迪瓦", "yamoussoukro"), ("Bouaké", "科特迪瓦", "bouak[ée]"), ("Antananarivo", "马达加斯加", "antananarivo|tana"), ("Cairo", "埃及", "cairo"),
    ("北京", "中国", "beijing"), ("济南", "中国", "jinan"), ("义乌", "中国", "yiwu"), ("佛山", "中国", "foshan"),
)]

# —— 单位和口径 ——
KM = rx(r"\bkms?\b|(?<=\d)kms?\b|\bkilom[eè]t(?:er|re)s?\b|\bquil[ôo]met\w+\b|\bkilomita\b|公里|千米")
MILE = rx(r"\bmi\b|(?<=\d)mi\b|\bmiles?\b|\bmilles?\b|\bmaili\b|英里")
ONE_WAY = rx(r"\bone[- ]?way\b|\beach way\b|\bper way\b|\bsingle (?:trip|way)\b|\baller simple\b|(?<!aller[- ])(?<!aller )\bl['’]aller\b|\bs[óo] (?:de )?ida\b|\bpor trecho\b|\bkwenda tu\b|\bnjia moja\b|单程|单边")
ROUND = rx(r"\bround[- ]?trip\b|\bboth ways\b|\b(?:there|go) and back\b|\bto and fro\b|\baller[- ]?(?:et[- ])?retour\b|\bida e volta\b|\bkwenda na kurudi\b|往返|来回|双程")
DAILY = rx(r"\b(?:per|a|each|every) day\b|\bdaily\b|/ ?day\b|\bpar jour\b|\bpor dia\b|\bkwa siku\b|\bkila siku\b|每天|每日|一天")
WEEKLY = rx(r"\b(?:per|a|each|every) week\b|\bweekly\b|\bpar semaine\b|\bpor semana\b|\bkwa wiki\b|每周|一周")
MONTHLY = rx(r"\b(?:per|a|each|every) month\b|\bmonthly\b|/ ?month\b|\bpar mois\b|\bpor m[êe]s\b|\bkwa mwezi\b|每月|一个月")
PER_TRIP = rx(r"\b(?:per|a|each|every) (?:trip|load|truck ?load|truck|run|time)\b|/ ?(?:trip|load)\b|\bat a time\b|\bpar (?:voyage|trajet|chargement|tour|camion)\b|\bpor (?:viagem|carga|caminh[ãa]o)\b|\bkwa (?:safari|tripu)\b|\bkila safari\b|每[趟车次]|一[趟车]")
METRIC = rx(r"\btonnes?\b|\bmetric tons?\b|\bm\.?t\.?\b|(?<=\d)mt\b|\btoneladas?\b|\btani\b|公吨|吨")
TONS = rx(r"\btons?\b|(?<=\d)tons?\b|\bt\b|(?<=\d)t\b")
KG = rx(r"\bkgs?\b|(?<=\d)kgs?\b|\bkilos?\b|公斤|千克")
CUBE = rx(r"m3\b|m³|\bcbm\b|\bcubic\b|\bcubes?\b|\bm[èe]tres? cubes?\b|立方|(?<=\d)方")
GROSS = rx(r"\bgross\b|\bg\.?v\.?w\b|\btotal weight\b|\bptac\b|\bpeso bruto\b|总重")
RATED = rx(r"\bpayloads?\b|\bcapacit(?:y|é|e)\b|\brated\b|\bcharge utile\b|\bcapacidade\b|\buwezo\b|额定|载重量")
TARGET = rx(r"\b(?:want|need|like|hope|plan)\w*\b.{0,30}\b(?:carry|load|haul)\b|\bveux transporter\b|\bquero carregar\b|想(?:拉|装)|要能(?:拉|装)")
CARRY = rx(r"\b(?:carry(?:ing)?|carries|load(?:ing|s)?|haul(?:ing|s)?|transport(?:ing|s|er|ons|era|amos|o)?|move|moving|charge(?:r|ons)?|carreg\w+|lev(?:ar|amos)|(?:tuna|nina|ku)?beba|(?:tuna|nina)safirisha)\b|拉|装|运")
ODO = rx(r"\bmileage\b|\bodometer\b|\bkm reading\b|\balready (?:run|done|driven)\b|\bkilom[ée]trage\b|\bquilometragem\b|里程表|已跑|跑了")
FUELUSE = rx(r"\b(?:per|/|aux|por|kwa) ?100 ?km\b|\b(?:litres?|liters?|l) ?(?:/|per)\b|\bconsumption\b|\bconsommation\b|\bconsumo\b|油耗|百公里|\bkm ?/ ?h\b|\bkmh\b|时速")
SEA = rx(r"\bby sea\b|\bsea (?:freight|distance)\b|\bvessel\b|\bshipping distance\b|\bnautical\b|海运|船运")
APPROX = rx(r"\b(?:about|around|approx\w*|roughly|nearly|almost|some)\b|~|≈|\benviron\b|\b[àa] peu pr[èe]s\b|\bcerca de\b|\baproximadamente\b|\bmais ou menos\b|\b(?:takriban|karibu|kama)\b|大约|大概|约|左右|差不多")
LONG = [(z, rx(p)) for z, p in (("长途", r"\blong[- ](?:distance|haul)\b|\blongue distance\b|\blonga dist[âa]ncia\b|\bmasafa marefu\b|长途"), ("短途", r"\bshort[- ](?:distance|haul)\b|\bcourte distance\b|\bcurta dist[âa]ncia\b|\bmasafa mafupi\b|短途|短倒"))]
EMPTY = rx(r"\b(?:return|come back|coming back|returns)\w* empty\b|\bempty (?:return|on the way back)\b|\bretour (?:[àa] )?vide\b|\bvolta\w* vazi[oa]\b|空车(?:返|回)|放空")
BACKHAUL = rx(r"\bload(?:ed|s)? both ways\b|\bback ?(?:haul|load)\b|\breturn (?:load|cargo)\b|\bcharg[ée] (?:aller et|au) retour\b|回程(?:有货|带货)|双向(?:载货|有货)")
TRIPS = rx(r"\btrips?\b|\bruns?\b|\bvoyages?\b|\btours?\b|\bviage(?:m|ns)\b|\bsafari\b|趟|车次")
HOURS = rx(r"\bhours?\b|\bhrs?\b|\bheures?\b|\bhoras?\b|\bmasaa\b|小时")
TERM = rx(r"\b(fob|cif|cfr|c ?& ?f|cnf|exw|fca|cpt|cip|dap|ddp)\b")

# —— 说话的语气 ——
NEG = rx(r"\b(?:no more|no longer|not|never|without|don['’]?t|doesn['’]?t|isn['’]?t|aren['’]?t|stop(?:ped)?|forget)\b|^\s*no\b(?!,)|\bplus de\b|\b(?:ne|n['’])\b.{0,14}\b(?:pas|plus)\b|\bpas de\b|\bn[ãa]o\b|\bsem\b|\bhapana\b|\bhatu\w{3,}\b|\bsio\b|不(?:再|用|要|是|拉|去)|没有|别")
CHANGE = rx(r"\b(?:only|just|now|instead|actually|changed?|correction|sorry|rather|no more|no longer|not .{1,30} but)\b|\b(?:maintenant|seulement|plut[ôo]t|en fait|finalement|uniquement)\b|\b(?:agora|apenas|somente|na verdade|em vez)\b|\b(?:sasa|tu|badala|samahani)\b|改(?:成|为|到)|现在|只(?:要|拉|发|报|去)|其实|不是.{1,20}是|更正")
ONLY = rx(r"\b(?:only|just|instead|no more|no longer|changed?)\b|\b(?:seulement|uniquement|plut[ôo]t)\b|\b(?:apenas|somente|em vez)\b|\b(?:tu|badala)\b|只(?:要|拉|发|报|去)|改(?:成|为|到)")
CANCEL = rx(r"\bcancel\w*\b|\bno longer need\b|\bforget (?:the|about)\b|\bannul\w+\b|\bcancelar\b|\bghairi\b|取消|不要了|不买了")
EITHER = rx(r"\b(?:or|both|either|and also|as well as|ou|ambos|les deux|ou bien|au|zote|kama)\b|&|/|或|还是|两个|都")
PRICE = rx(r"\b(?:how much|price|prices|quote|quotation|cost|rate|freight)\b|\b(?:combien|prix|devis|tarif)\b|\b(?:quanto|pre[çc]o|cota[çc][ãa]o)\b|\b(?:bei|ngapi|gharama)\b|多少钱|报价|价格|运费")
CANYOU = rx(r"\b(?:can|could|do|will|is it possible)\b.{0,20}\b(?:you|ship|deliver|possible|send)\b|\bpouvez[- ]vous\b|\bpodem?\b|\bmnaweza\b|能(?:不能)?(?:到|发)|可以(?:到|发)吗")
AGREED = rx(r"\b(?:agree[ds]?|confirm(?:ed)?|deal|we (?:take|choose|go with)|final(?:ly)? (?:port|choice))\b|\bd['’]accord\b|\bconfirm[ée]\b|\bconfirmado\b|\bnimekubali\b|确定|定了|就(?:到|发)")
DELIVER = rx(r"\b(?:deliver(?:y|ed)?|destination|final|ship(?:ped|ping|ment)?|send|export|arrive)\b|\b(?:livr\w+|destination|exp[ée]di\w+)\b|\b(?:entreg\w+|destino|envi\w+)\b|\b(?:kupeleka|peleka|mpaka|fikisha|tuma)\b|交付|交车|目的|发往|发到|运到|送到")
USING = rx(r"\b(?:fleet|operat\w+|use[ds]?|using|run(?:s|ning)?|work(?:s|ing)?|haul\w*|carry\w*|transport\w*|site|project|mine|quarry|route|roads?|cross[- ]?border)\b|\b(?:flotte|exploit\w+|utilis\w+|travaill\w+|chantier|trajet)\b|\b(?:frota|oper\w+|us(?:ar|amos|ado)|trabalh\w+|obra|rota)\b|\b(?:tunatumia|kutumia|kazi|mradi|safari)\b|使用|运营|用车|跑|干活|工地|项目|车队")
THIRD = rx(r"\b(?:my|our|the|a) (?:client|customer|buyer|friend|end[- ]?user)s?\b|\b(?:mon|notre|mes) (?:clients?|ami)\b|\b(?:meu|nosso) (?:cliente|amigo)\b|\b(?:mteja|rafiki) (?:wangu|wetu)\b|(?:我|我们)的?客户|朋友|下游")
THEY = rx(r"^\s*(?:they|he|she|his|her|their|ils?|elles?|eles?|elas?)\b|^\s*他")
SERVE = rx(r"\bfor (?:a|an|the|some|several|one|local|big|\w+) ?(?:\w+ )?(?:mines?|mining|quarr\w+|construction|contractors?|cement|sugar|oil|factor\w+|compan\w+|farms?)\b|\bserv(?:e|es|ing)\b|\bpour (?:une|la|les|des) (?:mines?|carri[èe]res?|entreprises?|soci[ée]t[ée]s?)\b|\bpara (?:uma?|as?|os?) (?:minas?|empresas?|construtoras?)\b|给.{0,8}(?:矿|工程|公司|厂)")
SELLS = rx(r"\b(?:sell|sells|selling|shop|vends?|vendons|vendo|vendemos|nauza|tunauza)\b|卖|开店")
OWNED = rx(r"\b(?:i|we) (?:already |currently )?(?:have|own|run|operate)(?: got)?\b|\b(?:j['’]ai|nous avons)\b|\b(?:tenho|temos)\b|\b(?:nina|tuna)\b(?=\s+\w*\s*(?:magari|malori|lori))|(?:已经?有|我有|我们有|现有)")
WANT = rx(r"\b(?:want|need|buy|order|looking for|interested|more|require|purchase|quote)\w*\b|\b(?:veux|voudrai\w*|besoin|achet\w+|cherche)\b|\b(?:quero|preciso|comprar|mais)\b|\b(?:nataka|tunataka|nahitaji|kununua)\b|想买|要买|需要|再买|采购|要")
YES = rx(r"^\W*(?:yes|yeah|yep|correct|right|exactly|oui|exact(?:ement)?|sim|isso|ndiyo|ndio|是的?|对的?|没错)[\s.!,]*$")
WEAK_YES = rx(r"^\W*(?:ok(?:ay)?|sawa|d['’]accord|t[áa] bom|好的?|嗯)[\s.!,]*$")
VISIT = rx(r"\b(?:visit(?:ing|ed)?|travel(?:l?ing)?|trip to|came to|coming to|arriv\w+|en voyage|en visite|visitando|viajando|natembelea)\b|到访|出差|来(?:中国|广州)")
LIVE = rx(r"\b(?:live|living|stay(?:ing)?|reside|j['’]habite|moro|vivo|naishi)\b|住在")
REGISTER = rx(r"\bregistered\b|\bimmatricul\w+\b|\bregistrad\w+\b|注册")
BASED = rx(r"\b(?:based|located|office|head ?quarter\w*|company (?:is )?in|operate from|we are in|i am (?:in|from)|i['’]m (?:in|from)|we['’]re (?:in|from)|from)\b|\b(?:bas[ée]s?|situ[ée]e?s?|bureau|si[èe]ge)\b|\b(?:sediad\w+|escrit[óo]rio|localizad\w+|sou de|somos de)\b|\b(?:ofisi|tupo|nipo|natoka)\b|总部|公司在|办公|位于|我在")
ASK_LOAD = rx(r"\b(?:how (?:many|much)|what)\b.{0,40}\b(?:ton\w*|load|weight|carry)\b|\bcombien de tonnes\b|\bquantas toneladas\b|\btani ngapi\b|(?:多少|几)吨|每趟(?:装|拉)")
ASK_DIST = rx(r"\bhow (?:far|long|many (?:km|kilomet\w+|miles))\b|\bdistance\b|\bquelle distance\b|\bcombien de (?:km|kilom\w+)\b|\bdist[âa]ncia\b|\bumbali\b|多远|运距|多少公里")
ASK_WHERE = rx(r"\b(?:which|what) (?:country|city|place|destination)\b|\bwhere\b|\bquel(?:le)? (?:pays|ville)\b|\bqual (?:pa[íi]s|cidade)\b|\bnchi gani\b|\bwapi\b|哪个?(?:国家|城市)|哪里")

WORDS = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10, "twelve": 12, "fifteen": 15, "twenty": 20, "thirty": 30,
         "forty": 40, "fifty": 50, "un": 1, "une": 1, "deux": 2, "trois": 3, "quatre": 4, "cinq": 5, "dix": 10, "um": 1, "uma": 1, "dois": 2, "duas": 2, "três": 3, "quatro": 4, "cinco": 5,
         "moja": 1, "mbili": 2, "tatu": 3, "nne": 4, "tano": 5, "一": 1, "两": 2, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "八": 8, "十": 10}


def hits(table, text):
    """词典里在原话出现的标准名，按出现位置排，互相重叠的只留先匹配（更具体）的那个。"""
    out, used = [], []
    for row in table:
        for m in row[-1].finditer(text):
            if any(m.start() < b and a < m.end() for a, b in used):
                continue
            used.append((m.start(), m.end()))
            out.append((m.start(), row[:-1]))
    seen, names = set(), []
    for _, row in sorted(out, key=lambda x: x[0]):
        if row[0] not in seen:
            seen.add(row[0])
            names.append(row)
    return names


def cues(table, text):
    return [k for k, p in table.items() if p.search(text)]


# —— 建议追问：话题 → (中文意图, 各语言句子) ——
ASKS = {
    "lift": ("吊装作业先问吊重，决定选哪一款吊机", {"en": "What is the heaviest weight you need to lift, and at what working radius?", "fr": "Quel est le poids maximal à lever, et à quelle portée ?",
             "pt": "Qual é o peso máximo que precisa içar, e a que raio de trabalho?", "sw": "Uzito mkubwa zaidi unaohitaji kuinua ni kiasi gani, na kwa umbali gani?", "zh": "最重要吊多少吨，作业半径多大？"}),
    "port": ("客户要到岸价，先补上报价用的港口", {"en": "Which port should I use for your {term} quote?", "fr": "Quel port dois-je utiliser pour votre devis {term} ?",
             "pt": "Que porto devo usar na sua cotação {term}?", "sw": "Nitumie bandari gani kwenye bei yako ya {term}?", "zh": "{term} 报价按哪个港口算？"}),
    "choose": ("客户提了不止一个港口，确认按哪个报", {"en": "Which port would you like me to quote first?", "fr": "Pour quel port souhaitez-vous le devis en premier ?",
               "pt": "Para qual porto prefere a cotação primeiro?", "sw": "Ungependa nikupe bei ya bandari gani kwanza?", "zh": "先按哪个港口给您报价？"}),
    "basis": ("核实这个距离是单程还是往返", {"en": "Is that {what} one way or for the round trip?", "fr": "Est-ce {what} à l'aller simple ou aller-retour ?",
              "pt": "Esses {what} são só de ida ou ida e volta?", "sw": "Hizo {what} ni za kwenda tu au kwenda na kurudi?", "zh": "{what} 是单程还是往返？"}),
    "cargo": ("知道拉什么，才能配车厢和底盘", {"en": "What material will you mainly carry?", "fr": "Quel matériau allez-vous transporter principalement ?",
              "pt": "Que material vai transportar principalmente?", "sw": "Utabeba mzigo gani hasa?", "zh": "主要拉什么货？"}),
    "load": ("货物知道了，再问每趟装多少", {"en": "How many tonnes do you carry per trip?", "fr": "Combien de tonnes transportez-vous par voyage ?",
             "pt": "Quantas toneladas transporta por viagem?", "sw": "Unabeba tani ngapi kwa safari moja?", "zh": "每趟拉多少吨？"}),
    "distance": ("运距影响动力、油箱和轮胎配置", {"en": "How far is each trip, one way?", "fr": "Quelle est la distance par trajet, aller simple ?",
                 "pt": "Qual é a distância de cada viagem, só de ida?", "sw": "Kila safari ni kilomita ngapi, kwenda tu?", "zh": "每趟单程多远？"}),
    "contract": ("客户准备加车，问运输合同定了没有", {"en": "Have you secured the haulage contract yet?", "fr": "Avez-vous déjà obtenu le contrat de transport ?",
                 "pt": "Já fechou o contrato de transporte?", "sw": "Je, tayari umepata mkataba wa usafirishaji?", "zh": "运输合同签下来了吗？"}),
    "timing": ("已有项目，问什么时候要车到场", {"en": "When do you need the trucks on site?", "fr": "Quand avez-vous besoin des camions sur le chantier ?",
               "pt": "Quando precisa dos caminhões na obra?", "sw": "Unahitaji malori yafike lini kwenye mradi?", "zh": "什么时候需要车到工地？"}),
    "stock": ("经销商还没说终端需求，问是备库存还是有客户", {"en": "Are you buying for stock or for a specific customer?", "fr": "Achetez-vous pour votre stock ou pour un client précis ?",
              "pt": "Está comprando para estoque ou para um cliente específico?", "sw": "Unanunua kwa ajili ya kuuza baadaye au kwa mteja maalum?", "zh": "是备库存，还是已经有具体客户？"}),
    "road": ("载重和运距知道了，再问路况", {"en": "What are the roads like on that route?", "fr": "Dans quel état sont les routes sur ce trajet ?",
             "pt": "Como são as estradas nesse percurso?", "sw": "Barabara za njia hiyo zikoje?", "zh": "这条路线的路况怎么样？"}),
    "climb": ("是否有长坡或陡坡，便于进一步确认动力配置", {"en": "Are there any steep or long climbs on this route?", "fr": "Y a-t-il des montées longues ou raides sur ce trajet ?",
              "pt": "Há subidas longas ou íngremes nesse percurso?", "sw": "Je, kuna milima mikali au mirefu kwenye njia hii?", "zh": "这条路线有没有长坡或陡坡？"}),
}
LOAD_OF = {"沙": ("sand", "sable", "areia", "mchanga"), "碎石": ("gravel", "gravier", "brita", "kokoto"), "铜矿石": ("copper ore", "minerai de cuivre", "minério de cobre", "madini ya shaba"),
           "煤": ("coal", "charbon", "carvão", "makaa ya mawe"), "水泥": ("cement", "ciment", "cimento", "saruji"), "袋装水泥": ("bagged cement", "ciment en sacs", "cimento ensacado", "saruji ya mifuko")}
LOAD_ASK = {"en": "How many tonnes of {x} do you carry per trip?", "fr": "Combien de tonnes de {x} transportez-vous par voyage ?", "pt": "Quantas toneladas de {x} transporta por viagem?",
            "sw": "Unabeba tani ngapi za {x} kwa safari moja?"}
# 看 AI 写的那句问的是什么（具体的在前）
TOPIC = [(k, rx(p)) for k, p in (
    ("climb", r"\bsteep\b|\bclimbs?\b|\bhill\w*\b|\bmont[ée]es?\b|\bpentes?\b|\bsubidas?\b|\bmilima\b|陡|坡"),
    ("lift", r"\blift\w*\b|\bworking radius\b|\blevage\b|\bi[çc]ar\b|\bkuinua\b|吊重|作业半径"),
    ("basis", r"\bone way or\b|\bround trip\b|\baller simple ou\b|\bida ou\b|单程还是"),
    ("load", ASK_LOAD.pattern), ("port", r"\bports?\b|\bporto\b|\bbandari\b|港"),
    ("cargo", r"\bwhat (?:\w+ )?(?:materials?|goods|cargo|products?)\b|\bwhat (?:will|do|are) you (?:\w+ )?(?:carry|haul|transport|load)\w*\b|\bquel(?:le)?s? (?:mat[ée]riau|marchandises?|charge)\b|\bque (?:material|carga)\b|\bmzigo gani\b|拉什么|运什么"),
    ("distance", ASK_DIST.pattern), ("road", r"\broads?\b|\b[ée]tat des routes\b|\bestradas?\b|\bbarabara\b|路况"),
    ("quantity", r"\bhow many (?:units?|trucks?|vehicles?|pieces?|do you (?:need|want))\b|\bcombien (?:de camions|d['’]unit[ée]s)\b|\bquantos? (?:caminh\w+|unidades)\b|\b(?:malori|magari) mangapi\b|几台|多少台"),
    ("timing", r"\bwhen (?:do|will|would) you\b|\bquand\b|\bquando\b|\blini\b|什么时候"),
    ("where", ASK_WHERE.pattern),
)]
