// What the second set of hands has seen, kept per access: his windows (and which are Tavi's own), each read of a
// window's tree (which rows are password boxes), the last picture of the screen, and the browser tabs and page fields
// it was shown. The refusals are decided from this, before anything reaches the driver.
import type { TurnCtx } from "../../../brain/turn.js";
import { TAVI_WINDOWS } from "../hands/session.js";
import * as W from "./words.js";

export type Win = { id: number; pid: number; app: string; title: string; x: number; y: number; w: number; h: number; onScreen: boolean; minimized: boolean; z: number | null; tavi: boolean };
export type Row = { index: number; role: string; label: string; password: boolean };
export type Snap = { id: string; pid: number; windowId: number; title: string; ctx: TurnCtx; complete: boolean; rows: Map<number, Row> };

// ---------------- Tavi's own windows: track C's rule, applied to how the driver names programs ----------------

/** The driver may name a program by its file ("chrome", "Tavi.exe") or as Windows shows it ("Google Chrome"). */
const SHOWN_AS: Record<string, string> = { "google chrome": "chrome", "microsoft edge": "msedge", "mozilla firefox": "firefox", "brave browser": "brave", "internet explorer": "iexplore" };
const taviTitle = new RegExp(TAVI_WINDOWS.title, "i");
export function programKey(app: string): string {
  const a = app.trim().toLowerCase().replace(/\.exe$/, "");
  return SHOWN_AS[a] ?? a;
}
/** Tavi's own window: its desktop program, or a browser showing a page called Tavi (TAVI_WINDOWS, shared with the helper). */
export function isTaviWindow(app: string, title: string): boolean {
  const p = programKey(app);
  if (TAVI_WINDOWS.programs.includes(p)) return true;
  const browser = TAVI_WINDOWS.browsers.includes(p) || TAVI_WINDOWS.browsers.some((b) => b.length > 3 && p.split(/[^a-z]+/).includes(b));
  return browser && taviTitle.test(title);
}
/** A page of Tavi's own: on this PC's own address, or on one of Tavi's ports. */
export function isTaviPage(url: string, title: string): boolean {
  let u: URL | null = null;
  try { u = new URL(url); } catch { /* not an address */ }
  if (u && /^https?:$/.test(u.protocol)) {
    const h = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (h === "localhost" || h.endsWith(".localhost") || h === "::1" || h === "0.0.0.0" || /^127\./.test(h) || ["3090", "3091", "3100"].includes(u.port)) return true;
  }
  return taviTitle.test(title);
}

// ---------------- reading the driver's answers ----------------

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown, max = 300) => (typeof v === "string" ? v.slice(0, max) : "");
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const structured = (result: Record<string, unknown>): Record<string, unknown> => (obj(result.structuredContent) ? result.structuredContent : {});
export function textOf(result: Record<string, unknown>): string {
  const parts = Array.isArray(result.content) ? result.content : [];
  return parts.filter((p): p is { type: "text"; text: string } => obj(p) && p.type === "text" && typeof p.text === "string").map((p) => p.text).join("\n");
}
/** Every object inside a value (depth-limited), for answers whose exact shape is not fixed. */
function* objects(v: unknown, depth = 0): Generator<Record<string, unknown>> {
  if (depth > 8) return;
  if (Array.isArray(v)) { for (const x of v.slice(0, 2000)) yield* objects(x, depth + 1); return; }
  if (!obj(v)) return;
  yield v;
  for (const x of Object.values(v)) if (x && typeof x === "object") yield* objects(x, depth + 1);
}

/** A row of a window's tree: `- [12] Edit "Password" [password actions=[set_value]]`. */
const ROW = /^\s*(?:[-+~*]\s*)*\[(\d+)\]\s+([^\s"[]+)(?:\s+"((?:[^"\\]|\\.)*)")?(.*)$/;
export function parseRow(line: string): Row | null {
  const m = ROW.exec(line);
  if (!m) return null;
  return { index: Number(m[1]), role: m[2], label: (m[3] ?? "").replace(/\\(.)/g, "$1"), password: /\[password[\s\]]/i.test(m[4] ?? "") };
}

export class Know {
  windows = new Map<number, Win>();
  snaps = new Map<string, Snap>();
  /** The newest read of each window. */
  latest = new Map<number, string>();
  /** The last picture of the whole screen: its size, and the real screen's. */
  desktop: { sw: number; sh: number; ow: number; oh: number } | null = null;
  taviTabs = new Set<string>();
  passwordRefs = new Set<string>();
  refLabels = new Map<string, string>();

  /** pcx_list_windows, or the check made before an action. */
  learnWindows(result: Record<string, unknown>) {
    const list = structured(result).windows;
    if (!Array.isArray(list)) return;
    this.windows.clear();
    for (const raw of list.slice(0, 500)) {
      if (!obj(raw)) continue;
      const id = num(raw.window_id), pid = num(raw.pid);
      if (id === null) continue;
      const b = obj(raw.bounds) ? raw.bounds : {};
      const app = str(raw.app_name, 120), title = str(raw.title);
      this.windows.set(id, { id, pid: pid ?? -1, app, title, x: num(b.x) ?? 0, y: num(b.y) ?? 0, w: num(b.width) ?? 0, h: num(b.height) ?? 0,
        onScreen: raw.is_on_screen !== false, minimized: raw.minimized === true, z: num(raw.z_index), tavi: isTaviWindow(app, title) });
    }
  }
  taviLines(): string {
    const t = [...this.windows.values()].filter((w) => w.tavi);
    return t.length ? `Tavi's own windows, hands off: ${t.map((w) => `${w.id} ${W.titleWords(w.title)}`).join("; ")}.` : "";
  }
  title(windowId: number | null | undefined): string {
    if (windowId == null) return "a window";
    const w = this.windows.get(windowId);
    if (w) return W.titleWords(w.title);
    for (const s of this.snaps.values()) if (s.windowId === windowId && s.title) return W.titleWords(s.title);
    return "a window";
  }
  titleOfPid(pid: number | null | undefined): string {
    const w = [...this.windows.values()].find((x) => x.pid === pid && !x.minimized) ?? [...this.windows.values()].find((x) => x.pid === pid);
    return w ? W.titleWords(w.title) : "a window";
  }

  /** A read of a window's tree (pcx_get_window_state, or run_steps' observe): which rows are password boxes. */
  learnSnapshots(ctx: TurnCtx, result: Record<string, unknown>, asked?: { pid?: number; window_id?: number; since?: string }) {
    const top = structured(result), text = textOf(result);
    for (const o of objects(top)) {
      const id = str(o.snapshot_id, 80);
      if (!id) continue;
      const diff = typeof o.tree_diff === "string" ? o.tree_diff : "";
      const full = typeof o.tree_markdown === "string" ? o.tree_markdown : o === top && !diff && /^\s*-?\s*\[\d+\]/m.test(text) ? text : "";
      // A picture-only read keeps the rows it had: nothing to learn.
      if (!full && !diff && !Array.isArray(o.elements)) continue;
      const pid = num(o.pid) ?? asked?.pid ?? -1, windowId = num(o.window_id) ?? asked?.window_id ?? -1;
      const sinceId = str(o.since, 80) || asked?.since || "";
      const base = sinceId ? this.snaps.get(sinceId === "latest" ? this.latest.get(windowId) ?? "" : sinceId) : undefined;
      const rows = new Map<number, Row>();
      let complete = o.elements_complete !== false && o.truncated !== true;
      if (full) {
        for (const line of full.split("\n")) { const r = parseRow(line); if (r) rows.set(r.index, r); }
      } else if (diff) {
        // Only what changed since an earlier read: start from that read, if these hands saw it, then apply the changes.
        if (base && base.windowId === windowId) { for (const [k, v] of base.rows) rows.set(k, v); if (!base.complete) complete = false; }
        else complete = false;
        for (const line of diff.split("\n")) {
          if (/^\s*reindexed\b/i.test(line)) { complete = false; continue; }
          const mark = /^\s*([+~-])\s*/.exec(line);
          const r = mark ? parseRow(line.slice(mark[0].length)) : null;
          if (!mark || !r) continue;
          if (mark[1] === "-") rows.delete(r.index); else rows.set(r.index, r);
        }
      }
      // The structured list, when the read asked for it, says the same per row.
      if (Array.isArray(o.elements)) for (const e of o.elements.slice(0, 20_000)) {
        if (!obj(e)) continue;
        const index = num(e.element_index);
        if (index === null) continue;
        const had = rows.get(index);
        rows.set(index, { index, role: str(e.role, 60) || had?.role || "", label: str(e.label, 200) || had?.label || "", password: e.is_password === true || had?.password === true });
      }
      const title = str(o.window_title) || this.windows.get(windowId)?.title || "";
      this.snaps.set(id, { id, pid, windowId, title, ctx, complete, rows });
      if (windowId >= 0) this.latest.set(windowId, id);
      for (const old of toArray(o.invalidated_snapshot_ids)) this.snaps.delete(old);
    }
    while (this.snaps.size > 200) this.snaps.delete(this.snaps.keys().next().value!);
  }

  /** The element behind a token, if it came from a read these hands were given. */
  token(token: string): { snap: Snap; row: Row | null } | null {
    const m = /^(s[0-9a-f]{8}):(\d+)$/.exec(token);
    const snap = m ? this.snaps.get(m[1]) : undefined;
    return snap ? { snap, row: snap.rows.get(Number(m![2])) ?? null } : null;
  }

  /** May text go there? A row known not to be a password box; or a window whose whole read in this request shows none. */
  typing(ctx: TurnCtx, t: { element_token?: string; windowId?: number | null }): "ok" | "password" | "unsure" {
    if (t.element_token) {
      const k = this.token(t.element_token);
      if (!k || !k.row) return "unsure";
      if (k.row.password) return "password";
      return k.snap.ctx === ctx ? "ok" : "unsure";
    }
    if (t.windowId == null) return "unsure";
    const snap = this.snaps.get(this.latest.get(t.windowId) ?? "");
    if (!snap || snap.ctx !== ctx) return "unsure";
    if ([...snap.rows.values()].some((r) => r.password)) return "unsure";
    return snap.complete ? "ok" : "unsure";
  }

  /** pcx_get_desktop_state: the picture's size and the real screen's, to place a point on his windows. */
  learnDesktop(result: Record<string, unknown>) {
    const s = structured(result);
    const sw = num(s.screenshot_width), sh = num(s.screenshot_height);
    const ow = num(s.screenshot_original_width) ?? num(s.screen_width), oh = num(s.screenshot_original_height) ?? num(s.screen_height);
    if (sw && sh && ow && oh) this.desktop = { sw, sh, ow, oh };
  }

  /** Which window is under a point of the last screen picture: Tavi's own refuses, and so does not knowing the order. */
  pointCheck(x: number, y: number): string | null {
    if (!this.desktop) return W.LOOK_FIRST;
    const rx = (x * this.desktop.ow) / this.desktop.sw, ry = (y * this.desktop.oh) / this.desktop.sh;
    const under = [...this.windows.values()].filter((w) => w.onScreen && !w.minimized && rx >= w.x && ry >= w.y && rx < w.x + w.w && ry < w.y + w.h);
    if (!under.some((w) => w.tavi)) return null;
    if (under.some((w) => w.z === null)) return W.TAVI_AT;
    const top = under.reduce((a, b) => ((b.z as number) > (a.z as number) ? b : a));
    return top.tavi ? W.TAVI_AT : null;
  }
  /** The window in front, for keys sent to "the window in front". */
  frontCheck(): string | null {
    const shown = [...this.windows.values()].filter((w) => w.onScreen && !w.minimized);
    if (!shown.length || shown.some((w) => w.z === null)) return W.FRONT_UNKNOWN;
    const top = shown.reduce((a, b) => ((b.z as number) > (a.z as number) ? b : a));
    return top.tavi ? W.TAVI : null;
  }

  /** A target named by pid and window id (both, either, or neither). */
  windowCheck(pid: number | undefined, windowId: number | undefined): string | null {
    if (windowId !== undefined) {
      const w = this.windows.get(windowId);
      if (!w) return W.UNKNOWN_WINDOW;
      if (pid !== undefined && w.pid !== pid) return W.NOT_THAT_PROGRAM;
      return w.tavi ? W.TAVI : null;
    }
    if (pid !== undefined) {
      const mine = [...this.windows.values()].filter((w) => w.pid === pid);
      if (mine.some((w) => w.tavi)) return mine.every((w) => w.tavi) ? W.TAVI : W.TAVI_PROGRAM;
    }
    return null;
  }
  /** A target named by its program or by words of its title (run_steps): refused if any window it could mean is Tavi's. */
  namedCheck(app: string | undefined, window: string | undefined): string | null {
    if (!app && !window) return null;
    const a = app?.toLowerCase(), t = window?.toLowerCase();
    const could = [...this.windows.values()].filter((w) => (!a || w.app.toLowerCase().includes(a) || programKey(w.app) === programKey(a)) && (!t || w.title.toLowerCase().includes(t)));
    if (a && TAVI_WINDOWS.programs.includes(programKey(a))) return W.TAVI;
    if (t && taviTitle.test(t)) return W.TAVI_NAMED;
    return could.some((w) => w.tavi) ? W.TAVI_NAMED : null;
  }

  /** A browser's state: tabs showing Tavi's own pages, password fields, and the names of fields for the record. */
  learnBrowser(result: Record<string, unknown>) {
    for (const o of objects(structured(result))) {
      const tab = str(o.tab_id, 120);
      if (tab && isTaviPage(str(o.url, 2000), str(o.title))) this.taviTabs.add(tab);
      const ref = str(o.ref, 120);
      if (ref) {
        const label = str(o.name, 200) || str(o.label, 200);
        if (label) this.refLabels.set(ref, label);
        if (Object.entries(o).some(([k, v]) => k !== "ref" && typeof v === "string" && /password/i.test(v) && /type|kind|role|autocomplete|input/i.test(k))) this.passwordRefs.add(ref);
      }
    }
    for (const line of textOf(result).split("\n")) {
      if (!/password/i.test(line)) continue;
      for (const m of line.matchAll(/\bp[0-9a-z]+:\d+\b/gi)) this.passwordRefs.add(m[0]);
    }
    while (this.refLabels.size > 5000) this.refLabels.delete(this.refLabels.keys().next().value!);
  }
}

function toArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}
