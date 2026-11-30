import { z } from "zod";
import { isIP } from "node:net";

export const HANDLE = /^vault_[a-f0-9]{12}$/;
export function siteOrigin(value: unknown): string {
  try {
    if (typeof value !== "string" || value.length > 2000 || /[\s\x00-\x1f\\]/.test(value) || !value.startsWith("https://")) throw new Error();
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || !url.hostname.includes(".") ||
      isIP(url.hostname.replace(/^\[|\]$/g, "")) || !/^[a-z0-9.-]+$/i.test(url.hostname)) throw new Error();
    return url.origin;
  } catch { throw new Error("Use a secure site address with a host name and no sign-in details."); }
}
const text = (max: number) => z.string().min(1).max(max).regex(/^[^\r\n\u2028\u2029\0]+$/);
export const LOGIN_INPUT = z.object({ label: text(80), origin: z.string(), type: z.enum(["email", "phone", "username"]), identifier: text(200), password: text(500) }).strict();
export type LoginInput = z.infer<typeof LOGIN_INPUT>;
export type Login = { id: string; kind: "login"; label: string; origin: string; created_at: string; identifier: string; identifier_type: "email" | "phone" | "username" } | { id: string; kind: "other" };
// Pick each field. Neither extra engine fields nor other kinds may reach a screen.
export function loginList(value: unknown): Login[] {
  if (!Array.isArray(value) || value.length > 1000) throw new Error("The saved login list could not be read.");
  return value.map(i => {
    if (!i || typeof i !== "object" || typeof i.id !== "string" || !HANDLE.test(i.id)) throw new Error("The saved login list could not be read.");
    if (i.kind !== "login") return { id: i.id, kind: "other" };
    const row = z.object({ label: text(80), identifier: text(200), identifier_type: z.enum(["email", "phone", "username"]), created_at: z.string().max(80).refine(s => Number.isFinite(Date.parse(s))) }).safeParse(i);
    if (!row.success) throw new Error("The saved login list could not be read.");
    return { id: i.id, kind: "login", ...row.data, origin: siteOrigin(i.origin) };
  });
}
