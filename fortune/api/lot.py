"""新年活動「2027 月老姻緣籤」：抽籤 → 留資料領小禮 → 直接開通加值報告。

- 抽籤在伺服器做，結果簽章成「籤票」，客人改不了抽到的籤。
- 一支手機限領一次；上上籤限量，送完自動改送大吉籤的小禮。
- 小禮用的是跟付費一樣的購買憑證（entitlement），30 天內可重看；換手機用兌換碼＋手機末三碼找回。
- 紀錄存在 Render Key Value（REDIS_URL）。沒接上就不開放領獎，因為免費主機重啟會清掉檔案，會重複送。
  手機只存雜湊值；姓名手機等名單送到 Google 試算表（LOT_WEBHOOK_URL）後就從這裡刪掉。

環境變數：LOT_ENABLED=1 才會開放（預設關）；LOT_PREVIEW=1 測試時略過活動日期；LOT_TOP_LIMIT 上上籤份數（預設 20）；
LOT_PORTRAIT=0 上上籤先不送畫像卡；LOT_WEBHOOK_URL 名單要送去的試算表程式（deploy/lot_leads.gs，沒設就不開放）。
免費版 Key Value 重啟會清空，所以找回小禮時 Redis 查不到就改查試算表。
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import random
import re
import secrets
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import APIRouter, BackgroundTasks, Request
from pydantic import BaseModel, Field

from fortune.api import pay
from fortune.payment import entitlement as ent

log = logging.getLogger("fortune.lot")
router = APIRouter()

TW = timezone(timedelta(hours=8))
START = datetime(2027, 1, 1, tzinfo=TW).timestamp()
END = datetime(2027, 2, 15, tzinfo=TW).timestamp()      # 2/14 整天都算
KEEP = 150 * 86400
LOTS = [("上上籤", 5, "bundle"), ("大吉籤", 15, "deep_synastry"), ("中吉籤", 30, "love_year"), ("小吉籤", 50, "unlimited_chat")]
FORM = json.loads((Path(__file__).parent / "lot_form.json").read_text(encoding="utf-8"))   # 題目同「1對1預約表單」，lot.html 內嵌同一份
FIELDS = [f for st in FORM for f in st["fields"]]
NOT_SINGLE = "非單身，不符合報名資格"
ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
_rng = random.SystemRandom()


def _on(name: str, default: str = "0") -> bool:
    return (os.environ.get(name) or default).strip() == "1"


def _hook() -> str:
    return os.environ.get("LOT_WEBHOOK_URL", "").strip()


def _top_limit() -> int:
    return int(os.environ.get("LOT_TOP_LIMIT") or 20)


def _closed() -> str | None:
    if not _on("LOT_ENABLED"):
        return "活動還沒開放，請稍後再來。"
    if pay._redis() is None or not _hook():
        return "活動準備中，請稍後再來。"
    if not _on("LOT_PREVIEW"):
        if time.time() < START:
            return "活動 2027 年 1 月 1 日開始，到時候再來求籤喔！"
        if time.time() >= END:
            return "活動已經結束，謝謝您的參與。"
    return None


def _mac(kind: str, s: str) -> str:
    return hmac.new(ent._secret(), f"lot:{kind}:{s}".encode(), hashlib.sha256).hexdigest()


def _sign(body: dict) -> str:
    raw = ent._b64(json.dumps(body, separators=(",", ":")).encode())
    return raw + "." + _mac("ticket", raw)


def _open(ticket: str) -> dict | None:
    raw, _, sig = ticket.partition(".")
    if not hmac.compare_digest(sig.encode(), _mac("ticket", raw).encode()):
        return None
    try:
        body = json.loads(ent._unb64(raw))
    except Exception:  # noqa: BLE001
        return None
    return body if body.get("exp", 0) > time.time() else None


def _items(product: str) -> list[str]:
    g = ent.grants(product)
    return [i for i in g if i != "portrait"] if product == "bundle" and not _on("LOT_PORTRAIT", "1") else g


def _gift(product: str) -> dict:
    items = _items(product)
    name = ent.PRODUCTS[product]["name"]
    if product == "bundle" and len(items) == 3:
        name = "三合一感情禮"
    return {"product": product, "name": name, "items": [ent.PRODUCTS[i]["name"] for i in items]}


def _tokens(product: str, code: str, at: int) -> list[str]:
    return [ent.issue(i, code, at) for i in _items(product)]


def _ip(request: Request) -> str:
    return request.headers.get("x-forwarded-for", request.client.host if request.client else "?").split(",")[0].strip()


def _over(r, key: str, limit: int, ttl: int = 86400) -> bool:
    n = r.incr(key)
    if n == 1:
        r.expire(key, ttl)
    return n > limit


@router.get("/api/lot/status")
def status():
    msg = _closed()
    return {"open": msg is None, "message": msg, "lots": [{"name": n, "gift": _gift(p)} for n, _, p in LOTS]}


@router.post("/api/lot/draw")
def draw():
    if (msg := _closed()):
        return pay._err(403, "lot_closed", msg)
    i = _rng.choices(range(len(LOTS)), weights=[w for _, w, _ in LOTS])[0]
    ticket = _sign({"l": i, "n": secrets.token_hex(8), "exp": int(time.time()) + 7 * 86400})
    return {"lot": i, "name": LOTS[i][0], "gift": _gift(LOTS[i][2]), "ticket": ticket}


class ClaimReq(BaseModel):
    ticket: str = Field(max_length=400)
    answers: dict[str, str | list[str]]
    agree: bool = False


def _check(answers: dict) -> tuple[dict[str, str], str | None, str]:
    """逐題檢查。回 (整理好的答案, 有問題的題目, 說明)。"""
    out: dict[str, str] = {}
    for f in FIELDS:
        k, t, v = f["k"], f["t"], answers.get(f["k"])
        if t == "many":
            v = v if isinstance(v, list) else []
            if not v or any(x not in f["o"] for x in v):
                return out, k, "這題請至少選一個"
            if len(set(v)) > f.get("limit", len(f["o"])):
                return out, k, f"這題最多選 {f['limit']} 個"
            out[k] = "、".join(dict.fromkeys(v))
            continue
        v = v.strip() if isinstance(v, str) else ""
        if not v:
            return out, k, "這題必須回答"
        if t in ("one", "select") and v not in f["o"]:
            return out, k, "請重新選擇"
        if t in ("text", "email", "long") and len(v) > f["max"]:
            return out, k, f"請控制在 {f['max']} 字以內"
        if t == "email" and not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", v):
            return out, k, "請輸入正確的電子信箱"
        if t == "phone":
            v = re.sub(r"[\s-]", "", v)
            if not re.fullmatch(r"09[0-9]{8}", v):
                return out, k, "手機號碼請填 09 開頭共 10 碼"
        if t == "year" and not (re.fullmatch(r"[0-9]{4}", v) and 1930 <= int(v) <= datetime.now(TW).year - 18):
            return out, k, "請填西元出生年，並需年滿 18 歲"
        if t == "num" and not (re.fullmatch(r"[0-9]{2,3}(\.[0-9])?", v) and f["min"] <= float(v) <= f["max"]):
            return out, k, "請確認數字是否正確"
        out[k] = v
    if out["感情狀況"] == NOT_SINGLE:
        return out, "感情狀況", "這個活動只開放單身朋友領取小禮，謝謝您的理解"
    return out, None, ""


@router.post("/api/lot/claim")
def claim(req: ClaimReq, request: Request, bg: BackgroundTasks):
    if (msg := _closed()):
        return pay._err(403, "lot_closed", msg)
    ans, bad, why = _check(req.answers)
    if bad:
        return pay._err(400, "bad_field", why, field=bad)
    phone = ans["手機"]
    if not req.agree:
        return pay._err(400, "need_agree", "請勾選同意後再送出")
    t = _open(req.ticket)
    if not t:
        return pay._err(400, "bad_ticket", "這支籤已經過期，請重新求籤")
    r = pay._redis()
    try:
        if _over(r, f"lot:ip:{_ip(request)}", 30):
            return pay._err(429, "too_many", "今天領取次數太多了，請明天再試")
        tk, pk = f"lot:ticket:{t['n']}", f"lot:phone:{_mac('phone', phone)}"
        if not r.set(tk, "1", nx=True, ex=KEEP):
            return pay._err(409, "ticket_used", "這支籤已經領過小禮了")
        code = "LOT" + "".join(secrets.choice(ALPHABET) for _ in range(8))
        if not r.set(pk, code, nx=True, ex=KEEP):
            r.delete(tk)
            return pay._err(409, "phone_used", "這支手機號碼已經領過小禮了。要找回報告，請用當時的兌換碼。")
        lot, _, product = LOTS[t["l"]]
        swapped = False
        if product == "bundle" and r.incr("lot:top") > _top_limit():
            product, swapped = LOTS[1][2], True
        now = int(time.time())
        r.set(f"lot:code:{code}", json.dumps({"p": product, "at": now, "k": _mac("last3", code + phone[-3:])}), ex=KEEP)
        gift = _gift(product)
        r.rpush("lot:leads", json.dumps({
            "領取時間": datetime.now(TW).strftime("%Y-%m-%d %H:%M:%S"), **ans,
            "抽到的籤": lot, "小禮": gift["name"], "兌換碼": code}, ensure_ascii=False))
    except Exception as e:  # noqa: BLE001
        log.warning("lot claim store failed: %s", type(e).__name__)
        return pay._err(503, "store_failed", "系統忙線中，請稍後再試一次")
    bg.add_task(flush_leads)
    log.info("lot claim ok %s", product)
    return {"code": code, "gift": gift, "swapped": swapped, "tokens": _tokens(product, code, now)}


def _post(body: dict) -> dict:
    """呼叫試算表程式；失敗就丟例外（例外內容不寫進紀錄，避免網址外流）。"""
    import httpx
    res = httpx.post(_hook(), json=body, timeout=20, follow_redirects=True)
    if res.status_code != 200:
        raise RuntimeError(f"HTTP {res.status_code}")
    return res.json()


def _find_in_sheet(code: str, last3: str) -> dict | None:
    """Redis 紀錄不見時，到試算表用兌換碼＋末三碼找回。"""
    if not _hook():
        return None
    d = _post({"action": "find", "code": code, "last3": last3})
    names = {_gift(p)["name"]: p for _, _, p in LOTS} | {"四合一超值組": "bundle", "三合一感情禮": "bundle"}
    if d.get("ok") is not True or d.get("gift") not in names:
        return None
    at = datetime.strptime(d["time"], "%Y-%m-%d %H:%M:%S").replace(tzinfo=TW).timestamp()
    return {"p": names[d["gift"]], "at": int(at), "k": _mac("last3", code + last3)}


def flush_leads() -> int:
    """把名單送到 Google 試算表；送成功才從 Redis 刪掉，失敗就留著，下一位領獎時再補送。"""
    r, sent = pay._redis(), 0
    if not _hook() or r is None:
        return 0
    for raw in r.lrange("lot:leads", 0, 49):
        try:
            if _post({"action": "add", "row": json.loads(raw)}).get("ok") is not True:
                raise RuntimeError("sheet refused")
        except Exception as e:  # noqa: BLE001
            log.warning("lot lead not delivered: %s", type(e).__name__)
            break
        r.lrem("lot:leads", 1, raw)
        sent += 1
    return sent


class RedeemReq(BaseModel):
    code: str = Field(max_length=20)
    last3: str = Field(max_length=6)


@router.post("/api/lot/redeem")
def redeem(req: RedeemReq):
    """換手機找回小禮。活動結束後仍可用，直到報告 30 天期滿。"""
    code, last3 = req.code.strip().upper(), req.last3.strip()
    if not re.fullmatch(r"LOT[A-Z0-9]{8}", code) or not re.fullmatch(r"[0-9]{3}", last3):
        return pay._err(400, "bad_code", "請填 LOT 開頭的兌換碼，和手機號碼最後三碼")
    r = pay._redis()
    if r is None:
        return pay._err(503, "store_failed", "系統忙線中，請稍後再試一次")
    try:
        if _over(r, f"lot:try:{code}", 10):
            return pay._err(429, "too_many", "試太多次了，請明天再試")
        rec = json.loads(r.get(f"lot:code:{code}") or "{}") or _find_in_sheet(code, last3)
    except Exception as e:  # noqa: BLE001
        log.warning("lot redeem failed: %s", type(e).__name__)
        return pay._err(503, "store_failed", "系統忙線中，請稍後再試一次")
    if not rec or not hmac.compare_digest(rec["k"], _mac("last3", code + last3)):
        return pay._err(404, "not_found", "兌換碼或手機末三碼不對，請再確認一次")
    tokens = _tokens(rec["p"], code, rec["at"])
    if not ent.verify(tokens[0], _items(rec["p"])[0]):
        return pay._err(410, "expired", "這份小禮已超過 30 天期限")
    return {"gift": _gift(rec["p"]), "tokens": tokens}
