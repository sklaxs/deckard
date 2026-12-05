#!/usr/bin/env python3
"""Deckard — atelier local de mise en page de livres photo.

Backend 100 % bibliotheque standard : scanne un dossier de photos, lit la
date EXIF, persiste l'etat du projet en JSON et exporte un dossier par page.
N'ecoute que sur 127.0.0.1 (aucune exposition reseau).

Usage :
    python3 server.py --root /chemin/vers/photos --port 8765
    python3 server.py --port 8765        # le dossier sera choisi dans l'UI
"""

import argparse
import json
import os
import re
import shutil
import sys
import threading
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, unquote

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")

IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif",
             ".tif", ".tiff", ".heic", ".heif", ".avif"}
BROWSER_EXT = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif"}
STATE_DIRNAME = ".deckard"
STATE_FILENAME = "state.json"
DEFAULT_EXPORT_DIR = "export_livre"

CONTENT_TYPES = {
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
    ".webp": "image/webp", ".bmp": "image/bmp", ".gif": "image/gif",
    ".tif": "image/tiff", ".tiff": "image/tiff",
    ".heic": "image/heic", ".heif": "image/heif", ".avif": "image/avif",
    ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8", ".json": "application/json",
    ".svg": "image/svg+xml", ".ico": "image/x-icon",
}


# ---------------------------------------------------------------- EXIF date

def parse_exif_datetime(data):
    """Extrait DateTimeOriginal (0x9003) d'un JPEG, renvoie 'YYYY:MM:DD HH:MM:SS'."""
    if len(data) < 4 or data[0:2] != b"\xff\xd8":
        return None
    i = 2
    while i + 4 <= len(data):
        if data[i] != 0xFF:
            return None
        marker = data[i + 1]
        if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
            i += 2
            continue
        if marker == 0xDA:  # SOS : fin des metadonnees
            return None
        seglen = int.from_bytes(data[i + 2:i + 4], "big")
        if seglen < 2 or i + 2 + seglen > len(data):
            return None
        seg = data[i + 4:i + 2 + seglen]
        if marker == 0xE1 and seg[:6] == b"Exif\x00\x00":
            return _tiff_datetime(seg[6:])
        i += 2 + seglen
    return None


def _tiff_datetime(tiff):
    if len(tiff) < 8:
        return None
    if tiff[0:2] == b"II":
        endian = "little"
    elif tiff[0:2] == b"MM":
        endian = "big"
    else:
        return None
    if int.from_bytes(tiff[2:4], endian) != 42:
        return None

    def read_ifd(off):
        if off + 2 > len(tiff):
            return []
        n = int.from_bytes(tiff[off:off + 2], endian)
        entries = []
        for k in range(n):
            e = off + 2 + k * 12
            if e + 12 > len(tiff):
                break
            tag = int.from_bytes(tiff[e:e + 2], endian)
            typ = int.from_bytes(tiff[e + 2:e + 4], endian)
            cnt = int.from_bytes(tiff[e + 4:e + 8], endian)
            val = tiff[e + 8:e + 12]
            entries.append((tag, typ, cnt, val))
        return entries

    def ascii_of(typ, cnt, val):
        raw = val[:cnt] if cnt <= 4 else tiff[int.from_bytes(val, endian):][:cnt]
        return raw.split(b"\x00")[0].decode("ascii", "replace")

    dt = None
    exif_off = 0
    for tag, typ, cnt, val in read_ifd(int.from_bytes(tiff[4:8], endian)):
        if tag == 0x0132 and typ == 2:
            dt = ascii_of(typ, cnt, val)
        elif tag == 0x8769:
            exif_off = int.from_bytes(val, endian)
    if exif_off:
        for tag, typ, cnt, val in read_ifd(exif_off):
            if tag == 0x9003 and typ == 2:
                dt = ascii_of(typ, cnt, val) or dt
    return dt


def date_from_filename(name):
    base = os.path.splitext(os.path.basename(name))[0]
    m = re.search(r"\b(19|20)\d{2}[-_. ]?(\d{2})[-_. ]?(\d{2})\b", base)
    if not m:
        return None
    y, mo, d = int(m.group(0)[0:4]), int(m.group(2)), int(m.group(3))
    try:
        return datetime(y, mo, d).strftime("%Y-%m-%d")
    except ValueError:
        return None


def photo_date(root, rel, ext):
    full = os.path.join(root, rel)
    if ext in (".jpg", ".jpeg", ".tif", ".tiff"):
        try:
            with open(full, "rb") as f:
                head = f.read(512 * 1024)
            raw = parse_exif_datetime(head)
            if raw:
                return raw.replace(":", "-", 2)  # YYYY-MM-DD HH:MM:SS
        except OSError:
            pass
    d = date_from_filename(rel)
    if d:
        return d
    try:
        return datetime.fromtimestamp(os.path.getmtime(full)).strftime("%Y-%m-%d %H:%M:%S")
    except OSError:
        return None


def group_key_for(date_str):
    if date_str and re.match(r"^\d{4}-\d{2}", date_str):
        return date_str[:7]  # YYYY-MM
    return "sans-date"


# ---------------------------------------------------------------- etat projet

_LOCK = threading.Lock()
_STATE = {
    "version": 1,
    "root": "",
    "groups": [],    # {id, name, order}
    "pages": [],     # {id, groupId, title, double, order, photos: [photoId,...]}
    "photos": {},    # photoId (chemin relatif) -> {groupId, date, interest, cover}
    "history": [],   # {ts, action, detail, snapshot}
}


def state_file(root):
    return os.path.join(root, STATE_DIRNAME, STATE_FILENAME)


def load_state(root):
    global _STATE
    with _LOCK:
        path = state_file(root) if root else None
        if path and os.path.isfile(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                if isinstance(data, dict) and data.get("root"):
                    _STATE = data
                    return _STATE
            except (OSError, ValueError):
                pass
        _STATE = {"version": 1, "root": root or "", "groups": [], "pages": [],
                  "photos": {}, "history": []}
        return _STATE


def save_state():
    with _LOCK:
        root = _STATE.get("root")
        if not root:
            return False
        try:
            os.makedirs(os.path.join(root, STATE_DIRNAME), exist_ok=True)
            tmp = state_file(root) + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(_STATE, f, ensure_ascii=False, indent=2)
            os.replace(tmp, state_file(root))
            return True
        except OSError as e:
            sys.stderr.write("[deckard] avertissement : etat non sauvegarde (%s)\n" % e)
            return False


def scan_root(root):
    """Scanne le dossier racine, fusionne avec l'etat existant, renvoie l'etat."""
    found = {}
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames
                             if not d.startswith(".") and d != DEFAULT_EXPORT_DIR)
        for fn in sorted(filenames):
            ext = os.path.splitext(fn)[1].lower()
            if ext not in IMAGE_EXT:
                continue
            rel = os.path.relpath(os.path.join(dirpath, fn), root)
            found[rel] = photo_date(root, rel, ext)

    with _LOCK:
        photos = _STATE.setdefault("photos", {})
        # retire les photos qui n'existent plus
        for pid in [p for p in photos if p not in found]:
            rec = photos.pop(pid)
            for pg in _STATE.get("pages", []):
                if pid in pg.get("photos", []):
                    pg["photos"].remove(pid)
        # ajoute les nouvelles, groupe chronologique automatique
        keys = {group_key_for(photos[p].get("date")) for p in photos}
        keys |= {group_key_for(d) for d in found.values()}
        existing = {g["name"]: g for g in _STATE.setdefault("groups", [])}
        ordered_keys = sorted(k for k in keys if k != "sans-date") + \
                       (["sans-date"] if "sans-date" in keys else [])
        for i, key in enumerate(ordered_keys):
            if key not in existing:
                _STATE["groups"].append({"id": "g_" + re.sub(r"\W", "_", key),
                                          "name": key, "order": i})
        for g in _STATE["groups"]:
            if g["name"] in ordered_keys:
                g["order"] = ordered_keys.index(g["name"])
        for rel, date_str in found.items():
            if rel not in photos:
                gid = "g_" + re.sub(r"\W", "_", group_key_for(date_str))
                photos[rel] = {"groupId": gid, "date": date_str, "interest": 0, "cover": False}
        _STATE["root"] = root
        return _STATE


# ---------------------------------------------------------------- export

def _slug(text, maxlen=40):
    s = re.sub(r"[^\w\-]+", "-", text, flags=re.UNICODE).strip("-").lower()
    return s[:maxlen].strip("-") or "page"


def do_export(export_dir, root):
    with _LOCK:
        state = json.loads(json.dumps(_STATE))  # copie
    os.makedirs(export_dir, exist_ok=True)
    for entry in os.listdir(export_dir):
        if entry.startswith("page-") or entry == "couverture":
            shutil.rmtree(os.path.join(export_dir, entry), ignore_errors=True)

    groups = sorted(state["groups"], key=lambda g: g.get("order", 0))
    counter = 0
    index = {"exported_at": datetime.now().isoformat(timespec="seconds"),
             "root": root, "pages": [], "couverture": []}

    for g in groups:
        pages = sorted((p for p in state["pages"] if p["groupId"] == g["id"]),
                       key=lambda p: p.get("order", 0))
        for p in pages:
            counter += 1
            folder = "page-%03d - %s - %s" % (counter, _slug(g["name"]), _slug(p.get("title", "page")))
            pdir = os.path.join(export_dir, folder)
            os.makedirs(pdir, exist_ok=True)
            manifest = {"page": counter, "group": g["name"], "title": p.get("title", ""),
                        "double": bool(p.get("double")), "photos": []}
            for i, pid in enumerate(p.get("photos", []), 1):
                src = os.path.join(root, pid)
                if not os.path.isfile(src):
                    continue
                dst_name = "%02d_%s" % (i, os.path.basename(pid))
                shutil.copy2(src, os.path.join(pdir, dst_name))
                rec = state["photos"].get(pid, {})
                manifest["photos"].append({
                    "file": dst_name, "original": pid, "date": rec.get("date"),
                    "interest": rec.get("interest", 0), "cover": rec.get("cover", False)})
            with open(os.path.join(pdir, "page.json"), "w", encoding="utf-8") as f:
                json.dump(manifest, f, ensure_ascii=False, indent=2)
            index["pages"].append({"page": counter, "folder": folder, "group": g["name"],
                                   "title": p.get("title", ""), "double": bool(p.get("double")),
                                   "count": len(manifest["photos"]),
                                   "manifest": folder + "/page.json"})

    cover_ids = sorted(pid for pid, rec in state["photos"].items() if rec.get("cover"))
    if cover_ids:
        cdir = os.path.join(export_dir, "couverture")
        os.makedirs(cdir, exist_ok=True)
        for i, pid in enumerate(cover_ids, 1):
            src = os.path.join(root, pid)
            if os.path.isfile(src):
                dst = "%02d_%s" % (i, os.path.basename(pid))
                shutil.copy2(src, os.path.join(cdir, dst))
                index["couverture"].append({"file": dst, "original": pid,
                                            "date": state["photos"][pid].get("date")})
        with open(os.path.join(cdir, "couverture.json"), "w", encoding="utf-8") as f:
            json.dump(index["couverture"], f, ensure_ascii=False, indent=2)

    with open(os.path.join(export_dir, "index.json"), "w", encoding="utf-8") as f:
        json.dump(index, f, ensure_ascii=False, indent=2)
    return {"pages": counter, "photos_copiees": sum(p["count"] for p in index["pages"]),
            "couverture": len(index["couverture"]), "dossier": export_dir}


# ---------------------------------------------------------------- HTTP

class Handler(BaseHTTPRequestHandler):
    server_version = "Deckard/1.0"

    def log_message(self, fmt, *args):  # journal minimal
        sys.stderr.write("[deckard] %s\n" % (fmt % args))

    # -- utilitaires
    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode("utf-8"))
        except ValueError:
            return {}

    def _safe_image_path(self, rel):
        root = _STATE.get("root") or ""
        if not root:
            return None
        full = os.path.realpath(os.path.join(root, rel))
        if os.path.commonpath([full, os.path.realpath(root)]) != os.path.realpath(root):
            return None
        if not os.path.isfile(full):
            return None
        return full

    # -- GET
    def do_GET(self):
        url = urlparse(self.path)
        path = url.path
        if path == "/" or path == "/index.html":
            return self._serve_static("index.html")
        if path.startswith("/static/"):
            return self._serve_static(path[len("/static/"):])
        if path == "/api/state":
            with _LOCK:
                return self._json(_STATE)
        if path == "/api/image":
            rel = unquote(parse_qs(url.query).get("path", [""])[0])
            full = self._safe_image_path(rel)
            if not full:
                return self._json({"error": "fichier interdit"}, 403)
            ext = os.path.splitext(full)[1].lower()
            ctype = CONTENT_TYPES.get(ext, "application/octet-stream")
            with open(full, "rb") as f:
                data = f.read()
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
            return
        return self._json({"error": "introuvable"}, 404)

    def _serve_static(self, rel):
        rel = rel.replace("\\", "/").lstrip("/")
        full = os.path.realpath(os.path.join(STATIC_DIR, rel))
        if not full.startswith(os.path.realpath(STATIC_DIR)) or not os.path.isfile(full):
            return self._json({"error": "introuvable"}, 404)
        ext = os.path.splitext(full)[1].lower()
        with open(full, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", CONTENT_TYPES.get(ext, "application/octet-stream"))
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    # -- POST
    def do_POST(self):
        url = urlparse(self.path)
        body = self._body()
        if url.path == "/api/scan":
            root = os.path.abspath(body.get("root") or "")
            if not root or not os.path.isdir(root):
                return self._json({"error": "dossier invalide : indiquez le vrai chemin de vos photos (ex. /home/sklaxs/Images/famille)"}, 400)
            try:
                os.makedirs(os.path.join(root, STATE_DIRNAME), exist_ok=True)
            except OSError as e:
                return self._json({"error": "dossier non inscriptible (%s) : choisissez un dossier de photos accessible en ecriture" % e}, 400)
            load_state(root)
            state = scan_root(root)
            save_state()
            return self._json({"ok": True, "photos": len(state["photos"]),
                               "groups": len(state["groups"]), "state": state})
        if url.path == "/api/state":
            with _LOCK:
                for key in ("groups", "pages", "photos", "history"):
                    if key in body:
                        _STATE[key] = body[key]
                if body.get("root"):
                    _STATE["root"] = body["root"]
            ok = save_state()
            return self._json({"ok": ok})
        if url.path == "/api/export":
            root = _STATE.get("root")
            if not root:
                return self._json({"error": "aucun dossier de photos defini"}, 400)
            rel = body.get("dir") or DEFAULT_EXPORT_DIR
            export_dir = os.path.realpath(os.path.join(root, rel))
            if os.path.commonpath([export_dir, os.path.realpath(root)]) != os.path.realpath(root):
                return self._json({"error": "dossier d'export invalide"}, 400)
            result = do_export(export_dir, root)
            return self._json({"ok": True, **result})
        return self._json({"error": "introuvable"}, 404)


def main():
    ap = argparse.ArgumentParser(description="Deckard — mise en page de livres photo (local)")
    ap.add_argument("--root", default="", help="dossier racine des photos")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--host", default="127.0.0.1", help="adresse d'ecoute (defaut 127.0.0.1)")
    args = ap.parse_args()
    if args.root:
        root = os.path.abspath(args.root)
        if not os.path.isdir(root):
            sys.exit("Erreur : le dossier '%s' n'existe pas.\n"
                     "Indiquez le VRAI chemin de vos photos, ex. :\n"
                     "    python3 server.py --root ~/Images/ma-famille --port 8765" % root)
        try:
            os.makedirs(os.path.join(root, STATE_DIRNAME), exist_ok=True)
        except OSError as e:
            sys.exit("Erreur : impossible d'ecrire dans '%s' (%s).\n"
                     "Choisissez un dossier de photos accessible en ecriture "
                     "(l'etat du projet y est enregistre dans .deckard/)." % (root, e))
        load_state(root)
        scan_root(root)
        save_state()
    else:
        load_state("")
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print("Deckard ecoute sur http://%s:%d/  (Ctrl+C pour arreter)" % (args.host, args.port))
    if args.root:
        print("Dossier des photos : %s" % os.path.abspath(args.root))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
