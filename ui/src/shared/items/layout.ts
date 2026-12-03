import type { Item } from "../../../../src/shared/protocol";
import { SketchView } from "./sketch";
import "./layout.css";

/** Stock numbers as runs: [2, 3, 4, 7] (from zero) is "3–5, 8". */
export function stockRuns(ns: number[]) {
  const out: string[] = [];
  for (let i = 0; i < ns.length; ) {
    let j = i;
    while (j + 1 < ns.length && ns[j + 1] === ns[j] + 1) j++;
    out.push(j > i ? `${ns[i] + 1}–${ns[j] + 1}` : String(ns[i] + 1));
    i = j + 1;
  }
  return out.join(", ");
}

export function layoutView(host: HTMLElement, item: Extract<Item, { kind: "layout" }>) {
  const p = item.payload, views: SketchView[] = [];
  const root = document.createElement("article"); root.className = "layout-card"; root.dataset.item = item.id;
  const add = (tag: string, text: string, parent: HTMLElement = root) => {
    const node = document.createElement(tag); node.textContent = text; parent.appendChild(node); return node;
  };
  const size = (s: { material: string; thickness: number; width: number; length: number }) => `${s.material} ${s.thickness} × ${s.width} × ${s.length} mm`;
  const buying = p.bought.map(s => `${s.count} × ${size(s)}`);
  add("h2", `${p.jobTitle}: ${p.aim}`);
  add("p", `${buying.length ? `Buy ${buying.join("; ")}` : "Nothing to buy"}; ${p.wastePercent.toFixed(1)}% left as offcuts, trims and blade waste; ${p.claim}.`).className = "layout-summary";
  add("h3", "Buy");
  if (!buying.length) add("p", "Nothing needs buying.");
  else { const list = add("ul", ""); buying.forEach(line => add("li", line, list)); }
  // Stock pieces cut exactly the same way (a big lattice has many) are drawn once, with all their numbers.
  const alike = new Map<string, number[]>();
  p.boards.forEach((b, i) => {
    const key = JSON.stringify([b.source, b.offcut, b.material, b.thickness, b.width, b.length, b.trim, b.shapes]);
    alike.set(key, [...(alike.get(key) ?? []), i]);
  });
  for (const numbers of alike.values()) {
    const b = p.boards[numbers[0]];
    const figure = add("figure", "");
    const which = numbers.length > 1 ? `Stock ${stockRuns(numbers)} · ${numbers.length} cut the same way` : `Stock ${numbers[0] + 1}`;
    add("figcaption", `${which} · ${b.source === "buy" ? "Bought" : b.offcut ? "Offcut on hand" : "On hand"} · ${size(b)}`, figure);
    const drawing = add("div", "", figure); drawing.className = `layout-drawing layout-${p.mode}`;
    const view = new SketchView(drawing, { shapes: b.shapes }); views.push(view);
    add("p", `Blade ${p.blade} mm; trim ${b.trim} mm. Hatched pieces are left over.${p.mode === "lengths" ? " The bar is drawn deeper than it is so the marks can be read." : ""} Shape blanks from their drawing.`, figure);
    const controls = add("div", "", figure); controls.className = "layout-zoom";
    for (const [label, act] of [["Zoom in", () => view.zoomBy(1.6)], ["Zoom out", () => view.zoomBy(1 / 1.6)], ["Whole stock", () => view.zoomOut()]] as const) {
      const button = add("button", label, controls) as HTMLButtonElement;
      button.type = "button"; button.addEventListener("click", act);
    }
  }
  add("h3", "Left over");
  if (!p.offcuts.length) add("p", "No usable offcuts.");
  else {
    // (alike offcuts one line: how many, the size, and the stock they come from)
    const same = new Map<string, { o: typeof p.offcuts[number]; boards: number[] }>();
    for (const o of p.offcuts) {
      const key = JSON.stringify([o.material, o.thickness, o.width, o.length]);
      const g = same.get(key) ?? { o, boards: [] }; g.boards.push(o.board); same.set(key, g);
    }
    const list = add("ul", "");
    for (const { o, boards } of same.values()) add("li", boards.length > 1 ? `Stock ${stockRuns([...new Set(boards)].sort((x, y) => x - y))} · ${boards.length} × ${size(o)}` : `Stock ${o.board + 1} · ${size(o)}`, list);
  }
  if (p.mode === "sheets") {
    const details = add("details", ""); add("summary", "Cutting order", details);
    const list = add("ol", "", details); p.order.forEach(line => add("li", line, list));
  }
  add("p", "Nothing changes the stock list until you say it was cut.").className = "layout-stock-note";
  host.appendChild(root);
  const observer = new MutationObserver(() => { if (!root.isConnected) destroy(); });
  observer.observe(document.body, { childList: true, subtree: true });
  const destroy = () => { observer.disconnect(); views.forEach(view => view.destroy()); root.remove(); };
  return destroy;
}
