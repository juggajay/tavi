import type { ClientMessage } from "../../../src/shared/protocol";
import type { Gateway } from "../shared/gateway";
import type { Animator } from "../shared/pebble/pebble";
import type { Voice } from "../shared/voice";
import type { Item, Approval, Settings } from "../../../src/shared/protocol";
import type { TeamPhone } from "../shared/team/phone";
import type { TypedResult } from "../../../src/shared/typed";

let team: TeamPhone | undefined, placed: [number, number] | undefined;
/** A tapped alert's place (main.ts): the lead's conversation at that line, once the team is here. */
export const teamOpenAt = (generation: number, seq: number) => { if (team) void team.openAt(generation, seq); else placed = [generation, seq]; };
export const teamActive = () => !!team?.selected;
export const teamBot = () => team?.selected;
/** The chosen bot's name, for a button that names it (the sketch pad's Show). */
export const teamBotName = () => team?.selectedName;
export const teamMore = () => { if (!team?.selected) return false; team.more(); return true; };
/** Open the chosen bot's conversation. False when the team is not on. */
export const teamChat = () => { if (!team?.selected) return false; team.chat(); return true; };
export const teamBusy = () => team?.busy ?? false;
export const teamPreviewApproval = (button: HTMLButtonElement) => team?.previewApproval(button) ?? false;
export const teamVoice = (kind: "heard" | "level" | "end", value: string | number) => team?.voice(kind, value);
export function teamSend(gateway: Gateway, message: ClientMessage) {
  if (team?.previewTyped(message)) return true;
  return gateway.send(message.type === "typed" && !("bot" in message) && team?.selected ? { ...message, bot: team.selected } as ClientMessage : message);
}
/** Make… beside a model (shared/model3d-viewer/make-menu.ts), asked through the same typed message as above. Who is
 *  asked, and the safety switch's line, come from the team (loaded with it); with no team, the one assistant. Offline it
 *  waits and goes when the phone reaches the PC, as typed words do. Kept this small: it is in the first load. */
export const teamMake = (gateway: Gateway): import("../shared/model3d-viewer/make-menu").MakeHost => ({
  target: maker => team?.makeTarget(maker) ?? {},
  send: async (text, bot) => { teamSend(gateway, { type: "typed", text, request_id: `r-${Date.now().toString(36)}`, bot, by_app: true }); team?.follow(bot); },
});
export function startTeam(gateway: Gateway, animator: Animator, voice: Voice, open: (item: Item | Item[], at?: number) => void, approvals: Map<string, Approval>, line: (text: string) => void, say: (text: string) => void, typed: (text: string, requestId: string) => Promise<TypedResult>, photos: { pick: () => void; get: () => import("./photos").Shots | undefined }, settings: { get: () => Settings; save: (patch: Settings) => Promise<boolean> }) {
  void import("./team-start").then(m => m.start({ gateway, animator, voice, open, approvals, line, say, typed, photos, settings }, value => { team = value; if (placed) { void value.openAt(...placed); placed = undefined; } }));
}
