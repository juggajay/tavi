"""Read one page or draw a bounded part of it. Input is an app-written spec."""
import json
import sys
import fitz
from PIL import Image, ImageOps


def run(s):
    photo = s["kind"] == "image"
    if photo:
        with Image.open(s["path"]) as source:
            image = ImageOps.exif_transpose(source).convert("RGB")
        w, h = image.size
        doc = fitz.open()
        page = doc.new_page(width=w, height=h)
        import io
        stream = io.BytesIO()
        image.save(stream, format="PNG")
        page.insert_image(page.rect, stream=stream.getvalue())
    else:
        doc = fitz.open(s["path"])
        if doc.needs_pass:
            raise ValueError("This file is locked.")
    try:
        if s["op"] == "count":
            return {"pages": len(doc), "scans": 1 if photo else sum(not p.get_text().strip() for p in doc)}
        page = doc[s["page"] - 1]
        w, h = page.rect.width, page.rect.height
        if s["op"] == "region":
            x0, y0, x1, y1 = s["box"]
            if not (0 <= x0 < x1 <= 1 and 0 <= y0 < y1 <= 1):
                raise ValueError("Choose a box inside the page.")
            rect = fitz.Rect(x0*w, y0*h, x1*w, y1*h)
            scale = min(4, 1800 / max(rect.width, rect.height))
            page.get_pixmap(matrix=fitz.Matrix(scale, scale), clip=rect, alpha=False).save(s["out"])
            return {"page": s["page"], "box": s["box"]}
        text = "" if photo else page.get_text().strip()
        scanned = not text
        result = {"page": s["page"], "scan": scanned, "text": text, "lines": [], "tables": []}
        if scanned:
            scale = min(3, 4096 / max(w, h))
            pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
            pix.save(s["out"])
            result.update({"width": pix.width, "height": pix.height, "picture": s["out"]})
        else:
            def box(rect):
                r = fitz.Rect(rect) * page.rotation_matrix
                return [r[0]/w, r[1]/h, r[2]/w, r[3]/h]
            for block in page.get_text("dict")["blocks"]:
                for line in block.get("lines", []):
                    result["lines"].append({"text": "".join(span["text"] for span in line["spans"]), "box": box(line["bbox"])})
            for i, table in enumerate(page.find_tables().tables):
                result["tables"].append({"table": i+1, "box": box(table.bbox), "rows": table.extract()})
        return result
    finally:
        doc.close()


if __name__ == "__main__":
    with open(sys.argv[1], encoding="utf-8") as f:
        spec = json.load(f)
    print(json.dumps(run(spec), ensure_ascii=True))
