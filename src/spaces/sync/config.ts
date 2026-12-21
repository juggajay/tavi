// The sync program's settings (Syncthing 2.2.0, run unmodified as a separate program; src/spaces, 21 December 2026).
// Written into its config.xml before every start, then read back through its API after the start and checked: if any
// check fails the program is stopped and the fault said plainly. Nothing here opens Tavi's data.
//
// Locked down: no automatic upgrade, usage reporting refused, crash reporting off, no browser, no announcing on the local
// network, the API on 127.0.0.1 only on a port Tavi picks, an API key Tavi makes, a GUI user and password that nothing
// keeps (the password is not a hash, so no one can log in to the program's own pages; the API still answers its key),
// the device name his first name only (the program's default is the PC's own name, which must never leave the PC), and
// no default folder. To reach the other people's PCs: global discovery, relays and NAT traversal on, listening on the
// program's defaults. Tests and the one-PC guest use "loopback" instead: everything on 127.0.0.1, nothing else reached.
import { randomBytes } from "node:crypto";

export type Network = { kind: "internet" } | { kind: "loopback"; listen: number };
export type LockOptions = { guiPort: number; apiKey: string; name: string; selfId?: string; network: Network };

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The options this Tavi sets, by tag, for a network. */
export function lockedOptions(network: Network): [string, string][] {
  const internet = network.kind === "internet";
  return [
    ["globalAnnounceEnabled", String(internet)],
    ["localAnnounceEnabled", "false"],
    ["relaysEnabled", String(internet)],
    ["natEnabled", String(internet)],
    ["announceLANAddresses", "false"],
    ["startBrowser", "false"],
    ["urAccepted", "-1"],
    ["urSeen", "3"],
    ["autoUpgradeIntervalH", "0"],
    ["upgradeToPreReleases", "false"],
    ["crashReportingEnabled", "false"],
  ];
}

/** config.xml with Tavi's settings written in. */
export function lockConfig(xml: string, o: LockOptions): string {
  if (!/<configuration\b/.test(xml) || !/<options>/.test(xml)) throw new Error("The sync program's settings file is not in the form expected.");
  // The API and its pages: this PC only, Tavi's key, a user and password no one keeps.
  const gui = [
    `<gui enabled="true" tls="false" sendBasicAuthPrompt="false">`,
    `        <address>127.0.0.1:${o.guiPort}</address>`,
    `        <user>tavi-${randomBytes(6).toString("hex")}</user>`,
    `        <password>${randomBytes(24).toString("base64url")}</password>`,
    `        <metricsWithoutAuth>false</metricsWithoutAuth>`,
    `        <apikey>${escape(o.apiKey)}</apikey>`,
    `        <theme>default</theme>`,
    `    </gui>`,
  ].join("\n");
  let out = /<gui\b[\s\S]*?<\/gui>/.test(xml) ? xml.replace(/<gui\b[\s\S]*?<\/gui>/, gui) : xml.replace(/<options>/, `${gui}\n    <options>`);
  // Where it listens, which discovery and STUN servers it uses: one line each, the program's defaults or loopback.
  out = out.replace(/\s*<(listenAddress|globalAnnounceServer|stunServer)>[^<]*<\/\1>/g, "");
  const listen = o.network.kind === "internet" ? "default" : `tcp://127.0.0.1:${o.network.listen}`;
  out = out.replace(/<options>/, `<options>\n        <listenAddress>${listen}</listenAddress>\n        <globalAnnounceServer>default</globalAnnounceServer>\n        <stunServer>default</stunServer>`);
  for (const [tag, value] of lockedOptions(o.network)) {
    const re = new RegExp(`<${tag}>[^<]*</${tag}>`);
    out = re.test(out) ? out.replace(re, `<${tag}>${value}</${tag}>`) : out.replace(/<\/options>/, `    <${tag}>${value}</${tag}>\n    </options>`);
  }
  // Its own name: his first name, never the PC's.
  const top = out.split(/<defaults>/)[0];
  const ids = [...top.matchAll(/<device id="([^"]+)" name="[^"]*"/g)].map((m) => m[1]);
  const self = o.selfId && ids.includes(o.selfId) ? o.selfId : ids.length === 1 ? ids[0] : null;
  if (!self) throw new Error("The sync program's own device could not be found in its settings.");
  out = out.replace(new RegExp(`(<device id="${self}" name=")[^"]*(")`), `$1${escape(o.name)}$2`);
  // No default folder path.
  out = out.replace(/(<defaults>\s*<folder\b[^>]*?\spath=")[^"]*(")/, "$1$2");
  return out;
}

export type ReadBack = {
  options: Record<string, unknown>;
  gui: Record<string, unknown>;
  selfName: string | undefined;
  defaultFolderPath: unknown;
  /** The status the API gave a request with no key. */
  noKey: number;
};
/** What is wrong with the running program's settings, in plain words; empty when all is as Tavi set it. */
export function settingsProblems(r: ReadBack, o: { guiPort: number; name: string; network: Network }): string[] {
  const p: string[] = [];
  const opt = r.options, internet = o.network.kind === "internet";
  const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (opt.urAccepted !== -1) p.push("usage reporting is not refused");
  if (opt.autoUpgradeIntervalH !== 0) p.push("automatic upgrades are not off");
  if (opt.crashReportingEnabled !== false) p.push("crash reporting is not off");
  if (opt.startBrowser !== false) p.push("it would open a browser");
  if (opt.localAnnounceEnabled !== false) p.push("it would announce itself on the local network");
  if (opt.globalAnnounceEnabled !== internet) p.push(internet ? "global discovery is off, so the other PCs could not be found" : "global discovery is on");
  if (opt.relaysEnabled !== internet) p.push(internet ? "relays are off" : "relays are on");
  if (opt.natEnabled !== internet) p.push(internet ? "NAT traversal is off" : "NAT traversal is on");
  if (opt.announceLANAddresses !== false) p.push("it would tell others this PC's local network addresses");
  if (!eq(opt.listenAddresses, [internet ? "default" : `tcp://127.0.0.1:${(o.network as { listen: number }).listen}`])) p.push("it listens somewhere other than Tavi set");
  if (r.gui.address !== `127.0.0.1:${o.guiPort}`) p.push("its API is not on this PC only");
  if (!r.gui.user || !r.gui.password) p.push("its own pages have no user and password");
  if (r.gui.insecureAdminAccess === true || r.gui.insecureSkipHostcheck === true) p.push("its own pages are open");
  if (r.noKey !== 401 && r.noKey !== 403) p.push("its API answered a request with no key");
  if (r.selfName !== o.name) p.push("its device name is not his first name");
  if (r.defaultFolderPath !== "") p.push("it has a default folder path");
  return p;
}
