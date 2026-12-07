// Reading a Record3D recording (.r3d): one built here from a made-up scan the way the format is described (a zip of
// metadata and rgbd/<n>.depth as LZFSE-compressed 32-bit floats, <n>.conf and <n>.jpg), its depth stored on its side as
// a phone's sensor gives it, some frames in stored LZFSE blocks and some in compressed (bvx2) ones, some entries deflated.
// The reader turns it upright from the floor, takes gravity from the tracking pose where it agrees, and the engine
// measures it; the other layouts it must tolerate; and the plain reasons when it can't. Made-up data only.
import { TEST_DIR } from "../isolate.js"; // first
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { openR3d, gravityFromPose } from "../../src/body/scan/read-r3d.js";
import { measure, type Measured } from "../../src/body/scan/engine.js";
import { girthStage } from "../../src/body/scan/girth.js";
import { MAGIC } from "../../src/body/scan/lzfse.js";
import { rotateImage, rotateIntrinsics } from "../../src/body/scan/shape.js";
import { getScan, measuring, takeIn } from "../../src/body/scan/service.js";
import { lzfseEncode } from "./lzfse-encode.js";
import { synthScan } from "./scan-synth.js";

/** A zip with each entry stored or deflated, as a phone's app might write it. */
function zipOf(entries: { name: string; data: Buffer; deflate?: boolean }[]) {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const body = e.deflate ? deflateRawSync(e.data) : e.data, name = Buffer.from(e.name), crc = crc32(e.data) >>> 0;
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(e.deflate ? 8 : 0, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(e.data.length, 22); local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(e.deflate ? 8 : 0, 10);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(e.data.length, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, name, body); centrals.push(central, name); offset += 30 + name.length + body.length;
  }
  const dir = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}
const storedLzfse = (b: Uint8Array) => { const h = Buffer.alloc(8); h.writeUInt32LE(MAGIC.uncompressed, 0); h.writeUInt32LE(b.length, 4); const e = Buffer.alloc(4); e.writeUInt32LE(MAGIC.endOfStream); return Buffer.concat([h, Buffer.from(b), e]); };
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);

/* ---------- a made-up recording, built as Record3D's are described ---------- */
const s = synthScan({ res: "256x192", fps: 2.5 }); // portrait 192 x 256, upright
const k = rotateIntrinsics(s.intrinsics, s.width, s.height, 3); // the sensor's own landscape image: turned anticlockwise
const DW = s.height, DH = s.width; // 256 x 192
const colourScale = 1920 / DW;
function recording(o: { rowMajor?: boolean; noSizes?: boolean; noConf?: boolean; front?: boolean; badPose?: boolean; spoil?: "garbage" | "far" } = {}) {
  const entries: { name: string; data: Buffer; deflate?: boolean }[] = [];
  const K = { fx: k.fx * colourScale, fy: k.fy * colourScale, cx: (k.cx + 0.5) * colourScale - 0.5, cy: (k.cy + 0.5) * colourScale - 0.5 };
  const meta: Record<string, unknown> = {
    w: 1920, h: 1440, ...(o.noSizes ? {} : { dw: DW, dh: DH }), fps: 2.5, cameraType: o.front ? 1 : 0,
    K: o.rowMajor ? [K.fx, 0, K.cx, 0, K.fy, K.cy, 0, 0, 1] : [K.fx, 0, 0, 0, K.fy, 0, K.cx, K.cy, 1],
    // the phone's tracking: turned a quarter turn about its own z (held upright, the sensor on its side); x y z w
    poses: s.frames.map(() => o.badPose ? [0.3, 0.5, 0.1, 0.8, 0, 0, 0] : [0, 0, -Math.SQRT1_2, Math.SQRT1_2, 0, 0, 0]),
    initPose: [0, 0, 0, 1, 0, 0, 0], frameTimestamps: s.frames.map(f => 1000 + f.t),
  };
  entries.push({ name: "metadata", data: Buffer.from(JSON.stringify(meta)), deflate: true });
  s.frames.forEach((f, n) => {
    let d = rotateImage(f.depth(), s.width, s.height, 3).data;
    if (o.spoil === "far" && n === 0) d = new Float32Array(d.length).fill(40);
    const raw = new Uint8Array(d.buffer.slice(0));
    entries.push({ name: `rgbd/${n}.depth`, data: o.spoil === "garbage" && n === 0 ? Buffer.from("not lzfse at all") : n % 2 ? storedLzfse(raw) : Buffer.from(lzfseEncode(raw)) });
    if (!o.noConf) entries.push({ name: `rgbd/${n}.conf`, data: storedLzfse(new Uint8Array(DW * DH).fill(2)), deflate: true });
    entries.push({ name: `rgbd/${n}.jpg`, data: jpeg });
  });
  return zipOf(entries);
}
const file = (name: string, data: Buffer) => { const p = path.join(TEST_DIR, name); writeFileSync(p, data); return p; };

/* ---------- read and measured ---------- */
assert.deepEqual(gravityFromPose([0, 0, 0, 1], "xyzw")!.map(x => x + 0), [0, 1, 0], "a level phone, as its tracking gives it: gravity straight down the picture");
const main = file("turn.r3d", recording());
const opened = openR3d(main);
assert.equal(opened.report.turn, 1, "turned a quarter clockwise to stand upright"); assert.deepEqual(opened.report.depth, { w: 256, h: 192 });
assert.equal(opened.scan.width, s.width); assert.equal(opened.scan.height, s.height); assert.equal(opened.scan.frames.length, s.frames.length);
for (const key of ["fx", "fy", "cx", "cy"] as const) assert.ok(Math.abs(opened.scan.intrinsics[key] - s.intrinsics[key]) < 1e-6, `intrinsics ${key}`);
assert.match(opened.report.gravity, /from the pose \(xyzw, turned 90 degrees\)/);
assert.ok(opened.scan.gravity && Math.abs(opened.scan.gravity[1] - 1) < 0.01, "gravity down the picture once turned");
assert.deepEqual(opened.scan.frames[2].depth(), s.frames[2].depth(), "frames read back exactly (stored and compressed blocks)");
assert.deepEqual(opened.scan.frames[3].depth(), s.frames[3].depth());
assert.equal(opened.scan.frames[0].conf!()!.length, s.width * s.height);
assert.ok(Math.abs(opened.scan.frames[5].t - s.frames[5].t) < 1e-9, "times from the recording's own timestamps");
assert.ok(opened.report.notes.some(n => /turned 90 degrees clockwise/.test(n)));
const r = measure(opened.scan, undefined, girthStage().run) as Measured;
opened.scan.dispose?.();
assert.ok(r.ok, (r as unknown as { why: string }).why);
assert.ok(Math.abs(r.height.cm - s.truth.height) <= 1, `height ${r.height.cm}`);
for (const key of ["chest", "waist", "hips"] as const) assert.ok(Math.abs(r.widths[key].cm - s.truth.torso(r.landmarks[key] / 100).width) <= 1 && Math.abs(r.depths[key].cm - s.truth.torso(r.landmarks[key] / 100).depth) <= 1, `${key} from the recording`);

/* ---------- tolerated layouts ---------- */
const rows = openR3d(file("rows.r3d", recording({ rowMajor: true, noSizes: true, noConf: true, badPose: true })));
assert.equal(rows.scan.width, s.width); assert.ok(Math.abs(rows.scan.intrinsics.fx - s.intrinsics.fx) < 1e-6, "K by rows");
assert.ok(rows.report.notes.some(n => /row by row/.test(n)) && rows.report.notes.some(n => /depth size was not in the metadata; 256 x 192/.test(n)) && rows.report.notes.some(n => /No confidence frames/.test(n)));
assert.equal(rows.scan.gravity, null, "a pose that disagrees with the floor is not used"); assert.ok(rows.report.notes.some(n => /didn't agree with the floor/.test(n)));
assert.equal(rows.scan.frames[0].conf, null);
rows.scan.dispose?.();
const forced = openR3d(main, { rotate: 0 });
assert.equal(forced.scan.width, 256, "the reading options' turn replaces the automatic one"); forced.scan.dispose?.();

/* ---------- plain reasons ---------- */
const refuses = (data: Buffer, why: RegExp) => assert.throws(() => { const o = openR3d(file("x.r3d", data)); o.scan.frames[0].depth(); o.scan.dispose?.(); }, why);
refuses(recording({ front: true }), /front \(selfie\) camera/);
refuses(recording({ spoil: "garbage" }), /The depth frames in this recording could not be read: rgbd\/0\.depth at byte 0: not an LZFSE block/);
refuses(recording({ spoil: "far" }), /The depth frames in this recording could not be read: .* doesn't look like distances in metres/);
refuses(zipOf([{ name: "notes.txt", data: Buffer.from("hello") }]), /no metadata/);
refuses(Buffer.from("plain words"), /not a zip file/);
refuses(zipOf([{ name: "metadata", data: Buffer.from("{}") }]), /no depth frames/);

/* ---------- through the PC's service: taken in, measured in a worker ---------- */
const copy = file("in.r3d", recording());
const scan = takeIn({ kind: "r3d", from: copy });
await measuring();
const done = getScan(scan.id)!;
assert.equal(done.state, "measured", done.why); assert.equal(done.source, "record3d"); assert.equal(done.frames, s.frames.length);
assert.ok(done.files.capture?.some(n => /turned 90 degrees clockwise/.test(n)), "the reader's notes kept for the capture details");
console.log(`scan-r3d: a made-up Record3D recording read upright, measured (height ${(r.height.cm - s.truth.height).toFixed(2)} cm off), its other layouts and its refusals`);
