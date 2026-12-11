"""PAYUNi（統一金流）整合式支付頁 UPP。

加解密照官方 PHP SDK（github.com/payuni/PHP_SDK）逐行對應：
- EncryptInfo = hex( base64(AES-256-GCM 密文) + ":::" + base64(tag) )，明文是 http_build_query 字串
- HashInfo    = SHA256(HashKey + EncryptInfo + HashIV) 轉大寫
金鑰只從環境變數讀（PAYUNI_MER_ID、PAYUNI_HASH_KEY、PAYUNI_HASH_IV），不寫進程式、不進日誌。
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import os
import time
from urllib.parse import parse_qsl, urlencode

import httpx
from cryptography.hazmat.primitives.ciphers.aead import AESGCM


class PayuniError(Exception):
    pass


def config() -> dict[str, str]:
    return {
        "mer_id": os.environ.get("PAYUNI_MER_ID", "").strip(),
        "key": os.environ.get("PAYUNI_HASH_KEY", "").strip(),
        "iv": os.environ.get("PAYUNI_HASH_IV", "").strip(),
        "sandbox": os.environ.get("PAYUNI_SANDBOX", "1").strip() not in ("0", "false", "False", ""),
    }


def ready() -> bool:
    c = config()
    return bool(c["mer_id"] and c["key"] and c["iv"])


def api_base(sandbox: bool) -> str:
    return ("https://sandbox-" if sandbox else "https://") + "api.payuni.com.tw/api/"


def encrypt(data: dict, key: str, iv: str) -> str:
    plain = urlencode(data).encode()                       # PHP http_build_query：空白成 +
    out = AESGCM(key.encode()).encrypt(iv.encode(), plain, None)
    ct, tag = out[:-16], out[-16:]
    joined = base64.b64encode(ct) + b":::" + base64.b64encode(tag)
    return binascii.hexlify(joined).decode()


def decrypt(enc: str, key: str, iv: str) -> dict[str, str]:
    raw = binascii.unhexlify(enc.strip())
    ct_b64, tag_b64 = raw.split(b":::", 1)
    plain = AESGCM(key.encode()).decrypt(iv.encode(), base64.b64decode(ct_b64) + base64.b64decode(tag_b64), None)
    return dict(parse_qsl(plain.decode(), keep_blank_values=True))


def hash_info(enc: str, key: str, iv: str) -> str:
    return hashlib.sha256((key + enc + iv).encode()).hexdigest().upper()


def build_upp(*, trade_no: str, amount: int, prod_desc: str, return_url: str, notify_url: str,
              email: str = "", extra: dict | None = None) -> dict:
    """回傳前端要 POST 到 PAYUNi 的表單：{action, fields}。"""
    c = config()
    if not ready():
        raise PayuniError("付款尚未設定（缺少商店代號或金鑰）")
    info = {"MerID": c["mer_id"], "MerTradeNo": trade_no, "TradeAmt": int(amount), "Timestamp": int(time.time()),
            "ProdDesc": prod_desc, "ReturnURL": return_url, "NotifyURL": notify_url}
    if email:
        info["UsrMail"] = email
    if extra:
        info.update(extra)
    enc = encrypt(info, c["key"], c["iv"])
    return {"action": api_base(c["sandbox"]) + "upp",
            "fields": {"MerID": c["mer_id"], "Version": "1.0", "EncryptInfo": enc, "HashInfo": hash_info(enc, c["key"], c["iv"])}}


def parse_result(payload: dict) -> dict[str, str]:
    """驗 HashInfo 再解密 ReturnURL／NotifyURL／API 回傳。驗不過就丟 PayuniError。"""
    c = config()
    enc, h = payload.get("EncryptInfo"), payload.get("HashInfo")
    if not enc or not h:
        raise PayuniError(f"回傳缺少加密資料（Status={payload.get('Status')}）")
    if hash_info(enc, c["key"], c["iv"]) != h:
        raise PayuniError("HashInfo 驗證失敗")
    out = decrypt(enc, c["key"], c["iv"])
    out.setdefault("Status", payload.get("Status", ""))
    return out


def is_paid(result: dict[str, str]) -> bool:
    """交易成功：Status=SUCCESS，且有 TradeStatus 時要是 1（已付款）。"""
    if result.get("Status") != "SUCCESS":
        return False
    ts = result.get("TradeStatus")
    return ts in (None, "", "1")


def trade_query(trade_no: str, timeout: float = 15.0) -> dict[str, str]:
    """用商店訂單編號向 PAYUNi 查單（換手機時恢復購買用）。"""
    c = config()
    if not ready():
        raise PayuniError("付款尚未設定")
    info = {"MerID": c["mer_id"], "MerTradeNo": trade_no, "Timestamp": int(time.time())}
    enc = encrypt(info, c["key"], c["iv"])
    r = httpx.post(api_base(c["sandbox"]) + "trade_query", timeout=timeout,
                   data={"MerID": c["mer_id"], "Version": "1.0", "EncryptInfo": enc, "HashInfo": hash_info(enc, c["key"], c["iv"])})
    r.raise_for_status()
    res = parse_result(r.json())
    # 查單回傳可能是多筆（Result[0][...]），攤平成單筆
    flat = {k.split("[", 2)[-1].rstrip("]") if k.startswith("Result[0]") else k: v for k, v in res.items()}
    return flat
