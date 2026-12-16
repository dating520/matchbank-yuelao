"""「命定另一半畫像卡」（付費）：從命盤推「適合你的另一半」，再用 Google Gemini 畫成插畫。

流程：排八字（有出生時間再加紫微）→ 主 LLM（DeepSeek）讀盤面事實，寫另一半的白話描述與英文畫圖提示
→ Google 圖像模型畫插畫風肖像。沒設 Google 金鑰或畫圖失敗時，照樣給文字，不讓客人白付錢。

不收客人照片（個資風險），只用出生資料。畫插畫風、成年人、不像任何真人。

環境變數：
  GOOGLE_API_KEY（或 GEMINI_API_KEY）  Google AI Studio 的金鑰
  GOOGLE_IMAGE_MODEL                     預設 gemini-2.5-flash-image
"""

from __future__ import annotations

import json
import os
import re
from typing import Any

import httpx

from fortune.birth import BirthInput

IMAGE_MODEL_DEFAULT = "gemini-2.5-flash-image"
IMAGE_COST_USD = 0.04          # 一張約略成本，記帳用
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"

STYLE = ("Soft hand-drawn digital illustration, warm pastel colors, gentle light, upper-body portrait, "
         "romantic and friendly mood, clean simple background with subtle red-thread and flower motifs. "
         "The person is a fictional adult (25-35 years old) of East Asian appearance, fully clothed in everyday "
         "fashion, not resembling any real person or celebrity. No text, no letters, no logos, no watermark.")


def _google_key() -> str:
    return (os.environ.get("GOOGLE_API_KEY") or os.environ.get("GEMINI_API_KEY") or "").strip()


def image_ready() -> bool:
    return bool(_google_key())


def _facts(birth: BirthInput) -> tuple[str, list[str]]:
    """八字必排；有出生時間再加紫微。回傳盤面事實文字與用到的系統。"""
    from fortune.chart import cast
    parts, used = [], []
    for system in ("bazi", "ziwei"):
        if system == "ziwei" and not birth.birth_time:
            continue
        try:
            ch = cast(system, birth)
        except Exception:   # 紫微缺時辰等：略過
            continue
        parts.append(f"【{ch.system_zh}】\n{ch.facts_text()}")
        used.append(system)
    return "\n\n".join(parts), used


SYSTEM = """你是相親銀行「月老合盤」的月老，溫暖、親切、說白話。
任務：只根據下面的盤面事實（八字看配偶星與日支夫妻宮；紫微看夫妻宮主星與四化），推出「最適合命主的另一半」是什麼樣的人。
規則：
- 不可編造盤面沒有的事實；不要說出具體年份、日期，不要做保證。
- 只寫個性、氣質、生活風格、外在給人的感覺（例如溫柔、俐落、愛笑），不要寫身高體重、身材或膚色等身體細節。
- 另一半一律是成年人。
- 只輸出一個 JSON 物件，不要 Markdown、不要前後說明。欄位：
  "title": 8～14 字的稱號，例如「溫柔又有主見的知性系女孩」
  "traits": 3 個關鍵字（每個 2～6 字）
  "description": 120～180 字，用「你」稱呼命主，描述這個人的個性、相處時的樣子、為什麼適合你（點出依據，例如「你的夫妻宮…」，術語要順便用白話解釋）
  "where": 一句話，這樣的人比較可能在什麼場合遇到
  "image_prompt": 英文，60～90 字，描述這個人的氣質、表情、髮型、穿搭風格與場景，只寫外觀與氛圍，不要寫畫風"""


def describe(birth: BirthInput, want: str) -> tuple[dict[str, Any], Any]:
    """主 LLM 寫另一半描述。回傳 (dict, LLMResult)。"""
    from fortune.reading import llm
    facts, used = _facts(birth)
    who = "女生" if want == "female" else "男生"
    user = f"命主想看的另一半：{who}\n\n=== 盤面事實（唯一可用的依據）===\n{facts}\n\n請輸出 JSON。"

    def fallback() -> str:
        return json.dumps({
            "title": "溫柔又懂你的那個人",
            "traits": ["溫柔", "穩定", "好溝通"],
            "description": "（離線示範）適合你的人，個性溫和、願意聽你說話，相處起來輕鬆不費力。月老暫時連不上，正式解讀請稍後再試。",
            "where": "朋友介紹或小型聚會",
            "image_prompt": "a gentle smiling person with shoulder-length hair, wearing a cream knit sweater, sitting in a sunny cafe",
        }, ensure_ascii=False)

    res = llm.complete(SYSTEM, user, fallback=fallback, max_tokens=3000)
    data = _parse(res.text) or json.loads(fallback())
    data["traits"] = [str(t) for t in (data.get("traits") or [])][:3]
    data["systems"] = used
    data["want"] = want
    return data, res


def _parse(text: str) -> dict[str, Any] | None:
    m = re.search(r"\{.*\}", text or "", re.S)
    if not m:
        return None
    try:
        d = json.loads(m.group(0))
    except ValueError:
        return None
    return d if isinstance(d, dict) and d.get("description") else None


def draw(image_prompt: str, want: str) -> dict[str, str] | None:
    """Google Gemini 畫圖。成功回傳 {"mime", "data"(base64)}；沒金鑰或失敗回傳 None。"""
    key = _google_key()
    if not key:
        return None
    gender = "woman" if want == "female" else "man"
    prompt = f"A portrait of a fictional adult {gender}. {image_prompt} {STYLE}"
    model = (os.environ.get("GOOGLE_IMAGE_MODEL") or IMAGE_MODEL_DEFAULT).strip()
    body: dict[str, Any] = {"contents": [{"parts": [{"text": prompt}]}],
                            "generationConfig": {"responseModalities": ["IMAGE"], "imageConfig": {"aspectRatio": "3:4"}}}
    try:
        with httpx.Client(timeout=90) as c:
            r = c.post(GEMINI_URL.format(model=model), headers={"x-goog-api-key": key}, json=body)
            if r.status_code == 400:   # 有些模型不吃 imageConfig：拿掉再試一次
                body["generationConfig"].pop("imageConfig", None)
                r = c.post(GEMINI_URL.format(model=model), headers={"x-goog-api-key": key}, json=body)
            r.raise_for_status()
            for cand in r.json().get("candidates") or []:
                for part in (cand.get("content") or {}).get("parts") or []:
                    inline = part.get("inlineData") or part.get("inline_data")
                    if inline and inline.get("data"):
                        return {"mime": inline.get("mimeType") or inline.get("mime_type") or "image/png", "data": inline["data"]}
            print(f"[portrait] Google 沒回圖：{str(r.json())[:300]}")
    except Exception as e:   # 網路、金鑰、額度問題：只給文字
        print(f"[portrait] 畫圖失敗：{e}")
    return None


def startup_check() -> None:
    """開機自檢（背景執行，只寫 log）：金鑰能不能用、畫圖模型找不找得到（查模型資料免費）。
    設 PORTRAIT_SELFTEST=1 時再實際畫一張（約 0.03 美元），確認畫圖整條路通。"""
    key = _google_key()
    if not key:
        print("[portrait] 自檢：沒設 GOOGLE_API_KEY，畫像卡只會給文字")
        return
    model = (os.environ.get("GOOGLE_IMAGE_MODEL") or IMAGE_MODEL_DEFAULT).strip()
    try:
        r = httpx.get(f"https://generativelanguage.googleapis.com/v1beta/models/{model}", headers={"x-goog-api-key": key}, timeout=20)
        print(f"[portrait] 自檢：模型 {model} 查詢結果 HTTP {r.status_code} {'' if r.status_code == 200 else r.text[:200]}")
    except Exception as e:
        print(f"[portrait] 自檢：查模型失敗 {e}")
    if os.environ.get("PORTRAIT_SELFTEST") == "1":
        img = draw("a gentle smiling person with shoulder-length hair, wearing a cream knit sweater, in a sunny cafe", "female")
        print(f"[portrait] 自檢：試畫一張 {'成功，' + str(len(img['data'])) + ' 字元 ' + img['mime'] if img else '失敗'}")
