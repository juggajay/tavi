// Which X post an address points at. read_x_post opens it; the web reader sends X post addresses there, because X's
// own pages cannot be read by it. Pure: no database, no network.

const HOST = /^(?:(?:www|mobile|m)\.)?(?:x|twitter)\.com$/i;
// "/handle/status/<n>", "/i/web/status/<n>", "/i/status/<n>", with anything after the number (/photo/1, /analytics).
const PATH = /^\/(?:i\/web|i|(\w{1,15}))\/status(?:es)?\/(\d{1,19})(?:\/[\w/]*)?$/i;

/** The post's number and, when the address names one, its account. Null for anything that is not an X post address. */
export function xPost(address: string): { id: string; handle?: string } | null {
  const s = address.trim();
  if (/^\d{1,19}$/.test(s)) return { id: s };
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`); } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || !HOST.test(url.hostname) || url.username || url.password || url.port) return null;
  const m = PATH.exec(url.pathname.replace(/\/+$/, ""));
  return m ? { id: m[2], ...(m[1] ? { handle: m[1] } : {}) } : null;
}

export const X_PAGE = "The web reader cannot open posts on X. Open this address with read_x_post instead: it reads the post, and the post it quotes or replies to, through X's own service with the owner's key. If X search is not set up, say so and offer x_search_settings.";
