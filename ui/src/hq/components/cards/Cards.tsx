// Adapted from Bot HQ (MIT), github.com/nickvasilescu/bot-hq
import { useState } from "react";
import type { Approval } from "../../../../../src/shared/protocol";
import type { Row } from "../../types";
import { useStore, sendSocket, set } from "../../store";
type Card = Extract<Row["body"], { kind: "card" }>;
function revisedApproval(original: Approval, requestId: string, edit: { subject: string; body: string }) {
  let stop: () => void;
  let timer: ReturnType<typeof setTimeout>;
  const promise = new Promise<Approval>((resolve, reject) => {
    stop = useStore.subscribe(s => {
      const next = Object.values(s.approvals).find(a => a.revision?.original_id === original.id && a.revision.request_id === requestId && (a.id !== original.id || a.nonce !== original.nonce));
      if (next) {
        stop(); clearTimeout(timer);
        const sameRecipients = (a: string[] = [], b: string[] = []) => JSON.stringify(a) === JSON.stringify(b);
        if (next.kind !== "email" || next.operation !== "email.send" || next.account !== original.account ||
            !sameRecipients(next.to, original.to) || !sameRecipients(next.cc, original.cc) || !sameRecipients(next.bcc, original.bcc) ||
            next.subject !== edit.subject || next.body !== edit.body) {
          reject(new Error("The email changed while you were editing. Nothing was sent. Please check it again."));
        } else resolve(next);
      }
    });
    timer = setTimeout(() => { stop(); reject(new Error("Couldn't save the changes. Nothing was sent.")); }, 5000);
  });
  return { promise, cancel: () => { stop(); clearTimeout(timer); } };
}
export function ApprovalCard({ card }: { card: Card }) {
  const approvals = useStore(s => s.approvals), decided = useStore(s => s.decided);
  const items = useStore(s => s.items);
  const direct = approvals[card.ref];
  const approval = direct ?? Object.values(approvals).find(a => a.item_id === card.ref);
  const item = items[card.ref] ?? Object.values(items).find(it => it.kind === "draft" && it.payload.approval_id === card.ref);
  const payload = item?.kind === "draft" ? item.payload : undefined;
  const [subject, setSubject] = useState<string | null>(null), [body, setBody] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false);
  // The approval this card has already answered. Its buttons stay off until the answer comes back: a job card's trials
  // take minutes, and a second tap meant a second trial (9 December 2026).
  const [sentFor, setSentFor] = useState<string | null>(null);
  const [detailsOpen, showDetails] = useState(false);
  const waiting = (!card.state || card.state === "waiting") && !!approval && Date.parse(approval.expires_at) > Date.now();
  const email = approval?.kind === "email" || payload?.operation === "email.send";
  const subjectValue = subject ?? approval?.subject ?? payload?.subject ?? "";
  const bodyValue = body ?? approval?.body ?? payload?.body ?? "";
  // (answered here, or from the "needs you" layer: NeedsLayer.tsx)
  const sent = !!approval && (sentFor === approval.id || !!decided[approval.id]);
  const decide = async (decision: "approve" | "reject", task = false) => {
    if (!approval || busy || sent) return;
    setBusy(true); setError(null);
    try {
      let current: Approval = approval;
      if (decision === "approve" && email && (subjectValue !== approval.subject || bodyValue !== approval.body)) {
        const requestId = crypto.randomUUID();
        const next = revisedApproval(approval, requestId, { subject: subjectValue, body: bodyValue });
        try { sendSocket({ type: "revise", id: approval.id, nonce: approval.nonce, subject: subjectValue, body: bodyValue, request_id: requestId }); current = await next.promise; }
        finally { next.cancel(); }
      }
      sendSocket({ type: "decide", id: current.id, nonce: current.nonce, decision, ...(task && current.task ? { scope: "task" as const } : {}) });
      setSentFor(current.id); set(s => ({ decided: { ...s.decided, [current.id]: true } }));
    } catch (err) { setError(err instanceof Error ? err.message : "Nothing was sent. Please try again."); }
    finally { setBusy(false); }
  };
  return <section className={`approval-card${waiting ? " is-waiting" : ""}`} aria-label={card.title}>
    <b>{card.title}</b>
    {email && <p className="approval-summary">Send “{subjectValue}” to {(approval?.to ?? payload?.to ?? []).join(", ")}.</p>}
    {email && <div className="approval-addresses">
      <p><b>From: </b><span>{approval?.account ?? payload?.account ?? ""}</span></p>
      <p><b>To: </b><span>{(approval?.to ?? payload?.to ?? []).join(", ")}</span></p>
      <p><b>CC: </b><span>{(approval?.cc ?? payload?.cc ?? []).join(", ") || "None"}</span></p>
      <p><b>BCC: </b><span>{(approval?.bcc ?? payload?.bcc ?? []).join(", ") || "None"}</span></p>
    </div>}
    {waiting ? <><div className="button-row"><button className="btn btn--primary" disabled={busy || sent} onClick={() => void decide("approve")}>Approve</button>{approval?.task && <button className="btn btn--secondary" disabled={busy || sent} onClick={() => void decide("approve", true)}>Allow for this task</button>}<button className="btn btn--secondary" disabled={busy || sent} onClick={() => void decide("reject")}>Don't</button></div>{approval?.task && !sent && <p className="quiet approval-task-note">Allow for this task also covers the other {approval.task} in this task, with no more taps.</p>}{sent && <p className="quiet" role="status">Sent. The result shows here when it's done.</p>}</> :<p role="status">{card.state === "approved" ? "Approved" : card.state === "declined" ? "Not approved" : "This one is no longer waiting for your OK."}</p>}
      {approval?.operation !== "connection.change" && <button className="link-btn approval-details-toggle" aria-expanded={detailsOpen} onClick={() => showDetails(!detailsOpen)}>{detailsOpen ? "Hide details" : "Show details"}</button>}
      {(detailsOpen || approval?.operation === "connection.change") && <div className="approval-details">{email && <><label>Subject<input className="text-input" value={subjectValue} disabled={!waiting || busy} onChange={e => setSubject(e.target.value)} /></label><label>Email text<textarea value={bodyValue} disabled={!waiting || busy} onChange={e => setBody(e.target.value)} /></label></>}{approval?.rows?.map(row => <p key={row.label}><b>{row.label}: </b>{row.value}</p>)}<p className="quiet">Nothing goes out until you approve.</p></div>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}
