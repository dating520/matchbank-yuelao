"""付費：PAYUNi 下單／回傳／查單，與三個付費商品的 API。

流程：前端 POST /api/pay/create → 拿到表單自動送到 PAYUNi 付款頁 → 付完 PAYUNi 把客人帶回
/api/pay/return（同時背景通知 /api/pay/notify）→ 驗簽成功就發「購買憑證」存在瀏覽器 →
之後呼叫 /api/premium/* 時用 X-Entitlement 標頭帶上憑證。
發票：照公司原本方式人工開立，不用 PAYUNi 電子發票。
"""

from __future__ import annotations

import html
import json
import logging
import os
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse
from pydantic import BaseModel

from fortune.api import limits
from fortune.birth import BirthInput
from fortune.payment import entitlement as ent
from fortune.payment import payuni

log = logging.getLogger("fortune.pay")
router = APIRouter()

LOVE_YEAR = 2027
LOVE_YEAR_FOCUS = f"{LOVE_YEAR} 年整年的感情流年：哪幾個月桃花比較旺、適合主動認識人或進一步交往的時機、要留意的地方"
DEEP_FOCUS = "感情與婚姻：我在感情裡的個性、適合什麼樣的對象、怎麼經營關係"


def _err(status: int, code: str, msg: str, **extra) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": code, "message": msg, **extra})


def _base(request: Request) -> str:
    b = os.environ.get("PUBLIC_BASE_URL", "").strip().rstrip("/")
    return b or str(request.base_url).rstrip("/")


def _tokens(request: Request) -> list[str]:
    raw = request.headers.get("x-entitlement", "")
    return [t.strip() for t in raw.split(",") if t.strip()][:10]


def entitled(request: Request, product: str) -> dict | None:
    return ent.any_valid(_tokens(request), product)


# ---------- 商品與下單 ----------

@router.get("/api/pay/products")
def products():
    return {"ready": payuni.ready(), "sandbox": payuni.config()["sandbox"],
            "promo": ent.promo_active(), "promo_end": ent.PROMO_END, "products": ent.catalog()}


class CreateReq(BaseModel):
    product: str
    agree: bool = False


@router.post("/api/pay/create")
def create(req: CreateReq, request: Request):
    if req.product not in ent.PRODUCTS:
        return _err(400, "bad_product", "沒有這個商品")
    if not req.agree:
        return _err(400, "need_agree", "請先勾選同意購買說明")
    if not payuni.ready():
        return _err(503, "pay_not_ready", "線上付款還在設定中，請稍後再試")
    p = ent.PRODUCTS[req.product]
    trade_no = ent.new_trade_no(req.product)
    base = _base(request)
    try:
        form = payuni.build_upp(trade_no=trade_no, amount=ent.price(req.product), prod_desc=f"相親銀行月老合盤－{p['name']}",
                                return_url=f"{base}/api/pay/return", notify_url=f"{base}/api/pay/notify")
    except payuni.PayuniError as e:
        return _err(503, "pay_not_ready", str(e))
    log.info("pay create %s %s", trade_no, req.product)
    return {"trade_no": trade_no, **form}


def _paid_ok(res: dict) -> tuple[str | None, str]:
    """付款結果合法嗎？回 (商品, 訂單編號)；不合法回 (None, 原因)。"""
    trade_no = res.get("MerTradeNo", "")
    product = ent.product_of(trade_no)
    if not product:
        return None, "訂單編號不屬於本站"
    if res.get("MerID") and res.get("MerID") != payuni.config()["mer_id"]:
        return None, "商店代號不符"
    if not payuni.is_paid(res):
        return None, res.get("Message") or "付款未完成"
    try:
        amt = int(float(res.get("TradeAmt", "0")))
    except ValueError:
        amt = 0
    if amt not in ent.valid_amounts(product):
        return None, "金額不符"
    return product, trade_no


def _paid_at(res: dict) -> int | None:
    for k in ("PayTime", "TradeTime"):
        v = res.get(k)
        if v:
            try:
                return int(datetime.strptime(v, "%Y-%m-%d %H:%M:%S").timestamp())
            except ValueError:
                pass
    return None


async def _form(request: Request) -> dict:
    try:
        f = await request.form()
        return {k: str(v) for k, v in f.items()}
    except Exception:  # noqa: BLE001
        try:
            return dict(await request.json())
        except Exception:  # noqa: BLE001
            return {}


_RETURN_PAGE = """<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>付款結果｜相親銀行月老合盤</title>
<style>body{{font-family:system-ui,"Noto Sans TC",sans-serif;background:#fbf6f1;color:#3b2a24;display:grid;place-items:center;min-height:100vh;margin:0}}
.c{{background:#fff;border-radius:16px;padding:28px 24px;max-width:420px;box-shadow:0 6px 24px #0001;text-align:center}}
h1{{font-size:1.3rem;margin:0 0 .6em}}code{{background:#f3ebe4;padding:2px 6px;border-radius:6px}}a{{color:#b03a48}}</style></head>
<body><div class="c"><h1>{title}</h1><p>{body}</p><p><a href="/#premium">回到月老合盤</a></p></div>
<script>{script}</script></body></html>"""


@router.post("/api/pay/return")
async def pay_return(request: Request):
    payload = await _form(request)
    try:
        res = payuni.parse_result(payload)
    except payuni.PayuniError as e:
        log.warning("pay return verify failed: %s", e)
        return HTMLResponse(_RETURN_PAGE.format(title="付款沒有完成", body=html.escape(str(e)) + "，如果已扣款請聯絡我們。", script=""))
    product, info = _paid_ok(res)
    if not product:
        return HTMLResponse(_RETURN_PAGE.format(title="付款沒有完成", body=html.escape(info) + "。若已扣款，請把訂單編號 <code>"
                                                + html.escape(res.get("MerTradeNo", "")) + "</code> 傳給我們。", script=""))
    tokens = [ent.issue(g, info, _paid_at(res)) for g in ent.grants(product)]
    name = ent.PRODUCTS[product]["name"]
    script = ("try{var k='matchbank.ent',a=JSON.parse(localStorage.getItem(k)||'[]');a.push.apply(a," + json.dumps(tokens)
              + ");localStorage.setItem(k,JSON.stringify(a.slice(-10)));localStorage.setItem('matchbank.lastTrade'," + json.dumps(info)
              + ");}catch(e){}setTimeout(function(){location.href='/?paid=" + product + "&t='+Date.now()+'#premium'},1500);")
    return HTMLResponse(_RETURN_PAGE.format(title="付款成功，謝謝你！", body=f"已開通「{html.escape(name)}」。<br>訂單編號 <code>{html.escape(info)}</code>（換手機時可用它恢復）。<br>正在帶你回去…", script=script))


@router.get("/api/pay/test_pass")
def test_pass(code: str = "", p: str = "portrait"):
    """站主測試用：網址帶對 PORTRAIT_TEST_CODE 就免費開通（預設畫像卡），不經 PAYUNi。
    沒設 PORTRAIT_TEST_CODE 就完全關閉；測完把環境變數刪掉即可。"""
    import hmac as _h
    import secrets as _s
    want = os.environ.get("PORTRAIT_TEST_CODE", "").strip()
    if not want or len(want) < 12 or not _h.compare_digest(code, want) or p not in ent.PRODUCTS:
        return HTMLResponse(_RETURN_PAGE.format(title="連結無效", body="這個測試連結已經失效。", script=""), status_code=403)
    trade = "TEST" + _s.token_hex(4).upper()
    tokens = [ent.issue(g, trade) for g in ent.grants(p)]
    script = ("try{var k='matchbank.ent',a=JSON.parse(localStorage.getItem(k)||'[]');a.push.apply(a," + json.dumps(tokens)
              + ");localStorage.setItem(k,JSON.stringify(a.slice(-10)));}catch(e){}setTimeout(function(){location.href='/?t='+Date.now()+'#portrait'},1200);")
    log.info("test pass issued %s for %s", trade, p)
    return HTMLResponse(_RETURN_PAGE.format(title="測試用：已免費開通", body=f"已開通「{html.escape(ent.PRODUCTS[p]['name'])}」（測試，不收費）。正在帶你過去…", script=script))


@router.post("/api/pay/notify")
async def pay_notify(request: Request):
    payload = await _form(request)
    try:
        res = payuni.parse_result(payload)
        product, info = _paid_ok(res)
        log.info("pay notify %s ok=%s %s", res.get("MerTradeNo"), bool(product), "" if product else info)
    except payuni.PayuniError as e:
        log.warning("pay notify verify failed: %s", e)
    return PlainTextResponse("SUCCESS")


class RestoreReq(BaseModel):
    trade_no: str


@router.post("/api/pay/restore")
def restore(req: RestoreReq):
    tn = req.trade_no.strip().upper()
    if not ent.product_of(tn) or len(tn) > 20 or not tn.isalnum():
        return _err(400, "bad_trade_no", "訂單編號格式不對（YL 開頭）")
    try:
        res = payuni.trade_query(tn)
    except Exception as e:  # noqa: BLE001
        log.warning("restore query failed %s: %s", tn, e)
        return _err(502, "query_failed", "查詢付款紀錄失敗，請稍後再試")
    product, info = _paid_ok(res)
    if not product:
        return _err(404, "not_paid", f"查不到這筆的付款成功紀錄（{info}）")
    tokens = [ent.issue(g, info, _paid_at(res)) for g in ent.grants(product)]
    if not ent.verify(tokens[0], ent.grants(product)[0]):
        return _err(410, "expired", "這筆購買已超過 30 天期限")
    return {"product": product, "token": tokens[0], "tokens": tokens}


# ---------- 付費商品 ----------

def _charge(reading, kind: str) -> None:
    u = reading.usage or {}
    limits.add_cost(reading.cost_usd, kind=kind, backend=reading.backend, model=reading.model, byok=reading.byok,
                    input_tokens=u.get("input_tokens", 0), output_tokens=u.get("output_tokens", 0))


def _guard(request: Request, product: str) -> JSONResponse | None:
    if not entitled(request, product):
        return _err(402, "payment_required", f"這是付費功能（{ent.PRODUCTS[product]['name']}），請先購買或用訂單編號恢復")
    try:
        limits.check_budget()
    except limits.LimitExceeded as e:
        return _err(429, "rate_limited", e.reason)
    return None


def _premium_thinking():
    """付費報告用的思考深度：PREMIUM_THINKING（預設 default＝模型自己的思考）。在工作執行緒裡設定。"""
    from fortune.reading.providers import THINKING_OVERRIDE
    return THINKING_OVERRIDE.set((os.environ.get("PREMIUM_THINKING") or "default").strip().lower())


def _synastry_deep(a: BirthInput, b: BirthInput):
    from fortune.bazi.synastry import synastry as do_synastry
    _premium_thinking()
    return do_synastry(a, b)


def _one(system: str, birth: BirthInput, focus: str, today: date | None, kind: str) -> dict:
    from fortune.reading.report import make_reading
    from fortune.ziwei.engine import NeedsBirthTime
    _premium_thinking()
    try:
        reading, _ = make_reading(system, birth, focus=focus, today=today)
    except NeedsBirthTime:
        return {"system": system, "skipped": "紫微斗數需要出生時辰，這份只看八字"}
    _charge(reading, kind)
    return reading.model_dump(mode="json")


class LoveYearReq(BaseModel):
    birth: BirthInput


@router.post("/api/premium/love_year")
def love_year(req: LoveYearReq, request: Request):
    if (r := _guard(request, "love_year")):
        return r
    today = date(LOVE_YEAR, 7, 1)
    with ThreadPoolExecutor(2) as ex:
        fb = ex.submit(_one, "bazi", req.birth, LOVE_YEAR_FOCUS, today, "premium_love_year")
        fz = ex.submit(_one, "ziwei", req.birth, LOVE_YEAR_FOCUS, today, "premium_love_year")
        return {"product": "love_year", "year": LOVE_YEAR, "bazi": fb.result(), "ziwei": fz.result()}


class DeepReq(BaseModel):
    a: BirthInput
    b: BirthInput


@router.post("/api/premium/deep_synastry")
def deep_synastry(req: DeepReq, request: Request):
    if (r := _guard(request, "deep_synastry")):
        return r
    with ThreadPoolExecutor(3) as ex:
        fs = ex.submit(_synastry_deep, req.a, req.b)
        fa = ex.submit(_one, "bazi", req.a, DEEP_FOCUS, None, "premium_deep")
        fb = ex.submit(_one, "bazi", req.b, DEEP_FOCUS, None, "premium_deep")
        syn = fs.result()
        return {"product": "deep_synastry", "synastry": syn.model_dump(mode="json"), "a": fa.result(), "b": fb.result()}


class PortraitReq(BaseModel):
    birth: BirthInput
    want: str | None = None      # female / male；沒給就看命主性別的相反


PORTRAIT_MAX_DRAWS = int(os.environ.get("PORTRAIT_MAX_DRAWS") or 2)   # 一次購買：第一次畫＋重畫 1 次（測試時可暫時調高）
_PORTRAIT_LAST: dict[str, dict] = {}   # 最後一次結果（記憶體），用完次數後再按就把這張還給客人


def _portrait_uses_path():
    from fortune.config import get_settings
    return get_settings().data_dir / "portrait_uses.json"


_REDIS = None


def _redis():
    """有設 REDIS_URL（Render Key Value）就用它記次數：網站休眠、重新部署都不會清掉。"""
    global _REDIS
    url = os.environ.get("REDIS_URL", "").strip()
    if not url:
        return None
    if _REDIS is None:
        try:
            import redis
            _REDIS = redis.Redis.from_url(url, socket_timeout=3, decode_responses=True)
        except Exception as e:  # noqa: BLE001
            logging.getLogger(__name__).warning("Redis 連不上，改用本機檔案：%s", e)
            return None
    return _REDIS


def _portrait_used(trade: str) -> int:
    r = _redis()
    if r is not None:
        try:
            return int(r.get(f"portrait:{trade}") or 0)
        except Exception as e:  # noqa: BLE001
            logging.getLogger(__name__).warning("Redis 讀取失敗：%s", e)
    return _portrait_uses().get(trade, 0)


def _portrait_uses() -> dict[str, int]:
    try:
        return json.loads(_portrait_uses_path().read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return {}


def _portrait_use(trade: str) -> int:
    r = _redis()
    if r is not None:
        try:
            n = int(r.incr(f"portrait:{trade}"))
            r.expire(f"portrait:{trade}", 120 * 86400)   # 憑證 30 天，留久一點
            return n
        except Exception as e:  # noqa: BLE001
            logging.getLogger(__name__).warning("Redis 寫入失敗，改用本機檔案：%s", e)
    d = _portrait_uses()
    d[trade] = d.get(trade, 0) + 1
    try:
        p = _portrait_uses_path()
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(d), encoding="utf-8")
    except Exception as e:  # noqa: BLE001
        logging.getLogger(__name__).warning("portrait uses 寫檔失敗：%s", e)
    return d[trade]


@router.post("/api/premium/portrait")
def portrait(req: PortraitReq, request: Request):
    """命定另一半畫像卡：主 LLM 寫描述（付費保留思考），Google 畫插畫；畫不出來照樣給文字。
    一次購買可畫 2 次（第一次＋重畫 1 次）；畫圖失敗的那次不算。"""
    if (r := _guard(request, "portrait")):
        return r
    trade = str((entitled(request, "portrait") or {}).get("t") or "")
    used = _portrait_used(trade)
    if used >= PORTRAIT_MAX_DRAWS:
        if trade in _PORTRAIT_LAST:
            return {**_PORTRAIT_LAST[trade], "draws_left": 0, "limit_reached": True}
        return _err(429, "redraw_limit", f"這張畫像卡已經畫過 {PORTRAIT_MAX_DRAWS} 次，不能再重畫了。之前畫好的圖請用「儲存／分享畫像卡」存下來。")
    from fortune import portrait as pt
    want = req.want if req.want in ("female", "male") else ("male" if req.birth.gender == "female" else "female")
    tok = _premium_thinking()
    try:
        data, res = pt.describe(req.birth, want)
    finally:
        from fortune.reading.providers import THINKING_OVERRIDE
        THINKING_OVERRIDE.reset(tok)
    limits.add_cost(res.cost_usd, kind="premium_portrait", backend=res.backend, model=res.model, byok=res.byok,
                    input_tokens=res.input_tokens, output_tokens=res.output_tokens)
    image = pt.draw(str(data.get("image_prompt") or ""), want)
    if image:
        limits.add_cost(pt.IMAGE_COST_USD, kind="premium_portrait_image", backend="google",
                        model=os.environ.get("GOOGLE_IMAGE_MODEL") or pt.IMAGE_MODEL_DEFAULT)
    data.pop("image_prompt", None)
    out = {"product": "portrait", **data, "image": image, "image_ready": pt.image_ready()}
    try:   # 整張分享卡在伺服器畫好（手機瀏覽器自己拼圖常失敗）
        import base64 as _b64
        from fortune.portrait_card import compose
        host = (os.environ.get("PUBLIC_BASE_URL") or str(request.base_url)).split("//")[-1].strip("/")
        name = (req.birth.name or "").strip() or "你"
        jpg = compose(out, image["data"] if image else None, name, host)
        out["card"] = {"mime": "image/jpeg", "data": _b64.b64encode(jpg).decode()}
        cid = _store_card(jpg)
        out["card_pdf_url"] = f"/api/portrait/card/{cid}.pdf"
        out["card_jpg_url"] = f"/api/portrait/card/{cid}.jpg"
    except Exception as e:  # noqa: BLE001
        log.warning("portrait card compose failed: %s", e)
    if image or not pt.image_ready():      # 畫圖失敗（Google 出錯）不扣次數，讓客人再按一次
        used = _portrait_use(trade)
        _PORTRAIT_LAST[trade] = out
    out["draws_left"] = max(0, PORTRAIT_MAX_DRAWS - used)
    return out


# ---------- 畫像卡檔案（給 PDF／圖片下載連結用；手機直接開網址就能存，不靠網頁程式） ----------
_CARD_MEM: dict[str, bytes] = {}
CARD_TTL = 7 * 86400


def _store_card(jpg: bytes) -> str:
    import base64 as _b64
    import secrets as _s
    cid = _s.token_urlsafe(12)
    r = _redis()
    if r is not None:
        try:
            r.set(f"pcard:{cid}", _b64.b64encode(jpg).decode(), ex=CARD_TTL)
            return cid
        except Exception as e:  # noqa: BLE001
            log.warning("card store redis failed: %s", e)
    if len(_CARD_MEM) > 50:
        _CARD_MEM.pop(next(iter(_CARD_MEM)))
    _CARD_MEM[cid] = jpg
    return cid


def _load_card(cid: str) -> bytes | None:
    import base64 as _b64
    r = _redis()
    if r is not None:
        try:
            v = r.get(f"pcard:{cid}")
            if v:
                return _b64.b64decode(v)
        except Exception as e:  # noqa: BLE001
            log.warning("card load redis failed: %s", e)
    return _CARD_MEM.get(cid)


@router.get("/api/portrait/card/{name}")
def portrait_card_file(name: str):
    from fastapi.responses import Response
    cid, _, ext = name.rpartition(".")
    jpg = _load_card(cid) if ext in ("pdf", "jpg") and cid else None
    if not jpg:
        return HTMLResponse(_RETURN_PAGE.format(title="畫像卡已過期", body="這張畫像卡的下載連結已經過期（保留 7 天），請回網站重新產生。", script=""), status_code=404)
    if ext == "jpg":
        return Response(jpg, media_type="image/jpeg", headers={"Content-Disposition": 'inline; filename="yuelao-portrait.jpg"'})
    import io
    from PIL import Image
    buf = io.BytesIO()
    Image.open(io.BytesIO(jpg)).convert("RGB").save(buf, "PDF", resolution=150)
    return Response(buf.getvalue(), media_type="application/pdf", headers={"Content-Disposition": 'inline; filename="yuelao-portrait.pdf"'})
