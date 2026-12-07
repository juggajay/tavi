// The one-time set-up of the daily packet, in plain steps he can follow on the phone one at a time: shown in the Body
// part's "Set up the daily packet" panel, put on his screen by a bot (watch_setup), and repeated in the owner's guide.
// Checked against Apple's iOS 27 Shortcuts guide and security guide and recent real-device write-ups (docs/v3/NOTES.md
// says what was found). What could not be checked stays marked "to confirm on the phone", and the PC reads the
// packet loosely (packet-parse.ts) so small differences still work.
import { WORKOUTS_ROUTE } from "./watch-words.js";

/** Where the packet goes, after the address his phone uses for Tavi. The key goes in this header; the Text in this field. */
export const PACKET_PATH = "/api/shortcut/watch";
export const KEY_HEADER = "X-Tavi-Key";
export const FORM_FIELD = "packet";
export const SHORTCUT_NAME = "Health to Tavi";
export type Step = { text: string; lines?: string[]; confirm?: boolean };
export type Section = { title: string; steps: Step[] };

/** The two ways in, side by side, honestly. */
export const ROUTES = [
  { name: "The Apple Shortcut (free)", points: ["About 30 minutes to build by hand, once.", "Sends last night's sleep, the recovery measure, yesterday's steps and weight.", "The resting pulse comes a day late (yesterday's, sent this morning).", "No workouts: Shortcuts cannot read them."] },
  { name: "Health Auto Export (paid app)", points: ["A few settings in the app.", "Sends everything, workouts too, often the same day.", "Automations need its Premium: A$2.99 a month, A$9.99 a year or A$39.99 once.", "Two automations: one for health figures, one for workouts."] },
];

/** The sleep pieces' line, made inside the repeat (a bracket is where a variable goes). */
export const PIECE_LINE = "sleep_piece=[Repeat Item: Value] | [Repeat Item: Start Date] | [Repeat Item: End Date]";
/** The Text the shortcut sends (plain lines); [Repeat Results] puts one sleep piece a line. */
export const PACKET_LINES = ["day=[Yesterday]", "steps=[Steps]", "resting_pulse=[Resting]", "weight_kg=[Weight]", "day=[Today]", "hrv_ms=[Recovery]", "[Repeat Results]"];

export const SETUP: Section[] = [
  { title: "Before you start", steps: [
    { text: `On the PC, Health, Body, Set up the daily packet shows the address to send to. It ends in ${PACKET_PATH}.` },
    { text: "Use the key you made for your Siri Shortcut (Settings on the PC, Siri on your iPhone). No key yet: make one there. It is shown once; keep it in the Shortcut only." },
    { text: "On the iPhone: Settings, Apps, Shortcuts, Advanced. Turn on Allow Sharing Large Amounts of Data." },
    { text: "If the phone reaches the PC through a VPN app, turn on that app's VPN On Demand, or the morning run can't reach the PC." },
    { text: "Allow about 30 minutes. A ready-made shortcut can't be made on a Windows PC (an iPhone only takes shortcuts signed through Apple), so it is built once by hand. Once it works, never share its iCloud link: it would carry your key." },
  ] },
  { title: `Build the shortcut, ${SHORTCUT_NAME}`, steps: [
    { text: `In Shortcuts, Library, tap +. If "Describe a shortcut" opens, tap Edit. Name it ${SHORTCUT_NAME}.` },
    { text: "Adjust Date: Get Start of Day of Current Date. Rename the result Today Start." },
    { text: "Adjust Date: Subtract 1 day from Today Start. Rename it Yesterday Start." },
    { text: "Adjust Date: Add 1 day to Today Start. Rename it Tomorrow Start." },
    { text: "Format Date: Today Start, Date Format Custom, yyyy-MM-dd, Time None. Rename it Today." },
    { text: "Format Date: Yesterday Start, the same way. Rename it Yesterday." },
    { text: "Steps. Find Health Samples: Type Steps; Start Date is between Yesterday Start and Today Start; Add Filter: Source contains Watch; Group By Day; Fill Missing off." },
    { text: "If: Health Samples has any value." },
    { text: "Inside the If, Calculate Statistics: Sum. (End If is added for you.) Rename the If Result to Steps." },
    { text: "Resting pulse. Find Health Samples: Type Resting Heart Rate; Start Date is between Yesterday Start and Today Start; Sort by Start Date, Latest First; Limit 1; Unit count/min. Rename the result Resting." },
    { text: "Weight. Find Health Samples: Type Weight; the same Start Date and sort; Limit 1; Unit kg. Rename the result Weight." },
    { text: "Recovery measure. Find Health Samples: Type Heart Rate Variability; Start Date is today; Unit ms." },
    { text: "If: Health Samples has any value." },
    { text: "Inside the If, Calculate Statistics: Average. Rename the If Result to Recovery." },
    { text: "Sleep. Find Health Samples: Type Sleep Analysis; Start Date is between Yesterday Start and Tomorrow Start; Limit off." },
    { text: "Repeat with Each: Health Samples." },
    { text: "Inside the repeat, a Text with this one line, each date set to ISO 8601 with time:", lines: [PIECE_LINE], confirm: true },
    { text: "After End Repeat, a Text with these lines, one each:", lines: PACKET_LINES, confirm: true },
    { text: `Get Contents of URL: the address from the PC. Show More. Method POST. Headers: ${KEY_HEADER}, with your key as its value. Request Body: Form, with one Text field named ${FORM_FIELD} holding the Text from the step before.` },
    { text: "Show Notification: Contents of URL, so you see what Tavi took." },
    { text: "Run it by hand once. Allow every kind of Health data it asks for, and choose Always Allow for the address. It must be by hand: an automation can't ask." },
  ] },
  { title: "Make it run each morning", steps: [
    { text: "On iOS 27: in the shortcut tap Edit, then Automation above the actions. Choose App, pick an app you open every morning, Is Opened. Tap the arrow beside the trigger: Automation on, Confirm Before Run off.", confirm: true },
    { text: `On iOS 26: the Automation tab, +, App, choose the app, Is Opened, Run Immediately, Next, then choose ${SHORTCUT_NAME}.` },
    { text: "Use the app trigger, not Alarm, Sleep or Charger: those can run while the phone is locked, when Health can't be read." },
  ] },
  { title: "Once a day (optional)", steps: [
    { text: "After the Format Date steps, Get Stored Content tavi_sent. If it is Today, Stop This Shortcut. At the very end, Store Content Today as tavi_sent. Without this it simply sends again each time you open the app, which does no harm.", confirm: true },
  ] },
  { title: "Good to know", steps: [
    { text: "The iPhone stops giving out Health data 10 minutes after it locks, so nothing goes overnight. The packet goes the first time you open that app, unlocked." },
    { text: "The resting pulse comes a day late this way: this morning's packet carries yesterday's resting pulse with last night's sleep and recovery measure. Tavi says it as yesterday's." },
    { text: WORKOUTS_ROUTE },
    { text: "If a figure has no data, the others still arrive. Sending twice is fine: a later packet replaces the earlier, and a shorter piece of a night never replaces a longer one." },
    { text: "Tavi reads the first number on each line, so \"52 count/min\" or \"81.4 kg\" is fine.", confirm: true },
  ] },
];
/** The paid alternative, as its help centre describes it (31 Oct 2026). */
export const AUTO_EXPORT_STEPS = [
  "Or use the paid app Health Auto Export instead of building the shortcut.",
  "It is a free download; automations need Premium (A$2.99 a month, A$9.99 a year or A$39.99 once).",
  `Add a REST API automation: URL the address from the PC; HTTP Headers: key ${KEY_HEADER}, value your key; Format JSON; Version 2; Data Type Health Metrics; Date Range Previous 7 Days; Summarize Data on; Time Grouping Day.`,
  "Choose Step Count, Resting Heart Rate, Heart Rate Variability, Sleep Analysis, Weight & Body Mass and Active Energy (more if you like).",
  "Add a second automation the same way with Data Type Workouts: each automation sends one kind.",
  "Set a Sync Frequency. It is a target, not a promise: it only sends while the phone is unlocked.",
];
export const CONFIRM = "(to confirm on the phone)";

/** The steps as a note's rows, one a step (a note's text is short): "Build the shortcut, Health to Tavi 4" and its words. */
export function setupRows(): { label: string; value: string }[] {
  const rows = SETUP.flatMap(s => s.steps.map((st, i) => ({ label: `${s.title} ${i + 1}`.slice(0, 200), value: `${st.text}${st.confirm ? ` ${CONFIRM}` : ""}${st.lines ? `\n${st.lines.join("\n")}` : ""}` })));
  return [...ROUTES.map(r => ({ label: r.name, value: r.points.join(" ") })), ...rows, { label: AUTO_EXPORT_STEPS[0], value: AUTO_EXPORT_STEPS.slice(1).join("\n") }];
}

/** The steps as plain text, for a bot's answer and the guide. address: the full packet address, when known. */
export function setupText(address?: string | null) {
  const out: string[] = ["Send your Watch's figures to Tavi each morning", ""];
  if (address) out.push(`Address: ${address}`, "");
  for (const r of ROUTES) out.push(`${r.name}: ${r.points.join(" ")}`);
  out.push("");
  for (const s of SETUP) {
    out.push(s.title);
    s.steps.forEach((st, i) => {
      out.push(`${i + 1}. ${st.text}${st.confirm ? ` ${CONFIRM}` : ""}`);
      for (const l of st.lines ?? []) out.push(`   ${l}`);
    });
    out.push("");
  }
  out.push(...AUTO_EXPORT_STEPS);
  return out.join("\n");
}
