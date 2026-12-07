// A made-up Record3D recording for the tests: a made-up scan's depth frames stored on their side as a sensor gives
// them, LZFSE stored blocks, a column-major K for a 1920 x 1440 colour image and a tracking pose a quarter turn round.
import { crc32 } from "node:zlib";
import { MAGIC } from "../../src/body/scan/lzfse.js";
import { rotateImage, rotateIntrinsics } from "../../src/body/scan/shape.js";
import type { synthScan } from "./scan-synth.js";

export function r3dOf(s: ReturnType<typeof synthScan>): Buffer {
  const stored = (b: Uint8Array) => { const h = Buffer.alloc(8); h.writeUInt32LE(MAGIC.uncompressed, 0); h.writeUInt32LE(b.length, 4); const e = Buffer.alloc(4); e.writeUInt32LE(MAGIC.endOfStream); return Buffer.concat([h, Buffer.from(b), e]); };
  const k = rotateIntrinsics(s.intrinsics, s.width, s.height, 3), sc = 1920 / s.height;
  const meta = { w: 1920, h: 1440, dw: s.height, dh: s.width, fps: 2.5, cameraType: 0, K: [k.fx * sc, 0, 0, 0, k.fy * sc, 0, (k.cx + 0.5) * sc - 0.5, (k.cy + 0.5) * sc - 0.5, 1], poses: s.frames.map(() => [0, 0, -Math.SQRT1_2, Math.SQRT1_2, 0, 0, 0]) };
  const entries = [{ name: "metadata", data: Buffer.from(JSON.stringify(meta)) }];
  s.frames.forEach((f, n) => { const d = rotateImage(f.depth(), s.width, s.height, 3).data; entries.push({ name: `rgbd/${n}.depth`, data: stored(new Uint8Array(d.buffer.slice(0))) }); });
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name), crc = crc32(e.data) >>> 0;
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14); local.writeUInt32LE(e.data.length, 18); local.writeUInt32LE(e.data.length, 22); local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc, 16); central.writeUInt32LE(e.data.length, 20); central.writeUInt32LE(e.data.length, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, name, e.data); centrals.push(central, name); offset += 30 + name.length + e.data.length;
  }
  const dir = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}
