import { savedValue } from "../../../src/shared/earlier";
// Adapted from Bot HQ (MIT), github.com/nickvasilescu/bot-hq
import { checkScreens } from "./lib/selfUpdate";
import { create } from "zustand";
import { createGateway, type Gateway } from "../shared/gateway";
import type { Approval, Item, ClientMessage, ModelPayload, Pin, SpacePreview, HqAccess } from "../../../src/shared/protocol";
import type { Need } from "../../../src/shared/needs";
import type { TeamBot, Row, Live, Safety, HqState, EngineInfo, Subscription, UpdateState } from "./types";
import { request, oldRequest, setFixtureRequest } from "./lib/api";
import { fixtureMode, makeFixtures, toolGroups, fixtureItems, fixtureApproval, newFixtureBot } from "./dev/fixtures";
import { installLegacyFixtures } from "./dev/legacy";
import type { Computer } from "./lib/computer";

type Transcript = { generation: number; rev: number; rows: Row[]; dropped: Record<number, number> };
export type PinnedPlace = { item: string; view: Pin["view"]; camera: Pin["camera"]; sheet?: number; save: (view: Pin["view"], camera: Pin["camera"], sheet: number) => void };
type State = {
  unread: Record<string, boolean>;
  computers: Record<string, Computer>;
  bots: TeamBot[]; selected: string | null; transcripts: Record<string, Transcript>; live: Record<string, Live>;
  safety: Safety; guard: "up" | "down"; engines: Record<string, EngineInfo>; items: Record<string, Item>;
  approvals: Record<string, Approval & { item_id?: string }>; connected: boolean; loaded: boolean; error: string | null;
  page: string; viewer: Item | null; modal: "create" | "room" | "settings" | "search" | "bot" | "bot-card" | "bot-look" | null;
  lookTarget?: string | null;
  collapsed: boolean; detailsOpen: boolean; setupBot: string | null; call: { bot: string; state: string } | null;
  room: { name: string; bots: string[] } | null;
  subscriptions: Subscription[]; composeDraft: { bot: string; text: string } | null;
  pinnedPlace?: PinnedPlace | null;
  /** Whether a newer version of Tavi is available, as the PC last found (read with the state; never asked from here). */
  update: UpdateState | null;
  /** How many problems the bots reported this week (report_problem), read with the state; a quiet line when above 0. */
  problems: number;
  /** The project space (ui/src/hq/space): the open model fills the window and the conversation is a strip beside it. */
  space: boolean;
  /** The strip folded to a narrow rail. */
  stripFolded: boolean;
  /** What is picked in the space, for the message box's chip, and how to let it go. */
  spaceChip: { text: string; clear: () => void } | null;
  /** For each item that took another's place (a changed model), the one it replaced. */
  replaced: Record<string, string>;
  /** A change a bot has checked, drawn in the project space before it is saved (nothing is saved until Apply). */
  preview: SpacePreview | null;
  /** Why the last preview went without his answer ("changed", "expired", "replaced"), for one plain line in the space. */
  previewGone: string | null;
  /** What the space draws in place of the open model's own parts: a preview over it, or an earlier step of it. */
  spaceShow: { item: string; key: string; payload: ModelPayload } | null;
  /** The Health space (ui/src/hq/body): the part open in it, filling the window with the conversation as a strip
   * beside it, as the project space does; null when it is not open. */
  health: string | null;
  /** Access to this PC (src/hq/pc): who it is open for and until when, a bot's ask, the hands. Shown in AccessBand. */
  access: HqAccess | null;
  /** The sheet that opens access, from the shield or a bot's ask (which fills in its bot and time). */
  accessSheet: { bot?: string; minutes?: 15 | 60 | null } | null;
  /** "What it did": one time access was open (its id), or the last few ("recent"). */
  accessRecord: string | null;
  /** What waits for his tap from any bot (src/hq/needs.ts), oldest first: the "needs you" layer over everything. */
  needs: Need[];
  /** Counts up each time he spoke on a call and the card stayed: the layer pulses. */
  needsPulse: number;
  /** Approvals answered from the layer: the conversation's card shows them as sent, as its own tap does. */
  decided: Record<string, true>;
};
export const useStore = create<State>(() => ({ unread: {}, computers: {}, subscriptions: [], composeDraft: null, bots: [], selected: null, transcripts: {}, live: {}, safety: { level: "walled", until: null, pinSet: false }, guard: "down", engines: {}, items: {}, approvals: {}, connected: false, loaded: false, error: null, page: "chat", viewer: null, modal: null, collapsed: false, detailsOpen: false, setupBot: null, call: null, room: null, update: null, problems: 0, space: false, stripFolded: false, spaceChip: null, replaced: {}, preview: null, previewGone: null, spaceShow: null, health: null, access: null, accessSheet: null, accessRecord: null, needs: [], needsPulse: 0, decided: {} }));
/** A Health item (a bot's open_health or log_sets) opens the Health space at its part instead of beside the conversation.
 * While the space is open any Health item stays in it: a check's card goes to Body, the day's card to Today. Any other
 * item closes the space and opens beside the conversation, as it does from the project space. */
const healthPart = (item: Item) => {
  if (item.kind !== "body") return null;
  if (item.payload.part) return item.payload.part;
  return useStore.getState().health !== null ? (item.payload.view === "today" ? "today" : "body") : null;
};
export const openHealth = (part = "today") => set({ health: part, viewer: null, page: "chat", space: false, spaceChip: null });
export const set = useStore.setState;
// Leave the request in the composer's draft; only the owner sends it.
export function startBotSetup(bot?: TeamBot) {
  const lead = useStore.getState().bots.find(b => b.lead);
  if (!lead) { set({ modal: "create" }); return; }
  set({ setupBot: bot?.id ?? "new" });
  void selectBot(lead.id);
  set({ modal: null, composeDraft: { bot: lead.id, text: bot ? `Help me change ${bot.name}: ` : "Set up a new bot for " } });
}
let gateway: Gateway | null = null;
let refreshNumber = 0;
// What has arrived over the live link since a load of the whole state was asked for. Kept by kind: the first build
// kept one count for everything and threw the whole load away if anything at all had arrived, so opening the app
// while a bot was working (a live update every second) left the team empty: "Add your first bot".
const wire = { bots: 0, safety: 0, access: 0, needs: 0, live: new Map<string, number>() };
export function mergeRows(bot: string, generation: number, rows: Row[], rev = 0) {
  const current = useStore.getState().transcripts[bot];
  const known = useStore.getState().bots.find(b => b.id === bot)?.generation ?? 0;
  if (generation < Math.max(current?.generation ?? 0, known)) return;
  const previous = current?.generation === generation ? current : { generation, rev: 0, rows: [], dropped: {} };
  const bySeq = new Map(previous.rows.map(r => [r.seq, r]));
  for (const row of rows) {
    if (row.bot !== bot || row.generation !== generation || row.kind !== row.body?.kind) continue;
    const before = bySeq.get(row.seq);
    if (row.rev > (previous.dropped[row.seq] ?? -1) && (!before || row.rev >= before.rev)) bySeq.set(row.seq, row);
  }
  set(s => ({ transcripts: { ...s.transcripts, [bot]: { generation, rev: Math.max(rev, previous.rev, ...rows.map(r => r.rev)), rows: [...bySeq.values()].sort((a, b) => a.seq - b.seq), dropped: previous.dropped } } }));
}
export async function loadRows(id: string) {
  const data = await request<{ generation: number; rows: Row[]; rev: number }>(`/bots/${encodeURIComponent(id)}/rows`);
  if (!Array.isArray(data.rows)) throw new Error("The conversation couldn't be read. Please try again.");
  mergeRows(id, data.generation, data.rows, data.rev);
}
export async function selectBot(id: string) {
  set(s => ({ selected: id, page: "chat", viewer: null, unread: { ...s.unread, [id]: false } }));
  try { localStorage.setItem("tavi-hq-bot", id); } catch { /* The choice can last for this visit. */ }
  try { await loadRows(id); } catch { set({ error: "Couldn't load the conversation. Try again." }); }
}
function applyBots(bots: TeamBot[]) {
  const before = useStore.getState();
  const selected = bots.some(b => b.id === before.selected) ? before.selected : (bots.find(b => b.lead) ?? bots[0])?.id ?? null;
  const transcripts = { ...before.transcripts };
  for (const b of bots) if (transcripts[b.id] && transcripts[b.id].generation < b.generation) delete transcripts[b.id];
  set({ bots, selected, transcripts, viewer: selected === before.selected ? before.viewer : null });
}
export async function refreshSubscriptions() {
  const subscriptions = await request<Subscription[]>("/subscriptions");
  if (!Array.isArray(subscriptions)) throw new Error("Couldn't read subscriptions.");
  set({ subscriptions });
}
export async function refresh() {
  const number = ++refreshNumber, before = { bots: wire.bots, safety: wire.safety, access: wire.access, needs: wire.needs, live: new Map(wire.live) };
  try {
    const state = await request<HqState>("/state");
    if (number !== refreshNumber) return;
    if (!Array.isArray(state.bots) || !Array.isArray(state.live) || !state.safety || !["open", "paused", "walled", "killed"].includes(state.safety.level)) throw new Error();
    // Each part of the loaded state is used unless something newer of that same kind arrived while it was on its way.
    if (before.bots === wire.bots) applyBots(state.bots);
    const fresh = state.live.filter(l => (before.live.get(l.bot) ?? 0) === (wire.live.get(l.bot) ?? 0));
    set(s => ({ live: { ...s.live, ...Object.fromEntries(fresh.map(l => [l.bot, l])) }, ...(before.safety === wire.safety ? { safety: state.safety, guard: state.guard } : {}) }));
    const access = (state as HqState & { access?: HqAccess | null }).access;
    if (before.access === wire.access && access !== undefined) set({ access });
    const needs = (state as HqState & { needs?: Need[] }).needs;
    if (before.needs === wire.needs && Array.isArray(needs)) set({ needs });
    set({ loaded: true, error: null, update: state.update?.available === true ? state.update : null, problems: typeof state.problems === "number" ? state.problems : 0 });
    await refreshSubscriptions().catch(() => {});
    const id = useStore.getState().selected;
    if (id) await loadRows(id);
    await Promise.all(useStore.getState().bots.filter(bot => bot.id !== id).map(bot => loadRows(bot.id).catch(() => {})));
  } catch { set({ loaded: true, error: "The team isn't available just now. The safety switch is still here." }); }
}
export function handleEvent(message: unknown) {
  if (!message || typeof message !== "object") return;
  const m = message as Record<string, any>;
  if (m.type === "hq_bots") wire.bots++;
  if (m.type === "hq_safety") wire.safety++;
  if (m.type === "hq_access") wire.access++;
  if (m.type === "hq_needs") wire.needs++;
  if (m.type === "hq_live" && typeof m.live?.bot === "string") wire.live.set(m.live.bot, (wire.live.get(m.live.bot) ?? 0) + 1);
  switch (m.type) {
    case "hq_row": if (m.row?.body && typeof m.row.bot === "string" && Number.isInteger(m.row.generation) && Number.isInteger(m.row.seq) && Number.isInteger(m.row.rev)) {
      const before = useStore.getState();
      const previous = before.transcripts[m.row.bot]?.rows.find(row => row.seq === m.row.seq);
      mergeRows(m.row.bot, m.row.generation, [m.row]);
      const accepted = useStore.getState().transcripts[m.row.bot]?.rows.find(row => row.seq === m.row.seq);
      if (accepted !== previous && accepted?.body.kind === "message" && accepted.body.from === "bot" && (!previous || accepted.generation > previous.generation || accepted.rev > previous.rev) && (before.selected !== m.row.bot || before.page !== "chat")) set(s => ({ unread: { ...s.unread, [m.row.bot]: true } }));
    } break;
    case "hq_row_dropped": {
      const current = useStore.getState().transcripts[m.bot];
      if (current?.generation !== m.generation) break;
      set(s => ({ transcripts: { ...s.transcripts, [m.bot]: { ...current, rows: current.rows.filter(r => r.seq !== m.seq), dropped: { ...current.dropped, [m.seq]: Number.MAX_SAFE_INTEGER } } } })); break;
    }
    case "hq_live": if (m.live && typeof m.live.bot === "string") set(s => ({ live: { ...s.live, [m.live.bot]: m.live },
      ...(s.selected === m.live.bot && s.bots.find(b => b.id === m.live.bot)?.computer && /browser|computer|screen|terminal|web page/i.test(m.live.doing ?? "") ? { detailsOpen: true } : {}) })); break;
    case "hq_computer": if (typeof m.bot === "string" && typeof m.computer?.has === "boolean") set(s => ({ computers: { ...s.computers, [m.bot]: m.computer }, bots: s.bots.map(b => b.id === m.bot ? { ...b, computer: m.computer.has } : b) })); break;
    case "hq_bots": if (Array.isArray(m.bots)) applyBots(m.bots); break;
    case "hq_show_looks": if (typeof m.bot === "string" && useStore.getState().bots.some(b => b.id === m.bot)) set({ lookTarget: m.bot, modal: "bot-look" }); break;
    case "hq_safety": if (["open", "paused", "walled", "killed"].includes(m.safety?.level)) set({ safety: m.safety, ...(m.guard ? { guard: m.guard } : {}) }); break;
    case "hq_access": if (m.access && typeof m.access === "object" && "grant" in m.access) set({ access: m.access }); break;
    case "hq_needs": if (Array.isArray(m.needs)) set(s => ({ needs: m.needs, decided: Object.fromEntries(Object.keys(s.decided).filter(id => m.needs.some((n: Need) => n.id === id)).map(id => [id, true as const])) })); break;
    case "hq_needs_pulse": set(s => ({ needsPulse: s.needsPulse + 1 })); break;
    case "hq_engine": void refreshSubscriptions().catch(() => {}); if (m.engine && typeof m.bot === "string") set(s => ({ engines: { ...s.engines, [m.bot]: m.engine } })); break;
    case "hello": void checkScreens(); if (Array.isArray(m.approvals)) set({ approvals: Object.fromEntries(m.approvals.map((a: Approval) => [a.id, a])) }); break;
    case "approval": if (m.approval?.nonce) set(s => ({ approvals: { ...s.approvals, [m.approval.id]: m.approval } })); break;
    case "approval_gone": set(s => { const approvals = { ...s.approvals }; delete approvals[m.id]; return { approvals }; }); break;
    case "item": if (m.item?.id && m.open && healthPart(m.item)) { set(s => ({ items: { ...s.items, [m.item.id]: m.item } })); openHealth(healthPart(m.item)!); break; }
      if (m.item?.id) set(s => ({ items: { ...s.items, [m.item.id]: m.item }, ...(m.open ? { viewer: m.item } : {}), ...(typeof m.replaces === "string" ? { replaced: { ...s.replaced, [m.item.id]: m.replaces },
      // the model a preview or an earlier step was drawn over has been made again: the newer version is what shows
      ...(s.preview?.item === m.replaces ? { preview: null } : {}), ...(s.spaceShow?.item === m.replaces ? { spaceShow: null } : {}) } : {}) })); break;
    // a change a bot has checked, for the project space (only the desktop with that model open there is sent it)
    case "preview": if (m.preview?.id && typeof m.preview.item === "string" && Array.isArray(m.preview.payload?.parts)) set({ preview: m.preview, previewGone: null });
      else if (!m.preview) set(s => s.preview?.item === m.item ? { preview: null, previewGone: ["changed", "expired", "replaced"].includes(m.gone) ? m.gone : null } : {}); break;
    // a bot asked, in a turn he started, to open a model in the project space (open_project_space): what the model's own
    // Open project space button does, and nothing more; a change drawn there for his answer is never switched away from
    case "surface": if (m.cmd === "space" && typeof m.item_id === "string") {
      const s = useStore.getState();
      if (s.space && s.preview?.state === "waiting" && s.viewer?.id === s.preview.item && s.preview.item !== m.item_id) break;
      if (s.viewer?.id === m.item_id && s.viewer.kind === "model") set({ space: true }); else void openItem(m.item_id, { space: true });
    // a STEP file kept on the PC (save_model as 'step'): the model on screen offers a copy (ItemViewer)
    } else if (m.cmd === "model_offer" && typeof m.item_id === "string" && typeof m.name === "string") dispatchEvent(new CustomEvent("tavi:model-offer", { detail: { item_id: m.item_id, name: m.name } }));
    break;
    case "item_update": set(s => { const before = s.items[m.id]; if (!before) return {}; const item = { ...before, ...m.patch } as Item; return { items: { ...s.items, [m.id]: item }, ...(s.viewer?.id === m.id ? { viewer: item } : {}) }; }); break;
    case "outcome": void refresh(); break;
    // Health changed (a set ticked on the phone): the Health space's parts read again
    case "body": dispatchEvent(new CustomEvent("tavi:body", { detail: Array.isArray(m.parts) ? m.parts : [] })); break;
    // this device's call was closed on the PC (another call started there): the call on the screen ends too
    case "live": if (m.state === "closed") dispatchEvent(new CustomEvent("tavi:call-closed", { detail: typeof m.message === "string" ? m.message : "" })); break;
    // telling voices apart on this device's call (src/voices/voices.ts): the call sends a copy of its microphone, or stops
    case "voices": dispatchEvent(new CustomEvent("tavi:voices", { detail: { on: m.on === true, key: typeof m.key === "string" ? m.key : "" } })); break;
  }
}
export function startConnection() {
  try { set({ selected: savedValue(localStorage, "tavi-hq-bot") }); } catch { /* Open the main bot first. */ }
  if (fixtureMode) { installLegacyFixtures(); setupFixtures(); void refresh(); return () => {}; }
  gateway = createGateway("desktop", { onStatus(status) {
    set({ connected: status === "open" });
    if (status === "open") {
      gateway?.send({ type: "hello", v: 2, client: "desktop", id: gateway.id, hq: true } as ClientMessage);
      void refresh();
    }
  } });
  const off = gateway.on("*", m => handleEvent(m));
  void refresh();
  return () => { off(); gateway?.close(); gateway = null; };
}
export const socketId = () => gateway?.id ?? "hq-preview";
export function sendSocket(message: ClientMessage) {
  if (fixtureMode) { fixtureSocket(message); return; }
  if (!gateway || gateway.status !== "open") throw new Error("The connection is down. Nothing was approved. Try again when it returns.");
  gateway.send(message);
}
/** space: a model opens straight in the project space (the Library's one click); anything else opens as before. */
export async function openItem(ref: string, o: { space?: boolean } = {}) {
  try {
    const known = useStore.getState().items[ref];
    const item = known ?? (await oldRequest<{ item: Item }>(`/api/items/${encodeURIComponent(ref)}`)).item;
    if (healthPart(item)) { set(s => ({ items: { ...s.items, [item.id]: item } })); openHealth(healthPart(item)!); return; }
    set(s => ({ viewer: item, pinnedPlace: null, items: { ...s.items, [item.id]: item }, ...(o.space && item.kind === "model" ? { space: true } : {}) }));
  } catch { set({ error: "Couldn't open that item. Please try again." }); }
}
export function reportError(error: unknown) { set({ error: error instanceof Error ? error.message : "Couldn't do that just now." }); }

let previewData: ReturnType<typeof makeFixtures>;
function setupFixtures() {
  previewData = makeFixtures();
  set({ connected: true, approvals: { [fixtureApproval.id]: fixtureApproval }, items: Object.fromEntries(fixtureItems.map(it => [it.id, it])) });
  setFixtureRequest(async (path, method, value) => {
    const body = value as any;
    const id = path.split("/")[2];
    if (path === "/subscriptions") return structuredClone(previewData.subscriptions);
    if (path === "/tool-groups") return structuredClone(toolGroups);
    if (path.startsWith("/subscriptions/") && method === "DELETE") {
      const provider = path.split("/")[2];
      const subscription = previewData.subscriptions.find(s => s.provider === provider); if (subscription) subscription.signedIn = false;
      return {};
    }
    if (path === "/state") return structuredClone(previewData.state);
    if (path.endsWith("/rows")) return { generation: previewData.state.bots.find(b => b.id === id)?.generation ?? 1, rev: 100, rows: previewData.rows.filter(r => r.bot === id) };
    if (path.endsWith("/engine")) {
      if (method === "PATCH") { previewData.engines[id] = { ...previewData.engines[id], ...body }; previewData.state.bots = previewData.state.bots.map(b => b.id === id ? { ...b, ...body } : b); applyBots(previewData.state.bots); handleEvent({ type: "hq_engine", bot: id, engine: previewData.engines[id] }); }
      return structuredClone(previewData.engines[id]);
    }
    if (path.endsWith("/messages")) {
      addPreviewRow(id, { kind: "message", from: "owner", text: body.text });
      addPreviewRow(id, { kind: "message", from: "bot", text: "I'll check that with you before anything is changed." });
      return { job_id: "preview-job", position: 0 };
    }
    if (path.endsWith("/fresh")) {
      const bot = previewData.state.bots.find(b => b.id === id)!; bot.generation++;
      previewData.rows = previewData.rows.filter(r => r.bot !== id);
      applyBots(previewData.state.bots.map(b => ({ ...b }))); mergeRows(id, bot.generation, []); return {};
    }
    if (path === "/safety") {
      if (body.level === "open" && body.pin !== "1234") throw new Error("That PIN wasn't right. The switch is still off.");
      previewData.state.safety = { ...previewData.state.safety, level: body.level, since: new Date().toISOString(), until: body.minutes ? new Date(Date.now() + body.minutes * 60_000).toISOString() : null };
      handleEvent({ type: "hq_safety", safety: previewData.state.safety }); return { safety: previewData.state.safety };
    }
    if (path.endsWith("/sign-in")) return { session: "preview-sign-in" };
    if (path.startsWith("/sign-in/")) return {};
    if (path === "/rooms/ask") {
      for (const member of body.bots) {
        addPreviewRow(member, { kind: "message", from: "owner", text: body.text });
        addPreviewRow(member, { kind: "message", from: "bot", text: "I'll compare the options and bring back a short answer." });
      }
      return { ok: true };
    }
    if (path === "/bots" && method === "POST") {
      const bot: TeamBot = { ...newFixtureBot(body.id, body.name, body.role), ...body, lead: previewData.state.bots.length === 0, generation: 1 };
      previewData.engines[bot.id] = { status: previewData.subscriptions.find(s => s.provider === bot.primary.provider)?.signedIn ? "ready" : "not_signed_in", primary: bot.primary, fallbacks: bot.fallbacks };
      previewData.state.bots.push(bot); applyBots([...previewData.state.bots]); return { bot };
    }
    if (path.startsWith("/bots/") && method === "PATCH") {
      previewData.state.bots = previewData.state.bots.map(b => b.id === id ? { ...b, ...body } : b); applyBots(previewData.state.bots); return {};
    }
    return {};
  });
}
function addPreviewRow(bot: string, body: Row["body"]) {
  const seq = Math.max(0, ...previewData.rows.filter(r => r.bot === bot).map(r => r.seq)) + 1;
  const row: Row = { bot, generation: previewData.state.bots.find(b => b.id === bot)!.generation, seq, rev: 100 + seq, ts: new Date().toISOString(), kind: body.kind, body };
  previewData.rows.push(row); handleEvent({ type: "hq_row", row });
}
function fixtureSocket(message: ClientMessage) {
  if (message.type === "decide") {
    previewData.rows = previewData.rows.map(r => r.body.kind === "card" && r.body.ref === message.id ? { ...r, rev: r.rev + 1, body: { ...r.body, state: message.decision === "approve" ? "approved" : "declined" } } : r);
    for (const row of previewData.rows) handleEvent({ type: "hq_row", row });
    handleEvent({ type: "approval_gone", id: message.id });
  }
  if (message.type === "revise") {
    const approval = useStore.getState().approvals[message.id];
    if (!approval) return;
    handleEvent({ type: "approval", approval: { ...approval, ...message, nonce: "preview-revised", revision: { original_id: approval.id, request_id: message.request_id } } });
  }
}
