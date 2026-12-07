// For the tests only: a small LZFSE writer, so the decoder's main path (bvx2 blocks, FSE-coded) can be checked on
// streams made here. Ported from Apple's reference encoder's block writer (lzfse_encode_base.c lzfse_encode_matches,
// lzfse_encode_v1_freq_value/_table, lzfse_encode_v1_state; lzfse_fse.c fse_init_encoder_table, fse_normalize_freq;
// lzfse_fse.h fse_encode and the 32-bit output stream), with a plain greedy match finder of our own in front of it.
// It writes the same format the decoder reads; a round trip proves the two agree with each other, not with Apple's own
// files (none are on this PC).
//
// Copyright (c) 2015-2016, Apple Inc. All rights reserved.
// Redistribution and use in source and binary forms, with or without modification, are permitted provided that the
// following conditions are met: 1. Redistributions of source code must retain the above copyright notice, this list of
// conditions and the following disclaimer. 2. Redistributions in binary form must reproduce the above copyright notice,
// this list of conditions and the following disclaimer in the documentation and/or other materials provided with the
// distribution. 3. Neither the name of the copyright holder(s) nor the names of any contributors may be used to endorse
// or promote products derived from this software without specific prior written permission.
// THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES,
// INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
// DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
// SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
// SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
// WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
// OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
import {
  D_BASE_VALUE, D_EXTRA_BITS, D_STATES, D_SYMBOLS, L_BASE_VALUE, L_EXTRA_BITS, L_STATES, L_SYMBOLS, LITERAL_STATES, LITERAL_SYMBOLS,
  M_BASE_VALUE, M_EXTRA_BITS, M_STATES, M_SYMBOLS, MAGIC,
} from "../../src/body/scan/lzfse.js";

type Enc = { s0: number; k: number; delta0: number; delta1: number };
/** fse_init_encoder_table */
export function initEncoderTable(nstates: number, nsymbols: number, freq: ArrayLike<number>): Enc[] {
  const t: Enc[] = Array.from({ length: nsymbols }, () => ({ s0: 0, k: 0, delta0: 0, delta1: 0 }));
  let offset = 0;
  const nClz = Math.clz32(nstates);
  for (let i = 0; i < nsymbols; i++) {
    const f = freq[i];
    if (f === 0) continue;
    const k = Math.clz32(f) - nClz;
    t[i] = { s0: (f << k) - nstates, k, delta0: offset - f + (nstates >> k), delta1: offset - f + (nstates >> (k - 1)) };
    offset += f;
  }
  return t;
}
/** fse_normalize_freq (with fse_adjust_freqs) */
export function normalizeFreq(nstates: number, nsymbols: number, t: ArrayLike<number>): Uint16Array {
  const freq = new Uint16Array(nsymbols);
  let sCount = 0, remaining = nstates, maxFreq = 0, maxFreqSym = 0;
  const shift = Math.clz32(nstates) - 1;
  for (let i = 0; i < nsymbols; i++) sCount += t[i];
  const step = sCount === 0 ? 0 : Math.floor(2 ** 31 / sCount);
  for (let i = 0; i < nsymbols; i++) {
    // (t * step) fits 32 bits in C as uint32 arithmetic: t <= sCount, so t * step <= 2^31
    let f = Math.floor((Math.floor((t[i] * step) / 2 ** shift) + 1) / 2);
    if (f === 0 && t[i] !== 0) f = 1;
    freq[i] = f; remaining -= f;
    if (f > maxFreq) { maxFreq = f; maxFreqSym = i; }
  }
  if (-remaining < (maxFreq >> 2)) freq[maxFreqSym] += remaining;
  else {
    let overrun = -remaining;
    for (let sh = 3; overrun !== 0; sh--) for (let sym = 0; sym < nsymbols; sym++) {
      if (freq[sym] > 1) { let n = (freq[sym] - 1) >> sh; if (n > overrun) n = overrun; freq[sym] -= n; overrun -= n; if (overrun === 0) break; }
    }
  }
  return freq;
}
/** The 32-bit output stream (fse_out_stream32): bits pushed above the ones there, whole bytes written out. */
class Out {
  accum = 0; nbits = 0; bytes: number[] = [];
  push(n: number, b: number) { this.accum = (this.accum + b * 2 ** this.nbits); this.nbits += n; }
  flush() { const n = this.nbits & ~7; for (let k = 0; k < n / 8; k++) { this.bytes.push(this.accum % 256); this.accum = Math.floor(this.accum / 256); } this.nbits -= n; }
  finish() { const n = (this.nbits + 7) & ~7; for (let k = 0; k < n / 8; k++) { this.bytes.push(this.accum % 256); this.accum = Math.floor(this.accum / 256); } this.accum = 0; this.nbits -= n; }
}
/** fse_encode */
function encode(state: { s: number }, t: Enc[], out: Out, symbol: number) {
  const s = state.s, e = t[symbol], hi = s >= e.s0, nbits = hi ? e.k : e.k - 1, delta = hi ? e.delta0 : e.delta1;
  out.push(nbits, s & ((1 << nbits) - 1));
  state.s = (delta + (s >> nbits)) & 0xffff;
}
const baseOf = (base: readonly number[], v: number) => { let k = 0; while (k + 1 < base.length && base[k + 1] <= v) k++; return k; };
/** lzfse_encode_v1_freq_value */
function freqValue(value: number): [number, number] {
  const small: [number, number][] = [[0, 2], [2, 2], [1, 3], [5, 3], [3, 5], [11, 5], [19, 5], [27, 5]];
  if (value < 8) return small[value];
  if (value < 24) return [7 + ((value - 8) << 4), 8];
  return [((value - 24) << 4) + 15, 14];
}
const setField = (v: number, offset: number) => BigInt(v) << BigInt(offset);

/** One bvx2 block from literal runs and matches (L, M, D in order; the literal bytes in `literals`). */
export function encodeBlock(literalsIn: number[], L: number[], M: number[], Dvals: number[]): Uint8Array {
  const literals = [...literalsIn];
  while (literals.length & 3) literals.push(0); // 4 interleaved streams
  const D = [...Dvals];
  let dPrev = 0;
  for (let i = 0; i < D.length; i++) { if (D[i] === dPrev) D[i] = 0; else dPrev = D[i]; }
  const lOcc = new Array(L_SYMBOLS).fill(0), mOcc = new Array(M_SYMBOLS).fill(0), dOcc = new Array(D_SYMBOLS).fill(0), litOcc = new Array(LITERAL_SYMBOLS).fill(0);
  let lSum = 0, mSum = 0;
  for (const l of L) { lSum += l; lOcc[baseOf(L_BASE_VALUE, l)]++; }
  for (const m of M) { mSum += m; mOcc[baseOf(M_BASE_VALUE, m)]++; }
  for (const d of D) dOcc[baseOf(D_BASE_VALUE, d)]++;
  for (const b of literals) litOcc[b]++;
  const lFreq = normalizeFreq(L_STATES, L_SYMBOLS, lOcc), mFreq = normalizeFreq(M_STATES, M_SYMBOLS, mOcc), dFreq = normalizeFreq(D_STATES, D_SYMBOLS, dOcc), litFreq = normalizeFreq(LITERAL_STATES, LITERAL_SYMBOLS, litOcc);
  // the packed frequency tables
  const tables: number[] = [];
  let accum = 0, accumNbits = 0;
  for (const v of [...lFreq, ...mFreq, ...dFreq, ...litFreq]) {
    const [bits, n] = freqValue(v);
    accum += bits * 2 ** accumNbits; accumNbits += n;
    while (accumNbits >= 8) { tables.push(accum % 256); accum = Math.floor(accum / 256); accumNbits -= 8; }
  }
  if (accumNbits > 0) tables.push(accum % 256);
  const headerSize = 32 + tables.length;
  const lEnc = initEncoderTable(L_STATES, L_SYMBOLS, lFreq), mEnc = initEncoderTable(M_STATES, M_SYMBOLS, mFreq), dEnc = initEncoderTable(D_STATES, D_SYMBOLS, dFreq), litEnc = initEncoderTable(LITERAL_STATES, LITERAL_SYMBOLS, litFreq);
  // literals, from the last so they decode from the first
  const lo = new Out(), st = [{ s: 0 }, { s: 0 }, { s: 0 }, { s: 0 }];
  for (let i = literals.length; i > 0;) {
    i -= 4;
    encode(st[3], litEnc, lo, literals[i + 3]); encode(st[2], litEnc, lo, literals[i + 2]); lo.flush();
    encode(st[1], litEnc, lo, literals[i + 1]); encode(st[0], litEnc, lo, literals[i]); lo.flush();
  }
  lo.finish();
  const literalBits = lo.nbits;
  // L, M, D, from the last match, after 8 bytes of padding
  const mo = new Out(); mo.bytes.push(0, 0, 0, 0, 0, 0, 0, 0);
  const ls = { s: 0 }, ms = { s: 0 }, ds = { s: 0 };
  for (let i = L.length; i > 0;) {
    i -= 1;
    const dSym = baseOf(D_BASE_VALUE, D[i]); mo.push(D_EXTRA_BITS[dSym], D[i] - D_BASE_VALUE[dSym]); encode(ds, dEnc, mo, dSym); mo.flush();
    const mSym = baseOf(M_BASE_VALUE, M[i]); mo.push(M_EXTRA_BITS[mSym], M[i] - M_BASE_VALUE[mSym]); encode(ms, mEnc, mo, mSym); mo.flush();
    const lSym = baseOf(L_BASE_VALUE, L[i]); mo.push(L_EXTRA_BITS[lSym], L[i] - L_BASE_VALUE[lSym]); encode(ls, lEnc, mo, lSym); mo.flush();
  }
  mo.finish();
  const header = new Uint8Array(headerSize), view = new DataView(header.buffer);
  view.setUint32(0, MAGIC.v2, true); view.setUint32(4, lSum + mSum, true);
  view.setBigUint64(8, setField(literals.length, 0) | setField(lo.bytes.length, 20) | setField(L.length, 40) | setField(7 + literalBits, 60), true);
  view.setBigUint64(16, setField(st[0].s, 0) | setField(st[1].s, 10) | setField(st[2].s, 20) | setField(st[3].s, 30) | setField(mo.bytes.length, 40) | setField(7 + mo.nbits, 60), true);
  view.setBigUint64(24, setField(headerSize, 0) | setField(ls.s, 32) | setField(ms.s, 42) | setField(ds.s, 52), true);
  header.set(tables, 32);
  return Uint8Array.from([...header, ...lo.bytes, ...mo.bytes]);
}
/** A whole stream: greedy matches (4 bytes or more, the nearest earlier place) cut into bvx2 blocks, then bvx$. */
export function lzfseEncode(data: Uint8Array, o: { maxMatches?: number } = {}): Uint8Array {
  const parts: Uint8Array[] = [];
  const last = new Map<number, number>();
  let i = 0, litStart = 0;
  let lits: number[] = [], L: number[] = [], M: number[] = [], D: number[] = [];
  const cap = o.maxMatches ?? 10000;
  const key = (p: number) => data[p] | data[p + 1] << 8 | data[p + 2] << 16 | data[p + 3] << 24;
  const emit = () => { if (L.length) parts.push(encodeBlock(lits, L, M, D)); lits = []; L = []; M = []; D = []; };
  while (i + 4 <= data.length) {
    const k = key(i), prev = last.get(k);
    last.set(k, i);
    if (prev !== undefined && i - prev <= 262139) {
      let m = 4; while (i + m < data.length && data[prev + m] === data[i + m] && m < 2359) m++;
      const l = i - litStart;
      if (l > 315) { // a literal run longer than L can say: split with a zero-length match at the same distance
        // emit runs of 315 literals with M = 0 (D: any valid distance, here 1, as the reference's end of stream does)
        let s = litStart;
        while (i - s > 315) { for (let q = s; q < s + 315; q++) lits.push(data[q]); L.push(315); M.push(0); D.push(1); s += 315; if (L.length >= cap || lits.length > 39000) emit(); }
        litStart = s;
      }
      for (let q = litStart; q < i; q++) lits.push(data[q]);
      L.push(i - litStart); M.push(m); D.push(i - prev);
      for (let q = i + 1; q < i + m && q + 4 <= data.length; q++) last.set(key(q), q);
      i += m; litStart = i;
      if (L.length >= cap || lits.length > 39000) emit();
      continue;
    }
    i++;
  }
  // the rest as literals with M = 0
  let s = litStart;
  while (s < data.length) { const n = Math.min(315, data.length - s); for (let q = s; q < s + n; q++) lits.push(data[q]); L.push(n); M.push(0); D.push(1); s += n; if (L.length >= cap || lits.length > 39000) emit(); }
  emit();
  const endMark = new Uint8Array(4); new DataView(endMark.buffer).setUint32(0, MAGIC.endOfStream, true);
  return Uint8Array.from(Buffer.concat([...parts, endMark]));
}
