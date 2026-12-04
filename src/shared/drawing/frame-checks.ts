// Checks on a finished frame drawing set (frames.ts), run before it is issued: the shop drawing checks that apply to
// any sheet (page size, title block, revisions, text clear of text and lines, chains adding up, no size twice, feet on
// lines, text heights, line weights, the schedule's sizes, the standing notes, the DXF), and the frame's own:
//   F1 every dimension starts and ends on the model (a member's face, a stud's centre, a level) and its written number
//      is its length on the page times the scale;
//   F2 the scale is stated, standard, and the same in the title block, under the view and on the scale bar;
//   F3 no dimension line runs over the frame (an elevation) or across a wall (the plan);
//   F4 the plan and the elevations agree: each wall and opening tagged on both, each opening's width and place the same;
//   F5 every member is marked on its wall's elevation, each mark sits on a member with that number (the 3D viewer's),
//      and the member table counts what the wall has.
// A roof's sheets (roof-sheets.ts) have F1 to F3 on their own views, and their own:
//   F6 its schedule counts what the roof has, mark by mark, at the model's lengths, every length written; and each
//      kind of rafter the maker's answer gives has the model's count and length;
//   F7 the rafter centres on its plan are the model's, from the set-out end, every one and no other;
//   F8 every angle and rise per run written on its sheets is the model's (its pitch, the plumb cut, square), and its
//      plan, section and rafters say them.
// A stair's sheets (stair-sheets.ts) have F1 to F3 on their own views, and their own:
//   F9 its schedule counts what the stair has, mark by mark, at the model's lengths, every length written;
//   F10 each flight's levels are its treads' tops and its running sizes its riser faces (or nosings), measured again
//      from the model's solids here, every one and no other; each string's marks along its edge are the ones its
//      view was drawn from, as many as the model's step cuts, ending at its length; every angle written is a flight's.
import { type Check, checkSet } from "./checks.js";
import type { DrawingSet } from "./sheets.js";
import { type Box, type DimMeta, type DxfFile, type P2, type Text, type ViewMeta, mm, segHitsBox, textBox } from "./prims.js";
import { ELEVATION_SCALES, type FrameWallInfo, PLAN_SCALES, onSetOut, toPlan } from "./frames.js";
import { ROOF_DETAIL_SCALES, ROOF_PLAN_SCALES, ROOF_SECTION_SCALES } from "./roof-sheets.js";
import { STAIR_DETAIL_SCALES, STAIR_SCALES } from "./stair-sheets.js";
import { hipAngles, planeCentres } from "./hip-sheets.js";

const KEEP = ["A1", "A2", "A3", "A6", "A8", "A9", "A10", "A11", "A13", "A14", "A16", "A21"];
const near = (a: number, b: number, tol = 0.06) => Math.abs(a - b) <= tol;
const sameBox = (a: Box, b: Box) => a.every((v, i) => near(v, b[i], 0.01));
const horizontal = (d: DimMeta) => Math.abs(d.line[0][1] - d.line[1][1]) < 1e-6;
/** The number a dimension's text says (brackets off), or null. */
const said = (t: Text | undefined) => (t && /^\(?-?\d+(\.\d+)?\)?$/.test(t.s) ? Number(t.s.replace(/[()]/g, "")) : null);
function crosses(a: P2, b: P2, c: P2, d: P2) {
  const o = (p: P2, q: P2, r: P2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const e = 1e-6, d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
  return ((d1 > e && d2 < -e) || (d1 < -e && d2 > e)) && ((d3 > e && d4 < -e) || (d3 < -e && d4 > e));
}

/** Where a page point is in the view's own model coordinates. */
const toModel = (v: ViewMeta, p: P2): P2 => [(p[0] - v.ox) / v.k, (p[1] - v.oy) / v.k];

/** The places along each axis a dimension may start or end on a wall's elevation (u across, v up) or on the plan. */
function elevationStations(w: FrameWallInfo) {
  const u = (x: number) => (w.mirror ? w.L - x : x);
  const across = [0, w.L, ...w.members.flatMap((m) => [u(m.x0), u(m.x1)]), ...w.members.filter(onSetOut).map((m) => u((m.x0 + m.x1) / 2))];
  const up = [0, w.H, ...w.members.flatMap((m) => [m.z0, m.z1]), ...w.r.nog.heights, ...w.holes.flatMap((h) => [h.sill, h.head])];
  return { across, up };
}
function planStations(set: DrawingSet) {
  const info = set.frames!;
  const pts: P2[] = [...(info.base ? [[0, 0], info.base] as P2[] : []), ...info.others.flatMap((o) => o.corners)];
  for (const w of info.walls.filter((x) => x.place)) {
    for (const x of [0, w.L, ...w.holes.flatMap((h) => [h.a, h.b])]) for (const y of [0, w.D]) pts.push(toPlan(w, x, y));
  }
  return { across: pts.map((p) => p[0]), up: pts.map((p) => p[1]) };
}

/** files: the PDF and the DXF read back, when they have been written. */
export function checkFrameSet(set: DrawingSet, files: { pdf?: Uint8Array; dxf?: DxfFile } = {}): Check[] {
  const info = set.frames;
  if (!info) return [{ id: "F0", ok: false, why: ["this isn't a frame drawing"] }];
  const out = checkSet(set, files).filter((c) => KEEP.includes(c.id));
  const add = (id: string, why: string[]) => out.push({ id, ok: !why.length, why: [...new Set(why)] });
  const sheets = set.sheets;
  const wallOf = (view: string) => info.walls.find((w) => w.view === view);
  // (a stair's views keep their stations the same way a roof's do)
  const roofOf = (view: string) => info.roofs.find((r) => r.views[view]) ?? info.stairs.find((r) => r.views[view]);
  const textAt = (sh: (typeof sheets)[number], box: Box) => sh.prims.find((p): p is Text => p.t === "text" && sameBox(textBox(p), box));
  const scalesFor = (sh: (typeof sheets)[number], v: ViewMeta): readonly number[] => {
    const k = sh.meta.frame?.kind;
    if (k === "plan") return PLAN_SCALES;
    if (k === "roof-plan") return ROOF_PLAN_SCALES;
    if (k?.startsWith("stair-")) return v.kind === "detail" ? STAIR_DETAIL_SCALES : STAIR_SCALES;
    if (k?.startsWith("roof-")) return v.kind === "detail" ? ROOF_DETAIL_SCALES : ROOF_SECTION_SCALES;
    return ELEVATION_SCALES;
  };

  // A4 (as the shop drawings have it, with the frame drawings' scales): every view titled, identified, its scale written
  {
    const why: string[] = [];
    for (const sh of sheets)
      for (const v of sh.meta.views) {
        const ok = scalesFor(sh, v).includes(v.scale);
        if (!ok) why.push(`sheet ${sh.meta.sheet} view ${v.id}: scale 1:${v.scale}`);
        const texts = sh.prims.filter((p): p is Text => p.t === "text" && p.view === v.id);
        if (!texts.some((t) => t.s === v.title)) why.push(`sheet ${sh.meta.sheet} view ${v.id}: its title isn't drawn`);
        if (!texts.some((t) => t.s === `SCALE 1:${v.scale}`)) why.push(`sheet ${sh.meta.sheet} view ${v.id}: its scale isn't written under it`);
        if (!texts.some((t) => t.role === "title" && t.layer === "SYMBOLS")) why.push(`sheet ${sh.meta.sheet} view ${v.id}: no bubble`);
      }
    add("A4", why);
  }

  // F1: each end of each dimension on the model, and its number its page length times the scale
  {
    const why: string[] = [];
    const planSt = planStations(set);
    for (const sh of sheets)
      for (const d of sh.meta.dims) {
        const v = sh.meta.views.find((x) => x.id === d.view);
        if (!v) continue;
        const w = wallOf(v.id), roof = roofOf(v.id);
        const st = w ? elevationStations(w) : roof ? roof.views[v.id] : planSt;
        const hor = horizontal(d), i = hor ? 0 : 1;
        const [a, b] = [toModel(v, d.line[0])[i], toModel(v, d.line[1])[i]];
        const where = `sheet ${sh.meta.sheet} ${w ? w.tag : roof ? `${roof.tag} ${v.title.toLowerCase()}` : "plan"}`;
        for (const s of [a, b]) if (!(hor ? st.across : st.up).some((x) => near(x, s, 0.05))) why.push(`${where}: a size ends at ${s.toFixed(1)}, where the model has no edge`);
        const n = said(textAt(sh, d.text));
        if (n === null) why.push(`${where}: a size's number can't be read`);
        else if (Math.abs(n - Math.abs(b - a)) > 0.051) why.push(`${where}: it says ${n} where the page measures ${(Math.abs(b - a)).toFixed(1)} at 1:${v.scale}`);
        if (!near(d.value, Math.abs(b - a), 0.05)) why.push(`${where}: ${d.value} isn't its length on the page at 1:${v.scale}`);
      }
    add("F1", why);
  }

  // F2: the scale stated, the same in the title block, under each view and on the scale bar
  {
    const why: string[] = [];
    for (const sh of sheets) {
      const scales = [...new Set(sh.meta.views.map((v) => v.scale))];
      if (!scales.length) continue;
      if (scales.length === 1 && sh.meta.fields.scale !== `1:${scales[0]}`) why.push(`sheet ${sh.meta.sheet}: the title block says ${sh.meta.fields.scale}, the view is 1:${scales[0]}`);
      if (!sh.prims.some((p) => p.t === "text" && p.s === `MM AT 1:${scales[0]} ON A3`)) why.push(`sheet ${sh.meta.sheet}: no scale bar at 1:${scales[0]}`);
    }
    add("F2", why);
  }

  // F3: no dimension line over an elevation's frame; on the plan none across a wall
  {
    const why: string[] = [];
    for (const sh of sheets)
      for (const v of sh.meta.views) {
        const dims = sh.meta.dims.filter((d) => d.view === v.id);
        if (wallOf(v.id) || roofOf(v.id)) {
          const inner: Box = [v.box[0] + 0.5, v.box[1] + 0.5, v.box[2] - 0.5, v.box[3] - 0.5];
          if (dims.some((d) => segHitsBox(d.line[0], d.line[1], inner))) why.push(`sheet ${sh.meta.sheet} ${wallOf(v.id)?.tag ?? `${roofOf(v.id)!.tag} ${v.title.toLowerCase()}`}: a dimension line runs over the frame`);
        } else {
          const walls = sh.prims.flatMap((p) => (p.view === v.id && p.layer === "OUTLINE" && p.t === "poly" && p.w >= 0.3 ? p.pts.slice(0, -1).map((q, i) => [q, p.pts[i + 1]] as [P2, P2]) : []));
          const own = sh.prims.flatMap((p) => (p.view === v.id && p.layer === "DIMS" && p.t === "line" && p.w < 0.3 ? [[p.a, p.b] as [P2, P2]] : []));
          for (const [a, b] of own) if (walls.some(([c, e]) => crosses(a, b, c, e))) why.push(`sheet ${sh.meta.sheet}: a dimension line crosses a wall on the plan`);
        }
        // two different chains on one line
        for (let i = 0; i < dims.length; i++)
          for (let j = i + 1; j < dims.length; j++) {
            const p = dims[i], q = dims[j];
            if (p.chain === q.chain || horizontal(p) !== horizontal(q)) continue;
            const k = horizontal(p) ? 1 : 0;
            if (!near(p.line[0][k], q.line[0][k], 0.3)) continue;
            const lo = Math.max(Math.min(p.line[0][1 - k], p.line[1][1 - k]), Math.min(q.line[0][1 - k], q.line[1][1 - k])), hi = Math.min(Math.max(p.line[0][1 - k], p.line[1][1 - k]), Math.max(q.line[0][1 - k], q.line[1][1 - k]));
            if (hi - lo > 0.3) why.push(`sheet ${sh.meta.sheet}: two chains of sizes on one line`);
          }
      }
    add("F3", why);
  }

  // F4: the plan and the elevations agree
  {
    const why: string[] = [];
    const planSheet = sheets.find((s) => s.meta.frame?.kind === "plan");
    const tagsOn = (sh: (typeof sheets)[number] | undefined) => new Set(sh?.prims.flatMap((p) => (p.t === "text" ? [p.s] : [])) ?? []);
    const onPlan = tagsOn(planSheet);
    const pv = planSheet?.meta.views.find((v) => v.id === info.plan?.view);
    for (const w of info.walls) {
      const sh = sheets.find((s) => s.meta.frame?.kind === "elevation" && s.meta.frame.wall === w.tag);
      if (!sh) {
        why.push(`${w.tag} has no elevation`);
        continue;
      }
      const ev = sh.meta.views.find((v) => v.id === w.view)!;
      const edims = sh.meta.dims.filter((d) => d.view === ev.id && horizontal(d));
      const u = (x: number) => (w.mirror ? w.L - x : x);
      const span = (d: DimMeta, v: ViewMeta, i: number) => [toModel(v, d.line[0])[i], toModel(v, d.line[1])[i]].sort((a, b) => a - b);
      const has = (ds: DimMeta[], v: ViewMeta, i: number, a: number, b: number) => ds.some((d) => {
        const [p, q] = span(d, v, i);
        return near(p, Math.min(a, b)) && near(q, Math.max(a, b)) && near(d.value, Math.abs(b - a));
      });
      if (!has(edims, ev, 0, 0, w.L)) why.push(`${w.tag}: its length isn't on its elevation`);
      for (const h of w.holes) {
        if (!tagsOn(sh).has(h.tag)) why.push(`${w.tag}: ${h.tag} isn't tagged on its elevation`);
        if (!has(edims, ev, 0, u(h.a), u(h.b))) why.push(`${w.tag}: ${h.tag}'s width isn't on its elevation`);
      }
      if (!w.place || !planSheet || !pv) continue;
      if (!onPlan.has(w.tag)) why.push(`${w.tag} isn't tagged on the plan`);
      const pdims = planSheet.meta.dims.filter((d) => d.view === pv.id);
      const ax = Math.abs(w.place.r[0]) > 0.5 ? 0 : 1;
      const square = [w.place.r[0], w.place.r[1]].every((v) => Math.abs(Math.abs(v) - Math.round(Math.abs(v))) < 1e-6);
      for (const h of w.holes) {
        if (!onPlan.has(h.tag)) why.push(`${h.tag} isn't tagged on the plan`);
        if (!square) continue;
        const [pa, pb] = [toPlan(w, h.a, 0)[ax], toPlan(w, h.b, 0)[ax]];
        const ds = pdims.filter((d) => horizontal(d) === (ax === 0));
        // its width as one size, or at least both its sides on the plan's chains (unless the plan says its openings are
        // sized on the elevations), and the same as on the elevation
        if (planSheet.meta.frame?.sized !== false && !has(ds, pv, ax, pa, pb)) {
          const ends = ds.flatMap((d) => span(d, pv, ax));
          if (!ends.some((e) => near(e, Math.min(pa, pb))) || !ends.some((e) => near(e, Math.max(pa, pb)))) why.push(`${h.tag}: its place on the plan isn't dimensioned`);
        }
        if (!near(Math.abs(pb - pa), h.b - h.a)) why.push(`${h.tag}: ${Math.abs(pb - pa).toFixed(1)} wide on the plan, ${(h.b - h.a).toFixed(1)} on ${w.tag}'s elevation`);
      }
    }
    add("F4", why);
  }

  // F5: marks: each member's number on its elevation, sitting on a member with that number; the tables count the wall
  {
    const why: string[] = [];
    for (const w of info.walls) {
      const sh = sheets.find((s) => s.meta.frame?.kind === "elevation" && s.meta.frame.wall === w.tag);
      if (!sh) continue;
      const v = sh.meta.views.find((x) => x.id === w.view)!;
      const want = new Map<number, number>();
      for (const m of w.members) {
        want.set(m.mark, (want.get(m.mark) ?? 0) + 1);
        if (set.parts[m.index].mark !== m.mark) why.push(`${w.tag}: ${m.id} is ${m.mark} on the sheet but ${set.parts[m.index].mark} in the model`);
      }
      // each mark as drawn: its number in its circle, the leader from the circle to the dot on the member
      const marks = sh.prims.flatMap((p) => {
        if (p.t !== "text" || p.layer !== "BALLOONS" || p.view !== v.id) return [];
        const ring = sh.prims.find((q) => q.t === "circle" && !q.fill && q.layer === "BALLOONS" && Math.hypot(q.c[0] - p.at[0], q.c[1] - p.at[1]) < 0.01) as { c: P2; r: number } | undefined;
        const lead = ring && sh.prims.find((q) => q.t === "line" && q.layer === "BALLOONS" && Math.abs(Math.hypot(q.a[0] - ring.c[0], q.a[1] - ring.c[1]) - ring.r) < 0.01);
        return [{ mark: Number(p.s), tip: lead && lead.t === "line" ? lead.b : null }];
      });
      const shown = new Set(marks.map((x) => x.mark));
      for (const mk of want.keys()) if (!shown.has(mk)) why.push(`${w.tag}: mark ${mk} isn't on its elevation`);
      for (const t of marks) {
        if (!t.tip) {
          why.push(`${w.tag}: mark ${t.mark} has no leader to its member`);
          continue;
        }
        const [uu, z] = toModel(v, t.tip), x = w.mirror ? w.L - uu : uu;
        const on = w.members.filter((m) => x >= m.x0 - 0.05 && x <= m.x1 + 0.05 && z >= m.z0 - 0.05 && z <= m.z1 + 0.05);
        if (!on.some((m) => m.mark === t.mark)) why.push(`${w.tag}: mark ${t.mark} points at ${on.map((m) => `${m.id} (${m.mark})`).join(", ") || "nothing"}`);
      }
      const table = [...sheets.filter((s) => s.meta.frame?.wall === w.tag).flatMap((s) => s.meta.frame?.table ?? [])];
      const got = new Map(table.map((r) => [r.mark, r.qty]));
      if (got.size !== want.size || [...want].some(([mk, n]) => got.get(mk) !== n)) why.push(`${w.tag}: its member table doesn't count what the wall has`);
      const drawn = new Set(sheets.filter((s) => s.meta.frame?.wall === w.tag).flatMap((s) => s.prims.flatMap((p) => (p.t === "text" && p.layer === "TABLES" && p.bold ? [p.s] : []))));
      for (const mk of want.keys()) if (!drawn.has(String(mk))) why.push(`${w.tag}: mark ${mk} isn't in its member table`);
    }
    // the whole set's schedule: every wall member counted once
    const sched = sheets.filter((s) => s.meta.frame?.kind === "schedule" && !s.meta.frame.wall).flatMap((s) => s.meta.frame?.table ?? []);
    if (sched.length) {
      const all = new Map<number, number>();
      for (const w of info.walls) for (const m of w.members) all.set(m.mark, (all.get(m.mark) ?? 0) + 1);
      const got = new Map(sched.map((r) => [r.mark, r.qty]));
      if (got.size !== all.size || [...all].some(([mk, n]) => got.get(mk) !== n)) why.push("the member schedule doesn't count what the walls have");
    }
    add("F5", why);
  }

  // ---- a roof's own sheets ----
  const ofRoof = (tag: string) => sheets.filter((s) => s.meta.frame?.roof === tag);
  const lengthOf = (mark: number) => set.parts.find((p) => p.mark === mark)?.L;
  // F6: the schedule counts and measures what the roof has; the maker's rafter kinds are the model's
  {
    const why: string[] = [];
    for (const R of info.roofs) {
      const sh = ofRoof(R.tag).find((s) => s.meta.frame?.kind === "roof-schedule");
      if (!sh) {
        why.push(`${R.tag} has no member schedule`);
        continue;
      }
      const want = new Map<number, number>();
      for (const x of R.members) want.set(x.mark, (want.get(x.mark) ?? 0) + 1);
      const got = new Map((sh.meta.frame!.table ?? []).map((r) => [r.mark, r.qty]));
      if (got.size !== want.size || [...want].some(([mk, n]) => got.get(mk) !== n)) why.push(`${R.tag}: its schedule doesn't count what the roof has`);
      const cells = new Set(sh.prims.flatMap((p) => (p.t === "text" && p.layer === "TABLES" ? [p.s] : [])));
      for (const { mark, L } of sh.meta.frame!.lengths ?? []) {
        const model = lengthOf(mark);
        if (model === undefined || Math.abs(model - L) > 0.05) why.push(`${R.tag}: mark ${mark} is ${L} long in the schedule but ${model} in the model`);
        if (!cells.has(mm(L)) || !cells.has(String(mark)) || !cells.has(String(got.get(mark)))) why.push(`${R.tag}: mark ${mark}'s row isn't written in its schedule`);
      }
      for (const k of R.made.facts.rafters) {
        const ms = R.members.filter((x) => x.m.name === k.kind && Math.abs(x.m.length - k.overall_mm) < 0.06);
        if (ms.length !== k.count) why.push(`${R.tag}: ${k.count} ${k.kind.toLowerCase()}s said, ${ms.length} in the model`);
        for (const x of ms) if (Math.abs(set.parts[x.index].L - k.overall_mm) > 0.051) why.push(`${R.tag}: ${x.m.id} is ${set.parts[x.index].L} long in the model, ${k.overall_mm} said`);
      }
    }
    add("F6", why);
  }
  // F7: the rafter centres on the plan, from the set-out end, are the model's
  {
    const why: string[] = [];
    for (const R of info.roofs) {
      const sh = ofRoof(R.tag).find((s) => s.meta.frame?.kind === "roof-plan");
      if (!sh) {
        why.push(`${R.tag} has no roof plan`);
        continue;
      }
      if (R.made.geom.skeleton) {
        // a hip roof: each plane's centres along its own eave, every one and no other
        for (const plane of R.made.geom.planes) {
          const want = planeCentres(R, plane.id).filter((c) => Math.abs(c) > 0.5).map((c) => Math.abs(c)).sort((a, b) => a - b);
          // (as running sizes along its eave; an inner plane's in the set-out table, each one written there)
          const listed = sh.meta.frame!.setOut?.find((q) => q.plane === plane.id);
          const cells = sh.prims.flatMap((q) => (q.t === "text" && q.layer === "TABLES" ? (q.s.match(/\d+(?:\.\d+)?/g) ?? []) : []));
          if (listed && listed.centres.some((c) => !cells.includes(mm(c)))) why.push(`${R.tag}: plane ${plane.id}'s centres aren't all written in the set-out table`);
          const got = listed ? [...listed.centres].sort((a, b) => a - b) : sh.meta.dims.filter((d) => d.view === sh.meta.frame!.view && d.chain?.startsWith(`${sh.meta.frame!.view}.setout-${plane.id}~`)).map((d) => d.value).sort((a, b) => a - b);
          if (got.length !== want.length || got.some((v, i) => Math.abs(v - want[i]) > 0.05)) why.push(`${R.tag}: plane ${plane.id}'s rafter centres on the plan ${got.slice(0, 4).map((v) => Math.round(v)).join(", ")}... aren't the model's ${want.slice(0, 4).map((v) => Math.round(v)).join(", ")}...`);
        }
        const set = R.members.filter((x) => x.m.centre !== undefined && Math.abs(x.m.centre) > 0.5).length, said = sh.meta.dims.filter((d) => d.view === sh.meta.frame!.view && d.chain?.includes("~running")).length;
        if (said > set) why.push(`${R.tag}: the plan sets out ${said} centres, the model has ${set} rafters on centres`);
        continue;
      }
      const shown = sh.meta.dims.filter((d) => d.view === sh.meta.frame!.view && d.chain?.includes("~running")).map((d) => Math.round(d.value * 10) / 10).sort((a, b) => a - b);
      if (shown.length !== R.centres.length || shown.some((v, i) => Math.abs(v - R.centres[i]) > 0.05)) why.push(`${R.tag}: the plan's rafter centres ${shown.slice(0, 4).join(", ")}... aren't the model's ${R.centres.slice(0, 4).join(", ")}...`);
      const r = R.made.geom.r;
      for (const x of R.members.filter((q) => q.m.kind === "rafter")) {
        const c = r.rafters.setOut === "start" ? x.m.centre! : r.L - x.m.centre!;
        if (!R.centres.some((v) => Math.abs(v - c) < 0.06)) why.push(`${R.tag}: ${x.m.id}'s centre isn't on the plan`);
      }
    }
    add("F7", why);
  }
  // F8: every angle and rise per run on a roof's sheets is the model's, and its plan, section and rafters say them
  {
    const why: string[] = [];
    for (const R of info.roofs) {
      const p = R.pitch, per = Math.round(Math.tan((p * Math.PI) / 180) * 1000);
      const ok = [p, 90 - p, 90].map((v) => Math.round(v * 10) / 10);
      // (a hip roof's hips, valleys and creepers have their own pitches and cheek cuts: the maker's, each of them)
      const own = R.made.geom.skeleton ? hipAngles(R) : [];
      const texts = (sh: (typeof sheets)[number]) => sh.prims.flatMap((q) => (q.t === "text" ? [q.s] : []));
      for (const sh of ofRoof(R.tag)) {
        for (const s of texts(sh)) {
          for (const m of s.matchAll(/(\d+(?:\.\d+)?)°/g)) if (!ok.includes(Number(m[1])) && !own.includes(Number(m[1]))) why.push(`sheet ${sh.meta.sheet}: "${s}" says ${m[1]}°, but ${R.tag}'s angles are ${ok.join("°, ")}°`);
          for (const m of s.matchAll(/(\d+) (?:RISE )?IN 1000/g)) if (Number(m[1]) !== per) why.push(`sheet ${sh.meta.sheet}: "${s}" says ${m[1]} in 1000, but ${R.tag}'s is ${per}`);
        }
        const all = texts(sh).join(" ");
        const need = sh.meta.frame?.kind === "roof-rafters" ? [`${ok[1]}°`, `${ok[0]}°`] : sh.meta.frame?.kind === "roof-plan" || sh.meta.frame?.kind === "roof-section" ? [`${ok[0]}° PITCH`] : [];
        for (const n of need) if (!all.includes(n)) why.push(`sheet ${sh.meta.sheet}: ${R.tag}'s ${n} isn't written on it`);
      }
    }
    add("F8", why);
  }
  // ---- a stair's own sheets ----
  const ofStair = (tag: string) => sheets.filter((s) => s.meta.frame?.stair === tag);
  // F9: the schedule counts and measures what the stair has
  if (info.stairs.length) {
    const why: string[] = [];
    for (const S of info.stairs) {
      const sh = ofStair(S.tag).find((s) => s.meta.frame?.kind === "stair-schedule");
      if (!sh) {
        why.push(`${S.tag} has no member schedule`);
        continue;
      }
      const want = new Map<number, number>();
      for (const x of S.members) want.set(x.mark, (want.get(x.mark) ?? 0) + 1);
      const got = new Map((sh.meta.frame!.table ?? []).map((r) => [r.mark, r.qty]));
      if (got.size !== want.size || [...want].some(([mk, n]) => got.get(mk) !== n)) why.push(`${S.tag}: its schedule doesn't count what the stair has`);
      const cells = new Set(sh.prims.flatMap((p) => (p.t === "text" && p.layer === "TABLES" ? [p.s] : [])));
      for (const { mark, L } of sh.meta.frame!.lengths ?? []) {
        const model = lengthOf(mark);
        if (model === undefined || Math.abs(model - L) > 0.05) why.push(`${S.tag}: mark ${mark} is ${L} long in the schedule but ${model} in the model`);
        if (!cells.has(mm(L)) || !cells.has(String(mark)) || !cells.has(String(got.get(mark)))) why.push(`${S.tag}: mark ${mark}'s row isn't written in its schedule`);
      }
    }
    add("F9", why);
  }
  // F10: the levels, the goings, the strings' marks and the angles are the model's
  if (info.stairs.length) {
    const why: string[] = [];
    const running = (sh: (typeof sheets)[number], chain: string) => sh.meta.dims.filter((d) => d.chain === `${chain}~running`).map((d) => d.value).sort((a, b) => a - b);
    const alike = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 0.06);
    for (const S of info.stairs) {
      const ids = set.model.parts.map((p) => p.id), box = (i: number) => set.built.parts[i].bbox;
      const deck = ids.indexOf("L-deck");
      for (const F of S.flights) {
        const view = `${S.tag}${F.id}`, sh = ofStair(S.tag).find((s) => s.meta.frame?.kind === "stair-flight" && s.meta.frame.view === view);
        if (!sh) {
          why.push(`${S.tag}: flight ${F.id} has no sheet`);
          continue;
        }
        // (measured again from the solids: a tread's top is its box's top; a face is its box's low end along the flight)
        const t = (F.turn * Math.PI) / 180, ux = Math.round(Math.cos(t)), uy = Math.round(Math.sin(t));
        const low = (i: number) => Math.min(box(i).min[0] * ux + box(i).min[1] * uy, box(i).max[0] * ux + box(i).max[1] * uy);
        const of = (kind: string) => ids.flatMap((id, i) => (id.startsWith(`${F.id}-${kind}`) && /^\d+$/.test(id.slice(F.id.length + 2)) ? [i] : []));
        const tops = of("T").map((i) => box(i).max[2]).sort((a, b) => a - b);
        const shown = running(sh, `${view}.levels`);
        const others = [S.made.facts.total_rise_mm, ...(deck >= 0 ? [box(deck).max[2]] : [])];
        for (const z of tops) if (!shown.some((v) => Math.abs(v - z) < 0.06)) why.push(`${S.tag} ${F.id}: a tread's top at ${mm(z)} isn't among its levels`);
        for (const v of shown) if (![...tops, ...others].some((z) => Math.abs(v - z) < 0.06)) why.push(`${S.tag} ${F.id}: level ${mm(v)} isn't a tread's top, the landing or the floor above`);
        const faces = (of("R").length ? of("R") : [...of("T"), ...(deck >= 0 && F !== S.flights.at(-1) ? [deck] : [])]).map(low).sort((a, b) => a - b);
        if (!alike(running(sh, `${view}.goings`), faces.slice(1).map((f) => f - faces[0]))) why.push(`${S.tag} ${F.id}: the running sizes along its floor aren't the model's ${of("R").length ? "riser faces" : "nosings"}`);
      }
      for (const Q of S.strings) {
        const entry = Object.entries(S.marked).find(([, x]) => x.mark === Q.mark), sh = entry && ofStair(S.tag).find((s) => s.meta.views.some((v) => v.id === entry[0]));
        if (!entry || !sh) {
          why.push(`${S.tag}: string mark ${Q.mark} isn't laid flat on a sheet`);
          continue;
        }
        const shown = running(sh, `${entry[0]}.marks`);
        if (!alike(shown, entry[1].run)) why.push(`${S.tag}: string mark ${Q.mark}'s marks on its sheet aren't the ones measured`);
        const cuts = (set.model.parts[Q.index].cuts ?? []).length;
        if (!Q.housed && (shown.length !== cuts + 1 || Math.abs(shown.at(-1)! - set.parts[Q.index].L) > 0.06)) why.push(`${S.tag}: string mark ${Q.mark} has ${cuts} step cuts and is ${mm(set.parts[Q.index].L)} long, but its sheet marks ${shown.length} points ending at ${mm(shown.at(-1) ?? 0)}`);
      }
      const ok = S.flights.flatMap((F) => [F.pitch, 90 - F.pitch, 90]).map((v) => Math.round(v * 10) / 10);
      for (const sh of ofStair(S.tag)) for (const p of sh.prims) if (p.t === "text") for (const m of p.s.matchAll(/(\d+(?:\.\d+)?)°/g)) if (!ok.includes(Number(m[1]))) why.push(`sheet ${sh.meta.sheet}: "${p.s}" says ${m[1]}°, but ${S.tag}'s angles are ${[...new Set(ok)].join("°, ")}°`);
    }
    add("F10", why);
  }
  return out;
}

const PLAIN: Record<string, string> = {
  A1: "a page isn't A3, or something is off the page",
  A2: "the title block is missing something",
  A3: "the revision table doesn't match the title block",
  A4: "a view's title or scale isn't written",
  A6: "some writing overlaps other writing or a line",
  A8: "a chain of sizes doesn't add up to its overall, or a size is given twice",
  A9: "a size doesn't start on a line of the frame",
  A10: "some writing is too small",
  A11: "the line weights are wrong",
  A13: "the schedule's sizes don't match the model",
  A14: "a standing note is missing",
  A16: "the DXF file didn't read back",
  A21: "the title block has an empty box",
  F1: "a size doesn't measure what the model has",
  F2: "a sheet's scale isn't stated or doesn't match",
  F3: "a size runs over the frame or across a wall",
  F4: "the plan and an elevation disagree",
  F5: "a member's mark doesn't match its table or the model",
  F6: "a roof's schedule doesn't count or measure what its model has",
  F7: "a roof's rafter centres on its plan aren't the model's",
  F8: "an angle on a roof's sheets isn't the model's",
  F9: "a stair's schedule doesn't count or measure what its model has",
  F10: "a stair's levels, goings, string marks or angles on its sheets aren't the model's",
};
/** The failed checks in plain words, with the first detail of each. */
export const plainFailures = (cs: Check[]) => cs.filter((c) => !c.ok).map((c) => `${PLAIN[c.id] ?? `check ${c.id} failed`}${c.why[0] ? ` (${c.why[0]})` : ""}`).join("; ");
