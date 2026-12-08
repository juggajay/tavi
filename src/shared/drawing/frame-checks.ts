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
//      plan, section and rafters say them;
//   F17 (a hip or hip-and-valley roof) each ridge laid flat is sized to the centre of every rafter that lands square on
//      its side; each cheek cut seen from above has the corners its solid's top edge has, and its angle; each section
//      through a hip or a valley gives the angle of each roof plane to its square top and how far that comes down its
//      face; section A's levels are the ridge's top and underside above the plates, and its top above the floor is
//      the solid's: all measured again here from the roof's own solids and planes.
// A stair's sheets (stair-sheets.ts) have F1 to F3 on their own views, and their own:
//   F9 its schedule counts what the stair has, mark by mark, at the model's lengths, every length written;
//   F10 each flight's levels are its treads' tops and its running sizes its riser faces (or nosings), measured again
//      from the model's solids here, every one and no other; each string's marks along its edge are the ones its
//      view was drawn from, as many as the model's step cuts, ending at its length; every angle written is a flight's;
//   F16 the sizes across each flight on its plan are its strings' faces; a framed landing's running sizes are its
//      trimmers' and joists' centres from its frame's corner, ending at the frame's size, and its levels are tops or
//      undersides of its own members; each guard's running sizes are its balusters' faces from where its set-out
//      starts, its newels' heights, its height above the nosings and its count are the solids', and every baluster's
//      long and short sides are in its table: all measured again from the solids here.
// A floor frame's or a deck's sheets (platform-sheets.ts) have F1 to F3 on their own views, and their own:
//   F11 its member schedule counts what the model has, mark by mark, at the model's lengths, and its cutting list has
//      every mark in one row whose section, length and count are the model's, every row written;
//   F12 every mark is on a plan, pointing at a member with that number (a cover of many different boards: in its rows
//      table instead);
//   F13 the running sizes on its plans are the model's, measured again from the solids here (post lines, bearer lines,
//      joist centres, blocking rows), every one and no other, from the set-out corner, the last one the frame's overall
//      size that way, which the joist plan also writes as a size;
//   F14 the levels on section A are tops of the model's solids, and the top of its posts, bearers, joists and cover
//      are among them.
// A ceiling frame's sheets (ceiling-sheets.ts) and a pergola's (pergola-sheets.ts) have F11 and F12 as they are, and:
//   F13 the same, by their own set-out: a ceiling's joist runs and beams (and its batten rows, on the plan or in their
//      table); a pergola's post lines, beam lines and rafter centres, on a frame measured over its supports;
//   F14 a ceiling's levels are tops of solids above the joists' underside, whose height above the floor is written; a
//      pergola's levels on each elevation are tops of solids (or a beam's underside) and include that row's;
//   F15 the cuts and joins written are where the solids have them, measured again here: a ceiling's laps; a pergola's
//      birdsmouths and housings along each member laid flat, its seats and housings at each joint, its braces' reach,
//      its battens along a rafter, and every angle.
import { type Check, checkSet } from "./checks.js";
import type { DrawingSet } from "./sheets.js";
import { type Box, type DimMeta, type DxfFile, type P2, type Text, type ViewMeta, mm, segHitsBox, textBox } from "./prims.js";
import { ELEVATION_SCALES, type FrameWallInfo, PLAN_SCALES, onSetOut, toPlan } from "./frames.js";
import { ROOF_DETAIL_SCALES, ROOF_PLAN_SCALES, ROOF_SECTION_SCALES } from "./roof-sheets.js";
import { STAIR_DETAIL_SCALES, STAIR_SCALES } from "./stair-sheets.js";
import { HIP_CUT_SCALES, hipAngles, hullOf, planeCentres, sectionPlate } from "./hip-sheets.js";
import { PLATFORM_DETAIL_SCALES, PLATFORM_SCALES, type PlatformInfo, isBearer, isJoist, onPlan } from "./platform-sheets.js";
import { apply, applyDir, invert } from "../model3d/math.js";
import { buildModel } from "../model3d/build.js";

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

/** Where a page point is in the view's own model coordinates (past a break in a long member: the length taken out put back). */
const toModel = (v: ViewMeta, p: P2): P2 => {
  const u = (p[0] - v.ox) / v.k, brk = v.geometry?.brk;
  return [brk && u > brk.u0 + 1e-6 ? u + (brk.u1 - brk.u0) - brk.gap / v.k : u, (p[1] - v.oy) / v.k];
};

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
  const add = (id: string, why: string[], plain?: string) => out.push({ id, ok: !why.length, why: [...new Set(why)], ...(plain ? { plain } : {}) });
  const sheets = set.sheets;
  const wallOf = (view: string) => info.walls.find((w) => w.view === view);
  // (a stair's views keep their stations the same way a roof's do)
  const platforms: PlatformInfo[] = [...info.floors, ...info.decks, ...info.ceilings, ...info.pergolas];
  const roofOf = (view: string) => info.roofs.find((r) => r.views[view]) ?? info.stairs.find((r) => r.views[view]) ?? platforms.find((r) => r.views[view]);
  const textAt = (sh: (typeof sheets)[number], box: Box) => sh.prims.find((p): p is Text => p.t === "text" && sameBox(textBox(p), box));
  const scalesFor = (sh: (typeof sheets)[number], v: ViewMeta): readonly number[] => {
    const k = sh.meta.frame?.kind;
    if (k === "plan") return PLAN_SCALES;
    if (k === "roof-plan") return ROOF_PLAN_SCALES;
    if (k?.startsWith("stair-")) return v.kind === "detail" ? STAIR_DETAIL_SCALES : STAIR_SCALES;
    if (k?.startsWith("floor-") || k?.startsWith("deck-") || k?.startsWith("ceiling-") || k?.startsWith("pergola-")) return v.kind === "ga" || v.kind === "section" ? PLATFORM_SCALES : [...PLATFORM_DETAIL_SCALES, ...PLATFORM_SCALES];
    // (a hip roof's cheek cuts and the sections through its hips are small things drawn large)
    if (k?.startsWith("roof-")) return v.kind === "detail" ? [...ROOF_DETAIL_SCALES, ...HIP_CUT_SCALES] : ROOF_SECTION_SCALES;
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
      // (a big hip roof's schedule runs over several sheets, each with its own rows: every mark once across them)
      const shs = ofRoof(R.tag).filter((s) => s.meta.frame?.kind === "roof-schedule");
      if (!shs.length) {
        why.push(`${R.tag} has no member schedule`);
        continue;
      }
      const want = new Map<number, number>();
      // (a hip roof's battens are listed plane by plane, not by mark: each plane's pieces and metres are the model's)
      const listsBattens = !!R.made.geom.skeleton;
      for (const x of R.members) if (!listsBattens || x.m.kind !== "batten") want.set(x.mark, (want.get(x.mark) ?? 0) + 1);
      if (listsBattens) {
        const said = shs.flatMap((s) => s.meta.frame!.battens ?? []), planes = R.made.facts.batten_planes?.filter((q) => q.pieces > 0) ?? [];
        const cells = new Set(shs.flatMap((s) => s.prims.flatMap((p) => (p.t === "text" && p.layer === "TABLES" ? [p.s] : []))));
        if (said.length !== planes.length) why.push(`${R.tag}: its schedule lists the battens on ${said.length} planes, the roof has them on ${planes.length}`);
        for (const q of planes) {
          const on = R.members.filter((x) => x.m.kind === "batten" && x.m.plane === q.plane), got = said.find((x) => x.plane === q.plane);
          // (modelled: counted again from the model's own battens; counted: the roof's own count)
          const pieces = on.length ? on.length : q.pieces, metres = on.length ? Math.round(on.reduce((t, x) => t + x.m.length, 0) / 10) / 100 : q.metres;
          if (!got || got.pieces !== pieces || Math.abs(got.metres - metres) > 0.011 || got.rows !== q.rows) why.push(`${R.tag}: the battens on ${q.plane} are listed as ${got ? `${got.rows} rows, ${got.pieces} pieces, ${got.metres} m` : "nothing"}, the model has ${q.rows} rows, ${pieces} pieces, ${metres} m`);
          else if (!cells.has(String(pieces)) || !cells.has(metres.toFixed(2)) || !cells.has(q.plane)) why.push(`${R.tag}: the battens' line for ${q.plane} isn't written in its schedule`);
        }
      }
      const listed = shs.flatMap((s) => s.meta.frame!.table ?? []);
      const got = new Map(listed.map((r) => [r.mark, r.qty]));
      if (listed.length !== want.size || got.size !== want.size || [...want].some(([mk, n]) => got.get(mk) !== n)) why.push(`${R.tag}: its schedule doesn't count what the roof has`);
      for (const sh of shs) {
        const cells = new Set(sh.prims.flatMap((p) => (p.t === "text" && p.layer === "TABLES" ? [p.s] : [])));
        for (const { mark, L } of sh.meta.frame!.lengths ?? []) {
          const model = lengthOf(mark);
          if (model === undefined || Math.abs(model - L) > 0.05) why.push(`${R.tag}: mark ${mark} is ${L} long in the schedule but ${model} in the model`);
          if (!cells.has(mm(L)) || !cells.has(String(mark)) || !cells.has(String(got.get(mark)))) why.push(`${R.tag}: mark ${mark}'s row isn't written in its schedule`);
        }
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
        // (a big roof's set-out table has the sheet after its plan to itself: read the plan's sheets together)
        const cells = ofRoof(R.tag).filter((s) => s.meta.frame?.kind === "roof-plan").flatMap((s) => s.prims).flatMap((q) => (q.t === "text" && q.layer === "TABLES" ? (q.s.match(/\d+(?:\.\d+)?/g) ?? []) : []));
        for (const plane of R.made.geom.planes) {
          const want = planeCentres(R, plane.id).filter((c) => Math.abs(c) > 0.5).map((c) => Math.abs(c)).sort((a, b) => a - b);
          // (as running sizes along its eave; an inner plane's in the set-out table, each one written there)
          const listed = sh.meta.frame!.setOut?.find((q) => q.plane === plane.id);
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
      // (a hip roof whose planes have pitches of their own: each plane's pitch, plumb cut and rise too)
      const planePitches = R.made.geom.skeleton ? [...new Set(R.made.geom.planes.map((q) => q.pitch))].filter((q) => q !== p) : [];
      const okAll = [...ok, ...planePitches.flatMap((q) => [q, 90 - q].map((v) => Math.round(v * 10) / 10))], pers = [per, ...planePitches.map((q) => Math.round(Math.tan((q * Math.PI) / 180) * 1000))];
      const texts = (sh: (typeof sheets)[number]) => sh.prims.flatMap((q) => (q.t === "text" ? [q.s] : []));
      for (const sh of ofRoof(R.tag)) {
        for (const s of texts(sh)) {
          for (const m of s.matchAll(/(\d+(?:\.\d+)?)°/g)) if (!okAll.includes(Number(m[1])) && !own.includes(Number(m[1]))) why.push(`sheet ${sh.meta.sheet}: "${s}" says ${m[1]}°, but ${R.tag}'s angles are ${ok.join("°, ")}°`);
          for (const m of s.matchAll(/(\d+) (?:RISE )?IN 1000/g)) if (!pers.includes(Number(m[1]))) why.push(`sheet ${sh.meta.sheet}: "${s}" says ${m[1]} in 1000, but ${R.tag}'s is ${per}`);
        }
        const all = texts(sh).join(" ");
        const need = sh.meta.frame?.kind === "roof-rafters" ? [`${ok[1]}°`, `${ok[0]}°`] : sh.meta.frame?.kind === "roof-plan" || sh.meta.frame?.kind === "roof-section" ? [`${ok[0]}° PITCH`] : [];
        for (const n of need) if (!all.includes(n)) why.push(`sheet ${sh.meta.sheet}: ${R.tag}'s ${n} isn't written on it`);
      }
    }
    add("F8", why);
  }
  // F17: a hip roof's ridges, cheek cuts, backing bevels and ridge levels are the model's, measured again here from
  // the roof's own solids (made again from its values, in its own place) and its planes
  if (info.roofs.some((R) => R.made.geom.skeleton)) {
    const why: string[] = [];
    const uniq = (xs: number[]) => [...xs].sort((a, b) => a - b).filter((v, i, a) => !i || v - a[i - 1] > 0.05);
    const alike = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 0.06);
    const r1 = (v: number) => Math.round(v * 10) / 10, dot = (p: number[], q: number[]) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
    for (const R of info.roofs) {
      if (!R.made.geom.skeleton) continue;
      const g = R.made.geom, own = buildModel(R.made.payload).parts, mine = ofRoof(R.tag), drawn = R.drawn ?? { ridges: {}, cheeks: {}, tops: {} };
      // (a member of the roof by its part in the set drawn: the roof's own parts are in the same order)
      const k = (index: number) => R.members.findIndex((x) => x.index === index);
      /** A part's corners in another part's own frame (along it, across its thickness, up from its underside). */
      const inOwn = (of: number, i: number) => { const inv = invert(own[of].frame); return own[i].polys.flatMap((q) => q.v.map((v) => apply(inv, v))); };
      const ext = (vs: number[][]) => ({ lo: [0, 1, 2].map((i) => Math.min(...vs.map((v) => v[i]))), hi: [0, 1, 2].map((i) => Math.max(...vs.map((v) => v[i]))) });
      const sheetOf = (view: string) => mine.find((s) => s.meta.views.some((v) => v.id === view));
      const textsOf = (view: string) => (sheetOf(view)?.prims ?? []).flatMap((p) => (p.t === "text" && p.view === view ? [p.s] : []));
      // ---- each ridge laid flat: the centre of every rafter that lands square on its side, from one of its ends ----
      const ridges = R.members.filter((x) => x.m.kind === "ridge");
      if (ridges.length && !Object.keys(drawn.ridges).length) why.push(`${R.tag}: its ridge isn't laid flat on any sheet`);
      for (const [view, index] of Object.entries(drawn.ridges)) {
        const sh = sheetOf(view), r = k(index);
        if (!sh || r < 0) { why.push(`${R.tag}: a ridge's view has no sheet`); continue; }
        const box = ext(inOwn(r, r)), L = box.hi[0] - box.lo[0], want: number[] = [];
        own.forEach((_, j) => {
          // (a collar tie under the ridge, or an underpurlin, never lands on it)
          if (j === r || R.members[j].m.kind === "collar_tie" || R.members[j].m.kind === "underpurlin") return;
          const vs = inOwn(r, j), e = ext(vs);
          const gap = Math.min(...vs.map((v) => Math.hypot(...[0, 1, 2].map((i) => Math.max(box.lo[i] - v[i], 0, v[i] - box.hi[i])))));
          if (gap <= 1 && e.hi[0] - e.lo[0] <= R.members[j].m.size[1] + 1 && e.lo[0] > box.lo[0] - 1 && e.hi[0] < box.hi[0] + 1) want.push((e.lo[0] + e.hi[0]) / 2 - box.lo[0]);
        });
        const got = sh.meta.dims.filter((d) => d.chain === `${view}.lands~running`).map((d) => d.value).sort((a, b) => a - b);
        const one = uniq([...want.filter((s) => s > 0.5 && s < L - 0.5), L]), other = uniq([...want.map((s) => L - s).filter((s) => s > 0.5 && s < L - 0.5), L]);
        if (want.length && !alike(got, one) && !alike(got, other)) why.push(`${R.tag}: ridge mark ${R.members[r].mark}'s running sizes ${got.slice(0, 4).map(mm).join(", ")}... aren't where its rafters land in the model ${one.slice(0, 4).map(mm).join(", ")}...`);
        if (!want.length && got.length) why.push(`${R.tag}: ridge mark ${R.members[r].mark} has running sizes, but no rafter lands on its side in the model`);
      }
      // ---- each cheek cut seen from above: its corners across the top edge, the long point past the short ----
      for (const [view, { index, end }] of Object.entries(drawn.cheeks)) {
        const sh = sheetOf(view), m = k(index);
        if (!sh || m < 0) { why.push(`${R.tag}: a cheek cut's view has no sheet`); continue; }
        const vs = inOwn(m, m), e = ext(vs), T = e.hi[1] - e.lo[1];
        // the top face's corners at that end: from the further of its two sides' corners, to the end (its outline's
        // corners: a point part way along one straight cut, where the solid's faces were split, is not one)
        const top = hullOf(vs.filter((v) => e.hi[2] - v[2] < 0.05).map((v): P2 => [v[0], v[1]])), hi = end === "high", far = (ps: number[][]) => (hi ? Math.max(...ps.map((p) => p[0])) : Math.min(...ps.map((p) => p[0])));
        const near = top.filter((v) => v[1] - e.lo[1] < 0.05), other = top.filter((v) => e.hi[1] - v[1] < 0.05);
        if (!near.length || !other.length) { why.push(`${R.tag}: mark ${R.members[m].mark}'s top edge can't be measured at its ${end} end`); continue; }
        const cutoff = hi ? Math.min(far(near), far(other)) - 0.05 : Math.max(far(near), far(other)) + 0.05;
        const corners = top.filter((v) => (hi ? v[0] >= cutoff : v[0] <= cutoff));
        const along = uniq(corners.map((v) => v[0])), across = uniq(corners.map((v) => v[1]));
        const gaps = (xs: number[]) => xs.slice(1).map((x, i) => x - xs[i]).sort((a, b) => a - b);
        const dims = sh.meta.dims.filter((d) => d.view === view), size = (h: boolean) => dims.filter((d) => horizontal(d) === h).map((d) => d.value).sort((a, b) => a - b);
        if (!alike(size(true), gaps(along))) why.push(`${R.tag}: mark ${R.members[m].mark}'s cheek cut at its ${end} end is sized ${size(true).map(mm).join(", ")} along its edge, the model measures ${gaps(along).map(mm).join(", ")}`);
        if (!alike(size(false), gaps(across)) || Math.abs(size(false).reduce((a, b) => a + b, 0) - T) > 0.06) why.push(`${R.tag}: mark ${R.members[m].mark}'s cheek cut at its ${end} end is sized ${size(false).map(mm).join(", ")} across its thickness, the model measures ${gaps(across).map(mm).join(", ")}`);
        // every angle written is the angle of a line between two of those corners that lie on the hull one after another
        const ok = new Set<number>();
        for (const a of corners) for (const b of corners) if (Math.abs(a[0] - b[0]) > 0.05 && Math.abs(a[1] - b[1]) > 0.05) ok.add(r1((Math.atan2(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) * 180) / Math.PI));
        const said = textsOf(view).flatMap((s) => [...s.matchAll(/(\d+(?:\.\d+)?)° OFF SQUARE/g)].map((x) => Number(x[1])));
        if (!said.length) why.push(`${R.tag}: mark ${R.members[m].mark}'s cheek cut at its ${end} end has no angle written`);
        for (const a of said) if (!ok.has(a)) why.push(`${R.tag}: mark ${R.members[m].mark}'s cheek cut at its ${end} end is written ${a}° off square, the model measures ${[...ok].join("°, ")}°`);
      }
      // ---- each section through a hip or a valley: the angle of each roof plane to its square top ----
      const hips = R.members.filter((x) => x.m.kind === "hip" || x.m.kind === "valley");
      if (hips.length && !Object.keys(drawn.tops).length) why.push(`${R.tag}: its hips' backing bevel isn't drawn on any sheet`);
      for (const [view, index] of Object.entries(drawn.tops)) {
        const sh = sheetOf(view), m = k(index), line = m < 0 ? undefined : g.skeleton!.lines.find((l) => l.id === R.members[m].m.id);
        if (!sh || !line) { why.push(`${R.tag}: a section through a hip has no sheet`); continue; }
        const f = own[m].frame, axis = (d: [number, number, number]) => applyDir(f, d), across = axis([0, 1, 0]), up = axis([0, 0, 1]), T = R.members[m].m.size[1];
        const want = line.planes.map((id) => {
          // (the plane's normal, turned from the roof's own plan frame into the model as the roof is placed)
          const P = g.planes.find((q) => q.id === id)!, p = (P.pitch * Math.PI) / 180, [dx, dy] = g.r.dir, u = [P.up[0] * dx - P.up[1] * dy, P.up[0] * dy + P.up[1] * dx];
          const n = [-u[0] * Math.sin(p), -u[1] * Math.sin(p), Math.cos(p)], angle = (Math.atan2(Math.abs(dot(n, across)), dot(n, up)) * 180) / Math.PI;
          return { angle, down: (T / 2) * Math.tan((angle * Math.PI) / 180) };
        });
        const said = textsOf(view).flatMap((s) => [...s.matchAll(/^(\d+(?:\.\d+)?)° TO ITS TOP$/g)].map((x) => Number(x[1]))).sort((a, b) => a - b);
        if (!alike(said, want.map((q) => r1(q.angle)).sort((a, b) => a - b))) why.push(`${R.tag}: mark ${R.members[m].mark}'s planes are written ${said.join("°, ")}° to its top, the model measures ${want.map((q) => r1(q.angle)).join("°, ")}°`);
        const dims = sh.meta.dims.filter((d) => d.view === view);
        for (const d of dims.filter((x) => !horizontal(x))) if (!want.some((q) => Math.abs(q.down - d.value) < 0.06)) why.push(`${R.tag}: mark ${R.members[m].mark}'s bevel is sized ${mm(d.value)} down its face, the model measures ${want.map((q) => mm(q.down)).join(", ")}`);
        if (!dims.some((d) => !horizontal(d))) why.push(`${R.tag}: mark ${R.members[m].mark}'s bevel isn't sized down its face`);
        for (const d of dims.filter(horizontal)) if (Math.abs(d.value - T) > 0.06) why.push(`${R.tag}: mark ${R.members[m].mark} is sized ${mm(d.value)} thick on its section, the model has ${mm(T)}`);
      }
      // ---- section A: the ridge's top and underside above the top of the plates, and its top above the floor ----
      // (the top of the plate section A's rafter bears on: with different plate heights, its own plane's)
      const sec = mine.find((s) => s.meta.frame?.kind === "roof-section"), z0 = sec ? sectionPlate(R) : g.r.front.z;
      if (sec && ridges.length && R.members.some((x) => x.m.kind === "rafter")) {
        const tops = ridges.map((x) => own[k(x.index)].bbox.max[2]), unders = ridges.map((x) => own[k(x.index)].bbox.min[2]), high = R.members.map((x) => own[k(x.index)].bbox.max[2]);
        const levels = sec.meta.dims.filter((d) => d.chain === `${sec.meta.frame!.view}.levels~running`).map((d) => d.value);
        if (!levels.length) why.push(`${R.tag}: section A doesn't give the ridge's level`);
        for (const z of levels) if (![...tops, ...unders, ...high].some((v) => Math.abs(v - z0 - z) < 0.06)) why.push(`${R.tag}: level ${mm(z)} on section A isn't the top or the underside of a ridge, or the top of a rafter, above the plates`);
        if (levels.length && !levels.some((z) => tops.some((v) => Math.abs(v - z0 - z) < 0.06))) why.push(`${R.tag}: the top of its ridge (${mm(tops[0] - z0)} above the plates) isn't among section A's levels`);
        const said = sec.prims.flatMap((p) => (p.t === "text" ? [...p.s.matchAll(/^ITS TOP (\d+(?:\.\d+)?) ABOVE FLOOR$/g)].map((x) => Number(x[1])) : []));
        if (levels.length && !said.length) why.push(`${R.tag}: the ridge's top above the floor isn't written on section A`);
        for (const z of said) if (!tops.some((v) => Math.abs(Number(mm(v)) - z) < 0.051)) why.push(`${R.tag}: the ridge's top is written as ${z} above the floor, the model has it at ${tops.map(mm).join(", ")}`);
      }
    }
    add("F17", why);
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
      // (a stair that is a piece of an arrangement: its own parts, as its values make them, before it is turned and placed)
      const ids = S.made.payload.parts.map((p) => p.id), box = (i: number) => S.built.parts[i].bbox;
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
        const cuts = (S.made.payload.parts[Q.index].cuts ?? []).length;
        if (!Q.housed && (shown.length !== cuts + 1 || Math.abs(shown.at(-1)! - S.parts[Q.index].L) > 0.06)) why.push(`${S.tag}: string mark ${Q.mark} has ${cuts} step cuts and is ${mm(S.parts[Q.index].L)} long, but its sheet marks ${shown.length} points ending at ${mm(shown.at(-1) ?? 0)}`);
      }
      const ok = S.flights.flatMap((F) => [F.pitch, 90 - F.pitch, 90]).map((v) => Math.round(v * 10) / 10);
      for (const sh of ofStair(S.tag)) for (const p of sh.prims) if (p.t === "text") for (const m of p.s.matchAll(/(\d+(?:\.\d+)?)°/g)) if (!ok.includes(Number(m[1]))) why.push(`sheet ${sh.meta.sheet}: "${p.s}" says ${m[1]}°, but ${S.tag}'s angles are ${[...new Set(ok)].join("°, ")}°`);
    }
    add("F10", why);
  }
  // F16: where the strings sit across each flight, the landing's frame and its levels, and each guard's set-out,
  // heights and baluster lengths are the model's, measured again from the solids here
  if (info.stairs.length) {
    const why: string[] = [];
    const running = (sh: (typeof sheets)[number], chain: string) => sh.meta.dims.filter((d) => d.chain === `${chain}~running`).map((d) => d.value).sort((a, b) => a - b);
    const alike = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 0.06);
    const uniq = (xs: number[]) => [...xs].sort((a, b) => a - b).filter((v, i, a) => !i || v - a[i - 1] > 0.05);
    for (const S of info.stairs) {
      const model = S.made.payload.parts, box = (i: number) => S.built.parts[i].bbox, mine = ofStair(S.tag);
      const written = mine.map((s) => s.prims.flatMap((p) => (p.t === "text" ? [p.s] : [])).join(" ")).join(" ");
      const named = (re: RegExp) => model.flatMap((p, i) => (re.test(p.id) ? [i] : []));
      // ---- the strings across each flight, on the plan ----
      const plan = mine.find((s) => s.meta.frame?.kind === "stair-plan"), pv = plan?.meta.views.find((v) => v.id === plan.meta.frame!.view);
      for (const F of S.flights) {
        const t = (F.turn * Math.PI) / 180, ux = Math.round(Math.cos(t)), a = Math.abs(ux) > 0.5 ? 1 : 0;
        const strings = model.flatMap((p, i) => (p.id.startsWith(`${F.id}-`) && (p.name === "Stringer" || p.name === "Carriage") ? [i] : []));
        const treads = named(new RegExp(`^${F.id}-T\\d+$`));
        const faces = uniq(strings.flatMap((i) => [box(i).min[a], box(i).max[a]])), edges = treads.flatMap((i) => [box(i).min[a], box(i).max[a]]);
        const dims = plan && pv ? plan.meta.dims.filter((d) => d.key.startsWith(`${S.tag}-plan-strings-${F.id}:`)) : [];
        const got = pv ? uniq(dims.flatMap((d) => [toModel(pv, d.line[0])[a], toModel(pv, d.line[1])[a]])) : [];
        for (const f of faces) if (!got.some((g) => Math.abs(g - f) < 0.06)) why.push(`${S.tag} ${F.id}: a string's face ${mm(f - faces[0])} across the flight isn't sized on the plan`);
        for (const g of got) if (![...faces, ...edges].some((f) => Math.abs(g - f) < 0.06)) why.push(`${S.tag} ${F.id}: the plan sizes ${mm(g - faces[0])} across the flight, where no string's face is`);
      }
      // ---- a framed landing: its set-out from the frame's corner, its levels ----
      const trimmers = model.flatMap((p, i) => (p.name === "Landing trimmer" ? [i] : [])), joists = model.flatMap((p, i) => (p.name === "Landing joist" ? [i] : [])), deck = model.findIndex((p) => p.name === "Landing deck");
      if (trimmers.length && joists.length && deck >= 0) {
        const sh = mine.find((s) => s.meta.frame?.kind === "stair-landing"), view = sh?.meta.frame?.view;
        if (!sh || !view) why.push(`${S.tag}: its landing's frame has no sheet`);
        else {
          const frame = [...trimmers, ...joists], lo = [0, 1].map((i) => Math.min(...frame.map((p) => box(p).min[i]))), hi = [0, 1].map((i) => Math.max(...frame.map((p) => box(p).max[i])));
          // (trimmers are spaced along the way they are narrow; joists along the other)
          const t0 = box(trimmers[0]), a = t0.max[0] - t0.min[0] <= t0.max[1] - t0.min[1] ? 0 : 1, c = 1 - a;
          const centres = (ps: number[], i: number) => uniq(ps.map((p) => (box(p).min[i] + box(p).max[i]) / 2 - lo[i]));
          for (const [id, want, what] of [["trimmers", [...centres(trimmers, a), hi[a] - lo[a]], "trimmers"], ["joists", [...centres(joists, c), hi[c] - lo[c]], "joists"]] as const) {
            const got = running(sh, `${view}.${id}`);
            if (!alike(got, uniq([...want]))) why.push(`${S.tag}: the landing's ${what} on its plan ${got.slice(0, 4).map(mm).join(", ")}... aren't the model's ${uniq([...want]).slice(0, 4).map(mm).join(", ")}...`);
          }
          const all = model.flatMap((p, i) => (/^L-/.test(p.id) ? [i] : [])), ok = all.flatMap((i) => [box(i).min[2], box(i).max[2]]);
          const levels = mine.flatMap((s) => s.meta.dims.filter((d) => d.chain === `${S.tag}LS.levels~running`).map((d) => d.value));
          if (!levels.length) why.push(`${S.tag}: its landing's levels aren't given`);
          for (const z of levels) if (!ok.some((v) => Math.abs(v - z) < 0.06)) why.push(`${S.tag}: landing level ${mm(z)} isn't the top or the underside of any of its members`);
          if (levels.length && !levels.some((z) => Math.abs(z - box(deck).max[2]) < 0.06)) why.push(`${S.tag}: the top of the landing's deck (${mm(box(deck).max[2])}) isn't among its levels`);
          for (const m of written.matchAll(/TOP OF DECK (\d+(?:\.\d+)?) ABOVE THE LOWER FLOOR/g)) if (Math.abs(Number(m[1]) - Number(mm(box(deck).max[2]))) > 0.051) why.push(`${S.tag}: the landing's deck is written as ${m[1]} above the lower floor, the model has it at ${mm(box(deck).max[2])}`);
        }
      }
      // ---- each guard: its balusters from where the set-out starts, its heights, its balusters' lengths ----
      const guardIds = [...new Set(model.flatMap((p) => /^(F\d+-G[LR])-/.exec(p.id)?.[1] ?? []))];
      for (const id of guardIds) if (!Object.values(S.guarded).some((g) => g.ids.includes(id))) why.push(`${S.tag}: guard ${id} isn't drawn on any sheet`);
      for (const [view, G] of Object.entries(S.guarded)) {
        const sh = mine.find((s) => s.meta.views.some((v) => v.id === view));
        if (!sh) { why.push(`${S.tag}: guard ${G.ids[0]} has no sheet`); continue; }
        const id = G.ids[0], F = S.flights.find((x) => id.startsWith(`${x.id}-`))!, t = (F.turn * Math.PI) / 180, ux = Math.round(Math.cos(t)), uy = Math.round(Math.sin(t));
        const pts = (i: number) => S.built.parts[i].polys.flatMap((q) => q.v.map((v) => [v[0] * ux + v[1] * uy, v[2]] as P2));
        const ext = (i: number) => { const ps = pts(i), us = ps.map((p) => p[0]), u0 = Math.min(...us), u1 = Math.max(...us), top = (u: number) => Math.max(...ps.filter((p) => Math.abs(p[0] - u) < 0.05).map((p) => p[1])); return { u0, u1, z0: Math.min(...ps.map((p) => p[1])), z1: Math.max(...ps.map((p) => p[1])), lo: top(u0), hi: top(u1) }; };
        const newels = named(new RegExp(`^${id}-N\\d+$`)).map(ext).sort((p, q) => p.u0 - q.u0), rail = named(new RegExp(`^${id}-H$`)).map(ext)[0], bals = named(new RegExp(`^${id}-B\\d+$`)).map(ext).sort((p, q) => p.u0 - q.u0);
        const treads = named(new RegExp(`^${F.id}-T\\d+$`)).map(ext).sort((p, q) => p.u0 - q.u0), risers = named(new RegExp(`^${F.id}-R\\d+$`)).map(ext).sort((p, q) => p.u0 - q.u0);
        const start = risers.length ? risers[0].u0 : treads[0].u0, origin = newels.length ? newels[0].u1 : rail ? rail.u0 : start;
        const end = newels.length > 1 ? [newels.at(-1)!.u0] : rail && bals.length ? [rail.u1] : [];
        const want = uniq([...bals.map((q) => q.u0), ...end].map((u) => u - origin).filter((u) => Math.abs(u) > 0.5)), got = running(sh, `${view}.balusters`);
        if (bals.length && !alike(got, want)) why.push(`${S.tag}: guard ${id}'s running sizes ${got.slice(0, 4).map(mm).join(", ")}... aren't its balusters' faces in the model ${want.slice(0, 4).map(mm).join(", ")}...`);
        const texts = sh.prims.flatMap((p) => (p.t === "text" && p.view === view ? [p.s] : [])).join(" ");
        for (const m of texts.matchAll(/(\d+) BALUSTERS /g)) if (Number(m[1]) !== bals.length) why.push(`${S.tag}: guard ${id} is said to have ${m[1]} balusters, the model has ${bals.length}`);
        if (bals.length && !/\d+ BALUSTERS /.test(texts)) why.push(`${S.tag}: guard ${id}'s balusters aren't counted on its sheet`);
        // its top above the line of the nosings, plumb, at every tread
        const top = rail ?? bals[0];
        if (top) {
          const hs = treads.map((q) => top.lo + ((top.hi - top.lo) * (q.u0 - top.u0)) / (top.u1 - top.u0) - q.z1);
          const heights = [...texts.matchAll(/(?:ITS TOP|BALUSTER TOPS) (\d+(?:\.\d+)?) PLUMB/g)].map((m) => Number(m[1]));
          if (!heights.length) why.push(`${S.tag}: guard ${id}'s height above the nosings isn't written`);
          for (const h of heights) if (!hs.every((v) => Math.abs(Number(mm(v)) - h) < 0.051)) why.push(`${S.tag}: guard ${id}'s top is written as ${h} above the nosing line, the model measures ${mm(hs[0])}`);
        }
        // each newel's height beside it; where the lower one starts
        newels.forEach((q, n) => {
          const d = sh.meta.dims.find((x) => x.key.startsWith(`${S.tag}-${id}-N${n + 1}:z:`));
          if (!d || Math.abs(d.value - (q.z1 - q.z0)) > 0.06) why.push(`${S.tag}: guard ${id}'s newel ${n + 1} is ${mm(q.z1 - q.z0)} high in the model, ${d ? mm(d.value) : "not sized"} on its sheet`);
        });
        for (const m of texts.matchAll(/THE LOWER ONE STARTS (?:AT|(\d+(?:\.\d+)?) (PAST|BEFORE)) /g)) {
          const d = newels.length ? newels[0].u0 - start : NaN, w = m[1] === undefined ? 0 : Number(m[1]) * (m[2] === "PAST" ? 1 : -1);
          if (!(Math.abs(Number(mm(d)) - w) < 0.051)) why.push(`${S.tag}: guard ${id}'s lower newel is written ${m[1] ?? 0} ${m[2] ?? "at"} the start of the flight, the model has it ${mm(d)} past`);
        }
        // every baluster's long and short sides in the table
        const cells = new Set(mine.filter((s) => s.meta.frame?.kind === "stair-guard").flatMap((s) => s.prims.flatMap((p) => (p.t === "text" && p.layer === "TABLES" ? [p.s] : []))));
        for (const q of bals) for (const v of [Math.max(q.lo, q.hi) - q.z0, Math.min(q.lo, q.hi) - q.z0]) if (!cells.has(mm(v))) { why.push(`${S.tag}: guard ${id} has a baluster with a side ${mm(v)} long, which its table doesn't give`); break; }
      }
    }
    add("F16", why);
  }
  // ---- a floor frame's, a deck's, a ceiling frame's or a pergola's own sheets ----
  if (platforms.length) {
    const f11: string[] = [], f12: string[] = [], f13: string[] = [], f14: string[] = [], f15: string[] = [];
    const uniq = (xs: number[]) => [...xs].sort((a, b) => a - b).filter((v, i, a) => !i || v - a[i - 1] > 0.05);
    const alike = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 0.06);
    const dot3 = (p: number[], q: number[]) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
    for (const P of platforms) {
      const mine = sheets.filter((s) => s.meta.frame?.[P.kind] === P.tag);
      const cellsOf = (shs: typeof sheets) => new Set(shs.flatMap((s) => s.prims.flatMap((p) => (p.t === "text" && p.layer === "TABLES" ? [p.s] : []))));
      // (the model's own count of each mark: a frame of one of these kinds is drawn alone, so every part is its)
      const want = new Map<number, number>();
      for (const p of set.parts) want.set(p.mark, (want.get(p.mark) ?? 0) + 1);
      // F11: the member schedule
      const sched = mine.filter((s) => s.meta.frame?.table);
      const got = new Map(sched.flatMap((s) => s.meta.frame!.table!).map((r) => [r.mark, r.qty]));
      if (!sched.length) f11.push(`${P.tag} has no member schedule`);
      else if (got.size !== want.size || [...want].some(([mk, n]) => got.get(mk) !== n)) f11.push(`${P.tag}: its schedule doesn't count what the model has`);
      for (const sh of sched) {
        const cells = cellsOf([sh]);
        for (const { mark, L } of sh.meta.frame!.lengths ?? []) {
          const model = lengthOf(mark);
          if (model === undefined || Math.abs(model - L) > 0.05) f11.push(`${P.tag}: mark ${mark} is ${L} long in the schedule but ${model} in the model`);
          if (!cells.has(mm(L)) || !cells.has(String(mark)) || !cells.has(String(got.get(mark)))) f11.push(`${P.tag}: mark ${mark}'s row isn't written in its schedule`);
        }
      }
      // F11: the cutting list: every mark in one row; a row's section, length and count the model's
      const lists = mine.filter((s) => s.meta.frame?.kind === `${P.kind}-list`), cuts = lists.flatMap((s) => s.meta.frame?.cuts ?? []);
      if (!cuts.length) f11.push(`${P.tag} has no cutting list`);
      else {
        const cells = cellsOf(lists), rowOf = new Map<number, number>();
        cuts.forEach((r, i) => {
          for (const mk of r.marks) {
            if (rowOf.has(mk)) f11.push(`${P.tag}: mark ${mk} is in two rows of its cutting list`);
            rowOf.set(mk, i);
            const p = set.parts.find((x) => x.mark === mk);
            if (!p || Math.abs(p.L - r.L) > 0.05 || Math.abs(p.W - r.W) > 0.05 || Math.abs(p.T - r.T) > 0.05) f11.push(`${P.tag}: mark ${mk} is ${p ? `${mm(p.W)} x ${mm(p.T)}, ${mm(p.L)} long` : "not"} in the model, but in a cutting list row of ${mm(r.W)} x ${mm(r.T)}, ${mm(r.L)} long`);
          }
          const n = r.marks.reduce((t, mk) => t + (want.get(mk) ?? 0), 0);
          if (n !== r.qty) f11.push(`${P.tag}: the cutting list has ${r.qty} of ${mm(r.W)} x ${mm(r.T)} at ${mm(r.L)}, the model ${n}`);
          if (!cells.has(mm(r.L)) || !cells.has(String(r.qty)) || !cells.has(`${mm(r.W)} x ${mm(r.T)}`)) f11.push(`${P.tag}: the row for ${mm(r.W)} x ${mm(r.T)} at ${mm(r.L)} isn't written in its cutting list`);
        });
        for (const mk of want.keys()) if (!rowOf.has(mk)) f11.push(`${P.tag}: mark ${mk} isn't in its cutting list`);
      }
      // (each part as it measures on the plan: its box, its heights, the way its length runs)
      const a = P.bearerWay, c = 1 - a;
      const solid = set.model.parts.map((p, i) => {
        const pts = set.built.parts[i].polys.flatMap((q) => q.v), on = pts.map((v) => onPlan(P, v));
        const box: Box = [Math.min(...on.map((q) => q[0])), Math.min(...on.map((q) => q[1])), Math.max(...on.map((q) => q[0])), Math.max(...on.map((q) => q[1]))];
        return { index: i, name: p.name, mark: set.parts[i].mark, box, z0: Math.min(...pts.map((v) => v[2])), z1: Math.max(...pts.map((v) => v[2])), plumb: p.grain === "z" };
      });
      type Solid = (typeof solid)[number];
      const mid = (b: Box, i: number) => (b[i] + b[i + 2]) / 2;
      // F12: every mark on a plan, each pointing at a member with that number
      const shown = new Set<number>();
      for (const sh of mine.filter((s) => s.meta.frame?.kind === `${P.kind}-plan` || s.meta.frame?.kind === `${P.kind}-cover`)) {
        for (const v of sh.meta.views.filter((x) => x.kind === "ga")) {
          for (const p of sh.prims) {
            if (p.t !== "text" || p.layer !== "BALLOONS" || p.view !== v.id) continue;
            const ring = sh.prims.find((q) => q.t === "circle" && !q.fill && q.layer === "BALLOONS" && Math.hypot(q.c[0] - p.at[0], q.c[1] - p.at[1]) < 0.01) as { c: P2; r: number } | undefined;
            const lead = ring && sh.prims.find((q) => q.t === "line" && q.layer === "BALLOONS" && Math.abs(Math.hypot(q.a[0] - ring.c[0], q.a[1] - ring.c[1]) - ring.r) < 0.01);
            const mark = Number(p.s);
            if (!lead || lead.t !== "line") {
              f12.push(`${P.tag}: mark ${mark} on ${v.title.toLowerCase()} has no leader to its member`);
              continue;
            }
            const tip = toModel(v, lead.b), at = solid.filter((m) => tip[0] >= m.box[0] - 0.05 && tip[0] <= m.box[2] + 0.05 && tip[1] >= m.box[1] - 0.05 && tip[1] <= m.box[3] + 0.05);
            if (at.some((m) => m.mark === mark)) shown.add(mark);
            else f12.push(`${P.tag}: mark ${mark} on ${v.title.toLowerCase()} points at ${[...new Set(at.map((m) => `${m.name} (${m.mark})`))].join(", ") || "nothing"}`);
          }
        }
        // (a cover of many different boards: each one's mark in the rows table beside its plan, in its MARKS column)
        if (sh.meta.frame?.kind === `${P.kind}-cover`) {
          const cells = sh.prims.filter((p): p is Text => p.t === "text" && p.layer === "TABLES"), heads = cells.filter((p) => p.s === "MARKS" && p.bold);
          const inCover = (m: Solid) => (P.kind === "ceiling" ? /batten$/i.test(m.name) : m.z0 >= (P.cover?.top ?? Infinity) - (P.cover?.thick ?? 0) - 0.05);
          for (const p of cells) if (/^\d+(?:(?: \+ |, )\d+)*$/.test(p.s) && heads.some((h) => Math.abs(h.at[0] - p.at[0]) < 0.01 && h.at[1] > p.at[1])) for (const n of p.s.split(/ \+ |, /)) if (solid.some((m) => m.mark === Number(n) && inCover(m))) shown.add(Number(n));
        }
      }
      for (const mk of want.keys()) if (!shown.has(mk)) f12.push(`${P.tag}: mark ${mk} (${set.parts.find((p) => p.mark === mk)?.label ?? "?"}) isn't marked on any of its plans`);
      // F13: the running sizes, measured again from the solids by each kind's own rules
      const from = (i: number, xs: number[]) => uniq(xs.map((x) => Math.abs(x - P.corner[i])).filter((x) => x > 0.5));
      const wayOf = (m: Solid): 0 | 1 => (m.box[2] - m.box[0] >= m.box[3] - m.box[1] ? 0 : 1);
      const extent = (ms: Solid[], i: number): [number, number] => (ms.length ? [Math.min(...ms.map((m) => m.box[i])), Math.max(...ms.map((m) => m.box[i + 2]))] : [0, 0]);
      type Chain = { id: string; view: string; axis: number; want: number[]; what: string; table?: string };
      let chains: Chain[], size: (i: number) => number, sizedOn: string, levelTops: number[] = [];
      const joists = solid.filter((m) => isJoist(m.name) && !m.plumb && (P.kind === "ceiling" || m.box[c + 2] - m.box[c] > m.box[a + 2] - m.box[a]));
      const under = joists.length ? Math.min(...joists.map((m) => m.z0)) : Infinity;
      const posts = P.kind === "pergola" ? solid.filter((m) => m.plumb && /^post$/i.test(m.name)) : solid.filter((m) => m.plumb && m.z1 <= under + 0.05);
      const bearers = solid.filter((m) => isBearer(m.name) && m.z1 <= under + 0.05 && m.box[a + 2] - m.box[a] > m.box[c + 2] - m.box[c]);
      if (P.kind === "ceiling") {
        // a joist lying against the side of another that starts before it (a lap, a doubled joist) is not a line of its own
        const beside = (p: Solid, q: Solid) => { const w = wayOf(p), o = 1 - w; return wayOf(q) === w && Math.min(p.z1, q.z1) - Math.max(p.z0, q.z0) > 0.05 && (Math.abs(p.box[o + 2] - q.box[o]) < 0.05 || Math.abs(q.box[o + 2] - p.box[o]) < 0.05) && Math.min(p.box[w + 2], q.box[w + 2]) - Math.max(p.box[w], q.box[w]) > 0.05; };
        const first = (p: Solid, q: Solid) => { const w = wayOf(p), o = 1 - w; return p.box[w] < q.box[w] - 0.05 || (Math.abs(p.box[w] - q.box[w]) <= 0.05 && mid(p.box, o) < mid(q.box, o)); };
        // (every piece in a lot of pieces that touch, one to the next, counts: the lot's first is its line)
        const lot = (m: Solid) => { const got = new Set([m]); for (let grew = true; grew; ) { grew = false; for (const q of joists) if (!got.has(q) && [...got].some((p) => beside(p, q))) (got.add(q), (grew = true)); } return [...got]; };
        const lead = joists.filter((m) => lot(m).every((q) => q === m || first(m, q)));
        const beams = solid.filter((m) => /beam$/i.test(m.name) && !m.plumb), battens = solid.filter((m) => /batten$/i.test(m.name));
        // (battens the model counts but has no parts for: as the frame's own record of them has each row)
        const rows = (w: 0 | 1) => (battens.length ? battens.filter((m) => wayOf(m) === w).map((m) => mid(m.box, 1 - w)) : (P.cover?.pieces ?? []).filter((p) => (p.box[2] - p.box[0] >= p.box[3] - p.box[1] ? 0 : 1) === w).map((p) => mid(p.box, 1 - w)));
        chains = [
          { id: "across", view: `${P.tag}P1`, axis: 0, want: from(0, [...lead, ...beams].filter((m) => wayOf(m) === 1).map((m) => mid(m.box, 0))), what: "joists and beams that run up the sheet" },
          { id: "up", view: `${P.tag}P1`, axis: 1, want: from(1, [...lead, ...beams].filter((m) => wayOf(m) === 0).map((m) => mid(m.box, 1))), what: "joists and beams that run across the sheet" },
          { id: "rows-across", view: `${P.tag}P2`, axis: 0, want: from(0, rows(1)), what: "batten rows that run up the sheet", table: "up" },
          { id: "rows-up", view: `${P.tag}P2`, axis: 1, want: from(1, rows(0)), what: "batten rows that run across the sheet", table: "across" },
        ];
        size = (i) => extent(joists, i)[1] - extent(joists, i)[0];
        sizedOn = `${P.tag}P1`;
        levelTops = solid.map((m) => m.z1);
      } else if (P.kind === "pergola") {
        const carriers = solid.filter((m) => /^(beam|ledger)$/i.test(m.name)), rafters = solid.filter((m) => /rafter$/i.test(m.name) && !m.plumb && wayOf(m) === 1);
        const fx = extent([...posts, ...rafters], 0), fy = extent([...posts, ...carriers], 1);
        chains = [
          { id: "cols", view: `${P.tag}P1`, axis: 0, want: from(0, posts.map((m) => mid(m.box, 0))), what: "lines of posts" },
          { id: "rows", view: `${P.tag}P1`, axis: 1, want: from(1, [...posts, ...carriers].map((m) => mid(m.box, 1))), what: "rows of posts and beam lines" },
          { id: "rafters", view: `${P.tag}P2`, axis: 0, want: from(0, rafters.map((m) => mid(m.box, 0))), what: "rafter centres" },
        ];
        size = (i) => (i === 0 ? fx[1] - fx[0] : fy[1] - fy[0]);
        sizedOn = `${P.tag}P2`;
        // (the corner the running sizes start from is a corner of the frame as measured)
        if (![fx[0], fx[1]].some((x) => Math.abs(x - P.corner[0]) < 0.06) || ![fy[0], fy[1]].some((y) => Math.abs(y - P.corner[1]) < 0.06)) f13.push(`${P.tag}: its set-out corner isn't a corner of the frame over its supports`);
      } else {
        // joists by name, posts by standing under them, bearers by name
        // (the frame: everything up to the joists' tops but a fascia, which is fixed outside it)
        const over = joists.length ? Math.max(...joists.map((m) => m.z1)) : Infinity;
        const frameOf = solid.filter((m) => m.z1 <= over + 0.05 && !/^fascia/i.test(m.name));
        size = (i) => (frameOf.length ? Math.max(...frameOf.map((m) => m.box[i + 2])) - Math.min(...frameOf.map((m) => m.box[i])) : 0);
        sizedOn = `${P.tag}P2`;
        chains = [
          { id: "cols", view: `${P.tag}P1`, axis: a, want: from(a, [...posts.map((m) => mid(m.box, a)), ...P.points.map((p) => p[a])]), what: `lines of ${P.words.posts.toLowerCase()}` },
          { id: "rows", view: `${P.tag}P1`, axis: c, want: from(c, [...bearers.map((m) => mid(m.box, c)), ...posts.map((m) => mid(m.box, c)), ...P.points.map((p) => p[c])]), what: "bearer lines" },
          { id: "joists", view: `${P.tag}P2`, axis: a, want: from(a, joists.map((m) => mid(m.box, a))), what: "joist centres" },
          { id: "blocking", view: `${P.tag}P2`, axis: c, want: from(c, solid.filter((m) => /blocking/i.test(m.name) && m.z1 > under + 0.05).map((m) => mid(m.box, c))), what: "blocking rows" },
        ];
      }
      for (const ch of chains) {
        const said = mine.flatMap((s) => s.meta.dims.filter((d) => d.chain === `${ch.view}.${ch.id}~running`).map((d) => d.value)).sort((p, q) => p - q);
        // (a ceiling's batten rows too close to write a size at each: in their table, each one written there)
        const listed = ch.table ? mine.flatMap((s) => (s.meta.frame?.kind === `${P.kind}-cover` ? (s.meta.frame.setOut ?? []).filter((q) => q.plane === ch.table).flatMap((q) => q.centres) : [])) : null;
        if (listed) {
          if (!alike(uniq(listed.filter((x) => x > 0.5)), ch.want)) f13.push(`${P.tag}: the ${ch.what} in its table ${uniq(listed).slice(0, 4).map(mm).join(", ")}... aren't the model's ${ch.want.slice(0, 4).map(mm).join(", ")}...`);
          const cells = mine.flatMap((s) => s.prims.flatMap((p) => (p.t === "text" && p.layer === "TABLES" ? (p.s.match(/\d+(?:\.\d+)?/g) ?? []) : [])));
          if (ch.want.length && ![ch.want[0], ch.want.at(-1)!].every((x) => cells.includes(mm(x)))) f13.push(`${P.tag}: the ${ch.what} aren't written in its table`);
          if (!said.length) continue;
        }
        if (!ch.want.length && !said.length) continue;
        const overall = size(ch.axis), all = uniq([...ch.want, overall]);
        if (!said.length) f13.push(`${P.tag}: its ${ch.what} aren't set out on its plans`);
        else if (!alike(said, all)) f13.push(`${P.tag}: the ${ch.what} on its plan ${said.slice(0, 4).map(mm).join(", ")}... aren't the model's ${all.slice(0, 4).map(mm).join(", ")}...`);
        if (said.length && Math.abs(said.at(-1)! - overall) > 0.06) f13.push(`${P.tag}: the running sizes for its ${ch.what} end at ${mm(said.at(-1)!)}, but the frame is ${mm(overall)} that way`);
      }
      for (const i of [0, 1]) {
        const sh = mine.find((s) => s.meta.views.some((v) => v.id === sizedOn));
        if (sh && !sh.meta.dims.some((d) => d.view === sizedOn && !d.chain?.includes("~running") && horizontal(d) === (i === 0) && Math.abs(d.value - size(i)) < 0.06)) f13.push(`${P.tag}: the frame's overall size ${mm(size(i))} isn't written on its ${P.kind === "ceiling" ? "joist" : P.kind === "pergola" ? "rafter" : "joist"} plan`);
      }
      // F14: the levels
      // (what is written on its sheets, as one run of words a sheet: a sentence under a view's title is on several lines)
      const texts = mine.map((s) => s.prims.flatMap((p) => (p.t === "text" ? [p.s] : [])).join(" "));
      if (P.kind === "ceiling") {
        // above the joists' underside (the top of the wall plates), whose height above the floor is written beside it
        const levels = mine.flatMap((s) => s.meta.dims.filter((d) => d.chain === `${P.tag}SA.levels~running`).map((d) => d.value));
        if (!levels.length) f14.push(`${P.tag}: section A gives no levels`);
        for (const z of levels) if (!levelTops.some((t) => Math.abs(t - under - z) < 0.06)) f14.push(`${P.tag}: level ${mm(z)} on section A isn't the top of anything in the model, above the joists' underside`);
        const top = joists.length ? Math.max(...joists.map((m) => m.z1)) : 0;
        if (levels.length && !levels.some((v) => Math.abs(v - (top - under)) < 0.06)) f14.push(`${P.tag}: the top of its joists (${mm(top - under)} above their underside) isn't among section A's levels`);
        const datum = texts.flatMap((s) => [...s.matchAll(/TOP OF WALL PLATES (\d+(?:\.\d+)?) ABOVE THE FLOOR/g)].map((m) => Number(m[1])));
        if (!datum.length) f14.push(`${P.tag}: the height of the joists' underside above the floor isn't written on section A`);
        for (const z of datum) if (Math.abs(z - Number(mm(under))) > 0.051) f14.push(`${P.tag}: the joists' underside is written as ${mm(z)} above the floor, but the model has it at ${mm(under)}`);
        // (and the battens' underside, where it is written: the lowest of the battens, or the joists' underside less their thickness)
        const hung = solid.filter((m) => /batten$/i.test(m.name)), low = hung.length ? Math.min(...hung.map((m) => m.z0)) : P.cover ? under - P.cover.thick : null;
        for (const [z] of texts.flatMap((s) => [...s.matchAll(/BATTENS' UNDERSIDE IS (\d+(?:\.\d+)?) ABOVE THE FLOOR/g)].map((m) => [Number(m[1])]))) if (low === null || Math.abs(z - Number(mm(low))) > 0.051) f14.push(`${P.tag}: the battens' underside is written as ${mm(z)} above the floor, but the model has it at ${low === null ? "nothing" : mm(low)}`);
      } else if (P.kind === "pergola") {
        const carriers = solid.filter((m) => /^(beam|ledger)$/i.test(m.name)).sort((p, q) => mid(p.box, 1) - mid(q.box, 1));
        const ok = [...solid.map((m) => m.z1), ...carriers.map((m) => m.z0)];
        for (const [id, row] of [["EA", carriers[0]], ["EB", carriers.at(-1)]] as const) {
          const levels = mine.flatMap((s) => s.meta.dims.filter((d) => d.chain === `${P.tag}${id}.levels~running`).map((d) => d.value));
          if (!levels.length) f14.push(`${P.tag}: elevation ${id[1]} gives no levels`);
          for (const z of levels) if (!ok.some((t) => Math.abs(t - z) < 0.06)) f14.push(`${P.tag}: level ${mm(z)} on elevation ${id[1]} isn't the top of anything in the model, or a beam's underside`);
          if (!levels.length || !row) continue;
          const under2 = posts.filter((m) => Math.min(m.box[2], row.box[2]) - Math.max(m.box[0], row.box[0]) > 0.05 && Math.min(m.box[3], row.box[3]) - Math.max(m.box[1], row.box[1]) > 0.05);
          const need: [string, number][] = [[`its ${row.name.toLowerCase()}`, row.z1], ...(under2.length ? [["its posts", Math.max(...under2.map((m) => m.z1))] as [string, number]] : [])];
          for (const [what, z] of need) if (!levels.some((v) => Math.abs(v - z) < 0.06)) f14.push(`${P.tag}: the top of ${what} (${mm(z)}) isn't among elevation ${id[1]}'s levels`);
        }
      } else {
        const levels = mine.flatMap((s) => s.meta.dims.filter((d) => d.chain === `${P.tag}SA.levels~running`).map((d) => d.value));
        // (stumps that are marked points only: their top is the bearers' underside)
        const tops = [...solid.map((m) => m.z1), ...(P.cover ? [P.cover.top] : []), ...(P.points.length ? bearers.map((m) => m.z0) : [])];
        if (bearers.length && !levels.length) f14.push(`${P.tag}: section A gives no levels`);
        for (const z of levels) if (!tops.some((t) => Math.abs(t - z) < 0.06)) f14.push(`${P.tag}: level ${mm(z)} on section A isn't the top of anything in the model`);
        if (levels.length) {
          const need: [string, number][] = [...(posts.length ? [[P.words.posts.toLowerCase(), Math.max(...posts.map((m) => m.z1))] as [string, number]] : []), ...(bearers.length ? [["bearers", Math.max(...bearers.map((m) => m.z1))] as [string, number]] : []), ...(joists.length ? [["joists", Math.max(...joists.map((m) => m.z1))] as [string, number]] : []), ...(P.cover ? [[P.cover.what.toLowerCase(), P.cover.top] as [string, number]] : [])];
          for (const [what, z] of need) if (!levels.some((v) => Math.abs(v - z) < 0.06)) f14.push(`${P.tag}: the top of its ${what} (${mm(z)}) isn't among section A's levels`);
        }
      }
      // F15: the cuts and joins written, measured again from the solids
      const numbers = (re: RegExp) => texts.flatMap((s) => [...s.matchAll(re)].map((m) => m.slice(1).map(Number)));
      const has = (xs: number[], v: number, tol = 0.11) => xs.some((x) => Math.abs(x - v) <= tol);
      if (P.kind === "ceiling") {
        // a lap: two joists side by side for part of their lengths, neither wholly beside the other
        const laps: number[] = [];
        for (let i = 0; i < joists.length; i++) for (let j = i + 1; j < joists.length; j++) {
          const p = joists[i], q = joists[j], w = wayOf(p), o = 1 - w;
          if (wayOf(q) !== w || !(Math.abs(p.box[o + 2] - q.box[o]) < 0.05 || Math.abs(q.box[o + 2] - p.box[o]) < 0.05)) continue;
          const ov = Math.min(p.box[w + 2], q.box[w + 2]) - Math.max(p.box[w], q.box[w]);
          if (ov > 0.05 && ov < Math.min(p.box[w + 2] - p.box[w], q.box[w + 2] - q.box[w]) - 0.05) laps.push(ov);
        }
        const said = numbers(/LAPPED (\d+(?:\.\d+)?)/g).map((m) => m[0]);
        for (const n of said) if (!has(laps, n)) f15.push(`${P.tag}: a lap of ${mm(n)} is written, but no two joists lie beside each other for that length`);
        for (const l of uniq(laps)) if (!has(said, l)) f15.push(`${P.tag}: joists lap ${mm(l)} in the model, which its joist plan doesn't say`);
      }
      if (P.kind === "pergola") {
        const built = set.built.parts, zeroUp = dot3(P.zero, P.up);
        const grainOf = (i: number) => { const g = applyDir(built[i].frame, built[i].grain === "x" ? [1, 0, 0] : built[i].grain === "y" ? [0, 1, 0] : [0, 0, 1]); return dot3(g, P.up) < -1e-9 || (Math.abs(dot3(g, P.up)) < 1e-9 && (g[2] < 0 || dot3(g, P.right) < 0)) ? g.map((x) => -x) : g; };
        const rafters = solid.filter((m) => /rafter$/i.test(m.name) && !m.plumb && wayOf(m) === 1), braces = solid.filter((m) => /brace$/i.test(m.name)), carriers = solid.filter((m) => /^(beam|ledger)$/i.test(m.name));
        const pitch = rafters.length ? Math.max(...rafters.map((m) => Math.abs(Math.asin(Math.min(1, Math.abs(grainOf(m.index)[2]))) * 180) / Math.PI)) : 0;
        const braceAngle = (m: Solid) => { const g = grainOf(m.index); return (Math.atan2(Math.abs(g[2]), Math.hypot(g[0], g[1])) * 180) / Math.PI; };
        // every angle written is the rafters' pitch, a brace's, what is left of a right angle after either, or square
        const okAngles = [pitch, 90 - pitch, 90, ...braces.flatMap((m) => [braceAngle(m), 90 - braceAngle(m)])].map((v) => Math.round(v * 10) / 10);
        for (const sh of mine) for (const p of sh.prims) if (p.t === "text") for (const m of p.s.matchAll(/(\d+(?:\.\d+)?)°/g)) if (!okAngles.includes(Number(m[1]))) f15.push(`sheet ${sh.meta.sheet}: "${p.s}" says ${m[1]}°, but ${P.tag}'s angles are ${[...new Set(okAngles)].join("°, ")}°`);
        // each rafter's seats (its faces that look straight down) and the upright heel cut beside each, along its length
        const seatsOf = (m: Solid) => {
          const g = grainOf(m.index), along = (v: number[]) => dot3(v, g), all = built[m.index].polys.flatMap((q) => q.v), lo = Math.min(...all.map(along)), L = Math.max(...all.map(along)) - lo;
          const level = built[m.index].polys.filter((q) => q.p.n[2] < -0.999999), upright = built[m.index].polys.filter((q) => Math.abs(q.p.n[2]) < 1e-6 && Math.abs(dot3(q.p.n, P.up)) > 0.999999);
          return level.map((q) => {
            const z = q.v[0][2], us = q.v.map((v) => along(v) - lo), ys = q.v.map((v) => dot3(v, P.up) - zeroUp);
            const heel = upright.filter((h) => Math.abs(Math.max(...h.v.map((v) => v[2])) - z) < 0.06 && h.v.some((v) => q.v.some((s) => Math.hypot(v[0] - s[0], v[1] - s[1], v[2] - s[2]) < 0.06))).flatMap((h) => h.v.map((v) => along(v) - lo));
            return { z, L, u0: Math.min(...us, ...heel), u1: Math.max(...us, ...heel), wide: Math.max(...ys) - Math.min(...ys) };
          });
        };
        // a member laid flat: where each cut starts and stops along it, as the sizes along its edges have them
        const flat = mine.filter((s) => s.meta.frame?.kind === "pergola-members");
        const edgeStations = (mark: number) => flat.flatMap((s) => s.meta.dims.flatMap((d) => { const m = new RegExp(`^${P.tag}-${mark}:(?:under|top):([\\d.-]+):([\\d.-]+)$`).exec(d.key); return m ? [Number(m[1]), Number(m[2])] : []; }));
        for (const mk of new Set(rafters.map((m) => m.mark))) {
          const m = rafters.find((x) => x.mark === mk)!, seats = seatsOf(m).filter((q) => q.u1 - q.u0 > 0.5 && q.u0 > 0.5 && q.u1 < q.L - 0.5), st = edgeStations(mk);
          if (!seats.length) continue;
          const there = (u: number, L: number) => has(st, u, 0.16) || has(st, L - u, 0.16);
          for (const q of seats) if (!there(q.u0, q.L) || !there(q.u1, q.L)) f15.push(`${P.tag}: rafter mark ${mk} has a birdsmouth from ${mm(q.u0)} to ${mm(q.u1)} along it, which its laid-flat view doesn't size`);
        }
        // a post's housing: the level face part way up it, where the beam sits
        for (const mk of new Set(posts.map((m) => m.mark))) {
          const m = posts.find((x) => x.mark === mk)!, seats = uniq(built[m.index].polys.filter((q) => q.p.n[2] > 0.999999 && q.v[0][2] > m.z0 + 0.5 && q.v[0][2] < m.z1 - 0.5).map((q) => q.v[0][2] - m.z0)), st = edgeStations(mk), L = m.z1 - m.z0;
          for (const h of seats) if (!has(st, h, 0.16) && !has(st, L - h, 0.16)) f15.push(`${P.tag}: post mark ${mk} is housed ${mm(h)} above its foot, which its laid-flat view doesn't size`);
        }
        // at the joints: how far a beam is let in to a post and how high, and each seat's level width
        const housed = posts.flatMap((p) => carriers.filter((q) => Math.min(p.box[2], q.box[2]) - Math.max(p.box[0], q.box[0]) > 0.05).map((q) => [Math.min(p.box[3], q.box[3]) - Math.max(p.box[1], q.box[1]), Math.min(p.z1, q.z1) - q.z0])).filter(([d, h]) => d > 0.5 && h > 0.5);
        for (const [d, h] of numbers(/HOUSED (\d+(?:\.\d+)?) DEEP x (\d+(?:\.\d+)?) HIGH/g)) if (!housed.some((q) => Math.abs(q[0] - d) < 0.11 && Math.abs(q[1] - h) < 0.11)) f15.push(`${P.tag}: a housing ${mm(d)} deep and ${mm(h)} high is written, but no beam is let in to a post by that much`);
        if (housed.length && !numbers(/HOUSED (\d+(?:\.\d+)?) DEEP x (\d+(?:\.\d+)?) HIGH/g).length) f15.push(`${P.tag}: its beams are housed in its posts, which no joint says`);
        const widths = rafters.flatMap((m) => seatsOf(m).map((q) => q.wide));
        for (const [n] of numbers(/SEAT (\d+(?:\.\d+)?) LEVEL/g)) if (!has(widths, n)) f15.push(`${P.tag}: a seat ${mm(n)} wide is written, but no rafter has a level cut that wide`);
        // a brace's reach along its beam and down its post, as its joint sizes them
        for (const mk of new Set(braces.map((m) => m.mark))) {
          const ms = braces.filter((x) => x.mark === mk), reach = mine.flatMap((s) => s.meta.dims.filter((d) => d.key.startsWith(`${P.tag}-K${mk}:`)).map((d) => ({ hor: horizontal(d), v: d.value })));
          if (!reach.length) { f15.push(`${P.tag}: knee brace mark ${mk} has no joint drawn`); continue; }
          for (const r of reach) if (!ms.some((m) => Math.abs((r.hor ? m.box[2] - m.box[0] : m.z1 - m.z0) - r.v) < 0.06)) f15.push(`${P.tag}: knee brace mark ${mk} is sized ${mm(r.v)} ${r.hor ? "along its beam" : "down its post"}, which isn't its reach in the model`);
        }
        // the battens along a rafter: as far apart along its top edge as their middles are in the model
        const battens = solid.filter((m) => /batten$/i.test(m.name));
        for (const sh of flat) for (const v of sh.meta.views) {
          const said = sh.meta.dims.filter((d) => d.chain === `${v.id}.battens~running`).map((d) => d.value).sort((p, q) => p - q);
          if (!said.length) continue;
          const m = rafters.find((x) => x.mark === v.mark);
          if (!m) { f15.push(`${P.tag}: battens are set out on ${v.title.toLowerCase()}, which isn't a rafter`); continue; }
          const g = grainOf(m.index), over = battens.filter((q) => Math.min(q.box[2], m.box[2]) - Math.max(q.box[0], m.box[0]) > 0.05 && Math.min(q.box[3], m.box[3]) - Math.max(q.box[1], m.box[1]) > 0.05);
          const at = uniq(over.map((q) => { const vs = built[q.index].polys.flatMap((x) => x.v); return dot3([0, 1, 2].map((i) => vs.reduce((t, x) => t + x[i], 0) / vs.length), g); }));
          const gaps = (xs: number[]) => xs.slice(1).map((x, i) => x - xs[i]);
          if (said.length !== at.length || !(alike(gaps(said), gaps(at)) || alike(gaps(said), gaps(at).reverse()))) f15.push(`${P.tag}: the battens set out along rafter mark ${m.mark} (${said.length}, ${gaps(said).slice(0, 3).map(mm).join(", ")}... apart) aren't the model's (${at.length}, ${gaps(at).slice(0, 3).map(mm).join(", ")}... apart)`);
        }
        if (battens.length && !flat.some((s) => s.meta.dims.some((d) => d.chain?.endsWith(".battens~running")))) f15.push(`${P.tag}: its battens aren't set out along a rafter`);
      }
    }
    // (in the words of the kinds drawn: a floor frame's or a deck's as they have always been said)
    const kinds = [...new Set(platforms.map((p) => p.kind))], said = (k: PlatformInfo["kind"]) => (k === "floor" ? "floor frame" : k === "ceiling" ? "ceiling frame" : k);
    const whose = kinds.every((k) => k === "floor" || k === "deck") ? null : kinds.map((k) => `a ${said(k)}'s`).join(" or "), of = kinds.map((k) => `a ${said(k)}`).join(" or ");
    add("F11", f11, whose ? `${whose} schedule or cutting list doesn't count or measure what its model has` : undefined);
    add("F12", f12, whose ? `a member of ${of} isn't marked on its plans` : undefined);
    add("F13", f13, whose ? `${whose} running sizes aren't the model's or don't end at its overall size` : undefined);
    add("F14", f14, whose ? `a level on ${whose} sheets isn't the model's` : undefined);
    if (whose) add("F15", f15, `a cut or a join on ${whose} sheets isn't where the model has it`);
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
  F11: "a floor frame's or deck's schedule or cutting list doesn't count or measure what its model has",
  F12: "a member of a floor frame or deck isn't marked on its plans",
  F13: "a floor frame's or deck's running sizes aren't the model's or don't end at its overall size",
  F14: "a level on a floor frame's or deck's section isn't the model's",
  F15: "a cut or a join on a sheet isn't where the model has it",
  F16: "a stair's string positions, landing or guard on its sheets aren't the model's",
  F17: "a hip roof's ridge set-out, cheek cut, backing bevel or ridge level on its sheets isn't the model's",
};
/** The failed checks in plain words, with the first detail of each. */
export const plainFailures = (cs: Check[]) => cs.filter((c) => !c.ok).map((c) => `${c.plain ?? PLAIN[c.id] ?? `check ${c.id} failed`}${c.why[0] ? ` (${c.why[0]})` : ""}`).join("; ");
