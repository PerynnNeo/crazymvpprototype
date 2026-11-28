"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, ArrowUpRight, BookOpen, Building2, Check, CheckCheck, FileText, Landmark, LockKeyhole, Mail, PackageCheck, Pause, Search, ShieldCheck, X } from "lucide-react";
import { isHarborlineRehearsal, rehearsalFetch } from "@/lib/demo/brightpath-client";
import { correctionRequest, dollars, HARBORLINE_AGENT_KEY, HARBORLINE_AGENT_NAME, HARBORLINE_COMPANY, HARBORLINE_MISSING_TICKET_LABELS, INVOICE_CASES, invoiceEvidence, isInvoicePolicy, reviewInvoice, type InvoiceCase, type InvoiceEvidence, type InvoicePolicy } from "@/lib/demo/harborline";
import { useDemoStore } from "@/lib/mock/store";
import styles from "./invoices.module.css";

const storageKey = "oriant-harborline-invoice-v1";
const stages = ["design", "built", "review", "approved"] as const;
type Stage = typeof stages[number];
type Source = "current" | "previous" | "job" | "authorization";
interface DeskState { session: string; policy: InvoicePolicy; stage: Stage; example: InvoiceCase }

function restoredDesk(session: string, policy: InvoicePolicy): DeskState {
  const initial: DeskState = { session, policy, stage: "design", example: "friday" };
  try {
    const stored: Partial<DeskState> | null = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
    if (!stored || stored.session !== session || !isInvoicePolicy(stored.policy) || stored.policy.missingTicket !== policy.missingTicket ||
      !stored.stage || !stages.includes(stored.stage) || !stored.example || !Object.hasOwn(INVOICE_CASES, stored.example)) return initial;
    if (stored.stage === "approved" && reviewInvoice(invoiceEvidence(stored.example), policy).decision !== "hold") return initial;
    return { ...initial, stage: stored.stage, example: stored.example };
  } catch { return initial; }
}

function SourceButton({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return <button type="button" className={styles.sourceButton} onClick={onClick}>{children}<ArrowUpRight size={14} aria-hidden /></button>;
}

function DocumentDialog({ source, evidence, close }: { source: Source; evidence: InvoiceEvidence; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement;
    element?.showModal();
    return () => {
      element?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  const { current, previous } = evidence;
  const historic = source === "previous";
  const record = historic ? previous : current;
  const paidLine = historic ? "Paid · Tue, Nov 24" : "Received · Fri, Nov 27";
  const title = source === "job" ? "Signed work ticket" : source === "authorization" ? "Approved work" : historic ? evidence.priorInvoice : evidence.invoice;
  return <dialog ref={dialog} className={styles.dialog} aria-labelledby="invoice-document-title" onCancel={event => { event.preventDefault(); close(); }}
    onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <article className={styles.document}>
      <div className={styles.row}><span className={styles.kicker}><FileText size={15}/>Source document</span>
        <button type="button" className={styles.close} onClick={close} aria-label="Close document"><X size={18}/></button></div>
      <h2 id="invoice-document-title">{title}</h2>
      <p>{source === "job" ? "Calder House · Maintenance records" : source === "authorization" ? "Harborline · Purchase order CH-318" : record.vendor}</p>
      <dl className={styles.documentLines}>
        {source === "job" ? <>
          <div><dt>Work ticket</dt><dd>{current.ticket ?? "Awaiting signed ticket"}</dd></div>
          <div><dt>Property</dt><dd>{current.property}</dd></div>
          <div><dt>Equipment</dt><dd>Rooftop HVAC unit 3</dd></div>
          <div><dt>Visit</dt><dd>Repair and crane lift</dd></div>
          <div><dt>Site sign-off</dt><dd>{current.ticket ? "Robin Hale · Building manager" : "Requested"}</dd></div>
        </> : source === "authorization" ? <>
          <div><dt>Repair purchase order</dt><dd>{dollars(evidence.repair)}</dd></div>
          <div><dt>Crane lift · approved by Leah via email</dt><dd>{dollars(evidence.approvedExtra)}</dd></div>
          <div><dt>Total authorization</dt><dd>{dollars(evidence.repair + evidence.approvedExtra)}</dd></div>
        </> : <>
          <div><dt>Accounts ledger</dt><dd>{paidLine}</dd></div>
          <div><dt>Service property</dt><dd>{record.property}</dd></div>
          {!historic && <div><dt>Rooftop HVAC repair</dt><dd>{dollars(evidence.repair)}</dd></div>}
          <div className={styles.highlightLine}><dt>{record.charge}<small>{record.ticket ? "Signed ticket " + record.ticket : "Ticket missing"}</small></dt><dd>{dollars(record.amount)}</dd></div>
          <div><dt>{historic ? "Payment reference" : "Prior payments credited"}</dt><dd>{historic ? "AP-1124-07" : dollars(evidence.invoiceCredit)}</dd></div>
          <div><dt>{historic ? "Paid by Finance" : "Amount due"}</dt><dd>{dollars(historic ? previous.amount : evidence.repair + current.amount - evidence.invoiceCredit)}</dd></div>
        </>}
      </dl>
    </article>
  </dialog>;
}

function IncomingInvoice({ evidence, open }: { evidence: InvoiceEvidence; open: (source: Source) => void }) {
  const { current } = evidence;
  return <section className={styles.paper} aria-label="Incoming contractor invoice">
    <div className={styles.row}><span className={styles.kicker}><Mail size={14}/>Accounts inbox</span><span className={styles.small}>Friday, Nov 27</span></div>
    <div className={styles.paperHeading}><div><span className={styles.documentCode}>{evidence.invoice}</span><h2>{current.vendor}</h2></div><span className={styles.monogram} aria-hidden>NM</span></div>
    <p className={styles.small}>{current.property} · Maintenance services</p>
    <dl className={styles.invoiceLines}><div><dt>Rooftop HVAC repair</dt><dd>{dollars(evidence.repair)}</dd></div>
      <div><dt>{current.charge}</dt><dd>{dollars(current.amount)}</dd></div>
      <div><dt>Prior payments credited</dt><dd>{dollars(evidence.invoiceCredit)}</dd></div></dl>
    <div className={styles.amount}><span>Amount due</span><strong>{dollars(evidence.repair + current.amount - evidence.invoiceCredit)}</strong></div>
    <div className={styles.paperFoot}><SourceButton onClick={() => open("current")}>View invoice {evidence.invoice}</SourceButton></div>
  </section>;
}

function InvoiceComparison({ evidence, policy, open }: { evidence: InvoiceEvidence; policy: InvoicePolicy; open: (source: Source) => void }) {
  const result = reviewInvoice(evidence, policy);
  return <section className={styles.paper} aria-label="Invoice evidence">
    <span className={styles.kicker}><BookOpen size={15}/>Invoice evidence</span>
    <h2 className={styles.evidenceTitle}>{result.decision === "hold" ? "One lift, two invoices" :
      result.decision === "missing" ? "Verify the service visit" : evidence.invoiceCredit ? "Credit applied to the bill" : "Two separate visits"}</h2>
    <p className={styles.small}>{evidence.current.vendor} · {evidence.current.property}</p>
    <div className={styles.comparison}>
      {(["current", "previous"] as const).map(type => {
        const paid = type === "previous";
        const record = evidence[type];
        const number = paid ? evidence.priorInvoice : evidence.invoice;
        return <article key={type} className={styles.record} aria-label={paid ? "Paid invoice line" : "Current invoice line"}>
          <span className={styles.recordType}>{paid ? "Previously paid" : "Current bill"}</span>
          <h3>{number}</h3>
          <span className={styles.recordDate}>{paid ? "Tue, Nov 24" : "Fri, Nov 27"}</span>
          <div className={styles.highlight}><span>{record.ticket ? "Signed ticket " + record.ticket : "Ticket missing"}</span>
            <p>{record.charge}</p><strong>{dollars(record.amount)}</strong></div>
          <SourceButton onClick={() => open(type)}>{paid ? "View paid invoice " : "View invoice "}{number}</SourceButton>
        </article>;
      })}
    </div>
    <div className={styles.evidenceFoot}><span>Prior payments credited on {evidence.invoice}</span><strong>{dollars(evidence.invoiceCredit)}</strong></div>
  </section>;
}

export default function InvoiceDesk() {
  const [desk, setDesk] = useState<DeskState | null>(null);
  const [blocked, setBlocked] = useState<"discovery" | "planner" | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!isHarborlineRehearsal()) { setBlocked("discovery"); return; }
      const response = await rehearsalFetch("/api/planner/context");
      const ctx = await response.json();
      if (cancelled) return;
      if (!response.ok) { setBlocked("discovery"); return; }
      const reviewer = ctx.agents?.find((a: { agent_key: string }) => a.agent_key === HARBORLINE_AGENT_KEY);
      const policy = reviewer?.config?.invoicePolicy;
      if (!isInvoicePolicy(policy) || ctx.plan?.status !== "approved" || reviewer?.status !== "configured") { setBlocked("planner"); return; }
      setDesk(restoredDesk(ctx.sessionId, policy));
    }
    void load().catch(() => { if (!cancelled) setBlocked("discovery"); });
    return () => { cancelled = true; };
  }, []);
  function move(next: DeskState) {
    try { sessionStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Allow the open review to continue. */ }
    setDesk(next);
    const journey = { design: "plan_approved", built: "sandbox_ready", review: "validation_review", approved: "ready_to_activate" } as const;
    useDemoStore.getState().setJourney(journey[next.stage]);
  }
  if (blocked) return <main className="oa-page oa-page--narrow oa-stack"><h1 className="oa-h1">{HARBORLINE_COMPANY}</h1>
    <p>{blocked === "planner" ? "Approve the reviewer’s instructions and workforce plan to open the Friday payment run." : "Open Leah’s company discovery to begin the Friday payment run."}</p>
    <Link className="oa-btn oa-btn--primary" href={blocked === "planner" ? "/app/planner" : "/app/onboarding?demo=harborline"}>{blocked === "planner" ? "Review workforce plan" : "Open company discovery"}</Link></main>;
  if (!desk) return <main className="oa-page" aria-busy="true">Opening invoice review…</main>;
  const { stage, policy, example } = desk;
  const checked = stage === "review" || stage === "approved";
  const approved = stage === "approved";
  const evidence = invoiceEvidence(example);
  const result = reviewInvoice(evidence, policy);
  const hold = result.decision === "hold";
  const beforeReview = example === "missing" ? "The job total is approved. The signed service ticket is missing from the contractor’s records." :
    example === "credited" ? "This bill includes a credit for an earlier payment. Check the amount due against the signed ticket and ledger." :
      "The repair is signed off and the bill matches the approved work. Check the charge against prior payments.";
  return <main className={styles.page}>
    <header className={styles.header}><div><span className={styles.kicker}><Building2 size={15}/>Harborline · Accounts payable</span><h1>Friday payment run</h1></div>
      <span className={styles.sandbox}><LockKeyhole size={14}/>Sandbox · Payments off</span></header>
    <div className={styles.layout}>
      {checked ? <InvoiceComparison evidence={evidence} policy={policy} open={setSource}/> : <IncomingInvoice evidence={evidence} open={setSource}/>}
      <section className={styles.decision} data-reviewed={checked} aria-label="Reviewer decision">
        <span className={styles.kicker}><ShieldCheck size={15}/>{HARBORLINE_AGENT_NAME}</span>
        {!checked ? <>
          <h2>{stage === "design" ? "Build the invoice reviewer" : "Check this invoice"}</h2>
          <p className={styles.summary}>{stage === "design" ? "Leah approved the reviewer’s instructions. Build it to check the bill against the job records and payment ledger." : beforeReview}</p>
          <div className={styles.sources}>
            <button type="button" onClick={() => setSource("authorization")}><span><CheckCheck size={17}/>Approved work</span><b>{dollars(evidence.repair + evidence.approvedExtra)} <ArrowUpRight size={13}/></b></button>
            <button type="button" onClick={() => setSource("job")}><span><FileText size={17}/>Signed work ticket</span><b>{evidence.current.ticket ? "#" + evidence.current.ticket : "Missing"} <ArrowUpRight size={13}/></b></button>
          </div>
          <button type="button" className={styles.primary} onClick={() => move({ ...desk, stage: stage === "design" ? "built" : "review" })}>
            {stage === "design" ? <PackageCheck size={16}/> : <Search size={16}/>} {stage === "design" ? "Build invoice reviewer" : "Run invoice review"} <ArrowRight size={16}/></button>
        </> : hold ? <>
          <h2 aria-live="polite">{approved ? "Correction request approved" : "Invoice on hold"}</h2>
          <div className={styles.balance}><div><span>Missing credit</span><strong>{dollars(result.uncredited)}</strong></div><div><span>Corrected balance</span><strong>{dollars(result.correctedBalance)}</strong></div></div>
          <div className={styles.reply}><span className={styles.kicker}><Mail size={14}/>{approved ? "Approved vendor draft" : "Draft to Northbank Mechanical"}</span>
            <p>{correctionRequest(evidence, result.uncredited, result.correctedBalance)}</p></div>
          {approved ? <div className={styles.receipt}><Check size={16}/>Approved by Leah · Sandbox outbox</div> :
            <button type="button" className={styles.primary} onClick={() => move({ ...desk, stage: "approved" })}><Check size={16}/>Approve correction request</button>}
          <div className={styles.status}><span><Pause size={13}/>Invoice on hold</span><span><Landmark size={14}/>$0 released</span></div>
        </> : result.decision === "missing" ? <>
          <h2>Signed ticket needed</h2><p className={styles.summary}>The contractor and amount match. The reviewer needs the signed work ticket to verify this charge.</p>
          <div className={styles.reply}><span className={styles.kicker}>From Leah’s instructions</span><p>{HARBORLINE_MISSING_TICKET_LABELS[policy.missingTicket]} for the signed service record.</p></div>
          <div className={styles.status}><span><Pause size={13}/>Waiting for evidence</span><span><Landmark size={14}/>$0 released</span></div>
        </> : <>
          <h2>Ready for Finance review</h2><p className={styles.summary}>{evidence.invoiceCredit
            ? "The contractor credited the prior crane-lift payment. The amount due reflects the credit."
            : "The paid crane lift belongs to a different signed ticket. Both visits have their own service record."}</p>
          <div className={styles.balance}><div><span>Amount due</span><strong>{dollars(result.due)}</strong></div><div><span>Missing credit</span><strong>{dollars(result.uncredited)}</strong></div></div>
          <div className={styles.status}><span><Landmark size={14}/>Finance releases payments</span><span>$0 released</span></div>
        </>}
      </section>
    </div>
    {stage !== "design" && <div className={styles.caseSelector}><label htmlFor="review-case">Review case</label>
      <select id="review-case" value={example} onChange={event => move({ ...desk, stage: "built", example: event.target.value as InvoiceCase })}>
        {Object.entries(INVOICE_CASES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></div>}
    {source && <DocumentDialog source={source} evidence={evidence} close={() => setSource(null)}/>}
  </main>;
}
