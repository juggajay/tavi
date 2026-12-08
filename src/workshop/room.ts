import { clientById } from "../gateway/clients.js";
import { createItem, publishItem } from "../store/items.js";
import type { TurnInfo } from "../brain/turn.js";
import { workshopModel } from "./tools.js";

const devices = new Map<string, boolean>();
const waiting = new Map<string, Set<(supported: boolean) => void>>();
export function noteRoomDevice(client: string, supported: boolean) {
  if (!clientById(client)) return false;
  for (const id of devices.keys()) if (!clientById(id)) devices.delete(id);
  devices.set(client, supported);
  for (const resolve of waiting.get(client) ?? []) resolve(supported);
  return true;
}
function waitForDevice(client: string): Promise<boolean | null> {
  return new Promise(resolve => {
    const finish = (supported: boolean | null) => { clearTimeout(timer); listeners.delete(receive); if (!listeners.size) waiting.delete(client); resolve(supported); };
    const receive = (supported: boolean) => finish(supported);
    const listeners = waiting.get(client) ?? new Set<(supported: boolean) => void>();
    const timer = setTimeout(() => finish(null), 5000);
    listeners.add(receive); waiting.set(client, listeners);
  });
}
export async function roomView(turn: TurnInfo, ref?: string): Promise<{ item?: string; message: string }> {
  const client = turn.origin && "client" in turn.origin ? clientById(turn.origin.id) : undefined;
  if (!client || client.kind !== "phone" || devices.get(client.id) === false) return { message: "See it in the room needs an iPhone or iPad." };
  const model = workshopModel(turn, ref);
  const item = createItem(turn, { kind: "model", title: model.title, payload: model.payload, source: "Room view" });
  // An unopened phone viewer has not reported its platform yet. Open the model
  // and wait for that report before giving placement instructions.
  const ready = devices.has(client.id) ? null : waitForDevice(client.id);
  publishItem(item, turn);
  if (ready && await ready !== true) return { message: "See it in the room needs a working model viewer on an iPhone or iPad." };
  // An arrangement is one file, so it goes down as one object: slide and turn it until it sits where it should.
  const arranged = model.payload.arrangement;
  if (arranged) return { item: item.id, message: `Tap See it in the room, choose its size and which way it faces, then tap the link at the bottom; point at the floor and tap to place. It goes down as one object: ${arranged.base ? "at full size the orange cross on the floor marks its first corner, and each edge carries on a metre past its corners. Slide and turn it until the outline and those lines sit on the real edges" : "slide and turn it until it sits where it should"}. At full size pinching does not resize it. 1:20 is the whole thing small enough to walk around.` };
  return { item: item.id, message: "Tap See it in the room, choose its size and which way it faces, then tap the link at the bottom; point at the floor and tap to place. It goes down where he taps; sliding it with one finger moves it back. Indoors a smaller size (1:10 or 1:20) suits. At full size pinching does not resize it." };
}

// A USDZ is an uncompressed ZIP with 64-byte aligned entries and a USD scene.
export function isRoomFile(bytes: Uint8Array): boolean {
  const b = Buffer.from(bytes);
  if (b.length < 30 || b.readUInt32LE(0) !== 0x04034b50) return false;
  let offset = 0, scene = false;
  while (offset + 30 <= b.length && b.readUInt32LE(offset) === 0x04034b50) {
    const flags = b.readUInt16LE(offset + 6), method = b.readUInt16LE(offset + 8), size = b.readUInt32LE(offset + 18), plain = b.readUInt32LE(offset + 22), nameLen = b.readUInt16LE(offset + 26), extra = b.readUInt16LE(offset + 28);
    const name = b.subarray(offset + 30, offset + 30 + nameLen).toString("utf8"), data = offset + 30 + nameLen + extra;
    if (flags & 9 || method !== 0 || size !== plain || data % 64 !== 0 || data + size > b.length || /(?:^|\/)\.\.(?:\/|$)|^\/|\\/.test(name)) return false;
    if (/\.(usd|usda|usdc)$/.test(name)) scene = true;
    offset = data + size;
  }
  return scene && offset + 4 <= b.length && b.readUInt32LE(offset) === 0x02014b50;
}
