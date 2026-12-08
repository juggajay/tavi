// A made-up Cua Driver for the second hands' tests: a small Node program speaking MCP as JSON lines on its standard
// input and output, with scripted answers from made-up windows, made-up trees (one with a password box), made-up browser
// tabs and a made-up picture. It never looks at, lists or touches anything real. Some targets are scripted to fail: a
// window whose program hangs (never answers), one whose program crashes this process, and a zoom the driver refuses.
//
// Its tool list is a real one: FAKE_CUA_VERSION "0.62.1" or "0.73.2" (the default) picks which, from
// pc-hands-cua-lists.json (each tool's name and argument names, cut from the real driver's tools/list with Tavi's
// environment). Like the real one it refuses an argument its tool does not have. As 0.73.2 may, that version writes the
// window ids of Tavi's own windows as strings, and an action can answer that it did not take (committed).
//
// Everything it is asked is written, one JSON line each, to the file named by FAKE_CUA_LOG. Like the real one, it ends
// when its standard input closes.
import { appendFileSync, readFileSync } from "node:fs";

const LOG = process.env.FAKE_CUA_LOG;
const log = (o) => { if (LOG) appendFileSync(LOG, JSON.stringify(o) + "\n"); };
log({ started: process.pid, argv: process.argv.slice(2), env: Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(DO_NOT_TRACK|CUA_|HOME$)/.test(k))) });

const VERSION = process.env.FAKE_CUA_VERSION ?? "0.73.2";
const LISTS = JSON.parse(readFileSync(new URL("./pc-hands-cua-lists.json", import.meta.url), "utf8"));
const TOOLS = LISTS[VERSION];
if (!TOOLS) { log({ error: `no list for ${VERSION}` }); process.exit(4); }
const NEW = VERSION !== "0.62.1";

// A real 1x1 PNG.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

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
/** 0.73.2 may write a window id as a string: here, Tavi's own two. */
const shownId = (id) => (NEW && (id === 3001 || id === 4001) ? String(id) : id);
const TREES = {
  1001: '- [0] Window "Untitled - Notepad"\n  - [1] Document "Text editor" [actions=[set_value]]\n  - [2] Button "Save" [actions=[invoke]]',
  2001: '- [0] Window "Inbox - Mail"\n  - [1] Edit "To" [actions=[set_value]]\n  - [2] Edit "Subject" [actions=[set_value]]\n  - [3] Button "Send" [actions=[invoke]]',
  5001: '- [0] Window "Sign in"\n  - [1] Edit "User name" [actions=[set_value]]\n  - [2] Edit "Password" [password actions=[set_value]]\n  - [3] Button "Sign in" [actions=[invoke]]',
  6001: '- [0] Window "Slow app"\n  - [1] Button "Wait" [actions=[invoke]]',
  7001: '- [0] Window "Fragile app"\n  - [1] Button "Break" [actions=[invoke]]',
  8001: '- [0] Window "Big app"\n  - [1] Edit "Notes" [actions=[set_value]]',
};
/** Where each browser tab is. A navigation to redirect.example ends on Tavi's own page, as a redirect could. */
const TABS = { "tab-1": "https://example.com/", "tab-2": "http://127.0.0.1:3100/", "tab-3": "https://example.org/" };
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
  const unknown = Object.keys(a).filter((k) => !TOOLS[name].includes(k));
  if (unknown.length) return { content: [text(`${name}: unknown field ${unknown.join(", ")}`)], isError: true };
  const w = windowOf(a);
  if (w === 6001) return null; // hangs: never answers
  if (w === 7001) { log({ crashed: true }); process.exit(3); }
  switch (name) {
    case "list_windows": {
      const list = WINDOWS.filter((x) => (a.app ? x.app_name.toLowerCase().includes(String(a.app).toLowerCase()) : true) && (a.pid ? x.pid === a.pid : true))
        .map((x) => ({ ...x, window_id: shownId(x.window_id), ...(NEW ? { kind: "normal" } : {}) }));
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
      return { content, structuredContent: { pid: a.pid, window_id: NEW ? String(a.window_id) : a.window_id, window_title: title, snapshot_id: id, tree_markdown: tree, elements_complete: !truncated, truncated }, isError: false };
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
    case "get_browser_state": {
      if (a.window_id !== undefined) {
        const tabs = [{ tab_id: "tab-1", url: TABS["tab-1"], title: "Example" }, { tab_id: "tab-2", url: TABS["tab-2"], title: "Tavi" }];
        return { content: [text("bound: target t1, tabs tab-1, tab-2")], structuredContent: { target_id: "t1", tabs }, isError: false };
      }
      const pic = a.include_screenshot ? [image()] : [];
      if (a.include_snapshot === false) return { content: [text("picture only"), ...pic], structuredContent: { tab_id: a.tab_id, url: TABS[a.tab_id] }, isError: false };
      return { content: [text(`page ${TABS[a.tab_id]}\n- p1:1 textbox "Email"\n- p1:2 textbox "Password" (password)\n- p1:3 link "Admin" http://127.0.0.1:3100/admin`), ...pic],
        structuredContent: { tab_id: a.tab_id, url: TABS[a.tab_id], title: TABS[a.tab_id].includes("3100") ? "Tavi" : "Page",
          refs: [{ ref: "p1:1", role: "textbox", name: "Email" }, { ref: "p1:2", role: "textbox", name: "Password", input_type: "password" }, { ref: "p1:3", role: "link", name: "Admin", url: "http://127.0.0.1:3100/admin" }] }, isError: false };
    }
    case "browser_navigate":
      TABS[a.tab_id] = /redirect\.example/.test(a.url) ? "http://127.0.0.1:3077/" : a.url;
      return { content: [text(`navigated ${a.tab_id}`)], structuredContent: { effect: "confirmed" }, isError: false };
    case "run_steps": return { content: [text(`${a.steps.length} steps ok`)], isError: false };
    case "click":
      if (a.x === 77) return { content: [text("click: posted; no change seen")], structuredContent: { effect: "unverifiable", ...(NEW ? { committed: "not_committed" } : {}) }, isError: false };
    // falls through
    default:
      return { content: [text(`${name}: done`)], structuredContent: { effect: "confirmed", route: "accessibility", ...(NEW ? { committed: "committed" } : {}) }, isError: false };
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
    if (m.method === "initialize") reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: process.env.FAKE_CUA_NAME ?? "cua-driver", version: VERSION } });
    else if (m.method === "tools/list") reply({ tools: Object.entries(TOOLS).filter(([n]) => n !== process.env.FAKE_CUA_WITHOUT)
      .map(([name, args]) => ({ name, description: name, inputSchema: { type: "object", additionalProperties: false, properties: Object.fromEntries(args.map((k) => [k, {}])) } })) });
    else if (m.method === "tools/call") {
      const name = m.params.name;
      const r = TOOLS[name] ? call(name, m.params.arguments ?? {}) : { content: [text(`Unknown tool ${name}`)], isError: true };
      if (r === "rpc-error") process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "no such topic" } }) + "\n");
      else if (r) reply(r);
    } else if (m.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Unknown method" } }) + "\n");
  }
});
process.stdin.on("end", () => { log({ ended: "stdin" }); process.exit(0); });
