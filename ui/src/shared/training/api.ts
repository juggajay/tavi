// Talking to the PC from the Health pages: plain requests, and an outbox for the workout page that sends each change as
// it happens, in order, and tries again when the connection drops for a moment (the page shows "Not saved yet" until
// the PC has it). Nothing is kept on the phone: a change is sent or it is waiting here, in this page's memory.

export class Offline extends Error {}
/** A request to /api/hq/body/...: the PC's own words when it refuses; Offline when it can't be reached. */
export async function body<T>(tail: string, method = "GET", data?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/hq/body${tail}`, { method, cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json" }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
  } catch { throw new Offline("Can't reach the PC just now."); }
  const value = await response.json().catch(() => ({}));
  if (response.status >= 500 || response.status === 408 || response.status === 429) throw new Offline(value.error ?? "The PC is busy. Trying again.");
  if (!response.ok) throw new Error(value.error ?? "That could not finish. Try again in a moment.");
  return value as T;
}

type Job = { run: () => Promise<unknown>; done?: (value: unknown) => void; failed?: (error: Error) => void };
/** Changes go one at a time, in the order they were made. A change the PC refuses is dropped (and said); one that
 * can't reach it waits and is tried again every few seconds, and as soon as the phone is back online. */
export class Outbox {
  private jobs: Job[] = [];
  private busy = false;
  private timer = 0;
  waiting = false;
  constructor(private change: (pending: boolean, waiting: boolean) => void, private retryMs = 3000) {
    addEventListener("online", this.kick);
  }
  get pending() { return this.jobs.length > 0 || this.busy; }
  /** How many changes are still waiting to reach the PC. */
  get size() { return this.jobs.length; }
  push(job: Job) { this.jobs.push(job); this.change(true, this.waiting); void this.next(); }
  private kick = () => { clearTimeout(this.timer); void this.next(); };
  private async next() {
    if (this.busy) return;
    const job = this.jobs[0];
    if (!job) { this.waiting = false; this.change(false, false); return; }
    this.busy = true;
    try {
      const value = await job.run();
      this.jobs.shift(); this.waiting = false; this.busy = false;
      job.done?.(value);
    } catch (error) {
      this.busy = false;
      if (error instanceof Offline) {
        this.waiting = true; this.change(true, true);
        this.timer = window.setTimeout(this.kick, this.retryMs);
        return;
      }
      this.jobs.shift();
      job.failed?.(error as Error);
    }
    void this.next();
  }
  close() { clearTimeout(this.timer); removeEventListener("online", this.kick); }
  /** Give up on what is still waiting (a newer page reads the PC instead). */
  drop() { this.jobs = []; this.close(); }
}
