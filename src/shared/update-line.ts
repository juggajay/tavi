// The one line that tells the owner a newer version of Tavi is available, in the same words wherever it shows: the
// desktop's sidebar, the phone's More sheet and the whats_new tool. `node scripts/tavi.mjs status` keeps its own copy
// (plain JavaScript cannot read this file); tests/unit/update-check.test.ts keeps the two the same.
export const UPDATE_COMMAND = "node scripts/tavi.mjs update";
export const UPDATE_LEAD = "A newer version of Tavi is available. To get it, run this in Tavi's folder on the PC:";
export const UPDATE_LINE = `${UPDATE_LEAD} ${UPDATE_COMMAND}`;
