// The desktop's side of Make… beside a model (shared/model3d-viewer/make-menu.ts): the request goes as his message to
// the bot that made the model, through the same route as the message box (/bots/<id>/messages with this window's
// connection, so the model on screen goes with it), and that bot's conversation is shown so he sees what was asked.
import { MAKE_STOPPED } from "../../../../src/shared/model3d/make";
import type { MakeHost } from "../../shared/model3d-viewer/make-menu";
import { RequestError, request } from "./api";
import { fixtureMode } from "../dev/fixtures";
import { loadRows, set, socketId, useStore } from "../store";

export const desktopMake: MakeHost = {
  target(maker) {
    const s = useStore.getState();
    if (s.safety.level === "paused" || s.safety.level === "killed") return { refusal: MAKE_STOPPED };
    if (!s.connected && !fixtureMode) return { refusal: "Tavi can't reach the PC just now. Try again when it's back." };
    // the bot that made it, while it is on the team; otherwise the one he is talking to
    const bot = s.bots.find((b) => b.id === maker) ?? s.bots.find((b) => b.id === s.selected);
    return bot ? { bot: bot.id, name: bot.name } : { refusal: "There's no bot to ask yet. Add one first." };
  },
  async send(text, bot) {
    if (!bot) throw new Error("There's no bot to ask yet. Add one first.");
    const name = useStore.getState().bots.find((b) => b.id === bot)?.name ?? "That bot";
    try {
      // the menu's words, marked as the app's (by_app): his request, but never his own words for his PC
      await request(`/bots/${encodeURIComponent(bot)}/messages`, "POST", { text, client_id: socketId(), by_app: true });
    } catch (e) {
      const status = e instanceof RequestError ? e.status : 0;
      if (status === 401 || status === 403) throw new Error(`You can't ask ${name} from this screen.`);
      if (status === 409) throw new Error(`${name} isn't taking requests yet. Ask again once it's ready.`);
      throw new Error(e instanceof Error && e.message ? e.message : "Couldn't reach the team. Please try again.");
    }
    // His message shows in that bot's conversation: bring it up, keeping the model open (not on a call: that would end it).
    const s = useStore.getState();
    if (s.selected !== bot && !s.call) {
      set((now) => ({ selected: bot, unread: { ...now.unread, [bot]: false } }));
      try { localStorage.setItem("tavi-hq-bot", bot); } catch { /* the choice lasts for this visit */ }
      void loadRows(bot).catch(() => {});
    }
  },
};
