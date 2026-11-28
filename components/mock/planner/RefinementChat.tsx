"use client";

import { useState } from "react";
import { Loader2, Send, X } from "lucide-react";
import { toast } from "@/components/mock/ui/Toaster";
import type { DiffPreviewOp } from "@/lib/server/planner/types";
import styles from "./planner.module.css";

interface Proposal {
  answer: string;
  changeRequestId: string | null;
  diffPreview: { ops: DiffPreviewOp[] } | null;
}

export default function RefinementChat({ planId, version, onApplied }: {
  planId: string;
  version: number;
  onApplied: () => Promise<void>;
}) {
  const [instruction, setInstruction] = useState("");
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [pending, setPending] = useState(false);
  const canApply = !!proposal?.changeRequestId && !!proposal.diffPreview?.ops.length;
  const endpoint = `/api/planner/${encodeURIComponent(planId)}/chat`;

  async function propose() {
    if (pending || !instruction.trim()) return;
    setPending(true);
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: instruction.trim(), expectedVersion: version }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not propose the plan change.");
      setProposal(result);
      setInstruction("");
    } catch (error) {
      toast({ title: "Couldn’t propose that change", detail: error instanceof Error ? error.message : String(error), tone: "info" });
    } finally {
      setPending(false);
    }
  }

  async function apply() {
    if (pending || !canApply) return;
    setPending(true);
    try {
      const response = await fetch(endpoint + "/apply", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ changeRequestId: proposal?.changeRequestId, expectedVersion: version }),
      });
      if (!response.ok) {
        const result = await response.json();
        throw new Error(result.error ?? "Could not apply the plan change.");
      }
      setProposal(null);
      toast({ title: "Workforce plan updated", tone: "ok" });
      await onApplied();
    } catch (error) {
      toast({ title: "Couldn’t apply that change", detail: error instanceof Error ? error.message : String(error), tone: "info" });
    } finally {
      setPending(false);
    }
  }

  return (
    <section className={styles.commandBar} aria-label="Workforce plan refinement">
      {proposal && (
        <div className={styles.gateSection} role="status">
          <p className="oa-micro">{canApply ? "Proposed change" : "Plan guidance"}</p>
          <p>{proposal.answer}</p>
          {canApply && (
            <>
              <ul className={styles.insList}>
                {proposal.diffPreview?.ops.map((op, i) => <li className={styles.insItem} key={i}>{op.summary}</li>)}
              </ul>
              <div className="oa-cluster">
                <button className="oa-btn oa-btn--ghost oa-btn--sm" disabled={pending} onClick={() => setProposal(null)}>
                  <X size={13} aria-hidden /> Discard
                </button>
                <button className="oa-btn oa-btn--primary oa-btn--sm" disabled={pending} onClick={apply}>
                  {pending && <Loader2 size={13} className="oa-spin" aria-hidden />} Apply change
                </button>
              </div>
            </>
          )}
        </div>
      )}
      {!canApply && (
        <form className={styles.cmdRow} onSubmit={event => { event.preventDefault(); void propose(); }}>
          <input className={styles.cmdInput} aria-label="Describe a plan change" value={instruction}
            placeholder="Ask about the plan or describe a change to an agent"
            onChange={event => setInstruction(event.target.value)} disabled={pending} />
          <button type="submit" className="oa-btn oa-btn--primary oa-btn--sm" disabled={pending || !instruction.trim()}>
            {pending ? <Loader2 size={13} className="oa-spin" aria-hidden /> : <Send size={13} aria-hidden />} Ask Oriant
          </button>
        </form>
      )}
    </section>
  );
}
