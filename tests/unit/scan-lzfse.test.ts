// The LZFSE decoder (src/body/scan/lzfse.ts, a port of Apple's reference decoder) on what can be proven here: stored
// blocks and the end mark built by hand; LZVN blocks built by hand from the format, every opcode kind; the FSE tables
// worked by hand from the reference source; the frequency code against the reference encoder's table; and the main
// path (bvx2, FSE-coded) round-tripped through a port of the reference encoder's block writer (lzfse-encode.ts), on a
// made-up depth frame, random bytes, long repeats and many small blocks. No real Apple-made stream is on this PC, so the
// bvx2 path is not yet proven on real data. Errors, never crashes. Made-up data only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { decodeFreqValue, initDecoderTable, initValueDecoderTable, lzfseDecode, LzfseError, MAGIC, valueDecoder, L_BASE_VALUE, L_EXTRA_BITS } from "../../src/body/scan/lzfse.js";
import { encodeBlock, lzfseEncode } from "./lzfse-encode.js";
import { synthScan, rng } from "./scan-synth.js";

const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return [...b]; };
const END = u32(MAGIC.endOfStream);
const bytes = (s: string) => [...Buffer.from(s, "latin1")];

/* ---------- stored blocks and the end mark ---------- */
assert.deepEqual([...lzfseDecode(Uint8Array.from(END), 0)], [], "an empty stream");
const stored = (data: number[]) => [...u32(MAGIC.uncompressed), ...u32(data.length), ...data];
assert.equal(Buffer.from(lzfseDecode(Uint8Array.from([...stored(bytes("depth ")), ...stored(bytes("frames")), ...END]), 12)).toString("latin1"), "depth frames", "two stored blocks");
const fails = (src: number[], size: number, why: RegExp) => assert.throws(() => lzfseDecode(Uint8Array.from(src), size), (e: unknown) => e instanceof LzfseError && why.test((e as Error).message), why.source);
fails(stored(bytes("abc")), 3, /without its end mark/);
fails([...u32(MAGIC.uncompressed), ...u32(10), ...bytes("abc"), ...END], 10, /cut short/);
fails([...stored(bytes("abc")), ...END], 4, /3 bytes decoded, 4 expected/);
fails([...stored(bytes("abcde")), ...END], 4, /more output than expected/);
fails([...bytes("PK\u0003\u0004"), ...END], 0, /not an LZFSE block/);
fails([1, 2], 0, /without its end mark/);

/* ---------- LZVN, every opcode, built by hand from the format ---------- */
const lzvnBlock = (ops: number[], raw: number) => [...u32(MAGIC.lzvn), ...u32(raw), ...u32(ops.length), ...ops];
const EOS = [6, 0, 0, 0, 0, 0, 0, 0];
// The expected output, worked out by the format's own rules: a literal is copied, a match copies byte by byte from D back.
const expect: number[] = [];
const lit = (s: number[]) => expect.push(...s);
const match = (d: number, m: number) => { for (let i = 0; i < m; i++) expect.push(expect[expect.length - d]); };
const ops: number[] = [];
ops.push(0xe5, ...bytes("hello")); lit(bytes("hello"));                                   // sml_l: 1110LLLL, L = 5
ops.push(0x0e);                                                                            // nop
ops.push((2 << 6) | (3 << 3) | 0, 2, ...bytes("ab")); lit(bytes("ab")); match(2, 6);       // sml_d: LLMMMDDD DDDDDDDD, L 2, M 6, D 2
ops.push((1 << 6) | (0 << 3) | 6, ...bytes("c")); lit(bytes("c")); match(2, 3);            // pre_d: LLMMM110, L 1, M 3, the previous D (2)
ops.push((0 << 6) | (1 << 3) | 7, 10, 0); match(10, 4);                                    // lrg_d: LLMMM111 + D 16 bits, L 0, M 4, D 10
ops.push(0b10100000 | (1 << 3) | 0, (3 << 2) | 2, 0, ...bytes("x")); lit(bytes("x")); match(3, 5); // med_d: 101LLMMM DDDDDDMM DDDDDDDD, L 1, M 5, D 3
ops.push(0xf4); match(3, 4);                                                               // sml_m: 1111MMMM, M 4, the previous D
ops.push(0xf0, 4); match(3, 20);                                                           // lrg_m: 11110000 MMMMMMMM, M 16 + 4
ops.push(0xe0, 2, ...bytes("eighteen letters..")); lit(bytes("eighteen letters.."));      // lrg_l: 11100000 LLLLLLLL, L 16 + 2
ops.push(0x16);                                                                            // nop
ops.push(...EOS);
const lzvnOut = lzfseDecode(Uint8Array.from([...lzvnBlock(ops, expect.length), ...END]), expect.length);
assert.deepEqual([...lzvnOut], expect, "every LZVN opcode kind");
assert.equal(Buffer.from(lzvnOut.subarray(0, 13)).toString("latin1"), "helloabababab");
// LZVN blocks beside a stored one, the distance reaching back into the stored block's output
assert.deepEqual([...lzfseDecode(Uint8Array.from([...stored(bytes("xyz")), ...lzvnBlock([(0 << 6) | (0 << 3) | 0, 3, ...EOS], 3), ...END]), 6)], bytes("xyzxyz"));
fails([...lzvnBlock([0x70, ...EOS], 1), ...END], 1, /undefined LZVN opcode 112/);
fails([...lzvnBlock([(0 << 6) | (1 << 3) | 7, 9, 0, ...EOS], 4), ...END], 4, /distance out of range/);
fails([...lzvnBlock([0xe3, ...bytes("abc"), 0x0e, 0x0e], 3), ...END], 3, /without its end mark|cut short/);
fails([...lzvnBlock([0xe3, ...bytes("abc"), ...EOS], 5), ...END], 5, /sizes don't match/);

/* ---------- the FSE tables, worked by hand from fse_init_decoder_table ---------- */
// 16 states; frequencies 8, 4, 3, 1. clz(16) = 27.
// symbol 0, f 8: k = clz(8) - 27 = 1, j0 = (32 >> 1) - 8 = 8: every state k 1, delta ((8 + j) << 1) - 16 = 2j
// symbol 1, f 4: k = 2, j0 = 8 - 4 = 4: k 2, delta ((4 + j) << 2) - 16 = 4j
// symbol 2, f 3: k = 3, j0 = 4 - 3 = 1: j 0: k 3, delta (3 << 3) - 16 = 8; j 1, 2: k 2, delta (j - 1) << 2 = 0, 4
// symbol 3, f 1: k = 4, j0 = 2 - 1 = 1: j 0: k 4, delta (1 << 4) - 16 = 0
const t = new Int32Array(16);
assert.equal(initDecoderTable(16, 4, [8, 4, 3, 1], t), 0);
const want = [[1, 0, 0], [1, 0, 2], [1, 0, 4], [1, 0, 6], [1, 0, 8], [1, 0, 10], [1, 0, 12], [1, 0, 14], [2, 1, 0], [2, 1, 4], [2, 1, 8], [2, 1, 12], [3, 2, 8], [2, 2, 0], [2, 2, 4], [4, 3, 0]];
assert.deepEqual([...t].map(e => [e & 0xff, (e >> 8) & 0xff, e >> 16]), want, "k, symbol and delta per state");
// each symbol's states, read with their k bits, reach every state exactly once (the property FSE needs)
for (const sym of [0, 1, 2, 3]) {
  const reach = new Set<number>(); [...t].forEach(e => { if (((e >> 8) & 0xff) === sym) for (let b = 0; b < 1 << (e & 0xff); b++) reach.add((e >> 16) + b); });
  assert.equal(reach.size, 16, `symbol ${sym} reaches every state`);
}
assert.equal(initDecoderTable(16, 4, [8, 4, 3, 2], new Int32Array(16)), -1, "frequencies over the states refused");
// value tables: L's first symbols carry no extra bits; symbol 16 carries 2 on top of its state bits
const v = valueDecoder(64);
initValueDecoderTable(64, 20, [...Array(16).fill(2), 16, 8, 4, 4], L_EXTRA_BITS, L_BASE_VALUE, v);
assert.deepEqual([v.totalBits[0], v.valueBits[0], v.vbase[0], v.delta[0]], [5, 0, 0, 0], "f 2 of 64: k = clz(2) - clz(64) = 30 - 25 = 5, j0 = (128 >> 5) - 2 = 2, delta ((2 + 0) << 5) - 64 = 0");
assert.deepEqual([v.totalBits[1], v.delta[1]], [5, 32]);
assert.deepEqual([v.totalBits[32], v.valueBits[32], v.vbase[32], v.delta[32]], [2 + 2, 2, 16, 0], "symbol 16, f 16: k 2, j0 (128 >> 2) - 16 = 16, its 2 extra bits");
// the frequency code against the reference encoder's own table (lzfse_encode_v1_freq_value)
const enc = (value: number): [number, number] => value < 8 ? ([[0, 2], [2, 2], [1, 3], [5, 3], [3, 5], [11, 5], [19, 5], [27, 5]] as [number, number][])[value] : value < 24 ? [7 + ((value - 8) << 4), 8] : [((value - 24) << 4) + 15, 14];
for (let value = 0; value < 1048; value++) { const [bits, n] = enc(value); assert.deepEqual(decodeFreqValue(bits | (0x5a5a << n)), [value, n], `frequency ${value}`); }

/* ---------- bvx2: round trips through the reference encoder's block writer ---------- */
const round = (data: Uint8Array, label: string, o?: { maxMatches?: number }) => {
  const packed = lzfseEncode(data, o);
  const back = lzfseDecode(packed, data.length);
  assert.ok(Buffer.from(back).equals(Buffer.from(data)), `${label}: decoded exactly`);
  return packed;
};
const s = synthScan({ res: "256x192", fps: 1 });
const frame = s.frames[3].depth(), frameBytes = new Uint8Array(frame.buffer.slice(0));
const packed = round(frameBytes, "a made-up depth frame");
assert.equal(new TextDecoder().decode(packed.subarray(0, 4)), "bvx2"); assert.ok(packed.length < frameBytes.length, "it really was compressed");
round(Uint8Array.from({ length: 50_000 }, (_, i) => Math.floor(rng(i + 1)() * 256)), "random bytes (few matches, literal blocks split)");
round(Uint8Array.from({ length: 120_000 }, (_, i) => "ABCD-efgh "[i % 10].charCodeAt(0) + (i % 4096 === 0 ? 1 : 0)), "long repeats at one distance (D coded as the same again)");
round(frameBytes.subarray(0, 60_000), "many small blocks", { maxMatches: 37 });
round(Uint8Array.from([1, 2, 3]), "three bytes");
// one block written by hand: literals "abcd" and a match back 4 for 8, then the rest
const block = encodeBlock(bytes("abcdxyz"), [4, 3], [8, 0], [4, 1]);
assert.equal(Buffer.from(lzfseDecode(Uint8Array.from([...block, ...END]), 15)).toString("latin1"), "abcdabcdabcdxyz");
// broken streams: an error, never a crash
const cut = packed.subarray(0, packed.length - 40);
assert.throws(() => lzfseDecode(cut, frameBytes.length), LzfseError, "a stream cut short");
const lying = Uint8Array.from(packed); lying[4] ^= 0xff;
assert.doesNotThrow(() => { try { lzfseDecode(lying, frameBytes.length); } catch (e) { if (!(e instanceof LzfseError)) throw e; } }, "a wrong size in a header is an LzfseError or ignored, never another kind of failure");
const scrambled = Uint8Array.from(packed); for (let i = 40; i < 400; i += 7) scrambled[i] ^= 0x55;
assert.doesNotThrow(() => { try { lzfseDecode(scrambled, frameBytes.length); } catch (e) { if (!(e instanceof LzfseError)) throw e; } }, "scrambled bytes are an LzfseError or wrong bytes (the depth check catches those), never a crash");
// speed: a 256 x 192 frame
const t0 = performance.now(); for (let k = 0; k < 20; k++) lzfseDecode(packed, frameBytes.length);
console.log(`scan-lzfse: stored, end mark, every LZVN opcode, FSE tables by hand, bvx2 round trips; a 256 x 192 depth frame decodes in ${((performance.now() - t0) / 20).toFixed(1)} ms`);
