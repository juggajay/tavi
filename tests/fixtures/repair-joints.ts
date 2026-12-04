import "../isolate.js";
// Hand answers: section depth 120, width 80; removed end 200; sound length 1000; displayed stub 120.
// Each full-section splice fills (200 + overlap + 120) * 120 * 80.
export const repairCases = [
  { name: "repair_stop_splayed", params: { nib: 20 }, L: 360, N: 560, volume: 6528000, corners: [[200, 0], [200, 20], [560, 100], [560, 120]] },
  { name: "repair_stop_splayed", params: { nib: 20, under_squinted: true, squint_ratio: 2 }, L: 360, N: 560, volume: 6528000, corners: [[210, 0], [200, 20], [560, 100], [550, 120]] },
  { name: "repair_stop_splayed", params: { nib: 20, key: "key", key_at: 370, key_length: 20, key_depth: 30, key_level: 45 }, L: 360, N: 560, volume: 6528000, corners: [[200, 0], [200, 20], [560, 100], [560, 120]] },
  { name: "repair_stop_splayed", params: { nib: 20, key: "wedges", key_at: 370, key_length: 20, key_depth: 30, key_level: 45, wedge_ratio: 8 }, L: 360, N: 560, volume: 6528000, corners: [[200, 0], [200, 20], [560, 100], [560, 120]] },
  { name: "repair_tabled", params: { table_depth: 30, table_length: 60, table_at: 310, table_level: 45 }, L: 300, N: 500, volume: 5952000, corners: [[200, 0], [200, 45], [310, 45], [310, 75], [370, 75], [370, 45], [500, 45], [500, 120]] },
  { name: "repair_tabled", params: { table_depth: 30, table_length: 60, table_at: 310, table_level: 45, key: "key", key_at: 330, key_length: 20, key_depth: 40, key_level: 55 }, L: 300, N: 500, volume: 5952000, corners: [[200, 0], [200, 45], [310, 45], [310, 75], [370, 75], [370, 45], [500, 45], [500, 120]] },
  { name: "repair_halved", params: { halving: "edge" }, L: 360, N: 560, volume: 6528000, corners: [[200, 0], [200, 60], [560, 60], [560, 120]] },
  { name: "repair_halved", params: { halving: "face", joint_length: 280 }, L: 280, N: 480, volume: 5760000, corners: [[200, 0], [200, 40], [480, 40], [480, 80]] },
  { name: "repair_halved", params: { halving: "edge", ends: "under_squinted" }, L: 360, N: 560, volume: 6528000, corners: [[230, 0], [200, 60], [560, 60], [530, 120]] },
  { name: "repair_halved", params: { halving: "edge", ends: "bridled", blade_length: 40, blade_thickness: 24 }, L: 360, N: 560, volume: 6528000, corners: [[240, 0], [240, 60], [520, 60], [520, 120]] },
  { name: "repair_bladed", params: { blade_length: 40, blade_thickness: 24 }, L: 480, N: 680, volume: 7680000, corners: [[240, 0], [240, 60], [640, 60], [640, 120]] },
  // 20 * tan(atan(1/4)) = 5 shoulder setback; the ramp is 350 along and 80 across.
  { name: "repair_post_foot", params: { member: "post", joint_length: 360, nib: 20, weather_face: "front", weather_angle: Math.atan(1 / 4) * 180 / Math.PI }, L: 360, N: 560, volume: 6528000, corners: [[200, 0], [205, 20], [555, 100], [560, 120]] },
  { name: "repair_post_foot", params: { member: "post", joint_length: 360, nib: 20, weather_face: "back", weather_angle: Math.atan(1 / 4) * 180 / Math.PI }, L: 360, N: 560, volume: 6528000, corners: [[205, 0], [200, 20], [560, 100], [555, 120]] },
  // Blank union 200+180+120 = 500 long: 4,800,000. Tenon cheeks remove 40*(9600-40*24)=345,600.
  { name: "repair_tenoned_end", params: { member: "rail", joint_length: 180, lap_depth: 60, tenon_length: 40, tenon_width: 40, tenon_thickness: 24 }, L: 180, N: 380, volume: 4454400, corners: [[200, 0], [200, 60], [380, 60], [380, 120]] },
];
export const endJob = { member: "beam", end: "start", cut_out: 200, sound_length: 1000 };
export const patchJob = { member: "stile", end: "start", offset: 200, sound_length: 400, patch_length: 160, patch_width: 40, patch_depth: 20, across: 10, face: "face" };
export const slipJob = { member: "rail", end: "start", cut_out: 60, sound_length: 400, embed: 80, projection: 40, tenon_width: 40, tenon_thickness: 24 };
/** Explicit surveys for generic tests which previously could run every recipe with an empty input. */
export function repairInput(name: string) {
  if (!name.startsWith("repair_")) return {};
  const c = repairCases.find((c) => c.name === name);
  return { members: [[120, 80]], params: c ? { ...endJob, ...c.params } : name === "repair_piecing_in" ? patchJob : slipJob };
}
