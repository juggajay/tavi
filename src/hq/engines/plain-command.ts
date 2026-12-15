// One plain sentence for a command the engine stopped to ask about (11 December 2026): "it doesn't have to send me the
// full command it's going to do, because I don't even know what that command is." A card, its notice and the line said
// on a call lead with this; the command and the engine's own reason sit behind Details.
//
// Built here in code from the engine's flagged reason, never from the command's own words or the model's: the reason is
// one of the engine's fixed descriptions (Hermes DANGEROUS_PATTERNS: 0.23.5 tools/approval.py, 1.0
// approval/detection/patterns.py; e.g. "recursive delete", "script execution via -e/-c flag"; a security scan's finding
// starts "Security scan"). Each kind is matched loosely, so a small change of wording in a later engine still finds it;
// anything not matched gets the plain fallback. Kept free of imports, so both apps could show the same words.

type Kind = { test: RegExp; says: string };
/** First match wins: the more particular kinds come before the general ones. */
const KINDS: Kind[] = [
  // First, whatever else the engine found in the same command: that its check could not read it to the end is why the
  // card comes (the engine joins every finding into one reason with "; ", approval/gate.py _command_findings).
  { test: /too complex to scan|scan fully/, says: "run a command on its own computer that its safety check couldn't read all the way through" },
  { test: /fork bomb/, says: "run something that could overload its own computer" },
  { test: /format filesystem|mkfs|block device|disk copy|\bdd\b/, says: "wipe or copy a whole disk on its own computer" },
  { test: /delete in root|root path/, says: "delete files from the main folders of its own computer" },
  { test: /sql|drop (table|database)|truncate|delete from/, says: "delete saved data in a database on its own computer" },
  { test: /git reset|git clean|uncommitted|untracked/, says: "throw away unsaved changes in a project on its own computer" },
  { test: /git branch.*delete|branch force delete/, says: "delete a project branch on its own computer" },
  { test: /force push|push.*--force|rewrites remote/, says: "overwrite a project's history on the site it is kept on" },
  { test: /recursive delete|\brm\b|find -delete|-exec rm|xargs.*rm|delete|remov/, says: "delete some of its own working files" },
  { test: /remote content|remote script|curl|wget/, says: "run a script straight from the internet on its own computer" },
  { test: /chmod \+x|immediate execution/, says: "make a file runnable and run it on its own computer" },
  { test: /chown|chmod|permission|writable/, says: "change who can open some files on its own computer" },
  { test: /\/etc|system config|system file|sudoers|ssh/, says: "change a system setting on its own computer" },
  { test: /systemctl|service/, says: "stop a service on its own computer" },
  { test: /kill|pkill|process|self-termination/, says: "stop programs running on its own computer" },
  { test: /script execution|-e\/-c|-c flag|-lc|shell command|heredoc|inline|eval|exec/, says: "run a short script on its own computer" },
  { test: /security scan|tirith|homograph|unicode|hidden/, says: "run a command its safety check flagged on its own computer" },
];
/**
 * The three kinds that keep their card even on his own request (the first two added in review, 11 December 2026). All are
 * rare, and none is the everyday noise he asked to be rid of (deletes of working files, short scripts):
 * the engine's security scan found something made to deceive (a look-alike address, hidden characters), which is what
 * words planted on a page look like; a forced push, which overwrites history on an outside site, not on the bot's own
 * computer; and a command the engine's check could not read to the end ("command too complex to scan fully; review
 * before running", Hermes approval/detection/patterns.py), which can hide anything. The engine lets only a person answer
 * that one, once each time (approval/gate.py one_shot), and 1.0 brings it for more commands (15 December 2026).
 */
export function alwaysAsks(reason: string, pattern = ""): boolean {
  return /security scan|tirith|homograph|hidden char|force push|push.*--force|rewrites remote|too complex to scan|scan fully/.test(`${reason} ${pattern}`.toLowerCase());
}

const FALLBACK = "run a command on its own computer that needs your OK";

/** "Pebble wants to delete some of its own working files." */
export function plainCommand(botName: string, reason: string, pattern = ""): string {
  const words = `${reason} ${pattern}`.toLowerCase();
  const kind = KINDS.find((k) => k.test.test(words));
  const name = botName.trim() || "The bot";
  return `${name} wants to ${kind?.says ?? FALLBACK}.`;
}
