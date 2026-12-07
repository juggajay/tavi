// Small signal tools for the morning check (pulse.ts), written here so nothing new is installed: a Butterworth band-pass
// as two biquad sections, run forward then backward so it does not shift the beats in time; a natural cubic spline to
// put beat times between the camera's frames; and the power of a signal at chosen frequencies.

export type Biquad = { b: [number, number, number]; a: [number, number, number] };
type Complex = { re: number; im: number };
const cx = (re: number, im = 0): Complex => ({ re, im });
const add = (a: Complex, b: Complex) => cx(a.re + b.re, a.im + b.im);
const sub = (a: Complex, b: Complex) => cx(a.re - b.re, a.im - b.im);
const mul = (a: Complex, b: Complex) => cx(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re);
const div = (a: Complex, b: Complex) => { const d = b.re * b.re + b.im * b.im; return cx((a.re * b.re + a.im * b.im) / d, (a.im * b.re - a.re * b.im) / d); };
const scale = (a: Complex, k: number) => cx(a.re * k, a.im * k);
const root = (a: Complex) => { const r = Math.hypot(a.re, a.im), re = Math.sqrt((r + a.re) / 2), im = Math.sqrt(Math.max(0, (r - a.re) / 2)); return cx(re, a.im < 0 ? -im : im); };
const abs = (a: Complex) => Math.hypot(a.re, a.im);

/**
 * A Butterworth band-pass from a second-order prototype (what butter(2, [low, high], "bandpass") gives): four poles,
 * kept as two biquads. The band edges are pre-warped, so one pass is down 3 dB exactly at low and high, and a pass
 * forward and back (filtfilt) is down 6 dB there and has no delay. Gain 1 at the band's centre.
 */
export function butterBandpass(low: number, high: number, fs: number): Biquad[] {
  if (!(low > 0 && high > low && high < fs / 2)) throw new Error("The band must sit between zero and half the sampling rate.");
  const k = 2 * fs;
  const w1 = k * Math.tan(Math.PI * low / fs), w2 = k * Math.tan(Math.PI * high / fs);
  const w0 = Math.sqrt(w1 * w2), bw = w2 - w1;
  // The prototype's upper pole; its mirror image gives the conjugate pair of each section.
  const p = cx(Math.cos(3 * Math.PI / 4), Math.sin(3 * Math.PI / 4));
  const pb = scale(p, bw), disc = root(sub(mul(pb, pb), cx(4 * w0 * w0)));
  const sections = [scale(add(pb, disc), 0.5), scale(sub(pb, disc), 0.5)].map((s): Biquad => {
    const z = div(add(cx(k), s), sub(cx(k), s));
    return { b: [1, 0, -1], a: [1, -2 * z.re, z.re * z.re + z.im * z.im] };
  });
  const centre = 2 * Math.atan(w0 / k); // the band's centre in radians a sample
  const gain = 1 / sections.reduce((g, s) => g * response(s, centre), 1);
  const each = Math.sqrt(gain);
  return sections.map(s => ({ b: [s.b[0] * each, s.b[1] * each, s.b[2] * each], a: s.a }));
}

/** How much one biquad passes at w radians a sample. */
export function response(s: Biquad, w: number): number {
  const z1 = cx(Math.cos(-w), Math.sin(-w)), z2 = mul(z1, z1);
  const num = add(add(cx(s.b[0]), scale(z1, s.b[1])), scale(z2, s.b[2]));
  const den = add(add(cx(s.a[0]), scale(z1, s.a[1])), scale(z2, s.a[2]));
  return abs(num) / abs(den);
}

/** One pass of the sections, in order, from rest (direct form II, transposed). */
export function runSections(x: readonly number[], sections: readonly Biquad[]): number[] {
  let y = [...x];
  for (const { b, a } of sections) {
    let s1 = 0, s2 = 0;
    const out = new Array<number>(y.length);
    for (let i = 0; i < y.length; i++) {
      const v = b[0] * y[i] + s1;
      s1 = b[1] * y[i] - a[1] * v + s2;
      s2 = b[2] * y[i] - a[2] * v;
      out[i] = v;
    }
    y = out;
  }
  return y;
}

/**
 * Forward then backward, so the result has no delay. Each end is first extended by its own mirror image turned upside
 * down about the end value (as filtfilt does), so the filter settles before the real samples start.
 */
export function filtfilt(x: readonly number[], sections: readonly Biquad[], pad: number): number[] {
  const n = x.length;
  if (n < 3) return [...x];
  const p = Math.max(0, Math.min(pad, n - 1));
  const front = Array.from({ length: p }, (_, i) => 2 * x[0] - x[p - i]);
  const back = Array.from({ length: p }, (_, i) => 2 * x[n - 1] - x[n - 2 - i]);
  const once = runSections([...front, ...x, ...back], sections).reverse();
  return runSections(once, sections).reverse().slice(p, p + n);
}

/** The values less their straight-line trend (least squares), so a slow drift does not start the filter ringing. */
export function detrend(y: readonly number[]): number[] {
  const n = y.length;
  if (n < 2) return y.map(() => 0);
  const mx = (n - 1) / 2, my = y.reduce((s, v) => s + v, 0) / n;
  let sxy = 0, sxx = 0;
  for (let i = 0; i < n; i++) { sxy += (i - mx) * (y[i] - my); sxx += (i - mx) * (i - mx); }
  const slope = sxy / sxx;
  return y.map((v, i) => v - (my + slope * (i - mx)));
}

/**
 * A natural cubic spline through evenly spaced samples, read `factor` times as often: the result has (n - 1) * factor
 * + 1 values and passes through every sample. Between samples it follows the curve rather than a straight line.
 */
export function splineUpsample(y: readonly number[], factor: number): number[] {
  const n = y.length;
  if (n < 3 || factor < 1) return [...y];
  // Second derivatives M: M[i-1] + 4 M[i] + M[i+1] = 6 (y[i+1] - 2 y[i] + y[i-1]), M at both ends zero (natural).
  const m = new Array<number>(n).fill(0), c = new Array<number>(n).fill(0), d = new Array<number>(n).fill(0);
  for (let i = 1; i < n - 1; i++) {
    const rhs = 6 * (y[i + 1] - 2 * y[i] + y[i - 1]);
    const den = 4 - (i > 1 ? c[i - 1] : 0);
    c[i] = 1 / den;
    d[i] = (rhs - (i > 1 ? d[i - 1] : 0)) / den;
  }
  for (let i = n - 2; i >= 1; i--) m[i] = d[i] - c[i] * (i < n - 2 ? m[i + 1] : 0);
  const out = new Array<number>((n - 1) * factor + 1);
  for (let i = 0; i < n - 1; i++) {
    for (let j = 0; j < factor; j++) {
      const t = j / factor, u = 1 - t;
      out[i * factor + j] = u * y[i] + t * y[i + 1] + ((u * u * u - u) * m[i] + (t * t * t - t) * m[i + 1]) / 6;
    }
  }
  out[(n - 1) * factor] = y[n - 1];
  return out;
}

/** Values at evenly spaced times (every `step` ms from `start`), read along straight lines between the given ones. */
export function resample(times: readonly number[], values: readonly number[], start: number, step: number, count: number): number[] {
  const out = new Array<number>(count);
  let j = 0;
  for (let i = 0; i < count; i++) {
    const at = start + i * step;
    while (j < times.length - 2 && times[j + 1] < at) j++;
    const t0 = times[j], t1 = times[j + 1] ?? t0;
    const f = t1 > t0 ? Math.min(1, Math.max(0, (at - t0) / (t1 - t0))) : 0;
    out[i] = values[j] + f * ((values[j + 1] ?? values[j]) - values[j]);
  }
  return out;
}

/** The power of a signal at each frequency from `low` to `high` (Hz) in steps of `step`, after a Hann window. */
export function powerSpectrum(x: readonly number[], fs: number, low: number, high: number, step: number) {
  const n = x.length;
  const w = x.map((v, i) => v * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / Math.max(1, n - 1))));
  const freqs: number[] = [], power: number[] = [];
  for (let f = low; f <= high + 1e-9; f += step) {
    const turn = 2 * Math.PI * f / fs;
    // Goertzel: one frequency at a time, no tables.
    const coeff = 2 * Math.cos(turn);
    let s1 = 0, s2 = 0;
    for (let i = 0; i < n; i++) { const s0 = w[i] + coeff * s1 - s2; s2 = s1; s1 = s0; }
    freqs.push(Number(f.toFixed(6)));
    power.push(Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2));
  }
  return { freqs, power };
}

export const median = (values: readonly number[]) => {
  if (!values.length) return NaN;
  const s = [...values].sort((a, b) => a - b), h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};
