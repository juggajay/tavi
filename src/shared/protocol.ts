import type { Page } from "./pages/shape.js";
import type { Drawing, PadReport } from "./pad-drawing.js";
import type { PadChange } from "./pad-changes.js";
// Messages between the gateway and the phone and desktop apps over /ws. TYPES ONLY: imported by both the gateway
// (Node) and the UI (browser), so it must never import anything or contain code. docs/v2/PROTOCOL.md describes each
// message, who receives it, and gives an example.
//
// Version 1 is the original phone page (web/index.html): it never sends hello and gets the v1 messages unchanged.
// Everything below is version 2.

export type ProtocolVersion = 2;
export type ClientKind = "phone" | "desktop";

/** Where a brain turn came from: a client (typed, or by voice on the client that owns the voice session) or the app itself. */
export type Origin = { client: ClientKind | "legacy"; id: string } | { kind: "voice" | "routine" | "followup" };

/** What a client has on screen (sent from Stage 1 on). view is the sheet viewer's state for sheets. */
export type ScreenState = {
  item_id: string | null;
  /** One thing the owner picked for the next question; its words are outside information. */
  pick?: ScreenPick;
  view?: { s: number; cx: number; cy: number };
  stack_depth?: number;
  page_index?: number;
  page_count?: number;
  /** The sketch pad is open (Stage 8.5): they're drawing something to show the assistant. */
  pad?: boolean;
  pad_drawing?: PadReport;
  /** A 3D model is up (Stage 9): whether it's pulled apart and showing its sizes. */
  model?: { apart: boolean; sizes: boolean };
  /** The pages it's swiping between, when there's more than one (Stage 13.2: "pin this" keeps them together). */
  set?: string[];
  /** A 3D model's camera (Stage 13.2: a pin opens it the way it was being looked at). */
  camera?: CamPlace;
  /** The desktop has this model open in its project space: a checked change to it is drawn there before it is saved. */
  space?: boolean;
};

export type ScreenPick = {
  item_id: string;
  kind: "text" | "dimension" | "spot" | "paragraph" | "step" | "list row" | "table row" | "answer" | "working" | "pad" | ModelPickKind;
  text: string;
  where: string;
  x?: number;
  y?: number;
  /** A pick on a 3D model (the desktop's project space). */
  model?: ModelPick;
};
/**
 * part: one part or a group of them; piece: a whole piece of an arrangement (a wall), or the whole model; model spot: one
 * point; joint: two or more parts picked together (a box pulled round them, or Shift-click), meaning where they meet.
 */
export type ModelPickKind = "part" | "piece" | "model spot" | "joint";
/**
 * parts: the part ids picked (the part a spot is on); piece: the arrangement piece they belong to (all of them); at: the
 * exact point clicked, in the model's own millimetres as if put together (a spot's point, or where a part was clicked),
 * or for a joint the point the app found they meet at inside the box he drew (the gateway checks it against the item).
 */
export type ModelPick = { parts: string[]; piece?: string; at?: Vec3 };

/** Where a page is being looked at: zoom (1 = the whole page) and the middle of the view, as fractions of the page. */
export type ViewPlace = { s: number; cx: number; cy: number };
/** A 3D model's camera: where it is and what it looks at, in the model's millimetres. */
export type CamPlace = { pos: [number, number, number]; target: [number, number, number] };
/**
 * A pin (Stage 13.2): something the owner keeps on the phone's home screen. items: the pages it opens with (sent whole,
 * so it opens at once and with no reception); idx, view, camera: where he left it; until: "for today" (his midnight).
 * sheet: when the item at idx is a set of shop drawings (Stage 12), which of its sheets he left it on (from 1).
 */
export type Pin = { id: string; item_ids: string[]; items: Item[]; idx: number; view: ViewPlace | null; camera: CamPlace | null; sheet?: number; label: string; pinned_at: string; until: string | null };

/* ---------------- client → server ---------------- */

export type ClientHello = { type: "hello"; v: 2; client: ClientKind; id: string; hq?: boolean };
/** files: photos sent with these words (Stage 8.4), by the ids /api/v2/upload?as=photo answered with. */
/** by_app: words a button wrote (Make…, a sketch or pad sent, a Health page's fixed words), not his own typing: never his
 *  own words for his PC (src/hq/turns/requester.ts madeByApp). */
export type ClientTyped = { type: "typed"; text: string; request_id: string; test?: boolean; files?: string[]; bot?: string; by_app?: boolean };
/** scope "task": Allow for this task, offered only on an approval with task set (Approval.task). */
export type ClientDecide = { type: "decide"; id: string; nonce: string; decision: "approve" | "reject"; scope?: "task" };
export type ClientSeen = { type: "seen"; ids: string[] };
export type ClientScreen = { type: "screen" } & ScreenState;
/** Stop a running job (Stage 5; accepted and ignored before then). */
export type ClientCancel = { type: "cancel"; job_id: string };
/** A call control affects only the named live session. Stop never cancels a bot's work. */
export type ClientCallControl = { type: "call_control"; session: string; action: "stop" | "mode" | "open" | "finish"; enabled?: boolean; firstTurn?: boolean };

/** Change an email draft's words before sending: makes a new approval for the same item (Stage 1.5). */
export type ClientRevise = { type: "revise"; id: string; nonce: string; subject?: string; body?: string; request_id?: string };

/** The round table (Stage 17): End tapped; a line it was asked to say has been said; the owner cut in on it. */
export type ClientTable = { type: "table_end" } | { type: "table_played"; id: string; ok: boolean; first_ms?: number; waited_ms?: number } | { type: "table_cut"; id: string };
/** The cards of the "needs you" layer this app has up now, while it is in front of him ([] when none or hidden). */
export type ClientNeedsShown = { type: "needs_shown"; ids: string[] };
export type ClientMessage = ClientHello | ClientTyped | ClientDecide | ClientSeen | ClientScreen | ClientCancel | ClientRevise | ClientTable | ClientCallControl | ClientNeedsShown;

/* ---------------- server → client ---------------- */

/** Pending approval, as the broker shows it (src/broker/broker.ts ApprovalView). The nonce is what makes Send work. */
export type Approval = {
  id: string;
  nonce: string;
  operation: string;
  kind: "email" | "action";
  account: string;
  to: string[];
  cc: string[];
  bcc?: string[];
  subject: string;
  body: string;
  rows?: { label: string; value: string }[];
  image?: string;
  expires_at: string;
  /** Identifies the owner's edit that produced this live replacement. */
  revision?: { original_id: string; request_id: string };
  /** Raised inside his own request or a job he asked for, for a change one yes may cover for the whole task: the plain
   *  words for that kind of change. Only then is "Allow for this task" offered (broker.ts). */
  task?: string;
};
export type Outcome = { approvalId: string; status: string; message: string; providerRef?: string };
export type Notice = { id: string; title: string; spoken: string; card: unknown; priority: "urgent" | "normal" | "low"; created_at: string };
export type Settings = Record<string, unknown>;

export type ServerHello = { type: "hello"; v: 2; voiceReady: boolean; notice: string | null; name: string | null; settings: Settings; dev: boolean; first_run?: boolean; /** One short line for under Pebble after a quiet spell (Stage 7.4); text only, never spoken. */ say?: string; /** The build of this app the gateway serves (Stage 13.4, src/shared/build.ts): an app on another reloads itself at a safe moment. null: not built. */ build?: string | null };
export type ServerBrain = {
  type: "brain";
  phase: "thinking" | "done" | "error";
  job_id: string;
  request_id?: string;
  origin: Origin;
  source: "voice" | "typed";
  label?: string;
  spoken?: string;
  card?: unknown;
  message?: string;
  /** v2, on error: what to say about it, in plain words ("I've hit my limit for now. Try again in a bit."). */
  say?: string;
  /** v2, thinking: the label is the brain's own words of what it's doing (Stage 21.3), not a tool's step label. */
  own?: boolean;
};
export type ServerHeard = { type: "heard"; text: string; job_id: string | null };
export type ServerTypedDelivery = { type: "typed_delivery"; request_id?: string; status: "accepted" | "rejected"; message?: string };
/** A conversation line was written (the desktop thread uses it from Stage 3). */
/** role guest: the round table's second assistant (Stage 17), on the "table" channel. */
export type ServerLine = { type: "line"; id: number; role: "user" | "assistant" | "system" | "guest"; channel: string; text: string; at: string; job_id: string | null };
export type ServerApproval = { type: "approval"; approval: Approval & { item_id?: string } };
export type ServerOutcome = { type: "outcome"; outcome: Outcome };
export type ServerNotices = { type: "notices"; items: Notice[] };
export type ServerNotice = { type: "notice"; notice: Notice };
export type ServerLive = { type: "live"; state: "closed" | "degraded"; message?: string };
export type ServerName = { type: "name"; name: string | null };
export type ServerAccounts = { type: "accounts" };
/** Work going on in the background (Stage 5): the newest piece and, since Stage 21.3, what it is doing now in plain words. */
export type ServerBackground = { type: "background"; phase: "start" | "end"; title: string; doing?: string; job_id?: string };
export type ServerDrawings = { type: "drawings"; phase: string; name?: string; project?: string; detail?: string };
export type ServerSettings = { type: "settings"; values: Settings };

/* ---------------- items: what the assistant shows (Stage 1) ---------------- */

/** A box on a page as fractions of its width and height, origin top-left: [x0, y0, x1, y1]. */
export type Box = [number, number, number, number];
export type Mark = { box: Box; label?: string };
export type Row = { label: string; value: string };
export type ListTarget = { type: "sheet"; sheet_id: string; box: Box; label: string } | { type: "item"; item_id: string };

export type SheetPayload = {
  sheet_id: string;
  sheet_no: string | null;
  title: string | null;
  revision: string | null;
  status: string;
  project: string;
  aspect: number; // page width / height
  marks: Mark[];
  view: Box; // where to open; [0,0,1,1] is the whole page
  /** A plan to tap through (show_tap_plan, 16 December 2026): the things on it that open a card of their own. */
  taps?: Tap[];
  /** Its PDF and web page, once made (save_tap_plan, or the PC's Save to send). */
  files?: { pdf?: TapFile; page?: TapFile };
};
/**
 * One tappable thing on a sheet (a door, a window, a fitting): every place its tag sits (boxes, page fractions) and what
 * its card says. picture: part of another sheet (a schedule row, a detail), with src a crop kept when it was shown.
 */
export type Tap = { id: string; tag: string; boxes: Box[]; title: string; rows: Row[]; note?: string; picture?: { sheet_id: string; box: Box; src?: string; caption?: string } };
export type TapFile = { file_id: string; name: string; href: string; bytes: number };
/** A row with a url is a web result (a place, business or page): tapping it opens the link in the browser. */
export type ListPayload = { heading: string; sub?: string; columns?: string[]; rows: { id: string; cells: string[]; target?: ListTarget; url?: string }[] };
export type TablePayload = { columns: string[]; rows: string[][]; highlight?: { row: number; col: number }[]; note?: string };
export type AnswerPayload = {
  value: string;
  units: string;
  why: string;
  working?: string[];
  checks?: string[];
  warnings?: string[];
  sources?: string[];
  sketch?: SketchPayload;
  table?: TablePayload;
};
export type DraftStatus = "pending" | "sent" | "done" | "declined" | "expired" | "failed";
/** A write waiting for the owner's OK. The nonce is never in here: it arrives only in the live approval message. */
export type DraftPayload = {
  approval_id: string;
  operation: string;
  account: string;
  to: string[];
  cc: string[];
  bcc?: string[];
  subject: string;
  body: string;
  summary: string;
  details: Row[];
  image?: string;
  editable: boolean;
  status: DraftStatus;
  outcome_message?: string;
};
/** share: a ready message the page's one button sends (the phone's share sheet; elsewhere a copy). Only Tavi's own tools
 *  set it (a shared workspace's invite, src/spaces/tools.ts), never a bot's show_note. */
export type NotePayload = { rows: Row[]; text?: string; share?: { text: string } };
export type ImagePayload = { src: string; w: number; h: number; alt: string };
export type LegacyPayload = { images: { src: string; caption?: string; source?: string }[]; rows: Row[] };
export type DocPayload = { file_id: string; name: string; part_label: string; text: string; more: boolean };
/** A page of one of the owner's reference books (Stage 8.2), zoomable like a sheet. marks: the row it used, ringed. */
export type ReferencePayload = { book_id: string; page: number; printed: string | null; aspect: number; marks: Mark[]; view: Box };

/** A point in millimetres: x to the right, y UP (the app flips it for the screen). */
export type Pt = [number, number];
/** One thing in a sketch (Stage 8.5). Everything in millimetres; angles in degrees, counter-clockwise from +x. */
export type SketchShape =
  | { type: "line"; a: Pt; b: Pt; style?: "solid" | "dashed"; weight?: 1 | 2 | 3 }
  | { type: "rect"; x: number; y: number; w: number; h: number; fill?: "none" | "timber" | "hatch" }
  | { type: "poly"; points: Pt[]; fill?: "none" | "timber" | "hatch" }
  | { type: "arc"; c: Pt; r: number; from_deg: number; to_deg: number }
  | { type: "dim"; a: Pt; b: Pt; offset: number; text?: string }
  | { type: "angle"; at: Pt; from_deg: number; to_deg: number; text?: string }
  | { type: "label"; at: Pt; text: string; leader?: Pt };
/** A simple dimensioned line drawing the brain describes and the app draws (the brain never writes SVG or HTML). */
export type SketchPayload = { shapes: SketchShape[]; note?: string };

/* 3D models (Stage 9). Millimetres, right-handed, z UP. Rotations in degrees, applied about x, then y, then z. */
export type Vec3 = [number, number, number];
/**
 * box: at is its minimum corner before rotation (it turns about that corner). cyl: at is the centre of its base; it runs
 * h along its axis. prism: a flat outline of [u, v] points pushed depth along the plane's third axis from at
 * ("xy": u = x, v = y, pushed along z; "xz": u = x, v = z, along y; "yz": u = y, v = z, along x).
 */
export type Solid =
  | { type: "box"; size: Vec3; at?: Vec3; rot?: Vec3 }
  | { type: "cyl"; r: number; h: number; axis: "x" | "y" | "z"; at: Vec3 }
  | { type: "prism"; points: [number, number][]; plane: "xy" | "xz" | "yz"; depth: number; at?: Vec3 };
export type ModelMaterial = "pine" | "hardwood" | "oak" | "walnut" | "ply" | "mdf" | "steel" | "concrete" | "plain";
/**
 * One piece: its stock with every cut taken away, both in the part's own frame; then turned by rot and moved to at.
 * grain: the way the timber's grain runs in the part's own frame (default: the stock's longest side). apart: how far,
 * and which way, it slides when the model is pulled apart. place: only in an arrangement, set by its tools: after at and
 * rot, turned by turn degrees (anticlockwise seen from above) about the vertical through 0, then moved by at.
 */
export type ModelPart = {
  id: string;
  name: string;
  material: ModelMaterial;
  stock: Solid;
  cuts?: Solid[];
  at?: Vec3;
  rot?: Vec3;
  grain?: "x" | "y" | "z";
  apart?: Vec3;
  place?: { turn: number; at: Vec3 };
  /** Worked out by the CAD engine (src/cad), only when one of these is given. See CadJoint and the others below. */
  joints?: CadJoint[];
  edges?: CadEdge[];
  holes?: CadHoles[];
  profile?: CadProfile;
};
/**
 * The CAD fields (optional; millimetres, in the part's own frame). Every part is placed as it looks finished from outside:
 * a rail butts against its stile's face, a shelf against its side; half-lapped and dovetailed parts both run to the
 * outside and cross. A joint sits on the part that goes into its mate (the tail board for a dovetail) and adds the
 * tenon's or housing's length to it. Sides of a part: left -x, right +x, front -y, back +y, bottom -z, top +z.
 * Defaults: a tenon is blind, a third of the rail's thickness thick and two thirds of the mate deep, with shoulders a
 * ninth of its width (at least 5), or a quarter (at least 12) where it is flush with the mate's end, and shortened to
 * clear another tenon met in the mate; a housing is a third of the mate deep (stopped: how far short of the mate's
 * front it stops); dowels are 8 across and 40 long at 32 centres; a dovetail's tails are about 60 apart at 1 in 7.
 * haunch (on a tenon at the end of its mate, a door's top rail): the outer third of the tenon cut back to a short stub,
 * 10 long or the mate's groove depth, filling the groove's end; true for those, or its length. A dovetail's lap
 * (half-blind, a drawer front): the thickness left on the pin board's face, true for the larger of 5 and a quarter of
 * the pin board; the tail board is placed running to the outside as for a through dovetail and comes out shorter by it.
 * mitre: two parts at right angles, both placed running to the outside corner (they cross in the corner square); each
 * is cut on the line from the inside corner to the outside corner (45° when their widths match), across the width for
 * a frame or through the thickness for a box corner, and listed at its long point. Options: dowels (how many, d across,
 * length; 8 across, 6 in parts under 20 thick) or spline (true; thick a quarter of the parts, depth into each part 10
 * or what fits), set square to the mitre and stopped clear of its ends. groove (on the panel): the mate gets a groove
 * its whole length where the panel touches it, as wide as the panel is thick (width) and 10 deep, or half the mate
 * when that is less (depth); the panel is placed touching the frame's inside edges and grows into each groove less a
 * clearance of 1 (clearance). stopped: how far short of the mate's ends the groove stops, so it doesn't show there: one
 * size for both ends, or [low end, high end] (the low end its left, front or bottom); the panel stays inside it.
 */
export type CadFace = "left" | "right" | "front" | "back" | "bottom" | "top";
export type CadJoint =
  | { kind: "tenon"; mate: string; type?: "blind" | "through"; thick?: number; length?: number; shoulders?: [number, number]; haunch?: true | number }
  | { kind: "housing"; mate: string; depth?: number; stopped?: number }
  | { kind: "dowels"; mate: string; d?: number; length?: number; count?: number; step?: number }
  | { kind: "half_lap"; mate: string }
  | { kind: "dovetail"; mate: string; tails?: number; slope?: number; pin?: number; lap?: true | number }
  | { kind: "mitre"; mate: string; dowels?: number; d?: number; length?: number; spline?: true; thick?: number; depth?: number }
  | { kind: "groove"; mate: string; width?: number; depth?: number; clearance?: number; stopped?: number | [number, number] };
/** round and chamfer: edge names the edges by the sides they lie on: one side ("top": every edge of it), two that meet
 *  ("top front"), "vertical" (every edge running up and down) or "all" (the default); size 3 by default. rebate: a step
 *  width wide (in from the edge along) and depth deep (into the face), the part's whole length. */
export type CadEdge = { kind: "round"; edge?: string; size?: number } | { kind: "chamfer"; edge?: string; size?: number } | { kind: "rebate"; face: CadFace; along: CadFace; width: number; depth: number };
/** Rows of holes in a face, running its long way: d 5 and depth 10; inset a number (a row that far in from each long
 *  edge, 37 by default) or a list (rows that far in from the low edge: front, left or bottom); from 96 and to (the
 *  length less 96) the first and last centres from the low end; step 32. */
export type CadHoles = { face: CadFace; d?: number; depth?: number; inset?: number | number[]; from?: number; to?: number; step?: number };
/** round: the box's plan (x by y) becomes the circle or oval that fits it. arch: its bottom (or top) long edge becomes a
 *  circular arc rising rise at the middle. */
export type CadProfile = { shape: "round" } | { shape: "arch"; edge?: "bottom" | "top"; rise: number };
/**
 * Several saved models in one view (arrange_models). Each piece: its name, the saved model it came from (item, title),
 * how far it is turned (turn, degrees anticlockwise seen from above), where the lowest corner of its footprint goes once
 * turned and its underside (at), its own size unturned, and its parts' ids here (their place is worked out from at and
 * turn). base: a flat slab with its top at z 0 and its corner at 0, drawn as the part named.
 */
export type ModelArrangement = { base?: { size: Vec3; part: string }; pieces: { name: string; item: string; title: string; at: Vec3; turn: number; size: Vec3; parts: string[]; line?: PlanLine }[] };
/**
 * A piece placed by its line on the plan (a wall by its reference line): from and to in plan mm (from's z is its
 * underside), and the side of the line its model sits on, seen walking from `from` to `to`. Its model's start (its own
 * x 0) goes at `from` and its length runs along the line; at and turn are worked out from it.
 */
export type PlanLine = { from: Vec3; to: [number, number]; side: "left" | "right" };
/** What a recipe keeps to make its model again: numbers, words, yes/no, and lists and groups of them (a wall's openings). */
export type RecipeValue = number | string | boolean | RecipeValue[] | { [k: string]: RecipeValue };
/**
 * A size shown on the model, from a to b; no text: the app writes the true length. part: it moves with that part when
 * pulled apart. show: only "together" or only "apart" (a tenon's sizes, hidden inside the post when it's together).
 */
export type Dim3 = { a: Vec3; b: Vec3; text?: string; part?: string; show?: "together" | "apart" };
/**
 * Who chose how it goes together (Stage 19.7): the owner ("owner"), the assistant ("assistant") or some of each
 * ("mixed"); per joint, by the parts it joins (their names or kinds: ["apron", "leg"]), what it is, how it's held in
 * his words ("top screwed through buttons") and whose it was; and the design rules its proportions follow (Stage 20.2's
 * ids, src/shared/model3d/designRules.ts; none: the assistant's own judgement). The shop drawing's joint schedule says
 * AS DIRECTED or SUGGESTED, CONFIRM from it, and under a suggestion where it came from.
 */
export type ModelDesign = { by: "owner" | "assistant" | "mixed"; joints?: { parts: string[]; kind: string; name?: string; fixing?: string; by: "owner" | "assistant"; rules?: string[] }[] };
export type ModelPayload = { parts: ModelPart[]; dims?: Dim3[]; note?: string; made_by?: { recipe: string; params: Record<string, RecipeValue> }; design?: ModelDesign; arrangement?: ModelArrangement };

/**
 * A set of shop drawings (Stage 12): one revision of a numbered drawing made from a 3D model. Its sheets are PDF pages
 * the gateway draws as pictures and zoom tiles (GET /api/shopdrawings/<drawing>/<rev>/<sheet>…, like a drawing sheet);
 * pdf and dxf are where the files download from. revisions: the whole history, newest last.
 */
export type ShopDrawingStatus = "PRELIMINARY" | "FOR APPROVAL" | "FOR CONSTRUCTION";
export type ShopDrawingPayload = {
  drawing_id: string;
  number: string;
  rev: string;
  status: ShopDrawingStatus;
  project: string;
  client: string;
  model_item: string | null;
  sheets: { title: string; aspect: number }[];
  revisions: { rev: string; date: string; text: string; status: ShopDrawingStatus }[];
  pdf: string;
  dxf: string;
  /** In the apps only: which sheet (from 1) a page of the set shows. Never sent by the gateway. */
  sheet?: number;
  /** The sheet to open it at (from 1): where a view he just asked for was put (Stage 19.3). */
  open_at?: number;
};

/**
 * A page or small tool a bot built and put in Tavi (put_in_tavi, 18 December 2026), opened inside the apps from
 * /built/<built_id>/<entry> (src/hq/built). rev: which copy is current (a new one reloads an open view); from: where
 * it lives on the bot's computer.
 */
export type BuiltPayload = { built_id: string; rev: number; entry: string; files: number; bytes: number; from: string };

export type ItemKind = "engine_approval" | "code_ask" | "layout" | "connections" | "file_setup" | "answer" | "watches" | "ways" | "logins" | "home" | "body" | "page" | "newsletter" | "sheet" | "list" | "table" | "draft" | "note" | "image" | "legacy" | "doc" | "reference" | "sketch" | "model" | "shopdrawing" | "built";
type ItemOf<K extends ItemKind, P> = {
  id: string;
  kind: K;
  title: string;
  source: string;
  payload: P;
  origin: "answer" | "notice" | "approval" | "legacy";
  job_id: string | null;
  seq: number;
  created_at: string;
  shown_at: string;
  pinned: boolean;
};
export type Item =
  | ItemOf<"layout", import("../workshop/layout-card.js").LayoutPayload>
  | ItemOf<"connections", import("../connections/shape.js").ConnectionsPayload>
  | ItemOf<"file_setup", import("../files/setup-shape.js").FileSetupPayload>
  | ItemOf<"answer", AnswerPayload>
  | ItemOf<"watches", import("../watches/shape.js").WatchesPayload>
  | ItemOf<"ways", import("../ways/shape.js").WaysPayload>
  | ItemOf<"logins", import("../logins/cardShape.js").LoginsPayload>
  | ItemOf<"code_ask", import("../logins/code-shape.js").CodeAsk>
  | ItemOf<"engine_approval", import("../hq/engines/approval-shape.js").EngineApproval>
  | ItemOf<"page", Page>
  | ItemOf<"newsletter", import("../newsletter/shape.js").NewsletterItem>
  | ItemOf<"sheet", SheetPayload>
  | ItemOf<"list", ListPayload>
  | ItemOf<"home", import("../home/shape.js").HomePayload>
  | ItemOf<"body", import("../body/shape.js").BodyPayload>
  | ItemOf<"table", TablePayload>
  | ItemOf<"draft", DraftPayload>
  | ItemOf<"note", NotePayload>
  | ItemOf<"image", ImagePayload>
  | ItemOf<"legacy", LegacyPayload>
  | ItemOf<"doc", DocPayload>
  | ItemOf<"reference", ReferencePayload>
  | ItemOf<"sketch", SketchPayload>
  | ItemOf<"model", ModelPayload>
  | ItemOf<"shopdrawing", ShopDrawingPayload>
  | ItemOf<"built", BuiltPayload>;

/** Something to show. open: put it up now (only on the client whose turn made it); otherwise just list it. */
/** replaces: the id of a model it takes the place of (Stage 9.3): a screen showing that one swaps it in, keeping the view. */
export type ServerItem = { type: "item"; item: Item; open: boolean; replaces?: string };
export type ServerItemUpdate = { type: "item_update"; id: string; patch: Partial<Item> };
/**
 * A checked change drawn in the desktop's project space before it is saved (src/gateway/preview.ts). item: the model
 * it is drawn over (the one open there); title: the piece's own model when the change is to one piece of it, else "";
 * words: the change in plain words; counts: parts new, changed and removed in the model shown; payload: that model as
 * it would be; state: waiting for his answer, or being made; until: when it stops waiting.
 */
export type SpacePreview = { id: string; item: string; title: string; words: string; counts: { added: number; changed: number; removed: number }; payload: ModelPayload; state: "waiting" | "applying"; until: string };
/** To the app with that model open in its project space. preview null: it has gone, and why. */
export type ServerPreview = { type: "preview"; item: string; preview: SpacePreview | null; gone?: "applied" | "refused" | "replaced" | "changed" | "expired" };
/** One step in a model's history (src/store/steps.ts), newest first in a list: the version it made, what changed in plain words, when, and who (a bot's name, or "You"). */
export type ModelStep = { item: string; words: string; at: string; by: string; now: boolean };
/** A command for the client's pull-up surface (from the voice fast path, Stage 1.4). */
export type SurfaceCommand =
  | { cmd: "clear" | "back" | "next" | "prev" | "zoom_out" | "zoom_in" }
  | { cmd: "focus"; box: Box; mark?: Mark }
  | { cmd: "open"; item_id: string }
  /** Open the sketch pad (Stage 8.5): blank, or over a photo they sent; prompt is the assistant's question, shown small. */
  | { cmd: "pad"; prompt?: string; over?: { file: string; src: string; w: number; h: number }; drawing?: Drawing }
  /** A bot's change to the open pad. fit: afterwards bring the whole drawing into his view. */
  | { cmd: "pad_change"; session: string; revision: number; changes: PadChange[]; message: string; request?: string; fit?: boolean }
  /** Paint the open pad as this screen shows it and post the picture to /api/v2/pad/picture (read_pad, change_pad). */
  | { cmd: "pad_picture"; req: string }
  /** A 3D model on screen (Stage 9.3, from the fast path): pull apart, sizes, look from a side, turn round, reset. */
  | { cmd: "model"; op: ModelOp; side?: ModelSide }
  /** Draw these views of a model and post them to /api/v2/model/<item>/pictures (look_at_model). */
  | { cmd: "model_pictures"; item_id: string; req: string; views: ModelShot[] }
  /** Make a file of a model and post it to /api/v2/upload?as=model (save_model). */
  | { cmd: "model_save"; item_id: string; req: string; as: "picture" | "glb" | "stl"; name: string }
  /** A file of the model kept on the PC (save_model's STEP file): offer a copy, fetched from /api/v2/model/<item>/step. */
  | { cmd: "model_offer"; item_id: string; as: "step"; name: string }
  /** The desktop's file viewer (Stage 15.1), opened at a group, a job or the words searched for ("everything for Example Lake"). */
  | { cmd: "files"; group?: string; job?: string; q?: string }
  /** The desktop's live view of the assistant's browser (Stage 15.2), in the right-hand pane. */
  | { cmd: "browser" }
  /** Open this saved model in the desktop's project space, as its Open project space button does (open_project_space, when he asks). */
  | { cmd: "space"; item_id: string };
export type ModelOp = "apart" | "together" | "sizes" | "no_sizes" | "look" | "turn" | "reset";
export type ModelSide = "top" | "front" | "side" | "back" | "underneath";
/** A picture of a model: three-quarter assembled (hero), the same pulled apart, or straight on from one side. */
export type ModelShot = "hero" | "apart" | "top" | "front" | "side" | "back";
export type ServerSurface = { type: "surface" } & SurfaceCommand;
export type ServerApprovalGone = { type: "approval_gone"; id: string; item_id: string | null; reason: "expired" | "decided" | "revised" };
/** Every pin, oldest first (Stage 13.2): on connecting, and whenever they change. */
export type ServerPins = { type: "pins"; pins: Pin[] };

/** The assistant's browser (Stage 15.2), to the desktop: open or not, the site, what it's doing, taken over or not. */
export type BrowserView = {
  open: boolean;
  mode: "job" | "owner" | null;
  job_id: string | null;
  summary: string;
  url: string;
  domain: string;
  secure: boolean;
  title: string;
  doing: string;
  takeover: "off" | "pending" | "on";
  asking: string | null;
  approval: string | null;
  notes: string[];
  started_at: string | null;
};
export type ServerBrowser = { type: "browser"; view: BrowserView };
/** The round table (Stage 17): who's at it and what's been said (the newest 40 lines), whenever it changes. on false: over. */
export type TableSpeaker = "owner" | "pebble" | "guest";
export type TableLineView = { id: string; speaker: TableSpeaker; text: string; at: number; kind?: "start" | "end" | "note" | "close" };
export type ServerTable = {
  type: "table";
  on: boolean;
  id: string | null;
  names: { guest: string; pebble: string };
  /** What the assistant told the guest when it brought him in. */
  brief: string;
  lines: TableLineView[];
  thinking: "pebble" | "guest" | null;
  speaking: "pebble" | "guest" | null;
  test: boolean;
};
/** To the app on a call (Stage 17.3): say this line of the round table's, after anything before it, from its audio (raw
 * 24 kHz 16-bit mono, streamed). The app answers table_played { id, ok, first_ms } or table_cut { id }. table_hush: stop
 * anything of the round table's being said, and drop what's waiting. */
export type ServerTableSay = { type: "table_say"; id: string; speaker: "pebble" | "guest"; text: string; audio: string } | { type: "table_hush" };
/** While a round table is on (Stage 18.1) the device mutes the call's own voice (the table's lines are played by the
 * app), and un-mutes it when it's over. Sent to the v2 apps when one starts with a call on, when a call starts while one
 * is on, and when it ends. (The `table` message's `on` says the same, for an app that connects in the middle.) */
export type ServerCallVoice = { type: "call_voice"; muted: boolean };
/** Telling voices apart (src/voices/voices.ts): sent only to the app the call is on. on: send a second copy of the call's
 * microphone to /api/hq/voices/live with this key (ui/src/shared/voices.ts); off: stop. */
export type ServerVoices = { type: "voices"; on: boolean; key?: string };

/** Desktop pings: something on that page changed, refetch it. */
export type ServerRefresh = { type: "activity" | "memory" | "files" };
/** Something in Health changed (a set saved, a weight, a session finished): apps showing those parts read them again. */
export type ServerBody = { type: "body"; parts: string[] };
/** The original phone page's card (v1). v2 apps ignore it; it goes when that page is retired. */
export type ServerShow = { type: "show"; card: unknown };

export type ServerMessage =
  | ServerHq
  | ServerHello
  | ServerBrain
  | ServerTypedDelivery
  | ServerHeard
  | ServerLine
  | ServerApproval
  | ServerOutcome
  | ServerNotices
  | ServerNotice
  | ServerLive
  | ServerName
  | ServerAccounts
  | ServerBackground
  | ServerDrawings
  | ServerSettings
  | ServerItem
  | ServerItemUpdate
  | ServerPreview
  | ServerSurface
  | ServerApprovalGone
  | ServerPins
  | ServerTable
  | ServerTableSay
  | ServerCallVoice
  | ServerVoices
  | ServerRefresh
  | ServerBody
  | ServerBrowser
  | ServerShow;

/** The bot team sends these only to apps which asked for hq in hello. */
export type HqSafety = { level: import("../hq/contract.js").SafetyLevel; until: string | null; pinSet: boolean; ownerUbuntuRunning: boolean };
export type HqEngine = {
  status: "ready" | "starting" | "stopped" | "not_signed_in" | "error";
  why: string; version: string; primary: import("../hq/contract.js").EngineChoice;
  fallbacks: import("../hq/contract.js").EngineChoice[]; signedIn: Record<string, boolean>;
  /** Subscriptions whose sign-in a real turn found expired while the engine still says signed in (hq/engines/signins.ts):
   *  not signed in in `signedIn`; named here only when there are any. */
  expired?: ("anthropic" | "openai-codex")[];
  limits: { bot: string; provider: import("../hq/contract.js").Provider; resetsAt: string }[];
  usage: { day: string; week: string;
    today: Partial<Record<import("../hq/contract.js").Provider, { input: number; output: number }>>;
    thisWeek: Partial<Record<import("../hq/contract.js").Provider, { input: number; output: number }>> };
};
/**
 * Access to his PC (src/hq/pc), as both apps show it: who it is open for, at what level and until when (ms), a bot's ask
 * waiting for Open or No, whether he has taken the mouse and keyboard, whether a PIN has been chosen, and how many record
 * lines the open access has (so "What it did" can read again). Never a PIN.
 */
export type HqAccess = {
  /** finishing: its time is up, but the task of his it was doing is still running; open for that task only. */
  grant: { id: string; bot: string; level: 1 | 2 | 3; openedAt: number; until: number | null; from: "pc" | "phone"; finishing?: boolean } | null;
  asked: { id: string; bot: string; level: 1 | 2 | 3; minutes: 15 | 60 | null; why: string; at: number } | null;
  hands: { driving: boolean; ownerHasControl: boolean; locked: boolean };
  pinSet: boolean;
  recorded: number;
  /** How long it had left (ms) when this was sent, or null: the apps count down from this, not from their own clock. */
  left: number | null;
  /** Which hands a bot has while access is open (both whenever Cua Driver is set up), and whether Cua Driver is set up
   *  and found: the band then says moving the mouse does not stop everything. */
  handsMode: "tavi" | "cua" | "both";
  cuaReady: boolean;
};
/** One time access was open, and what was done (GET /api/hq/pc-access/record). */
export type HqAccessRecord = {
  id: string; bot: string; botName: string; level: 1 | 2 | 3; openedAt: string; until: string | null; from: "pc" | "phone";
  closedAt: string | null; closedWhy: string | null; closedWords: string | null;
  lines: { id: number; ts: string; bot: string; tool: string; kind: "look" | "change" | "run" | "hands" | "refused"; words: string; state: "running" | "done" | "failed"; ms: number | null }[];
};
export type ServerHq =
  | { type: "hq_row"; row: import("../hq/contract.js").Row }
  | { type: "hq_row_dropped"; bot: string; generation: number; seq: number }
  | { type: "hq_live"; live: import("../hq/contract.js").Live }
  | { type: "hq_bots"; bots: Omit<import("../hq/contract.js").Bot, "box">[] }
  | { type: "hq_safety"; safety: HqSafety }
  | { type: "hq_engine"; bot: string; engine: HqEngine }
  | { type: "hq_access"; access: HqAccess }
  /** What waits for his tap from any bot (src/hq/needs.ts), oldest first; and a pulse when he spoke on a call and it stays. */
  | { type: "hq_needs"; needs: import("./needs.js").Need[] }
  | { type: "hq_needs_pulse" };
