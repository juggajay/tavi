// What the second set of hands has seen, kept per access: his windows (and which are Tavi's own), each read of a
// window's tree (which rows are password boxes), and the browser tabs and page fields it was shown (which tabs a read
// showed on a page that is not Tavi's, since they were last sent somewhere). The refusals are decided from this, before
// anything reaches the driver.
import { hostname } from "node:os";
import type { TurnCtx } from "../../../brain/turn.js";
import { PORTS } from "../../contract.js";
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
// ---------------- Tavi's own addresses ----------------
// A local copy of the rules of the shared "is this Tavi's own address" helper being added at src/hq/pc/own.ts on another
// branch: swap this for that one at the merge.

/** A host as written in an address: lower case, no brackets, no trailing dots, an IPv4-mapped IPv6 address as its IPv4. */
export function hostKey(host: string): string {
  let h = host.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  const dotted = /^(?:0{0,4}:){0,5}:?ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(h);
  const hex = /^(?:0{0,4}:){0,5}:?ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
  if (dotted) h = dotted[1];
  else if (hex) { const a = parseInt(hex[1], 16), b = parseInt(hex[2], 16); h = `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`; }
  return h;
}
/** Tavi's ports: the gateway's real one (read now), the toolbox, the guard, the app's own HQ and its sign-in return. */
function taviPorts(): Set<string> {
  return new Set([String(Number(process.env.PORT ?? 3077)), String(PORTS.toolbox), String(PORTS.guard), String(PORTS.hq), "3107"]);
}
/** This PC itself, or the tailnet it reaches Tavi by: loopback, Tailscale's addresses and names, this PC's own name. */
function ownHost(h: string): boolean {
  if (h === "localhost" || h.endsWith(".localhost") || h === "::1" || h === "::" || /^(127|0)\.\d+\.\d+\.\d+$/.test(h)) return true;
  const v4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h);
  if (v4 && Number(v4[1]) === 100 && Number(v4[2]) >= 64 && Number(v4[2]) <= 127) return true; // Tailscale 100.64.0.0/10
  if (/^fd7a:115c:a1e0:/.test(h)) return true; // Tailscale fd7a:115c:a1e0::/48
  if (h.endsWith(".ts.net")) return true; // Tailscale's names, this PC's among them (the phone reaches Tavi that way)
  const me = hostKey(hostname());
  return !!me && (h === me || h === `${me}.local`);
}
/** An address of Tavi's own: on this PC or its tailnet, or on one of Tavi's ports. */
export function isTaviAddress(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return false; }
  if (!/^(https?|wss?):$/.test(u.protocol)) return false;
  return ownHost(hostKey(u.hostname)) || (u.port !== "" && taviPorts().has(u.port));
}
/** A page of Tavi's own: at one of its addresses, or with its name as the page's title. */
export function isTaviPage(url: string, title: string): boolean {
  return isTaviAddress(url) || taviTitle.test(title);
}

// ---------------- reading the driver's answers ----------------

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** A window id: a number, or (from 0.73) the same number written as a string. */
const idOf = (v: unknown) => num(v) ?? (typeof v === "string" && /^\d{1,15}$/.test(v) ? Number(v) : null);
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
  /** Tabs a read showed on Tavi's own page; tabs a read showed on another page, since they were last sent somewhere. */
  taviTabs = new Set<string>();
  checkedTabs = new Set<string>();
  passwordRefs = new Set<string>();
  refLabels = new Map<string, string>();

  /** pcx_list_windows, or the check made before an action. */
  learnWindows(result: Record<string, unknown>) {
    const list = structured(result).windows;
    if (!Array.isArray(list)) return;
    this.windows.clear();
    for (const raw of list.slice(0, 500)) {
      if (!obj(raw)) continue;
      const id = idOf(raw.window_id), pid = num(raw.pid);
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
      const pid = num(o.pid) ?? asked?.pid ?? -1, windowId = idOf(o.window_id) ?? asked?.window_id ?? -1;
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

  /**
   * A browser's state: which tabs show Tavi's own page and which a page that is not (only by an address given for that
   * tab, never by links in a page), password fields, and the names of fields for the record. read: the tab this was a
   * read of, whose own address may be given without its id.
   */
  learnBrowser(result: Record<string, unknown>, read?: string) {
    const top = structured(result);
    const mark = (tab: string, url: string, title: string) => {
      if (isTaviPage(url, title)) { this.taviTabs.add(tab); this.checkedTabs.delete(tab); }
      else if (url) { this.taviTabs.delete(tab); this.checkedTabs.add(tab); }
    };
    if (read) for (const o of [top, top.tab, top.page]) if (obj(o) && (o.tab_id === undefined || o.tab_id === read)) {
      const url = str(o.url, 2000) || str(o.current_url, 2000) || str(o.page_url, 2000);
      if (url || str(o.title)) mark(read, url, str(o.title));
    }
    for (const o of objects(top)) {
      const tab = str(o.tab_id, 120);
      if (tab && (typeof o.url === "string" || typeof o.title === "string")) mark(tab, str(o.url, 2000), str(o.title));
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
  /** May the hands act in this tab? Only one a read showed on a page that is not Tavi's, and not sent anywhere since. */
  tabCheck(tab: string): "tavi" | "unchecked" | null {
    return this.taviTabs.has(tab) ? "tavi" : this.checkedTabs.has(tab) ? null : "unchecked";
  }
  /** The tab is being sent somewhere: unchecked until a fresh read shows where it went. */
  sent(tab: string) { this.checkedTabs.delete(tab); }
}

function toArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}
