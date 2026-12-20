// His voice on a call (20 December 2026): what the call hears from his microphone (voice.ts onMicLevel), shown by her
// face so he can see she is picking him up. Five soft bars under or beside the face (METER); a soft glow that swells
// behind or around a small face. Each place is a host: the level is one CSS variable on it (--mic, 0 to 1), and its
// stylesheet (mic-meter.css) moves the bars and the glow with transforms and opacity only, so nothing is laid out
// again as he talks. Her own speaking is her face moving; his is these, in the bot's colour, so the two read apart.
import "./mic-meter.css";

const hosts = new Set<HTMLElement>();
let shown = 0;

/** The bars: each a body and two round ends, moved apart and together by transforms (mic-meter.css). */
export const METER = `<span class="mic-meter" aria-hidden="true">${"<i><b></b></i>".repeat(5)}</span>`;

/** A place that shows his voice. Returns the way to let it go. */
export function micHost(el: HTMLElement) {
  hosts.add(el);
  el.style.setProperty("--mic", String(shown));
  return () => void hosts.delete(el);
}

/** The newest level, about twelve times a second: quick to rise, slower to fall, so a word reads as one movement. */
export function showMic(level: number) {
  let next = shown + (level - shown) * (level > shown ? 0.7 : 0.35);
  if (next < 0.02) next = 0;
  next = Math.round(next * 100) / 100;
  if (next === shown) return;
  shown = next;
  for (const el of hosts) el.style.setProperty("--mic", String(next));
}
