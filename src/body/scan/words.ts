// The body scan's sentences, fixed, made in code from stored figures. No imports, so the apps and the tools say the
// same. Never a body-fat figure, never a word about how he looks; a change is only called a change when it is larger
// than his own repeat test says this way of measuring wobbles.

// (the brief's wording was "treat small changes as noise"; "treat" is on Health's list of words never used)
export const NO_REPEAT = "Repeat test not done yet: take small changes as noise.";
export const NO_FAT = "A scan doesn't give a body fat figure: no phone scan can measure that credibly.";
export const LIMITS_SCAN = "A phone scan's figures move with breathing, posture and clothing; compare scans taken the same way, at the same time of day, in the same clothes.";
export const TRIPOD_STEPS = [
  "Stand the phone on a tripod, upright, at about waist height, its back camera towards a clear patch of floor.",
  "Mark a spot on the floor 2 to 2.5 m in front of it (tape works). Keep a metre or more of space behind the spot if you can.",
  "Wear the same close-fitting clothes each time (or shorts only), hair tied back, nothing in your pockets.",
  "Scan at the same time of day, before eating if you can.",
  "Stand on the mark facing the phone, feet a little apart, arms held out from your sides about 40 degrees.",
  "Turn on the spot in about 8 small steps, pausing a moment at each, until you face the phone again (20 to 40 seconds). Breathe normally.",
];
export const RECORD3D_STEPS = [
  "In Record3D, choose the back (LiDAR) camera and the 3D Video mode, and stand the phone on the tripod.",
  "Press record, step onto your mark and turn as the steps say, then press stop.",
  "Open the recording in Record3D's library, share it and choose Save to Files (the whole .r3d file).",
  "In Tavi on the phone: Health, Body scan, Bring in a recording, and pick the file. Or copy it to the PC and bring it in on the desktop.",
];
export const SETUP_WORDS = "The set-up test: three scans in a row, stepping off the mark and back on between them, and if you can three more the next day. From them Tavi works out how much this way of measuring wobbles for you, and from then on says when a change is bigger than that.";

const round1 = (n: number) => Math.round(n * 10) / 10;
const cm = (n: number) => `${round1(n).toFixed(1)} cm`;
/** "2 Mar", or "2 Mar 2025" in another year. */
export const dayName = (day: string, today: string) => {
  const w = new Date(`${day}T12:00:00Z`).toLocaleDateString("en-AU", { timeZone: "UTC", day: "numeric", month: "short" });
  return day.slice(0, 4) === today.slice(0, 4) ? w : `${w} ${day.slice(0, 4)}`;
};
/** One scan figure against the previous scan: "Waist 86.4 cm, down 1.8 cm since 2 Mar. Changes under 1.2 cm are
 * within this scan's noise." / "... no measurable change since 2 Mar. ..." / without the repeat test, the figures. */
export function changeWords(label: string, now: number, before: { value: number; day: string } | null, today: string, smallest: number | null) {
  const head = `${label} ${cm(now)}`;
  if (!before) return `${head}. The first scan figure.${smallest === null ? "" : ` Changes under ${cm(smallest)} are within this scan's noise.`}`;
  const d = round1(now - before.value), when = dayName(before.day, today);
  if (smallest === null) return `${head}, ${d === 0 ? "the same as" : `${d > 0 ? "up" : "down"} ${cm(Math.abs(d))} since`} ${d === 0 ? `on ${when}` : when}.`;
  if (Math.abs(d) < smallest) return `${head}, no measurable change since ${when}. Changes under ${cm(smallest)} are within this scan's noise.`;
  return `${head}, ${d > 0 ? "up" : "down"} ${cm(Math.abs(d))} since ${when}. Changes under ${cm(smallest)} are within this scan's noise.`;
}
export const NAMES: Record<string, string> = {
  chest: "Chest", waist: "Waist", hips: "Hips", neck: "Neck", thigh_l: "Left thigh", thigh_r: "Right thigh", calf_l: "Left calf", calf_r: "Right calf",
  shoulders: "Shoulders", height: "Height",
};
