import type { ConnectionsPayload, Kept, Level } from "../../../../src/connections/shape";
import "./connections.css";

type Row = { id: string; title: string; what: string; url: string; from: string; sign_in: string; held?: boolean; leave_off?: string[]; kept: Kept | null; waiting: boolean; message: string };
type State = { pc: boolean; connections: Row[]; bots: { id: string; name: string }[]; claude: { server: string; label: string; what: string; status: string; permission: { read: boolean; write: boolean } }[] };
const levels: [Level, string][] = [["off", "Off"], ["look", "Look only"], ["change", "Look and change"]];
const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; return e; };
const button = (text: string, action: () => void, disabled = false) => { const b = node("button", text); b.type = "button"; b.disabled = disabled; b.onclick = action; return b; };
function toggle(label: string, checked: boolean, action: () => void, disabled = false) {
  const b = button(label, action, disabled); b.setAttribute("role", "switch"); b.setAttribute("aria-checked", String(checked)); b.setAttribute("aria-label", label); b.className = "cn-switch";
  const mark = node("span", checked ? "On" : "Off"); mark.setAttribute("aria-hidden", "true"); b.replaceChildren(mark); return b;
}
export function connectionsView(host: HTMLElement, payload: ConnectionsPayload = {}) {
  let state: State | undefined, selected = payload.selected, closed = false, working = false, timer: ReturnType<typeof setTimeout> | undefined;
  const root = node("section"); root.className = "connections-page"; root.setAttribute("aria-label", "Connections");
  const heading = node("h2", "Connections"), label = node("label", "Search connections"), search = node("input");
  search.type = "search"; search.setAttribute("aria-label", "Search connections"); label.append(search);
  const message = node("p"); message.setAttribute("role", "status");
  const content = node("div"); root.append(heading, label, message, content); host.replaceChildren(root);
  const practice = payload.practice === true;
  const action = async (body: unknown) => {
    if (working || practice) return; working = true; message.textContent = "Saving your choice…";
    try {
      const r = await fetch("/api/connections", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const value = await r.json(); if (!r.ok) throw new Error(value.error ?? "The choice could not be saved.");
      state = value; message.textContent = ""; render();
    } catch (e) { message.textContent = e instanceof Error ? e.message : "The choice could not be saved."; }
    finally { working = false; }
  };
  const drawList = () => {
    label.hidden = false;
    const list = node("ul"); list.className = "cn-list";
    const query = search.value.toLowerCase().trim();
    for (const row of state!.connections.filter(e => `${e.title} ${e.what}`.toLowerCase().includes(query))) {
      const li = node("li"); if (row.held) li.className = "cn-held";
      const words = node("div"), title = button(row.title, () => { selected = row.id; render(); }); title.className = "cn-title";
      words.append(title, node("p", row.what));
      if (row.held) words.append(node("p", "Not offered: this service moves money or hires people"));
      if (row.waiting) words.append(node("p", "Waiting for you to sign in"), button("Cancel sign-in", () => void action({ action: "cancel", id: row.id }), !state!.pc || practice));
      else if (row.message) words.append(node("p", row.message));
      li.append(words);
      if (!row.held) li.append(toggle(`Switch ${row.title}`, !!row.kept && row.kept.level !== "off", () => void action(row.kept && row.kept.level !== "off" ? { action: "level", id: row.id, level: "off" } : { action: "connect", id: row.id }), practice || row.waiting || !state!.pc && (!row.kept || row.kept.level === "off")));
      list.append(li);
    }
    content.append(list);
    if (!list.childElementCount) content.append(node("p", "No connections match your search."));
    const claude = node("section"); claude.className = "cn-claude"; claude.append(node("h3", "From your Claude account"));
    for (const c of state!.claude) {
      const line = node("div"); line.append(node("h4", c.label), node("p", `${c.what}. ${c.status}.`));
      for (const field of ["read", "write"] as const) {
        const l = node("label", field === "read" ? "Read " : "Write ");
        l.append(toggle(`${c.label} ${field === "read" ? "Read" : "Write"}`, c.permission[field], () => void action({ action: "claude", server: c.server, read: field === "read" ? !c.permission.read : c.permission.read, write: field === "write" ? !c.permission.write : !c.permission.read ? c.permission.write : false }), !state!.pc || practice));
        line.append(l);
      }
      claude.append(line);
    }
    content.append(claude);
  };
  const drawDetails = (row: Row) => {
    label.hidden = true;
    content.append(button("Back to connections", () => { selected = undefined; render(); }), node("h3", row.title), node("p", row.what));
    const where = node("dl"); where.append(node("dt", "Tool address"), node("dd", row.url), node("dt", "Service's own page"), node("dd", row.from)); content.append(where);
    if (row.held) { content.append(node("p", "Not offered: this service moves money or hires people")); return; }
    if (row.message) content.append(node("p", row.message));
    if (row.waiting) { content.append(node("p", "Waiting for you to sign in"), button("Cancel sign-in", () => void action({ action: "cancel", id: row.id }), !state!.pc || practice)); return; }
    if (!row.kept) { content.append(button("Connect", () => void action({ action: "connect", id: row.id }), !state!.pc || practice)); return; }
    const k = row.kept;
    const level = node("fieldset"); level.append(node("legend", "Level"));
    for (const [value, title] of levels) {
      const l = node("label", title), radio = node("input"); radio.type = "radio"; radio.name = `cn-level-${row.id}`; radio.value = value; radio.checked = k.level === value;
      radio.disabled = practice || !state!.pc && levels.findIndex(x => x[0] === value) > levels.findIndex(x => x[0] === k.level);
      radio.onchange = () => void action({ action: "level", id: row.id, level: value }); l.prepend(radio); level.append(l);
    }
    content.append(level, node("p", "Every change waits for your tap on its exact tool and input."));
    const bots = node("fieldset"); bots.append(node("legend", "Which bots may use it"));
    for (const bot of state!.bots) {
      const l = node("label", bot.name), box = node("input"); box.type = "checkbox"; box.checked = k.bots.includes(bot.id); box.disabled = !state!.pc || practice;
      box.onchange = () => void action({ action: "choose", id: row.id, bots: box.checked ? [...k.bots, bot.id] : k.bots.filter(id => id !== bot.id), enabled: k.enabled }); l.prepend(box); bots.append(l);
    }
    content.append(bots, node("p", "Tool words below are quoted outside information."));
    for (const [look, title] of [[true, "Looks"], [false, "Changes"]] as const) {
      const section = node("section"); section.append(node("h4", title));
      for (const t of k.tools.filter(t => t.look === look)) {
        const quote = node("blockquote"); quote.append(node("strong", t.name), node("p", t.description));
        const shape = node("details"); shape.append(node("summary", "Input shape"), node("pre", JSON.stringify(t.inputSchema, null, 2))); quote.append(shape);
        if (row.leave_off?.includes(t.name)) {
          const l = node("label", "Left off unless you choose it "); l.append(toggle(`Allow ${t.name}`, k.enabled.includes(t.name), () => void action({ action: "choose", id: row.id, bots: k.bots, enabled: k.enabled.includes(t.name) ? k.enabled.filter(n => n !== t.name) : [...k.enabled, t.name] }), !state!.pc || practice)); quote.append(l);
        }
        section.append(quote);
      }
      content.append(section);
    }
    const actions = node("div"); actions.className = "cn-actions";
    actions.append(button("Check again", () => void action({ action: "check", id: row.id }), !state!.pc || practice), button("Disconnect", () => void action({ action: "disconnect", id: row.id }), !state!.pc || practice));
    content.append(actions, node("p", "Disconnect forgets the sign-in on this PC. Fully remove access on the service's own site."));
  };
  function render() {
    if (!state || closed) return;
    content.replaceChildren();
    if (practice) message.textContent = "Test turn: choices are shown, nothing can be saved here.";
    const row = state.connections.find(e => e.id === selected);
    if (row) drawDetails(row); else drawList();
    if (!state.pc) content.append(node("p", "Connect, raise a level and choose bots on the PC. You can switch off or lower a level here."));
  }
  async function load() {
    if (!host.isConnected) { closed = true; return; }
    try {
      const r = await fetch("/api/connections"); if (!r.ok) throw new Error();
      const next: State = await r.json();
      if (closed) return;
      const changed = JSON.stringify(next) !== JSON.stringify(state); state = next;
      if (changed) { message.textContent = ""; render(); }
    } catch { if (!closed) { message.textContent = "Connections could not be opened. Check the app is connected and try again."; if (!content.childElementCount) content.append(button("Try again", () => void load())); } }
    if (!closed) timer = setTimeout(load, state?.connections.some(e => e.waiting) ? 1500 : 15_000);
  }
  search.oninput = render; void load();
  return () => { closed = true; clearTimeout(timer); root.remove(); };
}
