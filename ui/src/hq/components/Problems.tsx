// The problems the bots reported this week (report_problem): one quiet line in the sidebar, only when there are any,
// opening a plain list. Nothing here changes anything.
import { useState } from "react";
import { Modal } from "./Modal";
import { request } from "../lib/api";

type Problem = { bot: string; name: string; kind: string; tool: string | null; detail: string; count: number; days: number; last: string };
const KIND: Record<string, string> = {
  tool_failed: "A tool failed", wrong_result: "A tool gave a wrong result", missing_tool: "A tool it needed is missing",
  missing_file: "A file it needed is missing", sign_in_broken: "A sign-in stopped working", instructions_conflict: "Its instructions conflict", other: "Something else",
  // the app's own line (src/guest/openaiModels.ts), never a bot's
  model_refused: "OpenAI stopped offering a model",
};
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function ProblemsLine({ count }: { count: number }) {
  const [list, setList] = useState<Problem[] | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const show = () => {
    setOpen(true); setError("");
    request<{ problems: Problem[] }>("/problems").then((r) => setList(r.problems)).catch(() => setError("The list couldn't be read just now."));
  };
  if (count <= 0) return null;
  return <>
    <button type="button" className="sidebar__update sidebar__problems quiet" onClick={show}>{plural(count, "problem", "problems")} reported by the bots this week</button>
    {open && <Modal label="Problems the bots reported" onClose={() => setOpen(false)}>
      <div className="problems">
        <p className="quiet">What the bots said got in their way this week, newest first. Nothing has been changed.</p>
        {error && <p role="alert">{error}</p>}
        {!list && !error && <p className="quiet">Reading the list…</p>}
        {list && !list.length && <p>None this week.</p>}
        {list && list.length > 0 && <ul className="problems__list">{list.map((p) => <li key={`${p.bot}|${p.kind}|${p.tool ?? ""}`}>
          <strong>{p.name}</strong>{" · "}{KIND[p.kind] ?? KIND.other}{p.tool ? `: ${p.tool}` : ""}
          <span className="quiet">{" · "}{plural(p.count, "time", "times")} over {plural(p.days, "day", "days")}, last {new Date(p.last).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</span>
          <p>{p.detail}</p>
        </li>)}</ul>}
      </div>
    </Modal>}
  </>;
}
