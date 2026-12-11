// The scoring checklist's code checks (Stage 12, plan section B, A1 to A16; 12.10 added A17 to A21), run on a finished
// set. Each returns pass or fail with the reasons, so a test can show exactly what's wrong and on which sheet. B1 to B12
// are judged by eye.
import { AREA, COL_X, FRAME, type DrawingSet, gaHiddenLengths } from "./sheets.js";
import { type Box, type DxfFile, PAGE, type Prim, type Text, arcBox, segHitsBox, textBox } from "./prims.js";
import { BIG_SCALE, SCALES, TITLE_LINE_STEP } from "./render.js";
import { jointMust, looseInsert } from "./joints.js";

/** plain: the check in plain words, when it is not the usual wording for its id (a frame check said of another kind of frame). */
export type Check = { id: string; ok: boolean; why: string[]; plain?: string };

/**
 * The checks a piece's set must pass before it's issued: its numbers. A chain that doesn't add up (or a size given
 * twice), a size that starts on nothing, a schedule size that isn't the model's, a joint detail's size that isn't the
 * model's. A set that fails one isn't issued; the assistant is told why in plain words.
 */
export const ISSUE_CHECKS = ["A8", "A9", "A13", "A23"];
const ISSUE_WORDS: Record<string, string> = {
  A8: "a chain of sizes doesn't add up to its overall, or a size is given twice",
  A9: "a size doesn't start on a line of the drawing",
  A13: "a size in the parts schedule isn't the model's",
  A23: "a size on a joint detail isn't the model's",
};
/** A set refused before it was issued: its message is plain words, for the assistant to pass on. */
export class ChecksFailed extends Error {
  override name = "ChecksFailed";
}
/** The failed issue checks in plain words, with the first instance of each. */
export const issueFailures = (cs: Check[]) => cs.filter((c) => !c.ok).map((c) => `${ISSUE_WORDS[c.id] ?? `check ${c.id} failed`}${c.why[0] ? ` (${c.why[0]})` : ""}`).join("; ");

const raw = (t: Text): Box => {
  const b = textBox(t);
  return [b[0] + 0.4, b[1] + 0.4, b[2] - 0.4, b[3] - 0.4];
};
const overlap = (a: Box, b: Box, by = 0.25) => Math.min(a[2], b[2]) - Math.max(a[0], b[0]) > by && Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > by;
const lineSegs = (p: Prim): [[number, number], [number, number]][] => {
  if (p.t === "line") return [[p.a, p.b]];
  if (p.t === "poly" && !p.fill) {
    const out: [[number, number], [number, number]][] = [];
    for (let i = 0; i + 1 < p.pts.length + (p.closed ? 1 : 0); i++) out.push([p.pts[i], p.pts[(i + 1) % p.pts.length]]);
    return out;
  }
  return [];
};

/** A view's title is drawn: on one line, or run onto several (one left edge, a line's step apart, read top down). */
function titleDrawn(texts: Text[], title: string): boolean {
  if (texts.some((t) => t.s === title)) return true;
  const lines = texts.filter((t) => t.role === "title" && t.bold && t.layer !== "SYMBOLS");
  for (const first of lines) {
    let s = first.s,
      cur = first;
    while (s.length < title.length) {
      const next = lines.find((t) => Math.abs(t.at[0] - cur.at[0]) < 1e-6 && Math.abs(cur.at[1] - TITLE_LINE_STEP - t.at[1]) < 1e-6);
      if (!next) break;
      s = `${s} ${next.s}`;
      cur = next;
    }
    if (s === title) return true;
  }
  return false;
}

/** files: the set's PDF bytes, and its DXF files already read (dxf.ts readDxf), when they have been written. */
export function checkSet(set: DrawingSet, files: { pdf?: Uint8Array; dxf?: DxfFile; partDxf?: { mark: number; dxf: DxfFile }[] } = {}, only?: string[]): Check[] {
  // (only: just these checks, as before issuing a set; all of them when not given)
  const want = (id: string) => !only || only.includes(id);
  const out: Check[] = [];
  const add = (id: string, why: string[]) => out.push({ id, ok: !why.length, why });
  const sheets = set.sheets;

  // A1: page size and all vector (from the PDF's own numbers)
  if (want("A1")) {
    const why: string[] = [];
    if (files.pdf) {
      const s = new TextDecoder("latin1").decode(files.pdf);
      const boxes = [...s.matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)].map((m) => [Number(m[1]), Number(m[2])]);
      if (boxes.length !== sheets.length) why.push(`${boxes.length} pages in the PDF for ${sheets.length} sheets`);
      for (const [w, h] of boxes) if (Math.abs((w * 25.4) / 72 - PAGE[0]) > 0.01 || Math.abs((h * 25.4) / 72 - PAGE[1]) > 0.01) why.push(`page ${((w * 25.4) / 72).toFixed(2)} x ${((h * 25.4) / 72).toFixed(2)} mm`);
      const images = [...s.matchAll(/\/Subtype \/Image/g)].length;
      const logo = /\/Logo \d+ 0 R/.test(s);
      if (images > (logo ? 2 : 0)) why.push(`${images} images (only a logo is allowed)`);
    } else {
      // no PDF yet: every primitive is a vector one, on the page
      for (const sh of sheets)
        for (const p of sh.prims) {
          // (a CAD engine's arc, step 6, whose centre may be far off its part: the box it runs through)
          const ab = p.t === "arc" && p.exact ? arcBox(p) : null;
          const pts = p.t === "line" ? [p.a, p.b] : p.t === "poly" ? p.pts : p.t === "text" ? [p.at] : ab ? [[ab[0], ab[1]] as [number, number], [ab[2], ab[3]] as [number, number]] : [p.c];
          if (pts.some((q) => q[0] < 0 || q[1] < 0 || q[0] > PAGE[0] || q[1] > PAGE[1])) {
            why.push(`sheet ${sh.meta.sheet}: something off the page`);
            break;
          }
        }
    }
    add("A1", why);
  }

  // A2: the same title block fields on every sheet
  if (want("A2")) {
    const why: string[] = [];
    // the company is the owner's to put on, or not (12.10): if it's there it's on every sheet
    const need = ["project", "client", "title", "number", "sheet", "scale", "size", "date", "drawn", "revision", "status"];
    for (const sh of sheets) {
      const texts = new Set(sh.prims.filter((p): p is Text => p.t === "text" && p.layer === "TITLE").map((p) => p.s));
      for (const f of need) if (!sh.meta.fields[f]) why.push(`sheet ${sh.meta.sheet}: no ${f}`);
      for (const [label, value] of [
        ["number", sh.meta.fields.number],
        ["revision", sh.meta.fields.revision],
        ["sheet", sh.meta.fields.sheet],
        ["scale", sh.meta.fields.scale],
        ["size", "A3"],
        ["status", sh.meta.fields.status],
        ["date", sh.meta.fields.date],
      ])
        if (!texts.has(value)) why.push(`sheet ${sh.meta.sheet}: ${label} "${value}" isn't in the title block`);
      for (const cap of ["CHECKED", "DRAWN", "PROJECT", "CLIENT", "DRAWING TITLE", "DRAWING NO."]) if (!texts.has(cap)) why.push(`sheet ${sh.meta.sheet}: no "${cap}" box`);
      if (sh.meta.fields.company && !sh.prims.some((p) => p.t === "text" && p.layer === "TITLE" && p.s === sh.meta.fields.company.toUpperCase())) why.push(`sheet ${sh.meta.sheet}: company name missing`);
    }
    const keys = sheets.map((s) => JSON.stringify({ ...s.meta.fields, sheet: "", title: "", scale: "" }));
    if (new Set(keys).size > 1) why.push("title block fields differ between sheets");
    add("A2", why);
  }

  // A3: a revision table, its last row the title block's revision
  if (want("A3")) {
    const why: string[] = [];
    for (const sh of sheets) {
      if (!sh.prims.some((p) => p.t === "text" && p.s === "REVISIONS")) why.push(`sheet ${sh.meta.sheet}: no revision table`);
      const last = sh.meta.revisions[sh.meta.revisions.length - 1];
      if (!last || last.rev !== sh.meta.revision) why.push(`sheet ${sh.meta.sheet}: last revision row ${last?.rev ?? "none"} vs title block ${sh.meta.revision}`);
    }
    add("A3", why);
  }

  // A4: every view titled, identified, at a standard scale
  if (want("A4")) {
    const why: string[] = [];
    for (const sh of sheets)
      for (const v of sh.meta.views) {
        if (![...SCALES, BIG_SCALE].includes(v.scale)) why.push(`sheet ${sh.meta.sheet} view ${v.id}: scale 1:${v.scale}`);
        // a view in a joint detail (19.2): its caption under it, and the detail's bubble, title and scale under the group
        if (v.group) {
          const texts = sh.prims.filter((p): p is Text => p.t === "text");
          if (!texts.some((t) => t.view === v.id && t.s.endsWith(v.title))) why.push(`sheet ${sh.meta.sheet} view ${v.id}: caption "${v.title}" not drawn`);
          if (!texts.some((t) => (t.view === v.group && t.s === `SCALE 1:${v.scale}`) || (t.view === v.id && t.s.endsWith(`SCALE 1:${v.scale}`)))) why.push(`sheet ${sh.meta.sheet} view ${v.id}: detail ${v.group}'s scale not written`);
          if (!texts.some((t) => t.view === v.group && t.layer === "SYMBOLS" && t.s === v.group)) why.push(`sheet ${sh.meta.sheet} view ${v.id}: no bubble for detail ${v.group}`);
          continue;
        }
        if (!v.title) {
          // a part's views in projection share its title
          if (!v.aligned?.length) why.push(`sheet ${sh.meta.sheet} view ${v.id}: no title`);
          continue;
        }
        const texts = sh.prims.filter((p): p is Text => p.t === "text" && p.view === v.id);
        if (!titleDrawn(texts, v.title)) why.push(`sheet ${sh.meta.sheet} view ${v.id}: title "${v.title}" not drawn`);
        if (!texts.some((t) => t.s.startsWith(`SCALE 1:${v.scale}`))) why.push(`sheet ${sh.meta.sheet} view ${v.id}: scale not written under it`);
        if (!texts.some((t) => t.role === "title" && t.layer === "SYMBOLS")) why.push(`sheet ${sh.meta.sheet} view ${v.id}: no identifier bubble`);
      }
    add("A4", why);
  }

  // A5: every section marker has its view, every section view a marker
  if (want("A5")) {
    const why: string[] = [];
    const marked = new Set(sheets.flatMap((s) => s.meta.markers.map((m) => m.letter)));
    // (a joint detail is one view group, lettered: 19.2)
    const views = new Set(sheets.flatMap((s) => s.meta.views.flatMap((v) => (v.kind === "section" ? [v.id] : v.group ? [v.group] : []))));
    for (const m of marked) if (!views.has(m)) why.push(`marker ${m} has no section view`);
    for (const v of views) if (!marked.has(v)) why.push(`section ${v} isn't marked anywhere`);
    // (and not G: the general arrangement's views are G1 to G4, so a detail G's views would share their names)
    for (const l of [...marked, ...views]) if (/[GIOQ]/.test(l)) why.push(`letter ${l} is one of G, I, O, Q`);
    add("A5", why);
  }

  // A6: no text on text; no text across a visible line (a dimension's own line excepted)
  if (want("A6")) {
    const why: string[] = [];
    for (const sh of sheets) {
      const texts = sh.prims.filter((p): p is Text => p.t === "text");
      const boxes = texts.map(raw);
      for (let i = 0; i < texts.length; i++)
        for (let j = i + 1; j < texts.length; j++)
          if (overlap(boxes[i], boxes[j])) {
            // a balloon's or bubble's number sits inside its own circle with nothing else; the same text twice is a fault
            why.push(`sheet ${sh.meta.sheet}: "${texts[i].s}" on "${texts[j].s}"`);
          }
      const lines = sh.prims.filter((p) => (p.t === "line" || p.t === "poly") && p.layer !== "HATCH" && !(p.t === "poly" && p.fill));
      for (let i = 0; i < texts.length; i++) {
        const t = texts[i],
          b = boxes[i];
        for (const l of lines) {
          // a dimension's value sits on its own chain's lines; a table's and the title block's text sits in its cells
          if (t.role === "dim" && l.layer === "DIMS") continue;
          if ((t.layer === "TITLE" || t.layer === "TABLES") && (l.layer === "TITLE" || l.layer === "TABLES" || l.layer === "BORDER")) {
            if (lineSegs(l).some(([a, c]) => segHitsBox(a, c, [b[0] + 0.3, b[1] + 0.3, b[2] - 0.3, b[3] - 0.3]))) why.push(`sheet ${sh.meta.sheet}: "${t.s}" crosses ${aLine(l.layer)}`);
            continue;
          }
          if (lineSegs(l).some(([a, c]) => segHitsBox(a, c, b))) {
            why.push(`sheet ${sh.meta.sheet}: "${t.s}" crosses ${aLine(l.layer)}`);
            break;
          }
        }
        // a view's title never sits inside another view (in the empty middle of a frame, say)
        if (t.role === "title")
          for (const v of sh.meta.views) if (v.id !== t.view && overlap(b, v.box)) why.push(`sheet ${sh.meta.sheet}: "${t.s}" is inside view ${v.id}`);
      }
    }
    add("A6", [...new Set(why)]);
  }

  // A7: dimension lines don't overlap each other, and don't cross the object they're on
  if (want("A7")) {
    const why: string[] = [];
    for (const sh of sheets) {
      const dims = sh.meta.dims;
      const lines = [...new Map(dims.map((d) => [`${d.chain}`, d])).values()].map((d) => ({ d, a: d.line[0], b: d.line[1] }));
      for (let i = 0; i < dims.length; i++)
        for (let j = i + 1; j < dims.length; j++) {
          const a = dims[i],
            b = dims[j];
          if (a.chain === b.chain) continue;
          const ha = Math.abs(a.line[0][1] - a.line[1][1]) < 1e-6,
            hb = Math.abs(b.line[0][1] - b.line[1][1]) < 1e-6;
          if (ha !== hb) continue;
          const i0 = ha ? 0 : 1,
            j0 = ha ? 1 : 0;
          if (Math.abs(a.line[0][j0] - b.line[0][j0]) > 0.3) continue;
          const lo = Math.max(Math.min(a.line[0][i0], a.line[1][i0]), Math.min(b.line[0][i0], b.line[1][i0])),
            hi = Math.min(Math.max(a.line[0][i0], a.line[1][i0]), Math.max(b.line[0][i0], b.line[1][i0]));
          if (hi - lo > 0.3) why.push(`sheet ${sh.meta.sheet}: dimensions ${mmv(a.value)} and ${mmv(b.value)} on the same line`);
        }
      for (const { d, a, b } of lines) {
        const v = sh.meta.views.find((x) => x.id === d.view);
        if (!v) continue;
        const inner: Box = [v.box[0] + 0.5, v.box[1] + 0.5, v.box[2] - 0.5, v.box[3] - 0.5];
        if (segHitsBox(a, b, inner)) why.push(`sheet ${sh.meta.sheet} view ${v.id}: a dimension line crosses the drawing`);
      }
    }
    add("A7", why);
  }

  // A8: chains add up to their overall; no size given twice (references in brackets aside)
  if (want("A8")) {
    const why: string[] = [];
    const seen = new Map<string, string>();
    for (const sh of sheets) {
      const chains = new Map<string, number>();
      for (const d of sh.meta.dims) {
        if (d.chain) chains.set(d.chain, (chains.get(d.chain) ?? 0) + d.value);
        if (d.ref) continue;
        const where = `sheet ${sh.meta.sheet} view ${d.view}`;
        if (seen.has(d.key)) why.push(`${mmv(d.value)} given twice: ${seen.get(d.key)} and ${where} (${d.key})`);
        else seen.set(d.key, where);
      }
      for (const [c, sum] of chains) {
        const m = /=([\d.]+)$/.exec(c);
        if (!m || c.includes("~partial")) continue;
        if (Math.abs(sum - Number(m[1])) > 0.05) why.push(`sheet ${sh.meta.sheet}: chain ${c} adds to ${sum}, not ${m[1]}`);
      }
    }
    add("A8", why);
  }

  // A9: no dimension starts from a hidden line: each extension line's foot is on visible linework or a centre line
  if (want("A9")) {
    const why: string[] = [];
    for (const sh of sheets) {
      for (const d of sh.meta.dims) {
        const lines = sh.prims.filter((p) => p.view === d.view && (p.layer === "OUTLINE" || p.layer === "CUT" || p.layer === "CENTRE"));
        for (const f of d.feet) {
          const on = lines.some((p) => {
            if (p.t === "circle" || p.t === "arc") return Math.abs(Math.hypot(f[0] - p.c[0], f[1] - p.c[1]) - p.r) < 0.15;
            return lineSegs(p).some(([a, b]) => distToSeg(f, a, b) < 0.15);
          });
          if (!on) {
            const hidden = sh.prims.some((p) => p.view === d.view && p.layer === "HIDDEN" && lineSegs(p).some(([a, b]) => distToSeg(f, a, b) < 0.15));
            why.push(`sheet ${sh.meta.sheet} view ${d.view}: ${mmv(d.value)} starts ${hidden ? "on a hidden line" : "on nothing"} at ${f.map((x) => x.toFixed(1))}`);
          }
        }
      }
    }
    add("A9", [...new Set(why)]);
  }

  // A10: text at least 2.5 high; four heights at most
  if (want("A10")) {
    const why: string[] = [];
    const hs = new Set<number>();
    for (const sh of sheets)
      for (const p of sh.prims)
        if (p.t === "text") {
          hs.add(p.h);
          if (p.h < 2.5 - 1e-9) why.push(`sheet ${sh.meta.sheet}: "${p.s}" is ${p.h} high`);
        }
    if (hs.size > 4) why.push(`${hs.size} text heights: ${[...hs].join(", ")}`);
    add("A10", why);
  }

  // A11: three line weights or more, none under 0.18; cut outlines the heaviest in their view
  if (want("A11")) {
    const why: string[] = [];
    for (const sh of sheets) {
      const ws = new Set<number>();
      for (const p of sh.prims) {
        if (p.t === "text" || ((p.t === "poly" || p.t === "circle") && p.fill)) continue;
        ws.add(p.w);
        if (p.w < 0.18 - 1e-9) why.push(`sheet ${sh.meta.sheet}: a ${p.layer.toLowerCase()} line ${p.w} thick`);
      }
      if (ws.size < 3) why.push(`sheet ${sh.meta.sheet}: only ${ws.size} line weights`);
      for (const v of sh.meta.views) {
        const ps = sh.prims.filter((p) => p.view === v.id && p.t !== "text" && !((p.t === "poly" || p.t === "circle") && p.fill));
        const cut = ps.filter((p) => p.layer === "CUT");
        if (!cut.length) continue;
        const cw = Math.max(...cut.map((p) => (p as { w: number }).w));
        const heavier = ps.filter((p) => (p as { w: number }).w > cw + 1e-9);
        if (heavier.length) why.push(`sheet ${sh.meta.sheet} view ${v.id}: ${heavier.length} lines heavier than the cut outline`);
      }
    }
    add("A11", [...new Set(why)]);
  }

  // A12: every part numbered, scheduled with the right count, ballooned once on the arrangement
  if (want("A12")) {
    const why: string[] = [];
    const schedule = sheets.find((s) => s.meta.schedule)?.meta.schedule ?? [];
    const live = set.built.parts.filter((p) => p.polys.length).length;
    // (the dowels a CAD engine's joints added, step 6, are rows of their own: each as many as the engine made)
    const total = schedule.filter((r) => !r.made).reduce((t, r) => t + r.qty, 0);
    if (total !== live) why.push(`schedule counts ${total} parts; the model has ${live}`);
    const made = set.cad?.made ?? [];
    for (const r of schedule.filter((x) => x.made)) if (!made.some((g) => g.mark === r.mark && g.qty === r.qty)) why.push(`row ${r.mark}: no ${r.qty} such parts made by the joints`);
    for (const g of made) if (!schedule.some((r) => r.made && r.mark === g.mark && r.qty === g.qty)) why.push(`${g.name}: ${g.qty} made by the joints, not in the schedule as that`);
    for (const mk of set.marks) {
      if (!schedule.some((r) => r.mark === mk.mark && r.qty === mk.qty)) why.push(`part ${mk.mark} (${mk.label}) not in the schedule as ${mk.qty}`);
      const n = sheets.flatMap((s) => s.meta.balloons).filter((b) => b.mark === mk.mark).length;
      // (a bought fixing may be numbered on its joint's detail instead, where it's called up, when the arrangement is full)
      const onDetail = sheets.some((s) => s.meta.views.some((v) => v.role === "apart" && v.ballooned?.includes(mk.mark)));
      // (and a loose piece let into a joint, a slip tenon hidden in its mitre: on that joint's detail, pulled apart)
      const fixing = (set.notDrawn ?? []).some((u) => u.mark === mk.mark && /BOUGHT FIXING/.test(u.note)) || set.joints.insts.some((j) => j.fixings.some((f) => f.mark === mk.mark && looseInsert(f)));
      if (n !== 1 && !(n === 0 && fixing && onDetail)) why.push(`part ${mk.mark} (${mk.label}) ballooned ${n} times`);
    }
    for (const p of set.parts) if (set.built.parts[p.index].polys.length && !p.mark) why.push(`${p.name} has no part number`);
    add("A12", why);
  }

  // A13: every part's material, thickness, width and length; scheduled lengths equal the model's
  if (want("A13")) {
    const why: string[] = [];
    const schedule = sheets.find((s) => s.meta.schedule)?.meta.schedule ?? [];
    for (const mk of set.marks) {
      const r = schedule.find((x) => x.mark === mk.mark);
      if (!r) continue;
      // what it's made of as the owner said it, or TBC where he couldn't say (12.10): never blank
      if (!r.material?.trim()) why.push(`part ${mk.mark}: no material`);
      for (const [k, v] of [
        ["thickness", r.T],
        ["width", r.W],
        ["length", r.L],
      ] as const)
        if (!(v > 0)) why.push(`part ${mk.mark}: no ${k}`);
      for (const pi of mk.parts) {
        // (drawn from a CAD engine's shapes, step 6: its finished size, tenons and all, is the one to match)
        const fin = set.cad?.finished.parts[pi];
        if (fin) {
          const want = [...fin.size].sort((a, b) => a - b);
          const mine = [r.T, r.W, r.L].sort((a, b) => a - b);
          if (want.some((v, i) => Math.abs(v - mine[i]) > 0.05)) why.push(`part ${mk.mark}: schedule ${mine.join(" x ")} vs finished ${want.map((v) => Math.round(v * 10) / 10).join(" x ")}`);
          continue;
        }
        const s = set.built.parts[pi].size;
        const sorted = [...s].sort((a, b) => a - b);
        const mine = [r.T, r.W, r.L].sort((a, b) => a - b);
        // (a part turned at an angle and sized as it sits in the model, a lattice layer cut square once turned: its size
        // there, the model's own box of it, is the one to match)
        const bb = set.built.parts[pi].bbox;
        const placed = [bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]].sort((a, b) => a - b);
        const off = (xs: number[]) => xs.some((v, i) => Math.abs(v - mine[i]) > 0.05);
        // (or a board at an angle in its own frame, a slip tenon drawn as a turned square: its size along its own faces)
        const faces = faceBox(set.built.parts[pi].polys);
        if (off(sorted) && off(placed) && (!faces || off(faces))) why.push(`part ${mk.mark}: schedule ${mine.join(" x ")} vs model ${sorted.map((v) => Math.round(v * 10) / 10).join(" x ")}`);
      }
    }
    add("A13", why);
  }

  // A14: the standing notes on every sheet
  if (want("A14")) {
    const why: string[] = [];
    const want: [string, RegExp][] = [
      ["do not scale", /DO NOT SCALE/],
      ["millimetres", /MILLIMETRES/],
      ["verify on site", /VERIFY .*ON SITE/],
      ["not a certification", /NOT A STRUCTURAL DESIGN OR CERTIFICATION/],
      ["projection", /THIRD ANGLE PROJECTION/],
    ];
    for (const sh of sheets) {
      const all = sh.prims.filter((p): p is Text => p.t === "text").map((p) => p.s).join(" ");
      for (const [name, re] of want) if (!re.test(all)) why.push(`sheet ${sh.meta.sheet}: no "${name}" note`);
      if (/\b(CERTIFIED|STRUCTURALLY ADEQUATE|COMPLIES WITH)\b/.test(all)) why.push(`sheet ${sh.meta.sheet}: claims certification`);
    }
    add("A14", why);
  }

  // A15: views in projection line up
  if (want("A15")) {
    const why: string[] = [];
    for (const sh of sheets) for (const v of sh.meta.views) for (const a of v.aligned ?? []) if (Math.abs(a.at - a.other) > 0.1) why.push(`sheet ${sh.meta.sheet}: view ${v.id} is ${Math.abs(a.at - a.other).toFixed(2)} out of line with ${a.with}`);
    add("A15", why);
  }

  // A16: the DXF reads back, has its layers, and a part measures the same as the model
  if (want("A16")) {
    const why: string[] = [];
    if (files.dxf) {
      const d = files.dxf;
      if (d.version !== "AC1009") why.push(`DXF version ${d.version}`);
      if (d.units !== 4) why.push("DXF units aren't millimetres");
      for (const l of ["OUTLINE", "HIDDEN", "DIMS", "CENTRE"]) if (!d.layers.includes(l)) why.push(`DXF has no ${l} layer`);
      if (!d.entities.some((e) => e.layer === "DIMS")) why.push("DXF has no dimensions on their layer");
    } else why.push("no DXF to check");
    for (const pd of files.partDxf ?? []) {
      const mk = set.marks.find((m) => m.mark === pd.mark)!;
      const d = pd.dxf;
      // (a CAD engine's outline, step 6, is lines, arcs and circles: closed when every end meets another end)
      const outline = d.entities.filter((e) => e.layer === "OUTLINE" && ["POLYLINE", "LINE", "ARC", "CIRCLE"].includes(e.type));
      if (!outline.length || !outline.every((e) => e.type !== "POLYLINE" || e.closed) || !endsMeet(outline)) why.push(`part ${pd.mark}: outline not closed`);
      const pts = outline.flatMap((e) => entityPoints(e));
      const xs = pts.map((p) => p[0]),
        ys = pts.map((p) => p[1]);
      const w = Math.max(...xs) - Math.min(...xs),
        h = Math.max(...ys) - Math.min(...ys);
      if (Math.abs(w - mk.first.L) > 0.01 || Math.abs(h - mk.first.W) > 0.01) why.push(`part ${pd.mark}: DXF outline ${w.toFixed(2)} x ${h.toFixed(2)}, model ${mk.first.L} x ${mk.first.W}`);
    }
    add("A16", why);
  }

  // A17 (12.10): no sheet under 40% used (what's laid out on it, over the drawing area), unless it's the only one
  if (want("A17")) {
    const why: string[] = [];
    if (sheets.length > 1)
      for (const sh of sheets) {
        // (the cover is the project, the index and the piece assembled: a title sheet, not a working one; Stage 19)
        if (sh.meta.cover) continue;
        const f = usedArea(sh.meta.blocks ?? []);
        if (f < 0.4) why.push(`sheet ${sh.meta.sheet}: ${Math.round(f * 100)}% used`);
      }
    add("A17", why);
  }

  // A18 (12.10): a plan carries the overall length and depth (as sizes, or in brackets where they're given elsewhere)
  if (want("A18")) {
    const why: string[] = [];
    for (const sh of sheets)
      for (const v of sh.meta.views.filter((x) => x.kind === "ga" && x.title === "PLAN")) {
        const ds = sh.meta.dims.filter((d) => d.view === v.id && (d.overall || d.ref));
        const hor = ds.some((d) => Math.abs(d.line[0][1] - d.line[1][1]) < 1e-6),
          ver = ds.some((d) => Math.abs(d.line[0][0] - d.line[1][0]) < 1e-6);
        if (!hor || !ver) why.push(`sheet ${sh.meta.sheet}: the plan has no overall ${!hor ? "length" : "depth"}`);
      }
    add("A18", why);
  }

  // A19 (12.10): the same part under different names is drawn once (one part view for all its numbers)
  if (want("A19")) {
    const why: string[] = [];
    const schedule = sheets.find((s) => s.meta.schedule)?.meta.schedule ?? [];
    const matOf = (n: number) => schedule.find((r) => r.mark === n)?.material ?? "";
    const drawnIn = new Map<number, string>();
    for (const sh of sheets) for (const v of sh.meta.views) if (v.kind === "part" && v.title) for (const n of v.marks ?? (v.mark ? [v.mark] : [])) drawnIn.set(n, v.id);
    for (let i = 0; i < set.marks.length; i++)
      for (let j = i + 1; j < set.marks.length; j++) {
        const a = set.marks[i],
          b = set.marks[j];
        if (a.shape !== b.shape || matOf(a.mark) !== matOf(b.mark)) continue;
        if (drawnIn.get(a.mark) !== drawnIn.get(b.mark)) why.push(`parts ${a.mark} and ${b.mark} are the same part, drawn twice`);
      }
    // (a bought fixing, or a part too big to draw on its own: no part view, and its schedule row says so)
    const alone = new Map((set.notDrawn ?? []).map((u) => [u.mark, u.note]));
    for (const mk of set.marks) {
      const note = alone.get(mk.mark);
      if (note === undefined) {
        if (!drawnIn.has(mk.mark)) why.push(`part ${mk.mark} has no part view`);
        continue;
      }
      if (drawnIn.has(mk.mark)) why.push(`part ${mk.mark} is listed as not drawn on its own, but has a part view`);
      if (!schedule.find((r) => r.mark === mk.mark)?.note?.includes(note)) why.push(`part ${mk.mark} has no part view and its schedule row doesn't say why`);
    }
    add("A19", why);
  }

  // A20 (12.10): no size's line runs through hatching
  if (want("A20")) {
    const why: string[] = [];
    for (const sh of sheets) {
      const hatch = sh.prims.filter((p) => p.layer === "HATCH").flatMap(lineSegs);
      const dims = sh.prims.filter((p) => p.layer === "DIMS").flatMap(lineSegs);
      let n = 0;
      for (const [a, b] of dims) for (const [c, d] of hatch) if (segsCross(a, b, c, d)) n++;
      if (n) why.push(`sheet ${sh.meta.sheet}: ${n} crossings of a size's line and hatching`);
    }
    add("A20", why);
  }

  // A21 (12.10): the title block is whole with or without a company: nothing standing in for one, no empty box
  if (want("A21")) {
    const why: string[] = [];
    const logo = set.logoAt;
    for (const sh of sheets) {
      const tt = sh.prims.filter((p): p is Text => p.t === "text" && p.layer === "TITLE");
      if (!sh.meta.fields.company && tt.some((t) => /COMPANY|\bTBC\b/.test(t.s) && !/FINISH/.test(t.s))) why.push(`sheet ${sh.meta.sheet}: a stand-in for the company`);
      // every band across the column between two full-width lines holds some text (or the logo)
      const ys = [
        ...new Set(
          sh.prims
            .filter((p) => p.t === "line" && p.layer === "TITLE" && Math.abs(p.a[1] - p.b[1]) < 1e-6 && Math.min(p.a[0], p.b[0]) <= COL_X + 0.01 && Math.max(p.a[0], p.b[0]) >= FRAME[2] - 0.01)
            .map((p) => Math.round((p as { a: [number, number] }).a[1] * 100) / 100),
        ),
      ].sort((a, b) => a - b);
      const bands = [FRAME[1], ...ys, FRAME[3]];
      for (let i = 0; i + 1 < bands.length; i++) {
        const y0 = bands[i],
          y1 = bands[i + 1];
        if (y1 - y0 < 2) continue;
        const has = tt.some((t) => t.at[0] >= COL_X && t.at[1] > y0 && t.at[1] < y1);
        const isLogo = logo[2] > 0 && logo[1] >= y0 - 0.01 && logo[1] + logo[3] <= y1 + 0.01;
        if (!has && !isLogo) why.push(`sheet ${sh.meta.sheet}: an empty box in the title column at ${y0.toFixed(1)} to ${y1.toFixed(1)}`);
      }
    }
    add("A21", why);
  }

  // ---- Stage 19.2: the joint details ----
  const groups = new Map<string, { sheet: number; views: (typeof sheets)[number]["meta"]["views"] }>();
  for (const sh of sheets)
    for (const v of sh.meta.views)
      if (v.group && v.role !== "extra") {
        const g = groups.get(v.group) ?? { sheet: sh.meta.sheet, views: [] };
        g.views.push(v);
        groups.set(v.group, g);
      }
  const markedLetters = new Set(sheets.flatMap((s) => s.meta.markers.map((m) => m.letter)));

  // A22: every joint type has a detail (or is a plain butt in the schedule only, more than six kinds) and a marker
  if (want("A22")) {
    const why: string[] = [];
    for (const t of set.joints.types) {
      if (!t.letter) {
        if (!(t.butt && set.joints.buttsInScheduleOnly)) why.push(`${t.title} (${t.name}) has no detail`);
        continue;
      }
      if (!groups.has(t.letter)) why.push(`detail ${t.letter} (${t.title}) isn't drawn`);
      if (!markedLetters.has(t.letter)) why.push(`detail ${t.letter} (${t.title}) isn't marked on the arrangement`);
    }
    add("A22", why);
  }

  // A23: a detail's sizes are the model's cuts: each size of a part is the distance between two of that part's own
  // stations in its frame; and the joint's own sizes (a tenon's length, a mortise's depth...) are on its detail; a
  // scarf's ends that are not square have their set-back sized and their angle off square written, the faces' own
  if (want("A23")) {
    const why: string[] = [];
    for (const [letter, g] of groups) {
      const ids = new Set(g.views.map((v) => v.id));
      const dims = sheets.flatMap((s) => s.meta.dims.filter((d) => ids.has(d.view)));
      for (const d of dims) {
        const m = /^(?:ref:)?part\d+:[xyz]:(-?[\d.]+):(-?[\d.]+)/.exec(d.key);
        if (m && Math.abs(Math.abs(Number(m[2]) - Number(m[1])) - d.value) > 0.11) why.push(`detail ${letter}: ${mmv(d.value)} isn't the model's ${mmv(Math.abs(Number(m[2]) - Number(m[1])))} (${d.key})`);
      }
      const jd = set.details.find((x) => x.letter === letter);
      if (!jd) continue;
      const s = jd.inst.sizes;
      // what it must give: the one list the detail is drawn from (jointMust), never one of the check's own
      const must = jointMust(jd.inst, jd.type.butt);
      for (const { what, value } of must.sizes) if (!dims.some((d) => Math.abs(d.value - value) < 0.06)) why.push(`detail ${letter}: ${what} (${mmv(value)}) isn't dimensioned`);
      // (and the words it must write, an angle: written, and the model's)
      for (const w of must.words) {
        const said = sheets.flatMap((sh) => sh.prims.flatMap((p) => (p.t === "text" && p.view !== undefined && (ids.has(p.view) || p.view === letter) ? [...p.s.matchAll(w.re)].map((x) => Number(x[1])) : [])));
        const want = w.value.split(" and ").map(Number);
        if (!want.every((v) => said.some((x) => Math.abs(x - v) < 0.051))) why.push(`detail ${letter}: ${w.what} (${w.value}°) isn't written`);
        for (const a of said) if (!want.some((v) => Math.abs(a - v) < 0.051)) why.push(`detail ${letter}: ${w.what} is written ${a}°, the model's is ${w.value}°`);
      }
      // a scarf's ends that are not square: their angle off square is written, and is the one their faces measure
      if (jd.inst.kind === "scarf" && s.squint !== undefined) {
        const said = sheets.flatMap((sh) => sh.prims.flatMap((p) => (p.t === "text" && p.view !== undefined && ids.has(p.view) ? [...p.s.matchAll(/(\d+(?:\.\d+)?)° OFF SQUARE/g)].map((x) => Number(x[1])) : [])));
        if (!said.length) why.push(`detail ${letter}: the ends' angle (${mmv(s.squint)}° off square) isn't written`);
        for (const a of said) if (Math.abs(a - Number(mmv(s.squint))) > 0.051) why.push(`detail ${letter}: the ends are written ${a}° off square, the model's are ${mmv(s.squint)}°`);
        // (and that angle is the one the nib's depth and the set-back make)
        const nib = s.nib ?? s.lap;
        if (nib !== undefined && s.back !== undefined && Math.abs((Math.atan2(s.back, nib) * 180) / Math.PI - s.squint) > 0.06) why.push(`detail ${letter}: the ends' angle (${mmv(s.squint)}°) isn't the one a set-back of ${mmv(s.back)} over ${mmv(nib)} makes`);
      }
    }
    add("A23", why);
  }

  // A24: each detail's pulled-apart view shows the joint's own parts (each numbered) and no sizes
  if (want("A24")) {
    const why: string[] = [];
    for (const [letter, g] of groups) {
      const ap = g.views.find((v) => v.role === "apart");
      if (!ap) {
        why.push(`detail ${letter} has no pulled-apart view`);
        continue;
      }
      const jd = set.details.find((x) => x.letter === letter);
      const want = jd ? [...new Set(jd.inst.parts.map((i) => set.parts[i].mark))].sort((a, b) => a - b) : [];
      // (a panel held all round: its section shows the place it's cut, so its pulled-apart view numbers the member there and
      // the panel's parts in it, a few of the panel's slats, not all of them)
      const panelOk = !!jd?.type.panel && (ap.ballooned ?? []).length > 0 && (ap.ballooned ?? []).every((m) => want.includes(m)) && (ap.ballooned ?? []).includes(set.parts[jd.inst.host].mark);
      if (jd && !panelOk && JSON.stringify(ap.ballooned ?? []) !== JSON.stringify(want)) why.push(`detail ${letter}: pulled apart shows parts ${ap.ballooned?.join(", ")}, the joint is ${want.join(", ")}`);
      if (sheets.some((s) => s.meta.dims.some((d) => d.view === ap.id))) why.push(`detail ${letter}: the pulled-apart view has sizes on it`);
    }
    add("A24", why);
  }

  // A25: the joint schedule's places equal the joints found, type by type
  if (want("A25")) {
    const why: string[] = [];
    const rows = sheets.flatMap((s) => s.meta.jointSchedule ?? []);
    if (set.joints.types.length && !rows.length) why.push("no joint schedule");
    if (rows.length) {
      const total = rows.reduce((t, r) => t + r.places, 0);
      if (total !== set.joints.insts.length) why.push(`the schedule counts ${total} joints; ${set.joints.insts.length} were found`);
      for (const t of set.joints.types) {
        const r = rows.find((x) => x.detail === t.letter && x.kind === t.kind && x.places === t.insts.length);
        if (!r) why.push(`${t.title}: not in the schedule as ${t.insts.length} places`);
      }
    }
    add("A25", why);
  }

  // A26: a size on a joint detail isn't given again on a part view (it may be there in brackets, for reference)
  if (want("A26")) {
    const why: string[] = [];
    const onDetail = new Map<string, string>();
    for (const sh of sheets) for (const d of sh.meta.dims) if (!d.ref && groups.has(sh.meta.views.find((v) => v.id === d.view)?.group ?? "")) onDetail.set(d.key, `detail on sheet ${sh.meta.sheet}`);
    for (const sh of sheets)
      for (const d of sh.meta.dims) {
        const v = sh.meta.views.find((x) => x.id === d.view);
        if (!d.ref && v?.kind === "part" && onDetail.has(d.key)) why.push(`${mmv(d.value)} on part view ${v.id} (sheet ${sh.meta.sheet}) and on a ${onDetail.get(d.key)} (${d.key})`);
      }
    add("A26", why);
  }

  // ---- Stage 19.4: less clutter ----
  // A27: the arrangement draws only the hidden lines that explain something: no more than Stage 12 drew (on a busy
  // piece, fewer), and every joint marked on it still has its outline (seen or hidden) inside the marker's circle
  if (want("A27")) {
    const why: string[] = [];
    const h = gaHiddenLengths(set);
    // (the joint outlines at the markers are extra, by design: one compact outline a type)
    if (h.others > h.before + 0.5) why.push(`the arrangement has ${Math.round(h.others)} mm of hidden line besides joint outlines, more than the ${Math.round(h.before)} mm before`);
    for (const sh of sheets)
      for (const m of sh.meta.markers) {
        if (!m.at || !m.r) continue;
        const near = sh.prims.some((p) => p.view === m.view && (p.layer === "OUTLINE" || p.layer === "HIDDEN" || p.layer === "CUT") && lineSegs(p).some(([a, b]) => distToSeg(m.at!, a, b) < m.r! + 0.5));
        if (!near) why.push(`sheet ${sh.meta.sheet}: nothing of joint ${m.letter} inside its marker on view ${m.view}`);
      }
    add("A27", why);
  }

  // A28: no pulled-apart view carries more than eight part numbers (more: split into sub-assemblies)
  if (want("A28")) {
    const why: string[] = [];
    // (balloons, not numbers: a family of alike slats is one balloon for its run of numbers)
    const per = new Map<string, Set<string>>();
    for (const sh of sheets) for (const b of sh.meta.balloons) {
      const k = `${sh.meta.sheet}:${b.view ?? "?"}`;
      per.set(k, (per.get(k) ?? new Set()).add(`${b.at[0].toFixed(2)},${b.at[1].toFixed(2)}`));
    }
    for (const [k, set1] of per) if (set1.size > 8) why.push(`sheet ${k.split(":")[0]} view ${k.split(":")[1]}: ${set1.size} part numbers on one pulled-apart view`);
    add("A28", why);
  }

  // A29 (step 6): drawn from a CAD engine's shapes, each part's joints, rebates and holes have their sizes on the sheet
  // its own views are on (a tenon's thickness, width and length, and its haunch's; a mortise's, haunch slot's, housing's,
  // rebate's or groove's sizes and depth, and where a stopped groove stops; a half-blind dovetail's tail length, socket depth and lap; a mitre's angle, its short point and
  // what crosses it; a panel's growth into its grooves; a hole's diameter and depth; a row's spacing; an arch's radius),
  // as dimensions or in its notes
  if (want("A29") && set.cad) {
    const why: string[] = [];
    for (const mk of set.marks) {
      const sh = sheets.find((x) => x.meta.views.some((v) => v.kind === "part" && (v.mark === mk.mark || v.marks?.includes(mk.mark))));
      if (!sh) continue;
      // (the words and sizes on its own views only: its dimensions, notes and title)
      const ids = new Set(sh.meta.views.filter((v) => v.kind === "part" && (v.mark === mk.mark || v.marks?.includes(mk.mark))).map((v) => v.id));
      const nums = sh.prims.filter((p): p is Text => p.t === "text" && !!p.view && ids.has(p.view)).flatMap((p) => [...p.s.matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0])));
      const has = (v: number) => nums.some((n) => Math.abs(n - v) < 0.051);
      for (const f of mk.first.cad?.feats ?? []) {
        const sizes = (b: { min: number[]; max: number[] }) => [0, 1, 2].map((i) => b.max[i] - b.min[i]);
        // (a mitre's short point: the part's length less what each mitre along it took off)
        const fin = set.cad.finished.parts[mk.first.index];
        const shortPoint = (along: number) => (fin ? fin.size[along] - (mk.first.cad?.feats ?? []).reduce((t, g) => t + (g.k === "mitre" && g.along === along ? g.cut : 0), 0) : NaN);
        const want: [string, number][] =
          f.k === "tenon"
            ? [["tenon thickness", f.thick], ["tenon width", f.width], ["tenon length", f.length], ...(f.haunch ? ([["haunch width", f.haunch.width], ["haunch length", f.haunch.length]] as [string, number][]) : [])]
            : f.k === "mortise" || f.k === "haunch"
              ? sizes(f.box).map((v): [string, number] => [`${f.k === "haunch" ? "haunch slot" : "mortise"} size`, v])
            : f.k === "groove"
              ? [["groove width", f.width], ["groove depth", f.depth], ...(f.stopped ?? []).filter((v) => v > 0).map((v): [string, number] => ["where the groove stops", v])]
            : f.k === "dovetail" && f.lap
              ? f.role === "tails"
                ? [["tail length", f.depth ?? NaN]]
                : [["socket depth", f.depth ?? NaN], ["lap", f.lap]]
            : f.k === "mitre"
              ? [["mitre angle", f.angle], ["short point", shortPoint(f.along)], ...(f.dowels ? ([["dowel hole diameter", f.dowels.d], ["dowel hole depth", f.dowels.depth]] as [string, number][]) : []), ...(f.spline ? ([["spline slot width", f.spline.thick], ["spline slot depth", f.spline.depth], ["spline slot length", f.spline.length]] as [string, number][]) : [])]
            : f.k === "panel"
              ? f.into.map((v): [string, number] => ["how far it goes into its grooves", v])
              : f.k === "housing" || f.k === "rebate"
                ? [...sizes(f.box).sort((x, y) => x - y).slice(0, 2).map((v): [string, number] => [`${f.k} size`, v]), ...(f.k === "housing" && f.stopped ? [["where the housing stops", f.stopped] as [string, number]] : [])]
              : f.k === "hole"
                ? [["hole diameter", f.d], ["hole depth", f.depth]]
                : f.k === "row"
                  ? [["hole spacing", f.step]]
                  : f.k === "arch"
                    ? [["arch radius", f.radius], ["arch rise", f.rise]]
                    : [];
        for (const [what, v] of want) if (!has(Math.round(v * 10) / 10)) why.push(`sheet ${sh.meta.sheet}, part ${mk.mark}: no ${what} (${Math.round(v * 10) / 10})`);
      }
    }
    add("A29", [...new Set(why)]);
  }

  // A30: every part number on a sheet (balloons, part views) is a row of the parts schedule
  if (want("A30")) {
    const why: string[] = [];
    const rows = new Set((sheets.find((s) => s.meta.schedule)?.meta.schedule ?? []).map((r) => r.mark));
    if (rows.size)
      for (const sh of sheets) {
        for (const b of sh.meta.balloons) if (!rows.has(b.mark)) why.push(`sheet ${sh.meta.sheet}: part ${b.mark} ballooned, not in the schedule`);
        for (const v of sh.meta.views) for (const m of [v.mark, ...(v.marks ?? [])]) if (m !== undefined && !rows.has(m)) why.push(`sheet ${sh.meta.sheet}: view of part ${m}, not in the schedule`);
      }
    add("A30", [...new Set(why)]);
  }
  return out;
}

type Entity = DxfFile["entities"][number];
/** Where a DXF line, arc or circle runs on the paper: its ends, and an arc's or circle's furthest points each way. */
function entityPoints(e: Entity): [number, number][] {
  if (e.type !== "ARC" && e.type !== "CIRCLE") return e.pts;
  const c = e.pts[0],
    r = e.r ?? 0;
  if (!c) return [];
  const at = (deg: number): [number, number] => [c[0] + r * Math.cos((deg * Math.PI) / 180), c[1] + r * Math.sin((deg * Math.PI) / 180)];
  if (e.type === "CIRCLE") return [0, 90, 180, 270].map(at);
  const a0 = e.a0 ?? 0;
  let a1 = e.a1 ?? 360;
  while (a1 <= a0) a1 += 360;
  const out = [at(a0), at(a1)];
  for (let q = Math.ceil(a0 / 90) * 90; q < a1; q += 90) out.push(at(q));
  return out;
}

/** Whether lines and arcs close up: every end meets another end (within 0.01 mm). */
function endsMeet(es: Entity[]): boolean {
  const ends: [number, number][] = [];
  for (const e of es) {
    if (e.type === "LINE") ends.push(e.pts[0], e.pts[1]);
    else if (e.type === "ARC") {
      const p = entityPoints(e);
      ends.push(p[0], p[1]);
    }
  }
  return ends.every((p, i) => p && ends.some((q, j) => j !== i && q && Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.01));
}

/**
 * A part's size as a box, from its own faces: when every face is square to one of three directions at right angles
 * (whatever way they lie in the model), its extent along each, smallest first; else null.
 */
function faceBox(polys: { v: [number, number, number][]; p: { n: [number, number, number] } }[]): number[] | null {
  const dirs: [number, number, number][] = [];
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  for (const p of polys) {
    const n = p.p.n;
    if (!dirs.some((d) => Math.abs(Math.abs(dot(d, n)) - 1) < 1e-6)) dirs.push(n);
    if (dirs.length > 3) return null;
  }
  if (dirs.length !== 3 || dirs.some((a, i) => dirs.some((b, j) => i < j && Math.abs(dot(a, b)) > 1e-6))) return null;
  const vs = polys.flatMap((p) => p.v);
  return dirs.map((d) => Math.max(...vs.map((v) => dot(v, d))) - Math.min(...vs.map((v) => dot(v, d)))).sort((a, b) => a - b);
}

/** The share of the drawing area the boxes cover (2 mm cells, overlaps counted once). */
function usedArea(boxes: Box[]): number {
  const c = 2;
  const nx = Math.ceil((AREA[2] - AREA[0]) / c),
    ny = Math.ceil((AREA[3] - AREA[1]) / c);
  const g = new Uint8Array(nx * ny);
  for (const b of boxes) {
    const i0 = Math.max(0, Math.floor((b[0] - AREA[0]) / c)),
      i1 = Math.min(nx - 1, Math.floor((b[2] - AREA[0]) / c));
    const j0 = Math.max(0, Math.floor((b[1] - AREA[1]) / c)),
      j1 = Math.min(ny - 1, Math.floor((b[3] - AREA[1]) / c));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) g[j * nx + i] = 1;
  }
  return g.reduce((t, v) => t + v, 0) / (nx * ny);
}

/** Two segments cross (not just touch at an end). */
function segsCross(a: [number, number], b: [number, number], c: [number, number], d: [number, number]) {
  const o = (p: [number, number], q: [number, number], r: [number, number]) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(c, d, a),
    d2 = o(c, d, b),
    d3 = o(a, b, c),
    d4 = o(a, b, d);
  const e = 1e-6;
  return ((d1 > e && d2 < -e) || (d1 < -e && d2 > e)) && ((d3 > e && d4 < -e) || (d3 < -e && d4 > e));
}

const mmv = (v: number) => String(Math.round(v * 10) / 10);
/** "an outline line", "a dims line": a layer's line in words, with its article. */
export const aLine = (layer: string) => `${/^[aeiou]/i.test(layer) ? "an" : "a"} ${layer.toLowerCase()} line`;
function distToSeg(p: [number, number], a: [number, number], b: [number, number]) {
  const dx = b[0] - a[0],
    dy = b[1] - a[1];
  const L2 = dx * dx + dy * dy;
  const t = L2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)) : 0;
  return Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]);
}

/** A one-line summary per check, for a report. */
export const summary = (cs: Check[]) => cs.map((c) => `${c.id} ${c.ok ? "pass" : `FAIL: ${c.why.slice(0, 4).join("; ")}${c.why.length > 4 ? ` (+${c.why.length - 4} more)` : ""}`}`).join("\n");
