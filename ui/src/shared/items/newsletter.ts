import "./newsletter.css";
import type { Item } from "../../../../src/shared/protocol";
import { copyOnTap } from "../save";

type Newsletter = Extract<Item, { kind: "newsletter" }>;
/** Only the gateway's own newsletter file addresses ever become links. */
const OWN = /^\/api\/items\/itm_\w{1,40}\/newsletter-file\?file=doc_[a-f0-9]{16}$/;
const size = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/**
 * A newsletter's card on both screens: its name, date and lead, and its two files. PDF opens in the browser (on an
 * iPhone, Safari's own Share button sends it on); Web page saves the one file. preview (the desktop): the issue itself
 * below, from the file, with nothing able to run in it. Every word is a text node.
 */
export function newsletterView(host: HTMLElement, item: Newsletter, o: { preview?: boolean } = {}) {
  const p = item.payload;
  const root = document.createElement("article");
  root.className = "nl-card";
  const add = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string, parent: HTMLElement = root) => {
    const el = document.createElement(tag);
    el.className = cls;
    if (text !== undefined) el.textContent = text;
    parent.append(el);
    return el;
  };
  const kicker = add("p", "nl-card__kicker");
  ["Newsletter", p.date_line, p.issue_number ? `Issue ${p.issue_number}` : ""].filter(Boolean).forEach((part, i) => { if (i) kicker.append(" · "); add("span", "", part, kicker); });
  add("h2", "nl-card__name", p.name);
  add("p", "nl-card__lead", p.lead);
  add("p", "nl-card__count", `${p.stories} ${p.stories === 1 ? "story" : "stories"}${p.sections.length ? ` in ${p.sections.join(", ")}` : ""}${p.quick_hits ? ` · ${p.quick_hits} quick ${p.quick_hits === 1 ? "hit" : "hits"}` : ""}`);
  const actions = add("div", "nl-card__actions");
  if (p.pdf && OWN.test(p.pdf.href)) {
    const pdf = add("a", "nl-card__btn nl-card__btn--main", undefined, actions) as HTMLAnchorElement;
    pdf.href = p.pdf.href; pdf.target = "_blank"; pdf.rel = "noopener";
    add("span", "", "PDF", pdf); add("small", "", size(p.pdf.bytes), pdf);
  }
  if (p.page && OWN.test(p.page.href)) {
    const page = add("a", `nl-card__btn${p.pdf ? "" : " nl-card__btn--main"}`, undefined, actions) as HTMLAnchorElement;
    page.href = p.page.href; page.download = p.page.name;
    add("span", "", "Web page", page); add("small", "", size(p.page.bytes), page);
    copyOnTap(page, p.page.href, p.page.name, { type: "text/html" }); // the phone: its share sheet, not a download
  }
  if (p.pdf_problem) add("p", "nl-card__problem", p.pdf_problem).setAttribute("role", "note");
  add("p", "nl-card__hint", p.pdf ? "PDF opens to read, print or share. Web page saves one file that opens in any browser." : "Web page saves one file that opens in any browser.");
  if (o.preview && p.page && OWN.test(p.page.href)) {
    const frame = add("iframe", "nl-card__preview") as HTMLIFrameElement;
    frame.setAttribute("sandbox", "allow-popups allow-popups-to-escape-sandbox"); // no scripts; a story link opens outside
    frame.loading = "lazy";
    frame.title = `${p.name}, ${p.date_line}`;
    frame.src = `${p.page.href}&view=1`;
  }
  host.append(root);
  return () => root.remove();
}
