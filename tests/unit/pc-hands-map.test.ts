// The hands' coordinate maths, written once in TypeScript: one picture size per screen within the model's limits, the
// screens numbered, and a point in a picture mapped to real pixels on his desktop, with mixed scaling and screens to the
// left of and above the main one (negative numbers). The screen helper is only ever given these real pixels.
import assert from "node:assert/strict";
import { cleanMonitors, fitPicture, MAX_PIXELS, MAX_SIDE, numberScreens, otherScreens, partLine, partOf, rectInPicture, screenAt, screenLine, screenOfRect, toPicture, toReal, type Monitor, type Screen } from "../../src/hq/pc/hands/screens.js";

/* ---------------- one picture size per screen ---------------- */
assert.deepEqual(fitPicture(3840, 2160), { pw: 1456, ph: 819 }, "the plan's own example: a 4K screen shown 1456×819");
assert.deepEqual(fitPicture(1920, 1080), { pw: 1456, ph: 819 }, "a full HD screen the same");
assert.deepEqual(fitPicture(2560, 1440), { pw: 1456, ph: 819 });
assert.deepEqual(fitPicture(1366, 768), { pw: 1366, ph: 768 }, "a small screen is shown as it is, never enlarged");
assert.deepEqual(fitPicture(800, 600), { pw: 800, ph: 600 });
for (const [w, h] of [[3840, 2160], [1920, 1200], [2560, 1920], [1440, 2560], [5120, 1440], [7680, 4320], [1080, 1920], [3000, 2000], [2048, 2048], [1, 1], [100000, 1], [1, 100000], [1093, 1093], [1456, 900]]) {
  const { pw, ph } = fitPicture(w, h);
  assert.ok(pw >= 1 && ph >= 1, `${w}×${h}: something to see`);
  assert.ok(Math.max(pw, ph) <= MAX_SIDE, `${w}×${h}: at most ${MAX_SIDE} on the long side (got ${pw}×${ph})`);
  assert.ok(pw * ph <= MAX_PIXELS, `${w}×${h}: at most ${MAX_PIXELS} pixels (got ${pw * ph})`);
  assert.ok(pw <= w && ph <= h, `${w}×${h}: never enlarged`);
  if (w > 10 && h > 10) assert.ok(Math.abs(pw / ph - w / h) / (w / h) < 0.01, `${w}×${h}: the same shape (got ${pw}×${ph})`);
}
assert.equal(MAX_PIXELS, 1_192_464, "about 1.15 megapixels: 1092 by 1092");
assert.deepEqual(fitPicture(2048, 2048), { pw: 1092, ph: 1092 }, "a square screen: 1092 by 1092");
assert.deepEqual(fitPicture(1440, 2560), { pw: 819, ph: 1456 }, "a screen standing on end");

/* ---------------- his monitors, as the helper reports them ---------------- */
const monitors: Monitor[] = [
  { device: "\\\\.\\DISPLAY2", left: -1920, top: -300, width: 1920, height: 1080, dpi: 96, primary: false },
  { device: "\\\\.\\DISPLAY3", left: 3840, top: 0, width: 1440, height: 2560, dpi: 120, primary: false },
  { device: "\\\\.\\DISPLAY1", left: 0, top: 0, width: 3840, height: 2160, dpi: 144, primary: true },
];
const screens = numberScreens(monitors);
assert.deepEqual(screens.map((s) => [s.n, s.device, s.scale, s.pw, s.ph]), [
  [1, "\\\\.\\DISPLAY1", 150, 1456, 819],
  [2, "\\\\.\\DISPLAY2", 100, 1456, 819],
  [3, "\\\\.\\DISPLAY3", 125, 819, 1456],
], "screen 1 is the main one; the others from left to right; each with its scaling and picture size");
const [main, left, tall] = screens as [Screen, Screen, Screen];

assert.equal(screenLine(main, 3), "Screen 1 (main): 3840×2160 real, scaling 150%, shown 1456×819; give x,y in this picture.", "the words every look gives");
assert.equal(screenLine(left, 3), "Screen 2: 1920×1080 real, scaling 100%, shown 1456×819; give x,y in this picture.");
assert.equal(screenLine(main, 1), "Screen 1: 3840×2160 real, scaling 150%, shown 1456×819; give x,y in this picture.", "no '(main)' with one screen");
assert.match(otherScreens(screens, 1), /^Other screens: 2 1920×1080, scaling 100%; 3 1440×2560, scaling 125%\.$/);
assert.equal(otherScreens([main], 1), "");

assert.deepEqual(cleanMonitors([{ device: "x", left: 0, top: 0, width: 0, height: 10, dpi: 96 }, { left: 1.5, top: 0, width: 10, height: 10 }, null, "x",
  { device: "ok", left: -5, top: -5, width: 10, height: 10, dpi: 9999, primary: true }]), [{ device: "ok", left: -5, top: -5, width: 10, height: 10, dpi: 96, primary: true }],
  "only monitors that make sense; a strange scaling is taken as 100%");
assert.deepEqual(cleanMonitors("nonsense"), []);

/* ---------------- a point in a picture, as real pixels ---------------- */
// real = left + round(x × width / pictureWidth)
assert.deepEqual(toReal(main, 0, 0), { x: 0, y: 0 });
assert.deepEqual(toReal(main, 728, 409.5), { x: 1920, y: 1080 }, "the middle of the 4K screen");
assert.deepEqual(toReal(main, 1455, 818), { x: 3837, y: 2157 }, "the far corner stays on the screen");
assert.deepEqual(toReal(main, 1455.9, 818.9), { x: 3839, y: 2159 }, "just short of the edge: the last real pixel, never past it");
assert.deepEqual(toReal(left, 0, 0), { x: -1920, y: -300 }, "the screen to the left and above: negative numbers");
assert.deepEqual(toReal(left, 728, 409.5), { x: -960, y: 240 }, "its middle");
assert.deepEqual(toReal(left, 1455, 818), { x: -1, y: 779 }, "its far corner is the last pixel left of the main screen");
assert.deepEqual(toReal(tall, 0, 0), { x: 3840, y: 0 }, "the screen on end, to the right");
assert.deepEqual(toReal(tall, 818, 1455), { x: 5278, y: 2558 });
assert.deepEqual(toReal(tall, 409.5, 728), { x: 4560, y: 1280 });
for (const [x, y] of [[-1, 0], [0, -0.5], [1456, 0], [0, 819], [NaN, 0], [0, Infinity]])
  assert.equal(toReal(main, x, y), "x must be from 0 to 1455 and y from 0 to 818 in screen 1's picture. Nothing was done.", `out of bounds: ${x}, ${y}`);
assert.match(toReal(tall, 819, 0) as string, /^x must be from 0 to 818 and y from 0 to 1455 in screen 3's picture/);

// Every point of every picture lands on its own screen, and back again within a pixel of the picture.
for (const s of screens) {
  for (const [x, y] of [[0, 0], [s.pw - 1, 0], [0, s.ph - 1], [s.pw - 1, s.ph - 1], [s.pw / 3, s.ph / 7], [s.pw - 0.01, s.ph - 0.01]]) {
    const r = toReal(s, x, y);
    assert.ok(typeof r !== "string", `screen ${s.n}: ${x}, ${y} is in bounds`);
    assert.equal(screenAt(screens, r.x, r.y)?.n, s.n, `screen ${s.n}: ${x}, ${y} lands on screen ${s.n} (${r.x}, ${r.y})`);
    const back = toPicture(s, r.x, r.y)!;
    assert.ok(Math.abs(back.x - x) <= 1 && Math.abs(back.y - y) <= 1, `screen ${s.n}: ${x}, ${y} comes back as ${back.x}, ${back.y}`);
  }
}
assert.equal(toPicture(main, -1, 0), null, "a point left of a screen is not on it");
assert.equal(toPicture(left, 0, 0), null, "the main screen's corner is not on the left screen");
assert.deepEqual(toPicture(left, -1, 779), { x: 1455, y: 818 });
assert.equal(screenAt(screens, -1, 780), null, "below the left screen is on no screen");
assert.equal(screenAt(screens, 5280, 0), null, "right of the screen on end is on no screen");

/* ---------------- windows on screens ---------------- */
assert.equal(screenOfRect(screens, { left: -1900, top: -280, width: 1800, height: 1000 })?.n, 2);
assert.equal(screenOfRect(screens, { left: -200, top: 100, width: 1000, height: 500 })?.n, 1, "a window across two screens belongs to the one with its middle");
assert.equal(rectInPicture(main, { left: 100, top: 100, width: 1600, height: 1000 }), "38,38 to 644,417");
assert.equal(rectInPicture(main, { left: -200, top: -50, width: 400, height: 300 }), "0,0 to 75,94", "cut to the screen");
assert.equal(rectInPicture(main, { left: -1900, top: -280, width: 1800, height: 1000 }), null, "not on this screen");

/* ---------------- part of a screen, larger ---------------- */
const part = partOf(main, [364, 204.75, 728, 409.5]);
assert.ok(typeof part !== "string");
assert.deepEqual([part.left, part.top, part.width, part.height, part.pw, part.ph], [960, 540, 960, 540, 960, 540], "a quarter of the 4K screen, at its real size");
assert.equal(Math.round(part.zoom * 100) / 100, 2.64);
assert.equal(partLine(main, part), "Part of screen 1: 364,205 to 728,410 in its picture, shown 960×540 (2.64 times larger). Clicks still use screen 1's picture numbers: a point at u,v here is 364 + u ÷ 2.64, 205 + v ÷ 2.64 there.");
const leftPart = partOf(left, [0, 0, 100, 100]);
assert.ok(typeof leftPart !== "string");
assert.deepEqual([leftPart.left, leftPart.top], [-1920, -300], "a part of the left screen keeps its negative numbers");
for (const box of [[0, 0, 4, 100], [10, 10, 5, 50], [-1, 0, 100, 100], [0, 0, 1457, 100], [0, 0, 100], [0, 0, NaN, 10]])
  assert.match(partOf(main, box) as string, /^box is \[x0, y0, x1, y1\] in screen 1's picture: from 0,0 to 1456,819/, `a bad box: ${box}`);
const whole = partOf(main, [0, 0, 1456, 819]);
assert.ok(typeof whole !== "string" && whole.pw === 1456 && whole.ph === 819 && whole.width === 3840, "the whole screen as a part is the screen's picture again");

console.log("pc-hands-map: ok");
