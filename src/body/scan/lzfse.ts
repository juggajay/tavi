// LZFSE decoder: a TypeScript port of Apple's reference decoder (lzfse_decode_base.c, lzfse_fse.c/.h,
// lzvn_decode_base.c, lzfse_internal.h of https://github.com/lzfse/lzfse), decoder only, for the depth frames of a
// Record3D recording (.r3d). Ported line by line; the 32-bit input stream variant of the reference (FSE_IOSTREAM_64 = 0)
// is used, which reads the same bit stream as the 64-bit one. A whole stream is decoded into an output of known size;
// anything the reference would stop on (a bad magic number, a header out of range, a truncated block, a distance
// before the start of the output) is an error here, never a crash or a silently wrong frame.
//
// Copyright (c) 2015-2016, Apple Inc. All rights reserved.
//
// Redistribution and use in source and binary forms, with or without modification, are permitted provided that the
// following conditions are met:
//
// 1.  Redistributions of source code must retain the above copyright notice, this list of conditions and the following
//     disclaimer.
//
// 2.  Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the
//     following disclaimer in the documentation and/or other materials provided with the distribution.
//
// 3.  Neither the name of the copyright holder(s) nor the names of any contributors may be used to endorse or promote
//     products derived from this software without specific prior written permission.
//
// THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES,
// INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
// DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
// SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
// SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
// WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
// OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

export const MAGIC = { endOfStream: 0x24787662, uncompressed: 0x2d787662, v1: 0x31787662, v2: 0x32787662, lzvn: 0x6e787662 } as const;
export const L_SYMBOLS = 20, M_SYMBOLS = 20, D_SYMBOLS = 64, LITERAL_SYMBOLS = 256;
export const L_STATES = 64, M_STATES = 64, D_STATES = 256, LITERAL_STATES = 1024;
export const MATCHES_PER_BLOCK = 10000, LITERALS_PER_BLOCK = 4 * MATCHES_PER_BLOCK;
export const L_EXTRA_BITS = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 3, 5, 8];
export const L_BASE_VALUE = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 20, 28, 60];
export const M_EXTRA_BITS = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 5, 8, 11];
export const M_BASE_VALUE = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 24, 56, 312];
export const D_EXTRA_BITS = [
  0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 6, 6, 6, 6, 7, 7, 7, 7,
  8, 8, 8, 8, 9, 9, 9, 9, 10, 10, 10, 10, 11, 11, 11, 11, 12, 12, 12, 12, 13, 13, 13, 13, 14, 14, 14, 14, 15, 15, 15, 15];
export const D_BASE_VALUE = [
  0, 1, 2, 3, 4, 6, 8, 10, 12, 16, 20, 24, 28, 36, 44, 52, 60, 76, 92, 108, 124, 156, 188, 220, 252, 316, 380, 444, 508, 636,
  764, 892, 1020, 1276, 1532, 1788, 2044, 2556, 3068, 3580, 4092, 5116, 6140, 7164, 8188, 10236, 12284, 14332, 16380, 20476,
  24572, 28668, 32764, 40956, 49148, 57340, 65532, 81916, 98300, 114684, 131068, 163836, 196604, 229372];

/** Every failure says where: "the block at byte 8: ...". */
export class LzfseError extends Error {}
const fail = (where: number, what: string): never => { throw new LzfseError(`at byte ${where}: ${what}`); };
const MASK = Array.from({ length: 33 }, (_, k) => 2 ** k - 1);
const u32 = (b: Uint8Array, at: number) => (b[at] | b[at + 1] << 8 | b[at + 2] << 16 | b[at + 3] << 24) >>> 0;

/* ---------- FSE tables (lzfse_fse.c) ---------- */

/** fse_check_freq: the frequencies may not add up to more than the states. */
export function checkFreq(freq: ArrayLike<number>, n: number, nstates: number) {
  let sum = 0; for (let i = 0; i < n; i++) sum += freq[i];
  return sum > nstates ? -1 : 0;
}
/** fse_init_decoder_table: one packed entry per state, k (bits to read) in the low byte, the symbol in the next, and
 * delta (the next state's base) in the high 16 bits. -1 when the frequencies add up to more than the states. */
export function initDecoderTable(nstates: number, nsymbols: number, freq: ArrayLike<number>, t: Int32Array): number {
  const nClz = Math.clz32(nstates);
  let sumOfFreq = 0, at = 0;
  for (let i = 0; i < nsymbols; i++) {
    const f = freq[i];
    if (f === 0) continue; // skip this symbol, no occurrences
    sumOfFreq += f;
    if (sumOfFreq > nstates) return -1;
    const k = Math.clz32(f) - nClz; // shift needed to ensure N <= (F<<K) < 2*N
    const j0 = ((2 * nstates) >> k) - f;
    // initialize all states S reached by this symbol: OFFSET <= S < OFFSET + F
    for (let j = 0; j < f; j++) {
      let ek: number, delta: number;
      if (j < j0) { ek = k; delta = ((f + j) << k) - nstates; }
      else { ek = k - 1; delta = (j - j0) << (k - 1); }
      t[at++] = (delta << 16) | (i << 8) | (ek & 0xff);
    }
  }
  return 0;
}
export type ValueDecoder = { totalBits: Uint8Array; valueBits: Uint8Array; delta: Int32Array; vbase: Int32Array };
export const valueDecoder = (nstates: number): ValueDecoder => ({ totalBits: new Uint8Array(nstates), valueBits: new Uint8Array(nstates), delta: new Int32Array(nstates), vbase: new Int32Array(nstates) });
/** fse_init_value_decoder_table: per state, the bits to read (state bits plus the value's extra bits), the extra bits,
 * the next state's base and the symbol's base value. */
export function initValueDecoderTable(nstates: number, nsymbols: number, freq: ArrayLike<number>, vbits: readonly number[], vbase: readonly number[], t: ValueDecoder) {
  const nClz = Math.clz32(nstates);
  let at = 0;
  for (let i = 0; i < nsymbols; i++) {
    const f = freq[i];
    if (f === 0) continue; // skip this symbol, no occurrences
    const k = Math.clz32(f) - nClz;
    const j0 = ((2 * nstates) >> k) - f;
    for (let j = 0; j < f; j++) {
      if (at >= nstates) return; // more states than the table holds: checkFreq refuses such a header first
      t.valueBits[at] = vbits[i]; t.vbase[at] = vbase[i];
      if (j < j0) { t.totalBits[at] = k + vbits[i]; t.delta[at] = ((f + j) << k) - nstates; }
      else { t.totalBits[at] = (k - 1) + vbits[i]; t.delta[at] = (j - j0) << (k - 1); }
      at++;
    }
  }
}

/* ---------- the backwards input stream (fse_in_stream32) ---------- */
/** accum holds between 24 and 31 bits after a flush; bits are pulled from the top. pos is the next byte below. */
class InStream {
  accum = 0; nbits = 0; pos = 0;
  constructor(private src: Uint8Array) {}
  /** fse_in_checked_init32: n (-7..0) is how many bits short of a whole byte the stream's last byte is. */
  init(n: number, pos: number, start: number) {
    if (n) {
      if (pos < start + 4) fail(pos, "the bit stream is shorter than its start");
      pos -= 4;
      this.accum = u32(this.src, pos); this.nbits = n + 32;
    } else {
      if (pos < start + 3) fail(pos, "the bit stream is shorter than its start");
      pos -= 3;
      this.accum = this.src[pos] | this.src[pos + 1] << 8 | this.src[pos + 2] << 16; this.nbits = n + 24;
    }
    this.pos = pos;
    if (this.nbits < 24 || this.nbits >= 32 || Math.floor(this.accum / 2 ** this.nbits) !== 0) fail(pos, "the bit stream's last bits are not as its header says");
    this.accum = this.accum & MASK[this.nbits]; // below 2^31 now
  }
  /** fse_in_checked_flush32: bring the count back up to 24..31 bits from the bytes below. */
  flush(start: number) {
    const nbits = (31 - this.nbits) & ~7;
    if (nbits > 0) {
      const buf = this.pos - (nbits >> 3);
      if (buf < start) fail(buf, "the bit stream runs past its start");
      this.pos = buf;
      const incoming = u32(this.src, buf);
      this.accum = (this.accum << nbits) | (incoming & MASK[nbits]);
      this.nbits += nbits;
    }
  }
  /** fse_in_pull32 */
  pull(n: number) {
    this.nbits -= n;
    const result = this.accum >>> this.nbits;
    this.accum = this.accum & MASK[this.nbits];
    return result;
  }
}

/* ---------- block headers (lzfse_decode_base.c) ---------- */
type Header = {
  nRawBytes: number; nPayloadBytes: number; nLiterals: number; nMatches: number; nLiteralPayloadBytes: number; nLmdPayloadBytes: number;
  literalBits: number; literalState: number[]; lmdBits: number; lState: number; mState: number; dState: number;
  lFreq: Uint16Array; mFreq: Uint16Array; dFreq: Uint16Array; literalFreq: Uint16Array;
};
const freqTables = () => { const all = new Uint16Array(L_SYMBOLS + M_SYMBOLS + D_SYMBOLS + LITERAL_SYMBOLS); return { all, l: all.subarray(0, 20), m: all.subarray(20, 40), d: all.subarray(40, 104), lit: all.subarray(104) }; };
/** lzfse_decode_v1_freq_value: a value of the fixed Huffman-style code and how many bits it took. */
export function decodeFreqValue(bits: number): [number, number] {
  const NBITS = [2, 3, 2, 5, 2, 3, 2, 8, 2, 3, 2, 5, 2, 3, 2, 14, 2, 3, 2, 5, 2, 3, 2, 8, 2, 3, 2, 5, 2, 3, 2, 14];
  const VALUE = [0, 2, 1, 4, 0, 3, 1, -1, 0, 2, 1, 5, 0, 3, 1, -1, 0, 2, 1, 6, 0, 3, 1, -1, 0, 2, 1, 7, 0, 3, 1, -1];
  const b = bits & 31, n = NBITS[b];
  if (n === 8) return [8 + ((bits >>> 4) & 0xf), n];
  if (n === 14) return [24 + ((bits >>> 4) & 0x3ff), n];
  return [VALUE[b], n];
}
const field = (v: bigint, offset: number, nbits: number) => Number((v >> BigInt(offset)) & ((1n << BigInt(nbits)) - 1n));
/** A bvx2 header (lzfse_decode_v1 from the v2 form): its fields, and its frequency tables from the packed bits. */
function readV2(src: Uint8Array, at: number, end: number): { h: Header; size: number } {
  if (at + 32 > end) fail(at, "the block's header is cut short");
  const view = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const v0 = view.getBigUint64(at + 8, true), v1 = view.getBigUint64(at + 16, true), v2 = view.getBigUint64(at + 24, true);
  const size = field(v2, 0, 32);
  if (at + size > end) fail(at, "the block's header is cut short");
  const f = freqTables();
  const h: Header = {
    nRawBytes: u32(src, at + 4),
    nLiterals: field(v0, 0, 20), nLiteralPayloadBytes: field(v0, 20, 20), literalBits: field(v0, 60, 3) - 7,
    literalState: [field(v1, 0, 10), field(v1, 10, 10), field(v1, 20, 10), field(v1, 30, 10)],
    nMatches: field(v0, 40, 20), nLmdPayloadBytes: field(v1, 40, 20), lmdBits: field(v1, 60, 3) - 7,
    lState: field(v2, 32, 10), mState: field(v2, 42, 10), dState: field(v2, 52, 10),
    nPayloadBytes: 0, lFreq: f.l, mFreq: f.m, dFreq: f.d, literalFreq: f.lit,
  };
  h.nPayloadBytes = h.nLiteralPayloadBytes + h.nLmdPayloadBytes;
  // the frequency tables, packed; none at all means they were left out (all zero)
  let p = at + 32;
  const pEnd = at + size;
  if (p === pEnd) return { h, size };
  if (p > pEnd) fail(at, "the block's header size is too small");
  let accum = 0, accumNbits = 0;
  for (let i = 0; i < f.all.length; i++) {
    while (p < pEnd && accumNbits + 8 <= 32) { accum = (accum | (src[p] << accumNbits)) >>> 0; accumNbits += 8; p++; }
    const [value, nbits] = decodeFreqValue(accum);
    f.all[i] = value;
    if (nbits > accumNbits) fail(at, "the block's frequency tables are cut short");
    accum = accumNbits - nbits >= 0 ? (nbits >= 32 ? 0 : accum >>> nbits) : 0; accumNbits -= nbits;
  }
  if (accumNbits >= 8 || p !== pEnd) fail(at, "the block's frequency tables don't end where the header says");
  return { h, size };
}
/** A bvx1 header, stored whole (772 bytes: the C struct with its 2 bytes of padding). */
function readV1(src: Uint8Array, at: number, end: number): { h: Header; size: number } {
  const SIZE = 772;
  if (at + SIZE > end) fail(at, "the block's header is cut short");
  const view = new DataView(src.buffer, src.byteOffset, src.byteLength), f = freqTables();
  for (let i = 0; i < f.all.length; i++) f.all[i] = view.getUint16(at + 50 + 2 * i, true);
  return {
    size: SIZE, h: {
      nRawBytes: u32(src, at + 4), nPayloadBytes: u32(src, at + 8), nLiterals: u32(src, at + 12), nMatches: u32(src, at + 16),
      nLiteralPayloadBytes: u32(src, at + 20), nLmdPayloadBytes: u32(src, at + 24), literalBits: view.getInt32(at + 28, true),
      literalState: [0, 1, 2, 3].map(k => view.getUint16(at + 32 + 2 * k, true)), lmdBits: view.getInt32(at + 40, true),
      lState: view.getUint16(at + 44, true), mState: view.getUint16(at + 46, true), dState: view.getUint16(at + 48, true),
      lFreq: f.l, mFreq: f.m, dFreq: f.d, literalFreq: f.lit,
    },
  };
}
/** lzfse_check_block_header_v1 */
function checkHeader(h: Header, at: number) {
  if (h.nLiterals > LITERALS_PER_BLOCK) fail(at, "too many literals in the block");
  if (h.nMatches > MATCHES_PER_BLOCK) fail(at, "too many matches in the block");
  if (h.literalState.some(s => s >= LITERAL_STATES)) fail(at, "a literal state out of range");
  if (h.lState >= L_STATES || h.mState >= M_STATES || h.dState >= D_STATES) fail(at, "an L, M or D state out of range");
  if (checkFreq(h.lFreq, L_SYMBOLS, L_STATES) || checkFreq(h.mFreq, M_SYMBOLS, M_STATES) || checkFreq(h.dFreq, D_SYMBOLS, D_STATES) || checkFreq(h.literalFreq, LITERAL_SYMBOLS, LITERAL_STATES)) fail(at, "a frequency table adds up to more than its states");
}

/* ---------- a compressed block (lzfse_decode_lmd and the literal decoding in lzfse_decode) ---------- */
function decodeCompressedBlock(src: Uint8Array, at: number, end: number, h: Header, headerSize: number, out: Uint8Array, dst: number): number {
  if (at + headerSize + h.nLiteralPayloadBytes + h.nLmdPayloadBytes > end) fail(at, "the block's payload is cut short");
  checkHeader(h, at);
  let p = at + headerSize;
  const literalDecoder = new Int32Array(LITERAL_STATES), l = valueDecoder(L_STATES), m = valueDecoder(M_STATES), d = valueDecoder(D_STATES);
  if (initDecoderTable(LITERAL_STATES, LITERAL_SYMBOLS, h.literalFreq, literalDecoder) !== 0) fail(at, "the literal table is not valid");
  initValueDecoderTable(L_STATES, L_SYMBOLS, h.lFreq, L_EXTRA_BITS, L_BASE_VALUE, l);
  initValueDecoderTable(M_STATES, M_SYMBOLS, h.mFreq, M_EXTRA_BITS, M_BASE_VALUE, m);
  initValueDecoderTable(D_STATES, D_SYMBOLS, h.dFreq, D_EXTRA_BITS, D_BASE_VALUE, d);
  // literals: four interleaved FSE streams, read backwards from the end of the literal payload
  const literals = new Uint8Array(LITERALS_PER_BLOCK + 64);
  {
    const inp = new InStream(src);
    p += h.nLiteralPayloadBytes; // skip literal payload
    inp.init(h.literalBits, p, 0);
    const state = [...h.literalState];
    const decode = (k: number) => {
      const e = literalDecoder[state[k]];
      state[k] = ((e >> 16) + inp.pull(e & 0xff)) & 0xffff;
      return (e >>> 8) & 0xff;
    };
    for (let i = 0; i < h.nLiterals; i += 4) { // n_literals is a multiple of 4
      inp.flush(0);
      literals[i] = decode(0); literals[i + 1] = decode(1);
      inp.flush(0);
      literals[i + 2] = decode(2); literals[i + 3] = decode(3);
    }
  }
  // L, M, D: read backwards from the end of the LMD payload
  const lmdStart = p, inp = new InStream(src);
  inp.init(h.lmdBits, p + h.nLmdPayloadBytes, lmdStart);
  let lState = h.lState, mState = h.mState, dState = h.dState;
  const valueDecode = (t: ValueDecoder, s: number) => {
    const sv = inp.pull(t.totalBits[s]);
    return { state: (t.delta[s] + (sv >>> t.valueBits[s])) & 0xffff, value: t.vbase[s] + (sv & MASK[t.valueBits[s]]) };
  };
  let lit = 0, D = -1; // D starts out of range so a first "same distance as before" is refused
  const dstBegin = 0;
  for (let symbols = h.nMatches; symbols > 0; symbols--) {
    inp.flush(lmdStart);
    let r = valueDecode(l, lState); lState = r.state; const L = r.value;
    if (lit + L >= LITERALS_PER_BLOCK + 64) fail(at, "a literal run past the block's literals");
    inp.flush(lmdStart);
    r = valueDecode(m, mState); mState = r.state; const M = r.value;
    inp.flush(lmdStart);
    r = valueDecode(d, dState); dState = r.state; const newD = r.value;
    D = newD ? newD : D;
    // execute the match: a distance out of range would read before the output or uninitialised bytes
    if ((D >>> 0) > dst + L - dstBegin) fail(at, "a match distance before the start of the output");
    if (dst + L + M > out.length) fail(at, "more output than expected");
    out.set(literals.subarray(lit, lit + L), dst);
    dst += L; lit += L;
    if (D >= M) out.copyWithin(dst, dst - D, dst - D + M);
    else for (let i = 0; i < M; i++) out[dst + i] = out[dst + i - D];
    dst += M;
  }
  return dst;
}

/* ---------- an LZVN block (lzvn_decode_base.c) ---------- */
function decodeLzvn(src: Uint8Array, sp: number, sEnd: number, out: Uint8Array, dp: number, dEnd: number): { sp: number; dp: number } {
  let D = 0; // d_prev starts at 0 for each block
  const dBegin = 0;
  for (;;) {
    if (sp >= sEnd) fail(sp, "the LZVN stream ends without its end mark");
    const opc = src[sp], srcLen = sEnd - sp;
    let L = 0, M = 0, opcLen = 0, kind: "lm" | "m" | "l";
    if (opc === 6) { // eos
      if (srcLen < 8) fail(sp, "the LZVN end mark is cut short");
      return { sp: sp + 8, dp };
    }
    if (opc === 14 || opc === 22) { if (srcLen <= 1) fail(sp, "cut short"); sp += 1; continue; } // nop
    if ((opc >= 112 && opc <= 127) || (opc >= 208 && opc <= 223) || opc === 30 || opc === 38 || opc === 46 || opc === 54 || opc === 62) fail(sp, `an undefined LZVN opcode ${opc}`);
    if (opc >= 240) { // match only: lrg_m (240) or sml_m
      if (opc === 240) { opcLen = 2; if (srcLen <= opcLen) fail(sp, "cut short"); M = src[sp + 1] + 16; }
      else { opcLen = 1; if (srcLen <= opcLen) fail(sp, "cut short"); M = opc & 15; }
      kind = "m";
    } else if (opc >= 224) { // literal only: lrg_l (224) or sml_l
      if (opc === 224) { opcLen = 2; if (srcLen <= 2) fail(sp, "cut short"); L = src[sp + 1] + 16; }
      else { opcLen = 1; L = opc & 15; }
      kind = "l";
    } else if (opc >= 160 && opc <= 191) { // med_d: 101LLMMM DDDDDDMM DDDDDDDD
      opcLen = 3; L = (opc >> 3) & 3;
      if (srcLen <= opcLen + L) fail(sp, "cut short");
      const opc23 = src[sp + 1] | src[sp + 2] << 8;
      M = (((opc & 7) << 2) | (opc23 & 3)) + 3; D = opc23 >> 2;
      kind = "lm";
    } else if ((opc & 7) === 7) { // lrg_d: LLMMM111 DDDDDDDD DDDDDDDD
      opcLen = 3; L = opc >> 6; M = ((opc >> 3) & 7) + 3;
      if (srcLen <= opcLen + L) fail(sp, "cut short");
      D = src[sp + 1] | src[sp + 2] << 8;
      kind = "lm";
    } else if ((opc & 7) === 6) { // pre_d: LLMMM110, the previous distance
      opcLen = 1; L = opc >> 6; M = ((opc >> 3) & 7) + 3;
      if (srcLen <= opcLen + L) fail(sp, "cut short");
      kind = "lm";
    } else { // sml_d: LLMMMDDD DDDDDDDD
      opcLen = 2; L = opc >> 6; M = ((opc >> 3) & 7) + 3;
      if (srcLen <= opcLen + L) fail(sp, "cut short");
      D = ((opc & 7) << 8) | src[sp + 1];
      kind = "lm";
    }
    if (kind === "l") {
      if (srcLen <= opcLen + L) fail(sp, "a literal cut short");
      sp += opcLen;
      if (dp + L > dEnd) fail(sp, "more output than expected");
      out.set(src.subarray(sp, sp + L), dp); dp += L; sp += L;
      continue;
    }
    sp += opcLen;
    if (kind === "lm") {
      if (dp + L > dEnd) fail(sp, "more output than expected");
      out.set(src.subarray(sp, sp + L), dp); dp += L; sp += L;
    }
    // matches must not reach before the start of the output, nor be at distance 0 (checked for every match here)
    if (D > dp - dBegin || D === 0) fail(sp, "an LZVN match distance out of range");
    if (dp + M > dEnd) fail(sp, "more output than expected");
    for (let i = 0; i < M; i++) out[dp + i] = out[dp + i - D];
    dp += M;
  }
}

/* ---------- the stream (lzfse_decode) ---------- */
/** Decode a whole LZFSE stream into exactly `size` bytes (more or fewer is an error); exact false: up to `size`, the
 * bytes there are. */
export function lzfseDecode(src: Uint8Array, size: number, exact = true): Uint8Array {
  const out = new Uint8Array(size), end = src.length;
  let at = 0, dst = 0;
  for (;;) {
    if (at + 4 > end) fail(at, "the stream ends without its end mark (bvx$)");
    const magic = u32(src, at);
    if (magic === MAGIC.endOfStream) break;
    if (magic === MAGIC.uncompressed) {
      if (at + 8 > end) fail(at, "the block's header is cut short");
      const n = u32(src, at + 4);
      if (at + 8 + n > end) fail(at, "a stored block is cut short");
      if (dst + n > size) fail(at, "more output than expected");
      out.set(src.subarray(at + 8, at + 8 + n), dst);
      dst += n; at += 8 + n;
      continue;
    }
    if (magic === MAGIC.lzvn) {
      if (at + 12 > end) fail(at, "the block's header is cut short");
      const nRaw = u32(src, at + 4), nPayload = u32(src, at + 8);
      if (at + 12 + nPayload > end) fail(at, "an LZVN block is cut short");
      if (dst + nRaw > size) fail(at, "more output than expected");
      const r = decodeLzvn(src, at + 12, at + 12 + nPayload, out, dst, dst + nRaw);
      if (r.sp !== at + 12 + nPayload || r.dp !== dst + nRaw) fail(at, "an LZVN block's sizes don't match what it holds");
      dst = r.dp; at = r.sp;
      continue;
    }
    if (magic === MAGIC.v1 || magic === MAGIC.v2) {
      const { h, size: headerSize } = magic === MAGIC.v2 ? readV2(src, at, end) : readV1(src, at, end);
      // (the header's n_raw_bytes is not used by the reference to decode, so not here either; the whole size is checked)
      dst = decodeCompressedBlock(src, at, end, h, headerSize, out, dst);
      at += headerSize + h.nLiteralPayloadBytes + h.nLmdPayloadBytes;
      continue;
    }
    fail(at, `not an LZFSE block (magic ${magic.toString(16)})`);
  }
  if (exact && dst !== size) fail(at, `${dst} bytes decoded, ${size} expected`);
  return exact ? out : out.subarray(0, dst);
}
