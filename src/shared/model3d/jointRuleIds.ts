// The ids of the rules a joint's design record may name, on their own: code that runs on the screens (where parts
// meet, the joint pick) needs the ids but not the rules' wording and sources, which stay in designRules.ts.
// tests/unit/joint-rule-ids.test.ts keeps this list the same as the rules that have a few words for the drawing.
export const JOINT_RULE_IDS: [string, ...string[]] = [
  "repair_common_three", "repair_tabled_length", "repair_edge_length", "repair_half", "repair_blade_length", "repair_squint",
  "tenon_third", "haunch_groove", "groove_square", "horn", "stopped_mortise", "twin_tenons", "drawbore", "bridle_thirds",
  "halving_half", "dovetail_slope", "lap_dovetail_lap", "edge_dowels", "framing_scarf", "glued_scarf", "panel_float",
  "top_buttoned", "cleat_slots", "screw_clearance", "screw_pilot",
];
