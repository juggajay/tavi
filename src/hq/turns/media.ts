// What the engine uses to point at a file, taken out of an answer before he sees or hears it (the trim, 18 December
// 2026). Hermes marks a file for its own chat apps with a MEDIA:/path tag; in Tavi that printed as a raw path on his
// screen (docs/v3/NOTES.md, 20 November). A path to a picture in the bots' space, such as a screenshot a bot took of a
// page for its own checking, is of no use to him either. Until now a computer bot was only asked not to write them.
// A path on his own PC (C:\...) and a web address are left alone.

const MEDIA_LINE = /^[ \t>*-]*`?MEDIA:[^\n]*(?:\n|$)/gm;
const MEDIA_TAG = /`?MEDIA:\S+/g;
const IMAGE_EMBED = /!\[[^\]\n]*\]\((?:data:|file:|\/|~\/)[^)\n]*\)/g;
const PICTURE_PATH = /(^|[\s("'])`?(?:~|\/)[^\s"'`()<>]*\.(?:png|jpe?g|gif|webp|bmp)`?(?=$|[\s)"'.,;:!?])/gim;

/** The answer without MEDIA tags, embedded local pictures or paths to pictures in the bots' space. */
export function withoutMedia(text: string): string {
  if (!/MEDIA:|\.(?:png|jpe?g|gif|webp|bmp)\b|!\[/i.test(text)) return text;
  const cleaned = text.replace(MEDIA_LINE, "").replace(MEDIA_TAG, "").replace(IMAGE_EMBED, "").replace(PICTURE_PATH, "$1")
    .replace(/\(\s*\)/g, "").replace(/[ \t]+([.,;:!?])/g, "$1").replace(/[ \t]{2,}/g, " ").replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n");
  return cleaned === text ? text : cleaned.trim();
}
