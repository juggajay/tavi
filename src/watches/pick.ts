import { createHash } from "node:crypto";
import type { WatchConfig, Value } from "./shape.js";

export const normalText = (text: string) => text.normalize("NFKC").replace(/\s+/g, " ").trim();
export function pickValue(text: string, pick: WatchConfig["pick"], news?: WatchConfig["news"]): Value | null {
  const page = normalText(text);
  if (!page) throw new Error("The page has no readable text.");
  let part = page, number: number | undefined;
  if (pick.kind !== "page") {
    const at = page.toLowerCase().indexOf(normalText(pick.phrase).toLowerCase());
    if (at < 0) return null;
    part = page.slice(at + normalText(pick.phrase).length).trimStart().slice(0, pick.kind === "text" ? pick.characters : 120).trim();
    if (pick.kind === "number") {
      const match = /[-+]?\s*(?:[$£€]\s*)?\d+(?:,\d{3})*(?:\.\d+)?/.exec(part);
      if (!match) throw new Error("The page mentions the phrase but has no number after it.");
      part = match[0].trim(); number = Number(part.replace(/[$£€,\s]/g, ""));
      if (!Number.isFinite(number)) throw new Error("The page's number could not be read.");
    }
  }
  // A whole page is compared in full; only its opening is kept.
  const matched = news && "words" in news ? normalText(part).toLowerCase().includes(normalText(news.words).toLowerCase()) : undefined;
  return { text: part.slice(0, 2000), ...(number === undefined ? {} : { number }), ...(matched === undefined ? {} : { matched }), hash: createHash("sha256").update(number === undefined ? part : String(number)).digest("hex") };
}
export function isNews(old: Value, next: Value, rule: WatchConfig["news"]): boolean {
  if (old.hash === next.hash) return false;
  if (rule.kind === "change") return true;
  if (rule.kind === "above" || rule.kind === "below") {
    const meets = (v: Value) => v.number !== undefined && (rule.kind === "above" ? v.number > rule.figure : v.number < rule.figure);
    return !meets(old) && meets(next);
  }
  const contains = (v: Value) => v.matched ?? normalText(v.text).toLowerCase().includes(normalText(rule.words).toLowerCase());
  return rule.kind === "contains" ? !contains(old) && contains(next) : contains(old) && !contains(next);
}
