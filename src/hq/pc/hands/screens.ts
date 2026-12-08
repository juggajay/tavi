// His screens and the pictures the bot sees of them. Written once, here, and tested: the screen helper is kept dumb and
// is only ever given real pixel positions on his desktop.
//
// Windows reports every monitor in real pixels, with the scaling he chose (100%, 125%, 150% ...) as dots per inch, and
// monitors to the left of or above the main one start at negative numbers. Each screen gets one picture size that never
// changes while its layout stays the same, within what the model can read without shrinking it again: 1456 pixels on the
// long side and 1,192,464 pixels in all (its own figure for a square picture, 1092 by 1092, about 1.15 megapixels).
// A point the bot gives in a picture maps back as real = left + round(x * width / pictureWidth), checked against bounds.

export const MAX_SIDE = 1456;
export const MAX_PIXELS = 1092 * 1092;

/** One monitor as the helper reports it: real pixels on the whole desktop, and dots per inch (96 is 100%). */
export type Monitor = { device: string; left: number; top: number; width: number; height: number; dpi: number; primary: boolean };
/** A monitor with its number (1 is the main screen), its scaling in percent, and its one picture size. */
export type Screen = Monitor & { n: number; scale: number; pw: number; ph: number };
export type Rect = { left: number; top: number; width: number; height: number };
export type Point = { x: number; y: number };

/** The largest picture of a width by height area that fits the limits, never larger than the area itself. */
export function fitPicture(width: number, height: number): { pw: number; ph: number } {
  const s = Math.min(1, MAX_SIDE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)));
  let pw = Math.max(1, Math.floor(width * s + 1e-6)), ph = Math.max(1, Math.floor(height * s + 1e-6));
  while (pw * ph > MAX_PIXELS) { if (pw >= ph) pw--; else ph--; }
  return { pw: Math.min(pw, MAX_SIDE), ph: Math.min(ph, MAX_SIDE) };
}

const whole = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;

/** Only monitors that make sense: a desktop is never larger than a few hundred thousand pixels in any direction. */
export function cleanMonitors(raw: unknown): Monitor[] {
  if (!Array.isArray(raw)) return [];
  const out: Monitor[] = [];
  for (const m of raw.slice(0, 16)) {
    if (!m || typeof m !== "object") continue;
    const o = m as Record<string, unknown>;
    if (!whole(o.left, -200_000, 200_000) || !whole(o.top, -200_000, 200_000) || !whole(o.width, 1, 100_000) || !whole(o.height, 1, 100_000)) continue;
    const dpi = whole(o.dpi, 48, 960) ? o.dpi : 96;
    out.push({ device: typeof o.device === "string" ? o.device.slice(0, 64) : "", left: o.left, top: o.top, width: o.width, height: o.height, dpi, primary: o.primary === true });
  }
  return out;
}

/** Screen 1 is the main screen; the others follow from left to right, then top to bottom. */
export function numberScreens(monitors: Monitor[]): Screen[] {
  const sorted = [...monitors].sort((a, b) => Number(b.primary) - Number(a.primary) || a.left - b.left || a.top - b.top);
  return sorted.map((m, i) => ({ ...m, n: i + 1, scale: Math.round((m.dpi / 96) * 100), ...fitPicture(m.width, m.height) }));
}

/** "Screen 2: 3840×2160 real, scaling 150%, shown 1456×819; give x,y in this picture." */
export function screenLine(s: Screen, count: number): string {
  return `Screen ${s.n}${count > 1 && s.n === 1 ? " (main)" : ""}: ${s.width}×${s.height} real, scaling ${s.scale}%, shown ${s.pw}×${s.ph}; give x,y in this picture.`;
}
/** The other screens, briefly. */
export function otherScreens(screens: Screen[], shown: number): string {
  const others = screens.filter((s) => s.n !== shown);
  return others.length ? `Other screens: ${others.map((s) => `${s.n}${s.n === 1 ? " (main)" : ""} ${s.width}×${s.height}, scaling ${s.scale}%`).join("; ")}.` : "";
}

/** A point in a screen's picture, as real pixels on his desktop; or plain words saying what is allowed. */
export function toReal(s: Screen, x: number, y: number): Point | string {
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= s.pw || y >= s.ph)
    return `x must be from 0 to ${s.pw - 1} and y from 0 to ${s.ph - 1} in screen ${s.n}'s picture. Nothing was done.`;
  const rx = s.left + Math.round((x * s.width) / s.pw), ry = s.top + Math.round((y * s.height) / s.ph);
  return { x: Math.min(Math.max(rx, s.left), s.left + s.width - 1), y: Math.min(Math.max(ry, s.top), s.top + s.height - 1) };
}

/** A real point back in a screen's picture, or null when it is not on that screen. */
export function toPicture(s: Screen, rx: number, ry: number): Point | null {
  if (rx < s.left || ry < s.top || rx >= s.left + s.width || ry >= s.top + s.height) return null;
  return { x: Math.min(Math.round(((rx - s.left) * s.pw) / s.width), s.pw - 1), y: Math.min(Math.round(((ry - s.top) * s.ph) / s.height), s.ph - 1) };
}

/** Which screen a real point is on, or null. */
export function screenAt(screens: Screen[], rx: number, ry: number): Screen | null {
  return screens.find((s) => rx >= s.left && ry >= s.top && rx < s.left + s.width && ry < s.top + s.height) ?? null;
}

/** The screen showing most of a window (by its middle), or null when none does. */
export function screenOfRect(screens: Screen[], r: Rect): Screen | null {
  return screenAt(screens, r.left + Math.floor(r.width / 2), r.top + Math.floor(r.height / 2));
}

/** A window's place in a screen's picture, cut to that screen: "200,100 to 900,600". */
export function rectInPicture(s: Screen, r: Rect): string | null {
  const left = Math.max(r.left, s.left), top = Math.max(r.top, s.top);
  const right = Math.min(r.left + r.width, s.left + s.width), bottom = Math.min(r.top + r.height, s.top + s.height);
  if (right <= left || bottom <= top) return null;
  const a = toPicture(s, left, top)!, b = toPicture(s, right - 1, bottom - 1)!;
  return `${a.x},${a.y} to ${b.x},${b.y}`;
}

/** Part of a screen, given as [x0, y0, x1, y1] in that screen's picture, to see larger. */
export type Part = Rect & { pw: number; ph: number; zoom: number; box: [number, number, number, number] };
export function partOf(s: Screen, box: number[]): Part | string {
  const [x0, y0, x1, y1] = box;
  if (box.length !== 4 || ![x0, y0, x1, y1].every(Number.isFinite) || x0 < 0 || y0 < 0 || x1 > s.pw || y1 > s.ph || x1 - x0 < 8 || y1 - y0 < 8)
    return `box is [x0, y0, x1, y1] in screen ${s.n}'s picture: from 0,0 to ${s.pw},${s.ph}, at least 8 wide and high. Nothing was done.`;
  const left = s.left + Math.round((x0 * s.width) / s.pw), top = s.top + Math.round((y0 * s.height) / s.ph);
  const right = s.left + Math.round((x1 * s.width) / s.pw), bottom = s.top + Math.round((y1 * s.height) / s.ph);
  const width = Math.max(1, right - left), height = Math.max(1, bottom - top);
  const { pw, ph } = fitPicture(width, height);
  return { left, top, width, height, pw, ph, zoom: pw / (x1 - x0), box: [Math.round(x0), Math.round(y0), Math.round(x1), Math.round(y1)] };
}

/** The words with a part: where it is and how to turn its numbers into the screen picture's numbers. */
export function partLine(s: Screen, p: Part): string {
  const z = Math.round(p.zoom * 100) / 100;
  return `Part of screen ${s.n}: ${p.box[0]},${p.box[1]} to ${p.box[2]},${p.box[3]} in its picture, shown ${p.pw}×${p.ph} (${z} times larger). ` +
    `Clicks still use screen ${s.n}'s picture numbers: a point at u,v here is ${p.box[0]} + u ÷ ${z}, ${p.box[1]} + v ÷ ${z} there.`;
}
