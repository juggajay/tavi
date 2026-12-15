export type WorkKind = "dots" | "search" | "page" | "pencil" | "globe" | "screen";

// These are the toolbox names and the two built-in web tools. A known tool wins over its label.
const groups: [WorkKind, string[]][] = [
  ["search", ["search", "WebSearch", "search_drawings", "find_on_sheet", "search_files", "search_email", "recall", "search_history", "find_on_computer", "look_now", "search_x"]],
  ["page", ["read_file", "read_file_region", "view_file", "read_sheet", "view_drawing", "schedule_rows", "read_email", "read_reference", "read_from_computer", "word_template_places", "look_at_model", "preview_shop_drawing", "show_note", "show_table", "show_drawing", "show_tap_plan", "check_walls", "check_roof", "check_floor", "check_stair", "check_deck", "check_pergola", "check_ceiling", "check_cabinet", "check_cabinet_run", "wall_styles"]],
  ["pencil", ["draft_email", "make_word_file", "make_spreadsheet", "save_tap_plan", "make_shop_drawing", "show_model", "joint_model", "arrange_models", "change_arrangement", "make_wall_frame", "make_roof_frame", "change_roof_frame", "make_lattice", "make_floor_frame", "change_floor_frame", "make_stair", "change_stair", "make_deck", "change_deck", "make_pergola", "change_pergola", "make_ceiling_frame", "change_ceiling_frame", "make_cabinet", "change_cabinet", "make_cabinet_run", "change_cabinet_run", "record_joint", "change_wall_frame", "save_wall_style", "remember", "update_profile", "change_pantry", "propose_lesson"]],
  ["globe", ["read", "WebFetch", "browser_task", "travel_time", "connection_look", "connection_tools", "connections"]],
  ["screen", ["list_computers", "list_computer_folder", "bring_from_computer", "name_computer"]],
];
export function workKind(tool: unknown = "", label: unknown = ""): WorkKind {
  const name = typeof tool === "string" ? tool.slice(0, 256).trim().toLowerCase().split("__").pop()! : "";
  for (const [kind, names] of groups) if (names.some(n => n.toLowerCase() === name)) return kind;
  const words = typeof label === "string" ? label.slice(0, 512).toLowerCase() : "";
  if (/\b(searching|search|finding|find)\b/.test(words)) return "search";
  if (/\b(computer|screen|clicking|typing)\b/.test(words)) return "screen";
  if (/\b(online|website|web|browsing)\b/.test(words)) return "globe";
  if (/\b(writing|write|drafting|draft|making|creating|drawing)\b/.test(words)) return "pencil";
  if (/\b(reading|read|files?|drawings?|sheets?|documents?)\b/.test(words)) return "page";
  return "dots";
}
