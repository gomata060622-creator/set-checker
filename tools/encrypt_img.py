#!/usr/bin/env python3
"""Kronosの写真（背表紙など）を1枚ずつ暗号化して data/krimg/ASIN.bin に置く（公開の置き場所に中身が見えないように）。

使い方: python3 tools/encrypt_img.py 合言葉のファイル 塩(base64) 写真のフォルダ 出力先のフォルダ
  写真のフォルダの中は ASIN.jpg。出力は ASIN.bin ＝ iv(12バイト) ＋ AES-GCMの暗号文。
  塩は kronos.json の "ks"。ページ側は同じ合言葉と塩で PBKDF2(SHA-256, 200000回) の鍵を1回だけ作り、全部の写真に使う。
  すでにある .bin は作り直さない（中身が毎週変わって、公開の置き場所の履歴が増えないように）。
  写真を差し替えたいときは、その .bin を消してから作り直す（スマホは持っている写真を取り直さないので、差し替えはめったにしない）。
"""
import base64, os, sys
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
from cryptography.hazmat.primitives import hashes

key_file, salt_b64, src, dst = sys.argv[1:5]
secret = open(key_file, encoding="utf-8").read().strip().encode()
k = AESGCM(PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=base64.b64decode(salt_b64), iterations=200000).derive(secret))
os.makedirs(dst, exist_ok=True)
# 前からある .bin が、今の塩（ks）の鍵で戻せるか1つ確かめる（ks が変わっていたら止める）
old = sorted(f for f in os.listdir(dst) if f.endswith(".bin"))
if old:
    raw = open(os.path.join(dst, old[0]), "rb").read()
    try:
        k.decrypt(raw[:12], raw[12:], None)
    except Exception:
        raise SystemExit("前からある写真が今の塩では戻せません。kronos.json の ks が変わっていないか確かめてください")
made = skip = 0
for n in sorted(os.listdir(src)):
    if not n.lower().endswith(".jpg"):
        continue
    a = n[:-4].upper()
    out = os.path.join(dst, a + ".bin")
    if os.path.exists(out):
        skip += 1
        continue
    iv = os.urandom(12)
    open(out, "wb").write(iv + k.encrypt(iv, open(os.path.join(src, n), "rb").read(), None))
    made += 1
print("作った", made, "・前からある", skip)
