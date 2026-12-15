import { createHash } from "node:crypto";
import { db } from "../../store/db.js";
import { gatewayKey, teamGatewayKey, toolboxToken, getBot, botGroups } from "../bots.js";
import { guardClient, type GuardClient } from "../guardClient.js";
import { soulFor, standingFor, turnLines } from "./standing.js";
import { BOT_ID, ENGINE_SILENCE_MS, PORTS, type Bot, type Engine, type EngineChoice, type EngineEvent, type TurnInput } from "../contract.js";
import { EngineParser } from "./parser.js";
import { SessionParser } from "./session-parser.js";
import { Sessions, sessionMarks } from "./sessions.js";
import { defersTools, toolsListing } from "../toolbox/core.js";
import { dropJobAllows, engineQuestion, ENGINE_WAIT_SECONDS } from "./approvals.js";
import { audit } from "../../store/log.js";
import { getSettings } from "../../store/settings.js";
import { engineDown, failure, stopped, type Failure } from "./failures.js";
import { ensureComputer, stopComputer } from "../screens/computer.js";
import { ScreenGuardClient } from "../screens/guard.js";
import { screenPorts } from "../../guard/fence.js";
import { twinName, twinSecret, forgetTwin, separateWork } from "../toolbox/lanes.js";
import { botTurn } from "../toolbox/turns.js";
import { lookUpOffered, modelRefused, openaiChoice } from "../../guest/openaiModels.js";

export type McpServers = Record<string, { url: string; headers: { Authorization: string }; timeout: number; connect_timeout: number }>;
export type HermesMcpServers = (botId: string, options: { baseUrl: string; token: string; servers: string[] }) => McpServers;
type Guard = Pick<GuardClient, "level" | "makeTeam" | "writeTeamFile" | "makeBot" | "writeBotFile" | "startProcess" | "stopProcess"> & Partial<Pick<GuardClient, "events">>;
export type HermesOptions = {
  guard?: Guard; toolboxBaseUrl?: string; hermesMcpServers?: HermesMcpServers; allServers?: readonly string[];
  gatewayUrl?: (bot: Bot) => string; requestTimeoutMs?: number; firstByteMs?: number; inactivityMs?: number; turnTimeoutMs?: number; stopWaitMs?: number; startupMs?: number; pollMs?: number; retryMs?: number;
  /** The wait before sending a turn again to a draining engine (tests); otherwise its Retry-After, 0.5 to 3 seconds. */
  drainWaitMs?: number;
  now?: () => number; busy?: () => boolean; teamGatewayUrl?: string;
  computer?: (bot: Bot) => Promise<void>;
  computerFenced?: (user: string) => Promise<boolean>;
  computerStop?: (bot: Bot) => Promise<void>;
};
export type ProviderLimit = { bot: string; provider: EngineChoice["provider"]; resetsAt: string };
const heldLimits = new Map<string, ProviderLimit>();
export function limits(now = Date.now()): ProviderLimit[] {
  for (const [key, limit] of heldLimits) if (Date.parse(limit.resetsAt) <= now) heldLimits.delete(key);
  return [...heldLimits.values()].map((l) => ({ ...l }));
}
const label = (choice: EngineChoice) => choice.provider === "anthropic" ? "Claude" : choice.provider.startsWith("openai") ? "OpenAI" : "OpenRouter";
type Ready = Awaited<ReturnType<Engine["ready"]>>;

/**
 * Lines every settings file the app writes for the engine carries (the team's root, each bot, each work twin), so the
 * engine (Hermes 1.0.3) never installs, updates or fetches anything from its makers by itself. Every key is in 0.23.5 too.
 * plugins.disabled: the four plugins 1.0.3 installs into every home by itself at each start (plugin-catalog `default:`;
 *   hermes-mobile-app-connector alone is 16 phone tools and hooks on every turn); the installer leaves a home alone when
 *   this list names it (left_core_migration/homes.py). auto_update_check_hours 0: no gateway check for plugin updates
 *   (plugins_cadence.py; 24 otherwise); auto_apply false is the default, said.
 * security.allow_lazy_installs false: no library fetched for a missing feature, no default plugins, no live plugin list
 *   (pm/install.py lazy_installs_allowed, default_plugins.py fetch_policy). The gateway has HERMES_DISABLE_LAZY_INSTALLS
 *   too (box/run-gateway.sh); this covers the engine's own commands run without it. `hermes pm install` still works.
 * telemetry.shared_metrics.enabled false: no usage figures (the default, said).
 * model_catalog.enabled false: no fetch of the makers' model lists every 20 minutes; they feed only the OpenRouter and Nous
 *   pickers. Sign-ins, model names, effort and context sizes don't read it (hermes_cli/model_catalog.py, model_switch.py).
 */
const PLUGINS_OFF = ["plugins:", '  disabled: ["hermes-mobile-app-connector", "google", "qqbot", "weixin"]', "  auto_update_check_hours: 0", "  auto_apply: false"];
const FETCH_OFF = ["security:", "  allow_lazy_installs: false", "telemetry:", "  shared_metrics:", "    enabled: false", "model_catalog:", "  enabled: false"];
/** One compression block. prepare_ahead and codex_responses_native false, as in 0.23.5 (1.0.3: true and "auto": a summary
 *  written ahead in the background, and OpenAI's own shortening on the ChatGPT route instead of the engine's summary).
 *  threshold_tokens only when engine.summarise_at_tokens is set: the engine summarises a long conversation at the lower of
 *  its own share of the model's window and this. */
function compressionLines(): string[] {
  const at = getSettings()["engine.summarise_at_tokens"];
  return ["compression:", "  prepare_ahead: false", "  codex_responses_native: false", ...(at === null ? [] : [`  threshold_tokens: ${at}`])];
}
/** The team root's settings: no tools of its own (each bot is a profile under it), no outside logins, no update checks. */
export function teamConfigYaml(): string {
  return ["platform_toolsets:", "  api_server: []", "auth:", "  adopt_external_logins: false", "updates:", "  check: false", "curator:", "  enabled: false",
    ...PLUGINS_OFF, ...FETCH_OFF, ...compressionLines()].join("\n") + "\n";
}

/** JSON strings are also safe quoted words in YAML. No caller's text becomes a setting name. */
export function configYaml(bot: Bot, servers: McpServers, fenceApplied = false): string {
  if (bot.computer && !fenceApplied) throw new Error("The checks between bots must pass before giving a bot its computer tools.");
  if (bot.computer) {
    screenPorts(bot.box.user, bot.box);
    if (bot.box.user !== `bot-${bot.id}`) throw new Error("The computer must belong to this bot.");
  }
  const q = (text: string) => JSON.stringify(text);
  // OpenAI models as his plan offers them now (src/guest/openaiModels.ts): a name it no longer offers is never written.
  const primary = openaiChoice(bot.primary), fallbacks = bot.fallbacks.map((c) => openaiChoice(c));
  // The session route gives the owner time to read the question and answer: ten minutes, and every card waits that long
  // for him, a job's and his conversation's (engines/approvals.ts ENGINE_WAIT_SECONDS).
  const lines = ["model:", `  default: ${q(primary.model)}`, `  provider: ${q(primary.provider)}`,
    // One turn does a longer job now (no [MORE] rounds, 11 December 2026), so the engine's own cap on tool steps in a
    // turn is said, not left to its version's default (the live 0.23.5: 500; 1.0: none): the same 3,000 as
    // Tavi's own backstop for longer work. The job's time limit and the engine's silence rule end a turn long before.
    "agent:", `  reasoning_effort: ${q(primary.effort || "medium")}`, "  max_turns: 3000",
    ...(fallbacks.length ? ["fallback_providers:", ...fallbacks.flatMap((c) => [`  - provider: ${q(c.provider)}`, `    model: ${q(c.model)}`])] : ["fallback_providers: []"]),
    "platform_toolsets:", bot.computer ? "  api_server: [todo, skills, web, terminal, file, browser, vision]" : "  api_server: [todo, skills]",
    ...(bot.computer ? ["terminal:", '  backend: "ssh"', '  ssh_host: "127.0.0.1"', `  ssh_user: ${q(bot.box.user!)}`, "  ssh_port: 2222",
      `  ssh_key: ${q(`/srv/lh/team/keys/${bot.id}`)}`, `  cwd: ${q(`/home/${bot.box.user}/work`)}`, "browser:", `  cdp_url: ${q(`http://127.0.0.1:${bot.box.cdpPort}`)}`] : []),
    // The look-up sheet (box/lookups) lives where both the engine and a bot's own terminal can read it. A space
    // without the look-up tools has no such folder, and the engine then skips it.
    ...(bot.computer ? ["skills:", '  external_dirs: ["/opt/lh/skills"]'] : []),
    "tools:", "  tool_search:", '    enabled: "off"',
    // Every tool listed up front (tools.listing "all"): a changed listing changes this file, so the engine starts again
    // and asks the toolbox for its tools afresh (it keeps a server's list from when it connected).
    ...(toolsListing() === "all" ? ["# Tavi's toolbox lists every tool up front (tools.listing: all)"] : []),
    "auth:", "  adopt_external_logins: false", "updates:", "  check: false", "approvals:", "  mode: manual", `  timeout: ${getSettings()["engine.route"] === "sessions" ? ENGINE_WAIT_SECONDS : 20}`,
    "memory:", "  memory_enabled: false", "  user_profile_enabled: false", "curator:", "  enabled: false", ...PLUGINS_OFF, ...FETCH_OFF,
    ...(Object.keys(servers).length ? ["mcp_servers:"] : ["mcp_servers: {}"]),
  ];
  for (const [name, server] of Object.entries(servers).sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`  ${q(name)}:`, `    url: ${q(server.url)}`, "    headers:", `      Authorization: ${q(server.headers.Authorization)}`,
      `    timeout: ${server.timeout}`, `    connect_timeout: ${server.connect_timeout}`);
  }
  lines.push(...compressionLines());
  return lines.join("\n") + "\n";
}

/** How many times one turn is sent while the engine answers 503 gateway_draining (it is finishing other work before a
 *  restart, and says "retry shortly" with Retry-After: 1, the same in 0.23.5 and 1.0), before the usual plain failure. */
export const DRAIN_TRIES = 4;
/** The engine's own "draining" answer: 503 with error.code gateway_draining (gateway/platforms/api_server.py). */
function drainingAnswer(status: number, text: string): boolean {
  if (status !== 503) return false;
  try { return (JSON.parse(text) as { error?: { code?: unknown } }).error?.code === "gateway_draining"; } catch { return false; }
}

export class HermesEngine implements Engine {
  readonly kind = "hermes" as const;
  private guard: Guard;
  private queue: Promise<unknown> = Promise.resolve();
  private active = 0;
  private restarting = false;
  private startFailure?: Ready;
  private quietTimer?: ReturnType<typeof setTimeout>;
  private quietOff?: () => void;
  private stopRequested = new Set<string>();
  private clock: () => number;
  constructor(private options: HermesOptions = {}) { this.guard = options.guard || guardClient(); this.clock = options.now || Date.now; }
  private rootUrl() { return this.options.teamGatewayUrl || `http://127.0.0.1:${PORTS.gatewayBase}`; }
  private url(bot: Bot, work = false) {
    this.checkId(bot);
    const profile = work ? { ...bot, id: twinName(bot.id), computer: false } : bot;
    return this.options.gatewayUrl?.(profile) || `${this.rootUrl()}/p/${profile.id}`;
  }
  private checkId(bot: Bot) { if (!BOT_ID.test(bot.id) || ["default", "root", "hermes"].includes(bot.id)) throw new Error("That bot name cannot be used."); }
  private busy() { return this.active > 0 || (this.options.busy?.() ?? false); }
  private allowed(): boolean { return this.guard.level() === "open"; }
  private blocked(): Ready { return { ok: false, reason: "stopped", why: "The safety switch is on. The bot has not been started." }; }
  private pending(): Ready { return this.startFailure ?? { ok: false, reason: "engine_down", why: "The team's settings will take effect when every bot is quiet." }; }
  private async getRoot(route: string, keyed = false, timeout = this.options.requestTimeoutMs ?? 2500): Promise<unknown> {
    const response = await fetch(this.rootUrl() + route, { headers: keyed ? { Authorization: `Bearer ${teamGatewayKey()}` } : {}, signal: AbortSignal.timeout(timeout), redirect: "error" });
    if (!response.ok) throw new Error();
    const text = await response.text();
    return text ? JSON.parse(text) : {};
  }
  private async healthy(timeout?: number): Promise<boolean> { try { await this.getRoot("/health", false, timeout); return true; } catch { return false; } }
  async signedIn(): Promise<Record<string, boolean>> {
    const data = await this.getRoot("/api/model/options", true) as { providers?: { slug?: string; id?: string; provider?: string; authenticated?: boolean }[] };
    return Object.fromEntries((data.providers || []).map((p) => [p.slug || p.id || p.provider || "", p.authenticated === true]));
  }
  async subscriptions() {
    const signed = await this.signedIn();
    const held = this.limits();
    return ([{ provider: "anthropic", name: "Claude" }, { provider: "openai-codex", name: "OpenAI" }] as const).map((s) => ({
      ...s, signedIn: signed[s.provider] === true,
      limitedUntil: held.filter((l) => l.provider === s.provider).map((l) => l.resetsAt).sort().at(-1) ?? null,
    }));
  }
  async ready(bot: Bot): Promise<Ready> {
    if (!this.allowed()) return this.blocked();
    if (this.setting("team:restart-needed") === "yes" || this.restarting) return this.pending();
    if (!await this.healthy()) return { ok: false, reason: "engine_down", why: "The team's engine is not answering." };
    try {
      const signed = await this.signedIn();
      if (!this.allowed()) return this.blocked();
      return signed[bot.primary.provider] ? { ok: true } : { ok: false, reason: "not_signed_in", why: "Sign in to this bot's chosen subscription before asking it to work." };
    } catch { return { ok: false, reason: "engine_down", why: "The bot's engine could not check its sign-in." }; }
  }
  private one<T>(work: () => Promise<T>): Promise<T> {
    const pending = this.queue.then(work); this.queue = pending.catch(() => {}); return pending;
  }
  ensureTeam(): Promise<Ready> { return this.one(() => this.provisionTeam()); }
  ensure(bot: Bot): Promise<Ready> {
    if (!getBot(bot.id)) return Promise.resolve(this.blocked());
    this.stopRequested.delete(bot.id);
    return this.one(() => this.provision(bot));
  }
  private setting(key: string): string | undefined { return (db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined)?.value; }
  private saveSetting(key: string, value: string) { db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, value); }
  private async writeFiles(id: string | null, files: Record<string, string>) {
    const incomplete = `team:incomplete:${id ?? "root"}`;
    for (const [name, content] of Object.entries(files)) {
      if (!this.allowed() || id && this.stopRequested.has(id)) throw new Error();
      const key = `${id === null ? "team" : "bot:" + id}:file:${name}`;
      const hash = createHash("sha256").update(content).digest("hex");
      if (this.setting(key) === hash) continue;
      this.saveSetting(incomplete, "yes");
      if (name !== "SOUL.md") this.saveSetting("team:restart-needed", "yes");
      if (id === null) await this.guard.writeTeamFile(name as "config.yaml" | ".env", content);
      else await this.guard.writeBotFile(id, name as "config.yaml" | ".env" | "SOUL.md", content);
      this.saveSetting(key, hash);
    }
    this.saveSetting(incomplete, "no");
  }
  private async teamFiles() {
    await this.guard.makeTeam();
    await this.writeFiles(null, {
      "config.yaml": teamConfigYaml(),
      ".env": `API_SERVER_ENABLED=true\nAPI_SERVER_KEY=${teamGatewayKey()}\nAPI_SERVER_PORT=${PORTS.gatewayBase}\nAPI_SERVER_HOST=127.0.0.1\n`,
    });
  }
  private async provisionTeam(): Promise<Ready> {
    if (!this.allowed()) return this.blocked();
    try { await this.teamFiles(); return await this.startWhenQuiet(); }
    catch { return this.setupFailed(); }
  }
  private setupFailed(): Ready { return this.allowed() ? { ok: false, reason: "engine_down", why: "The team's engine could not be set up. Check that the safety switch is running." } : this.blocked(); }
  private async provision(bot: Bot): Promise<Ready> {
    const canStart = () => this.allowed() && !this.stopRequested.has(bot.id) && !!getBot(bot.id);
    if (!canStart()) return this.blocked();
    try {
      this.checkId(bot);
      if (getBot(twinName(bot.id))) throw new Error("That work profile name is already in use.");
      const { hermesMcpServers, toolboxBaseUrl, allServers } = this.options;
      if (!hermesMcpServers || !toolboxBaseUrl || bot.servers === "all" && !allServers)
        return { ok: false, reason: "engine_down", why: "The bot's toolbox address and tool list have not been set up yet." };
      const groups = botGroups(bot);
      // What his OpenAI plan offers, asked now if not known (at most half a minute, and never in a test), so the settings
      // file names a model the plan offers.
      if ([bot.primary, ...bot.fallbacks].some((c) => c.provider === "openai-codex")) await lookUpOffered();
      const servers = hermesMcpServers(bot.id, { baseUrl: toolboxBaseUrl, token: toolboxToken(bot.id), servers: groups === "all" ? [...allServers!] : groups });
      await this.teamFiles();
      if (!canStart()) return this.blocked();
      await this.guard.makeBot(bot.id);
      let fenced = false;
      if (bot.computer) {
        await (this.options.computer ?? ensureComputer)(bot);
        if (!canStart()) return this.blocked();
        fenced = this.options.computerFenced ? await this.options.computerFenced(bot.box.user!) :
          (await new ScreenGuardClient().fence(bot.box.user!)).applied;
        if (!fenced) throw new Error("The checks between bots must pass first.");
      } else if (bot.box.user && bot.box.display !== null) await (this.options.computerStop ?? stopComputer)(bot);
      await this.writeFiles(bot.id, {
        "config.yaml": configYaml(bot, servers, fenced),
        ".env": `API_SERVER_ENABLED=true\nAPI_SERVER_KEY=${gatewayKey(bot.id)}\n`,
        "SOUL.md": soulFor(bot),
      });
      if (!canStart()) return this.blocked();
      const twin = twinName(bot.id);
      const twinServers = hermesMcpServers(twin, { baseUrl: toolboxBaseUrl, token: twinSecret(bot.id, "toolbox-token", true)!,
        servers: (groups === "all" ? [...allServers!] : groups).filter((s) => s !== "computers") });
      await this.guard.makeBot(twin);
      await this.writeFiles(twin, {
        "config.yaml": configYaml({ ...bot, computer: false }, twinServers),
        ".env": `API_SERVER_ENABLED=true\nAPI_SERVER_KEY=${twinSecret(bot.id, "gateway-key", true)}\n`,
        "SOUL.md": soulFor(bot),
      });
      if (!canStart()) return this.blocked();
      return await this.startWhenQuiet(canStart);
    } catch { return this.setupFailed(); }
  }
  private scheduleQuiet(wait = 100) {
    if (this.quietTimer) return;
    this.quietTimer = setTimeout(() => {
      this.quietTimer = undefined;
      if (this.setting("team:restart-needed") !== "yes") return;
      if (!this.allowed()) {
        if (this.guard.events) this.quietOff ??= this.guard.events(() => {
          if (!this.allowed()) return;
          this.quietOff?.(); this.quietOff = undefined; this.scheduleQuiet();
        });
        else this.scheduleQuiet();
        return;
      }
      if (this.busy()) { this.scheduleQuiet(); return; }
      void this.one(() => this.startWhenQuiet());
    }, wait);
    this.quietTimer.unref();
  }
  private async startWhenQuiet(canStart = () => this.allowed()): Promise<Ready> {
    if (!canStart()) return this.blocked();
    if (db.prepare("SELECT key FROM settings WHERE key LIKE 'team:incomplete:%' AND value='yes' LIMIT 1").get()) return this.setupFailed();
    const changed = this.setting("team:restart-needed") === "yes";
    if (changed && this.busy()) { this.scheduleQuiet(); return this.pending(); }
    this.restarting = true;
    try {
      const healthy = await this.healthy();
      if (!canStart()) return this.blocked();
      // A turn may have started while the health reply was on its way.
      if (changed && this.busy()) { this.scheduleQuiet(); return this.pending(); }
      // Stop it for changed settings, and also when it is not answering: its program can be running without its
      // port (it starts, finds the port held for a moment, gives the port up for good and stays alive), and asking
      // the guard to start a program that is already running changes nothing.
      // Never while a bot is working: one slow health reply must not end a turn. It is tried again when the team is quiet.
      if (changed || (!healthy && !this.busy())) await this.guard.stopProcess("lh-team");
      if (!canStart()) return this.blocked();
      if (!healthy || changed) await this.guard.startProcess("lh-team");
      // The real engine has taken 99 seconds to answer. While this waits, no other bot's set-up goes on to its
      // screen check, which holds the engine's port for its own seconds: at 90 the wait ended just before the
      // engine tried to take the port, and the check had it.
      const end = Date.now() + (this.options.startupMs ?? 240_000);
      do {
        if (!canStart()) return this.blocked();
        if (await this.healthy(Math.max(1, Math.min(this.options.requestTimeoutMs ?? 1500, end - Date.now())))) {
          if (!canStart()) return this.blocked();
          this.saveSetting("team:restart-needed", "no");
          this.startFailure = undefined;
          return canStart() ? { ok: true } : this.blocked();
        }
        if (Date.now() >= end) break;
        await new Promise((resolve) => setTimeout(resolve, Math.min(this.options.pollMs ?? 1000, Math.max(0, end - Date.now()))));
      } while (Date.now() < end);
      this.startFailure = { ok: false, reason: "engine_down", why: "The team's engine did not start in time. I'll try again shortly." };
      if (canStart()) { this.saveSetting("team:restart-needed", "yes"); this.scheduleQuiet(this.options.retryMs ?? 20_000); }
      return this.startFailure;
    } catch {
      // The engine may have been stopped for its restart and then not started (the switch refused, or did not
      // answer). Nothing else would try again, and every bot would stay off until the app was restarted. So try
      // again shortly, for as long as the switch allows it.
      if (canStart()) { this.saveSetting("team:restart-needed", "yes"); this.scheduleQuiet(this.options.retryMs ?? 20_000); }
      return this.setupFailed();
    }
    finally { this.restarting = false; }
  }
  async stop(bot: Bot): Promise<void> {
    this.stopRequested.add(bot.id);
    await this.one(async () => {
      if (this.busy()) throw new Error("Wait until every bot is quiet before stopping the team's engine.");
      clearTimeout(this.quietTimer); this.quietTimer = undefined;
      this.quietOff?.(); this.quietOff = undefined;
      await this.guard.stopProcess("lh-team");
    });
  }
  async restart(bot: Bot): Promise<Ready> {
    if (!this.allowed()) return this.blocked();
    this.saveSetting("team:restart-needed", "yes");
    return this.ensure(bot);
  }
  async remove(bot: Bot) {
    this.stopRequested.add(bot.id); await this.queue;
    forgetTwin(bot.id);
    const twin = twinName(bot.id);
    for (const name of ["config.yaml", ".env", "SOUL.md"]) db.prepare("DELETE FROM settings WHERE key=?").run(`bot:${twin}:file:${name}`);
    db.prepare("DELETE FROM settings WHERE key=?").run(`team:incomplete:${twin}`);
    if (bot.box.user && bot.box.display !== null) await (this.options.computerStop ?? stopComputer)(bot);
  }
  limits() { return limits(this.clock()); }
  async run(bot: Bot, input: TurnInput, on: (event: EngineEvent) => void, signal: AbortSignal): Promise<void> {
    if (!getBot(bot.id) || this.stopRequested.has(bot.id) || input.lane === "work" && (!separateWork(bot) || !twinSecret(bot.id, "gateway-key"))) { on(stopped()); return; }
    if (signal.aborted || !this.allowed()) { on(stopped()); return; }
    if (this.restarting || this.setting("team:restart-needed") === "yes") { on(engineDown()); return; }
    this.active++;
    try { await this.runTurn(bot, input, on, signal); }
    finally { this.active--; if (this.setting("team:restart-needed") === "yes") this.scheduleQuiet(); }
  }
  private async runTurn(bot: Bot, input: TurnInput, on: (event: EngineEvent) => void, signal: AbortSignal): Promise<void> {
    const sessionRoute = getSettings()["engine.route"] === "sessions";
    try {
      if (signal.aborted || !this.allowed()) { on(stopped()); return; }
      // An OpenAI model his plan no longer offers is never sent (src/guest/openaiModels.ts).
      let choices = [input.choice, ...bot.fallbacks].map((c) => openaiChoice(c)).filter((c, i, all) => all.findIndex((a) => a.provider === c.provider) === i);
      const limited = this.limits().filter((l) => l.bot === bot.id);
      choices = choices.filter((c) => !limited.some((l) => l.provider === c.provider));
      if (!choices.length) {
        on({ type: "failed", reason: "limit", message: "The chosen services have reached their usage limits.", resetsAt: limited.map((l) => l.resetsAt).sort()[0] });
        return;
      }
      if (choices[0].provider !== input.choice.provider) on({ type: "status", text: `${label(input.choice)}'s limit is reached, carrying on with ${label(choices[0])}.` });
      for (let attempt = 0, swapped = false; attempt < Math.min(2, choices.length); attempt++) {
        let canReplay = true;
        const choice = choices[attempt];
        const request = sessionRoute ? this.sessionRequest.bind(this) : this.request.bind(this);
        const result = await request(bot, { ...input, choice }, (event) => {
          if ((event.type === "text" && event.delta) || (event.type === "tool" && event.phase === "start")) canReplay = false;
          on(event);
        }, signal);
        if (!result) return;
        // OpenAI refused the model: it no longer offers it on his plan. Said once (the problem list and a line in the
        // lead's conversation), and this turn tried once more on the model the plan offers in its place.
        const gone = result.refusedModel;
        if (gone) {
          const instead = await modelRefused(gone, { bot: bot.id, where: "bot turn", test: botTurn(bot.id, input.lane === "work" ? "work" : "chat")?.test === true });
          if (instead) choices = choices.map((c) => c.provider === "openai-codex" && c.model === gone ? { ...c, model: instead } : c);
          if (!swapped && canReplay && instead && choice.provider === "openai-codex" && choice.model === gone && !signal.aborted && this.allowed()) {
            swapped = true;
            on({ type: "status", text: `OpenAI no longer offers ${gone} on your plan, carrying on with ${instead}.` });
            attempt--; continue;
          }
        }
        if (result.reason === "limit") {
          const resetsAt = result.resetsAt && Date.parse(result.resetsAt) > this.clock() ? result.resetsAt : new Date(this.clock() + 15 * 60000).toISOString();
          heldLimits.set(`${bot.id}:${choice.provider}`, { bot: bot.id, provider: choice.provider, resetsAt });
        }
        if (canReplay && attempt === 0 && choices[1] && (result.reason === "limit" || result.reason === "not_signed_in" || gone) && !signal.aborted && this.allowed()) {
          on({ type: "status", text: gone ? `OpenAI no longer offers ${gone} on your plan, carrying on with ${label(choices[1])}${choices[1].provider === "openai-codex" ? ` (${choices[1].model})` : ""}.`
            : `${label(choice)}${result.reason === "limit" ? "'s limit is reached" : " needs a sign-in"}, carrying on with ${label(choices[1])}.` });
          continue;
        }
        on(result);
        return;
      }
    } catch { on(signal.aborted ? stopped() : engineDown()); }
  }
  /** The wait before sending a turn again to a draining engine: its Retry-After, 0.5 to 3 seconds (1 when it gives
   *  none). False when the turn is stopped meanwhile. */
  private drainWait(response: Response, signal: AbortSignal): Promise<boolean> {
    const raw = response.headers.get("Retry-After");
    const ms = this.options.drainWaitMs ?? Math.min(3000, Math.max(500, raw && /^\d+(?:\.\d+)?$/.test(raw) ? Number(raw) * 1000 : 1000));
    return new Promise((resolve) => {
      if (signal.aborted) return resolve(false);
      const done = (ok: boolean) => { clearTimeout(timer); signal.removeEventListener("abort", stop); resolve(ok); };
      const stop = () => done(false);
      const timer = setTimeout(() => done(true), ms);
      signal.addEventListener("abort", stop, { once: true });
    });
  }
  private streamClock(controller: AbortController) {
    let idle = setTimeout(() => controller.abort(), this.options.firstByteMs ?? 30000);
    const deadline = setTimeout(() => controller.abort(), this.options.turnTimeoutMs ?? 30 * 60000);
    return {
      activity: () => {
        clearTimeout(idle);
        // Allow the existing ten-minute tool wait and its connection time before treating silence as a freeze.
        idle = setTimeout(() => controller.abort(), this.options.inactivityMs ?? this.options.firstByteMs ?? ENGINE_SILENCE_MS);
      },
      close: () => { clearTimeout(idle); clearTimeout(deadline); },
    };
  }
  /**
   * Answers one waiting question. The engine takes an answer only when it names the question and the turn's generation
   * exactly, and it publishes both on the run, so they are read from there first. An engine that publishes neither
   * gets the plain form. Returns the engine's status for the answer.
   */
  private async answerQuestion(base: string, headers: Record<string, string>, run: string, id: string, choice: "once" | "deny"): Promise<number> {
    const at = base + `/v1/runs/${encodeURIComponent(run)}`, wait = () => AbortSignal.timeout(this.options.requestTimeoutMs ?? 10000);
    let body: Record<string, unknown> = { choice, ...(id ? { request_id: id } : {}) };
    try {
      const state = await fetch(at, { redirect: "error", headers, signal: wait() });
      const info = state.ok ? await state.json() as { pending_controls?: unknown; execution_generation?: unknown } : (await state.body?.cancel(), undefined);
      const waiting = (Array.isArray(info?.pending_controls) ? info.pending_controls : []).filter((p): p is { prompt_id: string; kind: string } => !!p && p.kind === "approval" && typeof p.prompt_id === "string" && !!p.prompt_id);
      // The named question, or the only one waiting. With several and no name there is no telling which was meant.
      const one = waiting.find(p => p.prompt_id === id) ?? (waiting.length === 1 ? waiting[0] : undefined);
      if (Number.isInteger(info?.execution_generation) && one) body = { request_id: one.prompt_id, execution_generation: info!.execution_generation, choice };
    } catch { /* the plain form is tried */ }
    const answer = await fetch(at + "/approval", { method: "POST", redirect: "error", headers, body: JSON.stringify(body), signal: wait() });
    await answer.body?.cancel();
    return answer.status;
  }
  /**
   * A short note from the app into a running turn (the engine's POST /v1/runs/{id}/steer, Hermes 0.23.5 and 1.0.3
   * gateway/platforms/api_server_runs.py: it reaches the model after the step it is on). Used only to say that a command
   * was refused automatically, or that no answer came: the engine's own words for any "no" are "denied by user", and
   * the owner must never be said to have declined what he never saw. An answer cannot carry words of its own (the engine
   * takes exactly the question, the turn and the choice). Best effort: the status is kept in the record, nothing waits on it.
   */
  private async steerRun(base: string, headers: Record<string, string>, run: string, text: string): Promise<number> {
    const response = await fetch(base + `/v1/runs/${encodeURIComponent(run)}/steer`, { method: "POST", redirect: "error", headers,
      body: JSON.stringify({ text }), signal: AbortSignal.timeout(this.options.requestTimeoutMs ?? 10000) });
    await response.body?.cancel();
    return response.status;
  }
  private async sessionRequest(bot: Bot, input: TurnInput, on: (event: EngineEvent) => void, signal: AbortSignal): Promise<Failure | undefined> {
    const controller = new AbortController();
    const work = input.lane === "work", base = this.url(bot, work);
    const key = work ? twinSecret(bot.id, "gateway-key") : gatewayKey(bot.id);
    if (!key) return stopped();
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${key}` };
    const call = (path: string, method: string, body?: unknown, stream = false) => fetch(base + path, {
      method, redirect: "error", headers: { ...headers, ...(stream ? { Accept: "text/event-stream" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: stream ? controller.signal : AbortSignal.any([controller.signal, AbortSignal.timeout(this.options.requestTimeoutMs ?? 10000)]),
    });
    let run: string | undefined, reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let question: Awaited<ReturnType<typeof engineQuestion>> | undefined;
    const receiveQuestion = (value: Parameters<typeof engineQuestion>[3]) => engineQuestion(bot, work ? "work" : "chat", run!, value, () => this.allowed() && !signal.aborted,
      choice => this.answerQuestion(base, headers, run!, value.id, choice), on, text => this.steerRun(base, headers, run!, text));
    let stopping: Promise<unknown> | undefined;
    const stop = () => {
      if (run) stopping ??= fetch(base + `/v1/runs/${encodeURIComponent(run)}/stop`, { method: "POST", redirect: "error", headers, signal: AbortSignal.timeout(this.options.requestTimeoutMs ?? 10000) }).then(r => r.body?.cancel()).catch(() => {});
    };
    const abort = () => { if (!this.allowed()) void question?.safety(); stop(); question?.close("The turn was stopped."); controller.abort(); };
    signal.addEventListener("abort", abort, { once: true });
    const off = this.guard.events?.(() => { if (!this.allowed()) { dropJobAllows(); void question?.safety(); abort(); } });
    // Summing up the bot's tools takes a moment the first time. Do it before the clock for the engine's first word starts
    // (and the sizes that decide what the toolbox lists up front, which the standing words ask: toolbox/core.ts).
    sessionMarks.tools(bot); defersTools(bot.id);
    const timer = this.streamClock(controller);
    try {
      if (signal.aborted || !this.allowed()) return stopped();
      const sessions = new Sessions(bot, input);
      let record = sessions.current();
      const create = async () => {
        const next = sessions.fresh();
        const response = await call("/api/sessions", "POST", { id: next.session });
        if (!response.ok) throw new Error();
        // The engine answers with the session wrapped in a record; the id is the one sent, so that is what is kept.
        await response.body?.cancel();
        sessions.save(next); return next;
      };
      // A recorded session is not asked about first (until 11 December a GET before every turn): the engine's turn
      // request makes the same check and answers 404 for a session it no longer has, and 409 for one it won't take; then
      // one fresh session, carrying the recent words over, and the turn once more (below). Another model or other tools
      // need no request: current() already gives none for those.
      record ??= await create();
      // A turn goes to a fresh session once at most, for any reason here: it never goes round again.
      let moved = false;
      turn: while (true) {
        let response: Response | undefined;
        for (let attempt = 0, tries = 1; attempt < 2; attempt++) {
          response = await call(`/api/sessions/${encodeURIComponent(record.session)}/chat/stream`, "POST", {
            model: input.choice.model, provider: input.choice.provider, model_options: { reasoning_effort: input.choice.effort || "medium" },
            input: input.images?.length ? [{ type: "input_text", text: input.text }, ...input.images.map((image_url) => ({ type: "input_image", image_url }))] : input.text,
            instructions: standingFor(bot, true) + "\n\n" + turnLines(bot) + input.instructions + sessions.carry(record),
          }, true);
          if (response.ok) break;
          const message = await response.text();
          // the engine is finishing other work: the same turn again, shortly, a few times
          if (drainingAnswer(response.status, message) && tries < DRAIN_TRIES) {
            tries++;
            if (!await this.drainWait(response, controller.signal) || signal.aborted || !this.allowed()) return stopped();
            attempt--; continue;
          }
          if (!moved && (response.status === 404 || response.status === 409)) { moved = true; record = await create(); continue; }
          if (response.status >= 500) return engineDown();
          const retry = response.headers.get("Retry-After");
          const hint = retry && /^\d+$/.test(retry) ? ` Retry in ${retry} seconds.` : retry && Number.isFinite(Date.parse(retry)) ? ` resets at ${new Date(retry).toISOString()}` : "";
          return failure(message + hint, response.status, this.clock());
        }
        if (!response?.ok || !response.body) return engineDown();
        record.carried = 1; sessions.save(record);
        reader = response.body.getReader();
        const parser = new SessionParser(record.session, input.choice, this.clock());
        // (anything passed on or asked: a refusal after it is this turn's own, and the turn is never sent again)
        let shown = false;
        while (true) {
          const { value, done } = await reader.read();
          // (the engine put the words in a queue behind a turn still winding down: it is not down, and saying so helps nobody)
          if (done) return parser.queued ? { type: "failed" as const, reason: "error" as const, message: "The bot was still finishing its last turn. Say that again in a moment" } : engineDown();
          if (value.byteLength) timer.activity();
          let events: ReturnType<SessionParser["push"]>;
          try { events = parser.push(value); }
          finally { run = parser.run; }
          if (signal.aborted || !this.allowed()) {
            if (!this.allowed()) { await question?.safety(); for (const event of events) if (event.type === "question") await receiveQuestion(event.question); }
            stop(); return stopped();
          }
          for (const event of events) {
            if (signal.aborted || !this.allowed()) { if (!this.allowed() && event.type === "question") await receiveQuestion(event.question); stop(); return stopped(); }
            if (event.type === "question") {
              shown = true; question = await receiveQuestion(event.question);
            } else if (event.type === "failed") {
              if (!parser.lost || shown || moved) return event;
              // A turn lost when the engine stopped mid-turn (the safety switch, the PC restarting) is fenced at the
              // engine's next start, and from then on every turn sent to that session is refused unrun, at once, until a
              // person discards the lost one in Hermes' own app: never here. So the conversation moves to a fresh session
              // with the recent words carried over, as for a session the engine no longer has; the lost turn was
              // reported when it ended (turns/index.ts). The engine keeps this refused turn queued behind the lost one
              // and would run it if that were ever discarded, after it had been answered here: its own stop cancels a
              // queued turn (1.0.3 api_server_authority_runs.py 139-149). Best effort; the result is in the record.
              moved = true;
              const from = record.session, refused = run;
              await reader.cancel().catch(() => {}); reader = undefined; run = undefined;
              const cancelled = refused ? await call(`/v1/runs/${encodeURIComponent(refused)}/stop`, "POST").then(async (r) => { await r.body?.cancel(); return r.status; }, () => 0) : null;
              if (signal.aborted || !this.allowed()) return stopped();
              record = await create();
              audit("system", "engine.lost_turn", refused ?? null, { bot: bot.id, lane: work ? "work" : "chat", from, to: record.session, cancelled });
              continue turn;
            } else { shown = true; on(event); }
          }
          if (parser.terminal) {
            if (parser.session !== record.session) { record.session = parser.session; sessions.save(record); }
            if (parser.odd.length) audit("system", "engine.unexpected", run ?? null, { bot: bot.id, seen: parser.odd });
            return;
          }
        }
      }
    } catch (error) {
      if (signal.aborted || !this.allowed()) return stopped();
      if (error instanceof SyntaxError || error instanceof Error && error.message.startsWith("The engine")) { stop(); return failure(""); }
      return engineDown();
    } finally {
      timer.close(); signal.removeEventListener("abort", abort); off?.();
      if (!this.allowed()) await question?.safety();
      question?.close(signal.aborted || !this.allowed() ? "The turn was stopped." : "The turn has ended.");
      if (controller.signal.aborted) stop();
      await stopping; controller.abort(); await reader?.cancel().catch(() => {});
      if (stopping && run) await this.runEnded(base, headers, run);
    }
  }
  /**
   * After a stop: wait until the engine says the run is over. Asking it to stop only starts the stopping. A new turn sent
   * to the same conversation while the old one is still winding down is put in a queue behind it by the engine and never
   * answered here: on a call that was "the engine isn't running", said the moment one request replaced another.
   */
  private async runEnded(base: string, headers: Record<string, string>, run: string) {
    const until = Date.now() + (this.options.stopWaitMs ?? 5000);
    while (Date.now() < until) {
      try {
        const state = await fetch(base + `/v1/runs/${encodeURIComponent(run)}`, { redirect: "error", headers, signal: AbortSignal.timeout(2000) });
        if (!state.ok) { await state.body?.cancel(); return; }
        const status = (await state.json() as { status?: unknown }).status;
        if (typeof status !== "string" || !["queued", "running", "waiting_for_approval"].includes(status)) return;
      } catch { return; }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
  private async request(bot: Bot, input: TurnInput, on: (event: EngineEvent) => void, signal: AbortSignal): Promise<Failure | undefined> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    const off = this.guard.events?.(() => { if (!this.allowed()) abort(); });
    defersTools(bot.id); // its first time takes a moment: before the clock for the engine's first word, as above
    const timer = this.streamClock(controller);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const work = input.lane === "work";
      const key = work ? twinSecret(bot.id, "gateway-key") : gatewayKey(bot.id);
      if (!key) return stopped();
      const body = JSON.stringify({ model: input.choice.model, provider: input.choice.provider,
        model_options: { reasoning_effort: input.choice.effort || "medium" },
        input: input.images?.length ? [{ role: "user", content: [{ type: "input_text", text: input.text }, ...input.images.map((image_url) => ({ type: "input_image", image_url }))] }] : input.text,
        instructions: standingFor(bot) + "\n\n" + turnLines(bot) + input.instructions, conversation: input.conversation, stream: true, store: true });
      let response: Response;
      for (let tries = 1; ; tries++) {
        response = await fetch(this.url(bot, work) + "/v1/responses", {
          method: "POST", redirect: "error", signal: controller.signal,
          headers: { "Content-Type": "application/json", Accept: "text/event-stream", Authorization: `Bearer ${key}` }, body,
        });
        if (response.status !== 503 || tries >= DRAIN_TRIES) break;
        // the engine is finishing other work: the same turn again, shortly, a few times; any other 503 is the engine down
        if (!drainingAnswer(response.status, await response.text())) return engineDown();
        if (!await this.drainWait(response, controller.signal) || signal.aborted || !this.allowed()) return stopped();
      }
      if (!response.ok) {
        if (response.status >= 500) return engineDown();
        const message = await response.text();
        const retry = response.headers.get("Retry-After");
        let hint = message;
        if (retry && /^\d+$/.test(retry)) hint += ` Retry in ${retry} seconds.`;
        else if (retry && Number.isFinite(Date.parse(retry))) hint += ` resets at ${new Date(retry).toISOString()}`;
        return failure(hint, response.status, this.clock());
      }
      if (!response.body) return engineDown();
      reader = response.body.getReader();
      const parser = new EngineParser(input.choice, this.clock());
      while (true) {
        const { value, done } = await reader.read();
        if (done) return engineDown();
        if (value.byteLength) timer.activity();
        if (signal.aborted || !this.allowed()) return stopped();
        for (const event of parser.push(value)) {
          if (signal.aborted || !this.allowed()) return stopped();
          if (event.type === "failed") return event;
          on(event);
        }
        if (parser.terminal) return;
      }
    } catch { return signal.aborted || !this.allowed() ? stopped() : engineDown(); }
    finally {
      timer.close(); signal.removeEventListener("abort", abort); off?.();
      controller.abort();
      await reader?.cancel().catch(() => {});
    }
  }
}
