import React from "react";
import type { TeamBot } from "../types";
import { useStore } from "../store";
import { presence } from "../lib/presence";
import { BotAvatar } from "./BotAvatar";

// Live state belongs to the connected face; drawing a face needs no gateway or DOM.
export function BotAvatarFor({ bot, size = 36 }: { bot: TeamBot; size?: number }) {
  const live = useStore(s => s.live[bot.id]), level = useStore(s => s.safety.level), guard = useStore(s => s.guard);
  const current = presence(live);
  const busy = level === "open" && guard === "up" && (current.state === "thinking" || current.state === "working");
  return <span className="bot-avatar-state" data-busy={busy}>
    <BotAvatar {...bot.look} size={size} lead={bot.lead} />
    <span className="avatar-thought" aria-hidden="true"><i /><i /><i /></span>
  </span>;
}
