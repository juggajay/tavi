// A minimal zip writer: files stored as they are (no compression), names in UTF-8, one archive in memory. Enough for an
// export of his own data that any computer opens (Windows' Explorer, macOS, phones); no package needed. Stored, not
// deflated, keeps it plain and checkable; CSV, JSON and JPEG are what goes in, and the JPEGs would not shrink anyway.
// Limits of the plain format: under 65,535 files and 4 GB in all, which an export never comes near.
import { crc32 } from "node:zlib";

export type ZipFile = { name: string; data: Buffer | string; at?: Date };

/** DOS date and time, as zip keeps them (local wall-clock, to two seconds). */
function dosTime(at: Date) {
  const y = Math.max(1980, at.getFullYear());
  return { time: (at.getHours() << 11) | (at.getMinutes() << 5) | Math.floor(at.getSeconds() / 2), date: ((y - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate() };
}

/** The archive's bytes. Names use forward slashes for folders; each must be relative and unique. */
export function zip(files: readonly ZipFile[], now = new Date()): Buffer {
  if (files.length >= 0xffff) throw new Error("Too many files for one zip.");
  const seen = new Set<string>(), locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = f.name.replace(/\\/g, "/");
    if (!name || name.startsWith("/") || name.split("/").some(p => p === ".." || p === "") || seen.has(name)) throw new Error(`A zip needs plain, unique file names: ${name}`);
    seen.add(name);
    const data = typeof f.data === "string" ? Buffer.from(f.data, "utf8") : f.data, nameBytes = Buffer.from(name, "utf8");
    const crc = crc32(data) >>> 0, { time, date } = dosTime(f.at ?? now);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(0, 8);
    local.writeUInt16LE(time, 10); local.writeUInt16LE(date, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBytes.length, 26); local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(0, 10);
    central.writeUInt16LE(time, 12); central.writeUInt16LE(date, 14); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data); centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
    if (offset > 0xfffffff0) throw new Error("Too large for one zip.");
  }
  const dir = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

/** The files in a zip this writer made (stored only), read back: for the tests and a check before handing it over. */
export function unzip(archive: Buffer): { name: string; data: Buffer }[] {
  const end = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error("Not a zip.");
  const count = archive.readUInt16LE(end + 10), out: { name: string; data: Buffer }[] = [];
  let at = archive.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    if (archive.readUInt32LE(at) !== 0x02014b50) throw new Error("A broken zip directory.");
    const method = archive.readUInt16LE(at + 10), crc = archive.readUInt32LE(at + 16), size = archive.readUInt32LE(at + 24), n = archive.readUInt16LE(at + 28);
    const extra = archive.readUInt16LE(at + 30), comment = archive.readUInt16LE(at + 32), local = archive.readUInt32LE(at + 42);
    const name = archive.subarray(at + 46, at + 46 + n).toString("utf8");
    if (method !== 0) throw new Error("Only stored files are read here.");
    const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28), data = archive.subarray(start, start + size);
    if ((crc32(data) >>> 0) !== crc) throw new Error(`A damaged file in the zip: ${name}`);
    out.push({ name, data });
    at += 46 + n + extra + comment;
  }
  return out;
}
