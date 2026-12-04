// The lattice maker for the bots (make_lattice): a lattice or slatted panel for an opening, every slat its own part, shown
// and saved like any model; giving item changes one it made, from what made_by keeps; giving into puts it in a model of
// its frame (taking the place of parts named in replace, such as a panel cut into slats). The maker itself is lattice.ts.
import { type SdkMcpToolDefinition, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { TurnCtx, TurnInfo } from "../brain/turn.js";
import type { ModelPayload } from "../shared/protocol.js";
import { LATTICE_RECIPE } from "../store/model.js";
import { showModel } from "../brain/modelTools.js";
import { LatticeError, makeLattice } from "./lattice.js";
import { workshopModel } from "./tools.js";

/**
 * Make a lattice (or change one this tool made: the values given replace its own) and show it. into: a model of its
 * frame to put it in, as one model (replace: ids of that model's parts it takes the place of); a lattice made into a
 * frame keeps the frame when it's changed, as its slats are known by their ids.
 */
export function makeLatticeModel(turn: TurnInfo, a: Record<string, unknown>) {
  const { item, into, replace, ...given } = a;
  let input: Record<string, unknown> = given;
  let replaces: string | undefined;
  let host: { payload: ModelPayload; title: string } | null = null;
  let drop: string[] = [];
  let oldTag: string | undefined;
  if (typeof item === "string" && item.trim()) {
    if (typeof into === "string" && into.trim()) throw new LatticeError("Give item to change a lattice, or into to put a new one in a frame; not both.");
    const old = workshopModel(turn, item);
    if (old.payload.made_by?.recipe !== LATTICE_RECIPE) throw new LatticeError(`"${old.title}" wasn't made by make_lattice, so it can't be changed as a lattice. Make it with make_lattice first.`);
    input = { ...(old.payload.made_by.params as Record<string, unknown>), ...given };
    oldTag = String(old.payload.made_by.params.tag);
    replaces = old.id;
    host = old;
  } else if (typeof into === "string" && into.trim()) {
    const frame = workshopModel(turn, into);
    if (frame.payload.made_by?.recipe === LATTICE_RECIPE) throw new LatticeError(`"${frame.title}" already has a lattice made by this tool: give it as item to change it.`);
    if (frame.payload.arrangement) throw new LatticeError(`"${frame.title}" is an arrangement of saved models; put the lattice into the one model of its frame.`);
    drop = Array.isArray(replace) ? replace.map(String) : [];
    const missing = drop.filter((id) => !frame.payload.parts.some((p) => p.id === id));
    if (missing.length) throw new LatticeError(`"${frame.title}" has no part ${missing.map((m) => `"${m}"`).join(", ")} to replace. Its parts are: ${frame.payload.parts.map((p) => `${p.id} (${p.name})`).slice(0, 30).join(", ")}.`);
    replaces = frame.id;
    host = frame;
  }
  const made = makeLattice(input);
  if ("error" in made) throw new LatticeError(made.error);
  let payload = made.payload;
  if (host) {
    // the frame's own parts stay as they are: all but this lattice's old slats and the parts it replaces
    // (a tag is letters, numbers, dots and dashes: only a dot means something in a pattern)
    const slat = oldTag === undefined ? null : new RegExp(`^${oldTag.replace(/\./g, "\\.")}-[12]-[pn]\\d+$`);
    const keep = host.payload.parts.filter((p) => !slat?.test(p.id) && !drop.includes(p.id));
    const clash = keep.find((p) => made.payload.parts.some((q) => q.id === p.id));
    if (clash) throw new LatticeError(`The model already has a part "${clash.id}"; give the lattice another tag.`);
    // (a lattice on its own, changed: all of it made again, its sizes too; who chose its joints stays)
    payload = !keep.length
      ? { ...made.payload, ...(host.payload.design ? { design: host.payload.design } : {}) }
      : { ...host.payload, parts: [...keep, ...made.payload.parts], made_by: made.payload.made_by, ...(host.payload.dims?.length ? {} : { dims: made.payload.dims }), ...(host.payload.note ? {} : { note: made.payload.note }) };
  }
  // (in a frame, or changed: the model keeps its own title unless a new one is given)
  const title = made.input.title || host?.title || `Lattice ${made.input.tag}`;
  const shown = showModel(turn, { title, payload, ...(replaces ? { replaces } : {}) }, "make_lattice");
  if ("error" in shown) throw new LatticeError(shown.error);
  const f = shown.facts;
  return {
    shown: shown.item.title,
    item: shown.item.id,
    ...made.facts,
    ...(f.clashes.length ? { clashes: f.clashes } : {}),
    check: f.clashes.length ? "Read the clashes before you speak." : made.input.layers === 1 ? "No slats overlap. One layer's slats don't touch each other: the frame holds them, and it isn't in this model." : "No slats overlap; each layer's slats lie on the other's.",
  };
}

const n = z.number();
const attempt = async (run: () => unknown) => {
  try {
    return { content: [{ type: "text" as const, text: JSON.stringify(await run(), null, 2) }] };
  } catch (e) {
    return { content: [{ type: "text" as const, text: JSON.stringify({ error: e instanceof Error ? e.message : "That could not be finished." }) }] };
  }
};

export const latticeTools = (ctx: TurnCtx): SdkMcpToolDefinition<any>[] => [
  tool(
    "make_lattice",
    "Make a lattice or slatted panel for an opening as a 3D model: every slat its own part at its real length, its ends cut to the frame, so the cut list and the shop drawing give every slat's length and end cuts. Sizes in mm. " +
      "opening: the clear hole in the frame, width across and height up; run_in: how far each slat runs past the opening into the frame's rebate at both ends; slat: width and thickness; the spacing as centres or as the clear gap, both measured square to the slats; layers 1, or 2 crossing (the second is the first's mirror image). " +
      "set_out is where the slats start: corner_to_corner, the way he builds it (the slats go in one at a time and run the full width of the frame, the first from corner to corner, the rest stepped off it); centred; or from_point (point: [x, z] from the opening's bottom left corner that a slat's centre line passes through), each with angle in degrees up from level. " +
      "Corner to corner in an opening that isn't square isn't 45°: leave angle out and the result says the angle it gives; an angle that disagrees with it is refused, and you ask him which he means. at places it in a frame: where the opening's bottom left front corner goes. Nothing is guessed: what's missing is refused and named. " +
      "Give into (a model of its frame, by item id) to put it in that frame as one model, with replace: the ids of parts it takes the place of; at then places the opening in the frame. Give item to change a lattice made by this tool (the values given replace its own; its frame stays). The result gives the angle, the spacing square to the slats and along the bottom and up the sides, the true gap, each layer's count, each length to cut with how many and its end cuts, and the total metres; say them from the result, never work them out yourself.",
    {
      item: z.string().optional().describe("A lattice this tool made, to change"),
      into: z.string().optional().describe("A model of the frame to put it in (as one model): its item id"),
      replace: z.array(z.string()).optional().describe("With into: ids of the frame model's parts the lattice takes the place of, such as a panel cut into slats"),
      tag: z.string().optional().describe("A short name, such as L1"),
      title: z.string().optional(),
      opening: z.object({ width: n, height: n }).optional().describe("The clear hole in the frame"),
      run_in: n.optional().describe("How far each slat runs into the rebate past the opening, each end"),
      slat: z.object({ width: n, thickness: n }).optional(),
      centres: n.optional().describe("Slat centres, square to the slats"),
      gap: n.optional().describe("Clear gap between slats, square to them"),
      angle: n.optional().describe("Degrees up from level; leave out for corner_to_corner"),
      set_out: z.enum(["corner_to_corner", "centred", "from_point"]).optional(),
      point: z.array(n).optional().describe("from_point: [x, z] from the opening's bottom left corner"),
      layers: n.optional().describe("1, or 2 crossing"),
      material: z.enum(["pine", "hardwood", "oak", "walnut", "ply", "mdf", "steel", "concrete", "plain"]).optional(),
      at: z.array(n).optional().describe("[x, y, z] where the opening's bottom left front corner goes"),
      from: z.string().optional().describe("Where the sizes came from, such as his drawing or what he said"),
    },
    async (a) => attempt(() => makeLatticeModel(ctx.turn, a)),
  ),
];
