"""Tavi drawing engine (PyMuPDF). Called by the Node gateway; prints JSON.

    python engine.py ingest <pdf> <out_dir>
        For each page: read-path signals, full text, word boxes (normalised 0..1, saved to
        <out_dir>/p<N>.words.json), title-block region guess, and candidate sheet number /
        title / revision from the file name, labelled title-block fields and any cover-sheet
        drawing list. Candidates come with their source; nothing is guessed silently.

    python engine.py serve
        Long-lived worker: JSON requests on stdin, one per line (see serve()).

    python engine.py ref_index <pdf>
        A reference book, one JSON line at a time: the book (pages, title, table of contents), then each page's text.

    python engine.py crop <pdf> <page> <x0> <y0> <x1> <y1> <out_png> [max_px]
        Render a region (normalised 0..1 page coords, rotation-aware) so its long edge is
        about max_px (default 1568, Claude's native vision size). Prints {path, width, height, dpi}.

    python engine.py check <file>
        Is this file a PDF this reader can use? Prints {pages} or {error: unreadable | locked | empty}.
        Opens it only: nothing is drawn, extracted or run.

    (serve only) mark_photo
        A photo with rings, boxes, arrows, numbered pins or words drawn on it (see mark_photo below).

Ideas carried over from an earlier document reader: per-page read-path from text/vector/image
signals, title block in the bottom-right, cover register cross-check, flag-don't-guess.
"""
import io
import json
import math
import os
import re
import sys

import pymupdf

pymupdf.TOOLS.mupdf_display_errors(False)

# A-2000, CC.04, S101, and a numbered series in front: A2-201, A5-202.
SHEET_CORE = r"[A-Z]{1,3}(?:\d{1,2}[-.])?[-.]?\d{1,4}(?:\.\d{1,3})?[A-Z]?"
SHEET_NO = re.compile(rf"\b({SHEET_CORE})\b")
SHEET_TOKEN = re.compile(rf"^{SHEET_CORE}$")
# Postcodes, levels and tags look like sheet numbers ("NSW 2034", "RL12", "FRL120").
NOT_SHEET = re.compile(r"^(NSW|VIC|QLD|ACT|TAS|NT|WA|SA|RL|FFL|SSL|FRL|CL|LVL|DN|UP)\b", re.I)
REV_TOKEN = re.compile(r"^[A-Z]{1,2}\d{0,2}$|^\d{1,2}$|^[A-Z]\d{1,2}$|^P\d{1,2}$|^T\d{1,2}$")
TB_LABELS = {"project", "client", "scale", "date", "title", "drawn", "checked", "approved", "rev", "revision",
             "drawing", "dwg", "sheet", "job", "issue", "status", "designed", "north", "no.", "number"}
NO_WORDS = {"no", "no.", "number", "nº", "#", "num"}
NO_LEADS = {"dwg", "dwg.", "drawing", "drg", "drg.", "sheet"}
REV_LABELS = {"rev", "rev.", "revision", "issue"}
NOT_REV = {"AS", "NO", "BY", "OF", "TO", "AT", "ON", "IN", "OR", "IF", "IS", "IT", "MM", "UP", "DN", "NTS", "A1", "A3"}
# Things that sit in a title-block "title" cell but aren't titles: table headers and issue statuses.
NOT_TITLE = re.compile(
    r"^(by|date|rev|revision|description|amendment|amendments|issue|status|scale|drawn|checked|approved|client|project|"
    r"north|notes?|for (coordination|construction|tender|approval|information|review|comment)|preliminary|draft|"
    r"not for construction|issued for\b.*|wip\b.*)\b[\s:.]*", re.I)


def looks_like_title(s):
    if not s or len(re.sub(r"[^A-Za-z]", "", s)) < 3 or s[0].islower():
        return False
    return not NOT_TITLE.fullmatch(s.strip()) and not re.match(r"^(by|date|rev)\b", s.strip(), re.I)


def norm_words(page):
    """Word boxes as fractions of the page as displayed. Text comes out in unrotated coordinates, so rotated
    pages (common on A1 sheets) are turned to match what a person sees."""
    r = page.rect
    m = page.rotation_matrix
    out = []
    for x0, y0, x1, y1, w, *_ in page.get_text("words"):
        if page.rotation:
            x0, y0, x1, y1 = pymupdf.Rect(x0, y0, x1, y1) * m
        out.append([round(x0 / r.width, 5), round(y0 / r.height, 5), round(x1 / r.width, 5), round(y1 / r.height, 5), w])
    return out


def read_path(page, text):
    tc = len(text.strip())
    nd = len(page.get_drawings())
    ni = len(page.get_images())
    # A handful of characters (e.g. just a stamp) on a heavily drawn page means the real lettering is outlined.
    if tc > 400:
        rp = "text"
    elif nd > 0:
        rp = "outlined" if ni == 0 or nd > 50 else "scanned"
    elif ni > 0:
        rp = "scanned"
    else:
        rp = "empty"
    return rp, {"text_chars": tc, "drawings": nd, "images": ni}


def from_filename(name):
    base = os.path.splitext(name)[0]
    out = {}
    m = re.match(r"^\s*([A-Z]{1,3}[-. ]?\d{2,4}(?:\.\d{1,3})?)[\s_-]+(.+?)\s*\[([A-Z0-9]{1,3})\]\s*$", base)  # A-2000 GROUND FLOOR PLAN [I]
    if m:
        return {"sheet_no": m.group(1).strip(), "title": m.group(2).strip(" _-"), "revision": m.group(3)}
    m = re.match(r"^\s*([A-Z]{1,3}\d?\.\d{2,3})[-_](.+?)[-_]Rev\.?([A-Z0-9]{1,3})\s*$", base, re.I)  # A1.101-GROUND-FLOOR-...-Rev.Y
    if m:
        return {"sheet_no": m.group(1), "title": m.group(2).replace("-", " ").strip(), "revision": m.group(3).upper()}
    m = re.search(r"\bRev(?:ision)?\.?\s*([A-Z0-9]{1,3})\b", base, re.I)
    if m:
        out["revision"] = m.group(1).upper()
    m = re.match(r"^\s*([A-Z]{1,3}[-.]?\d{3,4}(?:\.\d{1,3})?)\b", base)
    if m:
        out["sheet_no"] = m.group(1)
    return out


def is_label(w):
    return w[4].strip(":").lower() in TB_LABELS


def no_anchors(words):
    """Positions of 'DWG No.' / 'Drawing Number' / 'Sheet No' style labels."""
    out = []
    for ln in lines_of(words):
        for w in ln:
            t = w[4].strip(":").lower()
            joined = re.sub(r"[^a-z]", "", t)
            if joined in ("dwgno", "drgno", "drawingno", "sheetno", "drawingnumber", "sheetnumber"):
                out.append(w)
            elif t in NO_WORDS:
                # The lead word just left of it, by position: a tall value can share the line and sort in between.
                leads = [p for p in ln if p is not w and p[4].strip(":").lower() in NO_LEADS and p[2] <= w[0] + 0.002 and w[0] - p[2] < 0.03]
                if leads:
                    p = max(leads, key=lambda p: p[2])
                    out.append([p[0], p[1], w[2], w[3], f"{p[4]} {w[4]}"])
    return out


def sheet_anchors(words):
    """A plain 'SHEET' column label with its value under or beside it ('JOB No. SHEET REVISION' over 'GTD-26 A-01 A').
    Only used when there is no 'Drawing No.' style label: 'SHEET TITLE', 'SHEET SIZE' and 'SHEET 2 OF 5' are not it."""
    out = []
    for ln in lines_of(words):
        for k, w in enumerate(ln):
            if w[4].strip(":").lower() != "sheet":
                continue
            nxt = ln[k + 1][4].strip(":").lower() if k + 1 < len(ln) and ln[k + 1][0] - w[2] < 0.02 else ""
            if nxt in ("title", "size", "of", "name", "no", "no.", "number") or re.fullmatch(r"\d+", nxt) and k + 2 < len(ln) and ln[k + 2][4].lower() == "of":
                continue
            out.append(w)
    return out


def sheet_value(anchor, tb, aspect):
    # two digits or a separator, so a revision like "T2" or "P1" (or a paper size like "A3") isn't taken for the number
    return nearest(anchor, [w for w in tb if sheet_token(w[4]) and re.search(r"\d.*\d|[-.]\w", w[4])], aspect)


def title_block_region(words):
    """Where the title block is. The label band (bottom strip or right-hand column) with the most labels,
    narrowed around the drawing-number label when there is one; fallback bottom-right."""
    hits = [w for w in words if is_label(w)]
    bottom = [w for w in hits if w[1] > 0.78]
    right = [w for w in hits if w[0] > 0.78]
    band = right if len(right) >= max(3, len(bottom)) else bottom if len(bottom) >= 3 else None
    if not band:
        return [0.6, 0.7, 1.0, 1.0]
    vertical = band is right
    zone = [min(w[0] for w in band) - 0.02, min(w[1] for w in band) - 0.03, 1.0, 1.0]
    anchors = [a for a in no_anchors(words) if in_box(a, [max(0, zone[0]), max(0, zone[1]), 1, 1])]
    if anchors:
        a = max(anchors, key=lambda a: (a[0] + a[1]))  # the one nearest the bottom-right corner
        if vertical:
            zone = [zone[0], a[1] - 0.3, 1.0, min(1.0, a[3] + 0.12)]
        else:
            zone = [a[0] - 0.3, zone[1], min(1.0, a[2] + 0.3), 1.0]
    return [max(0.0, zone[0]), max(0.0, zone[1]), min(1.0, zone[2]), min(1.0, zone[3])]


def in_box(w, b):
    return w[0] >= b[0] and w[1] >= b[1] and w[2] <= b[2] + 1e-6 and w[3] <= b[3] + 1e-6


def lines_of(words):
    """Group words into reading lines (by y), left to right."""
    rows = []
    for w in sorted(words, key=lambda w: (round(w[1], 3), w[0])):
        if rows and abs(rows[-1][0][1] - w[1]) < 0.004:
            rows[-1].append(w)
        else:
            rows.append([w])
    return [sorted(r, key=lambda w: w[0]) for r in rows]


def after_label(lines, labels, pattern=None, max_words=12):
    """Value that follows a label on the same line, or on the next line."""
    for i, ln in enumerate(lines):
        toks = [w[4] for w in ln]
        for j, t in enumerate(toks):
            if t.strip(":").lower() in labels:
                if t.lower() == "no" and j + 1 < len(toks) and toks[j + 1][:1].islower():
                    continue  # "No real address or contact details" is a sentence, not a label
                rest =[x for x in toks[j + 1:] if x.strip(":").lower() not in TB_LABELS][:max_words]
                cand = " ".join(rest).strip(" :")
                if not cand and i + 1 < len(lines):
                    cand = " ".join(w[4] for w in lines[i + 1][:max_words]).strip(" :")
                if cand and (not pattern or re.search(pattern, cand)):
                    return cand
    return None


def nearest(label, cands, aspect, limit=0.05):
    """Closest candidate word to a label (values sit beside, above or below their label)."""
    lx, ly = (label[0] + label[2]) / 2, (label[1] + label[3]) / 2
    best, bd = None, limit
    for w in cands:
        if w is label or (w[0] >= label[0] and w[2] <= label[2] and w[1] >= label[1] and w[3] <= label[3]):
            continue
        dx = max(0.0, w[0] - label[2], label[0] - w[2]) * aspect
        dy = max(0.0, w[1] - label[3], label[1] - w[3])
        d = (dx * dx + dy * dy) ** 0.5
        if d < bd:
            best, bd = w, d
    return best


def sheet_token(t):
    t = t.strip(".:,;()[]")
    return t if SHEET_TOKEN.match(t) and re.search(r"\d", t) and not NOT_SHEET.match(t) else None


def from_title_block(words, box, aspect=1.0):
    tb = [w for w in words if in_box(w, box)]
    lines = lines_of(tb)
    out = {}
    anchors = no_anchors(tb)
    anchor = max(anchors, key=lambda a: a[0] + a[1]) if anchors else None
    if not anchor:
        # no "Drawing No." label: a "SHEET" column label, nearest the bottom-right first, if a number sits by it
        anchor = next((a for a in sorted(sheet_anchors(tb), key=lambda a: -(a[0] + a[1])) if sheet_value(a, tb, aspect)), None)
    if anchor:
        w = sheet_value(anchor, tb, aspect)
        if w:
            out["sheet_no"] = sheet_token(w[4])
        revs = [w for w in tb if w[4].strip(":").lower() in REV_LABELS]
        rl = min(revs, key=lambda r: abs(r[0] - anchor[0]) * aspect + abs(r[1] - anchor[1])) if revs else None
        if rl and abs(rl[0] - anchor[0]) * aspect + abs(rl[1] - anchor[1]) < 0.12:
            v = nearest(rl, [x for x in tb if REV_TOKEN.match(x[4].strip(".:")) and not is_label(x)
                             and x is not w and x[4].strip(".:") not in NOT_REV], aspect, 0.04)
            if v:
                out["revision"] = v[4].strip(".:")
    else:
        no = after_label(lines, {"dwg", "drawing", "sheet", "number", "no.", "no"}, r"\d")
        # a paper size after a scale ("1:50 @ A3") is never the drawing number
        no = re.sub(r"(?:\b\d+\s?:\s?\d+\s*)?@\s*[AB][0-4]\b", " ", no) if no else no
        m = SHEET_NO.search(no) if no else None
        if m and sheet_token(m.group(1)):
            out["sheet_no"] = m.group(1)
        rev = after_label(lines, REV_LABELS)
        if rev:
            tok = rev.split()[0].strip(".:")
            if REV_TOKEN.match(tok):
                out["revision"] = tok
    title = drawing_title(lines)
    if title:
        out["title"] = title
    return out, " ".join(" ".join(w[4] for w in ln) for ln in lines)[:1500]


def drawing_title(lines):
    """Text after a 'Drawing title' / 'Sheet title' / 'Title' label: same line up to the next label, else the next lines."""
    for i, ln in enumerate(lines):
        toks = [w[4] for w in ln]
        for j, t in enumerate(toks):
            if t.strip(":").lower() != "title" or (j > 0 and toks[j - 1].strip(":").lower() in ("project", "job", "client")):
                continue
            lab = ln[j - 1] if j > 0 and toks[j - 1].strip(":").lower() in ("drawing", "dwg", "sheet") else ln[j]
            # the title cell ends where the next label column starts
            right = min([w[0] for l2 in lines for w in l2 if is_label(w) and w[0] > ln[j][2] + 0.03 and abs(w[1] - lab[1]) < 0.03],
                        default=lab[0] + 0.25)
            rest = []
            for w in ln[j + 1:]:
                if w[0] >= right or is_label(w) or w[4].strip(":").lower() == "by":
                    break
                rest.append(w[4])
            cand = " ".join(rest[:12]).strip(" :")
            if not looks_like_title(cand):
                # value underneath the label, in the label's column; titles often wrap onto a second line
                below = []
                for nxt in lines[i + 1:]:
                    if nxt[0][1] - lab[1] > 0.05:
                        break
                    col = [w for w in nxt if lab[0] - 0.01 <= w[0] < right]
                    # a row that starts with a label is the next cell; "NORTH" inside "ELEVATIONS - NORTH AND SOUTH" is not
                    if col and is_label(col[0]) or any(is_label(w) and w[4].endswith(":") for w in col):
                        break
                    below += [w[4] for w in col]
                cand = " ".join(below[:14]).strip(" :")
            cand = re.split(r"\s+(?:\d+\s?:\s?\d+\b|@|NTS\b|AS SHOWN\b|SCALE\b)", cand, maxsplit=1, flags=re.I)[0].strip(" ,:")
            if looks_like_title(cand):
                return cand
    return None


REGISTER_KEYS = ("DRAWING LIST", "DRAWING SCHEDULE", "DRAWING REGISTER", "SHEET INDEX", "DRAWING INDEX")


def parse_register(text, words=None):
    """A cover sheet's drawing list: rows like 'A-2000 GROUND FLOOR PLAN I'. Returns {sheet_no: {title, revision}}.
    Tables come out of the text layer column by column, so rows are rebuilt from word positions when possible."""
    up = text.upper()
    if not any(k in up for k in REGISTER_KEYS):
        return {}
    reg = {}
    if words:
        cols = {}
        for w in words:
            if sheet_token(w[4]):
                cols.setdefault(round(w[0], 2), []).append(w)
        col = max(cols.values(), key=len, default=[])
        for w in col if len(col) >= 3 else []:
            cy, h = (w[1] + w[3]) / 2, w[3] - w[1]
            row = sorted((v for v in words if v[0] > w[2] and abs((v[1] + v[3]) / 2 - cy) < h * 0.6), key=lambda v: v[0])
            cells, last = [], None
            for v in row:
                if last is None:
                    if v[0] - w[2] > 0.15:
                        break
                    cells.append([v[4]])
                elif v[0] - last < 0.012:
                    cells[-1].append(v[4])
                else:
                    cells.append([v[4]])
                last = v[2]
            if cells:
                title = " ".join(cells[0]).strip()
                tail = [" ".join(c) for c in cells[1:]]
                rev = tail[0] if len(tail) == 1 and REV_TOKEN.match(tail[0]) else None
                if looks_like_title(title):
                    reg[sheet_token(w[4])] = {"title": title, "revision": rev}
        if len(reg) >= 3:
            return reg
        reg = {}
    for line in text.splitlines():
        m = re.match(r"^\s*([A-Z]{1,3}[-.]?\d{2,4}(?:\.\d{1,3})?)\s+(.{4,80}?)(?:\s+([A-Z]{1,2}\d{0,2}|\d{1,2}))?\s*$", line.strip())
        if m and not m.group(2).strip().isdigit():
            reg[m.group(1)] = {"title": m.group(2).strip(), "revision": m.group(3)}
    return reg if len(reg) >= 3 else {}


def ingest(pdf, out_dir):
    os.makedirs(out_dir, exist_ok=True)
    doc = pymupdf.open(pdf)
    pymupdf.TOOLS.mupdf_warnings()
    name = os.path.basename(pdf)
    fn = from_filename(name)
    pages, register = [], {}
    for i, page in enumerate(doc):
        text = page.get_text()
        rp, sig = read_path(page, text)
        words = norm_words(page)
        with open(os.path.join(out_dir, f"p{i}.words.json"), "w", encoding="utf-8") as f:
            json.dump(words, f)
        r = page.rect
        box = title_block_region(words)
        tb, tb_text = from_title_block(words, box, r.width / r.height) if rp == "text" else ({}, "")
        reg = parse_register(text, words) if rp == "text" else {}
        register.update(reg)
        r = page.rect
        pages.append({
            "page": i,
            "width_pt": round(r.width, 1),
            "height_pt": round(r.height, 1),
            "rotation": page.rotation,
            "read_path": rp,
            "signals": sig,
            "is_register": bool(reg),
            "title_block_box": [round(v, 4) for v in box],
            "title_block_text": tb_text,
            "from_title_block": tb,
            "from_filename": fn if doc.page_count == 1 else {k: v for k, v in fn.items() if k == "revision"},
            "text": text[:60000],
        })
    warnings = sorted({l.strip() for l in pymupdf.TOOLS.mupdf_warnings().splitlines() if l.strip()})[:10]
    print(json.dumps({"pdf": name, "page_count": doc.page_count, "pages": pages, "register": register, "warnings": warnings}))


def crop(pdf, page_no, x0, y0, x1, y1, out_png, max_px=1568):
    doc = pymupdf.open(pdf)
    page = doc[page_no]
    r = page.rect  # the page as displayed (rotation applied); get_pixmap's clip is in this same space
    clip = pymupdf.Rect(r.x0 + x0 * r.width, r.y0 + y0 * r.height, r.x0 + x1 * r.width, r.y0 + y1 * r.height)
    long_pt = max(clip.width, clip.height) or 1
    zoom = min(max_px / long_pt, 600 / 72)  # cap at 600 dpi for tiny regions
    pm = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), clip=clip, alpha=False)
    pm.save(out_png)
    print(json.dumps({"path": out_png, "width": pm.width, "height": pm.height, "dpi": round(zoom * 72)}))


def check(path):
    """A file a bot brought in, before the owner is asked about it: it must open as a PDF, not be locked, have a page,
    and its first page must load. Only the file's structure is read. No page is drawn, no text or picture is taken out,
    and nothing in the file is run. Prints {"pages": n} or {"error": "unreadable" | "locked" | "empty"}."""
    try:
        doc = pymupdf.open(path, filetype="pdf")
    except Exception:  # noqa: BLE001 - anything that will not open is simply not a usable PDF
        print(json.dumps({"error": "unreadable"}))
        return
    try:
        if not doc.is_pdf:
            out = {"error": "unreadable"}
        elif doc.needs_pass:
            out = {"error": "locked"}
        elif doc.page_count < 1:
            out = {"error": "empty"}
        else:
            doc.load_page(0)
            out = {"pages": doc.page_count}
    except Exception:  # noqa: BLE001
        out = {"error": "unreadable"}
    finally:
        doc.close()
    print(json.dumps(out))


MAX_ZOOM = 600 / 72  # never render finer than 600 dpi


def render_region(doc, page_no, box, out_png, width):
    """Render box (normalised 0..1 of the displayed page) so it is `width` pixels wide, capped at 600 dpi."""
    page = doc[page_no]
    r = page.rect
    x0, y0, x1, y1 = [min(1.0, max(0.0, float(v))) for v in box]
    clip = pymupdf.Rect(r.x0 + x0 * r.width, r.y0 + y0 * r.height, r.x0 + x1 * r.width, r.y0 + y1 * r.height)
    if clip.width <= 0 or clip.height <= 0:
        raise ValueError("empty box")
    zoom = min(float(width) / clip.width, MAX_ZOOM)
    pm = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), clip=clip, alpha=False)
    pm.save(out_png, output="png")  # explicit: the gateway writes to a temporary name first
    return {"w": pm.width, "h": pm.height, "dpi": round(zoom * 72)}


def render_jpeg(doc, page_no, box, out, width, quality=82):
    """As render_region, saved as JPEG (a plan to tap through, saved as one web page: its pictures are inside it)."""
    page = doc[page_no]
    r = page.rect
    x0, y0, x1, y1 = [min(1.0, max(0.0, float(v))) for v in box]
    clip = pymupdf.Rect(r.x0 + x0 * r.width, r.y0 + y0 * r.height, r.x0 + x1 * r.width, r.y0 + y1 * r.height)
    if clip.width <= 0 or clip.height <= 0:
        raise ValueError("empty box")
    zoom = min(float(width) / clip.width, MAX_ZOOM)
    pm = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), clip=clip, alpha=False)
    pm.save(out, output="jpeg", jpg_quality=int(quality))
    return {"w": pm.width, "h": pm.height}


# ---------------- a plan to tap through (show_tap_plan, 16 December 2026): its PDF ----------------
# Page 1 is the plan at its own size, drawn from the original as vectors, with a link over every tag. Then an index and
# one small page per item: tap_w of the plan's width (1/8) and tap_shape times as tall as wide (a phone's shape), so at
# the zoom he reads the plan at, an item's page fills the phone's screen. Every link is an XYZ destination with no zoom
# (null, which the PDF spec says keeps the zoom the viewer has): into an item at its top left; back to the plan with
# the item's tag in the middle of an item-page-sized view. Text is real text in Helvetica (embedded by PyMuPDF).
TAP_ACCENT, TAP_INK, TAP_INK2, TAP_INK3 = (0.718, 0.278, 0.09), (0.153, 0.145, 0.169), (0.318, 0.298, 0.286), (0.384, 0.337, 0.31)
TAP_LINE, TAP_SOFT = (0.788, 0.733, 0.69), (0.949, 0.847, 0.78)


def _tap_source(cache, pdf, page_no):
    """A source page ready for show_pdf_page: opened afresh (never a render worker's copy, whose pages must keep their
    rotation), its rotation and shape as displayed noted, then the rotation set to 0 so show_pdf_page turns it itself
    (it ignores a source page's own rotation). The copy is only read: it is never saved."""
    if pdf not in cache:
        cache[pdf] = (pymupdf.open(pdf), {})
    doc, pages = cache[pdf]
    if page_no not in pages:
        page = doc[page_no]
        pages[page_no] = (page.rotation, pymupdf.Rect(page.rect), page.derotation_matrix)
        page.set_rotation(0)
    return doc, pages[page_no]


def _tap_show(target, rect, cache, pdf, page_no, box=None):
    """Draw a source page, or the box of it (page fractions as displayed), into rect as vectors."""
    doc, (rot, shown, derot) = _tap_source(cache, pdf, page_no)
    clip = None
    if box:
        clip = pymupdf.Rect(shown.x0 + box[0] * shown.width, shown.y0 + box[1] * shown.height, shown.x0 + box[2] * shown.width, shown.y0 + box[3] * shown.height) * derot
    target.show_pdf_page(rect, doc, page_no, rotate=-rot, clip=clip)


def _tap_link(page, rect, dest):
    """A link over rect going to dest (a PDF destination array). The new link's object is the last in the page's
    /Annots (PyMuPDF's own link list for a page is read once when the page is loaded)."""
    page.insert_link({"kind": pymupdf.LINK_GOTO, "from": rect, "page": 0, "to": pymupdf.Point(0, 0), "zoom": 0})
    doc = page.parent
    kind, val = doc.xref_get_key(page.xref, "Annots")
    if kind == "xref":
        val = doc.xref_object(int(val.split()[0]), compressed=True)
    xref = int(re.findall(r"(\d+) 0 R", val)[-1])
    doc.xref_set_key(xref, "Dest", "null")
    doc.xref_set_key(xref, "A", f"<</S/GoTo/D{dest}>>")


def _tap_goto(page, rect, target, left, top):
    """A link to target (a page) whose destination is XYZ left top null: no zoom, so the viewer keeps its own."""
    _tap_link(page, rect, f"[{target.xref} 0 R/XYZ {left:.2f} {top:.2f} null]")


def _tap_fit(page, rect, target):
    """A link to the whole of target (the index's way back to the whole plan)."""
    _tap_link(page, rect, f"[{target.xref} 0 R/Fit]")


def _wrap(font, text, size, width):
    """Lines of text that fit width (a word longer than a line is broken where it has to be)."""
    out = []
    for para in str(text).replace("\r", "").split("\n"):
        line = ""
        for word in para.split(" "):
            while font.text_length(word, size) > width:  # a long code with no spaces
                cut = len(word)
                while cut > 1 and font.text_length(word[:cut], size) > width:
                    cut -= 1
                if line:
                    out.append(line)
                    line = ""
                out.append(word[:cut])
                word = word[cut:]
            test = f"{line} {word}" if line else word
            if line and font.text_length(test, size) > width:
                out.append(line)
                line = word
            else:
                line = test
        out.append(line)
    return out


class _TapPages:
    """Small pages one after another: words and pictures go down the page, and onto a fresh page of the same size when
    it is full. Pages are kept by number: a page object goes stale as soon as the next page is added (PyMuPDF), so only
    the newest page is ever drawn on here, and links between pages are put in once they all exist."""

    def __init__(self, doc, w, h, fonts, back, foot=None):
        self.doc, self.w, self.h, self.u = doc, w, h, w / 390
        self.regular, self.bold = fonts
        self.back, self.foot = back, foot  # the way-back button's words; the words at each page's foot
        self.page, self.y, self.pages, self.backs = None, 0, [], {}

    def new(self, heading=None):
        u = self.u
        self.page = self.doc.new_page(width=self.w, height=self.h)
        self.pages.append(self.page.number)
        # the way back, top left: a quiet outlined button (its link goes in once every page exists)
        size = 15 * u
        r = pymupdf.Rect(20 * u, 16 * u, 20 * u + self.bold.text_length(self.back, size) + 30 * u, 56 * u)
        self.page.draw_rect(r, color=TAP_ACCENT, width=1.2 * u, radius=0.5)
        self.put(r.x0 + 15 * u, r.y0 + 25.5 * u, self.back, size, bold=True, color=TAP_ACCENT)
        self.backs[self.page.number] = r + (-6 * u, -6 * u, 6 * u, 6 * u)
        if self.foot:
            self.put((self.w - self.regular.text_length(self.foot, 12 * u)) / 2, self.h - 14 * u, self.foot, 12 * u, color=TAP_INK3)
        self.y = r.y1 + 22 * u
        if heading:
            self.text(heading, 15, bold=True, color=TAP_INK3)
            self.y += 6 * u
        return self.page

    @property
    def left(self):
        return 20 * self.u

    @property
    def width(self):
        return self.w - 40 * self.u

    def room(self, need, heading=None):
        if self.y + need > self.h - 34 * self.u:
            self.new(heading)

    def put(self, x, y, s, size, bold=False, color=TAP_INK):
        tw = pymupdf.TextWriter(self.page.rect)
        tw.append(pymupdf.Point(x, y), s, font=self.bold if bold else self.regular, fontsize=size)
        tw.write_text(self.page, color=color)

    def rule(self, y, color=TAP_LINE, x0=None, x1=None, width=0.8):
        self.page.draw_line(pymupdf.Point(self.left if x0 is None else x0, y), pymupdf.Point(self.left + self.width if x1 is None else x1, y), color=color, width=width * self.u)

    def text(self, s, size, bold=False, color=TAP_INK, x=None, width=None, lead=1.3, heading=None, bar=False):
        size *= self.u
        x = self.left if x is None else x
        for line in _wrap(self.bold if bold else self.regular, s, size, self.width if width is None else width):
            self.room(size * lead, heading)
            if bar:  # a note's accent line down its left, a piece beside each line
                self.page.draw_line(pymupdf.Point(self.left + 2 * self.u, self.y), pymupdf.Point(self.left + 2 * self.u, self.y + size * lead), color=TAP_ACCENT, width=2.5 * self.u)
            self.y += size * lead
            self.put(x, self.y - size * (lead - 1) / 2 - size * 0.22, line, size, bold, color)


def tap_pdf(spec):
    """spec: {out, plan: {pdf, page}, title, source, taps: [{tag, title, rows, note, boxes, picture: {pdf, page, box,
    caption}}], tap_w, tap_shape}. Writes spec["out"]; returns its page count, sizes and bytes."""
    cache = {}
    out = pymupdf.open()
    try:
        _, (_, shown, _) = _tap_source(cache, spec["plan"]["pdf"], int(spec["plan"]["page"]))
        pw, ph = shown.width, shown.height
        plan = out.new_page(width=pw, height=ph)
        _tap_show(plan, plan.rect, cache, spec["plan"]["pdf"], int(spec["plan"]["page"]))
        # the cues, light, on every tagged place (as the viewer's): drawn now, while the plan is the newest page
        taps = spec["taps"]
        spots = [[pymupdf.Rect(b[0] * pw, b[1] * ph, b[2] * pw, b[3] * ph) for b in t["boxes"]] for t in taps]
        cues = []
        for places in spots:
            cues.append([])
            for r in places:
                pad = max(r.height * 0.3, pw * 0.0005)
                cue = r + (-pad, -pad, pad, pad)
                cues[-1].append(cue)
                plan.draw_rect(cue, color=TAP_ACCENT, fill=TAP_ACCENT, width=pw * 0.0004, fill_opacity=0.12, stroke_opacity=0.85, radius=0.3)
        iw = pw * float(spec.get("tap_w", 0.125))
        ih = iw * float(spec.get("tap_shape", 2.0))
        u = iw / 390
        fonts = (pymupdf.Font("helv"), pymupdf.Font("hebo"))

        # the index: every item, a row each, over as many small pages as it takes
        per = max(1, int((ih - 190 * u) // (52 * u)))
        index = _TapPages(out, iw, ih, fonts, "‹  Whole plan")
        rows_at = []
        for n in range(0, len(taps), per):
            index.new()
            index.text(spec.get("title") or "All items", 22, bold=True, lead=1.22)
            index.y += 2 * u
            index.text(f"{len(taps)} {'item' if len(taps) == 1 else 'items'} · tap one", 13, color=TAP_INK3)
            index.y += 10 * u
            for t in taps[n:n + per]:
                r = pymupdf.Rect(index.left, index.y, index.left + index.width, index.y + 52 * u)
                index.rule(r.y0)
                tag = str(t["tag"])
                index.put(r.x0, r.y0 + 32 * u, tag, 16 * u, bold=True, color=TAP_ACCENT)
                tx = r.x0 + max(70 * u, fonts[1].text_length(tag, 16 * u) + 14 * u)
                title, room = str(t.get("title") or ""), r.x1 - tx - 22 * u
                while title and fonts[0].text_length(title, 15 * u) > room:
                    title = title[:-2].rstrip() + "…"
                index.put(tx, r.y0 + 32 * u, title, 15 * u)
                index.put(r.x1 - 10 * u, r.y0 + 32 * u, "›", 18 * u, color=TAP_INK3)
                rows_at.append((index.page.number, r))
                index.y = r.y1
            index.rule(index.y)

        # one page (or more) per item, laid out like the card on the phone
        items = []
        for i, t in enumerate(taps):
            tag = str(t["tag"])
            pages = _TapPages(out, iw, ih, fonts, "‹  Back to plan", f"{tag} · {i + 1} of {len(taps)}")
            more = f"{tag}, continued"
            pages.new()
            # the tag in a soft chip, then the title
            size = 15 * u
            chip = pymupdf.Rect(pages.left, pages.y, pages.left + fonts[1].text_length(tag, size) + 20 * u, pages.y + 28 * u)
            pages.page.draw_rect(chip, color=None, fill=TAP_SOFT, radius=0.4)
            pages.put(chip.x0 + 10 * u, chip.y0 + 19.5 * u, tag, size, bold=True, color=TAP_ACCENT)
            pages.y = chip.y1 + 6 * u
            if t.get("title"):
                pages.text(t["title"], 23, bold=True, lead=1.22, heading=more)
            pages.y += 12 * u
            rows = t.get("rows") or []
            if rows:
                lab_w = min(max(fonts[0].text_length(str(r["label"]), 14 * u) for r in rows) + 14 * u, pages.width * 0.42)
                for r in rows:
                    labels = _wrap(fonts[0], r["label"], 14 * u, lab_w - 14 * u)
                    values = _wrap(fonts[0], r["value"], 16 * u, pages.width - lab_w)
                    pages.room(32 * u, more)
                    pages.rule(pages.y)
                    pages.y += 8 * u
                    for k in range(max(len(labels), len(values))):
                        pages.room(21 * u, more)
                        pages.y += 21 * u
                        if k < len(labels):
                            pages.put(pages.left, pages.y - 5 * u, labels[k], 14 * u, color=TAP_INK3)
                        if k < len(values):
                            pages.put(pages.left + lab_w, pages.y - 5 * u, values[k], 16 * u)
                    pages.y += 9 * u
                pages.rule(pages.y)
            if t.get("note"):
                pages.y += 14 * u
                pages.text(t["note"], 15, color=TAP_INK2, x=pages.left + 14 * u, width=pages.width - 14 * u, heading=more, bar=True)
            pic = t.get("picture")
            if pic:
                b = pic["box"]
                _, (_, pshown, _) = _tap_source(cache, pic["pdf"], int(pic["page"]))
                bw, bh = (b[2] - b[0]) * pshown.width, (b[3] - b[1]) * pshown.height
                if bw > 0 and bh > 0:
                    pages.y += 18 * u
                    tall = min(pages.width * bh / bw, ih - 190 * u)
                    wide = tall * bw / bh
                    pages.room(tall + 26 * u, more)
                    if pic.get("caption"):
                        pages.text(pic["caption"], 12, color=TAP_INK3)
                        pages.y += 4 * u
                    r = pymupdf.Rect(pages.left, pages.y, pages.left + wide, pages.y + tall)
                    _tap_show(pages.page, r, cache, pic["pdf"], int(pic["page"]), b)
                    pages.page.draw_rect(r, color=TAP_LINE, width=0.8 * u)
                    pages.y = r.y1
            items.append(pages)

        # the links, now every page exists. On the plan: each place to its item's first page. A place smaller than a
        # finger (44 phone points at the zoom he reads at, when a phone's width is tap_w of the plan) is given that much
        # room, unless that would reach another tag's place.
        plan = out[0]
        least = 44 * u
        every = [c for group in cues for c in group]
        for i, group in enumerate(cues):
            for cue in group:
                gx, gy = max(0.0, (least - cue.width) / 2), max(0.0, (least - cue.height) / 2)
                hit = cue + (-gx, -gy, gx, gy)
                if any(o is not cue and hit.intersects(o) for o in every):
                    hit = cue
                _tap_goto(plan, hit, out[items[i].pages[0]], 0, ih)
        # each item's way back: the plan with an item page's worth round its (first) tag, the zoom left as it is
        for i, pages in enumerate(items):
            c = (spots[i][0].tl + spots[i][0].br) / 2
            left = min(max(0.0, c.x - iw / 2), max(0.0, pw - iw))
            top = min(max(0.0, c.y - ih / 2), max(0.0, ph - ih))
            for n in pages.pages:
                _tap_goto(out[n], pages.backs[n], plan, left, ph - top)
        for k, (n, r) in enumerate(rows_at):
            _tap_goto(out[n], r, out[items[k].pages[0]], 0, ih)
        for n in index.pages:
            _tap_fit(out[n], index.backs[n], plan)
        firsts = [pages.pages[0] for pages in items]
        out.set_metadata({"title": str(spec.get("title") or "Plan"), "subject": str(spec.get("source") or ""), "creator": "Tavi"})
        toc = [[1, "Plan", 1]] + ([[1, "All items", 2]] if index.pages else []) + [[1, f"{t['tag']}  {t.get('title') or ''}".strip(), firsts[i] + 1] for i, t in enumerate(taps)]
        out.set_toc(toc)
        try:
            out.subset_fonts()
        except Exception:  # noqa: BLE001 - whole fonts are only bigger, never wrong
            pass
        out.save(spec["out"], garbage=3, deflate=True)
        return {"pages": out.page_count, "plan": [round(pw, 2), round(ph, 2)], "item": [round(iw, 2), round(ih, 2)], "bytes": os.path.getsize(spec["out"])}
    finally:
        out.close()
        for doc, _ in cache.values():
            doc.close()



# ---------------- any-file reading (Word, Excel, text, photos, saved emails) ----------------
# Only ever reads. Nothing in a file is run: no macros (openpyxl never runs them), no links followed, no scripts.
WORDS_PER_PART = 1500
MAX_CHARS = 2_000_000
MAX_ROWS, MAX_COLS = 2000, 50


def _chunks(text, label_base):
    words = text.split()
    if not words:
        return []
    parts = []
    for i in range(0, len(words), WORDS_PER_PART):
        n = i // WORDS_PER_PART + 1
        parts.append({"label": f"{label_base} {n}" if len(words) > WORDS_PER_PART else label_base, "text": " ".join(words[i:i + WORDS_PER_PART])})
    return parts


def _is_ole(path):
    with open(path, "rb") as fh:
        return fh.read(8) == bytes.fromhex("D0CF11E0A1B11AE1")


def extract_docx(path):
    import docx  # python-docx
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    d = docx.Document(path)
    parts, cur_label, cur = [], "Start", []
    tables = []

    def flush():
        text = "\n".join(cur).strip()
        if text:
            parts.extend(_chunks(text, cur_label) if len(text.split()) > WORDS_PER_PART else [{"label": cur_label, "text": text}])

    for block in d.element.body.iterchildren():
        tag = block.tag.split("}")[-1]
        if tag == "p":
            p = Paragraph(block, d)
            style = (p.style.name if p.style is not None else "") or ""
            if style.startswith("Heading 1") or style.startswith("Heading 2") or style == "Title":
                flush()
                cur_label, cur = (p.text.strip() or cur_label), []
            elif p.text.strip():
                cur.append(p.text)
        elif tag == "tbl":
            t = Table(block, d)
            grid = [[c.text.strip() for c in row.cells] for row in t.rows]
            tables.append({"table": len(tables) + 1, "section": cur_label, "rows": grid})
            for n, row in enumerate(t.rows, 1):
                cur.append(f"Table row {n}: " + "\t".join(c.text.strip() for c in row.cells))
    flush()
    return {"parts": parts or [{"label": "Document", "text": ""}], "meta": {"tables": tables}}


def extract_xlsx(path):
    import openpyxl

    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    parts = []
    for ws in wb.worksheets:
        grid = []
        cut = False
        for r, row in enumerate(ws.iter_rows(values_only=True)):
            if r >= MAX_ROWS:
                cut = True
                break
            cells = ["" if v is None else (v.strftime("%d/%m/%Y") if hasattr(v, "strftime") else str(v)) for v in row[:MAX_COLS]]
            grid.append(cells)
        # drop trailing empty rows and columns
        while grid and not any(c.strip() for c in grid[-1]):
            grid.pop()
        width = max((max((i + 1 for i, c in enumerate(r) if c.strip()), default=0) for r in grid), default=0)
        grid = [r[:width] + [""] * (width - len(r[:width])) for r in grid]
        text = "\n".join("\t".join(r) for r in grid)
        parts.append({"label": ws.title + (" (first 2,000 rows)" if cut else ""), "text": text, "grid": grid})
    wb.close()
    return {"parts": parts or [{"label": "Workbook", "text": ""}]}


def extract_text(path):
    raw = open(path, "rb").read(MAX_CHARS * 2)
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        text = raw.decode("cp1252", errors="replace")
    return {"parts": _chunks(text[:MAX_CHARS], "Part") or [{"label": "Text", "text": ""}]}


def extract_eml(path):
    from email import policy
    from email.parser import BytesParser

    with open(path, "rb") as fh:
        msg = BytesParser(policy=policy.default).parse(fh)
    body = msg.get_body(preferencelist=("plain", "html"))
    text = body.get_content() if body is not None else ""
    if body is not None and body.get_content_type() == "text/html":
        text = re.sub(r"<[^>]+>", " ", text)
    attachments = [a.get_filename() for a in msg.iter_attachments() if a.get_filename()]
    head = "\n".join(f"{k}: {msg.get(k, '')}" for k in ("From", "To", "Date", "Subject"))
    full = head + "\n\n" + text.strip() + (("\n\nAttachments: " + ", ".join(attachments)) if attachments else "")
    return {"parts": [{"label": msg.get("Subject", "Email") or "Email", "text": full[:MAX_CHARS]}], "meta": {"from": str(msg.get("From", "")), "date": str(msg.get("Date", "")), "subject": str(msg.get("Subject", ""))}}


def _open_image(path):
    from PIL import Image, ImageOps

    try:
        import pillow_heif  # noqa: F401  (registers HEIC)

        pillow_heif.register_heif_opener()
    except Exception:  # noqa: BLE001
        pass
    im = Image.open(path)
    return ImageOps.exif_transpose(im)


def extract_image(path):
    im = _open_image(path)
    meta = {"w": im.width, "h": im.height}
    try:
        exif = im.getexif()
        taken = exif.get(36867) or exif.get(306)
        if taken:
            meta["taken_at"] = str(taken)
    except Exception:  # noqa: BLE001
        pass
    return {"parts": [], "meta": meta}


OLD_FORMATS = {
    ".doc": "Old Word format. Save it as .docx and I can read it.",
    ".xls": "Old Excel format. Save it as .xlsx and I can read it.",
    ".ppt": "PowerPoint isn't something I read yet.",
    ".pptx": "PowerPoint isn't something I read yet.",
    ".msg": "Outlook .msg files aren't something I read. Save the email as .eml instead.",
}


def extract(path, kind):
    """Text and tables from one file, or {"skipped": reason}. kind: docx | xlsx | text | eml | image | old."""
    ext = os.path.splitext(path)[1].lower()
    if kind == "old" or ext in OLD_FORMATS:
        return {"skipped": OLD_FORMATS.get(ext, "I can't read this kind of file.")}
    if os.path.getsize(path) > 100 * 1024 * 1024:
        return {"skipped": "Too big (over 100 MB)."}
    try:
        if kind in ("docx", "xlsx") and _is_ole(path):
            return {"skipped": "Password protected."}
        if kind == "docx":
            return extract_docx(path)
        if kind == "xlsx":
            return extract_xlsx(path)
        if kind == "text":
            return extract_text(path)
        if kind == "eml":
            return extract_eml(path)
        if kind == "image":
            return extract_image(path)
    except Exception as e:  # noqa: BLE001
        return {"skipped": f"Couldn't open it ({type(e).__name__})."}
    return {"skipped": "I can't read this kind of file."}


def image_for_screen(src, out, width):
    """A photo straightened, resized to `width` at most, saved as JPEG with no EXIF (no location, no camera details)."""
    im = _open_image(src).convert("RGB")
    if im.width > width:
        im = im.resize((width, round(im.height * width / im.width)))
    im.save(out, format="JPEG", quality=84, optimize=True)
    return {"w": im.width, "h": im.height}


# ---------------- reference books (Stage 8): read once into the shelf index ----------------
# Only ever reads. A book is streamed out one JSON line at a time (the book, then one line per page), so a
# 2,700-page book is never held in memory and the gateway can write it in batches.


def ref_index(pdf):
    """Print {"book": {...}} with the page count, title and table of contents, then {"page": n, "text": ...} per
    page (n counted from 1). A copy that won't open, or is locked, prints {"error": reason} instead."""
    out = sys.stdout
    try:
        doc = pymupdf.open(pdf)
    except Exception as e:  # noqa: BLE001
        out.write(json.dumps({"error": "unreadable", "detail": type(e).__name__}) + "\n")
        return
    if doc.needs_pass or doc.is_encrypted:
        out.write(json.dumps({"error": "locked"}) + "\n")
        return
    toc = [[int(level), str(title).strip(), int(page)] for level, title, page in doc.get_toc(simple=True)]
    title = (doc.metadata or {}).get("title") or ""
    out.write(json.dumps({"book": {"pages": doc.page_count, "title": str(title).strip(), "toc": toc}}) + "\n")
    for i in range(doc.page_count):
        try:
            text = doc[i].get_text()
        except Exception:  # noqa: BLE001 - one bad page must not stop the book
            text = ""
        out.write(json.dumps({"page": i + 1, "text": text}) + "\n")
    out.flush()


def image_crop(src, out, box, longest=1568):
    """Part of a photo (box: 0..1 fractions of the upright photo) at full sharpness, at most `longest` px on its long
    side, saved as JPEG with no EXIF. For reading a tape, a label or a stamp too small in the whole photo."""
    im = _open_image(src).convert("RGB")
    x0, y0, x1, y1 = [min(1.0, max(0.0, float(v))) for v in box]
    if x1 - x0 <= 0 or y1 - y0 <= 0:
        raise ValueError("empty box")
    part = im.crop((round(x0 * im.width), round(y0 * im.height), round(x1 * im.width), round(y1 * im.height)))
    if max(part.width, part.height) > longest:
        k = longest / max(part.width, part.height)
        part = part.resize((max(1, round(part.width * k)), max(1, round(part.height * k))))
    part.save(out, format="JPEG", quality=90)
    return {"w": part.width, "h": part.height}


# ---------------- marking a photo (mark_photo): a ring, box, arrow, numbered pins or words on it ----------------
# The bot says where and what; this draws. Positions are fractions of the upright photo from its top left. A ring or a
# box goes round the thing, never over it. Words are drawn as plain text with Pillow's own scalable font (Aileron
# Regular, which Pillow carries inside itself, public domain): nothing in them is read as markup or run, and nothing
# is fetched. The photo itself is only read.

MARK_INK = {  # the colour, its thin contrasting edge, and the words' colour on a plate of that colour
    "red": ((226, 32, 38), (255, 255, 255), (255, 255, 255)),
    "yellow": ((255, 210, 0), (24, 24, 24), (24, 24, 24)),
    "blue": ((24, 104, 236), (255, 255, 255), (255, 255, 255)),
    "green": ((20, 156, 64), (255, 255, 255), (255, 255, 255)),
    "white": ((255, 255, 255), (24, 24, 24), (24, 24, 24)),
    "black": ((24, 24, 24), (255, 255, 255), (255, 255, 255)),
}
RULER_BACK, RULER_INK, RULER_MARGIN = (236, 238, 241), (62, 68, 78), 40


def _mark_font(size):
    from PIL import ImageFont

    return ImageFont.load_default(size=max(8, int(size)))


def _soft(base, box, paint):
    """Smooth edges without a heavy layer: paint(draw, at, k) draws on a clear layer k times the size of box (at turns
    photo pixels into the layer's), which is then shrunk onto base."""
    from PIL import Image, ImageDraw

    x0, y0 = max(0, int(box[0]) - 2), max(0, int(box[1]) - 2)
    x1, y1 = min(base.width, int(math.ceil(box[2])) + 2), min(base.height, int(math.ceil(box[3])) + 2)
    if x1 <= x0 or y1 <= y0:
        return
    w, h = x1 - x0, y1 - y0
    k = max(1, min(4, int(math.sqrt(24_000_000 / (w * h)))))
    layer = Image.new("RGBA", (w * k, h * k), (0, 0, 0, 0))
    paint(ImageDraw.Draw(layer), lambda x, y: ((x - x0) * k, (y - y0) * k), k)
    if k > 1:
        layer = layer.resize((w, h), Image.Resampling.BOX)
    base.alpha_composite(layer, (x0, y0))


def _tangents(tip, centre, r):
    """The two points where lines from tip touch the circle round centre (the sides of a pin's point)."""
    dx, dy = centre[0] - tip[0], centre[1] - tip[1]
    d = math.hypot(dx, dy)
    t = math.sqrt(max(d * d - r * r, 0.0))
    a, base = math.asin(min(1.0, r / d)), math.atan2(dy, dx)
    return [(tip[0] + t * math.cos(base + s * a), tip[1] + t * math.sin(base + s * a)) for s in (1, -1)]


class _Marker:
    """Draws marks on an RGBA copy of the photo, every size scaled to the photo so they read on a phone."""

    def __init__(self, base):
        from PIL import ImageDraw

        self.base, self.draw = base, ImageDraw.Draw(base)
        self.W, self.H = base.size
        self.long = max(self.W, self.H)
        self.lw = max(3.0, self.long * 0.0085)  # the line (about 3 px across a phone screen)
        self.edge = max(1.5, self.lw * 0.3)  # its contrasting edge, each side
        self.gap = max(self.lw * 0.8, self.long * 0.006)  # clear space between a ring or box and the thing
        self.fs = max(14, round(self.long * 0.034))  # words on a plate (about 13 px across a phone screen)
        self.pins = 0

    def px(self, p):
        return float(p[0]) * self.W, float(p[1]) * self.H

    def _poly(self, d, at, k, pts, colour, grow=0.0):
        d.polygon([at(*p) for p in pts], fill=colour)
        if grow > 0:
            d.line([at(*p) for p in pts + [pts[0]]], fill=colour, width=max(1, round(2 * grow * k)), joint="curve")

    def _dot(self, d, at, k, c, r, colour):
        a, b = at(c[0] - r, c[1] - r), at(c[0] + r, c[1] + r)
        d.ellipse([a, b], fill=colour)

    # --- words on a plate ---
    def plate_size(self, text):
        fs = self.fs
        while True:
            font = _mark_font(fs)
            stroke = max(1, round(fs * 0.018))
            w = font.getlength(text) + 2 * stroke + fs  # half the size each side
            ascent, descent = font.getmetrics()
            h = ascent + descent + fs * 0.5
            if w <= self.W - 2 * self.lw or fs <= 10:
                return font, stroke, w, h, fs
            fs = max(10, int(fs * (self.W - 2 * self.lw) / w))

    def plate(self, spots, text, ink):
        """The words on a plate of the mark's colour, at the first of spots (each a function of the plate's width and
        height giving its top left) that keeps it inside the picture, else the first moved inside. Returns its box."""
        font, stroke, w, h, fs = self.plate_size(text)
        m = self.edge + 1
        inside = lambda x, y: m <= x and x + w <= self.W - m and m <= y and y + h <= self.H - m
        x, y = spots[0](w, h)
        for spot in spots:
            sx, sy = spot(w, h)
            if inside(sx, sy):
                x, y = sx, sy
                break
        x = min(max(x, m), max(m, self.W - m - w))
        y = min(max(y, m), max(m, self.H - m - h))
        colour, edge, words = ink
        r = h * 0.28

        def paint(d, at, k):
            d.rounded_rectangle([at(x - self.edge * 0.6, y - self.edge * 0.6), at(x + w + self.edge * 0.6, y + h + self.edge * 0.6)], radius=(r + self.edge * 0.6) * k, fill=edge)
            d.rounded_rectangle([at(x, y), at(x + w, y + h)], radius=r * k, fill=colour)

        _soft(self.base, (x - self.edge, y - self.edge, x + w + self.edge, y + h + self.edge), paint)
        self.draw.text((x + fs * 0.5 + stroke, y + h / 2), text, font=font, fill=words, anchor="lm", stroke_width=stroke, stroke_fill=words)
        return (x - self.edge, y - self.edge, x + w + self.edge, y + h + self.edge)

    # --- the shapes; each returns the box of what it drew ---
    def circle(self, m, ink):
        cx, cy = self.px(m["at"])
        inner = max(float(m["size"]) * self.W / 2 + self.gap, self.long * 0.022)
        mid, outer = inner + self.edge + self.lw / 2, inner + 2 * self.edge + self.lw
        colour, edge, _ = ink

        def paint(d, at, k):
            for c, wd in ((edge, self.lw + 2 * self.edge), (colour, self.lw)):
                rr = mid + wd / 2
                d.ellipse([at(cx - rr, cy - rr), at(cx + rr, cy + rr)], outline=c, width=max(1, round(wd * k)))

        _soft(self.base, (cx - outer, cy - outer, cx + outer, cy + outer), paint)
        shape = (cx - outer, cy - outer, cx + outer, cy + outer)
        p = self.gap
        spots = [lambda w, h: (cx + outer + p, cy - h / 2), lambda w, h: (cx - outer - p - w, cy - h / 2),
                 lambda w, h: (cx - w / 2, cy - outer - p - h), lambda w, h: (cx - w / 2, cy + outer + p)]
        return shape, spots

    def box(self, m, ink):
        (x0, y0), (x1, y1) = self.px(m["box"][:2]), self.px(m["box"][2:])
        outer = self.gap + 2 * self.edge + self.lw
        r0 = self.lw * 1.5
        colour, edge, _ = ink

        def paint(d, at, k):
            # (a rectangle's line is drawn inward from its box: the edge's inner side, and so the thing, stays clear by gap)
            for c, wd, g, r in ((edge, self.lw + 2 * self.edge, outer, r0), (colour, self.lw, outer - self.edge, r0 - self.edge)):
                d.rounded_rectangle([at(x0 - g, y0 - g), at(x1 + g, y1 + g)], radius=r * k, outline=c, width=max(1, round(wd * k)))

        _soft(self.base, (x0 - outer, y0 - outer, x1 + outer, y1 + outer), paint)
        shape = (x0 - outer, y0 - outer, x1 + outer, y1 + outer)
        p = self.gap
        spots = [lambda w, h: (x0 - outer, y0 - outer - p - h), lambda w, h: (x0 - outer, y1 + outer + p),
                 lambda w, h: (x1 + outer + p, y0 - outer), lambda w, h: (x0 - outer - p - w, y0 - outer)]
        return shape, spots

    def arrow(self, m, ink):
        tx, ty = self.px(m["from"])
        px_, py_ = self.px(m["to"])
        dx, dy = px_ - tx, py_ - ty
        length = math.hypot(dx, dy)
        if length < 1e-6:
            raise ValueError("an arrow needs a tail and a tip apart")
        ux, uy = dx / length, dy / length
        head, half = self.lw * 4.2, self.lw * 2.4
        if length < head * 2.4:  # too short to read: the tail goes back
            tx, ty = px_ - ux * head * 2.4, py_ - uy * head * 2.4
        bx, by = px_ - ux * head, py_ - uy * head
        nx, ny = -uy, ux
        tri = [(px_, py_), (bx + nx * half, by + ny * half), (bx - nx * half, by - ny * half)]
        sx, sy = px_ - ux * head * 0.7, py_ - uy * head * 0.7
        colour, edge, _ = ink

        def paint(d, at, k):
            for c, grow in ((edge, self.edge), (colour, 0.0)):
                d.line([at(tx, ty), at(sx, sy)], fill=c, width=max(1, round((self.lw + 2 * grow) * k)))
                self._dot(d, at, k, (tx, ty), self.lw / 2 + grow, c)
                self._poly(d, at, k, tri, c, grow)

        xs, ys = [tx, sx] + [p[0] for p in tri], [ty, sy] + [p[1] for p in tri]
        pad = self.lw + 2 * self.edge
        shape = (min(xs) - pad, min(ys) - pad, max(xs) + pad, max(ys) + pad)
        _soft(self.base, shape, paint)
        p = self.gap + self.lw

        def beyond_tail(w, h):
            reach = p + abs(ux) * w / 2 + abs(uy) * h / 2
            return tx - ux * reach - w / 2, ty - uy * reach - h / 2

        spots = [beyond_tail, lambda w, h: (tx + p, ty + p), lambda w, h: (tx - p - w, ty + p)]
        return shape, spots

    def pin(self, m, ink):
        self.pins += 1
        number = str(int(m.get("n") or self.pins))
        x, y = self.px(m["at"])
        r = max(self.fs * 0.8, self.lw * 2.2)
        reach, clear = r * 2.3, self.gap * 1.5  # the point stops just short of the spot, so a small thing stays in view
        tip, centre = (x, y - clear), (x, y - clear - reach)
        if centre[1] - r - 2 * self.edge < 0:  # no room above: the head hangs below the spot
            tip, centre = (x, y + clear), (x, y + clear + reach)
        sides = _tangents(tip, centre, r)
        colour, edge, words = ink

        def paint(d, at, k):
            for c, grow in ((edge, self.edge), (colour, 0.0)):
                self._dot(d, at, k, centre, r + grow, c)
                self._poly(d, at, k, [tip] + sides, c, grow)

        pad = 2 * self.edge + 2
        shape = (min(tip[0], centre[0] - r) - pad, min(tip[1], centre[1] - r) - pad, max(tip[0], centre[0] + r) + pad, max(tip[1], centre[1] + r) + pad)
        _soft(self.base, shape, paint)
        nfs = max(10, round(r * (1.15 if len(number) == 1 else 0.9)))
        stroke = max(1, round(nfs * 0.03))
        self.draw.text(centre, number, font=_mark_font(nfs), fill=words, anchor="mm", stroke_width=stroke, stroke_fill=words)
        p = self.gap
        spots = [lambda w, h: (centre[0] + r + self.edge + p, centre[1] - h / 2), lambda w, h: (centre[0] - r - self.edge - p - w, centre[1] - h / 2)]
        return shape, spots

    def mark(self, m):
        ink = MARK_INK.get(m.get("colour") or "red", MARK_INK["red"])
        shape = m.get("shape")
        if shape == "label":
            x, y = self.px(m["at"])
            return self.plate([lambda w, h: (x - w / 2, y - h / 2)], str(m.get("label") or ""), ink)
        drawn, spots = {"circle": self.circle, "box": self.box, "arrow": self.arrow, "pin": self.pin}[shape](m, ink)
        label = str(m.get("label") or "")
        if not label:
            return drawn
        words = self.plate(spots, label, ink)
        return (min(drawn[0], words[0]), min(drawn[1], words[1]), max(drawn[2], words[2]), max(drawn[3], words[3]))


def _ruler_step(span):
    for step in (0.1, 0.05, 0.02, 0.01):
        if span / step >= 4:
            return step
    return 0.01


def _ruled(content, region, W, H, longest, least=0):
    """The bot's copy: content (the part of the photo in region, in photo pixels) at most `longest` px on its long side
    with its margins (or brought up to `least` px), with light rulers in the margins numbered in fractions of the
    WHOLE photo, so a better position can be read straight off it. Nothing is drawn over the photo itself."""
    from PIL import Image, ImageDraw

    m = RULER_MARGIN
    big = max(content.width, content.height)
    target = min(longest - 2 * m, max(big, least))  # never past longest; a small part brought up to least
    k = target / big
    if abs(k - 1) > 1e-3:
        content = content.resize((max(1, round(content.width * k)), max(1, round(content.height * k))), Image.Resampling.LANCZOS)
    cw, ch = content.size
    out = Image.new("RGB", (cw + 2 * m, ch + 2 * m), RULER_BACK)
    out.paste(content, (m, m))
    d = ImageDraw.Draw(out)
    font = _mark_font(14)
    d.rectangle([m - 1, m - 1, m + cw, m + ch], outline=(150, 156, 166))
    fx0, fy0, fx1, fy1 = region[0] / W, region[1] / H, region[2] / W, region[3] / H

    def name(v, step):
        if abs(v) < 1e-9:
            return "0"
        if abs(v - 1) < 1e-9:
            return "1"
        return f"{v:.1f}" if step >= 0.1 - 1e-9 else f"{v:.2f}"

    for across in (True, False):
        f0, f1, length = (fx0, fx1, cw) if across else (fy0, fy1, ch)
        if f1 - f0 <= 0:
            continue
        step = _ruler_step(f1 - f0)
        half = step / 2
        i = math.ceil(f0 / half - 1e-9)
        while i * half <= f1 + 1e-9:
            v = i * half
            p = m + (v - f0) / (f1 - f0) * length
            major = i % 2 == 0
            t = 9 if major else 5
            if across:
                d.line([(p, m - 1 - t), (p, m - 1)], fill=RULER_INK, width=1)
                d.line([(p, m + ch), (p, m + ch + t)], fill=RULER_INK, width=1)
                if major:
                    d.text((p, m - 13), name(v, step), font=font, fill=RULER_INK, anchor="md")
                    d.text((p, m + ch + 13), name(v, step), font=font, fill=RULER_INK, anchor="ma")
            else:
                d.line([(m - 1 - t, p), (m - 1, p)], fill=RULER_INK, width=1)
                d.line([(m + cw, p), (m + cw + t, p)], fill=RULER_INK, width=1)
                if major:
                    d.text((m - 12, p), name(v, step), font=font, fill=RULER_INK, anchor="rm")
                    d.text((m + cw + 12, p), name(v, step), font=font, fill=RULER_INK, anchor="lm")
            i += 1
    return out


def _mark_groups(extents, W, H):
    """Marks close together share a close-up. Each group: its region of the photo (pixels) and its marks (from 0)."""
    long, short = max(W, H), min(W, H)
    pad = max(0.05 * long, 24)
    least = min(short, max(0.28 * short, 320))
    groups = []
    for i, e in enumerate(extents):
        e = [max(0, e[0]), max(0, e[1]), min(W, e[2]), min(H, e[3])]
        for g in groups:
            u = [min(g[0][0], e[0]), min(g[0][1], e[1]), max(g[0][2], e[2]), max(g[0][3], e[3])]
            if u[2] - u[0] + 2 * pad <= 0.3 * W + least and u[3] - u[1] + 2 * pad <= 0.3 * H + least:
                g[0] = u
                g[1].append(i)
                break
        else:
            groups.append([e, [i]])
    out = []
    for e, members in groups:
        x0, y0, x1, y1 = e[0] - pad, e[1] - pad, e[2] + pad, e[3] + pad
        side = max(x1 - x0, y1 - y0, least)
        w, h = min(W, max(x1 - x0, side * 0.75, least)), min(H, max(y1 - y0, side * 0.75, least))
        cx, cy = (e[0] + e[2]) / 2, (e[1] + e[3]) / 2
        x0 = min(max(0, cx - w / 2), W - w)
        y0 = min(max(0, cy - h / 2), H - h)
        out.append(((round(x0), round(y0), round(x0 + w), round(y0 + h)), members))
    return out


def _save_jpeg(im, out, max_bytes=None, quality=88):
    """Saved as JPEG with no EXIF; made smaller, a step at a time, only if it would be over max_bytes."""
    from PIL import Image

    while True:
        buf = io.BytesIO()
        im.save(buf, format="JPEG", quality=quality, optimize=True)
        if not max_bytes or buf.tell() <= max_bytes or max(im.size) < 640:
            break
        im = im.resize((max(1, round(im.width * 0.85)), max(1, round(im.height * 0.85))), Image.Resampling.LANCZOS)
    with open(out, "wb") as f:
        f.write(buf.getvalue())
    return im.size


def mark_photo(req):
    """A photo (upright, from its EXIF turn) with req["marks"] drawn on it, saved as JPEG with no EXIF at req["out"].
    longest: the whole picture's long side at most (none: the photo's own size). rulers: the bot's copy, with rulers
    in its margins. closeups: up to three paths for close-ups at full sharpness round the marks (rulers too), marks
    close together sharing one. Returns the picture's size, the photo's upright size, each close-up's region (fractions)
    and marks, and the marks left without one. Each mark: shape (circle at + size, box, arrow from + to, pin at, label
    at), label words, colour; pins carry their number n."""
    from PIL import Image

    im = _open_image(req["src"]).convert("RGB")
    W, H = im.size
    base = im.convert("RGBA")
    marker = _Marker(base)
    extents = [marker.mark(m) for m in req["marks"]]
    marked = base.convert("RGB")
    longest = req.get("longest")
    if req.get("rulers"):
        whole = _ruled(marked, (0, 0, W, H), W, H, int(longest or 1568))
    elif longest and max(W, H) > int(longest):
        k = int(longest) / max(W, H)
        whole = marked.resize((max(1, round(W * k)), max(1, round(H * k))), Image.Resampling.LANCZOS)
    else:
        whole = marked
    w, h = _save_jpeg(whole, req["out"], req.get("max_bytes"), int(req.get("quality") or 88))
    reply = {"w": w, "h": h, "photo": [W, H], "closeups": [], "without": []}
    outs = list(req.get("closeups") or [])[:3]
    if outs:
        groups = _mark_groups(extents, W, H)
        for out, (region, members) in zip(outs, groups):
            pic = _ruled(marked.crop(region), region, W, H, 1024, least=768)
            pic.save(out, format="JPEG", quality=88)
            reply["closeups"].append({"out": out, "box": [region[0] / W, region[1] / H, region[2] / W, region[3] / H], "marks": members, "w": pic.width, "h": pic.height})
        reply["without"] = sorted(i for _, members in groups[len(outs):] for i in members)
    return reply


def serve():
    """Long-lived worker for the gateway: one JSON request per line on stdin, one JSON reply per line on stdout.
    {"id", "op": "render", "pdf", "page", "box", "out", "width"} -> {"id", "ok": true, "w", "h", "dpi"}
    Any failure is a reply with ok false and an error; the worker keeps going."""
    from collections import OrderedDict

    docs = OrderedDict()  # the 8 most recently used PDFs stay open

    def open_doc(path):
        st = os.stat(path)
        version = (st.st_mtime_ns, st.st_ctime_ns, st.st_size, st.st_ino)
        if path in docs:
            old_version, d = docs[path]
            if old_version == version:
                docs.move_to_end(path)
                return d
            docs.pop(path)[1].close()
        d = pymupdf.open(path)
        docs[path] = (version, d)
        while len(docs) > 8:
            docs.popitem(last=False)[1][1].close()
        return d

    while True:
        line = sys.stdin.readline()
        if not line:
            break
        line = line.strip()
        if not line:
            continue
        rid = None
        try:
            req = json.loads(line)
            rid = req.get("id")
            if req.get("op") == "render":
                out = render_region(open_doc(req["pdf"]), int(req["page"]), req["box"], req["out"], req["width"])
                reply = {"id": rid, "ok": True, **out}
            elif req.get("op") == "extract":
                reply = {"id": rid, "ok": True, **extract(req["path"], req["kind"])}
            elif req.get("op") == "image":
                reply = {"id": rid, "ok": True, **image_for_screen(req["src"], req["out"], int(req["width"]))}
            elif req.get("op") == "image_crop":
                reply = {"id": rid, "ok": True, **image_crop(req["src"], req["out"], req["box"])}
            elif req.get("op") == "mark_photo":
                reply = {"id": rid, "ok": True, **mark_photo(req)}
            elif req.get("op") == "size":
                r = open_doc(req["pdf"])[int(req["page"])].rect
                reply = {"id": rid, "ok": True, "w": r.width, "h": r.height}
            elif req.get("op") == "jpeg":
                out = render_jpeg(open_doc(req["pdf"]), int(req["page"]), req["box"], req["out"], req["width"], req.get("quality", 82))
                reply = {"id": rid, "ok": True, **out}
            elif req.get("op") == "tap_pdf":
                reply = {"id": rid, "ok": True, **tap_pdf(req["spec"])}
            elif req.get("op") == "ping":
                reply = {"id": rid, "ok": True}
            else:
                reply = {"id": rid, "ok": False, "error": f"unknown op {req.get('op')!r}"}
        except Exception as e:  # noqa: BLE001 - a bad request must never stop the worker
            reply = {"id": rid, "ok": False, "error": f"{type(e).__name__}: {e}"}
        sys.stdout.write(json.dumps(reply) + chr(10))
        sys.stdout.flush()


if __name__ == "__main__":
    a = sys.argv
    if len(a) >= 2 and a[1] == "serve":
        serve()
    elif len(a) >= 3 and a[1] == "ref_index":
        ref_index(a[2])
    elif len(a) == 3 and a[1] == "check":
        check(a[2])
    elif len(a) >= 4 and a[1] == "ingest":
        ingest(a[2], a[3])
    elif len(a) >= 9 and a[1] == "crop":
        crop(a[2], int(a[3]), *map(float, a[4:8]), a[8], int(a[9]) if len(a) > 9 else 1568)
    else:
        print(__doc__)
        sys.exit(2)
