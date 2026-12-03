// The newsletter a bot asks for: plain structured words, never HTML (src/brain/newsletterTools.ts checks it, then
// src/newsletter/render.ts lays it out). The messages below are what a bot reads when a call is refused, so each one
// says what to change. Only checks that JSON Schema can describe live here (the toolbox lists these shapes); the
// checks across fields (how many stories, repeated addresses, dates) are in newsletterProblem.
import { z } from "zod";

export const STORY_LIMITS = { min: 3, max: 20 } as const;
const words = (what: string, min: number, max: number, hint = "") => z.string().trim().min(min, `Write ${what} in at least ${min} characters.`).max(max, `Keep ${what} within ${max.toLocaleString("en-AU")} characters.${hint}`);
export function isWebAddress(value: string) {
  try { const u = new URL(value); return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password && u.hostname.includes(".") && !/\s/.test(value); }
  catch { return false; }
}
const address = (what: string) => z.string().trim().max(1000, `Keep ${what} within 1,000 characters.`).refine(isWebAddress, `Give ${what} as the full web address that starts with https:// (or http://), with no sign-in in it.`);
export function isRealDate(ymd: string) {
  const [y, m, d] = ymd.split("-").map(Number);
  const at = new Date(Date.UTC(y, m - 1, d));
  return y >= 2000 && y <= 2100 && at.getUTCMonth() === m - 1 && at.getUTCDate() === d;
}
const day = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Give the date as YYYY-MM-DD, for example 2026-12-03.").refine(isRealDate, "That date does not exist. Check the day and month.");
const when = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2})?$/, "Give when it was published as YYYY-MM-DD, or YYYY-MM-DD HH:MM in the owner's local time, from the source itself.").refine(v => isRealDate(v.slice(0, 10)) && (v.length === 10 || (+v.slice(11, 13) < 24 && +v.slice(14, 16) < 60)), "That date or time does not exist. Check it against the source.");

const story = (summaryMax: number) => z.object({
  headline: words("a headline", 8, 160, " Say what happened in one line."),
  summary: words("a summary", 40, summaryMax, " Two to four plain sentences: what happened, who, and the key number or detail."),
  why_it_matters: words("why it matters", 10, 280, " One sentence.").optional().describe("One sentence on why a reader should care. Leave it out rather than state the obvious."),
  source_name: words("the source's name", 2, 80).describe("Who published it, for example the outlet, company blog or journal."),
  source_url: address("the source's address").describe("The exact address of the page you read this story on. Required for every story."),
  published: when.optional().describe("When the source published it: YYYY-MM-DD, or YYYY-MM-DD HH:MM in the owner's local time."),
  picture_url: address("the picture's address").optional().describe("Optional: the address of a picture from the source (a .jpg, .png, .webp or .gif). It is fetched and kept inside the files; if it cannot be had the story is shown without it."),
  picture_alt: words("the picture's description", 3, 200).optional().describe("What the picture shows, in a few words."),
}).strict();
export const STORY = story(600);
export const LEAD_STORY = story(1200);

export const NEWSLETTER_INPUT = {
  name: words("the newsletter's name", 2, 60).describe("The newsletter's name, as the owner gave it or a plain one if he did not, for example \"The Daily Brief\"."),
  tagline: words("the tagline", 4, 90).optional().describe("Optional: a short line under the name, for example \"What changed today, in ten minutes\"."),
  issue_date: day.optional().describe("YYYY-MM-DD. Leave it out for today's issue: today's date in the owner's time zone is used. Set it only when the owner asked for another day."),
  issue_number: z.number().int("Give the issue number as a whole number.").min(1, "Give an issue number from 1.").max(99999, "Give an issue number below 100,000.").optional().describe("Optional: the issue's number, only if the owner numbers his issues."),
  opening: words("the opening note", 40, 700, " One short paragraph.").describe("One short paragraph that opens the issue: the shape of the day in two to four sentences."),
  lead: LEAD_STORY.describe("The most important story of the issue. It gets the most room; its summary may be up to 1,200 characters."),
  sections: z.array(z.object({
    title: words("a section title", 2, 40, " Use one to three words, such as Research or Products."),
    stories: z.array(STORY).min(1, "Give each section at least one story, or leave the section out.").max(8, "Use at most 8 stories in a section. Split it into two sections."),
  }).strict()).min(1, "Give at least one section of stories after the lead.").max(6, "Use at most 6 sections.").describe("Groups of stories after the lead, each with a short title. A daily issue usually has 2 to 4."),
  quick_hits: z.array(z.object({
    text: words("a quick hit", 10, 200, " One line."),
    source_name: words("the source's name", 2, 80),
    source_url: address("the quick hit's source address").describe("The exact address of the page you read it on."),
  }).strict()).max(12, "Use at most 12 quick hits.").optional().describe("Smaller items, one line each, each with its own source. Leave it out on a quiet day."),
  closing: words("the closing line", 4, 200).optional().describe("Optional: one short line to sign off."),
};
const INPUT = z.object(NEWSLETTER_INPUT).strict();
export type NewsletterInput = z.infer<typeof INPUT>;
export type Story = z.infer<typeof STORY>;
export const parseNewsletter = (value: unknown) => INPUT.safeParse(value);

/** Every story in reading order: the lead first. */
export const allStories = (n: NewsletterInput): Story[] => [n.lead, ...n.sections.flatMap(s => s.stories)];

/** Markdown marks show as stray symbols in a designed page; the address belongs in source_url. */
const MARKS = /\*\*|\[[^\]\n]{1,200}\]\([^)\s]{1,1000}\)|^\s{0,3}#{1,6}\s|^\s*[-*]\s/m;
const daysBetween = (a: string, b: string) => Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 86_400_000);

/** The checks across fields, after the shape has passed. date: the issue's date; today: the owner's today. */
export function newsletterProblem(n: NewsletterInput, date: string, today: string): string | null {
  const stories = allStories(n), problems: string[] = [];
  const named = (s: Story) => `"${s.headline.slice(0, 60)}"`;
  if (stories.length < STORY_LIMITS.min) problems.push(`An issue needs at least ${STORY_LIMITS.min} stories (the lead and two more). On a quiet day make a short issue from what really happened; never pad it.`);
  if (stories.length > STORY_LIMITS.max) problems.push(`An issue holds at most ${STORY_LIMITS.max} stories; this one has ${stories.length}. Keep the most important and put a few of the rest in quick_hits as one line each.`);
  if (daysBetween(today, date) > 1) problems.push(`The issue date ${date} is in the future; today is ${today}. Leave issue_date out for today's issue.`);
  const seen = new Map<string, string>();
  for (const s of stories) {
    const key = s.source_url.replace(/#.*$/, "").replace(/\/$/, "").toLowerCase();
    if (seen.has(key)) problems.push(`Two stories, ${seen.get(key)} and ${named(s)}, have the same source address. Each story needs the page it came from; merge them if they are one story.`);
    else seen.set(key, named(s));
    if (s.published && daysBetween(date, s.published.slice(0, 10)) > 1) problems.push(`The story ${named(s)} is dated ${s.published}, after the issue date ${date}. Check the date on the source.`);
    if (s.picture_url && !s.picture_alt) problems.push(`The story ${named(s)} has a picture with no picture_alt. Say in a few words what the picture shows.`);
  }
  for (const hit of n.quick_hits ?? []) if (seen.has(hit.source_url.replace(/#.*$/, "").replace(/\/$/, "").toLowerCase())) problems.push(`A quick hit repeats the address of a story ("${hit.text.slice(0, 50)}"). Leave it out or fold it into that story.`);
  const headlines = new Set<string>();
  for (const s of stories) { const h = s.headline.toLowerCase(); if (headlines.has(h)) problems.push(`The headline ${named(s)} is used twice. Each story needs its own.`); headlines.add(h); }
  const texts = [n.name, n.tagline, n.opening, n.closing, ...n.sections.map(s => s.title), ...stories.flatMap(s => [s.headline, s.summary, s.why_it_matters, s.source_name, s.picture_alt]), ...(n.quick_hits ?? []).flatMap(h => [h.text, h.source_name])];
  if (texts.some(t => t && MARKS.test(t))) problems.push("Write plain sentences: no Markdown such as **bold**, # headings, bullet marks or [words](address). Each address goes in its source_url field.");
  return problems.length ? "Please fix the newsletter: " + problems.slice(0, 4).join(" ") : null;
}

/** What is kept on the conversation's item: enough to show a card and reach the two files, never the stories. */
const fileLink = z.object({
  file_id: z.string().regex(/^doc_[a-f0-9]{16}$/),
  name: z.string().max(200),
  href: z.string().regex(/^\/api\/items\/itm_\w{1,40}\/newsletter-file\?file=doc_[a-f0-9]{16}$/),
  bytes: z.number().int().nonnegative(),
}).strict();
export const NEWSLETTER_ITEM = z.object({
  name: z.string().max(60),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  date_line: z.string().max(60),
  issue_number: z.number().int().optional(),
  lead: z.string().max(160),
  stories: z.number().int().min(0),
  sections: z.array(z.string().max(40)).max(6),
  quick_hits: z.number().int().min(0),
  pdf: fileLink.optional(),
  page: fileLink.optional(),
  pdf_problem: z.string().max(300).optional(),
}).strict();
export type NewsletterItem = z.infer<typeof NEWSLETTER_ITEM>;
