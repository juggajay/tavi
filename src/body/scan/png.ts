// A minimal PNG writer for grey pictures (8 bits a pixel): the inspect script saves a few depth frames this way so the
// reviewer can see a real recording at a glance. Near is light, far is dark, no reading is black.
import { crc32, deflateSync } from "node:zlib";

export function greyPng(w: number, h: number, grey: Uint8Array): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const rows = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) { rows[y * (w + 1)] = 0; grey.subarray(y * w, (y + 1) * w).forEach((v, x) => { rows[y * (w + 1) + 1 + x] = v; }); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
/** Depth (metres) as grey: near (lo) light, far (hi) dark, no reading black. */
export function depthPng(depth: Float32Array, w: number, h: number, lo = 0.5, hi = 5): Buffer {
  const g = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) { const d = depth[i]; g[i] = d > 0 ? Math.max(16, Math.min(255, Math.round(255 - 239 * (d - lo) / (hi - lo)))) : 0; }
  return greyPng(w, h, g);
}
