// Adapted from Bot HQ (MIT), github.com/nickvasilescu/bot-hq
import { useEffect, useRef } from "react";
import { BotAvatarFor } from "../avatar/BotAvatarFor";
import { useStore, set } from "../store";
import type { TeamBot } from "../types";
import { WorkStrip } from "./WorkStrip";
import { Composer } from "./Composer";
import { Transcript, ConversationNotices } from "./Transcript";
import { presence } from "../lib/presence";
import { Icon } from "./Icon";
export function ChatView() {
  const { bots, selected, transcripts, live, loaded, detailsOpen, engines, setupBot } = useStore();
  // In the project space the same conversation is a slim strip beside the model, with what is picked shown in its box.
  const space = useStore(s => (s.space && s.viewer?.kind === "model") || (s.health !== null && !s.viewer)), chip = useStore(s => s.spaceChip);
  const bot = bots.find(b => b.id === selected);
  // (a first choice whose sign-in has expired while another answers: told once in the conversation, never a standing line here)
  const first = bot ? useStore.getState().subscriptions.find(s => s.provider === bot.primary.provider) : undefined;
  if (!bot) return <main className="chat chat--empty"><div className="first-run"><h1>Your team starts here</h1><p>Add your first bot, then sign in to your own Claude or OpenAI account. Give it a job and it will work alongside you.</p><button className="btn btn--primary" onClick={() => set({ modal: "create" })}>{loaded ? "Add your first bot" : "Add a bot"}</button></div></main>;
  return <main className="chat" aria-label="Chat">{space ? <StripHead bot={bot} /> : <header className="chat__header"><button className="chat__pill" aria-label={`Settings for ${bot.name}`} onClick={() => set({ modal: "bot" })}><BotAvatarFor bot={bot} size={24} /><span className="chat__pill-name">{bot.name}</span></button><div className="chat__header-right">{!detailsOpen && <button className="icon-btn" aria-label="Show details" onClick={() => set({ detailsOpen: true })}><Icon name="sidebar" /></button>}</div></header>}<ConversationNotices rows={transcripts[bot.id]?.rows ?? []} />{(engines[bot.id]?.status === "not_signed_in" || first?.signedIn === false && !first.expired) && <div className="sign-in-start"><p>{first?.expired ? `${bot.name} can't reach ${bot.primary.provider === "anthropic" ? "Claude" : "OpenAI"}: the sign-in has expired.` : `${bot.name}'s subscription is not signed in.`}</p><button className="link-btn" onClick={() => set({ page: "subscriptions", viewer: null })}>Open Subscriptions</button></div>}{setupBot && bot.lead && <div className="setup-conversation"><span>{setupBot === "new" ? "Tell me what your new bot is for." : "Tell me what you'd like to change."}</span><button className="link-btn" onClick={async () => { if (setupBot === "new") set({ modal: "create" }); else { const target = setupBot; await import("../store").then(store => store.selectBot(target)); set({ modal: "bot-card" }); } }}>Fill in the card myself</button></div>}<Transcript key={`transcript-${bot.id}`} bot={bot} rows={transcripts[bot.id]?.rows ?? []} live={live[bot.id]} /><WorkStrip key={`work-${bot.id}`} bot={bot} live={live[bot.id]} /><Composer key={bot.id} bot={bot} running={presence(live[bot.id]).busy && !presence(live[bot.id]).waiting} chip={space ? chip : null} /></main>;
}
/** The strip's top in the project space: who you are working with and on what, and a button to fold it to a narrow rail. */
function StripHead({ bot }: { bot: TeamBot }) {
  const title = useStore(s => s.health !== null && !s.viewer ? "Health" : s.viewer?.title), folded = useStore(s => s.stripFolded);
  const said = useStore(s => s.transcripts[bot.id]?.rows.filter(r => r.body.kind === "message" && r.body.from === "bot").length ?? 0);
  const seen = useRef(said);
  if (!folded) seen.current = said;
  const fold = (on: boolean) => { set({ stripFolded: on }); try { localStorage.setItem("tavi-space-strip", on ? "folded" : "open"); } catch { /* for this visit */ } };
  useEffect(() => { try { if (localStorage.getItem("tavi-space-strip") === "folded") set({ stripFolded: true }); } catch { /* open */ } }, []);
  return <><header className="strip__head"><BotAvatarFor bot={bot} size={30} /><span className="strip__who"><b>{bot.name}</b><small title={title}>Working with you on {title}</small></span><button className="icon-btn strip__fold" aria-label={`Hide ${bot.name}`} aria-expanded={!folded} onClick={() => fold(true)}><Icon name="panel_right" /></button></header>
    <div className="strip__mini"><button className="strip__face" aria-label={`Show ${bot.name}`} aria-expanded={!folded} onClick={() => fold(false)}><BotAvatarFor bot={bot} size={36} />{folded && said > seen.current && <span className="unread-mark" aria-label="New message" />}</button></div></>;
}
