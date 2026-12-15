// The saved web page of a plan to tap through (src/drawings/tapPlan.ts tapPage builds it into the one .html file): the
// apps' own viewer showing the plan's picture from inside the file, and the same marks and card when a tag is tapped.
// Its data is the page's JSON block; nothing is fetched. There is nothing else to pick, so a pick is let go at once.
import { SheetViewer } from "./viewer";
import { tapThrough } from "./taps";
import type { SheetPayload } from "../../../../src/shared/protocol";

const data = JSON.parse(document.getElementById("plan-data")!.textContent!) as { sheet: SheetPayload; picture: string };
const viewer = new SheetViewer(document.getElementById("plan")!, data.sheet, { picture: data.picture, minSpan: 500, onPick: (_, release) => release?.(), missing: "The plan's picture couldn't be shown." });
viewer.show({}, false);
const plan = tapThrough(viewer, false);
(window as unknown as { __tap?: unknown }).__tap = { viewer, plan };
