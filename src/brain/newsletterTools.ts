// A newsletter the owner can share outside Tavi (make_newsletter, in the show group): the bot gathers and reads the
// stories with its own search tools, then hands them here as plain words. This checks them, fetches any pictures
// through the page tool's checked fetcher, lays the issue out (src/newsletter/render.ts), prints it to a PDF with the
// PC's Edge (src/newsletter/pdf.ts), keeps both files in the made-files folder the way save_page keeps a page file,
// and shows a card with a PDF button and a Web page button.
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { existsSync } from "node:fs";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { TurnCtx, TurnInfo } from "./turn.js";
import { createItem, getItem, publishItem, updateItem } from "../store/items.js";
import { itemBot } from "../hq/ownership.js";
import { MODELS_DIR, registerMadeFile, type DocRow } from "../files/library.js";
import { db } from "../store/db.js";
import { webPicture } from "../pages/pictures.js";
import { localDay } from "../time.js";
import { NEWSLETTER_INPUT, allStories, newsletterProblem, parseNewsletter, type NewsletterItem } from "../newsletter/shape.js";
import { dateLine, renderNewsletter } from "../newsletter/render.js";
import { newsletterFonts } from "../newsletter/fonts.js";
import { newsletterPdf, PdfProblem, type PdfDeps } from "../newsletter/pdf.js";
import type { Item } from "../shared/protocol.js";

/** A shared file has to travel by email and chat: pictures together stay under this. */
const PICTURE_BUDGET = 12 * 1024 * 1024;
export type NewsletterDeps = { pdf?: PdfDeps; picture?: typeof webPicture; today?: string };
type Kept = NonNullable<NewsletterItem["page"]>;

const daysBefore = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
/** Plain letters only, as save_page does, so the name works on every computer and in a download. */
const fileBase = (name: string, date: string) => `${name.replace(/[^a-zA-Z0-9 -]/g, " ").trim().replace(/\s+/g, " ").slice(0, 70) || "Newsletter"} ${date}`;

export async function makeNewsletter(turn: TurnInfo, value: unknown, deps: NewsletterDeps = {}) {
  const parsed = parseNewsletter(value);
  if (!parsed.success) return { error: "Please fix the newsletter: " + parsed.error.issues.slice(0, 4).map(i => `${i.path.join(".") || "newsletter"}: ${i.message}`).join("; ") };
  const input = parsed.data;
  const today = deps.today ?? localDay();
  const date = input.issue_date ?? today;
  const problem = newsletterProblem(input, date, today);
  if (problem) return { error: problem };
  const stories = allStories(input);
  const notes: string[] = [];
  if (date !== today) notes.push(`This issue is dated ${date}; today is ${today}. If that is wrong, make it again without issue_date.`);
  const old = stories.filter(s => s.published && daysBefore(s.published, date) > 7);
  if (old.length) notes.push(`${old.length} ${old.length === 1 ? "story is" : "stories are"} more than a week older than the issue: ${old.map(s => `"${s.headline.slice(0, 50)}"`).join(", ")}. Check they belong in it.`);
  const homes = stories.filter(s => { try { return new URL(s.source_url).pathname.replace(/\/$/, "") === ""; } catch { return false; } });
  if (homes.length) notes.push(`${homes.length === 1 ? "A story points" : `${homes.length} stories point`} at a site's front page rather than the story's own page. Use the address of the page you read it on.`);
  const summary = { made: `${input.name}, ${dateLine(date)}`, stories: stories.length, quick_hits: input.quick_hits?.length ?? 0, ...(notes.length ? { notes } : {}) };

  // A test turn checks and lays out the issue, and keeps nothing: no pictures fetched, no files, no Edge, no card.
  if (!turn.persist) { renderNewsletter(input, { date }); return { test: true, ...summary, message: "Nothing was saved on this test turn. The newsletter passed its checks." }; }

  const pictures = new Map<string, string>();
  const missing: { story: string; reason: string }[] = [];
  const wanted = [...new Map(stories.flatMap(s => s.picture_url ? [[s.picture_url, s] as const] : [])).entries()];
  let total = 0;
  for (let i = 0; i < wanted.length; i += 4) {
    const batch = wanted.slice(i, i + 4);
    const kept = await Promise.all(batch.map(([url, s]) => (deps.picture ?? webPicture)(url, s.picture_alt ?? s.headline)));
    kept.forEach((k, j) => {
      const story = batch[j][1].headline;
      if (k.data && total + k.data.length <= PICTURE_BUDGET) { pictures.set(batch[j][0], k.data); total += k.data.length; }
      else missing.push({ story, reason: k.data ? "The newsletter reached its picture size limit, so this one was left out." : k.missing ?? "The picture couldn't be fetched." });
    });
  }
  const html = renderNewsletter(input, { date, pictures, fonts: newsletterFonts() });

  const folder = path.join(MODELS_DIR, "newsletters");
  await mkdir(folder, { recursive: true });
  let base = fileBase(input.name, date);
  for (let n = 2; existsSync(path.join(folder, `${base}.html`)) || existsSync(path.join(folder, `${base}.pdf`)); n++) base = `${fileBase(input.name, date)} ${n}`;
  const htmlPath = path.join(folder, `${base}.html`), pdfPath = path.join(folder, `${base}.pdf`);
  const docs: { doc: DocRow; format: "pdf" | "html" }[] = [];
  let pdfProblem: string | undefined;
  try {
    await writeFile(htmlPath, html, "utf8");
    docs.push({ doc: await registerMadeFile(htmlPath, { kind: "newsletter", format: "html" }), format: "html" });
    try {
      await writeFile(pdfPath, await newsletterPdf(html, deps.pdf));
      docs.push({ doc: await registerMadeFile(pdfPath, { kind: "newsletter", format: "pdf" }), format: "pdf" });
    } catch (e) {
      await unlink(pdfPath).catch(() => undefined);
      pdfProblem = e instanceof PdfProblem ? e.message : "The PDF could not be made this time. The web page file was still made.";
    }
  } catch { await unlink(htmlPath).catch(() => undefined); return { error: "The newsletter's files could not be saved. Nothing was made; try again." }; }

  const payload: NewsletterItem = { name: input.name, date, date_line: dateLine(date), ...(input.issue_number ? { issue_number: input.issue_number } : {}), lead: input.lead.headline, stories: stories.length, sections: input.sections.map(s => s.title), quick_hits: input.quick_hits?.length ?? 0, ...(pdfProblem ? { pdf_problem: pdfProblem } : {}) };
  const made = createItem(turn, { kind: "newsletter", title: summary.made, source: `Newsletter · ${stories.length} stories · ${pdfProblem ? "web page" : "PDF and web page"}`, payload });
  // The files belong to the card and to its maker, as a saved page does; their addresses name both.
  const links: Partial<Record<"pdf" | "page", Kept>> = {};
  for (const { doc, format } of docs) {
    db.prepare("UPDATE docs SET meta_json = json_set(meta_json, '$.item', ?, '$.made_by_bot', ?) WHERE id = ?").run(made.id, itemBot(made), doc.id);
    links[format === "pdf" ? "pdf" : "page"] = { file_id: doc.id, name: doc.name, href: `/api/items/${made.id}/newsletter-file?file=${doc.id}`, bytes: doc.size ?? 0 };
  }
  const item = (updateItem(made.id, { payload: links }) ?? getItem(made.id)) as Extract<Item, { kind: "newsletter" }>;
  publishItem(item, turn);
  return {
    ...summary,
    item_id: item.id,
    files: [
      ...(links.pdf ? [{ kind: "PDF (A4, ready to print or send)", name: links.pdf.name, file_id: links.pdf.file_id, download: links.pdf.href }] : []),
      { kind: "web page (one .html file that opens in any browser, with no connection needed)", name: links.page!.name, file_id: links.page!.file_id, download: links.page!.href },
    ],
    ...(pdfProblem ? { pdf_problem: pdfProblem } : {}),
    ...(missing.length ? { missing_pictures: missing } : {}),
    tell_owner: pdfProblem ? "Say the newsletter is on screen as a web page file, and say plainly that the PDF could not be made and why." : "Say the newsletter is on screen with a PDF and a web page file he can open or share. Do not read the stories out.",
  };
}

const DESCRIPTION = "Make a newsletter the owner can share outside Tavi: a designed A4 PDF and one web page file, from stories you have already gathered and read. Use it, not show_page, whenever he asks for a newsletter, bulletin, digest or roundup of news to send or keep, on any subject. Read each story's own page first. Every story and quick hit needs source_url, the exact address of the page you read it on, and the publisher's name. Never invent or pad a story, number, quote, date or address: on a quiet day make a shorter issue (at least 3 stories, at most 20; quick hits are optional). Dates matter: leave issue_date out for today's issue, and give each story's published date from the source, never a guess. Put the most important story in lead, then 1 to 6 short-titled sections in order of importance. Write plain sentences in your own words, no Markdown or HTML: a headline that says what happened, a summary of two to four sentences with the key number or detail, and why_it_matters only when it adds something. A picture is optional (picture_url and picture_alt, from the source); it is fetched and kept inside the files, and the issue looks right without it. The newsletter appears on screen with PDF and Web page buttons. Then say in a sentence or two what you made and which files: a PDF, and a web page file that opens in any browser. If pdf_problem comes back, say plainly that the PDF could not be made and why, and that the web page file was made. Check notes and missing_pictures and mention anything that matters.";

export function newsletterTools(ctx: TurnCtx) {
  const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data) }] });
  return [
    tool("make_newsletter", DESCRIPTION, NEWSLETTER_INPUT, async a => {
      if (allStories(a).some(s => s.picture_url)) ctx.external.add("newsletter pictures");
      return json(await makeNewsletter(ctx.test ? { ...ctx.turn, persist: false } : ctx.turn, a));
    }),
  ];
}
