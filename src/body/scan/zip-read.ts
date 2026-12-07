// Reading a zip from disk a piece at a time (a Record3D recording can be 300 MB): the central directory (zip64 too),
// then each entry when asked, stored or deflated, its CRC checked. The project's own zip.ts reads only the stored
// archives it writes. Names are only looked up, never used as paths.
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { crc32, inflateRawSync } from "node:zlib";

export type ZipEntry = { name: string; method: number; crc: number; compressed: number; size: number; headerAt: number };
export type ZipFile = { entries: Map<string, ZipEntry>; read: (name: string, max?: number) => Buffer; close: () => void; bytes: number };

export function openZip(file: string): ZipFile {
  const fd = openSync(file, "r");
  try {
    const total = fstatSync(fd).size;
    const at = (pos: number, n: number) => { const b = Buffer.alloc(n); const got = readSync(fd, b, 0, n, pos); return got === n ? b : b.subarray(0, got); };
    // the end of central directory record: within the last 64 kB + 22 bytes
    const tailLen = Math.min(total, 65557), tail = at(total - tailLen, tailLen);
    const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (eocd < 0) throw new Error("This is not a zip file (no central directory).");
    let count = tail.readUInt16LE(eocd + 10), dirSize = tail.readUInt32LE(eocd + 12), dirAt = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || dirSize === 0xffffffff || dirAt === 0xffffffff) {
      // zip64: the locator just before, pointing at the zip64 end record
      const loc = eocd - 20;
      if (loc < 0 || tail.readUInt32LE(loc) !== 0x07064b50) throw new Error("A large zip without its zip64 record.");
      const end64 = Number(tail.readBigUInt64LE(loc + 8)), rec = at(end64, 56);
      if (rec.readUInt32LE(0) !== 0x06064b50) throw new Error("A broken zip64 record.");
      count = Number(rec.readBigUInt64LE(32)); dirSize = Number(rec.readBigUInt64LE(40)); dirAt = Number(rec.readBigUInt64LE(48));
    }
    if (dirAt + dirSize > total || count > 200_000) throw new Error("A broken zip directory.");
    const dir = at(dirAt, dirSize), entries = new Map<string, ZipEntry>();
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (p + 46 > dir.length || dir.readUInt32LE(p) !== 0x02014b50) throw new Error("A broken zip directory.");
      const method = dir.readUInt16LE(p + 10), crc = dir.readUInt32LE(p + 16);
      let compressed = dir.readUInt32LE(p + 20), size = dir.readUInt32LE(p + 24), local = dir.readUInt32LE(p + 42);
      const n = dir.readUInt16LE(p + 28), extra = dir.readUInt16LE(p + 30), comment = dir.readUInt16LE(p + 32);
      const name = dir.subarray(p + 46, p + 46 + n).toString("utf8");
      // zip64 sizes and offset in the extra field (id 0x0001), in this order, only those that are 0xffffffff
      let e = p + 46 + n;
      const eEnd = e + extra;
      while (e + 4 <= eEnd) {
        const id = dir.readUInt16LE(e), len = dir.readUInt16LE(e + 2);
        if (id === 1) {
          let q = e + 4;
          if (size === 0xffffffff) { size = Number(dir.readBigUInt64LE(q)); q += 8; }
          if (compressed === 0xffffffff) { compressed = Number(dir.readBigUInt64LE(q)); q += 8; }
          if (local === 0xffffffff) { local = Number(dir.readBigUInt64LE(q)); q += 8; }
        }
        e += 4 + len;
      }
      entries.set(name, { name, method, crc, compressed, size, headerAt: local });
      p = eEnd + comment;
    }
    const read = (name: string, max = 64 * 1024 * 1024) => {
      const en = entries.get(name);
      if (!en) throw new Error(`${name} is not in the recording.`);
      if (en.size > max || en.compressed > max * 2) throw new Error(`${name} is larger than expected.`);
      const head = at(en.headerAt, 30);
      if (head.length < 30 || head.readUInt32LE(0) !== 0x04034b50) throw new Error(`${name}: a broken zip entry.`);
      const start = en.headerAt + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
      const raw = at(start, en.compressed);
      if (raw.length !== en.compressed) throw new Error(`${name} is cut short.`);
      let data: Buffer;
      if (en.method === 0) data = raw;
      else if (en.method === 8) { try { data = inflateRawSync(raw, { maxOutputLength: Math.max(1, en.size) }); } catch { throw new Error(`${name} could not be unpacked.`); } }
      else throw new Error(`${name} is packed in a way this reader doesn't know (method ${en.method}).`);
      if (data.length !== en.size) throw new Error(`${name} unpacked to the wrong size.`);
      if ((crc32(data) >>> 0) !== en.crc) throw new Error(`${name} is damaged (its check sum differs).`);
      return data;
    };
    return { entries, read, close: () => closeSync(fd), bytes: total };
  } catch (error) { closeSync(fd); throw error; }
}
