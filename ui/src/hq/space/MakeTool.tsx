// Make… in the project space: the same menu as on the model's own bar (which the space hides), as one more of the
// space's tools, opening beside the column. What it offers and the words it sends are the bar's (make-menu.ts).
import { useEffect, useRef } from "react";
import type { Item } from "../../../../src/shared/protocol";
import { makeChoices } from "../../../../src/shared/model3d/make";
import { attachMake } from "../../shared/model3d-viewer/make-menu";
import { desktopMake } from "../lib/make";
import { Icon } from "../components/Icon";

export function MakeTool({ item }: { item: Extract<Item, { kind: "model" }> }) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => (button.current ? attachMake(button.current, { item, host: desktopMake }, "beside") : undefined), [item]);
  if (!makeChoices(item).length) return null;
  return <><span className="space-rail__rule" aria-hidden="true" /><button ref={button} className="space-tool mk-btn"><Icon name="file" size={19} />Make…</button></>;
}
