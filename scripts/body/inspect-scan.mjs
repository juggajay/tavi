// Look inside a body scan recording, on this PC, without Tavi running:
//
//   node scripts/body/inspect-scan.mjs <recording.r3d | the app's scan folder> [--out <folder>] [--measure]
//        [--rotate 0|90|180|270] [--mirror] [--gravity-sign -1] [--principal given|mirror-x|mirror-y|mirrored]
//
// It prints what the recording holds (Record3D's metadata fields, or the app's scan.json), how many frames, their sizes,
// whether the depth frames decode (and the first one's distances), which way up the frames were turned and where gravity
// came from; saves the first, middle and last depth frames as grey pictures (near light, far dark, no reading black)
// in --out (default: a folder beside the recording); and with --measure runs the measuring (stages 0 and 1, and the
// girths) and prints the figures. Nothing is written to Tavi's data folder and nothing is sent anywhere. The reading
// options are the same as a scan's own on the PC (for when a phone's conventions turn out different).
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { register } from "tsx/esm/api";

register();
const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const file = args.find((a, i) => !a.startsWith("--") && !["--out", "--rotate", "--gravity-sign", "--principal"].includes(args[i - 1]));
const use = "Use: node scripts/body/inspect-scan.mjs <recording.r3d | scan folder> [--out folder] [--measure] [--rotate 90] [--mirror] [--gravity-sign -1] [--principal mirrored]";
if (!file || !existsSync(file)) { console.log(file ? `There is nothing at ${file}.` : use); process.exit(1); }
const options = {};
if (flag("--rotate") !== undefined) options.rotate = Number(flag("--rotate"));
if (args.includes("--mirror")) options.mirror = true;
if (flag("--gravity-sign") !== undefined) options.gravity_sign = Number(flag("--gravity-sign"));
if (flag("--principal") !== undefined) options.principal = flag("--principal");
const line = (label, value) => console.log(`${label.padEnd(22)} ${value}`);
const stats = (d) => {
  let n = 0, none = 0, min = Infinity, max = 0, sum = 0; const hist = new Array(8).fill(0);
  for (const v of d) { if (!(v > 0)) { none++; continue; } n++; min = Math.min(min, v); max = Math.max(max, v); sum += v; hist[Math.min(7, Math.floor(v))]++; }
  return { readings: n, none, min: n ? min.toFixed(3) : "-", max: max.toFixed(3), mean: n ? (sum / n).toFixed(3) : "-", by_metre: hist.map((c, k) => `${k}-${k + 1} m: ${c}`).join(", ") };
};
try {
  const { checkOptions } = await import("../../src/body/scan/shape.ts");
  const opts = checkOptions(options);
  const { depthPng } = await import("../../src/body/scan/png.ts");
  let scan;
  console.log(`${path.basename(file)} (${(statSync(file).isDirectory() ? 0 : statSync(file).size / 1048576).toFixed(1)} MB)`);
  if (statSync(file).isDirectory()) {
    const { readContractScan } = await import("../../src/body/scan/read-contract.ts");
    scan = readContractScan(file, opts);
    line("Kind", "Tavi app scan (scan.json)");
  } else {
    const { openR3d } = await import("../../src/body/scan/read-r3d.ts");
    const opened = openR3d(file, opts);
    scan = opened.scan;
    const r = opened.report;
    line("Kind", "Record3D recording (.r3d)");
    line("Zip entries", r.entries);
    line("Metadata fields", Object.keys(r.meta).join(", "));
    for (const k of ["w", "h", "dw", "dh", "fps", "cameraType", "K"]) if (r.meta[k] !== undefined) line(`  ${k}`, JSON.stringify(r.meta[k]));
    if (Array.isArray(r.meta.poses)) line("  poses", `${r.meta.poses.length}, the first ${JSON.stringify(r.meta.poses[0])}`);
    line("Colour size", `${r.colour.w ?? "?"} x ${r.colour.h ?? "?"}`);
    line("Depth size as stored", `${r.depth.w} x ${r.depth.h}`);
    line("Confidence frames", r.conf ? "yes" : "no");
    line("Turned upright by", `${r.turn * 90} degrees clockwise`);
    line("Gravity", r.gravity);
  }
  line("Frames", scan.frames.length);
  line("Depth as read", `${scan.width} x ${scan.height}`);
  line("Intrinsics", JSON.stringify(Object.fromEntries(Object.entries(scan.intrinsics).map(([k, v]) => [k, Math.round(v * 100) / 100]))));
  line("Gravity vector", scan.gravity ? JSON.stringify(scan.gravity.map(v => Math.round(v * 1000) / 1000)) : "none");
  line("Time span", `${scan.frames[0].t.toFixed(2)} to ${scan.frames.at(-1).t.toFixed(2)} s`);
  const out = flag("--out") ?? `${file.replace(/[\\/]+$/, "")}-inspect`;
  mkdirSync(out, { recursive: true });
  const picks = [...new Set([0, Math.floor(scan.frames.length / 2), scan.frames.length - 1])];
  for (const k of picks) {
    const f = scan.frames[k], t0 = Date.now(), d = f.depth();
    line(`Depth frame ${f.i}`, `decoded in ${Date.now() - t0} ms: ${JSON.stringify(stats(d))}`);
    writeFileSync(path.join(out, `depth-${f.i}.png`), depthPng(d, scan.width, scan.height));
  }
  line("Pictures in", out);
  for (const n of scan.notes) console.log(`Note: ${n}`);
  if (args.includes("--measure")) {
    const { measure } = await import("../../src/body/scan/engine.ts");
    const { girthStage } = await import("../../src/body/scan/girth.ts");
    let last = -1;
    const r = measure(scan, p => { const pc = Math.floor(p * 10); if (pc !== last) { last = pc; process.stdout.write(`${pc * 10}% `); } }, girthStage().run);
    console.log("");
    if (!r.ok) console.log(`Not measured: ${r.why}`);
    else {
      line("Measured in", `${(r.ms / 1000).toFixed(1)} s; quality ${r.quality}; ${r.frames.usable} usable, ${r.frames.front} facing, ${r.frames.side} side-on`);
      line("Height", `${r.height.cm} cm (spread ${r.height.spread})`);
      line("Landmarks (cm up)", JSON.stringify(r.landmarks));
      for (const [k, f] of Object.entries(r.widths)) line(`Width ${k}`, `${f.cm} cm (spread ${f.spread}, ${f.n} frames)`);
      for (const [k, f] of Object.entries(r.depths)) line(`Depth ${k}`, `${f.cm} cm (spread ${f.spread}, ${f.n} frames)`);
      for (const [k, g] of Object.entries(r.girths)) line(`Girth ${k}`, g.cm === null ? `withheld: ${g.withheld}` : `${g.cm} cm (${Math.round(g.seen * 100)}% seen, frames agree within ${g.agree} cm)`);
      for (const n of r.notes) console.log(`Note: ${n}`);
    }
  }
  scan.dispose?.();
  process.exit(0);
} catch (error) {
  console.log(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
