// How voice calls work, changed by asking a bot (11 December 2026): talking fast (voice.fast_talk, gateway/fastTalk.ts)
// and quicker thinking (conversation.quick_thinking: his own lines, typed as well as spoken, since later that day); answers
// said as they are written (voice.speak_as_written, added the same day). All are off until the owner asks; only his own
// words change them.
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { TurnCtx } from "../../brain/turn.js";
import { getSettings, updateSettings } from "../../store/settings.js";
import { ownerRequested } from "../turns/requester.js";

const reply = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });
const current = () => {
  const s = getSettings();
  return { fast_talk: s["voice.fast_talk"], quick_thinking: s["conversation.quick_thinking"], speak_as_written: s["voice.speak_as_written"] };
};

export function callSettingsTools(ctx: TurnCtx) {
  return [
    tool("call_settings", "Read or change how voice calls work, only when the owner asks. fast_talk on: on a call, your voice answers ordinary talk at once by itself (small talk, the time, a sum, saying something again) and everything else still comes to you (\"talk fast\"); off: every line comes to you, as calls worked before (\"go back to how you talked before\"). It applies from the next call. quick_thinking on: your own replies to his messages, typed as well as spoken, think at medium effort, so they come sooner; work you take away keeps your own effort, and he can still say \"think harder\" for one request. speak_as_written on: on a call, your answer is said a sentence at a time as you write it, so it starts sooner (\"start answering sooner\"); off: it is said once it is complete. Give no values to read them all.", {
      fast_talk: z.boolean().optional(), quick_thinking: z.boolean().optional(), speak_as_written: z.boolean().optional(),
    }, async (args) => {
      const patch = {
        ...(args.fast_talk !== undefined ? { "voice.fast_talk": args.fast_talk } : {}),
        ...(args.quick_thinking !== undefined ? { "conversation.quick_thinking": args.quick_thinking } : {}),
        ...(args.speak_as_written !== undefined ? { "voice.speak_as_written": args.speak_as_written } : {}),
      };
      if (!Object.keys(patch).length) return reply(current());
      if (ctx.test) return reply({ ...current(), note: "Test run: no settings changed." });
      if (ctx.background || ctx.external.size || ownerRequested(ctx.turn.job_id) === false) return reply({ error: "Only the owner's own request can change how calls work. Ask in a fresh turn." });
      updateSettings(patch, "brain");
      return reply({ ...current(), note: args.fast_talk !== undefined ? "Changed. Talking fast applies from the next call." : "Changed." });
    }),
  ];
}
