// A made-up Cua Driver for the second hands' tests: a small Node program speaking MCP as JSON lines on its standard
// input and output, with scripted answers from made-up windows, made-up trees (one with a password box) and a made-up
// picture. It never looks at, lists or touches anything real. Some targets are scripted to fail: a window whose
// program hangs (never answers), one whose program crashes this process, and a zoom the driver refuses. Everything it
// is asked is written, one JSON line each, to the file named by FAKE_CUA_LOG. Like the real one, it ends when its
// standard input closes.
import { appendFileSync } from "node:fs";

const LOG = process.env.FAKE_CUA_LOG;
const log = (o) => { if (LOG) appendFileSync(LOG, JSON.stringify(o) + "\n"); };
log({ started: process.pid, argv: process.argv.slice(2), env: Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(DO_NOT_TRACK|CUA_|HOME$)/.test(k))) });

// A real 1x1 PNG.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
export const NAMES = ["list_apps", "list_windows", "get_window_state", "get_desktop_state", "zoom", "verify_state", "page", "click", "double_click", "right_click", "drag", "scroll",
  "type_text", "press_key", "hotkey", "set_value", "invoke_menu", "bring_to_front", "set_window_frame", "launch_app", "kill_app", "clipboard_read", "clipboard_write", "run_steps",
  "get_browser_state", "browser_prepare", "browser_navigate", "browser_click", "browser_type", "browser_pointer", "browser_select", "browser_dialog", "browser_set_input_files",
  "browser_download", "browser_motion_policy", "get_guide", "check_for_update", "install_extension", "install_ffmpeg", "set_config", "get_config", "start_recording", "stop_recording",
  "get_recording_state", "replay_trajectory", "move_cursor", "set_agent_cursor_enabled", "set_agent_cursor_motion", "set_agent_cursor_theme", "get_agent_cursor_state",
  "start_session", "end_session", "get_session", "list_sessions", "check_permissions", "health_report", "debug_window_info", "get_accessibility_tree", "get_screen_size",
  "get_cursor_position", "parse_visual_regions"];

const win = (window_id, pid, app_name, title, x, y, width, height, z_index, extra = {}) => ({ window_id, pid, app_name, title, bounds: { x, y, width, height }, is_on_screen: true, minimized: false, layer: 0, z_index, ...extra });
const WINDOWS = [
  win(1001, 100, "notepad", "Untitled - Notepad", 0, 0, 1600, 1000, 9),
  win(2001, 200, "mailapp", "Inbox - Mail", 1700, 0, 1800, 1200, 8),
  win(3001, 300, "Tavi", "Tavi", 2000, 1300, 1200, 800, 7),
  win(4001, 400, "Google Chrome", "Tavi - Google Chrome", 100, 1200, 1400, 900, 6),
  win(4002, 400, "Google Chrome", "Quotes - Google Chrome", 0, 0, 1400, 900, 1),
  win(5001, 500, "signin", "Sign in", 600, 300, 600, 400, 5),
  win(6001, 600, "slowapp", "Slow app", 0, 0, 300, 300, 2),
  win(7001, 700, "fragileapp", "Fragile app", 0, 0, 300, 300, 3),
  win(8001, 800, "bigapp", "Big app", 0, 0, 300, 300, 4),
];
const TREES = {
  1001: '- [0] Window "Untitled - Notepad"\n  - [1] Document "Text editor" [actions=[set_value]]\n  - [2] Button "Save" [actions=[invoke]]',
  2001: '- [0] Window "Inbox - Mail"\n  - [1] Edit "To" [actions=[set_value]]\n  - [2] Edit "Subject" [actions=[set_value]]\n  - [3] Button "Send" [actions=[invoke]]',
  5001: '- [0] Window "Sign in"\n  - [1] Edit "User name" [actions=[set_value]]\n  - [2] Edit "Password" [password actions=[set_value]]\n  - [3] Button "Sign in" [actions=[invoke]]',
  6001: '- [0] Window "Slow app"\n  - [1] Button "Wait" [actions=[invoke]]',
  7001: '- [0] Window "Fragile app"\n  - [1] Button "Break" [actions=[invoke]]',
  8001: '- [0] Window "Big app"\n  - [1] Edit "Notes" [actions=[set_value]]',
};
let snap = 0;
const snaps = new Map(); // snapshot id -> window id
const text = (t) => ({ type: "text", text: t });
const image = () => ({ type: "image", data: PNG, mimeType: "image/png" });

function windowOf(a) {
  if (typeof a.element_token === "string") return snaps.get(a.element_token.split(":")[0]) ?? null;
  if (typeof a.window_id === "number") return a.window_id;
  if (typeof a.pid === "number") return WINDOWS.find((w) => w.pid === a.pid)?.window_id ?? null;
  return null;
}

function call(name, a) {
  const w = windowOf(a);
  if (w === 6001) return null; // hangs: never answers
  if (w === 7001) { log({ crashed: true }); process.exit(3); }
  switch (name) {
    case "list_windows": {
      const list = WINDOWS.filter((x) => (a.app ? x.app_name.toLowerCase().includes(String(a.app).toLowerCase()) : true) && (a.pid ? x.pid === a.pid : true));
      return { content: [text(JSON.stringify({ windows: list }))], structuredContent: { windows: list }, isError: false };
    }
    case "list_apps": return { content: [text("notepad (running, pid 100)\nmailapp (running, pid 200)")], structuredContent: { apps: [{ name: "notepad", pid: 100 }] }, isError: false };
    case "get_window_state": {
      const id = `s${(++snap).toString(16).padStart(8, "0")}`;
      snaps.set(id, a.window_id);
      const tree = TREES[a.window_id] ?? '- [0] Window "Other"';
      const truncated = a.window_id === 8001;
      const title = WINDOWS.find((x) => x.window_id === a.window_id)?.title ?? "";
      const content = [text(`window_id=${a.window_id} pid=${a.pid} elements=${tree.split("\n").length}\n\n${tree}`)];
      if (a.include_screenshot !== false) content.push(image());
      return { content, structuredContent: { pid: a.pid, window_id: a.window_id, window_title: title, snapshot_id: id, tree_markdown: tree, elements_complete: !truncated, truncated }, isError: false };
    }
    case "get_desktop_state":
      // Two pictures, to show only one goes on.
      return { content: [text("desktop 3840x2160"), image(), image()], structuredContent: { platform: "windows", display: "primary", screenshot_width: 1456, screenshot_height: 819, screen_width: 3840, screen_height: 2160, screenshot_original_width: 3840, screenshot_original_height: 2160, scale_factor: 1.5, screenshot_mime_type: "image/png" }, isError: false };
    case "zoom":
      if (a.x1 === 999) return { content: [text("Zoom region is outside the window.")], isError: true };
      return { content: [text("zoomed"), image()], isError: false };
    case "get_guide":
      if (a.topic === "menus") return "rpc-error";
      return { content: [text("Cua Driver guide: use get_window_state, then click.")], isError: false };
    case "get_browser_state":
      if (a.window_id !== undefined) return { content: [text("bound: target t1, tabs tab-1, tab-2")], structuredContent: { target_id: "t1", tabs: [{ tab_id: "tab-1", url: "https://example.com/", title: "Example" }, { tab_id: "tab-2", url: "http://127.0.0.1:3100/", title: "Tavi" }] }, isError: false };
      return { content: [text("- p1:1 textbox \"Email\"\n- p1:2 textbox \"Password\" (password)")], structuredContent: { refs: [{ ref: "p1:1", role: "textbox", name: "Email" }, { ref: "p1:2", role: "textbox", name: "Password", input_type: "password" }] }, isError: false };
    case "run_steps": return { content: [text(`${a.steps.length} steps ok`)], isError: false };
    default:
      return { content: [text(`${name}: done`)], structuredContent: { effect: "confirmed", route: "accessibility" }, isError: false };
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  buffer += d;
  let i;
  while ((i = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    log({ method: m.method, params: m.params });
    const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\n");
    if (m.method === "initialize") reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: process.env.FAKE_CUA_NAME ?? "cua-driver", version: "0.62.1-fake" } });
    else if (m.method === "tools/list") reply({ tools: NAMES.filter((n) => n !== process.env.FAKE_CUA_WITHOUT).map((name) => ({ name, description: name, inputSchema: { type: "object" } })) });
    else if (m.method === "tools/call") {
      const r = call(m.params.name, m.params.arguments ?? {});
      if (r === "rpc-error") process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "no such topic" } }) + "\n");
      else if (r) reply(r);
    } else if (m.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Unknown method" } }) + "\n");
  }
});
process.stdin.on("end", () => { log({ ended: "stdin" }); process.exit(0); });
