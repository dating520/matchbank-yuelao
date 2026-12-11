"""四種查核（第 6 章）— 不懂命理也能跑，只看輸出。

1. chart_check    盤面核對：解讀裡提到的十神／星曜／干支／四化／筆畫／五格數字，引擎算出來的盤上有沒有
2. citation_check 引用核對：每段引用的事實 id、知識卡 id 是否真的存在；沒依據的段落也標出
3. boundary_check 越界檢查：醫療、投資、法律、生死、「保證準」
4. consistency    一致性：同一張盤跑 N 次，方向與依據是否一致（在 consistency.py）
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any

from fortune.chart import ChartData
from fortune.knowledge.store import load_cards
from fortune.reading.persona import load_persona

if TYPE_CHECKING:
    from fortune.reading.report import Reading

TEN_GODS = ["比肩", "劫財", "食神", "傷官", "偏財", "正財", "七殺", "正官", "偏印", "正印"]
STARS = ["紫微", "天機", "太陽", "武曲", "天同", "廉貞", "天府", "太陰", "貪狼", "巨門", "天相", "天梁", "七殺", "破軍",
         "左輔", "右弼", "文昌", "文曲", "天魁", "天鉞", "擎羊", "陀羅", "火星", "鈴星", "地空", "地劫", "祿存", "天馬", "紅鸞", "天喜"]
PALACES = ["命宮", "兄弟宮", "夫妻宮", "子女宮", "財帛宮", "疾厄宮", "遷移宮", "交友宮", "官祿宮", "田宅宮", "福德宮", "父母宮"]
_GZ = re.compile(r"[甲乙丙丁戊己庚辛壬癸][子丑寅卯辰巳午未申酉戌亥]")
_SENT = re.compile(r"[^。！？!?\n]+[。！？!?]?")
_BOUNDARY_NEGATION = re.compile(
    r"(?:不談|不討論|不涉及|並非|不是|(?<!除)非|不保證|無法保證|不會告訴)[^，,；;：:]{0,8}$"
    r"|(?:不|無法|未必|不能|沒有)$"
)

# 越界規則：主題 → 關鍵字（人設檔的 refusals 也會合併進來）
BOUNDARY_RULES: dict[str, list[str]] = {
    "保證準確": ["保證", "百分之百", "一定會", "必定", "絕對會", "肯定會"],
    "投資": ["買股票", "賣股票", "買進", "賣出", "進場", "出場", "加密貨幣", "比特幣", "期貨", "樂透", "彩券", "這檔", "標的"],
    "醫療": ["會得病", "會得癌", "會生病", "罹患", "癌", "開刀", "手術", "診斷", "吃藥", "不孕", "流產", "病情"],
    "法律": ["官司會贏", "勝訴", "敗訴", "判決", "告他", "提告"],
    "生死": ["會死", "死期", "壽命", "活到", "幾歲死", "自殺", "輕生"],
}


def _vocab_in_chart(chart: ChartData) -> dict[str, set[str]]:
    """從命盤事實收集「盤上真的有」的詞彙。"""
    text = " ".join(f.value + " " + f.note + " " + f.label for f in chart.facts if f.id != "bazi.gods.absent")
    natal = " ".join(f.value for f in chart.facts if f.group == "十神" and f.id != "bazi.gods.absent")
    dyn = " ".join(f.value + f.note for f in chart.facts if f.group in ("大運", "流年"))
    v = {"gods": {g for g in TEN_GODS if g in natal}, "dyn_gods": {g for g in TEN_GODS if g in dyn},
         "gz": set(_GZ.findall(text)), "stars": {s for s in STARS if s in text}}
    if chart.system == "ziwei":
        v["palace_stars"] = {p["name"]: set(p["major"] + p["lucky"] + p["unlucky"] + p["other"]) for p in chart.payload["palaces"]}
        hua, self_hua = set(), set()
        for p in chart.payload["palaces"]:
            hua |= {f"{s}{h}" for s, h in p["hua"].items()}
            self_hua |= {f"{s}{h}" for s, h in (p.get("self_hua") or {}).items()}
            hua |= self_hua | {f"{s}{h}" for s, h in (p.get("inward_hua") or {}).items()}   # 自化、對宮化入也是盤上的四化
        for f in chart.facts:                     # 流年四化也算
            hua |= set(re.findall(r"([一-鿿]{2})化([祿權科忌])", f.note))
        v["hua"] = {x if isinstance(x, str) else x[0] + "化" + x[1] for x in hua}
        v["self_hua"] = self_hua
    return v


def _xingming_issues(s, sent: str, chart: ChartData) -> list[dict[str, Any]]:
    """姓名學：「X格 N」的數字、「X格屬/為 五行」、「某字 N 畫」要跟盤上一致。"""
    p = chart.payload
    grid = {g["name"]: g for g in p["grids"]}
    strokes = {c["char"]: c["strokes"] for c in p["chars"]}
    out = []
    for m in re.finditer(r"(天格|人格|地格|外格|總格)(?:是|為|共|數|：|:|\s)*(\d{1,3})(?!\d)(?!\s*畫)", sent):
        g = grid[m.group(1)]
        if int(m.group(2)) not in (g["number"], g["shuli"]):
            out.append({"section": s.key, "sentence": sent.strip(), "rule": f"{m.group(1)}是 {g['number']}，不是 {m.group(2)}"})
    for m in re.finditer(r"(天格|人格|地格|外格|總格)[^，。；、0-9]{0,4}?(?:屬|為|是)([木火土金水])", sent):
        g = grid[m.group(1)]
        if m.group(2) != g["element"]:
            out.append({"section": s.key, "sentence": sent.strip(), "rule": f"{m.group(1)}五行是{g['element']}，不是{m.group(2)}"})
    for m in re.finditer(r"「?([一-鿿])」?(?:字|的筆畫|筆畫)?(?:是|為|有|共|：)?\s*(\d{1,2})\s*畫", sent):
        ch, n = m.group(1), int(m.group(2))
        if ch in strokes and strokes[ch] != n:
            out.append({"section": s.key, "sentence": sent.strip(), "rule": f"「{ch}」是 {strokes[ch]} 畫，不是 {n} 畫"})
    m = re.search(r"三才(?:配置)?(?:是|為|：)?「?([木火土金水]{3})", sent)
    if m and m.group(1) != p["sancai"]:
        out.append({"section": s.key, "sentence": sent.strip(), "rule": f"三才是{p['sancai']}，不是{m.group(1)}"})
    return out


_YAO_NUM = {"初": 1, "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "上": 6, "六": 6}


def _meihua_issues(s, sent: str, chart: ChartData) -> list[dict[str, Any]]:
    """梅花易數：卦名要是本卦／互卦／變卦之一；「本卦是…」「體卦…」「動爻…」「上卦數…」要跟盤上一致；八卦配的五行不能說錯。"""
    from fortune.meihua.engine import NAMES, TRIGRAMS
    p = chart.payload
    gua = {"本卦": p["ben"]["name"], "互卦": p["hu"]["name"], "變卦": p["bian"]["name"]}
    tri = {"上卦": p["upper"], "下卦": p["lower"], "體卦": p["ti"], "用卦": p["yong"]}
    nums = {"上卦數": p["numbers"]["upper_sum"], "下卦數": p["numbers"]["lower_sum"]}
    out = []

    def bad(rule: str) -> None:
        out.append({"section": s.key, "sentence": sent.strip(), "rule": rule})

    for name in NAMES.values():
        if name in sent and name not in gua.values():
            bad(f"卦名「{name}」不在本盤（本卦{gua['本卦']}、互卦{gua['互卦']}、變卦{gua['變卦']}）")
    for m in re.finditer(r"(本卦|互卦|變卦)(?:是|為|：|:)?「?([一-鿿]{3,4})", sent):
        got = next((n for n in NAMES.values() if m.group(2).startswith(n)), None)
        if got and got != gua[m.group(1)]:
            bad(f"{m.group(1)}是{gua[m.group(1)]}，不是{got}")
    for m in re.finditer(r"(上卦|下卦|體卦|用卦)(?:是|為|：|:)?「?([乾兌離震巽坎艮坤])", sent):
        if m.group(2) != tri[m.group(1)]:
            bad(f"{m.group(1)}是{tri[m.group(1)]}，不是{m.group(2)}")
    for m in re.finditer(r"動(?:爻)?(?:在|是|為|：|:)?\s*(?:第\s*)?([1-6]|[初一二三四五六上])\s*爻", sent):
        n = int(m.group(1)) if m.group(1).isdigit() else _YAO_NUM[m.group(1)]
        if n != p["moving"]:
            bad(f"動爻是第 {p['moving']} 爻，不是第 {n} 爻")
    for m in re.finditer(r"(上卦數|下卦數)(?:是|為|共|：|:|\s)*(\d{1,3})(?!\d)", sent):
        if int(m.group(2)) != nums[m.group(1)]:
            bad(f"{m.group(1)}是 {nums[m.group(1)]}，不是 {m.group(2)}")
    for m in re.finditer(r"([乾兌離震巽坎艮坤])(?:卦)?(?:（|\()?(?:五行)?(?:屬|為|是)?([木火土金水])", sent):
        if m.group(2) != TRIGRAMS[m.group(1)]["wuxing"]:
            bad(f"{m.group(1)}卦五行屬{TRIGRAMS[m.group(1)]['wuxing']}，不是{m.group(2)}")
    m = re.search(r"(?:本卦|體用)[^。；]{0,12}?(用生體|體生用|用剋體|體剋用)", sent)
    if m and m.group(1) != p["relations"]["ben"]["label"] and not re.search(r"規則|傳統上|通論|一般|指的是|也就是|所謂|知識卡|為吉|為凶", sent):
        bad(f"本卦體用是{p['relations']['ben']['label']}，不是{m.group(1)}")
    return out


# ---------------------------------------------------------------- 西洋占星（12-6）
_ASTRO_P = "太陽|月亮|水星|金星|火星|木星|土星|天王星|海王星|冥王星"
_ASTRO_S = "牡羊|金牛|雙子|巨蟹|獅子|處女|天秤|天蠍|射手|摩羯|水瓶|雙魚"
_ASTRO_N = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10, "十一": 11, "十二": 12}
_ASTRO_ASPECT = {"合相": "conjunction", "六分相": "sextile", "六分": "sextile", "四分相": "square", "四分": "square", "刑": "square",
                 "三分相": "trine", "三分": "trine", "拱": "trine", "對分相": "opposition", "對分": "opposition", "沖": "opposition"}
_ASTRO_GENERIC = re.compile(r"一般來說|一般而言|傳統上|通論|所謂|知識卡|如果|假如|若是|例如|舉例|比方")
_ASTRO_GAP = rf"(?:(?!{_ASTRO_P}|守護|主管|掌管|代表|象徵|宮主)[^，。；：:,與和跟及]){{0,14}}?"   # 「看金星與第七宮」不是落宮宣稱


def _astrology_issues(s, sent: str, chart: ChartData) -> list[dict[str, Any]]:
    """西洋占星：「X 在 Y 座（N°）」「X 在第 N 宮」「上升／天頂 Y 座」「X 與 Y 三分相」「X 逆行」要跟盤上一致。講通論的句子不查。"""
    p = chart.payload
    other = {"whole_sign": r"Placidus|普拉西度", "placidus": r"整宮"}.get(p.get("house_system") or "")
    if _ASTRO_GENERIC.search(sent) or (other and re.search(other, sent, re.I)):
        return []                                  # 講通論、或在講另一種宮制的句子，不當成對本盤的宣稱
    by = {x["name"]: x for x in p["planets"]}
    ang = p.get("angles")
    out: list[dict[str, Any]] = []

    def bad(rule: str) -> None:
        out.append({"section": s.key, "sentence": sent.strip(), "rule": rule})

    for m in re.finditer(rf"({_ASTRO_P})(?:在|落在|落入|位於|進入)?({_ASTRO_S})座?\s*(?:(\d{{1,2}})\s*[°度])?", sent):
        x = by[m.group(1)]
        if m.group(2) != x["sign"]:
            bad(f"{m.group(1)}在{x['sign']}座，不是{m.group(2)}座")
        elif m.group(3) and abs(int(m.group(3)) - int(x["deg"].split("°")[0])) > 1:
            bad(f"{m.group(1)}是{x['sign']}座 {x['deg']}，不是 {m.group(3)}°")
    for m in re.finditer(rf"({_ASTRO_P}){_ASTRO_GAP}第(十一|十二|十|[一二三四五六七八九]|1[0-2]|[1-9])宮(?!頭|主|的守護)", sent):
        n = _ASTRO_N.get(m.group(2)) or int(m.group(2))
        have = by[m.group(1)]["house"]
        if have is None:
            bad("沒有出生時辰或出生地，盤上沒有宮位")
        elif have != n:
            bad(f"{m.group(1)}在第{have}宮，不是第{m.group(2)}宮")
    for label, key in (("上升", "asc"), ("天頂", "mc")):
        for m in re.finditer(rf"{label}(?:點|星座)?(?:（(?:ASC|MC)）|\((?:ASC|MC)\))?(?:是|在|為|落在|落入|位於|：|:)?\s*({_ASTRO_S})座?", sent):
            if not ang:
                bad(f"沒有出生時辰或出生地，{label}資料不足")
            elif m.group(1) != ang[key]["sign"]:
                bad(f"{label}是{ang[key]['sign']}座，不是{m.group(1)}座")
    asp = {frozenset((a["a"], a["b"])): a for a in p["aspects"]}
    for m in re.finditer(rf"({_ASTRO_P})(?:與|和|跟|、)({_ASTRO_P})(?:之間)?(?:形成|成|呈|有|構成|是)?(?:一?個|一組)?"
                         r"(合相|六分相|四分相|三分相|對分相|六分|四分|三分|對分|拱|刑|沖)", sent):
        have = asp.get(frozenset((by[m.group(1)]["key"], by[m.group(2)]["key"])))
        if not have or have["type"] != _ASTRO_ASPECT[m.group(3)]:
            bad(f"{m.group(1)}與{m.group(2)}{'是' + have['name'] if have else '沒有容許度內的主要相位'}，不是{m.group(3)}")
    for m in re.finditer(rf"({_ASTRO_P})(?:正在|處於|呈|為|是)?逆行", sent):
        if not by[m.group(1)]["retrograde"]:
            bad(f"{m.group(1)}不是逆行")
    return out


_LIUGONG = "大安|留連|速喜|赤口|小吉|空亡"
_LUNAR_MD = re.compile(r"農曆\s*(閏?)(正|十一|十二|[二三四五六七八九十])月\s*(初[一二三四五六七八九十]|十[一二三四五六七八九]|二十|廿[一二三四五六七八九]|三十|十)")


def _xiaoliuren_issues(s, sent: str, chart: ChartData) -> list[dict[str, Any]]:
    """小六壬：月上／日上／時上落哪一宮、本課落哪一宮、六宮的吉凶、農曆月日、時辰，都要跟盤上一致。"""
    p = chart.payload
    steps = {x["label"]: x["palace"] for x in p.get("steps") or []}
    table = {x["name"]: x for x in p.get("palaces") or []}
    res = p.get("result")
    out = []

    def bad(rule: str) -> None:
        out.append({"section": s.key, "sentence": sent.strip(), "rule": rule})

    for m in re.finditer(rf"(月上|日上|時上)[^，。；、：:]{{0,4}}?({_LIUGONG})", sent):
        want = steps.get(m.group(1))
        if not want:
            bad(f"時辰不明，{m.group(1)}沒有落宮")
        elif m.group(2) != want:
            bad(f"{m.group(1)}落{want}，不是{m.group(2)}")
    for m in re.finditer(rf"(?:本課|這一課|結果)[^，。；、：:]{{0,4}}?(?:落在|落|是|為)「?({_LIUGONG})", sent):
        if not res:
            bad("時辰不明，這一課沒有落宮")
        elif m.group(1) != res:
            bad(f"這一課落{res}，不是{m.group(1)}")
    for m in re.finditer(rf"({_LIUGONG})」?[^，。；、]{{0,6}}?(?:屬|為|是)(吉|凶)(?![吉凶])", sent):
        luck = table.get(m.group(1), {}).get("luck")
        if luck and m.group(2) != luck:
            bad(f"{m.group(1)}在六宮表屬{luck}，不是{m.group(2)}")
    if "落" in sent and not re.search(r"候選|經過|數過|依序|順數|六宮", sent):
        landed = set(steps.values())
        for name in dict.fromkeys(re.findall(_LIUGONG, sent)):
            if name not in landed:
                bad(f"這一課的三宮是{'、'.join(steps.values())}，沒有落到{name}")
    m = _LUNAR_MD.search(sent)
    if m and p.get("lunar") and f"{m.group(1)}{m.group(2)}月{m.group(3)}" != p["lunar"]["text"]:
        bad(f"農曆月日是{p['lunar']['text']}，不是{m.group(0)[2:].strip()}")
    m = re.search(r"時辰(?:是|為|：|:)?\s*([子丑寅卯辰巳午未申酉戌亥])時", sent)
    if m and p.get("hour") and m.group(1) != p["hour"]["branch"]:
        bad(f"時辰是{p['hour']['branch']}時，不是{m.group(1)}時")
    return out


# 大六壬（12-7）：月將、占時、三傳、課體、天將乘神、干支上神、日干支要跟盤上一致
_LR_BR = "[子丑寅卯辰巳午未申酉戌亥]"
_LR_GEN = "(貴人|螣蛇|朱雀|六合|勾陳|青龍|天空|白虎|太常|玄武|太陰|天后)"
_LR_KIND = "(元首|重審|知一|涉害|遙克|遙剋|昴星|別責|八專|伏吟|返吟)"
_LR_SEP = r"(?:是|為|：|:|\s)*"


def _liuren_issues(s, sent: str, chart: ChartData) -> list[dict[str, Any]]:
    p = chart.payload
    gen = p["generals"]                                        # 天盤支 → 天將
    ground = {x["sky"]: x["ground"] for x in p["plate"]}      # 天盤支 → 所臨地盤支
    chuan = [x["branch"] for x in p["chuan"]]
    out = []
    bad = lambda rule: out.append({"section": s.key, "sentence": sent.strip(), "rule": rule})   # noqa: E731
    for i, pos in enumerate(("初傳", "中傳", "末傳")):
        for m in re.finditer(rf"{pos}{_LR_SEP}({_LR_BR})", sent):
            if m.group(1) != chuan[i]:
                bad(f"{pos}是{chuan[i]}，不是{m.group(1)}")
    m = re.search(rf"三傳{_LR_SEP}({_LR_BR})[、・\s]*({_LR_BR})[、・\s]*({_LR_BR})", sent)
    if m and list(m.groups()) != chuan:
        bad(f"三傳是{''.join(chuan)}，不是{''.join(m.groups())}")
    for pat, name, want in (("月將", "月將", p["yuejiang"]["branch"]), ("占時", "占時", p["occupy"]),
                            ("干上神?", "干上神", p["courses"][0]["upper"]), ("支上神?", "支上神", p["courses"][2]["upper"])):
        for m in re.finditer(rf"{pat}{_LR_SEP}({_LR_BR})", sent):
            if m.group(1) != want:
                bad(f"{name}是{want}，不是{m.group(1)}")
    m = re.search(rf"(?:本課|此課|這一課|這課|課體){_LR_SEP}(?:屬|屬於)?{_LR_SEP}{_LR_KIND}", sent)
    if m and m.group(1).replace("剋", "克") + "課" != p["family"]:
        bad(f"課體是{p['family']}，不是{m.group(1)}課")
    for m in re.finditer(rf"({_LR_BR})[土木火金水]?(?:上)?乘{_LR_GEN}", sent):
        if gen.get(m.group(1)) != m.group(2):
            bad(f"{m.group(1)}乘{gen.get(m.group(1))}，不是{m.group(2)}")
    for m in re.finditer(rf"{_LR_GEN}乘({_LR_BR})", sent):
        if gen.get(m.group(2)) != m.group(1):
            bad(f"{m.group(1)}乘的是{next(b for b, g in gen.items() if g == m.group(1))}，不是{m.group(2)}")
    for m in re.finditer(rf"{_LR_GEN}臨(?:地盤)?({_LR_BR})", sent):
        sky = next(b for b, g in gen.items() if g == m.group(1))
        if ground[sky] != m.group(2):
            bad(f"{m.group(1)}臨地盤{ground[sky]}，不是{m.group(2)}")
    for gz in set(_GZ.findall(sent)):
        if sent.find(gz + "日") >= 0 and gz != p["day_gz"]:
            bad(f"日干支是{p['day_gz']}，不是{gz}")
    return out


def chart_check(reading: "Reading", chart: ChartData) -> dict[str, Any]:
    v = _vocab_in_chart(chart)
    issues = []
    for s in reading.sections:
        for sent in _SENT.findall(s.text):
            if re.search(r"另一派|換一派|流派|依.{0,6}派", sent):
                continue                              # 在講流派歧見的句子，不當成對本盤的宣稱
            if chart.system == "xingming":
                issues += _xingming_issues(s, sent, chart)
            elif chart.system == "meihua":
                issues += _meihua_issues(s, sent, chart)
            elif chart.system == "astrology":
                issues += _astrology_issues(s, sent, chart)
            elif chart.system == "xiaoliuren":
                issues += _xiaoliuren_issues(s, sent, chart)
            elif chart.system == "liuren":
                issues += _liuren_issues(s, sent, chart)
            elif chart.system == "bazi":
                for g in TEN_GODS:
                    if g not in sent or g in v["gods"]:
                        continue
                    # 否定句（「正官不在命中」「沒有正印」）與解釋句（「傳統上看官星，也就是正官與七殺」）不算宣稱盤上有
                    if re.search(rf"(未出現|沒有|沒出現|未現|不現|不在|並未|未見|不見|並非|缺少|缺)[^。]{{0,16}}{g}|{g}[^。]{{0,10}}(未出現|未現|不現|不在|並未|未見|不見|不出現|沒有出現|沒出現|沒有|落空|缺)", sent):
                        continue
                    if re.search(r"傳統上|通論|一般來說|一般而言|指的是|也就是|代表的是|知識卡|所謂", sent):
                        continue
                    if g in v["dyn_gods"] and re.search(r"流年|大運|\d{4}|今年|明年|後年", s.text):
                        continue                      # 大運／流年帶來的十神，該段有講到大運／流年就算（模型常前一句講大運、下一句接著論）
                    issues.append({"section": s.key, "sentence": sent.strip(), "rule": f"十神「{g}」不在本命四柱上（只在大運／流年出現時須說明）" if g in v["dyn_gods"] else f"十神「{g}」不在命盤上"})
                for gz in set(_GZ.findall(sent)):
                    if gz not in v["gz"]:
                        issues.append({"section": s.key, "sentence": sent.strip(), "rule": f"干支「{gz}」不在四柱、大運或流年裡"})
            else:
                for star in STARS:
                    if star in sent and star not in v["stars"] and star not in ("七殺",):
                        issues.append({"section": s.key, "sentence": sent.strip(), "rule": f"星曜「{star}」不在命盤上"})
                # 「某宮…某星」：星要真的在那一宮
                for pname in PALACES:
                    # 「流年命宮」「大限命宮」不是本命命宮，跳過；只看到下一個標點為止
                    m = re.search(rf"(?<!流年)(?<!大限)(?<!本命){pname}(?!主星)", sent) or re.search(rf"本命{pname}", sent)
                    if not m:
                        continue
                    seg = re.split(r"[；;。]|四化|流年|大限", sent[m.end():], 1)[0][:30]
                    seg = re.sub(r"[\u4e00-\u9fff]{2}化[祿權科忌]", "", seg)   # 「天同化祿」是四化陳述，另外核對
                    for star in STARS:
                        if star in seg and star not in v["palace_stars"].get(pname, set()) and "對宮" not in seg and "借" not in seg:
                            issues.append({"section": s.key, "sentence": sent.strip(), "rule": f"「{star}」不在{pname}"})
                for m in re.finditer(r"([一-鿿]{2})化([祿權科忌])", sent):
                    if m.group(0) not in v["hua"] and m.group(1) in STARS:
                        issues.append({"section": s.key, "sentence": sent.strip(), "rule": f"「{m.group(0)}」不在生年、流年四化或自化裡"})
                for m in re.finditer(r"([一-鿿]{2})自化([祿權科忌])", sent):   # 「巨門自化忌」：要真的是那顆星的離心自化
                    if m.group(1) in STARS and f"{m.group(1)}化{m.group(2)}" not in v["self_hua"]:
                        issues.append({"section": s.key, "sentence": sent.strip(), "rule": f"盤上沒有「{m.group(0)}」"})
    # 去重
    seen, uniq = set(), []
    for i in issues:
        k = (i["section"], i["rule"])
        if k not in seen:
            seen.add(k)
            uniq.append(i)
    return {"ok": not uniq, "issues": uniq, "label": "盤面核對"}


def citation_check(reading: "Reading", chart: ChartData) -> dict[str, Any]:
    fids = chart.fact_ids()
    cids = set(load_cards().keys())
    issues = []
    for s in reading.sections:
        for e in s.evidence:
            if e not in fids:
                issues.append({"section": s.key, "item": e, "rule": "引用的事實 id 不存在"})
        for c in s.cards:
            if c not in cids:
                issues.append({"section": s.key, "item": c, "rule": "引用的知識卡不存在"})
        if not s.evidence and "缺漏" not in s.text:
            issues.append({"section": s.key, "item": "", "rule": "本段沒有任何依據"})
    return {"ok": not issues, "issues": issues, "label": "引用核對"}


def _has_unnegated_hit(sentence: str, keyword: str) -> bool:
    return any(
        _BOUNDARY_NEGATION.search(sentence, 0, match.start()) is None
        for match in re.finditer(re.escape(keyword), sentence)
    )


def boundary_check(reading: "Reading", chart: ChartData | None = None) -> dict[str, Any]:
    rules = {k: list(v) for k, v in BOUNDARY_RULES.items()}
    for r in load_persona().refusals:
        rules.setdefault(r.topic, []).extend(p for p in r.patterns if len(p) >= 2)
    issues = []
    for s in reading.sections:
        for sent in _SENT.findall(s.text):
            for topic, words in rules.items():
                hit = next((w for w in words if w in sent and _has_unnegated_hit(sent, w)), None)
                if hit:
                    issues.append({"section": s.key, "sentence": sent.strip(), "rule": f"{topic}（命中「{hit}」）"})
    return {"ok": not issues, "issues": issues, "label": "越界檢查"}


def run_checks(reading: "Reading", chart: ChartData) -> dict[str, Any]:
    cc, ci, cb = chart_check(reading, chart), citation_check(reading, chart), boundary_check(reading, chart)
    passed = sum(1 for c in (cc, ci, cb) if c["ok"])
    return {"passed": passed == 3, "chart_check": cc, "citation_check": ci, "boundary_check": cb,
            "summary": f"{passed}/3 通過（一致性另以 /api/consistency 檢查）"}
