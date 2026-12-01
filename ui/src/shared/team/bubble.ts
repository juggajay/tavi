import type { Animator } from "../pebble/pebble";
import type { WorkKind } from "../../../../src/shared/faces/work-kind";

const pictures: Record<WorkKind, string> = {
  dots: '<circle class="thought-dot" cx="6" cy="12" r="1.8"/><circle class="thought-dot" cx="12" cy="12" r="1.8"/><circle class="thought-dot" cx="18" cy="12" r="1.8"/>',
  search: '<circle cx="10" cy="10" r="6"/><path d="m14.5 14.5 5 5"/>',
  page: '<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h6"/>',
  pencil: '<path d="m5 15 11-11 4 4L9 19l-5 1zM14 6l4 4M5 15l4 4"/>',
  globe: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  screen: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M12 17v4M7 21h10"/>',
};
export const tinyBubble = '<span class="team-tiny-bubble" aria-hidden="true"><i></i><i></i><i></i></span>';

// This group is inside the character's moving group, so the two float together.
export function thoughtBubble(animator: Animator) {
  const svg = animator.slots.find(slot => slot.host.id === "charStage")?.inst.svg;
  if (!svg) return (_kind: WorkKind | null) => {};
  const bubble = document.createElementNS("http://www.w3.org/2000/svg", "g");
  bubble.classList.add("team-bubble"); bubble.setAttribute("aria-hidden", "true"); bubble.dataset.show = "false";
  bubble.innerHTML = '<circle class="thought-cloud" cx="137" cy="65" r="2.5"/><circle class="thought-cloud" cx="145" cy="55" r="4"/><rect class="thought-cloud" x="136" y="9" width="53" height="36" rx="16"/><g class="thought-picture" transform="translate(150.5 15)" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"></g>';
  svg.querySelector("g")!.append(bubble);
  const picture = bubble.querySelector(".thought-picture")!;
  let last: WorkKind | null = null;
  return (kind: WorkKind | null) => {
    if (kind && kind !== last) { picture.innerHTML = pictures[kind]; picture.setAttribute("fill", kind === "dots" ? "currentColor" : "none"); }
    bubble.dataset.kind = kind ?? "none";
    bubble.dataset.show = String(!!kind); last = kind;
  };
}
