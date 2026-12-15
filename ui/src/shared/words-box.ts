/**
 * Where spoken words go in the message box. The first draft goes after whatever is in it, where the written-up words
 * have always gone; each later draft, and then the written-up words, replace it where it sits, so anything typed before
 * or after it is left alone. If he changes the drafted words themselves, the drafts stop and the written-up words go at
 * the end, as they did before there were live words (his typing always wins). caret: where his caret is while the box
 * has focus, or null to leave it alone; the answer says where it goes (null: leave it).
 */
export function wordsBox() {
  let shown = "", lost = false;
  const put = (current: string, words: string) => {
    if (!shown) { const head = current.trimEnd(); return { value: head ? `${head} ${words}` : words, at: head ? head.length + 1 : 0, end: current.length }; }
    const at = current.lastIndexOf(shown);
    return at < 0 ? null : { value: current.slice(0, at) + words + current.slice(at + shown.length), at, end: at + shown.length };
  };
  return {
    draft(current: string, words: string, caret: number | null) {
      if (lost || !words) return null;
      const next = put(current, words);
      if (!next) { lost = true; return null; }
      // A caret at the end follows the words; one in his own words stays; one after the draft moves with it.
      const after = next.at + words.length, moved = caret === null ? null
        : !shown ? (caret >= current.trimEnd().length ? after : caret)
        : caret <= next.at ? caret : caret >= next.end ? caret + next.value.length - current.length : after;
      shown = words;
      return { value: next.value, caret: moved };
    },
    final(current: string, words: string) {
      const next = !lost && shown ? put(current, words) : null;
      if (next) return { value: next.value, caret: next.at + words.length };
      const value = [current.trimEnd(), words].filter(Boolean).join(" ");
      return { value, caret: value.length };
    },
  };
}
