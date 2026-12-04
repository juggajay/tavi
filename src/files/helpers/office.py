"""Write Office files from a bounded app spec, without running file content."""
import datetime
import json
import os
import re
import sys
import zipfile
from lxml import etree

FUNCTIONS = {"SUM", "AVERAGE", "MIN", "MAX", "ROUND", "IF", "COUNT", "COUNTA"}
NS = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
PLACE = re.compile(r"\{\{([A-Za-z][A-Za-z0-9_]{0,63})\}\}")


def words(value):
    text = str(value)
    if len(text) > 12000 or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", text):
        raise ValueError("Use plain text without control characters.")
    return text


def cell_text(value):
    text = words(value)
    # Only "=" starts a formula in a workbook cell written as text; a dash, a plus or an at sign begin ordinary notes
    # and phone numbers and stay plain text.
    if text.lstrip().startswith("=") or re.search(r"(?:[A-Za-z][A-Za-z0-9+.-]*://|mailto:|www\.)", text):
        raise ValueError("Links and command-like cell text are not allowed; give formulas as formulas.")
    return text


def formula(value, titles):
    from openpyxl.formula.tokenizer import Tokenizer
    from openpyxl.utils.cell import range_boundaries
    if not isinstance(value, str) or not value.startswith("=") or len(value) > 1000:
        raise ValueError("Give a formula beginning with an equals sign.")
    if re.search(r"[\[\]\\|@{};\r\n]", value):
        raise ValueError("Outside references and commands are not allowed.")
    tokens = Tokenizer(value).items
    if not tokens:
        raise ValueError("Give a formula with cells or numbers.")
    depth = 0
    for t in tokens:
        if t.type in ("FUNC", "PAREN"):
            depth += 1 if t.subtype == "OPEN" else -1
            if depth < 0:
                raise ValueError("The formula's brackets do not match.")
        if t.type == "FUNC":
            if t.subtype == "OPEN" and t.value[:-1].upper() not in FUNCTIONS:
                raise ValueError("That formula function is not allowed.")
        elif t.type == "OPERAND":
            if t.subtype == "RANGE":
                ref = t.value
                if "!" in ref:
                    title, ref = ref.rsplit("!", 1)
                    title = title.strip("'").replace("''", "'")
                    if title not in titles:
                        raise ValueError("A formula must point to a sheet in this workbook.")
                if not re.fullmatch(r"\$?[A-Za-z]{1,3}\$?[1-9][0-9]{0,6}(?::\$?[A-Za-z]{1,3}\$?[1-9][0-9]{0,6})?", ref):
                    raise ValueError("Use cell addresses in formulas.")
                a, b, c, d = range_boundaries(ref)
                if max(a, c) > 16384 or max(b, d) > 1048576:
                    raise ValueError("That cell address is outside the sheet.")
            elif t.subtype not in ("NUMBER", "LOGICAL", "TEXT"):
                raise ValueError("That formula value is not allowed.")
            elif t.subtype == "TEXT" and re.search(r":|!|//|www\.", t.value, re.I):
                raise ValueError("Links are not allowed in cells.")
        elif t.type == "OPERATOR-INFIX":
            if t.value not in ("+", "-", "*", "/", "=", "<>", "<", ">", "<=", ">="):
                raise ValueError("Use the four sums or a comparison in formulas.")
        elif t.type == "OPERATOR-PREFIX":
            if t.value not in ("+", "-"):
                raise ValueError("That formula sign is not allowed.")
        elif t.type not in ("PAREN", "SEP", "WHITE-SPACE") or (t.type == "SEP" and t.subtype != "ARG"):
            raise ValueError("That formula shape is not allowed.")
    if depth:
        raise ValueError("The formula's brackets do not match.")
    return value


def workbook(s):
    import openpyxl
    from openpyxl.styles import Font, PatternFill, Alignment
    from openpyxl.utils import get_column_letter
    from openpyxl.workbook.properties import CalcProperties
    titles = [sheet["name"] for sheet in s["sheets"]]
    if len({title.lower() for title in titles}) != len(titles):
        raise ValueError("Each sheet needs its own name.")
    wb = openpyxl.Workbook()
    wb.remove(wb.active)
    formats = {"words": "@", "number": "0.00", "money": '#,##0.00;[Red]-#,##0.00', "date": "yyyy-mm-dd", "percentage": "0.0%"}
    for sheet in s["sheets"]:
        ws = wb.create_sheet(sheet["name"])
        cols = sheet["columns"]
        ws.append([cell_text(sheet["title"])])
        if len(cols) > 1:
            ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=len(cols))
        ws.append([cell_text(c["name"]) for c in cols])
        for row in sheet["rows"]:
            if len(row) != len(cols):
                raise ValueError("Each row must have one cell for every column.")
            for col, value in enumerate(row, 1):
                cell = ws.cell(ws.max_row + 1, col) if col == 1 else ws.cell(ws.max_row, col)
                kind = cols[col-1]["kind"]
                if isinstance(value, dict):
                    cell.value = formula(value["formula"], titles)
                elif value is None:
                    cell.value = None
                elif isinstance(value, str):
                    text = cell_text(value)
                    if kind == "date":
                        cell.value = datetime.date.fromisoformat(text)
                    elif kind != "words":
                        raise ValueError("Give a number for a number, money or percentage column.")
                    else:
                        cell.value = text
                elif kind in ("words", "date"):
                    raise ValueError("Give words or a date for that column.")
                else:
                    cell.value = value
                cell.number_format = formats[kind]
                cell.alignment = Alignment(vertical="top", wrap_text=kind == "words")
        for row in ws.iter_rows(min_row=1, max_row=2):
            for cell in row:
                cell.font = Font(bold=True, color="FFFFFF")
                cell.fill = PatternFill("solid", fgColor="244C60")
        for i, col in enumerate(cols, 1):
            ws.column_dimensions[get_column_letter(i)].width = min(52, max(14, len(col["name"])+3, max((len(str(r[i-1]))+2 for r in sheet["rows"] if not isinstance(r[i-1], dict)), default=0)))
        ws.freeze_panes = "A3"
        ws.auto_filter.ref = f"A2:{get_column_letter(len(cols))}{ws.max_row}"
        ws.print_title_rows = "1:2"
        ws.print_area = f"A1:{get_column_letter(len(cols))}{ws.max_row}"
        ws.sheet_properties.pageSetUpPr.fitToPage = True
        ws.page_setup.orientation = "landscape"
        ws.page_setup.paperSize = ws.PAPERSIZE_A4
        ws.page_setup.fitToWidth = 1
        ws.page_setup.fitToHeight = 0
    wb.calculation = CalcProperties(fullCalcOnLoad=True)
    wb.save(s["out"])
    wb.close()
    return {"ok": True}


def template(s):
    parser = etree.XMLParser(resolve_entities=False, no_network=True)
    with zipfile.ZipFile(s["template"]) as source:
        if sum(z.file_size for z in source.infolist()) > 80*1024*1024:
            raise ValueError("This template is too large when opened.")
        parts = {}
        places = set()
        for name in source.namelist():
            if re.fullmatch(r"word/(?:document|header[0-9]+|footer[0-9]+|footnotes|endnotes)\.xml", name):
                root = etree.fromstring(source.read(name), parser)
                paragraphs = root.xpath("//w:p", namespaces=NS)
                for p in paragraphs:
                    places.update(PLACE.findall("".join(p.xpath(".//w:t/text()", namespaces=NS))))
                parts[name] = (root, paragraphs)
        if s["op"] == "places":
            return {"places": sorted(places)}
        fills = s.get("fills", {})
        if set(fills) - places:
            raise ValueError("A place to fill was not found in the template.")
        changed = {}
        for name, (root, paragraphs) in parts.items():
            touched = False
            for p in paragraphs:
                nodes = p.xpath(".//w:t", namespaces=NS)
                text = "".join(n.text or "" for n in nodes)
                offsets, pos = [], 0
                for n in nodes:
                    offsets.append(pos)
                    pos += len(n.text or "")
                for match in reversed(list(PLACE.finditer(text))):
                    if match[1] not in fills:
                        continue
                    replacement = words(fills[match[1]])
                    start, end = match.span()
                    for i, node in enumerate(nodes):
                        a, b = offsets[i], offsets[i] + len(node.text or "")
                        if b <= start or a >= end:
                            continue
                        old = node.text or ""
                        node.text = old[:max(0, start-a)] + (replacement if a <= start < b else "") + old[max(0, end-a):]
                        node.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
                    touched = True
            if touched:
                changed[name] = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
        with zipfile.ZipFile(s["out"], "w") as target:
            for entry in source.infolist():
                target.writestr(entry, changed.get(entry.filename, source.read(entry.filename)))
        return {"ok": True, "places": sorted(places)}


def document(s):
    from docx import Document
    d = Document()
    d.core_properties.author = "Tavi"
    d.core_properties.last_modified_by = "Tavi"
    for block in s["blocks"]:
        kind = block["kind"]
        if kind == "heading":
            d.add_heading(words(block["text"]), level=block.get("level", 1))
        elif kind == "paragraph":
            d.add_paragraph(words(block["text"]))
        elif kind == "list":
            for item in block["items"]:
                d.add_paragraph(words(item), style="List Number" if block.get("numbered") else "List Bullet")
        elif kind == "table":
            rows = block["rows"]
            t = d.add_table(rows=0, cols=max(map(len, rows)))
            t.style = "Table Grid"
            for row in rows:
                cells = t.add_row().cells
                for cell, value in zip(cells, row):
                    cell.text = words(value)
    d.save(s["out"])
    return {"ok": True}


if __name__ == "__main__":
    try:
        with open(sys.argv[1], encoding="utf-8") as f:
            s = json.load(f)
        if s["op"] != "places":
            root, out = os.path.realpath(s["root"]), os.path.realpath(s["out"])
            if os.path.commonpath([root, out]) != root or os.path.dirname(out) != root or os.path.exists(out):
                raise ValueError("The result must be a new file in the made-files folder.")
        result = workbook(s) if s["op"] == "spreadsheet" else template(s) if s.get("template") else document(s)
        print(json.dumps(result))
    except (ValueError, KeyError) as e:
        print(json.dumps({"error": str(e)}))
