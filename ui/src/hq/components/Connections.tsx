import { useEffect, useRef } from "react";
import { connectionsView } from "../../shared/items/connections-load";
import type { ConnectionsPayload } from "../../../../src/connections/shape";
export function Connections({ payload = {} }: { payload?: ConnectionsPayload }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => { if (host.current) return connectionsView(host.current, payload); }, [payload.selected, payload.practice]);
  return <main ref={host} style={{ overflow: "auto", minHeight: 0 }} />;
}
