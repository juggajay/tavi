import { faceSvg, faceEyes, faceDrawing, faceFinish } from "../../../../src/shared/faces/render";
import type { Animator } from "../pebble/pebble";
import { shapes, colours } from "../../hq/avatar/shapes";
import { ICONS } from "../../hq/avatar/library";
import * as palette from "../palette";

export type Look = { shape: string; colour: string };
const iconOf = (look: Look) => ICONS.find(icon => icon.id === look.shape);
const colourOf = (look: Look) => Object.hasOwn(colours, look.colour) ? colours[look.colour as keyof typeof colours] : colours.orange;
let serial = 0;
/** A look with no outline of its own is drawn as the original Pebble. */
export const isPebble = (look: Look) => !iconOf(look) && (!Object.hasOwn(shapes, look.shape) || look.shape === "pebble");
/** The look's pair of colours: the body colour, then its lighter tint. */
export const pairOf = (look: Look): readonly [string, string] => colourOf(look);
export function face(look: Look) { return faceSvg(look.shape, look.colour, "team-face-" + ++serial); }

// Pebble keeps its own drawing and movement. The others use that movement with their chosen outlines.
export function dress(animator: Animator) {
  let look: Look | null = null;
  const preparations: ((next: Look) => void)[] = [];
  const ns = "http://www.w3.org/2000/svg";
  for (const slot of animator.slots) {
    const update = slot.inst.update, svg = slot.inst.svg;
    const group = svg.querySelector("g")!;
    const body = group.querySelector("path")!, clip = svg.querySelector("clipPath path")!;
    const details = [...group.querySelectorAll<SVGElement>("[data-detail]")];
    const marks = document.createElementNS(ns, "g"); marks.dataset.marks = "";
    group.insertBefore(marks, group.querySelector(".c-peye"));
    const finish = document.createElementNS(ns, "g");
    group.insertBefore(finish, marks.nextSibling);
    const id = "team-skin-" + ++serial;
    const defs = svg.querySelector("defs")!;
    const markClip = document.createElementNS(ns, "clipPath"); markClip.id = id + "-clip"; defs.append(markClip);
    const mask = document.createElementNS(ns, "mask"); mask.id = id + "-holes";
    mask.setAttribute("maskUnits", "userSpaceOnUse"); mask.setAttribute("x", "0"); mask.setAttribute("y", "0"); mask.setAttribute("width", "200"); mask.setAttribute("height", "220");
    defs.append(mask);
    const eyes = [...group.querySelectorAll<SVGRectElement>(".c-peye")];
    const glints = [...group.querySelectorAll<SVGCircleElement>(".c-white")];
    slot.inst.update = p => {
      if (svg.closest(".team-on[data-team-state=stopped]")) p = { ...p, t: 0, bob: 0, breath: 0, tilt: 0, hop: 0, talk: 0, work: 0, blink: 0, gx: 0, gy: 0 };
      // The glance is occasional; the original thinking squint is still drawn by Pebble itself.
      if (svg.closest(".team-on") && animator.working && !matchMedia("(prefers-reduced-motion: reduce)").matches && p.t % 6 < 1.2) p = { ...p, gx: .65, gy: -.85 };
      update(p);
      if (!look || svg.dataset.face === "pebble") return;
      const icon = iconOf(look);
      for (const path of [body, clip]) {
        path.setAttribute("d", faceDrawing(look.shape));
        path.setAttribute("transform", "translate(20 26) scale(1.6)");
      }
      const { x, y, gap, r } = icon?.eyes ?? faceEyes(look.shape);
      eyes.forEach((eye, i) => {
        const cx = 20 + (x + (i ? gap / 2 : -gap / 2)) * 1.6 + p.gx * 5;
        const cy = 26 + y * 1.6 + p.gy * 4;
        const width = r * 2.75, height = Math.max(1.2, width * 1.8 * p.eye * (1 - p.blink * .92) * (1 + p.talk * .15));
        eye.setAttribute("fill", "#FFF1DF");
        eye.setAttribute("x", String(cx - width / 2)); eye.setAttribute("y", String(cy - height / 2));
        eye.setAttribute("width", String(width)); eye.setAttribute("height", String(height)); eye.setAttribute("rx", String(Math.min(width, height) / 2));
        glints[i].setAttribute("cx", String(cx + width * .18)); glints[i].setAttribute("cy", String(cy - height / 2 + width * .35));
        glints[i].setAttribute("r", height > width ? String(width * .17) : "0");
      });
    };
    preparations.push(next => {
      const icon = iconOf(next), plain = isPebble(next);
      svg.dataset.face = plain ? "pebble" : next.shape;
      marks.innerHTML = (icon?.marks ?? []).map(d => `<path d="${d}" fill="var(--pebble-2)" opacity=".8"/>`).join("");
      marks.setAttribute("transform", "translate(20 26) scale(1.6)");
      marks.setAttribute("clip-path", `url(#${id}-clip)`);
      markClip.innerHTML = `<path d="${faceDrawing(next.shape)}"/>`;
      finish.innerHTML = plain ? "" : faceFinish(next.shape, id);
      finish.setAttribute("transform", "translate(20 26) scale(1.6)");
      mask.innerHTML = `<rect width="200" height="220" fill="white"/>${(icon?.cut ?? []).map(d => `<path d="${d}" fill="black" transform="translate(20 26) scale(1.6)"/>`).join("")}`;
      group.setAttribute("mask", `url(#${mask.id})`);
      details.forEach(detail => detail.style.display = plain ? "" : "none");
      for (const path of [body, clip]) path.removeAttribute("transform");
      eyes.forEach(eye => { eye.setAttribute("width", "13"); eye.removeAttribute("fill"); });
      glints.forEach(glint => glint.style.display = "");
    });
  }
  return (next: Look) => {
    look = next;
    const [base, tint] = colourOf(next); palette.setNow({ base, tint });
    animator.slots.forEach(slot => { slot.inst.svg.style.setProperty("--pebble-1", tint); slot.inst.svg.style.setProperty("--pebble-2", base); });
    preparations.forEach(prepare => prepare(next));
    animator.slots.forEach(slot => slot.inst.update(animator.P));
  };
}
