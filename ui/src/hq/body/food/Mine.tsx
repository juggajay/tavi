// Food, My foods: his products (scanned), labels (read from a photo) and saved meals. Edit a name, brand or serve;
// merge two that are the same thing (entries of the one then name the other); delete (entries keep their figures).
import { useState } from "react";
import { body, fault, useBody } from "../helpers";
import { cal } from "../../../shared/eating/types";

type Food = { id: string; kind: string; name: string; brand: string; basis: string; kj: number | null; protein_g: number | null; serve_g: number | null; serve_name: string; source: string; barcode: string | null; uses: number; items: { name: string }[] };
const KIND: Record<string, string> = { product: "Scanned", label: "Label", meal: "Meal", own: "Own" };

export default function Mine() {
  const { data, error, reload } = useBody<{ foods: Food[] }>("/food/mine", ["food"]);
  const [said, say] = useState<string | null>(null), [editing, edit] = useState<string | null>(null), [asking, ask] = useState<string | null>(null), [merging, merge] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, words: string) => { try { await fn(); await reload(); say(words); } catch (e) { say(fault(e)); } };
  const foods = data?.foods ?? [];
  return <div className="hs-page">
    <h2 className="hs-h2">My foods</h2>
    <p className="hs-quiet">Packets you scanned, labels your bot read from a photo, and meals you saved. They come first when you search.</p>
    <span className="hs-said" role="status">{said}</span>
    {error && <p className="hs-error" role="alert">{error}</p>}
    {data && !foods.length && <p className="hs-quiet">None yet. Scan a packet on the phone, send your bot a photo of a nutrition panel, or ask it to save a meal.</p>}
    {foods.length > 0 && <table className="hs-table" aria-label="My foods"><thead><tr><th scope="col">Food</th><th scope="col">Kind</th><th scope="col">Per 100</th><th scope="col">Serve</th><th scope="col">Used</th><th scope="col"><span className="hs-hidden">Change</span></th></tr></thead>
      <tbody>{foods.map(f => <tr key={f.id} data-food={f.id}>
        <td>{editing === f.id ? <Edit food={f} save={patch => void run(async () => { await body(`/food/mine/${f.id}`, "PATCH", patch); edit(null); }, "Saved.")} cancel={() => edit(null)} />
          : <>{f.name}{f.brand ? ` (${f.brand})` : ""}{f.kind === "meal" ? <small className="hs-quiet"> · {f.items.map(i => i.name.split(",")[0]).join(", ")}</small> : null}</>}</td>
        <td>{KIND[f.kind] ?? f.kind}</td>
        <td className="hs-num">{f.kind === "meal" ? `${cal(f.kj ?? 0)} Cal in all` : `${cal(f.kj ?? 0)} Cal, ${f.protein_g ?? "–"} g protein`}</td>
        <td>{f.serve_g ? `${f.serve_g} ${f.basis === "ml" ? "mL" : "g"}${f.serve_name ? ` (${f.serve_name})` : ""}` : "–"}</td>
        <td className="hs-num">{f.uses}</td>
        <td>{asking === f.id
          ? <span className="hs-ask">Delete {f.name}? Entries keep their figures. <button className="space-btn" data-escape onClick={() => ask(null)}>Keep it</button><button className="space-btn hs-danger" onClick={() => { ask(null); void run(() => body(`/food/mine/${f.id}`, "DELETE"), "Deleted."); }}>Delete it</button></span>
          : merging === f.id
            ? <Merge food={f} others={foods.filter(o => o.id !== f.id && (o.kind === "meal") === (f.kind === "meal"))} cancel={() => merge(null)} merge={into => void run(async () => { await body(`/food/mine/${f.id}/merge`, "POST", { into }); merge(null); }, "Merged.")} />
            : <span className="hs-merge"><button className="space-btn" aria-label={`Edit ${f.name}`} onClick={() => edit(f.id)}>Edit</button><button className="space-btn" aria-label={`Merge ${f.name}`} onClick={() => merge(f.id)}>Merge</button><button className="space-btn" aria-label={`Delete ${f.name}`} onClick={() => ask(f.id)}>Delete</button></span>}</td>
      </tr>)}</tbody></table>}
  </div>;
}

function Edit({ food, save, cancel }: { food: Food; save: (patch: Record<string, unknown>) => void; cancel: () => void }) {
  const [name, setName] = useState(food.name), [brand, setBrand] = useState(food.brand), [serve, setServe] = useState(food.serve_g ? String(food.serve_g) : "");
  return <span className="hs-merge" role="group" aria-label={`Edit ${food.name}`}>
    <input aria-label="Name" value={name} onChange={e => setName(e.target.value)} />
    {food.kind !== "meal" && <><input aria-label="Brand" value={brand} onChange={e => setBrand(e.target.value)} placeholder="Brand" />
      <input aria-label="Serve in grams" inputMode="decimal" value={serve} onChange={e => setServe(e.target.value)} placeholder="Serve g" style={{ width: "6em" }} /></>}
    <button className="space-btn hs-primary" onClick={() => save({ name, ...(food.kind !== "meal" ? { brand, serve_g: serve.trim() ? Number(serve) : null } : {}) })}>Save</button>
    <button className="space-btn" data-escape onClick={cancel}>Cancel</button>
  </span>;
}
function Merge({ food, others, merge, cancel }: { food: Food; others: Food[]; merge: (into: string) => void; cancel: () => void }) {
  const [into, setInto] = useState(others[0]?.id ?? "");
  if (!others.length) return <span className="hs-merge">Nothing to merge it with. <button className="space-btn" data-escape onClick={cancel}>Back</button></span>;
  return <span className="hs-merge" role="group" aria-label={`Merge ${food.name}`}>
    Same as <select aria-label="Keep this one" value={into} onChange={e => setInto(e.target.value)}>{others.map(o => <option key={o.id} value={o.id}>{o.name}{o.brand ? ` (${o.brand})` : ""}</option>)}</select>
    <button className="space-btn hs-primary" onClick={() => merge(into)}>Merge into it</button>
    <button className="space-btn" data-escape onClick={cancel}>Cancel</button>
  </span>;
}
