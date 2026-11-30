import "./answer.css";
import type { AnswerPayload } from "../../../../src/shared/protocol";

/** All answer words, including sources and table cells, are text nodes. */
export function answerView(host: HTMLElement, answer: AnswerPayload) {
  const root = document.createElement("article");
  root.className = "answer-card";
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, parent: HTMLElement = root) => {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    parent.append(el);
    return el;
  };
  const heading = make("div"); heading.className = "answer-result";
  const value = make("span", answer.value, heading); value.className = "answer-value";
  if (answer.units) { const units = make("span", answer.units, heading); units.className = "answer-units"; }
  make("p", answer.why).className = "answer-why";
  if (answer.checks?.some(line => line.includes("Checked a second way"))) make("p", "Checked a second way").className = "answer-second";
  if (answer.warnings?.length) {
    const warning = make("p", answer.warnings[0]); warning.className = "answer-warning";
    warning.setAttribute("role", "note");
  }
  if ([answer.working, answer.checks, answer.warnings, answer.sources].some(lines => lines?.length)) {
    const details = make("details");
    make("summary", "Details", details);
    for (const [title, lines] of [["Working", answer.working], ["Checks", answer.checks], ["Warnings", answer.warnings], ["Sources", answer.sources]] as const) {
      if (!lines?.length) continue;
      const section = make("section", undefined, details);
      make("h3", title, section);
      const list = make("ul", undefined, section);
      for (const line of lines) make("li", line, list);
    }
  }
  let sketch: { destroy(): void } | undefined;
  let dead = false;
  if (answer.sketch || answer.table) {
    const media = make("details");
    make("summary", answer.sketch && answer.table ? "Drawing and table" : answer.sketch ? "Drawing" : "Table", media);
    if (answer.sketch) {
      const drawing = make("div", undefined, media); drawing.className = "answer-drawing";
      media.addEventListener("toggle", () => {
        if (!media.open) { sketch?.destroy(); sketch = undefined; drawing.replaceChildren(); return; }
        void import("./sketch").then(({ SketchView }) => {
          if (!dead && media.open && !sketch) sketch = new SketchView(drawing, answer.sketch!);
        });
      });
    }
    if (answer.table) {
      const wrap = make("div", undefined, media); wrap.className = "answer-table";
      const table = make("table", undefined, wrap), head = make("thead", undefined, table), row = make("tr", undefined, head);
      for (const label of answer.table.columns) make("th", label, row);
      const body = make("tbody", undefined, table);
      for (const cells of answer.table.rows) {
        const tr = make("tr", undefined, body);
        for (const cell of cells) make("td", cell, tr);
      }
      if (answer.table.note) make("p", answer.table.note, media);
    }
  }
  host.append(root);
  const fit = () => {
    if (!heading.clientWidth) return;
    heading.classList.remove("answer-wraps");
    heading.style.fontSize = "56px";
    const size = (from: number) => Math.min(from, Math.floor(from * heading.clientWidth / Math.max(heading.scrollWidth, 1) * 100) / 100);
    const one = size(56);
    if (one >= 26 || !/\s/.test(answer.value)) { heading.style.fontSize = `${one}px`; return; }
    heading.classList.add("answer-wraps");
    heading.style.fontSize = "26px";
    heading.style.fontSize = `${size(26)}px`;
  };
  const resize = new ResizeObserver(fit); resize.observe(root);
  void document.fonts?.ready.then(() => { if (!dead) fit(); });
  fit();
  const disconnected = new MutationObserver(() => { if (!host.isConnected) close(); });
  disconnected.observe(document.body, { childList: true, subtree: true });
  function close() { if (dead) return; dead = true; resize.disconnect(); disconnected.disconnect(); sketch?.destroy(); root.remove(); }
  return close;
}
