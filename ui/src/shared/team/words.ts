import { esc } from "../items/describe";

/** A bot's words for the phone's conversation. Nothing in them is ever run as page code: every character is made
 *  harmless first, and only then are paragraphs, **bold**, and plain lists ("- " or "1. " at the start of a line) set
 *  out. Everything else is shown as written. */
export function setOut(text: string): string {
  const bold = (line: string) => esc(line).replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>");
  let html = "", list: "ul" | "ol" | "" = "", para: string[] = [];
  const endPara = () => { if (para.length) html += `<p>${para.join("<br>")}</p>`; para = []; };
  const endList = () => { if (list) html += `</${list}>`; list = ""; };
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    const item = /^\s{0,6}(?:([-*•])|(\d{1,3})[.)])\s+(.+)$/.exec(line);
    if (item) {
      endPara();
      const kind = item[1] ? "ul" : "ol";
      if (list !== kind) { endList(); html += `<${kind}>`; list = kind; }
      html += `<li>${bold(item[3])}</li>`;
    } else if (!line.trim()) { endPara(); endList(); }
    else { endList(); para.push(bold(line.replace(/^#{1,4}\s+/, ""))); }
  }
  endPara(); endList();
  return html;
}
