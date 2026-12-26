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
from PIL import Image

SOURCES = [
    Path("/home/flo/Pictures/Phone"),
    Path("/home/flo/Pictures/WhatsApp"),
    Path("/home/flo/Pictures/Telegram"),
]
DEST = Path("/home/flo/Documents/Scans")
STATE_FILE = Path("/home/flo/.cache/photos/docscan-state.json")
# scan de l'archive Google Photos (~29k images) : en plus des dossiers du téléphone.
# Time-boxé par passage car c'est long — la progression est reprise au passage suivant.
ARCHIVE_ROOT = Path("/home/flo/Pictures")
ARCHIVE_EXCLUDE_TOP = {"Phone", "WhatsApp", "Telegram", "Screenshots"}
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

def write_text_sidecar(dest: Path, text: str) -> None:
    if not text.strip():
        return
    txt = dest.with_name(dest.name + ".txt")
    try:
        txt.write_text(text + "\n", encoding="utf-8")
    except Exception as e:
        log(f"  sidecar erreur: {txt.name}: {e}")

def retrofit_text(engine=None) -> int:
    """Génère les .txt manquants pour les documents déjà dans Scans.
    Ne charge le modèle OCR que s'il y a réellement des fichiers à traiter."""
    if not DEST.is_dir():
        return 0
    todo = [
        f for f in sorted(DEST.iterdir())
        if f.is_file() and f.suffix.lower() in IMG_EXT
        and not (f.parent / (f.name + ".txt")).exists()
    ]
    if not todo:
        return 0
    if engine is None:
        engine = RapidOCR()
    log(f"extraction de texte pour {len(todo)} scan(s) existant(s)")
    done = 0
    for f in todo:
        try:
            result, _ = engine(str(f))
        except Exception as e:
            log(f"  OCR erreur: {f.name}: {e}")
            continue
        if result:
            write_text_sidecar(f, extract_text(result))
            done += 1
    return done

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
            write_text_sidecar(dest, text)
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

def archive_candidates(scanned: dict) -> list:
    """Toutes les images de l'archive takeout (hors dossiers synchronisés téléphone)."""
    out = []
    if not ARCHIVE_ROOT.is_dir():
        return out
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
            out.append((f, key, mtime))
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
        retro = retrofit_text()
        if retro:
            log(f"texte extrait pour {retro} scan(s) existant(s)")
        else:
            log("rien de nouveau à scanner")
        return
    log(f"{len(candidates)} photo(s) à analyser")

    engine = RapidOCR()
    moved = scan_candidates(engine, candidates, scanned)
    save_state({"scanned": scanned})
    log(f"terminé : {moved} document(s) déplacé(s) sur {len(candidates)} analysée(s)")
    retro = retrofit_text(engine)
    if retro:
        log(f"texte extrait pour {retro} scan(s) existant(s)")

if __name__ == "__main__":
    if "--archive" in sys.argv:
        main_archive()
    else:
        main()
