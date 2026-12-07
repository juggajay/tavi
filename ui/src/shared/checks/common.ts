// What the full-screen checks share: a little markup helper, keeping the screen awake, sending a check to the PC,
// the face tracker on demand, and the test-only lengths the browser tests set before the page loads (never a setting
// he can change).
import type { FaceProgress, FaceTracker } from "./face";

export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => {
  const node = document.createElement(tag); node.textContent = text; if (cls) node.className = cls; return node;
};

type TestLengths = { coverMs?: number; settleMs?: number; recordMs?: number; alertMs?: number };
/** Only the browser tests set this (an init script); the app never does. */
export const testSettings = (): TestLengths => (globalThis as { __taviChecks?: TestLengths }).__taviChecks ?? {};

/** Keeps the screen on while a check runs, where the phone allows it; returns how to let it go. Fails quietly. */
export async function keepAwake(): Promise<() => void> {
  try {
    const lock = await (navigator as Navigator & { wakeLock?: { request(kind: "screen"): Promise<{ release(): Promise<void> }> } }).wakeLock?.request("screen");
    return () => { void lock?.release().catch(() => undefined); };
  } catch { return () => undefined; }
}

export async function postCheck<T>(input: unknown): Promise<T> {
  const response = await fetch("/api/hq/body/checks", { method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(value.error ?? "That could not be sent.");
  return value as T;
}

/**
 * The face tracker (face.ts), fetched from the app's own files only when a check needs it. A browser test may put a
 * scripted one in its place with an init script; the app never does.
 */
export function faceTracker(progress?: FaceProgress): Promise<FaceTracker> {
  const stub = (globalThis as { __taviFace?: () => FaceTracker }).__taviFace;
  return stub ? Promise.resolve().then(stub) : import("./face").then(m => m.loadFace(progress));
}
/** The tracker's files couldn't all be fetched (the connection dropped), rather than the tracker failing to start. */
export const notFetched = (e: unknown) => /^(The connection dropped|The PC didn't send the file)\.$/.test((e as Error)?.message ?? "");
/** "4.2 of 19 MB" (or "4.2 MB" when the size isn't known). */
export const megabytes = (done: number, total: number | null) => { const mb = (n: number) => (n / 1_048_576).toFixed(n < 10 * 1_048_576 ? 1 : 0); return total ? `${mb(done)} of ${mb(total)} MB` : `${mb(done)} MB`; };

/** The phone's platform words as the browser gives them ("iPhone"), sent with a check. */
export function platform() {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  return (nav.userAgentData?.platform || nav.platform || "").slice(0, 200);
}
