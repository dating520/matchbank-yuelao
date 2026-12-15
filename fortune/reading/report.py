"""解讀報告（第 5、6 章）— 組 prompt → 叫 LLM（或離線版）→ 解析成六段 → 跑查核。

離線版（mock）不是隨便塞字：它照同一個格式、同一套事實與卡、同一個方向規則，用模板把句子組出來，
所以沒有金鑰也能示範「每段有依據、可查核」的整條流程。
"""

from __future__ import annotations

import re
from collections.abc import Iterator
from datetime import date
from typing import Any

from pydantic import BaseModel, Field

from fortune.birth import BirthInput
from fortune.chart import ChartData, cast
from fortune.config import get_settings
from fortune.knowledge.store import Card, select_cards
from fortune.reading import llm
from fortune.reading.persona import Persona, load_persona
from fortune.reading.prompt import system_prompt, user_prompt
from fortune.reading.sections import Direction, directions, sections_for


class Section(BaseModel):
    key: str
    title: str
    direction: str = "平"
    direction_reason: str = ""
    text: str = ""
    evidence: list[str] = Field(default_factory=list)
    cards: list[str] = Field(default_factory=list)


class Reading(BaseModel):
    system: str
    system_zh: str
    subject: str
    persona: str
    sections: list[Section]
    disclaimer: str
    checks: dict[str, Any] = Field(default_factory=dict)
    raw_text: str = ""
    cost_usd: float = 0.0
    backend: str = "mock"
    model: str = ""
    byok: bool = False                                        # 使用者自帶金鑰
    usage: dict[str, int] = Field(default_factory=dict)      # input/output/cache_read tokens
    warnings: list[str] = Field(default_factory=list)


# ---------------------------------------------------------------- 解析固定格式
def parse_sections(text: str, dirs: list[Direction], system: str = "bazi") -> list[Section]:
    """把「## 標題 / 方向：/ 內文 / 依據：/ 知識卡：」解析成 Section。缺段就補空段並標示。"""
    sections = sections_for(system)
    titles = dict(sections)
    title_to_key = {t: k for k, t in sections}
    dmap = {d.key: d for d in dirs}
    found: dict[str, Section] = {}
    for block in re.split(r"^##\s*", text.strip(), flags=re.M)[1:]:
        title, _, body = block.partition("\n")
        key = title_to_key.get(title.strip())
        if not key:
            continue
        direction = re.search(r"^方向[：:]\s*([吉平凶])", body, re.M)
        ev = re.search(r"^依據[：:]\s*(.*)$", body, re.M)
        cd = re.search(r"^知識卡[：:]\s*(.*)$", body, re.M)
        content = re.sub(r"^(方向|依據|知識卡)[：:].*$", "", body, flags=re.M).strip()
        content = re.sub(r"\n{3,}", "\n\n", content)
        split = lambda s: [x.strip() for x in re.split(r"[,，、\s]+", s) if x.strip() and x.strip() != "無"]  # noqa: E731
        found[key] = Section(
            key=key, title=titles[key],
            direction=direction.group(1) if direction else dmap[key].direction,
            direction_reason=dmap[key].reason, text=content,
            evidence=split(ev.group(1)) if ev else [], cards=split(cd.group(1)) if cd else [],
        )
    out = []
    for key, title in sections:
        out.append(found.get(key) or Section(key=key, title=title, direction=dmap[key].direction,
                                             direction_reason=dmap[key].reason, text="（本段缺漏：模型未依格式輸出）"))
    return out


# ---------------------------------------------------------------- 離線版
_SHULI_ID = {"吉": "ji", "半吉": "banji", "凶": "xiong"}
_WUXING_ID = {"木": "mu", "火": "huo", "土": "tu", "金": "jin", "水": "shui"}
_REL_ID = {"相生": "xiangsheng", "比和": "bihe", "相剋": "xiangke"}


def mock_reading(chart: ChartData, cards: list[Card], dirs: list[Direction], persona: Persona, focus: str | None = None) -> str:
    f = {x.id: x for x in chart.facts}
    cmap = {c.id: c for c in cards}
    by_kw = {kw: c for c in cards for kw in c.keywords}
    titles = dict(sections_for(chart.system))

    def card_for(*words: str) -> list[str]:
        return [by_kw[w].id for w in words if w in by_kw]

    def sec(key: str, body: str, ev: list[str], cd: list[str]) -> str:
        d = next(x for x in dirs if x.key == key)
        ev = [e for e in ev if e in f]
        cd = [c for c in dict.fromkeys(cd) if c in cmap]
        return (f"## {titles[key]}\n方向：{d.direction}\n{body}\n"
                f"依據：{', '.join(ev) if ev else '無'}\n知識卡：{', '.join(cd) if cd else '無'}\n")

    tone = {"吉": "整體順勢", "平": "平穩中有起伏", "凶": "阻力較多，宜守不宜攻"}
    parts = [f"（離線示範解讀・{persona.name}）\n"]

    if chart.system == "bazi":
        dm, st, fav = f["bazi.day_master"], f["bazi.strength"], f["bazi.favourable"]
        present = f["bazi.gods.present"].value.split("、")
        absent = f["bazi.gods.absent"].value
        cur = f.get("bazi.dayun.current")
        ln = next((x for x in chart.facts if x.id.startswith("bazi.liunian.") and "今年" in x.note), None)
        strength_card = "wangshuai.shenqiang" if "身強" in st.value else "wangshuai.shenruo"
        d0 = next(x for x in dirs if x.key == "overview")
        parts.append(sec("overview",
            f"你的日主是{dm.value}，{st.value.split('（')[0]}，喜用五行為{fav.value}。"
            f"{('目前' + cur.value + '，') if cur and '尚未起運' in cur.value else ('目前走' + cur.value + '大運，') if cur and '資料不足' not in cur.value else ''}{tone[d0.direction]}。"
            f"這一段的方向來自：{d0.reason}。",
            ["bazi.day_master", "bazi.strength", "bazi.favourable"] + (["bazi.dayun.current"] if cur else []),
            [strength_card]))
        gods_txt = "、".join(present[:4])
        parts.append(sec("personality",
            f"命中出現的十神有{f['bazi.gods.present'].value}，未出現的是{absent}。"
            f"以{gods_txt}為主的組合，性格面向可參考知識卡所述的正面與負面特質；未出現的十神代表那一類經驗較少從內在自然生出，需要後天補足。",
            ["bazi.gods.present", "bazi.gods.absent", "bazi.day_master"], card_for(*present[:4])))
        off = [g for g in present if g in ("正官", "七殺")]
        seal = [g for g in present if g in ("正印", "偏印")]
        d = next(x for x in dirs if x.key == "career")
        parts.append(sec("career",
            f"事業看官殺與印星：命中{'有' + '、'.join(off) if off else '沒有官殺'}，{'有' + '、'.join(seal) if seal else '沒有印星'}。"
            f"{tone[d.direction]}；判定規則：{d.reason}。",
            ["bazi.gods.present", "bazi.gods.absent"], card_for(*off, *seal)))
        g = chart.birth.get("gender")
        love_star = [x for x in present if x in (("正財", "偏財") if g == "male" else ("正官", "七殺") if g == "female" else ("正財", "偏財", "正官", "七殺"))]
        d = next(x for x in dirs if x.key == "love")
        parts.append(sec("love",
            f"感情通論{'男命看財星' if g == 'male' else '女命看官星' if g == 'female' else '看財官'}：命中{'有' + '、'.join(love_star) if love_star else '相關星曜未現，感情的課題較需主動經營'}。"
            f"{tone[d.direction]}。{'性別未填，此段僅以通論描述。' if not g else ''}",
            ["bazi.gods.present", "bazi.day_master"], card_for(*love_star)))
        wealth = [x for x in present if x in ("正財", "偏財")]
        outp = [x for x in present if x in ("食神", "傷官")]
        d = next(x for x in dirs if x.key == "wealth")
        parts.append(sec("wealth",
            f"財運看財星與食傷：命中{'有' + '、'.join(wealth) if wealth else '財星未現'}，{'有' + '、'.join(outp) + '可生財' if outp else '食傷未現'}。"
            f"喜用五行為{fav.value}，遇到這些五行的大運流年較順。{tone[d.direction]}。",
            ["bazi.gods.present", "bazi.favourable"], card_for(*wealth, *outp)))
        d = next(x for x in dirs if x.key == "year")
        if ln:
            parts.append(sec("year",
                f"{ln.label}為{ln.value}，{ln.note.replace('・今年', '')}。{tone[d.direction]}。"
                f"{'大運' + cur.value + '疊加流年一起看。' if cur and '資料不足' not in cur.value and '尚未起運' not in cur.value else ''}",
                [ln.id, "bazi.favourable"] + (["bazi.dayun.current"] if cur else []),
                card_for(*[x for x in ln.value.split("・")[-1].split("/")])))
    elif chart.system == "xingming":
        grid = {g["name"]: g for g in chart.payload["grids"]}
        rel = chart.payload["relations"]
        name, sc = f["xingming.name"], f["xingming.sancai"]
        gtxt = lambda n: f"{n} {grid[n]['shuli']}（{grid[n]['element']}・{grid[n]['luck']}）"  # noqa: E731
        d0 = next(x for x in dirs if x.key == "overview")
        parts.append(sec("overview",
            f"「{name.value}」的三才配置是{sc.value}，{gtxt('總格')}。{rel['成功運']['text']}，{rel['基礎運']['text']}。"
            f"{tone[d0.direction]}。這一段的方向來自：{d0.reason}。",
            ["xingming.name", "xingming.sancai", "xingming.yun.success", "xingming.yun.base", "xingming.ge.zong"],
            ["sancai.peizhi", "wuge.zong", f"shuli.{_SHULI_ID[grid['總格']['luck']]}"]))
        parts.append(sec("personality",
            f"性格以人格為主軸：{gtxt('人格')}。人格是姓的最後一字加名的第一字，代表姓名的核心；{grid['人格']['element']}的人格特質見知識卡。",
            ["xingming.ge.ren", "xingming.sancai"], ["wuge.ren", f"wuxing.{_WUXING_ID[grid['人格']['element']]}"]))
        for key, gname, yun, ev in (("career", "人格", "成功運", "success"), ("love", "地格", "基礎運", "base")):
            d = next(x for x in dirs if x.key == key)
            parts.append(sec(key,
                f"{'事業看人格與成功運' if key == 'career' else '感情與家庭看地格與基礎運'}：{gtxt(gname)}，{yun}{rel[yun]['kind']}（{rel[yun]['text']}）。"
                f"{tone[d.direction]}；判定規則：{d.reason}。",
                [f"xingming.ge.{'ren' if gname == '人格' else 'di'}", f"xingming.yun.{ev}"],
                [f"wuge.{'ren' if gname == '人格' else 'di'}", f"sancai.{_REL_ID[rel[yun]['kind']]}"]))
        d = next(x for x in dirs if x.key == "wealth")
        parts.append(sec("wealth",
            f"財運看人格與總格：{gtxt('人格')}、{gtxt('總格')}。{tone[d.direction]}。",
            ["xingming.ge.ren", "xingming.ge.zong"], ["wuge.zong", f"shuli.{_SHULI_ID[grid['總格']['luck']]}"]))
        d = next(x for x in dirs if x.key == "year")
        link, fav = f["xingming.bazi.link"], f["xingming.bazi.favourable"]
        parts.append(sec("year",
            f"八字喜用五行為{fav.value}（{fav.note}）。姓名這邊{link.value}；各格對照：{link.note}。{tone[d.direction]}。"
            "姓名不隨年份變，這一段看的是名字與八字的配合，不是流年。",
            ["xingming.bazi.link", "xingming.bazi.favourable"], ["sancai.bazi"]))
    elif chart.system == "meihua":
        p, T = chart.payload, chart.payload["trigrams"]
        rel = p["relations"]
        ti, yong, hu, bian = p["ti"], p["yong"], p["hu"], p["bian"]
        bagua = lambda x: f"bagua.{T[x]['id']}"  # noqa: E731
        ty = lambda r: f"tiyong.{r['kind']}"  # noqa: E731
        rt = lambda r: r["text"] if r["label"] in r["text"] else f"{r['text']}，{r['label']}"  # noqa: E731
        d0 = next(x for x in dirs if x.key == "overview")
        parts.append(sec("overview",
            f"本卦{p['ben']['name']}，上{p['upper']}下{p['lower']}，動在{f['meihua.moving'].value.split('（')[0]}；"
            f"體卦{ti}（{T[ti]['wuxing']}）、用卦{yong}（{T[yong]['wuxing']}），{rt(rel['ben'])}。"
            f"互卦{hu['name']}看過程，變卦{bian['name']}看結局。{tone[d0.direction]}。這一段的方向來自：{d0.reason}。",
            ["meihua.ben", "meihua.ti", "meihua.yong", "meihua.tiyong", "meihua.tiyong.hu", "meihua.tiyong.bian"],
            ["guafa.tiyong", ty(rel["ben"]), bagua(ti)]))
        parts.append(sec("personality",
            f"性格看體卦：體卦{ti}，五行屬{T[ti]['wuxing']}，性情是「{T[ti]['nature']}」。體卦代表自己，{ti}的正面與負面特質見知識卡；"
            "這是由卦象引申的描述，不判吉凶。",
            ["meihua.ti", "meihua.ben"], [bagua(ti)]))
        h1, h2 = rel["hu"]
        d = next(x for x in dirs if x.key == "career")
        parts.append(sec("career",
            f"事業看互卦，也就是事情的中段與經營過程：互卦{hu['name']}，上互{hu['upper']}、下互{hu['lower']}。{h1['text']}，{h2['text']}。"
            f"{tone[d.direction]}；判定規則：{d.reason}。",
            ["meihua.hu", "meihua.tiyong.hu", "meihua.ti"], ["guafa.hugua", ty(h1), ty(h2)]))
        d = next(x for x in dirs if x.key == "love")
        parts.append(sec("love",
            f"感情看本卦體用：體為自己、用為對方。用卦{yong}（{T[yong]['wuxing']}），{rt(rel['ben'])}。"
            f"{tone[d.direction]}；判定規則：{d.reason}。",
            ["meihua.tiyong", "meihua.yong", "meihua.ti"], [ty(rel["ben"]), bagua(yong), "guafa.tiyong"]))
        d = next(x for x in dirs if x.key == "wealth")
        parts.append(sec("wealth",
            f"財運看變卦，也就是事情的結局：變卦{bian['name']}，{p['yong_pos']}{yong}變成{p['bian_yong']}，{rt(rel['bian'])}。"
            f"{tone[d.direction]}；判定規則：{d.reason}。",
            ["meihua.bian", "meihua.tiyong.bian"], ["guafa.biangua", ty(rel["bian"]), bagua(p["bian_yong"])]))
        ln = f["meihua.liunian"]
        d = next(x for x in dirs if x.key == "year")
        parts.append(sec("year",
            f"{ln.label}：{ln.value}，{rel['liunian']['text']}。{tone[d.direction]}。"
            "這一段是課程延伸：比照梅花看體卦得不得時令的「卦氣」，把今年地支的五行對體卦論生剋，不是《梅花易數》原文的流年法。",
            ["meihua.liunian", "meihua.ti"], [ty(rel["liunian"]), bagua(ti)]))
    elif chart.system == "astrology":
        parts.append(_mock_astrology(chart, dirs, sec, tone))
    elif chart.system == "xiaoliuren":
        parts += _mock_xiaoliuren(chart, cmap, dirs, sec, tone)
    elif chart.system == "liuren":                     # 大六壬（12-7）：占事，照起課順序讀這件事
        from fortune.liuren.engine import GENERAL_IDS, GENERALS, MEN_IDS
        p = chart.payload
        jiang = lambda g: f"tianjiang.{GENERAL_IDS[GENERALS.index(g)]}"   # noqa: E731
        lq_id = {"父母": "fumu", "兄弟": "xiongdi", "妻財": "qicai", "子孫": "zisun", "官鬼": "guangui"}
        men_card = f"kemen.{MEN_IDS[p['men']]}"
        ch = p["chuan"]
        d0 = next(x for x in dirs if x.key == "overview")
        parts.append(sec("overview",
            f"這一課在{f['liuren.moment'].value}起課：{p['day_gz']}日，{p['yuejiang']['branch']}將加{p['occupy']}時，"
            f"課體{p['kind']}，三傳{''.join(x['branch'] for x in ch)}（{'、'.join(x['general'] for x in ch)}）。"
            f"{tone[d0.direction]}。這一段的方向來自：{d0.reason}。",
            ["liuren.moment", "liuren.day", "liuren.yuejiang", "liuren.occupy", "liuren.kind", "liuren.chuan.chu", "liuren.chuan.zhong", "liuren.chuan.mo"],
            [men_card]))
        parts.append(sec("personality",
            f"課體是{p['kind']}，{f['liuren.kind'].note}。課體說的是這件事的型態，不判吉凶；{p['men']}一門的傳統說法見知識卡。",
            ["liuren.kind", "liuren.plate", "liuren.ke.1", "liuren.ke.2", "liuren.ke.3", "liuren.ke.4"], [men_card]))
        k1, k3 = p["courses"][0], p["courses"][2]
        d = next(x for x in dirs if x.key == "career")
        parts.append(sec("career",
            f"干上神{k1['upper']}{k1['upper_elem']}乘{k1['general']}，代表問事的這一方；支上神{k3['upper']}{k3['upper_elem']}乘{k3['general']}，"
            f"代表對方或事情本身。{tone[d.direction]}；判定規則：{d.reason}。",
            ["liuren.ke.1", "liuren.ke.3", "liuren.day"], [jiang(k1["general"]), jiang(k3["general"])]))
        roles = {"love": "初傳是事情的起頭", "wealth": "中傳是事情的經過", "year": "末傳是事情的歸結"}
        for key, x in zip(("love", "wealth", "year"), ch):
            d = next(y for y in dirs if y.key == key)
            parts.append(sec(key,
                f"{x['pos']}{x['branch']}{x['elem']}乘{x['general']}：對日干{p['day_stem']}{p['day_elem']}是{x['relation']}，六親為{x['liuqin']}；"
                f"{x['general']}是{'吉' if x['good_general'] else '凶'}將。{roles[key]}。{tone[d.direction]}；判定規則：{d.reason}。",
                [x["id"], d.evidence[-1], "liuren.day"], [jiang(x["general"]), f"liuqin.{lq_id[x['liuqin']]}"]))
    else:
        life, soul, five = f["ziwei.palace.命宮"], f["ziwei.soul_star"], f["ziwei.five_class"]
        d0 = next(x for x in dirs if x.key == "overview")
        parts.append(sec("overview",
            f"命宮在{life.label.split('（')[1].rstrip('）')}，主星{life.value}（{life.note}）；{five.value}，命主星{soul.value}。"
            f"{tone[d0.direction]}。方向判定：{d0.reason}。",
            ["ziwei.palace.命宮", "ziwei.five_class", "ziwei.soul_star"], card_for(*life.value.split("、"), "命宮")))
        body = f["ziwei.body_palace"]
        parts.append(sec("personality",
            f"性格以命宮主星{life.value}為主軸，身宮{body.value}則是後天著力之處（{body.note}）。主星的正面與負面特質見知識卡。",
            ["ziwei.palace.命宮", "ziwei.body_palace", "ziwei.soul_star"], card_for(*life.value.split("、"))))
        for key, pname in (("career", "官祿宮"), ("love", "夫妻宮"), ("wealth", "財帛宮")):
            p = f[f"ziwei.palace.{pname}"]
            d = next(x for x in dirs if x.key == key)
            parts.append(sec(key,
                f"{pname}主星{p.value}，{p.note}。{tone[d.direction]}；判定規則：{d.reason}。",
                [p.id], card_for(pname, *p.value.split("、"))))
        ln = next((x for x in chart.facts if x.id.startswith("ziwei.liunian.") and "今年" in x.note), None)
        d = next(x for x in dirs if x.key == "year")
        if ln:
            parts.append(sec("year", f"{ln.label}{ln.value}；{ln.note.replace('・今年', '')}。{tone[d.direction]}。",
                             [ln.id] + d.evidence[1:], card_for("化忌", "化祿")))
    # 擴充包・知識卡（調候、月令格局、紫微格局）：盤上有格局／調候事實，就在總論補一句、引用這些事實與挑到的卡；上面各段不動。
    gj = [x for x in chart.facts if x.group == "格局" or x.id == "bazi.tiaohou"] if chart.system in ("bazi", "ziwei") else []
    gi = next((n for n, s in enumerate(parts) if s.startswith(f"## {titles['overview']}\n")), None)
    if gj and gi is not None:
        gc = [c.id for c in cards if c.id.startswith(("tiaohou.", "geju.", "zwgeju."))
              and any(k and k in x.value + " " + x.note for x in gj for k in c.keywords)]
        if chart.system == "bazi":
            add = ("；".join([f"月令格局為{x.value}（{x.note.split(' → ')[0]}）" for x in gj if x.id == "bazi.pattern"]
                            + [f"調候：{x.note}" for x in gj if x.id == "bazi.tiaohou"])
                   + "。格局與調候的看法見知識卡；調候講寒暖，和扶抑的喜用是兩回事，分開讀。")
        else:
            add = ("x-iztro 判定本盤成格：" + "、".join(x.id.split(".", 2)[2] + ("（破格）" if "破格" in x.value else "") for x in gj)
                   + "。成格條件與宜忌見知識卡；破格表示格照報、力量打折。")
        merge = lambda line, more: ", ".join(dict.fromkeys([y.strip() for y in line.split(",") if y.strip() not in ("", "無")] + more)) or "無"  # noqa: E731
        parts[gi] = re.sub(r"\n依據：(.*)\n知識卡：(.*)\n$",
                           lambda m: f"\n{add}\n依據：{merge(m.group(1), [x.id for x in gj])}\n知識卡：{merge(m.group(2), gc)}\n", parts[gi])
    return "\n".join(parts)


def _mock_astrology(chart: ChartData, dirs: list[Direction], sec, tone: dict[str, str]) -> str:
    """西洋占星（12-6）的離線解讀：同一套事實、卡、方向規則，模板組句；每個「X 在 Y 座」「X 與 Y 三分相」都能被 chart_check 對回盤上。"""
    from fortune.astrology.engine import ASPECT_ZH, SIGN_ELEMENT, SIGN_IDS, SIGN_MODALITY, SIGNS, house_zh
    p = chart.payload
    pl = {x["key"]: x for x in p["planets"]}
    ang = p.get("angles")
    sid = lambda sign: f"sign.{SIGN_IDS[SIGNS.index(sign)]}"  # noqa: E731
    d = {x.key: x for x in dirs}

    def where(k: str) -> str:
        x = pl[k]
        return f"{x['name']}在{x['sign']}座" + (f"・{house_zh(x['house'])}" if x["house"] else "")

    def aspects_of(k: str) -> list[dict]:
        return [a for a in p["aspects"] if k in (a["a"], a["b"])]

    def asp_text(k: str) -> str:
        xs = aspects_of(k)
        return "、".join(f"{pl[k]['name']}與{pl[a['b'] if a['a'] == k else a['a']]['name']}{a['name']}" for a in xs) or f"{pl[k]['name']}沒有容許度內的主要相位"

    def in_house(n: int) -> str:
        names = "、".join(pl[k]["name"] for k in p["houses"][n - 1]["planets"])
        return f"宮內有{names}" if names else "宮內沒有行星"

    def style(sign: str) -> str:
        i = SIGNS.index(sign)
        return f"{SIGN_ELEMENT[i % 4]}象・{SIGN_MODALITY[i % 3]}星座"

    acards = lambda xs: [f"aspect.{a['type']}" for a in xs]  # noqa: E731
    out = []
    sun, moon = pl["sun"], pl["moon"]
    if ang:
        r = p["chart_ruler"]
        out.append(sec("overview",
            f"上升{ang['asc']['sign']}座（{ang['asc']['deg']}），命主星是{pl[r]['name']}，{where(r)}。{where('sun')}，{where('moon')}。"
            f"{tone[d['overview'].direction]}。這一段的方向來自：{d['overview'].reason}。",
            d["overview"].evidence[:4] + ["astro.planet.sun", "astro.planet.moon"],
            [sid(ang["asc"]["sign"]), f"planet.{r}", "house.1"]))
    else:
        out.append(sec("overview",
            f"這張盤資料不足：沒有出生時辰或出生地，就沒有上升與宮位。{where('sun')}，{where('moon')}；總論改看太陽。"
            f"{tone[d['overview'].direction]}。這一段的方向來自：{d['overview'].reason}。",
            d["overview"].evidence + ["astro.planet.moon"], ["planet.sun", sid(sun["sign"])]))

    asc_txt = (f"上升{ang['asc']['sign']}座（{style(ang['asc']['sign'])}），是別人對你的第一印象與面對世界的姿態。" if ang
               else "上升需要出生時辰與出生地，這張盤資料不足，只看太陽與月亮。")
    out.append(sec("personality",
        f"性格看太陽、月亮、上升三個點。太陽在{sun['sign']}座（{style(sun['sign'])}），是意志與人生主軸；"
        f"月亮在{moon['sign']}座（{style(moon['sign'])}），是情緒與安全感的來源；{asc_txt}"
        "三個星座各自的特質見知識卡，彼此不同的地方，常是內在需要協調的地方。",
        ["astro.planet.sun", "astro.planet.moon", "astro.angle.asc"],
        ["planet.sun", "planet.moon", sid(sun["sign"]), sid(moon["sign"])] + ([sid(ang["asc"]["sign"])] if ang else [])))

    if ang:
        from fortune.astrology.engine import RULER
        mr = RULER[int(ang["mc"]["lon"] // 30) % 12]
        h10 = p["houses"][9]
        out.append(sec("career",
            f"事業看第十宮與天頂。天頂在{ang['mc']['sign']}座，守護星是{pl[mr]['name']}，{where(mr)}；第十宮是{h10['sign']}座，{in_house(10)}。"
            f"{tone[d['career'].direction]}；判定規則：{d['career'].reason}。",
            d["career"].evidence,
            ["house.10", f"planet.{mr}", sid(ang["mc"]["sign"])] + [f"planet.{k}" for k in h10["planets"]]))
    else:
        out.append(sec("career", "事業看第十宮與天頂，需要出生時辰與出生地才排得出來；這張盤資料不足，這一段不下判斷。",
                       d["career"].evidence, ["house.10"]))

    venus = pl["venus"]
    h7 = (f"第七宮是{p['houses'][6]['sign']}座，{in_house(7)}。" if ang else "第七宮需要出生時辰與出生地，資料不足，這段只看金星。")
    out.append(sec("love",
        f"感情看金星與第七宮。{where('venus')}；{asp_text('venus')}。{h7}{tone[d['love'].direction]}；判定規則：{d['love'].reason}。",
        d["love"].evidence, ["planet.venus", sid(venus["sign"])] + (["house.7"] if ang else []) + acards(aspects_of("venus"))))

    if ang:
        h2 = p["houses"][1]
        out.append(sec("wealth",
            f"財運看第二宮與它的守護星。第二宮是{h2['sign']}座，{in_house(2)}；守護星{pl[h2['ruler']]['name']}，{where(h2['ruler'])}；{asp_text(h2['ruler'])}。"
            f"{tone[d['wealth'].direction]}；判定規則：{d['wealth'].reason}。",
            d["wealth"].evidence, ["house.2", f"planet.{h2['ruler']}"] + [f"planet.{k}" for k in h2["planets"]]))
    else:
        out.append(sec("wealth", "財運看第二宮與它的守護星，需要出生時辰與出生地才排得出來；這張盤資料不足，這一段不下判斷。",
                       d["wealth"].evidence, ["house.2"]))

    asp = p["aspects"]
    harm = [a for a in asp if a["type"] in ("trine", "sextile")]
    hard = [a for a in asp if a["type"] in ("square", "opposition")]
    tight = sorted(asp, key=lambda a: a["orb"])[:3]
    tight_txt = "、".join(f"{pl[a['a']]['name']}與{pl[a['b']]['name']}{ASPECT_ZH[a['type']]}（差 {a['orb']:.2f}°）" for a in tight)
    out.append(sec("year",
        (f"全盤共有 {len(asp)} 組主要相位：和諧（三分、六分）{len(harm)} 組、緊張（四分、對分）{len(hard)} 組、合相 {len(asp) - len(harm) - len(hard)} 組。"
         f"最緊密的是{tight_txt}，容許度越小，影響通常越明顯。" if asp else "這張盤沒有落在容許度內的主要相位。")
        + f"{tone[d['year'].direction]}。這一段看的是本命盤的整體結構，不是流年；行運不在本單元。",
        d["year"].evidence or ["astro.planet.sun", "astro.planet.moon"], acards(asp)))
    return "\n".join(out)


def _mock_xiaoliuren(chart: ChartData, cmap: dict[str, Card], dirs: list[Direction], sec, tone: dict[str, str]) -> list[str]:
    """小六壬的離線解讀（12-2 加映）：三步落宮、本課吉凶、三宮走勢、問事讀法（知識卡「常見組合」）、宜忌。"""
    f = {x.id: x for x in chart.facts}
    p = chart.payload
    pid = {x["name"]: x["id"] for x in p["palaces"]}
    steps = p["steps"]
    d = {x.key: x for x in dirs}
    month, day = steps[0], steps[1]
    cards = [f"liugong.{pid[s['palace']]}" for s in steps]
    head = f"這一課以{f['xiaoliuren.moment'].value}起課，農曆{f['xiaoliuren.lunar'].value}"
    if not p.get("result"):
        why = "時辰不明，時上不猜，所以這一段不判吉凶"
        out = [sec("overview",
                   f"{head}，時辰不明。月上{month['palace']}、日上{day['palace']}照算，時上沒有落宮。"
                   f"十二時辰候選是{f['xiaoliuren.candidates'].value}，請對照實際時辰再起課。",
                   ["xiaoliuren.moment", "xiaoliuren.lunar", "xiaoliuren.step.month", "xiaoliuren.step.day", "xiaoliuren.candidates"], cards),
               sec("personality",
                   f"目前看得到的是月上{month['palace']}（{month['luck']}）、日上{day['palace']}（{day['luck']}），時上待定。"
                   "課程的讀法是月上看起頭、日上看經過、時上看結果，結果要等時辰確定才知道。",
                   ["xiaoliuren.path", "xiaoliuren.step.month", "xiaoliuren.step.day"], cards)]
        for key in ("career", "love", "wealth", "year"):
            out.append(sec(key, f"{why}；各類事情都要等時上落宮才能查六宮表。", ["xiaoliuren.result", "xiaoliuren.candidates"], []))
        return out

    hour, res, luck = steps[2], p["result"], p["luck"]
    rcard = f"liugong.{pid[res]}"
    combos = {}
    for line in (cmap[rcard].sections.get("常見組合", "") if rcard in cmap else "").splitlines():
        m = re.match(r"-\s*「(.+?)」[：:]\s*(.+)", line.strip())
        if m:
            combos[m.group(1)] = m.group(2).rstrip("。")
    result = f["xiaoliuren.result"]
    out = [sec("overview",
               f"{head}，時辰{f['xiaoliuren.hour'].value.split('（')[0]}。月上{month['palace']}、日上{day['palace']}，時上落在{res}，"
               f"{res}在六宮表屬{luck}（{result.note}）。{tone[d['overview'].direction]}。這一段的方向來自：{d['overview'].reason}。",
               ["xiaoliuren.moment", "xiaoliuren.lunar", "xiaoliuren.hour", "xiaoliuren.step.hour", "xiaoliuren.result"], [rcard]),
           sec("personality",
               f"三宮走勢是{f['xiaoliuren.path'].value}。課程的讀法是月上看起頭、日上看經過、時上看結果："
               f"起頭{month['palace']}（{month['luck']}），經過{day['palace']}（{day['luck']}），結果{hour['palace']}（{hour['luck']}）。"
               f"{tone[d['personality'].direction]}；判定規則：三宮皆吉為吉、三宮皆凶為凶、吉凶互見為平。各宮的意思見知識卡。",
               ["xiaoliuren.path", "xiaoliuren.step.month", "xiaoliuren.step.day", "xiaoliuren.step.hour"], cards)]
    for key, ask in (("career", "問事業"), ("love", "問感情"), ("wealth", "問財")):
        out.append(sec(key,
                       f"{ask}一樣看時上落宮：{res}（{luck}）。{res}的問事讀法：{combos.get(ask, result.note.split('：')[-1])}。"
                       f"{tone[d[key].direction]}。小六壬一課只落一宮，事業、感情、財運同一個吉凶，差別在讀法。",
                       ["xiaoliuren.result", "xiaoliuren.step.hour"], [rcard]))
    adv = f["xiaoliuren.advice"]
    out.append(sec("year",
                   f"時機與宜忌看時上{res}：{adv.value}（{adv.note}）。{tone[d['year'].direction]}。"
                   "小六壬一課只管眼前這件事，不隨年份推算，所以這一段看的是宜忌，不是流年。",
                   ["xiaoliuren.advice", "xiaoliuren.result"], [rcard]))
    return out


# ---------------------------------------------------------------- 主流程
def reading_today(now: date | None = None) -> date:
    """解讀用的「今天」：12 月起流年改看明年（年底再講今年對客人沒意義）。取明年 3/1，確定已過立春。"""
    now = now or date.today()
    return date(now.year + 1, 3, 1) if now.month == 12 else now


def _prepare(system: str, birth: BirthInput, focus: str | None, today: date | None, school=None):
    year_hint = None
    if today is None:
        today = reading_today()
        if today.year != date.today().year:
            year_hint = (f"「流年」那一段看的是 {today.year} 年（明年），內文請寫「{today.year} 年」，不要寫「今年」；"
                         f"先用一句白話講 {today.year} 年感情運的整體方向，再說可能遇到的具體狀況。")
            focus = f"{focus}；{year_hint}" if focus else year_hint
    chart = cast(system, birth, today=today, school=school)
    cards = select_cards(chart)
    dirs = directions(chart)
    persona = load_persona()
    return chart, cards, dirs, persona, system_prompt(persona, chart.system), user_prompt(chart, cards, dirs, focus)


def _finish(chart: ChartData, cards: list[Card], dirs: list[Direction], persona: Persona, res: llm.LLMResult) -> Reading:
    from fortune.reading.checks import run_checks
    sections = parse_sections(res.text, dirs, chart.system)
    r = Reading(system=chart.system, system_zh=chart.system_zh, subject=chart.subject, persona=persona.name,
                sections=sections, disclaimer=persona.disclaimer, raw_text=res.text,
                cost_usd=res.cost_usd, backend=res.backend, model=res.model, byok=res.byok,
                usage={"input_tokens": res.input_tokens, "output_tokens": res.output_tokens, "cache_read_tokens": res.cache_read_tokens},
                warnings=chart.warnings)
    if res.truncated:
        r.warnings = r.warnings + [f"模型輸出達 token 上限被截斷（已重試一次），缺漏段落請提高 READING_MAX_TOKENS（目前 {get_settings().reading_max_tokens}）"]
    elif res.retried:
        r.warnings = r.warnings + ["模型第一次輸出被 token 上限截斷，已自動加倍重試成功"]
    r.checks = run_checks(r, chart)
    return r


def make_reading(system: str, birth: BirthInput, *, focus: str | None = None, today: date | None = None, school=None) -> tuple[Reading, ChartData]:
    chart, cards, dirs, persona, sp, up = _prepare(system, birth, focus, today, school)
    res = llm.complete(sp, up, fallback=lambda: mock_reading(chart, cards, dirs, persona, focus))
    return _finish(chart, cards, dirs, persona, res), chart


def stream_reading(system: str, birth: BirthInput, *, focus: str | None = None, today: date | None = None, school=None,
                   provider=None) -> Iterator[str | tuple[Reading, ChartData]]:
    """逐字 yield 文字；最後 yield (Reading, ChartData)。provider：自帶金鑰時明確傳入（串流跨執行緒，不能靠 contextvar）。"""
    chart, cards, dirs, persona, sp, up = _prepare(system, birth, focus, today, school)
    for item in llm.stream(sp, up, fallback=lambda: mock_reading(chart, cards, dirs, persona, focus), provider=provider):
        if isinstance(item, llm.LLMResult):
            yield _finish(chart, cards, dirs, persona, item), chart
        else:
            yield item
