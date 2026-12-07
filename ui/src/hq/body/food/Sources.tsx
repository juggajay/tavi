// Food, About the data: where the figures come from and the credits their licences ask for, whether the Australian
// food data is on this PC, and what exact, close and rough mean.
import { useBody } from "../helpers";
import type { FoodScreen } from "../../../shared/eating/types";

export default function Sources() {
  const { data, error } = useBody<FoodScreen>("/food", []);
  if (!data) return <div className="hs-page"><p className="hs-loading" role="status">{error ?? "Reading"}</p></div>;
  const ref = data.reference;
  return <div className="hs-page hs-credit-block">
    <h2 className="hs-h2">About the data</h2>
    <section className="hs-section" aria-label="How sure">
      <h3 className="hs-h3">How sure each entry is</h3>
      <p><b>Exact</b>: from a label or a barcode, with the amount stated. <b>Close</b>: from the food data, with a stated or standard portion. <b>Rough</b>: an estimate from a description or a photo. A photo alone runs low, often by about a third; a photo with a few words about what and how much is much closer; a scanned packet or a named food with an amount is close to exact.</p>
    </section>
    <section className="hs-section" aria-label="Australian food data">
      <h3 className="hs-h3">Australian food data</h3>
      {ref.ready ? <p className="hs-quiet">{ref.foods.toLocaleString("en-AU")} foods on this PC, fetched {new Date(ref.built_at).toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric" })}: {ref.sources.join(", ")}.</p>
        : <p className="hs-error">{ref.words}</p>}
      <p>{data.credits.fsanz.words}</p>
      <p>Licence: <a href={data.credits.fsanz.link} target="_blank" rel="noreferrer">{data.credits.fsanz.link}</a></p>
    </section>
    <section className="hs-section" aria-label="Product data">
      <h3 className="hs-h3">Packets</h3>
      <p>{data.credits.off.words}</p>
      <p>Licence: <a href={data.credits.off.link} target="_blank" rel="noreferrer">{data.credits.off.link}</a></p>
    </section>
  </div>;
}
