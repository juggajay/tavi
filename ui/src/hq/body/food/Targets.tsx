// Food, Targets: his own daily targets, if he wants any. None are set unless he sets them; the app never suggests one.
import { useEffect, useState } from "react";
import { body, fault, useBody } from "../helpers";

type Target = { key: string; value: number; low: number | null };
const FIELDS: { key: string; label: string; unit: string }[] = [
  { key: "energy_cal", label: "Energy", unit: "Cal" }, { key: "protein_g", label: "Protein", unit: "g" }, { key: "fibre_g", label: "Fibre", unit: "g" },
  { key: "water_ml", label: "Water", unit: "mL" }, { key: "std_drinks", label: "Standard drinks", unit: "" },
];
export default function Targets() {
  const { data, error, setData } = useBody<{ targets: Target[] }>("/food/targets", ["food"]);
  const [form, setForm] = useState<Record<string, string>>({}), [said, say] = useState<string | null>(null);
  useEffect(() => {
    if (!data) return;
    const f: Record<string, string> = {};
    for (const t of data.targets) { if (t.key === "energy_kj") f.energy_cal = String(Math.round(t.value / 4.184)); else f[t.key] = String(t.value); if (t.key === "protein_g" && t.low !== null) f.protein_low_g = String(t.low); }
    setForm(f);
  }, [data]);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const patch: Record<string, number | null> = {};
    for (const k of [...FIELDS.map(x => x.key), "protein_low_g"]) { const v = (form[k] ?? "").trim(); patch[k] = v ? Number(v.replace(",", ".")) : null; }
    if (patch.protein_g === null) patch.protein_low_g = null;
    try { setData(await body<{ targets: Target[] }>("/food/targets", "PUT", patch)); say("Saved."); } catch (err) { say(fault(err)); }
  };
  const field = (k: string) => ({ value: form[k] ?? "", onChange: (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value }), inputMode: "decimal" as const });
  return <div className="hs-page">
    <h2 className="hs-h2">Targets</h2>
    <p className="hs-quiet">Your own daily targets, if you want any. None are set unless you set them, and Tavi never suggests one. Leave a box empty for no target. The day shows one plain line against them.</p>
    {error && <p className="hs-error" role="alert">{error}</p>}
    <form className="hs-section" onSubmit={save} aria-label="Your targets">
      {FIELDS.map(f => <p key={f.key} className="hs-inline"><label>{f.label} {f.key === "protein_g" && <><input aria-label="Protein from (g)" {...field("protein_low_g")} style={{ width: "5em" }} /> to </>}<input aria-label={`${f.label}${f.unit ? ` (${f.unit})` : ""}`} {...field(f.key)} style={{ width: "6em" }} /> {f.unit}</label></p>)}
      <button className="space-btn hs-primary" type="submit">Save targets</button> <span className="hs-said" role="status">{said}</span>
    </form>
  </div>;
}
