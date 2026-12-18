// A card waiting for his tap, on a call (18 December 2026). He could not find the card, asked "where is it?", and the
// question went to the bot as a new request: the turn waiting on the card was replaced and the card went with it, and the
// bot had to ask again. Now the call's voice is told what is waiting, which bot it is from, what it wants and where it is up,
// so it answers his questions about it and his chatter itself, and passes on only a no or a request for something else
// (gateway/voiceCall.ts holds the rest). Nothing spoken ever allows anything: only his tap does.
import { needEvents, ownerSpokeOverNeeds, pulseNeeds, waitingNeeds, whereShown, type Need, type Where } from "../hq/needs.js";
import { whereWords } from "../shared/needs.js";

/** "on your phone", "on the PC app", "on your phone and the PC app", for words said to him. */
export function ownerWhere(where: Where[]): string {
  return whereWords(where).replace("on his phone", "on your phone");
}
const sentence = (line: string) => /[.!?]$/.test(line.trim()) ? line.trim() : `${line.trim()}.`;
const buttons = (n: Need) => n.kind === "pc-ask" ? "Open or No" : n.kind === "hands" ? "Hand back" : n.kind === "command" ? (n.choices ?? []).map(([label]) => label).join(", ") : "Approve or Don't";

/** The voice's note: every card waiting now, where each is up, and what to do with his words. Empty list: the hold ends. */
export function cardsNote(needs: Need[], where: (id: string) => Where[]): string {
  if (!needs.length) return "(Tavi) No card is waiting for the owner's tap now. Hand over his words as usual.";
  const lines = needs.map((n) => {
    const at = whereWords(where(n.id));
    return `- ${sentence(n.line)} ${at ? `Up ${at} now` : "No app of his has it up yet; it appears when he opens Tavi"}. Its buttons: ${buttons(n)}.`;
  });
  return [
    `(Tavi) Waiting for the owner's tap now:`,
    ...lines,
    "Only his tap answers these: nothing he says can, and you can never answer one. If he says yes, tell him in a few words to tap it.",
    "When he asks what one is, which bot it is from, why, or where it is, or says something like \"hang on\", \"I can't see it\" or thinks aloud, answer him yourself in a few words from this note and do not hand over.",
    "Hand over (generate <|SpawnThinking|>) only when his words are a no to it, or a request for something else.",
  ].join("\n");
}

/** Said once on the call when a new card has waited a few seconds and an app of his has it up (needs.ts "due"). */
export function alertWords(n: Need, where: Where[]): string {
  return `${sentence(n.line)} It's up ${ownerWhere(where)} now: tap ${n.kind === "pc-ask" ? "Open or No" : "your answer"} there.`;
}

/** For the turn that takes his words, when they closed a card (gateway/voiceCall.ts run). */
export function spokenOverWords(lines: string[]): string {
  return `While he spoke, a card was waiting for his tap: ${lines.map(sentence).join(" ")} It closed unrun when the call passed his words on: nothing he says can allow it, and it was not done. If his words were a no to it, say in a few words that it was not done. If he still wants it, it needs a new card and his tap.`;
}

/**
 * The call's side of the "needs you" layer. live: a call is on; bot: the call's bot; instruct: a note for the voice at its
 * next quiet moment; alert: said once, when he is not mid-sentence; quiet: a round table, or a hands-free call resting
 * (nothing extra is said).
 */
export function callNeeds(o: { live(): boolean; bot(): string | undefined; instruct(text: string): void; alert(text: string, ref: string): void; quiet(): boolean; noteAfterMs?: number }) {
  let last = "", timer: ReturnType<typeof setTimeout> | undefined;
  const send = () => {
    timer = undefined;
    if (!o.live()) { last = ""; return; }
    const needs = waitingNeeds();
    const text = cardsNote(needs, whereShown);
    // (nothing waiting and nothing said before: nothing to say now)
    if (text === last || (!needs.length && !last)) return;
    last = text;
    o.instruct(text);
  };
  // (a moment after a change, so an app has said whether the card is up)
  const soon = () => { if (!o.live()) { last = ""; return; } clearTimeout(timer); timer = setTimeout(send, o.noteAfterMs ?? 1_200); timer.unref?.(); };
  const due = (need: Need, where: Where[]) => {
    send();
    if (!o.live() || o.quiet() || need.kind === "hands") return;
    o.alert(alertWords(need, where), `needs:${need.id}`);
  };
  needEvents.on("changed", soon);
  needEvents.on("due", due);
  return {
    /** The call's bot's turn is waiting on a card his talking would otherwise close. */
    holding: () => { const bot = o.bot(); return !!bot && waitingNeeds().some((n) => n.bot === bot && n.blocking); },
    /** The voice passed his words on while holding: those cards close unrun; the words for the bot. */
    spokeOver: () => { const bot = o.bot(); const lines = bot ? ownerSpokeOverNeeds(bot) : []; return lines.length ? spokenOverWords(lines) : undefined; },
    pulse: () => pulseNeeds(),
    /** A call started: the voice hears what is waiting at once. */
    started: () => { last = ""; send(); },
    close: () => { clearTimeout(timer); needEvents.off("changed", soon); needEvents.off("due", due); },
  };
}
