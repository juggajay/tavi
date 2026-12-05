// Deck drawings: a deck made by the deck maker (src/workshop/deck.ts), made again from its values and matched part by
// part to the model drawn, then handed to the sheets a floor frame and a deck share (platform-sheets.ts): the posts and
// bearers plan, the joist plan (with any ledger, rim joists and fascia), the decking plan with its rows, two sections,
// the members laid flat, the cutting list and the member schedule.
// A deck fixed to a wall is made along that wall's line, wherever it runs on the model's plan; its sheets are drawn
// with the wall along the bottom. Boards are measured from their parts; a deck too big for its boards to be parts has
// them counted by the maker, and they are drawn and listed from that count.
import type { ModelPayload } from "../protocol.js";
import type { BuiltModel } from "../model3d/build.js";
import type { V3 } from "../model3d/math.js";
import type { PartInfo } from "./parts.js";
import type { P2 } from "./prims.js";
import { type FrameWall, FrameError } from "./frames.js";
import { type CoverPiece, type PlatformInfo, planEdges, platformOf, sameParts } from "./platform-sheets.js";
import { makeDeck } from "../../workshop/deck.js";

/** Each deck made again from its values and matched part by part to the model drawn; a mismatch is refused. */
export function frameDecks(m: ModelPayload, frames: FrameWall[], parts: PartInfo[], built: BuiltModel): PlatformInfo[] {
  return frames.map((f) => {
    const tag = String((f.params as { tag?: unknown }).tag ?? "The deck");
    if (f.piece !== null) throw new FrameError(`${f.piece}: a deck is drawn from its own model, not as a piece of an arrangement.`);
    const made = makeDeck(f.params);
    if ("error" in made) throw new FrameError(`${tag}: its values can't be made into a deck now (${made.error}).`);
    if (!sameParts(m, made.payload)) throw new FrameError(`${tag}'s model doesn't match its own values. Make it again with change_deck, then draw again.`);
    // the plan's two ways: along the wall the deck is fixed to and square off it (else as the model has them)
    const d = made.input.ledger?.datum, ang = d ? Math.atan2(d.to[1] - d.from[1], d.to[0] - d.from[0]) : 0;
    const right: V3 = [Math.cos(ang), Math.sin(ang), 0], up: V3 = [-Math.sin(ang), Math.cos(ang), 0], zero: V3 = d ? [d.from[0], d.from[1], 0] : [0, 0, 0];
    const g = made.geometry, b = made.input.boards!;
    const P = platformOf({
      kind: "deck", tag, model: m, built, parts, right, up, zero, bearerWay: 0, outline: g.outline.map((p): P2 => [p[0], p[1]]), setOut: made.input.joists?.set_out_from ?? "start",
      points: [], joins: [], openings: [], cover: null, said: made.facts.overrides.filter((o) => o.result !== "done").map((o) => `own change ${o.number} ${o.result}`), joistZ: g.joist_z, coverZ: g.board_z,
      words: { NAME: "DECK", post: "POST", posts: "POSTS", ...(d ? { wall: `WALL THE LEDGER IS FIXED TO (${d.wall.toUpperCase()})` } : {}) },
    });
    const facts = made.facts.boards, modelled = facts.length > 0 && facts.every((q) => q.modelled);
    const pieces = facts.flatMap((q): CoverPiece[] => {
      const i = m.parts.findIndex((p) => p.id === q.id);
      if (modelled && i >= 0) return [{ id: q.id, row: q.row, box: P.members[i].box, edges: planEdges(P, i), length: parts[i].L, width: q.width_mm, index: i }];
      const o = q.outline_mm.map((p): P2 => [p[0], p[1]]);
      return [{ id: q.id, row: q.row, box: [Math.min(...o.map((p) => p[0])), Math.min(...o.map((p) => p[1])), Math.max(...o.map((p) => p[0])), Math.max(...o.map((p) => p[1]))], edges: o.map((p, k) => [p, o[(k + 1) % o.length]] as [P2, P2]), length: q.length_mm, width: q.width_mm }];
    });
    const on = P.members.filter((x) => x.layer === "cover");
    // the way the boards run, measured from the boards: the angle their longest edge makes with the bearers
    const long = (e: [P2, P2]) => Math.hypot(e[1][0] - e[0][0], e[1][1] - e[0][1]);
    const edge = pieces.filter((p) => p.row >= 0).flatMap((p) => p.edges).reduce<[P2, P2] | null>((m, e) => (!m || long(e) > long(m) ? e : m), null);
    const angle = edge ? Math.round((Math.atan2(Math.abs(edge[1][1] - edge[0][1]), Math.abs(edge[1][0] - edge[0][0])) * 1800) / Math.PI) / 10 : 0;
    P.cover = pieces.length ? { what: "DECKING", piece: "BOARD", modelled, thick: on.length ? on[0].z1 - on[0].z0 : b.thickness!, top: on.length ? Math.max(...on.map((x) => x.z1)) : g.board_z + b.thickness!, pieces, angle } : null;
    return P;
  });
}
