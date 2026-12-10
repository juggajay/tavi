import { setPdf } from "../drawings/pdf.js";
import { type Box, type Prim, type Sheet, type Text, textBox, textWidth } from "../shared/drawing/prims.js";
import type { CutList } from "./cut-list.js";

// A4 portrait. All sizes, margins and gaps are paper millimetres.
export const LABEL_STOCK = {
  small: { width: 63, height: 38, columns: 3, rows: 7, left: 8, top: 15.5, gapX: 2.5, gapY: 0 },
  medium: { width: 99, height: 38, columns: 2, rows: 7, left: 4.5, top: 15.5, gapX: 3, gapY: 0 },
  large: { width: 99, height: 68, columns: 2, rows: 4, left: 4.5, top: 12.5, gapX: 3, gapY: 0 },
} as const;
export type LabelSize = keyof typeof LABEL_STOCK;
function shorten(value: string, width: number, height: number, bold = false) {
  const s = value.toUpperCase().replace(/[^\x20-\x7e×]/g, " ");
  if (textWidth(s, height, bold) <= width) return s;
  let end = s;
  while (end && textWidth(`${end}...`, height, bold) > width) end = end.slice(0, -1);
  return `${end}...`;
}
export function labelPages(list: CutList, size: LabelSize, date: string) {
  const stock = LABEL_STOCK[size], perPage = stock.columns * stock.rows;
  // (one for every piece cut; not for the dowels the joints added, bought ready made)
  const labels = list.rows.flatMap(r => r.made ? [] : Array.from({ length: r.quantity }, (_, n) => ({ row: r, n: n + 1 })));
  const pages: { sheet: Sheet; labels: { box: Box; texts: Text[] }[] }[] = [];
  labels.forEach(({ row, n }, index) => {
    const pageIndex = Math.floor(index / perPage), cell = index % perPage;
    const page = pages[pageIndex] ?? (pages[pageIndex] = { sheet: { prims: [], meta: { number: "", revision: "", sheet: pageIndex + 1, of: Math.ceil(labels.length / perPage), title: list.title, scaleText: "1:1", views: [], dims: [], markers: [], balloons: [], fields: {}, revisions: [], notes: [] } }, labels: [] });
    const x = stock.left + (cell % stock.columns) * (stock.width + stock.gapX), y = 297 - stock.top - (Math.floor(cell / stock.columns) + 1) * stock.height - Math.floor(cell / stock.columns) * stock.gapY;
    const box: Box = [x, y, x + stock.width, y + stock.height], texts: Text[] = [];
    const text = (s: string, px: number, py: number, h: number, width: number, bold = false) => {
      const t: Text = { t: "text", at: [x + px, y + py], s: shorten(s, width, h, bold), h, anchor: "start", base: "baseline", bold, layer: "NOTES" };
      const b = textBox(t);
      if (b[0] < box[0] || b[1] < box[1] || b[2] > box[2] || b[3] > box[3]) throw new Error("Label text does not fit its label.");
      texts.push(t); page.sheet.prims.push(t);
    };
    const top = stock.height - 8;
    text(row.mark, 3, top, 5, stock.width - 29, true);
    text(`${n} of ${row.quantity}`, stock.width - 24, top + 1, 2.2, 21);
    text(row.name, 3, top - 6, 2.3, stock.width - 6, true);
    const sizeLine = `${row.thickness} × ${row.width} × ${row.length} MM`;
    const twoLines = textWidth(sizeLine, 2.1) > stock.width - 6;
    text(twoLines ? `${row.thickness} × ${row.width}` : sizeLine, 3, top - 11, 2.1, stock.width - 6);
    if (twoLines) text(`× ${row.length} MM`, 3, top - 15, 2.1, stock.width - 6);
    text(row.material, 3, top - (twoLines ? 19 : 16), 2.2, stock.width - 18);
    text(list.title, 3, 6, 2.1, stock.width - 6);
    text(date, 3, 2, 2.1, stock.width - 6);
    const grain = row.grains[(n - 1) % row.grains.length];
    if (grain !== "none") {
      const cx = x + stock.width - 9, cy = y + top - (twoLines ? 18 : 15);
      const vertical = grain === "width";
      const a: [number, number] = [cx - (vertical ? 0 : 4), cy - (vertical ? 3 : 0)], b: [number, number] = [cx + (vertical ? 0 : 4), cy + (vertical ? 3 : 0)];
      const line = (a: [number, number], b: [number, number]): Prim => ({ t: "line", a, b, w: 0.3, layer: "NOTES" });
      if (grain === "thickness") page.sheet.prims.push({ t: "circle", c: [cx, cy], r: 2, w: 0.3, layer: "NOTES" }, { t: "circle", c: [cx, cy], r: 0.4, w: 0.3, layer: "NOTES", fill: true });
      else page.sheet.prims.push(line(a, b), line(b, [b[0] - (vertical ? 1 : 2), b[1] - (vertical ? 2 : 1)]), line(b, [b[0] + (vertical ? 1 : -2), b[1] + (vertical ? -2 : 1)]));
    }
    page.labels.push({ box, texts });
  });
  return pages;
}
export function labelsPdf(list: CutList, size: LabelSize, date: string): Uint8Array {
  const pages = labelPages(list, size, date);
  const bytes = Buffer.from(setPdf(pages.map(p => p.sheet), { title: `${list.title} labels`, date: new Date(`${date}T00:00:00Z`) }));
  // The existing writer has a fixed A3 page. Narrow its page boxes to A4 without
  // moving a single object or changing any cross-reference byte offset.
  const source = bytes.toString("latin1");
  const pattern = /\/MediaBox \[0 0 [\d.]+ [\d.]+\]/g;
  for (const match of source.matchAll(pattern)) {
    const value = "/MediaBox [0 0 595.276 841.89]";
    if (value.length > match[0].length) throw new Error("The PDF page box cannot be narrowed safely.");
    bytes.write(value.padEnd(match[0].length), match.index!, "latin1");
  }
  return bytes;
}
