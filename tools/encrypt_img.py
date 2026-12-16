#!/usr/bin/env python3
"""Kronosの写真（背表紙など）を1枚ずつ暗号化して data/krimg/ASIN.bin に置く（公開の置き場所に中身が見えないように）。

使い方: python3 tools/encrypt_img.py 合言葉のファイル 塩(base64) 写真のフォルダ 出力先のフォルダ
  写真のフォルダの中は ASIN.jpg。出力は ASIN.bin ＝ iv(12バイト) ＋ AES-GCMの暗号文。
  塩は kronos.json の "ks"。ページ側は同じ合言葉と塩で PBKDF2(SHA-256, 200000回) の鍵を1回だけ作り、全部の写真に使う。
  すでにある .bin は作り直さない（中身が毎週変わって、公開の置き場所の履歴が増えないように）。
"""
import base64, os, sys
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
from cryptography.hazmat.primitives import hashes

key_file, salt_b64, src, dst = sys.argv[1:5]
secret = open(key_file, encoding="utf-8").read().strip().encode()
k = AESGCM(PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=base64.b64decode(salt_b64), iterations=200000).derive(secret))
os.makedirs(dst, exist_ok=True)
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
