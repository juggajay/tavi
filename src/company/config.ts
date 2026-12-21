// Whether this Tavi is on a company line, and the key it uses there. Off unless the company.line setting names the
// line and this person: a Tavi with no company set up works exactly as before (no tools, no standing words, no loop).
import { getSettings } from "../store/settings.js";

export { SECRET_NAME } from "./names.js";
export type CompanyLine = { hub: string; person: string; runs?: string };
export const companyLine = (): CompanyLine | null => getSettings()["company.line"] ?? null;
export const companyOn = () => companyLine() !== null;
/** The mark a turn's outside words carry when a colleague's message is among them (brain/turn.ts ctx.external). */
export const COLLEAGUE_WORDS = "a colleague's message";
