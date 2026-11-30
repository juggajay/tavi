import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { execFile } from "node:child_process";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { getSecret, putSecret, deleteSecret } from "../store/secrets.js";

type Saved = { client?: OAuthClientInformationMixed; tokens?: OAuthTokens; verifier?: string; redactions?: string[] };
export const callbackUrl = "http://127.0.0.1:3107/connections/callback";
export const secretName = (id: string) => `connection:${id}`;
export const forgetSignIn = (id: string) => deleteSecret(secretName(id));
export function redact(id: string, text: string) {
  const saved = getSecret<Saved>(secretName(id));
  for (const value of saved?.redactions ?? []) {
    if (value) {
      text = text.split(JSON.stringify(value).slice(1, -1)).join("[sign-in removed]");
      text = text.split(value).join("[sign-in removed]");
    }
  }
  return text;
}
export class SignInProvider implements OAuthClientProvider {
  readonly redirectUrl = callbackUrl;
  readonly clientMetadata = { client_name: "Tavi", redirect_uris: [callbackUrl], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
  private active = true;
  readonly saveClientInformation?: (client: OAuthClientInformationMixed) => void;
  constructor(readonly id: string, private redirect?: (url: URL) => Promise<void>, private nonce = "") {
    if (redirect) this.saveClientInformation = client => this.save({ client });
  }
  stop() { this.active = false; }
  private read() { return getSecret<Saved>(secretName(this.id)) ?? {}; }
  private save(patch: Partial<Saved>) {
    if (!this.active) throw new Error("Sign-in stopped.");
    const next = { ...this.read(), ...patch };
    const values = [next.tokens?.access_token, next.tokens?.refresh_token, next.client?.client_id, next.client && "client_secret" in next.client ? next.client.client_secret : undefined, next.verifier].filter((s): s is string => !!s);
    next.redactions = [...new Set([...(next.redactions ?? []), ...values])].sort((a, b) => b.length - a.length);
    putSecret(secretName(this.id), next);
  }
  state() { return this.nonce; }
  clientInformation() { return this.read().client; }
  tokens() { return this.read().tokens; }
  saveTokens(tokens: OAuthTokens) { this.save({ tokens }); }
  saveCodeVerifier(verifier: string) { if (!this.redirect) throw new Error("Sign in again on the PC."); this.save({ verifier }); }
  codeVerifier() { const v = this.read().verifier; if (!v) throw new Error("Sign-in expired."); return v; }
  async redirectToAuthorization(url: URL) {
    if (!this.redirect) throw new Error("Open Connections on the PC and sign in again.");
    if (url.protocol !== "https:" || url.username || url.password) throw new Error("The sign-in address is not supported.");
    await this.redirect(url);
  }
  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery") {
    if (scope === "all") forgetSignIn(this.id);
    else if (scope === "client") this.save({ client: undefined });
    else if (scope === "tokens") this.save({ tokens: undefined });
    else if (scope === "verifier") this.save({ verifier: undefined });
  }
}

export class SignInAttempt {
  readonly state = randomBytes(32).toString("hex");
  readonly code: Promise<string>;
  private server?: Server;
  private timer?: ReturnType<typeof setTimeout>;
  private resolve!: (code: string) => void;
  private reject!: (error: Error) => void;
  private used = false;
  private controller = new AbortController();
  readonly signal = this.controller.signal;
  constructor(private open: (url: string) => Promise<void> = openBrowser, private timeout = 5 * 60_000) {
    this.code = new Promise((resolve, reject) => { this.resolve = resolve; this.reject = reject; });
    void this.code.catch(() => undefined);
  }
  async listen() {
    this.server = createServer((req, res) => {
      let u: URL;
      try { u = new URL(req.url ?? "/", callbackUrl); }
      catch { res.writeHead(400).end("That return address is not valid."); return; }
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Referrer-Policy", "no-referrer");
      if (req.method !== "GET" || req.headers.host !== "127.0.0.1:3107" || u.origin !== new URL(callbackUrl).origin || u.pathname !== "/connections/callback") { res.writeHead(404).end("This page is not available."); return; }
      const code = u.searchParams.get("code");
      if (this.used || u.searchParams.getAll("state").length !== 1 || u.searchParams.get("state") !== this.state || !code || code.length > 4096 || u.searchParams.getAll("code").length !== 1 || u.searchParams.has("error")) {
        res.writeHead(400).end("Sign-in did not match. Start again from Connections."); this.cancel("Sign-in did not match. Start again from Connections."); return;
      }
      this.used = true;
      res.end("Sign-in received. You can return to Tavi.");
      this.close(); this.resolve(code);
    });
    await new Promise<void>((resolve, reject) => { this.server!.once("error", reject); this.server!.listen(3107, "127.0.0.1", resolve); });
    this.timer = setTimeout(() => this.cancel("Sign-in took too long. Start again from Connections."), this.timeout);
  }
  async redirect(url: URL) { await this.open(url.href); }
  private close() { clearTimeout(this.timer); this.server?.close(); this.server?.closeAllConnections(); }
  cancel(message = "Sign-in cancelled.") { this.used = true; this.controller.abort(); this.close(); this.reject(new Error(message)); }
}
async function openBrowser(url: string) {
  if (process.platform !== "win32") throw new Error("Open this connection on the PC.");
  await new Promise<void>((resolve, reject) => execFile("explorer.exe", [url], { windowsHide: true }, e => e ? reject(new Error("The browser could not be opened.")) : resolve()));
}
