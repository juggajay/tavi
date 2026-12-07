# Reads one Excel workbook for the food data set-up: every sheet's rows as they are, written to a JSON file for the
# TypeScript converter (src/eating/reference-build.ts) to map. Only ever reads: openpyxl runs no macros, follows no links.
#   python -I sheets.py <workbook.xlsx> <out.json>
import json
import sys

MAX_ROWS, MAX_COLS = 50000, 400


def cell(v):
    if v is None:
        return None
    if isinstance(v, bool):
        return int(v)
    if isinstance(v, (int, float)):
        return v
    if hasattr(v, "isoformat"):
        return v.isoformat()
    return str(v)


def main(path, out):
    import openpyxl

    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    sheets = []
    for ws in wb.worksheets:
        rows = []
        for r, row in enumerate(ws.iter_rows(values_only=True)):
            if r >= MAX_ROWS:
                break
            cells = [cell(v) for v in row[:MAX_COLS]]
            while cells and cells[-1] is None:
                cells.pop()
            rows.append(cells)
        while rows and not rows[-1]:
            rows.pop()
        sheets.append({"name": ws.title, "rows": rows})
    wb.close()
    with open(out, "w", encoding="utf-8") as fh:
        json.dump({"sheets": sheets}, fh, ensure_ascii=False)
    print(json.dumps({"sheets": [{"name": s["name"], "rows": len(s["rows"])} for s in sheets]}))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
