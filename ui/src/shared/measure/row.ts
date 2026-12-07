// The phone's Health home gains a Measurements row: a compact page to type a session of tape figures (the four
// common sites first, the rest under More sites), and each site's latest with the app's own sentence. The figures and
// words come from the PC; the tape's own spread is said once, small.
import { addHealthRow, rowStatus } from "../items/health";
import { body } from "../training/api";
import { MEASURES, fmt, type MeasureScreen } from "../../../../src/body/measure-words";
import "./measure.css";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => { const n = document.createElement(tag); n.textContent = text; if (cls) n.className = cls; return n; };
const COMMON = ["waist", "chest", "hips", "neck"];

/** The entry page in place of the Health home, with the way back. */
export function measurePage(root: HTMLElement, back: () => void) {
  const page = el("div", "", "measure-page");
  const said = el("p", "", "measure-said"); said.setAttribute("role", "status");
  const inputs = new Map<string, HTMLInputElement>();
  const form = el("form", "", "measure-form"); form.setAttribute("aria-label", "Add measurements");
  const field = (key: string) => {
    const m = MEASURES.find(x => x.key === key)!;
    const label = el("label", "", "measure-field"); label.append(el("span", m.name));
    const input = el("input"); input.inputMode = "decimal"; input.setAttribute("aria-label", `${m.name} in ${m.unit === "%" ? "per cent" : m.unit}`);
    inputs.set(key, input);
    label.append(input, el("small", m.unit));
    return label;
  };
  for (const k of COMMON) form.append(field(k));
  const more = el("details", "", "measure-more"); more.append(el("summary", "More sites"));
  for (const m of MEASURES) if (!COMMON.includes(m.key) && m.unit === "cm") more.append(field(m.key));
  form.append(more);
  const save = el("button", "Save", "measure-save"); save.type = "submit";
  form.append(save, said);
  const list = el("div", "", "measure-lines");
  const note = el("p", "", "measure-note");
  const draw = (s: MeasureScreen) => {
    list.replaceChildren();
    for (const [key, input] of inputs) {
      const l = s.lines.find(x => x.key === key), last = l && [l.tape.at(-1), l.scan.at(-1)].filter(Boolean).sort((a, b) => a!.day.localeCompare(b!.day)).at(-1);
      input.placeholder = last ? String(last.value) : "cm";
    }
    for (const l of s.lines) if (l.words) list.append(el("p", l.words, "measure-line"));
    note.textContent = s.note;
  };
  form.onsubmit = async e => {
    e.preventDefault();
    const items: { site: string; value: number }[] = [];
    for (const [key, input] of inputs) {
      const raw = input.value.trim().replace(",", ".");
      if (!raw) continue;
      const value = Number(raw);
      if (!Number.isFinite(value)) { said.textContent = "Type each figure as a number, like 86.5."; return; }
      items.push({ site: key, value });
    }
    if (!items.length) { said.textContent = "Type at least one measurement."; return; }
    save.disabled = true;
    try {
      const r = await body<{ words: string; screen: MeasureScreen }>("/measurements", "POST", { items });
      for (const input of inputs.values()) input.value = "";
      said.textContent = `Saved. ${r.words}`; draw(r.screen);
    } catch (err) { said.textContent = (err as Error).message; }
    finally { save.disabled = false; }
  };
  const backButton = el("button", "Back to Health", "health-back"); backButton.type = "button"; backButton.onclick = back;
  root.replaceChildren(backButton);
  page.append(el("h1", "Measurements"), form, list, note);
  root.append(page);
  backButton.focus();
  void body<MeasureScreen>("/measurements").then(draw).catch(err => { said.textContent = (err as Error).message; });
}

// After Log weight (20), before Checks (30).
addHealthRow({ key: "measure", order: 22, draw: (host, ctx) => {
  const b = el("button", "", "health-row"); b.type = "button";
  b.append(el("b", "Measurements"), el("small", "Tape figures: waist, chest, hips and more."));
  const tape = ctx.today.parts.measure;
  if (tape) rowStatus(b, "today");
  b.onclick = () => measurePage(host.closest<HTMLElement>(".body-card.health") ?? host, ctx.refresh);
  host.append(b);
  if (ctx.open === "measure") b.click();
  void body<MeasureScreen>("/measurements").then(s => {
    const waist = s.lines.find(l => l.key === "waist"), last = waist && [waist.tape.at(-1), waist.scan.at(-1)].filter(Boolean).sort((a, c) => a!.day.localeCompare(c!.day)).at(-1);
    if (last && !tape && host.isConnected) rowStatus(b, `Waist ${fmt(last.value, "cm")}`);
  }).catch(() => undefined);
} });
