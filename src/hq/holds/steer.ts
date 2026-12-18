// The way into a bot's running turn on its own profile (the one with the computer), for the page hold's plain words
// (18 December 2026). The Hermes engine sets it while a turn runs (engines/hermes.ts sessionRequest: the engine's
// POST /v1/runs/{id}/steer, which reaches the model after the step it is on) and clears it when the turn ends.
type Steer = { run: string; send: (text: string) => Promise<number> };
const live = new Map<string, Steer>();

export function setLiveRun(bot: string, run: string, send: Steer["send"]) { live.set(bot, { run, send }); }
export function clearLiveRun(bot: string, run: string | undefined) { if (run && live.get(bot)?.run === run) live.delete(bot); }
/** Tell the bot's running turn. "untold" when no turn of it is running there, or the engine did not take the words. */
export async function tellLiveRun(bot: string, text: string): Promise<"told" | "untold"> {
  const steer = live.get(bot);
  if (!steer) return "untold";
  try { const status = await steer.send(text); return status >= 200 && status < 300 ? "told" : "untold"; }
  catch { return "untold"; }
}
