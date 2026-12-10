import { workshopTools } from "../workshop/tools.js";
// 3D models (Stage 9.3): the common joints from tested recipes, anything else made of boards piece by piece, checked
// before they're shown; looking at what it made; changing one size by talking; saving a picture or a 3D file. The brain
// sends data (sizes in millimetres); the app draws. The functions are also used by the fake brain.
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { DEV } from "../dev.js";
import { createItem, getItem, publishItem } from "../store/items.js";
import { modelProblem } from "../store/model.js";
import { type CadChecked, checkModel, type ModelFacts } from "../shared/model3d/check.js";
import { JOINT_NAMES, RECIPES, REPAIR_DETAILS, runRecipe, sectionOf } from "../shared/model3d/recipes/index.js";
import { askPictures, askSave, clientShowing, offerSaved } from "../gateway/modelLink.js";
import { keepModelFile } from "../gateway/api-v2.js";
import { SHOTS as RENDER_SHOTS, blenderFiles, proposalSheet, renderModel } from "../render/blender.js";
import { screenOf } from "./showTools.js";
import { testSafe, type TurnCtx, type TurnInfo } from "./turn.js";
import type { Item, ModelMaterial, ModelPart, ModelPayload, ModelShot } from "../shared/protocol.js";
import { usesCad } from "../shared/model3d/cadFields.js";
import { buildModel } from "../shared/model3d/build.js";
import { type CadResult, cadDrawnBuild, cadFor, cadModel, cadStep } from "../cad/service.js";
import { joineryFacts } from "../cad/facts.js";
import { DESIGN_RULES, JOINT_RULE_IDS } from "../shared/model3d/designRules.js";
import { recordSource } from "./sourceLedger.js";
import { itemAccess, recordFileMaker } from "../hq/ownership.js";
import { landing } from "../gateway/preview.js";
import { openProjectSpace } from "../gateway/space-open.js";

const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
const err = (message: string) => json({ error: message });
type ModelItem = Extract<Item, { kind: "model" }>;

/** What the brain gets back about a model it showed: the checks, and what to do about a clash or a floating part. */
export function factsFor(f: ModelFacts & { repair?: import("../shared/model3d/recipes/kit.js").RepairFacts }) {
  const trouble = f.clashes.length || f.floating.length || f.cuts.length;
  return {
    ...(f.repair ? { repair: f.repair } : {}),
    overall_size_mm: f.size_mm,
    parts: f.parts,
    clashes: f.clashes.length ? f.clashes : undefined,
    floating: f.floating.length ? f.floating : undefined,
    cuts_that_did_nothing_useful: f.cuts.length ? f.cuts : undefined,
    warnings: f.warnings.length ? f.warnings : undefined,
    pulled_apart: f.pulled_apart,
    check: trouble
      ? "Read these before you say anything: fix a clash, a floating part or a useless cut you didn't mean (show it again with replaces), or say plainly why it's meant (an exploded view, a deliberate gap)."
      : "No clashes, nothing floating.",
  };
}

/** The CAD engine's result as the checks take it (src/shared/model3d/check.ts). */
export const cadChecked = (r: CadResult): CadChecked => (r.ok ? { info: r.info } : r.why === "refused" ? { refused: r.error } : { unavailable: r.error });

/** Show a model: checked against the limits first (a plain reason back if not), then the checks; replaces swaps one.
 *  cad: the CAD engine's word on it, for a model that uses its fields. */
export function showModel(turn: TurnInfo, a: { title: string; payload: ModelPayload; replaces?: string; apart?: boolean; cad?: CadChecked }, via = "show_model"): { item: ModelItem; facts: ModelFacts } | { error: string } {
  // only the arrangement tools put saved models together, so this stays one model of 60 parts at most
  if (a.payload.arrangement || (a.payload.parts ?? []).some((p) => p?.place)) return { error: "show_model makes one model at a time. To put saved models together, or to change an arrangement, use arrange_models or change_arrangement." };
  const problem = modelProblem(a.payload);
  if (problem) return { error: problem };
  if (a.replaces) {
    const old = getItem(a.replaces);
    if (old) { const refusal = itemAccess(turn, old); if (refusal) return { error: refusal }; }
    if (!old || old.kind !== "model") return { error: `There's no model "${a.replaces}" on screen to replace. Leave replaces out to show a new one.` };
    // a change keeps who chose the joints, unless it says again (19.7)
    if (!a.payload.design && old.payload.design) a = { ...a, payload: { ...a.payload, design: old.payload.design } };
  }
  const facts = checkModel(a.payload, undefined, a.cad);
  // a model that can't work (a bolt not in its hole, or not through both pieces; parts overlapping) is never shown
  // (Stage 19.8): the assistant fixes it first
  if (facts.errors.length)
    return {
      error: `That model can't work, so it wasn't shown. Fix these and show it again:\n- ${facts.errors.join("\n- ")}\nIf you can't get it right in two more tries, tell them plainly you couldn't model that correctly, and why.`,
    };
  // a change drawn for him in the project space and not yet answered: only that one may be saved (gateway/preview.ts)
  const waiting = a.replaces ? landing(turn, a.replaces, a.payload) : null;
  if (waiting) return { error: waiting };
  const item = createItem(turn, { kind: "model", title: a.title || "Model", source: a.apart ? "Assembly view" : a.payload.made_by ? `3D model · ${a.payload.made_by.recipe.replace(/_/g, " ")}` : "3D model", payload: a.payload }) as ModelItem;
  publishItem(item, turn, true, true, a.replaces);
  // the design rules its joints' proportions follow (a recipe's, or the ones the assistant named) are sources of this
  // answer, for "where did you get that?" (20.3, joined with 19.7's record at the merge)
  recordRules(turn, (a.payload.design?.joints ?? []).flatMap((j) => j.rules ?? []), via);
  return { item, facts };
}

export type JointArgs = { type: string; title: string; members?: unknown; params?: Record<string, unknown>; material?: ModelMaterial; replaces?: string; by?: "owner" | "assistant" };

/**
 * A joint from its recipe. With replaces naming a model a recipe made, anything not given carries over from it, so
 * "make the tenon 10 longer" is the one size changed and the rest the same.
 */
export function jointModel(turn: TurnInfo, a: JointArgs) {
  if (a.replaces) { const old = getItem(a.replaces); if (old) { const refusal = itemAccess(turn, old); if (refusal) return { error: refusal }; } }
  let members = a.members;
  let params = { ...(a.params ?? {}) };
  let material = a.material;
  if (a.replaces) {
    const old = getItem(a.replaces);
    const made = old?.kind === "model" ? old.payload.made_by : undefined;
    if (made && made.recipe === a.type) {
      const spec = RECIPES.find((r) => r.name === a.type)!;
      const names = spec.members.map((m) => m.split(" ")[0]);
      if (members === undefined) members = names.map((n) => sectionOf(made.params[n])).filter(Boolean);
      const carried = Object.fromEntries(Object.entries(made.params).filter(([k]) => !names.includes(k) && k !== "material"));
      if (a.type.startsWith("repair_")) {
        // Disabling an accessory discards its inherited sizes; contradictory fresh sizes still reach validation.
        for (const selector of ["fixing", "key"]) if (a.params?.[selector] === "none") {
          for (const k of Object.keys(carried)) if (k.startsWith(`${selector}_`) || (selector === "key" && k === "wedge_ratio")) delete carried[k];
        }
      }
      params = { ...carried, ...params };
      if (a.type.startsWith("repair_")) {
        if (a.params?.new_length !== undefined && a.params.cut_out === undefined) delete params.cut_out;
        if (a.params?.cut_out !== undefined && a.params.new_length === undefined) delete params.new_length;
      }
      material ??= made.params.material as ModelMaterial;
    }
  }
  const r = runRecipe(a.type, { members, params, material });
  if ("error" in r) return { error: r.error };
  // whose joint it is (19.7): the one he named, unless the assistant chose it
  const previous = a.replaces ? getItem(a.replaces) : undefined;
  const previousBy = previous?.kind === "model" && previous.payload.made_by?.recipe === a.type ? previous.payload.design?.joints?.[0]?.by : undefined;
  const by = a.by ?? previousBy ?? "owner";
  const names = [...new Set(r.payload.parts.map((p) => p.name))].slice(0, 2);
  // and the design rules its proportions came from (20.2), so the shop drawing can name them under a suggestion
  const jointName = a.type.replace(/^repair_/, "").replace(/_/g, " ");
  const payload = { ...r.payload, design: { by, joints: [{ parts: names, kind: a.type.replace(/_/g, " "), ...(r.facts ? { name: jointName } : {}), by, ...(r.rules.length ? { rules: r.rules } : {}) }] } };
  const shown = showModel(turn, { title: a.title, payload, replaces: a.replaces }, "joint_model");
  if ("error" in shown) return shown;
  return { ...shown, facts: { ...shown.facts, ...(r.facts ? { repair: r.facts } : {}) }, assumed: r.assumed, basis: r.basis, rules: r.rules };
}

/** Where a model's proportions came from (Stage 20.2): each design rule's sources, for "where did you get that?". */
function recordRules(turn: TurnInfo, ids: string[], tool: string) {
  for (const id of new Set(ids)) {
    const r = DESIGN_RULES.find((x) => x.id === id);
    if (r) for (const s of r.sources) recordSource(turn, { rung: 6, kind: "rule", what: s.ref, place: s.place, ...(r.status === "research" ? { note: "from supplied repair research; original source not opened in this build" } : r.status === "secondary" ? { note: "from a summary; not confirmed on the shelf" } : {}), tool });
  }
}

const SHOTS = ["hero", "apart", "top", "front", "side", "back"] as const;

/** The model on the asking screen, or the one named. */
function modelFor(turn: TurnInfo, id?: string, look = false): ModelItem | { error: string } {
  const ref = id ?? screenOf(turn).itemId;
  if (!ref) return { error: "There's no model on their screen; say which item." };
  const it = getItem(ref);
  if (!it || it.kind !== "model") return { error: `"${ref}" isn't a model.` };
  const refusal = itemAccess(turn, it, look);
  if (refusal) return { error: refusal };
  return it;
}

const memberLine = (s: string) => s.replace(/\s*\(default .*\)$/, "");

// The shapes the tools take, for the brain's guidance only: the real checks (limits, outlines that cross, plain reasons
// naming the part) are modelProblem's, so a mistake comes back as a sentence it can act on.
const num = z.number();
const v3 = z.tuple([num, num, num]);
const solid = z.discriminatedUnion("type", [
  z.object({ type: z.literal("box"), size: v3, at: v3.optional(), rot: v3.optional() }),
  z.object({ type: z.literal("cyl"), r: num, h: num, axis: z.enum(["x", "y", "z"]), at: v3 }),
  z.object({ type: z.literal("prism"), points: z.array(z.tuple([num, num])), plane: z.enum(["xy", "xz", "yz"]), depth: num, at: v3.optional() }),
]);
// The CAD fields (worked out by the CAD engine, src/cad): flat here, so the bot reads one short shape for each; the
// real checks, with plain sentences, are modelProblem's and the engine's.
const side = z.enum(["left", "right", "front", "back", "bottom", "top"]);
const jointArg = z.object({
  kind: z.enum(["tenon", "housing", "dowels", "half_lap", "dovetail", "mitre", "groove"]),
  mate: z.string().describe("The id of the part it goes into"),
  type: z.enum(["blind", "through"]).optional(),
  thick: num.optional(),
  length: num.optional(),
  shoulders: z.tuple([num, num]).optional(),
  depth: num.optional(),
  stopped: num.optional(),
  d: num.optional(),
  count: num.optional(),
  step: num.optional(),
  tails: num.optional(),
  slope: num.optional(),
  pin: num.optional(),
  haunch: z.union([z.literal(true), num]).optional(),
  lap: z.union([z.literal(true), num]).optional(),
  dowels: num.optional(),
  spline: z.literal(true).optional(),
  width: num.optional(),
  clearance: num.optional(),
});
const edgeArg = z.object({ kind: z.enum(["round", "chamfer", "rebate"]), edge: z.string().optional(), size: num.optional(), face: side.optional(), along: side.optional(), width: num.optional(), depth: num.optional() });
const holesArg = z.object({ face: side, d: num.optional(), depth: num.optional(), inset: z.union([num, z.array(num)]).optional(), from: num.optional(), to: num.optional(), step: num.optional() });
const profileArg = z.object({ shape: z.enum(["round", "arch"]), edge: z.enum(["bottom", "top"]).optional(), rise: num.optional() });
const partArg = z.object({
  id: z.string(),
  name: z.string(),
  material: z.enum(["pine", "hardwood", "oak", "walnut", "ply", "mdf", "steel", "concrete", "plain"]),
  stock: solid,
  cuts: z.array(solid).optional(),
  at: v3.optional(),
  rot: v3.optional(),
  grain: z.enum(["x", "y", "z"]).optional(),
  apart: v3.optional(),
  joints: z.array(jointArg).optional(),
  edges: z.array(edgeArg).optional(),
  holes: z.array(holesArg).optional(),
  profile: profileArg.optional(),
});
const dimArg = z.object({ a: v3, b: v3, text: z.string().optional(), part: z.string().optional(), show: z.enum(["together", "apart"]).optional() });

export const modelTools = (ctx: TurnCtx) =>
  testSafe(
    ctx,
    [
      ...renderTools(ctx),
      ...workshopTools(ctx),
      tool(
        "repair_joints",
        "Named repair details: applications, surveyed inputs, conditional sizes and source. Choose before joint_model; no proportion proves structural adequacy. Optional fixing sizes are needed only when requested.",
        {},
        async () => json(REPAIR_DETAILS),
      ),
      tool(
        "list_joints",
        "The joints you can build from a tested recipe (joint_model): each one's name, what it is, its two members and its sizes with defaults.",
        {},
        async () => json(RECIPES.map((r) => ({ name: r.name, what: r.what, members: r.members.map(memberLine), sizes: r.params }))),
      ),
      tool(
        "joint_model",
        "Show a 3D model of a joint from its tested recipe, so it's right first time. type is one of: " +
          JOINT_NAMES.join(", ") +
          " (list_joints gives each one's sizes). members: the two members' sections [[width, thickness], [width, thickness]] in mm, in the " +
          "recipe's order (e.g. mortise_tenon: [rail, post] = [[90, 45], [90, 90]]); params: its own sizes. Anything not given takes a usual " +
          "proportion: the result lists what was assumed, and you say so in one sentence. Repairs take one surveyed existing section and job sizes (repair_joints); missing detail sizes without a verified rule are requested. Repair facts give cut datums, angles and full new timber length. To change one by talking ('make the tenon 10 " +
          "longer'), call it again with replaces: the model's item id and only the size that changed (the rest carries over; the item's " +
          "made_by has them). The checks come back with it.",
        {
          type: z.string().describe("The joint, e.g. mortise_tenon"),
          title: z.string().max(120).describe("e.g. 'Mortise and tenon, 90 × 45 rail into 90 × 90 post'"),
          members: z.array(z.array(z.number()).length(2)).max(2).optional(),
          params: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).optional(),
          material: z.enum(["pine", "hardwood", "oak", "walnut", "ply", "mdf", "steel", "concrete", "plain"]).optional(),
          replaces: z.string().optional().describe("Item id of the model on screen this takes the place of"),
          by: z.enum(["owner", "assistant"]).optional().describe("Whose joint: owner (he named it, the default) or assistant (you chose it for him)"),
        },
        async (a) => {
          const r = jointModel(ctx.turn, a);
          if ("error" in r) return err(r.error);
          return json({ shown: r.item.title, item: r.item.id, assumed: Object.keys(r.assumed).length ? r.assumed : "nothing", ...(r.basis.length ? { why: r.basis, why_note: "Traditional proportions from the old joinery books (rung 6): say the reason in a few words if it helps ('a third of the rail, the old rule'); they never say a joint is strong enough." } : {}), sizes_used: r.item.payload.made_by?.params,
            ...(r.facts.repair ? { sizes_note: "Sizes retained for rebuilding include inactive explicit options; repair gives the active cuts and sizes." } : {}), ...factsFor(r.facts) });
        },
      ),
      tool(
        "show_model",
        "Show a 3D model of something made of boards that isn't one of the joints: a frame, a bench, a gate, a stair flight, a " +
          "carcass. For a joint use joint_model, not this. Build it from boards at their real sizes in mm (z up), using the member sizes " +
          "the owner gave; a size they didn't give: ask, or use a usual proportion and say so. Place the parts so they touch. Each part: " +
          "{id, name, material (pine|hardwood|oak|walnut|ply|mdf|steel|concrete|plain), stock (a solid), cuts? (solids taken away), at? " +
          "[x,y,z], rot? [deg x, y, z], grain? (x|y|z, the way the grain runs in the part's own frame; default its longest side), apart? " +
          "[x,y,z] (how far and which way it slides when pulled apart: set it so it pulls apart the way it goes together)}. Solids: box " +
          "{size [x,y,z], at? (its min corner), rot?}; cyl {r, h, axis x|y|z, at (centre of its base)}; prism {points [[u,v],...] 3 to 24, " +
          "plane xy|xz|yz, depth, at?} (an outline pushed through a depth: xy pushes along z, xz along y, yz along x). Stock and cuts are " +
          "in the part's own frame; at and rot place the finished part. dims: [{a, b, text?, part?, show? together|apart}] for the sizes " +
          "that matter (no text: the true length). Up to 60 parts, 24 cuts a part, 40 dims. Read the checks that come back and fix a " +
          "clash or a floating part before you speak. replaces: the item id of the model it takes the place of (the viewer keeps its angle). " +
          "Joints, edges, holes and curves (optional; mm, in the part's own frame; sides left -x, right +x, front -y, back +y, bottom " +
          "-z, top +z): place every part as it looks finished from outside (a rail butts against its stile, a shelf against its side; " +
          "half-lapped, dovetailed and mitred parts both run to the outside and cross); the joint adds the tenon or housing length. " +
          "joints, on the part that goes in (the tail board of a dovetail, a panel in grooves): [{kind tenon|housing|dowels|half_lap|" +
          "dovetail|mitre|groove, mate: the other part's id, sizes}]. Defaults: tenon blind, a third of the rail thick, two thirds " +
          "into the mate, shortened to clear another tenon (type through, thick, length, shoulders [low, high], haunch true for a " +
          "rail at the mate's end: its outer third cut back to 10 long, or to the groove's depth); housing a third of the mate deep " +
          "(depth, stopped: mm short of the front); dowels 8 x 40 at 32 (d, length, count, step); dovetail tails about 60 apart at " +
          "1 in 7 (tails, slope, pin, lap true for half-blind: a quarter of the pin board, at least 5, kept on its face); mitre cut " +
          "corner to corner, 45° when the widths match, each part listed at its long point (dowels: how many, d, length; or spline " +
          "true, thick, depth); groove, one for each frame part round a panel placed touching their inside edges: the mate is " +
          "grooved its whole length, as wide as the panel is thick and 10 deep (half the mate if that is less), and the panel grows " +
          "into it 1 short (width, depth, clearance); a tenon into a grooved part is then the groove's width. " +
          "Joined parts are boxes square to the model. edges: {kind round|chamfer, edge: a side, two that meet (top front), vertical " +
          "or all, size} or {kind rebate, face, along: a side that meets it, width, depth}. holes: rows along the face's long way " +
          "{face, d 5, depth 10, inset 37 (in from each long edge) or [mm from the low edge], from 96, to, step 32}. profile: {shape " +
          "round} (the plan becomes the circle or oval in its box) or {shape arch, edge bottom|top, rise}. These are worked out " +
          "exactly before it is shown; what comes back gives each part's finished size with what its joints added.",
        {
          title: z.string().max(120),
          apart: z.boolean().optional().describe("Open pulled apart, with marks and a step back together in part order"),
          parts: z.array(partArg),
          dims: z.array(dimArg).optional(),
          note: z.string().max(200).optional().describe("One line under it, e.g. 'Legs 90 × 90, rails 90 × 45, 19 ply top'"),
          design: z
            .object({
              by: z.enum(["owner", "assistant", "mixed"]),
              joints: z
                .array(
                  z.object({
                    parts: z.array(z.string().max(40)).min(1).max(4),
                    kind: z.string().max(60),
                    name: z.string().max(40).optional().describe("What the joint is called, as he calls it ('corner half lap'); the drawing uses it"),
                    fixing: z.string().max(60).optional(),
                    by: z.enum(["owner", "assistant"]),
                    rules: z.array(z.enum(JOINT_RULE_IDS)).max(4).optional().describe("The design rules (design_rules ids) this joint's proportions follow; leave it out when they're your own call"),
                  }),
                )
                .max(30)
                .optional(),
            })
            .optional()
            .describe("Who chose how it goes together: by owner (he said), assistant (you designed it) or mixed; joints: each joint by the parts it joins, what it is, how it's held as he said it, whose it was, and the rules its proportions came from"),
          replaces: z.string().optional(),
        },
        async (a) => {
          const payload: ModelPayload = { parts: a.parts as ModelPart[], ...(a.dims ? { dims: a.dims } : {}), ...(a.note ? { note: a.note } : {}), ...(a.design ? { design: a.design } : {}) };
          // with joints, edges, holes or a profile the CAD engine works it out first: a joint that can't be made is refused
          // in a plain sentence; a model without them never starts the engine
          let joinery: ReturnType<typeof joineryFacts> | undefined;
          let cad: CadChecked | undefined;
          if (usesCad(payload) && !payload.parts.some((p) => p?.place)) {
            const r = await cadModel(payload);
            if (!r.ok) return err(r.error);
            joinery = joineryFacts(r.info);
            cad = { info: r.info };
          }
          const r = showModel(ctx.turn, { title: a.title, apart: a.apart, payload, replaces: a.replaces, cad });
          return "error" in r ? err(r.error) : json({ shown: r.item.title, item: r.item.id, ...factsFor(r.facts), ...(joinery ? { joinery } : {}) });
        },
      ),
      tool(
        "look_at_model",
        "See the model you made. With an app showing it, the usual two pictures are a three-quarter view and the same pulled apart " +
          "(an arrangement: three-quarter and from the top). Without an app, or after 8 seconds with no answer, line drawings are made " +
          "here: front, side, iso (three-quarter) and apart (top instead of apart for one part; top and iso for an arrangement). " +
          "views: front, side, top, iso, apart; hero and back also work; at most 4. " +
          "Use it to check a model you built or changed: overall size, every part present, nothing floating " +
          "or passing through another part. No item: the model on their screen.",
        { item: z.string().optional(), views: z.array(z.enum([...SHOTS, "iso"])).min(1).max(4).optional() },
        async ({ item, views }) => {
          const m = modelFor(ctx.turn, item, true);
          if ("error" in m) return err(m.error);
          // (a model that uses the CAD fields: checked, and drawn by line, as the engine made it, or plainly if it can't be had)
          const job = cadFor(m.payload);
          const exact = job ? await job : null;
          const checked = checkModel(m.payload, undefined, exact ? cadChecked(exact) : undefined);
          const facts = factsFor(checked);
          const client = clientShowing(m.id, screenOf(ctx.turn).clientId);
          const want = (views ?? (m.payload.arrangement ? ["hero", "top"] : ["hero", "apart"])).map((view) => view === "iso" ? "hero" : view) as ModelShot[];
          let pics = client ? await askPictures(m.id, client, want) : null;
          if (!pics) {
            let note = (client ? "The app showing it didn't send pictures within 8 seconds. " : "No phone or PC app is showing that model right now. ") +
              "These are line drawings made without the app, rather than the shaded picture the owner sees. " +
              "Check overall size, that every part is present, and that nothing is floating or passing through another part. " +
              "The pulled-apart view moves parts deliberately; read the checks for the model put together.";
            try {
              const { modelLinePictures, tooBigToDraw, LINE_VIEW_PARTS } = await import("../render/look.js");
              // the parts as the engine made them, or plain boards and why
              const shapes = exact?.ok ? await cadDrawnBuild(m.payload, buildModel(m.payload, { spread: true })) : null;
              const plainWhy = exact && !exact.ok ? exact.error : shapes?.said;
              if (plainWhy) note += ` ${plainWhy} So the parts are drawn as plain boards, without what the joints, edges and holes make.`;
              pics = await modelLinePictures(m.payload, views, undefined, shapes?.drawn);
              if (tooBigToDraw(m.payload)) note += ` At ${m.payload.parts.length} parts (more than ${LINE_VIEW_PARTS}) only the view from the top is drawn by line here; the app draws the others.`;
            } catch {
              return json({ note: note + " The line drawings could not be made. Read the checks below; the model has not been looked at.", ...facts, errors: checked.errors });
            }
            return {
              content: [
                { type: "text" as const, text: JSON.stringify({ model: m.title, views: pics.map((p) => p.view), note, ...facts, errors: checked.errors, ...(views?.includes("apart") && m.payload.parts.length === 1 ? { omitted: "A one-part model has no pulled-apart view." } : {}) }) },
                ...pics.map((p) => ({ type: "image" as const, data: p.png.toString("base64"), mimeType: "image/png" })),
              ],
            };
          }
          return {
            content: [
              { type: "text" as const, text: `${m.title}: ${pics.map((p) => p.view).join(", ")} (1024 px, as the owner's screen draws it).\n${JSON.stringify(facts)}` },
              ...pics.map((p) => ({ type: "image" as const, data: p.png.toString("base64"), mimeType: "image/png" })),
            ],
          };
        },
      ),
      tool(
        "open_project_space",
        "Open a saved 3D model, or a set of models (an arrangement), in the project space on the owner's PC, the way his Open " +
          "project space button does: only when he asks you to in his own words ('open it in the project space'). item: its item " +
          "id or exact title. It is only a view: nothing is changed, saved, applied or answered. Say what the answer says.",
        { item: z.string().min(1).max(200).describe("The model's item id, or its exact title") },
        async ({ item }) => {
          const r = openProjectSpace(ctx, item);
          return "error" in r ? err(r.error) : json(r);
        },
      ),
      tool(
        "save_model",
        "Save a model as a file the owner keeps: as 'picture' (a PNG of the view on screen), 'glb' (a 3D file with its materials, " +
          "opens in most 3D viewers), 'stl' (a 3D file in millimetres, for CAD or a 3D printer), 'blend' (the Blender scene, to polish " +
          "further by hand) or 'usdz' (opens in 3D on an iPhone straight from a message or email). It goes in the models folder under " +
          "today's date, named from the title, and you get its file id. 'step' is the whole model as exact solids for CAD programs " +
          "(millimetres, a solid for each part, joints, holes and curves as made); it is made here on the PC, so the app needn't " +
          "be open, and the app showing the model offers a copy. No item: the model on their screen.",
        { item: z.string().optional(), as: z.enum(["picture", "glb", "stl", "blend", "usdz", "step"]) },
        async ({ item, as }) => {
          const m = modelFor(ctx.turn, item);
          if ("error" in m) return err(m.error);
          if (as === "step") {
            const r = await cadStep(m.payload);
            if (!r.ok) return err(r.error);
            const saved = await keepModelFile(m, "step", r.bytes);
            recordFileMaker(saved.file, ctx.turn);
            const client = clientShowing(m.id, screenOf(ctx.turn).clientId);
            if (client) offerSaved(m.id, client, "step", saved.name);
            return json({ saved: saved.name, file: saved.file, folder: "models (in the folder the app manages), under today's date" });
          }
          if (as === "blend" || as === "usdz") {
            const r = await blenderFiles(m, [as]);
            return "error" in r ? err(r.error) : json({ saved: r.files[0].name, file: r.files[0].file, folder: "models (in the folder the app manages), under today's date" });
          }
          const client = clientShowing(m.id, screenOf(ctx.turn).clientId);
          if (!client) return err("The model has to be open on the phone or the PC to make the file. Put it back up (show_again) and try again.");
          const r = await askSave(m.id, client, as, m.title);
          if (!r) return err("The app didn't make the file within 20 seconds. Nothing was saved.");
          recordFileMaker(r.file, ctx.turn);
          return json({ saved: r.name, file: r.file, folder: "models (in the folder the app manages), under today's date" });
        },
      ),
    ],
    // Showing and looking only read. Saving and rendering write files: on a test turn only in dev (the dev data folder).
    ["list_joints", "repair_joints", "joint_model", "show_model", "look_at_model", "open_project_space", "assembly_view", "room_view", "arrange_models", "change_arrangement", "check_walls", "make_wall_frame", "change_wall_frame", "wall_styles", "check_floor", "check_stair", "check_deck", "check_pergola", "check_ceiling", "check_cabinet", "check_cabinet_run", "check_roof", "make_roof_frame", "change_roof_frame", "make_lattice", "cut_list", "show_part", "part_labels", "stock_on_hand", "cutting_layout", ...(DEV ? ["save_model", "render_model", "proposal_sheet"] : [])],
  );

/** Rendering, and the proposal page (Stage 9.6b): background jobs in Blender, added to the model tools. */
const renderTools = (ctx: TurnCtx) => [
  tool(
    "render_model",
    "Polished pictures of a model for a client, made in Blender on the PC in the background (about a minute; carry on talking). " +
      "shots: any of " +
      RENDER_SHOTS.join(", ") +
      " (hero: three-quarter put together; apart: pulled apart; detail: closer in on the joint; turntable: a 6 second turning video). " +
      "Default hero and apart. backdrop: light (default, prints well) or dark. size: screen (1,920 px, default) or print (3,840 px). " +
      "labels: the main sizes drawn on the front and side shots (default on). When it's done the hero picture goes on their screen " +
      "and they're told what was made. Only when they ask, or say yes to your one offer.",
    {
      item: z.string().optional(),
      shots: z.array(z.string()).max(7).optional(),
      backdrop: z.string().optional(),
      size: z.string().optional(),
      labels: z.boolean().optional(),
    },
    async (a) => {
      const m = modelFor(ctx.turn, a.item);
      if ("error" in m) return err(m.error);
      const r = renderModel(ctx.turn, m, a);
      return "error" in r ? err(r.error) : json({ started: r.shots, job: r.job, note: "Rendering in the background: about a minute. Say so and carry on; they'll be told when it's ready." });
    },
  ),
  tool(
    "proposal_sheet",
    "One A4 PDF page for a proposal, made from a model's polished pictures: the main picture large, the pulled-apart one and a " +
      "dimensioned front view below, the title, up to six short lines in the owner's own words, and the date. No logo, prices or " +
      "terms, and nothing about strength or compliance. Renders what it needs first, in the background.",
    { item: z.string().optional(), title: z.string().max(80), lines: z.array(z.string().max(140)).max(6).optional() },
    async (a) => {
      const m = modelFor(ctx.turn, a.item);
      if ("error" in m) return err(m.error);
      const r = proposalSheet(ctx.turn, m, a.title, a.lines ?? []);
      return "error" in r ? err(r.error) : json({ started: "the proposal page", job: r.job, note: "In the background; they'll be told when it's ready." });
    },
  ),
];


export const makeModelServer = (ctx: TurnCtx) => createSdkMcpServer({ name: "model", version: "0.1.0", alwaysLoad: true, tools: modelTools(ctx) });

