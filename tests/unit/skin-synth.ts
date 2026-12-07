// Made-up photos for the skin spot diary's tests, drawn here in code: skin-coloured, slightly uneven and noisy, a coin
// of known size (with a rim, some relief and a shine, like a real one) and a dark spot of known size beside it,
// straight on or as if the phone were held at a slant. Never a photo of a person. Repeatable: the same options give
// the same picture.

export type Rgb = [number, number, number];
export type SynthOptions = {
  width?: number; height?: number;
  /** Pixels per mm on the skin. */
  ppmm?: number;
  skin?: Rgb; noise?: number; seed?: number;
  /** The coin: its size across in mm, its middle in mm from the top left, its colour. */
  coin?: { mm: number; at: [number, number]; colour?: Rgb };
  /** The spot: an ellipse this many mm long and wide, turned by `angle` degrees, its middle in mm from the top left. */
  spot?: { mm: [number, number]; at: [number, number]; angle?: number; colour?: Rgb };
  /** A hair: a dark line through the spot's middle, `width` pixels wide, at `angle` degrees, 30 mm long. */
  hair?: { angle: number; width: number };
  /** The phone at a slant: the picture squashed to `flat` across the direction `angle` (degrees), about its middle. */
  tilt?: { flat: number; angle: number };
};
export type SynthPhoto = {
  width: number; height: number; data: Uint8ClampedArray;
  truth: {
    ppmm: number; coinMm: number;
    /** The coin as it shows in the picture: middle, half its long and short axes in pixels. */
    coin: { cx: number; cy: number; a: number; b: number };
    /** The spot's middle in the picture. */
    spot: [number, number];
    width_mm: number; across_mm: number; area_mm2: number;
  };
};

function random(seed: number) { let s = seed >>> 0; return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32; }
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
/** How much of a pixel an edge covers, from its distance outside (+) the shape: a soft two-pixel edge, like a lens. */
const cover = (outside: number) => Math.max(0, Math.min(1, 0.5 - outside / 2));

export const SKIN: Rgb = [222, 178, 154];
export const SILVER: Rgb = [176, 177, 172];
export const GOLD: Rgb = [196, 158, 74];
export const BROWN: Rgb = [112, 74, 56];

export function synthPhoto(o: SynthOptions = {}): SynthPhoto {
  const width = o.width ?? 1200, height = o.height ?? 900, ppmm = o.ppmm ?? 10, skin = o.skin ?? SKIN;
  const rnd = random(o.seed ?? 7), gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
  const coin = o.coin ?? { mm: 23.6, at: [42, 46] as [number, number] };
  const spot = o.spot ?? { mm: [6, 4] as [number, number], at: [80, 44] as [number, number] };
  const cc: [number, number] = [coin.at[0] * ppmm, coin.at[1] * ppmm], R = coin.mm / 2 * ppmm, metal = coin.colour ?? SILVER;
  const sc: [number, number] = [spot.at[0] * ppmm, spot.at[1] * ppmm], sa = spot.mm[0] / 2 * ppmm, sb = spot.mm[1] / 2 * ppmm;
  const st = (spot.angle ?? 0) * Math.PI / 180, sCos = Math.cos(st), sSin = Math.sin(st), dark = spot.colour ?? BROWN;
  const flat = o.tilt?.flat ?? 1, ta = (o.tilt?.angle ?? 0) * Math.PI / 180, tCos = Math.cos(ta), tSin = Math.sin(ta);
  const mid: [number, number] = [width / 2, height / 2];
  /** The picture's point back on the skin (undoing the squash), and a point on the skin as it shows in the picture. */
  const toSkin = (x: number, y: number): [number, number] => { const dx = x - mid[0], dy = y - mid[1], u = (dx * tCos + dy * tSin) / flat, v = -dx * tSin + dy * tCos; return [mid[0] + u * tCos - v * tSin, mid[1] + u * tSin + v * tCos]; };
  const toPicture = (x: number, y: number): [number, number] => { const dx = x - mid[0], dy = y - mid[1], u = (dx * tCos + dy * tSin) * flat, v = -dx * tSin + dy * tCos; return [mid[0] + u * tCos - v * tSin, mid[1] + u * tSin + v * tCos]; };
  // The coin's relief: a few raised shapes inside its rim, lighter on one side.
  const relief = [[-0.25, -0.1, 0.22, 0.14], [0.2, 0.15, 0.16, 0.26], [0.05, -0.35, 0.3, 0.08], [-0.1, 0.4, 0.2, 0.1]];
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [px, py] = toSkin(x + 0.5, y + 0.5);
    // Skin, a little uneven: slow waves and a gentle slope of light across the picture.
    const shade = 5 * Math.sin(2 * Math.PI * px / (38 * ppmm)) + 4 * Math.cos(2 * Math.PI * py / (51 * ppmm) + 1) + 6 * (x / width - 0.5);
    let c: Rgb = [skin[0] + shade, skin[1] + shade * 0.85, skin[2] + shade * 0.8];
    // The spot: darker in its middle.
    const sx = (px - sc[0]) * sCos + (py - sc[1]) * sSin, sy = -(px - sc[0]) * sSin + (py - sc[1]) * sCos;
    const rho = Math.hypot(sx / sa, sy / sb);
    if (rho < 1.5) {
      const radius = rho > 0 ? Math.hypot(sx, sy) / rho : Math.min(sa, sb);
      c = mix(c, mix(dark, dark.map(v => v * 0.82) as Rgb, Math.max(0, 1 - rho)), cover((rho - 1) * radius));
    }
    // A hair through the spot's middle.
    if (o.hair) {
      const ha = o.hair.angle * Math.PI / 180, along = (px - sc[0]) * Math.cos(ha) + (py - sc[1]) * Math.sin(ha), off = -(px - sc[0]) * Math.sin(ha) + (py - sc[1]) * Math.cos(ha);
      if (Math.abs(along) < 15 * ppmm) c = mix(c, [58, 44, 38], cover(Math.abs(off) - o.hair.width / 2));
    }
    // The coin: a rim a little darker, raised shapes, a shine.
    const dx = px - cc[0], dy = py - cc[1], r = Math.hypot(dx, dy);
    if (r < R + 3) {
      let m: Rgb = metal;
      if (r > 0.87 * R && r < 0.95 * R) m = metal.map(v => v * 0.86) as Rgb;
      for (const [ox, oy, rx, ry] of relief) { const q = Math.hypot((dx / R - ox) / rx, (dy / R - oy) / ry); if (q < 1) m = metal.map(v => v * (dx / R - ox < 0 ? 1.08 : 0.9)) as Rgb; }
      const shine = Math.hypot(dx / R + 0.35, dy / R + 0.3) / 0.2;
      if (shine < 1) m = mix(m, [238, 238, 234], (1 - shine) * 0.9);
      c = mix(c, m, cover(r - R));
    }
    const k = (y * width + x) * 4, n = o.noise ?? 4;
    data[k] = c[0] + n * gauss(); data[k + 1] = c[1] + n * gauss(); data[k + 2] = c[2] + n * gauss(); data[k + 3] = 255;
  }
  const coinAt = toPicture(cc[0], cc[1]);
  return {
    width, height, data,
    truth: {
      ppmm, coinMm: coin.mm, coin: { cx: coinAt[0], cy: coinAt[1], a: R, b: R * flat }, spot: toPicture(sc[0], sc[1]),
      width_mm: Math.max(...spot.mm), across_mm: Math.min(...spot.mm), area_mm2: Math.PI * spot.mm[0] * spot.mm[1] / 4,
    },
  };
}
