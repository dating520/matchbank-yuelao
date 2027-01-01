"""付費商品與「已購買憑證」。

不另外架資料庫：付款成功後，伺服器簽一張憑證（HMAC-SHA256）交給瀏覽器保存；
之後每次要用付費功能都帶這張憑證，伺服器驗簽章與期限。客人改不了內容，也偽造不出來。
換手機時用訂單編號向 PAYUNi 查單（payuni.trade_query），確認付過款就重簽一張。
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import time

# 價格：限時下殺到 2027/2/28 23:59（台灣時間）：每項 99、四合一 299；2027/3/1 00:00 起自動恢復原價（list）。
# （原訂 2026/12/31 截止，2027-01-01 使用者指定延長到 2/28）
PROMO_END = 1803830400   # 2027-03-01 00:00 +08:00
PRODUCTS: dict[str, dict] = {
    "deep_synastry": {"name": "深度合盤報告", "list": 399, "promo": 99, "days": 30,
                      "desc": "兩人各一份月老感情解讀＋合盤解讀，整理成一頁可列印、存 PDF 的報告（30 天內可重看）"},
    "love_year": {"name": "2027 感情流年報告", "list": 299, "promo": 99, "days": 30,
                  "desc": "八字＋紫微兩套盤，專看 2027 年的感情走勢，可列印、存 PDF（30 天內可重看）"},
    "unlimited_chat": {"name": "30 天無限追問月老", "list": 299, "promo": 99, "days": 30,
                       "desc": "30 天內追問月老不限次數，不受每日 10 次限制"},
    "portrait": {"name": "命定另一半畫像卡", "list": 199, "promo": 99, "days": 30,
                 "desc": "月老從你的八字配偶星、紫微夫妻宮，推出最適合你的另一半是什麼樣的人，畫成一張插畫畫像卡，可存到手機分享（可重畫一次）"},
    "bundle": {"name": "四合一超值組", "list": 699, "promo": 299, "days": 30,
               "includes": ["deep_synastry", "love_year", "unlimited_chat", "portrait"],
               "desc": "深度合盤報告＋2027 感情流年報告＋30 天無限追問月老＋命定另一半畫像卡，一次開通四樣（30 天內可用）"},
}
CODE = {"deep_synastry": "DS", "love_year": "LY", "unlimited_chat": "UC", "portrait": "PT", "bundle": "BD"}
FROM_CODE = {v: k for k, v in CODE.items()}


def promo_active(now: float | None = None) -> bool:
    return (now if now is not None else time.time()) < PROMO_END


def price(product: str, now: float | None = None) -> int:
    """現在要收的金額（優惠期間用 promo，之後用 list）。"""
    p = PRODUCTS[product]
    return p["promo"] if promo_active(now) else p["list"]


# 改價前的上線優惠價：改價當下還在付款頁的訂單，付完回來也要能開通
PREV_PROMO = {"deep_synastry": 199, "love_year": 199, "unlimited_chat": 199, "bundle": 499}


def valid_amounts(product: str) -> set[int]:
    """付款回來時接受的金額：優惠價或原價（跨過 12/31 午夜才付完的訂單也算數），以及改價前的優惠價。"""
    p = PRODUCTS[product]
    return {p["promo"], p["list"]} | ({PREV_PROMO[product]} if product in PREV_PROMO else set())


def grants(product: str) -> list[str]:
    """買這個商品要開通哪些項目（四合一＝四樣）。"""
    return list(PRODUCTS[product].get("includes") or [product])


def catalog(now: float | None = None) -> list[dict]:
    """給前端顯示：目前價格、劃掉的原價（優惠中或組合價才有）。"""
    on = promo_active(now)
    out = []
    for k, v in PRODUCTS.items():
        amt = price(k, now)
        if v.get("includes"):
            compare = sum(PRODUCTS[i]["list"] for i in v["includes"])
        else:
            compare = v["list"] if on else None
        out.append({"id": k, "name": v["name"], "desc": v["desc"], "days": v["days"], "amount": amt,
                    "compare_at": compare if compare and compare > amt else None,
                    "includes": v.get("includes")})
    return out


def _secret() -> bytes:
    s = os.environ.get("ENTITLEMENT_SECRET", "").strip()
    if not s:   # 沒另外設就由 PAYUNi 金鑰衍生，至少不會是公開值
        s = "ent:" + os.environ.get("PAYUNI_HASH_KEY", "") + os.environ.get("PAYUNI_HASH_IV", "")
    return hashlib.sha256(s.encode()).digest()


def new_trade_no(product: str) -> str:
    """商店訂單編號：YL＋商品代碼＋時間＋亂數（PAYUNi 限英數、20 字內）。"""
    return f"YL{CODE[product]}{time.strftime('%y%m%d%H%M%S')}{secrets.token_hex(2).upper()}"[:20]


def product_of(trade_no: str) -> str | None:
    return FROM_CODE.get(trade_no[2:4]) if trade_no.startswith("YL") else None


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def issue(product: str, trade_no: str, paid_at: int | None = None) -> str:
    start = int(paid_at or time.time())
    body = {"p": product, "t": trade_no, "exp": start + PRODUCTS[product]["days"] * 86400}
    raw = json.dumps(body, separators=(",", ":")).encode()
    sig = hmac.new(_secret(), raw, hashlib.sha256).digest()
    return _b64(raw) + "." + _b64(sig)


def verify(token: str | None, product: str) -> dict | None:
    """憑證有效且是這個商品、沒過期就回內容，否則 None。"""
    if not token or "." not in token:
        return None
    try:
        raw_s, sig_s = token.split(".", 1)
        raw = _unb64(raw_s)
        if not hmac.compare_digest(hmac.new(_secret(), raw, hashlib.sha256).digest(), _unb64(sig_s)):
            return None
        body = json.loads(raw)
    except Exception:  # noqa: BLE001
        return None
    if body.get("p") != product or int(body.get("exp", 0)) < time.time():
        return None
    return body


def any_valid(tokens: list[str] | None, product: str) -> dict | None:
    for t in tokens or []:
        if (b := verify(t, product)):
            return b
    return None
