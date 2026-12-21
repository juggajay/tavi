// The company line on this PC (21 December 2026): the small shared service that joins the separate Tavis of the people
// in a company. It carries their messages and names one shared folder of files; nothing else is shared.
//
//   node scripts/tavi-company.mjs start                    run the line (loopback only; port in company.json, 3085)
//   node scripts/tavi-company.mjs add <id> --name <Name> --tavi <their Tavi's data folder> [--calls "<name>, <name>"] [--login <name@example.com>]
//   node scripts/tavi-company.mjs remove <id>
//   node scripts/tavi-company.mjs list
//   node scripts/tavi-company.mjs folder [<full path>]     the one shared folder, linked read only in each Tavi
//   node scripts/tavi-company.mjs say --as <person> --to <person> "<words>" [--reply-to <id>] [--urgent]
//   node scripts/tavi-company.mjs log [--person <person>]
//
// add makes the person's secret and writes it straight into their Tavi, never to the screen or a log. See
// docs/v3/NOTES.md, "The company line".
import { register } from "tsx/esm/api";

register();
const { main } = await import("../src/company/hub/cli.ts");
process.exitCode = await main(process.argv.slice(2));
