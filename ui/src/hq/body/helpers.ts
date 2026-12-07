// Reading Health for the desktop's Health space: one hook that loads a route under /api/hq/body and reads it again when
// the PC says those parts changed (a set ticked on the phone shows here as it happens), and the plain words for a fault.
import { useCallback, useEffect, useRef, useState } from "react";
import { body, Offline } from "../../shared/training/api";

export { body };
export const fault = (e: unknown) => e instanceof Offline ? "Can't reach Tavi on this PC just now. Try again in a moment." : (e as Error).message;

/** Load tail (null: nothing yet); parts: which Health changes read it again (every change when empty). */
export function useBody<T>(tail: string | null, parts: readonly string[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ticket = useRef(0);
  const load = useCallback(async () => {
    if (!tail) return;
    const mine = ++ticket.current;
    try { const value = await body<T>(tail); if (mine === ticket.current) { setData(value); setError(null); } }
    catch (e) { if (mine === ticket.current) setError(fault(e)); }
  }, [tail]);
  useEffect(() => { void load(); }, [load]);
  const which = parts.join(",");
  useEffect(() => {
    const changed = (e: Event) => { const p = (e as CustomEvent<string[]>).detail; if (!which || !p?.length || p.some(x => which.split(",").includes(x))) void load(); };
    addEventListener("tavi:body", changed);
    return () => removeEventListener("tavi:body", changed);
  }, [load, which]);
  return { data, error, reload: load, setData };
}

/** "Mon 7 Dec" for a day written 2026-12-07 (the day as it is, whatever this PC's clock zone). */
export const dayName = (day: string, o: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short" }) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-AU", { timeZone: "UTC", ...o });
export const addDay = (day: string, n: number) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const kg = (n: number | null | undefined) => n === null || n === undefined ? "" : String(Math.round(n * 100) / 100);
