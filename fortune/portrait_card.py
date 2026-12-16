"""在伺服器上把「命定另一半畫像卡」畫成一張直式 JPG（畫像＋稱號＋關鍵字＋文字敘述＋在哪裡遇到＋網址）。

手機瀏覽器（特別是 iPhone）用畫布自己拼圖常常失敗，所以改由伺服器做好整張圖傳回去，
客人直接長按或分享就好。字型用專案內附的 Noto Sans TC 子集（Big5 常用字）。
"""

from __future__ import annotations

import base64
import io
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

FONT = Path(__file__).parent / "assets" / "NotoSansTC-Regular-sub.otf"
W, H = 1080, 1920
NO_LINE_START = set("，。、；：？！）」』》〉…")   # 標點不放行首（可稍微超出一點）
GOLD, CREAM, MUTED = (232, 199, 122), (243, 233, 220), (201, 191, 214)


def _font(size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(str(FONT), size)


def _wrap(d: ImageDraw.ImageDraw, text: str, font, max_w: int) -> list[str]:
    lines, line = [], ""
    for ch in " ".join(str(text or "").split()):
        if line and d.textlength(line + ch, font=font) > max_w and ch not in NO_LINE_START:
            lines.append(line)
            line = "" if ch == " " else ch
        else:
            line += ch
    if line:
        lines.append(line)
    return lines


def _center(d, y, text, font, fill, stroke=0, max_w=W - 80):
    while d.textlength(text, font=font) > max_w and font.size > 24:
        font = _font(font.size - 2)
    w = d.textlength(text, font=font)
    d.text(((W - w) / 2, y), text, font=font, fill=fill, stroke_width=stroke, stroke_fill=fill)


def compose(r: dict, image_b64: str | None, name: str, host: str) -> bytes:
    bg = Image.new("RGB", (W, H))
    g = ImageDraw.Draw(bg)
    for y in range(H):
        t = y / H
        g.line([(0, y), (W, y)], fill=(int(27 + 31 * t), int(21 + 10 * t), int(48 - 2 * t)))
    d = ImageDraw.Draw(bg)
    _center(d, 50, f"{name}的命定另一半", _font(52), GOLD, stroke=1)

    iy, iw, h = 135, 640, 0
    if image_b64:
        pic = Image.open(io.BytesIO(base64.b64decode(image_b64))).convert("RGB")
        h = min(int(iw * pic.height / pic.width), 853)
        crop_h = min(pic.height, int(pic.width * h / iw))
        pic = pic.crop((0, 0, pic.width, crop_h)).resize((iw, h), Image.LANCZOS)
        mask = Image.new("L", (iw, h), 0)
        ImageDraw.Draw(mask).rounded_rectangle((0, 0, iw, h), radius=36, fill=255)
        bg.paste(pic, ((W - iw) // 2, iy), mask)

    y = iy + h + 40
    _center(d, y, str(r.get("title") or ""), _font(56), GOLD, stroke=1)
    y += 85
    _center(d, y, "　".join(f"#{t}" for t in (r.get("traits") or [])), _font(38), CREAM)
    y += 85

    tx, tw, footer = 90, W - 180, H - 160
    body = _font(34)
    who = "他" if r.get("want") == "male" else "她"
    where_font = _font(32)
    where = _wrap(d, f"在哪裡容易遇到{who}：{r['where']}", where_font, tw) if r.get("where") else []
    room = max(1, (footer - y - len(where) * 46 - (30 if where else 0)) // 50)
    desc = _wrap(d, str(r.get("description") or ""), body, tw)
    if len(desc) > room:
        desc = desc[:room]
        desc[-1] = desc[-1][:-1] + "…"
    for line in desc:
        d.text((tx, y), line, font=body, fill=CREAM)
        y += 50
    if where:
        y += 30
        for line in where:
            d.text((tx, y), line, font=where_font, fill=GOLD)
            y += 46

    _center(d, H - 125, "月老合盤｜免費測你們合不合", _font(34), GOLD)
    _center(d, H - 75, host, _font(30), MUTED)
    out = io.BytesIO()
    bg.save(out, "JPEG", quality=88)
    return out.getvalue()
