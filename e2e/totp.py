"""Independent side of totp.cjs: ZXing reads the QR; codes come from Python's own base32 and HMAC."""
import base64, hashlib, hmac, struct, sys, time
from urllib.parse import urlsplit, parse_qs, unquote

cmd, arg = sys.argv[1], sys.argv[2]
if cmd == "decode":
    import zxingcpp
    from PIL import Image
    print(zxingcpp.read_barcodes(Image.open(arg))[0].text)
elif cmd == "secret":
    u = urlsplit(arg)
    q = parse_qs(u.query)
    assert u.scheme == "otpauth" and u.netloc == "totp", arg
    assert unquote(u.path).startswith("/ADE:") and q["issuer"] == ["ADE"], arg
    print(q["secret"][0])
else:
    key = base64.b32decode(arg)  # strict: fails on a key that is not whole bytes
    assert len(key) >= 16
    h = hmac.new(key, struct.pack(">Q", int(time.time()) // 30), hashlib.sha1).digest()
    o = h[-1] & 15
    print("%06d" % ((struct.unpack(">I", h[o:o + 4])[0] & 0x7FFFFFFF) % 10**6))
