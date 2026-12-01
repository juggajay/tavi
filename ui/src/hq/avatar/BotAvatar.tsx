import React, { useId, useEffect } from "react";
import type { TeamBot } from "../types";
import { LeadStar } from "./LeadStar";
import { faceSvg } from "../../../../src/shared/faces/render";
import { useStore } from "../store";
import { presence } from "../lib/presence";
export type BotFaceProps = { shape?: string; colour?: string; size?: number; lead?: boolean; ring?: boolean };
export function BotFace({ shape = "pebble", colour = "orange", size = 36, lead = false, ring = false }: BotFaceProps) {
  useEffect(() => { void import("../../shared/brand/browser"); }, []);
  const id = useId(), width = Number.isFinite(size) && size > 0 ? size : 36;
  return <span className="bot-avatar" style={{ width, height: width }}>
    <span style={{ display: "contents" }} dangerouslySetInnerHTML={{ __html: faceSvg(shape, colour, id, width, ring) }} />
    {lead && <span className="bot-avatar__star" role="img" aria-label="Lead bot" style={{ width: width * .27, height: width * .27 }}><LeadStar size={width * .19} /></span>}
  </span>;
}
export const BotAvatar = BotFace;
export function BotAvatarFor({ bot, size = 36 }: { bot: TeamBot; size?: number }) {
  const live = useStore(s => s.live[bot.id]), level = useStore(s => s.safety.level), guard = useStore(s => s.guard);
  const current = presence(live);
  const busy = level === "open" && guard === "up" && (current.state === "thinking" || current.state === "working");
  return <span className="bot-avatar-state" data-busy={busy}>
    <BotAvatar {...bot.look} size={size} lead={bot.lead} />
    <span className="avatar-thought" aria-hidden="true"><i /><i /><i /></span>
  </span>;
}
