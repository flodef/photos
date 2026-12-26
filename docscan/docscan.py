#!/usr/bin/env python3
"""Scanne les photos des dossiers synchronisés (téléphone) et déplace les
photos de documents (pièces écrites : CNI, courriers, factures, notes, plannings...)
vers ~/Documents/Scans.

Détection : OCR local RapidOCR — rien ne quitte le PC.
Heuristique calibrée : couverture de texte >= 4% de l'image ET >= 8 mots confiants.
  - documents réels mesurés : 8-27% de couverture
  - photos normales avec panneaux/texte de fond : <= 1.1%

Effets du déplacement (chaîne existante) :
  - Syncthing supprime le fichier du téléphone
  - backup-sync le supprime de photos/<source> sur la box (corbeille 7 jours)
  - l'indexeur le retire de l'appli photos
  - backup-sync le copie vers documents/scans sur la box
  - borg le sauvegarde chiffré avec ~/Documents
"""
import json
import os
import shutil
import sys
import time
from pathlib import Path

from rapidocr_onnxruntime import RapidOCR
from PIL import Image, ImageDraw
import numpy as np

SOURCES = [
    Path("/home/flo/Pictures/Phone"),
    Path("/home/flo/Pictures/WhatsApp"),
    Path("/home/flo/Pictures/Telegram"),
]
DEST = Path("/home/flo/Documents/Scans")
STATE_FILE = Path("/home/flo/.cache/photos/docscan-state.json")
MOVES_LOG = Path("/home/flo/.cache/photos/docscan-moves.jsonl")
# scan de l'archive Google Photos (~29k images) : en plus des dossiers du téléphone.
# Time-boxé par passage car c'est long — la progression est reprise au passage suivant.
ARCHIVE_ROOT = Path("/home/flo/Pictures")
ARCHIVE_EXCLUDE_TOP = {"Phone", "WhatsApp", "Telegram", "Screenshots", "Albums"}
ARCHIVE_STATE_FILE = Path("/home/flo/.cache/photos/docscan-archive-state.json")
ARCHIVE_TIME_BUDGET = 12 * 60  # secondes de OCR max par passage horaire
IMG_EXT = {".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif", ".tif", ".tiff", ".bmp"}
# deux voies de détection, calibrées sur l'historique réel :
#  - texte bien reconnu (documents imprimés, écrans) : beaucoup de mots + couverture
#  - papier manuscrit (OCR difficile) : beaucoup de blanc + un peu de texte quand même
# la couverture de livre mesurée à 22% de blanc / 8 mots reste exclue,
# les notes manuscrites mesurées à 68-81% de blanc passent.
MIN_WORDS = 10
MIN_COVERAGE = 5.0  # % of image area covered by confident text
PAPER_WHITENESS = 35.0  # % de pixels quasi-blancs pour la voie "papier"
PAPER_MIN_WORDS = 6
PAPER_MIN_COVERAGE = 3.0
CONF_THRESHOLD = 0.6
# Un document a son texte sur une surface neutre (papier, écran) ; dans une
# scène (enseignes, tableau de score, panneaux) le texte est posé sur du coloré.
# Mesuré sur les cas réels : documents 0-18%, scènes avec panneaux 37-94%.
# Limite connue : un document tenu en main sur fond coloré sous éclairage chaud
# (ex. ticket au-dessus d'une table en bois) dépasse le seuil — préférer rater
# ces rares cas plutôt qu'aspirer les photos de scènes, très communes.
MAX_TEXTZONE_COLORFUL = 30.0

def log(msg: str) -> None:
    print(f"[{time.strftime('%Y-%m-%dT%H:%M:%S')}] {msg}", flush=True)

def load_state() -> dict:
    try:
        return json.loads(STATE_FILE.read_text())
    except Exception:
        return {}

def save_state(state: dict) -> None:
    STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = STATE_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state))
    tmp.rename(STATE_FILE)

def whiteness(path: Path) -> float:
    """% de pixels quasi-blancs (forte luminosité, faible saturation) — le papier."""
    with Image.open(path) as im:
        im = im.convert("RGB")
        im.thumbnail((400, 400))
        px = list(im.getdata())
    n = len(px)
    white = sum(
        1
        for r, g, b in px
        if min(r, g, b) > 140 and (max(r, g, b) - min(r, g, b)) < 60
    )
    return 100.0 * white / n

def extract_text(result) -> str:
    """Reconstitue le texte dans l'ordre de lecture (haut->bas, gauche->droite)."""
    good = [r for r in result if r[2] > CONF_THRESHOLD and len(r[1]) >= 2]
    # tri par ligne : on groupe grossièrement par hauteur de boîte
    def key(r):
        ys = [p[1] for p in r[0]]
        xs = [p[0] for p in r[0]]
        return (round(min(ys) / 20), min(xs))
    lines = [r[1].strip() for r in sorted(good, key=key)]
    return "\n".join(l for l in lines if l)


def textzone_colorfulness(path: Path, good, w: int, h: int) -> float:
    """% de pixels colorés dans les zones de texte (polygones OCR dilatés),
    après balance des blancs gray-world — le papier éclairé chaud redevient
    neutre, les enseignes et panneaux restent colorés."""
    try:
        with Image.open(path) as im:
            im = im.convert("RGB")
            arr = np.asarray(im)
    except Exception:
        return 0.0
    a = arr.astype(np.float32) / 255.0
    means = a.reshape(-1, 3).mean(axis=0)
    scale = means.mean() / np.maximum(means, 1e-4)
    aw = np.clip(a * scale, 0, 1)
    mx = aw.max(axis=2)
    mn = aw.min(axis=2)
    sat = np.where(mx > 0.05, (mx - mn) / np.maximum(mx, 1e-6), 0)
    colmap = (sat > 0.25) & (mx > 0.2)
    maskim = Image.new("L", (w, h), 0)
    draw = ImageDraw.Draw(maskim)
    for r in good:
        pts = [(float(p[0]), float(p[1])) for p in r[0]]
        xs = [p[0] for p in pts]
        ys = [p[1] for p in pts]
        cx, cy = sum(xs) / len(xs), sum(ys) / len(ys)
        dil = 0.35  # contexte immédiat du texte = la surface sous-jacente
        pts = [(cx + (x - cx) * (1 + dil), cy + (y - cy) * (1 + dil)) for x, y in pts]
        draw.polygon(pts, fill=255)
    mask = np.asarray(maskim) > 0
    if mask.sum() < 50:
        return 0.0
    return 100.0 * colmap[mask].mean()

def is_document(engine, path: Path) -> tuple[bool, int, float, str]:
    """Retourne (est_document, nb_mots, couverture%, texte_extrait)."""
    try:
        with Image.open(path) as im:
            w, h = im.size
    except Exception as e:
        log(f"  illisible: {path.name}: {e}")
        return False, 0, 0.0, ""
    try:
        result, _ = engine(str(path))
    except Exception as e:
        log(f"  OCR erreur: {path.name}: {e}")
        return False, 0, 0.0, ""
    if not result:
        return False, 0, 0.0, ""
    good = [r for r in result if r[2] > CONF_THRESHOLD and len(r[1]) >= 2]
    area = 0
    for r in good:
        xs = [p[0] for p in r[0]]
        ys = [p[1] for p in r[0]]
        area += (max(xs) - min(xs)) * (max(ys) - min(ys))
    cov = 100.0 * area / (w * h)
    words = len(good)
    text = extract_text(result)
    # le filtre couleur vaut pour les deux voies — sinon un ciel blanc ou une
    # façade claire ferait passer une scène par la voie papier (mesuré : 45% de
    # blanc sur une façade de restaurant avec enseignes)
    tz = -1.0
    if words >= PAPER_MIN_WORDS and cov >= PAPER_MIN_COVERAGE:
        tz = textzone_colorfulness(path, good, w, h)
    if tz >= MAX_TEXTZONE_COLORFUL:
        log(f"  texte sur fond coloré ({tz:.0f}%), pas un document : {path.name}")
        return False, words, cov, ""
    if words >= MIN_WORDS and cov >= MIN_COVERAGE:
        return True, words, cov, text
    # voie papier manuscrit : OCR partiel mais page clairement dominée par le papier
    if words >= PAPER_MIN_WORDS and cov >= PAPER_MIN_COVERAGE:
        try:
            if whiteness(path) >= PAPER_WHITENESS:
                return True, words, cov, text
        except Exception:
            pass
    return False, words, cov, ""


def record_move(origin: Path, dest: Path) -> None:
    """Journalise le déplacement pour que l'indexeur connaisse l'origine
    (bouton « remettre dans Photos » de l'appli)."""
    try:
        MOVES_LOG.parent.mkdir(parents=True, exist_ok=True)
        with MOVES_LOG.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps({
                "time": time.strftime("%Y-%m-%dT%H:%M:%S"),
                "origin": str(origin),
                "dest": str(dest),
            }) + "\n")
    except Exception as e:
        log(f"  moves-log erreur: {e}")

def unique_dest(name: str) -> Path:
    dest = DEST / name
    if not dest.exists():
        return dest
    stem, ext = os.path.splitext(name)
    i = 2
    while (DEST / f"{stem}_{i}{ext}").exists():
        i += 1
    return DEST / f"{stem}_{i}{ext}"

def scan_candidates(engine, candidates, scanned: dict, deadline: float | None = None) -> int:
    """Déplace les documents détectés parmi candidates, maj scanned. Retourne le nb déplacé.
    Si deadline (time.time) est fournie, s'arrête proprement une fois dépassée."""
    moved = 0
    since_save = 0
    for f, key, mtime in candidates:
        if deadline is not None and time.time() > deadline:
            log(f"budget de temps écoulé, reprise au prochain passage")
            break
        doc, words, cov, text = is_document(engine, f)
        if doc:
            dest = unique_dest(f.name)
            shutil.move(str(f), str(dest))
            # la métadonnée takeout (vraie date, GPS) accompagne le fichier —
            # l'indexeur la lit pour dater correctement le document
            sidecar = f.parent / (f.name + ".supplemental-metadata.json")
            if sidecar.exists():
                try:
                    shutil.move(str(sidecar), str(dest.parent / (dest.name + ".supplemental-metadata.json")))
                except Exception as e:
                    log(f"  sidecar non déplacé: {e}")
            record_move(f, dest)
            moved += 1
            log(f"  DOCUMENT ({words} mots, {cov:.0f}%) : {f.parent.name}/{f.name} -> {dest}")
        else:
            if words > 0:
                log(f"  photo ({words} mots, {cov:.1f}%) : {f.name}")
        scanned[key] = mtime
        # un fichier déplacé n'a plus besoin de son entrée — mais si un fichier
        # identique réapparaît au même chemin, il sera rescané (même mtime) : peu importe,
        # il sera redéplacé, ce qui est le comportement voulu.
        since_save += 1
        if deadline is not None and since_save >= 25:
            since_save = 0
            yield_progress_save(scanned)
    return moved

def yield_progress_save(scanned: dict) -> None:
    """Sauvegarde intermédiaire de l'état archive (en cas d'arrêt brutal)."""
    try:
        ARCHIVE_STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = ARCHIVE_STATE_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps({"scanned": scanned}))
        tmp.rename(ARCHIVE_STATE_FILE)
    except Exception as e:
        log(f"  état intermédiaire non sauvegardé: {e}")


def album_index() -> dict:
    """nom -> tailles des fichiers présents dans les albums de l'utilisateur.
    Une photo rangée dans un album est de la organisation manuelle : docscan
    n'y touche pas — ni dans l'album lui-même, ni sa copie du dossier annuel."""
    root = ARCHIVE_ROOT / "Albums"
    idx: dict[str, set] = {}
    if not root.is_dir():
        return idx
    for f in root.rglob("*"):
        if f.is_file() and f.suffix.lower() in IMG_EXT:
            try:
                idx.setdefault(f.name, set()).add(f.stat().st_size)
            except OSError:
                pass
    return idx

def archive_candidates(scanned: dict) -> list:
    """Toutes les images de l'archive takeout (hors dossiers synchronisés téléphone)."""
    out = []
    if not ARCHIVE_ROOT.is_dir():
        return out
    albums = album_index()
    twins = 0
    for top in sorted(ARCHIVE_ROOT.iterdir()):
        if not top.is_dir() or top.name in ARCHIVE_EXCLUDE_TOP:
            continue
        for f in sorted(top.rglob("*")):
            if not f.is_file() or f.suffix.lower() not in IMG_EXT:
                continue
            if f.name.startswith((".st", ".trashed")):
                continue
            key = str(f)
            try:
                mtime = f.stat().st_mtime
            except OSError:
                continue
            if scanned.get(key) == mtime:
                continue
            # jumeau d'une photo rangée dans un album par l'utilisateur ->
            # organisation manuelle, on n'y touche pas (règle "album = intouchable")
            try:
                if f.stat().st_size in albums.get(f.name, ()):
                    twins += 1
                    scanned[key] = mtime
                    continue
            except OSError:
                continue
            out.append((f, key, mtime))
    if twins:
        log(f"archive : {twins} photo(s) ignorée(s) car rangée(s) dans un album")
    return out

def main_archive() -> None:
    try:
        scanned = json.loads(ARCHIVE_STATE_FILE.read_text()).get("scanned", {})
    except Exception:
        scanned = {}
    candidates = archive_candidates(scanned)
    if not candidates:
        log("archive : rien de nouveau à scanner")
        return
    log(f"archive : {len(candidates)} photo(s) restantes à analyser")
    engine = RapidOCR()
    deadline = time.time() + ARCHIVE_TIME_BUDGET
    moved = scan_candidates(engine, candidates, scanned, deadline=deadline)
    yield_progress_save(scanned)
    log(f"archive : {moved} document(s) déplacé(s) sur ce passage")

def main() -> None:
    scan_all = "--all" in sys.argv
    state = load_state()
    scanned: dict = state.get("scanned", {})

    candidates = []
    for src in SOURCES:
        if not src.is_dir():
            continue
        for f in sorted(src.rglob("*")):
            if not f.is_file() or f.suffix.lower() not in IMG_EXT:
                continue
            if f.name.startswith((".st", ".trashed")):
                continue
            key = str(f)
            mtime = f.stat().st_mtime
            if not scan_all and scanned.get(key) == mtime:
                continue
            candidates.append((f, key, mtime))

    if not candidates:
        log("rien de nouveau à scanner")
        return
    log(f"{len(candidates)} photo(s) à analyser")

    engine = RapidOCR()
    moved = scan_candidates(engine, candidates, scanned)
    save_state({"scanned": scanned})
    log(f"terminé : {moved} document(s) déplacé(s) sur {len(candidates)} analysée(s)")

def ocr_on_demand(paths: list[str], save: bool) -> None:
    """OCR à la demande : imprime le texte extrait (et l'écrit en .txt si save)."""
    engine = RapidOCR()
    for raw in paths:
        f = Path(raw)
        if not f.is_file():
            print(f"introuvable: {raw}", file=sys.stderr)
            continue
        try:
            result, _ = engine(str(f))
        except Exception as e:
            print(f"OCR erreur: {f.name}: {e}", file=sys.stderr)
            continue
        text = extract_text(result) if result else ""
        print(text)
        if save and text.strip():
            txt = f.with_name(f.name + ".txt")
            txt.write_text(text + "\n", encoding="utf-8")
            print(f"(écrit: {txt})", file=sys.stderr)

if __name__ == "__main__":
    if "--archive" in sys.argv:
        main_archive()
    elif "--ocr" in sys.argv or "--ocr-save" in sys.argv:
        flag = "--ocr-save" if "--ocr-save" in sys.argv else "--ocr"
        paths = [a for a in sys.argv[1:] if not a.startswith("--")]
        if not paths:
            print("usage: docscan.py --ocr[-save] FICHIER...", file=sys.stderr)
            sys.exit(2)
        ocr_on_demand(paths, save=(flag == "--ocr-save"))
    else:
        main()
