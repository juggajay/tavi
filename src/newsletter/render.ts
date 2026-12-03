// One newsletter issue as one self-contained web page (and, printed by Edge, the PDF). Pure: the same issue always
// gives the same text. Everything a bot wrote is escaped here, every link is checked again before it goes in an href,
// and nothing is ever fetched: no fonts, styles or pictures from anywhere (pictures arrive as checked data addresses).
import { isWebAddress, type NewsletterInput, type Story } from "./shape.js";

export type RenderOptions = {
  /** The issue's date, YYYY-MM-DD (the tool fills in today's when the bot leaves it out). */
  date: string;
  /** Picture data addresses by the picture address the bot gave; a story whose picture is missing is laid out without one. */
  pictures?: ReadonlyMap<string, string>;
  /** @font-face rules for the sans-serif (src/newsletter/fonts.ts); empty uses the device's own. */
  fonts?: string;
};

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** Bot words as text: control and invisible format characters (which can reorder what is shown) are dropped first. */
const esc = (s: string | undefined) => (s ?? "").replace(/\p{Cc}+/gu, " ").replace(/\p{Cf}/gu, "").replace(/\s+/g, " ").trim().replace(/[&<>"']/g, c => ESC[c]);
const link = (url: string) => (isWebAddress(url) ? esc(new URL(url).href) : null);
/** Sources open beside the newsletter, so the reader keeps their place in it. */
const OUT = ' target="_blank" rel="noopener noreferrer"';
/** A headline never breaks inside a short hyphenated word ("e-|bikes"). */
const headline = (s: string) => esc(s).replace(/[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)+/gu, w => (w.length <= 16 ? `<span class="nb">${w}</span>` : w));
const PICTURE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ymd = (s: string) => ({ y: +s.slice(0, 4), m: +s.slice(5, 7), d: +s.slice(8, 10) });
/** "Thursday 3 December 2026", worked out by hand so every PC writes it the same way. */
export function dateLine(date: string) {
  const { y, m, d } = ymd(date);
  return `${DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MONTHS[m - 1]} ${y}`;
}
/** "3 Dec" in the issue's year, "3 Dec 2025" otherwise, with "2:30 pm" when a time was given. */
function published(when: string, issueYear: number) {
  const { y, m, d } = ymd(when);
  const day = `${d} ${MONTHS[m - 1].slice(0, 3)}${y === issueYear ? "" : ` ${y}`}`;
  if (when.length <= 10) return day;
  const h = +when.slice(11, 13), mi = when.slice(14, 16);
  return `${day}, ${h % 12 || 12}:${mi} ${h < 12 ? "am" : "pm"}`;
}
const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };
const two = (n: number) => String(n).padStart(2, "0");
/** A separator held to the word before it, so a wrapped line ends with the dot instead of starting with one. */
const DOT = '<span class="dot" aria-hidden="true">&#160;·</span> ';

function storyHtml(s: Story, n: number, o: RenderOptions, lead: boolean) {
  const href = link(s.source_url);
  const data = s.picture_url ? o.pictures?.get(s.picture_url) : undefined;
  const picture = data && PICTURE.test(data) ? `<figure class="pic"><img src="${data}" alt="${esc(s.picture_alt ?? s.headline)}"><figcaption>Picture: ${esc(s.source_name)}</figcaption></figure>` : "";
  const head = href ? `<a href="${href}"${OUT}>${headline(s.headline)}</a>` : headline(s.headline);
  const meta = [`<span class="src-name">${esc(s.source_name)}</span>`, s.published ? `<span class="src-when">${esc(published(s.published, ymd(o.date).y))}</span>` : "", href ? `<a class="src-link" href="${href}"${OUT}>${esc(host(s.source_url))}<span aria-hidden="true">&#160;&#8599;</span></a>` : ""].filter(Boolean).join(DOT);
  const body = `<p class="sum">${esc(s.summary)}</p>${s.why_it_matters ? `<p class="why"><span class="why-label">Why it matters</span> ${esc(s.why_it_matters)}</p>` : ""}<p class="src">${meta}</p>`;
  // A long lead headline steps down a size so it stays a headline, not a paragraph.
  const size = s.headline.length > 100 ? " is-longest" : s.headline.length > 64 ? " is-longer" : "";
  return lead
    ? `<article class="story lead${size}" id="story-${n}"><p class="kicker"><span class="num">${two(n)}</span>The lead</p><h2 class="head">${head}</h2>${picture}${body}</article>`
    : `<article class="story" id="story-${n}"><div class="rail"><h3 class="head"><span class="num">${two(n)}</span>${head}</h3>${picture}</div><div class="body">${body}</div></article>`;
}

export function renderNewsletter(issue: NewsletterInput, o: RenderOptions): string {
  const line = dateLine(o.date), name = esc(issue.name);
  const entry = (n: number, s: Story) => `<li><a href="#story-${n}"><span class="num">${two(n)}</span><span>${esc(s.headline)}</span></a></li>`;
  let n = 1;
  const contents = [entry(1, issue.lead)];
  const sections = issue.sections.map((section, i) => {
    const stories = section.stories.map(s => { n++; contents.push(entry(n, s)); return storyHtml(s, n, o, false); });
    return `<section class="section" aria-labelledby="section-${i + 1}"><header class="section-head"><h2 id="section-${i + 1}">${esc(section.title)}</h2><span>${section.stories.length} ${section.stories.length === 1 ? "story" : "stories"}</span></header>${stories.join("")}</section>`;
  });
  const hits = (issue.quick_hits ?? []).map(h => { const href = link(h.source_url); return `<li><span class="hit">${esc(h.text)}</span>${href ? `<a class="hit-src" href="${href}"${OUT}>${esc(h.source_name)}<span aria-hidden="true">&#160;&#8599;</span></a>` : `<span class="hit-src">${esc(h.source_name)}</span>`}</li>`; });
  const facts = [line, issue.issue_number ? `Issue ${issue.issue_number}` : "", `${n} ${n === 1 ? "story" : "stories"}`].filter(Boolean);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'"><title>${name} · ${esc(line)}</title>
<style>${o.fonts ?? ""}${CSS}${pageFooter(issue.name, line)}</style></head>
<body><main class="nl">
<header class="mast${issue.name.length > 34 ? " is-longest" : issue.name.length > 20 ? " is-longer" : ""}"><p class="mast-bar">${facts.map(f => `<span>${esc(f)}</span>`).join(DOT)}</p><h1>${name}</h1>${issue.tagline ? `<p class="tagline">${esc(issue.tagline)}</p>` : ""}</header>
<div class="front"><aside class="side"><p class="note">${esc(issue.opening)}</p><nav class="contents" aria-label="In this issue"><h2>In this issue</h2><ol>${contents.join("")}</ol></nav></aside>
${storyHtml(issue.lead, 1, o, true)}</div>
${sections.join("\n")}
${hits.length ? `<section class="hits" aria-labelledby="quick-hits"><header class="section-head"><h2 id="quick-hits">Quick hits</h2><span>${hits.length} more</span></header><ul>${hits.join("")}</ul></section>` : ""}
<footer class="foot${issue.closing ? "" : " no-closing"}">${issue.closing ? `<p class="closing">${esc(issue.closing)}</p>` : ""}<p class="colophon"><b>${name}</b>${DOT}${esc(line)}${DOT}Every story links to where it was reported.</p></footer>
</main></body></html>
`;
}

/** Bot words inside a CSS string: every character that could end the string or the style element is written as a code. */
const cssString = (s: string) => `"${s.replace(/\p{Cc}+/gu, " ").replace(/\p{Cf}/gu, "").replace(/[\\"'<>&]/g, c => `\\${c.charCodeAt(0).toString(16)} `)}"`;
/** Printed pages (Edge's PDF, or the page printed from a browser that can) carry the name, date and page number. */
const pageFooter = (name: string, line: string) => `@page{@bottom-left{content:${cssString(`${name} · ${line}`)};font:400 7.5pt/1 ${SANS};color:#7A7068;vertical-align:top;padding-top:5mm}@bottom-right{content:counter(page) " / " counter(pages);font:600 7.5pt/1 ${SANS};color:#7A7068;vertical-align:top;padding-top:5mm}}`;

const SANS = `"NL Sans",system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif`;
const SERIF = `"Iowan Old Style","Sitka Text",Charter,"Bitstream Charter",Georgia,Cambria,"Noto Serif","Times New Roman",serif`;
const DISPLAY = `"Iowan Old Style","Sitka Heading",Charter,"Bitstream Charter",Georgia,Cambria,"Noto Serif","Times New Roman",serif`;

const CSS = `
:root{--paper:#FBF8F4;--ink:#1E1C21;--ink-2:#46403C;--ink-3:#6F655D;--rule:#E3DAD0;--strong:#1E1C21;--accent:#B74717;--tint:#F3ECE3;color-scheme:light}
@media screen and (prefers-color-scheme:dark){:root{--paper:#17181D;--ink:#F1E8DE;--ink-2:#D2C6BB;--ink-3:#ADA197;--rule:#3A383E;--strong:#D9CEC3;--accent:#F78A4F;--tint:#212228;color-scheme:dark}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;background:var(--paper);color:var(--ink);font:400 18px/1.6 ${SERIF};font-kerning:normal;text-rendering:optimizeLegibility}
a{color:inherit}
.nb{white-space:nowrap}
.nl{max-width:1040px;margin:0 auto;padding:24px 20px 52px}
.dot{color:var(--ink-3)}
.mast{text-align:center;padding:0 0 20px;border-bottom:1px solid var(--strong)}
.mast-bar{margin:0;padding:9px 0;border-top:3px solid var(--strong);border-bottom:1px solid var(--rule);font:600 11.5px/1.5 ${SANS};letter-spacing:.08em;text-transform:uppercase;color:var(--ink-2)}
.mast-bar span{white-space:nowrap}
.mast h1{margin:24px 0 0;font:700 clamp(38px,10.5vw,86px)/1.02 ${DISPLAY};letter-spacing:-.025em;font-variant-numeric:lining-nums;text-wrap:balance;overflow-wrap:break-word}
.mast.is-longer h1{font-size:clamp(34px,8.6vw,68px)}
.mast.is-longest h1{font-size:clamp(29px,6.8vw,52px);line-height:1.06}
.tagline{margin:10px 0 0;font:italic 400 18px/1.4 ${SERIF};color:var(--ink-2);text-wrap:balance}
.side{padding:22px 0 4px}
.note{margin:0;font-size:19px;line-height:1.55;color:var(--ink-2)}
.contents{margin-top:20px}
.contents h2,.section-head h2{margin:0;font:800 12px/1.3 ${SANS};letter-spacing:.14em;text-transform:uppercase;color:var(--accent)}
.contents ol{list-style:none;margin:8px 0 0;padding:0}
.contents li{border-top:1px solid var(--rule)}
.contents li:first-child{border-top:0}
.contents a{display:grid;grid-template-columns:2em minmax(0,1fr);gap:4px;padding:6px 0;text-decoration:none;font:400 14px/1.36 ${SANS};color:var(--ink-2)}
.contents a:hover span:last-child{text-decoration:underline}
.num{font:800 12px/1.6 ${SANS};letter-spacing:.04em;color:var(--accent);font-variant-numeric:tabular-nums lining-nums}
.contents .num{line-height:1.65}
.kicker{margin:0 0 6px;font:800 12px/1.4 ${SANS};letter-spacing:.12em;text-transform:uppercase;color:var(--accent)}
.kicker .num{margin-right:10px}
.story{display:block;padding:20px 0 24px;border-top:1px solid var(--rule)}
.head{margin:0;font:700 23px/1.22 ${DISPLAY};letter-spacing:-.01em;font-variant-numeric:lining-nums;text-wrap:balance;overflow-wrap:break-word}
.head a{text-decoration:none}
.head a:hover{text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:3px}
.sum{margin:9px 0 0;hyphens:auto;-webkit-hyphens:auto;overflow-wrap:break-word}
.why{margin:12px 0 0;padding:1px 0 1px 13px;border-left:3px solid var(--accent);font-size:16.5px;line-height:1.5;color:var(--ink-2)}
.why-label{font:800 10.5px/1.5 ${SANS};letter-spacing:.12em;text-transform:uppercase;color:var(--ink);margin-right:5px}
.src{margin:13px 0 0;font:400 13px/1.5 ${SANS};color:var(--ink-3);overflow-wrap:anywhere}
.src-name{font-weight:600;color:var(--ink-2)}
.src-when{white-space:nowrap}
.src-link{display:inline-block;max-width:100%;color:var(--accent);text-decoration:none;font-weight:600}
.src-link:hover{text-decoration:underline}
.pic{margin:0 0 14px}
.pic img{display:block;width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:2px;background:var(--tint)}
.pic figcaption{margin-top:5px;font:400 11px/1.4 ${SANS};color:var(--ink-3)}
.lead{padding:24px 0 26px;border-top:1px solid var(--strong)}
.lead .head{font-size:clamp(30px,7vw,46px);line-height:1.08;letter-spacing:-.02em}
.lead.is-longer .head{font-size:clamp(27px,6vw,38px);line-height:1.12}
.lead.is-longest .head{font-size:clamp(24px,5.2vw,32px);line-height:1.15;letter-spacing:-.015em}
.lead .pic{margin:18px 0 16px}
.lead .sum{margin-top:14px;font-size:18.5px;line-height:1.6}
.rail .pic{margin:14px 0 0}
.head .num{position:relative;top:-.2em;margin-right:.6em;font-size:12px}
.section-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin-top:26px;padding:10px 0 12px;border-top:3px solid var(--strong)}
.section-head span{font:600 11.5px/1.3 ${SANS};letter-spacing:.06em;text-transform:uppercase;color:var(--ink-3);white-space:nowrap}
.hits ul{list-style:none;margin:0;padding:6px 20px;background:var(--tint);border-radius:3px}
.hits li{position:relative;padding:11px 0 11px 18px;font-size:16.5px;line-height:1.48;break-inside:avoid}
.hits li::before{content:"";position:absolute;left:0;top:21px;width:8px;height:2px;background:var(--accent)}
.hit{display:block}
.hit-src{display:inline-block;margin-top:2px;font:600 12.5px/1.4 ${SANS};color:var(--accent);text-decoration:none}
.foot{margin-top:36px;padding-top:18px;border-top:3px solid var(--strong);text-align:center}
.closing{margin:0 0 10px;font:italic 400 19px/1.5 ${SERIF};text-wrap:balance}
.colophon{margin:0;font:400 12.5px/1.6 ${SANS};color:var(--ink-3)}
.colophon b{color:var(--ink-2);font-weight:600}
@media screen and (min-width:760px){
  .nl{padding:40px 40px 72px}
  .front{display:grid;grid-template-columns:minmax(0,1.62fr) minmax(0,1fr);grid-template-areas:"lead side";column-gap:36px;border-top:1px solid var(--strong)}
  .lead{grid-area:lead;border-top:0;padding-top:26px}
  .side{grid-area:side;padding:26px 0 26px 28px;border-left:1px solid var(--rule)}
  .lead .sum{font-size:19.5px}
  .section .story{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.75fr);column-gap:40px;padding:22px 0 26px}
  .section .sum{margin-top:0}
  .rail .pic{margin-top:16px}
  .hits ul{columns:2;column-gap:44px;padding:10px 26px}
}
@page{size:A4;margin:14mm 15mm 17mm}
@media print{
  :root{--paper:#fff}
  body{font-size:10.2pt;line-height:1.5;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .nl{max-width:none;padding:0}
  .mast{padding-bottom:9pt}
  .mast-bar{font-size:7.2pt;padding:4.5pt 0}
  .mast h1{font-size:39pt;margin-top:10pt}
  .mast.is-longer h1{font-size:31pt}
  .mast.is-longest h1{font-size:24pt}
  .tagline{font-size:11.5pt;margin-top:5pt}
  .front{display:grid;grid-template-columns:minmax(0,1.62fr) minmax(0,1fr);grid-template-areas:"lead side";column-gap:18pt;border-top:1px solid var(--strong)}
  .lead{grid-area:lead;border-top:0;padding:12pt 0 8pt}
  /* The side column ends with its own words: stretched to the lead's height, its rule carried on to the next page
     as a stray stub when a long lead ran over. */
  .side{grid-area:side;align-self:start;padding:12pt 0 8pt 14pt;border-left:1px solid var(--rule)}
  .note{font-size:10.6pt;line-height:1.5}
  .contents{margin-top:13pt}
  .contents a{font-size:8.3pt;line-height:1.35;padding:3.2pt 0}
  .kicker,.num,.head .num,.contents h2,.section-head h2{font-size:7.2pt}
  .lead .head{font-size:25pt}
  .lead.is-longer .head{font-size:21pt}
  .lead.is-longest .head{font-size:18pt}
  .lead .pic{margin:10pt 0 8pt}
  .lead .sum{font-size:11pt;margin-top:8pt}
  .head{font-size:13pt}
  .sum{margin-top:5pt}
  .why{font-size:9.5pt;margin-top:7pt}
  .why-label{font-size:6.6pt}
  .src{font-size:7.6pt;margin-top:7pt}
  .pic{margin-bottom:8pt}
  .pic figcaption{font-size:6.8pt}
  /* A story may run on to the next page, so a page is filled rather than left with a white band. It breaks only
     inside its summary, three lines at least each side; its headline, picture, why-it-matters and source line each
     stay whole, and the last two stay with the words before them (a source line alone on a page was the first
     real issue's flaw). */
  .story{padding:8pt 0 10pt}
  .rail,.pic,.why,.src,.kicker{break-inside:avoid}
  .why,.src{break-before:avoid}
  .head,.lead .pic,.kicker{break-after:avoid}
  /* A section's heading never sits alone at the foot of a page: its first story stays whole and with it. */
  .section-head+.story{break-inside:avoid}
  .section-head{margin-top:6pt;padding:6pt 0 6pt;break-after:avoid}
  .section-head span{font-size:7.2pt}
  .section .story{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.75fr);column-gap:18pt}
  .section .sum{margin-top:0}
  .rail .pic{margin:8pt 0 0}
  .hits{break-inside:avoid}
  .hits ul{columns:2;column-gap:22pt;padding:5pt 12pt}
  .hits li{font-size:9.4pt;padding:5pt 0 5pt 12pt}
  .hits li::before{top:11pt;width:6pt}
  .hit-src{font-size:7.4pt}
  .foot{margin-top:12pt;padding-top:7pt;break-before:avoid;break-inside:avoid}
  .closing{font-size:11pt}
  .colophon,.foot.no-closing{display:none}
  p{orphans:3;widows:3}
  a{text-decoration:none}
}
`;
