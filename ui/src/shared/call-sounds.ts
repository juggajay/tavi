// The call's two chimes (20 December 2026), made here with Web Audio: no sound files. "online" is a short rising bell
// (two notes a fifth apart) played the moment the call can hear him; "ended" is the same bell falling, when a call that
// had come online ends. Each note is a sine with a soft octave and a faint bell overtone, a soft start and a smooth
// fade, through a gentle top cut so it is never harsh. Loud enough to carry on an iPhone that is using its microphone
// (it plays everything quieter then): about seven times as loud as the two plain notes it replaces.
// Each chime that is scheduled says so with a "call-chime" event on the document (detail: which one): the checks
// read that instead of listening.

export type Chime = "online" | "ended";
// [frequency in Hz, when it starts in seconds], per note
const NOTES: Record<Chime, [number, number][]> = {
  online: [[784, 0], [1175, 0.11]],
  ended: [[1175, 0], [784, 0.12]],
};
// [times the note's frequency, loudness, share of the note's length], per partial
const PARTIALS = [[1, 1, 1], [2, 0.28, 0.6], [2.76, 0.07, 0.35]];

/** Schedules a chime on this sound. Returns the context time it has finished by, or 0 if it could not be played. Never
 *  throws: it is called from inside the call. */
export function chime(ctx: BaseAudioContext | null, kind: Chime): number {
  if (!ctx || ctx.state === "closed") return 0;
  try {
    const t = ctx.currentTime + 0.02, length = kind === "online" ? 0.5 : 0.42;
    const out = ctx.createGain(), soft = ctx.createBiquadFilter();
    out.gain.value = kind === "online" ? 0.32 : 0.25;
    soft.type = "lowpass";
    soft.frequency.value = 4200;
    out.connect(soft);
    soft.connect(ctx.destination);
    let end = t;
    for (const [hz, at] of NOTES[kind]) {
      for (const [times, level, share] of PARTIALS) {
        const osc = ctx.createOscillator(), gain = ctx.createGain(), from = t + at, to = from + length * share;
        osc.frequency.value = hz * times;
        gain.gain.setValueAtTime(0.0001, from);
        gain.gain.exponentialRampToValueAtTime(level, from + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, to);
        osc.connect(gain);
        gain.connect(out);
        osc.start(from);
        osc.stop(to + 0.03);
        end = Math.max(end, to + 0.03);
      }
    }
    document.dispatchEvent(new CustomEvent("call-chime", { detail: kind }));
    return end;
  } catch {
    return 0;
  }
}
