// His voice by her face on the PC (shared/mic-meter.ts): how it shows for a call in each state, and in which colour.
import type { TeamBot } from "../types";
import { colours } from "../avatar/shapes";

/** "live" while she can hear him, "rest" while she can't for now (muted, tap to talk, reconnecting); none with no call. */
export const micState = (state?: string) => { const s = state?.toLowerCase(); return !s || s === "connecting" ? undefined : s === "muted" || s === "tap" || s === "reconnecting" ? "rest" : "live"; };
/** The bot's own colour. */
export const botColour = (bot: TeamBot) => (colours as Record<string, readonly string[]>)[bot.look?.colour ?? ""]?.[0];
