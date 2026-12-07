// A logged gym session's Watch figures, on the session's page in Training, when a Watch strength workout goes with it
// (worked out on the PC: src/body/watch.ts matchDay). "Watch: 48 min, average pulse 112, top 156, 320 Cal (1,339 kJ)."
import { useBody } from "./helpers";
import type { SessionWatch as Answer } from "../../shared/watch/types";

export function SessionWatch({ id }: { id: string }) {
  const { data } = useBody<Answer>(`/watch/sessions/${id}`, ["watch", "training"]);
  return data?.watch ? <p className="hs-quiet" data-session-watch>{data.watch.words}</p> : null;
}
