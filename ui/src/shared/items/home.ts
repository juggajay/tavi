import type { HomePayload, Food } from "../../../../src/home/shape";
import type { ApprovalView } from "../../../../src/broker/broker";
import type { Cart } from "../../../../src/home/shape";
import type { ClientMessage } from "../../../../src/shared/protocol";
import "./home.css";

async function request<T>(route: string, data?: unknown): Promise<T> {
  const response = await fetch(`/api/hq/home/${route}`, { method: data === undefined ? "GET" : "POST", headers: { "Content-Type": "application/json" }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error ?? "That change could not be saved."); return result;
}
function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = "") {
  const node = document.createElement(tag); node.textContent = text; node.className = className; return node;
}
export function phoneView(host: HTMLElement, payload: HomePayload, { send }: { send: (message: ClientMessage) => void }, item?: string) {
  if (!host.isConnected) return;
  const destroy = homeView(host, payload, (id, nonce) => send({ type: "decide", id, nonce, decision: "approve" }), item);
  const observer = new MutationObserver(() => { if (!host.isConnected) { observer.disconnect(); destroy(); } });
  observer.observe(document.body, { childList: true, subtree: true });
}
export function homeView(host: HTMLElement, payload: HomePayload, approve: (id: string, nonce: string) => void, item?: string) {
  const root = element("section", "", "home-card"); host.append(root);
  const error = element("p", "", "home-error"); error.setAttribute("role", "alert");
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = async (fn: () => Promise<void>) => { error.textContent = ""; try { await fn(); } catch (e) { if (!stopped) error.textContent = (e as Error).message; } };
  const render = async () => {
    const result = await request<{ foods: Food[]; staplesShort: Food[] }>(payload.practice ? "pantry?practice=1" : "pantry"); if (stopped) return;
    root.replaceChildren(element("span", "YOUR HOME", "home-eyebrow"), element("h1", "Food in the house"), element("p", "Tick what is gone, or change an amount. Your record updates straight away.", "home-intro"), error);
    if (!result.foods.length) root.append(element("p", "Nothing recorded yet. Tell your bot what you have, or send a shelf photo."));
    for (const place of ["fridge", "freezer", "cupboard", "other"]) {
      const foods = result.foods.filter(f => f.place === place); if (!foods.length) continue;
      const group = element("section", "", "home-group"); group.append(element("h2", place[0].toUpperCase() + place.slice(1)));
      for (const food of foods) {
        const row = element("form", "", "home-food");
        const gone = element("input"); gone.type = "checkbox"; gone.checked = food.amount === "0"; gone.setAttribute("aria-label", `${food.name} is gone`);
        gone.disabled = payload.practice === true || gone.checked;
        gone.onchange = () => { gone.disabled = true; void run(async () => { await request("pantry", { name: food.name, gone: true }); await render(); }); };
        const name = element("div", "", "home-food-name"); name.append(element("b", food.name));
        if (food.low || food.amount === "0" || result.staplesShort.some(f => f.name === food.name)) name.append(element("span", food.amount === "0" ? "Gone" : "Running low", "home-low"));
        if (food.keep) name.append(element("small", `Keep ${food.keep}`));
        for (const part of food.coming) name.append(element("small", `Coming ${part.day}: ${part.amount}`));
        name.append(element("small", `${food.source === "said" ? "You said" : food.source === "photo" ? "From a photo" : "From an order"} · ${new Date(food.changed).toLocaleDateString()}`, "home-source"));
        const amount = element("input"); amount.value = food.amount; amount.maxLength = 300; amount.required = true; amount.setAttribute("aria-label", `${food.name} amount`);
        const save = element("button", "Save"); save.type = "submit";
        amount.disabled = save.disabled = payload.practice === true;
        row.onsubmit = e => { e.preventDefault(); save.disabled = true; void run(async () => { await request("pantry", { name: food.name, amount: amount.value }); await render(); }); };
        row.append(gone, name, amount, save); group.append(row);
      }
      root.append(group);
    }
    root.append(element("p", "Coming food counts from its delivery day. Tell your bot if it has not arrived.", "home-footnote"));
  };
  const approvalButton = (approval: ApprovalView, refresh: () => Promise<void>) => {
    const panel = element("div", "", "home-approval");
    const rows = element("dl"); for (const row of approval.rows ?? []) rows.append(element("dt", row.label), element("dd", row.value));
    const button = element("button", "Approve"); button.type = "button"; button.disabled = !!payload.practice;
    button.onclick = () => {
      button.disabled = true; approve(approval.id, approval.nonce);
      const status = element("p", "Waiting for the app to record your tap…"); status.role = "status"; panel.append(status);
      timer = setTimeout(() => { if (!stopped) void run(refresh); }, 700);
    };
    panel.append(rows, button); return panel;
  };
  const review = async () => {
    route = `reviews/${encodeURIComponent(payload.review ?? "")}`;
    const r = await request<Shown>(route); if (stopped) return;
    root.replaceChildren(element("span", "BEFORE YOU ORDER", "home-eyebrow"), element("h1", "Your grocery order"), element("p", r.cart.shop, "home-intro"), error);
    root.append(...orderList(r.cart.lines, `/api/hq/home/${route}/pictures/`));
    for (const text of r.cart.changes) root.append(element("p", text, "home-low"));
    const sums = element("dl", "", "home-order-sums");
    const sum = sumRow(sums);
    sum("When", r.cart.time); sum("Fees", `$${r.cart.fees.toFixed(2)}`);
    if (r.cart.savings) sum("Savings", `−$${r.cart.savings.toFixed(2)}`);
    sum("Total", `$${r.cart.total.toFixed(2)}`, "home-total");
    root.append(sums);
    reviewFoot(r);
  };
  type Line = Cart["lines"][number];
  const sumRow = (sums: HTMLElement) => (label: string, value: string, className = "") => { sums.append(element("dt", label, className), element("dd", value, className)); };
  /** The lines of a cart: photo, name, size and price. `photoBase` is where the app serves each line's photo, by its number. */
  const orderList = (lines: Line[], photoBase: string | null) => {
    const list = element("div", "", "home-order-lines");
    // A list with no photos at all is a plain list. One with some keeps a quiet place where a photo is missing.
    const photos = lines.some(line => line.picture);
    if (!photos) list.classList.add("home-order-plain");
    lines.forEach((line, n) => {
      const row = element("div"), words = element("div", "", "home-order-words");
      if (photos) {
        const photo = element("span", "", "home-order-photo");
        if (line.picture) {
          // The app fetches the shop's photo itself; this screen never asks the shop for anything.
          const img = element("img"); img.alt = ""; img.loading = "lazy"; img.decoding = "async";
          img.onerror = () => img.remove();
          if (photoBase) { img.src = `${photoBase}${n}`; photo.append(img); }
        }
        row.append(photo);
      }
      words.append(element("b", line.name), element("span", line.amount));
      row.append(words, element("span", `$${line.price.toFixed(2)}`, "home-order-price")); list.append(row);
    });
    return [element("p", `${lines.length} ${lines.length === 1 ? "thing" : "things"}`, "home-order-count"), list];
  };
  /** What is in the shop's trolley now: the same clean list, with nothing to approve. */
  const trolley = async () => {
    const t = payload.trolley;
    root.replaceChildren(element("span", "IN YOUR TROLLEY", "home-eyebrow"), element("h1", "Your trolley"), error);
    if (!t) { root.append(element("p", "This list is no longer here. Ask to see the trolley again.")); return; }
    root.append(element("p", t.shop, "home-intro"), ...orderList(t.lines, item && !payload.practice ? `/api/hq/home/trolleys/${encodeURIComponent(item)}/pictures/` : null));
    for (const text of t.notes) root.append(element("p", text, "home-low"));
    const sums = element("dl", "", "home-order-sums");
    const sum = sumRow(sums);
    if (t.fees) sum("Fees", `$${t.fees.toFixed(2)}`);
    if (t.savings) sum("Savings", `−$${t.savings.toFixed(2)}`);
    sum("Total", `$${t.total.toFixed(2)}`, "home-total");
    root.append(sums, element("p", `${payload.checked ? `Read from the shop at ${new Date(payload.checked).toLocaleTimeString()}. ` : ""}Nothing has been ordered.`, "home-footnote"));
  };
  type Shown = { bot: string; cart: Cart; created: number; current: boolean; tapped: boolean; used: boolean; placed: boolean; order?: { number: string; expected: string }; approval?: ApprovalView };
  let route = "";
  const reviewFoot = (r: Shown) => {
    root.append(element("p", `Reviewed ${new Date(r.created).toLocaleTimeString()}. This review lasts 15 minutes.`, "home-footnote"));
    if (r.placed || r.used || r.tapped) root.append(element("p", r.order ? `Order ${r.order.number}. Expected ${r.order.expected}.` : r.used ? "Permission used. Check the shop for confirmation." : "Your tap is recorded. The bot must check this cart before ordering.", "home-success"));
    else if (r.current) {
      const button = element("button", "Approve"); button.type = "button"; button.disabled = !!payload.practice;
      button.onclick = () => { button.disabled = true; void run(async () => {
        try {
          const approval = await request<ApprovalView>(`${route}/approval`, {});
          approve(approval.id, approval.nonce);
          timer = setTimeout(() => { if (!stopped) void run(review); }, 700);
        } catch (error) { button.disabled = false; throw error; }
      }); };
      const panel = element("div", "", "home-approval"); panel.append(button); root.append(panel);
    }
    else root.append(element("p", "This review is closed. Ask for a new review."));
  };
  const settings = async () => {
    const s = await request<{ shop: string; limit: number; word: boolean; approvals: ApprovalView[] }>("settings"); if (stopped) return;
    root.replaceChildren(element("span", "YOUR CHOICE", "home-eyebrow"), element("h1", "Grocery settings"), element("p", "Choose one shop. Wider permission always needs your tap.", "home-intro"), error);
    const form = element("form", "", "home-settings");
    const shop = element("input"); shop.type = "url"; shop.placeholder = "https://example-basket.test"; shop.value = s.shop; shop.setAttribute("aria-label", "Shop site");
    const limit = element("input"); limit.type = "number"; limit.min = "0"; limit.max = "1000000"; limit.step = "0.01"; limit.value = String(s.limit); limit.setAttribute("aria-label", "Limit on your word");
    const word = element("input"); word.type = "checkbox"; word.checked = s.word; word.setAttribute("aria-label", "Order on your word");
    const field = (text: string, input: HTMLInputElement) => { const label = element("label", text); label.append(input); return label; };
    const save = element("button", "Save grocery settings"); save.type = "submit";
    for (const input of [shop, limit, word, save]) input.disabled = !!payload.practice;
    form.append(field("Shop site (empty means off)", shop), field("Limit in dollars for an order on your word", limit), field("Allow ordering on your word after a review", word), save);
    form.onsubmit = e => { e.preventDefault(); save.disabled = true; void run(async () => { await request("settings", { "home.shop": shop.value.trim().replace(/\/$/, ""), "home.limit": Number(limit.value), "home.word": word.checked }); await settings(); }); };
    root.append(form, element("p", "An order above the limit always needs Approve. Sign in and save any payment card on the bot's computer yourself.", "home-footnote"));
    for (const approval of s.approvals) root.append(approvalButton(approval, settings));
  };
  void run(payload.view === "pantry" ? render : payload.view === "review" ? review : payload.view === "trolley" ? trolley : settings);
  return () => { stopped = true; clearTimeout(timer); root.remove(); };
}
