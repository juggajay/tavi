// How a table is set out on the phone. No screen code here, so it can be tested on its own.
/** A cell with nothing to say: empty, or the dash a schedule prints for "none". */
export const isBlank = (s: string) => /^[\s—–-]*$/.test(s);
/**
 * A table never scrolls sideways on the phone. Two or three columns of short words stay a table, with the words wrapped.
 * Anything wider, or three columns of sentences, is set out one row at a time like an entry in a printed schedule: the
 * first column is the entry's heading and every other column is a labelled line under it.
 */
export function tableStacks(columns: string[], rows: string[][]) {
  if (columns.length >= 4) return true;
  if (columns.length < 3) return false;
  return rows.some((r) => r.some((c) => c.length > 36));
}
/** The column that names each entry of a stacked table: the first of the first three that mostly holds words. */
export function tableLead(columns: string[], rows: string[][]) {
  for (let c = 0; c < Math.min(3, columns.length); c++) {
    const wordy = rows.filter((row) => (row[c] ?? "").trim().length > 3 && !isNum(row[c])).length;
    if (wordy * 2 > rows.length) return c;
  }
  return 0;
}
export const isNum = (s: string) => /^[\s$€£]*[-+]?[\d.,]+\s*(mm|m|kg|%|×.*)?$/.test(s) || /^\$/.test(s.trim());
