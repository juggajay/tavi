// Photos from the phone (Stage 8.4): the camera button picks up to four pictures; each is shrunk to at most 2,560 px on
// its long side as a JPEG (upright, and without the camera's location details), sent at once to
// /api/v2/upload?as=photo, and shown as a small thumbnail inside the message box, above the typing line, with a
// progress ring, then a tick. A small cross takes one off again (and the PC is told, so it never goes to a bot). Typed
// words go with the photos as one message; a message can be photos alone. Loaded just after the app starts, not with it.

export type Shot = { key: number; url: string; blob: Blob; state: "sending" | "done" | "failed"; progress: number; file?: string; w: number; h: number; sent?: boolean; claimed?: boolean; gone?: boolean; req?: Promise<void> };
export type Shots = ReturnType<typeof createShots>;

const MAX = 4;
const LONG = 2560;
const RING = 2 * Math.PI * 15;
/** Sent photos whose picture on the phone is kept, so his message shows them at once, without fetching them again. */
const KEEP = 12;
export const NOT_A_PHOTO = "That isn't a photo.";
export const FAILED = "Couldn't send the photo. Tap to try again.";
const CROSS = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M8 8l8 8M16 8l-8 8"/></svg>`;

/** The photo upright (browsers apply its EXIF turn when drawing an <img>), at most 2,560 px long, as a JPEG. */
async function shrink(file: Blob): Promise<{ blob: Blob; w: number; h: number }> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = Math.min(1, LONG / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * k),
      h = Math.round(img.naturalHeight * k);
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    c.getContext("2d")!.drawImage(img, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.86));
    if (!blob) throw new Error("no blob");
    return { blob, w, h };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Post a picture (a photo, or a sketch from the pad) with upload progress. Resolves with the file id it was saved as. */
export function postPicture(blob: Blob, as: "photo" | "sketch", onProgress: (f: number) => void, over?: string): Promise<{ file: string; name: string }> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("POST", `/api/v2/upload?as=${as}${over ? `&over=${encodeURIComponent(over)}` : ""}`);
    x.setRequestHeader("Content-Type", "application/octet-stream");
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = () => {
      if (x.status !== 200) return reject(new Error(x.status === 400 ? "refused" : `status ${x.status}`));
      try {
        resolve(JSON.parse(x.responseText));
      } catch (e) {
        reject(e as Error);
      }
    };
    x.onerror = () => reject(new Error("offline"));
    x.send(blob);
  });
}

/** He took a photo off before sending it: the PC marks it so it never goes to a bot (tried again if the PC is away). */
function withdraw(file: string, tries = 4) {
  void fetch(`/api/hq/photos/${file}/withdraw`, { method: "POST" })
    .then((r) => { if (!r.ok && r.status !== 404) throw new Error(); })
    .catch(() => { if (tries > 1) setTimeout(() => withdraw(file, tries - 1), 3000); });
}

export function createShots(host: HTMLElement, o: { say: (text: string) => void; onOpen: (s: Shot) => void }) {
  let shots: Shot[] = [];
  let n = 0;
  /** file id → the picture on the phone, for sent photos (the newest few). */
  const kept = new Map<string, string>();
  /** In the box: picked, not yet gone with a message. */
  const box = () => shots.filter((s) => !s.sent && !s.claimed);

  function render() {
    const shown = box();
    host.hidden = !shown.length;
    host.innerHTML = shown
      .map(
        (s) =>
          `<span class="snap-wrap" data-k="${s.key}"><button class="snap ${s.state}" type="button" aria-label="${s.state === "failed" ? FAILED : s.state === "done" ? "Photo ready to send. Tap to draw on it." : "Sending the photo"}"><img src="${s.url}" alt="">` +
          (s.state === "sending" ? `<svg class="ring" viewBox="0 0 36 36"><circle cx="18" cy="18" r="15"/><circle class="p" cx="18" cy="18" r="15" stroke-dasharray="${RING}" stroke-dashoffset="${RING * (1 - s.progress)}"/></svg>` : "") +
          (s.state === "done" ? `<span class="tick"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></span>` : "") +
          (s.state === "failed" ? `<span class="bang">!</span>` : "") +
          `</button><button class="snap-x" type="button" aria-label="Take this photo off">${CROSS}</button></span>`,
      )
      .join("");
  }

  function send(s: Shot) {
    s.state = "sending";
    s.progress = 0;
    render();
    s.req = postPicture(s.blob, "photo", (f) => {
      s.progress = f;
      const ring = host.querySelector<SVGCircleElement>(`[data-k="${s.key}"] .p`);
      ring?.setAttribute("stroke-dashoffset", String(RING * (1 - f)));
    })
      .then((r) => {
        s.file = r.file;
        s.state = "done";
      })
      .catch(() => {
        s.state = "failed";
        if (!s.gone) o.say(FAILED);
      })
      .finally(render);
    return s.req;
  }

  /** The cross: off the box at once; once the PC has it (now or when its upload ends), the PC is told to keep it back. */
  function takeOff(s: Shot) {
    s.gone = true;
    shots = shots.filter((x) => x !== s);
    URL.revokeObjectURL(s.url);
    render();
    void s.req?.then(() => { if (s.file) withdraw(s.file); });
  }

  /** Sent photos leave the list; their pictures are kept a while for his message, the oldest let go. */
  function keep(gone: Shot[]) {
    for (const s of gone) if (s.file && !kept.has(s.file)) kept.set(s.file, s.url); else URL.revokeObjectURL(s.url);
    for (const [file, url] of kept) { if (kept.size <= KEEP) break; URL.revokeObjectURL(url); kept.delete(file); }
  }

  host.addEventListener("click", (e) => {
    const target = e.target as Element;
    const k = target.closest<HTMLElement>("[data-k]");
    const s = k && shots.find((x) => x.key === Number(k.dataset.k));
    if (!s) return;
    if (target.closest(".snap-x")) takeOff(s);
    else if (s.state === "failed") send(s);
    else if (s.state === "done") o.onOpen(s);
  });

  return {
    /** Photos picked with the camera button: at most four at a time, pictures only. */
    async add(files: FileList | File[]) {
      const list = [...files];
      const pictures = list.filter((f) => f.type.startsWith("image/") || /\.(heic|heif)$/i.test(f.name));
      if (pictures.length < list.length) o.say(NOT_A_PHOTO);
      const room = MAX - box().length;
      if (pictures.length > room) o.say("Four at a time.");
      const preparing = pictures.slice(0, Math.max(0, room)).map(f => {
        const s: Shot = { key: ++n, url: URL.createObjectURL(f), blob: f, state: "sending", progress: 0, w: 0, h: 0 };
        shots.push(s);
        s.req = (async () => {
          try {
            const resized = await shrink(f);
            if (s.gone) return;
            URL.revokeObjectURL(s.url);
            Object.assign(s, resized, { url: URL.createObjectURL(resized.blob) });
          } catch { /* Send the original if this browser cannot resize it. */ }
          if (!s.gone) await send(s);
        })();
        return s.req;
      });
      render();
      await Promise.all(preparing);
    },
    /** Once every photo still sending is in: the ids to go with the next message (each goes with one message only).
     *  They leave the box at once; one that could not be sent comes back to it, to be tried again. */
    async forMessage(): Promise<string[]> {
      const picked = box();
      picked.forEach(s => s.claimed = true);
      render();
      await Promise.all(picked.map(s => s.req));
      const ids = picked.filter(s => s.state === "done" && !s.gone).map(s => s.file!);
      picked.forEach(s => { s.sent = s.state === "done"; s.claimed = false; });
      render();
      return ids;
    },
    release(files: string[]) { shots.forEach(s => { if (s.file && files.includes(s.file)) s.sent = false; }); render(); },
    /** The answer came: sent photos leave the list; one that failed stays in the box so it can be tried again. */
    clearSent() {
      const sent = shots.filter((s) => s.sent && s.state === "done");
      shots = shots.filter((s) => !sent.includes(s));
      keep(sent);
      render();
    },
    /** Photos in the box that went with his spoken words (his message in the conversation now shows them). */
    travelled(files: string[]) {
      const went = box().filter((s) => s.file && files.includes(s.file));
      if (!went.length) return;
      shots = shots.filter((s) => !went.includes(s));
      keep(went);
      render();
    },
    /** The pictures of the photos about to go with a message, to show in it while it is on its way. */
    waiting: () => box().filter((s) => s.state !== "failed").map((s) => s.url),
    /** The phone's own picture of a sent photo, if it still has it. */
    local: (file: string) => kept.get(file) ?? shots.find((s) => s.file === file)?.url,
    /** Photos in the box (one that failed included). */
    get count() {
      return box().length;
    },
    /** Something in the box that can go: a photo sent or on its way to the PC. */
    get ready() {
      return box().some((s) => s.state !== "failed");
    },
  };
}
