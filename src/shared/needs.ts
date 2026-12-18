// What waits for his tap, from any bot, as both apps' "needs you" layer shows it (src/hq/needs.ts gathers it): a command
// permission card, one of Tavi's own approvals, a bot's ask to open his PC, and "You have the mouse and keyboard". Kept
// free of imports that need Node, so the gateway and both apps share the words.

/** command: an engine's command permission card (hq/engines/approvals.ts); approval: one of Tavi's own approvals
 *  (broker.ts), answered with its nonce; pc-ask: a bot asks him to open his PC (hq/pc/access.ts); hands: he has taken the
 *  mouse and keyboard from a bot that has access (Hand back gives them back). */
export type NeedKind = "command" | "approval" | "pc-ask" | "hands";
/** One engine answer: the button's words and what it sends (POST /api/hq/engine-approvals/:id { choice }). */
export type EngineChoice = readonly [label: string, choice: "once" | "deny" | "job" | "request"];
export type Need = {
  /** The card's own id: the engine card's item, the approval, the ask, or the open access. */
  id: string;
  kind: NeedKind;
  bot: string;
  botName: string;
  /** One plain line: what it wants. Never a command, a PIN or anything typed. */
  line: string;
  /** When it started waiting (ms), for oldest first. */
  at: number;
  /** The page with the whole card (an engine card, or an approval's draft), when there is one. */
  item?: string | null;
  /** command: the card's answers, as its page offers them. */
  choices?: EngineChoice[];
  /** approval: what the decide message needs; task: the plain words Allow for this task covers, when offered. */
  approval?: { nonce: string; task?: string };
  /** pc-ask: how long he is asked for (the PIN sheet starts there). */
  minutes?: 15 | 60 | null;
  /** True when his talking on a call would otherwise stop the bot's turn that is waiting on it (the call holds it). */
  blocking?: boolean;
};

// A job he asked for offers every command of that job; a card in his own conversation that one request (engine-approval.ts).
export const JOB_CHOICES: EngineChoice[] = [["Allow for this job", "job"], ["Just this once", "once"], ["No", "deny"]];
export const REQUEST_CHOICES: EngineChoice[] = [["Allow for this request", "request"], ["Just this once", "once"], ["No", "deny"]];
export const TURN_CHOICES: EngineChoice[] = [["Allow once", "once"], ["No", "deny"]];

/** The small heading over each card: "Pebble needs your OK", "Pebble asks to use your PC", "You have the mouse and keyboard". */
export function needHeading(n: Pick<Need, "kind" | "botName">): string {
  // (the line itself says what: the heading is whose, and what it is waiting for)
  return n.kind === "hands" ? `${n.botName} has stopped` : `${n.botName} needs your OK`;
}
/** "1 of 2" when more than one is waiting. */
export const needCount = (at: number, of: number) => of > 1 ? `${at + 1} of ${of}` : "";
/** The push when no app of his has the card up: the bot's name and nothing private. */
export const pushTitle = (botName: string) => `${botName} needs your OK`;
export const PUSH_BODY = "Open Tavi to answer.";

/** Which of his apps have it up now, as a bot or the voice says it. */
export type Where = "phone" | "desktop";
export function whereWords(where: Where[]): string {
  const phone = where.includes("phone"), desktop = where.includes("desktop");
  return phone && desktop ? "on his phone and on the PC app" : phone ? "on his phone" : desktop ? "on the PC app" : "";
}
/** The words a bot's tool result carries about the card: on his screen now and where, or that no app has it up yet. */
export function cardWords(where: Where[]): string {
  const at = whereWords(where);
  return at ? `The card is up ${at} now, waiting for his tap.`
    : "No app of his has the card up yet, so it is not in front of him: it will appear when he opens Tavi. Say that, and never say it is on his screen.";
}
