import type { Item } from "../../../../src/shared/protocol";
import { SketchView } from "./sketch";
import "./layout.css";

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
  p.boards.forEach((b, i) => {
    const figure = add("figure", "");
    add("figcaption", `Stock ${i + 1} · ${b.source === "buy" ? "Bought" : b.offcut ? "Offcut on hand" : "On hand"} · ${size(b)}`, figure);
    const drawing = add("div", "", figure); drawing.className = `layout-drawing layout-${p.mode}`;
    const view = new SketchView(drawing, { shapes: b.shapes }); views.push(view);
    add("p", `Blade ${p.blade} mm; trim ${b.trim} mm. Hatched pieces are left over.${p.mode === "lengths" ? " The bar is drawn deeper than it is so the marks can be read." : ""} Shape blanks from their drawing.`, figure);
    const controls = add("div", "", figure); controls.className = "layout-zoom";
    for (const [label, act] of [["Zoom in", () => view.zoomBy(1.6)], ["Zoom out", () => view.zoomBy(1 / 1.6)], ["Whole stock", () => view.zoomOut()]] as const) {
      const button = add("button", label, controls) as HTMLButtonElement;
      button.type = "button"; button.addEventListener("click", act);
    }
  });
  add("h3", "Left over");
  if (!p.offcuts.length) add("p", "No usable offcuts.");
  else {
    const list = add("ul", "");
    p.offcuts.forEach(o => add("li", `Stock ${o.board + 1} · ${size(o)}`, list));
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
