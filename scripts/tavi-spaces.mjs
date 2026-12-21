// Shared workspaces on this PC (21 December 2026): putting the sync program in place, and a guest to play a second
// person with no Tavi, so shared workspaces can be tried before a second PC exists.
//
//   node scripts/tavi-spaces.mjs install [--zip <file>]      Syncthing 2.2.0, checked against its pinned checksum
//   node scripts/tavi-spaces.mjs guest join <code> --name Ben --home <folder> [--same-pc]
//   node scripts/tavi-spaces.mjs guest run --home <folder> [--for <seconds>]
//   node scripts/tavi-spaces.mjs guest say "<words>" --home <folder> [--to <name>]
//   node scripts/tavi-spaces.mjs guest log --home <folder>
//   node scripts/tavi-spaces.mjs guest drop <file> --home <folder>
//
// Nothing this script loads opens any Tavi's data. See docs/v3/NOTES.md, "Shared workspaces".
import { register } from "tsx/esm/api";

register();
const { main } = await import("../src/spaces/guest/cli.ts");
process.exitCode = await main(process.argv.slice(2));
