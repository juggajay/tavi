export function modelViewOptions(source: string) {
  const part = /^Part view: (\d+)(?:; piece (\d+))?$/.exec(source);
  const piece = /^Piece view: (.+)$/.exec(source);
  return { focusMark: part?.[1], focusIndex: part?.[2] ? Number(part[2]) - 1 : undefined, focusPiece: piece?.[1], assembly: source === "Assembly view", room: source === "Room view" };
}
