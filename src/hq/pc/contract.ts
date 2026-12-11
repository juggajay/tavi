// Open access to the owner's PC: what the three parts share.
//  - the switch (access.ts and its neighbours) keeps the grant, checks who is asking and keeps the record;
//  - the file and command tools (files/, run/) and the hands (hands/) ask it before every action.
// Until the switch is installed, everything here refuses: access is closed.
import { EventEmitter } from "node:events";
import type { SdkMcpToolDefinition } from "@anthropic-ai/claude-agent-sdk";
import type { TurnCtx } from "../../brain/turn.js";

/** 1 look, 2 look and change files, 3 full hands (commands, the screen, the mouse and the keyboard). */
export type Level = 1 | 2 | 3;
/** Access he has opened for one bot. until: when it closes by itself (ms), or null until he closes it. finishing: its
 *  time is up, but a task of his that was running then is still finishing; open for that task only (access.ts). */
export type Grant = { id: string; bot: string; level: Level; openedAt: number; until: number | null; from: "pc" | "phone"; finishing?: boolean };
export type Closed = "owner" | "bot" | "timer" | "restart" | "safety" | "replaced" | "bot-gone";
/** why: plain words for the bot, saying what was refused and what would work. */
export type Gate = { ok: true; grant: Grant } | { ok: false; why: string };
export type Kind = "look" | "change" | "run" | "hands" | "refused";

export interface PcAccess {
  current(): Grant | null;
  /** May this turn act on his PC at this level right now? Asked before every action, never cached. */
  gate(ctx: TurnCtx, need: Level): Gate;
  /** Write the record line before acting; call done when it finished (ok false and words for what went wrong). */
  note(g: Grant, ctx: TurnCtx, tool: string, kind: Kind, words: string): { done(ok: boolean, words?: string): void };
  /** Told when access closes, for whatever reason: stop anything running at once. Returns the way to stop listening. */
  onClose(fn: (g: Grant, why: Closed) => void): () => void;
}

/** "hands" { bot, driving, ownerHasControl, locked } from the hands; "hand-back" { bot } from the switch when he hands control back. */
export const pcEvents = new EventEmitter();

const CLOSED = "Access to his PC is closed. Nothing was done.";
const closed: PcAccess = { current: () => null, gate: () => ({ ok: false, why: CLOSED }), note: () => ({ done() {} }), onClose: () => () => {} };
let access: PcAccess = closed;
export const pcAccess = () => access;
export function setPcAccess(a: PcAccess | null) { access = a ?? closed; }

/**
 * Is this place protected even with access open? real: the full, resolved Windows path. write: the action would change
 * it. Returns plain words for the refusal, naming the place, or null when it may go ahead. Owned by the file tools.
 */
export type Protect = (real: string, write: boolean) => string | null;
let protect: Protect = () => CLOSED;
export const pcProtect = () => protect;
export function setPcProtect(p: Protect | null) { protect = p ?? (() => CLOSED); }

/** One part's tools for a turn. Tool names are fixed by the plan's table. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type PcTools = (ctx: TurnCtx) => SdkMcpToolDefinition<any>[];
