"use client";

import { useEffect, useState } from "react";
import { AudioLines, Check, ClipboardList, Keyboard, Mic, MicOff, Pencil, Phone, PhoneOff } from "lucide-react";
import { isBakehouseRehearsal, isHarborlineRehearsal, rehearsalFetch } from "@/lib/demo/brightpath-client";
import { useDemoStore } from "@/lib/mock/store";
import type { PlanAgent } from "@/lib/mock/types";
import { useLiveCall } from "@/components/live-discovery/useLiveCall";
import { suggestWalkInReserve } from "@/lib/demo/bakehouse";
import { HARBORLINE_AGENT_KEY, HARBORLINE_MISSING_TICKET_LABELS, isInvoicePolicy, suggestMissingTicketAction, type InvoicePolicy, type MissingTicketAction } from "@/lib/demo/harborline";
import { agentDesignTool, type InterviewQuestion as Question, type InterviewSession as Session } from "./agentDesignTool";
import AgentKnowledgePanel from "./AgentKnowledgePanel";
import styles from "./agents.module.css";

type Spec = Record<string, string | Record<string, string>>;
type Clarification = { done: true; agent: { config: Record<string, unknown> } } | { done: false; questions: Question[] };

const titles: Record<string, string> = {
  objective: "Objective", trigger: "Trigger", inputs: "Required inputs", rules: "Decision rules",
  tools: "Systems", forbidden: "Human approvals and limits", escalation: "Escalation", success: "Success criteria",
};
const label = (key: string) => titles[key] ?? key.replace(/[_-]/g, " ");

function readSpec(config?: Record<string, unknown>): Spec {
  const spec = config?.spec;
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) return {};
  const result: Spec = {};
  for (const [key, value] of Object.entries(spec)) {
    if (typeof value === "string") result[key] = value;
    if (key === "notes" && value && typeof value === "object") {
      result.notes = Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    }
  }
  return result;
}

async function post<T>(path: string, payload?: object, signal?: AbortSignal): Promise<T> {
  const response = await rehearsalFetch(path, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload ?? {}), signal,
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? "Couldn’t save the interview. Try again.");
  return body as T;
}

function AnswerCard({ question, busy, confirm }: {
  question: Question; busy: boolean; confirm: (answer: string) => void;
}) {
  const [answer, setAnswer] = useState("");
  return <>
    <h2 className="oa-h2">{question.question}</h2>
    {question.reason && <p className="oa-sub">{question.reason}</p>}
    <label className={styles.answerLabel}>Your answer
      <textarea className="oa-textarea" rows={4} value={answer} placeholder={question.helperText || "Describe how this works on your team."}
        disabled={busy} onChange={e => setAnswer(e.target.value)} />
    </label>
    <div className="oa-cluster">
      {question.demoAnswer && <button type="button" className="oa-btn oa-btn--soft" disabled={busy}
        onClick={() => setAnswer(question.demoAnswer!)}>Use prepared answer</button>}
      <button type="button" className="oa-btn oa-btn--primary" disabled={busy || !answer.trim()}
        onClick={() => confirm(answer.trim())}><Check size={15} />{busy ? "Saving…" : "Confirm answer"}</button>
    </div>
  </>;
}

function Report({ agentId, initial, readOnly, saving, saveError, onApprove, requireReserve, approvedReserve, invoiceReview, approvedPolicy }: {
  agentId: string; initial: Spec; readOnly: boolean; saving: boolean; saveError: string | null;
  onApprove: (values: Record<string, unknown>) => Promise<void>;
  requireReserve: boolean; approvedReserve?: number;
  invoiceReview: boolean; approvedPolicy?: InvoicePolicy;
}) {
  const key = `oriant-design-report:${agentId}`;
  const original = JSON.stringify(initial);
  const [saved, setSaved] = useState(initial);
  const [reserveOverride, setReserveOverride] = useState<string | null>(null);
  const [missingOverride, setMissingOverride] = useState<MissingTicketAction | null>(null);
  const [rulesConfirmed, setRulesConfirmed] = useState(false);
  const [edit, setEdit] = useState<Spec | null>(null);
  useEffect(() => {
    try {
      if (readOnly) { sessionStorage.removeItem(key); return; }
      const raw = sessionStorage.getItem(key);
      if (raw) {
        const stored = JSON.parse(raw);
        if (stored.original === original) {
          setSaved(readSpec({ spec: stored.spec }));
          if (typeof stored.reserve === "string") setReserveOverride(stored.reserve);
          if (stored.missing === "ask_site_manager" || stored.missing === "ask_leah") setMissingOverride(stored.missing);
        }
      }
    } catch { /* Storage is optional. Approval still persists to the plan. */ }
  }, [key, original, readOnly]);
  const values = edit ?? (readOnly ? initial : saved);
  const reserve = reserveOverride ?? String(approvedReserve ?? (requireReserve ? suggestWalkInReserve(values) : null) ?? "");
  const validReserve = /^\d+$/.test(reserve) && Number.isSafeInteger(Number(reserve));
  const missing = missingOverride ?? approvedPolicy?.missingTicket ?? (invoiceReview ? suggestMissingTicketAction(values) : null);
  function cache(spec: Spec, value: string | null, missingTicket = missingOverride) {
    try { sessionStorage.setItem(key, JSON.stringify({ original, spec, reserve: value, missing: missingTicket })); } catch { /* Optional draft cache. */ }
  }
  const rows = Object.entries(values).flatMap(([field, value]) =>
    typeof value === "string" ? [{ field, nested: false, value }] :
      Object.entries(value).map(([note, text]) => ({ field: note, nested: true, value: text })));
  const saveEdits = () => {
    if (!edit) return;
    setSaved(edit);
    const changedEscalation = typeof edit.notes === "object" && typeof saved.notes === "object" && edit.notes.escalation !== saved.notes.escalation;
    if (changedEscalation) setMissingOverride(null);
    setRulesConfirmed(false);
    cache(edit, reserveOverride, changedEscalation ? null : missingOverride);
    setEdit(null);
  };
  const approve = () => {
    if (requireReserve) return onApprove({spec: saved, orderPolicy: {walkInReserve: Number(reserve), ownerApprovesSplit: true}});
    if (invoiceReview) {
      if (!rulesConfirmed || !missing) return;
      const invoicePolicy: InvoicePolicy = {requireTicketAndCharge: true, missingTicket: missing, vendorReply: "leah_approves", payments: "finance_only"};
      return onApprove({spec: saved, invoicePolicy});
    }
    return onApprove({spec: saved});
  };
  return <article className={`oa-card ${styles.paper} ${styles.reportWidth}`}>
    <div className="oa-between">
      <div><p className="oa-micro">{readOnly ? "Approved design" : "Owner review"}</p><h2 className="oa-h2">Agent Design Report</h2></div>
      {!readOnly && !edit && <button type="button" className="oa-btn oa-btn--ghost" disabled={saving} onClick={() => setEdit(saved)}>
        <Pencil size={14} /> Edit report</button>}
    </div>
    {rows.map(({ field, nested, value }) => <section key={`${nested ? "note" : "field"}-${field}`} className={styles.reportField}>
      <h3 className="oa-micro">{invoiceReview && field === "tools" ? "Systems and records" : label(field)}</h3>
      {edit ? <textarea className="oa-textarea" aria-label={label(field)} rows={3} value={value}
        onChange={event => setEdit(nested ? { ...edit, notes: { ...(edit.notes as Record<string, string>), [field]: event.target.value } }
          : { ...edit, [field]: event.target.value })} /> : <p>{value}</p>}
    </section>)}
    {requireReserve && <section className={styles.reportField}>
      <label className={styles.answerLabel}>Boxes to hold for walk-ins
        <input type="number" inputMode="numeric" min={0} step={1} className="oa-input"
          value={reserve} readOnly={readOnly} disabled={saving}
          onChange={e => { setReserveOverride(e.target.value); cache(saved, e.target.value); }} />
      </label>
      <p className="oa-sub">The coordinator keeps this many boxes on the shelf. You approve any split delivery.</p>
    </section>}
    {invoiceReview && <section className={styles.reportField} aria-label="Invoice review rules">
      <h3 className="oa-h3">Invoice review rules</h3>
      <p>Hold a repeated charge when the vendor, signed work ticket and charge match an earlier payment. Show Leah both invoice lines.</p>
      <div className={styles.answerLabel}>
        <label htmlFor="invoice-missing-ticket">When a signed ticket is missing</label>
        <select id="invoice-missing-ticket" className="oa-input" value={missing ?? ""} disabled={readOnly || saving || Boolean(edit)} onChange={e => {
          const value = e.target.value as MissingTicketAction;
          setMissingOverride(value); setRulesConfirmed(false); cache(saved, reserveOverride, value);
        }}>
          <option value="" disabled>Choose who to ask</option>
          {Object.entries(HARBORLINE_MISSING_TICKET_LABELS).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
      </div>
      <p>Leah approves each contractor query. Finance releases payments.</p>
      {!readOnly && <label className="oa-cluster"><input type="checkbox" checked={rulesConfirmed} disabled={saving || Boolean(edit) || !missing}
        onChange={e => setRulesConfirmed(e.target.checked)} />Confirm invoice review rules</label>}
    </section>}
    {saveError && <p role="alert" className="oa-sub">{saveError}</p>}
    {!readOnly && <div className="oa-cluster">{edit ? <>
      <button type="button" className="oa-btn oa-btn--ghost" onClick={() => setEdit(null)}>Cancel</button>
      <button type="button" className="oa-btn oa-btn--primary" disabled={rows.some(row => !row.value.trim())} onClick={saveEdits}>Save edits</button>
    </> : <button type="button" className="oa-btn oa-btn--primary" disabled={saving || !rows.length || (requireReserve && !validReserve) || (invoiceReview && (!rulesConfirmed || !missing))} onClick={() => void approve()}>
      <Check size={16} />{saving ? "Approving…" : "Approve custom agent design"}
    </button>}</div>}
  </article>;
}

export default function CustomAgentInterview({ agentId, agent, readOnly, onApprove, saving, saveError }: {
  agentId: string; agent: PlanAgent; readOnly: boolean; saving: boolean; saveError: string | null;
  onApprove: (values: Record<string, unknown>) => Promise<void>;
}) {
  const [session, setSession] = useState<Session | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const call = useLiveCall();
  const base = `/api/planner/agent/${encodeURIComponent(agentId)}/design-call`;
  const current = session?.questions.find(q => !session.answers[q.id]);
  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError("");
    try { await action(); } catch (e) { setError(e instanceof Error ? e.message : "Couldn’t update the interview."); }
    finally { setBusy(false); }
  };
  const openSession = async (signal?: AbortSignal) => {
    const data = await post<Session>(`${base}/start`, undefined, signal);
    const opened = { ...data, answers: data.answers ?? {} };
    if (!signal?.aborted) setSession(opened);
    return opened;
  };
  const connect = () => {
    setError("");
    void call.start(async bridge => {
      const opened = await openSession(bridge.signal);
      if (!bridge.current()) throw new Error("Call ended.");
      const tools = agentDesignTool(opened, {
        send: bridge.send, warn: bridge.warn,
        save: (questionId, answer, previousAnswer) => post(`${base}/turn`, {
          sessionId: opened.sessionId, questionId, answer, previousAnswer, source: "voice",
        }, AbortSignal.any([bridge.signal, AbortSignal.timeout(8000)])),
        publish: value => { if (bridge.current()) setSession(value); },
      });
      return { tools, async negotiate(sdp, signal) {
        const companyRule = agent.realConfig?.companyApprovalRule;
        const presentation = opened.questions.some(q => q.demoAnswer)
          ? { answers: opened.answers, companyRule: typeof companyRule === "string" ? companyRule : undefined } : undefined;
        const response = await fetch(`${base}/live`, {
          method: "POST", headers: { "Content-Type": "application/json" }, signal,
          body: JSON.stringify({ sdp, sessionId: opened.sessionId, presentation }),
        });
        const result = await response.json();
        if (!response.ok || !result.sdp) throw new Error(result.error || "Could not connect the design call.");
        return result.sdp;
      } };
    });
  };
  const confirm = (answer: string) => run(async () => {
    if (!session || !current) return;
    await post(`${base}/turn`, { sessionId: session.sessionId, questionId: current.id, answer, source: "typed" });
    setSession({ ...session, answers: { ...session.answers, [current.id]: answer } });
  });
  const prepare = () => run(async () => {
    if (!session) return;
    const result = await post<Clarification>(`${base}/clarify`, { sessionId: session.sessionId });
    if (!result.done) {
      setSession({ ...session, questions: [...session.questions, ...result.questions.filter(q => !session.questions.some(old => old.id === q.id))] });
      return;
    }
    useDemoStore.setState(st => ({ plan: { ...st.plan, agents: st.plan.agents.map(a => a.configId === agentId ?
      { ...a, status: "needs_configuration", realConfig: result.agent.config } : a) } }));
  });

  const initialSpec = readSpec(agent.realConfig);
  const hasReport = Object.values(initialSpec).some(value => typeof value === "string" ? value.trim() : Object.values(value).some(note => note.trim()));
  if (readOnly && !hasReport) {
    return <section className={`oa-card ${styles.paper} ${styles.reportWidth}`}>
      <h2 className="oa-h2">Agent configuration</h2>
      <p>This configuration has no saved design report. Its current status is recorded in the workforce plan.</p>
    </section>;
  }
  if (hasReport && (agent.status !== "needs_information" || readOnly)) {
    const policy = agent.realConfig?.orderPolicy as { walkInReserve?: number } | undefined;
    return <Report requireReserve={isBakehouseRehearsal() && agent.agentId === "rush-order-coordinator"}
      invoiceReview={isHarborlineRehearsal() && agent.agentId === HARBORLINE_AGENT_KEY} approvedPolicy={isInvoicePolicy(agent.realConfig?.invoicePolicy) ? agent.realConfig.invoicePolicy : undefined}
      approvedReserve={policy?.walkInReserve} agentId={agentId} initial={initialSpec} readOnly={readOnly}
      saving={saving} saveError={saveError} onApprove={onApprove} />;
  }
  const proposal = agent.realConfig?.designProposal as { whyCustom?: string; missingInformation?: string[] } | undefined;
  const companyRule = agent.realConfig?.companyApprovalRule;
  const groups = session?.questions.map(q => ({
    id: q.id, label: label(q.id), chips: session.answers[q.id] ? [session.answers[q.id]] : [],
  }));
  return <div className={styles.layout}>
    <section className={`oa-card ${styles.paper}`} aria-label="Agent design interview">
      <p className="oa-micro">{session ? "Agent design interview" : "Custom agent proposal"}</p>
      {call.status !== "idle" ? <div className={styles.liveDesign} aria-label="Live agent design call">
        <span className={styles.liveOrb} data-speaking={call.status === "connected" && !call.muted}><AudioLines size={32} /></span>
        <p className="oa-micro" role="status">{call.status === "connecting" ? "Connecting to Oriant…" :
          call.status === "ending" ? "Finishing your call…" : call.muted ? "Microphone muted" : "In call"}</p>
        <h2 className="oa-h2">{current?.question ?? (session ? "Your design is ready to review" : "Opening the design interview")}</h2>
        {session && <p className="oa-sub">{Object.keys(session.answers).length} of {session.questions.length} answers saved</p>}
        {call.assistantCaption && <p className={styles.callCaption} aria-label="Oriant caption"><strong>Oriant</strong>{call.assistantCaption}</p>}
        {call.userCaption && <p className={styles.callCaption} aria-label="Owner caption"><strong>You</strong>{call.userCaption}</p>}
        <div className="oa-cluster">
          <button type="button" className="oa-btn oa-btn--soft" disabled={call.status !== "connected"} aria-pressed={call.muted} onClick={call.toggleMute}>
            {call.muted ? <MicOff size={16} /> : <Mic size={16} />}{call.muted ? "Unmute" : "Mute"}</button>
          <button type="button" className="oa-btn oa-btn--ghost" disabled={call.status === "ending"} onClick={() => void call.end()}>
            <PhoneOff size={16} />End call</button>
        </div>
      </div> : session ? <>
        {current ? <>
          <div className="oa-between"><p className="oa-sub">Question {session.questions.indexOf(current) + 1} of {session.questions.length}</p>
            <button type="button" className="oa-btn oa-btn--soft" disabled={busy} onClick={connect}><Phone size={15} />Resume call</button></div>
          <AnswerCard key={current.id} question={current} busy={busy} confirm={confirm} />
        </> : <>
          <h2 className="oa-h2">Review your agent’s instructions</h2>
          <p className="oa-sub">Your answers are saved. Oriant will check for open questions and prepare the design report.</p>
          <div><button type="button" className="oa-btn oa-btn--primary" disabled={busy} onClick={prepare}>
            <ClipboardList size={16} />{busy ? "Preparing…" : "Prepare design report"}</button></div>
        </>}
      </> : <>
        <h2 className="oa-h2">Design this agent</h2>
        <p>{proposal?.whyCustom || "Define the work this agent owns, the information it needs, and the decisions it must leave with your team."}</p>
        {typeof companyRule === "string" && companyRule && <div className={styles.propBlock}>
          <h3 className="oa-micro">From your company report</h3><p>{companyRule}</p>
        </div>}
        {Boolean(proposal?.missingInformation?.length) && <div>
          <h3 className="oa-micro">Decisions to confirm</h3>
          <ul>{proposal!.missingInformation!.map(item => <li key={item}>{item}</li>)}</ul>
        </div>}
        <div className="oa-cluster">
          <button type="button" className="oa-btn oa-btn--primary" disabled={busy} onClick={connect}>
            <Phone size={16} />{agent.realConfig?.designInterview ? "Resume call" : "Call Oriant"}</button>
          <button type="button" className="oa-btn oa-btn--soft" disabled={busy} onClick={() => void run(async () => { await openSession(); })}>
            <Keyboard size={16} />{busy ? "Opening…" : "Type instead"}</button>
        </div>
        <p className="oa-sub">Calling shares microphone audio with OpenAI. You can review and edit your agent’s instructions after the call.</p>
      </>}
      {(error || call.error) && <p role="alert" className="oa-sub">{error || call.error}</p>}
    </section>
    {groups && <div className={styles.rail}><AgentKnowledgePanel groups={groups} /></div>}
  </div>;
}
