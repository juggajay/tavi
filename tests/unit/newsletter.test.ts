import "../isolate.js"; // first
import { TEST_DIR } from "../isolate.js";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { makeNewsletter } from "../../src/brain/newsletterTools.js";
import { showTools } from "../../src/brain/showTools.js";
import { NEWSLETTER_INPUT, isWebAddress, newsletterProblem, parseNewsletter } from "../../src/newsletter/shape.js";
import { dateLine, renderNewsletter } from "../../src/newsletter/render.js";
import { newsletterFonts } from "../../src/newsletter/fonts.js";
import { newsletterPdf, PdfProblem } from "../../src/newsletter/pdf.js";
import { newsletterFile } from "../../src/newsletter/route.js";
import { getItem } from "../../src/store/items.js";
import { getDoc } from "../../src/files/library.js";
import { fileMeta, itemBot } from "../../src/hq/ownership.js";
import { db } from "../../src/store/db.js";
import { toolNames } from "../../src/hq/toolbox/tools.js";

// Everything here is made up: the publication, the people and the .example addresses.
const story = (n: number, extra: Record<string, unknown> = {}) => ({ headline: `Harbour ferry ${n} returns to its weekday timetable`, summary: `The harbour ferry service says route ${n} runs every twenty minutes again from Monday, after repairs to the eastern wharf finished a week early.`, source_name: "Harbour Transit news", source_url: `https://news.harbour-transit.example/route-${n}`, published: "2026-12-02", ...extra });
const sample = (extra: Record<string, unknown> = {}) => ({
  name: "The Harbour Weekly", opening: "A quiet week on the water: the ferries are back on time, the wharf repairs finished early and the summer timetable starts soon.",
  lead: story(1, { why_it_matters: "Most commuters on the eastern side rely on this route.", picture_url: "https://news.harbour-transit.example/pictures/wharf.png", picture_alt: "The repaired eastern wharf" }),
  sections: [{ title: "Transport", stories: [story(2), story(3)] }],
  quick_hits: [{ text: "The summer timetable starts on the second Saturday of December.", source_name: "Harbour Transit", source_url: "https://harbour-transit.example/timetables/summer" }],
  closing: "See you next week.", ...extra,
});
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const TODAY = "2026-12-03";
const fail = (value: unknown) => { const r = parseNewsletter(value); assert.ok(!r.success, "should be refused"); return r.error.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("; "); };
const problem = (value: Record<string, unknown>, date = TODAY) => { const r = parseNewsletter(value); assert.ok(r.success, r.success ? "" : r.error.message); return newsletterProblem(r.data, date, TODAY); };

// The shape refuses with words a bot can act on.
assert.ok(parseNewsletter(sample()).success);
assert.match(fail(sample({ lead: { ...story(1), source_url: undefined } })), /lead\.source_url/);
for (const bad of ["ftp://files.example/a", "javascript:alert(1)", "news.example/story", "https://user:secret@news.example/a", "data:text/html,hi", "https://news.example/a b"]) {
  assert.equal(isWebAddress(bad), false, bad);
  assert.match(fail(sample({ lead: story(1, { source_url: bad }) })), /starts with https:\/\//, bad);
}
assert.match(fail(sample({ lead: story(1, { summary: "x".repeat(1201) }) })), /within 1,200 characters/);
assert.match(fail(sample({ sections: [{ title: "Transport", stories: [story(2, { summary: "y".repeat(601) })] }] })), /within 600 characters/);
assert.match(fail(sample({ html: "<p>anything</p>" })), /html/i, "only structured words, never HTML");
assert.match(fail(sample({ issue_date: "2026-02-30" })), /does not exist/);
assert.match(fail(sample({ lead: story(1, { published: "yesterday" }) })), /YYYY-MM-DD/);
assert.match(fail(sample({ sections: [] })), /at least one section/);
assert.match(fail(sample({ sections: [{ title: "Transport", stories: Array.from({ length: 9 }, (_, i) => story(i + 2)) }] })), /at most 8 stories/);
assert.match(problem(sample({ sections: [{ title: "Transport", stories: [story(2)] }] }))!, /at least 3 stories.*never pad/);
const many = Array.from({ length: 4 }, (_, s) => ({ title: `Part ${s + 1}`, stories: Array.from({ length: 5 }, (_, i) => story(10 + s * 5 + i)) }));
assert.match(problem(sample({ sections: many }))!, /at most 20 stories; this one has 21/);
assert.match(problem(sample({ sections: [{ title: "Transport", stories: [story(2), story(3, { source_url: "https://news.harbour-transit.example/route-2/" })] }] }))!, /same source address/);
assert.match(problem(sample({ issue_date: "2026-12-09" }), "2026-12-09")!, /in the future; today is 2026-12-03/);
assert.match(problem(sample({ sections: [{ title: "Transport", stories: [story(2), story(3, { published: "2026-12-06" })] }] }))!, /after the issue date/);
assert.match(problem(sample({ sections: [{ title: "Transport", stories: [story(2), story(3, { summary: "This one has **bold** words in it and is otherwise a fine summary of things." })] }] }))!, /no Markdown/);
assert.match(problem(sample({ lead: story(1, { picture_url: "https://news.harbour-transit.example/p.jpg" }) }))!, /picture_alt/);
assert.match(problem(sample({ quick_hits: [{ text: "A repeat of the second story in one line.", source_name: "Harbour Transit news", source_url: "https://news.harbour-transit.example/route-2" }] }))!, /repeats the address of a story/);
assert.equal(problem(sample()), null);
assert.doesNotThrow(() => z.toJSONSchema(z.object(NEWSLETTER_INPUT)), "the toolbox can list the shape");
assert.ok(toolNames("show").includes("make_newsletter"), "it is in the show group");
console.log("newsletter: refusals name the field and say what to change (sources, addresses, lengths, counts, dates, plain words)");

// Every word a bot wrote is text; links are checked again; nothing is fetched; the same issue gives the same file.
{
  const hostile = sample({ name: `Harbour </style><script>alert(1)</script> "News"`, lead: story(1, { headline: `<script>alert("x")</script> & 'quotes' ‮reversed`, picture_url: "https://news.harbour-transit.example/pictures/wharf.png", picture_alt: `"><img src=x onerror=alert(1)>` }) });
  const parsed = parseNewsletter(hostile); assert.ok(parsed.success);
  const html = renderNewsletter(parsed.data, { date: TODAY, pictures: new Map([["https://news.harbour-transit.example/pictures/wharf.png", PNG]]) });
  assert.ok(html.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;quotes&#39; reversed"));
  assert.ok(!/<script/i.test(html), "no script element can get in");
  assert.equal(html.match(/<\/style>/g)?.length, 1, "the name cannot close the style element from the page footer");
  assert.ok(!html.includes("‮"), "characters that reorder text are dropped");
  assert.ok(html.includes('alt="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;"'));
  const forged = structuredClone(parsed.data); forged.sections[0].stories[0].source_url = 'javascript:alert(1)//"'; forged.quick_hits![0].source_url = "ftp://files.example/x";
  const checked = renderNewsletter(forged, { date: TODAY });
  assert.ok(!/href="(?:javascript|ftp)/i.test(checked), "an address that is not a web address never becomes a link");
  assert.ok(!renderNewsletter(parsed.data, { date: TODAY, pictures: new Map([["https://news.harbour-transit.example/pictures/wharf.png", "https://elsewhere.example/a.png"]]) }).includes("elsewhere.example"), "a picture is only ever a data address");

  const good = parseNewsletter(sample()); assert.ok(good.success);
  const fonts = newsletterFonts();
  const page = renderNewsletter(good.data, { date: TODAY, pictures: new Map([["https://news.harbour-transit.example/pictures/wharf.png", PNG]]), fonts });
  const allowed = new Set([...[good.data.lead, ...good.data.sections.flatMap(s => s.stories)].map(s => new URL(s.source_url).href), ...good.data.quick_hits!.map(h => new URL(h.source_url).href)]);
  const addresses = [...page.matchAll(/https?:\/\/[^"'\s<>)]+/g)].map(m => m[0]);
  assert.ok(addresses.length >= allowed.size);
  assert.deepEqual(addresses.filter(a => !allowed.has(a)), [], "the only addresses are the stories' own");
  assert.ok(!/<(?:link|script|iframe|object|embed|base)\b/i.test(page) && !/@import|url\((?!data:)/i.test(page), "no outside styles, fonts or frames");
  assert.ok([...page.matchAll(/<img [^>]*src="([^"]+)"/g)].every(m => m[1].startsWith("data:image/")));
  assert.ok(page.includes("default-src 'none'"), "the file forbids requests by itself as well");
  assert.ok([...page.matchAll(/<a [^>]*href="https?:[^>]*>/g)].every(m => m[0].includes('target="_blank" rel="noopener noreferrer"')), "a source opens beside the newsletter");
  assert.ok(!page.includes("pictures/wharf.png"), "the picture's own address is not kept");
  assert.equal(page, renderNewsletter(good.data, { date: TODAY, pictures: new Map([["https://news.harbour-transit.example/pictures/wharf.png", PNG]]), fonts }), "stable");
  assert.equal(dateLine("2026-12-03"), "Thursday 3 December 2026");
  assert.ok(page.includes("Thursday 3 December 2026") && page.includes("2 Dec"));
  const plain = renderNewsletter(good.data, { date: TODAY });
  assert.ok(!plain.includes("<img") && plain.includes("The repaired") === false, "a missing picture leaves no gap or empty frame");
  if (fonts) assert.ok(fonts.startsWith("@font-face") && !fonts.includes("http"), "the sans-serif travels inside the file");
  console.log("newsletter: words escaped, links checked, nothing fetched, pictures only as data, the same issue gives the same file");
}

// A test turn checks and lays out the issue, and keeps nothing at all.
{
  const counts = () => [db.prepare("SELECT count(*) n FROM items").get(), db.prepare("SELECT count(*) n FROM docs").get(), readdirSync(TEST_DIR, { recursive: true }).map(String).sort()];
  const before = counts();
  const ctx = newTurnCtx(); ctx.test = true; ctx.turn = newTurn({ persist: false, bot: "one" }); ctx.bot = "one";
  const tool = showTools(ctx).find(t => t.name === "make_newsletter")!;
  const call = async (value: Record<string, unknown>) => { const part = (await tool.handler(value, {})).content[0]; if (part.type !== "text") throw new Error("expected words back"); return JSON.parse(part.text); };
  const answer = await call(sample());
  assert.equal(answer.test, true); assert.match(answer.message, /Nothing was saved/);
  const refused = await call(sample({ sections: [] }));
  assert.match(refused.error, /Please fix the newsletter/);
  assert.deepEqual(counts(), before, "Test turns change no records or files.");
  console.log("newsletter: a test turn saves nothing and still gets the checks");
}

// No Edge: the web page is still made and kept, and the bot is told plainly why there is no PDF.
{
  const turn = newTurn({ bot: "maker" });
  const r = await makeNewsletter(turn, sample(), { today: TODAY, pdf: { executablePath: path.join(TEST_DIR, "no-such-edge", "msedge.exe") }, picture: async (url, alt) => ({ alt, source: url, missing: "The picture couldn't be fetched." }) });
  assert.ok(!("error" in r), JSON.stringify(r));
  if ("error" in r || "test" in r) throw new Error("expected a made newsletter");
  assert.match(r.pdf_problem!, /^Microsoft Edge could not be started on this PC, so the PDF could not be made\. The web page file was still made\.$/);
  assert.equal(r.files.length, 1); assert.match(r.files[0].kind, /web page/);
  assert.deepEqual(r.missing_pictures, [{ story: story(1).headline, reason: "The picture couldn't be fetched." }]);
  assert.match(r.tell_owner, /PDF could not be made/);
  const item = getItem(r.item_id!); assert.equal(item?.kind, "newsletter");
  if (item?.kind !== "newsletter") throw new Error("expected a newsletter item");
  assert.equal(item.payload.pdf, undefined); assert.equal(item.payload.pdf_problem, r.pdf_problem);
  const doc = getDoc(item.payload.page!.file_id)!;
  assert.ok(existsSync(doc.path) && doc.path.endsWith("The Harbour Weekly 2026-12-03.html"));
  assert.ok(!existsSync(doc.path.replace(/\.html$/, ".pdf")), "no half-made PDF is left behind");
  assert.deepEqual([fileMeta(doc).kind, fileMeta(doc).format, fileMeta(doc).item, fileMeta(doc).made_by_bot], ["newsletter", "html", item.id, itemBot(item)]);
  assert.ok(!readFileSync(doc.path, "utf8").includes("<img"));
  console.log("newsletter: without Edge the web page is kept and the bot gets a plain reason for the missing PDF");
}

// Edge too slow or stopping part-way: a plain reason, and the browser is always closed.
{
  let closed = 0;
  const hanging = { newContext: () => new Promise<never>(() => undefined), close: async () => { closed++; } };
  await assert.rejects(newsletterPdf("<p>hi</p>", { timeoutMs: 40, launch: async () => hanging as never }), (e: Error) => e instanceof PdfProblem && /took too long/.test(e.message));
  assert.equal(closed, 1, "closed after the time limit");
  let late: () => void = () => undefined;
  const slowStart = new Promise<typeof hanging>(resolve => { late = () => resolve(hanging); });
  await assert.rejects(newsletterPdf("<p>hi</p>", { timeoutMs: 30, launch: () => slowStart as never }), /took too long/);
  late(); await new Promise(r => setTimeout(r, 20));
  assert.equal(closed, 2, "a browser that starts after the limit is closed as soon as it does");
  const broken = { newContext: async () => { throw new Error("Target page, context or browser has been closed"); }, close: async () => { closed++; } };
  await assert.rejects(newsletterPdf("<p>hi</p>", { launch: async () => broken as never }), (e: Error) => e instanceof PdfProblem && /^Edge stopped while making the PDF/.test(e.message));
  assert.equal(closed, 3);
  console.log("newsletter: a slow or failing Edge gives a plain reason and is always closed");
}

// With a PDF: both files are kept, shown on one card, and served by that card only.
{
  const blocked: string[] = [];
  const fakePdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(2000, 32)]);
  const fakeEdge = { close: async () => undefined, newContext: async (o: Record<string, unknown>) => { assert.equal(o.javaScriptEnabled, false); assert.equal(o.offline, true); return { route: async (pattern: string) => { blocked.push(pattern); }, newPage: async () => ({ setContent: async () => undefined, pdf: async (p: Record<string, unknown>) => { assert.equal(p.format, "A4"); assert.equal(p.printBackground, true); return fakePdf; } }) }; } };
  const turn = newTurn({ bot: "maker" });
  const r = await makeNewsletter(turn, sample({ issue_date: "2026-12-01" }), { today: TODAY, pdf: { launch: async () => fakeEdge as never }, picture: async (url, alt) => ({ alt, source: url, data: PNG }) });
  if ("error" in r || "test" in r) throw new Error(JSON.stringify(r));
  assert.deepEqual(blocked, ["**/*"], "every request from that browser is refused");
  assert.equal(r.files.length, 2); assert.equal(r.pdf_problem, undefined); assert.equal(r.missing_pictures, undefined);
  assert.match(r.notes!.join(" "), /dated 2026-12-01; today is 2026-12-03/);
  const item = getItem(r.item_id!); if (item?.kind !== "newsletter") throw new Error("expected a newsletter item");
  assert.equal(item.title, "The Harbour Weekly, Tuesday 1 December 2026");
  assert.equal(item.payload.stories, 3); assert.deepEqual(item.payload.sections, ["Transport"]);
  const pdfDoc = getDoc(item.payload.pdf!.file_id)!, pageDoc = getDoc(item.payload.page!.file_id)!;
  assert.ok(pdfDoc.name.endsWith(".pdf") && pageDoc.name.endsWith(".html"));
  assert.ok(readFileSync(pageDoc.path, "utf8").includes(PNG), "the picture travels inside the page");
  const again = await makeNewsletter(turn, sample({ issue_date: "2026-12-01" }), { today: TODAY, pdf: { launch: async () => fakeEdge as never }, picture: async (url, alt) => ({ alt, source: url, data: PNG }) });
  if ("error" in again || "test" in again) throw new Error("expected a second issue");
  assert.match(again.files[0].name, / 2\.pdf$/, "a second copy never overwrites the first");

  const ask = async (href: string) => {
    const out: { status?: number; headers?: Record<string, string>; body?: Buffer } = {};
    const res = { writeHead: (status: number, headers: Record<string, string>) => { out.status = status; out.headers = headers; }, end: (body: Buffer | string) => { out.body = Buffer.from(body); } };
    const url = new URL(href, "http://local");
    assert.equal(await newsletterFile({ method: "GET" } as never, res as never, url), true);
    return out;
  };
  const pdf = await ask(item.payload.pdf!.href);
  assert.equal(pdf.status, 200); assert.equal(pdf.headers!["Content-Type"], "application/pdf"); assert.match(pdf.headers!["Content-Disposition"], /^inline; filename\*=UTF-8''The%20Harbour%20Weekly%202026-12-01\.pdf$/); assert.ok(pdf.body!.equals(fakePdf));
  const download = await ask(item.payload.page!.href);
  assert.match(download.headers!["Content-Disposition"], /^attachment;/); assert.equal(download.headers!["Content-Type"], "application/octet-stream");
  const preview = await ask(`${item.payload.page!.href}&view=1`);
  assert.equal(preview.headers!["Content-Type"], "text/html; charset=utf-8"); assert.match(preview.headers!["Content-Security-Policy"], /^sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'/);
  assert.ok(!/allow-scripts|allow-same-origin/.test(preview.headers!["Content-Security-Policy"]), "nothing can run in the preview");
  assert.equal((await ask(`/api/items/${again.item_id}/newsletter-file?file=${item.payload.pdf!.file_id}`)).status, 404, "a file is only served by its own card");
  const other = db.prepare("SELECT id FROM docs WHERE id <> ? AND id <> ? LIMIT 1").get(pdfDoc.id, pageDoc.id) as { id: string } | undefined;
  if (other) assert.equal((await ask(`/api/items/${item.id}/newsletter-file?file=${other.id}`)).status, 404);
  assert.equal(await newsletterFile({ method: "POST" } as never, {} as never, new URL(item.payload.pdf!.href, "http://local")), false);
  console.log("newsletter: PDF and web page kept as made files, on one card, served only by that card (PDF opens, page downloads or previews safely)");
}
console.log("newsletter: all passed (refusals, escaping, addresses, no outside requests, stable output, test turns, no Edge, slow Edge, files and their route)");
