// The original drawing at rest, in the still faces' smaller coordinate space.
function restingPebble() {
  const f = (n: number) => Math.round(n * 100) / 100;
  const points = Array.from({ length: 44 }, (_, i) => {
    const a = i / 44 * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
    return [50 + 33 * Math.sign(c) * Math.pow(Math.abs(c), 2 / 2.35), 50 + 30 * Math.sign(s) * Math.pow(Math.abs(s), 2 / 2.35) * (s > 0 ? 1 - .08 * s * s : 1)];
  });
  let d = `M${f(points[0][0])} ${f(points[0][1])}`;
  for (let i = 0; i < 44; i++) {
    const [a, b, c, e] = [points[(i + 43) % 44], points[i], points[(i + 1) % 44], points[(i + 2) % 44]];
    d += `C${f(b[0] + (c[0] - a[0]) / 6)} ${f(b[1] + (c[1] - a[1]) / 6)} ${f(c[0] - (e[0] - b[0]) / 6)} ${f(c[1] - (e[1] - b[1]) / 6)} ${f(c[0])} ${f(c[1])}`;
  }
  return d + "Z";
}
// Original rounded silhouettes. Saved names keep their place in the family.
export const shapes = {
  pebble: restingPebble(),
  cobble: "M16 74 L16 36 C16 17 25 12 50 12 C75 12 84 17 84 36 L84 74 C84 87 76 90 50 90 C24 90 16 87 16 74 Z",
  skimmer: "M7 73 C7 52 27 40 50 40 C73 40 93 52 93 73 C93 85 84 89 50 89 C16 89 7 85 7 73 Z",
  boulder: "M10 72 C10 39 26 13 50 13 C74 13 90 39 90 72 C90 87 82 90 50 90 C18 90 10 87 10 72 Z",
  shard: "M14 74 C14 59 25 34 39 17 C46 8 54 8 61 17 C75 34 86 59 86 74 C86 87 77 90 50 90 C23 90 14 87 14 74 Z",
  marble: "M12 51 C12 29 29 13 50 13 C72 13 88 29 88 51 C88 74 73 88 50 88 C27 88 12 74 12 51 Z",
  moon: "M8 72 C8 59 17 50 28 51 C29 38 39 32 50 35 C58 18 77 24 79 43 C95 43 97 58 93 72 C91 85 81 89 50 89 C18 89 8 85 8 72 Z",
  lozenge: "M26 72 L26 29 C26 15 34 9 50 9 C66 9 74 15 74 29 L74 72 C74 87 66 91 50 91 C34 91 26 87 26 72 Z",
  sliver: "M9 76 C9 64 27 56 47 34 C63 17 72 18 78 34 C85 49 91 66 91 77 C91 87 81 90 50 90 C18 90 9 87 9 76 Z",
  nugget: "M15 72 C10 55 17 41 30 39 C28 22 42 14 55 22 C71 17 84 30 80 44 C95 52 91 71 82 80 C74 92 30 92 20 82 C16 79 15 76 15 72 Z",
} as const;
export const colours = {
  orange: ["#E96324", "#FFB15A"], blue: ["#2876C8", "#6BB5FA"], teal: ["#16868A", "#6CCBC4"],
  slate: ["#526D88", "#A7BED0"], pink: ["#BC478B", "#F89DCC"], sky: ["#248DC6", "#8ACCF0"],
  plum: ["#8143A6", "#CF8CEA"], green: ["#209864", "#65D99E"], yellow: ["#D79B19", "#FFE078"],
} as const;
