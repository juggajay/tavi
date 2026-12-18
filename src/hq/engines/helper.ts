// The coding helper (18 December 2026). He asked to be able to "get one of my agents from Tavi to do the building": a
// bot with a computer hands a build to a helper that works on that same computer, checks the result by running it and
// shows him. The helper is the engine's own (Hermes `delegate_task`, the `delegation` toolset): it needs nothing
// installed and no sign-in of its own, because every profile reads the team's one sign-in file.
//
// - It runs on his OpenAI plan when that is signed in and not found expired, so builds leave his Claude allowance alone,
//   with the bot's own other choices behind it. Otherwise it is not pinned and uses the bot's own model.
// - `gateway_mode: inline`: on the engine's API server a helper left to run in the background hands its result back as a
//   stored line in the session with no new turn to read it (docs: "the client owns the next model turn"), so a job
//   would end at "started" and never see the result. Inline, the job's turn waits for the helper and reads its result,
//   and the turn is still live when the helper's commands ask their question.
// - One level only (a helper cannot start helpers), at most two at once, and nothing restarted by the engine unattended.
// - How the bot runs a build (say it back, brief, check by running, show him, keep the project) is the sheet the engine
//   reads only when a build comes up: box/builds/SKILL.md, at /opt/lh/skills/software/builds.
import type { Bot, EngineChoice } from "../contract.js";
import { OPENAI_MODEL, openaiChoice } from "../../guest/openaiModels.js";
import { isExpired } from "./signins.js";

/** Whether his OpenAI plan can carry the helper now: "usable", or "out" (not signed in, or found expired). */
export type OpenAiState = "usable" | "out";

/**
 * From the engine's sign-in flags (null when the engine could not say) and the expiry Tavi remembers (signins.ts). Not
 * known counts as usable: the helper then has the bot's own choices behind it, and the watch below looks again once
 * the engine answers.
 */
export function openAiState(signed: Record<string, boolean> | null): OpenAiState {
  if (isExpired("openai-codex")) return "out";
  return signed === null || signed["openai-codex"] === true ? "usable" : "out";
}

/** The helper's settings in a bot's config.yaml, for a bot with a computer. JSON strings are safe quoted YAML words. */
export function helperLines(bot: Bot, openai: OpenAiState): string[] {
  const q = (text: string) => JSON.stringify(text);
  const lines = ["delegation:", "  gateway_mode: inline", "  max_spawn_depth: 1", "  max_concurrent_children: 2", "  auto_resume: false"];
  if (openai === "out") return lines;
  const choices = [bot.primary, ...bot.fallbacks];
  // His own OpenAI pick for this bot when it has one, else the everyday model; never a name his plan no longer offers.
  const model = openaiChoice({ provider: "openai-codex", model: choices.find((c) => c.provider === "openai-codex")?.model ?? OPENAI_MODEL }).model;
  const behind = choices.filter((c, i) => c.provider !== "openai-codex" && choices.findIndex((o) => o.provider === c.provider) === i);
  return [...lines, '  provider: "openai-codex"', `  model: ${q(model)}`,
    ...(behind.length ? ["  fallback_providers:", ...behind.flatMap((c: EngineChoice) => [`    - provider: ${q(c.provider)}`, `      model: ${q(c.model)}`])] : ["  fallback_providers: []"])];
}

/** How the watch waits (tests shorten both). gapMs: the least time between two set-ups it makes, whatever happens. */
export const HELPER_WATCH = { waitMs: 5_000, gapMs: 15 * 60_000 };

export type HelperWatchDeps = {
  /** Nothing going on: no call, no bot working or waiting, nothing starting (hq.ts teamQuiet, the sign-in check's rule). */
  quiet(): boolean;
  /** The bots whose helper settings were written for another state of his OpenAI sign-in than now; none when unknown. */
  stale(): Promise<Bot[]>;
  /** Set this bot up again (its settings are written, and the engine restarts when every bot is quiet). */
  apply(bot: Bot): void;
  now?: () => number;
};

/**
 * Sets the bots up again when his OpenAI sign-in changes the helper's settings (a sign-in or sign-out, a new expiry).
 * Never while anything is going on: it waits for the team to be quiet. It cannot go round in a loop: one wait at a time,
 * so changes while it waits are one change; at that moment it compares the settings written with the sign-in as it is
 * then, so a change that flipped back does nothing; and two set-ups are at least gapMs apart.
 */
export function helperWatch(deps: HelperWatchDeps) {
  const now = deps.now ?? Date.now;
  let waiting = false, closed = false, last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const later = () => { timer = setTimeout(() => void look(), HELPER_WATCH.waitMs); timer.unref?.(); };
  const look = async () => {
    timer = undefined;
    if (closed) return;
    if (!deps.quiet() || now() - last < HELPER_WATCH.gapMs) { later(); return; }
    waiting = false;
    let bots: Bot[] = [];
    try { bots = await deps.stale(); } catch { return; }
    if (closed || !bots.length) return;
    // (something began while the engine was asked: wait again, and compare again then)
    if (!deps.quiet()) { waiting = true; later(); return; }
    last = now();
    for (const bot of bots) deps.apply(bot);
  };
  return {
    changed() {
      if (closed || waiting) return;
      waiting = true;
      timer = setTimeout(() => void look(), 0); timer.unref?.();
    },
    close() { closed = true; clearTimeout(timer); },
  };
}
