import type { Item, ScreenPick } from "../../../src/shared/protocol.js";

export type PickChange = (pick: ScreenPick | null, target?: HTMLElement, release?: () => void) => void;

/** One pick survives until its question has an answer. Older answers cannot clear a newer pick. */
export function createPicks(changed: () => void) {
  let pick: ScreenPick | undefined, target: HTMLElement | undefined, release: (() => void) | undefined;
  let version = 0;
  const questions = new Map<string, number>();
  function clear() {
    const had = !!pick;
    target?.classList.remove("owner-pick"); release?.();
    pick = undefined; target = undefined; release = undefined; version++;
    if (had) changed();
  }
  const choose: PickChange = (next, element, remove) => {
    const same = !!next && JSON.stringify(next) === JSON.stringify(pick);
    clear();
    if (!next || same) { remove?.(); return; }
    pick = { ...next, text: next.text.slice(0, 300), where: next.where.slice(0, 300) };
    target = element; release = remove;
    target?.classList.add("owner-pick");
    target?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    changed();
  };
  return {
    choose, clear,
    get value() { return pick; },
    begin(id: string) { if (pick && !questions.has(id)) { if (questions.size >= 64) questions.delete(questions.keys().next().value!); questions.set(id, version); } },
    end(id: string) { const asked = questions.get(id); questions.delete(id); if (asked === version) clear(); },
  };
}

/** A tap on words picks them; controls and links keep their own actions. */
export function pickWords(page: HTMLElement, item: Item, choose: PickChange) {
  if (!["page", "answer", "table", "list"].includes(item.kind)) return;
  let down: { x: number; y: number; many: boolean } | undefined;
  const pointers = new Set<number>();
  page.addEventListener("toggle", e => { const details = e.target as HTMLDetailsElement; if (!details.open && details.querySelector(".owner-pick")) choose(null); }, true);
  page.addEventListener("pointerdown", e => { pointers.add(e.pointerId); if (pointers.size > 1 && down) down.many = true; else down = { x: e.clientX, y: e.clientY, many: false }; }, true);
  page.addEventListener("pointerup", e => pointers.delete(e.pointerId), true);
  page.addEventListener("pointercancel", e => { pointers.delete(e.pointerId); down = undefined; }, true);
  page.addEventListener("click", event => {
    if (down && (down.many || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 8)) return;
    const node = event.target as HTMLElement;
    const linkRow = item.kind === "list" && node.closest("a.lk");
    if (linkRow && event.detail && !node.closest("svg")) event.preventDefault();
    else if (node.closest("button,a,input,select,summary,[contenteditable=true]")) return;
    let target: HTMLElement | null = null, kind: ScreenPick["kind"] = "paragraph", text = "", where = item.title;
    if (item.kind === "page") {
      target = node.closest("tbody tr,.pg-list li,.pg-step,.pg-block > p,.pg-callout > p");
      if (target?.matches("tr")) kind = "table row";
      else if (target?.matches("li")) kind = "list row";
      else if (target?.matches(".pg-step")) kind = "step";
      if (target) {
        const root = target.closest(".tavi-page");
        const headings = Array.from(root?.querySelectorAll("h1,h2,h3") ?? []);
        where = headings.filter(h => !!(h.compareDocumentPosition(target!) & Node.DOCUMENT_POSITION_FOLLOWING)).at(-1)?.textContent ?? item.title;
      }
    } else if (item.kind === "table") { target = node.closest("tbody tr"); kind = "table row"; }
    else if (item.kind === "list") {
      target = node.closest(".list li,.lks li"); kind = "list row";
      const row = item.payload.rows.find(row => row.id === target?.dataset.pickRow);
      if (row) { text = row.cells.join(" | "); where += `; first cell ${row.cells[0] ?? ""}`; }
    }
    else if (item.kind === "answer") {
      target = node.closest(".answer-result,.answer-why,.answer-card li");
      kind = target?.matches("li") ? "working" : "answer";
      if (target?.matches(".answer-result")) text = item.payload.value + (item.payload.units ? ` ${item.payload.units}` : "");
      where = target?.closest("section")?.querySelector("h3")?.textContent ?? item.title;
    }
    if (!target || !page.contains(target)) { choose(null); return; }
    if (target.matches("tr")) {
      text = Array.from(target.querySelectorAll("td")).map(c => c.textContent ?? "").join(" | ");
      where += `; first cell ${target.querySelector("td")?.textContent ?? ""}`;
    } else if (kind === "step") text = target.querySelector(".pg-step-words > p")?.textContent ?? target.textContent ?? "";
    else if (!text) text = target.textContent ?? "";
    choose({ item_id: item.id, kind, text: text.slice(0, 300), where: where.slice(0, 300) }, target);
  });
}
