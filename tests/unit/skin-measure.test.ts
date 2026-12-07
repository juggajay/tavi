// The skin spot diary's measuring, without a browser: the colour sums, the fits, the mm arithmetic, and the coin and
// the spot found on made-up photos (tests/unit/skin-synth.ts) of a coin of known size beside a dark spot of known
// size, straight on and at a slant, low contrast, with a hair across it, and taps that miss. Every picture is drawn
// here in code; none is a photo of a person.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import {
  across, area, coinHandle, coinTo, deltaE, drawnOutline, findCoin, findSpot, fitCircle, fitEllipse, flatness, fromMm, hull, lab, longest,
  otsu, prepareSpot, pxPerMm, spotFigures, spotOutline, toMm, traceOutline, type Ellipse, type Pt,
} from "../../ui/src/shared/checks/skin-measure.js";
import { GOLD, synthPhoto, type SynthOptions } from "./skin-synth.js";

const near = (got: number, want: number, within: number, what: string) => assert.ok(Math.abs(got - want) <= within, `${what}: ${got} against ${want} (within ${within})`);
const ellipsePoints = (cx: number, cy: number, a: number, b: number, t: number, n = 200): Pt[] =>
  Array.from({ length: n }, (_, i) => { const s = 2 * Math.PI * i / n, u = a * Math.cos(s), v = b * Math.sin(s); return [cx + u * Math.cos(t) - v * Math.sin(t), cy + u * Math.sin(t) + v * Math.cos(t)]; });

/* ---------- colour ---------- */
near(lab(255, 255, 255)[0], 100, 0.01, "white's lightness"); near(lab(255, 255, 255)[1], 0, 0.01, "white's a"); near(lab(255, 255, 255)[2], 0, 0.01, "white's b");
const red = lab(255, 0, 0);
near(red[0], 53.24, 0.05, "red L"); near(red[1], 80.09, 0.05, "red a"); near(red[2], 67.2, 0.05, "red b");
near(lab(0, 0, 0)[0], 0, 0.01, "black");
near(lab(127.5, 127.5, 127.5)[0], (lab(127, 127, 127)[0] + lab(128, 128, 128)[0]) / 2, 0.05, "an average between two levels");
assert.equal(deltaE([50, 10, 10], [50, 13, 14]), 5);

/* ---------- mm on the skin ---------- */
const straight: Ellipse = { cx: 0, cy: 0, a: 118, b: 118, angle: 0 };
assert.equal(pxPerMm(straight, 23.6), 10);
const oval = ellipsePoints(500, 400, 30, 20, 0.3);
let f = spotFigures(oval, straight, 23.6);
near(f.width_mm, 6, 0.05, "an ellipse's longest width"); near(f.across_mm, 4, 0.05, "its width at right angles"); near(f.area_mm2, Math.PI * 6, 0.1, "its area");
near(Math.hypot(f.long[0][0] - f.long[1][0], f.long[0][1] - f.long[1][1]), 60, 0.5, "the long line drawn where it was measured");
// At a slant: the coin's short axis 0.8 of its long one, across 30 degrees; a spot on that skin squashed the same way measures true.
const slant: Ellipse = { cx: 0, cy: 0, a: 118, b: 94.4, angle: Math.PI / 6 };
near(flatness(slant), 0.8, 1e-9, "flatness");
const squash = (p: Pt): Pt => { const c = Math.cos(slant.angle + Math.PI / 2), s = Math.sin(slant.angle + Math.PI / 2), u = p[0] * c + p[1] * s, v = -p[0] * s + p[1] * c; return [u * 0.8 * c - v * s, u * 0.8 * s + v * c]; };
f = spotFigures(ellipsePoints(0, 0, 30, 20, 1.1).map(squash), slant, 23.6);
near(f.width_mm, 6, 0.05, "longest width at a slant"); near(f.across_mm, 4, 0.05, "across at a slant"); near(f.area_mm2, Math.PI * 6, 0.1, "area at a slant");
const back = fromMm(toMm([123, -45], slant, 23.6), slant, 23.6);
near(back[0], 123, 1e-9, "there and back x"); near(back[1], -45, 1e-9, "there and back y");
assert.deepEqual(hull([[0, 0], [2, 0], [1, 1], [2, 2], [0, 2], [1, 0.5]]).length, 4);
const square: Pt[] = [[0, 0], [3, 0], [3, 4], [0, 4]];
assert.equal(longest(square).length, 5); near(across(square, longest(square)).length, 4.8, 1e-9, "across a rectangle's diagonal"); assert.equal(area(square), 12);

/* ---------- fits ---------- */
const circle = fitCircle(ellipsePoints(40, -20, 15, 15, 0, 30));
near(circle!.cx, 40, 1e-6, "circle x"); near(circle!.r, 15, 1e-6, "circle r");
const noisy = ellipsePoints(300, 200, 110, 90, 0.6, 96).map((p, i) => [p[0] + Math.sin(i * 12.9898) * 0.6, p[1] + Math.cos(i * 78.233) * 0.6] as Pt);
const fit = fitEllipse(noisy)!;
near(fit.cx, 300, 0.3, "ellipse x"); near(fit.cy, 200, 0.3, "ellipse y"); near(fit.a, 110, 0.3, "long half axis"); near(fit.b, 90, 0.3, "short half axis");
near(fit.angle, 0.6, 0.01, "its turn");
const round = fitEllipse(ellipsePoints(0, 0, 50, 50, 0, 60))!;
near(round.a, 50, 1e-3, "a circle fitted as an ellipse"); near(round.b, 50, 1e-3, "both axes");
const moved = coinTo(round, [0, 80]);
near(moved.a, 80, 1e-9, "the size handle sets the long half axis"); near(coinHandle(moved)[1], 80, 1e-9, "and sits at its end");
const two = [...Array(400).fill(0).map((_, i) => 2 + (i % 7) * 0.1), ...Array(100).fill(0).map((_, i) => 20 + (i % 5) * 0.2)];
const cut = otsu(two); assert.ok(cut > 2.6 && cut < 20, `Otsu's cut ${cut}`);

/* ---------- the outline of a mask ---------- */
const mask = new Uint8Array(10 * 10);
for (let y = 3; y < 6; y++) for (let x = 2; x < 5; x++) mask[y * 10 + x] = 1;
const loop = traceOutline(mask, 10, 10);
near(area(loop), 8.5, 1e-9, "a 3 x 3 block's outline, its corners cut"); assert.equal(Math.min(...loop.map(p => p[0])), 2); assert.equal(Math.max(...loop.map(p => p[0])), 5);
assert.equal(drawnOutline([[0, 0], [1, 0], [1, 1]]), null, "too few points to be an edge");
assert.ok(drawnOutline(ellipsePoints(0, 0, 20, 10, 0, 80))!.length >= 6);

/* ---------- on made-up photos ---------- */
type Case = { name: string; photo: SynthOptions; coinTap?: [number, number]; flatBelow?: number; flatNear?: number };
function measure(c: Case) {
  const photo = synthPhoto(c.photo), t = photo.truth;
  const coinTap: Pt = c.coinTap ? [t.coin.cx + c.coinTap[0] * t.coin.a, t.coin.cy + c.coinTap[1] * t.coin.a] : [t.coin.cx, t.coin.cy];
  const coin = findCoin(photo, coinTap);
  assert.ok(coin.ok, `${c.name}: the coin was found`);
  near(coin.coin.a, t.coin.a, Math.max(1.5, 0.008 * t.coin.a), `${c.name}: the coin's long half axis in px`);
  near(coin.coin.b, t.coin.b, Math.max(1.5, 0.01 * t.coin.a), `${c.name}: its short half axis`);
  near(coin.coin.cx, t.coin.cx, 1.5, `${c.name}: its middle`);
  const ppmm = pxPerMm(coin.coin, t.coinMm);
  const spot = findSpot(photo, t.spot, { ppmm, coin: coin.coin });
  assert.ok(spot.ok, `${c.name}: the spot was found`);
  const figures = spotFigures(spot.outline, coin.coin, t.coinMm);
  near(figures.width_mm, t.width_mm, 0.3, `${c.name}: longest width in mm`);
  near(figures.across_mm, t.across_mm, 0.3, `${c.name}: width at right angles in mm`);
  near(figures.area_mm2, t.area_mm2, 0.15 * t.area_mm2, `${c.name}: area in square mm`);
  return { photo, coin, figures, ppmm };
}
const results: string[] = [];
for (const c of [
  { name: "straight on, tapped off the coin's middle", photo: {}, coinTap: [0.45, -0.3] },
  { name: "straight on, a round spot", photo: { spot: { mm: [3.5, 3.4], at: [78, 50] } } },
  { name: "a larger spot turned 35 degrees", photo: { spot: { mm: [11, 7], at: [82, 44], angle: 35 }, seed: 11 } },
  { name: "a $2 coin (gold) at 14 px a mm", photo: { ppmm: 14, width: 1500, height: 1100, coin: { mm: 20.5, at: [32, 40], colour: GOLD }, spot: { mm: [5, 4.2], at: [70, 38], angle: -20 } } },
  { name: "tilted (0.9 across 30 degrees)", photo: { tilt: { flat: 0.9, angle: 30 }, spot: { mm: [6, 4], at: [80, 44], angle: 75 } } },
  { name: "tilted more (0.8 across 0 degrees)", photo: { tilt: { flat: 0.8, angle: 0 }, spot: { mm: [6, 4], at: [76, 44], angle: 20 } } },
  { name: "low contrast", photo: { spot: { mm: [6, 4.5], at: [80, 44], colour: [196, 150, 128] }, seed: 3 } },
  { name: "a hair across the spot", photo: { hair: { angle: 70, width: 2.5 }, spot: { mm: [6, 4], at: [80, 44], angle: 10 }, noise: 7 } },
  { name: "the spot just beside the coin", photo: { spot: { mm: [6, 4], at: [57.5, 46] }, noise: 6 } },
] as Case[]) {
  const m = measure(c);
  results.push(`${c.name}: coin ${m.coin.ok ? m.coin.coin.a.toFixed(1) : "-"} px (flat ${m.coin.ok ? m.coin.flat.toFixed(3) : "-"}), spot ${m.figures.width_mm} x ${m.figures.across_mm} mm`);
  if (c.name.startsWith("tilted more")) assert.ok(m.coin.ok && m.coin.flat < 0.85, "a phone held at a slant is noticed");
  if (c.name.startsWith("straight")) assert.ok(m.coin.ok && m.coin.flat > 0.97, "straight on is round");
}

// Taps that miss: plain skin for the spot, plain skin for the coin.
const plain = synthPhoto({ seed: 5 }), t = plain.truth, ppmm = 10, coinFound = findCoin(plain, [t.coin.cx, t.coin.cy]);
assert.ok(coinFound.ok);
assert.equal(findSpot(plain, [t.spot[0] - 15 * ppmm, t.spot[1] + 10 * ppmm], { ppmm, coin: coinFound.coin }).ok, false, "a tap on plain skin finds no spot");
assert.equal(findSpot(plain, [t.spot[0] + 6 * ppmm, t.spot[1] - 20 * ppmm], { ppmm, coin: coinFound.coin }).ok, false, "nor here");
assert.equal(findCoin(plain, [t.coin.cx + 4 * t.coin.a, t.coin.cy - 0.5 * t.coin.a]).ok, false, "a tap on skin finds no coin");

// The slider: larger takes in more, smaller less, and both still follow the spot.
const patch = prepareSpot(plain, t.spot, { ppmm, coin: coinFound.coin });
assert.ok(patch.ok);
const sizes = [-1, 0, 1].map(level => { const s = spotOutline(patch, level); assert.ok(s.ok, `level ${level}`); return area(s.outline); });
assert.ok(sizes[0] < sizes[1] && sizes[1] < sizes[2], `smaller, as found, larger: ${sizes.map(Math.round).join(", ")}`);

for (const line of results) console.log(`  ${line}`);
console.log("skin-measure: the colour sums, fits and mm arithmetic hold; on made-up photos the coin and the spot are found within 0.3 mm straight on, at a slant, at low contrast and across a hair; taps that miss find nothing.");
