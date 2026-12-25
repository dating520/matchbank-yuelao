import time

import fakeredis
import pytest
from fastapi.testclient import TestClient

from fortune.api import lot, pay
from fortune.payment import entitlement as ent

BIRTH = {"name": "小美", "birth_date": "1990-06-15", "birth_time": "14:30", "gender": "female", "place": "台北", "longitude": 121.5}


@pytest.fixture
def api(monkeypatch):
    from fortune.api.main import app
    for k, v in {"LOT_ENABLED": "1", "LOT_PREVIEW": "1", "REDIS_URL": "redis://x", "ENTITLEMENT_SECRET": "t", "LOT_WEBHOOK_URL": "https://example.test"}.items():
        monkeypatch.setenv(k, v)
    monkeypatch.setattr(lot, "_post", lambda body: {"ok": False})
    monkeypatch.setattr(pay, "_REDIS", fakeredis.FakeRedis(decode_responses=True))
    return TestClient(app)


def ticket(i, n="a"):
    return lot._sign({"l": i, "n": n, "exp": int(time.time()) + 99})


ANS = {f["k"]: (f["o"][:1] if f["t"] == "many" else f["o"][0] if "o" in f else
                {"text": "測試", "long": "聊得來", "email": "a@b.tw", "year": "1992", "num": "60" if f["k"] == "體重" else "165", "phone": "0912345678"}[f["t"]])
       for f in lot.FIELDS}


def body(t, phone="0912345678", agree=True, **k):
    return {"ticket": t, "agree": agree, "answers": {**ANS, "手機": phone, **k}}


def test_each_lot_opens_its_real_report(api):
    for i, (_, _, product) in enumerate(lot.LOTS):
        r = api.post("/api/lot/claim", json=body(ticket(i, f"n{i}"), f"091234567{i}")).json()
        assert r["gift"]["product"] == product and [ent.verify(t, g) is not None for t, g in zip(r["tokens"], ent.grants(product))] == [True] * len(r["tokens"])
        if product == "love_year":
            assert api.post("/api/premium/love_year", json={"birth": BIRTH}).status_code == 402
            ok = api.post("/api/premium/love_year", json={"birth": BIRTH}, headers={"X-Entitlement": ",".join(r["tokens"])})
            assert ok.status_code == 200 and ok.json()["bazi"]["sections"]


def test_one_gift_per_phone_and_ticket(api):
    assert api.post("/api/lot/claim", json=body(ticket(3))).status_code == 200
    assert api.post("/api/lot/claim", json=body(ticket(3), "0987654321")).json()["error"] == "ticket_used"
    r = api.post("/api/lot/claim", json=body(ticket(0, "b"), "0912-345-678"))
    assert r.json()["error"] == "phone_used" and "LOT" not in r.text


def test_top_prize_stops_at_limit(api, monkeypatch):
    monkeypatch.setenv("LOT_TOP_LIMIT", "2")
    got = [api.post("/api/lot/claim", json=body(ticket(0, f"t{i}"), f"092000000{i}")).json() for i in range(3)]
    assert [g["gift"]["product"] for g in got] == ["bundle", "bundle", "deep_synastry"] and got[2]["swapped"]


def test_forged_ticket_and_bad_input(api):
    t = ticket(3)
    assert api.post("/api/lot/claim", json=body("x" + t)).json()["error"] == "bad_ticket"
    assert api.post("/api/lot/claim", json=body("籤.籤")).json()["error"] == "bad_ticket"
    for k in ({"phone": "123"}, {"出生年次": "2020"}, {"agree": False}, {"現居地點": "=1+1"}, {"姓名": " "}, {"信箱": "x"}, {"身高": "17"},
              {"生活習慣": []}, {"單身原因": lot.FIELDS[16]["o"][:4]}, {"感情狀況": lot.NOT_SINGLE}, {"擇偶條件": "x" * 501}):
        assert api.post("/api/lot/claim", json=body(t, **k)).status_code == 400
    assert api.post("/api/lot/claim", json=body(t)).status_code == 200


def test_redeem(api):
    r = api.post("/api/lot/claim", json=body(ticket(1))).json()
    assert api.post("/api/lot/redeem", json={"code": r["code"], "last3": "000"}).status_code == 404
    ok = api.post("/api/lot/redeem", json={"code": r["code"].lower(), "last3": "678"}).json()
    assert ok["tokens"] == r["tokens"]
    for _ in range(9):
        last = api.post("/api/lot/redeem", json={"code": r["code"], "last3": "001"})
    assert last.status_code == 429


def test_closed_by_default_and_without_store(api, monkeypatch):
    monkeypatch.setenv("LOT_PREVIEW", "0")
    monkeypatch.setattr(lot.time, "time", lambda: lot.START - 1)
    assert api.post("/api/lot/draw").status_code == 403
    monkeypatch.setattr(lot.time, "time", lambda: lot.START + 1)
    assert api.post("/api/lot/draw").status_code == 200
    monkeypatch.setattr(lot.time, "time", lambda: lot.END)
    assert api.post("/api/lot/draw").status_code == 403
    monkeypatch.setattr(lot.time, "time", lambda: lot.START + 1)
    monkeypatch.setenv("LOT_ENABLED", "0")
    assert api.post("/api/lot/draw").status_code == 403
    monkeypatch.setenv("LOT_ENABLED", "1")
    monkeypatch.setenv("LOT_WEBHOOK_URL", "")
    assert api.post("/api/lot/draw").status_code == 403
    monkeypatch.setenv("LOT_WEBHOOK_URL", "https://example.test")
    monkeypatch.setenv("REDIS_URL", "")
    assert api.post("/api/lot/draw").status_code == 403


def test_redeem_from_sheet_when_store_is_wiped(api, monkeypatch):
    r = api.post("/api/lot/claim", json=body(ticket(2))).json()
    lead = __import__("json").loads(pay._REDIS.lrange("lot:leads", 0, 0)[0])
    pay._REDIS.flushall()
    monkeypatch.setattr(lot, "_post", lambda b: {"ok": True, "gift": lead["小禮"], "time": lead["領取時間"]} if b["last3"] == "678" else {"ok": False})
    assert api.post("/api/lot/redeem", json={"code": r["code"], "last3": "000"}).status_code == 404
    ok = api.post("/api/lot/redeem", json={"code": r["code"], "last3": "678"}).json()
    assert ok["gift"]["product"] == "love_year" and ent.verify(ok["tokens"][0], "love_year")


def test_leads_kept_until_delivered(api, monkeypatch):
    sent, up = [], {"ok": False}
    monkeypatch.setattr(lot, "_post", lambda body: sent.append(body) or dict(up))
    api.post("/api/lot/claim", json=body(ticket(3)))
    assert pay._REDIS.llen("lot:leads") == 1
    up["ok"] = True
    assert lot.flush_leads() == 1 and pay._REDIS.llen("lot:leads") == 0 and sent[-1]["row"]["手機"] == "0912345678" and set(ANS) <= set(sent[-1]["row"])


def test_portrait_switch(api, monkeypatch):
    monkeypatch.setenv("LOT_PORTRAIT", "0")
    r = api.post("/api/lot/claim", json=body(ticket(0))).json()
    assert len(r["tokens"]) == 3 and "畫像" not in str(r["gift"])


def test_draw_ratio(api):
    n = [api.post("/api/lot/draw").json()["lot"] for _ in range(2000)]
    assert 50 < n.count(0) < 160 and 880 < n.count(3) < 1120


def test_page_and_sheet_use_the_same_questions():
    import json
    import re
    from pathlib import Path
    root = Path(lot.__file__).parents[2]
    page = (root / "web/lot.html").read_text(encoding="utf-8")
    assert json.loads(re.search(r'id="fields">(.*?)</script>', page, re.S).group(1)) == lot.FORM
    head = json.loads(re.search(r"const HEAD = (\[.*?\]);", (root / "deploy/lot_leads.gs").read_text(encoding="utf-8")).group(1))
    assert head == ["領取時間", *[f["k"] for f in lot.FIELDS], "抽到的籤", "小禮", "兌換碼"]
