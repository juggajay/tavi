// "Part view: 3" lights mark 3; "; piece 5" just its fifth part. "; parts 2,7" names the parts outright (by their place
// in the model, from 1): a cut list that follows the CAD engine's finished sizes can number a part differently from the
// plain boards the viewer numbers by (src/workshop/tools.ts showPart).
export function modelViewOptions(source: string) {
  const part = /^Part view: (\d+)(?:; piece (\d+)|; parts (\d+(?:,\d+)*))?$/.exec(source);
  const piece = /^Piece view: (.+)$/.exec(source);
  return { focusMark: part?.[1], focusIndex: part?.[2] ? Number(part[2]) - 1 : undefined, ...(part?.[3] ? { focusParts: part[3].split(",").map((n) => Number(n) - 1) } : {}), focusPiece: piece?.[1], assembly: source === "Assembly view", room: source === "Room view" };
}
