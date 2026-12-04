import { shapes, colours } from "./shapes.js";
import { ICONS } from "./icons.js";
import type { BotIcon } from "./types.js";
export const eyeColour = "#FFF1DF";
export function faceDrawing(shape: string) {
  return ICONS.find(icon => icon.id === shape)?.body ?? (Object.hasOwn(shapes, shape) ? shapes[shape as keyof typeof shapes] : shapes.pebble);
}
export function faceEyes(shape: string) {
  return ICONS.find(icon => icon.id === shape)?.eyes ?? (shape === "pebble" || !Object.hasOwn(shapes, shape)
    ? { x: 50, y: 47, gap: 17, r: 3.78 }
    : { x: 50, y: shape === "skimmer" ? 65 : shape === "moon" ? 64 : 56, gap: 16, r: 3.3 });
}
// Highlights follow each crown. The clip also keeps the light out of any holes.
const crowns: Record<string, [number, number, number]> = {
  pebble: [38, 34, 9.5], cobble: [34, 25, 11], skimmer: [34, 51, 12], boulder: [35, 29, 10],
  shard: [42, 28, 8], marble: [35, 29, 10], moon: [63, 39, 8], lozenge: [42, 24, 8], sliver: [61, 37, 8], nugget: [43, 33, 9],
  "ocean-drifters/jellyfish": [34, 26, 11], "breakfast-club/toast": [34, 24, 10], "fruit-bowl/pear": [43, 37, 7],
  "sweet-counter/wrapped-sweet": [43, 29, 9], "night-neighbours/bat": [34, 38, 7], "laundry-day/sock": [59, 30, 8],
  "paper-parade/open-book": [28, 29, 10], "music-room/bell": [38, 36, 8], "space-outing/rocket": [44, 26, 7],
  "pond-pals/turtle": [39, 47, 8], "game-cupboard/gamepad": [30, 31, 8], "odd-company/pocket-yeti": [34, 31, 8],
};
export function faceFinish(shape: string, id: string, body = faceDrawing(shape)) {
  const [x, y, rx] = Object.hasOwn(crowns, shape) ? crowns[shape] : crowns.pebble;
  const rim = shape === "pebble" ? "M75 63C71.5 71 64 75 55 76" : body;
  return `<g data-finish="" clip-path="url(#${id}-clip)"><ellipse data-highlight="" cx="${x}" cy="${y}" rx="${rx}" ry="4.5" fill="#fff" opacity=".32" transform="rotate(-28 ${x} ${y})"/><path data-rim="" d="${rim}" transform="${shape === "pebble" ? "" : "translate(-1.5 -1.5)"}" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round" opacity=".14"/></g>`;
}
// Each caller supplies its own id so a row of faces can share one document.
export function faceContent(shape: string, colour: string, id: string, ring = false, custom?: BotIcon) {
  id = id.replace(/[^a-zA-Z0-9_-]/g, "_");
  const icon = custom ?? ICONS.find(icon => icon.id === shape);
  const body = icon?.body ?? faceDrawing(shape), eyes = icon?.eyes ?? faceEyes(shape);
  const [base, tint] = Object.hasOwn(colours, colour) ? colours[colour as keyof typeof colours] : colours.orange;
  const width = eyes.r * 1.72, height = eyes.r * 3.1;
  const eye = (cx: number, i: number) => {
    const outline = shape === "pebble" || !icon && !Object.hasOwn(shapes, shape)
      ? `<rect x="${cx - width / 2}" y="${eyes.y - height / 2}" width="${width}" height="${height}" rx="${width / 2}"/>`
      : `<circle cx="${cx}" cy="${eyes.y}" r="${eyes.r}" transform="translate(${cx} ${eyes.y}) scale(.86 1.55) translate(${-cx} ${-eyes.y})"/>`;
    return `<clipPath id="${id}-eye-${i}">${outline}</clipPath>${outline.replace(" ", ' data-eye="" ').replace("/>", ` fill="${eyeColour}"/>`)}<circle data-glint="" cx="${cx + width * .18}" cy="${eyes.y - height / 2 + width * .35}" r="${width * .17}" fill="#fff" clip-path="url(#${id}-eye-${i})"/>`;
  };
  return `<defs><radialGradient id="${id}" cx="36%" cy="28%" r="90%"><stop stop-color="${tint}"/><stop offset="1" stop-color="${base}"/></radialGradient><radialGradient id="${id}-shadow"><stop stop-color="#17151d" stop-opacity=".22"/><stop offset="1" stop-color="#17151d" stop-opacity="0"/></radialGradient><clipPath id="${id}-clip"><path d="${body}"/></clipPath><mask id="${id}-holes" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="100"><rect width="100" height="100" fill="white"/>${(icon?.cut ?? []).map(d => `<path d="${d}" fill="black"/>`).join("")}</mask></defs>${shape === "pebble" ? `<ellipse data-shadow="" cx="50" cy="81.5" rx="34" ry="4.5" fill="url(#${id}-shadow)"/>` : ""}<g mask="url(#${id}-holes)"><path data-body="" data-shape="${icon?.id ?? (Object.hasOwn(shapes, shape) ? shape : "pebble")}" d="${body}" fill="url(#${id})" stroke="${ring ? eyeColour : "none"}" stroke-width="3"/><g clip-path="url(#${id}-clip)">${(icon?.marks ?? []).map(d => `<path data-mark="" d="${d}" fill="${base}" opacity=".8"/>`).join("")}</g>${faceFinish(shape, id, body)}${[eyes.x - eyes.gap / 2, eyes.x + eyes.gap / 2].map(eye).join("")}</g>`;
}
export function faceSvg(shape: string, colour: string, id = "face", size = 100, ring = false, custom?: BotIcon) {
  const icon = custom ?? ICONS.find(icon => icon.id === shape);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100" aria-hidden="true" data-face="${icon?.id ?? (Object.hasOwn(shapes, shape) ? shape : "pebble")}"${icon ? ` data-icon="${icon.id}"` : ""}>${faceContent(shape, colour, id, ring, custom)}</svg>`;
}
