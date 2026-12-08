import { db } from "../store/db.js";
import { ownerNames, readUser } from "../profile/profile.js";
import { namesToHear } from "../profile/voiceCard.js";
import { aboutCard } from "../hq/about.js";
import { listCommitments } from "../store/proactive.js";

// Accents are left out when comparing, so "Zoe" finds "Zoë".
const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}+/gu, "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** `own` is how many of the first texts are his own notes; the rest are files. Left out, every text counts as his own notes. */
export type PrivateWords = { names: string[]; texts: string[] | (() => Iterable<string>); own?: number; open?: boolean };
/**
 * The owner asked for this look-up himself (his conversation, or work he handed over): nothing is held back. He decided
 * this on 8 December 2026: "if I ask it to go and search something, I want it to be able to search it... it needs full
 * access". The checks below still guard look-ups nobody asked for (the bots' own finds, watches, picture prompts).
 */
export const OWNER_ASKED: PrivateWords = { names: [], texts: [], open: true };
export const namesInContext = (text: string) => text.split(/\r?\n/).flatMap((line) => namesToHear(`## People\n- ${line}`)).flatMap((name) => [name, ...name.split(/\s+/).filter((w) => w.length >= 3)]);

/** The names written in some text: runs of capitalised words, as the voice card finds them. */
const namesIn = (text: string) => text.split(/\r?\n/).flatMap((line) => namesToHear(`## People\n- ${line}`, false));
const section = (user: string, name: string) => new RegExp(`^##\\s+${name}\\s*\\n([\\s\\S]*?)(?=^##\\s|(?![\\s\\S]))`, "m").exec(user)?.[1] ?? "";

// Capitalised words that are no one's name. Unlike the voice's list, months and words that are also names (June, May,
// August, Jan, Chase) are not here: a person called June is a person.
const NOT_NAMES = new Set(
  ("i a an the and or but to of in on at for with by from my his her their our its he she they we you it is was " +
    "one two three four five six seven eight nine ten eleven twelve both " +
    "monday tuesday wednesday thursday friday saturday sunday mon tue wed thu fri sat " +
    "mostly runs run works working worked lives lived married current currently jobs job name goes likes prefers wants hates " +
    "short plain no not just always never usually weekends weekend does doing has have had been also only some new main " +
    "heads texts calls before after often today tomorrow morning arvo afternoon evening night am pm " +
    "order book call ring pick send get check buy fix finish pay quote invoice meet see ask email remind " +
    "best old older younger little big eldest oldest youngest late dear close good").split(/\s+/),
);
// Who a person is to him, or what they do: never a name ("Wife: Sarah", "Sarah (wife)", "Dr Lena Vale", "Aunty May").
const ROLES = new Set(
  ("wife husband partner fiance fiancee fiancé fiancée girlfriend boyfriend spouse ex mum mom mother mama mam dad father papa parent parents " +
    "son sons daughter daughters kid kids child children baby babies bub twins brother brothers sister sisters bro sis sibling siblings " +
    "grandma grandpa granny gran grandad grandmother grandfather grandparents nan nana nanna nonna nonno pop pa ma grandson granddaughter grandkids " +
    "aunt aunty auntie uncle cousin cousins nephew niece in-law in-laws stepmum stepdad stepson stepdaughter stepbrother stepsister family " +
    "mate mates friend friends bestie neighbour neighbours neighbor neighbors flatmate housemate roommate " +
    "boss manager supervisor colleague colleagues workmate workmates coworker client clients customer customers apprentice employee staff " +
    "gp doctor dr doc dentist physio chiro nurse midwife vet lawyer solicitor accountant teacher coach tutor therapist psych counsellor " +
    "pharmacist chemist mechanic plumber electrician sparky builder landlord landlady agent mr mrs ms miss mx sir madam").split(/\s+/),
);
const skip = (word: string) => NOT_NAMES.has(word.toLowerCase()) || ROLES.has(word.toLowerCase());
// What may come before a person's name in its sentence: who they are to him and a few little words ("My older sister
// June"). Not a verb or a place word, so "My sister lives in Example Town" names no one.
const BEFORE_NAME = new Set("my our his her their the a an both best old older younger little big eldest oldest youngest late dear close good new and".split(" "));
const before = (word: string) => BEFORE_NAME.has(word.toLowerCase()) || ROLES.has(word.toLowerCase());
/**
 * The names of the people a line speaks of, and nothing else: "Wife: Sarah, nurse at Example Hospital" is Sarah, "Sarah
 * (wife)" is Sarah, "Boss: Ruvo Pell from Example Builders" is Ruvo Pell, "Mia/Theo (kids)" is Mia and Theo. The name
 * comes after a role label and its ":" or " - " when there is one (else before it), stops at a comma, ";", " from ",
 * " at " or "(", and must open its sentence once role and little words are passed ("My sister June"). Brackets hold the
 * name only when nothing else does ("Wife (Sarah)"). A sentence of its own names its own person ("Ruvo's my friend.
 * Nemi helps").
 */
export function peopleIn(line: string): string[] {
  const clean = line.replace(/\s*\(\d{4}-\d{2}-\d{2}[^)]*\)\s*$/, "").replace(/[*_`[\]]+/g, "");
  const label = /^([^:]{1,40}?)\s*(?::|\s[-–—]\s)\s*(.*)$/u.exec(clean);
  for (const part of label ? [label[2], label[1]] : [clean]) {
    // (a sentence ends after a word of two or more small letters, so "J. Lind" and "Dr. Vale" stay whole)
    const found = part.split(/(?<=[\p{Ll}\p{N}]{2}[.!?])\s+(?=\p{Lu})/u).flatMap((sentence) => {
      const head = (text: string) => text.split(/,|;|\(|\s(?:from|at)\s/iu)[0];
      const named = leading(head(sentence));
      return named.length ? named : leading(/\(([^)]*)\)/.exec(sentence)?.[1] ?? "");
    });
    if (found.length) return found;
  }
  return [];
}
/** The name that opens this text once role and little words are passed, and names joined to it by "/", "&", "+" or "and". */
function leading(text: string): string[] {
  const words = [...text.matchAll(/[\p{L}\p{N}][\p{L}\p{M}\p{N}'’-]*/gu)].map((m) => ({ word: m[0].replace(/[-'’]+$/u, "").replace(/['’]s$/u, ""), at: m.index!, end: m.index! + m[0].length }));
  const capital = (n: number) => n < words.length && /^\p{Lu}/u.test(words[n].word);
  const gap = (n: number) => text.slice(words[n].end, words[n + 1]?.at ?? text.length);
  const names: string[] = [];
  let i = 0;
  for (;;) {
    while (i < words.length && before(words[i].word)) i++;
    if (!capital(i)) break;
    // The run: capitalised words with only spaces between them ("Ruvo Pell"), or a title or initial's full stop ("J. Lind"),
    // less any word at either end that is no one's name ("Also Sarah", "Dr Lena Vale").
    let j = i;
    while (capital(j + 1) && (/^[ \t]+$/.test(gap(j)) || (/^\.[ \t]+$/.test(gap(j)) && /^(?:\p{Lu}|St|Mt|Dr|Mr|Mrs|Ms)$/u.test(words[j].word)))) j++;
    let first = i, last = j;
    while (first <= last && skip(words[first].word)) first++;
    while (last >= first && skip(words[last].word)) last--;
    if (first > last) break;
    names.push(words.slice(first, last + 1).map((w) => w.word).join(" "));
    if (/^\s*[/&+]\s*$/.test(gap(j)) && j + 1 < words.length) i = j + 1;
    else if (/^\s+$/.test(gap(j)) && /^and$/i.test(words[j + 1]?.word ?? "") && j + 2 < words.length) i = j + 2;
    else break;
  }
  return names;
}

/**
 * What may not leave the PC in a search or a web address.
 *
 * Names are kept narrow on purpose. They once included every capitalised word in every memory note, and each word of
 * every such name, so one note that said "Australia" or named a card stopped any search with that word in it, and the
 * list grew with every note the bots kept. Now:
 *  - people (his own name, the People in his profile, memory notes about a person, who an open commitment is with):
 *    the whole name and each part of it. Only the person's name is taken (`peopleIn`), never who they are to him or
 *    where they work, so "Wife: Sarah, nurse at Example Hospital" is Sarah alone. A part of two letters ("Jo", "Ed")
 *    counts only from a People line; elsewhere a part needs three;
 *  - what he has named in his profile's Work and Life, his about card and an open commitment's site: the whole name
 *    only, and only when it is more than one word (a single word there is as likely a town or a brand as a secret);
 *  - memory notes' subjects and facts are not a source of names at all. Their wording is still covered: five of his
 *    own words in a row are refused below.
 */
export function privateWords(): PrivateWords {
  const notes = db.prepare("SELECT kind, subject, fact FROM memories WHERE status = 'active'").all() as { kind: string; subject: string; fact: string }[];
  const about = aboutCard();
  const user = readUser();
  const open = listCommitments("open", 30) as { site?: string | null; counterpart?: string | null }[];
  const lines = section(user, "People").split(/\r?\n/).map((line) => line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "")).filter((line) => line.trim());
  // A note about a person with no capitalised name in its subject ("lena") keeps its subject whole.
  const subjects = notes.filter((n) => n.kind === "person").flatMap((n) => { const found = peopleIn(n.subject); return found.length ? found : [n.subject.replace(/\([^)]*\)/g, "").trim()].filter(Boolean); });
  const parts = (name: string, shortest: number) => [name, ...name.split(/\s+/).filter((w) => w.length >= shortest && !skip(w))];
  const people = [...lines.flatMap(peopleIn).flatMap((n) => parts(n, 2)), ...[...ownerNames(user), ...subjects, ...open.flatMap((c) => peopleIn(c.counterpart ?? ""))].flatMap((n) => parts(n, 3))];
  const named = [...namesIn(section(user, "Work")), ...namesIn(section(user, "Life")), ...namesIn(about), ...open.flatMap((c) => namesIn(c.site ?? ""))].filter((n) => /\S\s+\S/.test(n));
  // Read one stored passage at a time. Large files must not all be held in memory.
  function* texts() {
    yield user; yield about;
    for (const n of notes) yield n.fact;
    for (const row of db.prepare("SELECT text FROM doc_parts").iterate()) yield String(row.text);
    for (const row of db.prepare("SELECT body FROM sheet_fts").iterate()) yield String(row.body);
  }
  return { names: [...new Set([...people, ...named])], texts, own: 2 + notes.length };
}

// How much of his own words must be repeated before a query is refused. Three ordinary words in a row turn up in any
// long document, so short matches refused plain public questions ("fire door inspection" is in every door schedule).
const OWN_WORDS = { run: 5, letters: 24 };   // his profile, about card and memory notes
const FILE_WORDS = { run: 8, letters: 40 };  // his files and drawings
const PHONE = /(?<![\d.])(?:\+\d{1,3}[\s().-]*\d(?:[\s().-]*\d){7,11}|\(?0\d\)?(?:[\s.-]?\d){8})(?![\d.])|(?<![\d.])\d{10,}(?![\d.])/;
// A number, a name, then a street word. Words that are also everyday words (way, place, court, drive) count only when
// written as part of a name, with a capital, so "2026 changes to court rules" is not taken for an address.
const STREET = /\b\d{1,5}[a-z]?\s+(?:[\p{L}'-]+\s+){1,3}(?:street|st|road|rd|avenue|ave|lane|crescent|cres|parade|pde|terrace|tce|highway|hwy|boulevard|blvd)\b/iu;
const STREET_NAMED = /\b\d{1,5}[A-Za-z]?\s+(?:\p{Lu}[\p{L}'-]*\s+){1,3}(?:Way|Place|Pl|Court|Ct|Drive|Dr|Ln|Close|Cl)\b/u;

/** Why these words may not leave the PC, or null when they may. `address` is for a web address, where only names,
 *  contact details and hidden text are looked for: an address is not his own writing. */
export function privacyReason(raw: string, known: PrivateWords, kind: "words" | "address" = "words"): string | null {
  if (known.open) return null;
  // Only real %XX codes are read as what they encode: a plain "100% wool" is plain words. What is still encoded after
  // that (encoded twice, or not a letter at all) or invisible is refused, and the refusal names it.
  const s = raw.normalize("NFKC").replace(/(?:%[0-9a-f]{2})+/gi, (codes) => { try { return decodeURIComponent(codes); } catch { return codes; } });
  const hidden = /%[0-9a-f]{2}|[​-‏‪-‮⁦-⁩]/i.exec(s)?.[0];
  if (hidden) return `Use plain words without hidden or encoded text (${hidden.startsWith("%") ? `"${hidden}"` : `an invisible character, U+${hidden.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`}).`;
  if (/@|\b[\w.+-]+\s*\bat\b\s*[\w.-]+\s*\bdot\b\s*\w+/i.test(s)) return "Leave out email addresses and ask about the public subject only.";
  if (PHONE.test(s)) return "Leave out phone numbers and ask about the public subject only.";
  if (kind === "words" && (STREET.test(s) || STREET_NAMED.test(s))) return "Leave out street addresses and ask about the public subject only.";
  const q = ` ${fold(s)} `;
  // (the name is said, so the bot can tell him exactly what was held back and reword it; it already holds the name)
  // (a name with an "s" straight after it is the same name: "Sarahs birthday")
  const name = known.names.find((n) => fold(n).length >= 2 && (q.includes(` ${fold(n)} `) || q.includes(` ${fold(n)}s `)));
  if (name) return `That includes a private name ("${name}"). Replace it with words about the public subject.`;
  if (kind === "address") return null;
  const words = fold(s).split(" ");
  if (words.length < OWN_WORDS.run) return null;
  const all = typeof known.texts === "function" ? known.texts() : known.texts;
  const own = known.own ?? Infinity;
  let seen = 0;
  for (const text of all) {
    const need = seen++ < own ? OWN_WORDS : FILE_WORDS;
    if (words.length < need.run) continue;
    const t = ` ${fold(text)} `;
    for (let i = 0; i + need.run <= words.length; i++) {
      const part = words.slice(i, i + need.run).join(" ");
      if (part.length >= need.letters && t.includes(` ${part} `)) return "That repeats private notes or file text. Write a general question in fresh words.";
    }
  }
  return null;
}
