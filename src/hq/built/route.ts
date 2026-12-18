// Serving a built thing (store.ts) to his apps, and keeping its saved values. The page a bot wrote is untrusted code:
// it runs with none of Tavi's authority.
//
// GET /built/<id>/<path>: a file of its current copy. Every file goes with a Content-Security-Policy that sandboxes it
// (an origin of its own that matches nothing, so Tavi's routes, its sign-ins and its storage are out of reach, even
// when the address is opened by itself), lets it load only its own files (this thing's /built/<id>/ and nothing else
// of Tavi's), no outside site, no forms sent anywhere, no frames, no new windows, and lets only Tavi's own pages show
// it in a frame. A page also gets a small script first of all, before any of its own: a stand-in for localStorage,
// holding the values Tavi keeps for it, that hands every change to the app showing it (postMessage, checked there:
// shared/items/built.ts). The app saves them with the route below.
//
// POST /api/hq/built/<id>/state: the values, from a page of his own apps only (the gateway's checks for /api/hq).
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { BUILT_ID, BUILT_LIMITS, builtFile, builtState, saveBuiltState } from "./store.js";

/** A host name as it may go into a policy: a name or address and a port, nothing else. */
const HOST = /^(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i;
/** How much the stand-in keeps (characters of names and values), as a browser's own localStorage does. */
export const STORE_QUOTA = 512 * 1024;

/** The policy for every file of one built thing, at the address the app reached Tavi by. */
export function builtPolicy(host: string, id: string): string {
  const own = `http://${host}/built/${id}/ https://${host}/built/${id}/`;
  return [
    "sandbox allow-scripts allow-forms",
    "default-src 'none'",
    `script-src ${own} 'unsafe-inline' 'unsafe-eval'`,
    `style-src ${own} 'unsafe-inline'`,
    `img-src ${own} data: blob:`,
    `font-src ${own} data:`,
    `media-src ${own} data: blob:`,
    `connect-src ${own}`,
    "worker-src 'none'",
    "manifest-src 'none'",
    "frame-src 'none'",
    "child-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'self'",
    // (a browser that knows it closes the side door a page could reach the internet by; others ignore it: NOTES.md)
    "webrtc 'block'",
  ].join("; ");
}
const PERMISSIONS = "camera=(), microphone=(), geolocation=(), display-capture=(), payment=(), usb=(), fullscreen=()";

/** JSON for inside a <script>: nothing in it can end the script or a line. */
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

/**
 * The stand-in for localStorage (and sessionStorage, kept only while the page is open), as the first script on the
 * page. A frame with no origin of its own has no storage: reading the real one throws. This one holds the values Tavi
 * keeps for this thing, behaves as Storage does (getItem, setItem, removeItem, clear, key, length, and names as
 * properties), throws QuotaExceededError past 512 KB, and after any change hands all the values to the app showing it,
 * once per turn of the page's work.
 */
export function storeScript(id: string, saved: Record<string, string>): string {
  return `<script>(function(){"use strict";
var ID=${scriptJson(id)},LIMIT=${STORE_QUOTA},SAVED=${scriptJson(saved)};
function make(keep){
var data=Object.create(null),used=0,queued=false,k;
if(keep)for(k in SAVED)if(typeof SAVED[k]==="string"){data[k]=SAVED[k];used+=k.length+SAVED[k].length;}
function changed(){if(!keep||queued)return;queued=true;Promise.resolve().then(function(){queued=false;var items={},n;for(n in data)items[n]=data[n];try{parent.postMessage({tavi:"built-store",v:1,id:ID,items:items},"*");}catch(e){}});}
var api={
getItem:function(k){k=String(k);return k in data?data[k]:null;},
setItem:function(k,v){k=String(k);v=String(v);var next=used-(k in data?k.length+data[k].length:0)+k.length+v.length;if(next>LIMIT)throw new DOMException("Tavi keeps up to 512 KB for each thing made for him.","QuotaExceededError");data[k]=v;used=next;changed();},
removeItem:function(k){k=String(k);if(k in data){used-=k.length+data[k].length;delete data[k];changed();}},
clear:function(){var n;for(n in data)delete data[n];used=0;changed();},
key:function(i){var keys=Object.keys(data);i=Math.floor(Number(i));return i>=0&&i<keys.length?keys[i]:null;},
get length(){return Object.keys(data).length;}
};
return new Proxy(api,{
get:function(t,p){if(typeof p!=="string"||p in t)return t[p];return p in data?data[p]:undefined;},
set:function(t,p,v){if(typeof p==="string"&&!(p in t))api.setItem(p,v);return true;},
has:function(t,p){return typeof p==="string"&&p in data||p in t;},
deleteProperty:function(t,p){if(typeof p==="string")api.removeItem(p);return true;},
ownKeys:function(){return Object.keys(data);},
getOwnPropertyDescriptor:function(t,p){if(typeof p==="string"&&p in data)return{value:data[p],writable:true,enumerable:true,configurable:true};return undefined;}
});
}
function put(name,value){try{Object.defineProperty(window,name,{configurable:true,enumerable:true,get:function(){return value;},set:function(){}});}catch(e){}}
put("localStorage",make(true));put("sessionStorage",make(false));
})();</script>`;
}

/**
 * The page with the stand-in put first: straight after <head> when that comes before any script, else after the
 * doctype, else at the very start. A browser reads a script before <html> into the head just the same.
 */
export function withStore(html: string, script: string): string {
  const firstScript = html.search(/<script\b/i);
  const head = /<head\b[^>]*>/i.exec(html);
  if (head && (firstScript < 0 || head.index < firstScript)) {
    const at = head.index + head[0].length;
    return html.slice(0, at) + script + html.slice(at);
  }
  const doctype = /^﻿?\s*<!doctype[^>]*>/i.exec(html);
  if (doctype) return doctype[0] + script + html.slice(doctype[0].length);
  const bom = html.startsWith("﻿") ? 1 : 0;
  return html.slice(0, bom) + script + html.slice(bom);
}

function plain(res: ServerResponse, status: number, words: string) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'; frame-ancestors 'self'" });
  res.end(words);
}
async function readSome(req: IncomingMessage, limit: number): Promise<string | null> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) return null;
    parts.push(c as Buffer);
  }
  return Buffer.concat(parts).toString("utf8");
}

/** The two routes; false when the address is neither. */
export async function builtRoute(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const at = /^\/built\/(bld_[a-f0-9]{16})\/(.*)$/.exec(url.pathname);
  if (at) {
    if (req.method !== "GET" && req.method !== "HEAD") return plain(res, 405, "Only reading."), true;
    const host = req.headers.host ?? "";
    if (!HOST.test(host)) return plain(res, 400, "Not at this address."), true;
    let rel: string;
    try { rel = at[2].split("/").map(decodeURIComponent).join("/"); } catch { return plain(res, 404, "Not found."), true; }
    if (rel.includes("\0")) return plain(res, 404, "Not found."), true;
    const found = builtFile(at[1], rel);
    if (!found) return plain(res, 404, "Not found."), true;
    const headers: Record<string, string> = {
      "Content-Type": found.type,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-DNS-Prefetch-Control": "off",
      "Permissions-Policy": PERMISSIONS,
      "Content-Security-Policy": builtPolicy(host, at[1]),
    };
    // Its own files, read by its own page (fonts, module scripts, fetch), come from an origin of none: they say so.
    // A page itself never does, so its saved values are never readable that way.
    if (!found.html) headers["Access-Control-Allow-Origin"] = "null";
    const body = found.html ? Buffer.from(withStore(await readFile(found.file, "utf8"), storeScript(at[1], builtState(at[1])))) : await readFile(found.file);
    headers["Content-Length"] = String(body.length);
    res.writeHead(200, headers);
    res.end(req.method === "HEAD" ? undefined : body);
    return true;
  }
  const state = /^\/api\/hq\/built\/([^/]+)\/state$/.exec(url.pathname);
  if (state) {
    const send = (status: number, value: unknown) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }); res.end(JSON.stringify(value)); };
    if (req.method !== "POST") return send(405, { error: "Only saving." }), true;
    if (!BUILT_ID.test(state[1])) return send(404, { error: "There is no such thing in Tavi." }), true;
    if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) return send(415, { error: "Send the values as JSON." }), true;
    const raw = await readSome(req, BUILT_LIMITS.state + 1024);
    if (raw === null) return send(413, { error: "That is more than Tavi keeps for one thing." }), true;
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return send(400, { error: "Send the values as JSON." }), true; }
    const why = saveBuiltState(state[1], (body as { items?: unknown } | null)?.items);
    if (why) return send(why.startsWith("There is no") ? 404 : 400, { error: why }), true;
    return send(200, { ok: true }), true;
  }
  return false;
}
