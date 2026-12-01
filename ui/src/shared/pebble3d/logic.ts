// The 3D Pebble's decisions that need no drawing: what it should be doing for each thing the app says, which picture
// goes in its thought bubble, its colours from the bot's own pair, and when the screen is too slow to keep it. Kept
// apart from the drawing so they can be checked on their own, and so the small loader never pulls in three.js.
import type { WorkKind } from "../../../../src/shared/faces/work-kind";

export type Acting = "resting" | "listening" | "thinking" | "working" | "speaking" | "done";
/** The picture in the 3D bubble: 0 dots, 1 magnifying glass, 2 page, 3 pencil, 4 globe, 5 screen. */
export const PICTURE: Record<WorkKind, number> = { dots: 0, search: 1, page: 2, pencil: 3, globe: 4, screen: 5 };
export type Scene = { acting: Acting; picture: number; still: boolean };

/** What the 3D character does for the state the phone's team layer has worked out (the same word that goes in
 *  data-team-state) and the kind of work the 2D bubble would have shown. */
export function sceneFor(teamState: string, kind: WorkKind | null): Scene {
  if (teamState === "stopped") return { acting: "resting", picture: 0, still: true }; // stopped by safety: held still
  if (teamState === "speaking" || teamState === "listening") return { acting: teamState, picture: 0, still: false };
  if (teamState === "thinking") return { acting: "thinking", picture: 0, still: false };
  // Work with nothing more known about it shows the dots, and is acted as thinking it over.
  if (teamState === "working") return kind && kind !== "dots" ? { acting: "working", picture: PICTURE[kind], still: false } : { acting: "thinking", picture: 0, still: false };
  return { acting: "resting", picture: 0, still: false }; // idle, needs your OK, or anything not known here
}

/** Whether the 3D character is wanted at all: the switch is on, the settings have arrived, and the look is a pebble. */
export function wants3d(o: { setting: string | undefined; shape: string | undefined; gaveUp: boolean }): boolean {
  return o.setting === "on" && o.shape === "pebble" && !o.gaveUp;
}

/** Whether a frame the browser offers should be drawn. At rest about 30 a second is plenty; acting gets up to 60. */
export function frameDue(msSinceDrawn: number, calm: boolean): boolean {
  return msSinceDrawn >= (calm ? 26 : 10.5);
}

/** Watches how often the browser offers frames. `frame` says true once the rate has stayed under `minFps` for
 *  `seconds` whole seconds in a row. A phone in low power mode offers 30 a second, which is fine. */
export class FrameWatch {
  private span = 0;
  private frames = 0;
  private poor = 0;
  constructor(public minFps = 20, public seconds = 4) {}
  reset() {
    this.span = this.frames = this.poor = 0;
  }
  frame(ms: number): boolean {
    if (this.minFps <= 0) return false;
    if (!(ms > 0) || ms > 1000) { // a pause, not a slow frame: start the second again
      this.span = this.frames = 0;
      return false;
    }
    this.span += ms;
    this.frames++;
    if (this.span < 1000) return false;
    const fps = (this.frames * 1000) / this.span;
    this.poor = fps < this.minFps ? this.poor + 1 : 0;
    this.span = this.frames = 0;
    return this.poor >= this.seconds;
  }
}

/* ---------- colours ---------- */
type RGB = [number, number, number];
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
export const rgbOf = (hex: string): RGB => {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.trim());
  return m ? [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255] : [233 / 255, 99 / 255, 36 / 255]; // not a colour it can read: the orange
};
const hexOf = (c: RGB) => "#" + c.map(v => Math.round(clamp01(v) * 255).toString(16).padStart(2, "0")).join("").toUpperCase();
function toHsl([r, g, b]: RGB): RGB {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (d < 1e-6) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
function fromHsl([h, s, l]: RGB): RGB {
  const c = (1 - Math.abs(2 * l - 1)) * clamp01(s), hp = (((h % 360) + 360) % 360) / 60, x = c * (1 - Math.abs((hp % 2) - 1)), m = l - c / 2;
  const [r, g, b] = hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x] : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x];
  return [r + m, g + m, b + m];
}

export type Palette = { body: string; top: string; underside: string; glow: string; scatter: string; bounce: string; ground: string; mouth: string; ink: string };
/** The character's own colours from the bot's pair (the body colour and its lighter tint): the shaded underside, the
 *  warm light at its edges and under its skin, the glow it throws on the floor and the floor throws back, the inside of its mouth, and the ink
 *  of the pictures in its bubble. Each is the body colour moved by the same amounts the orange original was drawn with. */
export function paletteFor(base: string, tint: string): Palette {
  const [h, s, l] = toHsl(rgbOf(base));
  const to = (dh: number, sat: number, light: number) => hexOf(fromHsl([h + dh, sat, clamp01(light)]));
  return {
    body: hexOf(rgbOf(base)),
    top: hexOf(rgbOf(tint)),
    underside: to(-2, s * 0.78, l * 0.645),
    glow: to(5, Math.min(1, s * 1.22), Math.min(0.72, l + 0.085)),
    scatter: to(-5, Math.min(1, s * 1.22), Math.min(0.66, l + 0.012)),
    bounce: to(2, Math.min(1, s * 1.22), Math.min(0.74, l + 0.118)),
    ground: to(-1, s * 0.57, 0.427),
    mouth: to(-6, Math.min(0.75, s * 0.85), 0.18),
    ink: to(-2, Math.min(0.6, s * 0.68), 0.23),
  };
}
