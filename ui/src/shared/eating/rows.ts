// Food's rows on the phone's Health home: Add food (search, recent and usual foods, portions, the day by meal) and Scan
// (a packet's barcode). Loaded before the home opens (items/body.ts), so the rows are there when it draws.
import "./food.css";
import { addHealthRow, energyStatus, rowStatus } from "../items/health";

const row = (title: string, sub: string, label: string, open: () => void) => {
  const b = document.createElement("button"); b.type = "button"; b.className = "health-row"; b.setAttribute("aria-label", label);
  const t = document.createElement("b"); t.textContent = title; const s = document.createElement("small"); s.textContent = sub;
  b.append(t, s); b.onclick = open;
  return b;
};
addHealthRow({ key: "food", order: 15, draw: (host, ctx) => {
  const b = row("Add food", "Search, or have something again. Or tell your bot.", "Add food", () => void import("./add").then(m => m.openAddFood({ onClose: ctx.refresh })));
  rowStatus(b, energyStatus(ctx.today)); // today so far: "1,240 Cal"
  host.append(b);
} });
addHealthRow({ key: "scan", order: 16, draw: (host, ctx) => {
  host.append(row("Scan", "A packet's barcode.", "Scan a barcode", () => void import("./scan").then(m => m.openScan({ onClose: ctx.refresh }))));
} });
