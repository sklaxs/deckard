#!/usr/bin/env python3
"""Test de fumee de Deckard : genere de fausses photos JPEG avec EXIF,
demarre le serveur sur 127.0.0.1 et verifie scan / etat / image / export."""

import base64
import json
import os
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time
import urllib.request
import urllib.error

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.join(HERE, "server.py")
PORT = 8791
BASE = "http://127.0.0.1:%d" % PORT

# JPEG 1x1 minimal (blanc)
TINY_JPEG = base64.b64decode(
    "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////"
    "////////////////////////////////////////////////////////2wBDAf//////////"
    "////////////////////////////////////////////////////////////wAARCAABAAED"
    "ASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/"
    "xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMR"
    "AD8AvwA//9k=")


def exif_app1(dt_str):
    """Construit un segment APP1 'Exif' avec DateTime (0x0132) et
    DateTimeOriginal (0x9003) en little-endian."""
    s = dt_str.encode("ascii") + b"\x00"
    assert len(s) == 20
    # TIFF : header(8) + IFD0(2 + 2*12 + 4 = 30) + str1(20) + ExifIFD(2+12+4=18) + str2(20)
    ifd0_off = 8
    str1_off = ifd0_off + 30
    exif_ifd_off = str1_off + 20
    str2_off = exif_ifd_off + 18
    tiff = b"II" + struct.pack("<HI", 42, ifd0_off)
    tiff += struct.pack("<H", 2)
    tiff += struct.pack("<HHI4s", 0x0132, 2, 20, struct.pack("<I", str1_off))
    tiff += struct.pack("<HHI4s", 0x8769, 4, 1, struct.pack("<I", exif_ifd_off))
    tiff += struct.pack("<I", 0)
    tiff += s
    tiff += struct.pack("<H", 1)
    tiff += struct.pack("<HHI4s", 0x9003, 2, 20, struct.pack("<I", str2_off))
    tiff += struct.pack("<I", 0)
    tiff += s
    payload = b"Exif\x00\x00" + tiff
    return b"\xff\xe1" + struct.pack(">H", len(payload) + 2) + payload


def make_jpeg(path, dt_str=None):
    data = TINY_JPEG
    if dt_str:
        data = data[:2] + exif_app1(dt_str) + data[2:]
    with open(path, "wb") as f:
        f.write(data)


def http(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method,
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw[:1] in (b"{", b"[") else raw)
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def wait_port(timeout=15):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            with socket.create_connection(("127.0.0.1", PORT), timeout=1):
                return True
        except OSError:
            time.sleep(0.2)
    return False


def main():
    tmp = tempfile.mkdtemp(prefix="deckard_test_")
    photos = os.path.join(tmp, "photos")
    os.makedirs(photos)
    # 6 photos mai 2023 (EXIF), 5 photos mars 2023 (EXIF), 3 photos janvier (nom), 1 sans date
    for i in range(1, 7):
        make_jpeg(os.path.join(photos, "mai_%02d.jpg" % i), "2023:05:%02d 10:30:00" % (i + 10))
    for i in range(1, 6):
        make_jpeg(os.path.join(photos, "mars_%02d.jpg" % i), "2023:03:%02d 09:00:00" % (i + 5))
    for d in ("15", "20", "28"):
        make_jpeg(os.path.join(photos, "2023-01-%s familial.jpg" % d))
    make_jpeg(os.path.join(photos, "divers.jpg"))

    # test unitaire du parseur EXIF
    sys.path.insert(0, HERE)
    import server as srv
    with open(os.path.join(photos, "mai_01.jpg"), "rb") as f:
        head = f.read()
    assert srv.parse_exif_datetime(head) == "2023:05:11 10:30:00", srv.parse_exif_datetime(head)
    print("OK parseur EXIF")

    # un --root invalide doit refuser de demarrer avec un message clair (pas de traceback)
    bad_root = os.path.join(tmp, "n-existe-pas")
    bad = subprocess.run([sys.executable, SERVER, "--root", bad_root, "--port", "8793"],
                         capture_output=True, text=True, timeout=20)
    assert bad.returncode != 0 and "n'existe pas" in bad.stderr and "Traceback" not in bad.stderr, bad
    print("OK --root invalide : message clair, pas de traceback")

    proc = subprocess.Popen([sys.executable, SERVER, "--root", photos, "--port", str(PORT)],
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    try:
        assert wait_port(), "serveur non demarre"
        code, st = http("GET", "/api/state")
        assert code == 200 and st["root"] == photos, st
        assert len(st["photos"]) == 15, len(st["photos"])
        gnames = sorted(g["name"] for g in st["groups"])
        assert gnames[:3] == ["2023-01", "2023-03", "2023-05"] and len(gnames) == 4, st["groups"]
        print("OK scan initial : 15 photos, 4 groupes chrono")

        code, res = http("POST", "/api/scan", {"root": photos})
        assert code == 200 and res["photos"] == 15, res
        print("OK /api/scan")

        # image + protection de chemin
        code, raw = http("GET", "/api/image?path=mai_01.jpg")
        assert code == 200 and raw[:2] == b"\xff\xd8", code
        code, _ = http("GET", "/api/image?path=../../etc/passwd")
        assert code == 403, code
        print("OK /api/image + anti-traversal (403)")

        # construit un projet : page de 5 photos dans 2023-05, interet + couverture
        code, st = http("GET", "/api/state")
        gmai = next(g for g in st["groups"] if g["name"] == "2023-05")
        gsans = next(g for g in st["groups"] if g["name"] not in ("2023-01", "2023-03", "2023-05"))
        mais = sorted(p for p, r in st["photos"].items() if r["groupId"] == gmai["id"])
        st["pages"].append({"id": "p1", "groupId": gmai["id"], "title": "Mai 2023", "double": False,
                            "order": 0, "photos": mais[:5]})
        st["photos"][mais[0]]["interest"] = 3
        st["photos"][mais[1]]["cover"] = True
        st["photos"]["divers.jpg"]["cover"] = True
        st["photos"]["divers.jpg"]["groupId"] = gsans["id"]  # revision : deplacement de groupe
        code, r = http("POST", "/api/state", st)
        assert code == 200 and r["ok"], r
        print("OK sauvegarde etat (avec deplacement de groupe)")

        # etat persiste sur disque
        spath = os.path.join(photos, ".deckard", "state.json")
        assert os.path.isfile(spath)
        with open(spath, encoding="utf-8") as f:
            saved = json.load(f)
        assert saved["photos"]["divers.jpg"]["groupId"] == gsans["id"]
        print("OK persistance .deckard/state.json")

        # export
        code, res = http("POST", "/api/export", {})
        assert code == 200 and res["ok"], res
        assert res["pages"] == 1 and res["photos_copiees"] == 5 and res["couverture"] == 2, res
        exp = os.path.join(photos, "export_livre")
        page_dir = [d for d in os.listdir(exp) if d.startswith("page-")]
        assert len(page_dir) == 1, page_dir
        files = os.listdir(os.path.join(exp, page_dir[0]))
        jpgs = [f for f in files if f.endswith(".jpg")]
        assert len(jpgs) == 5 and "page.json" in files, files
        with open(os.path.join(exp, page_dir[0], "page.json"), encoding="utf-8") as f:
            man = json.load(f)
        assert man["page"] == 1 and man["double"] is False and len(man["photos"]) == 5
        assert man["photos"][0]["interest"] == 3 and man["photos"][1]["cover"] is True
        assert os.path.isdir(os.path.join(exp, "couverture"))
        assert os.path.isfile(os.path.join(exp, "index.json"))
        print("OK export : dossier par page + page.json + couverture + index.json ->", res["dossier"])

        # re-scan ne perd pas les annotations
        code, res = http("POST", "/api/scan", {"root": photos})
        st2 = res["state"]
        assert st2["photos"][mais[0]]["interest"] == 3
        assert "p1" in [p["id"] for p in st2["pages"]]
        print("OK re-scan conserve pages et annotations")

        print("\nTOUS LES TESTS PASSENT ✔  (dossier de test : %s)" % tmp)
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    main()
